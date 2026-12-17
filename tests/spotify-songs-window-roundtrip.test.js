'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Spotify songs-window round-trip (3.6 capture-accuracy fix).
//
// Proves end-to-end that the window-classification fix prevents windowed
// numStreams values from reaching the cumulative release_metric_points.streams
// column:
//
//   A. Windowed-only capture (28d songs URL) → streams IS NULL in the DB
//      (the three bad values 3272 / 861 / 3293 would have landed here before
//      the fix; they must now produce NULL).
//
//   B. Windowed + all-time capture → streams carries the all-time total,
//      NOT the windowed count.
//
//   C. All-time-only capture → streams carries the all-time total.
//
// Each sub-test uses a fresh isolated SQLite DB.
//
// Mirrors tests/amazon-capture-roundtrip.test.js in structure.
// ─────────────────────────────────────────────────────────────────────────────

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'spotify-window-rt-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const shaper = require('../electron/capture/shapers/spotify');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ARTIST = '5VwbPHL6PkVk9LXCpQ2V9Z';
const AEV    = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;
const CAT    = `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs`;
const META   = `https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date`;

const STATS_28D = {
  streams:   { current_period_agg: '5362' },
  listeners: { current_period_agg: '2803' },
  followers: { current_period_agg: '2030' },
  monthly_active_listeners: { monthlyActiveListeners: { currentPeriodAgg: '1500' } },
};

// The three bad captured values from the live DB (before this fix):
//   06-08: 3272  06-09: 861  06-10: 3293
// All are windowed counts (28d or 7d). With the fix they must produce NULL
// in release_metric_points.streams.
const SONGS_28D = {
  songs: [
    { trackName: 'Paper Lanterns', numStreams: '3293', numListeners: '1240', numSavers: '88' },
    { trackName: 'September',      numStreams: '1100', numListeners: '420',  numSavers: '34' },
  ],
};

const SONGS_7D = {
  songs: [
    { trackName: 'Paper Lanterns', numStreams: '861', numListeners: '340', numSavers: '22' },
  ],
};

// The real cumulative total from the CSV (the ground truth we must not corrupt)
const SONGS_ALL_TIME = {
  songs: [
    { trackName: 'Paper Lanterns', numStreams: '56471', numListeners: '22000', numSavers: '1800' },
  ],
};

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `window-rt-${_counter}.sqlite`));
}

// ── A. Windowed-only capture → streams IS NULL in DB ─────────────────────────

test('A. windowed-only (28d) capture → release_metric_points.streams IS NULL (not 3293)', async () => {
  freshDb();
  const accountId = 'acc-swr-a';
  upsertAccount({ id: accountId, name: 'Window RT Artist' });

  const state = shaper.createState();
  // Stats (so payload passes the empty-harvest gate)
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: META, json: { latestDate: '2026-06-10' } }, state);
  // 28d songs — the three bad values (3272/861/3293) hit this path
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: SONGS_28D }, state);

  const payload = shaper.buildPayload(state);
  payload.capturedAt = '2026-06-10';
  payload.artistRef  = { ...payload.artistRef, name: 'Window RT Artist' };

  // Shaper-layer: allTimeStreams must be null before the import
  const coolerInPayload = payload.releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(coolerInPayload, 'Paper Lanterns must be in payload');
  assert.equal(coolerInPayload.allTimeStreams, null,
    'SHAPER: windowed numStreams (3293) must not be in allTimeStreams before import');

  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, `commit ok (${JSON.stringify(commit.errors || [])})`);

  const db = getDb();
  const point = db.prepare(`
    SELECT p.streams, p.payload_json FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? AND r.title = ? AND p.platform_key = 'spotify'
  `).get(accountId, 'Paper Lanterns');

  assert.ok(point, 'Paper Lanterns metric point must exist');
  assert.equal(point.streams, null,
    'BUG FIX: release_metric_points.streams must be NULL for a 28d windowed capture; ' +
    'was 3272/861/3293 (corrupted cumulative) before the fix');

  // The payload_json should preserve the signals (listeners28d etc.) even though streams is null
  const pj = JSON.parse(point.payload_json);
  assert.equal(pj.signals && pj.signals.listeners28d, 1240,
    'listeners28d signal preserved in payload_json');
});

// ── B. Mixed 28d + all-time: streams carries the all-time total ──────────────

test('B. windowed (28d) + all-time: streams carries all-time (56471), not windowed (3293)', async () => {
  freshDb();
  const accountId = 'acc-swr-b';
  upsertAccount({ id: accountId, name: 'Window RT Artist B' });

  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: META, json: { latestDate: '2026-06-10' } }, state);
  // 28d songs observed first (dashboard default)
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: SONGS_28D }, state);
  // All-time also observed (hypothetical — tests the merge is correct)
  shaper.shape({ url: `${CAT}?time-filter=lifetime`, json: SONGS_ALL_TIME }, state);

  const payload = shaper.buildPayload(state);
  payload.capturedAt = '2026-06-10';
  payload.artistRef  = { ...payload.artistRef, name: 'Window RT Artist B' };

  const coolerInPayload = payload.releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(coolerInPayload);
  assert.equal(coolerInPayload.allTimeStreams, 56471,
    'all-time window (56471) must win over windowed (3293) for allTimeStreams');

  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, `commit ok`);

  const point = getDb().prepare(`
    SELECT p.streams FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? AND r.title = ? AND p.platform_key = 'spotify'
  `).get(accountId, 'Paper Lanterns');

  assert.ok(point);
  assert.equal(point.streams, 56471,
    'DB streams must be the all-time total (56471), NOT the windowed count (3293)');
});

// ── C. All-time-only: streams carries the all-time total ─────────────────────

test('C. all-time-only songs capture → streams is 56471 in DB', async () => {
  freshDb();
  const accountId = 'acc-swr-c';
  upsertAccount({ id: accountId, name: 'Window RT Artist C' });

  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: META, json: { latestDate: '2026-06-10' } }, state);
  shaper.shape({ url: `${CAT}?time-filter=alltime`, json: SONGS_ALL_TIME }, state);

  const payload = shaper.buildPayload(state);
  payload.capturedAt = '2026-06-10';
  payload.artistRef  = { ...payload.artistRef, name: 'Window RT Artist C' };

  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok`);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, 'commit ok');

  const point = getDb().prepare(`
    SELECT p.streams FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? AND r.title = ? AND p.platform_key = 'spotify'
  `).get(accountId, 'Paper Lanterns');

  assert.ok(point);
  assert.equal(point.streams, 56471, 'all-time capture lands the correct lifetime total');
});

// ── D. 7d-only: streams IS NULL; 7d count preserved in payload_json ──────────

test('D. 7d-only (861) → streams IS NULL; payload_json last7dStreams=861', async () => {
  freshDb();
  const accountId = 'acc-swr-d';
  upsertAccount({ id: accountId, name: 'Window RT Artist D' });

  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-06-01&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: META, json: { latestDate: '2026-06-09' } }, state);
  // 7d songs — the "861" bad value from 06-09
  shaper.shape({ url: `${CAT}?time-filter=7day`, json: SONGS_7D }, state);

  const payload = shaper.buildPayload(state);
  payload.capturedAt = '2026-06-09';
  payload.artistRef  = { ...payload.artistRef, name: 'Window RT Artist D' };

  const cooler = payload.releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(cooler);
  assert.equal(cooler.allTimeStreams, null, '7d count (861) must not be in allTimeStreams');
  assert.equal(cooler.last7dStreams, 861,  '7d count (861) must be in last7dStreams');

  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok`);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, 'commit ok');

  const point = getDb().prepare(`
    SELECT p.streams, p.payload_json FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? AND r.title = ? AND p.platform_key = 'spotify'
  `).get(accountId, 'Paper Lanterns');

  assert.ok(point);
  assert.equal(point.streams, null,
    'BUG FIX: 7d count (861) must not be in DB streams (was data corruption on 06-09)');
  const pj = JSON.parse(point.payload_json);
  assert.equal(pj.last7dStreams, 861, '7d count (861) preserved in payload_json.last7dStreams');
});
