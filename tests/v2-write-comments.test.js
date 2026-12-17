'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-comments-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const { upsertComments } = require('../electron/v2/write-models/comments');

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

test('upsertComments: inserts comment rows from a post-level structure', () => {
  freshDb();
  upsertAccount({ id: 'acc-c1', name: 'Comment Account' });
  const capturedAt = '2025-03-01T10:00:00.000Z';
  upsertComments({
    accountId: 'acc-c1', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt,
    comments: [
      { shortcode: 'post1', id: 'post1', comments: [
        { id: 'c1', user: 'user1', text: 'Great post!' },
        { id: 'c2', user: 'user2', text: 'Love it' },
      ]},
    ],
    resolvePostId: () => null,
  });
  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-c1');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].author_name, 'user1');
  assert.equal(rows[0].captured_at, capturedAt);
});

test('upsertComments: empty external_comment_id gets synthesized id, no collision', () => {
  freshDb();
  upsertAccount({ id: 'acc-c2', name: 'No ID Comments' });
  const capturedAt = '2025-03-02T10:00:00.000Z';
  upsertComments({
    accountId: 'acc-c2', platformKey: 'youtube', basePlatform: 'youtube',
    capturedAt,
    comments: [
      { shortcode: 'vid1', id: 'vid1', comments: [
        { id: '', user: 'a', text: 'First' },
        { id: '', user: 'b', text: 'Second' },
        { id: '', user: 'c', text: 'Third' },
      ]},
    ],
    resolvePostId: () => null,
  });
  const rows = getDb().prepare('SELECT external_comment_id FROM comments WHERE account_id = ?').all('acc-c2');
  assert.equal(rows.length, 3, 'all three comments should be inserted');
  const ids = rows.map(r => r.external_comment_id);
  const unique = new Set(ids);
  assert.equal(unique.size, 3, 'synthesized ids must be unique');
  assert.ok(ids.every(id => id.startsWith('syn:')), 'all ids should be synthesized');
});

test('upsertComments: resolves post_id when post exists in SQLite', () => {
  freshDb();
  upsertAccount({ id: 'acc-c3', name: 'Post Link' });
  const { id: postSqliteId } = upsertPost({
    accountId: 'acc-c3', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'shortcode-abc' }, indexedAt: '2025-01-01T00:00:00.000Z',
  });
  upsertComments({
    accountId: 'acc-c3', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt: '2025-03-01T10:00:00.000Z',
    comments: [
      { shortcode: 'shortcode-abc', id: 'shortcode-abc', comments: [{ id: 'cx', user: 'u', text: 'Hello' }] },
    ],
    resolvePostId: (extId) => {
      const row = getDb().prepare('SELECT id FROM posts WHERE external_post_id = ?').get(extId);
      return row ? row.id : null;
    },
  });
  const commentRow = getDb().prepare('SELECT post_id FROM comments WHERE account_id = ?').get('acc-c3');
  assert.equal(commentRow.post_id, postSqliteId, 'post_id should link to the SQLite posts row');
});

test('upsertComments: null post_id when post does not exist yet', () => {
  freshDb();
  upsertAccount({ id: 'acc-c4', name: 'No Post Yet' });
  upsertComments({
    accountId: 'acc-c4', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt: '2025-03-01T10:00:00.000Z',
    comments: [
      { shortcode: 'nonexistent', id: 'nonexistent', comments: [{ id: 'cy', user: 'x', text: 'Orphan' }] },
    ],
    resolvePostId: () => null,
  });
  const commentRow = getDb().prepare('SELECT post_id FROM comments WHERE account_id = ?').get('acc-c4');
  assert.equal(commentRow.post_id, null, 'post_id should be null when post not in SQLite');
});

test('upsertComments: rerun with same capturedAt is a no-op (idempotent)', () => {
  freshDb();
  upsertAccount({ id: 'acc-c5', name: 'Dedup Comments' });
  const capturedAt = '2025-03-01T10:00:00.000Z';
  const payload = {
    accountId: 'acc-c5', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt,
    comments: [{ shortcode: 'p1', id: 'p1', comments: [{ id: 'cm1', user: 'u', text: 'Hi' }] }],
    resolvePostId: () => null,
  };
  upsertComments(payload);
  upsertComments(payload); // exact rerun
  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-c5');
  assert.equal(rows.length, 1, 'second run should be a no-op');
});
