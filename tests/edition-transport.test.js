'use strict';

// PLAN-SYNC-1.7 U6 / U7b / U8 / U10: edition transport over a FAKE relay
// (tests/helpers/fake-edition-relay.js, 0010 semantics, no network).
//
// A copy of the clone fixture is the writer. The publisher builds, uploads,
// signs and commits; the receiver polls, downloads, verifies and applies into a
// fresh reader DB. Covered: writer -> reader parity on read models; tampered
// bytes, a wrong signer and an inactive writer are refused with the last good
// data kept; a non-writer never publishes; an interrupted upload resumes with
// its journalled bytes; unchanged data publishes nothing; prune deletes old
// objects; covers round-trip (and are not re-uploaded); the 45 MB refusal; the
// debounce; heartbeat timing and paused/offline detection with fake timers.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('edition-transport');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { signEdition, verifyEdition } = require('../electron/v2/sync/edition-signature');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
const { createEditionHeartbeat, stateOf } = require('../electron/v2/sync/edition-heartbeat');
const { classifyHttpFailure, RELAY_CODES } = require('../electron/v2/sync/edition-relay');
const { createEditionSyncService, observationDrainEnabled, roleOf } = require('../electron/v2/sync/edition-sync-service');
const coverProtocol = require('../electron/cover-protocol');

// ---- pure units (no fixture needed) ------------------------------------------------

test('signature: signs exact bytes; another key or one flipped byte does not verify', () => {
  const a = generateDeviceKeys('a');
  const b = generateDeviceKeys('b');
  const bytes = crypto.randomBytes(4096);
  const sig = signEdition(bytes, a.signPrivPkcs8);
  assert.equal(Buffer.from(sig, 'base64').length, 64);
  assert.equal(verifyEdition(bytes, sig, a.signPub), true);
  assert.equal(verifyEdition(bytes, sig, b.signPub), false);
  const flipped = Buffer.from(bytes); flipped[7] ^= 1;
  assert.equal(verifyEdition(flipped, sig, a.signPub), false);
  assert.equal(verifyEdition(bytes, signEdition(bytes, b.signPrivPkcs8), a.signPub), false);
});

test('relay failure classification: paused vs offline vs server refusal', () => {
  assert.equal(classifyHttpFailure(540, '').code, RELAY_CODES.PAUSED);
  assert.equal(classifyHttpFailure(503, '{"message":"Project paused"}').code, RELAY_CODES.PAUSED);
  assert.equal(classifyHttpFailure(503, 'upstream connect error').code, RELAY_CODES.HTTP);
  assert.equal(classifyHttpFailure(400, '{"message":"edition_commit refused: E_EDITION_SEQ_STALE -- seq 1 < 2"}').code, 'E_EDITION_SEQ_STALE');
  assert.equal(classifyHttpFailure(404, '').code, RELAY_CODES.NOT_FOUND);
  assert.equal(stateOf({ code: RELAY_CODES.PAUSED }), 'paused');
  assert.equal(stateOf({ code: RELAY_CODES.OFFLINE }), 'offline');
  assert.equal(stateOf({ code: 'E_DEVICE_NOT_ACTIVE' }), 'not_member');
});

test('heartbeat: beats at launch and every 6 h (fake timers), detects paused and offline', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-09-30T00:00:00Z') });
  const relay = createFakeEditionRelay({ devices: { i1: { id: 'd1', publicKey: 'x', writer: false } } });
  const states = [];
  const hb = createEditionHeartbeat({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'i1' }),
    onStatus: (s) => states.push(s.state),
  });
  const touches = () => relay.calls.filter((c) => c === 'rpc:device_touch').length;
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  hb.start();
  await flush();
  assert.equal(touches(), 1, 'one beat at launch');
  assert.equal(hb.status().state, 'ok');
  assert.equal(hb.status().evidenceWriter, false);
  t.mock.timers.tick(6 * 60 * 60 * 1000 - 1);
  await flush();
  assert.equal(touches(), 1, 'nothing before 6 h');
  t.mock.timers.tick(1);
  await flush();
  assert.equal(touches(), 2, 'second beat at 6 h');
  relay.paused = true;
  t.mock.timers.tick(6 * 60 * 60 * 1000);
  await flush();
  assert.equal(hb.status().state, 'paused');
  assert.equal(hb.status().code, RELAY_CODES.PAUSED);
  relay.paused = false; relay.offline = true;
  t.mock.timers.tick(6 * 60 * 60 * 1000);
  await flush();
  assert.equal(hb.status().state, 'offline');
  relay.offline = false;
  await hb.beat();
  assert.equal(hb.status().state, 'ok');
  assert.ok(hb.status().lastOkAt);
  hb.stop();
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  await flush();
  assert.equal(touches(), 5, 'stopped: no more beats');
  assert.deepEqual(states, ['ok', 'ok', 'paused', 'offline', 'ok']);
  // signed out: nothing is called
  const hb2 = createEditionHeartbeat({ relay, getContext: async () => ({ signedIn: false }) });
  assert.equal((await hb2.beat()).state, 'signed_out');
  assert.equal(touches(), 5);
});

test('publisher debounce: 2 min of quiet, bursts coalesce, at most every 30 min', async () => {
  let t = 0;
  const queue = [];
  const clock = {
    now: () => t,
    setTimeout: (fn, ms) => { const h = { at: t + ms, fn, unref() {} }; queue.push(h); return h; },
    clearTimeout: (h) => { const i = queue.indexOf(h); if (i >= 0) queue.splice(i, 1); },
  };
  const advance = async (ms) => {
    t += ms;
    for (;;) {
      queue.sort((a, b) => a.at - b.at);
      if (!queue.length || queue[0].at > t) break;
      queue.shift().fn();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
  };
  let cycles = 0;
  const pub = createEditionPublisher({
    relay: createFakeEditionRelay(),
    getContext: async () => { cycles += 1; return { signedIn: false }; },
    workDir: path.join(BASE, 'debounce'),
    clock,
  });
  pub.notifyChange();
  await advance(60 * 1000);
  pub.notifyChange(); // burst: restarts the quiet period
  await advance(119 * 1000);
  assert.equal(cycles, 0, 'no publish before 2 min of quiet');
  await advance(1000);
  assert.equal(cycles, 1, 'one publish for the burst');
  pub.stop();

  // Spacing: after a real (non-skipped) publish, the next is no sooner than 30 min later.
  const relay2 = createFakeEditionRelay({ devices: { w: { id: 'dw', publicKey: 'x', writer: true } } });
  let real = 0;
  const pub2 = createEditionPublisher({
    relay: relay2,
    getContext: async () => { real += 1; return { signedIn: true, orgId: relay2.orgId, installId: 'w', isWriter: true }; },
    listPartitions: () => ['org'],
    buildEdition: () => null,
    workDir: path.join(BASE, 'debounce2'),
    clock,
  });
  const r = await pub2.publishNow();
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.unchanged, ['org']);
  pub2.notifyChange();
  await advance(2 * 60 * 1000);
  assert.equal(real, 1, 'quiet period over, but 30 min since the last publish have not passed');
  await advance(28 * 60 * 1000 - 1);
  assert.equal(real, 1);
  await advance(1);
  assert.equal(real, 2, 'publishes at the 30-minute mark');
  pub2.stop();
});

test('observation drain is off for an editions org unless turned back on; roles', () => {
  assert.equal(observationDrainEnabled({}), false);
  assert.equal(observationDrainEnabled(null), false);
  assert.equal(observationDrainEnabled({ editionSync: false }), false);
  assert.equal(observationDrainEnabled({ editionSync: true }), false);
  assert.equal(observationDrainEnabled({ observationDrain: true }), true);
  assert.equal(observationDrainEnabled({ editionSync: true, observationDrain: true }), true);
  assert.equal(roleOf({ signedIn: true, orgId: 'o', installId: 'i', isWriter: true }), 'writer');
  assert.equal(roleOf({ signedIn: true, orgId: 'o', installId: 'i', isWriter: false }), 'reader');
  assert.equal(roleOf({ signedIn: false }), 'off');
});

test('publisher onPublished fires after a background (debounced) publish, not after publishNow', async () => {
  let t = 0;
  const queue = [];
  const clock = {
    now: () => t,
    setTimeout: (fn, ms) => { const h = { at: t + ms, fn, unref() {} }; queue.push(h); return h; },
    clearTimeout: (h) => { const i = queue.indexOf(h); if (i >= 0) queue.splice(i, 1); },
  };
  const got = [];
  const pub = createEditionPublisher({
    relay: createFakeEditionRelay(),
    getContext: async () => ({ signedIn: false }),
    workDir: path.join(BASE, 'onpublished'),
    clock,
    onPublished: (r) => got.push(r.status),
  });
  await pub.publishNow();
  assert.deepEqual(got, [], 'a direct press answers its caller; no callback');
  pub.notifyChange();
  t += 2 * 60 * 1000;
  queue.shift().fn();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(got, ['skipped']);
  pub.stop();
});

// ---- end to end over the clone fixture -------------------------------------------------

if (!HAVE_CLONE_FIXTURE) {
  test('edition transport end to end (clone fixture)', { skip: CLONE_FIXTURE_SKIP }, () => {});
  return;
}

const { bootstrap, closeDatabase, getDb } = require('../electron/v2/db/index');
const reg = require('../electron/v2/sync/edition-tables');
const build = require('../electron/v2/sync/edition-build');

const NOW = '2026-09-28T18:00:00.000Z';
const WRITER = path.join(BASE, 'writer.sqlite');
const READER = path.join(BASE, 'reader.sqlite');
const W_USER = path.join(BASE, 'writer-userdata');
const R_USER = path.join(BASE, 'reader-userdata');

for (const suffix of ['', '-wal', '-shm']) {
  if (fs.existsSync(CLONE_FIXTURE + suffix)) fs.copyFileSync(CLONE_FIXTURE + suffix, WRITER + suffix);
}
bootstrap(WRITER);
closeDatabase();
bootstrap(READER);
closeDatabase();

function writerRoster() {
  const db = new DatabaseSync(WRITER, { readOnly: true });
  try {
    return { accounts: db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY id').all().map((a) => ({ id: a.id, name: a.name, platforms: {} })), revision: 1 };
  } finally { db.close(); }
}
const ACCOUNTS = writerRoster();
const ARTIST_IDS = ACCOUNTS.accounts.map((a) => a.id);
const SMALL = '5e92973e-6893-41d2-92bf-581659f7343e';

const writerKeys = generateDeviceKeys('owner mac');
const readerKeys = generateDeviceKeys('boss mini');
const strangerKeys = generateDeviceKeys('stranger');
const relay = createFakeEditionRelay({
  devices: {
    'install-writer': { id: 'dev-writer', publicKey: writerKeys.signPub, writer: true },
    'install-reader': { id: 'dev-reader', publicKey: readerKeys.signPub, writer: false },
  },
});

function withWriter(fn) {
  const db = new DatabaseSync(WRITER);
  try { return fn(db); } finally { db.close(); }
}
let writerRo = null;
function writerReadDb() {
  if (!writerRo) writerRo = new DatabaseSync(WRITER, { readOnly: true });
  return writerRo;
}

function makePublisher(ctx, extra = {}) {
  return createEditionPublisher({
    relay,
    getContext: async () => ctx,
    getSigningKey: async () => writerKeys.signPrivPkcs8,
    sourceDbPath: WRITER,
    recordBuilt: (r) => withWriter((db) => build.recordBuiltEdition(db, r)),
    workDir: path.join(BASE, 'pub'),
    getAccounts: () => ACCOUNTS,
    getSettings: () => ({ workspaceName: 'Transport' }),
    getWriterDb: writerReadDb,
    userDataDir: W_USER,
    ...extra,
  });
}
const WRITER_CTX = { signedIn: true, orgId: relay.orgId, installId: 'install-writer', isWriter: true };
const publisher = makePublisher(WRITER_CTX);

let readerDb = null;
function openReader() {
  if (!readerDb) { closeDatabase(); readerDb = bootstrap(READER); }
  return readerDb;
}
function closeReader() { if (readerDb) { closeDatabase(); readerDb = null; } }
const receiver = createEditionReceiver({
  relay,
  getContext: async () => ({ signedIn: true, orgId: relay.orgId }),
  getDb: openReader,
  statePath: path.join(R_USER, 'edition-reader-state.json'),
  userDataDir: R_USER,
});

function snapshot(db) {
  const out = {};
  for (const t of [...reg.TRAVEL_ARTIST, ...reg.TRAVEL_ORG, 'edition_reader_state', 'edition_collection_facts']) {
    if (build._internal.tableExists(db, 'main', t)) out[t] = build._internal.hashTable(db, 'main', t);
  }
  return out;
}
function bumpSmallArtist(n) {
  withWriter((db) => db.prepare(`UPDATE daily_snapshots SET followers = COALESCE(followers, 0) + ?
    WHERE rowid = (SELECT MIN(rowid) FROM daily_snapshots WHERE account_id = ?)`).run(n, SMALL));
}
const uploads = () => relay.calls.filter((c) => c === 'upload:editions').length;
const commits = () => relay.calls.filter((c) => c === 'rpc:edition_commit').length;

// A cover for one release of the small artist, cached on the writer only.
const COVER_KEY = (() => {
  const db = new DatabaseSync(WRITER, { readOnly: true });
  try {
    for (const r of db.prepare('SELECT payload_json FROM releases WHERE account_id = ? ORDER BY id').all(SMALL)) {
      try { const p = JSON.parse(r.payload_json); if (p && p.artworkUrl) return coverProtocol.coverKey(p.artworkUrl); } catch (_) { /* next */ }
    }
  } finally { db.close(); }
  return null;
})();
const COVER_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(2048)]);
fs.mkdirSync(path.join(W_USER, coverProtocol.SMALL_DIR), { recursive: true });
fs.writeFileSync(path.join(W_USER, coverProtocol.SMALL_DIR, `${COVER_KEY}.jpg`), COVER_BYTES);

test('a non-writer never publishes (client gate and server gate)', async () => {
  const before = relay.calls.length;
  const r1 = await makePublisher({ ...WRITER_CTX, installId: 'install-reader', isWriter: false }).publishNow();
  assert.equal(r1.status, 'skipped');
  assert.equal(r1.reason, 'not_writer');
  const r2 = await makePublisher({ signedIn: false }).publishNow();
  assert.equal(r2.reason, 'signed_out');
  assert.equal(relay.calls.length, before, 'no relay call at all');
  // The client believes it is the writer, the server disagrees: refused before any upload.
  const liar = makePublisher({ ...WRITER_CTX, installId: 'install-reader' }, { workDir: path.join(BASE, 'pub-liar') });
  const r3 = await liar.publishNow();
  assert.equal(r3.status, 'skipped');
  assert.equal(r3.reason, 'not_writer');
  assert.equal(uploads(), 0);
  assert.equal(relay.heads.size, 0);
  fs.rmSync(path.join(BASE, 'pub-liar'), { recursive: true, force: true });
  withWriter((db) => db.exec('DELETE FROM edition_writer_state'));
});

test('an edition over 45 MB (here: over a 1 KB ceiling) is refused and never uploaded', async () => {
  const tiny = makePublisher(WRITER_CTX, { maxBytes: 1024, workDir: path.join(BASE, 'pub-tiny') });
  const r = await tiny.publishNow();
  assert.equal(r.refused.length, ARTIST_IDS.length + 1);
  assert.ok(r.refused.every((x) => x.code === 'E_EDITION_TOO_LARGE'));
  assert.equal(relay.heads.size, 0);
  assert.equal(uploads(), 0);
  assert.equal(tiny.status().lastError.code, 'E_EDITION_TOO_LARGE');
});

test('an interrupted upload resumes with its journalled bytes', async () => {
  relay.failNext('upload:editions', 'E_RELAY_OFFLINE');
  const r1 = await publisher.publishNow();
  assert.equal(r1.status, 'partial');
  assert.equal(r1.failed.length, 1);
  assert.equal(r1.failed[0].code, 'E_RELAY_OFFLINE');
  const stuck = r1.failed[0].partition;
  assert.equal(r1.committed.length, ARTIST_IDS.length, 'the others committed');
  const pending = publisher.status().pending;
  assert.deepEqual(pending.map((p) => p.partition), [stuck]);
  assert.equal(pending[0].seq, 1);
  const r2 = await publisher.publishNow();
  assert.deepEqual(r2.resumed, [stuck]);
  assert.deepEqual(r2.committed, [stuck]);
  assert.equal(publisher.status().pending.length, 0);
  assert.equal(relay.heads.size, ARTIST_IDS.length + 1);
  for (const h of relay.heads.values()) {
    assert.equal(h.seq, 1);
    assert.ok(relay.objects.has(`editions/${h.object_path}`));
    assert.ok(verifyEdition(relay.objects.get(`editions/${h.object_path}`), h.signature, writerKeys.signPub));
    assert.deepEqual(Object.keys(h.manifest_meta).sort(), ['as_of', 'built_at', 'format', 'writer_head']);
  }
});

test('a commit that landed but was not recorded replays as a no-op on resume', async () => {
  // Simulate a crash after edition_commit: journal a fresh build by hand, commit it, do not record.
  bumpSmallArtist(1);
  const crashy = makePublisher(WRITER_CTX, { recordBuilt: () => { throw new Error('crash before record'); } });
  const r1 = await crashy.publishNow();
  assert.equal(r1.failed.length, 1);
  const head = relay.heads.get([...relay.heads.keys()].find((k) => k !== 'org' && relay.heads.get(k).seq === 2));
  assert.ok(head, 'the commit landed (seq 2)');
  const r2 = await publisher.publishNow();
  assert.equal(r2.resumed.length, 1);
  assert.equal(r2.committed.length, 1);
  assert.equal(publisher.status().partitions[r2.committed[0]].replayed, true);
  assert.equal(publisher.status().pending.length, 0);
});

test('unchanged data publishes nothing', async () => {
  const u = uploads();
  const c = commits();
  const r = await publisher.publishNow();
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.committed, []);
  assert.equal(r.unchanged.length, ARTIST_IDS.length + 1);
  assert.equal(uploads(), u);
  assert.equal(commits(), c);
});

test('covers: the writer uploads missing ones once; the reader receives them', async () => {
  assert.ok(COVER_KEY, 'fixture has a release with artwork');
  const objs = [...relay.objects.keys()].filter((k) => k.startsWith('covers/'));
  assert.equal(objs.length, 1, 'one cached cover uploaded');
  assert.match(objs[0], new RegExp(`^covers/${relay.orgId}/[0-9a-f-]{36}/${COVER_KEY}-[0-9a-f]{16}\\.jpg$`));
  // not re-uploaded on the next publish
  bumpSmallArtist(1);
  const before = relay.calls.filter((x) => x === 'upload:covers').length;
  const r = await publisher.publishNow();
  assert.equal(r.committed.length, 1);
  assert.equal(r.covers[0].uploaded.length, 0);
  assert.equal(r.covers[0].present, 1);
  assert.equal(relay.calls.filter((x) => x === 'upload:covers').length, before);
});

// ---- reader --------------------------------------------------------------------------------
function readModels(dbPath, t) {
  closeReader();
  closeDatabase();
  const db = bootstrap(dbPath);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });
  try {
    const dash = require('../electron/v2/read-models/dashboard-read-model');
    const disc = require('../electron/v2/read-models/discography-read-model');
    const wb = require('../electron/v2/read-models/weekly-brief-read-model');
    return Object.fromEntries(ARTIST_IDS.map((id) => {
      const brief = wb.loadWeeklyBrief(db, { accountId: id, now: NOW, role: 'reader' });
      delete brief.notesGoals; // journal / goals are LOCAL_ONLY
      return [id, { dashboard: dash.loadDashboard(id), discography: disc.loadDiscography(id, {}), weeklyBrief: brief }];
    }));
  } finally {
    t.mock.timers.reset();
    closeDatabase();
  }
}

test('writer publishes -> reader receives, verifies, applies; read models match', async (t) => {
  const r = await receiver.checkNow();
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.equal(r.results.filter((x) => x.status === 'applied').length, ARTIST_IDS.length + 1);
  assert.equal(r.results[0].partition, 'org', 'org first');
  const st = receiver.status();
  for (const h of relay.heads.values()) {
    const p = st.partitions[h.partition_key];
    assert.equal(p.appliedSeq, h.seq);
    assert.equal(p.lastError, null);
    assert.ok(p.lastCheckAt);
    assert.equal(typeof p.asOf, 'object');
  }
  const small = Object.values(st.partitions).find((p) => p.localPartition === build.artistPartition(SMALL));
  assert.ok(Object.keys(small.asOf).length > 0, 'as_of per source');
  // cover landed where sa-cover:// resolves
  const hit = coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(COVER_KEY), R_USER);
  assert.ok(hit, 'cover resolves on the reader');
  assert.deepEqual(fs.readFileSync(hit.file), COVER_BYTES);
  // parity
  const onWriter = readModels(WRITER, t);
  const onReader = readModels(READER, t);
  assert.deepStrictEqual(onReader, onWriter);
  // a second check is a no-op
  const again = await receiver.checkNow();
  assert.deepEqual(again.results, []);
});

async function publishChange() {
  bumpSmallArtist(1);
  const r = await publisher.publishNow();
  assert.equal(r.committed.length, 1, JSON.stringify(r));
  return [...relay.heads.values()].find((h) => h.partition_key !== 'org' && h.seq === Math.max(...[...relay.heads.values()].filter((x) => x.partition_key !== 'org').map((x) => x.seq)));
}

test('tampered bytes, a wrong signer and an inactive writer are refused; last good data kept', async () => {
  const head = await publishChange();
  const key = `editions/${head.object_path}`;
  const good = Buffer.from(relay.objects.get(key));
  const db = openReader();
  const before = snapshot(db);
  const prevSeq = receiver.status().partitions[head.partition_key].appliedSeq;

  const bad = Buffer.from(good); bad[bad.length - 5] ^= 0xff;
  relay.objects.set(key, bad);
  let r = await receiver.checkNow();
  assert.equal(r.results.find((x) => x.partition === head.partition_key).code, 'E_EDITION_HASH');
  assert.deepStrictEqual(snapshot(openReader()), before);
  assert.equal(receiver.status().partitions[head.partition_key].lastError.code, 'E_EDITION_HASH');
  assert.equal(receiver.status().partitions[head.partition_key].appliedSeq, prevSeq);

  relay.objects.set(key, good);
  const realSig = head.signature;
  head.signature = signEdition(good, strangerKeys.signPrivPkcs8); // wrong signer, bytes intact
  r = await receiver.checkNow();
  assert.equal(r.results.find((x) => x.partition === head.partition_key).code, 'E_EDITION_SIGNATURE');
  assert.deepStrictEqual(snapshot(openReader()), before);

  head.signature = realSig;
  relay.devices.get('install-writer').writer = false; // designation moved away
  r = await receiver.checkNow();
  assert.equal(r.results.find((x) => x.partition === head.partition_key).code, 'E_EDITION_WRITER_INACTIVE');
  assert.deepStrictEqual(snapshot(openReader()), before);

  relay.devices.get('install-writer').writer = true;
  r = await receiver.checkNow(); // the cursor did not move past the refused head
  const ok = r.results.find((x) => x.partition === head.partition_key);
  assert.equal(ok.status, 'applied', JSON.stringify(r));
  assert.equal(receiver.status().partitions[head.partition_key].appliedSeq, head.seq);
  assert.equal(receiver.status().partitions[head.partition_key].lastError, null);
});

test('prune keeps the newest 3 commits per partition and deletes older objects', async () => {
  let head = null;
  for (let i = 0; i < 2; i++) head = await publishChange();
  const prefix = head.object_path.replace(/\/\d+\.sae$/, '');
  const seqs = [...relay.objects.keys()].filter((k) => k.startsWith(`editions/${prefix}/`)).map((k) => Number(k.split('/').pop().replace('.sae', ''))).sort((a, b) => a - b);
  assert.deepEqual(seqs, [head.seq - 2, head.seq - 1, head.seq]);
  assert.ok(head.seq >= 5, `seq ${head.seq}`);
  // other partitions (only ever seq 1) keep their object
  for (const h of relay.heads.values()) assert.ok(relay.objects.has(`editions/${h.object_path}`));
});

test('service facade: roles, a reader never publishes, check/publish buttons route by role', async () => {
  let ident = { signedIn: true, orgId: relay.orgId, installId: 'install-reader', isWriter: false };
  const svc = createEditionSyncService({
    relay,
    getIdentity: async () => ident,
    getSigningKey: async () => readerKeys.signPrivPkcs8,
    sourceDbPath: WRITER,
    getDb: openReader,
    recordBuilt: () => {},
    userDataDir: path.join(BASE, 'svc'),
    applyOptions: { applyRoster: false, applySettings: false },
  });
  assert.equal(await svc.role(), 'reader');
  const u = uploads();
  svc.notifyDataChanged();
  const p = await svc.publishNow();
  assert.equal(p.reason, 'not_writer');
  assert.equal(uploads(), u);
  ident = { ...ident, installId: 'install-writer', isWriter: true };
  assert.equal(await svc.role(), 'writer');
  assert.equal((await svc.checkNow()).reason, 'is_writer');
  assert.equal(svc.status().role, 'writer');
  svc.stop();
  closeReader();
  if (writerRo) { writerRo.close(); writerRo = null; }
});
