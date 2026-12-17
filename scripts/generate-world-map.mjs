// scripts/generate-world-map.mjs — regenerate renderer/social/data/world-map-paths.js
//
// S9 · MAP INSTRUMENT. Owner ruling 2026-08-26 (S9-EXPLORE-REDESIGN.md:909):
// "the shared map instrument must use FULL, HIGH-QUALITY world geometry (real
// country shapes, vendored public-domain atlas data) — low-poly approximation
// is rejected."
//
// SOURCE      Natural Earth 1:50m Admin-0 countries, as published by the
//             `world-atlas` npm package v2.0.2 (`countries-50m.json`, TopoJSON).
// LICENSE     Public domain (Natural Earth terms; world-atlas is ISC and the
//             DATA it republishes is public domain).
// PROJECTION  Equal Earth (Šavrič, Patterson & Jenny 2018), cropped to 84°N … 58°S.
//
// OWNER DECISION 2026-09-24 — EQUAL EARTH, AGAIN. This asset first shipped in
// Equal Earth per S9 §3B ("equal-area projection — visual honesty, Mercator
// inflates the global north"). On 2026-08-26 the owner traded that for Miller
// cylindrical ("needs to look like a flat map rather than looking so
// stretched"). On 2026-09-24 the owner reversed that trade: the map is a
// choropleth, i.e. a SURFACE-AREA encoding, and on an equal-area projection the
// amount of colour a country carries is finally proportional to its real size,
// so the scale note no longer has to warn the reader that the north is
// overstated.
//
// Equal Earth is a pseudocylindrical: parallels stay straight (so a latitude
// crop still ends on a clean edge), meridians curve gently toward the poles, and
// the outline is the familiar rounded rectangle rather than an oval. The crop
// keeps every inhabited latitude — 84°N holds Svalbard and north Greenland,
// 58°S holds Tierra del Fuego and South Georgia — and Antarctica stays excluded.
//
// RUN         node scripts/generate-world-map.mjs
//               ↳ writes renderer/social/data/world-map-paths.js
//               ↳ writes scripts/out/preview-world-map.svg (themed sample)
//               ↳ prints size + unmapped-name diagnostics to stderr
//
// WHY NOT A devDependency. The obvious vendoring route is
// `npm i -D world-atlas`, but this repo's electron-builder config copies the
// WHOLE of node_modules into the shipped app (package.json "build".files → the
// node_modules entry has no dev filter). A 750 KB atlas that only a build-time
// script reads would therefore be shipped to every user. So the topology is
// fetched from the npm CDN (byte-identical to the package tarball's file) and
// cached under scripts/.cache/, and NOTHING is added to the dependency tree.
// Set WORLD_ATLAS_JSON=<path> to point at a local copy (e.g. a node_modules
// install) and the script never touches the network.
//
// DETERMINISM. No timestamps, no randomness, no locale-dependent sorting: keys
// are emitted in ascending ISO-2 order via a plain `<` comparison, every
// coordinate is quantized to integer tenths of a viewBox unit before it is
// printed, and path deltas are computed in that integer space so nothing
// accumulates floating-point drift. Two runs over the same input are
// byte-identical; `tests/world-map-geometry.test.js` asserts it.
//
// ── TopoJSON decode, in brief ────────────────────────────────────────────────
// A Topology stores SHARED arcs (polylines) once in `topology.arcs`, plus a
// `transform` {scale, translate} that quantizes coordinates to integers. Each
// arc is a list of [dx,dy] DELTAS: the first point is absolute in quantized
// space and each later point adds to the running position. Real lon/lat is
// lon = x*sx + tx, lat = y*sy + ty. A geometry references arcs by INDEX; a
// NEGATIVE index `i` means "arc ~i (= -i-1), REVERSED" — how a shared border is
// reused in the opposite winding. Polygon.arcs = [ring, ...]; MultiPolygon.arcs
// = [polygon, ...]. Ring points are concatenated, dropping the joint duplicate.

import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const SRC_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json';
const CACHE = path.join(HERE, '.cache', 'world-atlas-countries-50m.json');
const OUT_MODULE = path.join(ROOT, 'renderer', 'social', 'data', 'world-map-paths.js');
const OUT_PREVIEW = path.join(HERE, 'out', 'preview-world-map.svg');

export const SOURCE_LABEL =
  'Natural Earth 1:50m Admin-0 countries via world-atlas@2.0.2 (public domain)';

// ── 1 · THE PROJECTION — EQUAL EARTH, CROPPED ────────────────────────────────
//
// Equal Earth (Šavrič, Patterson & Jenny, 2018). Equal-AREA, so a shaded
// country's ink is proportional to its real surface — the property a choropleth
// is read by. With θ = asin(M · sin φ), M = √3 / 2:
//
//   x = λ · cos θ / (M · (A1 + 3·A2·θ² + θ⁶·(7·A3 + 9·A4·θ²)))
//   y = θ · (A1 + A2·θ² + θ⁶·(A3 + A4·θ²))
//
// THE CROP IS PART OF THE PROJECTION, not a viewport trim: the geometry is
// clipped to the band before it is projected, so a cropped country ends on a
// straight parallel instead of overflowing the frame.
//
// The renderer (components/geo-map.js) carries the same four constants and the
// same formula — and its Newton inverse — so a runtime lon/lat (a city, a ZIP3
// centre) lands in the same box as these shapes. Change one, change both;
// tests/world-map-instrument.test.js asserts they agree.

export const EE_A1 = 1.340264;
export const EE_A2 = -0.081106;
export const EE_A3 = 0.000893;
export const EE_A4 = 0.003796;
export const EE_M = Math.sqrt(3) / 2;

/**
 * equalEarth(lon, lat) → `[x, y]` in projection units, y NORTH-POSITIVE.
 * Returns null for a non-finite pair rather than a NaN coordinate.
 */
export function equalEarth(lon, lat) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const l = (lon * Math.PI) / 180;
  const p = (Math.max(-90, Math.min(90, lat)) * Math.PI) / 180;
  const t = Math.asin(EE_M * Math.sin(p));
  const t2 = t * t;
  const t6 = t2 * t2 * t2;
  const x = (l * Math.cos(t)) / (EE_M * (EE_A1 + 3 * EE_A2 * t2 + t6 * (7 * EE_A3 + 9 * EE_A4 * t2)));
  const y = t * (EE_A1 + EE_A2 * t2 + t6 * (EE_A3 + EE_A4 * t2));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return [x, y];
}

// ── 2 · TOPOJSON DECODE ──────────────────────────────────────────────────────

/**
 * makeArcDecoder(topology) → `(index) => [[lon, lat], ...]`.
 * Delta-decodes and de-quantizes one arc; a negative index yields the arc
 * reversed, per the TopoJSON spec.
 */
export function makeArcDecoder(topology) {
  const t = topology.transform || { scale: [1, 1], translate: [0, 0] };
  const [sx, sy] = t.scale;
  const [tx, ty] = t.translate;
  const cache = new Map();
  return function arc(index) {
    const rev = index < 0;
    const i = rev ? ~index : index;
    let pts = cache.get(i);
    if (!pts) {
      let x = 0;
      let y = 0;
      pts = topology.arcs[i].map(([dx, dy]) => {
        x += dx;
        y += dy;
        return [x * sx + tx, y * sy + ty];
      });
      cache.set(i, pts);
    }
    return rev ? pts.slice().reverse() : pts;
  };
}

/**
 * decodeRing(arcIndexes, arc) → one closed ring of `[lon, lat]`, stitching the
 * arcs and dropping each duplicated joint point.
 */
export function decodeRing(arcIndexes, arc) {
  const ring = [];
  for (const idx of arcIndexes) {
    const pts = arc(idx);
    for (let i = ring.length ? 1 : 0; i < pts.length; i += 1) ring.push(pts[i]);
  }
  return ring;
}

// ── 2b · THE ANTIMERIDIAN ────────────────────────────────────────────────────
//
// Natural Earth stores Russia's Chukotka lobe and Fiji's eastern islands in
// rings that RUN ACROSS ±180°. Projected naively, the segment joining lon 179 to
// lon −179 is drawn the long way round and paints a band across the entire map —
// the exact artefact the first render of this asset showed. So every ring is
// unwrapped into continuous longitude and then clipped, band by band, back into
// [−180, 180]: a country that spans the dateline becomes two pieces that meet at
// the two edges of the frame, which is what the world actually looks like on a
// cut-at-the-dateline map.

/** Unwrap a ring's longitudes into a continuous run (no ±360 jumps). */
export function unwrapLon(ring) {
  const out = [ring[0].slice()];
  let off = 0;
  for (let i = 1; i < ring.length; i += 1) {
    const d = ring[i][0] - ring[i - 1][0];
    if (d > 180) off -= 360;
    else if (d < -180) off += 360;
    out.push([ring[i][0] + off, ring[i][1]]);
  }
  return out;
}

/**
 * Sutherland–Hodgman clip of a ring against one half-plane.
 * `axis` 0 = longitude (a vertical edge), 1 = latitude (a horizontal one).
 * `keepAbove` keeps the side whose coordinate is >= `edge`.
 */
function clipHalf(ring, axis, keepAbove, edge) {
  const inside = (p) => (keepAbove ? p[axis] >= edge : p[axis] <= edge);
  const other = axis === 0 ? 1 : 0;
  const cut = (a, b) => {
    const t = (edge - a[axis]) / (b[axis] - a[axis]);
    const p = [];
    p[axis] = edge;
    p[other] = a[other] + (b[other] - a[other]) * t;
    return p;
  };
  const out = [];
  for (let i = 0; i < ring.length; i += 1) {
    const cur = ring[i];
    const prev = ring[(i + ring.length - 1) % ring.length];
    const ci = inside(cur);
    const pi = inside(prev);
    if (ci) {
      if (!pi) out.push(cut(prev, cur));
      out.push(cur);
    } else if (pi) {
      out.push(cut(prev, cur));
    }
  }
  return out;
}

/**
 * clipLatBand(ring, south, north) → the ring cut to the drawn latitude band, or
 * `[]` when it lies wholly outside it.
 *
 * The crop happens HERE, in lon/lat, not at the viewport: a cropped country ends
 * on a straight edge at the crop parallel instead of overflowing the frame, and
 * the polygon stays closed so its fill is still a fill.
 */
export function clipLatBand(ring, south, north) {
  const clipped = clipHalf(clipHalf(ring, 1, true, south), 1, false, north);
  return clipped.length >= 4 ? clipped : [];
}

/**
 * splitAntimeridian(ring) → one or more rings, each wholly inside [−180, 180].
 * A ring that does not cross comes back unchanged (single element).
 *
 * STILL LOAD-BEARING UNDER EQUAL EARTH. x is longitude scaled (per parallel), so
 * a ring holding both +179° and −179° draws a segment straight across the full
 * width of the map. That band is exactly the artefact
 * this exists to prevent, and the test that asserts no ring spans >60% of the
 * width is checking a real failure mode, not a historical one.
 */
export function splitAntimeridian(ring) {
  const u = unwrapLon(ring);
  let lo = Infinity;
  let hi = -Infinity;
  for (const [lon] of u) { if (lon < lo) lo = lon; if (lon > hi) hi = lon; }
  const kLo = Math.floor((lo + 180) / 360);
  const kHi = Math.floor((hi + 180) / 360);
  if (kLo === kHi && kLo === 0) return [ring];
  const pieces = [];
  for (let k = kLo; k <= kHi; k += 1) {
    const left = -180 + 360 * k;
    const right = 180 + 360 * k;
    const clipped = clipHalf(clipHalf(u, 0, true, left), 0, false, right);
    if (clipped.length < 4) continue;
    pieces.push(clipped.map(([lon, lat]) => [lon - 360 * k, lat]));
  }
  return pieces.length ? pieces : [ring];
}

/**
 * Every polygon (as an array of rings) belonging to one geometry, cropped to the
 * drawn latitude band and with any dateline-crossing ring already split.
 *
 * Order matters: unwrap-and-crop before the band split, because interpolating a
 * latitude across a ±360 longitude jump would invent a point in the wrong
 * hemisphere. `splitAntimeridian` unwraps internally, and the crop is
 * longitude-blind, so cropping first is safe either way.
 *
 * When an EXTERIOR ring splits, each piece becomes its own polygon;
 * `onSplitWithHoles` is called if such a polygon also carried holes, so a future
 * atlas bump surfaces a case this dataset does not contain rather than dropping
 * one silently.
 */
function polygonsOf(geom, arc, onSplitWithHoles, band) {
  const [south, north] = band;
  const crop = (ring) => {
    const kept = clipLatBand(ring, south, north);
    return kept.length ? splitAntimeridian(kept) : [];
  };
  const raw = geom.type === 'Polygon'
    ? [geom.arcs.map((r) => decodeRing(r, arc))]
    : geom.type === 'MultiPolygon'
      ? geom.arcs.map((poly) => poly.map((r) => decodeRing(r, arc)))
      : [];
  const out = [];
  for (const rings of raw) {
    if (!rings.length) continue;
    const extPieces = crop(rings[0]);
    if (!extPieces.length) continue; // wholly outside the drawn band
    if (extPieces.length === 1) {
      out.push([extPieces[0], ...rings.slice(1).flatMap(crop)]);
      continue;
    }
    if (rings.length > 1 && typeof onSplitWithHoles === 'function') {
      onSplitWithHoles(geom, rings.length - 1);
    }
    for (const piece of extPieces) out.push([piece]);
  }
  return out;
}

// ── 3 · SIMPLIFY ─────────────────────────────────────────────────────────────

/**
 * rdp(points, tol) — Ramer–Douglas–Peucker, iterative (no recursion depth trap
 * on a 4,000-point coastline). `points` are integer tenths; `tol` is in the
 * same units. First and last points are always kept, so a closed ring stays
 * closed.
 */
export function rdp(points, tol) {
  const n = points.length;
  if (n < 3 || tol <= 0) return points.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const dx = bx - ax;
    const dy = by - ay;
    const den = dx * dx + dy * dy;
    let far = -1;
    let best = -1;
    for (let i = a + 1; i < b; i += 1) {
      const [px, py] = points[i];
      let d2;
      if (den === 0) {
        d2 = (px - ax) * (px - ax) + (py - ay) * (py - ay);
      } else {
        const cross = dx * (py - ay) - dy * (px - ax);
        d2 = (cross * cross) / den;
      }
      if (d2 > best) { best = d2; far = i; }
    }
    if (far > 0 && best > tol2) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i += 1) if (keep[i]) out.push(points[i]);
  return out;
}

/** Shoelace area of a ring given in integer tenths → viewBox units². */
export function ringArea(points) {
  let a = 0;
  for (let i = 0, n = points.length; i < n; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % n];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2 / 100; // /100 converts tenths² → units²
}

/** Area-weighted centroid of one ring, in integer tenths. Falls back to the mean. */
function ringCentroid(points) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, n = points.length; i < n; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % n];
    const f = x1 * y2 - x2 * y1;
    a += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  if (a === 0) {
    const n = points.length || 1;
    return [
      points.reduce((s, p) => s + p[0], 0) / n,
      points.reduce((s, p) => s + p[1], 0) / n,
    ];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

// ── 4 · ISO 3166-1 NUMERIC → ALPHA-2 ─────────────────────────────────────────
//
// world-atlas strips Natural Earth's property bag down to `{name}` and keys each
// geometry by its ISO 3166-1 NUMERIC code, so the alpha-2 the renderer keys on
// has to come from the standard's own numeric↔alpha-2 correspondence. The table
// is the published ISO 3166-1 list; the generator hard-fails loudly (stderr
// diagnostic + `unmapped` in the result) on any id it does not cover, so a later
// atlas bump cannot silently drop a country.
export const ISO_NUMERIC_TO_ALPHA2 = Object.freeze({
  4: 'AF', 8: 'AL', 10: 'AQ', 12: 'DZ', 16: 'AS', 20: 'AD', 24: 'AO', 28: 'AG',
  31: 'AZ', 32: 'AR', 36: 'AU', 40: 'AT', 44: 'BS', 48: 'BH', 50: 'BD',
  51: 'AM', 52: 'BB', 56: 'BE', 60: 'BM', 64: 'BT', 68: 'BO', 70: 'BA',
  72: 'BW', 74: 'BV', 76: 'BR', 84: 'BZ', 86: 'IO', 90: 'SB', 92: 'VG',
  96: 'BN', 100: 'BG', 104: 'MM', 108: 'BI', 112: 'BY', 116: 'KH', 120: 'CM',
  124: 'CA', 132: 'CV', 136: 'KY', 140: 'CF', 144: 'LK', 148: 'TD', 152: 'CL',
  156: 'CN', 158: 'TW', 162: 'CX', 166: 'CC', 170: 'CO', 174: 'KM', 175: 'YT',
  178: 'CG', 180: 'CD', 184: 'CK', 188: 'CR', 191: 'HR', 192: 'CU', 196: 'CY',
  203: 'CZ', 204: 'BJ', 208: 'DK', 212: 'DM', 214: 'DO', 218: 'EC', 222: 'SV',
  226: 'GQ', 231: 'ET', 232: 'ER', 233: 'EE', 234: 'FO', 238: 'FK', 239: 'GS',
  242: 'FJ', 246: 'FI', 248: 'AX', 250: 'FR', 254: 'GF', 258: 'PF', 260: 'TF',
  262: 'DJ', 266: 'GA', 268: 'GE', 270: 'GM', 275: 'PS', 276: 'DE', 288: 'GH',
  292: 'GI', 296: 'KI', 300: 'GR', 304: 'GL', 308: 'GD', 312: 'GP', 316: 'GU',
  320: 'GT', 324: 'GN', 328: 'GY', 332: 'HT', 334: 'HM', 336: 'VA', 340: 'HN',
  344: 'HK', 348: 'HU', 352: 'IS', 356: 'IN', 360: 'ID', 364: 'IR', 368: 'IQ',
  372: 'IE', 376: 'IL', 380: 'IT', 384: 'CI', 388: 'JM', 392: 'JP', 398: 'KZ',
  400: 'JO', 404: 'KE', 408: 'KP', 410: 'KR', 414: 'KW', 417: 'KG', 418: 'LA',
  422: 'LB', 426: 'LS', 428: 'LV', 430: 'LR', 434: 'LY', 438: 'LI', 440: 'LT',
  442: 'LU', 446: 'MO', 450: 'MG', 454: 'MW', 458: 'MY', 462: 'MV', 466: 'ML',
  470: 'MT', 474: 'MQ', 478: 'MR', 480: 'MU', 484: 'MX', 492: 'MC', 496: 'MN',
  498: 'MD', 499: 'ME', 500: 'MS', 504: 'MA', 508: 'MZ', 512: 'OM', 516: 'NA',
  520: 'NR', 524: 'NP', 528: 'NL', 531: 'CW', 533: 'AW', 534: 'SX', 535: 'BQ',
  540: 'NC', 548: 'VU', 554: 'NZ', 558: 'NI', 562: 'NE', 566: 'NG', 570: 'NU',
  574: 'NF', 578: 'NO', 580: 'MP', 583: 'FM', 584: 'MH', 585: 'PW', 586: 'PK',
  591: 'PA', 598: 'PG', 600: 'PY', 604: 'PE', 608: 'PH', 612: 'PN', 616: 'PL',
  620: 'PT', 624: 'GW', 626: 'TL', 630: 'PR', 634: 'QA', 638: 'RE', 642: 'RO',
  643: 'RU', 646: 'RW', 652: 'BL', 654: 'SH', 659: 'KN', 660: 'AI', 662: 'LC',
  663: 'MF', 666: 'PM', 670: 'VC', 674: 'SM', 678: 'ST', 682: 'SA', 686: 'SN',
  688: 'RS', 690: 'SC', 694: 'SL', 702: 'SG', 703: 'SK', 704: 'VN', 705: 'SI',
  706: 'SO', 710: 'ZA', 716: 'ZW', 724: 'ES', 728: 'SS', 729: 'SD', 732: 'EH',
  740: 'SR', 744: 'SJ', 748: 'SZ', 752: 'SE', 756: 'CH', 760: 'SY', 762: 'TJ',
  764: 'TH', 768: 'TG', 772: 'TK', 776: 'TO', 780: 'TT', 784: 'AE', 788: 'TN',
  792: 'TR', 795: 'TM', 796: 'TC', 798: 'TV', 800: 'UG', 804: 'UA', 807: 'MK',
  818: 'EG', 826: 'GB', 831: 'GG', 832: 'JE', 833: 'IM', 834: 'TZ', 840: 'US',
  850: 'VI', 854: 'BF', 858: 'UY', 860: 'UZ', 862: 'VE', 876: 'WF', 882: 'WS',
  887: 'YE', 894: 'ZM',
});

// Natural Earth carries a handful of shapes with NO ISO numeric id. Kosovo has
// the user-assigned XK that every streaming platform reports it under, so it is
// keyed. The rest are disputed or uninhabited and are drawn as unkeyed paper —
// never silently deleted, because a hole in the landmass is a lie about the
// world, and never keyed, because there is no code to key them to.
export const NAMED_ALPHA2 = Object.freeze({ Kosovo: 'XK' });

// Display names. Natural Earth abbreviates for cartographic labelling; the
// product speaks the forms the streaming platforms report, and
// adapters/country-codes.js already fixed those forms for the ranked list. This
// table is the same vocabulary so map and list can never name one country twice.
export const NAME_OVERRIDES = Object.freeze({
  'United States of America': 'United States',
  'Dominican Rep.': 'Dominican Republic',
  'Bosnia and Herz.': 'Bosnia and Herzegovina',
  'Czechia': 'Czechia',
  'Macedonia': 'North Macedonia',
  'Eq. Guinea': 'Equatorial Guinea',
  'Central African Rep.': 'Central African Republic',
  'Dem. Rep. Congo': 'DR Congo',
  'S. Sudan': 'South Sudan',
  'W. Sahara': 'Western Sahara',
  'Solomon Is.': 'Solomon Islands',
  'Falkland Is.': 'Falkland Islands',
  'Faeroe Is.': 'Faroe Islands',
  'Cayman Is.': 'Cayman Islands',
  'British Virgin Is.': 'British Virgin Islands',
  'U.S. Virgin Is.': 'U.S. Virgin Islands',
  'N. Mariana Is.': 'Northern Mariana Islands',
  'Marshall Is.': 'Marshall Islands',
  'Cook Is.': 'Cook Islands',
  'Pitcairn Is.': 'Pitcairn Islands',
  'Turks and Caicos Is.': 'Turks and Caicos Islands',
  'Wallis and Futuna Is.': 'Wallis and Futuna',
  'Br. Indian Ocean Ter.': 'British Indian Ocean Territory',
  'Fr. Polynesia': 'French Polynesia',
  'Fr. S. Antarctic Lands': 'French Southern Territories',
  'S. Geo. and the Is.': 'South Georgia and the South Sandwich Islands',
  'Heard I. and McDonald Is.': 'Heard Island and McDonald Islands',
  'St. Kitts and Nevis': 'Saint Kitts and Nevis',
  'St. Vin. and Gren.': 'Saint Vincent and the Grenadines',
  'St. Pierre and Miquelon': 'Saint Pierre and Miquelon',
  'St-Barthélemy': 'Saint Barthélemy',
  'St-Martin': 'Saint Martin',
  'Antigua and Barb.': 'Antigua and Barbuda',
  'Bahamas': 'Bahamas',
  'Cabo Verde': 'Cape Verde',
  'eSwatini': 'Eswatini',
  'Timor-Leste': 'Timor-Leste',
  'Vatican': 'Vatican City',
  'São Tomé and Principe': 'São Tomé and Príncipe',
  'Côte d’Ivoire': 'Côte d’Ivoire',
});

// ── 5 · THE BUILD ────────────────────────────────────────────────────────────
//
// ANTARCTICA IS OMITTED, deliberately and on the record. It is a valid alpha-2
// (AQ) with no permanent population, no streaming market and therefore no row
// that can ever land on it — and even on an equal-area projection it is a huge
// band of empty, stretched ice along the bottom of the sheet. Dropping it lets the frame close around
// inhabited land, which is what makes Europe legible at the sizes this
// instrument actually renders at. A FRAMING decision, not a data decision: no
// captured row is hidden by it, and a row for AQ would rank in the list and read
// "not on map" rather than disappearing.
export const OMITTED = Object.freeze(['AQ']);

const DEFAULT_OPTS = Object.freeze({
  width: 1000,
  // THE CROP (owner decision 2026-09-24, Equal Earth). Equal Earth already
  // compresses the poles, so the band only has to drop what nobody lives on:
  // 84°N keeps Svalbard, Franz Josef Land and all of Greenland; 58°S keeps
  // Tierra del Fuego, the Falklands and South Georgia. Land outside the band is
  // CLIPPED, not overflowed — see clipLatBand().
  latNorth: 84,
  latSouth: -58,
  // RDP tolerance in viewBox units at `width`. 0.12 ≈ 4 km at the equator —
  // a third of a device pixel at the widest size this instrument renders at, so
  // the simplification is invisible; it is the knob that holds the generated
  // module inside its 400 KB budget (0.22 → 177 KB, 0.12 → 270 KB, 0.08 → 351 KB).
  tolerance: 0.12,
  // Rings smaller than this (viewBox units²) are dropped, EXCEPT a country's
  // largest ring, which is always kept so no country can vanish.
  minRingArea: 0.15,
});

/**
 * generate(topology, opts) → `{ viewBox, width, height, countries, other,
 * unmapped }`.
 *
 * `countries` is a sorted array of `{ iso, name, d, centroid: [x,y], area,
 * rank }`; `other` is the array of unkeyed paper paths; `unmapped` names every
 * geometry that could not be keyed (diagnostic — never silently dropped).
 *
 * Pure: no fs, no network. The test drives it with a frozen mini-topology.
 */
export function generate(topology, opts) {
  const o = { ...DEFAULT_OPTS, ...(opts || {}) };
  const arc = makeArcDecoder(topology);
  const geoms = topology.objects.countries.geometries;

  // Pass 1 — project everything into projection units, grouped by key, and
  // measure the bounding box of what will actually be drawn.
  /** @type {Map<string, {name: string, polys: number[][][]}>} */
  const byKey = new Map();
  const other = [];
  const unmapped = [];
  const cropped = [];
  const splitHoleWarnings = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const projected = [];
  for (const geom of geoms) {
    const rawName = (geom.properties && geom.properties.name) || '';
    const num = geom.id == null ? null : Number(geom.id);
    const iso = (num != null && ISO_NUMERIC_TO_ALPHA2[num])
      || NAMED_ALPHA2[rawName]
      || null;
    if (!iso) unmapped.push(rawName || String(geom.id));
    if (iso && OMITTED.includes(iso)) continue;

    const polys = [];
    for (const rings of polygonsOf(geom, arc, (g, holes) => {
      splitHoleWarnings.push(`${(g.properties && g.properties.name) || g.id} (${holes} hole(s))`);
    }, [o.latSouth, o.latNorth])) {
      const pr = [];
      for (const ring of rings) {
        const pts = [];
        for (const [lon, lat] of ring) {
          const xy = equalEarth(lon, lat);
          if (!xy) continue;
          pts.push(xy);
          if (xy[0] < minX) minX = xy[0];
          if (xy[0] > maxX) maxX = xy[0];
          if (xy[1] < minY) minY = xy[1];
          if (xy[1] > maxY) maxY = xy[1];
        }
        if (pts.length >= 4) pr.push(pts);
      }
      if (pr.length) polys.push(pr);
    }
    if (!polys.length) {
      // Every ring fell outside the drawn latitude band. Named, never silent —
      // a captured row for it will read "not on map", which is the honest
      // answer, but a future crop change should be able to see what it cost.
      cropped.push(`${rawName || String(geom.id)}${iso ? ` (${iso})` : ''}`);
      continue;
    }
    projected.push({ iso, name: NAME_OVERRIDES[rawName] || rawName, polys });
  }

  // Pass 2 — the frame. `width` is fixed and the height falls out of the drawn
  // extent, so the projection is never stretched on one axis. The extent is
  // MEASURED, not assumed from the crop constants: the frame closes on the
  // southernmost drawn land instead of leaving empty ocean below it.
  const scale = o.width / (maxX - minX);
  const height = Math.round((maxY - minY) * scale * 10) / 10;
  // Two mappings into the box: an exact float one, which measures, and the
  // quantized tenths one, which draws. AREA AND CENTROID ARE MEASURED ON THE
  // FLOAT GEOMETRY, never on the simplified path — otherwise a microstate whose
  // outline rounds away would report an area of zero and rank last for a reason
  // that is an artefact of the drawing, not a fact about the world.
  const toBoxF = ([x, y]) => [(x - minX) * scale, (maxY - y) * scale];
  const toBox = ([x, y]) => [
    Math.round((x - minX) * scale * 10),
    Math.round((maxY - y) * scale * 10), // screen y grows downward
  ];
  const tol = o.tolerance * 10; // tolerance in integer tenths
  // ringArea/ringCentroid take integer tenths; feed them tenths-scaled floats so
  // the same shoelace serves both passes.
  const tenths = (ring) => ring.map(([x, y]) => [x * 10, y * 10]);

  for (const g of projected) {
    // ── measure (float) ──
    const measured = [];
    for (const rings of g.polys) {
      rings.forEach((ring, i) => {
        const t = tenths(ring.map(toBoxF));
        measured.push({ ring: t, area: ringArea(t), hole: i > 0 });
      });
    }
    const mBiggest = measured.reduce((a, b) => (b.area > a.area ? b : a), measured[0]);
    const trueArea = measured.reduce((s, r) => s + (r.hole ? -r.area : r.area), 0);
    const mc = ringCentroid(mBiggest.ring);

    // ── draw (quantized tenths) ──
    const shaped = [];
    for (const rings of g.polys) {
      const outRings = [];
      for (const ring of rings) {
        let q = ring.map(toBox);
        // Drop consecutive duplicates introduced by quantization.
        q = q.filter((p, i) => i === 0 || p[0] !== q[i - 1][0] || p[1] !== q[i - 1][1]);
        if (q.length > 1 && q[0][0] === q[q.length - 1][0] && q[0][1] === q[q.length - 1][1]) {
          q.pop();
        }
        if (q.length < 3) continue;
        // RDP over the closed ring: re-append the first point as the second
        // anchor so the simplifier cannot shave the closing corner off.
        const simplified = rdp(q.concat([q[0]]), tol);
        simplified.pop();
        if (simplified.length < 3) continue;
        outRings.push(simplified);
      }
      if (outRings.length) shaped.push(outRings);
    }

    // Ring areas: exteriors add, holes subtract. `shaped[i][0]` is the polygon's
    // exterior ring per the TopoJSON winding contract.
    const ranked = [];
    for (const rings of shaped) {
      ranked.push({ ring: rings[0], area: ringArea(rings[0]), hole: false });
      for (let i = 1; i < rings.length; i += 1) {
        ranked.push({ ring: rings[i], area: ringArea(rings[i]), hole: true });
      }
    }
    // A country whose whole outline quantizes away keeps its ENTRY with an empty
    // `d`: it is still named, still ranked, still centroidable, and the
    // instrument draws it as a dot mark. Dropping the row here is what would make
    // a top-listener microstate invisible on the map (S9 §3B).
    const biggest = ranked.length
      ? ranked.reduce((a, b) => (b.area > a.area ? b : a), ranked[0])
      : null;
    const kept = ranked.filter((r) => r === biggest || r.area >= o.minRingArea);

    g.out = {
      iso: g.iso,
      name: g.name,
      d: kept.map((r) => ringPath(r.ring)).join(''),
      centroid: [Math.round(mc[0]) / 10, Math.round(mc[1]) / 10],
      area: Math.round(Math.max(0, trueArea) * 100) / 100,
    };
  }

  // Merge duplicate ids (Natural Earth keys some dependencies under their parent
  // — e.g. Ashmore & Cartier Is. under AU 036) so one country is one path.
  for (const g of projected) {
    if (!g.out) continue;
    if (!g.iso) { other.push(g.out.d); continue; }
    const prev = byKey.get(g.iso);
    if (!prev) { byKey.set(g.iso, g.out); continue; }
    if (g.out.area > prev.area) {
      byKey.set(g.iso, { ...g.out, d: g.out.d + prev.d, area: prev.area + g.out.area });
    } else {
      byKey.set(g.iso, { ...prev, d: prev.d + g.out.d, area: prev.area + g.out.area });
    }
  }

  const countries = Array.from(byKey.values()).sort((a, b) => (a.iso < b.iso ? -1 : 1));
  // Area rank: 1 = largest. Ties break on ISO so the rank is deterministic.
  const byArea = countries.slice().sort((a, b) => (b.area - a.area) || (a.iso < b.iso ? -1 : 1));
  byArea.forEach((c, i) => { c.rank = i + 1; });

  return {
    viewBox: `0 0 ${o.width} ${height}`,
    width: o.width,
    height,
    // The exact affine the geometry was baked with, so the renderer can project a
    // runtime lon/lat (a city) into the SAME box without re-deriving anything.
    transform: {
      scale: Number(scale.toFixed(6)),
      minX: Number(minX.toFixed(9)),
      maxY: Number(maxY.toFixed(9)),
    },
    countries,
    other,
    latRange: [o.latSouth, o.latNorth],
    unmapped: unmapped.slice().sort(),
    cropped: cropped.slice().sort(),
    splitHoleWarnings,
  };
}

/** One ring → `M x y l dx dy … Z`, deltas computed in integer tenths. */
function ringPath(ring) {
  const t = (v) => {
    const s = (v / 10).toFixed(1);
    return s === '-0.0' ? '0' : s.replace(/\.0$/, '');
  };
  let out = `M${t(ring[0][0])} ${t(ring[0][1])}`;
  let px = ring[0][0];
  let py = ring[0][1];
  for (let i = 1; i < ring.length; i += 1) {
    const [x, y] = ring[i];
    out += `l${t(x - px)} ${t(y - py)}`;
    px = x;
    py = y;
  }
  return `${out}Z`;
}

// ── 6 · EMIT ─────────────────────────────────────────────────────────────────

const jsonKeyed = (entries) => `{\n${entries.map(([k, v]) => `  ${k}: ${v},`).join('\n')}\n}`;

export function moduleSource(result) {
  const { viewBox, width, height, countries, other, transform, latRange } = result;
  const paths = jsonKeyed(countries.map((c) => [c.iso, JSON.stringify(c.d)]));
  const names = jsonKeyed(countries.map((c) => [c.iso, JSON.stringify(c.name)]));
  const cents = jsonKeyed(countries.map((c) => [c.iso, `[${c.centroid[0]}, ${c.centroid[1]}]`]));
  const areas = jsonKeyed(countries.map((c) => [c.iso, String(c.area)]));
  const ranks = jsonKeyed(countries.map((c) => [c.iso, String(c.rank)]));

  return `// renderer/social/data/world-map-paths.js — GENERATED. DO NOT EDIT BY HAND.
//
// SOURCE       ${SOURCE_LABEL}
// RESOLUTION   1:50m Admin-0 countries
// PROJECTION   Equal Earth (Šavrič, Patterson & Jenny 2018), cropped to ${latRange[1]}°N … ${Math.abs(latRange[0])}°S.
// LICENSE      Public domain (Natural Earth terms).
// REGENERATE   node scripts/generate-world-map.mjs
//
// ── OWNER DECISION 2026-09-24 · EQUAL AREA ───────────────────────────────────
//
// This asset first shipped in Equal Earth (S9-EXPLORE-REDESIGN.md §3B), was
// switched to Miller cylindrical on 2026-08-26 for readability, and is back on
// Equal Earth by the owner's 2026-09-24 decision. The instrument is a
// choropleth — a surface-area encoding — and on an equal-area projection the
// amount of colour a country carries is proportional to its real size, so a
// shaded Scandinavia no longer outweighs an equally-shaded Brazil.
//
// Antarctica (AQ) is omitted, and land outside the crop band is clipped at the
// crop parallel. Both are FRAMING decisions only: no captured row can be hidden
// by them, because a row the map cannot place still ranks in the list and is
// named there as "not on map".
//
// COORDINATE SYSTEM. A ${width}×${height} box, y downward, coordinates quantized
// to tenths of a unit. One path per country, all its polygons concatenated
// (holes included — render with fill-rule="evenodd"). Deltas are relative (\`l\`)
// to keep the module small.
//
// Pure data module: exports frozen constants, imports nothing, touches no DOM.

export const WORLD_MAP_VIEWBOX = '${viewBox}';
export const WORLD_MAP_SIZE = Object.freeze([${width}, ${height}]);
export const WORLD_MAP_PROJECTION = 'equal-earth';
export const WORLD_MAP_SOURCE = ${JSON.stringify(SOURCE_LABEL)};

/**
 * The latitude band the geometry was cropped to, \`[south, north]\` in degrees.
 * A place outside it has no point on this map and is honestly unplaceable —
 * \`ll2xy()\` returns null for it rather than pinning it to the frame's edge.
 */
export const WORLD_MAP_LAT_RANGE = Object.freeze([${latRange[0]}, ${latRange[1]}]);

/**
 * The exact affine this geometry was baked with, so a runtime lon/lat (a city
 * row) lands in the SAME box as the country shapes:
 *
 *   x = (equalEarthX(lon, lat) - minX) * scale
 *   y = (maxY - equalEarthY(lat))    * scale
 *
 * \`minX\` / \`maxY\` are the MEASURED extent of the drawn land, not the crop
 * constants, so the frame closes on the outermost drawn land.
 * Re-deriving this instead of reading it is how a city ends up inside the wrong
 * country, so it is emitted rather than reconstructed.
 */
export const WORLD_MAP_TRANSFORM = Object.freeze({
  scale: ${transform.scale},
  minX: ${transform.minX},
  maxY: ${transform.maxY},
});

/** ISO 3166-1 alpha-2 → one SVG path \`d\` covering every polygon of that country. */
export const WORLD_COUNTRY_PATHS = Object.freeze(${paths});

/** ISO-2 → display name, in the vocabulary adapters/country-codes.js uses. */
export const WORLD_COUNTRY_NAMES = Object.freeze(${names});

/** ISO-2 → \`[x, y]\` centroid of the country's largest landmass, in viewBox units. */
export const WORLD_COUNTRY_CENTROIDS = Object.freeze(${cents});

/**
 * ISO-2 → PROJECTED area in viewBox units², measured after the crop.
 *
 * Deliberately projected rather than real: what it exists to answer is "can this
 * country be read as a tint at the size it is drawn", which is a question about
 * ink on the sheet. Equal Earth is equal-area, so it is also proportional to the
 * country's real surface (after the crop).
 */
export const WORLD_COUNTRY_AREA = Object.freeze(${areas});

/** ISO-2 → rank by that projected area, 1 = largest. Drives the dot rule. */
export const WORLD_COUNTRY_AREA_RANK = Object.freeze(${ranks});

/**
 * Landmasses Natural Earth carries with no ISO code (disputed or unassigned
 * territories). Drawn as unkeyed paper so the world has no holes in it; they can
 * never carry a value because there is no code to join a captured row to.
 */
export const WORLD_OTHER_LAND = Object.freeze([
${other.map((d) => `  ${JSON.stringify(d)},`).join('\n')}
]);
`;
}

// ── 7 · THE PREVIEW SNIPPET ──────────────────────────────────────────────────
//
// A standalone, themed, ramp-shaded sample the owner-preview page can inline. It
// carries its own <style> with light/dark blocks so it renders correctly opened
// on its own; it is a SAMPLE of the instrument's paint, not the instrument.

const PREVIEW_SAMPLE = Object.freeze([
  ['US', 5], ['GB', 5], ['DE', 4], ['CA', 4], ['AU', 4],
  ['NL', 3], ['SE', 3], ['FR', 3], ['BR', 3], ['MX', 2],
  ['JP', 2], ['PL', 2], ['ES', 2], ['IT', 2], ['NO', 1],
  ['DK', 1], ['IE', 1], ['NZ', 1], ['ZA', 1], ['PH', 1], ['SG', 1],
]);

/**
 * previewSvg(result) → a STANDALONE `<svg>` document that is also safe to inline
 * verbatim into the owner-preview page. It carries its own light/dark tokens and
 * its own 5-step key, so opened on its own it is a real image and pasted into a
 * page it is a real snippet. It is a SAMPLE of the instrument's paint — the
 * shaded countries are illustrative, not captured data, which the caption says.
 */
export function previewSvg(result) {
  const step = new Map(PREVIEW_SAMPLE);
  const [W, H] = [result.width, result.height];
  const KEY_H = 34;
  const shapes = result.countries.map((c) => {
    if (!c.d) return '';
    const s = step.get(c.iso);
    return `<path${s ? ` class="s${s}"` : ''} d="${c.d}" fill-rule="evenodd"/>`;
  }).filter(Boolean)
    .concat(result.other.filter(Boolean).map((d) => `<path d="${d}" fill-rule="evenodd"/>`))
    .join('\n    ');
  const swatches = [1, 2, 3, 4, 5].map((s, i) => (
    `<rect class="s${s}" x="${68 + i * 26}" y="${H + 11}" width="24" height="9"/>`
  )).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- GENERATED by scripts/generate-world-map.mjs — do not edit by hand.
     ${SOURCE_LABEL}
     Equal Earth, cropped to ${result.latRange[1]}°N … ${Math.abs(result.latRange[0])}°S
     (owner decision 2026-09-24: equal area).
     Shading is an ILLUSTRATIVE sample, not captured data.
     Regenerate: node scripts/generate-world-map.mjs -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H + KEY_H}"
     preserveAspectRatio="xMidYMid meet" role="img"
     aria-label="World map, sample five-step choropleth over ${PREVIEW_SAMPLE.length} countries">
  <style>
    svg{--wm-accent:#3b6ef5;--wm-paper:#eceef3;--wm-rule:#d3d7e0;--wm-ink:#5b6275;}
    @media (prefers-color-scheme: dark){
      svg{--wm-accent:#7fa2ff;--wm-paper:#1b1f27;--wm-rule:#2c323d;--wm-ink:#98a0b2;}
    }
    path{fill:var(--wm-paper);stroke:var(--wm-rule);stroke-width:.5;stroke-linejoin:round;}
    .s1{fill:color-mix(in oklab, var(--wm-accent) 18%, var(--wm-paper));}
    .s2{fill:color-mix(in oklab, var(--wm-accent) 34%, var(--wm-paper));}
    .s3{fill:color-mix(in oklab, var(--wm-accent) 52%, var(--wm-paper));}
    .s4{fill:color-mix(in oklab, var(--wm-accent) 74%, var(--wm-paper));}
    .s5{fill:var(--wm-accent);}
    rect{stroke:none;}
    text{font:11px ui-monospace,SFMono-Regular,Menlo,monospace;fill:var(--wm-ink);
      letter-spacing:.08em;}
  </style>
  <g>
    ${shapes}
  </g>
  <text x="0" y="${H + 19}">FEWER</text>
  ${swatches}
  <text x="${68 + 5 * 26 + 6}" y="${H + 19}">MORE</text>
</svg>
`;
}

// ── 8 · CLI ──────────────────────────────────────────────────────────────────

async function loadTopology() {
  const override = process.env.WORLD_ATLAS_JSON;
  for (const p of [override, path.join(ROOT, 'node_modules', 'world-atlas', 'countries-50m.json'), CACHE]) {
    if (!p) continue;
    try {
      return JSON.parse(await readFile(p, 'utf8'));
    } catch { /* try the next source */ }
  }
  process.stderr.write(`fetching ${SRC_URL}\n`);
  const res = await fetch(SRC_URL);
  if (!res.ok) throw new Error(`world-atlas fetch failed: ${res.status}`);
  const text = await res.text();
  await mkdir(path.dirname(CACHE), { recursive: true });
  await writeFile(CACHE, text);
  return JSON.parse(text);
}

async function main() {
  const topology = await loadTopology();
  const result = generate(topology);
  const src = moduleSource(result);
  await mkdir(path.dirname(OUT_MODULE), { recursive: true });
  await writeFile(OUT_MODULE, src);
  await mkdir(path.dirname(OUT_PREVIEW), { recursive: true });
  await writeFile(OUT_PREVIEW, previewSvg(result));
  process.stderr.write(
    `world-map-paths.js  ${result.countries.length} countries  `
    + `${(Buffer.byteLength(src) / 1024).toFixed(1)} KB  viewBox ${result.viewBox}\n`,
  );
  if (result.unmapped.length) {
    process.stderr.write(`unkeyed shapes (drawn as unkeyed paper): ${result.unmapped.join(', ')}\n`);
  }
  if (result.cropped.length) {
    process.stderr.write(
      `outside the ${result.latRange[1]}°N…${Math.abs(result.latRange[0])}°S crop `
      + `(rows for these read "not on map"): ${result.cropped.join(', ')}\n`,
    );
  }
  if (result.splitHoleWarnings.length) {
    process.stderr.write(
      `dateline-split polygon carried holes (review): ${result.splitHoleWarnings.join(', ')}\n`,
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 1;
  });
}
