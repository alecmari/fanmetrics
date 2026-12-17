'use strict';

// Local-lab provider — runs the vendored Gemma creative-analysis lab from this
// app bundle. The only runtime asset the user supplies is the Ollama model
// itself (`gemma4:e4b`). The lab source is packaged under
// electron/creative-analysis/lab and invoked via `python -m ...` with an args
// array, never through a shell string.

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const { DEFAULTS } = require('./constants');

const STDOUT_CAP = 10 * 1024 * 1024;
const TAIL_CAP = 8192;

// 154-3 (A5): the `fast-creative-tab` analysis preset (constants.js MODE,
// used as DEFAULTS.mode below) resolves to the lab's `fast` speed preset,
// whose `max_frame_side` is 512px (gemma_video_lab/cli.py SPEED_PRESETS).
// That is a thumbnail-quality frame side for a model-input frame the lab
// already decoded from media we already fetched — no new capture, just a
// less-aggressive downscale of a frame in hand. The CLI's own
// `--max-frame-side` flag is documented to override the preset value
// (cli.py: "Explicit flags override preset values"), so we pass it
// explicitly here rather than editing the vendored preset table.
const MAX_FRAME_SIDE = 1024;

function _asUnpackedPath(filePath) {
  return String(filePath).replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}

function _defaultLabPath() {
  return _asUnpackedPath(path.join(__dirname, 'lab'));
}

function _resolveLabPath(explicitPath) {
  const labPath = explicitPath && String(explicitPath).trim()
    ? String(explicitPath).trim()
    : _defaultLabPath();
  const srcDir = path.join(labPath, 'src');
  const cliPath = path.join(srcDir, 'gemma_video_lab', 'cli.py');
  const schemaPath = path.join(labPath, 'schema', 'creative-memory.schema.json');
  if (!fs.existsSync(cliPath) || !fs.existsSync(schemaPath)) {
    const err = new Error(`Built-in Creative Analysis lab is unavailable at ${labPath}`);
    err.code = 'PROVIDER_UNAVAILABLE';
    throw err;
  }
  return { labPath, srcDir };
}

function _resolvePython(explicitPath) {
  if (explicitPath && String(explicitPath).trim()) return String(explicitPath).trim();
  if (process.env.FANMETRICS_PYTHON) return process.env.FANMETRICS_PYTHON;
  return process.platform === 'win32' ? 'python' : 'python3';
}

// Resolve the bundled ffmpeg/ffprobe directory for the running platform-arch.
// Populated at build time by build/fetch-media-tools.js. Returns null when
// the dir is absent (dev mode without `npm run fetch:media-tools`), which
// causes _spawnPath to fall through to system PATH.
function _vendorBinDir() {
  const platform = process.platform === 'darwin' && process.arch === 'arm64' ? 'mac-arm64'
                 : process.platform === 'darwin' && process.arch === 'x64'   ? 'mac-x64'
                 : null;
  if (!platform) return null;
  const dir = _asUnpackedPath(path.join(__dirname, 'media-tools-bins', platform));
  return fs.existsSync(path.join(dir, 'ffmpeg')) ? dir : null;
}

// Resolve the vendored Python deps (yt-dlp, etc.) installed by
// build/fetch-lab-vendor.js. Platform-independent — pure-Python only.
function _vendorPyDir() {
  const dir = _asUnpackedPath(path.join(__dirname, 'lab-vendor'));
  return fs.existsSync(path.join(dir, 'yt_dlp')) ? dir : null;
}

// Finder/Dock-launched .app gets a minimal PATH (no /opt/homebrew/bin, no
// /usr/local/bin), so spawned subprocesses can't find ffmpeg, ffprobe, etc.
// Prepend the bundled tool dir first (so the .app is hermetic), then standard
// macOS tool dirs as a fallback for dev mode without bundled binaries.
function _spawnPath() {
  if (process.platform !== 'darwin') return process.env.PATH;
  const extras = [];
  const vendor = _vendorBinDir();
  if (vendor) extras.push(vendor);
  extras.push('/opt/homebrew/bin', '/usr/local/bin');
  const existing = process.env.PATH ? process.env.PATH.split(path.delimiter) : [];
  const seen = new Set(existing);
  const prepend = extras.filter((dir) => !seen.has(dir));
  return [...prepend, ...existing].join(path.delimiter);
}

// Build PYTHONPATH for the lab subprocess: lab src first (so its modules
// resolve), then the vendored deps dir (so `import yt_dlp` works without a
// system pip install), then any user-supplied PYTHONPATH for dev overrides.
function _spawnPythonPath(labSrcDir) {
  const parts = [labSrcDir];
  const vp = _vendorPyDir();
  if (vp) parts.push(vp);
  if (process.env.PYTHONPATH) parts.push(process.env.PYTHONPATH);
  return parts.join(path.delimiter);
}

function _safeName(value) {
  return String(value || 'post').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 96) || 'post';
}

function _analysisRoot(userDataDir) {
  return path.join(userDataDir, 'creative-analysis');
}

function _buildInvocation({
  postUrl,
  postId,
  jobId,
  provider = DEFAULTS.provider,
  maxDurationSec = DEFAULTS.maxDurationSec,
  maxFileMb = DEFAULTS.maxFileMb,
  userDataDir,
  labPath,
  pythonPath,
  ollamaUrl = null,
}) {
  if (!postUrl) throw new Error('Creative Analysis requires a post URL');
  if (!userDataDir) throw new Error('Creative Analysis requires an app data directory');

  const resolvedLab = _resolveLabPath(labPath);
  const py = _resolvePython(pythonPath);
  const root = _analysisRoot(userDataDir);
  const safePost = _safeName(postId);
  const safeJob = _safeName(jobId);
  const outputDir = path.join(root, 'runs', safePost);
  const tempDir = path.join(root, 'tmp', safeJob);
  const frameCacheDir = path.join(root, 'frame-cache');

  fs.mkdirSync(outputDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(frameCacheDir, { recursive: true });

  const cliProvider = provider === 'mock' ? 'mock' : DEFAULTS.provider;
  const args = [
    '-m', 'gemma_video_lab.cli',
    'analyze',
    '--url', String(postUrl),
    '--analysis-preset', DEFAULTS.mode,
    '--provider', cliProvider,
    '--model', DEFAULTS.model,
    '--output-dir', outputDir,
    '--temp-dir', tempDir,
    '--frame-cache-dir', frameCacheDir,
    '--max-duration-sec', String(Math.floor(Number(maxDurationSec) || DEFAULTS.maxDurationSec)),
    '--max-file-mb', String(Math.floor(Number(maxFileMb) || DEFAULTS.maxFileMb)),
    '--max-frame-side', String(MAX_FRAME_SIDE),
    '--save-evidence',
  ];
  // When the embedded sidecar is up, point the lab at it. The Python CLI's
  // --ollama-url flag is the same one Ollama users would set; we just feed
  // it our localhost llama-server endpoint instead. The lab's request shape
  // was reshaped in pipeline.py to speak OpenAI Chat Completions, so the
  // sidecar (which exposes that on /v1/chat/completions) is a drop-in.
  if (ollamaUrl) {
    args.push('--ollama-url', String(ollamaUrl));
  }

  return {
    command: py,
    args,
    cwd: resolvedLab.labPath,
    env: {
      ...process.env,
      PATH: _spawnPath(),
      PYTHONPATH: _spawnPythonPath(resolvedLab.srcDir),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
    },
    outputDir,
    tempDir,
    frameCacheDir,
  };
}

function _stageForLine(line) {
  const text = line.toLowerCase();
  if (text.includes('[lab] url') || text.includes('[lab] source')) return 'resolving-source';
  if (text.includes('[lab] downloaded') || text.includes('acquisition')) return 'downloading';
  if (text.includes('[lab] metadata') || text.includes('mediakind')) return 'resolving-source';
  if (text.includes('[lab] frames') || text.includes('contact sheet')) return 'extracting-frames';
  if (text.includes('[lab] audio') || text.includes('acoustic')) return 'analyzing-audio';
  if (text.includes('[lab] pipeline') || text.includes('model frames')) return 'analyzing';
  if (text.includes('schema validation') || text.includes('schema error')) return 'validating';
  if (text.includes('[lab] wrote')) return 'writing-memory';
  if (text.includes('temp artifacts deleted')) return 'finalizing';
  return null;
}

function _readJson(filePath, fallback = null) {
  if (!filePath) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (_) {
    return fallback;
  }
}

function _findNewestFile(root, fileName) {
  if (!root || !fs.existsSync(root)) return null;
  let newest = null;
  const visit = (dir, depth) => {
    if (depth > 5) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full, depth + 1);
      } else if (entry.isFile() && entry.name === fileName) {
        let mtime = 0;
        try { mtime = fs.statSync(full).mtimeMs; } catch (_) { /* ignore unreadable file */ }
        if (!newest || mtime > newest.mtime) newest = { path: full, mtime };
      }
    }
  };
  visit(root, 0);
  return newest ? newest.path : null;
}

// 154-3 (A5): was 300 KB — a hard cap that clipped a meaningful share of
// first-frame JPEGs once MAX_FRAME_SIDE above stopped downscaling to 512px.
// Raised to 1 MB, sized to comfortably hold a 1024px-side JPEG at normal
// compression while still bounding the asset store. Insert-only: this only
// changes whether a frame we already decoded gets *kept*, never fetches or
// decodes anything new.
const VISUAL_ASSET_MAX_BYTES = 1024 * 1024;

function _loadFirstFrameAsset(outputDir) {
  const firstFramePath = _findNewestFile(outputDir, 'first-frame.jpg');
  if (!firstFramePath) return null;
  try {
    const stat = fs.statSync(firstFramePath);
    if (!stat || !stat.isFile() || stat.size <= 0) return null;
    if (stat.size > VISUAL_ASSET_MAX_BYTES) return null;
    const bytes = fs.readFileSync(firstFramePath);
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) return null;
    return {
      assetType: 'creative_first_frame',
      mimeType: 'image/jpeg',
      bytes,
      byteSize: bytes.length,
      source: 'creative-analysis',
      generatedAt: new Date(stat.mtimeMs).toISOString(),
    };
  } catch (_) {
    return null;
  }
}

function _loadResult(outputDir, provider, model) {
  const payloadPath = _findNewestFile(outputDir, 'creative-tab-payload.json');
  const memoryPath = _findNewestFile(outputDir, 'creative-memory.json');
  const evidencePath = _findNewestFile(outputDir, 'pipeline-evidence.json');
  const payload = _readJson(payloadPath, null);
  const memory = _readJson(memoryPath, {});
  const evidence = _readJson(evidencePath, {});

  if (!payload) {
    const err = new Error('Lab completed without creative-tab-payload.json');
    err.code = 'MISSING_PAYLOAD';
    throw err;
  }

  const status = payload.status || {};
  const finalValidation = evidence.finalValidation || {};
  const warnings = [];
  if (Array.isArray(payload.warnings)) warnings.push(...payload.warnings);
  if (Array.isArray(evidence.validationErrors)) warnings.push(...evidence.validationErrors);

  // Pipeline telemetry has lived in three locations across lab versions —
  // probe in priority order so the quality gate works regardless of which
  // version produced the run.
  const pipelineTelemetry =
    (evidence.telemetry && typeof evidence.telemetry === 'object' ? evidence.telemetry : null)
    || (evidence.pipelineTelemetry && typeof evidence.pipelineTelemetry === 'object' ? evidence.pipelineTelemetry : null)
    || (payload && payload._pipelineTelemetry && typeof payload._pipelineTelemetry === 'object' ? payload._pipelineTelemetry : null);

  // Tri-state: true / false / null when telemetry is absent.
  const pipelineValidationOk = pipelineTelemetry && typeof pipelineTelemetry.validationOk === 'boolean'
    ? pipelineTelemetry.validationOk
    : null;

  return {
    status: status.analysisStatus || 'complete',
    payload,
    memory,
    evidence,
    warnings,
    finalValidationOk: finalValidation.ok === true,
    finalValidation,
    pipelineTelemetry,
    pipelineValidationOk,
    analysisStatus: status.analysisStatus || null,
    model: status.modelId || model || DEFAULTS.model,
    visualAsset: _loadFirstFrameAsset(outputDir),
    telemetry: {
      provider,
      outputDir,
      payloadPath,
      memoryPath,
      evidencePath,
      stageTimings: evidence.stageTimings || null,
      cacheSummary: evidence.cacheSummary || null,
    },
  };
}

// Age-based, non-destructive prune for the shared creative-analysis caches
// (frame-cache + any stale runs/ subdirs left behind by older builds that
// predate the FIX-1 per-run cleanup above, or by runs that errored out
// before reaching the cleanup). Boot-callable; intentionally never throws —
// this is a best-effort janitor for regeneratable artifacts, not a path
// that should ever be allowed to break startup. DEEP-050.
function _pruneOldEntries(rootDir, maxAgeMs) {
  let entries = [];
  try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch (_) { return; }
  const cutoff = Date.now() - maxAgeMs;
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    try {
      const stat = fs.statSync(full);
      if (stat.mtimeMs < cutoff) {
        fs.rmSync(full, { recursive: true, force: true });
      }
    } catch (_) { /* ignore unreadable/already-gone entries */ }
  }
}

function pruneCreativeAnalysisCaches({ maxAgeDays = 30 } = {}) {
  try {
    const { app } = require('electron');
    const userDataDir = app.getPath('userData');
    const root = _analysisRoot(userDataDir);
    if (!fs.existsSync(root)) return;

    const maxAgeMs = Math.max(0, Number(maxAgeDays) || 0) * 24 * 60 * 60 * 1000;

    const frameCacheDir = path.join(root, 'frame-cache');
    if (fs.existsSync(frameCacheDir)) _pruneOldEntries(frameCacheDir, maxAgeMs);

    // Stale runs/ subdirs: normally removed immediately after a completed
    // run (see FIX 1 above), so anything left here past maxAgeDays is from
    // an interrupted/errored run or an older build — safe to reclaim.
    const runsDir = path.join(root, 'runs');
    if (fs.existsSync(runsDir)) _pruneOldEntries(runsDir, maxAgeMs);
  } catch (_) { /* never throw — best-effort janitor only */ }
}

function runLabAnalysis({
  postUrl,
  postId,
  jobId,
  provider = DEFAULTS.provider,
  model = DEFAULTS.model,
  labPath = null,
  pythonPath = null,
  maxDurationSec = DEFAULTS.maxDurationSec,
  maxFileMb = DEFAULTS.maxFileMb,
  userDataDir,
  ollamaUrl = null,
  onProgress = null,
  onWarning = null,
  signal = null,
}) {
  let invocation;
  try {
    invocation = _buildInvocation({
      postUrl,
      postId,
      jobId,
      provider,
      labPath,
      pythonPath,
      maxDurationSec,
      maxFileMb,
      userDataDir,
      ollamaUrl,
    });
  } catch (err) {
    return { pid: null, cancel() {}, promise: Promise.reject(err) };
  }

  let child;
  try {
    child = spawn(invocation.command, invocation.args, {
      cwd: invocation.cwd,
      env: invocation.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (spawnErr) {
    const err = new Error(`Failed to launch Creative Analysis lab: ${spawnErr.message}`);
    err.code = 'PROVIDER_UNAVAILABLE';
    err.cause = spawnErr;
    return { pid: null, cancel() {}, promise: Promise.reject(err) };
  }

  let stdoutBuf = '';
  let stdoutBytes = 0;
  let stderrTail = '';
  let stdoutTail = '';
  let resolved = false;
  let cancelled = false;
  let cancelTimer = null;
  const warnings = [];

  const cancel = () => {
    if (cancelled || resolved) return;
    cancelled = true;
    try { child.kill('SIGTERM'); } catch (_) { /* ignore */ }
    cancelTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
    }, 5000);
  };

  if (signal) {
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  }

  const promise = new Promise((resolve, reject) => {
    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      stdoutTail = `${stdoutTail}${trimmed}\n`.slice(-TAIL_CAP);
      const stage = _stageForLine(trimmed);
      if (stage && onProgress) {
        try { onProgress({ stage, detail: trimmed, percent: null }); } catch (_) { /* ignore subscriber errors */ }
      }
    };

    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > STDOUT_CAP) {
        warnings.push('stdout exceeded cap; aborting');
        try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
        return;
      }
      stdoutBuf += chunk;
      let newlineIdx;
      while ((newlineIdx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, newlineIdx);
        stdoutBuf = stdoutBuf.slice(newlineIdx + 1);
        handleLine(line);
      }
    });

    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk) => {
      stderrTail = `${stderrTail}${chunk}`.slice(-TAIL_CAP);
      const text = String(chunk).trim();
      if (text && onWarning) {
        try { onWarning(text.slice(-1000)); } catch (_) { /* ignore subscriber errors */ }
      }
    });

    child.on('error', (err) => {
      if (resolved) return;
      resolved = true;
      if (cancelTimer) clearTimeout(cancelTimer);
      err.telemetry = { stderrTail, stdoutTail, outputDir: invocation.outputDir };
      reject(err);
    });

    child.on('close', (exitCode, termSignal) => {
      if (resolved) return;
      resolved = true;
      if (cancelTimer) clearTimeout(cancelTimer);
      if (stdoutBuf.trim()) handleLine(stdoutBuf);

      const telemetry = {
        exitCode,
        signal: termSignal || null,
        stderrTail: stderrTail.trim() || null,
        stdoutTail: stdoutTail.trim() || null,
        outputDir: invocation.outputDir,
        tempDir: invocation.tempDir,
        frameCacheDir: invocation.frameCacheDir,
      };

      try {
        fs.rmSync(invocation.tempDir, { recursive: true, force: true });
      } catch (_) { /* best-effort cleanup */ }

      if (cancelled) {
        resolve({
          status: 'cancelled',
          payload: null,
          memory: null,
          evidence: null,
          warnings,
          finalValidationOk: false,
          analysisStatus: 'cancelled',
          model: DEFAULTS.model,
          telemetry,
        });
        return;
      }

      if (exitCode !== 0) {
        const message = stderrTail.trim() || stdoutTail.trim() || `Lab exited with code ${exitCode}`;
        const err = new Error(message.slice(-2000));
        err.exitCode = exitCode;
        err.telemetry = telemetry;
        err.warnings = warnings;
        reject(err);
        return;
      }

      try {
        const result = _loadResult(invocation.outputDir, provider, model);
        result.warnings = warnings.concat(result.warnings || []);
        result.telemetry = { ...telemetry, ...(result.telemetry || {}) };
        // _loadResult has already read everything it needs (payload, memory,
        // evidence JSON, and the first-frame JPEG bytes) into `result`, and
        // that result has now been committed to the caller via resolve(), so
        // the per-run output dir is safe to reclaim. It's a regeneratable
        // artifact dir, never the source of truth (the DB row is) — DEEP-039.
        try {
          fs.rmSync(invocation.outputDir, { recursive: true, force: true });
        } catch (_) { /* best-effort cleanup; missing dir is not an error */ }
        resolve(result);
      } catch (err) {
        err.telemetry = telemetry;
        err.warnings = warnings;
        reject(err);
      }
    });
  });

  return { pid: child.pid || null, cancel, promise };
}

module.exports = {
  runLabAnalysis,
  _buildInvocation,
  _defaultLabPath,
  _loadResult,
  pruneCreativeAnalysisCaches,
};
