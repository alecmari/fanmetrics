-- Migration 033: generic mesh tombstones for sqlite-native hard deletes.
--
-- deleted_releases remains the release tombstone channel. accounts and
-- account_platforms delete via accounts.json/tombstones.json, not sqlite.
-- goals use soft-delete status, so no hard-delete tombstone is needed.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sync_tombstones (
  id TEXT PRIMARY KEY,
  table_name TEXT NOT NULL,
  natural_key TEXT NOT NULL,
  account_id TEXT,
  deleted_at TEXT NOT NULL,
  origin_peer_id TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE (table_name, natural_key)
);

CREATE INDEX IF NOT EXISTS idx_sync_tombstones_account
  ON sync_tombstones (account_id, table_name);

CREATE INDEX IF NOT EXISTS idx_sync_tombstones_deleted_at
  ON sync_tombstones (deleted_at DESC);
