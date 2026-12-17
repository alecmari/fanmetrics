'use strict';

// tests/lens.test.js — W-INT-2 (docs/v5-redesign/INTERACTION-SPEC.md §2 VERB 1,
// §7 W-INT-2). components/lens.js is the universal INSPECT verb: a pinned,
// in-place "what exactly is this, and can I trust it?" surface generalized
// from Explore's own pre-existing `explore-point-popover-open` (see
// tests/explore-screen.test.js for the Explore-specific integration coverage
// this file complements rather than duplicates).
//
// Covers:
//   - lensHtml(ctx) render: absent/present, honest NULL body, provenance
//     row text matches the normalizeProvenance() glyph map, Δ/vs-typical
//     rows, step-hint, actionsHtml extension slot
//   - openLensFromHit / closeLens / stepLens mechanics (open, close, arrow-
//     step forward/backward, no-op past either end, single-open — a second
//     open REPLACES rather than stacking)
//   - buildProvMapAttr: entries with neither prov nor capturedAt are
//     dropped; '' (no attribute at all) when every entry is dropped
//   - the registered 'lens-open'/'lens-close'/'lens-step' actions
//   - XSS: every interpolated field (seriesName/date/value/capturedAt/prov)
//     is escaped

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadLens() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'lens.js'));
}
async function loadEvents() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'events.js'));
}

function hitFixture(overrides = {}) {
  const attrs = {
    'data-cv': '101.2', 'data-cl': '2026-05-16', 'data-cs': 'Instagram · Followers', 'data-cc': 'var(--chart-1)',
    ...overrides,
  };
  return { getAttribute: (name) => (name in attrs ? attrs[name] : null) };
}

// ===========================================================================
// (A) lensHtml — render
// ===========================================================================

test('lensHtml: renders "" when ctx.lens is absent/null', async () => {
  const { lensHtml } = await loadLens();
  assert.strictEqual(lensHtml({}), '');
  assert.strictEqual(lensHtml({ lens: null }), '');
  assert.strictEqual(lensHtml(null), '');
});

test('lensHtml: a NULL value opens an honest "not provided by platform" body, never a fabricated 0', async () => {
  const { lensHtml } = await loadLens();
  const html = lensHtml({ lens: { seriesName: 'Streams', date: '2026-05-16', value: null, color: 'var(--chart-1)', prov: null, capturedAt: null } });
  assert.ok(html.includes('Not provided by platform'));
  assert.ok(!html.includes('>0<'), 'a null value must never render as a fabricated 0');
});

test('lensHtml: no prov → the honest NULL Source row, not a fabricated source', async () => {
  const { lensHtml } = await loadLens();
  const html = lensHtml({ lens: { seriesName: 'Streams', date: '2026-05-16', value: '100', color: 'x', prov: null, capturedAt: null } });
  assert.ok(html.includes('Not provided by platform'));
});

test('lensHtml: provenance row text matches the normalizeProvenance() glyph map (label, not the raw enum key)', async () => {
  const { lensHtml } = await loadLens();
  const cases = [
    ['exact', 'Exact'], ['graph', 'Exact'], ['api', 'Exact'],
    ['rounded', 'Rounded'], ['og_likes', 'Rounded'],
    ['manual', 'Manual'],
    ['imported', 'Imported'], ['csv', 'Imported'],
    ['passive', 'Passive'], ['extension', 'Passive'],
    ['some-unrecognized-value', 'Unknown'],
  ];
  for (const [raw, label] of cases) {
    const html = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', prov: raw, capturedAt: null } });
    assert.ok(html.includes(`>${label}<`), `prov=${raw} should render label ${label}, got: ${html}`);
  }
});

test('lensHtml: capturedAt renders only when present (honest omission when absent)', async () => {
  const { lensHtml } = await loadLens();
  const withCaptured = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', prov: null, capturedAt: '2026-05-16T08:00:00Z' } });
  assert.ok(withCaptured.includes('2026-05-16T08:00:00Z'));
  assert.ok(withCaptured.includes('Captured'));
  const withoutCaptured = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', prov: null, capturedAt: null } });
  assert.ok(!withoutCaptured.includes('Captured'));
});

test('lensHtml: delta row renders the signed value only when delta is non-null; omitted when null', async () => {
  const { lensHtml } = await loadLens();
  const withDelta = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', delta: 42 } });
  assert.ok(withDelta.includes('+42'));
  const negDelta = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', delta: -7 } });
  assert.ok(negDelta.includes('-7') || negDelta.includes('7'));
  assert.ok(negDelta.includes('class="num neg"') || negDelta.includes('neg'));
  const noDelta = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', delta: null } });
  assert.ok(!noDelta.includes('lens-row"><span class="muted sm">Δ'));
});

test('lensHtml: vs-typical row renders descriptively (never a causal claim) only when present', async () => {
  const { lensHtml } = await loadLens();
  const withVt = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', vsTypical: '12% above typical' } });
  assert.ok(withVt.includes('12% above typical'));
  assert.ok(withVt.includes('vs typical'));
  const noVt = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', vsTypical: null } });
  assert.ok(!noVt.includes('vs typical'));
});

test('lensHtml: step-hint (N / M) renders only when stepIndex/entryCount are meaningful (entryCount > 1)', async () => {
  const { lensHtml } = await loadLens();
  const withStep = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', stepIndex: 2, entryCount: 5 } });
  assert.ok(withStep.includes('3 / 5'));
  const singleEntry = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', stepIndex: 0, entryCount: 1 } });
  assert.ok(!singleEntry.includes('lens-step-hint'));
});

test('lensHtml: the close button carries data-action="lens-close"', async () => {
  const { lensHtml } = await loadLens();
  const html = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x' } });
  assert.ok(html.includes('data-action="lens-close"'));
});

test('lensHtml: actionsHtml extension slot renders the caller-supplied trusted HTML', async () => {
  const { lensHtml } = await loadLens();
  const html = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x' } }, { actionsHtml: '<button data-action="my-follow-on">Follow on</button>' });
  assert.ok(html.includes('data-action="my-follow-on"'));
});

// ===========================================================================
// (A2) the THREE-state provenance contract — real key | null | PROV_UNTRACKED
// ===========================================================================
// State 2 ("Not provided by platform") is only honest when the platform
// genuinely withholds the metric. Read models with NO provenance column at
// all (post_metric_points behind post-history/cohort-trajectories) carry
// values that ARE provided and captured — they get state 3 instead.

test('PROV_UNTRACKED: exported sentinel is the string "untracked"', async () => {
  const { PROV_UNTRACKED } = await loadLens();
  assert.strictEqual(PROV_UNTRACKED, 'untracked');
});

test('lensHtml: prov=PROV_UNTRACKED renders "Not classified" — NEVER the false "Not provided by platform" claim', async () => {
  const { lensHtml, PROV_UNTRACKED } = await loadLens();
  const html = lensHtml({ lens: { seriesName: 'Engagement rate', date: '2026-05-16', value: '4.2', color: 'x', prov: PROV_UNTRACKED, capturedAt: '2026-05-16T08:00:00Z' } });
  assert.ok(html.includes('Not classified'));
  assert.ok(!html.includes('Not provided by platform'),
    'an untracked-provenance metric IS provided by the platform — the null copy would be a false claim');
});

test('lensHtml: prov=PROV_UNTRACKED never degrades to the Unknown glyph via normalizeProvenance', async () => {
  const { lensHtml, PROV_UNTRACKED } = await loadLens();
  const html = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', prov: PROV_UNTRACKED, capturedAt: null } });
  assert.ok(!html.includes('>Unknown<'), 'the sentinel must be intercepted before normalizeProvenance');
  assert.ok(!html.includes('prov-glyph'), 'no provenance glyph for an unclassified metric');
  assert.ok(html.includes('lens-row-untracked'), 'the untracked row carries its own distinct class');
});

test('lensHtml: the three Source-row states are mutually distinct', async () => {
  const { lensHtml, PROV_UNTRACKED } = await loadLens();
  const base = { seriesName: 'S', date: 'd', value: '1', color: 'x', capturedAt: null };
  const real = lensHtml({ lens: { ...base, prov: 'exact' } });
  const nul = lensHtml({ lens: { ...base, prov: null } });
  const untracked = lensHtml({ lens: { ...base, prov: PROV_UNTRACKED } });
  assert.ok(real.includes('>Exact<') && !real.includes('Not provided') && !real.includes('Not classified'));
  assert.ok(nul.includes('Not provided by platform') && !nul.includes('Not classified'));
  assert.ok(untracked.includes('Not classified') && !untracked.includes('Not provided by platform'));
});

test('buildProvMapAttr → readHitDatum: PROV_UNTRACKED survives the map round-trip as prov', async () => {
  const { buildProvMapAttr, readHitDatum, PROV_UNTRACKED } = await loadLens();
  const attr = buildProvMapAttr([
    { seriesName: 'Engagement rate', date: '2026-05-16', prov: PROV_UNTRACKED, capturedAt: '2026-05-16T08:00:00Z' },
  ]);
  assert.ok(attr.includes('data-prov-map='), 'an untracked entry is a truthy prov — it must be kept, not dropped');
  // Recover the raw JSON exactly as the DOM would (attribute value un-escaped
  // into dataset.provMap by the browser).
  const rawJson = attr.replace(' data-prov-map="', '').replace(/"$/, '')
    .replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'");
  const wrapper = { dataset: { provMap: rawJson } };
  const hit = hitFixture({ 'data-cs': 'Engagement rate', 'data-cl': '2026-05-16', 'data-cv': '4.2' });
  const datum = readHitDatum(hit, wrapper);
  assert.strictEqual(datum.prov, PROV_UNTRACKED);
  assert.strictEqual(datum.capturedAt, '2026-05-16T08:00:00Z');
});

test('openLensFromHit: an untracked-prov point opens with prov=PROV_UNTRACKED on ctx.lens', async () => {
  const { openLensFromHit, buildProvMapAttr, PROV_UNTRACKED } = await loadLens();
  const attr = buildProvMapAttr([{ seriesName: 'Engagement rate', date: '2026-05-16', prov: PROV_UNTRACKED, capturedAt: '2026-05-16T08:00:00Z' }]);
  const rawJson = attr.replace(' data-prov-map="', '').replace(/"$/, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const hit = hitFixture({ 'data-cs': 'Engagement rate', 'data-cl': '2026-05-16', 'data-cv': '4.2' });
  const wrapper = { dataset: { provMap: rawJson }, querySelectorAll: () => [hit] };
  const ctx = {};
  openLensFromHit(ctx, hit, wrapper);
  assert.strictEqual(ctx.lens.prov, PROV_UNTRACKED);
  assert.strictEqual(ctx.lens.capturedAt, '2026-05-16T08:00:00Z');
});

// ===========================================================================
// (B) buildProvMapAttr
// ===========================================================================

test('buildProvMapAttr: drops entries with neither prov nor capturedAt', async () => {
  const { buildProvMapAttr } = await loadLens();
  const attr = buildProvMapAttr([
    { seriesName: 'A', date: '2026-01-01', prov: null, capturedAt: null },
  ]);
  assert.strictEqual(attr, '', 'an all-empty entry list must never emit a data-prov-map attribute');
});

test('buildProvMapAttr: keeps an entry with EITHER prov or capturedAt set', async () => {
  const { buildProvMapAttr } = await loadLens();
  const attr = buildProvMapAttr([
    { seriesName: 'A', date: '2026-01-01', prov: 'exact', capturedAt: null },
    { seriesName: 'B', date: '2026-01-02', prov: null, capturedAt: '2026-01-02T00:00:00Z' },
  ]);
  assert.ok(attr.includes('data-prov-map='));
  assert.ok(attr.includes('exact'));
  assert.ok(attr.includes('2026-01-02T00:00:00Z'));
});

test('buildProvMapAttr: escapes the JSON payload (XSS-safe attribute value)', async () => {
  const { buildProvMapAttr } = await loadLens();
  const evil = '<img src=x onerror=alert(1)>';
  const attr = buildProvMapAttr([{ seriesName: evil, date: '2026-01-01', prov: evil, capturedAt: null }]);
  assert.ok(!attr.includes('<img src=x onerror=alert(1)>'));
  assert.ok(attr.includes('&lt;img'));
});

test('buildProvMapAttr: an empty/non-array input is a safe no-op ("")', async () => {
  const { buildProvMapAttr } = await loadLens();
  assert.strictEqual(buildProvMapAttr(null), '');
  assert.strictEqual(buildProvMapAttr(undefined), '');
  assert.strictEqual(buildProvMapAttr([]), '');
});

// ===========================================================================
// (C) openLensFromHit / closeLens / stepLens — mechanics
// ===========================================================================

test('openLensFromHit: opens the Lens from the real .chart-hit data-cv/cl/cs/cc', async () => {
  const { openLensFromHit } = await loadLens();
  const ctx = {};
  openLensFromHit(ctx, hitFixture());
  assert.ok(ctx.lens);
  assert.equal(ctx.lens.value, '101.2');
  assert.equal(ctx.lens.date, '2026-05-16');
  assert.equal(ctx.lens.seriesName, 'Instagram · Followers');
  assert.equal(ctx.lens.color, 'var(--chart-1)');
  assert.equal(ctx.lens.anchorKey, 'Instagram · Followers|2026-05-16');
});

test('openLensFromHit: a null hit is a no-op (never opens with fabricated content)', async () => {
  const { openLensFromHit } = await loadLens();
  const ctx = { lens: null };
  openLensFromHit(ctx, null);
  assert.equal(ctx.lens, null);
});

test('openLensFromHit: single-open — opening a SECOND datum REPLACES the first, never stacks', async () => {
  const { openLensFromHit } = await loadLens();
  const ctx = {};
  openLensFromHit(ctx, hitFixture());
  assert.equal(ctx.lens.date, '2026-05-16');
  openLensFromHit(ctx, hitFixture({ 'data-cl': '2026-05-17', 'data-cv': '105' }));
  assert.equal(ctx.lens.date, '2026-05-17');
  assert.equal(ctx.lens.value, '105');
  // Only one lens object exists on ctx at a time — there is no array/stack.
  assert.equal(typeof ctx.lens, 'object');
});

test('closeLens: nulls ctx.lens', async () => {
  const { closeLens } = await loadLens();
  const ctx = { lens: { seriesName: 'x' } };
  closeLens(ctx);
  assert.equal(ctx.lens, null);
});

test('stepLens: steps forward/backward through sibling entries of the SAME series', async () => {
  const { openLensFromHit, stepLens } = await loadLens();
  const wrapper = {
    querySelectorAll: () => ([
      hitFixture({ 'data-cl': '2026-05-14', 'data-cv': '90' }),
      hitFixture({ 'data-cl': '2026-05-15', 'data-cv': '95' }),
      hitFixture({ 'data-cl': '2026-05-16', 'data-cv': '101.2' }),
    ]),
  };
  const ctx = {};
  openLensFromHit(ctx, hitFixture({ 'data-cl': '2026-05-15', 'data-cv': '95' }), wrapper);
  assert.equal(ctx.lens.stepIndex, 1);
  assert.equal(ctx.lens.entryCount, 3);
  stepLens(ctx, 1);
  assert.equal(ctx.lens.date, '2026-05-16');
  assert.equal(ctx.lens.value, '101.2');
  stepLens(ctx, -1);
  stepLens(ctx, -1);
  assert.equal(ctx.lens.date, '2026-05-14');
});

test('stepLens: never wraps past either end (no-op, stays put)', async () => {
  const { openLensFromHit, stepLens } = await loadLens();
  const wrapper = {
    querySelectorAll: () => ([
      hitFixture({ 'data-cl': '2026-05-14', 'data-cv': '90' }),
      hitFixture({ 'data-cl': '2026-05-15', 'data-cv': '95' }),
    ]),
  };
  const ctx = {};
  openLensFromHit(ctx, hitFixture({ 'data-cl': '2026-05-14', 'data-cv': '90' }), wrapper);
  assert.equal(ctx.lens.stepIndex, 0);
  stepLens(ctx, -1); // would go to -1 — must stay at 0
  assert.equal(ctx.lens.stepIndex, 0);
  assert.equal(ctx.lens.date, '2026-05-14');
  stepLens(ctx, 1);
  assert.equal(ctx.lens.stepIndex, 1);
  stepLens(ctx, 1); // would go to 2 (out of bounds) — must stay at 1
  assert.equal(ctx.lens.stepIndex, 1);
});

test('stepLens: a no-sibling-data Lens (no wrapper/no querySelectorAll) is a safe no-op', async () => {
  const { openLensFromHit, stepLens } = await loadLens();
  const ctx = {};
  openLensFromHit(ctx, hitFixture(), null);
  assert.equal(ctx.lens.stepIndex, null);
  assert.doesNotThrow(() => stepLens(ctx, 1));
  assert.equal(ctx.lens.date, '2026-05-16', 'stepping with no sibling data must not corrupt the open Lens');
});

// ===========================================================================
// (D) registered actions
// ===========================================================================

test('registered actions: lens-open/lens-close/lens-step are all registered at import time', async () => {
  await loadLens();
  const { hasRegisteredAction } = await loadEvents();
  assert.ok(hasRegisteredAction('lens-open'));
  assert.ok(hasRegisteredAction('lens-close'));
  assert.ok(hasRegisteredAction('lens-step'));
});

test('actions[lens-close]: nulls ctx.lens and calls the render pump when eventType is click/undefined', async () => {
  await loadLens();
  const { getRegisteredAction } = await loadEvents();
  const lensClose = getRegisteredAction('lens-close');
  let rendered = 0;
  const ctx = { lens: { seriesName: 'x' }, _render: () => { rendered += 1; } };
  lensClose({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.lens, null);
  assert.equal(rendered, 1);
});

test('actions[lens-close]: ignores a non-click eventType (e.g. a stray "input" dispatch)', async () => {
  await loadLens();
  const { getRegisteredAction } = await loadEvents();
  const lensClose = getRegisteredAction('lens-close');
  const ctx = { lens: { seriesName: 'x' } };
  lensClose({ dataset: {} }, ctx, 'input');
  assert.ok(ctx.lens, 'a non-click event must not close the Lens');
});

test('actions[lens-open]: resolves the real .chart-hit from the click event and opens a Lens', async () => {
  await loadLens();
  const { getRegisteredAction } = await loadEvents();
  const lensOpen = getRegisteredAction('lens-open');
  const hit = hitFixture();
  const event = { target: { closest: (sel) => (sel === '.chart-hit' ? hit : null) } };
  let rendered = 0;
  const ctx = { _render: () => { rendered += 1; } };
  lensOpen({ dataset: {} }, ctx, 'click', event);
  assert.ok(ctx.lens);
  assert.equal(rendered, 1);
});

test('actions[lens-step]: dir defaults to next unless data-dir="prev"', async () => {
  await loadLens();
  const { getRegisteredAction, } = await loadEvents();
  const lensOpen = getRegisteredAction('lens-open');
  const lensStep = getRegisteredAction('lens-step');
  const wrapper = {
    querySelectorAll: () => ([
      hitFixture({ 'data-cl': '2026-05-14', 'data-cv': '90' }),
      hitFixture({ 'data-cl': '2026-05-15', 'data-cv': '95' }),
    ]),
  };
  const hit = hitFixture({ 'data-cl': '2026-05-14', 'data-cv': '90' });
  const event = { target: { closest: (sel) => (sel === '.chart-hit' ? hit : null) } };
  const ctx = { _render: () => {} };
  lensOpen(wrapper, ctx, 'click', event);
  assert.equal(ctx.lens.date, '2026-05-14');
  lensStep({ dataset: {} }, ctx, 'click'); // no data-dir → next
  assert.equal(ctx.lens.date, '2026-05-15');
  lensStep({ dataset: { dir: 'prev' } }, ctx, 'click');
  assert.equal(ctx.lens.date, '2026-05-14');
});

// ===========================================================================
// (E) XSS — every interpolated field
// ===========================================================================

test('XSS: seriesName/date/value/capturedAt are escaped in lensHtml output', async () => {
  const { lensHtml } = await loadLens();
  const evil = '<img src=x onerror=alert(1)>';
  const html = lensHtml({ lens: { seriesName: evil, date: evil, value: evil, color: 'var(--chart-1)', capturedAt: evil, prov: null } });
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  const escCount = (html.match(/&lt;img/g) || []).length;
  assert.ok(escCount >= 3, `expected the evil string escaped in ≥3 fields, got ${escCount}`);
});

test('XSS: an unrecognized/hostile prov value never echoes raw — normalizeProvenance discards it entirely', async () => {
  const { lensHtml } = await loadLens();
  const evil = '<img src=x onerror=alert(1)>';
  const html = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', prov: evil, capturedAt: null } });
  assert.ok(!html.toLowerCase().includes('onerror'));
  assert.ok(html.includes('Unknown'), 'an unrecognized prov value normalizes to the Unknown label');
});

test('XSS: a hostile color value passed to style="background:…" is escaped', async () => {
  const { lensHtml } = await loadLens();
  const evil = '"><script>alert(1)</script>';
  const html = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: evil } });
  assert.ok(!html.includes('<script>alert(1)</script>'));
});

test('view: no inline on* handlers anywhere in the rendered Lens output', async () => {
  const { lensHtml } = await loadLens();
  const html = lensHtml({ lens: { seriesName: 'S', date: 'd', value: '1', color: 'x', prov: 'exact', capturedAt: 'now', delta: 5, vsTypical: 'typical' } });
  assert.ok(!/\bon[a-z]+\s*=/i.test(html), 'no inline event handler attributes');
  assert.ok(!html.includes('javascript:'), 'no javascript: URLs');
});
