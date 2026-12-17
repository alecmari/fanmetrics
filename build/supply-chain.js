'use strict';

// Shared fail-closed integrity plumbing for the build-time artifact fetchers
// (fetch-media-tools.js, fetch-llama-server.js, fetch-lab-vendor.js).
//
// P0-09 rule, in one sentence: **an artifact with no enforceable pin never
// reaches a distribution build.** Previously each fetcher warned and continued,
// which meant a compromised third-party host (or a MITM) could ship a
// backdoored ffmpeg / llama-server / yt-dlp into every packaged app.
//
// Two axes:
//
//   distribution path  — anything that produces an artifact we hand to a user.
//                        `build/beforeBuild.js` passes `distribution: true`;
//                        CI can force it with FANMETRICS_DISTRIBUTION_BUILD=1.
//                        On this path a missing / blank / malformed pin is a
//                        HARD FAILURE, and the dev escape hatch is REFUSED.
//
//   dev path           — a developer seeding a local tree. Still fails closed by
//                        default; a per-subsystem escape env var (documented on
//                        each fetcher) lets a developer proceed unpinned after
//                        explicitly opting in. That variable has no effect
//                        whatsoever on the distribution path.
//
// Pins are always checked BEFORE any network I/O so a refusal costs nothing and
// is testable without touching the network.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DISTRIBUTION_ENV = 'FANMETRICS_DISTRIBUTION_BUILD';
const HEX64 = /^[0-9a-f]{64}$/;

class SupplyChainError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'SupplyChainError';
    this.code = code || 'SUPPLY_CHAIN_REFUSED';
  }
}

/**
 * Resolve whether this run is producing a distributable artifact.
 * An explicit boolean from the caller always wins over the environment.
 */
function isDistributionBuild(opts = {}) {
  if (typeof opts.distribution === 'boolean') return opts.distribution;
  const raw = process.env[DISTRIBUTION_ENV];
  return raw === '1' || raw === 'true';
}

/**
 * Normalize a user/table supplied digest.
 *
 *   returns null            — nothing supplied (missing / blank / whitespace)
 *   returns 64-hex string   — usable pin
 *   throws SupplyChainError — supplied but not a sha256 (typo, truncation,
 *                             `sha512:` paste, "TODO", …). A malformed pin is
 *                             never silently downgraded to "unpinned".
 */
function parseDigest(raw, label) {
  if (raw === null || raw === undefined) return null;
  let v = String(raw).trim().toLowerCase();
  if (!v) return null;
  if (v.startsWith('sha256:')) v = v.slice(7).trim();
  if (!HEX64.test(v)) {
    throw new SupplyChainError(
      `Malformed SHA256 pin for ${label}: expected 64 lowercase hex characters ` +
      `(optionally prefixed "sha256:"), got ${JSON.stringify(String(raw))}. ` +
      `Refusing to guess.`,
      'SUPPLY_CHAIN_MALFORMED_PIN',
    );
  }
  return v;
}

/**
 * Hard-refuse the dev escape hatch whenever we are on the distribution path.
 * Called at preflight, before pins are even consulted, so a packaged build can
 * never be talked into an unverified artifact by an inherited env var.
 */
function refuseDevEscapeOnDistribution({ escapeEnv, distribution, subsystem }) {
  if (!distribution) return;
  const raw = process.env[escapeEnv];
  if (raw === undefined || String(raw).trim() === '') return;
  throw new SupplyChainError(
    `${subsystem}: ${escapeEnv} is set, but this is a DISTRIBUTION build. ` +
    `The unpinned-artifact escape hatch is developer-only and is refused here. ` +
    `Unset ${escapeEnv} (or drop --distribution / ${DISTRIBUTION_ENV}) and pin the artifact instead.`,
    'SUPPLY_CHAIN_ESCAPE_REFUSED',
  );
}

/**
 * Decide whether an artifact may be fetched given the pin we could resolve.
 *
 * @returns {string|null} the digest to enforce after download, or null when a
 *          developer has explicitly opted into an unpinned dev fetch.
 * @throws  {SupplyChainError} on the distribution path with no pin, or on the
 *          dev path with no pin and no explicit opt-in.
 */
function requirePin({ label, digest, distribution, escapeEnv, subsystem, howToPin }) {
  if (digest) return digest;

  const how = howToPin ? `\n${howToPin}` : '';

  if (distribution) {
    throw new SupplyChainError(
      `${subsystem}: refusing to fetch ${label} — no SHA256 pin is configured and this is a ` +
      `DISTRIBUTION build. An unverified third-party artifact must never be packaged. ` +
      `(${escapeEnv} is developer-only and has no effect here.)${how}`,
      'SUPPLY_CHAIN_UNPINNED',
    );
  }

  const raw = process.env[escapeEnv];
  const optedIn = raw !== undefined && String(raw).trim() !== '' && String(raw).trim() !== '0';
  if (optedIn) {
    console.warn(
      `[${subsystem}] ⚠ ${escapeEnv} set — fetching ${label} WITHOUT integrity verification.\n` +
      `[${subsystem}]   This is a developer-only tree. The same fetch on a distribution build hard-fails.`,
    );
    return null;
  }

  throw new SupplyChainError(
    `${subsystem}: refusing to fetch ${label} — no SHA256 pin is configured. ` +
    `Pin it, or (developer trees only) re-run with ${escapeEnv}=1 to accept an unverified artifact.${how}`,
    'SUPPLY_CHAIN_UNPINNED',
  );
}

/** Streamed sha256 of a file on disk (artifacts here reach hundreds of MB). */
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

// The per-tree provenance marker every fetcher writes. It must be excluded from
// a tree digest: it is where the digest is stored, so including it would be
// circular (writing the marker would change the value the marker records).
const STAGE_MARKER = '.fetch-marker.json';

/**
 * Canonical sha256 of a STAGED DIRECTORY TREE.
 *
 * Why this exists, precisely: a pin describes the DOWNLOADED ARCHIVE, and the
 * archive is deleted once it has been extracted. The staged tree is the
 * archive's *contents* — a different artifact — so the pin can never be
 * compared against it. That left a gap: a marker whose recorded archive digest
 * equals the pin was treated as proof about bytes nobody had ever hashed, so
 * altering a staged binary in place while leaving the marker intact let a
 * distribution build package the altered bytes.
 *
 * This digest is recorded when a tree is staged and re-computed before the tree
 * is reused, which closes that gap. It is NOT a substitute for verifyDownload —
 * the two are different links in the same chain: the pin proves the archive came
 * from the publisher, this proves the staged bytes are still the ones that
 * archive produced.
 *
 * Canonicalisation rules, all load-bearing:
 *  - entries are sorted by relative path, because readdir order is not stable
 *    across filesystems and an unsorted fold digests identical trees differently;
 *  - lstat/readlink, never stat — following a symlink would double-hash a target
 *    that also ships, and would throw on a dangling one;
 *  - the executable bit is folded in, because chmod +x is a meaningful change to
 *    a staged binary that leaves content identical;
 *  - the entry TYPE is folded in, so a symlink cannot be swapped for a regular
 *    file whose content happens to be the link target's path.
 *
 * Returns null when rootDir does not exist.
 */
async function sha256Tree(rootDir, { skip } = {}) {
  if (!fs.existsSync(rootDir)) return null;

  // A symlinked root would be traversed by readdir, silently hashing whatever it
  // points at while claiming to describe rootDir. Refuse rather than resolve.
  if (fs.lstatSync(rootDir).isSymbolicLink()) {
    throw new SupplyChainError(
      `sha256Tree: ${rootDir} is a symlink. A staged tree root must be a real directory — ` +
      'hashing through the link would attest to bytes at a path this digest does not name.',
      'SUPPLY_CHAIN_TREE_ROOT_SYMLINK',
    );
  }

  const entries = [];
  const walk = (absDir, relDir) => {
    for (const dirent of fs.readdirSync(absDir, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${dirent.name}` : dirent.name;
      const abs = path.join(absDir, dirent.name);
      if (typeof skip === 'function' && skip(rel, dirent)) continue;
      if (dirent.isSymbolicLink()) {
        entries.push({ rel, abs, kind: 'L' });
      } else if (dirent.isDirectory()) {
        // Folded in as well as traversed: otherwise adding or removing an empty
        // directory leaves the digest unchanged, and two structurally different
        // trees collide.
        entries.push({ rel, abs, kind: 'D' });
        walk(abs, rel);
      } else if (dirent.isFile()) {
        entries.push({ rel, abs, kind: 'F' });
      } else {
        // A socket, FIFO, or device node has no business in a staged artifact
        // tree. Refuse rather than ignore — ignoring would let one appear
        // WITHOUT changing the digest, which is the opposite of fail-closed.
        throw new SupplyChainError(
          `sha256Tree: refusing to digest ${rel} — unsupported entry type in a staged tree.`,
          'SUPPLY_CHAIN_TREE_UNSUPPORTED_ENTRY',
        );
      }
    }
  };
  walk(rootDir, '');

  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  // Length-prefixed framing. A delimiter-terminated encoding is NOT injective
  // here because both path components and symlink targets are arbitrary byte
  // strings that may contain the delimiter: with newline framing, a tree with
  // symlinks `a -> "x\nb"` and `c -> "d"` folds to the same bytes as one with
  // `a -> "x"` and `"b\nc" -> "d"`, so two different trees share a digest.
  // Prefixing every variable-length field with its byte length removes the
  // ambiguity entirely.
  const hash = crypto.createHash('sha256');
  const field = (value) => {
    const buf = Buffer.from(String(value), 'utf8');
    hash.update(`${buf.length}:`);
    hash.update(buf);
  };

  field(entries.length);
  for (const entry of entries) {
    field(entry.rel);
    field(entry.kind);
    if (entry.kind === 'L') {
      field(fs.readlinkSync(entry.abs));
    } else if (entry.kind === 'F') {
      field((fs.lstatSync(entry.abs).mode & 0o111) ? '1' : '0');
      field(await sha256File(entry.abs));
    }
  }
  return hash.digest('hex');
}

/**
 * Verify a downloaded artifact against its pin, BEFORE anything extracts or
 * executes it. On mismatch the artifact is deleted so a later step cannot pick
 * up the rejected bytes.
 */
async function verifyDownload({ filePath, expected, label, subsystem }) {
  const actual = await sha256File(filePath);
  if (actual !== expected) {
    try { fs.rmSync(filePath, { force: true }); } catch (_) { /* best-effort */ }
    throw new SupplyChainError(
      `${subsystem}: integrity check FAILED for ${label}.\n` +
      `  expected sha256 ${expected}\n` +
      `  actual   sha256 ${actual}\n` +
      `The downloaded artifact was deleted. Either the upstream host was compromised/MITM'd, ` +
      `or the pin is stale — re-derive it from the publisher's own metadata API before touching this build.`,
      'SUPPLY_CHAIN_DIGEST_MISMATCH',
    );
  }
  console.log(`[${subsystem}]   sha256 OK (${label})`);
  return actual;
}

module.exports = {
  DISTRIBUTION_ENV,
  STAGE_MARKER,
  SupplyChainError,
  isDistributionBuild,
  parseDigest,
  refuseDevEscapeOnDistribution,
  requirePin,
  sha256File,
  sha256Tree,
  verifyDownload,
};
