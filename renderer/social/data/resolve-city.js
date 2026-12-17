// renderer/social/data/resolve-city.js
//
// City name → coordinate resolution for the geo instrument, over the generated
// GeoNames gazetteer (`city-gazetteer.js`). S9 unit B3.
//
// ── WHAT THIS REPLACES ──────────────────────────────────────────────────────
// `components/geo-city-match.js` carries a 24-entry hand table (CITY_LL_OVERRIDES)
// plus a country-refusal table (CITY_LL_COUNTRY), consulted before the
// world-cities lookup. The hand table exists because a mockup had no database;
// what it actually encodes is a set of DISAMBIGUATION DECISIONS ("two Kansas
// Citys", "Wilmington NC vs DE"). This module answers the same question from
// real data and — crucially — refuses to answer when the data cannot decide.
//
// ── INTENDED CALL SITE (integration is a NAMED FOLLOW-UP, not done here) ────
// `renderer/social/components/geo-map.js` currently resolves a city row with:
//
//     const ll = (regionCtx ? cityLL(r.name, regionCtx) : null)
//             || cityLL(r.name, r.code)
//             || cityLL(r.name, iso);
//
// The follow-up replaces that chain with a single call whose country argument is
// the row's own captured ISO-2 (`r.code`, falling back to the country the row was
// grouped under):
//
//     const index = await loadCityIndex();               // once, lazily
//     const hit   = resolveCityIn(index, r.name, r.code || iso);
//     const ll    = hit ? [hit.lat, hit.lon] : null;     // null ⇒ "not on map"
//
// geo-map.js is owned by another writer; this module is deliberately NOT wired in.
//
// ── THE HONESTY CONTRACT ────────────────────────────────────────────────────
// A miss returns `null`. That is a real answer, and the map's existing "not on
// map" tag is its surface. In particular this module will NOT pick between two
// same-named cities when no country is supplied — "London" with no country is
// London GB and London CA and eleven others, and a confidently drawn dot on the
// wrong continent is worse than an unplaced row, because the unplaced count is
// stated and a misplaced dot is not. Callers that want to see the tie can ask
// `lookupCity`, which returns `{ status: 'ambiguous', candidates }`.
//
// Population is used ONLY to break a tie WITHIN a country the caller supplied.
// It is never used to break a tie across countries.

/**
 * Fold a name to a comparison key: strip diacritics, normalise curly quotes and
 * dashes, lowercase, reduce every other punctuation run to a single space.
 *
 * This MUST stay identical to `foldName` in `scripts/generate-city-gazetteer.mjs`
 * — the generator uses it to decide which aliases are redundant, so a drift here
 * makes this resolver look for keys the generator elided.
 *
 * A name in a non-Latin script folds to `''`. That is why the gazetteer carries
 * the GeoNames ASCII form of every such city as an alias: `''` is never indexed.
 *
 * @param {unknown} s
 * @returns {string}
 */
export function foldName(s) {
  return String(s == null ? '' : s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’ʼ‘]/g, "'")
    .replace(/[‐-―]/g, '-')
    .toLowerCase()
    .replace(/[^a-z0-9'\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** @returns {string} an uppercase ISO-3166-1 alpha-2 code, or '' if the input is not one. */
function normCountry(cc) {
  const s = String(cc == null ? '' : cc).trim().toUpperCase();
  return /^[A-Z]{2}$/.test(s) ? s : '';
}

/**
 * @typedef {object} CityMatch
 * @property {string} name         Display name, diacritics intact.
 * @property {number} lat
 * @property {number} lon
 * @property {string} countryCode  ISO-3166-1 alpha-2.
 * @property {number} population   GeoNames figure; ordering input only, not a reported metric.
 * @property {'name'|'alias'} matchedOn  Whether the display name or an alternate spelling matched.
 * @property {boolean} countryScoped     Whether a caller-supplied country narrowed the result.
 */

/**
 * @typedef {object} CityLookup
 * @property {'hit'|'ambiguous'|'miss'} status
 * @property {CityMatch|null} match       The resolved city, or null unless status==='hit'.
 * @property {CityMatch[]} candidates     Every city the name could mean, population-desc.
 *                                        Populated for 'hit' and 'ambiguous'; empty for 'miss'.
 */

/**
 * Build the lookup index over a gazetteer module's exports.
 *
 * Pure: takes the data, imports nothing. Tests drive it with a small fixture;
 * `loadCityIndex()` drives it with the generated 24k-row module.
 *
 * @param {{ CITIES: Array<[string,string,number,number,number]>, ALIASES?: Array<[string,number]> }} gazetteer
 * @returns {{ byName: Map<string, number[]>, byAlias: Map<string, number[]>, cities: Array }}
 */
export function buildCityIndex(gazetteer) {
  const cities = (gazetteer && gazetteer.CITIES) || [];
  const aliases = (gazetteer && gazetteer.ALIASES) || [];

  const byName = new Map();
  const byAlias = new Map();

  // CITIES arrives population-desc from the generator, so pushing in order leaves
  // every bucket population-desc without a second sort — and the generator's
  // total order (population, country, name, geonameId) makes that deterministic.
  for (let i = 0; i < cities.length; i++) {
    const key = foldName(cities[i][0]);
    if (!key) continue;                       // non-Latin display name: the alias carries it
    const bucket = byName.get(key);
    if (bucket) bucket.push(i); else byName.set(key, [i]);
  }

  for (const [alias, idx] of aliases) {
    if (!alias || !cities[idx]) continue;
    const bucket = byAlias.get(alias);
    if (bucket) bucket.push(idx); else byAlias.set(alias, [idx]);
  }
  // ALIASES is sorted by (alias, cityIndex) and cityIndex is population-rank, so
  // each alias bucket is already population-desc too.

  return { byName, byAlias, cities };
}

/**
 * @param {Array} row  a CITIES tuple
 * @param {'name'|'alias'} matchedOn
 * @param {boolean} countryScoped
 * @returns {CityMatch}
 */
function toMatch(row, matchedOn, countryScoped) {
  return {
    name: row[0],
    countryCode: row[1],
    lat: row[2],
    lon: row[3],
    population: row[4],
    matchedOn,
    countryScoped,
  };
}

/**
 * Resolve a city name against a built index, with full diagnostics.
 *
 * Order:
 *   1. DISPLAY NAME, exact fold. If a country was supplied, only cities in that
 *      country count — a hit elsewhere is not a fallback, it is a different city.
 *   2. ALIAS, exact fold, same country rule. An alias never outranks a display
 *      name: "Nice" is the city in France before it is anyone's alternate
 *      spelling of something else.
 *   3. Miss.
 *
 * Ties:
 *   · WITH a country — the most populous city of that name in that country wins,
 *     and `status` is 'hit'. This is a documented convention, not a guess: within
 *     one country, an audience row naming "Springfield" with no further
 *     qualification overwhelmingly means the largest one, and the alternative
 *     (refusing every US city with a common name) would throw away most of the map.
 *   · WITHOUT a country — 'ambiguous', `match: null`. There is no defensible way
 *     to choose between London GB and London CA from a bare string.
 *
 * @param {{ byName: Map, byAlias: Map, cities: Array }} index
 * @param {string} name
 * @param {string} [countryCode]  ISO-3166-1 alpha-2; anything else is treated as absent.
 * @returns {CityLookup}
 */
export function lookupCityIn(index, name, countryCode) {
  const MISS = { status: 'miss', match: null, candidates: [] };
  if (!index || !index.byName) return MISS;

  const key = foldName(name);
  if (!key) return MISS;
  const cc = normCountry(countryCode);

  for (const [map, matchedOn] of [[index.byName, 'name'], [index.byAlias, 'alias']]) {
    const bucket = map.get(key);
    if (!bucket || bucket.length === 0) continue;

    const rows = bucket.map(i => index.cities[i]).filter(Boolean);
    const scoped = cc ? rows.filter(r => r[1] === cc) : rows;

    if (scoped.length === 0) {
      // The name is known, but not in the country the row was captured under.
      // Fall through to the alias tier; if that fails too this is a miss, NOT a
      // silent relocation to whichever country does have the name (the exact
      // defect CITY_LL_COUNTRY was added to stop in the hand table).
      continue;
    }

    const candidates = scoped.map(r => toMatch(r, matchedOn, Boolean(cc)));
    if (cc || candidates.length === 1) {
      return { status: 'hit', match: candidates[0], candidates };
    }
    return { status: 'ambiguous', match: null, candidates };
  }

  return MISS;
}

/**
 * The plain answer: a `CityMatch`, or `null`.
 *
 * `null` covers both "never heard of it" and "cannot tell which one you mean".
 * Callers that need to tell those apart use {@link lookupCityIn}.
 *
 * @param {{ byName: Map, byAlias: Map, cities: Array }} index
 * @param {string} name
 * @param {string} [countryCode]
 * @returns {CityMatch|null}
 */
export function resolveCityIn(index, name, countryCode) {
  return lookupCityIn(index, name, countryCode).match;
}

// ── lazy default index ──────────────────────────────────────────────────────
// The gazetteer is ~1.5 MB and has no business in the startup bundle, so it is
// dynamically imported on first use and the built index is memoised. The promise
// itself is cached, so concurrent callers share one parse.

let _indexPromise = null;

/**
 * Load (once) and index the generated gazetteer.
 * @returns {Promise<{ byName: Map, byAlias: Map, cities: Array }>}
 */
export function loadCityIndex() {
  if (!_indexPromise) {
    _indexPromise = import('./city-gazetteer.js')
      .then(mod => buildCityIndex(mod))
      .catch(err => {
        // A failed load must not poison every later call, and must not be
        // mistaken for "no such city": reset so a retry is possible and rethrow.
        _indexPromise = null;
        throw err;
      });
  }
  return _indexPromise;
}

/**
 * Convenience resolver over the default gazetteer.
 * @param {string} name
 * @param {string} [countryCode]
 * @returns {Promise<CityMatch|null>}
 */
export async function resolveCity(name, countryCode) {
  return resolveCityIn(await loadCityIndex(), name, countryCode);
}

/**
 * Convenience diagnostic lookup over the default gazetteer.
 * @param {string} name
 * @param {string} [countryCode]
 * @returns {Promise<CityLookup>}
 */
export async function lookupCity(name, countryCode) {
  return lookupCityIn(await loadCityIndex(), name, countryCode);
}

/** Test seam: drop the memoised index so a fresh gazetteer can be loaded. */
export function _resetCityIndexCache() {
  _indexPromise = null;
}
