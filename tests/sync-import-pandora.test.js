'use strict';

// Sync-import — Pandora streaming payload persistence (release 3.6 hardening).
// Proves the capture shaper → sync-import seam for Pandora: the full TR-keyed
// catalog lands as releases + release_metric_points (with per-track signals in
// payload_json), and the Pandora-EXCLUSIVE per-track Source Breakdown lands in
// the new release_sources table (migration 022) — categories + named top sources,
// with same-name/different-type sources kept distinct. Re-import is idempotent.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-pandora-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const shaper = require('../electron/capture/shapers/pandora');

let _counter = 0;
function freshDb() { closeDatabase(); _counter++; return bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`)); }
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const AR = 'AR:57398084';
const TR_CTM = 'TR:134260073';

const CATALOG = {
  tracks: [
    { name: 'Paper Lanterns', trackId: TR_CTM, albumId: 'AL:1', releaseDate: '2025-12-05',
      metrics: [
        { type: 'STREAMS', lifetime: 337, thisPeriod: 19, lastPeriod: 13 },
        { type: 'RADIO_STREAMS', lifetime: 129 }, { type: 'INTERACTIVE_STREAMS', lifetime: 208 },
        { type: 'STATIONADDS', lifetime: 6 },
      ] },
    { name: 'Pantomime', trackId: 'TR:773722346', albumId: 'AL:2', releaseDate: '2025-02-28',
      metrics: [{ type: 'STREAMS', lifetime: 13 }] },
    { name: 'Pantomime', trackId: 'TR:600951391', albumId: 'AL:3', releaseDate: '2025-01-08',
      metrics: [{ type: 'STREAMS', lifetime: 1 }] },
  ],
  albums: [{ name: 'Paper Lanterns', albumId: 'AL:1' }, { name: 'The Daydreamer', albumId: 'AL:2' }, { name: 'Pantomime', albumId: 'AL:3' }],
};
const TRACK_SOURCES = {
  sources: {
    LIFETIME: [
      { sourceCategory: 'ALGORITHMIC', percentage: 35.6, spinsTotal: 120, thumbsUpTotal: 1,
        trackTopSources: [{ sourceName: 'Setting Sail', uiSourceType: 'Song Station', spinsTotal: 32, thumbsUpTotal: 0, pandoraId: 'TR:82156082' }] },
      { sourceCategory: 'ORGANIC', percentage: 64.1, spinsTotal: 216, thumbsUpTotal: 1,
        trackTopSources: [
          { sourceName: 'Songs that are actually good', uiSourceType: 'User Playlist', spinsTotal: 17, thumbsUpTotal: 0, pandoraId: 'PL:1', shareableUrl: 'http://x' },
          { sourceName: 'Elias Thorne III', uiSourceType: 'My Artist Station', spinsTotal: 15, thumbsUpTotal: 1, pandoraId: AR },
          { sourceName: 'Elias Thorne III', uiSourceType: 'All Tracks', spinsTotal: 2, thumbsUpTotal: 0, pandoraId: AR },
          { sourceName: 'Elias Thorne III', uiSourceType: 'Top Tracks', spinsTotal: 1, thumbsUpTotal: 0, pandoraId: AR },
        ] },
    ],
    LAST_28_DAYS: [
      { sourceCategory: 'ORGANIC', percentage: 100, spinsTotal: 18, thumbsUpTotal: 0, uniqueListenersTotal: 10,
        trackTopSources: [{ sourceName: 'Songs that are actually good', uiSourceType: 'User Playlist', spinsTotal: 8, thumbsUpTotal: 0, uniqueListenersTotal: 1, pandoraId: 'PL:1' }] },
    ],
  },
};
const PAGE_CTX = { creatorName: 'Elias Thorne III', artistId: AR, monthlyListeners: 16 };
const ZIP3 = { points: [{ zip3: 941, total: 1200, pandoraZip3Total: 90000 }, { zip3: 660, total: 800, pandoraZip3Total: 60000 }] };

function buildPandoraPayload() {
  const state = shaper.createState();
  shaper.shape({ url: `https://amp.pandora.com/rest/page-context/creator/${AR}`, json: PAGE_CTX }, state);
  shaper.shape({ url: `https://amp.pandora.com/rest/artist/${AR}/insights/zip3?startDate=2026-05-17&endDate=2026-06-13&metric=streams`, json: ZIP3 }, state);
  shaper.shape({ url: `https://amp.pandora.com/rest/artist/${AR}/catalog?startDate=2026-05-17&endDate=2026-06-13`, json: CATALOG }, state);
  shaper.shape({ url: `https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/sources`, json: TRACK_SOURCES }, state);
  const p = shaper.buildPayload(state);
  p.capturedAt = '2026-06-15'; // deterministic (override _yesterday())
  p.source_origin = 'passive';
  return p;
}

test('pandora: catalog releases + per-track signals persist through sync-import', () => {
  freshDb();
  upsertAccount({ id: 'acc-pd', name: 'Elias Thorne III' });
  const payload = buildPandoraPayload();

  const prev = buildSyncPreview('acc-pd', payload);
  assert.ok(prev.ok && prev.token, 'preview ok with token');
  // The two same-title "Pantomime" catalog entries (a single + its album version)
  // AGGREGATE into ONE title-keyed release, so 3 catalog tracks → 2 releases.
  assert.equal(prev.preview.newReleases, 2, '2 releases (same-title Pantomime entries aggregate into one)');

  const res = commitSyncImport('acc-pd', prev.token);
  assert.ok(res.ok, 'commit ok');

  const db = getDb();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM releases WHERE account_id=?').get('acc-pd').n, 2);
  // platform_key stays 'pandora' (no apple-style remap).
  const pts = db.prepare("SELECT COUNT(*) n FROM release_metric_points WHERE platform_key='pandora'").get().n;
  assert.equal(pts, 2);

  // The aggregated "Pantomime" release is title-keyed (NOT pandora-track:) and its
  // streams are the SUM of both catalog entries (13 + 1 = 14) — no track lost.
  const pantomime = db.prepare("SELECT id, canonical_key FROM releases WHERE account_id=? AND title='Pantomime'").all('acc-pd');
  assert.equal(pantomime.length, 1, 'one Pantomime release, not two husks');
  assert.equal(pantomime[0].canonical_key, 'title:pantomime', 'title-keyed, not pandora-track');
  const pantomimeStreams = db.prepare("SELECT streams FROM release_metric_points WHERE release_id=? AND platform_key='pandora'").get(pantomime[0].id).streams;
  assert.equal(pantomimeStreams, 14, 'Pantomime pandora streams summed across both catalog entries');

  // Per-track signals ride in release_metric_points.payload_json.signals.
  const ctmRel = db.prepare("SELECT id FROM releases WHERE account_id=? AND title='Paper Lanterns'").get('acc-pd');
  const pt = db.prepare('SELECT payload_json FROM release_metric_points WHERE release_id=?').get(ctmRel.id);
  const sig = JSON.parse(pt.payload_json).signals;
  assert.equal(sig.stationAdds, 6);
  assert.equal(sig.radioSpins, 129);
  assert.equal(sig.interactivePlays, 208);
  assert.equal(sig.thisMonthStreams, 19);

  // ZIP3 geo lands in audience_geo with the over/under-index denominator preserved
  // in payload_json (the columns have no slot for pandoraZip3Total).
  const geo = db.prepare("SELECT payload_json FROM audience_geo WHERE platform_key='pandora' AND name='ZIP3-941'").get();
  assert.ok(geo, 'ZIP3 geo row written');
  assert.equal(JSON.parse(geo.payload_json).pandoraZip3Total, 90000);
});

test('pandora: Source Breakdown lands in release_sources (categories + named sources, distinct by type)', () => {
  freshDb();
  upsertAccount({ id: 'acc-pd', name: 'Elias Thorne III' });
  const payload = buildPandoraPayload();
  const prev = buildSyncPreview('acc-pd', payload);
  const res = commitSyncImport('acc-pd', prev.token);
  assert.ok(res.ok);
  // 7 lifetime (2 cat + 5 src) + 2 l28 (1 cat + 1 src) = 9 rows, all for CTM.
  assert.equal(res.detail.releaseSources, 9);

  const db = getDb();
  const total = db.prepare("SELECT COUNT(*) n FROM release_sources WHERE platform_key='pandora'").get().n;
  assert.equal(total, 9);

  // Category rows carry the donut percentage.
  const algo = db.prepare("SELECT pct, streams FROM release_sources WHERE kind='category' AND category='ALGORITHMIC' AND period='lifetime'").get();
  assert.equal(algo.pct, 35.6);
  assert.equal(algo.streams, 120);

  // The artist station appears 3× under different source types — all distinct rows.
  const mcRows = db.prepare("SELECT source_type, streams FROM release_sources WHERE kind='source' AND name='Elias Thorne III' AND period='lifetime' ORDER BY streams DESC").all();
  assert.equal(mcRows.length, 3);
  assert.deepEqual(mcRows.map((r) => r.source_type), ['My Artist Station', 'All Tracks', 'Top Tracks']);

  // Named user playlist persisted with its spins/listeners and shareable url.
  const pl = db.prepare("SELECT streams, listeners, payload_json FROM release_sources WHERE name='Songs that are actually good' AND period='l28'").get();
  assert.equal(pl.streams, 8);
  assert.equal(pl.listeners, 1);
});

test('pandora: re-import is idempotent — no duplicate release_sources rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-pd', name: 'Elias Thorne III' });
  const payload = buildPandoraPayload();

  const p1 = buildSyncPreview('acc-pd', payload);
  commitSyncImport('acc-pd', p1.token);
  const before = getDb().prepare('SELECT COUNT(*) n FROM release_sources').get().n;

  // Exact same payload again → blocked by the content-hash ledger.
  const p2 = buildSyncPreview('acc-pd', payload);
  assert.equal(p2.preview.alreadyImported, true);
  assert.equal(p2.token, null);

  const after = getDb().prepare('SELECT COUNT(*) n FROM release_sources').get().n;
  assert.equal(after, before, 'no new rows on re-import');
});
