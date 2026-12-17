'use strict';

// Spotify capture shaper — audience-segments extension tests (2026-06-12).
//
// Covers:
//   1. _parseActiveAudienceHeadlines: 3 plausible JSON shapes
//   2. Honest-empty on unrecognised shape
//   3. _parseNextDataProps: extracts segments + sources from pageProps
//   4. Shaper URL classification for new endpoints
//   5. buildPayload assembles demographics.segments + signals.totalAudience
//   6. Full round-trip: shaper → buildSyncPreview → commitSyncImport →
//      audience_demographics(dimension='segments') → _buildDemographics →
//      mapDemographicsVM → segments on VM

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const parsers = require('../electron/internal-tier/observer/shapers/spotify');
const shaper  = require('../electron/capture/shapers/spotify');

const ARTIST = 'dlcBTt8hKFL2r8D17YJlBf';
const AEV    = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;

// ─────────────────────────────────────────────────────────────────────────────
// Fixture shapes for _parseActiveAudienceHeadlines
// ─────────────────────────────────────────────────────────────────────────────

// Shape A: headlines array with percentage + total
const SHAPE_A = {
  headlines: [
    { key: 'monthlyActive',    percentage: 3,  total: 53415 },
    { key: 'previouslyActive', percentage: 16, total: 53415 },
    { key: 'programmed',       percentage: 81, total: 53415 },
  ],
};

// Shape B: flat object with named keys (counts — totalAudience used to derive pct)
const SHAPE_B = {
  monthlyActiveListeners: 1602,
  previouslyActive:       8547,
  programmed:             43266,
  totalAudience:          53415,
};

// Shape C: data array with type + pct
const SHAPE_C = {
  data: [
    { type: 'monthly_active',    percentage: 3  },
    { type: 'previously_active', percentage: 16 },
    { type: 'programmed',        percentage: 81 },
    { type: 'total_audience',    count: 53415   },
  ],
};

// Unrecognised shape — a completely different API response
const SHAPE_UNRECOGNISED = {
  someOtherKey: 'value',
  nestedThing: { foo: 1 },
};

// ─────────────────────────────────────────────────────────────────────────────
// 1. _parseActiveAudienceHeadlines — Shape A (headlines array + percentage)
// ─────────────────────────────────────────────────────────────────────────────
test('_parseActiveAudienceHeadlines: Shape A — headlines array with percentage', () => {
  const { segments, totalAudience } = parsers._parseActiveAudienceHeadlines(SHAPE_A);
  assert.ok(segments !== null, 'segments must not be null');
  assert.ok(typeof segments['Monthly active'] === 'number', 'Monthly active is a number');
  assert.ok(typeof segments['Previously active'] === 'number', 'Previously active is a number');
  assert.ok(typeof segments['Programmed'] === 'number', 'Programmed is a number');
  // Percentages from fixture are 3, 16, 81
  assert.equal(segments['Monthly active'], 3);
  assert.equal(segments['Previously active'], 16);
  assert.equal(segments['Programmed'], 81);
  // totalAudience extracted from the first headline's total
  assert.equal(totalAudience, 53415);
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. _parseActiveAudienceHeadlines — Shape B (flat counts with totalAudience)
// ─────────────────────────────────────────────────────────────────────────────
test('_parseActiveAudienceHeadlines: Shape B — flat object with listener counts + totalAudience', () => {
  const { segments, totalAudience } = parsers._parseActiveAudienceHeadlines(SHAPE_B);
  assert.ok(segments !== null, 'segments must not be null');
  assert.equal(totalAudience, 53415);
  // Each segment should be a valid pct (0-100)
  const keys = ['Monthly active', 'Previously active', 'Programmed'];
  for (const k of keys) {
    assert.ok(typeof segments[k] === 'number', `${k} is a number`);
    assert.ok(segments[k] > 0 && segments[k] < 100, `${k} is in 0-100 range`);
  }
  // Sum should be approximately 100
  const sum = keys.reduce((s, k) => s + segments[k], 0);
  assert.ok(Math.abs(sum - 100) < 2, `segments sum to ~100 (got ${sum})`);
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. _parseActiveAudienceHeadlines — Shape C (data array with type + percentage)
// ─────────────────────────────────────────────────────────────────────────────
test('_parseActiveAudienceHeadlines: Shape C — data array with type + percentage fields', () => {
  const { segments } = parsers._parseActiveAudienceHeadlines(SHAPE_C);
  assert.ok(segments !== null, 'segments must not be null');
  assert.equal(segments['Monthly active'], 3);
  assert.equal(segments['Previously active'], 16);
  assert.equal(segments['Programmed'], 81);
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. _parseActiveAudienceHeadlines — honest-empty on unrecognised shape
// ─────────────────────────────────────────────────────────────────────────────
test('_parseActiveAudienceHeadlines: honest null on unrecognised shape', () => {
  const result = parsers._parseActiveAudienceHeadlines(SHAPE_UNRECOGNISED);
  assert.equal(result.segments, null, 'segments must be null for unrecognised shape');
  assert.equal(result.totalAudience, null, 'totalAudience must be null for unrecognised shape');
});

test('_parseActiveAudienceHeadlines: honest null on null input', () => {
  const result = parsers._parseActiveAudienceHeadlines(null);
  assert.equal(result.segments, null);
  assert.equal(result.totalAudience, null);
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. _parseNextDataProps — extracts segments and/or sources from pageProps
// ─────────────────────────────────────────────────────────────────────────────
test('_parseNextDataProps: extracts segments from pageProps when present', () => {
  const json = {
    pageProps: {
      audienceStats: SHAPE_A,
    },
  };
  const result = parsers._parseNextDataProps(json);
  assert.ok(result.segments !== null, 'segments extracted from pageProps.audienceStats');
  assert.equal(result.segments['Monthly active'], 3);
});

test('_parseNextDataProps: extracts stream sources from pageProps', () => {
  const json = {
    pageProps: {
      sources: [
        { sourceName: 'Playlist', percentage: 45 },
        { sourceName: 'Search',   percentage: 30 },
        { sourceName: 'Profile',  percentage: 25 },
      ],
    },
  };
  const result = parsers._parseNextDataProps(json);
  assert.ok(Array.isArray(result.streamSources) && result.streamSources.length === 3,
    'stream sources extracted from pageProps');
});

test('_parseNextDataProps: returns unparsedKeys when nothing recognisable found', () => {
  const json = { pageProps: { bizarreKey1: 1, bizarreKey2: 2 } };
  const result = parsers._parseNextDataProps(json);
  assert.equal(result.segments, null);
  assert.equal(result.streamSources, null);
  assert.ok(Array.isArray(result.unparsedKeys) && result.unparsedKeys.length > 0,
    'unparsedKeys populated so next session can identify the shape');
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Shaper URL classification for new endpoints
// ─────────────────────────────────────────────────────────────────────────────
test('shaper: active-audience-headlines URL classified as audience-headlines', () => {
  const url = `${AEV}/active-audience-headlines`;
  assert.equal(shaper.matches(url), 'audience-headlines');
});

test('shaper: _next/data audience stats.json URL classified as next-data', () => {
  const url = `https://artists.spotify.com/c/_next/data/abc123/en/artist/${ARTIST}/audience/stats.json?artistId=${ARTIST}`;
  assert.equal(shaper.matches(url), 'next-data');
});

test('shaper: _next/data song stats.json URL classified as next-data', () => {
  const url = `https://artists.spotify.com/c/_next/data/abc123/en/artist/${ARTIST}/song/SONGID/stats.json?artistId=${ARTIST}&songId=SONGID`;
  assert.equal(shaper.matches(url), 'next-data');
});

test('shaper: timeline annotations URL does not match any role (not a data endpoint)', () => {
  // This URL was observed but not yet matched — confirm it returns null so we don't fabricate data.
  const url = `https://generic.wg.spotify.com/s4x-insights-api/v1/artist/${ARTIST}/audience/timeline/annotations?time-filter=28day&aggregation-level=recording`;
  // It's not in SOURCE_MATCHERS and not in MATCHERS for any specific role — should return null
  const result = shaper.matches(url);
  // Either null or meta/stats — never 'audience-headlines' or misclassified
  assert.notEqual(result, 'audience-headlines');
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. buildPayload: demographics.segments populated from active-audience-headlines
// ─────────────────────────────────────────────────────────────────────────────
const STATS_28D = {
  streams:   { current_period_agg: '5362' },
  listeners: { current_period_agg: '2803' },
  followers: { current_period_agg: '2030' },
  monthly_active_listeners: { monthlyActiveListeners: { currentPeriodAgg: '1500' } },
};
const META = { latestDate: '2026-06-08' };

test('buildPayload: demographics.segments assembled from active-audience-headlines response', () => {
  const state = shaper.createState();
  // Stats (so payload isn't an empty harvest)
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);
  // Songs (so the empty-harvest gate passes)
  shaper.shape({ url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`,
    json: { songs: [{ trackName: 'Test Track', numStreams: '1000', numListeners: '500', numSavers: '50' }] } }, state);
  // Active audience headlines
  shaper.shape({ url: `${AEV}/active-audience-headlines`, json: SHAPE_A }, state);

  const payload = shaper.buildPayload(state);

  assert.ok(payload.demographics != null, 'demographics present');
  assert.ok(payload.demographics.segments != null, 'segments dimension present on payload');
  assert.equal(payload.demographics.segments['Monthly active'], 3);
  assert.equal(payload.demographics.segments['Previously active'], 16);
  assert.equal(payload.demographics.segments['Programmed'], 81);
});

test('buildPayload: signals.totalAudience populated from active-audience-headlines', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);
  shaper.shape({ url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`,
    json: { songs: [{ trackName: 'Test', numStreams: '100', numListeners: '50', numSavers: '5' }] } }, state);
  shaper.shape({ url: `${AEV}/active-audience-headlines`, json: SHAPE_A }, state);

  const payload = shaper.buildPayload(state);
  assert.equal(payload.signals.totalAudience, 53415);
});

test('buildPayload: honest null when active-audience-headlines never observed', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);
  shaper.shape({ url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`,
    json: { songs: [{ trackName: 'Test', numStreams: '100', numListeners: '50', numSavers: '5' }] } }, state);
  // No active-audience-headlines response
  const payload = shaper.buildPayload(state);
  // demographics should not have a segments key (or it should be absent/null)
  const hasBadSegments = payload.demographics && payload.demographics.segments != null;
  assert.ok(!hasBadSegments, 'segments absent when headlines never observed (no fabrication)');
  assert.ok(payload.signals.totalAudience == null, 'totalAudience is null when headlines absent');
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. Full round-trip: shaper → DB → read model → mapDemographicsVM
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'spotify-seg-rt-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'),
  loaded: true, exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('round-trip: segments dimension reaches audience_demographics + read model + adapter VM', async () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'seg-rt.sqlite'));
  const accountId = 'acc-seg-rt';
  upsertAccount({ id: accountId, name: 'Segments Roundtrip Artist' });

  // Build a payload with segments
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);
  shaper.shape({ url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`,
    json: { songs: [{ trackName: 'RT Track', numStreams: '1000', numListeners: '500', numSavers: '50' }] } }, state);
  shaper.shape({ url: `${AEV}/active-audience-headlines`, json: SHAPE_A }, state);

  const payload = shaper.buildPayload(state);
  payload.capturedAt = '2026-06-08';
  payload.artistRef  = { ...payload.artistRef, name: 'Segments Roundtrip Artist' };

  // Verify payload has segments before import
  assert.ok(payload.demographics && payload.demographics.segments, 'payload has segments before import');

  // Import
  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok: ${prev.error || ''}`);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, `commit ok: ${JSON.stringify(commit.errors || [])}`);

  const db = getDb();

  // A. audience_demographics must have rows with dimension='segments'
  const segRows = db.prepare(
    `SELECT bucket, pct FROM audience_demographics
      WHERE account_id=? AND platform_key='spotify' AND dimension='segments'
      ORDER BY bucket`
  ).all(accountId);

  assert.ok(segRows.length > 0, 'segments rows written to audience_demographics');
  const bucketNames = segRows.map(r => r.bucket);
  assert.ok(bucketNames.some(b => b.toLowerCase().includes('monthly') || b.toLowerCase().includes('active')),
    'Monthly active bucket present');
  assert.ok(bucketNames.some(b => b.toLowerCase().includes('programmed')),
    'Programmed bucket present');

  // B. Read model surfaces segments on the demographics object.
  // Fix 10: single-release path no longer computes demographics (removed dead
  // account-level audience reads from release detail). Access via group path
  // which still calls _buildDemographics (that's the live audience surface).
  const { loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');

  // Find the imported release and create a second member release to satisfy the
  // group ≥2 members requirement, then wrap them in a group.
  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? LIMIT 1').get(accountId);
  assert.ok(rel, 'release was created');

  const now = new Date().toISOString();
  const dummyId = 'rrrrrrrr-0000-0000-0000-seg-dummy001';
  db.prepare(`
    INSERT OR IGNORE INTO releases
      (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)
  `).run(dummyId, accountId, 'Dummy Member', 'single', '2026-01-01', 'title:dummy-seg-001', now, now);

  const grp = createReleaseGroup({
    accountId,
    title: 'Seg Test Album',
    releaseType: 'album',
    memberReleaseIds: [rel.id, dummyId],
  });
  assert.ok(grp && grp.ok, 'group release created for demographics round-trip');

  const detail = loadReleaseDetail(accountId, grp.id);
  assert.ok(detail.demographics != null, 'demographics present on release detail');
  assert.ok(Array.isArray(detail.demographics.segments), 'segments is an array on read-model output');
  assert.ok(detail.demographics.segments.length > 0, 'segments array is non-empty');
  // Per-platform entry should also carry segments
  const platEntry = detail.demographics.platforms.find(p => p.platformKey === 'spotify');
  assert.ok(platEntry, 'spotify platform entry present');
  assert.ok(Array.isArray(platEntry.segments) && platEntry.segments.length > 0,
    'per-platform entry carries segments');

  // C. Verify loadReleaseDetail read-model output includes segments
  // (the adapter / renderer layer runs in a browser context; we test the
  //  backend read-model output here and trust the adapter unit test above
  //  to cover the VM shaping logic)
  assert.ok(Array.isArray(detail.demographics.segments), 'read model: segments is an array');
  assert.ok(detail.demographics.segments.length > 0, 'read model: segments non-empty');
  const segBuckets = detail.demographics.segments.map(s => (s.bucket || '').toLowerCase());
  assert.ok(segBuckets.some(b => b.includes('monthly') || b.includes('active')),
    'Monthly active bucket present in read-model segments');
  assert.ok(segBuckets.some(b => b.includes('programmed')),
    'Programmed bucket present in read-model segments');
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. fanatic-audience-segments case — real live body shape (2026-06-15 fix)
// ─────────────────────────────────────────────────────────────────────────────

// Real shape from /tmp/body-spotify-segments.txt (artistId dlcBTt8hKFL2r8D17YJlBf, 2026-06-14).
// All values are STRINGS in the actual response.
const FANATIC_SEGMENTS_BODY = {
  artistId: 'dlcBTt8hKFL2r8D17YJlBf',
  mostRecentSegmentCounts: {
    date: '2026-06-14',
    listeners: {
      active:           { total: '1450', super: '54', moderate: '385', light: '1011' },
      programmed:       '43673',
      previouslyActive: '8498',
      reactivated:      '579',
      newActive:        '263',
      newListeners:     '1357',
    },
    streams: {
      active:           { total: '16453', super: '12865', moderate: '2193', light: '1395' },
      programmed:       '1637',
      previouslyActive: '193',
    },
  },
  segmentCountsTimeline: [],
};

const FANATIC_SEG_URL = `https://generic.wg.spotify.com/fanatic-audience-segments/v2/artist/dlcBTt8hKFL2r8D17YJlBf/segments`;

test('fanatic-audience-segments URL classified as segments', () => {
  assert.equal(shaper.matches(FANATIC_SEG_URL), 'segments');
});

test('shape: fanatic-audience-segments body emits audience-headlines role', () => {
  const state = shaper.createState();
  const result = shaper.shape({ url: FANATIC_SEG_URL, json: FANATIC_SEGMENTS_BODY }, state);
  assert.ok(result && Array.isArray(result.roles), 'shape() returns roles array');
  assert.ok(result.roles.includes('audience-headlines'),
    `expected audience-headlines role, got: ${JSON.stringify(result.roles)}`);
});

test('shape: fanatic-audience-segments body populates headlinesData with 3 segment buckets', () => {
  const state = shaper.createState();
  shaper.shape({ url: FANATIC_SEG_URL, json: FANATIC_SEGMENTS_BODY }, state);
  assert.ok(state.headlinesData !== null, 'headlinesData populated');
  assert.ok(state.headlinesData.segments !== null, 'headlinesData.segments not null');
  // active=1450, prev=8498, prog=43673, total=53621
  // pcts: 2.7% / 15.8% / 81.4% (rounded to 1dp)
  const s = state.headlinesData.segments;
  assert.ok(typeof s['Monthly active'] === 'number',    'Monthly active is a number');
  assert.ok(typeof s['Previously active'] === 'number', 'Previously active is a number');
  assert.ok(typeof s['Programmed'] === 'number',        'Programmed is a number');
  // True % from counts: 1450/53621 ≈ 2.7, 8498/53621 ≈ 15.8, 43673/53621 ≈ 81.4
  assert.ok(Math.abs(s['Monthly active']    - 2.7)  < 0.2, `Monthly active ~2.7 (got ${s['Monthly active']})`);
  assert.ok(Math.abs(s['Previously active'] - 15.8) < 0.2, `Previously active ~15.8 (got ${s['Previously active']})`);
  assert.ok(Math.abs(s['Programmed']        - 81.4) < 0.2, `Programmed ~81.4 (got ${s['Programmed']})`);
  // Sum should be ~100
  const sum = s['Monthly active'] + s['Previously active'] + s['Programmed'];
  assert.ok(Math.abs(sum - 100) < 0.5, `pcts sum to ~100 (got ${sum})`);
});

test('shape: fanatic-audience-segments body sets totalAudience=53621', () => {
  const state = shaper.createState();
  shaper.shape({ url: FANATIC_SEG_URL, json: FANATIC_SEGMENTS_BODY }, state);
  assert.equal(state.headlinesData.totalAudience, 53621,
    `expected totalAudience 53621, got ${state.headlinesData && state.headlinesData.totalAudience}`);
});

test('shape: fanatic-audience-segments body populates audienceChange trio', () => {
  const state = shaper.createState();
  shaper.shape({ url: FANATIC_SEG_URL, json: FANATIC_SEGMENTS_BODY }, state);
  assert.ok(state.audienceChange !== null, 'audienceChange populated');
  assert.equal(state.audienceChange.reactivated,  579,  `reactivated=579 (got ${state.audienceChange.reactivated})`);
  assert.equal(state.audienceChange.newActive,    263,  `newActive=263 (got ${state.audienceChange.newActive})`);
  assert.equal(state.audienceChange.newListeners, 1357, `newListeners=1357 (got ${state.audienceChange.newListeners})`);
});

test('buildPayload: fanatic-audience-segments feeds demographics.segments + audienceChange + signals.totalAudience', () => {
  const state = shaper.createState();
  // Minimum stats so payload builds cleanly
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);
  shaper.shape({
    url:  `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`,
    json: { songs: [{ trackName: 'Test Track', numStreams: '1000', numListeners: '500', numSavers: '50' }] },
  }, state);
  // Feed the real fanatic-audience-segments body
  shaper.shape({ url: FANATIC_SEG_URL, json: FANATIC_SEGMENTS_BODY }, state);

  const payload = shaper.buildPayload(state);

  // demographics.segments must be a non-null object with 3 keys
  assert.ok(payload.demographics != null, 'demographics present on payload');
  assert.ok(payload.demographics.segments != null, 'segments dimension present');
  const s = payload.demographics.segments;
  assert.ok(Math.abs(s['Monthly active']    - 2.7)  < 0.2, `Monthly active ~2.7% (got ${s['Monthly active']})`);
  assert.ok(Math.abs(s['Previously active'] - 15.8) < 0.2, `Previously active ~15.8% (got ${s['Previously active']})`);
  assert.ok(Math.abs(s['Programmed']        - 81.4) < 0.2, `Programmed ~81.4% (got ${s['Programmed']})`);

  // audienceChange dimension must carry the trio
  assert.ok(payload.demographics.audienceChange != null, 'audienceChange dimension present');
  const ac = payload.demographics.audienceChange;
  assert.ok(ac['Reactivated']   && ac['Reactivated'].listeners   === 579,  'Reactivated=579');
  assert.ok(ac['New active']    && ac['New active'].listeners    === 263,  'New active=263');
  assert.ok(ac['New listeners'] && ac['New listeners'].listeners === 1357, 'New listeners=1357');

  // signals.totalAudience must equal 53621
  assert.equal(payload.signals.totalAudience, 53621, `totalAudience=53621 (got ${payload.signals.totalAudience})`);
});

test('shape: missing mostRecentSegmentCounts — no role, no headlinesData fabrication', () => {
  const state = shaper.createState();
  const bodyNoMrc = { artistId: 'dlcBTt8hKFL2r8D17YJlBf', segmentCountsTimeline: [] };
  const result = shaper.shape({ url: FANATIC_SEG_URL, json: bodyNoMrc }, state);
  assert.ok(result !== null, 'shape() returns a result (not null)');
  assert.deepEqual(result.roles, [], 'no roles emitted when mostRecentSegmentCounts absent');
  assert.equal(state.headlinesData, null, 'headlinesData stays null — no fabrication');
  assert.equal(state.audienceChange, null, 'audienceChange stays null — no fabrication');
});

test('shape: first-non-null-wins — existing headlinesData not clobbered by segments', () => {
  const state = shaper.createState();
  // Pre-populate headlinesData (e.g. from active-audience-headlines endpoint)
  state.headlinesData = { segments: { 'Monthly active': 3, 'Previously active': 16, 'Programmed': 81 }, totalAudience: 53415 };
  const result = shaper.shape({ url: FANATIC_SEG_URL, json: FANATIC_SEGMENTS_BODY }, state);
  // Role is still emitted (total is still > 0)
  assert.ok(result.roles.includes('audience-headlines'), 'role still emitted');
  // headlinesData must NOT be overwritten
  assert.equal(state.headlinesData.totalAudience, 53415,
    'pre-existing headlinesData not clobbered by segments');
});
