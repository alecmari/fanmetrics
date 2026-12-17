'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-creative-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const writeModel = require('../electron/v2/write-models/creative-analysis');
const readModel = require('../electron/v2/read-models/creative-analysis-read-model');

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

function seedPost() {
  upsertAccount({ id: 'acc-c1', name: 'Creative Account' });
  return upsertPost({
    accountId: 'acc-c1', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'vid-1', caption: 'Reel', url: 'https://instagram.com/p/vid-1', type: 'video' },
    indexedAt: '2026-03-01T10:00:00.000Z',
  });
}

test('creative_analysis_jobs table is created by migrations', () => {
  freshDb();
  const row = getDb().prepare(`
    SELECT name FROM sqlite_master
    WHERE type='table' AND name='creative_analysis_jobs'
  `).get();
  assert.equal(row && row.name, 'creative_analysis_jobs');
});

test('insertJob + updateJobStatus + finishJob round-trip through the read model', () => {
  freshDb();
  const { id: postId } = seedPost();

  writeModel.insertJob({
    id: 'job-1',
    accountId: 'acc-c1',
    postId,
    canonicalKey: 'instagram:vid-1',
    provider: 'ollama',
    mode: 'fast-creative-tab',
    model: 'gemma4:e4b',
    status: writeModel.STATUS.queued,
    requestedAt: '2026-03-01T11:00:00.000Z',
    options: { maxDurationSec: 180, url: 'https://instagram.com/p/vid-1' },
  });

  let state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.activeJob.id, 'job-1');
  assert.equal(state.activeJob.status, 'queued');
  assert.equal(state.activeJob.options.maxDurationSec, 180);

  writeModel.updateJobStatus({
    id: 'job-1', status: writeModel.STATUS.running,
    progressLabel: 'downloading', pid: 12345, startedAt: '2026-03-01T11:00:10.000Z',
  });
  state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.activeJob.status, 'running');
  assert.equal(state.activeJob.progressLabel, 'downloading');
  assert.equal(state.activeJob.pid, 12345);
  assert.equal(state.activeJob.attempts, 1);

  writeModel.finishJob({
    id: 'job-1', status: writeModel.STATUS.success,
    finishedAt: '2026-03-01T11:01:00.000Z',
    telemetry: { durationMs: 50000 },
  });
  state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.activeJob, null, 'job is no longer active after finish');
  assert.equal(state.lastJob.status, 'success');
  assert.equal(state.lastJob.telemetry.durationMs, 50000);
});

test('upsertAnalysis: inserts and then updates on conflict(post_id)', () => {
  freshDb();
  const { id: postId } = seedPost();

  writeModel.upsertAnalysis({
    id: 'ana-1', postId, accountId: 'acc-c1',
    provider: 'ollama', mode: 'fast-creative-tab', model: 'gemma4:e4b',
    status: 'success', finalValidationOk: true,
    payload: { summary: 'first' }, memory: { hook: 'strong' },
    warnings: [], analyzedAt: '2026-03-01T11:02:00.000Z',
    inputHash: 'hash-a',
  });
  let state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.analysis.status, 'success');
  assert.equal(state.analysis.finalValidationOk, true);
  assert.equal(state.analysis.payload.summary, 'first');
  assert.equal(state.analysis.inputHash, 'hash-a');

  writeModel.upsertAnalysis({
    id: 'ana-2', postId, accountId: 'acc-c1',
    provider: 'ollama', mode: 'fast-creative-tab', model: 'gemma4:e4b',
    status: 'success', finalValidationOk: false,
    payload: { summary: 'second' }, memory: { hook: 'updated' },
    warnings: ['low-confidence'],
    analyzedAt: '2026-03-01T12:00:00.000Z',
    inputHash: 'hash-b',
  });
  state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.analysis.payload.summary, 'second', 'payload should be overwritten on upsert');
  assert.equal(state.analysis.finalValidationOk, false);
  assert.deepEqual(state.analysis.warnings, ['low-confidence']);
  assert.equal(state.analysis.inputHash, 'hash-b');

  const rows = getDb().prepare('SELECT COUNT(*) AS n FROM creative_post_analyses WHERE post_id = ?').get(postId);
  assert.equal(rows.n, 1, 'upsert should not create a second row for same post');
});

test('reconcileStaleJobs flips running+queued jobs to cancelled', () => {
  freshDb();
  const { id: postId } = seedPost();

  writeModel.insertJob({ id: 'j-q', accountId: 'acc-c1', postId, provider: 'ollama', mode: 'fast-creative-tab', status: 'queued', requestedAt: '2026-03-01T09:00:00.000Z' });
  writeModel.insertJob({ id: 'j-r', accountId: 'acc-c1', postId, provider: 'ollama', mode: 'fast-creative-tab', status: 'queued', requestedAt: '2026-03-01T09:01:00.000Z' });
  writeModel.updateJobStatus({ id: 'j-r', status: 'running' });
  writeModel.insertJob({ id: 'j-s', accountId: 'acc-c1', postId, provider: 'ollama', mode: 'fast-creative-tab', status: 'queued', requestedAt: '2026-03-01T09:02:00.000Z' });
  writeModel.finishJob({ id: 'j-s', status: 'success' });

  const changed = writeModel.reconcileStaleJobs();
  assert.equal(changed, 2, 'two stale jobs should be cancelled');

  const rows = getDb().prepare("SELECT id, status FROM creative_analysis_jobs ORDER BY id").all();
  const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
  assert.equal(byId['j-q'], 'cancelled');
  assert.equal(byId['j-r'], 'cancelled');
  assert.equal(byId['j-s'], 'success', 'already-finished job must not be touched');
});

test('markAnalysisSourceDeleted stamps sourceDeletedAt without clobbering payload', () => {
  freshDb();
  const { id: postId } = seedPost();
  writeModel.upsertAnalysis({
    id: 'ana-del', postId, accountId: 'acc-c1',
    provider: 'ollama', mode: 'fast-creative-tab', status: 'success',
    payload: { summary: 'keep' }, analyzedAt: '2026-03-01T11:00:00.000Z',
  });
  writeModel.markAnalysisSourceDeleted({ postId, deletedAt: '2026-03-02T08:00:00.000Z' });

  const state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.analysis.sourceDeletedAt, '2026-03-02T08:00:00.000Z');
  assert.equal(state.analysis.payload.summary, 'keep', 'payload preserved on delete mark');
});

test('loadCreativeStateForPost returns nulls for a never-analyzed post', () => {
  freshDb();
  const { id: postId } = seedPost();
  const state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.analysis, null);
  assert.equal(state.activeJob, null);
  assert.equal(state.lastJob, null);
});

// --- Migration 003: quality + structured-error fields ------------------------

test('upsertAnalysis persists quality fields and read model returns them', () => {
  freshDb();
  const { id: postId } = seedPost();
  writeModel.upsertAnalysis({
    id: 'ana-q', postId, accountId: 'acc-c1',
    provider: 'ollama', mode: 'fast-creative-tab', model: 'gemma4:e4b',
    status: 'success', finalValidationOk: true,
    payload: { summary: 'real' }, analyzedAt: '2026-03-01T11:00:00.000Z',
    qualityStatus: writeModel.QUALITY_STATUS.validated,
    pipelineValidationOk: true,
    substanceScore: 1.0,
  });
  const state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.analysis.qualityStatus, 'validated');
  assert.equal(state.analysis.pipelineValidationOk, true);
  assert.equal(state.analysis.substanceScore, 1.0);
});

test('upsertAnalysis with null quality fields round-trips as null', () => {
  freshDb();
  const { id: postId } = seedPost();
  writeModel.upsertAnalysis({
    id: 'ana-null', postId, accountId: 'acc-c1',
    provider: 'ollama', mode: 'fast-creative-tab', status: 'success',
    payload: {}, analyzedAt: '2026-03-01T11:00:00.000Z',
    // No quality args.
  });
  const state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.analysis.qualityStatus, null);
  assert.equal(state.analysis.pipelineValidationOk, null,
    'tri-state: missing pipelineValidationOk must read back as null, not false');
  assert.equal(state.analysis.substanceScore, null);
});

test('upsertAnalysis records pipelineValidationOk=false distinctly from null', () => {
  freshDb();
  const { id: postId } = seedPost();
  writeModel.upsertAnalysis({
    id: 'ana-false', postId, accountId: 'acc-c1',
    provider: 'ollama', mode: 'fast-creative-tab', status: 'success',
    payload: {}, analyzedAt: '2026-03-01T11:00:00.000Z',
    qualityStatus: writeModel.QUALITY_STATUS.needsReview,
    pipelineValidationOk: false,
    substanceScore: 0,
  });
  const state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.analysis.qualityStatus, 'needs_review');
  assert.equal(state.analysis.pipelineValidationOk, false);
  assert.equal(state.analysis.substanceScore, 0);
});

test('finishJob with errorInfo persists structured error and read model exposes it', () => {
  freshDb();
  const { id: postId } = seedPost();
  writeModel.insertJob({
    id: 'job-err', accountId: 'acc-c1', postId,
    provider: 'ollama', mode: 'fast-creative-tab',
    status: writeModel.STATUS.queued,
    requestedAt: '2026-03-01T11:00:00.000Z',
  });
  writeModel.finishJob({
    id: 'job-err',
    status: writeModel.STATUS.failed,
    finishedAt: '2026-03-01T11:01:00.000Z',
    errorMessage: "This post doesn't contain a video the analyzer can read yet.",
    errorInfo: {
      code: 'ACQUISITION_NO_VIDEO',
      userMessage: "This post doesn't contain a video the analyzer can read yet.",
      technicalDetails: { stderrTail: 'ERROR: [Instagram] DWhCyucEViY: There is no video in this post' },
    },
  });
  const state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.lastJob.status, 'failed');
  assert.equal(state.lastJob.errorInfo.code, 'ACQUISITION_NO_VIDEO');
  assert.equal(state.lastJob.errorInfo.userMessage, state.lastJob.errorMessage,
    'short errorMessage and errorInfo.userMessage must agree (renderer compat)');
  assert.match(state.lastJob.errorInfo.technicalDetails.stderrTail,
    /There is no video in this post/);
});

test('legacy jobs that pre-date 003 read errorInfo as the {} default', () => {
  freshDb();
  const { id: postId } = seedPost();
  writeModel.insertJob({
    id: 'job-legacy', accountId: 'acc-c1', postId,
    provider: 'ollama', mode: 'fast-creative-tab',
    status: writeModel.STATUS.queued,
    requestedAt: '2026-03-01T11:00:00.000Z',
  });
  // Don't call finishJob with errorInfo — the column DEFAULT '{}' should win.
  const state = readModel.loadCreativeStateForPost(postId);
  assert.deepEqual(state.lastJob.errorInfo, {});
});

test('loadCreativeStateForPost returns null visualAsset when no asset row exists', () => {
  freshDb();
  const { id: postId } = seedPost();
  const state = readModel.loadCreativeStateForPost(postId);
  assert.equal(state.visualAsset, null);
});

test('loadCreativeStateForPost surfaces the visual asset when a row exists', () => {
  freshDb();
  const { id: postId } = seedPost();
  const visualWriteModel = require('../electron/v2/write-models/post-visual-assets');
  const bytes = Buffer.alloc(256, 0xab);
  bytes[0] = 0xff; bytes[1] = 0xd8;
  visualWriteModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    bytes, source: 'creative-analysis', generatedAt: '2026-03-21T01:00:00.000Z',
  });
  const state = readModel.loadCreativeStateForPost(postId);
  assert.ok(state.visualAsset, 'visualAsset should be populated');
  assert.equal(state.visualAsset.mimeType, 'image/jpeg');
  assert.equal(state.visualAsset.byteSize, bytes.length);
  assert.match(state.visualAsset.dataUrl, /^data:image\/jpeg;base64,/);
});
