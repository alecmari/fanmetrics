'use strict';

// P4-1: renderer/social/adapters/discography-adapter.js — mapRelease shapes
// the read model's new per-release `platformTotals` ([{platformKey,total,
// capturedAt,provenance}]) into `platformShares` (real percentages,
// largest-remainder rounded so segments sum to exactly 100; formatted total;
// name/hue for display). Exercised through loadDiscographyVM (mapRelease
// itself is not exported) against a stubbed window.api.v2.discography.load,
// mirroring tests/discography-adapter-suppressed-pct.test.js's stub pattern.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'discography-adapter.js')
  );
  return mod.loadDiscographyVM;
}

function installApiStub(rawReleases, rawExtra = {}) {
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: async () => ({
            summary: [],
            sourceMix: [],
            releases: rawReleases,
            ...rawExtra,
          }),
        },
      },
    },
  };
}

test('platformShares: real percentages (largest-remainder rounded), sorted by total desc, formatted for display', async () => {
  const loadDiscographyVM = await loadAdapter();
  installApiStub([{
    id: 'r1', title: 'Multi-Platform', releaseType: 'single', releaseDate: '2026-03-01',
    total: 12000, weekDelta: null, weekAbs: null, sources: ['spotify', 'apple', 'amazon'],
    latestSources: {}, spark: [],
    platformTotals: [
      { platformKey: 'spotify', total: 8000, capturedAt: '2026-04-10T00:00:00.000Z', provenance: 'api' },
      { platformKey: 'apple',   total: 3000, capturedAt: '2026-04-09T00:00:00.000Z', provenance: 'imported' },
      { platformKey: 'amazon',  total: 1000, capturedAt: '2026-04-08T00:00:00.000Z', provenance: null },
    ],
  }]);

  const vm = await loadDiscographyVM('acct-1');
  const rel = vm.releases[0];
  assert.ok(Array.isArray(rel.platformShares));
  assert.strictEqual(rel.platformShares.length, 3);
  // Sorted desc by total: spotify(8000) > apple(3000) > amazon(1000).
  assert.deepStrictEqual(rel.platformShares.map((s) => s.platformKey), ['spotify', 'apple', 'amazon']);

  const spotify = rel.platformShares.find((s) => s.platformKey === 'spotify');
  assert.strictEqual(spotify.total, 8000);
  assert.strictEqual(spotify.totalFormatted, '8,000');
  assert.strictEqual(spotify.pct, 67, '8000/12000 = 66.67 -> rounds to 67 with the remainder');
  assert.strictEqual(spotify.capturedAt, '2026-04-10T00:00:00.000Z');
  assert.strictEqual(spotify.provenance, 'api');

  // Percentages sum to EXACTLY 100 (largest-remainder rounding).
  const pctSum = rel.platformShares.reduce((s, p) => s + p.pct, 0);
  assert.strictEqual(pctSum, 100);
  assert.strictEqual(typeof spotify.name, 'string');
  assert.ok(spotify.name.length > 0, 'name is a real display label, not the raw key');
});

test('platformShares is [] when the release carries no platformTotals (honest fallback signal, never fabricated)', async () => {
  const loadDiscographyVM = await loadAdapter();
  installApiStub([{
    id: 'r1', title: 'No Totals', releaseType: 'single', releaseDate: '2026-03-01',
    total: 500, weekDelta: null, weekAbs: null, sources: ['spotify'], latestSources: {}, spark: [],
    // platformTotals absent entirely (older cached VM / read-model gap).
  }]);

  const vm = await loadDiscographyVM('acct-1');
  const rel = vm.releases[0];
  assert.ok(Array.isArray(rel.platformShares));
  assert.strictEqual(rel.platformShares.length, 0, 'empty, not undefined, not a fabricated 100% single segment');
});

test('platformShares is additive: every pre-existing mapRelease field is untouched', async () => {
  const loadDiscographyVM = await loadAdapter();
  installApiStub([{
    id: 'r1', title: 'Additive Check', releaseType: 'single', releaseDate: '2026-03-01',
    total: 1500, weekDelta: 50, weekAbs: 500, weekAnchorDate: '2026-04-02T00:00:00.000Z',
    trackingStarted: [], fastest: true, sources: ['spotify'], latestSources: { spotify: 'imported' },
    spark: [1000, 1500],
    platformTotals: [{ platformKey: 'spotify', total: 1500, capturedAt: '2026-04-10T00:00:00.000Z', provenance: 'imported' }],
  }]);

  const vm = await loadDiscographyVM('acct-1');
  const rel = vm.releases[0];
  // Pre-existing contract, byte-unaffected.
  assert.strictEqual(rel.total, '1,500');
  assert.strictEqual(rel.totalNum, 1500);
  assert.strictEqual(rel.week, '+50.0%');
  assert.strictEqual(rel.weekAbs, 500);
  assert.strictEqual(rel.fastest, true);
  assert.deepStrictEqual(rel.sources, ['spotify']);
  assert.ok(rel.latestSources && rel.latestSources.spotify === 'imported');
  assert.deepStrictEqual(rel.spark, [1000, 1500]);
  // New key present alongside, not replacing anything.
  assert.ok(Array.isArray(rel.platformShares));
  assert.strictEqual(rel.platformShares.length, 1);
});

test('platformShares on a group rollup release: the group parent\'s own member-summed platformTotals are shaped the same way', async () => {
  const loadDiscographyVM = await loadAdapter();
  installApiStub([{
    id: 'g1', title: 'Album X', releaseType: 'album', releaseDate: '2026-01-01',
    total: 2500, weekDelta: 50, weekAbs: 500, sources: ['spotify', 'apple'],
    latestSources: { spotify: 'imported', apple: 'imported' }, spark: [1000, 2500],
    isGroup: true, memberCount: 2, members: [],
    platformTotals: [
      { platformKey: 'spotify', total: 2200, capturedAt: '2026-01-10T00:00:00.000Z', provenance: 'imported' },
      { platformKey: 'apple',   total: 300,  capturedAt: '2026-01-10T00:00:00.000Z', provenance: 'imported' },
    ],
  }]);

  const vm = await loadDiscographyVM('acct-1');
  const rel = vm.releases[0];
  assert.strictEqual(rel.isGroup, true);
  assert.ok(Array.isArray(rel.platformShares));
  assert.strictEqual(rel.platformShares.length, 2);
  const spotify = rel.platformShares.find((s) => s.platformKey === 'spotify');
  assert.strictEqual(spotify.total, 2200);
  assert.strictEqual(spotify.pct, 88, '2200/2500 = 88%');
});

test('platformShares handles a genuine 0 total honestly (pct:0, never NaN/crash)', async () => {
  const loadDiscographyVM = await loadAdapter();
  installApiStub([{
    id: 'r1', title: 'Zero', releaseType: 'single', releaseDate: '2026-01-01',
    total: 0, weekDelta: null, weekAbs: null, sources: ['spotify'], latestSources: {}, spark: [],
    platformTotals: [{ platformKey: 'spotify', total: 0, capturedAt: '2026-01-01T00:00:00.000Z', provenance: 'imported' }],
  }]);

  const vm = await loadDiscographyVM('acct-1');
  const rel = vm.releases[0];
  assert.strictEqual(rel.platformShares.length, 1);
  assert.strictEqual(rel.platformShares[0].total, 0);
  assert.strictEqual(rel.platformShares[0].pct, 0);
  assert.ok(Number.isFinite(rel.platformShares[0].pct), 'never NaN, even with a 0/0 grand total');
});
