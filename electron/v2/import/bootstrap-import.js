'use strict';

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const log = require('electron-log');
const importState = require('./import-state');
const { importAccounts } = require('./import-accounts');
const { importAnalyticsForAccount } = require('./import-analytics');
const { importPostIndexForAccount } = require('./import-post-index');
const { importCommentsForAccount } = require('./import-comments');
const { getDbSafe } = require('../db/helpers/db-safe');
// FIX-154: the SAME local-date helper the store writers name files with. This
// module stays Electron-agnostic, and `store/shared/local-date` carries no
// `require('electron')` precisely so both sides can share one calendar.
const { localDateKeyFromStamp } = require('../../store/shared/local-date');

let _userDataPath = null;

// ONB-12: a fire-and-forget bootstrap import is invisible to anything that
// queries a read model while it's running — those reads see confidently-wrong
// empty/partial data with no signal that more is coming, and nothing ever
// tells them to look again once it lands. This module stays Electron-agnostic
// (same reasoning as init()'s own comment: no `require('electron')` here so
// it can be unit-tested directly), so it exposes the fact of start/finish two
// ways rather than pushing to a renderer itself:
//   - `bootstrapEvents` (a bare EventEmitter, same shape as atomic-write.js's
//     `storageEvents` bus) — main.js is the only module that knows about
//     BrowserWindow, so IT subscribes here and forwards to every renderer,
//     mirroring the storageEvents → 'storage:health' bridge exactly.
//   - `getBootstrapStatus()` — a synchronous in-memory read for a renderer
//     that boots (or re-focuses) mid-backfill, before any push has reached it.
const bootstrapEvents = new EventEmitter();
let _status = { running: false, startedAt: null, finishedAt: null };

function getBootstrapStatus() {
  return { ..._status };
}

// Called by main.js to tell us where userData lives (avoids Electron dep in this module)
function init(userDataPath) {
  _userDataPath = userDataPath;
  importState.init(userDataPath);
}

function _getAccountsData() {
  const accountsPath = path.join(_userDataPath, 'accounts.json');
  if (!fs.existsSync(accountsPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
    if (!parsed || !Array.isArray(parsed.accounts)) return null;
    return parsed;
  } catch (_) { return null; }
}

// ONB-9: sqlite-import-state.json's 'complete' marker is a claim, not proof.
// A workspace-transfer import that landed a partial/db-less bundle, or a
// sqlite file replaced by hand, can leave the state file saying "done" against
// a database that has never actually seen this account — which, since the
// caller skips entirely once every account looks complete, means the DB stays
// PERMANENTLY empty. Ground the 'complete' marker against a cheap row check on
// the canonical `accounts` table (populated by importAccounts/mirrorAccountsData)
// before trusting it.
function _accountRowPresent(db, accountId) {
  try {
    const row = db.prepare('SELECT 1 AS ok FROM accounts WHERE id = ? LIMIT 1').get(accountId);
    return Boolean(row);
  } catch (e) {
    log.warn(`[import] row-presence check failed for account ${accountId} — treating as not present:`, e.message);
    return false;
  }
}

// FIX-154: the gate used to be one-shot — once an account was marked
// 'complete' it was skipped FOREVER, so dated JSON written into the profile
// later (e.g. a scrape run by an older build of the app) never reached SQLite;
// the only escape was an empty DB. The per-file importers are already
// incremental and idempotent, so only the gate had to learn about freshness.
//
// The watermark is a per-account `last_imported_through` date (plus the ISO
// stamp of the run that set it). An account re-opens when the analytics dir
// holds a dated file NEWER than that date. Nothing else about the gate moves.
const DATED_FILE_RE = /^[a-z]+(?:_\d+)?-(\d{4}-\d{2}-\d{2})\.json$/;

function _listDatedFiles(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  const out = [];
  for (const name of names) {
    const m = name.match(DATED_FILE_RE);
    if (!m) continue;
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(path.join(dir, name)).mtimeMs; } catch (_) { mtimeMs = 0; }
    out.push({ date: m[1], mtimeMs });
  }
  return out;
}

// Both dated-file families the importers read: daily snapshots in the account
// dir and comment snapshots in its `comments/` subdir. post-index.json is NOT
// dated, so it can't participate in the watermark; it is simply re-run (it is
// idempotent) whenever the account re-opens for some other reason.
function _accountDatedFiles(dataDir, accountId) {
  const base = path.join(dataDir, accountId);
  return _listDatedFiles(base).concat(_listDatedFiles(path.join(base, 'comments')));
}

// Baseline inference for a state entry with no usable recorded watermark.
// Chosen inference: the COMPLETION timestamp, not "the max dated file present
// now". Elias-dated-file-now would swallow exactly the files this fix exists to
// catch (anything written after that completion is <= the max, so it would look
// already-imported). Completion-date is also the safe side of the other error:
// files dated at or before the moment the account was marked complete were, by
// construction, imported by that run — so nothing before the baseline is
// re-imported and no implicit full re-import happens. An entry with an
// unparseable/absent completion stamp yields a null baseline, which is treated
// as "no freshness signal" — i.e. exactly the old behaviour, never a full
// re-import.
//
// FIX-154 (west-of-UTC permanent-skip hole): this baseline is compared against
// dated FILENAMES, and those filenames are stamped with the LOCAL date
// (analytics-store.js -> _localDateKey). Deriving the baseline with
// `String(stamp).slice(0, 10)` read the UTC date instead, so the two lived on
// different calendars. West of UTC they disagree for the whole local evening:
// an import completing at 19:00 US Central (= 00:00 UTC next day) produced a
// baseline one local day AHEAD of every file the scraper then wrote that same
// evening. Those files were neither strictly-newer-dated nor on the boundary
// day, so they were skipped — permanently, once the next day's floor locked in.
// The baseline therefore goes through the writers' OWN local-date helper.
//
// DST: `localDateKeyFromStamp` reads wall-clock date fields in the host zone
// and does no offset arithmetic, so both transitions are handled by
// construction (see the note in electron/store/shared/local-date.js). The
// boundary-day mtime rule below keys off `wm.through` — now the corrected
// local date — and compares absolute epoch millis on both sides, which are
// zone- and DST-independent.
function _watermarkFor(entry) {
  if (!entry || typeof entry !== 'object') return { through: null, at: 0 };
  if (typeof entry.last_imported_through === 'string'
      && /^\d{4}-\d{2}-\d{2}$/.test(entry.last_imported_through)) {
    const at = Date.parse(entry.last_imported_at || entry.last_attempt_at || '');
    return { through: entry.last_imported_through, at: Number.isFinite(at) ? at : 0 };
  }

  // FIX-154: an EXPLICITLY recorded `last_imported_through: null` is its own
  // case, not a legacy entry. It means "this run completed the account and
  // found zero dated files", so there is no watermark floor to honour — but
  // the run itself is a real, trustworthy boundary. Baseline it on the
  // local-date of that run's own stamp (`last_imported_at`, the run START,
  // which is stricter than the completion time and is what the boundary-day
  // mtime rule wants), falling back to the completion stamp. This is exactly
  // the account in the reproduction: brand-new, marked complete with no files,
  // then scraped the same local evening.
  if (entry.last_imported_through === null
      && Object.prototype.hasOwnProperty.call(entry, 'last_imported_through')) {
    const stamp = entry.last_imported_at || entry.last_attempt_at || '';
    const at = Date.parse(stamp);
    if (!Number.isFinite(at)) return { through: null, at: 0 };
    return { through: localDateKeyFromStamp(stamp), at };
  }

  // Legacy entry written before watermarks existed: no watermark keys at all.
  const at = Date.parse(entry.last_attempt_at || '');
  if (!Number.isFinite(at)) return { through: null, at: 0 };
  return { through: localDateKeyFromStamp(entry.last_attempt_at), at };
}

// Returns the inclusive date floor to re-import from, or null when the account
// is up to date. Two triggers, both bounded:
//   - a file dated strictly after the watermark (the ordinary "new scrape" case)
//   - a file dated exactly ON the watermark day that was rewritten after the
//     run that set it (re-scraping the same day). Restricting the mtime test to
//     the boundary day is deliberate: an mtime test over ALL files would turn a
//     bulk profile copy/rsync (which restamps every file) into a full re-import.
// The two sides of the boundary-day mtime test come from DIFFERENT precisions:
// `wm.at` is Date.parse() of an ISO stamp, which is whole milliseconds, while
// `fs.statSync().mtimeMs` is a float carrying the filesystem's sub-millisecond
// resolution (nanoseconds on APFS). Comparing them raw makes a file written in
// the SAME millisecond the run started read as "rewritten after the run"
// (mtime 1788160827213.49 > parse 1788160827213), so a just-imported account
// spuriously re-opens on the next pass. Normalise the mtime down to the
// watermark's whole-millisecond grid before comparing. Same-millisecond is
// treated as not-newer: the run reads each file after stamping its start, so a
// file whose mtime is inside the start millisecond was covered by that run, and
// a genuine later rescrape is seconds away, never microseconds.
function _mtimeMsFloor(mtimeMs) {
  return Number.isFinite(mtimeMs) ? Math.floor(mtimeMs) : 0;
}

function _freshnessFloor(entry, files) {
  const wm = _watermarkFor(entry);
  if (!wm.through) return null;
  let floor = null;
  for (const f of files) {
    const isNew = f.date > wm.through
      || (f.date === wm.through && wm.at > 0 && _mtimeMsFloor(f.mtimeMs) > wm.at);
    if (!isNew) continue;
    if (floor === null || f.date < floor) floor = f.date;
  }
  return floor;
}

function _maxDate(files) {
  let max = null;
  for (const f of files) if (max === null || f.date > max) max = f.date;
  return max;
}

async function runBootstrapImport() {
  const db = getDbSafe();
  if (!db) {
    log.warn('[import] SQLite not ready — skipping bootstrap import');
    return;
  }
  if (!_userDataPath) {
    log.warn('[import] init(userDataPath) not called — skipping bootstrap import');
    return;
  }

  const accountsData = _getAccountsData();
  if (!accountsData) {
    log.info('[import] accounts.json not found — skipping bootstrap import');
    return;
  }

  const { accounts } = accountsData;
  const dataDir = path.join(_userDataPath, 'analytics-data');
  const hasAnalyticsDir = fs.existsSync(dataDir);

  const statuses = importState.getAllAccountStatuses();
  // ONB-9: don't trust a 'complete' status marker on its own — confirm the
  // account actually has rows in the DB. A complete-marked state file paired
  // with an empty/missing DB must re-import, not be treated as done forever.
  // FIX-154: `floors` carries the per-account inclusive date floor for a
  // freshness re-open. A full import (never complete, or the ONB-9 row-presence
  // escape) has no floor and imports everything, exactly as before.
  const floors = new Map();
  const pending = accounts.filter(a => {
    if (!a.id) return false;
    if (statuses[a.id]?.status !== 'complete') return true;
    if (!_accountRowPresent(db, a.id)) return true;
    if (!hasAnalyticsDir) return false;
    const floor = _freshnessFloor(statuses[a.id], _accountDatedFiles(dataDir, a.id));
    if (floor === null) return false;
    floors.set(a.id, floor);
    log.info(`[import] account ${a.id} re-opened by newer dated files (from ${floor})`);
    return true;
  });

  if (pending.length === 0 && accounts.length > 0) {
    log.info('[import] skipped: all accounts up to date');
    return;
  }

  log.info(`[import] start (pending=${pending.length})`);
  importState.setBootstrapStarted();
  // FIX-154: stamp the watermark with the run's START, not its end — a file
  // written while the import is in flight then reads as newer than the
  // watermark and is picked up next launch instead of being silently missed.
  const runStartedAt = new Date().toISOString();

  // ONB-12: mark + broadcast BEFORE any import work runs, and unconditionally
  // clear it in `finally` — a per-account failure is already caught below and
  // must never leave `running:true` stuck for the rest of the process
  // lifetime (that would make every future honest-in-progress check lie).
  _status = { running: true, startedAt: new Date().toISOString(), finishedAt: null };
  // WARN-3: `emit` runs subscribers SYNCHRONOUSLY, so a single throwing 'start'
  // listener used to propagate out of this function BEFORE the try below was
  // ever entered — leaving `running:true` stranded for the rest of the process
  // lifetime, which made every later "is an import in progress?" check lie and
  // refused every subsequent import as already-running. (The comment above
  // claimed the `finally` clears it unconditionally; that was only true once
  // control actually reached the try.) A listener's bug is not this import's
  // business: the event is announced on a best-effort basis and a bad
  // subscriber can neither strand the state nor abort the run.
  _emitSafely('start', 'start');

  try {
    // Always import accounts (regardless of analytics-data presence)
    try {
      importAccounts(accountsData);
    } catch (e) {
      log.error('[import] accounts import failed:', e.message);
    }

    let ok = 0;
    let failed = 0;
    let skipped = 0;

    for (const account of pending) {
      // Yield control to avoid blocking the main thread
      await new Promise(r => setImmediate(r));

      try {
        let snapshots = { count: 0 };
        let posts = { count: 0 };
        let comments = { count: 0 };
        // FIX-154: null floor = full import (unchanged path). A floor is only
        // ever set for an account that was already complete, so restricting to
        // it cannot lose history — and it keeps upsertDailySnapshot's DO UPDATE
        // off every historical row on a re-open.
        // D21 (2026-09-27 optimize-16 held-writes): both importers now run
        // INSERT-ONLY (existing snapshot days and post rows are never
        // rewritten; removed posts get no metric points), so a re-open can only
        // ADD what SQLite is missing. The FIX-154 re-open itself is kept: it is
        // what heals a capture whose SQLite mirror failed after the JSON write.
        const sinceDate = floors.get(account.id) || null;
        let datedFiles = [];

        if (hasAnalyticsDir) {
          datedFiles = _accountDatedFiles(dataDir, account.id);
          snapshots = importAnalyticsForAccount(account.id, dataDir, { sinceDate });
          await new Promise(r => setImmediate(r));
          // post-index.json carries no date, so it can't be floored; it is
          // idempotent and comments resolution depends on its rows.
          posts = importPostIndexForAccount(account.id, dataDir);
          await new Promise(r => setImmediate(r));
          comments = importCommentsForAccount(account.id, dataDir, { sinceDate });
        }

        // Advance the watermark to the newest dated file this account has been
        // carried through, never backwards (an existing watermark past the
        // newest file on disk — e.g. files pruned — must stay put).
        const prevThrough = _watermarkFor(statuses[account.id]).through;
        const seenMax = _maxDate(datedFiles);
        let through = prevThrough;
        if (seenMax && (!through || seenMax > through)) through = seenMax;

        importState.markAccountComplete(account.id, {
          snapshots: snapshots.count,
          posts: posts.count,
          comments: comments.count,
        }, { lastImportedThrough: through, lastImportedAt: runStartedAt });
        log.info(`[import] account ${account.id} done (snap=${snapshots.count} posts=${posts.count} comments=${comments.count})`);
        ok++;
      } catch (e) {
        importState.markAccountFailed(account.id, e.message);
        log.error(`[import] account ${account.id} failed: ${e.message}`);
        failed++;
      }
    }

    // Accounts already complete from previous boots
    skipped = accounts.length - pending.length;

    log.info(`[import] complete (ok=${ok} failed=${failed} skipped=${skipped})`);
  } finally {
    _status = { ..._status, running: false, finishedAt: new Date().toISOString() };
    // Same guard: a throwing 'finish' subscriber must not replace whatever error
    // the try was already propagating (a throw from a `finally` silently
    // discards the original one).
    _emitSafely('finish', 'finish');
  }
}

// WARN-3: announce a lifecycle event without letting a subscriber's throw
// escape into this module's control flow. Emission is best-effort by design —
// the import's state machine is never contingent on a listener behaving.
function _emitSafely(event, reason) {
  try {
    bootstrapEvents.emit(event, { reason, ...getBootstrapStatus() });
  } catch (e) {
    try {
      log.error(`[import] '${event}' subscriber threw (ignored):`, e && e.message);
    } catch (_) { /* logging must never be the thing that breaks the import */ }
  }
}

module.exports = {
  init, runBootstrapImport, _accountRowPresent,
  _watermarkFor, _freshnessFloor, _accountDatedFiles,
  bootstrapEvents, getBootstrapStatus,
};
