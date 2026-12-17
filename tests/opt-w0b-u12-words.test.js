'use strict';

// optimize-16 wave 0b, unit 0.12 (2026-09-25) — the plain sentences for
// Rule W and "usual" (electron/v2/read-models/presentation/usual-words.js),
// DESIGN-1.6 §4.3–§4.4: the wording ladder, the range clause, the printed
// change, and "turned up / down" only when a move is unusual.

const test = require('node:test');
const assert = require('node:assert/strict');

const U = require('../electron/v2/read-models/presentation/usual');
const W = require('../electron/v2/read-models/presentation/usual-words');
const { SERIES } = require('./opt-w0b-u12-fixtures.test.js');

const MINUS = '−';

function run(name) {
  const { points, opts, words } = SERIES[name];
  const u = U.usualFor(points, opts);
  const j = U.judge(u.comparison, u);
  return { u, c: u.comparison, j, words };
}

// A hand-built usual / comparison pair for the ladder's synthetic cases.
const usual = (median, extra = {}) => ({
  ok: true, kind: 'audience', median, mad: 5, k: 8, need: 4, lo: -10, hi: 60, from: '2026-07-20', to: '2026-09-14',
  contiguous: true, allWithinStep: false, step: 0, ...extra,
});
const change = (perWeek, extra = {}) => ({ ok: true, perWeek, perWeekLo: perWeek, perWeekHi: perWeek, ...extra });

// ── clone sentences ─────────────────────────────────────────────────────────

test('u12 words · the usual sentence for each clone series', () => {
  const ig = run('maxInstagram');
  assert.equal(W.usualSentence(ig.u, ig.words), `A usual week is about +18 (the last 8 weeks ran ${MINUS}7 to +68)`);
  const ml = run('maxSpotifyListeners');
  assert.equal(W.usualSentence(ml.u, ml.words), `A usual week moves about ±85 (the last 8 weeks ran ${MINUS}147 to +148)`);
  const kml = run('deliaSpotifyListeners');
  // Her hops skip two gaps, so they are not "the last 8 weeks".
  assert.equal(W.usualSentence(kml.u, kml.words), `A usual week moves about ±346 (8 weekly changes since Jun 1 ran ${MINUS}573 to +443)`);
  const apple = run('maxApple28d');
  assert.equal(W.usualSentence(apple.u, apple.words), 'Not enough history to say what is usual yet (2 of 4)');
  const yt = run('maxYouTube');
  assert.equal(W.usualSentence(yt.u, yt.words), 'A usual week is smaller than YouTube’s rounding (nearest 10)');
  assert.equal(W.usualSentence(ig.u, { range: false }), 'A usual week is about +18');
});

test('u12 words · the printed change (Rule W) for each clone series', () => {
  const ig = run('maxInstagram');
  assert.equal(W.changeText(ig.c, ig.words), '+8,851 vs 27,951 · Sep 14');
  const ml = run('maxSpotifyListeners');
  assert.equal(W.changeText(ml.c, ml.words), '+362 vs 2,196 · Sep 12');
  const ytm = run('deliaYouTubeMusic');
  // 2026-09-25 optimize-16 w1c: a display-rounded base carries ≈ like the change (one reading, one mark).
  assert.equal(W.changeText(ytm.c, ytm.words), '≈ +1,809 vs ≈ 488,933 · Sep 14, over 10 days (about +1,266 a week)');
  const kfb = run('deliaFacebook');
  assert.equal(W.changeText(kfb.c, kfb.words), `Not comparable: measure changed Sep 21; ${MINUS}2 vs Sep 21 (first reading as followers)`);
  const mfb = run('maxFacebook');
  assert.equal(W.changeText(mfb.c, mfb.words), 'Not comparable: measure changed Sep 21');
  const kml = run('deliaSpotifyListeners');
  assert.equal(W.changeText(kml.c), `${MINUS}133 vs 12,947 · Sep 13`);
});

test('u12 words · the ladder phrase for each clone series', () => {
  const ig = run('maxInstagram');
  assert.equal(W.ladderPhrase(ig.c, ig.u, ig.j, ig.words), 'A usual week is about +18.', 'about 490× → name the usual, no multiple');
  const ml = run('maxSpotifyListeners');
  assert.equal(W.ladderPhrase(ml.c, ml.u, ml.j), 'larger than a usual week’s swing (±85)');
  const kml = run('deliaSpotifyListeners');
  assert.equal(W.ladderPhrase(kml.c, kml.u, kml.j), 'within a usual week’s swing (±346)');
  const apple = run('maxApple28d');
  assert.equal(W.ladderPhrase(apple.c, apple.u, apple.j), 'Not enough history to say what is usual yet (2 of 4)');
  const ytm = run('deliaYouTubeMusic');
  // 2026-09-25 optimize-16 w0b (fix round): was 'about usual (a usual week is +620)',
  // which sat beside a printed "about +1,266 a week" (2× usual). The rounded
  // interval spans the bands from "below" to "far", so the phrase now only
  // names the usual and never contradicts the number beside it.
  assert.equal(W.ladderPhrase(ytm.c, ytm.u, ytm.j), 'A usual week is about +620.');
  assert.match(W.changeText(ytm.c, ytm.words), /about \+1,266 a week/);
  const kfb = run('deliaFacebook');
  assert.equal(W.ladderPhrase(kfb.c, kfb.u, kfb.j), null, 'no ladder across a source switch');
});

test('u12 words · "turned up / down" only when the move is unusual', () => {
  assert.equal(W.turnWord(run('maxInstagram').j), 'turned up');
  assert.equal(W.turnWord(run('deliaSpotifyListeners').j), null);
  assert.equal(W.turnWord(run('maxSpotifyListeners').j), null, 'rolling gauges never turn');
  assert.equal(W.turnWord({ unusual: true, direction: 'down' }), 'turned down');
  assert.equal(W.turnWord({ unusual: false, direction: 'down' }), null);
});

// ── the ladder, case by case ────────────────────────────────────────────────

test('u12 words · ladder: every band of §4.4', () => {
  const u = usual(20);
  const unusual = { unusual: true };
  const quiet = { unusual: false };
  assert.equal(W.ladderPhrase(change(25), u, quiet), 'about usual (a usual week is +20)');
  assert.equal(W.ladderPhrase(change(13.4), u, quiet), 'about usual (a usual week is +20)', '0.67 is inside');
  assert.equal(W.ladderPhrase(change(40), u, quiet), 'higher than a usual week (+20)');
  assert.equal(W.ladderPhrase(change(74), u, unusual), 'about 3.7× a usual week (+20)');
  assert.equal(W.ladderPhrase(change(200), u, unusual), 'about 10× a usual week (+20)');
  assert.equal(W.ladderPhrase(change(300), u, unusual), 'A usual week is about +20.');
  assert.equal(W.ladderPhrase(change(8), u, quiet), 'about 60% below a usual week (+20)');
  assert.equal(W.ladderPhrase(change(-50), u, unusual), 'a reversal: a usual week is about +20');
  assert.equal(W.ladderPhrase(change(-5), u, quiet), 'A usual week is about +20.', 'a quiet sign flip is not a "reversal"');
  assert.equal(W.ladderPhrase(change(140), usual(-45), unusual), `a reversal: a usual week is about ${MINUS}45`);
  assert.equal(W.ladderPhrase(change(15), usual(0.3), quiet), 'A usual week is about 0.', 'usual ≈ 0');
  assert.equal(W.ladderPhrase(change(-30), usual(-20), quiet), `about usual (a usual week is ${MINUS}20)`);
});

test('u12 words · ladder: rolling, too new, rounded', () => {
  const r = usual(85, { kind: 'rolling' });
  assert.equal(W.ladderPhrase(change(-60), r, {}), 'within a usual week’s swing (±85)');
  assert.equal(W.ladderPhrase(change(317), r, {}), 'larger than a usual week’s swing (±85)');
  assert.equal(W.ladderPhrase(change(10), { ok: false, k: 2, need: 4 }, {}), 'Not enough history to say what is usual yet (2 of 4)');
  const within = usual(0, { allWithinStep: true, step: 1000, stepAware: true });
  assert.equal(W.ladderPhrase(change(0), within, {}, { platform: 'youtubemusic' }),
    'a usual week is smaller than YouTube Music’s rounding (nearest 1,000)');
  // 2026-09-25 optimize-16 w0b (fix round): a rounded change was worded at the
  // end of its interval nearest to usual ("about usual" beside a printed 3×).
  // Now: the printed per-week rate decides the band, and a band must hold
  // across the whole interval, otherwise the phrase only names the usual.
  assert.equal(W.ladderPhrase(change(60, { perWeekLo: 10, perWeekHi: 110 }), usual(20), {}), 'A usual week is about +20.');
  assert.equal(W.ladderPhrase(change(90, { perWeekLo: 70, perWeekHi: 110 }), usual(20), {}), 'about 4.5× a usual week (+20)');
  assert.equal(W.ladderPhrase(change(22, { perWeekLo: 18, perWeekHi: 26 }), usual(20), {}), 'about usual (a usual week is +20)');
  const rr = usual(85, { kind: 'rolling' });
  assert.equal(W.ladderPhrase(change(90, { perWeekLo: 60, perWeekHi: 120 }), rr, {}), 'A usual week moves about ±85.');
  assert.equal(W.ladderPhrase(change(200, { perWeekLo: 150, perWeekHi: 250 }), rr, {}), 'larger than a usual week’s swing (±85)');
  assert.equal(W.ladderPhrase({ ok: false }, usual(20), {}), null);
});

// ── formatting ──────────────────────────────────────────────────────────────

test('u12 words · numbers: U+2212 minus, grouped thousands, two-figure multiples', () => {
  assert.equal(W.wSigned(8851), '+8,851');
  assert.equal(W.wSigned(-269), `${MINUS}269`);
  assert.equal(W.wSigned(0), '0');
  assert.equal(W.wSigned(0.4), '0');
  assert.equal(W.wSigned(null), null);
  assert.equal(W.wCount(488933), '488,933');
  assert.equal(W.wRatio(3.7), '3.7×');
  assert.equal(W.wRatio(3), '3.0×');
  assert.equal(W.wRatio(12.4), '12×');
  assert.equal(W.wRatio(221), '220×');
});

test('u12 words · dates: "Sep 21", the year only when it differs', () => {
  assert.equal(W.wDay('2026-09-21', 2026), 'Sep 21');
  assert.equal(W.wDay('2025-09-21', 2026), 'Sep 21, 2025');
  assert.equal(W.wDay('2026-09-21T18:04:17Z', 2026), 'Sep 21');
  assert.equal(W.wDay('not a date', 2026), null);
  const u = { k: 4, lo: 1, hi: 9, contiguous: false, from: '2025-12-29', comparison: { new: { date: '2026-01-26' } } };
  assert.equal(W.rangeClause(u), '4 weekly changes since Dec 29, 2025 ran +1 to +9');
});

test('u12 words · Rule W text: gap, within rounding, no history', () => {
  const gap = U.weeklyComparison([{ date: '2026-09-01', value: 100 }, { date: '2026-09-13', value: 220 }], {});
  assert.equal(W.changeText(gap), '+120 vs 100 · Sep 1, over 12 days (about +70 a week) (gap)');
  const yt = U.weeklyComparison([{ date: '2026-09-14', value: 6260 }, { date: '2026-09-21', value: 6260 }], { rounding: 'sig3' });
  assert.equal(yt.withinRounding, true);
  // 2026-09-25 optimize-16 w1c: a display-rounded base carries ≈ like the change (one reading, one mark).
  assert.equal(W.changeText(yt), 'No measurable change vs ≈\u20096,260 · Sep 14');
  const none = U.weeklyComparison([{ date: '2026-09-20', value: 1 }], {});
  assert.equal(W.changeText(none), 'Not enough history yet');
});

test('u12 words · no ASCII hyphen-minus before a number in any sentence', () => {
  const texts = [];
  for (const name of Object.keys(SERIES)) {
    const { u, c, j, words } = run(name);
    texts.push(W.usualSentence(u, words), W.changeText(c, words), W.ladderPhrase(c, u, j, words));
  }
  for (const t of texts.filter(Boolean)) assert.ok(!/(^|[\s(])-\d/.test(t), t);
});
