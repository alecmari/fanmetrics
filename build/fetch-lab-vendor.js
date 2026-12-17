#!/usr/bin/env node
'use strict';

// Installs the lab's required Python deps (yt-dlp + anything pip pulls in)
// into a vendored, importable site-packages-style directory at
// electron/creative-analysis/lab-vendor/.
//
// Two callers:
//
//   1. electron-builder beforeBuild — invoked from build/beforeBuild.js so
//      packaged builds always carry yt-dlp, regardless of what's installed
//      on the developer's machine.
//
//   2. Developers — `node build/fetch-lab-vendor.js` (or
//      `npm run fetch:lab-vendor`) to seed a local dev tree.
//
// The installed package is platform-independent (yt-dlp is pure Python with
// no required C-ext deps in modern releases — see its pyproject.toml). The
// runtime injection happens in electron/creative-analysis/local-lab-provider.js,
// which prepends this directory to PYTHONPATH when spawning the lab.
//
// Network model (P0-09): this used to run `pip install yt-dlp` with no version
// pin and no hash checking — i.e. whatever PyPI served at build time, executed
// inside the shipped app. It is now FAIL-CLOSED:
//
//   • EXACT version pin (never `latest`). YT_DLP_VERSION may override it, but
//     only to another version that carries pinned hashes here.
//   • pip runs with --require-hashes against a generated requirements file, so
//     pip itself refuses any artifact whose sha256 is not in YT_DLP_HASHES —
//     including any transitive dependency a future release might add (which
//     would have no hash entry and therefore hard-fail rather than sneak in).
//   • Distribution builds (build/beforeBuild.js, or
//     FANMETRICS_DISTRIBUTION_BUILD=1) HARD-FAIL when the requested
//     version has no hashes, and refuse LAB_VENDOR_ALLOW_UNPINNED.
//   • Developer trees fail closed too, with an explicit opt-in escape hatch.
//
// ── Repinning a new yt-dlp version (no packages downloaded) ─────────────────
//   curl -sS https://pypi.org/pypi/yt-dlp/<VERSION>/json \
//     | jq -r '.urls[] | "\(.filename)  sha256:\(.digests.sha256)"'
// Add every distributed file (wheel + sdist) for that version to YT_DLP_HASHES.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  isDistributionBuild,
  refuseDevEscapeOnDistribution,
  requirePin,
  sha256Tree,
  STAGE_MARKER,
} = require('./supply-chain');

// Only the marker is excluded from the vendored tree's digest — it stores the
// digest, so including it would be circular.
//
// Python bytecode is deliberately NOT excluded. An earlier version skipped
// `__pycache__/` and `*.pyc` to avoid a re-install loop (pip runs --no-compile,
// but nothing sets PYTHONDONTWRITEBYTECODE and local-lab-provider.js spawns the
// lab with PYTHONPATH pointed here, so running the lab writes bytecode into the
// vendored tree). That exclusion was a hole: .pyc files are executable import
// inputs and ARE packaged, so anything skipped by the digest could be swapped
// for malicious bytecode while the tree still counted as intact. They are pruned
// instead of skipped — see _pruneBytecode.
const _skipVendorNoise = (rel) => rel === STAGE_MARKER;

// Delete Python bytecode from the vendored tree. Runs before the tree is
// digested and before it is reused, so the digest covers every file that will
// actually ship, and a developer who ran the lab locally does not trigger an
// endless re-install. Bytecode is regenerable by construction — deleting it is
// always safe, and it is exactly what --no-compile intended.
function _pruneBytecode(root) {
  let removed = 0;
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === '__pycache__') {
          try { fs.rmSync(abs, { recursive: true, force: true }); removed += 1; } catch (_) { /* best-effort */ }
        } else {
          walk(abs);
        }
      } else if (e.isFile() && e.name.endsWith('.pyc')) {
        try { fs.rmSync(abs, { force: true }); removed += 1; } catch (_) { /* best-effort */ }
      }
    }
  };
  walk(root);
  if (removed) console.log(`[fetch-lab-vendor] pruned ${removed} bytecode artifact(s) before hashing`);
  return removed;
}

// ----------------------------------------------------------------------------
// Configuration
// ----------------------------------------------------------------------------

const SUBSYSTEM = 'fetch-lab-vendor';
const ESCAPE_ENV = 'LAB_VENDOR_ALLOW_UNPINNED';

// Exact yt-dlp version installed into the vendored tree. `latest` is REFUSED —
// an unpinned resolve is exactly the hole P0-09 closes. The lab's
// pyproject.toml lower bound (yt-dlp>=2025.1.15) still applies.
const DEFAULT_YT_DLP_VERSION = process.env.YT_DLP_VERSION || '2026.7.4';

// sha256 of every file PyPI distributes for a pinned version, taken from the
// official PyPI JSON API (`.urls[].digests.sha256`). pip enforces these via
// --require-hashes; both wheel and sdist are listed so pip may pick either.
//
//   provenance: pypi.org/pypi/yt-dlp/json — 2026-07-27
const YT_DLP_HASHES = Object.freeze({
  '2026.7.4': Object.freeze([
    // yt_dlp-2026.7.4-py3-none-any.whl
    'sha256:f11f2b11d5a8ac4059f9bdf29fa4407dc7c6bb00c5097e95ca22a7a9db518266',
    // yt_dlp-2026.7.4.tar.gz
    'sha256:b094813404f87a9dd2186f00815231df32e5fd8a5403be0f807b3bb2d21a4432',
  ]),
});

const _PIN_HOWTO =
  `  Pin it by adding the version's PyPI digests to YT_DLP_HASHES in build/fetch-lab-vendor.js:\n` +
  `    curl -sS https://pypi.org/pypi/yt-dlp/<version>/json | jq -r '.urls[] | "\\(.filename)  sha256:\\(.digests.sha256)"'`;

const REPO_ROOT = path.resolve(__dirname, '..');
const VENDOR_DIR = path.join(REPO_ROOT, 'electron', 'creative-analysis', 'lab-vendor');

// ----------------------------------------------------------------------------
// CLI parsing
// ----------------------------------------------------------------------------

function _parseFlags(argv) {
  const flags = {};
  for (const arg of argv) {
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const val = eq === -1 ? true : arg.slice(eq + 1);
      flags[key] = val;
    }
  }
  return flags;
}

// ----------------------------------------------------------------------------
// Filesystem helpers
// ----------------------------------------------------------------------------

function _markerPath() {
  return path.join(VENDOR_DIR, '.fetch-marker.json');
}

function _readMarker() {
  try {
    return JSON.parse(fs.readFileSync(_markerPath(), 'utf8'));
  } catch (_) {
    return null;
  }
}

function _writeMarker(marker) {
  fs.writeFileSync(_markerPath(), JSON.stringify(marker, null, 2), 'utf8');
}

function _ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function _resolvePython() {
  if (process.env.FANMETRICS_PYTHON) return process.env.FANMETRICS_PYTHON;
  return process.platform === 'win32' ? 'python' : 'python3';
}

// Read installed yt-dlp version from its dist-info METADATA file. The file
// shape is RFC 822 / email-style headers; we only need the Version line.
function _readInstalledVersion() {
  if (!fs.existsSync(VENDOR_DIR)) return null;
  for (const entry of fs.readdirSync(VENDOR_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^yt[_-]dlp-.+\.dist-info$/i.test(entry.name)) continue;
    const meta = path.join(VENDOR_DIR, entry.name, 'METADATA');
    if (!fs.existsSync(meta)) continue;
    const text = fs.readFileSync(meta, 'utf8');
    const m = text.match(/^Version:\s*(\S+)/m);
    if (m) return m[1];
  }
  return null;
}

// ----------------------------------------------------------------------------
// Pin resolution
// ----------------------------------------------------------------------------

const _EXACT_VERSION_RE = /^\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$/;

/**
 * Preflight: resolve the hashes this install will need, BEFORE pip runs.
 * Throws (fail-closed) on `latest`, on a non-exact spec, on a version with no
 * pinned hashes for a distribution build, or when the dev escape hatch is being
 * smuggled into a distribution build.
 *
 * @returns {{distribution: boolean, version: string, hashes: string[]|null}}
 */
function assertLabVendorPins({ version, distribution } = {}) {
  const requested = String(version || DEFAULT_YT_DLP_VERSION).trim();
  const dist = isDistributionBuild({ distribution });
  refuseDevEscapeOnDistribution({ escapeEnv: ESCAPE_ENV, distribution: dist, subsystem: SUBSYSTEM });

  // `latest` is refused on EVERY path — there is no version to hash, so there is
  // nothing pip could verify, and the escape hatch cannot conjure one.
  if (!requested || requested.toLowerCase() === 'latest') {
    throw new Error(
      `${SUBSYSTEM}: refusing to install yt-dlp at "${requested || '(empty)'}". ` +
      `An unpinned resolve cannot be hash-verified. Set YT_DLP_VERSION=<exact version> ` +
      `(one that is pinned in YT_DLP_HASHES).\n${_PIN_HOWTO}`,
    );
  }
  if (!_EXACT_VERSION_RE.test(requested)) {
    throw new Error(
      `${SUBSYSTEM}: refusing to install yt-dlp at "${requested}" — not an exact release version ` +
      `(expected YYYY.M.D). Ranges and specifiers cannot be hash-pinned.\n${_PIN_HOWTO}`,
    );
  }

  const pinned = YT_DLP_HASHES[requested];
  const hashes = Array.isArray(pinned) && pinned.length ? pinned.slice() : null;

  // Reuse the shared refusal policy so the distribution/dev/escape semantics are
  // identical to the binary fetchers.
  const allowed = requirePin({
    label: `yt-dlp==${requested}`,
    digest: hashes ? 'pinned' : null,
    distribution: dist,
    escapeEnv: ESCAPE_ENV,
    subsystem: SUBSYSTEM,
    howToPin: _PIN_HOWTO,
  });

  return { distribution: dist, version: requested, hashes: allowed ? hashes : null };
}

// Render a pip requirements file that pins the exact version and every accepted
// artifact digest. --require-hashes makes pip reject anything else, including an
// unhashed transitive dependency introduced by a future yt-dlp release.
function _renderRequirements(version, hashes) {
  const lines = [
    '# GENERATED by build/fetch-lab-vendor.js — do not edit.',
    '# Digests come from the official PyPI JSON API; pip enforces them via --require-hashes.',
    `yt-dlp==${version} \\`,
  ];
  hashes.forEach((h, i) => {
    const last = i === hashes.length - 1;
    lines.push(`    --hash=${h}${last ? '' : ' \\'}`);
  });
  return `${lines.join('\n')}\n`;
}

// The exact argv handed to pip. Extracted so the hash-pinned contract can be
// asserted by CALLING it rather than by grepping this file for the flag — a
// source-text search passes even when the flag has been deleted from the argv
// and survives only in a comment.
//
// --no-compile keeps the bundle smaller (skip .pyc generation; Python
// regenerates at runtime if it has write access, and ignores otherwise).
// --upgrade ensures the requested spec wins over any leftover.
// The security decision lives HERE rather than in the caller, deliberately.
// An earlier shape had the caller branch on `hashes` and pick an argv; mutating
// that branch to false silently produced an unpinned install while a test of the
// builder alone stayed green. Now `hashes` is the input: if digests exist, a
// requirements file is mandatory and --require-hashes is non-negotiable, so
// neutering the caller's branch leaves reqPath null and this THROWS instead of
// quietly installing unverified code.
function _buildPipArgs({ hashes, reqPath, spec }) {
  const base = [
    '-m', 'pip', 'install',
    '--target', VENDOR_DIR,
    '--upgrade',
    '--no-compile',
    '--disable-pip-version-check',
  ];
  if (hashes) {
    if (!reqPath) {
      throw new Error(
        '_buildPipArgs: digests are pinned for this version but no requirements file was ' +
        'generated — refusing to build an unpinned pip invocation.',
      );
    }
    return [...base, '--require-hashes', '-r', reqPath];
  }
  if (!spec) throw new Error('_buildPipArgs: an unpinned install still requires an exact spec');
  return [...base, spec];
}

// ----------------------------------------------------------------------------
// Main
// ----------------------------------------------------------------------------

async function fetchLabVendor({ version, force, distribution } = {}) {
  // FAIL-CLOSED PREFLIGHT — before pip touches the network, before cache reuse.
  const { distribution: isDist, version: requestedVersion, hashes } = assertLabVendorPins({
    version, distribution,
  });

  // Idempotency: skip if marker matches AND yt_dlp is importable (i.e. the
  // package directory exists). Partial state forces re-install.
  const ytDlpPkg = path.join(VENDOR_DIR, 'yt_dlp', '__init__.py');
  //
  // On the distribution path the vendored tree is only reusable when the marker
  // proves it was installed under --require-hashes with the SAME digest set.
  if (!force) {
    const marker = _readMarker();
    const present = marker && marker.requestedVersion === requestedVersion && fs.existsSync(ytDlpPkg);
    const provablyPinned = !!(
      hashes && marker && marker.hashVerified === true &&
      Array.isArray(marker.hashes) && marker.hashes.join('|') === hashes.join('|')
    );
    // marker.hashes are the PyPI artifact digests pip enforced at install time.
    // They say nothing about the unpacked tree sitting here now, and there is
    // no single archive to re-hash — so the honest check is the tree's own
    // canonical digest, recorded when it was installed.
    const stagedIntact = marker && marker.stagedDigest
      ? (_pruneBytecode(VENDOR_DIR), (await sha256Tree(VENDOR_DIR, { skip: _skipVendorNoise })) === marker.stagedDigest)
      : null; // null = legacy marker, predates staged-digest recording
    if (present && (!isDist || (provablyPinned && stagedIntact === true))) {
      console.log(`[fetch-lab-vendor] yt-dlp already at ${marker.installedVersion || requestedVersion}; skipping.`);
      return { skipped: true, requestedVersion, installedVersion: marker.installedVersion, vendorDir: VENDOR_DIR };
    }
    if (present && stagedIntact === false) {
      console.log('[fetch-lab-vendor] vendored tree CHANGED since it was installed; re-installing.');
    }
    if (present) {
      console.log('[fetch-lab-vendor] vendored tree is not provably hash-verified; re-installing for the distribution build.');
    }
  }

  // Wipe stale contents to avoid mixing versions or leaving orphan dist-info
  // dirs from prior pins. Preserve the marker so a corrupt install at least
  // gives the next run something to compare against.
  if (fs.existsSync(VENDOR_DIR)) {
    for (const entry of fs.readdirSync(VENDOR_DIR, { withFileTypes: true })) {
      if (entry.name === '.fetch-marker.json') continue;
      fs.rmSync(path.join(VENDOR_DIR, entry.name), { recursive: true, force: true });
    }
  } else {
    _ensureDir(VENDOR_DIR);
  }

  const py = _resolvePython();
  const spec = `yt-dlp==${requestedVersion}`;

  let reqDir = null;
  let reqPath = null;
  if (hashes) {
    // Hash-pinned path. pip aborts if ANY collected artifact — including a
    // transitive dep a future release adds — lacks a matching --hash entry.
    reqDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-vendor-req-'));
    reqPath = path.join(reqDir, 'yt-dlp.requirements.txt');
    fs.writeFileSync(reqPath, _renderRequirements(requestedVersion, hashes), 'utf8');
  }

  // One call site, and it is handed `hashes` — so the requirement to pin cannot
  // be lost by editing the branch above. See _buildPipArgs.
  const args = _buildPipArgs({ hashes, reqPath, spec });
  console.log(hashes
    ? `[fetch-lab-vendor] installing ${spec} (hash-pinned, ${hashes.length} digest(s)) → ${VENDOR_DIR}`
    : `[fetch-lab-vendor] installing ${spec} (UNVERIFIED dev fetch) → ${VENDOR_DIR}`);

  const result = spawnSync(py, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  if (reqDir) {
    try { fs.rmSync(reqDir, { recursive: true, force: true }); } catch (_) { /* best-effort */ }
  }

  if (result.status !== 0) {
    throw new Error(
      `pip install ${spec} → ${VENDOR_DIR} failed (exit ${result.status}). ` +
      (hashes
        ? `With --require-hashes a non-zero exit ALSO means an artifact digest did not match the pin — ` +
          `treat that as a supply-chain event, not a flaky network, before repinning. `
        : '') +
      `Check that ${py} is Python 3.10+ and pip is available. ` +
      `Override the interpreter with FANMETRICS_PYTHON=/path/to/python3.`
    );
  }

  if (!fs.existsSync(ytDlpPkg)) {
    throw new Error(`Post-install check failed: ${ytDlpPkg} is missing. pip claimed success but no yt_dlp package landed.`);
  }

  const installedVersion = _readInstalledVersion() || 'unknown';
  // Belt-and-braces: pip already refused anything unpinned, but a mismatch
  // between what we asked for and what landed means the vendored tree is not
  // what the pin describes.
  if (hashes && installedVersion !== requestedVersion) {
    throw new Error(
      `${SUBSYSTEM}: installed yt-dlp ${installedVersion} but pinned ${requestedVersion}. ` +
      `Refusing to stage a vendored tree that does not match the pin.`
    );
  }

  _writeMarker({
    requestedVersion,
    installedVersion,
    pythonInterpreter: py,
    hashVerified: !!hashes,
    hashes: hashes || null,
    // Digest of the INSTALLED TREE. pip's --require-hashes covers the artifacts
    // it downloaded; this covers what those artifacts unpacked into, re-checked
    // before any later reuse.
    stagedDigest: (_pruneBytecode(VENDOR_DIR), await sha256Tree(VENDOR_DIR, { skip: _skipVendorNoise })),
    distributionBuild: isDist,
    fetchedAt: new Date().toISOString(),
  });

  console.log(`[fetch-lab-vendor] OK yt-dlp ${installedVersion} (requested: ${requestedVersion})`);
  return { skipped: false, requestedVersion, installedVersion, vendorDir: VENDOR_DIR };
}

// ----------------------------------------------------------------------------
// CLI entrypoint
// ----------------------------------------------------------------------------

if (require.main === module) {
  const flags = _parseFlags(process.argv.slice(2));
  const version = typeof flags.version === 'string' ? flags.version : DEFAULT_YT_DLP_VERSION;
  const distribution = flags.distribution === true || flags.distribution === 'true' ? true : undefined;
  fetchLabVendor({ version, force: !!flags.force, distribution })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`[fetch-lab-vendor] ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  fetchLabVendor,
  assertLabVendorPins,
  DEFAULT_YT_DLP_VERSION,
  YT_DLP_HASHES,
  ESCAPE_ENV,
  _parseFlags,
  _renderRequirements,
  _buildPipArgs,
};
