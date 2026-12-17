'use strict';

// B1 (DEEP-006): re-scrapes must REFRESH a comment's text/likes/replies/posted_at
// instead of freezing them at first-capture forever. The dedup key (037's law) —
// (platform_key, external_comment_id, external_post_id) — must stay exactly as-is;
// this only changes what happens on a conflict (DO UPDATE, keep-newest, instead of
// DO NOTHING, keep-first).
//
// Rules under test:
//   - likes/replies: take excluded.* whenever it is NOT NULL, regardless of
//     capture recency (COALESCE(excluded.x, x)) — a scrape that didn't surface a
//     count must never null out one we already have.
//   - text/author_name/posted_at: take excluded.* only when
//     excluded.captured_at >= captured_at — an older/out-of-order re-scrape must
//     never clobber fresher content.
//   - captured_at: always advances to MAX(excluded.captured_at, captured_at).
//   - dedup key still holds: no duplicate rows ever appear for the same identity.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-keep-newest-'));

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
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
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

function oneCommentPayload({ accountId, capturedAt, comment }) {
  return {
    accountId,
    platformKey: 'instagram',
    basePlatform: 'instagram',
    capturedAt,
    comments: [
      { shortcode: 'post1', id: 'post1', comments: [comment] },
    ],
    resolvePostId: () => null,
  };
}

test('B1: re-scrape with higher likes updates the stored row', () => {
  freshDb();
  upsertAccount({ id: 'acc-kn1', name: 'Keep Newest 1' });

  upsertComments(oneCommentPayload({
    accountId: 'acc-kn1',
    capturedAt: '2026-01-01T00:00:00.000Z',
    comment: { id: 'cmt-1', user: 'alice', text: 'first capture', likes: 5, replies: 1 },
  }));

  const result = upsertComments(oneCommentPayload({
    accountId: 'acc-kn1',
    capturedAt: '2026-01-02T00:00:00.000Z',
    comment: { id: 'cmt-1', user: 'alice', text: 'first capture', likes: 42, replies: 3 },
  }));

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-kn1');
  assert.equal(rows.length, 1, 'dedup key must still collapse to one row');
  assert.equal(rows[0].likes, 42, 'likes must refresh to the newer, higher value');
  assert.equal(rows[0].replies, 3, 'replies must refresh to the newer value');
  assert.equal(rows[0].captured_at, '2026-01-02T00:00:00.000Z', 'captured_at must advance');
  assert.equal(result.inserted, 0, 'second call is a conflict, not a fresh insert');
  assert.equal(result.skipped, 1, 'second call reports the row as skipped (no new row)');
});

test('B1: re-scrape with NULL likes does NOT null out the stored value', () => {
  freshDb();
  upsertAccount({ id: 'acc-kn2', name: 'Keep Newest 2' });

  upsertComments(oneCommentPayload({
    accountId: 'acc-kn2',
    capturedAt: '2026-01-01T00:00:00.000Z',
    comment: { id: 'cmt-2', user: 'bob', text: 'has counts', likes: 10, replies: 2 },
  }));

  // Re-scrape where the scraper failed to surface likes/replies this time (NULL).
  upsertComments(oneCommentPayload({
    accountId: 'acc-kn2',
    capturedAt: '2026-01-02T00:00:00.000Z',
    comment: { id: 'cmt-2', user: 'bob', text: 'has counts' },
  }));

  const row = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').get('acc-kn2');
  assert.equal(row.likes, 10, 'likes must NOT be nulled by a re-scrape with no count');
  assert.equal(row.replies, 2, 'replies must NOT be nulled by a re-scrape with no count');
  // Text is unaffected either way here since both captures already agree; captured_at
  // still advances because the newer capture is >= the old one.
  assert.equal(row.captured_at, '2026-01-02T00:00:00.000Z');
});

test('B1: an older capture arriving after a newer one never clobbers fresher text', () => {
  freshDb();
  upsertAccount({ id: 'acc-kn3', name: 'Keep Newest 3' });

  // Newer capture lands FIRST (out-of-order backfill).
  upsertComments(oneCommentPayload({
    accountId: 'acc-kn3',
    capturedAt: '2026-02-01T00:00:00.000Z',
    comment: { id: 'cmt-3', user: 'carol', text: 'edited comment text', likes: 8 },
  }));

  // Older capture arrives SECOND — must not clobber the newer text/author/captured_at.
  upsertComments(oneCommentPayload({
    accountId: 'acc-kn3',
    capturedAt: '2026-01-01T00:00:00.000Z',
    comment: { id: 'cmt-3', user: 'carol-old-name', text: 'stale original text', likes: 3 },
  }));

  const row = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').get('acc-kn3');
  assert.equal(row.text, 'edited comment text', 'older capture must not clobber newer text');
  assert.equal(row.author_name, 'carol', 'older capture must not clobber newer author_name');
  assert.equal(row.captured_at, '2026-02-01T00:00:00.000Z', 'captured_at must stay at the max seen');
  // likes/replies are exempt from the recency rule — they always take excluded when
  // NOT NULL, so the older capture's likes:3 DOES overwrite (this is the documented
  // trade-off: counts always take the latest scrape's number, regardless of order).
  assert.equal(row.likes, 3, 'likes always take the latest excluded value when present, order-independent');
});

test('B1: dedup key still holds — no duplicate rows across repeated re-scrapes', () => {
  freshDb();
  upsertAccount({ id: 'acc-kn4', name: 'Keep Newest 4' });

  for (let i = 0; i < 5; i++) {
    upsertComments(oneCommentPayload({
      accountId: 'acc-kn4',
      capturedAt: `2026-01-0${i + 1}T00:00:00.000Z`,
      comment: { id: 'cmt-4', user: 'dave', text: `capture #${i}`, likes: i },
    }));
  }

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-kn4');
  assert.equal(rows.length, 1, 'five re-scrapes of the same comment must still collapse to one row');
  assert.equal(rows[0].text, 'capture #4', 'text should reflect the latest capture');
  assert.equal(rows[0].likes, 4, 'likes should reflect the latest capture');
});

test('B1: different posts sharing a comment id each keep their own row and refresh independently', () => {
  freshDb();
  upsertAccount({ id: 'acc-kn5', name: 'Keep Newest 5' });

  const capturedAt1 = '2026-01-01T00:00:00.000Z';
  upsertComments({
    accountId: 'acc-kn5', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt: capturedAt1,
    comments: [
      { shortcode: 'postA', id: 'postA', comments: [{ id: 'shared-id', user: 'eve', text: 'on post A', likes: 1 }] },
      { shortcode: 'postB', id: 'postB', comments: [{ id: 'shared-id', user: 'frank', text: 'on post B', likes: 2 }] },
    ],
    resolvePostId: () => null,
  });

  const capturedAt2 = '2026-01-02T00:00:00.000Z';
  upsertComments({
    accountId: 'acc-kn5', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt: capturedAt2,
    comments: [
      { shortcode: 'postA', id: 'postA', comments: [{ id: 'shared-id', user: 'eve', text: 'on post A updated', likes: 10 }] },
    ],
    resolvePostId: () => null,
  });

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ? ORDER BY external_post_id').all('acc-kn5');
  assert.equal(rows.length, 2, 'both post-scoped rows must survive');
  const postARow = rows.find(r => r.text.includes('post A'));
  const postBRow = rows.find(r => r.text.includes('post B'));
  assert.equal(postARow.likes, 10, 'post A row refreshed independently');
  assert.equal(postBRow.likes, 2, 'post B row untouched by post A re-scrape');
});
