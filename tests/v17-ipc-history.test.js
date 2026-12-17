'use strict';

// 1.7 UI unit U3: the history import over IPC (electron/ipc/history-handlers.js).
// The MI-2 check (preview.counts.added === rows commit inserts), plan-changed,
// undo-preview naming rows a capture changed, undo refusing on a dependent row,
// reader Macs, path validation in main, and the never-throw shape.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-ipc-hist-'));
const USER_DATA = path.join(TEST_BASE, 'userData');
const DROPS = path.join(TEST_BASE, 'drops');
fs.mkdirSync(USER_DATA, { recursive: true });
fs.mkdirSync(DROPS, { recursive: true });
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => USER_DATA } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* ok */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { CHANNELS } = require('../electron/ipc-contract');
const { registerHistoryHandlers, writeChannels } = require('../electron/ipc/history-handlers');

const NOW = '2026-10-01T12:00:00.000Z';
let n = 0;

function fresh() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `h-${n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('a1', 'Delia', NOW, NOW);
  db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run('a1', 'instagram', 'instagram', NOW, NOW);
  return db;
}

function capture(db, day, followers) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES ('a1', 'instagram', 'instagram', ?, ?, ?, '{}')`).run(day, `${day}T15:00:00.000Z`, followers);
}

function file(name, lines) {
  const p = path.join(DROPS, `${n}-${name}`);
  fs.writeFileSync(p, lines.join('\n'));
  return p;
}

const count = (db, sql) => db.prepare(sql).get().c;
const importedDays = (db) => count(db, "SELECT COUNT(*) AS c FROM daily_snapshots WHERE json_extract(payload_json, '$.source') = 'imported'");

// Captures start Mar 19; the file runs Mar 10-21 with a blank day and a note.
function scenario() {
  const db = fresh();
  capture(db, '2025-03-19', 999);
  const p = file('delia_instagram_history.csv', [
    'Date,Followers,Notes',
    '2025-03-10,1000,', '2025-03-11,1010,Single out', '2025-03-12,1020,', '2025-03-13,,',
    '2025-03-14,1040,', '2025-03-18,1080,', '2025-03-19,1090,', '2025-03-20,1100,',
  ]);
  return { db, path: p, mapping: { Date: 'date', Followers: 'followers', Notes: 'note' } };
}

function fakeIpc() {
  const handle = new Map();
  return { handle, ipcMain: { handle: (ch, fn) => handle.set(ch, fn), on: () => {} } };
}

function setup({ role = 'writer', writerLabel = 'Green Door Mac mini', guard = () => null, writeRefusal = () => null, sender = () => {}, db, isReaderMac, userDataDir = USER_DATA } = {}) {
  const ipc = fakeIpc();
  registerHistoryHandlers({
    ipcMain: ipc.ipcMain, CHANNELS, validateSender: sender,
    deps: {
      writeRefusal,
      ownerToolReaderRefusal: guard,
      editionStatus: () => (role == null ? {} : { role, writerLabel }),
      db,
      userDataDir,
      ...(isReaderMac ? { isReaderMac } : {}),
    },
  });
  const ev = { senderFrame: {}, sender: {} };
  const call = (ch, payload) => ipc.handle.get(ch)(ev, payload);
  return { ipc, call };
}

const READER_GUARD = () => ({ ok: false, code: 'E_READER_READ_ONLY', error: 'reader' });

test.after(() => { closeDatabase(); fs.rmSync(TEST_BASE, { recursive: true, force: true }); });

test('U3: every HISTORY channel is registered; commit and undo are the writes', () => {
  const { ipc } = setup({ db: fresh() });
  for (const ch of Object.values(CHANNELS.HISTORY)) assert.ok(ipc.handle.has(ch), ch);
  assert.deepEqual(writeChannels(CHANNELS).sort(), [CHANNELS.HISTORY.COMMIT, CHANNELS.HISTORY.UNDO].sort());
});

test('U3 MI-2: preview.counts.added equals the rows commit inserts; list shows the import', async () => {
  const s = scenario();
  const { call } = setup({ db: s.db });
  const ins = await call(CHANNELS.HISTORY.INSPECT, { path: s.path });
  assert.equal(ins.ok, true, 'inspect answers ok:true like every other success');
  assert.ok(Array.isArray(ins.columns), 'inspect answers columns');
  assert.equal(ins.columns.find((c) => c.name === 'Date').suggested, 'date');
  const pre = await call(CHANNELS.HISTORY.PREVIEW, { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping });
  assert.equal(pre.ok, true);
  assert.equal(pre.existing, false);
  assert.equal(importedDays(s.db), 0, 'preview writes nothing');
  assert.equal(count(s.db, 'SELECT COUNT(*) AS c FROM import_batches'), 0, 'preview leaves no batch');
  const added = pre.counts.added;
  assert.ok(added > 0);
  const c = await call(CHANNELS.HISTORY.COMMIT, { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping, planHash: pre.planHash });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.added, added, 'the button label (preview.counts.added) is what commit added');
  assert.equal(importedDays(s.db), added, 'and what landed in the table');
  const list = await call(CHANNELS.HISTORY.LIST, { accountId: 'a1' });
  assert.deepEqual([list.ok, list.imports.length, list.imports[0].id, list.writerName, list.canImport],
    [true, 1, c.importId, 'Green Door Mac mini', true]);
  // The same file again is "already imported", with the import to undo.
  const pre2 = await call(CHANNELS.HISTORY.PREVIEW, { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping });
  assert.equal(pre2.existing, true);
  const again = await call(CHANNELS.HISTORY.COMMIT, { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping, planHash: pre2.planHash });
  assert.deepEqual([again.ok, again.code, again.importId], [false, 'already-imported', c.importId]);
});

test('U3: plan-changed when the DB changes between preview and commit; nothing lands', async () => {
  const s = scenario();
  const { call } = setup({ db: s.db });
  const args = { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const pre = await call(CHANNELS.HISTORY.PREVIEW, args);
  capture(s.db, '2025-03-12', 1021);
  const c = await call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  assert.deepEqual([c.ok, c.code], [false, 'plan-changed']);
  assert.equal(typeof c.error, 'string');
  assert.equal(importedDays(s.db), 0);
  assert.equal(count(s.db, 'SELECT COUNT(*) AS c FROM import_batches'), 0);
});

test('U3: commit without the preview planHash is refused before the engine', async () => {
  const s = scenario();
  const { call } = setup({ db: s.db });
  const c = await call(CHANNELS.HISTORY.COMMIT, { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping });
  assert.deepEqual([c.ok, c.code], [false, 'E_BAD_ARGS']);
  assert.equal(importedDays(s.db), 0);
});

test('U3: undo-preview names rows a capture changed; undo is partial and keeps them', async () => {
  const s = scenario();
  const { call } = setup({ db: s.db });
  const args = { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const pre = await call(CHANNELS.HISTORY.PREVIEW, args);
  const c = await call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  // a capture AFTER the import: stamp it relative to now (a fixed date aged into the past and stopped counting as later)
  const later = new Date(Date.now() + 60000).toISOString();
  s.db.prepare("UPDATE daily_snapshots SET followers = 1011, scraped_at = ?, payload_json = '{}' WHERE snapshot_date = '2025-03-11'").run(later);
  const up = await call(CHANNELS.HISTORY.UNDO_PREVIEW, { importId: c.importId });
  assert.equal(up.ok, true);
  assert.equal(up.plan.keptEdited, 1);
  assert.equal(up.plan.keptCaptured, 1);
  assert.equal(up.plan.removed, c.added - 1 + 1, 'the other days plus the import note go');
  assert.equal(up.plan.notesRemoved, 1);
  assert.equal(up.plan.notesStay, 0);
  assert.equal(up.plan.blockedBy, undefined);
  assert.equal(up.plan.willRefuse, false);
  assert.equal(up.rows.find((r) => r.row.snapshot_date === '2025-03-11').fate, 'kept-captured');
  assert.equal(importedDays(s.db), c.added - 1, 'undo-preview changes nothing');
  const u = await call(CHANNELS.HISTORY.UNDO, { importId: c.importId });
  assert.deepEqual([u.ok, u.code, u.kept], [true, 'undo-partial', 1]);
  assert.equal(s.db.prepare("SELECT followers FROM daily_snapshots WHERE snapshot_date = '2025-03-11'").get().followers, 1011);
});

test('U3: undo of an import with a dependent row refuses and changes nothing', async () => {
  const s = scenario();
  const { call } = setup({ db: s.db });
  const args = { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const pre = await call(CHANNELS.HISTORY.PREVIEW, args);
  const c = await call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  const note = s.db.prepare("SELECT id FROM journal_notes WHERE json_extract(payload_json, '$.importId') = ?").get(c.importId);
  assert.ok(note, 'the import made a Journal note');
  s.db.exec('CREATE TABLE u3_dependent (id TEXT PRIMARY KEY, note_id TEXT REFERENCES journal_notes(id) ON DELETE CASCADE)');
  s.db.prepare("INSERT INTO u3_dependent VALUES ('d1', ?)").run(note.id);
  const up = await call(CHANNELS.HISTORY.UNDO_PREVIEW, { importId: c.importId });
  assert.deepEqual(up.plan.blockedBy, [{ table: 'u3_dependent', count: 1 }]);
  assert.equal(up.plan.willRefuse, true, 'the sheet is told Undo will refuse');
  assert.deepEqual([up.plan.removed, up.plan.daysRemoved, up.plan.notesRemoved], [0, 0, 0], 'no deletions are promised');
  const before = importedDays(s.db);
  const u = await call(CHANNELS.HISTORY.UNDO, { importId: c.importId });
  assert.deepEqual([u.ok, u.code], [false, 'undo-blocked']);
  assert.deepEqual(u.blockedBy, [{ table: 'u3_dependent', count: 1 }], 'the dependents come back as data');
  assert.doesNotMatch(u.error, /u3_dependent|journal_notes/, 'no SQLite table name in the shown text');
  assert.equal(importedDays(s.db), before, 'nothing was deleted');
  assert.equal(count(s.db, 'SELECT COUNT(*) AS c FROM u3_dependent'), 1);
  const b = s.db.prepare('SELECT undone_at, partial_undo_at FROM import_batches WHERE id = ?').get(c.importId);
  assert.deepEqual([b.undone_at, b.partial_undo_at], [null, null]);
});

test('U3 reader Mac: inspect / preview / list answer; commit and undo answer reader-mac with the writer name', async () => {
  const s = scenario();
  const writer = setup({ db: s.db });
  const args = { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const preW = await writer.call(CHANNELS.HISTORY.PREVIEW, args);
  const c = await writer.call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: preW.planHash });
  const before = importedDays(s.db);

  for (const reader of [setup({ db: s.db, role: 'reader', guard: READER_GUARD }), setup({ db: s.db, role: null, guard: READER_GUARD })]) {
    assert.equal((await reader.call(CHANNELS.HISTORY.INSPECT, { path: s.path })).columns.length, 3);
    assert.equal((await reader.call(CHANNELS.HISTORY.PREVIEW, args)).existing, true);
    const list = await reader.call(CHANNELS.HISTORY.LIST, {});
    assert.equal(list.imports.length, 1);
    const cm = await reader.call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: preW.planHash });
    assert.deepEqual([cm.ok, cm.code], [false, 'reader-mac']);
    const u = await reader.call(CHANNELS.HISTORY.UNDO, { importId: c.importId });
    assert.deepEqual([u.ok, u.code], [false, 'reader-mac']);
    assert.match(u.error, /History is imported/);
    assert.equal(importedDays(s.db), before, 'nothing changed');
  }
  const named = setup({ db: s.db, role: 'reader', guard: READER_GUARD });
  const r = await named.call(CHANNELS.HISTORY.UNDO, { importId: c.importId });
  assert.match(r.error, /Green Door Mac mini/);
  assert.equal(r.writerName, 'Green Door Mac mini');
  assert.equal((await named.call(CHANNELS.HISTORY.LIST, {})).canImport, false);
});

test('U3: an edition role of reader refuses even if the guard lets it through; a guard that throws refuses', async () => {
  const s = scenario();
  const args = { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const pre = await setup({ db: s.db }).call(CHANNELS.HISTORY.PREVIEW, args);
  const a = await setup({ db: s.db, role: 'reader' }).call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  assert.equal(a.code, 'reader-mac');
  const b = await setup({ db: s.db, guard: () => { throw new Error('boom'); } }).call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  assert.equal(b.code, 'reader-mac');
  assert.equal(importedDays(s.db), 0);
  // A Mac that never turned sync on (no edition host: status {}) imports as 'off' when the guard allows.
  const off = await setup({ db: s.db, role: null }).call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  assert.equal(off.ok, true, JSON.stringify(off));
});

test('U3: a restore or read-only DB refuses commit and undo before anything else', async () => {
  const s = scenario();
  const restoring = { ok: false, code: 'E_RESTORE_IN_PROGRESS', error: 'restoring' };
  const { call } = setup({ db: s.db, writeRefusal: () => restoring });
  const c = await call(CHANNELS.HISTORY.COMMIT, { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping, planHash: 'x' });
  assert.equal(c.code, 'E_RESTORE_IN_PROGRESS');
  assert.equal((await call(CHANNELS.HISTORY.UNDO, { importId: 'abc' })).code, 'E_RESTORE_IN_PROGRESS');
  assert.ok(Array.isArray((await call(CHANNELS.HISTORY.INSPECT, { path: s.path })).columns), 'reads still answer');
});

test('U3: main re-validates the path: relative, NUL, not a spreadsheet, inside userData', async () => {
  const s = scenario();
  const { call } = setup({ db: s.db });
  const inside = path.join(USER_DATA, 'files', 'x.csv');
  fs.mkdirSync(path.dirname(inside), { recursive: true });
  fs.writeFileSync(inside, 'Date,Followers\n2025-01-01,1\n');
  for (const [p, code] of [
    ['relative.csv', 'E_BAD_ARGS'], [`${s.path}\0.csv`, 'E_BAD_ARGS'], [123, 'E_BAD_ARGS'], [null, 'E_BAD_ARGS'],
    ['/etc/passwd', 'not-a-spreadsheet'], [inside, 'E_BAD_ARGS'], [path.join(USER_DATA, '..', 'userData', 'files', 'x.csv'), 'E_BAD_ARGS'],
  ]) {
    const out = await call(CHANNELS.HISTORY.INSPECT, { path: p });
    assert.deepEqual([out.ok, out.code], [false, code], String(p));
  }
  // A renderer-sent buffer is ignored: only the path is read.
  const buf = await call(CHANNELS.HISTORY.INSPECT, { buffer: Buffer.from('Date\n2025-01-01') });
  assert.equal(buf.code, 'E_BAD_ARGS');
});

test('U3: a dropped file that is gone, unreadable or a folder answers its own code, never E_INTERNAL', async () => {
  const s = scenario();
  const { call } = setup({ db: s.db });
  const gone = path.join(DROPS, 'nope.csv');
  const locked = file('locked.csv', ['Date,Followers', '2025-01-01,1']);
  fs.chmodSync(locked, 0o000);
  const folder = path.join(DROPS, `${n}-folder.csv`);
  fs.mkdirSync(folder);
  try {
    const args = { accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
    for (const [p, code] of [[gone, 'file-missing'], [locked, 'file-unreadable'], [folder, 'not-a-spreadsheet']]) {
      for (const [ch, payload] of [[CHANNELS.HISTORY.INSPECT, { path: p }], [CHANNELS.HISTORY.PREVIEW, { ...args, path: p }],
        [CHANNELS.HISTORY.COMMIT, { ...args, path: p, planHash: 'abc' }]]) {
        const out = await call(ch, payload);
        assert.deepEqual([out.ok, out.code], [false, code], `${ch} ${path.basename(p)}`);
        assert.ok(!out.error.includes(DROPS), 'the path is never echoed');
      }
    }
  } finally {
    fs.chmodSync(locked, 0o600);
  }
});

test('U3: a file removed between the path check and the engine read still answers file-missing', async () => {
  const s = scenario();
  const ipc = fakeIpc();
  const engine = { inspect: () => { const e = new Error(`ENOENT: no such file or directory, stat '${s.path}'`); e.code = 'ENOENT'; throw e; } };
  registerHistoryHandlers({ ipcMain: ipc.ipcMain, CHANNELS, validateSender: () => {},
    deps: { engine, db: s.db, userDataDir: USER_DATA, ownerToolReaderRefusal: () => null, editionStatus: () => ({ role: 'writer' }) } });
  const out = await ipc.handle.get(CHANNELS.HISTORY.INSPECT)({}, { path: s.path });
  assert.deepEqual([out.ok, out.code], [false, 'file-missing']);
  assert.ok(!out.error.includes(s.path));
});

test('U3: undo-preview of a 365-day import counts every day, not the 200-row list', async () => {
  const db = fresh();
  const { call } = setup({ db });
  const lines = ['Date,Followers'];
  for (let i = 0; i < 365; i++) lines.push(`${new Date(Date.UTC(2024, 0, 1) + i * 864e5).toISOString().slice(0, 10)},${1000 + i}`);
  const p = file('year.csv', lines);
  const args = { path: p, accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } };
  const pre = await call(CHANNELS.HISTORY.PREVIEW, args);
  const c = await call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  assert.equal(c.added, 365, JSON.stringify(c));
  const notes = count(db, `SELECT COUNT(*) AS c FROM import_batch_rows WHERE batch_id = '${c.importId}' AND table_name = 'journal_notes'`);
  const up = await call(CHANNELS.HISTORY.UNDO_PREVIEW, { importId: c.importId });
  assert.equal(up.ok, true);
  assert.equal(up.rows.length, 200, 'the row list stops at 200');
  assert.equal(up.plan.planTruncated, true);
  assert.equal(up.plan.daysRemoved, 365, 'every imported day goes');
  assert.equal(up.plan.notesRemoved, notes);
  assert.equal(up.plan.notesStay, 0);
  assert.equal(up.plan.removed, 365 + notes);
  assert.equal(importedDays(db), 365, 'undo-preview changes nothing');
});

test('U3: undo-preview is refused during a restore or on a read-only DB and never touches the DB', async () => {
  const s = scenario();
  let refusal = null;
  const { call } = setup({ db: s.db, writeRefusal: () => refusal });
  const args = { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const pre = await call(CHANNELS.HISTORY.PREVIEW, args);
  const c = await call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  let statements = 0;
  const orig = s.db.prepare;
  s.db.prepare = function (...a) { statements += 1; return orig.apply(this, a); };
  try {
    for (const code of ['E_RESTORE_IN_PROGRESS', 'E_DB_READ_ONLY']) {
      refusal = { ok: false, code, error: 'not now' };
      const up = await call(CHANNELS.HISTORY.UNDO_PREVIEW, { importId: c.importId });
      assert.deepEqual([up.ok, up.code], [false, code]);
    }
    assert.equal(statements, 0, 'no statement ran');
  } finally {
    s.db.prepare = orig;
  }
  refusal = null;
  const reader = setup({ db: s.db, role: 'reader', guard: () => { throw new Error('the guard must not run on undo-preview'); } });
  assert.equal((await reader.call(CHANNELS.HISTORY.UNDO_PREVIEW, { importId: c.importId })).ok, true, 'a reader may look');
});

test('U3: undo-preview and undo answer import-not-found for an unknown id or a non-history batch', async () => {
  const db = fresh();
  const { call } = setup({ db });
  const M = require('../electron/v2/write-models/import-mappings');
  const other = M.createBatch({ kind: 'csv', accountId: 'a1', platformKey: 'instagram', fileSha: 'f'.repeat(64), sourceName: 'x.csv' }, { db });
  for (const id of ['nope', other.id]) {
    for (const ch of [CHANNELS.HISTORY.UNDO_PREVIEW, CHANNELS.HISTORY.UNDO]) {
      const out = await call(ch, { importId: id });
      assert.deepEqual([out.ok, out.code], [false, 'import-not-found'], `${ch} ${id}`);
    }
  }
});

test('U3: list.canImport follows the side-effect-free reader check when the edition host is not built', async () => {
  const db = fresh();
  assert.equal((await setup({ db, role: null }).call(CHANNELS.HISTORY.LIST, {})).canImport, true);
  assert.equal((await setup({ db, role: null, isReaderMac: () => true }).call(CHANNELS.HISTORY.LIST, {})).canImport, false);
  assert.equal((await setup({ db, role: null, isReaderMac: () => { throw new Error('x'); } }).call(CHANNELS.HISTORY.LIST, {})).canImport, false, 'a check that throws reads as a reader');
});

test('U3: engine error codes pass through verbatim with their extras (malformed-quote + line)', async () => {
  fresh();
  const { call } = setup({ db: getDb() });
  const p = file('bad.csv', ['Date,Followers', '2025-01-01,"100', '2025-01-02,110', '2025-01-03,120']);
  const out = await call(CHANNELS.HISTORY.INSPECT, { path: p });
  assert.deepEqual([out.ok, out.code, out.line], [false, 'malformed-quote', 2]);
  assert.match(out.error, /line 2/);
  const sep = await call(CHANNELS.HISTORY.INSPECT, { path: p, separator: 'x' });
  assert.deepEqual([sep.ok, sep.code], [false, 'bad-separator']);
});

test('U3: bad arguments never throw; a foreign frame is refused on every channel', async () => {
  const { ipc, call } = setup({ db: fresh() });
  for (const ch of Object.values(CHANNELS.HISTORY)) {
    for (const payload of [undefined, null, 5, 'x', [], { importId: 7 }, { mapping: [] }, { accountId: {}, platformKey: 'BAD KEY' }]) {
      const out = await call(ch, payload);
      assert.ok(out && typeof out === 'object', ch);
      if (out.ok === false) assert.equal(typeof out.code, 'string', ch);
    }
  }
  const foreign = setup({ db: getDb(), sender: () => { throw new Error('Blocked IPC'); } });
  for (const ch of Object.values(CHANNELS.HISTORY)) {
    const out = await foreign.call(ch, { path: '/x.csv' });
    assert.deepEqual([out.ok, out.code], [false, 'E_SENDER'], ch);
  }
  assert.ok(ipc.handle.size >= 6);
});

test('U3 (critic M1): a reader Mac whose live role is not known yet answers canImport:false, like commit', async () => {
  const s = scenario();
  const ud = path.join(TEST_BASE, `ud-reader-${n}`);
  fs.mkdirSync(ud, { recursive: true });
  fs.writeFileSync(path.join(ud, 'edition-last-role.json'), JSON.stringify({ role: 'reader' }));
  // main's wiring: no isReaderMac; host booting / offline answers role 'off'.
  const r = setup({ db: s.db, role: 'off', guard: READER_GUARD, userDataDir: ud });
  const list = await r.call(CHANNELS.HISTORY.LIST, {});
  assert.deepEqual([list.ok, list.canImport], [true, false]);
  const pre = await r.call(CHANNELS.HISTORY.PREVIEW, { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping });
  const cm = await r.call(CHANNELS.HISTORY.COMMIT, { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping, planHash: pre.planHash });
  assert.deepEqual([cm.ok, cm.code], [false, 'reader-mac'], 'list and commit agree');
  // A confirmed live writer role wins over the remembered file; a writer file reads as a writer.
  assert.equal((await setup({ db: s.db, role: 'writer', userDataDir: ud }).call(CHANNELS.HISTORY.LIST, {})).canImport, true);
  fs.writeFileSync(path.join(ud, 'edition-last-role.json'), JSON.stringify({ role: 'writer' }));
  assert.equal((await setup({ db: s.db, role: 'off', userDataDir: ud }).call(CHANNELS.HISTORY.LIST, {})).canImport, true);
  // The list read never wrote the role file (no local-edit side effect).
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ud, 'edition-last-role.json'), 'utf8')), { role: 'writer' });
});

test('U3 (critic L2): undo of an import with a corrected day answers undo-corrected with days; nothing changes', async () => {
  const s = scenario();
  const { call } = setup({ db: s.db });
  const args = { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const pre = await call(CHANNELS.HISTORY.PREVIEW, args);
  const c = await call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  assert.equal(c.ok, true, JSON.stringify(c));
  s.db.prepare(`INSERT INTO corrections (kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, created_at)
                VALUES ('value', 'a1', 'instagram', 'followers', '2025-03-12', 1020, 1025, ?)`).run(NOW);
  const up = await call(CHANNELS.HISTORY.UNDO_PREVIEW, { importId: c.importId });
  assert.deepEqual([up.ok, up.plan.corrected, up.plan.willRefuse, up.plan.removed], [true, ['2025-03-12'], true, 0]);
  const before = importedDays(s.db);
  const u = await call(CHANNELS.HISTORY.UNDO, { importId: c.importId });
  assert.deepEqual([u.ok, u.code, u.days], [false, 'undo-corrected', ['2025-03-12']], JSON.stringify(u));
  assert.equal(u.blockedBy, undefined, 'not rewritten as undo-blocked');
  assert.equal(importedDays(s.db), before, 'nothing was deleted');
  const b = s.db.prepare('SELECT undone_at, partial_undo_at FROM import_batches WHERE id = ?').get(c.importId);
  assert.deepEqual([b.undone_at, b.partial_undo_at], [null, null]);
});

test('U3 (critic L2): a file whose days are all after capture started answers nothing-to-import; no batch', async () => {
  const db = fresh();
  capture(db, '2025-03-19', 999);
  const p = file('late.csv', ['Date,Followers', '2025-03-20,1100', '2025-03-21,1110']);
  const { call } = setup({ db });
  const args = { path: p, accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } };
  const pre = await call(CHANNELS.HISTORY.PREVIEW, args);
  const c = pre.ok === false ? pre : await call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  assert.deepEqual([c.ok, c.code], [false, 'nothing-to-import'], JSON.stringify(c));
  assert.equal(typeof c.error, 'string');
  assert.equal(importedDays(db), 0);
  assert.equal(count(db, 'SELECT COUNT(*) AS c FROM import_batches'), 0);
});

test('U3 (critic L3): the engine opens the realpath that was checked, not a symlink name', async () => {
  const db = fresh();
  const target = file('target.csv', ['Date,Followers', '2025-01-01,1']);
  const link = path.join(DROPS, `${n}-link.csv`);
  fs.symlinkSync(target, link);
  const seen = [];
  const ipc = fakeIpc();
  registerHistoryHandlers({ ipcMain: ipc.ipcMain, CHANNELS, validateSender: () => {},
    deps: { engine: { inspect: (a) => { seen.push(a.path); return { columns: [] }; } }, db, userDataDir: USER_DATA,
      ownerToolReaderRefusal: () => null, editionStatus: () => ({ role: 'writer' }) } });
  const out = await ipc.handle.get(CHANNELS.HISTORY.INSPECT)({}, { path: link });
  assert.equal(out.ok, true);
  assert.deepEqual(seen, [fs.realpathSync.native(target)]);
  // A link that points into the app's own data folder is refused.
  const inside = path.join(USER_DATA, 'files', 'y.csv');
  fs.mkdirSync(path.dirname(inside), { recursive: true });
  fs.writeFileSync(inside, 'Date\n2025-01-01\n');
  const sneaky = path.join(DROPS, `${n}-sneaky.csv`);
  fs.symlinkSync(inside, sneaky);
  const r = await ipc.handle.get(CHANNELS.HISTORY.INSPECT)({}, { path: sneaky });
  assert.deepEqual([r.ok, r.code], [false, 'E_BAD_ARGS']);
});

test('U3 (critic M1): preview is refused during a restore or on a read-only DB and runs no statement; readers still preview', async () => {
  const s = scenario();
  let refusal = null;
  const { call } = setup({ db: s.db, writeRefusal: () => refusal });
  const args = { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  let statements = 0;
  const orig = s.db.prepare;
  s.db.prepare = function (...a) { statements += 1; return orig.apply(this, a); };
  try {
    for (const code of ['E_RESTORE_IN_PROGRESS', 'E_DB_READ_ONLY']) {
      refusal = { ok: false, code, error: 'not now' };
      const pre = await call(CHANNELS.HISTORY.PREVIEW, args);
      assert.deepEqual([pre.ok, pre.code], [false, code]);
    }
    assert.equal(statements, 0, 'no statement ran');
    // A writeRefusal that throws refuses as read-only, never E_INTERNAL.
    const thrower = setup({ db: s.db, writeRefusal: () => { throw new Error('boom'); } });
    assert.equal((await thrower.call(CHANNELS.HISTORY.PREVIEW, args)).code, 'E_DB_READ_ONLY');
    assert.equal(statements, 0);
  } finally {
    s.db.prepare = orig;
  }
  // A reader previews a NEW file: it answers, and no batch row is left behind.
  const r = setup({ db: s.db, role: 'reader', guard: READER_GUARD });
  const pre = await r.call(CHANNELS.HISTORY.PREVIEW, args);
  assert.deepEqual([pre.ok, pre.existing], [true, false], JSON.stringify(pre));
  assert.equal(count(s.db, 'SELECT COUNT(*) AS c FROM import_batches'), 0);
  assert.equal(importedDays(s.db), 0);
});

test('U3 (critic M2): a different letter case of the userData folder is still refused on a case-insensitive disk', async (t) => {
  const s = scenario();
  const ud = path.join(TEST_BASE, `UserDataX-${n}`);
  fs.mkdirSync(path.join(ud, 'files'), { recursive: true });
  fs.writeFileSync(path.join(ud, 'files', 'x.csv'), 'Date,Followers\n2025-01-01,1\n');
  const { call } = setup({ db: s.db, userDataDir: ud });
  const exact = await call(CHANNELS.HISTORY.INSPECT, { path: path.join(ud, 'files', 'x.csv') });
  assert.deepEqual([exact.ok, exact.code], [false, 'E_BAD_ARGS']);
  const variant = path.join(path.dirname(ud), path.basename(ud).toLowerCase(), 'FILES', 'X.csv');
  if (!fs.existsSync(variant)) { t.skip('case-sensitive file system'); return; }
  for (const ch of [CHANNELS.HISTORY.INSPECT, CHANNELS.HISTORY.PREVIEW]) {
    const out = await call(ch, { path: variant, accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } });
    assert.deepEqual([out.ok, out.code], [false, 'E_BAD_ARGS'], ch);
    assert.equal(out.rowsSample, undefined, 'nothing from the file is echoed');
  }
  // userData itself given in another case is the same folder too.
  const r2 = setup({ db: s.db, userDataDir: ud.toUpperCase() });
  if (fs.existsSync(ud.toUpperCase())) {
    assert.equal((await r2.call(CHANNELS.HISTORY.INSPECT, { path: path.join(ud, 'files', 'x.csv') })).code, 'E_BAD_ARGS');
  }
});

test('U3 (critic L2): options pass through preview and commit: date-format-needed, then dateFormat lands with the same planHash', async () => {
  const db = fresh();
  const p = file('ambiguous.csv', ['Date,Followers', '03/04/2025,100', '04/04/2025,110', '05/04/2025,120']);
  const { call } = setup({ db });
  const args = { path: p, accountId: 'a1', platformKey: 'instagram', mapping: { Date: 'date', Followers: 'followers' } };
  const ask = await call(CHANNELS.HISTORY.PREVIEW, args);
  assert.deepEqual([ask.ok, ask.code], [false, 'date-format-needed'], JSON.stringify(ask));
  const withOpts = { ...args, options: { dateFormat: 'DD/MM/YYYY' } };
  const pre = await call(CHANNELS.HISTORY.PREVIEW, withOpts);
  assert.equal(pre.ok, true, JSON.stringify(pre));
  assert.equal(pre.dateFormat, 'DD/MM/YYYY');
  assert.ok(pre.counts.added > 0);
  // Commit without the options is a different plan; with them it lands exactly what was previewed.
  const wrong = await call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  assert.equal(wrong.ok, false);
  assert.equal(importedDays(db), 0);
  const c = await call(CHANNELS.HISTORY.COMMIT, { ...withOpts, planHash: pre.planHash });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.added, pre.counts.added);
  assert.equal(importedDays(db), pre.counts.added);
  const day = db.prepare("SELECT MIN(snapshot_date) AS d FROM daily_snapshots WHERE json_extract(payload_json, '$.source') = 'imported'").get().d;
  assert.equal(day, '2025-04-03', 'DD/MM/YYYY read 03/04 as April 3');
  // Bad option values are refused in main.
  for (const options of [{ dateFormat: 'x'.repeat(21) }, { colour: 'red' }, { decimal: 5 }, []]) {
    const out = await call(CHANNELS.HISTORY.PREVIEW, { ...args, options });
    assert.deepEqual([out.ok, out.code], [false, 'E_BAD_ARGS'], JSON.stringify(options));
  }
});

test('U3 (critic L3): undo-preview of an import already undone keeps unknown kept counts null, never 0', async () => {
  const s = scenario();
  const { call } = setup({ db: s.db });
  const args = { path: s.path, accountId: 'a1', platformKey: 'instagram', mapping: s.mapping };
  const pre = await call(CHANNELS.HISTORY.PREVIEW, args);
  const c = await call(CHANNELS.HISTORY.COMMIT, { ...args, planHash: pre.planHash });
  const u = await call(CHANNELS.HISTORY.UNDO, { importId: c.importId });
  assert.equal(u.ok, true, JSON.stringify(u));
  const up = await call(CHANNELS.HISTORY.UNDO_PREVIEW, { importId: c.importId });
  assert.equal(up.ok, true, JSON.stringify(up));
  assert.equal(up.alreadyUndone, true);
  assert.equal(up.plan.keptEdited, null);
  assert.equal(up.plan.keptCaptured, null);
  assert.equal(up.plan.removed, 0);
});
