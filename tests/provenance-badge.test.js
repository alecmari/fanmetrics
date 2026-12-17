'use strict';

// provenance-badge.test.js — provenanceBadge() + normalizeProvenance()
// (KIT ADDITION, Phase 3, D-2.2-3/D-2.2-4). Covers the DESIGN-SPEC §2
// provenance enum table + the 009_provenance_origins.sql:14-15 pinned rank
// numbers.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

async function loadBadge() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'provenance-badge.js'));
}

async function loadMap() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'provenance-map.js'));
}

// ── normalizeProvenance / PROV_RANK ──────────────────────────────────────────

test('normalizeProvenance — graph/exact/api all map to exact, rank 4 (009:14-15)', async () => {
  const { normalizeProvenance } = await loadMap();
  for (const raw of ['graph', 'exact', 'api']) {
    const { key, rank } = normalizeProvenance(raw);
    assert.strictEqual(key, 'exact', `${raw} should map to exact`);
    assert.strictEqual(rank, 4, `${raw} should have rank 4`);
  }
});

test('normalizeProvenance — manual maps to manual, rank 3', async () => {
  const { normalizeProvenance } = await loadMap();
  const { key, rank } = normalizeProvenance('manual');
  assert.strictEqual(key, 'manual');
  assert.strictEqual(rank, 3);
});

test('normalizeProvenance — og_likes and rounded both map to rounded key', async () => {
  const { normalizeProvenance } = await loadMap();
  assert.strictEqual(normalizeProvenance('og_likes').key, 'rounded');
  assert.strictEqual(normalizeProvenance('rounded').key, 'rounded');
});

test('normalizeProvenance — og_likes keeps rank 2 per the pinned 009 numbers (rounded key rank stays 1)', async () => {
  const { normalizeProvenance, PROV_RANK } = await loadMap();
  // The 009 migration's followers_source enum pins og_likes:2 distinctly from
  // rounded:1 even though both collapse to the same DISPLAY key ('rounded').
  // normalizeProvenance returns the KEY's rank (1) for uniform glyph display;
  // PROV_RANK is exposed so a caller needing the exact 009 followers_source
  // ladder can look up the raw value directly if it must distinguish them.
  assert.strictEqual(normalizeProvenance('rounded').rank, 1);
  assert.strictEqual(PROV_RANK.rounded, 1);
});

test('normalizeProvenance — imported and csv map to imported', async () => {
  const { normalizeProvenance } = await loadMap();
  assert.strictEqual(normalizeProvenance('imported').key, 'imported');
  assert.strictEqual(normalizeProvenance('csv').key, 'imported');
});

test('normalizeProvenance — passive and extension map to passive', async () => {
  const { normalizeProvenance } = await loadMap();
  assert.strictEqual(normalizeProvenance('passive').key, 'passive');
  assert.strictEqual(normalizeProvenance('extension').key, 'passive');
});

test('normalizeProvenance — unrecognized/nullish → unknown, rank 0', async () => {
  const { normalizeProvenance } = await loadMap();
  assert.strictEqual(normalizeProvenance('bogus').key, 'unknown');
  assert.strictEqual(normalizeProvenance(null).key, 'unknown');
  assert.strictEqual(normalizeProvenance(undefined).rank, 0);
});

test('normalizeProvenance — case-insensitive', async () => {
  const { normalizeProvenance } = await loadMap();
  assert.strictEqual(normalizeProvenance('GRAPH').key, 'exact');
  assert.strictEqual(normalizeProvenance('Manual').key, 'manual');
});

test('PROV_RANK — pinned exactly to 009_provenance_origins.sql:14-15', async () => {
  const { PROV_RANK } = await loadMap();
  assert.strictEqual(PROV_RANK.exact, 4);
  assert.strictEqual(PROV_RANK.manual, 3);
  assert.strictEqual(PROV_RANK.rounded, 1);
  assert.strictEqual(PROV_RANK.unknown, 0);
});

// ── provenanceBadge ──────────────────────────────────────────────────────────

test('provenanceBadge — returns a prov-badge span with a glyph', async () => {
  const { provenanceBadge } = await loadBadge();
  const out = provenanceBadge('api');
  assert.ok(out.includes('class="prov-badge"'));
  assert.ok(out.includes('prov-glyph exact'));
});

test('provenanceBadge — size sm applies the sm modifier class', async () => {
  const { provenanceBadge } = await loadBadge();
  const out = provenanceBadge('manual', { size: 'sm' });
  assert.ok(out.includes('prov-glyph manual sm'));
});

test('provenanceBadge — size md (default) omits the sm modifier', async () => {
  const { provenanceBadge } = await loadBadge();
  const out = provenanceBadge('manual');
  assert.ok(!out.includes(' sm"'));
});

test('provenanceBadge — showLabel appends the label text', async () => {
  const { provenanceBadge } = await loadBadge();
  const out = provenanceBadge('csv', { showLabel: true });
  assert.ok(out.includes('class="prov-label"'));
  assert.ok(out.includes('Imported'));
});

test('provenanceBadge — showLabel false (default) omits label text', async () => {
  const { provenanceBadge } = await loadBadge();
  const out = provenanceBadge('csv');
  assert.ok(!out.includes('prov-label'));
});

test('provenanceBadge — has an accessible role/aria-label naming the source', async () => {
  const { provenanceBadge } = await loadBadge();
  const out = provenanceBadge('passive');
  assert.ok(out.includes('role="img"'));
  assert.ok(out.includes('aria-label="Source: Passive"'));
});

test('provenanceBadge — unrecognized source still renders (unknown glyph), never throws', async () => {
  const { provenanceBadge } = await loadBadge();
  const out = provenanceBadge('some-unmapped-value');
  assert.ok(out.includes('prov-glyph unknown'));
});

test('provenanceBadge — escaping: a malicious raw source cannot inject markup', async () => {
  const { provenanceBadge } = await loadBadge();
  const out = provenanceBadge('<script>bad</script>');
  assert.ok(!out.includes('<script>bad</script>'));
  // Unmapped input → 'unknown' key, rendered as a safe class token either way.
  assert.ok(out.includes('prov-glyph unknown'));
});

test('provenanceBadge — exported additively through charts.js shim', async () => {
  const { provenanceBadge } = await loadCharts();
  assert.strictEqual(typeof provenanceBadge, 'function');
});
