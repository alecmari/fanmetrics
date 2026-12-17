'use strict';

// S4A-VAL-1 / S4A-IDEM-2 — Spotify locations: no ISO code on country rows
//
// The real Spotify audience-engagement-view /locations endpoint returns:
//   { geography: [{ name: "United States", num: 97, activeListeners: 53, ... }] }
// There is NO `code` or `countryCode` field on country objects.
//
// The extension collector (_parseLocationJson) maps: code = c.code || c.countryCode || null
// So country rows arrive at the collector output with code: null.
//
// The sync-import geoRows() function maps: code: c.code || null → null for these entries.
//
// The write model (upsertAudienceGeo) normalizes null → '' for the DB uniqueness key
// to prevent the ON CONFLICT guard from silently treating each NULL-code row as
// distinct and inserting duplicates on re-import.
//
// The read model (loadAudienceGeo) maps '' → null so the view model returns code: null.
//
// This test file covers the full collector path:
//   geoRows → upsertAudienceGeo → raw DB code='' → loadAudienceGeo.code===null
// and the DB-level idempotency for null-code rows (write twice → exactly 1 row).
//
// Tests are OFFLINE — no live platform/network calls. Isolated SQLite DB only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB before any v2 module is loaded.
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-geo-null-code-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const { loadAudienceGeo } = require('../electron/v2/read-models/audience-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `sp-geo-null-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Fixture: Spotify locations payload with NO code field on country objects.
//
// This mirrors the actual audience-engagement-view/v1/artist/<id>/locations API
// response as parsed by _parseLocationJson (extension/collectors/spotify.js:821):
//   countries.push({ code: c.code || c.countryCode || null, name: c.name, ... })
// When neither c.code nor c.countryCode is present, code lands as null.
// ─────────────────────────────────────────────────────────────────────────────
function makeLocationsPayload(capturedAt) {
  return {
    kind: 'streaming',
    platform: 'spotify',
    capturedAt,
    period: { label: 'last_28_days' },
    // Minimal required fields to pass the empty-harvest guard:
    releases: [
      { title: 'Shimmer', isrc: 'USZZ91089365', allTimeStreams: 3200, last7dStreams: 420, signals: {} },
    ],
    demographics: {
      gender: { male: 60, female: 35, nonBinary: 2, unspecified: 3 },
      age: { '<18': 3, '18-24': 20, '25-34': 40, '35-44': 18, '45-54': 11, '55-64': 5, '65+': 3 },
    },
    geo: {
      // Real API shape: NO code field on country objects.
      // _parseLocationJson emits code: null for these.
      // geoRows maps c.code || null → null.
      // upsertAudienceGeo normalizes null → '' for the uniqueness key.
      countries: [
        { name: 'United States', listeners: 820, activeListeners: 510, activePct: 62.2 },
        { name: 'United Kingdom', listeners: 190, activeListeners: 130, activePct: 68.4 },
      ],
      cities: [
        { name: 'London', region: 'ENG', country: 'GB', listeners: 65 },
      ],
    },
    sources: { playlists: [], streamSources: [] },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-1: country rows with no code field → code='' in raw DB, code===null in VM
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-VAL-1: Spotify locations with no code field → raw DB code="" → read-model code===null', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-nullcode-1', name: 'Null Code Artist' });

  const payload = makeLocationsPayload('2026-06-11T12:00:00Z');

  const prev = buildSyncPreview('acc-sp-nullcode-1', payload);
  assert.ok(prev.ok, `preview must succeed: ${prev.error}`);
  assert.ok(prev.token, 'token issued — payload is not empty');

  const res = commitSyncImport('acc-sp-nullcode-1', prev.token);
  assert.ok(res.ok, `commit must succeed: ${res.error}`);

  // ── Raw DB check: upsertAudienceGeo stores null → '' for the uniqueness key ──
  const db = getDb();
  const countryRows = db.prepare(`
    SELECT code, name, listeners
    FROM audience_geo
    WHERE account_id = ? AND platform_key = ? AND scope = 'country'
    ORDER BY listeners DESC
  `).all('acc-sp-nullcode-1', 'spotify');

  assert.equal(countryRows.length, 2,
    `expected 2 country rows in audience_geo; got ${countryRows.length}`);

  // The write model normalizes null → '' so the uniqueness constraint engages.
  for (const row of countryRows) {
    assert.strictEqual(row.code, '',
      `raw DB code must be '' (not null) for null-code country "${row.name}"; ` +
      `got ${JSON.stringify(row.code)} — null-code dup guard requires empty-string normalization`);
  }

  // Verify listener counts survived intact.
  const us = countryRows.find((r) => r.name === 'United States');
  assert.ok(us, '"United States" row must be present');
  assert.strictEqual(us.listeners, 820, 'United States listeners preserved');

  // ── Read-model check: loadAudienceGeo must return code===null (not '') ────
  const vm = loadAudienceGeo('acc-sp-nullcode-1');
  assert.strictEqual(vm.available, true, 'geo VM must be available after commit');

  const spotifyPlatform = vm.platforms.find((p) => p.platformKey === 'spotify');
  assert.ok(spotifyPlatform, 'spotify platform must appear in geo VM');

  const countryScope = spotifyPlatform.scopes.find((s) => s.scope === 'country');
  assert.ok(countryScope, 'country scope must be present in geo VM');
  assert.equal(countryScope.entries.length, 2, 'two country entries in VM');

  for (const entry of countryScope.entries) {
    assert.strictEqual(entry.code, null,
      `S4A-VAL-1: geo.countries[].code must be null (not '') in read-model VM ` +
      `for Spotify locations rows that have no ISO code; ` +
      `entry "${entry.name}" has code=${JSON.stringify(entry.code)}`);
  }

  // Verify listener count round-trips cleanly.
  const vmUs = countryScope.entries.find((e) => e.name === 'United States');
  assert.ok(vmUs, '"United States" must appear in VM');
  assert.strictEqual(vmUs.listeners, 820, 'listener count must survive DB → VM round-trip');
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-IDEM-2: null-code geo dup guard — re-import same locations → exactly 1 row
//
// Writing the same Spotify locations payload (code=null) twice must produce
// exactly 1 audience_geo row per (account_id, platform_key, captured_at, scope,
// code='', name) tuple. If the write model did NOT normalize null → '', the
// ON CONFLICT clause would not fire and each import would INSERT a new row.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-IDEM-2: null-code country re-import → ON CONFLICT fires → exactly 1 audience_geo row (no duplicate)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-nullcode-2', name: 'Dup Guard Artist' });

  const CAPTURED_AT = '2026-06-11T14:00:00Z';

  // First import.
  const prev1 = buildSyncPreview('acc-sp-nullcode-2', makeLocationsPayload(CAPTURED_AT));
  assert.ok(prev1.ok && prev1.token,
    `first preview must succeed with token: ${prev1.error}`);
  const res1 = commitSyncImport('acc-sp-nullcode-2', prev1.token);
  assert.ok(res1.ok, `first commit must succeed: ${res1.error}`);

  const db = getDb();
  const afterFirst = db.prepare(`
    SELECT COUNT(*) AS n
    FROM audience_geo
    WHERE account_id = ? AND platform_key = ? AND scope = 'country'
  `).get('acc-sp-nullcode-2', 'spotify');
  assert.strictEqual(afterFirst.n, 2,
    `after first import: expected 2 country rows; got ${afterFirst.n}`);

  // Second import: SAME capturedAt → the ledger hash will match → buildSyncPreview
  // returns alreadyImported:true / token:null. commitSyncImport(null) is a no-op.
  // We must confirm no additional rows were written.
  const prev2 = buildSyncPreview('acc-sp-nullcode-2', makeLocationsPayload(CAPTURED_AT));
  // Either path is acceptable:
  //   (a) hash hit → token null (file-level idempotency) → no DB writes
  //   (b) token issued → upsertAudienceGeo fires ON CONFLICT → still 1 row per entry
  // Both are correct; we verify the row count in either case.
  if (prev2.token) {
    // path (b): commit and confirm no duplicate rows added.
    const res2 = commitSyncImport('acc-sp-nullcode-2', prev2.token);
    assert.ok(res2.ok, `second commit must succeed: ${res2.error}`);
  }
  // else path (a): no commit needed.

  const afterSecond = db.prepare(`
    SELECT COUNT(*) AS n
    FROM audience_geo
    WHERE account_id = ? AND platform_key = ? AND scope = 'country'
  `).get('acc-sp-nullcode-2', 'spotify');
  assert.strictEqual(afterSecond.n, 2,
    `S4A-IDEM-2: after re-import, null-code country rows must still be exactly 2 ` +
    `(ON CONFLICT DO UPDATE must fire, not INSERT duplicates); got ${afterSecond.n}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// Direct write-model layer: upsertAudienceGeo called twice with code:null
// → exactly 1 row (regression guard for the underlying write-model alone)
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-IDEM-2 (write-model layer): upsertAudienceGeo twice with code:null → 1 row (ON CONFLICT DO UPDATE)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-nullcode-3', name: 'Write Model Dup Guard' });

  const { upsertAudienceGeo } = require('../electron/v2/write-models/audience');

  const baseArgs = {
    accountId: 'acc-sp-nullcode-3',
    platformKey: 'spotify',
    capturedAt: '2026-06-11T16:00:00Z',
    scope: 'country',
    code: null,         // Spotify locations: no ISO code
    name: 'United States',
    listeners: 820,
    source: 'passive',
  };

  upsertAudienceGeo(baseArgs);

  const db = getDb();
  const after1 = db.prepare(`
    SELECT COUNT(*) AS n FROM audience_geo
    WHERE account_id = ? AND platform_key = ? AND scope = 'country' AND name = ?
  `).get('acc-sp-nullcode-3', 'spotify', 'United States');
  assert.strictEqual(after1.n, 1,
    `after first upsert: expected 1 row; got ${after1.n}`);

  // Second upsert: identical (accountId, platformKey, capturedAt, scope, code:null, name)
  // → ON CONFLICT(account_id, platform_key, captured_at, scope, code, name) DO UPDATE
  // The code column stores '' (normalized from null) so the conflict key is:
  //   ('acc-sp-nullcode-3', 'spotify', '2026-06-11T16:00:00Z', 'country', '', 'United States')
  upsertAudienceGeo({ ...baseArgs, listeners: 830 });  // slightly different value

  const after2 = db.prepare(`
    SELECT COUNT(*) AS n, listeners FROM audience_geo
    WHERE account_id = ? AND platform_key = ? AND scope = 'country' AND name = ?
  `).get('acc-sp-nullcode-3', 'spotify', 'United States');
  assert.strictEqual(after2.n, 1,
    `S4A-IDEM-2: after second upsert with code:null, must still be exactly 1 row; ` +
    `got ${after2.n} — null-code dup guard (null→'' normalization) must prevent duplicate INSERTs`);
  assert.strictEqual(after2.listeners, 830,
    `DO UPDATE must overwrite listeners with the latest value; expected 830, got ${after2.listeners}`);
});
