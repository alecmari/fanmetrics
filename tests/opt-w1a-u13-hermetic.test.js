'use strict';

// tests/opt-w1a-u13-hermetic.test.js — optimize-16 wave 1a, unit 0.13, 2026-09-25.
//
// The five collection read models, end to end, on an in-memory node:sqlite DB
// seeded with REAL rows copied from the owner's clone (ids shortened, values
// and instants verbatim). Runs on every machine, clone or not.
// Also pins the read-only and no-IPC invariants of the unit's source files.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DIR = path.join(__dirname, '..', 'electron/v2/read-models/presentation/collection');
const status = require(path.join(DIR, 'collector-status.js'));
const queue = require(path.join(DIR, 'capture-queue.js'));
const map = require(path.join(DIR, 'coverage-map.js'));
const ledger = require(path.join(DIR, 'run-ledger.js'));
const sched = require(path.join(DIR, 'schedule-truth.js'));

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const PEER = '0310b574-5fda-4f3c-8a89-eea34001ad8c';
const NOW = '2026-09-25T15:00:00Z';

const SCHEMA = `
CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, archived_at TEXT);
CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
  label TEXT, username TEXT, persona_id TEXT);
CREATE TABLE connection_freshness (account_id TEXT, platform_key TEXT, peer_id TEXT, base_platform TEXT,
  last_captured_synced_at TEXT, source_origin TEXT, capture_outcome TEXT DEFAULT 'ok', row_count INTEGER DEFAULT 0, last_run_id TEXT);
CREATE TABLE scrape_runs (id TEXT PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT, run_type TEXT NOT NULL,
  status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER, error_message TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}', acknowledged_at TEXT, error_code TEXT, error_detail TEXT);
CREATE TABLE raw_scrape_results (id INTEGER PRIMARY KEY, run_id TEXT, account_id TEXT, platform_key TEXT,
  base_platform TEXT, raw_json TEXT NOT NULL, captured_at TEXT NOT NULL);
CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, snapshot_date TEXT, scraped_at TEXT,
  followers_source TEXT, recent_posts_sampled INTEGER);
CREATE TABLE release_metric_points (account_id TEXT, platform_key TEXT, captured_at TEXT);
CREATE TABLE stream_imports (id TEXT PRIMARY KEY, account_id TEXT, service TEXT, created_at TEXT, source_origin TEXT,
  row_count INTEGER DEFAULT 0, payload_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE audience_demographics (account_id TEXT, platform_key TEXT, captured_at TEXT, dimension TEXT);
CREATE TABLE audience_geo (account_id TEXT, platform_key TEXT, captured_at TEXT, scope TEXT);
CREATE TABLE release_geo (account_id TEXT, platform_key TEXT, captured_at TEXT);
CREATE TABLE release_sources (account_id TEXT, platform_key TEXT, captured_at TEXT);
CREATE TABLE posts (account_id TEXT, platform_key TEXT, published_at TEXT, deleted_at TEXT);
CREATE TABLE health_events (id TEXT PRIMARY KEY, occurred_at TEXT, source TEXT, error_code TEXT, account_id TEXT,
  platform_key TEXT, message TEXT, detail_json TEXT DEFAULT '{}', acknowledged_at TEXT);
CREATE TABLE sync_local_identity (id TEXT PRIMARY KEY, peer_id TEXT, device_label TEXT);
CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY, device_label TEXT);
CREATE TABLE pitch_submissions (account_id TEXT, platform_key TEXT, track_title TEXT, date_pitched TEXT, status TEXT);
CREATE TABLE releases (id TEXT PRIMARY KEY, account_id TEXT, title TEXT);
`;

function seed() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const ins = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  };
  ins('accounts', { id: MAX, name: 'Elias Thorne' });
  ins('accounts', { id: DELIA, name: 'Delia Marsh' });
  ins('accounts', { id: '8cf131e0', name: 'Debug Artist', archived_at: '2026-05-01T19:55:40.088Z' });
  ins('personas', { id: 'p-mel', account_id: MAX, name: 'Elias Thorne III', is_primary: 1 });
  ins('personas', { id: 'p-pm', account_id: MAX, name: 'MrSynthman', is_primary: 0 });
  ins('personas', { id: 'p-kit', account_id: DELIA, name: 'Delia Marsh', is_primary: 1 });
  for (const [pk, base, persona, user] of [['instagram_2', 'instagram', 'p-pm', 'themrsynthman'], ['youtubemusic', 'youtubemusic', 'p-mel', 'https://music.youtube.com/channel/x'], ['spotify', 'spotify', 'p-mel', null], ['tiktok', 'tiktok', 'p-mel', 'eliasthornemusic']]) {
    ins('account_platforms', { account_id: MAX, platform_key: pk, base_platform: base, persona_id: persona, username: user });
  }
  ins('account_platforms', { account_id: DELIA, platform_key: 'facebook', base_platform: 'facebook', persona_id: 'p-kit', username: 'DeliaMarshMusic' });
  ins('sync_local_identity', { id: 'self', peer_id: PEER, device_label: 'Alecs-MacBook-Pro-5.local' });
  ins('sync_peers', { peer_id: PEER, device_label: 'Alecs-MacBook-Pro-5.local' });
  // heartbeats (clone, verbatim instants)
  ins('connection_freshness', { account_id: MAX, platform_key: 'youtubemusic', peer_id: PEER, base_platform: 'youtubemusic', last_captured_synced_at: '2026-08-18T17:02:10.084Z', source_origin: 'scrape' });
  ins('connection_freshness', { account_id: MAX, platform_key: 'apple', peer_id: PEER, base_platform: 'apple', last_captured_synced_at: '2026-09-21T18:25:27.564Z', source_origin: 'passive' });
  ins('connection_freshness', { account_id: MAX, platform_key: 'spotify', peer_id: PEER, base_platform: 'spotify', last_captured_synced_at: '2026-09-21T18:21:32.114Z', source_origin: 'passive' });
  ins('connection_freshness', { account_id: DELIA, platform_key: 'facebook', peer_id: 'local-self', base_platform: 'facebook', last_captured_synced_at: '2026-06-29T05:00:28.954Z', source_origin: 'scrape' });
  ins('connection_freshness', { account_id: DELIA, platform_key: 'facebook', peer_id: PEER, base_platform: 'facebook', last_captured_synced_at: '2026-09-24T16:01:24.488Z', source_origin: 'scrape' });
  ins('connection_freshness', { account_id: DELIA, platform_key: 'groover', peer_id: PEER, base_platform: 'groover', last_captured_synced_at: '2026-07-13T16:09:00.062Z', source_origin: 'passive' });
  ins('connection_freshness', { account_id: DELIA, platform_key: 'apple', peer_id: PEER, base_platform: 'apple', last_captured_synced_at: '2026-09-21T18:31:01.569Z', source_origin: 'passive' });

  // runs
  const ACK = '2026-08-18T17:45:43.513Z';
  const r = (row) => ins('scrape_runs', { meta_json: '{}', ...row });
  r({ id: 'ig-0716', account_id: MAX, platform_key: 'instagram_2', run_type: 'dashboard', status: 'success', started_at: '2026-07-16T15:24:40.299Z', finished_at: '2026-07-16T15:27:30.453Z', meta_json: '{"items":20}' });
  for (const [id, at, code] of [['ig-0720a', '2026-07-20T16:43:41.998Z', 'E_UNKNOWN'], ['ig-0722', '2026-07-22T16:07:01.203Z', 'E_UNKNOWN'],
    ['ig-0727', '2026-07-27T15:57:55.512Z', 'INSTAGRAM_AUTH_REQUIRED'], ['ig-0806', '2026-08-06T16:44:20.158Z', 'INSTAGRAM_AUTH_REQUIRED']]) {
    r({ id, account_id: MAX, platform_key: 'instagram_2', run_type: 'dashboard', status: 'failed', started_at: at, finished_at: at, error_code: code, acknowledged_at: ACK });
  }
  r({ id: 'ig-0813', account_id: MAX, platform_key: 'instagram_2', run_type: 'dashboard', status: 'success', started_at: '2026-08-13T16:28:50.114Z', finished_at: '2026-08-13T16:31:55.544Z', meta_json: '{"items":20}' });
  r({ id: 'ig-0818f', account_id: MAX, platform_key: 'instagram_2', run_type: 'dashboard', status: 'failed', started_at: '2026-08-18T17:03:55.889Z', finished_at: '2026-08-18T17:04:02.701Z', error_code: 'INSTAGRAM_AUTH_REQUIRED', acknowledged_at: ACK });
  r({ id: 'ig-0818s', account_id: MAX, platform_key: 'instagram_2', run_type: 'dashboard', status: 'success', started_at: '2026-08-18T17:43:00.382Z', finished_at: '2026-08-18T17:45:43.519Z', meta_json: '{"items":20}' });
  // Elias's by-hand sweeps (instagram_2 + youtubemusic), the last six
  for (const d of ['2026-08-24', '2026-08-25', '2026-08-31', '2026-09-08', '2026-09-14', '2026-09-21']) {
    r({ id: `ig-${d}`, account_id: MAX, platform_key: 'instagram_2', run_type: 'dashboard', status: 'success', started_at: `${d}T18:07:44.694Z`, finished_at: `${d}T18:10:38.836Z`, meta_json: '{"items":20}' });
    r({ id: `ytm-${d}`, account_id: MAX, platform_key: 'youtubemusic', run_type: 'dashboard', status: 'success', started_at: `${d}T18:05:44.026Z`, finished_at: `${d}T18:05:46.504Z`, meta_json: '{"items":10}' });
  }
  r({ id: 'sp-0610', account_id: MAX, platform_key: 'spotify', run_type: 'dashboard', status: 'success', started_at: '2026-06-10T22:02:19.971Z', finished_at: '2026-06-10T22:02:29.971Z', meta_json: '{"items":10}' });
  r({ id: 'sp-0612', account_id: MAX, platform_key: 'spotify', run_type: 'scheduled', status: 'failed', started_at: '2026-06-12T04:29:41.255Z', finished_at: '2026-06-12T04:29:42.000Z', error_code: 'SPOTIFY_NOT_CONFIGURED', acknowledged_at: '2026-06-20T10:00:00.000Z' });
  // TikTok: browser Aug 6 zero read (canary), browser Aug 31, API Sep 1
  r({ id: 'tt-0806', account_id: MAX, platform_key: 'tiktok', run_type: 'dashboard', status: 'success', started_at: '2026-08-06T16:42:30.646Z', finished_at: '2026-08-06T16:42:51.525Z', meta_json: '{"items":0}' });
  r({ id: 'tt-0831', account_id: MAX, platform_key: 'tiktok', run_type: 'dashboard', status: 'success', started_at: '2026-08-31T19:05:00.000Z', finished_at: '2026-08-31T19:07:26.044Z', meta_json: '{"items":19}' });
  r({ id: 'tt-0901', account_id: MAX, platform_key: 'tiktok', run_type: 'dashboard', status: 'success', started_at: '2026-09-01T20:29:00.000Z', finished_at: '2026-09-01T20:29:23.843Z', meta_json: '{"items":20}' });
  ins('raw_scrape_results', { run_id: 'tt-0806', account_id: MAX, platform_key: 'tiktok', base_platform: 'tiktok', captured_at: '2026-08-06T16:42:51.489Z',
    raw_json: JSON.stringify({ scrape_meta: { scraper_family: 'custom_browser' }, warnings: [{ code: 'TIKTOK_NO_POSTS_DISCOVERED', message: 'Profile reports 269 posts but none were extracted', total_posts_reported: 269 }] }) });
  ins('raw_scrape_results', { run_id: 'tt-0831', account_id: MAX, platform_key: 'tiktok', base_platform: 'tiktok', captured_at: '2026-08-31T19:07:26.044Z',
    raw_json: JSON.stringify({ scrape_meta: { scraper_family: 'custom_browser' }, warnings: [{ code: 'TIKTOK_PARTIAL_POST_COLLECTION', requested_posts: 20, collected_posts: 19 }] }) });
  ins('raw_scrape_results', { run_id: 'tt-0901', account_id: MAX, platform_key: 'tiktok', base_platform: 'tiktok', captured_at: '2026-09-01T20:29:23.843Z',
    raw_json: JSON.stringify({ followers_source_detail: 'tiktok_display_api' }) });
  ins('health_events', { id: 'he1', occurred_at: '2026-08-06T16:42:51.525Z', source: 'drift-canary', error_code: 'E_SCRAPE_DRIFT_DETECTED', account_id: MAX, platform_key: 'tiktok', message: 'Drift detected on tiktok: no_posts (recent_posts)', detail_json: '{"kind":"no_posts"}', acknowledged_at: '2026-08-06T16:44:11.346Z' });

  // Delia: scheduled umbrella + facebook children Sep 21–24 (items 3, 18, 18, 18); warnings verbatim
  const kit = [['2026-09-21T18:03:42.805Z', 3], ['2026-09-22T16:17:50.560Z', 18], ['2026-09-23T16:19:45.678Z', 18], ['2026-09-24T16:00:58.708Z', 18]];
  for (const [at, n] of kit) {
    const id = `fb-${at.slice(0, 10)}`;
    r({ id: `umb-${at.slice(0, 10)}`, account_id: null, platform_key: null, run_type: 'scheduled', status: 'success', started_at: at, finished_at: at });
    r({ id, account_id: DELIA, platform_key: 'facebook', run_type: 'scheduled', status: 'success', started_at: at, finished_at: at, meta_json: JSON.stringify({ parentRunId: `umb-${at.slice(0, 10)}`, items: n }) });
    ins('raw_scrape_results', { run_id: id, account_id: DELIA, platform_key: 'facebook', base_platform: 'facebook', captured_at: at,
      raw_json: JSON.stringify({ scrape_meta: { scraper_family: 'custom_browser' }, warnings: [{ code: 'FACEBOOK_PARTIAL_POST_COLLECTION', message: `Collected ${n} of 20 requested posts`, requested_posts: 20, collected_posts: n }] }) });
  }
  // earlier Delia Facebook reads that set her own ceiling (17s and 18s), and a quiet Sep 15–20
  for (const [d, n] of [['2026-09-12', 17], ['2026-09-13', 17], ['2026-09-14', 18]]) {
    const id = `fb-${d}`;
    r({ id, account_id: DELIA, platform_key: 'facebook', run_type: 'scheduled', status: 'success', started_at: `${d}T16:10:00.000Z`, finished_at: `${d}T16:11:00.000Z`, meta_json: JSON.stringify({ items: n }) });
    ins('raw_scrape_results', { run_id: id, account_id: DELIA, platform_key: 'facebook', base_platform: 'facebook', captured_at: `${d}T16:11:00.000Z`,
      raw_json: JSON.stringify({ warnings: [{ code: 'FACEBOOK_PARTIAL_POST_COLLECTION', requested_posts: 20, collected_posts: n }] }) });
  }
  // 'unknown' is migration 038's placeholder (COALESCE), never a source: it must not make a switch
  // (as on the clone: og_likes from May 31, with a passing 'rounded' day on Aug 25)
  for (const [d, src] of [['2026-05-18', 'unknown'], ['2026-05-28', 'rounded'], ['2026-05-31', 'og_likes'], ['2026-08-25', 'rounded'], ['2026-09-14', 'og_likes'], ['2026-09-21', 'exact'], ['2026-09-24', 'exact']]) {
    ins('daily_snapshots', { account_id: DELIA, platform_key: 'facebook', snapshot_date: d, scraped_at: `${d}T16:01:24.432Z`, followers_source: src });
  }
  ins('daily_snapshots', { account_id: MAX, platform_key: 'spotify', snapshot_date: '2026-09-20', scraped_at: '2026-09-21T18:21:32.061Z' });
  ins('posts', { account_id: DELIA, platform_key: 'facebook', published_at: '2026-09-22T16:00:58.717Z' });

  // hand captures (stream_imports, incompleteSteps verbatim)
  const si = (id, acct, service, at, steps, origin = 'passive') => ins('stream_imports', { id, account_id: acct, service, created_at: at, source_origin: origin, payload_json: JSON.stringify(steps ? { incompleteSteps: steps } : {}) });
  si('ma1', MAX, 'apple', '2026-08-03T17:24:17.314Z', ['age']);
  si('ma2', MAX, 'apple', '2026-08-06T16:49:19.198Z', null);
  for (const [i, d] of ['2026-08-18T17:48:47.821Z', '2026-08-24T20:38:52.320Z', '2026-08-31T20:06:26.962Z', '2026-09-08T16:01:29.828Z', '2026-09-14T19:17:43.178Z', '2026-09-21T18:25:27.558Z'].entries()) {
    si(`ma${i + 3}`, MAX, 'apple', d, ['playlists', 'stations', 'gender', 'age']);
  }
  si('ka1', DELIA, 'apple', '2026-07-20T17:50:10.018Z', null);
  si('ka2', DELIA, 'apple', '2026-09-21T18:31:01.564Z', ['song-geo', 'playlists', 'stations', 'gender', 'age']);
  si('ms1', MAX, 'spotify', '2026-09-21T18:21:32.067Z', ['stats:7d', 'stats:12mo', 'releases-v2', 'song-playlists', 'annotations', 'release-engagement']);
  si('md1', MAX, 'dailyplaylists', '2026-07-16T15:49:41.603Z', null);
  si('kg1', DELIA, 'groover', '2026-07-13T16:09:00.061Z', ['campaigns']);
  si('mi1', MAX, 'apple', '2026-06-10T06:17:46.495Z', null, null); // a pre-capture import
  ins('audience_demographics', { account_id: MAX, platform_key: 'apple', captured_at: '2026-08-04', dimension: 'age' });
  ins('audience_demographics', { account_id: MAX, platform_key: 'apple', captured_at: '2026-08-04', dimension: 'gender' });
  ins('audience_demographics', { account_id: DELIA, platform_key: 'apple', captured_at: '2026-07-18', dimension: 'age' });
  ins('audience_demographics', { account_id: DELIA, platform_key: 'apple', captured_at: '2026-07-18', dimension: 'gender' });
  ins('audience_demographics', { account_id: MAX, platform_key: 'spotify', captured_at: '2026-09-20', dimension: 'age' });
  ins('audience_geo', { account_id: MAX, platform_key: 'apple', captured_at: '2026-09-19', scope: 'country' });
  // Groover: every Delia pitch is for Elias's song
  for (const s of ['accepted', 'rejected', 'rejected']) ins('pitch_submissions', { account_id: DELIA, platform_key: 'groover', track_title: 'Middle of Nowhere', date_pitched: '2026-06-22', status: s });
  ins('releases', { id: 'rel1', account_id: MAX, title: 'Middle of Nowhere' });
  return db;
}

const SETTINGS = { autoScrapeEnabled: false, autoScrapeHour: 11, autoScrapePerArtist: { [MAX]: false }, teamSyncEnabled: false };
const conn = (a, key) => a.connections.find((c) => c.key === key);

test('hermetic collector-status: the run answers for YouTube Music (Sep 21) over the Aug 18 heartbeat; Apple Incomplete since Aug 4', () => {
  const db = seed();
  const out = status.loadCollectorStatus({ db, now: NOW, settings: SETTINGS });
  assert.deepEqual(out.artists.map((a) => a.name), ['Delia Marsh', 'Elias Thorne']);
  const max = out.artists[1];
  const ytm = conn(max, 'auto:youtubemusic');
  assert.equal(ytm.lastCollected.day, '2026-09-21');
  assert.equal(ytm.lastCollected.source, 'run');
  assert.equal(ytm.heartbeat.day, '2026-08-18');
  assert.equal(conn(max, 'team:apple').gradeLine, 'Incomplete · missing: age & gender since Aug 4');
  assert.equal(conn(max, 'auto:spotify').grade, 'stopped');
  assert.equal(max.cadence.words, 'weekly');
  const tt = conn(max, 'auto:tiktok');
  assert.equal(tt.method, 'api', 'the newest run says how it collected');
  const kit = out.artists[0];
  const fb = conn(kit, 'auto:facebook');
  assert.equal(fb.grade, 'current', '18 is normal for this account');
  assert.equal(fb.sampleLine, '18 of the 20 newest posts read (Sep 24); 3 of 20 on Sep 21');
  assert.equal(fb.lastCollected.device, 'this Mac');
  assert.equal(conn(kit, 'team:apple').gradeLine, 'Incomplete · missing: age & gender since Jul 18');
  assert.equal(conn(kit, 'import:files'), undefined);
  // Groover filed under Delia is Elias's song: set aside, flagged, never graded or counted
  assert.equal(conn(kit, 'team:groover'), undefined);
  assert.equal(kit.flags.length, 1);
  assert.equal(kit.flags[0].code, 'pitch_misfiled');
  assert.equal(Object.values(kit.counts).reduce((n, v) => n + v, 0), kit.connections.filter((c) => c.lane !== 'import').length);
  db.close();
});

test('hermetic capture-queue: Apple first with both sub-rows; Groover flagged, never a chore; G-CAP recorded', () => {
  const db = seed();
  const q = queue.loadCaptureQueue({ db, now: NOW });
  assert.equal(q.items[0].key, 'apple:demographics');
  assert.equal(q.items[0].artists.length, 2);
  assert.equal(q.items[0].artists.find((s) => s.accountId === MAX).status, 'Last saved Aug 4 · skipped on the last 6 captures');
  assert.ok(q.items.some((i) => i.key === 'pitching:dailyplaylists'));
  assert.equal(q.items.some((i) => /groover/.test(i.key)), false);
  assert.equal(q.flags.length, 1);
  assert.equal(q.flags[0].code, 'pitch_misfiled');
  assert.match(q.flags[0].line, /^The Jul 13 Groover capture was of Elias Thorne's song \(Middle of Nowhere\) but was filed under Delia Marsh/);
  assert.equal(q.gates.gcap.songPages.included, false);
  assert.match(q.status.line, /^No data window closes this week · Spotify \(Elias Thorne\): capture by Mon Oct 19/);
  db.close();
});

test('hermetic run-ledger: MrSynthman Instagram down Jul 20 – Aug 13; failures cleared automatically; umbrella runs labelled', () => {
  const db = seed();
  const out = ledger.loadRunLedger({ db, now: NOW, weeks: 12 });
  const max = out.artists.find((a) => a.accountId === MAX);
  const ig2 = max.connections.find((c) => c.key === 'auto:instagram_2');
  assert.equal(ig2.outages[0].title, 'Instagram (MrSynthman) down 24 days (Jul 20 – Aug 13) · sign-in needed · recovered with a full sample');
  assert.deepEqual(ig2.outages[0].acks, { auto: 4, dismissed: 0, open: 0 });
  const sp = max.connections.find((c) => c.key === 'auto:spotify');
  assert.equal(sp.outages[0].acks.dismissed, 1, 'acknowledged long after any success: dismissed by you');
  const kit = out.artists.find((a) => a.accountId === DELIA);
  assert.ok(kit.quietSpans.some((q) => q.from === '2026-09-15' && q.to === '2026-09-20'));
  assert.equal(out.umbrella[0].label, 'Scheduled run (all included artists)');
  assert.equal(out.umbrella[0].children.length, 1);
  db.close();
});

test('hermetic coverage-map: TikTok canary + seam, Delia switch, 3 of 20 below the ceiling is partial only when it is the week\'s best', () => {
  const db = seed();
  const m = map.loadCoverageMap({ db, now: NOW, weeks: 12 });
  const max = m.artists.find((a) => a.accountId === MAX);
  const rows = max.lanes.flatMap((l) => l.rows);
  const tt = rows.find((r) => r.key === 'auto:tiktok:account');
  const aug3 = tt.cells.find((c) => c.week === '2026-08-03');
  assert.equal(aug3.state, 'zero_read');
  assert.ok(aug3.overlays.includes('canary'));
  assert.ok(tt.cells.find((c) => c.week === '2026-08-31').overlays.includes('seam'));
  const kit = m.artists.find((a) => a.accountId === DELIA);
  const fb = kit.lanes.flatMap((l) => l.rows).find((r) => r.key === 'auto:facebook:account');
  const sep21 = fb.cells.find((c) => c.week === '2026-09-21');
  assert.equal(sep21.state, 'measured');
  assert.ok(sep21.overlays.includes('switch'));
  assert.equal(fb.cells.find((c) => c.week === '2026-09-14').state, 'measured');
  const switches = kit.lanes.flatMap((l) => l.rows).flatMap((r) => r.cells.flatMap((c) => (c.marks || []).filter((k) => k.type === 'switch')));
  assert.deepEqual(switches.map((k) => [k.day, k.from, k.to]), [['2026-09-21', 'og_likes', 'exact']]);
  assert.equal(kit.lanes.flatMap((l) => l.rows).some((r) => r.service === 'groover'), false);
  assert.equal(kit.flags[0].service, 'groover');
  const legendStates = kit.legend.flatMap((f) => f.states.map((s) => s.state));
  for (const s of legendStates) assert.ok(map.STATES.includes(s));
  assert.equal(m.caption, 'Each square is one week. Solid = collected. Click any square to see what happened.');
  db.close();
});

test('hermetic schedule-truth: switch off + scheduled runs → warning; Elias excluded and by hand', () => {
  const db = seed();
  const out = sched.loadScheduleTruth({ db, now: NOW, settings: SETTINGS, schedulerState: { nextScheduledAtMs: 1790352000000, lastRunDate: '2026-09-24' } });
  assert.equal(out.warnings[0].code, 'switch_off_but_scheduled_runs');
  const max = out.artists.find((a) => a.accountId === MAX);
  assert.equal(max.includedBySetting, false);
  assert.equal(max.behaviour, 'by_hand');
  assert.equal(out.devices.otherDevices, 0);
  db.close();
});

test('hermetic: an empty DB answers honestly (no artists, no fabricated dates) and nothing throws', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const s = status.loadCollectorStatus({ db });
  assert.deepEqual(s.artists, []);
  assert.equal(s.now, null, 'no dataset clock without data');
  assert.deepEqual(queue.loadCaptureQueue({ db }).items, []);
  assert.deepEqual(map.loadCoverageMap({ db, now: NOW }).artists, []);
  assert.deepEqual(ledger.loadRunLedger({ db, now: NOW }).artists, []);
  assert.deepEqual(sched.loadScheduleTruth({ db, now: NOW }).artists, []);
  db.close();
});

test('invariants: the unit is read-only, clock-free, IPC-free and never touches the capture contract or collection code', () => {
  for (const f of fs.readdirSync(DIR).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(DIR, f), 'utf8');
    const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(code, /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\s+(INTO|TABLE|FROM|OR|\w+\s+SET)?/i, `${f}: SQL is SELECT only`);
    assert.doesNotMatch(code, /\.run\(|\.exec\(|writeFile|appendFile|unlink|rename\(/, `${f}: no writes`);
    assert.doesNotMatch(code, /Date\.now\(\)|new Date\(\)/, `${f}: no wall clock`);
    assert.doesNotMatch(code, /ipcMain|ipc-contract|preload|require\(['"]electron['"]\)/, `${f}: no IPC`);
    assert.doesNotMatch(code, /require\([^)]*(scraper-runner|tos-guard|src\/scrapers|scheduler|collection-switch)[^)]*\)/, `${f}: no collection code`);
    const contractRequires = code.match(/require\([^)]*capture\/contract[^)]*\)/g) || [];
    for (const req of contractRequires) assert.match(req, /capture\/contract\.js/);
  }
});
