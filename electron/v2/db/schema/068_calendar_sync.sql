-- Migration 068: Google Calendar sync — sources, sync state, raw mirror
-- (PLAN-1.7 §4.3, decision D-17-3, 1.7 data foundation 2026-10-01).
--
-- ADDITIVE ONLY, re-runnable. No transaction control (the runner wraps it).
--
-- LOCAL_ONLY (D-17-1): each Mac reads the same Workspace calendars itself.
--
-- KEY DECISIONS
--   * calendar_sources: one row per ticked calendar. kind decides where its
--     events show (shows / press reach the calendar, chart markers and reports;
--     travel / personal are optional layers only). Read-only provider access:
--     nothing here is ever written back to Google. A calendar the engine
--     finds starts as kind 'personal', unticked (enabled 0): nothing reaches a
--     report until the owner ticks it and picks its kind.
--   * calendar_sync_state: Google's "what changed since last time" token, the
--     last full read, the last error, and needs_reauth (the sign-in was revoked
--     or expired: Status shows "Google Calendar needs you to sign in again").
--   * calendar_raw_events: the provider rows exactly as read, keyed by
--     (source = calendar, provider event id, instance id). instance_id is ''
--     for a single event and the original start for a recurring instance, so
--     every instance (and every cancelled exception) is its own row. item_id is
--     Google's own row id (an instance's is '<event id>_<start>'), kept so a
--     cancelled exception that arrives without originalStartTime still finds
--     its row. etag / provider_updated let the engine diff; event_id points to
--     the projected events row (no FK: the mirror outlives an event merge).
--     instance_id is canonical: a UTC ISO instant ('...Z') for a timed
--     instance, the date for an all-day one, so the same instance written two
--     ways by Google is one row.
--   * A full read can span many pages: beginFullSync stamps a run id in
--     calendar_sync_state.full_sync_run, every page stamps seen_run on the rows
--     it returned, and only finishFullSync sweeps (cancels) the rows the run
--     never saw. An abandoned run sweeps nothing. An incremental read that
--     lands while a run is open stamps the open run too (what Google reports
--     during the run is current), so the finish never sweeps a new show.
--   * calendar_sources.time_zone is the calendar's own zone: Google leaves an
--     event's timeZone out when it equals the calendar's.

CREATE TABLE IF NOT EXISTS calendar_sources (
  id             TEXT NOT NULL PRIMARY KEY,
  provider       TEXT NOT NULL DEFAULT 'google' CHECK (provider IN ('google')),
  account_email  TEXT NOT NULL CHECK (length(account_email) BETWEEN 3 AND 320),
  calendar_id    TEXT NOT NULL CHECK (length(calendar_id) BETWEEN 1 AND 512),
  display_name   TEXT,
  kind           TEXT NOT NULL DEFAULT 'personal' CHECK (kind IN ('shows', 'press', 'travel', 'personal')),
  account_id     TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  time_zone      TEXT,
  enabled        INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (provider, account_email, calendar_id)
);

CREATE TABLE IF NOT EXISTS calendar_sync_state (
  source_id            TEXT NOT NULL PRIMARY KEY REFERENCES calendar_sources(id) ON DELETE CASCADE,
  sync_token           TEXT,
  last_full_sync_at    TEXT,
  last_sync_at         TEXT,
  last_error           TEXT,
  last_error_at        TEXT,
  needs_reauth         INTEGER NOT NULL DEFAULT 0 CHECK (needs_reauth IN (0, 1)),
  full_sync_run        TEXT,
  updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_raw_events (
  source_id           TEXT NOT NULL REFERENCES calendar_sources(id) ON DELETE CASCADE,
  provider_event_id   TEXT NOT NULL CHECK (length(provider_event_id) BETWEEN 1 AND 1024),
  instance_id         TEXT NOT NULL DEFAULT '',
  item_id             TEXT,
  etag                TEXT,
  provider_updated    TEXT,
  status              TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'tentative', 'cancelled')),
  payload_json        TEXT NOT NULL DEFAULT '{}',
  event_id            TEXT,
  seen_run            TEXT,
  fetched_at          TEXT NOT NULL,
  PRIMARY KEY (source_id, provider_event_id, instance_id)
);

CREATE INDEX IF NOT EXISTS idx_calendar_raw_events_event ON calendar_raw_events (event_id);

CREATE INDEX IF NOT EXISTS idx_calendar_raw_events_item ON calendar_raw_events (source_id, item_id);
