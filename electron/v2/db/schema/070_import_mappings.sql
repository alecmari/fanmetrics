-- Migration 070: remembered spreadsheet mappings and undoable import batches
-- (PLAN-1.7 §4.2 "Old spreadsheet history", decision D-17-3, 1.7 data
-- foundation 2026-10-01).
--
-- ADDITIVE ONLY, re-runnable. No transaction control (the runner wraps it).
--
-- LOCAL_ONLY (D-17-1).
--
-- KEY DECISIONS
--   * import_mappings: signature = sha256 of the normalized header list (lower
--     case, trimmed, whitespace collapsed), SORTED: a sorted multiset, so column order
--     does not matter. mapping_json is the owner's choice keyed by NORMALIZED header
--     name -> metric; the next file with the same headers reuses it.
--   * import_batches + import_batch_rows: every row an import creates is
--     recorded by table and primary key (pk_json), never by rowid (VACUUM can
--     renumber a rowid). Undo deletes exactly those rows (only those still
--     unchanged, by row_hash) in one transaction and stamps undone_at; a second Undo is a no-op.

CREATE TABLE IF NOT EXISTS import_mappings (
  signature     TEXT NOT NULL PRIMARY KEY CHECK (length(signature) = 64),
  headers_json  TEXT NOT NULL,
  mapping_json  TEXT NOT NULL,
  account_id    TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  use_count     INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  last_used_at  TEXT
);

CREATE TABLE IF NOT EXISTS import_batches (
  id                 TEXT NOT NULL PRIMARY KEY,
  kind               TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 60),
  account_id         TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  mapping_signature  TEXT,
  source_name        TEXT,
  file_sha           TEXT,
  row_count          INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL,
  undone_at          TEXT
);

CREATE INDEX IF NOT EXISTS idx_import_batches_account ON import_batches (account_id, created_at);

CREATE TABLE IF NOT EXISTS import_batch_rows (
  id          INTEGER PRIMARY KEY,
  batch_id    TEXT NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  table_name  TEXT NOT NULL,
  pk_json     TEXT NOT NULL,
  -- The row as the import inserted it (JSON, columns in table order) and its sha256. Undo
  -- deletes a row only while it still hashes the same: a later upsert by the scraper, or a
  -- reused rowid, makes it a different row and it is KEPT (a capture cannot be collected again).
  row_json    TEXT NOT NULL,
  row_hash    TEXT NOT NULL CHECK (length(row_hash) = 64),
  UNIQUE (batch_id, table_name, pk_json)
);
