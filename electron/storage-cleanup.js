'use strict';

// electron/storage-cleanup.js — Status › "Storage · 2.4 GB" (1.6 B5,
// 2026-10-01). Per-Mac housekeeping: writers and readers both see it.
//
// scan() answers what this Mac's app data weighs, by category:
//   database    the live database and its -wal/-shm/-journal sidecars
//   backups     <db dir>/backups
//   covers      cover-cache + cover-cache-small (artwork and post thumbnails)
//   logs        userData/logs and the app's ~/Library/Logs folder
//   debug       tiktok-debug (failure captures)
//   editions    editions/out/build (scratch rebuilt by every publish)
//   other       everything else (login sessions, engines, the Files store, settings…)
// …and, for the expendable categories only, EXACTLY which entries "Clean up"
// would move to the Trash and how much that frees (the plan).
//
// Covers are NOT re-creatable in general: an expired CDN link means the cache
// is the only copy, and edition publishing ships thumbnails from
// cover-cache-small. So only full-size ORIGINALS (cover-cache/<sha1>) whose
// screen-size copy (cover-cache-small/<sha1>.jpg|.png) exists are offered; the
// small copies never are, and nothing visible disappears.
//
// This walk is also the app-data size the Status Disk row shows
// (status-service.js reads it), so the screen has one number, from one walk.
// Hard links are counted once (dev:ino).
//
// run({ planId, categories }) moves ONLY entries from that previewed plan to
// the macOS Trash (shell.trashItem, never unlink, so it is undoable), after
// re-checking every one of them. NEVER touched, whatever a caller sends:
//   - the database, its -wal/-shm/-journal, and every backup that is not a
//     nightly copy (pre-migration, pre-fix, pre-restore, manual);
//   - the 14 newest nightly copies (re-counted at run time);
//   - userData/files (the 1.7 Files store) and editions/out/pending (unsent);
//   - the active log file, anything changed in the last 10 minutes (treated
//     as open or in use; for a folder, anything inside it, re-walked at run
//     time), symlinks, and anything outside the category folders;
//   - a cover original whose screen-size copy is gone by run time;
//   - anything reached through a symlinked category folder or ancestor: every
//     category root's real path and dev/ino are recorded at scan time and must
//     match at run time, and every entry's real parent must be its lexical one.
// The renderer only ever names a plan id and category keys; paths never cross
// the bridge.
//
// No network. No collection. Seams: createStorageCleanup(deps).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const CATEGORY_ORDER = Object.freeze(['database', 'backups', 'covers', 'logs', 'debug', 'editions', 'other']);
const CLEANABLE = Object.freeze(new Set(['backups', 'covers', 'logs', 'debug', 'editions']));
const KEEP_NIGHTLY = 14;
const RECENT_MS = 10 * 60 * 1000;
const OLD_LOG_MS = 14 * 24 * 60 * 60 * 1000;
const PLAN_TTL_MS = 15 * 60 * 1000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const SAMPLE_ITEMS = 40;
const MAX_ENTRIES = 400000;
const YIELD_EVERY = 512;

// One source of truth with electron/v2/db/backup.js (its retention keeps 14).
function _backupModule() { try { return require('./v2/db/backup'); } catch (_) { return null; } }
const NIGHTLY_FILE_RE = (_backupModule() || {}).NIGHTLY_FILE_RE || /^\d{8}-\d{6}-nightly(-\d{4})?\.sqlite$/;
const BACKUP_FILE_RE = (_backupModule() || {}).BACKUP_FILE_RE || /^(\d{8}-\d{6})-(.+?)(?:-(\d{4}))?\.sqlite$/;
const ROTATED_LOG_RE = /\.old\d*\.log$/i;
const DB_SIDECARS = Object.freeze(['-wal', '-shm', '-journal']);

const COVER_ORIGINALS = 'cover-cache';
const COVER_SMALL = 'cover-cache-small';
const SMALL_EXTS = Object.freeze(['.jpg', '.png']);
const DEBUG_DIR = 'tiktok-debug';
const LOGS_DIR = 'logs';
const FILES_DIR = 'files';
const EDITION_BUILD = Object.freeze(['editions', 'out', 'build']);

// ── pure helpers ────────────────────────────────────────────────────────────

/** True when `child` is `root` itself or strictly inside it (lexically, after resolve). */
function isInside(root, child) {
  if (!root || !child) return false;
  const rel = path.relative(path.resolve(root), path.resolve(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Newest first, exactly as backup.js orders them: by stamp, then by the
 * same-second sequence (-0002 is newer than the unsuffixed first copy). Pure.
 * Uses backup.js's own function when it is exported.
 */
function orderNewestFirst(names) {
  const shared = (_backupModule() || {})._orderBackupsNewestFirst;
  if (typeof shared === 'function') return shared(names.slice());
  return names
    .map((name) => {
      const m = BACKUP_FILE_RE.exec(name);
      return { name, stamp: m ? m[1] : name, seq: m && m[3] ? parseInt(m[3], 10) : 1 };
    })
    .sort((a, b) => {
      if (a.stamp !== b.stamp) return a.stamp < b.stamp ? 1 : -1;
      if (a.seq !== b.seq) return b.seq - a.seq;
      if (a.name === b.name) return 0;
      return a.name < b.name ? 1 : -1;
    })
    .map((e) => e.name);
}

/** The nightly copies OUTSIDE the newest `keep` (newest first). Pure. */
function nightlyBeyondKeep(names, keep = KEEP_NIGHTLY) {
  return orderNewestFirst(names.filter((n) => NIGHTLY_FILE_RE.test(n))).slice(Math.max(0, keep));
}

/** The newest `keep` nightly copies. Pure. → Set<string> */
function nightlyKeepOf(names, keep = KEEP_NIGHTLY) {
  return new Set(orderNewestFirst(names.filter((n) => NIGHTLY_FILE_RE.test(n))).slice(0, Math.max(0, keep)));
}

/** The cover-cache-small stem of an original's name (`<sha1>`, any extension dropped). Pure. */
function coverStem(name) {
  return String(name || '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
}

/**
 * The absolute rule: may `abs` ever be moved to the Trash? Pure over `ctx`
 * ({ userDataDir, dbPath, backupsDir, logsDirs[], activeLog, nightlyKeep:Set }).
 * Returns null when allowed, or the reason it is protected.
 */
function protectedReason(abs, category, ctx) {
  if (typeof abs !== 'string' || !path.isAbsolute(abs)) return 'invalid';
  const p = path.resolve(abs);
  if (ctx.dbPath) {
    const db = path.resolve(ctx.dbPath);
    if (p === db || DB_SIDECARS.some((s) => p === db + s)) return 'database';
    if (isInside(p, db)) return 'database'; // a folder that holds the database
  }
  if (ctx.userDataDir) {
    const root = path.resolve(ctx.userDataDir);
    if (p === root) return 'root';
    if (isInside(path.join(root, FILES_DIR), p)) return 'files';
    if (isInside(p, path.join(root, FILES_DIR))) return 'files';
  }
  if (ctx.activeLog && path.resolve(ctx.activeLog) === p) return 'in-use';
  const ud = ctx.userDataDir ? path.resolve(ctx.userDataDir) : null;
  switch (category) {
    case 'backups': {
      if (!ctx.backupsDir || path.dirname(p) !== path.resolve(ctx.backupsDir)) return 'outside';
      const name = path.basename(p);
      if (!NIGHTLY_FILE_RE.test(name)) return 'kept-backup';
      if (ctx.nightlyKeep && ctx.nightlyKeep.has(name)) return 'newest-14';
      return null;
    }
    case 'covers':
      // Only full-size originals; the screen-size copies are the ones painted and shipped.
      if (ud && path.dirname(p) === path.join(ud, COVER_SMALL)) return 'screen-copy';
      return ud && path.dirname(p) === path.join(ud, COVER_ORIGINALS) ? null : 'outside';
    case 'debug':
      return ud && isInside(path.join(ud, DEBUG_DIR), p) && p !== path.join(ud, DEBUG_DIR) ? null : 'outside';
    case 'editions': {
      const build = ud ? path.join(ud, ...EDITION_BUILD) : null;
      return build && path.dirname(p) === build ? null : 'outside';
    }
    case 'logs':
      return (ctx.logsDirs || []).some((d) => d && path.dirname(p) === path.resolve(d)) ? null : 'outside';
    default:
      return 'not-cleanable';
  }
}

/** True when the screen-size copy of cover original `name` exists and is non-empty. */
function hasSmallCopy(userDataDir, name) {
  if (!userDataDir) return false;
  const smallDir = path.join(path.resolve(userDataDir), COVER_SMALL);
  const stem = coverStem(name);
  return SMALL_EXTS.some((ext) => {
    try { const st = fs.lstatSync(path.join(smallDir, stem + ext)); return st.isFile() && st.size > 0; } catch (_) { return false; }
  });
}

function newPlanId() {
  return crypto.randomBytes(12).toString('hex');
}

// ── real sources (lazy) ─────────────────────────────────────────────────────

function defaultDeps() {
  const lazy = (fn) => { try { return fn(); } catch (_) { return null; } };
  return {
    now: () => Date.now(),
    userDataDir: () => lazy(() => require('electron').app.getPath('userData')),
    appLogsDir: () => lazy(() => require('electron').app.getPath('logs')),
    dbPath: () => lazy(() => require('./v2/db').getDatabasePath()),
    activeLog: () => lazy(() => {
      const f = require('electron-log').transports.file.getFile();
      return f && f.path ? f.path : null;
    }),
    trash: (p) => require('electron').shell.trashItem(p),
    log: lazy(() => require('electron-log')) || { warn() {}, info() {} },
  };
}

// ── walking ─────────────────────────────────────────────────────────────────

function _budget() { return { left: MAX_ENTRIES, tick: 0, truncated: false, seen: new Set() }; }

async function _yieldMaybe(b) {
  b.tick += 1;
  if (b.tick % YIELD_EVERY === 0) await new Promise((r) => setImmediate(r));
}

/** A file's bytes, once per inode: a second hard link to the same file adds 0. */
function _fileBytes(st, b) {
  if (st.nlink > 1) {
    const id = `${st.dev}:${st.ino}`;
    if (b.seen.has(id)) return 0;
    b.seen.add(id);
  }
  return st.size;
}

/**
 * Bytes under `p` (lstat; symlinks are never followed), and the newest mtime
 * of anything inside (a folder being written into is "in use" even when its
 * own mtime is old). → { bytes, files, newestMs }
 */
async function sizeOf(p, b) {
  let st;
  try { st = await fsp.lstat(p); } catch (_) { return { bytes: 0, files: 0, newestMs: 0 }; }
  if (st.isSymbolicLink()) return { bytes: 0, files: 0, newestMs: 0 };
  if (st.isFile()) return { bytes: _fileBytes(st, b), files: 1, newestMs: st.mtimeMs };
  if (!st.isDirectory()) return { bytes: 0, files: 0, newestMs: 0 };
  let entries;
  try { entries = await fsp.readdir(p); } catch (_) { return { bytes: 0, files: 0, newestMs: st.mtimeMs }; }
  let bytes = 0; let files = 0; let newestMs = st.mtimeMs;
  for (const name of entries) {
    if (b.left <= 0) { b.truncated = true; break; }
    b.left -= 1;
    await _yieldMaybe(b);
    const r = await sizeOf(path.join(p, name), b);
    bytes += r.bytes; files += r.files;
    if (r.newestMs > newestMs) newestMs = r.newestMs;
  }
  return { bytes, files, newestMs };
}

/** Direct children of `dir` with their sizes. → [{ abs, name, bytes, files, size, mtimeMs, newestMs, isDir, nlink, dev, ino }] */
async function children(dir, b) {
  let names;
  try { names = await fsp.readdir(dir); } catch (_) { return []; }
  const out = [];
  for (const name of names) {
    const abs = path.join(dir, name);
    let st;
    try { st = await fsp.lstat(abs); } catch (_) { continue; }
    if (st.isSymbolicLink()) continue;
    const s = st.isDirectory() ? await sizeOf(abs, b) : { bytes: st.isFile() ? _fileBytes(st, b) : 0, files: st.isFile() ? 1 : 0, newestMs: st.mtimeMs };
    out.push({ abs, name, bytes: s.bytes, files: s.files, size: st.size, mtimeMs: st.mtimeMs, newestMs: s.newestMs, isDir: st.isDirectory(), nlink: st.nlink, dev: st.dev, ino: st.ino });
  }
  return out;
}

/**
 * A category root's identity, or null when it (or any folder between `base`
 * and it) is a symlink or not a directory. `base` itself may sit under a
 * symlink (/var → /private/var); only the hops below it are checked.
 * → { abs, real, dev, ino } | null
 */
function rootIdentity(abs, base) {
  try {
    const root = path.resolve(abs);
    const from = path.resolve(base || path.dirname(root));
    if (!isInside(from, root)) return null;
    const hops = path.relative(from, root).split(path.sep).filter(Boolean);
    let cur = from;
    for (const h of hops) {
      cur = path.join(cur, h);
      if (fs.lstatSync(cur).isSymbolicLink()) return null;
    }
    const st = fs.lstatSync(root);
    if (!st.isDirectory()) return null;
    const real = path.join(fs.realpathSync(from), ...hops);
    if (fs.realpathSync(root) !== real) return null;
    return { abs: root, real, dev: st.dev, ino: st.ino };
  } catch (_) {
    return null;
  }
}

/** True when `id` (a rootIdentity) still names the same, unlinked folder. */
function sameRoot(id) {
  if (!id) return false;
  try {
    const st = fs.lstatSync(id.abs);
    return !st.isSymbolicLink() && st.isDirectory() && st.dev === id.dev && st.ino === id.ino && fs.realpathSync(id.abs) === id.real;
  } catch (_) {
    return false;
  }
}

/** True when `abs` really lives where its path says, under `id` (no symlink hop). */
function realUnder(abs, id) {
  try {
    const expected = path.join(id.real, path.relative(id.abs, path.dirname(abs)));
    return fs.realpathSync(path.dirname(abs)) === expected && isInside(id.real, expected);
  } catch (_) {
    return false;
  }
}

// ── IPC payload checks (pure; the handlers call these) ──────────────────────

/** cleanup:scan payload → { ok:true, opts } | { ok:false, code:'invalid' } */
function validateScanRequest(opts) {
  if (opts === undefined || opts === null) return { ok: true, opts: { fresh: false, cached: false } };
  if (typeof opts !== 'object' || Array.isArray(opts)) return { ok: false, code: 'invalid' };
  for (const k of ['fresh', 'cached']) if (opts[k] !== undefined && typeof opts[k] !== 'boolean') return { ok: false, code: 'invalid' };
  return { ok: true, opts: { fresh: opts.fresh === true, cached: opts.cached === true } };
}

/** cleanup:run payload → { ok:true, opts } | { ok:false, code:'invalid' } */
function validateRunRequest(opts) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return { ok: false, code: 'invalid' };
  if (typeof opts.planId !== 'string' || !/^[0-9a-f]{24}$/.test(opts.planId)) return { ok: false, code: 'invalid' };
  if (!Array.isArray(opts.categories) || !opts.categories.length || opts.categories.length > CLEANABLE.size
    || !opts.categories.every((c) => typeof c === 'string' && CLEANABLE.has(c))) return { ok: false, code: 'invalid' };
  return { ok: true, opts: { planId: opts.planId, categories: [...new Set(opts.categories)] } };
}

// ── service ─────────────────────────────────────────────────────────────────

function createStorageCleanup(overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  let plan = null; // { id, at, ctx, roots: { [cat]: [identity] }, items: { [cat]: [{ abs, bytes, size, mtimeMs, isDir, root }] } }
  let cache = null; // { at, result }
  let running = false;
  let inflight = null; // the scan in progress (callers share it)

  function context() {
    const userDataDir = deps.userDataDir();
    const dbPath = deps.dbPath();
    const backupsDir = dbPath ? path.join(path.dirname(dbPath), 'backups') : (userDataDir ? path.join(userDataDir, 'backups') : null);
    const logsDirs = [userDataDir ? path.join(userDataDir, LOGS_DIR) : null, deps.appLogsDir()]
      .filter(Boolean).map((d) => path.resolve(d))
      .filter((d, i, a) => a.indexOf(d) === i);
    return { userDataDir, dbPath, backupsDir, logsDirs, activeLog: deps.activeLog() };
  }

  function nightlyKeepSet(backupsDir) {
    let names = [];
    try { names = fs.readdirSync(backupsDir); } catch (_) { names = []; }
    return nightlyKeepOf(names);
  }

  /** dev:ino of the database and its sidecars (a hard link to them is never cleaned). */
  function dbInodes(dbPath) {
    const ids = new Set();
    if (!dbPath) return ids;
    for (const s of ['', ...DB_SIDECARS]) {
      try { const st = fs.lstatSync(dbPath + s); ids.add(`${st.dev}:${st.ino}`); } catch (_) { /* absent */ }
    }
    return ids;
  }

  async function _walk(nowMs) {
    const ctx = context();
    if (!ctx.userDataDir) return { ok: false, code: 'no-data-folder' };
    ctx.nightlyKeep = nightlyKeepSet(ctx.backupsDir);
    const b = _budget();
    const cats = Object.fromEntries(CATEGORY_ORDER.map((k) => [k, { key: k, bytes: 0, files: 0 }]));
    const items = { backups: [], covers: [], logs: [], debug: [], editions: [] };
    const roots = { backups: [], covers: [], logs: [], debug: [], editions: [] };
    const ud = path.resolve(ctx.userDataDir);
    const isRecent = (m) => nowMs - m < RECENT_MS;
    const allow = (abs, cat) => protectedReason(abs, cat, ctx) === null;
    const dbIds = dbInodes(ctx.dbPath);
    // A file with another hard link frees nothing when moved: offered, credited 0.
    const offer = (cat, k, root) => {
      if (dbIds.has(`${k.dev}:${k.ino}`)) return;
      items[cat].push({ ...k, bytes: !k.isDir && k.nlink > 1 ? 0 : k.bytes, root });
    };
    // A folder is in use when anything inside it changed recently, not only itself.
    const recentItem = (k) => isRecent(k.mtimeMs) || (k.isDir && isRecent(k.newestMs));
    // A category folder is walked only when it (and every hop to it) is a real folder.
    const rootOf = (cat, abs, base) => {
      const id = rootIdentity(abs, base);
      if (id) roots[cat].push(id);
      return id;
    };

    // Database + sidecars (wherever the database lives), counted first so a
    // hard link to them elsewhere adds nothing.
    if (ctx.dbPath) {
      for (const s of ['', ...DB_SIDECARS]) {
        try { const st = fs.lstatSync(ctx.dbPath + s); if (st.isFile()) { cats.database.bytes += _fileBytes(st, b); cats.database.files += 1; } } catch (_) { /* absent */ }
      }
    }
    const dbFiles = new Set(ctx.dbPath ? ['', ...DB_SIDECARS].map((s) => path.resolve(ctx.dbPath + s)) : []);

    // Backups.
    const backupsAbs = ctx.backupsDir ? path.resolve(ctx.backupsDir) : null;
    const backupsId = backupsAbs ? rootOf('backups', backupsAbs, null) : null;
    if (backupsId) {
      const kids = await children(backupsAbs, b);
      const beyond = new Set(nightlyBeyondKeep(kids.filter((k) => !k.isDir).map((k) => k.name)));
      for (const k of kids) {
        cats.backups.bytes += k.bytes; cats.backups.files += k.files;
        if (!k.isDir && beyond.has(k.name) && !isRecent(k.mtimeMs) && allow(k.abs, 'backups')) offer('backups', k, backupsId);
      }
    }

    // Logs (inside and outside userData).
    for (const dir of ctx.logsDirs) {
      const id = rootOf('logs', dir, isInside(ud, dir) ? ud : null);
      if (!id) continue;
      for (const k of await children(dir, b)) {
        cats.logs.bytes += k.bytes; cats.logs.files += k.files;
        const expendable = !k.isDir && /\.log$/i.test(k.name)
          && (ROTATED_LOG_RE.test(k.name) || nowMs - k.mtimeMs > OLD_LOG_MS);
        if (expendable && !isRecent(k.mtimeMs) && allow(k.abs, 'logs')) offer('logs', k, id);
      }
    }

    // Everything at the top of userData.
    let top = [];
    try { top = await fsp.readdir(ud); } catch (_) { top = []; }
    for (const name of top) {
      const abs = path.join(ud, name);
      if (dbFiles.has(abs) || abs === backupsAbs || ctx.logsDirs.includes(abs)) continue;
      if (backupsAbs && isInside(abs, backupsAbs)) {
        // A folder that contains the backups folder (e.g. the database's own folder).
        for (const k of await children(abs, b)) {
          if (k.abs === backupsAbs || dbFiles.has(k.abs)) continue;
          cats.other.bytes += k.bytes; cats.other.files += k.files;
        }
        continue;
      }
      if (name === COVER_SMALL) {
        // Screen-size copies: counted, never offered.
        const s = await sizeOf(abs, b);
        cats.covers.bytes += s.bytes; cats.covers.files += s.files;
        continue;
      }
      if (name === COVER_ORIGINALS) {
        const id = rootOf('covers', abs, ud);
        if (!id) continue; // a symlinked cache folder is neither sized nor offered
        for (const k of await children(abs, b)) {
          cats.covers.bytes += k.bytes; cats.covers.files += k.files;
          if (!k.isDir && !isRecent(k.mtimeMs) && hasSmallCopy(ud, k.name) && allow(k.abs, 'covers')) offer('covers', k, id);
        }
        continue;
      }
      if (name === DEBUG_DIR) {
        const id = rootOf('debug', abs, ud);
        if (!id) continue;
        for (const owner of await children(abs, b)) {
          if (!owner.isDir) {
            cats.debug.bytes += owner.bytes; cats.debug.files += owner.files;
            if (!recentItem(owner) && allow(owner.abs, 'debug')) offer('debug', owner, id);
            continue;
          }
          for (const k of await children(owner.abs, b)) {
            cats.debug.bytes += k.bytes; cats.debug.files += k.files;
            if (!recentItem(k) && allow(k.abs, 'debug')) offer('debug', k, id);
          }
        }
        continue;
      }
      if (name === EDITION_BUILD[0]) {
        const build = path.join(ud, ...EDITION_BUILD);
        const s = await sizeOf(abs, b);
        const id = rootOf('editions', build, ud);
        let buildBytes = 0; let buildFiles = 0;
        if (id) {
          // The build folder was already counted once by sizeOf(abs); re-walking it
          // would see every inode as "seen", so the sizes come from a fresh budget.
          const kb = { ..._budget(), left: b.left };
          for (const k of await children(build, kb)) {
            buildBytes += k.bytes; buildFiles += k.files;
            if (!recentItem(k) && allow(k.abs, 'editions')) offer('editions', k, id);
          }
          b.left = kb.left; // one entry budget for the whole walk
          if (kb.truncated) b.truncated = true;
        }
        cats.editions.bytes += buildBytes; cats.editions.files += buildFiles;
        cats.other.bytes += Math.max(0, s.bytes - buildBytes); cats.other.files += Math.max(0, s.files - buildFiles);
        continue;
      }
      const s = await sizeOf(abs, b);
      cats.other.bytes += s.bytes; cats.other.files += s.files;
    }

    const id = newPlanId();
    plan = { id, at: nowMs, ctx, roots, items };
    const categories = CATEGORY_ORDER.map((k) => {
      const c = cats[k];
      let cleanable = null;
      if (CLEANABLE.has(k)) {
        const list = items[k];
        cleanable = {
          count: list.length,
          bytes: list.reduce((n, it) => n + it.bytes, 0),
          items: list.slice().sort((x, y) => y.bytes - x.bytes).slice(0, SAMPLE_ITEMS)
            .map((it) => ({ name: path.relative(k === 'logs' ? path.dirname(it.abs) : ud, it.abs) || it.name, bytes: it.bytes })),
          more: Math.max(0, list.length - SAMPLE_ITEMS),
        };
      }
      return { key: k, bytes: c.bytes, files: c.files, cleanable };
    });
    const result = {
      ok: true,
      at: new Date(nowMs).toISOString(),
      planId: id,
      totalBytes: categories.reduce((n, c) => n + c.bytes, 0),
      truncated: b.truncated,
      categories,
    };
    cache = { at: nowMs, result };
    return result;
  }

  /**
   * scan({ fresh, cached }) → { ok:true, at, planId, totalBytes, truncated,
   *   categories: [{ key, bytes, files, cleanable: { count, bytes, items:[{ name, bytes }], more } | null }] }
   *   | { ok:false, code: 'no-data-folder'|'busy'|'not-measured' }
   *   cached  never starts a walk: the last answer, or the walk already in
   *           progress (the Status load's), else 'not-measured'.
   *   fresh   always a new walk and a new plan (waits for one already running,
   *           then walks again, so the preview is exactly what a run would move).
   */
  async function scan({ fresh = false, cached = false } = {}) {
    if (running) return { ok: false, code: 'busy' };
    const nowMs = deps.now();
    if (cached) {
      if (cache && plan && plan.id === cache.result.planId) return cache.result;
      return inflight ? inflight.promise : { ok: false, code: 'not-measured' };
    }
    if (!fresh && cache && nowMs - cache.at < CACHE_TTL_MS && plan && plan.id === cache.result.planId) return cache.result;
    // Share a walk already in progress; a fresh request after a non-fresh walk walks again.
    while (inflight) {
      if (!fresh || inflight.fresh) return inflight.promise;
      await inflight.promise.catch(() => null);
    }
    const job = { fresh, promise: null };
    job.promise = _walk(deps.now()).finally(() => { if (inflight === job) inflight = null; });
    inflight = job;
    return job.promise;
  }

  /**
   * The last scan's total only (for the Status Disk row); null when never
   * scanned. `atMs` lets the caller age it out; `truncated` carries the ≈.
   */
  function lastTotal() {
    return cache && cache.result
      ? { totalBytes: cache.result.totalBytes, at: cache.result.at, atMs: cache.at, truncated: cache.result.truncated === true }
      : null;
  }

  /**
   * run({ planId, categories }) → { ok:true, trashed:{ count, bytes }, skipped, failed }
   *   | { ok:false, code: 'invalid'|'stale-plan'|'busy' }
   * Every entry is re-checked: its category root is the same real folder as at
   * scan time, it really lives where its path says, it is not protected, not a
   * symlink, not the database by inode, unchanged since the scan, and not
   * touched in the last 10 minutes.
   */
  async function run(req) {
    const v = validateRunRequest(req);
    if (!v.ok) return v;
    const wanted = v.opts.categories;
    const nowMs = deps.now();
    if (running) return { ok: false, code: 'busy' };
    // A walk in progress replaces the plan: wait for it, then the plan check decides.
    if (inflight) await inflight.promise.catch(() => null);
    if (running) return { ok: false, code: 'busy' };
    const p = plan; // this run's plan, whatever a later scan does
    if (!p || p.id !== v.opts.planId || nowMs - p.at > PLAN_TTL_MS) return { ok: false, code: 'stale-plan' };
    running = true;
    const out = { ok: true, trashed: { count: 0, bytes: 0 }, skipped: 0, failed: 0 };
    try {
      // Fresh facts, never the scan's: the active log and the 14 newest nightly copies may have moved on.
      const live = context();
      const ctx = { ...p.ctx, activeLog: live.activeLog, nightlyKeep: nightlyKeepSet(p.ctx.backupsDir) };
      const dbIds = dbInodes(p.ctx.dbPath);
      for (const cat of wanted) {
        for (const it of p.items[cat] || []) {
          if (protectedReason(it.abs, cat, ctx) !== null || !sameRoot(it.root) || !realUnder(it.abs, it.root)) { out.skipped += 1; continue; }
          let st;
          try { st = fs.lstatSync(it.abs); } catch (_) { out.skipped += 1; continue; }
          const changed = st.isSymbolicLink() || st.isDirectory() !== it.isDir || st.mtimeMs !== it.mtimeMs
            || (!it.isDir && st.size !== it.size) || nowMs - st.mtimeMs < RECENT_MS || dbIds.has(`${st.dev}:${st.ino}`);
          if (changed) { out.skipped += 1; continue; }
          // A folder (a debug capture) is re-walked: anything inside written
          // since the preview, or in the last 10 minutes, keeps it.
          if (it.isDir) {
            const now = await sizeOf(it.abs, _budget());
            if (now.newestMs !== it.newestMs || nowMs - now.newestMs < RECENT_MS) { out.skipped += 1; continue; }
          }
          // An original goes only while its screen-size copy is still there (the
          // cover janitor may have evicted it since the preview).
          if (cat === 'covers' && !hasSmallCopy(p.ctx.userDataDir, path.basename(it.abs))) { out.skipped += 1; continue; }
          try {
            await deps.trash(it.abs);
            out.trashed.count += 1; out.trashed.bytes += it.bytes;
          } catch (err) {
            out.failed += 1;
            try { deps.log.warn('[storage-cleanup] could not move to Trash:', path.basename(it.abs), err && err.message); } catch (_) { /* no log */ }
          }
        }
      }
    } finally {
      running = false;
      if (plan === p) plan = null; // one plan, one run: the next clean starts from a fresh preview
      cache = null;
    }
    return out;
  }

  return { scan, run, lastTotal, _deps: deps };
}

let _default = null;
function getStorageCleanup() {
  if (!_default) _default = createStorageCleanup();
  return _default;
}

module.exports = {
  createStorageCleanup,
  getStorageCleanup,
  protectedReason,
  nightlyBeyondKeep,
  nightlyKeepOf,
  orderNewestFirst,
  coverStem,
  hasSmallCopy,
  rootIdentity,
  validateScanRequest,
  validateRunRequest,
  isInside,
  CATEGORY_ORDER,
  CLEANABLE,
  KEEP_NIGHTLY,
  RECENT_MS,
};
