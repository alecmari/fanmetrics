#!/usr/bin/env node
'use strict';

// Fetches the pinned upstream llama.cpp release artifact for a given target
// platform and extracts `llama-server` (plus its required dylibs) into
// electron/creative-analysis/llama-server-bins/<platform-arch>/.
//
// Two callers:
//
//   1. electron-builder beforeBuild — invoked from build/beforeBuild.js so
//      packaged builds always carry a fresh, verified binary.
//
//   2. Developers — `node build/fetch-llama-server.js` to seed a local
//      dev tree without invoking the full builder. Useful before running
//      a hand-test of Step 1's sidecar module.
//
// Idempotency: a marker file inside the destination records the tag we
// extracted last. Re-runs are no-ops unless --force or the tag changed.
//
// Network model (P0-09): the artifact comes from upstream GitHub releases over
// HTTPS. GitHub's REST API publishes a per-asset `digest` ("sha256:…") for every
// release asset, so integrity IS machine-verifiable — we pin those digests here
// per (tag, asset) and enforce them before extraction.
//
// This fetcher is FAIL-CLOSED:
//   • The pin is resolved BEFORE the download. No pin ⇒ nothing is fetched.
//   • Distribution builds (build/beforeBuild.js, or
//     FANMETRICS_DISTRIBUTION_BUILD=1) HARD-FAIL on a missing/blank/
//     malformed pin, and refuse LLAMA_SERVER_ALLOW_UNPINNED.
//   • Developer trees fail closed too, with an explicit opt-in escape hatch.
//   • A pin mismatch deletes the archive and fails the build.
//
// ── Repinning a new tag (no binaries downloaded) ────────────────────────────
//   curl -sS -H 'Accept: application/vnd.github+json' \
//     https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/<TAG> \
//     | jq -r '.assets[] | "\(.name)  \(.digest)"'
// Copy the `sha256:…` values for the assets we ship into EXPECTED_SHA256 below,
// alongside the new DEFAULT_TAG.

const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawnSync, execFileSync } = require('child_process');
const {
  isDistributionBuild,
  parseDigest,
  refuseDevEscapeOnDistribution,
  requirePin,
  sha256Tree,
  STAGE_MARKER,
  verifyDownload,
} = require('./supply-chain');

// The marker is written into the tree it describes, so it is never part of the
// tree's own digest.
const _skipMarker = (rel) => rel === STAGE_MARKER;

// ----------------------------------------------------------------------------
// Configuration
// ----------------------------------------------------------------------------

const SUBSYSTEM = 'fetch-llama-server';
const ESCAPE_ENV = 'LLAMA_SERVER_ALLOW_UNPINNED';

// Pinned llama.cpp release tag. Bumped only after the Step-0 compatibility
// gate passes against Gemma 4 + the unsloth mmproj on this tag.
//
// Override via env: LLAMA_SERVER_TAG=b8931 npm run build
const DEFAULT_TAG = process.env.LLAMA_SERVER_TAG || 'b8931';

// Map a Node platform/arch pair → our destination subdir + the upstream
// asset filename suffix. macOS releases ship as .tar.gz; Windows ships
// as .zip. Linux + cross-platform is deferred to a follow-up plan once
// the macOS path is shipped and stable.
const TARGETS = Object.freeze({
  'mac-arm64': {
    nodePlatform: 'darwin',
    nodeArch: 'arm64',
    upstreamAssetSuffix: 'bin-macos-arm64.tar.gz',
    binaryNames: ['llama-server'],
  },
  // Scaffolded for future use. Uncomment + verify when expanding cross-
  // platform support — each one needs its own Step-0 gate against Gemma 4.
  // 'mac-x64': {
  //   nodePlatform: 'darwin',
  //   nodeArch: 'x64',
  //   upstreamAssetSuffix: 'bin-macos-x64.tar.gz',
  //   binaryNames: ['llama-server'],
  // },
  // 'win-x64': {
  //   nodePlatform: 'win32',
  //   nodeArch: 'x64',
  //   upstreamAssetSuffix: 'bin-win-cpu-x64.zip',
  //   binaryNames: ['llama-server.exe'],
  // },
});

// Known-good SHA256 per release tag → asset filename. Sourced from the GitHub
// Releases REST API's per-asset `digest` field for ggml-org/llama.cpp
// (see the repinning recipe at the top of this file). The x64 / Windows entries
// are pinned ahead of their TARGETS being enabled so turning one on stays a
// one-liner that cannot accidentally ship unverified.
//
//   provenance: api.github.com/repos/ggml-org/llama.cpp/releases/tags/b8931
const EXPECTED_SHA256 = Object.freeze({
  b8931: Object.freeze({
    'llama-b8931-bin-macos-arm64.tar.gz': 'ff618887e140ca6f8d4fe8b1e06ed10f2f9a889a6a5698f77640171e0dca3842',
    'llama-b8931-bin-macos-x64.tar.gz': '439e47675b2725b940c321c0fe00a0712c5a03c26bcdd05d1c6af1165ec9ea36',
    'llama-b8931-bin-win-cpu-x64.zip': 'c7f040dc9dfac57bb4a21b8aacfd0a8cc0d59d413bfd7116817141acad434c31',
  }),
});

const REPO_ROOT = path.resolve(__dirname, '..');
const BIN_ROOT = path.join(REPO_ROOT, 'electron', 'creative-analysis', 'llama-server-bins');

function _assetNameFor(tag, target) {
  return `llama-${tag}-${target.upstreamAssetSuffix}`;
}

// Resolve the expected digest for an asset: env override wins, then the pinned
// table. Returns null when unpinned; throws when a supplied value is malformed.
function _expectedSha256(tag, assetName) {
  const fromEnv = parseDigest(process.env.LLAMA_SERVER_SHA256, `${assetName} (LLAMA_SERVER_SHA256)`);
  if (fromEnv) return fromEnv;
  const byTag = EXPECTED_SHA256[tag];
  const pinned = byTag && byTag[assetName];
  return parseDigest(pinned, `${assetName} (EXPECTED_SHA256)`);
}

const _PIN_HOWTO =
  `  Pin it with one of:\n` +
  `    • export LLAMA_SERVER_SHA256=<sha256>\n` +
  `    • add EXPECTED_SHA256['<tag>']['<asset>'] = '<sha256>' in build/fetch-llama-server.js\n` +
  `  Derive the digest from the publisher, never from your own download:\n` +
  `    curl -sS -H 'Accept: application/vnd.github+json' \\\n` +
  `      https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/<tag> | jq -r '.assets[] | "\\(.name)  \\(.digest)"'`;

/**
 * Preflight: resolve the pin this fetch will need, BEFORE touching the network.
 * Throws (fail-closed) on an unpinned distribution build, or when the dev
 * escape hatch is being smuggled into one.
 *
 * @returns {{distribution: boolean, assetName: string, pin: string|null}}
 */
function assertLlamaServerPin({ tag, targetKey, distribution } = {}) {
  const resolvedTag = tag || DEFAULT_TAG;
  const target = TARGETS[targetKey];
  if (!target) {
    throw new Error(`Unknown target ${targetKey}. Known targets: ${Object.keys(TARGETS).join(', ')}`);
  }
  const dist = isDistributionBuild({ distribution });
  refuseDevEscapeOnDistribution({ escapeEnv: ESCAPE_ENV, distribution: dist, subsystem: SUBSYSTEM });

  const assetName = _assetNameFor(resolvedTag, target);
  const pin = requirePin({
    label: `${assetName} (tag ${resolvedTag})`,
    digest: _expectedSha256(resolvedTag, assetName),
    distribution: dist,
    escapeEnv: ESCAPE_ENV,
    subsystem: SUBSYSTEM,
    howToPin: _PIN_HOWTO,
  });
  return { distribution: dist, assetName, pin };
}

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

function _detectTargetKey() {
  const explicit = `${process.platform === 'darwin' ? 'mac' : process.platform}-${process.arch}`;
  if (TARGETS[explicit]) return explicit;
  return null;
}

// ----------------------------------------------------------------------------
// Filesystem helpers
// ----------------------------------------------------------------------------

function _markerPath(targetDir) {
  return path.join(targetDir, '.fetch-marker.json');
}

function _readMarker(targetDir) {
  try {
    return JSON.parse(fs.readFileSync(_markerPath(targetDir), 'utf8'));
  } catch (_) {
    return null;
  }
}

function _writeMarker(targetDir, marker) {
  fs.writeFileSync(_markerPath(targetDir), JSON.stringify(marker, null, 2), 'utf8');
}

function _ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function _fileExistsAndExecutable(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

// ----------------------------------------------------------------------------
// Download
// ----------------------------------------------------------------------------

function _httpsDownload(url, destPath, { redirectsLeft = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      // Follow redirects (GitHub release downloads always 302 to S3).
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (redirectsLeft <= 0) {
          reject(new Error(`Too many redirects fetching ${url}`));
          return;
        }
        res.resume();
        _httpsDownload(res.headers.location, destPath, { redirectsLeft: redirectsLeft - 1 })
          .then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
        res.resume();
        return;
      }
      const out = fs.createWriteStream(destPath);
      res.pipe(out);
      let bytes = 0;
      res.on('data', (chunk) => { bytes += chunk.length; });
      out.on('finish', () => out.close(() => resolve({ bytes })));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

// ----------------------------------------------------------------------------
// Extraction
// ----------------------------------------------------------------------------

// llama.cpp release archives contain the binary under build/bin/ (or just
// bin/). Format is platform-dependent: macOS / Linux ship .tar.gz, Windows
// ships .zip. Use the system `tar` / `unzip` (both always available on
// macOS build hosts and on the GitHub Actions Windows runners) so we don't
// pull in a heavy archive library. The extraction yields a directory
// containing llama-server + the libggml/libllama dylibs it dlopens at
// runtime — we move the whole bin/ directory to keep the binary's
// rpath-relative loads working out of the box.
function _extractArchive(archivePath, destDir) {
  _ensureDir(destDir);
  const isTarGz = /\.tar\.gz$/i.test(archivePath) || /\.tgz$/i.test(archivePath);
  const isZip = /\.zip$/i.test(archivePath);
  if (isTarGz) {
    const result = spawnSync('tar', ['-xzf', archivePath, '-C', destDir], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    if (result.status !== 0) throw new Error(`tar exited with status ${result.status}`);
    return;
  }
  if (isZip) {
    const result = spawnSync('unzip', ['-o', '-q', archivePath, '-d', destDir], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    if (result.status !== 0) throw new Error(`unzip exited with status ${result.status}`);
    return;
  }
  throw new Error(`Unsupported archive format: ${archivePath}`);
}

function _findBinDir(extractedRoot) {
  // llama.cpp release archives have varied layouts over the years:
  //   * Recent macOS tar.gz (b8xxx+):  llama-bXXXX/llama-server      (flat)
  //   * Older zips:                    build/bin/llama-server
  //   * Some Windows zips:             bin/llama-server.exe
  //   * Some sources release:          <root>/llama-server           (flat at top)
  //
  // Walk a small set of likely candidates and return whichever one
  // actually contains the executable. Order matters — flat layouts win
  // over nested so a top-level llama-server next to its dylibs (the modern
  // macOS shape) gets picked first.
  const candidates = [
    extractedRoot,
    path.join(extractedRoot, 'build', 'bin'),
    path.join(extractedRoot, 'bin'),
  ];
  for (const entry of fs.readdirSync(extractedRoot, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const sub = path.join(extractedRoot, entry.name);
      candidates.push(sub);                                  // ./llama-bXXXX/<flat>
      candidates.push(path.join(sub, 'build', 'bin'));        // ./<root>/build/bin
      candidates.push(path.join(sub, 'bin'));                 // ./<root>/bin
    }
  }
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue;
    if (fs.existsSync(path.join(c, 'llama-server'))) return c;
    if (fs.existsSync(path.join(c, 'llama-server.exe'))) return c;
  }
  return null;
}

function _moveBinDirContents(srcDir, destDir) {
  _ensureDir(destDir);
  // Wipe any prior contents to avoid mixing tags. We keep the marker file
  // around because we'll rewrite it after a successful move.
  for (const entry of fs.readdirSync(destDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue; // preserve markers / hidden
    const target = path.join(destDir, entry.name);
    fs.rmSync(target, { recursive: true, force: true });
  }
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const from = path.join(srcDir, entry.name);
    const to = path.join(destDir, entry.name);
    // verbatimSymlinks: keep the relative link target string as-is. The
    // default rewrites relative symlinks to absolute paths anchored at
    // the *source* directory, which means the moment we delete the temp
    // extract dir, every dylib soname-link is dangling. The release
    // archives are full of these (libggml-base.0.dylib → libggml-base.0.10.0.dylib),
    // and llama-server's dlopen chain dies if any of them break.
    fs.cpSync(from, to, { recursive: true, dereference: false, verbatimSymlinks: true });
  }
}

// ----------------------------------------------------------------------------
// Main
// ----------------------------------------------------------------------------

async function fetchLlamaServer({ tag, targetKey, force, distribution } = {}) {
  const resolvedTag = tag || DEFAULT_TAG;
  const target = TARGETS[targetKey];
  if (!target) {
    throw new Error(`Unknown target ${targetKey}. Known targets: ${Object.keys(TARGETS).join(', ')}`);
  }

  // FAIL-CLOSED PREFLIGHT — before any network I/O, before any cache reuse.
  const { distribution: isDist, assetName, pin } = assertLlamaServerPin({
    tag: resolvedTag, targetKey, distribution,
  });

  const targetDir = path.join(BIN_ROOT, targetKey);
  const exeName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const exePath = path.join(targetDir, exeName);

  // Idempotency check. On the distribution path the staged tree is only
  // reusable when the marker proves those exact bytes were verified against the
  // pin we are enforcing now.
  if (!force) {
    const marker = _readMarker(targetDir);
    const present = marker && marker.tag === resolvedTag && _fileExistsAndExecutable(exePath);
    if (present) {
      // Two independent links, and a distribution build needs BOTH.
      //   provablyPinned — the ARCHIVE these bytes came from matched the pin.
      //   stagedIntact   — the bytes on disk are still the ones that archive
      //                    produced. marker.sha256 cannot answer this: it is
      //                    the archive's digest, and the archive was deleted
      //                    after extraction. Without this link, altering a
      //                    staged binary in place and leaving the marker alone
      //                    gets the altered bytes packaged.
      const provablyPinned = !!(pin && marker.verifiedAgainstPin === true && marker.sha256 === pin);
      const stagedIntact = marker.stagedDigest
        ? (await sha256Tree(targetDir, { skip: _skipMarker })) === marker.stagedDigest
        : null; // null = legacy marker, predates staged-digest recording
      const reusable = !isDist || (provablyPinned && stagedIntact === true);

      if (reusable) {
        console.log(`[fetch-llama-server] ${targetKey} already at ${resolvedTag}; skipping.`);
        return { skipped: true, tag: resolvedTag, targetDir };
      }
      if (stagedIntact === false) {
        console.log('[fetch-llama-server] staged bytes CHANGED since they were verified; re-fetching.');
      } else if (stagedIntact === null) {
        console.log('[fetch-llama-server] staged tree carries no staged digest; re-fetching for the distribution build.');
      } else {
        console.log('[fetch-llama-server] staged bytes are not provably pinned; re-fetching for the distribution build.');
      }
    }
  }

  const url = `https://github.com/ggml-org/llama.cpp/releases/download/${resolvedTag}/${assetName}`;
  const tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'fetch-llama-'));
  const zipPath = path.join(tmpDir, assetName);

  console.log(`[fetch-llama-server] downloading ${url}`);
  let bytes = 0;
  try {
    ({ bytes } = await _httpsDownload(url, zipPath));
  } catch (err) {
    throw new Error(`Failed to download ${assetName}: ${err.message}. ` +
      `If the tag (${resolvedTag}) is wrong, override with LLAMA_SERVER_TAG=<tag> ` +
      `(see github.com/ggml-org/llama.cpp/releases for valid tags).`);
  }
  console.log(`[fetch-llama-server] downloaded ${(bytes / 1_000_000).toFixed(1)} MB`);

  // P0-09: verify integrity BEFORE we extract or execute anything. `pin` is
  // null only on an explicitly opted-in dev fetch — the distribution path can
  // never reach that branch (preflight would have thrown).
  let verifiedDigest = null;
  if (pin) {
    verifiedDigest = await verifyDownload({
      filePath: zipPath, expected: pin, label: assetName, subsystem: SUBSYSTEM,
    });
  }

  console.log('[fetch-llama-server] extracting…');
  _extractArchive(zipPath, tmpDir);
  const extractedBinDir = _findBinDir(tmpDir);
  if (!extractedBinDir) {
    throw new Error(`Could not locate llama-server in the extracted archive at ${tmpDir}`);
  }

  console.log(`[fetch-llama-server] installing to ${targetDir}`);
  _moveBinDirContents(extractedBinDir, targetDir);

  if (process.platform !== 'win32') {
    // Just in case zip stripped the executable bit.
    try { fs.chmodSync(path.join(targetDir, exeName), 0o755); } catch (_) { /* best-effort */ }
  }

  if (!_fileExistsAndExecutable(exePath)) {
    throw new Error(`Post-install check failed: ${exePath} is not executable`);
  }

  _writeMarker(targetDir, {
    tag: resolvedTag,
    asset: assetName,
    bytes,
    sha256: verifiedDigest,
    verifiedAgainstPin: !!verifiedDigest,
    // Digest of the STAGED TREE, not of the archive. Re-checked before any
    // later reuse so in-place tampering cannot ride a valid marker.
    stagedDigest: await sha256Tree(targetDir, { skip: _skipMarker }),
    distributionBuild: isDist,
    fetchedAt: new Date().toISOString(),
  });

  // Clean up.
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* best-effort */ }

  console.log(`[fetch-llama-server] OK ${targetKey} ← ${resolvedTag}`);
  return { skipped: false, tag: resolvedTag, targetDir, exePath };
}

// ----------------------------------------------------------------------------
// CLI entrypoint
// ----------------------------------------------------------------------------

if (require.main === module) {
  const flags = _parseFlags(process.argv.slice(2));
  const tag = typeof flags.tag === 'string' ? flags.tag : DEFAULT_TAG;
  const targetKey = typeof flags.target === 'string' ? flags.target : _detectTargetKey();
  if (!targetKey) {
    console.error(`Could not auto-detect target. Pass --target=mac-arm64 (or one of: ${Object.keys(TARGETS).join(', ')}).`);
    process.exit(2);
  }
  const distribution = flags.distribution === true || flags.distribution === 'true' ? true : undefined;
  fetchLlamaServer({ tag, targetKey, force: !!flags.force, distribution })
    .then((res) => {
      if (res.skipped) process.exit(0);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`[fetch-llama-server] ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  fetchLlamaServer,
  assertLlamaServerPin,
  TARGETS,
  DEFAULT_TAG,
  EXPECTED_SHA256,
  ESCAPE_ENV,
  _parseFlags,
  _detectTargetKey,
  _expectedSha256,
  _assetNameFor,
};
