'use strict';

const { mirror } = require('./mirror');
const { insertRun, finishRun, insertRawResult, RUN_TYPE, STATUS } = require('../write-models/scrape-runs');

// Lifecycle code for the L2 rejection below. The full COLLECTOR_ERROR_CLASS
// taxonomy that gives this code a class (§11 of the collector contract) is W-wave
// scaffolding and does not exist yet; the NAME is fixed here now so the later
// mapping has a real producer to bind to, and so an operator grepping for it
// finds the one throw site.
const E_RUN_LEDGER_UNAVAILABLE = 'E_RUN_LEDGER_UNAVAILABLE';

function _ledgerUnavailable(id, cause) {
  const why = cause && cause.message ? cause.message : 'run ledger unavailable (no database)';
  const err = new Error(`[scrape-runs] run ledger INSERT failed for run ${id}: ${why}`);
  err.code = E_RUN_LEDGER_UNAVAILABLE;
  if (cause) err.cause = cause;
  return err;
}

// L2 — a `run_id` implies a durable ledger row, so the run INSERT is a HARD
// write, NOT a `mirror()`.
//
// `mirror()` swallows the failure and returns null (ingest/mirror.js:10-16),
// which meant a caller could be handed a run_id whose row was never written:
// every later finishRun/insertRawResult for that id then updated nothing, the
// run was invisible to the activity read model, and the scrape appeared to
// succeed while leaving no trace. A ledger that silently loses its first row is
// worse than no ledger, because everything downstream still trusts it.
//
// A null return from insertRun means getDbSafe() handed back null (SQLite
// bootstrap failed) — that is exactly the "no row" case, so it throws too. The
// other mirrors below stay soft on purpose: raw results are forensics and the
// finish update is a correction to a row that already exists.
function mirrorInsertRun({ id, accountId, platformKey, basePlatform, runType, startedAt, meta }) {
  let result;
  try {
    result = insertRun({ id, accountId, platformKey, basePlatform, runType, status: STATUS.running, startedAt, meta });
  } catch (err) {
    throw _ledgerUnavailable(id, err);
  }
  if (!result || result.ok !== true) throw _ledgerUnavailable(id, null);
  return result;
}

// errorCode / errorDetail are forwarded (they were dropped here until S2-P8-P2).
// finishRun has accepted both since migration 013 (write-models/scrape-runs.js),
// so every typed code a caller supplied was silently discarded at this boundary
// and then reverse-derived from the free-text message by classifyError() — which
// is a guess standing in for a fact the caller already had.
function mirrorFinishRun({ id, status, finishedAt, durationMs, errorMessage, errorCode, errorDetail, meta }) {
  mirror(
    () => finishRun({ id, status, finishedAt, durationMs, errorMessage, errorCode, errorDetail, meta }),
    { op: 'finish-run', context: { id, status } },
  );
}

function mirrorInsertRawResult({ runId, accountId, platformKey, basePlatform, rawJson, normalizedJson, capturedAt }) {
  mirror(
    () => insertRawResult({ runId, accountId, platformKey, basePlatform, rawJson, normalizedJson, capturedAt }),
    { op: 'insert-raw-result', context: { runId, platformKey } },
  );
}

module.exports = {
  mirrorInsertRun, mirrorFinishRun, mirrorInsertRawResult,
  RUN_TYPE, STATUS, E_RUN_LEDGER_UNAVAILABLE,
};
