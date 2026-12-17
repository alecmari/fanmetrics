'use strict';

// Creative Analysis model installer.
//
// Drives the existing llama-engine pullModel() for the two GGUF files that
// make up the Gemma 4 E4B IT bundle (weights + vision projector). The engine
// owns the actual download via node-llama-cpp's createModelDownloader; this
// module exists to:
//
//   1. Pin the exact files we want from Hugging Face (repo + immutable
//      revision + sha256 — see constants.js).
//   2. Normalize a single "install" job over two sequential pulls so the
//      renderer can show one progress bar and one Cancel button.
//   3. Track install state independently of the engine's manifest so the
//      first-run prompt has a cheap synchronous check.
//   4. P0-09: VERIFY each artifact's sha256 after download and BEFORE first
//      use. A model is only "installed" once it has been verified against the
//      pin — `isInstalled()` is what gates the sidecar (llama-server.js) and
//      the service (service.js).
//
// What that guarantee actually covers (F-S02, honest statement): every byte
// this module downloads is hashed against the pin before install() can report
// ok, and any file that is missing from disk has its verification record
// dropped at the start of install() so a survivor record can never vouch for a
// replacement. What it does NOT cover: a file substituted IN PLACE after it has
// already been verified — nothing re-hashes at load time, so that residual is
// not detected here. It is recorded in the campaign notes rather than papered
// over; closing it needs a verify-on-load (or a mtime/size tripwire) pass.
//
// Install state is kept in a small JSON file under userData so it survives
// app restarts even if the engine manifest is rebuilt. It records which file
// digest was verified, so a legacy tree installed before this gate existed is
// re-verified once (a hash, not a re-download) rather than trusted.

const path = require('path');
const fs = require('fs');
const { app } = require('electron');
const log = require('electron-log');

const modelStore = require('./model-store');
const { CREATIVE_MODEL, creativeModelHfUri, creativeModelSha256 } = require('./constants');
const { verifyModelArtifact } = require('./model-verify');

let _state = {
  status: 'idle',           // 'idle' | 'downloading' | 'ready' | 'error' | 'cancelled'
  phase: null,              // 'weights' | 'mmproj' | null
  weightsBytes: 0,
  mmprojBytes: 0,
  totalBytes: CREATIVE_MODEL.totalSizeBytes,
  errorMessage: null,
  startedAt: null,
  finishedAt: null,
  // filename → sha256 that was actually verified on disk. A file is only
  // trusted while this matches the current pin, so bumping a pin (or a tampered
  // file) invalidates the record instead of silently inheriting trust.
  verified: {},
};

let _activeJob = null; // { cancel: () => void }
let _broadcaster = null;

function _statePath() {
  return path.join(app.getPath('userData'), 'creative-analysis', 'model-install.json');
}

function _ensureStateDir() {
  const dir = path.dirname(_statePath());
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function _persist() {
  try {
    _ensureStateDir();
    fs.writeFileSync(_statePath(), JSON.stringify(_state, null, 2), 'utf8');
  } catch (err) {
    log.warn('[creative-model-install] persist failed:', err.message);
  }
}

function _restore() {
  try {
    if (!fs.existsSync(_statePath())) return;
    const raw = JSON.parse(fs.readFileSync(_statePath(), 'utf8'));
    if (raw && typeof raw === 'object') {
      _state = { ..._state, ...raw };
      if (!_state.verified || typeof _state.verified !== 'object') _state.verified = {};
      _state.verifying = false;
      // A 'downloading' status from a previous run is stale — the worker
      // process is gone. Reset to idle so the user can restart cleanly.
      if (_state.status === 'downloading') {
        _state.status = 'idle';
        _state.phase = null;
      }
    }
  } catch (err) {
    log.warn('[creative-model-install] restore failed:', err.message);
  }
}

function setBroadcaster(fn) {
  _broadcaster = typeof fn === 'function' ? fn : null;
}

function _scrubForIpc(obj) {
  // Electron 41's structured-clone IPC layer rejects payloads that contain
  // `undefined` ANYWHERE (even at the leaf level) with the cryptic error
  // "Error processing argument at index 1, conversion failure from undefined".
  // Strip undefined values defensively before broadcasting; the renderer
  // happily handles missing keys but explodes on undefined ones.
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    out[k] = v;
  }
  return out;
}

function _emit(extra = {}) {
  if (!_broadcaster) return;
  try {
    // Push the same synthesized receipt returned by the pull/status contract.
    // Raw `_state` omits installed/needsVerification and can therefore make a
    // verified model look unavailable as soon as a progress event arrives.
    const payload = _scrubForIpc({ ...getStatus(), ...extra });
    _broadcaster(payload);
  } catch (err) {
    log.warn('[creative-model-install] _emit failed:', err && err.message);
  }
}

function _modelsDir() {
  return modelStore.getModelsDir();
}

function _filePathFor(file) {
  return path.join(_modelsDir(), file);
}

const _MODEL_FILES = [CREATIVE_MODEL.weights.file, CREATIVE_MODEL.mmproj.file];

function _filesPresent() {
  return _MODEL_FILES.every((f) => fs.existsSync(_filePathFor(f)));
}

// A verification record used to be just the digest string. It now also carries
// the size and mtime the file had when that digest was computed, so a record
// cannot vouch for bytes that have since changed. Legacy string records carry
// no such evidence and are deliberately NOT trusted — the next install() turns
// them into real records with a hash, not a re-download.
function _verifiedRecord(file) {
  const rec = _state.verified && _state.verified[file];
  if (!rec) return null;
  if (typeof rec === 'string') return { sha256: rec, legacy: true };
  return rec;
}

// A file counts as verified only while (a) the digest we recorded still equals
// the digest currently pinned in constants.js, and (b) the artifact on disk is
// still the one that digest was computed from.
//
// (b) is a SYNCHRONOUS tripwire — size + mtime, one stat call — because
// isInstalled() gates the sidecar from the main process and hashing a
// multi-gigabyte GGUF there would freeze the UI. Be honest about what it is
// worth: it reliably catches a replaced, truncated, or half-written artifact,
// and it does NOT stop an attacker who restores the mtime with `touch -r`.
// assertArtifactsStillMatchPin() is the real check, and ensureRunning() awaits
// it once per process before the model is ever handed to the sidecar.
function _isVerified(file) {
  const pin = creativeModelSha256(file);
  if (!pin) return false;
  const rec = _verifiedRecord(file);
  if (!rec || rec.sha256 !== String(pin).toLowerCase()) return false;
  if (rec.legacy) return false;
  try {
    const st = fs.statSync(_filePathFor(file));
    return st.size === rec.size && Math.floor(st.mtimeMs) === Math.floor(rec.mtimeMs);
  } catch (_) {
    return false; // gone or unreadable — not verified
  }
}

// Full re-hash of every model artifact against the current pin. This is the
// check the tripwire above is only an approximation of. It is async and it
// reads gigabytes, so it runs at most once per process: ensureRunning() awaits
// it before the first sidecar spawn, which is the moment the bytes actually get
// executed against.
let _reverifiedThisProcess = false;

async function assertArtifactsStillMatchPin({ force = false, deps } = {}) {
  if (_reverifiedThisProcess && !force) return true;
  if (!_filesPresent()) return false;
  for (const file of _MODEL_FILES) {
    const pin = creativeModelSha256(file);
    if (!pin) return false;
    try {
      await verifyModelArtifact({
        filePath: _filePathFor(file), expectedSha256: pin, label: file,
      }, deps || {});
    } catch (err) {
      // verifyModelArtifact deletes a mismatched artifact. Drop its record too,
      // so isInstalled() goes false instead of pointing at a hole.
      const next = { ...(_state.verified || {}) };
      delete next[file];
      _state.verified = next;
      _persist();
      log.error('[creative-model-install] re-verification FAILED for', file, '-', err && err.message);
      return false;
    }
  }
  _reverifiedThisProcess = true;
  return true;
}

// F-S02: a `verified` record only ever describes bytes that were on disk when
// the hash ran. If the artifact is gone, the record is stale and MUST NOT be
// allowed to vouch for whatever lands in its place (a re-download, a
// hand-dropped file). Drop those entries before install() does anything else.
// Returns the list of files whose trust was revoked (for logging/tests).
function _pruneStaleVerified() {
  const dropped = [];
  const next = { ...(_state.verified || {}) };
  for (const file of Object.keys(next)) {
    if (!fs.existsSync(_filePathFor(file))) {
      delete next[file];
      dropped.push(file);
    }
  }
  if (dropped.length) {
    _state.verified = next;
    log.warn(
      '[creative-model-install] dropped stale verification record(s) for missing file(s):',
      dropped.join(', '),
    );
  }
  return dropped;
}

/**
 * P0-09: "installed" means present AND verified against the pin. Both
 * llama-server.ensureRunning() and the creative-analysis service gate on this,
 * so a present-but-unverified GGUF is never handed to the sidecar.
 */
function isInstalled() {
  return _filesPresent() && _MODEL_FILES.every(_isVerified);
}

// Present on disk but not (yet) proven against the pin — e.g. a tree installed
// before this gate existed, or after a pin bump. install() resolves this with a
// hash, not a re-download.
function needsVerification() {
  return _filesPresent() && !_MODEL_FILES.every(_isVerified);
}

function getStatus() {
  // Same scrub as _emit — `getStatus()` is the return value of an
  // ipcMain.handle, so it crosses IPC and any leaf undefined would trip
  // Electron 41's structured-clone validator.
  const busy = _state.status === 'downloading' || _state.verifying === true;
  if (isInstalled() && !busy) {
    return _scrubForIpc({
      ..._state,
      status: 'ready',
      installed: true,
      weightsPath: _filePathFor(CREATIVE_MODEL.weights.file),
      mmprojPath: _filePathFor(CREATIVE_MODEL.mmproj.file),
    });
  }
  return _scrubForIpc({ ..._state, installed: false, needsVerification: needsVerification() });
}

async function _pullOne(phase, file, expectedBytes) {
  _state.phase = phase;
  _emit();

  const result = await modelStore.pullModel(creativeModelHfUri(file), (p) => {
    if (!p) return;
    const completed = p.completed || 0;
    if (phase === 'weights') _state.weightsBytes = completed;
    else if (phase === 'mmproj') _state.mmprojBytes = completed;
    _emit({
      currentPhaseCompleted: completed,
      currentPhaseTotal: p.total || expectedBytes,
      currentPhasePercent: p.percent,
    });
  });

  if (!result || !result.success) {
    throw new Error(result && result.error ? result.error : `Download failed (${file})`);
  }
  return result.modelPath;
}

/**
 * P0-09: hash `file` against its pin and record the result. Runs after every
 * download and once for any pre-existing file that has never been proven.
 * A mismatch deletes the artifact (inside verifyModelArtifact) and throws.
 *
 * `force` skips the "already verified" short-circuit. install() sets it for
 * every file it just downloaded, so freshly written bytes are ALWAYS hashed —
 * the short-circuit may only ever spare a file that has sat untouched on disk
 * since its own verification.
 */
async function _verifyOne(phase, file, deps, force = false) {
  if (!force && _isVerified(file)) return;
  // NOTE: `status` deliberately stays 'downloading' for the wire — the drawer
  // gate (renderer/social/layout/post-drawer.js, not owned by this unit) only
  // renders progress for that value, and flipping to a new status mid-install
  // would bounce the user back to the "Download model" prompt. The `verifying`
  // flag is the honest signal; a follow-up can give it its own label.
  _state.phase = phase;
  _state.verifying = true;
  _emit({ verifyingFile: file });
  try {
    const { sha256 } = await verifyModelArtifact({
      filePath: _filePathFor(file),
      expectedSha256: creativeModelSha256(file),
      label: file,
    }, deps || {});
    // Record WHAT was verified alongside the digest, so the record can be
    // checked against the artifact later instead of being taken on trust.
    let size = null;
    let mtimeMs = null;
    try {
      const st = fs.statSync(_filePathFor(file));
      size = st.size;
      mtimeMs = Math.floor(st.mtimeMs);
    } catch (_) { /* leave null; _isVerified then refuses */ }
    _state.verified = { ..._state.verified, [file]: { sha256, size, mtimeMs } };
    _state.verifying = false;
    _persist();
  } catch (err) {
    // Never leave a rejected file marked trusted.
    if (_state.verified && _state.verified[file]) {
      const next = { ..._state.verified };
      delete next[file];
      _state.verified = next;
    }
    _state.verifying = false;
    _persist();
    throw err;
  }
}

async function install(opts = {}) {
  // `verifyDeps` is an injection seam for tests (tamper fixtures); production
  // callers never pass it.
  const verifyDeps = opts.verifyDeps || undefined;

  // F-S02: revoke trust for anything that is no longer on disk BEFORE any
  // early-return or carry-forward reads `_state.verified`.
  _pruneStaleVerified();

  if (isInstalled()) {
    _state = { ..._state, status: 'ready', phase: null, errorMessage: null };
    _persist();
    _emit();
    return { ok: true, alreadyInstalled: true };
  }
  if (_state.status === 'downloading') {
    return { ok: false, error: 'A creative-analysis model install is already running.' };
  }

  _state = {
    status: 'downloading',
    phase: 'weights',
    weightsBytes: 0,
    mmprojBytes: 0,
    totalBytes: CREATIVE_MODEL.totalSizeBytes,
    errorMessage: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    verified: _state.verified || {},
  };
  _persist();
  _emit();

  let cancelled = false;
  _activeJob = {
    cancel: () => {
      cancelled = true;
      // node-llama-cpp's createModelDownloader doesn't expose an abort handle
      // here; we mark the state and let the next phase short-circuit. Best-
      // effort cancellation — an in-flight chunk completes, then we stop.
      _state.status = 'cancelled';
      _emit();
    },
  };

  try {
    let pulledWeights = false;
    if (!fs.existsSync(_filePathFor(CREATIVE_MODEL.weights.file))) {
      await _pullOne('weights', CREATIVE_MODEL.weights.file, CREATIVE_MODEL.weights.sizeBytes);
      pulledWeights = true;
    } else {
      _state.weightsBytes = CREATIVE_MODEL.weights.sizeBytes;
    }
    // P0-09: verify BEFORE the next phase and BEFORE anything can load it.
    // F-S02: `force` when we just downloaded — bytes off the wire are never
    // covered by a pre-existing record.
    await _verifyOne('weights', CREATIVE_MODEL.weights.file, verifyDeps, pulledWeights);
    if (cancelled) throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' });

    let pulledMmproj = false;
    if (!fs.existsSync(_filePathFor(CREATIVE_MODEL.mmproj.file))) {
      await _pullOne('mmproj', CREATIVE_MODEL.mmproj.file, CREATIVE_MODEL.mmproj.sizeBytes);
      pulledMmproj = true;
    } else {
      _state.mmprojBytes = CREATIVE_MODEL.mmproj.sizeBytes;
    }
    await _verifyOne('mmproj', CREATIVE_MODEL.mmproj.file, verifyDeps, pulledMmproj);

    _state.status = 'ready';
    _state.phase = null;
    _state.finishedAt = new Date().toISOString();
    _persist();
    _emit();
    return { ok: true };
  } catch (err) {
    _state.status = err.code === 'CANCELLED' ? 'cancelled' : 'error';
    _state.errorMessage = err.message || String(err);
    _state.finishedAt = new Date().toISOString();
    _persist();
    _emit();
    log.error('[creative-model-install] install failed:', err.message);
    return { ok: false, error: _state.errorMessage };
  } finally {
    _activeJob = null;
  }
}

function cancel() {
  if (_activeJob && _state.status === 'downloading') {
    _activeJob.cancel();
    return { ok: true };
  }
  return { ok: false, error: 'No install in progress.' };
}

async function uninstall() {
  if (_state.status === 'downloading') {
    return { ok: false, error: 'Cannot uninstall while installing.' };
  }
  // Refuse — never auto-stop — when the inference sidecar is loaded. If a
  // creative analysis is mid-flight, killing the sidecar to delete its
  // GGUFs would corrupt the active job and lose work. The Settings UI
  // disables Remove while a job is active and surfaces this code as a
  // toast on the rare race where the sidecar is alive but no job is.
  // Lazy-require to avoid a require-cycle at module load.
  let llamaServer = null;
  try { llamaServer = require('./llama-server'); } catch (_) { /* not available in some test contexts */ }
  if (llamaServer && llamaServer.isRunning && llamaServer.isRunning()) {
    return {
      ok: false,
      code: 'SIDECAR_BUSY',
      error: 'A creative analysis is in progress. Cancel it before removing the model.',
    };
  }
  for (const f of [CREATIVE_MODEL.weights.file, CREATIVE_MODEL.mmproj.file]) {
    const p = _filePathFor(f);
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (_) { /* noop */ }
  }
  _state = {
    status: 'idle',
    phase: null,
    weightsBytes: 0,
    mmprojBytes: 0,
    totalBytes: CREATIVE_MODEL.totalSizeBytes,
    errorMessage: null,
    startedAt: null,
    finishedAt: null,
    verified: {},
  };
  _persist();
  _emit();
  return { ok: true };
}

_restore();

module.exports = {
  isInstalled,
  assertArtifactsStillMatchPin,
  needsVerification,
  getStatus,
  install,
  cancel,
  uninstall,
  setBroadcaster,
  // Test seams (P0-09 tamper fixture) — not part of the IPC surface.
  _verifyOne,
  _resetStateForTests: (next) => { _state = { ..._state, ...next }; },
  _getStateForTests: () => ({ ..._state }),
};
