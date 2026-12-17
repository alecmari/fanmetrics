-- Migration 024: release_geo — PER-RELEASE (per-song) geographic breakdowns.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-023.
--
-- THE FEATURE THIS ENABLES
--   Apple Music per-song geography (the flagship NEW surface): clicking a song
--   title on the Music tab fires kpi targetId:<adamId> breakout:territory|city.
--   The capture shaper (electron/capture/shapers/apple.js) accumulates these in
--   state.songGeo[adamId][period] WITHOUT ever touching the artist-level geo, then
--   emits them as payload.releaseGeo.byAdamId. This table is the RELEASE-scoped
--   persistence for that data — the per-song analog of audience_geo (which is
--   account-scoped / artist-total).
--
-- KEY DECISIONS
--   * RELEASE-scoped: release_id FK (CASCADE). Mirrors release_metric_points, NOT
--     audience_geo. account_id also stored (CASCADE + cheap account-wide reads).
--   * platform_key = 'applemusic' (the RELEASE-table spelling — migration 010),
--     NOT 'apple'. Per-song geo is release data, so it follows the release lineage.
--     (audience_geo / audience_demographics stay 'apple' — the split is by design.)
--   * code IS part of the UNIQUE key, and a NULL code is stored as '' by the
--     write-model so the unique key actually engages (SQLite treats NULLs as
--     DISTINCT — see audience.js upsertAudienceGeo). Every city (and code-less
--     country) would otherwise duplicate on a same-window re-capture.
--   * period IS part of the UNIQUE key (unlike audience_geo): per-song geo is
--     captured per-window (state.songGeo[sid][period]) and the user may browse a
--     song detail under l28 vs l84 vs ltd — keeping period distinct prevents a
--     12-week browse from overwriting a 4-week row at the same captured_at.
--   * listeners holds Apple PLAYS for the song in that place; active_listeners holds
--     the Avg Daily Listeners that rides free in the same &features=listeners row.
CREATE TABLE IF NOT EXISTS release_geo (
  id               INTEGER PRIMARY KEY,
  account_id       TEXT    NOT NULL REFERENCES accounts(id)  ON DELETE CASCADE,
  release_id       TEXT    NOT NULL REFERENCES releases(id)  ON DELETE CASCADE,
  platform_key     TEXT    NOT NULL,            -- 'applemusic' (release-table spelling)
  captured_at      TEXT    NOT NULL,
  period           TEXT,                        -- 'l28' | 'l84' | 'ltd' | … (the lNN token)
  scope            TEXT    NOT NULL,            -- 'country' | 'city'
  code             TEXT,                        -- ISO code ('' when none — see write-model)
  name             TEXT    NOT NULL,
  region           TEXT,
  listeners        INTEGER,                     -- Apple PLAYS for this song in this place
  active_listeners INTEGER,                     -- Apple AVG DAILY LISTENERS (rides free)
  active_pct       REAL,
  source           TEXT    NOT NULL DEFAULT 'extension',
  payload_json     TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, release_id, platform_key, captured_at, period, scope, code, name)
);

CREATE INDEX IF NOT EXISTS idx_release_geo_release
  ON release_geo (release_id, platform_key, captured_at);

CREATE INDEX IF NOT EXISTS idx_release_geo_account
  ON release_geo (account_id, platform_key, captured_at);
