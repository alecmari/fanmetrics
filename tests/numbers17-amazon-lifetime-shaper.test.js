'use strict';

// NUMBERS-17 — Amazon never stores a 7-day (or album-slice) figure as lifetime.
//
// Real rows (Elias Thorne, "September (feat. Ava Lindqvist)", ASIN B0PAJD4UYX,
// album B0D2CBJLFN) in the live DB:
//   2026-10-04 streams=45 last7dStreams=5 windows ["lifetime","last_7_days"]
//   2026-10-11 streams=2  last7dStreams=2 windows ["lifetime","last_7_days"]
// and only this track ever showed DUPLICATED window entries
// (e.g. ["lifetime","last_7_days","last_7_days","last_28_days","last_28_days"]),
// i.e. Amazon returned more than one row sharing its globalAsin. The shaper
// keyed rows by globalAsin and let the later (smaller) row overwrite the
// lifetime total; an album-page top-tracks list (endTime-only → 'lifetime')
// also merged into the artist lifetime list, latest-wins.

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-amazon-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const shaper = require('../electron/capture/shapers/amazon');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const REPORT_URL  = 'https://reporting.artists.amazon.com/V1/web/report/-';
const HYDRATE_URL = 'https://catalog.artists.amazon.com/V1/web/hydrate/titleSetTrack';
const ARTIST = 'B0ELIASTHORNE';
const SEPT = 'B0PAJD4UYX';
const SEPT_ALBUM = 'B0D2CBJLFN';
const PANTOMIME = 'B0PANTOMIME1';

// Live request shapes (tests/fixtures/capture-replay/amazon): the songs page
// sends topTracksQueryV2 with endTime only (all-time), the 7-day view adds a
// startTime, and the album page adds albumAsin + granularity.
const bodyLifetime = () => JSON.stringify({
  artistAsin: ARTIST,
  topTracksQueryV2: { endTime: '2026-10-11T18:00:00.000Z', resultSize: 300, timeZone: 'UTC' },
});
const body7d = () => JSON.stringify({
  artistAsin: ARTIST,
  topTracksQueryV2: { startTime: '2026-10-04T00:00:00.000Z', endTime: '2026-10-11T18:00:00.000Z', resultSize: 300, timeZone: 'UTC' },
});
const body28d = () => JSON.stringify({
  artistAsin: ARTIST,
  topTracksQueryV2: { startTime: '2026-09-13T00:00:00.000Z', endTime: '2026-10-11T18:00:00.000Z', resultSize: 300, timeZone: 'UTC' },
});
const bodyAlbumLifetime = () => JSON.stringify({
  artistAsin: ARTIST,
  topTracksQueryV2: { endTime: '2026-10-11T18:00:00.000Z', resultSize: 50, timeZone: 'UTC', granularity: 'WEEK', albumAsin: SEPT_ALBUM },
});

const row = (asin, streams, extra = {}) => ({ asin, globalAsin: asin, streams, listeners: 0, delta: 0, ...extra });

function feed(state, body, list) {
  shaper.shape({ url: REPORT_URL, json: { topTracksInfo: { trackInfoList: list } }, postData: body }, state);
}
function hydrate(state) {
  shaper.shape({ url: HYDRATE_URL, json: { data: {
    [SEPT]: { title: 'September (feat. Ava Lindqvist)', album: SEPT_ALBUM },
    [PANTOMIME]: { title: 'Pantomime', album: 'B0CHARALBUM' },
  } }, postData: null }, state);
}
const rel = (payload, asin) => payload.releases.find((r) => r.signals.asin === asin);

test('album-page list (albumAsin, endTime-only) never overwrites the artist lifetime total', () => {
  const s = shaper.createState();
  feed(s, bodyLifetime(), [row(PANTOMIME, 416), row(SEPT, 45)]);
  feed(s, body7d(), [row(PANTOMIME, 2), row(SEPT, 2)]);
  feed(s, bodyAlbumLifetime(), [row(SEPT, 2)]); // the album slice arrives LAST
  hydrate(s);
  const p = shaper.buildPayload(s);
  const sept = rel(p, SEPT);
  assert.equal(sept.allTimeStreams, 45, 'artist lifetime total kept');
  assert.equal(sept.last7dStreams, 2);
  assert.deepEqual(sept.signals.windows, ['lifetime', 'last_7_days']);
  assert.equal(rel(p, PANTOMIME).allTimeStreams, 416);
  const ent = p.signals.tagged.entityTopTracks[`ALBUM:${SEPT_ALBUM}`];
  assert.ok(ent, 'album slice kept in its own tagged bucket');
  assert.equal(ent.window, 'lifetime');
  assert.equal(ent.tracks[0].streams, 2);
  assert.equal(s.blockWindows.topTracksInfo.window, 'lifetime');
});

test('two rows sharing a globalAsin: the smaller sibling row never replaces the lifetime total', () => {
  const s = shaper.createState();
  feed(s, bodyLifetime(), [
    row(SEPT, 45),
    { asin: 'B0GZALBUMV1', globalAsin: SEPT, streams: 2, listeners: 0, delta: 0 },
  ]);
  feed(s, body7d(), [
    row(SEPT, 5),
    { asin: 'B0GZALBUMV1', globalAsin: SEPT, streams: 2, listeners: 0, delta: 0 },
  ]);
  hydrate(s);
  const sept = rel(shaper.buildPayload(s), SEPT);
  assert.equal(sept.allTimeStreams, 45);
  assert.equal(sept.last7dStreams, 5);
  assert.equal(sept.signals.lifetimeRows.length, 2, 'both rows preserved');
  assert.deepEqual(sept.signals.lifetimeRows.map((r) => r.streams), [45, 2]);
  assert.equal(sept.signals.allTimeStreamsNullReason, undefined);
});

test('a re-observed lifetime list keeps both sibling rows (union by row, not by globalAsin)', () => {
  const s = shaper.createState();
  const list = [row(SEPT, 45), { asin: 'B0GZALBUMV1', globalAsin: SEPT, streams: 2 }];
  feed(s, bodyLifetime(), list);
  feed(s, bodyLifetime(), list); // the overview AND the songs page both load all-time
  const sept = rel(shaper.buildPayload(s), SEPT);
  assert.equal(sept.allTimeStreams, 45);
  assert.equal(sept.signals.lifetimeRows.length, 2, 'identical re-observation collapses per row');
});

test('no lifetime window observed: allTimeStreams is NULL with a reason, never the 7-day figure', () => {
  const s = shaper.createState();
  feed(s, body7d(), [row(SEPT, 2)]);
  hydrate(s);
  const sept = rel(shaper.buildPayload(s), SEPT);
  assert.equal(sept.allTimeStreams, null);
  assert.equal(sept.last7dStreams, 2);
  assert.equal(sept.signals.allTimeStreamsNullReason, 'lifetime_window_not_observed');
});

test('track missing from an observed lifetime list: NULL + track_absent_from_lifetime_list', () => {
  const s = shaper.createState();
  feed(s, bodyLifetime(), [row(PANTOMIME, 416)]);
  feed(s, body7d(), [row(PANTOMIME, 2), row(SEPT, 2)]);
  const p = shaper.buildPayload(s);
  assert.equal(rel(p, SEPT).allTimeStreams, null);
  assert.equal(rel(p, SEPT).signals.allTimeStreamsNullReason, 'track_absent_from_lifetime_list');
  assert.equal(rel(p, PANTOMIME).allTimeStreams, 416);
});

test('empty / dash lifetime cell: NULL + lifetime_cell_empty, no fallback to another window', () => {
  for (const bad of [null, '—', '', 'n/a']) {
    const s = shaper.createState();
    feed(s, bodyLifetime(), [row(SEPT, bad)]);
    feed(s, body7d(), [row(SEPT, 2)]);
    const sept = rel(shaper.buildPayload(s), SEPT);
    assert.equal(sept.allTimeStreams, null, `cell ${JSON.stringify(bad)}`);
    assert.equal(sept.signals.allTimeStreamsNullReason, 'lifetime_cell_empty');
    assert.equal(sept.last7dStreams, 2);
  }
});

test('lifetime below a same-capture windowed reading is refused (impossible total)', () => {
  const s = shaper.createState();
  feed(s, bodyLifetime(), [row(SEPT, 2)]);
  feed(s, body28d(), [row(SEPT, 9)]);
  const sept = rel(shaper.buildPayload(s), SEPT);
  assert.equal(sept.allTimeStreams, null);
  assert.equal(sept.signals.allTimeStreamsNullReason, 'lifetime_below_windowed_reading');
});

test('numeric-string lifetime cell parses ("1,864" → 1864)', () => {
  const s = shaper.createState();
  feed(s, bodyLifetime(), [row(SEPT, '1,864')]);
  assert.equal(rel(shaper.buildPayload(s), SEPT).allTimeStreams, 1864);
});

test('round trip: a 7-day-only capture writes streams NULL and no lifetime basis', () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'rt.sqlite'));
  const accountId = 'acc-n17-amz';
  upsertAccount({ id: accountId, name: 'Elias Thorne' });

  const s = shaper.createState();
  feed(s, bodyLifetime(), [row(PANTOMIME, 416)]);
  feed(s, body7d(), [row(PANTOMIME, 2), row(SEPT, 2)]);
  feed(s, bodyAlbumLifetime(), [row(SEPT, 2)]);
  hydrate(s);
  const payload = shaper.buildPayload(s);
  payload.capturedAt = '2026-10-11';
  payload.artistRef.name = 'Elias Thorne';

  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, `preview ok (${prev.error || ''})`);
  assert.ok(commitSyncImport(accountId, prev.token).ok, 'commit ok');

  const pt = getDb().prepare(`
    SELECT p.streams, p.payload_json FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? AND r.title = ? AND p.platform_key = 'amazon'
  `).get(accountId, 'September (feat. Ava Lindqvist)');
  assert.ok(pt, 'September point written');
  assert.equal(pt.streams, null, 'no 7-day / album-slice figure in the cumulative column');
  const pj = JSON.parse(pt.payload_json);
  assert.equal(pj.streamsBasis, undefined, 'no lifetime basis without a lifetime reading');
  assert.equal(pj.last7dStreams, 2);
  assert.equal(pj.signals.allTimeStreamsNullReason, 'track_absent_from_lifetime_list');
});
