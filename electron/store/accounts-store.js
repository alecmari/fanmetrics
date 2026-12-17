// Accounts + tombstones persistence. Accounts.json carries a `revision`
// counter for optimistic-concurrency updates; tombstones.json records ids
// whose analytics data must never be written to again.

const fs = require('fs');
const path = require('path');
const log = require('electron-log');
const { atomicWriteSync } = require('../atomic-write');
const {
  withLock,
  LOCK_ACCOUNTS,
  LOCK_TOMBSTONES,
} = require('../shared/locks');
const {
  accountsPath,
  tombstonesPath,
  dataDir,
} = require('./shared/paths');
const { _backupCorrupt, isBlocked } = require('./shared/migration');
const { mirrorAccountsSnapshot, mirrorArchiveAccount, mirrorPurgeAccountData } = require('../v2/ingest/accounts-mirror');
const scrapeGate = require('../scrape-gate');
const sandbox = require('../team/tool-sandbox');

// PLAN-TEAM-SYNC §5.3b: an owner tool that team/bundle-run runs against its
// private working copy reads and writes the working copies of these files.
function _ap() { return sandbox.file(accountsPath); }
function _tp() { return sandbox.file(tombstonesPath); }

// ============================================================
// Accounts
// ============================================================

function _readAccountsRaw() {
  try {
    if (fs.existsSync(_ap())) {
      const parsed = JSON.parse(fs.readFileSync(_ap(), 'utf8'));
      // Structural shape check — a manually edited file with wrong inner
      // types used to be silently coerced, which looked like "accounts
      // vanished" to the user. Back it up and surface a corrupt warning
      // instead, matching the settings-store pattern.
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.accounts)) {
        log.error('[store] accounts.json has wrong shape — backing up and blocking');
        _backupCorrupt(_ap());
        return { accounts: [], revision: 0 };
      }
      parsed.revision = (Number.isFinite(parsed.revision) && parsed.revision >= 0)
        ? Math.floor(parsed.revision)
        : 0;
      return parsed;
    }
  } catch (e) {
    log.error('[store] Corrupt accounts.json detected:', e.message);
    _backupCorrupt(_ap());
  }
  return { accounts: [], revision: 0 };
}

function loadAccounts() {
  return _readAccountsRaw();
}

function getAccountsRevision() {
  return _readAccountsRaw().revision || 0;
}

function _writeAccountsInternal(data, { mirror = true } = {}) {
  // Caller must hold LOCK_ACCOUNTS.
  if (isBlocked(accountsPath)) {
    log.error('[store] accounts write blocked: accounts.json pending corruption acknowledgment');
    return false;
  }
  if (!Array.isArray(data.accounts)) data.accounts = [];
  const cur = (Number.isFinite(data.revision) && data.revision >= 0) ? Math.floor(data.revision) : 0;
  const next = cur + 1;
  // Wrap at 2^31-1 so equality checks stay reliable. Wrapping forces every
  // connected renderer to observe a change and reload — preferable to a
  // silently misbehaving optimistic-concurrency path.
  // Re-check finiteness after increment (handles edge cases near MAX_SAFE_INTEGER).
  data.revision = (Number.isFinite(next) && next > 0) ? (next > 2_147_483_647 ? 1 : next) : 1;
  atomicWriteSync(_ap(), JSON.stringify(data, null, 2));
  if (mirror) mirrorAccountsSnapshot(data);
  return true;
}

// ── 1.6 B5 Tools: a pending merge/move intent ────────────────────────────────
// While <userData>/artist-tool-intent.json exists, a merge/move committed in
// SQLite but its accounts.json write has not landed. Any accounts.json write
// made from the stale file would rebuild the moved account under its old
// artist (row ids churn, then a duplicate post key), so EVERY accounts write
// path first finishes (or clears) that intent, holding LOCK_ACCOUNTS, and
// only then reads the file.
const ARTIST_TOOL_INTENT_PATH = path.join(path.dirname(accountsPath), 'artist-tool-intent.json');
function _ip() { return sandbox.file(ARTIST_TOOL_INTENT_PATH); }
let _lastIntentRecovery = null;

function _recoverPendingIntentLocked() {
  if (!fs.existsSync(_ip())) return null;
  try {
    const res = require('../v2/write-models/artist-merge')._recoverIntentWith({
      read: () => _readAccountsRaw(),
      write: (data) => _writeAccountsInternal(data),
      markMerged: (fromId, toId) => _markMergedIntoSync(fromId, toId),
      clearMerged: (fromId) => _clearMergedIntoSync(fromId),
    });
    _lastIntentRecovery = res;
    return res;
  } catch (err) {
    log.warn('[store] pending artist-tool intent recovery failed:', err && err.message);
    return null;
  }
}

/** The outcome of the last in-process intent recovery (read once). */
function _takeLastIntentRecovery() {
  const r = _lastIntentRecovery;
  _lastIntentRecovery = null;
  return r;
}

function _withAccountsLock(fn) {
  return withLock(LOCK_ACCOUNTS, async () => fn(_recoverPendingIntentLocked()));
}

/**
 * Legacy direct-write shim. Prefer addAccount/updateAccount/removeAccount.
 * Wraps the write in LOCK_ACCOUNTS and bumps revision.
 */
async function saveAccounts(data) {
  return withLock(LOCK_ACCOUNTS, async () => {
    // `data` was read before the lock: if a pending intent had to be finished
    // first, it is stale — refuse rather than write the old roster back.
    const rec = _recoverPendingIntentLocked();
    if (rec && rec.outcome === 'rolled-forward') throw new Error('accounts.json changed — reload and retry');
    _writeAccountsInternal(data);
  });
}

async function addAccount(account) {
  return _withAccountsLock(async () => {
    const data = _readAccountsRaw();
    if (account.id && data.accounts.some(a => a.id === account.id)) {
      throw new Error(`Account with id ${account.id} already exists`);
    }
    data.accounts.push(account);
    _writeAccountsInternal(data);
    return data;
  });
}

async function removeAccount(id) {
  return scrapeGate.withAccountQuiesced(id, async () => {
    // Nested locks: take accounts lock first, tombstones lock inside.
    const data = await _withAccountsLock(async () => {
      const cur = _readAccountsRaw();

      // 2026-09-25 optimize-16 (w0-11 audit): purge FIRST. If this Mac's
      // database cannot delete the artist's history (SQLite unavailable, or
      // the transaction rolled back), nothing else happens: no tombstone, no
      // accounts.json write, no folder delete — the artist stays exactly as
      // they were and the owner is told. The purge is transactional and
      // idempotent, so a retry is always safe.
      const purge = mirrorPurgeAccountData(id);
      // 1.7: a refusal with its own plain reason (the artist still has files
      // or events, PLAN-1.7 §11.5) is shown as is, and carries the same
      // blockedBy numbers the removal sheet showed (code 'has-content').
      if (purge && !purge.ok && purge.reason === 'has-content') {
        throw Object.assign(new Error(purge.error), { code: 'has-content', blockedBy: purge.blockedBy });
      }
      if (!purge || !purge.ok) {
        throw new Error('Couldn’t delete this artist’s history from this Mac, so nothing was removed. Try again.');
      }
      log.info(`[accounts:remove] purged ${id}: ${purge.posts} posts, ${purge.snapshots} daily readings, `
        + `${purge.releases} releases, ${purge.notes} notes, ${purge.goals} goals, ${purge.pitchSubmissions} pitch rows`);

      // Append to tombstones before removing from accounts so observers
      // can never see the account "disappear" without being tombstoned.
      await withLock(LOCK_TOMBSTONES, async () => {
        const tomb = _readTombstonesRaw();
        if (!tomb.accountIds.includes(id)) {
          tomb.accountIds.push(id);
          tomb.updatedAt = Date.now();
          atomicWriteSync(_tp(), JSON.stringify(tomb, null, 2));
          mirrorArchiveAccount(id);
        }
      });

      // (The purge ran first, above — see the w0-11 audit note.)

      cur.accounts = cur.accounts.filter(a => a.id !== id);
      _writeAccountsInternal(cur);
      return cur;
    });

    // Clean up analytics data for the removed account (best-effort).
    const accountDataDir = path.join(dataDir, id);
    try {
      if (fs.existsSync(accountDataDir)) {
        fs.rmSync(accountDataDir, { recursive: true, force: true });
      }
    } catch (e) {
      log.error('Failed to clean up account data:', e.message);
    }

    // Best-effort: cancel any in-flight scrapes for this account. The
    // scraper-runner may not be loaded yet during boot-time deletes; a
    // require failure at that stage is expected and logged at debug. An
    // actual cancel-call failure means an in-flight scrape will keep
    // running against a just-deleted account — worth a warn.
    try {
      const runner = require('../scraper-runner');
      if (runner && typeof runner.cancelScrapesForAccount === 'function') {
        try { runner.cancelScrapesForAccount(id); }
        catch (cancelErr) { log.warn(`[accounts:remove] cancelScrapesForAccount(${id}) failed:`, cancelErr.message); }
      }
    } catch (requireErr) {
      log.debug(`[accounts:remove] scraper-runner not available for cancel: ${requireErr.message}`);
    }

    return data;
  });
}

/**
 * READ-ONLY dry run for the Remove-artist confirmation (optimize-16 w0-11).
 * Returns exactly what removeAccount(id) would erase from this Mac: the
 * SQLite row counts from the same ACCOUNT_PURGE_PLAN the purge runs, plus
 * whether the artist's analytics-data/<id> folder exists (it is deleted too).
 * Writes nothing, takes no lock (a count can be a few rows stale if a scrape
 * lands meanwhile — the purge itself still runs quiesced and removes all of
 * it). Returns null when SQLite is unavailable, so the caller shows "couldn't
 * count" rather than zeros (absent is not 0).
 */
function previewRemoveAccount(id) {
  if (!id || typeof id !== 'string') return { ok: false, error: 'account id is required' };
  const { previewAccountRemoval } = require('../v2/write-models/accounts');
  let preview = null;
  try {
    preview = previewAccountRemoval({ accountId: id });
  } catch (e) {
    log.warn(`[accounts:removal-preview] count failed for ${id}:`, e.message);
    preview = null;
  }
  const inJson = _readAccountsRaw().accounts.find((a) => a && a.id === id) || null;
  let dataFolder = null;
  try {
    dataFolder = fs.existsSync(path.join(dataDir, id));
  } catch (_) {
    dataFolder = null;
  }
  return {
    ok: true,
    accountId: id,
    name: (inJson && inJson.name) || (preview && preview.name) || null,
    counted: !!(preview && preview.ok),
    summary: preview && preview.ok ? preview.summary : null,
    span: preview && preview.ok ? preview.span : null,
    tables: preview && preview.ok ? preview.tables : null,
    dataFolder,
    permanent: true,
  };
}

/**
 * Update an account in-place. If `expectedRevision` is provided and
 * does not match the current accounts.json revision, throws a
 * REVISION_MISMATCH error so the caller can reload and retry.
 */
async function updateAccount(account, opts = {}) {
  return _withAccountsLock(async (recovered) => {
    // The caller built `account` from the file before a pending merge/move was
    // finished just now: writing it back would undo that for this artist.
    if (recovered && recovered.outcome === 'rolled-forward' && account && (recovered.accountIds || []).includes(account.id)) {
      const err = new Error('account changed elsewhere; reload and retry (a merge or move was just finished)');
      err.code = 'STALE_REVISION';
      throw err;
    }
    const data = _readAccountsRaw();
    if (opts && typeof opts.expectedRevision === 'number' && opts.expectedRevision !== data.revision) {
      const err = new Error(`account changed elsewhere; reload and retry (expected ${opts.expectedRevision}, have ${data.revision})`);
      err.code = 'STALE_REVISION';
      throw err;
    }
    const idx = data.accounts.findIndex(a => a.id === account.id);
    if (idx === -1) {
      log.warn(`[store] updateAccount: account ${account.id} not found, skipping`);
      return data;
    }
    data.accounts[idx] = account;
    _writeAccountsInternal(data);
    return data;
  });
}

// FU-BOOT rev1 (C7): a roster received from the team is cleaned again on
// arrival with the same profile-URL filter the editor uses.
function _sanitizeRosterPlatforms(platforms) {
  if (!platforms || typeof platforms !== 'object') return {};
  // Lazy: setup-profile requires the store, which requires this module.
  return require('../setup-profile')._sanitizePlatforms(platforms);
}

/**
 * READER-ONLY roster apply (PLAN-SYNC-1.7 U7). The published-edition applier
 * calls this with the org edition's sanitised roster sidecar
 * ({ accounts: [{ id, name, platforms }] }) after the edition's rows are already
 * in SQLite. It rewrites accounts.json to that roster, keeping any other
 * local fields of an artist that stays. It NEVER purges, tombstones, deletes an
 * analytics-data folder, quiesces scrapes or mirrors to SQLite: an artist that
 * left the roster had its rows removed explicitly by the applier, and the
 * SQLite accounts rows come from the edition itself.
 *
 * fix16 roles-welcome-r2-6, one rule in both stores: an artist this Mac holds
 * that the team's roster does not name (a former writer's or a solo Mac's own)
 * stays in accounts.json, marked `local: true`, exactly while SQLite still
 * holds it. opts.localIds (from the applier) lists those SQLite ids; without
 * it, an entry is kept unless an earlier roster brought it (`fromTeam: true`), so a
 * team artist that left the roster still leaves. Roster entries carry
 * `fromTeam: true` and never `local`.
 */
async function applyReaderRoster(roster, opts = {}) {
  const incoming = Array.isArray(roster && roster.accounts) ? roster.accounts : null;
  if (!incoming) return { ok: false, error: 'roster.accounts must be an array' };
  const localIds = Array.isArray(opts && opts.localIds) ? new Set(opts.localIds.filter((x) => typeof x === 'string')) : null;
  return _withAccountsLock(async () => {
    const data = _readAccountsRaw();
    const byId = new Map(data.accounts.filter((a) => a && a.id).map((a) => [a.id, a]));
    const next = [];
    const inRoster = new Set();
    for (const r of incoming) {
      if (!r || typeof r.id !== 'string' || !r.id || inRoster.has(r.id)) continue;
      inRoster.add(r.id);
      // FU-BOOT rev1 (critic C7): the roster is re-sanitized here, so an edition
      // from an older writer can't land a javascript: or token-carrying URL.
      const platforms = _sanitizeRosterPlatforms(r.platforms);
      const { local: _l, ...prev } = byId.get(r.id) || {};
      next.push({ ...prev, id: r.id, name: String(r.name || ''), platforms, fromTeam: true });
    }
    let kept = 0;
    for (const a of data.accounts) {
      if (!a || typeof a.id !== 'string' || !a.id || inRoster.has(a.id)) continue;
      const keep = localIds ? localIds.has(a.id) : a.fromTeam !== true;
      if (!keep) continue;
      const { fromTeam: _t, ...rest } = a;
      next.push({ ...rest, local: true });
      kept += 1;
    }
    data.accounts = next;
    const written = _writeAccountsInternal(data, { mirror: false });
    return { ok: !!written, count: next.length, localKept: kept, revision: data.revision };
  });
}

// ============================================================
// Tombstones
// ============================================================

function _readTombstonesRaw() {
  try {
    if (fs.existsSync(_tp())) {
      const parsed = JSON.parse(fs.readFileSync(_tp(), 'utf8'));
      if (parsed && Array.isArray(parsed.accountIds)) {
        const out = { accountIds: parsed.accountIds, updatedAt: parsed.updatedAt || 0 };
        // 1.6 B5 merge: { <merged-away id>: <surviving id> }.
        if (parsed.mergedInto && typeof parsed.mergedInto === 'object' && !Array.isArray(parsed.mergedInto)) {
          out.mergedInto = parsed.mergedInto;
        }
        return out;
      }
    }
  } catch (e) {
    log.error('[store] Corrupt tombstones.json detected:', e.message);
    _backupCorrupt(_tp());
  }
  return { accountIds: [], updatedAt: 0 };
}

function loadTombstones() {
  return _readTombstonesRaw();
}

function isTombstoned(id) {
  if (!id) return false;
  const tomb = _readTombstonesRaw();
  return tomb.accountIds.includes(id);
}

// ============================================================
// 1.6 B5 Tools: merge duplicate artists / move an account
// ============================================================

/**
 * Run fn({ read, write }) holding LOCK_ACCOUNTS. write(data) bumps the
 * revision, writes atomically and mirrors to SQLite; returns false when the
 * file is blocked (pending corruption acknowledgment).
 */
async function withAccountsWrite(fn) {
  return _withAccountsLock(async () => fn({
    read: () => _readAccountsRaw(),
    write: (data) => _writeAccountsInternal(data),
  }));
}

/**
 * Tombstone a merged-away artist and remember where it went. The tombstone
 * blocks every scrape / ingest write under the old id (scraper-runner and the
 * mirrors already check isTombstoned); resolveMergedAccountId maps the old id
 * to the surviving artist for anything that still names it (imports, links).
 */
function _markMergedIntoSync(fromId, toId) {
  // Caller holds LOCK_TOMBSTONES, or is the boot recovery (nothing else runs yet).
  const tomb = _readTombstonesRaw();
  if (!tomb.accountIds.includes(fromId)) tomb.accountIds.push(fromId);
  tomb.mergedInto = { ...(tomb.mergedInto || {}), [fromId]: toId };
  tomb.updatedAt = Date.now();
  atomicWriteSync(_tp(), JSON.stringify(tomb, null, 2));
  return true;
}

async function markMergedInto(fromId, toId) {
  return withLock(LOCK_TOMBSTONES, async () => _markMergedIntoSync(fromId, toId));
}

/**
 * BOOT ONLY (artist-merge recoverArtistToolIntentAtBoot): the synchronous
 * accounts.json write used to finish a merge/move whose DB change committed
 * before a crash. Runs before any window, capture or scheduler exists, so no
 * other accounts writer can interleave.
 */
function _writeAccountsAtBootSync(data) {
  return _writeAccountsInternal(data);
}

/** Undo of a merge: lift exactly the tombstone markMergedInto wrote. */
function _clearMergedIntoSync(fromId) {
  // Caller holds LOCK_TOMBSTONES, or is the intent recovery (same rule as _markMergedIntoSync).
  const tomb = _readTombstonesRaw();
  if (!tomb.mergedInto || !Object.hasOwn(tomb.mergedInto, fromId)) return false;
  delete tomb.mergedInto[fromId];
  tomb.accountIds = tomb.accountIds.filter((x) => x !== fromId);
  tomb.updatedAt = Date.now();
  atomicWriteSync(_tp(), JSON.stringify(tomb, null, 2));
  return true;
}

async function clearMergedInto(fromId) {
  return withLock(LOCK_TOMBSTONES, async () => _clearMergedIntoSync(fromId));
}

/** The surviving artist id for `id` (follows merge chains); `id` itself otherwise. */
function resolveMergedAccountId(id) {
  if (!id) return id;
  const map = _readTombstonesRaw().mergedInto || {};
  let cur = id;
  for (let i = 0; i < 16 && Object.hasOwn(map, cur); i++) cur = map[cur];
  return cur;
}

module.exports = {
  withAccountsWrite,
  markMergedInto,
  _markMergedIntoSync,
  _takeLastIntentRecovery,
  ARTIST_TOOL_INTENT_PATH,
  _writeAccountsAtBootSync,
  clearMergedInto,
  _clearMergedIntoSync,
  resolveMergedAccountId,
  loadAccounts,
  addAccount,
  updateAccount,
  removeAccount,
  previewRemoveAccount,
  applyReaderRoster,
  saveAccounts,
  getAccountsRevision,
  isTombstoned,
  loadTombstones,
};
