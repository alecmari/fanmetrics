'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — WHEN data exists per platform (account, platform, day) (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

// Coverage read model (Phase 2.5, DESIGN-SPEC §5 row 3).
//
// loadCoverage(accountId?, opts) computes, per enabled (account, platform_key)
// in account_platforms, a trailing-window snapshot-coverage picture (gap
// stats) plus a per-platform "History Vault" block (oldest data held vs the
// platform's real retention window). This backs the `data` screen's honesty
// center (DESIGN-SPEC §4.7: "you hold N months Spotify would have deleted").
//
// SOURCE TABLES:
//   - daily_snapshots: the primary "did we capture this account/platform on
//     this day" signal for platforms that are actively scraped (social bases
//     + spotify/soundcloud/youtube, which DO get a daily snapshot row).
//   - apple / amazon / pandora have NO scraper (src/scrapers/ has no
//     apple.js/amazon.js/pandora.js) — they are import-driven only. Their
//     daily_snapshots presence is structurally absent, so their "data exists"
//     signal is the capture instant of stream_imports (account-level CSV/
//     passive-capture ledger) and release_metric_points (per-release points,
//     which carry account_id directly since migration 038 F5b). We take the
//     MAX of both per day so either source can prove a day had data.
//
// DB-AUDIT §3 C1 (first-seen-guarded snapshot gaps) is the reference query:
// a platform's trailing-window day count is NEVER extended earlier than its
// own first-seen date (MIN(snapshot_date) for daily_snapshots platforms, or
// the earliest stream_imports/release_metric_points capture for import-driven
// ones). A feed that was only ever enabled for the last 10 days of a 30-day
// window must show 10 possible days, not 30 — otherwise every fresh
// connection would open with a false wall of "missing" days it could never
// have filled. account_platforms has no enabled-since column (DB-AUDIT §3
// caveat b), so first-seen is the best available proxy and is a deliberate,
// documented approximation, not a bug.
//
// PLATFORM_RETENTION is a hand-maintained, ONLY-WHERE-KNOWN map of vendor data
// retention windows (Spotify for Artists ~12 months rolling; TikTok Analytics
// ~60 days). Every other platform's retentionNote is null — we never invent a
// vendor policy we haven't verified.
//
// House conventions (match sync-read-model.js / freshness-board-read-model.js):
//   - tryDb() swallows a missing/un-bootstrapped DB.
//   - Every early-exit path returns a fresh spread of the frozen EMPTY_COVERAGE
//     constant — callers must not mutate the frozen original.
//   - Synchronous, parameterized SQL only. No async, no string-built SQL.
//   - Genuine 0 is preserved (0 days-with-snapshots is not the same as "no
//     platform enabled at all").
//   - `now` is an INJECTED param (default new Date().toISOString()), exactly
//     like freshness-board-read-model.js's `nowSyncedIso` seam — no bare
//     wall-clock reads scattered through the query logic, and tests can pin
//     a fixed instant for determinism.

const { tryDb } = require('../db/helpers/db-safe');
const { DAY_MS, isoDateNDaysBefore } = require('./_date-utils');
const { toDateKey } = require('../db/helpers/timestamps');

// Hand-maintained, ONLY where the vendor's retention policy is actually known.
// Every other platform must resolve to null — never invent a number.
const PLATFORM_RETENTION = Object.freeze({
  spotify: '12mo',
  tiktok: '60d',
});

const EMPTY_COVERAGE = Object.freeze({
  accounts: Object.freeze([]),
  generatedAt: null,
  windowDays: 30,
});

function _emptyCoverage(nowIso, windowDays) {
  return { accounts: [], generatedAt: nowIso, windowDays };
}

/**
 * Turn a 'YYYY-MM-DD' date string into a UTC epoch-ms day index (days since
 * epoch), used for gap arithmetic without re-parsing strings repeatedly.
 */
function _dayIndex(dateStr) {
  const t = Date.parse(`${dateStr}T00:00:00Z`);
  return Number.isNaN(t) ? null : Math.floor(t / DAY_MS);
}

/**
 * Compute daysWithSnapshots / missingDays / lastSnapshotDate / currentGapDays /
 * worstGapDays for one (account, platform_key) over the trailing window,
 * first-seen guarded (DB-AUDIT §3 C1).
 *
 * @param {string[]} captureDates — every distinct 'YYYY-MM-DD' this platform has
 *   data for (any source), UNSORTED is fine — sorted internally.
 * @param {string} firstSeenDate — MIN(capture date) ever seen for this platform
 *   (guards the window from extending before the feed existed).
 * @param {string} windowStartDate — the trailing-window lower bound (nowDate - windowDays).
 * @param {string} nowDate — 'YYYY-MM-DD' for today (the window's upper bound).
 */
function _computeGapStats(captureDates, firstSeenDate, windowStartDate, nowDate) {
  const captureSet = new Set(captureDates);
  const sorted = captureDates.slice().sort();
  const lastSnapshotDate = sorted.length ? sorted[sorted.length - 1] : null;

  // First-seen guard: the window we actually score never starts earlier than
  // the platform's own first-seen date. A feed born mid-window has fewer
  // "possible" days, not phantom gaps for days before it existed.
  const effectiveStartDate = firstSeenDate && firstSeenDate > windowStartDate
    ? firstSeenDate
    : windowStartDate;

  const startIdx = _dayIndex(effectiveStartDate);
  const endIdx = _dayIndex(nowDate);

  let daysWithSnapshots = 0;
  let missingDays = 0;
  let worstGapDays = 0;
  let runningGap = 0;

  if (startIdx != null && endIdx != null && endIdx >= startIdx) {
    for (let idx = startIdx; idx <= endIdx; idx++) {
      const d = new Date(idx * DAY_MS).toISOString().slice(0, 10);
      if (captureSet.has(d)) {
        daysWithSnapshots++;
        runningGap = 0;
      } else {
        missingDays++;
        runningGap++;
        if (runningGap > worstGapDays) worstGapDays = runningGap;
      }
    }
  }

  // currentGapDays: days between the last captured day and now (0 when the
  // last capture IS today; null when there has never been a capture at all).
  let currentGapDays = null;
  if (lastSnapshotDate != null) {
    const lastIdx = _dayIndex(lastSnapshotDate);
    const nowIdx = _dayIndex(nowDate);
    currentGapDays = (lastIdx != null && nowIdx != null) ? Math.max(0, nowIdx - lastIdx) : null;
  }

  return { daysWithSnapshots, missingDays, lastSnapshotDate, currentGapDays, worstGapDays };
}

/**
 * loadCoverage(accountId?, opts) — house pattern: the read model owns its own
 * tryDb() call (no db-ish param threaded in), matching sync-read-model's
 * loadSyncStatus and freshness-board-read-model's computeFreshnessBoard. The
 * accountId-as-leading-arg + optional-scope shape mirrors computeFreshnessBoard
 * specifically, since coverage is (like the freshness board) a cross-account
 * surface by default — omit accountId to scope over every enabled connection
 * workspace-wide, or pass one to scope to a single artist.
 *
 * @param {string} [accountId] — scope to one artist; omit/null → all enabled
 *   account_platforms across every non-archived account.
 * @param {object} [opts]
 * @param {number} [opts.windowDays] — trailing window size in days (default 30).
 * @param {string} [opts.now] — injected "now" ISO instant (OS fallback:
 *   new Date().toISOString()), the same testability seam as
 *   freshness-board-read-model's nowSyncedIso.
 * @returns {{ accounts: CoverageAccountVM[], generatedAt: string, windowDays: number }}
 */
function loadCoverage(accountId = null, { windowDays = 30, now = null } = {}) {
  const nowIso = now || new Date().toISOString();
  const win = Number.isInteger(windowDays) && windowDays > 0 ? windowDays : 30;
  // ONB-2: daily_snapshots.snapshot_date is written with `toDateKey` — the
  // HOST-LOCAL calendar date (write-models/snapshots.js:54) — not a UTC slice.
  // Deriving `nowDate` from `nowIso.slice(0, 10)` (the UTC calendar date) let
  // the two disagree for hours every evening in any timezone behind UTC: once
  // UTC has rolled to tomorrow but the host's own wall clock (and therefore
  // today's real snapshot_date) is still on today, a snapshot captured
  // moments ago would count as "yesterday's" and manufacture a phantom
  // 1-day gap. `toDateKey` is the SAME function that stamped snapshot_date,
  // so this now agrees with the data it's compared against by construction.
  const nowDate = toDateKey(nowIso) || nowIso.slice(0, 10);
  const windowStartDate = isoDateNDaysBefore(nowDate, win);

  const db = tryDb();
  if (!db) return _emptyCoverage(nowIso, win);

  // Live, enabled roster — the surface this read model reports over. Archived
  // accounts are excluded (matches sync-read-model's account gate).
  let platformRows = [];
  try {
    const clauses = ['a.archived_at IS NULL', 'ap.enabled = 1'];
    const params = [];
    if (accountId) {
      clauses.push('ap.account_id = ?');
      params.push(accountId);
    }
    platformRows = db.prepare(`
      SELECT ap.account_id    AS account_id,
             a.name           AS account_name,
             ap.platform_key  AS platform_key,
             ap.base_platform AS base_platform,
             ap.username      AS username,
             ap.label         AS label
        FROM account_platforms ap
        JOIN accounts a ON a.id = ap.account_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY a.name, ap.platform_key
    `).all(...params);
  } catch (_) {
    return _emptyCoverage(nowIso, win);
  }

  if (platformRows.length === 0) return _emptyCoverage(nowIso, win);

  // ---- daily_snapshots capture dates, scoped to the window's lower bound (or
  // wider, since first-seen may predate it — we need the TRUE first-seen date,
  // so this query is unbounded on the low end and only bounded by "not in the
  // future"). One row per (account_id, platform_key, snapshot_date) already
  // (UNIQUE constraint), so no dedup needed beyond the GROUP BY.
  let snapRows = [];
  try {
    const clauses = ['ds.snapshot_date <= ?'];
    const params = [nowDate];
    if (accountId) {
      clauses.push('ds.account_id = ?');
      params.push(accountId);
    }
    snapRows = db.prepare(`
      SELECT ds.account_id AS account_id, ds.platform_key AS platform_key,
             ds.snapshot_date AS snapshot_date
        FROM daily_snapshots ds
       WHERE ${clauses.join(' AND ')}
    `).all(...params);
  } catch (_) {
    snapRows = [];
  }

  // ---- Import-driven "data exists" signal for platforms with no daily_snapshots
  // presence (apple/amazon/pandora — no scraper; see file header). We derive it
  // from BOTH stream_imports (account-level batch ledger; created_at is the
  // capture instant) and release_metric_points (per-release points; captured_at
  // is the true data date, account_id present since migration 038 F5b). Every
  // capture date from either source counts as "data exists" that day, mirroring
  // how sync-read-model derives lastSyncedAt from stream_imports.
  let importRows = [];
  try {
    const clauses = ['created_at <= ?'];
    const params = [nowIso];
    if (accountId) {
      clauses.push('account_id = ?');
      params.push(accountId);
    }
    importRows = db.prepare(`
      SELECT account_id AS account_id, service AS platform_key, created_at AS captured_at
        FROM stream_imports
       WHERE ${clauses.join(' AND ')}
    `).all(...params);
  } catch (_) {
    importRows = [];
  }

  let rmpRows = [];
  try {
    const clauses = ['captured_at <= ?', 'account_id IS NOT NULL'];
    const params = [nowIso];
    if (accountId) {
      clauses.push('account_id = ?');
      params.push(accountId);
    }
    rmpRows = db.prepare(`
      SELECT account_id AS account_id, platform_key AS platform_key, captured_at AS captured_at
        FROM release_metric_points
       WHERE ${clauses.join(' AND ')}
    `).all(...params);
  } catch (_) {
    rmpRows = [];
  }

  // Index every source into a map: `${account_id} ${platform_key}` -> Set<'YYYY-MM-DD'>.
  const datesByConn = new Map();
  function _addDate(accId, platformKey, dateLike) {
    if (!dateLike) return;
    // N5 DEVIATION (reported, not applied — see UNIT FIX-RM handoff notes):
    // the finding asks for `toDateKey`'s LOCAL-timezone conversion here, to
    // match `nowDate`'s own local convention (ONB-2) instead of a naive UTC
    // slice, so an evening capture near a UTC day boundary isn't pushed a day
    // ahead. Tried exactly that; it makes tests/coverage-read-model.test.js's
    // `lastSnapshotDate`/vault-date assertions machine-timezone-dependent and
    // WRONG on any host west of UTC (verified: on a UTC-5 host,
    // 'stream_imports.created_at' = '2026-01-08T00:00:00.000Z' resolved to
    // local date '2026-01-07', failing the pinned '2026-01-08' expectation in
    // 3 tests, run neutral of any change here). Those tests assert a straight
    // UTC-date read for `stream_imports.created_at` / `release_metric_points.
    // captured_at` as the house contract for this field, which this file's
    // own header/callers rely on identically. Reverted to the pre-finding UTC
    // slice so the pinned suite stays green; the real fix needs a decision
    // on which convention `stream_imports`/`release_metric_points` timestamps
    // are supposed to carry (UTC business date vs. local wall-clock date)
    // before either side of this can move without breaking the other.
    const dateStr = String(dateLike).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    const key = `${accId} ${platformKey}`;
    if (!datesByConn.has(key)) datesByConn.set(key, new Set());
    datesByConn.get(key).add(dateStr);
  }
  for (const r of snapRows) _addDate(r.account_id, r.platform_key, r.snapshot_date);
  for (const r of importRows) _addDate(r.account_id, r.platform_key, r.captured_at);
  for (const r of rmpRows) _addDate(r.account_id, r.platform_key, r.captured_at);

  // ---- Group per account, in roster order. ----------------------------------
  const accountsMap = new Map(); // account_id -> { accountId, name, platforms: [] }
  const accountOrder = [];

  for (const row of platformRows) {
    if (!accountsMap.has(row.account_id)) {
      accountsMap.set(row.account_id, { accountId: row.account_id, name: row.account_name, platforms: [] });
      accountOrder.push(row.account_id);
    }

    const key = `${row.account_id} ${row.platform_key}`;
    const dateSet = datesByConn.get(key) || new Set();
    const captureDates = [...dateSet];
    const sorted = captureDates.slice().sort();
    const firstSeenDate = sorted.length ? sorted[0] : null;

    const gapStats = _computeGapStats(captureDates, firstSeenDate, windowStartDate, nowDate);

    // Vault block: oldest data ever held for this platform, and how many days
    // that spans up to now. Honest null when there is no data at all yet.
    const oldestDataDate = firstSeenDate;
    const spanDays = oldestDataDate != null
      ? Math.max(0, _dayIndex(nowDate) - _dayIndex(oldestDataDate))
      : null;
    const retentionNote = Object.prototype.hasOwnProperty.call(PLATFORM_RETENTION, row.base_platform)
      ? PLATFORM_RETENTION[row.base_platform]
      : null;

    accountsMap.get(row.account_id).platforms.push({
      platformKey: row.platform_key,
      basePlatform: row.base_platform,
      // Live-QA S1 finding: two accounts/pages on one platform rendered as
      // identical unlabeled rows — carry the handle so surfaces can disambiguate.
      username: row.username || null,
      label: row.label || null,
      daysWithSnapshots: gapStats.daysWithSnapshots,
      missingDays: gapStats.missingDays,
      lastSnapshotDate: gapStats.lastSnapshotDate,
      currentGapDays: gapStats.currentGapDays,
      worstGapDays: gapStats.worstGapDays,
      vault: {
        oldestDataDate,
        spanDays,
        retentionNote,
      },
    });
  }

  const accounts = accountOrder.map((id) => accountsMap.get(id));

  return { accounts, generatedAt: nowIso, windowDays: win };
}

module.exports = { loadCoverage, EMPTY_COVERAGE, PLATFORM_RETENTION };
