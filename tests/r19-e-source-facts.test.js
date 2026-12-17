'use strict';

// 1.9 Plan E task 7 (B9, main-process half): every number a read model hands
// the renderer carries `sourceFacts` — how it was read, when, by which Mac,
// the day its data runs through, its precision and its basis — beside the
// figures that were already there. Plan B's source card draws them.
//
// The "no figure changed" guard compares each read model's output, with every
// `sourceFacts` key removed, to tests/fixtures/r19-e-source-facts-base.json:
// the same outputs recorded from this fixture at commit ebdf7587, before any
// read model was touched (R19E_RECORD=1 rewrites it; never do that to make a
// failure go away).

const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('r19-e-source-facts');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

// Every read model below reads the clock (Central "today", generatedAt): pin it.
const NOW = '2026-11-13T15:00:00.000Z';
mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');
const { upsertRelease } = require('../electron/v2/write-models/releases');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');
const { upsertAudienceDemographic } = require('../electron/v2/write-models/audience');
const { createGoal } = require('../electron/v2/write-models/goals');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');
const { loadDiscography, _aliasMetricPlatformKeys, _normalizeStreams } = require('../electron/v2/read-models/discography-read-model');
const WS = require('../electron/v2/read-models/presentation/weekly-streams');
const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');
const { loadAudienceDemographics } = require('../electron/v2/read-models/audience-read-model');
const { loadGoals } = require('../electron/v2/read-models/goals-read-model');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

const FIXTURE = path.join(__dirname, 'fixtures', 'r19-e-source-facts-base.json');
const ACC = 'acc-sf';
const REL = 'rel-sf-a';
const FACT_KEYS = ['basis', 'capturedAt', 'capturedBy', 'dataThrough', 'dataThroughBasis', 'precision', 'source'];

// A Spotify reading as a Mac before 1.9 wrote it: none of the Task 6 stamp keys.
const OLD_SPOTIFY_ROW = Object.freeze({
  release_id: REL, platform_key: 'spotify', captured_at: '2026-10-01', streams: 1000, source: 'passive',
  payload_json: JSON.stringify({ period: 'ltd', last7dStreams: null, signals: {}, streamsBasis: 'lifetime' }),
});

let POST_ID = null;

function build() {
  closeDatabase();
  bootstrap(path.join(BASE, 'fixture.db'));
  const db = getDb();
  upsertAccount({ id: ACC, name: 'Source Facts' });
  for (const pk of ['spotify', 'youtubemusic', 'instagram']) upsertPlatform({ accountId: ACC, platformKey: pk, username: `sf_${pk}` });
  db.prepare("INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at) VALUES ('self', 'peer-a', 'org-1', 'MacBook', ?)").run(NOW);
  db.prepare("INSERT INTO sync_peers (peer_id, org_id, device_label, first_seen_at) VALUES ('peer-b', 'org-1', 'Mac mini', ?)").run(NOW);

  upsertRelease({ id: REL, accountId: ACC, title: 'Song A', canonicalKey: 'title:song a', releaseDate: '2026-09-01' });
  const rmp = (r) => db.prepare(
    'INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?,?,?,?,?,?,?)',
  ).run(r.release_id, ACC, r.platform_key, r.captured_at, r.streams, r.source, r.payload_json);
  rmp(OLD_SPOTIFY_ROW);
  rmp({ release_id: REL, platform_key: 'spotify', captured_at: '2026-11-03', streams: 1400, source: 'passive',
    payload_json: JSON.stringify({ streamsBasis: 'lifetime', dataThrough: '2026-11-03', dataThroughBasis: 'reported', readAt: '2026-11-04T08:00:00.000Z', readBy: 'peer-a' }) });
  // The newest Spotify reading was taken on the teammate's Mac and synced here.
  rmp({ release_id: REL, platform_key: 'spotify', captured_at: '2026-11-10', streams: 1500, source: 'passive',
    payload_json: JSON.stringify({ streamsBasis: 'lifetime', dataThrough: '2026-11-10', dataThroughBasis: 'reported', readAt: '2026-11-11T08:00:00.000Z', readBy: 'peer-b' }) });
  // YouTube Music as 1.8.3 stamped a scrape: source 'api' beside payload 'scraped'.
  rmp({ release_id: REL, platform_key: 'youtubemusic', captured_at: '2026-11-03', streams: 3800, source: 'api', payload_json: JSON.stringify({ source: 'scraped' }) });
  rmp({ release_id: REL, platform_key: 'youtubemusic', captured_at: '2026-11-12', streams: 3900, source: 'api', payload_json: JSON.stringify({ source: 'scraped' }) });

  const snap = (pk, day, at, s) => upsertDailySnapshot({ accountId: ACC, platformKey: pk, snapshotDate: day, scrapedAt: at, snapshot: s });
  snap('spotify', '2026-11-05', '2026-11-05T09:00:00.000Z', { monthly_listeners: 900, listeners: 900, window_label: 'last_28_days' });
  snap('spotify', '2026-11-08', '2026-11-08T09:00:00.000Z', { monthly_listeners: 950, listeners: 950, window_label: 'last_28_days' });
  snap('spotify', '2026-11-11', '2026-11-11T09:00:00.000Z', { monthly_listeners: 990, listeners: 990, window_label: 'last_28_days' });
  snap('instagram', '2026-11-01', '2026-11-01T14:00:00.000Z', { followers: 4000, followers_source: 'rounded', followers_displayed: 4000 });
  snap('instagram', '2026-11-06', '2026-11-06T14:00:00.000Z', { followers: 4100, followers_source: 'rounded', followers_displayed: 4100 });
  snap('instagram', '2026-11-12', '2026-11-12T14:00:00.000Z', { followers: 4200, followers_source: 'rounded', followers_displayed: 4200 });

  for (const [bucket, pct] of [['18-24', 40], ['25-34', 60]]) {
    upsertAudienceDemographic({ accountId: ACC, platformKey: 'spotify', capturedAt: '2026-11-10T07:00:00.000Z', period: '28day', dimension: 'age', bucket, pct, source: 'passive' });
  }

  createGoal({ accountId: ACC, type: 'metric_target', title: 'Instagram 5K', target: 5000, windowUnit: 'month', windowAnchor: '2026-12-31',
    platform: 'instagram', metricKey: 'followers', createdAt: '2026-11-01T00:00:00.000Z' });

  const p = upsertPost({ accountId: ACC, platformKey: 'instagram', post: { id: 'ig-1', type: 'reel', caption: 'A reel', date: '2026-11-01T12:00:00.000Z', url: 'https://www.instagram.com/reel/ig-1/' } });
  POST_ID = p.id;
  upsertMetricPoint({ postId: POST_ID, capturedAt: '2026-11-02T10:00:00.000Z', likes: 50, comments: 5, views: 1000 });
  upsertMetricPoint({ postId: POST_ID, capturedAt: '2026-11-12T10:00:00.000Z', likes: 80, comments: 9, views: 2000 });
}

function weekly() {
  const rows = _aliasMetricPlatformKeys(getDb().prepare(
    'SELECT release_id, platform_key, captured_at, streams, source, payload_json FROM release_metric_points WHERE release_id = ? ORDER BY captured_at ASC',
  ).all(REL));
  return WS.weeklyStreamsChange(WS.lanesFromPoints(_normalizeStreams(rows), REL), { windowDays: 7 });
}
const discography = () => loadDiscography(ACC);
const hub = () => loadTrendsHub(ACC, { rangeDays: 30 });
const audience = () => loadAudienceDemographics(ACC);
const goals = () => loadGoals(ACC);
const dashboard = () => loadDashboard(ACC);
const postDetail = () => loadPostDetail(ACC, POST_ID);

const MODELS = { discography, weekly, hub, audience, goals, dashboard, postDetail };

build();

// The entry that carries the number in each read model (fixed in Step 1).
const CASES = [
  ['discography platformTotals', () => discography().releases[0].platformTotals[0]],
  ['weekly streams service row', () => weekly().perPlatform[0]],
  ['trends hub per-service entry', () => hub().metrics.streamsPerPlatform.perPlatform[0]],
  ['audience headline', () => audience().platforms[0]],
  ['goal progress', () => goals().goals[0]],
  ['dashboard platform tile', () => dashboard().platformCards[0]],
  ['post detail latest point', () => postDetail().post.latest],
  // 1.9 D Content Task 6: the Content list row, from the same latest point.
  ['post history row', () => loadPostHistory(ACC, { limit: 50, offset: 0 }).posts[0]],
];

const sf = () => require('../electron/v2/read-models/presentation/source-facts');

function stripFacts(v) {
  if (Array.isArray(v)) return v.map(stripFacts);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (k !== 'sourceFacts') out[k] = stripFacts(x);
    return out;
  }
  return v;
}
const plain = (v) => JSON.parse(JSON.stringify(v));

if (process.env.R19E_RECORD === '1') {
  const out = {};
  for (const [name, fn] of Object.entries(MODELS)) out[name] = plain(stripFacts(fn()));
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  fs.writeFileSync(FIXTURE, `${JSON.stringify(out, null, 2)}\n`);
}

for (const [name, get] of CASES) {
  test(`${name} carries source facts`, () => {
    const entry = get();
    assert.ok(entry && entry.sourceFacts, `${name}: no sourceFacts`);
    assert.deepEqual(Object.keys(entry.sourceFacts).sort(), FACT_KEYS);
  });
}

test('a reading from before Task 6 says null for what was not recorded', () => {
  const f = sf().sourceFactsForReading(OLD_SPOTIFY_ROW, { peerLabel: () => null });
  assert.deepEqual(f, { source: 'passive', capturedAt: null, capturedBy: null, dataThrough: '2026-10-01', dataThroughBasis: 'reported', precision: 'exact', basis: 'lifetime' });
});

test('a reading synced from a teammate names the Mac that read it', () => {
  const spotify = discography().releases[0].platformTotals.find((p) => p.platformKey === 'spotify');
  assert.deepEqual(spotify.sourceFacts, {
    source: 'passive', capturedAt: '2026-11-11T08:00:00.000Z', capturedBy: { peerId: 'peer-b', label: 'Mac mini' },
    dataThrough: '2026-11-10', dataThroughBasis: 'reported', precision: 'exact', basis: 'lifetime',
  });
  const row = hub().metrics.streamsPerPlatform.perPlatform.find((p) => p.platformKey === 'spotify');
  assert.deepEqual(row.sourceFacts.capturedBy, { peerId: 'peer-b', label: 'Mac mini' });
  const w = weekly().perPlatform.find((p) => p.platform === 'spotify');
  assert.equal(w.sourceFacts.capturedAt, '2026-11-11T08:00:00.000Z');
  assert.equal(w.sourceFacts.capturedBy.peerId, 'peer-b');
  // This Mac's own reading names this Mac (its label from sync_local_identity).
  const label = sf().peerLabels(getDb());
  assert.equal(label('peer-a'), 'MacBook');
  assert.equal(label('peer-b'), 'Mac mini');
  assert.equal(label('peer-unknown'), null, 'a Mac this one has never seen has no label');
  assert.deepEqual(sf().sourceFactsForReading({ ...OLD_SPOTIFY_ROW, payload_json: JSON.stringify({ readBy: 'peer-zz', readAt: '2026-10-02T00:00:00.000Z' }) }, { peerLabel: label }).capturedBy,
    { peerId: 'peer-zz', label: null });
});

test('YouTube Music says rounded', () => {
  const ytm = discography().releases[0].platformTotals.find((p) => p.platformKey === 'youtubemusic');
  assert.equal(ytm.sourceFacts.precision, 'rounded');
  assert.equal(ytm.sourceFacts.source, 'scrape', 'the honest word, though the legacy provenance stays api');
  assert.equal(ytm.provenance, 'api');
  assert.equal(ytm.sourceFacts.capturedAt, null, 'never the captured_at day of a streaming row');
  assert.equal(ytm.sourceFacts.dataThroughBasis, 'read-day');
  const left = hub().metrics.streamsPerPlatform.leftOut.find((p) => p.platformKey === 'youtubemusic');
  assert.equal(left.sourceFacts.precision, 'rounded');
  assert.equal(weekly().perPlatform.find((p) => p.platform === 'youtubemusic').sourceFacts.precision, 'rounded');
});

test('a daily snapshot, a post point and an audience window state only what was recorded', () => {
  const { sourceFactsForSnapshot, sourceFactsForPostPoint } = sf();
  assert.deepEqual(sourceFactsForSnapshot({
    platform_key: 'instagram', snapshot_date: '2026-11-12', scraped_at: '2026-11-12T14:00:00.000Z',
    payload_json: JSON.stringify({ followers_source: 'rounded' }),
  }, { peerLabel: () => null }), {
    source: 'scrape', capturedAt: '2026-11-12T14:00:00.000Z', capturedBy: null,
    dataThrough: '2026-11-12', dataThroughBasis: 'read-day', precision: 'rounded', basis: null,
  });
  // An import was never captured; a bare-day scraped_at is not an instant.
  const imp = sourceFactsForSnapshot({ platform_key: 'instagram', snapshot_date: '2026-10-01', scraped_at: '2026-10-01T00:00:00.000Z', payload_json: '{"source":"workbook-backfill"}' });
  assert.equal(imp.source, 'imported');
  assert.equal(imp.capturedAt, null);
  assert.equal(imp.dataThroughBasis, null);
  assert.equal(sourceFactsForSnapshot({ platform_key: 'spotify', snapshot_date: '2026-10-01', scraped_at: '2026-10-01', payload_json: '{}' }).capturedAt, null);
  assert.equal(sourceFactsForSnapshot({ platform_key: 'spotify', snapshot_date: '2026-10-01', scraped_at: '2026-10-01T09:00:00Z', payload_json: '{}' }).dataThroughBasis, 'read-day',
    'a snapshot states no data-through day: it is the day the page was read');
  assert.equal(sourceFactsForSnapshot({ platform_key: 'instagram', snapshot_date: '2026-10-01', scraped_at: '2026-10-01T09:00:00Z', payload_json: '{"followers_source":"exact"}' }).source, null,
    "'exact' is written by both a scrape and the Spotify Web API, so it names no source");
  assert.deepEqual(sourceFactsForPostPoint({ captured_at: '2026-11-12T10:00:00.000Z', payload_json: '{}' }), {
    source: null, capturedAt: '2026-11-12T10:00:00.000Z', capturedBy: null,
    dataThrough: '2026-11-12', dataThroughBasis: 'read-day', precision: 'exact', basis: null,
  });
  const a = audience().platforms[0].sourceFacts;
  assert.deepEqual(a, { source: 'passive', capturedAt: '2026-11-10T07:00:00.000Z', capturedBy: null, dataThrough: null, dataThroughBasis: null, precision: 'exact', basis: 'window' });
});

test('sourceFacts never enters a stored row', () => {
  for (const fn of Object.values(MODELS)) fn();
  const db = getDb();
  for (const t of ['release_metric_points', 'daily_snapshots', 'post_metric_points', 'audience_demographics', 'goals']) {
    const hit = db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE payload_json LIKE '%sourceFacts%'`).get().n;
    assert.equal(hit, 0, t);
  }
});

test('no figure in any of the seven read models changed', () => {
  const base = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(Object.keys(base).sort(), Object.keys(MODELS).sort());
  for (const [name, fn] of Object.entries(MODELS)) {
    let out = plain(stripFacts(fn()));
    // 1.9 D Today Task 7 added the counted spark to the catalog card. Those two
    // keys are new, not a changed figure: strip them so the guard still says no
    // existing figure moved (the fixture is not regenerated).
    if (name === 'discography') out = stripCountedSpark(out);
    // 1.9 D Content Task 14 adds post detail's commentRead (a new key, pinned in
    // r19-d-content-detail-gate); this fixture has no comment-read outcome, so
    // it is null here, and every recorded figure beside it stays as recorded.
    if (name === 'postDetail') {
      assert.equal(out.commentRead, null, 'postDetail: no outcome row gives commentRead null');
      delete out.commentRead;
    }
    assert.deepEqual(out, base[name], `${name}: an output changed beside sourceFacts`);
  }
});

function stripCountedSpark(out) {
  const summary = (out.summary || []).map((card) => {
    if (!card || card.key !== 'catalog') return card;
    const { countedGainSpark, countedGainSparkLeftOut, ...rest } = card;
    return rest;
  });
  return { ...out, summary };
}

// ---- Fix round 1: a second fixture (built after the guard, so the recorded
// outputs above are untouched) ------------------------------------------------
// A corrected follower cell, a follower series on two tiers whose newest day is
// the lower one, and a Spotify listener snapshot.

const ACC2 = 'acc-sf2';
let built2 = false;
function build2() {
  if (built2) return;
  built2 = true;
  closeDatabase();
  bootstrap(path.join(BASE, 'fixture-2.db'));
  const db = getDb();
  upsertAccount({ id: ACC2, name: 'Source Facts Two' });
  for (const pk of ['spotify', 'instagram', 'facebook']) upsertPlatform({ accountId: ACC2, platformKey: pk, username: `sf2_${pk}` });
  const snap = (pk, day, s) => upsertDailySnapshot({ accountId: ACC2, platformKey: pk, snapshotDate: day, scrapedAt: `${day}T14:00:00.000Z`, snapshot: s });
  // Facebook: exact og_likes days, then a rounded "13K" day as the newest.
  snap('facebook', '2026-11-01', { followers: 13602, followers_source: 'og_likes' });
  snap('facebook', '2026-11-03', { followers: 13620, followers_source: 'og_likes' });
  snap('facebook', '2026-11-04', { followers: 13650, followers_source: 'og_likes' });
  snap('facebook', '2026-11-05', { followers: 13000, followers_source: 'rounded', followers_displayed: 13000 });
  // Instagram: the newest cell is a rounded scrape the owner corrected by hand.
  snap('instagram', '2026-11-01', { followers: 4000, followers_source: 'rounded' });
  snap('instagram', '2026-11-03', { followers: 4100, followers_source: 'rounded' });
  snap('instagram', '2026-11-05', { followers: 4200, followers_source: 'rounded' });
  // Spotify monthly listeners: the page was read that day; no day was stated.
  snap('spotify', '2026-11-04', { monthly_listeners: 950, listeners: 950 });
  snap('spotify', '2026-11-05', { monthly_listeners: 990, listeners: 990 });
  createGoal({ accountId: ACC2, type: 'metric_target', title: 'Instagram 10K', target: 10000, windowUnit: 'month', windowAnchor: '2026-12-31',
    platform: 'instagram', metricKey: 'followers', createdAt: '2026-11-01T00:00:00.000Z' });
  db.prepare(`INSERT INTO corrections (kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, created_at)
              VALUES ('value', ?, 'instagram', 'followers', '2026-11-05', 4200, 4321, ?)`).run(ACC2, NOW);
}

const CORRECTED_FACTS = { source: 'manual', capturedAt: null, capturedBy: null, dataThrough: '2026-11-05', dataThroughBasis: null, precision: 'exact', basis: null };

test('fix 1: hub follower facts describe the day behind the figure, not a dropped lower-tier day', () => {
  build2();
  const fb = loadTrendsHub(ACC2, { rangeDays: 30 }).metrics.followers.perPlatform.find((e) => e.platformKey === 'facebook');
  const last = fb.points[fb.points.length - 1];
  assert.notEqual(last.date, '2026-11-05', 'the rounded day is filtered out of the series');
  assert.equal(fb.sourceFacts.dataThrough, last.date);
  assert.equal(fb.sourceFacts.capturedAt, `${last.date}T14:00:00.000Z`);
  assert.equal(fb.sourceFacts.precision, 'exact');
  assert.equal(fb.sourceFacts.source, 'scrape');
});

test('fix 2: a streaming snapshot states no day, so its basis is the day it was read', () => {
  build2();
  const card = loadDashboard(ACC2).platformCards.find((c) => c.platform === 'spotify');
  assert.equal(card.sourceFacts.dataThrough, '2026-11-05');
  assert.equal(card.sourceFacts.dataThroughBasis, 'read-day');
  const listeners = loadTrendsHub(ACC2, { rangeDays: 30 }).metrics.monthlyListeners.perPlatform.find((e) => e.platformKey === 'spotify');
  assert.equal(listeners.sourceFacts.dataThroughBasis, 'read-day');
  const { sourceFactsForSnapshot } = sf();
  assert.equal(sourceFactsForSnapshot({ platform_key: 'spotify', snapshot_date: '2026-11-05', scraped_at: '2026-11-05T14:00:00Z',
    payload_json: JSON.stringify({ dataThroughBasis: 'reported' }) }).dataThroughBasis, 'reported', 'a stored basis is used');
});

test('fix 3: a corrected figure was typed, not read: no read instant, no reading Mac, no basis', () => {
  build2();
  const card = loadDashboard(ACC2).platformCards.find((c) => c.platform === 'instagram');
  assert.equal(card.followers, 4321);
  assert.deepEqual(card.sourceFacts, CORRECTED_FACTS);
  const goal = loadGoals(ACC2).goals[0];
  assert.equal(goal.matched, 4321);
  assert.deepEqual(goal.sourceFacts, CORRECTED_FACTS);
  const ig = loadTrendsHub(ACC2, { rangeDays: 30 }).metrics.followers.perPlatform.find((e) => e.platformKey === 'instagram');
  assert.equal(ig.currentValue, 4321);
  assert.deepEqual(ig.sourceFacts, CORRECTED_FACTS);
});

test('fix 3: a rounded K/M import in the hub says rounded', () => {
  build2();
  const db = getDb();
  upsertPlatform({ accountId: ACC2, platformKey: 'tiktok', username: 'sf2_tiktok' });
  upsertDailySnapshot({ accountId: ACC2, platformKey: 'tiktok', snapshotDate: '2026-11-02', scrapedAt: '2026-11-02T00:00:00.000Z',
    snapshot: { followers: 12000, source: 'imported', rounded: { followers: true } } });
  const tk = loadTrendsHub(ACC2, { rangeDays: 30 }).metrics.followers.perPlatform.find((e) => e.platformKey === 'tiktok');
  assert.ok(tk, 'the imported series is drawn');
  assert.equal(tk.sourceFacts.source, 'imported');
  assert.equal(tk.sourceFacts.precision, 'rounded');
  db.prepare("DELETE FROM daily_snapshots WHERE account_id = ? AND platform_key = 'tiktok'").run(ACC2);
});

test('an unknown basis word is not recorded as a window', () => {
  const { sourceFactsForReading } = sf();
  const row = (p) => ({ ...OLD_SPOTIFY_ROW, payload_json: JSON.stringify(p) });
  assert.equal(sourceFactsForReading(row({ streamsBasis: 'something-new' })).basis, null);
  assert.equal(sourceFactsForReading(row({ streamsBasis: 'lifetime' })).basis, 'lifetime');
  assert.equal(sourceFactsForReading(row({ window_label: 'last_28_days' })).basis, 'window');
  assert.equal(sourceFactsForReading(row({ window_label: 'l28' })).basis, 'window');
});

// ── Final review fix wave: newestFacts and the audience window's source word ──

test('newestFacts: a dated reading beats an undated one, in either list order', () => {
  const { newestFacts } = sf();
  const dated = { dataThrough: '2026-11-02', capturedAt: '2026-11-02T09:00:00.000Z' };
  const undated = { dataThrough: null, capturedAt: null };
  assert.equal(newestFacts([dated, undated]), dated);
  assert.equal(newestFacts([undated, dated]), dated);
  const undatedRead = { dataThrough: null, capturedAt: '2026-11-12T09:00:00.000Z' };
  assert.equal(newestFacts([undatedRead, dated]), dated, 'dataThrough is compared first');
});

test('newestFacts: later dataThrough wins, then later capturedAt, then a capturedAt over none', () => {
  const { newestFacts } = sf();
  const early = { dataThrough: '2026-10-30', capturedAt: '2026-11-12T09:00:00.000Z' };
  const late = { dataThrough: '2026-11-02', capturedAt: '2026-11-02T09:00:00.000Z' };
  assert.equal(newestFacts([late, early]), late);
  assert.equal(newestFacts([early, late]), late);
  const am = { dataThrough: '2026-11-02', capturedAt: '2026-11-02T08:00:00.000Z' };
  const pm = { dataThrough: '2026-11-02', capturedAt: '2026-11-02T20:00:00.000Z' };
  assert.equal(newestFacts([pm, am]), pm);
  assert.equal(newestFacts([am, pm]), pm);
  const noRead = { dataThrough: '2026-11-02', capturedAt: null };
  assert.equal(newestFacts([noRead, am]), am);
  assert.equal(newestFacts([am, noRead]), am);
  const tieA = { dataThrough: '2026-11-02', capturedAt: '2026-11-02T08:00:00.000Z', tag: 'a' };
  const tieB = { dataThrough: '2026-11-02', capturedAt: '2026-11-02T08:00:00.000Z', tag: 'b' };
  assert.equal(newestFacts([tieA, tieB]), tieA, 'a full tie keeps the first');
});

test('newestFacts: an empty list and nulls give null', () => {
  const { newestFacts } = sf();
  assert.equal(newestFacts([]), null);
  assert.equal(newestFacts([null, undefined]), null);
  assert.equal(newestFacts(null), null);
});

test('an audience window stored with the legacy word extension says passive', () => {
  const { sourceFactsForAudienceWindow } = sf();
  const row = (source) => ({ platform_key: 'apple', captured_at: '2026-10-28T09:00:00.000Z', period: 'ltd', source, payload_json: '{}' });
  assert.equal(sourceFactsForAudienceWindow(row('extension')).source, 'passive');
  assert.equal(sourceFactsForAudienceWindow(row('passive')).source, 'passive');
  assert.equal(sourceFactsForAudienceWindow(row('api')).source, 'api');
  assert.equal(sourceFactsForAudienceWindow(row('something-new')).source, null);
  assert.equal(sourceFactsForAudienceWindow(row(null)).source, null);
});
