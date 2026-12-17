-- Stage 2: creative analysis persistence.
-- `creative_analysis_jobs` tracks every queued/running/finished analysis attempt
-- so the UI can show progress chips and history. `creative_post_analyses` holds
-- the latest analysis payload per post (one row per post, upsert on completion).
-- Raw downloaded video files are NEVER persisted — only JSON payloads.

CREATE TABLE IF NOT EXISTS creative_analysis_jobs (
  id              TEXT    PRIMARY KEY,
  account_id      TEXT    REFERENCES accounts(id) ON DELETE SET NULL,
  post_id         INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  canonical_key   TEXT,
  provider        TEXT    NOT NULL,
  mode            TEXT    NOT NULL,
  model           TEXT,
  status          TEXT    NOT NULL,
  progress_label  TEXT,
  requested_at    TEXT    NOT NULL,
  started_at      TEXT,
  finished_at     TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  pid             INTEGER,
  error_message   TEXT,
  options_json    TEXT    NOT NULL DEFAULT '{}',
  telemetry_json  TEXT    NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_creative_jobs_account_status
  ON creative_analysis_jobs (account_id, status);
CREATE INDEX IF NOT EXISTS idx_creative_jobs_post
  ON creative_analysis_jobs (post_id);
CREATE INDEX IF NOT EXISTS idx_creative_jobs_status_requested
  ON creative_analysis_jobs (status, requested_at DESC);

CREATE TABLE IF NOT EXISTS creative_post_analyses (
  id                    TEXT    PRIMARY KEY,
  post_id               INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id            TEXT    REFERENCES accounts(id) ON DELETE SET NULL,
  provider              TEXT    NOT NULL,
  mode                  TEXT    NOT NULL,
  model                 TEXT,
  status                TEXT    NOT NULL,
  final_validation_ok   INTEGER NOT NULL DEFAULT 0,
  analysis_status       TEXT,
  payload_json          TEXT    NOT NULL DEFAULT '{}',
  memory_json           TEXT    NOT NULL DEFAULT '{}',
  evidence_json         TEXT    NOT NULL DEFAULT '{}',
  warnings_json         TEXT    NOT NULL DEFAULT '[]',
  source_deleted_at     TEXT,
  analyzed_at           TEXT,
  created_at            TEXT    NOT NULL,
  updated_at            TEXT    NOT NULL,
  input_hash            TEXT,
  UNIQUE (post_id)
);

CREATE INDEX IF NOT EXISTS idx_creative_analyses_account
  ON creative_post_analyses (account_id, analyzed_at DESC);
