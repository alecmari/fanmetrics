'use strict';

// tests/compare-tray.test.js — W-INT-4 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 3 COMPARE, §7 W-INT-4). components/compare-tray.js is the
// universal COMPARE verb's render surface — the docked bottom tray of chips
// (compareTrayHtml) + the expanded parallel-small-multiples panel
// (compareExpandedHtml), plus the registered 'compare-unpin'/'compare-
// toggle'/'compare-clear' actions.
//
// Covers:
//   - compareTrayHtml: '' on empty; chip render + escaping; count text
//   - compareExpandedHtml: '' when closed/empty; grouped-by-base sections
//     (never one shared row spanning two bases — the "small-multiples parity
//     vs a blended-axis regression" pin: assert there is NEVER a single
//     merged panel/axis for two different bases, always separate cpt-group
//     blocks); time-series pins render via the REAL smallMultiplesGrid
//     (parity with Explore/Music's own small-multiples markup, not a second
//     bespoke chart type); point-in-time pins (release/event) render an
//     honest stat card, never a fabricated flat line
//   - registered actions: compare-unpin/compare-toggle/compare-clear mutate
//     ctx immutably and call ctx._render()
//   - XSS: every interpolated pin field (label/sublabel/snapshot strings) is
//     escaped

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadTray() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'compare-tray.js'));
}
async function loadEvents() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'events.js'));
}

function releasePin(overrides = {}) {
  return {
    kind: 'release', entityRef: 'release:1', base: 'streaming', label: 'Glass', sublabel: 'Single', color: '#4488ff',
    snapshot: { total: '294,525', deltaLabel: '+1.2K', deltaTone: 'pos' },
    ...overrides,
  };
}

function seriesPin(overrides = {}) {
  return {
    kind: 'platform', entityRef: 'series:followers:instagram', base: 'social', label: 'Instagram · Followers', sublabel: 'instagram', color: 'var(--chart-1)',
    snapshot: { lastValue: 1024, points: [1000, 1010, 1024], xFracs: [0, 0.5, 1] },
    ...overrides,
  };
}

// ===========================================================================
// (A) compareTrayHtml
// ===========================================================================

test('compareTrayHtml: renders "" when nothing is pinned', async () => {
  const { compareTrayHtml } = await loadTray();
  assert.strictEqual(compareTrayHtml({}), '');
  assert.strictEqual(compareTrayHtml({ comparePins: [] }), '');
  assert.strictEqual(compareTrayHtml(null), '');
});

test('compareTrayHtml: renders one chip per pin, a count "N / 4", and the Compare/Clear buttons', async () => {
  const { compareTrayHtml } = await loadTray();
  const html = compareTrayHtml({ comparePins: [releasePin(), seriesPin()] });
  assert.match(html, /class="cpt-tray lg lg--chrome" data-glass/, 'the docked tray is a chrome glass host');
  assert.match(html, /class="cpt-tray lg lg--chrome"[^>]*>\s*<div class="lg__content">/, 'tray controls sit above material layers');
  assert.match(html, /Glass/);
  assert.match(html, /Instagram · Followers/);
  assert.match(html, /2 \/ 4/);
  assert.match(html, /data-action="compare-toggle"/);
  assert.match(html, /data-action="compare-clear"/);
  assert.match(html, /data-action="compare-unpin" data-kind="release" data-ref="release:1"/);
});

test('compareTrayHtml: the toggle button label/aria-expanded reflects ctx.compareOpen', async () => {
  const { compareTrayHtml } = await loadTray();
  const closed = compareTrayHtml({ comparePins: [releasePin()], compareOpen: false });
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /Compare<\/button>/);
  const open = compareTrayHtml({ comparePins: [releasePin()], compareOpen: true });
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /Hide<\/button>/);
});

// ===========================================================================
// (B) compareExpandedHtml
// ===========================================================================

test('compareExpandedHtml: renders "" when closed, empty, or both', async () => {
  const { compareExpandedHtml } = await loadTray();
  assert.strictEqual(compareExpandedHtml({ comparePins: [releasePin()], compareOpen: false }), '');
  assert.strictEqual(compareExpandedHtml({ comparePins: [], compareOpen: true }), '');
  assert.strictEqual(compareExpandedHtml({}), '');
});

test('compareExpandedHtml: SAME-BASE HONESTY rendered — two different bases render as TWO SEPARATE cpt-group blocks, never merged into one shared grid/axis', async () => {
  const { compareExpandedHtml } = await loadTray();
  const html = compareExpandedHtml({ comparePins: [releasePin(), seriesPin()], compareOpen: true });
  const groupMatches = html.match(/class="cpt-group"/g) || [];
  assert.strictEqual(groupMatches.length, 2, 'one cpt-group per distinct base');
  assert.match(html, /Streaming/);
  assert.match(html, /Social/);
  // The blended-axis regression: there must be no single <svg> or panel that
  // hosts BOTH pins' series together — each pin gets its own .cpt-panel.
  const panelMatches = html.match(/class="cpt-panel"/g) || [];
  assert.strictEqual(panelMatches.length, 2, 'one .cpt-panel per pin, never a shared merged panel');
});

test('compareExpandedHtml: two SAME-base pins still render as separate panels within ONE group (parallel small-multiples, never overlaid)', async () => {
  const { compareExpandedHtml } = await loadTray();
  const html = compareExpandedHtml({
    comparePins: [releasePin({ entityRef: 'release:1', label: 'Glass' }), releasePin({ entityRef: 'release:2', label: 'Mirror' })],
    compareOpen: true,
  });
  const groupMatches = html.match(/class="cpt-group"/g) || [];
  assert.strictEqual(groupMatches.length, 1, 'both streaming pins share the ONE Streaming group');
  const panelMatches = html.match(/class="cpt-panel"/g) || [];
  assert.strictEqual(panelMatches.length, 2, 'but each still gets its OWN panel — never merged into one chart');
});

test('compareExpandedHtml: a pin with a real time-series snapshot renders via smallMultiplesGrid (chart-smallmult parity — same markup Explore/Music use)', async () => {
  const { compareExpandedHtml } = await loadTray();
  const html = compareExpandedHtml({ comparePins: [seriesPin()], compareOpen: true });
  assert.match(html, /class="chart-smallmult"/, 'must reuse the REAL smallMultiplesGrid component, not a bespoke second chart type');
  assert.match(html, /class="csm-cell/);
});

test('compareExpandedHtml: a point-in-time pin (release/event, no series) renders an honest stat card — never a fabricated flat line/chart', async () => {
  const { compareExpandedHtml } = await loadTray();
  const html = compareExpandedHtml({ comparePins: [releasePin()], compareOpen: true });
  assert.match(html, /class="cpt-stat-card"/);
  assert.ok(!html.includes('chart-smallmult'), 'a snapshot with no series must never be forced through the chart renderer');
  assert.match(html, /294,525/);
  assert.match(html, /\+1\.2K/);
});

test('compareExpandedHtml: a release with NO total in its snapshot renders the honest NULL body — never a fabricated 0', async () => {
  const { compareExpandedHtml } = await loadTray();
  const pin = releasePin({ snapshot: { total: null, deltaLabel: null, headline: 'Release' } });
  const html = compareExpandedHtml({ comparePins: [pin], compareOpen: true });
  assert.match(html, /Not provided by platform/);
  assert.ok(!/cpt-stat-value num">0</.test(html), 'never render a fabricated 0');
});

// W-INTERACT-FIX-2 (send-back Bug 3): the expanded panel had NO visual
// separation from page content behind it (same background as ordinary
// cards, no dimming) — live QA's screenshot showed it reading as an
// unstyled/overlapping card stack. Fixed by wrapping the panel in a
// `.cpt-scrim` backdrop that dispatches the SAME 'compare-toggle' verb the
// tray's own Hide button uses (click-outside-to-dismiss), with the panel
// itself marked [data-modal-stop] so a click INSIDE it never bubbles out.
test('compareExpandedHtml: the panel is wrapped in a .cpt-scrim backdrop that dispatches compare-toggle (click-outside-to-dismiss), with the panel itself marked [data-modal-stop] so inner clicks never bubble out and close it', async () => {
  const { compareExpandedHtml } = await loadTray();
  const html = compareExpandedHtml({ comparePins: [releasePin()], compareOpen: true });
  assert.match(html, /<div class="cpt-scrim" data-action="compare-toggle">/, 'the scrim must be the outermost element and dispatch compare-toggle');
  assert.match(html, /<div class="cpt-expanded lg lg--overlay" data-glass[^>]*\sdata-modal-stop[^>]*>/, 'the panel itself must carry data-modal-stop so app.js\'s backdrop-dismiss guard can protect it');
  assert.match(html, /class="cpt-expanded__scroll"/, 'the material host stays stationary while an inner region owns panel scrolling');
  // The scrim must be the OUTER wrapper (panel nested inside it), not a
  // sibling — otherwise app.js's event.target.closest('[data-modal-stop]')
  // backdrop-dismiss guard couldn't find it from an inner click.
  const scrimIdx = html.indexOf('cpt-scrim');
  const expandedIdx = html.indexOf('cpt-expanded');
  assert.ok(scrimIdx > -1 && expandedIdx > scrimIdx, 'the panel must be NESTED inside the scrim, not a sibling');
});

// ===========================================================================
// (C) XSS — every interpolated pin field is escaped
// ===========================================================================

test('XSS: tray chip label + expanded panel name/sublabel/stat text are all escaped', async () => {
  const { compareTrayHtml, compareExpandedHtml } = await loadTray();
  const evil = '<img src=x onerror=alert(1)>';
  const pin = releasePin({ label: evil, sublabel: evil, snapshot: { total: evil, deltaLabel: evil } });
  const trayHtml = compareTrayHtml({ comparePins: [pin] });
  const expandedHtml = compareExpandedHtml({ comparePins: [pin], compareOpen: true });
  for (const html of [trayHtml, expandedHtml]) {
    assert.ok(!html.includes('<img src=x onerror=alert(1)>'), 'raw payload must never survive unescaped');
    assert.match(html, /&lt;img/, 'the escaped form must be present somewhere');
  }
});

// ===========================================================================
// (D) registered actions
// ===========================================================================

test('actions[compare-unpin]: removes the matching pin (immutably) and calls ctx._render()', async () => {
  await loadTray();
  const { getRegisteredAction } = await loadEvents();
  const unpin = getRegisteredAction('compare-unpin');
  let rendered = 0;
  const original = [releasePin(), seriesPin()];
  const ctx = { comparePins: original, _render: () => { rendered += 1; } };
  unpin({ dataset: { kind: 'release', ref: 'release:1' } }, ctx);
  assert.strictEqual(ctx.comparePins.length, 1);
  assert.strictEqual(ctx.comparePins[0].entityRef, 'series:followers:instagram');
  assert.notStrictEqual(ctx.comparePins, original, 'immutable — a new array');
  assert.strictEqual(rendered, 1);
});

test('actions[compare-unpin]: unpinning the LAST pin also closes the expanded panel', async () => {
  await loadTray();
  const { getRegisteredAction } = await loadEvents();
  const unpin = getRegisteredAction('compare-unpin');
  const ctx = { comparePins: [releasePin()], compareOpen: true, _render: () => {} };
  unpin({ dataset: { kind: 'release', ref: 'release:1' } }, ctx);
  assert.strictEqual(ctx.comparePins.length, 0);
  assert.strictEqual(ctx.compareOpen, false);
});

test('actions[compare-unpin]: a missing kind/ref is a silent no-op', async () => {
  await loadTray();
  const { getRegisteredAction } = await loadEvents();
  const unpin = getRegisteredAction('compare-unpin');
  let rendered = 0;
  const ctx = { comparePins: [releasePin()], _render: () => { rendered += 1; } };
  unpin({ dataset: {} }, ctx);
  assert.strictEqual(ctx.comparePins.length, 1);
  assert.strictEqual(rendered, 0);
});

test('actions[compare-toggle]: flips ctx.compareOpen and calls ctx._render()', async () => {
  await loadTray();
  const { getRegisteredAction } = await loadEvents();
  const toggle = getRegisteredAction('compare-toggle');
  let rendered = 0;
  const ctx = { compareOpen: false, _render: () => { rendered += 1; } };
  toggle({ dataset: {} }, ctx);
  assert.strictEqual(ctx.compareOpen, true);
  toggle({ dataset: {} }, ctx);
  assert.strictEqual(ctx.compareOpen, false);
  assert.strictEqual(rendered, 2);
});

test('actions[compare-clear]: empties comparePins, closes the panel, calls ctx._render()', async () => {
  await loadTray();
  const { getRegisteredAction } = await loadEvents();
  const clear = getRegisteredAction('compare-clear');
  let rendered = 0;
  const ctx = { comparePins: [releasePin(), seriesPin()], compareOpen: true, _render: () => { rendered += 1; } };
  clear({ dataset: {} }, ctx);
  assert.deepStrictEqual(ctx.comparePins, []);
  assert.strictEqual(ctx.compareOpen, false);
  assert.strictEqual(rendered, 1);
});

// ===========================================================================
// (E) cap — a caller can never render past MAX_PINS worth of chips even if
// comparePins somehow held more (belt-and-braces; canPin() is meant to
// prevent this at the state layer, tested in tests/compare-set.test.js)
// ===========================================================================

test('compareTrayHtml: renders every pin present without throwing, even at exactly MAX_PINS (4)', async () => {
  const { compareTrayHtml } = await loadTray();
  const pins = [0, 1, 2, 3].map((i) => releasePin({ entityRef: `release:${i}`, label: `R${i}` }));
  const html = compareTrayHtml({ comparePins: pins });
  assert.match(html, /4 \/ 4/);
  for (const i of [0, 1, 2, 3]) assert.match(html, new RegExp(`R${i}`));
});
