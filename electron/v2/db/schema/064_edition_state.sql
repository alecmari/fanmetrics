-- Migration 064: published-edition bookkeeping (PLAN-SYNC-1.7 U3/U7).
--
-- ADDITIVE ONLY. Two new tables, no change to any existing row. Runs once per
-- database inside the migration runner's own BEGIN/COMMIT (no transaction
-- control here). Re-runnable by construction (CREATE ... IF NOT EXISTS only),
-- because the newest schema file must survive tests/mig-2-ghost-audit.test.js.
--
-- Both tables are LOCAL_ONLY (electron/v2/sync/edition-tables.js): they describe
-- what THIS Mac built or applied, and never travel inside an edition.
-- No account foreign key: a partition id ('org' or 'artist:<account id>') can
-- outlive its artist row (a dropped partition is deleted by the applier, which
-- removes the reader row itself).

-- Writer side: the last edition built per partition. The builder reads it (read
-- only) to skip an unchanged partition; the publisher records a new build here.
CREATE TABLE IF NOT EXISTS edition_writer_state (
  partition     TEXT    PRIMARY KEY,           -- 'org' | 'artist:<account id>'
  seq           INTEGER NOT NULL,              -- monotonic per partition, starts at 1
  content_hash  TEXT    NOT NULL,              -- canonical sha256 of the edition rows + sidecars
  file_sha256   TEXT,                          -- sha256 of the gzipped edition file
  size_bytes    INTEGER,                       -- gzipped size
  writer_head   TEXT    NOT NULL,              -- newest schema file applied on the writer
  built_at      TEXT    NOT NULL
);

-- Reader side: the last edition applied per partition.
CREATE TABLE IF NOT EXISTS edition_reader_state (
  partition     TEXT    PRIMARY KEY,
  applied_seq   INTEGER NOT NULL,
  applied_at    TEXT    NOT NULL,
  writer_head   TEXT    NOT NULL,              -- the writer's schema head in that edition
  as_of_json    TEXT    NOT NULL DEFAULT '{}', -- manifest as_of: newest capture per source
  content_hash  TEXT    NOT NULL,
  row_count     INTEGER NOT NULL DEFAULT 0
);
