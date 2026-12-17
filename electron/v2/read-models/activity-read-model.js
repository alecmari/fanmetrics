'use strict';

const { tryDb } = require('../db/helpers/db-safe');

const EMPTY = Object.freeze({
  runs: [],
  inFlight: [],
  commentsInFlight: [],
  platformsInFlight: [],
  failedLast24h: 0,
  successLast24h: 0,
  generatedAt: null,
});


function _mapRow(row) {
  return {
    id: row.id,
    accountId: row.account_id,
    accountName: row.account_name || null,
    platformKey: row.platform_key,
    basePlatform: row.base_platform,
    platformLabel: row.platform_label || null,
    platformUsername: row.platform_username || null,
    runType: row.run_type,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    errorMessage: row.error_message,
    // Migration 012 — non-null when the user dismissed this (failed) run from
    // the activity surface. In-flight queries don't select the column (a
    // running run can't be acknowledged), so this reads null for those rows.
    acknowledgedAt: row.acknowledged_at || null,
  };
}

// opts.accountId (optional, 3.5 rewrite): when present, scope the recent-activity
// FEED (the `runs` list) to that artist so the Scrapers screen can show only the
// active artist's runs. null/absent = unscoped (today's behavior, byte-for-byte:
// no WHERE clause, all artists' runs). The in-flight buckets + the 24h rollup are
// intentionally left UNSCOPED — they answer "is anything running anywhere?" /
// "system health", which the top-bar pill and dashboard refresh logic depend on
// across all artists.
// opts.includeAcknowledged (optional, migration 012): default TRUE — dismissed
// (acknowledged) failed runs STAY in the feed so history reads honestly; the
// renderer mutes them with an "Acknowledged" state. Pass false to drop them
// from the feed entirely. The failedLast24h rollup below ALWAYS excludes
// acknowledged runs — dismissing is exactly what calms the pill down.
function loadActivity(opts = {}) {
  const db = tryDb();
  if (!db) return { ...EMPTY };
  const limit = Math.min(100, Math.max(1, Number(opts.limit) || 20));
  const accountId = (typeof opts.accountId === 'string' && opts.accountId) ? opts.accountId : null;
  const includeAcknowledged = opts.includeAcknowledged !== false;
  const runWhere = [];
  const runScopeParams = [];
  if (accountId) {
    runWhere.push('r.account_id = ?');
    runScopeParams.push(accountId);
  }
  if (!includeAcknowledged) runWhere.push('r.acknowledged_at IS NULL');
  const runScopeClause = runWhere.length ? ` WHERE ${runWhere.join(' AND ')}` : '';

  const runRows = db.prepare(`
    SELECT r.id, r.account_id, a.name AS account_name,
           r.platform_key, r.base_platform, r.run_type, r.status,
           r.started_at, r.finished_at, r.duration_ms, r.error_message,
           r.acknowledged_at,
           ap.label    AS platform_label,
           ap.username AS platform_username
    FROM scrape_runs r
    LEFT JOIN accounts a ON a.id = r.account_id
    LEFT JOIN account_platforms ap
           ON ap.account_id = r.account_id AND ap.platform_key = r.platform_key${runScopeClause}
    ORDER BY r.started_at DESC
    LIMIT ?
  `).all(...runScopeParams, limit);

  // Only count LOGICAL top-level jobs as "in flight". A bulk scrape spawns
  // per-platform child runs and each of those may spawn a comments child run;
  // counting every row would triple-count one user-triggered job. Top-level
  // runs are those where meta_json.parentRunId is absent or null.
  const inFlightRows = db.prepare(`
    SELECT r.id, r.account_id, a.name AS account_name,
           r.platform_key, r.base_platform, r.run_type, r.status,
           r.started_at, r.finished_at, r.duration_ms, r.error_message,
           ap.label    AS platform_label,
           ap.username AS platform_username
    FROM scrape_runs r
    LEFT JOIN accounts a ON a.id = r.account_id
    LEFT JOIN account_platforms ap
           ON ap.account_id = r.account_id AND ap.platform_key = r.platform_key
    WHERE r.status = 'running'
      AND (json_extract(r.meta_json, '$.parentRunId') IS NULL)
    ORDER BY r.started_at ASC
  `).all();

  // Comment scrapes are child runs (parentRunId set), so they are intentionally
  // excluded from inFlight above to keep the top-level job count honest. Surface
  // them separately so the UI can show a distinct "scraping comments" phase and
  // refresh the dashboard a second time once the comment pass lands.
  const commentsInFlightRows = db.prepare(`
    SELECT r.id, r.account_id, a.name AS account_name,
           r.platform_key, r.base_platform, r.run_type, r.status,
           r.started_at, r.finished_at, r.duration_ms, r.error_message,
           ap.label    AS platform_label,
           ap.username AS platform_username
    FROM scrape_runs r
    LEFT JOIN accounts a ON a.id = r.account_id
    LEFT JOIN account_platforms ap
           ON ap.account_id = r.account_id AND ap.platform_key = r.platform_key
    WHERE r.status = 'running'
      AND r.run_type = 'comments'
    ORDER BY r.started_at ASC
  `).all();

  // Per-platform POST scrapes still running. Unlike the bulk/scheduled umbrella
  // runs (which carry a NULL platform_key and linger in 'running' through the
  // whole fan-out including the comment tail), these are the actual platform
  // scrapes — so "no platform run here + a comment run in commentsInFlight"
  // is a stable, monotonic signal that we're in the trailing comments-only
  // phase. Drives the dashboard's "scraping comments" headline without leaning
  // on a fragile derived completion count.
  const platformsInFlightRows = db.prepare(`
    SELECT r.id, r.account_id, a.name AS account_name,
           r.platform_key, r.base_platform, r.run_type, r.status,
           r.started_at, r.finished_at, r.duration_ms, r.error_message,
           ap.label    AS platform_label,
           ap.username AS platform_username
    FROM scrape_runs r
    LEFT JOIN accounts a ON a.id = r.account_id
    LEFT JOIN account_platforms ap
           ON ap.account_id = r.account_id AND ap.platform_key = r.platform_key
    WHERE r.status = 'running'
      AND r.run_type IN ('dashboard', 'scheduled')
      AND r.platform_key IS NOT NULL
    ORDER BY r.started_at ASC
  `).all();

  // 24h rollup. Acknowledged FAILED runs are excluded (migration 012): the
  // user dismissed them, so they no longer inflate the "N failed 24h" pill or
  // the Scrapers health card. Success/cancelled counts are unaffected (only
  // failed runs are acknowledgeable from the UI; the predicate is written so a
  // stray acknowledged non-failed row wouldn't skew the other counts either).
  //
  // SCOPE-1: when accountId is provided the failed/success counts are ARTIST-
  // SCOPED (same artist as the runs feed). The sidebar pill and Scrapers health
  // card must agree with the active artist's own data, not bleed other artists'
  // failures into a "N failed 24h" badge on an artist whose own data is clean.
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const rollupClauses = [
    'started_at >= ?',
    "(status != 'failed' OR (acknowledged_at IS NULL AND platform_key IS NOT NULL))",
  ];
  const rollupParams = [cutoff];
  if (accountId) {
    rollupClauses.push('account_id = ?');
    rollupParams.push(accountId);
  }
  const rollup = db.prepare(`
    SELECT status, COUNT(*) AS n
    FROM scrape_runs
    WHERE ${rollupClauses.join(' AND ')}
    GROUP BY status
  `).all(...rollupParams);
  let failedLast24h = 0;
  let successLast24h = 0;
  for (const r of rollup) {
    if (r.status === 'failed') failedLast24h = r.n;
    else if (r.status === 'success') successLast24h = r.n;
  }

  return {
    runs: runRows.map(_mapRow),
    inFlight: inFlightRows.map(_mapRow),
    commentsInFlight: commentsInFlightRows.map(_mapRow),
    platformsInFlight: platformsInFlightRows.map(_mapRow),
    failedLast24h,
    successLast24h,
    generatedAt: new Date().toISOString(),
  };
}

module.exports = { loadActivity };
