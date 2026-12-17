'use strict';

// 1.9 Plan E task 6 (N2): a release reading stores the day its data runs
// through, when it was read and by which Mac, inside payload_json (no new
// column: the sync hashes include column names). Old rows are never
// rewritten; dataThroughFacts reads them by the same rule table. A replace-mode
// re-write that changes no figure leaves the stamp keys exactly as stored.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('r19-e-data-through');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const { DatabaseSync } = require('node:sqlite');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const {
  DATA_THROUGH_RULES, stampReading, dataThroughFacts, weakestBasis,
} = require('../electron/v2/read-models/presentation/data-through');
const WS = require('../electron/v2/read-models/presentation/weekly-streams');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');

const NOW = '2026-11-01T00:00:00.000Z';
const PEER = 'peer-mac-mini';
const KEYS = ['dataThrough', 'dataThroughBasis', 'readAt', 'readBy'];
let n = 0;

const pick = (o, keys) => keys.reduce((a, k) => (Object.prototype.hasOwnProperty.call(o, k) ? { ...a, [k]: o[k] } : a), {});
const payloadOf = (r) => JSON.parse(r.payload_json);

let REL = null;
function freshWriter({ identity = true } = {}) {
  closeDatabase();
  bootstrap(path.join(BASE, `w-${++n}.db`));
  upsertAccount({ id: 'acc-w', name: 'W' });
  REL = upsertRelease({ accountId: 'acc-w', title: 'Song', canonicalKey: 'title:song' }).id;
  if (identity) {
    getDb().prepare("INSERT INTO sync_local_identity (id, peer_id, org_id, paired_at) VALUES ('self', ?, 'org-1', ?)").run(PEER, NOW);
  }
}
function write(pt, opts = {}) {
  return upsertReleaseMetricPoint({ releaseId: REL, source: 'passive', ...pt, ...opts });
}
const row = (platformKey = 'spotify', capturedAt = '2026-11-10') => getDb().prepare(
  'SELECT * FROM release_metric_points WHERE release_id = ? AND platform_key = ? AND captured_at = ?',
).get(REL, platformKey, capturedAt);

// ---- the rule table ----------------------------------------------------------

test('the rule table is frozen and names each service', () => {
  assert.ok(Object.isFrozen(DATA_THROUGH_RULES));
  assert.deepEqual({ ...DATA_THROUGH_RULES }, {
    spotify: 'reported', applemusic: 'reported', amazon: 'assumed', pandora: 'assumed',
    youtubemusic: 'read-day', soundcloud: 'read-day',
  });
});

// ---- the writer ----------------------------------------------------------------

test('a Spotify reading is stamped reported, with the read instant and this Mac', () => {
  freshWriter();
  try {
    write({ platformKey: 'spotify', capturedAt: '2026-11-10', streams: 100 }, { now: '2026-11-12T09:00:00.000Z' });
    assert.deepEqual(pick(payloadOf(row()), KEYS), { dataThrough: '2026-11-10', dataThroughBasis: 'reported', readAt: '2026-11-12T09:00:00.000Z', readBy: PEER });
  } finally { closeDatabase(); }
});

test('Amazon is assumed; YouTube Music is read-day; an import has no data-through day', () => {
  freshWriter();
  try {
    const at = '2026-11-12T09:00:00.000Z';
    write({ platformKey: 'amazon', capturedAt: '2026-11-11', streams: 9 }, { now: at });
    write({ platformKey: 'youtubemusic', capturedAt: '2026-11-12', streams: 3900, source: 'scrape', payload: { source: 'scraped' } }, { now: at });
    write({ platformKey: 'spotify', capturedAt: '2026-11-12', streams: 700, source: 'imported', mode: 'replace' }, { now: at });
    assert.deepEqual(pick(payloadOf(row('amazon', '2026-11-11')), KEYS), { dataThrough: '2026-11-11', dataThroughBasis: 'assumed', readAt: at, readBy: PEER });
    const ytm = payloadOf(row('youtubemusic', '2026-11-12'));
    assert.deepEqual(pick(ytm, KEYS), { dataThrough: '2026-11-12', dataThroughBasis: 'read-day', readAt: at, readBy: PEER });
    assert.equal(ytm.source, 'scraped', 'the caller\'s own keys stay');
    assert.deepEqual(pick(payloadOf(row('spotify', '2026-11-12')), KEYS), { readAt: at, readBy: PEER }, 'no data-through day for an import');
  } finally { closeDatabase(); }
});

test('a key the caller already set is kept', () => {
  const out = stampReading({ platformKey: 'spotify', capturedAt: '2026-11-10', source: 'passive', payload: { dataThrough: '2026-11-09', readAt: 'x' }, now: '2026-11-12T00:00:00.000Z' });
  assert.deepEqual(pick(out, KEYS), { dataThrough: '2026-11-09', dataThroughBasis: 'reported', readAt: 'x' });
  assert.deepEqual(pick(stampReading({ platformKey: 'deezer', capturedAt: '2026-11-10', source: 'passive', now: NOW }), KEYS), { readAt: NOW }, 'a service with no rule');
  assert.equal(stampReading({ platformKey: 'apple_2', capturedAt: '2026-11-10T03:00:00Z', source: 'passive', now: NOW }).dataThroughBasis, 'reported', 'aliases and account suffixes fold');
});

test('writing the same figures again keeps the first read instant; a changed figure takes the new one', () => {
  freshWriter();
  try {
    const first = '2026-11-12T09:00:00.000Z';
    write({ platformKey: 'spotify', capturedAt: '2026-11-10', streams: 100, listeners: 5, mode: 'replace' }, { now: first });
    const stored = row().payload_json;
    // Same figures (a null figure keeps the stored one), later instant.
    write({ platformKey: 'spotify', capturedAt: '2026-11-10', streams: 100, mode: 'replace' }, { now: '2026-11-13T09:00:00.000Z' });
    assert.equal(row().payload_json, stored, 'the row does not change');
    // A changed figure is a new reading.
    write({ platformKey: 'spotify', capturedAt: '2026-11-10', streams: 120, mode: 'replace' }, { now: '2026-11-14T09:00:00.000Z' });
    assert.equal(row().streams, 120);
    assert.equal(payloadOf(row()).readAt, '2026-11-14T09:00:00.000Z');
    // ignore mode never touches the stored row.
    write({ platformKey: 'spotify', capturedAt: '2026-11-10', streams: 999 }, { now: '2026-11-15T09:00:00.000Z' });
    assert.equal(row().streams, 120);
    assert.equal(payloadOf(row()).readAt, '2026-11-14T09:00:00.000Z');
  } finally { closeDatabase(); }
});

test('the same figures written again over an unstamped row add no stamp', () => {
  freshWriter();
  try {
    // A row as a Mac before 1.9 wrote it (or as a teammate's Mac sent it).
    getDb().prepare(
      'INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?,?,?,?,?,?,?)',
    ).run(REL, 'acc-w', 'spotify', '2026-11-10', 100, 'passive', JSON.stringify({ period: 'ltd' }));
    const before = { ...row() };
    write({ platformKey: 'spotify', capturedAt: '2026-11-10', streams: 100, payload: { period: 'ltd' }, mode: 'replace' }, { now: '2026-11-12T09:00:00.000Z' });
    const after = { ...row() };
    assert.deepEqual(pick(payloadOf(after), KEYS), {}, 'payload_json gains none of the four keys');
    assert.deepEqual(after, before, 'the row is unchanged');
  } finally { closeDatabase(); }
});

test('no local identity: readBy is absent, never invented', () => {
  freshWriter({ identity: false });
  try {
    write({ platformKey: 'spotify', capturedAt: '2026-11-10', streams: 100 }, { now: '2026-11-12T09:00:00.000Z' });
    const p = payloadOf(row());
    assert.equal(Object.prototype.hasOwnProperty.call(p, 'readBy'), false);
    assert.equal(p.readAt, '2026-11-12T09:00:00.000Z');
    // Paired later in the session: the next reading carries this Mac.
    getDb().prepare("INSERT INTO sync_local_identity (id, peer_id, org_id, paired_at) VALUES ('self', ?, 'org-1', ?)").run(PEER, NOW);
    write({ platformKey: 'spotify', capturedAt: '2026-11-11', streams: 110 });
    assert.equal(payloadOf(row('spotify', '2026-11-11')).readBy, PEER);
  } finally { closeDatabase(); }
});

// ---- reading the facts ---------------------------------------------------------

test('a row written before this task is read with rule facts and null read facts', () => {
  assert.deepEqual(dataThroughFacts({ platform_key: 'pandora', captured_at: '2026-10-01', source: 'passive', payload_json: '{}' }),
    { dataThrough: '2026-10-01', dataThroughBasis: 'assumed', readAt: null, readBy: null });
  assert.deepEqual(dataThroughFacts({ platform_key: 'spotify', captured_at: '2026-10-01', source: 'imported', payload_json: '{}' }),
    { dataThrough: null, dataThroughBasis: null, readAt: null, readBy: null }, 'an import has no data-through day');
  assert.deepEqual(dataThroughFacts({ platform_key: 'youtubemusic', captured_at: '2026-10-01T12:00:00Z', source: 'api', payload_json: '{"source":"scraped"}' }),
    { dataThrough: '2026-10-01', dataThroughBasis: 'read-day', readAt: null, readBy: null });
  // Stored keys win.
  assert.deepEqual(dataThroughFacts({ platform_key: 'pandora', captured_at: '2026-10-01', source: 'passive',
    payload_json: JSON.stringify({ dataThrough: '2026-09-30', dataThroughBasis: 'reported', readAt: '2026-10-02T00:00:00.000Z', readBy: PEER }) }),
  { dataThrough: '2026-09-30', dataThroughBasis: 'reported', readAt: '2026-10-02T00:00:00.000Z', readBy: PEER });
  assert.deepEqual(dataThroughFacts(null), { dataThrough: null, dataThroughBasis: null, readAt: null, readBy: null });
});

test('weakestBasis: reported, assumed, read-day, null; the last one present', () => {
  assert.equal(weakestBasis(['reported', 'assumed']), 'assumed');
  assert.equal(weakestBasis(['read-day', 'reported']), 'read-day');
  assert.equal(weakestBasis(['reported', null]), null);
  assert.equal(weakestBasis(['reported']), 'reported');
  assert.equal(weakestBasis([]), null);
  assert.equal(weakestBasis(['something-else']), null, 'an unknown word is not a basis');
});

// ---- no row changes at upgrade ---------------------------------------------------

test('no existing row is rewritten by starting the app', () => {
  const file = path.join(BASE, `start-${++n}.db`);
  bootstrap(file); closeDatabase();
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-s', 'S', NOW, NOW);
  db.prepare('INSERT INTO releases (id,account_id,title,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('rel-s', 'acct-s', 'S', 'title:s', '{}', NOW, NOW);
  const add = (pk, day, v, src, pl) => db.prepare(
    'INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?,?,?,?,?,?,?)',
  ).run('rel-s', 'acct-s', pk, day, v, src, JSON.stringify(pl));
  add('spotify', '2026-10-01', 700, 'passive', {});
  add('amazon', '2026-10-01', 9, 'passive', { period: 'l28' });
  add('youtubemusic', '2026-10-01', 3900, 'api', { source: 'scraped' });
  add('spotify', '2026-10-02', 710, 'imported', {});
  add('pandora', '2026-10-02', 20, 'passive', stampReading({ platformKey: 'pandora', capturedAt: '2026-10-02', source: 'passive', now: NOW, readBy: PEER }));
  const hash = (d) => crypto.createHash('sha256')
    .update(JSON.stringify(d.prepare('SELECT * FROM release_metric_points ORDER BY id').all())).digest('hex');
  const before = hash(db);
  db.close();

  closeDatabase();
  bootstrap(file); // the app starts: migrations and repairs run
  closeDatabase();

  const again = new DatabaseSync(file);
  try { assert.equal(hash(again), before, 'release_metric_points is byte-for-byte unchanged'); } finally { again.close(); }
});

// ---- weekly streams ----------------------------------------------------------------

test('weekly streams: Spotify through Nov 10 and YouTube Music read Nov 12 give dataThrough Nov 12, basis read-day', () => {
  const pts = [
    { platform_key: 'spotify', captured_at: '2026-11-03', streams: 100, source: 'passive', payload_json: '{}' },
    { platform_key: 'spotify', captured_at: '2026-11-10', streams: 150, source: 'passive', payload_json: JSON.stringify(stampReading({ platformKey: 'spotify', capturedAt: '2026-11-10', source: 'passive', now: NOW })) },
    { platform_key: 'youtubemusic', captured_at: '2026-11-05', streams: 3900, source: 'api', payload_json: '{"source":"scraped"}' },
    { platform_key: 'youtubemusic', captured_at: '2026-11-12', streams: 4100, source: 'scrape', payload_json: '{"source":"scraped"}' },
  ];
  const w = WS.weeklyStreamsChange(WS.lanesFromPoints(pts, 'rel-1'));
  const by = Object.fromEntries(w.perPlatform.map((p) => [p.platform, p]));
  assert.equal(by.spotify.dataThrough, '2026-11-10');
  assert.equal(by.spotify.dataThroughBasis, 'reported');
  assert.equal(by.youtubemusic.dataThrough, '2026-11-12');
  assert.equal(by.youtubemusic.dataThroughBasis, 'read-day');
  assert.equal(w.lifetimeTotal.dataThroughTo, '2026-11-12');
  assert.equal(w.lifetimeTotal.dataThroughToBasis, 'read-day');
  assert.deepEqual(w.lifetimeTotal.dataThroughByPlatform.map((p) => [p.platform, p.dataThroughBasis]), [['youtubemusic', 'read-day'], ['spotify', 'reported']]);
  for (const b of w.combined.breakdown) assert.equal(b.dataThroughBasis, by[b.platform].dataThroughBasis);

  // Two services on the same newest day: the weakest one names the day.
  const same = WS.weeklyStreamsChange(WS.lanesFromPoints([
    { platform_key: 'spotify', captured_at: '2026-11-10', streams: 150, source: 'passive', payload_json: '{}' },
    { platform_key: 'amazon', captured_at: '2026-11-10', streams: 9, source: 'passive', payload_json: '{}' },
  ], 'rel-1'));
  assert.equal(same.lifetimeTotal.dataThroughTo, '2026-11-10');
  assert.equal(same.lifetimeTotal.dataThroughToBasis, 'assumed');
  // An import has no basis: unknown, never a guess.
  const imp = WS.weeklyStreamsChange(WS.lanesFromPoints([
    { platform_key: 'spotify', captured_at: '2026-11-10', streams: 150, source: 'imported', payload_json: '{}' },
  ], 'rel-1'));
  assert.equal(imp.perPlatform[0].dataThroughBasis, null);
});

// ---- briefing -----------------------------------------------------------------------

test('briefing: the latest data day still counts a YouTube Music reading, with its basis', () => {
  const { loadBriefing, _newestCaptureDate } = require('../electron/v2/read-models/briefing-read-model');
  const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');
  closeDatabase();
  bootstrap(path.join(BASE, `brief-${++n}.db`));
  try {
    const db = getDb();
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-b', 'B', NOW, NOW);
    db.prepare('INSERT INTO releases (id,account_id,title,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run('rel-b', 'acct-b', 'B', 'title:b', '{}', NOW, NOW);
    const add = (pk, day, v, src, pl = {}) => db.prepare(
      'INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?,?,?,?,?,?,?)',
    ).run('rel-b', 'acct-b', pk, day, v, src, JSON.stringify(pl));
    add('spotify', '2026-11-03', 100, 'passive');
    add('spotify', '2026-11-10', 150, 'passive');
    add('youtubemusic', '2026-11-05', 3900, 'scrape', { source: 'scraped' });
    add('youtubemusic', '2026-11-12', 4100, 'scrape', { source: 'scraped' });

    // The finding: since D14 the hub draws no YouTube Music line, so the hub
    // alone no longer sees its reading days.
    const hub = loadTrendsHub('acct-b', { rangeDays: 0, group: 'daily' });
    assert.equal(_newestCaptureDate(hub, '2026-12-31'), '2026-11-10');
    assert.deepEqual(hub.metrics.streamsPerPlatform.leftOut.map((o) => o.platformKey), ['youtubemusic']);

    const b = loadBriefing('acct-b', { asOfDate: '2026-11-12' });
    assert.equal(b.dataThrough, '2026-11-12');
    assert.equal(b.dataThroughBasis, 'read-day');
    const b2 = loadBriefing('acct-b', { asOfDate: '2026-11-11' });
    assert.equal(b2.dataThrough, '2026-11-10', 'a later reading past the window end does not count');
    assert.equal(b2.dataThroughBasis, 'reported');
  } finally { closeDatabase(); }
});

// ---- two Macs on either side of the change ------------------------------------------

function service(relay, { install, keys, file, db, ud }) {
  return createEditionSyncService({
    relay,
    getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: install }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    getDb: () => db,
    userDataDir: path.join(BASE, ud),
    getAccounts: () => ({ accounts: [] }),
    getSettings: () => ({}),
    applyOptions: { applyRoster: false, applySettings: false },
    heartbeatMs: 24 * 60 * 60 * 1000,
    pollMs: 24 * 60 * 60 * 1000,
    quietMs: 10 * 60 * 1000,
    minIntervalMs: 0,
  });
}

function freshDbFile(tag) {
  const f = path.join(BASE, `${tag}-${++n}.db`);
  closeDatabase();
  bootstrap(f); closeDatabase();
  return f;
}
function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}
const addPoint = (db, rel, acct, platform, day, streams, source, payload) => db.prepare(
  'INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?,?,?,?,?,?,?)',
).run(rel, acct, platform, day, streams, source, JSON.stringify(payload));
const addPost = (db, acct, ext) => db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
  .run(acct, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW);
const countPoints = (db) => db.prepare('SELECT COUNT(*) c FROM release_metric_points').get().c;
const payloadAt = (db, platform, day) => JSON.parse(db.prepare(
  'SELECT payload_json FROM release_metric_points WHERE platform_key = ? AND captured_at = ?').get(platform, day).payload_json);

// A (writer) and B (reader). The artist starts with unstamped rows as a Mac
// before 1.9 wrote them; the reader receives them once before each case.
async function team(tag) {
  const kA = generateDeviceKeys('A');
  const kB = generateDeviceKeys('B');
  const relay = createFakeEditionRelay({ devices: {
    'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true },
    'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false },
  } });
  const fa = freshDbFile(`${tag}-A`);
  const fb = freshDbFile(`${tag}-B`);
  const A = { file: fa, db: openDb(fa) };
  const B = { file: fb, db: openDb(fb) };
  A.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
  A.db.prepare('INSERT INTO releases (id,account_id,title,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('rel-x', 'acct-x', 'Song X', 'title:song x', '{}', NOW, NOW);
  addPoint(A.db, 'rel-x', 'acct-x', 'spotify', '2026-10-01', 700, 'passive', { period: 'ltd' });
  addPoint(A.db, 'rel-x', 'acct-x', 'youtubemusic', '2026-10-01', 3900, 'api', { source: 'scraped' });
  addPost(A.db, 'acct-x', 'x1');
  const sA = service(relay, { install: 'install-A', keys: kA, ...A, ud: `${tag}-A` });
  const sB = service(relay, { install: 'install-B', keys: kB, ...B, ud: `${tag}-B` });
  await sA.start(); await sB.start();
  await sB.checkNow();
  async function publish(tagPost) {
    addPost(A.db, 'acct-x', tagPost);
    sA.notifyDataChanged();
    const pub = await sA.publishNow();
    assert.equal(pub.status, 'ok', JSON.stringify(pub));
  }
  async function receive() {
    const r = await sB.checkNow();
    const res = (r.results || []).find((x) => x.localPartition === 'artist:acct-x');
    assert.ok(res, JSON.stringify(r.results));
    assert.equal(res.status, 'applied', JSON.stringify(res));
    assert.equal(sB.status().demotionHold, null, 'no hold');
    assert.equal(countPoints(B.db), countPoints(A.db), 'row counts equal');
    return res;
  }
  async function stop() {
    await sA.stop(); await sB.stop();
    A.db.close(); B.db.close();
    closeDatabase();
  }
  await publish('x0');
  await receive();
  return { A, B, publish, receive, stop };
}

test('mixed versions: a reader holding unstamped rows applies a 1.9 writer\'s stamped readings, and a 1.9 reader applies unstamped ones', async () => {
  // (a) The writer on this code reads through the real writer; the reader
  //     already holds the artist's unstamped rows.
  const t = await team('a');
  try {
    assert.deepEqual(pick(payloadAt(t.B.db, 'spotify', '2026-10-01'), KEYS), {}, 'the reader holds unstamped rows');
    t.A.db.prepare("INSERT INTO sync_local_identity (id, peer_id, org_id, paired_at) VALUES ('self', ?, 'org-1', ?)").run(PEER, NOW);
    closeDatabase();
    bootstrap(t.A.file); // the writer's own write path on the same file
    upsertReleaseMetricPoint({ releaseId: 'rel-x', platformKey: 'spotify', capturedAt: '2026-10-08', streams: 760, source: 'passive', payload: { period: 'ltd' }, mode: 'replace', now: '2026-10-09T08:00:00.000Z' });
    upsertReleaseMetricPoint({ releaseId: 'rel-x', platformKey: 'youtubemusic', capturedAt: '2026-10-08', streams: 4100, source: 'scrape', payload: { source: 'scraped' }, now: '2026-10-09T08:00:00.000Z' });
    // The same figures again over an unstamped row: no change, nothing new to send.
    upsertReleaseMetricPoint({ releaseId: 'rel-x', platformKey: 'spotify', capturedAt: '2026-10-01', streams: 700, source: 'passive', payload: { period: 'ltd' }, mode: 'replace' });
    closeDatabase();
    await t.publish('x1b');
    await t.receive(); // no refusal, no hold
    assert.deepEqual(pick(payloadAt(t.B.db, 'spotify', '2026-10-08'), KEYS),
      { dataThrough: '2026-10-08', dataThroughBasis: 'reported', readAt: '2026-10-09T08:00:00.000Z', readBy: PEER });
    assert.equal(payloadAt(t.B.db, 'youtubemusic', '2026-10-08').dataThroughBasis, 'read-day');
    assert.deepEqual(pick(payloadAt(t.B.db, 'spotify', '2026-10-01'), KEYS), {}, 'the older row is unchanged');
    assert.deepEqual(pick(payloadAt(t.A.db, 'spotify', '2026-10-01'), KEYS), {}, 'the writer\'s older row is unchanged');
  } finally { await t.stop(); }

  // (b) A writer before 1.9 publishes unstamped readings; a reader on this
  //     code applies them, and reads them by the rule table.
  const u = await team('b');
  try {
    addPoint(u.A.db, 'rel-x', 'acct-x', 'spotify', '2026-10-08', 760, 'passive', { period: 'ltd' });
    await u.publish('y1b');
    await u.receive(); // no refusal, no hold
    const r = u.B.db.prepare("SELECT * FROM release_metric_points WHERE platform_key = 'spotify' AND captured_at = '2026-10-08'").get();
    assert.deepEqual(pick(JSON.parse(r.payload_json), KEYS), {});
    assert.deepEqual(dataThroughFacts(r), { dataThrough: '2026-10-08', dataThroughBasis: 'reported', readAt: null, readBy: null });
  } finally { await u.stop(); }
});
