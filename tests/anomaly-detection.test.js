'use strict';

// Stage 3b (3.5): detectAnomalies(latestData, historyByPlatform,
// threshold=2.0). Lives in electron/insights/anomaly-detection.js since the LLM
// subsystem removal (owner ruling 2026-08-31); the math is unchanged.
//
// Input shape (verified against the implementation):
//   latestData        = { [platform]: { followers, avg_likes_recent, ... } }
//   historyByPlatform = { [platform]: [ { followers, ... }, ... ] }
// A platform needs >= 5 history points AND >= 5 positive values for a metric
// before it is considered; the current value must be non-zero.
//
// These tests assert the returned shape of the real module, including the
// renderer-facing { kind, title, body } fields merged onto every anomaly and
// the follower-provenance regression detector (a current rounded value that
// contradicts a prior exact/graph/manual snapshot).

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { detectAnomalies } = require('../electron/insights/anomaly-detection');

// Flat-ish history (tiny variance so stddev != 0) followed by a sharp fall.
function flatThenValue(base, n) {
  // Alternate +/-5 around `base` so stddev is small but non-zero — this keeps
  // the z-score path (not the flat-baseline fallback) active.
  return Array.from({ length: n }, (_, i) => ({ followers: base + (i % 2 ? 5 : -5) }));
}

// --- Clear follower DROP ---

test('clear follower drop yields a drop anomaly with the right platform and current value', () => {
  const history = flatThenValue(10000, 8);
  const latest = { instagram: { followers: 5000 } };

  const anomalies = detectAnomalies(latest, { instagram: history });

  assert.ok(anomalies.length >= 1, 'expected at least one anomaly');
  const a = anomalies.find((x) => x.metric === 'followers');
  assert.ok(a, 'expected a followers anomaly');
  assert.equal(a.platform, 'instagram');
  assert.equal(a.direction, 'drop');
  assert.equal(a.currentValue, 5000);
  assert.ok(a.zScore < 0, 'drop must carry a negative z-score');
  assert.ok(a.mean > a.currentValue, 'baseline mean should exceed the dropped value');
  assert.equal(a.detectionMethod, 'zscore');
});

test('a sharp follower spike is flagged with direction "spike"', () => {
  const history = flatThenValue(10000, 8);
  const latest = { instagram: { followers: 50000 } };

  const anomalies = detectAnomalies(latest, { instagram: history });
  const a = anomalies.find((x) => x.metric === 'followers');
  assert.ok(a, 'expected a followers anomaly');
  assert.equal(a.direction, 'spike');
  assert.ok(a.zScore > 0);
  assert.equal(a.currentValue, 50000);
});

// --- No false positives / no crash on empty or flat data ---

test('empty latestData and empty history -> [] (no crash)', () => {
  assert.deepEqual(detectAnomalies({}, {}), []);
});

test('flat history with an unchanged current value -> [] (no false positive)', () => {
  const flat = Array.from({ length: 8 }, () => ({ followers: 10000 }));
  const anomalies = detectAnomalies({ instagram: { followers: 10000 } }, { instagram: flat });
  assert.deepEqual(anomalies, []);
});

test('history shorter than the 5-point minimum -> [] (insufficient data, no crash)', () => {
  const short = Array.from({ length: 3 }, () => ({ followers: 10000 }));
  const anomalies = detectAnomalies({ instagram: { followers: 99999 } }, { instagram: short });
  assert.deepEqual(anomalies, []);
});

test('platform present in latestData but absent from history -> [] (no crash)', () => {
  const anomalies = detectAnomalies({ instagram: { followers: 5000 } }, {});
  assert.deepEqual(anomalies, []);
});

test('a zero current value is skipped (treated as no-data, not a 100% drop)', () => {
  const history = flatThenValue(10000, 8);
  const anomalies = detectAnomalies({ instagram: { followers: 0 } }, { instagram: history });
  assert.deepEqual(anomalies.filter((a) => a.metric === 'followers'), []);
});

// --- Sorting: most severe anomaly first ---

test('anomalies are sorted with the highest-severity entry first', () => {
  // Two platforms, both dropping, but tiktok drops harder.
  const igHist = flatThenValue(10000, 8);
  const ttHist = flatThenValue(10000, 8);
  const latest = {
    instagram: { followers: 9000 },   // mild drop
    tiktok: { followers: 1000 },      // severe drop
  };
  const anomalies = detectAnomalies(latest, { instagram: igHist, tiktok: ttHist });
  assert.ok(anomalies.length >= 2);
  const sevOf = (a) => (a.detectionMethod === 'zscore' ? Math.abs(a.zScore) : a.score);
  for (let i = 1; i < anomalies.length; i++) {
    assert.ok(sevOf(anomalies[i - 1]) >= sevOf(anomalies[i]), 'expected descending severity');
  }
  assert.equal(anomalies[0].platform, 'tiktok');
});

// ---------------------------------------------------------------------------
// RENDERER-FACING FIELDS + PROVENANCE REGRESSION — these assert the behaviour
// the module's JSDoc/comments promise and that detectAnomalies now delivers.
// ---------------------------------------------------------------------------

// GAP A (fixed): every anomaly carries the renderer-facing { kind, title, body }
// merged in from _describeAnomaly, alongside all the analytic fields. The
// dashboard insight card renders kind/title/body directly.
test('anomaly objects carry kind/title/body alongside the analytic fields', () => {
  const history = flatThenValue(10000, 8);
  const a = detectAnomalies({ instagram: { followers: 5000 } }, { instagram: history })[0];
  assert.ok(a, 'precondition: an anomaly was produced');

  // Renderer-facing fields are present and meaningful.
  assert.equal(typeof a.kind, 'string');
  assert.ok(a.kind.length > 0);
  assert.equal(typeof a.title, 'string');
  assert.ok(/instagram/i.test(a.title), 'title mentions the platform');
  assert.equal(typeof a.body, 'string');
  assert.ok(a.body.length > 0);
  // A drop should describe itself as a drop.
  assert.equal(a.kind, 'Drop');
  assert.ok(/dropped/i.test(a.title));

  // All existing analytic fields are preserved.
  assert.equal(a.platform, 'instagram');
  assert.equal(a.metric, 'followers');
  assert.equal(a.currentValue, 5000);
  assert.equal(typeof a.mean, 'number');
  assert.equal(typeof a.stddev, 'number');
  assert.equal(typeof a.zScore, 'number');
  assert.equal(typeof a.score, 'number');
  assert.equal(a.direction, 'drop');
  assert.equal(typeof a.changePercent, 'number');
  assert.equal(a.detectionMethod, 'zscore');
});

// GAP B (fixed): a pure provenance regression — the follower number's quality
// source drops from exact -> rounded while the value also changes — is flagged
// even though the magnitude change is far below the z-score threshold. This is
// the "we lost the exact follower number for X" signal.
test('provenance regression (prior exact -> current rounded) IS flagged with kind/title/body', () => {
  // 6 prior snapshots labelled exact at 13,659; latest is rounded 13,000.
  // Magnitude alone is a tiny ~5% change — well under the z-score threshold —
  // so the ONLY thing that flags it is the provenance-regression logic.
  const history = Array.from({ length: 6 }, () => ({ followers: 13659, followers_source: 'exact' }));
  const latest = { instagram: { followers: 13000, followers_source: 'rounded' } };

  const anomalies = detectAnomalies(latest, { instagram: history });
  const provenance = anomalies.filter((a) => a.metric === 'followers' && a.detectionMethod === 'provenance_regression');

  assert.equal(provenance.length, 1, 'exactly one provenance-regression anomaly');
  const a = provenance[0];
  assert.equal(a.platform, 'instagram');
  assert.equal(a.metric, 'followers');
  assert.equal(a.direction, 'drop');
  assert.equal(a.currentValue, 13000);
  assert.equal(a.priorSource, 'exact');
  assert.equal(a.currentSource, 'rounded');
  // Renderer-facing shape { kind, title, body, platform } is present.
  assert.equal(typeof a.kind, 'string');
  assert.ok(a.kind.length > 0);
  assert.ok(/lost|exact/i.test(a.title), 'title conveys the lost exact count');
  assert.ok(/verify/i.test(a.body), 'body warns the user to verify before trusting');
});

// A same-or-higher source quality (a fresh exact replacing an exact, or rounded
// upgrading to exact) is NOT a regression and must not be flagged.
test('a non-regressing source change (rounded -> exact) is NOT flagged as provenance regression', () => {
  const history = Array.from({ length: 6 }, () => ({ followers: 13000, followers_source: 'rounded' }));
  const latest = { instagram: { followers: 13659, followers_source: 'exact' } };

  const anomalies = detectAnomalies(latest, { instagram: history });
  const provenance = anomalies.filter((a) => a.detectionMethod === 'provenance_regression');
  assert.deepEqual(provenance, []);
});

// A failed/empty scrape that yields 0 followers with a lower-quality source must
// NOT fire a misleading "dropped to 0" provenance-regression anomaly — 0 is a
// data gap, not a real lower-quality number replacing an exact one.
test('a rounded current value of 0 after an exact prior is NOT a provenance regression (failed scrape, not a drop)', () => {
  const history = Array.from({ length: 6 }, () => ({ followers: 13659, followers_source: 'exact' }));
  const latest = { instagram: { followers: 0, followers_source: 'rounded' } };

  const anomalies = detectAnomalies(latest, { instagram: history });
  const provenance = anomalies.filter((a) => a.detectionMethod === 'provenance_regression');
  assert.deepEqual(provenance, [], 'a 0/empty current value must not fabricate a provenance-regression "drop to 0"');
});

// Documents the intentional coupling: provenance-regression detection is gated by
// the same >=5-point history minimum as the statistical anomalies, so a regression
// on a very short history is deliberately NOT flagged (insufficient baseline).
test('provenance regression on a history shorter than the 5-point minimum is NOT flagged (intentional coupling)', () => {
  const history = Array.from({ length: 3 }, () => ({ followers: 13659, followers_source: 'exact' }));
  const latest = { instagram: { followers: 13000, followers_source: 'rounded' } };

  const anomalies = detectAnomalies(latest, { instagram: history });
  const provenance = anomalies.filter((a) => a.detectionMethod === 'provenance_regression');
  assert.deepEqual(provenance, [], 'short history skips both statistical and provenance detection');
});
