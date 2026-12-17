-- Migration 071: history-import bookkeeping on top of 070 (PLAN-1.7 §4.2 "Old
-- spreadsheet history", drop mocks README-drop §3, 1.7 night run 2026-10-01).
--
-- ADDITIVE ONLY. No transaction control (the runner wraps it). LOCAL_ONLY, like
-- the 070 tables it extends (D-17-1).
--
--   * import_batches.platform_key: the account the history went INTO
--     ('instagram', 'instagram_2'). Part of the "already imported this file" key, so
--     the same CSV mapped to a second platform is a new import, not the old batch.
--   * import_batches.summary_json: what the import did, written once at commit:
--     {platformKey, from, to, added, overlapKept, blank, blankRanges:[{from,to}],
--      rounded, metrics:[...]}. Blank rows are not stored anywhere else, so this is
--     the only place the read model can learn "blank in file" vs "not captured".
--   * import_batches.partial_undo_at: Undo ran but KEPT rows that changed since the
--     import (a capture landed on that day). undone_at stays NULL then: the batch is
--     not fully undone and must not say so.
--   * import_mappings.options_json: the choices made once per column signature
--     {platformKey, dateFormat, sheet, decimal}, so a re-drop asks nothing again.

ALTER TABLE import_batches ADD COLUMN platform_key TEXT;
ALTER TABLE import_batches ADD COLUMN summary_json TEXT;
ALTER TABLE import_batches ADD COLUMN partial_undo_at TEXT;
ALTER TABLE import_mappings ADD COLUMN options_json TEXT;

CREATE INDEX IF NOT EXISTS idx_import_batches_platform ON import_batches (account_id, platform_key, created_at);
