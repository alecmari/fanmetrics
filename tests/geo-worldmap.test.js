'use strict';

// U3 world-map V2 — generator + generated-module sanity (DESIGN-V2 §4).
//
// Two suites:
//
//   1. Generator unit test (scripts/gen-world-paths.mjs) against a FROZEN
//      mini-topology fixture: exercises the pure TopoJSON decode + equirectangular
//      projection helpers WITHOUT any network or filesystem access. Asserts the
//      delta-decode, the transform (quantized int → lon/lat), the equirectangular
//      math against the fixed 760×388 viewBox, the NEGATIVE-arc-index reversal, and
//      MultiPolygon → multiple <path>s sharing one data-name + alias application.
//
//   2. Generated-module sanity test (renderer/social/components/geo-world-paths.js):
//      ≥150 unique named countries, GEO_VIEWBOX unchanged ('0 0 760 388'), every
//      emitted <path> matches the EXACT consumer regex in release-detail/view.js
//      (self-closing, data-name attr, no pre-set class) and its `d` starts with M,
//      and the spec's high-traffic markets (US/UK/South Korea/Russia/Czechia/Turkey)
//      are present so enrichGeoPaths can color them.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SCRIPT = 'file://' + path.resolve(__dirname, '..', 'scripts', 'gen-world-paths.mjs');
const MODULE = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'geo-world-paths.js');

// ── Frozen mini-topology fixture ─────────────────────────────────────────────
// A two-country topology with a SHARED border arc reused (forward in Alpha,
// reversed in Beta) so the negative-index reversal path is exercised, plus a
// MultiPolygon country (Gamma) with two disjoint polygons.
//
// transform: scale [10, 5], translate [-180, -85]. So a quantized point (qx,qy)
// decodes to lon = qx*10 - 180, lat = qy*5 - 85.
//
// Projection (helpers): x = (lon+180)*(760/360), y = (85-lat)*(388/170).
//   With this transform: lon+180 = qx*10  → x = qx*10*(760/360) = qx*(7600/360).
//   85-lat = 85-(qy*5-85) = 170 - qy*5    → y = (170-qy*5)*(388/170).
//
// Arcs (each a delta-encoded list; first point absolute in quantized space):
//   arc0: [[2,2],[1,0],[0,1]]  → quantized pts (2,2),(3,2),(3,3)
//   arc1: [[3,3],[1,0]]        → quantized pts (3,3),(4,3)   (the shared border)
//   arc2: [[4,3],[0,-1],[-2,0]]→ quantized pts (4,3),(4,2),(2,2)
//   arc3: [[10,10],[1,0],[0,1],[-1,0]] → square-ish for Gamma poly A
//   arc4: [[20,10],[1,0],[0,1],[-1,0]] → square-ish for Gamma poly B
const MINI_TOPOLOGY = Object.freeze({
  type: 'Topology',
  transform: { scale: [10, 5], translate: [-180, -85] },
  arcs: [
    [[2, 2], [1, 0], [0, 1]],            // arc0
    [[3, 3], [1, 0]],                    // arc1 (shared border)
    [[4, 3], [0, -1], [-2, 0]],          // arc2
    [[10, 10], [1, 0], [0, 1], [-1, 0]], // arc3
    [[20, 10], [1, 0], [0, 1], [-1, 0]], // arc4
  ],
  objects: {
    countries: {
      type: 'GeometryCollection',
      geometries: [
        // Alpha: a Polygon walking arc0 → arc1 (forward) → arc2.
        { type: 'Polygon', arcs: [[0, 1, 2]], properties: { name: 'Alphaland' } },
        // Beta: a Polygon reusing arc1 REVERSED (index ~1 === -2) plus arc2.
        { type: 'Polygon', arcs: [[-2, 2]], properties: { name: 'United States of America' } },
        // Gamma: a MultiPolygon with two disjoint squares (arc3, arc4).
        { type: 'MultiPolygon', arcs: [[[3]], [[4]]], properties: { name: 'Gammaland' } },
      ],
    },
  },
});

async function loadScript() { return import(SCRIPT); }
async function loadModule() { return import(MODULE); }

test('projection helpers map lon/lat into the fixed 760×388 viewBox', async () => {
  const { projectLon, projectLat } = await loadScript();
  // lon -180 → x 0; lon 180 → x 760; lon 0 → x 380.
  assert.equal(projectLon(-180), 0);
  assert.equal(projectLon(180), 760);
  assert.equal(projectLon(0), 380);
  // lat 85 → y 0; lat -85 → y 388; lat 0 → y 194.
  assert.equal(projectLat(85), 0);
  assert.equal(projectLat(-85), 388);
  assert.equal(projectLat(0), 194);
  // Latitude beyond ±85 is clamped so nothing projects outside the box.
  assert.equal(projectLat(90), projectLat(85));
  assert.equal(projectLat(-90), projectLat(-85));
});

test('makeArcDecoder delta-decodes + applies the transform to real lon/lat', async () => {
  const { makeArcDecoder } = await loadScript();
  const decode = makeArcDecoder(MINI_TOPOLOGY);
  // arc0 quantized pts (2,2),(3,2),(3,3) → lon = q*10-180, lat = q*5-85.
  const a0 = decode(0);
  assert.deepEqual(a0, [
    [2 * 10 - 180, 2 * 5 - 85], // (-160, -75)
    [3 * 10 - 180, 2 * 5 - 85], // (-150, -75)
    [3 * 10 - 180, 3 * 5 - 85], // (-150, -70)
  ]);
});

test('negative arc index decodes the same arc REVERSED', async () => {
  const { makeArcDecoder } = await loadScript();
  const decode = makeArcDecoder(MINI_TOPOLOGY);
  const fwd = decode(1);           // arc1 forward
  const rev = decode(-2);          // ~(-2) === 1 → arc1 reversed
  assert.deepEqual(rev, fwd.slice().reverse());
  // And it must be a distinct array (reversing must not mutate the cached forward).
  const fwdAgain = decode(1);
  assert.deepEqual(fwdAgain, fwd, 'forward arc cache must not be mutated by reversal');
});

test('decodeRing stitches arcs dropping the duplicated joint point', async () => {
  const { makeArcDecoder, decodeRing } = await loadScript();
  const decode = makeArcDecoder(MINI_TOPOLOGY);
  // Ring [0,1,2]: arc0 (3 pts) + arc1 (2 pts, drop 1 joint) + arc2 (3 pts, drop 1).
  const ring = decodeRing([0, 1, 2], decode);
  assert.equal(ring.length, 3 + (2 - 1) + (3 - 1)); // 3 + 1 + 2 = 6
});

test('generate(): Polygon → one path, MultiPolygon → one path per polygon (shared data-name), alias applied', async () => {
  const { generate } = await loadScript();
  const { paths } = generate(MINI_TOPOLOGY);
  // Alpha (Polygon) → 1 path; Beta (Polygon, alias→United States) → 1 path;
  // Gamma (MultiPolygon, 2 polys) → 2 paths.
  assert.equal(paths.length, 4);
  const gamma = paths.filter((p) => /data-name="Gammaland"/.test(p));
  assert.equal(gamma.length, 2, 'MultiPolygon emits one path per polygon');
  // Alias: "United States of America" → "United States" on the data-name.
  assert.ok(paths.some((p) => /data-name="United States"/.test(p)), 'alias table applied to data-name');
  assert.ok(!paths.some((p) => /United States of America/.test(p)), 'raw NE name must not survive');
  // Every emitted path is self-closing, has data-name, no pre-set class, d starts with M.
  for (const p of paths) {
    assert.match(p, /^<path data-name="[^"]+" d="M[^"]*"\/>$/, `bad path shape: ${p}`);
    assert.ok(!/class=/.test(p), 'generated paths must carry no class (enrichGeoPaths adds it)');
  }
});

test('generate(): projected coordinates round to 1 decimal and lie inside the viewBox', async () => {
  const { generate } = await loadScript();
  const { paths } = generate(MINI_TOPOLOGY);
  for (const p of paths) {
    const d = p.match(/ d="([^"]*)"/)[1];
    const coords = d.replace(/[MLZ]/g, ' ').trim().split(/\s+/).filter(Boolean).map(Number);
    for (const n of coords) {
      assert.ok(Number.isFinite(n), 'coordinate must be finite');
      // 1-decimal rounding: value*10 is (near) integer.
      assert.ok(Math.abs(n * 10 - Math.round(n * 10)) < 1e-9, `coord ${n} not 1-decimal`);
    }
    // Pair up x,y and bound-check against the 760×388 box (small epsilon).
    for (let i = 0; i + 1 < coords.length; i += 2) {
      assert.ok(coords[i] >= -0.05 && coords[i] <= 760.05, `x ${coords[i]} out of box`);
      assert.ok(coords[i + 1] >= -0.05 && coords[i + 1] <= 388.05, `y ${coords[i + 1]} out of box`);
    }
  }
});

test('applyAlias maps the spec-required Natural-Earth name variants', async () => {
  const { applyAlias } = await loadScript();
  assert.equal(applyAlias('United States of America'), 'United States');
  assert.equal(applyAlias('Russian Federation'), 'Russia');
  assert.equal(applyAlias('Türkiye'), 'Turkey');
  assert.equal(applyAlias('Czech Rep.'), 'Czechia');
  // Pass-through for an unaliased name.
  assert.equal(applyAlias('Brazil'), 'Brazil');
});

// ── Generated-module sanity ──────────────────────────────────────────────────

test('GEO_VIEWBOX is unchanged (0 0 760 388)', async () => {
  const { GEO_VIEWBOX } = await loadModule();
  assert.equal(GEO_VIEWBOX, '0 0 760 388');
});

test('GEO_WORLD_PATHS: ≥150 unique named countries, every path matches the consumer regex with d starting M', async () => {
  const { GEO_WORLD_PATHS } = await loadModule();
  const paths = GEO_WORLD_PATHS.split('\n').filter(Boolean);
  assert.ok(paths.length >= 150, `expected ≥150 paths, got ${paths.length}`);

  // EXACT consumer regex from screens/release-detail/view.js (enrichGeoPaths).
  const consumerRe = /<path ([^>]*data-name="([^"]*)"[^>]*)\/>/;
  const names = new Set();
  for (const p of paths) {
    const m = p.match(consumerRe);
    assert.ok(m && m[0] === p, `path does not match the consumer regex exactly: ${p.slice(0, 80)}`);
    // The `d` must start with M (a valid moveto-led subpath).
    const d = p.match(/ d="([^"]*)"/);
    assert.ok(d && /^M/.test(d[1]), `path d must start with M: ${p.slice(0, 80)}`);
    // No pre-set class — enrichGeoPaths injects the choropleth class itself.
    assert.ok(!/class=/.test(p), `generated path must not carry a class: ${p.slice(0, 80)}`);
    names.add(m[2]);
  }
  assert.ok(names.size >= 150, `expected ≥150 unique country names, got ${names.size}`);
});

test('GEO_WORLD_PATHS: spec high-traffic markets are present (so enrichGeoPaths can color them)', async () => {
  const { GEO_WORLD_PATHS } = await loadModule();
  const names = new Set(
    GEO_WORLD_PATHS.split('\n').filter(Boolean).map((p) => p.match(/data-name="([^"]*)"/)[1])
  );
  for (const market of ['United States', 'United Kingdom', 'South Korea', 'Russia', 'Czechia', 'Turkey', 'Canada', 'Australia', 'Brazil', 'Japan']) {
    assert.ok(names.has(market), `expected market "${market}" in emitted paths`);
  }
});

test('GEO_WORLD_PATHS: enrichGeoPaths-style replace injects class + click affordances for a matched country', async () => {
  const { GEO_WORLD_PATHS } = await loadModule();
  // Mirror the real enrichGeoPaths replacement to prove the emitted format works
  // end-to-end with the consumer (class/data-has/data-action/data-country added,
  // original attrs preserved).
  const consumerRe = /<path ([^>]*data-name="([^"]*)"[^>]*)\/>/g;
  const out = GEO_WORLD_PATHS.replace(consumerRe, (match, attrs, name) => {
    if (name.toLowerCase() !== 'united states') return match;
    return `<path ${attrs} class="geo-1 sel" data-has="1" data-action="geo-country" data-country="${name}"/>`;
  });
  assert.match(out, /data-name="United States"[^>]*class="geo-1 sel"[^>]*data-has="1"[^>]*data-action="geo-country"/);
});
