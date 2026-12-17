-- Migration 034: connection_freshness — per-connection, per-peer last-capture
-- heartbeat for the Coordination & Freshness Board (Phase 7).
--
-- ADDITIVE ONLY. Runs once per DB inside migrate.js' own transaction wrapper.
-- Do NOT add BEGIN/COMMIT/SAVEPOINT here — the runner owns the transaction.
-- Idempotence comes from the schema_migrations ledger, not self-guarded SQL;
-- the bare CREATE TABLE / CREATE INDEX IF NOT EXISTS form matches 031/032/033.
--
-- This is a NEW table (PK account_id, platform_key, peer_id) — distinct from
-- 032's `sync_connection_freshness` (PK account_id, platform_key), which carries
-- a single collapsed last-captured row, not the per-peer heartbeat history the
-- board folds across teammates. The two coexist; do NOT confuse or merge them.
--
-- FK NOTE (BLOCKER FIX — §1.1): pragmas.js sets PRAGMA foreign_keys = ON. A FK
-- from connection_freshness.account_id -> accounts(id) would REJECT a heartbeat
-- that references an artist not yet merged locally (a new artist created on peer
-- B). Therefore connection_freshness carries NO foreign keys at all — it is
-- cross-machine merge data keyed by natural identity, exactly like the
-- append-only time-series tables. Display grouping derives from a LIVE JOIN on
-- account_platforms (see freshness-board-read-model.js); a heartbeat whose
-- account_platforms parent is absent simply renders as archived/omitted.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS connection_freshness (
  -- natural key parts (cross-machine identity; local INTEGER ids never travel)
  account_id              TEXT    NOT NULL,        -- NO FK (see note); cross-machine merge key
  platform_key            TEXT    NOT NULL,
  peer_id                 TEXT    NOT NULL,        -- which peer produced THIS heartbeat
  -- denormalized HINT for display lanes only; NO FK (persona may not be merged
  -- yet). Grouping ALWAYS re-derives from account_platforms.persona_id, never
  -- from this hint.
  persona_id              TEXT,
  base_platform           TEXT    NOT NULL,        -- folded base service (getBaseService)
  -- freshness payload
  last_captured_synced_at TEXT    NOT NULL,        -- canonical ISO UTC (synced clock); the capture instant
  source_tier             TEXT    NOT NULL,        -- 'social' | 'streaming' | 'pitching' (authoritative tier)
  source_origin           TEXT    NOT NULL,        -- freshness-only enum (see CHECK)
  capture_outcome         TEXT    NOT NULL DEFAULT 'ok',  -- 'ok' | 'empty' | 'error' (disambiguates row_count=0)
  row_count               INTEGER NOT NULL DEFAULT 0,     -- rows captured (display only; rides ENCRYPTED delta)
  last_run_id             TEXT,                    -- scrape_runs.id / capture runId for drill-through
  updated_synced_at       TEXT    NOT NULL,        -- when THIS row was last written/merged (synced clock)
  PRIMARY KEY (account_id, platform_key, peer_id),
  -- Freshness-only enum. DELIBERATELY DISTINCT from migration 009's
  -- stream_imports.source_origin {'imported'|'api'|'passive'}: social scrapes
  -- have NO stream_imports row, so this column introduces a NEW value 'scrape'
  -- that does not exist in 009. Do NOT import or reuse 009's set here.
  CHECK (source_origin IN ('scrape', 'api', 'passive', 'imported'))
);

CREATE INDEX IF NOT EXISTS idx_connection_freshness_account
  ON connection_freshness (account_id, platform_key);

CREATE INDEX IF NOT EXISTS idx_connection_freshness_persona
  ON connection_freshness (persona_id)
  WHERE persona_id IS NOT NULL;
