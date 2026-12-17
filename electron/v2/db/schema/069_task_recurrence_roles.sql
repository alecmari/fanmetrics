-- Migration 069: Journal tasks gain roles, recurrence and templates
-- (PLAN-1.7 §4.6, decision D-17-3, 1.7 data foundation 2026-10-01).
--
-- ADDITIVE ONLY, re-runnable. No transaction control (the runner wraps it).
--
-- EXTEND, DON'T DUPLICATE. A task is still a journal_notes row (058,
-- kind = 'task'). Its new facts live in a 1:1 side table keyed by the note id,
-- not in new journal_notes columns, because:
--   * a bare ALTER TABLE ... ADD COLUMN is not re-runnable (the 058 lesson:
--     tests/mig-2-ghost-audit re-runs the newest file), and a fourth rebuild of
--     journal_notes is more risk than this needs;
--   * journal_task_meta.note_id has NO foreign key on purpose: 058's rebuild
--     idiom (RENAME aside, DROP) would re-point a FK at the renamed table and
--     the DROP would cascade into these rows. The write model only writes meta
--     for a live task, and the read model joins, so an orphan is never shown.
--
-- KEY DECISIONS
--   * assignee_role: 'assistant' | 'manager' | 'custom' (+ assignee_label for
--     the custom name). NULL = unassigned.
--   * recurrence_json (RRULE-lite), validated by the write model:
--       {"freq":"weekly","byDay":0..6}            (0 = Sunday)
--       {"freq":"monthly","byMonthDay":1..31}     (clamped to the month's end)
--       {"freq":"event_offset","offsetDays":-3}   (relative to event_id's day)
--   * series_id + occurrence_day: each generated occurrence is its own task;
--     UNIQUE (series_id, occurrence_day) means generating twice adds nothing.
--   * offset_days: set on a task that sits N days from its event; reconcileEventTasks
--     moves it when the event moves (occurrence_day is the pinned day it last wrote;
--     a due day the owner edited by hand detaches the task instead of being reverted). flagged_at/flag_reason mark an open
--     task whose event was deleted or cancelled, or the newer of two open copies of the
--     same template task on one show (flag_reason 'duplicate', e.g. after a merge):
--     surface it, never delete it. until_day ends a series without losing its rule.
--   * task_templates: suggested show tasks and assistant ("Zoe-duty") templates.
--     Nothing is added without a click; built-in rows are seeded with
--     INSERT OR IGNORE so a re-run never duplicates or overwrites an edit.

CREATE TABLE IF NOT EXISTS task_templates (
  id               TEXT NOT NULL PRIMARY KEY,
  name             TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  scope            TEXT NOT NULL DEFAULT 'general' CHECK (scope IN ('show', 'assistant', 'general')),
  assignee_role    TEXT CHECK (assignee_role IS NULL OR assignee_role IN ('assistant', 'manager', 'custom')),
  recurrence_json  TEXT,
  builtin          INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  sort_order       INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  deleted_at       TEXT
);

CREATE TABLE IF NOT EXISTS journal_task_meta (
  note_id             TEXT NOT NULL PRIMARY KEY,
  assignee_role       TEXT CHECK (assignee_role IS NULL OR assignee_role IN ('assistant', 'manager', 'custom')),
  assignee_label      TEXT,
  recurrence_json     TEXT,
  event_id            TEXT REFERENCES events(id) ON DELETE SET NULL,
  event_title         TEXT,   -- snapshot, so a flagged task still names a show that was hard-deleted
  source_template_id  TEXT REFERENCES task_templates(id) ON DELETE SET NULL,
  offset_days         INTEGER CHECK (offset_days IS NULL OR offset_days BETWEEN -365 AND 365),
  flagged_at          TEXT,
  flag_reason         TEXT CHECK (flag_reason IS NULL OR flag_reason IN ('event_deleted', 'event_cancelled', 'duplicate')),
  series_id           TEXT,
  until_day           TEXT    -- last day a series may add an occurrence (endSeries); NULL = open-ended
                        CHECK (until_day IS NULL OR until_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  occurrence_day      TEXT
                        CHECK (occurrence_day IS NULL OR occurrence_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  CHECK (assignee_role = 'custom' OR assignee_label IS NULL)
);

-- Event-linked tasks follow their event, but NOT through triggers that name
-- journal_notes: a trigger body is re-parsed when 058's rebuild idiom renames that
-- table, and breaks it ("no such table journal_notes_pre058"). The write model's
-- reconcileEventTasks() does the move/flag from the events table's current state
-- (idempotent, so a missed call is healed by the next one).
--   * offset_days set + event start_day changed -> an OPEN task's due day moves.
--   * event deleted / cancelled -> its open tasks are FLAGGED, never deleted.
-- The one trigger below touches only journal_task_meta (safe): a HARD delete of an
-- event would null event_id before reconcile could see it, so flag first. It cannot
-- skip done tasks (that needs journal_notes); readers hide the flag on a done task.
CREATE TRIGGER IF NOT EXISTS trg_task_meta_event_hard_delete
BEFORE DELETE ON events
BEGIN
  UPDATE journal_task_meta
     SET flagged_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), flag_reason = 'event_deleted', event_title = OLD.title,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE event_id = OLD.id AND flagged_at IS NULL;
END;

CREATE UNIQUE INDEX IF NOT EXISTS idx_journal_task_meta_occurrence
  ON journal_task_meta (series_id, occurrence_day) WHERE series_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_journal_task_meta_event ON journal_task_meta (event_id);

INSERT OR IGNORE INTO task_templates (id, name, scope, assignee_role, recurrence_json, builtin, sort_order, created_at, updated_at) VALUES
  ('builtin-show-rider',       'Send rider',                       'show', 'assistant', '{"freq":"event_offset","offsetDays":-14}', 1, 10, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('builtin-show-set-time',    'Confirm set time',                 'show', 'assistant', '{"freq":"event_offset","offsetDays":-7}',  1, 20, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('builtin-show-listings',    'List the show (Songkick, Bandsintown, AllEvents)', 'show', 'assistant', '{"freq":"event_offset","offsetDays":-21}', 1, 30, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('builtin-show-flyer',       'Post the flyer',                   'show', 'assistant', '{"freq":"event_offset","offsetDays":-3}',  1, 40, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('builtin-assistant-weekly', 'Weekly captures check',            'assistant', 'assistant', '{"freq":"weekly","byDay":1}',    1, 50, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('builtin-assistant-monthly','Monthly artist update',            'assistant', 'manager',   '{"freq":"monthly","byMonthDay":1}', 1, 60, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');
