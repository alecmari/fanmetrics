'use strict';

// Post-detail read model (3.5 rewrite — D3). Backs the full-screen post page
// routed at #/posts/:id: a single post's headline metadata, its latest metric
// tile values, a "performance since posting" metric time-series for the chart,
// and the comments captured for that post.
//
// Source tables (migration 001):
//   posts                — one row per indexed post (scoped to accountId so one
//                           artist can never read another's post).
//   post_metric_points   — insert-only per-post time series (likes/comments/
//                           views/shares/saves + engagement_rate). The chart and
//                           the `latest` tile values both derive from here.
//   comments             — scraped comments linked to a post via post_id. Like
//                           counts live in the raw `payload_json` (the scraper's
//                           comment object carries `.likes`), not a dedicated
//                           column, so we parse them out defensively.
//
// House conventions (mirrored from dashboard / discography read models):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY so a caller can't
//    mutate shared state.
//  - Synchronous, parameterized SQL only.
//  - HONEST EMPTY: a chart needs ≥ 2 distinct capture instants to draw a line.
//    With 0 or 1 metric point we set chart.hasData = false and leave the series
//    empty — mirroring release-detail's "second snapshot needed" state rather
//    than faking a flat line from a single point.

const { tryDb } = require('../db/helpers/db-safe');
// 1.9 Plan E task 7 (B9): the latest tiles carry the facts of their capture.
const { sourceFactsForPostPoint, peerLabels } = require('./presentation/source-facts');
// ONE shared normalizer with buildReleaseKey + the CSV parsers, so a scraped
// caption resolves to the exact key a release is stored under (see release-title).
const { normalizeReleaseTitle: _normalizeTitle } = require('../db/helpers/release-title');
// DEEP-032 / HARD-019: metric capability is single-sourced in
// ./_metric-capability (it was redefined 5x across read models + renderer), and
// it is keyed by (base_platform, post_type, value) rather than by platform name.
// Import the predicates instead of a local copy so detail, list, dashboard,
// compare, and goals stay in lockstep.
const {
  PLATFORMS_NO_SHARES,
  PLATFORMS_NO_SAVES,
  isViewBearing,
  measuredViews,
  measuredShares,
  measuredSaves,
} = require('./_metric-capability');

// Metric series we expose for the chart, in render order. views + likes were
// the original mockup's "performance since posting" chart series; shares +
// saves were added (S9 micro-unit, additive-only) so U5's Compare segment can
// eventually plot them too — the renderer picks which keys to consume without
// re-querying, and an unrecognized/unused key here is simply an extra, unread
// entry in chart.series (no existing consumer breaks by its presence: see
// renderer/social/screens/content/post/adapter.js, which looks series up by
// key rather than assuming array length/order).
const CHART_SERIES_KEYS = Object.freeze(['views', 'likes', 'shares', 'saves']);

// HARD-004 / HARD-019 — the shares/saves capability sets USED to be defined
// locally here, "derived conservatively from the dossier". Conservative was
// wrong: the local shares set listed 3 platforms when 6 never collect the
// metric, so this screen said "—" for an Instagram post's shares while
// post-history said "0" for the same post. Both now import the one evidence-
// backed set from ./_metric-capability. Re-exported below for back-compat.

const EMPTY = Object.freeze({
  post: null,
  chart: Object.freeze({
    xLabels: Object.freeze([]),
    series: Object.freeze([]),
    hasData: false,
  }),
  comments: Object.freeze([]),
  captures: Object.freeze([]),
});


function _caption(row) {
  return row.caption || row.title || row.description || 'Untitled post';
}

// For a single spotify post, pull the matched imported release's LATEST
// (MAX captured_at) spotify metric point — matched by normalized caption against
// the account's title-keyed releases. Releases are ARTIST-LEVEL: joined on
// account_id only (never persona-scoped). Read-only, additive: it never touches
// the scraped post or its metric series. Returns honest nulls when unmatched.
// Only title-keyed releases (canonical_key LIKE 'title:%') can match a caption;
// UPC/ISRC-keyed releases carry no title in their key and are skipped.
function _spotifyReleaseEnrichment(db, accountId, rawCaption) {
  const key = _normalizeTitle(rawCaption);
  const empty = { releaseStreams: null, releaseSaves: null, releasePlaylistAdds: null, releaseCapturedAt: null };
  if (!key) return empty;

  const row = db.prepare(`
    SELECT mp.streams, mp.saves, mp.playlist_adds, mp.captured_at
      FROM releases r
      JOIN (
        SELECT rmp.release_id, rmp.streams, rmp.saves, rmp.playlist_adds, rmp.captured_at
          FROM release_metric_points rmp
          JOIN (
            SELECT release_id, MAX(captured_at) AS c
              FROM release_metric_points
             WHERE platform_key = 'spotify'
             GROUP BY release_id
          ) lm ON lm.release_id = rmp.release_id AND lm.c = rmp.captured_at
         WHERE rmp.platform_key = 'spotify'
      ) mp ON mp.release_id = r.id
     WHERE r.account_id = ? AND r.canonical_key = ?
     LIMIT 1
  `).get(accountId, `title:${key}`);

  if (!row) return empty;
  return {
    releaseStreams:      row.streams != null ? Number(row.streams) : null,
    releaseSaves:        row.saves != null ? Number(row.saves) : null,
    releasePlaylistAdds: row.playlist_adds != null ? Number(row.playlist_adds) : null,
    releaseCapturedAt:   row.captured_at || null,
  };
}

// Pull a like count out of a scraped comment's raw payload. The scraper comment
// objects use `.likes` (e.g. tiktok/instagram/youtube comment scrapers); accept
// a couple of equivalent spellings defensively. null when absent/unparseable so
// the renderer can show "—" rather than a fabricated 0.
function _commentLikes(payloadJson) {
  if (!payloadJson) return null;
  let parsed;
  try { parsed = JSON.parse(payloadJson); } catch (_) { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const raw = parsed.likes ?? parsed.like_count ?? parsed.likeCount ?? parsed.diggCount;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// CMT-02: SQL-side like-count extraction for the 'top' comment sort, mirroring
// _commentLikes' field-fallback chain (likes | like_count | likeCount |
// diggCount) via json_extract on the same raw payload_json column. COALESCE
// picks the first non-null match; a comment whose payload has none of these
// keys (or fails to parse — json_extract returns NULL on invalid JSON, matching
// _commentLikes' catch-and-null behavior) sorts as 0 rather than being dropped,
// same as buildComments' `Number(b.likedCount) || 0` client-side comparator.
const _COMMENT_LIKES_SQL =
  "COALESCE(json_extract(c.payload_json, '$.likes'), json_extract(c.payload_json, '$.like_count'), " +
  "json_extract(c.payload_json, '$.likeCount'), json_extract(c.payload_json, '$.diggCount'), 0)";

/**
 * loadPostDetail(accountId, postId, opts) →
 *   {
 *     post: { id, platform, basePlatform, externalPostId, caption, postType,
 *             publishedAt, url,
 *             latest: { likes, comments, views, shares, saves, engagementRate, capturedAt } },
 *     chart: { xLabels:[captured_at…], series:[{ key, points:[…] }], hasData },
 *     comments: [{ author, text, likedCount, publishedAt }]
 *   }
 *
 * Scoped to (accountId, postId): the post must belong to the account or we
 * return a frozen EMPTY (no cross-artist leakage, same guard discipline as
 * loadReleaseDetail). `postId` is the integer posts.id. Returns a frozen EMPTY
 * spread when the DB is unavailable or the post is missing / soft-deleted.
 *
 * opts.commentSort (CMT-02): 'top' | 'newest' (default 'newest' — back-compat
 * byte-identical to the pre-CMT-02 behavior for callers that don't pass it).
 * Previously 'top' was applied client-side (renderer) over ONLY the 200-newest
 * comments this read model already capped its query at, so a genuinely
 * high-liked comment older than the 200 newest could never surface under
 * "Top". The sort now happens IN SQL, before the LIMIT 200, so 'top' returns
 * the 200 highest-liked comments across the FULL captured set — not a re-sort
 * of the newest 200.
 */
function loadPostDetail(accountId, postId, opts = {}) {
  const db = tryDb();
  if (!db) return { ...EMPTY };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY };

  // Resolve the post scoped to the account. deleted_at IS NULL so a soft-deleted
  // post reads as missing, matching the post-history / dashboard archive views.
  const post = db.prepare(`
    SELECT id, platform_key, base_platform, external_post_id,
           caption, title, description, post_type, published_at, url,
           json_extract(payload_json, '$.cover') AS cover_url,
           json_extract(payload_json, '$.engagement_source') AS engagement_source,
           json_extract(payload_json, '$.reactions') AS reactions
      FROM posts
     WHERE id = ? AND account_id = ? AND deleted_at IS NULL
  `).get(postId, accountId);
  if (!post) return { ...EMPTY };

  // Full metric series, oldest → newest, so the chart x-axis reads forward in
  // time and the last row is the latest capture.
  // 1.9 N7: keeps the table, not post_metric_daily: `captures` needs every reading; _collapseToDaily applies the same last-of-UTC-day rule, not account-scoped.
  const rawMetricRows = db.prepare(`
    SELECT captured_at, likes, comments, views, shares, saves, engagement_rate, payload_json
      FROM post_metric_points
     WHERE post_id = ?
     ORDER BY captured_at ASC
  `).all(postId);

  // ONE POINT PER CALENDAR DAY. The scraper can capture a post several times a
  // day, which used to plot multiple points (and duplicate "May 31" labels) on
  // the same day. Collapse to the LAST capture of each UTC day — these are
  // cumulative running totals, so the latest value of the day is the day's true
  // figure. UTC slice (YYYY-MM-DD) matches the daily_snapshots/trends convention
  // and is DST-safe. Charts across the app are built off this daily series.
  const metricRows = _collapseToDaily(rawMetricRows);
  // 1.6 post page ("Since it was posted" / "Every capture"): EVERY capture,
  // not the day-collapsed series. Each capture is written twice milliseconds
  // apart, so rows are deduped per UTC hour (see _dedupeCapturesPerHour).
  const captures = _dedupeCapturesPerHour(rawMetricRows).map((r) => ({
    capturedAt: r.captured_at,
    views: measuredViews({ ...post, views: r.views }),
    likes: _num(r.likes),
    comments: _num(r.comments),
    shares: measuredShares({ ...post, shares: _num(r.shares) }),
    saves: measuredSaves({ ...post, saves: _num(r.saves) }),
  }));

  // `latest` stays the absolute most-recent capture (= the last day's last row).
  const latestRow = metricRows.length ? metricRows[metricRows.length - 1] : null;
  const latest = {
    likes:          latestRow ? _num(latestRow.likes) : null,
    comments:       latestRow ? _num(latestRow.comments) : null,
    views:          latestRow ? _num(latestRow.views) : null,
    shares:         latestRow ? _num(latestRow.shares) : null,
    saves:          latestRow ? _num(latestRow.saves) : null,
    engagementRate: latestRow ? _num(latestRow.engagement_rate) : null,
    capturedAt:     latestRow ? latestRow.captured_at : null,
    // B9: null when the post has no capture.
    sourceFacts:    latestRow ? sourceFactsForPostPoint(latestRow, { peerLabel: peerLabels(db) }) : null,
  };

  // HARD-019 — ONE capability call per metric, the same one post-history makes,
  // so the list row and this detail screen can no longer disagree about the same
  // post. views: shape (no impression metric / non-view-bearing post type) plus
  // the `> 0` value rule. shares/saves: structurally-absent platforms surface
  // null so buildMetrics drops the tile ("—", never "0").
  latest.views = measuredViews({ ...post, views: latest.views });
  latest.shares = measuredShares({ ...post, shares: latest.shares });
  latest.saves = measuredSaves({ ...post, saves: latest.saves });

  // FIX: engagement_rate column is always NULL in post_metric_points; derive it
  // from likes+comments/views the same way ENGAGEMENT_SQL does in post-history.
  if (latest.engagementRate == null && latest.views > 0 && latest.likes != null) {
    latest.engagementRate = Math.round(
      ((latest.likes + (latest.comments || 0)) * 100.0 / latest.views) * 100
    ) / 100;
  }

  // Honest empty: a single capture (or none) can't draw a trend line. Mirror
  // release-detail's "second snapshot needed" rather than plotting one dot as a
  // flat line. hasData is true only with ≥ 2 distinct capture instants.
  const xLabels = metricRows.map((r) => r.captured_at);
  const hasData = metricRows.length >= 2;
  // FK gate: views structurally absent on these platforms (HARD-008) → drop the
  // whole views series rather than plotting fabricated zeros. Same gate for
  // shares/saves (HARD-004) — a platform with no source metric must drop that
  // series entirely rather than plotting historically-fabricated zeros.
  const viewsSuppressed = !isViewBearing(post);
  const sharesSuppressed = PLATFORMS_NO_SHARES.has(post.base_platform);
  const savesSuppressed = PLATFORMS_NO_SAVES.has(post.base_platform);
  const series = hasData
    ? CHART_SERIES_KEYS
        // HARD-008/HARD-004 — never plot a series for a metric a platform
        // structurally doesn't measure.
        .filter((key) => !(key === 'views' && viewsSuppressed))
        .filter((key) => !(key === 'shares' && sharesSuppressed))
        .filter((key) => !(key === 'saves' && savesSuppressed))
        .map((key) => ({
          // HARD-018: preserve null points — an absent metric stays null end-to-
          // end (no `?? 0` re-fabrication). The renderer plots null as a gap, not
          // a y=0 sample.
          // 1.9 D Content Task 14: each point goes through the SAME measured-
          // value gate as the tiles and post-history's day series, so a failed
          // views read (a stored 0) is null here too, never a plotted 0.
          key,
          points: metricRows.map((r) => _measuredPoint(post, key, r[key])),
        }))
        // HARD-007 — suppress an ALL-NULL series (e.g. twitch likes, which the
        // scraper never measures). An all-null series must render absent, not as
        // a flat y=0 line implying daily zero measurements.
        .filter((s) => s.points.some((p) => p != null))
    : [];

  // Comments for this post. The comments table can hold multiple captures of the
  // same comment (UNIQUE is on captured_at); collapse to the latest capture per
  // external_comment_id so a re-scrape doesn't duplicate the thread. Like counts
  // come from the raw payload (no dedicated column).
  //
  // Cap at 200 rows to avoid synchronous DOM storms (posts with 800+ comments
  // caused ~4,200 DOM nodes on a single navigation). A separate COUNT gives the
  // true total so the view can show "showing top 200 of N captured".
  const totalCommentsCaptured = db.prepare(`
    SELECT COUNT(DISTINCT external_comment_id) AS n
      FROM comments
     WHERE post_id = ?
  `).get(postId).n;

  // CMT-02: sort mode chosen IN SQL, before the LIMIT 200, so 'top' ranks the
  // FULL captured comment set by like count (not just the 200 newest). 'newest'
  // keeps the original ORDER BY (byte-identical to pre-CMT-02 behavior).
  const commentSort = opts.commentSort === 'top' ? 'top' : 'newest';
  const commentOrderSql = commentSort === 'top'
    ? `${_COMMENT_LIKES_SQL} DESC, c.posted_at DESC NULLS LAST, c.captured_at DESC`
    : 'c.posted_at DESC NULLS LAST, c.captured_at DESC';

  const commentRows = db.prepare(`
    SELECT c.author_name, c.text, c.posted_at, c.payload_json
      FROM comments c
      JOIN (
        SELECT external_comment_id, MAX(captured_at) AS c
          FROM comments
         WHERE post_id = ?
         GROUP BY external_comment_id
      ) m ON m.external_comment_id = c.external_comment_id AND m.c = c.captured_at
     WHERE c.post_id = ?
     ORDER BY ${commentOrderSql}
     LIMIT 200
  `).all(postId, postId);

  const comments = commentRows.map((r) => ({
    author: r.author_name || null,
    text: r.text || '',
    likedCount: _commentLikes(r.payload_json),
    publishedAt: r.posted_at || null,
  }));

  const postVm = {
    id: post.id,
    platform: post.platform_key,
    basePlatform: post.base_platform,
    externalPostId: post.external_post_id,
    caption: _caption(post),
    postType: post.post_type || null,
    coverUrl: post.cover_url || null,
    // Metric provenance stamped by src/utils/normalize.js ('graph' for
    // Graph-API-overlaid FB posts, 'api' for TikTok Display-API posts).
    engagementSource: post.engagement_source || null,
    // json_extract returns objects as JSON text — parse so the VM carries the
    // { like, love, ... } object comment-intel's reaction ladder expects.
    reactions: _parseJsonObject(post.reactions),
    publishedAt: post.published_at || null,
    url: post.url || null,
    latest,
  };

  // Spotify-only, additive enrichment: surface the matched imported release's
  // latest streams/saves/playlist-adds (+ captured_at) alongside the scraped
  // metrics. Matched on the RAW caption (track title), not the display caption,
  // so "Untitled post" fallback never participates. Non-spotify posts keep their
  // existing VM shape unchanged (no release* fields).
  if (post.base_platform === 'spotify') {
    const enrich = _spotifyReleaseEnrichment(db, accountId, post.caption);
    postVm.releaseStreams      = enrich.releaseStreams;
    postVm.releaseSaves        = enrich.releaseSaves;
    postVm.releasePlaylistAdds = enrich.releasePlaylistAdds;
    postVm.releaseCapturedAt   = enrich.releaseCapturedAt;
  }

  return {
    post: postVm,
    chart: { xLabels, series, hasData },
    comments,
    totalCommentsCaptured,
    captures,
    // 1.9 D Content Task 14: the newest non-skipped comment read for this post.
    commentRead: _commentRead(db, accountId, post),
  };
}

// One chart point through the measured-value gate its tile uses (views: the
// shape and `> 0` rule; shares/saves: the platform gate; likes: as stored).
function _measuredPoint(post, key, value) {
  if (key === 'views') return measuredViews({ ...post, views: value });
  if (key === 'shares') return measuredShares({ ...post, shares: _num(value) });
  if (key === 'saves') return measuredSaves({ ...post, saves: _num(value) });
  return _num(value);
}

function _hasTable(db, name) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  } catch (_) {
    return false;
  }
}

// 1.9 D Content Task 14: the newest non-skipped comment_capture_outcomes row
// (migration 061) for this post, matched on (account_id, platform_key,
// external_post_id) — the same key the comment mirror resolves posts by — and
// picked by the per-post newest rule of comments-view-read-model's
// _postOutcomes: newest by the instant the stored time stands for, a tie to the
// row written last (larger id). Read only; the table is held on this Mac.
//   reportedCount / readCount — as stored; NULL stays null (absent, not 0).
//   truncated — 1 → true, 0 → false, NULL → null (the collector said nothing).
//   reportedRounded — null: no column or source value records whether the
//     count came from a rounded label, so it is "not recorded", never a guess.
// null when the table is absent or the post has no non-skipped outcome.
function _commentRead(db, accountId, post) {
  if (!post || post.external_post_id == null || !_hasTable(db, 'comment_capture_outcomes')) return null;
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT id, captured_at, reported_count, read_count, skipped_reason, truncated
        FROM comment_capture_outcomes
       WHERE account_id = ? AND platform_key = ? AND external_post_id = ?
    `).all(accountId, post.platform_key, String(post.external_post_id));
  } catch (_) {
    return null;
  }
  const live = rows
    .filter((r) => !(r.skipped_reason != null && String(r.skipped_reason) !== ''))
    .map((r) => ({ ...r, _at: Date.parse(r.captured_at) }))
    .filter((r) => Number.isFinite(r._at))
    .sort((a, b) => (b._at - a._at) || (Number(b.id) - Number(a.id)));
  const r = live[0];
  if (!r) return null;
  return {
    reportedCount: _num(r.reported_count),
    readCount: _num(r.read_count),
    truncated: r.truncated == null ? null : Number(r.truncated) === 1,
    reportedRounded: null,
    at: r.captured_at,
  };
}

// json_extract returns nested objects as JSON text. Parse to a plain object,
// or null for anything absent/invalid/non-object (a malformed payload must
// never take down the whole post detail load).
function _parseJsonObject(text) {
  if (!text || typeof text !== 'string') return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Numeric coercion preserving a genuine 0; null/undefined stay null so the
// renderer can distinguish "no data" from "zero" (cf. discography's _num).
function _num(value) {
  return value != null ? Number(value) : null;
}

// Collapse a captured_at-ASC row list to ONE row per UTC calendar day, keeping
// the last capture of each day (cumulative metrics → latest value is the day's
// figure). Preserves chronological order (first-seen day order == ascending).
function _collapseToDaily(rows) {
  const byDay = new Map(); // 'YYYY-MM-DD' -> row (later same-day rows overwrite)
  for (const r of rows) {
    const day = String(r.captured_at || '').slice(0, 10);
    if (day) byDay.set(day, r);
  }
  return Array.from(byDay.values());
}

// ONE row per capture. The capture writer stores each capture twice, a few
// milliseconds apart, so rows that share a UTC hour ('YYYY-MM-DDTHH') are the
// same capture: the LAST row of the hour wins, and a field it left NULL is
// filled from an earlier row of the same hour (still the same capture) — a
// NULL never overwrites a read value, and nothing is invented (no ?? 0).
// Input must be captured_at ASC; output keeps that order. Pure.
const CAPTURE_FIELDS = Object.freeze(['views', 'likes', 'comments', 'shares', 'saves', 'engagement_rate']);
function _dedupeCapturesPerHour(rows) {
  const byHour = new Map();
  for (const r of rows || []) {
    const at = String((r && r.captured_at) || '');
    if (at.length < 13) continue;
    const hour = at.slice(0, 13);
    const prev = byHour.get(hour);
    if (!prev) { byHour.set(hour, { ...r }); continue; }
    const next = { ...r };
    for (const k of CAPTURE_FIELDS) if (next[k] == null && prev[k] != null) next[k] = prev[k];
    byHour.set(hour, next);
  }
  return Array.from(byHour.values());
}

module.exports = {
  loadPostDetail,
  _dedupeCapturesPerHour,
  EMPTY,
  CHART_SERIES_KEYS,
  // Back-compat re-export ONLY. The sets now live in ./_metric-capability
  // (HARD-019) — import them from there in new code; these two names stay so
  // existing consumers keep resolving.
  PLATFORMS_NO_SHARES,
  PLATFORMS_NO_SAVES,
};
