'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Spotify hardening (2026-06-15) — full capture→store roundtrip for the NEW
// per-song / per-release surfaces wired in this pass:
//   • per-song PLAYLISTS (Song → Playlists tab; top-/recent-playlists)
//   • per-song SOURCE-OF-STREAMS (Song → Overview "Source of streams")
//   • per-release ENGAGEMENT (Audience → Release engagement)
//   • album-grouped RELEASES (catalog-view/v2 → releaseType/firstReleased)
//   • Web-API ISRC (api.spotify.com/v1/tracks)
//   • Canvas views DEFECT (Music/Songs column, honest-null)
//   • audience-change DEFECT (Reactivated / New active / New listeners)
//
// Feeds CDP-body fixtures through the passive shaper, builds the payload, runs the
// real buildSyncPreview→commitSyncImport pipeline, and asserts the rows landed in
// release_insights (migration 018), the release payload (ISRC), audience_demographics
// (audienceChange), and release_metric_points.signals (canvas). Then re-imports the
// same payload and asserts the content-hash ledger makes it a no-op (idempotency).
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'spotify-insights-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'),
    loaded: true, exports: { info() {}, warn() {}, error() {}, transports: { file: {}, console: {} } },
  };
} catch (_) { /* electron-log may resolve differently; ignore */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const shaper = require('../electron/capture/shapers/spotify');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ARTIST = 'dlcBTt8hKFL2r8D17YJlBf';
const SEPT_TRACK = 'OrkcgpNhy2bRMl66uR4UdQ';
const SEPT_ALBUM = 'BwB8FUzQ9UY02pKIvAtjbS';
const CHAR_TRACK = 'pantomime000000000000AB';

const BASE = `https://generic.wg.spotify.com`;
const PAGE = `https://artists.spotify.com/c`;

function feed(state, url, json) { shaper.shape({ url, json }, state); }

function buildState() {
  const state = shaper.createState();
  // data-through date
  feed(state, `${BASE}/s4x-insights-api/v1/meta/latest-date`, { latestDate: '2026-06-14' });
  // catalog-view/v1 songs (28-day): September (no Canvas) + Pantomime (Canvas 84)
  feed(state, `${BASE}/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`, {
    songs: [
      { id: SEPT_TRACK, trackName: 'September', numStreams: '5266', numListeners: '312', numSavers: '24' },
      { id: CHAR_TRACK, trackName: 'Pantomime', numStreams: '2692', numListeners: '151', numSavers: '4', numCanvasViews: '84' },
    ],
  });
  // album-grouped releases (catalog-view/v2): September Single, maps album→track
  feed(state, `${BASE}/catalog-view/v2/artist/${ARTIST}/releases?time-filter=28day`, {
    releases: [
      { id: SEPT_ALBUM, name: 'September', releaseType: 'Single', firstReleased: '2026-05-08', songs: [{ id: SEPT_TRACK }] },
    ],
  });
  // per-song playlists — 12 months ("Top 6 of 33") + 7 days ("Top 3 of 14")
  feed(state, `${BASE}/song-stats-view/v2/artist/${ARTIST}/recording/${SEPT_TRACK}/top-playlists?time-filter=1year`, {
    totalCount: 33,
    playlists: [
      { name: 'Radio', streams: 246 },
      { name: 'Release Radar', streams: 105 },
      { name: "Funky,Jazzy, Soul Grooves ✦ by Don's Tunes", streams: 68, dateAdded: '2026-05-18', madeBy: "Don's Tunes" },
    ],
  });
  feed(state, `${BASE}/song-stats-view/v2/artist/${ARTIST}/recording/${SEPT_TRACK}/recent-playlists?time-filter=7day`, {
    totalCount: 14,
    playlists: [
      { name: 'Radio', streams: 16 },
      { name: 'Smart Shuffle', streams: 4 },
    ],
  });
  // per-song source-of-streams
  feed(state, `${BASE}/song-stats-view/v1/artist/${ARTIST}/recording/${SEPT_TRACK}/sos-aggregates`, {
    sources: [
      { sourceName: 'Editorial playlist', percentage: 30 },
      { sourceName: 'Listener-owned', percentage: 50 },
      { sourceName: 'Algorithmic', percentage: 20 },
    ],
  });
  // per-release engagement (body carries the release NAME → title join)
  feed(state, `${PAGE}/artist/${ARTIST}/audience/release-engagement/${SEPT_ALBUM}?country=`, {
    releaseName: 'September', monthlyActiveListeners: 1537, intentionalStreamers: 168,
  });
  // Web-API ISRC
  feed(state, `https://api.spotify.com/v1/tracks/${SEPT_TRACK}`, {
    id: SEPT_TRACK, external_ids: { isrc: 'USABC2600123' },
  });
  // audience-change trio via segments.json next-data
  feed(state, `${PAGE}/_next/data/BUILD/en/artist/${ARTIST}/audience/segments.json`, {
    pageProps: { audienceChange: { reactivated: 579, newActive: 263, newListeners: 1357 } },
  });
  return state;
}

test('spotify insights: shaper attaches per-song/per-release surfaces to the payload', () => {
  const payload = shaper.buildPayload(buildState());
  payload.capturedAt = '2026-06-14';

  const sept = payload.releases.find(r => r.title === 'September');
  const char = payload.releases.find(r => r.title === 'Pantomime');
  assert.ok(sept, 'September release present');
  assert.ok(char, 'Pantomime release present');

  // Canvas views — honest: Pantomime has it, September does NOT (omitted, not 0).
  assert.equal(char.signals.canvasViews, 84);
  assert.ok(!('canvasViews' in sept.signals), 'September has no fabricated canvasViews');

  // Per-song playlists across BOTH windows, with the full "of M" total preserved.
  assert.ok(sept.playlistsByWindow, 'playlistsByWindow attached');
  assert.equal(sept.playlistsByWindow['last_12_months'].total, 33);
  assert.equal(sept.playlistsByWindow['last_12_months'].playlists.length, 3);
  assert.equal(sept.playlistsByWindow['last_7_days'].total, 14);
  assert.equal(sept.playlistsByWindow['last_7_days'].playlists[0].name, 'Radio');

  // Per-song source-of-streams.
  assert.equal(sept.sourceOfStreams.length, 3);

  // Per-release engagement — % computed exactly from counts (168/1537 = 10.9).
  assert.equal(sept.engagement.mal, 1537);
  assert.equal(sept.engagement.intentional, 168);
  assert.equal(sept.engagement.intentionalPct, 10.9);

  // ISRC + releaseType enrichment.
  assert.equal(sept.isrcCode, 'USABC2600123');
  assert.equal(sept.releaseType, 'Single');
  assert.equal(sept.releaseDate, '2026-05-08');

  // Audience-change dimension present (counts, pct null).
  assert.ok(payload.demographics && payload.demographics.audienceChange, 'audienceChange dimension present');
  assert.equal(payload.demographics.audienceChange['Reactivated'].listeners, 579);
  assert.equal(payload.demographics.audienceChange['Reactivated'].pct, null);
});

test('spotify insights: capture→store roundtrip lands rows + is idempotent', () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'roundtrip.sqlite'));
  const accountId = 'acc-spotify-insights';
  upsertAccount({ id: accountId, name: 'Elias Thorne III' });

  const payload = shaper.buildPayload(buildState());
  payload.capturedAt = '2026-06-14';
  // artistRef.name is null (no profile fixture) → attribution guard is skipped.

  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, 'preview ok with token');
  assert.ok(prev.preview.newReleaseInsights >= 8, `preview counts insights (got ${prev.preview.newReleaseInsights})`);

  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, 'commit ok');
  assert.ok(commit.detail.releaseInsights >= 8, `commit wrote insights (got ${commit.detail.releaseInsights})`);

  const db = getDb();
  const septRel = db.prepare(
    `SELECT id, payload_json FROM releases WHERE account_id=? AND title=?`
  ).get(accountId, 'September');
  assert.ok(septRel, 'September release row exists');

  // ISRC + track id stored on the release payload (NOT as the canonical key).
  const relPayload = JSON.parse(septRel.payload_json);
  assert.equal(relPayload.isrc, 'USABC2600123');
  assert.equal(relPayload.spotifyTrackId, SEPT_TRACK);

  // release_insights: playlists (5 across windows) + sources (3) + engagement (3).
  const insights = db.prepare(
    `SELECT kind, label, value_num, value_pct, period, payload_json FROM release_insights
       WHERE account_id=? AND release_id=? ORDER BY kind, period, label`
  ).all(accountId, septRel.id);
  const playlists = insights.filter(i => i.kind === 'playlist');
  const sources = insights.filter(i => i.kind === 'source');
  const engagement = insights.filter(i => i.kind === 'engagement');
  assert.equal(playlists.length, 5, 'playlist rows across both windows');
  assert.equal(sources.length, 3, 'source rows');
  assert.equal(engagement.length, 3, 'engagement rows (mal/intentional/pct)');

  // playlist row carries curator + dateAdded + the "of M" total in payload.
  const funky = playlists.find(p => /Funky/.test(p.label));
  assert.ok(funky, 'curator-attributed playlist stored verbatim');
  const funkyPayload = JSON.parse(funky.payload_json);
  assert.equal(funkyPayload.curator, "Don's Tunes");
  assert.equal(funkyPayload.total, 33);

  // engagement % stored as value_pct.
  const pctRow = engagement.find(e => e.label === 'intentionalPct');
  assert.equal(pctRow.value_pct, 10.9);

  // Canvas views landed in release_metric_points.signals for Pantomime only.
  const charRel = db.prepare(`SELECT id FROM releases WHERE account_id=? AND title=?`).get(accountId, 'Pantomime');
  const charPoint = db.prepare(
    `SELECT payload_json FROM release_metric_points WHERE release_id=? AND platform_key='spotify'`
  ).get(charRel.id);
  const charSignals = JSON.parse(charPoint.payload_json).signals || {};
  assert.equal(charSignals.canvasViews, 84);

  // audience_demographics: the audienceChange dimension stored as listener counts.
  const change = db.prepare(
    `SELECT bucket, pct, listeners FROM audience_demographics
       WHERE account_id=? AND platform_key='spotify' AND dimension='audienceChange' ORDER BY bucket`
  ).all(accountId);
  assert.equal(change.length, 3, 'three audience-change buckets');
  const react = change.find(c => c.bucket === 'Reactivated');
  assert.equal(react.listeners, 579);
  assert.equal(react.pct, null, 'audience-change pct is honest null (count, not share)');

  // ── Idempotency: re-importing the SAME payload is a content-hash no-op. ──
  const prev2 = buildSyncPreview(accountId, payload);
  assert.ok(prev2.ok, 'second preview ok');
  assert.equal(prev2.preview.alreadyImported, true, 'second import recognised as already-imported');
  assert.equal(prev2.token, null, 'no token issued for a duplicate payload');

  const insightsAfter = db.prepare(
    `SELECT COUNT(*) AS n FROM release_insights WHERE account_id=?`
  ).get(accountId).n;
  assert.equal(insightsAfter, insights.length, 're-import did not duplicate insight rows');
});
