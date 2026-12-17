-- Migration 061: held capture figures — keep the numbers the owner's manual
-- captures ALREADY RECEIVE but the import used to drop (optimize-16 held data
-- write D6, owner approval 2026-09-27, storage-side items only).
--
-- NOTHING NEW IS COLLECTED. Every value below is either (a) a field a capture
-- shaper already parsed from a response it already received, or (b) a value
-- already sitting in this database (a payload column or the raw collector
-- output). No request, endpoint, poll, navigation or cadence changes.
--
-- RUNNER CONTRACT. Runs inside the migration runner's own BEGIN/COMMIT
-- (migrate.js — no transaction control here). Depends on accounts (001),
-- releases + release_metric_points + stream_imports (005), pitch_submissions
-- (007), raw_scrape_results + scrape_runs (001), release_window_stats (057)
-- and playlist_follower_snapshots (041). 060 belongs to a sibling unit.
--
-- SAFE TO RE-RUN (tests/mig-2-ghost-audit re-applies the NEWEST file after
-- forgetting its ledger row). So this file has NO bare ALTER TABLE: every
-- object uses IF NOT EXISTS, and every backfill is an INSERT that does nothing
-- on its table's UNIQUE key, so a second run adds no row.
--
-- REVERSIBLE. Three new tables; the backfills only ADD rows, each marked so it
-- can be removed exactly:
--   DROP TABLE comment_capture_outcomes; DROP TABLE audience_age_gender;
--   DROP TABLE account_window_stats;
--   DELETE FROM release_window_stats
--     WHERE json_extract(payload_json,'$.backfill') = '061';
--   DELETE FROM playlist_follower_snapshots WHERE source = 'capture_seed';
-- No existing row is updated or deleted by this file.
--
-- HONESTY. Absent is never zero: a row exists only when the platform sent a
-- figure; a missing figure is NULL or no row, never a coerced 0.
PRAGMA foreign_keys = ON;

-- ─── 1 · account_window_stats ───────────────────────────────────────────────
-- Account-level (artist-level) windowed figures a capture carries beside the
-- one window daily_snapshots keeps: Spotify's own 7-day / 28-day / 12-month
-- account stats (payload.signals.windows), Apple's average daily listeners,
-- radio spins and purchases per window (payload.signals.windows), and
-- Pandora's per-window streams / listeners / thumbs / station adds
-- (payload.signals.byWindow). The account-level twin of release_window_stats
-- (057): one row per (platform, window, metric) per capture, so a later
-- capture adds a point instead of overwriting history.
--   * platform_key — the capture's platform ('spotify' | 'apple' | 'pandora').
--   * captured_at — the capture's data-through date (YYYY-MM-DD).
--   * period — the window label the RESPONSE was requested under, spelled as
--     each platform's other tables already spell it (Spotify 'last_7_days' …,
--     Apple 'l28' …, Pandora 'l28' / 'ytd' / 'lifetime' …). Never 'unknown'.
--   * value_num REAL — streams_per_listener is a rate and is never rounded.
--   * previous_num / change_pct — only as the platform reported them.
CREATE TABLE IF NOT EXISTS account_window_stats (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,
  captured_at   TEXT    NOT NULL,
  period        TEXT    NOT NULL,
  from_date     TEXT,
  to_date       TEXT,
  metric        TEXT    NOT NULL,
  value_num     REAL,
  previous_num  REAL,
  change_pct    REAL,
  series_json   TEXT    NOT NULL DEFAULT '[]',
  source_origin TEXT    NOT NULL DEFAULT 'passive',
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  UNIQUE (account_id, platform_key, period, metric, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_account_window_stats_account
  ON account_window_stats (account_id, platform_key, captured_at DESC);

-- ─── 2 · audience_age_gender ────────────────────────────────────────────────
-- Spotify's gender WITHIN each age band (the /gender-by-age response's
-- age_<band>_gender blocks), kept as the listener COUNTS Spotify sent. Its
-- own table on purpose: audience_demographics rows flow straight into the
-- audience read model's dimension list, and a cross-tab there would change
-- what the Audience screen draws before a reader is designed for it.
--   * period — the request's own window ('last_28_days' …), or '' when the
--     capture did not record one ("window not recorded"; NOT NULL so the
--     UNIQUE key has no NULL-distinct hole).
--   * gender — 'female' | 'male' | 'non_binary' | 'unknown' (Spotify's own
--     four keys, snake_cased).
CREATE TABLE IF NOT EXISTS audience_age_gender (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,
  captured_at   TEXT    NOT NULL,
  period        TEXT    NOT NULL DEFAULT '',
  age_band      TEXT    NOT NULL,
  gender        TEXT    NOT NULL,
  listeners     INTEGER,
  source_origin TEXT    NOT NULL DEFAULT 'passive',
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  UNIQUE (account_id, platform_key, captured_at, period, age_band, gender)
);
CREATE INDEX IF NOT EXISTS idx_audience_age_gender_account
  ON audience_age_gender (account_id, platform_key, captured_at DESC);

-- ─── 3 · comment_capture_outcomes ───────────────────────────────────────────
-- One row per post per comment read: how many comments the post REPORTED,
-- how many the read actually came back with, and why it stopped when it
-- stopped early. Insert-only: a past read's outcome never changes.
--   * platform_key — the exact account ('facebook_2'); base_platform beside it.
--   * external_post_id — the post id the collector used (shortcode or id), as
--     seen at that read. Not a posts.id FK: an outcome must survive a post row
--     being re-keyed, and some read posts never reach the posts table.
--   * captured_at — the read's own instant (raw_scrape_results.captured_at for
--     the backfill; the comment snapshot's saved_at going forward).
--   * reported_count — the post's commentCount; NULL when not sent.
--   * read_count — entries in the read's comments[] (top-level comments);
--     NULL when the read carried no comments list at all.
--   * stop_reason — the collector's error line (first line, up to 500 chars),
--     NULL when the read finished. skipped_reason — e.g. 'zero_commentCount'.
--   * truncated — 1 / 0 as the collector said, NULL when it said nothing.
--   * source — 'raw_scrape_results' (the 061 backfill) | 'comments_mirror'.
CREATE TABLE IF NOT EXISTS comment_capture_outcomes (
  id               INTEGER PRIMARY KEY,
  account_id       TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key     TEXT    NOT NULL,
  base_platform    TEXT    NOT NULL,
  external_post_id TEXT    NOT NULL,
  post_url         TEXT,
  captured_at      TEXT    NOT NULL,
  run_id           TEXT,
  reported_count   INTEGER,
  read_count       INTEGER,
  stop_reason      TEXT,
  skipped_reason   TEXT,
  truncated        INTEGER,
  source           TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL DEFAULT '{}',
  created_at       TEXT    NOT NULL,
  UNIQUE (account_id, platform_key, external_post_id, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_comment_capture_outcomes_account
  ON comment_capture_outcomes (account_id, platform_key, captured_at DESC);

-- ─── Backfill A · Spotify per-song 28-day saves → their own 28-day slot ─────
-- Source: release_metric_points.payload_json $.signals.saves28d (Spotify's
-- songs list "saves, last 28 days"). Destination: release_window_stats with
-- period 'last_28_days', metric 'saves' — NEVER release_metric_points.saves,
-- which holds LIFETIME saves from the workbook (owner ruling 2026-09-27).
-- WITHHELD: the pre-fix all-time zeros. Before the HARD-018 shaper fix
-- (commit ccc06a27, 2026-06-30) the all-time songs response sent 28-day-only
-- signals as a literal 0 and that 0 blocked the real 28-day value; every such
-- capture shows saves28d = 0 on every song. A 0 is therefore not copied when
-- the capture predates 2026-06-30 AND its row observed the 'all-time' window.
-- A song page's own row for the same key (the 057 song-stats path) wins:
-- DO NOTHING on conflict.
INSERT INTO release_window_stats
  (account_id, release_id, platform_key, captured_at, period, from_date, to_date, metric,
   value_num, previous_num, change_pct, series_json, source_origin, payload_json,
   created_at, updated_at)
SELECT r.account_id, rmp.release_id, rmp.platform_key, rmp.captured_at, 'last_28_days',
       NULL, NULL, 'saves',
       json_extract(rmp.payload_json, '$.signals.saves28d'), NULL, NULL, '[]',
       COALESCE(rmp.source, 'passive'),
       json_object('source', 'songs list', 'backfill', '061',
                   'from', 'release_metric_points.payload_json.signals.saves28d'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM release_metric_points rmp
  JOIN releases r ON r.id = rmp.release_id
 WHERE rmp.platform_key = 'spotify'
   AND json_valid(rmp.payload_json)
   AND json_type(rmp.payload_json, '$.signals.saves28d') IN ('integer', 'real')
   AND NOT (
         json_extract(rmp.payload_json, '$.signals.saves28d') = 0
     AND rmp.captured_at < '2026-06-30'
     AND EXISTS (SELECT 1 FROM json_each(rmp.payload_json, '$.signals.observedWindows') w
                  WHERE w.value = 'all-time')
   )
ON CONFLICT (account_id, release_id, platform_key, period, metric, captured_at) DO NOTHING;

-- ─── Backfill B · Daily Playlists playlist sizes → one dated "seen on" ──────
-- Each DP pitch row holds one UNDATED playlist size (playlist_saves),
-- overwritten whenever a capture carried that row. Seed ONE reading per
-- distinct playlist (per account, URL with query and trailing '/' removed —
-- so twin pitch rows can never seed twice), dated the account's LAST Daily
-- Playlists capture day (its newest stream_imports ledger row, local day) and
-- marked source 'capture_seed' so a reader says "seen on or before". When a
-- playlist's rows disagree, the figure comes from its most recently pitched
-- row (tie: newest row id) — that row was certainly carried by a capture on
-- or after its pitch date. DO NOTHING on conflict: an API reading already
-- stored for that day is never overwritten.
INSERT INTO playlist_follower_snapshots
  (account_id, platform_key, playlist_url, playlist_id, playlist_name, followers, source, captured_at)
SELECT x.account_id, 'spotify', x.url,
       substr(x.url, instr(x.url, '/playlist/') + 10),
       x.playlist_name, x.playlist_saves, 'capture_seed', lc.day
  FROM (
    SELECT p.account_id, p.playlist_name, p.playlist_saves,
           rtrim(CASE WHEN instr(p.playlist_url, '?') > 0
                      THEN substr(p.playlist_url, 1, instr(p.playlist_url, '?') - 1)
                      ELSE p.playlist_url END, '/') AS url,
           row_number() OVER (
             PARTITION BY p.account_id,
                          rtrim(CASE WHEN instr(p.playlist_url, '?') > 0
                                     THEN substr(p.playlist_url, 1, instr(p.playlist_url, '?') - 1)
                                     ELSE p.playlist_url END, '/')
             ORDER BY p.date_pitched DESC, p.id DESC) AS rn
      FROM pitch_submissions p
     WHERE p.platform_key = 'dailyplaylists'
       AND p.playlist_saves IS NOT NULL
       AND p.playlist_url LIKE '%open.spotify.com/playlist/%'
  ) x
  JOIN (SELECT account_id, date(max(created_at), 'localtime') AS day
          FROM stream_imports
         WHERE service = 'dailyplaylists'
         GROUP BY account_id) lc ON lc.account_id = x.account_id
 WHERE x.rn = 1
   AND lc.day IS NOT NULL
ON CONFLICT (account_id, playlist_url, captured_at) DO NOTHING;

-- ─── Backfill C · per-post comment-read outcomes from the raw collector output
-- raw_scrape_results of comment runs hold every read (one row per run; the
-- JSON comment files keep only one file per day, so they are not the source).
-- Guard: once the comment mirror has written a single outcome, a re-run of
-- this file adds nothing (the mirror stamps saved_at, a different clock, so a
-- re-run could otherwise describe one read twice).
INSERT INTO comment_capture_outcomes
  (account_id, platform_key, base_platform, external_post_id, post_url, captured_at, run_id,
   reported_count, read_count, stop_reason, skipped_reason, truncated, source,
   payload_json, created_at)
SELECT rr.account_id, rr.platform_key, rr.base_platform,
       CAST(json_extract(j.value, '$.shortcode') AS TEXT),
       json_extract(j.value, '$.url'),
       rr.captured_at, rr.run_id,
       CASE WHEN json_type(j.value, '$.commentCount') IN ('integer', 'real')
            THEN CAST(json_extract(j.value, '$.commentCount') AS INTEGER) END,
       CASE WHEN json_type(j.value, '$.comments') = 'array'
            THEN json_array_length(j.value, '$.comments') END,
       CASE WHEN json_type(j.value, '$.error') = 'text'
            THEN substr(CASE WHEN instr(json_extract(j.value, '$.error'), char(10)) > 0
                             THEN substr(json_extract(j.value, '$.error'), 1,
                                         instr(json_extract(j.value, '$.error'), char(10)) - 1)
                             ELSE json_extract(j.value, '$.error') END, 1, 500) END,
       CASE WHEN json_type(j.value, '$.skipped_reason') = 'text'
            THEN json_extract(j.value, '$.skipped_reason') END,
       CASE json_type(j.value, '$.truncated') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END,
       'raw_scrape_results',
       json_object('backfill', '061', 'rawScrapeResultId', rr.id),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM raw_scrape_results rr
  JOIN scrape_runs sr ON sr.id = rr.run_id
  JOIN json_each(rr.raw_json, '$.posts') j
 WHERE sr.run_type = 'comments'
   AND json_valid(rr.raw_json)
   AND json_type(rr.raw_json, '$.posts') = 'array'
   AND rr.account_id IN (SELECT id FROM accounts)
   AND json_type(j.value, '$.shortcode') IN ('text', 'integer')
   AND json_extract(j.value, '$.shortcode') <> ''
   AND NOT EXISTS (SELECT 1 FROM comment_capture_outcomes o WHERE o.source = 'comments_mirror')
ON CONFLICT (account_id, platform_key, external_post_id, captured_at) DO NOTHING;
