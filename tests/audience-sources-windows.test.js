'use strict';

// CC-7 — additive over-time `windows[]` accessor for the audience/geo/sources
// read models. See docs/handoffs/CC-7-OVER-TIME-SPEC.md.
//
// Two halves:
//   (A) CHARACTERIZATION — the no-opts default path is byte-identical to the
//       pre-CC-7 shape (latest window only, scalar capturedAt, NO `windows` key).
//       These are the regression lock: they must pass before AND after the change.
//   (B) WINDOWS — with opts.includeWindows, each reader exposes a `windows[]`
//       series per platform: ordered captured_at DESC, each window self-contained
//       (no flattening), null-honest across windows, code '' ↔ null round-trip,
//       bounded by opts.windowLimit.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'cc7-windows-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const {
  upsertAudienceDemographic, upsertAudienceGeo, upsertAudienceSource,
} = require('../electron/v2/write-models/audience');
const { loadAudienceDemographics, loadAudienceGeo } = require('../electron/v2/read-models/audience-read-model');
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

// Three demographics windows, same dimension/bucket, different pct per window.
const WINS = ['2026-04-01T00:00:00Z', '2026-05-01T00:00:00Z', '2026-06-01T00:00:00Z'];
function seedThreeDemoWindows(accountId, platformKey = 'spotify') {
  upsertAccount({ id: accountId, name: accountId });
  WINS.forEach((capturedAt, i) => {
    upsertAudienceDemographic({
      accountId, platformKey, capturedAt, dimension: 'age', bucket: '25-34',
      pct: 10 + i * 10, listeners: 100 + i, source: 'passive',
    });
    // A genuinely suppressed bucket (pct null) in EVERY window.
    upsertAudienceDemographic({
      accountId, platformKey, capturedAt, dimension: 'age', bucket: '<18',
      pct: null, listeners: null, source: 'passive',
    });
  });
}

// ── (A) CHARACTERIZATION — default path unchanged ─────────────────────────────

test('CC-7 char: demographics no-opts returns latest window only, scalar capturedAt, NO windows key', () => {
  freshDb();
  seedThreeDemoWindows('acc-demo-char');
  const vm = loadAudienceDemographics('acc-demo-char');
  assert.equal(vm.available, true);
  assert.equal(vm.platforms.length, 1);
  const p = vm.platforms[0];
  assert.equal(p.capturedAt, '2026-06-01T00:00:00Z', 'scalar capturedAt = latest window');
  assert.equal(typeof p.capturedAt, 'string', 'capturedAt stays a scalar string');
  assert.ok(!('windows' in p), 'no windows key on the default payload');
  const age = p.dimensions.find((d) => d.dimension === 'age');
  assert.equal(age.buckets.find((b) => b.bucket === '25-34').pct, 30, 'latest pct, not stale');
});

test('CC-7 char: geo no-opts returns latest window only, NO windows key', () => {
  freshDb();
  upsertAccount({ id: 'acc-geo-char', name: 'geo char' });
  for (const capturedAt of WINS) {
    upsertAudienceGeo({
      accountId: 'acc-geo-char', platformKey: 'spotify', capturedAt,
      scope: 'country', code: null, name: 'United States', listeners: 1000, source: 'passive',
    });
  }
  const vm = loadAudienceGeo('acc-geo-char');
  assert.equal(vm.available, true);
  assert.equal(vm.platforms.length, 1);
  assert.equal(vm.platforms[0].capturedAt, '2026-06-01T00:00:00Z');
  assert.ok(!('windows' in vm.platforms[0]), 'no windows key by default');
  // code '' ↔ null round-trip preserved on the default path.
  assert.equal(vm.platforms[0].scopes[0].entries[0].code, null);
});

test('CC-7 char: sources no-opts returns latest window only, NO windows key', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-char', name: 'src char' });
  for (let i = 0; i < WINS.length; i++) {
    upsertAudienceSource({
      accountId: 'acc-src-char', platformKey: 'spotify', capturedAt: WINS[i],
      source: 'Library', percentage: 50 + i, sourceOrigin: 'passive',
    });
  }
  const vm = loadSources('acc-src-char');
  assert.equal(vm.platforms.length, 1);
  assert.equal(vm.platforms[0].sourceOrigin, 'passive');
  assert.equal(vm.platforms[0].segments[0].pct, 52, 'latest window percentage');
  assert.ok(!('windows' in vm.platforms[0]), 'no windows key by default');
});

// ── (B) WINDOWS — opt-in over-time series ─────────────────────────────────────

test('CC-7 windows: demographics enumerates all windows DESC, each self-contained (no flattening)', () => {
  freshDb();
  seedThreeDemoWindows('acc-demo-win');
  const vm = loadAudienceDemographics('acc-demo-win', { includeWindows: true });
  const p = vm.platforms[0];
  // Default shape still present + unchanged.
  assert.equal(p.capturedAt, '2026-06-01T00:00:00Z');
  assert.ok(Array.isArray(p.windows), 'windows array present');
  assert.equal(p.windows.length, 3, 'three windows');
  assert.deepEqual(p.windows.map((w) => w.capturedAt), [
    '2026-06-01T00:00:00Z', '2026-05-01T00:00:00Z', '2026-04-01T00:00:00Z',
  ], 'ordered captured_at DESC');
  // Each window holds ONLY its own captured_at rows (proves no flattening): the
  // 25-34 pct differs per window (30 / 20 / 10), not duplicated/merged.
  const pctOf = (w) => w.dimensions.find((d) => d.dimension === 'age')
    .buckets.find((b) => b.bucket === '25-34').pct;
  assert.deepEqual(p.windows.map(pctOf), [30, 20, 10], 'distinct value per window');
  // Newest window equals the default latest-path content.
  assert.deepEqual(p.windows[0].dimensions, p.dimensions, 'newest window == latest path');
});

test('CC-7 windows: null honesty survives every window (<18 stays null, never 0)', () => {
  freshDb();
  seedThreeDemoWindows('acc-demo-null');
  const vm = loadAudienceDemographics('acc-demo-null', { includeWindows: true });
  const p = vm.platforms[0];
  for (const w of p.windows) {
    const sub = w.dimensions.find((d) => d.dimension === 'age').buckets.find((b) => b.bucket === '<18');
    assert.equal(sub.pct, null, 'suppressed <18 pct is null in every window');
  }
});

test('CC-7 windows: genuine 0 stays 0 (not coerced to null) across windows', () => {
  freshDb();
  upsertAccount({ id: 'acc-zero', name: 'zero' });
  for (const capturedAt of WINS) {
    upsertAudienceDemographic({
      accountId: 'acc-zero', platformKey: 'apple', capturedAt,
      dimension: 'gender', bucket: 'male', pct: 0, source: 'passive',
    });
  }
  const vm = loadAudienceDemographics('acc-zero', { includeWindows: true });
  for (const w of vm.platforms[0].windows) {
    const male = w.dimensions.find((d) => d.dimension === 'gender').buckets.find((b) => b.bucket === 'male');
    assert.equal(male.pct, 0, 'genuine 0 stays 0');
  }
});

test('CC-7 windows: geo code "" ↔ null round-trip preserved in every window', () => {
  freshDb();
  upsertAccount({ id: 'acc-geo-win', name: 'geo win' });
  for (const capturedAt of WINS) {
    upsertAudienceGeo({
      accountId: 'acc-geo-win', platformKey: 'spotify', capturedAt,
      scope: 'country', code: null, name: 'United States', listeners: 1000, activePct: null, source: 'passive',
    });
  }
  const vm = loadAudienceGeo('acc-geo-win', { includeWindows: true });
  const p = vm.platforms[0];
  assert.equal(p.windows.length, 3);
  for (const w of p.windows) {
    const entry = w.scopes[0].entries[0];
    assert.equal(entry.code, null, 'null/"" code → null in window entries');
    assert.equal(entry.activePct, null, 'null activePct stays null in windows');
  }
});

test('CC-7 windows: sources exposes a windows series with capturedAt + segments', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-win', name: 'src win' });
  for (let i = 0; i < WINS.length; i++) {
    upsertAudienceSource({
      accountId: 'acc-src-win', platformKey: 'spotify', capturedAt: WINS[i],
      source: 'Library', percentage: 50 + i * 5, sourceOrigin: 'passive',
    });
  }
  const vm = loadSources('acc-src-win', { includeWindows: true });
  const p = vm.platforms[0];
  assert.equal(p.windows.length, 3);
  assert.deepEqual(p.windows.map((w) => w.capturedAt), [
    '2026-06-01T00:00:00Z', '2026-05-01T00:00:00Z', '2026-04-01T00:00:00Z',
  ]);
  assert.deepEqual(p.windows.map((w) => w.segments[0].pct), [60, 55, 50], 'per-window percentage');
});

test('CC-7 windows: windowLimit bounds the series to the newest N', () => {
  freshDb();
  upsertAccount({ id: 'acc-limit', name: 'limit' });
  const five = [
    '2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z', '2026-04-01T00:00:00Z',
    '2026-05-01T00:00:00Z', '2026-06-01T00:00:00Z',
  ];
  five.forEach((capturedAt, i) => {
    upsertAudienceDemographic({
      accountId: 'acc-limit', platformKey: 'spotify', capturedAt,
      dimension: 'age', bucket: '25-34', pct: i, source: 'passive',
    });
  });
  const vm = loadAudienceDemographics('acc-limit', { includeWindows: true, windowLimit: 2 });
  const p = vm.platforms[0];
  assert.equal(p.windows.length, 2, 'exactly 2 windows returned');
  assert.deepEqual(p.windows.map((w) => w.capturedAt), [
    '2026-06-01T00:00:00Z', '2026-05-01T00:00:00Z',
  ], 'the newest 2');
});

test('CC-7 windows: empty account → available:false and no windows fabricated', () => {
  freshDb();
  upsertAccount({ id: 'acc-empty-win', name: 'empty' });
  const demo = loadAudienceDemographics('acc-empty-win', { includeWindows: true });
  assert.equal(demo.available, false);
  assert.equal(demo.platforms.length, 0);
  const geo = loadAudienceGeo('acc-empty-win', { includeWindows: true });
  assert.equal(geo.available, false);
  assert.equal(geo.platforms.length, 0);
  const src = loadSources('acc-empty-win', { includeWindows: true });
  assert.equal(src.platforms.length, 0);
});

test('CC-7 windows: single window → windows.length === 1', () => {
  freshDb();
  upsertAccount({ id: 'acc-single', name: 'single' });
  upsertAudienceDemographic({
    accountId: 'acc-single', platformKey: 'spotify', capturedAt: WINS[2],
    dimension: 'age', bucket: '25-34', pct: 42, source: 'passive',
  });
  const vm = loadAudienceDemographics('acc-single', { includeWindows: true });
  assert.equal(vm.platforms[0].windows.length, 1);
  assert.equal(vm.platforms[0].windows[0].capturedAt, WINS[2]);
});
