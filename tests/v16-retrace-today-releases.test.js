'use strict';

// tests/v16-retrace-today-releases.test.js — 2026-10-01 RT-FIX, the confirmed
// real bugs from the 1.6 data re-trace (docs/RETRACE-1.6.md):
//   today-1     Today's "N captures to do" summed each artist's queue, so a
//               gesture shared by both artists counted twice (6 + 4 = 10 over
//               a workspace queue of 6). It must equal the workspace queue.
//   today-2     the per-artist Coverage row counted one per tile while its ⓘ
//               counted sources (chip.accounts, imports left out).
//   releases-1  the Releases grid's "+87 Spotify this week" dropped the
//               figure's date and its "11 of 12 tracks" partial mark.
// Revision 1 (critic RTC-1..5): the Needs-you capture list collapses a shared
// capture into one row and its "+N more" subtracts distinct captures; the
// row's counts name their unit; readerText follows the combined totals.
//
// Every row below is a SYNTHETIC fixture on an in-memory node:sqlite DB (two
// artists named "Artist One" / "Artist Two", round numbers); nothing here is
// a product value.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
const Q = require('../electron/v2/read-models/presentation/collection/capture-queue.js');

const R = (rel) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel));

const ONE = 'acc-one';
const TWO = 'acc-two';
const NOW = '2026-09-25T15:00:00Z';

// The union of the collector-status and weekly-brief columns these modules read.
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
CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT, scraped_at TEXT,
  followers INTEGER, followers_source TEXT, monthly_listeners INTEGER, recent_posts_sampled INTEGER, payload_json TEXT);
CREATE TABLE release_metric_points (account_id TEXT, release_id TEXT, platform_key TEXT, captured_at TEXT, streams INTEGER,
  source TEXT, payload_json TEXT);
CREATE TABLE releases (id TEXT PRIMARY KEY, account_id TEXT, title TEXT, release_date TEXT);
CREATE TABLE stream_imports (id TEXT PRIMARY KEY, account_id TEXT, service TEXT, created_at TEXT, source_origin TEXT,
  row_count INTEGER DEFAULT 0, payload_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE audience_demographics (account_id TEXT, platform_key TEXT, captured_at TEXT, dimension TEXT);
CREATE TABLE audience_geo (account_id TEXT, platform_key TEXT, captured_at TEXT, scope TEXT);
CREATE TABLE release_geo (account_id TEXT, platform_key TEXT, captured_at TEXT);
CREATE TABLE release_sources (account_id TEXT, platform_key TEXT, captured_at TEXT);
CREATE TABLE posts (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT, post_type TEXT,
  caption TEXT, url TEXT, published_at TEXT, deleted_at TEXT);
CREATE TABLE post_metric_points (post_id INTEGER, account_id TEXT, captured_at TEXT, views INTEGER, likes INTEGER);
CREATE TABLE health_events (id TEXT PRIMARY KEY, occurred_at TEXT, source TEXT, error_code TEXT, account_id TEXT,
  platform_key TEXT, message TEXT, detail_json TEXT DEFAULT '{}', acknowledged_at TEXT);
CREATE TABLE sync_local_identity (id TEXT PRIMARY KEY, peer_id TEXT, device_label TEXT);
CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY, device_label TEXT);
CREATE TABLE pitch_submissions (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, track_title TEXT,
  date_pitched TEXT, date_resolved TEXT, status TEXT);
CREATE TABLE pitch_status_events (id TEXT PRIMARY KEY, account_id TEXT, platform_key TEXT, track_title TEXT, playlist_name TEXT,
  old_status TEXT, new_status TEXT, occurred_at TEXT, seen INTEGER DEFAULT 0, acknowledged_at TEXT);
CREATE TABLE goals (id TEXT PRIMARY KEY, account_id TEXT, type TEXT, title TEXT, target REAL, window_unit TEXT,
  window_anchor TEXT, marker TEXT, platform TEXT, metric_key TEXT, baseline_value REAL, baseline_at TEXT, status TEXT,
  created_at TEXT, archived_at TEXT);
CREATE TABLE journal_notes (id TEXT PRIMARY KEY, account_id TEXT, scope_type TEXT, scope_ref TEXT, body TEXT,
  pinned INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT, deleted_at TEXT, payload_json TEXT);
`;

// Both artists: an Apple capture that keeps skipping age & gender (ONE shared
// gesture — "Apple age & gender" — in the workspace queue, owed by both), and
// Artist One alone: an overdue Daily Playlists check-in. Workspace queue = 2;
// the per-artist queues are 2 and 1, so the old sum said 3.
// opts.sharedSongGeo (RT-FIX rev1, RTC-1): both artists also owe a stale
// Apple song-geography capture — a shared gesture NOT raised in What's
// missing, so it lands in BOTH artists' captureNext lists. Workspace = 3.
function seed(opts = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const ins = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  };
  ins('accounts', { id: ONE, name: 'Artist One' });
  ins('accounts', { id: TWO, name: 'Artist Two' });
  for (const id of [ONE, TWO]) {
    ins('personas', { id: `p-${id}`, account_id: id, name: id, is_primary: 1 });
    ins('account_platforms', { account_id: id, platform_key: 'instagram', base_platform: 'instagram', username: `${id}-ig`, persona_id: `p-${id}` });
    for (const [i, d] of ['2026-09-07', '2026-09-14', '2026-09-21'].entries()) {
      ins('daily_snapshots', { account_id: id, platform_key: 'instagram', base_platform: 'instagram', snapshot_date: d, scraped_at: `${d}T18:00:00.000Z`, followers: 1000 + i * 10, followers_source: 'exact' });
      ins('stream_imports', { id: `ap-${id}-${d}`, account_id: id, service: 'apple', created_at: `${d}T18:30:00.000Z`, source_origin: 'passive', payload_json: JSON.stringify({ incompleteSteps: ['gender', 'age'] }) });
    }
    ins('audience_demographics', { account_id: id, platform_key: 'apple', captured_at: '2026-08-01', dimension: 'age' });
    ins('audience_demographics', { account_id: id, platform_key: 'apple', captured_at: '2026-08-01', dimension: 'gender' });
  }
  // Artist One has a second Instagram account: ONE chip, TWO sources (today-2).
  ins('account_platforms', { account_id: ONE, platform_key: 'instagram_2', base_platform: 'instagram', username: 'one-second-ig', persona_id: `p-${ONE}` });
  for (const [i, d] of ['2026-09-07', '2026-09-14', '2026-09-21'].entries()) {
    ins('daily_snapshots', { account_id: ONE, platform_key: 'instagram_2', base_platform: 'instagram', snapshot_date: d, scraped_at: `${d}T18:05:00.000Z`, followers: 500 + i * 5, followers_source: 'exact' });
  }
  ins('stream_imports', { id: 'dp-one', account_id: ONE, service: 'dailyplaylists', created_at: '2026-07-16T15:00:00.000Z', source_origin: 'passive', payload_json: '{}' });
  if (opts.sharedSongGeo) {
    for (const id of [ONE, TWO]) ins('release_geo', { account_id: id, platform_key: 'apple', captured_at: '2026-08-01' });
  }
  return db;
}

function stubApi(db, opts = {}, shape = null) {
  const prev = globalThis.window;
  globalThis.window = {
    api: {
      v2: { workspace: { load: async () => ({ roster: { now: NOW, artists: [{ id: ONE, name: 'Artist One' }, { id: TWO, name: 'Artist Two' }] } }) } },
      briefing: {
        weekly: async (accountId, o) => {
          const b = B.loadWeeklyBrief(db, { accountId, now: NOW, ...(o || {}), ...opts });
          return shape ? shape(accountId, b) : b;
        },
      },
    },
  };
  return () => { if (prev === undefined) delete globalThis.window; else globalThis.window = prev; };
}

test('today-1 · the synthetic DB reproduces the shape: one gesture shared by both artists, per-artist totals over-count it', () => {
  const db = seed();
  const ws = Q.loadCaptureQueue({ db, now: NOW });
  const shared = ws.items.filter((i) => (i.artists || []).length > 1);
  assert.ok(shared.length >= 1, 'at least one workspace item is owed by both artists');
  const one = B.loadWeeklyBrief(db, { accountId: ONE, now: NOW, role: 'writer' });
  const two = B.loadWeeklyBrief(db, { accountId: TWO, now: NOW, role: 'writer' });
  const sum = one.needsYou.captureTotal + two.needsYou.captureTotal;
  assert.equal(sum, ws.items.length + shared.length, 'the old per-artist sum counted each shared gesture twice');
  db.close();
});

test('today-1 · Today\'s "captures to do" equals the workspace capture queue (a shared gesture counts once)', async () => {
  const db = seed();
  const restore = stubApi(db);
  try {
    const { loadTodayBriefVM } = await R('adapters/today-brief-adapter.js');
    const vm = await loadTodayBriefVM({ role: 'writer' });
    const ws = Q.loadCaptureQueue({ db, now: NOW });
    assert.ok(ws.items.length > 0);
    assert.equal(vm.needsYou.captureTotal, ws.items.length);
    assert.equal(vm.masthead.lead.captures, ws.items.length);
    const words = ws.items.length === 1 ? '1 capture to do' : `${ws.items.length} captures to do`;
    assert.match(vm.masthead.leadText, new RegExp(words));
    // 1.9 Plan D Task 5: the capture tile prints the same number, for the
    // whole workspace (All artists) and for each artist the shell can choose,
    // against the shell's own queue (the sidebar's source).
    await R('screens/today/widgets/index.js');
    const { captureTileModel } = await R('screens/today/widgets/desk-capture.js');
    const { capturesLeft } = await R('layout/bell-model.js');
    assert.equal(captureTileModel(vm.needsYou.captureQueue, { artistId: null }).left, ws.items.length);
    for (const id of [ONE, TWO]) {
      assert.equal(captureTileModel(vm.needsYou.captureQueue, { artistId: id }).left, capturesLeft(ws, { artistId: id }).total, id);
    }
  } finally {
    restore();
    db.close();
  }
});

test('today-2 · the Coverage row counts sources like its own ⓘ: chip.accounts, imports left out', async () => {
  await R('screens/today/widgets/index.js');
  const { coverageGrid, deskCoverageRender } = await R('screens/today/widgets/desk-coverage.js');
  // Task 13: the brief band's coverage row is gone; the Coverage tile counts (desk-coverage.js).
  const artistCoverageCounts = (chips) => coverageGrid({ coverageByArtist: [{ artistId: ONE, artistName: 'Artist One', chips }], missing: [] }).rows[0].counts;
  // Elias-shaped chips from the re-trace: Facebook/Instagram/TikTok/YouTube carry
  // two accounts each, one import chip, plus single-account sources.
  const chips = [
    { platform: 'facebook', name: 'Facebook', grade: 'current', lane: 'auto', accounts: 2 },
    { platform: 'instagram', name: 'Instagram', grade: 'current', lane: 'auto', accounts: 2 },
    { platform: 'tiktok', name: 'TikTok', grade: 'current', lane: 'auto', accounts: 2 },
    { platform: 'youtube', name: 'YouTube', grade: 'current', lane: 'auto', accounts: 2 },
    { platform: null, name: 'Imported files', grade: 'current', lane: 'import', accounts: 1 },
    { platform: 'amazon', name: 'Amazon Music', grade: 'current', lane: 'team', accounts: 1 },
    { platform: 'apple', name: 'Apple Music', grade: 'incomplete', lane: 'team', accounts: 1 },
    { platform: 'spotify', name: 'Spotify', grade: 'stopped', lane: 'auto', accounts: 1 },
  ];
  assert.deepEqual(artistCoverageCounts(chips), { current: 9, needs: 1, stopped: 1 });
  // A chip without an accounts field is one source, never zero.
  assert.deepEqual(artistCoverageCounts([{ platform: 'x', grade: 'missing', lane: 'team' }]), { current: 0, needs: 1, stopped: 0 });

  // End to end: the row on the synthetic DB agrees with the read model's summary.
  const db = seed();
  const brief = B.loadWeeklyBrief(db, { accountId: ONE, now: NOW });
  const s = brief.coverage.summary;
  const all = brief.coverage.all || [];
  assert.ok(all.some((c) => c.lane !== 'import' && c.accounts > 1), 'a chip stands for more than one source');
  const tiles = all.filter((c) => c.lane !== 'import' && c.grade === 'current').length;
  assert.notEqual(tiles, s.current, 'one-per-tile (the old count) disagrees with the summary');
  const counts = artistCoverageCounts(brief.coverage.all || []);
  assert.equal(counts.current, s.current);
  assert.equal(counts.needs, s.needCapture);
  assert.equal(counts.stopped, s.stopped);
  // 1.9 Plan D Task 7: the Coverage desk tile counts the same sources.
  const grid = coverageGrid({ coverageByArtist: [{ artistId: ONE, artistName: 'Artist One', chips: all }], missing: [] });
  assert.deepEqual(grid.rows[0].counts, { current: s.current, needs: s.needCapture, stopped: s.stopped });
  const tile = deskCoverageRender(grid);
  assert.match(tile, new RegExp('>' + s.current + ' ' + (s.current === 1 ? 'source current' : 'sources current')));
  db.close();
});

test('today-2 · count words name the unit (sources), singular and plural', async () => {
  await R('screens/today/widgets/index.js');
  const { coverageGrid, deskCoverageRender } = await R('screens/today/widgets/desk-coverage.js');
  const html = deskCoverageRender(coverageGrid({
    coverageByArtist: [{ artistId: ONE, artistName: 'Artist One', summary: 's', chips: [
      { platform: 'facebook', name: 'Facebook', grade: 'current', lane: 'auto', accounts: 2 },
      { platform: 'apple', name: 'Apple Music', grade: 'incomplete', lane: 'team', accounts: 1 },
    ] }],
    missing: [],
  }));
  assert.match(html, />2 sources current · 1 needs a capture</);
});

test('today-1 · Needs-you lists a shared capture ONCE with both artists, and "+N more" is total minus distinct captures shown (RTC-1)', async () => {
  const db = seed({ sharedSongGeo: true });
  const restore = stubApi(db);
  try {
    const one = B.loadWeeklyBrief(db, { accountId: ONE, now: NOW, role: 'writer' });
    const two = B.loadWeeklyBrief(db, { accountId: TWO, now: NOW, role: 'writer' });
    const shared = 'apple:song-geo';
    assert.ok(one.needsYou.captureNext.some((r) => r.key === shared) && two.needsYou.captureNext.some((r) => r.key === shared),
      'the synthetic DB reproduces it: the shared capture sits in both artists\' lists');
    const ws = Q.loadCaptureQueue({ db, now: NOW });
    const { loadTodayBriefVM } = await R('adapters/today-brief-adapter.js');
    const vm = await loadTodayBriefVM({ role: 'writer' });
    assert.equal(vm.needsYou.captureTotal, ws.items.length);
    const keys = vm.needsYou.captureNext.map((r) => r.key);
    assert.equal(new Set(keys).size, keys.length, 'one row per capture');
    const row = vm.needsYou.captureNext.find((r) => r.key === shared);
    assert.deepEqual(row.artists.map((a) => a.artistName), ['Artist One', 'Artist Two']);
    // Task 13: the brief band's rows and "+N more" are gone; the capture tile
    // prints the one count (each capture once, a shared one once).
    await R('screens/today/widgets/index.js');
    const { deskCaptureBody } = await R('screens/today/widgets/desk-capture.js');
    const html = deskCaptureBody(vm.needsYou.captureQueue, { artistId: null, role: 'writer' });
    assert.match(html, new RegExp('data-num-value="' + ws.items.length + '"'));
  } finally {
    restore();
    db.close();
  }
});

test('today-1 · RTC2-5: a shared capture held back from one artist\'s list still shows every artist it covers', async () => {
  const db = seed({ sharedSongGeo: true });
  const shared = 'apple:song-geo';
  // Artist Two's copy is cut from captureNext (as the per-artist cap or a
  // What's missing raise does) but stays in its captureAll.
  const restore = stubApi(db, {}, (accountId, b) => {
    if (accountId !== TWO) return b;
    return { ...b, needsYou: { ...b.needsYou, captureNext: (b.needsYou.captureNext || []).filter((r) => r.key !== shared) } };
  });
  try {
    const two = B.loadWeeklyBrief(db, { accountId: TWO, now: NOW, role: 'writer' });
    assert.ok(two.needsYou.captureAll.some((i) => i.key === shared), 'the shared gesture is in Artist Two\'s full queue');
    const { loadTodayBriefVM } = await R('adapters/today-brief-adapter.js');
    const vm = await loadTodayBriefVM({ role: 'writer' });
    const row = vm.needsYou.captureNext.find((r) => r.key === shared);
    assert.ok(row, 'the shared row is listed (from Artist One)');
    assert.deepEqual(row.artists.map((a) => a.artistName), ['Artist One', 'Artist Two']);
  } finally {
    restore();
    db.close();
  }
});

test('today-1 · a brief without captureAll (older read model) still counts, by its own total (RTC-4 fallback)', async () => {
  const db = seed();
  const restore = stubApi(db, {}, (accountId, b) => {
    if (accountId !== TWO) return b;
    const ny = { ...b.needsYou };
    delete ny.captureAll;
    return { ...b, needsYou: ny };
  });
  try {
    const one = B.loadWeeklyBrief(db, { accountId: ONE, now: NOW, role: 'writer' });
    const two = B.loadWeeklyBrief(db, { accountId: TWO, now: NOW, role: 'writer' });
    const { loadTodayBriefVM } = await R('adapters/today-brief-adapter.js');
    const vm = await loadTodayBriefVM({ role: 'writer' });
    const expected = new Set(one.needsYou.captureAll.map((i) => i.key)).size + two.needsYou.captureTotal;
    assert.ok(two.needsYou.captureTotal > 0);
    assert.equal(vm.needsYou.captureTotal, expected);
  } finally {
    restore();
    db.close();
  }
});

test('today-1 · the combined lead\'s readerText uses the combined totals, and a reader sees it as leadText (RTC-5)', async () => {
  const db = seed();
  for (const role of ['writer', 'reader']) {
    const restore = stubApi(db);
    try {
      const { loadTodayBriefVM } = await R('adapters/today-brief-adapter.js');
      const vm = await loadTodayBriefVM({ role });
      const L = vm.masthead.lead;
      const n = L.captures;
      assert.ok(n > 0);
      assert.match(L.readerText, new RegExp(`waiting on ${n} team capture${n === 1 ? '' : 's'}$`));
      assert.ok(L.readerText.startsWith(L.text.split(' · ')[0]), 'same unusual-move count as the writer sentence');
      assert.equal(vm.masthead.leadText, role === 'reader' ? L.readerText : L.text);
    } finally {
      restore();
    }
  }
  db.close();
});

test('releases-1 · the grid line dates the Spotify 7-day figure and marks a partial album', async () => {
  const { buildCatalogReport } = await R('screens/music/catalog/report-model.js');
  const { renderDiscographyView } = await R('screens/music/catalog/view.js');
  // Synthetic release_metric_points: a 3-track album; on the newest Spotify
  // day one track has lifetime streams but no own 7-day figure (as with
  // "Music Was the Tether" on Sep 20 in the re-trace).
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const ins = db.prepare('INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, payload_json) VALUES (?,?,?,?,?,?)');
  const tracks = ['t1', 't2', 't3'];
  for (const [i, day] of ['2026-09-13', '2026-09-20'].entries()) {
    tracks.forEach((t, k) => {
      const own = i === 1 && t === 't3' ? null : 10 + k + i;
      ins.run(ONE, t, 'spotify', `${day}T12:00:00.000Z`, 1000 * (k + 1) + i * 30, JSON.stringify(own == null ? {} : { last7dStreams: own }));
    });
  }
  const readings = db.prepare("SELECT release_id, substr(captured_at,1,10) AS d, streams, json_extract(payload_json,'$.last7dStreams') AS own FROM release_metric_points WHERE platform_key='spotify' ORDER BY d")
    .all().map((r) => ({ releaseId: r.release_id, at: r.d, streams: r.streams, own7d: r.own == null ? null : r.own }));
  db.close();
  const { streams } = require('./_numbers17-streams.cjs');
  const releases = [{
    id: 'alb', title: 'Album', releaseType: 'Album', releaseDate: '2025-01-10T00:00:00Z', meta: 'Album · 2025', isGroup: true,
    members: tracks.map((id) => ({ id })),
    ...streams({ spotify: { lifetime: 6090, gain: 90, span: 7, tracks: { read: 3, fresh: 3, measured: 2, total: 3 } } }, { coverageOf: 1, tracksTotal: 3, tracksWithReading: 3, gainMeasured: 2 }),
  }];
  const report = buildCatalogReport({ releases, readings, today: '2026-09-27' });
  const row = report.rows.find((r) => r.id === 'alb');
  assert.ok(row && row.week, 'the Spotify cross-check still exists for the heat table');
  assert.deepEqual(row.week.partial, { n: 2, of: 3 });
  const vm = { summary: [], sourceMix: [], releases, serviceDates: [], report, reportState: 'ok' };
  const ctx = { artistName: 'Artist One', collectRole: 'writer', discographySort: 'week', mediaCache: {}, catalogViewMode: 'grid' };
  const html = renderDiscographyView(vm, ctx);
  // numbers-17: the card's gain is the combined figure with the partial mark;
  // Spotify's own 7-day week is not the card's number.
  assert.match(html, /<span class="gx-gain-n n(?: catgr-raise)?"[^>]*>\+90<\/span><span class="gx-gain-u">streams gained<\/span>/);
  // 1.9 Plan D Releases Task 5: every track has a lifetime reading (a full
  // ring, 3 of 3), but the gain covers 2 of 3, so the sub-line stays.
  assert.match(html, /aria-label="3 of 3 tracks reported"/);
  assert.match(html, /<span class="gx-sub">(?:<span class="gx-seg">[^<]*<\/span> ?)*<span class="gx-seg">[^<]*2 of 3 tracks[^<]*<\/span>/);
  assert.doesNotMatch(html, /Spotify this week/, 'never an undated "this week"');
  assert.doesNotMatch(html, /Spotify 7 days to/, 'the toolbar no longer leads with Spotify’s week');
  assert.equal(String(row.week.n) === '90', false, 'the card is not the Spotify week');
});

test('releases-1 · the grid status line is the combined gain and total, scoped to one service when filtered', async () => {
  const { _internals } = await R('screens/music/catalog/view.js');
  const { streams } = require('./_numbers17-streams.cjs');
  const line = _internals._gridStatusLine;
  const r = { id: 'x', ...streams({ spotify: { lifetime: 1000, gain: 5, span: 7 }, applemusic: { lifetime: 500, gain: 20, span: 9 } }, { coverageOf: 2 }) };
  const report = { ok: true, endDay: '2026-09-20', rows: [{ id: 'x', week: { n: 5, day: '2026-09-20' } }] };
  assert.equal(line(r, report), '+25 streams across 2 services, over 7–9 days · 1,500 in total');
  assert.match(line(r, report, 'applemusic'), /^\+20 streams/);
  assert.equal(line({ id: 'x' }, report), '', 'no facts → no claim');
});
