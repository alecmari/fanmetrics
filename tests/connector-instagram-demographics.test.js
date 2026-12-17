'use strict';

// WU-B1 — Instagram connector: audience demographics / geo path.
// PARITY CRITERION: IG-PROV-1 (demographics half) — "demographics/geo rows source:'api'".
//
// This covers the NEW, optional demographics/geo path of §4.1 that the connector
// emits on the scrape envelope when Meta returns follower_demographics data, and
// the <100-follower suppression case (IG-EMPTY-2 sister condition) where Meta
// suppresses the metric and the connector emits NO demographics/geo keys.
//
// Lives in its own flat test file (not connector-instagram.test.js) to avoid
// colliding with the parallel WU-B6 edits to that file. All tests are OFFLINE —
// fixture JSON only, fake injected client, no live network.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const FIXTURES = path.join(__dirname, 'fixtures', 'meta');
function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
}

const F_USER = fixture('ig-user.json');
const F_MEDIA = fixture('ig-media.json');
const F_INSIGHTS_VIEWS = fixture('ig-media-insights-views.json');
const F_COMMENTS = fixture('ig-comments.json');
const F_DEMOGRAPHICS = fixture('ig-demographics.json');
const F_DEMOGRAPHICS_SUPPRESSED = fixture('ig-demographics-suppressed.json');
const F_DEMOGRAPHICS_EMPTY = fixture('ig-demographics-empty.json');

const { createMetaClient } = require('../electron/meta/client');
const { scrape } = require('../src/scrapers/instagram');

// Real mapping client (fake store) so the actual mapIgMedia/mapIgDemographics
// logic under test runs — no network.
function makeRealMappingClient() {
  const store = {
    getEntry(ns, key) {
      if (ns !== 'meta') throw new Error(`unexpected ns: ${ns}`);
      if (key !== 'asset1') return null;
      return { systemUserToken: 'tok', igUserId: 'ig_asset1', pageId: null };
    },
  };
  return createMetaClient({ store });
}

// Fake client whose demographics fixture is configurable. Mapping helpers are
// delegated to the real client so the breakdown→envelope logic is real.
function makeFakeClient({ demographicsFixture = F_DEMOGRAPHICS } = {}) {
  const mapper = makeRealMappingClient();
  return {
    isConfigured() { return true; },
    invalidate() {},
    async getIgUser() { return F_USER; },
    async getIgMedia() { return F_MEDIA; },
    async getIgMediaInsights() { return F_INSIGHTS_VIEWS; },
    async getIgComments() { return F_COMMENTS; },
    async getIgDemographics() { return demographicsFixture; },
    mapIgMedia: (n) => mapper.mapIgMedia(n),
    extractIgViews: (b) => mapper.extractIgViews(b),
    mapComment: (n, p) => mapper.mapComment(n, p),
    mapIgDemographics: (b) => mapper.mapIgDemographics(b),
    mean: (a) => mapper.mean(a),
  };
}

function makeConfig(overrides = {}) {
  return {
    platform: { assetId: 'asset1', igUserId: 'ig_17841400000001234', username: 'testartist' },
    maxPosts: 25,
    metaClient: overrides.metaClient || makeFakeClient(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// mapIgDemographics unit coverage (pure mapper)
// ─────────────────────────────────────────────────────────────────────────────
test('mapIgDemographics: breakdowns → canonical demographics/geo shape', () => {
  const c = makeRealMappingClient();
  const mapped = c.mapIgDemographics(F_DEMOGRAPHICS);

  assert.equal(mapped.suppressed, false, 'populated response is not suppressed');

  // age + gender become percentage maps (value ÷ total × 100, 1-decimal).
  // age total = 240+410+180+90+60+20 = 1000 → 18-24 = 24.0
  assert.ok(mapped.demographics.age, 'age dimension present');
  assert.equal(mapped.demographics.age['18-24'], 24, 'age pct derived from counts');
  assert.equal(mapped.demographics.age['25-34'], 41);
  // gender total = 520+460+20 = 1000 → F = 52.0
  assert.ok(mapped.demographics.gender, 'gender dimension present');
  assert.equal(mapped.demographics.gender['F'], 52);

  // country + city become geo entries with raw listener counts preserved.
  assert.ok(Array.isArray(mapped.geo.countries) && mapped.geo.countries.length === 4);
  const us = mapped.geo.countries.find((g) => g.code === 'US');
  assert.ok(us, 'US country present');
  assert.equal(us.listeners, 410, 'raw follower count preserved on geo');

  assert.ok(Array.isArray(mapped.geo.cities) && mapped.geo.cities.length === 3);
  const london = mapped.geo.cities.find((g) => g.name === 'London, England');
  assert.ok(london, 'city present');
  assert.equal(london.listeners, 95);
});

test('mapIgDemographics: Graph error (suppressed <100 followers) → suppressed empty shape', () => {
  const c = makeRealMappingClient();
  const mapped = c.mapIgDemographics(F_DEMOGRAPHICS_SUPPRESSED);
  assert.equal(mapped.suppressed, true);
  assert.deepEqual(mapped.demographics, {});
  assert.deepEqual(mapped.geo, { countries: [], cities: [] });
});

test('mapIgDemographics: empty total_value (200 OK, no breakdowns) → suppressed empty shape', () => {
  const c = makeRealMappingClient();
  const mapped = c.mapIgDemographics(F_DEMOGRAPHICS_EMPTY);
  assert.equal(mapped.suppressed, true);
  assert.deepEqual(mapped.geo, { countries: [], cities: [] });
});

test('mapIgDemographics: null/garbage body never throws', () => {
  const c = makeRealMappingClient();
  assert.equal(c.mapIgDemographics(null).suppressed, true);
  assert.equal(c.mapIgDemographics(undefined).suppressed, true);
  assert.equal(c.mapIgDemographics({}).suppressed, true);
  assert.equal(c.mapIgDemographics({ data: 'nope' }).suppressed, true);
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-PROV-1 (demographics half): envelope carries demographics/geo + source:'api'
// ─────────────────────────────────────────────────────────────────────────────
test('IG-PROV-1: envelope emits demographics/geo with demographics_source="api"', async () => {
  const result = await scrape(makeConfig());

  assert.equal(result.demographics_source, 'api',
    'demographics provenance MUST be "api" (IG-PROV-1)');
  assert.ok(result.demographics && result.demographics.age, 'age demographics present on envelope');
  assert.ok(result.demographics.gender, 'gender demographics present on envelope');
  assert.ok(result.geo && Array.isArray(result.geo.countries) && result.geo.countries.length > 0,
    'geo countries present on envelope');
  assert.ok(Array.isArray(result.geo.cities) && result.geo.cities.length > 0,
    'geo cities present on envelope');

  // The snapshot half of IG-PROV-1 is unchanged: followers_source stays 'graph'.
  assert.equal(result.followers_source, 'graph');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-EMPTY-2 (connector half): <100-follower suppression → NO demographics keys
// (the read-model then reports "demographics unavailable", not 0)
// ─────────────────────────────────────────────────────────────────────────────
test('IG-EMPTY-2: suppressed demographics → no demographics/geo/source keys on envelope', async () => {
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ demographicsFixture: F_DEMOGRAPHICS_SUPPRESSED }),
  }));

  assert.ok(!('demographics' in result), 'no demographics key when suppressed');
  assert.ok(!('geo' in result), 'no geo key when suppressed');
  assert.ok(!('demographics_source' in result), 'no demographics_source key when suppressed');

  // Follower count and snapshot provenance are still present (suppression is
  // demographics-only, not follower-count).
  assert.equal(result.followers, 45230, 'follower count still present under suppression');
  assert.equal(result.followers_source, 'graph');
});

test('IG-EMPTY-2: empty total_value also yields no demographics keys', async () => {
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ demographicsFixture: F_DEMOGRAPHICS_EMPTY }),
  }));
  assert.ok(!('demographics' in result));
  assert.ok(!('geo' in result));
  assert.ok(!('demographics_source' in result));
});

// ─────────────────────────────────────────────────────────────────────────────
// Backward-compat: a client WITHOUT getIgDemographics (legacy fake) must not
// throw and must simply omit demographics — proving the path is additive.
// ─────────────────────────────────────────────────────────────────────────────
test('back-compat: client lacking getIgDemographics → scrape succeeds, no demographics', async () => {
  const mapper = makeRealMappingClient();
  const legacyClient = {
    isConfigured() { return true; },
    invalidate() {},
    async getIgUser() { return F_USER; },
    async getIgMedia() { return F_MEDIA; },
    async getIgMediaInsights() { return F_INSIGHTS_VIEWS; },
    async getIgComments() { return F_COMMENTS; },
    mapIgMedia: (n) => mapper.mapIgMedia(n),
    extractIgViews: (b) => mapper.extractIgViews(b),
    mapComment: (n, p) => mapper.mapComment(n, p),
    mean: (a) => mapper.mean(a),
    // NO getIgDemographics / mapIgDemographics
  };
  const result = await scrape(makeConfig({ metaClient: legacyClient }));
  assert.equal(result.followers, 45230);
  assert.ok(!('demographics' in result), 'no demographics emitted when client lacks the helper');
});
