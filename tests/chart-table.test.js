'use strict';

// chart-table.test.js — UNIT U3.3 (audit F-08): the ONE "view as table" route
// to a line/spark chart's exact values, plus the debounced live-region
// announcement that gives the keyboard readout a voice.
//
// Covers:
//   1. components/chart-table.js — chartTable() over the real
//      `{ series, xLabels }` shape lineChart()/sparkline() accept: one row per
//      label, one column per series, every value escaped, honest "Not captured"
//      for a hole, honest '' when there is nothing to tabulate.
//   2. components/chart-tooltip.js — announcementText() (the sentence) and
//      createAnnouncer() (the debounce contract: nothing commits synchronously,
//      a rapid burst commits ONCE with the LAST value).
//   3. A REAL consumer: screens/music/release/view.js renders the disclosure
//      from its own release-detail VM shape.
//
// No jsdom in this repo, so every assertion is against pure string/pure
// function exports — the same posture tests/chart-tooltip.test.js already takes.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const BASE = path.resolve(__dirname, '..', 'renderer', 'social');
const fileUrl = (rel) => 'file://' + path.join(BASE, rel);

async function loadTable() {
  return import(fileUrl('components/chart-table.js'));
}
async function loadTooltip() {
  return import(fileUrl('components/chart-tooltip.js'));
}

// ── 1 · chartTable ───────────────────────────────────────────────────────────

test('chartTable: representative series + xLabels → a <details> disclosure wrapping a real <table>', async () => {
  const { chartTable } = await loadTable();
  const html = chartTable({
    series: [
      { name: 'Spotify', points: [10, 20, 30] },
      { name: 'Apple Music', points: [1, 2, 3] },
    ],
    xLabels: ['Jan 1', 'Jan 2', 'Jan 3'],
  });
  assert.match(html, /^<details class="chart-table">/, 'native disclosure, closed by default');
  assert.match(html, /<summary class="chart-table-sum">View as table<\/summary>/);
  assert.match(html, /<table class="chart-table-t">/);
  // No data-action anywhere — native <details> owns its own state (no handler,
  // no state key, survives every innerHTML re-render).
  assert.ok(!html.includes('data-action'), 'no delegated action needed');
});

test('chartTable: ONE row per label, ONE column per series', async () => {
  const { chartTable } = await loadTable();
  const html = chartTable({
    series: [
      { name: 'Spotify', points: [10, 20, 30] },
      { name: 'Apple Music', points: [1, 2, 3] },
    ],
    xLabels: ['Jan 1', 'Jan 2', 'Jan 3'],
  });
  const bodyRows = html.split('<tbody>')[1].split('</tbody>')[0].match(/<tr>/g) || [];
  assert.equal(bodyRows.length, 3, 'three labels → three body rows');
  assert.match(html, /<th scope="col">Date<\/th><th scope="col">Spotify<\/th><th scope="col">Apple Music<\/th>/);
  assert.match(html, /<th scope="row">Jan 1<\/th><td>10<\/td><td>1<\/td>/);
  assert.match(html, /<th scope="row">Jan 3<\/th><td>30<\/td><td>3<\/td>/);
});

test('chartTable: every value is escaped — a hostile series name / label / formatter output cannot inject markup', async () => {
  const { chartTable } = await loadTable();
  const html = chartTable({
    series: [{ name: '<img src=x onerror=alert(1)>', points: [1] }],
    xLabels: ['"><script>alert(2)</script>'],
    caption: '<b>cap</b>',
    rowHead: '<u>head</u>',
    summary: '<i>sum</i>',
    id: '"><svg onload=alert(3)>',
    valueFmt: () => '<script>alert(4)</script>',
  });
  assert.ok(!html.includes('<img'), 'series name escaped');
  assert.ok(!html.includes('<script'), 'label AND valueFmt output escaped');
  assert.ok(!html.includes('<svg onload'), 'id escaped');
  assert.ok(!html.includes('<b>cap'), 'caption escaped');
  assert.ok(!html.includes('<u>head'), 'rowHead escaped');
  assert.ok(!html.includes('<i>sum'), 'summary escaped');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

// Row label -> its <td> values, read from the rendered table. Asserting on this
// grid says WHICH cell is absent, where a match-count only said how many.
function tableGrid(html) {
  const grid = {};
  for (const row of html.matchAll(/<tr><th scope="row">([^<]*)<\/th>([\s\S]*?)<\/tr>/g)) {
    grid[row[1]] = [...row[2].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((c) => c[1]);
  }
  return grid;
}

test('chartTable: a hole prints the coverage vocabulary, never a fabricated zero', async () => {
  const { chartTable } = await loadTable();
  const html = chartTable({
    series: [{ name: 'Streams', points: [5, null, undefined, NaN, 8] }],
    xLabels: ['a', 'b', 'c', 'd', 'e'],
  });
  // 2026-09-24 optimize-16 U27: was a count of "Not captured" (3); now names
  // the exact rows, so a hole that drifts to the wrong date also fails.
  assert.deepEqual(tableGrid(html), {
    a: ['5'], b: ['Not captured'], c: ['Not captured'], d: ['Not captured'], e: ['8'],
  }, 'null / undefined / NaN each read as absent, on their own row; real values are untouched');
  assert.ok(!/<td>0<\/td>/.test(html), 'a missing capture is never rendered as 0');
});

test('chartTable: row label mirrors lineChart\'s own data-cl rule — pointLabels wins, xLabels only when parallel, else the sample ordinal', async () => {
  const { chartTable, chartTableRowLabel } = await loadTable();
  // pointLabels wins outright.
  assert.equal(chartTableRowLabel(1, 3, ['x', 'y', 'z'], ['P0', 'P1', 'P2']), 'P1');
  // xLabels used only when it is parallel to the points (length === n) —
  // exactly chart-lines.js:1123-1124's condition.
  assert.equal(chartTableRowLabel(1, 3, ['x', 'y', 'z'], []), 'y');
  assert.equal(chartTableRowLabel(1, 3, ['Q1', 'Q2'], []), '#2', 'a THINNED axis list is not a row key');
  // And end to end: a strided axis list must not be mistaken for row labels.
  const html = chartTable({ series: [{ name: 'S', points: [1, 2, 3, 4] }], xLabels: ['Day 0', 'Day 2'] });
  assert.match(html, /<th scope="row">#1<\/th>/);
  assert.ok(!html.includes('>Day 2<'), 'strided axis labels never leak into the rows');
});

test('chartTable: honest omission — nothing to tabulate returns the empty string, not an empty disclosure', async () => {
  const { chartTable } = await loadTable();
  assert.equal(chartTable(), '');
  assert.equal(chartTable({ series: [] }), '');
  assert.equal(chartTable({ series: [{ name: 'S', points: [] }] }), '');
});

test('chartTable: accepts sparkline\'s shape too — a bare number array + `labels`', async () => {
  const { chartTable } = await loadTable();
  const html = chartTable({ series: [4, 5, 6], labels: ['w1', 'w2', 'w3'], name: 'Plays' });
  assert.match(html, /<th scope="col">Plays<\/th>/);
  assert.match(html, /<th scope="row">w2<\/th><td>5<\/td>/);
});

test('chartTable: `open` renders the disclosure expanded; caption omitted entirely when not asked for', async () => {
  const { chartTable } = await loadTable();
  const open = chartTable({ series: [{ name: 'S', points: [1, 2] }], open: true });
  assert.match(open, /^<details class="chart-table" open>/);
  assert.ok(!open.includes('<caption>'), 'no caption element when no caption text');
  const cap = chartTable({ series: [{ name: 'S', points: [1, 2] }], caption: 'Weekly streams' });
  assert.match(cap, /<caption>Weekly streams<\/caption>/);
});

// ── 2 · the debounced announcement ───────────────────────────────────────────

test('announcementText: date, then series, then value — the sentence a keyboard step announces', async () => {
  const { announcementText } = await loadTooltip();
  const hit = (a) => ({ getAttribute: (k) => (a[k] === undefined ? null : a[k]) });
  assert.equal(
    announcementText(hit({ 'data-cl': 'Mar 3, 2026', 'data-cs': 'Spotify', 'data-cv': '12,404' })),
    'Mar 3, 2026, Spotify: 12,404',
    'both the point that CHANGED (the date) and the value are in the announcement',
  );
  // Degrades rather than printing an empty lead-in.
  assert.equal(announcementText(hit({ 'data-cs': 'Spotify', 'data-cv': '12,404' })), 'Spotify: 12,404');
  assert.equal(announcementText(hit({ 'data-cv': '9' })), '9');
  assert.equal(announcementText(null), '');
});

test('createAnnouncer: NOTHING commits synchronously — a single step is deferred by the debounce', async () => {
  const { createAnnouncer } = await loadTooltip();
  const seen = [];
  const a = createAnnouncer((t) => seen.push(t), 10);
  a.queue('Mar 1: 100');
  assert.deepEqual(seen, [], 'no synchronous commit on the keydown itself');
  assert.equal(a.pending(), true);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(seen, ['Mar 1: 100'], 'commits once the arrows go quiet');
  assert.equal(a.pending(), false);
});

test('createAnnouncer: THE ANTI-SPAM CONTRACT — a rapid burst of steps commits ONCE, with the LAST reading', async () => {
  const { createAnnouncer } = await loadTooltip();
  const seen = [];
  const a = createAnnouncer((t) => seen.push(t), 10);
  for (const t of ['Mar 1: 100', 'Mar 2: 110', 'Mar 3: 120', 'Mar 4: 130', 'Mar 5: 140']) a.queue(t);
  assert.deepEqual(seen, [], 'held ArrowRight announces nothing mid-flight');
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(seen, ['Mar 5: 140'], 'exactly one announcement: the point the user landed on');
});

test('createAnnouncer: cancel() drops a pending announcement (Escape / focus loss must not speak a dead chart)', async () => {
  const { createAnnouncer } = await loadTooltip();
  const seen = [];
  const a = createAnnouncer((t) => seen.push(t), 10);
  a.queue('Mar 1: 100');
  a.cancel();
  assert.equal(a.pending(), false);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(seen, [], 'nothing announced after cancel');
});

test('chart-tooltip.js source: the live region is a SEPARATE, always-attached sr-only polite region, created at boot', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(BASE, 'components', 'chart-tooltip.js'), 'utf8');
  assert.match(src, /id\s*=\s*'sa-chart-live'/, 'its own element, not the display:none tooltip');
  assert.match(src, /setAttribute\('aria-live',\s*'polite'\)/);
  assert.match(src, /setAttribute\('aria-atomic',\s*'true'\)/);
  assert.match(src, /className\s*=\s*'sr-only'/, 'reuses the global sr-only utility');
  // Created in initChartTooltip(), not lazily at first announcement — a live
  // region inserted already containing its text is frequently never announced.
  const init = src.slice(src.indexOf('export function initChartTooltip'));
  assert.match(init, /ensureLive\(\)/, 'live region exists before the first mutation');
  // The keyboard path is the ONLY announcer (the pointer path would be spam).
  const kb = src.slice(src.indexOf('function _showHitFromKeyboard'), src.indexOf('function onKeydown'));
  assert.match(kb, /_announcer\.queue\(announcementText\(hit\)\)/);
  assert.ok(!/function onMove[\s\S]*?_announcer\.queue/.test(src.slice(src.indexOf('function onMove'), src.indexOf('function onOut'))),
    'the pointer path never announces');
});

test('CHART_ANNOUNCE_DELAY_MS sits in the deliberate window: above OS key-repeat, below the 300ms causality threshold', async () => {
  const { CHART_ANNOUNCE_DELAY_MS } = await loadTooltip();
  assert.equal(typeof CHART_ANNOUNCE_DELAY_MS, 'number');
  assert.ok(CHART_ANNOUNCE_DELAY_MS >= 150, 'a held arrow key must collapse into ONE announcement');
  assert.ok(CHART_ANNOUNCE_DELAY_MS <= 300, 'past ~300ms the announcement stops feeling caused by the keypress');
});

// ── 3 · a REAL consumer ──────────────────────────────────────────────────────

test('CONSUMER: music/release/view.js renders the shared disclosure from its own release-detail VM', async () => {
  const render = (await import(fileUrl('screens/music/release/view.js'))).renderReleaseDetailView;
  const vm = {
    id: 'r1',
    title: 'Release One',
    releaseType: 'single',
    releaseDate: '2026-01-01',
    artworkUrl: null,
    meta: 'Single · 2026',
    summary: [],
    chart: {
      hasData: true,
      xLabels: ['Jan 1', 'Jan 3'],
      dates: ['Jan 1', 'Jan 2', 'Jan 3'],
      yMax: 400,
      yTicks: [0, 200, 400],
      series: [
        { platformKey: 'spotify', name: 'Spotify', points: [100, 200, 300], idxPoints: [100, 200, 300] },
        { platformKey: 'apple', name: 'Apple Music', points: [10, 20, 30], idxPoints: [100, 200, 300] },
      ],
    },
    table: [], total: null, columns: {}, history: [], demographics: null, geo: null, signals: [],
  };
  const html = render(vm, {});
  assert.match(html, /<details class="chart-table">/, 'the release trend chart carries the exact-values route');
  assert.match(html, /<summary class="chart-table-sum">View as table<\/summary>/);
  // Its real per-capture dates become the rows (chart.dates, not the thinned axis).
  assert.match(html, /<th scope="row">Jan 2<\/th>/);
  // Its real series names become the columns, with the real captured values.
  assert.match(html, /<th scope="col">Spotify<\/th>/);
  assert.match(html, /<th scope="col">Apple Music<\/th>/);
  assert.match(html, /<th scope="row">Jan 3<\/th><td>300<\/td><td>30<\/td>/);
});

test('CONSUMER: a chart with no data renders NO disclosure (the empty state is not given a table of nothing)', async () => {
  const render = (await import(fileUrl('screens/music/release/view.js'))).renderReleaseDetailView;
  const html = render({
    id: 'r1', title: 'Release One', releaseType: 'single', releaseDate: null, artworkUrl: null,
    meta: 'Single', summary: [], chart: { xLabels: [], dates: [], series: [], hasData: false },
    table: [], total: null, columns: {}, history: [], demographics: null, geo: null, signals: [],
  }, {});
  assert.ok(!html.includes('chart-table-sum'), 'no exact-values route promised where there are no values');
});
