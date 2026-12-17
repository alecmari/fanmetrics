'use strict';

// tests/chart-axis.test.js — the shared chart-axis geometry util.
//
// S9 · U1 (excision). docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3 deletes
// screens/explore/chart-metrics.js (1,180 lines, self-described "retained
// here, unused") with one carve-out: "`buildAxis`/`buildXLabels` move to a
// small shared chart util consumed by families." That util is
// renderer/social/screens/explore/chart-axis.js.
//
// THIS FILE IS THE TRANSCRIPTION, NOT A NEW TEST. The `buildXLabels` cases
// below are lifted from tests/trends-defect-fixes.test.js (its "Fix 2: True
// time axis" and "Fix 8" groups), which retires with the module it loaded.
// Same fixtures, same assertions, same tolerances — the true-time-axis
// guarantee those cases won is carried forward at equal strength rather than
// dropped with the file that happened to house it.
//
// Live consumer today: adapters/audience-adapter.js (the pooled-followers
// chart's x-axis label thinning). The S9 family bodies are the next.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAxis() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'chart-axis.js')
  );
}

// ── buildXLabels — the TRUE TIME AXIS ────────────────────────────────────────
//
// The defect these cases were written against: labels were placed at even
// ARRAY-INDEX steps, so a series whose snapshots are unevenly spaced in time
// printed dates at positions that did not correspond to when they happened —
// a chart that lies about its own x-axis.

test('buildXLabels returns {labels, fracs} with time-proportional fracs', async () => {
  const { buildXLabels } = await loadAxis();

  const dates = ['2026-01-01', '2026-01-16', '2026-02-01']; // 15 days + 16 days gap
  const { labels, fracs } = buildXLabels(dates, false);
  assert.ok(Array.isArray(labels), 'labels is an array');
  assert.ok(Array.isArray(fracs), 'fracs is an array');
  assert.equal(labels.length, fracs.length, 'labels and fracs same length');
  // First frac should be 0, last should be 1.
  assert.ok(Math.abs(fracs[0]) < 1e-9, 'first frac is 0');
  assert.ok(Math.abs(fracs[fracs.length - 1] - 1) < 1e-9, 'last frac is 1');
  // The middle date (Jan 16) is 15/31 ≈ 0.484 of the way.
  if (fracs.length === 3) {
    assert.ok(fracs[1] > 0.4 && fracs[1] < 0.55, `middle frac ${fracs[1]} is time-proportional`);
  }
});

test('buildXLabels with uneven gaps places labels at true date positions', async () => {
  const { buildXLabels } = await loadAxis();

  // 1-day gap then 29-day gap.
  const dates = ['2026-04-01', '2026-04-02', '2026-05-01'];
  const { fracs } = buildXLabels(dates, false);
  // The second date should be very close to the left (≈1/30 of total span).
  if (fracs.length === 3) {
    assert.ok(fracs[1] < 0.1, `second label (1-day gap) should be close to left edge, got ${fracs[1]}`);
  }
});

test('buildXLabels returns empty labels and fracs for empty dates', async () => {
  const { buildXLabels } = await loadAxis();
  const result = buildXLabels([], false);
  assert.deepEqual(result, { labels: [], fracs: [] }, 'empty dates → empty labels+fracs');
});

// An honest single-point window must not divide by a zero span. The source
// clamps the denominator (`Math.max(1, t1 - t0)`); this pins that it cannot
// emit NaN, which would place a label nowhere at all.
test('buildXLabels: a single-date window yields one finite label at frac 0 — never NaN', async () => {
  const { buildXLabels } = await loadAxis();
  const { labels, fracs } = buildXLabels(['2026-04-01'], false);
  assert.equal(labels.length, 1);
  assert.equal(fracs.length, 1);
  assert.ok(Number.isFinite(fracs[0]), 'the lone frac must be a real number');
  assert.equal(fracs[0], 0);
});

test('buildXLabels caps at ~7 labels however long the window is', async () => {
  const { buildXLabels } = await loadAxis();
  const dates = [];
  for (let d = 1; d <= 28; d += 1) dates.push(`2026-02-${String(d).padStart(2, '0')}`);
  const { labels, fracs } = buildXLabels(dates, false);
  assert.equal(labels.length, 7, 'a 28-day window still prints 7 labels, not 28');
  assert.equal(fracs.length, 7);
  assert.ok(Math.abs(fracs[0]) < 1e-9);
  assert.ok(Math.abs(fracs[6] - 1) < 1e-9);
});

// ── buildAxis — "nice" bounds + ticks ────────────────────────────────────────

test('buildAxis returns nice bounds that CONTAIN the data range', async () => {
  const { buildAxis } = await loadAxis();
  const { min, max, ticks } = buildAxis(3, 97);
  assert.ok(min <= 3, `nice min ${min} must not clip the data min`);
  assert.ok(max >= 97, `nice max ${max} must not clip the data max`);
  assert.ok(ticks.length >= 2, 'at least two ticks');
  assert.equal(ticks[0], min);
  assert.equal(ticks[ticks.length - 1], max);
});

test('buildAxis: a flat series (min === max) still yields a usable range, never a zero-height axis', async () => {
  const { buildAxis } = await loadAxis();
  const { min, max, ticks } = buildAxis(42, 42);
  assert.ok(max > min, 'a flat series must not collapse the axis to a single value');
  assert.ok(ticks.length >= 2);
  assert.ok(ticks.every((t) => Number.isFinite(t)), 'every tick is a real number');
});

test('buildAxis: a negative range (percent mode) keeps its own floor rather than snapping to 0', async () => {
  const { buildAxis } = await loadAxis();
  const { min, max } = buildAxis(-38, -4);
  assert.ok(min <= -38, 'the negative data min is contained, not clipped up to 0');
  assert.ok(max >= -4);
  assert.ok(min < 0, 'a wholly-negative series must not be given a 0 baseline it never reaches');
});

test('buildAxis: every tick is finite for a zero-anchored range', async () => {
  const { buildAxis } = await loadAxis();
  const { ticks } = buildAxis(0, 1);
  assert.ok(ticks.length >= 2);
  assert.ok(ticks.every((t) => Number.isFinite(t)));
});
