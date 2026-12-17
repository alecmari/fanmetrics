-- Migration 055: post_group_overrides — stored manual corrections to how posts
-- group into cross-platform "creatives".
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — no transaction control here). Table and index use IF NOT EXISTS
-- as belt-and-suspenders, matching 001-054. Touches no existing table.
--
-- THE FEATURE THIS ENABLES
--   Content > Posts groups placements into one creative by normalized caption
--   only. That merges the same caption reposted months apart and misses caption
--   variants across platforms. This table stores the owner's corrections: every
--   live row pins ONE post to a group. A shared group_id (e.g.
--   'mg-2026-08-25-sheet-music') joins posts; 'solo:<posts.id>' forces a post to
--   stand alone. Posts with no live row keep the automatic caption grouping. The
--   group/ungroup UI and similarity suggestions are later units; both write here.
--
-- KEY DECISIONS
--   * post_id INTEGER NOT NULL -> posts(id) ON DELETE CASCADE, UNIQUE(post_id).
--     posts.id is the stable identity: every ingest path funnels through
--     write-models/posts.js upsertPost, which UPSERTs on
--     UNIQUE(account_id, platform_key, external_post_id) without touching id, and
--     the Facebook id-flip merge UPDATEs the surviving row in place (its
--     external_post_id changes; its id does not). So posts.id is STRICTLY more
--     stable than the external-id triple. The paths that remove a posts row are
--     the hard purges in write-models/accounts.js (purgePlatformData,
--     purgeAccountData) and scripts/cleanup-fb-junk-posts.mjs (applyMutations:
--     near-dup losers and junk artifacts). CASCADE removes the override with the
--     post, which also prevents a reused rowid (posts has no AUTOINCREMENT and
--     live ids are dense) from inheriting a stale override. CASCADE only fires
--     on a connection with PRAGMA foreign_keys = ON, so the cleanup script turns
--     the pragma on, asserts it, AND deletes the override explicitly before each
--     post delete; any future out-of-app delete path must do the same.
--   * LATENT RISK (i): a future migration that REBUILDS posts (rename to
--     posts_old, copy rows, drop posts_old) runs inside the runner's BEGIN, where
--     PRAGMA foreign_keys = OFF is a no-op. Dropping the old table then
--     cascade-deletes EVERY override. Any such rebuild must copy
--     post_group_overrides aside first and restore it after, verifying counts.
--   * LATENT RISK (ii): purgeAccountData deletes an artist's posts, and CASCADE
--     removes their overrides PERMANENTLY. Overrides are SQLite-native with no
--     JSON copy, so only a database backup (backups/ pre-migration VACUUM INTO
--     copies, or a data-fix backup) or a workspace export can restore them.
--   * account_id -> accounts(id) ON DELETE CASCADE. Denormalized so "live
--     overrides for an account" never has to join posts, and so a cross-tenant
--     write is checkable. The write-model verifies it equals posts.account_id.
--   * One row per post (UNIQUE(post_id)), live or undone. Undo is non-destructive
--     (undone_at set, row kept for audit); re-assigning revives the same row, so
--     the UNIQUE key can never collide on a re-link (post_release_links pattern).
--   * source TEXT NOT NULL DEFAULT 'manual' and group_id carry NO CHECK
--     constraint on purpose: SQLite cannot alter a CHECK without a table rebuild,
--     and 'suggestion-accepted' etc. are expected. The write-model validates the
--     enum and the group_id charset ([a-z0-9:_-], <= 120 chars, 'solo:' reserved).
--   * rules_version INTEGER nullable: the grouping-rules generation a suggestion
--     was produced under; NULL for plain manual edits.
--   * Partial index on (account_id, group_id) WHERE undone_at IS NULL serves the
--     only hot read: live overrides for one account. UNIQUE(post_id) supplies the
--     per-post lookup index.
--   * LOCAL-ONLY. No sync columns. The sync outbox is fail-closed
--     (electron/v2/sync/never-publish.js PUBLISHABLE_TABLES = ['observations']),
--     so this table can never enter a sync envelope.

CREATE TABLE IF NOT EXISTS post_group_overrides (
  id             INTEGER PRIMARY KEY,
  account_id     TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  post_id        INTEGER NOT NULL REFERENCES posts(id)    ON DELETE CASCADE,
  group_id       TEXT    NOT NULL,
  source         TEXT    NOT NULL DEFAULT 'manual',
  reason         TEXT,
  rules_version  INTEGER,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL,
  undone_at      TEXT,
  payload_json   TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (post_id)
);

CREATE INDEX IF NOT EXISTS idx_post_group_overrides_account_live
  ON post_group_overrides (account_id, group_id)
  WHERE undone_at IS NULL;
