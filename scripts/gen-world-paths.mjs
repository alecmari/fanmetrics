// scripts/gen-world-paths.mjs — regenerate renderer/social/components/geo-world-paths.js
//
// Fetches the public-domain world-atlas TopoJSON (Natural Earth 1:110m), decodes
// it in pure Node (no topojson dependency), projects every country polygon with a
// plain equirectangular projection into the existing 0 0 760 388 viewBox the
// release-detail choropleth already uses, and emits a byte-stable data module with
// the SAME export shape the view consumes (GEO_VIEWBOX, GEO_WORLD_PATHS).
//
// Run:  node scripts/gen-world-paths.mjs
//   ↳ writes renderer/social/components/geo-world-paths.js
//   ↳ prints, to stderr, every Natural-Earth country name that did NOT survive the
//     alias table — review that list and extend COUNTRY_NAME_ALIASES if a name a
//     streaming platform actually reports (e.g. "South Korea", "Russia") is missing.
//
// Why pure-Node decode (no topojson-client): this script ships in a repo whose
// renderer forbids extra runtime deps and whose build has no bundler; keeping the
// generator dependency-free means it runs anywhere with just `node`. The decode is
// small and fully documented below.
//
// ── TopoJSON decode, in brief ────────────────────────────────────────────────
// A Topology stores SHARED arcs (polylines) once in `topology.arcs`, plus a
// `transform` {scale:[sx,sy], translate:[tx,ty]} that quantizes coordinates to
// integers. Each arc is a list of [dx,dy] DELTAS: the first point is absolute (in
// quantized space), each subsequent point adds to the running position
// (delta-decode). To get real lon/lat: lon = x*sx + tx, lat = y*sy + ty.
//
// A geometry references arcs by INDEX into topology.arcs. A NEGATIVE index `i`
// means "use arc ~i (= -i-1) but REVERSED" — this is how shared borders are reused
// in the opposite winding. So arc -1 → arc 0 reversed, -2 → arc 1 reversed, etc.
//
// Polygon geometry: arcs = [ring, ring, ...]; each ring = [arcIdx, arcIdx, ...]
// whose decoded points are concatenated (dropping the duplicated joint point).
// MultiPolygon geometry: arcs = [polygon, polygon, ...]; each polygon as above.
// We emit ONE <path> per polygon (a MultiPolygon → multiple <path>s sharing the
// same data-name), so disjoint landmasses (islands, Alaska/Hawaii, etc.) draw
// correctly without spurious connecting strokes.

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SRC_URL = 'https://unpkg.com/world-atlas@2.0.2/countries-110m.json';

// Existing viewBox the release-detail view + CSS are built around. UNCHANGED.
export const VIEWBOX = '0 0 760 388';
const VW = 760;
const VH = 388;

// Equirectangular projection into the viewBox:
//   x = (lon + 180) * (760 / 360)      lon −180..180 → x 0..760
//   y = (85 − lat) * (388 / 170)       lat  85..−85  → y 0..388
// (latitude clamped to ±85 so the Natural-Earth top/bottom edges, which reach a
//  hair past 85°, do not project a few px outside the box.)
export function projectLon(lon) { return (lon + 180) * (VW / 360); }
export function projectLat(lat) {
  const clamped = lat > 85 ? 85 : lat < -85 ? -85 : lat;
  return (85 - clamped) * (VH / 170);
}

// Natural-Earth (1:110m) country names → the display names streaming platforms /
// the geo read model surface. enrichGeoPaths matches case-insensitively on the
// FULL name, so we normalize the topology's names to the forms the data uses.
// Extend this from the stderr "unresolved" diagnostic if a real market is missing.
const COUNTRY_NAME_ALIASES = {
  'United States of America': 'United States',
  'United Kingdom': 'United Kingdom', // identity — kept explicit per spec checklist
  'Republic of Korea': 'South Korea',
  'Dem. Rep. Korea': 'North Korea',
  'Russian Federation': 'Russia',
  'Russia': 'Russia',
  'Czech Rep.': 'Czechia',
  'Czechia': 'Czechia',
  'Turkey': 'Turkey',
  'Türkiye': 'Turkey',
  'Turkiye': 'Turkey',
  'Viet Nam': 'Vietnam',
  'Lao PDR': 'Laos',
  'Dominican Rep.': 'Dominican Republic',
  'Bosnia and Herz.': 'Bosnia and Herzegovina',
  'Macedonia': 'North Macedonia',
  'North Macedonia': 'North Macedonia',
  "Côte d'Ivoire": "Côte d'Ivoire",
  "Cote d'Ivoire": "Côte d'Ivoire",
  'Dem. Rep. Congo': 'DR Congo',
  'Congo': 'Congo',
  'Central African Rep.': 'Central African Republic',
  'S. Sudan': 'South Sudan',
  'Eq. Guinea': 'Equatorial Guinea',
  'Solomon Is.': 'Solomon Islands',
  'Falkland Is.': 'Falkland Islands',
  'Fr. S. Antarctic Lands': 'French Southern Territories',
  'United Arab Emirates': 'United Arab Emirates',
  'W. Sahara': 'Western Sahara',
  'eSwatini': 'Eswatini',
  'Eswatini': 'Eswatini',
  'Brunei': 'Brunei',
  'N. Cyprus': 'Northern Cyprus',
  'Somaliland': 'Somaliland',
  'Kosovo': 'Kosovo',
};

// A canonical set of display names the streaming geo read models are KNOWN to be
// able to surface (used only to sharpen the stderr diagnostic — names here that
// don't resolve from the topology are flagged loudly). Not exhaustive; just the
// high-traffic markets called out in the spec + common platform reporters.
const KNOWN_MARKETS = new Set([
  'United States', 'United Kingdom', 'Canada', 'Australia', 'Germany', 'France',
  'Brazil', 'Mexico', 'Spain', 'Italy', 'Netherlands', 'Sweden', 'Norway',
  'Poland', 'Russia', 'South Korea', 'Japan', 'China', 'India', 'Indonesia',
  'Philippines', 'Thailand', 'Vietnam', 'Turkey', 'Czechia', 'Argentina',
  'Chile', 'Colombia', 'Nigeria', 'South Africa', 'Egypt', 'New Zealand',
  'Ireland', 'Portugal', 'Belgium', 'Switzerland', 'Austria', 'Denmark',
  'Finland', 'Greece', 'Ukraine', 'Romania', 'Hungary', 'Saudi Arabia',
  'United Arab Emirates', 'Malaysia', 'Singapore',
]);

export function applyAlias(rawName) {
  if (Object.prototype.hasOwnProperty.call(COUNTRY_NAME_ALIASES, rawName)) {
    return COUNTRY_NAME_ALIASES[rawName];
  }
  return rawName;
}

async function fetchTopology(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${url} → HTTP ${res.status}`);
  return res.json();
}

// Decode a single arc (index into topology.arcs) into absolute [lon,lat] points.
// Negative index → arc ~i reversed. Caches forward-decoded arcs; reverses on use.
export function makeArcDecoder(topology) {
  const { scale, translate } = topology.transform;
  const [sx, sy] = scale;
  const [tx, ty] = translate;
  const cache = new Map();

  function decodeForward(i) {
    if (cache.has(i)) return cache.get(i);
    const deltas = topology.arcs[i];
    const pts = [];
    let x = 0;
    let y = 0;
    for (const [dx, dy] of deltas) {
      x += dx; // delta-decode the quantized integer coordinates
      y += dy;
      pts.push([x * sx + tx, y * sy + ty]); // → real lon, lat
    }
    cache.set(i, pts);
    return pts;
  }

  return function decodeArc(arcIndex) {
    if (arcIndex < 0) {
      // ~arcIndex === -arcIndex - 1; same arc, reversed winding.
      const fwd = decodeForward(~arcIndex);
      return fwd.slice().reverse();
    }
    return decodeForward(arcIndex);
  };
}

// Stitch a ring (list of arc indices) into a single point list, dropping the
// duplicated joint point shared between consecutive arcs.
export function decodeRing(ring, decodeArc) {
  const points = [];
  for (let k = 0; k < ring.length; k++) {
    const arcPts = decodeArc(ring[k]);
    // For arcs after the first, the first point duplicates the previous arc's
    // last point — skip it to avoid a zero-length segment.
    const start = k === 0 ? 0 : 1;
    for (let p = start; p < arcPts.length; p++) points.push(arcPts[p]);
  }
  return points;
}

// Minimum projected-pixel distance between kept vertices. Natural-Earth 1:110m
// carries far more vertices than a 760px-wide backdrop can show; dropping points
// closer than MIN_PX to the previously-kept point thins the data with no visible
// change at this scale and keeps the generated module under the 120KB cap
// (1.2px ≈ 0.57° lon — well below the 1-decimal coordinate resolution the map is
// rounded to). The first and last points of a ring are always kept so the ring
// stays closed.
const MIN_PX = 1.2;

// Project a ring of [lon,lat] to an SVG path "d" subpath (M ... L ... Z),
// 1-decimal rounding + sub-pixel vertex thinning. Returns '' for rings that
// collapse to fewer than 3 distinct points after thinning (degenerate).
export function ringToSubpath(lonLatPts) {
  if (!lonLatPts.length) return '';
  // ANTIMERIDIAN UNWRAP: rings that cross longitude ±180 (Russia's Chukotka,
  // Fiji's eastern islands) otherwise smear a horizontal band across the whole
  // map — the projected x jumps from ~760 to ~0 mid-ring and the filled path
  // sweeps the full width. Unwrap each longitude against its predecessor
  // (shift by ±360 to minimize the step), then clamp back to [-180, 180] so a
  // wrapped tail collapses onto the map edge instead of smearing. Rings that
  // never cross the seam (Antarctica's legitimate full-width ring) have small
  // per-step deltas and pass through unchanged.
  const unwrapped = [];
  let prevLon = null;
  for (const [lon0, lat] of lonLatPts) {
    let lon = lon0;
    if (prevLon != null) {
      while (lon - prevLon > 180) lon -= 360;
      while (lon - prevLon < -180) lon += 360;
    }
    prevLon = lon;
    unwrapped.push([Math.max(-180, Math.min(180, lon)), lat]);
  }
  // Project once, then thin in projected (pixel) space so MIN_PX is meaningful.
  const proj = unwrapped.map(([lon, lat]) => [projectLon(lon), projectLat(lat)]);
  const kept = [];
  let lastX = null;
  let lastY = null;
  for (let i = 0; i < proj.length; i++) {
    const [px, py] = proj[i];
    const isLast = i === proj.length - 1;
    if (i === 0 || isLast) {
      kept.push([px, py]);
      lastX = px; lastY = py;
      continue;
    }
    const dx = px - lastX;
    const dy = py - lastY;
    if (dx * dx + dy * dy >= MIN_PX * MIN_PX) {
      kept.push([px, py]);
      lastX = px; lastY = py;
    }
  }
  // De-dup identical rounded coords + require ≥3 distinct points to be a real ring.
  const out = [];
  let prevTok = null;
  for (let i = 0; i < kept.length; i++) {
    const x = kept[i][0].toFixed(1);
    const y = kept[i][1].toFixed(1);
    const tok = `${x} ${y}`;
    if (tok === prevTok) continue; // skip consecutive duplicates after rounding
    out.push(`${out.length === 0 ? 'M' : 'L'}${tok}`);
    prevTok = tok;
  }
  if (out.length < 3) return '';
  out.push('Z');
  return out.join(' ');
}

// Build the "d" for one polygon (outer ring + holes). Each ring is its own
// M..Z subpath; the evenodd/nonzero fill handles holes, but the choropleth fills
// solid so holes (lakes) simply render as land — acceptable for a backdrop map.
export function polygonToD(polygonRings, decodeArc) {
  const subpaths = [];
  for (const ring of polygonRings) {
    const pts = decodeRing(ring, decodeArc);
    const sub = ringToSubpath(pts);
    if (sub) subpaths.push(sub);
  }
  return subpaths.join(' ');
}

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function generate(topology) {
  const decodeArc = makeArcDecoder(topology);
  const geometries = topology.objects.countries.geometries;
  const paths = [];
  const unresolved = new Set();
  const emittedNames = new Set();

  for (const geom of geometries) {
    const rawName = geom.properties && geom.properties.name;
    if (!rawName) continue;
    const name = applyAlias(rawName);
    // Diagnostic: if a Natural-Earth name passed straight through (no alias) AND
    // is not already a clean market name, note it for review.
    if (name === rawName && /[.]|Rep\.|Is\.|Dem\.|S\. |W\. |N\. |Eq\./.test(rawName)) {
      unresolved.add(rawName);
    }
    emittedNames.add(name);

    // Normalize to a list of polygons. Polygon → [rings]; MultiPolygon → [[rings],..].
    let polygons;
    if (geom.type === 'Polygon') {
      polygons = [geom.arcs];
    } else if (geom.type === 'MultiPolygon') {
      polygons = geom.arcs;
    } else {
      continue; // ignore non-areal geometries
    }

    for (const polygonRings of polygons) {
      const d = polygonToD(polygonRings, decodeArc);
      if (!d) continue;
      // EMISSION FORMAT — must match the consumer regex in release-detail/view.js:
      //   /<path ([^>]*data-name="([^"]*)"[^>]*)\/>/g
      // i.e. starts with `<path ` (space), carries a data-name="..." attr, is
      // self-closing (`/>`), and has NO pre-set class (enrichGeoPaths adds it).
      // Order: data-name first, then d — exactly the existing module's shape.
      paths.push(`<path data-name="${escAttr(name)}" d="${d}"/>`);
    }
  }

  return { paths, unresolved, emittedNames };
}

function renderModule(paths) {
  const header = `// components/geo-world-paths.js — GENERATED by scripts/gen-world-paths.mjs. DO NOT EDIT BY HAND.
//
// Inline-SVG <path> data for an equirectangular world map, embedded directly in
// the renderer (no external src=, no CDN tiles, no network fetch — per the
// renderer no-Node / no-external-asset rules). Generated from the public-domain
// Natural Earth 1:110m country topology (world-atlas@2.0.2). Every shape carries a
// \`data-name\` (matched, case-insensitively, by the release-detail view's
// enrichGeoPaths against the geo VM's country names) so countries with listener
// data get colored/clicked and the rest stay neutral land.
//
// Coordinate system: a 760×388 equirectangular projection. longitude −180..180
// maps to x 0..760 (x = (lon + 180) * 760/360); latitude 85..−85 maps to
// y 0..388 (y = (85 − lat) * 388/170). Coordinates are 1-decimal rounded.
// MultiPolygon countries emit one <path> per polygon, all sharing the same
// data-name. To regenerate: \`node scripts/gen-world-paths.mjs\`.
//
// Pure data module — exports two string constants, imports nothing.

export const GEO_VIEWBOX = '${VIEWBOX}';

// World country polygons as simplified filled paths. enrichGeoPaths injects the
// choropleth class + click affordances; unmatched countries stay neutral land.
export const GEO_WORLD_PATHS = [
${paths.map((p) => `  '${p.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}',`).join('\n')}
].join('\\n');
`;
  return header;
}

async function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const outPath = path.resolve(here, '..', 'renderer', 'social', 'components', 'geo-world-paths.js');

  process.stderr.write(`Fetching ${SRC_URL} ...\n`);
  const topology = await fetchTopology(SRC_URL);

  const { paths, unresolved, emittedNames } = generate(topology);

  const moduleText = renderModule(paths);
  const bytes = Buffer.byteLength(moduleText, 'utf8');
  if (bytes > 120 * 1024) {
    throw new Error(`generated module is ${bytes} bytes (> 120KB cap) — increase simplification or raise the cap intentionally`);
  }

  await writeFile(outPath, moduleText, 'utf8');

  process.stderr.write(`Wrote ${outPath} — ${paths.length} <path> elements, ${emittedNames.size} unique names, ${bytes} bytes.\n`);

  // Unresolved-name diagnostic: Natural-Earth names that still contain abbreviation
  // markers after aliasing (likely need a COUNTRY_NAME_ALIASES entry).
  if (unresolved.size) {
    process.stderr.write(`\nUnresolved/abbreviated Natural-Earth names (review COUNTRY_NAME_ALIASES):\n`);
    for (const n of [...unresolved].sort()) process.stderr.write(`  - ${n}\n`);
  }

  // Known-market coverage check: which spec-relevant markets did NOT make it into
  // the emitted set (would never color even with data).
  const missingMarkets = [...KNOWN_MARKETS].filter((m) => !emittedNames.has(m)).sort();
  if (missingMarkets.length) {
    process.stderr.write(`\nKNOWN markets NOT present in emitted paths (alias gap):\n`);
    for (const m of missingMarkets) process.stderr.write(`  - ${m}\n`);
  } else {
    process.stderr.write(`\nAll ${KNOWN_MARKETS.size} known markets present in emitted paths.\n`);
  }
}

// Only run the fetch/generate/write pipeline when invoked directly as a script
// (node scripts/gen-world-paths.mjs). When imported by the unit test the pure
// helpers above are exercised against a frozen fixture — no network, no writes.
const invokedDirectly = process.argv[1]
  && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (invokedDirectly) {
  main().catch((err) => {
    process.stderr.write(`gen-world-paths failed: ${err && err.stack ? err.stack : err}\n`);
    process.exit(1);
  });
}
