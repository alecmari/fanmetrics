-- Migration 031: mesh provenance and synced-clock watermarks.
--
-- ADDITIVE ONLY. Runs once per DB inside migrate.js' BEGIN/COMMIT wrapper.
-- Do not add transaction control here. Bare ALTER TABLE ADD COLUMN follows the
-- existing house pattern: ledger idempotence, not self-guarded SQL.
--
-- Reconciled build note:
--   accounts/account_platforms stay excluded from sqlite provenance because
--   accounts.json is their source of truth and the sqlite rows are mirrors.
--   Posts still need sync_updated_at for deleted_at arbitration, and append-only
--   sync tables need sync_synced_at so delta selection has a persisted synced
--   clock distinct from content timestamps.

PRAGMA foreign_keys = ON;

-- Row attribution for the shared pitch/persona/discography/goal surfaces.
ALTER TABLE pitch_submissions ADD COLUMN origin_peer_id TEXT;
ALTER TABLE personas ADD COLUMN origin_peer_id TEXT;
ALTER TABLE releases ADD COLUMN origin_peer_id TEXT;
ALTER TABLE release_tracks ADD COLUMN origin_peer_id TEXT;
ALTER TABLE goals ADD COLUMN origin_peer_id TEXT;

-- Pitch event attribution supports the "already pitched by teammate" trail.
ALTER TABLE pitch_status_events ADD COLUMN origin_peer_id TEXT;

-- Mutable-row arbitration clocks. NULL means legacy local-origin row.
ALTER TABLE pitch_submissions ADD COLUMN sync_updated_at TEXT;
ALTER TABLE personas ADD COLUMN sync_updated_at TEXT;
ALTER TABLE releases ADD COLUMN sync_updated_at TEXT;
ALTER TABLE release_tracks ADD COLUMN sync_updated_at TEXT;
ALTER TABLE goals ADD COLUMN sync_updated_at TEXT;
ALTER TABLE posts ADD COLUMN sync_updated_at TEXT;
ALTER TABLE amazon_album_pitches ADD COLUMN sync_updated_at TEXT;
ALTER TABLE pitch_song_stats ADD COLUMN sync_updated_at TEXT;
ALTER TABLE pitch_artist_stats ADD COLUMN sync_updated_at TEXT;
ALTER TABLE post_release_links ADD COLUMN sync_updated_at TEXT;

-- Delta-selection watermarks. Written from synced relay time, not raw OS time.
ALTER TABLE daily_snapshots ADD COLUMN sync_synced_at TEXT;
ALTER TABLE post_metric_points ADD COLUMN sync_synced_at TEXT;
ALTER TABLE release_metric_points ADD COLUMN sync_synced_at TEXT;
ALTER TABLE audience_demographics ADD COLUMN sync_synced_at TEXT;
ALTER TABLE audience_geo ADD COLUMN sync_synced_at TEXT;
ALTER TABLE audience_sources ADD COLUMN sync_synced_at TEXT;
ALTER TABLE release_insights ADD COLUMN sync_synced_at TEXT;
ALTER TABLE release_sources ADD COLUMN sync_synced_at TEXT;
ALTER TABLE release_geo ADD COLUMN sync_synced_at TEXT;
ALTER TABLE pitch_band_stats ADD COLUMN sync_synced_at TEXT;
ALTER TABLE pitch_status_events ADD COLUMN sync_synced_at TEXT;
ALTER TABLE stream_imports ADD COLUMN sync_synced_at TEXT;
ALTER TABLE milestones ADD COLUMN sync_synced_at TEXT;
ALTER TABLE posts ADD COLUMN sync_synced_at TEXT;
ALTER TABLE post_release_links ADD COLUMN sync_synced_at TEXT;
ALTER TABLE pitch_submissions ADD COLUMN sync_synced_at TEXT;
ALTER TABLE personas ADD COLUMN sync_synced_at TEXT;
ALTER TABLE releases ADD COLUMN sync_synced_at TEXT;
ALTER TABLE release_tracks ADD COLUMN sync_synced_at TEXT;
ALTER TABLE goals ADD COLUMN sync_synced_at TEXT;
ALTER TABLE amazon_album_pitches ADD COLUMN sync_synced_at TEXT;
ALTER TABLE pitch_song_stats ADD COLUMN sync_synced_at TEXT;
ALTER TABLE pitch_artist_stats ADD COLUMN sync_synced_at TEXT;
ALTER TABLE deleted_releases ADD COLUMN sync_synced_at TEXT;

-- Existing release tombstones need a synced LWW clock for cross-peer ordering.
ALTER TABLE deleted_releases ADD COLUMN lww_clock TEXT;

CREATE INDEX IF NOT EXISTS idx_pitch_submissions_origin_peer
  ON pitch_submissions (account_id, origin_peer_id);

CREATE INDEX IF NOT EXISTS idx_pitch_status_events_origin_peer
  ON pitch_status_events (account_id, origin_peer_id);

-- Prevent duplicate logical pitch-response events before they leave the device.
CREATE UNIQUE INDEX IF NOT EXISTS idx_pitch_status_events_logical_unique
  ON pitch_status_events (
    account_id,
    platform_key,
    COALESCE(track_title, ''),
    COALESCE(playlist_name, ''),
    COALESCE(curator_name, ''),
    COALESCE(old_status, ''),
    new_status,
    occurred_at
  );
