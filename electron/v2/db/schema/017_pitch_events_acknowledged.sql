-- Migration 017: pitch_status_events.acknowledged_at — dismissible callouts.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). CREATE TABLE
-- IF NOT EXISTS as belt-and-suspenders, matching 001–016.
--
-- THE PROBLEM THIS SOLVES
--   pitch_status_events were surfaced only through the shell notification bell
--   (migration 015). The bell dropdown was too small. Events are now surfaced as
--   dismissible callout strips on the Playlisting screen. "Dismiss" must be
--   persistent (survive restarts) so each callout stays gone after the user acts.
--
-- DESIGN
--   acknowledged_at TEXT (ISO timestamp), NULL = not yet dismissed.
--   First acknowledgement timestamp wins; re-acknowledging an already-dismissed
--   event is a no-op (WHERE acknowledged_at IS NULL guard in the write path).
--   Unacknowledged events drive the callout strip; acknowledged events are excluded
--   from the strip but remain in the DB (audit trail for future export/reporting).
--
-- BACKWARD COMPATIBILITY
--   All pre-existing pitch_status_events rows retain NULL (unacknowledged).
--   The bell read path (loadNotifications / unseenCount) is unchanged; the new
--   callout read path (loadUnacknowledgedEvents) uses the acknowledged_at column.
--   acknowledged_at IS NULL = visible callout; IS NOT NULL = dismissed.
ALTER TABLE pitch_status_events ADD COLUMN acknowledged_at TEXT;

-- Fast lookup: unacknowledged events per account (the callout strip query).
CREATE INDEX IF NOT EXISTS idx_pitch_status_events_ack
  ON pitch_status_events (account_id, acknowledged_at);
