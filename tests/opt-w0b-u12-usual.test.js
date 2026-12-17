'use strict';

// optimize-16 wave 0b, unit 0.12 (2026-09-25) — Rule W (§4.3) and the one
// "usual" (§4.4) in electron/v2/read-models/presentation/usual.js.
//
// The clone fixtures (tests/opt-w0b-u12-fixtures.test.js) must reproduce every
// figure DESIGN-1.6 pins for this unit:
//   · Elias Instagram: usual ≈ +18 a week (8 hops, −7 to +68), the Sep 14 → 21
//     step is 96% of the 90-day change, and it is a jump;
//   · Elias Spotify monthly listeners swing ±85; Delia Marsh's ±346;
//   · Elias Apple "plays, last 28 days": 2 of 4 (the window is recorded only
//     from Aug 29);
//   · Delia Marsh YouTube Music plays are NOT unusual (step-aware: 9 exact
//     plays under the "+1,809");
// plus the invariants: per-week ratios, the 4-hop minimum, same-source hops,
// materiality floors, and a median that is actually the median (the Present
// mock printed 29.5 for a 26-value set whose median is 23).

const test = require('node:test');
const assert = require('node:assert/strict');

const U = require('../electron/v2/read-models/presentation/usual');
const { SERIES } = require('./opt-w0b-u12-fixtures.test.js');

const close = (a, b, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const day = (d) => d; // readability in synthetic series
const series = (rows, extra = {}) => rows.map(([date, value, more]) => ({ date: day(date), value, ...extra, ...(more || {}) }));
// A weekly series from a start date: values[i] on start + 7i days.
function weekly(start, values, extra = {}) {
  const t0 = Date.parse(start + 'T00:00:00Z');
  return values.map((v, i) => ({ date: new Date(t0 + i * 7 * 86400000).toISOString().slice(0, 10), value: v, ...extra }));
}

// ── clone fixtures ──────────────────────────────────────────────────────────

test('u12 · Elias Instagram: usual ≈ +18 from 8 back-to-back weekly hops (−7 to +68)', () => {
  const { points, opts } = SERIES.maxInstagram;
  const u = U.usualFor(points, opts);
  assert.equal(u.ok, true);
  assert.equal(u.k, 8);
  close(u.median, 18.08, 0.01);
  assert.equal(Math.round(u.median), 18);
  assert.equal(Math.round(u.lo), -7);
  assert.equal(Math.round(u.hi), 68);
  assert.deepEqual([u.from, u.to], ['2026-07-20', '2026-09-14']);
  assert.equal(u.contiguous, true);
  assert.deepEqual(u.hops.map((h) => h.from), [
    '2026-09-08', '2026-08-31', '2026-08-24', '2026-08-18', '2026-08-11', '2026-08-03', '2026-07-27', '2026-07-20',
  ]);
  // The hop being judged is never part of its own usual.
  assert.ok(!u.hops.some((h) => h.to === '2026-09-21'));
});

test('u12 · Elias Instagram: Rule W +8,851 vs 27,951 · Sep 14 is unusual and a jump carrying 96% of 90 days', () => {
  const { points, opts } = SERIES.maxInstagram;
  const j = U.jumpCheck(points, opts);
  const c = j.comparison;
  assert.equal(c.ok, true);
  assert.deepEqual([c.base.date, c.base.value, c.new.date, c.new.value], ['2026-09-14', 27951, '2026-09-21', 36802]);
  assert.equal(c.change, 8851);
  assert.equal(c.days, 7);
  assert.equal(c.over, false);
  assert.equal(j.judgement.unusual, true);
  assert.equal(j.judgement.direction, 'up');
  assert.deepEqual([j.base90.date, j.base90.value, j.change90], ['2026-06-23', 27586, 9216]);
  assert.equal(Math.round(j.share * 100), 96);
  assert.equal(j.material90, true);
  assert.equal(j.isJump, true);
  const pp = U.comparePassport(points, opts);
  assert.equal(pp.sameSource, true);
  assert.equal(pp.unusual, true);
  assert.equal(pp.jump, true);
  assert.equal(pp.usual.k, 8);
  assert.deepEqual([pp.from.date, pp.to.date], ['2026-09-14', '2026-09-21']);
});

test('u12 · Elias Spotify monthly listeners: swing ±85; +362 over 8 days is ≈317 a week, larger than the swing', () => {
  const { points, opts } = SERIES.maxSpotifyListeners;
  const u = U.usualFor(points, opts);
  assert.equal(u.ok, true);
  assert.equal(u.kind, 'rolling');
  assert.equal(u.k, 8);
  assert.equal(Math.round(u.swing), 85);
  const c = u.comparison;
  assert.deepEqual([c.base.date, c.base.value, c.new.value, c.days], ['2026-09-12', 2196, 2558, 8]);
  assert.equal(c.over, false, '8 days is not "over 8 days"');
  close(c.perWeek, 316.75, 0.01);
  const j = U.judge(c, u);
  assert.equal(j.larger, true);
  assert.equal(j.unusual, true);
  assert.equal(j.direction, null, 'a rolling gauge never "turns up"');
  assert.equal(U.jumpCheck(points, opts).isJump, false, 'a rolling gauge is never a jump');
});

test('u12 · Delia Marsh monthly listeners: swing ±346; −133 is within it', () => {
  const { points, opts } = SERIES.deliaSpotifyListeners;
  const u = U.usualFor(points, opts);
  assert.equal(u.ok, true);
  assert.equal(u.k, 8);
  assert.equal(Math.round(u.swing), 346);
  // Two gaps (22 and 26 days) are named and left out, never counted as weeks.
  assert.deepEqual(u.excluded.map((e) => [e.reason, e.days]), [['gap', 22], ['gap', 26]]);
  assert.equal(u.contiguous, false);
  const c = u.comparison;
  assert.deepEqual([c.base.date, c.base.value, c.new.value, c.change], ['2026-09-13', 12947, 12814, -133]);
  const j = U.judge(c, u);
  assert.equal(j.larger, false);
  assert.equal(j.unusual, false);
});

test('u12 · Elias Apple plays, last 28 days: 2 of 4 — readings without a recorded window never count', () => {
  const { points, opts } = SERIES.maxApple28d;
  const { list, dropped } = U.prepareReadings(points, opts);
  assert.equal(list.length, 4);
  assert.equal(dropped.noWindow, 13);
  const u = U.usualFor(points, opts);
  assert.equal(u.ok, false);
  assert.equal(u.reason, 'too_little_history');
  assert.equal(u.k, 2);
  assert.equal(u.need, 4);
  const c = u.comparison;
  assert.deepEqual([c.base.value, c.new.value, c.change], [1633, 1947, 314]);
  const j = U.judge(c, u);
  assert.equal(j.known, false);
  assert.equal(j.unusual, null, 'no usual → never called usual or unusual');
  assert.equal(U.comparePassport(points, opts).unusual, null);
});

test('u12 · Delia YouTube Music plays: step-aware — "+1,809" holds only 9 exact plays, so it is NOT unusual', () => {
  const { points, opts } = SERIES.deliaYouTubeMusic;
  const u = U.usualFor(points, opts);
  const c = u.comparison;
  assert.deepEqual([c.base.date, c.new.date, c.change, c.days], ['2026-09-14', '2026-09-24', 1809, 10]);
  assert.equal(c.over, true);
  assert.equal(c.gap, false);
  assert.equal(c.rounded, true);
  assert.equal(c.lo, 9, 'lower bound: 9 exact plays; every rounded song may not have moved');
  assert.equal(u.stepAware, true);
  assert.equal(u.ok, true);
  const j = U.judge(c, u);
  assert.equal(j.material, false);
  assert.equal(j.unusual, false);
  assert.equal(U.jumpCheck(points, opts).isJump, false);
  // Proof that step-awareness is what decides materiality: the same totals
  // read as exact numbers would pass the plays floor.
  const flat = points.map(({ date, at, value }) => ({ date, at, value }));
  const jf = U.judge(U.weeklyComparison(flat, { kind: 'cumulative' }), U.usualFor(flat, { kind: 'cumulative' }));
  assert.equal(jf.material, true);
});

test('u12 · Rule W across a source switch: Delia Facebook — "measure changed Sep 21", −2 since', () => {
  const { points, opts } = SERIES.deliaFacebook;
  const c = U.weeklyComparison(points, opts);
  assert.equal(c.ok, false);
  assert.equal(c.reason, 'source_changed');
  assert.equal(c.change, null, 'no change across instruments');
  assert.equal(c.switch.date, '2026-09-21');
  assert.deepEqual([c.switch.sinceSwitch.from.date, c.switch.sinceSwitch.change], ['2026-09-21', -2]);
  const u = U.usualFor(points, opts);
  assert.equal(u.k, 0, 'the usual never borrows weeks from the og_likes instrument');
  assert.equal(U.comparePassport(points, opts).reason, 'source_changed');
});

test('u12 · Rule W: Elias Facebook og_likes 13,520 → exact 15,845 is not +2,325', () => {
  const { points, opts } = SERIES.maxFacebook;
  const c = U.weeklyComparison(points, opts);
  assert.equal(c.ok, false);
  assert.equal(c.switch.date, '2026-09-21');
  assert.equal(c.switch.sinceSwitch, null, 'Sep 21 is the only reading of the new measure');
  assert.equal(U.jumpCheck(points, opts).isJump, false);
});

test('u12 · YouTube rounds to 3 figures: every usual hop is within one step, the +460 week is not', () => {
  const { points, opts } = SERIES.maxYouTube;
  const u = U.usualFor(points, opts);
  assert.equal(u.ok, true);
  assert.equal(u.allWithinStep, true);
  assert.equal(u.step, 10);
  const c = u.comparison;
  assert.deepEqual([c.base.value, c.new.value, c.lo, c.hi], [6260, 6720, 450, 470]);
  assert.equal(U.judge(c, u).unusual, true);
});

// ── the median ──────────────────────────────────────────────────────────────

test('u12 · median: even counts average the middle pair (the 26-value set is 23, never 29.5)', () => {
  const set = [0, 0, 2, 2, 4, 8, 8, 8, 9, 16, 18, 21, 22, 24, 29, 30, 45, 47, 55, 56, 61, 65, 123, 133, 165, 275];
  assert.equal(U.median(set), 23);
  assert.equal(U.median(set.slice().reverse()), 23, 'order never matters');
  assert.equal(U.median([3, 1, 2]), 2);
  assert.equal(U.median([]), null);
  assert.equal(U.median([NaN, 4, null, 6].filter((x) => x != null)), 5);
});

// ── Rule W invariants ───────────────────────────────────────────────────────

test('u12 · Rule W: base is the newest reading at least 6 days before new; less history says so', () => {
  const c = U.weeklyComparison(series([['2026-09-01', 100], ['2026-09-10', 104], ['2026-09-12', 105], ['2026-09-16', 110]]), { kind: 'audience' });
  assert.equal(c.base.date, '2026-09-10', 'Sep 12 is only 4 days before Sep 16');
  assert.equal(c.days, 6);
  const none = U.weeklyComparison(series([['2026-09-12', 105], ['2026-09-16', 110]]), { kind: 'audience' });
  assert.deepEqual([none.ok, none.reason], [false, 'too_little_history']);
  assert.deepEqual([U.weeklyComparison([], {}).reason], ['no_readings']);
});

test('u12 · Rule W: over 8 days prints per week; over 10 days is a gap', () => {
  const nine = U.weeklyComparison(series([['2026-09-01', 100], ['2026-09-10', 190]]), { kind: 'audience' });
  assert.deepEqual([nine.days, nine.over, nine.gap], [9, true, false]);
  assert.equal(nine.perWeek, 70);
  const twelve = U.weeklyComparison(series([['2026-09-01', 100], ['2026-09-13', 220]]), { kind: 'audience' });
  assert.deepEqual([twelve.over, twelve.gap, twelve.gapDays], [true, true, 12]);
});

test('u12 · absent is never 0: a null / missing reading is dropped, never used as a base', () => {
  const pts = [
    { date: '2026-09-01', value: 500 }, { date: '2026-09-08', value: null }, { date: '2026-09-09', value: '' },
    { date: '2026-09-10' }, { date: '2026-09-15', value: 520 },
  ];
  const c = U.weeklyComparison(pts, { kind: 'audience' });
  assert.deepEqual([c.base.date, c.base.value, c.change], ['2026-09-01', 500, 20]);
  assert.equal(U.prepareReadings(pts, {}).dropped.absent, 3);
});

test('u12 · source families: untagged and exact are one live capture; unknown / rounded / og_likes are not', () => {
  assert.equal(U.sourceFamily({ source: null }), 'captured');
  assert.equal(U.sourceFamily({}), 'captured');
  assert.equal(U.sourceFamily({ source: '' }), 'captured');
  assert.equal(U.sourceFamily({ source: 'exact' }), 'captured');
  assert.equal(U.sourceFamily({ source: 'unknown' }), 'unknown');
  assert.equal(U.sourceFamily({ source: 'rounded' }), 'rounded');
  assert.equal(U.sourceFamily({ source: 'og_likes' }), 'og_likes');
  const legacy = U.weeklyComparison(series([['2026-05-18', 3000, { source: 'unknown' }], ['2026-05-28', 13900, { source: null }]]), {});
  assert.deepEqual([legacy.ok, legacy.reason, legacy.switch.date], [false, 'source_changed', '2026-05-28']);
  // A caller may supply its own family rule.
  const strict = U.weeklyComparison(series([['2026-09-01', 10, { source: null }], ['2026-09-08', 12, { source: 'exact' }]]),
    { family: (p) => String(p.source) });
  assert.equal(strict.reason, 'source_changed');
});

test('u12 · method seams and window changes are named, never differenced', () => {
  const m = U.weeklyComparison(series([['2026-09-01', 10, { method: 'spreadsheet' }], ['2026-09-08', 12, { method: 'browser' }]]), {});
  assert.equal(m.reason, 'method_seam');
  const w = U.weeklyComparison(series([['2026-09-01', 10, { window: 'l28' }], ['2026-09-08', 12, { window: 'l365' }]]), { kind: 'rolling' });
  assert.equal(w.reason, 'window_changed');
});

// ── usual invariants ────────────────────────────────────────────────────────

test('u12 · minimum history: 3 hops → "not enough history yet (3 of 4)"; 4 hops → a usual', () => {
  const three = U.usualFor(weekly('2026-08-04', [100, 110, 120, 130, 900]), { kind: 'audience' });
  assert.deepEqual([three.ok, three.k, three.need, three.reason], [false, 3, 4, 'too_little_history']);
  const four = U.usualFor(weekly('2026-07-28', [100, 110, 120, 130, 140, 900]), { kind: 'audience' });
  assert.deepEqual([four.ok, four.k, four.median], [true, 4, 10]);
});

test('u12 · ratios are per week: an 8-day hop is normalised before the median and before judging', () => {
  // Hops of 8 days carrying +80 are +70 a week.
  const pts = [];
  const t0 = Date.parse('2026-06-01T00:00:00Z');
  for (let i = 0; i < 7; i += 1) pts.push({ date: new Date(t0 + i * 8 * 86400000).toISOString().slice(0, 10), value: 1000 + i * 80 });
  const u = U.usualFor(pts, { kind: 'audience' });
  assert.equal(u.ok, true);
  assert.equal(u.median, 70);
  assert.equal(u.comparison.days, 8);
  assert.equal(u.comparison.perWeek, 70);
  assert.equal(U.judge(u.comparison, u).ratio, 1, 'the same weekly pace, never 80/70');
});

test('u12 · the chain: readings closer than 6 days merge into the next hop; ties go to the older reading', () => {
  // Daily readings: every anchor is exactly 7 days back.
  const daily = [];
  const t0 = Date.parse('2026-07-01T00:00:00Z');
  for (let i = 0; i <= 70; i += 1) daily.push({ date: new Date(t0 + i * 86400000).toISOString().slice(0, 10), value: 5000 + i });
  const u = U.usualFor(daily, { kind: 'audience' });
  assert.ok(u.hops.every((h) => h.days === 7));
  assert.equal(u.median, 7);
  // Tie: from Sep 14 the band holds Sep 6 and Sep 8 (both a day from Sep 7) → Sep 6.
  const tie = series([['2026-08-20', 100], ['2026-08-30', 110], ['2026-09-06', 120], ['2026-09-08', 121], ['2026-09-14', 130], ['2026-09-21', 140]]);
  const ut = U.usualFor(tie, { kind: 'audience' });
  assert.equal(ut.hops[0].from, '2026-09-06');
  assert.equal(ut.hops[0].days, 8);
});

test('u12 · only 120 days back from base count', () => {
  const pts = weekly('2026-01-05', Array.from({ length: 40 }, (_, i) => 1000 + i * 5));
  // A 200-day hole: the readings before it are older than 120 days from base
  // (Sep 28), so the chain stops instead of bridging the hole.
  const recent = pts.filter((p) => p.date < '2026-03-01' || p.date >= '2026-09-14');
  const u = U.usualFor(recent, { kind: 'audience' });
  assert.equal(u.comparison.base.date, '2026-09-28');
  assert.deepEqual([u.ok, u.k], [false, 2]);
  assert.equal(u.excluded.length, 0, 'the Feb reading is past the lookback, not a counted gap');
});

test('u12 · cumulative series: a negative hop is a revision and never counts', () => {
  const pts = weekly('2026-07-06', [1000, 1100, 1200, 900, 1000, 1100, 1200, 1300]);
  const u = U.usualFor(pts, { kind: 'cumulative' });
  assert.ok(u.excluded.some((e) => e.reason === 'revision' && e.change === -300));
  assert.ok(u.hops.every((h) => h.change >= 0));
  // The same shape on an audience series keeps the drop: followers can fall.
  const a = U.usualFor(pts, { kind: 'audience' });
  assert.ok(a.hops.some((h) => h.change === -300));
});

// ── judging ─────────────────────────────────────────────────────────────────

test('u12 · materiality floors per kind', () => {
  assert.equal(U.materialityFloor('audience', 1000, 0), 20);
  assert.equal(U.materialityFloor('audience', 36802, 0), 184.01);
  assert.equal(U.materialityFloor('cumulative', 488933, 400), 100);
  assert.equal(U.materialityFloor('cumulative', 488933, 5000), 500);
  assert.equal(U.materialityFloor('rolling', 400, 0), 20);
  assert.equal(U.materialityFloor('rolling', 2558, 0), 76.74);
});

test('u12 · a big move on a tiny account is never unusual below the floor', () => {
  // Usual +1 a week, MAD 0; +15 is 15× usual but under 20 → not material.
  const pts = weekly('2026-07-06', [100, 101, 102, 103, 104, 105, 106, 107, 108, 123]);
  const u = U.usualFor(pts, { kind: 'audience' });
  const j = U.judge(u.comparison, u);
  assert.equal(j.spread, true);
  assert.equal(j.material, false);
  assert.equal(j.unusual, false);
});

test('u12 · MAD = 0: the move must be at least 2 rounding steps and more than 2×|usual|', () => {
  const flat = weekly('2026-07-06', [5000, 5000, 5000, 5000, 5000, 5000]);
  const judgeAfter = (value, opts) => {
    const u = U.usualFor(flat.concat([{ date: '2026-08-17', value }]), opts);
    assert.equal(u.mad, 0);
    return U.judge(u.comparison, u);
  };
  assert.equal(judgeAfter(5001, {}).spread, false, 'exact series: +1 is under 2 units');
  const exactBig = judgeAfter(5030, {});
  assert.deepEqual([exactBig.spread, exactBig.material, exactBig.unusual], [true, true, true]);
  // Rounded to 100: one display tick (+100) could be +0, so it never counts.
  const tick = judgeAfter(5100, { rounding: 'k_display' });
  assert.equal(tick.spread, false);
  const threeTicks = judgeAfter(5300, { rounding: 'k_display' });
  assert.equal(threeTicks.spread, true, 'lower bound 200 ≥ 2 steps');
});

test('u12 · judge never calls a move usual or unusual without both sides', () => {
  const j = U.judge({ ok: false }, { ok: true });
  assert.deepEqual([j.known, j.unusual, j.material], [false, null, null]);
});
