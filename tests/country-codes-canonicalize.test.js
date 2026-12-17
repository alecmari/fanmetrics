'use strict';

// Country identity canonicalization (geo round 2).
//
// Platforms disagree about country identity: Amazon writes the ISO-2 code as
// BOTH code and name ('US'/'US'), Apple writes ISO-3 + full name
// ('USA'/'United States'), Spotify writes proper names only. Grouping by raw
// name split the same country into multiple side-list rows with broken share
// percentages ("US 1,602 33.7%" + "United States 1,200 25.2%").
//
// canonicalizeCountries merges by ISO-2, sums listeners, recomputes share %,
// and resolves display names that match the world map's data-name keys.

const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');

async function load() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'country-codes.js')
  );
  return mod;
}

test('iso2Of resolves ISO-2, ISO-3, name-as-code, and display names', async () => {
  const { iso2Of } = await load();
  assert.equal(iso2Of({ code: 'US' }), 'US');
  assert.equal(iso2Of({ code: 'USA' }), 'US');
  assert.equal(iso2Of({ code: null, name: 'US' }), 'US', 'amazon name-as-ISO2 pattern');
  assert.equal(iso2Of({ code: null, name: 'United States' }), 'US');
  assert.equal(iso2Of({ code: null, name: 'United States of America' }), 'US', 'alias');
  assert.equal(iso2Of({ code: 'GBR', name: 'United Kingdom' }), 'GB');
  assert.equal(iso2Of({ code: null, name: 'Czech Republic' }), 'CZ', 'legacy name alias');
  assert.equal(iso2Of({ code: null, name: 'Narnia' }), null, 'unknown stays null');
});

test('displayName matches the world map data-name convention', async () => {
  const { displayName } = await load();
  assert.equal(displayName('CZ'), 'Czechia', 'short modern name, not "Czech Republic"');
  assert.equal(displayName('KR'), 'South Korea');
  assert.equal(displayName('TW'), 'Taiwan');
  assert.equal(displayName('XX', 'fallback'), 'fallback');
});

test('canonicalizeCountries merges variants, sums listeners, recomputes shares', async () => {
  const { canonicalizeCountries } = await load();
  const merged = canonicalizeCountries([
    { code: 'US', name: 'US', listeners: 383 },                                   // amazon
    { code: 'US', name: 'US', listeners: 12 },                                    // amazon (2nd row)
    { code: 'USA', name: 'United States', listeners: 1200, activeListeners: 745 },// apple
    { code: 'GBR', name: 'United Kingdom', listeners: 300 },                      // apple
    { code: null, name: 'GB', listeners: 216 },                                   // amazon
  ]);
  assert.equal(merged.length, 2, 'one row per country');
  assert.equal(merged[0].code, 'US');
  assert.equal(merged[0].name, 'United States');
  assert.equal(merged[0].listeners, 1595, 'all US variants summed');
  assert.equal(merged[1].code, 'GB');
  assert.equal(merged[1].listeners, 516, 'GB + United Kingdom summed');
  // Shares recomputed over the MERGED total (1595+516=2111).
  assert.equal(merged[0].sharePct, 75.6);
  assert.equal(merged[1].sharePct, 24.4);
  // activePct recomputed from summed values: 745/1595.
  assert.equal(merged[0].activePct, 46.7);
  assert.equal(merged[1].activePct, null, 'no active data → honest null');
});

test('unknown countries pass through keyed by name — never dropped, never merged wrongly', async () => {
  const { canonicalizeCountries } = await load();
  const merged = canonicalizeCountries([
    { code: null, name: 'Narnia', listeners: 5 },
    { code: null, name: 'narnia', listeners: 3 },
    { code: 'US', name: 'US', listeners: 92 },
  ]);
  const narnia = merged.find((c) => c.name.toLowerCase() === 'narnia');
  assert.ok(narnia, 'unknown country kept');
  assert.equal(narnia.listeners, 8, 'case-insensitive name merge for unknowns');
  assert.equal(narnia.code, null);
});

test('empty / null-listener input behaves honestly', async () => {
  const { canonicalizeCountries } = await load();
  assert.deepEqual(canonicalizeCountries([]), []);
  assert.deepEqual(canonicalizeCountries(null), []);
  const merged = canonicalizeCountries([{ code: 'DE', name: 'Germany', listeners: null }]);
  assert.equal(merged[0].listeners, null, 'no listeners stays null, not 0');
  assert.equal(merged[0].sharePct, null, 'no share when no listeners');
});
