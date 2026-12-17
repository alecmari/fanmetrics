'use strict';

// Creative analysis service — the orchestrator between the IPC layer, the
// SQLite job/analysis tables, and the local-lab provider. One active run at a
// time per post (enqueueing the same post while a job is in-flight returns the
// existing job id). Progress events are broadcast to every BrowserWindow on
// CHANNELS.CREATIVE.PROGRESS; the renderer app.js subscribes once and fans out
// to the post drawer.
//
// The service avoids any renderer / Electron-frontend coupling apart from the
// BrowserWindow broadcast, which is lazy-required to keep this file test-able.

const { v4: uuidv4 } = require('uuid');
const log = require('electron-log');
const { app } = require('electron');

const { nowIso } = require('../v2/db/helpers/timestamps');
const writeModel = require('../v2/write-models/creative-analysis');
const visualWriteModel = require('../v2/write-models/post-visual-assets');
const readModel = require('../v2/read-models/creative-analysis-read-model');
const { getDb } = require('../v2/db');
const { runLabAnalysis } = require('./local-lab-provider');
const llamaServer = require('./llama-server');
const modelInstall = require('./model-install');
const { PROVIDER, MODE, SUPPORTED_BASES, DEFAULTS } = require('./constants');

// Channel is imported lazily to avoid a require-cycle with ipc-contract
// consumers during bootstrap ordering — the contract has no deps.
const { CHANNELS } = require('../ipc-contract');

// In-memory registry of active controllers keyed by job id. Every controller
// owns a cancel() function + its AbortController. Jobs that have completed or
// failed are removed here (but persist in the DB).
const _active = new Map();

// Pull-based dependency injection for settings so tests can stub the loader
// without requiring the full electron/store layer.
let _settingsLoader = null;
function setSettingsLoader(fn) { _settingsLoader = fn; }

function _loadSettings() {
  if (_settingsLoader) return _settingsLoader() || {};
  try {
    // Lazy require so the service module doesn't eagerly drag in the store.
    const store = require('../store');
    return store.loadSettings ? (store.loadSettings() || {}) : {};
  } catch (_) {
    return {};
  }
}

function _resolveConfig(overrides = {}) {
  const s = _loadSettings();
  const enabled = overrides.enabled != null
    ? !!overrides.enabled
    : s.creativeAnalysisEnabled === true;
  const autoQueue = overrides.autoQueue != null
    ? !!overrides.autoQueue
    : s.creativeAnalysisAutoQueue === true;
  const provider = overrides.provider === PROVIDER.mock ? PROVIDER.mock : DEFAULTS.provider;
  return {
    enabled,
    autoQueue,
    provider,
    mode: DEFAULTS.mode,
    model: DEFAULTS.model,
    // Internal/test-only overrides. These are deliberately not loaded from
    // settings: the lab is bundled with the app, and the model is fixed.
    labPath: overrides.labPath || DEFAULTS.labPath,
    pythonPath: overrides.pythonPath || DEFAULTS.pythonPath,
    maxDurationSec: Number(overrides.maxDurationSec || DEFAULTS.maxDurationSec),
    maxFileMb: Number(overrides.maxFileMb || DEFAULTS.maxFileMb),
    userDataDir: overrides.userDataDir || (app && app.getPath ? app.getPath('userData') : null),
  };
}

function _broadcast(payload) {
  try {
    // Lazy require BrowserWindow — unit tests may run with no electron runtime.
    const { BrowserWindow } = require('electron');
    const wins = BrowserWindow.getAllWindows ? BrowserWindow.getAllWindows() : [];
    for (const w of wins) {
      // isDestroyed() is optional in tests — fall back to "alive" when absent.
      if (!w.isDestroyed || !w.isDestroyed()) {
        w.webContents.send(CHANNELS.CREATIVE.PROGRESS, payload);
      }
    }
  } catch (_) { /* test context or no windows */ }
}

// --- Quality gate + error classifier ----------------------------------------
// These two helpers exist to stop the renderer from showing repaired-default
// shells as "Analyzed" and to stop raw stderr / Python tracebacks from
// becoming user-facing job messages. Both are deliberately pure functions so
// they can be exercised directly from tests via service._classifyError /
// service._computeQuality (exported below).

const QUALITY_STATUS = writeModel.QUALITY_STATUS;

const TECH_DETAIL_CAP = 8192; // SQLite row hygiene; enough for a long traceback tail.

function _truncTail(value) {
  if (value == null) return null;
  const s = String(value);
  return s.length > TECH_DETAIL_CAP ? s.slice(-TECH_DETAIL_CAP) : s;
}

const _ERROR_PATTERNS = [
  // Order matters — first match wins.
  { code: 'ACQUISITION_NO_VIDEO',
    re: /there is no video in this post/i,
    msg: "This post doesn't contain a video the analyzer can read yet." },
  { code: 'DOWNLOAD_FORBIDDEN',
    re: /\b403\b|forbidden/i,
    msg: 'The platform refused the download. Reconnect the account and retry.' },
  { code: 'AI_SERVER_DISCONNECTED',
    re: /remotedisconnected|connection (refused|aborted|reset)/i,
    msg: 'Lost connection to the local AI server. Try again.' },
  { code: 'PYTHON_OUTDATED',
    re: /python 3\.\d.*deprecat|requires python 3\.1\d/i,
    msg: 'Python 3.10+ is required. Update Python and retry.' },
  { code: 'MEDIA_TOO_LONG',
    re: /duration exceeds|\btoo long\b|maxduration/i,
    msg: "This post is longer than the analyzer's limit." },
  { code: 'SCHEMA_INVALID',
    re: /schema validation|failed schema/i,
    msg: "The analyzer's output didn't match the expected format." },
];

const _ERROR_BY_CODE = {
  DISABLED:            'Creative Analysis is disabled in settings.',
  MODEL_NOT_INSTALLED: "Creative Analysis model isn't installed yet. Open Settings → Experimental → Creative Analysis.",
  SIDECAR_FAILED:      'Local AI server failed to start. Try again in a moment.',
  MISSING_PAYLOAD:     "The analyzer didn't produce a complete result. Try again.",
  PROVIDER_UNAVAILABLE: 'Creative Analysis is not available on this install.',
};

function _classifyError(labError, telemetry = {}) {
  const rawMessage = labError && labError.message ? String(labError.message) : String(labError || '');
  const stderrTail = telemetry.stderrTail != null ? String(telemetry.stderrTail) : '';
  const stdoutTail = telemetry.stdoutTail != null ? String(telemetry.stdoutTail) : '';
  const technicalDetails = {
    rawMessage: _truncTail(rawMessage),
    stderrTail: _truncTail(stderrTail),
    stdoutTail: _truncTail(stdoutTail),
  };

  // 1. Honor an explicit error code that the provider/sidecar already set.
  const explicit = labError && labError.code ? String(labError.code) : null;
  if (explicit && _ERROR_BY_CODE[explicit]) {
    // MISSING_PAYLOAD presents as SCHEMA_INVALID to the user.
    const code = explicit === 'MISSING_PAYLOAD' ? 'SCHEMA_INVALID' : explicit;
    return { code, userMessage: _ERROR_BY_CODE[explicit], technicalDetails };
  }

  // 2. Pattern-match the haystack of message + stderr + stdout.
  const haystack = `${rawMessage}\n${stderrTail}\n${stdoutTail}`;
  for (const { code, re, msg } of _ERROR_PATTERNS) {
    if (re.test(haystack)) {
      return { code, userMessage: msg, technicalDetails };
    }
  }

  return {
    code: 'UNKNOWN',
    userMessage: 'Creative Analysis failed. Tap Details for more.',
    technicalDetails,
  };
}

// "unknown" is the schema default the lab inserts when a field couldn't be
// produced or repaired — not a real value. Treat it as missing for substance.
function _isMeaningful(value) {
  if (value == null) return false;
  const s = String(value).trim();
  return s.length > 0 && s.toLowerCase() !== 'unknown';
}

function _hasMeaningfulMove(move) {
  if (!move || typeof move !== 'object') return false;
  // Reject the literal default shell {priority:'medium', action:'unknown', why:'unknown'}.
  return _isMeaningful(move.action) || _isMeaningful(move.why);
}

function _hasMeaningfulMoment(moment) {
  if (!moment || typeof moment !== 'object') return false;
  return _isMeaningful(moment.visuals) || _isMeaningful(moment.creativeImportance);
}

function _computeQuality(labResult) {
  const payload = (labResult && labResult.payload) || {};
  const verdict = (payload.creativeVerdict && typeof payload.creativeVerdict === 'object')
    ? payload.creativeVerdict
    : {};
  const moments = Array.isArray(payload.momentMap) ? payload.momentMap : [];
  // Renderer-facing payload may use `nextMoves`; raw lab uses `nextCreativeMoves`.
  const moves = Array.isArray(payload.nextMoves)
    ? payload.nextMoves
    : (Array.isArray(payload.nextCreativeMoves) ? payload.nextCreativeMoves : []);
  const warnings = Array.isArray(labResult && labResult.warnings) ? labResult.warnings : [];

  const summaryHit = _isMeaningful(verdict.summary) ? 0.25 : 0;
  const triggerHit = _isMeaningful(verdict.fanTriggerHypothesis) ? 0.25 : 0;
  const momentHit  = moments.some(_hasMeaningfulMoment) ? 0.25 : 0;
  const moveHit    = moves.some(_hasMeaningfulMove) ? 0.25 : 0;

  // A schema-failure warning means the model never produced a real payload —
  // anything that "looks substantive" through the gates above is then almost
  // certainly default backfill. Zero out the score so it can't pass.
  const schemaFailureWarning = warnings.some((w) =>
    typeof w === 'string'
    && (/failed schema validation/i.test(w) || /produced a payload that failed schema/i.test(w))
  );

  const substanceScore = schemaFailureWarning
    ? 0
    : (summaryHit + triggerHit + momentHit + moveHit);

  const pipelineValidationOk = (labResult && typeof labResult.pipelineValidationOk === 'boolean')
    ? labResult.pipelineValidationOk
    : null;
  const finalValidationOk = !!(labResult && labResult.finalValidationOk);
  const hasSubstance = substanceScore >= 0.5;

  const qualityStatus = (finalValidationOk && pipelineValidationOk !== false && hasSubstance)
    ? QUALITY_STATUS.validated
    : QUALITY_STATUS.needsReview;

  return { qualityStatus, pipelineValidationOk, substanceScore };
}

function _resolvePostRef(ref = {}) {
  // Accept either { postId } or { canonicalKey } or { accountId, platformKey,
  // externalPostId, url }. Return the DB row or null.
  const db = getDb();
  if (ref.postId) {
    return db.prepare(`
      SELECT id, account_id, platform_key, base_platform, external_post_id,
             canonical_key, url, deleted_at
      FROM posts WHERE id = ?
    `).get(ref.postId);
  }
  if (ref.canonicalKey) {
    return db.prepare(`
      SELECT id, account_id, platform_key, base_platform, external_post_id,
             canonical_key, url, deleted_at
      FROM posts WHERE canonical_key = ?
    `).get(ref.canonicalKey);
  }
  if (ref.accountId && ref.platformKey && ref.externalPostId) {
    return db.prepare(`
      SELECT id, account_id, platform_key, base_platform, external_post_id,
             canonical_key, url, deleted_at
      FROM posts WHERE account_id = ? AND platform_key = ? AND external_post_id = ?
    `).get(ref.accountId, ref.platformKey, ref.externalPostId);
  }
  return null;
}

function _existingActiveJobForPost(postId) {
  return readModel.loadJobByPostId(postId);
}

/**
 * Enqueue a creative analysis for a post. Returns { ok, jobId, reused? } on
 * success or { error, code? } on rejection. The job runs asynchronously;
 * callers subscribe to CREATIVE.PROGRESS for updates.
 */
function enqueuePostAnalysis(ref, overrides = {}) {
  const cfg = _resolveConfig(overrides);
  if (!cfg.enabled && !overrides._forceEnqueue) {
    return { error: 'Creative analysis is disabled in settings', code: 'DISABLED' };
  }
  const post = _resolvePostRef(ref);
  if (!post) return { error: 'Post not found', code: 'NOT_FOUND' };
  if (!post.url) return { error: 'Post has no URL to analyze', code: 'NO_URL' };
  if (!SUPPORTED_BASES.includes(post.base_platform)) {
    return { error: `Unsupported platform: ${post.base_platform}`, code: 'UNSUPPORTED_PLATFORM' };
  }
  if (post.deleted_at) {
    return { error: 'Post is marked deleted', code: 'DELETED' };
  }

  const current = readModel.loadCreativeStateForPost(post.id);
  if (!overrides.force && current && current.analysis) {
    return {
      ok: true,
      reused: true,
      ready: true,
      analysisId: current.analysis.id,
      jobId: current.lastJob ? current.lastJob.id : null,
    };
  }

  // Return the existing job id if one is already in flight for this post.
  const existing = _existingActiveJobForPost(post.id);
  if (!overrides.force && existing && (existing.status === 'queued' || existing.status === 'running')) {
    return { ok: true, jobId: existing.id, reused: true };
  }

  const jobId = uuidv4();
  const requestedAt = nowIso();
  writeModel.insertJob({
    id: jobId,
    accountId: post.account_id,
    postId: post.id,
    canonicalKey: post.canonical_key,
    provider: cfg.provider,
    mode: cfg.mode,
    model: cfg.model,
    status: writeModel.STATUS.queued,
    requestedAt,
    options: {
      maxDurationSec: cfg.maxDurationSec,
      maxFileMb: cfg.maxFileMb,
      url: post.url,
      basePlatform: post.base_platform,
      platformKey: post.platform_key,
      analysisPreset: cfg.mode,
    },
  });

  _broadcast({
    type: 'queued',
    jobId,
    postId: post.id,
    accountId: post.account_id,
    status: 'queued',
    at: requestedAt,
  });

  // Kick off asynchronously. We don't await — the promise is owned by the
  // registry entry so cancel() still works.
  setImmediate(() => _runJob(jobId, post, cfg).catch((err) => {
    log.warn(`[creative-analysis] job ${jobId} crashed: ${err && err.message}`);
  }));

  return { ok: true, jobId, reused: false };
}

async function _runJob(jobId, post, cfg) {
  const controller = new AbortController();

  const entry = {
    jobId,
    postId: post.id,
    accountId: post.account_id,
    controller,
    cancel: () => controller.abort(),
    cancelProvider: null,
    // Mirrors the gate at the sidecar boot block below — only non-mock
    // providers spin up llama-server. cancelJob() uses this as a ref-count
    // signal to decide whether stopping the sidecar is safe.
    usesSidecar: cfg.provider !== PROVIDER.mock,
  };
  _active.set(jobId, entry);

  writeModel.updateJobStatus({
    id: jobId,
    status: writeModel.STATUS.running,
    progressLabel: 'starting',
    startedAt: nowIso(),
  });
  _broadcast({
    type: 'started',
    jobId, postId: post.id, accountId: post.account_id,
    status: 'running', stage: 'starting', at: nowIso(),
  });

  let labResult = null;
  let labError = null;

  // Helper that broadcasts progress for THIS job. Used both by the lab's
  // own stage events and by the sidecar startup gate below — keeping both
  // sources on the same channel means the renderer never has to know
  // whether the loading-model bar comes from llama-server or from Python.
  const emitProgress = (p) => {
    writeModel.updateJobStatus({ id: jobId, status: writeModel.STATUS.running, progressLabel: p.stage });
    _broadcast({
      type: 'progress',
      jobId, postId: post.id, accountId: post.account_id,
      status: 'running',
      stage: p.stage,
      detail: p.detail || null,
      percent: p.percent != null ? p.percent : null,
      at: nowIso(),
    });
  };

  // Settings can change after a job is queued but before setImmediate starts
  // the runner. Re-check immediately before the sidecar gate so turning the
  // feature off also prevents a cold model load.
  if (!_resolveConfig().enabled) {
    labError = Object.assign(
      new Error('Creative Analysis is disabled in settings.'),
      { code: 'DISABLED' },
    );
  }

  // Bring the embedded inference sidecar up before the Python lab boots.
  // It's idempotent — if a previous job left it warm, ensureRunning() is a
  // no-op apart from refreshing the idle clock. The mock provider doesn't
  // need it (it returns canned data), so skip in that case.
  let sidecarUrl = null;
  if (!labError && cfg.provider !== PROVIDER.mock) {
    if (!modelInstall.isInstalled()) {
      labError = Object.assign(
        new Error('Creative Analysis model is not installed. Open Settings → Experimental → Creative Analysis and run Download model.'),
        { code: 'MODEL_NOT_INSTALLED' },
      );
    } else {
      try {
        sidecarUrl = await llamaServer.ensureRunning(emitProgress);
      } catch (err) {
        labError = Object.assign(
          new Error(err.message || 'Local AI server failed to start'),
          { code: err.code || 'SIDECAR_FAILED', cause: err },
        );
      }
    }
  }

  try {
    if (labError) throw labError; // skip into the error path below
    const handle = runLabAnalysis({
      postUrl: post.url,
      postId: post.id,
      jobId,
      basePlatform: post.base_platform,
      mode: cfg.mode,
      model: cfg.model,
      labPath: cfg.labPath,
      pythonPath: cfg.pythonPath,
      maxDurationSec: cfg.maxDurationSec,
      maxFileMb: cfg.maxFileMb,
      provider: cfg.provider,
      userDataDir: cfg.userDataDir,
      ollamaUrl: sidecarUrl,
      signal: controller.signal,
      onProgress: emitProgress,
      onWarning: (msg) => {
        _broadcast({
          type: 'warning',
          jobId, postId: post.id, accountId: post.account_id,
          message: msg, at: nowIso(),
        });
      },
    });
    // Store provider pid in DB for debugging orphaned processes.
    if (handle.pid != null) {
      writeModel.updateJobStatus({ id: jobId, status: writeModel.STATUS.running, pid: handle.pid });
    }
    entry.cancelProvider = handle.cancel;
    labResult = await handle.promise;
    // Refresh the sidecar's idle clock now that we've completed a request.
    // The Python lab may run for many minutes on a long video; we want the
    // 30-min idle stop measured from "last successful job", not "spawn".
    if (sidecarUrl) llamaServer.touch();
  } catch (err) {
    labError = err;
  } finally {
    _active.delete(jobId);
  }

  const finishedAt = nowIso();
  if (labError) {
    const isCancellation = labError.code === 'CANCELLED'
      || labError.name === 'AbortError'
      || controller.signal.aborted;
    if (isCancellation) {
      writeModel.finishJob({
        id: jobId,
        status: writeModel.STATUS.cancelled,
        finishedAt,
        telemetry: labError.telemetry || {},
      });
      _broadcast({
        type: 'cancelled',
        jobId, postId: post.id, accountId: post.account_id,
        status: 'cancelled', at: finishedAt,
      });
      return;
    }
    const errorInfo = _classifyError(labError, labError.telemetry || {});
    writeModel.finishJob({
      id: jobId,
      status: writeModel.STATUS.failed,
      finishedAt,
      // errorMessage now carries the short user-facing message; the raw
      // stderr/traceback stays in errorInfo.technicalDetails + telemetry_json.
      errorMessage: errorInfo.userMessage,
      errorInfo,
      telemetry: labError.telemetry || {},
    });
    _broadcast({
      type: 'failed',
      jobId, postId: post.id, accountId: post.account_id,
      status: 'failed',
      code: errorInfo.code,
      message: errorInfo.userMessage,
      at: finishedAt,
    });
    return;
  }

  if (labResult && labResult.status === 'cancelled') {
    writeModel.finishJob({
      id: jobId,
      status: writeModel.STATUS.cancelled,
      finishedAt,
      telemetry: labResult.telemetry || {},
    });
    _broadcast({
      type: 'cancelled',
      jobId, postId: post.id, accountId: post.account_id,
      status: 'cancelled', at: finishedAt,
    });
    return;
  }

  // Success path — persist the analysis and mark the job success.
  const quality = _computeQuality(labResult);
  writeModel.upsertAnalysis({
    id: uuidv4(),
    postId: post.id,
    accountId: post.account_id,
    provider: cfg.provider,
    mode: cfg.mode,
    model: labResult.model || cfg.model,
    status: labResult.status || 'ok',
    finalValidationOk: !!labResult.finalValidationOk,
    analysisStatus: labResult.analysisStatus,
    payload: labResult.payload || {},
    memory: labResult.memory || {},
    evidence: labResult.evidence || {},
    warnings: labResult.warnings || [],
    analyzedAt: finishedAt,
    qualityStatus: quality.qualityStatus,
    pipelineValidationOk: quality.pipelineValidationOk,
    substanceScore: quality.substanceScore,
  });

  // Persist the first-frame visual asset, if the lab produced one. Wrapped in
  // try/catch so a thumbnail write failure can never fail the analysis job.
  // Insert-only at the write-model layer — reanalysis never overwrites.
  let hasVisualAsset = false;
  if (labResult.visualAsset && Buffer.isBuffer(labResult.visualAsset.bytes)) {
    try {
      const result = visualWriteModel.insertPostVisualAssetIfMissing({
        postId: post.id,
        assetType: labResult.visualAsset.assetType,
        mimeType: labResult.visualAsset.mimeType,
        width: labResult.visualAsset.width || null,
        height: labResult.visualAsset.height || null,
        bytes: labResult.visualAsset.bytes,
        source: labResult.visualAsset.source,
        generatedAt: labResult.visualAsset.generatedAt || null,
      });
      // True when this run inserted a new asset row. (Existing rows from
      // prior analyses are preserved silently — the renderer will already
      // have that data URL on hand from the last successful run.)
      hasVisualAsset = !!(result && result.inserted);
    } catch (err) {
      try { log.warn('[creative-service] visual asset persistence failed:', err && err.message); } catch (_) { /* ignore */ }
    }
  }

  writeModel.finishJob({
    id: jobId,
    status: writeModel.STATUS.success,
    finishedAt,
    telemetry: labResult.telemetry || {},
  });
  _broadcast({
    type: 'success',
    jobId, postId: post.id, accountId: post.account_id,
    status: 'success',
    finalValidationOk: !!labResult.finalValidationOk,
    qualityStatus: quality.qualityStatus,
    pipelineValidationOk: quality.pipelineValidationOk,
    hasVisualAsset,
    at: finishedAt,
  });
}

/**
 * Cancel an in-flight job. Idempotent — returns { ok: true } whether the job
 * was active or not.
 */
function cancelJob(jobId) {
  const entry = _active.get(jobId);
  if (entry) {
    try { if (entry.cancelProvider) entry.cancelProvider(); } catch (_) { /* ignore */ }
    try { entry.controller.abort(); } catch (_) { /* ignore */ }
    // The user's cancel signal also implies "I don't want the local AI server
    // sitting on ~6 GB of model RAM" — the 30-min idle timer would eventually
    // reap it, but that's far longer than the user expects after a manual
    // cancel. Stop the sidecar eagerly, but only when no other in-flight job
    // still depends on it. Fire-and-forget so cancelJob's IPC reply doesn't
    // wait on the SIGTERM grace window.
    if (entry.usesSidecar) {
      let othersNeedSidecar = false;
      for (const [otherId, other] of _active) {
        if (otherId !== jobId && other.usesSidecar) { othersNeedSidecar = true; break; }
      }
      if (!othersNeedSidecar) {
        llamaServer.stop().catch((err) => {
          try { log.warn('[creative-analysis] sidecar stop after cancel failed:', err && err.message); } catch (_) { /* ignore */ }
        });
      }
    }
  } else {
    // Not in registry — flip the DB row directly if it's still queued/running
    // (e.g., service lost track after a restart but reconcile hasn't run).
    writeModel.finishJob({
      id: jobId,
      status: writeModel.STATUS.cancelled,
      finishedAt: nowIso(),
      errorMessage: 'cancelled (no active controller)',
    });
  }
  return { ok: true };
}

function getCreativeStateForPost(postId) {
  return readModel.loadCreativeStateForPost(postId);
}

function listJobsForAccount(accountId, opts) {
  return readModel.loadJobsForAccount(accountId, opts);
}

function autoEnqueueAfterScrape({ accountId, platformKey, basePlatform, externalPostId, url }) {
  const cfg = _resolveConfig();
  if (!cfg.enabled || !cfg.autoQueue) return { ok: false, skipped: 'auto-queue-disabled' };
  if (!SUPPORTED_BASES.includes(basePlatform)) return { ok: false, skipped: 'unsupported-platform' };
  if (!url) return { ok: false, skipped: 'no-url' };
  return enqueuePostAnalysis({ accountId, platformKey, externalPostId });
}

function reconcileOnBoot() {
  const changed = writeModel.reconcileStaleJobs();
  if (changed > 0) log.info(`[creative-analysis] reconciled ${changed} stale job(s) on boot`);
  return changed;
}

module.exports = {
  enqueuePostAnalysis,
  cancelJob,
  getCreativeStateForPost,
  listJobsForAccount,
  autoEnqueueAfterScrape,
  reconcileOnBoot,
  setSettingsLoader,
  PROVIDER,
  MODE,
  SUPPORTED_BASES,
  QUALITY_STATUS,
  // Test bridges (underscore-prefixed; same convention as local-lab-provider).
  _classifyError,
  _computeQuality,
};
