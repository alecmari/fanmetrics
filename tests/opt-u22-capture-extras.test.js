'use strict';

// optimize-16 U22 (2026-09-24) — save and surface data the capture already receives.
//
// Owner decision 2026-09-24: persist what the manual passive captures already
// receive but the app discarded (U13a coverage matrix "tagged-only"):
//   Apple  — milestone cards, radio station breakouts (artist + per song),
//            Shazam chart total, album-grid figures
//   Spotify — per-song geography (→ release_geo 'spotify'), per-song window
//            stats, per-song lifetime totals
// No new request/endpoint/navigation: every input below is a RECORDED response
// body (tests/fixtures/capture-replay/** + tests/fixtures/opt-u22-apple-stations.json,
// trimmed from the owner's census session apple-walkthrough-1). Kinds with no
// recording that holds rows (Apple PLAYLIST breakouts, Apple per-song Shazam
// rows) are not invented here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-u22-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const extras = require('../electron/sync-import/capture-extras');
const readModel = require('../electron/v2/read-models/capture-extras-read-model');
const { loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
const { loadPlaylisting } = require('../electron/v2/read-models/playlisting-read-model');
const apple = require('../electron/capture/shapers/apple');
const spotify = require('../electron/capture/shapers/spotify');
const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');
const STATIONS = require('./fixtures/opt-u22-apple-stations.json');
const DEMO = require('./fixtures/opt-u13a-apple-demo-filter.json');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ARTIST = 'Sample Artist B'; // the scrubbed identity the replay fixtures carry
const SONG_ADAM = '2677178824';   // "Paper Lanterns" (Apple adamId, recorded)
const SONG_RID = '1DCoy2HxC0mH80xBcpkVI9'; // "Paper Lanterns" (Spotify recording id, recorded)

function stationEvents() { return STATIONS.events.map((e) => ({ url: e.url, json: e.json })); }

function payloadFor(shaper, platform, extra = []) {
  const st = shaper.createState();
  for (const { envelope } of replayFixtures(platform)) shaper.shape(toShaperEvent(envelope), st);
  for (const e of extra) shaper.shape(e, st);
  const p = shaper.buildPayload(st);
  p.source_origin = 'passive';
  return p;
}

let n = 0;
function freshAccount() {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `t-${n}.sqlite`));
  const accountId = `acc-u22-${n}`;
  upsertAccount({ id: accountId, name: ARTIST });
  return accountId;
}

function commit(accountId, payload) {
  const pv = buildSyncPreview(accountId, payload);
  assert.ok(!pv.error, pv.error);
  const res = commitSyncImport(accountId, pv.token);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  return { pv, res };
}

function count(table, where = '1=1', ...args) {
  return getDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args).n;
}

// ── shaper extraction (recorded bodies) ─────────────────────────────────────

test('U22 shaper: Apple Radio station breakouts are kept (were dropped as entity rows)', () => {
  const st = apple.createState();
  const roles = [];
  for (const e of stationEvents()) {
    const r = apple.shape(e, st);
    if (r) roles.push(...r.roles);
  }
  assert.ok(roles.includes('stations'));
  // Artist, Lifetime (census event 218): 7 stations, KKFI 90.1 FM on top with 8 spins.
  const artist = st.stationsByWindow.ltd;
  assert.ok(Array.isArray(artist) && artist.length >= 5, 'artist Lifetime stations');
  const kkfi = artist.find((s) => s.name === 'KKFI 90.1 FM');
  assert.equal(kkfi.value, 8);
  assert.equal(kkfi.city, 'Kansas City');
  assert.equal(kkfi.countryCode, 'USA');
  // One song, Lifetime (events 368 + 460): KKFI 3 spins, Radio Purmerend 1.
  const song = st.songStationsByWindow[SONG_ADAM].ltd;
  assert.deepEqual(song.map((s) => [s.name, s.value]), [['KKFI 90.1 FM', 3], ['Radio Purmerend', 1]]);
  // The per-song rows never touch the artist bucket, and the artist top-line is untouched.
  assert.equal(artist.find((s) => s.name === 'Radio Purmerend').value, 1);
  const payload = apple.buildPayload(st);
  assert.equal(payload.account.streams, null, 'a station breakout is never an artist total');
});

test('U22 shaper: Shazam chart total is read as a number ("0" is Apple\'s figure)', () => {
  const p = payloadFor(apple, 'apple');
  assert.strictEqual(p.signals.tagged.shazamTotal, 0);
  assert.strictEqual(apple._shazamTotal(undefined), null, 'absent body → null, never 0');
  assert.strictEqual(apple._shazamTotal({ data: '' }), null);
});

test('U22 shaper: gender / age picks report per-value coverage (walkthrough "1 of 2 values read")', () => {
  const ev = (i) => { const e = DEMO.events.find((x) => x.eventIndex === i); return { url: e.url, json: e.json }; };
  const st = apple.createState();
  let r = apple.shape(ev(241), st);
  assert.deepEqual(r.coverage.gender, { observed: 1, expected: 2, source: 'api' });
  // The same value picked again stays one value read.
  r = apple.shape(ev(241), st);
  assert.equal(r.coverage.gender.observed, 1);
  apple.shape(ev(242), st); // the chart's time_series for that pick — no coverage claim
  r = apple.shape(ev(246), st); // Female
  assert.deepEqual(r.coverage.gender, { observed: 2, expected: 2, source: 'api' }, 'Male + Female is the whole Gender control');
  let last = null;
  for (const i of [253, 259, 264, 269, 274, 279]) last = apple.shape(ev(i), st);
  assert.deepEqual(last.coverage.age, { observed: 6, expected: 6, source: 'api' }, 'the six bands 18–24 … 65+ are the whole Age control');
});

test('U22 shaper: an unlisted demographic code still counts and raises the denominator', () => {
  const win = { genderResults: [{ query: { gender: '1' } }, { query: { gender: '0' } }], ageResults: [{ query: { age: '1' } }, { query: { age: '0' } }] };
  assert.deepEqual(apple._demoPickCoverage(win, 'gender'), { observed: 2, expected: 3, source: 'api' });
  assert.deepEqual(apple._demoPickCoverage(win, 'age'), { observed: 1, expected: 7, source: 'api' }, 'age 0 is never a band; <18 counts if Apple ever offers it');
});

// ── pure row builders ───────────────────────────────────────────────────────

test('U22 rows: milestones keep Apple\'s copy verbatim, parse its date line, drop promo cards', () => {
  const p = payloadFor(apple, 'apple');
  const rows = extras.appleMilestoneRows(p);
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => /MILESTONE/.test(r.insightType)), 'CATALOG "Listen now" cards are not milestones');
  const hk = rows.find((r) => r.label === '10 plays in Hong Kong');
  assert.ok(hk, 'recorded card present');
  assert.equal(hk.milestoneDate, '2026-08-14');
  assert.equal(hk.dateText, 'August 14, 2026');
  assert.equal(hk.songAdamId, SONG_ADAM, 'song id from the card\'s own link');
  assert.equal(hk.textPlain, 'Paper Lanterns hit 10 all-time plays in Hong Kong.');
  assert.equal(extras.parseAppleDateLine('February 30, 2026'), null, 'impossible date rejected');
  assert.equal(extras.parseAppleDateLine('Juneteenth'), null);
});

test('U22 rows: Spotify windows map to named periods; an unknown window writes nothing', () => {
  assert.equal(extras.spotifyPeriod('28d'), 'last_28_days');
  assert.equal(extras.spotifyPeriod('12mo'), 'last_12_months');
  assert.equal(extras.spotifyPeriod('unknown'), null);
  const p = payloadFor(spotify, 'spotify');
  const stats = extras.spotifySongStatRows(p);
  const s28 = stats.find((s) => s.period === 'last_28_days' && s.metric === 'streams');
  assert.equal(s28.value, 2814, 'recorded 28-day song streams');
  assert.equal(s28.previous, 3338);
  const life = extras.spotifyLifetimeRows(p);
  assert.deepEqual(life.map((l) => [l.rid, l.value]), [[SONG_RID, 65037]]);
  const geo = extras.spotifySongGeoRows(p);
  const us = geo.rows.find((g) => g.scope === 'country' && g.code === 'US');
  assert.equal(us.value, 1312);
  assert.equal(us.period, 'last_28_days');
});

// ── ingest: persisted, idempotent, windows kept ─────────────────────────────

test('U22 ingest: Apple extras land in their tables with the request\'s own window', () => {
  const accountId = freshAccount();
  const payload = payloadFor(apple, 'apple', stationEvents());
  const { pv, res } = commit(accountId, payload);
  assert.ok(pv.preview.newCaptureExtras.milestones > 0);
  assert.ok(res.detail.platformMilestones > 0);
  assert.equal(count('platform_milestones', 'account_id = ?', accountId), pv.preview.newCaptureExtras.milestones);
  assert.equal(count('platform_placements', "account_id = ? AND subject_key = 'artist' AND kind = 'radio'", accountId), payload.signals.tagged.stationsByWindow.ltd.length);
  assert.equal(count('platform_placements', 'account_id = ? AND subject_key = ?', accountId, `song:${SONG_ADAM}`), 2);
  const kkfi = getDb().prepare("SELECT * FROM platform_placements WHERE subject_key = ? AND name = 'KKFI 90.1 FM'").get(`song:${SONG_ADAM}`);
  assert.equal(kkfi.value_num, 3);
  assert.equal(kkfi.period, 'ltd');
  assert.equal(kkfi.window_start, '2015-06-30');
  assert.equal(kkfi.source_origin, 'passive');
  const shz = getDb().prepare('SELECT * FROM shazam_counts WHERE account_id = ?').all(accountId);
  assert.deepEqual(shz.map((r) => [r.subject_key, r.period, r.value_num]), [['artist', 'chart_total', 0]]);
  const album = getDb().prepare("SELECT * FROM catalog_album_stats WHERE name = 'Paper Lanterns - Single'").get();
  assert.equal(album.value_num, 2);
  assert.equal(album.metric, 'album_sales');
  assert.equal(album.period, 'ltd');
  // The capture's tagged window map rides on the ledger row (U21's suggestion).
  const ledger = JSON.parse(getDb().prepare('SELECT payload_json FROM stream_imports WHERE account_id = ?').get(accountId).payload_json);
  assert.equal(ledger.taggedWindows.accountWindow, payload.signals.tagged.accountWindow);
  assert.deepEqual(ledger.taggedWindows.windowSpans.ltd, { startDate: '2015-06-30', endDate: '2026-08-15' });
});

test('U22 ingest: re-committing the same capture (new bytes, same capture date) never duplicates', () => {
  const accountId = freshAccount();
  const payload = payloadFor(apple, 'apple', stationEvents());
  commit(accountId, payload);
  const before = ['platform_milestones', 'platform_placements', 'shazam_counts', 'catalog_album_stats']
    .map((t) => count(t, 'account_id = ?', accountId));
  // A different payload hash (so the ledger short-circuit does not fire) with
  // the same captured_at must upsert in place.
  commit(accountId, { ...payload, _rerun: 1 });
  const after = ['platform_milestones', 'platform_placements', 'shazam_counts', 'catalog_album_stats']
    .map((t) => count(t, 'account_id = ?', accountId));
  assert.deepEqual(after, before);
});

test('U22 ingest: Spotify per-song geo lands in release_geo as platform spotify (streams), stats + lifetime too', () => {
  const accountId = freshAccount();
  const payload = payloadFor(spotify, 'spotify');
  const { res } = commit(accountId, payload);
  assert.ok(res.detail.releaseGeo > 0);
  const rel = getDb().prepare("SELECT id FROM releases WHERE account_id = ? AND json_extract(payload_json,'$.spotifyTrackId') = ?").get(accountId, SONG_RID);
  assert.ok(rel, 'the release the recording resolves to');
  const us = getDb().prepare("SELECT * FROM release_geo WHERE release_id = ? AND platform_key = 'spotify' AND scope = 'country' AND code = 'US'").get(rel.id);
  assert.equal(us.listeners, 1312);
  assert.equal(us.period, 'last_28_days');
  assert.equal(JSON.parse(us.payload_json).measure, 'streams');
  const life = getDb().prepare("SELECT * FROM release_window_stats WHERE release_id = ? AND period = 'lifetime'").get(rel.id);
  assert.equal(life.value_num, 65037);
  const n1 = count('release_window_stats', 'account_id = ?', accountId);
  const g1 = count('release_geo', 'account_id = ?', accountId);
  commit(accountId, { ...payload, _rerun: 1 });
  assert.equal(count('release_window_stats', 'account_id = ?', accountId), n1, 'stats idempotent');
  assert.equal(count('release_geo', 'account_id = ?', accountId), g1, 'geo idempotent');
});

test('U22 ingest: a capture whose only readings are extras is not an "empty harvest"', () => {
  const accountId = freshAccount();
  const st = apple.createState();
  for (const e of stationEvents()) apple.shape(e, st);
  const p = apple.buildPayload(st);
  p.releases = [];
  p.geo = { countries: [], cities: [] };
  p.source_origin = 'passive';
  const pv = buildSyncPreview(accountId, p);
  assert.ok(!pv.error, pv.error);
  assert.ok(pv.preview.newCaptureExtras.placements > 0);
});

// ── read models ─────────────────────────────────────────────────────────────

test('U22 read: release detail carries a Discovery block for the song, never summed across platforms', () => {
  const accountId = freshAccount();
  commit(accountId, payloadFor(apple, 'apple', stationEvents()));
  commit(accountId, payloadFor(spotify, 'spotify'));
  const rel = getDb().prepare("SELECT id FROM releases WHERE account_id = ? AND title = 'Paper Lanterns'").get(accountId);
  const detail = loadReleaseDetail(accountId, rel.id);
  const d = detail.discovery;
  assert.equal(d.available, true);
  assert.deepEqual(d.placements.map((p) => [p.kind, p.name, p.value, p.period]),
    [['radio', 'KKFI 90.1 FM', 3, 'ltd'], ['radio', 'Radio Purmerend', 1, 'ltd']]);
  assert.ok(d.placements.every((p) => p.firstSeen === '2026-08-15'), 'first seen = the capture that showed it');
  // Milestones about this song only, newest first.
  assert.ok(d.milestones.length >= 2);
  assert.ok(d.milestones.every((m) => m.songTitle === 'Paper Lanterns'));
  const dates = d.milestones.map((m) => m.date).filter(Boolean);
  assert.deepEqual(dates, dates.slice().sort().reverse());
  // Lifetime from the Spotify song page, its own row (not added to Apple's lifetime plays).
  assert.deepEqual(d.lifetime.map((l) => [l.platformKey, l.value, l.sourceLabel]), [['spotify', 65037, 'song page']]);
  const s28 = d.songStats.find((s) => s.metric === 'streams' && s.period === 'last_28_days');
  assert.equal(s28.value, 2814);
  assert.equal(s28.platformKey, 'spotify');
  // The album grid's "Paper Lanterns - Single" belongs to this song release.
  assert.deepEqual(d.albums.map((a) => [a.name, a.value]), [['Paper Lanterns - Single', 2]]);
});

test('U22 read: milestones + placements for the artist; honest empty for missing/unknown accounts', () => {
  const accountId = freshAccount();
  assert.deepEqual(readModel.loadPlatformMilestones(accountId), { available: false, milestones: [] });
  assert.deepEqual(readModel.loadArtistPlacements(accountId), { available: false, placements: [] });
  assert.deepEqual(readModel.loadReleaseDiscovery('nope', 'nope').placements, []);
  assert.equal(readModel.loadReleaseDiscovery('nope', 'nope').available, false);
  commit(accountId, payloadFor(apple, 'apple', stationEvents()));
  const ms = readModel.loadPlatformMilestones(accountId, { limit: 3 });
  assert.equal(ms.milestones.length, 3);
  const dated = ms.milestones.filter((m) => m.date).map((m) => m.date);
  assert.deepEqual(dated, dated.slice().sort().reverse(), 'newest first');
  const pl = readModel.loadArtistPlacements(accountId);
  assert.ok(pl.placements.some((p) => p.subjectKey === 'artist' && p.name === 'KKFI 90.1 FM' && p.value === 8));
  const songRow = pl.placements.find((p) => p.subjectKey === `song:${SONG_ADAM}` && p.name === 'KKFI 90.1 FM');
  assert.equal(songRow.songTitle, 'Paper Lanterns');
  assert.ok(songRow.releaseId);
  // The Playlists screen's VM carries them under their own key, apart from pitches.
  const vm = loadPlaylisting(accountId);
  assert.equal(vm.platformPlacements.available, true);
  assert.deepEqual(vm.submissions, []);
});

test('U22 read: migration 057 is additive and idempotent', () => {
  freshAccount();
  const sql = fs.readFileSync(path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema', '057_capture_extras.sql'), 'utf8');
  assert.doesNotThrow(() => getDb().exec(sql), 're-running the file is a no-op');
  assert.ok(!/DROP\s+TABLE|ALTER\s+TABLE[^;]*DROP/i.test(sql));
});
