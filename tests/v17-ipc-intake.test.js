'use strict';

// 1.7 U2: the files intake IPC (UI-17-BUILD-PLAN §1.2 / §2 U2). The real
// handlers (electron/ipc/files-handlers.js) over the real engine
// (electron/files createIntake) and a DB from the real migration runner, in a
// temp folder. A fake ipcMain records the handlers; no Electron, no window.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-ipc-intake-'));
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
const { registerFilesHandlers } = require('../electron/ipc/files-handlers');
const B = require('./fixtures/files/builders');

const F = CHANNELS.FILES;

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* closed */ }
  // files-out folders are read-only (0555): open them up so the temp folder really goes.
  try { require('child_process').execFileSync('chmod', ['-R', 'u+w', TEST_BASE]); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
let clock = Date.parse('2026-10-01T12:00:00.000Z');
const now = () => new Date(clock).toISOString();
db.prepare(`INSERT INTO accounts (id, name, created_at, updated_at) VALUES ('acc-mel', 'Elias Fry', ?, ?)`).run(now(), now());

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
  fs.writeFileSync(p, bytes || B.pdf(`Notes number ${n} ${crypto.randomUUID()}`));
  return p;
}

let lib = 0;
/** A fresh library + handler set. `spy` counts the engine calls the handlers make. */
async function setup({ policy, writeRefusal, sender, parent } = {}) {
  lib += 1;
  db.exec('DELETE FROM file_items; DELETE FROM files; DELETE FROM intake_queue;');
  const userData = path.join(parent || TEST_BASE, `lib-${lib}`);
  fs.mkdirSync(userData, { recursive: true });
  const e = createIntake({ userData, db, now, freeBytes: async () => Infinity, policy });
  await e.start();
  const calls = [];
  const spy = new Proxy(e, {
    get(t, k) {
      const v = t[k];
      return typeof v === 'function' ? (...a) => { calls.push(String(k)); return v.apply(t, a); } : v;
    },
  });
  const handle = new Map();
  const reg = registerFilesHandlers({
    ipcMain: { handle: (ch, fn) => handle.set(ch, fn), on: () => {} },
    CHANNELS,
    validateSender: () => {},
    deps: { getFilesEngine: () => spy, userDataDir: userData, getDb: () => db, actorName: () => 'Alec', writeRefusal },
  });
  const ev = { senderFrame: {}, sender: sender || { send() {} } };
  // A file or folder on the test's desktop is "dropped" as it is handed over: the
  // exact path joins this window's set, as preload's pathOf grant does. Grants
  // match exactly, so the desktop folder itself is never a blanket grant.
  const call = (ch, payload) => { dropDesktop(reg, ev.sender, payload); return handle.get(ch)(ev, payload); };
  const grant = (paths) => reg.grantPaths(ev.sender, paths);
  return { userData, e, calls, call, grant, ev, reg };
}

test('U2: a path inside userData (the library) is refused before the engine', async () => {
  const { userData, calls, call } = await setup();
  const inside = path.join(userData, 'files', 'ab', 'cd', 'x');
  fs.mkdirSync(path.dirname(inside), { recursive: true });
  fs.writeFileSync(inside, B.pdf('library bytes'));
  for (const [ch, payload] of [
    [F.STAGE, { path: inside }],
    [F.STAGE_ALL, { paths: [src('ok.pdf'), inside] }],
    [F.EXPAND, { paths: [path.join(userData, 'files')] }],
    [F.REPLACE, { itemId: 'x', path: inside }],
    [F.STAGE, { path: userData }],
  ]) {
    const r = await call(ch, payload);
    assert.equal(r.ok, false, ch);
    assert.equal(r.code, 'E_BAD_PATH', ch);
  }
  // A symlink on the desktop that points into userData is refused by its real path.
  const link = path.join(SRC, `alias-${lib}.pdf`);
  fs.symlinkSync(inside, link);
  assert.equal((await call(F.STAGE, { path: link })).code, 'E_BAD_PATH');
  // A case variant of the folder is the same folder on a case-insensitive Mac volume.
  if (process.platform === 'darwin') assert.equal((await call(F.STAGE, { path: inside.replace(/lib-(\d+)/, 'LIB-$1') })).code, 'E_BAD_PATH');
  // A path that climbs back in through '..' is resolved first.
  assert.equal((await call(F.STAGE, { path: path.join(SRC, '..', path.basename(userData), 'files', 'ab', 'cd', 'x') })).code, 'E_BAD_PATH');
  assert.deepEqual(calls.filter((c) => /stage|expandDrop|replaceFile/.test(c)), [], 'the engine never saw them');
});

test('U2: malformed paths are refused (relative, NUL, too many)', async () => {
  const { call, calls } = await setup();
  assert.equal((await call(F.STAGE, { path: 'relative/file.pdf' })).code, 'E_BAD_PATH');
  assert.equal((await call(F.STAGE, { path: '/tmp/a\0b.pdf' })).code, 'E_BAD_PATH');
  assert.equal((await call(F.STAGE, { path: 42 })).code, 'E_INVALID');
  assert.equal((await call(F.STAGE_ALL, { paths: Array.from({ length: 2001 }, (_, i) => `/tmp/${i}.pdf`) })).code, 'E_TOO_MANY');
  assert.equal((await call(F.STAGE_ALL, { paths: [] })).ok, false);
  assert.deepEqual(calls.filter((c) => /stage/.test(c)), []);
});

test('U2: expand walks a dropped folder and leaves out anything under userData', async () => {
  const { userData, call } = await setup();
  const dir = path.join(SRC, `folder-${lib}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.pdf'), B.pdf('a'));
  fs.writeFileSync(path.join(dir, 'b.png'), B.png());
  const r = await call(F.EXPAND, { paths: [dir] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.files.map((f) => path.basename(f)).sort(), ['a.pdf', 'b.png']);
  assert.ok(!r.files.some((f) => f.startsWith(userData)));
});

test('U2: expanding the folder that holds userData refuses every file inside it', async () => {
  const parent = path.join(TEST_BASE, `home-${lib + 1}`);
  fs.mkdirSync(parent, { recursive: true });
  const { userData, call, grant } = await setup({ parent });
  grant([parent]); // the person dropped the folder that holds userData
  // One file added (so the library holds a blob), one plain PDF sitting in userData, one outside it.
  const s = await call(F.STAGE, { path: src('Elias one sheet.pdf') });
  assert.equal((await call(F.ADD, { queueId: s.queueId, choice: {} })).ok, true);
  fs.writeFileSync(path.join(userData, 'inside.pdf'), B.pdf('inside'));
  fs.writeFileSync(path.join(parent, 'outside.pdf'), B.pdf('outside'));
  const r = await call(F.EXPAND, { paths: [parent] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.files.map((f) => path.basename(f)), ['outside.pdf']);
  assert.ok(!r.files.some((f) => f.toLowerCase().startsWith(userData.toLowerCase())), 'nothing inside userData kept');
  const mine = r.refused.filter((x) => x.code === 'E_BAD_PATH');
  assert.ok(mine.length >= 2, `the library blob and inside.pdf refused: ${JSON.stringify(r.refused)}`);
  assert.ok(mine.some((x) => path.basename(x.path) === 'inside.pdf'));
  assert.ok(mine.every((x) => x.path.startsWith(userData)));
});

test('U2: contract-suspected, then Add anyway (contractOk) stages and adds', async () => {
  const { call } = await setup();
  const p = src('Elias Fry booking agreement.pdf');
  const r = await call(F.STAGE, { path: p });
  assert.deepEqual([r.ok, r.code, r.by], [false, 'contract-suspected', 'name']);
  assert.match(r.error, /add it anyway/);
  const s = await call(F.STAGE, { path: p, contractOk: true });
  assert.equal(s.ok, true, s.error);
  const a = await call(F.ADD, { queueId: s.queueId, choice: { accountId: 'acc-mel', type: 'doc' } });
  assert.equal(a.ok, true, a.error);
  const row = db.prepare('SELECT * FROM file_items WHERE id = ?').get(a.itemId);
  assert.equal(row.account_id, 'acc-mel');
  assert.equal(row.added_by, 'Alec');
});

test('U2: with policy "refuse" a contract cannot be added, even with contractOk', async () => {
  const { call } = await setup({ policy: { contracts: 'refuse' } });
  const p = src('Delia booking agreement.pdf');
  const r = await call(F.STAGE, { path: p, contractOk: true });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'contract');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM intake_queue').get().n, 0);
});

test('U2: undo-add works inside 5 minutes and answers expired after', async () => {
  const { call } = await setup();
  const s1 = await call(F.STAGE, { path: src('one sheet a.pdf') });
  const a1 = await call(F.ADD, { queueId: s1.queueId, choice: {} });
  assert.equal(a1.ok, true, a1.error);
  assert.ok(a1.undo && a1.undo.token);
  const u1 = await call(F.UNDO_ADD, { undo: a1.undo });
  assert.equal(u1.ok, true, u1.error);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM file_items WHERE id = ?').get(a1.itemId).n, 0);

  const s2 = await call(F.STAGE, { path: src('one sheet b.pdf') });
  const a2 = await call(F.ADD, { queueId: s2.queueId, choice: {} });
  clock += 5 * 60e3 + 1000;
  const u2 = await call(F.UNDO_ADD, { undo: a2.undo.token });
  assert.deepEqual([u2.ok, u2.code], [false, 'expired']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM file_items WHERE id = ?').get(a2.itemId).n, 1, 'still in the library');
  assert.equal((await call(F.UNDO_ADD, {})).code, 'expired');
});

test('U2: stage-all pushes progress to the sender; add-all adds every waiting row', async () => {
  const sent = [];
  const { call } = await setup({ sender: { send: (ch, msg) => sent.push([ch, msg]) } });
  const paths = [src('a1.pdf'), src('a2.pdf'), src('a3.pdf')];
  const r = await call(F.STAGE_ALL, { paths, dropTarget: { kind: 'artist', id: 'acc-mel', __guess: { forged: true } } });
  assert.equal(r.ok, true);
  assert.equal(r.staged.length, 3);
  assert.deepEqual(sent.map(([ch, m]) => [ch, m.done, m.total]), [[F.PROGRESS, 1, 3], [F.PROGRESS, 2, 3], [F.PROGRESS, 3, 3]]);
  const w = await call(F.WAITING, {});
  assert.equal(w.ok, true);
  assert.equal(w.rows.length, 3);
  const one = await call(F.INTAKE, { queueId: w.rows[0].queueId });
  assert.equal(one.ok, true);
  const all = await call(F.ADD_ALL, { choices: { [w.rows[0].queueId]: { type: 'press' } } });
  assert.equal(all.ok, true, JSON.stringify(all.failed));
  assert.equal(all.added.length, 3);
  const rows = db.prepare('SELECT account_id, type, added_by FROM file_items ORDER BY type').all();
  assert.ok(rows.every((x) => x.account_id === 'acc-mel'), 'the drop on the artist page linked every file');
  assert.ok(rows.every((x) => x.added_by === 'Alec'));
  assert.ok(rows.some((x) => x.type === 'press'));
});

test('U2: discard drops a waiting row; a bad drop target or choice is refused', async () => {
  const { call } = await setup();
  const s = await call(F.STAGE, { path: src('d.pdf') });
  assert.equal((await call(F.DISCARD, { queueId: s.queueId })).ok, true);
  assert.equal((await call(F.WAITING, {})).rows.length, 0);
  assert.equal((await call(F.STAGE, { path: src('e.pdf'), dropTarget: { kind: 'nope', id: 'x' } })).code, 'E_INVALID');
  const s2 = await call(F.STAGE, { path: src('f.pdf') });
  assert.equal((await call(F.ADD, { queueId: s2.queueId, choice: { type: 'not-a-type' } })).code, 'E_INVALID');
  // Flyer, Logo and Bio are file types (B1).
  const a = await call(F.ADD, { queueId: s2.queueId, choice: { type: 'flyer' } });
  assert.equal(a.ok, true, a.error);
});

test('U2: a write refuses first while the DB is read-only or a restore runs', async () => {
  const { call, calls } = await setup({ writeRefusal: () => ({ ok: false, code: 'E_RESTORE_IN_PROGRESS', error: 'Restoring.' }) });
  const r = await call(F.STAGE, { path: src('g.pdf') });
  assert.equal(r.code, 'E_RESTORE_IN_PROGRESS');
  assert.deepEqual(calls.filter((c) => /stage/.test(c)), []);
  assert.equal((await call(F.WAITING, {})).ok, true, 'reads still answer');
});

test('U2: with no engine every engine channel answers E_NOT_READY', async () => {
  const handle = new Map();
  registerFilesHandlers({ ipcMain: { handle: (ch, fn) => handle.set(ch, fn), on: () => {} }, CHANNELS, validateSender: () => {}, deps: {} });
  for (const ch of [F.STAGE, F.ADD, F.WAITING, F.THUMBS, F.QUICKLOOK, F.DELETE, F.TAG]) {
    const r = await handle.get(ch)({ senderFrame: {} }, { path: '/x', ids: ['a'], id: 'a' });
    assert.equal(r.code, 'E_NOT_READY', ch);
  }
});

// ---- revision 1 (critic U2-C2, U2-C5, U2-C6) ---------------------------------

test('U2 rev1: a path no gesture handed over is refused before the engine (stage, stage-all, expand, replace)', async () => {
  const { call, calls } = await setup();
  const secretDir = path.join(TEST_BASE, 'home-secret', '.ssh');
  fs.mkdirSync(secretDir, { recursive: true });
  const secret = path.join(secretDir, 'notes.pdf');
  fs.writeFileSync(secret, B.pdf(`private ${crypto.randomUUID()}`));
  for (const [ch, payload] of [
    [F.STAGE, { path: secret }],
    [F.STAGE_ALL, { paths: [src('fine.pdf'), secret] }],
    [F.EXPAND, { paths: [path.dirname(secretDir)] }],
    [F.REPLACE, { itemId: 'x', path: secret }],
  ]) {
    const r = await call(ch, payload);
    assert.deepEqual([r.ok, r.code], [false, 'E_BAD_PATH'], ch);
  }
  assert.deepEqual(calls.filter((c) => /stage|expandDrop|replaceFile/.test(c)), [], 'the engine never saw them');
});

test('U2 rev1: grants are per window and expire; pick grants what the person chose', async () => {
  let t = Date.parse('2026-10-01T12:00:00.000Z');
  lib += 1;
  db.exec('DELETE FROM file_items; DELETE FROM files; DELETE FROM intake_queue;');
  const userData = path.join(TEST_BASE, `lib-${lib}`);
  fs.mkdirSync(userData, { recursive: true });
  const e = createIntake({ userData, db, now, freeBytes: async () => Infinity });
  await e.start();
  const picked = src(`picked-${lib}.pdf`);
  const handle = new Map();
  const reg = registerFilesHandlers({
    ipcMain: { handle: (ch, fn) => handle.set(ch, fn), on: () => {} },
    CHANNELS,
    validateSender: () => {},
    deps: {
      getFilesEngine: () => e, userDataDir: userData, getDb: () => db, now: () => t,
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [picked] }) },
      BrowserWindow: { fromWebContents: () => null },
    },
  });
  const a = { senderFrame: {}, sender: { send() {} } };
  const b = { senderFrame: {}, sender: { send() {} } };
  const call = (ev, ch, payload) => handle.get(ch)(ev, payload);
  assert.equal((await call(a, F.STAGE, { path: picked })).code, 'E_BAD_PATH', 'not picked yet');
  assert.deepEqual((await call(a, F.PICK, {})).paths, [picked]);
  assert.equal((await call(b, F.STAGE, { path: picked })).code, 'E_BAD_PATH', 'another window has no grant');
  const ok = await call(a, F.STAGE, { path: picked });
  assert.equal(ok.ok, true, ok.error);
  // A dropped file granted by main (preload pathOf), then the grant lapses after 30 minutes.
  const dropped = src(`dropped-${lib}.pdf`);
  assert.equal(reg.grantPaths(a.sender, [dropped, 'relative.pdf', 42]), 1, 'only absolute strings are granted');
  t += 31 * 60e3;
  assert.equal((await call(a, F.STAGE, { path: dropped })).code, 'E_BAD_PATH', 'expired');
  assert.equal(reg.grantPaths(null, [dropped]), 0, 'no window, no grant');
});

test('U2 rev1: stage and replace take one path string; an array is refused, never cut to its first', async () => {
  const { call, calls } = await setup();
  const r = await call(F.STAGE, { path: [src('x1.pdf'), src('x2.pdf')] });
  assert.deepEqual([r.ok, r.code], [false, 'E_INVALID']);
  const r2 = await call(F.REPLACE, { itemId: 'x', path: [src('x3.pdf')] });
  assert.deepEqual([r2.ok, r2.code], [false, 'E_INVALID']);
  assert.deepEqual(calls.filter((c) => /stage|replaceFile/.test(c)), []);
});

test('U2 rev1: expanding a folder away from userData checks no child on disk (no realpath per file)', async () => {
  const { call, grant } = await setup();
  const dir = path.join(TEST_BASE, `big-${lib}`);
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 40; i += 1) fs.writeFileSync(path.join(dir, `f${i}.pdf`), B.pdf(`f${i}`));
  grant([dir]);
  const real = fs.realpathSync.native;
  let n = 0;
  fs.realpathSync.native = (...a) => { n += 1; return real(...a); };
  let r;
  try { r = await call(F.EXPAND, { paths: [dir] }); } finally { fs.realpathSync.native = real; }
  assert.equal(r.ok, true, r.error);
  assert.equal(r.files.length, 40);
  assert.ok(n <= 4, `realpath calls stay per root, not per file: ${n}`);
});

// ---- revision 2 (critic U2-R2-1) ---------------------------------------------

test('U2 rev2: a folder grant reaches expand only; stage takes exactly what expand returned (no hidden file, no symlinked folder)', async () => {
  const { call, grant, calls } = await setup();
  const home = path.join(TEST_BASE, `home-${lib}`);
  fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
  const hidden = path.join(home, '.ssh', 'notes.pdf');
  fs.writeFileSync(hidden, B.pdf(`SECRET hidden ${crypto.randomUUID()}`));
  const visible = path.join(home, 'visible.pdf');
  fs.writeFileSync(visible, B.pdf(`visible ${crypto.randomUUID()}`));
  const elsewhere = path.join(TEST_BASE, `elsewhere-${lib}`);
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'outside.pdf'), B.pdf(`OUTSIDE the drop ${crypto.randomUUID()}`));
  fs.symlinkSync(elsewhere, path.join(home, 'linkdir'));
  const viaLink = path.join(home, 'linkdir', 'outside.pdf');
  // The person drops (or picks) the folder: one folder grant.
  grant([home]);
  // Before expand, not even the visible child is granted: the folder is not a blanket grant.
  assert.equal((await call(F.STAGE, { path: visible })).code, 'E_BAD_PATH', 'child before expand');
  const ex = await call(F.EXPAND, { paths: [home] });
  assert.equal(ex.ok, true, ex.error);
  assert.deepEqual(ex.files.map((f) => path.relative(home, f)), ['visible.pdf']);
  for (const [label, ch, payload] of [
    ['hidden', F.STAGE, { path: hidden }],
    ['via symlinked folder', F.STAGE, { path: viaLink }],
    ['stage-all hidden', F.STAGE_ALL, { paths: [hidden] }],
    ['stage-all via link', F.STAGE_ALL, { paths: [viaLink] }],
    ['replace hidden', F.REPLACE, { itemId: 'x', path: hidden }],
  ]) {
    const r = await call(ch, payload);
    assert.deepEqual([r.ok, r.code], [false, 'E_BAD_PATH'], label);
  }
  assert.deepEqual(calls.filter((c) => /^stage|replaceFile/.test(c)), [], 'the engine never saw them');
  // What expand returned stages.
  const ok = await call(F.STAGE, { path: visible });
  assert.equal(ok.ok, true, ok.error);
  // The folder itself is still only good for expand's grant, not a stage of a child added later.
  const later = path.join(home, 'later.pdf');
  fs.writeFileSync(later, B.pdf(`later ${crypto.randomUUID()}`));
  assert.equal((await call(F.STAGE, { path: later })).code, 'E_BAD_PATH', 'a child expand never returned');
});

test('U2 rev1: Add anyway still works after the drop grant lapses; only with contractOk, only that window', async () => {
  let t = Date.parse('2026-10-01T12:00:00.000Z');
  lib += 1;
  db.exec('DELETE FROM file_items; DELETE FROM files; DELETE FROM intake_queue;');
  const userData = path.join(TEST_BASE, `lib-${lib}`);
  fs.mkdirSync(userData, { recursive: true });
  const e = createIntake({ userData, db, now, freeBytes: async () => Infinity });
  await e.start();
  const handle = new Map();
  const reg = registerFilesHandlers({
    ipcMain: { handle: (ch, fn) => handle.set(ch, fn), on: () => {} },
    CHANNELS,
    validateSender: () => {},
    deps: { getFilesEngine: () => e, userDataDir: userData, getDb: () => db, now: () => t },
  });
  const a = { senderFrame: {}, sender: { send() {} } };
  const b = { senderFrame: {}, sender: { send() {} } };
  const call = (ev, ch, payload) => handle.get(ch)(ev, payload);
  const one = src(`Elias Fry booking agreement ${lib}.pdf`);
  const two = src(`Delia management agreement ${lib}.pdf`);
  reg.grantPaths(a.sender, [one, two]);
  assert.equal((await call(a, F.STAGE, { path: one })).code, 'contract-suspected');
  const all = await call(a, F.STAGE_ALL, { paths: [two] });
  assert.equal(all.ok, true);
  assert.deepEqual(all.refused.map((x) => [x.code, typeof x.reason, x.error === x.reason]), [['contract-suspected', 'string', true]],
    'stage-all refused rows carry error = reason');
  t += 3 * 60 * 60e3; // the sheet sat open over lunch: the drop grants lapsed
  assert.equal((await call(a, F.STAGE, { path: one })).code, 'E_BAD_PATH', 'without contractOk the lapsed grant still refuses');
  assert.equal((await call(b, F.STAGE, { path: one, contractOk: true })).code, 'E_BAD_PATH', 'another window has no grant');
  for (const p of [one, two]) {
    const s = await call(a, F.STAGE, { path: p, contractOk: true });
    assert.equal(s.ok, true, s.error);
  }
  t += 25 * 60 * 60e3; // a day later the contract grant is gone too
  assert.equal((await call(a, F.STAGE, { path: one, contractOk: true })).code, 'E_BAD_PATH');
});
