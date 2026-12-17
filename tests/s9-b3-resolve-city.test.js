'use strict';

// S9 B3 — unit tests for renderer/social/data/resolve-city.js over the generated
// GeoNames gazetteer (renderer/social/data/city-gazetteer.js).
//
// Two tiers:
//   · FIXTURE tests drive the pure index/lookup functions with a hand-built,
//     deliberately ambiguous dataset — the disambiguation contract is asserted
//     against data whose ties are constructed, not hoped for.
//   · GAZETTEER tests assert the same contract against the real 24k-row module,
//     including the diacritic cases the whole unit exists for.
//
// No network, no DB, no file writes.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const DATA = path.resolve(__dirname, '..', 'renderer', 'social', 'data');
const RESOLVER = 'file://' + path.join(DATA, 'resolve-city.js');
const GAZETTEER = 'file://' + path.join(DATA, 'city-gazetteer.js');

async function load() { return import(RESOLVER); }
async function realIndex() {
  const { buildCityIndex } = await load();
  return buildCityIndex(await import(GAZETTEER));
}

// ── Fixture ────────────────────────────────────────────────────────────────
// Population-desc, as the generator emits. Deliberate ties:
//   · London GB / London CA   — same name, DIFFERENT countries (global ambiguity)
//   · Springfield US x2       — same name, SAME country (in-country tie)
//   · Zürich CH               — diacritic in the display name
//   · Kyiv UA                 — non-Latin display name reachable only via alias
const FIXTURE = {
  CITIES: [
    ['London',       'GB', 51.508,  -0.126, 8961989],
    ['München',      'DE', 48.137,  11.576, 1260391],
    ['Zürich',       'CH', 47.367,   8.550,  341730],
    ['Київ',         'UA', 50.451,  30.523, 2797553],
    ['Springfield',  'US', 39.802, -89.644,  116565],
    ['Springfield',  'US', 42.101, -72.590,  105000],
    ['London',       'CA', 42.983, -81.233,  346765],
  ],
  ALIASES: [
    ['kyiv', 3],
    ['munich', 1],
    ['zurich', 2],   // redundant with the fold, but harmless — asserts alias tier works
  ],
};

// ── foldName ────────────────────────────────────────────────────────────────

test('B3 foldName: strips diacritics, lowercases, normalises punctuation', async () => {
  const { foldName } = await load();
  assert.equal(foldName('Zürich'), 'zurich');
  assert.equal(foldName('São Paulo'), 'sao paulo');
  assert.equal(foldName('MÜNCHEN'), 'munchen');
  assert.equal(foldName("Xi'an"), "xi'an");
  assert.equal(foldName('Xi’an'), "xi'an", 'curly apostrophe normalises to straight');
  assert.equal(foldName('  New   York  '), 'new york', 'whitespace collapses');
  assert.equal(foldName(null), '');
  assert.equal(foldName(undefined), '');
  assert.equal(foldName(''), '');
  assert.equal(foldName('Київ'), '', 'a non-Latin name folds to empty — the alias carries it');
});

// ── Fixture: hits ───────────────────────────────────────────────────────────

test('B3 fixture: an unambiguous name resolves without a country', async () => {
  const { buildCityIndex, resolveCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  const hit = resolveCityIn(idx, 'München');
  assert.ok(hit, 'München resolves');
  assert.equal(hit.countryCode, 'DE');
  assert.equal(hit.lat, 48.137);
  assert.equal(hit.matchedOn, 'name');
});

test('B3 fixture: diacritics fold — "Zurich" finds "Zürich" and keeps the display name', async () => {
  const { buildCityIndex, resolveCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  const hit = resolveCityIn(idx, 'Zurich', 'CH');
  assert.ok(hit, 'the unaccented spelling resolves');
  assert.equal(hit.name, 'Zürich', 'the DISPLAY name keeps its diacritics');
  assert.equal(hit.countryCode, 'CH');
  assert.deepEqual(resolveCityIn(idx, 'Zürich', 'CH'), hit, 'accented and unaccented agree');
});

test('B3 fixture: an exonym resolves through the alias tier', async () => {
  const { buildCityIndex, lookupCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  const res = lookupCityIn(idx, 'Munich', 'DE');
  assert.equal(res.status, 'hit');
  assert.equal(res.match.name, 'München');
  assert.equal(res.match.matchedOn, 'alias');
});

test('B3 fixture: a non-Latin display name is reachable only through its ASCII alias', async () => {
  const { buildCityIndex, lookupCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  const res = lookupCityIn(idx, 'Kyiv', 'UA');
  assert.equal(res.status, 'hit');
  assert.equal(res.match.name, 'Київ');
  assert.equal(res.match.matchedOn, 'alias');
});

// ── Fixture: ambiguity ──────────────────────────────────────────────────────

test('B3 fixture: an ambiguous name with NO country is an honest refusal, not a guess', async () => {
  const { buildCityIndex, resolveCityIn, lookupCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  assert.equal(resolveCityIn(idx, 'London'), null,
    'London GB vs London CA cannot be decided from a bare string — must NOT pick the bigger one');

  const res = lookupCityIn(idx, 'London');
  assert.equal(res.status, 'ambiguous');
  assert.equal(res.match, null);
  assert.deepEqual(res.candidates.map(c => c.countryCode), ['GB', 'CA'],
    'both readings are reported, population-desc, so a caller can surface the tie');
});

test('B3 fixture: the SAME ambiguous name WITH a country resolves to that country', async () => {
  const { buildCityIndex, resolveCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  const gb = resolveCityIn(idx, 'London', 'GB');
  const ca = resolveCityIn(idx, 'London', 'CA');
  assert.equal(gb.countryCode, 'GB');
  assert.equal(gb.lat, 51.508);
  assert.equal(ca.countryCode, 'CA');
  assert.equal(ca.lat, 42.983);
  assert.notEqual(gb.lat, ca.lat, 'the country argument is what decides — not population');
  assert.equal(gb.countryScoped, true);
});

test('B3 fixture: an in-country tie takes the most populous, and says so', async () => {
  const { buildCityIndex, lookupCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  const res = lookupCityIn(idx, 'Springfield', 'US');
  assert.equal(res.status, 'hit', 'within one country the convention settles it');
  assert.equal(res.match.population, 116565, 'the larger Springfield wins');
  assert.equal(res.candidates.length, 2, 'the other reading is still reported');
});

// ── Fixture: misses ─────────────────────────────────────────────────────────

test('B3 fixture: a name in the wrong country is a MISS, never a relocation', async () => {
  const { buildCityIndex, lookupCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  // Zürich exists — but not in the US. The resolver must not fall back to CH.
  const res = lookupCityIn(idx, 'Zurich', 'US');
  assert.equal(res.status, 'miss');
  assert.equal(res.match, null);
});

test('B3 fixture: guaranteed misses return null and never throw', async () => {
  const { buildCityIndex, resolveCityIn, lookupCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  for (const bad of ['Zzzyxville', '', '   ', null, undefined, 42, {}, '!!!']) {
    assert.equal(resolveCityIn(idx, bad), null, `no match for ${JSON.stringify(bad)}`);
    assert.equal(lookupCityIn(idx, bad).status, 'miss');
  }
  assert.equal(resolveCityIn(null, 'London', 'GB'), null, 'a missing index is a miss, not a crash');
});

test('B3 fixture: a malformed country code is treated as absent, not as a filter', async () => {
  const { buildCityIndex, lookupCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);

  // 'USA' / '' / null are not ISO-2. They must degrade to "no country supplied",
  // which for an ambiguous name means the honest refusal — NOT a filter that
  // matches nothing and reports a miss for a city the gazetteer clearly has.
  assert.equal(lookupCityIn(idx, 'London', 'USA').status, 'ambiguous');
  assert.equal(lookupCityIn(idx, 'München', '').status, 'hit');
  assert.equal(lookupCityIn(idx, 'München', null).status, 'hit');
});

test('B3 fixture: country code matching is case-insensitive', async () => {
  const { buildCityIndex, resolveCityIn } = await load();
  const idx = buildCityIndex(FIXTURE);
  assert.deepEqual(resolveCityIn(idx, 'London', 'gb'), resolveCityIn(idx, 'London', 'GB'));
});

// ── Determinism ─────────────────────────────────────────────────────────────

test('B3: resolution is deterministic across repeated calls and rebuilt indexes', async () => {
  const { buildCityIndex, resolveCityIn } = await load();

  const a = buildCityIndex(FIXTURE);
  const b = buildCityIndex(FIXTURE);
  for (const [name, cc] of [['London', 'GB'], ['London', null], ['Springfield', 'US'], ['Munich', 'DE']]) {
    const first = resolveCityIn(a, name, cc);
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(resolveCityIn(a, name, cc), first, `${name}/${cc} stable within one index`);
    }
    assert.deepEqual(resolveCityIn(b, name, cc), first, `${name}/${cc} stable across rebuilds`);
  }
});

// ── The real gazetteer ──────────────────────────────────────────────────────

test('B3 gazetteer: shape and CC BY attribution are intact', async () => {
  const mod = await import(GAZETTEER);
  assert.ok(Array.isArray(mod.CITIES) && mod.CITIES.length > 20000, 'a real number of cities');
  assert.ok(Array.isArray(mod.ALIASES) && mod.ALIASES.length > 1000, 'aliases present');

  const meta = mod.CITY_GAZETTEER_META;
  assert.equal(meta.license, 'CC BY 4.0', 'the licence is declared in the data, not only the comment');
  assert.match(meta.attribution, /GeoNames/, 'attribution names GeoNames');
  assert.equal(meta.cityCount, mod.CITIES.length, 'declared count matches the actual rows');
  assert.equal(meta.aliasCount, mod.ALIASES.length, 'declared alias count matches');

  for (const [name, cc, lat, lon, pop] of mod.CITIES.slice(0, 200)) {
    assert.equal(typeof name, 'string');
    assert.match(cc, /^[A-Z]{2}$/, `${name} has an ISO-2 country`);
    assert.ok(Number.isFinite(lat) && lat >= -90 && lat <= 90, `${name} lat in range`);
    assert.ok(Number.isFinite(lon) && lon >= -180 && lon <= 180, `${name} lon in range`);
    assert.ok(Number.isFinite(pop) && pop >= meta.minPopulation, `${name} meets the population floor`);
  }
});

test('B3 gazetteer: cities are ordered population-desc (the resolver relies on it)', async () => {
  const { CITIES } = await import(GAZETTEER);
  for (let i = 1; i < CITIES.length; i++) {
    assert.ok(CITIES[i][4] <= CITIES[i - 1][4],
      `row ${i} (${CITIES[i][0]}) breaks population-desc order`);
  }
});

test('B3 gazetteer: known diacritic hits resolve to the right country', async () => {
  const { resolveCityIn } = await load();
  const idx = await realIndex();

  const cases = [
    ['Zurich', 'CH'], ['Zürich', 'CH'],
    ['Sao Paulo', 'BR'], ['São Paulo', 'BR'],
    ['Malmo', 'SE'], ['Malmö', 'SE'],
    ['Bogota', 'CO'], ['Bogotá', 'CO'],
    ['Dusseldorf', 'DE'], ['Düsseldorf', 'DE'],
  ];
  for (const [name, cc] of cases) {
    const hit = resolveCityIn(idx, name, cc);
    assert.ok(hit, `${name} resolves`);
    assert.equal(hit.countryCode, cc, `${name} is in ${cc}`);
  }

  // Accented and unaccented spellings must land on the SAME row, not two rows
  // that happen to share a country.
  for (const [plain, accented, cc] of [['Zurich', 'Zürich', 'CH'], ['Sao Paulo', 'São Paulo', 'BR']]) {
    assert.deepEqual(resolveCityIn(idx, plain, cc), resolveCityIn(idx, accented, cc),
      `${plain} and ${accented} are one city`);
  }
});

test('B3 gazetteer: English exonyms resolve through aliases', async () => {
  const { resolveCityIn } = await load();
  const idx = await realIndex();

  for (const [name, cc] of [['Munich', 'DE'], ['Cologne', 'DE'], ['Kyiv', 'UA'], ['Vienna', 'AT']]) {
    const hit = resolveCityIn(idx, name, cc);
    assert.ok(hit, `${name} resolves via the gazetteer`);
    assert.equal(hit.countryCode, cc);
  }
});

test('B3 gazetteer: "London" is refused without a country and settled with one', async () => {
  const { lookupCityIn, resolveCityIn } = await load();
  const idx = await realIndex();

  const bare = lookupCityIn(idx, 'London');
  assert.equal(bare.status, 'ambiguous', 'the real dataset has more than one London');
  assert.equal(bare.match, null, 'no coordinate is handed out on a tie');
  assert.ok(bare.candidates.length > 1, 'the readings are reported');

  const gb = resolveCityIn(idx, 'London', 'GB');
  const ca = resolveCityIn(idx, 'London', 'CA');
  assert.equal(gb.countryCode, 'GB');
  assert.equal(ca.countryCode, 'CA');
  assert.ok(Math.abs(gb.lon - ca.lon) > 50, 'they are genuinely different places');
});

test('B3 gazetteer: a guaranteed miss stays a miss', async () => {
  const { lookupCityIn } = await load();
  const idx = await realIndex();

  for (const bad of ['Qzzyxvilleburg', 'Not A Real City 12345', '']) {
    const res = lookupCityIn(idx, bad);
    assert.equal(res.status, 'miss', `${JSON.stringify(bad)} is a miss`);
    assert.equal(res.match, null);
    assert.deepEqual(res.candidates, []);
  }
});

test('B3 gazetteer: resolution is deterministic across two independent indexes', async () => {
  const { resolveCityIn } = await load();
  const a = await realIndex();
  const b = await realIndex();

  for (const [name, cc] of [['London', 'GB'], ['Springfield', 'US'], ['Munich', 'DE'], ['Paris', 'FR'], ['Zurich', 'CH']]) {
    assert.deepEqual(resolveCityIn(a, name, cc), resolveCityIn(b, name, cc), `${name}/${cc} stable`);
  }
});

test('B3 gazetteer: the async convenience API agrees with the pure one', async () => {
  const { resolveCity, resolveCityIn, _resetCityIndexCache } = await load();
  _resetCityIndexCache();
  const idx = await realIndex();

  assert.deepEqual(await resolveCity('Zurich', 'CH'), resolveCityIn(idx, 'Zurich', 'CH'));
  assert.equal(await resolveCity('London'), null, 'the honest refusal survives the async wrapper');
  assert.equal(await resolveCity('Qzzyxvilleburg', 'US'), null);
});

// ── Parity with the hand table this unit replaces ───────────────────────────
//
// components/geo-city-match.js carries CITY_LL_OVERRIDES — 21 bare-name entries
// plus 3 context-qualified ones. The integration follow-up can only retire that
// table if the gazetteer reproduces its decisions, so the decisions are pinned
// here rather than assumed. Two results are recorded honestly instead of being
// engineered away: one city the dump genuinely does not carry, and one
// disambiguation a country code alone cannot express.

const HAND_TABLE = [
  ['london',       'GB', 51.507,   -0.128],
  ['chicago',      'US', 41.878,  -87.630],
  ['new york',     'US', 40.713,  -74.006],
  ['melbourne',    'AU', -37.814, 144.963],
  ['singapore',    'SG',  1.352,  103.820],
  ['brisbane',     'AU', -27.470, 153.021],
  ['dallas',       'US', 32.777,  -96.797],
  ['los angeles',  'US', 34.052, -118.244],
  ['tokyo',        'JP', 35.690,  139.692],
  ['baton rouge',  'US', 30.451,  -91.187],
  ['vancouver',    'CA', 49.283, -123.121],
  ['charlotte',    'US', 35.227,  -80.843],
  ['detroit',      'US', 42.331,  -83.046],
  ['houston',      'US', 29.760,  -95.370],
  ['olathe',       'US', 38.881,  -94.819],
  ['lenexa',       'US', 38.954,  -94.734],
  ['denver',       'US', 39.739, -104.990],
  ['kansas city',  'US', 39.100,  -94.579],
  ['wilmington',   'US', 34.226,  -77.945],
  ['aurora',       'US', 39.729, -104.832],
];

test('B3 parity: the gazetteer reproduces every hand-table coordinate it can carry', async () => {
  const { resolveCityIn } = await load();
  const idx = await realIndex();

  for (const [name, cc, lat, lon] of HAND_TABLE) {
    const hit = resolveCityIn(idx, name, cc);
    assert.ok(hit, `${name} (${cc}) resolves from the gazetteer`);
    assert.equal(hit.countryCode, cc, `${name} lands in ${cc}`);
    // Within ~0.1° (≈11 km at the equator). Both numbers are city CENTROIDS
    // picked by different hands — the hand table puts Singapore at 1.352,103.820
    // and GeoNames at 1.290,103.850, ~7 km apart and both unarguably Singapore.
    // The assertion is "same city", not "same pixel"; tightening it to a few
    // hundred metres would only be asserting that one hand copied the other.
    assert.ok(Math.abs(hit.lat - lat) < 0.1 && Math.abs(hit.lon - lon) < 0.1,
      `${name} at ${hit.lat},${hit.lon} matches the hand table's ${lat},${lon}`);
  }
});

test('B3 parity: Branson MO is an ACKNOWLEDGED gap, not a silent one', async () => {
  const { lookupCityIn } = await load();
  const idx = await realIndex();

  // Branson's population (~12,900) is below the cities15000 dump's own 15,000
  // floor, so no --min-population setting recovers it. The honest outcome is a
  // miss the map reports as "not on map" — NOT a hand-typed coordinate smuggled
  // back in, which is the invented-dataset shape this unit exists to remove.
  // If the map must place Branson, that is a decision to take a finer GeoNames
  // dump (cities5000/cities1000), not to reopen a hand table.
  const res = lookupCityIn(idx, 'Branson', 'US');
  assert.equal(res.status, 'miss', 'below the dump floor → miss');
  assert.equal(res.match, null);
});

test('B3 parity: a sub-national qualifier is beyond this API — and it refuses rather than guesses', async () => {
  const { lookupCityIn } = await load();
  const idx = await realIndex();

  // The hand table distinguishes 'kansas city' (KC MO) from 'kansas city|us · ks'
  // (KC KS) — an ADMIN1-level split. This resolver's only qualifier is a country,
  // so 'Kansas City' + 'US' resolves to the larger (Missouri) one and reports the
  // Kansas one as a second candidate. The caller can see the tie; what it must
  // never get is a confident KS coordinate it did not ask for.
  const res = lookupCityIn(idx, 'Kansas City', 'US');
  assert.equal(res.status, 'hit');
  assert.ok(res.candidates.length >= 2, 'both Kansas Citys are reported as candidates');
  assert.ok(res.match.population >= res.candidates[1].population,
    'the in-country tie-break is population, and it is visible in the candidates');
});
