-- Migration 043: sync_outbox + sync_outbox_watermark.
--
-- Stage 2.11 (`docs/alpha/STAGE-2.11-OUTBOX-CONTRACT-v1.md`). The transactional
-- publish outbox for the local-first sync design. There is no prior outbox
-- implementation in this tree; `electron/mesh/**` defines its own
-- `sync_oplog` / `sync_watermarks` shape but ADR-001 marks it "do not reuse as
-- Alpha transport" — nothing here imports it, copies its schema, or reuses its
-- table names.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). IF NOT EXISTS on every
-- statement, matching house style (001-042).
--
-- ---------------------------------------------------------------------
-- sync_outbox — append-only operation ledger.
-- ---------------------------------------------------------------------
-- One row per local mutation that must eventually publish. Rows are inserted
-- by a write-model INSIDE the SAME transaction as the local mutation they
-- describe (contract rule 1) and are never updated for their payload or
-- identity afterward (rule 2) — the only columns any code ever UPDATEs after
-- insert are the reserved delivery-state columns below the payload block.
--
-- `seq` is the ONE interleaved monotonic local sequence for the whole outbox
-- (rule 4) — not per-table — via INTEGER PRIMARY KEY AUTOINCREMENT, which
-- SQLite guarantees never reuses a value even after DELETE (irrelevant here
-- since rows are never deleted, but consistent with the append-only doctrine).
-- AUTOINCREMENT (not bare INTEGER PRIMARY KEY) is deliberate: it forbids
-- reuse of a rowid from a deleted row, which matters if a future stage adds a
-- retention/compaction path — ordinary INTEGER PRIMARY KEY would silently
-- recycle the highest deleted rowid and break the sequence's append-only
-- monotonicity guarantee the moment that path exists.
--
-- `operation_id` is the stable, content-derived identity (rule 3): the same
-- logical mutation re-enqueued after a crash produces the same value, so
-- `INSERT OR IGNORE` on this UNIQUE column is what makes enqueue idempotent
-- across a retried caller. It is computed by `electron/v2/sync/outbox.js`
-- from `src/shared/dedup-key.js`'s own pinned F-SEP byte and sha256 recipe
-- (reused, not reinvented) — this schema stores the result; it derives
-- nothing.
--
-- `parent_operation_id` is lineage AND a gate (round-2 ruling R2), corrected
-- from this comment's earlier claim that ascending-`seq` draining alone was
-- sufficient — it is not, once more than one batch can be open at a time.
-- `electron/v2/sync/outbox.js`'s `reserveBatch` refuses to reserve a row
-- whose `parent_operation_id` names a row that is not yet `acked` (a child is
-- reservable only after its parent is acked), and `recordBatchResults`
-- cascades an operation's dead-lettering to every descendant, transitively,
-- so a child never waits forever behind a parent that will never publish. A
-- write-model still always enqueues a parent operation before the child
-- operation that depends on it, in the same transaction, so the parent
-- always receives the lower `seq` — but ordering is enforced by the gate, not
-- by `seq` order alone.
--
-- `payload_json` is the immutable operation body (the row's content at
-- enqueue time, or the specific column transition for an update op).
--
-- Reserved delivery-state columns (the ONLY columns ever UPDATEd after
-- insert):
--   status            pending → in_flight → acked | dead_letter
--   attempt_count     bounded-retry counter (rule 5)
--   last_error        last failure reason, for dead-letter visibility (rule 6)
--   first_attempt_at / last_attempt_at
--   reserved_at / reserved_by   drain-batch reservation (rule 11)
--   acked_at          idempotent receipt time (rule 7)
--   dead_lettered_at  terminal-state time (rule 5) — the row is NEVER deleted.
--   recovery_count    ADDITIVE (round-2 ruling N2). Counts how many times
--                     `recoverInFlight` found this row still `in_flight`
--                     after an abrupt restart and returned it to `pending`.
--                     This is deliberately NOT a retry/delivery-attempt
--                     charge (N2: no delivery attempt occurred, and charging
--                     one would risk dead-lettering healthy work after an
--                     unrelated crash) — it exists only so a payload that
--                     reliably kills the process during delivery, looping
--                     forever, leaves visible evidence on the dead-letter
--                     surface instead of none.
--
-- ── 042/043/044 ARE FROZEN AS OF THE FU-SY-6 MERGE ─────────────────────────
--
-- CORRECTION OF A FALSE PREMISE. This header used to claim that "Migration 043
-- has never been applied to a real database … so amending the table definition
-- in place is correct". That was wrong, and it was wrong in the most dangerous
-- direction. An IDENTICAL-SHAPE ghost of 043 WAS applied to the owner device:
-- the `schema_migrations` ledger row is present and the `recovery_count` column
-- is present, verified READ-ONLY on 2026-08-09. The runner therefore SKIPS this
-- file on that machine forever. Any in-place amendment made from here on would
-- land in the tree and never in the database, and nothing would say so.
--
-- THE RULE, FROM THIS MERGE ONWARD. 042, 043 and 044 are FROZEN. Their eight
-- tables —
--     observations, import_runs, subject_tombstones,
--     sync_outbox, sync_outbox_watermark,
--     sync_pull_cursor, sync_local_receipts, sync_pull_quarantine
-- — may not be altered by editing these three files. Every change to any of
-- them must arrive as a NEW 045+ migration, which is the only form a device
-- that already carries the ledger rows can actually apply.
--
-- This is enforced, not merely asked for: tests pin the bytes of all three
-- files, and electron/v2/db/migrate.js's MIG-2 audit warns loudly whenever an
-- already-applied file's DDL stops matching the live sqlite_master.
-- ───────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sync_outbox (
  seq                   INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id          TEXT    NOT NULL,
  table_name            TEXT    NOT NULL,
  row_id                TEXT    NOT NULL,
  op_kind               TEXT    NOT NULL,
  payload_json          TEXT    NOT NULL,
  parent_operation_id   TEXT,
  status                TEXT    NOT NULL DEFAULT 'pending',
  attempt_count         INTEGER NOT NULL DEFAULT 0,
  last_error            TEXT,
  first_attempt_at      TEXT,
  last_attempt_at       TEXT,
  reserved_at           TEXT,
  reserved_by           TEXT,
  acked_at              TEXT,
  dead_lettered_at      TEXT,
  recovery_count        INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT    NOT NULL,
  CHECK (status IN ('pending', 'in_flight', 'acked', 'dead_letter')),
  CHECK (length(operation_id) > 0),
  CHECK (length(table_name) > 0)
);

-- Stable identity is unique so re-enqueuing the same logical mutation after a
-- crash is a harmless no-op (`INSERT OR IGNORE`), never a second row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_outbox_operation_id
  ON sync_outbox (operation_id);

-- Batch reservation and drain both scan pending rows in seq order.
CREATE INDEX IF NOT EXISTS idx_sync_outbox_status_seq
  ON sync_outbox (status, seq);

-- The dead-letter IPC surface enumerates by dead_lettered_at, newest first.
CREATE INDEX IF NOT EXISTS idx_sync_outbox_dead_letter
  ON sync_outbox (dead_lettered_at)
  WHERE status = 'dead_letter';

-- ---------------------------------------------------------------------
-- sync_outbox_watermark — single-row cursor of the highest CONSECUTIVELY
-- drained seq.
-- ---------------------------------------------------------------------
-- Advances ONLY after the corresponding commit is observed (rule 10) — never
-- optimistically before. `electron/v2/sync/outbox.js` is the only writer, and
-- it advances this value strictly forward, inside the same `BEGIN IMMEDIATE`
-- transaction as the delivery-result rows it is derived from (rule 11).
CREATE TABLE IF NOT EXISTS sync_outbox_watermark (
  id                INTEGER PRIMARY KEY CHECK (id = 1),
  last_drained_seq  INTEGER NOT NULL DEFAULT 0,
  updated_at        TEXT
);

INSERT OR IGNORE INTO sync_outbox_watermark (id, last_drained_seq, updated_at)
  VALUES (1, 0, NULL);
