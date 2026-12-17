'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-scrape-runs-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { insertRun, finishRun, insertRawResult, reconcileStaleRuns,
  acknowledgeRuns, acknowledgeAllFailed, pruneOldRuns,
  RUN_TYPE, STATUS } = require('../electron/v2/write-models/scrape-runs');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('insertRun → finishRun(success) updates the same row', () => {
  freshDb();
  upsertAccount({ id: 'acc-r1', name: 'Run Account' });
  const runId = 'run-test-1';
  insertRun({ id: runId, accountId: 'acc-r1', platformKey: 'instagram', basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: new Date().toISOString() });
  let row = getDb().prepare('SELECT * FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.status, STATUS.running, 'initial status should be running');
  finishRun({ id: runId, status: STATUS.success, finishedAt: new Date().toISOString(), durationMs: 5000 });
  row = getDb().prepare('SELECT * FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.status, STATUS.success);
  assert.ok(row.finished_at, 'finished_at should be set');
  assert.equal(row.duration_ms, 5000);
});

test('insertRun → finishRun(cancelled) for tombstone early-return path', () => {
  freshDb();
  upsertAccount({ id: 'acc-r2', name: 'Tombstone Run' });
  const runId = 'run-test-tombstone';
  insertRun({ id: runId, accountId: 'acc-r2', platformKey: 'instagram', basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: new Date().toISOString() });
  // Simulate tombstone early-return — must finalize the row
  finishRun({ id: runId, status: STATUS.cancelled, finishedAt: new Date().toISOString(), durationMs: 100, errorMessage: 'account tombstoned' });
  const row = getDb().prepare('SELECT status, error_message FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.status, STATUS.cancelled);
  assert.equal(row.error_message, 'account tombstoned');
  // Confirm no run is stuck at 'running'
  const stuckRows = getDb().prepare("SELECT id FROM scrape_runs WHERE status = 'running'").all();
  assert.equal(stuckRows.length, 0, 'no runs should be stuck at running');
});

test('insertRun → finishRun(failed) on scraper error', () => {
  freshDb();
  upsertAccount({ id: 'acc-r3', name: 'Failed Run' });
  const runId = 'run-test-fail';
  insertRun({ id: runId, accountId: 'acc-r3', platformKey: 'tiktok', basePlatform: 'tiktok', runType: RUN_TYPE.history, startedAt: new Date().toISOString() });
  finishRun({ id: runId, status: STATUS.failed, finishedAt: new Date().toISOString(), durationMs: 3000, errorMessage: 'Rate limited' });
  const row = getDb().prepare('SELECT * FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.status, STATUS.failed);
  assert.equal(row.error_message, 'Rate limited');
});

test('insertRawResult: FK cascade — deleting run removes raw results', () => {
  freshDb();
  upsertAccount({ id: 'acc-r4', name: 'Cascade Account' });
  const runId = 'run-test-cascade';
  insertRun({ id: runId, accountId: 'acc-r4', platformKey: 'youtube', basePlatform: 'youtube', runType: RUN_TYPE.dashboard, startedAt: new Date().toISOString() });
  insertRawResult({ runId, accountId: 'acc-r4', platformKey: 'youtube', basePlatform: 'youtube', rawJson: { posts: [] }, capturedAt: new Date().toISOString() });
  let rows = getDb().prepare('SELECT * FROM raw_scrape_results WHERE run_id = ?').all(runId);
  assert.equal(rows.length, 1);
  getDb().prepare('DELETE FROM scrape_runs WHERE id = ?').run(runId);
  rows = getDb().prepare('SELECT * FROM raw_scrape_results WHERE run_id = ?').all(runId);
  assert.equal(rows.length, 0, 'raw results should be cascade-deleted with the run');
});

test('finishRun: preserves parentRunId and lineage meta set at insertRun', () => {
  freshDb();
  upsertAccount({ id: 'acc-r5', name: 'Meta Preserve' });
  const runId = 'run-meta-preserve';
  insertRun({
    id: runId, accountId: 'acc-r5', platformKey: 'instagram', basePlatform: 'instagram',
    runType: RUN_TYPE.dashboard, startedAt: new Date().toISOString(),
    meta: { parentRunId: 'run-parent-001', scrapeId: 'scrape-abc' },
  });
  // finishRun called with only completion fields — no meta passed
  finishRun({ id: runId, status: STATUS.success, finishedAt: new Date().toISOString(), durationMs: 3000 });
  const row = getDb().prepare('SELECT meta_json FROM scrape_runs WHERE id = ?').get(runId);
  const meta = JSON.parse(row.meta_json);
  assert.equal(meta.parentRunId, 'run-parent-001', 'parentRunId should survive finishRun');
  assert.equal(meta.scrapeId, 'scrape-abc', 'scrapeId should survive finishRun');
});

test('finishRun: merge — completion fields added without removing insert-time fields', () => {
  freshDb();
  upsertAccount({ id: 'acc-r6', name: 'Meta Merge' });
  const runId = 'run-meta-merge';
  insertRun({
    id: runId, accountId: 'acc-r6', platformKey: 'tiktok', basePlatform: 'tiktok',
    runType: RUN_TYPE.bulk, startedAt: new Date().toISOString(),
    meta: { parentRunId: 'run-parent-002' },
  });
  finishRun({ id: runId, status: STATUS.success, finishedAt: new Date().toISOString(), durationMs: 1000, meta: { items: 12 } });
  const row = getDb().prepare('SELECT meta_json FROM scrape_runs WHERE id = ?').get(runId);
  const meta = JSON.parse(row.meta_json);
  assert.equal(meta.parentRunId, 'run-parent-002', 'parentRunId preserved after merge');
  assert.equal(meta.items, 12, 'completion-time field added by merge');
});

test('reconcileStaleRuns: flips leftover running rows to cancelled on startup', () => {
  freshDb();
  upsertAccount({ id: 'acc-r7', name: 'Stale Run' });
  const runId = 'run-stale';
  insertRun({ id: runId, accountId: 'acc-r7', platformKey: 'instagram', basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: new Date().toISOString() });
  const before = getDb().prepare('SELECT status FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(before.status, STATUS.running);
  const changed = reconcileStaleRuns();
  assert.ok(changed >= 1, 'should report at least one reconciled row');
  const after = getDb().prepare('SELECT status, finished_at, error_message FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(after.status, STATUS.cancelled);
  assert.ok(after.finished_at, 'finished_at should be set by reconciliation');
  assert.equal(after.error_message, 'interrupted (app restart)');
  // Second call is a no-op
  const second = reconcileStaleRuns();
  assert.equal(second, 0, 'no stale rows remain after first reconciliation');
});

test('RUN_TYPE and STATUS enums have expected values', () => {
  assert.equal(RUN_TYPE.dashboard, 'dashboard');
  assert.equal(RUN_TYPE.history, 'history');
  assert.equal(RUN_TYPE.comments, 'comments');
  assert.equal(RUN_TYPE.bulk, 'bulk');
  assert.equal(RUN_TYPE.scheduled, 'scheduled');
  assert.equal(STATUS.running, 'running');
  assert.equal(STATUS.success, 'success');
  assert.equal(STATUS.failed, 'failed');
  assert.equal(STATUS.cancelled, 'cancelled');
});

// SA-009: coalesce dedupe key was using raw overrides.maxPosts, so 20 (number)
// and "20" (string) produced different keys and bypassed coalescing. Verify
// the normalizer collapses them and clamps/falls back the same way the
// scraper itself does (via _clampMaxPosts).
test('SA-009: _coalesceMaxPostsKey collapses number/string equivalents and clamps', () => {
  const { __test } = require('../electron/scraper-runner');
  const k = __test._coalesceMaxPostsKey;

  assert.equal(k(20), '20');
  assert.equal(k('20'), '20', 'number 20 and string "20" must coalesce to the same key');
  assert.equal(k(20), k('20'));

  assert.equal(k(50), '50');
  assert.equal(k('50'), '50');
  assert.equal(k('  50  '), '50', 'Number() trims whitespace');

  // Clamp upper bound matches _clampMaxPosts (max 200).
  assert.equal(k(500), '200');
  assert.equal(k('500'), '200');

  // Floor non-integer.
  assert.equal(k(20.7), '20');

  // null/undefined/0/negative/NaN-shaped → 'default' sentinel.
  assert.equal(k(null), 'default');
  assert.equal(k(undefined), 'default');
  assert.equal(k(0), 'default');
  assert.equal(k(-5), 'default');
  assert.equal(k('abc'), 'default');
  assert.equal(k(''), 'default');
  assert.equal(k(NaN), 'default');
});

// ── Migration-013 additions ───────────────────────────────────────────────────

test('finishRun(failed): persists explicit errorCode + errorDetail', () => {
  freshDb();
  upsertAccount({ id: 'acc-ec1', name: 'ErrorCode Account' });
  const runId = 'run-ec-1';
  insertRun({ id: runId, accountId: 'acc-ec1', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString() });
  finishRun({
    id: runId, status: STATUS.failed,
    finishedAt: new Date().toISOString(), durationMs: 1000,
    errorMessage: 'auth required',
    errorCode: 'INSTAGRAM_AUTH_REQUIRED',
    errorDetail: { httpStatus: 401, endpoint: '/v17.0/me' },
  });
  const row = getDb().prepare('SELECT error_code, error_detail FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.error_code, 'INSTAGRAM_AUTH_REQUIRED');
  const detail = JSON.parse(row.error_detail);
  assert.equal(detail.httpStatus, 401);
  assert.equal(detail.endpoint, '/v17.0/me');
});

test('finishRun(failed): auto-classifies error_code when none supplied', () => {
  freshDb();
  upsertAccount({ id: 'acc-ec2', name: 'AutoClassify Account' });
  const runId = 'run-ec-auto';
  insertRun({ id: runId, accountId: 'acc-ec2', platformKey: 'tiktok',
    basePlatform: 'tiktok', runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString() });
  finishRun({
    id: runId, status: STATUS.failed,
    finishedAt: new Date().toISOString(), durationMs: 500,
    errorMessage: 'TIKTOK_THROTTLED_OR_CHALLENGED: rate-limit hit',
  });
  const row = getDb().prepare('SELECT error_code FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.error_code, 'TIKTOK_THROTTLED_OR_CHALLENGED',
    'auto-classify must pick up the token from the error message');
});

test('finishRun(failed): auto-classifies unknown message to E_UNKNOWN', () => {
  freshDb();
  upsertAccount({ id: 'acc-ec3', name: 'Unknown Error Account' });
  const runId = 'run-ec-unknown';
  insertRun({ id: runId, accountId: 'acc-ec3', platformKey: 'spotify',
    basePlatform: 'spotify', runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString() });
  finishRun({
    id: runId, status: STATUS.failed,
    finishedAt: new Date().toISOString(), durationMs: 200,
    errorMessage: 'A totally unrecognized error from the void.',
  });
  const row = getDb().prepare('SELECT error_code FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.error_code, 'E_UNKNOWN');
});

test('finishRun(cancelled): always tags error_code = CANCELLED', () => {
  freshDb();
  upsertAccount({ id: 'acc-ec4', name: 'Cancelled Account' });
  const runId = 'run-ec-cancel';
  insertRun({ id: runId, accountId: 'acc-ec4', platformKey: 'youtube',
    basePlatform: 'youtube', runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString() });
  finishRun({
    id: runId, status: STATUS.cancelled,
    finishedAt: new Date().toISOString(), durationMs: 100,
    errorMessage: 'user cancelled',
  });
  const row = getDb().prepare('SELECT error_code FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.error_code, 'CANCELLED');
});

test('finishRun(cancelled): does not overwrite explicit errorCode', () => {
  freshDb();
  upsertAccount({ id: 'acc-ec5', name: 'Tombstone Account' });
  const runId = 'run-ec-tomb';
  insertRun({ id: runId, accountId: 'acc-ec5', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString() });
  finishRun({
    id: runId, status: STATUS.cancelled,
    finishedAt: new Date().toISOString(), durationMs: 50,
    errorCode: 'E_ACCOUNT_TOMBSTONED_MID_SCRAPE',
    errorMessage: 'account tombstoned',
  });
  const row = getDb().prepare('SELECT error_code FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.error_code, 'E_ACCOUNT_TOMBSTONED_MID_SCRAPE',
    'explicit errorCode must not be overwritten by CANCELLED default');
});

test('finishRun(success): error_code and error_detail left NULL on success', () => {
  freshDb();
  upsertAccount({ id: 'acc-ec6', name: 'Success Account' });
  const runId = 'run-ec-succ';
  insertRun({ id: runId, accountId: 'acc-ec6', platformKey: 'tiktok',
    basePlatform: 'tiktok', runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString() });
  finishRun({
    id: runId, status: STATUS.success,
    finishedAt: new Date().toISOString(), durationMs: 3000,
  });
  const row = getDb().prepare('SELECT error_code, error_detail FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.error_code, null, 'success run should have null error_code');
  assert.equal(row.error_detail, null, 'success run should have null error_detail');
});

test('finishRun(success): auto-calm acknowledges older same-platform failures', () => {
  freshDb();
  upsertAccount({ id: 'acc-calm1', name: 'Calm Account' });

  const t0 = '2026-01-01T00:00:00.000Z'; // old failure
  const t1 = '2026-01-02T00:00:00.000Z'; // success

  // Insert an old failed run for the same account + platform.
  const failId = 'run-calm-fail-1';
  insertRun({ id: failId, accountId: 'acc-calm1', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t0 });
  finishRun({ id: failId, status: STATUS.failed,
    finishedAt: t0, durationMs: 1000,
    errorMessage: 'auth required' });

  // Verify it's unacknowledged.
  let row = getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(failId);
  assert.equal(row.acknowledged_at, null, 'failure should start unacknowledged');

  // Insert and finish a success run for same account + platform AFTER the failure.
  const succId = 'run-calm-succ-1';
  insertRun({ id: succId, accountId: 'acc-calm1', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t1 });
  const result = finishRun({ id: succId, status: STATUS.success,
    finishedAt: t1, durationMs: 2000 });

  assert.ok(result.ok, 'finishRun should succeed');
  assert.equal(result.autoAcknowledged, 1, 'one older failure should be auto-acknowledged');

  row = getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(failId);
  assert.ok(row.acknowledged_at, 'older failure should now be acknowledged');
});

test('finishRun(success): auto-calm does NOT acknowledge different platform failures', () => {
  freshDb();
  upsertAccount({ id: 'acc-calm2', name: 'Calm Diff Platform' });

  const t0 = '2026-01-01T00:00:00.000Z';
  const t1 = '2026-01-02T00:00:00.000Z';

  // Failed run on tiktok.
  const failId = 'run-calm-fail-diff';
  insertRun({ id: failId, accountId: 'acc-calm2', platformKey: 'tiktok',
    basePlatform: 'tiktok', runType: RUN_TYPE.dashboard, startedAt: t0 });
  finishRun({ id: failId, status: STATUS.failed,
    finishedAt: t0, durationMs: 1000, errorMessage: 'auth required' });

  // Success run on instagram — different platform, must NOT auto-calm tiktok failure.
  const succId = 'run-calm-succ-diff';
  insertRun({ id: succId, accountId: 'acc-calm2', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t1 });
  const result = finishRun({ id: succId, status: STATUS.success,
    finishedAt: t1, durationMs: 2000 });

  assert.equal(result.autoAcknowledged, 0, 'different platform failure must not be auto-calmed');
  const row = getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(failId);
  assert.equal(row.acknowledged_at, null, 'tiktok failure should remain unacknowledged');
});

test('finishRun(success): auto-calm does NOT acknowledge different account failures', () => {
  freshDb();
  upsertAccount({ id: 'acc-calm3a', name: 'Calm Account A' });
  upsertAccount({ id: 'acc-calm3b', name: 'Calm Account B' });

  const t0 = '2026-01-01T00:00:00.000Z';
  const t1 = '2026-01-02T00:00:00.000Z';

  // Failed run on acc-calm3a / instagram.
  const failId = 'run-calm-fail-acc';
  insertRun({ id: failId, accountId: 'acc-calm3a', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t0 });
  finishRun({ id: failId, status: STATUS.failed,
    finishedAt: t0, durationMs: 1000, errorMessage: 'auth required' });

  // Success run on acc-calm3b / instagram — different account.
  const succId = 'run-calm-succ-acc';
  insertRun({ id: succId, accountId: 'acc-calm3b', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t1 });
  const result = finishRun({ id: succId, status: STATUS.success,
    finishedAt: t1, durationMs: 2000 });

  assert.equal(result.autoAcknowledged, 0, 'different account failure must not be auto-calmed');
  const row = getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(failId);
  assert.equal(row.acknowledged_at, null, 'other account failure should remain unacknowledged');
});

test('finishRun(success): auto-calm does NOT acknowledge NEWER failures', () => {
  freshDb();
  upsertAccount({ id: 'acc-calm4', name: 'Calm Newer' });

  // Order: success first, then failure (failure is newer than the success row).
  const t0 = '2026-01-01T00:00:00.000Z'; // success
  const t1 = '2026-01-02T00:00:00.000Z'; // failure (newer)

  const succId = 'run-calm-succ-newer';
  insertRun({ id: succId, accountId: 'acc-calm4', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t0 });
  const result = finishRun({ id: succId, status: STATUS.success,
    finishedAt: t0, durationMs: 2000 });

  // Now add the failure row with a later started_at.
  const failId = 'run-calm-fail-newer';
  insertRun({ id: failId, accountId: 'acc-calm4', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t1 });
  finishRun({ id: failId, status: STATUS.failed,
    finishedAt: t1, durationMs: 500, errorMessage: 'auth required' });

  // The failure started AFTER the success, so it should NOT be auto-calmed
  // (auto-calm only touches started_at < current run's started_at).
  assert.equal(result.autoAcknowledged, 0, 'newer failure must not be auto-calmed');
  const row = getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(failId);
  assert.equal(row.acknowledged_at, null, 'newer failure should remain unacknowledged');
});

// Ground-truth regression (owner ruling): an account can run TWO DISTINCT
// profiles on the same base platform under platform_key variants (e.g.
// 'instagram' and 'instagram_2' — different handles). Auto-calm must stay
// EXACT on platform_key — a success on 'instagram' must NOT acknowledge a
// still-broken 'instagram_2' sibling. (base_platform matching was
// deliberately rejected for this reason.)
test('finishRun(success): auto-calm does NOT acknowledge a sibling platform_key VARIANT', () => {
  freshDb();
  upsertAccount({ id: 'acc-calm-variant', name: 'Calm Variant Account' });

  const t0 = '2026-01-01T00:00:00.000Z';
  const t1 = '2026-01-02T00:00:00.000Z';

  // Failed run on the SECOND Instagram profile (platform_key 'instagram_2').
  const failId = 'run-calm-fail-variant';
  insertRun({ id: failId, accountId: 'acc-calm-variant', platformKey: 'instagram_2',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t0 });
  finishRun({ id: failId, status: STATUS.failed,
    finishedAt: t0, durationMs: 1000, errorMessage: 'auth required' });

  // Success run on the FIRST Instagram profile (platform_key 'instagram') —
  // same base_platform, different exact platform_key.
  const succId = 'run-calm-succ-variant';
  insertRun({ id: succId, accountId: 'acc-calm-variant', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t1 });
  const result = finishRun({ id: succId, status: STATUS.success,
    finishedAt: t1, durationMs: 2000 });

  assert.equal(result.autoAcknowledged, 0, 'sibling platform_key variant must not be auto-calmed');
  const row = getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(failId);
  assert.equal(row.acknowledged_at, null, 'instagram_2 failure should remain unacknowledged');
});

test('finishRun(failed): does not auto-acknowledge anything (regression)', () => {
  freshDb();
  upsertAccount({ id: 'acc-calm-failfin', name: 'Calm Fail Finish Account' });

  const t0 = '2026-01-01T00:00:00.000Z';
  const t1 = '2026-01-02T00:00:00.000Z';

  const failId = 'run-calm-fail-prior';
  insertRun({ id: failId, accountId: 'acc-calm-failfin', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t0 });
  finishRun({ id: failId, status: STATUS.failed,
    finishedAt: t0, durationMs: 1000, errorMessage: 'auth required' });

  const secondId = 'run-calm-fail-second';
  insertRun({ id: secondId, accountId: 'acc-calm-failfin', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t1 });
  const result = finishRun({ id: secondId, status: STATUS.failed,
    finishedAt: t1, durationMs: 1000, errorMessage: 'auth required' });

  assert.equal(result.autoAcknowledged, 0, 'a FAILED finish must never auto-acknowledge prior failures');
  const row = getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(failId);
  assert.equal(row.acknowledged_at, null, 'prior failure should remain unacknowledged after another failure');
});

// Fix 1b: a success finish also acknowledges matching unacknowledged
// health_events for the same EXACT account_id + platform_key (companion to
// the scrape_runs auto-calm above).
test('finishRun(success): auto-calm also acknowledges matching unacknowledged health_events', () => {
  freshDb();
  upsertAccount({ id: 'acc-calm-health', name: 'Calm Health Account' });

  const { recordHealthEvent } = require('../electron/v2/write-models/health-events');

  const t0 = '2026-01-01T00:00:00.000Z';
  const t1 = '2026-01-02T00:00:00.000Z';

  const rec = recordHealthEvent({
    source: 'sessions',
    errorCode: 'INSTAGRAM_AUTH_REQUIRED',
    accountId: 'acc-calm-health',
    platformKey: 'instagram',
    message: 'Instagram session expired',
  });
  assert.ok(rec && rec.ok, 'health event should record');
  // Force occurred_at into the past so it is older than the success run below
  // (recordHealthEvent always stamps "now"; the write model's `before` cutoff
  // is exclusive on the run's own started_at, same semantics as scrape_runs).
  getDb().prepare('UPDATE health_events SET occurred_at = ? WHERE id = ?').run(t0, rec.id);

  const succId = 'run-calm-health-succ';
  insertRun({ id: succId, accountId: 'acc-calm-health', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t1 });
  finishRun({ id: succId, status: STATUS.success, finishedAt: t1, durationMs: 2000 });

  const row = getDb().prepare('SELECT acknowledged_at FROM health_events WHERE id = ?').get(rec.id);
  assert.ok(row.acknowledged_at, 'matching health_events row should be auto-acknowledged');
});

test('finishRun(success): does NOT acknowledge health_events for a different platform_key', () => {
  freshDb();
  upsertAccount({ id: 'acc-calm-health2', name: 'Calm Health Account 2' });

  const { recordHealthEvent } = require('../electron/v2/write-models/health-events');

  const t0 = '2026-01-01T00:00:00.000Z';
  const t1 = '2026-01-02T00:00:00.000Z';

  const rec = recordHealthEvent({
    source: 'sessions',
    errorCode: 'INSTAGRAM_AUTH_REQUIRED',
    accountId: 'acc-calm-health2',
    platformKey: 'instagram_2',
    message: 'Instagram session expired',
  });
  getDb().prepare('UPDATE health_events SET occurred_at = ? WHERE id = ?').run(t0, rec.id);

  const succId = 'run-calm-health2-succ';
  insertRun({ id: succId, accountId: 'acc-calm-health2', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: t1 });
  finishRun({ id: succId, status: STATUS.success, finishedAt: t1, durationMs: 2000 });

  const row = getDb().prepare('SELECT acknowledged_at FROM health_events WHERE id = ?').get(rec.id);
  assert.equal(row.acknowledged_at, null, 'instagram_2 health event must not be calmed by an instagram success');
});

// ── acknowledgeAllFailed: statuses option ─────────────────────────────────────

test('acknowledgeAllFailed: statuses=[cancelled] dismisses cancelled rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-ackall1', name: 'AckAll Account' });

  // Insert a cancelled run.
  const cancelId = 'run-ackall-cancel';
  insertRun({ id: cancelId, accountId: 'acc-ackall1', platformKey: 'tiktok',
    basePlatform: 'tiktok', runType: RUN_TYPE.dashboard,
    startedAt: '2026-01-01T00:00:00.000Z' });
  finishRun({ id: cancelId, status: STATUS.cancelled,
    finishedAt: '2026-01-01T00:01:00.000Z', durationMs: 60000 });

  // Insert a failed run.
  const failId = 'run-ackall-fail';
  insertRun({ id: failId, accountId: 'acc-ackall1', platformKey: 'tiktok',
    basePlatform: 'tiktok', runType: RUN_TYPE.dashboard,
    startedAt: '2026-01-01T01:00:00.000Z' });
  finishRun({ id: failId, status: STATUS.failed,
    finishedAt: '2026-01-01T01:01:00.000Z', durationMs: 1000,
    errorMessage: 'auth required' });

  // Dismiss only cancelled rows.
  const r1 = acknowledgeAllFailed({ statuses: ['cancelled'] });
  assert.equal(r1.changed, 1, 'should dismiss only the cancelled row');
  assert.ok(
    getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(cancelId).acknowledged_at,
    'cancelled row should be acknowledged'
  );
  assert.equal(
    getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(failId).acknowledged_at,
    null,
    'failed row should remain unacknowledged'
  );
});

test('acknowledgeAllFailed: default statuses=[failed] unchanged', () => {
  freshDb();
  upsertAccount({ id: 'acc-ackall2', name: 'AckAll Default' });

  const failId = 'run-ackall-def-fail';
  insertRun({ id: failId, accountId: 'acc-ackall2', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard,
    startedAt: '2026-01-01T00:00:00.000Z' });
  finishRun({ id: failId, status: STATUS.failed,
    finishedAt: '2026-01-01T00:01:00.000Z', durationMs: 500,
    errorMessage: 'Rate limited' });

  const r = acknowledgeAllFailed(); // default statuses
  assert.equal(r.changed, 1, 'default call should acknowledge the failed row');
  assert.ok(
    getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(failId).acknowledged_at,
    'failed row should be acknowledged'
  );
});

test('acknowledgeAllFailed: statuses=[failed,cancelled] dismisses both', () => {
  freshDb();
  upsertAccount({ id: 'acc-ackall3', name: 'AckAll Both' });

  const cancelId = 'run-ackall-both-cancel';
  insertRun({ id: cancelId, accountId: 'acc-ackall3', platformKey: 'youtube',
    basePlatform: 'youtube', runType: RUN_TYPE.dashboard,
    startedAt: '2026-01-01T00:00:00.000Z' });
  finishRun({ id: cancelId, status: STATUS.cancelled,
    finishedAt: '2026-01-01T00:01:00.000Z', durationMs: 1000 });

  const failId = 'run-ackall-both-fail';
  insertRun({ id: failId, accountId: 'acc-ackall3', platformKey: 'youtube',
    basePlatform: 'youtube', runType: RUN_TYPE.dashboard,
    startedAt: '2026-01-01T01:00:00.000Z' });
  finishRun({ id: failId, status: STATUS.failed,
    finishedAt: '2026-01-01T01:01:00.000Z', durationMs: 500,
    errorMessage: 'quota exceeded' });

  const r = acknowledgeAllFailed({ statuses: ['failed', 'cancelled'] });
  assert.equal(r.changed, 2, 'both rows should be dismissed');
});

// ── pruneOldRuns ──────────────────────────────────────────────────────────────

test('pruneOldRuns: removes runs older than retentionDays and cascades raw results', () => {
  freshDb();
  upsertAccount({ id: 'acc-prune1', name: 'Prune Account' });

  // Old run (31 days ago) with a raw result.
  const oldStart = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  const oldRunId = 'run-prune-old';
  insertRun({ id: oldRunId, accountId: 'acc-prune1', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: oldStart });
  finishRun({ id: oldRunId, status: STATUS.success,
    finishedAt: oldStart, durationMs: 1000 });
  insertRawResult({ runId: oldRunId, accountId: 'acc-prune1',
    platformKey: 'instagram', basePlatform: 'instagram',
    rawJson: { test: 1 }, capturedAt: oldStart });

  // Recent run (1 day ago).
  const recentStart = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString();
  const recentRunId = 'run-prune-recent';
  insertRun({ id: recentRunId, accountId: 'acc-prune1', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: recentStart });
  finishRun({ id: recentRunId, status: STATUS.success,
    finishedAt: recentStart, durationMs: 2000 });

  const result = pruneOldRuns({ retentionDays: 30 });

  assert.ok(result.ok, 'pruneOldRuns should succeed');
  assert.equal(result.removedRuns, 1, 'one old run should be removed');
  assert.equal(result.removedResults, 1, 'one old raw result should be removed');

  const remaining = getDb().prepare('SELECT id FROM scrape_runs').all();
  assert.ok(remaining.some((r) => r.id === recentRunId), 'recent run should survive');
  assert.ok(!remaining.some((r) => r.id === oldRunId), 'old run should be gone');

  const rawResults = getDb().prepare('SELECT * FROM raw_scrape_results').all();
  assert.equal(rawResults.length, 0, 'raw results for old run should be cascade-deleted');
});

test('pruneOldRuns: keeps running rows even if old', () => {
  freshDb();
  upsertAccount({ id: 'acc-prune2', name: 'Prune Running' });

  // Old running run.
  const oldStart = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
  const runningId = 'run-prune-running';
  insertRun({ id: runningId, accountId: 'acc-prune2', platformKey: 'youtube',
    basePlatform: 'youtube', runType: RUN_TYPE.dashboard, startedAt: oldStart });
  // Do NOT call finishRun — leave it 'running'.

  const result = pruneOldRuns({ retentionDays: 30 });
  assert.ok(result.ok);
  assert.equal(result.removedRuns, 0, 'running rows must not be pruned even if old');

  const row = getDb().prepare('SELECT id FROM scrape_runs WHERE id = ?').get(runningId);
  assert.ok(row, 'running run should survive pruning');
});

test('pruneOldRuns: rejects invalid retentionDays', () => {
  freshDb();
  assert.deepEqual(pruneOldRuns({ retentionDays: 0 }),    { ok: false, code: 'invalid-retention' });
  assert.deepEqual(pruneOldRuns({ retentionDays: -5 }),   { ok: false, code: 'invalid-retention' });
  assert.deepEqual(pruneOldRuns({ retentionDays: NaN }),  { ok: false, code: 'invalid-retention' });
  assert.deepEqual(pruneOldRuns({ retentionDays: Infinity }), { ok: false, code: 'invalid-retention' });
  assert.deepEqual(pruneOldRuns({ retentionDays: '30' }), { ok: false, code: 'invalid-retention' });
  assert.deepEqual(pruneOldRuns({}),                       { ok: false, code: 'invalid-retention' });
});

test('pruneOldRuns: is a no-op when no rows qualify', () => {
  freshDb();
  upsertAccount({ id: 'acc-prune3', name: 'Prune NOP' });

  // Insert a run from yesterday.
  const recentStart = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString();
  const recentRunId = 'run-prune-nop';
  insertRun({ id: recentRunId, accountId: 'acc-prune3', platformKey: 'tiktok',
    basePlatform: 'tiktok', runType: RUN_TYPE.dashboard, startedAt: recentStart });
  finishRun({ id: recentRunId, status: STATUS.success,
    finishedAt: recentStart, durationMs: 1500 });

  // Prune with 30 days — the 1-day-old row should survive.
  const result = pruneOldRuns({ retentionDays: 30 });
  assert.ok(result.ok);
  assert.equal(result.removedRuns, 0);
  assert.equal(result.removedResults, 0);
});

// ── Original SA-009 test (preserved) ─────────────────────────────────────────

test('post_visual_assets row survives an upsertPost (rescrape preserves the asset)', () => {
  freshDb();
  upsertAccount({ id: 'acc-pva-r', name: 'Asset Survives Account' });
  const { upsertPost } = require('../electron/v2/write-models/posts');
  const visualWriteModel = require('../electron/v2/write-models/post-visual-assets');

  const initial = upsertPost({
    accountId: 'acc-pva-r', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'rescrape-1', caption: 'Original caption', url: 'https://instagram.com/p/rescrape-1', type: 'video' },
    indexedAt: '2026-04-20T10:00:00.000Z',
  });
  const postId = initial.id;

  const bytes = Buffer.alloc(192, 0xab);
  bytes[0] = 0xff; bytes[1] = 0xd8;
  visualWriteModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    bytes, source: 'creative-analysis', generatedAt: '2026-04-20T11:00:00.000Z',
  });

  const before = getDb().prepare(`
    SELECT byte_size, sha256 FROM post_visual_assets WHERE post_id = ?
  `).get(postId);
  assert.ok(before, 'asset row should exist after first insert');

  // Simulate a rescrape that re-upserts the post with new caption + url + type.
  upsertPost({
    accountId: 'acc-pva-r', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'rescrape-1', caption: 'Refreshed caption', url: 'https://instagram.com/p/rescrape-1?v=2', type: 'video' },
    indexedAt: '2026-04-21T10:00:00.000Z',
  });

  const after = getDb().prepare(`
    SELECT byte_size, sha256 FROM post_visual_assets WHERE post_id = ?
  `).get(postId);
  assert.ok(after, 'asset row must survive rescrape');
  assert.equal(after.byte_size, before.byte_size);
  assert.equal(after.sha256, before.sha256);
});

// ─────────────────────────────────────────────────────────────────────────────
// S2-P8-P2 — collector prerequisite wave (docs/alpha/COLLECTOR-CONTRACT-v1.md
// §15 wave P2, laws L2 and L3). Appended; nothing above was modified.
// ─────────────────────────────────────────────────────────────────────────────

const {
  mirrorInsertRun, mirrorFinishRun, E_RUN_LEDGER_UNAVAILABLE,
} = require('../electron/v2/ingest/scrape-runs-mirror');

// L3 — the three end states, and every status a late writer might try to move
// one to (including back to 'running', which would resurrect a closed run).
const TERMINAL = [STATUS.success, STATUS.failed, STATUS.cancelled];
const LATE_ATTEMPTS = [STATUS.success, STATUS.failed, STATUS.cancelled, STATUS.running];

const SEALED_COLUMNS =
  'status, finished_at, duration_ms, error_message, error_code, error_detail, meta_json';

test('finishRun: NON-VACUITY control — a running row still accepts every terminal status', () => {
  freshDb();
  upsertAccount({ id: 'acc-sticky-ctl', name: 'Stickiness Control' });
  for (const terminal of TERMINAL) {
    const runId = `run-ctl-${terminal}`;
    insertRun({
      id: runId, accountId: 'acc-sticky-ctl', platformKey: 'instagram', basePlatform: 'instagram',
      runType: RUN_TYPE.dashboard, startedAt: '2026-01-01T00:00:00.000Z',
    });
    finishRun({ id: runId, status: terminal, finishedAt: '2026-01-01T00:01:00.000Z', durationMs: 60000 });
    const row = getDb().prepare('SELECT status FROM scrape_runs WHERE id = ?').get(runId);
    assert.equal(row.status, terminal, `running → ${terminal} must still be allowed`);
  }
});

// The matrix the guard used to fail: only cancelled/failed were excluded, so a
// `success` row could be rewritten by any later writer. 3 terminal states × 4
// attempted transitions = 12 refusals, each checked across EVERY column
// finishRun writes (a guard that blocked the status but let finished_at or
// error_message through would still be rewriting history).
test('finishRun: FULL terminal stickiness matrix — terminal × later transition is refused (L3)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sticky', name: 'Terminal Stickiness' });
  for (const terminal of TERMINAL) {
    for (const attempt of LATE_ATTEMPTS) {
      const runId = `run-sticky-${terminal}-to-${attempt}`;
      insertRun({
        id: runId, accountId: 'acc-sticky', platformKey: 'instagram', basePlatform: 'instagram',
        runType: RUN_TYPE.dashboard, startedAt: '2026-01-01T00:00:00.000Z',
        meta: { parentRunId: 'run-sticky-parent' },
      });
      finishRun({
        id: runId, status: terminal, finishedAt: '2026-01-01T00:05:00.000Z', durationMs: 300000,
        errorMessage: terminal === STATUS.success ? null : `original ${terminal}`,
        errorDetail: terminal === STATUS.success ? null : { phase: 'original' },
      });
      const sealed = getDb().prepare(`SELECT ${SEALED_COLUMNS} FROM scrape_runs WHERE id = ?`).get(runId);
      assert.equal(sealed.status, terminal, `setup: row should be ${terminal} before the late write`);

      const res = finishRun({
        id: runId, status: attempt, finishedAt: '2026-09-09T09:09:09.000Z', durationMs: 999999,
        errorMessage: `late ${attempt}`, errorCode: 'E_LATE_WRITER',
        errorDetail: { phase: 'late' }, meta: { lateWriter: true },
      });

      const after = getDb().prepare(`SELECT ${SEALED_COLUMNS} FROM scrape_runs WHERE id = ?`).get(runId);
      assert.deepEqual(after, sealed,
        `a ${terminal} run must not be rewritten by a later ${attempt} (every column)`);
      assert.equal(res.autoAcknowledged, 0,
        `a refused ${terminal} → ${attempt} transition must acknowledge nothing`);
    }
  }
});

test('finishRun: cancel still wins over a late success (L3 cancel-wins, preserved)', () => {
  freshDb();
  upsertAccount({ id: 'acc-cancel-wins', name: 'Cancel Wins' });
  const runId = 'run-cancel-wins';
  insertRun({
    id: runId, accountId: 'acc-cancel-wins', platformKey: 'tiktok', basePlatform: 'tiktok',
    runType: RUN_TYPE.dashboard, startedAt: '2026-02-01T00:00:00.000Z',
  });
  finishRun({ id: runId, status: STATUS.cancelled, finishedAt: '2026-02-01T00:00:30.000Z', durationMs: 30000 });
  finishRun({ id: runId, status: STATUS.success, finishedAt: '2026-02-01T00:01:00.000Z', durationMs: 60000 });
  const row = getDb().prepare('SELECT status, error_code FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.status, STATUS.cancelled, 'a cancelled run stays cancelled');
  assert.equal(row.error_code, 'CANCELLED');
});

// Auto-calm used to fire off the REQUESTED status alone. Once success became
// refusable, that meant a success the guard rejected could still dismiss older
// failures from the activity pill — calming the UI on a write that never landed.
test('finishRun: a REFUSED success auto-calms nothing (the update did not happen)', () => {
  freshDb();
  upsertAccount({ id: 'acc-calm-refused', name: 'Refused Calm' });
  insertRun({
    id: 'run-old-failure', accountId: 'acc-calm-refused', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: '2026-03-01T00:00:00.000Z',
  });
  finishRun({ id: 'run-old-failure', status: STATUS.failed, finishedAt: '2026-03-01T00:01:00.000Z', durationMs: 1000, errorMessage: 'boom' });

  insertRun({
    id: 'run-later', accountId: 'acc-calm-refused', platformKey: 'instagram',
    basePlatform: 'instagram', runType: RUN_TYPE.dashboard, startedAt: '2026-03-02T00:00:00.000Z',
  });
  finishRun({ id: 'run-later', status: STATUS.cancelled, finishedAt: '2026-03-02T00:00:10.000Z', durationMs: 10000 });

  const res = finishRun({ id: 'run-later', status: STATUS.success, finishedAt: '2026-03-02T00:02:00.000Z', durationMs: 120000 });
  assert.equal(res.autoAcknowledged, 0, 'a refused success acknowledges nothing');
  const old = getDb().prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get('run-old-failure');
  assert.equal(old.acknowledged_at, null, 'the older failure must still be unacknowledged');
});

// L2 — the run ledger INSERT is a HARD write. Before this wave it went through
// mirror(), which swallows the failure and returns null: the caller kept its
// run_id and every later write for that id updated nothing.
test('mirrorInsertRun: an unavailable run ledger throws E_RUN_LEDGER_UNAVAILABLE (L2)', () => {
  freshDb();
  upsertAccount({ id: 'acc-l2', name: 'Ledger L2' });
  const args = (id) => ({
    id, accountId: 'acc-l2', platformKey: 'instagram', basePlatform: 'instagram',
    runType: RUN_TYPE.dashboard, startedAt: '2026-04-01T00:00:00.000Z', meta: {},
  });

  mirrorInsertRun(args('run-l2-ok'));
  assert.ok(getDb().prepare('SELECT id FROM scrape_runs WHERE id = ?').get('run-l2-ok'),
    'with a live ledger the hard write lands a row');

  // Ledger gone: getDbSafe() returns null and insertRun returns null.
  closeDatabase();
  assert.throws(
    () => mirrorInsertRun(args('run-l2-lost')),
    (err) => err instanceof Error && err.code === E_RUN_LEDGER_UNAVAILABLE,
    'a run_id must never be handed out when its ledger row cannot be written',
  );

  // Deliberate contrast: the finish mirror stays SOFT. It corrects a row that
  // already exists, so losing it is a degraded record, not a phantom run.
  assert.doesNotThrow(
    () => mirrorFinishRun({ id: 'run-l2-lost', status: STATUS.failed, finishedAt: '2026-04-01T00:01:00.000Z', durationMs: 1 }),
    'mirrorFinishRun must remain non-throwing',
  );

  freshDb();
});

// The mirror destructured only {id,status,finishedAt,durationMs,errorMessage,meta}
// and dropped errorCode/errorDetail, so every typed code a caller had in hand was
// thrown away at this boundary and guessed back from the free-text message.
test('mirrorFinishRun: forwards errorCode and errorDetail through to the row', () => {
  freshDb();
  upsertAccount({ id: 'acc-mirror-typed', name: 'Mirror Typed' });
  const runId = 'run-mirror-typed';
  mirrorInsertRun({
    id: runId, accountId: 'acc-mirror-typed', platformKey: 'instagram', basePlatform: 'instagram',
    runType: RUN_TYPE.dashboard, startedAt: '2026-05-01T00:00:00.000Z', meta: {},
  });
  mirrorFinishRun({
    id: runId, status: STATUS.failed, finishedAt: '2026-05-01T00:00:20.000Z', durationMs: 20000,
    // A message that carries NO hint of the code, so a green here cannot come
    // from classifyError() reverse-deriving it.
    errorMessage: 'the collector stopped',
    errorCode: 'E_TOS_BLOCKED',
    errorDetail: { artifact: '/tmp/shot.png', httpStatus: 451 },
  });
  const row = getDb().prepare('SELECT error_code, error_detail FROM scrape_runs WHERE id = ?').get(runId);
  assert.equal(row.error_code, 'E_TOS_BLOCKED', 'the caller-supplied code must survive the mirror');
  assert.deepEqual(JSON.parse(row.error_detail), { artifact: '/tmp/shot.png', httpStatus: 451 },
    'errorDetail must survive the mirror');
});
