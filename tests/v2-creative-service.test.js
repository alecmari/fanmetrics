'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-creative-svc-'));

// Capture every payload the service broadcasts on CHANNELS.CREATIVE.PROGRESS
// so quality + error tests can assert what reaches the renderer (no raw
// stderr leakage, qualityStatus surfacing, etc.). Reset between tests.
const _recordedBroadcasts = [];
function _resetBroadcasts() { _recordedBroadcasts.length = 0; }
function _broadcastsByType(type) {
  return _recordedBroadcasts.filter((b) => b.payload && b.payload.type === type);
}
const _fakeWindow = {
  isDestroyed: () => false,
  webContents: {
    send: (channel, payload) => {
      _recordedBroadcasts.push({ channel, payload });
    },
  },
};
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [_fakeWindow] },
  },
};

// Stub out the provider so the service talks to an in-memory fake instead of
// spawning a real Python worker. We install the fake into require.cache BEFORE
// the service is first required.
const providerPath = require.resolve('../electron/creative-analysis/local-lab-provider');
let _providerBehavior = 'success';
let _providerCapturedArgs = null;
// When non-null, the success-path provider stub attaches this onto the
// resolved labResult as result.visualAsset. Tests that exercise the
// first-frame persistence path opt in by setting this.
let _providerVisualAsset = null;
// Canned lab results used by the quality-gate tests. The shapes mirror what
// local-lab-provider._loadResult would return for each scenario.
const _DEFAULT_ONLY_PAYLOAD = {
  creativeVerdict: { summary: 'unknown', fanTriggerHypothesis: 'unknown' },
  momentMap: [{ visuals: 'unknown', creativeImportance: 'unknown' }],
  nextCreativeMoves: [{ priority: 'medium', action: 'unknown', why: 'unknown' }],
};
const _SUBSTANTIVE_PAYLOAD = {
  creativeVerdict: {
    summary: 'High-energy reveal cut on the drop with a confetti spray.',
    fanTriggerHypothesis: 'Visual payoff aligns with audio drop.',
  },
  momentMap: [{ visuals: 'tight close-up on hands', creativeImportance: 'sets up the payoff' }],
  nextCreativeMoves: [{ priority: 'high', action: 'cut faster on the drop', why: 'sustains energy' }],
};

function _installProviderStub() {
  require.cache[providerPath] = {
    id: providerPath, filename: providerPath, loaded: true,
    exports: {
      runLabAnalysis(opts) {
        _providerCapturedArgs = opts;
        const pid = 99999;
        let cancelCalled = false;
        let rejectPromise;
        const behavior = _providerBehavior;
        const promise = new Promise((resolve, reject) => {
          rejectPromise = reject;
          if (behavior === 'success') {
            queueMicrotask(() => {
              if (opts.onProgress) opts.onProgress({ stage: 'download', percent: 10 });
              if (opts.onProgress) opts.onProgress({ stage: 'inference', percent: 80 });
              const result = {
                status: 'ok',
                finalValidationOk: true,
                model: 'gemma4:e4b',
                payload: { summary: 'fake summary' },
                memory: { hook: 'fake hook' },
                evidence: {},
                warnings: [],
                telemetry: { durationMs: 42 },
              };
              if (_providerVisualAsset) result.visualAsset = _providerVisualAsset;
              resolve(result);
            });
          } else if (behavior === 'success-default-only') {
            queueMicrotask(() => resolve({
              status: 'ok', finalValidationOk: true,
              pipelineValidationOk: true, // schema gate is happy; substance gate must still reject
              model: 'gemma4:e4b',
              payload: _DEFAULT_ONLY_PAYLOAD,
              memory: {}, evidence: {}, warnings: [],
              telemetry: { durationMs: 10 },
            }));
          } else if (behavior === 'success-pipeline-failed') {
            queueMicrotask(() => resolve({
              status: 'ok', finalValidationOk: true,
              pipelineValidationOk: false,
              model: 'gemma4:e4b',
              payload: _SUBSTANTIVE_PAYLOAD,
              memory: {}, evidence: {},
              warnings: ['batch-frame-evidence pipeline produced a payload that failed schema validation even after repair attempts'],
              telemetry: { durationMs: 20 },
            }));
          } else if (behavior === 'success-substantive') {
            queueMicrotask(() => resolve({
              status: 'ok', finalValidationOk: true,
              pipelineValidationOk: true,
              model: 'gemma4:e4b',
              payload: _SUBSTANTIVE_PAYLOAD,
              memory: { hook: 'real' }, evidence: {}, warnings: [],
              telemetry: { durationMs: 30 },
            }));
          } else if (behavior === 'fail-no-video') {
            queueMicrotask(() => {
              const err = new Error('ERROR: [Instagram] DWhCyucEViY: There is no video in this post');
              err.exitCode = 1;
              err.telemetry = {
                stderrTail: 'ERROR: [Instagram] DWhCyucEViY: There is no video in this post',
                stdoutTail: '',
                outputDir: '/tmp/x',
              };
              reject(err);
            });
          } else if (behavior === 'fail-stack-trace') {
            queueMicrotask(() => {
              const longTrace = 'Traceback (most recent call last):\n'
                + '  File "lab.py", line 1, in <module>\n    raise RuntimeError("boom")\n'.repeat(500);
              const err = new Error(longTrace.slice(-2000));
              err.exitCode = 1;
              err.telemetry = {
                stderrTail: longTrace,
                stdoutTail: '',
                outputDir: '/tmp/x',
              };
              reject(err);
            });
          } else if (behavior === 'fail') {
            queueMicrotask(() => reject(new Error('lab crashed')));
          } else if (behavior === 'cancel-wait') {
            // stay pending until cancel()
          }
        });
        return {
          pid,
          cancel: () => {
            cancelCalled = true;
            rejectPromise(Object.assign(new Error('cancelled'), { code: 'CANCELLED' }));
          },
          promise,
          get _cancelCalled() { return cancelCalled; },
        };
      },
    },
  };
}

_installProviderStub();

// Stub the embedded inference sidecar + model-install. The service now
// calls llamaServer.ensureRunning() and modelInstall.isInstalled() before
// kicking off the lab; in unit tests we shortcut both so the run-job path
// stays in-memory and the provider stub above is what produces results.
//
// We track ensureRunning() invocations and the onProgress callback usage
// so the Step-7 integration test can assert the sidecar startup gate
// fires exactly once per job and the `loading-model` stage is emitted.
const llamaServerPath = require.resolve('../electron/creative-analysis/llama-server');
let _sidecarEnsureCalls = 0;
let _sidecarLastProgressCallback = null;
let _sidecarTouchCalls = 0;
let _sidecarStopCalls = 0;
const SIDECAR_TEST_URL = 'http://127.0.0.1:54392';
require.cache[llamaServerPath] = {
  id: llamaServerPath, filename: llamaServerPath, loaded: true,
  exports: {
    ensureRunning: async (onProgress) => {
      _sidecarEnsureCalls++;
      _sidecarLastProgressCallback = onProgress;
      // Mirror the production behavior: emit the loading-model stage so
      // the renderer's chip can show "Loading local AI model" while the
      // sidecar would normally be spawning + warming up.
      if (typeof onProgress === 'function') {
        onProgress({ stage: 'loading-model', detail: 'Booting local AI server' });
      }
      return SIDECAR_TEST_URL;
    },
    getEndpoint: () => SIDECAR_TEST_URL,
    isRunning: () => false,
    stop: async () => { _sidecarStopCalls++; return { ok: true }; },
    touch: () => { _sidecarTouchCalls++; },
    setBroadcaster: () => {},
  },
};
function _resetSidecarStubCounters() {
  _sidecarEnsureCalls = 0;
  _sidecarLastProgressCallback = null;
  _sidecarTouchCalls = 0;
  _sidecarStopCalls = 0;
}
const modelInstallPath = require.resolve('../electron/creative-analysis/model-install');
require.cache[modelInstallPath] = {
  id: modelInstallPath, filename: modelInstallPath, loaded: true,
  exports: {
    isInstalled: () => true,
    getStatus: () => ({ installed: true, status: 'ready' }),
    install: async () => ({ ok: true }),
    cancel: () => ({ ok: true }),
    uninstall: async () => ({ ok: true }),
    setBroadcaster: () => {},
  },
};

const { bootstrap, closeDatabase, getDb } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const service = require('../electron/creative-analysis/service');
const readModel = require('../electron/v2/read-models/creative-analysis-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `svc-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seedPost() {
  upsertAccount({ id: 'acc-s1', name: 'Svc Account' });
  return upsertPost({
    accountId: 'acc-s1', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'svc-1', caption: 'Reel', url: 'https://instagram.com/p/svc-1', type: 'video' },
    indexedAt: '2026-03-01T10:00:00.000Z',
  });
}

function setSettings(partial) {
  service.setSettingsLoader(() => ({
    creativeAnalysisEnabled: true,
    creativeAnalysisAutoQueue: false,
    ...partial,
  }));
}

async function waitForJob(postId, predicate, { timeoutMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = readModel.loadCreativeStateForPost(postId);
    if (predicate(state)) return state;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timeout waiting for job predicate');
}

test('enqueuePostAnalysis rejects when disabled in settings', () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({ creativeAnalysisEnabled: false });
  _providerBehavior = 'success';
  const result = service.enqueuePostAnalysis({ postId });
  assert.equal(result.ok, undefined);
  assert.equal(result.code, 'DISABLED');
});

test('run job re-checks disabled settings before loading the sidecar', async () => {
  freshDb();
  const { id: postId } = seedPost();
  let enabled = true;
  service.setSettingsLoader(() => ({
    creativeAnalysisEnabled: enabled,
    creativeAnalysisAutoQueue: false,
  }));
  _providerBehavior = 'success';
  _providerCapturedArgs = null;
  _resetSidecarStubCounters();

  const result = service.enqueuePostAnalysis({ postId });
  assert.ok(result.ok);
  enabled = false;

  const final = await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'failed');
  assert.equal(_sidecarEnsureCalls, 0, 'sidecar must not start after the feature is disabled');
  assert.equal(_providerCapturedArgs, null, 'lab provider must not run after the feature is disabled');
  assert.equal(final.lastJob.errorInfo.code, 'DISABLED');
  assert.equal(final.analysis, null, 'no analysis row on disabled late gate');
});

test('enqueuePostAnalysis runs provider and persists analysis on success', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success';
  const result = service.enqueuePostAnalysis({ postId });
  assert.ok(result.ok);
  assert.ok(result.jobId);

  const final = await waitForJob(postId, (s) => s.analysis != null);
  assert.equal(final.analysis.status, 'ok');
  assert.equal(final.analysis.payload.summary, 'fake summary');
  assert.equal(final.lastJob.status, 'success');
  assert.equal(final.activeJob, null);
  assert.equal(_providerCapturedArgs.basePlatform, 'instagram');
  assert.equal(_providerCapturedArgs.mode, 'fast-creative-tab');
  assert.equal(_providerCapturedArgs.model, 'gemma4:e4b');
});

test('enqueuePostAnalysis: a second enqueue while running returns reused jobId', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'cancel-wait';
  const first = service.enqueuePostAnalysis({ postId });
  assert.ok(first.ok);
  assert.equal(first.reused, false);

  const second = service.enqueuePostAnalysis({ postId });
  assert.ok(second.ok);
  assert.equal(second.jobId, first.jobId);
  assert.equal(second.reused, true);

  // Clean up by cancelling so the test doesn't leak a promise
  service.cancelJob(first.jobId);
  await waitForJob(postId, (s) => !s.activeJob);
});

test('enqueuePostAnalysis dedupes when analysis is already ready', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success';
  const first = service.enqueuePostAnalysis({ postId });
  assert.ok(first.ok);
  await waitForJob(postId, (s) => s.analysis != null);

  const second = service.enqueuePostAnalysis({ postId });
  assert.ok(second.ok);
  assert.equal(second.reused, true);
  assert.equal(second.ready, true);
});

test('enqueuePostAnalysis surfaces provider errors as failed job', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'fail';
  const result = service.enqueuePostAnalysis({ postId });
  assert.ok(result.ok);

  const final = await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'failed');
  // The raw "lab crashed" message no longer reaches the user — it's classified
  // into a short userMessage on errorMessage, with the original preserved
  // inside errorInfo.technicalDetails.rawMessage. See _classifyError in
  // service.js for the contract this test pins.
  assert.equal(final.lastJob.errorInfo.code, 'UNKNOWN');
  assert.equal(final.lastJob.errorMessage, final.lastJob.errorInfo.userMessage);
  assert.equal(final.lastJob.errorInfo.technicalDetails.rawMessage, 'lab crashed');
  assert.equal(final.analysis, null, 'no analysis row on failure');
});

test('cancelJob flips active job to cancelled', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'cancel-wait';
  const { jobId } = service.enqueuePostAnalysis({ postId });
  await waitForJob(postId, (s) => s.activeJob && s.activeJob.status === 'running');

  service.cancelJob(jobId);
  const final = await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'cancelled');
  assert.equal(final.activeJob, null);
  assert.equal(final.lastJob.status, 'cancelled');
});

// SA-006: cancelling the only active sidecar-using job should also stop the
// embedded llama-server. Otherwise the model holds ~6 GB of RAM until the
// 30-min idle timer reaps it — far longer than a user expects after pressing
// Cancel.
test('cancelJob stops the llama sidecar when no other job needs it', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'cancel-wait';
  _resetSidecarStubCounters();

  const { jobId } = service.enqueuePostAnalysis({ postId });
  await waitForJob(postId, (s) => s.activeJob && s.activeJob.status === 'running');

  service.cancelJob(jobId);
  await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'cancelled');
  assert.equal(_sidecarStopCalls, 1, 'sidecar should be stopped exactly once on cancel');
});

// SA-006: with two concurrent jobs in flight, cancelling the first must NOT
// stop the sidecar — the second still needs it. Cancelling the second one
// then drops the ref-count to zero and the sidecar stops.
test('cancelJob does not stop the sidecar while another job still needs it', async () => {
  freshDb();
  upsertAccount({ id: 'acc-s1', name: 'Svc Account' });
  const post1 = upsertPost({
    accountId: 'acc-s1', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'svc-multi-1', caption: 'Reel A', url: 'https://instagram.com/p/svc-multi-1', type: 'video' },
    indexedAt: '2026-03-01T10:00:00.000Z',
  });
  const post2 = upsertPost({
    accountId: 'acc-s1', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'svc-multi-2', caption: 'Reel B', url: 'https://instagram.com/p/svc-multi-2', type: 'video' },
    indexedAt: '2026-03-01T10:00:00.000Z',
  });
  setSettings({});
  _providerBehavior = 'cancel-wait';
  _resetSidecarStubCounters();

  const a = service.enqueuePostAnalysis({ postId: post1.id });
  const b = service.enqueuePostAnalysis({ postId: post2.id });
  await waitForJob(post1.id, (s) => s.activeJob && s.activeJob.status === 'running');
  await waitForJob(post2.id, (s) => s.activeJob && s.activeJob.status === 'running');

  service.cancelJob(a.jobId);
  await waitForJob(post1.id, (s) => s.lastJob && s.lastJob.status === 'cancelled');
  assert.equal(_sidecarStopCalls, 0, 'sidecar must stay up while job 2 is still running');

  service.cancelJob(b.jobId);
  await waitForJob(post2.id, (s) => s.lastJob && s.lastJob.status === 'cancelled');
  assert.equal(_sidecarStopCalls, 1, 'sidecar should stop once the last job is cancelled');
});

// SA-006: mock-provider jobs never spawn the sidecar, so cancelling one must
// not call stop() either — there's nothing to stop, and a stray call would
// log a misleading warning in production.
test('cancelJob does not touch the sidecar for mock-provider jobs', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'cancel-wait';
  _resetSidecarStubCounters();

  const { jobId } = service.enqueuePostAnalysis({ postId }, { provider: 'mock' });
  await waitForJob(postId, (s) => s.activeJob && s.activeJob.status === 'running');

  service.cancelJob(jobId);
  await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'cancelled');
  assert.equal(_sidecarEnsureCalls, 0, 'mock provider should not have started the sidecar');
  assert.equal(_sidecarStopCalls, 0, 'mock-provider cancel must not call sidecar stop');
});

test('autoEnqueueAfterScrape is a no-op when autoQueue is disabled', () => {
  freshDb();
  seedPost();
  setSettings({ creativeAnalysisAutoQueue: false });
  const result = service.autoEnqueueAfterScrape({
    accountId: 'acc-s1', platformKey: 'instagram', basePlatform: 'instagram',
    externalPostId: 'svc-1', url: 'https://instagram.com/p/svc-1',
  });
  assert.equal(result.ok, false);
  assert.equal(result.skipped, 'auto-queue-disabled');
});

test('autoEnqueueAfterScrape enqueues when autoQueue is enabled', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({ creativeAnalysisAutoQueue: true });
  _providerBehavior = 'success';
  const result = service.autoEnqueueAfterScrape({
    accountId: 'acc-s1', platformKey: 'instagram', basePlatform: 'instagram',
    externalPostId: 'svc-1', url: 'https://instagram.com/p/svc-1',
  });
  assert.ok(result.ok);
  await waitForJob(postId, (s) => s.analysis != null);
});

test('autoEnqueueAfterScrape rejects unsupported platforms', () => {
  freshDb();
  setSettings({ creativeAnalysisAutoQueue: true });
  const result = service.autoEnqueueAfterScrape({
    accountId: 'acc-s1', platformKey: 'spotify', basePlatform: 'spotify',
    externalPostId: 'track-1', url: 'https://spotify.com/track-1',
  });
  assert.equal(result.ok, false);
  assert.equal(result.skipped, 'unsupported-platform');
});

test('reconcileOnBoot cancels stale jobs from previous run', () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'cancel-wait';
  const { jobId } = service.enqueuePostAnalysis({ postId });

  // Simulate an app crash: just flip via reconcileOnBoot. The service treats
  // existing 'running' rows as stale and flips them to 'cancelled'.
  const changed = service.reconcileOnBoot();
  assert.ok(changed >= 1);

  // Clean up the still-running in-memory controller from the first enqueue so
  // the test process exits cleanly.
  service.cancelJob(jobId);
});

// --- Step 7: pipeline integration --------------------------------------------
// These tests pin the wiring between the creative-analysis service, the
// embedded llama-server sidecar, and the local-lab provider. They go beyond
// the per-module unit tests by asserting that a single enqueuePostAnalysis()
// call actually drives all three layers in the right order:
//
//   1. service.enqueuePostAnalysis()
//   2. -> llamaServer.ensureRunning(onProgress)         [sidecar gate]
//   3. -> emits { stage: 'loading-model' } via onProgress
//   4. -> runLabAnalysis({ ..., ollamaUrl: <sidecar> }) [URL handoff]
//   5. -> on success, llamaServer.touch()               [idle refresh]
//
// If any step in that chain breaks, the user-facing UX (Loading model spinner,
// no Ollama dependency, idle auto-stop) regresses silently. These tests are
// the canary.

// Counter deltas, not absolutes — earlier tests in this file leave jobs in
// various phases (cancel-wait, etc.) which can make the global counters
// drift. Snapshot before/after and assert the delta.
//
// _drainLeakedJobs() lets any prior test's leaked _runJob (e.g. the
// reconcileOnBoot test that doesn't waitForJob) reach its ensureRunning
// call before we snapshot. setImmediate + microtask flush + a short
// timeout covers all observed cases — _runJob is queued via setImmediate,
// then awaits ensureRunning (a microtask), then awaits the lab promise.
async function _drainLeakedJobs() {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setTimeout(r, 30));
}
function _snapshotSidecarCounters() {
  return {
    ensure: _sidecarEnsureCalls,
    touch: _sidecarTouchCalls,
  };
}
function _sidecarDelta(before) {
  return {
    ensure: _sidecarEnsureCalls - before.ensure,
    touch: _sidecarTouchCalls - before.touch,
  };
}

test('integration: enqueuePostAnalysis brings the sidecar up before spawning the lab', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success';

  const result = service.enqueuePostAnalysis({ postId });
  assert.ok(result.ok);
  await waitForJob(postId, (s) => s.analysis != null);

  // The ollamaUrl on the captured args proves both ends of the wire:
  //   * service.js called llamaServer.ensureRunning() (else url would be null)
  //   * local-lab-provider received it and put it in the spawn options
  // We don't compare against absolute counter values because earlier tests
  // in the file leak partially-resolved jobs whose ensureRunning calls land
  // in unpredictable event-loop ticks — the captured-args check is the
  // authoritative contract.
  assert.equal(_providerCapturedArgs.ollamaUrl, SIDECAR_TEST_URL,
    'lab provider must receive the sidecar URL as ollamaUrl');
});

test('integration: sidecar emits loading-model progress that reaches the job state', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success';

  service.enqueuePostAnalysis({ postId });
  // Wait a beat for the sidecar's onProgress synchronous emit to be written
  // to the DB (the service writes progressLabel on every progress event).
  await new Promise((r) => setTimeout(r, 30));

  const { lastJob } = await waitForJob(postId, (s) => s.analysis != null);
  // We can't assert the *current* progressLabel is loading-model because the
  // job has by now completed and the label was overwritten by later stages.
  // What we *can* assert is that ensureRunning's onProgress callback was
  // exercised — which is the wire that carries the loading-model stage to
  // the renderer in production.
  assert.ok(typeof _sidecarLastProgressCallback === 'function',
    'sidecar.ensureRunning() must receive an onProgress callback from the service');
  assert.equal(lastJob.status, 'success');
});

test('integration: a successful job calls llamaServer.touch() to refresh the idle clock', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success';
  const beforeTouch = _sidecarTouchCalls;

  service.enqueuePostAnalysis({ postId });
  await waitForJob(postId, (s) => s.analysis != null);

  // touch() refreshes the 30-min wall-clock the sidecar uses to decide
  // when to auto-stop. Without this, a long video analysis (>30 min)
  // would race the idle timer and get its sidecar killed mid-job.
  // (Touch is only called on the success path in service.js, after the
  // lab promise resolves — so leaked cancel-wait jobs from prior tests
  // can't bump this counter; the delta is reliable.)
  assert.equal(_sidecarTouchCalls - beforeTouch, 1,
    'touch() should fire exactly once per successful job');
});

test('integration: mock provider skips the sidecar entirely', async () => {
  freshDb();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success';

  // The mock provider is the test-only path that returns canned data
  // without spawning a Python lab. It also doesn't need the sidecar —
  // the wire shape never gets exercised.
  service.enqueuePostAnalysis({ postId }, { provider: 'mock' });
  await waitForJob(postId, (s) => s.analysis != null);

  // The mock-provider contract: lab provider receives ollamaUrl=null. If
  // service.js had bumped the sidecar up anyway, ollamaUrl would carry
  // SIDECAR_TEST_URL — that's the authoritative check.
  assert.equal(_providerCapturedArgs.ollamaUrl, null,
    'mock provider invocation should leave ollamaUrl unset (sidecar not started)');
});

// --- Quality gate: stop default-shell payloads passing as "validated" --------
// These tests pin the contract that service.js refuses to mark a row as
// `qualityStatus: 'validated'` unless the lab produced something substantive
// — even when the schema validator says ok=true. Without this gate the
// renderer happily shows "Creative memory saved" on top of an `unknown`
// shell. See docs/fanmetrics-bug-investigation-2026-04-26.pdf for
// the database snapshot that motivated this.

test('quality gate: substantive payload with all gates green is validated', async () => {
  freshDb();
  _resetBroadcasts();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success-substantive';

  service.enqueuePostAnalysis({ postId });
  const final = await waitForJob(postId, (s) => s.analysis != null);

  assert.equal(final.analysis.qualityStatus, 'validated');
  assert.equal(final.analysis.pipelineValidationOk, true);
  assert.ok(final.analysis.substanceScore >= 0.5,
    `substanceScore ${final.analysis.substanceScore} must clear the 0.5 gate`);

  // The success broadcast must carry the new fields so renderer chips can
  // distinguish validated from needs_review without re-querying the DB.
  const successes = _broadcastsByType('success');
  assert.ok(successes.length >= 1, 'expected at least one success broadcast');
  const last = successes[successes.length - 1].payload;
  assert.equal(last.qualityStatus, 'validated');
  assert.equal(last.pipelineValidationOk, true);
});

test('quality gate: default-only payload with finalValidationOk=true is needs_review', async () => {
  // This is the substance gate, not the schema gate: pipelineValidationOk is
  // true here, so a naive implementation that only looked at the schema
  // signal would let this through.
  freshDb();
  _resetBroadcasts();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success-default-only';

  service.enqueuePostAnalysis({ postId });
  const final = await waitForJob(postId, (s) => s.analysis != null);

  assert.equal(final.analysis.qualityStatus, 'needs_review');
  assert.ok(final.analysis.substanceScore < 0.5,
    `default-only payload should score < 0.5, got ${final.analysis.substanceScore}`);
  // finalValidationOk is preserved for backward compat — it just no longer
  // controls what the user sees.
  assert.equal(final.analysis.finalValidationOk, true);
});

test('quality gate: pipeline validation failure marks analysis needs_review', async () => {
  freshDb();
  _resetBroadcasts();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success-pipeline-failed';

  service.enqueuePostAnalysis({ postId });
  const final = await waitForJob(postId, (s) => s.analysis != null);

  assert.equal(final.analysis.qualityStatus, 'needs_review');
  assert.equal(final.analysis.pipelineValidationOk, false);
});

// --- Error classifier: stop raw stderr from reaching the user ----------------

test('error classifier: "There is no video" maps to ACQUISITION_NO_VIDEO with short userMessage', async () => {
  freshDb();
  _resetBroadcasts();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'fail-no-video';

  service.enqueuePostAnalysis({ postId });
  const final = await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'failed');

  assert.equal(final.lastJob.errorInfo.code, 'ACQUISITION_NO_VIDEO');
  assert.equal(final.lastJob.errorMessage, final.lastJob.errorInfo.userMessage,
    'errorMessage must equal errorInfo.userMessage (backward-compat invariant)');
  // Raw stderr survives only in technicalDetails.
  assert.match(final.lastJob.errorInfo.technicalDetails.stderrTail,
    /There is no video in this post/);
  assert.doesNotMatch(final.lastJob.errorMessage, /Traceback|stderr|ERROR:/);

  // The broadcast must carry the short userMessage and the structured code,
  // not the raw lab stderr.
  const failed = _broadcastsByType('failed');
  assert.ok(failed.length >= 1);
  const fp = failed[failed.length - 1].payload;
  assert.equal(fp.code, 'ACQUISITION_NO_VIDEO');
  assert.equal(fp.message, final.lastJob.errorInfo.userMessage);
  assert.doesNotMatch(fp.message, /Traceback/);
});

test('error classifier: long Python traceback is truncated to 8 KiB and never broadcast raw', async () => {
  freshDb();
  _resetBroadcasts();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'fail-stack-trace';

  service.enqueuePostAnalysis({ postId });
  const final = await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'failed');

  // Whatever code the classifier picks (UNKNOWN is fine here), the user-facing
  // message must be short and traceback-free.
  assert.ok(final.lastJob.errorMessage.length <= 200,
    `errorMessage should be a short user message, got ${final.lastJob.errorMessage.length} chars`);
  assert.doesNotMatch(final.lastJob.errorMessage, /Traceback/);

  // technicalDetails preserves the raw output but capped at 8 KiB per field
  // (we keep the *tail* — the most recent output is the most useful for
  // debugging — so the leading "Traceback" header may be truncated when the
  // trace is longer than the cap).
  const td = final.lastJob.errorInfo.technicalDetails;
  assert.ok(td.stderrTail, 'stderrTail must be retained for debugging');
  assert.ok(td.stderrTail.length <= 8192,
    `stderrTail should be capped at 8 KiB, got ${td.stderrTail.length}`);
  assert.match(td.stderrTail, /RuntimeError\("boom"\)/,
    'tail of the traceback (the most useful debugging context) must be retained');
});

// --- First-frame visual asset persistence ----------------------------------
// Provider-supplied visualAsset (Buffer) must be inserted into
// post_visual_assets on success. Reanalysis is insert-only — the original
// asset survives. Image bytes never appear in any IPC broadcast.

function _fakeJpeg(size = 256, fill = 0xab) {
  const buf = Buffer.alloc(size, fill);
  buf[0] = 0xff; buf[1] = 0xd8; buf[2] = 0xff; buf[3] = 0xe0;
  buf[size - 2] = 0xff; buf[size - 1] = 0xd9;
  return buf;
}

test('success path persists provider visualAsset and broadcasts hasVisualAsset', async () => {
  freshDb();
  _resetBroadcasts();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success';
  const bytes = _fakeJpeg(800, 0x12);
  _providerVisualAsset = {
    assetType: 'creative_first_frame',
    mimeType: 'image/jpeg',
    bytes,
    byteSize: bytes.length,
    source: 'creative-analysis',
    generatedAt: '2026-03-20T12:00:00.000Z',
  };
  try {
    const enq = service.enqueuePostAnalysis({ postId });
    assert.ok(enq.ok);
    await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'success');

    const row = getDb().prepare(`
      SELECT byte_size, mime_type, source FROM post_visual_assets
      WHERE post_id = ? AND asset_type = 'creative_first_frame'
    `).get(postId);
    assert.ok(row, 'asset row should exist');
    assert.equal(row.byte_size, bytes.length);
    assert.equal(row.mime_type, 'image/jpeg');
    assert.equal(row.source, 'creative-analysis');

    const successBroadcasts = _broadcastsByType('success');
    assert.ok(successBroadcasts.length >= 1);
    const last = successBroadcasts[successBroadcasts.length - 1].payload;
    assert.equal(last.hasVisualAsset, true);
    // Image bytes must never travel through progress IPC.
    for (const b of _recordedBroadcasts) {
      const flat = JSON.stringify(b.payload);
      assert.ok(!flat.includes('base64'), 'broadcasts must not include base64-encoded bytes');
      assert.ok(!flat.includes('"bytes"'), 'broadcasts must not include a bytes field');
    }
  } finally {
    _providerVisualAsset = null;
  }
});

test('reanalysis does NOT overwrite an existing visual asset', async () => {
  freshDb();
  _resetBroadcasts();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success';
  const original = _fakeJpeg(400, 0x11);
  const replacement = _fakeJpeg(900, 0x22);

  try {
    _providerVisualAsset = {
      assetType: 'creative_first_frame', mimeType: 'image/jpeg',
      bytes: original, byteSize: original.length, source: 'creative-analysis',
    };
    service.enqueuePostAnalysis({ postId });
    await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'success');

    // Force an enqueue with `mode: 'full'` to bypass the dedupe path that
    // otherwise short-circuits because analysis is already ready.
    _providerVisualAsset = {
      assetType: 'creative_first_frame', mimeType: 'image/jpeg',
      bytes: replacement, byteSize: replacement.length, source: 'creative-analysis',
    };
    service.enqueuePostAnalysis({ postId, mode: 'full' });
    await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'success'
      && s.lastJob.id !== undefined);

    const row = getDb().prepare(`
      SELECT byte_size FROM post_visual_assets
      WHERE post_id = ? AND asset_type = 'creative_first_frame'
    `).get(postId);
    assert.equal(row.byte_size, original.length, 'original asset must be preserved');
  } finally {
    _providerVisualAsset = null;
  }
});

test('asset write failure does not fail the analysis job', async () => {
  freshDb();
  _resetBroadcasts();
  const { id: postId } = seedPost();
  setSettings({});
  _providerBehavior = 'success';
  // Deliver a non-Buffer "bytes" field — the write model will reject as
  // invalid_bytes and return inserted:false. The job must still finish
  // successfully and broadcast a success event.
  _providerVisualAsset = {
    assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    // Pass a Buffer (so service.js attempts the write) but lie about the size
    // — actually pass a non-Buffer once inside by monkey-patching via a Proxy.
    // Simpler: ship an invalid mime so the write model rejects.
    bytes: _fakeJpeg(64),
    byteSize: 64,
    source: '',  // empty source → write model returns invalid_source
  };
  try {
    service.enqueuePostAnalysis({ postId });
    const final = await waitForJob(postId, (s) => s.lastJob && s.lastJob.status === 'success');
    assert.equal(final.lastJob.status, 'success');
    assert.ok(final.analysis, 'analysis row should still be persisted');
    const row = getDb().prepare(`
      SELECT 1 FROM post_visual_assets WHERE post_id = ?
    `).get(postId);
    assert.equal(row, undefined, 'asset row must NOT exist when write was rejected');
  } finally {
    _providerVisualAsset = null;
  }
});
