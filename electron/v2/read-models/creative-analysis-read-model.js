'use strict';

const { tryDb } = require('../db/helpers/db-safe');
const visualAssetsReadModel = require('./post-visual-assets');


function _parseJson(text, fallback) {
  if (!text) return fallback;
  try { return JSON.parse(text); } catch (_) { return fallback; }
}

function _mapJobRow(row) {
  return {
    id: row.id,
    accountId: row.account_id || null,
    postId: row.post_id || null,
    canonicalKey: row.canonical_key || null,
    provider: row.provider,
    mode: row.mode,
    model: row.model || null,
    status: row.status,
    progressLabel: row.progress_label || null,
    requestedAt: row.requested_at,
    startedAt: row.started_at || null,
    finishedAt: row.finished_at || null,
    attempts: row.attempts || 0,
    pid: row.pid || null,
    errorMessage: row.error_message || null,
    // _parseJson returns the {} fallback on missing/invalid JSON, so legacy
    // rows that pre-date migration 003 still read as {}.
    errorInfo: _parseJson(row.error_info_json, {}),
    options: _parseJson(row.options_json, {}),
    telemetry: _parseJson(row.telemetry_json, {}),
  };
}

function _mapAnalysisRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    postId: row.post_id,
    accountId: row.account_id || null,
    provider: row.provider,
    mode: row.mode,
    model: row.model || null,
    status: row.status,
    finalValidationOk: !!row.final_validation_ok,
    analysisStatus: row.analysis_status || null,
    payload: _parseJson(row.payload_json, {}),
    memory: _parseJson(row.memory_json, {}),
    evidence: _parseJson(row.evidence_json, {}),
    warnings: _parseJson(row.warnings_json, []),
    sourceDeletedAt: row.source_deleted_at || null,
    analyzedAt: row.analyzed_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    inputHash: row.input_hash || null,
    qualityStatus: row.quality_status || null,
    pipelineValidationOk: row.pipeline_validation_ok == null
      ? null
      : row.pipeline_validation_ok === 1,
    substanceScore: row.substance_score == null ? null : row.substance_score,
  };
}

function loadJobsForAccount(accountId, { limit = 100 } = {}) {
  const db = tryDb();
  if (!db) return { accountId, jobs: [] };
  const rows = db.prepare(`
    SELECT * FROM creative_analysis_jobs
    WHERE account_id = ?
    ORDER BY requested_at DESC
    LIMIT ?
  `).all(accountId, Math.min(limit, 500));
  return { accountId, jobs: rows.map(_mapJobRow) };
}

function loadActiveJobs() {
  const db = tryDb();
  if (!db) return [];
  const rows = db.prepare(`
    SELECT * FROM creative_analysis_jobs
    WHERE status IN ('queued', 'running')
    ORDER BY requested_at ASC
  `).all();
  return rows.map(_mapJobRow);
}

function loadJobByPostId(postId) {
  const db = tryDb();
  if (!db) return null;
  const row = db.prepare(`
    SELECT * FROM creative_analysis_jobs
    WHERE post_id = ?
    ORDER BY requested_at DESC
    LIMIT 1
  `).get(postId);
  return row ? _mapJobRow(row) : null;
}

function loadAnalysisForPost(postId) {
  const db = tryDb();
  if (!db) return null;
  const row = db.prepare(`
    SELECT * FROM creative_post_analyses WHERE post_id = ?
  `).get(postId);
  return _mapAnalysisRow(row);
}

function loadAnalysesForAccount(accountId, { limit = 200 } = {}) {
  const db = tryDb();
  if (!db) return { accountId, analyses: [] };
  const rows = db.prepare(`
    SELECT * FROM creative_post_analyses
    WHERE account_id = ?
    ORDER BY analyzed_at DESC NULLS LAST, updated_at DESC
    LIMIT ?
  `).all(accountId, Math.min(limit, 1000));
  return { accountId, analyses: rows.map(_mapAnalysisRow) };
}

// Merged view used by post drawer: returns { analysis, activeJob, lastJob }.
// analysis may be null if the post has never been analyzed.
function loadCreativeStateForPost(postId) {
  const db = tryDb();
  if (!db) return { analysis: null, activeJob: null, lastJob: null, visualAsset: null };
  const analysisRow = db.prepare(`
    SELECT * FROM creative_post_analyses WHERE post_id = ?
  `).get(postId);
  const lastJobRow = db.prepare(`
    SELECT * FROM creative_analysis_jobs
    WHERE post_id = ?
    ORDER BY requested_at DESC
    LIMIT 1
  `).get(postId);
  const activeJobRow = db.prepare(`
    SELECT * FROM creative_analysis_jobs
    WHERE post_id = ? AND status IN ('queued', 'running')
    ORDER BY requested_at DESC
    LIMIT 1
  `).get(postId);
  const visualAsset = visualAssetsReadModel.loadPostVisualAsset(postId);
  return {
    analysis: _mapAnalysisRow(analysisRow),
    activeJob: activeJobRow ? _mapJobRow(activeJobRow) : null,
    lastJob: lastJobRow ? _mapJobRow(lastJobRow) : null,
    visualAsset,
  };
}

module.exports = {
  loadJobsForAccount,
  loadActiveJobs,
  loadJobByPostId,
  loadAnalysisForPost,
  loadAnalysesForAccount,
  loadCreativeStateForPost,
};
