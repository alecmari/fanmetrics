'use strict';

// Comment-intelligence read model tests (DESIGN-SPEC §4.5, §5 row 4).
// Exercises loadCommentIntel(accountId, opts) from comment-intel-read-model.js.
// Covers: empty DB / missing account -> EMPTY spread, seeded likes-ranked
// topComments (NULL likes ranks LAST, never coerced to 0), repeat-commenter
// grouping (min 2, excludes empty/null names), postId scoping (perPost),
// window filtering (posted_at || captured_at fallback), and honest
// replyStats coverage notes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-intel-read-model-'));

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
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { loadCommentIntel, EMPTY } = require('../electron/v2/read-models/comment-intel-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `comment-intel-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-0000cmtintl1';
const A2 = 'aaaaaaaa-0000-0000-0000-0000cmtintl2';

function insertPost(db, { accountId, platformKey, basePlatform, externalPostId }) {
  const now = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, 'post', ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, externalPostId, `ck-${accountId}-${platformKey}-${externalPostId}`, now, now);
  return info.lastInsertRowid;
}

function insertComment(db, {
  accountId, platformKey, basePlatform = null, postId = null, externalCommentId,
  authorName = null, text = null, postedAt = null, capturedAt, likes = null, replies = null,
}) {
  db.prepare(`
    INSERT INTO comments
      (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id,
       author_name, text, posted_at, captured_at, likes, replies, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    accountId, platformKey, basePlatform || platformKey, postId, externalCommentId,
    postId != null ? String(postId) : '',
    authorName, text, postedAt, capturedAt, likes, replies, '{}',
  );
}

// ---------------------------------------------------------------------------
// Empty / missing states
// ---------------------------------------------------------------------------

test('comment-intel: no DB bootstrap-less call returns EMPTY spread', () => {
  freshDb();
  closeDatabase(); // force tryDb() to fail (no live connection)
  const result = loadCommentIntel(A1);
  assert.deepEqual(result.volume, []);
  assert.deepEqual(result.topComments, []);
  assert.deepEqual(result.repeatCommenters, []);
  assert.equal(result.replyStats.withReplies, 0);
  assert.equal(result.replyStats.totalWithReplyData, 0);
  assert.equal(result.perPost, null);
  assert.deepEqual(result.totals, { comments: 0, postsWithComments: 0 });
});

test('comment-intel: missing/unknown accountId returns EMPTY spread', () => {
  freshDb();
  const result = loadCommentIntel('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.deepEqual(result.volume, []);
  assert.deepEqual(result.topComments, []);
});

test('comment-intel: archived account returns EMPTY spread', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(A1, 'Archived', now, now, now);
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', externalCommentId: 'c1',
    authorName: 'fan1', text: 'hi', capturedAt: '2026-01-01T00:00:00.000Z', likes: 5,
  });
  const result = loadCommentIntel(A1);
  assert.deepEqual(result.volume, []);
});

test('comment-intel: account with zero comments returns EMPTY spread', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'No Comments' });
  const result = loadCommentIntel(A1);
  assert.deepEqual(result.volume, []);
  assert.deepEqual(result.topComments, []);
  assert.deepEqual(result.repeatCommenters, []);
  assert.equal(result.replyStats.note, EMPTY.replyStats.note);
});

test('comment-intel: returned spread is not the frozen singleton (mutation isolation)', () => {
  freshDb();
  const r1 = loadCommentIntel('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.ok(r1 !== EMPTY, 'result is not the frozen singleton itself');
  r1.volume.push({ fake: true });
  const r2 = loadCommentIntel('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.deepEqual(r2.volume, [], 'mutation of prior result does not affect subsequent calls');
});

// ---------------------------------------------------------------------------
// topComments: likes DESC, NULL likes ranked LAST (never coerced to 0)
// ---------------------------------------------------------------------------

test('comment-intel: topComments ranks by likes DESC with NULL likes ranked last', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Likes Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'tiktok', basePlatform: 'tiktok', externalPostId: 'p1' });

  const now = '2026-01-10T00:00:00.000Z';
  insertComment(db, {
    accountId: A1, platformKey: 'tiktok', postId, externalCommentId: 'low',
    authorName: 'low-fan', text: 'meh', postedAt: '2026-01-05T00:00:00.000Z', capturedAt: now, likes: 2,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'tiktok', postId, externalCommentId: 'high',
    authorName: 'top-fan', text: 'amazing!', postedAt: '2026-01-06T00:00:00.000Z', capturedAt: now, likes: 100,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'tiktok', postId, externalCommentId: 'unmeasured',
    authorName: 'mystery-fan', text: 'no like count captured', postedAt: '2026-01-07T00:00:00.000Z', capturedAt: now, likes: null,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'tiktok', postId, externalCommentId: 'mid',
    authorName: 'mid-fan', text: 'nice', postedAt: '2026-01-08T00:00:00.000Z', capturedAt: now, likes: 50,
  });

  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.topComments.length, 4);
  const order = result.topComments.map((c) => c.author);
  assert.deepEqual(order, ['top-fan', 'mid-fan', 'low-fan', 'mystery-fan'], 'NULL likes ranked last, never treated as 0');
  assert.equal(result.topComments[0].likes, 100);
  assert.equal(result.topComments[3].likes, null, 'unmeasured stays null, not fabricated as 0');
  assert.equal(result.topComments[0].postId, postId);
  assert.equal(result.topComments[0].externalPostId, 'p1');
  assert.equal(result.topComments[0].platform, 'tiktok');
  assert.equal(result.topComments[0].text, 'amazing!');
});

test('comment-intel: topComments caps at 20 even with more candidates', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Volume Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  const now = '2026-01-10T00:00:00.000Z';
  for (let i = 0; i < 25; i++) {
    insertComment(db, {
      accountId: A1, platformKey: 'instagram', postId, externalCommentId: `c${i}`,
      authorName: `fan${i}`, text: `comment ${i}`, postedAt: now, capturedAt: now, likes: i,
    });
  }
  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.topComments.length, 20);
  assert.equal(result.topComments[0].likes, 24, 'highest-liked first');
});

// ---------------------------------------------------------------------------
// repeatCommenters: author_name grouped, min 2 comments, exclude empty/null
// ---------------------------------------------------------------------------

test('comment-intel: repeatCommenters groups by author_name, min 2, excludes empty/null names', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Repeat Artist' });
  const post1 = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  const post2 = insertPost(db, { accountId: A1, platformKey: 'tiktok', basePlatform: 'tiktok', externalPostId: 'p2' });
  const now = '2026-01-10T00:00:00.000Z';

  // "superfan" comments on 2 different posts/platforms -> should qualify.
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: post1, externalCommentId: 'sf1',
    authorName: 'superfan', text: 'love it', postedAt: '2026-01-01T00:00:00.000Z', capturedAt: now,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'tiktok', postId: post2, externalCommentId: 'sf2',
    authorName: 'superfan', text: 'again!', postedAt: '2026-01-05T00:00:00.000Z', capturedAt: now,
  });

  // "onetime" comments exactly once -> excluded (min 2).
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: post1, externalCommentId: 'ot1',
    authorName: 'onetime', text: 'hi', postedAt: '2026-01-02T00:00:00.000Z', capturedAt: now,
  });

  // NULL / empty author_name comments -> excluded entirely, regardless of count.
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: post1, externalCommentId: 'anon1',
    authorName: null, text: 'anon 1', postedAt: '2026-01-03T00:00:00.000Z', capturedAt: now,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: post1, externalCommentId: 'anon2',
    authorName: '', text: 'anon 2', postedAt: '2026-01-04T00:00:00.000Z', capturedAt: now,
  });

  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.repeatCommenters.length, 1);
  const sf = result.repeatCommenters[0];
  assert.equal(sf.author, 'superfan');
  assert.equal(sf.count, 2);
  assert.deepEqual(sf.platforms, ['instagram', 'tiktok']);
  assert.equal(sf.lastSeen, '2026-01-05T00:00:00.000Z');
});

test('comment-intel: repeatCommenters caps at 10 and sorts by count DESC', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Many Repeaters' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  const now = '2026-01-10T00:00:00.000Z';
  // 12 distinct authors, each commenting a different number of times (2..13).
  let idx = 0;
  for (let author = 0; author < 12; author++) {
    const commentsForAuthor = 2 + author; // ranges 2..13
    for (let c = 0; c < commentsForAuthor; c++) {
      insertComment(db, {
        accountId: A1, platformKey: 'instagram', postId, externalCommentId: `x${idx++}`,
        authorName: `author${author}`, text: 'hi', postedAt: now, capturedAt: now,
      });
    }
  }
  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.repeatCommenters.length, 10);
  // author11 has 13 comments (the most) -> first.
  assert.equal(result.repeatCommenters[0].author, 'author11');
  assert.equal(result.repeatCommenters[0].count, 13);
  // Strictly descending.
  for (let i = 1; i < result.repeatCommenters.length; i++) {
    assert.ok(result.repeatCommenters[i - 1].count >= result.repeatCommenters[i].count);
  }
});

// ---------------------------------------------------------------------------
// postId scoping (perPost)
// ---------------------------------------------------------------------------

test('comment-intel: postId scopes a perPost block distinct from the account totals', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Scoped Artist' });
  const post1 = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  const post2 = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p2' });
  const now = '2026-01-10T00:00:00.000Z';

  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: post1, externalCommentId: 'c1',
    authorName: 'fan1', text: 'post1 comment A', postedAt: '2026-01-01T00:00:00.000Z', capturedAt: now, likes: 10,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: post1, externalCommentId: 'c2',
    authorName: 'fan2', text: 'post1 comment B', postedAt: '2026-01-03T00:00:00.000Z', capturedAt: now, likes: 30,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: post2, externalCommentId: 'c3',
    authorName: 'fan3', text: 'post2 comment', postedAt: '2026-01-02T00:00:00.000Z', capturedAt: now, likes: 5,
  });

  const result = loadCommentIntel(A1, { postId: post1, now: '2026-01-10T12:00:00.000Z' });
  assert.ok(result.perPost, 'perPost is populated when postId is given');
  assert.equal(result.perPost.count, 2, 'only post1 comments counted');
  assert.equal(result.perPost.topComments.length, 2);
  assert.equal(result.perPost.topComments[0].likes, 30, 'ranked by likes DESC within the post');
  assert.equal(result.perPost.likesTotal, 40, '10 + 30');
  assert.equal(result.perPost.firstAt, '2026-01-01T00:00:00.000Z');
  assert.equal(result.perPost.lastAt, '2026-01-03T00:00:00.000Z');

  // Account-wide totals are unaffected by the postId scope.
  assert.equal(result.totals.comments, 3, 'all 3 comments counted account-wide');
  assert.equal(result.totals.postsWithComments, 2);
});

test('comment-intel: perPost stays null when postId has no comments', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Empty Post Artist' });
  const post1 = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  const post2 = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p2' });
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: post1, externalCommentId: 'c1',
    authorName: 'fan1', text: 'hi', postedAt: '2026-01-01T00:00:00.000Z', capturedAt: '2026-01-01T00:00:00.000Z', likes: 1,
  });
  const result = loadCommentIntel(A1, { postId: post2, now: '2026-01-10T00:00:00.000Z' });
  assert.equal(result.perPost, null);
});

test('comment-intel: perPost likesTotal is null (not 0) when no comment has a measured like count', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Unmeasured Post Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'facebook', basePlatform: 'facebook', externalPostId: 'p1' });
  insertComment(db, {
    accountId: A1, platformKey: 'facebook', postId, externalCommentId: 'c1',
    authorName: 'fan1', text: 'hi', postedAt: '2026-01-01T00:00:00.000Z', capturedAt: '2026-01-01T00:00:00.000Z', likes: null,
  });
  const result = loadCommentIntel(A1, { postId, now: '2026-01-10T00:00:00.000Z' });
  assert.equal(result.perPost.likesTotal, null, 'honest null, not a fabricated 0');
});

// ---------------------------------------------------------------------------
// Window filtering (posted_at || captured_at fallback)
// ---------------------------------------------------------------------------

test('comment-intel: windowDays excludes comments outside the trailing window', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Window Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });

  // Inside a 10-day window ending 2026-01-10.
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId, externalCommentId: 'in-window',
    authorName: 'recent-fan', text: 'in window', postedAt: '2026-01-05T00:00:00.000Z', capturedAt: '2026-01-05T00:00:00.000Z', likes: 1,
  });
  // Outside the window (60 days prior).
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId, externalCommentId: 'out-window',
    authorName: 'old-fan', text: 'out of window', postedAt: '2025-11-01T00:00:00.000Z', capturedAt: '2025-11-01T00:00:00.000Z', likes: 999,
  });

  const now = '2026-01-10T12:00:00.000Z';
  const result = loadCommentIntel(A1, { windowDays: 10, now });
  assert.equal(result.totals.comments, 1, 'only the in-window comment counts');
  assert.equal(result.topComments.length, 1);
  assert.equal(result.topComments[0].author, 'recent-fan');
});

test('comment-intel: volume series uses posted_at when present, else captured_at (documented fallback)', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Fallback Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });

  // Comment WITH posted_at: contributes to its posted_at day.
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId, externalCommentId: 'has-posted-at',
    authorName: 'fan1', text: 'hi', postedAt: '2026-01-03T00:00:00.000Z', capturedAt: '2026-01-09T00:00:00.000Z', likes: 1,
  });
  // Comment with NO posted_at: falls back to captured_at's day.
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId, externalCommentId: 'no-posted-at',
    authorName: 'fan2', text: 'hi again', postedAt: null, capturedAt: '2026-01-07T00:00:00.000Z', likes: 2,
  });

  const now = '2026-01-10T12:00:00.000Z';
  const result = loadCommentIntel(A1, { windowDays: 30, now });
  const byDate = Object.fromEntries(result.volume.map((v) => [v.date, v.count]));
  assert.equal(byDate['2026-01-03'], 1, 'posted_at day used when present');
  assert.equal(byDate['2026-01-07'], 1, 'captured_at day used as fallback when posted_at is absent');
  assert.equal(byDate['2026-01-09'], undefined, 'captured_at of the posted_at-bearing comment is not double-counted');
});

// ---------------------------------------------------------------------------
// replyStats: honest partial-coverage note
// ---------------------------------------------------------------------------

test('comment-intel: replyStats reports full coverage when every comment has a reply count', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Full Reply Coverage' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'tiktok', basePlatform: 'tiktok', externalPostId: 'p1' });
  const now = '2026-01-10T00:00:00.000Z';
  insertComment(db, {
    accountId: A1, platformKey: 'tiktok', postId, externalCommentId: 'c1',
    authorName: 'fan1', text: 'hi', postedAt: now, capturedAt: now, likes: 5, replies: 2,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'tiktok', postId, externalCommentId: 'c2',
    authorName: 'fan2', text: 'hey', postedAt: now, capturedAt: now, likes: 3, replies: 0,
  });
  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.replyStats.totalWithReplyData, 2);
  assert.equal(result.replyStats.withReplies, 1, 'only c1 has replies > 0');
  assert.match(result.replyStats.note, /every comment/i);
});

test('comment-intel: replyStats reports zero coverage honestly when no platform supplied reply data', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'No Reply Coverage' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'facebook', basePlatform: 'facebook', externalPostId: 'p1' });
  const now = '2026-01-10T00:00:00.000Z';
  insertComment(db, {
    accountId: A1, platformKey: 'facebook', postId, externalCommentId: 'c1',
    authorName: 'fan1', text: 'hi', postedAt: now, capturedAt: now, likes: 5, replies: null,
  });
  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.replyStats.totalWithReplyData, 0);
  assert.equal(result.replyStats.withReplies, 0);
  assert.match(result.replyStats.note, /not available/i);
});

test('comment-intel: replyStats notes partial coverage when only some comments carry reply data', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Partial Reply Coverage' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'youtube', basePlatform: 'youtube', externalPostId: 'p1' });
  const now = '2026-01-10T00:00:00.000Z';
  insertComment(db, {
    accountId: A1, platformKey: 'youtube', postId, externalCommentId: 'c1',
    authorName: 'fan1', text: 'hi', postedAt: now, capturedAt: now, likes: 5, replies: 1,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'youtube', postId, externalCommentId: 'c2',
    authorName: 'fan2', text: 'hey', postedAt: now, capturedAt: now, likes: 3, replies: null,
  });
  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.replyStats.totalWithReplyData, 1);
  assert.match(result.replyStats.note, /1 of 2/, 'note calls out the exact partial coverage');
});

// ---------------------------------------------------------------------------
// Scoping / isolation across accounts
// ---------------------------------------------------------------------------

test('comment-intel: comments are strictly scoped to the requested accountId', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Artist One' });
  upsertAccount({ id: A2, name: 'Artist Two' });
  const post1 = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  const post2 = insertPost(db, { accountId: A2, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p2' });
  const now = '2026-01-10T00:00:00.000Z';
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: post1, externalCommentId: 'c1',
    authorName: 'fan1', text: 'artist one fan', postedAt: now, capturedAt: now, likes: 10,
  });
  insertComment(db, {
    accountId: A2, platformKey: 'instagram', postId: post2, externalCommentId: 'c2',
    authorName: 'fan2', text: 'artist two fan', postedAt: now, capturedAt: now, likes: 999,
  });

  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.totals.comments, 1);
  assert.equal(result.topComments[0].author, 'fan1');
});

test('comment-intel: default windowDays is 90 when omitted', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Default Window Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  const now = '2026-01-10T00:00:00.000Z';
  // 80 days before "now" -> inside the 90-day default window.
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId, externalCommentId: 'c1',
    authorName: 'fan1', text: 'hi', postedAt: '2025-10-22T00:00:00.000Z', capturedAt: '2025-10-22T00:00:00.000Z', likes: 1,
  });
  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.totals.comments, 1);
});

// ---------------------------------------------------------------------------
// S9 U6 B: opts.depth opt-in — depthByPlatform (comment depth by week)
// ---------------------------------------------------------------------------

test('comment-intel: depthByPlatform absent when opts.depth is not passed (old shape pinned)', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'No Depth Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId, externalCommentId: 'c1',
    authorName: 'fan1', text: 'hi', postedAt: '2026-01-05T00:00:00.000Z', capturedAt: '2026-01-05T00:00:00.000Z', likes: 5, replies: 1,
  });
  const result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  assert.equal('depthByPlatform' in result, false, 'field absent entirely when depth is not requested');
  assert.deepEqual(Object.keys(result).sort(), ['perPost', 'replyStats', 'repeatCommenters', 'topComments', 'totals', 'volume'].sort());
});

test('comment-intel: depthByPlatform absent on EMPTY spread when depth not requested', () => {
  freshDb();
  const result = loadCommentIntel('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.equal('depthByPlatform' in result, false);
});

test('comment-intel: depthByPlatform is an honest empty array on EMPTY spread when depth IS requested', () => {
  freshDb();
  const result = loadCommentIntel('aaaaaaaa-0000-0000-0000-00000000ffff', { depth: true });
  assert.deepEqual(result.depthByPlatform, []);
});

test('comment-intel: depth:true computes weekly likedShare/repliedShare with correct denominators, one platform', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Depth Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  // Week of 2026-01-05 (Monday) — 4 comments: 3 with likes>0, 2 with replies>0.
  const week1 = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'];
  // AB2-3: a MEASURED 0 is a no-like; a NULL is "never captured" and leaves the
  // denominator entirely (it is neither a like nor a non-like).
  const likesForWeek1 = [10, 0, null, 5];   // measured: 10, 0, 5 → 3; with likes>0: 2
  const repliesForWeek1 = [1, 0, 2, null];  // measured: 1, 0, 2 → 3; with replies>0: 2
  week1.forEach((d, i) => {
    insertComment(db, {
      accountId: A1, platformKey: 'instagram', postId, externalCommentId: `w1-${i}`,
      authorName: `fan${i}`, text: 'hi', postedAt: `${d}T00:00:00.000Z`, capturedAt: `${d}T00:00:00.000Z`,
      likes: likesForWeek1[i], replies: repliesForWeek1[i],
    });
  });
  // Week of 2026-01-12 (Monday) — 1 comment, no likes, no replies.
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId, externalCommentId: 'w2-0',
    authorName: 'fan-w2', text: 'hi', postedAt: '2026-01-13T00:00:00.000Z', capturedAt: '2026-01-13T00:00:00.000Z',
    likes: 0, replies: 0,
  });

  const result = loadCommentIntel(A1, { windowDays: 30, now: '2026-01-20T12:00:00.000Z', depth: true });
  assert.equal(result.depthByPlatform.length, 1);
  const ig = result.depthByPlatform[0];
  assert.equal(ig.platform, 'instagram');
  assert.equal(ig.dateBasis, 'posted', 'every comment on this platform has posted_at');
  assert.equal(ig.weeks.length, 2, 'two distinct weeks, no zero-comment week fabricated');

  const w1 = ig.weeks.find((w) => w.weekStart === '2026-01-05');
  assert.ok(w1, 'Monday-start week bucket for 01-05..01-08');
  assert.equal(w1.comments, 4);
  assert.equal(w1.withLikes, 2, '10 and 5 are the only likes>0 comments');
  assert.equal(w1.likesMeasured, 3, 'the null-likes comment is NOT in the denominator');
  assert.equal(w1.likedShare, 0.667, '2/3 — the denominator is the MEASURED count, not the comment count');
  assert.equal(w1.withReplies, 2, '1 and 2 are the only replies>0 comments');
  assert.equal(w1.repliesMeasured, 3, 'the null-replies comment is NOT in the denominator');
  assert.equal(w1.repliedShare, 0.667, '2/3');

  const w2 = ig.weeks.find((w) => w.weekStart === '2026-01-12');
  assert.ok(w2, 'Monday-start week bucket for 01-13');
  assert.equal(w2.comments, 1);
  assert.equal(w2.withLikes, 0);
  assert.equal(w2.likesMeasured, 1, 'a measured 0 IS measured');
  assert.equal(w2.likedShare, 0, 'and 0% liked is a real reading here, not a fabricated one');
  assert.equal(w2.withReplies, 0);
  assert.equal(w2.repliesMeasured, 1);
  assert.equal(w2.repliedShare, 0);
});

// AB2-3 REGRESSION (BLOCKER). A platform whose scraper never captures like
// counts printed "0% liked" for every week: withLikes 0 over comments N. The
// share is null when NOTHING was measured, and the view's own null branch
// ("liked share not measured") stops being dead code.
test('comment-intel: a platform that captures no like counts reports likedShare null, never 0%', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'No Likes Captured' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'facebook', basePlatform: 'facebook', externalPostId: 'p1' });
  ['2026-01-05', '2026-01-06', '2026-01-07'].forEach((d, i) => {
    insertComment(db, {
      accountId: A1, platformKey: 'facebook', postId, externalCommentId: `nl-${i}`,
      authorName: `fan${i}`, text: 'hi', postedAt: `${d}T00:00:00.000Z`, capturedAt: `${d}T00:00:00.000Z`,
      likes: null, replies: i === 0 ? 2 : 0,
    });
  });

  const result = loadCommentIntel(A1, { windowDays: 30, now: '2026-01-12T12:00:00.000Z', depth: true });
  const fb = result.depthByPlatform.find((p) => p.platform === 'facebook');
  assert.ok(fb, 'the platform is present');
  const w = fb.weeks.find((x) => x.weekStart === '2026-01-05');
  assert.ok(w, 'the week bucket exists');
  assert.equal(w.comments, 3, 'the comments themselves were captured');
  assert.equal(w.likesMeasured, 0, 'not one like count was captured');
  assert.equal(w.likedShare, null, 'so there is no share to state — NOT 0%');
  // The same week's replies WERE measured, so their share is a real figure.
  assert.equal(w.repliesMeasured, 3);
  assert.equal(w.repliedShare, 0.333, '1/3 — one field being unmeasured does not null the other');
});

test('comment-intel: depthByPlatform never pools across platforms — each platform is its own entry', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Multi Platform Artist' });
  const igPost = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  const ttPost = insertPost(db, { accountId: A1, platformKey: 'tiktok', basePlatform: 'tiktok', externalPostId: 'p2' });
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId: igPost, externalCommentId: 'ig1',
    authorName: 'fan1', text: 'hi', postedAt: '2026-01-05T00:00:00.000Z', capturedAt: '2026-01-05T00:00:00.000Z', likes: 10, replies: 1,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'tiktok', postId: ttPost, externalCommentId: 'tt1',
    authorName: 'fan2', text: 'hi', postedAt: '2026-01-05T00:00:00.000Z', capturedAt: '2026-01-05T00:00:00.000Z', likes: 20, replies: 3,
  });

  const result = loadCommentIntel(A1, { windowDays: 30, now: '2026-01-10T12:00:00.000Z', depth: true });
  const platforms = result.depthByPlatform.map((p) => p.platform).sort();
  assert.deepEqual(platforms, ['instagram', 'tiktok']);
  const ig = result.depthByPlatform.find((p) => p.platform === 'instagram');
  const tt = result.depthByPlatform.find((p) => p.platform === 'tiktok');
  // Each platform's week is scoped to ONLY its own comments — no cross-platform
  // count leakage (comments:1, not 2, on each side).
  assert.equal(ig.weeks[0].comments, 1);
  assert.equal(tt.weeks[0].comments, 1);
  assert.equal(ig.weeks[0].withLikes, 1);
  assert.equal(tt.weeks[0].withLikes, 1);
});

test('comment-intel: dateBasis is captured-fallback when posted_at is 0% typed for a platform (Facebook case)', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'FB Fallback Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'facebook', basePlatform: 'facebook', externalPostId: 'p1' });
  insertComment(db, {
    accountId: A1, platformKey: 'facebook', postId, externalCommentId: 'fb1',
    authorName: 'fan1', text: 'hi', postedAt: null, capturedAt: '2026-01-05T00:00:00.000Z', likes: 5, replies: 1,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'facebook', postId, externalCommentId: 'fb2',
    authorName: 'fan2', text: 'hey', postedAt: null, capturedAt: '2026-01-06T00:00:00.000Z', likes: null, replies: null,
  });

  const result = loadCommentIntel(A1, { windowDays: 30, now: '2026-01-10T12:00:00.000Z', depth: true });
  const fb = result.depthByPlatform.find((p) => p.platform === 'facebook');
  assert.ok(fb);
  assert.equal(fb.dateBasis, 'captured-fallback', 'no comment on this platform has posted_at');
  // Both comments still land in a week bucket via captured_at fallback.
  assert.equal(fb.weeks.reduce((sum, w) => sum + w.comments, 0), 2);
});

test('comment-intel: dateBasis is captured-fallback even when only SOME comments lack posted_at (mixed coverage)', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Mixed Coverage Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'youtube', basePlatform: 'youtube', externalPostId: 'p1' });
  insertComment(db, {
    accountId: A1, platformKey: 'youtube', postId, externalCommentId: 'yt1',
    authorName: 'fan1', text: 'hi', postedAt: '2026-01-05T00:00:00.000Z', capturedAt: '2026-01-05T00:00:00.000Z', likes: 1, replies: 0,
  });
  insertComment(db, {
    accountId: A1, platformKey: 'youtube', postId, externalCommentId: 'yt2',
    authorName: 'fan2', text: 'hey', postedAt: null, capturedAt: '2026-01-06T00:00:00.000Z', likes: 1, replies: 0,
  });
  const result = loadCommentIntel(A1, { windowDays: 30, now: '2026-01-10T12:00:00.000Z', depth: true });
  const yt = result.depthByPlatform.find((p) => p.platform === 'youtube');
  assert.equal(yt.dateBasis, 'captured-fallback', 'even one fallback comment makes the platform not purely posted-date-based');
});

test('comment-intel: depth:false explicitly behaves the same as omitted (opt-out unchanged)', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Opt Out Artist' });
  const postId = insertPost(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'p1' });
  insertComment(db, {
    accountId: A1, platformKey: 'instagram', postId, externalCommentId: 'c1',
    authorName: 'fan1', text: 'hi', postedAt: '2026-01-05T00:00:00.000Z', capturedAt: '2026-01-05T00:00:00.000Z', likes: 5,
  });
  const resultOmitted = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' });
  const resultFalse = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z', depth: false });
  assert.equal('depthByPlatform' in resultOmitted, false);
  assert.equal('depthByPlatform' in resultFalse, false);
  assert.deepEqual(resultOmitted, resultFalse);
});

// Read-model-auditor BLOCKER (2-W3 gate): on a DB that predates migration 038's
// comments.likes/replies columns (the LIVE DB until its next boot), the main
// query must degrade to the honest EMPTY shape — never escape as a thrown IPC
// rejection. Simulated by dropping the 038 columns from a bootstrapped DB.
test('comment-intel: pre-038 DB (no likes/replies columns) returns EMPTY, never throws', () => {
  freshDb();
  const db = getDb();
  const ts = '2026-01-01T00:00:00.000Z';
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(A1, 'Pre038 Artist', ts, ts);
  db.exec('ALTER TABLE comments DROP COLUMN likes');
  db.exec('ALTER TABLE comments DROP COLUMN replies');
  let result;
  assert.doesNotThrow(() => { result = loadCommentIntel(A1, { now: '2026-01-10T12:00:00.000Z' }); });
  assert.deepEqual(result.volume, []);
  assert.deepEqual(result.topComments, []);
  assert.deepEqual(result.totals, { comments: 0, postsWithComments: 0 });
});
