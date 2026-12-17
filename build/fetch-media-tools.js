#!/usr/bin/env node
'use strict';

// Fetches the pinned static-build ffmpeg + ffprobe binaries for a given target
// platform and stages them under
// electron/creative-analysis/media-tools-bins/<platform-arch>/.
//
// Two callers:
//
//   1. electron-builder beforeBuild — invoked from build/beforeBuild.js so
//      packaged builds always carry fresh, verified media tools.
//
//   2. Developers — `node build/fetch-media-tools.js` (or
//      `npm run fetch:media-tools`) to seed a local dev tree without invoking
//      the full builder. Useful before running the lab against a real post.
//
// Idempotency: a marker file inside the destination records the version we
// extracted last. Re-runs are no-ops unless --force or the version changed.
//
// Source + provenance: ffmpeg/ffprobe come from the eugeneware/ffmpeg-static
// GitHub release b6.1.1, published 2025-11-14 (ffmpeg-static build tag
// b6.1.1 (ffmpeg 6.0); source tag n6.0):
//   https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1
// Each asset is a gzip of the bare binary (ffmpeg-darwin-<arm64|x64>.gz,
// ffprobe-darwin-<arm64|x64>.gz). The pins in EXPECTED_SHA256 are the sha256 of
// those .gz ARCHIVES exactly as published in GitHub's own release API
// (`assets[].digest`, GET /repos/eugeneware/ffmpeg-static/releases/tags/b6.1.1),
// i.e. the digest GitHub computed at upload; they were NOT minted from a local
// download. To re-verify: curl the API above and compare assets[].digest.
//
// LICENSE NOTE (owner): these are GPL-3.0 builds of ffmpeg (libx264/libx265
// etc.), the same obligation class already described in THIRD_PARTY_LICENSES.md
// (offer/convey the matching source: ffmpeg-static build tag b6.1.1 (ffmpeg 6.0);
// source tag n6.0). Note the pinned release tag moves from the previous 7.1.1
// to 6.1.1.
//
// This fetcher is FAIL-CLOSED:
//   - The pin is resolved BEFORE any download. No pin => nothing is fetched.
//   - Distribution builds (build/beforeBuild.js, or
//     FANMETRICS_DISTRIBUTION_BUILD=1) HARD-FAIL when a pin is missing,
//     blank, or malformed. MEDIA_TOOLS_ALLOW_UNPINNED is refused there.
//   - Developer trees also fail closed by default; a developer may opt in
//     explicitly with MEDIA_TOOLS_ALLOW_UNPINNED=1 to seed a local tree.
//   - A pin that is present and does NOT match => the archive is deleted and the
//     build fails.
//   - MEDIA_TOOLS_SHA256_FFMPEG / MEDIA_TOOLS_SHA256_FFPROBE override the table
//     (used when bumping MEDIA_TOOLS_VERSION before the table is updated).

const fs = require('fs');
const path = require('path');
const https = require('https');
const {
  isDistributionBuild,
  parseDigest,
  refuseDevEscapeOnDistribution,
  requirePin,
  sha256Tree,
  STAGE_MARKER,
  verifyDownload,
} = require('./supply-chain');

const SUBSYSTEM = 'fetch-media-tools';
const ESCAPE_ENV = 'MEDIA_TOOLS_ALLOW_UNPINNED';

// The marker is written into the tree it describes, so it is never part of the
// tree's own digest.
const _skipMarker = (rel) => rel === STAGE_MARKER;

// Known-good SHA256 of each downloaded .gz ARCHIVE, per resolved version, target
// and binary name. Values are GitHub's published release-asset digests (see the
// provenance block above). Shape:
//   { '<version>': { '<targetKey>': { ffmpeg: '<64 hex>', ffprobe: '<64 hex>' } } }
const EXPECTED_SHA256 = Object.freeze({
  '6.1.1': Object.freeze({
    'mac-arm64': Object.freeze({
      ffmpeg:  '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
      ffprobe: 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be',
    }),
    'mac-x64': Object.freeze({
      ffmpeg:  '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
      ffprobe: 'd4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186',
    }),
  }),
});

function _envKeyFor(binaryName) {
  return `MEDIA_TOOLS_SHA256_${String(binaryName).toUpperCase()}`;
}

// Resolve the expected hash for a binary: env override wins, then the pinned
// table. Returns null when unpinned; throws when a supplied value is malformed.
function _expectedSha256(version, binaryName, targetKey) {
  const envKey = _envKeyFor(binaryName);
  const fromEnv = parseDigest(process.env[envKey], `${binaryName} ${version} (${envKey})`);
  if (fromEnv) return fromEnv;
  const byVersion = EXPECTED_SHA256[version];
  const byTarget = byVersion && byVersion[targetKey];
  const pinned = byTarget && byTarget[binaryName];
  return parseDigest(pinned, `${binaryName} ${version} (EXPECTED_SHA256)`);
}

const _PIN_HOWTO =
  `  Pin it with one of:\n` +
  `    • export MEDIA_TOOLS_SHA256_FFMPEG=<sha256> / MEDIA_TOOLS_SHA256_FFPROBE=<sha256>\n` +
  `    • add EXPECTED_SHA256['<version>']['<target>'] = { ffmpeg: '<sha256>', ffprobe: '<sha256>' } in build/fetch-media-tools.js\n` +
  `  See the provenance block at the top of build/fetch-media-tools.js for what counts as a trusted source.`;

/**
 * Preflight: resolve every pin this fetch will need, BEFORE touching the
 * network. Throws (fail-closed) when the distribution path is unpinned or the
 * dev escape hatch is being smuggled into a distribution build.
 *
 * @returns {{distribution: boolean, pins: Object<string, string|null>}}
 */
function assertMediaToolPins({ version, targetKey, distribution } = {}) {
  const target = TARGETS[targetKey];
  if (!target) {
    throw new Error(`Unknown target ${targetKey}. Known targets: ${Object.keys(TARGETS).join(', ')}`);
  }
  const dist = isDistributionBuild({ distribution });
  refuseDevEscapeOnDistribution({ escapeEnv: ESCAPE_ENV, distribution: dist, subsystem: SUBSYSTEM });

  const pins = {};
  for (const bin of target.binaries) {
    pins[bin.name] = requirePin({
      label: `${bin.name} ${version}`,
      digest: _expectedSha256(version, bin.name, targetKey),
      distribution: dist,
      escapeEnv: ESCAPE_ENV,
      subsystem: SUBSYSTEM,
      howToPin: _PIN_HOWTO,
    });
  }
  return { distribution: dist, pins };
}

// ----------------------------------------------------------------------------
// Configuration
// ----------------------------------------------------------------------------

// Pinned ffmpeg/ffprobe version. Bump in tandem so both binaries stay on the
// same upstream release. Override via env: MEDIA_TOOLS_VERSION=6.1.1
// (the ffmpeg-static release tag is `b<version>`).
// '6.1.1' is ffmpeg-static's release tag; the binaries themselves report ffmpeg 6.0.
const DEFAULT_VERSION = process.env.MEDIA_TOOLS_VERSION || '6.1.1';

const RELEASE_BASE = 'https://github.com/eugeneware/ffmpeg-static/releases/download';
function _assetUrl(version, binary, arch) {
  return `${RELEASE_BASE}/b${version}/${binary}-darwin-${arch}.gz`;
}

// Map a target key -> upstream URL builders + post-extract binary names.
const TARGETS = Object.freeze({
  'mac-arm64': {
    nodePlatform: 'darwin',
    nodeArch: 'arm64',
    binaries: [
      { name: 'ffmpeg',  url: (v) => _assetUrl(v, 'ffmpeg', 'arm64') },
      { name: 'ffprobe', url: (v) => _assetUrl(v, 'ffprobe', 'arm64') },
    ],
  },
  'mac-x64': {
    nodePlatform: 'darwin',
    nodeArch: 'x64',
    binaries: [
      { name: 'ffmpeg',  url: (v) => _assetUrl(v, 'ffmpeg', 'x64') },
      { name: 'ffprobe', url: (v) => _assetUrl(v, 'ffprobe', 'x64') },
    ],
  },
});

const REPO_ROOT = path.resolve(__dirname, '..');
const BIN_ROOT = path.join(REPO_ROOT, 'electron', 'creative-analysis', 'media-tools-bins');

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

// ffmpeg-static releases ship each binary as a single gzip (not a zip/tar).
function _gunzipTo(archivePath, destPath) {
  _ensureDir(path.dirname(destPath));
  const zlib = require('zlib');
  fs.writeFileSync(destPath, zlib.gunzipSync(fs.readFileSync(archivePath)), { mode: 0o755 });
  fs.chmodSync(destPath, 0o755);
}

// ----------------------------------------------------------------------------
// Main
// ----------------------------------------------------------------------------

async function fetchMediaTools({ version, targetKey, force, distribution } = {}) {
  const resolvedVersion = version || DEFAULT_VERSION;
  const target = TARGETS[targetKey];
  if (!target) {
    throw new Error(`Unknown target ${targetKey}. Known targets: ${Object.keys(TARGETS).join(', ')}`);
  }

  // FAIL-CLOSED PREFLIGHT — before any network I/O, before any cache reuse.
  const { distribution: isDist, pins } = assertMediaToolPins({
    version: resolvedVersion, targetKey, distribution,
  });

  const targetDir = path.join(BIN_ROOT, targetKey);
  _ensureDir(targetDir);

  // Idempotency check: skip if marker matches version AND every binary is
  // present + executable. Partial success on a prior run forces a re-fetch.
  //
  // On the distribution path the cache is only reusable when the marker proves
  // the staged bytes were verified against the CURRENT pin — otherwise an
  // artifact staged by an older, unverified run would be packaged untouched.
  if (!force) {
    const marker = _readMarker(targetDir);
    const allPresent = target.binaries.every((b) => _fileExistsAndExecutable(path.join(targetDir, b.name)));
    const pinsMatchMarker = target.binaries.every((b) => {
      const expected = pins[b.name];
      if (!expected) return false; // unpinned dev fetch never satisfies the strict path
      return marker && marker.sha256 && marker.sha256[b.name] === expected;
    });
    // marker.sha256 holds the digests of the downloaded ARCHIVES, which are
    // deleted after unzip — they cannot speak for the binaries sitting here
    // now. stagedDigest is the tree's own digest, so replacing ffmpeg in place
    // while leaving the marker intact is caught rather than packaged.
    const stagedIntact = marker && marker.stagedDigest
      ? (await sha256Tree(targetDir, { skip: _skipMarker })) === marker.stagedDigest
      : null; // null = legacy marker, predates staged-digest recording
    const reusable = marker && marker.version === resolvedVersion && allPresent
      && (!isDist || (marker.verifiedAgainstPin === true && pinsMatchMarker && stagedIntact === true));
    if (reusable) {
      console.log(`[fetch-media-tools] ${targetKey} already at ${resolvedVersion}; skipping.`);
      return { skipped: true, version: resolvedVersion, targetDir };
    }
    if (isDist && marker && marker.version === resolvedVersion && allPresent) {
      if (stagedIntact === false) {
        console.log(`[fetch-media-tools] staged ${targetKey} bytes CHANGED since they were verified; re-fetching.`);
      } else if (stagedIntact === null) {
        console.log(`[fetch-media-tools] staged ${targetKey} carries no staged digest; re-fetching for the distribution build.`);
      } else {
        console.log(`[fetch-media-tools] staged ${targetKey} bytes are not provably pinned; re-fetching for the distribution build.`);
      }
    }
  }

  const tmpRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'fetch-media-'));
  let totalBytes = 0;
  const digests = {}; // binaryName → sha256 of the downloaded archive

  try {
    for (const bin of target.binaries) {
      const url = bin.url(resolvedVersion);
      const archivePath = path.join(tmpRoot, `${bin.name}.gz`);
      console.log(`[fetch-media-tools] downloading ${url}`);
      let bytes = 0;
      try {
        ({ bytes } = await _httpsDownload(url, archivePath));
      } catch (err) {
        throw new Error(`Failed to download ${bin.name} ${resolvedVersion}: ${err.message}. ` +
          `If the version is wrong, override with MEDIA_TOOLS_VERSION=<v> ` +
          `(releases: https://github.com/eugeneware/ffmpeg-static/releases).`);
      }
      totalBytes += bytes;
      console.log(`[fetch-media-tools]   ${(bytes / 1_000_000).toFixed(1)} MB`);

      // SECURITY §2.3 / P0-09: verify integrity BEFORE we extract or execute
      // anything. `pins[bin.name]` is null only on an explicitly opted-in dev
      // fetch — the distribution path can never reach that branch (preflight
      // would have thrown).
      const expected = pins[bin.name];
      if (expected) {
        digests[bin.name] = await verifyDownload({
          filePath: archivePath, expected, label: `${bin.name} ${resolvedVersion}`, subsystem: SUBSYSTEM,
        });
      } else {
        digests[bin.name] = null;
      }

      const extracted = path.join(tmpRoot, `extract-${bin.name}`, bin.name);
      _gunzipTo(archivePath, extracted);
      const dest = path.join(targetDir, bin.name);
      fs.copyFileSync(extracted, dest);
      try { fs.chmodSync(dest, 0o755); } catch (_) { /* best-effort */ }
      if (!_fileExistsAndExecutable(dest)) {
        throw new Error(`Post-install check failed: ${dest} is not executable`);
      }
    }
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* best-effort */ }
  }

  _writeMarker(targetDir, {
    version: resolvedVersion,
    binaries: target.binaries.map((b) => b.name),
    bytes: totalBytes,
    sha256: digests, // auditable record of what was actually verified
    // Only true when EVERY binary was checked against a real pin. Distribution
    // builds refuse to reuse a staged tree that lacks this.
    verifiedAgainstPin: target.binaries.every((b) => !!digests[b.name]),
    // Digest of the STAGED TREE, not of the archives. Re-checked before any
    // later reuse so in-place tampering cannot ride a valid marker.
    stagedDigest: await sha256Tree(targetDir, { skip: _skipMarker }),
    distributionBuild: isDist,
    fetchedAt: new Date().toISOString(),
  });

  console.log(`[fetch-media-tools] OK ${targetKey} ← ${resolvedVersion}`);
  return { skipped: false, version: resolvedVersion, targetDir };
}

// ----------------------------------------------------------------------------
// CLI entrypoint
// ----------------------------------------------------------------------------

if (require.main === module) {
  const flags = _parseFlags(process.argv.slice(2));
  const version = typeof flags.version === 'string' ? flags.version : DEFAULT_VERSION;
  const targetKey = typeof flags.target === 'string' ? flags.target : _detectTargetKey();
  if (!targetKey) {
    console.error(`Could not auto-detect target. Pass --target=mac-arm64 (or one of: ${Object.keys(TARGETS).join(', ')}).`);
    process.exit(2);
  }
  // `--distribution` marks a run whose output is handed to a user. beforeBuild
  // passes it programmatically; the flag exists so a release script / CI job can
  // exercise the same fail-closed path from the CLI.
  const distribution = flags.distribution === true || flags.distribution === 'true' ? true : undefined;
  fetchMediaTools({ version, targetKey, force: !!flags.force, distribution })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`[fetch-media-tools] ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  fetchMediaTools,
  assertMediaToolPins,
  TARGETS,
  DEFAULT_VERSION,
  EXPECTED_SHA256,
  ESCAPE_ENV,
  _parseFlags,
  _detectTargetKey,
  _expectedSha256,
  _assetUrl,
};
