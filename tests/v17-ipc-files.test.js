'use strict';

// 1.7 U2: the files library IPC (UI-17-BUILD-PLAN §1.2 / §2 U2): reads,
// thumbnails, Quick Look in the sender's window, Open / Reveal / drag-out, and
// the library edits held on the engine queue. Real handlers, real engine, a DB
// from the real migration runner in a temp folder; Electron pieces are fakes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-ipc-files-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { createIntake } = require('../electron/files/intake');
const { CHANNELS } = require('../electron/ipc-contract');
const { registerFilesHandlers, writeChannels } = require('../electron/ipc/files-handlers');
const B = require('./fixtures/files/builders');

const F = CHANNELS.FILES;

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* closed */ }
  // files-out folders are read-only (0555): open them up so the temp folder really goes.
  try { require('child_process').execFileSync('chmod', ['-R', 'u+w', TEST_BASE]); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const T0 = '2026-10-01T12:00:00.000Z';
const now = () => T0;
db.prepare(`INSERT INTO accounts (id, name, created_at, updated_at) VALUES ('acc-mel', 'Elias Fry', ?, ?)`).run(T0, T0);
db.prepare(`INSERT INTO accounts (id, name, created_at, updated_at) VALUES ('acc-kit', 'Delia Lane', ?, ?)`).run(T0, T0);

const SRC = path.join(TEST_BASE, 'desktop');
fs.mkdirSync(SRC, { recursive: true });
let n = 0;
/** Grants the payload's paths that sit on the test desktop (a drop), nothing else. */
function dropDesktop(reg, sender, payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const list = [].concat(typeof p.path === 'string' ? [p.path] : [], Array.isArray(p.paths) ? p.paths : []);
  const onDesktop = list.filter((x) => typeof x === 'string' && path.resolve(x).startsWith(SRC + path.sep));
  if (onDesktop.length) reg.grantPaths(sender, onDesktop);
}
function src(name, bytes) {
  n += 1;
  const p = path.join(SRC, name);
  fs.writeFileSync(p, bytes || B.pdf(`Notes ${n} ${crypto.randomUUID()}`));
  return p;
}

const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
let lib = 0;
async function setup({ thumbs = 'yes', validateSender = () => {}, engineOpts = {}, extraDeps = {} } = {}) {
  lib += 1;
  db.exec('DELETE FROM item_tags; DELETE FROM tags; DELETE FROM collection_items; DELETE FROM collections; DELETE FROM file_items; DELETE FROM files; DELETE FROM intake_queue;');
  const userData = path.join(TEST_BASE, `lib-${lib}`);
  fs.mkdirSync(userData, { recursive: true });
  const createThumbnail = async () => (thumbs === 'yes' ? JPEG : thumbs === 'huge' ? Buffer.alloc(3 * 1024 * 1024, 1) : null);
  const e = createIntake({ userData, db, now, freeBytes: async () => Infinity, createThumbnail, ...engineOpts });
  await e.start();
  const log = { previews: [], opened: [], shown: [], fromWebContents: [], drags: [], pauses: 0, warns: [] };
  const pause0 = e.pause;
  e.pause = (...a) => { log.pauses += 1; return pause0(...a); };
  const win = { id: 7, previewFile: (abs, name) => log.previews.push({ win: 7, abs, name }) };
  const handle = new Map();
  const on = new Map();
  const reg = registerFilesHandlers({
    ipcMain: { handle: (ch, fn) => handle.set(ch, fn), on: (ch, fn) => on.set(ch, fn) },
    CHANNELS,
    validateSender,
    deps: {
      getFilesEngine: () => e,
      userDataDir: () => userData,
      getDb: () => db,
      actorName: () => 'Alec',
      BrowserWindow: { fromWebContents: (wc) => { log.fromWebContents.push(wc); return wc && wc.isMine ? win : null; } },
      shell: { openPath: async (p) => { log.opened.push(p); return ''; }, showItemInFolder: (p) => log.shown.push(p) },
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [path.join(SRC, 'picked.pdf'), path.join(userData, 'files')] }) },
      nativeImage: { createFromDataURL: () => ({ blank: true }) },
      // A loaded test machine is slow: the deadline tests set their own.
      dragDeadlineMs: 10000,
      previewDeadlineMs: 10000,
      log: { warn: (...m) => log.warns.push(m.join(' ')) },
      ...extraDeps,
    },
  });
  const sender = { isMine: true, startDrag: (o) => log.drags.push(o), send() {} };
  const ev = { senderFrame: {}, sender };
  // A file or folder on the test's desktop is "dropped" as it is handed over: the
  // exact path joins this window's set, as preload's pathOf grant does. Grants
  // match exactly, so the desktop folder itself is never a blanket grant.
  const call = (ch, payload) => { dropDesktop(reg, sender, payload); return handle.get(ch)(ev, payload); };
  const add = async (name, choice = {}, bytes) => {
    const s = await call(F.STAGE, { path: src(name, bytes) });
    assert.equal(s.ok, true, s.error);
    const a = await call(F.ADD, { queueId: s.queueId, choice });
    assert.equal(a.ok, true, a.error);
    return a.itemId;
  };
  return { userData, e, log, call, add, handle, on, ev };
}

test('U2: list, facets, search, card and storage read the library', async () => {
  const { call, add } = await setup();
  const a = await add('Elias one sheet.pdf', { accountId: 'acc-mel', type: 'one_sheet' });
  await add('Delia bio.pdf', { accountId: 'acc-kit', type: 'bio' });
  const all = await call(F.LIST, { view: 'all' });
  assert.equal(all.ok, true);
  assert.equal(all.total, 2);
  const mine = await call(F.LIST, { view: 'all', accountId: 'acc-mel' });
  assert.deepEqual(mine.items.map((i) => i.id), [a]);
  assert.equal((await call(F.LIST, { view: 'nope' })).error, 'Unknown view.');
  assert.equal((await call(F.LIST, { view: 'all', limit: -3 })).code, 'E_INVALID');
  const fc = await call(F.FACETS, { accountId: 'acc-kit' });
  assert.equal(fc.ok, true);
  const s = await call(F.SEARCH, { q: 'one sheet' });
  assert.equal(s.ok, true);
  assert.ok(s.name.some((i) => i.id === a));
  assert.equal((await call(F.SEARCH, {})).code, 'E_INVALID');
  assert.equal((await call(F.CARD, { owner: 'nope', id: 'x' })).code, 'E_INVALID');
  const card = await call(F.CARD, { owner: 'journal', id: '2026-10-01' });
  assert.equal(typeof card.count, 'number');
  const st = await call(F.STORAGE, {});
  assert.equal(typeof st.thumbBytes, 'number');
  assert.equal((await call(F.VERSIONS, { id: a })).ok, true);
  assert.equal((await call(F.COLLECTIONS, {})).ok, true);
  assert.equal((await call(F.TAGS, {})).ok, true);
});

test('U2: thumbs are data URLs; no thumbnail is null, never a broken URL; payload capped', async () => {
  const { call, add } = await setup();
  const a = await add('cover.jpg', { type: 'cover' }, B.jpeg());
  const r = await call(F.THUMBS, { ids: [a, 'no-such-item'] });
  assert.match(r[a], /^data:image\/jpeg;base64,/);
  assert.equal(Buffer.from(r[a].split(',')[1], 'base64').equals(JPEG), true);
  assert.equal(r['no-such-item'], null);
  const many = Array.from({ length: 49 }, (_, i) => `id-${i}`);
  assert.equal((await call(F.THUMBS, { ids: many })).code, 'E_TOO_MANY');
  assert.equal((await call(F.THUMBS, { ids: 'x' })).code, 'E_INVALID');

  const none = await setup({ thumbs: 'none' });
  const b = await none.add('doc.pdf');
  assert.equal((await none.call(F.THUMBS, { ids: [b] }))[b], null);
  const huge = await setup({ thumbs: 'huge' });
  const c = await huge.add('big.png', {}, B.png(3, 3));
  assert.equal((await huge.call(F.THUMBS, { ids: [c] }))[c], null, 'over the per-thumbnail cap');
});

test('U2: Quick Look uses the sender window, one file at a time (one shared panel)', async () => {
  const { call, add, log, userData } = await setup();
  const a = await add('Elias one sheet.pdf');
  const b = await add('Elias press.pdf');
  const r = await call(F.QUICKLOOK, { id: a });
  assert.equal(r.ok, true, r.error);
  assert.equal(log.previews.length, 1);
  assert.equal(log.previews[0].win, 7);
  assert.equal(log.fromWebContents[0].isMine, true, 'asked for the sender’s window');
  assert.ok(log.previews[0].abs.startsWith(fs.realpathSync(path.join(userData, 'files-out'))), 'a named copy, never the blob');
  assert.match(log.previews[0].abs, /\.pdf$/);
  // previewFile drives macOS's one shared Quick Look panel: a second call would
  // replace the first, so Compare is refused here and touches nothing.
  const cmp = await call(F.QUICKLOOK, { ids: [a, b] });
  assert.deepEqual([cmp.ok, cmp.code], [false, 'one-at-a-time']);
  assert.equal(typeof cmp.error, 'string');
  assert.equal(log.previews.length, 1);
  assert.equal((await call(F.QUICKLOOK, { ids: [b] })).ok, true);
  assert.equal(log.previews.length, 2);
  assert.equal((await call(F.QUICKLOOK, { ids: [a, b, a] })).code, 'E_INVALID');
  assert.equal((await call(F.QUICKLOOK, { id: 'gone-id' })).code, 'gone');
});

test('U2: Quick Look uses the engine’s own folders, not the userDataDir dep', async () => {
  const other = fs.mkdtempSync(path.join(TEST_BASE, 'elsewhere-'));
  const { call, add, log, userData } = await setup({ extraDeps: { userDataDir: () => other } });
  const a = await add('Elias one sheet.pdf');
  const r = await call(F.QUICKLOOK, { id: a });
  assert.equal(r.ok, true, r.error);
  assert.ok(log.previews[0].abs.startsWith(fs.realpathSync(path.join(userData, 'files-out'))));
});

test('U2: Quick Look from a frame with no window answers no-window', async () => {
  const { handle, add } = await setup();
  const a = await add('x.pdf');
  const r = await handle.get(F.QUICKLOOK)({ senderFrame: {}, sender: { isMine: false } }, { id: a });
  assert.deepEqual([r.ok, r.code], [false, 'no-window']);
});

test('U2: Open, Reveal and drag-out hand over the named copy', async () => {
  const { call, add, log, on, ev } = await setup();
  const a = await add('Elias rider.pdf');
  assert.equal((await call(F.OPEN, { id: a })).ok, true);
  assert.equal((await call(F.REVEAL, { id: a })).ok, true);
  assert.match(log.opened[0], /files-out/);
  assert.equal(log.shown[0], log.opened[0]);
  on.get(F.START_DRAG)(ev, { id: a });
  // Fire-and-forget: wait for the copy (bounded; a loaded machine is slow).
  for (let i = 0; i < 300 && !log.drags.length; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(log.drags.length, 1);
  assert.equal(log.drags[0].file, log.opened[0]);
  assert.ok(log.drags[0].icon, 'macOS needs an icon');
});

test('U2: drag-out never renders a thumbnail; it uses one already on disk, else the blank icon', async () => {
  const { call, add, log, on, ev, e, userData } = await setup();
  const a = await add('cover.jpg', { type: 'cover' }, B.jpeg());
  let rendered = 0;
  const thumb0 = e.thumbnail;
  e.thumbnail = (...x) => { rendered += 1; return thumb0(...x); };
  const drag = async () => {
    const before = log.drags.length;
    on.get(F.START_DRAG)(ev, { id: a });
    for (let i = 0; i < 300 && log.drags.length === before; i += 1) await new Promise((r) => setTimeout(r, 10));
    return log.drags[log.drags.length - 1];
  };
  const d1 = await drag();
  assert.deepEqual(d1.icon, { blank: true }, 'no cached thumbnail yet: the blank icon');
  assert.equal(rendered, 0, 'the drag rendered nothing');
  await call(F.THUMBS, { ids: [a] }); // the grid renders it
  const d2 = await drag();
  assert.equal(typeof d2.icon, 'string');
  assert.ok(d2.icon.startsWith(path.join(userData, 'files-thumbs')));
  assert.equal(rendered, 1, 'only the thumbs call rendered');
});

test('U2: a reader-mode engine passes its own reader code through; reads and previews stay open', async () => {
  let writer = true;
  const { call, add, log } = await setup({ engineOpts: { isWriter: () => writer } });
  const b = await add('Delia bio.pdf', { type: 'bio' }, B.jpeg());
  writer = false; // the same engine, now on a reader Mac
  const list = await call(F.LIST, { view: 'all' });
  assert.equal(list.ok, true);
  assert.equal(list.total, 1);
  const th = await call(F.THUMBS, { ids: [b] });
  assert.match(th[b], /^data:image\/jpeg;base64,/);
  const ql = await call(F.QUICKLOOK, { id: b });
  assert.equal(ql.ok, true, ql.error);
  assert.equal(log.previews.length, 1);
  assert.equal((await call(F.OPEN, { id: b })).ok, true);
  const st = await call(F.STAGE, { path: src('reader drop.pdf') });
  assert.deepEqual([st.ok, st.code], [false, 'reader']);
  assert.equal(typeof st.error, 'string');
  const del = await call(F.DELETE, { ids: [b] });
  assert.deepEqual([del.ok, del.code], [false, 'reader']);
  assert.equal(typeof del.error, 'string');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM file_items WHERE id = ? AND deleted_at IS NULL').get(b).n, 1, 'nothing changed');
  // No reader gate of the handlers' own: back on a writer, the same calls go through.
  writer = true;
  assert.equal((await call(F.DELETE, { ids: [b] })).ok, true);
});

test('U2: pick returns the chosen paths, never one inside userData', async () => {
  const { call } = await setup();
  const r = await call(F.PICK, {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.paths, [path.join(SRC, 'picked.pdf')]);
  assert.equal(r.refused, 1);
});

test('U2: library edits run with the engine queue held and answer write-model refusals', async () => {
  const { call, add, log } = await setup();
  const a = await add('Elias one sheet.pdf');
  const p0 = log.pauses;
  assert.equal((await call(F.ATTACH, { id: a, accountId: 'acc-mel' })).ok, true);
  assert.equal(db.prepare('SELECT account_id FROM file_items WHERE id = ?').get(a).account_id, 'acc-mel');
  assert.equal((await call(F.DETACH, { id: a, from: 'artist' })).ok, true);
  assert.equal((await call(F.ATTACH, { id: a, accountId: 'no-such-artist' })).ok, false);
  const mv = await call(F.MOVE, { ids: [a], accountId: 'acc-kit' });
  assert.equal(mv.ok, true, mv.error);
  const um = await call(F.UNDO_MOVE, { undo: mv.undo });
  assert.equal(um.ok, true, JSON.stringify(um));
  const del = await call(F.DELETE, { ids: [a] });
  assert.deepEqual(del.deleted, [a]);
  assert.equal(db.prepare('SELECT deleted_by FROM file_item_details WHERE item_id = ?').get(a).deleted_by, 'Alec');
  assert.equal((await call(F.RESTORE, { ids: [a] })).ok, true);
  const coll = await call(F.COLLECTION_CREATE, { name: 'Tour 2026' });
  assert.equal(coll.ok, true, coll.error);
  const cid = coll.collection ? coll.collection.id : coll.id;
  assert.equal((await call(F.COLLECTION_ADD, { collectionId: cid, itemIds: [a] })).ok, true);
  assert.equal((await call(F.COLLECTION_RENAME, { id: cid, name: 'Tour' })).ok, true);
  const tag = await call(F.TAG, { itemId: a, name: 'Press kit' });
  assert.equal(tag.ok, true, tag.error);
  assert.equal(typeof tag.tag.id, 'number');
  assert.equal((await call(F.TAG_RENAME, { tagId: tag.tag.id, name: 'press' })).ok, true);
  assert.equal((await call(F.UNTAG, { itemId: a, tagId: String(tag.tag.id) })).ok, true);
  assert.equal((await call(F.TAG_DELETE, { tagId: tag.tag.id })).ok, true);
  assert.equal((await call(F.TAG_DELETE, { tagId: 'x' })).code, 'E_INVALID');
  assert.ok(log.pauses - p0 >= 10, 'every edit held the queue');
  const cor = await call(F.CORRECT, { id: a, type: 'logo' });
  assert.equal(cor.ok, true, cor.error);
  assert.equal(db.prepare('SELECT type FROM file_items WHERE id = ?').get(a).type, 'logo');
  assert.equal((await call(F.CORRECT, { id: a, type: 'contract' })).code, 'E_INVALID');
  assert.equal((await call(F.PURGE_NOW, { ids: [a] })).code, 'E_CONFIRM');
  await call(F.DELETE, { ids: [a] });
  const purge = await call(F.PURGE_NOW, { ids: [a], confirm: 2 });
  assert.equal(purge.ok, true, purge.error);
});

test('U2: undo-move takes only a token this handler minted: single use, expires, never a forged payload', async () => {
  let clock = Date.parse(T0);
  const { call, add } = await setup({ extraDeps: { now: () => clock } });
  db.prepare('DELETE FROM events').run();
  db.prepare(`INSERT INTO events (id, account_id, type, title, starts_at, start_day, central_day, created_at, updated_at)
              VALUES ('ev-1', 'acc-mel', 'show', 'Liberty Hall', ?, '2026-10-17', '2026-10-17', ?, ?)`).run(T0, T0, T0);
  const evOwner = () => db.prepare('SELECT account_id FROM events WHERE id = ?').get('ev-1').account_id;
  const owner = (id) => db.prepare('SELECT account_id FROM file_items WHERE id = ?').get(id).account_id;
  const a = await add('Elias one sheet.pdf', { accountId: 'acc-mel' });

  // The critic's repro: a forged undo naming an event and another artist.
  const forged = await call(F.UNDO_MOVE, { undo: { to: 'acc-mel', items: [], events: [{ id: 'ev-1', accountId: 'acc-kit' }] } });
  assert.deepEqual([forged.ok, forged.code], [false, 'expired']);
  assert.equal(evOwner(), 'acc-mel', 'a files channel moved no event');
  const forgedItem = await call(F.UNDO_MOVE, { undo: { to: 'acc-mel', items: [{ id: a, accountId: 'acc-kit' }] } });
  assert.deepEqual([forgedItem.ok, forgedItem.code], [false, 'expired']);
  assert.equal(owner(a), 'acc-mel');

  const mv = await call(F.MOVE, { ids: [a], accountId: 'acc-kit' });
  assert.equal(mv.ok, true, mv.error);
  assert.deepEqual(Object.keys(mv.undo).sort(), ['expiresAt', 'moved', 'token'], 'only an opaque token reaches the renderer');
  assert.equal(mv.undo.moved, 1);
  assert.equal(owner(a), 'acc-kit');
  // Extra fields riding along with a real token are ignored.
  const um = await call(F.UNDO_MOVE, { undo: { token: mv.undo.token, events: [{ id: 'ev-1', accountId: 'acc-kit' }] } });
  assert.equal(um.ok, true, um.error);
  assert.equal(um.events, 0);
  assert.equal(owner(a), 'acc-mel');
  assert.equal(evOwner(), 'acc-mel');
  assert.equal((await call(F.UNDO_MOVE, { undo: mv.undo })).code, 'expired', 'used once');

  const mv2 = await call(F.MOVE, { ids: [a], accountId: 'acc-kit' });
  clock += 5 * 60e3 + 1;
  assert.equal((await call(F.UNDO_MOVE, { undo: mv2.undo })).code, 'expired', 'after 5 minutes');
  assert.equal(owner(a), 'acc-kit');
  assert.equal((await call(F.UNDO_MOVE, {})).code, 'expired');
  assert.equal((await call(F.UNDO_MOVE, { undo: 'not-a-token' })).code, 'expired');
});

test('U2 rev1: two Undo calls with one move token at once: exactly one runs, a later move is never undone', async () => {
  const { call, add } = await setup();
  const owner = (id) => db.prepare('SELECT account_id FROM file_items WHERE id = ?').get(id).account_id;
  const a = await add('Elias race sheet.pdf', { accountId: 'acc-mel' });
  const mv = await call(F.MOVE, { ids: [a], accountId: 'acc-kit' });
  assert.equal(mv.ok, true, mv.error);
  const [u1, m2, u2] = await Promise.all([
    call(F.UNDO_MOVE, { undo: mv.undo }),
    call(F.MOVE, { ids: [a], accountId: 'acc-kit' }),
    call(F.UNDO_MOVE, { undo: mv.undo }),
  ]);
  assert.equal(u1.ok, true, u1.error);
  assert.equal(m2.ok, true, m2.error);
  assert.deepEqual([u2.ok, u2.code], [false, 'expired'], 'the second Undo is refused');
  assert.equal(owner(a), 'acc-kit', 'the later move stands');
});

test('U2 rev1: Quick Look with two ids answers one-at-a-time and opens nothing', async () => {
  const { call, add, log } = await setup();
  const a = await add('Elias ql one.pdf');
  const r = await call(F.QUICKLOOK, { ids: [a, a] });
  assert.deepEqual([r.ok, r.code], [false, 'one-at-a-time']);
  assert.equal(log.previews.length, 0);
});

test('U2: replace keeps the old bytes as a version', async () => {
  const { call, add } = await setup();
  const a = await add('Elias bio.pdf', { type: 'bio' });
  const r = await call(F.REPLACE, { itemId: a, path: src('Elias bio v2.pdf') });
  assert.equal(r.ok, true, r.error);
  const v = await call(F.VERSIONS, { itemId: a });
  assert.ok(v.versions.length >= 1);
});

test('U2: a refused frame answers E_SENDER on every files channel and starts no drag', async () => {
  const { handle, on, log } = await setup({ validateSender: () => { throw new Error('Blocked IPC from foreign frame'); } });
  for (const [ch, fn] of handle) {
    const r = await fn({ senderFrame: {} }, { id: 'x', ids: ['x'], path: '/x' });
    assert.equal(r.code, 'E_SENDER', ch);
  }
  on.get(F.START_DRAG)({ sender: { startDrag: () => log.drags.push(1) } }, { id: 'x' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(log.drags.length, 0);
});

test('U2: every write channel is registered through write() (restore gate)', async () => {
  const handle = new Map();
  let asked = 0;
  registerFilesHandlers({
    ipcMain: { handle: (ch, fn) => handle.set(ch, fn), on: () => {} },
    CHANNELS,
    validateSender: () => {},
    deps: { writeRefusal: () => { asked += 1; return { ok: false, code: 'E_DB_READ_ONLY', error: 'Read-only.' }; } },
  });
  for (const ch of writeChannels(CHANNELS)) {
    assert.equal((await handle.get(ch)({ senderFrame: {} }, {})).code, 'E_DB_READ_ONLY', ch);
  }
  assert.equal(asked, writeChannels(CHANNELS).length);
});

test('U2 rev2: a failed Undo hands its token back, so Undo can be tried again', async () => {
  const { call, add, e } = await setup();
  const owner = (id) => db.prepare('SELECT account_id FROM file_items WHERE id = ?').get(id).account_id;
  const a = await add('Max retry sheet.pdf', { accountId: 'acc-mel' });
  const mv = await call(F.MOVE, { ids: [a], accountId: 'acc-kit' });
  assert.equal(mv.ok, true, mv.error);
  const pause = e.pause;
  e.pause = async () => { throw new Error('queue busy'); };
  let first;
  try { first = await call(F.UNDO_MOVE, { undo: mv.undo }); } catch (err) { first = { ok: false, thrown: err.message }; } finally { e.pause = pause; }
  assert.notEqual(first.ok, true, 'the first try failed');
  assert.equal(owner(a), 'acc-kit', 'nothing was undone');
  const retry = await call(F.UNDO_MOVE, { undo: mv.undo });
  assert.equal(retry.ok, true, retry.error);
  assert.equal(owner(a), 'acc-mel');
  assert.equal((await call(F.UNDO_MOVE, { undo: mv.undo })).code, 'expired', 'a success still uses it up');
});

// ---- rev1 (critic U2-C1): nothing behind the engine queue fires late -----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Fire a drag and wait `ms` for startDrag; the number of drags then. */
async function dragAndWait(on, ev, log, id, ms) {
  const before = log.drags.length;
  on.get(F.START_DRAG)(ev, { id });
  for (let t = 0; t < ms && log.drags.length === before; t += 10) await sleep(10);
  return log.drags.length - before;
}

test('U2 rev1: drag-out behind a paused queue skips the drag after the deadline, never later', { timeout: 15000 }, async () => {
  const { add, log, on, ev, e } = await setup({ extraDeps: { dragDeadlineMs: 60 } });
  const a = await add('Elias stage plot.pdf');
  await e.pause(); // Backup holds the files engine
  try {
    assert.equal(await dragAndWait(on, ev, log, a, 300), 0, 'no copy on disk yet: the drag is skipped');
    assert.ok(log.warns.some((w) => /drag-out skipped/.test(w)), 'the skip is logged');
  } finally { e.resume(); }
  // The queued copy lands, but the gesture is over: still no drag.
  for (let i = 0; i < 300 && !fs.existsSync(path.join(path.dirname(e.filesRoot), 'files-out', a)); i += 1) await sleep(10);
  await sleep(50);
  assert.equal(log.drags.length, 0, 'startDrag never fired after the deadline');
  // The copy is on disk now: a drag while paused again starts at once, without the queue.
  await e.pause();
  try {
    assert.equal(await dragAndWait(on, ev, log, a, 1000), 1);
    assert.match(log.drags[0].file, /files-out/);
  } finally { e.resume(); }
});

test('U2 rev1: a slow named copy (2 s job ahead in the queue) never reaches startDrag', { timeout: 15000 }, async () => {
  // The critic's probe: exportCopy queued behind a 2 s job.
  const { add, log, on, ev, e } = await setup({ extraDeps: { dragDeadlineMs: 80 } });
  const a = await add('Delia rider.pdf');
  const real = e.exportCopy;
  e.exportCopy = (id) => sleep(400).then(() => real(id));
  assert.equal(await dragAndWait(on, ev, log, a, 900), 0);
  e.exportCopy = real;
});

test('U2 rev1: Quick Look, Open and Reveal answer busy during a pause and never open later', { timeout: 15000 }, async () => {
  const { call, add, log, e } = await setup({ extraDeps: { previewDeadlineMs: 60 } });
  const a = await add('Elias one sheet.pdf');
  await e.pause();
  try {
    for (const ch of [F.QUICKLOOK, F.OPEN, F.REVEAL]) {
      const r = await call(ch, { id: a });
      assert.deepEqual([r.ok, r.code], [false, 'busy'], ch);
      assert.equal(typeof r.error, 'string');
    }
  } finally { e.resume(); }
  await sleep(300);
  assert.deepEqual([log.previews.length, log.opened.length, log.shown.length], [0, 0, 0], 'nothing opened unprompted');
  // The copy landed meanwhile: during the next pause Open is served from disk.
  await e.pause();
  try {
    const r = await call(F.OPEN, { id: a });
    assert.equal(r.ok, true, r.error);
    assert.equal(log.opened.length, 1);
  } finally { e.resume(); }
});

test('U2 rev1: thumbs serve thumbnails already on disk during a pause; unrendered ones wait', { timeout: 15000 }, async () => {
  const { call, add, e } = await setup();
  const a = await add('cover a.jpg', { type: 'cover' }, B.jpeg());
  const first = await call(F.THUMBS, { ids: [a] });
  assert.match(first[a], /^data:image\/jpeg;base64,/);
  let rendered = 0;
  const t0 = e.thumbnail;
  e.thumbnail = (...x) => { rendered += 1; return t0(...x); };
  await e.pause();
  try {
    const r = await Promise.race([call(F.THUMBS, { ids: [a] }), sleep(1500).then(() => 'stalled')]);
    assert.notEqual(r, 'stalled', 'a cached thumbnail never waits on the queue');
    assert.equal(r[a], first[a]);
    assert.equal(rendered, 0);
  } finally { e.resume(); }
});

test('U2 rev1: a copy whose blob changed (size) is not served from disk; the engine makes a new one', { timeout: 15000 }, async () => {
  const { call, add, log } = await setup();
  const a = await add('Elias bio.pdf');
  assert.equal((await call(F.OPEN, { id: a })).ok, true);
  const copy = log.opened[0];
  // A stale copy (other bytes) is never handed over by the fast path.
  fs.chmodSync(path.dirname(copy), 0o755);
  fs.chmodSync(copy, 0o644);
  fs.writeFileSync(copy, 'stale');
  fs.chmodSync(path.dirname(copy), 0o555);
  assert.equal((await call(F.OPEN, { id: a })).ok, true);
  assert.notEqual(fs.statSync(copy).size, 5, 'the engine rewrote the copy');
});
