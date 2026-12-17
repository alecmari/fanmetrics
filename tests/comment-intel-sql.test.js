'use strict';

// SQL comment-intelligence regression coverage:
//   - the new read model is deep-equal to the former JS semantics;
//   - top-N ties retain the former row order;
//   - the window arms use SEARCH plans rather than a comments-table SCAN;
//   - the broad pre-change fetch (24 rows) is replaced by a bounded top-N fetch
//     (20 rows), with text fetched only for those selected ids.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-intel-sql-'));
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
} catch (_) { /* optional test logger */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { isoDateNDaysBefore } = require('../electron/v2/read-models/_date-utils');
const { loadCommentIntel, __test } = require('../electron/v2/read-models/comment-intel-read-model');

const ACCOUNT = 'comment-intel-account';
const OTHER_ACCOUNT = 'comment-intel-other';
const NOW = '2026-06-30T12:00:00.000Z';
const WINDOW_DAYS = 30;
const START = `${isoDateNDaysBefore(NOW.slice(0, 10), WINDOW_DAYS)}T00:00:00.000Z`;

let dbCounter = 0;
function freshDb() {
  closeDatabase();
  dbCounter += 1;
  return bootstrap(path.join(TEST_BASE, `comment-intel-${dbCounter}.sqlite`));
}

function seedFixture(db) {
  db.prepare(`
    INSERT INTO accounts (id, name, archived_at, created_at, updated_at)
    VALUES (?, ?, NULL, ?, ?), (?, ?, NULL, ?, ?)
  `).run(ACCOUNT, 'Comment Artist', NOW, NOW, OTHER_ACCOUNT, 'Other Artist', NOW, NOW);

  const post = (platform, externalId) => db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, 'post', ?, ?, '{}')
  `).run(ACCOUNT, platform, platform, externalId, `canonical-${externalId}`, NOW, NOW).lastInsertRowid;
  const postOne = post('instagram', 'post-one');
  const postTwo = post('tiktok', 'post-two');

  const insert = db.prepare(`
    INSERT INTO comments
      (id, account_id, platform_key, base_platform, post_id, external_comment_id,
       author_name, text, posted_at, captured_at, payload_json, likes, replies)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)
  `);
  const inWindow = (id, {
    platform = 'instagram', postId = postOne, author = `Author ${id}`,
    text = `comment text ${id}`, postedAt = '2026-06-10T10:00:00.000Z',
    capturedAt = '2026-06-10T10:00:00.000Z', likes = 5, replies = 0,
  } = {}) => insert.run(
    id, ACCOUNT, platform, platform, postId, `external-${id}`, author, text,
    postedAt, capturedAt, likes, replies,
  );

  // Twenty-one equal-like rows make the LIMIT boundary exercise the old
  // comparator's stable input order. The old un-ordered row scan is rowid order.
  inWindow(1, { author: 'Alice', postedAt: START, capturedAt: '2026-06-01T00:00:00.000Z' });
  inWindow(2, { author: 'Alice', postedAt: NOW, capturedAt: NOW });
  inWindow(3, { author: 'Bob', likes: 10 });
  inWindow(4, { author: 'Bob' });
  inWindow(5, { author: 'Bob', platform: 'tiktok', postId: postTwo });
  for (let id = 6; id <= 22; id += 1) {
    inWindow(id, { author: id === 22 ? '   ' : `Author ${id}` });
  }
  inWindow(23, {
    platform: 'tiktok', postId: postTwo, author: 'Carol', postedAt: null,
    capturedAt: START, likes: 0, replies: 2,
  });
  inWindow(24, {
    platform: 'tiktok', postId: postTwo, author: 'Carol', postedAt: null,
    capturedAt: NOW, likes: null, replies: null,
  });

  // Both rows are outside the effective timestamp window. Their high likes
  // values catch accidental use of the wrong arm or an inclusive-boundary bug.
  inWindow(25, { postedAt: '2026-05-30T23:59:59.999Z', capturedAt: '2026-06-01T00:00:00.000Z', likes: 999 });
  inWindow(26, { postedAt: null, capturedAt: '2026-05-30T23:59:59.999Z', likes: 998 });
  return { postOne, postTwo };
}

function mondayOf(dateStr) {
  const date = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() - day + 1);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function oldSemantics(accountId, { postId = null, depth = false } = {}) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT c.id AS id, c.post_id AS post_id, c.author_name AS author_name,
           c.text AS text, c.likes AS likes, c.replies AS replies,
           c.posted_at AS posted_at, c.captured_at AS captured_at,
           c.platform_key AS platform_key,
           p.external_post_id AS post_external_post_id
      FROM comments c
      LEFT JOIN posts p ON p.id = c.post_id
     WHERE c.account_id = ?
       AND COALESCE(c.posted_at, c.captured_at) >= ?
       AND COALESCE(c.posted_at, c.captured_at) <= ?
  `).all(accountId, START, NOW);
  const top = (input) => input.slice().sort((a, b) => {
    if (a.likes == null && b.likes == null) return 0;
    if (a.likes == null) return 1;
    if (b.likes == null) return -1;
    return b.likes - a.likes;
  }).slice(0, 20).map((r) => ({
    id: r.id, postId: r.post_id, externalPostId: r.post_external_post_id || null,
    platform: r.platform_key, author: r.author_name || null, text: r.text || '',
    likes: r.likes != null ? Number(r.likes) : null,
    replies: r.replies != null ? Number(r.replies) : null,
    postedAt: r.posted_at || null,
  }));
  const volumeMap = new Map();
  const authors = new Map();
  const platforms = new Map();
  for (const row of rows) {
    const dateLike = row.posted_at || row.captured_at;
    const day = String(dateLike || '').slice(0, 10);
    if (day) volumeMap.set(day, (volumeMap.get(day) || 0) + 1);
    if (row.author_name && String(row.author_name).trim()) {
      if (!authors.has(row.author_name)) authors.set(row.author_name, { count: 0, platforms: new Set(), lastSeen: null });
      const author = authors.get(row.author_name);
      author.count += 1;
      if (row.platform_key) author.platforms.add(row.platform_key);
      if (dateLike && (author.lastSeen == null || dateLike > author.lastSeen)) author.lastSeen = dateLike;
    }
    if (depth && row.platform_key) {
      if (!platforms.has(row.platform_key)) platforms.set(row.platform_key, []);
      platforms.get(row.platform_key).push(row);
    }
  }
  const repeatCommenters = Array.from(authors.entries())
    .filter(([, author]) => author.count >= 2)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 10)
    .map(([author, value]) => ({ author, count: value.count, platforms: Array.from(value.platforms).sort(), lastSeen: value.lastSeen }));
  const totalWithReplyData = rows.filter((row) => row.replies != null).length;
  const withReplies = rows.filter((row) => row.replies != null && row.replies > 0).length;
  const perPostRows = postId == null ? [] : rows.filter((row) => row.post_id === postId);
  let perPost = null;
  if (perPostRows.length) {
    const dates = perPostRows.map((row) => row.posted_at || row.captured_at).filter(Boolean).sort();
    const measuredLikes = perPostRows.filter((row) => row.likes != null).map((row) => Number(row.likes));
    perPost = {
      count: perPostRows.length, topComments: top(perPostRows),
      likesTotal: measuredLikes.length ? measuredLikes.reduce((a, b) => a + b, 0) : null,
      firstAt: dates[0] || null, lastAt: dates[dates.length - 1] || null,
    };
  }
  let depthByPlatform;
  if (depth) {
    depthByPlatform = Array.from(platforms.keys()).sort().map((platform) => {
      const prows = platforms.get(platform);
      const weeks = new Map();
      for (const row of prows) {
        const weekStart = mondayOf(row.posted_at || row.captured_at);
        if (!weekStart) continue;
        if (!weeks.has(weekStart)) weeks.set(weekStart, { comments: 0, withLikes: 0, likesMeasured: 0, withReplies: 0, repliesMeasured: 0 });
        const week = weeks.get(weekStart);
        week.comments += 1;
        if (row.likes != null) { week.likesMeasured += 1; if (row.likes > 0) week.withLikes += 1; }
        if (row.replies != null) { week.repliesMeasured += 1; if (row.replies > 0) week.withReplies += 1; }
      }
      return {
        platform,
        dateBasis: prows.every((row) => row.posted_at) ? 'posted' : 'captured-fallback',
        weeks: Array.from(weeks.keys()).sort().map((weekStart) => {
          const week = weeks.get(weekStart);
          return {
            weekStart, comments: week.comments, withLikes: week.withLikes,
            likesMeasured: week.likesMeasured,
            likedShare: week.likesMeasured ? Math.round((week.withLikes / week.likesMeasured) * 1000) / 1000 : null,
            withReplies: week.withReplies, repliesMeasured: week.repliesMeasured,
            repliedShare: week.repliesMeasured ? Math.round((week.withReplies / week.repliesMeasured) * 1000) / 1000 : null,
          };
        }),
      };
    });
  }
  return {
    volume: Array.from(volumeMap.keys()).sort().map((date) => ({ date, count: volumeMap.get(date) })),
    topComments: top(rows), repeatCommenters,
    replyStats: {
      withReplies, totalWithReplyData,
      note: totalWithReplyData === rows.length
        ? 'Reply counts captured for every comment in this window.'
        : totalWithReplyData === 0
          ? 'Reply counts are not available from this platform for these comments.'
          : `Reply counts are only available for ${totalWithReplyData} of ${rows.length} comments — coverage varies by platform.`,
    },
    perPost,
    totals: { comments: rows.length, postsWithComments: new Set(rows.filter((row) => row.post_id != null).map((row) => row.post_id)).size },
    ...(depth ? { depthByPlatform } : {}),
  };
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* cleanup is best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* cleanup is best effort */ }
});

test('comment intel SQL is equivalent, including boundaries, null dates, per-post data, and depth', () => {
  const db = freshDb();
  const { postOne } = seedFixture(db);
  const expected = oldSemantics(ACCOUNT, { postId: postOne, depth: true });
  const full = loadCommentIntel(ACCOUNT, { now: NOW, windowDays: WINDOW_DAYS, postId: postOne, depth: true });
  // 2026-09-25 optimize-16 w2a1: the depth response also carries the Audience
  // screen's `questions` and `regulars` (additive keys, their own rules and
  // window — tests/opt-w2-u26-comment-rules.test.js). Every field the old
  // semantics define must still match exactly.
  assert.ok(full.questions && full.regulars, 'the depth response carries the two new blocks');
  const { questions, regulars, ...actual } = full;
  assert.deepEqual(actual, expected);
  assert.equal(actual.totals.comments, 24, 'both effective timestamp boundaries are included');
  assert.deepEqual(actual.topComments.slice(1, 20).map((row) => row.id), [
    2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
  ], 'equal likes retain the old stable row order at the LIMIT boundary');
  assert.equal(actual.topComments[19].id, 21, 'the first 20 rows survive the top-N cut');
});

test('comment intel window arms use SEARCH plans and the bounded cut fetches 20 of 24 rows', () => {
  const db = freshDb();
  seedFixture(db);
  const params = __test.windowParams(ACCOUNT, START, NOW);
  const oldFetched = db.prepare(`
    SELECT c.id, c.text
      FROM comments c
     WHERE c.account_id = ?
       AND COALESCE(c.posted_at, c.captured_at) >= ?
       AND COALESCE(c.posted_at, c.captured_at) <= ?
  `).all(ACCOUNT, START, NOW);
  const selected = db.prepare(`
    SELECT c.id
      FROM (${__test.commentWindowSource}) c
     ORDER BY (c.likes IS NULL) ASC, c.likes DESC, c.captured_at DESC, c.id ASC
     LIMIT 20
  `).all(...params);
  assert.equal(oldFetched.length, 24, 'pre-change full-window fixture fetch count');
  assert.equal(selected.length, 20, 'post-change top-N fetch count');
  assert.doesNotMatch(__test.commentWindowSource, /\btext\b/i, 'the broad source does not select comment text');

  const plan = db.prepare(`EXPLAIN QUERY PLAN
    SELECT c.id
      FROM (${__test.commentWindowSource}) c
  `).all(...params);
  const commentSteps = plan.filter((row) => /comments/i.test(row.detail));
  assert.ok(commentSteps.length >= 2, `expected both window arms in plan: ${JSON.stringify(plan)}`);
  assert.ok(commentSteps.every((row) => /\bSEARCH\b/.test(row.detail)), `expected SEARCH for every comments arm: ${JSON.stringify(plan)}`);
  assert.ok(commentSteps.every((row) => !/\bSCAN\b/.test(row.detail)), `unexpected comments SCAN: ${JSON.stringify(plan)}`);
  assert.match(commentSteps.map((row) => row.detail).join('\n'), /idx_comments_account_captured/);
});
