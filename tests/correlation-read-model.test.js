'use strict';

// Correlation read model tests (Phase 2.5, DESIGN-SPEC.md §5 row 1).
//
// Exercises computeImpactWindow + computeLeadLag from correlation-read-
// model.js. Covers:
//   - synthetic step-function fixtures with a KNOWN lift value
//   - synthetic lagged fixtures (series B = series A shifted k days) with a
//     KNOWN bestLag
//   - insufficient pre-window capture → notComputable (NEVER a fabricated 0
//     baseline — the B8 lesson, docs/v5-redesign/ARCHAEOLOGY.md)
//   - n<10 aligned-days exclusion for computeLeadLag (DESIGN-SPEC §4.3)
//   - determinism under an injected `now`
//   - EMPTY / notComputable on a missing account

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'correlation-read-model-'));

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
  computeImpactWindow,
  computeLeadLag,
  METRIC_KEYS,
  METRIC_TEMPORAL_TYPE,
  MIN_ALIGNED_DAYS,
  MIN_BASELINE_BLOCKS,
  NULL_TEST_ALPHA,
  BOOTSTRAP_STABILITY_MIN,
  _pearson,
  _resolveMetricSeries,
} = require('../electron/v2/read-models/correlation-read-model');
// The one place a LEVEL series is differenced — B1b's censoring lives there, so
// the series pins below assert against it rather than re-implementing it.
const IS = require('../electron/v2/read-models/_interval-stats');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `correlation-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-06-01T10:00:00.000Z';
const A1 = 'aaaaaaaa-0000-0000-0000-0000000corr1';

function seedAccount(db, id = A1, name = 'Corr Artist') {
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

function seedSnapshot(db, accountId, platformKey, basePlatform, date, followers) {
  db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, monthly_listeners, listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, '{}')
  `).run(accountId, platformKey, basePlatform, date, `${date}T08:00:00.000Z`, followers);
}

let _postCounter = 0;
function seedPost(db, accountId, platformKey, basePlatform, publishedAt, metrics = {}) {
  _postCounter++;
  const ext = `${platformKey}-${_postCounter}`;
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
  return info.lastInsertRowid;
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

// Build N consecutive daily follower snapshots starting at `startDate`, one
// value per day from `values` (values[i] applies to startDate + i days).
function seedDailyFollowers(db, accountId, platformKey, basePlatform, startDate, values) {
  const start = new Date(`${startDate}T00:00:00Z`);
  values.forEach((v, i) => {
    const d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
    seedSnapshot(db, accountId, platformKey, basePlatform, d.toISOString().slice(0, 10), v);
  });
}

// Build N consecutive daily posts (one per day) whose engagement (likes+comments)
// equals `values[i]` on day i (published_at = startDate + i days, at noon so the
// UTC date portion never spills into the neighbouring day).
function seedDailyEngagement(db, accountId, platformKey, basePlatform, startDate, values) {
  const start = new Date(`${startDate}T00:00:00Z`);
  values.forEach((v, i) => {
    const d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
    const iso = `${d.toISOString().slice(0, 10)}T12:00:00.000Z`;
    seedPost(db, accountId, platformKey, basePlatform, iso, { likes: v, comments: 0, views: 1 });
  });
}

// ---------------------------------------------------------------------------
// Sanity: METRIC_KEYS + missing account / DB
// ---------------------------------------------------------------------------

test('METRIC_KEYS exposes exactly the documented hub-aligned metrics', () => {
  // A8 (2026-08-27 engine audit): `monthlyListeners` joined the set. Timing's
  // panel had been advertising a post-views-vs-monthly-listeners lead-lag that
  // this engine could not compute at all, because the key was not accepted —
  // a permanently unanswerable question presented as a live one.
  assert.deepEqual(
    [...METRIC_KEYS].sort(),
    ['engagement', 'followers', 'monthlyListeners', 'postViews', 'streamsTotal'].sort(),
  );
});

test('METRIC_TEMPORAL_TYPE classifies every metric key, and only levels may be differenced', () => {
  // A2: the single fact that decides whether a series may be differenced. A
  // publish-date cohort (engagement/postViews) and an already-differenced flow
  // (streamsTotal) must never be differenced again.
  for (const key of METRIC_KEYS) {
    assert.ok(METRIC_TEMPORAL_TYPE[key], `${key} must declare a temporal type`);
  }
  assert.equal(METRIC_TEMPORAL_TYPE.followers, 'level');
  assert.equal(METRIC_TEMPORAL_TYPE.monthlyListeners, 'level');
  assert.equal(METRIC_TEMPORAL_TYPE.streamsTotal, 'flow-censored');
  assert.equal(METRIC_TEMPORAL_TYPE.engagement, 'flow-exact');
  assert.equal(METRIC_TEMPORAL_TYPE.postViews, 'flow-exact');
});

test('computeImpactWindow: nonexistent account (valid empty DB) → notComputable (never throws)', () => {
  freshDb();
  const res = computeImpactWindow('aaaaaaaa-0000-0000-0000-00000000miss', {
    event: { type: 'milestone', date: '2026-05-01' },
    metricKey: 'followers',
  });
  // The DB exists but the account doesn't — the hub's own account guard
  // returns its EMPTY spread, which _resolveMetricSeries reads as "no data".
  assert.equal(res.notComputable.reason, 'no-metric-data');
  assert.equal(res.lift, null);
  assert.deepEqual(res.preWindow, []);
  assert.deepEqual(res.postWindow, []);
  closeDatabase();
});

test('computeImpactWindow: no DB bootstrapped at all → notComputable', () => {
  closeDatabase();
  const res = computeImpactWindow('aaaaaaaa-0000-0000-0000-00000000miss', {
    event: { type: 'milestone', date: '2026-05-01' },
    metricKey: 'followers',
  });
  assert.equal(res.notComputable.reason, 'no-database-or-account');
});

test('computeImpactWindow: null accountId → notComputable', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const res = computeImpactWindow(null, { event: { type: 'milestone', date: '2026-05-01' }, metricKey: 'followers' });
  assert.equal(res.notComputable.reason, 'no-database-or-account');
  closeDatabase();
});

test('computeLeadLag: nonexistent account (valid empty DB) → notComputable (never throws)', () => {
  freshDb();
  const res = computeLeadLag('aaaaaaaa-0000-0000-0000-00000000miss', { metricA: 'followers', metricB: 'engagement' });
  assert.equal(res.notComputable.reason, 'no-metric-data');
  assert.equal(res.bestLag, null);
  assert.deepEqual(res.byLag, []);
  closeDatabase();
});

test('computeLeadLag: no DB bootstrapped at all → notComputable', () => {
  closeDatabase();
  const res = computeLeadLag('aaaaaaaa-0000-0000-0000-00000000miss', { metricA: 'followers', metricB: 'engagement' });
  assert.equal(res.notComputable.reason, 'no-database-or-account');
});

// ---------------------------------------------------------------------------
// computeImpactWindow — KNOWN lift from a step-function fixture
// ---------------------------------------------------------------------------

test('impact window: step-function post-event lift matches the exact known value (level metric)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Flat 1000 followers for 5 days pre-event, then a step to 1200 for 5 days
  // post-event. Anchor date is the milestone's date; windowDays=5 so the
  // pre-window is exactly the 5 flat days and the post-window is exactly the
  // 5 stepped days.
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-01', [1000, 1000, 1000, 1000, 1000]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-06', [1200, 1200, 1200, 1200, 1200]);
  seedMilestone(db, A1, 'dddddddd-0000-0000-0000-000000000m01', '2026-05-06', 'Big push');

  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', id: 'dddddddd-0000-0000-0000-000000000m01' },
    metricKey: 'followers',
    windowDays: 5,
  });

  assert.equal(res.notComputable, null);
  assert.equal(res.anchorDate, '2026-05-06');
  assert.equal(res.baseline.method, 'carry-forward');
  // Level metric: lift = last postWindow value (1200) − last preWindow value (1000) = 200.
  assert.equal(res.lift, 200);

  // ── A6 · THIS ASSERTION USED TO PIN 4%, AND 4% WAS WRONG ─────────────────
  // The old denominator was the carry-forward baseline REPEATED once per
  // post-window day: 1000 × 5 = 5000, giving 200/5000 = 4%. That is not a
  // percentage of anything real. A level's baseline is the level itself —
  // 1000 followers — not "5000 follower-days". The old number also made the
  // SAME +200 followers report a different percent for every window length,
  // which the next test proves is now impossible.
  // Correct: (1200 − 1000) / 1000 = 20%.
  assert.equal(res.liftPct, 20, 'a level lift is change-over-level: 200/1000 = 20%');
  assert.equal(res.liftPctReason, null);

  // ── A4 · significance is now measured in COMPARABLE UNITS ────────────────
  // The old code compared a post-window aggregate against the MAD of
  // pre-window DAILY VALUES, and returned POSITIVE_INFINITY ("maximally
  // significant") whenever the pre-window was flat. This fixture has only ten
  // days of history in total, so there are not four equivalent-duration
  // baseline windows to judge the post window against — and the honest answer
  // to "is this unusual?" on ten days of data is that we cannot say.
  assert.equal(res.significance.method, 'MAD-vs-equivalent-windows');
  assert.equal(res.significance.score, null);
  assert.equal(res.significance.significant, false);
  assert.equal(res.significance.unavailable, 'insufficient-comparable-baseline-windows');
  assert.ok(res.significance.baselineWindows < MIN_BASELINE_BLOCKS);
  assert.equal(res.timeBasis.basis, 'central-day'); // 2026-09-27 optimize-16 D13
  closeDatabase();
});

test('A6: a level lift percent is INVARIANT under window length (the defect the 4% pin encoded)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // 10 flat days at 1000, then 10 flat days at 1200. The step is +200 off a
  // level of 1000 no matter how wide a window we look through.
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-04-21',
    [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-01',
    [1200, 1200, 1200, 1200, 1200, 1200, 1200, 1200, 1200, 1200]);

  const at5 = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-01' }, metricKey: 'followers', windowDays: 5,
  });
  const at10 = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-01' }, metricKey: 'followers', windowDays: 10,
  });

  assert.equal(at5.lift, 200);
  assert.equal(at10.lift, 200);
  assert.equal(at5.liftPct, 20);
  assert.equal(at10.liftPct, 20);
  // Under the old repeated-level denominator these were 4% and 2% for the
  // identical movement.
  assert.equal(at5.liftPct, at10.liftPct,
    'the same +200 off the same 1000 must not report a different percent per window length');
  closeDatabase();
});

test('A4 threshold: a perfectly flat baseline is "baseline-variation-unavailable", NEVER infinite significance', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // 30 days of a perfectly flat 1000, then a step to 1200. There are plenty of
  // equivalent-duration baseline windows (6 × 5 days) and every one of them has
  // a change of exactly 0 — so the baseline distribution has ZERO SPREAD.
  const flat = new Array(30).fill(1000);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-04-01', flat);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-01', [1200, 1200, 1200, 1200, 1200]);

  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-01' }, metricKey: 'followers', windowDays: 5,
  });

  assert.equal(res.notComputable, null);
  assert.ok(res.significance.baselineWindows >= MIN_BASELINE_BLOCKS,
    'the fixture must clear the block-count gate so the SPREAD gate is what fires');
  assert.equal(res.significance.unavailable, 'baseline-variation-unavailable');
  assert.equal(res.significance.score, null);
  assert.equal(res.significance.significant, false);
  assert.notEqual(res.significance.score, Infinity);
  assert.equal(res.significance.baselineSpread, 0);
  closeDatabase();
});

test('A4 threshold: MIN_BASELINE_BLOCKS-1 comparable windows refuses; enough windows scores', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // A wobbling baseline (so the spread is non-zero) long enough to produce
  // exactly MIN_BASELINE_BLOCKS equivalent 5-day windows before the anchor,
  // then a step. windowDays=5 ⇒ 5 × MIN_BASELINE_BLOCKS days of pre-history.
  // +1 leading day: a LEVEL block needs a capture STRICTLY BEFORE its own start
  // to have a change to measure, so the oldest block needs one day of runway.
  // The wobble must be APERIODIC: a period-4 pattern read through 5-day blocks
  // produces identical block changes, i.e. a zero-spread baseline, which is a
  // different refusal (see the flat-baseline test above).
  const pre = [];
  let wob = 42;
  for (let i = 0; i < 5 * MIN_BASELINE_BLOCKS + 1; i++) {
    wob = (wob * 1103515245 + 12345) % 2147483648;
    pre.push(1000 + i * 4 + (wob % 19));
  }
  const start = new Date(Date.parse('2026-05-01T00:00:00Z') - pre.length * 86400000)
    .toISOString().slice(0, 10);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', start, pre);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-01', [3000, 3000, 3000, 3000, 3000]);

  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-01' }, metricKey: 'followers', windowDays: 5,
  });
  assert.equal(res.significance.baselineWindows, MIN_BASELINE_BLOCKS);
  assert.equal(res.significance.unavailable, null);
  assert.ok(Number.isFinite(res.significance.score));
  assert.equal(res.significance.significant, true, 'a jump to 3000 off a ~1000 wobble is unusual');

  // One window short of the floor: the same shape with one fewer baseline block.
  freshDb();
  const db2 = getDb();
  seedAccount(db2);
  seedPlatform(db2, A1, 'instagram', 'instagram');
  const shortPre = pre.slice(5);
  const start2 = new Date(Date.parse('2026-05-01T00:00:00Z') - shortPre.length * 86400000)
    .toISOString().slice(0, 10);
  seedDailyFollowers(db2, A1, 'instagram', 'instagram', start2, shortPre);
  seedDailyFollowers(db2, A1, 'instagram', 'instagram', '2026-05-01', [3000, 3000, 3000, 3000, 3000]);
  const res2 = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-01' }, metricKey: 'followers', windowDays: 5,
  });
  assert.equal(res2.significance.baselineWindows, MIN_BASELINE_BLOCKS - 1);
  assert.equal(res2.significance.unavailable, 'insufficient-comparable-baseline-windows');
  assert.equal(res2.significance.score, null);
  closeDatabase();
});

test('A6: a near-zero level baseline refuses the percent with a typed reason', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // 1 → 19 followers is the "+1800%" class the surge model guards separately.
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-04-26', [1, 1, 1, 1, 1]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-01', [19, 19, 19, 19, 19]);
  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-01' }, metricKey: 'followers', windowDays: 5,
  });
  assert.equal(res.lift, 18);
  assert.equal(res.liftPct, null);
  assert.equal(res.liftPctReason, 'near-zero-baseline');
  closeDatabase();
});

test('impact window: step-function lift matches exact known value (flow metric, engagement)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Flat engagement of 10/day for 5 days, then a step to 50/day for 5 days.
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-01', [10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-06', [50, 50, 50, 50, 50]);
  seedMilestone(db, A1, 'dddddddd-0000-0000-0000-000000000m02', '2026-05-06', 'Viral moment');

  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', id: 'dddddddd-0000-0000-0000-000000000m02' },
    metricKey: 'engagement',
    windowDays: 5,
  });

  assert.equal(res.notComputable, null);
  assert.equal(res.baseline.method, 'pre-mean');
  // pre-mean = 10/day; baseline projected flat 10/day × 5 days = 50.
  // postSum = 50×5 = 250. lift = 250 − 50 = 200.
  assert.equal(res.lift, 200, 'EXACT known lift: postSum(250) - baselineSum(50) = 200');
  // A FLOW's percent denominator was already right: the expected TOTAL over the
  // same duration. Only the LEVEL branch (A6) was wrong.
  assert.equal(res.liftPct, 400, '200 / |50 baseline total| * 100 = 400%');
  // A4: ten days of history cannot furnish four comparable 5-day baseline
  // windows, so significance is honestly withheld rather than asserted.
  assert.equal(res.significance.unavailable, 'insufficient-comparable-baseline-windows');
  assert.equal(res.significance.significant, false);
  closeDatabase();
});

test('impact window: event.date (explicit) is honored over a DB lookup', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-01', [10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-06', [50, 50, 50, 50, 50]);

  const res = computeImpactWindow(A1, {
    event: { type: 'post', date: '2026-05-06' }, // no id — date wins directly
    metricKey: 'engagement',
    windowDays: 5,
  });
  assert.equal(res.anchorDate, '2026-05-06');
  assert.equal(res.notComputable, null);
  closeDatabase();
});

test('impact window: release event resolves its anchor via stream-lift.js _resolveAnchor (release_date)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-01', [10, 10, 10, 10, 10]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-06', [50, 50, 50, 50, 50]);
  const releaseId = seedRelease(db, A1, 'New Single', '2026-05-06');

  const res = computeImpactWindow(A1, {
    event: { type: 'release', id: releaseId },
    metricKey: 'engagement',
    windowDays: 5,
  });
  assert.equal(res.anchorDate, '2026-05-06', 'anchor resolved from releases.release_date');
  assert.equal(res.notComputable, null);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// B8 honesty law — insufficient pre-window → notComputable, NEVER a
// fabricated 0 baseline.
// ---------------------------------------------------------------------------

test('impact window: insufficient pre-window capture → notComputable (never a fabricated 0 baseline)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Only ONE pre-event data point (MIN_PRE_POINTS = 3) — too thin to trust.
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-05', 1000);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-06', [1200, 1200, 1200]);
  seedMilestone(db, A1, 'dddddddd-0000-0000-0000-000000000m03', '2026-05-06', 'Thin pre-window');

  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', id: 'dddddddd-0000-0000-0000-000000000m03' },
    metricKey: 'followers',
    windowDays: 5,
  });
  assert.notEqual(res.notComputable, null);
  assert.match(res.notComputable.reason, /insufficient-pre-window-capture/);
  assert.equal(res.lift, null, 'never a fabricated 0 — lift stays null');
  assert.equal(res.baseline, null);
  closeDatabase();
});

test('impact window: zero pre-window points → notComputable', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-06', [1200, 1200, 1200]);
  seedMilestone(db, A1, 'dddddddd-0000-0000-0000-000000000m04', '2026-05-06', 'No pre-window at all');

  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', id: 'dddddddd-0000-0000-0000-000000000m04' },
    metricKey: 'followers',
    windowDays: 5,
  });
  assert.equal(res.notComputable.reason, 'insufficient-pre-window-capture (0 of 5 days)');
  assert.equal(res.lift, null);
  closeDatabase();
});

test('impact window: unresolvable event date → notComputable', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', id: 'dddddddd-0000-0000-0000-nonexistent1' },
    metricKey: 'followers',
  });
  assert.equal(res.notComputable.reason, 'event-date-not-resolvable');
  closeDatabase();
});

test('impact window: unknown metric key → notComputable', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-01' },
    metricKey: 'notARealMetric',
  });
  assert.equal(res.notComputable.reason, 'unknown-metric-key');
  closeDatabase();
});

test('impact window: no metric data at all → notComputable (no-metric-data)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-01' },
    metricKey: 'followers',
  });
  assert.equal(res.notComputable.reason, 'no-metric-data');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Determinism under an injected `now` (computeLeadLag's window anchor)
// ---------------------------------------------------------------------------

test('impact window: deterministic across repeated calls with the same inputs', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-01', [1000, 1000, 1000, 1000, 1000]);
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-06', [1200, 1200, 1200, 1200, 1200]);
  seedMilestone(db, A1, 'dddddddd-0000-0000-0000-000000000m05', '2026-05-06', 'Determinism check');

  const opts = {
    event: { type: 'milestone', id: 'dddddddd-0000-0000-0000-000000000m05' },
    metricKey: 'followers',
    windowDays: 5,
  };
  const first = computeImpactWindow(A1, opts);
  const second = computeImpactWindow(A1, opts);
  assert.deepEqual(first, second);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// computeLeadLag — KNOWN lag from a synthetic shifted-series fixture
// ---------------------------------------------------------------------------

test('A2/A3 lead-lag: an exactly-lagged pair recovers the true lag and PASSES both gates', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'spotify', 'spotify');

  // THE FIXTURE, REBUILT (2026-08-27 engine audit, A2).
  //
  // The old version of this test built metric B as a CUMULATIVE LEVEL and
  // relied on the engine differencing it. But `engagement` is a PUBLISH-DATE
  // COHORT: trends-hub attributes a post's own metrics to the day it was
  // published. Differencing it was the defect, not the method, so a fixture
  // that only passed BECAUSE of the differencing was pinning the bug.
  //
  // Rebuilt honestly:
  //   metricA = followers      LEVEL, captured daily ⇒ each interval is one day
  //                            and its rate is that day's real follower change.
  //   metricB = engagement     FLOW-EXACT, one post per day carrying that day's
  //                            engagement outright.
  // B's value on day d is set to A's follower change on day d−LAG, so "B
  // follows A by LAG days" is true by construction.
  //
  // The daily change sequence must be APERIODIC. A periodic one (e.g.
  // `i%5`/`i%7`) genuinely cannot distinguish lag k from lag k+period, and the
  // circular-shift null test correctly refuses to claim a lag on it — a real
  // property of periodic data, not a fixture inconvenience.
  const N = 130;
  const LAG = 3;
  const followerValues = [];
  let level = 1000;
  let lcg = 20260827;
  for (let i = 0; i < N; i++) {
    lcg = (lcg * 1103515245 + 12345) % 2147483648; // deterministic, aperiodic here
    level += 6 + (lcg % 23);
    followerValues.push(level);
  }
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-04-01', followerValues);

  // A's change on day i (i >= 1) is followerValues[i] − followerValues[i-1].
  // Seeding B from 2026-04-01 + LAG + 1 days puts A's change for day 1 on B's
  // day 1 + LAG.
  const bValues = [];
  for (let i = 1; i < N; i++) bValues.push(followerValues[i] - followerValues[i - 1]);
  const bStart = new Date(Date.parse('2026-04-01T00:00:00Z') + (1 + LAG) * 86400000)
    .toISOString().slice(0, 10);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', bStart, bValues);

  const res = computeLeadLag(A1, {
    metricA: 'followers',
    metricB: 'engagement',
    maxLagDays: 7,
    windowDays: 200,
    now: '2026-09-01',
  });

  assert.equal(res.notComputable, null);
  // Both series are captured daily, so the honest lag resolution is 1 day and
  // the grid is every integer lag.
  assert.equal(res.lagResolutionDays, 1);
  assert.equal(res.bestLag, LAG, `bestLag should be exactly ${LAG}`);
  assert.ok(res.correlation > 0.99, `correlation at the true lag should be ~1.0, got ${res.correlation}`);
  assert.ok(res.n >= MIN_ALIGNED_DAYS);
  // A3: the claim is only made because BOTH gates passed, and it is reported as
  // a range around the winning lag rather than as a bare integer.
  assert.equal(res.gate.passed, true);
  assert.ok(res.gate.nullTest.p <= NULL_TEST_ALPHA, `null-test p=${res.gate.nullTest.p}`);
  assert.ok(res.gate.stability.value >= BOOTSTRAP_STABILITY_MIN,
    `argmax stability=${res.gate.stability.value}`);
  assert.deepEqual(res.bestLagRange, [LAG - 0.5, LAG + 0.5]);
  // A2: the reading discloses how much of the data it rests on.
  assert.ok(res.observations.anchorIntervals > 0);
  assert.equal(res.observations.usedAtBestLag, res.n);
  assert.ok(res.observations.fraction > 0 && res.observations.fraction <= 1);
  assert.equal(res.timeBasis.basis, 'central-day'); // 2026-09-27 optimize-16 D13
  for (const entry of res.byLag) {
    assert.ok(entry.n >= MIN_ALIGNED_DAYS, `lag ${entry.lag} has n=${entry.n} < ${MIN_ALIGNED_DAYS}`);
  }
  closeDatabase();
});

test('A3 threshold: two INDEPENDENT series return the correlogram but WITHHOLD the best-lag claim', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Two deterministic pseudo-random series with different, mutually prime
  // periods so no lag carries a real relationship. Under the old code the
  // argmax of |r| was reported as `bestLag` regardless — spurious precision by
  // construction. Now a claim has to survive a circular-shift null test.
  const N = 60;
  const followerValues = [];
  const bValues = [];
  let level = 5000;
  for (let i = 0; i < N; i++) {
    level += 20 + ((i * 37) % 11) - 5;
    followerValues.push(level);
    bValues.push(30 + ((i * 53) % 17));
  }
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-04-01', followerValues);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-04-01', bValues);

  const res = computeLeadLag(A1, {
    metricA: 'followers', metricB: 'engagement', maxLagDays: 10, windowDays: 90, now: '2026-06-15',
  });

  assert.equal(res.notComputable, null);
  // The DESCRIPTIVE correlogram is still returned — withholding the claim is
  // not the same as withholding the data.
  assert.ok(res.byLag.length > 0, 'the correlogram is still shown');
  assert.equal(res.gate.passed, false);
  assert.equal(res.bestLag, null, 'no best-lag claim survives the null test on unrelated series');
  assert.equal(res.bestLagRange, null);
  assert.equal(res.correlation, null);
  assert.ok(res.gate.reason, 'the refusal is typed');
  closeDatabase();
});

test('A3 threshold: a coarse-cadence series coarsens the lag grid to its own resolution', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'spotify', 'spotify');

  // Spotify monthly listeners captured every 7 days — the shape of the owner's
  // real Delia Marsh series (mean gap 12.7 days, only 5% one-day intervals).
  // A 7-day-cadence series cannot resolve a 3-day lag, so it must never be
  // OFFERED one: the grid steps by the median interval.
  const dates = [];
  for (let i = 0; i < 20; i++) {
    dates.push(new Date(Date.parse('2026-03-01T00:00:00Z') + i * 7 * 86400000)
      .toISOString().slice(0, 10));
  }
  dates.forEach((d, i) => {
    db.prepare(`
      INSERT INTO daily_snapshots
        (account_id, platform_key, base_platform, snapshot_date, scraped_at,
         followers, monthly_listeners, listeners, payload_json)
      VALUES (?, 'spotify', 'spotify', ?, ?, NULL, ?, NULL, '{}')
    `).run(A1, d, `${d}T08:00:00.000Z`, 4000 + i * 130 + (i % 3) * 60);
  });
  // A daily engagement series alongside it.
  const bValues = [];
  for (let i = 0; i < 140; i++) bValues.push(40 + ((i * 29) % 13));
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-03-01', bValues);

  const res = computeLeadLag(A1, {
    metricA: 'engagement', metricB: 'monthlyListeners', platformB: 'spotify',
    maxLagDays: 14, windowDays: 160, now: '2026-07-20',
  });

  assert.equal(res.notComputable, null, `unexpected refusal: ${JSON.stringify(res.notComputable)}`);
  assert.equal(res.lagResolutionDays, 7,
    'a 7-day-cadence series resolves lags no finer than 7 days');
  for (const entry of res.byLag) {
    assert.equal(Math.abs(entry.lag % 7), 0, `lag ${entry.lag} is not on the 7-day grid`);
  }
  // A8: monthlyListeners is a first-class metric now, and the coarse side is
  // the one that supplied the anchor windows.
  assert.equal(res.series.b.key, 'monthlyListeners');
  assert.equal(res.series.b.temporalType, 'level');
  assert.equal(res.observations.anchorMetric, 'monthlyListeners');
  closeDatabase();
});

test('A2: an irregularly captured level yields interval observations, not the 1-day-gap subset', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedPlatform(db, A1, 'instagram', 'instagram');

  // 18 listener captures at 12-day intervals — Delia Marsh's real cadence.
  // ZERO of these pairs are one day apart, so the OLD engine (which kept only
  // exactly-one-day-apart pairs) had literally no observations here and said
  // 'insufficient-overlap' while the surface went on advertising the question.
  for (let i = 0; i < 18; i++) {
    const d = new Date(Date.parse('2026-01-05T00:00:00Z') + i * 12 * 86400000)
      .toISOString().slice(0, 10);
    db.prepare(`
      INSERT INTO daily_snapshots
        (account_id, platform_key, base_platform, snapshot_date, scraped_at,
         followers, monthly_listeners, listeners, payload_json)
      VALUES (?, 'spotify', 'spotify', ?, ?, NULL, ?, NULL, '{}')
    `).run(A1, d, `${d}T08:00:00.000Z`, 9000 + i * 210 + (i % 4) * 90);
  }
  const bValues = [];
  for (let i = 0; i < 230; i++) bValues.push(55 + ((i * 41) % 19));
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-01-05', bValues);

  const res = computeLeadLag(A1, {
    metricA: 'engagement', metricB: 'monthlyListeners', platformB: 'spotify',
    maxLagDays: 24, windowDays: 250, now: '2026-08-20',
  });

  assert.equal(res.notComputable, null,
    'an irregularly captured level is analysable as intervals, just not at day resolution');
  assert.equal(res.series.b.medianIntervalDays, 12);
  assert.equal(res.lagResolutionDays, 12);
  assert.ok(res.observations.anchorIntervals >= MIN_ALIGNED_DAYS,
    `only ${res.observations.anchorIntervals} anchor intervals`);
  closeDatabase();
});


test('lead-lag: n<10 aligned days at a lag excludes that lag from byLag', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'spotify', 'spotify');

  // Only 8 days of overlapping data total — every lag offset can produce at
  // most a handful of aligned pairs, all below MIN_ALIGNED_DAYS (10).
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-05-01', [1000, 1010, 1025, 1030, 1050, 1060, 1075, 1090]);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-05-01', [10, 12, 11, 15, 14, 16, 18, 20]);

  const res = computeLeadLag(A1, {
    metricA: 'followers',
    metricB: 'engagement',
    maxLagDays: 5,
    windowDays: 90,
    now: '2026-06-01',
  });
  assert.equal(res.notComputable.reason, 'insufficient-overlap');
  assert.equal(res.bestLag, null);
  assert.deepEqual(res.byLag, []);
  closeDatabase();
});

test('lead-lag: unknown metric key → notComputable', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const res = computeLeadLag(A1, { metricA: 'followers', metricB: 'notReal' });
  assert.equal(res.notComputable.reason, 'unknown-metric-key');
  closeDatabase();
});

test('lead-lag: no metric data → notComputable', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  const res = computeLeadLag(A1, { metricA: 'followers', metricB: 'engagement' });
  assert.equal(res.notComputable.reason, 'no-metric-data');
  closeDatabase();
});

test('lead-lag: deterministic under an injected `now`', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  const N = 30;
  const followerValues = [];
  let level = 1000;
  for (let i = 0; i < N; i++) {
    level += 10 + (i % 4);
    followerValues.push(level);
  }
  seedDailyFollowers(db, A1, 'instagram', 'instagram', '2026-04-01', followerValues);
  const engagementValues = followerValues.map((v) => v / 2 + 3);
  seedDailyEngagement(db, A1, 'instagram', 'instagram', '2026-04-01', engagementValues);

  const opts = { metricA: 'followers', metricB: 'engagement', maxLagDays: 5, windowDays: 90, now: '2026-06-01' };
  const first = computeLeadLag(A1, opts);
  const second = computeLeadLag(A1, opts);
  assert.deepEqual(first, second);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// _pearson unit checks (pure math helper)
// ---------------------------------------------------------------------------

test('_pearson: perfect positive correlation → 1; perfect negative → -1; zero variance → null', () => {
  assert.equal(_pearson([1, 2, 3, 4], [2, 4, 6, 8]), 1);
  assert.equal(_pearson([1, 2, 3, 4], [8, 6, 4, 2]), -1);
  assert.equal(_pearson([1, 1, 1], [1, 2, 3]), null, 'zero variance in x → null, not a fabricated 0');
  assert.equal(_pearson([1], [1]), null, 'n<2 → null');
});

// ---------------------------------------------------------------------------
// EMPTY on missing account (module export sanity)
// ---------------------------------------------------------------------------

test('computeImpactWindow / computeLeadLag never throw on a nonexistent account id', () => {
  freshDb();
  const nonexistent = 'aaaaaaaa-0000-0000-0000-00000000gone';
  assert.doesNotThrow(() => computeImpactWindow(nonexistent, { event: { type: 'milestone', date: '2026-05-01' }, metricKey: 'followers' }));
  assert.doesNotThrow(() => computeLeadLag(nonexistent, { metricA: 'followers', metricB: 'engagement' }));
  closeDatabase();
});

// ---------------------------------------------------------------------------
// B1 · LEVEL-metric membership: a partially-captured day must not fabricate a
// mirrored artifact in the cross-platform total.
// ---------------------------------------------------------------------------

test('B1: a day where only SOME platforms were captured does not collapse a LEVEL total', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Spotify is captured EVERY day and never moves. Instagram is captured only
  // on odd days and never moves either. Nothing in this fixture actually
  // changes, so an honest cross-platform follower total is perfectly flat.
  //
  // The pre-B1 sum took "whichever platforms have a point on this date", so on
  // every even day the total silently lost Instagram's ENTIRE level — a
  // −5000 / +5000 mirrored pair repeating down the series. That is the shape
  // that produced ±1,196,935 artifacts on the owner's real data, and it is what
  // detectRises would have crowned as a rise.
  const days = [];
  for (let i = 1; i <= 12; i++) days.push(`2026-05-${String(i).padStart(2, '0')}`);
  for (const d of days) {
    seedSnapshot(db, A1, 'spotify', 'spotify', d, 1000);
  }
  for (let i = 0; i < days.length; i += 2) {
    seedSnapshot(db, A1, 'instagram', 'instagram', days[i], 5000);
  }

  const series = _resolveMetricSeries(A1, 'followers', null);
  assert.ok(series.length >= 12, 'every captured day is present in the series');

  // Instagram's level is carried forward, so the total is 6000 on EVERY day —
  // including the days Instagram was not captured.
  for (const pt of series) {
    assert.equal(pt.value, 6000, `flat total on ${pt.date}, not a membership swing`);
  }

  // The property that actually matters downstream: zero fabricated movement.
  let maxAbsDelta = 0;
  for (let i = 1; i < series.length; i++) {
    maxAbsDelta = Math.max(maxAbsDelta, Math.abs(series[i].value - series[i - 1].value));
  }
  assert.equal(maxAbsDelta, 0, 'no fabricated interval for detectRises to crown');
  closeDatabase();
});

test('B1: the mirrored artifact also fires on SINGLE-PLATFORM narrowing (instagram + instagram_2)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  // Two accounts on the SAME service. The narrowing strips a trailing _N, so
  // BOTH are summed when a caller asks for base platform 'instagram' — which is
  // why `basePlatform` was never an escape hatch from the membership defect.
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'instagram_2', 'instagram');

  const days = [];
  for (let i = 1; i <= 12; i++) days.push(`2026-05-${String(i).padStart(2, '0')}`);
  for (const d of days) seedSnapshot(db, A1, 'instagram', 'instagram', d, 800);
  for (let i = 0; i < days.length; i += 3) {
    seedSnapshot(db, A1, 'instagram_2', 'instagram', days[i], 200);
  }

  const series = _resolveMetricSeries(A1, 'followers', 'instagram');
  assert.ok(series.length >= 12);
  for (const pt of series) {
    assert.equal(pt.value, 1000, `narrowed total stays whole on ${pt.date}`);
  }
  closeDatabase();
});

test('B1: a FLOW metric is NOT carried forward — a silent day is a real zero', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Two posts, three days apart. A day with no post genuinely contributed no
  // engagement; carrying the previous post's value forward would invent
  // activity that never happened.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-01T12:00:00.000Z', { likes: 10, comments: 0 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-04T12:00:00.000Z', { likes: 40, comments: 0 });

  const series = _resolveMetricSeries(A1, 'engagement', null);
  const byDate = new Map(series.map((p) => [p.date, p.value]));
  assert.equal(byDate.get('2026-05-01'), 10);
  assert.equal(byDate.get('2026-05-04'), 40);
  // The silent days are ABSENT, not carried and not zero-filled into the series.
  assert.equal(byDate.has('2026-05-02'), false, 'flows never carry forward');
  assert.equal(byDate.has('2026-05-03'), false);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// B1b · a platform ENTERING the combined series is not growth (cold audit #2.2)
//
// B1's forward-fill is right about a platform that MISSES a day and silent
// about the day a platform ARRIVES: on its first capture its whole level enters
// the sum in one step, and the difference against the previous day was read as
// movement. Live: instagram_2's first capture minted a +347,096 'rise' on Elias
// Thorne's followers, and Delia Marsh's 2026-08-24 (instagram) and 2026-07-11
// (spotify) entries did the same. Every point of a combined LEVEL series now
// carries the COHORT it is a sum of, and _interval-stats refuses to difference
// across a change in it.
// ---------------------------------------------------------------------------

test('B1b: every point of a combined LEVEL series names the cohort it is a sum OF', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Spotify from day 1 at 100. Instagram joins on day 3 with 1000 — the audit's
  // minimal repro, in the real read model: 100 must not become 1100-as-growth.
  seedSnapshot(db, A1, 'spotify', 'spotify', '2026-05-01', 100);
  seedSnapshot(db, A1, 'spotify', 'spotify', '2026-05-02', 100);
  seedSnapshot(db, A1, 'spotify', 'spotify', '2026-05-03', 100);
  seedSnapshot(db, A1, 'spotify', 'spotify', '2026-05-04', 105);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-03', 1000);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-04', 1000);

  const series = _resolveMetricSeries(A1, 'followers', null);
  const byDate = new Map(series.map((p) => [p.date, p]));
  assert.equal(byDate.get('2026-05-02').value, 100);
  assert.equal(byDate.get('2026-05-03').value, 1100, 'the LEVEL is still honestly reported');
  assert.equal(byDate.get('2026-05-02').cohort, 'spotify');
  assert.equal(byDate.get('2026-05-03').cohort, 'instagram|spotify',
    'the cohort key is the sorted contributor list, so a swap is visible as well as a join');

  // And the interval across the entry is refused, while its neighbours stand.
  const ivs = IS.observationIntervals(series, 'level');
  assert.deepEqual(
    ivs.map((iv) => [iv.startDate, iv.endDate, iv.value]),
    [['2026-05-01', '2026-05-02', 0], ['2026-05-03', '2026-05-04', 5]],
    'no +1000 interval — and the series resumes the moment the cohort is stable',
  );
  assert.equal(ivs.censored.length, 1);
  assert.equal(ivs.censored[0].endDate, '2026-05-03');
  assert.equal(ivs.censored[0].reason, 'platform-cohort-changed');
  closeDatabase();
});

test('B1b: a FLOW series carries no cohort — a contributor joining is a real new flow', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-01T12:00:00.000Z', { likes: 10, comments: 0 });

  const series = _resolveMetricSeries(A1, 'engagement', null);
  assert.ok(series.length >= 1);
  for (const pt of series) {
    assert.equal('cohort' in pt, false, 'flows are never censored, so they are never stamped');
  }
  closeDatabase();
});

// ---------------------------------------------------------------------------
// W1 · a FLOW baseline is a per-day RATE over a real SPAN, not point-count math
// ---------------------------------------------------------------------------

test('W1: a sparse post window is judged over its DAYS, not its number of captures', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Pre window: ten consecutive days, 10 engagement each → a real rate of
  // 10/day. Post window: the SAME ten days' worth of calendar, but only two
  // posts in it, 10 each → 20 units accrued where 100 were expected.
  for (let i = 1; i <= 10; i++) {
    const d = String(i).padStart(2, '0');
    seedPost(db, A1, 'instagram', 'instagram', `2026-05-${d}T12:00:00.000Z`, { likes: 10, comments: 0 });
  }
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-11T12:00:00.000Z', { likes: 10, comments: 0 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-20T12:00:00.000Z', { likes: 10, comments: 0 });

  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-11' },
    metricKey: 'engagement',
    windowDays: 10,
  });

  assert.equal(res.notComputable, null);
  assert.equal(res.baseline.method, 'pre-mean');
  // The OLD point-count arithmetic computed preMean(10) × postWindow.length(2)
  // = 20 against a post total of 20 and reported NO CHANGE — because it counted
  // captures where it needed days. Over ten real days at 10/day the expectation
  // is 100, so the honest reading is a large shortfall.
  assert.ok(res.lift < -50, `a real shortfall, not a fabricated zero (lift=${res.lift})`);
  assert.ok(res.liftPct != null && res.liftPct < -50, `liftPct=${res.liftPct}`);
  closeDatabase();
});

test('W1: the same movement reports the same lift regardless of capture density', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  // A steady 10/day before and a steady 10/day after: whatever the cadence, a
  // flow that did not change must not report a lift.
  for (let i = 1; i <= 20; i++) {
    const d = String(i).padStart(2, '0');
    seedPost(db, A1, 'instagram', 'instagram', `2026-05-${d}T12:00:00.000Z`, { likes: 10, comments: 0 });
  }
  const res = computeImpactWindow(A1, {
    event: { type: 'milestone', date: '2026-05-11' },
    metricKey: 'engagement',
    windowDays: 10,
  });
  assert.equal(res.notComputable, null);
  assert.ok(Math.abs(res.lift) < 1e-6, `an unchanged flow lifts by 0 (got ${res.lift})`);
  closeDatabase();
});
