-- Migration 072: event sheet facts, answered "same gig?" questions, milestone
-- task templates (PLAN-1.7 §4.3 / §4.6; the 1.7 calendar + event mocks,
-- alignment gaps BG9 / BG10 / BG12 / BG13 / BG14, 2026-10-01).
--
-- ADDITIVE ONLY, re-runnable (CREATE ... IF NOT EXISTS and INSERT OR IGNORE
-- only; no ALTER, so the newest file can be applied twice). No transaction
-- control (the runner wraps it). Depends on 066 (events) and 069
-- (task_templates).
--
-- LOCAL_ONLY (D-17-1), like every 1.7 events table.
--
-- KEY DECISIONS
--   * event_details: side facts of one events row, 1:1 by event id. A side
--     table rather than new events columns: ALTER TABLE ADD COLUMN cannot be
--     re-run, and 066's CHECK on provider_status cannot be widened without a
--     rebuild of a table other rows point at.
--       billed_as      what a listing calls the act ("Frost and Feathers"): an
--                      account id or a free label. The artist stays account_id.
--       milestone      the kind of a release_milestone event.
--       artist_reason  why a calendar row got its artist: 'title_rule' (a
--                      phrase rule), 'calendar' (the calendar's artist) or
--                      'title_name' (an artist named in the title). Only the
--                      two title reasons are a GUESS the sheet captions.
--       provider_hold  Google said status 'tentative' (a hold): shown, but
--                      never in Next up, chart markers or report counts.
--     "Counts toward" is NOT stored: it is derived from the layer.
--   * event_dupe_dismissals: pairs the owner answered "not the same" / "keep
--     both", by group id, a_id < b_id. No FK: an answer outlives a delete.
--   * task_template_details: 069's scope CHECK allows show / assistant /
--     general only. A milestone (pre-save) template is stored as scope
--     'general' with applies_to 'milestone'; covered_by 'listings' marks a
--     show template the sheet's listing checklist already covers.

CREATE TABLE IF NOT EXISTS event_details (
  event_id       TEXT NOT NULL PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  billed_as      TEXT CHECK (billed_as IS NULL OR length(billed_as) BETWEEN 1 AND 200),
  milestone      TEXT CHECK (milestone IS NULL OR milestone IN ('out', 'presave_opens', 'window_opens', 'window_closes', 'other')),
  artist_reason  TEXT CHECK (artist_reason IS NULL OR artist_reason IN ('title_rule', 'calendar', 'title_name')),
  provider_hold  INTEGER NOT NULL DEFAULT 0 CHECK (provider_hold IN (0, 1)),
  updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS event_dupe_dismissals (
  a_id        TEXT NOT NULL CHECK (length(a_id) BETWEEN 1 AND 128),
  b_id        TEXT NOT NULL CHECK (length(b_id) BETWEEN 1 AND 128),
  created_at  TEXT NOT NULL,
  PRIMARY KEY (a_id, b_id),
  CHECK (a_id < b_id)
);

CREATE TABLE IF NOT EXISTS task_template_details (
  template_id  TEXT NOT NULL PRIMARY KEY REFERENCES task_templates(id) ON DELETE CASCADE,
  applies_to   TEXT CHECK (applies_to IS NULL OR applies_to IN ('milestone')),
  covered_by   TEXT CHECK (covered_by IS NULL OR covered_by IN ('listings')),
  created_at   TEXT NOT NULL
);

-- Pre-save tasks, due relative to the release day: the release the milestone
-- event names (tasks-recurrence applyTemplatesToEvent), else its own day.
INSERT OR IGNORE INTO task_templates (id, name, scope, assignee_role, recurrence_json, builtin, sort_order, created_at, updated_at) VALUES
  ('builtin-milestone-presave-link',  'Set up the pre-save link', 'general', 'assistant', '{"freq":"event_offset","offsetDays":-28}', 1, 70, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('builtin-milestone-presave-share', 'Share the pre-save',       'general', 'assistant', '{"freq":"event_offset","offsetDays":-21}', 1, 80, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('builtin-milestone-presave-nudge', 'Pre-save reminder post',   'general', 'assistant', '{"freq":"event_offset","offsetDays":-7}',  1, 90, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('builtin-milestone-out-post',      'Release-day post',         'general', 'assistant', '{"freq":"event_offset","offsetDays":0}',   1, 95, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');

INSERT OR IGNORE INTO task_template_details (template_id, applies_to, covered_by, created_at) VALUES
  ('builtin-milestone-presave-link',  'milestone', NULL, '2026-10-01T00:00:00.000Z'),
  ('builtin-milestone-presave-share', 'milestone', NULL, '2026-10-01T00:00:00.000Z'),
  ('builtin-milestone-presave-nudge', 'milestone', NULL, '2026-10-01T00:00:00.000Z'),
  ('builtin-milestone-out-post',      'milestone', NULL, '2026-10-01T00:00:00.000Z');

-- Only when 069's built-in listings template is there (it always is after 069).
INSERT OR IGNORE INTO task_template_details (template_id, applies_to, covered_by, created_at)
  SELECT id, NULL, 'listings', '2026-10-01T00:00:00.000Z' FROM task_templates WHERE id = 'builtin-show-listings';
