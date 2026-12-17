'use strict';

// Sync-import ingest tests (Dashboard Sync S4). Exercises buildSyncPreview ->
// commitSyncImport end-to-end against a temp DB: a streaming payload lands
// releases + release_metric_points + audience_demographics + audience_geo; a
// pitching payload lands pitch_submissions; re-running is idempotent (no dupes).
// Deterministic: capturedAt is a hardcoded literal, never the wall clock.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-import-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');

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

const STREAMING = {
  platform: 'spotify',
  kind: 'streaming',
  artistRef: { id: '5Vwb', name: 'Elias Thorne III' },
  capturedAt: '2026-06-08',
  period: { label: 'last_28_days' },
  account: { followers: 2030, monthlyListeners: 2803, saves: 170, playlistAdds: 364 },
  demographics: {
    // Use 'unspecified' — the Spotify collector emits { male, female, nonBinary, unspecified }.
    // 'notSpecified' was an old fixture drift; the actual bucket key from _parseDemographicsJson
    // is 'unspecified' (matched by name.includes('not') || name.includes('unspec')).
    gender: { male: 55, female: 40, nonBinary: 1, unspecified: 4 },
    age: { '<18': 5, '18-24': 24, '25-34': 37, '35-44': 13, '45-54': 10, '55-64': 7, '65+': 4 },
  },
  geo: {
    countries: [
      { code: 'US', name: 'United States', listeners: 1252, activeListeners: 784, activePct: 62.6 },
      { code: 'GB', name: 'United Kingdom', listeners: 168, activeListeners: 113, activePct: 67.3 },
    ],
    cities: [{ name: 'London', region: 'ENG', country: 'GB', listeners: 54 }],
  },
  releases: [
    { title: 'September', isrc: 'USZZ97891058', releaseType: 'single', releaseDate: '2026-05-07',
      allTimeStreams: 5362, last7dStreams: 1116, signals: { saves: 170, playlistAdds: 364 } },
  ],
};

const PITCHING = {
  platform: 'groover',
  kind: 'pitching',
  capturedAt: '2026-06-08',
  submissions: [
    { curatorName: 'Jane', playlistName: 'Indie Picks', trackTitle: 'September',
      datePitched: '2026-05-01', status: 'pending', credits: 2 },
    { curatorName: 'Elias', playlistName: 'Fresh Jazz', trackTitle: 'September',
      datePitched: '2026-05-02', status: 'accepted', feedback: 'Added!', dateResolved: '2026-05-09', credits: 2 },
  ],
};

test('streaming payload: preview reports new rows, commit lands them', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const prev = buildSyncPreview('acc-1', STREAMING);
  assert.ok(prev.ok && prev.token, 'preview ok with a token');
  assert.equal(prev.detected.kind, 'streaming');
  assert.equal(prev.preview.newReleases, 1, '1 new release');
  assert.equal(prev.preview.newDemographics, 11, '4 gender + 7 age buckets');
  assert.equal(prev.preview.newGeo, 3, '2 countries + 1 city');

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok, 'commit ok');
  assert.equal(count('releases', 'acc-1'), 1, 'release row');
  assert.equal(count('audience_demographics', 'acc-1'), 11, 'demographic rows');
  assert.equal(count('audience_geo', 'acc-1'), 3, 'geo rows');
  const pts = getDb().prepare(
    'SELECT * FROM release_metric_points WHERE platform_key=?'
  ).all('spotify');
  assert.equal(pts.length, 1, 'one metric point');
  assert.equal(pts[0].streams, 5362, 'all-time streams stored');
  // DB-AUDIT C5/D3 (migration 039): release_metric_points.source enum law
  // (009_provenance_origins.sql:17-18) is imported|api|manual|passive —
  // 'extension' is not legal for this table. Every caller into this ingest
  // path is passive/browser-capture in origin, so the no-source_origin
  // fallback is 'passive' (electron/sync-import/index.js:750), not the
  // legacy 'extension' sentinel this test used to assert.
  assert.equal(pts[0].source, 'passive', 'provenance = passive (fallback fixed per DB-AUDIT C5/D3)');
});

test('streaming payload: re-import is idempotent (no duplicate rows)', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  commitSyncImport('acc-1', buildSyncPreview('acc-1', STREAMING).token);
  const before = {
    rel: count('releases', 'acc-1'),
    demo: count('audience_demographics', 'acc-1'),
    geo: count('audience_geo', 'acc-1'),
  };

  // Second pass: identical payload -> ledger hash hit -> token null -> no-op.
  const prev2 = buildSyncPreview('acc-1', STREAMING);
  assert.equal(prev2.token, null, 'already-imported payload yields no token');
  assert.equal(prev2.preview.alreadyImported, true);
  commitSyncImport('acc-1', prev2.token);

  assert.equal(count('releases', 'acc-1'), before.rel, 'no extra releases');
  assert.equal(count('audience_demographics', 'acc-1'), before.demo, 'no extra demographics');
  assert.equal(count('audience_geo', 'acc-1'), before.geo, 'no extra geo');
});

test('pitching payload: commit lands submissions, resolves status, idempotent', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const prev = buildSyncPreview('acc-1', PITCHING);
  assert.ok(prev.ok && prev.token, 'preview ok');
  assert.equal(prev.detected.kind, 'pitching');
  assert.equal(prev.preview.newPitches, 2, '2 new pitches');

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok && res.imported === 2, 'both submissions imported');
  assert.equal(count('pitch_submissions', 'acc-1'), 2, 'two pitch rows');
  const accepted = getDb().prepare(
    "SELECT * FROM pitch_submissions WHERE account_id=? AND status='accepted'"
  ).all('acc-1');
  assert.equal(accepted.length, 1, 'one accepted');
  assert.equal(accepted[0].feedback, 'Added!', 'feedback stored');

  // Re-import identical -> idempotent.
  const prev2 = buildSyncPreview('acc-1', PITCHING);
  assert.equal(prev2.token, null, 'idempotent: no token on re-import');
  commitSyncImport('acc-1', prev2.token);
  assert.equal(count('pitch_submissions', 'acc-1'), 2, 'still two pitch rows');
});

test('groover bandStats: payload._bandStats lands in pitch_band_stats (GAP-1) + idempotent', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Delia Marsh' });

  const withStats = {
    platform: 'groover',
    kind: 'pitching',
    capturedAt: '2026-06-15',
    submissions: [
      { curatorName: 'Soulful RnB', trackTitle: 'The Quiet Acres',
        datePitched: '2026-03-01', status: 'rejected', feedback: 'Great voice', dateResolved: '2026-03-16' },
    ],
    _bandStats: { feedbacks: 62, shared: 21, share_promise: 0, contacted: 0 },
    _responseFeed: { total: 69, captured: 1, complete: false },
  };

  const prev = buildSyncPreview('acc-1', withStats);
  assert.ok(prev.ok && prev.token, 'preview ok');
  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok, 'commit ok');
  assert.equal(res.detail.bandStats, 1, 'one band-stats snapshot written');

  const bs = getDb().prepare(
    "SELECT * FROM pitch_band_stats WHERE account_id=? AND platform_key='groover'"
  ).all('acc-1');
  assert.equal(bs.length, 1, 'one pitch_band_stats row');
  assert.equal(bs[0].feedbacks, 62, 'Responses received persisted');
  assert.equal(bs[0].shared, 21, 'Shares persisted');
  assert.equal(bs[0].share_promise, 0, 'Promises persisted (honest 0, not null)');
  assert.equal(bs[0].contacted, 0, 'Asks-to-know-more persisted');
  assert.equal(bs[0].captured_at, '2026-06-15', 'keyed by the data-through date');
  // GAP-4 scroll-completeness signal stored (not a dead payload key).
  const rf = JSON.parse(bs[0].payload_json || '{}').responseFeed;
  assert.ok(rf && rf.total === 69 && rf.captured === 1, 'responseFeed completeness signal persisted');

  // Re-import identical -> ledger hash hit -> no token, no duplicate band-stats row.
  const prev2 = buildSyncPreview('acc-1', withStats);
  assert.equal(prev2.token, null, 'idempotent: no token');
  commitSyncImport('acc-1', prev2.token);
  assert.equal(count('pitch_band_stats', 'acc-1'), 1, 'still one band-stats row (no duplicate)');
});

test('groover bandStats: same captured_at, changed counters -> latest-wins (ON CONFLICT DO UPDATE)', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Delia Marsh' });

  const mk = (feedbacks, shared) => ({
    platform: 'groover', kind: 'pitching', capturedAt: '2026-06-15',
    submissions: [
      { curatorName: 'C', trackTitle: 'T', datePitched: '2026-03-01', status: 'rejected', dateResolved: '2026-03-16' },
    ],
    _bandStats: { feedbacks, shared, share_promise: 0, contacted: 0 },
  });

  commitSyncImport('acc-1', buildSyncPreview('acc-1', mk(62, 21)).token);

  // Different counters at the SAME captured_at -> new payload hash -> fresh token
  // -> exercises the ON CONFLICT DO UPDATE (not the ledger-hash short-circuit).
  const prev2 = buildSyncPreview('acc-1', mk(70, 25));
  assert.ok(prev2.token, 'changed counters produce a fresh token, not a hash no-op');
  commitSyncImport('acc-1', prev2.token);

  assert.equal(count('pitch_band_stats', 'acc-1'), 1, 'still one row (same captured_at, latest-wins)');
  const row = getDb().prepare('SELECT * FROM pitch_band_stats WHERE account_id=?').get('acc-1');
  assert.equal(row.feedbacks, 70, 'feedbacks updated to latest');
  assert.equal(row.shared, 25, 'shared updated to latest');
});

test('rejects invalid payloads', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });
  assert.ok(buildSyncPreview('acc-1', { platform: 'spotify' }).error, 'missing capturedAt rejected');
  assert.ok(buildSyncPreview('acc-1', { capturedAt: '2026-06-08' }).error, 'missing platform rejected');
  assert.ok(buildSyncPreview('', STREAMING).error, 'missing accountId rejected');
});

// ---------------------------------------------------------------------------
// New tests: empty-harvest guard, {name}-shaped sources, detail counts,
// incompleteSteps provenance.
// ---------------------------------------------------------------------------

test('empty streaming harvest rejected — no stream_imports row written', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const emptyStreaming = {
    platform: 'spotify',
    kind: 'streaming',
    capturedAt: '2026-06-08',
    releases: [],
    // no demographics, no geo, no sources
  };

  const prev = buildSyncPreview('acc-1', emptyStreaming);
  assert.ok(prev.error, 'empty streaming harvest returns error');
  assert.ok(prev.error.includes('Empty harvest'), `error text includes "Empty harvest": "${prev.error}"`);
  assert.ok(!prev.token, 'no token issued for empty harvest');

  // Confirm no stream_imports row was written
  const n = getDb().prepare('SELECT COUNT(*) AS n FROM stream_imports WHERE account_id=?').get('acc-1').n;
  assert.equal(n, 0, 'no stream_imports row written for empty harvest');
});

test('empty pitching harvest rejected — no stream_imports row written', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const emptyPitching = {
    platform: 'groover',
    kind: 'pitching',
    capturedAt: '2026-06-08',
    submissions: [],
  };

  const prev = buildSyncPreview('acc-1', emptyPitching);
  assert.ok(prev.error, 'empty pitching harvest returns error');
  assert.ok(prev.error.includes('Empty harvest'), `error text includes "Empty harvest": "${prev.error}"`);
  assert.ok(!prev.token, 'no token issued for empty pitching harvest');

  const n = getDb().prepare('SELECT COUNT(*) AS n FROM stream_imports WHERE account_id=?').get('acc-1').n;
  assert.equal(n, 0, 'no stream_imports row written for empty pitching harvest');
});

test('{name}-shaped sources land in audience_sources with correct column values', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  // Payload with collector-style {name, streams} sources (no `source` key, no `percentage`).
  const payloadWithNameSources = {
    ...STREAMING,
    capturedAt: '2026-06-09',   // distinct from STREAMING to avoid idempotency hit
    sources: {
      streamSources: [
        { name: 'Playlist',   streams: 2100 },
        { name: 'Library',    streams: 1500 },
        { name: 'Browse',     streams:  890 },
      ],
      playlists: [],
    },
  };

  const prev = buildSyncPreview('acc-1', payloadWithNameSources);
  assert.ok(prev.ok && prev.token, 'preview ok');
  assert.equal(prev.preview.newSources, 3, 'preview detects 3 source rows');

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok, 'commit ok');

  // Confirm rows landed in audience_sources with `source` column populated.
  const rows = getDb().prepare(
    "SELECT source, percentage FROM audience_sources WHERE account_id=? AND platform_key=? ORDER BY source ASC"
  ).all('acc-1', 'spotify');

  assert.equal(rows.length, 3, '3 source rows in DB');
  const sources = rows.map(r => r.source);
  assert.ok(sources.includes('Playlist'), '"Playlist" stored as source');
  assert.ok(sources.includes('Library'),  '"Library" stored as source');
  assert.ok(sources.includes('Browse'),   '"Browse" stored as source');
  // {name,streams} shape has no percentage — should be null.
  for (const r of rows) {
    assert.equal(r.percentage, null, `percentage is null for name-shaped source "${r.source}"`);
  }

  // Read model should surface these rows.
  const { loadSources } = require('../electron/v2/read-models/sources-read-model');
  const sm = loadSources('acc-1');
  assert.equal(sm.platforms.length, 1, 'one platform in sources read model');
  assert.equal(sm.platforms[0].platformKey, 'spotify', 'platform key correct');
  assert.equal(sm.platforms[0].segments.length, 3, '3 segments in read model');
  const segSources = sm.platforms[0].segments.map(s => s.source);
  assert.ok(segSources.includes('Playlist'), 'read model has Playlist');
  assert.ok(segSources.includes('Library'),  'read model has Library');
  assert.ok(segSources.includes('Browse'),   'read model has Browse');
});

test('detail counts correct on a realistic streaming payload', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const payloadWithSources = {
    ...STREAMING,
    capturedAt: '2026-06-10',
    sources: {
      streamSources: [
        { name: 'Playlist', streams: 2100 },
        { name: 'Library',  streams: 1500 },
      ],
      playlists: [],
    },
  };

  const prev = buildSyncPreview('acc-1', payloadWithSources);
  assert.ok(prev.ok && prev.token, 'preview ok');

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok, 'commit ok');

  // Core fields preserved
  assert.equal(typeof res.imported, 'number', 'imported is a number');
  assert.equal(typeof res.updated,  'number', 'updated is a number');
  assert.equal(typeof res.skipped,  'number', 'skipped is a number');

  // Detail object present with correct shape
  assert.ok(res.detail, 'detail object present');
  assert.equal(res.detail.releases,     1,  'detail.releases = 1');
  assert.equal(res.detail.metricPoints, 1,  'detail.metricPoints = 1');
  assert.equal(res.detail.demographics, 11, 'detail.demographics = 11 (4 gender + 7 age)');
  assert.equal(res.detail.geo,          3,  'detail.geo = 3 (2 countries + 1 city)');
  assert.equal(res.detail.sources,      2,  'detail.sources = 2');
  assert.equal(res.detail.submissions,  0,  'detail.submissions = 0 for streaming');
});

test('detail counts correct on pitching payload', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const prev = buildSyncPreview('acc-1', PITCHING);
  assert.ok(prev.ok && prev.token, 'preview ok');

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok, 'commit ok');
  assert.ok(res.detail, 'detail object present');
  assert.equal(res.detail.submissions,  2, 'detail.submissions = 2');
  assert.equal(res.detail.releases,     0, 'detail.releases = 0 for pitching');
  assert.equal(res.detail.metricPoints, 0, 'detail.metricPoints = 0 for pitching');
  assert.equal(res.detail.demographics, 0, 'detail.demographics = 0 for pitching');
  assert.equal(res.detail.geo,          0, 'detail.geo = 0 for pitching');
  assert.equal(res.detail.sources,      0, 'detail.sources = 0 for pitching');
});

test('incompleteSteps and capturedAtSource:fallback stored in stream_imports payload_json', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const payloadWithProvenance = {
    ...STREAMING,
    capturedAt: '2026-06-11',
    incompleteSteps: ['demographics', 'geo'],
    capturedAtSource: 'fallback',
  };

  const prev = buildSyncPreview('acc-1', payloadWithProvenance);
  assert.ok(prev.ok && prev.token, 'preview ok');

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok, 'commit ok');

  // Read the stream_imports row and verify payload_json contains provenance.
  const row = getDb().prepare(
    'SELECT payload_json FROM stream_imports WHERE account_id=? ORDER BY id DESC LIMIT 1'
  ).get('acc-1');
  assert.ok(row, 'stream_imports row exists');
  const payload = JSON.parse(row.payload_json);
  assert.deepEqual(payload.incompleteSteps, ['demographics', 'geo'], 'incompleteSteps stored');
  assert.equal(payload.capturedAtSource, 'fallback', 'capturedAtSource:fallback stored');
  assert.equal(payload.source, 'extension', 'source provenance always present');
});

// ---------------------------------------------------------------------------
// REGRESSION: Spotify collector real payload shape → ingest extraction alignment.
//
// The Spotify collector (extension/collectors/spotify.js) emits:
//   demographics.gender = { male, female, nonBinary, unspecified }  ← 'unspecified' not 'notSpecified'
//   geo = { countries:[{code,name,listeners,activeListeners,activePct}], cities:[{name,region,country,listeners}] }
//   sources = { playlists:[], streamSources:[] }  ← empty streamSources = 0 source rows
//   signals = { windows:[...], geoWindows:{...} }
//   _summary, _incompleteSteps, _capturedAtSource, _diagnostics (private fields, not stored)
//
// Verifies that demographicRows/geoRows/sourceRows extract correctly from the
// real collector shape, and that demographics + geo land in the DB even when
// sources.streamSources is empty (ensuring an otherwise-good payload is not
// treated as an "empty harvest").
// ---------------------------------------------------------------------------

test('collector real payload shape: demographics + geo land even with empty streamSources', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  // Exact shape emitted by extension/collectors/spotify.js collect():
  //   - demographics uses 'unspecified' key (not 'notSpecified')
  //   - geo.cities use 'country' field (not 'code') — geoRows reads c.code which is undefined
  //     for cities (null → '' after codeKey normalization), and c.name which is required
  //   - sources.streamSources = [] (Spotify collector always emits empty sources)
  //   - signals, _summary, _incompleteSteps, _capturedAtSource, _diagnostics are extra fields
  const spotifyCollectorPayload = {
    kind: 'streaming',
    platform: 'spotify',
    artistRef: { id: 'dlcBTt8hKFL2r8D17YJlBf', url: 'https://artists.spotify.com/c/artist/dlcBTt8hKFL2r8D17YJlBf', name: 'Elias Thorne III' },
    capturedAt: '2026-06-09',
    period: { start: '2026-05-12', end: '2026-06-08', label: 'last_28_days' },
    account: { followers: 2030, monthlyListeners: 2803, monthlyActiveListeners: 1800,
               newActiveListeners: 120, superListeners: 45, streams: 12000,
               saves: 170, playlistAdds: 364, streamsPerListener: 4.2 },
    demographics: {
      // Real shape from _parseDemographicsJson: uses 'unspecified', not 'notSpecified'
      gender: { male: 57, female: 38, nonBinary: 2, unspecified: 3 },
      age: { '<18': 4, '18-24': 22, '25-34': 38, '35-44': 14, '45-54': 11, '55-64': 7, '65+': 4 },
    },
    geo: {
      countries: [
        { code: 'US', name: 'United States', listeners: 1252, activeListeners: 784, activePct: 62.6 },
        { code: 'GB', name: 'United Kingdom', listeners: 168, activeListeners: 113, activePct: 67.3 },
        { code: 'DE', name: 'Germany', listeners: 89, activeListeners: 61, activePct: 68.5 },
      ],
      // Cities: use 'country' field (from CityGeo typedef), NOT 'code'
      // geoRows reads c.code (undefined for city objects) → null → stored as '' in DB
      cities: [
        { name: 'London', region: 'ENG', country: 'GB', listeners: 54 },
        { name: 'New York', region: 'NY', country: 'US', listeners: 48 },
      ],
    },
    releases: [
      { title: 'September', isrc: 'USZZ97891058', allTimeStreams: 5362, last7dStreams: 1116, signals: {} },
    ],
    sources: {
      // Spotify collector always emits empty streamSources — stream sources are not captured
      playlists: [],
      streamSources: [],
    },
    signals: {
      windows: [
        { window: '28d', label: 'last_28_days', fromDate: '2026-05-12', toDate: '2026-06-08',
          monthlyActiveListeners: 1800, streams: 12000, saves: 170, playlistAdds: 364, streamsPerListener: 4.2 },
      ],
      geoWindows: {},
    },
    // Private fields attached by collect() — must not block ingest
    _summary: { releases: 1, countries: 3, demoBuckets: 11, windows: 1, sources: 0 },
    _incompleteSteps: ['location-7d', 'location-12mo'],
    _capturedAtSource: 'meta',
    _diagnostics: { capturedKeys: [], replayedUrls: [], summary: {}, incompleteSteps: [] },
  };

  const prev = buildSyncPreview('acc-1', spotifyCollectorPayload);
  assert.ok(prev.ok, `preview should be ok (not an empty harvest): ${prev.error}`);
  assert.ok(prev.token, 'token issued (payload has releases + demographics + geo)');
  assert.equal(prev.detected.kind, 'streaming');
  assert.equal(prev.detected.platform, 'spotify');

  // Preview counts from real collector shape
  assert.equal(prev.preview.newDemographics, 11, '4 gender + 7 age = 11 demographic rows');
  assert.equal(prev.preview.newGeo, 5, '3 countries + 2 cities = 5 geo rows');
  assert.equal(prev.preview.newSources, 0, 'empty streamSources → 0 source rows (correct)');
  assert.equal(prev.preview.newReleases, 1, '1 new release');

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok, `commit should succeed: ${JSON.stringify(res.errors)}`);

  // Verify demographics landed with the real key names ('unspecified' bucket)
  const demoRows = getDb().prepare(
    "SELECT dimension, bucket FROM audience_demographics WHERE account_id=? ORDER BY dimension, bucket"
  ).all('acc-1');
  assert.equal(demoRows.length, 11, '11 demographic rows in DB');
  const genderBuckets = demoRows.filter(r => r.dimension === 'gender').map(r => r.bucket).sort();
  assert.deepEqual(genderBuckets, ['female', 'male', 'nonBinary', 'unspecified'],
    'gender buckets match real collector output (unspecified, not notSpecified)');

  // Verify geo landed: 3 countries + 2 cities
  const geoInDb = getDb().prepare(
    "SELECT scope, name FROM audience_geo WHERE account_id=? ORDER BY scope, name"
  ).all('acc-1');
  assert.equal(geoInDb.length, 5, '5 geo rows: 3 countries + 2 cities');
  const citiesInDb = geoInDb.filter(r => r.scope === 'city').map(r => r.name).sort();
  assert.deepEqual(citiesInDb, ['London', 'New York'], 'city names stored correctly');
  const countriesInDb = geoInDb.filter(r => r.scope === 'country').map(r => r.name).sort();
  assert.deepEqual(countriesInDb, ['Germany', 'United Kingdom', 'United States'], 'country names stored');

  // Verify empty sources did NOT block the write (no source rows = expected)
  const sourceCount = getDb().prepare(
    "SELECT COUNT(*) AS n FROM audience_sources WHERE account_id=?"
  ).get('acc-1').n;
  assert.equal(sourceCount, 0, 'empty streamSources → 0 source rows in DB (not an error)');

  // The private _summary/_diagnostics/_incompleteSteps/_capturedAtSource fields attached by
  // the collector are NOT stored in the stream_imports provenance payload_json.
  // commitSyncImport reads data.incompleteSteps (no underscore) and data.capturedAtSource
  // (no underscore) for provenance; the underscore-prefixed private fields are silently ignored.
  // This is correct by design: the collector uses _ prefix to mark internal diagnostics.
  const importRow = getDb().prepare(
    'SELECT payload_json FROM stream_imports WHERE account_id=? ORDER BY id DESC LIMIT 1'
  ).get('acc-1');
  assert.ok(importRow, 'stream_imports row written');
  const importPayload = JSON.parse(importRow.payload_json);
  assert.equal(importPayload.source, 'extension', 'provenance source = extension');
  assert.equal(importPayload.kind, 'streaming', 'provenance kind = streaming');
  // Private underscore-prefixed fields are not stored (sync-import reads the no-underscore keys)
  assert.ok(!('_summary' in importPayload), '_summary private field not persisted');
  assert.ok(!('_diagnostics' in importPayload), '_diagnostics private field not persisted');
  // incompleteSteps from _incompleteSteps (private) is also NOT picked up as provenance,
  // since sync-import reads data.incompleteSteps (no underscore). The collector only attaches
  // _incompleteSteps. This is a known design convention: _ = private diagnostic, no-_ = provenance.
  assert.ok(!('incompleteSteps' in importPayload),
    'incompleteSteps NOT in provenance when collector uses _incompleteSteps (private field)');
});

test('incompleteSteps absent from payload_json when not provided', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  // Plain payload with no incompleteSteps or capturedAtSource
  const prev = buildSyncPreview('acc-1', STREAMING);
  assert.ok(prev.ok && prev.token, 'preview ok');
  commitSyncImport('acc-1', prev.token);

  const row = getDb().prepare(
    'SELECT payload_json FROM stream_imports WHERE account_id=? ORDER BY id DESC LIMIT 1'
  ).get('acc-1');
  assert.ok(row, 'stream_imports row exists');
  const payload = JSON.parse(row.payload_json);
  assert.ok(!('incompleteSteps' in payload), 'incompleteSteps NOT in payload_json when absent');
  assert.ok(!('capturedAtSource' in payload), 'capturedAtSource NOT in payload_json when absent');
});

// ---------------------------------------------------------------------------
// apple → applemusic platform-key normalization for release_metric_points
// ---------------------------------------------------------------------------

const APPLE_STREAMING = {
  platform: 'apple',
  kind: 'streaming',
  capturedAt: '2026-06-08',
  releases: [
    { title: 'September', isrc: 'USZZ97891058', releaseType: 'single', releaseDate: '2026-05-07',
      allTimeStreams: 4100, last7dStreams: 300, signals: {} },
  ],
  demographics: {
    gender: { male: 52, female: 44 },
  },
  geo: {
    countries: [{ code: 'US', name: 'United States', listeners: 900 }],
  },
};

test('apple streaming payload: release_metric_points written as applemusic', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const prev = buildSyncPreview('acc-1', APPLE_STREAMING);
  assert.ok(prev.ok && prev.token, 'preview ok');

  const res = commitSyncImport('acc-1', prev.token);
  assert.ok(res.ok, 'commit ok');

  // release_metric_points must use 'applemusic', NOT 'apple'.
  const amRows = getDb().prepare(
    "SELECT * FROM release_metric_points WHERE platform_key='applemusic'"
  ).all();
  assert.equal(amRows.length, 1, 'one row with platform_key=applemusic');
  assert.equal(amRows[0].streams, 4100, 'streams stored correctly');

  const appleRows = getDb().prepare(
    "SELECT * FROM release_metric_points WHERE platform_key='apple'"
  ).all();
  assert.equal(appleRows.length, 0, 'no rows with platform_key=apple');
});

test('apple streaming payload: audience tables keep platform_key=apple', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  const prev = buildSyncPreview('acc-1', APPLE_STREAMING);
  assert.ok(prev.ok && prev.token, 'preview ok');
  commitSyncImport('acc-1', prev.token);

  // audience_demographics and audience_geo must still use 'apple' (unchanged).
  const demoRows = getDb().prepare(
    "SELECT * FROM audience_demographics WHERE account_id=? AND platform_key='apple'"
  ).all('acc-1');
  assert.ok(demoRows.length > 0, 'audience_demographics rows use platform_key=apple');

  const geoRows = getDb().prepare(
    "SELECT * FROM audience_geo WHERE account_id=? AND platform_key='apple'"
  ).all('acc-1');
  assert.ok(geoRows.length > 0, 'audience_geo rows use platform_key=apple');
});

test('apple streaming payload: re-import idempotent (applemusic row already exists)', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  // First import
  commitSyncImport('acc-1', buildSyncPreview('acc-1', APPLE_STREAMING).token);

  // Second import: exact same payload -> ledger hash -> no-op (token null).
  const prev2 = buildSyncPreview('acc-1', APPLE_STREAMING);
  assert.equal(prev2.token, null, 'already-imported apple payload yields no token');
  assert.equal(prev2.preview.alreadyImported, true, 'alreadyImported flag set');

  commitSyncImport('acc-1', prev2.token);
  const amRows = getDb().prepare(
    "SELECT * FROM release_metric_points WHERE platform_key='applemusic'"
  ).all();
  assert.equal(amRows.length, 1, 'still only one applemusic row after re-import');
});

test('migration 009: data-fix remaps existing apple rows to applemusic', () => {
  // Insert a raw 'apple' row directly (simulating pre-fix extension data),
  // then run the migration SQL manually to confirm the remap logic works.
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Elias Thorne III' });

  // Plant a release so the FK is satisfied.
  const { upsertRelease } = require('../electron/v2/write-models/releases');
  const rel = upsertRelease({ accountId: 'acc-1', title: 'September', isrc: null, releaseType: 'single', releaseDate: '2026-05-07', payload: {} });
  assert.ok(rel && rel.ok, 'release upserted');

  const db = getDb();

  // Insert two rows: one 'apple' and one 'applemusic' for the same captured_at
  // (collision case) and one 'apple' for a different captured_at (remap case).
  db.prepare(
    "INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, 'applemusic', '2026-05-01', 3000, 'imported', '{}')"
  ).run(rel.id);
  db.prepare(
    "INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, 'apple', '2026-05-01', 4000, 'extension', '{}')"
  ).run(rel.id);
  db.prepare(
    "INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, 'apple', '2026-05-08', 4500, 'extension', '{}')"
  ).run(rel.id);

  // Confirm pre-fix state.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM release_metric_points WHERE platform_key='apple'").get().n, 2, '2 apple rows before fix');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM release_metric_points WHERE platform_key='applemusic'").get().n, 1, '1 applemusic row before fix');

  // Run the migration SQL (UPDATE OR IGNORE then DELETE).
  db.exec("UPDATE OR IGNORE release_metric_points SET platform_key='applemusic' WHERE platform_key='apple'");
  db.exec("DELETE FROM release_metric_points WHERE platform_key='apple'");

  // After fix: zero 'apple' rows.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM release_metric_points WHERE platform_key='apple'").get().n, 0, 'zero apple rows after fix');

  // Two 'applemusic' rows: the original (kept) and the remapped one.
  const amRows = db.prepare("SELECT captured_at, streams FROM release_metric_points WHERE platform_key='applemusic' ORDER BY captured_at").all();
  assert.equal(amRows.length, 2, '2 applemusic rows after fix');

  // Collision case: the original applemusic row's streams are preserved (UPDATE OR IGNORE skipped it).
  const collision = amRows.find(r => r.captured_at === '2026-05-01');
  assert.ok(collision, 'collision-date applemusic row present');
  assert.equal(collision.streams, 3000, 'collision: original applemusic streams preserved (not overwritten by apple)');

  // Non-collision case: the 'apple' row was successfully remapped.
  const remapped = amRows.find(r => r.captured_at === '2026-05-08');
  assert.ok(remapped, 'non-collision apple row was remapped to applemusic');
  assert.equal(remapped.streams, 4500, 'remapped row streams preserved');
});

// ── U-17: unresolved-ASIN release titles are skipped, never imported ─────────
test('U-17: amazon rows titled by bare ASIN are skipped in preview and commit', () => {
  freshDb();
  upsertAccount({ id: 'acc-asin', name: 'Asin Artist' });
  const payload = {
    platform: 'amazon',
    kind: 'streaming',
    artistRef: { id: 'x', name: 'Asin Artist' },
    capturedAt: '2026-06-09',
    period: { label: 'all_time' },
    releases: [
      { title: 'B0EARRT2C6', allTimeStreams: 0 },     // unresolved ASIN → skip
      { title: 'Real Song',  allTimeStreams: 1200 },  // legit → imports
    ],
  };
  const prev = buildSyncPreview('acc-asin', payload);
  assert.ok(prev.ok, 'preview ok');
  assert.equal(prev.preview.unresolvedSkipped, 1, 'preview counts the skipped ASIN row');
  assert.equal(prev.preview.newReleases, 1, 'only the legit row counts as new');

  const res = commitSyncImport('acc-asin', prev.token);
  assert.ok(res.ok, 'commit ok');
  assert.equal(res.detail.unresolvedSkipped, 1, 'commit surfaces the skip count');
  const db = getDb();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM releases WHERE title='B0EARRT2C6'").get().n, 0,
    'no husk release row created');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM releases WHERE title='Real Song'").get().n, 1,
    'the legit release imported');
});

// ── ATTRIBUTION (3.6): captures for OTHER artists never land here ────────────
test('attribution: payload naming a different artist is rejected whole', () => {
  freshDb();
  upsertAccount({ id: 'acc-mel', name: 'Elias Thorne' });
  const foreign = {
    platform: 'pandora', kind: 'streaming',
    artistRef: { id: 'x', name: 'Halden' },
    capturedAt: '2026-06-10', period: { label: 'all_time' },
    releases: [{ title: 'Waiting For Tonight', allTimeStreams: 3200 }],
  };
  const prev = buildSyncPreview('acc-mel', foreign);
  assert.ok(prev.error, 'preview blocks the foreign capture');
  assert.match(prev.error, /Halden/, 'error names the foreign artist');
  assert.ok(prev.attributionMismatch, 'mismatch metadata for the renderer');
  assert.equal(count('releases', 'acc-mel'), 0, 'nothing imported');
});

test('attribution: suffix variants of the SAME artist pass', () => {
  freshDb();
  upsertAccount({ id: 'acc-mel', name: 'Elias Thorne III' });
  const own = {
    platform: 'spotify', kind: 'streaming',
    artistRef: { id: 'x', name: 'Elias Thorne' },
    capturedAt: '2026-06-10', period: { label: 'all_time' },
    releases: [{ title: 'September', allTimeStreams: 5362 }],
  };
  const prev = buildSyncPreview('acc-mel', own);
  assert.ok(prev.ok, `same-artist variant must pass (got ${prev.error})`);
  const res = commitSyncImport('acc-mel', prev.token);
  assert.ok(res.ok);
  assert.equal(count('releases', 'acc-mel'), 1);
});

test('attribution: multi-artist pitching rows are filtered per row', () => {
  freshDb();
  upsertAccount({ id: 'acc-mel', name: 'Elias Thorne' });
  const mixed = {
    platform: 'submithub', kind: 'pitching',
    capturedAt: '2026-06-10', period: { label: 'all_time' },
    submissions: [
      { artist: 'Elias Thorne III', trackTitle: 'September', curatorName: 'A', status: 'accepted', datePitched: '2026-06-01' },
      { artist: 'Halden', trackTitle: 'Slow Tide', curatorName: 'B', status: 'accepted', datePitched: '2026-06-01' },
      { trackTitle: 'Untagged Row', curatorName: 'C', status: 'pending', datePitched: '2026-06-02' },
    ],
  };
  const prev = buildSyncPreview('acc-mel', mixed);
  assert.ok(prev.ok);
  assert.equal(prev.preview.otherArtistSkipped, 1, 'foreign row counted in preview');
  assert.equal(prev.preview.newPitches, 2, 'own + untagged rows previewed');

  const res = commitSyncImport('acc-mel', prev.token);
  assert.ok(res.ok);
  assert.equal(res.detail.otherArtistSkipped, 1, 'foreign row skipped at commit');
  const db = getDb();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_submissions WHERE account_id='acc-mel'").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_submissions WHERE track_title='Slow Tide'").get().n, 0,
    'the foreign artist row never landed');
  const own = db.prepare("SELECT payload_json FROM pitch_submissions WHERE track_title='September'").get();
  assert.match(own.payload_json, /Elias Thorne III/, 'artist tag persisted for auditability');
});

// ---------------------------------------------------------------------------
// SubmitHub per-song + per-artist stat stores (migration 021)
// ---------------------------------------------------------------------------

// Mirrors what the SubmitHub shaper emits: artistRef.name=null (multi-artist),
// per-row `artist` tags, plus submithubSongStats / submithubArtistStats.
function submithubStatsPayload(overrides = {}) {
  return {
    platform: 'submithub', kind: 'pitching', capturedAt: '2026-06-15',
    artistRef: { name: null },
    source_origin: 'passive',
    submissions: [
      { trackTitle: 'Amber Signal', artist: 'Elias Thorne III', curatorName: 'Pop Land', status: 'accepted', playlistName: 'Pop Land', datePitched: null, dateResolved: 'May 30, 2026' },
    ],
    submithubSongStats: [
      { slug: 'green-light', trackTitle: 'Amber Signal', artist: 'Elias Thorne III', popularityScore: 16, popularityThreshold: 20, totalCredits: 44, refundedCredits: 2, approvedCount: 2, approvalPct: 15, recipients: 13, responses: 13, shared: 1, genres: ['Synthpop', 'Indie Pop'] },
    ],
    submithubArtistStats: [
      { artistName: 'Elias Thorne III', songs: 7, approved: 5, approvalPct: 15, spentPremium: 98, spentStandard: 4 },
    ],
    ...overrides,
  };
}

test('submithub: per-song + per-artist stats persist (matches the shot 005/007/012 numbers)', () => {
  freshDb();
  upsertAccount({ id: 'acc-mel', name: 'Elias Thorne III' });
  const res = commitSyncImport('acc-mel', buildSyncPreview('acc-mel', submithubStatsPayload()).token);
  assert.ok(res.ok);
  assert.equal(res.detail.songStats, 1, 'one song-stat row written');
  assert.equal(res.detail.artistStats, 1, 'one artist-stat row written');

  const db = getDb();
  const song = db.prepare("SELECT * FROM pitch_song_stats WHERE account_id='acc-mel' AND slug='green-light'").get();
  assert.equal(song.popularity_score, 16);       // shot 007
  assert.equal(song.popularity_threshold, 20);
  assert.equal(song.total_credits, 44);          // shot 005
  assert.equal(song.refunded_credits, 2);
  assert.equal(song.approval_pct, 15);
  assert.equal(song.recipients, 13);
  assert.equal(song.artist_name, 'Elias Thorne III');
  assert.match(song.genres_json, /Synthpop/);

  const artist = db.prepare("SELECT * FROM pitch_artist_stats WHERE account_id='acc-mel' AND artist_name='Elias Thorne III'").get();
  assert.equal(artist.songs_count, 7);           // shot 012
  assert.equal(artist.spent_premium, 98);
  assert.equal(artist.spent_standard, 4);
});

test('submithub: re-importing identical stats is idempotent (no duplicate rows)', () => {
  freshDb();
  upsertAccount({ id: 'acc-mel', name: 'Elias Thorne III' });
  commitSyncImport('acc-mel', buildSyncPreview('acc-mel', submithubStatsPayload()).token);
  const prev2 = buildSyncPreview('acc-mel', submithubStatsPayload());
  assert.equal(prev2.token, null, 'identical payload → ledger hash hit → no token');
  const db = getDb();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_song_stats WHERE account_id='acc-mel'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_artist_stats WHERE account_id='acc-mel'").get().n, 1);
});

test('submithub: a later partial capture never clobbers earlier facts with NULL (COALESCE merge)', () => {
  freshDb();
  upsertAccount({ id: 'acc-mel', name: 'Elias Thorne III' });
  commitSyncImport('acc-mel', buildSyncPreview('acc-mel', submithubStatsPayload()).token);

  // Second capture: the user only opened the Results tab (popularity changed),
  // so credits/genres are absent. They must survive, popularity must update.
  const partial = submithubStatsPayload({
    capturedAt: '2026-06-16',
    submithubSongStats: [{ slug: 'green-light', artist: 'Elias Thorne III', popularityScore: 18 }],
    submithubArtistStats: [],
  });
  const res = commitSyncImport('acc-mel', buildSyncPreview('acc-mel', partial).token);
  assert.ok(res.ok);

  const db = getDb();
  const song = db.prepare("SELECT * FROM pitch_song_stats WHERE account_id='acc-mel' AND slug='green-light'").get();
  assert.equal(song.popularity_score, 18, 'popularity updated by the newer capture');
  assert.equal(song.total_credits, 44, 'earlier credits NOT nulled out');
  assert.match(song.genres_json, /Synthpop/, 'earlier genres NOT wiped');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_song_stats WHERE account_id='acc-mel'").get().n, 1, 'still one row');
});

test('submithub: foreign-artist song + artist stats are skipped (multi-artist isolation)', () => {
  freshDb();
  upsertAccount({ id: 'acc-mel', name: 'Elias Thorne III' });
  const mixed = submithubStatsPayload({
    submithubSongStats: [
      { slug: 'green-light', trackTitle: 'Amber Signal', artist: 'Elias Thorne III', popularityScore: 16 },
      { slug: 'delia-tune', trackTitle: 'Delia Tune', artist: 'Delia Marsh', popularityScore: 9 },
    ],
    submithubArtistStats: [
      { artistName: 'Elias Thorne III', songs: 7, spentPremium: 98 },
      { artistName: 'Delia Marsh', songs: 18, spentPremium: 62 },
    ],
  });
  const res = commitSyncImport('acc-mel', buildSyncPreview('acc-mel', mixed).token);
  assert.ok(res.ok);
  assert.equal(res.detail.songStats, 1, 'only Elias song-stat landed');
  assert.equal(res.detail.songStatsSkipped, 1, 'Delia song-stat skipped');
  assert.equal(res.detail.artistStats, 1, 'only Elias artist-stat landed');
  assert.equal(res.detail.artistStatsSkipped, 1, 'Delia artist-stat skipped');

  const db = getDb();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_song_stats WHERE slug='delia-tune'").get().n, 0,
    'Delia song never landed under Elias');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_artist_stats WHERE artist_name='Delia Marsh'").get().n, 0,
    'Delia roll-up never landed under Elias');
});

// ---------------------------------------------------------------------------
// Apple per-song geo (migration 024 release_geo)
// ---------------------------------------------------------------------------

// Base Apple payload with per-song geo for 'Paper Lanterns' (adamId 2677178824).
// Includes artist-level geo (payload.geo.countries) to also verify the split.
const APPLE_SONG_GEO = {
  platform: 'apple',
  kind: 'streaming',
  capturedAt: '2026-06-14',
  releases: [
    { title: 'Paper Lanterns', adamId: '2677178824', releaseType: 'single', releaseDate: '2026-01-10',
      allTimeStreams: 1200, signals: {} },
  ],
  // Artist-level geo (lands in audience_geo with platform_key='apple')
  geo: {
    countries: [
      { code: 'US', name: 'United States', listeners: 900 },
    ],
  },
  // Per-song geo (lands in release_geo with platform_key='applemusic')
  releaseGeo: {
    byAdamId: {
      '2677178824': {
        l28: {
          countries: [
            { code: 'US', name: 'United States', listeners: 584, avgDailyListeners: 16 },
          ],
          cities: [
            { name: 'Omaha', country: null, listeners: 163 },
          ],
        },
      },
    },
    titles: {
      '2677178824': 'Paper Lanterns',
    },
  },
};

test('apple song geo: release minted with adamIds in payload_json', () => {
  freshDb();
  upsertAccount({ id: 'acc-apple', name: 'Test Artist' });

  const prev = buildSyncPreview('acc-apple', APPLE_SONG_GEO);
  assert.ok(prev.ok && prev.token, `preview ok: ${prev.error}`);

  const res = commitSyncImport('acc-apple', prev.token);
  assert.ok(res.ok, `commit ok: ${JSON.stringify(res.errors)}`);

  // Release must exist with adamIds in payload_json
  const db = getDb();
  const rel = db.prepare("SELECT id, payload_json FROM releases WHERE account_id=? AND title='Paper Lanterns'").get('acc-apple');
  assert.ok(rel, 'release row created');
  const payload = JSON.parse(rel.payload_json);
  assert.ok(Array.isArray(payload.adamIds), 'adamIds array present in payload_json');
  assert.ok(payload.adamIds.includes('2677178824'), 'adamId 2677178824 stored in adamIds');
});

test('apple song geo: release_geo rows written under platform_key=applemusic with active_listeners from avgDailyListeners', () => {
  freshDb();
  upsertAccount({ id: 'acc-apple', name: 'Test Artist' });

  const prev = buildSyncPreview('acc-apple', APPLE_SONG_GEO);
  assert.ok(prev.ok && prev.token, `preview ok: ${prev.error}`);

  const res = commitSyncImport('acc-apple', prev.token);
  assert.ok(res.ok, 'commit ok');

  const db = getDb();

  // Must have 2 release_geo rows (1 country + 1 city)
  const rgRows = db.prepare("SELECT * FROM release_geo WHERE account_id=?").all('acc-apple');
  assert.equal(rgRows.length, 2, '2 release_geo rows (1 country + 1 city)');

  // All rows must use platform_key='applemusic'
  for (const row of rgRows) {
    assert.equal(row.platform_key, 'applemusic', `release_geo platform_key must be 'applemusic', got '${row.platform_key}'`);
  }

  // US country row: active_listeners = 16 (from avgDailyListeners)
  const usRow = rgRows.find(r => r.scope === 'country' && r.code === 'US');
  assert.ok(usRow, 'US country row present in release_geo');
  assert.equal(usRow.listeners, 584, 'US listeners stored correctly');
  assert.equal(usRow.active_listeners, 16, 'US active_listeners = avgDailyListeners (16)');

  // Omaha city row: code='' (null country → normalized to '')
  const omahaRow = rgRows.find(r => r.scope === 'city' && r.name === 'Omaha');
  assert.ok(omahaRow, 'Omaha city row present in release_geo');
  assert.equal(omahaRow.code, '', 'null country code normalized to empty string');

  // detail.releaseGeo counter reflects the 2 rows
  assert.equal(res.detail.releaseGeo, 2, 'detail.releaseGeo = 2');
});

test('apple song geo: idempotency — second commit is a no-op via hash ledger', () => {
  freshDb();
  upsertAccount({ id: 'acc-apple', name: 'Test Artist' });

  // First import
  const prev1 = buildSyncPreview('acc-apple', APPLE_SONG_GEO);
  assert.ok(prev1.ok && prev1.token, 'first preview ok');
  const res1 = commitSyncImport('acc-apple', prev1.token);
  assert.ok(res1.ok, 'first commit ok');

  const db = getDb();
  const countBefore = db.prepare('SELECT COUNT(*) AS n FROM release_geo WHERE account_id=?').get('acc-apple').n;
  assert.equal(countBefore, 2, '2 rows after first import');

  // Second import: identical payload → alreadyImported:true, no token
  const prev2 = buildSyncPreview('acc-apple', APPLE_SONG_GEO);
  assert.equal(prev2.token, null, 'second preview: no token (already imported)');
  assert.equal(prev2.preview.alreadyImported, true, 'alreadyImported flag set');

  // commitSyncImport with null token is a no-op
  commitSyncImport('acc-apple', prev2.token);

  const countAfter = db.prepare('SELECT COUNT(*) AS n FROM release_geo WHERE account_id=?').get('acc-apple').n;
  assert.equal(countAfter, countBefore, 'release_geo row count unchanged after second commit');
});

test('apple song geo: unresolved adamId increments songGeoUnresolved, no orphan rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-apple', name: 'Test Artist' });

  // Payload with an adamId that matches no release and has no titles entry
  const payloadWithUnresolved = {
    platform: 'apple',
    kind: 'streaming',
    capturedAt: '2026-06-14',
    releases: [
      { title: 'Paper Lanterns', adamId: '2677178824', allTimeStreams: 1200, signals: {} },
    ],
    releaseGeo: {
      byAdamId: {
        // This adamId has no matching release (different from 2677178824) and no titles entry
        '9999999999': {
          l28: {
            countries: [
              { code: 'CA', name: 'Canada', listeners: 100 },
            ],
          },
        },
      },
      titles: {
        // No entry for 9999999999 — unresolvable
      },
    },
  };

  const prev = buildSyncPreview('acc-apple', payloadWithUnresolved);
  assert.ok(prev.ok && prev.token, `preview ok: ${prev.error}`);

  const res = commitSyncImport('acc-apple', prev.token);
  assert.ok(res.ok, 'commit ok');

  // songGeoUnresolved must be incremented
  assert.equal(res.detail.songGeoUnresolved, 1, 'detail.songGeoUnresolved = 1 for the unresolved adamId');

  // No orphan release_geo rows should exist
  const db = getDb();
  const orphanCount = db.prepare("SELECT COUNT(*) AS n FROM release_geo WHERE account_id=?").get('acc-apple').n;
  assert.equal(orphanCount, 0, 'zero release_geo rows for unresolved adamId');
});

test('apple song geo: split intact — audience_geo keeps platform_key=apple, release_geo uses applemusic', () => {
  freshDb();
  upsertAccount({ id: 'acc-apple', name: 'Test Artist' });

  const prev = buildSyncPreview('acc-apple', APPLE_SONG_GEO);
  assert.ok(prev.ok && prev.token, `preview ok: ${prev.error}`);

  const res = commitSyncImport('acc-apple', prev.token);
  assert.ok(res.ok, 'commit ok');

  const db = getDb();

  // Artist-level audience_geo: platform_key must be 'apple' (raw platform from payload)
  const audienceGeoRows = db.prepare(
    "SELECT platform_key FROM audience_geo WHERE account_id=?"
  ).all('acc-apple');
  assert.ok(audienceGeoRows.length > 0, 'audience_geo rows exist');
  for (const row of audienceGeoRows) {
    assert.equal(row.platform_key, 'apple', `audience_geo platform_key must be 'apple', got '${row.platform_key}'`);
  }

  // Release-scoped release_geo: platform_key must be 'applemusic'
  const releaseGeoRows = db.prepare(
    "SELECT platform_key FROM release_geo WHERE account_id=?"
  ).all('acc-apple');
  assert.ok(releaseGeoRows.length > 0, 'release_geo rows exist');
  for (const row of releaseGeoRows) {
    assert.equal(row.platform_key, 'applemusic', `release_geo platform_key must be 'applemusic', got '${row.platform_key}'`);
  }
});

// ---------------------------------------------------------------------------
// S9 B4 micro-fix — super listeners on the LIVE ingest path.
//
// The Spotify shaper computes `account.superListeners` (capture/shapers/spotify.js
// buildPayload ← parsers._parseSegmentsJson), but sync-import previously dropped it
// when assembling the daily_snapshots row, so payload_json.super_listeners was only
// ever written by the CSV import path. The super-listeners read model reads exactly
// that key, so every live capture was invisible to it.
//
// Pinned here: a shaper payload carrying superListeners lands in the persisted
// snapshot payload, and a payload WITHOUT it stays absent — never a fabricated 0
// (a missing day is a GAP, H-2/H-3).
// ---------------------------------------------------------------------------

function _snapshotPayload(accountId) {
  const row = getDb().prepare(
    'SELECT payload_json FROM daily_snapshots WHERE account_id=? ORDER BY id DESC LIMIT 1'
  ).get(accountId);
  assert.ok(row, 'a daily_snapshots row was written');
  return JSON.parse(row.payload_json);
}

test('S9 B4: shaper superListeners lands in daily_snapshots payload_json.super_listeners', () => {
  freshDb();
  upsertAccount({ id: 'acc-sl', name: 'Elias Thorne III' });

  const payload = JSON.parse(JSON.stringify(STREAMING));
  payload.account.superListeners = 45;

  const prev = buildSyncPreview('acc-sl', payload);
  assert.ok(prev.ok, `preview ok: ${prev.error}`);
  const res = commitSyncImport('acc-sl', prev.token);
  assert.ok(res.ok, `commit ok: ${JSON.stringify(res.errors)}`);

  assert.equal(_snapshotPayload('acc-sl').super_listeners, 45,
    'the already-computed superListeners value is threaded into the persisted payload');
});

test('S9 B4: an absent superListeners stays absent — never a fabricated 0', () => {
  freshDb();
  upsertAccount({ id: 'acc-sl2', name: 'Elias Thorne III' });

  // STREAMING's account block has no superListeners at all.
  const payload = JSON.parse(JSON.stringify(STREAMING));
  assert.equal(payload.account.superListeners, undefined, 'fixture carries no super listeners');

  const prev = buildSyncPreview('acc-sl2', payload);
  assert.ok(prev.ok, `preview ok: ${prev.error}`);
  const res = commitSyncImport('acc-sl2', prev.token);
  assert.ok(res.ok, `commit ok: ${JSON.stringify(res.errors)}`);

  const stored = _snapshotPayload('acc-sl2');
  assert.equal(stored.super_listeners, null,
    'absence persists as null (the read model treats null as a GAP), not as 0');
  assert.notEqual(stored.super_listeners, 0, 'absence must never become a zero reading');
});

// ---------------------------------------------------------------------------
// CAP-1 — the payload's own period.label (which window the account-level
// scalars above were read from) used to be computed by buildSyncPreview and
// then simply never written into the daily_snapshots row it produced — once
// mirrored into SQLite there was no way to tell whether a stored
// streams/monthly_listeners figure came from a 7-day, 28-day, or lifetime
// window. Pinned here the same way S9 B4 pins super_listeners.
// ---------------------------------------------------------------------------

test('CAP-1: payload period.label is threaded into daily_snapshots payload_json.window_label', () => {
  freshDb();
  upsertAccount({ id: 'acc-win1', name: 'Elias Thorne III' });

  const payload = JSON.parse(JSON.stringify(STREAMING));
  payload.period = { label: 'last_7_days' };

  const prev = buildSyncPreview('acc-win1', payload);
  assert.ok(prev.ok, `preview ok: ${prev.error}`);
  const res = commitSyncImport('acc-win1', prev.token);
  assert.ok(res.ok, `commit ok: ${JSON.stringify(res.errors)}`);

  assert.equal(_snapshotPayload('acc-win1').window_label, 'last_7_days',
    'the window the account scalars were read from is now recoverable from the stored snapshot');
});

test('CAP-1: a different period.label on the same account produces a distinguishable window_label', () => {
  freshDb();
  upsertAccount({ id: 'acc-win2', name: 'Elias Thorne III' });

  const payload = JSON.parse(JSON.stringify(STREAMING));
  payload.period = { label: 'lifetime' };

  const prev = buildSyncPreview('acc-win2', payload);
  assert.ok(prev.ok, `preview ok: ${prev.error}`);
  const res = commitSyncImport('acc-win2', prev.token);
  assert.ok(res.ok, `commit ok: ${JSON.stringify(res.errors)}`);

  assert.equal(_snapshotPayload('acc-win2').window_label, 'lifetime');
});

test('S9 B4: the persisted super_listeners is readable by the super-listeners read model', () => {
  freshDb();
  upsertAccount({ id: 'acc-sl3', name: 'Elias Thorne III' });

  const payload = JSON.parse(JSON.stringify(STREAMING));
  payload.account.superListeners = 61;

  const prev = buildSyncPreview('acc-sl3', payload);
  assert.ok(prev.ok, `preview ok: ${prev.error}`);
  assert.ok(commitSyncImport('acc-sl3', prev.token).ok, 'commit ok');

  const { loadSpotifySuperListeners } = require('../electron/v2/read-models/spotify-super-listeners-read-model');
  const vm = loadSpotifySuperListeners('acc-sl3');
  assert.ok(vm && Array.isArray(vm.points), 'read model returned a VM with points');
  const point = vm.points.find(p => p.value === 61);
  assert.ok(point, `live-path super listeners are visible to the read model (got ${JSON.stringify(vm.points)})`);
});
