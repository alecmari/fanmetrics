'use strict';

// Per-release (per-song) geographic data write-model tests.
// Exercises upsertReleaseGeo from write-models/releases.js with
// idempotency / latest-wins semantics and NULL-code normalization.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-release-geo-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseGeo } = require('../electron/v2/write-models/releases');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

/** Seed an account + a release and return { accountId, releaseId }. */
function seedAccountAndRelease(accountId = 'acc-1', title = 'Test Song') {
  upsertAccount({ id: accountId, name: 'Test Artist' });
  const res = upsertRelease({ accountId, title });
  assert.ok(res && res.ok, 'upsertRelease must succeed');
  return { accountId, releaseId: res.id };
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// 1. Country upsert: one row, correct listeners, correct platform_key
// ---------------------------------------------------------------------------

test('country upsert: stores exactly one row with correct listeners and platform_key', () => {
  freshDb();
  const { accountId, releaseId } = seedAccountAndRelease();

  const result = upsertReleaseGeo({
    accountId,
    releaseId,
    platformKey: 'applemusic',
    capturedAt: '2026-06-01',
    period: 'l28',
    scope: 'country',
    code: 'US',
    name: 'United States',
    listeners: 4200,
  });

  assert.ok(result && result.ok, 'upsertReleaseGeo returns { ok: true }');

  const rows = getDb().prepare('SELECT * FROM release_geo WHERE release_id=?').all(releaseId);
  assert.equal(rows.length, 1, 'exactly one release_geo row after insert');
  assert.equal(rows[0].listeners, 4200, 'listeners stored correctly');
  assert.equal(rows[0].platform_key, 'applemusic', 'platform_key is applemusic');
});

// ---------------------------------------------------------------------------
// 2. NULL-code city idempotency (critical)
// ---------------------------------------------------------------------------

test('NULL-code city: two upserts at identical (account,release,captured_at,period,scope,name) → exactly ONE row', () => {
  freshDb();
  const { accountId, releaseId } = seedAccountAndRelease();

  const base = {
    accountId,
    releaseId,
    platformKey: 'applemusic',
    capturedAt: '2026-06-01',
    period: 'l28',
    scope: 'city',
    code: null,       // null code — normalized to '' by write model
    name: 'Los Angeles',
    listeners: 800,
  };

  upsertReleaseGeo(base);
  upsertReleaseGeo({ ...base, listeners: 900 }); // same key, different value

  const { n } = getDb()
    .prepare("SELECT COUNT(*) n FROM release_geo WHERE release_id=? AND name='Los Angeles'")
    .get(releaseId);
  assert.equal(n, 1, 'NULL-code normalization to "" must engage UNIQUE → still ONE row after two upserts');
});

// ---------------------------------------------------------------------------
// 3. Latest-wins: re-upsert same key with new listeners value → one row, updated value
// ---------------------------------------------------------------------------

test('latest-wins: re-upsert same key with new listeners → one row with updated value', () => {
  freshDb();
  const { accountId, releaseId } = seedAccountAndRelease();

  const base = {
    accountId,
    releaseId,
    platformKey: 'applemusic',
    capturedAt: '2026-06-01',
    period: 'l28',
    scope: 'country',
    code: 'GB',
    name: 'United Kingdom',
    listeners: 1000,
  };

  upsertReleaseGeo(base);
  upsertReleaseGeo({ ...base, listeners: 5555 });

  const rows = getDb().prepare('SELECT * FROM release_geo WHERE release_id=? AND code=?').all(releaseId, 'GB');
  assert.equal(rows.length, 1, 'still exactly one row after re-upsert');
  assert.equal(rows[0].listeners, 5555, 'listeners updated to latest value');
});

// ---------------------------------------------------------------------------
// 4. Period distinctness: same place under l28 vs l84 → TWO rows
// ---------------------------------------------------------------------------

test('period distinctness: same place under l28 and l84 → exactly two rows', () => {
  freshDb();
  const { accountId, releaseId } = seedAccountAndRelease();

  const base = {
    accountId,
    releaseId,
    platformKey: 'applemusic',
    capturedAt: '2026-06-01',
    scope: 'country',
    code: 'DE',
    name: 'Germany',
    listeners: 300,
  };

  upsertReleaseGeo({ ...base, period: 'l28' });
  upsertReleaseGeo({ ...base, period: 'l84', listeners: 900 });

  const rows = getDb().prepare('SELECT * FROM release_geo WHERE release_id=? AND code=?').all(releaseId, 'DE');
  assert.equal(rows.length, 2, 'l28 and l84 must be stored as two distinct rows');
  const periods = rows.map(r => r.period).sort();
  assert.deepEqual(periods, ['l28', 'l84'], 'both period values must be present');
});

// ---------------------------------------------------------------------------
// 5. Required-field guards: missing releaseId → null, no row written
// ---------------------------------------------------------------------------

test('required-field guard: missing releaseId → returns null, writes no row', () => {
  freshDb();
  const { accountId } = seedAccountAndRelease();

  const result = upsertReleaseGeo({
    accountId,
    // releaseId intentionally omitted
    platformKey: 'applemusic',
    capturedAt: '2026-06-01',
    period: 'l28',
    scope: 'country',
    code: 'US',
    name: 'United States',
    listeners: 100,
  });

  assert.equal(result, null, 'upsertReleaseGeo must return null when releaseId is missing');
  const { n } = getDb().prepare('SELECT COUNT(*) n FROM release_geo').get();
  assert.equal(n, 0, 'no release_geo row written when releaseId is missing');
});

// ---------------------------------------------------------------------------
// 6. Required-field guards: missing name → null, no row written
// ---------------------------------------------------------------------------

test('required-field guard: missing name → returns null, writes no row', () => {
  freshDb();
  const { accountId, releaseId } = seedAccountAndRelease();

  const result = upsertReleaseGeo({
    accountId,
    releaseId,
    platformKey: 'applemusic',
    capturedAt: '2026-06-01',
    period: 'l28',
    scope: 'country',
    code: 'FR',
    // name intentionally omitted
    listeners: 200,
  });

  assert.equal(result, null, 'upsertReleaseGeo must return null when name is missing');
  const { n } = getDb().prepare('SELECT COUNT(*) n FROM release_geo').get();
  assert.equal(n, 0, 'no release_geo row written when name is missing');
});

// ---------------------------------------------------------------------------
// 7. Required-field guards: missing scope → null, no row written
// ---------------------------------------------------------------------------

test('required-field guard: missing scope → returns null, writes no row', () => {
  freshDb();
  const { accountId, releaseId } = seedAccountAndRelease();

  const result = upsertReleaseGeo({
    accountId,
    releaseId,
    platformKey: 'applemusic',
    capturedAt: '2026-06-01',
    period: 'l28',
    // scope intentionally omitted
    code: 'CA',
    name: 'Canada',
    listeners: 150,
  });

  assert.equal(result, null, 'upsertReleaseGeo must return null when scope is missing');
  const { n } = getDb().prepare('SELECT COUNT(*) n FROM release_geo').get();
  assert.equal(n, 0, 'no release_geo row written when scope is missing');
});
