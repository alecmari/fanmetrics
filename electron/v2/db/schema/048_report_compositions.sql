-- Migration 048: report_compositions — the saved COMPOSITION behind Explore ›
-- Report's "Save composition…" (S9 §2.5). The sibling of 047: where 047 stores a
-- question and re-runs its answer, this stores a DOCUMENT RECIPE and re-runs
-- every figure in it at export time.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-047.
--
-- NUMBERING NOTE. 047_saved_investigations.sql is the highest migration on this
-- branch (045/046 are taken on the sibling internal-stage0 branch), so this one
-- is 048. Migrations apply in filename order; this one depends on accounts
-- (001) and personas (005) only.
--
-- WHAT A SAVED COMPOSITION IS
--   The sections the analyst picked, the per-section parameters those picks
--   carry (which releases, which saved questions, which audience toggles), and
--   the COMPOSER SCOPE the document was composed under (artist · persona ·
--   as-of window). It is never a report. Nothing about a rendered figure,
--   headline, capture date or chart is persisted here.
--
-- NO NUMBERS LIVE IN THIS TABLE — the same law 047 wrote down, and the reason
-- E-8 ("honesty travels with the export") can hold at all. A stored figure is a
-- figure that cannot be corrected: the app can re-run a composition against
-- today's captures and print an as-of date it actually earned, but it can never
-- re-date a number someone froze into a row six weeks ago. So the columns below
-- are recipe and scope, and a test asserts no value/figure/total/count column
-- ever appears here.
--
-- KEY DECISIONS (one per column, house convention)
--   * id TEXT PK — an opaque uuid minted by the write model. Stable because a
--     rail entry and a future Today/board reference persist it; a recycled
--     integer rowid would let a saved name address a different document.
--   * account_id FK (CASCADE) — artist-scoped, never global. Removing an artist
--     removes their saved compositions, so a reused UUID can never inherit the
--     previous artist's report recipes.
--   * name TEXT NOT NULL — the analyst's own label; UNIQUE per account so the
--     rail can never list two entries a reader cannot tell apart.
--   * sections_json TEXT NOT NULL DEFAULT '[]' — the PICKED SECTIONS, an ordered
--     array of { sectionId, params }. Deliberately NOT constrained to a literal
--     set: the catalog lives in electron/v2/report/catalog.js and a CHECK here
--     would make shipping a thirteenth section a schema migration. Pick ORDER is
--     stored as the analyst's own record of how they built the document, but it
--     is NOT the print order — the engine imposes the canonical narrative arc
--     (compose.js). Storing it costs nothing and losing it would make a reopened
--     composition unable to show the rail in the order it was assembled.
--   * preset TEXT NOT NULL DEFAULT '' — which preset the composition started
--     from ('monthly-artist' · 'release-recap' · 'pitching-recap' ·
--     'answers-only' · '' for from-scratch). PROVENANCE, not behavior: presets
--     are editable starting points, so this records where the recipe came from
--     and is never replayed over the stored section set.
--   * persona_id FK (SET NULL) — the composer-global persona scope. SET NULL
--     rather than CASCADE because deleting a persona must not silently delete
--     the analyst's saved document — but the scope DID change, so payload_json
--     carries the persona's name at save time and the read model reports
--     `personaMissing` when the FK has been nulled out from under it. A silent
--     widening from "this persona" to "the whole artist" would reprint the
--     document under a scope it never claimed (E-5). Streaming sections are
--     artist-level per CLAUDE.md and ignore this column.
--   * window_json TEXT NOT NULL DEFAULT '{}' — the composer-global AS-OF window
--     { preset, start, end }. SCOPE, not data: these are the bounds the sections
--     are re-read under, the same way a family's window chip is. A window is
--     part of the sentence the document prints (E-5), so a composition that
--     forgot it would reopen answering a different period than it was saved as.
--   * created_at / updated_at TEXT NOT NULL — ISO-8601 via nowIso().
--   * payload_json TEXT NOT NULL DEFAULT '{}' — forward-compat extras
--     (personaName at save time, the scope line as it read when saved).
--   * UNIQUE (account_id, name) — one composition per name per artist.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS report_compositions (
  id            TEXT NOT NULL PRIMARY KEY,
  account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  sections_json TEXT NOT NULL DEFAULT '[]',
  preset        TEXT NOT NULL DEFAULT '',
  persona_id    TEXT REFERENCES personas(id) ON DELETE SET NULL,
  window_json   TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  payload_json  TEXT NOT NULL DEFAULT '{}',
  UNIQUE (account_id, name)
);

CREATE INDEX IF NOT EXISTS idx_report_compositions_account
  ON report_compositions (account_id, created_at DESC);
