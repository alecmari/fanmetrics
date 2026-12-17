'use strict';

// Goals data layer — write-model (createGoal/archiveGoal) + read-model
// (computeGoalProgress, loadGoals) + the loose-date parser + window auto-advance.
// Proves the 3 types' math and EVERY honesty gate (GOALS-SPEC).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'goals-'));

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
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { createGoal, archiveGoal } = require('../electron/v2/write-models/goals');
const {
  loadGoals, computeGoalProgress, parseLooseDate, currentWindow, paceStatus, _capturableMetrics,
} = require('../electron/v2/read-models/goals-read-model');

const A = 'aaaaaaaa-0000-0000-0000-0000000goalX';
const NOW = '2026-06-01T00:00:00Z';
let _n = 0;
let _pid = 0;

function freshDb() {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, `g-${++_n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(A, 'Artist', null, NOW, NOW);
  return db;
}
function post(db, { caption = 'hi', publishedAt, platformKey = 'instagram', basePlatform } = {}) {
  _pid++;
  db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(A, platformKey, basePlatform || platformKey, `e-${_pid}`, `c-${_pid}`, caption, publishedAt, NOW);
}
function pitch(db, { status = 'accepted', dateResolved = null, playlist = 'PL', platformKey = 'spotify' } = {}) {
  _pid++;
  db.prepare(`INSERT INTO pitch_submissions
    (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched, date_resolved, status)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(A, platformKey, `cur-${_pid}`, playlist, `trk-${_pid}`, null, dateResolved, status);
}
function snap(db, { platformKey = 'spotify', date, followers = null, monthlyListeners = null } = {}) {
  db.prepare(`INSERT INTO daily_snapshots
    (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, monthly_listeners)
    VALUES (?,?,?,?,?,?,?)`)
    .run(A, platformKey, platformKey, date, `${date}T12:00:00Z`, followers, monthlyListeners);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── parseLooseDate ───────────────────────────────────────────────────────────
test('parseLooseDate: ISO and "Mon DD, YYYY" both parse; junk → null', () => {
  assert.equal(parseLooseDate('2026-02-23'), '2026-02-23');
  assert.equal(parseLooseDate('2026-02-23T10:00:00Z'), '2026-02-23');
  assert.equal(parseLooseDate('Oct 06, 2025'), '2025-10-06');
  assert.equal(parseLooseDate('Jun 28, 2025'), '2025-06-28');
  assert.equal(parseLooseDate('December 3, 2024'), '2024-12-03');
  assert.equal(parseLooseDate(''), null);
  assert.equal(parseLooseDate('not a date'), null);
  assert.equal(parseLooseDate(null), null);
});

// ── currentWindow auto-advance + paceStatus ─────────────────────────────────
test('currentWindow: week/month are trailing; deadline runs created→anchor', () => {
  const wk = currentWindow({ windowUnit: 'week' }, '2026-06-15');
  assert.deepEqual([wk.windowStart, wk.windowEnd], ['2026-06-09', '2026-06-15']);
  const mo = currentWindow({ windowUnit: 'month' }, '2026-06-15');
  assert.deepEqual([mo.windowStart, mo.windowEnd], ['2026-05-19', '2026-06-15']);
  const dl = currentWindow({ windowUnit: 'deadline', createdAt: '2026-06-01', windowAnchor: '2026-06-30' }, '2026-06-08');
  assert.deepEqual([dl.windowStart, dl.windowEnd], ['2026-06-01', '2026-06-30']);
  assert.ok(dl.elapsedFrac < 0.25, '7/29 of the deadline window elapsed');
});

test('currentWindow auto-advances with today (DB anchor is not the current window)', () => {
  const g = { windowUnit: 'week', windowAnchor: '2026-01-01' };
  assert.equal(currentWindow(g, '2026-06-15').windowStart, '2026-06-09');
  assert.equal(currentWindow(g, '2026-06-22').windowStart, '2026-06-16'); // advanced
});

test('paceStatus: <25% elapsed never says behind; linear pace after', () => {
  assert.equal(paceStatus(0, 10, 0.10), 'on_track', 'too early to judge');
  assert.equal(paceStatus(2, 10, 0.50), 'behind', 'below the 5-expected pace line');
  assert.equal(paceStatus(6, 10, 0.50), 'on_track', 'ahead of pace');
  assert.equal(paceStatus(10, 10, 0.50), 'achieved');
});

// ── content_cadence ──────────────────────────────────────────────────────────
test('cadence: counts in-window posts (boundaries inclusive), excludes NULL-dated', () => {
  const db = freshDb();
  post(db, { publishedAt: '2026-06-09T00:00:00Z' }); // windowStart boundary (in)
  post(db, { publishedAt: '2026-06-12T00:00:00Z' }); // in
  post(db, { publishedAt: '2026-06-15T08:00:00Z' }); // windowEnd boundary (in)
  post(db, { publishedAt: '2026-06-08T00:00:00Z' }); // before window (out)
  post(db, { publishedAt: null });                   // NULL-dated (excluded)
  const goal = { accountId: A, type: 'content_cadence', target: 5, windowUnit: 'week', windowAnchor: '2026-06-15' };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.matched, 3, 'three in-window dated posts');
  assert.equal(r.pct, 0.6);
  assert.equal(r.status, 'behind', 'cadence window is fully elapsed; 3<5 at pace');
  assert.equal(r.contributingItems.length, 3);
  assert.equal(r.contributingItems[0].kind, 'post');
});

test('cadence: matched>=target → achieved', () => {
  const db = freshDb();
  post(db, { publishedAt: '2026-06-10T00:00:00Z' });
  post(db, { publishedAt: '2026-06-11T00:00:00Z' });
  const goal = { accountId: A, type: 'content_cadence', target: 2, windowUnit: 'week', windowAnchor: '2026-06-15' };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.matched, 2);
  assert.equal(r.status, 'achieved');
  assert.equal(r.pct, 1);
});

test('cadence #tag sub-variant: only marker-matching posts count (shared engine)', () => {
  const db = freshDb();
  post(db, { caption: 'new drop #dreamcatcher', publishedAt: '2026-06-12T00:00:00Z' });
  post(db, { caption: 'no tag here', publishedAt: '2026-06-12T00:00:00Z' });
  post(db, { caption: 'plural #dreamcatchers', publishedAt: '2026-06-12T00:00:00Z' }); // boundary: not exact
  const goal = { accountId: A, type: 'content_cadence', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15', marker: '#dreamcatcher' };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.matched, 1, 'only the exact #dreamcatcher post counts');
});

test('cadence: >10% NULL-dated posts → dataGapWarning', () => {
  const db = freshDb();
  for (let i = 0; i < 8; i++) post(db, { publishedAt: '2026-06-12T00:00:00Z' });
  for (let i = 0; i < 2; i++) post(db, { publishedAt: null }); // 2/10 = 20% NULL
  const goal = { accountId: A, type: 'content_cadence', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15' };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.ok(r.dataGapWarning && /no date/.test(r.dataGapWarning), 'warning fires above 10% NULL');
});

test('cadence: platform scope filters the count', () => {
  const db = freshDb();
  post(db, { publishedAt: '2026-06-12T00:00:00Z', platformKey: 'tiktok' });
  post(db, { publishedAt: '2026-06-12T00:00:00Z', platformKey: 'instagram' });
  const goal = { accountId: A, type: 'content_cadence', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15', platform: 'tiktok' };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.matched, 1, 'only the tiktok post counts');
});

// ── placement_target ─────────────────────────────────────────────────────────
test('placement: anti-nag — 0 accepted before the deadline is no_data, never behind', () => {
  const db = freshDb();
  const goal = { accountId: A, type: 'placement_target', target: 3, windowUnit: 'deadline', windowAnchor: '2026-06-30', createdAt: '2026-06-01' };
  const r = computeGoalProgress(db, goal, { today: '2026-06-10' });
  assert.equal(r.matched, 0);
  assert.equal(r.status, 'no_data', 'honest waiting state, not a red behind');
  assert.equal(r.trendSince, null, 'no projection on zero data');
});

test('placement: counts in-window accepted (loose dates), achieved at target', () => {
  const db = freshDb();
  pitch(db, { status: 'accepted', dateResolved: '2026-06-10' });        // ISO, in window
  pitch(db, { status: 'accepted', dateResolved: '2026-06-20' });        // ISO, in window
  pitch(db, { status: 'rejected', dateResolved: '2026-06-12' });        // not accepted
  const goal = { accountId: A, type: 'placement_target', target: 2, windowUnit: 'deadline', windowAnchor: '2026-06-30', createdAt: '2026-06-01' };
  const r = computeGoalProgress(db, goal, { today: '2026-06-25' });
  assert.equal(r.matched, 2);
  assert.equal(r.status, 'achieved');
  assert.equal(r.contributingItems.length, 2);
  assert.equal(r.contributingItems[0].kind, 'placement');
});

test('placement: human-format date_resolved is parsed into the window', () => {
  const db = freshDb();
  pitch(db, { status: 'accepted', dateResolved: 'Oct 06, 2025' });
  const goal = { accountId: A, type: 'placement_target', target: 1, windowUnit: 'deadline', windowAnchor: '2025-12-31', createdAt: '2025-09-01' };
  const r = computeGoalProgress(db, goal, { today: '2025-10-10' });
  assert.equal(r.matched, 1, 'Oct 06, 2025 parsed and counted');
  assert.equal(r.status, 'achieved');
});

test('placement: undated accepted is excluded from the count + flagged', () => {
  const db = freshDb();
  pitch(db, { status: 'accepted', dateResolved: '2026-06-10' });  // dated, in window
  pitch(db, { status: 'accepted', dateResolved: '' });            // undated → excluded + flagged
  pitch(db, { status: 'accepted', dateResolved: null });          // undated → excluded + flagged
  const goal = { accountId: A, type: 'placement_target', target: 3, windowUnit: 'deadline', windowAnchor: '2026-06-30', createdAt: '2026-06-01' };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.matched, 1, 'only the dated acceptance is in-window');
  assert.ok(/2 accepted placements have no resolved date/.test(r.dataGapWarning), 'undated count surfaced');
});

test('placement: past the deadline and short → behind', () => {
  const db = freshDb();
  pitch(db, { status: 'accepted', dateResolved: '2026-06-10' });
  const goal = { accountId: A, type: 'placement_target', target: 3, windowUnit: 'deadline', windowAnchor: '2026-06-30', createdAt: '2026-06-01' };
  const r = computeGoalProgress(db, goal, { today: '2026-07-05' }); // after deadline
  assert.equal(r.matched, 1);
  assert.equal(r.status, 'behind');
});

// ── metric_target ────────────────────────────────────────────────────────────
test('metric: stale (>14d) → no_data, refuse pace (trendSince null)', () => {
  const db = freshDb();
  snap(db, { platformKey: 'spotify', date: '2026-05-26', monthlyListeners: 2900 }); // 20 days before today
  const goal = { accountId: A, type: 'metric_target', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-07-31', createdAt: '2026-06-01', platform: 'spotify', metricKey: 'monthly_listeners', baselineValue: 2776 };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.status, 'no_data');
  assert.equal(r.trendSince, null, 'no projection through stale data');
  assert.ok(/Last data 20 days ago/.test(r.dataGapWarning));
  assert.equal(r.matched, 2900, 'current level still reported');
});

test('metric: <3 distinct snapshot dates → no_data "Not enough data"', () => {
  const db = freshDb();
  snap(db, { platformKey: 'spotify', date: '2026-06-10', monthlyListeners: 2800 });
  snap(db, { platformKey: 'spotify', date: '2026-06-14', monthlyListeners: 2850 }); // fresh, but only 2 dates
  const goal = { accountId: A, type: 'metric_target', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-07-31', createdAt: '2026-06-01', platform: 'spotify', metricKey: 'monthly_listeners', baselineValue: 2776 };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.status, 'no_data');
  assert.ok(/Not enough data/.test(r.dataGapWarning));
});

test('metric: fresh + >=3 points → pct is travel from baseline (not absolute level)', () => {
  const db = freshDb();
  snap(db, { platformKey: 'spotify', date: '2026-06-05', monthlyListeners: 2800 });
  snap(db, { platformKey: 'spotify', date: '2026-06-10', monthlyListeners: 2850 });
  snap(db, { platformKey: 'spotify', date: '2026-06-14', monthlyListeners: 2900 }); // latest, fresh
  const goal = { accountId: A, type: 'metric_target', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-07-31', createdAt: '2026-06-01', platform: 'spotify', metricKey: 'monthly_listeners', baselineValue: 2776 };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.matched, 2900);
  // travel = (2900 − 2776) / (3000 − 2776) = 124/224 ≈ 0.5536 — NOT 2900/3000 ≈ 0.967
  assert.ok(Math.abs(r.pct - (124 / 224)) < 1e-9, 'pct is baseline-relative travel');
  assert.ok(r.pct < 0.6, 'not the misleading near-full absolute ratio');
  assert.equal(r.contributingItems.length, 3, 'sparkline points');
});

test('metric: current >= target → achieved', () => {
  const db = freshDb();
  snap(db, { platformKey: 'spotify', date: '2026-06-05', monthlyListeners: 2950 });
  snap(db, { platformKey: 'spotify', date: '2026-06-10', monthlyListeners: 3010 });
  snap(db, { platformKey: 'spotify', date: '2026-06-14', monthlyListeners: 3050 });
  const goal = { accountId: A, type: 'metric_target', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-07-31', createdAt: '2026-06-01', platform: 'spotify', metricKey: 'monthly_listeners', baselineValue: 2776 };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.status, 'achieved');
});

test('metric: no snapshot at all → no_data', () => {
  const db = freshDb();
  const goal = { accountId: A, type: 'metric_target', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-07-31', createdAt: '2026-06-01', platform: 'spotify', metricKey: 'monthly_listeners', baselineValue: 2776 };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.status, 'no_data');
  assert.equal(r.matched, null);
});

// ── write-model ──────────────────────────────────────────────────────────────
test('createGoal: cadence goal persists and returns the row', () => {
  const db = freshDb();
  const res = createGoal({ accountId: A, type: 'content_cadence', title: 'Post 3x/week', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15', platform: 'tiktok' });
  assert.equal(res.ok, true);
  assert.ok(res.goal.id > 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM goals').get().c, 1);
});

test('createGoal: metric goal captures the baseline from the latest snapshot', () => {
  const db = freshDb();
  snap(db, { platformKey: 'spotify', date: '2026-06-14', monthlyListeners: 2776 });
  const res = createGoal({ accountId: A, type: 'metric_target', title: 'Grow to 3k', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-07-31', platform: 'spotify', metricKey: 'monthly_listeners' });
  assert.equal(res.ok, true);
  assert.equal(res.goal.baselineValue, 2776, 'baseline = current level at creation');
  assert.ok(res.goal.baselineAt, 'baseline timestamp stamped');
});

test('createGoal: metric target <= baseline is rejected (honesty)', () => {
  const db = freshDb();
  snap(db, { platformKey: 'spotify', date: '2026-06-14', monthlyListeners: 2776 });
  const res = createGoal({ accountId: A, type: 'metric_target', title: 'Down?', target: 2000, windowUnit: 'deadline', windowAnchor: '2026-07-31', platform: 'spotify', metricKey: 'monthly_listeners' });
  assert.ok(res.error && /greater than/.test(res.error));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM goals').get().c, 0, 'rejected goal not stored');
});

test('createGoal: duplicate (same type/platform/metric/window) → error', () => {
  const db = freshDb();
  const base = { accountId: A, type: 'content_cadence', title: 'x', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15', platform: 'tiktok' };
  assert.equal(createGoal(base).ok, true);
  const dup = createGoal(base);
  assert.ok(dup.error && /already exists/.test(dup.error));
});

// MUS-3 (migration 050): archiving a goal must free its UNIQUE key slot so the
// write model's own documented "no update channel -- archive + recreate" workflow
// actually works. Before 050, the 029 UNIQUE(account_id, type, platform,
// metric_key, window_unit, window_anchor) constraint had no status carve-out, so
// an ARCHIVED row still collided with an identical-shaped new goal.
test('createGoal: archiving a goal frees its UNIQUE slot -- recreating the SAME shape goal succeeds (MUS-3)', () => {
  const db = freshDb();
  const base = { accountId: A, type: 'content_cadence', title: 'Post 3x/week', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15', platform: 'tiktok' };
  const first = createGoal(base);
  assert.equal(first.ok, true);

  // Archiving the goal is the documented "change a target" workflow -- it must
  // not still block an identical-shaped recreate afterward.
  const arch = archiveGoal({ accountId: A, id: first.goal.id });
  assert.equal(arch.archived, 1);

  const recreated = createGoal({ ...base, title: 'Post 3x/week (v2)' });
  assert.equal(recreated.ok, true, 'an archived goal must not block recreating the same key');
  assert.notEqual(recreated.goal.id, first.goal.id, 'recreate is a genuinely new row, not an update');

  // Both rows persist in the table (soft-delete, never a hard delete) --
  // one archived, one live, sharing the same key.
  const rows = db.prepare("SELECT status FROM goals WHERE account_id = ? ORDER BY id").all(A);
  assert.deepEqual(rows.map((r) => r.status), ['archived', 'active']);

  // loadGoals only ever surfaces the live one.
  const loaded = loadGoals(A);
  assert.equal(loaded.goals.length, 1);
  assert.equal(loaded.goals[0].id, recreated.goal.id);
});

test('createGoal: two LIVE goals on the same key still collide (uniqueness among active/achieved is preserved, MUS-3 only loosens archived)', () => {
  const base = { accountId: A, type: 'content_cadence', title: 'x', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15', platform: 'tiktok' };
  freshDb();
  assert.equal(createGoal(base).ok, true);
  const dup = createGoal(base);
  assert.ok(dup.error && /already exists/.test(dup.error), 'two live goals on the identical key must still be rejected');
});

test('archiveGoal hides the goal from loadGoals; loadGoals enriches with progress', () => {
  const db = freshDb();
  post(db, { publishedAt: '2026-06-12T00:00:00Z', platformKey: 'tiktok' });
  const a = createGoal({ accountId: A, type: 'content_cadence', title: 'keep', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15', platform: 'tiktok' });
  const b = createGoal({ accountId: A, type: 'content_cadence', title: 'gone', target: 3, windowUnit: 'month', windowAnchor: '2026-06-15', platform: 'tiktok' });

  let loaded = loadGoals(A);
  assert.equal(loaded.goals.length, 2, 'both active goals load');
  assert.ok(loaded.goals[0].goalId != null && 'status' in loaded.goals[0], 'enriched with live progress');

  const arch = archiveGoal({ accountId: A, id: b.goal.id });
  assert.equal(arch.archived, 1);
  loaded = loadGoals(A);
  assert.equal(loaded.goals.length, 1, 'archived goal hidden');
  assert.equal(loaded.goals[0].id, a.goal.id);
});

test('loadGoals: empty for an unknown account', () => {
  freshDb();
  assert.deepEqual(loadGoals('ffffffff-0000-0000-0000-00000000dead').goals, []);
});

// ── coverage-gap additions (logic-audit multi-context review) ────────────────

test('currentWindow: trailing week/month windows have elapsedFrac exactly 1', () => {
  // The UI relies on elapsedFrac===1 to suppress the pace marker for cadence.
  assert.equal(currentWindow({ windowUnit: 'week' }, '2026-06-15').elapsedFrac, 1);
  assert.equal(currentWindow({ windowUnit: 'month' }, '2026-06-15').elapsedFrac, 1);
});

test('_capturableMetrics: latest-per-platform level, staleness, sort-desc, dedup', () => {
  const db = freshDb();
  // spotify: two scrapes same latest date → keep the later scraped_at value; fresh.
  snap(db, { platformKey: 'spotify', date: '2026-06-14', monthlyListeners: 2900 });
  // amazon: 20 days before "today" → stale.
  snap(db, { platformKey: 'amazon', date: '2026-05-26', monthlyListeners: 5000 });
  // followers on instagram, fresh.
  snap(db, { platformKey: 'instagram', date: '2026-06-14', followers: 27000 });
  const cap = _capturableMetrics(db, A, '2026-06-15');
  assert.ok(Array.isArray(cap.followers) && Array.isArray(cap.monthly_listeners), 'both metric keys present');
  // monthly_listeners sorted by level desc: amazon (5000) before spotify (2900).
  assert.deepEqual(cap.monthly_listeners.map((c) => c.platformKey), ['amazon', 'spotify']);
  const amazon = cap.monthly_listeners.find((c) => c.platformKey === 'amazon');
  assert.equal(amazon.stale, true, '20 days → stale');
  assert.equal(amazon.level, 5000, 'level is the real captured value, never a Number(null)=0');
  const spotify = cap.monthly_listeners.find((c) => c.platformKey === 'spotify');
  assert.equal(spotify.stale, false);
  assert.equal(cap.followers[0].platformKey, 'instagram');
});

test('loadGoals returns a capturable object keyed by metric', () => {
  const db = freshDb();
  snap(db, { platformKey: 'spotify', date: '2026-06-14', monthlyListeners: 2900, followers: 1992 });
  const loaded = loadGoals(A);
  assert.ok(loaded.capturable && Array.isArray(loaded.capturable.followers));
  assert.ok(Array.isArray(loaded.capturable.monthly_listeners));
});

test('metric: achieved but null baseline → pct null + "Baseline not captured", on_track-fallback', () => {
  const db = freshDb();
  snap(db, { platformKey: 'spotify', date: '2026-06-05', monthlyListeners: 2800 });
  snap(db, { platformKey: 'spotify', date: '2026-06-10', monthlyListeners: 2900 });
  snap(db, { platformKey: 'spotify', date: '2026-06-14', monthlyListeners: 3000 });
  // baselineValue null (no snapshot existed at creation). current(3000) < target(4000).
  const goal = { accountId: A, type: 'metric_target', target: 4000, windowUnit: 'deadline', windowAnchor: '2026-07-31', createdAt: '2026-06-01', platform: 'spotify', metricKey: 'monthly_listeners', baselineValue: null };
  const r = computeGoalProgress(db, goal, { today: '2026-06-15' });
  assert.equal(r.pct, null, 'no baseline → no travel pct (not 0)');
  assert.equal(r.matched, 3000);
  assert.equal(r.status, 'on_track', 'cannot compute pace without a baseline → on_track, not behind');
  assert.match(r.dataGapWarning, /Baseline not captured/);
});

test('placement: mid-deadline with some acceptances → behind below pace; trendSince set', () => {
  const db = freshDb();
  pitch(db, { status: 'accepted', dateResolved: '2026-06-10' }); // 1 in-window acceptance
  // target 4, ~50% elapsed → expected 2, matched 1 → behind.
  const goal = { accountId: A, type: 'placement_target', target: 4, windowUnit: 'deadline', windowAnchor: '2026-07-01', createdAt: '2026-06-01', platform: '', metricKey: '' };
  const r = computeGoalProgress(db, goal, { today: '2026-06-16' });
  assert.equal(r.matched, 1);
  assert.equal(r.status, 'behind', 'below the linear pace after 25% elapsed');
  assert.equal(r.trendSince, r.windowStart, 'projection allowed once an acceptance lands');
});

test('createGoal: missing/invalid required fields → null (write-model contract)', () => {
  freshDb();
  assert.equal(createGoal({ accountId: A, type: 'content_cadence', title: '', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15' }), null, 'empty title → null');
  assert.equal(createGoal({ accountId: A, type: 'content_cadence', title: 'x', target: 3.5, windowUnit: 'week', windowAnchor: '2026-06-15' }), null, 'non-integer target → null');
  assert.equal(createGoal({ type: 'content_cadence', title: 'x', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15' }), null, 'missing accountId → null');
});

test('archiveGoal: idempotent — a second archive returns archived 0', () => {
  const db = freshDb();
  const a = createGoal({ accountId: A, type: 'content_cadence', title: 'x', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15', platform: 'tiktok' });
  assert.equal(archiveGoal({ accountId: A, id: a.goal.id }).archived, 1);
  assert.equal(archiveGoal({ accountId: A, id: a.goal.id }).archived, 0, 'already archived → 0 changes');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM goals WHERE status='archived'").get().c, 1, 'still exactly one archived row');
});
