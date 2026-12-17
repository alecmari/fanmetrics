'use strict';

// U5 — runner decoupling: the injected event sink.
//
// electron/scraper-runner.js and electron/comments-runner.js no longer take a
// positional `mainWindow` BrowserWindow. They take an injected
//
//     emit(channel, payload) => void
//
// sink, and call sites build it with `makeWindowEmitter(win)`.
//
// These tests are adversarial about the two ways that refactor can go wrong:
//
//   1. SILENT EVENT LOSS — a call site that stops passing the sink (or still
//      passes a BrowserWindow positionally) must not degrade into a no-op.
//      Covered by the "threading" and "rejects a window" tests: drop the sink
//      at scraper-runner.js's comments-chase call site and the COMMENTS.PROGRESS
//      assertion goes red; hand any runner a window object and it throws
//      E_RUNNER_SINK instead of silently swallowing every event.
//
//   2. NULL/DESTROYED-WINDOW REGRESSION — the old guard was
//      `if (mainWindow && !mainWindow.isDestroyed())`, re-evaluated on every
//      send. The sink must keep that guard AT SEND TIME, not hoist it to
//      construction time (a window destroyed mid-scrape must stop receiving).
//
// Nothing here greps source text: every assertion is driven through the real
// runner entry points with the underlying scrapers stubbed.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Module = require('module');

// The comments chase is gated by the internal tier; the legacy escape hatch is
// what the offline suite uses (npm test sets it too — set it here as well so
// this file also passes when run on its own).
process.env.ALLOW_LEGACY_COLLECTION = '1';

// ---- Electron shim ----------------------------------------------------------
const origResolve = Module._resolveFilename;
const origLoad = Module._load;

const electronStub = {
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows() { return []; } },
};

function installElectronStub() {
  Module._resolveFilename = function patched(request, parent, ...rest) {
    if (request === 'electron') return request;
    return origResolve.call(this, request, parent, ...rest);
  };
  Module._load = function patched(request, parent, ...rest) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, ...rest);
  };
}
function uninstallElectronStub() {
  Module._resolveFilename = origResolve;
  Module._load = origLoad;
}

// ---- require.cache stubs ----------------------------------------------------
function stubModule(relPath, exports) {
  const resolved = require.resolve(path.join('..', relPath));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  return exports;
}

const savedComments = [];

function stubStore() {
  return stubModule('electron/store', {
    isTombstoned: () => false,
    loadSettings: () => ({}),
    loadAccounts: () => ({
      accounts: [{
        id: 'acct1',
        name: 'Sink Test Artist',
        platforms: {
          instagram: { enabled: true, username: 'handle_a' },
          tiktok: { enabled: true, username: 'tt_handle' },
          bluesky: { enabled: true, username: 'bsky.handle' },
        },
      }],
    }),
    getBasePlatform: (p) => String(p || '').replace(/_\d+$/, ''),
    loadLatestData: () => ({}),
    loadCommentData: () => null,
    saveCommentData: async (accountId, platform, result) => {
      savedComments.push({ accountId, platform, result });
    },
    saveAnalyticsData: async () => {},
  });
}

function stubUsageTracker() {
  return stubModule('electron/usage-tracker', {
    COST_ESTIMATES: { instagram: { total: 0 }, tiktok: { total: 0 }, bluesky: { total: 0 } },
    logScrapeRun: () => {},
  });
}

function stubMirror() {
  return stubModule('electron/v2/ingest/scrape-runs-mirror', {
    mirrorInsertRun: () => {},
    mirrorFinishRun: () => {},
    mirrorInsertRawResult: () => {},
    RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
    STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
  });
}

function stubSessionsShared() {
  const resolved = require.resolve(path.join('..', 'electron', 'sessions'));
  const real = require(resolved);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: {
      ...real,
      sharedSessionStoragePath: () => {
        const fake = path.join(os.tmpdir(), 'runner-event-sink-test-marker');
        if (!fs.existsSync(fake)) fs.writeFileSync(fake, '{}');
        return fake;
      },
    },
  };
}

function setScraper(basePlatform, impl) {
  const resolved = require.resolve(path.join('..', 'src', 'scrapers', `${basePlatform}.js`));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true, exports: { scrape: impl },
  };
}

function setCommentScraper(moduleName, impl) {
  const resolved = require.resolve(path.join('..', 'src', 'scrapers', `${moduleName}.js`));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true, exports: { scrapeComments: impl },
  };
}

function minimalResult() {
  return { profile: { username: 'x', followers: 0, verified: false }, recent_posts: [] };
}

// Fresh runner per test so its in-memory coalescing / lock maps start empty.
// The comments-runner is deliberately NOT stubbed here — the whole point is to
// prove scraper-runner threads its sink through into the real comments runner.
function freshRunner() {
  installElectronStub();
  stubStore();
  stubUsageTracker();
  stubMirror();
  stubSessionsShared();
  delete require.cache[require.resolve('../electron/scraper-runner')];
  delete require.cache[require.resolve('../electron/comments-runner')];
  return require('../electron/scraper-runner');
}

function freshCommentsRunner() {
  installElectronStub();
  stubStore();
  stubMirror();
  delete require.cache[require.resolve('../electron/comments-runner')];
  return require('../electron/comments-runner');
}

// A recording sink. Every runner event lands here as {channel, payload}.
function spyEmit() {
  const events = [];
  const emit = (channel, payload) => { events.push({ channel, payload }); };
  emit.events = events;
  emit.channels = () => events.map(e => e.channel);
  emit.on = (channel) => events.filter(e => e.channel === channel);
  return emit;
}

// A BrowserWindow-shaped stand-in: enough surface that the OLD positional code
// would have happily used it, which is exactly why passing it now must throw.
function fakeWindow() {
  const sent = [];
  let destroyed = false;
  return {
    sent,
    isDestroyed: () => destroyed,
    destroy() { destroyed = true; },
    webContents: { send: (channel, payload) => { sent.push({ channel, payload }); } },
  };
}

const { CHANNELS } = require('../electron/ipc-contract');

// ---------------------------------------------------------------------------
// makeWindowEmitter — the call sites' factory
// ---------------------------------------------------------------------------

test('makeWindowEmitter(null) yields no sink at all (the old "no mainWindow" case)', () => {
  const runner = freshRunner();
  assert.equal(runner.makeWindowEmitter(null), null);
  assert.equal(runner.makeWindowEmitter(undefined), null);
  uninstallElectronStub();
});

test('makeWindowEmitter forwards channel and payload to webContents.send untouched', () => {
  const runner = freshRunner();
  const win = fakeWindow();
  const emit = runner.makeWindowEmitter(win);
  const payload = { accountId: 'a', platform: 'instagram', message: 'hi', runId: 'run_1' };

  emit('scrape:progress', payload);

  assert.equal(win.sent.length, 1);
  assert.equal(win.sent[0].channel, 'scrape:progress');
  // Identity, not just deep-equality: the sink must not clone, wrap or reshape
  // the payload on its way to the renderer.
  assert.equal(win.sent[0].payload, payload);
  uninstallElectronStub();
});

test('makeWindowEmitter re-checks isDestroyed on EVERY send, not at construction', () => {
  const runner = freshRunner();
  const win = fakeWindow();
  const emit = runner.makeWindowEmitter(win);

  emit('scrape:progress', { n: 1 });
  assert.equal(win.sent.length, 1, 'a live window receives the event');

  // The window goes away mid-scrape — exactly the case the old inline
  // `if (mainWindow && !mainWindow.isDestroyed())` guard covered.
  win.destroy();
  emit('scrape:progress', { n: 2 });
  emit(CHANNELS.COMMENTS.PROGRESS, { n: 3 });

  assert.equal(win.sent.length, 1, 'no event may be sent to a destroyed window');
  uninstallElectronStub();
});

test('a window that is already destroyed never receives a send', () => {
  const runner = freshRunner();
  const win = fakeWindow();
  win.destroy();
  const emit = runner.makeWindowEmitter(win);
  emit('scrape:progress', { n: 1 });
  assert.equal(win.sent.length, 0);
  uninstallElectronStub();
});

// ---------------------------------------------------------------------------
// No silent event loss: a window in the sink slot is a hard error
// ---------------------------------------------------------------------------

test('every runner rejects a BrowserWindow in the sink slot instead of silently dropping events', async () => {
  const runner = freshRunner();
  const win = fakeWindow();

  const cases = [
    ['runScraper', () => runner.runScraper('acct1', 'instagram', win, { maxPosts: 5 })],
    ['runAllScrapers', () => runner.runAllScrapers('acct1', win)],
    ['runAllAccounts', () => runner.runAllAccounts(win)],
    ['runScheduledScrapes', () => runner.runScheduledScrapes(win)],
  ];

  for (const [name, invoke] of cases) {
    let caught = null;
    try { await invoke(); } catch (e) { caught = e; }
    assert.ok(caught, `${name} must reject when handed a window instead of an emit sink`);
    assert.equal(caught.code, 'E_RUNNER_SINK', `${name} must classify the failure`);
    assert.ok(caught instanceof TypeError, `${name} must throw a TypeError`);
  }

  assert.equal(win.sent.length, 0, 'the rejected calls must not have sent anything');
  uninstallElectronStub();
});

test('comments-runner also rejects a BrowserWindow in the sink slot', async () => {
  const comments = freshCommentsRunner();
  const win = fakeWindow();
  let caught = null;
  try {
    await comments.runCommentsScrape('acct1', 'instagram', win, { parentRunId: null });
  } catch (e) { caught = e; }
  assert.ok(caught);
  assert.equal(caught.code, 'E_RUNNER_SINK');
  uninstallElectronStub();
});

// ---------------------------------------------------------------------------
// Payload fidelity through the real runners
// ---------------------------------------------------------------------------

test('runScraper emits scrape:progress with the same channel and payload shape as before', async () => {
  const runner = freshRunner();
  setScraper('bluesky', async () => minimalResult());
  const emit = spyEmit();

  await runner.runScraper('acct1', 'bluesky', emit, { maxPosts: 5, skipComments: true });

  const progress = emit.on('scrape:progress');
  assert.ok(progress.length >= 3, 'the scrape should have reported progress');
  for (const { payload } of progress) {
    assert.equal(payload.accountId, 'acct1');
    assert.equal(payload.platform, 'bluesky');
    assert.equal(typeof payload.message, 'string');
    assert.ok(/^run_/.test(payload.runId), 'every progress event carries the run id');
  }
  const runIds = new Set(progress.map(p => p.payload.runId));
  assert.equal(runIds.size, 1, 'all events of one scrape share one runId');
  assert.ok(
    progress.some(p => /scrape complete/.test(p.payload.message)),
    'the terminal completion event still reaches the renderer'
  );
  uninstallElectronStub();
});

test('runScraper with a null sink is a silent no-op and never throws', async () => {
  const runner = freshRunner();
  setScraper('bluesky', async () => minimalResult());
  const result = await runner.runScraper('acct1', 'bluesky', null, { maxPosts: 5, skipComments: true });
  assert.ok(result, 'the scrape still runs and returns its normalized result');
  uninstallElectronStub();
});

test('runAllScrapers reports a per-platform failure on scrape:progress with error:true', async () => {
  const runner = freshRunner();
  setScraper('instagram', async () => { throw new Error('boom-ig'); });
  setScraper('tiktok', async () => { throw new Error('boom-tt'); });
  setScraper('bluesky', async () => { throw new Error('boom-bs'); });
  const emit = spyEmit();

  const out = await runner.runAllScrapers('acct1', emit);

  const errs = emit.on('scrape:progress').filter(e => e.payload.error === true);
  assert.ok(errs.length >= 1, 'the bulk run must surface platform errors to the renderer');
  for (const { payload } of errs) {
    assert.equal(payload.accountId, 'acct1');
    assert.equal(payload.error, true);
    assert.ok(/^ERROR: /.test(payload.message), 'the ERROR: prefix is renderer-observable');
    assert.ok(/^run_/.test(payload.runId));
  }
  assert.ok(Object.keys(out.errors).length >= 1);
  uninstallElectronStub();
});

// ---------------------------------------------------------------------------
// The sink is THREADED, not re-derived: scraper-runner -> comments-runner
// ---------------------------------------------------------------------------

test('scraper-runner threads its sink into the comments chase (no dropped sink at the internal call site)', async () => {
  const runner = freshRunner();
  savedComments.length = 0;

  setScraper('instagram', async () => minimalResult());
  setCommentScraper('instagram-comments', async (cfg, sendProgress) => {
    // A real comment scraper reports progress through the callback the runner
    // hands it. If scraper-runner stopped passing its sink down, this progress
    // would vanish before it reached the renderer.
    sendProgress('Fetching comments 7/20', { step: { phase: 'comments', current: 7, total: 20 } });
    return {
      platform: 'instagram', username: 'handle_a', postCount: 0,
      totalComments: 0, posts: [], scraped_at: new Date().toISOString(),
    };
  });

  const emit = spyEmit();
  await runner.runScraper('acct1', 'instagram', emit, { maxPosts: 5 });

  const commentEvents = emit.on(CHANNELS.COMMENTS.PROGRESS);
  assert.ok(
    commentEvents.length >= 1,
    'comment-progress must reach the renderer — the sink has to be threaded into runCommentsScrape'
  );
  assert.equal(commentEvents[0].payload.accountId, 'acct1');
  assert.equal(commentEvents[0].payload.platform, 'instagram');
  assert.equal(commentEvents[0].payload.message, 'Fetching comments 7/20');

  // The comments run also emits the unified scrape:progress stamped with ITS
  // OWN run id (not the parent post run's) — the Scrapers row keys off that.
  const stepped = emit.on('scrape:progress').filter(e => e.payload.step);
  assert.ok(stepped.length >= 1, 'the structured comments step must survive the sink');
  assert.deepEqual(stepped[0].payload.step, { phase: 'comments', current: 7, total: 20 });
  assert.ok(/^run_/.test(stepped[0].payload.runId));

  assert.equal(savedComments.length, 1, 'the comments run completed and persisted');
  uninstallElectronStub();
});

test('comments-runner emits COMMENTS.PROGRESS immediately followed by scrape:progress', async () => {
  const comments = freshCommentsRunner();
  savedComments.length = 0;

  setCommentScraper('tiktok-comments', async (cfg, sendProgress) => {
    sendProgress('one');
    return {
      platform: 'tiktok', username: 'tt_handle', postCount: 0,
      totalComments: 0, posts: [], scraped_at: new Date().toISOString(),
    };
  });

  const emit = spyEmit();
  await comments.runCommentsScrape('acct1', 'tiktok', emit, { parentRunId: null });

  const idx = emit.events.findIndex(e => e.channel === CHANNELS.COMMENTS.PROGRESS);
  assert.ok(idx >= 0, 'the legacy comments channel must still fire');
  assert.equal(emit.events[idx].payload.message, 'one');
  assert.deepEqual(
    emit.events[idx].payload,
    { accountId: 'acct1', platform: 'tiktok', message: 'one' },
    'legacy comments payload shape is unchanged'
  );
  // Send ORDER is part of the contract: legacy channel first, unified second.
  assert.equal(emit.events[idx + 1].channel, 'scrape:progress');
  assert.equal(emit.events[idx + 1].payload.message, 'one');
  assert.ok(/^run_/.test(emit.events[idx + 1].payload.runId));
  uninstallElectronStub();
});

test('comments-runner with a null sink still completes the run', async () => {
  const comments = freshCommentsRunner();
  savedComments.length = 0;
  setCommentScraper('tiktok-comments', async (cfg, sendProgress) => {
    sendProgress('one');
    return {
      platform: 'tiktok', username: 'tt_handle', postCount: 0,
      totalComments: 0, posts: [], scraped_at: new Date().toISOString(),
    };
  });
  const result = await comments.runCommentsScrape('acct1', 'tiktok', null, { parentRunId: null });
  assert.ok(result);
  assert.equal(savedComments.length, 1);
  uninstallElectronStub();
});

// ---------------------------------------------------------------------------
// End-to-end through a window: sink built by a call site behaves like the old
// positional mainWindow did, byte for byte.
// ---------------------------------------------------------------------------

test('a window-backed sink delivers exactly the events the old mainWindow path delivered', async () => {
  const runner = freshRunner();
  setScraper('bluesky', async () => minimalResult());
  const win = fakeWindow();

  await runner.runScraper('acct1', 'bluesky', runner.makeWindowEmitter(win), {
    maxPosts: 5, skipComments: true,
  });

  assert.ok(win.sent.length >= 3);
  for (const { channel, payload } of win.sent) {
    assert.equal(channel, 'scrape:progress');
    assert.equal(payload.accountId, 'acct1');
    assert.equal(payload.platform, 'bluesky');
    assert.ok(/^run_/.test(payload.runId));
  }
  uninstallElectronStub();
});

test('a window destroyed mid-scrape stops receiving events without failing the scrape', async () => {
  const runner = freshRunner();
  const win = fakeWindow();
  setScraper('bluesky', async () => {
    // The renderer window closes while the scraper is still working.
    win.destroy();
    return minimalResult();
  });

  const before = () => win.sent.length;
  const result = await runner.runScraper('acct1', 'bluesky', runner.makeWindowEmitter(win), {
    maxPosts: 5, skipComments: true,
  });

  assert.ok(result, 'the scrape completes even though its window went away');
  assert.ok(before() >= 1, 'events sent before the window closed still landed');
  assert.ok(
    !win.sent.some(e => /scrape complete/.test(e.payload.message)),
    'events after the window closed must be dropped, not thrown'
  );
  uninstallElectronStub();
});

// ---------------------------------------------------------------------------
// U5 round-1 F2 — PAIR ATOMICITY.
//
// comments-runner's progress event is an ordered PAIR of channels. At the input
// SHA `fc28863e` the destroyed-window guard was evaluated ONCE per progress
// event and both sends then went to the captured window:
//
//     const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
//     if (!win) return;
//     win.webContents.send(CHANNELS.COMMENTS.PROGRESS, …);
//     win.webContents.send('scrape:progress', …);
//
// The renderer therefore saw both halves of a progress event or neither. A sink
// that re-checks the window per send tears that pair: a window destroyed
// between the two sends delivers the legacy channel and silently drops the
// unified one, so the Scrapers row's live status freezes on the previous step
// while the legacy listener advances. These tests pin the check-once semantics.
//
// Adversarial property: drop the `_snapshotEmit` call from sendProgress (i.e.
// go back to calling the raw per-send sink twice) and the first test goes red
// with only the legacy channel delivered.
// ---------------------------------------------------------------------------

// A window that the renderer tears down BETWEEN the two sends of one logical
// progress event — the exact interleaving the per-send guard could not survive.
function windowDestroyedMidPair() {
  const win = fakeWindow();
  const passThrough = win.webContents.send;
  let sends = 0;
  win.webContents.send = (channel, payload) => {
    passThrough(channel, payload);
    if (++sends === 1) win.destroy();
  };
  return win;
}

test('comments-runner: a window destroyed BETWEEN the progress pair still delivers both halves', async () => {
  const runner = freshRunner();
  const comments = require('../electron/comments-runner');
  savedComments.length = 0;

  setCommentScraper('tiktok-comments', async (cfg, sendProgress) => {
    sendProgress('one');
    return {
      platform: 'tiktok', username: 'tt_handle', postCount: 0,
      totalComments: 0, posts: [], scraped_at: new Date().toISOString(),
    };
  });

  const win = windowDestroyedMidPair();
  await comments.runCommentsScrape('acct1', 'tiktok', runner.makeWindowEmitter(win), {
    parentRunId: null,
  });

  assert.deepEqual(
    win.sent.map(e => e.channel),
    [CHANNELS.COMMENTS.PROGRESS, 'scrape:progress'],
    'the progress pair is atomic: a mid-pair destroy must not drop scrape:progress ' +
    'while COMMENTS.PROGRESS lands (fc28863e evaluated the guard once per event)'
  );
  assert.equal(win.sent[0].payload.message, win.sent[1].payload.message,
    'both halves describe the SAME progress event');
  uninstallElectronStub();
});

test('comments-runner: a window destroyed BEFORE a progress event gets neither half', async () => {
  const runner = freshRunner();
  const comments = require('../electron/comments-runner');
  savedComments.length = 0;

  const win = fakeWindow();
  win.destroy();

  setCommentScraper('tiktok-comments', async (cfg, sendProgress) => {
    sendProgress('one');
    return {
      platform: 'tiktok', username: 'tt_handle', postCount: 0,
      totalComments: 0, posts: [], scraped_at: new Date().toISOString(),
    };
  });

  const result = await comments.runCommentsScrape('acct1', 'tiktok', runner.makeWindowEmitter(win), {
    parentRunId: null,
  });

  assert.ok(result, 'the run still completes with no window');
  assert.deepEqual(win.sent, [], 'neither half of the pair may reach a destroyed window');
  uninstallElectronStub();
});

test('makeWindowEmitter().snapshot() freezes the guard for one logical event, and only that event', () => {
  const runner = freshRunner();
  const win = fakeWindow();
  const emit = runner.makeWindowEmitter(win);

  // Frozen while live: a destroy landing inside the pair cannot split it.
  const pair = emit.snapshot();
  pair(CHANNELS.COMMENTS.PROGRESS, { n: 1 });
  win.destroy();
  pair('scrape:progress', { n: 1 });
  assert.equal(win.sent.length, 2, 'the frozen decision applies to the whole pair');

  // The NEXT event re-evaluates from scratch — the freeze is per event, not
  // per sink, so a destroyed window stops receiving as soon as the next
  // progress event begins.
  const nextPair = emit.snapshot();
  nextPair(CHANNELS.COMMENTS.PROGRESS, { n: 2 });
  nextPair('scrape:progress', { n: 2 });
  assert.equal(win.sent.length, 2, 'a later event re-checks and stops sending');

  // The un-snapshotted sink keeps its per-send guard for the single-send sites.
  emit('scrape:progress', { n: 3 });
  assert.equal(win.sent.length, 2);
  uninstallElectronStub();
});

test('a plain function sink (no snapshot) is used unchanged by the pair call site', async () => {
  const comments = freshCommentsRunner();
  savedComments.length = 0;
  setCommentScraper('tiktok-comments', async (cfg, sendProgress) => {
    sendProgress('one');
    return {
      platform: 'tiktok', username: 'tt_handle', postCount: 0,
      totalComments: 0, posts: [], scraped_at: new Date().toISOString(),
    };
  });

  const emit = spyEmit();
  await comments.runCommentsScrape('acct1', 'tiktok', emit, { parentRunId: null });

  const idx = emit.events.findIndex(e => e.channel === CHANNELS.COMMENTS.PROGRESS);
  assert.ok(idx >= 0);
  assert.equal(emit.events[idx + 1].channel, 'scrape:progress',
    'a sink with no guard to freeze still receives the ordered pair');
  uninstallElectronStub();
});
