'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { latestMetricSnapshot } = require('../read-models/goals-read-model');

// Goals are SQLite-native (migration 029). Scope is artist (account_id), never
// persona-scoped. Callers serialize via withLock(LOCK_GOALS(accountId)).
//
// For metric_target goals the baseline LEVEL is captured at creation INSIDE the
// lock (so baseline_value/baseline_at reflect the level at the instant the goal is
// set) and the target must EXCEED that baseline (honesty: progress is travel from
// baseline → target, never an absolute level). v1 has no update channel — to
// change a target you archive + recreate, which keeps the baseline contract honest.

/**
 * createGoal(opts) → { ok, goal } | { error } | null.
 *   null  — SQLite unavailable or required field missing.
 *   error — business-rule rejection (target<=baseline for a metric goal, or a
 *           UNIQUE collision with an existing identical goal).
 *
 * @param {object} opts
 * @param {string} opts.accountId    (required)
 * @param {string} opts.type         'content_cadence'|'placement_target'|'metric_target' (required)
 * @param {string} opts.title        (required)
 * @param {number} opts.target       integer > 0 (required; validated upstream)
 * @param {string} opts.windowUnit   'week'|'month'|'deadline' (required)
 * @param {string} opts.windowAnchor 'YYYY-MM-DD' (required)
 * @param {string} [opts.marker]     '' default
 * @param {string} [opts.platform]   '' default
 * @param {string} [opts.metricKey]  '' default
 * @param {object} [opts.payload]    {} default
 * @param {string} [opts.createdAt]  nowIso() default
 */
function createGoal({ accountId, type, title, target, windowUnit, windowAnchor,
  marker = '', platform = '', metricKey = '', payload = {}, createdAt } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !type || !title || !Number.isInteger(target) || !windowUnit || !windowAnchor) return null;

  const created = createdAt || nowIso();
  let baselineValue = null;
  let baselineAt = null;

  if (type === 'metric_target') {
    const snap = latestMetricSnapshot(db, accountId, String(platform || ''), String(metricKey || ''));
    if (snap && snap.value != null) {
      baselineValue = Number(snap.value);
      baselineAt = created; // captured now, inside the lock
      if (Number(target) <= baselineValue) {
        return { error: `Target (${target}) must be greater than the current ${metricKey} (${baselineValue}).` };
      }
    }
    // No snapshot → baselineValue stays null (the form's capturability gate should
    // prevent this; the read model surfaces "Baseline not captured" defensively).
  }

  try {
    db.prepare(`INSERT INTO goals
      (account_id, type, title, target, window_unit, window_anchor, marker, platform, metric_key,
       baseline_value, baseline_at, status, created_at, archived_at, payload_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?, 'active', ?, NULL, ?)`)
      .run(accountId, type, String(title), Number(target), windowUnit, windowAnchor,
        String(marker || ''), String(platform || ''), String(metricKey || ''),
        baselineValue, baselineAt, created, JSON.stringify(payload || {}));
  } catch (err) {
    if (/UNIQUE/i.test(err.message)) {
      return { error: 'A goal with the same type, platform, metric, and window already exists.' };
    }
    throw err;
  }

  const id = db.prepare('SELECT last_insert_rowid() AS id').get().id;
  return {
    ok: true,
    goal: {
      id, accountId, type, title: String(title), target: Number(target),
      windowUnit, windowAnchor, marker: String(marker || ''), platform: String(platform || ''),
      metricKey: String(metricKey || ''), baselineValue, baselineAt,
      status: 'active', createdAt: created, archivedAt: null,
    },
  };
}

/**
 * archiveGoal({ accountId, id }) → { ok, archived } | null.
 * Soft-delete: status='archived', archived_at=now. archived is 1 if a live row
 * flipped, 0 if it was missing or already archived (idempotent).
 */
function archiveGoal({ accountId, id, archivedAt } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || id == null) return null;
  const ts = archivedAt || nowIso();
  const res = db.prepare(
    `UPDATE goals SET status='archived', archived_at=? WHERE id=? AND account_id=? AND status != 'archived'`
  ).run(ts, id, accountId);
  return { ok: true, archived: res.changes };
}

module.exports = { createGoal, archiveGoal };
