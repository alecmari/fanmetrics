'use strict';

// PERF-152 — main-process hardening. Three of the four fixes are behaviours of
// electron/main.js, so they share one module load and one electron stub:
//
//   (1) the auto-scrape scheduler is not armed at all when collection is
//       disabled, and IS armed under the SA_ENABLE_COLLECTION=1 test override;
//   (3) renderer-crash recovery recreates the main window, bounded to three
//       recreations per five minutes, and never branches on details.reason;
//   (4) the ST-13 comment-id reconcile records a durable completion marker,
//       is skipped when the marker matches, and re-runs when the version bumps.
//
// Loading main.js in plain Node follows tests/main-window-open.test.js: stub
// `electron`, `electron-log` and `electron-updater` at require time and make
// app.whenReady() a thenable that never fires, so the boot sequence does not
// run. Everything else is picked up normally.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// A real, disposable userData directory: main.js computes both
// scheduler-state.json and boot-pass-state.json from app.getPath('userData') at
// module load, so the stub has to hand back a writable path.
const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'perf152-userdata-'));

const logLines = [];
const errorBoxes = [];
/** Windows handed out by the BrowserWindow stub, oldest first. */
const createdWindows = [];

class FakeWebContents {
  constructor() { this._handlers = new Map(); }
  once(evt, fn) { this._handlers.set(evt, fn); }
  on(evt, fn) { this._handlers.set(evt, fn); }
  setWindowOpenHandler() {}
}

class FakeBrowserWindow {
  constructor() {
    this.webContents = new FakeWebContents();
    this.destroyed = false;
    this.loadedFile = null;
    this.title = null;
    createdWindows.push(this);
  }
  loadFile(f) { this.loadedFile = f; }
  setTitle(t) { this.title = t; }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; }
  static getAllWindows() { return createdWindows.filter(w => !w.destroyed); }
  static fromWebContents() { return null; }
}

const originalLoad = Module._load;
Module._load = function stubLoader(request, ...rest) {
  if (request === 'electron') {
    return {
      app: {
        getVersion: () => '0.0.0',
        getPath: () => USER_DATA,
        getName: () => 'fanmetrics',
        isPackaged: false,
        setPath: () => {},
        setName: () => {},
        setAppUserModelId: () => {},
        whenReady: () => ({ then: () => ({ catch: () => {} }) }),
        on: () => {},
        quit: () => {},
        requestSingleInstanceLock: () => true,
      },
      BrowserWindow: FakeBrowserWindow,
      shell: { openExternal: () => {} },
      session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
      ipcMain: { handle: () => {} },
      dialog: {
        showErrorBox: (title, body) => { errorBoxes.push({ title, body }); },
      },
      crashReporter: { start: () => {} },
    };
  }
  if (request === 'electron-log') {
    const push = (level) => (...args) => { logLines.push(`${level} ${args.join(' ')}`); };
    return {
      warn: push('warn'), info: push('info'), error: push('error'), debug: push('debug'),
      transports: { file: { level: 'info' } },
      hooks: [],
    };
  }
  if (request === 'electron-updater') {
    return {
      autoUpdater: {
        on() {},
        checkForUpdates: () => Promise.resolve(),
        setFeedURL() {},
        quitAndInstall() {},
        logger: null,
        autoDownload: false,
        autoInstallOnAppQuit: false,
      },
    };
  }
  return originalLoad.call(this, request, ...rest);
};

let main;
try {
  main = require('../electron/main');
} finally {
  Module._load = originalLoad;
}

function resetLog() { logLines.length = 0; }

// ─────────────────────────────────────────────────────────────────────────────
// (1) Scheduler gate
// ─────────────────────────────────────────────────────────────────────────────
// npm test runs with SA_ENABLE_COLLECTION=1, so each case sets the env
// explicitly and restores it — isCollectionEnabled() reads process.env on every
// call, which is exactly what makes the gate drivable here.

function withCollection(value, fn) {
  const prior = process.env.SA_ENABLE_COLLECTION;
  if (value === undefined) delete process.env.SA_ENABLE_COLLECTION;
  else process.env.SA_ENABLE_COLLECTION = value;
  try { return fn(); } finally {
    if (prior === undefined) delete process.env.SA_ENABLE_COLLECTION;
    else process.env.SA_ENABLE_COLLECTION = prior;
  }
}

test('(1) scheduler is NOT armed when collection is disabled', () => {
  resetLog();
  const armed = withCollection(undefined, () => main._startScheduler());
  assert.equal(armed, false, 'startScheduler must report that no interval was armed');
  const notice = logLines.filter(l => l.includes('[scheduler] not started'));
  assert.equal(notice.length, 1, 'exactly one info line explaining why it did not start');
  assert.match(notice[0], /^info /, 'it is an info line, not a warning or an error');
});

test('(1) a disabled boot never reads settings — the tick that would is not armed', () => {
  // The regression this guards: the interval fired every 60s and the FIRST
  // thing the tick did was load settings off disk, only then discovering
  // collection is off. Proven by the absence of a timer, not by counting reads.
  resetLog();
  withCollection('0', () => {
    assert.equal(main._startScheduler(), false);
  });
  withCollection('', () => {
    assert.equal(main._startScheduler(), false, 'empty string is not the override');
  });
  withCollection('true', () => {
    assert.equal(main._startScheduler(), false, 'only the literal "1" enables collection');
  });
});

test('(1) SA_ENABLE_COLLECTION=1 still starts the scheduler (tests depend on it)', () => {
  resetLog();
  try {
    const armed = withCollection('1', () => main._startScheduler());
    assert.equal(armed, true, 'the env override must still arm the interval');
    assert.equal(
      logLines.filter(l => l.includes('[scheduler] not started')).length, 0,
      'no "not started" line on the override path'
    );
  } finally {
    // Leave no live timer behind or node:test cannot exit.
    main._stopSchedulerForTests();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// (3) Bounded renderer crash recovery
// ─────────────────────────────────────────────────────────────────────────────

test('(3) a renderer crash recreates the main window', () => {
  main._resetRendererRecoveryForTests();
  createdWindows.length = 0;
  const dead = new FakeBrowserWindow();
  main._setMainWindowForTests(dead);

  const recovered = main._recoverMainWindowAfterCrash();
  assert.equal(recovered, true);
  assert.equal(dead.isDestroyed(), true, 'the dead window is destroyed, not leaked');
  assert.equal(createdWindows.length, 2, 'exactly one replacement window was created');
  assert.ok(createdWindows[1].loadedFile, 'the replacement actually loads the renderer');
});

test('(3) recovery is bounded to 3 recreations per 5 minutes, then gives up loudly', () => {
  main._resetRendererRecoveryForTests();
  createdWindows.length = 0;
  errorBoxes.length = 0;
  main._setMainWindowForTests(new FakeBrowserWindow());

  const t0 = Date.now();
  assert.equal(main._recoverMainWindowAfterCrash(t0), true, 'recovery 1 of 3');
  assert.equal(main._recoverMainWindowAfterCrash(t0 + 1000), true, 'recovery 2 of 3');
  assert.equal(main._recoverMainWindowAfterCrash(t0 + 2000), true, 'recovery 3 of 3');
  assert.equal(main._recoverMainWindowAfterCrash(t0 + 3000), false, 'the 4th is refused');

  assert.equal(errorBoxes.length, 1, 'the user is told once, in a native dialog');
  const { title, body } = errorBoxes[0];
  assert.ok(title.length > 0);
  // Plain English: no reason codes, no stack vocabulary, and it says the data
  // is safe — the one thing the user actually wants to know.
  assert.match(body, /data is safe/i);
  assert.doesNotMatch(`${title} ${body}`, /render-process-gone|oom|webContents|crashed\b/i);

  // Still refused, and NOT a second dialog: a crash loop must not become a
  // dialog loop.
  assert.equal(main._recoverMainWindowAfterCrash(t0 + 4000), false);
  assert.equal(errorBoxes.length, 1, 'the give-up dialog is shown exactly once');
});

test('(3) the 5-minute window slides — recovery resumes after the burst ages out', () => {
  main._resetRendererRecoveryForTests();
  main._setMainWindowForTests(new FakeBrowserWindow());
  const t0 = Date.now();
  main._recoverMainWindowAfterCrash(t0);
  main._recoverMainWindowAfterCrash(t0 + 1000);
  main._recoverMainWindowAfterCrash(t0 + 2000);
  assert.equal(main._recoverMainWindowAfterCrash(t0 + 3000), false, 'bound holds inside the window');

  main._resetRendererRecoveryForTests();
  main._setMainWindowForTests(new FakeBrowserWindow());
  main._recoverMainWindowAfterCrash(t0);
  main._recoverMainWindowAfterCrash(t0 + 1000);
  main._recoverMainWindowAfterCrash(t0 + 2000);
  // Six minutes later the first three have aged out of the sliding window.
  assert.equal(
    main._recoverMainWindowAfterCrash(t0 + 6 * 60 * 1000), true,
    'an isolated crash six minutes later is recoverable again'
  );
});

test('(3) recovery does NOT branch on details.reason (Electron misreports OOM)', () => {
  // Source inspection: Electron reports a memory-killed renderer as 'crashed',
  // so a reason-based branch would skip recovery for the commonest cause. The
  // handler may LOG details.reason; it must not gate recovery on its value.
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const start = src.indexOf("app.on('render-process-gone'");
  const end = src.indexOf("app.on('child-process-gone'");
  assert.ok(start > 0 && end > start, 'both handlers are present in main.js');
  const handler = src.slice(start, end);
  assert.doesNotMatch(handler, /reason\s*===/, 'no equality test on details.reason');
  assert.doesNotMatch(handler, /['"]oom['"]/, "no 'oom' literal to branch on");
  assert.doesNotMatch(handler, /reason\s*!==/, 'no negated equality test on details.reason');

  // And the GPU/utility path stays log-only: no window recreation there.
  const childHandler = src.slice(end, end + 400);
  assert.doesNotMatch(childHandler, /_recoverMainWindowAfterCrash|createWindow\(/);
});

// ─────────────────────────────────────────────────────────────────────────────
// (4) Comment-reconcile completion marker
// ─────────────────────────────────────────────────────────────────────────────

const MARKER_KEY = main._BOOT_PASS_COMMENT_ID_RECONCILE;
const { SYNTHESIZED_ID_RECONCILE_VERSION } = require('../electron/v2/write-models/comments');

function clearMarkerFile() {
  try { fs.rmSync(main._bootPassStatePath, { force: true }); } catch (_) { /* none yet */ }
}

test('(4) an unrun pass is not complete, and completion is durable on disk', () => {
  clearMarkerFile();
  assert.equal(
    main._isBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION), false,
    'no marker file means the pass has not run'
  );

  assert.equal(main._markBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION, { examined: 12 }), true);
  assert.equal(
    main._isBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION), true,
    'the pass is skipped on the next boot'
  );

  // Durable, and readable by anything else that opens it — this is the record a
  // later boot in a fresh process relies on.
  const onDisk = JSON.parse(fs.readFileSync(main._bootPassStatePath, 'utf8'));
  assert.equal(onDisk[MARKER_KEY].version, SYNTHESIZED_ID_RECONCILE_VERSION);
  assert.equal(onDisk[MARKER_KEY].examined, 12);
  assert.ok(Date.parse(onDisk[MARKER_KEY].completedAt) > 0, 'completedAt is a real timestamp');
});

test('(4) bumping the reconcile version invalidates the marker', () => {
  clearMarkerFile();
  main._markBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION);
  assert.equal(main._isBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION + 1), false,
    'a newer algorithm re-runs the pass exactly once');
  assert.equal(main._isBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION - 1), false,
    'the stored value is the version that completed, not a boolean');
});

test('(4) markers are per-pass — one completion does not silence another', () => {
  clearMarkerFile();
  main._markBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION);
  assert.equal(main._isBootPassComplete('some-other-pass', SYNTHESIZED_ID_RECONCILE_VERSION), false);

  main._markBootPassComplete('some-other-pass', 3);
  const state = JSON.parse(fs.readFileSync(main._bootPassStatePath, 'utf8'));
  assert.equal(state[MARKER_KEY].version, SYNTHESIZED_ID_RECONCILE_VERSION,
    'writing a second marker preserves the first');
  assert.equal(state['some-other-pass'].version, 3);
});

test('(4) a corrupt or hostile marker file fails toward RUNNING the pass', () => {
  // The safe direction: an unreadable marker must never be read as "completed",
  // because that would skip a reconciliation that never happened.
  clearMarkerFile();
  fs.writeFileSync(main._bootPassStatePath, '{ not json at all');
  assert.equal(main._isBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION), false);

  fs.writeFileSync(main._bootPassStatePath, '[]');
  assert.equal(main._isBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION), false,
    'a non-object payload is not a marker set');

  fs.writeFileSync(main._bootPassStatePath, JSON.stringify({ [MARKER_KEY]: { version: 'yes' } }));
  assert.equal(main._isBootPassComplete(MARKER_KEY, SYNTHESIZED_ID_RECONCILE_VERSION), false,
    'a non-numeric version is not a match');

  clearMarkerFile();
});

test('(4) the boot call site is marker-gated and the reconcile logic is unchanged', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const at = src.indexOf('reconcileSynthesizedCommentIds');
  assert.ok(at > 0);
  const block = src.slice(at, at + 1400);
  assert.match(block, /isBootPassComplete\(BOOT_PASS_COMMENT_ID_RECONCILE, SYNTHESIZED_ID_RECONCILE_VERSION\)/);
  assert.match(block, /markBootPassComplete\(BOOT_PASS_COMMENT_ID_RECONCILE, SYNTHESIZED_ID_RECONCILE_VERSION/);

  // The pass itself was not touched: it still owns its own idempotence, so a
  // lost marker costs one extra run and never correctness.
  const comments = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'write-models', 'comments.js'), 'utf8'
  );
  assert.match(comments, /WHERE external_comment_id LIKE 'syn:%'/);
  assert.match(comments, /never overwrite distinct content/);
});

test.after(() => {
  main._stopSchedulerForTests();
  try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});
