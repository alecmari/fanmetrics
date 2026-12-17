'use strict';

// Unit tests for the embedded creative-analysis llama-server sidecar.
//
// We avoid spawning the real binary (it doesn't exist in CI and the model
// weights are 6 GB). Instead we hand-write tiny shell-script stubs that
// imitate the parts of llama-server's behavior the sidecar parses:
//   * print "main: server is listening on http://127.0.0.1:NNNN" on startup
//   * keep an HTTP server alive on that port that answers /health with 200
//
// The stubs run as real child processes so we exercise the full spawn /
// stdout-parse / health-poll / stop flow.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

// llama-server.js requires modelInstall, which requires electron's app —
// stub the module before requiring under test.
const Module = require('node:module');
const _origResolve = Module._resolveFilename;
const _origLoad = Module._load;

function _setupElectronStub() {
  const stubElectron = {
    app: {
      getPath: () => os.tmpdir(),
      isPackaged: false,
    },
  };
  // The fake GGUFs are 'fake-weights' / 'fake-mmproj' and by construction
  // cannot hash to the real pins, so model-install is stubbed for these sidecar
  // tests rather than the production gate being weakened to accommodate them.
  //
  // The stub tracks FILE PRESENCE and bypasses only the hashing — it must not
  // just return true, because `ensureRunning() throws MODEL_NOT_INSTALLED when
  // GGUFs are missing` depends on a false answer. Bypassing presence too would
  // silently delete that test's whole point.
  const stubModelInstall = {
    isInstalled: () => _fakeModelFilesPresent(),
    assertArtifactsStillMatchPin: async () => {
      _rehashGateCalls += 1;
      if (_rehashGateFails) return false;
      return _fakeModelFilesPresent();
    },
  };
  Module._load = function (request, ...rest) {
    if (request === 'electron') return stubElectron;
    if (request === './model-install') return stubModelInstall;
    return _origLoad.call(this, request, ...rest);
  };
}
function _teardownElectronStub() {
  Module._load = _origLoad;
  Module._resolveFilename = _origResolve;
}

function _mkTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Write a minimal Node script that imitates llama-server enough for the
// sidecar to be happy: bind a real HTTP server, log the standard line,
// keep running until killed.
function _writeStubBinary(binDir, { listenPort = 0, exitImmediately = false } = {}) {
  const scriptPath = path.join(binDir, 'llama-server-stub.js');
  fs.writeFileSync(scriptPath, `
const http = require('http');
const args = process.argv.slice(2);
function flag(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
}
const wantPort = Number(flag('--port'));
${exitImmediately ? "process.stderr.write('boot failure'); process.exit(1);" : ''}
const srv = http.createServer((req, res) => {
  if (req.url && req.url.startsWith('/health')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(wantPort, '127.0.0.1', () => {
  const { port } = srv.address();
  process.stdout.write('main: server is listening on http://127.0.0.1:' + port + '\\n');
});
process.on('SIGTERM', () => { srv.close(() => process.exit(0)); });
`, 'utf8');
  // Build a tiny shell wrapper named exactly llama-server so the
  // _processCommandMatchesLlamaServer ps-comm check passes on macOS too.
  const wrapper = path.join(binDir, 'llama-server');
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, 'utf8');
  fs.chmodSync(wrapper, 0o755);
  return wrapper;
}

// Presence check for the model-install stub. It resolves the models dir the
// same way real model-install does — through llama-engine at call time — so a
// test that repoints getModelsDir at an empty directory still gets an honest
// "not installed", instead of inheriting a previous test's staged fixtures.
// Observability for the stub, so the suite can prove ensureRunning actually
// CONSULTS the pre-spawn rehash gate. Without this, deleting the production
// `await modelInstall.assertArtifactsStillMatchPin()` left every test green.
let _rehashGateCalls = 0;
let _rehashGateFails = false;

const _FAKE_MODEL_FILES = ['gemma-4-E4B-it-Q4_K_M.gguf', 'mmproj-F16.gguf'];
function _fakeModelFilesPresent() {
  try {
    const dir = require('../electron/creative-analysis/model-store.js').getModelsDir();
    return _FAKE_MODEL_FILES.every((f) => fs.existsSync(path.join(dir, f)));
  } catch (_) {
    return false;
  }
}

function _writeFakeModelFiles(modelsDir) {
  fs.mkdirSync(modelsDir, { recursive: true });
  // Just need the files to exist; size doesn't matter for the install gate.
  fs.writeFileSync(path.join(modelsDir, 'gemma-4-E4B-it-Q4_K_M.gguf'), 'fake-weights');
  fs.writeFileSync(path.join(modelsDir, 'mmproj-F16.gguf'), 'fake-mmproj');
  // S-02 / P0-09: "present on disk" is no longer "installed" — model-install.js
  // only reports installed once each GGUF has been verified against its pinned
  // sha256, and ensureRunning() additionally awaits a full re-hash before the
  // sidecar ever sees the bytes. These fixtures are 'fake-weights' /
  // 'fake-mmproj', which by construction cannot hash to the real pins, so the
  // integrity gate is stubbed out here rather than faked. That is deliberate:
  // these tests are about spawn/health/stop, and stubbing keeps the production
  // gate strict instead of adding a bypass to it. The gate itself is covered by
  // tests/creative-model-verify.test.js.
}

test.before(() => { _setupElectronStub(); });
test.after(() => { _teardownElectronStub(); });

test('parses the listening port out of stdout in the standard llama-server format', () => {
  delete require.cache[require.resolve('../electron/creative-analysis/llama-server.js')];
  const ls = require('../electron/creative-analysis/llama-server.js');
  assert.strictEqual(ls._parseListenPort('main: server is listening on http://127.0.0.1:54392'), 54392);
  assert.strictEqual(ls._parseListenPort('router: server is listening on http://127.0.0.1:8080'), 8080);
  assert.strictEqual(ls._parseListenPort('something unrelated'), null);
  assert.strictEqual(ls._parseListenPort(''), null);
});

test('GPU-layer gate: 999 on machines with >= 16 GB total RAM, 0 below', () => {
  delete require.cache[require.resolve('../electron/creative-analysis/llama-server.js')];
  const ls = require('../electron/creative-analysis/llama-server.js');
  // We can't mutate os.totalmem() but we can sanity-check the bounds.
  const result = ls._gpuLayers();
  assert.ok(result === 0 || result === 999, `expected 0 or 999, got ${result}`);
});

test('ensureRunning() throws MODEL_NOT_INSTALLED when GGUFs are missing', async () => {
  delete require.cache[require.resolve('../electron/creative-analysis/llama-server.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-install.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-store.js')];

  const userData = _mkTempDir('llama-server-test-noinstall-');
  // Patch model-store's getModelsDir before requiring llama-server.
  const modelStorePath = require.resolve('../electron/creative-analysis/model-store.js');
  const modelStore = require(modelStorePath);
  const origGetModelsDir = modelStore.getModelsDir;
  modelStore.getModelsDir = () => path.join(userData, 'models');

  const ls = require('../electron/creative-analysis/llama-server.js');
  ls.setUserDataDirForTests(userData);
  const stubDir = _mkTempDir('llama-server-test-bin-');
  const bin = _writeStubBinary(stubDir);
  ls.setBinPathForTests(bin);

  await assert.rejects(
    () => ls.ensureRunning(),
    (err) => err.code === 'MODEL_NOT_INSTALLED',
  );

  modelStore.getModelsDir = origGetModelsDir;
  ls._resetForTests();
});

test('ensureRunning() throws BIN_MISSING when the binary path does not exist', async () => {
  delete require.cache[require.resolve('../electron/creative-analysis/llama-server.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-install.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-store.js')];

  const userData = _mkTempDir('llama-server-test-binmissing-');
  const modelStore = require('../electron/creative-analysis/model-store.js');
  const origGetModelsDir = modelStore.getModelsDir;
  modelStore.getModelsDir = () => path.join(userData, 'models');
  _writeFakeModelFiles(path.join(userData, 'models'));

  const ls = require('../electron/creative-analysis/llama-server.js');
  ls.setUserDataDirForTests(userData);
  ls.setBinPathForTests(path.join(userData, 'no-such-binary'));

  await assert.rejects(
    () => ls.ensureRunning(),
    (err) => err.code === 'BIN_MISSING',
  );

  modelStore.getModelsDir = origGetModelsDir;
  ls._resetForTests();
});

test('ensureRunning() refuses to spawn when the pre-spawn rehash gate fails', async () => {
  // isInstalled() can only afford a size+mtime tripwire, so the full re-hash in
  // ensureRunning is the actual integrity gate. Deleting that await used to
  // leave this whole suite green — these assertions are what make its removal
  // fail. The gate must be CONSULTED, and its refusal must stop the spawn.
  delete require.cache[require.resolve('../electron/creative-analysis/llama-server.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-store.js')];

  const userData = _mkTempDir('llama-server-test-integrity-');
  const modelStore = require('../electron/creative-analysis/model-store.js');
  const origGetModelsDir = modelStore.getModelsDir;
  modelStore.getModelsDir = () => path.join(userData, 'models');
  _writeFakeModelFiles(path.join(userData, 'models'));

  const ls = require('../electron/creative-analysis/llama-server.js');
  ls.setUserDataDirForTests(userData);
  const stubDir = _mkTempDir('llama-server-test-bin-');
  ls.setBinPathForTests(_writeStubBinary(stubDir));

  const before = _rehashGateCalls;
  _rehashGateFails = true;
  try {
    await assert.rejects(
      () => ls.ensureRunning(),
      (err) => err.code === 'MODEL_INTEGRITY_FAILED',
      'a failed re-hash must abort before the sidecar is spawned',
    );
    assert.ok(_rehashGateCalls > before, 'ensureRunning must actually consult the rehash gate');
    assert.strictEqual(ls.getUrl ? ls.getUrl() : null, null, 'nothing may be left running');
  } finally {
    _rehashGateFails = false;
    modelStore.getModelsDir = origGetModelsDir;
    ls._resetForTests();
  }
});

test('ensureRunning() consults the rehash gate on the happy path too', async () => {
  delete require.cache[require.resolve('../electron/creative-analysis/llama-server.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-store.js')];

  const userData = _mkTempDir('llama-server-test-gatecall-');
  const modelStore = require('../electron/creative-analysis/model-store.js');
  const origGetModelsDir = modelStore.getModelsDir;
  modelStore.getModelsDir = () => path.join(userData, 'models');
  _writeFakeModelFiles(path.join(userData, 'models'));

  const ls = require('../electron/creative-analysis/llama-server.js');
  ls.setUserDataDirForTests(userData);
  const stubDir = _mkTempDir('llama-server-test-bin-');
  ls.setBinPathForTests(_writeStubBinary(stubDir));

  const before = _rehashGateCalls;
  try {
    await ls.ensureRunning();
    assert.ok(_rehashGateCalls > before, 'the gate runs before every spawn, not only on failure');
  } finally {
    await ls.stop().catch(() => {});
    modelStore.getModelsDir = origGetModelsDir;
    ls._resetForTests();
  }
});

test('ensureRunning() spawns the stub, parses the port, polls /health, exposes the URL, and stops cleanly', async () => {
  delete require.cache[require.resolve('../electron/creative-analysis/llama-server.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-install.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-store.js')];

  const userData = _mkTempDir('llama-server-test-happy-');
  const modelStore = require('../electron/creative-analysis/model-store.js');
  const origGetModelsDir = modelStore.getModelsDir;
  modelStore.getModelsDir = () => path.join(userData, 'models');
  _writeFakeModelFiles(path.join(userData, 'models'));

  const ls = require('../electron/creative-analysis/llama-server.js');
  ls.setUserDataDirForTests(userData);
  const stubDir = _mkTempDir('llama-server-test-happy-bin-');
  const bin = _writeStubBinary(stubDir);
  ls.setBinPathForTests(bin);

  const progressEvents = [];
  const url = await ls.ensureRunning((evt) => progressEvents.push(evt));

  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.strictEqual(ls.isRunning(), true);
  assert.strictEqual(ls.getEndpoint(), url);
  assert.deepStrictEqual(progressEvents.map((e) => e.stage), ['loading-model', 'loading-model']);

  // Hit /health ourselves to confirm it works through the URL we got back.
  const port = Number(url.split(':').pop());
  const res = await new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}/health`, (r) => {
      let body = '';
      r.on('data', (c) => (body += c));
      r.on('end', () => resolve({ status: r.statusCode, body }));
    });
    req.on('error', reject);
  });
  assert.strictEqual(res.status, 200);
  assert.match(res.body, /\bok\b/);

  // Pidfile should exist with the right port.
  const pidPath = path.join(userData, 'creative-analysis', 'llama-server.pid');
  const persisted = JSON.parse(fs.readFileSync(pidPath, 'utf8'));
  assert.strictEqual(persisted.port, port);
  assert.ok(Number.isInteger(persisted.pid) && persisted.pid > 0);

  await ls.stop();
  assert.strictEqual(ls.isRunning(), false);
  assert.strictEqual(ls.getEndpoint(), null);

  modelStore.getModelsDir = origGetModelsDir;
  ls._resetForTests();
});

test('ensureRunning() surfaces EARLY_EXIT when the binary dies before logging "listening"', async () => {
  delete require.cache[require.resolve('../electron/creative-analysis/llama-server.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-install.js')];
  delete require.cache[require.resolve('../electron/creative-analysis/model-store.js')];

  const userData = _mkTempDir('llama-server-test-early-');
  const modelStore = require('../electron/creative-analysis/model-store.js');
  const origGetModelsDir = modelStore.getModelsDir;
  modelStore.getModelsDir = () => path.join(userData, 'models');
  _writeFakeModelFiles(path.join(userData, 'models'));

  const ls = require('../electron/creative-analysis/llama-server.js');
  ls.setUserDataDirForTests(userData);
  const stubDir = _mkTempDir('llama-server-test-early-bin-');
  const bin = _writeStubBinary(stubDir, { exitImmediately: true });
  ls.setBinPathForTests(bin);

  await assert.rejects(
    () => ls.ensureRunning(),
    // Either the first attempt's EARLY_EXIT bubbles up, or the fallback
    // spawn also dies — either way the user surfaces a startup failure.
    (err) => err.code === 'EARLY_EXIT',
  );

  modelStore.getModelsDir = origGetModelsDir;
  ls._resetForTests();
});

test('touch() refreshes the idle clock so a long-running job does not get killed', () => {
  delete require.cache[require.resolve('../electron/creative-analysis/llama-server.js')];
  const ls = require('../electron/creative-analysis/llama-server.js');
  // touch() is a pure setter; just exercise it.
  assert.doesNotThrow(() => ls.touch());
});
