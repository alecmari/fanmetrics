'use strict';

// release-18 insights — the 90-day vs 365-day long trend (read-models/_long-trends.js)
// and its additive `longTrends` field on the dashboard read model.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  LONG_TREND_RULES, compareAverages, gaugeTrend, levelTrend, flowTrend,
} = require('../electron/v2/read-models/_long-trends');

const DAY = 86_400_000;
const dayStr = (anchor, back) => new Date(Date.parse(`${anchor}T00:00:00Z`) - back * DAY).toISOString().slice(0, 10);

// A running total sampled every `step` days for `days` days back from the anchor,
// gaining `early` a day before the last 90 days and `late` a day inside them.
function gaugeSeries(anchor, days, { step = 7, start = 1000, early = 10, late = 10 } = {}) {
  const pts = [];
  for (let back = days; back >= 0; back -= step) {
    const t = days - back;
    const lateDays = Math.max(0, t - (days - 90));
    const earlyDays = t - lateDays;
    pts.push({ date: dayStr(anchor, back), value: start + early * earlyDays + late * lateDays });
  }
  if (pts[pts.length - 1].date !== anchor) {
    const t = days;
    pts.push({ date: anchor, value: start + early * (t - 90) + late * 90 });
  }
  return pts;
}

const ANCHOR = '2026-10-20';

// ── compareAverages ─────────────────────────────────────────────────────────

test('compareAverages: up / down / flat with a one-decimal percent', () => {
  assert.deepEqual(compareAverages(12, 10), { direction: 'up', pct: 20 });
  assert.deepEqual(compareAverages(8, 10), { direction: 'down', pct: -20 });
  assert.deepEqual(compareAverages(10.4, 10), { direction: 'flat', pct: 4 });
  assert.deepEqual(compareAverages(10.333, 10), { direction: 'flat', pct: 3.3 });
});

test('compareAverages: a zero baseline has no percent; the sign of recent decides', () => {
  assert.deepEqual(compareAverages(3, 0), { direction: 'up', pct: null });
  assert.deepEqual(compareAverages(-1, 0), { direction: 'down', pct: null });
  assert.deepEqual(compareAverages(0, 0), { direction: 'flat', pct: null });
});

test('compareAverages: a smaller loss than usual reads as up (relative to |baseline|)', () => {
  const r = compareAverages(-2, -4);
  assert.equal(r.direction, 'up');
  assert.equal(r.pct, 50);
});

test('compareAverages: non-finite input → no direction', () => {
  assert.deepEqual(compareAverages(NaN, 3), { direction: null, pct: null });
});

// ── gauge (followers) ───────────────────────────────────────────────────────

test('gaugeTrend: no data → not ready, reason no-data', () => {
  const r = gaugeTrend([], { anchor: ANCHOR });
  assert.equal(r.ready, false);
  assert.equal(r.reason, 'no-data');
  assert.equal(r.direction, null);
});

test('gaugeTrend: under 180 days of history → hidden (short-history)', () => {
  const r = gaugeTrend(gaugeSeries(ANCHOR, 179), { anchor: ANCHOR });
  assert.equal(r.ready, false);
  assert.equal(r.reason, 'short-history');
  assert.equal(r.historyDays, 179);
  assert.equal(r.needDays, LONG_TREND_RULES.MIN_HISTORY_DAYS);
});

test('gaugeTrend: exactly 180 days of history is enough; baseline is the history that exists', () => {
  const r = gaugeTrend(gaugeSeries(ANCHOR, 180, { step: 1, early: 10, late: 20 }), { anchor: ANCHOR });
  assert.equal(r.ready, true);
  assert.equal(r.baseline.days, 180);
  assert.equal(r.recent.value, 20);
  assert.equal(r.baseline.value, 15); // (90×10 + 90×20) ÷ 180
  assert.equal(r.direction, 'up');
  assert.equal(r.pct, 33.3);
});

test('gaugeTrend: average DAILY GAIN, not the level — a steady account reads flat', () => {
  const r = gaugeTrend(gaugeSeries(ANCHOR, 400, { step: 7, start: 50_000, early: 12, late: 12 }), { anchor: ANCHOR });
  assert.equal(r.ready, true);
  assert.equal(r.direction, 'flat');
  assert.ok(Math.abs(r.recent.value - 12) < 1e-9);
  assert.ok(Math.abs(r.baseline.value - 12) < 1e-9);
});

test('gaugeTrend: a slowdown reads down with its percent', () => {
  const r = gaugeTrend(gaugeSeries(ANCHOR, 365, { step: 1, early: 20, late: 10 }), { anchor: ANCHOR });
  assert.equal(r.ready, true);
  assert.equal(r.direction, 'down');
  // baseline (275×20 + 90×10) ÷ 365 = 17.53/day; recent 10/day → −43%.
  assert.equal(r.pct, -43);
  assert.equal(r.recent.from, dayStr(ANCHOR, 90));
  assert.equal(r.recent.to, ANCHOR);
});

test('gaugeTrend: historyStart extends the history when only the last year was fetched', () => {
  const pts = gaugeSeries(ANCHOR, 120, { step: 1 });
  assert.equal(gaugeTrend(pts, { anchor: ANCHOR }).reason, 'short-history');
  const r = gaugeTrend(pts, { anchor: ANCHOR, historyStart: dayStr(ANCHOR, 700) });
  assert.equal(r.historyDays, 700);
  // History is long enough, but no reading in the window spans 180 days.
  assert.equal(r.ready, false);
  assert.equal(r.reason, 'sparse-baseline');
});

test('gaugeTrend: a recent window with one reading is sparse, never a guessed rate', () => {
  const pts = gaugeSeries(ANCHOR, 400, { step: 30 }).filter((p) => p.date <= dayStr(ANCHOR, 100));
  pts.push({ date: ANCHOR, value: 99_999 });
  const r = gaugeTrend(pts, { anchor: ANCHOR });
  assert.equal(r.ready, false);
  assert.equal(r.reason, 'sparse-recent');
});

test('gaugeTrend: readings after the anchor are ignored; duplicate days keep the last', () => {
  const pts = gaugeSeries(ANCHOR, 365, { step: 1, early: 5, late: 5 });
  pts.push({ date: '2026-12-31', value: 1e9 });
  pts.push({ date: ANCHOR, value: pts.find((p) => p.date === ANCHOR).value });
  const r = gaugeTrend(pts, { anchor: ANCHOR });
  assert.equal(r.ready, true);
  assert.equal(r.direction, 'flat');
});

// ── level (monthly listeners) ───────────────────────────────────────────────

test('levelTrend: compares the MEAN reading of each window', () => {
  const pts = [];
  for (let back = 360; back >= 0; back -= 10) pts.push({ date: dayStr(ANCHOR, back), value: back < 90 ? 2000 : 1000 });
  const r = levelTrend(pts, { anchor: ANCHOR });
  assert.equal(r.ready, true);
  assert.equal(r.recent.value, 2000);
  assert.ok(r.baseline.value > 1000 && r.baseline.value < 2000);
  assert.equal(r.direction, 'up');
});

test('levelTrend: under 180 days → hidden; no readings → no-data', () => {
  assert.equal(levelTrend([{ date: dayStr(ANCHOR, 100), value: 5 }, { date: ANCHOR, value: 6 }], { anchor: ANCHOR }).reason, 'short-history');
  assert.equal(levelTrend([], { anchor: ANCHOR }).reason, 'no-data');
});

// ── flow (posts) ────────────────────────────────────────────────────────────

test('flowTrend: posts per day over whole days; a day with none counts as zero', () => {
  const days = [];
  for (let back = 364; back >= 0; back -= 1) {
    // 1 post every 2 days before the last 90 days, 1 every 3 days inside them.
    if (back >= 90 ? back % 2 === 0 : back % 3 === 0) days.push(dayStr(ANCHOR, back));
  }
  const r = flowTrend(days, { anchor: ANCHOR, historyStart: dayStr(ANCHOR, 364) });
  assert.equal(r.ready, true);
  assert.equal(r.recent.days, 90);
  assert.equal(r.baseline.days, 365);
  assert.equal(r.recent.events, 30);
  assert.equal(r.direction, 'down');
});

test('flowTrend: a partial anchor day is left out of both windows', () => {
  const days = [];
  for (let back = 300; back >= 1; back -= 1) days.push(dayStr(ANCHOR, back)); // one a day…
  // …and the in-progress anchor day holds none yet.
  const partial = flowTrend(days, { anchor: ANCHOR, partialAnchor: true });
  assert.equal(partial.ready, true);
  assert.equal(partial.direction, 'flat');
  assert.equal(partial.recent.value, 1);
  assert.equal(partial.recent.to, dayStr(ANCHOR, 1));
  // Counting the half-done day would have read as a slowdown.
  const naive = flowTrend(days, { anchor: ANCHOR, partialAnchor: false });
  assert.ok(naive.recent.value < 1);
});

test('flowTrend: history under 180 days → hidden; no anchor or no events → no-data', () => {
  const days = [dayStr(ANCHOR, 100), dayStr(ANCHOR, 5)];
  assert.equal(flowTrend(days, { anchor: ANCHOR }).reason, 'short-history');
  assert.equal(flowTrend(days, {}).reason, 'no-data');
  assert.equal(flowTrend([], { anchor: ANCHOR }).reason, 'no-data');
});

test('flowTrend: { date, value } entries count value events', () => {
  const r = flowTrend([{ date: dayStr(ANCHOR, 200), value: 4 }, { date: dayStr(ANCHOR, 10), value: 2 }], { anchor: ANCHOR });
  assert.equal(r.ready, true);
  assert.equal(r.recent.events, 2);
  assert.equal(r.baseline.events, 6);
});

// ── the dashboard read model's additive field ───────────────────────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r18-long-trends-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* optional */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');

let n = 0;
function freshDb() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `lt-${n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-10-20T10:00:00.000Z';
const A1 = '33333333-3333-3333-3333-333333333333';

function seed(db, { days, base = 'instagram', key = 'instagram', followers, ml }) {
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(A1, 'Trend Artist', NOW, NOW);
  db.prepare(`INSERT OR IGNORE INTO account_platforms
    (account_id, platform_key, base_platform, enabled, label, username, profile_url, created_at, updated_at)
    VALUES (?, ?, ?, 1, NULL, 'handle', NULL, ?, ?)`).run(A1, key, base, NOW, NOW);
  const ins = db.prepare(`INSERT OR IGNORE INTO daily_snapshots
    (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, monthly_listeners, listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '{}')`);
  for (let back = days; back >= 0; back -= 7) {
    const d = dayStr(ANCHOR, back);
    ins.run(A1, key, base, d, `${d}T10:00:00.000Z`,
      followers ? followers(days - back) : null, ml ? ml(back) : null);
  }
  const d = ANCHOR;
  ins.run(A1, key, base, d, `${d}T10:00:00.000Z`, followers ? followers(days) : null, ml ? ml(0) : null);
}

test('loadDashboard: longTrends is additive and every existing field is unchanged in shape', () => {
  const db = freshDb();
  seed(db, { days: 400, followers: (t) => 1000 + t * 5 });
  const out = loadDashboard(A1, { longTrends: true });
  assert.ok(out.longTrends, 'longTrends present');
  assert.equal(out.longTrends.anchor, ANCHOR);
  assert.deepEqual(out.longTrends.rules, { recentDays: 90, baselineDays: 365, minHistoryDays: 180, flatPct: 5, flatAbs: { gauge: 10, flow: 3, level: 10 } });
  const m = out.longTrends.metrics.find((x) => x.id === 'followers:instagram');
  assert.ok(m, 'one follower metric per platform');
  assert.equal(m.ready, true);
  assert.equal(m.direction, 'flat');
  assert.equal(m.latest, 1000 + 400 * 5);
  for (const k of ['artist', 'platformCards', 'recentPosts', 'recentPostGroups', 'viewsGained7d', 'trackingStartMarkers']) {
    assert.ok(k in out, `${k} still present`);
  }
  closeDatabase();
});

test('loadDashboard: under 180 days of history the metric is present but not ready (hidden)', () => {
  const db = freshDb();
  seed(db, { days: 120, followers: (t) => 1000 + t * 5 });
  const out = loadDashboard(A1, { longTrends: true });
  const m = out.longTrends.metrics.find((x) => x.id === 'followers:instagram');
  assert.equal(m.ready, false);
  assert.equal(m.reason, 'short-history');
  assert.equal(out.longTrends.ready, false);
  closeDatabase();
});

test('loadDashboard: a streaming platform trends on monthly listeners (level), never followers', () => {
  const db = freshDb();
  seed(db, { days: 300, base: 'spotify', key: 'spotify', ml: (back) => (back < 90 ? 3000 : 2000) });
  const out = loadDashboard(A1, { longTrends: true });
  const m = out.longTrends.metrics.find((x) => x.platformKey === 'spotify');
  assert.equal(m.metric, 'monthly_listeners');
  assert.equal(m.kind, 'level');
  assert.equal(m.ready, true);
  assert.equal(m.direction, 'up');
  closeDatabase();
});

test('loadDashboard: no snapshots → longTrends with no metrics, never a throw', () => {
  const db = freshDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(A1, 'Empty', NOW, NOW);
  const out = loadDashboard(A1, { longTrends: true });
  assert.ok(out.longTrends);
  assert.deepEqual(out.longTrends.metrics, []);
  assert.equal(out.longTrends.ready, false);
  closeDatabase();
});

// ── fix round 1 · the posts window ends on the newest capture, never today ──

const { longTrendsFromDb } = require('../electron/v2/read-models/_long-trends');

function seedPosts(db, { key = 'instagram', base = 'instagram', everyDays = 2, fromBack = 400, toBack = 0, anchor = ANCHOR, tag = '' }) {
  db.prepare(`INSERT OR IGNORE INTO account_platforms
    (account_id, platform_key, base_platform, enabled, label, username, profile_url, created_at, updated_at)
    VALUES (?, ?, ?, 1, NULL, 'handle', NULL, ?, ?)`).run(A1, key, base, NOW, NOW);
  const ins = db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, '{}')`);
  for (let back = fromBack; back >= toBack; back -= everyDays) {
    const d = dayStr(anchor, back);
    ins.run(A1, key, base, `${key}${tag}-${back}`, `${A1}:${key}${tag}:${back}`, `${d}T17:00:00.000Z`, `${d}T18:00:00.000Z`);
  }
}

test('posts trend: a pause in sweeps never reads as a slowdown (anchored on the newest social capture)', () => {
  const db = freshDb();
  seed(db, { days: 400, followers: (t) => 1000 + t * 5 });
  seedPosts(db, { everyDays: 2, fromBack: 400, toBack: 0 });
  // The wall clock is 45 days past the last sweep (a Mac that only sees synced data).
  const today = dayStr(ANCHOR, -45);
  const out = longTrendsFromDb(db, A1, { today });
  const posts = out.metrics.find((m) => m.id === 'posts:all');
  assert.equal(posts.ready, true);
  assert.equal(posts.anchor, ANCHOR, 'the window ends on the last capture day, not today');
  assert.equal(posts.direction, 'flat');
  assert.ok(Math.abs(posts.pct) < 5, `pct ${posts.pct}`);
  // A streaming capture today does not move the posts window: it never looks for posts.
  seed(db, { days: 0, base: 'spotify', key: 'spotify', ml: () => 5000 });
  db.prepare(`INSERT OR IGNORE INTO daily_snapshots
    (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, monthly_listeners, listeners, payload_json)
    VALUES (?, 'spotify', 'spotify', ?, ?, NULL, 5000, NULL, '{}')`).run(A1, today, `${today}T10:00:00.000Z`);
  const again = longTrendsFromDb(db, A1, { today });
  assert.equal(again.metrics.find((m) => m.id === 'posts:all').anchor, ANCHOR);
  closeDatabase();
});

test('posts trend: a real slowdown (sweeps kept running, posts stopped) still reads down', () => {
  const db = freshDb();
  seed(db, { days: 400, followers: (t) => 1000 + t * 5 });
  seedPosts(db, { everyDays: 2, fromBack: 400, toBack: 45 });
  const out = longTrendsFromDb(db, A1, { today: ANCHOR });
  const posts = out.metrics.find((m) => m.id === 'posts:all');
  // The sweep ran today, so today is a partial day and the window ends yesterday.
  assert.equal(posts.anchor, dayStr(ANCHOR, 1));
  assert.equal(posts.direction, 'down');
  closeDatabase();
});

test('posts trend: per-account counts over the same windows ride along for persona views', () => {
  const db = freshDb();
  seed(db, { days: 400, followers: (t) => 1000 + t * 5 });
  seed(db, { days: 400, key: 'instagram_2', followers: (t) => 50 + t });
  seedPosts(db, { key: 'instagram', everyDays: 2, fromBack: 400, toBack: 0 });
  seedPosts(db, { key: 'instagram_2', everyDays: 10, fromBack: 300, toBack: 0 });
  const out = longTrendsFromDb(db, A1, { today: dayStr(ANCHOR, -3) });
  assert.ok(out.postsByKey, 'postsByKey present');
  assert.equal(out.postsByKey.end, ANCHOR);
  const a = out.postsByKey.keys.instagram;
  const b = out.postsByKey.keys.instagram_2;
  assert.equal(a.recent, 45);
  assert.equal(b.recent, 9);
  assert.equal(b.first, dayStr(ANCHOR, 300));
  const all = out.metrics.find((m) => m.id === 'posts:all');
  assert.equal(all.recent.events, a.recent + b.recent, 'per-account counts add up to the total');
  assert.equal(all.baseline.events, a.year + b.year);
  closeDatabase();
});

// ── fix round 2 · the long-trend read is opt-in ────────────────────────────

test('loadDashboard: longTrends is read only when asked for (Explore > Audience); every other read gets null', () => {
  const db = freshDb();
  seed(db, { days: 400, followers: (t) => 1000 + t * 5 });
  const plain = loadDashboard(A1);
  assert.ok('longTrends' in plain, 'the key stays (additive shape)');
  assert.equal(plain.longTrends, null, 'Today, Content and the menubar never pay for the year of snapshots');
  assert.equal(loadDashboard(A1, { longTrends: 'yes' }).longTrends, null, 'only a literal true opts in');
  assert.ok(loadDashboard(A1, { longTrends: true }).longTrends.metrics.length > 0);
  closeDatabase();
});

test('validateDashboardOpts: forwards longTrends only as a literal true', () => {
  const { validateDashboardOpts } = require('../electron/shared/validate');
  assert.deepEqual(validateDashboardOpts({ longTrends: true }), { longTrends: true });
  assert.deepEqual(validateDashboardOpts({ longTrends: 1 }), {});
  assert.deepEqual(validateDashboardOpts({}), {});
  assert.deepEqual(validateDashboardOpts(null), {});
});

test('the Audience adapter is the one dashboard caller that asks for long trends', () => {
  const src = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  assert.match(src('renderer/social/adapters/explore-audience-adapter.js'), /load\(accountId, \{ longTrends: true \}\)/);
  assert.doesNotMatch(src('electron/menubar/index.js'), /longTrends/);
  assert.doesNotMatch(src('renderer/social/adapters/content-adapter.js'), /longTrends: true/);
});
