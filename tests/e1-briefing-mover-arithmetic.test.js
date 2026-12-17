'use strict';

// E1 — briefing flow-mover arithmetic defect (electron/v2/read-models/briefing-read-model.js).
//
// Confirmed by a cold Codex audit against a production DB copy
// (loadBriefing(deliaId, {windowDays:7, now:'2026-08-27'})):
//   Delia streams  current 6,744  / prior 39,838 → engine said delta 6,744, +16.9%;
//                                                     CORRECT is -33,094, -83.1%.
//   Elias streams     current 7,723  / prior 7,372   → engine said +104.8%;
//                                                     CORRECT is +4.8%.
//
// ROOT CAUSE: for a FLOW metric, `_windowDelta` returns the current window's
// own SUM (not a window-over-window difference — only the LEVEL-metric branch
// of `_windowDelta` computes an actual delta). `_buildMover` published that
// sum directly as `delta`, and `deltaPct` divided it by `prior` instead of
// dividing `(current - prior)` by `prior` — i.e. the current total was
// presented as the change, and the `- prior` term was missing from the
// percent entirely. This also corrupted the `_rankScore` fallback ranking
// (used whenever zScore is null), since it sorts by |deltaPct|.
//
// These fixtures mirror the ground-truth numbers above using `engagement` and
// `postViews` (both flow metrics, like `streamsTotal`) so the test suite does
// not depend on the streaming-import schema.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-briefing-mover-'));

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
const { loadBriefing } = require('../electron/v2/read-models/briefing-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `e1-briefing-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// windowDays:7, now 2026-06-01 → current window 05-26..06-01, immediately
// preceding (prior) window 05-19..05-25. Mirrors briefing-read-model.test.js's
// own fixture clock so both files exercise the identical window math.
const NOW = '2026-06-01T10:00:00.000Z';
const A1 = 'aaaaaaaa-0000-0000-0000-00000e1br01';

function seedAccount(db, id = A1, name = 'E1 Briefing Artist') {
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

let _postCounter = 0;
// One post on `date`, contributing `likes` to the engagement flow and `views`
// to the postViews flow — kept in one row per day so each fixture only has to
// name the day and the metric it cares about; the other metric defaults to 0
// and never leaks into a scenario it isn't part of.
//
// post_type: HARD-019's capability gate (electron/v2/read-models/
// _metric-capability.js) keys view-bearing-ness on (base_platform, post_type)
// — Instagram only reports views for reel/video shapes, never for a static
// image/post. A fixture that wants its `views` to actually reach the
// postViews flow must carry a view-bearing shape, exactly like a real IG
// video/reel row does; a flat 'post' type here would silently zero out every
// postViews fixture under the gate. Non-Instagram platforms (or callers not
// exercising postViews) are unaffected since the gate is Instagram-only.
function seedPost(db, accountId, platformKey, basePlatform, date, { likes = 0, views = 0 } = {}) {
  _postCounter++;
  const ext = `${platformKey}-e1-${_postCounter}`;
  const publishedAt = `${date}T12:00:00.000Z`;
  const postType = views > 0 ? 'video' : 'post';
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, ext, `ck-${ext}`, postType, publishedAt, NOW);
  db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, 0, ?4, '{}')
  `).run(info.lastInsertRowid, NOW, likes, views);
}

// ---------------------------------------------------------------------------
// Delia scenario: current 6,744 / prior 39,838 → -83.1% (engine said +16.9%)
// ---------------------------------------------------------------------------

test('E1: flow mover delta/deltaPct — current 6744 / prior 39838 → -33094 / -83.1% (not the buggy +16.9%)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Prior window (05-19..05-25): engagement sums to 39838.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-19', { likes: 39838 });
  // Current window (05-26..06-01): engagement sums to 6744.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-27', { likes: 6744 });

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const mover = res.movers.find((m) => m.metricKey === 'engagement');
  assert.ok(mover, 'engagement mover should be present');
  assert.equal(mover.current, 6744);
  assert.equal(mover.prior, 39838);
  assert.equal(mover.delta, -33094, 'delta must be current - prior, never the current window\'s own total');
  assert.equal(mover.deltaPct, -83.1, 'deltaPct must reflect the drop, not the buggy current/prior*100 (+16.9%)');
  assert.notEqual(mover.delta, mover.current, 'delta must never equal the raw current-window total (the E1 defect)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Elias scenario: current 7,723 / prior 7,372 → +4.8% (engine said +104.8%)
// ---------------------------------------------------------------------------

test('E1: flow mover delta/deltaPct — current 7723 / prior 7372 → +351 / +4.8% (not the buggy +104.8%)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Prior window (05-19..05-25): postViews sums to 7372.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-20', { views: 7372 });
  // Current window (05-26..06-01): postViews sums to 7723.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-28', { views: 7723 });

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const mover = res.movers.find((m) => m.metricKey === 'postViews');
  assert.ok(mover, 'postViews mover should be present');
  assert.equal(mover.current, 7723);
  assert.equal(mover.prior, 7372);
  assert.equal(mover.delta, 351, 'delta must be current - prior');
  assert.equal(mover.deltaPct, 4.8, 'deltaPct must be the modest real gain, not the buggy +104.8% (current/prior*100)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Absent prior → deltaPct null with a typed reason (absence is never zero)
// ---------------------------------------------------------------------------

test('E1: no prior-window data at all → deltaPct null with reason "missing" (delta also null — never fabricated)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // ONLY the current window has any post at all — the prior window is
  // entirely without data (not a measured zero; genuinely absent).
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-27', { likes: 500 });

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const mover = res.movers.find((m) => m.metricKey === 'engagement');
  assert.ok(mover, 'engagement mover should be present (current window has data)');
  assert.equal(mover.current, 500);
  assert.equal(mover.prior, null, 'prior window has no data at all');
  assert.equal(mover.delta, null, 'delta cannot be stated without a prior baseline — absence is never zero');
  assert.equal(mover.deltaPct, null);
  assert.equal(mover.deltaPctReason, 'missing', 'typed reason distinguishes an absent baseline from a measured zero');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Measured-zero prior → deltaPct null with reason "zero", delta stays real
// ---------------------------------------------------------------------------

test('E1: a measured-zero prior window → deltaPct null with reason "zero" (never Infinity), delta stays a real number', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Prior window has a real post whose engagement is a genuine 0 (a
  // published post with zero likes/comments — a measured zero, not absence).
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-19', { likes: 0 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-27', { likes: 250 });

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const mover = res.movers.find((m) => m.metricKey === 'engagement');
  assert.ok(mover);
  assert.equal(mover.prior, 0);
  assert.equal(mover.delta, 250, 'delta is a real, computable number even when the baseline was zero');
  assert.equal(mover.deltaPct, null, 'a percent against a zero baseline is undefined');
  assert.equal(mover.deltaPctReason, 'zero');
  assert.notEqual(mover.deltaPct, Infinity);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Fallback ranking (no zScore) ranks by the CORRECTED percent — order flips
// ---------------------------------------------------------------------------

test('E1: fallback ranking (zScore null) ranks by the corrected deltaPct — order flips vs. the buggy percent', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Same two scenarios as above, same account, same (single, sub-4-window)
  // history — not enough prior windows for a zScore, so ranking falls back
  // to |deltaPct| (briefing-read-model.js's documented fallback).
  //
  // Delia-shaped (engagement): current 6744 / prior 39838.
  //   buggy   deltaPct  = 6744/39838*100        = +16.9%  → |16.9|
  //   correct deltaPct  = (6744-39838)/39838*100 = -83.1%  → |83.1|
  // Elias-shaped (postViews): current 7723 / prior 7372.
  //   buggy   deltaPct  = 7723/7372*100          = +104.8% → |104.8|
  //   correct deltaPct  = (7723-7372)/7372*100   = +4.8%   → |4.8|
  //
  // Under the BUG, postViews (104.8) outranks engagement (16.9). Under the
  // FIX, engagement (83.1) outranks postViews (4.8) — the order flips.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-19', { likes: 39838 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-27', { likes: 6744 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-20', { views: 7372 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-28', { views: 7723 });

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const engagementMover = res.movers.find((m) => m.metricKey === 'engagement');
  const postViewsMover = res.movers.find((m) => m.metricKey === 'postViews');
  assert.ok(engagementMover && postViewsMover);
  assert.equal(engagementMover.zScore, null, 'fewer than 4 full prior windows — zScore must stay null, never fabricated');
  assert.equal(postViewsMover.zScore, null);

  const order = res.movers.map((m) => m.metricKey);
  const engagementRank = order.indexOf('engagement');
  const postViewsRank = order.indexOf('postViews');
  assert.ok(engagementRank >= 0 && postViewsRank >= 0);
  assert.ok(
    engagementRank < postViewsRank,
    `engagement (-83.1%) must outrank postViews (+4.8%) under the corrected fallback ranking; got order ${JSON.stringify(order)}`
  );
  closeDatabase();
});

// ---------------------------------------------------------------------------
// W8 — THIN prior window (fewer real data points than the current window):
// delta stays real, deltaPct is nulled with its OWN typed reason ('thin'),
// distinct from 'missing' (no prior at all) and 'zero' (a measured-zero
// baseline).
// ---------------------------------------------------------------------------

test('W8: a prior window with fewer captured days than the current window → deltaPct null with reason "thin", delta stays real', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // Prior window (05-19..05-25): ONE day of data — a partial-period sum.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-19', { likes: 50 });
  // Current window (05-26..06-01): THREE distinct days of data — a full-period
  // sum. priorPoints.length (1) < winPoints.length (3) → thin.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-27', { likes: 100 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-29', { likes: 100 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-01', { likes: 100 });

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const mover = res.movers.find((m) => m.metricKey === 'engagement');
  assert.ok(mover, 'engagement mover should be present');
  assert.equal(mover.current, 300);
  assert.equal(mover.prior, 50, 'prior stays the real (if partial) sum, never null or zeroed out');
  assert.equal(mover.delta, 250, 'delta is real -- current minus prior -- even though the percent is unreliable');
  assert.equal(mover.deltaPct, null, 'a percent against a partial-period baseline would misstate the real change');
  assert.equal(mover.deltaPctReason, 'thin', 'typed distinctly from "missing" (no prior) and "zero" (measured-zero prior)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// W8 — rankScore fallback: a mover whose deltaPct is null (zero-prior) must
// not always sink to the bottom of the fallback ranking. Before the fix,
// deltaPct === null always scored 0, so a metric that appeared from nothing
// this window -- one of the most notable things a briefing can surface --
// could never outrank a mover with a small-but-real percent.
// ---------------------------------------------------------------------------

test('W8: fallback ranking no longer always sinks a null-deltaPct (zero-prior) mover to last place', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');

  // engagement: measured-zero prior (a real post with 0 likes), large current
  // -- deltaPctReason 'zero', so under the OLD code this mover's rankScore
  // was hard-coded to 0 no matter how large the real delta was.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-19', { likes: 0 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-27', { likes: 5000 });

  // postViews: an ordinary small real percent change (prior 100 -> current
  // 110, +10%), single day on both sides so it is neither thin nor zero.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-20', { views: 100 });
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-28', { views: 110 });

  const res = loadBriefing(A1, { now: NOW, windowDays: 7 });
  const engagementMover = res.movers.find((m) => m.metricKey === 'engagement');
  const postViewsMover = res.movers.find((m) => m.metricKey === 'postViews');
  assert.ok(engagementMover && postViewsMover);
  assert.equal(engagementMover.zScore, null, 'fewer than 4 full prior windows -- zScore must stay null');
  assert.equal(engagementMover.deltaPctReason, 'zero');
  assert.equal(engagementMover.delta, 5000);
  assert.equal(postViewsMover.deltaPct, 10);

  const order = res.movers.map((m) => m.metricKey);
  const engagementRank = order.indexOf('engagement');
  const postViewsRank = order.indexOf('postViews');
  assert.ok(engagementRank >= 0 && postViewsRank >= 0);
  assert.ok(
    engagementRank < postViewsRank,
    'the zero-prior mover with a huge real delta (appeared from nothing) must outrank a modest +10% mover '
    + `under the delta-magnitude fallback, not sink to last because deltaPct is null; got order ${JSON.stringify(order)}`
  );
  closeDatabase();
});
