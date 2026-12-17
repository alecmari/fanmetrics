'use strict';

// PERF (N+1): comments-mirror used to run one SELECT per post inside
// upsertComments via its resolvePostId callback. _buildPostIdResolver now
// prefetches every external_post_id in the snapshot with batched IN (...)
// queries and returns a Map-backed function with the SAME callback contract
// (externalPostId -> integer|null). These tests pin that contract down.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-mirror-batch-'));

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
} catch (_) { /* electron-log may be transitively required */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { _buildPostIdResolver } = require('../electron/v2/ingest/comments-mirror');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `comments-mirror-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = '2026-06-20T10:00:00.000Z';
const A1 = 'aaaaaaaa-1111-1111-1111-111111111111';
const A2 = 'bbbbbbbb-2222-2222-2222-222222222222';

function seedAccount(db, id) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, `Artist ${id.slice(0, 4)}`, NOW, NOW);
}

function seedPost(db, accountId, platformKey, extId) {
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, platformKey, extId,
    `${accountId}:${platformKey}:${extId}`, `post ${extId}`, NOW);
  return Number(info.lastInsertRowid);
}

test('batched resolver: resolves known ids, returns null for unknown/empty, scoped to account + platform', () => {
  const db = freshDb();
  seedAccount(db, A1);
  seedAccount(db, A2);

  const ig1 = seedPost(db, A1, 'instagram', 'EXT-1');
  const ig2 = seedPost(db, A1, 'instagram', 'EXT-2');
  seedPost(db, A1, 'tiktok', 'EXT-3');       // same account, other platform
  seedPost(db, A2, 'instagram', 'EXT-4');    // other account, same platform

  const resolve = _buildPostIdResolver(db, A1, 'instagram',
    ['EXT-1', 'EXT-2', 'EXT-3', 'EXT-4', 'EXT-NOPE', null, '', undefined]);

  assert.equal(resolve('EXT-1'), ig1);
  assert.equal(resolve('EXT-2'), ig2);
  // Same callback contract as the old per-row resolver:
  assert.equal(resolve('EXT-3'), null, 'other platform_key must not resolve');
  assert.equal(resolve('EXT-4'), null, 'other account must not resolve');
  assert.equal(resolve('EXT-NOPE'), null, 'unknown id resolves to null');
  assert.equal(resolve(null), null);
  assert.equal(resolve(''), null);
  assert.equal(resolve(undefined), null);
  closeDatabase();
});

test('batched resolver: coerces non-string ids like the old String(externalPostId) lookup', () => {
  const db = freshDb();
  seedAccount(db, A1);
  const pid = seedPost(db, A1, 'tiktok', '12345');
  // Snapshot post ids arrive as numbers for some platforms; both the prefetch
  // list and the lookup must coerce.
  const resolve = _buildPostIdResolver(db, A1, 'tiktok', [12345]);
  assert.equal(resolve(12345), pid);
  assert.equal(resolve('12345'), pid);
  closeDatabase();
});

test('batched resolver: chunks past RESOLVE_CHUNK ids in one prefetch pass', () => {
  const db = freshDb();
  seedAccount(db, A1);
  const ids = [];
  const rowids = new Map();
  for (let i = 0; i < 620; i++) { // > RESOLVE_CHUNK (500) forces a second chunk
    const ext = `BULK-${i}`;
    ids.push(ext);
    rowids.set(ext, seedPost(db, A1, 'instagram', ext));
  }
  const resolve = _buildPostIdResolver(db, A1, 'instagram', ids);
  assert.equal(resolve('BULK-0'), rowids.get('BULK-0'));
  assert.equal(resolve('BULK-499'), rowids.get('BULK-499'));
  assert.equal(resolve('BULK-500'), rowids.get('BULK-500'), 'second chunk resolves');
  assert.equal(resolve('BULK-619'), rowids.get('BULK-619'));
  closeDatabase();
});

test('batched resolver: empty/duplicate input lists are safe', () => {
  const db = freshDb();
  seedAccount(db, A1);
  const pid = seedPost(db, A1, 'instagram', 'DUP-1');

  const empty = _buildPostIdResolver(db, A1, 'instagram', []);
  assert.equal(empty('DUP-1'), null, 'nothing prefetched -> null (contract-safe)');

  const dupes = _buildPostIdResolver(db, A1, 'instagram', ['DUP-1', 'DUP-1', 'DUP-1']);
  assert.equal(dupes('DUP-1'), pid);
  closeDatabase();
});
