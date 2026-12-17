'use strict';

// Capture Window (3.6) — end-to-end ingest test: a payload built by the
// capture shapers lands through the EXISTING sync-import machinery exactly
// like an extension payload, tagged source_origin='passive', and re-importing
// is idempotent (existing UNIQUE keys; ledger hash). Mirrors the conventions
// of tests/sync-import.test.js (temp DB, deterministic capturedAt).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-import-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const { CaptureRun } = require('../electron/capture/capture-session');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}
function count(table, accountId) {
  return getDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE account_id=?`).get(accountId).n;
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── Fixture: a full Spotify capture run (deterministic capturedAt via meta) ──

const ARTIST = '5VwbPHL6PkVk9LXCpQ2V9Z';
const AEV = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;

function makeSpotifyRun() {
  const run = new CaptureRun('spotify', { accountId: 'acc-1', runId: 'run-1' });
  const events = [
    { url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: { latestDate: '2026-06-08' } },
    { url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: {
      streams: { current_period_agg: '5362' }, listeners: { current_period_agg: '2803' },
      saves: { current_period_agg: '170' }, playlist_adds: { current_period_agg: '364' },
      followers: { current_period_agg: '2030' },
    } },
    { url: `${AEV}/gender?time_filter=28day`, json: { female: '1128', male: '1547', nonbinary: '28', unknown: '113' } },
    { url: `${AEV}/gender-by-age?time_filter=28day`, json: { age_18_24: '676', age_25_34: '1042' } },
    { url: `${AEV}/locations?time_filter=28day`, json: { geography: [
      { name: 'United States', num: '1252', activeListeners: '784', pctActiveListeners: '62.6' },
      { name: 'United Kingdom', num: '168', activeListeners: '113', pctActiveListeners: '67.3' },
    ] } },
    { url: `${AEV}/top-cities?time_filter=28day`, json: { geography: [{ name: 'London', num: '54', region: 'ENG', country: 'GB' }] } },
    { url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`, json: {
      songs: [{ trackName: 'September', numStreams: '5362', numListeners: '2803', numSavers: '170' }],
    } },
  ];
  for (const evt of events) run.handleResponse(evt);
  return run;
}

function makeDpRun() {
  const run = new CaptureRun('dailyplaylists', { accountId: 'acc-1', runId: 'run-2' });
  run.handleDom({
    hydrated: true, artistName: 'Elias Thorne III', cardCount: 1, expandedCount: 1,
    rows: [
      { trackTitle: 'September', playlistName: 'Morning Coffee', playlistUrl: 'https://open.spotify.com/playlist/abc', curatorName: 'DJ C', playlistTrackCount: 100, playlistSaves: 4000, rawDate: '27/05/2026', rawStatus: 'Accepted' },
      { trackTitle: 'September', playlistName: 'Late Drive', playlistUrl: 'https://open.spotify.com/playlist/def', curatorName: 'Owl', playlistTrackCount: 60, playlistSaves: 700, rawDate: '20/05/2026', rawStatus: 'Declined' },
    ],
  });
  // Deterministic idempotency: pin capturedAt (DP payloads use wall-clock).
  const payload = run.buildPayload();
  payload.capturedAt = '2026-06-08';
  return payload;
}

// ── Streaming: capture payload lands + re-import is a no-op ───────────────────

test('capture streaming payload: preview + commit land rows with passive provenance', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const run = makeSpotifyRun();
  assert.equal(run.getStatus().canImport, true, 'all required checklist roles satisfied');
  const payload = run.buildPayload();
  assert.equal(payload.source_origin, 'passive');

  const prev = buildSyncPreview('acc-1', payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  assert.equal(prev.detected.platform, 'spotify');
  assert.equal(prev.detected.kind, 'streaming');
  assert.equal(prev.preview.newReleases, 1);
  assert.ok(prev.preview.newDemographics >= 9, 'gender + age buckets staged');
  assert.equal(prev.preview.newGeo, 3, '2 countries + 1 city');

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok, 'commit ok');
  assert.equal(count('releases', 'acc-1'), 1);
  assert.equal(count('audience_geo', 'acc-1'), 3);
  assert.ok(count('audience_demographics', 'acc-1') >= 9);

  // Ledger provenance: dedicated source_origin column = 'passive' + the
  // capture run's incompleteSteps in the JSON payload.
  const ledger = getDb().prepare('SELECT source_origin, payload_json FROM stream_imports WHERE account_id=?').get('acc-1');
  assert.equal(ledger.source_origin, 'passive', 'capture-window imports tagged passive in the ledger column');
  const prov = JSON.parse(ledger.payload_json);
  assert.equal(prov.source_origin, 'passive', 'JSON provenance carries the tag too');
  assert.ok(Array.isArray(prov.incompleteSteps), 'optional unfinished steps recorded');
});

test('capture streaming payload: identical re-import is fully idempotent', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const payload = makeSpotifyRun().buildPayload();
  commitSyncImport('acc-1', buildSyncPreview('acc-1', payload).token);
  const before = {
    rel: count('releases', 'acc-1'),
    demo: count('audience_demographics', 'acc-1'),
    geo: count('audience_geo', 'acc-1'),
    pts: getDb().prepare('SELECT COUNT(*) AS n FROM release_metric_points').get().n,
  };

  // Same capture run re-imported (content hash hit → token null → no-op).
  const prev2 = buildSyncPreview('acc-1', payload);
  assert.equal(prev2.token, null, 'already-imported payload yields no token');
  assert.equal(prev2.preview.alreadyImported, true);
  const res2 = commitSyncImport('acc-1', prev2.token);
  assert.ok(res2.ok);

  assert.equal(count('releases', 'acc-1'), before.rel, 'no duplicate releases');
  assert.equal(count('audience_demographics', 'acc-1'), before.demo, 'no duplicate demographics');
  assert.equal(count('audience_geo', 'acc-1'), before.geo, 'no duplicate geo');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM release_metric_points').get().n, before.pts, 'no duplicate metric points');
});

test('capture streaming payload: a re-RUN with identical data dedupes at row level', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  // First run imports.
  commitSyncImport('acc-1', buildSyncPreview('acc-1', makeSpotifyRun().buildPayload()).token);
  const ptsBefore = getDb().prepare('SELECT COUNT(*) AS n FROM release_metric_points').get().n;

  // A SECOND capture run the same day produces an equal payload object — the
  // stable content hash matches, so the ledger blocks it before row writes.
  const second = makeSpotifyRun().buildPayload();
  const prev = buildSyncPreview('acc-1', second);
  assert.equal(prev.preview.alreadyImported, true, 'same-day identical re-run is a ledger no-op');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM release_metric_points').get().n, ptsBefore);
});

// ── Pitching: capture payload lands + re-import is a no-op ────────────────────

test('capture pitching payload (Daily Playlists): commit + idempotent re-import', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const payload = makeDpRun();
  assert.equal(payload.kind, 'pitching');
  assert.equal(payload.source_origin, 'passive');

  const prev = buildSyncPreview('acc-1', payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  assert.equal(prev.preview.newPitches, 2);

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok);
  assert.equal(count('pitch_submissions', 'acc-1'), 2);

  // Re-import: ledger hash no-op.
  const prev2 = buildSyncPreview('acc-1', payload);
  assert.equal(prev2.token, null);
  assert.equal(count('pitch_submissions', 'acc-1'), 2, 'no duplicate pitch rows');
});
