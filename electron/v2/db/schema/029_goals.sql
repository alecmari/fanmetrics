-- Migration 029: goals — artist-configured goal tracking (the ★ flagship).
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-028.
--
-- PREREQUISITE: the shared marker engine (read-models/_text-match.js) + migration
-- 028 (post_release_links) — used by the content_cadence #tag sub-variant only;
-- the plain cadence/placement/metric types do not need them.
--
-- THE FEATURE THIS ENABLES
--   Goals v1 (3 types per RESOLVED DECISIONS):
--     content_cadence   — post N times per week/month (optional #tag campaign variant)
--     placement_target  — land N accepted playlist placements by a deadline
--     metric_target     — reach a follower/listener LEVEL by a deadline
--   The read model (goals-read-model.js) computes live progress; the DB stores
--   only the FIRST window anchor — the rolling window auto-advances at read time.
--
-- CANONICAL COLUMN SET = GOALS-SPEC §2.2 (+ payload_json per §12). RECONCILE §D
-- retires the ENGINE.md draft (goal_type/target_value/period/target_date/achieved_at).
--
-- KEY DECISIONS (one per column, house convention)
--   * account_id FK (CASCADE) — artist-scoped, never global; cheap account-wide reads.
--   * type ∈ {'content_cadence','placement_target','metric_target'} — drives the
--     evaluation branch in computeGoalProgress and the renderer card variant.
--   * title TEXT NOT NULL — user-authored card headline (form requires it).
--   * target INTEGER NOT NULL — cadence N / placement count / metric threshold.
--   * window_unit ∈ {'week','month','deadline'} NOT NULL — 'week'/'month' = rolling
--     cadence window (auto-advances from today); 'deadline' = fixed end at window_anchor.
--   * window_anchor TEXT 'YYYY-MM-DD' NOT NULL — the FIRST window's start (cadence) or
--     the deadline date (placement/metric). The DB stores ONLY this; the read model
--     derives the current rolling window from window_unit + today.
--   * marker TEXT NOT NULL DEFAULT '' — configured #tag at creation for the cadence
--     sub-variant (snapshot; artist can change convention later). '' = none.
--   * platform TEXT NOT NULL DEFAULT '' — platform_key scope; '' = cross-platform.
--     Participates in the UNIQUE key (stored '' never NULL — NULL-distinct safety).
--   * metric_key TEXT NOT NULL DEFAULT '' — 'followers'|'monthly_listeners' for
--     metric_target; '' otherwise. Participates in the UNIQUE key (same '' trap as
--     release_geo.code / release_insights.period).
--   * baseline_value INTEGER NULL — metric LEVEL captured at creation (metric_target
--     only); progress is travel from baseline → target, never absolute level, so a
--     goal starting near target doesn't show a misleading near-full ring. NULL else.
--   * baseline_at TEXT NULL — ISO-8601 when the baseline was read. NULL for non-metric.
--   * status ∈ {'active','achieved','archived'} — active = in-flight; achieved =
--     completed; archived = user-dismissed. Soft-delete only (no hard deletes).
--     (v1: the read model computes the achieved/on_track/behind/no_data DISPLAY
--     status live each load; persistence of the achieved flip is deferred so no
--     write happens inside a read handler — the displayed status is always correct.)
--   * created_at TEXT NOT NULL — ISO-8601; also the placement/metric window start.
--   * archived_at TEXT NULL — ISO-8601 set when status flips to 'archived'/'achieved';
--     NULL while active.
--   * payload_json TEXT NOT NULL DEFAULT '{}' — free-form extras (notes, Artist-mode
--     copy override) without a new migration (house rule #8).
--   * UNIQUE (account_id, type, platform, metric_key, window_unit, window_anchor) —
--     prevents two identical goals for one artist. window_unit is INCLUDED (the
--     BUILD-PLAN §2 reconciliation fix) so "post 3×/WEEK on TikTok" and "post
--     10×/MONTH on TikTok" — same type/platform/metric_key=''/window_anchor=today —
--     do NOT collide. platform/metric_key/window_unit are '' or a real token (never
--     NULL) so the unique key engages (SQLite NULL-distinct trap).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS goals (
  id             INTEGER PRIMARY KEY,
  account_id     TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type           TEXT    NOT NULL,            -- 'content_cadence'|'placement_target'|'metric_target'
  title          TEXT    NOT NULL,            -- user-authored card headline
  target         INTEGER NOT NULL,            -- cadence N / placement count / metric threshold
  window_unit    TEXT    NOT NULL,            -- 'week'|'month'|'deadline'
  window_anchor  TEXT    NOT NULL,            -- 'YYYY-MM-DD' first-window start OR deadline
  marker         TEXT    NOT NULL DEFAULT '', -- configured #tag (cadence sub-variant); '' = none
  platform       TEXT    NOT NULL DEFAULT '', -- platform_key scope; '' = cross-platform
  metric_key     TEXT    NOT NULL DEFAULT '', -- 'followers'|'monthly_listeners'; '' = n/a
  baseline_value INTEGER,                     -- metric level at creation (metric_target); NULL else
  baseline_at    TEXT,                        -- ISO-8601 baseline capture time; NULL else
  status         TEXT    NOT NULL DEFAULT 'active', -- 'active'|'achieved'|'archived'
  created_at     TEXT    NOT NULL,            -- ISO-8601
  archived_at    TEXT,                        -- ISO-8601 when achieved/archived; NULL while live
  payload_json   TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, type, platform, metric_key, window_unit, window_anchor)
);

CREATE INDEX IF NOT EXISTS idx_goals_account_status
  ON goals (account_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_goals_account_type
  ON goals (account_id, type, platform);
