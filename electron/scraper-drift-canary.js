'use strict';

// electron/scraper-drift-canary.js
//
// S4 hardening finding D-distribution-25/26 — a non-throwing observability
// "canary" that surfaces silently-broken scrapes: a scrape that returns
// HTTP 200 / "success" status but the data inside has quietly gone wrong
// (a required field disappeared, a metric that always trended positive
// dropped to zero, or a connection has returned empty results several times
// running). None of these conditions throw on their own — that is exactly
// why they go unnoticed without a canary watching the shape and trend of
// what scrapes actually produce.
//
// runDriftCanary() runs SYNCHRONOUSLY, immediately after a scrape result is
// normalized, and performs three independent checks:
//
//   (1) SHAPE CHECK   — does normalizedResult have the fields this platform
//                        is expected to always produce?
//   (2) BASELINE SPIKE — did a field that has trended positive recently
//                        (median of the last N successful captures) suddenly
//                        read zero/null?
//   (3) CONSECUTIVE-EMPTY (D-26) — has this connection's last 3 capture
//                        heartbeats all come back 'empty'?
//
// Any flag raised by (1)/(2) is recorded as E_SCRAPE_DRIFT_DETECTED; (3) is
// recorded as E_SCRAPE_CONSECUTIVE_EMPTY. Both go through recordHealthEvent,
// which already dedup-throttles identical (source, error_code, platform_key,
// account_id) events for 6 hours and never throws.
//
// NEVER THROWS: the whole body is wrapped in try/catch. Each DB query is
// independently guarded so a missing table/column (older DB, mid-migration,
// test harness with a partial schema) degrades a single check rather than
// aborting the whole canary. On any error the canary logs a warning via
// electron-log and returns quietly — it must never be the reason a scrape
// run fails.
//
// This module is intentionally read-only against scrape_runs /
// raw_scrape_results / connection_freshness — it never writes to them. The
// only side effect is recordHealthEvent().

const { getDbSafe } = require('./v2/db/helpers/db-safe');
const { recordHealthEvent } = require('./v2/write-models/health-events');

// ── PLATFORM_SHAPE ───────────────────────────────────────────────────────
//
// Required numeric fields per basePlatform, keyed by the folded base service
// (e.g. 'instagram', not 'instagram-2'). `posts` is 'required' | 'optional' |
// absent — when 'required', recent_posts must be a non-empty array/list.
//
// Streaming platforms (apple/amazon/pandora) do not have a follower concept
// at all in this app's data model — they are intentionally given an empty
// `required` list so the shape check is a no-op for them rather than
// flagging a field that was never going to exist. Spotify is the one
// streaming-adjacent platform that DOES have follower-like fields
// (followers, monthly_listeners) so it keeps its own explicit entry.
//
// Keys are folded base-service identifiers (see db/helpers/base-platform.js
// getBaseService): 'applemusic' folds to 'apple', 'youtubemusic' folds to
// 'youtube' — callers must pass the ALREADY-FOLDED basePlatform.
const PLATFORM_SHAPE = Object.freeze({
  spotify:      { required: ['followers', 'monthly_listeners'] },
  instagram:    { required: ['followers'], posts: 'required' },
  tiktok:       { required: ['followers'], posts: 'required' },
  youtube:      { required: ['followers'], posts: 'required' },
  bluesky:      { required: ['followers'], posts: 'required' },
  soundcloud:   { required: ['followers'], posts: 'optional' },
  facebook:     { required: ['followers'], posts: 'optional' },
  twitch:       { required: ['followers'] },
  apple:        { required: [] },
  amazon:       { required: [] },
  pandora:      { required: [] },
});

const BASELINE_LOOKBACK = 10;
const MIN_BASELINE_ROWS = 3;
const MIN_HEARTBEAT_ROWS = 3;

function _log() {
  try {
    return require('electron-log');
  } catch (_) {
    return { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} };
  }
}

function _isEmpty(value) {
  return value === undefined || value === null;
}

function _median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

// (1) SHAPE CHECK — returns an array of flag objects, never throws (caller
// wraps the whole thing anyway, but this stays pure/in-memory so it cannot
// fail independent of the DB).
function _checkShape({ basePlatform, normalizedResult }) {
  const flags = [];
  const shape = PLATFORM_SHAPE[basePlatform];
  if (!shape || !normalizedResult || typeof normalizedResult !== 'object') return flags;

  for (const field of shape.required || []) {
    const value = normalizedResult[field];
    if (_isEmpty(value)) {
      flags.push({ kind: 'missing_field', field, baseline: null, current: value === undefined ? null : value });
    }
  }

  if (shape.posts === 'required') {
    const posts = normalizedResult.recent_posts;
    const hasPosts = Array.isArray(posts) ? posts.length > 0 : !!posts;
    if (!hasPosts) {
      flags.push({ kind: 'no_posts', field: 'recent_posts', baseline: null, current: Array.isArray(posts) ? posts.length : posts ?? null });
    }
  }

  return flags;
}

// (2) BASELINE SPIKE — queries the last N successful raw_scrape_results for
// this account+platform, computes the median of each required numeric field
// across that baseline, and flags a field that is 0/null now but trended
// positive. Returns [] (silently) when fewer than MIN_BASELINE_ROWS exist —
// new accounts have no baseline to compare against.
function _checkBaselineSpike({ db, accountId, platformKey, basePlatform, normalizedResult, log }) {
  const flags = [];
  const shape = PLATFORM_SHAPE[basePlatform];
  if (!shape || !shape.required || !shape.required.length) return flags;
  if (!normalizedResult || typeof normalizedResult !== 'object') return flags;

  let rows;
  try {
    rows = db.prepare(`
      SELECT rsr.normalized_json AS normalized_json
      FROM raw_scrape_results rsr
      JOIN scrape_runs sr ON sr.id = rsr.run_id
      WHERE rsr.account_id = ?
        AND rsr.platform_key = ?
        AND sr.status = 'success'
      ORDER BY rsr.captured_at DESC
      LIMIT ?
    `).all(accountId, platformKey, BASELINE_LOOKBACK);
  } catch (err) {
    log.warn('[drift-canary] baseline query failed (degraded):', err.message);
    return flags;
  }

  if (!Array.isArray(rows) || rows.length < MIN_BASELINE_ROWS) return flags;

  const parsed = [];
  for (const row of rows) {
    try {
      const obj = JSON.parse(row.normalized_json || 'null');
      if (obj && typeof obj === 'object') parsed.push(obj);
    } catch (_) {
      // Skip unparseable baseline rows; they simply don't contribute.
    }
  }
  if (parsed.length < MIN_BASELINE_ROWS) return flags;

  for (const field of shape.required) {
    const baselineValues = parsed
      .map((obj) => obj[field])
      .filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (baselineValues.length < MIN_BASELINE_ROWS) continue;

    const baselineMedian = _median(baselineValues);
    if (!(baselineMedian > 0)) continue;

    const currentValue = normalizedResult[field];
    const currentIsZeroOrNull = currentValue === null || currentValue === undefined || currentValue === 0;
    if (currentIsZeroOrNull) {
      flags.push({
        kind: 'zero_spike',
        field,
        baseline: baselineMedian,
        current: currentValue === undefined ? null : currentValue,
      });
    }
  }

  return flags;
}

// (4) CONSECUTIVE-EMPTY (D-26) — queries the last MIN_HEARTBEAT_ROWS SUCCESSFUL
// raw_scrape_results for this account+platform (append-only, one row per run —
// the correct time-series; connection_freshness is upsert-per-peer and so has
// no single-machine history). Fires E_SCRAPE_CONSECUTIVE_EMPTY when the 3 most
// recent recorded captures were ALL "empty" — 0 posts AND no positive followers,
// mirroring _recordSocialFreshness's capture_outcome='empty'. Gated to social
// platforms that are expected to produce posts (posts:'required') so a
// legitimately post-less streaming scrape is never flagged. Silently skips when
// fewer than 3 successful rows exist.
function _checkConsecutiveEmpty({ db, accountId, platformKey, basePlatform, log }) {
  const shape = PLATFORM_SHAPE[basePlatform];
  if (!shape || shape.posts !== 'required') return false;

  let rows;
  try {
    rows = db.prepare(`
      SELECT rsr.normalized_json AS normalized_json
      FROM raw_scrape_results rsr
      JOIN scrape_runs sr ON sr.id = rsr.run_id
      WHERE rsr.account_id = ?
        AND rsr.platform_key = ?
        AND sr.status = 'success'
      ORDER BY rsr.captured_at DESC
      LIMIT ?
    `).all(accountId, platformKey, MIN_HEARTBEAT_ROWS);
  } catch (err) {
    log.warn('[drift-canary] consecutive-empty query failed (degraded):', err.message);
    return false;
  }

  if (!Array.isArray(rows) || rows.length < MIN_HEARTBEAT_ROWS) return false;

  return rows.every((row) => {
    let obj;
    try { obj = JSON.parse(row.normalized_json || 'null'); } catch (_) { return false; }
    if (!obj || typeof obj !== 'object') return false;
    const posts = obj.recent_posts;
    const hasPosts = Array.isArray(posts) ? posts.length > 0 : !!posts;
    const followers = Number(obj.followers);
    const hasFollowers = Number.isFinite(followers) && followers > 0;
    return !hasPosts && !hasFollowers;
  });
}

/**
 * Run the drift canary against a single freshly-normalized scrape result.
 * Synchronous, never throws. Side effect: recordHealthEvent() for any flag.
 *
 * @param {object} opts
 * @param {string} [opts.accountId]
 * @param {string} [opts.platformKey]      — e.g. 'instagram-2'
 * @param {string} [opts.basePlatform]     — folded base service, e.g. 'instagram'
 * @param {object} [opts.normalizedResult] — the normalized scrape payload
 * @param {string} [opts.runId]
 * @returns {{ alarms: Array<object> }}
 */
function runDriftCanary({ accountId, platformKey, basePlatform, normalizedResult, runId } = {}) {
  const log = _log();
  const alarms = [];

  try {
    if (!basePlatform || !normalizedResult || typeof normalizedResult !== 'object') {
      // Nothing to shape-check or spike-check without a known platform shape
      // and an actual payload. Still return a summary object for testability.
      return { alarms };
    }

    // (1) Shape check — pure in-memory, no DB dependency.
    const shapeFlags = _checkShape({ basePlatform, normalizedResult });
    for (const flag of shapeFlags) alarms.push(flag);

    // DB-dependent checks (2) and (4). Skip gracefully if no DB.
    const db = getDbSafe();
    if (db && accountId && platformKey) {
      // (2) Baseline spike.
      let spikeFlags = [];
      try {
        spikeFlags = _checkBaselineSpike({ db, accountId, platformKey, basePlatform, normalizedResult, log });
      } catch (err) {
        log.warn('[drift-canary] baseline-spike check failed (degraded):', err.message);
      }
      for (const flag of spikeFlags) alarms.push(flag);

      // (3) Record E_SCRAPE_DRIFT_DETECTED for any shape/spike flag.
      for (const flag of [...shapeFlags, ...spikeFlags]) {
        try {
          recordHealthEvent({
            source: 'drift-canary',
            errorCode: 'E_SCRAPE_DRIFT_DETECTED',
            accountId,
            platformKey,
            message: `Drift detected on ${platformKey}: ${flag.kind} (${flag.field})`,
            detail: { field: flag.field, baseline: flag.baseline, current: flag.current, runId: runId || null, kind: flag.kind },
          });
        } catch (err) {
          log.warn('[drift-canary] recordHealthEvent failed for drift flag (degraded):', err.message);
        }
      }

      // (4) Consecutive-empty (D-26).
      let consecutiveEmpty = false;
      try {
        consecutiveEmpty = _checkConsecutiveEmpty({ db, accountId, platformKey, basePlatform, log });
      } catch (err) {
        log.warn('[drift-canary] consecutive-empty check failed (degraded):', err.message);
      }
      if (consecutiveEmpty) {
        const flag = { kind: 'consecutive_empty', field: null, baseline: null, current: 'empty' };
        alarms.push(flag);
        try {
          recordHealthEvent({
            source: 'drift-canary',
            errorCode: 'E_SCRAPE_CONSECUTIVE_EMPTY',
            accountId,
            platformKey,
            message: `${platformKey} has returned empty results for the last ${MIN_HEARTBEAT_ROWS} captures in a row.`,
            detail: { runId: runId || null, kind: 'consecutive_empty', heartbeats: MIN_HEARTBEAT_ROWS },
          });
        } catch (err) {
          log.warn('[drift-canary] recordHealthEvent failed for consecutive-empty (degraded):', err.message);
        }
      }
    } else if (!db) {
      // No DB available at all — shape check above still ran; DB-dependent
      // checks are silently skipped (no error, this is an expected state
      // before bootstrap or in a DB-less test harness).
    }

    return { alarms };
  } catch (err) {
    try {
      log.warn('[drift-canary] runDriftCanary failed unexpectedly:', err && err.message);
    } catch (_) {
      // Even logging failed — give up silently, this function must never throw.
    }
    return { alarms };
  }
}

module.exports = { runDriftCanary, PLATFORM_SHAPE };
