'use strict';

/**
 * electron-builder mac "sign" hook (1.6 fuses fix, ipc-surface-r2-4).
 *
 * electron-builder gives every nested executable the one entitlementsInherit
 * plist. That plist keeps disable-library-validation for the third-party
 * helper binaries we bundle (llama-server and its libggml dylibs, ffmpeg),
 * but it also landed on Electron's own Helper apps, which do not need it.
 * This hook signs as electron-builder would, except that Electron's Helper
 * apps get build/entitlements.mac.helper.plist (no library-validation
 * opt-out). After signing it runs build/verify-hardening.js on the signed
 * bundle and fails the build on any drift (fuses, asar integrity hash,
 * per-binary entitlements); a Developer ID build is checked with
 * --require-signed.
 *
 * No identity (a Mac without a Developer ID certificate, CI): electron-builder
 * only skips its own "no identity" fallback when a custom sign hook is set
 * (macPackager: noIdentity = !options.sign && identity == null), so this hook
 * mirrors it: forceCodeSigning -> fail; an arm64, universal or unknown-arch
 * app -> ad-hoc signature "-" with a warning; x64 only -> skip signing, like
 * electron-builder's reportError.
 *
 * `build:dev` sets identity=null, so electron-builder skips signing before
 * this hook is ever called.
 */

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { builderRequire } = require('./builder-deps');

const HELPER_ENTITLEMENTS = path.join(__dirname, 'entitlements.mac.helper.plist');

// <app>/Contents/Frameworks/<product> Helper.app, ... Helper (Renderer).app, etc.
const ELECTRON_HELPER_RE = /\/Contents\/Frameworks\/[^/]+ Helper(?: \([A-Za-z]+\))?\.app$/;

function isElectronHelper(filePath) {
  return ELECTRON_HELPER_RE.test(String(filePath || '').split(path.sep).join('/'));
}

function scopeOptionsForFile(optionsForFile) {
  return (filePath) => {
    const base = (typeof optionsForFile === 'function' ? optionsForFile(filePath) : null) || {};
    return isElectronHelper(filePath) ? { ...base, entitlements: HELPER_ENTITLEMENTS } : base;
  };
}

function log() {
  try {
    return builderRequire('builder-util').log;
  } catch {
    return { warn: (f, m) => console.warn(m || f), info: (f, m) => console.log(m || f) };
  }
}

/**
 * CPU slices of the app's main executable: ['arm64'], ['x86_64'], or both;
 * null when neither the binary nor electron-builder's output directory name
 * (mac, mac-arm64, mac-universal) tells.
 */
function appArchs(appPath) {
  try {
    const macos = path.join(appPath, 'Contents', 'MacOS');
    const exe = fs.readdirSync(macos).find((n) => !n.startsWith('.'));
    if (exe) {
      const r = spawnSync('lipo', ['-archs', path.join(macos, exe)], { encoding: 'utf8' });
      if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split(/\s+/);
    }
  } catch {
    // fall through to the output directory name
  }
  const dir = path.basename(path.dirname(appPath));
  if (/-universal$/.test(dir)) return ['x86_64', 'arm64'];
  if (/-arm64$/.test(dir)) return ['arm64'];
  if (dir === 'mac') return ['x86_64'];
  return null;
}

/**
 * What electron-builder's built-in signer does when no identity was found:
 * 'throw' (forceCodeSigning), 'adhoc' (arm64 must be signed to launch) or
 * 'skip' (reportError, unsigned x64 app). An unknown arch is signed ad-hoc:
 * that is harmless on x64 and required on arm64.
 */
function noIdentityPlan({ forceCodeSigning, archs }) {
  if (forceCodeSigning) return 'throw';
  if (!archs) return 'adhoc';
  return archs.includes('arm64') ? 'adhoc' : 'skip';
}

async function verifySigned(appPath, identity) {
  const { verifyApp } = require('./verify-hardening');
  const requireSigned = identity !== '-';
  const { problems, notes } = await verifyApp(appPath, { requireSigned });
  for (const n of notes) log().info({ note: n }, 'hardening check');
  if (problems.length) {
    throw new Error(`hardening check failed for ${appPath}:\n  ${problems.join('\n  ')}`);
  }
  log().info({ file: appPath, requireSigned }, 'hardening check OK');
}

function createSign({
  builderSign = (opts) => builderRequire('app-builder-lib/out/codeSign/macCodeSign').sign(opts),
  archsOf = appArchs,
  verify = verifySigned,
} = {}) {
  return async function sign(opts, packager) {
    let identity = opts.identity;
    if (!identity) {
      const plan = noIdentityPlan({ forceCodeSigning: Boolean(packager && packager.forceCodeSigning), archs: archsOf(opts.app) });
      if (plan === 'throw') {
        throw new Error('No macOS signing identity found and forceCodeSigning is set');
      }
      if (plan === 'skip') {
        log().warn({ file: opts.app }, 'no macOS signing identity found: skipped code signing (x64 app stays unsigned)');
        return undefined;
      }
      log().warn(null, 'no macOS signing identity found: falling back to ad-hoc signature (arm64 must be signed)');
      identity = '-';
    }
    // electron-builder's own signer (osx-sign with its retry); only the
    // identity fallback and the per-file options change.
    const out = await builderSign({ ...opts, identity, optionsForFile: scopeOptionsForFile(opts.optionsForFile) });
    await verify(opts.app, identity);
    return out;
  };
}

const sign = createSign();

module.exports = sign;
module.exports.default = sign;
module.exports.createSign = createSign;
module.exports.noIdentityPlan = noIdentityPlan;
module.exports.appArchs = appArchs;
module.exports.isElectronHelper = isElectronHelper;
module.exports.scopeOptionsForFile = scopeOptionsForFile;
module.exports.HELPER_ENTITLEMENTS = HELPER_ENTITLEMENTS;
