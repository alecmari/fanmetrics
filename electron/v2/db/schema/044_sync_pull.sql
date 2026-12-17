-- Migration 044: sync_pull_cursor + sync_local_receipts + sync_pull_quarantine.
--
-- Stage 2.13 — the PULL half of the hand-rolled sync engine
-- (`docs/alpha/INTERNAL-OPERATIONAL-PLAN.md` §2.5 items 3, 6, 7, 8), the
-- counterpart to 043's push outbox. The 044 slot is the one
-- `docs/alpha/STAGE-2.11-OUTBOX-CONTRACT-v1.md` reserved for this unit; it was
-- verified unused at this builder's starting SHA before this file was written.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). IF NOT EXISTS on every
-- statement, matching house style (001-043).
--
-- NOTHING HERE MIRRORS THE CLOUD. These three tables are device-local
-- bookkeeping about a conversation with the cloud — a cursor, a set of
-- acknowledgement receipts, and a refusal ledger. No cloud row is copied into
-- any of them, and `observations` remains the ONE place a pulled observation
-- lands (through electron/v2/write-models/observations.js's
-- `applyCloudObservation` seam, which is the only legal cloud-apply entry).
-- The never-publish list (electron/v2/sync/never-publish.js) is two-sided and
-- fail-closed — `observations` is the only publishable table — so all three
-- tables below are already unpublishable without being enumerated anywhere:
-- a table on neither list is refused with E_OUTBOX_TABLE_NOT_PERMITTED.
--
-- ---------------------------------------------------------------------
-- sync_pull_cursor — the per-org "highest server revision applied" cursor.
-- ---------------------------------------------------------------------
-- §2.5 item 6, verbatim: "Pull = where org_id in (my orgs) and rev >
-- :last_seen_rev order by rev, server-assigned monotonic per-org rev, never
-- wall-clock." `last_seen_rev` is therefore a SERVER-ASSIGNED value this
-- device only ever COPIES — it is allocated by
-- `sync_ingest.allocate_server_rev` (supabase/platform-migrations/0005) from a
-- per-org commit-ordered counter and stamped onto the row by a trigger. This
-- device never mints, increments or guesses one. D1 is precisely the defect of
-- paging on a locally-derived or clock-derived cursor, so:
--
--   * there is NO timestamp column that pull decisions read. `updated_at` is
--     an operator-facing "when did we last move" breadcrumb and NOTHING reads
--     it to decide what to pull;
--   * `last_seen_rev` is INTEGER, not TEXT, so it can never accidentally hold
--     an ISO instant;
--   * the column is not named `rev` (D3: `local_rev` and `server_rev` stay
--     distinct, and no column anywhere is named bare `rev`).
--
-- ORG SCOPING. The key is TEXT rather than a FK: local `observations.org_id`
-- is nullable before enrollment (042), and a device that has not yet been
-- mapped to a cloud org still needs a well-defined cursor row rather than a
-- NULL key whose uniqueness SQLite would not enforce. The sync modules pass a
-- caller-supplied org key and substitute one explicit sentinel string when the
-- caller has no org id, so the key column is always non-empty. NO SINGLETON
-- ROW IS SEEDED (unlike 043's watermark, which is genuinely one-per-database):
-- the set of orgs is not known at migration time, and seeding a sentinel row
-- would assert an enrollment state this file cannot know. A missing row reads
-- as revision 0, which is the correct "never pulled" answer.
CREATE TABLE IF NOT EXISTS sync_pull_cursor (
  org_key        TEXT    NOT NULL PRIMARY KEY,
  last_seen_rev  INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT,
  CHECK (length(org_key) > 0),
  CHECK (last_seen_rev >= 0)
);

-- ---------------------------------------------------------------------
-- sync_local_receipts — the LOCAL half of §2.5 item 3.
-- ---------------------------------------------------------------------
-- "Local receipts: (op_id, server_rev, acked_at); on ack, set the row's
-- synced_rev." One row per outbox operation the cloud acknowledged, written by
-- electron/v2/sync/receipts.js from the push transport's ack path.
--
-- WHAT THIS IS FOR, EXACTLY: echo suppression by receipt (§2.5 item 7 — "on
-- pull, skip rows whose rev matches a held receipt"). The pull transport asks
-- this table whether a `server_rev` arriving from the cloud is one THIS device
-- put there, and skips it if so.
--
-- IT IS AN OPTIMIZATION LAYER, NOT A CORRECTNESS LAYER. The authoritative
-- replay guard is the CLOUD receipt (`public.ingest_receipts`, UNIQUE
-- (org_id, op_id), 0005), and the pull's own idempotency backstop is that a
-- pulled row whose device-minted UUID already exists locally is a no-op. A
-- missing local receipt therefore degrades an echo from "skipped cheaply" to
-- "applied idempotently and absorbed" — never to a duplicate row, and never to
-- a re-publication (`applyCloudObservation` enqueues nothing, and
-- `enqueueOperation` refuses `origin: 'cloud'` unconditionally).
--
-- `op_id` is the PRIMARY KEY and NOT a foreign key to sync_outbox: the receipt
-- outlives any future outbox retention/compaction path, and a receipt whose
-- operation row was compacted away is still a valid echo-suppression fact.
--
-- `server_rev` is NULLABLE on purpose. A cloud outcome is authoritative about
-- WHETHER the operation committed even in the (malformed-envelope) case where
-- it did not report a revision; recording the ack with a NULL revision keeps
-- the acknowledgement honest instead of inventing a number. Such a receipt
-- simply suppresses no echo — which is safe, per the paragraph above.
--
-- `row_id` is the LOCAL observations id the operation named (the value carried
-- to the cloud as `sync_id`). It is what lets the ack stamp `observations.
-- synced_at`, and it is nullable for the same reason `server_rev` is.
CREATE TABLE IF NOT EXISTS sync_local_receipts (
  op_id       TEXT    NOT NULL PRIMARY KEY,
  org_key     TEXT    NOT NULL,
  server_rev  INTEGER,
  row_id      TEXT,
  acked_at    TEXT    NOT NULL,
  CHECK (length(op_id) > 0),
  CHECK (length(org_key) > 0),
  CHECK (server_rev IS NULL OR server_rev >= 0)
);

-- The echo-suppression probe: "does this org hold a receipt for this rev?".
CREATE INDEX IF NOT EXISTS idx_sync_local_receipts_org_rev
  ON sync_local_receipts (org_key, server_rev);

-- ---------------------------------------------------------------------
-- sync_pull_quarantine — the poison-row ledger (D2's second half).
-- ---------------------------------------------------------------------
-- D2, verbatim: "poison-row quarantine so one bad row can never stall the
-- cursor". A pulled row this device cannot apply — malformed, incomplete,
-- refused by the write model, or asserting something the contract forbids
-- (a `local_only` row must never come back from the cloud at all) — is
-- recorded HERE, with its payload and a typed reason, and the cursor advances
-- PAST it. The row is neither dropped nor retried in a loop that wedges the
-- cursor forever.
--
-- HONESTY, in 043's dead-letter shape. The columns are chosen so an IPC
-- read-only surface can enumerate quarantined rows and explain each one
-- without a second lookup: what arrived (`payload_json`), why it was refused
-- (`reason_code` + `reason_detail`), where in the revision stream it sat
-- (`server_rev`), and when this device gave up on it (`quarantined_at`). Rows
-- are APPEND-ONLY and never deleted by the transport: a quarantine entry is
-- evidence of a real divergence between two devices' understanding of the
-- data, and silently expiring it would hide exactly the class of bug it
-- exists to surface.
--
-- `server_rev` is nullable because one of the refusal reasons is precisely
-- "the row did not carry a usable server revision".
CREATE TABLE IF NOT EXISTS sync_pull_quarantine (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  org_key         TEXT    NOT NULL,
  server_rev      INTEGER,
  reason_code     TEXT    NOT NULL,
  reason_detail   TEXT,
  payload_json    TEXT    NOT NULL,
  quarantined_at  TEXT    NOT NULL,
  CHECK (length(org_key) > 0),
  CHECK (length(reason_code) > 0),
  CHECK (server_rev IS NULL OR server_rev >= 0)
);

-- An operator (and a future IPC surface) enumerates newest-first, per org.
CREATE INDEX IF NOT EXISTS idx_sync_pull_quarantine_org_at
  ON sync_pull_quarantine (org_key, quarantined_at);

-- "Was revision N quarantined?" — the question asked when a value is missing
-- from the local store and the operator wants to know whether it was refused.
CREATE INDEX IF NOT EXISTS idx_sync_pull_quarantine_org_rev
  ON sync_pull_quarantine (org_key, server_rev);
