'use strict';

// electron/backup-service.js — nightly automatic database backups and Restore
// (1.6 B5, owner decision 2026-09-30: "nightly automatic database backup,
// keep 14, shown on the Status screen with Restore").
//
// MAIN PROCESS ONLY. The renderer never schedules or copies anything; it reads
// `backup:list` and asks for `backup:restore`.
//
// NIGHTLY JOB. Once per local day, around 03:00 while the app runs (a 5-minute
// unref'd tick). If the app was not running at 03:00, it catches up at launch
// when the newest nightly copy is more than 24 h old. Each run:
//   - skips (without failing) when free disk is under 2x the database size;
//   - writes an online copy (node:sqlite's backup API, else VACUUM INTO — never
//     a raw file copy of the live WAL database), verified with PRAGMA
//     quick_check on the copy opened read-only; a bad copy is deleted and the
//     failure recorded;
//   - keeps the newest 14 nightly copies. Pre-migration, manual and pre-restore
//     copies are never pruned by this rule (backup.js applyNightlyRetention).
// One attempt per local day, success or not, so a failing disk is not hammered.
// The outcome is written to <backups>/nightly-state.json for the Status row.
// Switch: settings.nightlyBackups, read `!== false` (default ON).
//
// RESTORE. restore({ name, confirm:true }):
//   1. the name must be a plain backup filename inside the app's backups
//      folder (no separators, no traversal, a regular file, not a symlink);
//   2. the copy is staged beside the live database and validated there:
//      quick_check (a damaged copy is refused as 'corrupt'), and its schema
//      head must be <= this app's (a newer copy is refused with a clear message);
//   3. collection is quiesced (in-flight captures drain and commit) and only
//      THEN a `pre-restore` safety copy of the current database is made
//      (verified; if it fails nothing is touched and the database stays open);
//   4. the database is checkpointed — a checkpoint that cannot fold the WAL
//      refuses the restore with the database still open — then closed, the
//      staged file renamed over the live one (one atomic rename on the same
//      volume) and only after that the stale WAL sidecars removed, so a failed
//      rename leaves the original database and its WAL whole;
//   5. the app relaunches.
//
// LIST. Every copy gets the cheap read-only checks (SQLite magic, the header's
// own page count against the file size, and a peek at its schema) before it is
// offered — about a millisecond per copy, so the sheet never stalls the main
// process. Then a background pass runs the full PRAGMA quick_check on each copy
// not yet checked, one at a time in a worker thread (never on the main
// process), and records the verdict in <backups>/backup-checks.json keyed by
// name, size and mtime, so it survives a relaunch and is not redone. While it
// runs list() says `checking: true` and the sheet re-reads. A copy that fails
// any check, or that a restore attempt found damaged, is listed as `damaged`,
// after the healthy ones, and cannot be restored. restore() still runs its own
// quick_check on the staged copy.
//
// PRE-APPLY (1.8 sync safety net). takePreApplySnapshot({ heads, role,
// appVersion }) takes one verified copy right before the app applies a team
// update, with a JSON sidecar naming the team heads it preceded; the newest 10
// are kept (backup.js applyPreApplyRetention). Low disk (under 2x the database
// size) skips it with E_SNAPSHOT_SKIPPED — owner policy: the team update still
// applies and the caller records "no undo point". A second call within 60 s
// for the same heads reuses the copy just made. Restoring a pre-apply copy
// records its heads in <userData>/editions/declined-heads.json before the
// relaunch, so the receiver does not silently re-apply the update just undone
// (readDeclinedHeads / clearDeclinedHead below).
//
// Seams: createBackupService(deps) takes every outside effect as a function
// so tests drive it with a fake clock and temp folders.

const fs = require('fs');
const path = require('path');
const bk = require('./v2/db/backup');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NIGHTLY_HOUR = 3;
const TICK_MS = 5 * 60 * 1000;
const LAUNCH_DELAY_MS = 2 * 60 * 1000;
const CATCH_UP_AFTER_MS = 24 * HOUR_MS;
const LOW_DISK_FACTOR = 2;
const STATE_FILE = 'nightly-state.json';
const STAGING_FILE = '.restore-staging.sqlite';
// Integrity verdicts per copy ({ damaged:[key], verified:[key] }, key =
// name|size|mtimeMs), so damage found once is remembered across relaunches
// (fix16 critic C6) and a verified copy is not re-read every launch.
const CHECKS_FILE = 'backup-checks.json';
// Team updates undone by restoring a pre-apply copy, keyed by server key.
const DECLINED_HEADS_FILE = 'declined-heads.json';
// A pre-apply copy with the same heads taken this recently is reused.
const PRE_APPLY_DEDUPE_MS = 60 * 1000;
// 1.8.4: a pre-sweep copy this fresh covers a retry or catch-up the same day.
const PRE_SWEEP_REUSE_MS = 6 * 60 * 60 * 1000;
// A write that lands on the connection while the safety copy is being made
// (an IPC handler that does not wait for the scrape gate) makes the copy stale:
// it is retaken this many times before the restore is refused as busy.
const SAFETY_RETRIES = 2;
const SAFETY_BUSY_ERROR = 'Data is still being written right now. Try again in a moment. Nothing was changed.';
const CHECKPOINT_BUSY_ERROR = 'Another process is reading the data (another copy of Fanmetrics, or a tool). Quit it and try again. Nothing was changed.';

// SELECT total_changes() on the live connection, or null when it cannot be read.
function _totalChanges(db) {
  try {
    const r = db && typeof db.prepare === 'function' ? db.prepare('SELECT total_changes() AS n').get() : null;
    return r && Number.isFinite(Number(r.n)) ? Number(r.n) : null;
  } catch (_) {
    return null;
  }
}

// The full quick_check, off the main process: a worker thread opens the copy
// read-only (rollback-mode copies only; the caller skips WAL-header ones, which
// a read-only open would give sidecars). → Promise<{ ok, detail } | { unknown:true }>;
// never rejects. `unknown` (no worker, no node:sqlite) records nothing.
const CHECK_WORKER_SRC = `
const { parentPort, workerData } = require('worker_threads');
let out;
let sqlite = null;
try { sqlite = require('node:sqlite'); } catch (_) { sqlite = null; }
if (!sqlite) out = { unknown: true };
else {
  let c;
  try {
    c = new sqlite.DatabaseSync(workerData.file, { readOnly: true });
    const rows = c.prepare('PRAGMA quick_check').all();
    const ok = rows.length === 1 && rows[0].quick_check === 'ok';
    out = { ok, detail: ok ? 'ok' : String((rows[0] && rows[0].quick_check) || 'failed').slice(0, 200) };
  } catch (err) {
    out = { ok: false, detail: String((err && err.message) || 'open failed').slice(0, 200) };
  } finally {
    if (c) { try { c.close(); } catch (_) {} }
  }
}
parentPort.postMessage(out);
`;
function checkFileInWorker(file) {
  return new Promise((resolve) => {
    let w;
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    try {
      const { Worker } = require('worker_threads');
      w = new Worker(CHECK_WORKER_SRC, { eval: true, workerData: { file } });
    } catch (_) { done({ unknown: true }); return; }
    w.once('message', (m) => done(m && typeof m === 'object' ? m : { unknown: true }));
    w.once('error', () => done({ unknown: true }));
    w.once('exit', () => done({ unknown: true }));
  });
}

function localDay(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function localAt(ms, hour) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, 0, 0, 0).getTime();
}

function _fileSize(p) {
  try { return fs.statSync(p).size; } catch (_) { return 0; }
}

// ── state file ──────────────────────────────────────────────────────────────

function readNightlyState(backupsDir) {
  if (!backupsDir) return null;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(backupsDir, STATE_FILE), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch (_) {
    return null;
  }
}

function writeNightlyState(backupsDir, state) {
  try {
    fs.mkdirSync(backupsDir, { recursive: true });
    const { atomicWriteSync } = require('./atomic-write');
    atomicWriteSync(path.join(backupsDir, STATE_FILE), Buffer.from(JSON.stringify(state), 'utf8'));
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * readNightlySummary(backupsDir, { enabled }) → the Status row's nightly facts:
 *   { enabled, lastAt, count, totalBytes, lastResult, lastAttemptAt }
 * lastAt is the newest nightly COPY on disk (the truth), lastResult the last
 * attempt's outcome ('ok' | 'failed' | 'skipped_low_disk' | null). null when
 * the folder cannot be read.
 */
function readNightlySummary(backupsDir, { enabled = true } = {}) {
  if (!backupsDir) return null;
  const files = bk.listBackupFiles(backupsDir);
  if (files === null) return null;
  const nightly = files.filter((f) => bk.NIGHTLY_FILE_RE.test(f.name));
  const state = readNightlyState(backupsDir) || {};
  const result = ['ok', 'failed', 'skipped_low_disk'].includes(state.lastResult) ? state.lastResult : null;
  return {
    enabled: enabled !== false,
    lastAt: nightly.length ? nightly[0].at : null,
    count: nightly.length,
    totalBytes: nightly.reduce((a, f) => a + f.bytes, 0),
    lastResult: result,
    lastAttemptAt: Number.isFinite(state.lastAttemptAt) ? state.lastAttemptAt : null,
  };
}

// ── declined team heads ─────────────────────────────────────────────────────

function _declinedHeadsPath(userDataDir) {
  return userDataDir ? path.join(userDataDir, 'editions', DECLINED_HEADS_FILE) : null;
}

/**
 * readDeclinedHeads(userDataDir) → { [serverKey]: { seq, sha256, at, snapshot } }.
 * The team updates the user undid by restoring a "Before team update" copy.
 * {} when missing or unreadable; malformed entries are dropped. Never throws.
 */
function readDeclinedHeads(userDataDir) {
  const p = _declinedHeadsPath(userDataDir);
  if (!p) return {};
  let v;
  try { v = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return {}; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  for (const [key, e] of Object.entries(v)) {
    if (!key || !e || typeof e !== 'object' || Array.isArray(e)) continue;
    const seq = Number(e.seq);
    if (!Number.isFinite(seq) || typeof e.sha256 !== 'string') continue;
    out[key] = {
      seq,
      sha256: e.sha256,
      at: typeof e.at === 'string' ? e.at : null,
      snapshot: typeof e.snapshot === 'string' ? e.snapshot : null,
    };
  }
  return out;
}

function _writeDeclinedHeads(userDataDir, map) {
  const p = _declinedHeadsPath(userDataDir);
  if (!p) return false;
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const { atomicWriteSync } = require('./atomic-write');
    atomicWriteSync(p, Buffer.from(JSON.stringify(map), 'utf8'));
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * recordDeclinedHeads(userDataDir, heads, { snapshot, nowMs }) — merge the
 * heads of a restored pre-apply copy into declined-heads.json (a later restore
 * naming the same server key replaces its entry). → true when written. Never throws.
 */
function recordDeclinedHeads(userDataDir, heads, { snapshot = null, nowMs = Date.now() } = {}) {
  const list = bk.normalizePreApplyHeads(heads);
  if (!userDataDir || !list.length) return false;
  const map = readDeclinedHeads(userDataDir);
  const at = new Date(nowMs).toISOString();
  for (const h of list) map[h.serverKey] = { seq: h.seq, sha256: h.sha256, at, snapshot };
  return _writeDeclinedHeads(userDataDir, map);
}

/**
 * clearDeclinedHead(userDataDir, serverKey) → true when an entry was removed
 * (the file is deleted once empty). Never throws.
 */
function clearDeclinedHead(userDataDir, serverKey) {
  if (!userDataDir || typeof serverKey !== 'string' || !serverKey) return false;
  const map = readDeclinedHeads(userDataDir);
  if (!Object.prototype.hasOwnProperty.call(map, serverKey)) return false;
  delete map[serverKey];
  if (Object.keys(map).length) return _writeDeclinedHeads(userDataDir, map);
  try { fs.unlinkSync(_declinedHeadsPath(userDataDir)); return true; } catch (_) { return false; }
}

// Order-independent identity of a heads list, for the 60 s duplicate guard.
function _headsKey(heads) {
  return JSON.stringify(heads.map((h) => [h.serverKey, h.localPartition || '', h.seq, h.sha256])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : (a[0] < b[0] ? -1 : 1))));
}

// ── restore path validation ─────────────────────────────────────────────────

/**
 * resolveBackupPath(backupsDir, name) → absolute path | null.
 * Accepts only a bare backup filename this app writes, resolving to a regular
 * file directly inside backupsDir. Everything else (separators, '..', NUL,
 * absolute paths, symlinks, other extensions) is refused.
 */
function resolveBackupPath(backupsDir, name) {
  if (!backupsDir || typeof name !== 'string') return null;
  if (!name || name.length > 200) return null;
  if (/[\\/\0]/.test(name) || name.includes('..') || name !== path.basename(name)) return null;
  const demotion = bk.DEMOTION_FILE_RE.test(name);
  if (!demotion && !bk.BACKUP_FILE_RE.test(name)) return null;
  // The edition host's before-reader / before-rejoin copies live in their own
  // folder beside the backups; they are restorable by the same bare name.
  const dir = demotion ? bk.demotionBackupDir(backupsDir) : path.resolve(backupsDir);
  const abs = path.resolve(dir, name);
  if (path.dirname(abs) !== dir) return null;
  try {
    const st = fs.lstatSync(abs);
    if (!st.isFile() || st.isSymbolicLink()) return null;
  } catch (_) {
    return null;
  }
  return abs;
}

// ── service ─────────────────────────────────────────────────────────────────

function defaultDeps() {
  const lazy = (fn) => { try { return fn(); } catch (_) { return null; } };
  return {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearTimeout: (t) => clearTimeout(t),
    clearInterval: (t) => clearInterval(t),
    db: () => lazy(() => require('./v2/db/helpers/db-safe').tryDb()),
    dbPath: () => lazy(() => require('./v2/db').getDatabasePath()),
    settings: () => lazy(() => require('./store/settings-store').loadSettings()),
    statfs: (dir) => new Promise((resolve, reject) => {
      if (typeof fs.statfs !== 'function') { reject(new Error('statfs unavailable')); return; }
      fs.statfs(dir, (err, st) => (err ? reject(err) : resolve(st)));
    }),
    appHead: () => bk.appSchemaHead(),
    // Not wrapped in lazy(): restore() must see a throw or { ok:false } so it
    // can refuse before closing the database (fix16 backup-migrate-r2-4).
    checkpointDb: () => require('./v2/db').checkpointDatabase('TRUNCATE'),
    closeDb: () => require('./v2/db').closeDatabase(),
    // The background integrity pass's checker; null turns the pass off.
    checkFile: checkFileInWorker,
    quiesce: (fn) => require('./scrape-gate').withWorkspaceQuiesced(fn),
    scheduleRelaunch: null, // supplied per call by the IPC handler (needs the sender)
    // PLAN-SYNC-1.7 R2: after the file swap, drop caches that describe the OLD
    // database (the edition reader's JSON status). Never throws.
    onRestored: () => lazy(() => require('./v2/sync/edition-sync-service')
      .resetAfterRestore(require('electron').app.getPath('userData'))),
    // Where editions/declined-heads.json lives.
    userDataDir: () => lazy(() => require('electron').app.getPath('userData')),
    log: lazy(() => require('electron-log')) || { info() {}, warn() {}, error() {} },
  };
}

function createBackupService(overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  let startedAt = null;
  let interval = null;
  let launchTimer = null;
  let running = false; // a nightly copy is being written
  let restoring = false; // a restore owns the database until relaunch
  const peekCache = new Map();
  let marks = null; // { dir, damaged:Set, verified:Set } — CHECKS_FILE, loaded once per folder
  let checking = null; // the background integrity pass in flight, or null

  const backupsDir = () => {
    let p = null;
    try { p = deps.dbPath(); } catch (_) { p = null; }
    return p ? path.join(path.dirname(p), 'backups') : null;
  };
  const enabled = () => {
    let s = null;
    try { s = deps.settings(); } catch (_) { s = null; }
    return !s || s.nightlyBackups !== false;
  };

  /**
   * isDue(nowMs, { launch }) — the scheduling rule (pure over the state file
   * and the folder):
   *   - never twice on one local day (an attempt counts, success or not);
   *   - at launch: due when the newest nightly copy is > 24 h old (or none);
   *   - otherwise: due once local time has passed 03:00 today and the app was
   *     already running before 03:00 (so a Mac asleep over 03:00 runs on wake).
   */
  function isDue(nowMs, { launch = false } = {}) {
    if (!enabled() || running || restoring) return false;
    const dir = backupsDir();
    if (!dir) return false;
    const state = readNightlyState(dir) || {};
    if (state.lastAttemptDay === localDay(nowMs)) return false;
    if (launch) {
      const summary = readNightlySummary(dir, { enabled: true });
      const lastAt = summary && summary.lastAt !== null ? summary.lastAt : null;
      if (lastAt === null || nowMs - lastAt > CATCH_UP_AFTER_MS) return true;
    }
    const at3 = localAt(nowMs, NIGHTLY_HOUR);
    return nowMs >= at3 && startedAt !== null && startedAt < at3;
  }

  /** Run one nightly backup now. → { ok, code?, path? } — never throws. */
  async function runNightly() {
    if (running || restoring) return { ok: false, code: 'busy' };
    const nowMs = deps.now();
    const dir = backupsDir();
    const db = deps.db();
    let dbFile = null;
    try { dbFile = deps.dbPath(); } catch (_) { dbFile = null; }
    if (!db || !dir || !dbFile) return { ok: false, code: 'no-db' };
    running = true;
    const state = { ...(readNightlyState(dir) || {}), lastAttemptDay: localDay(nowMs), lastAttemptAt: nowMs };
    try {
      // Low-disk skip: a copy needs about the database's size; require twice that.
      const dbBytes = _fileSize(dbFile) + _fileSize(`${dbFile}-wal`);
      let free = null;
      try {
        const st = await deps.statfs(path.dirname(dbFile));
        free = Number(st.bavail) * Number(st.bsize);
        if (!Number.isFinite(free)) free = null;
      } catch (_) { free = null; }
      if (free !== null && free < LOW_DISK_FACTOR * dbBytes) {
        state.lastResult = 'skipped_low_disk';
        writeNightlyState(dir, state);
        deps.log.warn(`[backup] nightly skipped: ${free} bytes free, needs ${LOW_DISK_FACTOR * dbBytes}`);
        return { ok: false, code: 'low-disk' };
      }
      const res = await bk.createVerifiedCopy({
        db, backupDir: dir, tag: bk.NIGHTLY_TAG, nowMs,
        ...(typeof deps.verifyCopy === 'function' ? { verify: deps.verifyCopy } : {}),
      });
      if (!res.ok) {
        state.lastResult = 'failed';
        writeNightlyState(dir, state);
        return { ok: false, code: res.code };
      }
      bk.applyNightlyRetention(dir, bk.MAX_NIGHTLY_BACKUPS, res.path);
      state.lastResult = 'ok';
      state.lastOkAt = nowMs;
      writeNightlyState(dir, state);
      return { ok: true, path: res.path };
    } catch (err) {
      state.lastResult = 'failed';
      writeNightlyState(dir, state);
      deps.log.error('[backup] nightly failed:', err && err.message);
      return { ok: false, code: 'backup-failed' };
    } finally {
      running = false;
    }
  }

  // Free bytes on the database's volume, or null when unknown.
  async function _freeBytes(dbFile) {
    try {
      const st = await deps.statfs(path.dirname(dbFile));
      const free = Number(st.bavail) * Number(st.bsize);
      return Number.isFinite(free) ? free : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * takePreApplySnapshot({ heads, role, appVersion }) — one verified copy of
   * the database right before a team update is applied, with a sidecar naming
   * the heads it preceded. Never throws.
   *   → { ok:true, path, name }                 a new copy
   *   | { ok:true, path, name, reused:true }     same heads copied < 60 s ago
   *   | { ok:false, code:'E_SNAPSHOT_SKIPPED', reason:'low-disk'|'busy'|'no-db' }
   *   | { ok:false, code:'E_SNAPSHOT_FAILED', reason }
   *   | { ok:false, code:'E_SNAPSHOT_BAD_HEADS' }
   * On any ok:false the team update still applies (owner policy); the caller
   * records that there is no undo point.
   */
  async function takePreApplySnapshot({ heads, role = null, appVersion = null } = {}) {
    const skipped = (reason) => ({ ok: false, code: 'E_SNAPSHOT_SKIPPED', reason });
    const list = bk.normalizePreApplyHeads(heads);
    if (!list.length) return { ok: false, code: 'E_SNAPSHOT_BAD_HEADS' };
    if (running || restoring) return skipped('busy');
    const nowMs = deps.now();
    const dir = backupsDir();
    const db = deps.db();
    let dbFile = null;
    try { dbFile = deps.dbPath(); } catch (_) { dbFile = null; }
    if (!db || !dir || !dbFile) return skipped('no-db');
    // Duplicate guard: the newest pre-apply copy, if made under 60 s ago for
    // exactly these heads, is this cycle's undo point already.
    const key = _headsKey(list);
    const newest = (bk.listBackupFiles(dir) || []).find((f) => bk.PRE_APPLY_FILE_RE.test(f.name));
    if (newest) {
      const abs = path.join(dir, newest.name);
      const side = bk.readPreApplySidecar(abs);
      const sideMs = side && side.at ? Date.parse(side.at) : NaN;
      if (side && Number.isFinite(sideMs) && nowMs - sideMs >= 0 && nowMs - sideMs < PRE_APPLY_DEDUPE_MS
        && _headsKey(side.heads) === key) {
        return { ok: true, path: abs, name: newest.name, reused: true };
      }
    }
    running = true;
    try {
      // Low-disk skip: a copy needs about the database's size; require twice that.
      const dbBytes = _fileSize(dbFile) + _fileSize(`${dbFile}-wal`);
      const free = await _freeBytes(dbFile);
      if (free !== null && free < LOW_DISK_FACTOR * dbBytes) {
        deps.log.warn(`[backup] pre-apply copy skipped: ${free} bytes free, needs ${LOW_DISK_FACTOR * dbBytes}`);
        return skipped('low-disk');
      }
      const res = await bk.createVerifiedCopy({
        db, backupDir: dir, tag: bk.PRE_APPLY_TAG, nowMs,
        ...(typeof deps.verifyCopy === 'function' ? { verify: deps.verifyCopy } : {}),
      });
      if (!res.ok) return { ok: false, code: 'E_SNAPSHOT_FAILED', reason: res.code };
      // Without its sidecar a restore could not say which update it undid, so
      // the copy only counts once the sidecar is on disk.
      const sidecar = {
        heads: list,
        role: typeof role === 'string' ? role : null,
        appVersion: typeof appVersion === 'string' ? appVersion : null,
        at: new Date(nowMs).toISOString(),
      };
      try {
        const { atomicWriteSync } = require('./atomic-write');
        atomicWriteSync(bk.preApplySidecarPath(res.path), Buffer.from(JSON.stringify(sidecar), 'utf8'));
      } catch (err) {
        deps.log.error('[backup] pre-apply sidecar could not be written, dropping the copy:', err && err.message);
        _cleanup(res.path);
        try { fs.unlinkSync(bk.preApplySidecarPath(res.path)); } catch (_) {}
        return { ok: false, code: 'E_SNAPSHOT_FAILED', reason: 'sidecar' };
      }
      try { bk.applyPreApplyRetention(dir, bk.MAX_PRE_APPLY_BACKUPS, res.path); } catch (_) {}
      return { ok: true, path: res.path, name: path.basename(res.path) };
    } catch (err) {
      deps.log.error('[backup] pre-apply copy failed:', err && err.message);
      return { ok: false, code: 'E_SNAPSHOT_FAILED', reason: 'backup-failed' };
    } finally {
      running = false;
    }
  }

  /**
   * takePreSweepSnapshot() — 1.8.4 collector mode: one verified copy of the
   * database right before a scheduled sweep, kept to the newest
   * MAX_PRE_SWEEP_BACKUPS. Never throws, never blocks the sweep (the caller
   * sweeps whatever this returns).
   *   → { ok:true, path, name }
   *   | { ok:true, reused:true, name }   a pre-sweep copy under PRE_SWEEP_REUSE_MS old
   *                                     (a retry the same day needs no second copy)
   *   | { ok:false, code:'E_SNAPSHOT_SKIPPED', reason:'low-disk'|'busy'|'no-db' }
   *   | { ok:false, code:'E_SNAPSHOT_FAILED', reason }
   */
  async function takePreSweepSnapshot() {
    const skipped = (reason) => ({ ok: false, code: 'E_SNAPSHOT_SKIPPED', reason });
    if (running || restoring) return skipped('busy');
    const nowMs = deps.now();
    const dir = backupsDir();
    const db = deps.db();
    let dbFile = null;
    try { dbFile = deps.dbPath(); } catch (_) { dbFile = null; }
    if (!db || !dir || !dbFile) return skipped('no-db');
    const newest = (bk.listBackupFiles(dir) || []).find((f) => bk.PRE_SWEEP_FILE_RE.test(f.name));
    if (newest && Number.isFinite(newest.at) && nowMs - newest.at >= 0 && nowMs - newest.at < PRE_SWEEP_REUSE_MS) {
      return { ok: true, reused: true, name: newest.name };
    }
    running = true;
    try {
      const dbBytes = _fileSize(dbFile) + _fileSize(`${dbFile}-wal`);
      const free = await _freeBytes(dbFile);
      if (free !== null && free < LOW_DISK_FACTOR * dbBytes) {
        deps.log.warn(`[backup] pre-sweep copy skipped: ${free} bytes free, needs ${LOW_DISK_FACTOR * dbBytes}`);
        return skipped('low-disk');
      }
      const res = await bk.createVerifiedCopy({
        db, backupDir: dir, tag: bk.PRE_SWEEP_TAG, nowMs,
        ...(typeof deps.verifyCopy === 'function' ? { verify: deps.verifyCopy } : {}),
      });
      if (!res.ok) return { ok: false, code: 'E_SNAPSHOT_FAILED', reason: res.code };
      try { bk.applyPreSweepRetention(dir, bk.MAX_PRE_SWEEP_BACKUPS, res.path); } catch (_) {}
      return { ok: true, path: res.path, name: path.basename(res.path) };
    } catch (err) {
      deps.log.error('[backup] pre-sweep copy failed:', err && err.message);
      return { ok: false, code: 'E_SNAPSHOT_FAILED', reason: 'backup-failed' };
    } finally {
      running = false;
    }
  }

  async function tick({ launch = false } = {}) {
    try {
      if (!isDue(deps.now(), { launch })) return null;
      return await runNightly();
    } catch (_) {
      return null;
    }
  }

  /** Start the unref'd schedule. Idempotent. */
  function start() {
    if (interval) return;
    startedAt = deps.now();
    launchTimer = deps.setTimeout(() => { launchTimer = null; tick({ launch: true }); }, LAUNCH_DELAY_MS);
    if (launchTimer && typeof launchTimer.unref === 'function') launchTimer.unref();
    interval = deps.setInterval(() => { tick(); }, TICK_MS);
    if (interval && typeof interval.unref === 'function') interval.unref();
  }

  function stop() {
    if (launchTimer) { deps.clearTimeout(launchTimer); launchTimer = null; }
    if (interval) { deps.clearInterval(interval); interval = null; }
  }

  // Where a listed copy lives: the backups folder, or the demotion folder.
  function _abs(dir, name) {
    return bk.DEMOTION_FILE_RE.test(name) ? path.join(bk.demotionBackupDir(dir), name) : path.join(dir, name);
  }

  function _fileKey(abs, name) {
    let st = null;
    try { st = fs.statSync(abs); } catch (_) { st = null; }
    return st ? `${name}|${st.size}|${st.mtimeMs}` : `${name}|?`;
  }

  function _marks(dir) {
    if (marks && marks.dir === dir) return marks;
    let v = null;
    try { v = JSON.parse(fs.readFileSync(path.join(dir, CHECKS_FILE), 'utf8')); } catch (_) { v = null; }
    const keys = (a) => new Set(Array.isArray(a) ? a.filter((k) => typeof k === 'string' && k.length < 400) : []);
    marks = { dir, damaged: keys(v && v.damaged), verified: keys(v && v.verified) };
    return marks;
  }

  // Persist the verdicts, dropping any whose copy is gone or changed. Never
  // creates the folder (a removed folder stays removed); never throws.
  function _saveMarks(dir) {
    const m = _marks(dir);
    const live = (k) => {
      const name = k.slice(0, k.indexOf('|'));
      return (bk.BACKUP_FILE_RE.test(name) || bk.DEMOTION_FILE_RE.test(name)) && _fileKey(_abs(dir, name), name) === k;
    };
    try {
      if (!fs.statSync(dir).isDirectory()) return false;
      const { atomicWriteSync } = require('./atomic-write');
      const body = { damaged: [...m.damaged].filter(live), verified: [...m.verified].filter(live) };
      atomicWriteSync(path.join(dir, CHECKS_FILE), Buffer.from(JSON.stringify(body), 'utf8'));
      return true;
    } catch (_) {
      return false;
    }
  }

  function _markDamaged(dir, key) {
    const m = _marks(dir);
    m.damaged.add(key);
    m.verified.delete(key);
    _saveMarks(dir);
  }

  // Start the background integrity pass over every copy without a verdict yet
  // (one at a time, each in a worker). → true while a pass is running.
  function _startChecks(dir, files) {
    if (checking) return true;
    if (typeof deps.checkFile !== 'function' || restoring || running) return false;
    const m = _marks(dir);
    const todo = [];
    for (const f of files) {
      const abs = _abs(dir, f.name);
      const key = _fileKey(abs, f.name);
      if (m.damaged.has(key) || m.verified.has(key)) continue;
      const p = _peek(abs, f.name, dir);
      if (p.damaged || p.reason === 'wal') continue; // already refused / normalized and checked at restore
      todo.push({ abs, name: f.name, key });
    }
    if (!todo.length) return false;
    checking = (async () => {
      for (const t of todo) {
        if (restoring || running) break;
        let r;
        try { r = await deps.checkFile(t.abs); } catch (_) { r = { unknown: true }; }
        if (!r || r.unknown || _fileKey(t.abs, t.name) !== t.key) continue; // gone or changed meanwhile
        if (r.ok === true) { m.verified.add(t.key); _saveMarks(dir); }
        else {
          deps.log.warn(`[backup] ${t.name} failed its integrity check: ${r.detail || 'damaged'}`);
          _markDamaged(dir, t.key);
        }
      }
    })().catch(() => {}).finally(() => { checking = null; });
    return true;
  }

  // The cheap checks only (no full quick_check: that is a few hundred ms per
  // 200 MB copy and would freeze every window while the sheet opens — fix16
  // critic C1). A WAL-header copy is judged the way restore() judges it: it is
  // normalized at restore time, so it is not damaged when its header and size
  // hold (C3). Cached per name, size and mtime.
  function _peek(abs, name, dir) {
    const key = _fileKey(abs, name);
    const known = _marks(dir).damaged.has(key);
    if (peekCache.has(key)) return { ...peekCache.get(key), damaged: peekCache.get(key).damaged || known };
    const peek = bk.peekBackupFile(abs) || { ok: false };
    const wal = !peek.ok && peek.reason === 'wal';
    const sound = bk._looksLikeValidSqlite(abs) && bk._headerSizeOk(abs) && (peek.ok || wal);
    const r = { ...peek, damaged: !sound };
    peekCache.set(key, r);
    return { ...r, damaged: r.damaged || known };
  }

  /**
   * list() → { ok:true, appHead, nightly:{enabled}, backups:[{ name, kind, at, bytes,
   *   dataThrough, newer, damaged }], checking } | { ok:false, error }. Every
   * copy gets the cheap read-only checks (header, size, schema peek) plus any
   * recorded verdict; damaged copies are listed after the healthy ones so one
   * is never offered first. `checking` is true while the background integrity
   * pass is still running (read again for its verdicts).
   */
  function list() {
    const dir = backupsDir();
    if (!dir) return { ok: false, error: 'The backups folder is not available.' };
    const mainFiles = bk.listBackupFiles(dir);
    if (mainFiles === null) return { ok: false, error: 'The backups folder could not be read.' };
    const files = mainFiles.concat(bk.listDemotionBackupFiles(dir)).sort((a, b) => b.at - a.at);
    const appHead = deps.appHead();
    const backups = files.map((f) => {
      const p = _peek(_abs(dir, f.name), f.name, dir);
      return {
        name: f.name,
        kind: f.kind,
        at: new Date(f.at).toISOString(),
        bytes: f.bytes,
        dataThrough: p && p.ok ? p.dataThrough : null,
        newer: !!(p && p.ok && appHead !== null && p.head !== null && p.head > appHead),
        damaged: !!p.damaged,
        ...(f.label ? { label: f.label } : {}),
      };
    });
    const ordered = backups.filter((b) => !b.damaged).concat(backups.filter((b) => b.damaged));
    const isChecking = _startChecks(dir, files);
    return { ok: true, appHead, nightly: { enabled: enabled() }, backups: ordered, checking: isChecking };
  }

  function _cleanup(p) {
    for (const s of ['', '-wal', '-shm', '-journal']) { try { fs.unlinkSync(p + s); } catch (_) {} }
  }

  /**
   * restore({ name, confirm }, { scheduleRelaunch }) →
   *   { ok:true, safetyName, relaunching:true }
   *   | { ok:false, code, error }   (the live database untouched unless code is 'swap-failed')
   */
  async function restore({ name, confirm } = {}, { scheduleRelaunch } = {}) {
    const fail = (code, error) => ({ ok: false, code, error });
    const dir = backupsDir();
    let dbFile = null;
    try { dbFile = deps.dbPath(); } catch (_) { dbFile = null; }
    if (!dir || !dbFile) return fail('no-db', 'The database is not open.');
    const src = resolveBackupPath(dir, name);
    if (!src) return fail('invalid-name', 'That backup could not be found.');
    if (confirm !== true) return fail('not-confirmed', 'Restore was not confirmed.');
    if (restoring || running) return fail('busy', 'A backup is being made. Try again in a minute.');
    restoring = true;
    let swapped = false;
    let fileKey = null;
    let safety = null;
    const staging = path.join(path.dirname(dbFile), STAGING_FILE);
    try {
      fileKey = _fileKey(src, name);
      // A "Before team update" copy names the team heads it preceded; read
      // now, recorded as declined once the swap has happened.
      const preApply = bk.PRE_APPLY_FILE_RE.test(name) ? (bk.readPreApplySidecar(src) || { heads: [] }) : null;
      // Stage the chosen copy beside the live file (same volume → atomic rename).
      _cleanup(staging);
      fs.copyFileSync(src, staging, fs.constants.COPYFILE_EXCL);
      // A damaged copy (truncated by a crash, cut short on disk) is refused as
      // 'corrupt' — checked read-only first, and a normalize that throws on a
      // malformed file means the same thing (fix16 backup-migrate-r1-3 / r2-6).
      const damaged = () => {
        _cleanup(staging);
        _markDamaged(dir, fileKey); // the sheet lists it as damaged from now on, across relaunches
        return fail('corrupt', 'That backup is damaged and cannot be restored.');
      };
      if (!bk._isWalHeaderFile(staging) && !bk.quickCheckFile(staging).ok) return damaged();
      try { bk.normalizeToRollbackMode(staging); } catch (_) { return damaged(); }
      const check = bk.quickCheckFile(staging);
      if (!check.ok) return damaged();
      const peek = bk.peekBackupFile(staging);
      if (!peek.ok || peek.head === null) { _cleanup(staging); return fail('not-a-backup', 'That file is not a Fanmetrics backup.'); }
      const appHead = deps.appHead();
      if (appHead === null || peek.head > appHead) {
        _cleanup(staging);
        return fail('newer-schema', 'That backup was made by a newer version of Fanmetrics. Update the app first, then restore it.');
      }
      // Quiesce FIRST: captures in flight drain and commit, and only then is the
      // safety copy of how things are now taken, so nothing committed during
      // the drain is missing from it (fix16 backup-migrate-r1-2 / r2-3). No
      // safety copy, no restore — and the database is still open then.
      const refusals = {
        'safety-failed': ['safety-failed', 'Could not save a copy of the current data first, so nothing was changed.'],
        busy: ['busy', SAFETY_BUSY_ERROR],
        'checkpoint-busy': ['restore-failed', CHECKPOINT_BUSY_ERROR],
        'checkpoint-failed': ['restore-failed', 'The restore did not finish. Nothing was changed.'],
      };
      const dropSafety = () => { if (safety && safety.ok) _cleanup(safety.path); safety = null; };
      const outcome = await deps.quiesce(async () => {
        // A write that does not wait for the scrape gate can still commit
        // while the copy runs (the online backup yields to the event loop).
        // total_changes() on the one live connection proves the copy is
        // current right up to the close: everything after the last check is
        // synchronous. A stale copy is retaken; still moving → busy (C4).
        const db = deps.db();
        for (let attempt = 0; ; attempt++) {
          const before = _totalChanges(db);
          safety = await bk.createVerifiedCopy({ db, backupDir: dir, tag: bk.PRE_RESTORE_TAG, nowMs: deps.now() });
          if (!safety || !safety.ok) return 'safety-failed';
          if (before === null || _totalChanges(db) === before) break;
          dropSafety();
          if (attempt >= SAFETY_RETRIES) {
            deps.log.warn(`[backup] restore refused: data kept changing during ${attempt + 1} safety copies`);
            return 'busy';
          }
        }
        // A checkpoint that cannot fold the WAL (a reader holds it) would leave
        // committed rows only in the -wal: refuse while the database is still
        // open rather than close over them (fix16 backup-migrate-r2-4). Nothing
        // changed, so the safety copy just made is removed again (C5).
        let cp;
        try { cp = deps.checkpointDb(); } catch (err) { cp = { ok: false, error: err && err.message }; }
        if (cp && cp.ok === false) {
          deps.log.warn(`[backup] restore refused, checkpoint incomplete: ${cp.reason || cp.error || (cp.busy ? 'busy' : 'failed')}`);
          dropSafety();
          return cp.busy ? 'checkpoint-busy' : 'checkpoint-failed';
        }
        deps.closeDb();
        // The old -wal/-shm are removed only AFTER the rename: until then they
        // belong to the original database and must survive a failed swap.
        fs.renameSync(staging, dbFile);
        swapped = true;
        for (const s of ['-wal', '-shm']) { try { fs.unlinkSync(dbFile + s); } catch (_) {} }
        return null;
      });
      if (refusals[outcome]) { _cleanup(staging); return fail(...refusals[outcome]); }
      deps.log.info(`[backup] restored ${name}; safety ${path.basename(safety.path)}`);
      if (typeof deps.onRestored === 'function') { try { deps.onRestored(); } catch (_) { /* a cache reset never fails a restore */ } }
      // Remember which team update was undone BEFORE the relaunch, so the
      // receiver does not silently re-apply it. Never fails the restore (the
      // swap has already happened).
      let declined;
      if (preApply) {
        declined = [];
        let userData = null;
        try { userData = typeof deps.userDataDir === 'function' ? deps.userDataDir() : null; } catch (_) { userData = null; }
        if (preApply.heads.length && recordDeclinedHeads(userData, preApply.heads, { snapshot: name, nowMs: deps.now() })) {
          declined = preApply.heads.map((h) => h.serverKey);
        } else {
          deps.log.warn(`[backup] restored ${name} but could not record which team update it undid`);
        }
      }
      // Pre-restore copies keep their own small rule; the one just made is
      // never a candidate (C5).
      try { bk.applyPreRestoreRetention(dir, bk.MAX_PRE_RESTORE_BACKUPS, safety.path, { nowMs: deps.now() }); } catch (_) {}
      if (typeof scheduleRelaunch === 'function') { try { scheduleRelaunch(); } catch (_) {} }
      return { ok: true, safetyName: path.basename(safety.path), relaunching: true, ...(declined ? { declined } : {}) };
    } catch (err) {
      deps.log.error('[backup] restore failed:', err && err.message);
      _cleanup(staging);
      if (!swapped) {
        // If the database was closed before the failure, the only safe way back
        // is a relaunch onto the untouched original file.
        let open = null;
        try { open = deps.db(); } catch (_) { open = null; }
        if (!open) {
          if (typeof scheduleRelaunch === 'function') { try { scheduleRelaunch(); } catch (_) {} }
          return { ok: false, code: 'swap-failed', error: 'The restore did not finish. Fanmetrics will restart with your data as it was.', relaunching: true };
        }
      }
      // Still open: nothing changed, so a safety copy made for it is not kept.
      if (!swapped && safety && safety.ok) _cleanup(safety.path);
      return fail('restore-failed', 'The restore did not finish. Nothing was changed.');
    } finally {
      // Until the relaunch a swapped (or closed) database stays reserved; any
      // refusal before the swap releases it.
      if (!swapped) {
        let open = null;
        try { open = deps.db(); } catch (_) { open = null; }
        if (open) restoring = false;
      }
    }
  }

  return {
    start, stop, tick, isDue, runNightly, list, restore, takePreApplySnapshot, takePreSweepSnapshot,
    summary: () => readNightlySummary(backupsDir(), { enabled: enabled() }),
    _state: () => ({ startedAt, running, restoring, checking: !!checking }),
    _checksIdle: () => checking || Promise.resolve(),
  };
}

let _default = null;
function getBackupService() {
  if (!_default) _default = createBackupService();
  return _default;
}

module.exports = {
  createBackupService,
  getBackupService,
  readNightlySummary,
  readNightlyState,
  resolveBackupPath,
  localDay,
  NIGHTLY_HOUR,
  TICK_MS,
  LAUNCH_DELAY_MS,
  CATCH_UP_AFTER_MS,
  STATE_FILE,
  CHECKS_FILE,
  checkFileInWorker,
  DECLINED_HEADS_FILE,
  PRE_APPLY_DEDUPE_MS,
  readDeclinedHeads,
  clearDeclinedHead,
  recordDeclinedHeads,
};
