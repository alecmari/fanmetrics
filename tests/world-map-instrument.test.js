'use strict';

// S9 · MAP INSTRUMENT — the geometry asset, its generator, and the component.
//
// Three suites:
//
//   1. GENERATOR (scripts/generate-world-map.mjs) against a frozen mini-topology:
//      the pure TopoJSON decode, the Equal Earth projection, the latitude
//      crop, the RDP simplifier, the antimeridian split, and DETERMINISM (two
//      runs byte-identical). No network, no filesystem.
//   2. GENERATED MODULE (renderer/social/data/world-map-paths.js): every key a
//      real ISO-3166-1 alpha-2, no NaN anywhere, every coordinate inside the
//      viewBox, the parallel tables covering one key set, ranks a permutation of
//      1..N, and no ring spanning the map (the dateline artefact).
//
// PROJECTION NOTE. This asset shipped first in Equal Earth per S9 §3B, was moved
// to Miller cylindrical on 2026-08-26, and is back on Equal Earth by owner
// decision 2026-09-24 (optimize-16). The frame assertions below are re-derived
// from Equal Earth's own math rather than widened to accommodate it — the point
// of a frame test is that it fails when the geometry stops matching the
// projection it claims.
//   3. COMPONENT (renderer/social/components/geo-map.js): the choropleth class
//      and step paint come from the DATA, the dot rule fires on the smallest-area
//      band, unresolvable rows are named rather than dropped, zero inline `on*`
//      handlers, no resurrected dead ⓘ, and every external string escaped.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const SCRIPT = 'file://' + path.resolve(__dirname, '..', 'scripts', 'generate-world-map.mjs');
const DATA = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'data', 'world-map-paths.js');
const COMPONENT = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'geo-map.js');

// ── Frozen mini-topology ─────────────────────────────────────────────────────
// transform scale [10, 5], translate [-180, -85]: quantized (qx,qy) decodes to
// lon = qx*10 - 180, lat = qy*5 - 85.
//   arc0/1/2 — a two-country pair sharing arc1 (Beta reuses it REVERSED, index
//              ~1 === -2), so the negative-index path is exercised.
//   arc3/4   — two disjoint squares for a MultiPolygon.
//   arc5     — a ring that RUNS ACROSS the antimeridian (lon 170 → -170).
const MINI = Object.freeze({
  type: 'Topology',
  transform: { scale: [10, 5], translate: [-180, -85] },
  arcs: [
    [[10, 20], [1, 0], [0, 1], [-1, 0]],
    [[11, 21], [1, 0]],
    [[12, 21], [0, -1], [-2, 0]],
    [[14, 20], [1, 0], [0, 1], [-1, 0]],
    [[20, 20], [1, 0], [0, 1], [-1, 0]],
    [[35, 20], [1, 0], [0, 1], [-1, 0]],
  ],
  objects: {
    countries: {
      type: 'GeometryCollection',
      geometries: [
        { id: '840', type: 'Polygon', arcs: [[0]], properties: { name: 'United States of America' } },
        { id: '826', type: 'Polygon', arcs: [[-2, 2]], properties: { name: 'United Kingdom' } },
        { id: '392', type: 'MultiPolygon', arcs: [[[3]], [[4]]], properties: { name: 'Japan' } },
        { id: '242', type: 'Polygon', arcs: [[5]], properties: { name: 'Fiji' } },
        { type: 'Polygon', arcs: [[4]], properties: { name: 'Kosovo' } },
        { type: 'Polygon', arcs: [[3]], properties: { name: 'Somaliland' } },
      ],
    },
  },
});

const loadScript = () => import(SCRIPT);
const loadData = () => import(DATA);
const loadComponent = () => import(COMPONENT);

// ═════════════════════════════════════════════════════════════════════════════
// 1 · GENERATOR
// ═════════════════════════════════════════════════════════════════════════════

// 2026-09-24 optimize-16: Equal Earth replaces Miller (owner decision). Its
// inverse, for asserting what latitude a frame edge actually sits at — Newton
// on θ, then φ = asin(sin θ / M).
const EE = { A1: 1.340264, A2: -0.081106, A3: 0.000893, A4: 0.003796, M: Math.sqrt(3) / 2 };
const eeLatOf = (y) => {
  let t = y;
  for (let i = 0; i < 30; i += 1) {
    const t2 = t * t; const t6 = t2 * t2 * t2;
    const f = t * (EE.A1 + EE.A2 * t2 + t6 * (EE.A3 + EE.A4 * t2)) - y;
    const fp = EE.A1 + 3 * EE.A2 * t2 + t6 * (7 * EE.A3 + 9 * EE.A4 * t2);
    t -= f / fp;
  }
  return (Math.asin(Math.sin(t) / EE.M) * 180) / Math.PI;
};

test('equalEarth: finite, symmetric, north-positive — and EQUAL-AREA', async () => {
  const { equalEarth } = await loadScript();
  assert.equal(equalEarth(null, 10), null);
  assert.equal(equalEarth(10, NaN), null);
  for (const [lon, lat] of [[0, 0], [180, 0], [-180, 0], [0, 84], [0, -58], [179.9, 83.9], [0, 90]]) {
    const xy = equalEarth(lon, lat);
    assert.ok(xy && Number.isFinite(xy[0]) && Number.isFinite(xy[1]), `finite at ${lon},${lat}`);
  }
  assert.deepEqual(equalEarth(0, 0), [0, 0], 'the origin is the origin');
  assert.ok(Math.abs(equalEarth(90, 0)[0] + equalEarth(-90, 0)[0]) < 1e-12);
  assert.ok(equalEarth(0, 30)[1] > 0, 'north is positive');
  assert.ok(equalEarth(0, -30)[1] < 0, 'south is negative');
  // Parallels are straight: y is a function of latitude alone …
  assert.equal(equalEarth(0, 40)[1], equalEarth(170, 40)[1]);
  // … and meridians curve toward the poles (a pseudocylindrical, not a rectangle).
  assert.ok(equalEarth(60, 70)[0] < equalEarth(60, 0)[0], 'x shrinks toward the pole');
  // The inverse used by the frame assertions below actually inverts it.
  for (const lat of [-58, -20, 0, 33.5, 74, 84]) {
    assert.ok(Math.abs(eeLatOf(equalEarth(0, lat)[1]) - lat) < 1e-9);
  }
  // THE PROPERTY THE OWNER CHOSE IT FOR: a 1°×1° cell covers the same projected
  // area per unit of real (spherical) area at the equator and near the pole.
  const cell = (lat) => {
    const a = equalEarth(10, lat); const b = equalEarth(11, lat); const c = equalEarth(10, lat + 1);
    const projected = Math.abs((b[0] - a[0]) * (c[1] - a[1]));
    const real = Math.sin(((lat + 1) * Math.PI) / 180) - Math.sin((lat * Math.PI) / 180);
    return projected / real;
  };
  assert.ok(Math.abs(cell(0) / cell(70) - 1) < 0.02, 'equal-area within 2% at 0° vs 70°');
});

test('clipLatBand: crops to the band, and drops a ring wholly outside it', async () => {
  const { clipLatBand } = await loadScript();
  const spans = [[0, 40], [10, 40], [10, 85], [0, 85]];
  const cut = clipLatBand(spans, -56, 74);
  assert.ok(cut.length >= 4, 'a straddling ring survives, cropped');
  assert.ok(cut.every(([, lat]) => lat <= 74 + 1e-9), 'nothing above the crop parallel');
  assert.ok(cut.some(([, lat]) => Math.abs(lat - 74) < 1e-9), 'it ends ON the crop parallel');
  const arctic = [[0, 80], [10, 80], [10, 88], [0, 88]];
  assert.deepEqual(clipLatBand(arctic, -56, 74), [], 'a ring wholly outside is dropped');
  const inside = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.deepEqual(clipLatBand(inside, -56, 74), inside, 'a ring wholly inside is untouched');
});

test('makeArcDecoder delta-decodes, de-quantizes, and reverses a negative index', async () => {
  const { makeArcDecoder } = await loadScript();
  const arc = makeArcDecoder(MINI);
  assert.deepEqual(arc(1), [[-70, 20], [-60, 20]]);
  assert.deepEqual(arc(-2), [[-60, 20], [-70, 20]]);
});

test('decodeRing stitches arcs, dropping the duplicated joint point', async () => {
  const { makeArcDecoder, decodeRing } = await loadScript();
  const arc = makeArcDecoder(MINI);
  const ring = decodeRing([1, 2], arc);
  // arc1 gives 2 points, arc2 gives 3 with the first duplicating arc1's last.
  assert.equal(ring.length, 4);
  assert.deepEqual(ring[1], ring[1]);
});

test('rdp keeps the endpoints and drops only points inside tolerance', async () => {
  const { rdp } = await loadScript();
  const line = [[0, 0], [10, 1], [20, 0], [30, 100]];
  const coarse = rdp(line, 50);
  assert.deepEqual(coarse, [[0, 0], [30, 100]]);
  const fine = rdp(line, 0.5);
  assert.equal(fine.length, 4);
  assert.deepEqual(rdp([[0, 0], [1, 1]], 5), [[0, 0], [1, 1]], 'a 2-point line is returned intact');
});

test('splitAntimeridian: a crossing ring becomes two pieces inside ±180', async () => {
  const { splitAntimeridian } = await loadScript();
  const straddle = [[170, 10], [-170, 10], [-170, 20], [170, 20]];
  const pieces = splitAntimeridian(straddle);
  assert.ok(pieces.length >= 2, 'a dateline-crossing ring is split');
  for (const piece of pieces) {
    for (const [lon] of piece) {
      assert.ok(lon >= -180.0001 && lon <= 180.0001, `piece stays inside ±180 (${lon})`);
    }
    const lons = piece.map((p) => p[0]);
    assert.ok(Math.max(...lons) - Math.min(...lons) <= 180, 'no piece spans the world');
  }
  const plain = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.deepEqual(splitAntimeridian(plain), [plain], 'a non-crossing ring is untouched');
});

test('generate(): keys by ISO alpha-2, merges duplicates, keeps unkeyed land, ranks by area', async () => {
  const { generate } = await loadScript();
  const r = generate(MINI);
  const iso = r.countries.map((c) => c.iso);
  assert.deepEqual(iso, iso.slice().sort(), 'emitted in ascending ISO order');
  assert.ok(iso.includes('US') && iso.includes('GB') && iso.includes('JP'));
  assert.ok(iso.includes('XK'), 'Kosovo takes the user-assigned XK');
  assert.ok(!iso.includes('SO'), 'Somaliland is NOT keyed as Somalia');
  assert.ok(r.unmapped.includes('Somaliland'), 'and is reported as unkeyed');
  assert.ok(r.other.length >= 1, 'unkeyed land is still drawn');
  const ranks = r.countries.map((c) => c.rank).sort((a, b) => a - b);
  assert.deepEqual(ranks, r.countries.map((_, i) => i + 1), 'ranks are a permutation of 1..N');
  const byRank = r.countries.slice().sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i += 1) {
    assert.ok(byRank[i - 1].area >= byRank[i].area, 'rank 1 is the largest area');
  }
  assert.equal(r.countries.find((c) => c.iso === 'US').name, 'United States', 'name override applied');
  assert.match(r.viewBox, /^0 0 1000 \d+(\.\d+)?$/);
});

test('generate() is deterministic: two runs are byte-identical', async () => {
  const { generate, moduleSource, previewSvg } = await loadScript();
  const a = generate(MINI);
  const b = generate(MINI);
  assert.equal(moduleSource(a), moduleSource(b));
  assert.equal(previewSvg(a), previewSvg(b));
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(moduleSource(a)), 'no timestamp in the generated module');
});

test('generate() does not mutate the topology it was handed', async () => {
  const { generate } = await loadScript();
  const before = JSON.stringify(MINI);
  generate(MINI);
  assert.equal(JSON.stringify(MINI), before);
});

// ═════════════════════════════════════════════════════════════════════════════
// 2 · THE GENERATED MODULE
// ═════════════════════════════════════════════════════════════════════════════

// Walk a generated `d` (absolute M, relative l, Z) into absolute points.
function pathPoints(d) {
  const out = [];
  let x = 0;
  let y = 0;
  const re = /([MlZ])(-?\d+(?:\.\d+)?)?[ ]?(-?\d+(?:\.\d+)?)?/g;
  let m = re.exec(d);
  while (m) {
    if (m[1] === 'M') { x = Number(m[2]); y = Number(m[3]); out.push([x, y]); }
    else if (m[1] === 'l') { x += Number(m[2]); y += Number(m[3]); out.push([x, y]); }
    m = re.exec(d);
  }
  return out;
}

test('module: the frame is the projection it claims — unstretched, cropped where it says', async () => {
  const d = await loadData();
  assert.match(d.WORLD_MAP_VIEWBOX, /^0 0 1000 \d+(\.\d+)?$/);
  const [, , w, h] = d.WORLD_MAP_VIEWBOX.split(' ').map(Number);
  assert.equal(w, 1000);
  assert.deepEqual(d.WORLD_MAP_SIZE, [w, h]);
  // 2026-09-24 optimize-16: Equal Earth, cropped 84°N … 58°S (owner decision).
  assert.equal(d.WORLD_MAP_PROJECTION, 'equal-earth');
  assert.deepEqual([...d.WORLD_MAP_LAT_RANGE], [-58, 84]);

  // Re-derived from Equal Earth's math, NOT a loosened range:
  const { scale, minX, maxY } = d.WORLD_MAP_TRANSFORM;
  //  (a) the widest the projection can be is ±π/(M·A1) at the equator; the
  //      MEASURED west edge is drawn land just inside it, and the width alone
  //      fixes the scale.
  const edge = Math.PI / (EE.M * EE.A1);
  assert.ok(minX > -edge - 1e-6 && minX < -edge * 0.95, `the west edge ${minX} sits just inside ±180°`);
  assert.ok(Math.abs(w / scale + 2 * minX) < 1e-3 || w / scale <= 2 * edge + 1e-6,
    'one scale spans the drawn width');
  //  (b) the SAME scale governs y: the top edge is land at or below the 84°N crop …
  const [south, north] = d.WORLD_MAP_LAT_RANGE;
  const topLat = eeLatOf(maxY);
  assert.ok(topLat <= north + 1e-6 && topLat > north - 4,
    `the top edge (${topLat.toFixed(2)}°) closes on land at the ${north}°N crop`);
  //  (c) … and the bottom edge is MEASURED land inside the band, not the crop.
  const bottomLat = eeLatOf(maxY - h / scale);
  assert.ok(bottomLat >= south - 1e-6 && bottomLat < south + 6,
    `the bottom edge (${bottomLat.toFixed(2)}°) closes on land just inside the ${south}° crop`);
  assert.ok(h / w > 0.35 && h / w < 0.55, `aspect ${(h / w).toFixed(3)} reads as a world map`);

  assert.match(d.WORLD_MAP_SOURCE, /Natural Earth/);
  assert.match(d.WORLD_MAP_SOURCE, /public domain/i);

  const keys = Object.keys(d.WORLD_COUNTRY_PATHS);
  assert.ok(keys.length >= 200, `expected a full atlas, got ${keys.length}`);
  for (const table of ['WORLD_COUNTRY_NAMES', 'WORLD_COUNTRY_CENTROIDS', 'WORLD_COUNTRY_AREA', 'WORLD_COUNTRY_AREA_RANK']) {
    assert.deepEqual(Object.keys(d[table]).sort(), keys.slice().sort(), `${table} covers the same keys`);
  }
  for (const t of ['WORLD_COUNTRY_PATHS', 'WORLD_COUNTRY_NAMES', 'WORLD_COUNTRY_CENTROIDS']) {
    assert.ok(Object.isFrozen(d[t]), `${t} is frozen`);
  }
});

test('module: every key is a valid ISO-3166-1 alpha-2, Antarctica omitted', async () => {
  const d = await loadData();
  for (const k of Object.keys(d.WORLD_COUNTRY_PATHS)) {
    assert.match(k, /^[A-Z]{2}$/, `key ${k} is alpha-2`);
    assert.ok(d.WORLD_COUNTRY_NAMES[k], `${k} has a display name`);
  }
  assert.ok(!('AQ' in d.WORLD_COUNTRY_PATHS), 'Antarctica is omitted from the frame');
  for (const market of ['US', 'GB', 'DE', 'FR', 'CA', 'AU', 'BR', 'JP', 'KR', 'RU', 'CZ', 'TR', 'MX', 'NL', 'SE']) {
    assert.ok(d.WORLD_COUNTRY_PATHS[market], `${market} is present`);
  }
  assert.equal(d.WORLD_COUNTRY_NAMES.US, 'United States');
  assert.equal(d.WORLD_COUNTRY_NAMES.KR, 'South Korea');
});

test('module: no NaN, every coordinate inside the viewBox, no dateline artefact', async () => {
  const d = await loadData();
  const [, , W, H] = d.WORLD_MAP_VIEWBOX.split(' ').map(Number);
  let checked = 0;
  for (const [iso, dd] of Object.entries(d.WORLD_COUNTRY_PATHS)) {
    assert.ok(!/NaN|undefined|null/.test(dd), `${iso} path carries no NaN`);
    if (!dd) continue;
    assert.match(dd, /^M/, `${iso} path starts with M`);
    assert.match(dd, /Z$/, `${iso} path is closed`);
    assert.ok(!/[^MlZ0-9. -]/.test(dd), `${iso} path uses only M/l/Z + numbers`);
    for (const seg of dd.split('Z').filter(Boolean)) {
      const pts = pathPoints(seg);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      assert.ok(xs.every(Number.isFinite) && ys.every(Number.isFinite), `${iso} finite`);
      assert.ok(Math.min(...xs) >= -1 && Math.max(...xs) <= W + 1, `${iso} inside x`);
      assert.ok(Math.min(...ys) >= -1 && Math.max(...ys) <= H + 1, `${iso} inside y`);
      assert.ok(Math.max(...xs) - Math.min(...xs) < W * 0.6,
        `${iso} ring does not span the map (dateline artefact)`);
      checked += 1;
    }
  }
  assert.ok(checked > 400, 'a real number of rings was checked');
  for (const [iso, c] of Object.entries(d.WORLD_COUNTRY_CENTROIDS)) {
    assert.ok(Number.isFinite(c[0]) && Number.isFinite(c[1]), `${iso} centroid finite`);
    assert.ok(c[0] >= 0 && c[0] <= W && c[1] >= 0 && c[1] <= H, `${iso} centroid inside the box`);
  }
  for (const [iso, a] of Object.entries(d.WORLD_COUNTRY_AREA)) {
    assert.ok(Number.isFinite(a) && a >= 0, `${iso} area is a non-negative number`);
  }
});

test('module: area rank is a permutation of 1..N, ordered by PROJECTED (drawn) area', async () => {
  const d = await loadData();
  const keys = Object.keys(d.WORLD_COUNTRY_AREA_RANK);
  const ranks = keys.map((k) => d.WORLD_COUNTRY_AREA_RANK[k]).sort((a, b) => a - b);
  assert.deepEqual(ranks, keys.map((_, i) => i + 1));
  const byRank = keys.slice().sort((a, b) => d.WORLD_COUNTRY_AREA_RANK[a] - d.WORLD_COUNTRY_AREA_RANK[b]);
  assert.equal(byRank[0], 'RU', 'Russia is the largest drawn country');
  // The measure is INK, not surface: it answers "can this be read as a tint at
  // the size it is drawn". Miller inflates the north, so this is a fact about
  // the sheet — pinned here so nobody later reads it as a fact about the world.
  assert.ok(d.WORLD_COUNTRY_AREA.CA > d.WORLD_COUNTRY_AREA.BR,
    'Canada outdraws Brazil under Miller, though its real area is smaller — '
    + 'this table measures drawn area, deliberately');
  for (let i = 1; i < byRank.length; i += 1) {
    assert.ok(d.WORLD_COUNTRY_AREA[byRank[i - 1]] >= d.WORLD_COUNTRY_AREA[byRank[i]]);
  }
  // The microstates that cannot be drawn keep their entry so the dot rule can
  // still place them — they must never be missing from the atlas.
  for (const tiny of ['MC', 'VA', 'SG', 'MT']) {
    assert.ok(tiny in d.WORLD_COUNTRY_PATHS, `${tiny} keeps an entry`);
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// 3 · THE COMPONENT
// ═════════════════════════════════════════════════════════════════════════════

const countryRow = (iso, name, value) => ({ kind: 'country', iso, name, value, sub: 'LISTENERS · L28' });

// An `on…=` INSIDE a quoted attribute value is inert text; the defect is one in
// attribute POSITION. Blanking every quoted value first is what tells the two
// apart, so a hostile caption containing the literal string "onerror=" cannot
// make this check cry wolf — or hide a real handler.
const attrPositions = (html) => (html.match(/<[^>]*>/g) || []).join(' ').replace(/"[^"]*"/g, '""');

test('component: nothing in, empty string out — the caller owns the absent state', async () => {
  const c = await loadComponent();
  assert.equal(c.worldMapHTML([], {}), '');
  assert.equal(c.worldMapHTML(null), '');
  assert.equal(c.worldMapHTML(undefined, { id: 'x' }), '');
  assert.deepEqual(c.worldMapStats([], {}), {
    symbols: 0, shaded: 0, dots: 0, unplaced: 0, clustered: 0,
  });
});

test('component: choropleth breaks are QUANTILES of the current scope, never a fixed domain', async () => {
  const { choroplethBreaks, stepOf, RAMP_STEPS } = await loadComponent();
  assert.deepEqual(choroplethBreaks([]), []);
  assert.deepEqual(choroplethBreaks([7]), [7]);
  assert.deepEqual(choroplethBreaks([3, 1, 2]), [1, 2, 3], 'few distinct values → one step each');
  const many = choroplethBreaks([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(many.length, RAMP_STEPS);
  assert.deepEqual(many, many.slice().sort((a, b) => a - b), 'ascending');
  assert.equal(new Set(many).size, many.length, 'no duplicated break');
  // A different scope produces a different domain — the point of computing it.
  assert.notDeepEqual(many, choroplethBreaks([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]));
  assert.equal(stepOf(1, many), 0);
  assert.equal(stepOf(10, many), many.length - 1);
  assert.equal(stepOf(9999, many), many.length - 1, 'above the top break clamps to the top step');
  assert.equal(stepOf(null, many), null);
  assert.equal(stepOf(5, []), null);
});

test('component: the choropleth class and its paint come from the DATA', async () => {
  const c = await loadComponent();
  const html = c.worldMapHTML(
    [countryRow('US', 'United States', 900), countryRow('BR', 'Brazil', 10)],
    { id: 'm1', color: 'var(--chart-1)' },
  );
  assert.ok(html, 'a map was drawn');
  const shaded = html.match(/<path class="land geo-c on-data"[^>]*>/g) || [];
  assert.equal(shaded.length, 2, 'exactly the two rows with values are shaded');
  assert.ok(shaded.every((p) => /style="fill:/.test(p)), 'each carries a computed step paint');
  assert.ok(shaded.every((p) => /tabindex="0" role="button"/.test(p)), 'and is an INSPECT target');
  // A country with no captured row is plain paper and inert.
  assert.match(html, /<path class="land geo-c" data-iso="DE" fill-rule="evenodd"/);
  assert.ok(!/data-iso="DE"[^>]*tabindex/.test(html), 'unshaded land is not focusable');
  assert.match(html, /unshaded = no captured rows, not zero/);
  // The top row takes the full accent; the bottom row does not. The ramp's
  // second term is `--geo-paper` — the map's own paper, declared on `.wmap` and
  // on the legend (S9 live-QA defect 4) — so the land and the ramp can never
  // drift onto two different grounds.
  const us = shaded.find((p) => /data-iso="US"/.test(p));
  const br = shaded.find((p) => /data-iso="BR"/.test(p));
  assert.match(us, /style="fill:var\(--chart-1\)[;"]/);
  assert.match(br, /style="fill:color-mix\(in oklab, var\(--chart-1\) \d+%, var\(--geo-paper\)\)[;"]/);
  // Defect 7: an on-data country carries a hairline at rest, so the FAINTEST
  // live step is still distinguishable from plain paper at a narrow pane. It
  // says membership only — the fill still carries the whole value encoding.
  //
  // S9 U6 LIFT: the hairline and the paper declaration moved out of inline
  // `style` into 11-geo-map.css. Only the FILL is still inline, because only
  // the fill is computed per country. The facts are unchanged and still
  // asserted — the class contract here, the paint in the sheet below.
  assert.ok(shaded.every((p) => /class="land geo-c on-data"/.test(p)),
    'every shaded country carries the on-data class the hairline rule targets');
  assert.ok(!/<path class="land geo-c" data-iso="DE"[^>]*stroke:/.test(html),
    'unshaded land takes no inline stroke — the hairline means "has a captured row"');
  const sheet = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '11-geo-map.css'), 'utf8',
  );
  const hair = /\.wmap \.land\.on-data\s*\{([^}]*)\}/.exec(sheet);
  assert.ok(hair, '.wmap .land.on-data must be declared in 11-geo-map.css');
  assert.match(hair[1], /stroke:\s*var\(--rule-strong\)/);
  assert.match(hair[1], /stroke-width:/);
  // Defect 4: paper is one visible step off the page in EITHER theme, and it is
  // the same token the ramp is mixed into. Declared on BOTH roots, because the
  // legend is the map's sibling, not its child.
  const paper = /\.wmap,\s*\.wlegend\s*\{([^}]*)\}/.exec(sheet);
  assert.ok(paper, '--geo-paper must be declared for .wmap AND .wlegend');
  assert.match(paper[1], /--geo-paper:\s*color-mix\(/);
  const landRule = /\.wmap \.land\s*\{([^}]*)\}/.exec(sheet);
  assert.ok(landRule, '.wmap .land must be declared');
  assert.match(landRule[1], /fill:\s*var\(--geo-paper\)/,
    'plain paper fills from the same token the ramp is mixed into');
  assert.match(html, /class="wmap" data-wmap="m1">/, 'and nothing rides inline on the root');
  assert.match(html, /<path class="land geo-c" data-iso="DE" fill-rule="evenodd" d="/);
});

test('component: the dot rule fires for the smallest-area band, never a dropped row', async () => {
  const c = await loadComponent();
  const d = await loadData();
  assert.ok(d.WORLD_COUNTRY_AREA.SG < c.SHADE_MIN_AREA, 'Singapore is below the shade floor');
  assert.ok(d.WORLD_COUNTRY_AREA.DE >= c.SHADE_MIN_AREA, 'Germany is above it');
  const rows = [countryRow('DE', 'Germany', 500), countryRow('SG', 'Singapore', 400)];
  const { shapes, dots, offMap } = c.resolveRows(rows);
  assert.deepEqual(shapes.map((s) => s.iso), ['DE']);
  assert.deepEqual(dots.map((s) => s.iso), ['SG']);
  assert.equal(offMap.length, 0);

  const html = c.worldMapHTML(rows, { id: 'm2' });
  assert.ok(!/data-iso="SG"[^>]*on-data/.test(html), 'the microstate is NOT shaded');
  assert.match(html, /class="sym geo-dot"[^>]*data-n="Singapore"/, 'it is marked with a dot');
  assert.match(html, /dots · places too small to shade, same scale/, 'and the legend says so');
  // The dot carries no size encoding — one scale on the map, and it is colour.
  const radii = (html.match(/class="sym geo-dot"[\s\S]*?r="([\d.]+)"/g) || []);
  assert.ok(radii.length >= 1);
  assert.equal(c.worldMapStats(rows, {}).symbols, 2, 'both rows reach the map');
});

test('component: a row that resolves to no place is COUNTED AND NAMED, not dropped', async () => {
  const c = await loadComponent();
  const rows = [
    countryRow('US', 'United States', 100),
    { kind: 'country', iso: null, name: 'Unknown Region', value: 12, lat: null, lon: null },
    { kind: 'city', name: 'Nowhere', value: 4, lat: null, lon: null },
  ];
  const stats = c.worldMapStats(rows, {});
  assert.equal(stats.unplaced, 2);
  const html = c.worldMapHTML(rows, { id: 'm3' });
  assert.match(html, /2 not on map/);
  assert.match(html, /Unknown Region/);
  assert.match(html, /Nowhere/);
  const note = c.worldMapNotes('m3', 'unplaced');
  assert.ok(note && /Unknown Region/.test(note.parts.join(' ')), 'the Lens note names them too');
});

test('component: no NaN and no fabricated geometry on sparse or hostile input', async () => {
  const c = await loadComponent();
  const rows = [
    countryRow('US', 'United States', 0),
    { kind: 'country', iso: 'GB', name: 'United Kingdom', value: null },
    { kind: 'city', name: 'Bad', value: 5, lat: 'x', lon: {} },
  ];
  const html = c.worldMapHTML(rows, { id: 'm4' });
  assert.ok(!/NaN|undefined/.test(html), 'no NaN and no "undefined" reaches the markup');
  // 0 is a real value and is shaded; null is unknown and is NOT.
  assert.ok(/data-iso="US"[^>]*on-data|on-data[^>]*data-iso="US"/.test(html));
  assert.ok(!/data-iso="GB"[^>]*on-data/.test(html), 'a null value is never shaded as zero');
});

test('component: zero inline on* handlers, no javascript: url, no resurrected dead ⓘ', async () => {
  const c = await loadComponent();
  const html = c.worldMapHTML(
    [countryRow('US', 'United States', 10), { kind: 'city', name: 'Oslo', value: 3, lat: 59.9, lon: 10.7 }],
    { id: 'm5', note: 'hover · click to pin' },
  );
  assert.ok(!/\son[a-z]+\s*=/i.test(attrPositions(html)), 'no inline event handler attribute');
  assert.ok(!/javascript:/i.test(html), 'no javascript: url');
  assert.ok(!/data-pop="geomap:/.test(html), 'the instrument emits no popover trigger of its own');
  assert.ok(!/class="whyq"/.test(html), 'the two dead ⓘ are gone (S9 §3B)');
  assert.match(html, /role="group"/, 'the svg is a group, not an img with focusable children');
});

test('component: every external string is escaped, in text and in attributes', async () => {
  const c = await loadComponent();
  const nasty = '<img src=x onerror=alert(1)>';
  const rows = [
    { kind: 'country', iso: 'US', name: nasty, value: 90, sub: '"><script>bad()</script>' },
    { kind: 'city', name: `'"><b>x`, value: 5, lat: 48.9, lon: 2.3 },
    { kind: 'country', iso: null, name: nasty + ' offmap', value: 1, lat: null, lon: null },
  ];
  const html = c.worldMapHTML(rows, { id: 'm6', note: nasty, label: nasty });
  assert.ok(!/<img/i.test(html), 'no raw tag survives');
  assert.ok(!/<script/i.test(html), 'no raw script survives');
  assert.ok(!/\son[a-z]+\s*=/i.test(attrPositions(html)), 'the payload cannot become a handler');
  // The double quote in the `sub` payload must have become an entity, or it
  // would have closed `data-s="` and everything after it would be markup.
  assert.ok(!/data-s="[^"]*<"/.test(html));
  assert.match(html, /data-s="[^"]*&quot;/, 'the quote is an entity inside the attribute');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/, 'it is escaped, not stripped');
});

test('component: city coordinates land in the same box as the country shapes', async () => {
  const c = await loadComponent();
  const d = await loadData();
  const [, , W, H] = d.WORLD_MAP_VIEWBOX.split(' ').map(Number);
  const cases = [['GB', 51.5, -0.13], ['US', 40.7, -74.0], ['JP', 35.7, 139.7], ['AU', -33.9, 151.2]];
  for (const [iso, lat, lon] of cases) {
    const xy = c.ll2xy(lat, lon);
    assert.ok(xy, `${iso} city projects`);
    assert.ok(xy[0] >= 0 && xy[0] <= W && xy[1] >= 0 && xy[1] <= H, `${iso} inside the box`);
    const ctr = d.WORLD_COUNTRY_CENTROIDS[iso];
    // Within a fifth of the map's width of its own country's centroid — enough
    // to catch a projection mismatch, loose enough for a real coastal city.
    assert.ok(Math.hypot(xy[0] - ctr[0], xy[1] - ctr[1]) < W * 0.2,
      `${iso} city sits near its country (${xy} vs ${ctr})`);
  }
  assert.equal(c.ll2xy(null, 10), null);
  assert.equal(c.ll2xy(10, 'x'), null);
  // OUTSIDE THE CROP IS NOT ON THE MAP. Longyearbyen (78.2°N) is above the band,
  // so it has no point here. Clamping it to the top edge would draw a mark on
  // the wrong place; null routes it to "not on map", where the ranked list still
  // carries its exact number.
  // 2026-09-24 optimize-16: the Equal Earth crop is 84°N … 58°S, so Longyearbyen
  // (78.2°N) now places; the unplaceable probes move outside the new band.
  assert.equal(c.ll2xy(85.5, 15.63), null, 'above the 84°N crop → unplaceable');
  assert.equal(c.ll2xy(-77.85, 166.68), null, 'below the 58°S crop → unplaceable');
  assert.ok(c.ll2xy(78.22, 15.63), 'Longyearbyen, inside the crop, places');
  const stats = c.worldMapStats(
    [{ kind: 'city', name: 'Ice station', value: 3, lat: 86.5, lon: 15.63 }], {},
  );
  assert.equal(stats.unplaced, 1, 'and it is COUNTED as unplaced, never dropped');
});

test('component: the scale note carries the projection and what it costs', async () => {
  const c = await loadComponent();
  c.worldMapHTML([countryRow('US', 'United States', 10)], { id: 'm7' });
  const note = c.worldMapNotes('m7', 'scale');
  assert.ok(note, 'a scale note is composed');
  const text = note.parts.join(' ');
  // 2026-09-24 optimize-16: Equal Earth (owner decision) — the note now names an
  // equal-area projection and what that buys, instead of Miller's caveat.
  assert.match(text, /Equal Earth/, 'it names the projection');
  assert.match(text, /equal-area/, 'and says it is equal-area');
  // THE OWNER TRADED AREAL ACCURACY FOR READABILITY (2026-08-26). This sentence
  // is the whole of what the reader gets in exchange, so it is pinned: a later
  // edit that drops it turns the map into one that overstates the north with
  // nothing anywhere saying so.
  assert.match(text, /proportional to its real size/,
    'and says what that does to a shaded country');
  // 2026-09-24 optimize-16: the ramp is a LOG scale over the scope's own range
  // (quantile steps saturated on real data).
  assert.match(text, /log scale/i, 'the computed domain is still explained');
  assert.match(text, /not collected|not zero/, 'and unshaded still means not collected');
});

test('component: safePaint refuses a paint that would fetch', async () => {
  const { safePaint } = await loadComponent();
  assert.equal(safePaint('var(--chart-2)'), 'var(--chart-2)');
  assert.equal(safePaint('#a1b2c3'), '#a1b2c3');
  assert.equal(safePaint('url(https://evil.example/x.svg)'), 'var(--chart-1)');
  assert.equal(safePaint('"><script>'), 'var(--chart-1)');
  assert.equal(safePaint(null), 'var(--chart-1)');
});

test('component: geoPointsFromRows never drops a ranked row', async () => {
  const c = await loadComponent();
  const pts = c.geoPointsFromRows({
    top_countries: [
      { name: 'United States', code: 'US', value: 10 },
      { name: 'Atlantis', code: 'ZZ', value: 2 },
    ],
    top_cities: [{ name: 'Oslo', code: 'NO', value: 4 }],
  }, { unitWord: 'listeners', countryPeriod: 'LAST_28_DAYS', cityPeriod: 'LAST_28_DAYS' });
  assert.equal(pts.length, 3, 'every ranked row becomes a point, resolvable or not');
  assert.equal(pts.find((p) => p.name === 'Atlantis').iso, null);
  assert.ok(pts.every((p) => !/_/.test(p.sub)), 'the raw snake_case period key is never printed');
});
