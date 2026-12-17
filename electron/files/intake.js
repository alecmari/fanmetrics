'use strict';

// The Files intake engine (PLAN-1.7 §4.2, §11.1, §11.2, §11.5). 1.7 Files
// engine 2026-10-01. Backend only: the IPC handlers and the drop sheet call
// this; it never talks to a window.
//
// const engine = createIntake({ userData, db?, now?, freeBytes?, hooks?, policy? })
//   engine.start()                            -> { cleanedTemp, notAdded, expired, removedStaged, waiting }
//   engine.stage(absPath, { dropTarget?, addedBy?, contractOk? })
//        -> { ok: true, queueId, sha256, sniff, guess, alreadyInLibrary, willRestore, duplicateOf?, retargeted? }
//        (retargeted: the same bytes were waiting and this drop's page target replaced the earlier one)
//         | { ok: false, code, reason, skipped?, by? }
//        code 'contract-suspected' (policy.contracts 'ask', the default since the owner's
//        2026-10-01 decision: stage again with { contractOk: true } to add it anyway) or
//        'contract' (policy.contracts 'refuse': no way past it); by: 'name' | 'text'
//        willRestore: null, or (only deleted copies of these bytes exist) what Add
//        will bring back: { itemId, displayName, type, accountId, releaseId, eventId, changed: [keys] }
//   engine.add(queueId, { type?, accountId?, releaseId?, eventId?, displayName?, addedBy?, addAnother? })
//        -> { ok: true, kind: 'add' | 'restore', itemId, restored, fileCreated, changed?, branchChanged? }
//         | { ok: false, code, reason, existing? }
//        code 'bad-link': an artist / release / event that can't be used (checked before any copy);
//        'invalid': another field the write model refused (its message is the reason).
//        branchChanged: the dry run and the real write took different branches (the library changed mid-copy).
//   engine.stageAll(paths, { dropTarget?, onEach? })  -> { ok, staged: [...stage results], refused: [{ path, code, reason }] }
//        | { ok: false, code: 'no-space', reason, needBytes, freeBytes }  (one check for the whole drop, before any copy)
//   engine.addAll({ ids?, choices?, onEach? }) -> { ok, added: [...], failed: [{ queueId, code, reason }] }
//        | { ok: false, code: 'no-space', reason, needBytes, freeBytes, added: [], failed: [] }
//        Both run one queue job per file (a pause() lands between files) and
//        reserve the batch's bytes up front; onEach(result, index, total) reports progress.
//   engine.discard(queueId)                  -> { ok }
//   engine.waiting()                         -> rows still waiting (pending + not added), oldest first, each with willRestore
//   engine.preview(queueId)                  -> { ok, ...that row } | { ok: false, code: 'gone' }  (render resumed rows from this)
//   engine.importFile(absPath, opts)         -> stage + add in one step (reference files that just attach)
//   engine.replaceFile(itemId, absPath, { addedBy? }) -> { ok, itemId, versionId, ... } (old bytes kept as a version)
//        | { ok: false, code: 'gone' | 'deleted' | <any stage refusal> }
//   engine.expandDrop(paths)                 -> { files: [abs], refused: [{ path, code, reason }], skipped, tooDeep, truncated }
//   engine.purgeAtIdle({ idle }) / sweepOrphans(opts) / diskIntegrity()   (lifecycle.js, on the queue)
//   engine.pause() -> Promise (resolves once the work queued before the first pause drains; new work waits)
//   engine.resume()  (pauses nest: Backup and Export may each pause; work runs again after the last resume)
//   engine.idle()  -> Promise (resolves when the queue is empty)
//   engine.storedAbsPath(storedPath) -> absolute path inside userData/files
//   (alignment 2026-10-01, migration 073)
//   engine.exportCopy(itemId)  -> { ok, absPath, name } a read-only named copy with a real extension
//        (userData/files-out/<itemId>/<name>.<ext>) for Open, Show in Finder, drag-out and Quick Look
//   engine.thumbnail(itemId)   -> { ok, absPath, cached } JPEG in userData/files-thumbs/<sha>.jpg (opts.createThumbnail injectable)
//   engine.storage()           -> read model storage() + { thumbBytes, thumbs }
//   engine.undoAdd(undo)       -> undo of add(): add() and addAll() items carry `undo` = { token, kind, itemId, expiresAt };
//        pass it (or just its token) back. Tokens live in main for opts.undoTtlMs (5 min), once each;
//        an unknown, used or expired token answers { ok: false, code: 'expired' }
//   engine.purgeNow({ ids, confirm: 2 }) -> "Delete now…" from Recently Deleted (two-phase unlink)
//   engine.correctItem({ id, ...updateItem fields }) -> updateItem, then learns under the stage-time signature
//   engine.isReader()          -> true when policy.readOnly or opts.isWriter() === false: every write
//        (stage, stageAll, add, addAll, discard, importFile, replaceFile, undoAdd, purgeNow, correctItem)
//        answers { ok: false, code: 'reader' }; exportCopy / thumbnail / Quick Look stay allowed
//   stage() of an .eml also returns email { from, fromAddress, subject, date, skipped } and children[]
//   (each attachment staged as its own row, drop_target_json.parent = the email's queueId), plus
//   existing[] (live items with these bytes and their links) and facts { width, height, pages }.
//
// LAYOUT (all under userData)
//   files/<aa>/<bb>/<sha256>     the library: content-addressed, never by name
//   files-intake/tmp/*.part      copies in flight (deleted at the next start)
//   files-intake/staged/<uuid>   bytes waiting for "Add" (7 days, then expired)
//
// SAFETY RULES
//   * ONE queue per engine: every stage / add / purge / sweep runs in order,
//     so a second drop of the same file waits and is then recognised (§11.5).
//   * Bytes first, row second: a copy goes to a .part, is fsynced, then
//     renamed into place; only then is the row written. A crash leaves an
//     orphan (swept after 24 h) or a .part (deleted at start), never a row
//     without its bytes.
//   * The source is read through ONE open descriptor (no symlink followed),
//     so a rename or move of the original mid-copy can't mix two files; a
//     size or time change mid-copy refuses ("changed while adding").
//   * Nothing is added until add(): the queue row waits as pending, and at
//     the next start as "Not added", for 7 days. Expiry runs at start and on
//     every idle purge / orphan sweep (a Mac open for weeks still expires),
//     and an expired row can't be added even before that runs.
//   * Below userData/files and files-intake, every folder a write or an
//     unlink goes through must be a real folder, not a symlink, so a swapped
//     folder can never redirect a rename or an unlink outside userData.
//   * add() of bytes already in the library: a live item answers
//     already-in-library (unless addAnother); only deleted ones restore the
//     most recent instead of making a duplicate (§11.1 / §11.2). The restore
//     keeps the item's own name and links, except what the drop said (a drop
//     on a release or an artist page, as the sheet showed it) and what the
//     person chose; stage() returns willRestore so the sheet shows exactly that.
//   * add() checks its whole database write first (a rolled-back dry run), so
//     an unknown artist or a crossing link is refused before any bytes move.
//   * The stage-time guess (signature and where each field came from) is kept
//     with the queue row (drop_target_json.__guess), so add() learns under the
//     signature the person saw, even if a release was created in between.
//   * Pass the person's choices to add() (not updateIntakeGuess): the row's
//     guessed_* columns stay the original guess, and add() learns from the
//     difference.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const W = require('../v2/write-models/files');
const { tx } = require('../v2/write-models/_local-tx');
const sniffer = require('./sniff');
const meta = require('./meta');
const { fileSource } = require('./zip');
const G = require('./guess');
const L = require('./lifecycle');

const CHUNK = 1024 * 1024;
const TEXT_CAP = 65536;
const THUMB_PX = 512;
const SPACE_MARGIN = 100 * 1024 * 1024;
const MAX_EXPAND = 2000;
const MAX_DEPTH = 6;
const MB = (n) => `${Math.max(0, Math.ceil(n / (1024 * 1024)))} MB`;

const REASONS = Object.freeze({
  folder: 'That’s a folder. Open it and drop the files inside, or drop it on the Files library.',
  symlink: 'That’s an alias or shortcut to another file. Drop the original file instead.',
  'not-downloaded': 'This file is in iCloud and isn’t downloaded yet. Download it in Finder first, then drop it again.',
  empty: 'This file is empty.',
  unreadable: 'Fanmetrics can’t read this file. Check it isn’t locked or still being saved.',
  'not-found': 'That file isn’t there any more.',
  'too-big': 'Files over 50 MB can’t be added.',
  archive: 'Archives (like .zip) can’t be added. Open it and drop the files inside.',
  'audio-video': 'Audio and video aren’t stored in Fanmetrics. Link the release instead.',
  app: 'Apps, installers and scripts can’t be added.',
  password: 'This file is password-protected. Remove the password, then drop it again.',
  encrypted: 'This PDF is encrypted in a way Fanmetrics can’t open. Save a copy without encryption, then drop it again.',
  damaged: 'This file looks damaged or incomplete. Download or export it again.',
  contract: 'Contracts and legal agreements aren’t stored in Fanmetrics (by policy).',
  'contract-suspected': 'This looks like a contract or legal agreement, which Fanmetrics doesn’t store. If it isn’t one, add it anyway.',
  unsupported: 'Fanmetrics doesn’t take this kind of file.',
  'no-space': 'There isn’t enough free space on this Mac. See Settings › Storage.',
  changed: 'The file changed while it was being added. Try again once it’s saved.',
  gone: 'That file is no longer waiting to be added.',
  'bad-link': 'That artist, release or event can’t be used any more. Choose another.',
  invalid: 'That can’t be saved. Check the name and try again.',
  'already-in-library': 'This file is already in the library.',
  reader: 'Files are added on the writer Mac. This Mac can open them, not add or remove them.',
});

function refusal(code, extra = {}) { return { ok: false, code, reason: REASONS[code] || REASONS.unsupported, ...extra }; }

// Finder / Office junk: skipped without a fuss (§11.1).
function isJunkName(name) { return name === '.DS_Store' || name.startsWith('._') || name.startsWith('~$') || name === 'Thumbs.db' || name === 'desktop.ini'; }
// iCloud "Optimize storage" placeholder: ".Name.pdf.icloud".
function isICloudPlaceholder(name) { return /^\..+\.icloud$/i.test(name); }

const CONTRACT_NAME = /\b(contract|contracts|agreement|nda|non disclosure|deal memo|terms and conditions|engagement letter)\b/;
const CONTRACT_STRONG = ['in witness whereof', 'hereinafter', 'party of the first part', 'hereby agree', 'executed as of'];
const CONTRACT_WEAK = ['this agreement', 'the parties', 'governing law', 'indemnif', 'force majeure', 'terms and conditions',
  'termination', 'breach', 'whereas'];

/**
 * Policy heuristic: a contract by its name, or by legal phrasing in its first
 * text. `entities` are the normalised artist / release / event names: they
 * are folded out of the name first, so cover art for a release called "The
 * Contract" is not a contract. An image needs text evidence (it has none
 * today), never a name hit alone: a photo is not refused by its name.
 */
function isContract({ name, text, family = null, entities = [] } = {}) {
  let n = ` ${G.norm(name)} `;
  for (const e of [...entities].filter((x) => x && x.length >= 3).sort((a, b) => b.length - a.length)) n = n.split(` ${e} `).join(' entity ');
  if (family !== 'image' && CONTRACT_NAME.test(n.trim())) return { contract: true, by: 'name' };
  const t = G.norm(text);
  if (!t) return { contract: false };
  const strong = CONTRACT_STRONG.filter((p) => t.includes(p)).length;
  const weak = CONTRACT_WEAK.filter((p) => t.includes(G.norm(p))).length;
  const riderish = /\b(rider|hospitality|stage plot)\b/.test(n);
  const need = riderish ? 4 : 3;
  if (strong >= 2 || (strong >= 1 && weak >= 2) || weak >= need) return { contract: true, by: 'text' };
  return { contract: false };
}

/** The names isContract folds out: every live artist, release and event. */
function _entityNames(db) {
  try {
    const c = G.candidates(db);
    return [...c.accounts, ...c.releases, ...c.events].map((x) => x.n);
  } catch (_) { return []; }
}

// write-model messages about an artist / release / event link (files.js _refOk, _linkOwners).
const LINK_ERROR = /^Unknown (artist|release|event)\.$|^That artist was removed\.$|belongs to another artist\.$|attached to another artist's|can’t hold an organisation file/;

const blobRel = (sha) => `${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`;

// The extension a named copy gets, from the sniffed mime (never trusted from the name).
const EXT_BY_MIME = new Map([['image/jpeg', 'jpg'], ['image/tiff', 'tif'], ['text/plain', 'txt'], ['message/rfc822', 'eml'],
  ['text/calendar', 'ics'], ['text/markdown', 'md'], ['text/tab-separated-values', 'tsv'], ['application/rtf', 'rtf']]);
/**
 * A safe file name for a named copy: the display name without '/', ':',
 * control characters or a leading dot, at most 200 characters, ending in the
 * extension its sniffed type has ("Liberty Hall rider" + PDF -> "Liberty Hall rider.pdf").
 */
function exportName(displayName, mime) {
  const kind = KIND_BY_MIME.get(mime);
  const ext = EXT_BY_MIME.get(mime) || (kind && !['unknown', 'app', 'audio', 'video'].includes(kind) ? kind : null);
  // eslint-disable-next-line no-control-regex
  let base = String(displayName || '').normalize('NFC').replace(/[\u0000-\u001f\u007f/:\\]/g, '-').replace(/^[.\s~]+/, '').trim();
  if (ext && base.toLowerCase().endsWith(`.${ext}`)) base = base.slice(0, -(ext.length + 1));
  if (ext === 'jpg' && /\.jpe?g$/i.test(base)) base = base.replace(/\.jpe?g$/i, '');
  base = base.slice(0, 200).replace(/[.\s]+$/, '') || 'File';
  return ext ? `${base}.${ext}` : base;
}

async function _defaultThumbnail(absPath, px) {
  // eslint-disable-next-line global-require
  const { nativeImage } = require('electron');
  const img = await nativeImage.createThumbnailFromPath(absPath, { width: px, height: px });
  return img && !img.isEmpty() ? img.toJPEG(82) : null;
}
const KIND_BY_MIME = new Map(Object.entries(sniffer.KINDS).map(([k, [mime]]) => [mime, k]));

function _refuseKind(sn) {
  if (sn.encrypted) return sn.lock === 'unknown' ? 'encrypted' : 'password';
  if (sn.damaged) return 'damaged';
  if (sn.family === 'archive') return 'archive';
  if (sn.family === 'audio' || sn.family === 'video') return 'audio-video';
  if (sn.family === 'app') return 'app';
  if (!sn.allowed) return 'unsupported';
  return null;
}

async function _defaultFreeBytes(dir) {
  try {
    const s = await fs.promises.statfs(dir);
    return s.bavail * s.bsize;
  } catch (_) { return Infinity; }
}

// macOS SF_DATALESS (sys/stat.h): an iCloud / File Provider file whose bytes
// aren't on this Mac. Node's Stats has no st_flags, so /usr/bin/stat reads
// them, and only for a file with no blocks (the cheap pre-filter).
const SF_DATALESS = 0x40000000;

function _defaultStatFlags(abs) {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise((resolve) => {
    require('child_process').execFile('/usr/bin/stat', ['-f', '%f', '--', abs], { timeout: 3000 }, (err, out) => {
      const n = err ? NaN : Number.parseInt(String(out).trim(), 10);
      resolve(Number.isFinite(n) ? n : null);
    });
  });
}

/** true when `st` (an lstat) is a not-downloaded placeholder; flags = st_flags or null when unknown. */
function isDataless(st, flags) {
  if (!st || st.blocks > 0 || !(st.size > 0)) return false;
  if (flags != null) return (flags & SF_DATALESS) !== 0;
  return st.size > 4096; // no flags: a size with no blocks past one page is not real data
}

async function _hashFile(abs) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(abs, { highWaterMark: CHUNK })) hash.update(chunk);
  return hash.digest('hex');
}

async function _fsyncDir(dir) {
  let fh;
  try { fh = await fs.promises.open(dir, 'r'); await fh.sync(); } catch (_) { /* not supported everywhere */ } finally { if (fh) await fh.close().catch(() => {}); }
}

// The stage-time guess travels with its queue row under this drop_target_json key.
const GUESS_KEY = '__guess';
const LINKS = Object.freeze([['type', 'type', 'type'], ['accountId', 'account', 'account_id'],
  ['releaseId', 'release', 'release_id'], ['eventId', 'event', 'event_id']]);

/** A queue row's drop target (without the stored guess) and its stage-time guess { signature, sources }. */
function _rowMeta(row) {
  let raw = {};
  try { raw = JSON.parse(row.drop_target_json) || {}; } catch (_) { /* none */ }
  const { [GUESS_KEY]: meta, ...target } = raw && typeof raw === 'object' ? raw : {};
  return { target, meta: meta && typeof meta === 'object' ? meta : {} };
}
const _guessVals = (g) => Object.fromEntries(LINKS.map(([k, f]) => [k, g[f] ? g[f].value : null]));
const _guessSources = (g) => Object.fromEntries(LINKS.map(([, f]) => [f, g[f] ? g[f].source : 'none']));
// Each field's own confidence (the overall one is the weakest field's), so the
// attention strip can judge the artist guess on its own.
const _guessConfidences = (g) => Object.fromEntries(LINKS.map(([, f]) => [f, g[f] && typeof g[f].confidence === 'number' ? g[f].confidence : 0]));
// How many email levels a drop opens: a forwarded .eml inside an .eml is
// staged as a file, never walked again (one drop can't fan out without bound).
const MAX_EML_NESTING = 1;
// Named copies (Open / Quick Look / drag-out) are kept this long after they
// were made: one may be open in Preview, so a sweep never takes a fresh one.
const OUT_KEEP_MS = 24 * 3600e3;
const UNDO_TOKENS_MAX = 500;

/**
 * What re-adding bytes that only exist in Recently Deleted does to the newest
 * deleted item: { itemId, old, upd } or null. It keeps the item's own name and
 * links, and takes what the person chose plus what the drop said (a drop on a
 * release / artist / event page). A new artist clears links to another
 * artist's release or event, as the write model requires.
 */
function _restorePlan(db, sha, vals, sources, choice = {}) {
  const items = db.prepare('SELECT * FROM file_items WHERE file_sha = ? AND version_of IS NULL ORDER BY COALESCE(deleted_at, created_at) DESC').all(sha);
  if (!items.length || items.some((i) => !i.deleted_at)) return null;
  const old = items[0];
  const has = (k) => Object.hasOwn(choice, k);
  const upd = {};
  for (const [k, f, col] of LINKS) {
    const v = has(k) ? choice[k] ?? null : sources[f] === 'drop' && vals[k] != null ? vals[k] : undefined;
    if (v !== undefined && v !== old[col]) upd[k] = v;
  }
  if (has('displayName') && choice.displayName && choice.displayName !== old.display_name) upd.displayName = choice.displayName;
  if (Object.hasOwn(upd, 'accountId')) {
    for (const [k, , col] of LINKS.slice(2)) {
      if (Object.hasOwn(upd, k) || old[col] == null) continue;
      const owner = db.prepare(`SELECT account_id FROM ${col === 'release_id' ? 'releases' : 'events'} WHERE id = ?`).get(old[col]);
      if (owner && owner.account_id != null && owner.account_id !== upd.accountId) upd[k] = null;
    }
  }
  return { itemId: old.id, old, upd };
}

function _willRestore(db, sha, vals, sources) {
  const p = _restorePlan(db, sha, vals, sources);
  if (!p) return null;
  const at = (k, col) => (Object.hasOwn(p.upd, k) ? p.upd[k] : p.old[col]);
  return { itemId: p.itemId, displayName: p.old.display_name, type: at('type', 'type'), accountId: at('accountId', 'account_id'),
    releaseId: at('releaseId', 'release_id'), eventId: at('eventId', 'event_id'), changed: Object.keys(p.upd) };
}

function createIntake(opts = {}) {
  if (!opts.userData) throw new Error('createIntake needs userData.');
  const filesRoot = path.join(opts.userData, 'files');
  const intakeRoot = path.join(opts.userData, 'files-intake');
  const tmpDir = path.join(intakeRoot, 'tmp');
  const stagedDir = path.join(intakeRoot, 'staged');
  const hooks = opts.hooks || {};
  const freeBytes = opts.freeBytes || _defaultFreeBytes;
  const statFlags = opts.statFlags || _defaultStatFlags;
  // Bytes a running stageAll / addAll still needs: other work leaves them free.
  let reserved = 0;
  let batches = 0;
  const spare = async (dir) => (await freeBytes(dir)) - reserved;
  // policy.contracts: 'ask' (the default, owner decision 2026-10-01: refused as
  // contract-suspected unless the person confirms with { contractOk: true },
  // the drop's "Add anyway"), 'refuse' (a hard refusal, contractOk ignored),
  // or anything else for no check.
  const policy = { contracts: 'ask', ...(opts.policy || {}) };
  // Reader Macs open files, never add or remove them (plan §4.2): policy.readOnly,
  // or opts.isWriter() answering false, refuses every write with code 'reader'.
  const isReader = () => policy.readOnly === true || (typeof opts.isWriter === 'function' && opts.isWriter() === false);
  const readerRefusal = () => refusal('reader', policy.writerName
    ? { reason: `Files are added on ${String(policy.writerName).slice(0, 80)}. This Mac can open them, not add or remove them.` } : {});
  const writes = (fn) => (...args) => (isReader() ? Promise.resolve(readerRefusal()) : fn(...args));
  // The same role guards the write model for this database, so a library
  // write that skips the engine is refused too (W.setWriteGuard). An engine
  // with no role hooks clears it (the last engine on a database owns it).
  const roleHooks = policy.readOnly === true || typeof opts.isWriter === 'function';
  let guardedDb = null;
  const guardDb = (db) => {
    if (db && db !== guardedDb) { W.setWriteGuard(db, roleHooks ? isReader : null); guardedDb = db; }
    return db;
  };
  if (opts.db) guardDb(opts.db);
  const outRoot = path.join(opts.userData, 'files-out');
  const thumbRoot = path.join(opts.userData, 'files-thumbs');
  const createThumbnail = opts.createThumbnail || _defaultThumbnail;
  const nowIso = () => {
    const n = typeof opts.now === 'function' ? opts.now() : opts.now;
    const d = n instanceof Date ? n : new Date(n == null ? Date.now() : n);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  };
  // The app's database is opened after the engine is made: the guard follows it.
  const dbOf = () => guardDb(opts.db || require('../v2/write-models/_local-tx').resolveDb({}));
  const ctx = () => ({ db: dbOf(), now: nowIso() });
  const env = () => ({ db: dbOf(), filesRoot, intakeRoot, now: nowIso });
  const hook = async (name, ...args) => { if (typeof hooks[name] === 'function') await hooks[name](...args); };

  // ---- the one queue -----------------------------------------------------------
  let chain = Promise.resolve();
  let pending = 0;
  let gate = null; // { promise, release } while paused
  const run = (fn) => {
    pending += 1;
    const g = gate; // work queued while paused waits for resume()
    const p = chain.then(async () => {
      if (g) await g.promise;
      return fn();
    });
    chain = p.catch(() => {}).finally(() => { pending -= 1; });
    return p;
  };
  const idle = () => chain.then(() => (pending || batches ? new Promise((r) => setTimeout(r, 5)).then(idle) : undefined));

  async function _dirs() {
    for (const d of [filesRoot, tmpDir, stagedDir]) await fs.promises.mkdir(d, { recursive: true });
    for (const d of [tmpDir, stagedDir]) {
      if ((await fs.promises.lstat(d)).isSymbolicLink()) throw new Error('Path escapes the app folder.');
    }
  }

  /**
   * Stream `src` (an open FileHandle) into a fresh .part, hashing as it goes.
   * Returns { tmp, sha, size, head } or a refusal.
   */
  async function _copyToPart(fh, startStat, { expectSha = null } = {}) {
    const tmp = path.join(tmpDir, `${crypto.randomUUID()}.part`);
    const out = await fs.promises.open(tmp, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    const headParts = [];
    let headLen = 0;
    let size = 0;
    let ok = false;
    try {
      return await _copyLoop();
    } catch (e) {
      if (e && (e.code === 'ENOSPC' || e.code === 'EDQUOT')) return refusal('no-space');
      throw e;
    } finally {
      await out.close().catch(() => {});
      if (!ok) await fs.promises.unlink(tmp).catch(() => {});
    }
    async function _copyLoop() {
      const buf = Buffer.alloc(CHUNK);
      // Read only the size seen at open (plus one byte to notice growth), so a
      // file still being written can't keep the copy going.
      for (;;) {
        const want = Math.min(CHUNK, startStat.size + 1 - size);
        if (want <= 0) break;
        const { bytesRead } = await fh.read(buf, 0, want, size);
        if (!bytesRead) break;
        const chunk = buf.subarray(0, bytesRead);
        size += bytesRead;
        if (size > W.MAX_BYTES) return refusal('too-big');
        hash.update(chunk);
        if (headLen < sniffer.HEAD_BYTES) { headParts.push(Buffer.from(chunk.subarray(0, sniffer.HEAD_BYTES - headLen))); headLen += Math.min(bytesRead, sniffer.HEAD_BYTES - headLen); }
        await out.write(chunk, 0, bytesRead);
        await hook('afterChunk', { tmp, size });
      }
      const end = await fh.stat();
      if (end.size !== startStat.size || end.mtimeMs !== startStat.mtimeMs || size !== startStat.size) return refusal('changed');
      const sha = hash.digest('hex');
      if (expectSha && sha !== expectSha) return refusal('changed');
      await out.sync();
      ok = true;
      return { tmp, sha, size, head: Buffer.concat(headParts) };
    }
  }

  // lstat + open with O_NOFOLLOW: refusals that need no copy.
  async function _openSource(absPath) {
    const name = path.basename(absPath);
    if (isJunkName(name)) return { refusal: { ok: false, code: 'junk', skipped: true, reason: 'Skipped (system file).' } };
    if (isICloudPlaceholder(name)) return { refusal: refusal('not-downloaded') };
    let st;
    try { st = await fs.promises.lstat(absPath); } catch (e) {
      return { refusal: refusal(e.code === 'ENOENT' ? 'not-found' : 'unreadable') };
    }
    if (st.isSymbolicLink()) return { refusal: refusal('symlink') };
    if (st.isDirectory()) return { refusal: refusal('folder') };
    if (!st.isFile()) return { refusal: refusal('unsupported') };
    if (st.size === 0) return { refusal: refusal('empty') };
    if (st.size > W.MAX_BYTES) return { refusal: refusal('too-big') };
    // A dataless file (iCloud / File Provider not downloaded) reports a size but no blocks.
    if (st.blocks === 0 && isDataless(st, await statFlags(absPath).catch(() => null))) return { refusal: refusal('not-downloaded') };
    let fh;
    try {
      // O_NONBLOCK: a file swapped for a FIFO after the lstat can't block the
      // queue in open(); it is refused below (not a regular file).
      fh = await fs.promises.open(absPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    } catch (e) {
      return { refusal: refusal(e.code === 'ELOOP' ? 'symlink' : e.code === 'ENOENT' ? 'not-found' : 'unreadable') };
    }
    const fst = await fh.stat();
    if (!fst.isFile() || fst.ino !== st.ino) { await fh.close(); return { refusal: refusal('changed') }; }
    return { fh, stat: fst, name };
  }

  function _contractRefusal(name, facts, sn, contractOk) {
    const mode = policy.contracts;
    if ((mode !== 'refuse' && mode !== 'ask') || (mode === 'ask' && contractOk)) return null;
    const k = isContract({ name, text: facts.text, family: sn.family, entities: _entityNames(dbOf()) });
    if (!k.contract) return null;
    return refusal(mode === 'ask' ? 'contract-suspected' : 'contract', { sniff: sn, by: k.by });
  }

  async function _facts(absPart, head, sn) {
    const fh = await fs.promises.open(absPart, 'r');
    try {
      const st = await fh.stat();
      const src = fileSource(fh, st.size);
      let text = '';
      try {
        // An owner-password PDF's strings are encrypted: no text to read.
        if (sn.kind === 'pdf' && !sn.restricted) text = await meta.pdfFirstText(src);
        else if (sn.kind === 'docx') text = await meta.docxText(src);
        else if (sn.family === 'text') text = meta.plainText(head);
      } catch (_) { text = ''; }
      let exif = null;
      if (['jpeg', 'tiff', 'heic'].includes(sn.kind)) {
        const tail = await src.readAt(Math.max(0, st.size - sniffer.TAIL_BYTES), sniffer.TAIL_BYTES);
        exif = meta.exifDate(head) || meta.exifDate(tail);
      }
      // Pages only when every page object is visible; an email's text is its body, not its MIME.
      let pages = null;
      let eml = null;
      if (sn.kind === 'pdf' && st.size <= W.MAX_BYTES) { try { pages = meta.pdfPageCount(await fs.promises.readFile(absPart)); } catch (_) { pages = null; } }
      if (sn.kind === 'eml' && st.size <= W.MAX_BYTES) {
        try {
          eml = meta.emlParts(await fs.promises.readFile(absPart));
          text = [eml.subject, eml.text].filter(Boolean).join('\n');
        } catch (_) { eml = null; }
      }
      return { text, exif, image: sn.family === 'image' ? sniffer.imageSize(head) : null, pages, eml };
    } finally { await fh.close(); }
  }

  // What add() stores per blob (073 file_facts / file_text), kept with the queue row.
  function _storedFacts(facts) {
    const img = facts.image || {};
    return { width: img.width || null, height: img.height || null, pages: facts.pages || null,
      text: typeof facts.text === 'string' ? facts.text.slice(0, TEXT_CAP) : '' };
  }

  async function _stage(absPath, { dropTarget = null, contractOk = false, emlDepth = 0, asName = null } = {}) {
    await _dirs();
    const o = await _openSource(absPath);
    if (o.refusal) return o.refusal;
    // An email attachment is read from a temp file with a short safe name; it is known by the name the email gave it.
    if (asName) o.name = asName;
    let part = null;
    try {
      await hook('afterOpen', { path: absPath });
      if ((await spare(intakeRoot)) < o.stat.size + SPACE_MARGIN) return refusal('no-space');
      const c = await _copyToPart(o.fh, o.stat);
      if (!c.tmp) return c;
      part = c.tmp;
      // A PDF's encryption is decided from the copy (pdf-encrypt.js): only a
      // file the empty password can't open is refused as password-protected.
      const sn = await sniffer.sniffFile(part, { name: o.name });
      const bad = _refuseKind(sn);
      if (bad) return refusal(bad, { sniff: sn });
      const facts = await _facts(part, c.head, sn);
      const legal = _contractRefusal(o.name, facts, sn, contractOk);
      if (legal) return legal;

      const c0 = ctx();
      const db = c0.db;
      // Same bytes already waiting: the second drop is the first one (§11.5).
      const queued = db.prepare(`SELECT id, original_name, drop_target_json FROM intake_queue
                                  WHERE sha256 = ? AND status IN ('pending', 'not_added') AND expires_at > ? ORDER BY created_at LIMIT 1`).get(c.sha, c0.now);
      const alreadyInLibrary = db.prepare(`SELECT id, display_name, account_id, deleted_at FROM file_items
                                           WHERE file_sha = ? AND version_of IS NULL ORDER BY created_at`).all(c.sha)
        .map((r) => ({ id: r.id, displayName: r.display_name, accountId: r.account_id, deleted: !!r.deleted_at }));
      if (queued) {
        // The row that waits is what Add will add: its name and its guess (a
        // rename during intake must not show the new name's guess). A second
        // drop on a page (an artist, a release) that differs from the first
        // drop's is the newer intent: the row adopts it and is re-guessed.
        const { target } = _rowMeta(queued);
        const newer = dropTarget && typeof dropTarget === 'object' && Object.keys(dropTarget).length
          && JSON.stringify(dropTarget) !== JSON.stringify(target) ? dropTarget : null;
        const qg = G.guess({ name: queued.original_name, sniff: sn, image: facts.image, text: facts.text, exifDate: facts.exif, dropTarget: newer || target }, c0);
        if (newer) {
          W.updateIntakeGuess({ id: queued.id, guessedType: qg.type.value, guessedAccountId: qg.account.value, guessedReleaseId: qg.release.value,
            guessedEventId: qg.event.value, guessConfidence: qg.confidence,
            dropTarget: { ...newer, [GUESS_KEY]: { signature: qg.signature, sources: _guessSources(qg), confidences: _guessConfidences(qg) } } }, c0);
        }
        return { ok: true, queueId: queued.id, duplicateOf: queued.id, retargeted: !!newer, originalName: queued.original_name, sha256: c.sha, sniff: sn, guess: qg,
          alreadyInLibrary, existing: _existingLinks(db, c.sha), willRestore: _willRestore(db, c.sha, _guessVals(qg), _guessSources(qg)) };
      }
      const g = G.guess({ name: o.name, sniff: sn, image: facts.image, text: facts.text, exifDate: facts.exif, dropTarget }, c0);

      const id = crypto.randomUUID();
      const stagedRel = `staged/${id}`;
      await fs.promises.rename(part, await L.insideReal(intakeRoot, stagedRel));
      part = null;
      await _fsyncDir(stagedDir);
      const r = W.stageIntake({
        stagedPath: stagedRel, originalName: o.name, sizeBytes: c.size, sha256: c.sha, mime: sn.mime,
        guessedType: g.type.value, guessedAccountId: g.account.value, guessedReleaseId: g.release.value,
        guessedEventId: g.event.value, guessConfidence: g.confidence,
        dropTarget: { ...(dropTarget || {}), [GUESS_KEY]: { signature: g.signature, sources: _guessSources(g), confidences: _guessConfidences(g), facts: _storedFacts(facts) } },
      }, c0);
      const out = { ok: true, queueId: r.id, expiresAt: r.expiresAt, sha256: c.sha, sniff: sn, guess: g, alreadyInLibrary,
        existing: _existingLinks(db, c.sha), facts: { ..._storedFacts(facts), text: undefined },
        willRestore: _willRestore(db, c.sha, _guessVals(g), _guessSources(g)) };
      // An email: its attachments become their own rows (plan §11.1), each
      // refused by the same rules as a dropped file.
      if (facts.eml) {
        out.email = { from: facts.eml.from, fromAddress: facts.eml.fromAddress, subject: facts.eml.subject, date: facts.eml.date,
          skipped: facts.eml.skipped, inline: facts.eml.inline || 0 };
        // An email inside an email is a file here: its own attachments are not opened.
        if (emlDepth < MAX_EML_NESTING) out.children = await _stageChildren(facts.eml.attachments, r.id, dropTarget, contractOk, emlDepth + 1);
        else { out.children = []; out.email.notOpened = facts.eml.attachments.length; }
      }
      return out;
    } finally {
      await o.fh.close().catch(() => {});
      if (part) await fs.promises.unlink(part).catch(() => {});
    }
  }

  // Each attachment is written to its own folder under tmp as attachment.<ext>
  // (a long non-Latin name can pass APFS's 255 bytes) and staged from there
  // like a dropped file, under the name the email gave it; the folder goes
  // once it has been read. drop_target_json.parent = the email's row.
  async function _stageChildren(attachments, parentId, dropTarget, contractOk, emlDepth) {
    const children = [];
    for (const a of attachments || []) {
      const dir = path.join(tmpDir, `eml-${crypto.randomUUID()}`);
      const name = a.name && !/^[.~ ]/.test(a.name) ? a.name : `attachment-${children.length + 1}`;
      const ext = /\.([0-9A-Za-z]{1,10})$/.exec(name);
      try {
        await fs.promises.mkdir(dir);
        const abs = path.join(dir, ext ? `attachment.${ext[1]}` : 'attachment');
        await fs.promises.writeFile(abs, a.bytes, { flag: 'wx' });
        const r = await _stage(abs, { dropTarget: { ...(dropTarget || {}), parent: parentId }, contractOk, emlDepth, asName: name });
        children.push(r.ok ? { name, ...r } : { name, ok: false, code: r.code, reason: r.reason, by: r.by });
      } catch (e) {
        children.push({ name, ok: false, code: 'unreadable', reason: REASONS.unreadable });
      } finally {
        await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
    return children;
  }

  // Live items holding these bytes, with what they are on ("currently on X").
  // Titles come with the ids, so the sheet can say "currently on Liberty Hall · Oct 17" without a second read.
  function _existingLinks(db, sha) {
    const ev = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events'").get();
    return db.prepare(`SELECT i.id, i.display_name, i.account_id, i.release_id, i.event_id, a.name AS account_name, r.title AS release_title,
                              ${ev ? 'e.title AS event_title, e.start_day AS event_day' : 'NULL AS event_title, NULL AS event_day'}
                         FROM file_items i LEFT JOIN accounts a ON a.id = i.account_id LEFT JOIN releases r ON r.id = i.release_id
                         ${ev ? 'LEFT JOIN events e ON e.id = i.event_id' : ''}
                        WHERE i.file_sha = ? AND i.version_of IS NULL AND i.deleted_at IS NULL ORDER BY i.created_at`).all(sha)
      .map((r) => ({ id: r.id, displayName: r.display_name, accountId: r.account_id, releaseId: r.release_id, eventId: r.event_id,
        accountName: r.account_name ?? null, releaseTitle: r.release_title ?? null, eventTitle: r.event_title ?? null, eventDay: r.event_day ?? null }));
  }

  /** Make sure the blob for `sha` is in the library, copying from `absSource` when it isn't. */
  async function _placeBlob(sha, size, absSource) {
    const rel = blobRel(sha);
    const final = await L.insideReal(filesRoot, rel);
    // Already there: reuse it only when its bytes still match the fingerprint
    // (a blob edited by hand is replaced, in one rename, by the right bytes).
    try {
      const st = await fs.promises.lstat(final);
      if (st.isFile() && st.size === size && await _hashFile(final) === sha) return { rel, copied: false };
    } catch (_) { /* not there yet */ }
    if ((await spare(filesRoot)) < size + SPACE_MARGIN) return refusal('no-space');
    const o = await _openSource(absSource);
    if (o.refusal) return o.refusal.code === 'not-found' ? refusal('gone') : o.refusal;
    let c;
    try { c = await _copyToPart(o.fh, o.stat, { expectSha: sha }); } finally { await o.fh.close().catch(() => {}); }
    if (!c.tmp) return c;
    try {
      await hook('beforePlace', { tmp: c.tmp, final });
      await fs.promises.mkdir(path.dirname(final), { recursive: true });
      await fs.promises.rename(c.tmp, await L.insideReal(filesRoot, rel));
      await _fsyncDir(path.dirname(final));
    } catch (e) {
      await fs.promises.unlink(c.tmp).catch(() => {});
      throw e;
    }
    return { rel, copied: true };
  }

  function _waitingRow(db, id) {
    return db.prepare("SELECT * FROM intake_queue WHERE id = ? AND status IN ('pending', 'not_added') AND expires_at > ?").get(id, nowIso()) || null;
  }

  /** Rows past their 7 days: discarded, staged copies deleted. Runs on the queue. */
  async function _expire() {
    const expired = W.expireIntake({}, ctx()).expired;
    for (const r of expired) {
      try { await fs.promises.unlink(await L.insideReal(intakeRoot, r.stagedPath)); } catch (_) { /* already gone */ }
    }
    return expired.length;
  }

  async function _add(queueId, choice = {}) {
    await _dirs();
    const c0 = ctx();
    const db = c0.db;
    const row = _waitingRow(db, queueId);
    if (!row || !row.sha256) return refusal('gone');
    const stagedAbs = await L.insideReal(intakeRoot, row.staged_path);
    const has = (k) => Object.hasOwn(choice, k);
    const guessed = { type: row.guessed_type, accountId: row.guessed_account_id, releaseId: row.guessed_release_id, eventId: row.guessed_event_id };
    const chosen = Object.fromEntries(LINKS.map(([k]) => [k, has(k) ? choice[k] : guessed[k]]));
    const { target, meta } = _rowMeta(row);
    // Same bytes live in the library: ask first (§11.1 "add another link to
    // it?"). Asked again inside each write: a restore by hand while the bytes
    // copy must not end in a second live item.
    const liveOf = () => db.prepare('SELECT id, display_name FROM file_items WHERE file_sha = ? AND version_of IS NULL AND deleted_at IS NULL ORDER BY created_at').all(row.sha256);
    const ALREADY = Symbol('already in library');
    const already = () => refusal('already-in-library', { existing: _existingLinks(db, row.sha256) });
    const live0 = liveOf();
    if (live0.length && !choice.addAnother) return already(live0);
    const guessedChanged = LINKS.some(([k]) => has(k));
    // A drop on a Journal day (dropTarget { kind: 'journal', id: 'YYYY-MM-DD' }) or a chosen day.
    const dayOk = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
    const journalDay = dayOk(choice.journalDay) ? choice.journalDay : (target.kind === 'journal' && dayOk(target.id) ? target.id : null);
    const sameAsGuess = chosen.type === row.guessed_type && chosen.accountId === row.guessed_account_id;

    // The whole database write, run twice: first as a dry run that rolls
    // back (an unknown artist or a crossing link is refused before a byte is
    // copied), then for real once the blob is in place.
    // One decision, made inside the transaction: 'already' (throws ALREADY),
    // 'restore' or 'add'. The dry run and the real write each report theirs.
    let lastLive = [];
    const write = (storedPath) => {
      let itemId;
      let restored = false;
      let fileCreated = false;
      let changed;
      const live = liveOf();
      if (live.length && !choice.addAnother) { lastLive = live; throw ALREADY; }
      const plan = live.length ? null : _restorePlan(db, row.sha256, guessed, meta.sources || {}, choice);
      let prev = null;
      if (plan) {
        // Delete, then the same bytes again within 30 days: bring the item back.
        itemId = plan.itemId;
        prev = W.itemSnapshot({ id: itemId }, c0);
        W.restore({ ids: [itemId] }, c0);
        if (Object.keys(plan.upd).length) W.updateItem({ id: itemId, ...plan.upd }, c0);
        restored = true;
        changed = Object.keys(plan.upd);
      } else {
        const r = W.addItem({
          sha256: row.sha256, sizeBytes: row.size_bytes, mime: row.mime || 'application/octet-stream',
          originalName: row.original_name, storedPath, displayName: choice.displayName || row.original_name,
          type: chosen.type, accountId: chosen.accountId, releaseId: chosen.releaseId, eventId: chosen.eventId,
          addedBy: choice.addedBy || null, guessConfidence: sameAsGuess ? row.guess_confidence : null,
          ownerScope: choice.ownerScope === 'org' && chosen.accountId == null ? 'org' : undefined,
          journalDay: journalDay || undefined,
          facts: meta.facts || null,
        }, c0);
        itemId = r.itemId;
        fileCreated = r.fileCreated;
      }
      if (plan && meta.facts) W.recordFileFacts({ sha256: row.sha256, ...meta.facts }, c0);
      W.resolveIntake({ id: row.id, status: 'added', itemId }, c0);
      const maxCorr = () => db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM guess_corrections').get().n;
      const corrBefore = maxCorr();
      let learnedSig = null;
      if (guessedChanged) {
        // Learn under the signature the person saw at stage time (rows staged
        // before it was stored fall back to recomputing it).
        const kind = KIND_BY_MIME.get(row.mime) || 'unknown';
        const signature = meta.signature
          || G.guess({ name: row.original_name, sniff: { kind, family: (sniffer.KINDS[kind] || [])[1] }, dropTarget: target }, c0).signature;
        learnedSig = signature;
        G.learn({
          signature,
          guessed: { type: { value: row.guessed_type }, account: { value: row.guessed_account_id },
            release: { value: row.guessed_release_id }, event: { value: row.guessed_event_id } },
          chosen: Object.fromEntries(LINKS.filter(([k]) => has(k)).map(([k]) => [k, choice[k] ?? null])),
        }, c0);
      }
      const out = { ok: true, kind: restored ? 'restore' : 'add', itemId, restored, fileCreated, storedPath };
      if (restored) out.changed = changed;
      // Undo (plan §11.5): this item exactly as this Add left it.
      const corrAfter = maxCorr();
      out.undo = { kind: out.kind, itemId, updatedAt: db.prepare('SELECT updated_at FROM file_items WHERE id = ?').get(itemId).updated_at,
        ...(prev ? { prev } : {}),
        // What this Add taught the guesser, taken back by Undo.
        ...(learnedSig && corrAfter > corrBefore ? { learned: { signature: learnedSig, afterId: corrBefore, toId: corrAfter } } : {}) };
      return out;
    };
    const DRY = Symbol('dry run');
    const asRefusal = (e) => {
      if (e === ALREADY) return already(lastLive);
      // fail() errors from the write model are plain Errors with a message
      // safe to show; anything else (a SQLite or code error) is a real error.
      // Only a link the person can re-pick is 'bad-link' (the sheet reopens
      // the artist picker); a name or other field error is 'invalid'.
      if (e && e.constructor === Error) return refusal(LINK_ERROR.test(e.message) ? 'bad-link' : 'invalid', { reason: e.message });
      throw e;
    };
    let dryKind = null;
    try { tx(db, () => { dryKind = write(blobRel(row.sha256)).kind; throw DRY; }); } catch (e) { if (e !== DRY) return asRefusal(e); }

    const placed = await _placeBlob(row.sha256, row.size_bytes, stagedAbs);
    if (placed.ok === false) return placed;
    await hook('beforeRow', { queueId });
    let out;
    // Something changed between the dry run and now (another window removed
    // the artist): the blob just placed is an orphan the sweep takes in 24 h.
    // ALREADY here (restored by hand mid-copy) leaves no orphan: the blob is the live item's.
    try { out = tx(db, () => write(placed.rel)); } catch (e) { return asRefusal(e); }
    // Something changed between the two (a restore or a delete elsewhere): say so.
    if (out.kind !== dryKind) out.branchChanged = true;
    // The renderer gets an opaque token; what Undo will do stays here.
    if (out.undo) out.undo = _mintUndo(out.undo);
    // After the commit: the staged copy is no longer needed.
    await fs.promises.unlink(stagedAbs).catch(() => {});
    return out;
  }

  async function _discard(queueId) {
    const c0 = ctx();
    const row = _waitingRow(c0.db, queueId);
    if (!row) return refusal('gone');
    W.resolveIntake({ id: row.id, status: 'discarded' }, c0);
    await fs.promises.unlink(await L.insideReal(intakeRoot, row.staged_path)).catch(() => {});
    return { ok: true };
  }

  async function _start() {
    await _dirs();
    const e = env();
    const cleanedTemp = await L.cleanTemp(e);
    // Named copies past their day (one made just before a quit may still be open).
    const out = await _sweepOut();
    // A reader writes nothing to the library: no intake rows to settle.
    if (isReader()) return { cleanedTemp, notAdded: 0, expired: 0, removedStaged: 0, removedCopies: out.removedCopies, waiting: [] };
    const c0 = ctx();
    const notAdded = W.markPendingNotAdded({}, c0).changed;
    const expired = await _expire();
    // A staged file no row waits for: a quit between its rename and its row.
    const waitingPaths = new Set(c0.db.prepare("SELECT staged_path FROM intake_queue WHERE status IN ('pending', 'not_added')").all().map((r) => r.staged_path));
    let removedStaged = 0;
    for (const f of await fs.promises.readdir(stagedDir, { withFileTypes: true })) {
      if (!f.isFile() || waitingPaths.has(`staged/${f.name}`)) continue; // a stray folder is not ours to remove
      if (await fs.promises.unlink(path.join(stagedDir, f.name)).then(() => true, () => false)) removedStaged += 1;
    }
    return { cleanedTemp, notAdded, expired, removedStaged, removedCopies: out.removedCopies, waiting: _waiting() };
  }

  // A waiting row as the sheet shows it, with what Add will restore right now
  // (computed per call, so a delete or restore since stage time shows).
  function _waitingView(db, r) {
    const vals = { type: r.guessed_type, accountId: r.guessed_account_id, releaseId: r.guessed_release_id, eventId: r.guessed_event_id };
    return { queueId: r.id, originalName: r.original_name, sizeBytes: r.size_bytes, sha256: r.sha256, mime: r.mime,
      guessedType: r.guessed_type, guessedAccountId: r.guessed_account_id, guessedReleaseId: r.guessed_release_id,
      guessedEventId: r.guessed_event_id, guessConfidence: r.guess_confidence, status: r.status,
      createdAt: r.created_at, expiresAt: r.expires_at,
      willRestore: r.sha256 ? _willRestore(db, r.sha256, vals, _rowMeta(r).meta.sources || {}) : null };
  }

  function _waiting() {
    const db = dbOf();
    return db.prepare(`SELECT * FROM intake_queue WHERE status IN ('pending', 'not_added') AND expires_at > ?
                        ORDER BY created_at, id`).all(nowIso()).map((r) => _waitingView(db, r));
  }

  function _preview(queueId) {
    const db = dbOf();
    const row = _waitingRow(db, queueId);
    return row ? { ok: true, ...(_waitingView(db, row)) } : refusal('gone');
  }

  async function _replace(itemId, absPath, { addedBy = null, contractOk = false } = {}) {
    await _dirs();
    // Checked before any copy, so a refused replace leaves no orphan behind.
    const it = dbOf().prepare('SELECT deleted_at, version_of FROM file_items WHERE id = ?').get(String(itemId || ''));
    if (!it || it.version_of) return { ok: false, code: 'gone', reason: 'That file isn’t in the library any more.' };
    if (it.deleted_at) return { ok: false, code: 'deleted', reason: 'Restore the file from Recently Deleted before replacing it.' };
    const o = await _openSource(absPath);
    if (o.refusal) return o.refusal;
    let part = null;
    try {
      if ((await spare(filesRoot)) < o.stat.size + SPACE_MARGIN) return refusal('no-space');
      const c = await _copyToPart(o.fh, o.stat);
      if (!c.tmp) return c;
      part = c.tmp;
      const sn = await sniffer.sniffFile(part, { name: o.name });
      const bad = _refuseKind(sn);
      if (bad) return refusal(bad, { sniff: sn });
      const facts = await _facts(part, c.head, sn);
      const legal = _contractRefusal(o.name, facts, sn, contractOk);
      if (legal) return legal;
      const rel = blobRel(c.sha);
      const final = await L.insideReal(filesRoot, rel);
      let present = false;
      try { present = (await fs.promises.lstat(final)).isFile() && (await _hashFile(final)) === c.sha; } catch (_) { /* not there yet */ }
      if (!present) {
        await fs.promises.mkdir(path.dirname(final), { recursive: true });
        await fs.promises.rename(part, await L.insideReal(filesRoot, rel));
        part = null;
        await _fsyncDir(path.dirname(final));
      }
      return W.addVersion({ itemId, sha256: c.sha, sizeBytes: c.size, mime: sn.mime, originalName: o.name, storedPath: rel, addedBy }, ctx());
    } finally {
      await o.fh.close().catch(() => {});
      if (part) await fs.promises.unlink(part).catch(() => {});
    }
  }

  /**
   * A drop of several paths, folders opened (no symlink followed, hidden and
   * junk files skipped, at most 2000 files). Folders are opened here and not
   * in stage() so a drop on one item can't silently pull in a whole tree.
   */
  async function expandDrop(paths = []) {
    const files = [];
    const refused = [];
    let skipped = 0;
    let tooDeep = 0;
    let truncated = false;
    const walk = async (p, depth) => {
      if (truncated) return;
      const name = path.basename(p);
      let st;
      try { st = await fs.promises.lstat(p); } catch (_) { refused.push({ path: p, ...refusal('not-found') }); return; }
      if (st.isSymbolicLink()) { refused.push({ path: p, ...refusal('symlink') }); return; }
      if (st.isDirectory()) {
        if (depth > 0 && name.startsWith('.')) { skipped += 1; return; }
        if (depth >= MAX_DEPTH) { tooDeep += 1; return; } // reported, never silently dropped
        let names = [];
        try { names = (await fs.promises.readdir(p)).sort(); } catch (_) { refused.push({ path: p, ...refusal('unreadable') }); return; }
        for (const n of names) await walk(path.join(p, n), depth + 1);
        return;
      }
      if (isJunkName(name) || (depth > 0 && name.startsWith('.') && !isICloudPlaceholder(name))) { skipped += 1; return; }
      if (files.length >= MAX_EXPAND) { truncated = true; return; } // only when a file is actually left out
      files.push(p);
    };
    for (const p of Array.isArray(paths) ? paths : [paths]) await walk(p, 0);
    return { files, refused, skipped, tooDeep, truncated };
  }

  /** One free-space check for a whole batch, before anything is copied (§11.5 "disk fills halfway"). */
  async function _batchSpace(needBytes, dir) {
    const free = await spare(dir);
    if (free >= needBytes + SPACE_MARGIN) return null;
    const avail = Math.max(0, free - SPACE_MARGIN);
    return {
      ok: false, code: 'no-space', needBytes, freeBytes: avail,
      reason: `These files need ${MB(needBytes)} and this Mac has ${MB(avail)} to spare. See Settings › Storage.`,
    };
  }

  /**
   * One queue job per item, enqueued only when the one before has finished,
   * so a pause() (Backup, Export) waits for one file, not the whole drop.
   * `shares` are the bytes reserved for each item; each job hands its share
   * back as it starts (its own copy then sees the space as free).
   */
  async function _perItem(list, shares, job, onEach) {
    const results = [];
    batches += 1;
    try {
      for (let i = 0; i < list.length; i += 1) {
        let r;
        try {
          r = await run(() => { reserved -= shares[i]; shares[i] = 0; return job(list[i]); });
        } catch (e) {
          r = { ok: false, code: 'error', reason: e.message };
        }
        results.push(r);
        if (typeof onEach === 'function') { try { onEach(r, i, list.length); } catch (_) { /* progress only */ } }
      }
    } finally {
      reserved -= shares.reduce((a, b) => a + b, 0); // anything not handed back
      batches -= 1;
    }
    return results;
  }

  async function _stageAll(paths, o = {}) {
    const list = Array.isArray(paths) ? paths : [paths];
    const shares = [];
    for (const p of list) {
      let n = 0;
      try { const st = await fs.promises.lstat(p); if (st.isFile() && st.size <= W.MAX_BYTES) n = st.size; } catch (_) { /* refused per file below */ }
      shares.push(n);
    }
    const need = shares.reduce((a, b) => a + b, 0);
    const short = await run(async () => { await _dirs(); const s0 = await _batchSpace(need, intakeRoot); if (!s0) reserved += need; return s0; });
    if (short) return short;
    const { onEach, ...stageOpts } = o;
    const results = await _perItem(list, shares, (p) => _stage(p, stageOpts), onEach);
    const staged = [];
    const refused = [];
    results.forEach((r, i) => {
      if (r.ok) staged.push({ path: list[i], ...r }); else refused.push({ path: list[i], code: r.code, reason: r.reason, skipped: r.skipped });
    });
    return { ok: true, staged, refused };
  }

  async function _addAll({ ids = null, choices = {}, onEach = null } = {}) {
    const rows = _waiting();
    const list = ids || rows.map((r) => r.queueId);
    // Bytes the library doesn't have yet, counted once per fingerprint.
    const have = dbOf().prepare('SELECT 1 FROM files WHERE sha256 = ?');
    const seen = new Set();
    const byId = new Map(rows.map((r) => [r.queueId, r]));
    const shares = list.map((id) => {
      const r = byId.get(id);
      if (!r || !r.sha256 || seen.has(r.sha256) || have.get(r.sha256)) return 0;
      seen.add(r.sha256);
      return r.sizeBytes || 0;
    });
    const need = shares.reduce((a, b) => a + b, 0);
    const short = await run(async () => { const s0 = await _batchSpace(need, filesRoot); if (!s0) reserved += need; return s0; });
    if (short) return { ...short, added: [], failed: [] };
    const results = await _perItem(list, shares, (id) => _add(id, choices[id] || {}), onEach);
    const added = [];
    const failed = [];
    results.forEach((r, i) => {
      if (r.ok) added.push({ queueId: list[i], ...r }); else failed.push({ queueId: list[i], code: r.code, reason: r.reason });
    });
    return { ok: failed.length === 0, added, failed };
  }

  // ---- named copies, thumbnails, storage (BG2 / BG5 / BG8) --------------------
  function _liveBlob(itemId) {
    const r = dbOf().prepare(`SELECT i.id, i.display_name, f.sha256, f.mime, f.stored_path FROM file_items i JOIN files f ON f.sha256 = i.file_sha
                               WHERE i.id = ? AND f.purge_pending_at IS NULL`).get(String(itemId || ''));
    return r || null;
  }

  /**
   * A copy of the item's bytes under its own name and a real extension, for
   * Open, Show in Finder, drag-out and Quick Look (macOS picks the app and the
   * preview from the extension; the library's blobs have none). Cloned
   * (APFS copy-on-write) when the volume allows, else copied, never a hard
   * link (an app saving in place would write through it into the library's
   * bytes). userData/files-out/<itemId>/<name>: the file is read-only and its
   * folder is too, so a save lands somewhere the person chooses, never beside
   * it. A copy that is already there with the blob's size and time is reused
   * (the same inode, so a window that has it open keeps it); a renamed item
   * gets its new name beside the old copy, which the sweep takes after a day.
   */
  // When each named copy was last handed out (Open, drag-out, Quick Look): the
  // sweep ages a copy from then, not from when it was made, so a copy re-served
  // today is never taken while a drag or a Preview launch still needs it.
  const servedAt = new Map();
  async function _exportCopy(itemId) {
    const it = _liveBlob(itemId);
    if (!it || !/^[0-9A-Za-z-]{1,80}$/.test(it.id)) return { ok: false, code: 'gone', reason: 'That file isn’t in the library any more.' };
    let src;
    let srcStat;
    try { src = await L.insideReal(filesRoot, it.stored_path); srcStat = await fs.promises.lstat(src); if (!srcStat.isFile()) throw new Error('missing'); } catch (_) {
      return { ok: false, code: 'missing', reason: 'That file is missing from the library.' };
    }
    const name = exportName(it.display_name, it.mime);
    const dir = path.join(outRoot, it.id);
    const abs = path.join(dir, name);
    await fs.promises.mkdir(outRoot, { recursive: true });
    if ((await fs.promises.lstat(outRoot)).isSymbolicLink()) throw new Error('Path escapes the app folder.');
    try {
      const st = await fs.promises.lstat(abs);
      if (st.isFile() && st.size === srcStat.size && Math.trunc(st.mtimeMs / 1000) === Math.trunc(srcStat.mtimeMs / 1000)) {
        servedAt.set(abs, Date.now());
        return { ok: true, absPath: abs, name, reused: true };
      }
    } catch (_) { /* make it */ }
    let dst;
    try { dst = await fs.promises.lstat(dir); } catch (_) { dst = null; }
    if (dst && !dst.isDirectory()) throw new Error('Path escapes the app folder.');
    if (!dst) await fs.promises.mkdir(dir);
    await fs.promises.chmod(dir, 0o755);
    try {
      // A stale copy under this name (other bytes after a replace): taken out of
      // the folder only, so a window that has it open keeps reading it.
      await fs.promises.chmod(abs, 0o644).then(() => fs.promises.unlink(abs), () => {});
      const part = path.join(dir, `.${crypto.randomUUID()}.part`);
      await fs.promises.copyFile(src, part, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      await fs.promises.utimes(part, srcStat.atime, srcStat.mtime);
      await fs.promises.chmod(part, 0o444);
      await fs.promises.rename(part, abs);
    } finally {
      await fs.promises.chmod(dir, 0o555).catch(() => {});
    }
    servedAt.set(abs, Date.now());
    return { ok: true, absPath: abs, name, reused: false };
  }

  /**
   * Named copies older than a day (by when this engine made them), and the
   * per-item folders they leave empty. Only what the engine made: a read-only
   * single-link file in a files-out/<itemId>/ folder. Anything else found there
   * is never removed. File times are on the real clock, like the orphan sweep.
   */
  async function _sweepOut({ outOlderThanMs = OUT_KEEP_MS } = {}) {
    let removedCopies = 0;
    let dirs = [];
    try { if ((await fs.promises.lstat(outRoot)).isSymbolicLink()) return { removedCopies }; dirs = await fs.promises.readdir(outRoot, { withFileTypes: true }); } catch (_) { return { removedCopies }; }
    const nowMs = Date.now();
    for (const d of dirs) {
      if (!d.isDirectory() || !/^[0-9A-Za-z-]{1,80}$/.test(d.name)) continue;
      const dir = path.join(outRoot, d.name);
      let names = [];
      try { names = await fs.promises.readdir(dir); } catch (_) { continue; }
      const doomed = [];
      for (const n of names) {
        let st;
        try { st = await fs.promises.lstat(path.join(dir, n)); } catch (_) { continue; }
        const made = Math.max(st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs, servedAt.get(path.join(dir, n)) || 0);
        const ours = st.isFile() && st.nlink === 1 && (st.mode & 0o777) === 0o444;
        const stalePart = st.isFile() && /^\.[0-9a-f-]{36}\.part$/.test(n);
        if ((ours || stalePart) && nowMs - made >= outOlderThanMs) doomed.push(n);
      }
      if (!doomed.length) continue;
      await fs.promises.chmod(dir, 0o755).catch(() => {});
      for (const n of doomed) {
        if (await fs.promises.unlink(path.join(dir, n)).then(() => true, () => false)) { removedCopies += 1; servedAt.delete(path.join(dir, n)); }
      }
      // Empty now: the folder goes; otherwise it stays read-only.
      if (!(await fs.promises.readdir(dir).catch(() => ['?'])).length) await fs.promises.rmdir(dir).catch(() => {});
      else await fs.promises.chmod(dir, 0o555).catch(() => {});
    }
    return { removedCopies };
  }

  /**
   * A JPEG thumbnail (cover tiles, HEIC included, the first page of a PDF),
   * cached per blob in userData/files-thumbs/<sha>.jpg. Built from a private
   * clone with the right extension in files-thumbs (Quick Look needs the
   * extension), never from the person's named copy, which may be open.
   * { ok, absPath } | { ok: false, code }.
   */
  async function _thumbnail(itemId) {
    const it = _liveBlob(itemId);
    if (!it) return { ok: false, code: 'gone', reason: 'That file isn’t in the library any more.' };
    await fs.promises.mkdir(thumbRoot, { recursive: true });
    if ((await fs.promises.lstat(thumbRoot)).isSymbolicLink()) throw new Error('Path escapes the app folder.');
    const abs = L.inside(thumbRoot, `${it.sha256}.jpg`);
    try { if ((await fs.promises.lstat(abs)).isFile()) return { ok: true, absPath: abs, cached: true }; } catch (_) { /* build it */ }
    let src;
    try { src = await L.insideReal(filesRoot, it.stored_path); if (!(await fs.promises.lstat(src)).isFile()) throw new Error('missing'); } catch (_) {
      return { ok: false, code: 'missing', reason: 'That file is missing from the library.' };
    }
    const work = path.join(thumbRoot, `.src-${crypto.randomUUID()}`);
    let jpeg = null;
    try {
      await fs.promises.mkdir(work);
      const tmpSrc = path.join(work, exportName('thumbnail', it.mime));
      await fs.promises.copyFile(src, tmpSrc, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      try { jpeg = await createThumbnail(tmpSrc, THUMB_PX); } catch (_) { jpeg = null; }
    } finally {
      await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
    }
    if (!jpeg || !jpeg.length) return { ok: false, code: 'no-thumbnail', reason: 'No preview for this file.' };
    const part = `${abs}.${process.pid}.part`;
    await fs.promises.writeFile(part, jpeg);
    await fs.promises.rename(part, abs);
    return { ok: true, absPath: abs, cached: false };
  }

  async function _dirBytes(dir) {
    let n = 0;
    let files = 0;
    let list = [];
    try { list = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { return { bytes: 0, files: 0 }; }
    for (const f of list) {
      if (!f.isFile()) continue;
      try { n += (await fs.promises.lstat(path.join(dir, f.name))).size; files += 1; } catch (_) { /* gone */ }
    }
    return { bytes: n, files };
  }

  /** Thumbnails whose blob is gone, and named copies past their day: the sweep removes them. */
  async function _sweepExtras(o = {}) {
    const known = dbOf().prepare('SELECT 1 FROM files WHERE sha256 = ? AND purge_pending_at IS NULL');
    let removedThumbs = 0;
    let list = [];
    try { list = await fs.promises.readdir(thumbRoot, { withFileTypes: true }); } catch (_) { list = []; }
    for (const f of list) {
      const m = /^([0-9a-f]{64})\.jpg$/.exec(f.name);
      if (!f.isFile() || !m || known.get(m[1])) continue;
      if (await fs.promises.unlink(path.join(thumbRoot, f.name)).then(() => true, () => false)) removedThumbs += 1;
    }
    return { removedThumbs, ...(await _sweepOut(o)) };
  }

  // ---- library writes the engine owns (BG9 / BG11 / BG12 / BG15) ---------------
  /** Unlink blobs a write model marked, two-phase, exactly as the idle purge does. */
  async function _unlinkMarked(blobs) {
    let unlinked = 0;
    for (const b of blobs || []) {
      const c = W.confirmUnlinked({ sha256: b.sha256 }, ctx());
      if (!c.unlink) continue;
      try { await fs.promises.unlink(await L.insideReal(filesRoot, c.storedPath)); unlinked += 1; } catch (_) { /* already gone */ }
    }
    return unlinked;
  }

  // Undo tokens (plan §11.5): an opaque id per Add, kept in main for as long
  // as the toast offers Undo. The payload (item, its time, the restore's
  // earlier facts, what the guesser learned) never goes to the renderer, so
  // a forged or stale Undo has nothing to name. Used once.
  const undoTokens = new Map();
  const undoTtlMs = Number.isFinite(opts.undoTtlMs) ? opts.undoTtlMs : W.UNDO_WINDOW_MS / 2;
  const nowMs = () => Date.parse(nowIso());
  function _mintUndo(payload) {
    const t = nowMs();
    for (const [k, v] of undoTokens) if (v.expiresMs <= t) undoTokens.delete(k);
    while (undoTokens.size >= UNDO_TOKENS_MAX) undoTokens.delete(undoTokens.keys().next().value);
    const token = crypto.randomUUID();
    undoTokens.set(token, { payload, expiresMs: t + undoTtlMs });
    return { token, kind: payload.kind, itemId: payload.itemId, expiresAt: new Date(t + undoTtlMs).toISOString() };
  }

  async function _undoAdd(undo) {
    const token = typeof undo === 'string' ? undo : undo && typeof undo === 'object' ? undo.token : null;
    const entry = typeof token === 'string' ? undoTokens.get(token) : null;
    if (!entry || entry.expiresMs <= nowMs()) {
      if (entry) undoTokens.delete(token);
      return { ok: false, code: 'expired', reason: W.UNDO_EXPIRED_REASON };
    }
    let r;
    try { r = W.undoAddedItem({ undo: entry.payload }, ctx()); } catch (e) { if (e && e.constructor === Error) return refusal('invalid', { reason: e.message }); throw e; }
    undoTokens.delete(token);
    if (!r.ok) return r;
    return { ...r, unlinked: await _unlinkMarked(r.blobs) };
  }

  async function _purgeNow(args) {
    let r;
    try { r = W.purgeNow(args, ctx()); } catch (e) { if (e && e.constructor === Error) return refusal('invalid', { reason: e.message }); throw e; }
    return { ...r, unlinked: await _unlinkMarked(r.blobs) };
  }

  /**
   * A fix made in the library teaches the guesser (the attention strip's ⓘ):
   * updateItem, then learn under the signature the person saw at stage time.
   */
  function _correctItem(input = {}) {
    const c0 = ctx();
    const db = c0.db;
    const before = db.prepare('SELECT * FROM file_items WHERE id = ?').get(String(input.id || ''));
    let r;
    try { r = W.updateItem(input, c0); } catch (e) { if (e && e.constructor === Error) return refusal(LINK_ERROR.test(e.message) ? 'bad-link' : 'invalid', { reason: e.message }); throw e; }
    const q = db.prepare("SELECT * FROM intake_queue WHERE item_id = ? AND status = 'added' ORDER BY resolved_at DESC, id LIMIT 1").get(before.id);
    const sig = q && _rowMeta(q).meta.signature;
    let learned = false;
    if (sig) {
      const has = (k) => Object.hasOwn(input, k);
      const chosen = Object.fromEntries(LINKS.filter(([k]) => has(k)).map(([k]) => [k, input[k] ?? null]));
      if (has('ownerScope') && input.ownerScope === 'org') chosen.accountId = null;
      if (Object.keys(chosen).length) {
        G.learn({ signature: sig, guessed: { type: { value: before.type }, account: { value: before.account_id },
          release: { value: before.release_id }, event: { value: before.event_id } }, chosen }, c0);
        learned = true;
      }
    }
    return { ...r, learned };
  }

  async function _integrity() {
    const r = await L.diskIntegrity(env());
    // The read model's 'missing-copy' reads this; a blob back on disk clears its row.
    try { W.setMissingBlobs({ missing: r.missing.map((m) => m.sha256) }, ctx()); } catch (_) { /* a database without 073 */ }
    return r;
  }

  // Pauses nest: the first one captures the drain promise; each resume undoes one.
  let pauses = 0;
  let drained = null;

  return {
    filesRoot, intakeRoot,
    start: () => run(_start),
    stage: writes((absPath, o = {}) => run(() => _stage(absPath, o))),
    add: writes((queueId, choice = {}) => run(() => _add(queueId, choice))),
    stageAll: writes((paths, o = {}) => _stageAll(paths, o)),
    addAll: writes((o = {}) => _addAll(o)),
    discard: writes((queueId) => run(() => _discard(queueId))),
    undoAdd: writes((undo) => run(() => _undoAdd(undo))),
    purgeNow: writes((args = {}) => run(() => _purgeNow(args))),
    correctItem: writes((input = {}) => run(() => _correctItem(input))),
    exportCopy: (itemId) => run(() => _exportCopy(itemId)),
    thumbnail: (itemId) => run(() => _thumbnail(itemId)),
    storage: async () => {
      const R = require('../v2/read-models/files-read-model');
      const t = await _dirBytes(thumbRoot);
      return { ...R.storage({}, { db: dbOf(), now: nowIso() }), thumbBytes: t.bytes, thumbs: t.files };
    },
    isReader,
    waiting: () => _waiting(),
    preview: (queueId) => _preview(queueId),
    importFile: writes((absPath, o = {}) => run(async () => {
      const s = await _stage(absPath, o);
      if (!s.ok) return s;
      const a = await _add(s.queueId, o);
      return { ...a, queueId: s.queueId, sniff: s.sniff, guess: s.guess };
    })),
    replaceFile: writes((itemId, absPath, o = {}) => run(() => _replace(itemId, absPath, o))),
    expandDrop,
    purgeAtIdle: writes((o = {}) => run(async () => { const expired = await _expire(); return { ...(await L.purgeAtIdle(env(), o)), expired }; })),
    // A reader's sweep touches only this Mac's own copies (no library rows).
    sweepOrphans: (o = {}) => run(async () => {
      if (isReader()) return { ok: true, removedBlobs: 0, removedTemp: 0, removedStaged: 0, unknown: [], ...(await _sweepExtras(o)), expired: 0, reader: true };
      const expired = await _expire();
      return { ...(await L.sweepOrphans(env(), o)), ...(await _sweepExtras(o)), expired };
    }),
    diskIntegrity: () => run(_integrity),
    pause: () => {
      pauses += 1;
      if (!gate) {
        let release;
        const promise = new Promise((r) => { release = r; });
        gate = { promise, release };
        drained = chain.then(() => undefined); // work queued before the pause still finishes
      }
      return drained;
    },
    resume: () => {
      if (pauses > 0) pauses -= 1;
      if (!pauses && gate) { gate.release(); gate = null; drained = null; }
    },
    idle,
    storedAbsPath: (storedPath) => L.inside(filesRoot, storedPath),
  };

}

module.exports = { createIntake, isContract, isJunkName, isICloudPlaceholder, isDataless, blobRel, exportName, REASONS, GUESS_KEY };
