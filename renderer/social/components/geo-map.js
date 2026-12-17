// components/geo-map.js — THE SHARED MAP INSTRUMENT.
//
// S9 · §3B (docs/v5-redesign/S9-EXPLORE-REDESIGN.md:581), owner-signed
// 2026-08-26. Designed once, consumed twice: Explore › Audience "where they
// listen" and Music › release detail's geography panel. Its rulings, in the
// spec's own terms, and every one of them is load-bearing:
//
//   INSPECT-ONLY.        Hover highlights and reads out; click pins. Nothing on
//                        this surface navigates, filters or mutates, and there
//                        are NO dead affordances — the two ⓘ this module used to
//                        emit into its own legend are gone (they opened a
//                        popover this module could not guarantee was booted).
//                        The one provenance door is the consumer's section
//                        header Lens.
//   MAP ↔ LIST = ONE.    Shared hover/pin state, one colour scale, one legend.
//                        The ranked list IS the exact surface; the map is its
//                        shape. `wireWorldMap` mirrors every hover and pin onto
//                        `[data-geo-row="<key>"]` inside the instrument AND
//                        reads a place out on the map when its row is hovered,
//                        so a list that opts in is linked BOTH WAYS with no
//                        second wiring. (The row→map half was missing until the
//                        S9 milestone-1 live-QA pass; §8 carries the record.)
//   REAL GEOMETRY.       Natural Earth 1:50m, projected EQUAL EARTH and cropped
//                        to 84°N … 58°S (data/world-map-paths.js). Owner decision
//                        2026-09-24: back to the equal-area projection §3B first
//                        specified (the 2026-08-26 Miller interlude is over), so
//                        the amount of colour a country carries is proportional
//                        to its real size — the property a choropleth is read by.
//   A LOG RAMP.          2026-09-24 optimize-16 (U1 item 46). The colour is the
//                        value on a LOG scale over this scope's own range, mixed
//                        continuously from paper to the caller's accent. The old
//                        five quantile steps saturated (one top step held 139 …
//                        3,563), so the United States read the same as Ireland.
//                        The legend still shows five stepped swatches, labelled
//                        with real numbers from the scale. No hardcoded domain.
//   NOTHING VANISHES.    A country too small to read as a shape gets a DOT at
//                        its centroid; a row that resolves to no place at all is
//                        counted and NAMED as "not on map". The map can never
//                        show fewer rows than the list beside it (H-1).
//   UNSHADED ≠ ZERO.     A country with no captured row is plain paper. That is
//                        "not collected", and the legend says so in words.

// L2 — NO SYNTHESIS. Handed nothing, this module returns the EMPTY STRING and
// the caller renders its own typed-absent state. It never invents a coordinate,
// a value or a country.
//
// Renderer law: vanilla ESM, pure string rendering for the markup, no `require`,
// no Node access, no `window.api`, no `await`, ZERO inline `on*` attributes.
// `wireWorldMap()` is the one DOM-touching export and it installs SCOPED
// listeners on a freshly-built subtree, the same shape as `initGeoMaps()`.
//
// STYLING. Class hooks: `.geo-c` (a country shape), `.geo-c.on-data` (one
// carrying a value), `.geo-dot` (a dot mark), `.wlegend .wramp` (the key),
// `.wviews` (the view presets). Every paint that is computed per mark (a fill)
// is inline; everything else lives in styles/11-geo-map.css.

import { escapeHtml } from '../lib.js';
import { exact } from '../adapters/_shared/format.js';
import { finiteNum } from '../lib/typed-null.js';
import { iso2Of as canonIso2 } from '../adapters/country-codes.js';
import { COUNTRY_CENTROIDS, COUNTRY_ALIASES } from './geo-world-paths.js';
import {
  WORLD_MAP_VIEWBOX,
  WORLD_MAP_SIZE,
  WORLD_MAP_TRANSFORM,
  WORLD_MAP_LAT_RANGE,
  WORLD_COUNTRY_PATHS,
  WORLD_COUNTRY_NAMES,
  WORLD_COUNTRY_CENTROIDS,
  WORLD_COUNTRY_AREA,
  WORLD_OTHER_LAND,
} from '../data/world-map-paths.js';
import { cityLL, cityLLQualified, CITY_NAME_FIXES, asciiFold } from './geo-city-match.js';
import { zip3Info } from '../data/us-zip3.js';
import { usStateOf, inUsState } from '../data/us-states.js';
import { loadCityIndex, lookupCityIn } from '../data/resolve-city.js';

// ── 1 · THE PROJECTION — EQUAL EARTH, CROPPED ────────────────────────────────
//
// The same projection the geometry module was generated with
// (scripts/generate-world-map.mjs). It has to live here as well because CITY and
// ZIP3 rows arrive as lon/lat at RUNTIME and must land in the same box as the
// country shapes — two projections would put a city inside the wrong country,
// which is the one error a geo instrument cannot survive.
//
// OWNER DECISION 2026-09-24: Equal Earth (Šavrič, Patterson & Jenny 2018),
// equal-area, replacing the 2026-08-26 Miller cylindrical. Constants and formula
// are the generator's, verbatim.

const EE_A1 = 1.340264;
const EE_A2 = -0.081106;
const EE_A3 = 0.000893;
const EE_A4 = 0.003796;
const EE_M = Math.sqrt(3) / 2;

// The framing is READ from the generated module, never re-derived: the affine
// below is the one the country shapes were baked with.
const [VW, VH] = WORLD_MAP_SIZE;

/** Equal Earth forward, degrees in, projection units out (y north-positive). */
function eeForward(lon, lat) {
  const l = (lon * Math.PI) / 180;
  const p = (Math.max(-90, Math.min(90, lat)) * Math.PI) / 180;
  const t = Math.asin(EE_M * Math.sin(p));
  const t2 = t * t;
  const t6 = t2 * t2 * t2;
  const x = (l * Math.cos(t)) / (EE_M * (EE_A1 + 3 * EE_A2 * t2 + t6 * (7 * EE_A3 + 9 * EE_A4 * t2)));
  const y = t * (EE_A1 + EE_A2 * t2 + t6 * (EE_A3 + EE_A4 * t2));
  return [x, y];
}

/** Equal Earth inverse (Newton on θ), projection units in, `[lat, lon]` out. */
function eeInverse(x, y) {
  let t = y;
  for (let i = 0; i < 20; i += 1) {
    const t2 = t * t;
    const t6 = t2 * t2 * t2;
    const f = t * (EE_A1 + EE_A2 * t2 + t6 * (EE_A3 + EE_A4 * t2)) - y;
    const fp = EE_A1 + 3 * EE_A2 * t2 + t6 * (7 * EE_A3 + 9 * EE_A4 * t2);
    const dt = f / fp;
    t -= dt;
    if (Math.abs(dt) < 1e-12) break;
  }
  const t2 = t * t;
  const t6 = t2 * t2 * t2;
  const fp = EE_A1 + 3 * EE_A2 * t2 + t6 * (7 * EE_A3 + 9 * EE_A4 * t2);
  const lon = ((EE_M * x * fp) / Math.cos(t)) * (180 / Math.PI);
  const lat = Math.asin(Math.max(-1, Math.min(1, Math.sin(t) / EE_M))) * (180 / Math.PI);
  return [lat, lon];
}

/** Box coordinates for a lon/lat, UNCHECKED against the frame (presets use it). */
function toBox(lat, lon) {
  const { scale, minX, maxY } = WORLD_MAP_TRANSFORM;
  const [px, py] = eeForward(lon, lat);
  return [(px - minX) * scale, (maxY - py) * scale];
}

/**
 * ll2xy(lat, lon) → `[x, y]` in the world map's viewBox units, or `null`.
 *
 * `null` for a non-finite pair rather than a NaN coordinate — a NaN in a `cx`
 * attribute is an invisible mark, which is a silently dropped row.
 *
 * ALSO `null` for a place OUTSIDE THE DRAWN BAND. The geometry is cropped
 * (`WORLD_MAP_LAT_RANGE`), so a place above or below it has no point on this map.
 * Clamping it to the edge would draw a mark on the wrong place; returning null
 * routes it to "not on map", where the ranked list still carries its number.
 */
export function ll2xy(lat, lon) {
  const la = finiteNum(lat);
  const lo = finiteNum(lon);
  if (la == null || lo == null) return null;
  if (la < WORLD_MAP_LAT_RANGE[0] || la > WORLD_MAP_LAT_RANGE[1]) return null;
  if (lo < -180 || lo > 180) return null;
  const [x, y] = toBox(la, lo);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < -0.5 || x > VW + 0.5 || y < -0.5 || y > VH + 0.5) return null;
  return [x, y];
}

/** xy2ll(x, y) → `[lat, lon]` for a viewBox point (the inverse of ll2xy). */
export function xy2ll(x, y) {
  const fx = finiteNum(x);
  const fy = finiteNum(y);
  if (fx == null || fy == null) return null;
  const { scale, minX, maxY } = WORLD_MAP_TRANSFORM;
  const ll = eeInverse(fx / scale + minX, maxY - fy / scale);
  return Number.isFinite(ll[0]) && Number.isFinite(ll[1]) ? ll : null;
}

// ── 2 · ISO RECONCILIATION ───────────────────────────────────────────────────

/** Folded Natural Earth display name → ISO-2 (the atlas's own vocabulary). */
const NE_NAME_TO_ISO = (() => {
  const m = new Map();
  for (const [iso, nm] of Object.entries(WORLD_COUNTRY_NAMES)) m.set(asciiFold(nm), iso);
  return m;
})();

/**
 * isoOf(name, code) → ISO-3166-1 alpha-2, or `null`.
 *
 * Both fields are tried because the platforms disagree about what a "country"
 * field holds (Apple: ISO-3 + full name; Amazon: ISO-2 in both; Spotify: a
 * proper name). 2026-09-24 optimize-16 (U1 item 45): resolved through the ONE
 * canonical identity table (adapters/country-codes.js, full ISO 3166-1) and then
 * the atlas's own names, so Bahrain, Malta, Hong Kong, Andorra, Curaçao,
 * Liechtenstein and Mauritius place. The older 1:110m alias table stays as the
 * last resort only. `null` is a real answer and the caller must honour it: the
 * row becomes NOT-ON-MAP and is named, never guessed at and never dropped.
 */
export function isoOf(name, code) {
  const tryOne = (raw) => {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = s.toUpperCase();
    if (/^[A-Z]{2}$/.test(u) && (WORLD_COUNTRY_PATHS[u] || COUNTRY_CENTROIDS[u])) return u;
    const canon = canonIso2({ code: s, name: s });
    if (canon) return canon;
    return NE_NAME_TO_ISO.get(asciiFold(s)) || COUNTRY_ALIASES[s.toLowerCase()] || null;
  };
  return tryOne(code) || tryOne(name) || null;
}

/**
 * Centroid `[lat, lon]` for an ISO-2 code, or `null`.
 *
 * Derived from the atlas's own centroid (the centre of the country's largest
 * landmass, WORLD_COUNTRY_CENTROIDS) through the inverse projection, so it
 * covers every country the map draws and agrees with the shape exactly. The old
 * 177-entry table is the fallback for a code the atlas does not draw.
 */
export function countryLL(iso) {
  const k = String(iso || '').toUpperCase();
  const c = WORLD_COUNTRY_CENTROIDS[k];
  if (c) {
    const ll = xy2ll(c[0], c[1]);
    if (ll) return [Math.round(ll[0] * 100) / 100, Math.round(ll[1] * 100) / 100];
  }
  const o = COUNTRY_CENTROIDS[k];
  return o ? [o[0], o[1]] : null;
}

/** The country's own centroid in viewBox units — the dot mark's anchor. */
function countryXY(iso) {
  const c = WORLD_COUNTRY_CENTROIDS[String(iso || '').toUpperCase()];
  if (c) return [c[0], c[1]];
  const ll = countryLL(iso);
  return ll ? ll2xy(ll[0], ll[1]) : null;
}

// ── 2b · CITY RESOLUTION — overrides, then the real gazetteer ────────────────
//
// 2026-09-24 optimize-16 (U1 items 42 + 48). Cities used to be placed ONLY
// through the 24-entry hand table in geo-city-match.js, so on real captures
// Apple placed 15 of 278 city rows and Spotify 12 of 50. They now resolve
// through the GeoNames gazetteer (data/city-gazetteer.js via resolve-city.js),
// in this order:
//
//   1. a CONTEXT-QUALIFIED override ("kansas city|us · ks") — the hand table's
//      disambiguation decisions, which is what it was always for;
//   2. the gazetteer, narrowed to the row's own US STATE when the row carries
//      one (Spotify "KS", Apple "Kansas") — so Lawrence KS is not Lawrence MA
//      and Anderson SC is not Anderson IN. A state that holds no candidate is a
//      refusal, not a fallback to the national winner;
//   3. a BARE override, still refused when the row's country disagrees;
//   4. the gazetteer scoped to the row's country (most populous in-country);
//   5. a coordinate the adapter already attached.
//
// A row with no country and a name several countries share stays unplaced —
// resolve-city.js never breaks a cross-country tie by population, and neither
// does this. The one exception is a row whose region is a US state code or
// name: the state narrows the candidates to that state's box.
//
// THE GAZETTEER LOADS LAZILY (≈1.5 MB, dynamic import inside resolve-city.js).
// The first call that needs it starts the load; until it lands a city resolves
// through steps 1, 3 and 5 only and is marked pending. When the index arrives,
// every map drawn with pending rows is re-resolved and re-drawn IN PLACE by this
// module (see `_refreshPendingMaps`) — the consumer does nothing. Every later
// render resolves synchronously.

let _cityIndex = null;
let _cityIndexPromise = null;

/**
 * whenCityIndexReady() → Promise of the built index (or null if it could not
 * load). Starts the load on first call. Adapters that resolve cities before
 * render (release geography, Explore's song geography) await it.
 */
export function whenCityIndexReady() {
  if (_cityIndex) return Promise.resolve(_cityIndex);
  if (!_cityIndexPromise) {
    _cityIndexPromise = Promise.resolve()
      .then(() => loadCityIndex())
      .then((idx) => {
        _cityIndex = idx || null;
        _refreshPendingMaps();
        return _cityIndex;
      }, () => {
        // A failed load is not "no such city": reset so a later call can retry,
        // and leave every pending row honestly unplaced meanwhile.
        _cityIndexPromise = null;
        return null;
      });
  }
  return _cityIndexPromise;
}

/** Test seam: is the gazetteer index loaded? */
export function cityIndexReady() {
  return !!_cityIndex;
}

function _gazetteerLL(name, iso, state) {
  const idx = _cityIndex;
  if (!idx) return null;
  const names = [name];
  const fix = CITY_NAME_FIXES[asciiFold(name)];
  if (fix) names.push(fix);
  // A US state narrows the question to the US even when the row carried no
  // country (Spotify writes '' for some US cities but always writes the state).
  const cc = iso || (state ? 'US' : null);
  for (const nm of names) {
    const r = lookupCityIn(idx, nm, cc || undefined);
    const cands = r && Array.isArray(r.candidates) ? r.candidates : [];
    if (cc === 'US' && state) {
      const inState = cands.filter((c) => c.countryCode === 'US' && inUsState(state, c.lat, c.lon));
      if (inState.length) return [inState[0].lat, inState[0].lon];
      continue; // the state says "not these" — never the national winner
    }
    if (r && r.status === 'hit' && r.match) return [r.match.lat, r.match.lon];
  }
  return null;
}

/**
 * cityPlace(row) → `{ ll: [lat, lon] | null, pending: boolean }`.
 *
 * `row` is `{ name, code, region, lat?, lon? }` as a ranked list carries it.
 * `pending` is true only when the row is unresolved AND the gazetteer has not
 * loaded yet — i.e. the answer may change, and the map will redraw itself.
 */
export function cityPlace(row) {
  const r = row || {};
  const name = r.name;
  if (!String(name == null ? '' : name).trim()) return { ll: null, pending: false };
  const iso = isoOf(null, r.code);
  const state = (iso === 'US' || !iso) ? usStateOf(r.region) : null;
  const ctxRegion = state ? state.toLowerCase() : (r.region ? String(r.region).toLowerCase() : '');
  const regionCtx = iso && ctxRegion ? `${iso.toLowerCase()} · ${ctxRegion}` : null;

  // Only a CONTEXT-QUALIFIED override is taken first, so a state-scoped
  // gazetteer answer can still win over a bare hand coordinate.
  const qualified = regionCtx ? cityLLQualified(name, regionCtx) : null;
  if (qualified) return { ll: qualified, pending: false };
  const gz = _gazetteerLL(name, iso, state);
  if (gz) return { ll: gz, pending: false };
  if (!state || !_cityIndex) {
    const bare = cityLL(name, r.code) || cityLL(name, iso);
    if (bare) return { ll: bare, pending: false };
  }
  if (finiteNum(r.lat) != null && finiteNum(r.lon) != null) return { ll: [r.lat, r.lon], pending: false };
  if (!_cityIndex) {
    whenCityIndexReady();
    return { ll: null, pending: true };
  }
  return { ll: null, pending: false };
}

/** Convenience: `[lat, lon]` or null (see `cityPlace`). */
export function cityLatLon(row) {
  return cityPlace(row).ll;
}

/**
 * cityCountry(row) → ISO-3166-1 alpha-2 string, or null.
 *
 * 2026-09-24 optimize-16 C2: the city→country attribution the release
 * geography side panel uses to scope its city list, resolved through the SAME
 * facts the map places pins with (retires data/world-cities.js + matchCities).
 * Order: the row's own captured country → a US state in `region` → the
 * GeoNames gazetteer (with CITY_NAME_FIXES). A name that exists in several
 * countries stays null unless every candidate agrees — never a population
 * guess. Call after `whenCityIndexReady()`; before the index loads, a row with
 * no captured country or state resolves to null.
 */
export function cityCountry(row) {
  const r = row || {};
  const name = String(r.name == null ? '' : r.name).trim();
  if (!name) return null;
  const iso = isoOf(null, r.code);
  if (iso) return iso;
  if (usStateOf(r.region)) return 'US';
  const idx = _cityIndex;
  if (!idx) return null;
  const names = [name];
  const fix = CITY_NAME_FIXES[asciiFold(name)];
  if (fix) names.push(fix);
  for (const nm of names) {
    const res = lookupCityIn(idx, nm);
    if (res && res.status === 'hit' && res.match) return res.match.countryCode || null;
    const cands = res && Array.isArray(res.candidates) ? res.candidates : [];
    if (cands.length && cands.every((c) => c.countryCode === cands[0].countryCode)) {
      return cands[0].countryCode || null;
    }
    if (cands.length) return null; // genuinely ambiguous across countries
  }
  return null;
}

// ── 3 · THE RAMP — LOG-SCALED OVER THE SCOPE'S OWN RANGE ─────────────────────

/** How many swatches the legend's key shows. */
export const RAMP_STEPS = 5;

/**
 * choroplethBreaks(values) → ascending QUANTILE upper bounds, at most
 * `RAMP_STEPS`. Retained as a pure utility (and its tests): the map's own fill
 * no longer steps on quantiles — see `logScale` below — because quantile steps
 * saturated on real data (one top step spanned 139 … 3,563 listeners).
 */
export function choroplethBreaks(values) {
  const v = (Array.isArray(values) ? values : [])
    .map((n) => finiteNum(n))
    .filter((n) => n != null && n >= 0)
    .sort((a, b) => a - b);
  if (!v.length) return [];
  const distinct = Array.from(new Set(v));
  if (distinct.length <= RAMP_STEPS) return distinct;
  const out = [];
  for (let i = 1; i <= RAMP_STEPS; i += 1) {
    const idx = Math.min(v.length - 1, Math.max(0, Math.ceil((v.length * i) / RAMP_STEPS) - 1));
    const b = v[idx];
    if (!out.length || b > out[out.length - 1]) out.push(b);
  }
  return out;
}

/** stepOf(value, breaks) → 0-based step index, or `null` when unencodable. */
export function stepOf(value, breaks) {
  const v = finiteNum(value);
  if (v == null || !Array.isArray(breaks) || !breaks.length) return null;
  for (let i = 0; i < breaks.length; i += 1) if (v <= breaks[i]) return i;
  return breaks.length - 1;
}

/**
 * logScale(values) → `{ min, max, t(v) }` or `null` when there is nothing to
 * scale.
 *
 * The domain is the smallest and largest POSITIVE value in THIS scope, every
 * render — never a fixed domain. `t(v)` is where `v` sits between them on a log
 * axis, 0 … 1: a country with 3 listeners and one with 3,563 are now visibly
 * different colours, and so are 30 and 300, where five quantile steps had put
 * the whole top fifth in one colour. A value of 0 (a real zero) sits at 0 with
 * the smallest; a single distinct value gets the full accent.
 */
export function logScale(values) {
  const pos = (Array.isArray(values) ? values : [])
    .map((n) => finiteNum(n))
    .filter((n) => n != null && n > 0);
  const any = (Array.isArray(values) ? values : []).some((n) => finiteNum(n) != null);
  if (!pos.length) return any ? { min: 0, max: 0, t: () => 0 } : null;
  const min = Math.min(...pos);
  const max = Math.max(...pos);
  const span = Math.log(max) - Math.log(min);
  const t = (v) => {
    const n = finiteNum(v);
    if (n == null || n <= 0) return 0;
    if (!(span > 0)) return 1;
    return Math.max(0, Math.min(1, (Math.log(n) - Math.log(min)) / span));
  };
  return { min, max, t };
}

/** A tick value on the log scale, rounded to two significant figures. */
function tickValue(min, max, f) {
  if (f <= 0) return min;
  if (f >= 1) return max;
  const v = Math.exp(Math.log(min) + f * (Math.log(max) - Math.log(min)));
  if (v < 10) return Math.round(v);
  const mag = 10 ** (Math.floor(Math.log10(v)) - 1);
  return Math.round(v / mag) * mag;
}

/**
 * The paint for a scale position `t` (0 … 1) in hue `color`, over the map's own
 * paper (`--geo-paper`, declared on `.wmap` and `.wlegend` in 11-geo-map.css so
 * the land and the ramp can never drift onto two different grounds). The top of
 * the scale is the accent itself.
 */
function rampPaint(t, color) {
  const pct = Math.round(14 + 86 * Math.max(0, Math.min(1, t)));
  return pct >= 100 ? color : `color-mix(in oklab, ${color} ${pct}%, var(--geo-paper))`;
}

/**
 * The hairline an ON-DATA country carries at rest (S9 live-QA milestone-1 ·
 * defect 7). It says only MEMBERSHIP ("this country has a captured row"); the
 * fill carries the value. `clear()` restores this pair inline rather than
 * blanking it, because the highlight is written inline.
 */
const ON_DATA_STROKE = 'var(--rule-strong)';
const ON_DATA_WIDTH = '0.7';

/**
 * The radius of a dot mark, in viewBox units at the WORLD view. Constant BY
 * DESIGN: the value is carried by the fill and only by the fill, so there is one
 * scale on the map. When the view zooms (a region preset, the data fit) the
 * radius is divided by the zoom so a dot stays the same size on screen.
 */
export const DOT_R = 6; // ≈ 4px radius on a ~700px-wide map: a legible bubble, not a speck

/**
 * A country whose projected area is under this many viewBox units² cannot be
 * read as a tint at the sizes this instrument renders at, so it takes a dot
 * mark instead. Equal Earth is equal-area, so this is a statement about real
 * surface, applied identically everywhere on the map.
 */
export const SHADE_MIN_AREA = 18;

// ── 4 · PLACEMENT ────────────────────────────────────────────────────────────

/**
 * placePoints(points) → `{ placed, unplaced }`.
 *
 * A row with no coordinate, or with a value the ramp cannot encode, goes to
 * `unplaced` WITH ITS NAME. That list is the map's own audit trail and it is
 * rendered — the map can never show fewer rows than the ranked list beside it.
 */
export function placePoints(points) {
  const placed = [];
  const unplaced = [];
  for (const p of (Array.isArray(points) ? points : [])) {
    if (!p) continue;
    const v = finiteNum(p.value);
    const xy = v == null
      ? null
      : (ll2xy(p.lat, p.lon) || (p.kind === 'country' ? countryXY(p.iso) : null));
    if (!xy) { unplaced.push(p); continue; }
    placed.push({ ...p, value: v, x: xy[0], y: xy[1], w: v, members: 1, names: [p.name] });
  }
  return { placed, unplaced };
}

/**
 * clusterPoints(placed, radius) → merged points.
 *
 * `radius` is a merge distance in viewBox units; 0 is off. Merging is
 * value-weighted and largest-first, and a merged point keeps EVERY member name —
 * a cluster that cannot say what it absorbed is an aggregate with no record.
 * A signed `delta` (movement mode) is summed with the value, so a merged dot's
 * direction is the direction of its members' net change.
 */
export function clusterPoints(placed, radius) {
  const r = finiteNum(radius);
  if (r == null || r <= 0) return placed.slice();
  const acc = [];
  for (const p of placed.slice().sort((a, b) => b.value - a.value)) {
    const hit = acc.find((q) => q.kind === p.kind && Math.hypot(q.x - p.x, q.y - p.y) <= r);
    if (hit) {
      const w = hit.w + p.value;
      if (w > 0) {
        hit.x = (hit.x * hit.w + p.x * p.value) / w;
        hit.y = (hit.y * hit.w + p.y * p.value) / w;
      }
      hit.value += p.value;
      hit.w = w;
      if (finiteNum(hit.delta) != null || finiteNum(p.delta) != null) {
        hit.delta = (finiteNum(hit.delta) || 0) + (finiteNum(p.delta) || 0);
      }
      hit.members += 1;
      hit.names.push(p.name);
    } else {
      acc.push({ ...p });
    }
  }
  return acc;
}

// ── 5 · PAINT SAFETY ─────────────────────────────────────────────────────────
//
// The caller supplies an accent string that ends up inside `fill=` / `style=`.
// Escaping stops an attribute break-out; it does not stop `url(https://…)` from
// becoming a network fetch out of a paint property. The allowlist keeps every
// form a caller actually passes and falls back to the first chart token.
// 2026-09-25 optimize-16: function bodies also refuse quotes and <>& so a
// future org/user colour can never break out of the attribute.

const PAINT_OK = /^(?:var\(--[a-z0-9-]+\)|url\(#[A-Za-z][\w:.-]*\)|#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color|color-mix)\([^()"'<>&]*(?:\([^()"'<>&]*\))?[^()"'<>&]*\)|[a-zA-Z]+)$/;

/** A paint value that is safe to place in a `fill=` / `style=` attribute. */
export function safePaint(value, fallback = 'var(--chart-1)') {
  const s = String(value == null ? '' : value).trim();
  return PAINT_OK.test(s) ? s : fallback;
}

/** Gain / loss hues for movement mode — the product's own good/bad tokens. */
const GAIN = 'var(--good)';
const LOSS = 'var(--bad)';

// ── 6 · THE HONESTY NOTES ────────────────────────────────────────────────────
//
// The sentences behind the CONSUMER's section-header ⓘ. They are composed per
// render because they quote real numbers (the scale's own range, the count and
// names of rows that reached no place), and a static registry entry cannot say
// that. Both consumers read them through `worldMapNotes()`.
//
// THIS MODULE REGISTERS NO POP KEY AND EMITS NO ⓘ OF ITS OWN.

/** @type {Map<string, {kicker: string, parts: string[], meta: string}>} */
const _NOTES = new Map();

function _setNote(id, slot, kicker, parts, meta) {
  const key = `${id}:${slot}`;
  const clean = parts.filter(Boolean);
  if (!clean.length) { _NOTES.delete(key); return null; }
  _NOTES.set(key, { kicker, parts: clean, meta: meta || '' });
  return key;
}

/** The composed sentences behind one map's provenance door. */
export function worldMapNotes(id, slot = 'scale') {
  return _NOTES.get(`${id}:${slot}`) || null;
}

// ── 7 · VIEWS — THE DATA FIT AND THREE REGION PRESETS ────────────────────────
//
// 2026-09-24 optimize-16 (U1 item 46). The map opens FITTED to the places it
// actually has (a US-only Pandora capture opens on the US, not on an ocean of
// unshaded paper), and three small presets — World · N. America · Europe — are
// one click away. A view is a viewBox; nothing is re-projected, no mark moves,
// and the unshaded-land statement still holds for everything outside the frame.

/** A lon/lat rectangle → its projected box (sampled: the meridians curve). */
function regionBox(lonW, lonE, latS, latN) {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (let i = 0; i <= 8; i += 1) {
    for (let j = 0; j <= 8; j += 1) {
      const [x, y] = toBox(latS + ((latN - latS) * j) / 8, lonW + ((lonE - lonW) * i) / 8);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  return [x0, y0, x1 - x0, y1 - y0];
}

/** Grow a box to the frame's aspect, keep it at least `minW` wide, clamp it inside. */
function frameBox(b, minW = 190) {
  let [x, y, w, h] = b;
  const R = VW / VH;
  const cx = x + w / 2;
  const cy = y + h / 2;
  w = Math.max(w, minW);
  h = Math.max(h, 1);
  if (w / h < R) w = h * R; else h = w / R;
  if (w > VW) { w = VW; h = VH; }
  x = Math.min(Math.max(0, cx - w / 2), VW - w);
  y = Math.min(Math.max(0, cy - h / 2), VH - h);
  return [x, y, w, h].map((n) => Math.round(n * 10) / 10);
}

const VIEWS = Object.freeze({
  world: Object.freeze([0, 0, VW, VH]),
  na: Object.freeze(frameBox(regionBox(-168, -52, 7, 72))),
  eu: Object.freeze(frameBox(regionBox(-25, 45, 34, 71))),
});
const VIEW_LABELS = Object.freeze({ fit: 'Fit', world: 'World', na: 'N. America', eu: 'Europe' });

/** The bounding box of a country's LARGEST ring (its mainland), cached. */
const _MAINLAND = new Map();
function mainlandBox(iso) {
  if (_MAINLAND.has(iso)) return _MAINLAND.get(iso);
  const d = WORLD_COUNTRY_PATHS[iso] || '';
  let best = null;
  for (const seg of d.split('M').slice(1)) {
    const nums = seg.replace(/[lZ]/g, ' ').trim().split(/\s+/).map(Number);
    if (nums.length < 6 || nums.some((n) => !Number.isFinite(n))) continue;
    let x = nums[0]; let y = nums[1];
    let x0 = x; let x1 = x; let y0 = y; let y1 = y; let area = 0;
    for (let i = 2; i + 1 < nums.length; i += 2) {
      const nx = x + nums[i]; const ny = y + nums[i + 1];
      area += x * ny - nx * y;
      x = nx; y = ny;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    area = Math.abs(area + x * nums[1] - nums[0] * y) / 2;
    if (!best || area > best.area) best = { area, box: [x0, y0, x1, y1] };
  }
  const out = best ? best.box : null;
  _MAINLAND.set(iso, out);
  return out;
}

/** The fitted view for a set of shaded ISOs and dot marks. */
function fitView(shadedIsos, marks) {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  const add = (a, b, c, d) => { x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d); };
  for (const iso of shadedIsos) {
    const b = mainlandBox(iso);
    if (b) add(b[0], b[1], b[2], b[3]);
  }
  for (const m of marks) add(m.x - 8, m.y - 8, m.x + 8, m.y + 8);
  if (!Number.isFinite(x0)) return VIEWS.world.slice();
  const padX = (x1 - x0) * 0.08 + 6;
  const padY = (y1 - y0) * 0.08 + 6;
  return frameBox([x0 - padX, y0 - padY, x1 - x0 + 2 * padX, y1 - y0 + 2 * padY]);
}

const sameView = (a, b) => a.every((n, i) => Math.abs(n - b[i]) < 0.5);

// ── 8 · THE MARKUP ───────────────────────────────────────────────────────────

const DEFAULTS = Object.freeze({
  id: 'wmap',
  color: 'var(--chart-1)',
  cluster: 0,
  clusterName: '',
  legendTip: '',
  note: '',
  label: '',
  diverging: null,
  timeline: null,
});

const n1 = (v) => Number(v).toFixed(1);
const geoKey = (p) => String(p.iso || p.name || '').trim().toLowerCase();

/**
 * resolveRows(rows) — split the caller's points into the three fates the spec
 * allows: a SHADED country shape, a DOT mark, or NOT ON MAP.
 *
 * Exported for the tests, which assert the dot rule fires on the smallest-area
 * band and that nothing is ever dropped.
 */
export function resolveRows(points) {
  const shapes = [];
  const dots = [];
  const offMap = [];
  for (const p of (Array.isArray(points) ? points : [])) {
    if (!p) continue;
    const v = finiteNum(p.value);
    if (v == null) { offMap.push(p); continue; }
    const row = { ...p, value: v };
    const iso = p.kind === 'country' && p.iso ? String(p.iso).toUpperCase() : null;
    if (iso && WORLD_COUNTRY_PATHS[iso] && (WORLD_COUNTRY_AREA[iso] || 0) >= SHADE_MIN_AREA) {
      shapes.push({ ...row, iso });
      continue;
    }
    const xy = ll2xy(p.lat, p.lon) || (iso ? countryXY(iso) : null);
    if (!xy) { offMap.push(p); continue; }
    dots.push({ ...row, iso, x: xy[0], y: xy[1], w: v, members: 1, names: [p.name] });
  }
  return { shapes, dots, offMap };
}

/** Maps drawn while the gazetteer was still loading: id → their inputs. */
const _PENDING_MAPS = new Map();

// ── 7b · THE TIME SCRUBBER (Map I, 2026-09-24 optimize-16) ───────────────────
//
// The owner scrubs through the platform's stored captures and watches where the
// listeners are. Its rules, every one of them a refusal:
//   · A STOP IS A CAPTURE. The caller hands the real capture dates; no day
//     between two captures is drawn, and the ticks sit at their real distance
//     apart in time.
//   · ONE PLATFORM, ONE WINDOW. The caller builds a series per platform, per
//     window (explore-audience-adapter.js `buildGeoTimeline`); this module never
//     merges two series.
//   · NOT CAPTURED ≠ 0. A place missing from a stop is plain paper on that
//     frame, the same "no captured rows" the legend already names.
//   · ONE SCALE. Every stop is coloured on one log scale over all of them, so
//     the same colour is the same number on every date.
//   · MOTION IS OPACITY. Moving between stops fades the next frame in over the
//     last one; reduced motion swaps it in one step.
// With a single stop there is nothing to scrub: a one-line note says so.

/** id → the registered series ({ key, platformLabel, stops, scaleValues, opts }). */
const _TIMELINES = new Map();
/** id → { key, at } — where the owner left the scrubber, across re-renders. */
const _SCRUB_POS = new Map();

const SCRUB_HOLD_MS = 1100; // how long play rests on each capture
const SCRUB_FADE_MS = 340;  // fallback end of the crossfade (--dur-slow + a frame)

const dayNum = (iso) => {
  const t = Date.parse(`${String(iso || '').slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor(t / 86400000) : null;
};

/** Validate the caller's series; `null` when there is none. */
function readTimeline(t) {
  if (!t || typeof t !== 'object' || !Array.isArray(t.stops)) return null;
  const stops = t.stops.filter((s) => s && s.capturedAt && Array.isArray(s.points)
    && s.points.some(Boolean));
  const values = [];
  for (const s of stops) {
    for (const p of s.points) {
      const v = p ? finiteNum(p.value) : null;
      if (v != null) values.push(v);
    }
  }
  // Tick positions: real distance in days, oldest at 0, latest at 1. Dates the
  // parser cannot read fall back to even spacing for the whole series rather
  // than a guessed date.
  const days = stops.map((s) => dayNum(s.capturedAt));
  const ok = days.every((d) => d != null) && stops.length > 1 && days[days.length - 1] > days[0];
  const span = ok ? days[days.length - 1] - days[0] : 0;
  const frac = stops.map((_, i) => (ok
    ? (days[i] - days[0]) / span
    : (stops.length > 1 ? i / (stops.length - 1) : 1)));
  return {
    key: String(t.key || ''),
    platformLabel: t.platformLabel ? String(t.platformLabel) : '',
    listsNote: t.listsNote ? String(t.listsNote) : '',
    // 2026-09-25 optimize-16 w2a1 (u26): the caller's ranked lists follow the
    // scrubber (they re-render on `wscrub:change`), so no "the lists show the
    // latest capture" line is printed.
    listsFollow: t.listsFollow === true,
    stops,
    frac,
    scaleValues: values,
  };
}

/** The stop to draw first: where the owner left it, else the latest. */
function rememberedStop(id, tl) {
  const last = tl.stops.length - 1;
  const pos = _SCRUB_POS.get(id);
  if (!pos || pos.key !== tl.key) return last;
  const i = tl.stops.findIndex((s) => s.capturedAt === pos.at);
  return i >= 0 ? i : last;
}

/** The words a stop reads out: "28 days ending Sep 20 2026", then the rest. */
function stopText(tl, i) {
  const s = tl.stops[i] || {};
  const lead = s.lead ? String(s.lead) : 'captured';
  const date = s.date ? String(s.date) : String(s.capturedAt || '');
  const miss = s.missing ? String(s.missing) : '';
  const count = `capture ${i + 1} of ${tl.stops.length}`;
  const valuetext = [`${lead} ${date}`, tl.platformLabel, count, miss].filter(Boolean).join(', ');
  return { lead, date, miss, count, valuetext };
}

const PLAY_GLYPH = '<svg class="wscrub-ico wscrub-ico--play" viewBox="0 0 24 24" width="14" height="14"'
  + ' aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/></svg>';
const PAUSE_GLYPH = '<svg class="wscrub-ico wscrub-ico--pause" viewBox="0 0 24 24" width="14" height="14"'
  + ' aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.2" fill="currentColor"/>'
  + '<rect x="14" y="4.5" width="4" height="15" rx="1.2" fill="currentColor"/></svg>';

/**
 * The scrubber's markup (≥ 2 stops), the one-line note (exactly 1 stop), or
 * nothing. A glass `.cpill` holds the two controls; the words sit beside it on
 * the page's own ground, never on the translucency.
 */
function timelineHTML(id, tl, idx) {
  if (!tl) return '';
  if (tl.stops.length === 1) {
    return '<p class="wscrub-once">Only one capture so far — the map will animate once there are two.</p>';
  }
  if (tl.stops.length < 2 || idx < 0) return '';
  const n = tl.stops.length;
  const t = stopText(tl, idx);
  const ticks = tl.frac.map((f, i) => `<span class="wscrub-tick${i === idx ? ' on' : ''}"`
    + ` style="--x:${f.toFixed(4)}" data-i="${i}" aria-hidden="true"></span>`).join('');
  const s = tl.stops[idx];
  // 2026-09-25 optimize-16 w2a1 (u26): the scrubber is CONTENT, so it is never
  // glass (§2.1: glass is chrome only; tests/no-content-glass.test.js). The
  // knob carries its capture date, and the track's two ends are labelled with
  // the first and last capture dates (§5.5 "knob labels are capture dates").
  const first = tl.stops[0];
  const last = tl.stops[n - 1];
  const dayOf = (st) => (st && st.date ? String(st.date) : String((st && st.capturedAt) || '').slice(0, 10));
  return `<div class="wscrub" data-wscrub="${escapeHtml(id)}" data-i="${idx}" data-n="${n}">`
    + '<div class="wscrub-cap"><div class="wscrub-in">'
    + '<button type="button" class="wscrub-play" data-action="wscrub-play" aria-pressed="false"'
    + ` aria-label="${escapeHtml(`Play through ${n} captures`)}">${PLAY_GLYPH}${PAUSE_GLYPH}</button>`
    + '<div class="wscrub-track" role="slider" tabindex="0"'
    + ` aria-label="${escapeHtml(`Capture date${tl.platformLabel ? `, ${tl.platformLabel}` : ''}`)}"`
    + ` aria-valuemin="0" aria-valuemax="${n - 1}" aria-valuenow="${idx}"`
    + ` aria-valuetext="${escapeHtml(t.valuetext)}">`
    + '<span class="wscrub-rail" aria-hidden="true"></span>'
    + ticks
    + `<span class="wscrub-thumbrail" style="--p:${tl.frac[idx].toFixed(4)}" aria-hidden="true">`
    + `<span class="wscrub-thumb"></span><span class="wscrub-knob">${escapeHtml(dayOf(s))}</span></span>`
    + '</div></div>'
    + `<div class="wscrub-ends" aria-hidden="true"><span>${escapeHtml(dayOf(first))}</span><span>${escapeHtml(dayOf(last))}</span></div>`
    + '</div>'
    + '<p class="wscrub-read">'
    + `<span class="wscrub-lead">${escapeHtml(t.lead)}</span> `
    + `<time class="wscrub-date" datetime="${escapeHtml(String(s.capturedAt).slice(0, 10))}">`
    + `${escapeHtml(t.date)}</time>`
    + (tl.platformLabel ? `<span class="wscrub-plat"> · ${escapeHtml(tl.platformLabel)}</span>` : '')
    + `<span class="wscrub-count"> · ${escapeHtml(t.count)}</span>`
    + `<span class="wscrub-miss">${t.miss ? ` · ${escapeHtml(t.miss)}` : ''}</span>`
    + (tl.listsFollow ? '' : `<span class="wscrub-past"${idx === n - 1 ? ' hidden' : ''}>`
      + ` · ${escapeHtml(tl.listsNote || 'the lists below show the latest capture')}</span>`)
    + '</p>'
    + '</div>';
}

/** Re-resolve city points drawn before the gazetteer landed. */
function resolvePending(points) {
  return points.map((p) => {
    if (!p || !p._pending) return p;
    const ll = cityLatLon(p._pending);
    if (!ll) return p;
    const next = { ...p, lat: ll[0], lon: ll[1] };
    delete next._pending;
    return next;
  });
}

/**
 * worldMapHTML(points, opts) → the instrument's markup, or `''`.
 *
 * points: `[{ lat, lon, value, name, sub, kind: 'country'|'city', iso, approx, delta }]`
 *         `lat`/`lon` may be null — a country row falls back to its own
 *         centroid, and anything that still resolves to nowhere is counted and
 *         NAMED as "not on map". `delta` (optional, signed) switches the map to
 *         a DIVERGING ramp: `value` is the magnitude, the sign picks gain/loss.
 * opts:   `{ id, color, cluster, clusterName, legendTip, note, label, diverging }`
 *         `cluster` is a merge radius in viewBox units (0 = off) applied to dot
 *         marks only — a shaded country is a shape and cannot be merged.
 *         `clusterName` may be a function `(names, value) => string|null`; a
 *         cluster it declines to name falls back to "<largest> + N more".
 *         `diverging` forces (true) or suppresses (false) the gain/loss ramp;
 *         by default it is on exactly when a point carries a signed `delta`.
 *
 * `''` when there is not one row to draw. The caller renders its own
 * typed-absent state — an empty world with a scale key would claim a
 * measurement was made.
 */
/* The plain (no-data) land, built once: every country's inert path in
   WORLD_COUNTRY_PATHS order, plus the other land. */
let _landPlain = null;
function landPlain() {
  if (_landPlain) return _landPlain;
  const order = [];
  const html = new Map();
  for (const iso of Object.keys(WORLD_COUNTRY_PATHS)) {
    const d = WORLD_COUNTRY_PATHS[iso];
    if (!d) continue;
    order.push(iso);
    html.set(iso, `<path class="land geo-c" data-iso="${escapeHtml(iso)}" fill-rule="evenodd"`
      + ` d="${d}"/>`);
  }
  const other = WORLD_OTHER_LAND.map((d) => `<path class="land geo-c" fill-rule="evenodd" d="${d}"/>`).join('');
  _landPlain = { order, html, other };
  return _landPlain;
}

/* The assembled land for one set of shaded countries, memoised by their
   exact markup (a small LRU: a page shows a handful of maps). */
const _LAND_MEMO = new Map();
const LAND_MEMO_MAX = 8;
function landFor(hitHtml) {
  const P = landPlain();
  let key = '';
  for (const iso of P.order) { const h = hitHtml.get(iso); if (h) key += h; }
  const hit = _LAND_MEMO.get(key);
  if (hit != null) { _LAND_MEMO.delete(key); _LAND_MEMO.set(key, hit); return hit; }
  let out = '';
  for (const iso of P.order) out += hitHtml.get(iso) || P.html.get(iso);
  out += P.other;
  _LAND_MEMO.set(key, out);
  if (_LAND_MEMO.size > LAND_MEMO_MAX) _LAND_MEMO.delete(_LAND_MEMO.keys().next().value);
  return out;
}

export function worldMapHTML(points, opts) {
  const given = Array.isArray(points) ? points.filter(Boolean) : [];
  const o = { ...DEFAULTS, ...(opts || {}) };
  const id = String(o.id || DEFAULTS.id);
  const color = safePaint(o.color);

  // Map I — the time scrubber. With two or more dated stops the map draws the
  // stop it is scrubbed to (the latest, first time) on ONE scale shared by
  // every stop, so a colour means the same number on every date.
  const tl = o._frame ? null : readTimeline(o.timeline);
  let stopIdx = -1;
  let rows = given;
  if (tl && tl.stops.length >= 2) {
    stopIdx = rememberedStop(id, tl);
    rows = tl.stops[stopIdx].points.filter(Boolean);
    o.scaleValues = tl.scaleValues;
    _TIMELINES.set(id, { ...tl, opts: { ...o, timeline: null } });
  } else if (!o._frame && !o._keepTl) {
    _TIMELINES.delete(id);
  }
  if (!rows.length) return '';

  // Remember the inputs of a map drawn before the gazetteer landed, so it can be
  // re-resolved and redrawn in place the moment it does (see §2b). The timeline
  // is dropped from the remembered opts (its scale is kept): the redraw is of
  // this one stop, and the scrubber re-applies its own position after it.
  if (!o._frame) {
    if (rows.some((p) => p && p._pending)) {
      _PENDING_MAPS.set(id, { points: rows, opts: { ...o, timeline: null, _stop: stopIdx, _keepTl: true } });
    } else _PENDING_MAPS.delete(id);
  }

  const { shapes, dots, offMap } = resolveRows(rows);
  const marks = clusterPoints(dots, o.cluster);
  if (!shapes.length && !marks.length && !offMap.length) return '';

  const signed = o.diverging === false
    ? false
    : (o.diverging === true || rows.some((p) => finiteNum(p.delta) != null));
  const hueOf = (p) => (!signed ? color : ((finiteNum(p.delta) || 0) < 0 ? LOSS : GAIN));

  // ONE scale over EVERY value on the map, shapes and dots alike, so two marks
  // of the same colour always mean the same value whatever kind of place they
  // are. In movement mode the scale is over the MAGNITUDE of the change.
  const mag = (p) => (signed ? Math.abs(p.value) : p.value);
  const scale = logScale(Array.isArray(o.scaleValues)
    ? o.scaleValues.map((v) => (signed ? Math.abs(v) : v))
    : shapes.concat(marks).map(mag));
  const paintOf = (p) => rampPaint(scale ? scale.t(mag(p)) : 1, hueOf(p));

  const shaded = new Map();
  for (const s of shapes) {
    const prev = shaded.get(s.iso);
    if (!prev || mag(s) > mag(prev)) shaded.set(s.iso, s);
  }

  // ── the view ──────────────────────────────────────────────────────────────
  const fit = fitView(Array.from(shaded.keys()), marks);
  const zoom = fit[2] / VW; // < 1 when zoomed in
  const fitIsWorld = sameView(fit, VIEWS.world);

  // ── the land ──────────────────────────────────────────────────────────────
  // Every country is drawn. One carrying a value takes its paint inline and
  // becomes an INSPECT target; one that does not stays plain paper and is
  // inert, because "no captured row" is not zero and must not be clickable as
  // though it were a measurement.
  // 2026-09-27 optimize-16 w2c perf: the ~270 KB of plain land is the same
  // string on every draw; only the shaded countries differ. The plain paths
  // are built once (landPlain), and the assembled land is memoised by the
  // exact markup of its shaded countries (landFor) — same input, same bytes.
  const hitHtml = new Map();
  for (const [iso, hit] of shaded) {
    const d = WORLD_COUNTRY_PATHS[iso];
    if (!d) continue;
    const nm = hit.name || WORLD_COUNTRY_NAMES[iso] || iso;
    const v = exact(hit.value);
    const sub = hit.sub || '';
    const c = WORLD_COUNTRY_CENTROIDS[iso];
    hitHtml.set(iso, `<path class="land geo-c on-data" fill-rule="evenodd"`
      + ` style="fill:${paintOf(hit)}"`
      + ` tabindex="0" role="button"`
      + ` aria-label="${escapeHtml(`${nm} — ${v}${sub ? `, ${String(sub).toLowerCase()}` : ''}`)}"`
      + ` data-iso="${escapeHtml(iso)}" data-geo-key="${escapeHtml(geoKey(hit))}"`
      + ` data-x="${n1(c ? c[0] : 0)}" data-y="${n1(c ? c[1] : 0)}"`
      + ` data-v="${escapeHtml(v)}" data-n="${escapeHtml(nm)}" data-s="${escapeHtml(sub)}"`
      + ` d="${d}"/>`);
  }
  const land = landFor(hitHtml);

  // ── the dot marks ─────────────────────────────────────────────────────────
  // Cities, ZIP3 areas, and every country too small to read as a tint. Same
  // scale, same legend: the dot is a placement decision, never a second scale.
  // A paper HALO under each dot keeps it legible over shaded land; the ring is
  // the hue at full strength so a dot in the faintest band still reads (S9
  // live-QA defect 5). Radii are divided by the zoom so a dot keeps its size on
  // screen in every view; `data-r` is the world-view radius the wiring rescales.
  const circle = (cls, cx, cy, r, extra) => `<circle class="${cls}" cx="${cx}" cy="${cy}"`
    + ` r="${n1(r * zoom)}" data-r="${n1(r)}"${extra}/>`;
  const dotSvg = marks.map((p, i) => {
    const clus = p.members > 1;
    const dflt = `${p.names[0]} + ${p.members - 1} more`;
    const named = typeof o.clusterName === 'function'
      ? o.clusterName(p.names.slice(), p.value)
      : o.clusterName;
    const nm = !clus ? p.name : (named || dflt);
    const sub = clus ? p.names.join(' · ') : (p.sub || '');
    const v = exact(p.value);
    const cx = n1(p.x);
    const cy = n1(p.y);
    const r = clus ? DOT_R * 1.4 : DOT_R;
    const paint = paintOf(p);
    const hue = hueOf(p);
    const core = circle('halo', cx, cy, r + 2, '')
      + (clus
        ? circle('ring', cx, cy, r, ` fill="none" stroke="${hue}" stroke-width="1.6"`)
          + circle('core', cx, cy, DOT_R * 0.7, ` fill="${paint}" stroke="${hue}" stroke-width=".9"`)
        : circle('core', cx, cy, r, ` fill="${paint}" stroke="${hue}" stroke-width="1.2"`
          + `${p.approx ? ' stroke-dasharray="2 1.6"' : ''}`));
    // The link key for a CITY is its own name, never the country ISO it was
    // captured under (two US cities are two keys). A CLUSTER keys on its
    // largest member rather than on its composed "+ N more" label.
    const keyName = clus ? p.names[0] : nm;
    return `<g class="sym geo-dot${clus ? ' clus' : ''}${p.approx ? ' approx' : ''}" tabindex="0" role="button"`
      + ` aria-label="${escapeHtml(`${nm} — ${v}${sub ? `, ${String(sub).toLowerCase()}` : ''}`)}"`
      + ` data-geo-key="${escapeHtml(geoKey({ iso: p.kind === 'country' ? p.iso : null, name: keyName }))}"`
      + ` data-x="${cx}" data-y="${cy}"`
      + ` data-v="${escapeHtml(v)}" data-n="${escapeHtml(nm)}" data-s="${escapeHtml(sub)}"`
      + ` data-iso="${escapeHtml(p.iso || '')}">`
      + `<g class="wpop" style="--i:${i}">${core}</g></g>`;
  }).join('');

  // ── the view presets ──────────────────────────────────────────────────────
  // Delegated `data-action` buttons, handled by `wireWorldMap`'s own scoped
  // click listener (they never reach the app dispatcher). "Fit" is offered only
  // when the data's extent is not already the whole world.
  const viewKeys = (fitIsWorld ? [] : ['fit']).concat(['world', 'na', 'eu']);
  const current = fitIsWorld ? 'world' : 'fit';
  const views = '<div class="wviews" role="group" aria-label="Map view">'
    + viewKeys.map((k) => `<button type="button" class="wview${k === current ? ' on' : ''}"`
      + ` data-action="wmap-view" data-view="${k}" aria-pressed="${k === current ? 'true' : 'false'}">`
      + `${escapeHtml(VIEW_LABELS[k])}</button>`).join('')
    + '</div>';

  // ── the legend ────────────────────────────────────────────────────────────
  // Five swatches from the log scale, labelled with the scale's own numbers
  // (the two ends are the scope's real smallest and largest values). In
  // movement mode, two rows: gains and losses on the same magnitude scale.
  const SW = 40;
  const ticks = scale
    ? (scale.max > scale.min && scale.min > 0
      ? [0, 0.25, 0.5, 0.75, 1].map((f) => ({ f, v: tickValue(scale.min, scale.max, f) }))
      : [{ f: 1, v: scale.max }])
    : [];
  // Two ticks that round to the same number would print a duplicated label.
  const uniq = ticks.filter((tk, i) => i === 0 || tk.v !== ticks[i - 1].v);
  const rampRow = (hue, y, labels) => uniq.map((tk, i) => (
    `<rect class="wstep" x="${i * SW}" y="${y}" width="${SW - 4}" height="9"`
    + ` fill="${rampPaint(uniq.length === 1 ? 1 : tk.f, hue)}"/>`
    + (labels ? `<text x="${i * SW}" y="${y + 20}" font-size="12">${escapeHtml(exact(tk.v))}</text>` : '')
  )).join('');
  const rampKey = uniq.length
    ? `<span class="sc wramp"><svg width="${uniq.length * SW}" height="${signed ? 36 : 24}"`
      + ` viewBox="0 0 ${uniq.length * SW} ${signed ? 36 : 24}" aria-hidden="true">`
      + (signed
        ? rampRow(GAIN, 2, false) + rampRow(LOSS, 13, true)
        : rampRow(color, 2, true))
      + '</svg></span>'
      + `<span class="tone">${signed ? 'green gain · red loss, log scale' : 'log scale'}`
      + `${Array.isArray(o.scaleValues) ? ' · one key for every capture date' : ''}</span>`
    : '';

  const legend = '<div class="wlegend">'
    + rampKey
    + (marks.length
      ? '<span class="tone">dots · places too small to shade, same scale</span>'
      : '')
    + '<span class="tone">unshaded = no captured rows, not zero</span>'
    + (offMap.length
      ? `<span class="tone wunplaced">${escapeHtml(String(offMap.length))} not on map · `
        + `${escapeHtml(offMap.map((u) => u.name).filter(Boolean).join(', '))}</span>`
      : '')
    + '</div>';

  // ── the notes the consumer's Lens reads ───────────────────────────────────
  const scaleSentences = [
    signed
      ? 'Colour is the SIZE of the change on a log scale — green where it grew, red '
        + 'where it fell — so a small change and a large one are both visible.'
      : 'Colour is the value on a LOG scale over the rows on this map right now: '
        + 'faint is the smallest value in this scope, full colour the largest, and each '
        + 'step of the key is roughly the same multiple of the one before.',
    scale && scale.max > 0
      ? `This scope runs from ${exact(scale.min)} to ${exact(scale.max)}. The same `
        + 'colour means a different number under a different scope — read the key, and '
        + 'the ranked list for the exact figure.'
      : '',
    'The projection is Equal Earth, which is equal-area: the amount of colour a '
      + 'country carries is proportional to its real size, so a large country is not '
      + 'overstated just for being far north.',
    marks.length
      ? 'A place too small to read as a tint at this size — a city, a US postal area, '
        + 'or a country smaller than its own dot — is marked with a dot instead. Its '
        + 'FILL is its position on the same colour scale; its outline and size carry '
        + 'nothing. A dashed outline marks an approximate place (a postal area placed at '
        + 'its principal city).'
      : '',
    'Countries with no captured rows are left as plain paper. That is "not collected", not zero.',
    o.legendTip ? String(o.legendTip) : '',
  ].filter(Boolean);
  if (!o._frame) _setNote(id, 'scale', 'how this map is coloured', scaleSentences, '');

  const offMapSentences = offMap.length
    ? ['These rows are in the ranked list and carry no place we could resolve, so '
      + 'the map leaves them out rather than guessing: '
      + offMap.map((u) => u.name).filter(Boolean).join(', ') + '.']
    : [];
  if (!o._frame) _setNote(id, 'unplaced', 'rows this map could not place', offMapSentences, '');

  const aria = o.label
    ? String(o.label)
    : `World map, ${shaded.size} shaded countr${shaded.size === 1 ? 'y' : 'ies'}`
      + `${marks.length ? ` and ${marks.length} dot mark${marks.length === 1 ? '' : 's'}` : ''}`;

  const vbStr = fit.join(' ');
  return `<div class="wmap" data-wmap="${escapeHtml(id)}">`
    // `role="group"`, not `role="img"`: `img` sets childrenPresentational, and
    // the shapes and dots below are REAL focusable controls.
    + `<svg viewBox="${fitIsWorld ? WORLD_MAP_VIEWBOX : vbStr}" preserveAspectRatio="xMidYMid meet"`
    + ` role="group" aria-label="${escapeHtml(aria)}"`
    + ` data-accent="${escapeHtml(color)}" data-vb-fit="${escapeHtml(vbStr)}"`
    + `${Number.isInteger(o._stop) && o._stop >= 0 ? ` data-stop="${o._stop}"`
      : (stopIdx >= 0 ? ` data-stop="${stopIdx}"` : '')}>`
    + `<g class="lands">${land}</g>${dotSvg}`
    + '</svg>'
    + views
    + '<div class="wreadout"><div class="rv"></div><div class="rn"></div><div class="rs"></div></div>'
    + (o.note ? `<div class="whint">${escapeHtml(o.note)}</div>` : '')
    + '</div>'
    + legend
    + (o._frame ? '' : timelineHTML(id, tl, stopIdx));
}

/**
 * Diagnostic counts for a set of points under a set of opts, available without
 * a DOM. `symbols` counts every mark that reaches the map — shaded shapes plus
 * dots — so a consumer comparing it against its own row count still catches a
 * silently dropped row.
 */
export function worldMapStats(points, opts) {
  const rows = Array.isArray(points) ? points.filter(Boolean) : [];
  const { shapes, dots, offMap } = resolveRows(rows);
  const marks = clusterPoints(dots, (opts && opts.cluster) || 0);
  const shadedIso = new Set(shapes.map((s) => s.iso));
  return {
    symbols: shadedIso.size + marks.length,
    shaded: shadedIso.size,
    dots: marks.length,
    unplaced: offMap.length,
    clustered: dots.length - marks.length,
  };
}

// ── 9 · THE INTERACTIONS ─────────────────────────────────────────────────────
//
// INSPECT-only: HOVER reads out and highlights; CLICK pins. Keyboard rides the
// same two states — focus reads out, Enter/Space pins, Escape unpins. The view
// presets are the one other control, and they only move the camera.
//
// The LINK to the ranked list is the same two states, mirrored, IN BOTH
// DIRECTIONS: every element carrying `data-geo-row="<key>"` inside the
// instrument gets `.on` when its place is hovered or pinned on the map, AND
// hovering that row reads its place out on the map. The key is the row's ISO-2
// lower-cased for a country, its lower-cased NAME for a city.
//
// SPLIT INSTRUMENTS. `[data-geo-instrument]` may carry a VALUE, in which case
// every element in the document tagged with that same value is part of the one
// instrument (Explore › Audience's sibling map + list).
//
// THE READ-OUT sits NEXT TO the place it describes (2026-09-24 optimize-16,
// item 46) — it used to be parked in the far top-right corner with a dashed
// leader drawn across the map to it. It flips left of the place near the right
// edge and below it near the top, so it never leaves the frame.

/**
 * The highlight a hovered or pinned country takes: a raised edge in a deepened
 * version of the map's own accent (the heavy near-black stroke it replaces read
 * as a hole punched in the map, not as a selection). `.on` adds the lift in CSS.
 */
const HL_WIDTH = '1.4';
const hlStroke = (accent) => `color-mix(in oklab, ${accent} 70%, var(--text))`;

/** A `data-geo-instrument` value safe to put back into an attribute selector. */
const INST_TAG_OK = /^[A-Za-z][\w-]*$/;

function reducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * wireWorldMap(el) — scoped listeners on one `.wmap`'s container.
 *
 * `el` is the element that CONTAINS `.wmap` (the same element `worldMapHTML`'s
 * string was written into), because the legend is its sibling and the click that
 * clears a pin must be catchable outside the svg.
 *
 * Idempotent: a container already marked `data-wmap-bound` is skipped. Every
 * listener is on `el` itself (or a row scope, bound once), so the whole set is
 * garbage-collected with the subtree on the next full re-render. No
 * window-level listener is installed.
 *
 * Rebind-safe: a caller that clears `wmapBound` first (`_refreshPendingMaps`,
 * `renderWorldMap`) and calls this again on the SAME `el` gets the OLD set of
 * `el`-level listeners aborted before the new set goes on — `el` outlives the
 * `.wmap` swap, so without this a redraw doubled every hover/click/focus/
 * keydown handler (Map J, 2026-09-24 optimize-16).
 */
export function wireWorldMap(el) {
  if (!el || el.dataset == null || el.dataset.wmapBound) return null;
  const wmap = el.querySelector('.wmap');
  // `let`, not `const`: the time scrubber swaps the drawn frame in place.
  let svg = wmap && wmap.querySelector('svg');
  const ro = wmap && wmap.querySelector('.wreadout');
  if (!wmap || !svg || !ro) return null;

  // A REBIND (the gazetteer landing swaps the drawn frame in place and calls
  // this again on the SAME `el` after deliberately clearing `wmapBound` — see
  // `_refreshPendingMaps` / `renderWorldMap`) must not leave the PREVIOUS
  // call's listeners attached. `el` itself is never replaced — only its
  // `.wmap`/`.wlegend` children are — so without this, the old closure kept
  // firing on stale marks after every gazetteer-landing redraw, doubling every
  // hover/click/focus/keydown handler (Map J, 2026-09-24 optimize-16). Every
  // listener below is installed with THIS call's `signal`; a later rebind's
  // `.abort()` on the previous controller removes them all in one step before
  // its own listeners go on.
  if (el.__wmapAbort && typeof el.__wmapAbort.abort === 'function') el.__wmapAbort.abort();
  const abortCtl = (typeof AbortController === 'function') ? new AbortController() : null;
  el.__wmapAbort = abortCtl;
  const lopts = abortCtl ? { signal: abortCtl.signal } : undefined;

  el.dataset.wmapBound = '1';

  const rv = ro.querySelector('.rv');
  const rn = ro.querySelector('.rn');
  const rs = ro.querySelector('.rs');
  let marks = Array.from(wmap.querySelectorAll('[data-geo-key]'));
  const attr = (node, name) => (node && typeof node.getAttribute === 'function' ? node.getAttribute(name) : null);
  const accent = attr(svg, 'data-accent') || 'var(--accent)';
  const parseVb = (s) => {
    const a = String(s || '').trim().split(/\s+/).map(Number);
    return a.length === 4 && a.every(Number.isFinite) ? a : null;
  };
  let vb = parseVb(attr(svg, 'viewBox')) || [0, 0, VW, VH];

  // The linked list may be a SIBLING section, so the search root is the
  // instrument wrapper when the consumer declares one, and the container
  // otherwise.
  const inst = (typeof el.closest === 'function' && el.closest('[data-geo-instrument]')) || null;
  const tag = (inst && typeof inst.getAttribute === 'function'
    ? String(inst.getAttribute('data-geo-instrument') || '') : '');
  const doc = (typeof document !== 'undefined') ? document : null;
  const rowScopes = (tag && INST_TAG_OK.test(tag) && doc && typeof doc.querySelectorAll === 'function')
    ? Array.from(doc.querySelectorAll(`[data-geo-instrument="${tag}"]`))
    : [inst || el];
  let pinned = null;
  let shown = null;

  const linkedRows = () => {
    const out = [];
    for (const s of rowScopes) {
      if (!s || typeof s.querySelectorAll !== 'function') continue;
      for (const r of s.querySelectorAll('[data-geo-row]')) out.push(r);
    }
    return out;
  };

  // Key → mark, for the row→map half of the link. First writer wins.
  const markByKey = new Map();
  const indexMarks = () => {
    markByKey.clear();
    for (const m of marks) {
      const k = String(m.dataset.geoKey || '').toLowerCase();
      if (k && !markByKey.has(k)) markByKey.set(k, m);
    }
  };
  indexMarks();

  // Place the read-out next to the mark, in CSS px, from the CURRENT view.
  function placeReadout(g) {
    if (!ro.style) return;
    const x = Number(g.dataset.x);
    const y = Number(g.dataset.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const cw = svg.clientWidth || wmap.clientWidth || 0;
    if (!cw) return;
    const ch = svg.clientHeight || (cw * VH) / VW;
    // `meet` letterboxes: the drawn box is the largest vb-aspect box inside.
    const k = Math.min(cw / vb[2], ch / vb[3]);
    const ox = (cw - vb[2] * k) / 2;
    const oy = (ch - vb[3] * k) / 2;
    const px = ox + (x - vb[0]) * k;
    const py = oy + (y - vb[1]) * k;
    ro.style.left = `${px.toFixed(1)}px`;
    ro.style.top = `${py.toFixed(1)}px`;
    ro.dataset.side = px > cw * 0.62 ? 'l' : 'r';
    ro.dataset.vert = py < ch * 0.3 ? 'b' : 't';
  }

  function show(g) {
    wmap.classList.add('hot');
    shown = g;
    const key = g.dataset.geoKey || '';
    for (const m of marks) {
      const on = m === g;
      m.classList.toggle('on', on);
      if (m.tagName && m.tagName.toLowerCase() === 'path') {
        // Back to the on-data hairline, NOT to `''` — blanking would drop the
        // country out of `.on-data` legibility the first time it was hovered.
        m.style.stroke = on ? hlStroke(accent) : ON_DATA_STROKE;
        m.style.strokeWidth = on ? HL_WIDTH : ON_DATA_WIDTH;
      }
    }
    for (const row of linkedRows()) {
      row.classList.toggle('on', String(row.dataset.geoRow || '').toLowerCase() === key);
    }
    rv.textContent = g.dataset.v || '';
    rn.textContent = g.dataset.n || '';
    rs.textContent = g.dataset.s || '';
    placeReadout(g);
  }

  function clear() {
    if (pinned) return;
    shown = null;
    wmap.classList.remove('hot');
    for (const m of marks) {
      m.classList.remove('on');
      if (!m.style) continue;
      if (m.tagName && m.tagName.toLowerCase() === 'path') {
        m.style.stroke = ON_DATA_STROKE;
        m.style.strokeWidth = ON_DATA_WIDTH;
      } else { m.style.stroke = ''; m.style.strokeWidth = ''; }
    }
    for (const row of linkedRows()) {
      row.classList.remove('on');
      if (row.style) { row.style.outline = ''; row.style.outlineOffset = ''; }
    }
  }

  function toggle(g) {
    if (pinned === g) { pinned = null; clear(); return; }
    pinned = null;
    show(g);
    pinned = g;
  }

  // ── the camera ────────────────────────────────────────────────────────────
  const dotCircles = () => Array.from(svg.querySelectorAll('[data-r]'));
  function applyView(next) {
    vb = next;
    if (typeof svg.setAttribute === 'function') svg.setAttribute('viewBox', next.map((n) => n.toFixed(1)).join(' '));
    const z = next[2] / VW;
    for (const c of dotCircles()) {
      const r0 = Number(attr(c, 'data-r'));
      if (Number.isFinite(r0) && typeof c.setAttribute === 'function') c.setAttribute('r', (r0 * z).toFixed(2));
    }
    if (shown) placeReadout(shown);
  }
  let animGen = 0;
  function goTo(target) {
    const from = vb.slice();
    const gen = ++animGen;
    if (reducedMotion() || typeof requestAnimationFrame !== 'function') { applyView(target); return; }
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const DUR = 320;
    const step = (now) => {
      if (gen !== animGen) return;
      const t = Math.min(1, (now - t0) / DUR);
      const e = 1 - (1 - t) ** 3;
      applyView(from.map((a, i) => a + (target[i] - a) * e));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function setView(key, btn) {
    const target = key === 'fit'
      ? (parseVb(attr(svg, 'data-vb-fit')) || VIEWS.world.slice())
      : (VIEWS[key] ? VIEWS[key].slice() : null);
    if (!target) return;
    for (const b of Array.from(wmap.querySelectorAll('[data-action="wmap-view"]'))) {
      const on = b === btn;
      b.classList.toggle('on', on);
      if (typeof b.setAttribute === 'function') b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    goTo(target);
  }

  const markOf = (t) => (t && typeof t.closest === 'function' ? t.closest('[data-geo-key]') : null);
  const viewBtnOf = (t) => (t && typeof t.closest === 'function' ? t.closest('[data-action="wmap-view"]') : null);

  el.addEventListener('mouseover', (e) => {
    const g = markOf(e.target);
    if (g && !pinned) show(g);
  }, lopts);
  el.addEventListener('mouseleave', clear, lopts);
  el.addEventListener('click', (e) => {
    const vbtn = viewBtnOf(e.target);
    if (vbtn) {
      // The map's own control: it never reaches the app dispatcher.
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      setView(vbtn.dataset.view, vbtn);
      return;
    }
    const g = markOf(e.target);
    if (!g) { pinned = null; clear(); return; }
    toggle(g);
  }, lopts);
  // focus/blur do not bubble, so the delegated pair is focusin/focusout.
  el.addEventListener('focusin', (e) => {
    const g = markOf(e.target);
    if (g && !pinned) show(g);
  }, lopts);
  el.addEventListener('focusout', () => clear(), lopts);
  el.addEventListener('keydown', (e) => {
    const g = markOf(e.target);
    if (!g) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(g); }
    else if (e.key === 'Escape' && pinned) { pinned = null; clear(); }
  }, lopts);

  // ── the OTHER half of the link: ranked row → map ─────────────────────────
  //
  // Bound ONCE per scope (`data-geo-rows-bound`) through a trampoline that
  // always calls the LATEST map wired to that scope — a map redrawn in place
  // (the gazetteer landing, §2b) takes the rows over without a second listener.
  const rowOf = (t) => (t && typeof t.closest === 'function' ? t.closest('[data-geo-row]') : null);
  const onRowOver = (e) => {
    const row = rowOf(e.target);
    if (!row || pinned) return;
    const g = markByKey.get(String(row.dataset.geoRow || '').toLowerCase());
    if (g) show(g); else clear();
  };
  for (const s of rowScopes) {
    if (!s || s.dataset == null) continue;
    s.__wmapRowOver = onRowOver;
    s.__wmapRowLeave = clear;
    if (s.dataset.geoRowsBound) continue;
    if (typeof s.addEventListener !== 'function') continue;
    s.dataset.geoRowsBound = '1';
    s.addEventListener('mouseover', (e) => { if (s.__wmapRowOver) s.__wmapRowOver(e); });
    s.addEventListener('mouseleave', (e) => { if (s.__wmapRowLeave) s.__wmapRowLeave(e); });
  }

  // ── the time scrubber (Map I) ─────────────────────────────────────────────
  const scrub = el.querySelector('.wscrub');
  if (scrub && scrub.dataset != null) {
    wireScrub({
      wmap, scrub,
      getSvg: () => svg,
      getVb: () => vb,
      setFrame(next) {
        // Carry the pin across: the same place on the new date, if it is there.
        const pk = pinned ? String(pinned.dataset.geoKey || '').toLowerCase() : '';
        pinned = null;
        shown = null;
        svg = next;
        marks = Array.from(next.querySelectorAll('[data-geo-key]'));
        indexMarks();
        clear();
        const again = pk ? markByKey.get(pk) : null;
        if (again) { show(again); pinned = again; }
      },
    });
  }

  return { symbols: marks.length, rowScopes: rowScopes.length };
}

/**
 * wireScrub(ctx) — the scrubber's controller. Its listeners are installed ONCE
 * per scrubber element and trampoline to the LATEST controller, so a map
 * redrawn in place (the gazetteer landing re-runs `wireWorldMap`) takes the
 * scrubber over without a second set of listeners or a second play timer.
 */
function wireScrub({ wmap, scrub, getSvg, getVb, setFrame }) {
  const id = String(scrub.dataset.wscrub || '');
  const n = Number(scrub.dataset.n) || 0;
  const track = scrub.querySelector('.wscrub-track');
  const playBtn = scrub.querySelector('.wscrub-play');
  if (!track || n < 2) return null;
  const doc = typeof document !== 'undefined' ? document : null;
  const reduced = () => reducedMotion()
    || !!(doc && doc.documentElement && doc.documentElement.dataset
      && doc.documentElement.dataset.motion === 'instant');

  const prev = scrub.__wscrub;
  if (prev && typeof prev.stop === 'function') prev.stop();

  let playTimer = null;
  let fade = null; // { old, fresh, timer }

  const cur = () => {
    const i = Number(scrub.dataset.i);
    return Number.isInteger(i) && i >= 0 && i < n ? i : n - 1;
  };

  function endFade() {
    if (!fade) return;
    const f = fade;
    fade = null;
    if (f.timer) clearTimeout(f.timer);
    if (f.old && typeof f.old.remove === 'function') f.old.remove();
    if (f.fresh && f.fresh.classList) { f.fresh.classList.remove('wfx-in'); f.fresh.classList.remove('wfx-on'); }
  }

  // Build stop `i`'s frame and put it on screen. Returns false (and leaves the
  // map as it is) where there is no DOM to build with.
  function swapTo(i, snap) {
    const tl = _TIMELINES.get(id);
    const stop = tl && tl.stops[i];
    if (!stop || !doc || typeof doc.createElement !== 'function') return false;
    const html = worldMapHTML(resolvePending(stop.points), { ...tl.opts, _frame: true, _stop: i });
    if (!html) return false;
    const tpl = doc.createElement('template');
    tpl.innerHTML = html;
    const fresh = tpl.content && tpl.content.querySelector('svg');
    if (!fresh) return false;
    const old = getSvg();
    // The camera stays where the owner put it; dots keep their on-screen size.
    const vb = getVb();
    fresh.setAttribute('viewBox', vb.map((v) => v.toFixed(1)).join(' '));
    const fit = old && old.getAttribute ? old.getAttribute('data-vb-fit') : null;
    if (fit) fresh.setAttribute('data-vb-fit', fit);
    const z = vb[2] / VW;
    for (const c of Array.from(fresh.querySelectorAll('[data-r]'))) {
      const r0 = Number(c.getAttribute('data-r'));
      if (Number.isFinite(r0)) c.setAttribute('r', (r0 * z).toFixed(2));
    }
    fresh.classList.add('wfx');
    endFade();
    if (snap || reduced() || typeof requestAnimationFrame !== 'function') {
      old.replaceWith(fresh);
    } else {
      fresh.classList.add('wfx-in');
      old.after(fresh);
      const f = { old, fresh, timer: setTimeout(() => { if (fade === f) endFade(); }, SCRUB_FADE_MS) };
      fade = f;
      fresh.addEventListener('transitionend', (e) => {
        if (e.target === fresh && e.propertyName === 'opacity' && fade === f) endFade();
      });
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (fade === f) fresh.classList.add('wfx-on');
      }));
    }
    // The legend's words can change with the frame (the "not on map" count);
    // its key cannot, because every frame shares one scale.
    const freshLegend = tpl.content.querySelector('.wlegend');
    const oldLegend = wmap.nextElementSibling;
    if (freshLegend && oldLegend && oldLegend.classList && oldLegend.classList.contains('wlegend')) {
      oldLegend.innerHTML = freshLegend.innerHTML;
    }
    setFrame(fresh);
    return true;
  }

  function paint(i) {
    const tl = _TIMELINES.get(id);
    if (!tl) return;
    const t = stopText(tl, i);
    scrub.dataset.i = String(i);
    track.setAttribute('aria-valuenow', String(i));
    track.setAttribute('aria-valuetext', t.valuetext);
    const rail = scrub.querySelector('.wscrub-thumbrail');
    if (rail && rail.style && typeof rail.style.setProperty === 'function') {
      rail.style.setProperty('--p', (tl.frac[i] || 0).toFixed(4));
    }
    for (const tk of Array.from(scrub.querySelectorAll('.wscrub-tick'))) {
      tk.classList.toggle('on', Number(tk.dataset.i) === i);
    }
    const txt = (sel, v) => { const node = scrub.querySelector(sel); if (node) node.textContent = v; };
    txt('.wscrub-lead', t.lead);
    txt('.wscrub-date', t.date);
    txt('.wscrub-count', ` · ${t.count}`);
    txt('.wscrub-miss', t.miss ? ` · ${t.miss}` : '');
    const dateEl = scrub.querySelector('.wscrub-date');
    if (dateEl) dateEl.setAttribute('datetime', String(tl.stops[i].capturedAt).slice(0, 10));
    const past = i !== n - 1;
    // Off the latest stop the line says the ranked lists still show the latest
    // capture, so the map is never read against a different date's list.
    const pastEl = scrub.querySelector('.wscrub-past');
    if (pastEl) pastEl.hidden = !past;
    const knob = scrub.querySelector('.wscrub-knob');
    if (knob) knob.textContent = t.date;
    _SCRUB_POS.set(id, { key: tl.key, at: tl.stops[i].capturedAt });
    // 2026-09-25 optimize-16 w2a1 (u26): tell the page which capture is on
    // screen, so lists that follow the scrubber re-render from the same stop.
    if (typeof CustomEvent === 'function' && typeof scrub.dispatchEvent === 'function') {
      scrub.dispatchEvent(new CustomEvent('wscrub:change', {
        bubbles: true,
        detail: { id, key: tl.key, index: i, capturedAt: tl.stops[i].capturedAt },
      }));
    }
  }

  function go(i, { snap = false } = {}) {
    const next = Math.max(0, Math.min(n - 1, i));
    if (next === cur() && String(getSvg().getAttribute('data-stop')) === String(next)) return;
    paint(next);
    swapTo(next, snap);
  }

  function setPlaying(on) {
    if (!playBtn) return;
    playBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    playBtn.setAttribute('aria-label', on ? 'Pause' : `Play through ${n} captures`);
    scrub.classList.toggle('playing', on);
  }
  function stop() {
    if (playTimer) clearTimeout(playTimer);
    playTimer = null;
    setPlaying(false);
  }
  function tick() {
    playTimer = null;
    if (scrub.isConnected === false) { stop(); return; }
    const i = cur();
    if (i >= n - 1) { stop(); return; }
    go(i + 1);
    if (i + 1 >= n - 1) stop();
    else playTimer = setTimeout(tick, SCRUB_HOLD_MS);
  }
  function play() {
    if (cur() >= n - 1) go(0);
    setPlaying(true);
    playTimer = setTimeout(tick, SCRUB_HOLD_MS);
  }

  // Nearest stop to a pointer position along the track.
  function stopAt(clientX) {
    const tl = _TIMELINES.get(id);
    if (!tl || typeof track.getBoundingClientRect !== 'function') return null;
    const r = track.getBoundingClientRect();
    if (!(r.width > 0)) return null;
    const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    let best = 0;
    for (let k = 1; k < tl.frac.length; k++) {
      if (Math.abs(tl.frac[k] - f) < Math.abs(tl.frac[best] - f)) best = k;
    }
    return best;
  }

  let dragging = false;
  const ctl = {
    stop,
    onClick(e) {
      const b = e.target && typeof e.target.closest === 'function' ? e.target.closest('.wscrub-play') : null;
      // Everything inside the scrubber is handled here: it never reaches the
      // map's pin-clearing click or the app dispatcher.
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (!b) return;
      if (playTimer) stop(); else play();
    },
    onKey(e) {
      const onTrack = e.target && typeof e.target.closest === 'function' && e.target.closest('.wscrub-track');
      if (!onTrack) return;
      const i = cur();
      const to = {
        ArrowRight: i + 1, ArrowUp: i + 1, ArrowLeft: i - 1, ArrowDown: i - 1,
        Home: 0, End: n - 1,
      }[e.key];
      if (to === undefined) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      stop();
      go(to);
    },
    onDown(e) {
      const onTrack = e.target && typeof e.target.closest === 'function' && e.target.closest('.wscrub-track');
      if (!onTrack) return;
      const i = stopAt(e.clientX);
      if (i == null) return;
      dragging = true;
      stop();
      if (typeof track.setPointerCapture === 'function' && e.pointerId != null) {
        try { track.setPointerCapture(e.pointerId); } catch (_) { /* not capturable */ }
      }
      if (typeof track.focus === 'function') track.focus({ preventScroll: true });
      go(i);
    },
    onMove(e) {
      if (!dragging) return;
      const i = stopAt(e.clientX);
      if (i != null && i !== cur()) go(i);
    },
    onUp() { dragging = false; },
  };
  scrub.__wscrub = ctl;

  if (!scrub.dataset.wscrubBound && typeof scrub.addEventListener === 'function') {
    scrub.dataset.wscrubBound = '1';
    const via = (name) => (e) => { const c = scrub.__wscrub; if (c && c[name]) c[name](e); };
    scrub.addEventListener('click', via('onClick'));
    scrub.addEventListener('keydown', via('onKey'));
    scrub.addEventListener('pointerdown', via('onDown'));
    scrub.addEventListener('pointermove', via('onMove'));
    scrub.addEventListener('pointerup', via('onUp'));
    scrub.addEventListener('pointercancel', via('onUp'));
  }

  // A redrawn map (or a re-render) shows the stop it was drawn at; bring it to
  // where the scrubber actually is, in one step.
  const drawn = Number(getSvg().getAttribute('data-stop'));
  const at = cur();
  paint(at);
  if (Number.isInteger(drawn) && drawn !== at) swapTo(at, true);
  return ctl;
}

/**
 * renderWorldMap(container, points, opts) → the stats triple, or `null`.
 * Writes the string and wires it. Views that render to a string should call
 * `worldMapHTML()` instead and let `initGeoMaps()` do the wiring.
 */
export function renderWorldMap(container, points, opts) {
  const el = typeof container === 'string'
    ? (typeof document !== 'undefined' ? document.getElementById(container) : null)
    : container;
  if (!el) return null;
  const html = worldMapHTML(points, opts);
  if (!html) return null;
  el.innerHTML = html;
  delete el.dataset.wmapBound;
  wireWorldMap(el);
  return worldMapStats(points, opts);
}

/**
 * The gazetteer landed: re-resolve every map drawn with pending city rows and
 * swap its `.wmap` + legend in place, then re-wire it. Maps not in the document
 * (a route already left) are simply forgotten.
 */
function _refreshPendingMaps() {
  if (!_PENDING_MAPS.size) return;
  const entries = Array.from(_PENDING_MAPS.entries());
  _PENDING_MAPS.clear();
  const doc = typeof document !== 'undefined' ? document : null;
  for (const [id, src] of entries) {
    const pts = src.points.map((p) => {
      if (!p || !p._pending) return p;
      const q = p._pending;
      const ll = cityLatLon(q);
      const next = { ...p, lat: ll ? ll[0] : null, lon: ll ? ll[1] : null };
      delete next._pending;
      return next;
    });
    if (!doc || typeof doc.querySelectorAll !== 'function' || typeof doc.createElement !== 'function') continue;
    if (!INST_TAG_OK.test(id)) continue;
    for (const old of Array.from(doc.querySelectorAll(`[data-wmap="${id}"]`))) {
      const host = old.parentElement;
      if (!host) continue;
      const tpl = doc.createElement('template');
      tpl.innerHTML = worldMapHTML(pts, src.opts);
      const fresh = tpl.content && tpl.content.querySelector('.wmap');
      const freshLegend = tpl.content && tpl.content.querySelector('.wlegend');
      if (!fresh) continue;
      const oldLegend = old.nextElementSibling && old.nextElementSibling.classList
        && old.nextElementSibling.classList.contains('wlegend') ? old.nextElementSibling : null;
      old.replaceWith(fresh);
      if (oldLegend && freshLegend) oldLegend.replaceWith(freshLegend);
      delete host.dataset.wmapBound;
      wireWorldMap(host);
    }
  }
}

// ── 10 · ROWS → POINTS ───────────────────────────────────────────────────────

/**
 * geoPointsFromRows(geo, opts) — ranked-list rows in, map points out, so the two
 * surfaces can never disagree about a name or a value.
 *
 * `geo` is `{ top_countries, top_cities }` as the audience read model returns
 * them; every row becomes a point, INCLUDING rows whose place cannot be
 * resolved — those carry `lat: null` and are counted as NOT-ON-MAP downstream
 * rather than filtered out here. A row carrying a signed `delta` passes it
 * through (movement mode's diverging ramp).
 *
 * `opts`: `{ isZip, unitWord, countryPeriod, cityPeriod, countryName }`.
 * `unitWord` is printed as given; ABSENT, no unit word is printed at all (the
 * old default printed the literal "VALUE"). `countryName` is the caller's
 * display-name table; absent, the row's own name is used unchanged.
 */
export function geoPointsFromRows(geo, opts) {
  const g = geo || {};
  const o = opts || {};
  const cname = o.countryName || {};
  const unit = o.unitWord == null ? '' : String(o.unitWord).trim();
  // The map's readout speaks the same period vocabulary as the ranked panel
  // beside it: the store's raw snake_case key is never printed.
  const sub = (period) => [unit, String(period == null ? '' : period).replace(/_/g, ' ').trim()]
    .filter(Boolean).join(' · ');
  const deltaOf = (r) => (finiteNum(r.delta) != null ? { delta: r.delta } : {});
  const pts = [];

  for (const r of (Array.isArray(g.top_countries) ? g.top_countries : [])) {
    if (!r) continue;
    if (o.isZip) {
      // Pandora exposes only 3-digit US postal prefixes. A ZIP3 is an AREA, not
      // a point, so the coordinate is its principal city (data/us-zip3.js) and
      // every mark drawn from it is flagged approximate. The NAME keeps the raw
      // prefix so the ranked list's link key still matches it.
      const z = String(r.code || r.name || '').replace(/^ZIP3-/i, '');
      const info = zip3Info(z);
      // A prefix the table omits has no coordinate — never a neighbour's.
      const ll = info ? [info.lat, info.lon] : null;
      pts.push({
        kind: 'city', value: r.value, name: `ZIP3 ${z}`, iso: 'US', approx: true,
        sub: [info ? `${info.label} area` : 'US postal prefix', 'approx', sub(o.countryPeriod)]
          .filter(Boolean).join(' · '),
        lat: ll ? ll[0] : null, lon: ll ? ll[1] : null,
        ...deltaOf(r),
      });
      continue;
    }
    const iso = isoOf(r.name, r.code);
    const ll = iso ? countryLL(iso) : null;
    pts.push({
      kind: 'country', value: r.value, name: cname[r.name] || r.name, iso,
      sub: sub(o.countryPeriod),
      lat: ll ? ll[0] : null, lon: ll ? ll[1] : null,
      ...deltaOf(r),
    });
  }

  for (const r of (Array.isArray(g.top_cities) ? g.top_cities : [])) {
    if (!r) continue;
    const iso = isoOf(null, r.code);
    const place = cityPlace(r);
    const ll = place.ll;
    const pt = {
      kind: 'city', value: r.value, name: r.name, iso,
      sub: [cname[r.code] || r.code || '', sub(o.cityPeriod)].filter(Boolean).join(' · '),
      lat: ll ? ll[0] : null, lon: ll ? ll[1] : null,
      ...deltaOf(r),
    };
    if (place.pending) pt._pending = { name: r.name, code: r.code, region: r.region, lat: r.lat, lon: r.lon };
    pts.push(pt);
  }

  return pts;
}
