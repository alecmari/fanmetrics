'use strict';

// attribution-read-model.js — Attribution v1 reads (migration 028).
//
// Pure reads — no mutation. ARTIST-LEVEL (account_id), never persona-scoped, per
// ATTRIBUTION-SPEC.md. Three exports:
//   - getLinkedPostsForRelease(accountId, releaseId) — the linked-post list for
//     the release-detail attribution section (§5.3), newest first.
//   - getPromoOverlay(accountId, releaseId, { windowStart, windowEnd }) — post
//     dots for the Promo Timeline (§5.2), shaped as { xFrac, label, postId,
//     caption } ready for the view's overlayMilestones() mapper. Auto-clusters
//     when more than CLUSTER_THRESHOLD posts land in the SAME calendar week
//     (spec §13 Q1 recommendation: "cluster above ~6 in-window posts").
//   - getAttributionReadout(accountId, releaseId) — the D12 gate + the 30-day
//     stream-lift readout (reuses the shared stream-lift.js join, never a
//     re-derived number). gatePassed=false → the caller renders the honest
//     "not enough data yet" copy instead of the timeline/readout.
//   - getPromoPillsForPosts(accountId, postIds) — a lightweight postId→pill map
//     for the Posts-list surface (§5.1), so the posts read model / adapter can
//     decorate rows without a per-row query.
//
// Synchronous, parameterized SQL only (node:sqlite). Every export returns an
// honest empty shape on a missing DB/account/release rather than throwing.

const { tryDb } = require('../db/helpers/db-safe');
const { computeStreamLift } = require('./stream-lift');

// D12 gate (ATTRIBUTION-SPEC.md §4.1 / BUILD-PLAN-FABLE.md §2): ≥3 linked posts
// AND ≥4 release_metric_points rows for the release. Both counts are per-release,
// never global.
const GATE_MIN_POSTS = 3;
const GATE_MIN_CAPTURES = 4;

// Promo Timeline dot clustering threshold (spec §13 Q1): cluster same-week posts
// once a release has more than ~6 in-window linked posts total.
const CLUSTER_THRESHOLD = 6;

function _emptyLinkedPosts() {
  return [];
}

/**
 * getLinkedPostsForRelease(accountId, releaseId) →
 *   Array<{ id, postId, caption, publishedAt, platformKey, basePlatform,
 *           matchType, confidence, marker, linkedAt }>
 * LIVE links only (undone_at IS NULL), newest-linked first. Honest empty array
 * on a missing DB/account/release id — never throws.
 */
function getLinkedPostsForRelease(accountId, releaseId) {
  const db = tryDb();
  if (!db || !accountId || !releaseId) return _emptyLinkedPosts();

  let rows;
  try {
    rows = db.prepare(`
      SELECT l.id, l.post_id, l.match_type, l.confidence, l.marker, l.linked_at,
             p.caption, p.published_at, p.platform_key, p.base_platform
        FROM post_release_links l
        JOIN posts p ON p.id = l.post_id
       WHERE l.account_id = ?
         AND l.release_id = ?
         AND l.undone_at IS NULL
       ORDER BY l.linked_at DESC
    `).all(accountId, releaseId);
  } catch (_) {
    return _emptyLinkedPosts();
  }

  return rows.map((r) => ({
    id: r.id,
    postId: r.post_id,
    caption: r.caption || null,
    publishedAt: r.published_at || null,
    platformKey: r.platform_key,
    basePlatform: r.base_platform,
    matchType: r.match_type,
    confidence: r.confidence,
    marker: r.marker,
    linkedAt: r.linked_at,
  }));
}

// ISO date → the Monday of its calendar week (UTC), as 'YYYY-MM-DD'. Used to
// bucket posts for the same-week clustering rule. Returns null for an
// unparseable date.
function _isoWeekStart(dateStr) {
  if (!dateStr) return null;
  const d = new Date(String(dateStr).length <= 10 ? `${dateStr}T00:00:00Z` : dateStr);
  if (Number.isNaN(d.getTime())) return null;
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diff = (day === 0 ? -6 : 1) - day; // shift back to Monday
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

/**
 * getPromoOverlay(accountId, releaseId, { windowStart, windowEnd }) →
 *   Array<{ xFrac, label, postId, caption, count }>
 *
 * Shapes LIVE linked posts into overlay dots for the release-detail chart
 * (release-detail/view.js renderOverlayLayer / overlayMilestones expect
 * { xFrac, label }). windowStart/windowEnd bound the chart's plotted date range
 * (UTC 'YYYY-MM-DD'); a post outside the window is dropped (it wouldn't have an
 * x position on the visible curve). When more than CLUSTER_THRESHOLD posts fall
 * in the window, posts sharing the same ISO week are merged into ONE dot whose
 * label is a count badge ("●3") per spec §13 Q1; below the threshold every post
 * gets its own dot (label '●').
 *
 * Honest empty array when there's no window, no linked posts, or no publishable
 * dates (a post with a null published_at can't be placed on the timeline and is
 * silently skipped — never plotted at a fabricated position).
 */
function getPromoOverlay(accountId, releaseId, { windowStart, windowEnd } = {}) {
  const linked = getLinkedPostsForRelease(accountId, releaseId);
  if (!linked.length || !windowStart || !windowEnd) return [];

  const startMs = new Date(`${windowStart}T00:00:00Z`).getTime();
  const endMs = new Date(`${windowEnd}T23:59:59Z`).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
  const span = endMs - startMs;

  const inWindow = linked
    .map((l) => {
      const t = l.publishedAt ? new Date(l.publishedAt).getTime() : NaN;
      return Number.isFinite(t) ? { ...l, t } : null;
    })
    .filter((l) => l && l.t >= startMs && l.t <= endMs);

  if (!inWindow.length) return [];

  const shouldCluster = inWindow.length > CLUSTER_THRESHOLD;
  if (!shouldCluster) {
    return inWindow.map((l) => ({
      xFrac: Math.max(0, Math.min(1, (l.t - startMs) / span)),
      label: '●',
      postId: l.postId,
      caption: l.caption,
      count: 1,
    }));
  }

  // Cluster by ISO week (Monday start). Each bucket collapses to a single dot
  // positioned at the mean xFrac of its members, labeled with a count badge.
  const buckets = new Map();
  for (const l of inWindow) {
    const wk = _isoWeekStart(l.publishedAt) || String(l.t);
    if (!buckets.has(wk)) buckets.set(wk, []);
    buckets.get(wk).push(l);
  }

  const out = [];
  for (const members of buckets.values()) {
    const avgFrac = members.reduce((s, m) => s + (m.t - startMs) / span, 0) / members.length;
    const clamped = Math.max(0, Math.min(1, avgFrac));
    out.push({
      xFrac: clamped,
      label: members.length > 1 ? `●${members.length}` : '●',
      postId: members[0].postId,
      caption: members.length > 1 ? `${members.length} promo posts this week` : members[0].caption,
      count: members.length,
    });
  }
  // Stable left-to-right order.
  out.sort((a, b) => a.xFrac - b.xFrac);
  return out;
}

function _emptyReadout(releaseId, postCount, captureCount) {
  return {
    releaseId,
    gatePassed: false,
    postCount,
    captureCount,
    minPosts: GATE_MIN_POSTS,
    minCaptures: GATE_MIN_CAPTURES,
    pre30: null,
    post30: null,
    pctDelta: null,
    windowStart: null,
    windowEnd: null,
  };
}

/**
 * getAttributionReadout(accountId, releaseId) →
 *   { releaseId, gatePassed, postCount, captureCount, minPosts, minCaptures,
 *     pre30, post30, pctDelta, windowStart, windowEnd }
 *
 * D12 gate (ATTRIBUTION-SPEC.md §4.1): gatePassed requires BOTH
 *   - ≥3 LIVE linked posts for this release, AND
 *   - ≥4 release_metric_points rows for this release (any platform, any metric —
 *     "captures" is defined per-release, never global scrape_runs).
 * Below the gate the lift fields are null (honest — the caller renders the
 * "not enough data yet" copy, never a fabricated readout).
 *
 * Above the gate, the lift itself comes from the SHARED stream-lift.js join
 * (computeStreamLift) — the SAME 30-day pre/post window Campaign and Pitch-ROI
 * consume. pre30/post30 here are the totalLift's first/last cumulative readings
 * are NOT re-derived; instead pctDelta is computed from the per-platform lift
 * sum against the FIRST-reading baseline sum, so the "X% higher" sentence never
 * disagrees with the shared totalLift number. hasData:false on the lift (e.g. a
 * release with <2 in-window points per platform) still passes the D12 gate
 * (which is about POST/CAPTURE counts, not lift computability) but pctDelta
 * stays null — the copy then reads the honest "correlation, not causation"
 * framing without a percentage.
 */
function getAttributionReadout(accountId, releaseId) {
  const db = tryDb();
  if (!db || !accountId || !releaseId) return _emptyReadout(releaseId || null, 0, 0);

  let postCount = 0;
  let captureCount = 0;
  try {
    postCount = db.prepare(
      `SELECT COUNT(*) AS c FROM post_release_links WHERE release_id = ? AND undone_at IS NULL`
    ).get(releaseId).c;
    captureCount = db.prepare(
      `SELECT COUNT(*) AS c FROM release_metric_points WHERE release_id = ?`
    ).get(releaseId).c;
  } catch (_) {
    return _emptyReadout(releaseId, 0, 0);
  }

  const gatePassed = postCount >= GATE_MIN_POSTS && captureCount >= GATE_MIN_CAPTURES;
  if (!gatePassed) return _emptyReadout(releaseId, postCount, captureCount);

  const lift = computeStreamLift(accountId, releaseId, { db });

  let pctDelta = null;
  let pre30 = null;
  let post30 = null;
  if (lift.hasData && Array.isArray(lift.byPlatform) && lift.byPlatform.length) {
    // Sum the per-platform "first" readings (baseline) and "last" readings
    // (post-window level) ONLY over platforms that produced a real lift
    // (points >= 2) — a single-reading platform can't contribute an honest
    // before/after pair. Never sum raw cumulative totals across platforms in a
    // way that double counts; this mirrors stream-lift.js's per-platform diff.
    const withLift = lift.byPlatform.filter((p) => p.lift != null);
    if (withLift.length) {
      pre30 = withLift.reduce((s, p) => s + Number(p.first), 0);
      post30 = withLift.reduce((s, p) => s + Number(p.last), 0);
      if (pre30 > 0) {
        pctDelta = Math.round(((post30 - pre30) / pre30) * 1000) / 10; // 1 decimal
      }
    }
  }

  return {
    releaseId,
    gatePassed: true,
    postCount,
    captureCount,
    minPosts: GATE_MIN_POSTS,
    minCaptures: GATE_MIN_CAPTURES,
    pre30,
    post30,
    pctDelta,
    windowStart: lift.windowStart,
    windowEnd: lift.windowEnd,
  };
}

/**
 * getPromoPillsForPosts(accountId, postIds) → Map<postId, { releaseId,
 *   releaseTitle, matchType }>
 *
 * Lightweight batch lookup for the Posts-list surface (§5.1): given a page of
 * post ids, returns the LIVE link (if any) + the release title so the adapter
 * can attach a promo-pill without a per-row query. A post with multiple live
 * links (promotes >1 release) surfaces its MOST RECENTLY linked one — the pill
 * is a hint, not an exhaustive list; the full set is visible on release-detail.
 * Returns an empty Map on a missing DB/account or an empty postIds array.
 */
function getPromoPillsForPosts(accountId, postIds) {
  const db = tryDb();
  const out = new Map();
  if (!db || !accountId || !Array.isArray(postIds) || !postIds.length) return out;

  const ids = postIds.filter((id) => Number.isInteger(id));
  if (!ids.length) return out;

  const placeholders = ids.map(() => '?').join(',');
  let rows;
  try {
    rows = db.prepare(`
      SELECT l.post_id, l.release_id, l.match_type, l.linked_at, r.title AS release_title
        FROM post_release_links l
        LEFT JOIN releases r ON r.id = l.release_id
       WHERE l.account_id = ?
         AND l.undone_at IS NULL
         AND l.post_id IN (${placeholders})
       ORDER BY l.linked_at DESC
    `).all(accountId, ...ids);
  } catch (_) {
    return out;
  }

  for (const r of rows) {
    if (out.has(r.post_id)) continue; // keep only the most-recently-linked row per post
    out.set(r.post_id, {
      releaseId: r.release_id,
      releaseTitle: r.release_title || null,
      matchType: r.match_type,
    });
  }
  return out;
}

module.exports = {
  getLinkedPostsForRelease,
  getPromoOverlay,
  getAttributionReadout,
  getPromoPillsForPosts,
  GATE_MIN_POSTS,
  GATE_MIN_CAPTURES,
  CLUSTER_THRESHOLD,
};
