'use strict';

/**
 * Packaged-build hardening check (1.6 fuses fix, ipc-surface-r1-2 / r2-4).
 *
 *   node build/verify-hardening.js "dist/mac-arm64/Fanmetrics.app" [--require-signed]
 *
 * Reads the fuse wire out of the packaged Electron Framework and the
 * entitlements out of the code signatures, then diffs both against what
 * package.json "build" asks for. Exits 1 on any mismatch, so a future
 * electron-builder or Electron bump cannot silently ship the fuses at their
 * defaults again. It never launches the app.
 *
 * An unsigned `build:dev` bundle only carries the ad-hoc signature that
 * @electron/fuses resets, which has no entitlements: the entitlement diff is
 * reported as skipped there, and `--require-signed` turns that into a failure
 * (use it on Developer-ID release builds). An explicit ad-hoc build
 * (`--config.mac.identity=-`) runs build/sign.js and carries entitlements, so
 * it is checked in full: the main app, every Electron Helper*.app, llama-server,
 * and every other Mach-O under Contents/Resources (ffmpeg, ggml dylibs, .node
 * addons may carry at most the inherit plist).
 *
 * It also recomputes the app.asar header hash and compares it with Info.plist
 * ElectronAsarIntegrity, so an afterPack hook that rewrites app.asar is caught
 * here instead of as a crash on first launch.
 *
 * build/sign.js runs this automatically after every signing (with
 * --require-signed for a Developer ID identity), so a release cannot skip it.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { builderRequire } = require('./builder-deps');

const ROOT = path.join(__dirname, '..');

const STATE_NAMES = { 48: 'Disabled', 49: 'Enabled', 114: 'Removed', 144: 'Inherit' };

function fuseOptionNames() {
  const { FuseV1Options } = builderRequire('@electron/fuses');
  return Object.entries(FuseV1Options).filter(([, v]) => typeof v === 'number');
}

/** { RunAsNode: 'Disabled', ... } for every fuse the build config sets. */
function expectedFuses(electronFuses) {
  const { PlatformPackager } = builderRequire('app-builder-lib');
  const wire = PlatformPackager.prototype.generateFuseConfig.call({}, electronFuses || {});
  const out = {};
  for (const [name, index] of fuseOptionNames()) {
    if (wire[index] === undefined) continue;
    out[name] = wire[index] ? 'Enabled' : 'Disabled';
  }
  return out;
}

/** Keys set to <true/> in a plist, ignoring XML comments. */
function plistTrueKeys(xml) {
  const text = String(xml || '').replace(/<!--[\s\S]*?-->/g, '');
  return [...text.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]).sort();
}

/**
 * Pure diff. `actual` = {
 *   fuses: {name: state}, adhoc: bool,
 *   asar: { plistHash: string|null, headerHash: string|null },
 *   mainEntitlements: [keys]|null,
 *   helpers: { 'X Helper (Renderer).app': [keys]|null, ... },
 *   thirdParty: { 'Contents/Resources/...': [keys]|null, ... },
 * }
 * Entitlements are [keys], or null when the signature carries none.
 * Returns { problems: string[], notes: string[] }.
 */
function compareHardening({ expected, actual, requireSigned = false }) {
  const problems = [];
  const notes = [];
  for (const [name, want] of Object.entries(expected.fuses)) {
    const got = actual.fuses[name];
    if (got !== want) problems.push(`fuse ${name}: expected ${want}, packaged ${got || 'missing'}`);
  }
  const asar = actual.asar || {};
  if (expected.fuses.EnableEmbeddedAsarIntegrityValidation === 'Enabled') {
    if (!asar.plistHash) {
      problems.push('Info.plist has no ElectronAsarIntegrity entry for Resources/app.asar');
    } else if (asar.headerHash && asar.headerHash !== asar.plistHash) {
      // Something rewrote app.asar after electron-builder hashed it: the app
      // would abort on launch.
      problems.push(`app.asar header hash ${asar.headerHash} does not match Info.plist ElectronAsarIntegrity ${asar.plistHash}`);
    } else if (!asar.headerHash) {
      problems.push('Resources/app.asar is missing or unreadable');
    }
  }
  if (actual.adhoc && requireSigned) {
    problems.push('bundle is only ad-hoc signed (--require-signed)');
  }
  if (!actual.mainEntitlements) {
    // build:dev: the only signature is the one @electron/fuses resets, which
    // carries no entitlements.
    if (requireSigned) problems.push('main app signature carries no entitlements (--require-signed)');
    else notes.push('entitlements skipped: the signature carries none (run with --require-signed on release builds)');
    return { problems, notes };
  }
  const exact = (label, want, got) => {
    if (!got) {
      problems.push(`${label}: could not read entitlements`);
      return;
    }
    const missing = want.filter((k) => !got.includes(k));
    const extra = got.filter((k) => !want.includes(k));
    if (missing.length) problems.push(`${label} entitlements missing: ${missing.join(', ')}`);
    if (extra.length) problems.push(`${label} entitlements not in build config: ${extra.join(', ')}`);
  };
  exact('main app', expected.mainEntitlements, actual.mainEntitlements);
  const helpers = Object.entries(actual.helpers || {});
  if (!helpers.length) problems.push('no Electron Helper app found in Contents/Frameworks');
  for (const [name, got] of helpers) exact(`Electron helper ${name}`, expected.helperEntitlements, got);
  let llama = false;
  for (const [rel, got] of Object.entries(actual.thirdParty || {})) {
    if (THIRD_PARTY_BINARIES.includes(rel)) {
      llama = true;
      exact(`third-party helper binary ${path.basename(rel)}`, expected.thirdPartyEntitlements, got);
    } else if (got) {
      // Any other bundled Mach-O (ffmpeg, ggml dylibs, .node addons) may carry
      // at most the inherit plist, never more.
      const extra = got.filter((k) => !expected.thirdPartyEntitlements.includes(k));
      if (extra.length) problems.push(`bundled binary ${rel} entitlements not in build config: ${extra.join(', ')}`);
    }
  }
  if (!llama) notes.push('third-party helper binary: llama-server not in this bundle, skipped');
  return { problems, notes };
}

function expectedFromBuildConfig(build) {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const inherit = plistTrueKeys(read(build.mac.entitlementsInherit));
  // build/sign.js gives Electron's own Helper apps their own plist; without
  // that hook electron-builder gives them the inherit plist.
  const helper = build.mac.sign === 'build/sign.js'
    ? plistTrueKeys(fs.readFileSync(path.join(__dirname, 'entitlements.mac.helper.plist'), 'utf8'))
    : inherit;
  return {
    fuses: expectedFuses(build.electronFuses),
    mainEntitlements: plistTrueKeys(read(build.mac.entitlements)),
    helperEntitlements: helper,
    thirdPartyEntitlements: inherit,
  };
}

// The bundled third-party executable whose entitlements must equal the
// inherit plist exactly.
const THIRD_PARTY_BINARIES = [
  'Contents/Resources/app.asar.unpacked/electron/creative-analysis/llama-server-bins/mac-arm64/llama-server',
  'Contents/Resources/app.asar.unpacked/electron/creative-analysis/llama-server-bins/mac-x64/llama-server',
];

function codesign(args) {
  const r = spawnSync('codesign', args, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`, stdout: r.stdout || '' };
}

/**
 * SHA256 of an asar's JSON header string, exactly what electron-builder
 * stores in Info.plist ElectronAsarIntegrity and Electron checks at boot.
 * Layout: uint32 4, uint32 headerPickleSize, then the header pickle:
 * uint32 payloadSize, uint32 stringLength, utf8 string.
 */
function asarHeaderHash(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = Buffer.alloc(8);
    if (fs.readSync(fd, size, 0, 8, 0) !== 8) return null;
    const pickleSize = size.readUInt32LE(4);
    const pickle = Buffer.alloc(pickleSize);
    if (fs.readSync(fd, pickle, 0, pickleSize, 8) !== pickleSize) return null;
    const len = pickle.readUInt32LE(4);
    const header = pickle.subarray(8, 8 + len).toString('utf8');
    return crypto.createHash('sha256').update(header).digest('hex');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function plistAsarHash(infoPlist) {
  const m = /<key>ElectronAsarIntegrity<\/key>\s*<dict>\s*<key>Resources\/app\.asar<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(infoPlist);
  if (!m) return null;
  const h = /<key>hash<\/key>\s*<string>([0-9a-f]+)<\/string>/i.exec(m[1]);
  return h ? h[1].toLowerCase() : null;
}

const MACHO_MAGIC = new Set(['feedfacf', 'cffaedfe', 'feedface', 'cefaedfe', 'cafebabe', 'bebafeca']);

function isMachO(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(4);
    return fs.readSync(fd, b, 0, 4, 0) === 4 && MACHO_MAGIC.has(b.toString('hex'));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Every Mach-O file under Contents/Resources, as app-relative paths. */
function bundledMachO(appPath) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && isMachO(abs)) out.push(path.relative(appPath, abs).split(path.sep).join('/'));
    }
  };
  walk(path.join(appPath, 'Contents', 'Resources'));
  return out.sort();
}

async function readPackaged(appPath) {
  const { getCurrentFuseWire } = builderRequire('@electron/fuses');
  const wire = await getCurrentFuseWire(appPath);
  const fuses = {};
  for (const [name, index] of fuseOptionNames()) {
    if (wire[index] !== undefined) fuses[name] = STATE_NAMES[wire[index]] || String(wire[index]);
  }
  const infoPlist = fs.readFileSync(path.join(appPath, 'Contents', 'Info.plist'), 'utf8');
  const sig = codesign(['-dv', '--verbose=2', appPath]);
  const adhoc = !sig.ok || /Signature=adhoc/.test(sig.out);
  const ents = (target) => {
    const r = codesign(['-d', '--entitlements', '-', '--xml', target]);
    return r.ok && /<plist/.test(r.stdout) ? plistTrueKeys(r.stdout) : null;
  };
  const frameworks = path.join(appPath, 'Contents', 'Frameworks');
  const helpers = {};
  for (const name of fs.readdirSync(frameworks).filter((n) => / Helper(?: \([A-Za-z]+\))?\.app$/.test(n)).sort()) {
    helpers[name] = ents(path.join(frameworks, name));
  }
  const mainEntitlements = ents(appPath);
  const thirdParty = {};
  // Unsigned build:dev bundles have no entitlements anywhere; skip the walk.
  if (mainEntitlements) {
    for (const rel of bundledMachO(appPath)) thirdParty[rel] = ents(path.join(appPath, rel));
  }
  return {
    fuses,
    adhoc,
    asar: { plistHash: plistAsarHash(infoPlist), headerHash: asarHeaderHash(path.join(appPath, 'Contents', 'Resources', 'app.asar')) },
    mainEntitlements,
    helpers,
    thirdParty,
  };
}

async function verifyApp(appPath, { requireSigned = false } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const expected = expectedFromBuildConfig(pkg.build);
  const actual = await readPackaged(path.resolve(appPath));
  return { ...compareHardening({ expected, actual, requireSigned }), actual };
}

async function main(argv) {
  const appPath = argv.find((a) => !a.startsWith('--'));
  if (!appPath) {
    console.error('usage: node build/verify-hardening.js <path to .app> [--require-signed]');
    return 2;
  }
  const { problems, notes, actual } = await verifyApp(appPath, { requireSigned: argv.includes('--require-signed') });
  for (const [name, state] of Object.entries(actual.fuses)) console.log(`${name}: ${state}`);
  console.log(`asar header hash: ${actual.asar.headerHash || 'none'} (Info.plist ${actual.asar.plistHash || 'none'})`);
  for (const [name, e] of Object.entries(actual.helpers)) console.log(`${name}: ${e ? e.join(', ') : 'no entitlements'}`);
  const dlv = Object.entries(actual.thirdParty).filter(([, e]) => e && e.includes('com.apple.security.cs.disable-library-validation'));
  console.log(`bundled Mach-O checked: ${Object.keys(actual.thirdParty).length}, with disable-library-validation: ${dlv.length}`);
  for (const n of notes) console.log(`note: ${n}`);
  for (const p of problems) console.error(`FAIL: ${p}`);
  console.log(problems.length ? 'hardening check FAILED' : 'hardening check OK');
  return problems.length ? 1 : 0;
}

module.exports = {
  expectedFuses, plistTrueKeys, compareHardening, expectedFromBuildConfig, verifyApp,
  asarHeaderHash, plistAsarHash, isMachO, THIRD_PARTY_BINARIES,
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
}
