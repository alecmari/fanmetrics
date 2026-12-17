'use strict';

// optimize-16 wave 0 REPAIR (r1-streams, 2026-09-25) — the verifier's
// must-fix items for unit w0-1-streams, pinned on real clone numbers:
//   (1) weeklyGainHistory's `joined` marker dates the lane's FIRST reading in
//       the bucket (it used the bucket's last reading: The Quiet Acres'
//       Jun 18 row said 11 YouTube joins on Jun 18; chart.joined said Jun 12
//       and Jun 13).
//   (2) the catalog hero spark is built from per-lane like-for-like gains: a
//       service joining (Delia's YouTube Music, 142,000 on Jun 2) is a marker,
//       never a step up; Apple's Sep 12 restatement is a marker, never a drop.
//   (3) a catalog-level `appleRestatements` disclosure.
//   (4) sheets-sync and stream-lift use the basis-aware normalizer with
//       ARTIST-WIDE Apple verdicts (Delia's Apple reads its latest counts,
//       not the pre-Sep 12 high-water mark).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w0r-r1-streams-'));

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

const ws = require('../electron/v2/read-models/presentation/weekly-streams');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadDiscography, loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');
// (sheets-sync is required beside the (4) Sheets tests below.)
const { computeStreamLift } = require('../electron/v2/read-models/stream-lift');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `r1-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const NOW = '2026-09-24T00:00:00.000Z';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const APPLE_PJ = (plays, period) => JSON.stringify({ period: 'l28', streamsBasis: 'lifetime', signals: { plays, period } });

// Delia Marsh · Apple Music lifetime readings (clone 2026-09-24): August runs
// high; from Sep 12 Apple reads lower and stays there (a restatement).
const DELIA_APPLE = {
  'Ashen Bell': [['2026-06-24', 576], ['2026-08-16', 599], ['2026-08-29', 600], ['2026-09-12', 573], ['2026-09-19', 574]],
  'Alder Lane Song': [['2026-06-24', 502], ['2026-08-16', 537], ['2026-08-29', 539], ['2026-09-12', 503], ['2026-09-19', 503]],
  'Back In the Harbor (Live)': [['2026-06-24', 5933], ['2026-08-16', 6524], ['2026-08-29', 6553], ['2026-09-12', 6070], ['2026-09-19', 6094]],
};
const DELIA_TITLES = Object.keys(DELIA_APPLE);
const kid = (i) => `delia-song-${i}`;

function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(id, name, NOW, NOW);
}
function seedRelease(db, id, accountId, title, releaseDate = null) {
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
              VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)`).run(id, accountId, title, releaseDate, `title:${id}`, NOW, NOW);
}
function seedPoint(db, releaseId, platformKey, capturedAt, streams, source, payloadJson) {
  db.prepare(`INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
              VALUES (?, ?, ?, ?, ?, ?)`).run(releaseId, platformKey, capturedAt, streams, source || 'passive', payloadJson || '{}');
}

// Delia's three songs: Apple (restated Sep 12), Spotify growing weekly, and a
// YouTube Music lane on the first song FIRST captured Jun 2 at 142,000 (the
// real Jun 2 YouTube Music first-capture sum that stepped her catalog spark).
function seedDelia(db) {
  seedAccount(db, DELIA, 'Delia Marsh');
  DELIA_TITLES.forEach((t, i) => seedRelease(db, kid(i), DELIA, t));
  DELIA_TITLES.forEach((t, i) => {
    for (const [day, v] of DELIA_APPLE[t]) seedPoint(db, kid(i), 'applemusic', day, v, 'passive', APPLE_PJ(v, 'ltd'));
  });
  const spotifyDays = ['2026-05-31', '2026-06-24', '2026-08-16', '2026-08-29', '2026-09-12', '2026-09-19'];
  DELIA_TITLES.forEach((t, i) => {
    spotifyDays.forEach((day, k) => seedPoint(db, kid(i), 'spotify', day, 10000 * (i + 1) + 100 * k, 'passive', '{}'));
  });
  seedPoint(db, kid(0), 'youtubemusic', '2026-06-02', 142000, 'api', '{}');
  seedPoint(db, kid(0), 'youtubemusic', '2026-06-24', 142500, 'api', '{}');
  seedPoint(db, kid(0), 'youtubemusic', '2026-09-19', 143000, 'api', '{}');
}

// ── (1) history join date ───────────────────────────────────────────────────

test('(1) weeklyGainHistory dates a join on the lane\'s FIRST reading in the bucket, as the header does', () => {
  const lanes = [{
    id: 'yt', owner: 'r', platform: 'youtube',
    readings: [
      // numbers-17: readings under MIN_SPAN_DAYS (4) apart are a join
      // ('too-recent'); 4+ days apart are a measured gain with its span.
      { day: '2026-09-18', at: '2026-09-18T08:00:00Z', value: 4000, seg: 0 },
      { day: '2026-09-20', at: '2026-09-20T08:00:00Z', value: 4100, seg: 0 },
    ],
  }];
  const header = ws.weeklyStreamsChange(lanes, { endDay: '2026-09-21' });
  const row = ws.weeklyGainHistory(lanes, { endDay: '2026-09-21' }).get(0);
  assert.equal(header.joined[0].date, '2026-09-18');
  assert.equal(row.joined[0].date, '2026-09-18', 'was 2026-09-20 (the bucket\'s last reading)');
  assert.equal(row.joined[0].at, header.joined[0].at);
  assert.equal(row.joined[0].baseline, header.joined[0].baseline);
  assert.equal(row.combined.gain, null, 'a join is never a gain');
});

test('(1) The Quiet Acres: history join markers carry the same dates as chart.joined (Jun 2 / Jun 12 / Jun 13)', () => {
  const db = freshDb();
  seedAccount(db, DELIA, 'Delia Marsh');
  // Real rows for three members of the album (clone 2026-09-24).
  const rows = [
    [0, 'spotify', '2026-05-31', 1497647], [0, 'youtubemusic', '2026-06-02', 16000], [0, 'youtubemusic', '2026-06-13', 16000], [0, 'youtubemusic', '2026-06-20', 16000], [0, 'spotify', '2026-06-24', 1510987], [0, 'youtubemusic', '2026-07-01', 16000],
    [1, 'spotify', '2026-05-31', 85349], [1, 'youtubemusic', '2026-06-12', 34000], [1, 'youtubemusic', '2026-06-13', 34000], [1, 'youtubemusic', '2026-06-20', 34000], [1, 'spotify', '2026-06-24', 86295], [1, 'youtubemusic', '2026-07-01', 34000],
    [2, 'spotify', '2026-05-31', 41455], [2, 'youtubemusic', '2026-06-13', 4100], [2, 'youtubemusic', '2026-06-20', 4100], [2, 'spotify', '2026-06-24', 41655], [2, 'youtubemusic', '2026-07-01', 4100],
  ];
  const ids = ['Release and Be Still', 'The Slow Goodbye', "I've Got a Good Reason"].map((t, i) => {
    seedRelease(db, `bones-${i}`, DELIA, t);
    return `bones-${i}`;
  });
  for (const [i, pk, day, s] of rows) seedPoint(db, ids[i], pk, day, s, 'passive', '{}');
  const g = createReleaseGroup({ accountId: DELIA, title: 'The Quiet Acres', releaseType: 'album', memberReleaseIds: ids });
  const detail = loadReleaseDetail(DELIA, g.id);

  const chartYt = new Set(detail.chart.joined.filter((j) => j.platformKey === 'youtubemusic').map((j) => j.date));
  const histYt = [];
  for (const h of detail.history) {
    for (const j of (h.joined || [])) {
      if (j.platform !== 'youtubemusic') continue;
      histYt.push(j.date);
      assert.ok(j.date > h.windowStart && j.date <= h.windowEnd, `join ${j.date} lies inside its bucket`);
    }
  }
  assert.deepEqual(Array.from(chartYt).sort(), ['2026-06-02', '2026-06-12', '2026-06-13']);
  assert.deepEqual(histYt.slice().sort(), ['2026-06-02', '2026-06-12', '2026-06-13'],
    'the Jun 12 join used to be dated Jun 13 (the bucket\'s last reading)');
  closeDatabase();
});

// ── (2)+(3) catalog spark and the restatement disclosure ────────────────────

test('(2) catalog spark: a service joining is a marker, never a step up; the Apple restatement is a marker, never a drop', () => {
  const db = freshDb();
  seedDelia(db);
  const vm = loadDiscography(DELIA);
  const card = vm.summary.find((s) => s.label === 'Catalog streams');
  const sp = card.spark;
  assert.equal(card.sparkBasis, 'measured-gain');
  assert.equal(sp.length, card.sparkDates.length);
  assert.equal(sp[sp.length - 1], card.value, 'the spark ends on the lifetime figure the card prints');

  const at = (day) => sp[card.sparkDates.lastIndexOf(day)];
  // Jun 2: only YouTube Music's FIRST reading (142,000) — no measured gain.
  assert.equal(at('2026-06-02') - at('2026-05-31'), 0, 'was +142,000 (a service joining the capture set)');
  // Jun 24: Spotify grew 100 per song (300), YouTube Music 500; Apple joined.
  assert.equal(at('2026-06-24') - at('2026-06-02'), 800, 'Apple joining (7,011) is not growth');
  // Sep 12: Spotify +300; Apple restated (7,692 → 7,146) is not a drop.
  assert.equal(at('2026-09-12') - at('2026-08-29'), 300, 'was −246 (the restatement read as lost streams)');
  for (let i = 1; i < sp.length; i++) assert.ok(sp[i] >= sp[i - 1], `spark never steps down (${card.sparkDates[i]})`);

  const yt = card.sparkMarkers.joined.find((j) => j.date === '2026-06-02');
  assert.deepEqual(yt, { date: '2026-06-02', index: card.sparkDates.indexOf('2026-06-02'), lanes: 1, baseline: 142000 });
  assert.deepEqual(card.sparkMarkers.basisChanged, [
    { date: '2026-09-12', index: card.sparkDates.indexOf('2026-09-12'), lanes: 3, before: 600 + 539 + 6553, after: 573 + 503 + 6070 },
  ]);
  closeDatabase();
});

test('(3) catalog-level Apple restatement disclosure: the earlier, higher level is stated beside the restated total', () => {
  const db = freshDb();
  seedDelia(db);
  const expected = [{
    date: '2026-09-12', platform: 'applemusic', lanes: 3,
    before: 600 + 539 + 6553, after: 573 + 503 + 6070, previousDate: '2026-08-29',
  }];
  const vm = loadDiscography(DELIA);
  assert.deepEqual(vm.appleRestatements, expected);
  assert.deepEqual(vm.summary.find((s) => s.label === 'Catalog streams').appleRestatements, expected);
  assert.equal(vm.sourceMix.find((m) => m.platformKey === 'applemusic').total, 574 + 503 + 6094,
    'the catalog uses the latest (restated) Apple readings');
  const lite = loadDiscography(DELIA, { summaryOnly: true });
  assert.deepEqual(lite.appleRestatements, expected, 'summaryOnly (menu bar, Today) carries it too');
  closeDatabase();
});

test('(3) no restatement → appleRestatements is [] (never a fabricated disclosure)', () => {
  const db = freshDb();
  seedAccount(db, MAX, 'Elias Thorne');
  seedRelease(db, 'm1', MAX, 'Song');
  seedPoint(db, 'm1', 'spotify', '2026-09-12', 100, 'passive', '{}');
  seedPoint(db, 'm1', 'spotify', '2026-09-19', 150, 'passive', '{}');
  const vm = loadDiscography(MAX);
  assert.deepEqual(vm.appleRestatements, []);
  assert.deepEqual(vm.summary[0].sparkMarkers.basisChanged, []);
  assert.deepEqual(vm.summary[0].spark, [100, 150]);
  closeDatabase();
});

// ── (4) outbound surfaces share the one normalizer ──────────────────────────

// 2026-09-25 optimize-16 w2pre (unit 2.12, decision 17): the per-release
// Sheets pivots (buildStreamsForArtist, buildStreamGroupsForArtist) were
// retired with the rest of the legacy mirror; "Streams by week"
// (sheets-sync buildStreamsRows) now takes its lanes from the SAME
// basis-aware normalizer with artist-wide Apple verdicts. The five (4) Sheets
// checks below pin the same facts on the new rows.
const { buildStreamsRows, STREAMS_HEADER } = require('../electron/sheets-sync');
const SC = Object.fromEntries(STREAMS_HEADER.map((h, i) => [h, i]));
const sheetRow = (rows, service, weekEnds) => rows.find((r) => r[SC['Service key']] === service && r[SC['Week ends']] === weekEnds);

function seedMaxApple(db, songs) {
  seedAccount(db, MAX, 'Elias Thorne');
  const pj = APPLE_PJ(1, 'ltd');
  for (const [id, title, rs, platform = 'applemusic'] of songs) {
    seedRelease(db, id, MAX, title);
    for (const [day, v] of rs) seedPoint(db, id, platform, day, v, 'passive', platform === 'applemusic' ? pj : '{}');
  }
}

test('(4) Sheets Streams by week: Delia\'s Apple lifetime reads its restated counts (7,171), not the 7,692 high-water mark', () => {
  const db = freshDb();
  seedDelia(db);
  const { rows } = buildStreamsRows(db, { id: DELIA, name: 'Delia Marsh' }, { today: '2026-09-24' });
  const newest = sheetRow(rows, 'applemusic', '2026-09-19');
  assert.equal(newest[SC['Lifetime streams on this service']], 503 + 574 + 6094);
  assert.equal(newest[SC['Streams gained']], 1 + 0 + 24, 'same-basis gains only');
  const sep12 = sheetRow(rows, 'applemusic', '2026-09-12');
  assert.equal(sep12[SC['Lifetime streams on this service']], 573 + 503 + 6070, 'was 600 + 539 + 6,553 kept at the maximum');
  assert.match(sep12[SC.Note], /restated its lifetime count on Sep 12 for 3 releases \(7,692 → 7,146\); not counted as a gain or a loss/);
  closeDatabase();
});

test('(4) Sheets: the Apple verdict is artist-wide — a song whose next read recovered still follows the restatement (Elias · September 519 → 462 → 521)', () => {
  const db = freshDb();
  seedMaxApple(db, [
    ['a', 'Pantomime', [['2026-08-29', 4000], ['2026-09-12', 3300], ['2026-09-19', 3320]]],
    ['b', 'Marlow', [['2026-08-29', 5000], ['2026-09-12', 4100], ['2026-09-19', 4150]]],
    ['c', 'September (feat. Ava Lindqvist)', [['2026-08-29', 519], ['2026-09-12', 462], ['2026-09-19', 521]]],
  ]);
  const { rows } = buildStreamsRows(db, { id: MAX, name: 'Elias Thorne' }, { today: '2026-09-24' });
  assert.match(sheetRow(rows, 'applemusic', '2026-09-12')[SC.Note], /for 3 releases/,
    'a per-song verdict would have clamped September and named only 2');
  // On the new basis September gains +59 (462 → 521), never −57 or a clamp to 519.
  assert.equal(sheetRow(rows, 'applemusic', '2026-09-19')[SC['Streams gained']], 20 + 50 + 59);
  closeDatabase();
});

test('(4) Sheets: when the old and the restated Apple readings share one week, the week reads the restated level (never the old maximum)', () => {
  const db = freshDb();
  seedMaxApple(db, [
    ['a', 'Pantomime', [['2026-09-06', 4000], ['2026-09-12', 3300], ['2026-09-19', 3320]]],
    ['b', 'Marlow', [['2026-09-06', 5000], ['2026-09-12', 4100], ['2026-09-19', 4150]]],
  ]);
  const { rows } = buildStreamsRows(db, { id: MAX, name: 'Elias Thorne' }, { today: '2026-09-24' });
  // Sep 6 and Sep 12 fall in the same 7-day week (weeks count back from Sep 19).
  assert.equal(sheetRow(rows, 'applemusic', '2026-09-12')[SC['Lifetime streams on this service']], 7400, 'a MAX fold would print 9,000');
  assert.equal(sheetRow(rows, 'applemusic', '2026-09-19')[SC['Streams gained']], 70);
  closeDatabase();
});

test('(4) Sheets: non-Apple platforms keep the running-max clamp exactly as before', () => {
  const db = freshDb();
  seedAccount(db, DELIA, 'Delia Marsh');
  seedRelease(db, 's', DELIA, 'Song');
  seedPoint(db, 's', 'spotify', '2026-08-29', 1000, 'passive', '{}');
  seedPoint(db, 's', 'spotify', '2026-09-12', 400, 'passive', '{}');
  seedPoint(db, 's', 'spotify', '2026-09-19', 1100, 'passive', '{}');
  const { rows } = buildStreamsRows(db, { id: DELIA, name: 'Delia Marsh' }, { today: '2026-09-24' });
  assert.equal(sheetRow(rows, 'spotify', '2026-09-12')[SC['Lifetime streams on this service']], 1000, 'the 400 is clamped');
  assert.equal(sheetRow(rows, 'spotify', '2026-09-12')[SC['Streams gained']], 0);
  assert.equal(sheetRow(rows, 'spotify', '2026-09-19')[SC['Streams gained']], 100);
  assert.ok(rows.every((r) => r[SC['Streams gained']] === '' || r[SC['Streams gained']] >= 0), 'never a negative week');
  closeDatabase();
});

test('(4) Sheets: a song missing a week is never a dip; its streams land in the week it is next read, and the row says so', () => {
  const db = freshDb();
  seedMaxApple(db, [
    ['a', 'Marlow', [['2026-08-29', 900], ['2026-09-19', 950]], 'spotify'],
    ['b', 'Pantomime', [['2026-08-29', 700], ['2026-09-12', 720], ['2026-09-19', 740]], 'spotify'],
  ]);
  const { rows } = buildStreamsRows(db, { id: MAX, name: 'Elias Thorne' }, { today: '2026-09-24' });
  assert.equal(sheetRow(rows, 'spotify', '2026-09-12')[SC['Streams gained']], 20, 'Pantomime only; Marlow was not read');
  const newest = sheetRow(rows, 'spotify', '2026-09-19');
  assert.equal(newest[SC['Streams gained']], 50 + 20);
  assert.equal(newest[SC['Weeks covered']], 3);
  assert.match(newest[SC.Note], /Covers 3 weeks \(since Aug 29, 2026\)/);
  closeDatabase();
});

test('(4) stream lift across the Apple restatement: same-basis differences only, the break disclosed (Middle of Nowhere +80, was 0)', () => {
  const db = freshDb();
  seedAccount(db, MAX, 'Elias Thorne');
  const pj = APPLE_PJ(1, 'ltd');
  seedRelease(db, 'eob', MAX, 'Middle of Nowhere', '2026-09-01');
  seedRelease(db, 'other-1', MAX, 'Marlow', '2024-01-01');
  seedRelease(db, 'other-2', MAX, 'Pantomime', '2024-01-01');
  // Middle of Nowhere's real Apple readings (clone): 4,475 → 3,997 → 4,077.
  seedPoint(db, 'eob', 'applemusic', '2026-09-06', 4475, 'passive', pj);
  seedPoint(db, 'eob', 'applemusic', '2026-09-12', 3997, 'passive', pj);
  seedPoint(db, 'eob', 'applemusic', '2026-09-19', 4077, 'passive', pj);
  seedPoint(db, 'eob', 'spotify', '2026-09-06', 1000, 'passive', '{}');
  seedPoint(db, 'eob', 'spotify', '2026-09-12', 900, 'passive', '{}');
  seedPoint(db, 'eob', 'spotify', '2026-09-19', 1200, 'passive', '{}');
  // Two more songs dropped the same day and stayed down: an artist-wide restatement.
  for (const [id, a, b, c] of [['other-1', 5000, 4100, 4150], ['other-2', 4000, 3300, 3320]]) {
    seedPoint(db, id, 'applemusic', '2026-09-06', a, 'passive', pj);
    seedPoint(db, id, 'applemusic', '2026-09-12', b, 'passive', pj);
    seedPoint(db, id, 'applemusic', '2026-09-19', c, 'passive', pj);
  }
  const lift = computeStreamLift(MAX, 'eob', { db });
  const apple = lift.byPlatform.find((p) => p.platformKey === 'applemusic');
  assert.equal(apple.lift, 80, 'was 0 (4,475 kept as the maximum)');
  assert.equal(apple.last, 4077, 'the latest reading, not the stale maximum');
  assert.deepEqual(apple.basisChanged, [{ date: '2026-09-12', previous: 4475, value: 3997 }]);
  const spotify = lift.byPlatform.find((p) => p.platformKey === 'spotify');
  assert.equal(spotify.lift, 200, 'Spotify keeps the running-max clamp (a 900 dip is a bad read)');
  assert.equal(spotify.basisChanged, undefined);
  assert.equal(lift.totalLift, 280);
  closeDatabase();
});

test('(4) stream lift: a single-release bad Apple dip that recovers stays clamped (verdict "bad")', () => {
  const db = freshDb();
  seedAccount(db, MAX, 'Elias Thorne');
  const pj = APPLE_PJ(1, 'ltd');
  seedRelease(db, 'x', MAX, 'Song', '2026-09-01');
  seedPoint(db, 'x', 'applemusic', '2026-09-06', 1000, 'passive', pj);
  seedPoint(db, 'x', 'applemusic', '2026-09-12', 50, 'passive', pj);
  seedPoint(db, 'x', 'applemusic', '2026-09-19', 1100, 'passive', pj);
  const apple = computeStreamLift(MAX, 'x', { db }).byPlatform.find((p) => p.platformKey === 'applemusic');
  assert.equal(apple.lift, 100);
  assert.equal(apple.basisChanged, undefined);
  closeDatabase();
});
