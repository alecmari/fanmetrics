'use strict';

// PERF-152 (2) — the collection graph must not be parsed on a viewer boot.
//
// electron/ipc-handlers.js used to require ./scraper-runner and ./usage-tracker
// at top of file, and usage-tracker used to require apify-client at top of ITS
// file. Since main.js requires ipc-handlers at boot, every single launch —
// including a viewer launch that can never collect anything (see
// electron/collection-switch.js) — paid to parse and evaluate the whole Apify +
// Playwright scraper graph before showing a window.
//
// Those are now lazy requires INSIDE the functions that use them. This file
// proves it two ways:
//   • by source inspection, that no top-level require of scraper-runner /
//     usage-tracker / apify-client remains in the boot path, and
//   • empirically, that actually loading electron/ipc-handlers.js leaves
//     apify-client and scraper-runner out of Node's module cache.
//
// The second check is the one that cannot be fooled by a require moved to some
// other module that the boot path happens to reach anyway.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ELECTRON_DIR = path.join(__dirname, '..', 'electron');

/** The portion of a file above its first function/handler body — i.e. the code
 *  that runs merely because the module was required. */
function topLevelRequires(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = [];
  for (const line of src.split('\n')) {
    // A top-level require is at column zero: any indentation means it sits
    // inside a function, a block, or a handler — which is exactly the fix.
    const m = /^(?:const|let|var)\s+.*=\s*require\(['"]([^'"]+)['"]\)/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

test('(2) ipc-handlers.js has no top-level require of the collection graph', () => {
  const reqs = topLevelRequires(path.join(ELECTRON_DIR, 'ipc-handlers.js'));
  assert.ok(!reqs.includes('./scraper-runner'),
    'scraper-runner must be required inside the handlers that use it');
  assert.ok(!reqs.includes('./usage-tracker'),
    'usage-tracker had no call site in this file at all and must not be required');
  assert.ok(!reqs.includes('apify-client'));
});

test('(2) usage-tracker.js has no top-level require of apify-client', () => {
  const reqs = topLevelRequires(path.join(ELECTRON_DIR, 'usage-tracker.js'));
  assert.ok(!reqs.includes('apify-client'),
    'the Apify SDK is only needed inside fetchApifyUsage');
});

test('(2) every lazy scraper-runner require sits inside a function body', () => {
  const src = fs.readFileSync(path.join(ELECTRON_DIR, 'ipc-handlers.js'), 'utf8');
  const lines = src.split('\n').filter(l => /require\(['"]\.\/scraper-runner['"]\)/.test(l));
  assert.ok(lines.length >= 4,
    `expected the four call sites to require it lazily, found ${lines.length}`);
  for (const line of lines) {
    assert.match(line, /^\s+/, `a lazy require must be indented (inside a body): ${line.trim()}`);
  }
});

test('(2) usage-tracker still exports fetchApifyUsage and the Apify call is unchanged', async () => {
  // Behaviour when the function IS invoked must be identical — same client,
  // same construction, same token argument. usage-tracker resolves its log path
  // from app.getPath at load, so it needs the electron stub like every other
  // test that loads it.
  const originalLoad = Module._load;
  Module._load = function stubLoader(request, ...rest) {
    if (request === 'electron') return { app: { getPath: () => require('os').tmpdir() } };
    return originalLoad.call(this, request, ...rest);
  };
  let usage;
  try {
    delete require.cache[require.resolve('../electron/usage-tracker')];
    usage = require('../electron/usage-tracker');
  } finally {
    Module._load = originalLoad;
  }

  assert.equal(typeof usage.fetchApifyUsage, 'function');
  const src = fs.readFileSync(path.join(ELECTRON_DIR, 'usage-tracker.js'), 'utf8');
  assert.match(src, /new ApifyClient\(\{ token: apifyToken \}\)/,
    'the client is constructed exactly as before — only the require moved');

  // No token: it returns before the SDK is ever needed, so on the commonest
  // call the lazy require is not even reached.
  assert.deepEqual(await usage.fetchApifyUsage(null), { error: 'No Apify token configured' });
  assert.equal(require.cache[require.resolve('apify-client')], undefined,
    'a tokenless usage fetch must not load the Apify SDK');
});

test('(2) requiring ipc-handlers does NOT pull apify-client or scraper-runner into cache', () => {
  // Empirical proof, in a child-free way: clear the cache of the modules in
  // question, load ipc-handlers with electron stubbed, then look at what got
  // cached. This is what a viewer boot actually does.
  const apifyPath = require.resolve('apify-client');
  const runnerPath = require.resolve('../electron/scraper-runner');
  const handlersPath = require.resolve('../electron/ipc-handlers');

  // Anything a previous test in this process loaded would poison the reading.
  for (const p of [apifyPath, runnerPath, handlersPath]) delete require.cache[p];
  delete require.cache[require.resolve('../electron/usage-tracker')];

  const originalLoad = Module._load;
  Module._load = function stubLoader(request, ...rest) {
    if (request === 'electron') {
      return {
        app: { getPath: () => require('os').tmpdir(), getVersion: () => '0.0.0', getName: () => 'sa', isPackaged: false, on: () => {} },
        BrowserWindow: class { static fromWebContents() { return null; } static getAllWindows() { return []; } },
        shell: { openExternal: () => {} },
        ipcMain: { handle: () => {} },
        dialog: {},
        session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
      };
    }
    if (request === 'electron-log') {
      return { warn() {}, info() {}, error() {}, debug() {}, transports: { file: { level: 'info' } }, hooks: [] };
    }
    return originalLoad.call(this, request, ...rest);
  };

  try {
    require('../electron/ipc-handlers');
  } finally {
    Module._load = originalLoad;
  }

  assert.equal(require.cache[apifyPath], undefined,
    'apify-client was parsed at boot — the lazy require regressed');
  assert.equal(require.cache[runnerPath], undefined,
    'scraper-runner was parsed at boot — the lazy require regressed');
});
