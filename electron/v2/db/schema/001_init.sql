-- Stage 1 initial schema.
-- Organizations, accounts, platform rows, scrape lineage, snapshots, posts, comments.
-- Current JSON stores remain the live source of truth; these tables are the migration target.

CREATE TABLE IF NOT EXISTS organizations (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  slug       TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id              TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE SET NULL,
  name            TEXT NOT NULL,
  revision        INTEGER NOT NULL DEFAULT 0,
  archived_at     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_platforms (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,
  base_platform TEXT    NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  label         TEXT,
  username      TEXT,
  page_id       TEXT,
  external_id   TEXT,
  profile_url   TEXT,
  config_json   TEXT    NOT NULL DEFAULT '{}',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  UNIQUE (account_id, platform_key)
);

CREATE INDEX IF NOT EXISTS idx_account_platforms_account_base
  ON account_platforms (account_id, base_platform);

CREATE TABLE IF NOT EXISTS scrape_runs (
  id            TEXT PRIMARY KEY,
  account_id    TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  platform_key  TEXT,
  base_platform TEXT,
  run_type      TEXT    NOT NULL,
  status        TEXT    NOT NULL,
  started_at    TEXT    NOT NULL,
  finished_at   TEXT,
  duration_ms   INTEGER,
  error_message TEXT,
  meta_json     TEXT    NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_scrape_runs_account_started
  ON scrape_runs (account_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_scrape_runs_platform_started
  ON scrape_runs (platform_key, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_scrape_runs_status_started
  ON scrape_runs (status, started_at DESC);

CREATE TABLE IF NOT EXISTS raw_scrape_results (
  id              INTEGER PRIMARY KEY,
  run_id          TEXT    NOT NULL REFERENCES scrape_runs(id) ON DELETE CASCADE,
  account_id      TEXT,
  platform_key    TEXT    NOT NULL,
  base_platform   TEXT    NOT NULL,
  raw_json        TEXT    NOT NULL,
  normalized_json TEXT,
  captured_at     TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_raw_scrape_results_run
  ON raw_scrape_results (run_id);
CREATE INDEX IF NOT EXISTS idx_raw_scrape_results_account_platform
  ON raw_scrape_results (account_id, platform_key, captured_at DESC);

CREATE TABLE IF NOT EXISTS daily_snapshots (
  id                    INTEGER PRIMARY KEY,
  account_id            TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key          TEXT    NOT NULL,
  base_platform         TEXT    NOT NULL,
  snapshot_date         TEXT    NOT NULL,
  scraped_at            TEXT    NOT NULL,
  followers             INTEGER,
  following             INTEGER,
  total_posts           INTEGER,
  monthly_listeners     INTEGER,
  listeners             INTEGER,
  engagement_rate       REAL,
  avg_likes             REAL,
  avg_comments          REAL,
  avg_views             REAL,
  recent_posts_sampled  INTEGER,
  payload_json          TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, platform_key, snapshot_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_snapshots_account_date
  ON daily_snapshots (account_id, snapshot_date DESC);
CREATE INDEX IF NOT EXISTS idx_daily_snapshots_account_platform_scraped
  ON daily_snapshots (account_id, platform_key, scraped_at DESC);

CREATE TABLE IF NOT EXISTS posts (
  id               INTEGER PRIMARY KEY,
  account_id       TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key     TEXT    NOT NULL,
  base_platform    TEXT    NOT NULL,
  external_post_id TEXT    NOT NULL,
  canonical_key    TEXT    NOT NULL,
  post_type        TEXT,
  caption          TEXT,
  title            TEXT,
  description      TEXT,
  url              TEXT,
  published_at     TEXT,
  indexed_at       TEXT    NOT NULL,
  deleted_at       TEXT,
  payload_json     TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, platform_key, external_post_id),
  UNIQUE (canonical_key)
);

CREATE INDEX IF NOT EXISTS idx_posts_account_published
  ON posts (account_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_account_indexed
  ON posts (account_id, indexed_at DESC);

CREATE TABLE IF NOT EXISTS post_metric_points (
  id              INTEGER PRIMARY KEY,
  post_id         INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  captured_at     TEXT    NOT NULL,
  likes           INTEGER,
  comments        INTEGER,
  views           INTEGER,
  shares          INTEGER,
  saves           INTEGER,
  engagement_rate REAL,
  payload_json    TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (post_id, captured_at)
);

CREATE INDEX IF NOT EXISTS idx_post_metric_points_captured
  ON post_metric_points (captured_at DESC);

CREATE TABLE IF NOT EXISTS comments (
  id                  INTEGER PRIMARY KEY,
  account_id          TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key        TEXT    NOT NULL,
  base_platform       TEXT    NOT NULL,
  post_id             INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  external_comment_id TEXT    NOT NULL,
  author_name         TEXT,
  text                TEXT,
  posted_at           TEXT,
  captured_at         TEXT    NOT NULL,
  payload_json        TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (platform_key, external_comment_id, captured_at)
);

CREATE INDEX IF NOT EXISTS idx_comments_account_captured
  ON comments (account_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_post_captured
  ON comments (post_id, captured_at DESC);
