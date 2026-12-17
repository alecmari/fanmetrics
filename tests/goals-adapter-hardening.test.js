'use strict';

// Phase 4 — adversarial hardening of goalCardVM: empty/null/malformed/oversized/
// single-point/boundary inputs. The VM must NEVER throw and must keep the honesty
// invariants (null ≠ 0, stale refuses extrapolation, pace-marker gating exact).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function vm() {
  const mod = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'goals-adapter.js'));
  return mod.goalCardVM;
}

test('goalCardVM(null/undefined/{}) never throws and yields safe defaults', async () => {
  const goalCardVM = await vm();
  for (const input of [null, undefined, {}]) {
    const v = goalCardVM(input);
    assert.equal(typeof v, 'object');
    assert.equal(v.hasBar, false, 'no pct → no bar');
    assert.equal(v.pct, null);
    assert.equal(v.matchedDisplay, '—', 'no matched → em-dash, never 0');
    assert.equal(v.showPaceMarker, false);
    assert.equal(v.contributing, undefined);
    assert.equal(v.spark, null);
    assert.equal(v.statusLabel, 'No data yet');
  }
});

test('goalCardVM clamps an out-of-range pct (oversized → 1, negative → 0)', async () => {
  const goalCardVM = await vm();
  const over = goalCardVM({ id: 1, type: 'content_cadence', target: 3, matched: 9, pct: 3.0, status: 'achieved', elapsedFrac: 1 });
  assert.equal(over.barFrac, 1, 'pct > 1 clamps to 1');
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (U+2212, one decimal)
  assert.equal(over.pctLabel, '100.0%');
  assert.equal(over.countLabel, '9 of 3 posts', 'overachieved count shown honestly');

  const neg = goalCardVM({ id: 2, type: 'content_cadence', target: 3, matched: 0, pct: -0.5, status: 'no_data', elapsedFrac: 1 });
  assert.equal(neg.barFrac, 0, 'negative pct clamps to 0');
});

test('goalCardVM matched 0 vs null: 0 is a real captured zero, null is unknown', async () => {
  const goalCardVM = await vm();
  const zero = goalCardVM({ id: 1, type: 'content_cadence', target: 5, matched: 0, pct: 0, status: 'behind', elapsedFrac: 1 });
  assert.equal(zero.matchedDisplay, '0');
  assert.equal(zero.countLabel, '0 of 5 posts');
  assert.equal(zero.hasBar, true, 'pct 0 is computable → real empty bar, not skeleton');

  const unknown = goalCardVM({ id: 2, type: 'content_cadence', target: 5, matched: null, pct: null, status: 'no_data', elapsedFrac: 1 });
  assert.equal(unknown.matchedDisplay, '—');
  assert.equal(unknown.hasBar, false, 'null → skeleton');
});

test('goalCardVM pace-marker gating is exact at the 25% / 100% boundaries', async () => {
  const goalCardVM = await vm();
  const base = { id: 1, type: 'metric_target', target: 3000, matched: 2900, pct: 0.5, status: 'on_track', trendSince: '2026-06-01', windowUnit: 'deadline', baselineValue: 2776, contributingItems: [{ date: 'a', value: 1 }, { date: 'b', value: 2 }, { date: 'c', value: 3 }] };
  assert.equal(goalCardVM({ ...base, elapsedFrac: 0.24 }).showPaceMarker, false, '<25% → no marker');
  assert.equal(goalCardVM({ ...base, elapsedFrac: 0.25 }).showPaceMarker, true, 'exactly 25% → marker');
  assert.equal(goalCardVM({ ...base, elapsedFrac: 0.999 }).showPaceMarker, true, 'just under 100% → marker');
  assert.equal(goalCardVM({ ...base, elapsedFrac: 1 }).showPaceMarker, false, '100% (trailing window) → no marker');
  assert.equal(goalCardVM({ ...base, elapsedFrac: 0.5, trendSince: null }).showPaceMarker, false, 'trendSince null → never a marker');
});

test('goalCardVM sparkline needs ≥3 finite points; filters non-finite; <3 → null', async () => {
  const goalCardVM = await vm();
  const mk = (items) => goalCardVM({ id: 1, type: 'metric_target', target: 3000, matched: 2900, pct: 0.5, status: 'on_track', trendSince: '2026-06-01', windowUnit: 'deadline', baselineValue: 2776, elapsedFrac: 0.5, contributingItems: items });
  assert.equal(mk([{ date: 'a', value: 1 }, { date: 'b', value: 2 }]).spark, null, '<3 points → no sparkline');
  assert.deepEqual(mk([{ date: 'a', value: 1 }, { date: 'b', value: 2 }, { date: 'c', value: 3 }]).spark, [1, 2, 3]);
  // non-finite values are filtered out (so a NaN can't poison the SVG path)
  assert.deepEqual(
    mk([{ date: 'a', value: 1 }, { date: 'b', value: null }, { date: 'c', value: 3 }, { date: 'd', value: 4 }]).spark,
    [1, 3, 4],
  );
});

test('goalCardVM carries no contributing link (goal-view-items had no handler and no view; removed 2026-09-30)', async () => {
  const goalCardVM = await vm();
  const one = goalCardVM({ id: 2, type: 'placement_target', target: 3, matched: 1, pct: 0.33, status: 'behind', elapsedFrac: 0.5, trendSince: '2026-06-01', windowUnit: 'deadline', contributingItems: [{ id: 9 }] });
  assert.equal(one.contributing, undefined);
});

test('goalCardVM tolerates oversized values + an unsafe title without throwing', async () => {
  const goalCardVM = await vm();
  const v = goalCardVM({ id: 3, type: 'metric_target', target: 999999999, matched: 123456789, pct: 0.123, status: 'on_track', trendSince: '2026-06-01', windowUnit: 'deadline', baselineValue: 1000, elapsedFrac: 0.5, platform: 'spotify', metricKey: 'monthly_listeners', title: '<script>alert(1)</script>', contributingItems: [{ date: 'a', value: 1 }, { date: 'b', value: 2 }, { date: 'c', value: 3 }] });
  assert.equal(v.title, '<script>alert(1)</script>', 'adapter passes the raw title through (the VIEW escapes — fidelity test asserts that)');
  // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k, 2dp at M/B, trailing zeros trimmed).
  assert.equal(v.matchedDisplay, '123.46M', 'large numbers formatted compactly');
  // Was '1000M' — a snapshot of the defect, not of the contract. formatCompactNumber
  // picked its tier BEFORE rounding, so 999,999,999 took the M rung and
  // `(999.999999).toFixed(0)` printed a mantissa that belongs to the rung above.
  // The ladder now reaches billions and each tier's entry is the value that
  // rounds up into the next suffix (renderer/social/lib.js), so this reads as
  // the number it is.
  // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k, 2dp at M/B, trailing zeros trimmed).
  assert.equal(v.targetDisplay, '1B', 'no tier ever prints four digits of mantissa');
});

test('goalCardVM unknown/garbage status falls back to a muted no-data chip', async () => {
  const goalCardVM = await vm();
  const v = goalCardVM({ id: 1, type: 'content_cadence', target: 3, matched: 1, pct: 0.33, status: 'wat', elapsedFrac: 1 });
  assert.equal(v.statusTone, 'muted');
  assert.equal(v.statusLabel, 'No data yet');
});
