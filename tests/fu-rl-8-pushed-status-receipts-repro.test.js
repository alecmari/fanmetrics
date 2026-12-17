'use strict';

// FU-RL-8 reproduction — pushed status receipts must preserve the same truth
// their pull/read counterparts expose. This fixture stays entirely local:
// model files are tiny temp artifacts, and storage failures are injected into
// atomicWriteSync without touching the live userData tree.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-rl-8-receipts-'));
const MODELS_DIR = path.join(TEST_BASE, 'models');
fs.mkdirSync(MODELS_DIR, { recursive: true });

// Load model-install with production-shaped local dependencies: Electron's
// userData path points at the temp fixture and the llama engine never fetches.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* optional in stripped test environments */ }

const modelStorePath = require.resolve('../electron/creative-analysis/model-store');
require.cache[modelStorePath] = {
  id: modelStorePath,
  filename: modelStorePath,
  loaded: true,
  exports: {
    getModelsDir: () => MODELS_DIR,
    pullModel: async () => {
      throw new Error('FU-RL-8 reproduction must never fetch a model');
    },
  },
};

const { CREATIVE_MODEL } = require('../electron/creative-analysis/constants');
const modelInstall = require('../electron/creative-analysis/model-install');
const { atomicWriteSync, storageEvents } = require('../electron/atomic-write');

function stageInstalledModel() {
  const verified = {};
  for (const spec of [CREATIVE_MODEL.weights, CREATIVE_MODEL.mmproj]) {
    const filePath = path.join(MODELS_DIR, spec.file);
    fs.writeFileSync(filePath, `fixture:${spec.file}`);
    const stat = fs.statSync(filePath);
    verified[spec.file] = {
      sha256: spec.sha256,
      size: stat.size,
      mtimeMs: Math.floor(stat.mtimeMs),
    };
  }
  modelInstall._resetStateForTests({
    status: 'idle',
    phase: null,
    errorMessage: null,
    verified,
  });
}

const subscriptions = {};
let state;

test.before(async () => {
  stageInstalledModel();

  global.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  global.window = {
    api: {
      creative: {
        model: {
          status: async () => modelInstall.getStatus(),
          onProgress: (callback) => { subscriptions.modelProgress = callback; },
        },
        onProgress: (callback) => { subscriptions.creativeProgress = callback; },
      },
      storage: {
        onHealth: (callback) => { subscriptions.storageHealth = callback; },
      },
    },
  };

  ({ state } = await import(pathToFileURL(path.join(ROOT, 'renderer/social/state/index.js')).href));
  const { initSubscriptions } = await import(
    pathToFileURL(path.join(ROOT, 'renderer/social/boot/subscriptions.js')).href
  );
  const noop = () => {};
  await initSubscriptions({
    render: noop,
    scheduleActivityRefresh: noop,
    loadCreativeStateForPost: async () => null,
    creativeThumbnailDataUrl: () => null,
    mergeCreativeThumbIntoMap: noop,
    scheduleCreativeChipRerender: noop,
    syncElapsedTicker: noop,
    scheduleStepRerender: noop,
  });
});

test.after(() => {
  modelInstall.setBroadcaster(null);
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best-effort temp cleanup */ }
  delete global.window;
  delete global.localStorage;
});

test('IPC-8: creative:model-progress keeps installed/ready truth from the pull receipt', async () => {
  assert.deepEqual(
    { installed: state.creativeModel.installed, status: state.creativeModel.status },
    { installed: true, status: 'ready' },
    'precondition: the pull receipt reports the staged model as installed and ready',
  );

  modelInstall.setBroadcaster(subscriptions.modelProgress);
  const result = await modelInstall.install();
  assert.deepEqual(result, { ok: true, alreadyInstalled: true });

  assert.deepEqual(
    { installed: state.creativeModel.installed, status: state.creativeModel.status },
    { installed: true, status: 'ready' },
    'creative:model-progress must not downgrade an installed, ready model',
  );
});

test('IPC-9: creative:progress keeps quality and pipeline validation discriminators', () => {
  subscriptions.creativeProgress({
    type: 'success',
    postId: 42,
    status: 'complete',
    stage: 'complete',
    finalValidationOk: true,
    qualityStatus: 'degraded',
    pipelineValidationOk: false,
    at: '2026-08-09T12:00:00.000Z',
  });

  assert.deepEqual(
    {
      qualityStatus: state.creativeByPostId[42].qualityStatus,
      pipelineValidationOk: state.creativeByPostId[42].pipelineValidationOk,
    },
    { qualityStatus: 'degraded', pipelineValidationOk: false },
    'creative:progress must preserve the fields that distinguish degraded success',
  );
});

test('IPC-11: a successful write after ENOSPC clears the in-session storage banner', () => {
  const dest = path.join(TEST_BASE, 'storage-recovery.json');
  const originalWriteSync = fs.writeSync;
  const forwardHealth = (payload) => subscriptions.storageHealth(payload);
  storageEvents.on('health', forwardHealth);

  try {
    fs.writeSync = () => {
      const error = new Error('no space left on device');
      error.code = 'ENOSPC';
      throw error;
    };
    assert.throws(
      () => atomicWriteSync(dest, '{"attempt":1}'),
      (error) => error && error.code === 'ENOSPC',
      'precondition: the first write reports ENOSPC',
    );
    assert.match(
      state.storageHealthWarning,
      /ENOSPC/,
      'precondition: the renderer raises the storage warning',
    );

    fs.writeSync = originalWriteSync;
    atomicWriteSync(dest, '{"attempt":2,"ok":true}');

    assert.equal(
      state.storageHealthWarning,
      null,
      'a successful recovery write must emit a healthy receipt that clears the banner',
    );
  } finally {
    fs.writeSync = originalWriteSync;
    storageEvents.off('health', forwardHealth);
  }
});

test('IPC-9 hostile: a new queued/running run cannot inherit terminal quality from the prior run', async () => {
  const postId = 84;
  const { renderCreativeRowChip } = await import(
    pathToFileURL(path.join(ROOT, 'renderer/social/lib.js')).href
  );

  try {
    subscriptions.creativeProgress({
      type: 'success',
      postId,
      status: 'success',
      stage: 'complete',
      finalValidationOk: true,
      qualityStatus: 'validated',
      pipelineValidationOk: true,
      at: '2026-08-09T13:00:00.000Z',
    });
    assert.match(
      renderCreativeRowChip(state.creativeByPostId[postId]),
      />Analyzed</,
      'precondition: the completed prior run renders as Analyzed',
    );

    subscriptions.creativeProgress({
      type: 'queued',
      postId,
      status: 'queued',
      stage: null,
      at: '2026-08-09T13:01:00.000Z',
    });
    const queued = state.creativeByPostId[postId];

    subscriptions.creativeProgress({
      type: 'progress',
      postId,
      status: 'running',
      stage: 'Extracting frames',
      at: '2026-08-09T13:02:00.000Z',
    });
    const running = state.creativeByPostId[postId];

    assert.deepEqual(
      {
        queued: {
          qualityStatus: queued.qualityStatus ?? null,
          pipelineValidationOk: queued.pipelineValidationOk ?? null,
          chip: renderCreativeRowChip(queued),
        },
        running: {
          qualityStatus: running.qualityStatus ?? null,
          pipelineValidationOk: running.pipelineValidationOk ?? null,
          chip: renderCreativeRowChip(running),
        },
      },
      {
        queued: {
          qualityStatus: null,
          pipelineValidationOk: null,
          chip: '<span class="chip muted sm" title="Creative analysis queued">Queued</span>',
        },
        running: {
          qualityStatus: null,
          pipelineValidationOk: null,
          chip: '<span class="chip info sm" title="Creative analysis running">Extracting frames</span>',
        },
      },
      'a new non-terminal run must clear prior terminal truth and render its queued/running state',
    );
  } finally {
    delete state.creativeByPostId[postId];
  }
});

test('IPC-11 hostile: recovery receipts respect filesystem-scoped and process-scoped faults', () => {
  const faultDir = path.join(TEST_BASE, 'fault-domain-a');
  const unrelatedDir = path.join(TEST_BASE, 'unrelated-domain-b');
  fs.mkdirSync(faultDir, { recursive: true });
  fs.mkdirSync(unrelatedDir, { recursive: true });

  const receipts = [];
  const recordHealth = (payload) => receipts.push(payload);
  storageEvents.on('health', recordHealth);

  try {
    const originalStatSync = fs.statSync;
    const enospcFaultTarget = path.join(faultDir, 'enospc.json');
    const enospcUnrelatedTarget = path.join(unrelatedDir, 'enospc.json');
    let enospcActual;

    // Both fixture directories live on the same real test volume. Narrowly
    // override only their reported device identity so the acceptance test can
    // deterministically model an unrelated-volume success without mounts.
    fs.statSync = (file, ...args) => {
      const stat = originalStatSync(file, ...args);
      const resolved = path.resolve(String(file));
      const fakeDev = resolved === faultDir ? 101 : resolved === unrelatedDir ? 202 : null;
      if (fakeDev === null) return stat;
      return new Proxy(stat, {
        get(target, property) {
          if (property === 'dev') return typeof target.dev === 'bigint' ? BigInt(fakeDev) : fakeDev;
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    };

    try {
      injectAtomicWriteFault(enospcFaultTarget, 'ENOSPC');
      atomicWriteSync(enospcUnrelatedTarget, '{"unrelatedVolume":true}');
      const clearsAfterUnrelatedVolume = receipts.filter((payload) => !payload.code).length;
      atomicWriteSync(enospcFaultTarget, '{"sameVolumeRetry":true}');
      const enospcClears = receipts.filter((payload) => !payload.code);
      enospcActual = {
        clearsAfterUnrelatedVolume,
        finalClearDevice: enospcClears.length === 1
          ? (enospcClears[0].file === enospcFaultTarget ? 'fault-device' : 'unrelated-device')
          : null,
      };
    } finally {
      fs.statSync = originalStatSync;
    }

    receipts.length = 0;
    for (const code of ['EMFILE', 'ENOMEM']) {
      const faultTarget = path.join(faultDir, `${code.toLowerCase()}.json`);
      const processRecoveryTarget = path.join(unrelatedDir, `${code.toLowerCase()}.json`);
      injectAtomicWriteFault(faultTarget, code);
      atomicWriteSync(processRecoveryTarget, '{"processRecovery":true}');
    }

    assert.deepEqual(
      {
        enospc: enospcActual,
        processScopedClearCount: receipts.filter((payload) => !payload.code).length,
      },
      {
        enospc: { clearsAfterUnrelatedVolume: 0, finalClearDevice: 'fault-device' },
        processScopedClearCount: 2,
      },
      'ENOSPC recovery is device-scoped while EMFILE and ENOMEM recovery is process-scoped',
    );
  } finally {
    storageEvents.off('health', recordHealth);
  }
});

function injectAtomicWriteFault(target, code) {
  const originalWriteSync = fs.writeSync;
  try {
    fs.writeSync = () => {
      const error = new Error(`${code}: injected storage fault`);
      error.code = code;
      throw error;
    };
    assert.throws(
      () => atomicWriteSync(target, '{"fault":true}'),
      (error) => error && error.code === code,
      `precondition: atomic write reports ${code}`,
    );
  } finally {
    fs.writeSync = originalWriteSync;
  }
}

test('IPC-11 hostile: a swallowed clear receipt is retried after the throwing listener is removed', () => {
  const target = path.join(TEST_BASE, 'listener-delivery-retry.json');
  const originalWriteSync = fs.writeSync;
  const throwOnClear = (payload) => {
    if (!payload.code) throw new Error('injected clear-listener failure');
  };
  const forwardHealth = (payload) => subscriptions.storageHealth(payload);

  storageEvents.on('health', throwOnClear);
  storageEvents.on('health', forwardHealth);
  try {
    fs.writeSync = () => {
      const error = new Error('ENOSPC: injected storage fault');
      error.code = 'ENOSPC';
      throw error;
    };
    assert.throws(() => atomicWriteSync(target, '{"attempt":1}'), (error) => error?.code === 'ENOSPC');
    fs.writeSync = originalWriteSync;

    atomicWriteSync(target, '{"attempt":2}');
    storageEvents.off('health', throwOnClear);
    atomicWriteSync(target, '{"attempt":3}');

    assert.equal(
      state.storageHealthWarning,
      null,
      'a genuine retry must redeliver a clear that an earlier listener prevented the renderer from receiving',
    );
  } finally {
    fs.writeSync = originalWriteSync;
    storageEvents.off('health', throwOnClear);
    storageEvents.off('health', forwardHealth);
    state.storageHealthWarning = null;
  }
});

test('IPC-11 hostile: a stale clear cannot follow a newer reentrant storage fault', () => {
  const recoveredTarget = path.join(TEST_BASE, 'reentrant-original.json');
  const newFaultTarget = path.join(TEST_BASE, 'reentrant-new-fault.json');
  const originalWriteSync = fs.writeSync;

  try {
    fs.writeSync = () => {
      const error = new Error('ENOSPC: injected original fault');
      error.code = 'ENOSPC';
      throw error;
    };
    assert.throws(
      () => atomicWriteSync(recoveredTarget, '{"attempt":1}'),
      (error) => error?.code === 'ENOSPC',
    );
  } finally {
    fs.writeSync = originalWriteSync;
  }

  const laterListenerReceipts = [];
  const injectNewFaultOnClear = (payload) => {
    if (payload.code) return;
    const savedWriteSync = fs.writeSync;
    try {
      fs.writeSync = () => {
        const error = new Error('ENOSPC: injected reentrant fault');
        error.code = 'ENOSPC';
        throw error;
      };
      assert.throws(
        () => atomicWriteSync(newFaultTarget, '{"nested":true}'),
        (error) => error?.code === 'ENOSPC',
      );
    } finally {
      fs.writeSync = savedWriteSync;
    }
  };
  const recordLaterReceipt = (payload) => laterListenerReceipts.push(payload);
  storageEvents.on('health', injectNewFaultOnClear);
  storageEvents.on('health', recordLaterReceipt);

  try {
    atomicWriteSync(recoveredTarget, '{"attempt":2,"ok":true}');
    assert.equal(
      laterListenerReceipts.at(-1)?.code,
      'ENOSPC',
      'a newer synchronous storage fault must remain the final observable receipt, never be followed by a stale clear',
    );
  } finally {
    fs.writeSync = originalWriteSync;
    storageEvents.off('health', injectNewFaultOnClear);
    storageEvents.off('health', recordLaterReceipt);
    atomicWriteSync(newFaultTarget, '{"recovered":true}');
  }
});

test('IPC-11 hostile: EXDEV recovery fsyncs copied destination data before declaring healthy', () => {
  const target = path.join(TEST_BASE, 'exdev-recovery.json');
  const originalWriteSync = fs.writeSync;

  try {
    fs.writeSync = () => {
      const error = new Error('ENOSPC: injected pre-recovery fault');
      error.code = 'ENOSPC';
      throw error;
    };
    assert.throws(() => atomicWriteSync(target, '{"attempt":1}'), (error) => error?.code === 'ENOSPC');
  } finally {
    fs.writeSync = originalWriteSync;
  }

  const originalRenameSync = fs.renameSync;
  const originalCopyFileSync = fs.copyFileSync;
  const originalOpenSync = fs.openSync;
  const originalFsyncSync = fs.fsyncSync;
  const destinationFds = new Set();
  const sequence = [];
  const recordHealth = (payload) => {
    if (!payload.code) sequence.push('healthy');
  };

  storageEvents.on('health', recordHealth);
  try {
    fs.renameSync = (source, destination) => {
      if (destination === target) {
        const error = new Error('EXDEV: injected cross-device rename');
        error.code = 'EXDEV';
        throw error;
      }
      return originalRenameSync(source, destination);
    };
    fs.copyFileSync = (source, destination, ...rest) => {
      const result = originalCopyFileSync(source, destination, ...rest);
      if (destination === target) sequence.push('copied-destination');
      return result;
    };
    fs.openSync = (file, flags, ...rest) => {
      const fd = originalOpenSync(file, flags, ...rest);
      if (file === target) {
        destinationFds.add(fd);
        sequence.push('opened-destination');
      }
      return fd;
    };
    fs.fsyncSync = (fd) => {
      const result = originalFsyncSync(fd);
      if (destinationFds.has(fd)) sequence.push('fsynced-destination');
      return result;
    };

    atomicWriteSync(target, '{"attempt":2,"ok":true}');

    const copiedAt = sequence.indexOf('copied-destination');
    const fsyncedAt = sequence.indexOf('fsynced-destination');
    const healthyAt = sequence.indexOf('healthy');
    assert.ok(
      fsyncedAt > copiedAt && healthyAt > fsyncedAt,
      `EXDEV recovery order must be copy -> destination fsync -> healthy; observed ${sequence.join(' -> ')}`,
    );
  } finally {
    fs.renameSync = originalRenameSync;
    fs.copyFileSync = originalCopyFileSync;
    fs.openSync = originalOpenSync;
    fs.fsyncSync = originalFsyncSync;
    storageEvents.off('health', recordHealth);
  }
});

test('IPC-11 hostile: swallowed directory-fsync failures cannot certify storage recovery', () => {
  const target = path.join(TEST_BASE, 'durability-checkpoint-recovery.json');
  injectAtomicWriteFault(target, 'ENOSPC');

  const originalOpenSync = fs.openSync;
  const originalFsyncSync = fs.fsyncSync;
  const directoryFds = new Set();
  const healthyReceipts = [];
  let directoryFsyncAttempts = 0;
  const recordHealth = (payload) => {
    if (!payload.code) healthyReceipts.push(payload);
  };

  storageEvents.on('health', recordHealth);
  try {
    fs.openSync = (file, flags, ...rest) => {
      const fd = originalOpenSync(file, flags, ...rest);
      if (file === path.dirname(target) && flags === 'r') directoryFds.add(fd);
      return fd;
    };
    fs.fsyncSync = (fd) => {
      if (directoryFds.has(fd)) {
        directoryFsyncAttempts += 1;
        const error = new Error('EIO: injected directory fsync failure');
        error.code = 'EIO';
        throw error;
      }
      return originalFsyncSync(fd);
    };

    atomicWriteSync(target, '{"bestEffortWriteCompleted":true}');

    assert.deepEqual(
      {
        directoryFsyncAttempts,
        dataPersisted: JSON.parse(fs.readFileSync(target, 'utf8')).bestEffortWriteCompleted,
        healthyReceiptCount: healthyReceipts.length,
      },
      { directoryFsyncAttempts: 2, dataPersisted: true, healthyReceiptCount: 0 },
      'the best-effort write may complete, but failed durability checkpoints must not lower the storage warning',
    );
  } finally {
    fs.openSync = originalOpenSync;
    fs.fsyncSync = originalFsyncSync;
    storageEvents.off('health', recordHealth);
    atomicWriteSync(target, '{"durableRetry":true}');
  }
});

test('IPC-9 hostile: failed/cancelled reanalysis cannot inherit a prior validated chip', async () => {
  const { renderCreativeRowChip } = await import(
    pathToFileURL(path.join(ROOT, 'renderer/social/lib.js')).href
  );
  const cases = [
    { postId: 85, status: 'failed', expectedLabel: 'Failed' },
    { postId: 86, status: 'cancelled', expectedLabel: 'Cancelled' },
  ];

  try {
    const observations = [];
    for (const entry of cases) {
      subscriptions.creativeProgress({
        type: 'success',
        postId: entry.postId,
        status: 'success',
        stage: 'complete',
        finalValidationOk: true,
        qualityStatus: 'validated',
        pipelineValidationOk: true,
        at: '2026-08-09T14:00:00.000Z',
      });

      // A partial receipt for the same successful run may legitimately merge
      // without erasing terminal quality already established by that run.
      subscriptions.creativeProgress({
        type: 'success',
        postId: entry.postId,
        status: 'success',
        stage: 'persisting',
        at: '2026-08-09T14:00:01.000Z',
      });
      const partialSuccess = state.creativeByPostId[entry.postId];

      // A terminal receipt for a new reanalysis is different: absent quality
      // fields cannot mean "reuse the old run's validated result."
      subscriptions.creativeProgress({
        type: entry.status,
        postId: entry.postId,
        status: entry.status,
        stage: null,
        at: '2026-08-09T14:01:00.000Z',
      });
      const reanalysisTerminal = state.creativeByPostId[entry.postId];
      observations.push({
        status: entry.status,
        partialQuality: partialSuccess.qualityStatus,
        partialChip: renderCreativeRowChip(partialSuccess),
        terminalChip: renderCreativeRowChip(reanalysisTerminal),
      });
    }

    assert.deepEqual(
      observations,
      cases.map((entry) => ({
        status: entry.status,
        partialQuality: 'validated',
        partialChip: '<span class="chip success sm" title="Creative analysis validated">Analyzed</span>',
        terminalChip: `<span class="chip ${entry.status === 'failed' ? 'error' : 'muted'} sm" title="Creative analysis ${entry.status}">${entry.expectedLabel}</span>`,
      })),
      'same-success partials may merge, but failed/cancelled reanalysis must render their own terminal state',
    );
  } finally {
    for (const entry of cases) delete state.creativeByPostId[entry.postId];
  }
});

test('IPC-11 hostile: multiple active fault scopes clear only after the final scope recovers', () => {
  const scopeADir = path.join(TEST_BASE, 'multi-fault-device-a');
  const scopeBDir = path.join(TEST_BASE, 'multi-fault-device-b');
  fs.mkdirSync(scopeADir, { recursive: true });
  fs.mkdirSync(scopeBDir, { recursive: true });
  const scopeATarget = path.join(scopeADir, 'state.json');
  const scopeBTarget = path.join(scopeBDir, 'state.json');
  const originalStatSync = fs.statSync;
  const receipts = [];
  const recordHealth = (payload) => receipts.push(payload);

  storageEvents.on('health', recordHealth);
  fs.statSync = (file, ...args) => {
    const stat = originalStatSync(file, ...args);
    const resolved = path.resolve(String(file));
    const fakeDev = resolved === scopeADir ? 301 : resolved === scopeBDir ? 302 : null;
    if (fakeDev === null) return stat;
    return new Proxy(stat, {
      get(target, property) {
        if (property === 'dev') return typeof target.dev === 'bigint' ? BigInt(fakeDev) : fakeDev;
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };

  try {
    injectAtomicWriteFault(scopeATarget, 'ENOSPC');
    injectAtomicWriteFault(scopeBTarget, 'ENOSPC');

    atomicWriteSync(scopeATarget, '{"scopeARecovered":true}');
    const afterFirstRecovery = {
      clearCount: receipts.filter((payload) => !payload.code).length,
      lastReceipt: receipts.at(-1)?.file === scopeBTarget ? 'scope-b-fault' : receipts.at(-1)?.code,
    };

    atomicWriteSync(scopeBTarget, '{"scopeBRecovered":true}');
    assert.deepEqual(
      {
        afterFirstRecovery,
        finalClearCount: receipts.filter((payload) => !payload.code).length,
        finalReceiptCode: receipts.at(-1)?.code,
      },
      {
        afterFirstRecovery: { clearCount: 0, lastReceipt: 'scope-b-fault' },
        finalClearCount: 1,
        finalReceiptCode: null,
      },
      'recovering one scope must preserve the remaining fault; the sole clear follows final-scope recovery',
    );
  } finally {
    fs.statSync = originalStatSync;
    storageEvents.off('health', recordHealth);
  }
});

test('IPC-11 hostile: nested fault and durable recovery during clear delivery emits clear-fault-clear', () => {
  const outerTarget = path.join(TEST_BASE, 'nested-clear-outer.json');
  const nestedTarget = path.join(TEST_BASE, 'nested-clear-inner.json');
  injectAtomicWriteFault(outerTarget, 'ENOSPC');

  const receipts = [];
  let injectedNestedCycle = false;
  const injectNestedCycle = (payload) => {
    if (payload.code || injectedNestedCycle) return;
    injectedNestedCycle = true;
    injectAtomicWriteFault(nestedTarget, 'ENOSPC');
    atomicWriteSync(nestedTarget, '{"nestedRecovery":true}');
  };
  const recordHealth = (payload) => receipts.push(payload.code || null);

  storageEvents.on('health', injectNestedCycle);
  storageEvents.on('health', recordHealth);
  try {
    atomicWriteSync(outerTarget, '{"outerRecovery":true}');

    assert.deepEqual(
      receipts,
      [null, 'ENOSPC', null],
      'a nested durable recovery must finish clear -> fault -> clear during the outer delivery; no later write may be required',
    );
  } finally {
    storageEvents.off('health', injectNestedCycle);
    storageEvents.off('health', recordHealth);
  }
});

test('IPC-9 hostile: a warning during a running stage preserves progress but clears terminal quality', () => {
  const postId = 87;

  try {
    subscriptions.creativeProgress({
      type: 'success',
      postId,
      status: 'success',
      stage: 'complete',
      finalValidationOk: true,
      qualityStatus: 'validated',
      pipelineValidationOk: true,
      at: '2026-08-09T15:00:00.000Z',
    });
    subscriptions.creativeProgress({
      type: 'progress',
      postId,
      status: 'running',
      stage: 'Analyzing frames',
      at: '2026-08-09T15:01:00.000Z',
    });
    subscriptions.creativeProgress({
      type: 'warning',
      postId,
      message: 'One frame could not be decoded.',
      at: '2026-08-09T15:01:01.000Z',
    });

    assert.deepEqual(
      {
        status: state.creativeByPostId[postId].status,
        stage: state.creativeByPostId[postId].stage,
        finalValidationOk: state.creativeByPostId[postId].finalValidationOk,
        qualityStatus: state.creativeByPostId[postId].qualityStatus,
        pipelineValidationOk: state.creativeByPostId[postId].pipelineValidationOk,
      },
      {
        status: 'running',
        stage: 'Analyzing frames',
        finalValidationOk: false,
        qualityStatus: null,
        pipelineValidationOk: null,
      },
      'a warning is diagnostic progress, not a replacement status or stage, and cannot restore prior terminal quality',
    );
  } finally {
    delete state.creativeByPostId[postId];
  }
});

test('IPC-11 hostile: transient stat failure scope recovers on a later durable same-directory write', () => {
  const dir = path.join(TEST_BASE, 'transient-stat-scope');
  const target = path.join(dir, 'state.json');
  fs.mkdirSync(dir, { recursive: true });

  const originalStatSync = fs.statSync;
  const receipts = [];
  const recordHealth = (payload) => receipts.push(payload);
  const failDirectoryStat = (file, ...args) => {
    if (path.resolve(String(file)) === dir) {
      const error = new Error('EIO: injected transient stat failure');
      error.code = 'EIO';
      throw error;
    }
    return originalStatSync(file, ...args);
  };

  storageEvents.on('health', recordHealth);
  try {
    fs.statSync = failDirectoryStat;
    injectAtomicWriteFault(target, 'ENOSPC');
    fs.statSync = originalStatSync;

    atomicWriteSync(target, '{"sameDirectoryRecovery":true}');

    assert.equal(
      receipts.filter((payload) => !payload.code).length,
      1,
      'an ENOSPC recorded under fallback directory scope must clear after stat recovers and that directory writes durably',
    );
  } finally {
    fs.statSync = failDirectoryStat;
    atomicWriteSync(target, '{"cleanupWithOriginalFallbackScope":true}');
    fs.statSync = originalStatSync;
    storageEvents.off('health', recordHealth);
  }
});

test('IPC-11 portability: unsupported directory fsync is best-effort, but EIO cannot certify recovery', () => {
  const observations = {};

  for (const code of ['EINVAL', 'ENOTSUP', 'EIO']) {
    const dir = path.join(TEST_BASE, `directory-fsync-${code.toLowerCase()}`);
    const target = path.join(dir, 'state.json');
    fs.mkdirSync(dir, { recursive: true });
    const receipts = [];
    const recordHealth = (payload) => receipts.push(payload);
    const originalOpenSync = fs.openSync;
    const originalFsyncSync = fs.fsyncSync;
    const directoryFds = new Set();

    storageEvents.on('health', recordHealth);
    try {
      injectAtomicWriteFault(target, 'ENOSPC');
      fs.openSync = (file, flags, ...args) => {
        const fd = originalOpenSync(file, flags, ...args);
        if (file === dir && flags === 'r') directoryFds.add(fd);
        return fd;
      };
      fs.fsyncSync = (fd) => {
        if (directoryFds.has(fd)) {
          const error = new Error(`${code}: injected directory fsync result`);
          error.code = code;
          throw error;
        }
        return originalFsyncSync(fd);
      };

      atomicWriteSync(target, `{"directoryFsync":"${code}"}`);
      observations[code] = receipts.filter((payload) => !payload.code).length;
    } finally {
      fs.openSync = originalOpenSync;
      fs.fsyncSync = originalFsyncSync;
      atomicWriteSync(target, '{"durableCleanup":true}');
      storageEvents.off('health', recordHealth);
    }
  }

  assert.deepEqual(
    observations,
    { EINVAL: 1, ENOTSUP: 1, EIO: 0 },
    'explicit unsupported directory-fsync errors may remain best-effort; an actual I/O failure must remain uncertified',
  );
});

test('IPC-11 portability: Windows directory-fsync EACCES is unsupported only for directories', () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const observations = {};

  const runCase = ({ label, platform, copiedFileFsync }) => {
    const dir = path.join(TEST_BASE, `windows-directory-fsync-${label}`);
    const target = path.join(dir, 'state.json');
    fs.mkdirSync(dir, { recursive: true });
    const receipts = [];
    const recordHealth = (payload) => receipts.push(payload);
    const originalRenameSync = fs.renameSync;
    const originalOpenSync = fs.openSync;
    const originalFsyncSync = fs.fsyncSync;
    const directoryFds = new Set();
    const copiedFileFds = new Set();

    storageEvents.on('health', recordHealth);
    try {
      injectAtomicWriteFault(target, 'ENOSPC');
      Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: platform });
      if (copiedFileFsync) {
        fs.renameSync = (source, destination) => {
          if (destination === target) {
            const error = new Error('EXDEV: injected cross-device rename');
            error.code = 'EXDEV';
            throw error;
          }
          return originalRenameSync(source, destination);
        };
      }
      fs.openSync = (file, flags, ...args) => {
        const fd = originalOpenSync(file, flags, ...args);
        if (file === dir && flags === 'r') directoryFds.add(fd);
        if (copiedFileFsync && file === target && flags === 'r') copiedFileFds.add(fd);
        return fd;
      };
      fs.fsyncSync = (fd) => {
        if ((!copiedFileFsync && directoryFds.has(fd)) || copiedFileFds.has(fd)) {
          const error = new Error('EACCES: injected fsync result');
          error.code = 'EACCES';
          throw error;
        }
        return originalFsyncSync(fd);
      };

      atomicWriteSync(target, `{"platform":"${platform}","copiedFileFsync":${copiedFileFsync}}`);
      observations[label] = receipts.filter((payload) => !payload.code).length;
    } finally {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      fs.renameSync = originalRenameSync;
      fs.openSync = originalOpenSync;
      fs.fsyncSync = originalFsyncSync;
      storageEvents.off('health', recordHealth);
      atomicWriteSync(target, '{"durableCleanup":true}');
    }
  };

  runCase({ label: 'windowsDirectory', platform: 'win32', copiedFileFsync: false });
  runCase({ label: 'darwinDirectory', platform: 'darwin', copiedFileFsync: false });
  runCase({ label: 'windowsCopiedFile', platform: 'win32', copiedFileFsync: true });

  assert.deepEqual(
    observations,
    { windowsDirectory: 1, darwinDirectory: 0, windowsCopiedFile: 0 },
    'Windows directory-fsync EACCES must clear exactly once, without certifying non-Windows or copied-file EACCES',
  );
});

test('IPC-9 hostile: warning receipts cannot smuggle terminal quality into a running stage', () => {
  const postId = 88;

  try {
    subscriptions.creativeProgress({
      type: 'progress',
      postId,
      status: 'running',
      stage: 'Analyzing frames',
      at: '2026-08-09T16:00:00.000Z',
    });
    subscriptions.creativeProgress({
      type: 'warning',
      postId,
      status: 'running',
      finalValidationOk: true,
      qualityStatus: 'validated',
      pipelineValidationOk: true,
      at: '2026-08-09T16:00:01.000Z',
    });

    const afterContradictoryWarning = {
      status: state.creativeByPostId[postId].status,
      stage: state.creativeByPostId[postId].stage,
      finalValidationOk: state.creativeByPostId[postId].finalValidationOk,
      qualityStatus: state.creativeByPostId[postId].qualityStatus,
      pipelineValidationOk: state.creativeByPostId[postId].pipelineValidationOk,
    };

    subscriptions.creativeProgress({
      type: 'success',
      postId,
      status: 'complete',
      stage: 'complete',
      finalValidationOk: true,
      qualityStatus: 'validated',
      pipelineValidationOk: true,
      at: '2026-08-09T16:01:00.000Z',
    });

    assert.deepEqual(
      {
        afterContradictoryWarning,
        afterRecognizedSuccess: {
          status: state.creativeByPostId[postId].status,
          stage: state.creativeByPostId[postId].stage,
          finalValidationOk: state.creativeByPostId[postId].finalValidationOk,
          qualityStatus: state.creativeByPostId[postId].qualityStatus,
          pipelineValidationOk: state.creativeByPostId[postId].pipelineValidationOk,
        },
      },
      {
        afterContradictoryWarning: {
          status: 'running',
          stage: 'Analyzing frames',
          finalValidationOk: false,
          qualityStatus: null,
          pipelineValidationOk: null,
        },
        afterRecognizedSuccess: {
          status: 'complete',
          stage: 'complete',
          finalValidationOk: true,
          qualityStatus: 'validated',
          pipelineValidationOk: true,
        },
      },
      'only a recognized success/ok/complete receipt may establish terminal creative quality',
    );
  } finally {
    delete state.creativeByPostId[postId];
  }
});

test('IPC-11 hostile: only an explicit write-ok receipt clears an active storage warning', () => {
  const fault = {
    code: 'ENOSPC',
    file: path.join(TEST_BASE, 'malformed-recovery-receipts.json'),
    op: 'write-temp',
  };
  const malformedRecoveries = [
    {},
    { file: fault.file },
    { code: '', op: 'write-ok' },
    { code: false, op: 'write-ok' },
    { code: null },
    { code: null, op: 'read-ok' },
  ];

  try {
    const malformedObservations = malformedRecoveries.map((receipt) => {
      subscriptions.storageHealth(fault);
      const activeWarning = state.storageHealthWarning;
      subscriptions.storageHealth(receipt);
      return {
        receipt,
        faultWasVisible: typeof activeWarning === 'string' && activeWarning.includes('ENOSPC'),
        warningUnchanged: state.storageHealthWarning === activeWarning,
      };
    });

    subscriptions.storageHealth(fault);
    subscriptions.storageHealth({ code: null, file: fault.file, op: 'write-ok' });

    assert.deepEqual(
      {
        malformedObservations,
        genuineRecoveryWarning: state.storageHealthWarning,
      },
      {
        malformedObservations: malformedRecoveries.map((receipt) => ({
          receipt,
          faultWasVisible: true,
          warningUnchanged: true,
        })),
        genuineRecoveryWarning: null,
      },
      'malformed or ambiguous health payloads must fail closed; only code:null with op:write-ok clears the warning',
    );
  } finally {
    state.storageHealthWarning = null;
  }
});

test('IPC-11 hostile: short writes persist every byte before recovery can clear', () => {
  const originalWriteSync = fs.writeSync;

  const runRecovery = ({ label, payload, zeroAfterFirst = false }) => {
    const target = path.join(TEST_BASE, `short-write-${label}.bin`);
    injectAtomicWriteFault(target, 'ENOSPC');

    const receipts = [];
    const recordHealth = (receipt) => receipts.push(receipt);
    let calls = 0;
    let thrown = null;
    storageEvents.on('health', recordHealth);

    try {
      fs.writeSync = (fd, chunk, ...args) => {
        calls += 1;
        if (zeroAfterFirst && calls > 1) return 0;

        if (typeof chunk === 'string') {
          const position = typeof args[0] === 'number' || args[0] === null ? args[0] : null;
          const encoding = typeof args[1] === 'string'
            ? args[1]
            : (typeof args[0] === 'string' ? args[0] : 'utf8');
          const bytes = Buffer.from(chunk, encoding);
          const length = Math.min(3, bytes.length);
          return originalWriteSync(fd, bytes, 0, length, position);
        }

        const offset = Number.isInteger(args[0]) ? args[0] : 0;
        const requested = Number.isInteger(args[1]) ? args[1] : chunk.length - offset;
        const position = args.length >= 3 ? args[2] : null;
        return originalWriteSync(fd, chunk, offset, Math.min(3, requested), position);
      };

      try {
        atomicWriteSync(target, payload);
      } catch (error) {
        thrown = error;
      }
    } finally {
      fs.writeSync = originalWriteSync;
      storageEvents.off('health', recordHealth);
    }

    const expected = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
    const persisted = fs.existsSync(target) ? fs.readFileSync(target) : null;
    const observation = {
      madeMultipleCalls: calls > 1,
      persistedEveryByte: persisted !== null && persisted.equals(expected),
      failed: thrown !== null,
      clearCount: receipts.filter((receipt) => receipt.code === null && receipt.op === 'write-ok').length,
    };

    // A fail-closed zero-progress result intentionally leaves the tracked
    // fault active; retire it outside the observation and without a listener.
    if (thrown) atomicWriteSync(target, expected);
    return observation;
  };

  const unicodeString = 'receipt: café ☕️ — all bytes';
  const binaryBuffer = Buffer.from([0x00, 0xff, 0x41, 0xc3, 0xa9, 0xf0, 0x9f, 0x8c, 0x9f]);

  assert.deepEqual(
    {
      unicodeString: runRecovery({ label: 'unicode-string', payload: unicodeString }),
      binaryBuffer: runRecovery({ label: 'binary-buffer', payload: binaryBuffer }),
      zeroProgress: runRecovery({
        label: 'zero-progress',
        payload: Buffer.from('short then stop', 'utf8'),
        zeroAfterFirst: true,
      }),
    },
    {
      unicodeString: {
        madeMultipleCalls: true,
        persistedEveryByte: true,
        failed: false,
        clearCount: 1,
      },
      binaryBuffer: {
        madeMultipleCalls: true,
        persistedEveryByte: true,
        failed: false,
        clearCount: 1,
      },
      zeroProgress: {
        madeMultipleCalls: true,
        persistedEveryByte: false,
        failed: true,
        clearCount: 0,
      },
    },
    'short writes must loop by byte until complete; zero progress must fail without a write-ok clear',
  );
});
