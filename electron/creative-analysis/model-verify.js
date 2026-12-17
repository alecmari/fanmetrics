'use strict';

// Runtime integrity gate for the Creative Analysis GGUF artifacts.
//
// P0-09 / RUNTIME: constants.js resolves ~6 GB of model weights from
// huggingface.co and node-llama-cpp's downloader writes them straight into the
// models directory, after which llama-server dlopens/mmaps them. Nothing checked
// what actually landed. A compromised mirror, a hijacked repo revision, or a
// MITM on the CDN could substitute a crafted GGUF that the sidecar then parses.
//
// This module is the fail-closed chokepoint: every artifact is hashed against a
// pin from CREATIVE_MODEL BEFORE it is used, and a mismatch DELETES the file so
// the next run cannot pick up the rejected bytes.
//
// Everything is injectable (`deps`) so the tamper path is testable without ever
// downloading anything — see tests/creative-model-verify.test.js.

const nodeFs = require('fs');
const nodeCrypto = require('crypto');

const HEX64 = /^[0-9a-f]{64}$/;

class ModelIntegrityError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ModelIntegrityError';
    this.code = code || 'MODEL_INTEGRITY_FAILED';
  }
}

/** null for missing/blank; lowercase hex for a usable pin; throws on garbage. */
function normalizeDigest(raw, label) {
  if (raw === null || raw === undefined) return null;
  let v = String(raw).trim().toLowerCase();
  if (!v) return null;
  if (v.startsWith('sha256:')) v = v.slice(7).trim();
  if (!HEX64.test(v)) {
    throw new ModelIntegrityError(
      `Malformed sha256 pin for ${label}: expected 64 hex characters, got ${JSON.stringify(String(raw))}.`,
      'MODEL_INTEGRITY_MALFORMED_PIN',
    );
  }
  return v;
}

/** Streamed sha256 — these files are multi-gigabyte; never read them whole. */
function _defaultHashFile(filePath, fs) {
  return new Promise((resolve, reject) => {
    const hash = nodeCrypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Verify one downloaded model artifact against its pin.
 *
 * @param {object}  spec
 * @param {string}  spec.filePath       absolute path to the artifact on disk
 * @param {string}  spec.expectedSha256 pinned digest (from CREATIVE_MODEL)
 * @param {string}  spec.label          human label used in errors
 * @param {object} [deps]               injection seam for tests
 * @param {object} [deps.fs]            fs-like: existsSync, createReadStream, rmSync
 * @param {Function} [deps.hashFile]    (filePath, fs) => Promise<hex>
 * @returns {Promise<{ok: true, sha256: string}>}
 * @throws  {ModelIntegrityError} on a missing pin, a missing file, or a
 *          mismatch. On mismatch the artifact is removed first.
 */
async function verifyModelArtifact({ filePath, expectedSha256, label }, deps = {}) {
  const fs = deps.fs || nodeFs;
  const hashFile = deps.hashFile || _defaultHashFile;
  const name = label || filePath;

  const expected = normalizeDigest(expectedSha256, name);
  if (!expected) {
    // Fail-closed: an unpinned artifact is never "probably fine".
    throw new ModelIntegrityError(
      `Refusing to use ${name}: no sha256 pin is configured for it. ` +
      `Populate CREATIVE_MODEL.<artifact>.sha256 in electron/creative-analysis/constants.js from the ` +
      `Hugging Face paths-info API for the pinned revision, then reinstall the model.`,
      'MODEL_INTEGRITY_UNPINNED',
    );
  }

  if (!fs.existsSync(filePath)) {
    throw new ModelIntegrityError(
      `Refusing to use ${name}: the file is missing at ${filePath}. Reinstall the Creative Analysis model.`,
      'MODEL_INTEGRITY_MISSING',
    );
  }

  const actual = await hashFile(filePath, fs);
  if (String(actual).toLowerCase() !== expected) {
    let removed = false;
    try {
      fs.rmSync(filePath, { force: true });
      removed = true;
    } catch (_) { /* best-effort; the error below still refuses the artifact */ }
    throw new ModelIntegrityError(
      `Creative Analysis model file failed its integrity check.\n` +
      `  file     ${name}\n` +
      `  expected sha256 ${expected}\n` +
      `  actual   sha256 ${String(actual).toLowerCase()}\n` +
      (removed
        ? `The corrupted/substituted file was deleted. `
        : `The file could NOT be deleted — remove ${filePath} by hand before retrying. `) +
      `Re-run the model install; if it fails again, do not use Creative Analysis and report it — ` +
      `a repeatable mismatch means the download source, not your disk, is wrong.`,
      'MODEL_INTEGRITY_MISMATCH',
    );
  }

  return { ok: true, sha256: expected };
}

module.exports = {
  ModelIntegrityError,
  verifyModelArtifact,
  normalizeDigest,
  _defaultHashFile,
};
