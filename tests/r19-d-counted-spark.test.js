'use strict';
// 1.9 Plan D, Today Task 7 (commit 1): the catalog card carries a second
// weekly spark over COUNTED services only (`countedGainSpark`), beside the
// unchanged `measuredGainSpark` (`spark`), and names the services it left out
// (`countedGainSparkLeftOut`). A rounded service (YouTube Music) never adds
// into it; a day where only a rounded service was read is a gap (null).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-d-counted-spark-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* electron-log not installed: nothing to stub */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadDiscography } = require('../electron/v2/read-models/discography-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `cs-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const NOW = '2026-10-01T00:00:00.000Z';
const ART = 'art-counted-1';
const APPLE_PJ = (plays) => JSON.stringify({ period: 'l28', streamsBasis: 'lifetime', signals: { plays, period: 'ltd' } });

function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(id, name, NOW, NOW);
}
function seedRelease(db, id, accountId, title) {
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
              VALUES (?, ?, ?, 'single', NULL, ?, '{}', ?, ?)`).run(id, accountId, title, `title:${id}`, NOW, NOW);
}
function seedPoint(db, releaseId, platformKey, capturedAt, streams, payloadJson) {
  db.prepare(`INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
              VALUES (?, ?, ?, ?, 'passive', ?)`).run(releaseId, platformKey, capturedAt, streams, payloadJson || '{}');
}

const WEEKS = ['2026-09-01', '2026-09-08', '2026-09-15', '2026-09-22'];

// Spotify +1,000 a week; YouTube Music (rounded) +50,000 a week, and read
// once more on Sep 29 when nothing counted was read.
function seedMixed(db, { tail = true } = {}) {
  seedAccount(db, ART, 'Juniper Vale');
  seedRelease(db, 'r1', ART, 'Song One');
  WEEKS.forEach((d, k) => seedPoint(db, 'r1', 'spotify', d, 10000 + 1000 * k));
  WEEKS.forEach((d, k) => seedPoint(db, 'r1', 'youtubemusic', d, 500000 + 50000 * k));
  if (tail) seedPoint(db, 'r1', 'youtubemusic', '2026-09-29', 700000);
}

// Counted services only: Spotify on two songs, Apple on one.
function seedCountedOnly(db) {
  seedAccount(db, ART, 'Juniper Vale');
  seedRelease(db, 'r1', ART, 'Song One');
  seedRelease(db, 'r2', ART, 'Song Two');
  WEEKS.forEach((d, k) => seedPoint(db, 'r1', 'spotify', d, 10000 + 1000 * k));
  WEEKS.forEach((d, k) => seedPoint(db, 'r2', 'spotify', d, 4000 + 300 * k));
  [[WEEKS[1], 700], [WEEKS[2], 760], [WEEKS[3], 800]].forEach(([d, v]) => seedPoint(db, 'r2', 'applemusic', d, v, APPLE_PJ(v)));
}

const catalogOf = (vm) => vm.summary.find((c) => c && c.key === 'catalog');
const diffs = (list) => list.slice(1).map((v, i) => (v == null || list[i] == null ? null : v - list[i]));

test('counted 1,000 a week beside rounded 50,000 a week: the counted spark steps 1,000, leaves YouTube Music out, and the combined spark is unchanged', () => {
  const db = freshDb();
  seedMixed(db);
  for (const opts of [undefined, { summaryOnly: true }]) {
    const card = catalogOf(loadDiscography(ART, opts));
    assert.deepEqual(card.sparkDates, [...WEEKS, '2026-09-29']);
    // measuredGainSpark (`spark`) keeps adding every lane: other screens read it.
    assert.deepEqual(diffs(card.spark), [51000, 51000, 51000, 50000]);
    assert.ok(Array.isArray(card.countedGainSpark), 'countedGainSpark is on the card');
    assert.equal(card.countedGainSpark.length, card.sparkDates.length, 'same dates as the spark');
    assert.deepEqual(card.countedGainSpark.slice(0, 4), [10000, 11000, 12000, 13000],
      'only Spotify steps, ending on the counted lifetime');
    assert.deepEqual(diffs(card.countedGainSpark).slice(0, 3), [1000, 1000, 1000]);
    assert.deepEqual(card.countedGainSparkLeftOut, ['YouTube Music']);
  }
  closeDatabase();
});

test('a day where only a rounded service was read is a gap (null) in the counted spark, never 0', () => {
  const db = freshDb();
  seedMixed(db);
  const card = catalogOf(loadDiscography(ART, { summaryOnly: true }));
  const i = card.sparkDates.indexOf('2026-09-29');
  assert.ok(i >= 0);
  assert.equal(card.countedGainSpark[i], null);
  assert.notEqual(card.spark[i], null, 'the combined spark still has the point');
  closeDatabase();
});

test('with no rounded service read, the two sparks are equal and nothing is left out', () => {
  const db = freshDb();
  seedCountedOnly(db);
  for (const opts of [undefined, { summaryOnly: true }]) {
    const card = catalogOf(loadDiscography(ART, opts));
    assert.ok(card.spark.length > 0);
    assert.deepEqual(card.countedGainSpark, card.spark);
    assert.deepEqual(card.countedGainSparkLeftOut, []);
  }
  closeDatabase();
});

test('no catalog spark (no releases) gives an empty counted spark and nothing left out', () => {
  const db = freshDb();
  seedAccount(db, ART, 'Juniper Vale');
  seedRelease(db, 'r1', ART, 'Song One');
  const card = catalogOf(loadDiscography(ART, { summaryOnly: true }));
  assert.deepEqual(card.spark, []);
  assert.deepEqual(card.countedGainSpark, []);
  assert.deepEqual(card.countedGainSparkLeftOut, []);
  closeDatabase();
});

// Every existing field of the load is identical to before the counted spark,
// for the same seeds: the hash of the whole result, the two new fields
// removed, was taken at 5c0d5ad6 (BASE, before this change).
function hashWithout(vm) {
  const copy = JSON.parse(JSON.stringify(vm));
  for (const c of copy.summary || []) {
    if (c && c.key === 'catalog') { delete c.countedGainSpark; delete c.countedGainSparkLeftOut; }
  }
  // 1.9 D Releases (merged later) adds `sourceFacts` to each lifetimeByPlatform
  // row: one more new field, removed the same way before the compare.
  (function drop(node) {
    if (Array.isArray(node)) { node.forEach(drop); return; }
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (k === 'lifetimeByPlatform' && Array.isArray(v)) v.forEach((row) => { if (row && typeof row === 'object') delete row.sourceFacts; });
      drop(v);
    }
  })(copy);
  return crypto.createHash('sha256').update(JSON.stringify(copy)).digest('hex');
}

const BASE_HASHES = {
  mixedFull: 'a5bc7be4917761d6ccd2159ad5be523533cdb64f62fd16f5079ae9c6e1f554a8',
  mixedSummary: '0c62a2d7c614016cdfc775eaaefa3208b223f197421c7778bd5dbbce99a758f8',
  countedFull: '5a62ec49aaae90ac0f51c73fedef890ab58a516fbde4b4d11a54152cb388b9a0',
  countedSummary: '225cdee5fdafa81652dcc156fd57de2771f45ae7daf5e64cd738fa0088a7b16b',
};

test('every existing field of the load is identical to before (new fields removed)', () => {
  const got = {};
  let db = freshDb();
  seedMixed(db);
  got.mixedFull = hashWithout(loadDiscography(ART));
  got.mixedSummary = hashWithout(loadDiscography(ART, { summaryOnly: true }));
  closeDatabase();
  db = freshDb();
  seedCountedOnly(db);
  got.countedFull = hashWithout(loadDiscography(ART));
  got.countedSummary = hashWithout(loadDiscography(ART, { summaryOnly: true }));
  if (process.env.R19_PRINT_HASHES) console.log(JSON.stringify(got));
  assert.deepEqual(got, BASE_HASHES);
  closeDatabase();
});

// No extra query: the number of statements a load prepares is the same as
// before (counted at BASE, see the report).
const BASE_STATEMENTS = { full: 3, summary: 3 };

test('a load prepares no extra statement', () => {
  const db = freshDb();
  seedMixed(db);
  const real = db.prepare.bind(db);
  let n = 0;
  db.prepare = (sql) => { n += 1; return real(sql); };
  try {
    loadDiscography(ART);
    const full = n;
    n = 0;
    loadDiscography(ART, { summaryOnly: true });
    const summary = n;
    if (process.env.R19_PRINT_HASHES) console.log(JSON.stringify({ full, summary }));
    assert.deepEqual({ full, summary }, BASE_STATEMENTS);
  } finally {
    delete db.prepare;
  }
  closeDatabase();
});

// Commit 2 (renderer): the Today hero over the REAL card from this read
// model. The bars are the counted spark's weekly steps; the bar over the
// headline's span equals the headline's counted gain; no bar carries the
// rounded service's 50,000 a week.
test('the hero over the real card: bars count Spotify only and agree with the headline', async () => {
  // No Sep 29 tail here: a later rounded-only reading leaves Spotify "not
  // read recently" and the headline has no counted gain to agree with.
  const db = freshDb();
  seedMixed(db, { tail: false });
  const card = catalogOf(loadDiscography(ART, { summaryOnly: true }));
  closeDatabase();
  const root = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social');
  await import(root + '/screens/today/widgets/index.js');
  const { heroModel, deskStreamsRender } = await import(root + '/screens/today/widgets/desk-streams.js');
  const m = heroModel(card, { weeks: 12 });
  assert.ok(m.weekly, 'bars are drawn with YouTube Music read');
  const weeks = m.weekly.bars.filter((b) => b.state === 'week');
  assert.ok(weeks.length >= 2);
  for (const b of weeks) assert.equal(b.change, 1000, `bar ending ${b.to} is Spotify's 1,000`);
  const cg = card.combinedGain;
  assert.equal(cg.gain, 1000);
  const inSpan = weeks.filter((b) => b.from >= cg.fromDate && b.to <= cg.toDate);
  assert.ok(inSpan.length >= 1);
  assert.equal(inSpan.reduce((s, b) => s + b.change, 0), cg.gain);
  const html = deskStreamsRender(card, { artistName: 'Juniper Vale', artistId: ART });
  assert.match(html, /ck-wk__bar/);
  // Today live-look ruling: the fact is said once. The line above the chart
  // names YouTube Music, so the bars note is not drawn a second time.
  assert.match(html, /YouTube Music left out: its counts are rounded\./);
  assert.doesNotMatch(html, /Bars leave out YouTube Music/);
  assert.doesNotMatch(html, /51,000|50,000/);
});
