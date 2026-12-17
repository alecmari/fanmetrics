'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// HARD-011 (CRITICAL, confirmed) — DB half of the fix.
//
// tests/capture-shaper-amazon-hard011.test.js pins the shaper's half (every
// emitted geo bucket carries the window of the bag it came from). This file
// pins the other half: electron/sync-import/index.js must write each Amazon
// per-window geo bucket into audience_geo stamped with ITS OWN window
// (period), not the account scalar's window — the exact defect the DB
// evidence caught (a last_7_days-labelled audience_geo row summing 534
// listeners while the true last_7_days daily_snapshots.monthly_listeners
// scalar for that account/date was 19).
//
// audience_geo's UNIQUE key already includes `period` (migration 052 —
// ST-21), so two real windows coexist as two distinct rows with no schema
// change needed here.
// ─────────────────────────────────────────────────────────────────────────────

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'amazon-hard011-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const shaper = require('../electron/capture/shapers/amazon');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const REPORT_URL = 'https://reporting.artists.amazon.com/V1/web/report/-';
const ASIN = 'B0HARD011DB';

test('HARD-011: lifetime + last_7_days topCountries land as two distinct, correctly-windowed audience_geo rows', () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'hard011.sqlite'));
  const accountId = 'acc-hard011';
  upsertAccount({ id: accountId, name: 'HARD-011 Artist' });

  const state = shaper.createState();
  // Lifetime bag: account scalar + topCountries both lifetime.
  shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({
      artistAsin: ASIN,
      trackStreamsQueryV2: { endTime: '2026-08-17T00:00:00.000Z' },
      topCountriesQueryV2: { endTime: '2026-08-17T00:00:00.000Z' },
    }),
    json: {
      trackStreamsInfo: { totalCount: 2275 },
      trackListenersInfo: { totalCount: 217 },
      topCountriesInfo: { countryInfoList: [
        { countryCode: 'US', listeners: 400 },
        { countryCode: 'DE', listeners: 134 },
      ] },
    },
  }, state);
  // Last-7-days bag: the account's ACTIVE dashboard window and the one CAP-1
  // picks as primary.
  shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({
      artistAsin: ASIN,
      trackStreamsQueryV2: { startTime: '2026-08-10T00:00:00.000Z', endTime: '2026-08-17T00:00:00.000Z' },
      topCountriesQueryV2: { startTime: '2026-08-10T00:00:00.000Z', endTime: '2026-08-17T00:00:00.000Z' },
    }),
    json: {
      trackStreamsInfo: { totalCount: 36 },
      trackListenersInfo: { totalCount: 19 },
      topCountriesInfo: { countryInfoList: [
        { countryCode: 'US', listeners: 12 },
        { countryCode: 'DE', listeners: 2 },
      ] },
    },
  }, state);

  const payload = shaper.buildPayload(state);
  payload.capturedAt = '2026-08-17';
  payload.artistRef.name = 'HARD-011 Artist';

  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, 'commit ok');
  // Preview and commit row counts must agree (4 country rows total: 2 lifetime + 2 week).
  assert.equal(prev.preview.newGeo, 4, 'preview counts every window\'s rows');
  assert.equal(commit.detail.geo, 4, 'commit writes every window\'s rows');

  const db = getDb();
  const rows = db.prepare(
    `SELECT period, name, listeners FROM audience_geo
      WHERE account_id = ? AND platform_key = 'amazon' ORDER BY period, name`
  ).all(accountId);
  assert.equal(rows.length, 4, 'both windows land as distinct rows — none dropped, none merged');

  const byKey = Object.fromEntries(rows.map((r) => [`${r.period}|${r.name}`, r.listeners]));
  assert.equal(byKey['lifetime|DE'], 134);
  assert.equal(byKey['lifetime|US'], 400);
  assert.equal(byKey['last_7_days|DE'], 2);
  assert.equal(byKey['last_7_days|US'], 12);

  // The core DB-evidenced defect: a last_7_days-labelled geo sum must never
  // exceed the true last_7_days account scalar for the same account/date.
  const last7dGeoSum = rows.filter((r) => r.period === 'last_7_days')
    .reduce((n, r) => n + r.listeners, 0);
  const snap = db.prepare(
    `SELECT monthly_listeners FROM daily_snapshots
      WHERE account_id = ? AND platform_key = 'amazon' AND snapshot_date = '2026-08-17'`
  ).get(accountId);
  assert.equal(snap.monthly_listeners, 19, 'the true last_7_days account scalar');
  assert.ok(last7dGeoSum <= snap.monthly_listeners,
    `last_7_days geo sum (${last7dGeoSum}) must not exceed the last_7_days account scalar (${snap.monthly_listeners}) — ` +
    'a violation here is the exact 534-vs-19 (28x) mismatch the finding\'s DB evidence caught');

  // And the lifetime bucket is correctly the LARGER, separately-labelled sum
  // — proving the data wasn't dropped, only correctly separated.
  const lifetimeGeoSum = rows.filter((r) => r.period === 'lifetime')
    .reduce((n, r) => n + r.listeners, 0);
  assert.equal(lifetimeGeoSum, 534);
});
