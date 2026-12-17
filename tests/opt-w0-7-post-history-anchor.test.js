'use strict';

// optimize-16 w0-7 (2026-09-25) — post-history windows end on capture data, and
// the server suggests "same creative" groups.
//
// gap1-07: loadPostHistory's rangeDays window and the "vs usual" median baseline
// were anchored on SQLite date('now'). On the real clone (read 2026-09-25) Elias
// Thorne's newest post capture is 2026-09-21, so a wall-clock "last 7 days"
// started Sep 18 and returned 2 posts; anchored on his newest capture it starts
// Sep 14 and returns 9, including the Voice/Dubré clip (published Sep 14-16).
// Delia Marsh's newest capture is 2026-09-24: 3 posts → 4.
//
// The fixtures below reuse the real rows (ids, platforms, publish times, capture
// times, views). Every assertion is independent of the day the test runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w0-7-anchor-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* optional */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  loadPostHistory, loadPostHistoryMedian, loadCreativeSuggestions,
} = require('../electron/v2/read-models/post-history-read-model');
const overrides = require('../electron/v2/write-models/post-group-overrides');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n += 1;
  bootstrap(path.join(TEST_BASE, `t-${_n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const OTHER = '5e92973e-6893-41d2-92bf-581659f7343e';
const TS = '2026-09-01T00:00:00.000Z';

function seedAccount(db, id) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, id.slice(0, 6), TS, TS);
}
function seedPost(db, accountId, row) {
  db.prepare(`INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id, canonical_key,
      post_type, caption, published_at, indexed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(row.id, accountId, row.platform_key, row.base_platform, `ext-${row.id}`, `ck-${row.id}`,
      row.post_type || null, row.caption, row.published_at, TS);
  if (row.captured_at) {
    db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views)
        VALUES (?,?,?,?,?,?)`).run(row.id, accountId, row.captured_at, row.likes ?? null, null, row.views ?? null);
  }
}

// Real clone rows for Elias Thorne (latest capture per post).
const ELIAS_ROWS = [
  { id: 1631, platform_key: 'facebook', base_platform: 'facebook', post_type: 'video', published_at: '2026-09-14T05:00:00.000Z',
    caption: 'singing with raphael dubré on the stage❤️ The\nVoice Raphael Dubré... See more', captured_at: '2026-09-21T18:06:07.944Z', views: 492630 },
  { id: 1644, platform_key: 'tiktok', base_platform: 'tiktok', post_type: 'short', published_at: '2026-09-19T19:27:06.000Z',
    caption: "singing with raphael dubré on the stage❤️ @BTV's The Stage #thestage #raphaeldubré #blindaudition ", captured_at: '2026-09-21T18:05:44.663Z', views: 69274, likes: 7536 },
  { id: 1645, platform_key: 'youtube', base_platform: 'youtube', post_type: 'short', published_at: '2026-09-19T19:23:42Z',
    caption: 'my reaction to singing with raphael dubré #thestage #raphaeldubre #blindauditions', captured_at: '2026-09-21T18:05:45.815Z', views: 426, likes: 14 },
  { id: 1646, platform_key: 'youtube', base_platform: 'youtube', post_type: 'short', published_at: '2026-09-16T03:01:11Z',
    caption: 'singing with raphael dubré on The Stage #thestage #raphaeldubre #blindauditions', captured_at: '2026-09-21T18:05:45.815Z', views: 627007, likes: 9600 },
  { id: 1648, platform_key: 'facebook', base_platform: 'facebook', post_type: 'video', published_at: '2026-09-16T18:05:44.043Z',
    caption: 'My reaction to singing with Raphael Dubré The\nStage ... See more', captured_at: '2026-09-21T18:06:07.944Z', views: 154657 },
  { id: 1651, platform_key: 'instagram', base_platform: 'instagram', post_type: 'reel', published_at: '2026-09-15T18:06:30.000Z',
    caption: 'singing with raphael dubré on the stage❤️ @btvthestage @raphaeldubre \n\n#thestage #raphaeldubré #eliasthorne #haventseenyouyet #thestageblinds',
    captured_at: '2026-09-21T21:01:03.921Z', views: 4221780, likes: 198743 },
  // A day before the anchored 7-day window (Sep 14 – Sep 21).
  { id: 1600, platform_key: 'instagram', base_platform: 'instagram', post_type: 'reel', published_at: '2026-09-13T12:00:00.000Z',
    caption: 'rehearsal day before the show', captured_at: '2026-09-21T21:00:00.000Z', views: 1200 },
];

function seedMax(db) {
  seedAccount(db, MAX);
  for (const r of ELIAS_ROWS) seedPost(db, MAX, r);
}

test('rangeDays ends on the newest post capture, not the wall clock (real Elias rows)', () => {
  const db = freshDb();
  seedMax(db);
  const vm = loadPostHistory(MAX, { rangeDays: 7, limit: 50 });
  assert.deepEqual(vm.window, {
    anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: 7,
    startDate: '2026-09-14', endDate: '2026-09-21',
  });
  const ids = vm.posts.map((p) => p.id).sort((a, b) => a - b);
  // All six Voice-era placements are in; the Sep 13 post is one day outside.
  assert.deepEqual(ids, [1631, 1644, 1645, 1646, 1648, 1651]);
  assert.equal(vm.total, 6);
  // Each row says when its figures were captured (content-false-capture-date).
  assert.equal(vm.posts.find((p) => p.id === 1644).capturedAt, '2026-09-21T18:05:44.663Z');
});

test('a streaming-catalog capture never moves the anchor', () => {
  const db = freshDb();
  seedMax(db);
  seedPost(db, MAX, { id: 1700, platform_key: 'spotify', base_platform: 'spotify', published_at: '2026-10-20T00:00:00Z',
    caption: 'Paper Lanterns', captured_at: '2026-10-30T00:00:00Z', views: 999 });
  assert.equal(loadPostHistory(MAX, { rangeDays: 7 }).window.anchorDate, '2026-09-21');
});

test('asOfDate pins the anchor (window and upper bound agree)', () => {
  const db = freshDb();
  seedMax(db);
  const vm = loadPostHistory(MAX, { rangeDays: 7, asOfDate: '2026-09-16' });
  assert.equal(vm.window.anchorSource, 'asOfDate');
  assert.equal(vm.window.startDate, '2026-09-09');
  assert.equal(vm.window.endDate, '2026-09-16');
  assert.deepEqual(vm.posts.map((p) => p.id).sort((a, b) => a - b), [1600, 1631, 1646, 1648, 1651]);
});

test('no captures at all: the anchor falls back to the newest publish day, never the clock', () => {
  const db = freshDb();
  seedAccount(db, OTHER);
  seedPost(db, OTHER, { id: 10, platform_key: 'instagram', base_platform: 'instagram', published_at: '2025-01-10T10:00:00Z', caption: 'winter tour' });
  seedPost(db, OTHER, { id: 11, platform_key: 'instagram', base_platform: 'instagram', published_at: '2024-12-01T10:00:00Z', caption: 'late fall' });
  const vm = loadPostHistory(OTHER, { rangeDays: 28 });
  assert.equal(vm.window.anchorSource, 'newest-post');
  assert.equal(vm.window.anchorDate, '2025-01-10');
  assert.deepEqual(vm.posts.map((p) => p.id), [10]);
  // All-time reads carry the anchor but no start.
  const all = loadPostHistory(OTHER, {});
  assert.equal(all.window.startDate, null);
  assert.equal(all.total, 2);
});

test('the "vs usual" baseline counts back from the anchor too', () => {
  const db = freshDb();
  seedAccount(db, OTHER);
  // Five IG reels in Jan–Feb 2025, captured 2025-03-01: a 2025 dataset. A
  // wall-clock 90-day baseline would find none of them.
  const views = [100, 200, 300, 400, 500];
  views.forEach((v, i) => seedPost(db, OTHER, {
    id: 20 + i, platform_key: 'instagram', base_platform: 'instagram', post_type: 'reel',
    published_at: `2025-01-${String(10 + i).padStart(2, '0')}T10:00:00Z`, caption: `reel ${i}`,
    captured_at: '2025-03-01T10:00:00Z', views: v,
  }));
  seedPost(db, OTHER, { id: 30, platform_key: 'instagram', base_platform: 'instagram', post_type: 'reel',
    published_at: '2025-03-01T09:00:00Z', caption: 'the new one', captured_at: '2025-03-01T10:00:00Z', views: 900 });
  // (the anchor day itself is outside the baseline, so the new post never sets its own bar)
  assert.equal(loadPostHistoryMedian(OTHER, 'instagram', 'reel'), 300);
  const vm = loadPostHistory(OTHER, { limit: 50 });
  const focal = vm.posts.find((p) => p.id === 30);
  assert.equal(focal.typicalMultiple, 3);
});

test('suggestions: the Dubré clip is one creative; members keep their own figures', () => {
  const db = freshDb();
  seedMax(db);
  const vm = loadCreativeSuggestions(MAX, {});
  assert.equal(vm.ok, true);
  const clip = vm.groups.find((g) => g.postIds.includes(1651));
  assert.deepEqual(clip.postIds, [1631, 1644, 1646, 1651]);
  assert.equal(clip.confidence, 'review');
  assert.deepEqual(clip.platforms.slice().sort(), ['facebook', 'instagram', 'tiktok', 'youtube']);
  const byId = Object.fromEntries(clip.members.map((m) => [m.postId, m]));
  assert.equal(byId[1651].views, 4221780);
  assert.equal(byId[1646].views, 627007);
  assert.equal(byId[1631].views, 492630);
  assert.equal(byId[1644].views, 69274);
  assert.equal(byId[1631].likes, null, 'absent likes stay null, never 0');
  assert.equal(byId[1644].capturedAt, '2026-09-21T18:05:44.663Z');
  assert.equal(Object.prototype.hasOwnProperty.call(clip, 'totalViews'), false, 'no cross-platform total');
  // postId focus narrows to the one suggestion containing it.
  assert.deepEqual(loadCreativeSuggestions(MAX, { postId: 1644 }).groups.map((g) => g.postIds), [[1631, 1644, 1646, 1651]]);
  assert.deepEqual(loadCreativeSuggestions(MAX, { postId: 1600 }).groups, []);
});

test('suggestions: a live manual override takes its posts out of matching', () => {
  const db = freshDb();
  seedMax(db);
  overrides.assignGroup(MAX, [1645, 1648], 'cr-1645-1648', { source: 'suggestion-accepted', rulesVersion: 1 });
  overrides.assignSolo(MAX, 1644);
  const vm = loadCreativeSuggestions(MAX, {});
  assert.ok(!vm.groups.some((g) => g.postIds.includes(1645) || g.postIds.includes(1648)));
  const clip = vm.groups.find((g) => g.postIds.includes(1651));
  assert.deepEqual(clip.postIds, [1631, 1646, 1651], 'the split TikTok post is not re-suggested');
  assert.deepEqual(vm.manualGroups, [{ groupId: 'cr-1645-1648', postIds: [1645, 1648], source: 'suggestion-accepted' }]);
  // Undo puts them back into matching.
  overrides.undoOverrides(MAX, [1644, 1645, 1648]);
  const again = loadCreativeSuggestions(MAX, {});
  assert.deepEqual(again.groups.find((g) => g.postIds.includes(1651)).postIds, [1631, 1644, 1646, 1651]);
  assert.deepEqual(again.manualGroups, []);
});

test('no DB: honest empty shapes', () => {
  closeDatabase();
  assert.deepEqual(loadCreativeSuggestions(MAX, {}), { ok: true, accountId: MAX, rulesVersion: 1, groups: [], manualGroups: [] });
  assert.deepEqual(loadPostHistory(MAX), { accountId: MAX, total: 0, posts: [], aggregates: null });
});
