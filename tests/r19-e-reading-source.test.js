'use strict';

// 1.9 Plan E task 5 (N6): YouTube Music and SoundCloud readings say how they
// were read. The two discography ingests stamp release_metric_points.source
// 'scrape' (they stamped 'api' beside payload.source 'scraped'). No stored row
// is rewritten: the source column is inside the sync hold hash, so a rewrite on
// a reader Mac would raise a "Use the team's data" hold. An older row keeps
// 'api' in the column and readingSource() reads it as 'scrape'. Two Macs on
// either side of the change: no refusal and no hold.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('r19-e-reading-source');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const { DatabaseSync } = require('node:sqlite');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { ingestYoutubeMusicDiscography } = require('../electron/v2/ingest/youtubemusic-discography');
const { ingestSoundcloudDiscography } = require('../electron/v2/ingest/soundcloud-discography');
const { readingSource } = require('../electron/v2/read-models/presentation/reading-source');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');

const NOW = '2026-11-01T00:00:00.000Z';
let n = 0;

function freshDbFile(tag) {
  const f = path.join(BASE, `${tag}-${++n}.db`);
  bootstrap(f); closeDatabase();
  return f;
}
function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}
const addAccount = (db, id) => db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
const addRelease = (db, acct, id, title) => db.prepare('INSERT INTO releases (id,account_id,title,release_type,release_date,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
  .run(id, acct, title, null, null, `title:${title.toLowerCase()}`, '{}', NOW, NOW);
const addPoint = (db, rel, acct, platform, day, streams, source, payload, listeners = null) => db.prepare(
  'INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, listeners, source, payload_json) VALUES (?,?,?,?,?,?,?,?)',
).run(rel, acct, platform, day, streams, listeners, source, JSON.stringify(payload));
const addPost = (db, acct, ext) => db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
  .run(acct, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW);
const allPoints = (db) => db.prepare('SELECT * FROM release_metric_points ORDER BY id').all().map((r) => ({ ...r }));
const countPoints = (db) => db.prepare('SELECT COUNT(*) c FROM release_metric_points').get().c;

// ---- the two ingests ---------------------------------------------------------

test('a new YouTube Music reading is stamped scrape', async () => {
  closeDatabase();
  bootstrap(path.join(BASE, `ytm-${++n}.db`));
  try {
    upsertAccount({ id: 'acc-ytm', name: 'YTM' });
    const raw = { platform: 'YouTube Music', songs: [{ title: 'Paper Lanterns', videoId: 'v1', plays: 3900, album: 'Paper Lanterns' }] };
    const out = await ingestYoutubeMusicDiscography('acc-ytm', raw, { capturedAt: '2026-11-01' });
    assert.equal(out.ok, true);
    const rows = getDb().prepare("SELECT source, payload_json FROM release_metric_points WHERE platform_key = 'youtubemusic'").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, 'scrape');
    assert.equal(JSON.parse(rows[0].payload_json).source, 'scraped', 'the payload keeps its own word');
    assert.equal(readingSource(rows[0]), 'scrape');
  } finally { closeDatabase(); }
});

test('a new SoundCloud reading is stamped scrape', async () => {
  closeDatabase();
  bootstrap(path.join(BASE, `sc-${++n}.db`));
  try {
    upsertAccount({ id: 'acc-sc', name: 'SC' });
    const raw = { platform: 'SoundCloud', recent_posts: [{ id: '2', title: 'Hidden Gems', plays: 249220 }] };
    const out = await ingestSoundcloudDiscography('acc-sc', raw, { capturedAt: '2026-11-01' });
    assert.equal(out.ok, true);
    const rows = getDb().prepare("SELECT source, payload_json FROM release_metric_points WHERE platform_key = 'soundcloud'").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, 'scrape');
    assert.equal(JSON.parse(rows[0].payload_json).source, 'scraped');
    assert.equal(readingSource(rows[0]), 'scrape');
  } finally { closeDatabase(); }
});

// ---- no stored row is rewritten --------------------------------------------------

test('starting the app rewrites no stored reading; readingSource reads each one', () => {
  const file = freshDbFile('start');
  const db = openDb(file);
  // [api+scraped, api (real API), imported, passive, manual]
  addAccount(db, 'acct-m');
  addRelease(db, 'acct-m', 'rel-1', 'One');
  addPoint(db, 'rel-1', 'acct-m', 'youtubemusic', '2026-10-01', 3900, 'api', { source: 'scraped', video_id: 'v1' }, 12);
  addPoint(db, 'rel-1', 'acct-m', 'youtube', '2026-10-01', 5000, 'api', { source: 'api', video_id: 'v1' });
  addPoint(db, 'rel-1', 'acct-m', 'spotify', '2026-10-01', 700, 'imported', {}, 40);
  addPoint(db, 'rel-1', 'acct-m', 'applemusic', '2026-10-01', 80, 'passive', { source: 'extension' });
  addPoint(db, 'rel-1', 'acct-m', 'amazon', '2026-10-01', 9, 'manual', {});
  const before = allPoints(db);
  db.close();

  closeDatabase();
  bootstrap(file); // the app starts on this database: migrations and repairs run
  closeDatabase();

  const again = openDb(file);
  try {
    const after = allPoints(again);
    assert.deepEqual(after, before, 'every column of every row is unchanged');
    assert.deepEqual(after.map(readingSource), ['scrape', 'api', 'imported', 'passive', 'manual']);
  } finally { again.close(); }
});

// ---- readingSource ---------------------------------------------------------------

test('readingSource reads a 1.8.3 row (api + payload scraped) as scrape', () => {
  assert.equal(readingSource({ source: 'api', payload_json: '{"source":"scraped"}' }), 'scrape');
  assert.equal(readingSource({ source: 'api', payload_json: '{}' }), 'api');
  assert.equal(readingSource({ source: null, payload_json: '{}' }), null);
  // A parsed payload reads the same.
  assert.equal(readingSource({ source: 'api', payload: { source: 'scraped' } }), 'scrape');
  // Every recorded word reads as itself.
  for (const s of ['imported', 'api', 'scrape', 'passive', 'manual']) assert.equal(readingSource({ source: s, payload_json: '{}' }), s);
  assert.equal(readingSource({ source: 'scrape', payload_json: '{"source":"scraped"}' }), 'scrape');
  // A word it does not know is never a guess; an unreadable payload leaves the column's word.
  assert.equal(readingSource({ source: 'something-else', payload_json: '{}' }), null);
  assert.equal(readingSource({ source: 'api', payload_json: 'not json' }), 'api');
  assert.equal(readingSource(null), null);
});

// ---- two Macs on either side of the change -----------------------------------------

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

// A (writer) and B (reader). The writer's artist starts with YouTube Music and
// SoundCloud rows as a 1.8.3 Mac wrote them ('api' + payload 'scraped'), beside
// an imported row; the reader receives them once before each case.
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
  addAccount(A.db, 'acct-x');
  addRelease(A.db, 'acct-x', 'rel-x', 'Song X');
  addPoint(A.db, 'rel-x', 'acct-x', 'youtubemusic', '2026-10-01', 3900, 'api', { source: 'scraped', video_id: 'v1' });
  addPoint(A.db, 'rel-x', 'acct-x', 'soundcloud', '2026-10-01', 2500, 'api', { source: 'scraped', track_id: '2' });
  addPoint(A.db, 'rel-x', 'acct-x', 'spotify', '2026-10-01', 700, 'imported', {}, 40);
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
  }
  await publish('x0');
  await receive();
  return { A, B, publish, receive, stop };
}
const readingOf = (db, platform, day) => readingSource(db.prepare(
  'SELECT source, payload_json FROM release_metric_points WHERE platform_key = ? AND captured_at = ?').get(platform, day));
const columnOf = (db, platform, day) => db.prepare(
  'SELECT source FROM release_metric_points WHERE platform_key = ? AND captured_at = ?').get(platform, day).source;

test('mixed versions: a reader holding older api rows applies a 1.9 writer\'s scrape reading, and a 1.9 reader applies an api+scraped one', async () => {
  // (a) A 1.9 writer's new reading says 'scrape'; the reader already holds the
  //     artist's older 'api' + scraped rows.
  const t = await team('a');
  try {
    assert.equal(columnOf(t.B.db, 'youtubemusic', '2026-10-01'), 'api', 'the reader holds the older rows');
    addPoint(t.A.db, 'rel-x', 'acct-x', 'youtubemusic', '2026-10-08', 4100, 'scrape', { source: 'scraped', video_id: 'v1' });
    await t.publish('x1b');
    await t.receive(); // no refusal, no hold
    assert.equal(columnOf(t.B.db, 'youtubemusic', '2026-10-08'), 'scrape');
    assert.equal(columnOf(t.B.db, 'youtubemusic', '2026-10-01'), 'api', 'the older row keeps its column');
    assert.equal(readingOf(t.B.db, 'youtubemusic', '2026-10-01'), 'scrape');
    assert.equal(readingOf(t.B.db, 'youtubemusic', '2026-10-08'), 'scrape');
  } finally { await t.stop(); }

  // (b) A writer still stamping 'api' + scraped publishes; a 1.9 reader applies it.
  const u = await team('b');
  try {
    addPoint(u.A.db, 'rel-x', 'acct-x', 'soundcloud', '2026-10-08', 2600, 'api', { source: 'scraped', track_id: '2' });
    await u.publish('y1b');
    await u.receive(); // no refusal, no hold
    assert.equal(columnOf(u.B.db, 'soundcloud', '2026-10-08'), 'api');
    assert.equal(readingOf(u.B.db, 'soundcloud', '2026-10-08'), 'scrape');
    assert.equal(readingOf(u.B.db, 'spotify', '2026-10-01'), 'imported');
  } finally { await u.stop(); }
});

// ---- the word handed to the renderer (controller ruling: screens unchanged) ------

const { legacySourceWord } = require('../electron/v2/read-models/presentation/reading-source');

test('legacySourceWord hands the renderer the word it already knows', () => {
  assert.equal(legacySourceWord({ source: 'scrape', payload_json: '{"source":"scraped"}' }), 'api');
  assert.equal(legacySourceWord({ source: 'scrape' }), 'api');
  assert.equal(legacySourceWord({ source: 'api', payload_json: '{"source":"scraped"}' }), 'api', '1.8.3 row');
  assert.equal(legacySourceWord({ source: 'api', payload_json: '{}' }), 'api', 'a real API reading');
  for (const s of ['imported', 'passive', 'manual']) assert.equal(legacySourceWord({ source: s, payload_json: '{}' }), s);
  assert.equal(legacySourceWord({ source: null, payload_json: '{}' }), null);
  assert.equal(legacySourceWord(null), null);
});

// The same YouTube Music readings stamped the 1.9 way ('scrape'), the 1.8.3
// way ('api'), and mixed (the upgrade: older readings 'api', the newest
// 'scrape'), beside an imported Spotify row, in two releases that are also
// grouped. Each read model's output must not tell them apart.
const RM_NOW = '2026-11-12T18:00:00.000Z';
const RM_ACCT = 'acct-rm';
function seedStamped(stamp) {
  closeDatabase();
  bootstrap(path.join(BASE, `rm-${stamp}-${++n}.db`));
  const db = getDb();
  const srcOf = (day) => (stamp === 'new' || (stamp === 'mixed' && day === '2026-11-11') ? 'scrape' : 'api');
  db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(RM_ACCT, 'RM', NOW, NOW);
  addRelease(db, RM_ACCT, 'rel-a', 'Song A');
  addRelease(db, RM_ACCT, 'rel-b', 'Song B');
  const ytm = (rel, day, v) => addPoint(db, rel, RM_ACCT, 'youtubemusic', `${day}T12:00:00.000Z`, v, srcOf(day), { source: 'scraped', video_id: `v-${rel}` });
  ytm('rel-a', '2026-11-01', 3900); ytm('rel-a', '2026-11-05', 4000); ytm('rel-a', '2026-11-11', 4300);
  ytm('rel-b', '2026-11-01', 1200); ytm('rel-b', '2026-11-11', 1500);
  addPoint(db, 'rel-a', RM_ACCT, 'spotify', '2026-11-11T00:00:00.000Z', 700, 'imported', {});
  return db;
}
// Every run builds its own database; ids that a write model mints are named by role.
const sameShape = (v, ids = {}) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'string' && ids[x] ? ids[x] : x)));

test('discography read model: a scrape-stamped YouTube Music reading reads the same as a 1.8.3 one', () => {
  const { loadDiscography, loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
  const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');
  const out = {};
  for (const stamp of ['new', 'old', 'mixed']) {
    seedStamped(stamp);
    try {
      const single = { list: loadDiscography(RM_ACCT), detail: loadReleaseDetail(RM_ACCT, 'rel-a') };
      const g = createReleaseGroup({ accountId: RM_ACCT, title: 'Album', releaseType: 'album', memberReleaseIds: ['rel-a', 'rel-b'] });
      const grouped = { list: loadDiscography(RM_ACCT), detail: loadReleaseDetail(RM_ACCT, g.id) };
      out[stamp] = sameShape({ single, grouped }, { [g.id]: '<group>' });
    } finally { closeDatabase(); }
  }
  const relA = out.new.single.list.releases.find((r) => r.id === 'rel-a');
  assert.equal(relA.latestSources.youtubemusic, 'api', 'the renderer still receives api');
  assert.equal(relA.platformTotals.find((p) => p.platformKey === 'youtubemusic').provenance, 'api');
  assert.equal(out.new.single.detail.table.find((r) => r.platformKey === 'youtubemusic').source, 'api');
  assert.equal(out.new.grouped.detail.table.find((r) => r.platformKey === 'youtubemusic').source, 'api');
  assert.deepEqual(out.new, out.old);
  assert.deepEqual(out.mixed, out.old);
});

test('weekly brief read model: a scrape-stamped YouTube Music reading reads the same as a 1.8.3 one', () => {
  const { loadWeeklyBrief } = require('../electron/v2/read-models/weekly-brief-read-model');
  const out = {};
  for (const stamp of ['new', 'old', 'mixed']) {
    const db = seedStamped(stamp);
    try { out[stamp] = sameShape(loadWeeklyBrief(db, { accountId: RM_ACCT, now: RM_NOW })); } finally { closeDatabase(); }
  }
  assert.ok(JSON.stringify(out.new).includes('youtubemusic'), 'the brief reads the YouTube Music lane');
  assert.deepEqual(out.new, out.old);
  assert.deepEqual(out.mixed, out.old, 'an upgrade mid-series is not a change of source');
});

// Fix round 1: a stopped YouTube Music lane in the findings presentation. The
// lane's source words (lastSource / newestSource) reach a person-facing
// sentence through the renderer's findings adapter, which knows 'api'.
test('findings: a stopped YouTube Music lane whose last reading says scrape reads the same as a 1.8.3 one', () => {
  const P = require('../electron/v2/read-models/presentation/findings');
  const lane = (stamp) => {
    const pts = [];
    const days = ['2026-06-08', '2026-06-22', '2026-07-01', '2026-07-08', '2026-07-15'];
    for (const d of days) {
      // 'new': the last reading was written after this change (the earlier ones before it).
      const source = stamp === 'new' && d === '2026-07-15' ? 'scrape' : 'api';
      pts.push({ release_id: 'r-imy', title: 'I Miss You', platform_key: 'youtubemusic', day: d, streams: 15000, source, period: null });
    }
    const ctx = P.buildContext({ clock: '2026-09-21', points: pts });
    const row = {
      identityFp: 'fp-y', tier: 'notify', status: 'active', window: { start: '2026-07-15', end: '2026-08-05' },
      evidence: [{ k: 'thresholdDays', vMicros: '21' }, { k: 'observedGapDays', vMicros: '68' }],
      address: { detectorId: 'relative-staleness', entity: 'I Miss You', platform: 'youtubemusic', metric: 'streams:youtubemusic', direction: 'n/a', qualifier: '' },
    };
    const [d] = P.planLane([row], { ctx, generation: 54, entityOf: () => 'I Miss You' });
    return P.presentationOf(row, d, ctx);
  };
  const fresh = lane('new');
  assert.equal(fresh.lane.lastSource, 'api', 'the renderer still receives api');
  assert.equal(fresh.lane.newestSource, 'api');
  assert.deepEqual(fresh, lane('old'));
});
