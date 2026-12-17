'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron before any DB imports
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-read-models-seeded-'));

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

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  const dbPath = path.join(TEST_BASE, `seeded-${_counter}.sqlite`);
  bootstrap(dbPath);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Seed helpers
// ---------------------------------------------------------------------------

const NOW = new Date().toISOString();

function seedAccount(db, id, name, opts = {}) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, opts.archivedAt || null, NOW, NOW);
}

function seedPlatform(db, accountId, platformKey, basePlatform, enabled = 1) {
  db.prepare(`
    INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(accountId, platformKey, basePlatform, enabled, NOW, NOW);
}

function seedSnapshot(db, accountId, platformKey, basePlatform, snapshotDate, followers, scrapedAt) {
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, snapshotDate, scrapedAt || NOW, followers);
}

function seedSpotifySnapshot(db, accountId, snapshotDate, monthlyListeners) {
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, monthly_listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, 'spotify', 'spotify', snapshotDate, NOW, monthlyListeners);
}

function seedPost(db, accountId, platformKey, basePlatform, externalId, publishedAt, opts = {}) {
  const canonicalKey = `${platformKey}\x00${externalId}`;
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, url, published_at, indexed_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, externalId, canonicalKey,
    opts.caption || 'Test post', opts.url || null, publishedAt, NOW, opts.deletedAt || null);
  const row = db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey);
  return row ? row.id : null;
}

function seedMetric(db, postId, capturedAt, likes, comments, views) {
  db.prepare(`
    INSERT OR IGNORE INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, '{}')
  `).run(postId, capturedAt, likes, comments, views);
}

// ---------------------------------------------------------------------------
// Workspace read model — seeded
// ---------------------------------------------------------------------------

// 2026-09-25 optimize-16 w0-3: owner decision 10 dropped the summed "reach"; artists
// order by data-present, then post count, then name, and each account's latest
// reading is listed in `audience`.
test('workspace: returns artists in data/posts/name order with per-account readings', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  const A2 = 'aaaaaaaa-0000-0000-0000-000000000002';
  seedAccount(db, A1, 'Low Reach Artist');
  seedAccount(db, A2, 'High Reach Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A2, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-04-10', 500, '2026-04-10T10:00:00.000Z');
  seedSnapshot(db, A2, 'instagram', 'instagram', '2026-04-10', 5000, '2026-04-10T10:00:00.000Z');

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: { user: { name: 'You', role: 'Admin' }, orgMode: false, aiEnabled: false } });
  assert.strictEqual(result.artists.length, 2);
  assert.strictEqual(result.artists[0].id, A2);
  assert.deepEqual(result.artists[0].audience.map(a => a.value), [5000]);
  assert.strictEqual(result.artists[1].id, A1);
  assert.deepEqual(result.artists[1].audience.map(a => a.value), [500]);
  assert.strictEqual(result.activeArtistId, A2);
  closeDatabase();
});

// 2026-09-25 optimize-16 w0-3: followers and monthly listeners are never added
// together (decision 10) — each is listed with its own named measure.
test('workspace: followers and monthly_listeners are listed per platform, never summed', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Multi Platform Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-04-10', 1000, NOW);
  seedSpotifySnapshot(db, A1, '2026-04-10', 3000);

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: { user: { name: 'You', role: 'Admin' }, orgMode: false, aiEnabled: false } });
  assert.strictEqual(result.artists[0].totalReach, undefined);
  assert.deepEqual(result.artists[0].audience.map(a => [a.platformKey, a.measure, a.value]),
    [['instagram', 'followers', 1000], ['spotify', 'monthly_listeners', 3000]]);
  assert.ok(result.artists[0].enabledPlatforms.includes('instagram'));
  assert.ok(result.artists[0].enabledPlatforms.includes('spotify'));
  closeDatabase();
});

test('workspace: lastScrapedAt is max scraped_at across all platforms', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-04-09', 100, '2026-04-09T10:00:00.000Z');
  seedSnapshot(db, A1, 'tiktok',    'tiktok',    '2026-04-10', 200, '2026-04-10T12:00:00.000Z');

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: { user: { name: 'You', role: 'Admin' }, orgMode: false, aiEnabled: false } });
  assert.strictEqual(result.artists[0].lastScrapedAt, '2026-04-10T12:00:00.000Z');
  closeDatabase();
});

test('workspace: postCount reflects only non-deleted posts', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPost(db, A1, 'instagram', 'instagram', 'post1', '2026-04-01T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'post2', '2026-04-02T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'post3', '2026-04-03T00:00:00.000Z', { deletedAt: NOW });

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: { user: { name: 'You', role: 'Admin' }, orgMode: false, aiEnabled: false } });
  assert.strictEqual(result.artists[0].postCount, 2);
  closeDatabase();
});

test('workspace: passes through settings fields', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: { user: { name: 'Jane', role: 'Org Admin' }, orgMode: true, aiEnabled: true } });
  assert.strictEqual(result.user.name, 'Jane');
  assert.strictEqual(result.user.role, 'Org Admin');
  assert.strictEqual(result.orgMode, true);
  assert.strictEqual(result.aiEnabled, true);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Dashboard read model — seeded
// ---------------------------------------------------------------------------

test('dashboard: returns correct artist fields', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Test Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-04-10', 1500, NOW);

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  assert.ok(result.artist);
  assert.strictEqual(result.artist.id, A1);
  assert.strictEqual(result.artist.name, 'Test Artist');
  assert.strictEqual(result.artist.totalReach, 1500);
  assert.ok(result.artist.enabledPlatforms.includes('instagram'));
  assert.strictEqual(result.anomalies, null);
  closeDatabase();
});

test('dashboard: delta7d computed from daily_snapshots history', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Seed 10 days: 2026-04-01 → 2026-04-10, followers = 1000 + i*100
  // latest = 2026-04-10 → 1900; priorCutoff = 2026-04-04 (6 days back, Rule W's
  // BASE_MIN_DAYS — 2026-09-27 optimize-16 u211 outbound-parity fix); prior at
  // 2026-04-04 = 1300
  // expected delta7d = round((1900 - 1300) / 1300 * 1000) / 10 = 46.2
  for (let i = 0; i < 10; i++) {
    const d = new Date('2026-04-01T00:00:00.000Z');
    d.setUTCDate(d.getUTCDate() + i);
    const dateKey = d.toISOString().slice(0, 10);
    seedSnapshot(db, A1, 'instagram', 'instagram', dateKey, 1000 + i * 100, d.toISOString());
  }

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  const card = result.platformCards.find(c => c.platform === 'instagram');
  assert.ok(card, 'expected instagram card');
  assert.strictEqual(card.followers, 1900);
  assert.strictEqual(card.delta7d, 46.2);
  closeDatabase();
});

test('dashboard: delta7d is not falsely 0 for imported/stale histories (P1 regression)', () => {
  // Reproduces the wall-clock bug: latest snapshot is 9 days ago,
  // sevenDaysAgo from Date.now() lands after the latest snapshot → prior === latest → delta 0.
  // With the fix, the anchor is the latest snapshot date, not today.
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // "Old" history from 9-18 days ago relative to a fixed past date
  for (let i = 0; i < 10; i++) {
    const d = new Date('2026-03-20T00:00:00.000Z');
    d.setUTCDate(d.getUTCDate() + i);
    const dateKey = d.toISOString().slice(0, 10);
    seedSnapshot(db, A1, 'instagram', 'instagram', dateKey, 1000 + i * 100, d.toISOString());
  }
  // latest = 2026-03-29 → 1900; priorCutoff = 2026-03-23 (6 days back, Rule W's
  // BASE_MIN_DAYS — 2026-09-27 optimize-16 u211 outbound-parity fix); prior at
  // 2026-03-23 = 1300
  // delta7d = 46.2, NOT 0 or null

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  const card = result.platformCards.find(c => c.platform === 'instagram');
  assert.ok(card, 'expected instagram card');
  // Must not be 0 (the bug) or null (insufficient history)
  assert.ok(card.delta7d !== 0, `delta7d should not be 0; got ${card.delta7d}`);
  assert.ok(card.delta7d !== null, `delta7d should not be null; got ${card.delta7d}`);
  assert.strictEqual(card.delta7d, 46.2);
  closeDatabase();
});

test('dashboard: recent posts capped at 20 per platform_key, sorted by freshest evidence desc', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Seed 25 instagram posts — only the newest 20 should show up in the IG group.
  for (let i = 1; i <= 25; i++) {
    const d = new Date(`2026-04-${String(i).padStart(2, '0')}T00:00:00.000Z`);
    seedPost(db, A1, 'instagram', 'instagram', `post${i}`, d.toISOString(), { caption: `Post ${i}` });
  }

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  assert.strictEqual(result.recentPostGroups.length, 1);
  const igGroup = result.recentPostGroups[0];
  assert.strictEqual(igGroup.platformKey, 'instagram');
  assert.strictEqual(igGroup.posts.length, 20);
  assert.strictEqual(igGroup.count, 20);
  // Newest post first.
  assert.ok(igGroup.posts[0].publishedAt > igGroup.posts[19].publishedAt);
  // Flat union tracks the grouped posts.
  assert.strictEqual(result.recentPosts.length, 20);
  closeDatabase();
});

test('dashboard: recentPostGroups returned per platform_key (instagram vs instagram_2 stay separate)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'instagram_2', 'instagram');
  seedPlatform(db, A1, 'youtube', 'youtube');
  // 3 IG primary, 2 IG_2, 4 YouTube — all freshly published.
  for (let i = 1; i <= 3; i++) {
    seedPost(db, A1, 'instagram', 'instagram', `ig-${i}`, `2026-04-0${i}T00:00:00.000Z`);
  }
  for (let i = 1; i <= 2; i++) {
    seedPost(db, A1, 'instagram_2', 'instagram', `ig2-${i}`, `2026-04-0${i}T00:00:00.000Z`);
  }
  for (let i = 1; i <= 4; i++) {
    seedPost(db, A1, 'youtube', 'youtube', `yt-${i}`, `2026-04-0${i}T00:00:00.000Z`);
  }

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  const byKey = Object.fromEntries(result.recentPostGroups.map(g => [g.platformKey, g]));
  assert.ok(byKey.instagram,   'expected instagram group');
  assert.ok(byKey.instagram_2, 'expected instagram_2 group');
  assert.ok(byKey.youtube,     'expected youtube group');
  assert.strictEqual(byKey.instagram.posts.length, 3);
  assert.strictEqual(byKey.instagram_2.posts.length, 2);
  assert.strictEqual(byKey.youtube.posts.length, 4);
  // Both IG groups carry base_platform=instagram but must NOT be merged.
  assert.strictEqual(byKey.instagram.basePlatform, 'instagram');
  assert.strictEqual(byKey.instagram_2.basePlatform, 'instagram');
  assert.notStrictEqual(byKey.instagram.platformKey, byKey.instagram_2.platformKey);
  closeDatabase();
});

test('dashboard: enabled platforms with zero recent posts still surface as empty groups', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  // Only instagram has posts — tiktok tab should still appear as an empty group.
  seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-10T00:00:00.000Z');

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  const keys = result.recentPostGroups.map(g => g.platformKey).sort();
  assert.deepStrictEqual(keys, ['instagram', 'tiktok']);
  const tt = result.recentPostGroups.find(g => g.platformKey === 'tiktok');
  assert.strictEqual(tt.posts.length, 0);
  assert.strictEqual(tt.count, 0);
  closeDatabase();
});

test('dashboard: posts beyond the newest-20 window roll off Recent posts but remain in history/calendar', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // 25 posts all in April 2026 — 25th is newest, 1st is oldest. Use noon UTC
  // so the calendar read model's local-date bucketing lands in April for
  // every reasonable host timezone.
  for (let i = 1; i <= 25; i++) {
    seedPost(db, A1, 'instagram', 'instagram', `p${i}`, `2026-04-${String(i).padStart(2, '0')}T12:00:00.000Z`);
  }

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const dashboard = loadDashboard(A1);
  const group = dashboard.recentPostGroups.find(g => g.platformKey === 'instagram');
  const dashboardIds = group.posts.map(p => p.externalPostId);
  // The 5 oldest posts fall outside the newest-20 window.
  for (let i = 1; i <= 5; i++) {
    assert.ok(!dashboardIds.includes(`p${i}`), `Recent posts must exclude older post p${i}`);
  }
  for (let i = 6; i <= 25; i++) {
    assert.ok(dashboardIds.includes(`p${i}`), `Recent posts must include post p${i}`);
  }

  // Archive/history must still see all 25.
  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const history = loadPostHistory(A1, { limit: 500 });
  assert.strictEqual(history.total, 25);

  // Calendar preserves historical posts outside the dashboard window too.
  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const cal = loadCalendar(A1, 2026, 4);
  assert.strictEqual(cal.totalPosts, 25);
  closeDatabase();
});

test('dashboard: latest metric joined onto recent posts', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  const postId = seedPost(db, A1, 'instagram', 'instagram', 'post1', '2026-04-10T00:00:00.000Z');
  // Two metric points — only the latest should be used
  seedMetric(db, postId, '2026-04-10T08:00:00.000Z', 100, 5, 1000);
  seedMetric(db, postId, '2026-04-11T08:00:00.000Z', 250, 12, 3000);

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  assert.strictEqual(result.recentPosts.length, 1);
  assert.strictEqual(result.recentPosts[0].likes, 250);
  assert.strictEqual(result.recentPosts[0].views, 3000);
  closeDatabase();
});

test('dashboard: postsIndexed counts non-deleted posts for account', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-01T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-02T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p3', '2026-04-03T00:00:00.000Z', { deletedAt: NOW });

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  assert.strictEqual(result.postsIndexed, 2);
  closeDatabase();
});

// Iteration 15 (deep audit, performance): per-platform postCount is now
// served from a single grouped query (was N queries in the .map). This
// regression test fans out posts across 3 distinct platforms and a
// deleted post, and asserts each card reports the right count.
test('dashboard: platformCards.postCount is per-platform, excludes deleted (single-query refactor)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Multi Platform Artist');
  seedPlatform(db, A1, 'instagram',   'instagram');
  seedPlatform(db, A1, 'instagram_2', 'instagram');
  seedPlatform(db, A1, 'tiktok',      'tiktok');
  // instagram = 2 live posts, instagram_2 = 1 live + 1 deleted, tiktok = 3 live.
  seedPost(db, A1, 'instagram',   'instagram', 'ig1', '2026-04-01T00:00:00.000Z');
  seedPost(db, A1, 'instagram',   'instagram', 'ig2', '2026-04-02T00:00:00.000Z');
  seedPost(db, A1, 'instagram_2', 'instagram', 'i2a', '2026-04-03T00:00:00.000Z');
  seedPost(db, A1, 'instagram_2', 'instagram', 'i2b', '2026-04-04T00:00:00.000Z', { deletedAt: NOW });
  seedPost(db, A1, 'tiktok',      'tiktok',    'tt1', '2026-04-05T00:00:00.000Z');
  seedPost(db, A1, 'tiktok',      'tiktok',    'tt2', '2026-04-06T00:00:00.000Z');
  seedPost(db, A1, 'tiktok',      'tiktok',    'tt3', '2026-04-07T00:00:00.000Z');

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  const byKey = Object.fromEntries(result.platformCards.map((c) => [c.platform, c.postCount]));
  assert.equal(byKey['instagram'], 2);
  assert.equal(byKey['instagram_2'], 1, 'deleted_at post must be excluded');
  assert.equal(byKey['tiktok'], 3);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Calendar read model — seeded
// ---------------------------------------------------------------------------

test('calendar: buckets posts by local-time day for requested month', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  // Posts in April 2026 on days 5, 10, 15 (UTC noon = local noon in any TZ offset ≤ 12h)
  seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-05T12:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-10T12:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p3', '2026-04-15T12:00:00.000Z');
  // Post in March — must NOT appear
  seedPost(db, A1, 'instagram', 'instagram', 'p4', '2026-03-28T12:00:00.000Z');

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A1, 2026, 4);
  assert.strictEqual(result.totalPosts, 3);
  assert.ok(result.days[5], 'day 5 should have a post');
  assert.ok(result.days[10], 'day 10 should have a post');
  assert.ok(result.days[15], 'day 15 should have a post');
  assert.ok(!result.days[28], 'day 28 should not appear (March post)');
  closeDatabase();
});

test('calendar: null published_at posts excluded from days bucket', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPost(db, A1, 'instagram', 'instagram', 'p1', null); // null published_at
  seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-10T12:00:00.000Z');

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A1, 2026, 4);
  assert.strictEqual(result.totalPosts, 1);
  assert.ok(result.days[10]);
  closeDatabase();
});

test('calendar: totalIndexed includes null published_at posts', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPost(db, A1, 'instagram', 'instagram', 'p1', null);
  seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-10T12:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p3', '2026-05-01T12:00:00.000Z'); // different month

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A1, 2026, 4);
  assert.strictEqual(result.totalPosts, 1);   // only the April post
  assert.strictEqual(result.totalIndexed, 3); // all 3 posts in the archive
  closeDatabase();
});

// HARD-002: a post with NO post_metric_points row must yield null likes/comments/
// views (the LEFT JOIN found nothing) — never a fabricated 0. The old
// COALESCE(mp.x,0) coerced the absent metric to 0, defeating the renderer's
// honest "—" path. A genuinely-measured 0 must still survive as 0.
test('calendar: absent metric point yields null metrics (HARD-002), genuine 0 survives', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  // p1: no metric point at all → all metrics null (unknown).
  const p1 = seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-05T12:00:00.000Z');
  // p2: a real measurement that happens to be 0 → must stay 0 (a real value).
  const p2 = seedPost(db, A1, 'tiktok', 'tiktok', 'p2', '2026-04-06T12:00:00.000Z');
  seedMetric(db, p2, '2026-04-06T13:00:00.000Z', 0, 0, 0);

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A1, 2026, 4);
  const byId = {};
  for (const arr of Object.values(result.days)) for (const post of arr) byId[post.id] = post;

  assert.strictEqual(byId[p1].likes, null, 'absent metric → likes null, not 0');
  assert.strictEqual(byId[p1].comments, null, 'absent metric → comments null, not 0');
  assert.strictEqual(byId[p1].views, null, 'absent metric → views null, not 0');
  assert.strictEqual(byId[p2].likes, 0, 'genuine measured 0 likes stays 0');
  assert.strictEqual(byId[p2].comments, 0, 'genuine measured 0 comments stays 0');
  // HARD-019: `views` is the ONE metric where 0 is not a measurement. A post can
  // truly have 0 likes and 0 comments; a LIFETIME view counter reading 0 is a
  // failed read (no view-reporting platform on the workspace has a single
  // views=0 row that is not a known fabrication). This assertion previously read
  // `0` and was one of the surfaces printing the fabrication.
  assert.strictEqual(byId[p2].views, null, 'a 0 on a lifetime view counter renders "—"');
  closeDatabase();
});

// HARD-008: Facebook (and Bluesky) have no per-post `views` at the source. Even
// when a metric point stores integer 0 for views, the calendar must surface it
// as null (PLATFORMS_NO_VIEWS) so the renderer shows "—", not a fabricated "0
// views". likes/comments on those platforms are real and must NOT be nulled.
test('calendar: Facebook real views flow through (HARD-008 revised); Bluesky still nulled', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  const fb = seedPost(db, A1, 'facebook', 'facebook', 'fb1', '2026-04-07T12:00:00.000Z');
  // FB genuinely reports views now — a real count must be preserved.
  seedMetric(db, fb, '2026-04-07T13:00:00.000Z', 18, 1, 3400);
  const bs = seedPost(db, A1, 'bluesky', 'bluesky', 'bs1', '2026-04-08T12:00:00.000Z');
  // Bluesky has no impression metric → views nulled regardless of stored value.
  seedMetric(db, bs, '2026-04-08T13:00:00.000Z', 4, 0, 0);

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar(A1, 2026, 4);
  const fbPost = Object.values(result.days).flat().find(p => p.id === fb);
  const bsPost = Object.values(result.days).flat().find(p => p.id === bs);

  assert.strictEqual(fbPost.views, 3400, 'FB real views preserved (no longer blanket-nulled)');
  assert.strictEqual(fbPost.likes, 18, 'FB likes are real and preserved');
  assert.strictEqual(fbPost.comments, 1, 'FB comments are real and preserved');
  assert.strictEqual(bsPost.views, null, 'Bluesky has no source views → null');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Post history read model — seeded
// ---------------------------------------------------------------------------

test('postHistory: returns all posts for account, default sort recent', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-01T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-10T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p3', '2026-04-05T00:00:00.000Z');

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory(A1);
  assert.strictEqual(result.total, 3);
  assert.strictEqual(result.posts.length, 3);
  // Default sort: recent first
  assert.ok(result.posts[0].publishedAt > result.posts[1].publishedAt);
  closeDatabase();
});

test('postHistory: sort=oldest reverses order', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-01T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-10T00:00:00.000Z');

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory(A1, { sort: 'oldest' });
  assert.ok(result.posts[0].publishedAt < result.posts[1].publishedAt);
  closeDatabase();
});

test('postHistory: limit and offset work correctly, total ignores them', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  for (let i = 1; i <= 10; i++) {
    seedPost(db, A1, 'instagram', 'instagram', `p${i}`, `2026-04-${String(i).padStart(2, '0')}T00:00:00.000Z`);
  }

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory(A1, { limit: 3, offset: 2 });
  assert.strictEqual(result.total, 10);  // total is not affected by limit/offset
  assert.strictEqual(result.posts.length, 3);
  closeDatabase();
});

test('postHistory: a measured row carries sourceFacts from its latest point; an unmeasured row carries null', () => {
  // 1.9 D Content Task 6.
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  const measured = seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-02T00:00:00.000Z');
  const bare = seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-01T00:00:00.000Z');
  seedMetric(db, measured, '2026-04-05T10:00:00.000Z', 1, 0, 10);
  seedMetric(db, measured, '2026-04-09T10:00:00.000Z', 3, 1, 30);

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory(A1, { limit: 1, offset: 0 });
  assert.strictEqual(result.total, 2);
  assert.strictEqual(result.posts.length, 1);
  assert.strictEqual(result.posts[0].id, measured);
  assert.strictEqual(result.posts[0].capturedAt, '2026-04-09T10:00:00.000Z');
  assert.strictEqual(result.posts[0].sourceFacts.capturedAt, '2026-04-09T10:00:00.000Z');
  assert.strictEqual(result.posts[0].sourceFacts.dataThrough, '2026-04-09');
  const next = loadPostHistory(A1, { limit: 1, offset: 1 });
  assert.strictEqual(next.posts[0].id, bare);
  assert.strictEqual(next.posts[0].sourceFacts, null);
  closeDatabase();
});

test('postHistory: platform filter matches compound key and base platform', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPost(db, A1, 'instagram',   'instagram', 'p1', '2026-04-01T00:00:00.000Z');
  seedPost(db, A1, 'instagram_2', 'instagram', 'p2', '2026-04-02T00:00:00.000Z');
  seedPost(db, A1, 'tiktok',      'tiktok',    'p3', '2026-04-03T00:00:00.000Z');

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  // Filter by base platform — should match both 'instagram' and 'instagram_2'
  const result = loadPostHistory(A1, { platform: 'instagram' });
  assert.strictEqual(result.total, 2);
  assert.ok(result.posts.every(p => p.basePlatform === 'instagram'));

  // Filter by compound key — should match only 'instagram_2'
  const result2 = loadPostHistory(A1, { platform: 'instagram_2' });
  assert.strictEqual(result2.total, 1);
  assert.strictEqual(result2.posts[0].platform, 'instagram_2');
  closeDatabase();
});

test('postHistory: deleted posts excluded', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-01T00:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-02T00:00:00.000Z', { deletedAt: NOW });

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory(A1);
  assert.strictEqual(result.total, 1);
  closeDatabase();
});

test('postHistory (1.9 D Content Task 10): removed:true lists only the deleted posts, with removedAt', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  const live = seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-01T00:00:00.000Z');
  const gone = seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-02T00:00:00.000Z', { deletedAt: '2026-04-09T10:00:00.000Z' });

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const removed = loadPostHistory(A1, { removed: true });
  assert.strictEqual(removed.total, 1);
  assert.deepStrictEqual(removed.posts.map((p) => p.id), [gone]);
  assert.strictEqual(removed.posts[0].removedAt, '2026-04-09T10:00:00.000Z');
  assert.strictEqual(removed.aggregates, null);
  const dflt = loadPostHistory(A1);
  assert.deepStrictEqual(dflt.posts.map((p) => p.id), [live]);
  assert.ok(!('removedAt' in dflt.posts[0]), 'the default row carries no removedAt');
  closeDatabase();
});

test('postHistory: mostLikes sort uses latest metric point', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Artist');
  const p1 = seedPost(db, A1, 'instagram', 'instagram', 'p1', '2026-04-01T00:00:00.000Z');
  const p2 = seedPost(db, A1, 'instagram', 'instagram', 'p2', '2026-04-02T00:00:00.000Z');
  seedMetric(db, p1, '2026-04-01T10:00:00.000Z', 50, 2, 500);
  seedMetric(db, p2, '2026-04-02T10:00:00.000Z', 999, 10, 5000);

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory(A1, { sort: 'mostLikes' });
  assert.strictEqual(result.posts[0].likes, 999);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Post history read model — 1.6-C day-collapsed capture history (opt-in)
// ---------------------------------------------------------------------------

// Stable token of the history query, compared with ALL whitespace removed so a
// reflow of the SQL text cannot silently zero the counter.
// 1.9 N7: the day rule moved into the view post_metric_daily (migration 095).
const HISTORY_QUERY_TOKEN = 'FROMpost_metric_daily';

// Count the history queries a call prepares (the connection is a singleton, so
// wrapping this instance's prepare sees the read model's statements).
function countHistoryQueries(db, fn) {
  const orig = db.prepare;
  let n = 0;
  db.prepare = function prepareSpy(sql) {
    if (String(sql).replace(/\s+/g, '').includes(HISTORY_QUERY_TOKEN)) n++;
    return orig.call(this, sql);
  };
  try { fn(); } finally { delete db.prepare; }
  if (db.prepare !== orig) db.prepare = orig;
  return n;
}

test('postHistory (1.6-C): the default call issues ZERO history queries and rows carry no history key', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000460';
  seedAccount(db, A1, 'History Default Artist');
  const postId = seedPostTyped(db, A1, 'tiktok', 'ph-default', '2026-05-29T12:00:00.000Z', 'video');
  seedMetricFull(db, postId, '2026-05-30T09:00:00.000Z', { likes: 2, views: 20 });
  seedMetricFull(db, postId, '2026-05-31T09:00:00.000Z', { likes: 4, views: 40 });

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  for (const opts of [undefined, {}, { withHistory: false }, { limit: 10, sort: 'recent' }]) {
    let out;
    const n = countHistoryQueries(db, () => { out = loadPostHistory(A1, opts); });
    assert.strictEqual(n, 0, `no history query for opts ${JSON.stringify(opts)}`);
    assert.strictEqual(out.posts.length, 1);
    assert.ok(!('history' in out.posts[0]), `no history key for opts ${JSON.stringify(opts)}`);
    assert.strictEqual(out.posts[0].views, 40, 'latest-point fields unchanged');
  }
  // The counter itself is live: the opt-in call on the same data counts exactly one.
  const n1 = countHistoryQueries(db, () => { loadPostHistory(A1, { withHistory: true }); });
  assert.strictEqual(n1, 1);
  closeDatabase();
});

test('postHistory (1.6-C): history is one entry per UTC day, ascending, figures from the LAST capture of the day', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000461';
  seedAccount(db, A1, 'History Artist');
  const postId = seedPostTyped(db, A1, 'tiktok', 'ph-hist', '2026-05-29T12:00:00.000Z', 'video');
  // Inserted out of chronological order so ORDER BY, not insertion order, is pinned.
  seedMetricFull(db, postId, '2026-05-31T22:00:00.000Z', { likes: 11, comments: 3, views: 140 });
  seedMetricFull(db, postId, '2026-05-30T09:00:00.000Z', { likes: 2, comments: 0, views: 20 });
  seedMetricFull(db, postId, '2026-05-31T03:00:00.000Z', { likes: 5, comments: 1, views: 50 });
  // Earlier same-day row with a HIGHER likes figure: a per-column MAX would pick 12.
  seedMetricFull(db, postId, '2026-05-31T10:00:00.000Z', { likes: 12, comments: 2, views: 90 });
  seedMetricFull(db, postId, '2026-06-01T06:00:00.000Z', { likes: 13, comments: 4, views: 160 });
  // Live-data shape: a same-instant duplicate pair ~35ms apart, identical figures.
  seedMetricFull(db, postId, '2026-06-01T18:15:20.220Z', { likes: 17, comments: null, views: 210 });
  seedMetricFull(db, postId, '2026-06-01T18:15:20.255Z', { likes: 17, comments: null, views: 210 });

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const p = loadPostHistory(A1, { withHistory: true }).posts[0];
  assert.deepStrictEqual(p.history, [
    { day: '2026-05-30', capturedAt: '2026-05-30T09:00:00.000Z', views: 20, likes: 2, comments: 0 },
    { day: '2026-05-31', capturedAt: '2026-05-31T22:00:00.000Z', views: 140, likes: 11, comments: 3 },
    { day: '2026-06-01', capturedAt: '2026-06-01T18:15:20.255Z', views: 210, likes: 17, comments: null },
  ], 'one entry/day, ascending, last-of-day row (genuine 0 kept, SQL NULL kept, dup pair collapsed)');
  // The existing latest-point fields are untouched by the additive history.
  assert.strictEqual(p.views, 210);
  assert.strictEqual(p.likes, 17);
  assert.strictEqual(p.comments, null);
  closeDatabase();
});

test('postHistory (1.6-C): day key is the UTC date of captured_at, independent of the process timezone', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000465';
  seedAccount(db, A1, 'History TZ Artist');
  const postId = seedPostTyped(db, A1, 'tiktok', 'ph-tz', '2026-05-29T12:00:00.000Z', 'video');
  // Both instants are May 31 in America/Chicago (18:30 and 21:00 CDT). A local-time
  // bucketing would merge them into one May-31 entry; the UTC rule keeps two days.
  seedMetricFull(db, postId, '2026-05-31T23:30:00.000Z', { likes: 7, views: 70 });
  seedMetricFull(db, postId, '2026-06-01T02:00:00.000Z', { likes: 9, views: 90 });

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const hist = loadPostHistory(A1, { withHistory: true }).posts[0].history;
  assert.strictEqual(hist.length, 2, 'two UTC days, not one local day');
  const june1 = hist.find((h) => h.capturedAt === '2026-06-01T02:00:00.000Z');
  assert.ok(june1, 'the 02:00Z capture is present');
  assert.strictEqual(june1.day, '2026-06-01', 'UTC date, never the local (May 31) date');
  assert.strictEqual(hist[0].day, '2026-05-31');
  closeDatabase();
});

test('postHistory (1.6-C): history is account-scoped — a point stamped with another account_id never appears', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000466';
  const A2 = 'aaaaaaaa-0000-0000-0000-000000000467';
  seedAccount(db, A1, 'History Scope Artist');
  seedAccount(db, A2, 'Other Artist');
  const postId = seedPostTyped(db, A1, 'tiktok', 'ph-scope', '2026-05-29T12:00:00.000Z', 'video');
  seedMetricFull(db, postId, '2026-06-01T10:00:00.000Z', { likes: 10, views: 100 });
  seedMetricFull(db, postId, '2026-06-02T10:00:00.000Z', { likes: 20, views: 200 });
  // Same post id, other account_id (the column has no FK; UNIQUE is post_id +
  // captured_at, so these use distinct instants). One would WIN June 1's
  // last-of-day slot if unscoped; the other would add a June 5 day.
  const foreign = db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?, ?, ?, ?, NULL, ?, '{}')
  `);
  foreign.run(postId, A2, '2026-06-01T23:00:00.000Z', 99999, 99999);
  foreign.run(postId, A2, '2026-06-05T10:00:00.000Z', 88888, 88888);

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const hist = loadPostHistory(A1, { withHistory: true }).posts[0].history;
  assert.deepStrictEqual(hist, [
    { day: '2026-06-01', capturedAt: '2026-06-01T10:00:00.000Z', views: 100, likes: 10, comments: null },
    { day: '2026-06-02', capturedAt: '2026-06-02T10:00:00.000Z', views: 200, likes: 20, comments: null },
  ], 'foreign-account points neither win a day nor add one');
  closeDatabase();
});

test('postHistory (1.6-C): a post with no points gets history: []; ONE history query per page, none for an empty page', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000462';
  seedAccount(db, A1, 'History Batch Artist');
  const withPts = seedPostTyped(db, A1, 'tiktok', 'ph-a', '2026-05-02T00:00:00.000Z', 'video');
  const noPts = seedPostTyped(db, A1, 'tiktok', 'ph-b', '2026-05-01T00:00:00.000Z', 'video');
  const third = seedPostTyped(db, A1, 'instagram_2', 'ph-c', '2026-05-03T00:00:00.000Z', 'reel');
  seedMetricFull(db, withPts, '2026-05-03T00:00:00.000Z', { likes: 1, views: 10 });
  seedMetricFull(db, withPts, '2026-05-04T00:00:00.000Z', { likes: 2, views: 20 });
  seedMetricFull(db, third, '2026-05-04T00:00:00.000Z', { likes: 5, views: 50 });

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  let out;
  const n = countHistoryQueries(db, () => { out = loadPostHistory(A1, { withHistory: true }); });
  assert.strictEqual(n, 1, 'exactly ONE history query for the page, not one per row');
  const byId = new Map(out.posts.map((p) => [p.id, p]));
  assert.deepStrictEqual(byId.get(withPts).history.map((h) => h.day), ['2026-05-03', '2026-05-04']);
  assert.deepStrictEqual(byId.get(third).history.map((h) => h.views), [50]);
  assert.ok(Array.isArray(byId.get(noPts).history), 'history is always an array when opted in');
  assert.deepStrictEqual(byId.get(noPts).history, []);

  let empty;
  const n0 = countHistoryQueries(db, () => { empty = loadPostHistory(A1, { offset: 50, withHistory: true }); });
  assert.deepStrictEqual(empty.posts, []);
  assert.strictEqual(n0, 0, 'an empty page issues no history query');
  closeDatabase();
});

test('postHistory (1.6-C): history views use the row\'s measuredViews gate (incapable platform/shape -> null, never 0)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000463';
  seedAccount(db, A1, 'History Honesty Artist');
  const bsky = seedPostTyped(db, A1, 'bluesky', 'ph-bsky', '2026-04-01T12:00:00.000Z', 'post');
  seedMetricFull(db, bsky, '2026-04-02T00:00:00.000Z', { likes: 100, views: 0 });
  seedMetricFull(db, bsky, '2026-04-03T00:00:00.000Z', { likes: 250, views: 7 });
  // Instagram static image: shape never carries a view count, even if a value was stored.
  const igImage = seedPostTyped(db, A1, 'instagram', 'ph-igimg', '2026-04-01T11:00:00.000Z', 'image');
  seedMetricFull(db, igImage, '2026-04-02T00:00:00.000Z', { likes: 40, views: 500 });
  // View-bearing TikTok: a 0 lifetime counter is a failed read (null), a real count survives.
  const tk = seedPostTyped(db, A1, 'tiktok', 'ph-tk0', '2026-04-01T10:00:00.000Z', 'video');
  seedMetricFull(db, tk, '2026-04-02T00:00:00.000Z', { likes: 3, views: 0 });
  seedMetricFull(db, tk, '2026-04-03T00:00:00.000Z', { likes: 4, views: 900 });

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const byId = new Map(loadPostHistory(A1, { withHistory: true }).posts.map((p) => [p.id, p]));
  const b = byId.get(bsky);
  assert.deepStrictEqual(b.history.map((h) => h.views), [null, null], 'bluesky history views null');
  assert.deepStrictEqual(b.history.map((h) => h.likes), [100, 250], 'real likes survive');
  assert.strictEqual(b.views, null, 'row and history agree');
  const ig = byId.get(igImage);
  assert.deepStrictEqual(ig.history.map((h) => h.views), [null], 'IG image history views null');
  assert.strictEqual(ig.views, null);
  const t = byId.get(tk);
  assert.deepStrictEqual(t.history.map((h) => h.views), [null, 900], 'failed-read 0 -> null; real count kept');
  assert.strictEqual(t.views, 900);
  closeDatabase();
});

test('postHistory (1.6-C): history days pin to loadPostDetail chart.xLabels (same last-of-day rule)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000464';
  seedAccount(db, A1, 'History Equivalence Artist');
  const postId = seedPostTyped(db, A1, 'tiktok', 'ph-eq', '2026-05-29T12:00:00.000Z', 'video');
  // UTC-edge captures (00:00:00.000 / 23:59:59.999) plus same-day pairs. Every views
  // value is > 0 on purpose: post-detail's views series is NOT measuredViews-gated
  // (a stored 0 plots as 0 there, null here) — a known post-detail follow-up.
  seedMetricFull(db, postId, '2026-06-03T23:59:59.999Z', { likes: 30, views: 300 });
  seedMetricFull(db, postId, '2026-06-01T00:00:00.000Z', { likes: 10, views: 100 });
  seedMetricFull(db, postId, '2026-06-01T23:00:00.000Z', { likes: 12, views: 120 });
  seedMetricFull(db, postId, '2026-06-03T00:00:00.001Z', { likes: 25, views: 250 });
  seedMetricFull(db, postId, '2026-06-02T12:00:00.000Z', { likes: 20, views: 200 });

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const detail = loadPostDetail(A1, postId);
  const hist = loadPostHistory(A1, { withHistory: true }).posts[0].history;
  assert.strictEqual(detail.chart.hasData, true);
  // xLabels are the last-of-day captured_at timestamps; their UTC day slice is the day key.
  assert.deepStrictEqual(hist.map((h) => h.day), detail.chart.xLabels.map((x) => String(x).slice(0, 10)));
  assert.deepStrictEqual(hist.map((h) => h.capturedAt), detail.chart.xLabels);
  assert.deepStrictEqual(hist.map((h) => h.views), detail.chart.series.find((s) => s.key === 'views').points);
  assert.deepStrictEqual(hist.map((h) => h.likes), detail.chart.series.find((s) => s.key === 'likes').points);
  closeDatabase();
});

// 1.9 D Content Task 14 closes the follow-up named above: post-detail's views
// series now goes through measuredViews too, so a stored 0 (a failed read) is
// null on BOTH sides and the two readers agree point for point.
test('postHistory + postDetail (1.9 D Task 14): a failed views read is null on both, never 0', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000465';
  seedAccount(db, A1, 'History Gate Artist');
  const postId = seedPostTyped(db, A1, 'tiktok', 'ph-gate', '2026-05-29T12:00:00.000Z', 'video');
  seedMetricFull(db, postId, '2026-06-01T12:00:00.000Z', { likes: 10, views: 100 });
  seedMetricFull(db, postId, '2026-06-02T12:00:00.000Z', { likes: 20, views: 0 });
  seedMetricFull(db, postId, '2026-06-03T12:00:00.000Z', { likes: 30, views: 300 });

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const detail = loadPostDetail(A1, postId);
  const hist = loadPostHistory(A1, { withHistory: true }).posts[0].history;
  const views = detail.chart.series.find((s) => s.key === 'views').points;
  assert.deepStrictEqual(views, [100, null, 300]);
  assert.deepStrictEqual(hist.map((h) => h.views), views);
  assert.strictEqual(detail.commentRead, null, 'no comment-read outcome: null, not zeros');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Dashboard read model — first-frame thumbnail join
// ---------------------------------------------------------------------------

function _seedVisualAsset(db, postId, bytes) {
  db.prepare(`
    INSERT INTO post_visual_assets
      (post_id, asset_type, mime_type, byte_size, sha256, bytes, source, generated_at)
    VALUES (?, 'creative_first_frame', 'image/jpeg', ?, 'sha-test', ?, 'creative-analysis', ?)
  `).run(postId, bytes.length, bytes, NOW);
}

test('dashboard: recent posts include thumbnailDataUrl when an asset row exists', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000301';
  seedAccount(db, A1, 'Thumb Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  const withThumb = seedPost(db, A1, 'instagram', 'instagram', 'with-thumb', '2026-04-15T00:00:00.000Z');
  const withoutThumb = seedPost(db, A1, 'instagram', 'instagram', 'no-thumb', '2026-04-14T00:00:00.000Z');
  const fakeJpeg = Buffer.alloc(128, 0xab);
  fakeJpeg[0] = 0xff; fakeJpeg[1] = 0xd8;
  _seedVisualAsset(db, withThumb, fakeJpeg);

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(A1);
  const group = result.recentPostGroups.find((g) => g.platformKey === 'instagram');
  assert.ok(group, 'instagram group should exist');
  const withThumbPost = group.posts.find((p) => p.id === withThumb);
  const withoutThumbPost = group.posts.find((p) => p.id === withoutThumb);
  assert.ok(withThumbPost.thumbnailDataUrl, 'post with asset should have thumbnailDataUrl');
  assert.match(withThumbPost.thumbnailDataUrl, /^data:image\/jpeg;base64,/);
  assert.equal(withoutThumbPost.thumbnailDataUrl, null,
    'post without asset should fall through to null');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// 3.5 rewrite — local seed helpers for the additive read-model coverage below.
// ---------------------------------------------------------------------------

// Snapshot with a custom snapshot_date AND a followers_source in payload_json
// (provenance lives in the payload, not a discrete column).
function seedSnapshotProvenance(db, accountId, platformKey, basePlatform, snapshotDate, followers, source) {
  const payload = source ? JSON.stringify({ followers_source: source }) : '{}';
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(accountId, platformKey, basePlatform, snapshotDate, NOW, followers, payload);
}

function seedPostTyped(db, accountId, platformKey, externalId, publishedAt, postType) {
  const canonicalKey = `${platformKey}\x00${externalId}`;
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, platformKey.replace(/_\d+$/, ''), externalId, canonicalKey,
    postType, `Caption ${externalId}`, publishedAt, NOW);
  const row = db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey);
  return row ? row.id : null;
}

function seedMetricFull(db, postId, capturedAt, m = {}) {
  db.prepare(`
    INSERT OR IGNORE INTO post_metric_points
      (post_id, account_id, captured_at, likes, comments, views, shares, saves, engagement_rate, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, ?6, ?7, ?8, '{}')
  `).run(postId, capturedAt, m.likes ?? null, m.comments ?? null, m.views ?? null,
    m.shares ?? null, m.saves ?? null, m.engagementRate ?? null);
}

function seedComment(db, accountId, platformKey, postId, externalCommentId, author, text, postedAt, capturedAt, likes) {
  const payload = JSON.stringify({ likes });
  db.prepare(`
    INSERT OR IGNORE INTO comments
      (account_id, platform_key, base_platform, post_id, external_comment_id,
       author_name, text, posted_at, captured_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(accountId, platformKey, platformKey.replace(/_\d+$/, ''), postId, externalCommentId,
    author, text, postedAt, capturedAt, payload);
}

function seedPersona(db, id, accountId, name, isPrimary) {
  db.prepare(`
    INSERT INTO personas (id, account_id, name, is_primary, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, '{}', ?, ?)
  `).run(id, accountId, name, isPrimary ? 1 : 0, NOW, NOW);
}

function assignPlatformPersona(db, accountId, platformKey, personaId) {
  db.prepare('UPDATE account_platforms SET persona_id = ? WHERE account_id = ? AND platform_key = ?')
    .run(personaId, accountId, platformKey);
}

function seedScrapeRun(db, id, accountId, platformKey, status, startedAt) {
  db.prepare(`
    INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
    VALUES (?, ?, ?, ?, 'dashboard', ?, ?, '{}')
  `).run(id, accountId, platformKey, platformKey.replace(/_\d+$/, ''), status, startedAt);
}

// ---------------------------------------------------------------------------
// Dashboard read model — ABSOLUTE Δ7d (D9)
// ---------------------------------------------------------------------------

test('dashboard: delta7dAbs is the absolute follower change over the same 7d anchors as delta7d', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000401';
  seedAccount(db, A1, 'Abs Delta Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Same shape as the delta7d (pct) test: 10 days, latest=1900, prior(6d back,
  // Rule W's BASE_MIN_DAYS)=1300.
  for (let i = 0; i < 10; i++) {
    const d = new Date('2026-04-01T00:00:00.000Z');
    d.setUTCDate(d.getUTCDate() + i);
    seedSnapshot(db, A1, 'instagram', 'instagram', d.toISOString().slice(0, 10), 1000 + i * 100, d.toISOString());
  }
  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const card = loadDashboard(A1).platformCards.find((c) => c.platform === 'instagram');
  assert.ok(card);
  // pct stays correct AND the absolute is exactly latest - prior = 1900 - 1300.
  assert.strictEqual(card.delta7d, 46.2);
  assert.strictEqual(card.delta7dAbs, 600);
  closeDatabase();
});

test('dashboard: delta7dAbs is null with < 2 snapshots (same insufficient-history guard)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000402';
  seedAccount(db, A1, 'Single Snap Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-04-10', 1500, NOW);
  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const card = loadDashboard(A1).platformCards.find((c) => c.platform === 'instagram');
  assert.strictEqual(card.delta7d, null);
  assert.strictEqual(card.delta7dAbs, null);
  closeDatabase();
});

test('dashboard: delta7dAbs reports growth-from-zero even though delta7d (pct) stays null', () => {
  // Absolute delta does not need a positive denominator, so a 0→N growth is an
  // honest absolute number while the percentage stays null (can't divide by 0).
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000403';
  seedAccount(db, A1, 'Zero Base Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // prior (>=7d back) = 0, latest = 500.
  for (let i = 0; i < 10; i++) {
    const d = new Date('2026-04-01T00:00:00.000Z');
    d.setUTCDate(d.getUTCDate() + i);
    seedSnapshot(db, A1, 'instagram', 'instagram', d.toISOString().slice(0, 10), i < 4 ? 0 : 500, d.toISOString());
  }
  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const card = loadDashboard(A1).platformCards.find((c) => c.platform === 'instagram');
  assert.strictEqual(card.delta7d, null, 'pct cannot divide by a 0 prior');
  assert.strictEqual(card.delta7dAbs, 500, 'absolute is honest even from a 0 base');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Calendar read model — Type filter (D1)
// ---------------------------------------------------------------------------

test('calendar: type filter scopes the grid + rollups; typeCounts stays unscoped', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000410';
  seedAccount(db, A1, 'Typed Calendar Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // 2 reels, 1 image, 1 untyped in April.
  seedPostTyped(db, A1, 'instagram', 'r1', '2026-04-05T12:00:00.000Z', 'reel');
  seedPostTyped(db, A1, 'instagram', 'r2', '2026-04-10T12:00:00.000Z', 'Reel'); // case-insensitive
  seedPostTyped(db, A1, 'instagram', 'i1', '2026-04-12T12:00:00.000Z', 'image');
  seedPostTyped(db, A1, 'instagram', 'u1', '2026-04-15T12:00:00.000Z', null);

  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');

  // No filter: all 4, full breakdown.
  // Item 5: typeCounts now uses category-level keys (reel/video/post) so the
  // dropdown counts match the selection results. 'image' (Instagram static) →
  // 'post'; untyped Instagram → 'post' (not 'unknown'). So: 2 reels + 2 posts.
  const all = loadCalendar(A1, 2026, 4);
  assert.strictEqual(all.totalPosts, 4);
  assert.strictEqual(all.typeCounts.reel, 2, 'reel count');
  assert.strictEqual(all.typeCounts.post, 2, 'post count (image + untyped Instagram)');
  assert.strictEqual(all.type, null);

  // Filter to reel: only 2 posts in the grid, but typeCounts is still the full mix.
  const reels = loadCalendar(A1, 2026, 4, { type: 'reel' });
  assert.strictEqual(reels.totalPosts, 2);
  assert.strictEqual(reels.type, 'reel');
  // Every surfaced post is a reel (case-insensitive match).
  const allDays = Object.values(reels.days).flat();
  assert.strictEqual(allDays.length, 2);
  assert.ok(allDays.every((p) => String(p.postType).toLowerCase() === 'reel'));
  // typeCounts unscoped → still shows full breakdown.
  assert.strictEqual(reels.typeCounts.reel, 2);
  assert.strictEqual(reels.typeCounts.post, 2, 'post count unscoped (image + untyped Instagram)');
  // Per-day breakdown present for a day that has a reel.
  assert.strictEqual(reels.dayTypeCounts[5].reel, 1);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Personas read model — follower counts + provenance
// ---------------------------------------------------------------------------

test('personas: each platform carries latest-snapshot followers + provenance; persona sums them', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000420';
  const P1 = 'persona-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Persona Followers Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedPersona(db, P1, A1, 'Elias Thorne III', true);
  assignPlatformPersona(db, A1, 'instagram', P1);
  assignPlatformPersona(db, A1, 'tiktok', P1);
  // IG: two snapshots — the LATEST (2026-04-10 = 3200, manual) must win.
  seedSnapshotProvenance(db, A1, 'instagram', 'instagram', '2026-04-01', 3000, 'dom');
  seedSnapshotProvenance(db, A1, 'instagram', 'instagram', '2026-04-10', 3200, 'manual');
  // TikTok: one snapshot, no provenance → followersSource null.
  seedSnapshot(db, A1, 'tiktok', 'tiktok', '2026-04-09', 800, NOW);

  const { loadPersonas } = require('../electron/v2/read-models/personas-read-model');
  const { personas } = loadPersonas(A1);
  const persona = personas.find((p) => p.id === P1);
  assert.ok(persona);
  const ig = persona.platforms.find((p) => p.platformKey === 'instagram');
  const tt = persona.platforms.find((p) => p.platformKey === 'tiktok');
  assert.strictEqual(ig.followers, 3200);
  assert.strictEqual(ig.followersSource, 'manual');
  assert.strictEqual(tt.followers, 800);
  assert.strictEqual(tt.followersSource, null);
  // Persona total = sum of its platforms' latest followers.
  assert.strictEqual(persona.followers, 4000);
  closeDatabase();
});

test('personas: a platform with no snapshot reports null followers (honest em-dash upstream)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000421';
  const P1 = 'persona-0000-0000-0000-000000000011';
  seedAccount(db, A1, 'No Snapshot Persona Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPersona(db, P1, A1, 'Mr Synth Man', false);
  assignPlatformPersona(db, A1, 'instagram', P1);
  // No snapshot seeded for instagram.

  const { loadPersonas } = require('../electron/v2/read-models/personas-read-model');
  const persona = loadPersonas(A1).personas.find((p) => p.id === P1);
  assert.strictEqual(persona.platforms[0].followers, null);
  assert.strictEqual(persona.followers, null, 'no snapshot anywhere → persona total null, not 0');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Activity read model — optional accountId scope
// ---------------------------------------------------------------------------

test('activity: accountId scopes the runs feed only; unscoped by default', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000430';
  const A2 = 'aaaaaaaa-0000-0000-0000-000000000431';
  seedAccount(db, A1, 'Artist One');
  seedAccount(db, A2, 'Artist Two');
  seedScrapeRun(db, 'run-a1-1', A1, 'instagram', 'success', '2026-04-10T10:00:00.000Z');
  seedScrapeRun(db, 'run-a2-1', A2, 'tiktok',    'success', '2026-04-10T11:00:00.000Z');
  seedScrapeRun(db, 'run-a2-2', A2, 'youtube',   'failed',  '2026-04-10T12:00:00.000Z');

  const { loadActivity } = require('../electron/v2/read-models/activity-read-model');

  // Default (no accountId) — all three artists' runs.
  const all = loadActivity();
  assert.strictEqual(all.runs.length, 3);

  // Scoped to A2 — only its two runs.
  const scoped = loadActivity({ accountId: A2 });
  assert.strictEqual(scoped.runs.length, 2);
  assert.ok(scoped.runs.every((r) => r.accountId === A2));
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Post-detail read model (D3)
// ---------------------------------------------------------------------------

test('postDetail: builds a metric chart from >= 2 captures + maps latest tile values', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000440';
  seedAccount(db, A1, 'Post Detail Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  const postId = seedPostTyped(db, A1, 'instagram', 'pd-1', '2026-04-01T12:00:00.000Z', 'reel');
  seedMetricFull(db, postId, '2026-04-02T00:00:00.000Z', { likes: 100, comments: 5, views: 1000, shares: 2, saves: 3, engagementRate: 4.1 });
  seedMetricFull(db, postId, '2026-04-03T00:00:00.000Z', { likes: 250, comments: 12, views: 3000, shares: 7, saves: 9, engagementRate: 6.2 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.ok(out.post, 'post present');
  assert.strictEqual(out.post.id, postId);
  assert.strictEqual(out.post.postType, 'reel');
  // latest tile = the most-recent capture's values.
  assert.strictEqual(out.post.latest.likes, 250);
  assert.strictEqual(out.post.latest.views, 3000);
  // HARD-004: instagram saves are structurally uncollectable (owner-private), so
  // the post-detail read model gates them to null regardless of any seeded value
  // — the tile must render absent ("—"), never a fabricated count. (Was: 9.)
  assert.strictEqual(out.post.latest.saves, null);
  // chart has both captures, chronological, with views + likes series.
  assert.strictEqual(out.chart.hasData, true);
  assert.deepStrictEqual(out.chart.xLabels, ['2026-04-02T00:00:00.000Z', '2026-04-03T00:00:00.000Z']);
  const views = out.chart.series.find((s) => s.key === 'views');
  const likes = out.chart.series.find((s) => s.key === 'likes');
  assert.deepStrictEqual(views.points, [1000, 3000]);
  assert.deepStrictEqual(likes.points, [100, 250]);
  closeDatabase();
});

test('postDetail: shares + saves series render for a platform that genuinely measures them (tiktok)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000447';
  seedAccount(db, A1, 'TikTok Shares Artist');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  const postId = seedPostTyped(db, A1, 'tiktok', 'pd-shares', '2026-04-01T12:00:00.000Z', 'video');
  seedMetricFull(db, postId, '2026-04-02T00:00:00.000Z', { likes: 100, comments: 5, views: 1000, shares: 2, saves: 3 });
  seedMetricFull(db, postId, '2026-04-03T00:00:00.000Z', { likes: 250, comments: 12, views: 3000, shares: 7, saves: 9 });

  const { loadPostDetail, CHART_SERIES_KEYS } = require('../electron/v2/read-models/post-detail-read-model');
  assert.deepStrictEqual(CHART_SERIES_KEYS, ['views', 'likes', 'shares', 'saves'],
    'additive: existing keys unchanged, shares/saves appended');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.post.latest.shares, 7, 'tiktok shares are a real measurement, not gated');
  assert.strictEqual(out.post.latest.saves, 9, 'tiktok saves are a real measurement, not gated');
  const shares = out.chart.series.find((s) => s.key === 'shares');
  const saves = out.chart.series.find((s) => s.key === 'saves');
  assert.ok(shares, 'shares series present for a platform that measures it');
  assert.ok(saves, 'saves series present for a platform that measures it');
  assert.deepStrictEqual(shares.points, [2, 7]);
  assert.deepStrictEqual(saves.points, [3, 9]);
  // views + likes series are unaffected by the additive shares/saves keys.
  assert.strictEqual(out.chart.series.length, 4);
  closeDatabase();
});

test('postDetail: shares + saves series are suppressed for a platform with no source metric, even when raw rows carry values (HARD-004)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000448';
  seedAccount(db, A1, 'Instagram No Shares Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  const postId = seedPostTyped(db, A1, 'instagram', 'pd-noshares', '2026-04-01T12:00:00.000Z', 'reel');
  // Raw rows carry non-null shares/saves (a historical fabricated-0 scenario
  // stands in for "some value present") — the platform gate must still null
  // them out end-to-end, at both the latest tile AND the chart series.
  seedMetricFull(db, postId, '2026-04-02T00:00:00.000Z', { likes: 100, comments: 5, views: 1000, shares: 2, saves: 3 });
  seedMetricFull(db, postId, '2026-04-03T00:00:00.000Z', { likes: 250, comments: 12, views: 3000, shares: 7, saves: 9 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.post.latest.shares, null);
  assert.strictEqual(out.post.latest.saves, null);
  assert.equal(out.chart.series.find((s) => s.key === 'shares'), undefined,
    'no shares series is plotted for a platform that structurally does not measure it');
  assert.equal(out.chart.series.find((s) => s.key === 'saves'), undefined,
    'no saves series is plotted for a platform that structurally does not measure it');
  // views + likes series still present and unaffected.
  assert.ok(out.chart.series.find((s) => s.key === 'views'));
  assert.ok(out.chart.series.find((s) => s.key === 'likes'));
  closeDatabase();
});

test('postDetail: multiple captures on the SAME day collapse to ONE point/day (last value wins)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000446';
  seedAccount(db, A1, 'Daily Bucket Artist');
  const postId = seedPostTyped(db, A1, 'tiktok', 'pd-daily', '2026-05-29T12:00:00.000Z', 'reel');
  // Three scrapes on May 31 (different times) + two on Jun 1 — the old chart
  // plotted all five (duplicate "May 31"/"Jun 1" labels). Expect ONE point per
  // calendar day, each = the LAST (latest) capture of that day.
  seedMetricFull(db, postId, '2026-05-31T03:00:00.000Z', { likes: 5, views: 50 });
  seedMetricFull(db, postId, '2026-05-31T10:00:00.000Z', { likes: 8, views: 90 });
  seedMetricFull(db, postId, '2026-05-31T22:00:00.000Z', { likes: 11, views: 140 });
  seedMetricFull(db, postId, '2026-06-01T06:00:00.000Z', { likes: 13, views: 160 });
  seedMetricFull(db, postId, '2026-06-01T20:00:00.000Z', { likes: 17, views: 210 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  // Two calendar days → two points, not five.
  assert.strictEqual(out.chart.xLabels.length, 2, 'one point per calendar day');
  assert.deepStrictEqual(out.chart.xLabels, ['2026-05-31T22:00:00.000Z', '2026-06-01T20:00:00.000Z'],
    'each day represented by its LAST capture timestamp');
  const views = out.chart.series.find((s) => s.key === 'views');
  const likes = out.chart.series.find((s) => s.key === 'likes');
  assert.deepStrictEqual(views.points, [140, 210], 'last-of-day views (not 50/90 or 160)');
  assert.deepStrictEqual(likes.points, [11, 17], 'last-of-day likes');
  // latest tile = the absolute most-recent capture (Jun 1 20:00).
  assert.strictEqual(out.post.latest.views, 210);
  assert.strictEqual(out.post.latest.likes, 17);
  closeDatabase();
});

test('postDetail: a single metric point yields chart.hasData=false (second-snapshot-needed)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000441';
  seedAccount(db, A1, 'Single Point Artist');
  const postId = seedPostTyped(db, A1, 'instagram', 'pd-solo', '2026-04-01T12:00:00.000Z', 'post');
  seedMetricFull(db, postId, '2026-04-02T00:00:00.000Z', { likes: 10, comments: 1, views: 100, engagementRate: 2.0 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  // latest tile still populated from the single point...
  assert.strictEqual(out.post.latest.likes, 10);
  // ...but the chart is an honest empty state.
  assert.strictEqual(out.chart.hasData, false);
  assert.deepStrictEqual(out.chart.series, []);
  closeDatabase();
});

// HARD-007 — an ALL-NULL chart series (e.g. twitch likes, which Helix never
// measures) must be SUPPRESSED, not plotted as a flat y=0 line implying daily
// zero-likes measurements. With real views present, the views series survives
// while the all-null likes series is dropped.
test('postDetail: HARD-007 suppresses an all-null chart series (no flat-zero line)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000447';
  seedAccount(db, A1, 'Twitch Artist');
  const postId = seedPostTyped(db, A1, 'twitch', 'pd-twitch', '2026-04-01T12:00:00.000Z', 'video');
  // Two captures: real views, but likes never measured (null).
  seedMetricFull(db, postId, '2026-04-02T00:00:00.000Z', { likes: null, views: 1000 });
  seedMetricFull(db, postId, '2026-04-03T00:00:00.000Z', { likes: null, views: 3000 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.chart.hasData, true);
  // The all-null likes series must be absent entirely.
  assert.strictEqual(out.chart.series.find((s) => s.key === 'likes'), undefined,
    'all-null likes series suppressed (no flat y=0 line)');
  // The real views series survives with its actual points (no fabricated 0s).
  const views = out.chart.series.find((s) => s.key === 'views');
  assert.deepStrictEqual(views.points, [1000, 3000]);
  closeDatabase();
});

// HARD-008 — bluesky has no per-post views at the source (PLATFORMS_NO_VIEWS).
// A fabricated integer 0 for views used to plot a flat-zero Views line. The
// views series must be dropped entirely for such platforms, while real likes
// survive. (Facebook was REMOVED from PLATFORMS_NO_VIEWS — its scraper genuinely
// extracts view counts — so bluesky now pins this gate.)
test('postDetail: HARD-008 drops the views series for a no-views platform (bluesky)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000448';
  seedAccount(db, A1, 'Bluesky Artist');
  const postId = seedPostTyped(db, A1, 'bluesky', 'pd-bsky', '2026-04-01T12:00:00.000Z', 'post');
  // No source view metric exists; a fabricated views=0 must not plot.
  seedMetricFull(db, postId, '2026-04-02T00:00:00.000Z', { likes: 100, views: 0 });
  seedMetricFull(db, postId, '2026-04-03T00:00:00.000Z', { likes: 250, views: 0 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.chart.hasData, true);
  // No views series at all (not a flat-zero one), and the latest views tile is null.
  assert.strictEqual(out.chart.series.find((s) => s.key === 'views'), undefined,
    'views series dropped for bluesky (PLATFORMS_NO_VIEWS)');
  assert.strictEqual(out.post.latest.views, null, 'bluesky latest.views gated to null');
  const likes = out.chart.series.find((s) => s.key === 'likes');
  assert.deepStrictEqual(likes.points, [100, 250], 'real likes series preserved');
  closeDatabase();
});

// Facebook is no longer a no-views platform: the scraper extracts genuine view
// counts (DOM "N views"/"N plays" + Videos-tab play_count + Graph insights), so
// measured FB views must flow through to the tile and the chart series.
test('postDetail: facebook views flow through (removed from PLATFORMS_NO_VIEWS)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000449';
  seedAccount(db, A1, 'Facebook Artist');
  const postId = seedPostTyped(db, A1, 'facebook', 'pd-fb-views', '2026-04-01T12:00:00.000Z', 'video');
  seedMetricFull(db, postId, '2026-04-02T00:00:00.000Z', { likes: 100, views: 5000 });
  seedMetricFull(db, postId, '2026-04-03T00:00:00.000Z', { likes: 250, views: 7200 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.chart.hasData, true);
  const views = out.chart.series.find((s) => s.key === 'views');
  assert.ok(views, 'facebook views series present');
  assert.deepStrictEqual(views.points, [5000, 7200], 'real FB views plotted');
  assert.strictEqual(out.post.latest.views, 7200, 'facebook latest.views surfaces the measurement');
  closeDatabase();
});

test('postDetail: surfaces comments with author/text/likedCount/publishedAt', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000442';
  seedAccount(db, A1, 'Commented Post Artist');
  const postId = seedPostTyped(db, A1, 'instagram', 'pd-c', '2026-04-01T12:00:00.000Z', 'reel');
  seedComment(db, A1, 'instagram', postId, 'c1', 'alice', 'love this', '2026-04-02T08:00:00.000Z', '2026-04-02T09:00:00.000Z', 12);
  seedComment(db, A1, 'instagram', postId, 'c2', 'bob',   'fire',      '2026-04-02T07:00:00.000Z', '2026-04-02T09:00:00.000Z', 3);

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.comments.length, 2);
  const c1 = out.comments.find((c) => c.text === 'love this');
  assert.strictEqual(c1.author, 'alice');
  assert.strictEqual(c1.likedCount, 12);
  assert.strictEqual(c1.publishedAt, '2026-04-02T08:00:00.000Z');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// CMT-02: 'top' comment sort ranks the FULL captured set (SQL, before the
// 200-row cap), not just the 200 newest.
// ---------------------------------------------------------------------------

test('CMT-02: a high-like comment older than the 200 newest appears under commentSort=top', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000445';
  seedAccount(db, A1, 'Popular Old Comment Artist');
  const postId = seedPostTyped(db, A1, 'instagram', 'pd-cmt-top', '2026-01-01T00:00:00.000Z', 'reel');

  // One VERY old, VERY high-like comment — older than every one of the 200
  // "newest" comments seeded below, so a query that sorts-then-caps at 200
  // BEFORE ranking by likes would never see it under 'top'.
  seedComment(db, A1, 'instagram', postId, 'ancient-hit', 'og_fan', 'day one legend', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', 999999);

  // 200 newer comments, all with low like counts, posted well after the
  // ancient one — these fill (and would previously DEFINE) the 200-newest cap.
  for (let i = 0; i < 200; i += 1) {
    const postedAt = `2026-06-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`;
    seedComment(db, A1, 'instagram', postId, `recent-${i}`, `user${i}`, `comment ${i}`, postedAt, postedAt, 1);
  }

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');

  // 'newest' (default / back-compat): the ancient high-like comment is NOT
  // among the 200 most-recently-posted comments.
  const newestOut = loadPostDetail(A1, postId, { commentSort: 'newest' });
  assert.strictEqual(newestOut.comments.length, 200, 'capped at 200');
  assert.ok(
    !newestOut.comments.some((c) => c.text === 'day one legend'),
    'sanity check: the ancient comment is NOT in the 200-newest slice',
  );

  // 'top': ranks the FULL captured set by like count BEFORE the cap, so the
  // ancient 999999-like comment surfaces as the #1 result.
  const topOut = loadPostDetail(A1, postId, { commentSort: 'top' });
  assert.strictEqual(topOut.comments.length, 200, 'still capped at 200 for DOM safety');
  assert.strictEqual(topOut.comments[0].text, 'day one legend', 'the highest-liked comment ranks first under top');
  assert.strictEqual(topOut.comments[0].likedCount, 999999);
  closeDatabase();
});

test('CMT-02: commentSort defaults to newest (back-compat) when opts is omitted', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000446';
  seedAccount(db, A1, 'Default Sort Artist');
  const postId = seedPostTyped(db, A1, 'instagram', 'pd-cmt-default', '2026-01-01T00:00:00.000Z', 'reel');
  seedComment(db, A1, 'instagram', postId, 'c1', 'alice', 'earlier, more liked', '2026-04-02T07:00:00.000Z', '2026-04-02T09:00:00.000Z', 50);
  seedComment(db, A1, 'instagram', postId, 'c2', 'bob', 'later, fewer likes', '2026-04-02T08:00:00.000Z', '2026-04-02T09:00:00.000Z', 1);

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId); // no opts arg at all
  assert.strictEqual(out.comments[0].text, 'later, fewer likes', 'no opts → default newest-first (byte-compat)');
  closeDatabase();
});

test('postDetail: cross-artist read is blocked (post belonging to another account)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000443';
  const A2 = 'aaaaaaaa-0000-0000-0000-000000000444';
  seedAccount(db, A1, 'Owner Artist');
  seedAccount(db, A2, 'Other Artist');
  const postId = seedPostTyped(db, A1, 'instagram', 'pd-x', '2026-04-01T12:00:00.000Z', 'post');

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  // A2 must NOT be able to read A1's post.
  const out = loadPostDetail(A2, postId);
  assert.strictEqual(out.post, null);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// postDetail: Spotify CSV-import enrichment (read-time match by normalized title)
// ---------------------------------------------------------------------------

function pdNormTitle(t) {
  return String(t || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
}
function seedSpotifyPost(db, accountId, externalId, caption, publishedAt) {
  const canonicalKey = `spotify\x00${externalId}`;
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, 'spotify', 'spotify', ?, ?, 'track', ?, ?, ?, '{}')
  `).run(accountId, externalId, canonicalKey, caption, publishedAt, NOW);
  return db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey).id;
}
function seedTitleRelease(db, accountId, title, releaseId) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2026-04-01', ?, '{}', ?, ?)
  `).run(releaseId, accountId, title, `title:${pdNormTitle(title)}`, NOW, NOW);
}
function seedSpotifyReleasePoint(db, releaseId, capturedAt, m = {}) {
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, saves, playlist_adds, source, payload_json)
    VALUES (?, 'spotify', ?, ?, ?, ?, 'imported', '{}')
  `).run(releaseId, capturedAt, m.streams ?? null, m.saves ?? null, m.playlistAdds ?? null);
}

test('postDetail: spotify post enriched with latest imported release streams/saves/playlistAdds', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000450';
  seedAccount(db, A1, 'Spotify Detail Artist');
  const postId = seedSpotifyPost(db, A1, 'tk-september', 'September', '2026-04-01T12:00:00.000Z');
  seedTitleRelease(db, A1, 'September', 'rel-sept');
  seedSpotifyReleasePoint(db, 'rel-sept', '2026-04-02T00:00:00.000Z', { streams: 100, saves: 1, playlistAdds: 0 });
  seedSpotifyReleasePoint(db, 'rel-sept', '2026-04-20T00:00:00.000Z', { streams: 3293, saves: 188, playlistAdds: 21 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.post.releaseStreams, 3293);
  assert.strictEqual(out.post.releaseSaves, 188);
  assert.strictEqual(out.post.releasePlaylistAdds, 21);
  assert.strictEqual(out.post.releaseCapturedAt, '2026-04-20T00:00:00.000Z');
  closeDatabase();
});

test('postDetail: spotify title match is normalization-insensitive (punctuation/case)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000451';
  seedAccount(db, A1, 'Norm Detail Artist');
  const postId = seedSpotifyPost(db, A1, 'tk-piano', 'Mr. Synth Man', '2026-04-01T12:00:00.000Z');
  seedTitleRelease(db, A1, 'mr synth man', 'rel-piano');
  seedSpotifyReleasePoint(db, 'rel-piano', '2026-04-20T00:00:00.000Z', { streams: 777 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.post.releaseStreams, 777);
  closeDatabase();
});

test('postDetail: spotify post with no matching release has null release* fields', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000452';
  seedAccount(db, A1, 'No Match Detail');
  const postId = seedSpotifyPost(db, A1, 'tk-orphan', 'Unimported Track', '2026-04-01T12:00:00.000Z');

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.post.releaseStreams, null);
  assert.strictEqual(out.post.releaseSaves, null);
  assert.strictEqual(out.post.releasePlaylistAdds, null);
  assert.strictEqual(out.post.releaseCapturedAt, null);
  closeDatabase();
});

test('postDetail: non-spotify post is never enriched (no release* fields)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000453';
  seedAccount(db, A1, 'IG Detail Artist');
  const postId = seedPostTyped(db, A1, 'instagram', 'ig-1', '2026-04-01T12:00:00.000Z', 'reel');
  // Same-titled release present but the post is instagram → not enriched.
  seedTitleRelease(db, A1, 'Caption ig-1', 'rel-ig');
  seedSpotifyReleasePoint(db, 'rel-ig', '2026-04-20T00:00:00.000Z', { streams: 999 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  assert.strictEqual(out.post.releaseStreams, undefined);
  assert.ok(!('releaseStreams' in out.post), 'release* fields absent on non-spotify post');
  closeDatabase();
});

test('postDetail: spotify enrichment leaves scraped metrics + chart intact', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000454';
  seedAccount(db, A1, 'Compose Detail Artist');
  const postId = seedSpotifyPost(db, A1, 'tk-compose', 'September', '2026-04-01T12:00:00.000Z');
  // Scraper metric points: playCount mirrored to views.
  seedMetricFull(db, postId, '2026-04-02T00:00:00.000Z', { views: 5000, likes: 0 });
  seedMetricFull(db, postId, '2026-04-03T00:00:00.000Z', { views: 7000, likes: 0 });
  seedTitleRelease(db, A1, 'September', 'rel-comp');
  seedSpotifyReleasePoint(db, 'rel-comp', '2026-04-20T00:00:00.000Z', { streams: 3293 });

  const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
  const out = loadPostDetail(A1, postId);
  // Scraped values intact.
  assert.strictEqual(out.post.latest.views, 7000);
  assert.strictEqual(out.chart.hasData, true);
  const views = out.chart.series.find((s) => s.key === 'views');
  assert.deepStrictEqual(views.points, [5000, 7000]);
  // Additive release field present alongside.
  assert.strictEqual(out.post.releaseStreams, 3293);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Post history read model — manual group override (migration 055) + captionMissing
// ---------------------------------------------------------------------------

test('postHistory (055): groupId comes from the live override only; captionMissing is always a boolean', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000551';
  seedAccount(db, A1, 'Group Override Artist');
  const p1 = seedPost(db, A1, 'instagram', 'instagram', 'go-1', '2026-04-01T00:00:00.000Z', { caption: 'Same caption' });
  const p2 = seedPost(db, A1, 'tiktok', 'tiktok', 'go-2', '2026-04-02T00:00:00.000Z', { caption: 'Same caption' });
  const p3 = seedPost(db, A1, 'instagram', 'instagram', 'go-3', '2026-04-03T00:00:00.000Z', { caption: 'Other' });
  // A caption-less row (seedPost always writes a caption, so blank it directly).
  db.prepare('UPDATE posts SET caption = NULL WHERE id = ?').run(p3);

  const { assignGroup, assignSolo, undoOverrides } = require('../electron/v2/write-models/post-group-overrides');
  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

  const before = loadPostHistory(A1);
  for (const p of before.posts) {
    assert.strictEqual(p.groupId, null);
    assert.strictEqual(typeof p.captionMissing, 'boolean');
  }

  assignGroup(A1, [p1], 'mg-seeded-a');
  assignSolo(A1, p2);
  assignGroup(A1, [p3], 'mg-seeded-undone');
  undoOverrides(A1, [p3]);

  const after = loadPostHistory(A1);
  const byId = new Map(after.posts.map((p) => [p.id, p]));
  assert.strictEqual(after.total, before.total);
  assert.deepStrictEqual(after.posts.map((p) => p.id), before.posts.map((p) => p.id));
  assert.deepStrictEqual(after.aggregates, before.aggregates);
  assert.strictEqual(byId.get(p1).groupId, 'mg-seeded-a');
  assert.strictEqual(byId.get(p2).groupId, `solo:${p2}`);
  assert.strictEqual(byId.get(p3).groupId, null, 'undone override -> null');
  assert.strictEqual(byId.get(p1).captionMissing, false);
  assert.strictEqual(byId.get(p3).captionMissing, true);
  assert.strictEqual(byId.get(p3).caption, 'Untitled post');
  closeDatabase();
});
