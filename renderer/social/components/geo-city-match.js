// renderer/social/components/geo-city-match.js
//
// Hand-kept city helpers for the geo map instrument (components/geo-map.js):
// ASCII folding, the Spotify → GeoNames CITY_NAME_FIXES, the context-qualified
// CITY_LL_OVERRIDES and the US ZIP3 centroids. City RESOLUTION itself lives in
// data/resolve-city.js over the GeoNames gazetteer (data/city-gazetteer.js).
//
// 2026-09-24 optimize-16 C2: the old world-cities matcher (buildCityIndex /
// matchCity / matchCities over data/world-cities.js) is retired — its last
// callers moved to geo-map.js `cityLatLon` / `cityCountry`.

import { US_ZIP3, zip3Key } from '../data/us-zip3.js';

// Strip diacritics and lowercase.
export function asciiFold(s) {
  return String(s == null ? '' : s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

// Known name discrepancies between what Spotify reports and the GeoNames asciiName.
// Keys are ascii-folded Spotify city names; values are the GeoNames asciiName to
// use for the lookup (also ascii-folded by the matcher, so original case is fine here).
export const CITY_NAME_FIXES = {
  'new york':        'New York City',
  'davao city':      'Davao',
  'ho chi minh':     'Ho Chi Minh City',
  // Spotify sometimes omits "City" suffix
  'mexico city':     'Mexico City',
  'quezon':          'Quezon City',
  // Some US metros appear without their common suffix
  'brooklyn':        'Brooklyn',    // already in dataset; identity keep
  'washington dc':   'Washington',
  'washington d.c.': 'Washington',
  // 2026-09-24 optimize-16: Spotify's own abbreviation, seen in real captures
  // ("Indpls", US/IN) beside the full "Indianapolis".
  'indpls':          'Indianapolis',
};

// ─────────────────────────────────────────────────────────────────────────────
// THE DISAMBIGUATION OVERRIDES — unit U-14 (overnight renderer port, W0-B).
// Contract: EXPLORE-REFINED.html:1027-1053 (`CITY_LL`, `cityLL`, `ZIP3_LL`).
//
// The artifact keeps a 25-entry hand gazetteer because a mockup has no database.
// This tree HAS one — the GeoNames gazetteer (data/city-gazetteer.js), resolved
// by data/resolve-city.js. So the port does NOT install the hand list as the primary
// resolver; that would silently cover the mockup's own cities and nothing else,
// which is exactly the shape of an invented dataset (L2).
//
// What the hand list actually encodes, and what is therefore worth keeping, is a
// set of DECISIONS the population-first fallback gets wrong: the artifact's own
// comment names them — "two Kansas Citys straddling the state line, Wilmington NC
// vs DE, Aurora CO". Those are `city|context` keys. They are ported in full,
// bare keys included, and consulted BEFORE the gazetteer.
//
// RECORDED DEVIATION (L1) — D-U14-1. Resolution ORDER is the port's: override,
// then the gazetteer (geo-map.js `cityPlace`), then unresolved. The artifact has no second step to fall
// through to. Every coordinate the artifact resolves, this resolves identically.
//
// W6 fix (A1 finding F2) amends only the FIRST step: a BARE-name override is
// consulted before the gazetteer as before, but is refused when the row's own
// captured country contradicts the entry's country (CITY_LL_COUNTRY below).
// The artifact's own rows are unaffected — every one of them is captured under
// the country its entry belongs to — while a US "Melbourne" now falls through to
// the country-scoped gazetteer instead of being drawn in Australia.

/**
 * Hand-kept city coordinates, `'city'` or `'city|context'` → `[lat, lon]`.
 * EXPLORE-REFINED.html:1031-1041, verbatim. Context keys are lowercased and the
 * context is whatever the row carried beside the name (`'us · ks'`).
 */
export const CITY_LL_OVERRIDES = Object.freeze({
  london: [51.507, -0.128], chicago: [41.878, -87.63], 'new york': [40.713, -74.006],
  melbourne: [-37.814, 144.963], singapore: [1.352, 103.82], brisbane: [-27.47, 153.021],
  dallas: [32.777, -96.797], 'los angeles': [34.052, -118.244], tokyo: [35.69, 139.692],
  'baton rouge': [30.451, -91.187], vancouver: [49.283, -123.121], charlotte: [35.227, -80.843],
  detroit: [42.331, -83.046], houston: [29.76, -95.37], olathe: [38.881, -94.819],
  lenexa: [38.954, -94.734], branson: [36.644, -93.218], denver: [39.739, -104.99],
  'kansas city': [39.1, -94.579], 'kansas city|us · ks': [39.115, -94.627],
  wilmington: [34.226, -77.945], 'wilmington|us · nc': [34.226, -77.945],
  aurora: [39.729, -104.832], 'aurora|us · co': [39.729, -104.832],
});

/**
 * W6 fix (A1 finding F2) — the country each bare override entry IS.
 *
 * The 24-entry hand table above is keyed by BARE NAME, and a bare name is not a
 * place: `melbourne` is Melbourne AU in that table and Melbourne FL in a US
 * capture, `london` is London GB there and London CA in an Ontario capture,
 * `vancouver` is BC there and Vancouver WA in a US capture. Consulted before the
 * 33,817-row country-scoped gazetteer, the bare key won — and a US city was
 * drawn on the wrong continent as a confidently placed symbol (A28: a wrong
 * coordinate is worse than an unplaced row, because the unplaced count is
 * stated and a misplaced dot is not).
 *
 * This table is not new data: it records which country each entry in
 * CITY_LL_OVERRIDES already IS, so a bare hit can be REFUSED when the row's own
 * captured country says otherwise. Nothing is placed by it; it only withholds.
 */
const CITY_LL_COUNTRY = Object.freeze({
  london: 'gb', chicago: 'us', 'new york': 'us', melbourne: 'au', singapore: 'sg',
  brisbane: 'au', dallas: 'us', 'los angeles': 'us', tokyo: 'jp', 'baton rouge': 'us',
  vancouver: 'ca', charlotte: 'us', detroit: 'us', houston: 'us', olathe: 'us',
  lenexa: 'us', branson: 'us', denver: 'us', 'kansas city': 'us', wilmington: 'us',
  aurora: 'us',
});

/**
 * The leading ISO-2 of a context string, or null.
 *
 * Callers pass either a bare ISO-2 (`'US'` — what the read models carry) or the
 * artifact's own context form (`'us · ks'`). Both start with the country.
 */
function _ctxIso(c) {
  const m = /^([a-z]{2})(?:$|\s|·|,|\|)/.exec(c);
  return m ? m[1] : null;
}

/**
 * cityLL(name, ctx) → `[lat, lon]` or `null`.
 *
 * The context-qualified key wins over the bare one, which is the whole point of
 * the table. `null` is a real answer: the caller counts the row as UNPLACED and
 * names it rather than guessing a coordinate (EXPLORE-REFINED.html:1083-1086).
 *
 * W6 fix (F2): a BARE hit is refused when the row's context names a different
 * country than the entry belongs to. The caller then falls through to the
 * country-scoped gazetteer coordinate it already resolved, or to unplaced — both
 * honest, neither a symbol on the wrong continent.
 */
export function cityLL(name, ctx) {
  const n = String(name == null ? '' : name).trim().toLowerCase();
  if (!n) return null;
  const c = String(ctx == null ? '' : ctx).trim().toLowerCase();
  const qualified = c ? CITY_LL_OVERRIDES[`${n}|${c}`] : null;
  if (qualified) return qualified;
  const bare = CITY_LL_OVERRIDES[n];
  if (!bare) return null;
  const iso = _ctxIso(c);
  const own = CITY_LL_COUNTRY[n] || null;
  if (iso && own && iso !== own) return null;
  return bare;
}

/**
 * cityLLQualified(name, ctx) answers ONLY from a context-qualified key
 * ("kansas city|us · ks") and never falls back to the bare name — the geo map
 * consults it FIRST, ahead of the state-scoped gazetteer (2026-09-24
 * optimize-16), and consults the bare table only after the gazetteer.
 */
export function cityLLQualified(name, ctx) {
  const n = String(name == null ? '' : name).trim().toLowerCase();
  const c = String(ctx == null ? '' : ctx).trim().toLowerCase();
  if (!n || !c) return null;
  return CITY_LL_OVERRIDES[`${n}|${c}`] || null;
}


/**
 * US 3-digit postal prefix → `[lat, lon]` of the principal city of that postal
 * area.
 *
 * 2026-09-24 optimize-16 (U1 item 43): this was the artifact's 8-entry hand
 * table; it is now DERIVED from data/us-zip3.js (864 prefixes, built from the
 * GeoNames gazetteer this app ships — see that file's header), so the map and
 * the ranked list's labels read one table. A ZIP3 is an AREA, not a point: every
 * symbol drawn from this table is flagged approximate at the point of drawing.
 */
export const ZIP3_LL = Object.freeze(
  Object.fromEntries(Object.entries(US_ZIP3).map(([z, row]) => [z, [row[0], row[1]]])),
);

/**
 * zip3LL('630') → `[lat, lon]` or `null`. Accepts a bare or `ZIP3-`-prefixed key
 * and ZERO-PADS it — the store writes 'ZIP3-20' for the 020 area.
 */
export function zip3LL(zip3) {
  const z = zip3Key(zip3);
  return (z && ZIP3_LL[z]) || null;
}
