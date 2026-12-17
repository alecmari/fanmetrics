'use strict';

// PLAN-SYNC-1.7 (owner decision 2026-09-30): editions are NOT encrypted, but the
// writer device signs the exact gzipped bytes with its ed25519 key
// (electron/shared/device-crypto.js generateDeviceKeys: signPrivPkcs8 = base64
// PKCS#8 DER, signPub = base64url raw 32 bytes = devices.public_key). The reader
// verifies against the writer_public_key edition_heads_since returns.

const crypto = require('crypto');

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function sigError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// base64 or base64url -> Buffer
function decodeB64(value) {
  if (typeof value !== 'string' || !value) return null;
  const std = value.replace(/-/g, '+').replace(/_/g, '/');
  try { return Buffer.from(std, 'base64'); } catch (_) { return null; }
}

function privateKeyOf(signPrivPkcs8) {
  if (signPrivPkcs8 && typeof signPrivPkcs8 === 'object' && signPrivPkcs8.type === 'private') return signPrivPkcs8;
  const der = decodeB64(signPrivPkcs8);
  if (!der) throw sigError('E_EDITION_SIGNING_KEY', 'no device signing key');
  try { return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }); } catch (_) {
    throw sigError('E_EDITION_SIGNING_KEY', 'device signing key is unreadable');
  }
}

function publicKeyOf(publicKey) {
  const raw = decodeB64(publicKey);
  if (!raw) throw sigError('E_EDITION_SIGNATURE', 'writer public key is missing');
  const der = raw.length === 32 ? Buffer.concat([ED25519_SPKI_PREFIX, raw]) : raw;
  try { return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }); } catch (_) {
    throw sigError('E_EDITION_SIGNATURE', 'writer public key is unreadable');
  }
}

/** Sign bytes; returns base64 of the 64-byte ed25519 signature. */
function signEdition(bytes, signPrivPkcs8) {
  return crypto.sign(null, bytes, privateKeyOf(signPrivPkcs8)).toString('base64');
}

/** True only for a 64-byte ed25519 signature of exactly these bytes by that key. */
function verifyEdition(bytes, signatureB64, publicKey) {
  const sig = decodeB64(signatureB64);
  if (!sig || sig.length !== 64) return false;
  let key;
  try { key = publicKeyOf(publicKey); } catch (_) { return false; }
  try { return crypto.verify(null, bytes, key, sig); } catch (_) { return false; }
}

module.exports = { signEdition, verifyEdition, publicKeyOf, privateKeyOf };
