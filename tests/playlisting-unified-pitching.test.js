'use strict';

// Integration Phase D — Unified cross-platform pitching view.
//
// (A) READ MODEL — loadPlaylisting now returns `platformBreakdown`: one entry
//     per pitching platform with captured aggregates (pitched/accepted/
//     placements/acceptance), the dashboard's OWN total for honest captured-vs-
//     true reconciliation (Groover responseFeed.total, SubmitHub songs
//     submitted, Daily Playlists dpHeaderStats.submissions), and the per-platform
//     stat block each capture branch deferred displaying. Additive — the existing
//     summary/submissions/filters are unchanged.
// (B) VIEW — renderPlaylistingView renders a "Pitching by platform" section from
//     vm.platformBreakdown with reconciliation badges + per-platform stats, and
//     omits the section honestly when empty.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

// ── (A) READ MODEL ──────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-unified-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { insertStreamImport } = require('../electron/v2/write-models/releases');
const {
  upsertPitchSubmission, upsertPitchBandStats, upsertPitchSongStats, upsertPitchArtistStats,
} = require('../electron/v2/write-models/pitches');
const { loadPlaylisting } = require('../electron/v2/read-models/playlisting-read-model');

let _c = 0;
function freshDb() { closeDatabase(); _c++; return bootstrap(path.join(TEST_BASE, `t-${_c}.sqlite`)); }
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seed() {
  freshDb();
  upsertAccount({ id: 'acc-pl', name: 'Elias Thorne III' });
  const sub = (platformKey, status, i) => upsertPitchSubmission({
    accountId: 'acc-pl', platformKey, status,
    curatorName: `Cur ${platformKey}${i}`, playlistName: `List ${i}`, trackTitle: 'Paper Lanterns',
    datePitched: '2026-05-01', source: 'passive',
  });
  // groover: 3 captured (1 accepted, 1 rejected, 1 pending)
  sub('groover', 'accepted', 1); sub('groover', 'rejected', 2); sub('groover', 'pending', 3);
  // submithub: 2 captured (1 accepted, 1 pending)
  sub('submithub', 'accepted', 1); sub('submithub', 'pending', 2);
  // dailyplaylists: 5 captured (2 accepted, 3 pending)
  sub('dailyplaylists', 'accepted', 1); sub('dailyplaylists', 'accepted', 2);
  sub('dailyplaylists', 'pending', 3); sub('dailyplaylists', 'pending', 4); sub('dailyplaylists', 'pending', 5);

  // Groover band stats + response-feed completeness (true total 12 > captured 3).
  upsertPitchBandStats({
    accountId: 'acc-pl', platformKey: 'groover', capturedAt: '2026-06-15',
    feedbacks: 10, shared: 4, sharePromise: 2, contacted: 8, source: 'passive',
    payload: { responseFeed: { total: 12, captured: 3, complete: false } },
  });
  // SubmitHub song + artist stats (artist songs submitted = 5 > captured 2).
  upsertPitchSongStats({ accountId: 'acc-pl', platformKey: 'submithub', slug: 's1', trackTitle: 'A', artistName: 'Elias Thorne III', popularityScore: 30, approvedCount: 1, approvalPct: 50, capturedAt: '2026-06-15' });
  upsertPitchSongStats({ accountId: 'acc-pl', platformKey: 'submithub', slug: 's2', trackTitle: 'B', artistName: 'Elias Thorne III', popularityScore: 12, approvedCount: 0, approvalPct: 0, capturedAt: '2026-06-15' });
  upsertPitchArtistStats({ accountId: 'acc-pl', platformKey: 'submithub', artistName: 'Elias Thorne III', songs: 5, approved: 2, approvalPct: 40, spentPremium: 30, spentStandard: 10, capturedAt: '2026-06-15' });
  // Daily Playlists header KPIs (true total 176 > captured 5) + per-song summary.
  insertStreamImport({
    accountId: 'acc-pl', service: 'dailyplaylists', fileHash: 'dp-1', rowCount: 5, sourceOrigin: 'passive',
    payload: {
      kind: 'pitching',
      dpHeaderStats: { songs: 4, submissions: 176, approved: 20, pending: 12 },
      dpSongSummaries: [{ track: 'Paper Lanterns', collaborators: 'feat. X', approved: 3, pending: 2, declined: 1 }],
    },
    createdAt: '2026-06-15T00:00:00.000Z',
  });
}

test('read model: platformBreakdown shapes all 3 platforms with captured + true-total reconciliation', () => {
  seed();
  const vm = loadPlaylisting('acc-pl');
  const pb = vm.platformBreakdown;
  assert.ok(Array.isArray(pb));
  // Order: most-captured first → dailyplaylists(5), groover(3), submithub(2).
  assert.deepEqual(pb.map((p) => p.platformKey), ['dailyplaylists', 'groover', 'submithub']);

  const g = pb.find((p) => p.platformKey === 'groover');
  assert.equal(g.captured.total, 3);
  assert.equal(g.captured.placements, 1);
  assert.equal(g.captured.acceptanceRate, 50); // 1 accepted of 2 resolved
  assert.equal(g.trueTotal, 12);               // responseFeed.total
  assert.equal(g.reconciled, false);           // captured 3 < 12
  assert.equal(g.stats.kind, 'groover');
  assert.equal(g.stats.feedbacks, 10);
  assert.equal(g.stats.responseFeed.total, 12);

  const s = pb.find((p) => p.platformKey === 'submithub');
  assert.equal(s.captured.total, 2);
  // submithub-reconcile-unit-mismatch: trueTotal is intentionally NULL for
  // SubmitHub — songs_count (5) and submission_count (2) are different units, so
  // comparing them produced a misleading "All N captured" badge (captured 70 ≥
  // 7 songs → "All 7 captured"). The per-song detail still surfaces via
  // s.stats.songsTracked below.
  assert.equal(s.trueTotal, null);
  assert.equal(s.reconciled, null);            // null trueTotal → no reconcile badge
  assert.equal(s.stats.kind, 'submithub');
  assert.equal(s.stats.songsTracked, 2);
  assert.equal(s.stats.artists.length, 1);
  assert.equal(s.stats.artists[0].spentPremium, 30);

  const d = pb.find((p) => p.platformKey === 'dailyplaylists');
  assert.equal(d.captured.total, 5);
  assert.equal(d.trueTotal, 176);              // dpHeaderStats.submissions
  assert.equal(d.reconciled, false);           // captured 5 of 176
  assert.equal(d.stats.kind, 'dailyplaylists');
  assert.equal(d.stats.headerStats.submissions, 176);
  assert.equal(d.stats.songSummaries.length, 1);
  assert.equal(d.stats.songSummaries[0].declined, 1);
});

test('read model: existing summary/submissions/filters keys are unchanged (additive)', () => {
  seed();
  const vm = loadPlaylisting('acc-pl');
  assert.ok(Array.isArray(vm.summary) && vm.summary.length >= 3);
  assert.equal(vm.summary[0].label, 'Total pitched');
  assert.equal(vm.summary[0].value, 10);       // 3 + 2 + 5
  assert.equal(vm.submissions.length, 10);
  assert.ok(vm.filters && Array.isArray(vm.filters.platforms));
});

test('read model: a fresh account has an empty platformBreakdown (honest)', () => {
  freshDb();
  upsertAccount({ id: 'acc-empty', name: 'Nobody' });
  const vm = loadPlaylisting('acc-empty');
  assert.deepEqual(vm.platformBreakdown, []);
});

// ── (B) VIEW RENDER ─────────────────────────────────────────────────────────
async function loadView() {
  const mod = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js'));
  return mod.renderPlaylistingView;
}

function vmWithBreakdown(breakdown) {
  return {
    summary: [{ label: 'Total pitched', value: '10', sub: null }],
    funnel: { submitted: 10, responded: 0, accepted: 0, placed: 0 },
    filters: { statuses: [], platforms: [], tracks: [] },
    submissions: [],
    platformBreakdown: breakdown,
  };
}

// A mapped breakdown in the shape adapter.mapPlatformBreakdown emits. The DP
// song name carries < & ' to prove escaping at the render edge.
function mappedBreakdown() {
  return [
    {
      platformKey: 'dailyplaylists', label: 'Daily Playlists',
      capturedTotal: '5', capturedTotalNum: 5, placements: '2', acceptanceRate: '40%',
      reconcile: { tone: 'warn', text: 'Captured 5 of 176', source: 'Daily Playlists dashboard' },
      stats: {
        kind: 'dailyplaylists',
        rows: [{ label: 'Submissions', value: '176' }, { label: 'Approved', value: '20' }],
        songSummaries: [{ track: `Cooler <Than> & 'Me'`, collaborators: 'feat. X', approved: '3', pending: '2', declined: '1' }],
      },
    },
    {
      platformKey: 'groover', label: 'Groover',
      capturedTotal: '3', capturedTotalNum: 3, placements: '1', acceptanceRate: '50%',
      reconcile: { tone: 'warn', text: 'Captured 3 of 12', source: 'Groover responses' },
      stats: {
        kind: 'groover',
        rows: [{ label: 'Feedbacks', value: '10' }],
        responseFeed: { complete: false, text: '3 of 12 responses loaded' },
      },
    },
  ];
}

// 2026-09-25 optimize-16 w2b1 (u25): the CAPTURE chip row and its ghost chips
// are retired with the Pitch Desk. The 1.6 Follow-ups tab states the same
// facts as TRUTH CARDS (what each platform's own page said at its last
// capture, beside our records) and a freshness row that names a platform that
// was never captured. These three tests pin that replacement.
test('view: truth cards print the platform’s own figures beside our records, escaped, never summed', async () => {
  const render = await loadView();
  const { mapTruth } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'adapter.js'));
  const truth = mapTruth([
    { platformKey: 'dailyplaylists', label: 'Daily Playlists', capturedAt: '2026-07-16T15:49:41Z', captured: { total: 5, accepted: 2, rejected: 2, pending: 1 },
      trueTotal: 176, stats: { kind: 'dailyplaylists', headerStats: { songs: 2, submissions: 176, approved: 40, pending: 3 }, songSummaries: [{ track: 'Cooler <Than>', approved: 2, pending: 1, declined: 2 }] } },
    { platformKey: 'groover', label: 'Groover', capturedAt: '2026-07-13', captured: { total: 3, accepted: 1, rejected: 2, pending: 0 },
      trueTotal: 12, stats: { kind: 'groover', feedbacks: 9, shared: 2, responseFeed: { total: 12, captured: 3, complete: false } } },
  ]);
  const row = (id, platformKey, statusKey) => ({ id, twinIds: [id], curator: 'C', playlist: 'P' + id, platformKey, platformName: platformKey, statusKey, track: 'Cooler <Than>', trackKey: 'cooler than', datePitched: '2026-07-10', source: 'extension' });
  const submissions = [row('1', 'dailyplaylists', 'accepted'), row('2', 'dailyplaylists', 'accepted'), row('3', 'dailyplaylists', 'rejected'), row('4', 'dailyplaylists', 'rejected'), row('5', 'dailyplaylists', 'pending'),
    row('6', 'groover', 'accepted'), row('7', 'groover', 'rejected'), row('8', 'groover', 'rejected')];
  const html = render({ filters: { statuses: [], platforms: [] }, submissions, truth }, { artistName: 'Elias Thorne III' });
  assert.match(html, /Daily Playlists says/);
  assert.match(html, /Groover says/);
  assert.match(html, /Our records: 5 · 2 approved; the dashboard says 176 · 40 approved · every song agrees/);
  assert.match(html, /Our records hold 3 of the 12 responses · 1 approved · 2 declined\./);
  assert.ok(!/\b181\b|\b188\b/.test(html), 'platform totals are never added to our counts');
  assert.ok(!html.includes('<Than>'), 'song names escaped');
});

test('view: a platform with pitches but no capture gets no truth card; the freshness row says "not captured"', async () => {
  const render = await loadView();
  const submissions = [{ id: '1', twinIds: ['1'], curator: 'C', playlist: 'P', platformKey: 'submithub', platformName: 'SubmitHub', statusKey: 'pending', track: 'S', trackKey: 's', datePitched: '', source: 'csv' }];
  const html = render({ filters: { statuses: [], platforms: [] }, submissions, truth: {} }, { artistName: 'Test' });
  assert.ok(!/SubmitHub says/.test(html), 'no card for an uncaptured platform');
  assert.match(html, /Statuses can be no newer than your last captures: SubmitHub not captured\./);
});

test('view: the retired capture chips never render', async () => {
  const render = await loadView();
  const html = render(vmWithBreakdown(mappedBreakdown()), { artistName: 'Elias Thorne III', pitchdeskCaptureOpen: ['dailyplaylists', 'groover'] });
  assert.ok(!/pd-capture-chips|pd-capture-ghost|pl-pb-kpis/.test(html));
});

test('view: no platformBreakdown → CAPTURE section omitted honestly', async () => {
  const render = await loadView();
  const html = render(vmWithBreakdown([]), { artistName: 'Elias Thorne III' });
  assert.ok(!html.includes('pd-capture-chips'), 'section omitted when empty');
});

// ── §11 Ghost platform chips ─────────────────────────────────────────────────

test('view: ghost card CTA and label are HTML-escaped', async () => {
  const render = await loadView();
  const ghostBreakdown = [{
    platformKey: 'groover', label: 'Groover <Evil>', isGhost: true, cta: '<script>bad</script>',
  }];
  const html = render(vmWithBreakdown(ghostBreakdown), { artistName: 'Test' });
  assert.ok(!html.includes('<script>bad'), 'ghost CTA raw script not present');
  assert.ok(!html.includes('<Evil>'), 'ghost label angle brackets not raw');
});

test('read model: amazon absent from platformBreakdown when no amazon_album_pitches rows', () => {
  seed(); // seeds groover + submithub + dailyplaylists, NO amazon rows
  const vm = loadPlaylisting('acc-pl');
  assert.ok(!vm.platformBreakdown.find((p) => p.platformKey === 'amazon'), 'amazon absent without rows');
});
