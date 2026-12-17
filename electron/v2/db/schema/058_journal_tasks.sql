-- Migration 058: journal_notes gains tasks — kind ('note' | 'task'), done_at
-- and due (DESIGN-1.6 §1.7 / §5.11, unit 1.4, optimize-16 w1a 2026-09-25).
--
-- SAFE TO RE-RUN (2026-09-25 optimize-16 w1ai integrator A). The first draft
-- added the three columns with bare `ALTER TABLE … ADD COLUMN`, relying on the
-- runner applying a recorded file only once (the 038/040 precedent). That
-- broke tests/mig-2-ghost-audit.test.js ("the deep audit never blocks a
-- legitimate pending migration"): it forgets the NEWEST file's ledger row and
-- re-runs, and a second ADD COLUMN throws "duplicate column name: kind".
-- SQLite has no `ADD COLUMN IF NOT EXISTS` and migrate.js has no column guard,
-- so this file uses the house REBUILD idiom instead (037/049/050/052: rename
-- aside, CREATE TABLE with the final name, copy every row, drop the old one,
-- recreate the indexes), written so the copy works on BOTH shapes:
--   * first apply  — journal_notes has 056's ten columns; every row becomes a
--     plain note (kind 'note', no due day, no done moment), exactly what it
--     was;
--   * a re-run     — journal_notes already has kind/done_at/due (a forgotten
--     ledger row, or a DB that ran the first ADD COLUMN draft); every task
--     keeps its kind, due day and done moment.
-- HOW ONE STATEMENT READS BOTH SHAPES. The three new values are read through
-- correlated subqueries, `(SELECT kind FROM journal_notes_pre058 AS src WHERE
-- src.id = d.id)`. SQLite resolves an unqualified column in the innermost
-- scope that has it: when the old table has `kind`, it is `src.kind` (the
-- stored value); when it does not, the name falls through to the outer
-- derived table `d`, whose `'note' AS kind` / `NULL AS done_at` /
-- `NULL AS due` are the first-apply defaults. Standard correlated-subquery
-- scoping, no quirk; tests/opt-w1ai-a-journal-058-rerun.test.js pins both
-- shapes (and a real-clone copy: fresh apply, re-run, already migrated).
--
-- RUNS INSIDE THE RUNNER'S TRANSACTION. migrate.js wraps the file in its own
-- BEGIN/COMMIT (do NOT add transaction control here). SQLite DDL is
-- transactional, so a failure part-way (say an index) rolls the rename, the
-- new table and the copy back together, and the whole file re-runs cleanly on
-- the next launch. tests/opt-w1a-u14-journal-store.test.js proves that and the
-- apply-once / re-bootstrap-is-a-no-op path.
--
-- COLUMN AUDIT (the 049/050 lesson: a rebuild must carry every column the
-- LIVE table has). journal_notes is created by 056_journal_notes.sql and
-- touched by no other migration (grepped electron/v2/db/schema/ for
-- `journal_notes`: 056 and this file only). Its ten 056 columns and its
-- table-level scope CHECK are carried verbatim below; its two 056 indexes are
-- recreated after the old table (which takes them with it) is dropped. No FK
-- anywhere references journal_notes and no TRIGGER or VIEW names it, so the
-- rename/drop touches nothing else.
--
-- NUMBERING NOTE. 057_capture_extras.sql is the highest migration on this
-- branch, so this one is 058. It depends on 056 (journal_notes) only.
--
-- WHAT A TASK IS
--   The owner's own to-do, written in the Journal: words, never a figure. It
--   lives in the same table as notes because it is the same object (the same
--   artist, the same scope — artist, release, post or date — the same soft
--   delete) with two extra facts: when it is due, and when it was done. Tasks
--   used to live in the Today board's per-Mac localStorage list
--   (today.tasks.v1.<artistId>); the Journal adapter moves them here once per
--   artist (decision #18: tasks go to the database).
--
-- KEY DECISIONS (one per column, house convention — mirrors 047/048/056)
--   * kind TEXT NOT NULL DEFAULT 'note' — 'note' | 'task'. The DEFAULT keeps
--     every existing row a note, which is what it was. A CHECK pins the
--     vocabulary (the read model's ordering and the view's grammar both
--     branch on it).
--   * done_at TEXT — ISO-8601 instant the task was marked done (nowIso()), or
--     NULL while it is open. Only a task can be done: the CHECK refuses a
--     done_at on a note. A task moved from the old Today list that was already
--     ticked has no recorded completion moment; the write model stamps the
--     move time and records `doneAtBasis: 'moved'` in payload_json, so the
--     view prints "done by {date}" instead of claiming a moment it never saw.
--     Reopening the task drops that basis with done_at; a later tick is a
--     moment the app recorded.
--   * due TEXT — an optional calendar day (YYYY-MM-DD), the day the owner
--     wants it done. A day, not an instant: nobody sets a task due "at 4:01
--     PM", and a bare day is printed exactly as stored (no time-zone shift).
--     Only a task has a due day (CHECK). The shape is checked here; the write
--     model additionally rejects impossible dates (Feb 30).
--
-- NO FIGURE, NO SYNC COLUMNS. Same as 056: nothing here is measured, and the
-- Journal is "on this Mac · not shared with your team" until a sync unit adds
-- its own columns.
PRAGMA foreign_keys = ON;

ALTER TABLE journal_notes RENAME TO journal_notes_pre058;

CREATE TABLE journal_notes (
  id           TEXT NOT NULL PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  scope_type   TEXT NOT NULL DEFAULT 'artist'
                 CHECK (scope_type IN ('artist', 'release', 'post', 'date')),
  scope_ref    TEXT,
  body         TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  pinned       INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  kind         TEXT NOT NULL DEFAULT 'note'
                 CHECK (kind IN ('note', 'task')),
  done_at      TEXT
                 CHECK (done_at IS NULL OR kind = 'task'),
  due          TEXT
                 CHECK (due IS NULL OR (kind = 'task' AND due GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]')),
  CHECK (
    (scope_type = 'artist' AND scope_ref IS NULL)
    OR (scope_type <> 'artist' AND scope_ref IS NOT NULL AND length(scope_ref) > 0)
  )
);

-- Orphans (store audit 2026-09-25): a note whose artist no longer exists
-- (only possible after a tool ran with foreign keys off) would fail the
-- rebuild's FK check and block every launch. Keep such rows, verbatim, in a
-- side table instead of losing them or failing startup.
CREATE TABLE IF NOT EXISTS journal_notes_orphans_058 (
  id TEXT, account_id TEXT, body TEXT, row_json TEXT, kept_at TEXT
);
INSERT INTO journal_notes_orphans_058 (id, account_id, body, row_json, kept_at)
SELECT o.id, o.account_id, o.body,
       json_object('scope_type', o.scope_type, 'scope_ref', o.scope_ref, 'pinned', o.pinned,
                   'created_at', o.created_at, 'updated_at', o.updated_at,
                   'deleted_at', o.deleted_at, 'payload_json', o.payload_json),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM journal_notes_pre058 AS o
 WHERE o.account_id NOT IN (SELECT id FROM accounts);

INSERT INTO journal_notes
  (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at,
   deleted_at, payload_json, kind, done_at, due)
SELECT d.id, d.account_id, d.scope_type, d.scope_ref, d.body, d.pinned,
       d.created_at, d.updated_at, d.deleted_at, d.payload_json,
       (SELECT kind    FROM journal_notes_pre058 AS src WHERE src.id = d.id),
       (SELECT done_at FROM journal_notes_pre058 AS src WHERE src.id = d.id),
       (SELECT due     FROM journal_notes_pre058 AS src WHERE src.id = d.id)
  FROM (SELECT id, account_id, scope_type, scope_ref, body, pinned,
               created_at, updated_at, deleted_at, payload_json,
               'note' AS kind, NULL AS done_at, NULL AS due
          FROM journal_notes_pre058
         WHERE account_id IN (SELECT id FROM accounts)) AS d;

DROP TABLE journal_notes_pre058;

-- 056's two read indexes (dropped with the renamed table), unchanged.
CREATE INDEX IF NOT EXISTS idx_journal_notes_account
  ON journal_notes (account_id, pinned DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_journal_notes_scope
  ON journal_notes (account_id, scope_type, scope_ref);

-- The panel's "To do" group: one artist's live, open tasks by due day.
CREATE INDEX IF NOT EXISTS idx_journal_notes_open_tasks
  ON journal_notes (account_id, kind, done_at, due);
