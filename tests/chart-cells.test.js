'use strict';

// chart-cells.test.js — rankedDelta / capabilityCell / correlationCells
// (KIT ADDITION, Phase 3, D-2.2-3). No current screen consumes these yet;
// this file is their consumer until the `explore` surface (DESIGN-SPEC §4.3)
// lands.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

async function loadCells() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-cells.js'));
}

// ── rankedDelta ─────────────────────────────────────────────────────────────

test('rankedDelta — empty items → chart-empty', async () => {
  const { rankedDelta } = await loadCells();
  const out = rankedDelta({ items: [] });
  assert.ok(out.includes('chart-empty'));
});

test('rankedDelta — renders one rd-row per item', async () => {
  const { rankedDelta } = await loadCells();
  const out = rankedDelta({
    items: [
      { label: 'Spotify followers', value: 1200, delta: 40, deltaPct: 3.4 },
      { label: 'Instagram followers', value: 800, delta: -12, deltaPct: -1.5 },
    ],
  });
  const rows = (out.match(/class="rd-row"/g) || []).length;
  assert.strictEqual(rows, 2);
});

test('rankedDelta — positive delta gets .up class and up arrow', async () => {
  const { rankedDelta } = await loadCells();
  const out = rankedDelta({ items: [{ label: 'A', value: 100, delta: 10 }] });
  assert.ok(out.includes('rd-delta up'));
  assert.ok(out.includes('▲'));
});

test('rankedDelta — negative delta gets .down class and down arrow', async () => {
  const { rankedDelta } = await loadCells();
  const out = rankedDelta({ items: [{ label: 'A', value: 100, delta: -10 }] });
  assert.ok(out.includes('rd-delta down'));
  assert.ok(out.includes('▼'));
});

test('rankedDelta — zero/absent delta renders muted dash, not an arrow', async () => {
  const { rankedDelta } = await loadCells();
  const out = rankedDelta({ items: [{ label: 'A', value: 100 }] });
  assert.ok(out.includes('rd-delta muted'));
  assert.ok(!out.includes('▲'));
  assert.ok(!out.includes('▼'));
});

test('rankedDelta — optional sparkline reused when spark points given', async () => {
  const { rankedDelta } = await loadCells();
  const out = rankedDelta({ items: [{ label: 'A', value: 100, delta: 5, spark: [1, 2, 3, 4] }] });
  assert.ok(out.includes('rd-spark'));
  assert.ok(out.includes('<svg class="spark"'));
});

test('rankedDelta — optional provenanceBadge rendered when prov given', async () => {
  const { rankedDelta } = await loadCells();
  const out = rankedDelta({ items: [{ label: 'A', value: 100, delta: 5, prov: 'manual' }] });
  assert.ok(out.includes('prov-badge'));
  assert.ok(out.includes('prov-glyph manual'));
});

test('rankedDelta — escaping: label XSS', async () => {
  const { rankedDelta } = await loadCells();
  const out = rankedDelta({ items: [{ label: '<script>bad</script>', value: 100 }] });
  assert.ok(!out.includes('<script>bad</script>'));
});

// ── capabilityCell ──────────────────────────────────────────────────────────

test('capabilityCell — provided state', async () => {
  const { capabilityCell } = await loadCells();
  const out = capabilityCell({ state: 'provided', label: '1.2M' });
  assert.ok(out.includes('cap-cell is-provided'));
  assert.ok(out.includes('1.2M'));
});

test('capabilityCell — partial state', async () => {
  const { capabilityCell } = await loadCells();
  const out = capabilityCell({ state: 'partial', label: '~800' });
  assert.ok(out.includes('cap-cell is-partial'));
});

test('capabilityCell — not-provided state is visibly distinct from a zero (not "0")', async () => {
  const { capabilityCell } = await loadCells();
  const out = capabilityCell({ state: 'not-provided', label: 'Not available' });
  assert.ok(out.includes('cap-cell is-not-provided'));
  assert.ok(!/>0</.test(out), 'not-provided must never render as a bare 0');
});

test('capabilityCell — default state is not-provided when omitted', async () => {
  const { capabilityCell } = await loadCells();
  const out = capabilityCell({});
  assert.ok(out.includes('is-not-provided'));
});

test('capabilityCell — escaping: label and detail XSS', async () => {
  const { capabilityCell } = await loadCells();
  const out = capabilityCell({ state: 'provided', label: '<script>x</script>', detail: '"><svg onload=alert(1)>' });
  assert.ok(!out.includes('<script>x</script>'));
  assert.ok(!out.includes('<svg onload'));
});

// ── correlationCells ─────────────────────────────────────────────────────────

test('correlationCells — empty rows/cols → chart-empty', async () => {
  const { correlationCells } = await loadCells();
  assert.ok(correlationCells({ rows: [], cols: [], cells: [] }).includes('chart-empty'));
  assert.ok(correlationCells({}).includes('chart-empty'));
});

test('correlationCells — renders a grid with row and column headers', async () => {
  const { correlationCells } = await loadCells();
  const out = correlationCells({
    rows: ['Spotify streams'], cols: ['Instagram posts'],
    cells: [{ r: 'Spotify streams', c: 'Instagram posts', value: 0.62, n: 40 }],
  });
  assert.ok(out.includes('class="corr-grid"'));
  assert.ok(out.includes('Spotify streams'));
  assert.ok(out.includes('Instagram posts'));
  assert.ok(out.includes('0.62'));
});

test('correlationCells — n<10 renders the honesty guard text instead of a value', async () => {
  const { correlationCells } = await loadCells();
  const out = correlationCells({
    rows: ['A'], cols: ['B'],
    cells: [{ r: 'A', c: 'B', value: 0.9, n: 4 }],
  });
  assert.ok(out.includes('n&lt;10') || out.includes('n<10'));
  assert.ok(!out.includes('>0.90<'), 'n<10 must suppress the numeric value');
});

test('correlationCells — cell tint scales via inline --corr-strength custom prop', async () => {
  const { correlationCells } = await loadCells();
  const out = correlationCells({
    rows: ['A'], cols: ['B'],
    cells: [{ r: 'A', c: 'B', value: -0.8, n: 30 }],
  });
  assert.ok(out.includes('--corr-strength:0.80'));
  assert.ok(out.includes('corr-neg'), 'negative value should get the corr-neg modifier');
});

test('correlationCells — missing cell for a row/col pair renders an empty cell, not a crash', async () => {
  const { correlationCells } = await loadCells();
  const out = correlationCells({ rows: ['A', 'B'], cols: ['X'], cells: [{ r: 'A', c: 'X', value: 0.5, n: 20 }] });
  assert.ok(out.includes('corr-cell--empty'));
});

test('correlationCells — escaping: row/col label XSS', async () => {
  const { correlationCells } = await loadCells();
  const out = correlationCells({
    rows: ['<script>bad</script>'], cols: ['<img src=x onerror=alert(1)>'],
    cells: [],
  });
  assert.ok(!out.includes('<script>bad</script>'));
  assert.ok(!out.includes('<img src=x onerror'));
});

// ── shim export ──────────────────────────────────────────────────────────────

test('rankedDelta/capabilityCell/correlationCells exported additively through charts.js shim', async () => {
  const { rankedDelta, capabilityCell, correlationCells } = await loadCharts();
  assert.strictEqual(typeof rankedDelta, 'function');
  assert.strictEqual(typeof capabilityCell, 'function');
  assert.strictEqual(typeof correlationCells, 'function');
});
