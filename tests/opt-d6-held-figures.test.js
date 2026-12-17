'use strict';

// optimize-16 held data write D6 (owner approval 2026-09-27): keep the numbers
// captures already receive. Migration 061 + write-models/held-capture-figures +
// sync-import / capture-extras / comments-mirror / spotify shaper emit.
//
// Pins: the migration applies on a fresh DB and is re-runnable; each backfill
// is exact and a no-op on a second run; captures write one reading per figure
// and a re-import never duplicates; absent is never zero.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-d6-'));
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
const held = require('../electron/v2/write-models/held-capture-figures');
const { mirrorComments, commentOutcomeRows } = require('../electron/v2/ingest/comments-mirror');
const spotify = require('../electron/capture/shapers/spotify');
const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');

const SQL_061 = fs.readFileSync(
  path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema', '061_held_capture_figures.sql'), 'utf8');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let n = 0;
function freshAccount(name = 'D6 Artist') {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `t-${n}.sqlite`));
  const accountId = `acc-d6-${n}`;
  upsertAccount({ id: accountId, name });
  return accountId;
}
function count(table, where = '1=1', ...args) {
  return getDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args).n;
}
function commit(accountId, payload) {
  const pv = buildSyncPreview(accountId, payload);
  assert.ok(!pv.error, pv.error);
  const res = commitSyncImport(accountId, pv.token);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  return { pv, res };
}
const NOW = '2026-09-27T12:00:00.000Z';

function spotifyPayload(overrides = {}) {
  return {
    platform: 'spotify', kind: 'streaming', capturedAt: '2026-09-20', source_origin: 'passive',
    period: { start: '2026-08-23', end: '2026-09-20', label: 'last_28_days' },
    account: { followers: 100, monthlyListeners: 900 },
    releases: [
      { title: 'Song A', spotifyId: 'ridA', allTimeStreams: 5000, signals: { saves28d: 93, listeners28d: 654 } },
      { title: 'Song B', spotifyId: 'ridB', allTimeStreams: 4000, signals: { saves28d: 0 } },
      { title: 'Song C', spotifyId: 'ridC', allTimeStreams: 3000, signals: {} },
    ],
    signals: {
      windows: [
        { window: '7d', label: 'Last 7 days', fromDate: '2026-09-14', toDate: '2026-09-20',
          streams: 1238, monthlyListeners: 311, saves: null, playlistAdds: 4, streamsPerListener: 3.98 },
        { window: '12mo', label: 'Last 12 months', fromDate: '2025-09-21', toDate: '2026-09-20',
          streams: 69260, monthlyListeners: 20000 },
        { window: 'unknown', streams: 5 },
      ],
      tagged: {
        ageGender: { '18-24': { female: 189, male: 291, non_binary: 0, unknown: null } },
        ageGenderWindow: '28d',
      },
    },
    ...overrides,
  };
}

// ── migration ────────────────────────────────────────────────────────────────

test('061 applies on a fresh database: three tables, and the file is re-runnable', () => {
  freshAccount();
  const db = getDb();
  for (const t of ['account_window_stats', 'audience_age_gender', 'comment_capture_outcomes']) {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t), t);
  }
  assert.equal(db.prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name='061_held_capture_figures.sql'").get().n, 1);
  // Ghost-audit shape: re-applying the newest file must not throw.
  db.exec(SQL_061);
  db.exec(SQL_061);
  // No bare ALTER, no transaction control, no prose "CREATE TABLE" in comments.
  const code = SQL_061.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/ALTER\s+TABLE/i.test(code));
  assert.ok(!/\b(BEGIN|COMMIT|ROLLBACK)\b/i.test(code));
  const prose = SQL_061.split('\n').filter((l) => l.trim().startsWith('--')).join('\n');
  assert.ok(!/CREATE\s+TABLE/i.test(prose));
});

test('061 backfill A: saves28d → release_window_stats 28-day slot, pre-fix all-time zeros withheld, song page wins, second run no-op', () => {
  const acc = freshAccount();
  const db = getDb();
  const rel = (id, title) => db.prepare(
    "INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at, payload_json) VALUES (?,?,?,?,?,?,'{}')"
  ).run(id, acc, title, `title:${title}`, NOW, NOW);
  rel('r1', 'one'); rel('r2', 'two');
  const pt = (rid, day, signals, source = 'passive', saves = null) => db.prepare(
    `INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, saves, source, payload_json)
     VALUES (?, 'spotify', ?, 1, ?, ?, ?)`).run(rid, day, saves, source, JSON.stringify({ signals }));
  pt('r1', '2026-09-20', { saves28d: 93, observedWindows: ['all-time', '28d'] });
  pt('r1', '2026-09-13', { saves28d: 0, observedWindows: ['all-time', '7d', '28d'] }); // post-fix 0 is real
  pt('r1', '2026-06-24', { saves28d: 0, observedWindows: ['all-time'] });              // pre-fix artifact
  pt('r2', '2026-06-10', { saves28d: 5, observedWindows: ['28d'] });
  pt('r2', '2026-06-18', { saves28d: 0, observedWindows: ['all-time', '28d'] });       // pre-fix artifact
  pt('r2', '2026-05-25', {}, 'imported', 1593);                                         // lifetime workbook
  // A song-page row already holds r2 / 2026-06-10.
  db.prepare(`INSERT INTO release_window_stats (account_id, release_id, platform_key, captured_at, period, metric,
    value_num, payload_json, created_at, updated_at) VALUES (?, 'r2', 'spotify', '2026-06-10', 'last_28_days', 'saves', 6, '{}', ?, ?)`)
    .run(acc, NOW, NOW);

  db.exec(SQL_061);
  const rows = db.prepare(`SELECT release_id, captured_at, value_num, json_extract(payload_json,'$.backfill') b
    FROM release_window_stats WHERE metric='saves' ORDER BY release_id, captured_at`).all()
    .map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { release_id: 'r1', captured_at: '2026-09-13', value_num: 0, b: '061' },
    { release_id: 'r1', captured_at: '2026-09-20', value_num: 93, b: '061' },
    { release_id: 'r2', captured_at: '2026-06-10', value_num: 6, b: null },
  ]);
  // The lifetime saves column is untouched.
  assert.equal(db.prepare("SELECT saves FROM release_metric_points WHERE captured_at='2026-05-25'").get().saves, 1593);
  db.exec(SQL_061);
  assert.equal(count('release_window_stats', "metric='saves'"), 3, 'second run adds nothing');
});

test('061 backfill B: one "seen on" reading per distinct DP playlist on the last capture day; twins never double-seed; API reading kept', () => {
  const acc = freshAccount();
  const db = getDb();
  const pitch = (curator, track, url, saves, date) => db.prepare(
    `INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, playlist_url, playlist_saves,
      track_title, date_pitched, status) VALUES (?, 'dailyplaylists', ?, 'PL', ?, ?, ?, ?, 'accepted')`)
    .run(acc, curator, url, saves, track, date);
  pitch('c1', 'Song A', 'https://open.spotify.com/playlist/AbC123', 307, '2026-01-30');
  pitch('c1b', 'Song A', 'https://open.spotify.com/playlist/AbC123?si=x', 309, '2026-01-30'); // twin
  pitch('c2', 'Song B', 'https://open.spotify.com/playlist/AbC123/', 310, '2026-07-10');     // latest pitch
  pitch('c3', 'Song A', 'https://open.spotify.com/playlist/Zz9', 50, '2026-02-01');
  pitch('c4', 'Song A', 'https://open.spotify.com/playlist/NoSize', null, '2026-02-01');
  db.prepare(`INSERT INTO stream_imports (id, account_id, service, row_count, error_count, created_at, payload_json)
    VALUES ('si1', ?, 'dailyplaylists', 1, 0, '2026-07-16T15:49:41.603Z', '{}')`).run(acc);
  // An API reading for Zz9 on that day already exists.
  db.prepare(`INSERT INTO playlist_follower_snapshots (account_id, platform_key, playlist_url, followers, source, captured_at)
    VALUES (?, 'spotify', 'https://open.spotify.com/playlist/Zz9', 51, 'api', date('2026-07-16T15:49:41.603Z','localtime'))`).run(acc);

  db.exec(SQL_061);
  const seeds = db.prepare(`SELECT playlist_url, playlist_id, followers, source FROM playlist_follower_snapshots
    ORDER BY playlist_url`).all().map((r) => ({ ...r }));
  assert.deepEqual(seeds, [
    { playlist_url: 'https://open.spotify.com/playlist/AbC123', playlist_id: 'AbC123', followers: 310, source: 'capture_seed' },
    { playlist_url: 'https://open.spotify.com/playlist/Zz9', playlist_id: null, followers: 51, source: 'api' },
  ]);
  db.exec(SQL_061);
  assert.equal(count('playlist_follower_snapshots'), 2, 'second run adds nothing');
});

test('061 backfill C: comment-read outcomes from raw collector output; NULL not zero; guarded once the mirror writes', () => {
  const acc = freshAccount();
  const db = getDb();
  db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at)
    VALUES ('run1', ?, 'tiktok_2', 'tiktok', 'comments', 'success', ?)`).run(acc, NOW);
  const raw = { posts: [
    { shortcode: 'p1', url: 'u1', commentCount: 12, comments: [{ id: 'a' }, { id: 'b' }],
      error: 'paginated fetch truncated at page 2: TikTok API error: 403 \nCall log: x', truncated: true },
    { shortcode: 'p2', commentCount: 0, comments: [], skipped_reason: 'zero_commentCount' },
    { shortcode: 'p3' },
    { url: 'no-id' },
  ] };
  db.prepare(`INSERT INTO raw_scrape_results (run_id, account_id, platform_key, base_platform, raw_json, captured_at)
    VALUES ('run1', ?, 'tiktok_2', 'tiktok', ?, '2026-09-21T18:07:42.608Z')`).run(acc, JSON.stringify(raw));
  db.exec(SQL_061);
  const rows = db.prepare(`SELECT external_post_id, reported_count, read_count, stop_reason, skipped_reason, truncated, run_id, source
    FROM comment_capture_outcomes ORDER BY external_post_id`).all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { external_post_id: 'p1', reported_count: 12, read_count: 2, stop_reason: 'paginated fetch truncated at page 2: TikTok API error: 403 ',
      skipped_reason: null, truncated: 1, run_id: 'run1', source: 'raw_scrape_results' },
    { external_post_id: 'p2', reported_count: 0, read_count: 0, stop_reason: null,
      skipped_reason: 'zero_commentCount', truncated: null, run_id: 'run1', source: 'raw_scrape_results' },
    { external_post_id: 'p3', reported_count: null, read_count: null, stop_reason: null,
      skipped_reason: null, truncated: null, run_id: 'run1', source: 'raw_scrape_results' },
  ]);
  db.exec(SQL_061);
  assert.equal(count('comment_capture_outcomes'), 3, 'second run adds nothing');
  // Once the mirror has written, a re-run never re-describes a read.
  mirrorComments(acc, 'tiktok_2', { saved_at: '2026-09-28T10:00:00.000Z', posts: [{ shortcode: 'p9', commentCount: 1, comments: [] }] });
  db.prepare('DELETE FROM comment_capture_outcomes WHERE source = ?').run('raw_scrape_results');
  db.exec(SQL_061);
  assert.equal(count('comment_capture_outcomes', "source='raw_scrape_results'"), 0);
});

// ── capture commit ───────────────────────────────────────────────────────────

test('Spotify capture: 7d/12mo account windows, 28-day saves in their own slot, age×gender — absent is not zero', () => {
  const acc = freshAccount();
  const { pv, res } = commit(acc, spotifyPayload());
  assert.equal(pv.preview.newHeldFigures.accountWindowStats, 6);
  assert.equal(pv.preview.newHeldFigures.ageGender, 3);
  assert.ok(res.ok);
  const db = getDb();
  const aws = db.prepare(`SELECT period, metric, value_num FROM account_window_stats
    WHERE account_id=? ORDER BY period, metric`).all(acc).map((r) => `${r.period}/${r.metric}=${r.value_num}`);
  assert.deepEqual(aws, [
    'last_12_months/listeners=20000', 'last_12_months/streams=69260',
    'last_7_days/listeners=311', 'last_7_days/playlist_adds=4', 'last_7_days/streams=1238',
    'last_7_days/streams_per_listener=3.98',
  ]);
  assert.equal(count('account_window_stats', "metric='saves'"), 0, 'a null saves is no row, never 0');
  assert.equal(count('account_window_stats', "period LIKE '%unknown%'"), 0);
  // 28-day saves: own slot; lifetime saves column stays NULL.
  const s28 = db.prepare(`SELECT r.title, w.value_num FROM release_window_stats w JOIN releases r ON r.id=w.release_id
    WHERE w.period='last_28_days' AND w.metric='saves' ORDER BY r.title`).all().map((r) => `${r.title}=${r.value_num}`);
  assert.deepEqual(s28, ['Song A=93', 'Song B=0']);
  assert.equal(count('release_metric_points', 'saves IS NOT NULL'), 0);
  // Age × gender: counts as sent; the null cell is absent; Spotify's real 0 kept.
  const ag = db.prepare('SELECT age_band, gender, listeners, period FROM audience_age_gender ORDER BY gender').all()
    .map((r) => `${r.age_band}/${r.gender}=${r.listeners}@${r.period}`);
  assert.deepEqual(ag, ['18-24/female=189@last_28_days', '18-24/male=291@last_28_days', '18-24/non_binary=0@last_28_days']);
});

test('Spotify capture: re-import (identical and new-bytes same capture) never duplicates', () => {
  const acc = freshAccount();
  commit(acc, spotifyPayload());
  const before = ['account_window_stats', 'audience_age_gender', 'release_window_stats'].map((t) => count(t));
  const pv = buildSyncPreview(acc, spotifyPayload());
  assert.equal(pv.token, null, 'identical payload is a ledger no-op');
  commit(acc, spotifyPayload({ incompleteSteps: ['x'] })); // new bytes, same capture date
  const after = ['account_window_stats', 'audience_age_gender', 'release_window_stats'].map((t) => count(t));
  assert.deepEqual(after, before);
});

test('Apple + Pandora captures: per-window artist figures, one reading each; unwindowed skipped', () => {
  const rowsA = extras.appleAccountWindowRows({ signals: {
    windows: { l28: { avgDailyListeners: 41.5, radioSpins: 12, purchases: null }, unknown: { radioSpins: 3 } },
    tagged: { windowSpans: { l28: { startDate: '2026-08-23', endDate: '2026-09-19' } } } } });
  assert.deepEqual(rowsA.map((r) => `${r.period}/${r.metric}=${r.value}:${r.fromDate}`),
    ['l28/avg_daily_listeners=41.5:2026-08-23', 'l28/radio_spins=12:2026-08-23']);
  const rowsP = extras.pandoraAccountWindowRows({ signals: { byWindow: {
    l7: { streams: 80, listeners: 20, thumbs: null, stationAdds: 0, streamsPreviousTotal: 70, streamsPercentChange: 14.3,
      dailySeries: { streams: [{ date: '2026-09-19', value: 11 }], thumbs: [] } },
    unwindowed: { streams: 999 } } } });
  assert.deepEqual(rowsP.map((r) => `${r.period}/${r.metric}=${r.value}`), ['l7/streams=80', 'l7/listeners=20', 'l7/station_adds=0']);

  const acc = freshAccount();
  commit(acc, {
    platform: 'pandora', kind: 'streaming', capturedAt: '2026-09-19', source_origin: 'passive',
    period: { label: 'l28' }, account: { monthlyListeners: 20 },
    releases: [{ title: 'Song P', allTimeStreams: 10 }],
    signals: { byWindow: { l7: { streams: 80, listeners: 20 }, l28: { streams: 300, listeners: 60 } } },
  });
  assert.equal(count('account_window_stats', "platform_key='pandora'"), 4);
  const pv2 = commit(acc, {
    platform: 'pandora', kind: 'streaming', capturedAt: '2026-09-19', source_origin: 'passive', note: 'rebytes',
    period: { label: 'l28' }, account: { monthlyListeners: 20 },
    releases: [{ title: 'Song P', allTimeStreams: 10 }],
    signals: { byWindow: { l7: { streams: 81, listeners: 20 }, l28: { streams: 300, listeners: 60 } } },
  });
  assert.ok(pv2.res.ok);
  assert.equal(count('account_window_stats', "platform_key='pandora'"), 4, 'same capture date refreshes in place');
  assert.equal(getDb().prepare("SELECT value_num v FROM account_window_stats WHERE period='l7' AND metric='streams'").get().v, 81);
});

test('Amazon source mix: new rows carry their window; unprovable window stays absent', () => {
  assert.equal(extras.amazonSourcesWindow({ platform: 'amazon', period: { label: 'last_7_days' },
    signals: { tagged: { streamSourcesByWindow: { last_7_days: [{ source: 'x' }], lifetime: [{ source: 'y' }] } } } }), 'last_7_days');
  assert.equal(extras.amazonSourcesWindow({ platform: 'amazon', period: { label: 'last_7_days' },
    signals: { tagged: { streamSourcesByWindow: { lifetime: [{ source: 'y' }] } } } }), 'lifetime');
  assert.equal(extras.amazonSourcesWindow({ platform: 'amazon', period: { label: 'last_7_days' },
    signals: { tagged: { streamSourcesByWindow: { lifetime: [{ source: 'y' }], last_28_days: [{ source: 'z' }] } } } }), null);
  assert.equal(extras.amazonSourcesWindow({ platform: 'amazon', period: { label: 'x' },
    signals: { tagged: { streamSourcesByWindow: { unknown: [{ source: 'y' }] } } } }), null);

  const acc = freshAccount();
  commit(acc, {
    platform: 'amazon', kind: 'streaming', capturedAt: '2026-09-20', source_origin: 'passive',
    period: { label: 'last_7_days' }, account: {},
    sources: { streamSources: [{ source: 'Alexa', percentage: 40 }] },
    signals: { tagged: { streamSourcesByWindow: { last_7_days: [{ source: 'Alexa', percentage: 40 }] } } },
  });
  const r = getDb().prepare("SELECT json_extract(payload_json,'$.window') w FROM audience_sources WHERE platform_key='amazon'").get();
  assert.equal(r.w, 'last_7_days');
});

test('Daily Playlists capture: one dated reading per playlist; a same-day seed/API reading is never overwritten', () => {
  const acc = freshAccount();
  const db = getDb();
  db.prepare(`INSERT INTO playlist_follower_snapshots (account_id, platform_key, playlist_url, followers, source, captured_at)
    VALUES (?, 'spotify', 'https://open.spotify.com/playlist/Api1', 500, 'api', '2026-09-20')`).run(acc);
  const sub = (track, url, saves) => ({ curatorName: 'Cur', playlistName: 'PL', playlistUrl: url, playlistSaves: saves,
    trackTitle: track, datePitched: '2026-09-01', status: 'accepted' });
  const payload = { platform: 'dailyplaylists', kind: 'pitching', capturedAt: '2026-09-20', submissions: [
    sub('A', 'https://open.spotify.com/playlist/Pl1?si=abc', 120),
    sub('B', 'https://open.spotify.com/playlist/Pl1', 120),
    sub('C', 'https://open.spotify.com/playlist/Api1', 505),
    sub('D', 'https://open.spotify.com/playlist/NoSz', null),
  ] };
  commit(acc, payload);
  const rows = db.prepare('SELECT playlist_url, followers, source, captured_at FROM playlist_follower_snapshots ORDER BY playlist_url')
    .all().map((r) => `${r.playlist_url.split('/').pop()}=${r.followers}:${r.source}@${r.captured_at}`);
  assert.deepEqual(rows, ['Api1=500:api@2026-09-20', 'Pl1=120:capture@2026-09-20']);
  // A later capture adds a new dated point.
  commit(acc, { ...payload, capturedAt: '2026-09-27', submissions: [sub('A', 'https://open.spotify.com/playlist/Pl1', 125)] });
  assert.equal(count('playlist_follower_snapshots', "playlist_url LIKE '%Pl1'"), 2);
});

// ── comment mirror + write-model guards ─────────────────────────────────────

test('comment mirror writes one outcome per post, insert-only; absent stays NULL', () => {
  const acc = freshAccount();
  const snap = { saved_at: '2026-09-28T10:00:00.000Z', posts: [
    { shortcode: 'x1', commentCount: 5, comments: [{ id: 1 }], error: 'no comment API response after clicking Comments tab' },
    { id: 'x2', comments: [] },
    { caption: 'no id' },
  ] };
  assert.equal(commentOutcomeRows(snap).length, 2);
  mirrorComments(acc, 'facebook_2', snap);
  mirrorComments(acc, 'facebook_2', snap);
  const rows = getDb().prepare(`SELECT external_post_id, base_platform, reported_count, read_count, stop_reason, source
    FROM comment_capture_outcomes ORDER BY external_post_id`).all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { external_post_id: 'x1', base_platform: 'facebook', reported_count: 5, read_count: 1,
      stop_reason: 'no comment API response after clicking Comments tab', source: 'comments_mirror' },
    { external_post_id: 'x2', base_platform: 'facebook', reported_count: null, read_count: 0, stop_reason: null, source: 'comments_mirror' },
  ]);
});

test('write-models return null (never throw) without a database and without a figure', () => {
  freshAccount();
  assert.equal(held.upsertAccountWindowStat({ accountId: 'a', platformKey: 'spotify', capturedAt: '2026-09-20',
    period: 'last_7_days', metric: 'saves', value: null }), null);
  assert.equal(held.upsertAudienceAgeGender({ accountId: 'a', platformKey: 'spotify', capturedAt: '2026-09-20',
    ageBand: '18-24', gender: 'female', listeners: '' }), null);
  assert.equal(held.normalizePlaylistUrl('https://open.spotify.com/playlist/AbC?si=1'), 'https://open.spotify.com/playlist/AbC');
  closeDatabase();
  assert.equal(held.upsertReleaseSaves28d({ accountId: 'a', releaseId: 'r', capturedAt: '2026-09-20', value: 3 }), null);
  assert.equal(held.insertCommentCaptureOutcome({ accountId: 'a', platformKey: 'x', basePlatform: 'x',
    externalPostId: 'p', capturedAt: NOW }), null);
});

// ── shaper emit ──────────────────────────────────────────────────────────────

test('Spotify shaper emits the gender-by-age cross-tab it already received, with that response\'s window', () => {
  const st = spotify.createState();
  for (const { envelope } of replayFixtures('spotify')) spotify.shape(toShaperEvent(envelope), st);
  const p = spotify.buildPayload(st);
  const ag = p.signals.tagged.ageGender;
  assert.ok(ag && ag['18-24'], 'cross-tab present');
  assert.deepEqual(ag['18-24'], { female: 189, male: 291, non_binary: 6, unknown: 18 });
  assert.equal(p.signals.tagged.ageGenderWindow, '28d');
  // No gender-by-age response → no key (absent, not an empty zero grid).
  const st2 = spotify.createState();
  const p2 = spotify.buildPayload(st2);
  assert.equal(p2.signals.tagged.ageGender, undefined);
});
