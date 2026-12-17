-- Migration 063: corrections ledger (D18) + archived leftovers (D20).
-- Owner-approved 2026-09-27 (optimize-16 held writes, second batch), after a
-- verified backup. D15 (persona rename) is NOT approved and is not here.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js; no transaction control here). Depends on accounts (001),
-- account_platforms (001), daily_snapshots / posts / scrape_runs (001) and
-- data_change_log (062) only. 062 is the highest shipped file, so this is 063.
--
-- RE-RUNNABLE BY CONSTRUCTION. tests/mig-2-ghost-audit.test.js re-applies the
-- NEWEST schema file on an already-migrated database, so every statement here
-- is IF NOT EXISTS, INSERT OR IGNORE, or an UPDATE guarded by the exact
-- condition it fixes. No bare ALTER TABLE.
--
-- 1. corrections (D18) — one row per human correction that changes a number
--    somewhere in the app: a corrected value ("correct this number"), a record
--    reassignment (pitch rows moved to another artist, D11), a persona move.
--    Reversible: a correction is never deleted by the app; reverting stamps
--    reverted_at / reverted_by and read models stop applying it.
--      kind            'value' | 'reassign' | 'persona_move'
--      account_id      the artist the correction is ABOUT (for a reassign: the
--                      artist the records now belong to)
--      from_account_id reassign only: the artist the records came from (plain
--                      text, no FK — the history outlives either artist)
--      platform_key    NULL when not platform-specific
--      metric          'value' kind: the metric name ('followers', 'streams',
--                      'likes', ...). reassign: the record family.
--      subject_date    'value' kind: the YYYY-MM-DD day the number belongs to
--      original_value / corrected_value  'value' kind: the numbers (original
--                      may be NULL = nothing was recorded)
--      actor           who made it ('owner', a member id, or a named repair)
--      reason          free text, optional
--      payload_json    kind-specific detail (e.g. the moved record ids)
--    A 'value' correction is an OVERRIDE ROW: the underlying reading is never
--    rewritten, so reverting restores the original exactly. At most ONE active
--    value correction per (account, platform, metric, day) — the partial
--    UNIQUE index below; a second correction of the same cell must revert the
--    first (write-models/corrections.js does that in one transaction).
--    Account-owned, so it is purged with the account (ACCOUNT_PURGE_PLAN).
--
-- 2. D20 archived leftovers — an enabled platform row on an ARCHIVED artist
--    that has no readings, posts or runs at all (owner's clone: 1 row,
--    "eliasthorne music" instagram on the archived "Elias Thorne III"). It is
--    disabled, never deleted. data_change_log keeps the old value (written
--    BEFORE the update, same transaction). Undo:
--      UPDATE account_platforms SET enabled = 1
--       WHERE id IN (SELECT CAST(row_id AS INTEGER) FROM data_change_log
--                     WHERE change = '063_archived_leftovers'
--                       AND table_name = 'account_platforms');
--    The companion settings key (the "Debug Artist" autoScrapePerArtist entry)
--    is pruned by electron/store/held-settings-writes.js, not SQL.

CREATE TABLE IF NOT EXISTS corrections (
  id               INTEGER PRIMARY KEY,
  kind             TEXT    NOT NULL CHECK (kind IN ('value', 'reassign', 'persona_move')),
  account_id       TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  from_account_id  TEXT,
  platform_key     TEXT,
  metric           TEXT    NOT NULL,
  subject_date     TEXT,
  original_value   REAL,
  corrected_value  REAL,
  actor            TEXT    NOT NULL DEFAULT 'owner',
  reason           TEXT,
  payload_json     TEXT    NOT NULL DEFAULT '{}',
  created_at       TEXT    NOT NULL,
  reverted_at      TEXT,
  reverted_by      TEXT
);
CREATE INDEX IF NOT EXISTS idx_corrections_account_created
  ON corrections (account_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_corrections_active_value
  ON corrections (account_id, COALESCE(platform_key, ''), metric, subject_date)
  WHERE kind = 'value' AND reverted_at IS NULL;

INSERT OR IGNORE INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at)
SELECT '063_archived_leftovers', 'account_platforms', CAST(ap.id AS TEXT), 'enabled', '1', '0',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM account_platforms ap
  JOIN accounts a ON a.id = ap.account_id
 WHERE a.archived_at IS NOT NULL
   AND ap.enabled = 1
   AND NOT EXISTS (SELECT 1 FROM daily_snapshots s WHERE s.account_id = a.id)
   AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.account_id = a.id)
   AND NOT EXISTS (SELECT 1 FROM scrape_runs r WHERE r.account_id = a.id);

UPDATE account_platforms
   SET enabled = 0,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE enabled = 1
   AND id IN (SELECT CAST(row_id AS INTEGER) FROM data_change_log
               WHERE change = '063_archived_leftovers'
                 AND table_name = 'account_platforms');
