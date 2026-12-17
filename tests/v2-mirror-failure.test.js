'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-mirror-failure-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { mirror } = require('../electron/v2/ingest/mirror');
const accountsMirror = require('../electron/v2/ingest/accounts-mirror');
const snapshotsMirror = require('../electron/v2/ingest/snapshots-mirror');
const postsMirror = require('../electron/v2/ingest/posts-mirror');
const commentsMirror = require('../electron/v2/ingest/comments-mirror');
const accountsWriteModel = require('../electron/v2/write-models/accounts');
const snapshotsWriteModel = require('../electron/v2/write-models/snapshots');
const postsWriteModel = require('../electron/v2/write-models/posts');
const commentsWriteModel = require('../electron/v2/write-models/comments');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('mirror(): swallows thrown error and returns null', () => {
  let called = false;
  const result = mirror(
    () => {
      called = true;
      throw new Error('SQLite constraint violation');
    },
    { op: 'test-op', context: { testId: 'mf-1' } }
  );
  assert.ok(called, 'fn should have been called');
  assert.equal(result, null, 'mirror should return null on error');
});

test('mirror(): returns fn result when no error', () => {
  const result = mirror(() => 42, { op: 'no-error' });
  assert.equal(result, 42);
});

test('mirrorAccountsSnapshot: does not throw when upsertAccount fails', () => {
  freshDb();
  // Monkey-patch mirrorAccountsData to throw
  const orig = accountsWriteModel.mirrorAccountsData;
  accountsWriteModel.mirrorAccountsData = () => { throw new Error('DB locked'); };
  try {
    assert.doesNotThrow(() => accountsMirror.mirrorAccountsSnapshot({
      accounts: [{ id: 'mf-a1', name: 'Test' }],
    }), 'mirrorAccountsSnapshot must not throw even when writer fails');
  } finally {
    accountsWriteModel.mirrorAccountsData = orig;
  }
});

test('mirrorDailySnapshot: does not throw when upsertDailySnapshot fails', () => {
  freshDb();
  const orig = snapshotsWriteModel.upsertDailySnapshot;
  snapshotsWriteModel.upsertDailySnapshot = () => { throw new Error('table locked'); };
  try {
    assert.doesNotThrow(() => snapshotsMirror.mirrorDailySnapshot('mf-a2', 'instagram', {
      scraped_at: '2025-01-01T00:00:00.000Z',
      followers: 100,
      recent_posts: [],
    }), 'mirrorDailySnapshot must not throw even when writer fails');
  } finally {
    snapshotsWriteModel.upsertDailySnapshot = orig;
  }
});

test('mirrorPosts: does not throw when upsertPost fails', () => {
  freshDb();
  const orig = postsWriteModel.upsertPost;
  postsWriteModel.upsertPost = () => { throw new Error('UNIQUE constraint failed'); };
  try {
    assert.doesNotThrow(() => postsMirror.mirrorPosts('mf-a3', 'instagram', [
      { id: 'p1', likes: 10 },
    ], { contextScrapedAt: '2025-01-01T00:00:00.000Z' }), 'mirrorPosts must not throw even when writer fails');
  } finally {
    postsWriteModel.upsertPost = orig;
  }
});

test('mirrorComments: does not throw when upsertComments fails', () => {
  freshDb();
  const orig = commentsWriteModel.upsertComments;
  commentsWriteModel.upsertComments = () => { throw new Error('no such table'); };
  try {
    assert.doesNotThrow(() => commentsMirror.mirrorComments('mf-a4', 'instagram', {
      saved_at: '2025-01-01T00:00:00.000Z',
      posts: [{ shortcode: 's1', id: 's1', comments: [{ id: 'c1', user: 'u', text: 'hi' }] }],
    }), 'mirrorComments must not throw even when writer fails');
  } finally {
    commentsWriteModel.upsertComments = orig;
  }
});

test('mirror failure does not affect subsequent successful calls', () => {
  freshDb();
  accountsWriteModel.upsertAccount({ id: 'mf-b1', name: 'Pre-failure' });

  // Cause one failure
  const orig = accountsWriteModel.mirrorAccountsData;
  accountsWriteModel.mirrorAccountsData = () => { throw new Error('one-time error'); };
  accountsMirror.mirrorAccountsSnapshot({ accounts: [{ id: 'mf-b2', name: 'During failure' }] });
  accountsWriteModel.mirrorAccountsData = orig;

  // Now a successful mirror
  accountsMirror.mirrorAccountsSnapshot({
    accounts: [{ id: 'mf-b3', name: 'After failure', platforms: {} }],
  });

  const row = getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('mf-b3');
  assert.ok(row, 'successful mirror after failure should work normally');
});
