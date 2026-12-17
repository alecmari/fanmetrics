-- Stage 1 (3.5 rewrite): personas, discography/releases, CSV-import provenance,
-- and followers-source provenance columns.
--
-- ADDITIVE ONLY. This file runs exactly once per database (tracked by filename
-- in schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). Because
-- re-application never happens, new columns on existing tables use the bare
-- `ALTER TABLE ... ADD COLUMN` form (cf. 003_creative_analysis_quality.sql) —
-- NOT `ADD COLUMN IF NOT EXISTS`, which is not valid SQLite here. New tables and
-- indexes use IF NOT EXISTS as belt-and-suspenders, matching 001–004.
--
-- Source-of-truth note: these tables are SQLite-NATIVE (there is no existing
-- JSON store for personas/releases/imports). Writes go through the v2
-- write-models inside withTransaction() and are lock-guarded via the new
-- LOCK_PERSONAS / LOCK_RELEASES / LOCK_STREAM_IMPORTS constants in
-- electron/shared/locks.js. We do NOT make SQLite a second source of truth for
-- anything the JSON store already owns (accounts, snapshots, posts) — personas
-- merely LAYER OVER the existing compound-account model via account_platforms.

-- ===========================================================================
-- 1) personas — social-only subdivision of an artist (account).
--    artist (accounts.id) -> personas -> platform accounts (account_platforms).
--    "All personas" = the artist total. Personas are SOCIAL-ONLY; streaming /
--    releases attach to the artist (account), never required on a persona.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS personas (
  id           TEXT    PRIMARY KEY,
  account_id   TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name         TEXT    NOT NULL,
  is_primary   INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT    NOT NULL DEFAULT '{}',
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL,
  -- One persona name per account. "All personas" is the absence of a filter,
  -- not a row, so this never collides with the artist-total concept.
  UNIQUE (account_id, name)
);

CREATE INDEX IF NOT EXISTS idx_personas_account
  ON personas (account_id);

-- ===========================================================================
-- 2) persona <-> platform-account mapping.
--    A platform account (account_platforms row) belongs to at most one persona.
--    SET NULL (not CASCADE): deleting a persona must NOT delete the platform
--    account — it falls back to "unassigned" (treated as the primary/artist
--    bucket by the read model). The guarded JS backfill (see migration notes /
--    backfillPersonas) reassigns NULLs to each account's primary persona.
-- ===========================================================================
ALTER TABLE account_platforms
  ADD COLUMN persona_id TEXT REFERENCES personas(id) ON DELETE SET NULL;

-- Partial index: only rows actually assigned to a persona are indexed, so the
-- common "platforms for persona X" lookup stays small and skips NULLs.
CREATE INDEX IF NOT EXISTS idx_account_platforms_persona
  ON account_platforms (persona_id)
  WHERE persona_id IS NOT NULL;

-- ===========================================================================
-- 3) releases — discography entity. STREAMING IS ARTIST-LEVEL, so a release
--    attaches to the artist (account_id, NOT NULL). persona_id is nullable and
--    for FUTURE use only (a release a persona is primarily associated with);
--    the read model must never REQUIRE it. SET NULL so deleting a persona
--    preserves the release.
--    canonical_key is our OWN stable key (UPC/ISRC/normalized-title), NOT
--    buildCanonicalKey() which is post-scoped (platformKey + NUL + postId).
-- ===========================================================================
CREATE TABLE IF NOT EXISTS releases (
  id            TEXT    PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  persona_id    TEXT    REFERENCES personas(id) ON DELETE SET NULL,
  title         TEXT    NOT NULL,
  release_type  TEXT,            -- 'album' | 'ep' | 'single'
  release_date  TEXT,            -- ISO date or NULL when unknown
  canonical_key TEXT    NOT NULL, -- UPC/ISRC/normalized-title; stable per account
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  -- Same release imported twice (same canonical_key) for one artist is a no-op
  -- upsert, never a duplicate row. canonical_key is unique PER account so two
  -- artists can independently own a release with the same normalized title.
  UNIQUE (account_id, canonical_key)
);

CREATE INDEX IF NOT EXISTS idx_releases_account_date
  ON releases (account_id, release_date DESC);

-- ===========================================================================
-- 4) release_metric_points — per-release per-platform time series.
--    INSERT-ONLY (write-model uses ON CONFLICT DO NOTHING). This is the table
--    weekly deltas come from via snapshot differencing (a read-model concern).
--    Never DO UPDATE it: a re-import / re-scrape with the same captured_at must
--    be a safe no-op so the same source file never double-counts.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS release_metric_points (
  id            INTEGER PRIMARY KEY,
  release_id    TEXT    NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,
  captured_at   TEXT    NOT NULL,
  streams       INTEGER,
  saves         INTEGER,
  playlist_adds INTEGER,
  listeners     INTEGER,
  shazams       INTEGER,
  purchases     INTEGER,
  source        TEXT,            -- 'imported' | 'api' | 'manual'
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  -- One point per release per platform per capture instant. This is the
  -- dedup invariant that makes re-import / re-scrape idempotent.
  UNIQUE (release_id, platform_key, captured_at)
);

CREATE INDEX IF NOT EXISTS idx_release_metric_points_release_platform
  ON release_metric_points (release_id, platform_key, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_release_metric_points_captured
  ON release_metric_points (captured_at DESC);

-- ===========================================================================
-- 5) release_tracks — EP track -> release grouping (mock EP shows "5 tracks").
--    Tracks roll up to one release for per-platform Totals. CASCADE: tracks are
--    owned by the release and have no independent life.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS release_tracks (
  id           TEXT    PRIMARY KEY,
  release_id   TEXT    NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  title        TEXT    NOT NULL,
  isrc         TEXT,
  track_number INTEGER,
  payload_json TEXT    NOT NULL DEFAULT '{}',
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL,
  -- UNIQUE on (release_id, isrc): ISRC is the globally-stable per-recording id
  -- and is what CSV/streaming sources key on, so re-importing the same track is
  -- an idempotent upsert. track_number alone is NOT used for the constraint
  -- because it is frequently NULL/unknown in imports (NULLs are distinct in
  -- SQLite UNIQUE, which would let duplicate untracked rows through); it is kept
  -- as an ordering column only.
  UNIQUE (release_id, isrc)
);

CREATE INDEX IF NOT EXISTS idx_release_tracks_release
  ON release_tracks (release_id, track_number);

-- ===========================================================================
-- 6) stream_imports — one row per CSV-import batch (provenance + audit + undo).
--    file_hash lets the importer detect an already-imported file and skip it;
--    combined with the INSERT-ONLY release_metric_points UNIQUE, re-importing
--    the same file is a no-op. Append-only batch ledger: created_at only.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS stream_imports (
  id           TEXT    PRIMARY KEY,
  account_id   TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  service      TEXT    NOT NULL,  -- 'spotify' | 'apple' | 'amazon' | 'pandora' | 'youtube'
  source_file  TEXT,
  file_hash    TEXT,              -- content hash for idempotent re-import detection
  row_count    INTEGER NOT NULL DEFAULT 0,
  error_count  INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT    NOT NULL DEFAULT '{}',
  created_at   TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stream_imports_account_created
  ON stream_imports (account_id, created_at DESC);

-- ===========================================================================
-- 7) followers_source provenance — formalize on daily_snapshots.
--    Additive, NULLABLE columns. Legacy rows keep their provenance inside
--    payload_json and read correctly with NULL source (= legacy = no badge).
--
--    These columns DO NOT change the SOURCE_RANK / choosePreferredEntry()
--    ordering in electron/store/shared/analytics-entry.js. That authority
--    stays: graph/exact (3) > manual (2) > rounded (1) > unknown (0). Manual
--    overrides live at the MANUAL tier so a user can fix a rounded/unknown
--    value but a fresh exact/graph scrape still wins. We only PERSIST the
--    already-chosen source here; we never re-rank.
--      followers_source          : exact | rounded | manual | graph | unknown
--      followers_displayed       : the number shown to the user (may be a
--                                  manual override or the scraped value)
--      followers_manual_override : the user-entered count (FB manual, etc.)
--      followers_override_at     : when the manual override was set
-- ===========================================================================
ALTER TABLE daily_snapshots
  ADD COLUMN followers_source TEXT;
ALTER TABLE daily_snapshots
  ADD COLUMN followers_displayed INTEGER;
ALTER TABLE daily_snapshots
  ADD COLUMN followers_manual_override INTEGER;
ALTER TABLE daily_snapshots
  ADD COLUMN followers_override_at TEXT;
