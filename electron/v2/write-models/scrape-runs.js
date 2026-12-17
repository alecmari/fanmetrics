'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');
const { getBasePlatform } = require('../db/helpers/platform');
const { classifyError } = require('../../shared/error-codes');
const { acknowledgeHealthEventsForAccountPlatform } = require('./health-events');

const RUN_TYPE = Object.freeze({
  dashboard: 'dashboard',
  history: 'history',
  comments: 'comments',
  bulk: 'bulk',
  scheduled: 'scheduled',
});

const STATUS = Object.freeze({
  running: 'running',
  success: 'success',
  failed: 'failed',
  cancelled: 'cancelled',
});

// The states a run cannot leave. `running` is the only non-terminal member of
// STATUS; everything else is an end state and finishRun refuses to move it (L3
// — terminal is sticky, cancel wins). Kept beside STATUS so a new status has to
// declare which side of the line it is on.
const TERMINAL_STATUSES = Object.freeze([STATUS.success, STATUS.failed, STATUS.cancelled]);

function insertRun({ id, accountId = null, platformKey = null, basePlatform = null,
  runType, status = STATUS.running, startedAt, meta = {} }) {
  const db = getDbSafe();
  if (!db) return null;
  const base = basePlatform || (platformKey ? getBasePlatform(platformKey) : null);
  db.prepare(`
    INSERT INTO scrape_runs
      (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).run(id, accountId, platformKey, base, runType, status, startedAt || nowIso(), jsonStringify(meta));
  return { ok: true, id };
}

// finishRun closes out a run row. Extra fields added by migration 013:
//
//   errorCode   — caller-supplied canonical code; when status==='failed' and
//                 none is passed, auto-classified from errorMessage via
//                 classifyError(). CANCELLED rows always get 'CANCELLED'.
//   errorDetail — optional object of technical context (artifact paths, HTTP
//                 status, etc.); JSON-stringified; NULL when absent.
//
// AUTO-CALM: when status==='success' and the run has account_id + platform_key,
// older UNACKNOWLEDGED failed runs of the same EXACT account+platform_key are
// auto-acknowledged (acknowledged_at = now), and matching unacknowledged
// health_events for that same exact account+platform_key are acknowledged too
// (in the same BEGIN/COMMIT). Rationale: a later success means the old
// failure is resolved; the pill calms down without manual dismissal.
//
// Deliberately EXACT platform_key (not base_platform): an account can have
// two distinct profiles on the same base platform (e.g. platform_key
// 'instagram' and 'instagram_2' for two different Instagram handles) — a
// success on one must not silently calm a still-broken sibling.
//
// Returns { ok, autoAcknowledged } (autoAcknowledged = scrape_runs rows newly
// acknowledged; the health_events count is not surfaced — no caller reads it
// today, see callers check before changing this shape).
function finishRun({ id, status, finishedAt, durationMs = null, errorMessage = null,
  errorCode = null, errorDetail = null, meta = {} }) {
  const db = getDbSafe();
  if (!db) return null;
  const ts = finishedAt || nowIso();

  // Merge with existing meta_json so parentRunId/lineage set at insertRun time is preserved.
  const existing = db.prepare(
    'SELECT meta_json, account_id, platform_key, started_at FROM scrape_runs WHERE id = ?'
  ).get(id);
  let mergedMeta = {};
  if (existing) {
    try { mergedMeta = JSON.parse(existing.meta_json || '{}'); }
    catch (parseErr) {
      // Preserving lineage requires readable JSON — if the existing meta row
      // is corrupt, surface it so we notice before losing parentRunId links.
      const log = require('electron-log');
      log.warn(`[scrape-runs] corrupt meta_json for run ${id}; starting fresh:`, parseErr.message);
    }
  }
  Object.assign(mergedMeta, meta);

  // Resolve error_code.
  let resolvedCode = errorCode || null;
  if (status === STATUS.cancelled) {
    // CANCELLED rows always carry the CANCELLED code (preserves
    // reconcileStaleRuns rows that pass status='cancelled' without a code).
    resolvedCode = resolvedCode || 'CANCELLED';
  } else if (status === STATUS.failed && !resolvedCode) {
    // Auto-classify from the error message when the caller did not supply a code.
    const platformKey = existing ? existing.platform_key : null;
    resolvedCode = classifyError(errorMessage || '', { platformKey });
  }

  const detailJson = errorDetail != null ? jsonStringify(errorDetail) : null;

  // TERMINAL STICKINESS (L3). A row that has already reached ANY terminal state
  // is closed: a later writer cannot reopen it, re-time it, or relabel it.
  //
  // The guard used to exclude only cancelled/failed, which left `success`
  // flippable — a late failure handler racing a completed run could rewrite a
  // finished, honest success into a failure (and vice versa), and the activity
  // surface would report the last writer rather than what happened. Excluding
  // every terminal state closes that. Cancel still wins over a later success
  // for the same reason it did before: the cancelled row is terminal first.
  //
  // Written as NOT IN (terminal states) rather than `status = 'running'` on
  // purpose: `scrape_runs.status` carries no DB CHECK (the enum is JS
  // convention), and a row holding some unknown non-terminal status must stay
  // closeable rather than becoming permanently unfinishable.
  const updated = db.prepare(`
    UPDATE scrape_runs
    SET status = ?, finished_at = ?, duration_ms = ?, error_message = ?,
        error_code = ?, error_detail = ?, meta_json = ?
    WHERE id = ?
      AND status NOT IN (${TERMINAL_STATUSES.map(() => '?').join(', ')})
  `).run(status, ts, durationMs, errorMessage || null,
    resolvedCode, detailJson, jsonStringify(mergedMeta), id, ...TERMINAL_STATUSES);

  // A refused transition changed nothing, so it must also trigger nothing.
  // Auto-calm below used to run off the requested status alone: a `success`
  // rejected by the stickiness guard would still acknowledge older failures,
  // calming the UI on the strength of a write that did not happen.
  const applied = (updated.changes || 0) > 0;

  // AUTO-CALM: a successful run resolves prior failures on the same EXACT
  // account+platform_key — acknowledge older unacknowledged failed
  // scrape_runs rows AND matching unacknowledged health_events rows,
  // atomically (node:sqlite lacks better-sqlite3's db.transaction() API — see
  // acknowledgePitchEvents in write-models/pitches.js for the same pattern).
  let autoAcknowledged = 0;
  if (applied && status === STATUS.success && existing && existing.account_id && existing.platform_key) {
    const cutoff = existing.started_at || ts;
    db.exec('BEGIN');
    try {
      const calm = db.prepare(`
        UPDATE scrape_runs
        SET acknowledged_at = ?
        WHERE status = 'failed'
          AND acknowledged_at IS NULL
          AND account_id = ?
          AND platform_key = ?
          AND started_at < ?
      `).run(ts, existing.account_id, existing.platform_key, cutoff);
      autoAcknowledged = calm.changes || 0;

      acknowledgeHealthEventsForAccountPlatform({
        accountId: existing.account_id,
        platformKey: existing.platform_key,
        before: cutoff,
      });

      db.exec('COMMIT');
    } catch (calmErr) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw calmErr;
    }
  }

  return { ok: true, autoAcknowledged };
}

function insertRawResult({ runId, accountId = null, platformKey, basePlatform = null,
  rawJson, normalizedJson = null, capturedAt }) {
  const db = getDbSafe();
  if (!db) return null;
  const base = basePlatform || getBasePlatform(platformKey);
  db.prepare(`
    INSERT INTO raw_scrape_results
      (run_id, account_id, platform_key, base_platform, raw_json, normalized_json, captured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(runId, accountId, platformKey, base,
    jsonStringify(rawJson),
    normalizedJson !== null ? jsonStringify(normalizedJson) : null,
    capturedAt || nowIso());
  return { ok: true };
}

// Acknowledge specific runs (migration 012): the user has SEEN these failures
// and dismissed them from the activity surface. Sets acknowledged_at = now ONLY
// where it is still NULL — idempotent, the first acknowledgement timestamp
// wins. The rows themselves are never deleted (history stays honest); the
// activity read model excludes acknowledged FAILED runs from failedLast24h.
// Returns { ok, changed } (changed = rows newly acknowledged).
function acknowledgeRuns({ runIds }) {
  const db = getDbSafe();
  if (!db) return null;
  const ids = Array.isArray(runIds) ? runIds.filter((id) => typeof id === 'string' && id) : [];
  if (!ids.length) return { ok: true, changed: 0 };
  const ts = nowIso();
  const placeholders = ids.map(() => '?').join(', ');
  const result = db.prepare(`
    UPDATE scrape_runs
    SET acknowledged_at = ?
    WHERE id IN (${placeholders})
      AND acknowledged_at IS NULL
  `).run(ts, ...ids);
  return { ok: true, changed: result.changes || 0 };
}

// Acknowledge EVERY unacknowledged run matching the given statuses (default:
// ['failed']), optionally scoped to one artist (accountId) and/or capped to
// runs started before an ISO timestamp (`before`, exclusive — lets the renderer
// pin "dismiss all" to the snapshot it showed the user so a failure that lands
// mid-click isn't silently swallowed). Idempotent for the same reason as
// acknowledgeRuns. Returns { ok, changed }.
//
// The `statuses` param extends the original signature: pass ['failed','cancelled']
// to also dismiss cancelled rows (previously undismissable from the pill).
function acknowledgeAllFailed({ accountId = null, before = null, statuses = null } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  const ts = nowIso();

  // Validate / default the statuses list.
  const validStatuses = ['failed', 'cancelled', 'success', 'running'];
  let statusList = Array.isArray(statuses) ? statuses : ['failed'];
  statusList = statusList.filter((s) => validStatuses.includes(s));
  if (!statusList.length) statusList = ['failed'];

  const statusPlaceholders = statusList.map(() => '?').join(', ');
  const clauses = [`status IN (${statusPlaceholders})`, 'acknowledged_at IS NULL'];
  const params = [ts, ...statusList];
  if (accountId) {
    clauses.push('account_id = ?');
    params.push(accountId);
  }
  if (before) {
    clauses.push('started_at < ?');
    params.push(before);
  }
  const result = db.prepare(`
    UPDATE scrape_runs
    SET acknowledged_at = ?
    WHERE ${clauses.join(' AND ')}
  `).run(...params);
  return { ok: true, changed: result.changes || 0 };
}

// Mark every run still flagged `running` as cancelled. Called at app bootstrap
// so a crash/quit while a scrape was live doesn't leave an orphan row spinning
// forever in the activity surface. Returns the count of rows reconciled.
function reconcileStaleRuns() {
  const db = getDbSafe();
  if (!db) return 0;
  const ts = nowIso();
  const result = db.prepare(`
    UPDATE scrape_runs
    SET status = ?, finished_at = COALESCE(finished_at, ?),
        error_message = COALESCE(error_message, ?),
        error_code = COALESCE(error_code, 'CANCELLED')
    WHERE status = 'running'
  `).run(STATUS.cancelled, ts, 'interrupted (app restart)');
  return result.changes || 0;
}

// pruneOldRuns — delete scrape_runs (and their raw_scrape_results via ON DELETE
// CASCADE) whose started_at is older than `retentionDays` days, except rows
// whose status is 'running' (never prune in-progress rows).
//
// Returns { ok:true, removedRuns, removedResults } or { ok:false,
// code:'invalid-retention' } when the argument is bad. Null when DB unavailable.
//
// Wiring to boot is a separate agent's zone — this function is exported so the
// scheduler can call it directly once it knows the setting value.
function pruneOldRuns({ retentionDays } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (typeof retentionDays !== 'number' || !isFinite(retentionDays) || retentionDays <= 0) {
    return { ok: false, code: 'invalid-retention' };
  }
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();

  // Count raw results BEFORE deleting runs so we can report them (they
  // cascade-delete automatically but we want the count for the caller).
  const rawBefore = db.prepare(`
    SELECT COUNT(*) AS n FROM raw_scrape_results
    WHERE run_id IN (
      SELECT id FROM scrape_runs WHERE started_at < ? AND status != 'running'
    )
  `).get(cutoff).n;

  const runResult = db.prepare(`
    DELETE FROM scrape_runs
    WHERE started_at < ? AND status != 'running'
  `).run(cutoff);

  return {
    ok: true,
    removedRuns: runResult.changes || 0,
    removedResults: rawBefore || 0,
  };
}

module.exports = {
  insertRun, finishRun, insertRawResult, reconcileStaleRuns,
  acknowledgeRuns, acknowledgeAllFailed, pruneOldRuns,
  RUN_TYPE, STATUS, TERMINAL_STATUSES,
};
