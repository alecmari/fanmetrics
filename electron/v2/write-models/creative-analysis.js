'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');

const STATUS = Object.freeze({
  queued: 'queued',
  running: 'running',
  success: 'success',
  failed: 'failed',
  cancelled: 'cancelled',
  skipped: 'skipped',
});

const PROVIDER = Object.freeze({
  localLab: 'local-lab',
});

const MODE = Object.freeze({
  full: 'full',
  fast: 'fast',
});

const QUALITY_STATUS = Object.freeze({
  validated:   'validated',
  needsReview: 'needs_review',
  failed:      'failed',
});

function insertJob({ id, accountId = null, postId = null, canonicalKey = null,
  provider, mode, model = null, status = STATUS.queued, requestedAt,
  options = {} }) {
  const db = getDbSafe();
  if (!db) return null;
  db.prepare(`
    INSERT INTO creative_analysis_jobs
      (id, account_id, post_id, canonical_key, provider, mode, model, status,
       requested_at, attempts, options_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT(id) DO NOTHING
  `).run(id, accountId, postId, canonicalKey, provider, mode, model, status,
    requestedAt || nowIso(), jsonStringify(options));
  return { ok: true, id };
}

function updateJobStatus({ id, status, progressLabel = null, pid = null, startedAt = null }) {
  const db = getDbSafe();
  if (!db) return null;
  const fields = ['status = ?'];
  const params = [status];
  if (progressLabel !== null) { fields.push('progress_label = ?'); params.push(progressLabel); }
  if (pid !== null) { fields.push('pid = ?'); params.push(pid); }
  if (startedAt !== null) { fields.push('started_at = COALESCE(started_at, ?)'); params.push(startedAt); }
  if (status === STATUS.running) {
    fields.push('attempts = attempts + 1');
  }
  params.push(id);
  db.prepare(`UPDATE creative_analysis_jobs SET ${fields.join(', ')} WHERE id = ?`).run(...params);
  return { ok: true };
}

function finishJob({ id, status, finishedAt = null, errorMessage = null, errorInfo = null, telemetry = null }) {
  const db = getDbSafe();
  if (!db) return null;
  const ts = finishedAt || nowIso();
  const fields = ['status = ?', 'finished_at = ?'];
  const params = [status, ts];
  if (errorMessage !== null) { fields.push('error_message = ?'); params.push(errorMessage); }
  if (errorInfo && typeof errorInfo === 'object') {
    fields.push('error_info_json = ?');
    params.push(jsonStringify(errorInfo));
  }
  if (telemetry && typeof telemetry === 'object') {
    fields.push('telemetry_json = ?');
    params.push(jsonStringify(telemetry));
  }
  params.push(id);
  db.prepare(`UPDATE creative_analysis_jobs SET ${fields.join(', ')} WHERE id = ?`).run(...params);
  return { ok: true };
}

function upsertAnalysis({ id, postId, accountId = null, provider, mode, model = null,
  status, finalValidationOk = false, analysisStatus = null, payload = {}, memory = {},
  evidence = {}, warnings = [], sourceDeletedAt = null, analyzedAt = null,
  inputHash = null,
  qualityStatus = null, pipelineValidationOk = null, substanceScore = null }) {
  const db = getDbSafe();
  if (!db) return null;
  const ts = nowIso();
  // Tri-state: true → 1, false → 0, null/undefined → NULL.
  const pipelineFlag = pipelineValidationOk === true ? 1
    : pipelineValidationOk === false ? 0
    : null;
  db.prepare(`
    INSERT INTO creative_post_analyses
      (id, post_id, account_id, provider, mode, model, status, final_validation_ok,
       analysis_status, payload_json, memory_json, evidence_json, warnings_json,
       source_deleted_at, analyzed_at, created_at, updated_at, input_hash,
       quality_status, pipeline_validation_ok, substance_score)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(post_id) DO UPDATE SET
      account_id              = excluded.account_id,
      provider                = excluded.provider,
      mode                    = excluded.mode,
      model                   = excluded.model,
      status                  = excluded.status,
      final_validation_ok     = excluded.final_validation_ok,
      analysis_status         = excluded.analysis_status,
      payload_json            = excluded.payload_json,
      memory_json             = excluded.memory_json,
      evidence_json           = excluded.evidence_json,
      warnings_json           = excluded.warnings_json,
      source_deleted_at       = excluded.source_deleted_at,
      analyzed_at             = excluded.analyzed_at,
      updated_at              = excluded.updated_at,
      input_hash              = excluded.input_hash,
      quality_status          = excluded.quality_status,
      pipeline_validation_ok  = excluded.pipeline_validation_ok,
      substance_score         = excluded.substance_score
  `).run(id, postId, accountId, provider, mode, model, status,
    finalValidationOk ? 1 : 0, analysisStatus,
    jsonStringify(payload), jsonStringify(memory), jsonStringify(evidence),
    jsonStringify(Array.isArray(warnings) ? warnings : []),
    sourceDeletedAt, analyzedAt, ts, ts, inputHash,
    qualityStatus, pipelineFlag,
    typeof substanceScore === 'number' ? substanceScore : null);
  return { ok: true };
}

function markAnalysisSourceDeleted({ postId, deletedAt = null }) {
  const db = getDbSafe();
  if (!db) return null;
  db.prepare(`
    UPDATE creative_post_analyses
    SET source_deleted_at = COALESCE(source_deleted_at, ?), updated_at = ?
    WHERE post_id = ?
  `).run(deletedAt || nowIso(), nowIso(), postId);
  return { ok: true };
}

// Called at bootstrap — any job still 'running' or 'queued' across a crash/quit
// is flipped to 'cancelled' so the Creative drawer doesn't show stale spinners.
function reconcileStaleJobs() {
  const db = getDbSafe();
  if (!db) return 0;
  const ts = nowIso();
  const result = db.prepare(`
    UPDATE creative_analysis_jobs
    SET status = ?,
        finished_at = COALESCE(finished_at, ?),
        error_message = COALESCE(error_message, ?)
    WHERE status IN ('running', 'queued')
  `).run(STATUS.cancelled, ts, 'interrupted (app restart)');
  return result.changes || 0;
}

module.exports = {
  insertJob,
  updateJobStatus,
  finishJob,
  upsertAnalysis,
  markAnalysisSourceDeleted,
  reconcileStaleJobs,
  STATUS,
  PROVIDER,
  MODE,
  QUALITY_STATUS,
};
