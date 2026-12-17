'use strict';

// AUD-ZIP3 — loadAudienceGeo must strip Pandora ZIP3-prefixed pseudo-country
// rows on BOTH read paths, mirroring the existing loadReleaseGeoAll guard.
//
// Before this fix, buildGeoScopes() was called without { stripZip3: true } in
// loadAudienceGeo's latest-window path AND its windows/series path — so raw
// "ZIP3-xxxxx" rows (Pandora's ZIP-code-level geo, folded into the `country`
// scope with a ZIP3- prefix) leaked into the renderer's country breakdown.
// loadReleaseGeoAll already applied the strip; this test proves loadAudienceGeo
// now does too, on both paths, while leaving genuine country rows untouched.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'aud-zip3-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceGeo } = require('../electron/v2/write-models/audience');
const { loadAudienceGeo } = require('../electron/v2/read-models/audience-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seedMixedGeo(accountId, capturedAt) {
  upsertAccount({ id: accountId, name: accountId });
  upsertAudienceGeo({
    accountId, platformKey: 'pandora', capturedAt,
    scope: 'country', code: null, name: 'United States', listeners: 500, source: 'passive',
  });
  // Pandora's ZIP3-prefixed pseudo-country row — must be stripped.
  upsertAudienceGeo({
    accountId, platformKey: 'pandora', capturedAt,
    scope: 'country', code: null, name: 'ZIP3-902', listeners: 40, source: 'passive',
  });
  upsertAudienceGeo({
    accountId, platformKey: 'pandora', capturedAt,
    scope: 'country', code: null, name: 'ZIP3-100', listeners: 30, source: 'passive',
  });
}

test('AUD-ZIP3: latest-window path excludes ZIP3-prefixed rows, keeps genuine countries', () => {
  freshDb();
  seedMixedGeo('acc-zip3-latest', '2026-06-01T00:00:00Z');
  const vm = loadAudienceGeo('acc-zip3-latest');
  assert.equal(vm.available, true);
  const scope = vm.platforms[0].scopes.find((s) => s.scope === 'country');
  const names = scope.entries.map((e) => e.name);
  assert.ok(names.includes('United States'), 'genuine country row survives');
  assert.ok(!names.some((n) => /^ZIP3-/.test(n)), 'no ZIP3-prefixed rows leak through');
  assert.equal(scope.entries.length, 1, 'only the genuine country row remains');
});

test('AUD-ZIP3: windows/series path excludes ZIP3-prefixed rows in every window', () => {
  freshDb();
  seedMixedGeo('acc-zip3-windows', '2026-05-01T00:00:00Z');
  seedMixedGeo('acc-zip3-windows', '2026-06-01T00:00:00Z');
  const vm = loadAudienceGeo('acc-zip3-windows', { includeWindows: true });
  assert.equal(vm.available, true);
  const platform = vm.platforms[0];
  assert.ok(Array.isArray(platform.windows) && platform.windows.length === 2);
  for (const w of platform.windows) {
    const scope = w.scopes.find((s) => s.scope === 'country');
    const names = scope.entries.map((e) => e.name);
    assert.ok(!names.some((n) => /^ZIP3-/.test(n)), `window ${w.capturedAt} leaks no ZIP3 rows`);
    assert.ok(names.includes('United States'), `window ${w.capturedAt} keeps the genuine row`);
  }
});

test('AUD-ZIP3: a platform with ONLY ZIP3 rows still reports available (genuine empty, not fabricated)', () => {
  freshDb();
  upsertAccount({ id: 'acc-zip3-only', name: 'zip3 only' });
  upsertAudienceGeo({
    accountId: 'acc-zip3-only', platformKey: 'pandora', capturedAt: '2026-06-01T00:00:00Z',
    scope: 'country', code: null, name: 'ZIP3-902', listeners: 40, source: 'passive',
  });
  const vm = loadAudienceGeo('acc-zip3-only');
  assert.equal(vm.available, true, 'platform row exists, just with an empty scopes array after the strip');
  assert.deepEqual(vm.platforms[0].scopes, [], 'no scopes survive the strip — never fabricated');
});
