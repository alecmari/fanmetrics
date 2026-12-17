-- Migration 049: account-scoped comment dedup.
--   Closes the ST-15 half of the ST-14/ST-15 UNIQUE-key-shape pair on top of
--   037's post-scoped dedup key.
--
-- ST-15: the 037 UNIQUE (platform_key, external_comment_id, external_post_id)
-- carried no account scope at all. Two accounts capturing under the same
-- platform_key whose comments happened to collide on
-- (external_comment_id, external_post_id) would silently UPDATE each other's
-- row via the ON CONFLICT path — the second account's capture reports
-- "skipped" and never gets a row of its own. Fix: add account_id to the key.
--
-- ST-14 (the sibling half of the same finding pair) does NOT need a schema
-- change: it was the key's post-reference component (external_post_id)
-- flipping identity depending on whether the post had resolved yet at
-- capture time. Verified against a read-only copy of the live workspace DB
-- before authoring this migration: 100% of live comment rows (13,850/13,850)
-- already have post_id resolved AND external_post_id = CAST(post_id AS TEXT)
-- — i.e. every row already sits on the "resolved" side of the key, and the
-- unresolved branch has never produced a surviving row here (matches the
-- 1.0.2 register's own zero-claim). So the write model keeps preferring the
-- resolved-rowid identity (unchanged for every existing row) and instead
-- closes the flip structurally: `write-models/comments.js` now (a) adds
-- post_id to the upsert's DO UPDATE list, and (b) self-heals in place —
-- immediately before the upsert, when a capture resolves postId for a
-- comment a PRIOR capture wrote under the unresolved key, it migrates that
-- existing row's external_post_id (and post_id) onto the resolved key first,
-- so the following ON CONFLICT updates the migrated row instead of minting a
-- duplicate. No existing row's identity needs touching for that fix, so this
-- migration carries no ST-14 data change — only the ST-15 account scope.
--
-- ADDITIVE-IN-SPIRIT / NON-DESTRUCTIVE: this migration changes no column
-- values at all — every row's account_id, platform_key, external_comment_id,
-- external_post_id, post_id, likes, replies, etc. carry straight across
-- unchanged. The narrower key only removes EXACT duplicates that would now
-- collide under the new (account_id, platform_key, external_comment_id,
-- external_post_id) key — the live collision check for this (grouping by the
-- OLD unscoped key and looking for >1 distinct account_id) came back empty,
-- so this is expected to be a pure schema tightening with zero rows collapsed
-- on this workspace; the ROW_NUMBER guard below is defensive, not remedial.
--
-- SAME REBUILD SHAPE AS 037 (SQLite cannot add a column to, or drop, a
-- table-level UNIQUE constraint in place): rename the existing table aside,
-- CREATE TABLE comments with the FINAL name (the only declared CREATE TABLE,
-- so migrate.js's post-apply table-materialization assertion is satisfied),
-- copy across, drop the old table, recreate the read indexes. CRASH-SAFE: the
-- whole file runs inside one BEGIN/COMMIT (migrate.js) — a failure at any
-- step rolls back the RENAME too, restoring the original table; it re-runs
-- next launch.

-- 1. Move the existing table aside (indexes follow it; dropped in step 4).
ALTER TABLE comments RENAME TO comments_old;

-- 2. Create the rebuilt table with the FINAL name + account-scoped key.
--    Same columns/FKs/CASCADE as 037, PLUS likes/replies (added later by
--    038's ALTER TABLE — a rebuild must carry every column the live table
--    actually has today, not just the set 037 originally declared, or the
--    typed likes/replies promotion silently reverts to payload_json-only).
--    Only the UNIQUE constraint itself changes here.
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
  likes               INTEGER,
  replies             INTEGER,
  payload_json        TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, platform_key, external_comment_id, external_post_id)
);

-- 3. Copy every column straight across, collapsing only EXACT duplicates
--    that would collide under the NEW (account-scoped) key: keep the LATEST
--    capture of each distinct comment. No value is recomputed or guessed —
--    unlike 037's rebuild, this migration does not change what
--    external_post_id means, only what it is deduplicated against.
INSERT INTO comments
  (id, account_id, platform_key, base_platform, post_id, external_comment_id,
   external_post_id, author_name, text, posted_at, captured_at, likes, replies, payload_json)
SELECT id, account_id, platform_key, base_platform, post_id, external_comment_id,
       external_post_id, author_name, text, posted_at, captured_at, likes, replies, payload_json
FROM (
  SELECT *, ROW_NUMBER() OVER (
    PARTITION BY account_id, platform_key, external_comment_id, external_post_id
    ORDER BY captured_at DESC, id DESC
  ) AS _rn
  FROM comments_old
)
WHERE _rn = 1;

-- 4. Drop the old table (and its now-detached indexes), freeing the index names.
DROP TABLE comments_old;

-- 5. Recreate the read indexes on the rebuilt table (same set 037 recreated),
--    PLUS idx_comments_post_ext_id: created by 026 for post-detail's comment
--    load (joins/dedups on (post_id, external_comment_id)), silently dropped
--    by 037's table rebuild and never recreated by 038-048. Restored here
--    verbatim from 026's definition so post-detail stops falling back to a
--    temp B-TREE over the full comments table.
CREATE INDEX IF NOT EXISTS idx_comments_account_captured
  ON comments (account_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_post_captured
  ON comments (post_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_post_ext_id
  ON comments (post_id, external_comment_id);
