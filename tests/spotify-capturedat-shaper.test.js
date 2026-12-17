'use strict';

// S4A-VAL-5 — capturedAt = meta/latest-date (NOT new Date())
//
// Parity criterion (docs/oauth-migration/design/PARITY-CRITERIA.md):
//   S4A-VAL-5 | capturedAt not today | capturedAt = meta/latest-date (NOT new Date())
//             | meta fixture | originally spec'd for tests/internal-tier/shaper-spotify.test.js
//
// Because the test glob is tests/*.test.js (no subdirectories) that path is never
// run.  This file closes the gap at the ingest boundary — the same assertion the
// passive shaper must satisfy is exercised here against the extension-path ingest:
//
//   1. A Spotify streaming payload carries capturedAt = '2026-06-07' (a past
//      fixture date that could only have come from the meta/latest-date endpoint,
//      not from new Date()).
//   2. After buildSyncPreview → commitSyncImport, release_metric_points.captured_at
//      stores exactly '2026-06-07', not today's date.
//   3. DB-level idempotency: a second commit with the same capturedAt for the same
//      release (different payload hash so the ledger guard does not fire) results
//      in exactly 1 release_metric_points row — ON CONFLICT(release_id, platform_key,
//      captured_at) DO UPDATE fires instead of inserting a duplicate.
//
// ALL tests are OFFLINE — synthetic fixture data only.  No live network calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB before any v2 module is loaded.
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-capturedat-'));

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

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `sp-capturedat-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Fixture: a Spotify streaming payload whose capturedAt is a known past date
// ('2026-06-07') — the value that would come from the meta/latest-date endpoint.
// Using a past date makes it structurally impossible for the assertion to pass
// accidentally via new Date() (which would produce the wall-clock date instead).
// ─────────────────────────────────────────────────────────────────────────────
const META_LATEST_DATE = '2026-06-07'; // fixture: the date the meta endpoint returned

function buildMetaFixturePayload(overrides) {
  return Object.assign({
    kind: 'streaming',
    platform: 'spotify',
    artistRef: { id: 'fixture-artist-id', name: 'Fixture Artist' },
    capturedAt: META_LATEST_DATE,
    period: { label: 'last_28_days' },
    account: { followers: 1000, monthlyListeners: 2000, saves: 50, playlistAdds: 80 },
    demographics: {},
    geo: {},
    releases: [
      {
        title: 'Fixture Track',
        isrc: null,
        releaseType: 'single',
        releaseDate: '2026-04-01',
        allTimeStreams: 12345,
        last7dStreams: null,
        signals: { listeners28d: 500, saves28d: 30 },
      },
    ],
    sources: { playlists: [], streamSources: [] },
  }, overrides || {});
}

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-5 (1): capturedAt from the meta endpoint is stored verbatim in
// release_metric_points.captured_at — not replaced by today's date.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-VAL-5: release_metric_points.captured_at stores the meta/latest-date value, not new Date()', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-val5-1', name: 'Fixture Artist' }); // must match payload artistRef (attribution guard)

  const payload = buildMetaFixturePayload();
  const prev = buildSyncPreview('acc-sp-val5-1', payload);
  assert.ok(prev.ok && prev.token,
    `buildSyncPreview should succeed; got: ${JSON.stringify(prev)}`);

  const res = commitSyncImport('acc-sp-val5-1', prev.token);
  assert.ok(res.ok, `commitSyncImport should succeed; got: ${JSON.stringify(res)}`);

  const row = getDb()
    .prepare(`SELECT captured_at FROM release_metric_points
              JOIN releases ON releases.id = release_metric_points.release_id
              WHERE releases.account_id = ? AND release_metric_points.platform_key = 'spotify'`)
    .get('acc-sp-val5-1');

  assert.ok(row, 'release_metric_points row must exist after commit');
  assert.equal(
    row.captured_at,
    META_LATEST_DATE,
    `release_metric_points.captured_at must equal the meta fixture date '${META_LATEST_DATE}', ` +
    `not today's date (got: '${row.captured_at}'). ` +
    `capturedAt must come from meta/latest-date, not new Date().`
  );

  // Sanity: the stored date must NOT be today's date (which new Date() would produce).
  const today = new Date().toISOString().slice(0, 10);
  assert.notEqual(
    row.captured_at,
    today,
    `captured_at must not be today's date '${today}' — that would indicate new Date() was used.`
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-5 (2): DB-level idempotency — a second commit with the same
// capturedAt for the same release (different payload hash so the ledger guard
// does not short-circuit) produces exactly 1 release_metric_points row.
// ON CONFLICT(release_id, platform_key, captured_at) DO UPDATE must fire.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-VAL-5 (DB-IDEM): two commits with same capturedAt → exactly 1 release_metric_points row (DO UPDATE)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-val5-2', name: 'Fixture Artist' }); // attribution guard

  // First commit: 12345 streams.
  const payload1 = buildMetaFixturePayload();
  const prev1 = buildSyncPreview('acc-sp-val5-2', payload1);
  assert.ok(prev1.ok && prev1.token, 'first preview should succeed');
  const res1 = commitSyncImport('acc-sp-val5-2', prev1.token);
  assert.ok(res1.ok, 'first commit should succeed');

  // Second commit: different streams value (different payload hash → different
  // file_hash → the ledger guard does NOT fire; only the DB constraint does).
  const payload2 = buildMetaFixturePayload({
    releases: [
      {
        title: 'Fixture Track',        // same canonical key
        isrc: null,
        releaseType: 'single',
        releaseDate: '2026-04-01',
        allTimeStreams: 12400,          // updated value
        last7dStreams: null,
        signals: { listeners28d: 510, saves28d: 35 },
      },
    ],
  });
  // capturedAt stays identical — same META_LATEST_DATE.
  const prev2 = buildSyncPreview('acc-sp-val5-2', payload2);
  assert.ok(prev2.ok && prev2.token,
    'second preview (different hash, same capturedAt) should produce a token');
  const res2 = commitSyncImport('acc-sp-val5-2', prev2.token);
  assert.ok(res2.ok, 'second commit should succeed');

  // Despite two commits, there must be exactly 1 row: DO UPDATE fired.
  const count = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM release_metric_points
              JOIN releases ON releases.id = release_metric_points.release_id
              WHERE releases.account_id = ? AND release_metric_points.platform_key = 'spotify'
              AND release_metric_points.captured_at = ?`)
    .get('acc-sp-val5-2', META_LATEST_DATE);

  assert.equal(
    count.n,
    1,
    `expected exactly 1 release_metric_points row for captured_at='${META_LATEST_DATE}'; ` +
    `got ${count.n}. ON CONFLICT(release_id, platform_key, captured_at) DO UPDATE must fire.`
  );

  // The DO UPDATE must have applied the latest streams value (12400).
  const row = getDb()
    .prepare(`SELECT rmp.streams, rmp.captured_at FROM release_metric_points rmp
              JOIN releases r ON r.id = rmp.release_id
              WHERE r.account_id = ? AND rmp.platform_key = 'spotify'
              AND rmp.captured_at = ?`)
    .get('acc-sp-val5-2', META_LATEST_DATE);

  assert.equal(
    row.streams,
    12400,
    `DO UPDATE must overwrite streams with the latest value (12400); got ${row.streams}`
  );
  assert.equal(
    row.captured_at,
    META_LATEST_DATE,
    `captured_at must remain the meta fixture date after DO UPDATE; got '${row.captured_at}'`
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-5 (3): capturedAt from the fallback path (new Date()) is distinguishable
// — when the collector cannot reach meta/latest-date, it sets _capturedAtSource='fallback'
// and uses new Date(). This test confirms the ingest layer preserves the
// capturedAtSource marker so callers can detect the fallback case.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-VAL-5 (FALLBACK-MARKER): capturedAtSource=fallback stored in stream_imports payload_json', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-val5-3', name: 'Fixture Artist' }); // attribution guard

  // Simulate a payload where the collector fell back to new Date():
  const today = new Date().toISOString().slice(0, 10);
  const fallbackPayload = buildMetaFixturePayload({
    capturedAt: today,
    capturedAtSource: 'fallback',   // the marker the collector emits on the fallback path
  });

  const prev = buildSyncPreview('acc-sp-val5-3', fallbackPayload);
  assert.ok(prev.ok && prev.token, 'preview should succeed');
  const res = commitSyncImport('acc-sp-val5-3', prev.token);
  assert.ok(res.ok, 'commit should succeed');

  const row = getDb()
    .prepare('SELECT payload_json FROM stream_imports WHERE account_id = ? ORDER BY id DESC LIMIT 1')
    .get('acc-sp-val5-3');
  assert.ok(row, 'stream_imports row must exist');

  const stored = JSON.parse(row.payload_json);
  assert.equal(
    stored.capturedAtSource,
    'fallback',
    'capturedAtSource=fallback must be persisted in stream_imports.payload_json so ' +
    'readers can distinguish meta-sourced dates from fallback today-dates'
  );
});
