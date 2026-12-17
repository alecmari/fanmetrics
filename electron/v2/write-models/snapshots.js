'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { toDateKey } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');
const { getBasePlatform } = require('../db/helpers/platform');

// DB-AUDIT §3 C7 (migration 039): same-day rank-aware overwrite guard.
//
// choosePreferredEntry() in electron/store/shared/analytics-entry.js already
// ranks a SINGLE incoming scrape against the entry already stored in the JSON
// store for that account/platform on THAT SAME CALL — but daily_snapshots is a
// separate SQLite mirror keyed by (account_id, platform_key, snapshot_date),
// and its ON CONFLICT DO UPDATE path used to overwrite followers/followers_source
// unconditionally on every mirror call for the same day. C7 caught 2 confirmed
// live clobbers: an og_likes (rank 2) value of 13650/13614 overwritten by a
// same-day rounded (rank 1) scrape. This guard makes the SQL mirror honor the
// exact same rank ordering choosePreferredEntry already enforces, so a lower-
// precision same-day capture can never regress a higher-precision one that
// already landed in this row.
//
// RANKS (mirrors SOURCE_RANK in electron/store/shared/analytics-entry.js —
// DO NOT reorder independently of that file; see the header comment there for
// why og_likes sits between manual and rounded):
//   graph/exact = 4, manual = 3, og_likes = 2, rounded = 1, unknown/absent = 0
//
// SCOPE: this CASE comparison only ever fires on the UPDATE branch of the
// ON CONFLICT, i.e. only for a SECOND write to the SAME (account, platform,
// day) row. A new day is always a plain INSERT (no conflict), so cross-day
// lower-precision captures are NEVER blocked by this guard — they are new
// observations and land exactly as today; the integrity checker (DB-AUDIT §3)
// is what flags a precision regression across days, not this guard.
//
// followers_source is compared via a CASE rank lookup (matching this file's
// existing plain-SQL style, no pre-read required); followers/followers_source
// only take the incoming value when the incoming rank is >= the stored rank —
// "equal rank overwrites" so the latest same-tier scrape still wins (matches
// choosePreferredEntry's own tie-break toward the freshest entry within a
// tier). Every other column continues to update unconditionally, unchanged
// from pre-039 behavior.
const FOLLOWERS_SOURCE_RANK_CASE = (col) => `
  CASE ${col}
    WHEN 'graph'   THEN 4
    WHEN 'exact'   THEN 4
    WHEN 'manual'  THEN 3
    WHEN 'og_likes' THEN 2
    WHEN 'rounded' THEN 1
    ELSE 0
  END`;

/**
 * Upsert a daily_snapshots row.
 * snapshot is the preferred entry (output of choosePreferredEntry, not raw incoming).
 * snapshot_date uses toDateKey (local time) to match _localDateKey in the JSON store.
 *
 * DB-AUDIT F10 (migration 038): followers_source is stamped from the SAME value
 * already carried on the preferred entry's payload (snapshot.followers_source),
 * so the typed column and payload_json never disagree. This does NOT change or
 * re-rank provenance — choosePreferredEntry() in
 * electron/store/shared/analytics-entry.js already chose this value before it
 * reached here (SOURCE_RANK: graph/exact > manual > og_likes > rounded > unknown);
 * we only persist it. Missing/legacy snapshots (no followers_source on the entry)
 * write NULL, same as every row before this migration — read models must still
 * treat NULL as "no badge", not as 'unknown' (038's backfill maps NULL legacy
 * payload rows to the literal string 'unknown' one time; going forward, a
 * snapshot that genuinely has no source stays NULL here rather than being
 * coerced).
 *
 * DB-AUDIT §3 C7 (migration 039): on the SAME-DAY conflict path, followers and
 * followers_source only overwrite when the incoming rank is >= the stored
 * row's rank (see FOLLOWERS_SOURCE_RANK_CASE above). This guards SAME-DAY
 * refinements only — a brand-new day is always a fresh INSERT, never a
 * conflict, so cross-day lower-precision captures are unaffected and still
 * land as new observations.
 */
//
// D21 (2026-09-27 optimize-16 held-writes, owner-approved): `insertOnly` is an
// OPT-IN flag used ONLY by the boot importer (import/import-analytics.js). With
// it, an already-stored (account, platform, day) row is left exactly as it is
// (ON CONFLICT DO NOTHING) — the legacy JSON copy can add a missing day but can
// never overwrite one. The live capture mirror never passes it, so its
// same-day refinement behaviour (including the 039 rank guard) is unchanged.
function upsertDailySnapshot({ accountId, platformKey, basePlatform, snapshotDate, scrapedAt, snapshot, insertOnly = false }) {
  const db = getDbSafe();
  if (!db) return null;
  const base = basePlatform || getBasePlatform(platformKey);
  const date = snapshotDate || toDateKey(new Date(scrapedAt));
  if (insertOnly) {
    const res = db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, following, total_posts, monthly_listeners, listeners,
       engagement_rate, avg_likes, avg_comments, avg_views, recent_posts_sampled,
       followers_source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, snapshot_date) DO NOTHING
    `).run(...snapshotBindings(accountId, platformKey, base, date, scrapedAt, snapshot));
    return { ok: true, inserted: Number(res && res.changes) > 0 };
  }
  db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, following, total_posts, monthly_listeners, listeners,
       engagement_rate, avg_likes, avg_comments, avg_views, recent_posts_sampled,
       followers_source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, snapshot_date) DO UPDATE SET
      scraped_at           = excluded.scraped_at,
      followers            = CASE
        WHEN ${FOLLOWERS_SOURCE_RANK_CASE('excluded.followers_source')}
             >= ${FOLLOWERS_SOURCE_RANK_CASE('daily_snapshots.followers_source')}
        THEN excluded.followers
        ELSE daily_snapshots.followers
      END,
      following            = excluded.following,
      total_posts          = excluded.total_posts,
      monthly_listeners    = excluded.monthly_listeners,
      listeners            = excluded.listeners,
      engagement_rate      = excluded.engagement_rate,
      avg_likes            = excluded.avg_likes,
      avg_comments         = excluded.avg_comments,
      avg_views            = excluded.avg_views,
      recent_posts_sampled = excluded.recent_posts_sampled,
      followers_source     = CASE
        WHEN ${FOLLOWERS_SOURCE_RANK_CASE('excluded.followers_source')}
             >= ${FOLLOWERS_SOURCE_RANK_CASE('daily_snapshots.followers_source')}
        THEN excluded.followers_source
        ELSE daily_snapshots.followers_source
      END,
      payload_json         = excluded.payload_json
  `).run(...snapshotBindings(accountId, platformKey, base, date, scrapedAt, snapshot));
  return { ok: true };
}

function snapshotBindings(accountId, platformKey, base, date, scrapedAt, snapshot) {
  return [
    accountId, platformKey, base, date, scrapedAt,
    snapshot.followers ?? null,
    snapshot.following ?? null,
    snapshot.total_posts ?? null,
    snapshot.monthly_listeners ?? null,
    snapshot.listeners ?? null,
    snapshot.engagement_rate ?? null,
    snapshot.avg_likes_recent ?? snapshot.avg_likes ?? null,
    snapshot.avg_comments_recent ?? snapshot.avg_comments ?? null,
    snapshot.avg_views_recent ?? snapshot.avg_views ?? null,
    snapshot.recent_posts_sampled ?? (Array.isArray(snapshot.recent_posts) ? snapshot.recent_posts.length : null),
    (typeof snapshot.followers_source === 'string' && snapshot.followers_source) ? snapshot.followers_source : null,
    jsonStringify(snapshot),
  ];
}

module.exports = { upsertDailySnapshot };
