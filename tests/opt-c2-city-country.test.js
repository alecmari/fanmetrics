'use strict';

// tests/opt-c2-city-country.test.js — optimize-16 unit C2, 2026-09-24.
//
// Pins the city → country attribution that replaced data/world-cities.js +
// geo-city-match.js matchCities: components/geo-map.js `cityCountry`, over the
// same GeoNames gazetteer the map places pins with, and the release-detail
// adapter (mapGeoVM) that consumes it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (...p) => path.join(ROOT, 'renderer', 'social', ...p);
const esm = (...p) => import('file://' + R(...p));

test('C2 · world-cities.js is gone and nothing imports it or matchCities', () => {
  assert.equal(fs.existsSync(R('data', 'world-cities.js')), false);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : (p.endsWith('.js') ? [p] : []);
  });
  for (const f of walk(R())) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/import\(?[^;]*world-cities\.js/.test(src), `${path.relative(ROOT, f)} imports world-cities.js`);
    assert.ok(!/\bmatchCities\s*\(/.test(src), `${path.relative(ROOT, f)} calls matchCities`);
  }
});

test('C2 · cityCountry: the row\'s own captured country wins, in any spelling', async () => {
  const m = await esm('components', 'geo-map.js');
  assert.equal(m.cityCountry({ name: 'London', code: 'CAN', region: 'Ontario' }), 'CA');
  assert.equal(m.cityCountry({ name: 'Portland', code: 'US', region: 'ME' }), 'US');
  assert.equal(m.cityCountry({ name: 'Paris', code: 'FR' }), 'FR');
});

test('C2 · cityCountry: a US state with no country means US', async () => {
  const m = await esm('components', 'geo-map.js');
  assert.equal(m.cityCountry({ name: 'Portland', code: '', region: 'ME' }), 'US');
  assert.equal(m.cityCountry({ name: 'Lawrence', code: null, region: 'Kansas' }), 'US');
});

test('C2 · cityCountry: gazetteer answers unique names; cross-country ties stay null; blanks are null', async () => {
  const m = await esm('components', 'geo-map.js');
  await m.whenCityIndexReady();
  assert.equal(m.cityCountry({ name: 'Chattanooga' }), 'US');
  assert.equal(m.cityCountry({ name: 'Ho Chi Minh' }), 'VN', 'CITY_NAME_FIXES apply');
  // "London" exists in GB and CA (and more): never broken by population.
  assert.equal(m.cityCountry({ name: 'London' }), null);
  assert.equal(m.cityCountry({ name: '' }), null);
  assert.equal(m.cityCountry(null), null);
  assert.equal(m.cityCountry({ name: 'Zzyzxqqq Nowhere' }), null);
});

test('C2 · release-detail geo VM attributes each city per row through cityCountry', async () => {
  const cities = [
    { name: 'Portland', region: 'ME', code: '', listeners: 40 },
    { name: 'Portland', region: '', code: 'GB', listeners: 3 },
    { name: 'London', region: '', code: '', listeners: 9 },
    { name: 'Chattanooga', region: '', code: '', listeners: 5 },
  ];
  globalThis.window = {
    api: {
      v2: {
        discography: {
          releaseDetail: async () => ({
            id: 'r1', title: 'T', demographics: null, signals: [], availability: null,
            geo: { countries: [{ name: 'United States', code: 'US', listeners: 45 }], cities },
            chart: { series: [], xLabels: [] }, table: [], total: null, history: [], summary: [],
          }),
        },
      },
    },
  };
  const { loadReleaseDetailVM } = await esm('adapters', 'discography-adapter.js');
  const vm = await loadReleaseDetailVM('acct', 'r1');
  const got = vm.geo.cities.map((c) => [c.name, c.countryCode]);
  assert.deepEqual(got, [
    ['Portland', 'US'],
    ['Portland', 'GB'], // per row — no longer collapsed onto the first "portland"
    ['London', null],   // ambiguous across countries: honest null, not GB by population
    ['Chattanooga', 'US'],
  ]);
});
