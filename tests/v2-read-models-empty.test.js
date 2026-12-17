'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron before any DB imports
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-read-models-empty-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Stub electron-log so ipc-handlers imports don't blow up if pulled in transitively
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  const dbPath = path.join(TEST_BASE, `empty-${_counter}.sqlite`);
  return bootstrap(dbPath);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Workspace read model — empty DB
// ---------------------------------------------------------------------------

test('workspace: empty DB returns safe shape', () => {
  freshDb();
  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: { user: { name: 'Test', role: 'Admin' }, orgMode: false, aiEnabled: false } });
  assert.deepEqual(result.artists, []);
  assert.strictEqual(result.activeArtistId, null);
  assert.ok(typeof result.generatedAt === 'string');
  assert.ok(typeof result.orgMode === 'boolean');
  assert.ok(typeof result.aiEnabled === 'boolean');
  assert.ok(result.user && typeof result.user.name === 'string');
  closeDatabase();
});

test('workspace: archived-only accounts excluded', () => {
  freshDb();
  const db = require('../electron/v2/db').getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run('aaaaaaaa-0000-0000-0000-000000000001', 'Archived Artist', now, now, now);

  const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
  const result = loadWorkspace({ settings: { user: { name: 'You', role: 'Admin' }, orgMode: false, aiEnabled: false } });
  assert.deepEqual(result.artists, []);
  assert.strictEqual(result.activeArtistId, null);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Dashboard read model — empty DB / missing account
// ---------------------------------------------------------------------------

test('dashboard: empty DB returns safe shape', () => {
  freshDb();
  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard('aaaaaaaa-0000-0000-0000-000000000001');
  assert.strictEqual(result.artist, null);
  assert.deepEqual(result.platformCards, []);
  assert.deepEqual(result.recentPosts, []);
  assert.strictEqual(result.anomalies, null);
  assert.strictEqual(result.postsIndexed, 0);
  assert.strictEqual(result.lastIndexedAt, null);
  closeDatabase();
});

test('dashboard: archived account returns safe shape', () => {
  freshDb();
  const db = require('../electron/v2/db').getDb();
  const now = new Date().toISOString();
  const id = 'aaaaaaaa-0000-0000-0000-000000000002';
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, 'Archived', now, now, now);

  const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
  const result = loadDashboard(id);
  assert.strictEqual(result.artist, null);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Calendar read model — empty DB
// ---------------------------------------------------------------------------

test('calendar: empty DB returns safe shape', () => {
  freshDb();
  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');
  const result = loadCalendar('aaaaaaaa-0000-0000-0000-000000000001', 2026, 4);
  assert.strictEqual(result.year, 2026);
  assert.strictEqual(result.month, 4);
  assert.deepEqual(result.days, {});
  assert.strictEqual(result.totalPosts, 0);
  assert.strictEqual(result.totalIndexed, 0);
  assert.strictEqual(result.lastIndexedAt, null);
  assert.strictEqual(result.lastPostAt, null);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Post history read model — empty DB
// ---------------------------------------------------------------------------

test('postHistory: empty DB returns safe shape', () => {
  freshDb();
  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory('aaaaaaaa-0000-0000-0000-000000000001');
  assert.strictEqual(result.total, 0);
  assert.deepEqual(result.posts, []);
  assert.strictEqual(result.accountId, 'aaaaaaaa-0000-0000-0000-000000000001');
  closeDatabase();
});

test('postHistory: empty DB with withHistory:true returns safe shape', () => {
  freshDb();
  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory('aaaaaaaa-0000-0000-0000-000000000001', { withHistory: true });
  assert.strictEqual(result.total, 0);
  assert.deepEqual(result.posts, []);
  closeDatabase();
});

test('postHistory: empty DB with opts returns safe shape', () => {
  freshDb();
  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory('aaaaaaaa-0000-0000-0000-000000000001', { platform: 'instagram', limit: 10, sort: 'mostLikes' });
  assert.strictEqual(result.total, 0);
  assert.deepEqual(result.posts, []);
  closeDatabase();
});

// 1.6-C: `history` is opt-in (withHistory:true). Opted in, a post with no
// post_metric_points at all carries an empty array — never undefined — so the
// renderer's honest-empty branch can test `.length` without a guard. By default
// the key is absent.
test('postHistory (1.6-C): opted in, a post with no metric points carries history: []; default has no key', () => {
  freshDb();
  const db = require('../electron/v2/db').getDb();
  const now = new Date().toISOString();
  const id = 'aaaaaaaa-0000-0000-0000-000000000003';
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, 'No Captures Artist', null, now, now);
  db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, published_at, indexed_at, payload_json)
    VALUES (?, 'tiktok', 'tiktok', 'no-points', ?, 'No captures yet', ?, ?, '{}')
  `).run(id, 'tiktok\x00no-points', now, now);

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  const result = loadPostHistory(id, { withHistory: true });
  assert.strictEqual(result.posts.length, 1);
  assert.ok(Array.isArray(result.posts[0].history), 'history must be an array');
  assert.deepStrictEqual(result.posts[0].history, []);

  const plain = loadPostHistory(id);
  assert.strictEqual(plain.posts.length, 1);
  assert.ok(!('history' in plain.posts[0]), 'default call emits no history key');
  closeDatabase();
});

// Migration 055: groupId and captionMissing are always present on a row — null
// and a boolean with no override and no caption, never undefined — with and
// without withHistory. An empty page stays an empty array.
test('postHistory (055): no-override, caption-less row carries groupId: null and captionMissing: true', () => {
  freshDb();
  const db = require('../electron/v2/db').getDb();
  const now = new Date().toISOString();
  const id = 'aaaaaaaa-0000-0000-0000-000000000055';
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, 'No Override Artist', null, now, now);

  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
  assert.deepStrictEqual(loadPostHistory(id).posts, []);

  db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, published_at, indexed_at, payload_json)
    VALUES (?, 'instagram', 'instagram', 'no-caption', ?, NULL, ?, ?, '{}')
  `).run(id, 'instagram\x00no-caption', now, now);

  for (const opts of [undefined, { withHistory: true }]) {
    const result = loadPostHistory(id, opts);
    assert.strictEqual(result.posts.length, 1);
    const row = result.posts[0];
    assert.ok('groupId' in row && 'captionMissing' in row, 'both keys present');
    assert.strictEqual(row.groupId, null);
    assert.strictEqual(row.captionMissing, true);
    assert.strictEqual(row.caption, 'Untitled post');
  }
  closeDatabase();
});
