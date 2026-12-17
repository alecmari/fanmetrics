'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// 1.7 IPC: the history import (UI-17-BUILD-PLAN §1.3). Unit U3.
// ─────────────────────────────────────────────────────────────────────────────
//
// Every handler (./_wrap.js): sender check, write refusal (writes only), then
// body(payload, event): argument validation, then the engine
// (electron/v2/import/history). Nothing throws across IPC: a refused frame
// answers { ok:false, code:'E_SENDER' }, an engine fail(msg, code) answers
// { ok:false, error, code, ...extra } (extra: line, days, importId, batch),
// bad arguments answer { ok:false, code:'E_BAD_ARGS' }, anything unexpected
// answers { ok:false, code:'E_INTERNAL' }.
//
// The path. The renderer hands main the absolute path of a dropped file
// (files.pathOf). Main re-validates it here: a string, absolute, no NUL, at
// most 4096 characters, a spreadsheet extension (.csv .tsv .txt .xlsx), and
// never inside the app's own data folder. The engine reads the file itself;
// the renderer never sends bytes (a `buffer` in the payload is ignored).
//
// ctx is built HERE, in main, never from the renderer:
//   role               edition status().role ('writer' | 'reader' | 'off').
//   collectRole        null (main has no membership role; the guard below
//                      covers membership through its remembered-role file).
//   canWriteOwnerData  deps.ownerToolReaderRefusal() === null.
//   writerName         edition status().writerLabel, else null.
//
// Reader Macs (owner override 2026-10-01: files and events are allowed on
// readers; ONLY the history import is writer-only):
//   inspect / preview / undo-preview / list answer normally (preview and
//   undo-preview write nothing). undo-preview runs the engine's undo pass in a
//   transaction it rolls back, so it is refused like a write while a restore
//   runs or the DB is read-only (deps.writeRefusal), but it never calls the
//   reader guard (no local-edit side effect).
//   commit / undo call the main guard first; a reader answers
//   { ok:false, code:'reader-mac', error:'History is imported on <writer>…', writerName }
//   and the engine is never reached. The engine refuses a reader again on its
//   own (WRITER-ONLY), and its 'reader-mac' is re-worded the same way.
//
// Role when the edition host is not built yet (a Mac that never turned sync on
// answers editionStatus() = {}): writes take 'off' only when the main guard,
// which itself reads a missing host as 'off' plus the remembered role file,
// lets the write through; reads (list.canImport) take 'off' without calling
// the guard, because the guard records a local edit as a side effect and a read
// must not. Instead they use deps.isReaderMac, or by default the side-effect-free
// confirmed-role check (../shared/edition-confirmed-role: the live host role, else
// <userData>/edition-last-role.json). So a reader Mac whose live role is not known
// yet (booting, offline: status().role 'off') still answers canImport:false.
// canImport is advisory; commit re-checks.
//
// Registered from electron/ipc-handlers.js as
//   registerHistoryHandlers({ ipcMain, CHANNELS, validateSender, deps })
// deps:
//   deps.writeRefusal           () => null | refusal (E_DB_READ_ONLY / E_RESTORE_IN_PROGRESS)
//   deps.ownerToolReaderRefusal () => null | { ok:false, code:'E_READER_READ_ONLY', error }
//   deps.readerRefusalFor       (channel, refusal) => refusal worded for that channel (unused:
//                               this module words 'reader-mac' itself, with the writer's name)
//   deps.editionStatus          () => edition host status() ({ role, writerLabel, ... }) or {}
//   deps.isReaderMac            optional () => boolean: a side-effect-free reader check
//                               (edition role + remembered role). Used for list.canImport.
//                               Default: edition-confirmed-role.isConfirmedReader.
//   deps.engine                 tests: the history engine (default ../v2/import/history)
//   deps.undoPreview            tests: import-mappings.undoPreview
//   deps.db                     tests: a DB handle passed to the engine as ctx.db
//   deps.userDataDir            tests: the folder a path may never be inside
//                               (default app.getPath('userData'))
//   deps.serviceLeaseRequiredFor tests: (platformKey) => boolean (default
//                               ../team/service-lease-run leaseRequiredFor)
//   deps.runUnderServiceLease   tests: the lease runner (default ../team/service-lease-run)
//
// PLAN-TEAM-SYNC (owner 2026-10-19): imports are team work. When the platform
// key is a streaming service whose team lock is live (SA_TEAM_CAPTURE=1 with a
// lease manager), commit and undo write that service's partition rows, so
// they run under that service's lease: catch-up first, the write, then the
// publish, the lease released after (team/service-lease-run). A reader Mac
// (a streaming-capturer role; the server refuses viewers at acquire) may then
// import. One import names ONE platform key, so it takes one lock; nothing
// here ever holds two. Every other import keeps the writer-only rule.

const pathMod = require('path');
const fs = require('fs');
const { makeWrap } = require('./_wrap');

const MAX_PATH = 4096;
const PATH_EXT_RE = /\.(csv|tsv|txt|xlsx)$/i;
const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const PLATFORM_KEY_RE = /^[a-z][a-z0-9]*(_\d+)?$/;
const OPTION_KEYS = Object.freeze(['separator', 'decimal', 'dateFormat', 'sheet']);
// Engine error codes that are safe to show as they are (lower-case kebab, from fail()).
const ENGINE_CODE_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const EXTRA_KEYS = Object.freeze(['line', 'days']);
const PLAN_CAP = 200; // the engine's undo plan lists at most this many rows
const HISTORY_KIND = 'history';
const FILE_MISSING = Object.freeze({ ok: false, code: 'file-missing', error: 'That file is no longer there. Drop it again.' });
const FILE_UNREADABLE = Object.freeze({ ok: false, code: 'file-unreadable', error: 'This Mac would not let the app open that file.' });
const NOT_A_FILE = Object.freeze({ ok: false, code: 'not-a-spreadsheet', error: 'That is a folder. Choose a spreadsheet file.' });
const IMPORT_NOT_FOUND = Object.freeze({ ok: false, code: 'import-not-found', error: 'Import not found.' });
const UNDO_BLOCKED_TEXT = 'Other records still depend on rows this import added, so it cannot be undone yet.';

/** A file-system error code as the answer the sheet shows (never the path). */
function _fsRefusal(code) {
  if (code === 'ENOENT' || code === 'ENOTDIR') return { ...FILE_MISSING };
  if (code === 'EACCES' || code === 'EPERM') return { ...FILE_UNREADABLE };
  if (code === 'EISDIR') return { ...NOT_A_FILE };
  return null;
}

function _bad(error) {
  return { ok: false, code: 'E_BAD_ARGS', error };
}

function _plainObject(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v)
    && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
}

function _optText(v, max) {
  if (v == null) return { ok: true, value: null };
  if (typeof v !== 'string' || v.length > max || v.includes('\0')) return { ok: false };
  return { ok: true, value: v };
}

function _userDataDir(deps) {
  if (typeof deps.userDataDir === 'string') return deps.userDataDir;
  try {
    const { app } = require('electron');
    return app && typeof app.getPath === 'function' ? app.getPath('userData') : null;
  } catch (_) {
    return null;
  }
}

// macOS (APFS default) and Windows file systems ignore letter case, so the
// userData rule compares case-folded paths there: '/Users/x/library/...' is the
// same folder as '/Users/x/Library/...'.
const CASE_FOLD = process.platform === 'darwin' || process.platform === 'win32';

function _inside(child, parent) {
  if (!parent) return false;
  const fold = (s) => (CASE_FOLD ? s.toLowerCase() : s);
  const rel = pathMod.relative(fold(parent), fold(child));
  return rel === '' || (!rel.startsWith('..') && !pathMod.isAbsolute(rel));
}

/** The dropped file's path, re-validated in main. { ok, value } | refusal. */
function _checkPath(p, deps) {
  if (typeof p !== 'string' || !p || p.length > MAX_PATH || p.includes('\0')) return _bad('Choose a spreadsheet file.');
  if (!pathMod.isAbsolute(p)) return _bad('Choose a spreadsheet file.');
  const resolved = pathMod.resolve(p);
  if (!PATH_EXT_RE.test(resolved)) {
    return { ok: false, code: 'not-a-spreadsheet', error: 'History is imported from a .csv, .tsv, .txt or .xlsx file.' };
  }
  const ud = _userDataDir(deps);
  // realpathSync.native answers the on-disk spelling (fs.realpathSync keeps
  // the case it was given), so a case variant of userData resolves to it.
  let real = resolved;
  try { real = fs.realpathSync.native(resolved); } catch (_) { /* missing: checked below, after the userData rule */ }
  let udReal = ud;
  try { if (ud) udReal = fs.realpathSync.native(ud); } catch (_) { /* keep as given */ }
  if (ud && (_inside(resolved, ud) || _inside(real, ud) || _inside(real, udReal) || _inside(resolved, udReal))) {
    return _bad('That file belongs to the app. Choose a file of your own.');
  }
  // The file itself: gone (moved after the drop), a folder, or not readable
  // (macOS privacy on Downloads / Desktop answers EPERM). The engine reads it
  // again; _fromError maps the same errors if the file changes in between.
  try {
    const st = fs.statSync(resolved);
    if (!st.isFile()) return { ...NOT_A_FILE };
    fs.accessSync(resolved, fs.constants.R_OK);
  } catch (err) {
    return _fsRefusal(err && err.code) || { ...FILE_UNREADABLE };
  }
  // Hand the engine the realpath that was checked against userData, not the
  // name as dropped (a symlink swapped in after the check is not followed).
  return { ok: true, value: real };
}

function _checkMapping(m) {
  if (!_plainObject(m)) return false;
  const keys = Object.keys(m);
  if (keys.length === 0 || keys.length > 200) return false;
  for (const k of keys) {
    if (k.length > 300 || k.includes('\0')) return false;
    const v = m[k];
    if (v !== null && (typeof v !== 'string' || v.length > 60)) return false;
  }
  return true;
}

function _checkOptions(o) {
  if (o == null) return { ok: true, value: {} };
  if (!_plainObject(o)) return { ok: false };
  const out = {};
  for (const k of Object.keys(o)) {
    if (!OPTION_KEYS.includes(k)) return { ok: false };
    const t = _optText(o[k], k === 'sheet' ? 200 : 20);
    if (!t.ok) return { ok: false };
    if (t.value != null) out[k] = t.value;
  }
  return { ok: true, value: out };
}

function _checkAccount(accountId, platformKey) {
  if (typeof accountId !== 'string' || !accountId || accountId.length > 200 || accountId.includes('\0')) return false;
  if (typeof platformKey !== 'string' || platformKey.length > 60 || !PLATFORM_KEY_RE.test(platformKey)) return false;
  return true;
}

function _editionStatus(deps) {
  try {
    const st = typeof deps.editionStatus === 'function' ? deps.editionStatus() : null;
    return st && typeof st === 'object' ? st : {};
  } catch (_) {
    return {};
  }
}

function _writerName(st) {
  return typeof st.writerLabel === 'string' && st.writerLabel.trim() ? st.writerLabel.trim() : null;
}

function _readerMac(writerName) {
  const where = writerName ? `on ${writerName}` : 'on the writer Mac';
  return {
    ok: false,
    code: 'reader-mac',
    error: `History is imported ${where}. This Mac receives its data.`,
    writerName,
  };
}

/**
 * A side-effect-free reader check; a check that throws reads as a reader.
 * deps.isReaderMac wins; otherwise the confirmed-role file in userData, read
 * with the live host role (only reads one file, never records a local edit).
 */
function _isReaderMac(deps, st) {
  try {
    if (typeof deps.isReaderMac === 'function') return deps.isReaderMac() === true;
    const { isConfirmedReader } = require('../shared/edition-confirmed-role');
    return isConfirmedReader({ userDataDir: _userDataDir(deps), hostRole: st && st.role }) === true;
  } catch (_) {
    return true;
  }
}

/** ctx for a read: no guard call (it has a side effect). */
function _readCtx(deps) {
  const st = _editionStatus(deps);
  const role = typeof st.role === 'string' ? st.role : 'off';
  const canWriteOwnerData = role !== 'reader' && !_isReaderMac(deps, st);
  const ctx = { role, collectRole: null, canWriteOwnerData, writerName: _writerName(st) };
  if (deps.db) ctx.db = deps.db;
  return ctx;
}

/**
 * ctx for commit / undo, or the refusal to answer instead. The main guard runs
 * first; a guard that throws refuses (fail closed).
 */
function _writeCtx(deps, { leased = false } = {}) {
  const st = _editionStatus(deps);
  const writerName = _writerName(st);
  let refusal = null;
  if (typeof deps.ownerToolReaderRefusal === 'function') {
    try {
      refusal = deps.ownerToolReaderRefusal();
    } catch (_) {
      refusal = { ok: false, code: 'E_READER_READ_ONLY' };
    }
  } else {
    // No guard wired: never let a write through on an unknown Mac.
    refusal = { ok: false, code: 'role-unknown', error: 'This Mac could not tell whether it is the one that collects. Try again in a moment.' };
  }
  // A leased (team) import passes the reader guard: the server decides at
  // acquire whether this person may take the service lease.
  if (refusal && typeof refusal === 'object' && refusal.ok === false && !(leased && refusal.code === 'E_READER_READ_ONLY')) {
    if (refusal.code === 'E_READER_READ_ONLY') return { refusal: _readerMac(writerName) };
    return { refusal };
  }
  if (st.role === 'reader' && !leased) return { refusal: _readerMac(writerName) };
  const role = typeof st.role === 'string' ? st.role : 'off';
  const ctx = { role, collectRole: null, canWriteOwnerData: true, writerName };
  if (deps.db) ctx.db = deps.db;
  return { ctx };
}

function _leaseRequired(deps, platformKey) {
  try {
    const f = typeof deps.serviceLeaseRequiredFor === 'function'
      ? deps.serviceLeaseRequiredFor : require('../team/service-lease-run').leaseRequiredFor;
    return f(String(platformKey || '')) === true;
  } catch (_) { return false; }
}

/**
 * Runs `fn(ctx)` under the platform's service lease. The engine's own answer
 * (including its typed refusals, already shaped by `call`) is the value; a lease
 * refusal answers { ok:false, code, error } and nothing was written. A
 * successful write says whether the team got it (shared / shareError).
 */
async function _underLease(deps, { accountId, platformKey, label }, fn, call) {
  const run = typeof deps.runUnderServiceLease === 'function'
    ? deps.runUnderServiceLease : require('../team/service-lease-run').runUnderServiceLease;
  const r = await run({ service: platformKey, accountId, label, commit: () => call(fn) });
  if (!r || !r.ok) {
    return { ok: false, code: (r && r.code) || 'E_LEASE_OFFLINE', error: (r && r.error) || 'The team lock did not answer. Try again in a moment.', ...(r && r.holder ? { holder: r.holder } : {}) };
  }
  const out = r.value;
  if (r.team && out && typeof out === 'object' && out.ok !== false) {
    return { ...out, shared: r.shared === true, ...(r.shareError ? { shareError: r.shareError } : {}) };
  }
  return out;
}

/** An engine throw as an IPC answer. Never leaks a programming error's text. */
function _fromError(err, writerName) {
  const code = err && err.code;
  if (code === 'reader-mac') return _readerMac(writerName);
  const fsRefusal = typeof code === 'string' ? _fsRefusal(code) : null;
  if (fsRefusal) return fsRefusal;
  if (code == null && err && err.message === 'Import not found.') return { ...IMPORT_NOT_FOUND };
  if (code == null && err && err.message === 'That is not a file.') return { ...NOT_A_FILE };
  if (err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError || err instanceof SyntaxError) {
    try { console.warn('[history-handlers] engine failed:', err && err.message); } catch (_) { /* ignore */ }
    return { ok: false, code: 'E_INTERNAL', error: 'Something went wrong.' };
  }
  if (typeof code === 'string' && /^SQLITE/.test(code)) {
    try { console.warn('[history-handlers] engine failed:', err && err.message); } catch (_) { /* ignore */ }
    return { ok: false, code: 'E_INTERNAL', error: 'Something went wrong.' };
  }
  if (code != null && (typeof code !== 'string' || !ENGINE_CODE_RE.test(code))) {
    return { ok: false, code: 'E_INTERNAL', error: 'Something went wrong.' };
  }
  const out = { ok: false, code: code || 'E_INVALID', error: String((err && err.message) || 'Something went wrong.') };
  for (const k of EXTRA_KEYS) if (err && err[k] != null) out[k] = err[k];
  if (code === 'already-imported' && err.batch && typeof err.batch === 'object') {
    out.importId = err.batch.id || null;
    out.batch = err.batch;
  }
  return out;
}

/**
 * A view of the DB that counts, per table, the rows the engine's undo pass
 * deletes and the recorded rows it finds missing. The pass runs inside a
 * transaction the engine rolls back, so the counts describe what Undo WOULD do,
 * for every row (the engine's own row list stops at PLAN_CAP).
 */
const DELETE_RE = /^\s*DELETE FROM "([A-Za-z_][A-Za-z0-9_]*)" WHERE /;
const SELECT_ROW_RE = /^\s*SELECT \* FROM "([A-Za-z_][A-Za-z0-9_]*)" WHERE /;

function _bound(target, prop) {
  const v = Reflect.get(target, prop, target);
  return typeof v === 'function' ? v.bind(target) : v;
}

function _countingDb(db) {
  const removedBy = Object.create(null);
  const missingBy = Object.create(null);
  const bump = (m, t, by) => { m[t] = (m[t] || 0) + by; };
  const wrapStmt = (stmt, method, onResult) => new Proxy(stmt, {
    get(t, prop) {
      if (prop !== method) return _bound(t, prop);
      const fn = t[method].bind(t);
      return (...args) => { const r = fn(...args); onResult(r); return r; };
    },
  });
  const proxy = new Proxy(db, {
    get(t, prop) {
      if (prop !== 'prepare') return _bound(t, prop);
      return (sql, ...rest) => {
        const stmt = t.prepare(sql, ...rest);
        const text = typeof sql === 'string' ? sql : '';
        let m = DELETE_RE.exec(text);
        if (m) { const table = m[1]; return wrapStmt(stmt, 'run', (r) => bump(removedBy, table, Number(r && r.changes) || 0)); }
        m = SELECT_ROW_RE.exec(text);
        if (m) { const table = m[1]; return wrapStmt(stmt, 'get', (r) => { if (r === undefined) bump(missingBy, table, 1); }); }
        return stmt;
      };
    },
  });
  return { db: proxy, removedBy, missingBy };
}

/** { totalRows, byTable:{table:count} } for a batch, from its recorded rows. */
function _batchRowCounts(db, batchId) {
  const rows = db.prepare('SELECT table_name AS t, COUNT(*) AS n FROM import_batch_rows WHERE batch_id = ? GROUP BY table_name').all(batchId);
  const byTable = Object.create(null);
  let totalRows = 0;
  for (const r of rows) { byTable[r.t] = Number(r.n) || 0; totalRows += byTable[r.t]; }
  return { totalRows, byTable };
}

/**
 * undoPreview's raw answer as the sheet's plan:
 *   { removed, keptEdited, keptCaptured, missing, daysRemoved, notesRemoved,
 *     notesStay, planTruncated, willRefuse, blockedBy?, corrected? }
 * willRefuse: Undo will refuse (blockedBy or corrected): removed, daysRemoved
 * and notesRemoved are then 0 and notesStay null.
 * removed / keptEdited / keptCaptured / missing come from the engine and are
 * exact. The per-table split (days / notes) is exact when `counts` (from
 * _countingDb + _batchRowCounts) agrees with the engine's removed total; without
 * counts it is read from the row list, which is exact only when the plan was
 * not truncated. A split that cannot be known is null, never a guess.
 * planTruncated: the batch has more rows than the row list shows.
 */
function _shapeUndoPlan(raw, counts) {
  const rows = Array.isArray(raw.plan) ? raw.plan : [];
  const isNote = (r) => r && r.table === 'journal_notes';
  const isDay = (r) => r && r.table === 'daily_snapshots';
  const kept = (r) => r && (r.fate === 'kept-captured' || r.fate === 'kept-changed' || r.fate === 'blocked' || r.fate === 'blocked-corrected');
  const removed = Number(raw.deleted) || 0;
  const totalRows = counts && Number.isInteger(counts.totalRows) ? counts.totalRows : null;
  const planTruncated = totalRows != null ? totalRows > rows.length : rows.length >= PLAN_CAP;
  const plan = {
    removed,
    // Unknown (the engine sends null, e.g. alreadyUndone) stays null, never 0.
    keptEdited: raw.edited == null ? null : Number(raw.edited) || 0,
    keptCaptured: raw.keptCaptured == null ? null : Number(raw.keptCaptured) || 0,
    missing: Number(raw.missing) || 0,
    daysRemoved: null,
    notesRemoved: null,
    notesStay: null,
    planTruncated,
  };
  const sum = (m) => Object.values(m || {}).reduce((a, b) => a + b, 0);
  if (counts && counts.removedBy && counts.byTable && sum(counts.removedBy) === removed) {
    const by = (m, t) => (m && m[t]) || 0;
    plan.daysRemoved = by(counts.removedBy, 'daily_snapshots');
    plan.notesRemoved = by(counts.removedBy, 'journal_notes');
    plan.notesStay = Math.max(0, by(counts.byTable, 'journal_notes') - plan.notesRemoved - by(counts.missingBy, 'journal_notes'));
  } else if (!planTruncated) {
    plan.daysRemoved = rows.filter((r) => isDay(r) && r.fate === 'removed').length;
    plan.notesRemoved = rows.filter((r) => isNote(r) && r.fate === 'removed').length;
    plan.notesStay = rows.filter((r) => isNote(r) && kept(r)).length;
  }
  const blockedBy = _blockedBy(raw.blockers);
  if (blockedBy.length) plan.blockedBy = blockedBy;
  const corrected = Array.isArray(raw.corrected) ? raw.corrected : [];
  if (corrected.length) plan.corrected = corrected.map((c) => c && c.day).filter((d) => typeof d === 'string');
  // Undo refuses outright on a dependent row or a corrected day and then
  // removes nothing, so the plan must not promise deletions.
  plan.willRefuse = blockedBy.length > 0 || corrected.length > 0;
  if (plan.willRefuse) {
    plan.removed = 0;
    if (plan.daysRemoved != null) plan.daysRemoved = 0;
    if (plan.notesRemoved != null) plan.notesRemoved = 0;
    plan.notesStay = null; // which notes stay depends on what is fixed first
  }
  return { ok: true, alreadyUndone: raw.alreadyUndone === true, plan, rows };
}

/** The engine's blockers as [{ table, count }] per dependent table (renderer words them). */
function _blockedBy(blockers) {
  const by = new Map();
  for (const b of Array.isArray(blockers) ? blockers : []) {
    const t = b && b.dependentTable;
    if (typeof t !== 'string') continue;
    by.set(t, (by.get(t) || 0) + (Number(b.count) || 0));
  }
  return [...by.entries()].map(([table, count]) => ({ table, count }));
}

/**
 * @param {{ ipcMain:object, CHANNELS:object, validateSender:function, deps?:object }} ctx
 */
function registerHistoryHandlers(ctx) {
  const { ipcMain, CHANNELS, validateSender } = ctx;
  const deps = ctx.deps || {};
  const { read, write } = makeWrap({ validateSender, label: 'history-handlers', writeRefusal: deps.writeRefusal });
  const engine = () => deps.engine || require('../v2/import/history');
  const mappings = () => require('../v2/write-models/import-mappings');
  const undoPreview = () => deps.undoPreview || mappings().undoPreview;
  const dbOf = () => deps.db || require('../v2/write-models/_local-tx').resolveDb({});
  const writeRefusal = () => {
    if (typeof deps.writeRefusal !== 'function') return null;
    try {
      const r = deps.writeRefusal();
      return r && typeof r === 'object' && r.ok === false ? r : null;
    } catch (_) {
      return { ok: false, code: 'E_DB_READ_ONLY', error: 'The database cannot be changed right now.' };
    }
  };
  /** The history batch for an id, or the not-found refusal (other kinds are not history's). */
  const historyBatch = (importId, writerName) => {
    const b = _call(() => mappings().getBatch({ batchId: importId }, { db: dbOf() }), writerName);
    if (b && b.ok === false) return { refusal: b };
    if (!b || b.kind !== HISTORY_KIND) return { refusal: { ...IMPORT_NOT_FOUND } };
    return { batch: b };
  };

  const _call = (fn, writerName) => {
    try {
      const out = fn();
      return out;
    } catch (err) {
      return _fromError(err, writerName);
    }
  };

  // history:inspect ({ path, sheet?, separator? })
  ipcMain.handle(CHANNELS.HISTORY.INSPECT, read((payload) => {
    const p = _plainObject(payload) ? payload : {};
    const path = _checkPath(p.path, deps);
    if (!path.ok) return path;
    const sheet = _optText(p.sheet, 200);
    const separator = _optText(p.separator, 4);
    if (!sheet.ok || !separator.ok) return _bad('Invalid sheet or separator.');
    const rctx = _readCtx(deps);
    const out = _call(() => engine().inspect({ path: path.value, sheet: sheet.value, separator: separator.value }, rctx), rctx.writerName);
    if (!out || typeof out !== 'object' || out.ok === false) return out;
    return { ok: true, ...out };
  }));

  // history:preview ({ path, accountId, platformKey, mapping, options? }) — writes
  // nothing, but the engine stages the batch inside a transaction it rolls back,
  // so a restore or a read-only DB refuses it first (as undo-preview does). No
  // reader guard: a reader may preview.
  ipcMain.handle(CHANNELS.HISTORY.PREVIEW, read((payload) => {
    const p = _plainObject(payload) ? payload : {};
    const path = _checkPath(p.path, deps);
    if (!path.ok) return path;
    if (!_checkAccount(p.accountId, p.platformKey)) return _bad('Choose the artist and the account.');
    if (!_checkMapping(p.mapping)) return _bad('Pair the columns first.');
    const options = _checkOptions(p.options);
    if (!options.ok) return _bad('Invalid import options.');
    // After the argument checks (which touch no DB), before the engine.
    const refused = writeRefusal();
    if (refused) return refused;
    const rctx = _readCtx(deps);
    return _call(() => engine().previewHistory({
      path: path.value, accountId: p.accountId, platformKey: p.platformKey, mapping: p.mapping, options: options.value,
    }, rctx), rctx.writerName);
  }));

  // history:commit ({ path, accountId, platformKey, mapping, options?, planHash })
  // planHash is required: what the owner approved in the preview is what lands.
  ipcMain.handle(CHANNELS.HISTORY.COMMIT, write((payload) => {
    const p = _plainObject(payload) ? payload : {};
    const path = _checkPath(p.path, deps);
    if (!path.ok) return path;
    if (!_checkAccount(p.accountId, p.platformKey)) return _bad('Choose the artist and the account.');
    if (!_checkMapping(p.mapping)) return _bad('Pair the columns first.');
    const options = _checkOptions(p.options);
    if (!options.ok) return _bad('Invalid import options.');
    if (typeof p.planHash !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(p.planHash)) return _bad('Check the preview first.');
    const leased = _leaseRequired(deps, p.platformKey);
    const w = _writeCtx(deps, { leased });
    if (w.refusal) return w.refusal;
    const commit = (c) => engine().commitHistory({
      path: path.value, accountId: p.accountId, platformKey: p.platformKey, mapping: p.mapping,
      options: options.value, planHash: p.planHash,
    }, c);
    if (leased) {
      return _underLease(deps, { accountId: p.accountId, platformKey: p.platformKey, label: 'history import' },
        () => commit({ ...w.ctx, teamLease: true }), (fn) => _call(fn, w.ctx.writerName));
    }
    return _call(() => commit(w.ctx), w.ctx.writerName);
  }));

  // history:undo-preview ({ importId }). Changes nothing, but the engine's
  // pass deletes inside a transaction it rolls back, so a restore or a
  // read-only DB refuses it first, as it refuses a write. No reader guard: a
  // reader may look at what Undo would do.
  ipcMain.handle(CHANNELS.HISTORY.UNDO_PREVIEW, read((payload) => {
    const p = _plainObject(payload) ? payload : {};
    if (typeof p.importId !== 'string' || !ID_RE.test(p.importId)) return _bad('Import not found.');
    const refused = writeRefusal();
    if (refused) return refused;
    const rctx = _readCtx(deps);
    const hb = historyBatch(p.importId, rctx.writerName);
    if (hb.refusal) return hb.refusal;
    let counts = null;
    const raw = _call(() => {
      const db = dbOf();
      const rowCounts = _batchRowCounts(db, p.importId);
      const c = _countingDb(db);
      const out = undoPreview()({ batchId: p.importId }, { ...rctx, db: c.db });
      counts = { ...rowCounts, removedBy: c.removedBy, missingBy: c.missingBy };
      return out;
    }, rctx.writerName);
    if (!raw || raw.ok === false) return raw;
    return _shapeUndoPlan(raw, raw.alreadyUndone === true ? null : counts);
  }));

  // history:undo ({ importId })
  ipcMain.handle(CHANNELS.HISTORY.UNDO, write(async (payload) => {
    const p = _plainObject(payload) ? payload : {};
    if (typeof p.importId !== 'string' || !ID_RE.test(p.importId)) return _bad('Import not found.');
    // The batch names its platform key, so the lease is known before the guard.
    const peek = historyBatch(p.importId, _writerName(_editionStatus(deps)));
    const leased = !peek.refusal && _leaseRequired(deps, peek.batch.platformKey);
    const w = _writeCtx(deps, { leased });
    if (w.refusal) return w.refusal;
    const hb = historyBatch(p.importId, w.ctx.writerName);
    if (hb.refusal) return hb.refusal;
    const undo = (c) => engine().undoHistory({ importId: p.importId }, c);
    const out = leased
      ? await _underLease(deps, { accountId: hb.batch.accountId, platformKey: hb.batch.platformKey, label: 'import undo' },
        () => undo({ ...w.ctx, teamLease: true }), (fn) => _call(fn, w.ctx.writerName))
      : _call(() => undo(w.ctx), w.ctx.writerName);
    if (out && out.ok === false && out.code === 'undo-blocked') {
      // The engine's text names SQLite tables; answer the dependents as data
      // (from a rolled-back dry run) and let the sheet word them.
      const raw = _call(() => undoPreview()({ batchId: p.importId }, w.ctx), w.ctx.writerName);
      const blockedBy = raw && raw.ok !== false ? _blockedBy(raw.blockers) : [];
      return { ok: false, code: 'undo-blocked', error: UNDO_BLOCKED_TEXT, blockedBy };
    }
    return out;
  }));

  // history:list ({ accountId?, platformKey? })
  ipcMain.handle(CHANNELS.HISTORY.LIST, read((payload) => {
    const p = _plainObject(payload) ? payload : {};
    const args = {};
    if (p.accountId != null) {
      if (typeof p.accountId !== 'string' || !p.accountId || p.accountId.length > 200) return _bad('Unknown artist.');
      args.accountId = p.accountId;
    }
    if (p.platformKey != null) {
      if (typeof p.platformKey !== 'string' || !PLATFORM_KEY_RE.test(p.platformKey) || p.platformKey.length > 60) return _bad('Unknown account.');
      args.platformKey = p.platformKey;
    }
    const rctx = _readCtx(deps);
    const out = _call(() => engine().listHistory(args, rctx), rctx.writerName);
    if (out && out.ok === false) return out;
    // A streaming import a teammate may run under the team lock (commit re-checks).
    if (out && out.canImport === false && args.platformKey && _leaseRequired(deps, args.platformKey)) return { ok: true, ...out, canImport: true };
    return { ok: true, ...out };
  }));
}

/**
 * The channels in this module that change data. Each is registered through
 * write(), so it refuses first while the DB is read-only or a restore runs
 * (deps.writeRefusal). main adds them to RESTORE_GATED_CHANNELS.
 */
function writeChannels(CHANNELS) {
  return [
    CHANNELS.HISTORY.COMMIT,
    CHANNELS.HISTORY.UNDO,
  ];
}

module.exports = { registerHistoryHandlers, writeChannels, _shapeUndoPlan, _checkPath };
