-- Migration 028: post_release_links — attribution links between posts and releases.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-027.
--
-- THE FEATURE THIS ENABLES
--   The Attribution engine (D9/D10): a post is linked to a release when its
--   caption contains the artist's configured natural marker (exact word-boundary
--   match) or a release title mention (fuzzy, requires review). Manual links are
--   also first-class. Undo is non-destructive: undone_at IS NOT NULL means the
--   link is soft-deleted and the post returns to the unlinked pool. The match
--   itself is performed by the shared engine in read-models/_text-match.js
--   (scanPostsForMarker). Attribution's write-model + UI are §3/Fable; this is the
--   table they persist into, plus the table Goals' #tag and Campaign consume.
--
-- KEY DECISIONS
--   * post_id FK (CASCADE) — deleting a post cleans its links.
--   * release_id FK (SET NULL) — a deleted/tombstoned release orphans gracefully;
--     the link is retained for audit but the release reference goes null.
--   * match_type ∈ {'exact','fuzzy','manual'} — drives the confidence column and
--     the UX flow (exact → auto-link with undo toast; fuzzy → review chip; manual → always accepted).
--   * confidence REAL [0.0..1.0] — 1.0 for exact/manual, 0.0..0.99 for fuzzy.
--   * marker TEXT — the configured marker string at link time (snapshot; artist can
--     change marker later without invalidating old links).
--   * UNIQUE on (post_id, release_id): one active link per post per release. This
--     allows a post to link to multiple releases (a single post can promote two
--     tracks) but prevents duplicate rows for the same pair. undone links are
--     expired rows (undone_at IS NOT NULL) — the UNIQUE key fires only for the
--     live pair, handled by the write-model inserting with ON CONFLICT IGNORE for
--     re-links after undo. For re-link after undo, the write-model sets undone_at=NULL.
--     (release_id is a FK with ON DELETE SET NULL, so it cannot be stored as '' —
--     orphaned links legitimately carry NULL release_id and the SQLite NULL-distinct
--     rule keeps those audit rows from colliding, which is the intended behavior.)
--   * linked_at and undone_at are ISO-8601 TEXT (matches all other timestamp cols).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS post_release_links (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id)    ON DELETE CASCADE,
  post_id       INTEGER NOT NULL REFERENCES posts(id)       ON DELETE CASCADE,
  release_id    TEXT             REFERENCES releases(id)    ON DELETE SET NULL,
  marker        TEXT,                         -- configured marker at link time
  match_type    TEXT    NOT NULL,             -- 'exact' | 'fuzzy' | 'manual'
  confidence    REAL    NOT NULL DEFAULT 1.0, -- 0.0..1.0; 1.0 for exact/manual
  linked_at     TEXT    NOT NULL,             -- ISO-8601 timestamp
  undone_at     TEXT,                         -- NULL = live link; non-NULL = soft-deleted
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (post_id, release_id)
);

CREATE INDEX IF NOT EXISTS idx_post_release_links_account
  ON post_release_links (account_id, linked_at DESC);

CREATE INDEX IF NOT EXISTS idx_post_release_links_release
  ON post_release_links (release_id, linked_at DESC);

CREATE INDEX IF NOT EXISTS idx_post_release_links_post
  ON post_release_links (post_id);
