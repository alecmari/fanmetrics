'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Spotify capture round-trip:
//   shaper.shape(observed responses) → buildPayload → buildSyncPreview →
//   commitSyncImport → SQLite → sources read model → shapeDiscovery.
//
// Proves end-to-end that:
//   A. Source-of-streams percentages observed as the user browses the
//      "How listeners found this" section reach audience_sources.percentage
//      non-NULL for platform_key='spotify'.
//   B. The sources read model surfaces the correct segments.
//   C. shapeDiscovery renders a real segment card (available:true).
//
// Mirrors tests/amazon-capture-roundtrip.test.js in structure.
// ─────────────────────────────────────────────────────────────────────────────

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'spotify-roundtrip-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const { loadSources } = require('../electron/v2/read-models/sources-read-model');
const shaper = require('../electron/capture/shapers/spotify');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ARTIST  = '5VwbPHL6PkVk9LXCpQ2V9Z';
const AEV     = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;
const SRC_URL = `https://generic.wg.spotify.com/s4x-insights-api/v1/artist/${ARTIST}/stream-source`;

const STATS_28D = {
  streams:   { current_period_agg: '5362' },
  listeners: { current_period_agg: '2803' },
  followers: { current_period_agg: '2030' },
  monthly_active_listeners: { monthlyActiveListeners: { currentPeriodAgg: '1500' } },
};
const META = { latestDate: '2026-06-08' };

// Source-of-streams fixture — percentage array shape
const SOURCE_FIXTURE = {
  sources: [
    { sourceName: 'Editorial Playlist', percentage: 42.5 },
    { sourceName: 'Algorithmic',        percentage: 31.0 },
    { sourceName: 'Artist Profile',     percentage: 14.3 },
    { sourceName: 'Search',             percentage: 12.2 },
  ],
};

test('spotify round-trip: source percentages land non-NULL in audience_sources and surface through read model', async () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'roundtrip.sqlite'));
  const accountId = 'acc-spot-rt';
  upsertAccount({ id: accountId, name: 'Roundtrip Spotify Artist' });

  // ── Capture session: the user browses the "How listeners found this" section.
  // The passive observer reads along — no fetches issued. ────────────────────
  const state = shaper.createState();

  // Stats (so the payload isn't an empty harvest)
  shaper.shape({
    url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`,
    json: STATS_28D,
  }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);

  // Source-of-streams response observed when the user browses the section
  shaper.shape({ url: SRC_URL, json: SOURCE_FIXTURE }, state);

  const payload = shaper.buildPayload(state);
  payload.capturedAt = '2026-06-08';               // pin the shaper's wall-clock
  payload.artistRef  = { ...payload.artistRef, name: 'Roundtrip Spotify Artist' };

  // Verify the shaper output before committing
  assert.equal(payload.sources.streamSources.length, 4);
  for (const s of payload.sources.streamSources) {
    assert.ok(s.percentage != null, `percentage field non-null before import: ${JSON.stringify(s)}`);
  }

  // ── Import ──────────────────────────────────────────────────────────────────
  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, `commit ok (${JSON.stringify(commit.errors || [])})`);

  const db = getDb();

  // A. audience_sources.percentage must be non-NULL for platform_key='spotify'
  const srcRows = db.prepare(
    'SELECT source, percentage FROM audience_sources WHERE account_id=? AND platform_key=? ORDER BY percentage DESC'
  ).all(accountId, 'spotify');

  assert.equal(srcRows.length, 4, 'all four sources imported');
  assert.ok(srcRows.every(r => r.percentage != null),
    `all percentage values must be non-NULL; got: ${JSON.stringify(srcRows)}`);

  // Highest-share source is Editorial Playlist at 42.5 %
  assert.equal(srcRows[0].source, 'Editorial Playlist');
  assert.equal(srcRows[0].percentage, 42.5);

  // B. sources read model surfaces the segments
  const sourcesVM = loadSources(accountId);
  const spotify   = sourcesVM.platforms.find(p => p.platformKey === 'spotify');
  assert.ok(spotify, 'spotify platform present in sources read model');
  assert.equal(spotify.segments.length, 4);
  assert.equal(spotify.segments[0].pct, 42.5, 'read model surfaces the percentage');

  // C. shapeDiscovery renders a real card (available:true)
  const { shapeDiscovery } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'discography-adapter.js')
  );
  const discovery     = shapeDiscovery(sourcesVM);
  const spotDiscovery = discovery.platforms.find(p => p.platformKey === 'spotify');
  assert.ok(spotDiscovery, 'spotify discovery card present');
  assert.equal(spotDiscovery.available, true, 'discovery card is available (not the empty note)');
  assert.equal(spotDiscovery.segments[0].source, 'Editorial Playlist');
  assert.equal(spotDiscovery.segments[0].pct, 42.5, 'true pct preserved alongside the normalized fill');
});
