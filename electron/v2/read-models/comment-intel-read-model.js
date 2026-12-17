'use strict';

// Comment-intelligence read model (DESIGN-SPEC §4.5, §5 row 4).
//
// loadCommentIntel(accountId, opts) surfaces cross-post comment intelligence
// for an artist: a daily comment-volume series, the highest-liked comments
// captured, commenters who show up repeatedly across posts, and honest
// reply-coverage stats (replies only exist where a given platform's scraper
// captures them). opts.postId additionally scopes a `perPost` block to one
// specific post (for the post-detail screen's comment panel).
//
// SOURCE TABLES:
//   comments             — one row per captured comment, deduped
//                           (platform_key, external_comment_id, external_post_id)
//                           per migration 037. `likes`/`replies` are TYPED
//                           columns as of migration 038 (F9) — promoted out of
//                           payload_json, nullable (legacy rows / scraper
//                           payloads that never carried the key stay NULL, the
//                           honest "unknown", never fabricated as 0).
//   posts                — joined for external_post_id/platform_key/basePlatform
//                           on the `topComments` and `perPost` views (post_id is
//                           nullable on comments, so the join is LEFT).
//
// DATE FALLBACK for the `volume` series: a comment's real "when was this
// posted" instant is `posted_at`, but posted_at is nullable (some scraper
// payloads never carry a date at all — mirrors post-detail's `publishedAt ||
// null` honesty). When posted_at is absent we fall back to `captured_at` (the
// scrape instant) so a comment with no authored date still contributes to the
// volume series rather than vanishing from it entirely. This is a documented
// approximation, not a claim that the comment was POSTED that day.
//
// House conventions (mirrored from post-detail-read-model.js / sync-read-model.js):
//   - tryDb() swallows a missing/un-bootstrapped DB.
//   - Every early-exit path returns a fresh spread of the frozen EMPTY constant
//     (callers must not mutate the frozen original).
//   - Synchronous, parameterized SQL only. No async, no string-built SQL.
//   - Text fields (author, text) are returned RAW/unescaped — the renderer
//     escapes on render (matches loadPostDetail's `comments` shape: `text:
//     r.text || ''`, `author: r.author_name || null`, no HTML-escaping here).
//   - Honest empty: NULL likes rank LAST in topComments, never coerced to 0 —
//     an unmeasured like count is not the same as a genuinely-zero one.
//   - `now` is an injected param (default new Date().toISOString()), the same
//     testability seam as coverage-read-model's `now`.

const { tryDb } = require('../db/helpers/db-safe');
const { isoDateNDaysBefore } = require('./_date-utils');

// S9 U6 B: Monday-start ISO week bucketing for depthByPlatform.weeks[].weekStart.
// Mirrors cohort-trajectories-read-model.js's _cohortKeyAndLabel week branch
// (same UTC-calendar-date, Monday-start convention) — kept local/minimal here
// since only weekStart (not the ISO-week key/label) is needed.
function _mondayOf(dateStr) {
  const d = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const dow = d.getUTCDay(); // 0=Sun..6=Sat
  const isoDow = dow === 0 ? 7 : dow; // 1..7, Mon..Sun
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - (isoDow - 1));
  return monday.toISOString().slice(0, 10);
}

const DEFAULT_WINDOW_DAYS = 90;
const MAX_TOP_COMMENTS = 20;
const MAX_REPEAT_COMMENTERS = 10;
const MIN_REPEAT_COMMENTS = 2;

const EMPTY = Object.freeze({
  volume: Object.freeze([]),
  topComments: Object.freeze([]),
  repeatCommenters: Object.freeze([]),
  replyStats: Object.freeze({
    withReplies: 0,
    totalWithReplyData: 0,
    note: 'No comments captured yet.',
  }),
  perPost: null,
  totals: Object.freeze({ comments: 0, postsWithComments: 0 }),
});

function _freshEmpty(depth) {
  const out = {
    ...EMPTY,
    volume: [],
    topComments: [],
    repeatCommenters: [],
    replyStats: { ...EMPTY.replyStats },
    totals: { ...EMPTY.totals },
  };
  // S9 U6 B: depthByPlatform is opt-in — only present on the response shape
  // when the caller asked for it (opts.depth === true). Absent when depth is
  // falsy so the pinned base shape stays byte-identical for every existing caller.
  if (depth) out.depthByPlatform = [];
  return out;
}

// DATE_FALLBACK: posted_at when present, else captured_at (see file header).
// Keep the source as two disjoint arms. The captured_at arm can use
// idx_comments_account_captured for the time range; the posted_at arm still
// uses that index for the account seek and applies its own authored-date range.
// Selecting only aggregate/top-N columns here is important: text is fetched in
// one later, bounded query after the top-N ids are known.
const _DATE_SQL = "CASE WHEN c.posted_at IS NOT NULL THEN c.posted_at ELSE c.captured_at END";
const _COMMENT_WINDOW_SOURCE = `
  SELECT c.id, c.post_id, c.author_name, c.likes, c.replies,
         c.posted_at, c.captured_at, c.platform_key
    FROM comments c
   WHERE c.account_id = ?
     AND c.posted_at IS NOT NULL
     AND c.posted_at >= ?
     AND c.posted_at <= ?
  UNION ALL
  SELECT c.id, c.post_id, c.author_name, c.likes, c.replies,
         c.posted_at, c.captured_at, c.platform_key
    FROM comments c
   WHERE c.account_id = ?
     AND c.posted_at IS NULL
     AND c.captured_at >= ?
     AND c.captured_at <= ?
`;

function _windowParams(accountId, windowStartIso, nowIso) {
  return [accountId, windowStartIso, nowIso, accountId, windowStartIso, nowIso];
}

function _fetchCommentTexts(db, accountId, ids) {
  if (ids.length === 0) return new Map();
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT id, text
      FROM comments
     WHERE account_id = ?
       AND id IN (${placeholders})
  `).all(accountId, ...ids);
  return new Map(rows.map((row) => [row.id, row.text]));
}

function _topCommentRows(db, accountId, windowStartIso, nowIso, postId = null) {
  const postClause = postId == null ? '' : ' WHERE c.post_id = ?';
  const params = _windowParams(accountId, windowStartIso, nowIso);
  if (postId != null) params.push(postId);
  return db.prepare(`
    SELECT c.id AS id, c.post_id AS post_id, c.author_name AS author_name,
           c.likes AS likes, c.replies AS replies,
           c.posted_at AS posted_at, c.platform_key AS platform_key,
           p.external_post_id AS post_external_post_id
      FROM (${_COMMENT_WINDOW_SOURCE}) c
      LEFT JOIN posts p ON p.id = c.post_id
      ${postClause}
     -- The former JS comparator only compared likes. Its stable-sort input was
     -- the old account/captured index scan, so make that implicit order
     -- explicit for exact tie behavior before using id as the final rowid tie.
     ORDER BY (c.likes IS NULL) ASC, c.likes DESC, c.captured_at DESC, c.id ASC
     LIMIT ${MAX_TOP_COMMENTS}
  `).all(...params);
}

function _mapTopComments(rows, textById) {
  return rows.map((r) => ({
    id: r.id,
    postId: r.post_id,
    externalPostId: r.post_external_post_id || null,
    platform: r.platform_key,
    author: r.author_name || null,
    text: textById.get(r.id) || '',
    likes: r.likes != null ? Number(r.likes) : null,
    replies: r.replies != null ? Number(r.replies) : null,
    postedAt: r.posted_at || null,
  }));
}

/**
 * loadCommentIntel(accountId, opts) →
 *   {
 *     volume: [{ date, count }],           // daily count over the window, DATE_FALLBACK
 *     topComments: [{ id, postId, externalPostId, platform, author, text,
 *                     likes, replies, postedAt }],  // up to 20, likes DESC, NULL last
 *     repeatCommenters: [{ author, count, platforms, lastSeen }], // up to 10, min 2
 *     replyStats: { withReplies, totalWithReplyData, note },
 *     perPost: { count, topComments, likesTotal, firstAt, lastAt } | null,
 *     totals: { comments, postsWithComments },
 *     // opts.depth === true ONLY — absent otherwise (S9 U6 B):
 *     depthByPlatform: [{ platform, dateBasis: 'posted'|'captured-fallback',
 *       weeks: [{ weekStart, comments, withLikes, likedShare, withReplies,
 *         repliedShare }] }],
 *   }
 *
 * @param {string} accountId
 * @param {object} [opts]
 * @param {number|null} [opts.postId] — when given, scopes an additional
 *   `perPost` block to this one post (posts.id, integer). The post must
 *   belong to the account or perPost stays null.
 * @param {number} [opts.windowDays=90] — trailing window for `volume` and the
 *   account-wide comment scan (topComments/repeatCommenters/replyStats/totals).
 * @param {string} [opts.now] — injected "now" ISO instant (OS fallback:
 *   new Date().toISOString()), same testability seam as coverage-read-model.
 * @param {boolean} [opts.depth] — opt-in per-platform comment-depth-by-week
 *   block (S9 U6 B). Additive: false/absent leaves the response byte-identical
 *   to before this field existed.
 */
function loadCommentIntel(accountId, opts = {}) {
  const postId = opts.postId != null ? opts.postId : null;
  const depth = opts.depth === true;
  const windowDays = Number.isInteger(opts.windowDays) && opts.windowDays > 0
    ? opts.windowDays
    : DEFAULT_WINDOW_DAYS;
  const nowIso = opts.now || new Date().toISOString();
  const nowDate = nowIso.slice(0, 10);
  const windowStartDate = isoDateNDaysBefore(nowDate, windowDays);

  const db = tryDb();
  if (!db) return _freshEmpty(depth);

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return _freshEmpty(depth);

  const windowStartIso = `${windowStartDate}T00:00:00.000Z`;
  const windowParams = _windowParams(accountId, windowStartIso, nowIso);
  let aggregate;
  let volumeRows;
  let repeatRows;
  let topRows;
  try {
    aggregate = db.prepare(`
      SELECT COUNT(*) AS comments,
             COUNT(DISTINCT c.post_id) AS posts_with_comments,
             COUNT(c.replies) AS total_with_reply_data,
             COALESCE(SUM(CASE WHEN c.replies IS NOT NULL AND c.replies > 0 THEN 1 ELSE 0 END), 0) AS with_replies
        FROM (${_COMMENT_WINDOW_SOURCE}) c
    `).get(...windowParams);
    if (aggregate.comments === 0) return _freshEmpty(depth);

    volumeRows = db.prepare(`
      SELECT substr(${_DATE_SQL}, 1, 10) AS date, COUNT(*) AS count
        FROM (${_COMMENT_WINDOW_SOURCE}) c
       WHERE substr(${_DATE_SQL}, 1, 10) <> ''
       GROUP BY substr(${_DATE_SQL}, 1, 10)
       ORDER BY date ASC
    `).all(...windowParams);

    repeatRows = db.prepare(`
      SELECT c.author_name AS author, COUNT(*) AS count,
             GROUP_CONCAT(DISTINCT c.platform_key) AS platforms,
             MAX(${_DATE_SQL}) AS last_seen,
             MAX(c.captured_at) AS last_seen_captured_at,
             MIN(c.id) AS first_seen_id
        FROM (${_COMMENT_WINDOW_SOURCE}) c
       WHERE c.author_name IS NOT NULL
         AND TRIM(c.author_name) <> ''
       GROUP BY c.author_name
      HAVING COUNT(*) >= ?
       -- Tie order below count is a DELIBERATE STABILIZATION (recency-first,
       -- then oldest id), not a preserved behavior: the old JS path sorted by
       -- count alone and ties fell to Map insertion order, which was
       -- row-order-dependent and unstable. Within a tie cluster the chosen
       -- ten can differ from the legacy output (read-model audit 2026-08-31).
       ORDER BY count DESC, last_seen_captured_at DESC, first_seen_id ASC
       LIMIT ${MAX_REPEAT_COMMENTERS}
    `).all(...windowParams, MIN_REPEAT_COMMENTS);

    topRows = _topCommentRows(db, accountId, windowStartIso, nowIso);
  } catch (_) {
    // comments.likes/replies arrive in 038_v5_foundation (F9). A DB that hasn't
    // run it yet (the live DB until its next boot) must get an honest empty,
    // never a throw — mirrors pitch-roi's pre-021 bySong guard.
    return _freshEmpty(depth);
  }

  // ---- volume: daily count by DATE_FALLBACK's calendar day ------------------
  const volume = volumeRows.map((r) => ({ date: r.date, count: Number(r.count) }));

  // ---- topComments: up to 20, likes DESC, NULL likes ranked LAST (never 0) --
  let postTopRows = [];
  if (postId != null) {
    postTopRows = _topCommentRows(db, accountId, windowStartIso, nowIso, postId);
  }
  const textById = _fetchCommentTexts(
    db,
    accountId,
    [...topRows, ...postTopRows].map((row) => row.id),
  );
  const topComments = _mapTopComments(topRows, textById);

  // ---- repeatCommenters: author_name grouped, min 2, exclude empty/null -----
  const repeatCommenters = repeatRows.map((r) => ({
    author: r.author,
    count: Number(r.count),
    platforms: String(r.platforms || '').split(',').filter(Boolean).sort(),
    lastSeen: r.last_seen,
  }));

  // ---- replyStats: reply data exists only where the platform provides it ----
  const totalWithReplyData = Number(aggregate.total_with_reply_data);
  const withReplies = Number(aggregate.with_replies);
  const note = totalWithReplyData === aggregate.comments
    ? 'Reply counts captured for every comment in this window.'
    : totalWithReplyData === 0
      ? 'Reply counts are not available from this platform for these comments.'
      : `Reply counts are only available for ${totalWithReplyData} of ${aggregate.comments} comments — coverage varies by platform.`;
  const replyStats = { withReplies, totalWithReplyData, note };

  // ---- totals -----------------------------------------------------------------
  const totals = {
    comments: Number(aggregate.comments),
    postsWithComments: Number(aggregate.posts_with_comments),
  };

  // ---- perPost: scoped to one post, when requested ---------------------------
  let perPost = null;
  if (postId != null) {
    const postAggregate = db.prepare(`
      SELECT COUNT(*) AS count,
             CASE WHEN COUNT(c.likes) > 0 THEN SUM(c.likes) ELSE NULL END AS likes_total,
             MIN(${_DATE_SQL}) AS first_at,
             MAX(${_DATE_SQL}) AS last_at
        FROM (${_COMMENT_WINDOW_SOURCE}) c
       WHERE c.post_id = ?
    `).get(...windowParams, postId);
    if (postAggregate.count > 0) {
      perPost = {
        count: Number(postAggregate.count),
        topComments: _mapTopComments(postTopRows, textById),
        likesTotal: postAggregate.likes_total != null ? Number(postAggregate.likes_total) : null,
        firstAt: postAggregate.first_at || null,
        lastAt: postAggregate.last_at || null,
      };
    }
  }

  // ---- depthByPlatform: opt-in comment-depth-by-week, per platform ----------
  // Only computed when opts.depth === true so the base shape is byte-identical
  // for every existing caller (S9 U6 B). Never pools across platforms — each
  // platform gets its own entry with its own dateBasis and week buckets, mirroring
  // replyStats' "coverage varies by platform" honesty at week granularity.
  let depthByPlatform;
  if (depth) {
    const depthRows = db.prepare(`
      SELECT c.platform_key AS platform,
             MIN(CASE WHEN c.posted_at IS NULL THEN 0 ELSE 1 END) AS all_posted,
             date(substr(${_DATE_SQL}, 1, 10),
               '-' || ((CAST(strftime('%w', substr(${_DATE_SQL}, 1, 10)) AS INTEGER) + 6) % 7) || ' days'
             ) AS week_start,
             COUNT(*) AS comments,
             SUM(CASE WHEN c.likes IS NOT NULL THEN 1 ELSE 0 END) AS likes_measured,
             SUM(CASE WHEN c.likes IS NOT NULL AND c.likes > 0 THEN 1 ELSE 0 END) AS with_likes,
             SUM(CASE WHEN c.replies IS NOT NULL THEN 1 ELSE 0 END) AS replies_measured,
             SUM(CASE WHEN c.replies IS NOT NULL AND c.replies > 0 THEN 1 ELSE 0 END) AS with_replies
        FROM (${_COMMENT_WINDOW_SOURCE}) c
       WHERE c.platform_key IS NOT NULL
       GROUP BY c.platform_key, week_start
       ORDER BY c.platform_key ASC, week_start ASC
    `).all(...windowParams);
    const byPlatform = new Map();
    for (const row of depthRows) {
      if (!byPlatform.has(row.platform)) {
        byPlatform.set(row.platform, { allPosted: row.all_posted === 1, weeks: [] });
      }
      const platform = byPlatform.get(row.platform);
      platform.allPosted = platform.allPosted && row.all_posted === 1;
      if (!row.week_start) continue;
      const likesMeasured = Number(row.likes_measured);
      const repliesMeasured = Number(row.replies_measured);
      const withLikes = Number(row.with_likes);
      const withRepliesForWeek = Number(row.with_replies);
      platform.weeks.push({
        weekStart: row.week_start,
        comments: Number(row.comments),
        withLikes,
        likesMeasured,
        likedShare: likesMeasured
          ? Math.round((withLikes / likesMeasured) * 1000) / 1000
          : null,
        withReplies: withRepliesForWeek,
        repliesMeasured,
        repliedShare: repliesMeasured
          ? Math.round((withRepliesForWeek / repliesMeasured) * 1000) / 1000
          : null,
      });
    }
    depthByPlatform = Array.from(byPlatform.keys()).sort().map((platform) => ({
      platform,
      dateBasis: byPlatform.get(platform).allPosted ? 'posted' : 'captured-fallback',
      weeks: byPlatform.get(platform).weeks,
    }));
  }

  if (!depth) return { volume, topComments, repeatCommenters, replyStats, perPost, totals };
  // 2026-09-25 optimize-16 w2a1 (u26): the Audience screen's "Questions from
  // fans" and "Regulars" ride on the same opt-in as depthByPlatform (the IPC
  // validator passes only postId / windowDays / now / depth). Additive keys on
  // the depth response; the no-depth shape above is unchanged.
  const questions = _questions(db, accountId);
  const regulars = _regulars(db, accountId);
  return { volume, topComments, repeatCommenters, replyStats, perPost, totals, depthByPlatform, questions, regulars };
}

// ── 2026-09-25 optimize-16 w2a1 (u26) — QUESTIONS FROM FANS AND REGULARS ─────
//
// DESIGN-1.6 §5.5 "What they say":
//   · QUESTIONS FROM FANS, by the stated rule: the text holds a "?" AND (it
//     addresses the artist in the second person OR names a request word:
//     chords, sheet, song, cover, tickets, release, link, key) AND the author
//     is not one of the artist's own handles; posted in the 14 days ending on
//     the account's newest DATED comment; ranked by likes (a comment whose
//     likes were never measured ranks after every measured one — never read
//     as 0), then by recency.
//   · REGULARS: people who commented on 5 or more DIFFERENT posts in the 90
//     days ending on that same day, the artist's own handles excluded.
// Both read DATED comments only. A platform that gives no comment dates
// (Facebook, on this build) cannot be placed in a 14- or 90-day window, so
// its comments are LEFT OUT and named in `undatedPlatforms` for the screen to
// disclose — a capture date is not a comment date. The anchor is the data's
// own newest date, never the wall clock.

const QUESTION_DAYS = 14;
const REGULAR_DAYS = 90;
const REGULAR_MIN_POSTS = 5;
const MAX_QUESTIONS = 12;
const MAX_REGULARS = 12;
const QUESTION_TEXT_MAX = 400;
const SECOND_PERSON = /(^|[^a-z'])(you|your|yours|youre|you're|you've|you'll|you'd|u|ur|ya|yall|y'all)(?=$|[^a-z'])/i;
const REQUEST_WORDS = /(^|[^a-z])(chords?|sheet|songs?|cover|tickets?|release|link|key)(?=$|[^a-z])/i;

function _handleKey(s) {
  return String(s == null ? '' : s).trim().replace(/^@+/, '').toLowerCase();
}

function _artistHandles(db, accountId) {
  const set = new Set();
  let rows = [];
  try {
    rows = db.prepare('SELECT username FROM account_platforms WHERE account_id = ?').all(accountId);
  } catch (_) { rows = []; }
  for (const r of rows) {
    const k = _handleKey(r.username);
    if (k && !/[/:]/.test(k)) set.add(k);
  }
  return set;
}

function _commentAnchor(db, accountId) {
  try {
    const r = db.prepare('SELECT MAX(posted_at) AS d FROM comments WHERE account_id = ? AND posted_at IS NOT NULL').get(accountId);
    return r && r.d ? String(r.d) : null;
  } catch (_) {
    return null;
  }
}

// Per platform: the comments captured in the window with NO posting date
// (left out), and how many of that platform's comments in the window DO carry
// one (`dated`), so the screen can tell "Facebook gives no dates" from "a few
// TikTok comments had none".
function _undatedPlatforms(db, accountId, fromIso, toIso) {
  try {
    const dated = new Map(db.prepare(`SELECT platform_key AS p, COUNT(*) AS n FROM comments
                        WHERE account_id = ? AND posted_at IS NOT NULL
                          AND posted_at >= ? AND posted_at <= ?
                        GROUP BY platform_key`).all(accountId, fromIso, toIso).map((r) => [String(r.p), Number(r.n)]));
    return db.prepare(`SELECT platform_key AS p, COUNT(*) AS n FROM comments
                        WHERE account_id = ? AND posted_at IS NULL
                          AND captured_at >= ? AND captured_at <= ?
                        GROUP BY platform_key ORDER BY platform_key`).all(accountId, fromIso, toIso)
      .map((r) => ({ platformKey: String(r.p), comments: Number(r.n), dated: dated.get(String(r.p)) || 0 }));
  } catch (_) {
    return [];
  }
}

/** isFanQuestion(text) — the stated rule's text half (exported for tests). */
function isFanQuestion(text) {
  const t = String(text == null ? '' : text);
  if (t.indexOf('?') < 0) return false;
  return SECOND_PERSON.test(t) || REQUEST_WORDS.test(t);
}

function _questions(db, accountId) {
  const anchor = _commentAnchor(db, accountId);
  const out = {
    days: QUESTION_DAYS, from: null, to: anchor ? anchor.slice(0, 10) : null,
    scanned: 0, matched: 0, rows: [], undatedPlatforms: [],
  };
  if (!anchor) return out;
  const fromDate = isoDateNDaysBefore(anchor.slice(0, 10), QUESTION_DAYS - 1);
  const fromIso = `${fromDate}T00:00:00.000Z`;
  out.from = fromDate;
  const handles = _artistHandles(db, accountId);
  let rows = [];
  try {
    rows = db.prepare(`SELECT c.id AS id, c.platform_key AS platform_key, c.author_name AS author, c.text AS text,
                              c.likes AS likes, c.posted_at AS posted_at, c.post_id AS post_id,
                              p.caption AS caption, p.title AS title, p.post_type AS post_type
                         FROM comments c LEFT JOIN posts p ON p.id = c.post_id
                        WHERE c.account_id = ? AND c.posted_at IS NOT NULL
                          AND c.posted_at >= ? AND c.posted_at <= ?`).all(accountId, fromIso, anchor);
  } catch (_) {
    return out;
  }
  out.scanned = rows.length;
  const hits = rows.filter((r) => !handles.has(_handleKey(r.author)) && isFanQuestion(r.text));
  hits.sort((a, b) => {
    const la = a.likes == null ? null : Number(a.likes);
    const lb = b.likes == null ? null : Number(b.likes);
    if ((la == null) !== (lb == null)) return la == null ? 1 : -1;
    if (la != null && lb != null && la !== lb) return lb - la;
    if (a.posted_at !== b.posted_at) return a.posted_at < b.posted_at ? 1 : -1;
    return Number(a.id) - Number(b.id);
  });
  out.matched = hits.length;
  out.rows = hits.slice(0, MAX_QUESTIONS).map((r) => {
    const text = String(r.text || '').replace(/\s+/g, ' ').trim();
    const chars = Array.from(text);
    const cap = String(r.caption || r.title || '').replace(/\s+/g, ' ').trim();
    const capChars = Array.from(cap);
    return {
      id: Number(r.id),
      platformKey: String(r.platform_key),
      author: r.author == null ? null : String(r.author),
      text: chars.length > QUESTION_TEXT_MAX ? `${chars.slice(0, QUESTION_TEXT_MAX - 1).join('')}…` : text,
      likes: r.likes == null ? null : Number(r.likes),
      postedAt: String(r.posted_at),
      postId: r.post_id == null ? null : Number(r.post_id),
      postCaption: cap ? (capChars.length > 48 ? `${capChars.slice(0, 47).join('')}…` : cap) : null,
      postType: r.post_type == null ? null : String(r.post_type),
    };
  });
  out.undatedPlatforms = _undatedPlatforms(db, accountId, fromIso, `${anchor.slice(0, 10)}T23:59:59.999Z`);
  return out;
}

function _regulars(db, accountId) {
  const anchor = _commentAnchor(db, accountId);
  const out = {
    days: REGULAR_DAYS, minPosts: REGULAR_MIN_POSTS, from: null, to: anchor ? anchor.slice(0, 10) : null,
    people: 0, rows: [], more: 0, undatedPlatforms: [],
  };
  if (!anchor) return out;
  const fromDate = isoDateNDaysBefore(anchor.slice(0, 10), REGULAR_DAYS - 1);
  const fromIso = `${fromDate}T00:00:00.000Z`;
  out.from = fromDate;
  const handles = _artistHandles(db, accountId);
  let rows = [];
  try {
    rows = db.prepare(`SELECT author_name AS author, platform_key AS platform_key, post_id AS post_id,
                              posted_at AS posted_at
                         FROM comments
                        WHERE account_id = ? AND posted_at IS NOT NULL
                          AND posted_at >= ? AND posted_at <= ?
                          AND author_name IS NOT NULL AND TRIM(author_name) <> ''`).all(accountId, fromIso, anchor);
  } catch (_) {
    return out;
  }
  const by = new Map();
  for (const r of rows) {
    const key = _handleKey(r.author);
    if (!key || handles.has(key)) continue;
    if (!by.has(key)) by.set(key, { author: String(r.author).trim(), posts: new Set(), comments: 0, platforms: new Set(), lastSeen: null });
    const a = by.get(key);
    if (r.post_id != null) a.posts.add(Number(r.post_id));
    a.comments += 1;
    a.platforms.add(String(r.platform_key));
    if (!a.lastSeen || r.posted_at > a.lastSeen) a.lastSeen = String(r.posted_at);
  }
  out.people = by.size;
  const regs = Array.from(by.values()).filter((a) => a.posts.size >= REGULAR_MIN_POSTS)
    .sort((x, y) => (y.posts.size - x.posts.size) || (y.comments - x.comments)
      || (x.lastSeen < y.lastSeen ? 1 : x.lastSeen > y.lastSeen ? -1 : 0)
      || (x.author < y.author ? -1 : x.author > y.author ? 1 : 0));
  out.more = Math.max(0, regs.length - MAX_REGULARS);
  out.rows = regs.slice(0, MAX_REGULARS).map((a) => ({
    author: a.author,
    posts: a.posts.size,
    comments: a.comments,
    platforms: Array.from(a.platforms).sort(),
    lastSeen: a.lastSeen,
  }));
  out.undatedPlatforms = _undatedPlatforms(db, accountId, fromIso, `${anchor.slice(0, 10)}T23:59:59.999Z`);
  return out;
}

module.exports = {
  loadCommentIntel,
  EMPTY,
  isFanQuestion,
  // The Comments view (Plan F task 11) shows these two answers as they are.
  fanQuestions: _questions,
  regulars: _regulars,
  _artistHandles,
  _handleKey,
  __test: { commentWindowSource: _COMMENT_WINDOW_SOURCE, windowParams: _windowParams },
};
