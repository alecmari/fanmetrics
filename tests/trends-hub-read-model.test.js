'use strict';

// Trends-hub read model tests (3.6 cross-domain comparison hub).
//
// Exercises loadTrendsHub(accountId, { personaId?, rangeDays, group }) from
// trends-hub-read-model.js. Covers:
//   - empty DB / missing account → frozen EMPTY spread
//   - honest per-metric empties ({ empty:true, reason } — absent ≠ zero)
//   - daily/weekly/monthly bucketing, incl. a DST-transition boundary (UTC
//     calendar bucketing must not shift a point into the neighbouring week)
//   - persona scoping: social metrics scoped, streaming/playlisting NOT
//   - stream differencing (cumulative levels → per-bucket deltas, window
//     baseline, no lifetime-total attribution on the first bucket)
//   - pitch outcome bucketing (sent by date_pitched, accepted by date_resolved)
//   - event markers (releases + milestones, window-filtered)
//   - placement-impact window math (14d before/after, null sides, partial after)
//   - release-lift day alignment + honest empties (<2 releases with data)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'trends-hub-read-model-'));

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
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  loadTrendsHub,
  weekBucketKey,
  monthBucketKey,
  bucketPoints,
  _streamDeltas,
} = require('../electron/v2/read-models/trends-hub-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `trends-hub-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-05-25T10:00:00.000Z';
const A1 = 'aaaaaaaa-0000-0000-0000-0000000000h1';

function seedAccount(db, id = A1, name = 'Hub Artist') {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedPlatform(db, accountId, platformKey, basePlatform, personaId = null) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?)
  `).run(accountId, platformKey, basePlatform, personaId, NOW, NOW);
}

function seedSnapshot(db, accountId, platformKey, basePlatform, date, fields = {}) {
  db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, monthly_listeners, listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(
    accountId, platformKey, basePlatform, date, `${date}T08:00:00.000Z`,
    fields.followers != null ? fields.followers : null,
    fields.monthlyListeners != null ? fields.monthlyListeners : null,
    fields.listeners != null ? fields.listeners : null,
  );
}

function seedPersona(db, accountId, personaId, name) {
  db.prepare(`
    INSERT INTO personas (id, account_id, name, is_primary, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 0, '{}', ?, ?)
  `).run(personaId, accountId, name, NOW, NOW);
}

function seedPost(db, accountId, platformKey, basePlatform, publishedAt, metrics = {}) {
  const ext = `${platformKey}-${publishedAt}-${Math.random().toString(36).slice(2, 8)}`;
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, 'post', ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, ext, `ck-${ext}`, publishedAt, NOW);
  db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, '{}')
  `).run(
    info.lastInsertRowid, NOW,
    metrics.likes != null ? metrics.likes : null,
    metrics.comments != null ? metrics.comments : null,
    metrics.views != null ? metrics.views : null,
  );
}

let _relCounter = 0;
function seedRelease(db, accountId, title, releaseDate) {
  _relCounter++;
  const id = `bbbbbbbb-0000-0000-0000-${String(_relCounter).padStart(12, '0')}`;
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)
  `).run(id, accountId, title, releaseDate, `ck-${title.toLowerCase().replace(/\s+/g, '-')}`, NOW, NOW);
  return id;
}

function seedMetricPoint(db, releaseId, platformKey, capturedAt, streams) {
  db.prepare(`
    INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json)
    VALUES (?, ?, ?, ?, '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

function seedPitch(db, accountId, fields = {}) {
  const info = db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, curator_name, playlist_name, track_title,
       status, date_pitched, date_resolved, credits)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    accountId,
    fields.platformKey || 'submithub',
    fields.curatorName || 'Curator',
    fields.playlistName || 'Playlist',
    fields.trackTitle || null,
    fields.status || 'pending',
    fields.datePitched || null,
    fields.dateResolved || null,
    fields.credits != null ? fields.credits : null,
  );
  return info.lastInsertRowid;
}

function seedMilestone(db, accountId, date, label) {
  db.prepare(`
    INSERT INTO milestones (id, account_id, milestone_date, label, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(`dddddddd-0000-0000-0000-${date.replace(/-/g, '')}0001`, accountId, date, label, NOW);
}

// ---------------------------------------------------------------------------
// Empty / missing states
// ---------------------------------------------------------------------------

test('hub: missing account returns EMPTY spread', () => {
  freshDb();
  const hub = loadTrendsHub('aaaaaaaa-0000-0000-0000-00000000miss');
  assert.equal(hub.artist, null);
  assert.deepEqual(hub.metrics, {});
  closeDatabase();
});

test('hub: account with no data returns honest per-metric empties (absent ≠ zero)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  assert.equal(hub.artist.name, 'Hub Artist');
  for (const key of ['followers', 'engagement', 'postViews', 'postsPublished', 'streamsTotal',
    'streamsPerPlatform', 'monthlyListeners', 'pitchesSent', 'pitchesAccepted']) {
    assert.equal(hub.metrics[key].empty, true, `${key} is an honest empty`);
    assert.ok(hub.metrics[key].reason.length > 4, `${key} carries a reason`);
  }
  assert.deepEqual(hub.markers.releases, []);
  assert.deepEqual(hub.markers.milestones, []);
  assert.equal(hub.modules.placementImpact.empty, true);
  assert.equal(hub.modules.releaseLift.empty, true);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Bucketing — daily passthrough, weekly/monthly boundaries, DST safety
// ---------------------------------------------------------------------------

test('hub bucketing: weekBucketKey is the UTC Monday — incl. across the US DST transition', () => {
  // 2026-03-08 is the US spring-forward Sunday. UTC calendar bucketing must
  // put it in the week of Mon 2026-03-02, and Mon 2026-03-09 in the next week.
  assert.equal(weekBucketKey('2026-03-08'), '2026-03-02', 'DST Sunday stays in its ISO week');
  assert.equal(weekBucketKey('2026-03-09'), '2026-03-09', 'Monday after DST starts a new week');
  // Europe transition (2026-03-29, a Sunday) likewise.
  assert.equal(weekBucketKey('2026-03-29'), '2026-03-23');
  assert.equal(weekBucketKey('2026-03-30'), '2026-03-30');
});

test('hub bucketing: monthBucketKey snaps to the first of the UTC month', () => {
  assert.equal(monthBucketKey('2026-03-31'), '2026-03-01');
  assert.equal(monthBucketKey('2026-04-01'), '2026-04-01');
});

test('hub bucketing: level metrics keep the LAST value per bucket; flows SUM', () => {
  const pts = [
    { date: '2026-03-02', value: 10 },
    { date: '2026-03-05', value: 12 },  // same ISO week as 03-02
    { date: '2026-03-09', value: 20 },
  ];
  assert.deepEqual(bucketPoints(pts, 'weekly', 'last'), [
    { date: '2026-03-02', value: 12 },
    { date: '2026-03-09', value: 20 },
  ]);
  assert.deepEqual(bucketPoints(pts, 'weekly', 'sum'), [
    { date: '2026-03-02', value: 22 },
    { date: '2026-03-09', value: 20 },
  ]);
  // Daily is a passthrough (one point per day already).
  assert.equal(bucketPoints(pts, 'daily', 'sum').length, 3);
});

test('hub: followers come bucketed by group with last-value semantics', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-18', { followers: 100 });
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-20', { followers: 110 });
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 130 });
  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'weekly' });
  const ig = hub.metrics.followers.perPlatform.find((p) => p.platformKey === 'instagram');
  assert.deepEqual(ig.points, [
    { date: '2026-05-18', value: 110 },  // closing value of the Mon-05-18 week
    { date: '2026-05-25', value: 130 },
  ]);
  assert.equal(ig.currentValue, 130);
  assert.equal(ig.firstValue, 110);
  closeDatabase();
});

test('S3 F1: loadTrendsHub honors an explicit endIso anchor (threaded to loadTrends), instead of always MAX(snapshot_date)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-10', { followers: 100 });
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 130 }); // the account's real latest

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily', endIso: '2026-05-12' });
  assert.equal(hub.rangeEnd, '2026-05-12', 'the hub anchors on the caller-supplied window end, not the account latest');
  const ig = hub.metrics.followers.perPlatform.find((p) => p.platformKey === 'instagram');
  const dates = ig.points.map((p) => p.date);
  assert.deepEqual(dates, ['2026-05-10'], 'the later 2026-05-25 snapshot is excluded — it is after the endIso anchor');
  closeDatabase();
});

test('S3 F1: loadTrendsHub markersOnly mode also honors endIso (via _resolveRangeAnchor)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-10', { followers: 100 });
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 130 });

  const hub = loadTrendsHub(A1, { rangeDays: 90, markersOnly: true, endIso: '2026-05-12' });
  assert.equal(hub.rangeEnd, '2026-05-12', 'markersOnly mode anchors on endIso too, without running loadTrends');
  closeDatabase();
});

test('S3 F1: loadTrendsHub without endIso is byte-identical to the pre-F1 default anchor', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-10', { followers: 100 });
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 130 });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  assert.equal(hub.rangeEnd, '2026-05-25', 'absent endIso still anchors on the account latest');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Persona scoping — social scoped, streaming/playlisting artist-level
// ---------------------------------------------------------------------------

test('hub: persona scopes followers/engagement but NOT streams/pitches', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPersona(db, A1, 'persona-piano', 'Mr. Synth Man');
  seedPlatform(db, A1, 'instagram', 'instagram', 'persona-piano');
  seedPlatform(db, A1, 'tiktok', 'tiktok', null); // not in the persona
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-24', { followers: 50 });
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 55 });
  seedSnapshot(db, A1, 'tiktok', 'tiktok', '2026-05-25', { followers: 900 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-20T12:00:00.000Z', { likes: 10, comments: 2 });
  seedPost(db, A1, 'tiktok', 'tiktok', '2026-05-20T12:00:00.000Z', { likes: 99, comments: 1 });
  const rel = seedRelease(db, A1, 'Persona Test Song', '2026-04-01');
  seedMetricPoint(db, rel, 'spotify', '2026-05-20T00:00:00.000Z', 1000);
  seedMetricPoint(db, rel, 'spotify', '2026-05-25T00:00:00.000Z', 1500);
  seedPitch(db, A1, { status: 'accepted', datePitched: '2026-05-10', dateResolved: '2026-05-15' });

  const hub = loadTrendsHub(A1, { personaId: 'persona-piano', rangeDays: 90, group: 'daily' });
  // Social: only the persona's platform appears.
  const followKeys = hub.metrics.followers.perPlatform.map((p) => p.platformKey);
  assert.deepEqual(followKeys, ['instagram'], 'followers scoped to the persona');
  const engKeys = hub.metrics.engagement.perPlatform.map((p) => p.platformKey);
  assert.deepEqual(engKeys, ['instagram'], 'engagement scoped to the persona');
  // Artist-level: streams + pitches unaffected by the persona.
  assert.ok(!hub.metrics.streamsTotal.empty, 'streams stay artist-level');
  assert.ok(!hub.metrics.pitchesSent.empty, 'pitches stay artist-level');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Stream differencing
// ---------------------------------------------------------------------------

test('hub _streamDeltas: per-bucket deltas with a window baseline (no lifetime-total spike)', () => {
  const levels = [
    { date: '2026-04-20', value: 1000 },
    { date: '2026-05-01', value: 1200 },
    { date: '2026-05-08', value: 1500 },
    { date: '2026-05-15', value: 1500 }, // flat week
    { date: '2026-05-22', value: 1900 },
  ];
  const { points, levelFirst, levelCurrent } = _streamDeltas(levels, '2026-05-01', '2026-05-25', 'weekly');
  // Baseline = level at 2026-04-30 (carry-forward from 04-20) = 1000, so the
  // first bucket differences to 200 — NOT the 1200 lifetime total.
  assert.deepEqual(points, [
    { date: '2026-04-27', value: 200 },  // week of Mon 04-27 contains 05-01
    { date: '2026-05-04', value: 300 },
    { date: '2026-05-11', value: 0 },    // captured, no growth
    { date: '2026-05-18', value: 400 },
  ]);
  assert.equal(levelFirst, 1000);
  assert.equal(levelCurrent, 1900);
});

test('hub _streamDeltas: no capture before the window → first bucket dropped, never fabricated', () => {
  const levels = [
    { date: '2026-05-10', value: 5000 },
    { date: '2026-05-17', value: 5400 },
  ];
  const { points } = _streamDeltas(levels, '2026-05-01', '2026-05-25', 'daily');
  // The 05-10 lifetime total has no in-window baseline → only the 05-17 delta.
  assert.deepEqual(points, [{ date: '2026-05-17', value: 400 }]);
});

test('hub: streamsTotal sums per-service deltas; per-platform carries level bounds', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const rel = seedRelease(db, A1, 'Stream Song', '2026-03-01');
  seedMetricPoint(db, rel, 'spotify', '2026-05-10T00:00:00.000Z', 1000);
  seedMetricPoint(db, rel, 'spotify', '2026-05-20T00:00:00.000Z', 1300);
  seedMetricPoint(db, rel, 'apple', '2026-05-10T00:00:00.000Z', 200);
  seedMetricPoint(db, rel, 'apple', '2026-05-20T00:00:00.000Z', 260);
  // Anchor the snapshot-based window on 2026-05-25 so the captures land inside.
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const spotify = hub.metrics.streamsPerPlatform.perPlatform.find((p) => p.platformKey === 'spotify');
  assert.deepEqual(spotify.points, [{ date: '2026-05-20', value: 300 }],
    'first capture (lifetime total, no baseline) is dropped; the second differences');
  assert.equal(spotify.levelCurrent, 1300);
  const total = hub.metrics.streamsTotal.points;
  assert.deepEqual(total, [{ date: '2026-05-20', value: 360 }], 'total = spotify 300 + apple 60');
  closeDatabase();
});

// Plan A fix wave A6 (D14): a service that rounds its counts (YouTube Music)
// has no weekly change, so the combined weekly flow (the briefing's streams
// mover, Explore's combined streams series) leaves it out and names it. Its
// lifetime still counts in the cumulative level.
test('hub: streamsTotal leaves a rounded service out of the combined flow; its lifetime stays in the level', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const rel = seedRelease(db, A1, 'Stream Song', '2026-03-01');
  seedMetricPoint(db, rel, 'spotify', '2026-05-10T00:00:00.000Z', 1000);
  seedMetricPoint(db, rel, 'spotify', '2026-05-20T00:00:00.000Z', 1300);
  seedMetricPoint(db, rel, 'youtubemusic', '2026-05-10T00:00:00.000Z', 41000);
  seedMetricPoint(db, rel, 'youtubemusic', '2026-05-20T00:00:00.000Z', 43000);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const st = hub.metrics.streamsTotal;
  assert.deepEqual(st.points, [{ date: '2026-05-20', value: 300 }], 'the flow is Spotify’s 300 only, never + YouTube Music’s 2,000');
  assert.deepEqual(st.leftOut, [{ platformKey: 'youtubemusic', reason: 'rounded-counts' }], 'the left-out service is named with its reason');
  assert.equal(st.levelCurrent, 1300 + 43000, 'the cumulative level still holds its lifetime');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Pitch outcomes + markers
// ---------------------------------------------------------------------------

test('hub: pitches bucket sent by date_pitched and accepted by date_resolved', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  // 2026-09-25 optimize-16 w2pre (D5): same curator + playlist + track + pitch day is ONE pitch
  // (re-capture twins fold), so distinct pitches in this fixture get distinct curators.
  seedPitch(db, A1, { curatorName: 'Curator A', status: 'accepted', datePitched: '2026-05-04', dateResolved: '2026-05-12' });
  seedPitch(db, A1, { curatorName: 'Curator B', status: 'rejected', datePitched: '2026-05-04', dateResolved: '2026-05-09' });
  seedPitch(db, A1, { status: 'pending', datePitched: '2026-05-12' });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'weekly' });
  assert.deepEqual(hub.metrics.pitchesSent.points, [
    { date: '2026-05-04', value: 2 },
    { date: '2026-05-11', value: 1 },
  ]);
  assert.deepEqual(hub.metrics.pitchesAccepted.points, [
    { date: '2026-05-11', value: 1 },  // only the accepted one, by its resolve week
  ]);
  closeDatabase();
});

test('hub: release + milestone markers are window-filtered', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  seedRelease(db, A1, 'In Window', '2026-05-01');
  seedRelease(db, A1, 'Out Of Window', '2020-01-01');
  seedMilestone(db, A1, '2026-05-10', 'Festival set');
  seedMilestone(db, A1, '2019-01-01', 'Ancient history');

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  assert.deepEqual(hub.markers.releases.map((r) => r.title), ['In Window']);
  assert.deepEqual(hub.markers.milestones.map((m) => m.label), ['Festival set']);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Placement impact
// ---------------------------------------------------------------------------

test('hub placement impact: 14d before vs after from the matched release\'s spotify series', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  const rel = seedRelease(db, A1, 'Lift Off', '2026-03-01');
  // Cumulative spotify levels: placement on 2026-05-01.
  seedMetricPoint(db, rel, 'spotify', '2026-04-17T00:00:00.000Z', 1000); // = level at d-14
  seedMetricPoint(db, rel, 'spotify', '2026-05-01T00:00:00.000Z', 1400); // level at d
  seedMetricPoint(db, rel, 'spotify', '2026-05-15T00:00:00.000Z', 2600); // level at d+14
  seedPitch(db, A1, {
    status: 'accepted', trackTitle: 'Lift Off',
    datePitched: '2026-04-20', dateResolved: '2026-05-01',
    playlistName: 'Fresh Finds', curatorName: 'Cura Tor',
  });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const mod = hub.modules.placementImpact;
  assert.ok(!mod.empty, 'module has rows');
  const row = mod.rows[0];
  assert.equal(row.releaseTitle, 'Lift Off');
  assert.equal(row.placementDate, '2026-05-01');
  assert.equal(row.basis, 'spotify');
  assert.equal(row.before, 400, 'before = L(d) − L(d−14) = 1400 − 1000');
  assert.equal(row.after, 1200, 'after = L(d+14) − L(d) = 2600 − 1400');
  assert.equal(row.delta, 800);
  assert.equal(row.afterDays, 14);
  closeDatabase();
});

test('hub placement impact: no capture before the window → before is null (unknown, not 0); fresh placements report partial afterDays', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  const rel = seedRelease(db, A1, 'Fresh Cut', '2026-04-20');
  // First capture is ON the placement date — nothing 14 days earlier.
  seedMetricPoint(db, rel, 'spotify', '2026-05-10T00:00:00.000Z', 500);
  seedMetricPoint(db, rel, 'spotify', '2026-05-17T00:00:00.000Z', 900); // 7 of 14 after-days observed
  seedPitch(db, A1, {
    status: 'accepted', trackTitle: 'Fresh Cut',
    datePitched: '2026-05-01', dateResolved: '2026-05-10',
  });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const row = hub.modules.placementImpact.rows[0];
  assert.equal(row.before, null, 'no pre-placement capture → unknown, never 0');
  assert.equal(row.after, 400);
  assert.equal(row.afterDays, 7, 'after window observed only 7 of 14 days');
  assert.equal(row.delta, null, 'no delta without both sides');
  closeDatabase();
});

test('hub placement impact: accepted pitch with no matching release → honest empty reason', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  seedPitch(db, A1, {
    status: 'accepted', trackTitle: 'Unreleased Demo',
    datePitched: '2026-05-01', dateResolved: '2026-05-10',
  });
  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  assert.equal(hub.modules.placementImpact.empty, true);
  assert.match(hub.modules.placementImpact.reason, /none match a release/);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Release lift
// ---------------------------------------------------------------------------

test('hub release lift: day-aligned cumulative-since-release comparison, clipped to the shared span', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  const prev = seedRelease(db, A1, 'Old Single', '2026-03-01');
  seedMetricPoint(db, prev, 'spotify', '2026-03-01T00:00:00.000Z', 0);
  seedMetricPoint(db, prev, 'spotify', '2026-03-08T00:00:00.000Z', 700);
  seedMetricPoint(db, prev, 'spotify', '2026-03-15T00:00:00.000Z', 1200);
  const cur = seedRelease(db, A1, 'New Single', '2026-05-15');
  seedMetricPoint(db, cur, 'spotify', '2026-05-15T00:00:00.000Z', 0);
  seedMetricPoint(db, cur, 'spotify', '2026-05-22T00:00:00.000Z', 1000);

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const lift = hub.modules.releaseLift;
  assert.ok(!lift.empty);
  assert.equal(lift.current.title, 'New Single');
  assert.equal(lift.previous.title, 'Old Single');
  // Current observed 7 days, previous 14 → shared span = 7.
  assert.equal(lift.days, 7);
  assert.equal(lift.current.points.length, 8, 'day 0..7 inclusive');
  assert.equal(lift.previous.points.length, 8);
  assert.equal(lift.current.points[7].value, 1000);
  assert.equal(lift.previous.points[7].value, 700, 'previous clipped to its own day-7 level');
  closeDatabase();
});

test('hub release lift: fewer than two releases with stream data → honest empty', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  const only = seedRelease(db, A1, 'Solo Release', '2026-05-01');
  seedMetricPoint(db, only, 'spotify', '2026-05-10T00:00:00.000Z', 100);
  seedRelease(db, A1, 'No Data Release', '2026-04-01'); // dated but no points
  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  assert.equal(hub.modules.releaseLift.empty, true);
  assert.match(hub.modules.releaseLift.reason, /two releases/i);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// TRND-01: youtube + youtubemusic must alias into ONE platform before grouping
// (both measure the same growth curve; grouping by raw platform_key double-
// counts a release's YouTube streams under two keys).
// ---------------------------------------------------------------------------

test('TRND-01 release lift: a youtube lane that ENDS before youtubemusic begins is ONE aliased series; concurrent lanes are two services', () => {
  // numbers-17 F-U2 (owner rule 6): the registry's conditional fold is the
  // contract. youtube (video) and youtubemusic are separate services; they are
  // one counter only on a handoff (the video lane's newest reading is strictly
  // before the music lane's first).
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  const prev = seedRelease(db, A1, 'Old Single', '2026-03-01');
  seedMetricPoint(db, prev, 'spotify', '2026-03-01T00:00:00.000Z', 0);
  seedMetricPoint(db, prev, 'spotify', '2026-03-08T00:00:00.000Z', 500);
  // HANDOFF: the video counter's last reading (318, May 15) precedes the first
  // youtubemusic reading (353, May 16) of the SAME growth curve → one series at
  // the single running level 353, never 318 + 353 = 671.
  const cur = seedRelease(db, A1, 'Come Around Again', '2026-05-15');
  seedMetricPoint(db, cur, 'youtube', '2026-05-15T00:00:00.000Z', 318);
  seedMetricPoint(db, cur, 'youtubemusic', '2026-05-16T00:00:00.000Z', 353);

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const lift = hub.modules.releaseLift;
  assert.ok(!lift.empty, 'lift module has data');
  assert.equal(lift.current.title, 'Come Around Again');
  const finalLevel = lift.current.points[lift.current.points.length - 1].value;
  assert.equal(finalLevel, 353, 'a handed-off lane is one running level, not 318+353=671');
  closeDatabase();
});

test('TRND-01 release lift: CONCURRENT youtube and youtubemusic readings are two services and add', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  const prev = seedRelease(db, A1, 'Old Single', '2026-03-01');
  seedMetricPoint(db, prev, 'spotify', '2026-03-01T00:00:00.000Z', 0);
  seedMetricPoint(db, prev, 'spotify', '2026-03-08T00:00:00.000Z', 500);
  const cur = seedRelease(db, A1, 'Come Around Again', '2026-05-15');
  seedMetricPoint(db, cur, 'youtubemusic', '2026-05-15T00:00:00.000Z', 318);
  seedMetricPoint(db, cur, 'youtube', '2026-05-16T00:00:00.000Z', 353);

  const lift = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' }).modules.releaseLift;
  assert.equal(lift.current.points[lift.current.points.length - 1].value, 671, 'two counters read at the same time: 318 + 353');
  closeDatabase();
});

test('TRND-01 placement impact: a youtube lane handed off to youtubemusic is one series for before/after math', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  const rel = seedRelease(db, A1, 'Lift Off YT', '2026-03-01');
  // Placement on 2026-05-01. The video counter ends (May 1) before the
  // youtubemusic counter begins (May 15): the registry's conditional fold makes
  // them ONE level series (numbers-17 F-U2).
  seedMetricPoint(db, rel, 'youtube', '2026-04-17T00:00:00.000Z', 1000);      // level at d-14
  seedMetricPoint(db, rel, 'youtube', '2026-05-01T00:00:00.000Z', 1400);      // level at d
  seedMetricPoint(db, rel, 'youtubemusic', '2026-05-15T00:00:00.000Z', 2600); // level at d+14
  seedPitch(db, A1, {
    status: 'accepted', trackTitle: 'Lift Off YT',
    datePitched: '2026-04-20', dateResolved: '2026-05-01',
  });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const row = hub.modules.placementImpact.rows[0];
  assert.equal(row.basis, 'all-services', 'no spotify data — falls back to all-services');
  assert.equal(row.before, 400, 'handed-off lane level: 1400 − 1000');
  assert.equal(row.after, 1200, 'handed-off lane level: 2600 − 1400');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// TRND-02: release lift must NOT fabricate an all-zero series when every
// capture postdates release_date + CAP_DAYS (no level point inside the window).
// ---------------------------------------------------------------------------

test('TRND-02 release lift: no capture within the 30-day cap window → honest empty, not a fabricated all-zero "+0"', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  const prev = seedRelease(db, A1, 'Old Single', '2026-01-01');
  seedMetricPoint(db, prev, 'spotify', '2026-01-01T00:00:00.000Z', 0);
  seedMetricPoint(db, prev, 'spotify', '2026-01-08T00:00:00.000Z', 500);
  // Current release: release_date is 2026-03-01, but the FIRST capture on/after
  // release day lands 45 days later (2026-04-15) — well beyond the 30-day cap.
  // Every day 0..30 has no real level point, so the buggy code fell back to the
  // pre-release baseline (0) for all 30 days: a fabricated flat "+0" series.
  const cur = seedRelease(db, A1, 'Slow Burn', '2026-03-01');
  seedMetricPoint(db, cur, 'spotify', '2026-02-28T00:00:00.000Z', 0); // baseline
  seedMetricPoint(db, cur, 'spotify', '2026-04-15T00:00:00.000Z', 5000); // day 45 — outside the cap window

  const hub = loadTrendsHub(A1, { rangeDays: 120, group: 'daily' });
  // Both releases are dated, but "Slow Burn" contributes no usable lift series,
  // so fewer than two releases qualify → honest empty (never a flat "+0" chart).
  assert.equal(hub.modules.releaseLift.empty, true);
  assert.match(hub.modules.releaseLift.reason, /two releases/i);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// TRND-03: streaming-service "posts" (soundcloud track uploads, etc.) must be
// excluded from the Content metric — classifyContent (the classic Content
// pipeline) never counts them as content, so the hub must not either.
// ---------------------------------------------------------------------------

test('TRND-03: soundcloud posts are excluded from postsPublished.perPlatform (mirrors classifyContent)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'soundcloud', 'soundcloud');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 10 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-10T00:00:00.000Z', { likes: 5, comments: 1 });
  seedPost(db, A1, 'soundcloud', 'soundcloud', '2026-05-11T00:00:00.000Z', { likes: 3, comments: 0 });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const perPlatform = hub.metrics.postsPublished.perPlatform || [];
  const platformKeys = perPlatform.map((p) => p.platformKey);
  assert.ok(platformKeys.includes('instagram'), 'instagram post counted');
  assert.ok(!platformKeys.includes('soundcloud'), 'soundcloud track upload excluded — not "content"');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Views honesty
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// FIX-3: placement-impact must honor titleAliases
// ---------------------------------------------------------------------------

test('hub placement-impact: pitch matched via titleAlias appears in impact rows (FIX-3)', () => {
  // The canonical release title is "Summer Night (Live)" but the pitch was
  // submitted under "Summer Night" — a normalized alias stored in the release's
  // payload_json.titleAliases. Without the fix, no release would match and the
  // pitch would be silently dropped. With the fix, the alias resolves to the
  // canonical release.
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnapshot(db, A1, 'spotify', 'spotify', '2026-05-25', { followers: 5000 });

  // Seed a release whose canonical title differs from the pitch track_title,
  // but whose payload_json.titleAliases includes the pitch's normalized title.
  _relCounter++;
  const relId = `bbbbbbbb-0000-0000-0000-${String(_relCounter).padStart(12, '0')}`;
  const aliasNormalized = 'summer night'; // must match normalizeReleaseTitle behavior
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, ?, ?, ?)
  `).run(
    relId, A1,
    'Summer Night (Live)',         // canonical display title
    '2026-04-01',
    'ck-summer-night-live',
    JSON.stringify({ titleAliases: [aliasNormalized] }),
    NOW, NOW,
  );

  // Seed stream data for the release (before + after placement date).
  seedMetricPoint(db, relId, 'spotify', '2026-05-01T00:00:00.000Z', 10000);
  seedMetricPoint(db, relId, 'spotify', '2026-05-15T00:00:00.000Z', 10500);
  seedMetricPoint(db, relId, 'spotify', '2026-06-01T00:00:00.000Z', 11200);

  // Seed an accepted pitch whose track_title is the alias spelling, not canonical.
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, curator_name, playlist_name, track_title,
       status, date_pitched, date_resolved, credits)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(A1, 'submithub', 'DJ Curator', 'Chill Vibes', 'Summer Night',
    'accepted', '2026-05-10', '2026-05-15', null);

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const impact = hub.modules.placementImpact;
  assert.ok(!impact.empty, 'placementImpact is NOT empty — alias was matched');
  assert.ok(Array.isArray(impact.rows) && impact.rows.length > 0,
    'At least one placement-impact row returned');
  const row = impact.rows[0];
  // The row must reference the canonical release, not null.
  assert.ok(row.releaseId === relId, `Row releaseId is the canonical release, got ${row.releaseId}`);
  assert.equal(row.trackTitle, 'Summer Night', 'Track title matches the pitch entry');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Views honesty
// ---------------------------------------------------------------------------

test('hub: bluesky fabricated view counts are excluded from postViews', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'bluesky', 'bluesky');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnapshot(db, A1, 'tiktok', 'tiktok', '2026-05-25', { followers: 10 });
  seedPost(db, A1, 'bluesky', 'bluesky', '2026-05-20T12:00:00.000Z', { likes: 5, comments: 1, views: 0 });
  seedPost(db, A1, 'tiktok', 'tiktok', '2026-05-20T12:00:00.000Z', { likes: 50, comments: 5, views: 9000 });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const viewKeys = hub.metrics.postViews.perPlatform.map((p) => p.platformKey);
  assert.deepEqual(viewKeys, ['tiktok'], 'bluesky views (not real measurements) excluded');
  // Engagement still counts bluesky (likes/comments are real).
  const engKeys = hub.metrics.engagement.perPlatform.map((p) => p.platformKey).sort();
  assert.deepEqual(engKeys, ['bluesky', 'tiktok']);
  closeDatabase();
});

// HARD-008 (revised): Facebook now reports REAL per-post views (DOM scrape +
// null-honest Graph path) and was removed from PLATFORMS_NO_VIEWS, so a genuine
// FB view count must now appear in the postViews flow instead of being excluded.
// Only Bluesky (no impression metric) stays out.
test('hub: facebook real view counts are included in postViews (HARD-008 revised)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'facebook', 'facebook');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnapshot(db, A1, 'tiktok', 'tiktok', '2026-05-25', { followers: 10 });
  seedPost(db, A1, 'facebook', 'facebook', '2026-05-20T12:00:00.000Z', { likes: 8, comments: 2, views: 4200 });
  seedPost(db, A1, 'tiktok', 'tiktok', '2026-05-20T12:00:00.000Z', { likes: 50, comments: 5, views: 9000 });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const viewKeys = hub.metrics.postViews.perPlatform.map((p) => p.platformKey).sort();
  assert.deepEqual(viewKeys, ['facebook', 'tiktok'], 'facebook real views now included in postViews');
  // Engagement still counts facebook (likes/comments are real measurements).
  const engKeys = hub.metrics.engagement.perPlatform.map((p) => p.platformKey).sort();
  assert.deepEqual(engKeys, ['facebook', 'tiktok']);
  closeDatabase();
});

// Bluesky remains excluded from the views flow (genuinely has no impressions).
test('hub: bluesky is still excluded from postViews (no impression metric)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'bluesky', 'bluesky');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnapshot(db, A1, 'tiktok', 'tiktok', '2026-05-25', { followers: 10 });
  seedPost(db, A1, 'bluesky', 'bluesky', '2026-05-20T12:00:00.000Z', { likes: 8, comments: 2, views: 0 });
  seedPost(db, A1, 'tiktok', 'tiktok', '2026-05-20T12:00:00.000Z', { likes: 50, comments: 5, views: 9000 });

  const hub = loadTrendsHub(A1, { rangeDays: 90, group: 'daily' });
  const viewKeys = hub.metrics.postViews.perPlatform.map((p) => p.platformKey);
  assert.deepEqual(viewKeys, ['tiktok'], 'bluesky excluded from postViews');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// markersOnly: single loadTrends() execution + classic-mode markers/modules
// ---------------------------------------------------------------------------

test('hub markersOnly: metrics are honest-empty, markers and modules still returned', () => {
  // Verifies that markersOnly:true fast path returns the correct structure:
  // - All metrics are { empty:true, reason } (skipped computation)
  // - markers.releases is populated from the releases table (NOT empty)
  // - modules (placementImpact, releaseLift) are returned (may be empty when no data)
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', { followers: 100 });
  // Seed a release that falls within the 90-day window.
  const relId = seedRelease(db, A1, 'Classic Single', '2026-05-01');
  seedMetricPoint(db, relId, 'spotify', '2026-05-02', 500);

  const hub = loadTrendsHub(A1, { rangeDays: 90, markersOnly: true });
  assert.equal(hub.artist.name, 'Hub Artist', 'artist is populated');
  assert.ok(hub.rangeEnd, 'rangeEnd resolved without loadTrends()');
  assert.ok(hub.rangeStart, 'rangeStart derived from rangeEnd');

  // All metrics are honest-empty in markersOnly mode.
  for (const key of ['followers', 'engagement', 'postViews', 'postsPublished', 'streamsTotal',
    'streamsPerPlatform', 'monthlyListeners', 'pitchesSent', 'pitchesAccepted']) {
    assert.equal(hub.metrics[key].empty, true, `${key} is empty in markersOnly mode`);
    assert.match(hub.metrics[key].reason, /markersOnly/, `${key} reason explains why`);
  }

  // Release markers are present — this is the key regression test.
  assert.ok(hub.markers.releases.length > 0, 'release markers populated even in markersOnly mode');
  const marker = hub.markers.releases[0];
  assert.equal(marker.title, 'Classic Single', 'marker carries the release title');
  assert.equal(marker.date, '2026-05-01', 'marker carries the release date');

  // Modules are present (releaseLift may be empty without 2 releases, but the
  // key is that the fields are present and not null).
  assert.ok(hub.modules.placementImpact !== undefined, 'placementImpact module returned');
  assert.ok(hub.modules.releaseLift !== undefined, 'releaseLift module returned');
  closeDatabase();
});

test('hub markersOnly: loadTrends() executes ZERO times (single-execution proof)', () => {
  // Instrument loadTrends() by temporarily replacing it in the require cache
  // and counting invocations. markersOnly:true must not call it at all — the
  // caller (classic-mode renderer) is responsible for the one loadTrends() call
  // via the separate trends.load IPC channel.
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnapshot(db, A1, 'spotify', 'spotify', '2026-05-20', { monthlyListeners: 1000 });
  seedRelease(db, A1, 'Counter Test Song', '2026-05-10');

  const trendsReadModelPath = require.resolve(
    '../electron/v2/read-models/trends-read-model'
  );
  const real = require(trendsReadModelPath);
  let callCount = 0;
  const origLoadTrends = real.loadTrends;
  real.loadTrends = function (...args) {
    callCount += 1;
    return origLoadTrends(...args);
  };
  // Bust the hub read model's cached require so it picks up the patched module.
  const hubPath = require.resolve('../electron/v2/read-models/trends-hub-read-model');
  delete require.cache[hubPath];
  const { loadTrendsHub: freshHub } = require(hubPath);

  freshHub(A1, { rangeDays: 90, markersOnly: true });
  assert.equal(callCount, 0, 'loadTrends() NOT called when markersOnly:true');

  // Sanity check: without markersOnly, loadTrends() IS called (hub mode baseline).
  callCount = 0;
  freshHub(A1, { rangeDays: 90 });
  assert.equal(callCount, 1, 'loadTrends() called exactly once in full hub mode');

  // Restore the original for subsequent tests.
  real.loadTrends = origLoadTrends;
  delete require.cache[hubPath];
  closeDatabase();
});
