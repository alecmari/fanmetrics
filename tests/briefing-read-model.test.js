'use strict';

// Briefing read model tests (Phase 2.5, DESIGN-SPEC.md §4.1 / §5 row 2).
//
// Exercises loadBriefing(accountId, opts?) from briefing-read-model.js. Covers:
//   - EMPTY on missing DB / missing account
//   - a known spike + a coincident post → the mover attributes the event
//     (nearestEvent resolves to the post, distanceDays small)
//   - stale platforms populate the honesty block
//   - determinism under an injected `now`
//   - z-score honesty gate (fewer than 4 prior windows → zScore null, never
//     fabricated)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'briefing-read-model-'));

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
  loadBriefing,
  EMPTY,
  MOVER_METRIC_KEYS,
  MIN_ZSCORE_WINDOWS,
} = require('../electron/v2/read-models/briefing-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `briefing-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-06-01T10:00:00.000Z';
const A1 = 'aaaaaaaa-0000-0000-0000-00000brief01';

function seedAccount(db, id = A1, name = 'Briefing Artist') {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedPlatform(db, accountId, platformKey, basePlatform, enabled = 1) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?)
  `).run(accountId, platformKey, basePlatform, enabled, NOW, NOW);
}

function seedSnapshot(db, accountId, platformKey, basePlatform, date, followers) {
  db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, monthly_listeners, listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, '{}')
  `).run(accountId, platformKey, basePlatform, date, `${date}T08:00:00.000Z`, followers);
}

function seedDailyFollowers(db, accountId, platformKey, basePlatform, startDate, values) {
  const start = new Date(`${startDate}T00:00:00Z`);
  values.forEach((v, i) => {
    const d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
    seedSnapshot(db, accountId, platformKey, basePlatform, d.toISOString().slice(0, 10), v);
  });
}

let _postCounter = 0;
function seedPost(db, accountId, platformKey, basePlatform, publishedAt, metrics = {}, caption = null) {
  _postCounter++;
  const ext = `${platformKey}-${_postCounter}`;
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, 'post', ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, ext, `ck-${ext}`, caption, publishedAt, NOW);
  db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, '{}')
  `).run(
    info.lastInsertRowid, NOW,
    metrics.likes != null ? metrics.likes : null,
    metrics.comments != null ? metrics.comments : null,
    metrics.views != null ? metrics.views : null,
  );
  return info.lastInsertRowid;
}

// Build N consecutive daily posts (one per day) whose engagement (likes+comments)
// equals `values[i]` on day i.
function seedDailyEngagement(db, accountId, platformKey, basePlatform, startDate, values) {
  const start = new Date(`${startDate}T00:00:00Z`);
  values.forEach((v, i) => {
    const d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
    const iso = `${d.toISOString().slice(0, 10)}T12:00:00.000Z`;
    seedPost(db, accountId, platformKey, basePlatform, iso, { likes: v, comments: 0, views: 1 });
  });
}

let _relCounter = 0;
function seedRelease(db, accountId, title, releaseDate) {
  _relCounter++;
  const id = `bbbbbbbb-0000-0000-0000-${String(_relCounter).padStart(12, '0')}`;
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)
  `).run(id, accountId, title, releaseDate, `ck-${title.toLowerCase().replace(/\s+/g, '-')}-${_relCounter}`, NOW, NOW);
  return id;
}

function seedMilestone(db, accountId, id, date, label) {
  db.prepare(`
    INSERT INTO milestones (id, account_id, milestone_date, label, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, accountId, date, label, NOW);
}

let _pitchCounter = 0;
function seedPitch(db, accountId, { status, platformKey = 'groover', playlistName = 'Chill Vibes', trackTitle = 'Track A', dateResolved = null, datePitched = null }) {
  _pitchCounter++;
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, pitch_type, credits, curator_name, playlist_name,
       track_title, date_pitched, date_resolved, status, source, payload_json)
    VALUES (?, ?, 'playlist', 0, ?, ?, ?, ?, ?, ?, 'extension', '{}')
  `).run(accountId, platformKey, `Curator ${_pitchCounter}`, playlistName, trackTitle, datePitched, dateResolved, status);
}

// ---------------------------------------------------------------------------
// EMPTY / missing states
// ---------------------------------------------------------------------------

test('briefing: no DB bootstrapped → EMPTY spread', () => {
  closeDatabase();
  const res = loadBriefing(A1);
  assert.deepEqual(res.movers, []);
  assert.deepEqual(res.signals.surges, []);
  assert.deepEqual(res.signals.pitchOutcomes, []);
  assert.deepEqual(res.signals.milestonesCrossed, []);
  assert.deepEqual(res.signals.coverageAlarms, []);
  assert.equal(res.honesty.basedOnPlatforms, 0);
  assert.deepEqual(res.honesty.stalePlatforms, []);
  assert.equal(res.generatedAt, null);
});

test('briefing: missing/unknown accountId → EMPTY spread', () => {
  freshDb();
  const res = loadBriefing('aaaaaaaa-0000-0000-0000-00000000miss');
  assert.deepEqual(res.movers, []);
  assert.equal(res.generatedAt, null);
  closeDatabase();
});

test('briefing: empty account (no data at all) → EMPTY-shaped movers, no throw', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const res = loadBriefing(A1, { now: NOW });
  assert.deepEqual(res.movers, []);
  assert.equal(typeof res.generatedAt, 'string');
  closeDatabase();
});

test('MOVER_METRIC_KEYS exposes exactly the four hub-aligned metrics', () => {
  assert.deepEqual([...MOVER_METRIC_KEYS].sort(), ['engagement', 'followers', 'postViews', 'streamsTotal'].sort());
});

// ---------------------------------------------------------------------------
// Known spike + coincident post → mover attributes the event
// ---------------------------------------------------------------------------

test('briefing: a known engagement spike with a coincident post → the mover nearestEvent attributes it', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Flat engagement of 10/day for the two prior weeks, then a step to 60/day
  // for the current 7-day window (2026-05-26..2026-06-01).
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-05', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-12', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-19', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-26', [10, 10, 10, 10, 10, 60, 10]);

  // A coincident post ("Glass" reel) published the same day as the spike day.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-31T09:00:00.000Z', { likes: 500, comments: 20, views: 10000 }, 'Glass reel drop');

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const engagementMover = res.movers.find((m) => m.metricKey === 'engagement');
  assert.ok(engagementMover, 'engagement mover should be present');
  assert.ok(engagementMover.delta > 0, 'engagement rose this window');
  assert.ok(engagementMover.nearestEvent, 'nearestEvent should resolve to the coincident post');
  assert.equal(engagementMover.nearestEvent.type, 'post');
  assert.ok(engagementMover.nearestEvent.distanceDays <= 3);
  assert.equal(typeof engagementMover.nearestEvent.label, 'string');
  closeDatabase();
});

test('briefing: nearestEvent prefers a release over a post at the same distance (type priority)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-05', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-12', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-19', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-26', [10, 10, 10, 10, 10, 60, 10]);

  // Both a post and a release land on the exact same peak-delta day.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-31T09:00:00.000Z', { likes: 500, comments: 20, views: 10000 }, 'Coincidental post');
  seedRelease(db, A1, 'Glass', '2026-05-31');

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const engagementMover = res.movers.find((m) => m.metricKey === 'engagement');
  assert.ok(engagementMover.nearestEvent);
  assert.equal(engagementMover.nearestEvent.type, 'release', 'release should win the tie over a post');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// EMPTY DB shape — every early exit returns the SAME shape as a real result
// ---------------------------------------------------------------------------

test('briefing: EMPTY export matches the loadBriefing() shape (keys align)', () => {
  // 2026-09-25 optimize-16 w0-4: capture dates (asOfDate, windowStart,
  // dataThrough) split from the build stamp (generatedAt), so a report can date
  // itself from captures instead of the wall clock. 1.9 N2: dataThroughBasis
  // says how dataThrough was set.
  assert.deepEqual(Object.keys(EMPTY).sort(), ['asOfDate', 'dataThrough', 'dataThroughBasis', 'generatedAt', 'honesty', 'movers', 'signals', 'windowStart'].sort());
  assert.deepEqual(Object.keys(EMPTY.signals).sort(), ['coverageAlarms', 'milestonesCrossed', 'pitchOutcomes', 'surges'].sort());
  assert.deepEqual(Object.keys(EMPTY.honesty).sort(), ['basedOnPlatforms', 'stalePlatforms'].sort());
});

// ---------------------------------------------------------------------------
// Stale platforms populate the honesty block
// ---------------------------------------------------------------------------

test('briefing: a stale platform (currentGapDays > 7) with history populates honesty.stalePlatforms', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');

  // instagram: fresh (captured today).
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-06-01', 5000);
  // tiktok: stale — last capture 20 days before `now`.
  seedSnapshot(db, A1, 'tiktok', 'tiktok', '2026-05-12', 3000);

  const res = loadBriefing(A1, { now: NOW });
  assert.ok(res.honesty.basedOnPlatforms >= 1, 'the fresh platform counts toward basedOnPlatforms');
  const stale = res.honesty.stalePlatforms.find((p) => p.platform === 'tiktok');
  assert.ok(stale, 'tiktok should appear in stalePlatforms');
  assert.ok(stale.daysStale > 7);
  closeDatabase();
});

test('briefing: coverage alarms surface the same stale platforms (currentGapDays > 7 with history)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnapshot(db, A1, 'tiktok', 'tiktok', '2026-05-01', 3000);

  const res = loadBriefing(A1, { now: NOW });
  const alarm = res.signals.coverageAlarms.find((a) => a.platform === 'tiktok');
  assert.ok(alarm, 'a >7d-stale platform with history should raise a coverage alarm');
  assert.ok(alarm.currentGapDays > 7);
  closeDatabase();
});

test('briefing: a never-connected platform (no history) does NOT count in basedOnPlatforms or stalePlatforms', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  // Enabled but never captured — no daily_snapshots row at all.
  seedPlatform(db, A1, 'bluesky', 'bluesky');

  const res = loadBriefing(A1, { now: NOW });
  assert.equal(res.honesty.basedOnPlatforms, 0);
  assert.deepEqual(res.honesty.stalePlatforms, []);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// signals: milestonesCrossed, pitchOutcomes
// ---------------------------------------------------------------------------

test('briefing: signals.milestonesCrossed includes only milestones inside the window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedMilestone(db, A1, 'dddddddd-0000-0000-0000-000000000m01', '2026-05-30', 'In window');
  seedMilestone(db, A1, 'dddddddd-0000-0000-0000-000000000m02', '2026-01-01', 'Out of window');

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const labels = res.signals.milestonesCrossed.map((m) => m.label);
  assert.ok(labels.includes('In window'));
  assert.ok(!labels.includes('Out of window'));
  closeDatabase();
});

test('briefing: signals.pitchOutcomes includes accepted/rejected pitches resolved inside the window only', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitch(db, A1, { status: 'accepted', dateResolved: '2026-05-30', playlistName: 'In Window Accept' });
  seedPitch(db, A1, { status: 'rejected', dateResolved: '2026-05-29', playlistName: 'In Window Reject' });
  seedPitch(db, A1, { status: 'accepted', dateResolved: '2026-01-01', playlistName: 'Out Of Window' });
  seedPitch(db, A1, { status: 'pending', dateResolved: null, playlistName: 'Still Pending' });

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const names = res.signals.pitchOutcomes.map((p) => p.playlistName);
  assert.ok(names.includes('In Window Accept'));
  assert.ok(names.includes('In Window Reject'));
  assert.ok(!names.includes('Out Of Window'));
  assert.ok(!names.includes('Still Pending'));
  closeDatabase();
});

// ---------------------------------------------------------------------------
// z-score honesty gate
// ---------------------------------------------------------------------------

test('briefing: fewer than 4 same-length prior windows → zScore null (never fabricated)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Only 10 days of history total — not enough to form 4 full 7-day prior windows.
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-23', [
    1000, 1010, 1020, 1030, 1040, 1050, 1060, 1070, 1080, 1090,
  ]);

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const followerMover = res.movers.find((m) => m.metricKey === 'followers');
  assert.ok(followerMover);
  assert.equal(followerMover.zScore, null, 'thin history must not produce a fabricated z-score');
  closeDatabase();
});

test('briefing: with >= 4 full prior windows, zScore is a finite number for a real step change', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // 5 full 7-day windows of gently-varying small growth (nonzero variance
  // across windows), then the current window steps sharply to +200.
  let level = 1000;
  for (let w = 0; w < 5; w++) {
    const start = new Date('2026-04-06T00:00:00Z');
    start.setUTCDate(start.getUTCDate() + w * 7);
    const weekVals = [];
    // Each week's own delta varies (2, 4, 6, 8, 10 net growth across the 5
    // windows) so the prior-window deltas have real, nonzero variance.
    const stepPerDay = (w + 1);
    for (let d = 0; d < 7; d++) {
      level += stepPerDay;
      weekVals.push(level);
    }
    seedDailyFollowers(db, A1, 'instagram', 'instagram', start.toISOString().slice(0, 10), weekVals);
  }
  // Current window: a sharp step far larger than the prior windows' growth.
  const stepValues = [];
  for (let d = 0; d < 7; d++) { level += 200; stepValues.push(level); }
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-26', stepValues);

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const followerMover = res.movers.find((m) => m.metricKey === 'followers');
  assert.ok(followerMover);
  assert.notEqual(followerMover.zScore, null);
  assert.ok(Number.isFinite(followerMover.zScore));
  assert.ok(followerMover.zScore > 0, 'a step increase should yield a positive z-score');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

test('briefing: deterministic across repeated calls with the same inputs', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-05', [1000, 1005, 1010, 1015, 1020, 1025, 1030]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-12', [1035, 1040, 1045, 1050, 1055, 1060, 1065]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-19', [1070, 1075, 1080, 1085, 1090, 1095, 1100]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-26', [1200, 1210, 1220, 1230, 1240, 1250, 1260]);
  seedMilestone(db, A1, 'dddddddd-0000-0000-0000-000000000m09', '2026-05-28', 'Determinism check');

  const opts = { now: NOW, windowDays: 7 };
  const first = loadBriefing(A1, opts);
  const second = loadBriefing(A1, opts);
  // generatedAt is a wall-clock timestamp captured at call time — strip it
  // before comparing the rest of the (deterministic) payload.
  const { generatedAt: g1, ...rest1 } = first;
  const { generatedAt: g2, ...rest2 } = second;
  assert.deepEqual(rest1, rest2);
  assert.equal(typeof g1, 'string');
  assert.equal(typeof g2, 'string');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// LEVEL-metric membership stability (charter-walk finding #1): a sparsely-
// scraped platform must forward-fill into the cross-platform followers total,
// never fabricate a drop just because it wasn't re-scraped on a given day.
// ---------------------------------------------------------------------------

test('briefing: followers mover forward-fills a sparse platform — no fabricated drop when it stops reporting mid-window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');

  // Instagram: scraped every day, flat at 1000 (zero real change) across
  // three prior windows plus the current window (2026-05-26..2026-06-01).
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-05', [1000, 1000, 1000, 1000, 1000, 1000, 1000]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-12', [1000, 1000, 1000, 1000, 1000, 1000, 1000]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-19', [1000, 1000, 1000, 1000, 1000, 1000, 1000]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-26', [1000, 1000, 1000, 1000, 1000, 1000, 1000]);

  // TikTok: scraped normally through the prior windows (flat at 500), but
  // goes quiet for the LAST THREE DAYS of the current window (2026-05-30
  // through 2026-06-01 have no snapshot at all) — a realistic sparse-cadence
  // gap, not a follower loss.
  seedDailyFollowers(db, A1, 'tiktok', 'tiktok', '2026-05-05', [500, 500, 500, 500, 500, 500, 500]);
  seedDailyFollowers(db, A1, 'tiktok', 'tiktok', '2026-05-12', [500, 500, 500, 500, 500, 500, 500]);
  seedDailyFollowers(db, A1, 'tiktok', 'tiktok', '2026-05-19', [500, 500, 500, 500, 500, 500, 500]);
  // Current window: only 05-26..05-29 scraped (4 points), then silence.
  seedDailyFollowers(db, A1, 'tiktok', 'tiktok', '2026-05-26', [500, 500, 500, 500]);

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const followerMover = res.movers.find((m) => m.metricKey === 'followers');
  assert.ok(followerMover, 'followers mover should be present');
  // Both platforms are flat (zero real change) throughout — the membership-
  // stable total must read as a flat delta, not a fabricated drop from
  // TikTok's carried-but-uncounted 500 on the gap days.
  assert.equal(followerMover.delta, 0, 'forward-filled total must not fabricate a drop from a sparse platform going quiet');
  // The window's "current" value must include TikTok's carried level (500)
  // on top of Instagram's 1000 — i.e. the full 1500 membership, not 1000.
  assert.equal(followerMover.current, 1500, 'current value must carry TikTok\'s last-known level forward, not drop it to 0');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// COHORT CENSORING (2026-08-28 cold audit #2.2's briefing follow-up): a
// platform's FIRST-EVER capture joining the combined followers total mid-
// window must never be read as movement. This is the briefing-side twin of
// correlation-read-model.js's already-fixed +347,096 fabricated "rise"
// defect (B1b) — the followers total's membership changes (instagram-only →
// instagram+tiktok) inside the window, so `current − prior` compares sums
// over two DIFFERENT contributor sets, not one metric's real change.
// ---------------------------------------------------------------------------

test('briefing: a platform joining mid-window must not create a fabricated mover — cohort-change typed reason, never a huge fake delta', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');

  // Instagram: flat 1000 followers every day from well before the window
  // through the window end — a stable, long-tracked platform.
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-01', new Array(32).fill(1000));

  // TikTok: NO history before the window at all. Its FIRST-EVER snapshot
  // lands on 2026-05-28 — day 3 of the current window (05-26..06-01) — at
  // 5000 followers, then stays flat through window end. Naive current−prior
  // arithmetic would read this as a +5000 "rise" that never happened; it is
  // tiktok's whole level entering the combined total in one step.
  seedDailyFollowers(db, A1, 'tiktok', 'tiktok', '2026-05-28', [5000, 5000, 5000, 5000, 5000]);

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const followerMover = res.movers.find((m) => m.metricKey === 'followers');
  assert.ok(followerMover, 'followers mover should still be present (real data exists on both sides)');

  // The raw totals themselves are honest, real numbers...
  assert.equal(followerMover.current, 6000, 'current is the real combined total (1000 instagram + 5000 tiktok)');
  assert.equal(followerMover.prior, 1000, 'prior is the real pre-window total (tiktok had not joined yet)');

  // ...but the DERIVED comparison across the join must be refused, not
  // fabricated into a +5000 / +500% "rise".
  assert.equal(followerMover.delta, null, 'delta must not be current-minus-prior across a cohort change — that is not a real movement');
  assert.equal(followerMover.deltaPct, null, 'deltaPct must likewise be refused, never a fabricated +500%');
  assert.equal(followerMover.deltaPctReason, 'cohort-change', 'typed distinctly from missing/zero/thin — a real baseline exists, it just is not comparable');
  assert.equal(followerMover.zScore, null, 'a z-score built on a cohort-crossing window is equally fabricated and must stay null');
  assert.notEqual(followerMover.delta, 5000, 'the exact fabrication this test guards against');
  closeDatabase();
});

test('briefing: engagement (FLOW) mover does NOT forward-fill — a platform with no post on a date contributes a genuine 0', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');

  // Instagram posts daily at a flat 10/day across prior + current windows.
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-05', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-12', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-19', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-26', [10, 10, 10, 10, 10, 10, 10]);

  // TikTok posts only on the first two days of every window (a genuine
  // absence of posting activity on the remaining days — not a scrape gap).
  seedDailyEngagement(db, A1, 'tiktok', 'tiktok', '2026-05-05', [20, 20]);
  seedDailyEngagement(db, A1, 'tiktok', 'tiktok', '2026-05-12', [20, 20]);
  seedDailyEngagement(db, A1, 'tiktok', 'tiktok', '2026-05-19', [20, 20]);
  seedDailyEngagement(db, A1, 'tiktok', 'tiktok', '2026-05-26', [20, 20]);

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const engagementMover = res.movers.find((m) => m.metricKey === 'engagement');
  assert.ok(engagementMover, 'engagement mover should be present');
  // FLOW semantics: `current` is the window's own sum (not carried forward).
  // TikTok's 5 silent days each contribute a real 0 (no carry-forward for a
  // flow metric) — window sum = 7*10 (instagram) + 2*20 (tiktok) = 110. This
  // proves the total is built from real per-day points only, with no
  // forward-fill inflating TikTok's silent days into phantom activity.
  //
  // Every window (prior and current) has this IDENTICAL shape, so `delta`
  // (current - prior, per the E1 arithmetic fix) is 0 — nothing actually
  // changed window-over-window even though each window's own total is 110.
  // (Previously this test asserted `delta === 110`, i.e. the current window's
  // total presented AS the delta — that was E1's defect, pinned here by
  // mistake; corrected to the honest current-minus-prior value.)
  assert.equal(engagementMover.current, 110, 'flow total must sum only real per-day points, never carry TikTok forward');
  assert.equal(engagementMover.prior, 110, 'the immediately preceding window has the identical real shape');
  assert.equal(engagementMover.delta, 0, 'flow delta is current minus prior — a flat window-over-window shape is a zero delta, not the window\'s own total');
  assert.equal(engagementMover.deltaPct, 0, 'zero delta against a nonzero prior is a real 0%, not null');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Movers cap at 6
// ---------------------------------------------------------------------------

test('briefing: movers list never exceeds 6 entries', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-05', [1000, 1005, 1010, 1015, 1020, 1025, 1030]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-26', [1200, 1210, 1220, 1230, 1240, 1250, 1260]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-05', [10, 10, 10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-26', [50, 50, 50, 50, 50, 50, 50]);

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  assert.ok(res.movers.length <= 6);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Never throws
// ---------------------------------------------------------------------------

test('loadBriefing never throws on a nonexistent account id', () => {
  freshDb();
  const nonexistent = 'aaaaaaaa-0000-0000-0000-00000000gone';
  assert.doesNotThrow(() => loadBriefing(nonexistent, { now: NOW }));
  closeDatabase();
});

test('MIN_ZSCORE_WINDOWS is exported and is a positive integer', () => {
  assert.ok(Number.isInteger(MIN_ZSCORE_WINDOWS) && MIN_ZSCORE_WINDOWS > 0);
});
