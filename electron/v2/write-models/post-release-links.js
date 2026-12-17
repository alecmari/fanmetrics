'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');
const { scanPostsForMarker } = require('../read-models/_text-match');

// post-release-links.js — Attribution v1 write-model (migration 028).
//
// SQLite-native (no JSON source of truth). Scope is artist (account_id), NEVER
// persona-scoped — a post-to-release link is an artist-level fact. Callers
// serialize via withLock(LOCK_ATTRIBUTION(accountId)) from electron/shared/locks.js
// (the lock key mirrors LOCK_GOALS/LOCK_MILESTONES's per-account granularity).
//
// ATTRIBUTION-SPEC.md §2.2/§2.4 idempotency contract:
//   - linkPostToRelease is an UPSERT keyed on the UNIQUE(post_id, release_id):
//     a fresh pair INSERTs; an existing pair (live OR previously-undone) UPDATEs
//     undone_at back to NULL and refreshes match_type/confidence/linked_at/marker.
//     This is what makes the scanner (§3) safely re-runnable — re-scanning a post
//     that already has a LIVE exact link is a no-op write (same values back in).
//   - undoLink is non-destructive: it sets undone_at, never deletes the row (the
//     row survives for audit + so relink doesn't collide with UNIQUE a second time).
//   - relinkAfterUndo clears undone_at on an explicit user action. The scanner
//     itself must NEVER resurrect a user-dismissed link (§2.2's "not silently
//     resurrected" rule) — that's why the scanner in scanAndLinkExactMatches
//     below only touches rows that are missing entirely or already live, and
//     explicit relink is a separate, deliberate call.

/**
 * linkPostToRelease({ accountId, postId, releaseId, marker, matchType, confidence,
 *   payload, linkedAt }) → { ok, id, created } | null.
 *   null — SQLite unavailable or a required field is missing.
 *
 * Upserts on UNIQUE(post_id, release_id): a fresh pair inserts a new row; an
 * existing pair (live or undone) is refreshed and undone_at is cleared. This is
 * the single write path for exact auto-links, fuzzy-accepted links (v1.1), and
 * manual tags — callers pass matchType accordingly.
 *
 * @param {object} opts
 * @param {string}  opts.accountId          (required)
 * @param {number}  opts.postId             posts.id integer PK (required)
 * @param {string}  opts.releaseId          releases.id (required)
 * @param {string} [opts.marker]            configured marker snapshot; null for manual
 * @param {string} [opts.matchType='manual'] 'exact' | 'fuzzy' | 'manual'
 * @param {number} [opts.confidence]        defaults per matchType (1.0 exact/manual, 0.5 fuzzy)
 * @param {object} [opts.payload]           { source, comment_id, matched_text } — {} default
 * @param {string} [opts.linkedAt]          ISO-8601; nowIso() default
 */
function linkPostToRelease({
  accountId, postId, releaseId, marker = null, matchType = 'manual',
  confidence, payload = {}, linkedAt,
} = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !Number.isInteger(postId) || !releaseId) return null;

  const type = ['exact', 'fuzzy', 'manual'].includes(matchType) ? matchType : 'manual';
  const conf = Number.isFinite(confidence) ? confidence : (type === 'fuzzy' ? 0.5 : 1.0);
  const linked = linkedAt || nowIso();
  const markerVal = marker == null ? null : String(marker);

  db.prepare(`
    INSERT INTO post_release_links
      (account_id, post_id, release_id, marker, match_type, confidence, linked_at, undone_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
    ON CONFLICT(post_id, release_id) DO UPDATE SET
      undone_at    = NULL,
      match_type   = excluded.match_type,
      confidence   = excluded.confidence,
      linked_at    = excluded.linked_at,
      marker       = excluded.marker,
      payload_json = excluded.payload_json
  `).run(accountId, postId, releaseId, markerVal, type, conf, linked, jsonStringify(payload));

  const row = db.prepare(
    'SELECT id FROM post_release_links WHERE post_id = ? AND release_id = ?'
  ).get(postId, releaseId);

  return { ok: true, id: row ? row.id : null };
}

/**
 * undoLink({ accountId, id }) → { ok, undone } | null.
 *   null    — SQLite unavailable or id missing.
 *   undone: 1 if a live row was soft-deleted, 0 if it was missing/already undone
 *   (idempotent — matches deleteMilestone's removed-count convention).
 * Scoped by account_id so a cross-tenant id can never be undone.
 */
function undoLink({ accountId, id, undoneAt } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || id == null) return null;
  const ts = undoneAt || nowIso();
  const res = db.prepare(
    `UPDATE post_release_links SET undone_at = ? WHERE id = ? AND account_id = ? AND undone_at IS NULL`
  ).run(ts, id, accountId);
  return { ok: true, undone: res.changes };
}

/**
 * relinkAfterUndo({ accountId, id }) → { ok, relinked } | null.
 * Explicit user re-link of a previously-undone row: clears undone_at and
 * refreshes linked_at. Deliberately separate from the scanner (§2.2) so an
 * auto-rescan can never silently resurrect a link the user dismissed.
 */
function relinkAfterUndo({ accountId, id, linkedAt } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || id == null) return null;
  const ts = linkedAt || nowIso();
  const res = db.prepare(
    `UPDATE post_release_links SET undone_at = NULL, linked_at = ? WHERE id = ? AND account_id = ? AND undone_at IS NOT NULL`
  ).run(ts, id, accountId);
  return { ok: true, relinked: res.changes };
}

/**
 * scanAndLinkExactMatches({ accountId, releaseId, marker }) →
 *   { ok, linked, matches: [{ postId, id }] } | null.
 *   null — SQLite unavailable or a required field is missing.
 *
 * The write-side EXACT-match scanner (ATTRIBUTION-SPEC.md §3.2 / §3.5 triggers
 * 1+2): runs scanPostsForMarker (word-bounded, matchType 'exact') over the
 * account's captured posts, then upserts a live link for every match via
 * linkPostToRelease. Idempotent by construction — linkPostToRelease's UPSERT
 * means re-scanning a post that already carries a LIVE exact link for this
 * release is a no-op write (same values come back in), and a post the user
 * UNDID stays undone (linkPostToRelease would resurrect it, so this scanner
 * explicitly SKIPS any post that has an undone row for this pair — the §2.2
 * "not silently resurrected" rule). Fuzzy matching is NOT implemented here
 * (v1.1 per the spec's phase boundary) — matchType is always 'exact'.
 *
 * @param {object} opts
 * @param {string} opts.accountId
 * @param {string} opts.releaseId
 * @param {string} opts.marker   the configured natural marker, e.g. '#dreamcatcher'
 */
function scanAndLinkExactMatches({ accountId, releaseId, marker } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !releaseId || marker == null || String(marker).trim() === '') return null;

  const matches = scanPostsForMarker(db, accountId, marker, { releaseId, matchType: 'exact' });
  if (!matches.length) return { ok: true, linked: 0, matches: [] };

  // §2.2: never resurrect a link the user explicitly undid. Pre-fetch every
  // undone (post_id, release_id) row for this release so the scan can skip them.
  const undoneRows = db.prepare(
    `SELECT post_id FROM post_release_links WHERE release_id = ? AND undone_at IS NOT NULL`
  ).all(releaseId);
  const undonePostIds = new Set(undoneRows.map((r) => r.post_id));

  const linked = [];
  const linkedAt = nowIso();
  for (const m of matches) {
    if (undonePostIds.has(m.postId)) continue; // respect the user's prior undo
    const result = linkPostToRelease({
      accountId,
      postId: m.postId,
      releaseId,
      marker: String(marker),
      matchType: 'exact',
      confidence: 1.0,
      payload: { source: 'caption', matched_text: String(marker) },
      linkedAt,
    });
    if (result && result.ok) linked.push({ postId: m.postId, id: result.id });
  }

  return { ok: true, linked: linked.length, matches: linked };
}

module.exports = {
  linkPostToRelease,
  undoLink,
  relinkAfterUndo,
  scanAndLinkExactMatches,
};
