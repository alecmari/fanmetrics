-- Migration 065: the writer's collection status, as the reader received it
-- (PLAN-SYNC-1.7 capture-status parity, owner-approved 2026-09-30).
--
-- ADDITIVE ONLY. One new table, no change to any existing row. Runs inside the
-- migration runner's own BEGIN/COMMIT (no transaction control here) and is
-- re-runnable by construction (CREATE ... IF NOT EXISTS only).
--
-- LOCAL_ONLY (electron/v2/sync/edition-tables.js): it never travels as a table.
-- Each artist edition carries a projected JSON document of the writer's own
-- collection rows (scrape_runs, raw_scrape_results warnings/method columns,
-- health_events; see collector-status.collectionFactsForEdition). Only
-- edition-apply.js writes this table, inside its apply transaction, and only
-- collector-status.readCollectionFacts reads it, and only for an artist this
-- Mac has no runs of its own for. scrape_runs itself stays LOCAL_ONLY.
CREATE TABLE IF NOT EXISTS edition_collection_facts (
  account_id   TEXT    PRIMARY KEY,           -- local accounts.id (partition 'artist:<id>')
  applied_seq  INTEGER NOT NULL,              -- the edition seq it arrived in
  last_run_at  TEXT,                          -- newest run finished_at in the document
  facts_json   TEXT    NOT NULL               -- { format: 1, localPeerId, peers, runs, warnings, methods, healthEvents, lastRunAt }
);
