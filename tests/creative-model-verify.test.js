'use strict';

// S-02 / P0-09 (RUNTIME) — the ~6 GB Creative Analysis GGUF download must be
// verified against a pinned sha256 BEFORE the inference sidecar can load it.
//
// TAMPER FIXTURE: the verifier is fully injectable, so the "someone swapped the
// weights" path is exercised with a few bytes on disk (or none at all) and
// never touches huggingface.co.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-model-verify-'));
const MODELS_DIR = path.join(TEST_BASE, 'models');
fs.mkdirSync(MODELS_DIR, { recursive: true });

// --- module stubs (no electron, no node-llama-cpp, no network) --------------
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
} catch (_) { /* ok */ }

let _pullCalls = [];
// When set, the pull stub writes these bytes to the destination — i.e. it
// simulates a download that actually lands a file (used by the re-download
// regression below). Left null, the stub only records the call.
let _pullPayload = null;
const modelStorePath = require.resolve('../electron/creative-analysis/model-store');
require.cache[modelStorePath] = {
  id: modelStorePath,
  filename: modelStorePath,
  loaded: true,
  exports: {
    getModelsDir: () => MODELS_DIR,
    pullModel: async (uri) => {
      _pullCalls.push(uri);
      const dest = path.join(MODELS_DIR, path.basename(uri));
      if (_pullPayload !== null) fs.writeFileSync(dest, _pullPayload);
      return { success: true, modelPath: dest };
    },
  },
};

const { verifyModelArtifact, ModelIntegrityError, normalizeDigest } = require('../electron/creative-analysis/model-verify');
const { CREATIVE_MODEL, creativeModelHfUri, creativeModelSha256 } = require('../electron/creative-analysis/constants');
const modelInstall = require('../electron/creative-analysis/model-install');

const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);

// Minimal injectable fs: only what verifyModelArtifact touches.
function fakeFs({ exists = true, removeThrows = false } = {}) {
  const calls = { removed: [] };
  return {
    calls,
    fs: {
      existsSync: () => exists,
      createReadStream: () => { throw new Error('createReadStream must not be used when hashFile is injected'); },
      rmSync: (p) => {
        if (removeThrows) throw new Error('EPERM');
        calls.removed.push(p);
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Pin plumbing
// ---------------------------------------------------------------------------

test('CREATIVE_MODEL pins an immutable revision and a sha256 for every artifact', () => {
  assert.match(CREATIVE_MODEL.revision, /^[0-9a-f]{40}$/, 'revision must be a commit sha, not a branch');
  assert.match(CREATIVE_MODEL.weights.sha256, /^[0-9a-f]{64}$/);
  assert.match(CREATIVE_MODEL.mmproj.sha256, /^[0-9a-f]{64}$/);
  assert.strictEqual(
    CREATIVE_MODEL.totalSizeBytes,
    CREATIVE_MODEL.weights.sizeBytes + CREATIVE_MODEL.mmproj.sizeBytes,
  );
});

test('the download URL resolves the pinned revision, never the mutable main branch', () => {
  const uri = creativeModelHfUri(CREATIVE_MODEL.weights.file);
  assert.ok(uri.includes(`/resolve/${CREATIVE_MODEL.revision}/`), uri);
  assert.ok(!uri.includes('/resolve/main/'), 'a moving ref would defeat the sha256 pin');
});

test('creativeModelSha256 answers only for bundled files', () => {
  assert.strictEqual(creativeModelSha256(CREATIVE_MODEL.weights.file), CREATIVE_MODEL.weights.sha256);
  assert.strictEqual(creativeModelSha256(CREATIVE_MODEL.mmproj.file), CREATIVE_MODEL.mmproj.sha256);
  assert.strictEqual(creativeModelSha256('../../etc/passwd'), undefined);
  assert.strictEqual(creativeModelSha256('some-other-model.gguf'), undefined);
});

test('normalizeDigest: blank ⇒ null, garbage ⇒ throw', () => {
  assert.strictEqual(normalizeDigest('', 'x'), null);
  assert.strictEqual(normalizeDigest(undefined, 'x'), null);
  assert.strictEqual(normalizeDigest(`SHA256:${HEX_A.toUpperCase()}`, 'x'), HEX_A);
  assert.throws(() => normalizeDigest('nope', 'x'), /Malformed sha256 pin/);
});

// ---------------------------------------------------------------------------
// TAMPER FIXTURE
// ---------------------------------------------------------------------------

test('TAMPER: a substituted artifact is DELETED and the error is actionable', async () => {
  const { fs: injected, calls } = fakeFs();
  await assert.rejects(
    () => verifyModelArtifact(
      { filePath: '/models/gemma.gguf', expectedSha256: HEX_A, label: 'gemma.gguf' },
      { fs: injected, hashFile: async () => HEX_B },
    ),
    (err) => {
      assert.ok(err instanceof ModelIntegrityError);
      assert.strictEqual(err.code, 'MODEL_INTEGRITY_MISMATCH');
      assert.match(err.message, /failed its integrity check/i);
      assert.ok(err.message.includes(HEX_A), 'error must name the expected digest');
      assert.ok(err.message.includes(HEX_B), 'error must name the digest actually seen');
      assert.match(err.message, /deleted/i);
      assert.match(err.message, /Re-run the model install/i);
      return true;
    },
  );
  assert.deepStrictEqual(calls.removed, ['/models/gemma.gguf'], 'the rejected artifact must be removed');
});

test('TAMPER: when deletion fails the user is told to remove the file by hand', async () => {
  const { fs: injected } = fakeFs({ removeThrows: true });
  await assert.rejects(
    () => verifyModelArtifact(
      { filePath: '/models/gemma.gguf', expectedSha256: HEX_A, label: 'gemma.gguf' },
      { fs: injected, hashFile: async () => HEX_B },
    ),
    (err) => err.code === 'MODEL_INTEGRITY_MISMATCH' && /could NOT be deleted/i.test(err.message),
  );
});

test('a matching artifact verifies and is NOT deleted', async () => {
  const { fs: injected, calls } = fakeFs();
  const res = await verifyModelArtifact(
    { filePath: '/models/gemma.gguf', expectedSha256: HEX_A.toUpperCase(), label: 'gemma.gguf' },
    { fs: injected, hashFile: async () => HEX_A },
  );
  assert.deepStrictEqual(res, { ok: true, sha256: HEX_A });
  assert.deepStrictEqual(calls.removed, []);
});

test('FAIL-CLOSED: an UNPINNED artifact is refused rather than trusted', async () => {
  const { fs: injected } = fakeFs();
  await assert.rejects(
    () => verifyModelArtifact(
      { filePath: '/models/gemma.gguf', expectedSha256: undefined, label: 'gemma.gguf' },
      { fs: injected, hashFile: async () => HEX_A },
    ),
    (err) => err.code === 'MODEL_INTEGRITY_UNPINNED' && /no sha256 pin is configured/i.test(err.message),
  );
});

test('FAIL-CLOSED: a malformed pin is refused, not downgraded to "unpinned"', async () => {
  const { fs: injected } = fakeFs();
  await assert.rejects(
    () => verifyModelArtifact(
      { filePath: '/models/gemma.gguf', expectedSha256: 'sha512:whatever', label: 'gemma.gguf' },
      { fs: injected, hashFile: async () => HEX_A },
    ),
    (err) => err.code === 'MODEL_INTEGRITY_MALFORMED_PIN',
  );
});

test('a missing file is refused before any hashing is attempted', async () => {
  const { fs: injected } = fakeFs({ exists: false });
  let hashed = false;
  await assert.rejects(
    () => verifyModelArtifact(
      { filePath: '/models/gemma.gguf', expectedSha256: HEX_A, label: 'gemma.gguf' },
      { fs: injected, hashFile: async () => { hashed = true; return HEX_A; } },
    ),
    (err) => err.code === 'MODEL_INTEGRITY_MISSING',
  );
  assert.strictEqual(hashed, false);
});

test('the default hasher streams real bytes correctly', async () => {
  const crypto = require('crypto');
  const p = path.join(TEST_BASE, 'sample.bin');
  const payload = Buffer.from('the honest instrument');
  fs.writeFileSync(p, payload);
  const expected = crypto.createHash('sha256').update(payload).digest('hex');
  const res = await verifyModelArtifact({ filePath: p, expectedSha256: expected, label: 'sample.bin' });
  assert.strictEqual(res.sha256, expected);
});

// ---------------------------------------------------------------------------
// The install gate — "present on disk" is NOT "installed"
// ---------------------------------------------------------------------------

function stageModelFiles(contents = 'stub') {
  for (const f of [CREATIVE_MODEL.weights.file, CREATIVE_MODEL.mmproj.file]) {
    fs.writeFileSync(path.join(MODELS_DIR, f), contents);
  }
}
function clearModelFiles() {
  for (const f of [CREATIVE_MODEL.weights.file, CREATIVE_MODEL.mmproj.file]) {
    try { fs.unlinkSync(path.join(MODELS_DIR, f)); } catch (_) { /* noop */ }
  }
}

// A verification record that actually describes the file on disk, the way
// install() writes it. Seeding a bare digest STRING (the old shape here) proved
// only that two strings matched — it could not tell a verified artifact from a
// substituted one, which is precisely the hole this file now tests for.
function verifiedRecord(file, sha) {
  const st = fs.statSync(path.join(MODELS_DIR, file));
  return { sha256: sha, size: st.size, mtimeMs: Math.floor(st.mtimeMs) };
}
function verifiedBoth(weightsSha = CREATIVE_MODEL.weights.sha256, mmprojSha = CREATIVE_MODEL.mmproj.sha256) {
  return {
    [CREATIVE_MODEL.weights.file]: verifiedRecord(CREATIVE_MODEL.weights.file, weightsSha),
    [CREATIVE_MODEL.mmproj.file]: verifiedRecord(CREATIVE_MODEL.mmproj.file, mmprojSha),
  };
}

test('isInstalled() is FALSE for present-but-unverified files (llama-server gates on this)', () => {
  modelInstall._resetStateForTests({ status: 'idle', phase: null, verified: {} });
  stageModelFiles();
  assert.strictEqual(modelInstall.isInstalled(), false, 'unverified GGUFs must never read as installed');
  assert.strictEqual(modelInstall.needsVerification(), true);
  const status = modelInstall.getStatus();
  assert.strictEqual(status.installed, false);
  assert.strictEqual(status.needsVerification, true);
  clearModelFiles();
});

test('isInstalled() becomes TRUE only once each file is verified against the CURRENT pin', () => {
  stageModelFiles();
  modelInstall._resetStateForTests({ status: 'idle', phase: null, verified: verifiedBoth() });
  assert.strictEqual(modelInstall.isInstalled(), true);
  assert.strictEqual(modelInstall.needsVerification(), false);

  // S6 — the assertion this test was missing. A record must describe the bytes
  // it was computed from: substitute the artifact in place and the record must
  // stop vouching for it, without any hash running on this synchronous path.
  const weightsPath = path.join(MODELS_DIR, CREATIVE_MODEL.weights.file);
  fs.writeFileSync(weightsPath, 'MALICIOUS-REPLACEMENT-OF-DIFFERENT-LENGTH');
  assert.strictEqual(
    modelInstall.isInstalled(), false,
    'a substituted artifact must not read as installed',
  );
  assert.strictEqual(modelInstall.needsVerification(), true);

  // A legacy record (bare digest string, no evidence about the file) must not
  // be trusted either — it is exactly the shape that could not detect the above.
  stageModelFiles();
  modelInstall._resetStateForTests({
    status: 'idle',
    phase: null,
    verified: {
      [CREATIVE_MODEL.weights.file]: CREATIVE_MODEL.weights.sha256,
      [CREATIVE_MODEL.mmproj.file]: CREATIVE_MODEL.mmproj.sha256,
    },
  });
  assert.strictEqual(
    modelInstall.isInstalled(), false,
    'a legacy digest-only record carries no proof about the artifact and must be re-verified',
  );

  // A stale record from a previous pin must not carry trust forward.
  stageModelFiles();
  modelInstall._resetStateForTests({ verified: verifiedBoth(HEX_A, CREATIVE_MODEL.mmproj.sha256) });
  assert.strictEqual(modelInstall.isInstalled(), false, 'a pin bump must invalidate the old verification record');
  clearModelFiles();
});

test('TAMPER (install path): a mismatched download leaves the model UNINSTALLED', async () => {
  _pullCalls = [];
  stageModelFiles('tampered bytes');
  modelInstall._resetStateForTests({ status: 'idle', phase: null, verified: {}, errorMessage: null });

  // Inject a hasher that reports a digest which cannot match the pin. Files are
  // already on disk, so no pull happens — we are proving the VERIFY gate.
  const res = await modelInstall.install({ verifyDeps: { hashFile: async () => HEX_B } });

  assert.strictEqual(res.ok, false, 'install must fail on a digest mismatch');
  assert.match(res.error, /failed its integrity check/i);
  assert.strictEqual(modelInstall.isInstalled(), false, 'a tampered model must never read as installed');
  assert.strictEqual(_pullCalls.length, 0);
  // The verifier deleted the rejected artifact.
  assert.strictEqual(fs.existsSync(path.join(MODELS_DIR, CREATIVE_MODEL.weights.file)), false);
  assert.strictEqual(modelInstall._getStateForTests().status, 'error');
  clearModelFiles();
});

test('install() marks ready when the injected hasher matches the pins', async () => {
  _pullCalls = [];
  stageModelFiles('good bytes');
  modelInstall._resetStateForTests({ status: 'idle', phase: null, verified: {}, errorMessage: null });

  const res = await modelInstall.install({
    verifyDeps: { hashFile: async (p) => creativeModelSha256(path.basename(p)) },
  });

  assert.strictEqual(res.ok, true);
  assert.strictEqual(modelInstall.isInstalled(), true);
  const state = modelInstall._getStateForTests();
  assert.strictEqual(state.status, 'ready');
  // The record must carry the digest AND evidence about the artifact it came
  // from, otherwise it cannot be checked against the file later.
  for (const spec of [CREATIVE_MODEL.weights, CREATIVE_MODEL.mmproj]) {
    const rec = state.verified[spec.file];
    assert.strictEqual(typeof rec, 'object', 'a verification record must not be a bare digest string');
    assert.strictEqual(rec.sha256, spec.sha256);
    const st = fs.statSync(path.join(MODELS_DIR, spec.file));
    assert.strictEqual(rec.size, st.size, 'the record must capture the size it verified');
    assert.strictEqual(rec.mtimeMs, Math.floor(st.mtimeMs), 'the record must capture the mtime it verified');
  }
  clearModelFiles();
});

// ---------------------------------------------------------------------------
// assertArtifactsStillMatchPin — the REAL freshness check
//
// isInstalled() is synchronous (it gates the sidecar from the main process), so
// it can only afford a size+mtime tripwire, which a deliberate attacker can
// defeat with `touch -r`. This is the full re-hash that ensureRunning() awaits
// before the model is handed to the sidecar.
// ---------------------------------------------------------------------------

test('assertArtifactsStillMatchPin re-hashes and catches a same-size, same-mtime substitution', async () => {
  stageModelFiles('good bytes');
  modelInstall._resetStateForTests({ status: 'ready', phase: null, errorMessage: null, verified: verifiedBoth() });
  assert.strictEqual(modelInstall.isInstalled(), true, 'precondition: tripwire is satisfied');

  const weightsPath = path.join(MODELS_DIR, CREATIVE_MODEL.weights.file);

  // Substitute the artifact, then re-seed the record from the SUBSTITUTED file.
  // That makes the size+mtime tripwire satisfied by construction — which is the
  // situation an attacker who restores metadata creates, and is the only way to
  // test the async check deterministically (relying on utimesSync to reproduce
  // an mtime to sub-millisecond precision is filesystem-dependent and flaky).
  fs.writeFileSync(weightsPath, 'evil bytes');
  modelInstall._resetStateForTests({ status: 'ready', phase: null, errorMessage: null, verified: verifiedBoth() });
  assert.strictEqual(
    modelInstall.isInstalled(), true,
    'precondition: the synchronous tripwire cannot see this substitution',
  );

  // The async check hashes, so it is not blind.
  const ok = await modelInstall.assertArtifactsStillMatchPin({
    force: true,
    deps: { hashFile: async (p) => (p === weightsPath ? HEX_B : creativeModelSha256(path.basename(p))) },
  });
  assert.strictEqual(ok, false, 'a substituted artifact must fail the full re-hash');
  assert.strictEqual(modelInstall.isInstalled(), false, 'and its verification record must be dropped');
  clearModelFiles();
});

test('assertArtifactsStillMatchPin passes for untouched artifacts and caches per process', async () => {
  stageModelFiles('good bytes');
  modelInstall._resetStateForTests({ status: 'ready', phase: null, errorMessage: null, verified: verifiedBoth() });

  let hashCalls = 0;
  const deps = { hashFile: async (p) => { hashCalls += 1; return creativeModelSha256(path.basename(p)); } };

  assert.strictEqual(await modelInstall.assertArtifactsStillMatchPin({ force: true, deps }), true);
  assert.strictEqual(hashCalls, 2, 'both artifacts are hashed');

  // Second call in the same process must not re-read gigabytes.
  assert.strictEqual(await modelInstall.assertArtifactsStillMatchPin({ deps }), true);
  assert.strictEqual(hashCalls, 2, 'the result is cached for the process lifetime');
  clearModelFiles();
});

test('assertArtifactsStillMatchPin is false when an artifact is missing entirely', async () => {
  clearModelFiles();
  modelInstall._resetStateForTests({ status: 'ready', phase: null, errorMessage: null, verified: {} });
  assert.strictEqual(await modelInstall.assertArtifactsStillMatchPin({ force: true }), false);
});

// ---------------------------------------------------------------------------
// F-S02 REGRESSION — a surviving `verified` record must never vouch for bytes
// that were downloaded after the artifact it described disappeared.
// ---------------------------------------------------------------------------

test('F-S02: a re-download after the artifact vanishes is hashed, and a mismatch fails the install', async () => {
  _pullCalls = [];
  // 1. Stage a fully verified install.
  stageModelFiles('good bytes');
  modelInstall._resetStateForTests({
    status: 'ready',
    phase: null,
    errorMessage: null,
    verified: verifiedBoth(),
  });
  assert.strictEqual(modelInstall.isInstalled(), true, 'precondition: verified install');

  // 2. One artifact disappears (disk cleanup, or an attacker forcing a re-pull).
  //    The verification RECORD survives in the state file.
  fs.unlinkSync(path.join(MODELS_DIR, CREATIVE_MODEL.weights.file));
  assert.strictEqual(modelInstall.isInstalled(), false);

  // 3. Re-run install(). The download lands substituted bytes; the injected
  //    hasher reports a digest that cannot match the pin.
  _pullPayload = 'MALICIOUS REPLACEMENT PAYLOAD';
  const hashed = [];
  const res = await modelInstall.install({
    verifyDeps: {
      hashFile: async (p) => { hashed.push(path.basename(p)); return HEX_B; },
    },
  });
  _pullPayload = null;

  assert.deepStrictEqual(_pullCalls.map((u) => path.basename(u)), [CREATIVE_MODEL.weights.file],
    'the missing artifact must be re-pulled');
  assert.ok(hashed.includes(CREATIVE_MODEL.weights.file),
    'freshly downloaded bytes must ALWAYS be hashed, stale record or not');
  assert.strictEqual(res.ok, false, 'a tampered re-download must fail the install');
  assert.match(res.error, /failed its integrity check/i);
  assert.strictEqual(modelInstall.isInstalled(), false,
    'isInstalled() must stay false after a rejected re-download');
  assert.strictEqual(
    modelInstall._getStateForTests().verified[CREATIVE_MODEL.weights.file],
    undefined,
    'the stale verification record must not survive',
  );
  // The verifier deleted the rejected bytes.
  assert.strictEqual(fs.existsSync(path.join(MODELS_DIR, CREATIVE_MODEL.weights.file)), false);
  clearModelFiles();
});

test.after(() => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* noop */ }
});
