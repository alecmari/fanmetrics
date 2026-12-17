-- Migration 022: release_sources — PER-RELEASE (per-track) source breakdown.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-024.
--
-- THE FEATURE THIS ENABLES
--   Pandora AMP's per-track Source Breakdown — the highest-value, Pandora-EXCLUSIVE
--   surface (no Spotify/Apple analog). Opening a track detail page fires
--   /rest/artists/<AR>/catalog/tracks/<TR>/sources, whose body is keyed by window
--   (LIFETIME / LAST_28_DAYS / …) → category entries (ALGORITHMIC / EDITORIAL /
--   ORGANIC) each carrying a percentage + spins/thumbs/uniqueListeners AND a list
--   of NAMED top sources (the actual User Playlists / Track Plays / Album Plays /
--   Artist Stations that drove the streams). The capture shaper
--   (electron/capture/shapers/pandora.js) accumulates this in
--   trackDetail[TR].sources and emits it as releases[].signals.sourceBreakdown.
--   This table is the RELEASE-scoped, queryable persistence for it — there is no
--   existing home (audience_sources is account-scoped, single-percentage, and has
--   no release_id / per-row numeric columns).
--
-- KEY DECISIONS
--   * RELEASE-scoped: release_id FK (CASCADE), mirroring release_geo / release_
--     metric_points. account_id also stored (CASCADE + cheap account-wide reads).
--   * platform_key = 'pandora' (release-table spelling == raw spelling for
--     Pandora; there is no apple→applemusic style split for this platform).
--   * TWO row kinds in one table, distinguished by `kind`:
--       'category' — the donut slice (ALGORITHMIC/EDITORIAL/ORGANIC): pct + spins.
--       'source'   — a named top source within a category: name + source_type
--                    (uiSourceType: 'User Playlist' / 'Track Play' / …) + spins.
--   * `ref` is the within-(release,period) discriminator that makes the UNIQUE key
--     engage: 'cat:<CATEGORY>' for categories, 'src:<pandoraId>|<sourceType>' for
--     sources (the same display name can appear under several source types — e.g.
--     the artist's own station as My Artist Station, All Tracks and Top Tracks).
--   * period IS part of the key (the user may browse the same track under 28d vs
--     lifetime; keeping period distinct prevents one window overwriting another at
--     the same captured_at). The single /sources response carries ALL windows.
--   * streams holds Pandora SPINS; thumbs holds thumbs-up; listeners holds unique
--     listeners. pct is the donut percentage (category rows only).
CREATE TABLE IF NOT EXISTS release_sources (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id)  ON DELETE CASCADE,
  release_id    TEXT    NOT NULL REFERENCES releases(id)  ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,            -- 'pandora'
  captured_at   TEXT    NOT NULL,
  period        TEXT    NOT NULL,            -- window: lifetime/l365/l90/l28/l7/yesterday/quarter/ytd
  kind          TEXT    NOT NULL,            -- 'category' | 'source'
  ref           TEXT    NOT NULL,            -- within-(release,period) discriminator
  name          TEXT    NOT NULL,            -- category name | named source
  category      TEXT,                        -- ALGORITHMIC/EDITORIAL/ORGANIC (parent)
  source_type   TEXT,                        -- uiSourceType (source rows only)
  pct           REAL,                        -- donut percentage (category rows)
  streams       INTEGER,                     -- Pandora SPINS
  thumbs        INTEGER,                     -- thumbs up
  listeners     INTEGER,                     -- unique listeners
  pandora_id    TEXT,                         -- TR:/AR:/AL:/PL:/GE: id of the source
  source        TEXT    NOT NULL DEFAULT 'extension',
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, release_id, platform_key, captured_at, period, kind, ref)
);

CREATE INDEX IF NOT EXISTS idx_release_sources_release
  ON release_sources (release_id, platform_key, period);

CREATE INDEX IF NOT EXISTS idx_release_sources_account
  ON release_sources (account_id, platform_key, captured_at);
