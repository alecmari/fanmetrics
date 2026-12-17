'use strict';

// numbers-17 F-U5 — the Explore questions (rel-week-top, rel-still-growing,
// rel-share-90) on the NEW discography release shape (owner rulings
// 2026-10-12): the headline is ONE combined gain (each service over its own
// dates) with the per-service breakdown beside it. Hermetic, fixture-shaped
// rows: a 9-day-span service, a service with no earlier reading, Apple under
// both keys, and an album where one track was never read.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const esm = (...p) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', ...p));

const lp = (platform, label, o = {}) => ({
  platform, label, lifetime: 1000, dataThrough: '2026-10-12', gain: 100, included: true,
  spanDays: 7, spanMinDays: 7, spanMaxDays: 7, fromDate: '2026-10-05', toDate: '2026-10-12', excludedReason: null, ...o,
});
const none = (platform, label, reason, o = {}) => lp(platform, label, { gain: null, included: false, spanDays: null, spanMinDays: null, spanMaxDays: null, fromDate: null, toDate: null, excludedReason: reason, ...o });

function rel(id, title, parts, over = {}) {
  const inc = parts.filter((x) => x.included);
  const gain = inc.reduce((n, x) => n + x.gain, 0);
  const spans = inc.map((x) => x.spanDays);
  return {
    id, title, releaseType: 'single', releaseDate: '2025-01-01',
    combinedGain: {
      gain, perWeek: gain, priorLifetime: inc.reduce((n, x) => n + x.lifetime, 0) - gain,
      fromDate: inc.map((x) => x.fromDate).sort()[0], toDate: inc.map((x) => x.toDate).sort().pop(),
      spanRange: { min: Math.min(...spans), max: Math.max(...spans) },
      coverage: { n: inc.length, of: parts.length }, tracks: { measured: 1, total: 1 },
    },
    lifetimeByPlatform: parts,
    ...over,
  };
}

// Song A: Spotify over 9 days, Apple (canonical key only), Amazon with no prior reading.
const A = () => rel('a', 'Song A', [
  lp('spotify', 'Spotify', { gain: 1324, lifetime: 69263, spanDays: 9, spanMinDays: 9, spanMaxDays: 9, fromDate: '2026-10-03' }),
  lp('applemusic', 'Apple Music', { gain: 234, lifetime: 9927 }),
  none('amazon', 'Amazon Music', 'first-reading', { lifetime: 1805 }),
]);
// Song B: a smaller gain; Apple appears under BOTH keys in the payload.
const B = () => rel('b', 'Song B', [
  lp('spotify', 'Spotify', { gain: 500, lifetime: 20000 }),
  lp('apple', 'Apple Music', { gain: 50, lifetime: 3000 }),
  lp('applemusic', 'Apple Music', { gain: 50, lifetime: 3000 }),
], { _dup: true });
// Album C: one of two tracks never read.
const C = () => rel('c', 'Album C', [lp('spotify', 'Spotify', { gain: 40, lifetime: 900 })], { releaseType: 'album' });

async function ask(id, src) {
  const { answerQuestion } = await esm('screens', 'explore', 'questions', 'catalog.js');
  return answerQuestion(id, src);
}
const w = (...releases) => ({ releases });

test('rel-week-top: the COMBINED gain leads, with each service, its span and what it covers', async () => {
  const c = C(); c.combinedGain.tracks = { measured: 1, total: 2 };
  const a = await ask('rel-week-top', { disco: { w7: w(B(), A(), c) } });
  assert.equal(a.status, 'ok');
  assert.equal(a.subject, 'Song A');
  assert.equal(a.fig, '+1,558', '1,324 + 234, Amazon (no prior reading) excluded');
  assert.equal(a.unit, 'streams across 2 of 3 services');
  assert.match(a.win, /over 7–9 days/);
  assert.match(a.sentence, /Spotify \+1,324 \(9 days, through Oct 12\)/);
  assert.match(a.sentence, /Apple Music \+234 \(7 days/);
  assert.match(a.sentence, /Not counted — Amazon Music: no earlier reading/);
  assert.match(a.sentence, /about 1,558 per 7 days/, 'span ≠ 7 carries a per-7-day rate');
  assert.deepEqual(a.breakdown.map((x) => x.platform), ['spotify', 'applemusic']);
  assert.equal(a.breakdown.reduce((n, x) => n + x.gain, 0), 1558);
  assert.deepEqual(a.bars.map((b) => b.fig), ['+1,558', '+550', '+40']);
  assert.ok(!/Spotify only|leading service|never added/.test(a.sentence + a.method + a.unit));
});

test('rel-week-top: apple + applemusic are ONE service, never double counted in the breakdown', async () => {
  const a = await ask('rel-week-top', { disco: { w7: w(B()) } });
  assert.equal(a.breakdown.filter((x) => x.platform === 'applemusic').length, 1);
  assert.equal(a.breakdown.length, 2);
});

test('rel-week-top: an album with a track missing says "N of M tracks"', async () => {
  const c = C(); c.combinedGain.tracks = { measured: 1, total: 2 };
  const a = await ask('rel-week-top', { disco: { w7: w(c) } });
  assert.match(a.sentence, /Counts 1 of 2 tracks/);
});

test('rel-week-top: no measured gain anywhere is an honest empty, never 0', async () => {
  const noGain = { ...A(), combinedGain: { gain: null, coverage: { n: 0, of: 1 } } };
  const a = await ask('rel-week-top', { disco: { w7: w(noGain) } });
  assert.equal(a.status, 'empty');
  assert.equal(a.fig, null);
});

test('rel-still-growing: compares like for like per service across the 28- and 56-day windows', async () => {
  const mk = (gain28, gain56) => ({
    w28: rel('x', 'Old Song', [lp('spotify', 'Spotify', { gain: gain28, lifetime: 5000, spanDays: 28, spanMinDays: 28, spanMaxDays: 28, fromDate: '2026-09-14', toDate: '2026-10-12' }),
      lp('applemusic', 'Apple Music', { gain: 10, lifetime: 900, spanDays: 28, spanMinDays: 28, spanMaxDays: 28, fromDate: '2026-09-14', toDate: '2026-10-12' })]),
    // Apple has no 56-day reading: only Spotify is compared.
    w56: rel('x', 'Old Song', [lp('spotify', 'Spotify', { gain: gain56, lifetime: 5000, spanDays: 56, spanMinDays: 56, spanMaxDays: 56, fromDate: '2026-08-17', toDate: '2026-10-12' }),
      none('applemusic', 'Apple Music', 'prior-too-old', { lifetime: 900 })]),
  });
  const { w28, w56 } = mk(300, 500);
  const a = await ask('rel-still-growing', { disco: { w28: w(w28), w56: w(w56) } });
  assert.equal(a.status, 'ok');
  assert.equal(a.fig, '1 of 1');
  assert.match(a.sentence, /300 against 200, combined across 1 of 2 services \(Apple Music not measured in both windows/);
  assert.match(a.win, /Aug 17 → Sep 14 vs Sep 14 → Oct 12 · combined across services/);
  assert.ok(!/Spotify only/.test(a.method));
});

test('rel-share-90: share of the same services’ total, services without an earlier reading named', async () => {
  const r = rel('s', 'Song S', [
    lp('spotify', 'Spotify', { gain: 600, lifetime: 2000, spanDays: 90, spanMinDays: 90, spanMaxDays: 90, fromDate: '2026-07-14' }),
    lp('applemusic', 'Apple Music', { gain: 200, lifetime: 1000, spanDays: 88, spanMinDays: 88, spanMaxDays: 88, fromDate: '2026-07-16' }),
    none('amazon', 'Amazon Music', 'first-reading', { lifetime: 500 }),
  ]);
  const a = await ask('rel-share-90', { disco: { w90: w(r) } });
  assert.equal(a.status, 'ok');
  assert.equal(a.fig, '27%', '800 of 3,000 (Amazon excluded from both sides)');
  assert.match(a.sentence, /800 of 3,000\) across 2 of 3 services/);
  assert.match(a.sentence, /Not counted — Amazon Music: no earlier reading/);
  assert.equal(a.breakdown.length, 2);
});

test('ask captions: the evidence table describes the combined total and its breakdown', async () => {
  const { evidenceFor } = await esm('screens', 'explore', 'ask-sheet-model.js');
  const g = await esm('screens', 'explore', 'families', 'growth.js');
  const prev = global.window;
  global.window = { api: { v2: { discography: { load: async () => ({ ok: true, releases: [A()] }) } } } };
  let raw;
  try { raw = await g.loadGrowthFamilyVM('acc'); } finally { global.window = prev; }
  const ev = evidenceFor('growth', raw, { growth: { win: '90', rank: 'gained' } });
  assert.ok(!/leading service|never added/.test(ev.caption), ev.caption);
  assert.match(ev.caption, /combined across services/);
  assert.equal(ev.cols[ev.cols.length - 1].label, 'By service');
  assert.match(ev.rows[0][ev.rows[0].length - 1], /Spotify \+1,324/);
  assert.match(ev.rows[0][ev.rows[0].length - 1], /Amazon Music not counted/);
});

// ── critic repros (revision 1) ──────────────────────────────────────────────

test('rel-week-top: a service whose tracks have different spans still prints its span and data-through date', async () => {
  const r = rel('al', 'Album', [lp('spotify', 'Spotify', { gain: 500, spanDays: null, spanMinDays: 7, spanMaxDays: 9 }), none('amazon', 'Amazon Music', 'first-reading')], { releaseType: 'album' });
  const a = await ask('rel-week-top', { disco: { w7: w(r) } });
  assert.match(a.sentence, /Spotify \+500 \(7–9 days, through Oct 12\)/);
  assert.equal(a.breakdown[0].spanDays, 7);
  assert.equal(a.breakdown[0].spanMaxDays, 9);
});

test('rel-week-top: every bar equals the sum of its own services; a double-keyed Apple is counted once', async () => {
  const rels = [A(), B(), C()];
  const a = await ask('rel-week-top', { disco: { w7: w(...rels) } });
  assert.deepEqual(a.bars.map((b) => b.fig), ['+1,558', '+550', '+40']);
  for (const r of rels) {
    const seen = new Map();
    for (const x of r.lifetimeByPlatform) if (x.included) seen.set(x.platform === 'apple' ? 'applemusic' : x.platform, x.gain);
    const want = Array.from(seen.values()).reduce((n, g) => n + g, 0);
    const one = await ask('rel-week-top', { disco: { w7: w(r) } });
    assert.equal(one.breakdown.reduce((n, x) => n + x.gain, 0), want, r.title);
    assert.equal(one.fig.replace(/[+,]/g, ''), String(want), r.title);
  }
});

test('rel-week-top: tracks missing on only some services are still named (rule 5)', async () => {
  const c = C(); c.combinedGain.tracks = { measured: 3, total: 3, perService: { min: 1, max: 3 }, complete: false };
  const a = await ask('rel-week-top', { disco: { w7: w(c) } });
  assert.match(a.sentence, /Counts 1–3 of 3 tracks per service/);
});

test('rel-week-top: Spotify’s own 7-day figure appears only as a labelled cross-check, never in the sum', async () => {
  const r = A(); r.lifetimeByPlatform[0].spotifyOwn7d = { value: 1500, day: '2026-10-12' };
  const a = await ask('rel-week-top', { disco: { w7: w(r) } });
  assert.equal(a.fig, '+1,558');
  assert.match(a.method, /Cross-check only: Spotify’s own 7-day figure for this release is 1,500/);
});

test('rel-week-top: the sentence and win name coverage and span', async () => {
  const a = await ask('rel-week-top', { disco: { w7: w(A()) } });
  assert.match(a.unit, /2 of 3 services/);
  assert.match(a.win, /over 7–9 days/);
});

test('saved-investigation growth unit names the real coverage and span on the new shape', async () => {
  const g = await esm('screens', 'explore', 'families', 'growth.js');
  const { investigationAnswer } = await esm('screens', 'explore', 'answer.js');
  const prev = global.window;
  global.window = { api: { v2: { discography: { load: async () => ({ ok: true, releases: [A()] }) } } } };
  let raw;
  try { raw = await g.loadGrowthFamilyVM('acc'); } finally { global.window = prev; }
  const a = investigationAnswer('growth', raw, { win: '90', rank: 'gained' });
  assert.match(a.unit, /^streams · across 2 of 3 services · Song A · over 7–9 days/);
  assert.ok(!/all services/.test(a.unit));
});

test('question headers never contradict the figure: no "this week", no "Spotify total"', async () => {
  const { QUESTIONS } = await esm('screens', 'explore', 'questions', 'catalog.js');
  const q = (id) => QUESTIONS.find((x) => x.id === id).q;
  assert.ok(!/this week/i.test(q('rel-week-top')));
  assert.ok(!/Spotify/i.test(q('rel-share-90')));
});

test('rel-week-top: a payload that disagrees with its breakdown rebuilds the whole combined block (critic repro)', async () => {
  const r = rel('b', 'Song B', [
    lp('spotify', 'Spotify', { gain: 500, lifetime: 20000, spanDays: 9, spanMinDays: 9, spanMaxDays: 9 }),
    lp('apple', 'Apple Music', { gain: 50, lifetime: 3000, spanDays: 9, spanMinDays: 9, spanMaxDays: 9 }),
    lp('applemusic', 'Apple Music', { gain: 50, lifetime: 3000, spanDays: 9, spanMinDays: 9, spanMaxDays: 9 }),
  ]);
  r.combinedGain = { gain: 600, perWeek: 466.7, priorLifetime: 25400, fromDate: '2026-10-03', toDate: '2026-10-12', spanRange: { min: 9, max: 9 }, coverage: { n: 3, of: 3 }, tracks: { measured: 1, total: 1 } };
  const a = await ask('rel-week-top', { disco: { w7: w(r) } });
  assert.equal(a.fig, '+550');
  assert.equal(a.unit, 'streams across 2 services');
  assert.match(a.sentence, /about 428 per 7 days/);
  assert.ok(!/467|across 3/.test(a.sentence + a.unit));
  const s = r;
  const sh = await ask('rel-share-90', { disco: { w90: w(s) } });
  // 9-day lanes are not a 90-day window: the share refuses to add them (owner rule: windows must match).
  assert.match(sh.sentence, /No release has a stream reading from about 90 days ago/);
});

test('rel-still-growing: the like-for-like filter and the dropped list agree', async () => {
  const mk = (gA, gB, extra = []) => {
    const w28 = rel('x', 'Song X', [lp('spotify', 'Spotify', { gain: gA, fromDate: '2026-09-14', toDate: '2026-10-12', spanDays: 28, spanMinDays: 28, spanMaxDays: 28 }), ...extra.map((e) => lp(e, e, { gain: 5, fromDate: '2026-09-14', toDate: '2026-10-12', spanDays: 28, spanMinDays: 28, spanMaxDays: 28 }))]);
    const w56 = rel('x', 'Song X', [lp('spotify', 'Spotify', { gain: gB, fromDate: '2026-08-17', toDate: '2026-10-12', spanDays: 56, spanMinDays: 56, spanMaxDays: 56 })]);
    return { w28, w56 };
  };
  const { w28, w56 } = mk(100, 150, ['amazon']);
  const a = await ask('rel-still-growing', { disco: { w28: w(w28), w56: w(w56) } });
  assert.match(a.sentence, /combined across 1 of 2 services \(Amazon Music not measured in both windows/i);
});

test('youtube (video) and youtubemusic are two separate services in the breakdown', async () => {
  const r = rel('y', 'Song Y', [lp('youtube', 'YouTube', { gain: 70 }), lp('youtubemusic', 'YouTube Music', { gain: 30 })]);
  const a = await ask('rel-week-top', { disco: { w7: w(r) } });
  assert.equal(a.fig, '+100');
  assert.equal(a.breakdown.length, 2);
  assert.deepEqual(a.breakdown.map((x) => x.platform).sort(), ['youtube', 'youtubemusic']);
});

test('rel-week-top: an empty releases list is an honest empty, never a 0', async () => {
  const a = await ask('rel-week-top', { disco: { w7: { releases: [] } } });
  assert.equal(a.status, 'empty');
  assert.equal(a.fig, null);
});
