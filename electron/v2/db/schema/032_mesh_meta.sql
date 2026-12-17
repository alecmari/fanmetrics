-- Migration 032: local mesh metadata.
--
-- These tables are local control state only. Analytics remains in the existing
-- app tables; cloud coordination lives in Supabase. New peer seed import must
-- reset identity/watermark/applied/freshness tables and preserve tombstones.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS mesh_org (
  org_id TEXT PRIMARY KEY,
  owner_peer_id TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}'
);

-- TODO(legal-firewall): FUTURE: before this app is used by anyone managing a
-- second company's artists, implement the conflicting-org_id pause +
-- per-entity exclusion (platform-ToS legal firewall).

CREATE TABLE IF NOT EXISTS sync_local_identity (
  id TEXT PRIMARY KEY CHECK (id = 'self'),
  peer_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT '',
  schema_version INTEGER NOT NULL DEFAULT 0,
  paired_at TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS sync_peers (
  peer_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT '',
  schema_version INTEGER,
  last_seen_at TEXT,
  first_seen_at TEXT NOT NULL,
  is_current_member INTEGER NOT NULL DEFAULT 1,
  revoked_at TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_sync_peers_org_member
  ON sync_peers (org_id, is_current_member, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS sync_watermarks (
  peer_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  watermark_clock TEXT NOT NULL,
  watermark_token TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (peer_id, table_name)
);

CREATE TABLE IF NOT EXISTS sync_applied_blobs (
  blob_hash TEXT PRIMARY KEY,
  producer_peer_id TEXT NOT NULL,
  producer_schema_version INTEGER NOT NULL,
  storage_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  byte_size INTEGER,
  applied_at TEXT NOT NULL,
  row_count INTEGER,
  payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_sync_applied_blobs_producer
  ON sync_applied_blobs (producer_peer_id, applied_at DESC);

CREATE TABLE IF NOT EXISTS sync_connection_freshness (
  account_id TEXT NOT NULL,
  platform_key TEXT NOT NULL,
  last_captured_at TEXT,
  last_captured_by TEXT,
  last_synced_at TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (account_id, platform_key)
);

CREATE INDEX IF NOT EXISTS idx_sync_connection_freshness_captured
  ON sync_connection_freshness (last_captured_at DESC);

CREATE TABLE IF NOT EXISTS sync_deferred_ops (
  id INTEGER PRIMARY KEY,
  table_name TEXT NOT NULL,
  natural_key TEXT NOT NULL,
  op_json TEXT NOT NULL,
  sync_clock TEXT NOT NULL,
  origin_peer_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_deferred_ops_table_key
  ON sync_deferred_ops (table_name, natural_key);

CREATE TABLE IF NOT EXISTS sync_oplog (
  id INTEGER PRIMARY KEY,
  table_name TEXT NOT NULL,
  natural_key TEXT NOT NULL,
  op TEXT NOT NULL,
  sync_clock TEXT NOT NULL,
  origin_peer_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_oplog_clock
  ON sync_oplog (sync_clock, id);

CREATE INDEX IF NOT EXISTS idx_sync_oplog_table_clock
  ON sync_oplog (table_name, sync_clock);
