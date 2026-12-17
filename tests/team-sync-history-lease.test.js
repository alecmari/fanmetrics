'use strict';

// Owner ruling 2026-10-19: imports are team work. A history import (and its
// undo) of a STREAMING account writes that service's partition rows, so with
// the team lock live it runs under that service's lease (team/service-lease-run:
// catch-up, write, publish, release), and a reader Mac (a streaming-capturer
// role; the server refuses viewers at acquire) may run it. One import names one
// platform key, so it takes exactly one lock and never two at once. Social
// imports keep the writer-only rule. Real engine and DB; the lease runner is a
// recording fake (its own behaviour is pinned in team-sync-service-lease-run).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-hist-lease-'));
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
const { registerHistoryHandlers } = require('../electron/ipc/history-handlers');

const NOW = '2026-10-01T12:00:00.000Z';
let n = 0;
function fresh() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `h-${n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('a1', 'Delia', NOW, NOW);
  for (const k of ['spotify', 'instagram']) {
    db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?,?,?,?,?)').run('a1', k, k, NOW, NOW);
  }
  return db;
}
function file(name, lines) {
  const p = path.join(DROPS, `${n}-${name}`);
  fs.writeFileSync(p, lines.join('\n'));
  return p;
}
const imported = (db, k) => db.prepare("SELECT COUNT(*) c FROM daily_snapshots WHERE platform_key = ? AND json_extract(payload_json, '$.source') = 'imported'").get(k).c;
const READER_GUARD = () => ({ ok: false, code: 'E_READER_READ_ONLY', error: 'reader' });

function fakeRun({ answer = null } = {}) {
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const run = async ({ service, accountId, label, commit }) => {
    calls.push({ service, accountId, label });
    if (answer) return answer;
    inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      const value = await commit();
      return { ok: true, team: true, value, shared: true };
    } finally { inFlight -= 1; }
  };
  return { run, calls, max: () => maxInFlight };
}

function setup({ db, role = 'reader', guard = READER_GUARD, run, leased = (k) => k === 'spotify' }) {
  const handle = new Map();
  registerHistoryHandlers({
    ipcMain: { handle: (ch, fn) => handle.set(ch, fn), on: () => {} }, CHANNELS, validateSender: () => {},
    deps: {
      writeRefusal: () => null, ownerToolReaderRefusal: guard,
      editionStatus: () => ({ role, writerLabel: 'Boss Mac' }), db, userDataDir: USER_DATA,
      isReaderMac: () => role === 'reader',
      serviceLeaseRequiredFor: leased, runUnderServiceLease: run,
    },
  });
  const ev = { senderFrame: {}, sender: {} };
  return (ch, payload) => handle.get(ch)(ev, payload);
}

function spotifyFile() {
  return file('delia_spotify.csv', ['Date,Followers', '2025-03-10,100', '2025-03-11,110', '2025-03-12,120']);
}
const MAPPING = { Date: 'date', Followers: 'followers' };

test.after(() => { closeDatabase(); fs.rmSync(TEST_BASE, { recursive: true, force: true }); });

test('reader Mac + streaming account: the import runs under that one service lease and lands; the answer says it was shared', async () => {
  const db = fresh();
  const f = fakeRun();
  const call = setup({ db, run: f.run });
  const p = spotifyFile();
  const list = await call(CHANNELS.HISTORY.LIST, { accountId: 'a1', platformKey: 'spotify' });
  assert.equal(list.canImport, true, 'a teammate may import a streaming account');
  const pre = await call(CHANNELS.HISTORY.PREVIEW, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING });
  assert.equal(pre.ok, true, JSON.stringify(pre));
  const c = await call(CHANNELS.HISTORY.COMMIT, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING, planHash: pre.planHash });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.shared, true);
  assert.deepEqual(f.calls, [{ service: 'spotify', accountId: 'a1', label: 'history import' }]);
  assert.equal(f.max(), 1, 'one lock at a time');
  assert.equal(imported(db, 'spotify'), pre.counts.added);
  // Undo is a write of the same partition: the same one lease.
  const u = await call(CHANNELS.HISTORY.UNDO, { importId: c.importId });
  assert.notEqual(u && u.ok, false, JSON.stringify(u));
  assert.deepEqual(f.calls[1], { service: 'spotify', accountId: 'a1', label: 'import undo' });
  assert.equal(imported(db, 'spotify'), 0);
});

test('reader Mac + social account: still writer-only; no lease is asked for', async () => {
  const db = fresh();
  const f = fakeRun();
  const call = setup({ db, run: f.run });
  const p = file('delia_instagram.csv', ['Date,Followers', '2025-03-10,100']);
  const pre = await call(CHANNELS.HISTORY.PREVIEW, { path: p, accountId: 'a1', platformKey: 'instagram', mapping: MAPPING });
  const c = await call(CHANNELS.HISTORY.COMMIT, { path: p, accountId: 'a1', platformKey: 'instagram', mapping: MAPPING, planHash: pre.planHash });
  assert.equal(c.ok, false);
  assert.equal(c.code, 'reader-mac');
  assert.deepEqual(f.calls, []);
  assert.equal(imported(db, 'instagram'), 0);
});

test('a refused lease (a teammate holds it) writes nothing and answers in words', async () => {
  const db = fresh();
  const f = fakeRun({ answer: { ok: false, team: true, code: 'E_LEASE_HELD', error: 'Zoe is capturing Spotify right now.', holder: { user: 'Zoe' } } });
  const call = setup({ db, run: f.run });
  const p = spotifyFile();
  const pre = await call(CHANNELS.HISTORY.PREVIEW, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING });
  const c = await call(CHANNELS.HISTORY.COMMIT, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING, planHash: pre.planHash });
  assert.deepEqual([c.ok, c.code, c.error, c.holder && c.holder.user], [false, 'E_LEASE_HELD', 'Zoe is capturing Spotify right now.', 'Zoe']);
  assert.equal(imported(db, 'spotify'), 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM import_batches').get().c, 0);
});

test('the engine\'s own refusals keep their code under the lease (already imported)', async () => {
  const db = fresh();
  const f = fakeRun();
  const call = setup({ db, run: f.run });
  const p = spotifyFile();
  const pre = await call(CHANNELS.HISTORY.PREVIEW, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING });
  const c1 = await call(CHANNELS.HISTORY.COMMIT, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING, planHash: pre.planHash });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const pre2 = await call(CHANNELS.HISTORY.PREVIEW, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING });
  const c2 = await call(CHANNELS.HISTORY.COMMIT, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING, planHash: pre2.planHash });
  assert.deepEqual([c2.ok, c2.code, c2.importId], [false, 'already-imported', c1.importId]);
  assert.equal('shared' in c2, false, 'a refusal is not "shared"');
});

test('flag off (no lease required): a writer imports exactly as before; a reader is refused', async () => {
  const db = fresh();
  const f = fakeRun();
  const w = setup({ db, role: 'writer', guard: () => null, run: f.run, leased: () => false });
  const p = spotifyFile();
  const pre = await w(CHANNELS.HISTORY.PREVIEW, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING });
  const c = await w(CHANNELS.HISTORY.COMMIT, { path: p, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING, planHash: pre.planHash });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal('shared' in c, false);
  assert.deepEqual(f.calls, []);
  const r = setup({ db: fresh(), run: f.run, leased: () => false });
  const p2 = spotifyFile();
  const pre2 = await r(CHANNELS.HISTORY.PREVIEW, { path: p2, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING });
  const c2 = await r(CHANNELS.HISTORY.COMMIT, { path: p2, accountId: 'a1', platformKey: 'spotify', mapping: MAPPING, planHash: pre2.planHash });
  assert.equal(c2.code, 'reader-mac');
});

test('the engine refuses a reader on its own unless the handler is inside the lease (teamLease)', () => {
  const engine = require('../electron/v2/import/history');
  const db = fresh();
  assert.throws(() => engine.commitHistory({ path: spotifyFile(), accountId: 'a1', platformKey: 'spotify', mapping: MAPPING }, { role: 'reader', db }), (e) => e.code === 'reader-mac');
});
