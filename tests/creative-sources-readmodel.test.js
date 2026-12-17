'use strict';

// CREATIVE EDGE-CASE — category 6: sources read-model + discovery-adapter edges.
//
// loadSources(accountId) must return the LATEST captured_at mix per platform, keep
// honest 0% segments, hold idempotent under duplicate writes, and degrade to
// { platforms: [] } on a null/unbootstrapped DB. shapeDiscovery(sourcesVM) must
// translate that into the discovery VM with the honest empty notes (Pandora
// "per-track only", no-rows "needs a few more days") and tolerate null input.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-sources-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceSource } = require('../electron/v2/write-models/audience');
const { loadSources } = require('../electron/v2/read-models/sources-read-model');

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

async function loadShapeDiscovery() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'discography-adapter.js')
  );
  return mod.shapeDiscovery;
}

test('sources: latest captured_at wins per platform', () => {
  freshDb();
  upsertAccount({ id: 'acc-s1', name: 'Artist' });
  // Two captures for the same platform; only the LATEST should surface.
  upsertAudienceSource({ accountId: 'acc-s1', platformKey: 'amazon', capturedAt: '2026-06-01', source: 'Library', percentage: 30 });
  upsertAudienceSource({ accountId: 'acc-s1', platformKey: 'amazon', capturedAt: '2026-06-08', source: 'Library', percentage: 44 });
  upsertAudienceSource({ accountId: 'acc-s1', platformKey: 'amazon', capturedAt: '2026-06-08', source: 'Browse', percentage: 56 });

  const vm = loadSources('acc-s1');
  assert.equal(vm.platforms.length, 1, 'one platform');
  const seg = vm.platforms[0].segments;
  assert.equal(seg.length, 2, 'only the latest capture\'s 2 segments are returned (not the stale single one)');
  assert.equal(seg[0].source, 'Browse', 'ordered by pct desc → Browse(56) first');
  assert.equal(seg[0].pct, 56, 'latest Browse pct');
  assert.equal(seg[1].pct, 44, 'latest Library pct (44, not the stale 30)');
});

test('sources: a 0% segment is preserved (honest, not dropped)', () => {
  freshDb();
  upsertAccount({ id: 'acc-s2', name: 'Artist' });
  upsertAudienceSource({ accountId: 'acc-s2', platformKey: 'amazon', capturedAt: '2026-06-08', source: 'Library', percentage: 100 });
  upsertAudienceSource({ accountId: 'acc-s2', platformKey: 'amazon', capturedAt: '2026-06-08', source: 'Station', percentage: 0 });

  const vm = loadSources('acc-s2');
  const station = vm.platforms[0].segments.find((s) => s.source === 'Station');
  assert.ok(station, 'the 0% Station segment is still present');
  assert.equal(station.pct, 0, 'a genuine 0% is kept, not treated as "no data"');
});

test('sources: duplicate write of the same key is idempotent (latest-wins, no dup)', () => {
  freshDb();
  upsertAccount({ id: 'acc-s3', name: 'Artist' });
  upsertAudienceSource({ accountId: 'acc-s3', platformKey: 'amazon', capturedAt: '2026-06-08', source: 'Library', percentage: 44 });
  upsertAudienceSource({ accountId: 'acc-s3', platformKey: 'amazon', capturedAt: '2026-06-08', source: 'Library', percentage: 48 });

  const vm = loadSources('acc-s3');
  assert.equal(vm.platforms[0].segments.length, 1, 'one row, not two');
  assert.equal(vm.platforms[0].segments[0].pct, 48, 'latest percentage won');
});

test('sources: multiple platforms each return their own latest mix', () => {
  freshDb();
  upsertAccount({ id: 'acc-s4', name: 'Artist' });
  upsertAudienceSource({ accountId: 'acc-s4', platformKey: 'amazon', capturedAt: '2026-06-08', source: 'Library', percentage: 44 });
  upsertAudienceSource({ accountId: 'acc-s4', platformKey: 'spotify', capturedAt: '2026-06-08', source: 'Editorial', percentage: 60 });

  const vm = loadSources('acc-s4');
  const keys = vm.platforms.map((p) => p.platformKey).sort();
  assert.deepEqual(keys, ['amazon', 'spotify'], 'both platforms surfaced');
});

test('sources: no accountId / no rows → { platforms: [] }', () => {
  freshDb();
  upsertAccount({ id: 'acc-s5', name: 'Artist' });
  assert.deepEqual(loadSources('acc-s5').platforms, [], 'account with no source rows → empty');
  assert.deepEqual(loadSources('').platforms, [], 'missing accountId → empty');
  assert.deepEqual(loadSources(null).platforms, [], 'null accountId → empty');
});

test('sources: an unbootstrapped / closed DB degrades to { platforms: [] } (never throws)', () => {
  freshDb();
  upsertAccount({ id: 'acc-s6', name: 'Artist' });
  closeDatabase(); // getDb() now throws → read model swallows it
  let vm;
  assert.doesNotThrow(() => { vm = loadSources('acc-s6'); }, 'null DB never throws out of loadSources');
  assert.deepEqual(vm, { platforms: [] }, 'null DB → honest empty VM');
});

test('discovery adapter: shapeDiscovery maps available platforms + honest empty notes', async () => {
  const shapeDiscovery = await loadShapeDiscovery();

  const vm = shapeDiscovery({
    platforms: [
      { platformKey: 'amazon', segments: [{ source: 'Library', pct: 44 }, { source: 'Browse', pct: 56 }] },
      { platformKey: 'pandora', segments: [{ source: 'Station', pct: 100 }] },
      { platformKey: 'spotify', segments: [] },
    ],
  });

  const byKey = Object.fromEntries(vm.platforms.map((p) => [p.platformKey, p]));
  assert.equal(byKey.amazon.available, true, 'amazon with segments is available');
  assert.equal(byKey.amazon.label, 'Amazon Music', 'amazon labelled');
  assert.equal(byKey.amazon.segments.length, 2, 'amazon segments carried through');

  assert.equal(byKey.pandora.available, false, 'pandora is never an available discovery source');
  assert.match(byKey.pandora.note, /per-track only/, 'pandora carries the honest per-track note');
  assert.equal(byKey.pandora.segments.length, 0, 'pandora segments dropped (honest empty)');

  assert.equal(byKey.spotify.available, false, 'a platform with no segments is not available');
  assert.match(byKey.spotify.note, /needs a few more days/, 'no-rows platform → "needs a few more days"');
});

test('discovery adapter: shapeDiscovery tolerates null / malformed input', async () => {
  const shapeDiscovery = await loadShapeDiscovery();
  assert.deepEqual(shapeDiscovery(null), { platforms: [] }, 'null → empty');
  assert.deepEqual(shapeDiscovery({}), { platforms: [] }, 'no platforms key → empty');
  assert.deepEqual(shapeDiscovery({ platforms: 'nope' }), { platforms: [] }, 'non-array platforms → empty');
});
