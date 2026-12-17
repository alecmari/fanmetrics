'use strict';

// optimize-16 wave 0b integration (w0bi, 2026-09-25) — unit 0.12 verifier issues.
//
//   1. A rolling-listener reading of 0 is a FAILED scrape (HARD-029,
//      electron/v2/read-models/reach.js), so usual.js treats it as absent.
//      Clone repro: Elias Thorne Spotify monthly_listeners 2026-05-12 = 0 gave
//      "+2,932 vs 0 · May 12" (endDate May 18) and a ±1,451 swing "ran −3,111
//      to +2,852" (endDate Jun 8), about 17× the real swing.
//   2. timing-context returns the full K23 parts: "around the same time as",
//      the timing precision and the base rate, with no causal verb anywhere.
//   3. Orchestrator rulings recorded in usual.js: chained anchors (±85 / ±346)
//      and the data-supported range "−7 to +68".

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PRES = path.join(ROOT, 'electron/v2/read-models/presentation');
const U = require(path.join(PRES, 'usual.js'));
const W = require(path.join(PRES, 'usual-words.js'));
const T = require(path.join(PRES, 'timing-context.js'));
const { SERIES, MAX_IG_POSTS } = require('./opt-w0b-u12-fixtures.test.js');

const ML = SERIES.maxSpotifyListeners;

test('w0bi u12 · a rolling gauge at 0 is a failed scrape: dropped, never a base or an anchor', () => {
  const { list, dropped } = U.prepareReadings(ML.points, ML.opts);
  assert.equal(dropped.failedZero, 1, 'the one stored 0 (2026-05-12)');
  assert.ok(!list.some((r) => r.value <= 0), 'no reading of 0 or less survives');
  assert.ok(!list.some((r) => r.date === '2026-05-12'));

  // endDate May 18: the base is the real May 11 reading, never "vs 0".
  const a = U.usualFor(ML.points, { ...ML.opts, endDate: '2026-05-18' });
  assert.equal(a.comparison.ok, true);
  assert.notEqual(a.comparison.base.value, 0);
  assert.equal(a.comparison.base.date, '2026-05-11');
  const txt = W.changeText(a.comparison, ML.words);
  assert.doesNotMatch(txt, /vs 0\b/);
  assert.match(txt, /vs 3,054 · May 11/);

  // endDate Jun 8: the swing is built from real readings only.
  const b = U.usualFor(ML.points, { ...ML.opts, endDate: '2026-06-08' });
  assert.equal(b.ok, true);
  assert.ok(b.median < 200, `swing ${b.median} is a real weekly move, not the 0-scrape artefact (±1,451)`);
  assert.ok(b.lo > -1000 && b.hi < 1000, `range ${b.lo}..${b.hi}`);
  for (const h of b.hops) assert.notEqual(h.from, '2026-05-12');
  assert.doesNotMatch(W.usualSentence(b, ML.words), /1,451|3,111|2,852/);

  // The pinned spec figure is untouched (the 0 is 18 weeks before Sep 20).
  const now = U.usualFor(ML.points, ML.opts);
  assert.equal(Math.round(now.median), 85);
});

test('w0bi u12 · the zero rule is for rolling gauges only, and can be opted out of', () => {
  const pts = [
    { date: '2026-08-01', value: 10 }, { date: '2026-08-08', value: 0 }, { date: '2026-08-15', value: 5 },
  ];
  // An audience count of 0 is a real reading (the platform reported 0).
  assert.equal(U.prepareReadings(pts, { kind: 'audience' }).list.length, 3);
  assert.equal(U.prepareReadings(pts, { kind: 'cumulative' }).list.length, 3);
  // A rolling gauge drops it…
  const r = U.prepareReadings(pts, { kind: 'rolling', window: '28d' });
  assert.equal(r.list.length, 2);
  assert.equal(r.dropped.failedZero, 1);
  // …negatives too (a workbook backfill wrote negatives, HARD-029)…
  assert.equal(U.prepareReadings([{ date: '2026-08-01', value: -296 }], { kind: 'rolling', window: '28d' }).dropped.failedZero, 1);
  // …unless the caller says 0 is a real value for this gauge.
  assert.equal(U.prepareReadings(pts, { kind: 'rolling', window: '28d', zeroIsReading: true }).list.length, 3);
});

test('w0bi u12 · the renderer twin drops the same 0', async () => {
  const R = await import(path.join(ROOT, 'renderer/social/adapters/_shared/usual.js'));
  for (const endDate of ['2026-05-18', '2026-06-08']) {
    const o = { ...ML.opts, endDate };
    assert.deepEqual(R.usualFor(ML.points, o), U.usualFor(ML.points, o), endDate);
  }
  assert.deepEqual(R.prepareReadings(ML.points, ML.opts).dropped, U.prepareReadings(ML.points, ML.opts).dropped);
});

test('w0bi u12 · timingNote returns the full K23 parts', async () => {
  const ig = SERIES.maxInstagram;
  const u = U.usualFor(ig.points, ig.opts);
  const tn = T.timingNote(ig.points, MAX_IG_POSTS, u, ig.opts);
  assert.equal(tn.ok, true);
  const p = tn.parts;
  assert.equal(p.phrase, 'around the same time as');
  assert.equal(p.sameTime, 'around the same time as the Sep 15 reel and the Sep 17 photo');
  assert.equal(p.precisionDays, 7);
  assert.equal(p.precisionText, '±7 days');
  assert.equal(p.caveat, 'timing only; readings are a week apart');
  assert.equal(p.baseRateText, tn.baseRateText);
  assert.match(p.baseRateText, /8 of 12 weekly intervals on this account had posts, and the largest weekly move was \+244\./);
  assert.match(p.noJumpText, /^(None of those 8 had an unusual move\.|\d+ of those 8 had no unusual move\.)$/);
  // The §4.5 lead is unchanged.
  assert.equal(tn.lead, 'Posted between the Sep 14 and Sep 21 readings (timing only, ±7 days): the Sep 15 reel and the Sep 17 photo.');
  // No causal verb anywhere in the parts.
  for (const [k, v] of Object.entries(p)) {
    if (typeof v === 'string') assert.equal(T.causalVerbIn(v), null, `${k}: ${v}`);
  }
  // The twin agrees.
  const R = await import(path.join(ROOT, 'renderer/social/adapters/_shared/usual.js'));
  assert.deepEqual(R.timingNote(ig.points, MAX_IG_POSTS, R.usualFor(ig.points, ig.opts), ig.opts).parts, p);
});

test('w0bi u12 · no posts in the interval: sameTime is null, the precision and caveat still stand', () => {
  const ig = SERIES.maxInstagram;
  const u = U.usualFor(ig.points, ig.opts);
  const tn = T.timingNote(ig.points, [], u, ig.opts);
  assert.equal(tn.parts.sameTime, null);
  assert.equal(tn.parts.precisionText, '±7 days');
  assert.match(tn.lead, /^No posts on this account between the Sep 14 and Sep 21 readings\.$/);
  assert.equal(tn.parts.noJumpText, null, 'no earlier posts, no base-rate count');
});

test('w0bi u12 · a capture with no time widens the precision by a day and says so', () => {
  const pts = [
    { date: '2026-09-07', value: 100 }, { date: '2026-09-14', value: 110 }, { date: '2026-09-21', value: 900 },
    { date: '2026-08-31', value: 95 }, { date: '2026-08-24', value: 90 }, { date: '2026-08-17', value: 85 },
  ];
  const u = U.usualFor(pts, { kind: 'audience' });
  const tn = T.timingNote(pts, [{ id: 1, type: 'reel', publishedAt: '2026-09-16T12:00:00Z' }], u, { kind: 'audience' });
  assert.equal(tn.parts.precisionDays, 8);
  assert.equal(tn.parts.precisionText, '±8 days');
  assert.equal(tn.parts.caveat, 'timing only; readings are a week apart, capture time not recorded');
});

test('w0bi u12 · the orchestrator rulings are recorded next to the rules', () => {
  const src = require('fs').readFileSync(path.join(PRES, 'usual.js'), 'utf8');
  assert.match(src, /CHAINED ANCHORS — DECIDED/);
  assert.match(src, /−7\s*\n?\/\/\s*to \+68/);
  assert.match(src, /stamping\s*\n?\/\/\s*began is not a source change/);
  const ig = SERIES.maxInstagram;
  const u = U.usualFor(ig.points, ig.opts);
  assert.equal(W.rangeClause(u), 'the last 8 weeks ran −7 to +68');
});
