'use strict';

// charts-cadence-rail.test.js — THE TRACE kit (components/chart-trace.js).
//
// Covers the four primitives the ratified chart doctrine names as mandatory but
// which did not exist anywhere in the kit before this file:
//   • Capture Cadence Rail  (DIGEST §2.12 "mandatory on full time-series views")
//   • Honest Gap hatch      (DIGEST §2.12 "the most protected asset")
//   • ONE SPINE today marker + spine grouping contract
//   • the 4-part, INSEPARABLE Movement statement + the Evidence line
//
// Plus the additive guarantee: every pre-existing lineChart() call site renders
// byte-identically when it passes no cadence/gap/today metadata.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadTrace() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-trace.js'));
}
async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

// ── Capture Cadence Rail ─────────────────────────────────────────────────────

test('captureCadenceRail — absent/non-array captures → "" (nothing known, nothing claimed)', async () => {
  const { captureCadenceRail } = await loadTrace();
  assert.strictEqual(captureCadenceRail(), '');
  assert.strictEqual(captureCadenceRail({}), '');
  assert.strictEqual(captureCadenceRail({ captures: null }), '');
  assert.strictEqual(captureCadenceRail({ captures: 'nope' }), '');
});

test('captureCadenceRail — EMPTY array is a known fact, not an unknown: honest empty rail', async () => {
  const { captureCadenceRail } = await loadTrace();
  const out = captureCadenceRail({ captures: [] });
  assert.ok(out.includes('class="cadence-rail"'));
  assert.ok(out.includes('No captures in this window'));
  // No ticks may be invented for an empty window.
  assert.ok(!out.includes('cad-tick'));
});

test('captureCadenceRail — NEVER synthesizes ticks: one tick per supplied capture, no more', async () => {
  const { captureCadenceRail } = await loadTrace();
  const captures = [0.0, 0.25, 0.5, 0.75, 1.0].map((frac) => ({ frac }));
  const out = captureCadenceRail({ captures });
  const ticks = out.match(/class="cad-tick[^"]*"/g) || [];
  assert.strictEqual(ticks.length, 5, 'exactly one tick per real capture');
});

test('captureCadenceRail — capture states render as distinct SHAPES, not colors alone', async () => {
  const { captureCadenceRail } = await loadTrace();
  const out = captureCadenceRail({
    captures: [
      { frac: 0.1, state: 'observed' },
      { frac: 0.3, state: 'delayed' },
      { frac: 0.5, state: 'pending' },
      { frac: 0.7, state: 'missed' },
    ],
  });
  assert.ok(out.includes('cad-tick--observed'));
  assert.ok(out.includes('cad-tick--delayed'));
  assert.ok(out.includes('cad-tick--pending'));
  assert.ok(out.includes('cad-tick--missed'));
  // pending is an OPEN mark (a circle), not a filled tick
  assert.ok(/<circle class="cad-tick cad-tick--pending"[^>]*fill="none"/.test(out));
});

test('captureCadenceRail — expected-vs-actual read is stated', async () => {
  const { captureCadenceRail } = await loadTrace();
  const out = captureCadenceRail({
    captures: [{ frac: 0.2 }, { frac: 0.6 }, { frac: 0.9 }],
    expected: 14,
  });
  assert.ok(out.includes('3 of 14 expected captures'), out);
});

test('captureCadenceRail — no `expected` → a bare count, never a fabricated denominator', async () => {
  const { captureCadenceRail } = await loadTrace();
  const out = captureCadenceRail({ captures: [{ frac: 0.2 }, { frac: 0.6 }] });
  assert.ok(out.includes('2 captures'));
  assert.ok(!out.includes('expected'));
});

test('captureCadenceRail — ONE SPINE geometry: shares the host chart padL/padR and stamps them', async () => {
  const { captureCadenceRail } = await loadTrace();
  const out = captureCadenceRail({ captures: [{ frac: 0.5 }], width: 760, padL: 54, padR: 24 });
  assert.ok(out.includes('data-pad-l="54"'));
  assert.ok(out.includes('data-pad-r="24"'));
  assert.ok(out.includes('viewBox="0 0 760 26"'));
  // frac 0.5 on plotW = 760-54-24 = 682 → x = 54 + 341 = 395.0
  assert.ok(out.includes('x1="395.0"'), out);
  // preserveAspectRatio="none" is what makes the rail's x-scale linear and
  // therefore identical to the host chart's x-scale at the same width.
  assert.ok(out.includes('preserveAspectRatio="none"'));
});

test('captureCadenceRail — today marker rides the rail UNLABELED (one label per spine)', async () => {
  const { captureCadenceRail } = await loadTrace();
  const out = captureCadenceRail({ captures: [{ frac: 0.1 }], today: { frac: 0.9 } });
  assert.ok(out.includes('class="chart-today"'));
  assert.ok(!out.includes('chart-today-label'), 'the rail must not repeat the Today label');
});

test('captureCadenceRail — cadence label + gap count are stated; every string is escaped', async () => {
  const { captureCadenceRail } = await loadTrace();
  const out = captureCadenceRail({
    captures: [{ frac: 0.2, label: '<img src=x onerror=alert(1)>' }],
    expected: 4,
    cadenceLabel: 'polled every 2h',
    gaps: [{ startFrac: 0.3, endFrac: 0.6, reason: 'token expired' }],
    label: '<b>Captures</b>',
  });
  assert.ok(out.includes('polled every 2h'));
  assert.ok(out.includes('1 gap'));
  assert.ok(!out.includes('<img src=x'), 'capture label must be escaped');
  assert.ok(!out.includes('<b>Captures</b>'), 'row label must be escaped');
  assert.ok(out.includes('&lt;b&gt;Captures&lt;/b&gt;'));
});

// ── Honest Gap ───────────────────────────────────────────────────────────────

test('honestGapBands — no gaps → "" (byte-identical no-op for every caller)', async () => {
  const { honestGapBands } = await loadTrace();
  assert.strictEqual(honestGapBands(), '');
  assert.strictEqual(honestGapBands({ gaps: [] }), '');
  assert.strictEqual(honestGapBands({ gaps: null }), '');
});

test('honestGapBands — hatch pattern + band + escaped reason', async () => {
  const { honestGapBands } = await loadTrace();
  const out = honestGapBands({
    gaps: [{ startFrac: 0.2, endFrac: 0.8, reason: 'scraper offline' }],
    padL: 54, plotW: 682, padT: 28, plotH: 254,
  });
  assert.ok(out.includes('<pattern id="honest-gap-hatch-'));
  assert.ok(out.includes('patternTransform="rotate(45)"'));
  assert.ok(out.includes('var(--gap-hatch-bg)'));
  assert.ok(out.includes('var(--gap-hatch-color)'));
  assert.ok(out.includes('class="honest-gap-band"'));
  assert.ok(out.includes('data-gap-reason="scraper offline"'));
  assert.ok(out.includes('<title>scraper offline</title>'));
});

test('honestGapBands — the reason is ALWAYS in the DOM even when the band is too narrow for text', async () => {
  const { honestGapBands } = await loadTrace();
  const narrow = honestGapBands({
    gaps: [{ startFrac: 0.50, endFrac: 0.52, reason: 'connection expired mid-window' }],
    padL: 0, plotW: 400, padT: 0, plotH: 100,
  });
  assert.ok(narrow.includes('<title>connection expired mid-window</title>'), 'title always present');
  assert.ok(!narrow.includes('class="honest-gap-reason"'), 'visible text suppressed when it would not fit');

  const wide = honestGapBands({
    gaps: [{ startFrac: 0.1, endFrac: 0.9, reason: 'no capture' }],
    padL: 0, plotW: 800, padT: 0, plotH: 100,
  });
  assert.ok(wide.includes('class="honest-gap-reason"'), 'visible text renders when it fits');
});

test('honestGapBands — a zero-width span is not a gap and is dropped', async () => {
  const { honestGapBands } = await loadTrace();
  const out = honestGapBands({
    gaps: [{ startFrac: 0.5, endFrac: 0.5, reason: 'x' }, { startFrac: 'oops', endFrac: 1 }],
    padL: 0, plotW: 400, padT: 0, plotH: 100,
  });
  assert.strictEqual(out, '');
});

test('honestGapBands — reason is escaped (never raw markup from a scraped source)', async () => {
  const { honestGapBands } = await loadTrace();
  const out = honestGapBands({
    gaps: [{ startFrac: 0, endFrac: 1, reason: '<script>alert(1)</script>' }],
    padL: 0, plotW: 800, padT: 0, plotH: 100,
  });
  assert.ok(!out.includes('<script>'));
  assert.ok(out.includes('&lt;script&gt;'));
});

test('deriveGapSpans — a run of nulls becomes ONE span anchored on the surrounding real points', async () => {
  const { deriveGapSpans } = await loadTrace();
  // 5 points, indices 1..2 missing → span from index 0 to index 3.
  const spans = deriveGapSpans({ points: [10, null, null, 40, 50] });
  assert.strictEqual(spans.length, 1);
  assert.strictEqual(spans[0].startFrac, 0);
  assert.strictEqual(spans[0].endFrac, 0.75);
  assert.strictEqual(spans[0].days, 2);
  assert.strictEqual(spans[0].reason, 'no capture');
});

test('deriveGapSpans — a carried-forward run (measured:false) is a gap, not a trend', async () => {
  const { deriveGapSpans } = await loadTrace();
  const spans = deriveGapSpans({
    points: [10, 10, 10, 40],
    measured: [true, false, false, true],
  });
  assert.strictEqual(spans.length, 1);
  assert.strictEqual(spans[0].startFrac, 0);
  assert.strictEqual(spans[0].endFrac, 1);
});

test('deriveGapSpans — honors xFracs (true calendar positions) and per-index reasons', async () => {
  const { deriveGapSpans } = await loadTrace();
  const spans = deriveGapSpans({
    points: [1, null, 3],
    xFracs: [0, 0.9, 1],
    reasons: [null, 'token expired', null],
  });
  assert.strictEqual(spans.length, 1);
  assert.strictEqual(spans[0].startFrac, 0);
  assert.strictEqual(spans[0].endFrac, 1);
  assert.strictEqual(spans[0].reason, 'token expired');
});

test('deriveGapSpans — a fully-observed series has no gaps', async () => {
  const { deriveGapSpans } = await loadTrace();
  assert.deepStrictEqual(deriveGapSpans({ points: [1, 2, 3, 4] }), []);
  assert.deepStrictEqual(deriveGapSpans({ points: [1] }), []);
  assert.deepStrictEqual(deriveGapSpans({}), []);
});

// ── ONE SPINE: today marker + spine grouping ─────────────────────────────────

test('todayFrac — inside the window returns the fraction, OUTSIDE returns null (marker omitted)', async () => {
  const { todayFrac } = await loadTrace();
  const start = Date.UTC(2026, 0, 1);
  const end = Date.UTC(2026, 0, 11);
  const mid = Date.UTC(2026, 0, 6);
  assert.strictEqual(todayFrac(start, end, mid), 0.5);
  assert.strictEqual(todayFrac(start, end, Date.UTC(2026, 0, 20)), null, 'after the window → no marker');
  assert.strictEqual(todayFrac(start, end, Date.UTC(2025, 11, 1)), null, 'before the window → no marker');
  assert.strictEqual(todayFrac(end, start, mid), null, 'inverted window → no marker');
  assert.strictEqual(todayFrac(null, end, mid), null);
});

test('todayMarkerSvg — null/absent frac draws nothing; a real frac draws a labeled line', async () => {
  const { todayMarkerSvg } = await loadTrace();
  assert.strictEqual(todayMarkerSvg(), '');
  assert.strictEqual(todayMarkerSvg({ frac: null }), '');
  const out = todayMarkerSvg({ frac: 0.5, padL: 50, plotW: 400, y1: 20, y2: 220 });
  assert.ok(out.includes('class="chart-today"'));
  assert.ok(out.includes('x1="250.0"'));
  assert.ok(out.includes('class="chart-ax chart-today-label"'));
  assert.ok(out.includes('>Today</text>'));
});

test('todayMarkerSvg — label anchor flips inward near the edges', async () => {
  const { todayMarkerSvg } = await loadTrace();
  const right = todayMarkerSvg({ frac: 1, padL: 0, plotW: 400, y1: 10, y2: 100 });
  assert.ok(right.includes('text-anchor="end"'));
  const left = todayMarkerSvg({ frac: 0, padL: 0, plotW: 400, y1: 10, y2: 100 });
  assert.ok(left.includes('text-anchor="start"'));
});

test('spineAttrs — emits the grouping hook chart-hover.js reads, escaped', async () => {
  const { spineAttrs } = await loadTrace();
  assert.strictEqual(spineAttrs('timeline'), ' data-chart-spine="timeline"');
  assert.ok(!spineAttrs('"><b>').includes('<b>'));
});

// ── Movement statement — 4-part and inseparable ──────────────────────────────

test('movementStatement — the canonical 4-part form', async () => {
  const { movementStatement, formatMovement } = await loadTrace();
  const opts = {
    value: 18412,
    unit: 'followers',
    previous: 18100,
    fromLabel: 'Mar 2',
    toLabel: 'Mar 15',
    elapsedDays: 13,
    capturesActual: 12,
    capturesExpected: 14,
  };
  const html = movementStatement(opts);
  assert.ok(html.includes('18,412 followers'), 'exact value + unit');
  assert.ok(html.includes('+312'), 'signed absolute change');
  assert.ok(html.includes('(+1.72%)'), 'signed percent');
  assert.ok(html.includes('Mar 2 → Mar 15, 13 elapsed days'), 'interval');
  assert.ok(html.includes('12 of 14 expected captures'), 'coverage');
  assert.ok(html.includes('class="trace-movement"'));

  // The rate clause the digest spells out: "+312 over 13 days · +24/day".
  assert.ok(html.includes('+24/day'), 'normalized rate for a multi-day interval');

  // The plain-text sibling must never drift from the HTML.
  assert.strictEqual(
    formatMovement(opts),
    '18,412 followers · +312 (+1.72%) · Mar 2 → Mar 15, 13 elapsed days · +24/day · 12 of 14 expected captures',
  );
});

test('movementStatement — negative movement uses the U+2212 minus and the neg tone', async () => {
  const { movementStatement } = await loadTrace();
  const html = movementStatement({
    value: 900, previous: 1000, fromLabel: 'Jan 1', toLabel: 'Jan 8', elapsedDays: 7, unit: 'plays',
  });
  assert.ok(html.includes('−100'), 'U+2212, matching components/ui.js deltaSpan()');
  assert.ok(html.includes('tm-change num neg'));
  assert.ok(html.includes('(−10.00%)'));
});

test('movementStatement — REFUSES a partial statement: no interval → no movement clause', async () => {
  const { movementStatement, formatMovement } = await loadTrace();
  const html = movementStatement({ value: 18412, previous: 18100, unit: 'followers' });
  assert.ok(html.includes('18,412 followers'), 'the Level is still honest and still shown');
  assert.ok(html.includes('no comparable earlier capture'));
  assert.ok(!html.includes('+312'), 'an absolute change with no interval is not a statement');
  assert.ok(!html.includes('%'), 'and never a bare percent');
  assert.strictEqual(formatMovement({ value: 18412, unit: 'followers' }), '18,412 followers · no comparable earlier capture');
});

test('movementStatement — REFUSES when there is no comparison endpoint at all', async () => {
  const { movementStatement } = await loadTrace();
  const html = movementStatement({
    value: 500, unit: 'saves', fromLabel: 'Mar 2', toLabel: 'Mar 15', elapsedDays: 13,
  });
  assert.ok(html.includes('no comparable earlier capture'));
  assert.ok(!html.includes('tm-interval'));
});

test('movementStatement — a zero baseline omits the percent WITH a reason, never +Infinity%', async () => {
  const { movementStatement } = await loadTrace();
  const html = movementStatement({
    value: 40, previous: 0, fromLabel: 'Mar 2', toLabel: 'Mar 4', elapsedDays: 2,
  });
  assert.ok(html.includes('+40'));
  assert.ok(html.includes('data-pct-omitted="baseline-zero"'));
  assert.ok(html.includes('(—)'));
  assert.ok(!html.includes('Infinity'));
  assert.ok(!html.includes('NaN'));
});

test('movementStatement — a same-day interval gets no /day rate (no fabricated normalization)', async () => {
  const { movementStatement } = await loadTrace();
  const html = movementStatement({
    value: 110, previous: 100, fromLabel: 'Mar 2', toLabel: 'Mar 2', elapsedDays: 1,
  });
  assert.ok(html.includes('+10'));
  assert.ok(!html.includes('/day'));
});

test('movementStatement — no value → "" ; every interpolated string escaped', async () => {
  const { movementStatement } = await loadTrace();
  assert.strictEqual(movementStatement(), '');
  assert.strictEqual(movementStatement({ value: null }), '');
  const html = movementStatement({
    value: 5, unit: '<img src=x>', previous: 4, fromLabel: '<b>a</b>', toLabel: 'b', elapsedDays: 3,
  });
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<b>a</b>'));
});

// ── Evidence line ────────────────────────────────────────────────────────────

test('evidenceLine — nothing to say and nothing to open → ""', async () => {
  const { evidenceLine } = await loadTrace();
  assert.strictEqual(evidenceLine(), '');
  assert.strictEqual(evidenceLine({}), '');
});

test('evidenceLine — facts only, joined; inspect door ONLY when an action is supplied', async () => {
  const { evidenceLine } = await loadTrace();
  const quiet = evidenceLine({ captures: 12, expected: 14, cadenceLabel: 'polled every 2h', lastCaptureLabel: '2h ago', gapCount: 1 });
  assert.ok(quiet.includes('12 of 14 expected captures'));
  assert.ok(quiet.includes('polled every 2h'));
  assert.ok(quiet.includes('last 2h ago'));
  assert.ok(quiet.includes('1 gap'));
  assert.ok(!quiet.includes('<button'), 'nothing is interactive-by-surprise');

  const loud = evidenceLine({ captures: 3, inspectAction: 'lens-open', inspectAttrs: ' data-metric-key="followers"' });
  assert.ok(loud.includes('data-action="lens-open"'));
  assert.ok(loud.includes('data-inspect'));
  assert.ok(loud.includes('data-metric-key="followers"'));
  assert.ok(loud.includes('>Evidence</button>'));
});

test('evidenceLine — sources and note are escaped', async () => {
  const { evidenceLine } = await loadTrace();
  const out = evidenceLine({ sources: ['<b>Spotify</b>'], note: '<script>x</script>' });
  assert.ok(!out.includes('<b>Spotify</b>'));
  assert.ok(!out.includes('<script>'));
});

// ── the hatch <defs> must sit INSIDE a .honest-gap group ────────────────────
//
// REGRESSION (found by reading a rendered PNG of the Music hero trace, not the
// markup). The pattern's fills are `var(--gap-hatch-*)`, and 10-charts.css
// declares that family ON `.honest-gap`. Custom properties inherit DOWN, so a
// <defs> emitted as a SIBLING of the band groups sees no declaration, the
// `fill` is invalid at computed-value time, and it falls back to SVG's initial
// fill: BLACK. The Honest Gap then renders as an opaque slab that obliterates
// the very data it exists to qualify — strictly worse than drawing no hatch.
// Three screens had each pasted a private "TEMPORARY BRIDGE" copy of the
// declarations onto one of their own containers; this pins the kit-level fix so
// a fourth adopter never has to rediscover it.

test('honestGapBands — the pattern <defs> is INSIDE a .honest-gap group (or the hatch paints black)', async () => {
  const { honestGapBands } = await loadTrace();
  const out = honestGapBands({
    gaps: [{ startFrac: 0.2, endFrac: 0.5, reason: '3d no capture' }],
    padL: 10, plotW: 100, padT: 0, plotH: 40,
  });
  const defsAt = out.indexOf('<defs>');
  assert.ok(defsAt > -1, 'the pattern is defined');
  const before = out.slice(0, defsAt);
  assert.ok(/<g class="honest-gap">\s*$/.test(before), 'the <defs> opens inside a .honest-gap group');
  // The two token references that fell back to black.
  assert.ok(out.includes('fill="var(--gap-hatch-bg)"'));
  assert.ok(out.includes('stroke="var(--gap-hatch-color)"'));
});

test('honestGapBands — every element referencing a --gap-hatch-* token has a .honest-gap ancestor', async () => {
  const { honestGapBands } = await loadTrace();
  const out = honestGapBands({
    gaps: [{ startFrac: 0, endFrac: 0.4, reason: 'a' }, { startFrac: 0.6, endFrac: 1, reason: 'b' }],
    padL: 0, plotW: 200, padT: 0, plotH: 40,
  });
  // Walk the flat string as a crude tag stack: at every point a --gap-hatch-*
  // reference appears, a .honest-gap group must be open.
  let open = 0;
  let checked = 0;
  for (const tok of out.split(/(?=<)/)) {
    if (/^<g class="honest-gap"/.test(tok)) open += 1;
    else if (/^<\/g>/.test(tok)) open -= 1;
    if (tok.includes('var(--gap-hatch-')) {
      checked += 1;
      assert.ok(open > 0, `token reference outside .honest-gap: ${tok.slice(0, 60)}`);
    }
  }
  assert.ok(checked >= 2, 'both the wash and the rule were checked');
});

// ── cadenceUnknownNote — the EXPLAINED absence of a rail ─────────────────────
//
// captureCadenceRail() draws nothing for a series with no capture timestamps,
// which is correct but silent — and silence cannot be told apart from a surface
// that simply forgot the rail. These pin the third state: an absence that says
// why it is absent.

test('cadenceUnknownNote — states the reason in the rail\'s own register, with no ticks', async () => {
  const { cadenceUnknownNote } = await loadTrace();
  const out = cadenceUnknownNote({
    label: 'Cadence',
    reason: 'catalog sparks arrive without their capture times',
    note: 'open a release for its full Capture Cadence Rail',
  });
  assert.ok(out.includes('class="cadence-rail-meta cadence-rail-meta--unknown"'));
  assert.ok(out.includes('data-cadence-rail="unknown"'), 'distinguishable from a real rail');
  assert.ok(out.includes('catalog sparks arrive without their capture times'));
  assert.ok(out.includes('open a release for its full Capture Cadence Rail'));
  // The whole point: nothing that could be read as measured evidence.
  assert.ok(!out.includes('cad-tick'), 'never a tick — there is no capture to mark');
  assert.ok(!out.includes('<svg'), 'never a track — there is no axis to draw one on');
  assert.ok(!/\bexpected captures\b/.test(out), 'never an expected-vs-actual claim');
});

test('cadenceUnknownNote — every interpolated string is escaped', async () => {
  const { cadenceUnknownNote } = await loadTrace();
  const out = cadenceUnknownNote({ label: '<b>L</b>', reason: '<script>x</script>', note: '<i>n</i>' });
  assert.ok(!out.includes('<b>L</b>'));
  assert.ok(!out.includes('<script>'));
  assert.ok(!out.includes('<i>n</i>'));
});

// ── sparkline breakOnGaps — the Honest Gap on a CARD-SIZED trace ─────────────
//
// DIGEST §2.12 puts the rail "on-demand on cards" but never sanctions
// interpolating across a gap at any size. 2026-09-25 optimize-16 w0b (u10):
// the honest path is now the DEFAULT and `breakOnGaps` is ignored; the tests
// below still pass it (a harmless extra key) and pin the same behaviour.

test('sparkline — CONTRACT: default path is unchanged when the new options are omitted', async () => {
  const { sparkline } = await loadCharts();
  const pts = [1, 2, 3, 4, 5];
  const bare = sparkline(pts, { w: 140, h: 34, sw: 1.8, name: 'Streams' });
  const explicit = sparkline(pts, { w: 140, h: 34, sw: 1.8, name: 'Streams', gaps: [], breakOnGaps: false });
  assert.strictEqual(bare, explicit, 'passing the defaults explicitly must be byte-identical');
  assert.strictEqual((bare.match(/<path /g) || []).length, 1, 'legacy path is ONE continuous stroke');
});

// 2026-09-25 optimize-16 w0b (u10): the default FLIPPED. This test used to pin
// the legacy "null reads as ZERO" behaviour (Number(null) === 0 diving the
// trace to the floor); breakOnGaps was deleted and the honest path is now the
// only path (AUDIT-PLAN theme I, gap1-01/gap1-13). It now pins the opposite.
test('sparkline — the DEFAULT path never reads a null as ZERO (u10 flip)', async () => {
  const { sparkline } = await loadCharts();
  const withHole = sparkline([1, 2, null, 4, 5], { w: 140, h: 34 });
  const asZero = sparkline([1, 2, 0, 4, 5], { w: 140, h: 34 });
  assert.notStrictEqual(withHole, asZero, 'a missing capture no longer renders as an explicit zero');
  assert.strictEqual((withHole.match(/<path /g) || []).length, 2, 'the pen lifts at the null: two runs');
});

test('sparkline — breakOnGaps: a null is an ABSENCE, never a zero', async () => {
  const { sparkline } = await loadCharts();
  const honest = sparkline([1, 2, null, 4, 5], { w: 140, h: 34, breakOnGaps: true });
  const asZero = sparkline([1, 2, 0, 4, 5], { w: 140, h: 34, breakOnGaps: true });
  assert.notStrictEqual(honest, asZero, 'missing and zero must not render the same');
  // The y-domain is fitted to the OBSERVED values only — a phantom zero would
  // drag the floor down and flatten every real movement above it.
  assert.ok(!honest.includes('data-cv="0"'), 'no hover target reports a fabricated 0');
});

test('sparkline — breakOnGaps: a null LIFTS THE PEN instead of being filtered away', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, null, null, 5, 6], { w: 140, h: 34, breakOnGaps: true });
  const paths = out.match(/<path /g) || [];
  assert.strictEqual(paths.length, 2, 'two observed runs → two strokes, never joined');
  // The x-geometry must still span the FULL series, gaps included — collapsing
  // the axis to the observed points would move every observation off its date.
  assert.ok(out.includes('M4.0'), 'first run starts at the left pad');
  assert.ok(/L136\.0/.test(out), 'last run ends at the right pad (w 140 − pad 4)');
  // The second run must START past the hole, not where a 4-point series would
  // have put it — proof the gap still occupies its own axis width.
  assert.ok(/M109\.6/.test(out), 'the run after the gap starts at position 4 of 6 (4 + 4/5·132)');
});

test('sparkline — breakOnGaps: a LONE observation between two gaps is a dot, not a segment', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, null, 9, null, 5, 6], { w: 140, h: 34, breakOnGaps: true });
  assert.ok(out.includes('class="spark-lone"'), 'the isolated capture renders as a point');
  const paths = out.match(/<path /g) || [];
  assert.strictEqual(paths.length, 2, 'the lone point does NOT become a third stroke');
});

test('sparkline — breakOnGaps: no dot and no hover target is placed over an absence', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, null, 5], { w: 140, h: 34, dots: true, breakOnGaps: true, name: 'S' });
  const dots = out.match(/<circle cx="[^"]*" cy="[^"]*" r="2"/g) || [];
  assert.strictEqual(dots.length, 3, 'one dot per OBSERVATION, none over the null');
  const hits = out.match(/class="chart-hit"/g) || [];
  assert.ok(hits.length <= 3, 'no hover target invents a value for the uncaptured position');
});

test('sparkline — gaps render the shared hatch BEHIND the stroke, with the reason in a title', async () => {
  const { sparkline, deriveGapSpans } = await loadCharts();
  const points = [1, 2, null, null, 5, 6];
  const gaps = deriveGapSpans({ points, reason: '2d no capture' });
  const out = sparkline(points, { w: 140, h: 34, breakOnGaps: true, gaps });
  assert.ok(out.includes('class="honest-gap"'), 'the recipe layer wrapper is present');
  assert.ok(out.includes('honest-gap-band'), 'the band is drawn');
  assert.ok(out.includes('<title>2d no capture</title>'), 'the reason survives for hover + AT');
  // At 34px there is no room for the mono reason as visible text — the <title>
  // is the whole carrier, and a spilled label would overwrite the neighbours.
  assert.ok(!out.includes('honest-gap-reason'), 'no visible reason text on a card-sized trace');
  // Behind, not on top of, the data it qualifies.
  assert.ok(out.indexOf('honest-gap-band') < out.indexOf('<path '), 'hatch precedes the stroke');
});

test('sparkline — the decorative area fill is REFUSED on the honest path', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, null, 5, 6], { w: 140, h: 34, breakOnGaps: true, fill: true });
  // A continuous wash under a broken stroke would paint straight across the
  // very gap the stroke just refused to cross.
  assert.ok(!out.includes('linearGradient'), 'no area gradient when the line has holes');
});

// ── Music adoption: the release dossier's Total-streams hero trace ───────────
//
// FW pixel-gate defect D2: the hero card drew a real multi-year, 1.9M-stream
// series as a bare stroke — no y-axis, no x-axis, no date labels, no Honest Gap
// hatch and no Capture Cadence Rail — beside a live "Synced 4d ago". The claim
// under test is that the SAME kit Timeline adopted is now applied here, and
// that every mark on it comes from the series' own capture timestamps.

async function loadReleaseView() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js'));
}

// Three monthly captures, a five-month hole, three more. The hole is REAL (the
// series reports it), which is the only kind of gap the kit is allowed to draw.
function releaseVmFixture(overrides = {}) {
  const dates = ['2026-01-01', '2026-02-01', '2026-03-01', '2026-08-01', '2026-09-01', '2026-10-01'];
  const points = [1000, 1200, 1350, null, 1900, 1950];
  const measured = [true, true, true, false, true, true];
  return {
    id: 'r1',
    title: 'The Quiet Acres',
    artworkUrl: null,
    summary: [{ label: 'Total streams', value: '1,942,359', delta: '+3,123 this week (+0.2%)', deltaTone: 'pos', spark: [1000, 1200, 1350, 0, 1900, 1950] }],
    sparkChart: { hasData: true, dates, series: [{ platformKey: 'spotify', name: 'Spotify', points, measured }] },
    chart: { hasData: false, series: [], dates: [], xLabels: [] },
    history: [], ranges: [], legend: [], table: [], signals: [], placements: [],
    ...overrides,
  };
}

test('release hero — the Total-streams trace carries axes AND date labels off its own captures', async () => {
  const { renderReleaseDetailView } = await loadReleaseView();
  const html = renderReleaseDetailView(releaseVmFixture(), {});
  assert.ok(html.includes('class="scard-trace"'), 'the hero renders the Trace, not a bare spark');
  assert.ok(!html.includes('class="scard-spark"'), 'the uninstrumented spark is gone from the hero');
  const axis = [...html.matchAll(/<text[^>]*class="chart-ax"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  // y-axis: a real tick column, not a naked line.
  assert.ok(axis.includes('0'), 'y-axis is drawn');
  // x-axis: the labels are DATES, and each names a day the series actually has.
  assert.ok(axis.includes('Jan 1'), 'x-axis labels the first captured day');
  assert.ok(axis.includes('Oct 1'), 'x-axis labels the last captured day');
  // The five-month hole is NOT a capture, so no label may claim it.
  assert.ok(!axis.some((t) => /May|Jun|Jul/.test(t)), 'no label invents a date inside the gap');
});

test('release hero — the Capture Cadence Rail states expected-vs-actual and the observed cadence', async () => {
  const { renderReleaseDetailView } = await loadReleaseView();
  const html = renderReleaseDetailView(releaseVmFixture(), {});
  assert.ok(html.includes('class="cadence-rail"'), 'the rail is present on the hero');
  const meta = (html.match(/<p class="cadence-rail-meta">([\s\S]*?)<\/p>/) || ['', ''])[1].replace(/<[^>]+>/g, '');
  assert.ok(meta.includes('5 of 6 expected captures'), meta);
  assert.ok(/observed|median/.test(meta), 'the cadence is stated as OBSERVED, never assumed');
  assert.ok(meta.includes('1 gap'), meta);
  // One tick per REAL capture — never one per plotted position.
  const ticks = html.match(/class="cad-tick[^"]*"/g) || [];
  assert.strictEqual(ticks.length, 5, 'five captures landed, five ticks');
});

test('release hero — the Honest Gap hatch marks the uncaptured span (and the line breaks over it)', async () => {
  const { renderReleaseDetailView } = await loadReleaseView();
  const html = renderReleaseDetailView(releaseVmFixture(), {});
  assert.ok(html.includes('data-gap-reason="no capture"'), 'the absence is hatched AND named');
  assert.ok(html.includes('honest-gap-band'));
});

test('release hero — the rail is geometry-locked to the plot (ONE SPINE)', async () => {
  const { renderReleaseDetailView } = await loadReleaseView();
  const html = renderReleaseDetailView(releaseVmFixture(), {});
  const plotPads = html.match(/class="linechart"[^>]*data-pad-l="(\d+)"[^>]*data-pad-r="(\d+)"/);
  const railPads = html.match(/class="cadence-rail-track"[^>]*data-pad-l="(\d+)"[^>]*data-pad-r="(\d+)"/);
  assert.ok(plotPads && railPads, 'both members expose their gutters');
  assert.strictEqual(plotPads[1], railPads[1], 'same left gutter → a tick sits under its own day');
  assert.strictEqual(plotPads[2], railPads[2], 'same right gutter');
  assert.ok(html.includes('data-chart-spine="release-total-streams"'), 'the spine wrapper groups them');
});

test('release hero — NO trace is drawn when the VM carries no capture history', async () => {
  const { renderReleaseDetailView } = await loadReleaseView();
  const html = renderReleaseDetailView(releaseVmFixture({ sparkChart: null }), {});
  // The honest fallback is the plain spark, NOT an axis over nothing and NOT a
  // rail asserting "0 captures" about a window nobody successfully queried.
  assert.ok(!html.includes('class="scard-trace"'), 'no instrumented trace without evidence');
  assert.ok(html.includes('class="scard-spark"'), 'falls back to the pre-existing spark');
});

// ── Music adoption: the Catalog cards ────────────────────────────────────────
//
// DIGEST §2.12 is "mandatory on full time-series views; ON-DEMAND on cards", so
// the claim here is deliberately NOT "every tile grew a rail". It is: gaps are
// hatched where the data has them, the cadence is reachable on demand, and the
// one thing this screen's read model cannot support (per-point capture times)
// is stated rather than faked.

async function loadCatalogView() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog', 'view.js'));
}

function catalogVmFixture() {
  return {
    summary: [
      { label: 'Catalog streams', value: '4,084,023', delta: '+6,541', deltaTone: 'pos', spark: [100, 120, null, null, 160, 180] },
      { label: 'Releases', value: '85', subline: 'across 3 platforms', spark: [] },
      { label: 'Top release', value: 'Bones · 1.9M', releaseId: 'r1', spark: [1, 2, 3, 4] },
    ],
    sourceMix: [
      { platformKey: 'spotify', name: 'Spotify', pct: 82 },
      { platformKey: 'apple', name: 'Apple Music', pct: 18 },
    ],
    coverage: [
      { platformKey: 'spotify', label: 'Spotify', syncedLabel: '4d ago', isNever: false },
      { platformKey: 'apple', label: 'Apple', syncedLabel: '4d ago', isNever: false },
      { platformKey: 'amazon', label: 'Amazon', syncedLabel: 'never', isNever: true },
    ],
    releases: [{ id: 'r1', title: 'Bones', total: '1,942,359', totalNum: 1942359, week: '+0.2%', sources: ['spotify'], spark: [10, 20, null, 40] }],
    streamingFreshness: null,
  };
}

// 2026-09-25 optimize-16 w2a1 (u24): the Overview KPI tiles, their cadence
// door and the source-mix bar are retired with the Catalog report (DESIGN-1.6
// §5.4). The same honesty holds in the new form: the heat table's columns are
// REAL capture intervals labelled by their end date and length, short and gap
// intervals are hatched, and nothing is synthesized from an array length
// (tests/opt-w2-u24-heat-table.test.js). What this pin keeps: no rail and no
// cadence door come back on the catalog.
test('catalog — no cadence rail and no cadence door are drawn on the Catalog report', async () => {
  const { renderDiscographyView } = await loadCatalogView();
  const html = renderDiscographyView(catalogVmFixture(), {});
  assert.ok(!html.includes('class="cadence-rail"'), 'no rail is forced onto the report');
  assert.ok(!html.includes('catalog-cadence-inspect'), 'the retired cadence door stays retired');
  assert.ok(!html.includes('cad-tick'), 'no tick is invented');
});

test('catalog — with no coverage read there is NO evidence line (an unasked question is not an answer)', async () => {
  const { renderDiscographyView } = await loadCatalogView();
  const vm = catalogVmFixture();
  vm.coverage = [];
  const html = renderDiscographyView(vm, { catalogCadenceOpen: false });
  assert.ok(!html.includes('class="trace-evidence"'), 'no freshness is implied that nobody checked');
});

// ── Additive guarantee — existing call sites are byte-identical ──────────────

test('lineChart — omitting gaps/today renders BYTE-IDENTICALLY to an explicit empty pair', async () => {
  const { lineChart } = await loadCharts();
  const base = {
    series: [{ points: [1, 2, 3, 4], color: 'var(--accent)', name: 'Followers' }],
    yMax: 4, yTicks: [0, 2, 4], xLabels: ['a', 'b', 'c', 'd'],
  };
  // lineChart's gradient ids carry a module-level counter (pre-existing, so two
  // renders of the SAME options already differ by id) — normalize it away so the
  // comparison is about the markup, which is what "byte-identical" means here.
  const norm = (s) => s.replace(/(area|spark)-grad-\d+/g, '$1-grad-N');
  const without = lineChart({ ...base });
  const withEmpty = lineChart({ ...base, gaps: [], today: null });
  assert.strictEqual(norm(without), norm(withEmpty));
  assert.ok(!without.includes('honest-gap'));
  assert.ok(!without.includes('chart-today'));
});

test('lineChart — gaps render the hatch BEHIND the data, today renders the labeled marker', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [10, null, null, 40], color: 'var(--accent)', name: 'Followers' }],
    yMax: 40, yTicks: [0, 20, 40],
    gaps: [{ startFrac: 0.0, endFrac: 0.75, reason: 'no capture' }],
    today: { frac: 0.9 },
  });
  assert.ok(out.includes('class="honest-gap"'));
  assert.ok(out.includes('class="chart-today"'));
  assert.ok(out.includes('chart-today-label'));
  // The hatch must precede the stroke in document order (painted behind it).
  assert.ok(out.indexOf('honest-gap-band') < out.indexOf('class="ln-path"'), 'hatch is behind the data');
});

test('lineChart — the gap hatch never becomes a connecting line', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [10, null, 40], color: 'var(--accent)' }],
    yMax: 40, yTicks: [0, 40],
    gaps: [{ startFrac: 0, endFrac: 1, reason: 'no capture' }],
  });
  // §7's null-lifts-the-pen behaviour is preserved: two M subpaths, not one
  // continuous stroke across the missing observation.
  const m = out.match(/class="ln-path" d="([^"]*)"/);
  assert.ok(m, 'stroke path present');
  assert.strictEqual((m[1].match(/M/g) || []).length, 2, 'pen lifted across the gap');
});

// ── The kit's public surface ────────────────────────────────────────────────

test('charts.js re-exports the whole Trace surface (adopters import from one place)', async () => {
  const charts = await loadCharts();
  for (const name of [
    'captureCadenceRail', 'cadenceUnknownNote', 'honestGapBands', 'deriveGapSpans', 'todayFrac',
    'todayMarkerSvg', 'movementStatement', 'formatMovement', 'evidenceLine', 'spineAttrs',
  ]) {
    assert.strictEqual(typeof charts[name], 'function', `charts.js must export ${name}`);
  }
  assert.strictEqual(charts.GAP_HATCH_SIZE, 6);
  assert.strictEqual(charts.GAP_HATCH_ANGLE, 45);
});

test('the SVG hatch geometry and the CSS recipe layer agree', async () => {
  const fs = require('fs');
  const { GAP_HATCH_SIZE, GAP_HATCH_ANGLE } = await loadTrace();
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '10-charts.css'), 'utf8');
  // SVG cannot read a custom property into a <pattern> width / patternTransform
  // angle, so the two sides are kept equal by hand — and by this assertion.
  assert.ok(css.includes(`--gap-hatch-size: ${GAP_HATCH_SIZE}px;`), 'CSS hatch size matches the SVG constant');
  assert.ok(css.includes(`--gap-hatch-angle: ${GAP_HATCH_ANGLE}deg;`), 'CSS hatch angle matches the SVG constant');
});

test('10-charts.css carries NO shimmer animation (motion law: no looping decorative animation)', async () => {
  const fs = require('fs');
  const raw = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '10-charts.css'), 'utf8');
  // Comments are fine (the deletion is documented in one); LIVE declarations are
  // not. Strip comments first so this asserts on CSS, not on prose.
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/@keyframes\s+sa-shimmer/.test(css), 'the sa-shimmer keyframe is deleted');
  assert.ok(!/animation:\s*sa-shimmer/.test(css), 'no rule animates sa-shimmer');
  assert.ok(!/infinite/.test(css), 'no looping animation survives in the chart layer');
  const skeletonAfter = css.match(/\.chart-skeleton::after\s*\{[^}]*\}/g) || [];
  const animated = skeletonAfter.filter((b) => /animation:(?!\s*none)/.test(b));
  assert.strictEqual(animated.length, 0, 'the skeleton is static geometry');
});
