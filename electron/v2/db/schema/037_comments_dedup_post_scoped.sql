-- Migration 037: post-scoped, capture-independent comment dedup.
--   Closes DEEP-006 (same comment id across two snapshots → ONE row) and the
--   DEEP-007 half (two DIFFERENT posts that share a comment id → BOTH kept).
--
-- ADDITIVE-IN-SPIRIT / NON-DESTRUCTIVE: the only rows removed are REDUNDANT
-- DUPLICATES — the exact same comment (same platform_key + external_comment_id +
-- post) re-captured under a different captured_at. The dossier measured this at
-- ~21.9x duplication of the SAME ~12k comments. We keep the LATEST capture of
-- each distinct comment; no distinct comment is lost.
--
-- WHY a table rebuild: the old UNIQUE(platform_key, external_comment_id,
-- captured_at) puts captured_at IN the key, so the same comment re-captured each
-- day lands as a new row (DEEP-006). Worse, it FORBIDS two genuinely different
-- comments on two different posts that share an external id within one snapshot
-- (DEEP-007). SQLite cannot drop a table-level UNIQUE in place, so we rebuild.
--
-- THE TRAP we avoid: migrate.js asserts every `CREATE TABLE <name>` materializes
-- after apply. A "create temp + RENAME to comments" rebuild leaves the temp name
-- gone → validation throws → migration bricks. So we instead RENAME the old table
-- out of the way (an ALTER, not a CREATE) and `CREATE TABLE comments` with the
-- FINAL name — the only declared table, and it exists after apply.
--
-- CRASH-SAFE: the whole file runs inside one BEGIN/COMMIT (migrate.js). A failure
-- at any step rolls back the RENAME too, restoring the original table; it re-runs
-- next launch. node:sqlite DDL + DML are transactional.
--
-- The new key is (platform_key, external_comment_id, external_post_id) where
-- external_post_id is the comment's post reference: the resolved post rowid when
-- known, else the scraper's post wrapper id, else '' (NOT NULL so SQLite dedups
-- it — NULLs would be treated as distinct and defeat the dedup). The write model
-- (write-models/comments.js) populates it identically and upserts ON CONFLICT of
-- this key with DO NOTHING (idempotent, keep-first within a key).

-- 1. Move the existing table aside (indexes follow it; dropped in step 4).
ALTER TABLE comments RENAME TO comments_old;

-- 2. Create the rebuilt table with the FINAL name + new key + the new column.
--    Same columns/FKs/CASCADE as 001_init.sql, plus external_post_id.
CREATE TABLE comments (
  id                  INTEGER PRIMARY KEY,
  account_id          TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key        TEXT    NOT NULL,
  base_platform       TEXT    NOT NULL,
  post_id             INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  external_comment_id TEXT    NOT NULL,
  external_post_id    TEXT    NOT NULL DEFAULT '',
  author_name         TEXT,
  text                TEXT,
  posted_at           TEXT,
  captured_at         TEXT    NOT NULL,
  payload_json        TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (platform_key, external_comment_id, external_post_id)
);

-- 3. Copy, collapsing redundant duplicates: keep the LATEST capture of each
--    distinct comment (by the new key). external_post_id backfills from the
--    existing resolved post_id (stable across the upgrade); rows with no linked
--    post collapse under '' — matching the write model's fallback exactly.
INSERT INTO comments
  (id, account_id, platform_key, base_platform, post_id, external_comment_id,
   external_post_id, author_name, text, posted_at, captured_at, payload_json)
SELECT id, account_id, platform_key, base_platform, post_id, external_comment_id,
       COALESCE(CAST(post_id AS TEXT), ''), author_name, text, posted_at, captured_at, payload_json
FROM (
  SELECT *, ROW_NUMBER() OVER (
    PARTITION BY platform_key, external_comment_id, COALESCE(CAST(post_id AS TEXT), '')
    ORDER BY captured_at DESC, id DESC
  ) AS _rn
  FROM comments_old
)
WHERE _rn = 1;

-- 4. Drop the old table (and its now-detached indexes), freeing the index names.
DROP TABLE comments_old;

-- 5. Recreate the read indexes on the rebuilt table.
CREATE INDEX IF NOT EXISTS idx_comments_account_captured
  ON comments (account_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_post_captured
  ON comments (post_id, captured_at DESC);
