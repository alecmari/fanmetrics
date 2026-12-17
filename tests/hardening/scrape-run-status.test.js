'use strict';

// Hardening test: scrape-run-status
// Pins DEEP-017: finishRun() must NOT flip a terminal (cancelled/failed) run's status.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Hermetic DB setup
// ---------------------------------------------------------------------------
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-scrape-run-'));

// Stub electron before any electron-adjacent require.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [] },
  },
};

const { bootstrap, getDb, closeDatabase } = require('../../electron/v2/db/index');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  return bootstrap(path.join(TEST_BASE, 'db-' + _n + '.sqlite'));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// Module under test
// ---------------------------------------------------------------------------
const { insertRun, finishRun, STATUS, RUN_TYPE } = require('../../electron/v2/write-models/scrape-runs');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function readRunStatus(runId) {
  const db = getDb();
  const row = db.prepare('SELECT status FROM scrape_runs WHERE id = ?').get(runId);
  return row ? row.status : null;
}

let _seq = 0;
function makeRunId() {
  _seq++;
  return `test-run-${_seq}-${Date.now()}`;
}

// ---------------------------------------------------------------------------
// GREEN: a 'running' run CAN be finished to 'success'
// ---------------------------------------------------------------------------
test('GREEN — a running run can be finished to success', () => {
  freshDb();

  const runId = makeRunId();
  insertRun({
    id: runId,
    runType: RUN_TYPE.dashboard,
    status: STATUS.running,
    startedAt: '2024-01-01T00:00:00.000Z',
  });

  // Precondition: run is in 'running' state.
  assert.equal(readRunStatus(runId), STATUS.running, 'precondition: status should be running');

  finishRun({ id: runId, status: STATUS.success, finishedAt: '2024-01-01T00:01:00.000Z' });

  // Postcondition: status flipped to 'success'.
  assert.equal(readRunStatus(runId), STATUS.success, 'a running run should be finishable to success');
});

// ---------------------------------------------------------------------------
// EXECUTABLE BACKLOG: DEEP-017 — finishRun() must not overwrite a cancelled run's status
// ---------------------------------------------------------------------------
// EXECUTABLE BACKLOG: DEEP-017 — finishRun() unconditionally UPDATEs by id, so calling finishRun(id,'success') on a cancelled run flips it to 'success'. The WHERE clause needs AND status NOT IN ('cancelled','failed') to guard terminal states.
test('RED (DEEP-017) — finishRun does NOT flip a cancelled run to success', () => {
  freshDb();

  const runId = makeRunId();

  // Insert a run initially as 'running' then mark it cancelled via finishRun.
  insertRun({
    id: runId,
    runType: RUN_TYPE.dashboard,
    status: STATUS.running,
    startedAt: '2024-01-01T00:00:00.000Z',
  });

  // Cancel it (this represents an explicit user cancellation or reconcileStaleRuns).
  finishRun({ id: runId, status: STATUS.cancelled, finishedAt: '2024-01-01T00:00:30.000Z' });

  // Precondition: run is now cancelled.
  assert.equal(readRunStatus(runId), STATUS.cancelled, 'precondition: run should be cancelled');

  // Now attempt to finish it as 'success' — a terminal run must resist this.
  finishRun({ id: runId, status: STATUS.success, finishedAt: '2024-01-01T00:01:00.000Z' });

  // CORRECT behavior: status must remain 'cancelled'.
  // CURRENT behavior: finishRun's unconditional UPDATE flips it to 'success' -> ASSERTION FAILS -> RED.
  assert.equal(
    readRunStatus(runId),
    STATUS.cancelled,
    'DEEP-017: a cancelled run must not be flipped to success by a subsequent finishRun call'
  );
});

// ---------------------------------------------------------------------------
// GREEN: a 'failed' run also must not be re-finished (companion guard)
// This test documents the same class of bug for 'failed' terminal state.
// Currently also RED for the same root cause; mark as EXECUTABLE BACKLOG.
// ---------------------------------------------------------------------------
// EXECUTABLE BACKLOG: DEEP-017 — same unconditional UPDATE also flips 'failed' runs to 'success'
test('RED (DEEP-017) — finishRun does NOT flip a failed run to success', () => {
  freshDb();

  const runId = makeRunId();

  insertRun({
    id: runId,
    runType: RUN_TYPE.history,
    status: STATUS.running,
    startedAt: '2024-01-01T00:00:00.000Z',
  });

  finishRun({
    id: runId,
    status: STATUS.failed,
    finishedAt: '2024-01-01T00:00:30.000Z',
    errorMessage: 'network error',
  });

  assert.equal(readRunStatus(runId), STATUS.failed, 'precondition: run should be failed');

  // Attempt to overwrite a failed run with success.
  finishRun({ id: runId, status: STATUS.success, finishedAt: '2024-01-01T00:01:00.000Z' });

  // CORRECT behavior: status must remain 'failed'.
  // CURRENT behavior: unconditional UPDATE flips it -> ASSERTION FAILS -> RED.
  assert.equal(
    readRunStatus(runId),
    STATUS.failed,
    'DEEP-017: a failed run must not be flipped to success by a subsequent finishRun call'
  );
});
