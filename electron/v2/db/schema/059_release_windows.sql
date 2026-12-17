-- Migration 059: release_windows + chart_hidden_spans — two objects the OWNER
-- creates (DESIGN-1.6 decisions 18–21 and owner gate G-FB; unit 1.5,
-- optimize-16 w1e 2026-09-25).
--
-- ADDITIVE ONLY. Two new tables and their indexes; no existing table is
-- touched, renamed, rebuilt or read. Runs inside the migration runner's own
-- BEGIN/COMMIT (migrate.js — no transaction control here).
--
-- SAFE TO RE-RUN. Every statement is `IF NOT EXISTS`, so a forgotten ledger
-- row (tests/mig-2-ghost-audit re-runs the NEWEST file) re-applies as a no-op
-- and never throws. There is no data step, so a re-run cannot duplicate rows.
--
-- NO CONVERSION. Nothing is copied in. The old Campaign mode lived in five
-- renderer localStorage scalars (adapters/campaign-lens.js) and stays exactly
-- where it is; the release page offers a one-click "Convert to release
-- window" the owner may choose (components/release-window.js). A migration
-- cannot read localStorage, and converting the owner's campaign without them
-- choosing it would put words in their mouth.
--
-- NO STARTUP BLOCK ON A BAD ROW. Because nothing is copied in, no existing
-- row can fail a CHECK or a foreign key during the migration. Rows written
-- later go through the write models' validators first; the read models read
-- defensively (a malformed payload_json is ignored, never thrown).
--
-- ─── release_windows ────────────────────────────────────────────────────────
-- A release window is the owner's own stated period for a release push: a
-- first and a last calendar day (Central days, the app's day basis until
-- G-D13) and, optionally, the one hashtag the posts of that push carry. It
-- replaces Campaign mode as a per-release object (decision 19). It "ends
-- itself": the read model derives upcoming / running / ended from the days,
-- so nothing ever has to be switched off. The suggested "first 28 days" is
-- shown by the editor and is NEVER saved on its own: a row exists only when
-- the owner pressed Save.
--
-- KEY DECISIONS
--   * id TEXT (uuid minted by the write model).
--   * account_id -> accounts(id) ON DELETE CASCADE (FK). Artist-scoped, like
--     goals and journal notes. The removal purge also deletes it explicitly
--     (write-models/accounts.js ACCOUNT_PURGE_PLAN) so a soft-archived artist
--     leaves nothing behind.
--   * release_ref TEXT, NO foreign key to releases(id) on purpose: a release
--     row can be folded into its twin ("- Single") or re-imported under a new
--     id, and the owner's window must survive that so the page can say "the
--     release this window was for is gone" instead of silently losing it.
--     release_title keeps the title the window was set against for exactly
--     that sentence. The write model checks the release belongs to the artist
--     when the window is SET.
--   * start_day / end_day: calendar days (YYYY-MM-DD), shape-checked here, and
--     end_day >= start_day. Days, not instants: nobody's release push starts
--     "at 4:01 PM".
--   * hashtag: optional, one tag, stored with its '#'. The shape is checked by
--     the write model (letters, digits, underscore).
--   * source: 'owner' (typed in the editor) or 'converted-campaign' (the
--     owner pressed "Convert to release window" on a legacy campaign). No
--     CHECK on purpose (SQLite cannot alter a CHECK without a rebuild); the
--     write model owns the vocabulary.
--   * cleared_at: "Clear window" is a soft clear. The live window is the one
--     row with cleared_at IS NULL (partial UNIQUE index below), so a release
--     has at most one live window and a cleared one stays for the record.
--   * LOCAL-ONLY. No sync columns; the sync outbox is fail-closed
--     (sync/never-publish.js), so these rows never leave this Mac except in
--     the owner's own workspace export (the whole database travels there).
CREATE TABLE IF NOT EXISTS release_windows (
  id            TEXT NOT NULL PRIMARY KEY,
  account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  release_ref   TEXT NOT NULL CHECK (length(release_ref) BETWEEN 1 AND 128),
  release_title TEXT CHECK (release_title IS NULL OR length(release_title) <= 300),
  start_day     TEXT NOT NULL
                  CHECK (start_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  end_day       TEXT NOT NULL
                  CHECK (end_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  hashtag       TEXT CHECK (hashtag IS NULL OR length(hashtag) BETWEEN 2 AND 101),
  source        TEXT NOT NULL DEFAULT 'owner',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  cleared_at    TEXT,
  payload_json  TEXT NOT NULL DEFAULT '{}',
  CHECK (end_day >= start_day)
);

-- At most one LIVE window per release.
CREATE UNIQUE INDEX IF NOT EXISTS idx_release_windows_live
  ON release_windows (account_id, release_ref)
  WHERE cleared_at IS NULL;

-- The hot read: one artist's windows, newest first.
CREATE INDEX IF NOT EXISTS idx_release_windows_account
  ON release_windows (account_id, start_day DESC);

-- ─── chart_hidden_spans ─────────────────────────────────────────────────────
-- G-FB: the owner's "Hide {span} on charts" on an account whose early history
-- looks copied from another account (Elias Thorne's facebook_2 matches
-- facebook · eliasthornemusic exactly on 27 of 53 dates before it was added).
-- A row says: "on charts, do not draw this account's readings between these
-- two days". It is DISPLAY-ONLY:
--   * it NEVER deletes or edits a reading (daily_snapshots is not touched,
--     here or anywhere this flag is read);
--   * the Sheets mirror, exports of readings and every count keep the
--     readings; only the chart adapters drop the span (renderer
--     adapters/accounts-adapter.js dropHiddenSpans), and they say so.
-- Stored per workspace (this database) and therefore carried by the
-- workspace export, as G-FB rules.
--
-- KEY DECISIONS
--   * account_id -> accounts(id) ON DELETE CASCADE (FK), purged explicitly
--     with the artist like release_windows.
--   * platform_key: the exact account ('facebook_2'), not the base platform.
--     No FK to account_platforms: stopping an account keeps its history, and
--     the flag must stay with that history.
--   * from_day / to_day: calendar days, shape-checked, to_day >= from_day.
--   * reason: 'copied_history' today; no CHECK (vocabulary in the write model).
--   * detail_json: the evidence the flag was raised on, verbatim
--     ({ matchesPlatformKey, sameDates, sharedDates, addedOn }), so the chart
--     note can say why without recomputing.
--   * shown_at: "Show again" is a soft un-hide (the row is kept, shown_at set);
--     the live hide is the one row with shown_at IS NULL (partial UNIQUE).
CREATE TABLE IF NOT EXISTS chart_hidden_spans (
  id            TEXT NOT NULL PRIMARY KEY,
  account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key  TEXT NOT NULL CHECK (length(platform_key) BETWEEN 1 AND 64),
  from_day      TEXT NOT NULL
                  CHECK (from_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  to_day        TEXT NOT NULL
                  CHECK (to_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  reason        TEXT NOT NULL DEFAULT 'copied_history',
  detail_json   TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  shown_at      TEXT,
  CHECK (to_day >= from_day)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_chart_hidden_spans_live
  ON chart_hidden_spans (account_id, platform_key, from_day, to_day)
  WHERE shown_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chart_hidden_spans_account
  ON chart_hidden_spans (account_id, platform_key);
