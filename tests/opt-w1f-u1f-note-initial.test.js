'use strict';

// opt-w1f-u1f-note-initial.test.js — optimize-16 w1f (2026-09-25).
// DESIGN-1.6 §4.9 / §5.11: a dated Journal note draws a marker with its
// INITIAL on the chart and its first line on hover. Before w1f the Journal feed
// carried `initial` (screens/journal/adapter.js → chart-marker-sources.js), but
// chart-events.js normalizeEvents dropped it, so no chart ever drew it.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const imp = (p) => import('file://' + path.join(ROOT, p));

test('normalizeEvents keeps a one-letter initial and drops anything else', async () => {
  const { normalizeEvents } = await imp('components/chart-events.js');
  const out = normalizeEvents([
    { date: '2026-09-10', kind: 'note', label: 'Called the label', initial: 'C' },
    { date: '2026-09-11', kind: 'note', label: 'two letters', initial: 'Ab' },
    { date: '2026-09-12', kind: 'note', label: 'markup', initial: '<' },
    { date: '2026-09-13', kind: 'note', label: 'no initial' },
  ]);
  assert.deepEqual(out.map((e) => e.initial), ['C', null, null, null]);
});

test('a lone note draws its initial inside the glyph; the first line stays in the hover card', async () => {
  const { eventMarkersSvg, EVT_INITIAL } = await imp('components/chart-events.js');
  const xOf = (iso) => ({ '2026-09-10': 100, '2026-09-20': 300 }[iso] ?? null);
  const { svg } = eventMarkersSvg({
    events: [{ date: '2026-09-10', kind: 'note', label: 'Émile <b>said</b> yes', initial: 'É' }],
    xOf, baselineY: 200,
  });
  // Fix round (2026-09-25): the letter is drawn at the marker text size
  // (--fs-kicker 9.5, the ladder floor), never below it.
  assert.match(svg, /<text class="chart-evt-initial"[^>]*font-size="9\.5"[^>]*aria-hidden="true">É<\/text>/);
  assert.ok(EVT_INITIAL.font >= 9.5, 'never below the type ladder floor (--fs-kicker)');
  // Triangle and letter in ONE group, so hover scales them together.
  assert.match(svg, /<g class="chart-evt-mono"><path class="chart-evt-glyph chart-evt-glyph--initial"[^>]*\/><text class="chart-evt-initial"[^>]*>É<\/text><\/g>/);
  assert.match(svg, /data-evt-items="Note\tÉmile &lt;b&gt;said&lt;\/b&gt; yes"/, 'first line in the card, escaped');
  assert.ok(!svg.includes('<b>'), 'label never reaches markup unescaped');
});

test('the initial is escaped, and clusters or other kinds draw no initial', async () => {
  const { eventMarkersSvg } = await imp('components/chart-events.js');
  const xOf = () => 100;
  const two = eventMarkersSvg({
    events: [
      { date: '2026-09-10', kind: 'note', label: 'a', initial: 'A' },
      { date: '2026-09-10', kind: 'note', label: 'b', initial: 'B' },
    ], xOf, baselineY: 200,
  }).svg;
  assert.ok(!two.includes('chart-evt-initial'), 'two notes on one spot are a counted cluster');
  assert.match(two, /chart-evt-count[^>]*>2</);
  const pitch = eventMarkersSvg({ events: [{ date: '2026-09-10', kind: 'pitch', label: 'x', initial: 'P' }], xOf, baselineY: 200 }).svg;
  assert.ok(!pitch.includes('chart-evt-initial'), 'only notes carry a monogram');
  const amp = eventMarkersSvg({ events: [{ date: '2026-09-10', kind: 'note', label: 'x', initial: '&' }], xOf, baselineY: 200 }).svg;
  assert.ok(!amp.includes('chart-evt-initial'), 'a non letter/digit is dropped, never drawn');
});

test('end to end: Journal feed → markersFor → kernel renderChart draws the initial', async () => {
  const { markersFor } = await imp('components/chart-marker-sources.js');
  const k = await imp('components/chart-kernel.js');
  const { markers } = markersFor({ accountId: 'a' }, {
    notes: [{ date: '2026-09-08', body: 'Radio interview aired', initial: 'R' }],
    releases: [], pitches: [], playlists: [], milestones: [], trackingStart: null,
  }, { from: '2026-09-01', to: '2026-09-21' });
  assert.equal(markers[0].initial, 'R');
  const html = k.renderChart({
    id: 's', label: 'Elias Thorne', noun: 'followers', platform: 'tiktok', metricKind: 'level',
    points: [
      { t: '2026-09-01', v: 87423, source: 'exact' },
      { t: '2026-09-08', v: 87368, source: 'exact' },
      { t: '2026-09-14', v: 87339, source: 'exact' },
      { t: '2026-09-21', v: 87479, source: 'exact' },
    ],
  }, { markers, now: '2026-09-25T15:00:00Z' });
  assert.match(html, /class="chart-evt-initial"[^>]*>R<\/text>/);
  assert.match(html, /data-evt-items="Note\tRadio interview aired"/);
});

test('the letter fits inside the triangle: an "M" at 9.5 sits within the sides at its cap height', async () => {
  const { EVT_INITIAL: g } = await imp('components/chart-events.js');
  const cap = 0.72 * g.font;             // Hanken Grotesk cap height, generous
  const mWidth = 0.9 * g.font;           // a bold "M", generous
  const h = g.up + g.down;
  const fromApex = h - g.inset - cap;    // the cap line's distance below the apex
  const widthThere = (2 * g.halfW) * (fromApex / h);
  assert.ok(widthThere >= mWidth, `triangle ${widthThere.toFixed(1)} wide at the cap line, M ${mWidth.toFixed(1)}`);
});

test('a tall note mark takes two rows, so no neighbour ever touches it', async () => {
  const { layoutEvents, eventMarkersSvg, EVT_ROW_H, EVT_INITIAL } = await imp('components/chart-events.js');
  const xs = { '2026-09-10': 100, '2026-09-11': 105, '2026-09-12': 108 };
  const xOf = (iso) => xs[iso] ?? null;
  const ev = [
    { date: '2026-09-10', kind: 'note', label: 'Radio', initial: 'R' },
    { date: '2026-09-11', kind: 'post', label: 'post' },
    { date: '2026-09-12', kind: 'pitch', label: 'pitch' },
  ];
  const { placed } = layoutEvents(ev, xOf);
  assert.deepEqual(placed[0], { x: 100, row: 0, tall: true, items: [placed[0].items[0]] });
  assert.equal(placed[1].row, 2, 'the next mark within the gap skips both rows of the tall mark');
  assert.equal(placed[1].tall, false);
  assert.equal(placed.length, 2, 'the third folds into its nearest neighbour as a counted cluster');
  assert.equal(placed[1].items.length, 2);
  // Geometry: the tall mark stays inside its two rows (base above the axis,
  // apex below the third row's glyphs).
  const B = 200;
  const { svg } = eventMarkersSvg({ events: ev.slice(0, 1), xOf, baselineY: B });
  const m = svg.match(/d="M([\d.]+) ([\d.]+) L[\d.]+ ([\d.]+)/);
  const apex = Number(m[2]);
  const base = Number(m[3]);
  assert.ok(base <= B - 2, 'the base sits above the axis line');
  const row2Bottom = B - 7 - 2 * EVT_ROW_H + 4.5;
  assert.ok(apex >= row2Bottom, `apex ${apex} stays below row 2's glyphs (${row2Bottom})`);
  assert.equal(base - apex, EVT_INITIAL.up + EVT_INITIAL.down);
});

test('no two free rows: the note draws as a plain triangle, never overlapping', async () => {
  const { eventMarkersSvg } = await imp('components/chart-events.js');
  const xs = { '2026-09-10': 100, '2026-09-11': 105 };
  const { svg } = eventMarkersSvg({
    events: [
      { date: '2026-09-10', kind: 'post', label: 'post' },
      { date: '2026-09-11', kind: 'note', label: 'late note', initial: 'L' },
    ],
    xOf: (iso) => xs[iso] ?? null, baselineY: 200,
  });
  // Rows 1 and 2 are free, so the note still goes tall there.
  assert.match(svg, /chart-evt-initial[^>]*>L</);
  const crowd = eventMarkersSvg({
    events: [
      { date: '2026-09-10', kind: 'post', label: 'a' },
      { date: '2026-09-11', kind: 'pitch', label: 'b' },
      { date: '2026-09-12', kind: 'note', label: 'c', initial: 'C' },
    ],
    xOf: (iso) => ({ '2026-09-10': 100, '2026-09-11': 104, '2026-09-12': 108 }[iso] ?? null), baselineY: 200,
  }).svg;
  assert.ok(!crowd.includes('chart-evt-initial'), 'only one row left: a plain note triangle');
  assert.match(crowd, /data-evt-items="Note\tc"/, 'the note is still there, with its line in the card');
});

test('the letter uses the existing marker text tokens, and scales with its triangle', () => {
  const css = require('fs').readFileSync(path.join(ROOT, 'styles', '12-chart-kernel.css'), 'utf8');
  assert.ok(!/--ck-mark-initial/.test(css), 'no private size token (fix round: the ladder, not a new token)');
  assert.match(css, /\.chart-evt-initial \{[^}]*font-size: var\(--fs-kicker\)/);
  assert.match(css, /\.chart-evt:hover \.chart-evt-mono,\s*\.chart-evt:focus-visible \.chart-evt-mono \{\s*transform: scale\(var\(--scale-trace-emphasis, 1\.08\)\)/);
  assert.match(css, /\.chart-evt:hover \.chart-evt-mono > \.chart-evt-glyph,[^{]*\{\s*transform: none;/, 'the triangle is not scaled twice');
  assert.match(css, /prefers-reduced-motion: reduce\)\s*\{\s*\.chart-evt-mono \{ transition: none; \}/);
});
