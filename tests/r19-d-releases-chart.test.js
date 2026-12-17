'use strict';

// Plan D Releases, Task 9: event diamonds and the window on the release gain
// chart (design review M6 / controller ruling 8, C5).
//
// Fixture "Paper Moons", out 2026-09-04, today 2026-11-14. Spotify read every
// Friday from Sep 4 to Nov 13 (eleven readings, ten weekly steps). A calendar
// event on 2026-10-10 ("Oct 10 · Show: Bottleneck, Lawrence") sits inside the
// release's life. The scope "Last 28 days" ends 2026-11-14 (Oct 18 to Nov 14).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-paper';
const SHOW = 'Oct 10 · Show: Bottleneck, Lawrence';

globalThis.localStorage = globalThis.localStorage || {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};

const calls = [];
let answer = { available: true, markers: [{ day: '2026-10-10', label: SHOW, eventId: 'ev-1', type: 'show' }] };
globalThis.window = globalThis.window || {};
globalThis.window.api = { v2: { events: { chartMarkers: async (payload) => { calls.push(payload); return answer; } } } };

const DAY = 86400000;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const FRIDAYS = Array.from({ length: 11 }, (_, i) => addDays('2026-09-04', i * 7));

function release({ id = 'rel-1', out = '2026-09-04', dates = FRIDAYS } = {}) {
  const points = dates.map((_, i) => 1000 + i * 900 + (i % 3) * 40);
  return {
    id, title: 'Paper Moons', releaseType: 'Single', releaseDate: `${out}T00:00:00Z`,
    sparkChart: { dates, series: [{ platformKey: 'spotify', points }] },
  };
}

const SCOPE_28 = { startMs: Date.UTC(2026, 9, 18), endMs: Date.UTC(2026, 10, 14), preset: '28d' };

const ctxOf = (state, extra = {}) => ({
  activeArtistId: ACC, artistName: 'Paper', collectRole: 'writer', mediaCache: {},
  discography: { today: '2026-11-14', releases: [], report: null, syncPlatforms: [] },
  scope: state.globalScope || null, chartWindows: state.chartWindows || {}, ...extra,
});

async function page(vm, ctx, mode = 'week') {
  localStorage.setItem('sa_release_momentum', mode);
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  return renderReleasePage(vm, ctx);
}

const chartWrap = (html) => {
  const m = /<div class="rp-chart" data-chart-id="release-momentum" data-from="([^"]*)" data-to="([^"]*)">/.exec(html);
  assert.ok(m, 'the chart names its window');
  return { from: m[1], to: m[2] };
};
const barCount = (html) => (html.match(/<rect class="ck-wk__bar[ "]/g) || []).length;
const CAUSE = /\b(because|drove|due to)\b/i;

async function fresh() {
  const H = await import(url('screens/music/handlers.js'));
  H.__resetReleaseChartSeedForTest();
  return H;
}

test('opening the release under a 28-day scope seeds the chart window to its whole life; the chip offers the scope back', async () => {
  const H = await fresh();
  const state = { activeArtistId: ACC, currentReleaseId: 'rel-1', globalScope: SCOPE_28, chartWindows: {} };
  H.seedReleaseChartWindow(state, 'rel-1', '2026-09-04', '2026-11-14');
  assert.deepEqual(state.chartWindows['release-momentum'], { from: '2026-09-04', to: '2026-11-14' });
  const html = await page(release(), ctxOf(state));
  assert.deepEqual(chartWrap(html), { from: '2026-09-04', to: '2026-11-14' });
  assert.equal(barCount(html), 10, 'ten weekly bars in Per week');
  const chip = /<div class="win-chip" data-chart-id="release-momentum">[\s\S]*?<\/div>/.exec(html);
  assert.ok(chip, 'the window chip');
  assert.match(chip[0], /This chart shows Sep 4 to Nov 14/);
  assert.match(chip[0], /<button[^>]*data-action="chart-window-reset"[^>]*data-chart-id="release-momentum"/);
  assert.match(chip[0], /Use last 28 days/);
});

test('after the reset the chart follows the scope; the same release does not seed again; another release does', async () => {
  const H = await fresh();
  const { clearChartWindow } = await import(url('core/scope-state.js'));
  const state = { activeArtistId: ACC, currentReleaseId: 'rel-1', globalScope: SCOPE_28, chartWindows: {} };
  H.seedReleaseChartWindow(state, 'rel-1', '2026-09-04', '2026-11-14');
  clearChartWindow(state, 'release-momentum');
  let html = await page(release(), ctxOf(state));
  assert.deepEqual(chartWrap(html), { from: '2026-10-18', to: '2026-11-14' });
  assert.doesNotMatch(html, /win-chip/);
  H.seedReleaseChartWindow(state, 'rel-1', '2026-09-04', '2026-11-14');
  assert.equal(state.chartWindows['release-momentum'], undefined, 'a re-render of the same release does not seed');
  html = await page(release(), ctxOf(state));
  assert.deepEqual(chartWrap(html), { from: '2026-10-18', to: '2026-11-14' });
  H.seedReleaseChartWindow(state, 'rel-2', '2026-08-01', '2026-11-14');
  assert.deepEqual(state.chartWindows['release-momentum'], { from: '2026-08-01', to: '2026-11-14' }, 'another release seeds');
});

test('a release out inside the scope: nothing is seeded, the chart draws the scope, no chip; an older seed is cleared', async () => {
  const H = await fresh();
  const state = { activeArtistId: ACC, currentReleaseId: 'rel-1', globalScope: SCOPE_28, chartWindows: {} };
  H.seedReleaseChartWindow(state, 'rel-1', '2026-09-04', '2026-11-14');
  H.seedReleaseChartWindow(state, 'rel-new', '2026-11-01', '2026-11-14');
  assert.equal(state.chartWindows['release-momentum'], undefined);
  const late = FRIDAYS.filter((d) => d >= '2026-10-16');
  const html = await page(release({ id: 'rel-new', out: '2026-11-01', dates: late }), ctxOf(state));
  assert.deepEqual(chartWrap(html), { from: '2026-10-18', to: '2026-11-14' });
  assert.doesNotMatch(html, /win-chip/);
});

test('with no scope the chart draws the release\'s life and no chip', async () => {
  const H = await fresh();
  const state = { activeArtistId: ACC, currentReleaseId: 'rel-1', globalScope: null, chartWindows: {} };
  H.seedReleaseChartWindow(state, 'rel-1', '2026-09-04', '2026-11-14');
  assert.equal(state.chartWindows['release-momentum'], undefined);
  const html = await page(release(), ctxOf(state));
  assert.deepEqual(chartWrap(html), { from: '2026-09-04', to: '2026-11-14' });
  assert.equal(barCount(html), 10);
  assert.doesNotMatch(html, /win-chip/);
});

test('the chart head holds one "Spotify only" token', async () => {
  const html = await page(release(), ctxOf({ globalScope: null, chartWindows: {} }));
  const head = /<section[^>]*id="rp-mom"[\s\S]*?<\/header>|id="rp-mom"[\s\S]*?class="pa-body/.exec(html);
  assert.ok(head);
  assert.equal((head[0].match(/class="kit-token[^"]*"[\s\S]*?Spotify only/g) || []).length, 1);
});

test('markers not primed: the chart renders with no markers and no error', async () => {
  const { forgetCalendarMarkers } = await import(url('components/chart-marker-sources.js'));
  forgetCalendarMarkers();
  for (const mode of ['week', 'total']) {
    const html = await page(release(), ctxOf({ globalScope: null, chartWindows: {} }), mode);
    assert.match(html, /id="rp-mom"/);
    assert.doesNotMatch(html, /chart-evt/, mode);
  }
});

test('primed once for the release\'s life: Total and Per week each draw one diamond with the event\'s own words, a press target for What else happened', async () => {
  const H = await fresh();
  const { forgetCalendarMarkers } = await import(url('components/chart-marker-sources.js'));
  forgetCalendarMarkers();
  calls.length = 0;
  let renders = 0;
  const state = { route: 'music', activeArtistId: ACC, currentReleaseId: 'rel-1', releaseDetailPage: release(), globalScope: null, chartWindows: {}, _render() { renders += 1; } };
  assert.equal(await H.primeReleaseCalendarMarkers(state, ACC, '2026-09-04', '2026-11-14'), true, 'repaints once when events arrive');
  assert.equal(renders, 1);
  assert.equal(await H.primeReleaseCalendarMarkers(state, ACC, '2026-09-04', '2026-11-14'), false, 'already primed: no second read');
  assert.equal(calls.length, 1, 'one read per screen');
  assert.deepEqual(calls[0], { accountId: ACC, from: '2026-09-04', to: '2026-11-14' });
  for (const mode of ['total', 'week']) {
    const html = await page(release(), ctxOf(state), mode);
    const marks = [...html.matchAll(/<g class="chart-evt chart-evt--calendar[^"]*"([^>]*)>/g)];
    assert.equal(marks.length, 1, `${mode}: one diamond`);
    const attrs = marks[0][1];
    assert.match(attrs, /data-evt-items="Event&#9;Oct 10 · Show: Bottleneck, Lawrence"|data-evt-items="Event\tOct 10 · Show: Bottleneck, Lawrence"/);
    const aria = /aria-label="([^"]*)"/.exec(attrs);
    assert.ok(aria, `${mode}: the diamond has an accessible name`);
    assert.ok(aria[1].includes(SHOW), `${mode}: the accessible name carries the event's own words: ${aria[1]}`);
    assert.doesNotMatch(aria[1], CAUSE);
    assert.match(attrs, /data-action="what-else-open"/);
    assert.match(attrs, /data-we-from="2026-10-10"/);
    assert.match(attrs, /data-we-to="2026-10-10"/);
    assert.match(attrs, new RegExp(`data-we-account="${ACC}"`));
    assert.match(attrs, /role="button" tabindex="0"/);
  }
  // another artist's page peeks nothing (never this artist's events)
  const other = await page(release(), ctxOf(state, { activeArtistId: 'acc-other' }), 'total');
  assert.doesNotMatch(other, /chart-evt/);
});

test('a prime that is not read draws nothing and does not repaint', async () => {
  const H = await fresh();
  const { forgetCalendarMarkers } = await import(url('components/chart-marker-sources.js'));
  forgetCalendarMarkers();
  const keep = answer;
  answer = { ok: false };
  let renders = 0;
  const state = { route: 'music', activeArtistId: ACC, currentReleaseId: 'rel-1', releaseDetailPage: release(), _render() { renders += 1; } };
  try {
    assert.equal(await H.primeReleaseCalendarMarkers(state, ACC, '2026-09-04', '2026-11-14'), false);
    assert.equal(renders, 0);
    const html = await page(release(), ctxOf({ globalScope: null, chartWindows: {} }), 'total');
    assert.doesNotMatch(html, /chart-evt/);
  } finally { answer = keep; forgetCalendarMarkers(); }
});

test('a week with no reading is a gap, never a zero bar', async () => {
  const holed = FRIDAYS.filter((d) => d !== '2026-10-09' && d !== '2026-10-16');
  const html = await page(release({ dates: holed }), ctxOf({ globalScope: null, chartWindows: {} }));
  assert.match(html, /No capture/);
  assert.doesNotMatch(html, /ck-wk__bar--flat/);
});

test('the release-open path seeds the window and primes the markers once, beside the journal prime', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'handlers.js'), 'utf8');
  const at = src.indexOf('primeReleaseJournalMarkers(state, loadArtist, state.currentReleaseId)');
  assert.ok(at > 0);
  const near = src.slice(at, at + 1500);
  assert.match(near, /seedReleaseChartWindow\(state, /);
  assert.match(near, /primeReleaseCalendarMarkers\(state, loadArtist, /);
});
