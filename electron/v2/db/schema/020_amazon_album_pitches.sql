-- Migration 020: amazon_album_pitches — Amazon Music for Artists editorial
-- ALBUM-PITCH submission ledger (status / album ASIN / pitch date / notes).
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-024. The 020 slot is the
-- next free number on this branch (schema files jump 017 → 024).
--
-- THE FEATURE THIS ENABLES
--   Amazon's SPA POSTs control.artists.amazon.com/V1/web/artist/pitch/albums
--   during a normal dashboard walk; it carries the artist's editorial
--   album-pitch ledger. The capture shaper (electron/capture/shapers/amazon.js)
--   reads it PASSIVELY into state.pitchAlbums and emits payload.signals.pitchAlbums;
--   sync-import persists each row HERE. There is no Pitch tab in the dashboard UI
--   (the endpoint fires as a background request and is empty for artists with no
--   submissions), and its response shape is not live-verified — so the columns
--   below are tolerant and the raw record is preserved in payload_json.
--
-- KEY DECISIONS
--   * A DEDICATED table — NOT pitch_submissions. Amazon's first-party editorial
--     album-pitch is a different domain from the Groover/SubmitHub/DailyPlaylists
--     curator-pitch workflow: it has no curator/playlist/credits, its status
--     vocabulary differs, and the sync-import isUnresolvedAsinTitle guard
--     (/^B0[A-Z0-9]{8}$/) would silently skip an album ASIN crammed into
--     track_title. Reusing pitch_submissions would also pollute the playlisting
--     KPIs (Total pitched / Acceptance rate / Placements) with incompatible data.
--   * album_key IS part of the UNIQUE key (account_id, album_key, pitch_date):
--     album_key = album ASIN when present, else the normalized album title. The
--     write-model guards that at least one album identity exists (never '').
--   * pitch_date is normalized to '' when null by the write-model so the UNIQUE
--     key engages (SQLite treats NULLs as DISTINCT — see audience.js).
--   * LATEST-WINS: captured_at is NOT in the UNIQUE key, so a later capture
--     UPDATEs the same pitch row in place (a pitch's status evolves over time).
--   * status holds the canonical pending|accepted|rejected; status_raw preserves
--     Amazon's own token verbatim so nothing is lost if the vocabulary drifts.
CREATE TABLE IF NOT EXISTS amazon_album_pitches (
  id              INTEGER PRIMARY KEY,
  account_id      TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  album_asin      TEXT,                        -- Amazon album ASIN (may be null)
  album_title     TEXT,                        -- human title (hydrate-resolved; may be null)
  album_key       TEXT    NOT NULL,            -- album_asin or normalized title (never '')
  status          TEXT,                        -- canonical 'pending' | 'accepted' | 'rejected'
  status_raw      TEXT,                        -- Amazon's own status token, verbatim
  pitch_date      TEXT,                        -- platform pitch/submission date ('' when none)
  editorial_notes TEXT,                        -- editorial program notes (may be null)
  captured_at     TEXT    NOT NULL,            -- data-through date of the observing capture
  source          TEXT    NOT NULL DEFAULT 'passive',
  payload_json    TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, album_key, pitch_date)
);

CREATE INDEX IF NOT EXISTS idx_amazon_album_pitches_account
  ON amazon_album_pitches (account_id, captured_at);
