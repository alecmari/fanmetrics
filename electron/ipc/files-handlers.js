'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// 1.7 IPC: files, intake and Quick Look (UI-17-BUILD-PLAN §1.2). Unit U2.
// ─────────────────────────────────────────────────────────────────────────────
//
// Every handler (./_wrap.js): sender check, write refusal (writes only), then
// body(payload, event): argument validation, then the engine. Nothing
// throws across IPC: a refused frame answers { ok:false, code:'E_SENDER' }, an
// engine refusal { ok:false, code, reason } answers { ok:false, error: reason,
// code, ...extra }, a write-model fail(msg, code) answers { ok:false, error,
// code }, anything unexpected answers { ok:false, code:'E_INTERNAL' }. With no
// engine yet (U4 not wired, or boot still running) every engine channel answers
// { ok:false, code:'E_NOT_READY' } and touches nothing.
//
// Reader Macs: OWNER OVERRIDE 2026-10-01: files are allowed on reader Macs
// (LOCAL_ONLY, never cross); no channel here refuses on a reader. An engine
// built with a reader role would answer its own 'reader' code, passed through.
//
// One queue: every library write goes through the engine. stage / add / discard
// / undo-add / correct / purge-now / replace are engine methods (they run on its
// queue). The write-model edits the engine has no method for (attach, detach,
// move, delete, restore, collections, tags) run inside engine.pause() /
// engine.resume(): the queue drains first and no drop or purge starts until the
// edit is done, so a purge never interleaves with a drop or an edit.
//
// Paths from the renderer (drop, pick, replace) are re-validated here, before
// the engine sees them: an absolute string, no NUL, at most 4096 characters,
// at most 2000 per call, and never inside userData (the library, intake, the
// database: checked on the given path and on its real path).
//
// The dropped set: a path is used only when a real gesture handed it to this
// window. files:pick grants the paths the person chose; a drop is granted by
// preload's files.pathOf(File) over CHANNELS.FILES.GRANT (webUtils only gives a
// path for a File the OS handed in; a File made in the renderer has none), or
// by main through the returned grantPaths(sender, paths). Grants match exactly,
// never by a folder above: a granted folder can only be handed to files:expand,
// and expand then grants exactly the files it returns (expandDrop skips hidden
// files and refuses symlinks, so ~/.ssh or a linked folder never joins). Anything
// else answers E_BAD_PATH before the engine sees it, so a script in the renderer
// can't name ~/.ssh. Grants are per window and last GRANT_TTL_MS.
//
// Registered from electron/ipc-handlers.js as
//   registerFilesHandlers({ ipcMain, CHANNELS, validateSender, deps })
// deps (all optional; a missing one answers E_NOT_READY on the channels that need it):
//   deps.writeRefusal    () => null | refusal (main: _restoreRefusal). Every data-changing
//                        channel is registered through write() and listed in writeChannels().
//   deps.getFilesEngine  () => files engine (electron/files createIntake instance, U4)
//   deps.userDataDir     string | () => string, the app userData path
//   deps.getDb           () => db for the read model (default: the app singleton via tryDb)
//   deps.actorName       () => string | null (who adds / deletes: addedBy, deletedBy)
//   deps.shell           { openPath, showItemInFolder } (default electron.shell)
//   deps.dialog          { showOpenDialog } (default electron.dialog)
//   deps.BrowserWindow   { fromWebContents } (default electron.BrowserWindow)
//   deps.nativeImage     { createFromDataURL } (default electron.nativeImage; drag icon fallback)
//   deps.previewFor      (win) => previewFile(abs, name) (tests); default win.previewFile
//   deps.now             () => ms (tests; files:move undo tokens and path grants), deps.moveUndoTtlMs (tests)
//   deps.dragDeadlineMs, deps.previewDeadlineMs (tests): how long drag-out / Quick Look, Open
//                        and Reveal wait for a named copy from the engine queue
//   deps.log             { warn } (default console): a skipped drag-out is logged
//
// Returns { grantPaths(sender, paths) }: main's way to add dropped paths to a window's set.
//
// Quick Look is one file at a time: BrowserWindow.previewFile drives macOS's one
// shared Quick Look panel with a single item, so a second call replaces the
// first. files:quicklook with two ids answers { ok:false, code:'one-at-a-time' }
// and touches nothing; Compare shows its two files side by side in the app.
//
// Named copies (Open, Reveal, Quick Look, drag-out) come from engine.exportCopy,
// a queued job. A copy already on disk with the blob's size and time is handed
// over without the queue (_cachedCopy, the engine's own 'reused' check). Else the
// queued copy is awaited for a deadline only: drag-out skips the drag (the OS
// gesture is over; the copy still lands, so the next drag is instant), Quick
// Look / Open / Reveal answer { ok:false, code:'busy' }, never opening later.
// files:thumbs serves thumbnails already on disk the same way, before queueing a render.
//
// Stage refusals with a path (stage-all refused[], expand refused[]) are rows of
// { path, code, reason, error } (error = reason, the IPC shape).

const fs = require('fs');
const path = require('path');
const { makeWrap } = require('./_wrap');

const NOT_READY = Object.freeze({ ok: false, code: 'E_NOT_READY', error: 'This is not ready yet.' });

const MAX_PATHS = 2000;
const MAX_PATH_LEN = 4096;
const MAX_THUMBS = 48;
const MAX_THUMB_BYTES = 2 * 1024 * 1024; // one thumbnail, before base64
const MAX_THUMBS_BYTES = 12 * 1024 * 1024; // one reply, before base64
const MAX_IDS = 5000;
// files:move undo tokens: as long as the toast offers Undo (engine undo-add: 5 min), at most this many kept.
const MOVE_UNDO_TTL_MS = 5 * 60e3;
const MOVE_UNDOS_MAX = 64;
// The dropped set: how long a granted path stays usable, and how many one window keeps.
const GRANT_TTL_MS = 30 * 60e3;
const GRANTS_MAX = 10000;
// A file the engine called contract-suspected stays usable for "Add anyway"
// (files:stage with contractOk) this long, even when its drop grant lapses.
const CONTRACT_GRANT_TTL_MS = 24 * 60 * 60e3;
// Drag-out: startDrag must fire while the mouse is still down. A named copy the
// engine queue can't hand over by then (a busy intake, a Backup pause) skips the drag.
const DRAG_DEADLINE_MS = 250;
// Quick Look / Open / Reveal: past this, answer 'busy' instead of opening later unprompted.
const PREVIEW_DEADLINE_MS = 1500;
const BUSY = Object.freeze({ ok: false, code: 'busy', error: 'Still busy saving, try again in a moment.' });
// Ids are opaque text (uuids, account keys): bounded, no control characters; SQL binds them.
// eslint-disable-next-line no-control-regex
const ID_RE = /^[^\u0000-\u001f\u007f]{1,200}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DROP_KINDS = Object.freeze(['artist', 'release', 'event', 'journal', 'library']);
const CARD_OWNERS = Object.freeze(['release', 'event', 'journal']);
const DETACH_FROM = Object.freeze(['artist', 'release', 'event']);
const OWNER_SCOPES = Object.freeze(['artist', 'org']);
// 1x1 transparent PNG: the drag icon when a file has no thumbnail (macOS needs one).
const BLANK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function notReady() {
  return { ...NOT_READY };
}

function bad(error, code = 'E_INVALID') {
  return { ok: false, code, error };
}

function _electron() {
  // eslint-disable-next-line global-require
  return require('electron');
}

/** An engine refusal { ok:false, code, reason } gains error = reason (the IPC shape). */
function _answer(r) {
  if (r && typeof r === 'object' && r.ok === false && r.error == null && typeof r.reason === 'string') return { ...r, error: r.reason };
  return r;
}

/** A write-model fail() (a plain Error) becomes a refusal; anything else is a bug (E_INTERNAL). */
function _model(fn) {
  try {
    return fn();
  } catch (e) {
    if (e && e.constructor === Error) return { ok: false, code: typeof e.code === 'string' && e.code ? e.code : 'invalid', error: e.message };
    throw e;
  }
}

const _obj = (p) => (p && typeof p === 'object' && !Array.isArray(p) ? p : {});
const _id = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : null);
// Tag ids are SQLite integers.
const _tagId = (v) => (Number.isSafeInteger(v) && v > 0 ? v : typeof v === 'string' && /^[1-9]\d{0,15}$/.test(v) ? Number(v) : null);
const _optStr = (v, max = 400) => (v == null ? v : typeof v === 'string' && v.length <= max ? v : undefined);
const _limit = (v, max = 500) => (v == null ? undefined : Number.isInteger(v) && v > 0 ? Math.min(v, max) : undefined);

function _idList(v, max = MAX_IDS) {
  const list = Array.isArray(v) ? v : [];
  if (!list.length || list.length > max || !list.every((x) => _id(x))) return null;
  return [...new Set(list)];
}

/**
 * Copy only the known, well-formed fields of a payload. `spec` maps a key to a
 * check returning the value, or undefined to refuse it. Absent keys stay absent
 * (the write model sets only the columns given); null clears a link.
 */
function _pick(p, spec) {
  const out = {};
  for (const [k, check] of Object.entries(spec)) {
    if (!Object.hasOwn(p, k)) continue;
    const v = check(p[k]);
    if (v === undefined) return { error: `That ${k} can’t be used.` };
    out[k] = v;
  }
  return { out };
}

const nullableId = (v) => (v === null ? null : _id(v) || undefined);
const ITEM_TYPES = () => require('../v2/write-models/files').ITEM_TYPES;
const fileType = (v) => (v === null ? null : typeof v === 'string' && ITEM_TYPES().includes(v) ? v : undefined);
const ownerScope = (v) => (OWNER_SCOPES.includes(v) ? v : undefined);
const dayOrNull = (v) => (v === null ? null : typeof v === 'string' && DAY_RE.test(v) ? v : undefined);
const displayName = (v) => (typeof v === 'string' && v.trim() && v.length <= 400 ? v : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);

/** { kind, id } only: anything else the renderer adds (e.g. the engine's own guess key) is dropped. */
function _dropTarget(v) {
  if (v == null) return null;
  const t = _obj(v);
  if (!DROP_KINDS.includes(t.kind)) return undefined;
  if (t.kind === 'library') return { kind: 'library' };
  const id = t.kind === 'journal' ? (typeof t.id === 'string' && DAY_RE.test(t.id) ? t.id : null) : _id(t.id);
  return id ? { kind: t.kind, id } : undefined;
}

// The person's choices for add(): the fields the drop sheet edits.
const CHOICE = Object.freeze({
  type: fileType,
  accountId: nullableId,
  releaseId: nullableId,
  eventId: nullableId,
  displayName,
  ownerScope,
  journalDay: dayOrNull,
  addAnother: bool,
});

/**
 * @param {{ ipcMain:object, CHANNELS:object, validateSender:function, deps?:object }} ctx
 */
function registerFilesHandlers(ctx) {
  const { ipcMain, CHANNELS, validateSender } = ctx;
  const deps = ctx.deps || {};
  const { read, write, send } = makeWrap({ validateSender, label: 'files-handlers', writeRefusal: deps.writeRefusal });

  const engine = () => {
    try { return typeof deps.getFilesEngine === 'function' ? deps.getFilesEngine() || null : null; } catch (_) { return null; }
  };
  const userData = () => {
    try { const u = typeof deps.userDataDir === 'function' ? deps.userDataDir() : deps.userDataDir; return typeof u === 'string' && u ? u : null; } catch (_) { return null; }
  };
  // The read model's db (tests, U4); without one it reads the app singleton (tryDb).
  const rctx = () => {
    if (typeof deps.getDb !== 'function') return {};
    try { const db = deps.getDb(); return db ? { db } : {}; } catch (_) { return {}; }
  };
  const actor = () => {
    try { const a = typeof deps.actorName === 'function' ? deps.actorName() : null; return typeof a === 'string' && a ? a.slice(0, 120) : null; } catch (_) { return null; }
  };
  const R = () => require('../v2/read-models/files-read-model');
  const W = () => require('../v2/write-models/files');
  const shell = () => deps.shell || _electron().shell;
  const dialog = () => deps.dialog || _electron().dialog;
  const BW = () => deps.BrowserWindow || _electron().BrowserWindow;

  // A read model call. A read that could not run (no database, or one before 067)
  // answers the model's own empty shape (generatedAt: null) with code
  // 'E_UNAVAILABLE' added; a refused argument (the model's `error`) gets 'E_INVALID'.
  const rm = (fn, args) => {
    const r = fn(args, rctx());
    if (r && typeof r === 'object' && r.ok === false && typeof r.code !== 'string') {
      return { ...r, code: typeof r.error === 'string' ? 'E_INVALID' : 'E_UNAVAILABLE' };
    }
    return r;
  };

  // ---- paths -----------------------------------------------------------------
  let _udKey = null;
  let _udReal = null;
  // macOS volumes are case-insensitive by default: compare folded there.
  const _fold = (s) => (process.platform === 'darwin' || process.platform === 'win32' ? s.toLowerCase() : s);
  const _inside = (root, p) => {
    const r = _fold(root);
    const q = _fold(p);
    return q === r || q.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
  };
  /** null when the path may be read, else a refusal. */
  function _pathRefusal(p) {
    if (typeof p !== 'string' || !p || p.length > MAX_PATH_LEN || p.includes('\0') || !path.isAbsolute(p)) {
      return { code: 'E_BAD_PATH', error: 'That file can’t be used.' };
    }
    const ud = userData();
    if (!ud) return { code: 'E_NOT_READY', error: NOT_READY.error };
    const norm = path.resolve(p);
    let real = norm;
    try { real = fs.realpathSync.native(norm); } catch (_) { /* not there: the engine says so */ }
    if (_udKey !== ud) { _udKey = ud; try { _udReal = fs.realpathSync.native(ud); } catch (_) { _udReal = path.resolve(ud); } }
    const roots = [path.resolve(ud), _udReal];
    if (roots.some((r) => _inside(r, norm) || _inside(r, real))) {
      return { code: 'E_BAD_PATH', error: 'That file is inside Fanmetrics’ own folder and can’t be added.' };
    }
    return null;
  }
  // ---- the dropped set (see the header) ----------------------------------------
  const grants = new WeakMap(); // sender -> Map(folded resolved path -> expiresMs)
  const grantNow = () => {
    try { const t = typeof deps.now === 'function' ? Number(deps.now()) : Date.now(); return Number.isFinite(t) ? t : Date.now(); } catch (_) { return Date.now(); }
  };
  /** Add paths a gesture handed to `sender`'s window. Returns how many were granted. */
  function grantPaths(sender, list) {
    const arr = typeof list === 'string' ? [list] : Array.isArray(list) ? list : [];
    if (arr.length > MAX_PATHS) return 0;
    return _grantList(sender, arr);
  }
  /** No per-call cap: files:expand grants every file it returns (GRANTS_MAX still bounds the set). */
  function _grantList(sender, arr) {
    if (!sender || typeof sender !== 'object') return 0;
    let m = grants.get(sender);
    if (!m) { m = new Map(); grants.set(sender, m); }
    const t = grantNow();
    for (const [k, exp] of m) if (exp <= t) m.delete(k);
    let n = 0;
    for (const p of arr) {
      if (typeof p !== 'string' || !p || p.length > MAX_PATH_LEN || p.includes('\0') || !path.isAbsolute(p)) continue;
      const k = _fold(path.resolve(p));
      m.delete(k); // re-insert: newest last
      m.set(k, t + GRANT_TTL_MS);
      n += 1;
    }
    while (m.size > GRANTS_MAX) m.delete(m.keys().next().value);
    return n;
  }
  /** true when exactly `abs` (resolved) was granted to this window. No walk up to a folder. */
  function _granted(sender, abs) {
    const m = sender && typeof sender === 'object' ? grants.get(sender) : null;
    if (!m || !m.size) return false;
    const exp = m.get(_fold(abs));
    return exp != null && exp > grantNow();
  }
  // Files the engine called contract-suspected in this window: "Add anyway" (a
  // second files:stage with contractOk) may still name them after the drop grant
  // lapses, for CONTRACT_GRANT_TTL_MS. Only that call; nothing else reads this set.
  const contractGrants = new WeakMap(); // sender -> Map(folded path -> expiresMs)
  function _grantContract(sender, abs) {
    if (!sender || typeof sender !== 'object' || typeof abs !== 'string') return;
    let m = contractGrants.get(sender);
    if (!m) { m = new Map(); contractGrants.set(sender, m); }
    const t = grantNow();
    for (const [k, exp] of m) if (exp <= t) m.delete(k);
    const k = _fold(path.resolve(abs));
    m.delete(k);
    m.set(k, t + CONTRACT_GRANT_TTL_MS);
    while (m.size > MAX_PATHS) m.delete(m.keys().next().value);
  }
  function _contractGranted(sender, abs) {
    const m = sender && typeof sender === 'object' ? contractGrants.get(sender) : null;
    const exp = m ? m.get(_fold(abs)) : null;
    return exp != null && exp > grantNow();
  }
  const NOT_DROPPED = Object.freeze({ code: 'E_BAD_PATH', error: 'Drop or pick that file again to add it.' });

  /** { paths } | refusal for a list of paths (or one string). `sender` binds them to the dropped set. */
  function _paths(v, sender, o = {}) {
    const list = typeof v === 'string' ? [v] : Array.isArray(v) ? v : null;
    if (!list || !list.length) return bad('Pick the files to add.');
    if (list.length > MAX_PATHS) return bad(`Drop at most ${MAX_PATHS} files at a time.`, 'E_TOO_MANY');
    for (const p of list) {
      const r = _pathRefusal(p);
      if (r) return { ok: false, ...r };
      const abs = path.resolve(p);
      if (!_granted(sender, abs) && !(o.contractOk && _contractGranted(sender, abs))) return { ok: false, ...NOT_DROPPED };
    }
    return { ok: true, paths: list.map((p) => path.resolve(p)) };
  }
  /** One path only: an array (or anything not a string) is refused, never cut to its first. */
  const _onePath = (v, sender, o) => (typeof v === 'string' ? _paths(v, sender, o) : bad('Pick one file.'));
  /** Rows of refused paths in the IPC shape: { path, code, reason, error }. */
  const _rows = (list) => (Array.isArray(list) ? list.map((x) => (x && typeof x === 'object' && x.error == null && typeof x.reason === 'string' ? { ...x, error: x.reason } : x)) : list);
  const _sender = (event) => (event && event.sender) || null;

  /**
   * Children of a dropped folder, without a realpath per file (a big folder must
   * not block the main thread). expandDrop never follows a symlink below a root,
   * so a child's real path is its root's real path plus the same tail: when
   * neither form of the root touches userData the child can't either; otherwise
   * the lexical tail is checked against userData (both forms), still no syscall.
   */
  function _childRefusals(roots, files) {
    const ud = userData();
    if (!ud) return { files: [], refused: files.map((f) => ({ path: f, code: 'E_NOT_READY', reason: NOT_READY.error })) };
    if (_udKey !== ud) { _udKey = ud; try { _udReal = fs.realpathSync.native(ud); } catch (_) { _udReal = path.resolve(ud); } }
    const udRoots = [path.resolve(ud), _udReal];
    const touches = (r) => udRoots.some((u) => _inside(u, r) || _inside(r, u));
    const info = roots.map((r) => {
      let real = r;
      try { real = fs.realpathSync.native(r); } catch (_) { /* expandDrop refused it */ }
      return { root: r, real, clean: !touches(r) && !touches(real) };
    });
    const out = [];
    const refused = [];
    for (const f of files) {
      if (typeof f !== 'string') continue;
      const abs = path.resolve(f);
      const owner = info.find((x) => _inside(x.root, abs));
      if (!owner) { refused.push({ path: f, ...NOT_DROPPED, reason: NOT_DROPPED.error }); continue; }
      if (owner.clean) { out.push(f); continue; }
      const tail = path.relative(owner.root, abs);
      const realAbs = tail ? path.join(owner.real, tail) : owner.real;
      if (udRoots.some((u) => _inside(u, abs) || _inside(u, realAbs))) {
        refused.push({ path: f, code: 'E_BAD_PATH', reason: 'That file is inside Fanmetrics’ own folder and can’t be added.' });
      } else out.push(f);
    }
    return { files: out, refused };
  }

  // ---- engine helpers ----------------------------------------------------------
  const withEngine = (fn) => async (payload, event) => {
    const e = engine();
    if (!e) return notReady();
    return _answer(await fn(e, _obj(payload), event));
  };
  /** A write-model edit with the engine's queue held (drained, nothing new starts). */
  async function exclusive(e, fn) {
    await e.pause();
    try {
      return _model(fn);
    } finally {
      e.resume();
    }
  }
  const wctx = rctx;
  // The engine's own folders (it exposes filesRoot; the others sit beside it in
  // the engine's userData), so a userDataDir dep that differs cannot mislead them.
  function _engineDir(e, leaf) {
    if (leaf === 'files' && typeof e.filesRoot === 'string' && e.filesRoot) return e.filesRoot;
    if (leaf === 'files-out' && typeof e.outRoot === 'string' && e.outRoot) return e.outRoot;
    if (typeof e.filesRoot === 'string' && e.filesRoot) return path.join(path.dirname(e.filesRoot), leaf);
    const ud = userData();
    return ud ? path.join(ud, leaf) : null;
  }
  /** The thumbnail already on disk for an item, or null: never renders one (drag-out can't wait). */
  function _cachedThumb(e, id) {
    try {
      const db = rctx().db || require('../v2/db/helpers/db-safe').tryDb();
      if (!db) return null;
      const row = db.prepare('SELECT file_sha FROM file_items WHERE id = ?').get(id);
      const root = _engineDir(e, 'files-thumbs');
      if (!row || typeof row.file_sha !== 'string' || !/^[0-9a-f]{64}$/i.test(row.file_sha) || !root) return null;
      const abs = path.join(root, `${row.file_sha}.jpg`);
      const st = fs.lstatSync(abs);
      return st.isFile() && st.size > 0 ? abs : null;
    } catch (_) {
      return null;
    }
  }

  const LATE = Symbol('late');
  const _ms = (v, d) => (Number.isFinite(v) && v >= 0 ? v : d);
  const dragDeadline = () => _ms(deps.dragDeadlineMs, DRAG_DEADLINE_MS);
  const previewDeadline = () => _ms(deps.previewDeadlineMs, PREVIEW_DEADLINE_MS);
  const logWarn = (...a) => { try { (deps.log && typeof deps.log.warn === 'function' ? deps.log : console).warn(...a); } catch (_) { /* never throws */ } };
  /** `promise`'s value, or LATE once `ms` pass (the promise still runs; a later rejection is swallowed). */
  function _within(promise, ms) {
    promise.catch(() => {});
    let t = null;
    const late = new Promise((r) => { t = setTimeout(() => r(LATE), ms); });
    return Promise.race([promise, late]).finally(() => clearTimeout(t));
  }
  /**
   * The engine's named copy when it is already on disk with the blob's size and
   * time (the engine's own 'reused' check), without its queue; else null. The
   * engine is then asked in the background too, so its sweep counts the copy as
   * served now (it ages copies from when they were last handed out).
   */
  async function _cachedCopy(e, id) {
    try {
      if (typeof id !== 'string' || !/^[0-9A-Za-z-]{1,80}$/.test(id)) return null;
      const db = rctx().db || require('../v2/db/helpers/db-safe').tryDb();
      const filesRoot = _engineDir(e, 'files');
      const outRoot = _engineDir(e, 'files-out');
      if (!db || !filesRoot || !outRoot) return null;
      const it = db.prepare(`SELECT i.id, i.display_name, f.mime, f.stored_path FROM file_items i JOIN files f ON f.sha256 = i.file_sha
                             WHERE i.id = ? AND f.purge_pending_at IS NULL`).get(id);
      if (!it || typeof it.stored_path !== 'string' || !it.stored_path) return null;
      const src = await require('../files/lifecycle').insideReal(filesRoot, it.stored_path);
      const srcSt = await fs.promises.lstat(src);
      if (!srcSt.isFile()) return null;
      // lstat: a symlinked folder is not a directory here, so nothing outside is handed out.
      if (!(await fs.promises.lstat(outRoot)).isDirectory()) return null;
      const dir = path.join(outRoot, it.id);
      if (!(await fs.promises.lstat(dir)).isDirectory()) return null;
      const name = require('../files/intake').exportName(it.display_name, it.mime);
      const abs = path.join(dir, name);
      if (path.dirname(abs) !== dir) return null;
      const st = await fs.promises.lstat(abs);
      if (!st.isFile() || st.size !== srcSt.size || Math.trunc(st.mtimeMs / 1000) !== Math.trunc(srcSt.mtimeMs / 1000)) return null;
      try { Promise.resolve(e.exportCopy(id)).catch(() => {}); } catch (_) { /* best effort */ }
      return { ok: true, absPath: abs, name, reused: true };
    } catch (_) {
      return null;
    }
  }

  /** A named copy for Open / Reveal / Quick Look: on disk now, else the engine's within the deadline, else 'busy'. */
  async function _copy(e, id) {
    if (!_id(id)) return bad('Pick a file.');
    const fast = await _cachedCopy(e, id);
    if (fast) return fast;
    const r = await _within(Promise.resolve().then(() => e.exportCopy(id)), previewDeadline());
    if (r === LATE) return { ...BUSY };
    return r && r.ok ? r : _answer(r || bad('That file can’t be opened.', 'missing'));
  }

  function _previewFile(event) {
    let win = null;
    try { win = BW().fromWebContents(event && event.sender); } catch (_) { win = null; }
    if (typeof deps.previewFor === 'function') return deps.previewFor(win);
    return (abs, name) => {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed()) || typeof win.previewFile !== 'function') return false;
      win.previewFile(abs, name);
      return true;
    };
  }

  // ---- reads -----------------------------------------------------------------
  const LIST_SPEC = {
    view: (v) => (typeof v === 'string' && v.length <= 40 ? v : undefined),
    accountId: nullableId, releaseId: _id, eventId: _id, collectionId: _id,
    includeOrg: bool,
    family: (v) => (typeof v === 'string' && v.length <= 40 ? v : undefined),
    type: (v) => (typeof v === 'string' && v.length <= 40 ? v : undefined),
    addedBy: (v) => _optStr(v, 120),
    month: (v) => (typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) ? v : undefined),
    cursor: (v) => _optStr(v, 400),
    limit: _limit,
  };
  ipcMain.handle(CHANNELS.FILES.LIST, read((payload) => {
    const { out, error } = _pick(_obj(payload), LIST_SPEC);
    if (error) return bad(error);
    return rm(R().listFiles, out);
  }));
  ipcMain.handle(CHANNELS.FILES.FACETS, read((payload) => {
    const { out, error } = _pick(_obj(payload), { accountId: nullableId, includeOrg: bool });
    if (error) return bad(error);
    return rm(R().facets, out);
  }));
  ipcMain.handle(CHANNELS.FILES.SEARCH, read((payload) => {
    const p = _obj(payload);
    if (typeof p.q !== 'string' || p.q.length > 200) return bad('Type what to look for.');
    const { out, error } = _pick(p, { accountId: nullableId, includeOrg: bool, collectionId: _id, limit: (v) => _limit(v, 200) });
    if (error) return bad(error);
    return rm(R().searchFiles, { q: p.q, ...out });
  }));
  ipcMain.handle(CHANNELS.FILES.CARD, read((payload) => {
    const p = _obj(payload);
    if (!CARD_OWNERS.includes(p.owner)) return bad('Pick a release, show or day.');
    const limit = _limit(p.limit, 48);
    if (p.owner === 'journal') {
      if (typeof p.id !== 'string' || !DAY_RE.test(p.id)) return bad('Pick a day.');
      return rm(R().journalFilesCard, { day: p.id, limit });
    }
    if (!_id(p.id)) return bad('Pick a release or show.');
    return p.owner === 'release'
      ? rm(R().releaseFilesCard, { releaseId: p.id, limit })
      : rm(R().eventFilesCard, { eventId: p.id, limit });
  }));
  ipcMain.handle(CHANNELS.FILES.COLLECTIONS, read(() => rm(R().listCollections, {})));
  ipcMain.handle(CHANNELS.FILES.TAGS, read((payload) => {
    const { out, error } = _pick(_obj(payload), { prefix: (v) => _optStr(v, 80), limit: (v) => _limit(v, 200) });
    if (error) return bad(error);
    return rm(R().listTags, out);
  }));
  ipcMain.handle(CHANNELS.FILES.VERSIONS, read((payload) => {
    const p = _obj(payload);
    const itemId = _id(p.itemId) || _id(p.id);
    if (!itemId) return bad('Pick a file.');
    return rm(R().listVersions, { itemId });
  }));
  ipcMain.handle(CHANNELS.FILES.SIMILAR_LIVE, read((payload) => {
    const p = _obj(payload);
    const itemId = _id(p.itemId) || _id(p.id);
    if (!itemId) return bad('Pick a file.');
    return rm(R().similarLive, { itemId });
  }));
  ipcMain.handle(CHANNELS.FILES.STORAGE, read(async () => {
    const e = engine();
    if (e) return e.storage();
    return rm(R().storage, {});
  }));

  // Thumbnails as data URLs (CSP allows img-src data:; no new protocol). A file
  // with no thumbnail, or one over the cap, is null: never a broken URL.
  ipcMain.handle(CHANNELS.FILES.THUMBS, read(withEngine(async (e, p) => {
    const ids = _idList(p.ids, Infinity);
    if (!ids) return bad('Pick the files.');
    if (ids.length > MAX_THUMBS) return bad(`Ask for at most ${MAX_THUMBS} thumbnails at a time.`, 'E_TOO_MANY');
    const out = new Map();
    let budget = MAX_THUMBS_BYTES;
    for (const id of ids) {
      out.set(id, null);
      // One already on disk is read without the queue (a Backup pause never stalls the grid).
      const cached = _cachedThumb(e, id);
      let t = cached ? { ok: true, absPath: cached } : null;
      if (!t) { try { t = await e.thumbnail(id); } catch (_) { t = null; } }
      if (!t || !t.ok || typeof t.absPath !== 'string') continue;
      try {
        const st = await fs.promises.stat(t.absPath);
        if (!st.isFile() || st.size === 0 || st.size > MAX_THUMB_BYTES || st.size > budget) continue;
        const buf = await fs.promises.readFile(t.absPath);
        if (buf.length === 0 || buf.length > budget) continue;
        budget -= buf.length;
        out.set(id, `data:image/jpeg;base64,${buf.toString('base64')}`);
      } catch (_) { /* null */ }
    }
    return Object.fromEntries(out);
  })));

  // Quick Look in the window that asked, one file (see the header: one shared panel).
  ipcMain.handle(CHANNELS.FILES.QUICKLOOK, read(withEngine(async (e, p, event) => {
    const ids = Array.isArray(p.ids) ? p.ids : [p.id];
    if (!ids.length || ids.length > 2 || !ids.every((x) => _id(x))) return bad('Pick a file.');
    if (ids.length > 1) return bad('Quick Look shows one file at a time.', 'one-at-a-time');
    const id = ids[0];
    const filesRoot = _engineDir(e, 'files');
    const outRoot = _engineDir(e, 'files-out');
    if (!filesRoot || !outRoot) return notReady();
    const { createPreview } = require('../files/preview');
    const pv = createPreview({ filesRoot, outRoot, previewFile: _previewFile(event) });
    const c = await _copy(e, id);
    if (!c.ok) return { ...c, results: [] };
    const r = _answer(await pv.quickLook({ exportPath: c.absPath, displayName: c.name }));
    if (!r.ok) return { ...r, results: [] };
    return { ok: true, results: [{ id, ok: true }] };
  })));
  ipcMain.handle(CHANNELS.FILES.OPEN, read(withEngine(async (e, p) => {
    const c = await _copy(e, p.id);
    if (!c.ok) return c;
    const err = await shell().openPath(c.absPath);
    return err ? { ok: false, code: 'E_OPEN', error: 'That file couldn’t be opened.' } : { ok: true };
  })));
  ipcMain.handle(CHANNELS.FILES.REVEAL, read(withEngine(async (e, p) => {
    const c = await _copy(e, p.id);
    if (!c.ok) return c;
    shell().showItemInFolder(c.absPath);
    return { ok: true };
  })));
  // Fire-and-forget: a named copy dragged out of the window (no reply).
  ipcMain.on(CHANNELS.FILES.START_DRAG, send(async (payload, event) => {
    const e = engine();
    const p = _obj(payload);
    if (!e || !_id(p.id) || !event || !event.sender || typeof event.sender.startDrag !== 'function') return;
    let c = await _cachedCopy(e, p.id);
    if (!c) {
      const ms = dragDeadline();
      c = await _within(Promise.resolve().then(() => e.exportCopy(p.id)), ms);
      if (c === LATE) {
        // The mouse is up by now: startDrag would do nothing or start a stray drag.
        // The copy still lands, so the next drag of this file starts at once.
        logWarn(`[files-handlers] drag-out skipped: the named copy took over ${ms} ms`);
        return;
      }
    }
    if (!c || !c.ok) return;
    if (typeof event.sender.isDestroyed === 'function' && event.sender.isDestroyed()) return;
    // Only a thumbnail already on disk: rendering one now (a queue job) would
    // land after the OS drag ended, and startDrag would then do nothing.
    let icon = _cachedThumb(e, p.id);
    if (!icon) {
      const ni = deps.nativeImage || _electron().nativeImage;
      icon = ni.createFromDataURL(BLANK_PNG);
    }
    event.sender.startDrag({ file: c.absPath, icon });
  }));
  ipcMain.handle(CHANNELS.FILES.EXPAND, read(withEngine(async (e, p, event) => {
    const v = _paths(p.paths, _sender(event));
    if (!v.ok) return v;
    const r = await e.expandDrop(v.paths);
    // A folder walk can reach userData too (a drop of its parent): those files are refused here.
    const kids = _childRefusals(v.paths, Array.isArray(r.files) ? r.files : []);
    const refused = [...(Array.isArray(r.refused) ? r.refused : []), ...kids.refused];
    // Exactly what the walk returned joins the dropped set; nothing else under the folder does.
    _grantList(_sender(event), kids.files);
    return { ok: true, ...r, files: kids.files, refused: _rows(refused) };
  })));
  ipcMain.handle(CHANNELS.FILES.WAITING, read(withEngine(async (e) => ({ ok: true, rows: await e.waiting() }))));
  ipcMain.handle(CHANNELS.FILES.INTAKE, read(withEngine(async (e, p) => {
    if (!_id(p.queueId)) return bad('Pick a waiting file.');
    return e.preview(p.queueId);
  })));
  ipcMain.handle(CHANNELS.FILES.PICK, read(async (_payload, event) => {
    let win = null;
    try { win = BW().fromWebContents(event && event.sender); } catch (_) { win = null; }
    const opts = { properties: ['openFile', 'openDirectory', 'multiSelections'] };
    const r = win ? await dialog().showOpenDialog(win, opts) : await dialog().showOpenDialog(opts);
    if (!r || r.canceled || !Array.isArray(r.filePaths)) return { ok: true, paths: [] };
    const paths = r.filePaths.filter((f) => !_pathRefusal(f)).slice(0, MAX_PATHS);
    // The person chose these in the system panel: they join this window's dropped set.
    grantPaths(_sender(event), paths);
    return { ok: true, paths, refused: r.filePaths.length - paths.length };
  }));

  // ---- intake writes (engine methods: on its queue) ---------------------------
  ipcMain.handle(CHANNELS.FILES.STAGE_ALL, write(withEngine(async (e, p, event) => {
    const v = _paths(p.paths, _sender(event));
    if (!v.ok) return v;
    const dropTarget = _dropTarget(p.dropTarget);
    if (dropTarget === undefined) return bad('That drop target can’t be used.');
    const sender = event && event.sender;
    const r = await e.stageAll(v.paths, {
      dropTarget,
      addedBy: actor(),
      onEach: (_res, i, total) => sendFilesProgress(sender, { done: i + 1, total, path: v.paths[i] }),
    });
    if (!r || typeof r !== 'object' || !Array.isArray(r.refused)) return r;
    for (const x of r.refused) if (x && x.code === 'contract-suspected') _grantContract(_sender(event), x.path);
    return { ...r, refused: _rows(r.refused) };
  })));
  ipcMain.handle(CHANNELS.FILES.STAGE, write(withEngine(async (e, p, event) => {
    const contractOk = p.contractOk === true;
    const v = _onePath(p.path, _sender(event), { contractOk });
    if (!v.ok) return v;
    const dropTarget = _dropTarget(p.dropTarget);
    if (dropTarget === undefined) return bad('That drop target can’t be used.');
    const r = await e.stage(v.paths[0], { dropTarget, addedBy: actor(), contractOk });
    // "Add anyway" may come long after the drop (the sheet left open): keep it usable.
    if (r && r.ok === false && r.code === 'contract-suspected') _grantContract(_sender(event), v.paths[0]);
    return r;
  })));
  ipcMain.handle(CHANNELS.FILES.ADD, write(withEngine(async (e, p) => {
    if (!_id(p.queueId)) return bad('Pick a waiting file.');
    const { out, error } = _pick(_obj(p.choice), CHOICE);
    if (error) return bad(error);
    return e.add(p.queueId, { ...out, addedBy: actor() });
  })));
  ipcMain.handle(CHANNELS.FILES.ADD_ALL, write(withEngine(async (e, p) => {
    let ids = null;
    if (p.ids != null) {
      ids = _idList(p.ids);
      if (!ids) return bad('Pick the waiting files.');
    }
    const choices = {};
    const raw = _obj(p.choices);
    const keys = Object.keys(raw);
    if (keys.length > MAX_IDS) return bad('Too many files.', 'E_TOO_MANY');
    for (const k of keys) {
      if (!_id(k)) return bad('Pick the waiting files.');
      const { out, error } = _pick(_obj(raw[k]), CHOICE);
      if (error) return bad(error);
      choices[k] = { ...out, addedBy: actor() };
    }
    // Rows with no explicit choice still record who added them.
    const list = ids || (await e.waiting()).map((r) => r.queueId);
    for (const id of list) if (!choices[id]) choices[id] = { addedBy: actor() };
    return e.addAll({ ids: list, choices });
  })));
  ipcMain.handle(CHANNELS.FILES.DISCARD, write(withEngine(async (e, p) => {
    if (!_id(p.queueId)) return bad('Pick a waiting file.');
    return e.discard(p.queueId);
  })));
  ipcMain.handle(CHANNELS.FILES.UNDO_ADD, write(withEngine(async (e, p) => {
    const token = typeof p.undo === 'string' ? p.undo : _obj(p.undo).token;
    if (typeof token !== 'string' || !token || token.length > 200) return bad('There’s nothing to undo.', 'expired');
    return e.undoAdd(token);
  })));
  ipcMain.handle(CHANNELS.FILES.CORRECT, write(withEngine(async (e, p) => {
    if (!_id(p.id)) return bad('Pick a file.');
    const { out, error } = _pick(p, { type: fileType, accountId: nullableId, ownerScope, releaseId: nullableId, eventId: nullableId, displayName, journalDay: dayOrNull });
    if (error) return bad(error);
    if (!Object.keys(out).length) return bad('Nothing to change.');
    return e.correctItem({ id: p.id, ...out });
  })));
  ipcMain.handle(CHANNELS.FILES.PURGE_NOW, write(withEngine(async (e, p) => {
    const ids = _idList(p.ids);
    if (!ids) return bad('Pick the files.');
    if (p.confirm !== 2) return bad('Confirm twice to delete now.', 'E_CONFIRM');
    return e.purgeNow({ ids, confirm: 2 });
  })));
  ipcMain.handle(CHANNELS.FILES.REPLACE, write(withEngine(async (e, p, event) => {
    if (!_id(p.itemId)) return bad('Pick a file.');
    const v = _onePath(p.path, _sender(event));
    if (!v.ok) return v;
    return e.replaceFile(p.itemId, v.paths[0], { addedBy: actor(), contractOk: p.contractOk === true });
  })));

  // ---- library edits (write model, queue held) --------------------------------
  const moveUndos = new Map();
  const nowMs = () => {
    try { const t = typeof deps.now === 'function' ? Number(deps.now()) : Date.now(); return Number.isFinite(t) ? t : Date.now(); } catch (_) { return Date.now(); }
  };
  const moveUndoTtl = Number.isFinite(deps.moveUndoTtlMs) && deps.moveUndoTtlMs > 0 ? deps.moveUndoTtlMs : MOVE_UNDO_TTL_MS;
  function _mintMoveUndo(payload) {
    const t = nowMs();
    for (const [k, v] of moveUndos) if (v.expiresMs <= t) moveUndos.delete(k);
    while (moveUndos.size >= MOVE_UNDOS_MAX) moveUndos.delete(moveUndos.keys().next().value);
    const token = require('crypto').randomUUID();
    moveUndos.set(token, { payload, expiresMs: t + moveUndoTtl });
    return { token, moved: Array.isArray(payload.items) ? payload.items.length : 0, expiresAt: new Date(t + moveUndoTtl).toISOString() };
  }
  const edit = (check) => write(withEngine(async (e, p) => {
    const r = check(p);
    if (r && r.ok === false) return r;
    return exclusive(e, () => r());
  }));
  ipcMain.handle(CHANNELS.FILES.ATTACH, edit((p) => {
    if (!_id(p.id)) return bad('Pick a file.');
    const { out, error } = _pick(p, { accountId: nullableId, releaseId: nullableId, eventId: nullableId, ownerScope, journalDay: dayOrNull });
    if (error) return bad(error);
    return () => W().attachItem({ id: p.id, ...out }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.DETACH, edit((p) => {
    if (!_id(p.id)) return bad('Pick a file.');
    if (!DETACH_FROM.includes(p.from)) return bad('Pick what to detach the file from.');
    return () => W().detachItem({ id: p.id, from: p.from }, wctx());
  }));
  // The move's undo payload stays in main behind an opaque, single-use token
  // (as engine.undoAdd does): the renderer can only name a move this handler
  // made, never hand undoMove events, tasks or another artist of its own.
  ipcMain.handle(CHANNELS.FILES.MOVE, edit((p) => {
    const ids = _idList(p.ids);
    if (!ids) return bad('Pick the files.');
    if (p.accountId !== null && !_id(p.accountId)) return bad('Pick an artist.');
    return () => {
      const r = W().moveItems({ ids, accountId: p.accountId }, wctx());
      if (!r || r.ok !== true || !r.undo) return r;
      return { ...r, undo: _mintMoveUndo(r.undo) };
    };
  }));
  ipcMain.handle(CHANNELS.FILES.UNDO_MOVE, write(withEngine(async (e, p) => {
    const u = p.undo;
    const token = typeof u === 'string' ? u : u && typeof u === 'object' && typeof u.token === 'string' ? u.token : null;
    const entry = token ? moveUndos.get(token) : null;
    if (!entry || entry.expiresMs <= nowMs()) {
      if (entry) moveUndos.delete(token);
      return bad('Undo is only there just after a move.', 'expired');
    }
    // Claimed now, before the queue wait: a second Undo with the same token (a
    // double-click, or one racing a re-move) answers 'expired', never re-runs.
    moveUndos.delete(token);
    // A failed undo (pause, write model, or a throw) hands the token back, so the
    // toast's Undo can be tried again; a success never does.
    const putBack = () => { if (entry.expiresMs > nowMs() && !moveUndos.has(token)) moveUndos.set(token, entry); };
    let r;
    try {
      r = await exclusive(e, () => W().undoMove({ undo: entry.payload }, wctx()));
    } catch (err) {
      putBack();
      throw err;
    }
    if (!r || r.ok !== true) putBack();
    return r;
  })));
  ipcMain.handle(CHANNELS.FILES.DELETE, edit((p) => {
    const ids = _idList(p.ids);
    if (!ids) return bad('Pick the files.');
    return () => W().softDelete({ ids, deletedBy: actor() }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.RESTORE, edit((p) => {
    const ids = _idList(p.ids);
    if (!ids) return bad('Pick the files.');
    return () => W().restore({ ids }, wctx());
  }));
  const name = (v) => typeof v === 'string' && v.trim() && v.length <= 200;
  ipcMain.handle(CHANNELS.FILES.COLLECTION_CREATE, edit((p) => {
    if (!name(p.name)) return bad('Name the collection.');
    if (p.parentId != null && !_id(p.parentId)) return bad('Pick a collection.');
    return () => W().createCollection({ name: p.name, parentId: p.parentId || null, createdBy: actor() }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.COLLECTION_RENAME, edit((p) => {
    if (!_id(p.id)) return bad('Pick a collection.');
    if (!name(p.name)) return bad('Name the collection.');
    return () => W().renameCollection({ id: p.id, name: p.name }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.COLLECTION_MOVE, edit((p) => {
    if (!_id(p.id)) return bad('Pick a collection.');
    if (p.parentId != null && !_id(p.parentId)) return bad('Pick a collection.');
    return () => W().moveCollection({ id: p.id, parentId: p.parentId || null }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.COLLECTION_DELETE, edit((p) => {
    if (!_id(p.id)) return bad('Pick a collection.');
    return () => W().deleteCollection({ id: p.id }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.COLLECTION_RESTORE, edit((p) => {
    if (!_id(p.id)) return bad('Pick a collection.');
    return () => W().restoreCollection({ id: p.id }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.COLLECTION_ADD, edit((p) => {
    const itemIds = _idList(p.itemIds);
    if (!_id(p.collectionId) || !itemIds) return bad('Pick a collection and files.');
    return () => W().addToCollection({ collectionId: p.collectionId, itemIds }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.COLLECTION_REMOVE, edit((p) => {
    const itemIds = _idList(p.itemIds);
    if (!_id(p.collectionId) || !itemIds) return bad('Pick a collection and files.');
    return () => W().removeFromCollection({ collectionId: p.collectionId, itemIds }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.TAG, edit((p) => {
    if (!_id(p.itemId)) return bad('Pick a file.');
    if (!name(p.name)) return bad('Type a tag.');
    return () => W().tagItem({ itemId: p.itemId, name: p.name }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.UNTAG, edit((p) => {
    if (!_id(p.itemId) || !_tagId(p.tagId)) return bad('Pick a file and a tag.');
    return () => W().untagItem({ itemId: p.itemId, tagId: _tagId(p.tagId) }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.TAG_RENAME, edit((p) => {
    if (!_tagId(p.tagId)) return bad('Pick a tag.');
    if (!name(p.name)) return bad('Type a tag.');
    return () => W().renameTag({ tagId: _tagId(p.tagId), name: p.name }, wctx());
  }));
  ipcMain.handle(CHANNELS.FILES.TAG_DELETE, edit((p) => {
    if (!_tagId(p.tagId)) return bad('Pick a tag.');
    return () => W().deleteTag({ tagId: _tagId(p.tagId) }, wctx());
  }));

  // Drops: preload's files.pathOf(File) reports the path webUtils gave it (one-way).
  if (CHANNELS.FILES.GRANT) {
    ipcMain.on(CHANNELS.FILES.GRANT, send((payload, event) => {
      const p = _obj(payload);
      grantPaths(_sender(event), typeof p.path === 'string' ? [p.path] : p.paths);
    }));
  }

  return { grantPaths };
}

/**
 * main → renderer push for stage-all progress (CHANNELS.FILES.PROGRESS).
 * Payload: { done, total, path? } (counts of staged paths; path is the one just
 * finished, for the sheet's line). A destroyed window is skipped, never thrown.
 */
function sendFilesProgress(webContents, { done, total, path: p } = {}) {
  try {
    if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) return false;
    if (typeof webContents.send !== 'function') return false;
    const msg = { done: Number(done) || 0, total: Number(total) || 0 };
    if (typeof p === 'string' && p) msg.path = p;
    webContents.send(require('../ipc-contract').CHANNELS.FILES.PROGRESS, msg);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * The channels in this module that change data. Each is registered through
 * write(), so it refuses first while the DB is read-only or a restore runs
 * (deps.writeRefusal). main adds them to RESTORE_GATED_CHANNELS.
 */
function writeChannels(CHANNELS) {
  return [
    CHANNELS.FILES.STAGE_ALL,
    CHANNELS.FILES.STAGE,
    CHANNELS.FILES.ADD,
    CHANNELS.FILES.ADD_ALL,
    CHANNELS.FILES.DISCARD,
    CHANNELS.FILES.UNDO_ADD,
    CHANNELS.FILES.CORRECT,
    CHANNELS.FILES.ATTACH,
    CHANNELS.FILES.DETACH,
    CHANNELS.FILES.MOVE,
    CHANNELS.FILES.UNDO_MOVE,
    CHANNELS.FILES.DELETE,
    CHANNELS.FILES.RESTORE,
    CHANNELS.FILES.PURGE_NOW,
    CHANNELS.FILES.REPLACE,
    CHANNELS.FILES.COLLECTION_CREATE,
    CHANNELS.FILES.COLLECTION_RENAME,
    CHANNELS.FILES.COLLECTION_MOVE,
    CHANNELS.FILES.COLLECTION_DELETE,
    CHANNELS.FILES.COLLECTION_RESTORE,
    CHANNELS.FILES.COLLECTION_ADD,
    CHANNELS.FILES.COLLECTION_REMOVE,
    CHANNELS.FILES.TAG,
    CHANNELS.FILES.UNTAG,
    CHANNELS.FILES.TAG_RENAME,
    CHANNELS.FILES.TAG_DELETE,
  ];
}

module.exports = { registerFilesHandlers, writeChannels, sendFilesProgress, NOT_READY };
