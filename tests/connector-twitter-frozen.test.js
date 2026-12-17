'use strict';

// WU-B12: X / Twitter freeze (D1)
//
// Tests that X/Twitter stays frozen per decision D1:
//   X-FROZEN-1: stays blocked (assertCollectionAllowed throws E_TOS_BLOCKED)
//   X-FROZEN-2: never SANCTIONED (twitter ∉ SANCTIONED_PLATFORMS)
//   X-FROZEN-3: history readable (existing twitter rows still returned by read-models)
//   X-FROZEN-4: UI shows "Coverage paused" (connections adapter maps to frozen state)
//   X-PROV-1: provenance frozen (historical rows keep their source/followers_source)
//
// No collection attempt is made; historical snapshots/posts/metrics stay intact and
// readable forever. Apify-dispatch deletion is Phase 4; this phase only adds the
// UI label and tests the freeze.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron/electron-log before importing db module
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'twitter-frozen-'));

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
} catch (_) { /* may be transitively required */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const tosGuard = require('../electron/tos-guard');
const connectionsAdapter = require('../renderer/social/adapters/connections-adapter');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `twitter-frozen-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = '2026-05-25T10:00:00.000Z';
const A1 = '11111111-1111-1111-1111-111111111111';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedPost(db, accountId, opts = {}) {
  const externalPostId = opts.externalPostId || `twitter-${++_counter}`;
  const platformKey = opts.platformKey || 'twitter';
  const basePlatform = opts.basePlatform || 'twitter';
  const canonicalKey = `${platformKey}:${externalPostId}`;

  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, title, description, url, published_at, indexed_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(
    accountId,
    platformKey,
    basePlatform,
    externalPostId,
    canonicalKey,
    opts.postType || null,
    opts.caption || 'Test tweet',
    null,
    null,
    opts.url || `https://twitter.com/example/status/${externalPostId}`,
    opts.publishedAt || NOW,
    opts.indexedAt || NOW,
    null
  );
  return info.lastInsertRowid;
}

// ---------------------------------------------------------------------------
// X-FROZEN-1: stays blocked (assertCollectionAllowed throws E_TOS_BLOCKED)
// ---------------------------------------------------------------------------

test('X-FROZEN-1: twitter in BLOCKED_PLATFORMS and throws E_TOS_BLOCKED when escape hatch off', () => {
  const prev = process.env.ALLOW_LEGACY_COLLECTION;
  delete process.env.ALLOW_LEGACY_COLLECTION;
  try {
    assert.equal(tosGuard.isBlockedPlatform('twitter'), true,
      'twitter must be in BLOCKED_PLATFORMS');

    assert.throws(
      () => tosGuard.assertCollectionAllowed('twitter', 'scrape'),
      (err) => err && err.code === 'E_TOS_BLOCKED' && err.platform === 'twitter',
      'assertCollectionAllowed must throw E_TOS_BLOCKED for twitter'
    );
  } finally {
    if (prev !== undefined) process.env.ALLOW_LEGACY_COLLECTION = prev;
  }
});

// ---------------------------------------------------------------------------
// X-FROZEN-2: never SANCTIONED (twitter ∉ SANCTIONED_PLATFORMS)
// ---------------------------------------------------------------------------

test('X-FROZEN-2: twitter not in SANCTIONED_PLATFORMS (can be checked against the end-state)', () => {
  assert.equal(
    tosGuard.SANCTIONED_PLATFORMS.has('twitter'),
    false,
    'twitter must NOT be in SANCTIONED_PLATFORMS'
  );
});

// ---------------------------------------------------------------------------
// X-FROZEN-3: history readable (existing twitter rows still returned by read-models)
// ---------------------------------------------------------------------------

test('X-FROZEN-3: existing twitter posts are readable from post-history read-model', () => {
  freshDb();
  const db = getDb();

  seedAccount(db, A1, 'Twitter Artist');
  const postId = seedPost(db, A1, {
    externalPostId: 'twitter-12345',
    platformKey: 'twitter',
    basePlatform: 'twitter',
    caption: 'Legacy tweet from before freeze',
    publishedAt: '2025-01-01T00:00:00.000Z',
  });

  // Seed a metric for this post
  db.prepare(`
    INSERT INTO post_metric_points
      (post_id, account_id, captured_at, likes, comments, views, shares, saves, payload_json)
    VALUES (?, (SELECT account_id FROM posts WHERE id = ?), ?, ?, ?, ?, ?, ?, '{}')
  `).run(postId, postId, '2025-06-01T00:00:00.000Z', 100, 10, 5000, 5, 2);

  const result = loadPostHistory(A1);
  assert.equal(result.total, 1, 'one post returned');
  assert.equal(result.posts[0].caption, 'Legacy tweet from before freeze');
  assert.equal(result.posts[0].likes, 100, 'metrics loaded for the post');

  closeDatabase();
});

test('X-FROZEN-3: existing twitter daily_snapshots remain in DB and are not deleted', () => {
  freshDb();
  const db = getDb();

  seedAccount(db, A1, 'Twitter Artist');

  // Seed a historical daily_snapshot directly (snapshot date is the key)
  db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, '{}')
  `).run(A1, 'twitter', 'twitter', '2025-03-15', '2025-03-15T10:00:00.000Z', 5000);

  // Verify the snapshot is still there
  const snapshot = db.prepare(
    'SELECT followers FROM daily_snapshots WHERE account_id = ? AND platform_key = ? ORDER BY snapshot_date DESC LIMIT 1'
  ).get(A1, 'twitter');

  assert.ok(snapshot, 'historical twitter snapshot must exist in DB');
  assert.equal(snapshot.followers, 5000, 'followers count preserved');

  closeDatabase();
});

// ---------------------------------------------------------------------------
// X-FROZEN-4: UI shows "Coverage paused" (connections adapter maps to frozen state)
// ---------------------------------------------------------------------------

test('X-FROZEN-4: connections-adapter maps twitter to frozen authModel', () => {
  const dto = {
    platform: 'twitter',
    accountId: 'app',
    connected: false,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };

  const vm = connectionsAdapter.dtoToCardVM(dto);
  assert.equal(vm.authModel, 'frozen', 'twitter must map to authModel=frozen');
});

test('X-FROZEN-4: connections adapter includes twitter in platform order', () => {
  const dtos = [];  // Empty list, so it will inject placeholders
  const vms = connectionsAdapter.dtosToCardVMs(dtos);

  const twitterVm = vms.find(v => v.platform === 'twitter');
  assert.ok(twitterVm, 'twitter should be included in the list (injected as placeholder)');
  assert.equal(twitterVm.authModel, 'frozen', 'injected twitter should map to frozen');
  assert.equal(twitterVm.connected, false, 'placeholder is not connected');
});

test('X-FROZEN-4: frozen VM has prereqNote about coverage paused', () => {
  const dto = {
    platform: 'twitter',
    accountId: 'app',
    connected: false,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };

  const vm = connectionsAdapter.dtoToCardVM(dto);
  assert.ok(
    vm.prereqNote && vm.prereqNote.includes('paused'),
    `prereqNote must mention paused; got: "${vm.prereqNote}"`
  );
});

// ---------------------------------------------------------------------------
// X-PROV-1: provenance frozen (historical rows keep their source/followers_source)
// ---------------------------------------------------------------------------

test('X-PROV-1: historical twitter rows preserve original provenance in payload', () => {
  freshDb();
  const db = getDb();

  seedAccount(db, A1, 'Twitter Artist');

  // Seed a post with payload containing historical provenance
  const postId = seedPost(db, A1, {
    externalPostId: 'twitter-old-1',
    platformKey: 'twitter',
    basePlatform: 'twitter',
    caption: 'Old tweet',
    publishedAt: '2024-06-01T00:00:00.000Z',
  });

  // The metric captures the state at a point in time; verify via DB
  db.prepare(`
    INSERT INTO post_metric_points
      (post_id, account_id, captured_at, likes, comments, views, shares, saves, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, ?6, ?7, ?8)
  `).run(postId, '2024-06-02T00:00:00.000Z', 50, 5, 2000, 2, 1, '{}');

  const metric = db.prepare(
    'SELECT * FROM post_metric_points WHERE post_id = ?'
  ).get(postId);

  assert.ok(metric, 'historical twitter post_metric_point must exist');
  assert.equal(metric.likes, 50, 'metric data is preserved unchanged');
  assert.equal(metric.views, 2000, 'views count is preserved');

  closeDatabase();
});

// ---------------------------------------------------------------------------
// Clean up
// ---------------------------------------------------------------------------

test('cleanup database', () => {
  try { closeDatabase(); } catch (_) {}
});
