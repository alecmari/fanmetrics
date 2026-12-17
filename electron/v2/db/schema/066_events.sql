-- Migration 066: Events, light contacts, event links, show listings
-- (PLAN-1.7 §4.3 / §4.5 / §4.6, decision D-17-3, 1.7 data foundation 2026-10-01).
--
-- ADDITIVE ONLY. New tables and indexes, no change to any existing row. Runs
-- inside the runner's BEGIN/COMMIT (no transaction control here) and is safe
-- to re-run (CREATE ... IF NOT EXISTS only), which tests/mig-2-ghost-audit
-- relies on for the newest file.
--
-- LOCAL_ONLY (D-17-1): the boss creates events on his own Mac, and an edition
-- apply replaces partition rows, so a travelling table would wipe his entries.
--
-- KEY DECISIONS
--   * starts_at / ends_at are UTC instants (ISO-8601 'Z'); tz is the event's own
--     IANA zone. start_day is the LOCAL calendar day in that zone (069's task
--     triggers key on it). central_day is the America/Chicago day, the ONE day
--     basis the app files things on (D13): the calendar grid, ranges and the
--     "same gig twice" rule use it. An all-day event is a day, not an instant:
--     start_day = central_day = the day as written, never shifted.
--   * account_id is nullable ("Green Door (all artists)") and ON DELETE RESTRICT:
--     an artist's events are never erased with the artist. Artist removal only
--     archives the accounts row, and ACCOUNT_PURGE_PLAN does not list events.
--   * source_ref is '<calendar id>|<event id>|<instance id>' for Google rows
--     (instance id '' for a single event; also kept on its own in instance_id),
--     the message id for an email. UNIQUE per source, deleted rows included, so
--     a re-read finds the row it made, even after a merge.
--   * layer: travel and personal calendars are optional layers that never reach
--     reports or chart markers (§4.3 table). Manual events are 'main'.
--   * dedupe_key + merged_into: a merge sets merged_into on the absorbed row;
--     the read models hide it. The write model asks before merging unless the
--     source_ref matches.
--   * end_central_day is the last Central day the event covers (an all-day
--     event's end_day; a timed event's end instant minus 1 ms, so a tour from
--     Oct 10 to Oct 14 sits on every day between). Ranges and the grid use it.
--   * merge_log (on the absorbed row) is the JSON record of what a merge moved,
--     so a wrong "same gig" click can be undone. owner_fields is the JSON list
--     of fields the owner edited on a calendar/email event: a later provider
--     read keeps his value for those (the calendar still wins on time/status).
--   * status 'cancelled' rows stay (a later read can un-cancel them) but are
--     removed from every view. provider_status is what the calendar / email
--     itself last said (NULL on a manual event): a kept event that absorbed
--     calendar rows is cancelled only when every one of them says cancelled.
--   * end_central_day - central_day is at most 400 days (write model), so a
--     range read scans central_day from (from - 400 days) on the index.
--   * dedupe_key ('<artist>|<central day>|<normalized venue or title>') is
--     kept in step by every write that changes those fields, incl. a calendar
--     re-map and a merge fill.

CREATE TABLE IF NOT EXISTS events (
  id           TEXT NOT NULL PRIMARY KEY,
  account_id   TEXT REFERENCES accounts(id) ON DELETE RESTRICT,
  type         TEXT NOT NULL
                 CHECK (type IN ('show', 'press', 'radio_tv_sync', 'campaign', 'release_milestone', 'other')),
  title        TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  starts_at    TEXT NOT NULL,
  ends_at      TEXT,
  tz           TEXT NOT NULL DEFAULT 'America/Chicago',
  all_day      INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
  start_day    TEXT NOT NULL
                 CHECK (start_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  end_day      TEXT
                 CHECK (end_day IS NULL OR end_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  central_day  TEXT NOT NULL
                 CHECK (central_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  end_central_day TEXT
                 CHECK (end_central_day IS NULL OR end_central_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  venue        TEXT,
  city         TEXT,
  notes        TEXT,
  release_id   TEXT REFERENCES releases(id) ON DELETE SET NULL,
  source       TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'google', 'email')),
  source_ref   TEXT,
  instance_id  TEXT,
  layer        TEXT NOT NULL DEFAULT 'main' CHECK (layer IN ('main', 'travel', 'personal')),
  status       TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled')),
  provider_status TEXT CHECK (provider_status IS NULL OR provider_status IN ('confirmed', 'cancelled')),
  dedupe_key   TEXT,
  merged_into  TEXT REFERENCES events(id) ON DELETE SET NULL,
  merge_log    TEXT,
  owner_fields TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  CHECK (merged_into IS NULL OR merged_into <> id),
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_events_source_ref
  ON events (source, source_ref) WHERE source_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_events_central_day
  ON events (central_day, account_id);

CREATE INDEX IF NOT EXISTS idx_events_account
  ON events (account_id, starts_at);

CREATE INDEX IF NOT EXISTS idx_events_dedupe
  ON events (dedupe_key);

CREATE INDEX IF NOT EXISTS idx_events_merged_into
  ON events (merged_into) WHERE merged_into IS NOT NULL;

-- Light contacts (§4.5): who booked it. No separate contact manager.
CREATE TABLE IF NOT EXISTS event_contacts (
  id           TEXT NOT NULL PRIMARY KEY,
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  email        TEXT,
  org          TEXT,
  phone        TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_event_contacts_email
  ON event_contacts (lower(email)) WHERE email IS NOT NULL AND deleted_at IS NULL;

-- Event <-> file item / contact / journal task. target_id is the other row's id
-- (file_items.id, event_contacts.id, journal_notes.id); no FK so a later
-- rebuild of those tables can never cascade into the links.
CREATE TABLE IF NOT EXISTS event_links (
  id           INTEGER PRIMARY KEY,
  event_id     TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  target_type  TEXT NOT NULL CHECK (target_type IN ('file', 'contact', 'task')),
  target_id    TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 128),
  role         TEXT,
  created_at   TEXT NOT NULL,
  UNIQUE (event_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_event_links_target
  ON event_links (target_type, target_id);

-- Show listings (§4.6): one row per listing site, done (done_at) or not (NULL).
CREATE TABLE IF NOT EXISTS event_listings (
  event_id     TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  site         TEXT NOT NULL CHECK (site IN ('songkick', 'bandsintown', 'allevents')),
  done_at      TEXT,
  PRIMARY KEY (event_id, site)
);
