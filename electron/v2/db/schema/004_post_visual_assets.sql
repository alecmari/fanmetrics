-- Stage 4: persistent visual assets per post.
-- Stores small, opaque image BLOBs (currently just the first frame extracted
-- by Creative Analysis) keyed by (post_id, asset_type). Lives inside
-- fanmetrics.sqlite so it travels with workspace export/import.
--
-- Cascades on post deletion. Insert-only at the write-model layer so a
-- reanalysis never overwrites an existing asset.

CREATE TABLE IF NOT EXISTS post_visual_assets (
  post_id      INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  asset_type   TEXT    NOT NULL,
  mime_type    TEXT    NOT NULL,
  width        INTEGER,
  height       INTEGER,
  byte_size    INTEGER NOT NULL,
  sha256       TEXT,
  bytes        BLOB    NOT NULL,
  source       TEXT    NOT NULL,
  generated_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (post_id, asset_type)
);

CREATE INDEX IF NOT EXISTS idx_post_visual_assets_asset_type
  ON post_visual_assets (asset_type);
