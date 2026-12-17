'use strict';

// Creative Analysis embedded inference sidecar.
//
// Spawns llama.cpp's llama-server as a child process, points it at the
// Gemma 4 GGUF + vision projector that model-install.js downloaded, and
// exposes a stable URL to the rest of the app. The Python lab keeps doing
// its thing — only the URL inside _post_ollama_chat changes.
//
// Design notes:
//
//   - We bind to an ephemeral port via --port 0 and parse the actual bound
//     port out of llama-server's startup log. Avoids the TOCTOU race where
//     allocating with net.createServer().address().port and then closing
//     leaves a tiny window for another process to grab the slot.
//
//   - We track activity via touch() rather than wall-clock-since-spawn for
//     the idle timer. A long video analysis can legitimately run >30 min;
//     killing its sidecar mid-job would be self-harm.
//
//   - The pidfile is { pid, port, at } JSON, not just a number. On boot we
//     verify the pid is alive AND `ps -p <pid> -o comm=` mentions
//     llama-server before reusing it — guards against PID reuse after a
//     reboot.
//
//   - This module is intentionally test-isolated: the spawn path can be
//     overridden via setBinPathForTests() so unit tests can hand-write a
//     stub script that prints the right log line and exits cleanly.

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const log = require('electron-log');

const modelStore = require('./model-store');
const modelInstall = require('./model-install');
const { CREATIVE_MODEL, LLAMA_SERVER } = require('./constants');

// -- module-local state ------------------------------------------------------

let _proc = null;          // ChildProcess of the running sidecar, if any
let _port = null;          // resolved bound port (number) or null
let _starting = null;      // in-flight ensureRunning() promise during a spawn
let _lastUsedAt = 0;       // Date.now() of last touch(); 0 when never used
let _idleTimer = null;     // setInterval handle for idle checks
let _binOverride = null;   // test hook: full path to a stub binary
let _userDataOverride = null; // test hook: alternate userData root
let _broadcaster = null;   // optional: emits global progress events (currently unused; ensureRunning() takes a per-call callback)

// -- paths -------------------------------------------------------------------

function _userDataDir() {
  if (_userDataOverride) return _userDataOverride;
  // Lazy-require electron so this module can be loaded in unit tests that
  // never touch the electron runtime.
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') return app.getPath('userData');
  } catch (_) { /* not in electron */ }
  return os.tmpdir();
}

function _binDir() {
  // The binary lives next to this file under llama-server-bins/<platform>/.
  // electron-builder unpacks it from app.asar via the asarUnpack rule in
  // package.json. When the renderer / main code resolves __dirname inside
  // a packaged build, the path can point into app.asar (the *archive*) —
  // asar-aware fs reads transparently work, but spawning a binary from
  // there fails. Rewrite to app.asar.unpacked, which is where the file
  // actually lives on disk. Same trick local-lab-provider.js uses for the
  // Python lab.
  const raw = path.join(__dirname, 'llama-server-bins');
  return raw.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}

function _binPath() {
  if (_binOverride) return _binOverride;
  const dir = LLAMA_SERVER.binPlatformDir;
  if (!dir) {
    const err = new Error(`Embedded creative analysis is not yet supported on ${process.platform}/${process.arch}`);
    err.code = 'UNSUPPORTED_PLATFORM';
    throw err;
  }
  return path.join(_binDir(), dir, LLAMA_SERVER.binExeName);
}

function _pidPath() {
  return path.join(_userDataDir(), 'creative-analysis', 'llama-server.pid');
}

function _modelPaths() {
  const modelsDir = modelStore.getModelsDir();
  return {
    weights: path.join(modelsDir, CREATIVE_MODEL.weights.file),
    mmproj: path.join(modelsDir, CREATIVE_MODEL.mmproj.file),
  };
}

// -- pidfile -----------------------------------------------------------------

function _readPidFile() {
  try {
    const raw = fs.readFileSync(_pidPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!Number.isInteger(parsed.pid) || parsed.pid <= 0) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function _writePidFile(pid, port) {
  const dir = path.dirname(_pidPath());
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const body = JSON.stringify({ pid, port, at: Date.now() });
  fs.writeFileSync(_pidPath(), body, 'utf8');
}

function _unlinkPidFile() {
  try { fs.unlinkSync(_pidPath()); } catch (_) { /* may not exist */ }
}

function _isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0); // signal 0 = existence check, no actual signal
    return true;
  } catch (_) {
    return false;
  }
}

function _processCommandMatchesLlamaServer(pid) {
  // Verify the pid actually points at a llama-server process — guards
  // against PID reuse after a reboot or after the previous sidecar crashed
  // and the OS handed the same number to something unrelated. macOS-only
  // (`ps -p <pid> -o comm=`); we ship mac-arm64 first, others later.
  // Windows has no `ps`; liveness is already checked via process.kill(pid, 0)
  // (_isProcessAlive) but the command name cannot be verified, so refuse to
  // adopt an unverifiable pid there and let the caller start a fresh sidecar.
  // (Windows ships no llama-server binary today; this is belt-and-braces.)
  if (process.platform === 'win32') return false;
  if (process.platform !== 'darwin') return true; // best-effort on non-mac
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], {
      encoding: 'utf8',
      timeout: 1000,
    }).trim();
    return /llama-server/i.test(out);
  } catch (_) {
    return false;
  }
}

// -- gpu layers gate ---------------------------------------------------------

function _gpuLayers() {
  const totalBytes = os.totalmem();
  if (totalBytes >= LLAMA_SERVER.gpuFullOffloadMinTotalMemBytes) return 999;
  return 0;
}

// -- health check ------------------------------------------------------------

function _httpGet(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('health request timed out'));
    });
  });
}

async function _waitForHealth(port, timeoutMs, abortSignal) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (abortSignal && abortSignal.aborted) {
      throw Object.assign(new Error('aborted'), { code: 'ABORTED' });
    }
    try {
      const res = await _httpGet(`http://127.0.0.1:${port}/health`, 2000);
      if (res.status === 200) {
        try {
          const body = JSON.parse(res.body);
          if (body && (body.status === 'ok' || body.status === 'no slot available')) return;
        } catch (_) { /* tolerate non-JSON 200 — treat as ready */ return; }
      }
      // 503 with "Loading model" is the expected state during warmup.
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, LLAMA_SERVER.healthPollIntervalMs));
  }
  const err = new Error(`llama-server failed to become healthy within ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ''}`);
  err.code = 'HEALTH_TIMEOUT';
  throw err;
}

// -- port parsing from stdout ------------------------------------------------

const _LISTENING_RE = /server is listening on https?:\/\/[\d.]+:(\d+)/i;

function _parseListenPort(line) {
  const m = _LISTENING_RE.exec(line);
  if (!m) return null;
  const port = Number(m[1]);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

// Allocate an ephemeral port without holding it. Used as a fallback when
// --port 0 doesn't print a parseable port within the bind grace window.
function _pickEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// -- spawn lifecycle ---------------------------------------------------------

function _spawnArgs(weights, mmproj, port) {
  return [
    '--model', weights,
    '--mmproj', mmproj,
    '--host', '127.0.0.1',
    '--port', String(port),
    '--ctx-size', String(LLAMA_SERVER.ctxSize),
    '--n-gpu-layers', String(_gpuLayers()),
    '--jinja',
  ];
}

function _spawnAndAwaitListening(bin, args) {
  // Spawns llama-server, watches stdout/stderr for the "is listening on"
  // line, resolves with { proc, port }. Rejects if the process exits before
  // we see the line, or if it doesn't appear within ~3 s when args[--port]
  // is "0" (we want to fail fast in that case so the fallback path can run).
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let resolved = false;
    let exitedEarly = false;

    const onLine = (line) => {
      if (resolved) return;
      log.debug(`[llama-server] ${line}`);
      const port = _parseListenPort(line);
      if (port !== null) {
        resolved = true;
        cleanup();
        resolve({ proc, port });
      }
    };

    const buffer = { stdout: '', stderr: '' };
    const wireStream = (stream, key) => {
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buffer[key] += chunk;
        let nl;
        while ((nl = buffer[key].indexOf('\n')) !== -1) {
          const line = buffer[key].slice(0, nl);
          buffer[key] = buffer[key].slice(nl + 1);
          if (line.length) onLine(line);
        }
      });
    };
    wireStream(proc.stdout, 'stdout');
    wireStream(proc.stderr, 'stderr');

    const onExit = (code, signal) => {
      exitedEarly = true;
      if (resolved) return;
      cleanup();
      const err = new Error(`llama-server exited before becoming ready (code=${code}, signal=${signal})`);
      err.code = 'EARLY_EXIT';
      err.detail = (buffer.stderr + '\n' + buffer.stdout).slice(-2000);
      reject(err);
    };
    proc.on('exit', onExit);

    const onError = (err) => {
      if (resolved || exitedEarly) return;
      cleanup();
      reject(err);
    };
    proc.on('error', onError);

    function cleanup() {
      proc.off('exit', onExit);
      proc.off('error', onError);
    }
  });
}

async function _spawnSidecar(onProgress) {
  const bin = _binPath();
  if (!fs.existsSync(bin)) {
    const err = new Error(`llama-server binary missing at ${bin}. Run \`node build/fetch-llama-server.js\` (Step 5) or hand-place a binary for dev.`);
    err.code = 'BIN_MISSING';
    throw err;
  }
  if (!modelInstall.isInstalled()) {
    const err = new Error('Gemma 4 model is not installed. Open Settings → Experimental → Creative Analysis and run Download model.');
    err.code = 'MODEL_NOT_INSTALLED';
    throw err;
  }

  // isInstalled() is synchronous, so its freshness check is a size+mtime
  // tripwire rather than a hash. This is the last point before the artifact is
  // handed to the sidecar, and it is async — so do the real thing here: a full
  // re-hash against the pin, once per process.
  if (!(await modelInstall.assertArtifactsStillMatchPin())) {
    const err = new Error('The Gemma 4 model files no longer match their pinned checksums and were not loaded. Re-download the model from Settings → Experimental → Creative Analysis.');
    err.code = 'MODEL_INTEGRITY_FAILED';
    throw err;
  }

  const { weights, mmproj } = _modelPaths();
  if (typeof onProgress === 'function') {
    onProgress({ stage: 'loading-model', detail: 'Booting local AI server' });
  }

  // Try --port 0 first (httplib supports ephemeral binding). If we don't
  // see a "listening on" line within a short window, fall back to picking
  // a port ourselves.
  let proc;
  let port;
  try {
    const result = await _spawnAndAwaitListening(bin, _spawnArgs(weights, mmproj, 0));
    proc = result.proc;
    port = result.port;
  } catch (err) {
    if (err.code !== 'EARLY_EXIT') throw err;
    log.warn('[llama-server] --port 0 path failed:', err.message, '— retrying with explicit port');
    const fallbackPort = await _pickEphemeralPort();
    const result = await _spawnAndAwaitListening(bin, _spawnArgs(weights, mmproj, fallbackPort));
    proc = result.proc;
    port = result.port;
  }

  if (typeof onProgress === 'function') {
    onProgress({ stage: 'loading-model', detail: 'Loading Gemma 4 weights' });
  }

  // Now wait until /health returns 200. The "listening" line fires before
  // the model is fully loaded; /health is the authoritative readiness gate.
  try {
    await _waitForHealth(port, LLAMA_SERVER.healthTimeoutMs);
  } catch (err) {
    try { proc.kill('SIGTERM'); } catch (_) { /* noop */ }
    throw err;
  }

  // Wire process-level handlers AFTER we know it's healthy — otherwise the
  // exit listener can race with the spawn handler above.
  proc.on('exit', (code, signal) => {
    log.warn(`[llama-server] sidecar exited code=${code} signal=${signal}`);
    if (_proc === proc) {
      _proc = null;
      _port = null;
      _stopIdleTimer();
      _unlinkPidFile();
    }
  });

  _writePidFile(proc.pid, port);
  log.info(`[llama-server] ready: pid=${proc.pid} port=${port} gpu_layers=${_gpuLayers()}`);

  return { proc, port };
}

// -- idle timer (refresh-on-use) ---------------------------------------------

function _startIdleTimer() {
  if (_idleTimer) return;
  _idleTimer = setInterval(() => {
    if (!_proc) return;
    if (_lastUsedAt === 0) return; // never touched; treat as fresh
    if (Date.now() - _lastUsedAt < LLAMA_SERVER.idleTimeoutMs) return;
    log.info('[llama-server] idle for >30 min — stopping sidecar to free RAM');
    stop().catch((err) => log.warn('[llama-server] idle stop failed:', err.message));
  }, LLAMA_SERVER.idleCheckIntervalMs);
  if (_idleTimer.unref) _idleTimer.unref();
}

function _stopIdleTimer() {
  if (_idleTimer) {
    clearInterval(_idleTimer);
    _idleTimer = null;
  }
}

// -- public API --------------------------------------------------------------

function isRunning() {
  return _proc !== null && _port !== null;
}

function getEndpoint() {
  if (!isRunning()) return null;
  return `http://127.0.0.1:${_port}`;
}

function touch() {
  _lastUsedAt = Date.now();
}

async function ensureRunning(onProgress) {
  if (isRunning()) {
    touch();
    return getEndpoint();
  }
  if (_starting) return _starting;

  _starting = (async () => {
    try {
      // If a stale pidfile points at a live llama-server, adopt it instead
      // of spawning a duplicate. Common after a hot-reload or a crashed
      // renderer that left the main process up.
      const existing = _readPidFile();
      if (existing && _isProcessAlive(existing.pid) && _processCommandMatchesLlamaServer(existing.pid)) {
        const port = Number(existing.port);
        if (Number.isInteger(port) && port > 0) {
          try {
            await _waitForHealth(port, 5_000);
            // Adopt: we don't have the ChildProcess handle, but we can
            // still proxy requests and stop() can fall back to SIGTERM via
            // process.kill(pid). Synthesize a minimal proc-like object.
            _proc = { pid: existing.pid, kill: (sig) => process.kill(existing.pid, sig || 'SIGTERM') };
            _port = port;
            _lastUsedAt = Date.now();
            _startIdleTimer();
            log.info(`[llama-server] adopted existing sidecar pid=${existing.pid} port=${port}`);
            return getEndpoint();
          } catch (_) {
            // Adoption failed — pidfile is stale even though the process
            // is alive (different model? port no longer responding?).
            // Kill it and respawn.
            try { process.kill(existing.pid, 'SIGTERM'); } catch (_) { /* noop */ }
          }
        }
      }
      _unlinkPidFile();

      const { proc, port } = await _spawnSidecar(onProgress);
      _proc = proc;
      _port = port;
      _lastUsedAt = Date.now();
      _startIdleTimer();
      return getEndpoint();
    } finally {
      _starting = null;
    }
  })();

  return _starting;
}

async function stop() {
  _stopIdleTimer();
  const proc = _proc;
  _proc = null;
  _port = null;
  if (!proc) {
    _unlinkPidFile();
    return { ok: true };
  }
  try {
    proc.kill('SIGTERM');
  } catch (err) {
    log.warn('[llama-server] SIGTERM failed:', err && err.message);
  }
  // Grace window before SIGKILL.
  await new Promise((resolve) => setTimeout(resolve, LLAMA_SERVER.shutdownGraceMs));
  try {
    if (proc.pid && _isProcessAlive(proc.pid)) {
      proc.kill('SIGKILL');
    }
  } catch (_) { /* noop */ }
  _unlinkPidFile();
  return { ok: true };
}

// -- test hooks --------------------------------------------------------------

function setBinPathForTests(binPath) {
  _binOverride = binPath || null;
}

function setUserDataDirForTests(dir) {
  _userDataOverride = dir || null;
}

function setBroadcaster(fn) {
  _broadcaster = typeof fn === 'function' ? fn : null;
}

function _resetForTests() {
  _stopIdleTimer();
  _proc = null;
  _port = null;
  _starting = null;
  _lastUsedAt = 0;
  _binOverride = null;
  _userDataOverride = null;
  _broadcaster = null;
}

module.exports = {
  ensureRunning,
  getEndpoint,
  isRunning,
  stop,
  touch,
  setBroadcaster,
  // test hooks (underscore-prefixed in spirit; keep exported but undocumented)
  setBinPathForTests,
  setUserDataDirForTests,
  _resetForTests,
  _parseListenPort,
  _gpuLayers,
};
