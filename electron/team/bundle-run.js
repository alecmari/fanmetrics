'use strict';

// PLAN-TEAM-SYNC §5.3b: owner tools whose ONE local transaction changes
// several partitions -- merge artists, move an account, move pitches to
// another artist, and the Undo of those -- reach the team as ONE BUNDLE: every
// affected head moves in one server transaction (bundle_commit, 0014), or none.
//
// SERVER FIRST (2026-10-19, after reviews 5-7 found silent loss in every local
// rollback): the live database and accounts.json are NEVER changed by the tool
// until the server has accepted its bundle.
//
//   1. leases: every service the tool touches (+ 'pitches'), kind 'reorganise',
//      NON-blocking and all-or-nothing (capture-lease acquireSet). A refusal
//      names the holder and nothing is written;
//   2. catch up every partition; the publish gate (team/publish-gate) keeps
//      this Mac's base / service publishers off these partitions; journal
//      phase 'prepared' (fsync'd, with a pinned { at, token } and the working
//      folder) -- from here the partitions are HELD;
//   3. a PRIVATE working copy: the live database copied with VACUUM INTO (same
//      rowids) into this Mac's own folder (<userData>/team/bundle-work/<change>),
//      plus copies of accounts.json / tombstones / the tool's intent marker;
//   4. the REAL tool runs once on the copy (team/tool-sandbox: getDb(), the
//      accounts files and the tool's time / undo token point at the copy for
//      the tool's own async chain only; no backup is taken of a copy);
//   5. every affected edition is built FROM THE COPY and uploaded, journal
//      phase 'committing', then ONE bundle_commit;
//   6. outcome:
//      - committed -> applyLive: journal 'applying'; the same real tool runs
//        again on the LIVE database with the same pinned time and token (the
//        accounts stay quiesced by the caller, the leases and the gate are
//        held), and every built partition's content hash is compared with
//        what was committed. Equal -> recorded as landed; the tool's own Undo
//        journal is the live one, so the real Undo works. A BASE partition
//        that differs holds rows the owner wrote after the copy (a capture
//        while the answer was unknown): the tool moved them too, nothing is
//        lost, and the base publisher sends that artist again above the
//        bundle. A SERVICE partition that differs (it is held, so only a tool
//        that could not run again here) takes the committed edition through
//        the receiver path (bundle-apply, one transaction) and the owner is
//        told in words that this change can't be undone with Undo;
//      - a definite refusal -> the working copy is deleted; the live database
//        was never touched: "Not shared — nothing changed" is TRUE;
//      - still unknown -> the copy and the journal stay (fsync'd), the live
//        database is untouched, the partitions stay held: "Couldn’t confirm —
//        checking when back online". resumeBundle() (start, reconnect, the
//        settle tick) asks bundle_commit_status: committed -> applyLive (the
//        tool from the journal's { tool, args } through deps.replay);
//        missing -> sent again (rebuilt from the copy) while the
//        compare-and-swap holds; review 5 F1: once a request MAY be on the
//        wire only bundle_cancel 'cancelled' discards it.
//   7. every lease is released on every path. The working folder is removed
//      on every final path, BEFORE the journal goes (a crash in between
//      leaves a journal whose resume removes it again), and any folder no
//      journal names is swept on the next settle.
//
// A corrupt journal is refused and surfaced, never read as empty. Pure:
// team-capture, getDb, the journal, the bundle publisher, the working root,
// replay / quiesce and sleep are injected for tests.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const journalMod = require('./bundle-journal');
const sandbox = require('./tool-sandbox');

const SERVICE_ORDER = ['amazon', 'apple', 'pandora', 'spotify', 'pitches'];
function _bySetOrder(a, b) { return SERVICE_ORDER.indexOf(a) - SERVICE_ORDER.indexOf(b); }
const DASH = '—';
const COMMIT_ATTEMPTS = 3;
const COMMIT_RETRY_MS = 2000;
// r10: an app-level ceiling on one bundle_commit / bundle_cancel. A call that
// never answers (a stalled socket) resolves as `unknown` (E_RELAY_TIMEOUT), so
// the owner-tool mutex, the artist locks and the publish gate are released and
// the journal settles it later, like any other unanswered commit.
const RELAY_CALL_TIMEOUT_MS = 60 * 1000;
function _withTimeout(p, ms, onTimeout) {
  let t = null;
  const timeout = new Promise((resolve) => {
    t = setTimeout(() => resolve(onTimeout()), ms);
    if (t && typeof t.unref === 'function') t.unref();
  });
  return Promise.race([Promise.resolve(p), timeout]).finally(() => clearTimeout(t));
}
const MAX_HEADS = 64; // bundle_commit's own limit (0014)
const COPY_MARGIN_BYTES = 64 * 1024 * 1024;

const WORDS = Object.freeze({
  unknown: `Couldn’t confirm ${DASH} checking when back online`,
  shared: 'Shared',
  notShared: `Not shared ${DASH} nothing changed`,
  diskShort: `Not enough disk space to finish ${DASH} free up space; your teammates already have this change`,
  diskBefore: 'there is not enough free disk space to prepare it, so nothing was changed',
});

// Review 9 LOW (a): a bundle held because the live re-run could not take its
// safety backup (a full disk) says so -- in the status line and in the
// refusal of the next tool -- instead of "checking when back online".
function _isDiskHeld(doc) { return !!(doc && doc.cause === 'disk'); }
function _heldWords(doc) { return _isDiskHeld(doc) ? WORDS.diskShort : WORDS.unknown; }
function _unfinishedWords(label, earlier) {
  if (_isDiskHeld(earlier)) {
    return `${label} did not run: “${earlier.label}” already reached your teammates, but this computer does not have enough free disk space to finish it here. Free up space and it finishes on its own; nothing was changed.`;
  }
  return `${label} did not run: “${earlier.label}” is still being confirmed with the team, so nothing was changed.`;
}

function _tc(deps) { return (deps && deps.teamCapture) || require('../capture/team-capture'); }
function _cfgOf(tc) { try { return (tc && typeof tc.teamConfig === 'function' && tc.teamConfig()) || {}; } catch (_) { return {}; } }
function _defaultGetDb() { try { return require('../v2/db').getDb(); } catch (_) { return null; } }
function _defaultWorkRoot() {
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') return path.join(app.getPath('userData'), 'team', 'bundle-work');
  } catch (_) { /* no electron */ }
  return null;
}
function _defaultOpenDb(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  try { require('../v2/db/pragmas').applyPragmas(db); } catch (_) { db.exec('PRAGMA foreign_keys = ON'); }
  return db;
}
function _seams(deps = {}) {
  const tc = _tc(deps);
  const cfg = _cfgOf(tc);
  const pick = (k) => (deps[k] !== undefined ? deps[k] : cfg[k]);
  return {
    tc,
    lease: pick('lease') || null,
    bundle: pick('bundle') || null,
    catchUp: typeof pick('catchUp') === 'function' ? pick('catchUp') : null,
    resolveArtistId: typeof pick('resolveArtistId') === 'function' ? pick('resolveArtistId') : null,
    journal: pick('journal') || journalMod.defaultJournal(),
    getDb: deps.getDb || cfg.getDb || _defaultGetDb,
    sleep: typeof deps.sleep === 'function' ? deps.sleep : (ms) => new Promise((r) => setTimeout(r, ms)),
    attempts: Number.isInteger(deps.commitAttempts) && deps.commitAttempts > 0 ? deps.commitAttempts : COMMIT_ATTEMPTS,
    retryMs: Number.isFinite(deps.commitRetryMs) && deps.commitRetryMs >= 0 ? deps.commitRetryMs : COMMIT_RETRY_MS,
    callTimeoutMs: Number.isFinite(pick('relayCallTimeoutMs')) && pick('relayCallTimeoutMs') > 0 ? pick('relayCallTimeoutMs') : RELAY_CALL_TIMEOUT_MS,
    gate: pick('publishGate') || require('./publish-gate').defaultGate(),
    workRoot: pick('workRoot') || _defaultWorkRoot(),
    openDb: typeof deps.openDb === 'function' ? deps.openDb : _defaultOpenDb,
    // { [tool]: (args, ctx) => the tool's value }: the tool again, after a restart.
    replay: pick('replay') || null,
    // (accountIds, fn) => fn() with those artists' captures held off (scrape gate).
    quiesce: typeof pick('quiesce') === 'function' ? pick('quiesce') : null,
    onApplied: typeof pick('onApplied') === 'function' ? pick('onApplied') : null,
    // (dir) => free bytes on that volume (tests inject a full disk).
    freeBytes: typeof deps.freeBytes === 'function' ? deps.freeBytes : _statfsFree,
  };
}

/**
 * Review 8 F1: a bundle settles only with the tool's replay, the caller's
 * quiesce and the live-change notice. One shared deps object carries all
 * three; a caller that forgot them is a wiring defect, refused loudly rather
 * than settled through the receiver fallback (alias kept, no Undo).
 */
function _requireSettleDeps(s) {
  const missing = [];
  if (!s.replay || typeof s.replay !== 'object') missing.push('replay');
  if (!s.quiesce) missing.push('quiesce');
  if (!s.onApplied) missing.push('onApplied');
  if (missing.length) throw Object.assign(new Error(`bundle-run needs ${missing.join(', ')} in its deps`), { code: 'E_BUNDLE_DEPS' });
}

function _statfsFree(dir) {
  let d = path.resolve(dir);
  // The working root may not exist yet: its nearest existing folder's volume.
  while (!fs.existsSync(d)) { const up = path.dirname(d); if (up === d) break; d = up; }
  const st = fs.statfsSync(d);
  return Number(st.bavail) * Number(st.bsize);
}
function _dbBytes(db) {
  try {
    const pc = db.prepare('PRAGMA page_count').get();
    const ps = db.prepare('PRAGMA page_size').get();
    const n = Number(Object.values(pc || {})[0]) * Number(Object.values(ps || {})[0]);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch (_) { return 0; }
}
/**
 * Review 8 F3: room for the working copy AND the live re-run's own backup
 * (the copy is still on disk then): 2x the database + a margin. Unreadable
 * free space -> allowed (the copy step checks again).
 */
function _diskShort(s, db, dir) {
  const need = 2 * _dbBytes(db) + COPY_MARGIN_BYTES;
  let free = Infinity;
  try { free = Number(s.freeBytes(dir)); } catch (_) { free = Infinity; }
  return Number.isFinite(free) && free < need;
}

/**
 * The services in which any of `accountIds` holds rows (the edition registry's
 * svc rules). Unreadable -> every service (fail closed: more locks, never fewer).
 */
function servicesTouched(db, accountIds) {
  const reg = require('../v2/sync/edition-tables');
  const ids = (accountIds || []).filter((a) => typeof a === 'string' && a);
  try {
    const { qualifyRule } = require('../v2/sync/edition-build')._internal;
    const found = new Set();
    for (const t of [...Object.keys(reg.SERVICE_TABLES), ...Object.keys(reg.SERVICE_FIXED_TABLES)]) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) continue;
      const rule = qualifyRule(reg.partitionRule(t).svcSql, 'main');
      for (const a of ids) {
        for (const r of db.prepare(`SELECT DISTINCT svc FROM (${rule}) WHERE account_id = ? AND svc IS NOT NULL`).all(a)) found.add(r.svc);
      }
    }
    return [...found].filter((s) => reg.SERVICES.includes(s)).sort(_bySetOrder);
  } catch (_) {
    return [...reg.SERVICES].sort(_bySetOrder);
  }
}

function _name(deps, accountId) {
  try { const n = typeof deps.nameOf === 'function' ? deps.nameOf(accountId) : null; if (n) return String(n); } catch (_) { /* fall through */ }
  return 'this artist';
}
function _list(names) {
  const u = [...new Set(names)];
  return u.length <= 2 ? u.join(' and ') : `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`;
}
function _possessive(name) {
  const n = typeof name === 'string' ? name.trim().split(/\s+/)[0] : '';
  if (!n) return 'your';
  return /s$/i.test(n) ? `${n}’` : `${n}’s`;
}
function _toolId(tool, label) {
  const t = String(tool || '').toLowerCase().replace(/[^a-z_]/g, '_').slice(0, 32);
  if (/^[a-z_]{1,32}$/.test(t)) return t;
  const l = String(label || '').toLowerCase();
  if (/undo/.test(l)) return 'undo';
  if (/merg/.test(l)) return 'merge';
  if (/pitch/.test(l)) return 'pitch_move';
  if (/mov/.test(l)) return 'move';
  return 'owner_tool';
}
function sharingWords(by, artists) { return `Sharing ${_possessive(by)} reorganisation of ${artists || 'these artists'}…`; }
function _defaultApplied(v) { return !!(v && v.ok === true && !v.alreadyUndone); }

// ---- what this process knows beyond the journal (the UI's live state) -------
const live = { running: null, last: null };
function _note(state, doc, extra = {}) {
  live.last = { state, label: doc ? doc.label : null, changeId: doc ? doc.changeId : null, accountIds: doc && Array.isArray(doc.accountIds) ? doc.accountIds.slice() : [], at: Date.now(), ...extra };
}

// ---- the private working copy ------------------------------------------------
function _sqlString(p) { return `'${String(p).replace(/'/g, "''")}'`; }
function _workFor(root, changeId) {
  const dir = path.join(root, String(changeId));
  return { dir, dbFile: path.join(dir, 'working.sqlite') };
}
function _fsyncPath(p) {
  try { const fd = fs.openSync(p, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } } catch (_) { /* best effort */ }
}
function _close(db) { if (db) { try { db.close(); } catch (_) { /* already closed */ } } }
function _readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } }
function _accountsOf(work) { return work && work.dir ? _readJson(path.join(work.dir, 'accounts.json')) : null; }

/** Copy the live database (+ the tool's files) into `work`. Throws { code } on a refusal. */
function _makeCopy(s, liveDb, work, files) {
  if (liveDb.isTransaction) throw Object.assign(new Error('a transaction is open'), { code: 'E_BUNDLE_SNAPSHOT' });
  fs.mkdirSync(work.dir, { recursive: true, mode: 0o700 });
  if (_diskShort(s, liveDb, work.dir)) throw Object.assign(new Error('not enough disk space'), { code: 'E_BUNDLE_DISK' });
  liveDb.exec(`VACUUM INTO ${_sqlString(work.dbFile)}`);
  if (files && typeof files.copyTo === 'function') files.copyTo(work.dir);
}

function _removeWork(s, doc) {
  const w = doc && doc.work;
  if (!w || !w.dir) return;
  // Only ever a folder under this Mac's own working root.
  if (s.workRoot && path.resolve(path.dirname(w.dir)) !== path.resolve(s.workRoot)) return;
  try { fs.rmSync(w.dir, { recursive: true, force: true }); } catch (_) { /* swept later */ }
}

/** Folders no journal names (a crash between removal and the journal). */
function _sweep(s, keep = null) {
  if (!s.workRoot) return;
  let names = [];
  try { names = fs.readdirSync(s.workRoot); } catch (_) { return; }
  for (const n of names) {
    const p = path.join(s.workRoot, n);
    if (keep && path.resolve(p) === path.resolve(keep)) continue;
    try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) { /* next time */ }
  }
}

// The bundle is over (shared, or definitely not shared): the working copy
// goes FIRST, then the journal, then the build files.
function _finish(s, doc) {
  _removeWork(s, doc);
  try { s.journal.clear(); } catch (_) { /* reported by the next read */ }
  if (s.bundle && typeof s.bundle.discard === 'function') s.bundle.discard(doc.changeId);
}

/** bundle_cancel -> { state: 'committed' | 'cancelled' | 'unknown', heads?, code? } (never throws). */
async function _cancel(s, changeId) {
  if (!s.bundle || typeof s.bundle.cancel !== 'function') return { state: 'unknown', code: 'E_BUNDLE_UNAVAILABLE' };
  let c;
  try {
    c = await _withTimeout(s.bundle.cancel(changeId), s.callTimeoutMs || RELAY_CALL_TIMEOUT_MS, () => ({ ok: false, code: 'E_RELAY_TIMEOUT' }));
  } catch (e) { c = { ok: false, code: (e && e.code) || 'E_RELAY_OFFLINE' }; }
  if (c && c.ok && (c.state === 'committed' || c.state === 'cancelled')) return { state: c.state, heads: c.heads || null };
  return { state: 'unknown', code: (c && c.code) || 'E_RELAY_OFFLINE' };
}

// A definite refusal. While an earlier request of this change may still be on
// the wire, only bundle_cancel decides (review 5 F1).
async function _settleRefusal(s, changeId, unknownSeen, code, message) {
  if (!unknownSeen) return { state: 'refused', code, message };
  const c = await _cancel(s, changeId);
  if (c.state === 'committed') return { state: 'committed', replayed: true, heads: c.heads };
  if (c.state === 'cancelled') return { state: 'refused', code, message, cancelled: true };
  return { state: 'unknown', code: c.code || code };
}

/**
 * ONE bundle_commit, retried while the outcome is unknown (a replay of the same
 * change id and heads answers replayed). A definite refusal after an unknown
 * attempt (or `priorUnknown`: an earlier run's) is settled by bundle_cancel.
 * More heads than bundle_commit accepts are refused here, unsent.
 */
async function _commitWithRetry(s, { changeId, tool, label, heads, priorUnknown = false }) {
  let unknownSeen = !!priorUnknown;
  if (!Array.isArray(heads) || !heads.length || heads.length > MAX_HEADS) {
    return _settleRefusal(s, changeId, unknownSeen, 'E_BUNDLE_TOO_LARGE', `the change moves ${Array.isArray(heads) ? heads.length : 0} partitions (1..${MAX_HEADS} allowed)`);
  }
  let last = null;
  for (let i = 0; i < s.attempts; i += 1) {
    if (i > 0) await s.sleep(s.retryMs);
    let timedOut = false;
    const r = await _withTimeout(s.bundle.commit({ changeId, tool, label, heads }), s.callTimeoutMs || RELAY_CALL_TIMEOUT_MS, () => {
      timedOut = true;
      return { ok: false, code: 'E_RELAY_TIMEOUT', message: 'the team server did not answer in time', unknown: true };
    });
    if (r && r.ok) return { state: 'committed', replayed: r.replayed };
    last = r || { ok: false, code: 'E_BUNDLE_COMMIT', unknown: true };
    // A call that never answered is not retried on the same stalled line: the
    // outcome stays unknown and the journal settles it on the next check.
    if (timedOut) return { state: 'unknown', code: last.code };
    if (last.unknown) { unknownSeen = true; continue; }
    return _settleRefusal(s, changeId, unknownSeen, last.code, last.message);
  }
  return { state: 'unknown', code: last && last.code };
}

// What this Mac built that the server committed (`heads`: [{partition_key, sha256}]),
// from every attempt the journal remembers. Nothing unmatched is ever recorded.
function _builtFor(doc, heads) {
  if (!Array.isArray(heads) || !heads.length) return (doc && doc.built) || [];
  const pool = [...((doc && doc.built) || []), ...((doc && doc.tried) || [])];
  const out = [];
  for (const h of heads) {
    const b = pool.find((x) => x && x.serverPartition === h.partition_key && x.sha256 === h.sha256);
    if (b && !out.includes(b)) out.push(b);
  }
  return out;
}

// No service partition: nothing to lease (base heads are the writer's alone);
// the tool still runs as one commit and the journal still holds its partitions.
function _localSet() {
  return {
    lease: () => null,
    runCommitAll: async (fn) => {
      try { return { ok: true, value: await fn({}) }; } catch (err) { return { ok: false, code: 'E_LEASE_COMMIT_FAILED', error: err && err.message }; }
    },
    release: async () => {},
  };
}

function _refusalWords(label, code) {
  const tail = `Nothing changed on this computer. ${WORDS.notShared}.`;
  if (code === 'E_BUNDLE_STALE' || code === 'E_LEASE_HELD') return `${label} was not shared: a teammate shared newer numbers first. ${tail}`;
  if (code === 'E_BUNDLE_NOT_WRITER' || code === 'E_EDITION_NOT_ENTITLED' || /^E_(DEVICE|IDENTITY)_/.test(String(code || ''))) {
    return `${label} was not shared: this computer is no longer the team’s main computer. ${tail}`;
  }
  if (/^E_LEASE_/.test(String(code || ''))) return `${label} was not shared: this computer lost a login lock while sharing it. ${tail}`;
  if (code === 'E_BUNDLE_TOO_LARGE') return `${label} was not shared: it changes too many artists and services to share in one step. ${tail}`;
  if (code === 'E_BUNDLE_CANCELLED') return `${label} was not shared. ${tail}`;
  return `${label} was not shared. ${tail}`;
}

function _noUndoWords(label, why) {
  return `${label} reached the team, but this computer could not apply it to its own numbers the same way${why ? ` (${why})` : ''}, so it took the team’s streaming numbers instead. Nothing was lost. This change can’t be undone with Undo.`;
}

/**
 * The server accepted the bundle: change the LIVE database now. Runs inside the
 * caller's quiesce, the publish gate and (first run) the leases.
 * -> { state: 'shared', value, noUndo, words, republish } | { state: 'apply_failed', code, error }
 */
async function _applyLive(s, doc, built, run, isApplied = _defaultApplied) {
  try { s.journal.update({ phase: 'applying', landed: built, cause: null }); } catch (_) { /* resumes from 'committing' the same way */ }
  const liveDb = s.getDb();
  let value = null;
  let ran = false;
  let why = null;
  if (typeof run === 'function') {
    try {
      value = await sandbox.run({ pin: doc.pin || null, replay: true }, () => run({ db: liveDb, working: false }));
      ran = isApplied(value);
      if (!ran) why = (value && (value.error || value.code)) ? String(value.error || value.code) : 'it changed nothing here';
    } catch (e) { why = (e && e.message) || 'it failed here'; }
    // Review 8 F3: the tool could not take its safety backup (a full disk):
    // nothing changed here and the receiver fallback would lose the roster
    // half and Undo. Kept held ('applying'); the next settle runs it again.
    if (!ran && value && value.code === 'backup-failed') {
      try { s.journal.update({ cause: 'disk' }); } catch (_) { /* the words fall back to "checking" */ }
      return { state: 'apply_failed', code: 'E_BUNDLE_DISK', error: `${doc.label}: ${WORDS.diskShort}` };
    }
  } else {
    why = 'it could not be run again after the restart';
  }
  let hs = [];
  try { hs = s.bundle.hashes(built); } catch (_) { hs = built.map((b) => ({ partition: b.partition, kind: b.kind, want: 1, have: 0 })); }
  const svcBad = hs.filter((h) => h.kind === 'service' && h.have !== h.want).map((h) => h.partition);
  const baseBad = hs.filter((h) => h.kind === 'base' && h.have !== h.want).map((h) => h.partition);
  let noUndo = !ran;
  if (svcBad.length) {
    const ap = await s.bundle.applyCommitted(built.filter((b) => svcBad.includes(b.partition)));
    if (!ap || !ap.ok) {
      // Kept held: the journal says 'applying' and the next settle tries again.
      return { state: 'apply_failed', code: (ap && ap.code) || 'E_EDITION_APPLY', error: `${doc.label} reached the team, but this computer could not take it in yet (${(ap && (ap.message || ap.code)) || 'unknown'}). ${WORDS.unknown}.` };
    }
    noUndo = true;
  }
  const rec = await s.bundle.recordLanded(built);
  _finish(s, doc);
  if (s.onApplied) { try { s.onApplied({ changeId: doc.changeId, republish: baseBad }); } catch (_) { /* best effort */ } }
  const words = noUndo ? _noUndoWords(doc.label, why) : WORDS.shared;
  return { state: 'shared', value: ran ? value : null, noUndo, words, republish: baseBad, recorded: rec };
}

function _replayFor(s, doc) {
  const fn = s.replay && doc && doc.tool ? s.replay[doc.tool] : null;
  if (typeof fn !== 'function') return null;
  return (ctx) => fn(doc.args === undefined ? null : doc.args, ctx);
}

async function _quiesced(s, doc, fn) {
  if (!s.quiesce) return fn();
  return s.quiesce((doc.accountIds || []).slice(), fn);
}

/**
 * runBundle({ accountIds, services?, commit, label, tool?, args?, files?, applied? }, deps)
 *   accountIds   the artists the tool touches (target first)
 *   commit       async ({ db, working }) => the tool's value. It runs TWICE:
 *                on the private working copy (working: true; v2/db getDb()
 *                and the accounts files point at the copy), then -- only once
 *                the server accepted -- on the live database (working: false)
 *   args         the tool's arguments, journalled so a restart can run it
 *                again through deps.replay[tool](args)
 *   files        { copyTo(dir) } copies the tool's files (accounts.json,
 *                tombstones, intent marker) into the working folder
 *   applied      (value) => true when the tool changed something
 * -> { ok: true, team: false, value }                  no team partition / lock off
 *  | { ok: true, team: true, value, share: 'shared', words, noUndo? }
 *  | { ok: true, team: true, value, share: 'unknown', words }   not on this Mac yet, being confirmed
 *  | { ok: true, team: true, value, share: 'unknown', applyFailed: true, code, shareError }  on the team server, not on this Mac yet
 *  | { ok: false, team: true, code, error, holder? }    nothing was written
 *  | { ok: false, team: true, code, error, share: 'not_shared', nothingChanged: true }
 */
async function runBundle({ accountIds = [], services = null, commit, label = 'This change', tool = null, args = null, files = null, applied = null, quiesced = null } = {}, deps = {}) {
  if (typeof commit !== 'function') throw new Error('runBundle needs commit()');
  const s = _seams(deps);
  const tc = s.tc;
  const ids = [...new Set((accountIds || []).filter((a) => typeof a === 'string' && a))];
  const isApplied = typeof applied === 'function' ? applied : _defaultApplied;
  const direct = async () => commit({ db: s.getDb(), working: false });
  let svcs;
  if (Array.isArray(services)) svcs = services.slice();
  else { const db = s.getDb(); svcs = db ? servicesTouched(db, ids) : SERVICE_ORDER.slice(); }
  svcs = [...new Set(svcs)].filter((x) => { try { return tc.teamLockApplies(x); } catch (_) { return false; } }).sort(_bySetOrder);
  // Review 5 F4: with no service partition, 2+ artists still move together
  // (a base-only bundle) when this Mac can share bundles at all.
  const baseOnly = !svcs.length;
  const canBundle = !!(s.bundle && typeof s.bundle.build === 'function');
  if (!ids.length || (baseOnly && (ids.length < 2 || !canBundle))) return { ok: true, team: false, value: await direct() };
  _requireSettleDeps(s);

  if (!baseOnly && (!s.lease || typeof s.lease.acquireSet !== 'function')) {
    return { ok: false, team: true, code: 'E_LEASE_OFFLINE', error: tc.leaseRefusalMessage(svcs[0], { code: 'E_LEASE_OFFLINE', reason: 'signed_out' }) };
  }
  if (!canBundle || !s.workRoot) {
    return { ok: false, team: true, code: 'E_BUNDLE_UNAVAILABLE', error: `${label} did not run: this computer cannot share it with the team right now, so nothing was changed.` };
  }
  const artistOf = new Map();
  for (const a of ids) {
    let art = a; // no resolver connected: the account id is the artist
    if (s.resolveArtistId) { try { art = await s.resolveArtistId(a); } catch (_) { art = null; } }
    if (art) artistOf.set(a, art);
  }
  const shared = ids.filter((a) => artistOf.has(a));
  if (!shared.length || (baseOnly && shared.length < 2)) return { ok: true, team: false, value: await direct() };

  let earlier;
  try { earlier = s.journal.read(); } catch (e) {
    return { ok: false, team: true, code: e.code || 'E_BUNDLE_JOURNAL_CORRUPT', error: `${label} did not run: ${e.message}.` };
  }
  if (earlier) {
    // Review 9 F1: a caller that holds per-artist locks (`quiesced`) took them
    // ALL at once, through team/owner-tool-lock: its own artists AND the
    // earlier bundle's. The earlier bundle settles inside those locks and never
    // takes one more (waiting on a lock while holding others is how two tools
    // deadlocked). An earlier bundle with an artist the caller does not hold
    // is a wiring defect: refused as unfinished, nothing waits.
    const mine = new Set(Array.isArray(quiesced) ? quiesced : []);
    const inner = mine.size ? { ...deps, quiesce: (accIds, fn) => {
      const missing = (accIds || []).filter((a) => a && !mine.has(a));
      if (missing.length) throw Object.assign(new Error('the earlier change needs artists this tool does not hold'), { code: 'E_LOCK_ORDER' });
      return fn();
    } } : deps;
    // A settle already in flight may be waiting on the caller's own quiesce:
    // never wait on it from here (that would deadlock); say it is unfinished.
    let r;
    try { r = _resuming ? { done: false } : await resumeBundle(inner); } catch (e) {
      if (e && e.code === 'E_BUNDLE_DEPS') throw e;
      r = { done: false, code: (e && e.code) || 'E_BUNDLE_RESUME' };
    }
    if (!r.done) {
      let now = earlier;
      try { now = s.journal.read() || earlier; } catch (_) { now = earlier; }
      if (r.code === 'E_BUNDLE_DISK' && !_isDiskHeld(now)) now = { ...now, cause: 'disk' };
      return { ok: false, team: true, code: 'E_BUNDLE_UNFINISHED', ...(_isDiskHeld(now) ? { cause: 'disk' } : {}), error: _unfinishedWords(label, now) };
    }
  }

  // Review 8 F3: before any lease, room for the copy and the live backup.
  if (_diskShort(s, s.getDb(), s.workRoot)) {
    return { ok: false, team: true, code: 'E_BUNDLE_DISK', nothingChanged: true, error: `${label} did not run: ${WORDS.diskBefore}.` };
  }

  const artists = _list(ids.map((a) => _name(deps, a)));
  let got;
  if (baseOnly) got = { ok: true, set: _localSet() };
  else {
    try {
      got = await s.lease.acquireSet(svcs.map((x) => ({ service: x, kind: 'reorganise', artistId: artistOf.get(shared[0]), accountId: shared[0] })));
    } catch (_) { got = { ok: false, code: 'E_LEASE_OFFLINE', reason: 'network' }; }
  }
  if (!got || !got.ok || !got.set) {
    const svc = (got && got.service) || svcs[0];
    const out = { ok: false, team: true, code: (got && got.code) || 'E_LEASE_OFFLINE', service: svc, error: `${label} did not run: ${tc.leaseRefusalMessage(svc, got)}` };
    if (got && got.holder) out.holder = got.holder;
    return out;
  }
  const set = got.set;
  const changeId = crypto.randomUUID();
  const toolId = _toolId(tool, label);
  const by = typeof deps.selfName === 'function' ? (() => { try { return deps.selfName(); } catch (_) { return null; } })() : null;
  const held = [];
  for (const a of shared) {
    held.push(`artist:${a}`);
    for (const x of svcs) held.push(tc.servicePartition(a, x));
  }
  live.running = { changeId, label, accountIds: ids.slice(), by, artists };
  try {
    // Catch up first: the copy and the tool start from the team's numbers.
    if (s.catchUp) {
      for (const a of shared) {
        for (const x of svcs) {
          try {
            await s.catchUp(tc.servicePartition(a, x), set.lease(x), { artistId: artistOf.get(a) });
          } catch (err) {
            return { ok: false, team: true, code: (err && err.code) || 'E_SERVICE_CATCHUP', error: `${label} did not run: this computer could not catch up with the team’s latest ${tc.serviceShortLabel(x)} numbers for ${_name(deps, a)} first, so nothing was changed.` };
          }
        }
      }
    }
    // Review 6 F3: the local run holds the publish gate: an in-flight base or
    // service publish of these partitions finishes first, and none starts until
    // the outcome is known (an unknown one stays held by the journal).
    const ran = await s.gate.exclusive(held, async () => {
      const work = _workFor(s.workRoot, changeId);
      const pin = { at: new Date().toISOString(), token: crypto.randomBytes(9).toString('hex') };
      const doc = {
        changeId, tool: toolId, args: args === undefined ? null : args, label, by, phase: 'prepared', accountIds: ids, artistOf: Object.fromEntries(artistOf),
        services: svcs, held, pin, work, heads: [], built: [],
      };
      try {
        s.journal.write(doc);
        _makeCopy(s, s.getDb(), work, files);
      } catch (e) {
        _finish(s, doc);
        const disk = e && e.code === 'E_BUNDLE_DISK';
        return { early: { ok: false, team: true, code: disk ? 'E_BUNDLE_DISK' : 'E_BUNDLE_SNAPSHOT', error: disk
          ? `${label} did not run: ${WORDS.diskBefore}.`
          : `${label} did not run: this computer could not prepare it safely, so nothing was changed.` } };
      }

      let copy = null;
      let value;
      let outcome = null;
      const r = await set.runCommitAll(async (ctxs) => {
        try {
          copy = s.openDb(work.dbFile);
          value = await sandbox.run({ db: copy, dbPath: work.dbFile, filesDir: work.dir, pin, skipBackup: true }, () => commit({ db: copy, working: true }));
        } catch (err) {
          _close(copy); copy = null;
          _finish(s, doc);
          throw err;
        }
        if (!isApplied(value)) {
          // The tool changed nothing: nothing to share, nothing to change here.
          _close(copy); copy = null;
          _finish(s, doc);
          outcome = { state: 'nothing' };
          return value;
        }
        let built;
        try {
          built = await s.bundle.build({
            changeId, accounts: shared.map((a) => ({ accountId: a, artistId: artistOf.get(a) })), services: svcs, leases: ctxs,
            source: { dbPath: work.dbFile, db: copy, accounts: _accountsOf(work) },
          });
          _close(copy); copy = null;
          _fsyncPath(work.dbFile);
          _fsyncPath(work.dir);
          s.journal.update({ phase: 'committing', heads: built.heads, built: built.built, tried: built.built });
        } catch (e) {
          _close(copy); copy = null;
          _finish(s, doc);
          outcome = { state: 'refused', code: (e && e.code) || 'E_BUNDLE_BUILD' };
          return value;
        }
        const c = await _commitWithRetry(s, { changeId, tool: toolId, label, heads: built.heads });
        if (c.state === 'committed') {
          outcome = await _applyLive(s, doc, c.heads ? _builtFor({ built: built.built }, c.heads) : built.built, commit, isApplied);
        } else if (c.state === 'refused') {
          _finish(s, doc);
          outcome = { state: 'refused', code: c.code };
        } else {
          try { s.journal.update({ phase: 'unknown' }); } catch (_) { /* 'committing' resumes the same way */ }
          outcome = { state: 'unknown', code: c.code };
        }
        return value;
      });
      _close(copy);
      return { r, outcome, value, doc };
    });
    if (ran.early) return ran.early;
    const { r, outcome, value, doc } = ran;
    if (!r || !r.ok) {
      // The tool never ran, or it threw on the copy: nothing changed here.
      const code = (r && r.code) || 'E_LEASE_COMMIT_FAILED';
      const error = code === 'E_LEASE_COMMIT_FAILED' && r && r.error ? String(r.error) : tc.commitRefusalMessage(r && r.service ? r.service : svcs[0], code);
      return { ok: false, team: true, code, committed: false, error };
    }
    if (!outcome || outcome.state === 'nothing') return { ok: true, team: true, value, share: 'shared', words: WORDS.shared };
    if (outcome.state === 'shared') {
      _note('shared', doc, { words: outcome.words, noUndo: outcome.noUndo });
      const out = { ok: true, team: true, value: outcome.value || value, share: 'shared', words: WORDS.shared };
      if (outcome.noUndo) { out.noUndo = true; out.shareError = outcome.words; }
      return out;
    }
    if (outcome.state === 'apply_failed') {
      const w = outcome.code === 'E_BUNDLE_DISK' ? WORDS.diskShort : WORDS.unknown;
      _note('unknown', doc, { words: w, error: outcome.error, code: outcome.code });
      return { ok: true, team: true, value, share: 'unknown', applyFailed: true, changeId, code: outcome.code, words: w, shareError: outcome.error };
    }
    if (outcome.state === 'unknown') {
      _note('unknown', doc, { words: WORDS.unknown });
      return { ok: true, team: true, value, share: 'unknown', changeId, code: outcome.code || null, words: WORDS.unknown, shareError: `${label} is not on this computer yet: ${WORDS.unknown}. It shows here once the team confirms it.` };
    }
    const words = _refusalWords(label, outcome.code);
    _note('not_shared', doc, { words });
    return { ok: false, team: true, code: outcome.code, nothingChanged: true, share: 'not_shared', error: words };
  } finally {
    live.running = null;
    try { await set.release(); } catch (_) { /* best effort */ }
  }
}

let _resuming = null;
/**
 * Settle the bundle the journal records. Safe any time (start, reconnect, the
 * retry tick, before a new owner tool); one at a time.
 * -> { ok, done, state?, words?, waiting?, code? } -- done is true when nothing is left.
 */
function resumeBundle(deps = {}) {
  try { _requireSettleDeps(_seams(deps)); } catch (e) { return Promise.reject(e); }
  if (_resuming) return _resuming;
  _resuming = _resumeGated(deps).finally(() => { _resuming = null; });
  return _resuming;
}

// Review 6 F3: settling holds the publish gate for the journal's partitions.
async function _resumeGated(deps) {
  const s = _seams(deps);
  let doc = null;
  try { doc = s.journal.read(); } catch (_) { doc = null; }
  if (!doc) return _resume(deps, { gated: false });
  return s.gate.exclusive(doc.held || null, () => _resume(deps, { gated: true }));
}

async function _resume(deps, { gated = true } = {}) {
  const s = _seams(deps);
  // A run in this process owns its own journal and working folder.
  if (live.running) return { ok: false, done: false, waiting: true, code: 'E_BUNDLE_RUNNING', words: WORDS.unknown };
  let doc;
  try { doc = s.journal.read(); } catch (e) { return { ok: false, done: false, corrupt: true, code: e.code || 'E_BUNDLE_JOURNAL_CORRUPT', error: e.message }; }
  if (!doc) { _sweep(s); return { ok: true, done: true, nothing: true }; }
  // Written after the ungated read: settled by the next call, under the gate.
  if (!gated) return { ok: false, done: false, waiting: true, code: 'E_BUNDLE_RUNNING', words: WORDS.unknown };
  _sweep(s, doc.work && doc.work.dir);
  const waiting = (code, extra = {}) => ({ ok: false, done: false, waiting: true, code: code || 'E_RELAY_OFFLINE', words: code === 'E_BUNDLE_DISK' ? WORDS.diskShort : WORDS.unknown, ...extra });
  const notSharedDone = (code, words) => {
    _finish(s, doc);
    _note('not_shared', doc, { words });
    return { ok: true, done: true, state: 'not_shared', code, words };
  };
  if (doc.phase === 'prepared') {
    // Nothing was sent; the live database was never touched.
    return notSharedDone('E_BUNDLE_UNSENT', `${doc.label} did not finish before the app closed. ${WORDS.notShared}.`);
  }
  if (!s.bundle) return waiting('E_BUNDLE_UNAVAILABLE');
  const run = _replayFor(s, doc);
  const sharedDone = (out) => {
    if (out.state !== 'shared') {
      _note('unknown', doc, { words: out.code === 'E_BUNDLE_DISK' ? WORDS.diskShort : WORDS.unknown, error: out.error || null, code: out.code });
      return waiting(out.code, { error: out.error });
    }
    _note('shared', doc, { words: out.words, noUndo: out.noUndo });
    return { ok: true, done: true, state: 'shared', words: WORDS.shared, ...(out.noUndo ? { noUndo: true, detail: out.words } : {}) };
  };
  const applyNow = async (built) => sharedDone(await _quiesced(s, doc, () => _applyLive(s, doc, built, run)));

  if (doc.phase === 'applying') {
    const built = doc.landed || doc.built || [];
    // A crash after the live change: every service partition already holds what
    // was committed (they were held) -> the tool ran here; just record it.
    let hs = [];
    try { hs = s.bundle.hashes(built); } catch (_) { hs = []; }
    const svc = hs.filter((h) => h.kind === 'service');
    const base = hs.filter((h) => h.kind === 'base');
    const done = hs.length > 0 && svc.every((h) => h.have === h.want) && (svc.length > 0 || base.every((h) => h.have === h.want));
    if (done) {
      await s.bundle.recordLanded(built);
      _finish(s, doc);
      _note('shared', doc, { words: WORDS.shared });
      return { ok: true, done: true, state: 'shared', words: WORDS.shared };
    }
    return applyNow(built);
  }

  const st = await s.bundle.status(doc.changeId);
  if (!st || !st.ok) return waiting((st && st.code) || 'E_RELAY_OFFLINE');
  if (st.state === 'committed') return applyNow(_builtFor(doc, st.heads));
  // Discard it here ONLY when the server says no bundle_commit of it can ever
  // land (review 5 F1); 'committed' -> apply; no answer -> keep checking.
  const notShared = async (code, { cancelled = false } = {}) => {
    if (!cancelled) {
      const c = await _cancel(s, doc.changeId);
      if (c.state === 'committed') {
        let now = doc;
        try { now = s.journal.read() || doc; } catch (_) { now = doc; }
        return applyNow(_builtFor(now, c.heads));
      }
      if (c.state !== 'cancelled') return waiting(c.code);
    }
    return notSharedDone(code, _refusalWords(doc.label, code));
  };
  if (st.state === 'cancelled') return notShared('E_BUNDLE_CANCELLED', { cancelled: true });
  // Missing: send it again (rebuilt from the working copy) while nobody moved
  // its partitions (fresh leases).
  const work = doc.work || null;
  if (!work || !work.dbFile || !fs.existsSync(work.dbFile)) return notShared('E_BUNDLE_NO_COPY');
  const baseOnly = !(doc.services || []).length;
  if (!baseOnly && (!s.lease || typeof s.lease.acquireSet !== 'function')) return waiting('E_LEASE_OFFLINE');
  const artistOf = doc.artistOf || {};
  const accounts = Object.keys(artistOf).filter((a) => doc.accountIds.includes(a));
  let got;
  if (baseOnly) got = { ok: true, set: _localSet() };
  else {
    try {
      got = await s.lease.acquireSet((doc.services || []).map((x) => ({ service: x, kind: 'reorganise', artistId: artistOf[accounts[0]] || null, accountId: accounts[0] || null })));
    } catch (_) { got = { ok: false, code: 'E_LEASE_OFFLINE', reason: 'network' }; }
  }
  if (!got || !got.ok || !got.set) {
    const code = (got && got.code) || 'E_LEASE_OFFLINE';
    // Release 18 sync-wire: a local gate (before the team cutover) is not an
    // answer about the bundle either: it waits, never cancels.
    if (code === 'E_LEASE_OFFLINE' || code === 'E_LEASE_BUSY' || code === 'E_LEASE_TIMEOUT'
      || code === 'E_LEASE_PRE_CUTOVER' || code === 'E_LEASE_GATE') return waiting(code);
    // A refusal (another holder, maybe this Mac's own earlier leases) is not
    // an answer about the bundle: bundle_cancel decides.
    return notShared(code);
  }
  const set = got.set;
  try {
    const hs = await s.bundle.heads();
    if (!hs.ok) return waiting(hs.code);
    const moved = (doc.heads || []).some((h) => {
      const cur = hs.heads.get(h.partition_key);
      return (cur ? Number(cur.seq) : 0) !== Number(h.base_seq);
    });
    if (moved) return await notShared('E_BUNDLE_STALE');
    let outcome = null;
    const r = await set.runCommitAll(async (ctxs) => {
      let built;
      let copy = null;
      try {
        copy = s.openDb(work.dbFile);
        const prevSeqs = {};
        for (const h of doc.heads || []) if (/^artist:[^:]+$/.test(h.partition_key)) prevSeqs[h.partition_key] = Number(h.seq);
        built = await s.bundle.build({
          changeId: doc.changeId, accounts: accounts.map((a) => ({ accountId: a, artistId: artistOf[a] })), services: doc.services || [], leases: ctxs, prevSeqs,
          source: { dbPath: work.dbFile, db: copy, accounts: _accountsOf(work) },
        });
        // Every attempt stays remembered: an earlier one may be what lands.
        s.journal.update((d) => ({ ...d, phase: 'committing', heads: built.heads, built: built.built, tried: [...(d.tried || d.built || []), ...built.built] }));
      } catch (e) {
        outcome = { state: 'waiting', code: (e && e.code) || 'E_BUNDLE_BUILD' };
        return;
      } finally { _close(copy); }
      const c = await _commitWithRetry(s, { changeId: doc.changeId, tool: doc.tool, label: doc.label, heads: built.heads, priorUnknown: true });
      if (c.state === 'committed') {
        let now = doc;
        try { now = s.journal.read() || doc; } catch (_) { now = doc; }
        outcome = { state: 'committed', built: c.heads ? _builtFor(now, c.heads) : built.built };
      } else if (c.state === 'refused') outcome = { state: 'refused', code: c.code, cancelled: !!c.cancelled };
      else { try { s.journal.update({ phase: 'unknown' }); } catch (_) { /* resumes the same */ } outcome = { state: 'unknown', code: c.code }; }
    });
    if (!r || !r.ok) return waiting((r && r.code) || 'E_LEASE_COMMIT_FAILED');
    if (outcome && outcome.state === 'committed') return await applyNow(outcome.built);
    if (outcome && outcome.state === 'refused') return await notShared(outcome.code, { cancelled: outcome.cancelled });
    return waiting(outcome && outcome.code);
  } finally {
    try { await set.release(); } catch (_) { /* best effort */ }
  }
}

/**
 * The bundle for the UI (no row data): null | { corrupt: true, error }
 *   | { changeId, label, state: 'sharing' | 'unknown' | 'shared' | 'not_shared', words, accountIds, since }
 * 'shared' / 'not_shared' are the last outcome seen by this process.
 */
function bundleStatus(deps = {}) {
  const s = _seams(deps);
  let doc;
  try { doc = s.journal.read(); } catch (e) { return { corrupt: true, code: e.code, error: e.message }; }
  const artistsOf = (ids) => _list((ids || []).map((a) => _name(deps, a)));
  if (live.running && (!doc || doc.changeId === live.running.changeId)) {
    const r = live.running;
    return { changeId: r.changeId, label: r.label, state: 'sharing', words: sharingWords(r.by, r.artists), accountIds: r.accountIds.slice(), since: doc ? doc.createdAt : null };
  }
  if (doc) {
    const err = live.last && live.last.changeId === doc.changeId && live.last.error ? live.last.error : null;
    const disk = _isDiskHeld(doc) || !!(live.last && live.last.changeId === doc.changeId && live.last.code === 'E_BUNDLE_DISK');
    return { changeId: doc.changeId, label: doc.label, state: 'unknown', words: disk ? WORDS.diskShort : _heldWords(doc), accountIds: doc.accountIds.slice(), since: doc.createdAt || null, artists: artistsOf(doc.accountIds), ...(disk ? { cause: 'disk' } : {}), ...(err ? { error: err } : {}) };
  }
  if (live.last && (live.last.state === 'shared' || live.last.state === 'not_shared')) {
    return { changeId: live.last.changeId, label: live.last.label, state: live.last.state, words: live.last.state === 'shared' ? WORDS.shared : WORDS.notShared, detail: live.last.words || null, accountIds: live.last.accountIds.slice(), since: live.last.at };
  }
  return null;
}

/**
 * Review 9 F1: the artists of the bundle the journal records (none, or an
 * unreadable journal: []), so team/owner-tool-lock takes their locks together
 * with the tool's own, in one sorted acquisition.
 */
function pendingAccountIds(deps = {}) {
  try {
    const doc = _seams(deps).journal.read();
    return doc && Array.isArray(doc.accountIds) ? doc.accountIds.filter((a) => typeof a === 'string' && a) : [];
  } catch (_) { return []; }
}

/** Review 9 LOW (a): 'disk' while the pending bundle waits for free disk space, else null. */
function pendingCause(deps = {}) {
  try { return _isDiskHeld(_seams(deps).journal.read()) ? 'disk' : null; } catch (_) { return null; }
}

/** True while the journal holds `localPartition` (or cannot be read: fail closed). */
function journalCovers(localPartition, deps = {}) {
  try { return _seams(deps).journal.covers(localPartition); } catch (_) { return true; }
}

// Tests only.
function _resetLive() { live.running = null; live.last = null; }

module.exports = { runBundle, resumeBundle, bundleStatus, journalCovers, pendingAccountIds, pendingCause, servicesTouched, sharingWords, WORDS, _resetLive };
