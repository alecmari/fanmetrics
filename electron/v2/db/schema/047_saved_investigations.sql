-- Migration 047: saved_investigations — the analyst artifact Explore's
-- "SAVE THIS INVESTIGATION" button writes and Today's Explore-pin re-runs.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-044.
--
-- NUMBERING NOTE. 044_sync_pull.sql is the highest migration on this branch.
-- 045 (findings) and 046 (notify) are already taken on the sibling
-- internal-stage0 branch, so this one starts at 047 to avoid a filename
-- collision when the two branches merge. Migrations apply in filename order and
-- this one depends on nothing between 044 and 047.
--
-- WHAT A SAVED INVESTIGATION IS
--   A question the analyst kept in Explore: a FAMILY (the question grammar's
--   five: growth · outliers · crossplat · timing · geo) plus the CHIP VALUES it
--   was asked with, plus the SCOPE it was asked under. It is never an answer.
--   The answer is RE-RUN against the current captures every time the record is
--   opened, which is the only reason it is safe to print a pinned figure at all:
--   the same chips over the same captures return the same answer, so an answer
--   that changed means the CAPTURES changed and nothing else.
--
-- THE DEFECT THIS SCHEMA EXISTS NOT TO REPEAT. The old app's saved views stored
-- the visible knobs and dropped the hidden ones (hidden platforms, persona
-- scope), so reopening a saved view silently answered a DIFFERENT question than
-- the one that was saved. Every input the renderer feeds a family derivation is
-- therefore a column or a documented key here — see the per-column notes.
--
-- KEY DECISIONS (one per column, house convention)
--   * id TEXT PK — an opaque uuid minted by the write model. Stable because a
--     Today widget's cfg persists it; a recycled integer rowid would let a
--     board card address a different question after a delete.
--   * account_id FK (CASCADE) — artist-scoped, never global. Removing an artist
--     removes their saved questions with them, so a reused UUID can never
--     inherit the previous artist's saved questions.
--   * name TEXT NOT NULL — the analyst's own label; UNIQUE per account so the
--     list can never show two rows a reader cannot tell apart.
--   * family TEXT NOT NULL — the question-grammar family id. Deliberately NOT
--     constrained to a literal set: the grammar lives in the renderer
--     (screens/explore/families.js) and a CHECK here would make shipping a
--     sixth family a schema migration. The boundary validator enforces the
--     SHAPE (a short slug); the renderer owns the vocabulary.
--   * params_json TEXT NOT NULL DEFAULT '{}' — the chip values for THIS family
--     only ({ win:'90', rank:'gained' }), flat string→string. Storing the whole
--     five-family params map would persist four families' chips that this
--     record's answer does not depend on.
--   * segment TEXT NOT NULL DEFAULT 'investigations' — which Explore segment the
--     question was asked on. Carried so reopening lands on the same canvas.
--   * persona_id FK (SET NULL) — the persona scope in force when the question
--     was saved. THIS IS THE HIDDEN INPUT THE OLD DEFECT DROPPED: outliers,
--     crossplat and timing are social families whose payload read is
--     persona-scoped, so the same chips under a different persona are a
--     different question. NULL means "all personas" (the artist total), which
--     is the absence of a filter and not a row. SET NULL rather than CASCADE
--     because deleting a persona must not silently delete the analyst's saved
--     question — but the scope DID change, so payload_json carries the persona's
--     name at save time and the read model reports `personaMissing` when the FK
--     has been nulled out from under it. A silent widening from "this persona"
--     to "the whole artist" would be exactly the old defect wearing new clothes.
--     (growth and geo are STREAMING questions — artist-level per CLAUDE.md — and
--     ignore this column; it is stored for them as NULL.)
--   * hidden_platforms_json TEXT NOT NULL DEFAULT '[]' — the platform keys muted
--     on the canvas when the question was saved. The second half of the old
--     defect: a saved view that forgets which platforms were hidden reopens
--     showing series the analyst had deliberately taken out of the comparison.
--   * created_at / updated_at TEXT NOT NULL — ISO-8601 via nowIso().
--   * payload_json TEXT NOT NULL DEFAULT '{}' — forward-compat extras
--     (personaName at save time, the question sentence as it read when saved).
--   * UNIQUE (account_id, name) — one question per name per artist.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS saved_investigations (
  id                    TEXT NOT NULL PRIMARY KEY,
  account_id            TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  family                TEXT NOT NULL,
  params_json           TEXT NOT NULL DEFAULT '{}',
  segment               TEXT NOT NULL DEFAULT 'investigations',
  persona_id            TEXT REFERENCES personas(id) ON DELETE SET NULL,
  hidden_platforms_json TEXT NOT NULL DEFAULT '[]',
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  payload_json          TEXT NOT NULL DEFAULT '{}',
  UNIQUE (account_id, name)
);

CREATE INDEX IF NOT EXISTS idx_saved_investigations_account
  ON saved_investigations (account_id, created_at DESC);
