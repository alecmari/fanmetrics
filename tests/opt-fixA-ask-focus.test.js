'use strict';

// optimize-16 · FIX-LOOP A (2026-09-24) — "why did amber signal go up".
//
// Live: the drivers answer headlined the catalog's LARGEST rise (Feb 9–18,
// 13.4K streams) while the focus panel above it was about Amber Signal's own
// August rise, and the scope row read "window unknown". When a question names
// an entity, the answer must lead with the catalog rise overlapping THAT
// entity's own window, keep the rest below as "Other rises in your catalog",
// and state the window it used.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.resolve(ROOT, 'renderer', 'social', ...p));

async function view() {
  await esm('screens', 'explore', 'index.js');
  return esm('screens', 'explore', 'view.js');
}

function rise(start, end, delta, candidates = []) {
  return {
    windowStart: start, windowEnd: end, days: 9, delta, ratePerDay: delta / 9, residual: 2,
    baseline: { unavailable: null }, corroboration: { unavailable: true },
    candidates, borderline: [], measurementContext: [], candidatesConsidered: candidates.length + 3,
    lookbackDays: 14,
  };
}
function cand(title, relation = 'preceded') {
  return {
    kind: 'post', title, basePlatform: 'instagram', postType: 'reel', at: '2026-08-15',
    relation, possibleLagDays: [1, 9], confidence: 0.4, confidenceTier: 'moderate',
    evidence: { recurrence: {}, crossServiceCorroboration: { unavailable: true }, missingFacets: [] },
  };
}
function timingRaw(rises) {
  const slice = { rises, intervalsExamined: 60, unavailable: null };
  return {
    unread: false,
    byMetric: { streams: { byProfile: { strict: slice, balanced: slice, exploratory: slice } }, listeners: null },
  };
}
const FEB = rise('2026-02-09', '2026-02-18', 13400, [cand('Feb post 1'), cand('Feb post 2')]);
const AUG = rise('2026-08-19', '2026-08-28', 2100, [cand('Amber Signal teaser'), cand('Studio clip', 'co-occurred')]);

function glRise(start = '2026-08-17', end = '2026-08-31') {
  return {
    detectorId: 'cusum-quiet-gainer', entity: 'Amber Signal', platform: 'youtube', metric: 'streams:youtube',
    direction: 'up', window: { start, end },
    evidence: [
      { k: 'weeklyDeltaMicros', vMicros: '1419000000' },
      { k: 'baselineMedianMicros', vMicros: '276500000' },
      { k: 'sustainedWeeksCount', vMicros: '2' },
    ],
  };
}
const findings = (rows) => ({ read: true, findings: rows });

function ctx(over = {}) {
  return {
    activeArtistId: 'acct-1', exploreSeg: 'investigations', exploreFamily: 'timing',
    exploreParams: { timing: { metric: 'streams', sens: 'balanced' } },
    exploreReleases: [{ id: 'gl', title: 'Amber Signal', ok: true }], exploreSongs: [],
    exploreSavedInv: { loading: false, read: true, list: [] },
    exploreScope: { artistName: 'Elias Thorne', basePlatforms: ['spotify'] },
    exploreAsk: { view: 'answer', family: 'timing', focus: { kind: 'release', title: 'Amber Signal', id: 'gl' } },
    ...over,
  };
}
const headline = (html) => (/<h2 class="xf-headline">([^<]*)<\/h2>/.exec(html) || [])[1] || '';

test('a named entity leads the answer with ITS overlapping rise, not the catalog\'s largest', async () => {
  const { renderExploreView } = await view();
  const html = renderExploreView({ families: { timing: timingRaw([FEB, AUG]) }, findings: findings([glRise()]) }, ctx());
  const h = headline(html);
  assert.match(h, /^Amber Signal rose between Aug 17 and Aug 31, 2026/, h);
  assert.match(h, /about 1,419 a week on YouTube/, 'the measured weekly figure, never a composed total');
  assert.match(h, /2 events came just before or alongside it/);
  // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k, one decimal at k).
  // 2026-09-25 optimize-16 w0b (u06 format kernel): compact thousands are uppercase K.
  assert.doesNotMatch(h, /13\.4[kK]|Feb 9/, 'the catalog\'s largest rise no longer headlines');
  const primaryAt = html.indexOf('Amber Signal teaser');
  // 2026-09-27 optimize-16: timingFocusedAnswer/renderTimingBody now speak in
  // third person ("Elias Thorne's catalog", never "your catalog") — wording
  // only, ordering is unchanged (primary panel, then this heading, then others).
  const othersAt = html.indexOf('Other rises in Elias Thorne’s catalog');
  const febAt = html.indexOf('Feb post 1');
  assert.ok(primaryAt > -1 && othersAt > primaryAt && febAt > othersAt,
    'the overlapping rise is drawn first; the others sit below under their own heading');
  assert.doesNotMatch(html, /window unknown/);
  assert.match(html, /Aug 17 – Aug 31, 2026 · Amber Signal’s rise/, 'the scope row states the window used');
});

test('no overlapping catalog rise → the headline says so plainly', async () => {
  const { renderExploreView } = await view();
  const html = renderExploreView({ families: { timing: timingRaw([FEB]) }, findings: findings([glRise()]) }, ctx());
  const h = headline(html);
  assert.match(h, /^Amber Signal rose between Aug 17 and Aug 31, 2026/);
  // 2026-09-27 optimize-16: timingFocusedAnswer speaks in third person now
  // ("Elias Thorne's catalog streams", never "your catalog streams").
  assert.match(h, /the only rise found in Elias Thorne’s catalog streams does not overlap it/);
  // 2026-09-27 optimize-16: same third-person wording change as above ("Elias
  // Thorne's catalog", never "your catalog") — this is the no-primary-panel
  // heading, wording only.
  assert.match(html, /Rises in Elias Thorne’s catalog/);
  assert.doesNotMatch(html, /Other rises in Elias Thorne’s catalog/);
});

test('no measured rise on record for the entity → said plainly, catalog rises follow', async () => {
  const { renderExploreView } = await view();
  const html = renderExploreView({ families: { timing: timingRaw([FEB, AUG]) }, findings: findings([]) }, ctx());
  assert.match(headline(html), /^No measured rise for Amber Signal is on record/);
  assert.match(html, /Rise of Feb 9 – Feb 18, 2026/, 'the headline rise window, not "window unknown"');
  assert.doesNotMatch(html, /window unknown/);
});

test('without a focus the answer is unchanged, and the scope row still states a window', async () => {
  const { renderExploreView } = await view();
  const html = renderExploreView({ families: { timing: timingRaw([FEB, AUG]) } },
    ctx({ exploreAsk: { view: 'answer', family: 'timing' } }));
  // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k, one decimal at k).
  // 2026-09-25 optimize-16 w0b (u06 format kernel): compact thousands are uppercase K.
  assert.match(headline(html), /^2 events preceded a rise of 13\.4K streams between Feb 9, 2026 and Feb 18, 2026/);
  assert.doesNotMatch(html, /Other rises in your catalog/);
  assert.match(html, /Rise of Feb 9 – Feb 18, 2026/);
  assert.doesNotMatch(html, /window unknown/);
});

test('hostile entity titles are escaped in the focused headline', async () => {
  const { renderExploreView } = await view();
  const XSS = '<img src=x onerror=alert(1)>';
  const f = glRise(); f.entity = XSS;
  const html = renderExploreView({ families: { timing: timingRaw([AUG]) }, findings: findings([f]) },
    ctx({ exploreAsk: { view: 'answer', family: 'timing', focus: { kind: 'release', title: XSS } } }));
  assert.doesNotMatch(html, /<img src=x/);
});
