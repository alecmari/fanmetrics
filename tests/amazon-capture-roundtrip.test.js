'use strict';

// Amazon capture round-trip (Bugs A + B, capture-accuracy fix):
//   shaper.shape(observed responses) → buildPayload → buildSyncPreview →
//   commitSyncImport → SQLite → sources read model → shapeDiscovery.
//
// Proves, end to end, that:
//   A. lifetime per-track totals captured on "Last 3 Years" reach the
//      cumulative release_metric_points.streams column (1583, not NULL),
//      even when a 7-day window was ALSO observed in the same session.
//   B. stream-source percentages land non-NULL in audience_sources and
//      survive through loadSources + shapeDiscovery to renderable segments.
//
// Deterministic: the shaper stamps capturedAt from the wall clock, so the test
// overrides it with a literal before importing.

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'amazon-roundtrip-'));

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
const { listAmazonAlbumPitches } = require('../electron/v2/write-models/amazon-pitches');
const shaper = require('../electron/capture/shapers/amazon');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const REPORT_URL  = 'https://reporting.artists.amazon.com/V1/web/report/-';
const HYDRATE_URL = 'https://catalog.artists.amazon.com/V1/web/hydrate/titleSetTrack';
const ASIN = 'B0ARTIST123';

// "Last 3 Years" — span > 400 days classifies as lifetime.
const BODY_LIFETIME = JSON.stringify({
  artistAsin: ASIN,
  topTracksQueryV2: { startTime: '2023-06-09T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
});
const BODY_7D = JSON.stringify({
  artistAsin: ASIN,
  trackStreamsQueryV2: { startTime: '2026-06-02T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
});

test('amazon round-trip: Last-3-Years capture lands lifetime streams + source percentages', async () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'roundtrip.sqlite'));
  const accountId = 'acc-amz-rt';
  upsertAccount({ id: accountId, name: 'Roundtrip Artist' });

  // ── Capture session: the user browses "Last 3 Years"; the dashboard also
  // loads its default 7-day widgets. The observer reads along passively. ──────
  const state = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: {
    topTracksInfo: { trackInfoList: [
      { globalAsin: 'B0COOLER01', streams: 1583, listeners: 410 },
      { globalAsin: 'B0AGWEHZ8N', streams: 618,  listeners: 230 },
    ] },
    streamSourcesInfo: { streamSourcesInfoList: [
      { source: 'Library',  percentage: 44 },
      { source: 'Browse',   percentage: 28 },
      { source: 'Playlist', percentage: 18 },
      { source: 'Station',  percentage: 10 },
    ] },
  }, postData: BODY_LIFETIME }, state);
  shaper.shape({ url: REPORT_URL, json: {
    topTracksInfo: { trackInfoList: [
      { globalAsin: 'B0COOLER01', streams: 11, listeners: 6 },
    ] },
  }, postData: BODY_7D }, state);
  shaper.shape({ url: HYDRATE_URL, json: { data: {
    B0COOLER01: { title: 'Paper Lanterns', album: 'Singles' },
    B0AGWEHZ8N: { title: 'September', album: 'Singles' },
  } }, postData: null }, state);

  const payload = shaper.buildPayload(state);
  payload.capturedAt = '2026-06-11'; // pin the shaper's wall-clock stamp
  // The dashboard's own artist name isn't in these fixtures; pin it so the
  // attribution guard exercises the matching path rather than skipping.
  payload.artistRef.name = 'Roundtrip Artist';

  // ── Import ──────────────────────────────────────────────────────────────────
  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, 'commit ok');

  const db = getDb();

  // Bug A: the lifetime total reaches the cumulative streams column.
  const point = db.prepare(`
    SELECT p.streams, p.listeners, p.payload_json FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? AND r.title = ? AND p.platform_key = 'amazon'
  `).get(accountId, 'Paper Lanterns');
  assert.ok(point, 'Paper Lanterns metric point exists');
  assert.equal(point.streams, 1583, 'cumulative streams column carries the lifetime total');
  // HARD-031: the per-track listener count reaches the dedicated `listeners`
  // column (was NULL pre-fix — extension path never passed it through).
  assert.equal(point.listeners, 410, 'per-track listeners land in the dedicated column (HARD-031)');
  const pj = JSON.parse(point.payload_json);
  assert.equal(pj.last7dStreams, 11, '7-day count preserved in payload_json');
  assert.equal(pj.streamsBasis, 'lifetime', 'provenance basis recorded');

  // A lifetime-only track also lands its total.
  const sept = db.prepare(`
    SELECT p.streams FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? AND r.title = ? AND p.platform_key = 'amazon'
  `).get(accountId, 'September');
  assert.equal(sept.streams, 618, 'lifetime-only track total lands too');

  // Bug B: source percentages land non-NULL.
  const srcRows = db.prepare(
    'SELECT source, percentage FROM audience_sources WHERE account_id=? AND platform_key=? ORDER BY percentage DESC'
  ).all(accountId, 'amazon');
  assert.equal(srcRows.length, 4, 'all four sources imported');
  assert.equal(srcRows[0].source, 'Library');
  assert.equal(srcRows[0].percentage, 44, 'percentage column populated (was NULL pre-fix)');
  assert.ok(srcRows.every((r) => r.percentage != null), 'no NULL percentages');

  // Read model: latest window per platform with {source, pct} segments.
  const sourcesVM = loadSources(accountId);
  const amazon = sourcesVM.platforms.find((p) => p.platformKey === 'amazon');
  assert.ok(amazon, 'amazon platform present in sources read model');
  assert.equal(amazon.segments.length, 4);
  assert.equal(amazon.segments[0].pct, 44, 'read model surfaces the percentage');

  // Renderer adapter: shapeDiscovery renders real segments (available:true).
  const { shapeDiscovery } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'discography-adapter.js')
  );
  const discovery = shapeDiscovery(sourcesVM);
  const amzDiscovery = discovery.platforms.find((p) => p.platformKey === 'amazon');
  assert.equal(amzDiscovery.available, true, 'discovery card renders (not the empty note)');
  assert.equal(amzDiscovery.segments[0].source, 'Library');
  assert.equal(amzDiscovery.segments[0].pct, 44, 'true pct preserved alongside the normalized fill');
});

// ─────────────────────────────────────────────────────────────────────────────
// Album-pitch ledger round-trip (migration 020 amazon_album_pitches).
// Proves the passively-captured editorial album-pitch history reaches its
// dedicated table (NOT pitch_submissions), with normalized status + raw preserved,
// and that a re-import is idempotent (file-hash ledger short-circuit + latest-wins
// row upsert — no duplicate pitch rows).
// ─────────────────────────────────────────────────────────────────────────────
test('amazon pitch round-trip: album-pitch ledger lands in amazon_album_pitches, idempotent re-import', () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'roundtrip-pitch.sqlite'));
  const accountId = 'acc-amz-pitch';
  upsertAccount({ id: accountId, name: 'Pitch Artist' });

  const PITCH_URL = 'https://control.artists.amazon.com/V1/web/artist/pitch/albums';
  const state = shaper.createState();
  // Overview load supplies the required streaming roles so the payload is a normal
  // (non-empty) streaming harvest carrying the pitch ledger in signals.
  shaper.shape({ url: REPORT_URL, json: {
    topTracksInfo: { trackInfoList: [{ globalAsin: 'B0COOLER01', streams: 1583 }] },
  }, postData: BODY_LIFETIME }, state);
  shaper.shape({ url: HYDRATE_URL, json: { data: {
    B0COOLER01: { title: 'Paper Lanterns', album: 'Singles' },
    B0ALBUM01:  { title: 'The Daydreamer', album: 'The Daydreamer' },
  } }, postData: null }, state);
  // The background pitch endpoint fires; the observer reads it passively.
  shaper.shape({ url: PITCH_URL, json: { albums: [
    { albumAsin: 'B0ALBUM01', status: 'APPROVED', pitchDate: '2026-05-01', editorialNotes: 'Editorial loved it' },
    { albumAsin: 'B0ALBUM02', status: 'IN_REVIEW', pitchDate: '2026-06-01' },
  ] }, postData: null }, state);

  const payload = shaper.buildPayload(state);
  payload.capturedAt = '2026-06-11';
  payload.artistRef.name = 'Pitch Artist';
  payload.source_origin = 'passive'; // CaptureRun tags this on the real capture path

  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  assert.equal(prev.preview.newAmazonPitches, 2, 'preview counts both pitch rows');
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, 'commit ok');
  assert.equal(commit.detail.amazonPitches, 2, 'two pitch rows written');

  const db = getDb();
  const rows = db.prepare(
    'SELECT album_asin, album_title, status, status_raw, pitch_date, editorial_notes, source FROM amazon_album_pitches WHERE account_id=? ORDER BY pitch_date'
  ).all(accountId);
  assert.equal(rows.length, 2, 'both pitches stored in the dedicated table');
  assert.equal(rows[0].album_asin, 'B0ALBUM01');
  assert.equal(rows[0].album_title, 'The Daydreamer', 'title hydrated from catalog map');
  assert.equal(rows[0].status, 'accepted', 'APPROVED normalized to accepted');
  assert.equal(rows[0].status_raw, 'APPROVED', 'raw status preserved');
  assert.equal(rows[0].editorial_notes, 'Editorial loved it');
  assert.equal(rows[0].source, 'passive', 'passive provenance recorded');
  assert.equal(rows[1].status, 'pending', 'IN_REVIEW normalized to pending');

  // Pitch data must NOT leak into the curator-pitch table.
  const polluted = db.prepare(
    "SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id=? AND platform_key='amazon'"
  ).get(accountId);
  assert.equal(polluted.n, 0, 'amazon pitches never pollute pitch_submissions');

  // Read helper returns the rows newest-pitch-first.
  const listed = listAmazonAlbumPitches({ accountId });
  assert.equal(listed.length, 2);
  assert.equal(listed[0].pitch_date, '2026-06-01', 'newest pitch first');

  // ── Idempotent re-import: identical payload → file-hash short-circuit, no dup rows.
  const prev2 = buildSyncPreview(accountId, payload);
  assert.equal(prev2.preview.alreadyImported, true, 're-import recognized as already imported');
  assert.equal(prev2.token, null, 'no token issued for a duplicate payload');
  const rows2 = db.prepare('SELECT COUNT(*) AS n FROM amazon_album_pitches WHERE account_id=?').get(accountId);
  assert.equal(rows2.n, 2, 'no duplicate pitch rows after re-import');
});

// ─────────────────────────────────────────────────────────────────────────────
// Account-level daily snapshot round-trip (HARD-013 / HARD-030).
// A streaming passive capture carries account-level metrics in payload.account
// (monthlyListeners / streams / saves / playlistAdds / monthlyActiveListeners).
// Pre-fix the streaming commit path never called upsertDailySnapshot, so these
// were discarded and the dashboard/trends monthly-listeners line went stale.
// This asserts the account snapshot lands in daily_snapshots keyed by the
// capture's OWN date (idempotency anchor, not wall-clock), with monthly_listeners
// in its column and the period metrics preserved in payload_json.
// ─────────────────────────────────────────────────────────────────────────────
test('account-level snapshot: streaming capture writes daily_snapshots from payload.account (HARD-013/030), idempotent', () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'roundtrip-snapshot.sqlite'));
  const accountId = 'acc-amz-snap';
  upsertAccount({ id: accountId, name: 'Snapshot Artist' });

  // Hand-built streaming envelope: one release + an account block. The account
  // block is what the dashboard's monthly-listeners line depends on.
  const payload = {
    platform: 'amazon',
    kind: 'streaming',
    capturedAt: '2026-06-11',
    artistRef: { id: 'B0SNAP', url: null, name: 'Snapshot Artist' },
    period: { start: null, end: '2026-06-11', label: 'lifetime' },
    account: {
      followers: 1200,
      monthlyListeners: 500,
      monthlyActiveListeners: null,
      streams: 98765,
      saves: 42,
      playlistAdds: 7,
      streamsPerListener: null,
    },
    releases: [
      { title: 'Anchor Song', allTimeStreams: 98765, last7dStreams: 1000,
        signals: { asin: 'B0SNAPTRK', listeners: 480 } },
    ],
    signals: { fans: 1200 },
  };

  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, 'commit ok');
  assert.equal(commit.detail.dailySnapshots, 1, 'one account-level snapshot written');

  const db = getDb();
  const snap = db.prepare(
    `SELECT snapshot_date, monthly_listeners, listeners, followers, payload_json
       FROM daily_snapshots WHERE account_id=? AND platform_key='amazon'`
  ).get(accountId);
  assert.ok(snap, 'daily_snapshots row exists for the capture (HARD-013)');
  // Keyed by the capture's own date, not wall-clock — the idempotency anchor.
  assert.equal(snap.snapshot_date, '2026-06-11', 'snapshot_date is the capture date (stable)');
  assert.equal(snap.monthly_listeners, 500, 'monthly_listeners column populated (HARD-013)');
  assert.equal(snap.listeners, 500, 'listeners column mirrors monthly listeners');
  assert.equal(snap.followers, 1200, 'followers carried through');
  // HARD-030: streaming period metrics with no dedicated column ride payload_json.
  const sp = JSON.parse(snap.payload_json);
  assert.equal(sp.streams, 98765, 'account-level streams preserved in payload_json (HARD-030)');
  assert.equal(sp.saves, 42, 'account-level saves preserved (HARD-030)');
  assert.equal(sp.playlist_adds, 7, 'account-level playlistAdds preserved (HARD-030)');

  // Idempotent re-import: identical payload → file-hash short-circuit, the
  // snapshot row is unchanged (same captured_at → UNIQUE upsert, no second row).
  const prev2 = buildSyncPreview(accountId, payload);
  assert.equal(prev2.preview.alreadyImported, true, 're-import recognized as already imported');
  const snapCount = db.prepare(
    "SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id=? AND platform_key='amazon'"
  ).get(accountId);
  assert.equal(snapCount.n, 1, 'no duplicate snapshot row after re-import');
});
