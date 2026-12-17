'use strict';

// Runtime identity (audit finding F-01).
//
// A 1.0.2 checkout and this 1.5 checkout are the SAME Electron app as far as
// Electron is concerned: same package name, therefore the same default
// userData directory, therefore the same single-instance lock and the same
// stores/DB/log. Launching one while the other runs silently loses the lock
// and exits, or — worse — the two contend for one profile.
//
// This module derives a DISTINCT identity for non-packaged (dev) launches
// deterministically from the checkout path, so two dev builds coexist. It is
// deliberately electron-free and side-effect-free at load time so it can be
// unit tested under plain node; main.js applies what it returns.
//
// PACKAGED BEHAVIOUR IS UNCHANGED: real appId, the default shared profile,
// plain product title, and the existing SA_USER_DATA_DIR escape hatch still
// wins where it is set.
//
// ── THE OS-LEVEL NAME FOLLOWS THE PROFILE, NOT THE CHECKOUT (2026-09-01) ──
// `app.setName()` is what Electron keys the safeStorage keychain item on
// ("<name> Safe Storage") — i.e. the key that decrypts `<profile>/secrets.enc`.
// The first cut of F-01 renamed EVERY dev launch to `fanmetrics-dev-<fp>`,
// including one pointed at the shared profile via SA_USER_DATA_DIR. That
// profile's secrets.enc had been written under the legacy name, so the renamed
// launch minted a fresh keychain key that could not decrypt it: every stored
// credential read as "not connected" and every save failed with
// E_SECRETS_CORRUPT ("wrong machine key") — found live when a TikTok Login Kit
// client key would not save. `osAppName` is therefore: the base name whenever
// the profile is the operator's (env) or the packaged default, and the
// fingerprinted dev name ONLY for the derived, checkout-private profile — the
// one case where two builds must not share a keychain item. `appName` keeps
// its old meaning (the dev build's display identity) so nothing else moves.

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

// Director ruling: the design generation is this constant. Never invent another.
const DESIGN_GENERATION = 'V5 Signal';
const PRODUCT_TITLE = 'Fanmetrics';
const PACKAGED_APP_ID = 'com.fanmetrics.desktop';
const DEV_APP_ID_PREFIX = 'com.fanmetrics.desktop.dev';
// Written into the winning instance's own profile so a LOSING instance can
// name the build it is contending with instead of guessing.
const RUNNING_BUILD_MARKER = 'running-build.json';

function _str(v) {
  return (typeof v === 'string' && v.trim() !== '') ? v.trim() : null;
}

/**
 * Stable 8-hex fingerprint of a checkout path. Deterministic per path (same
 * checkout → same profile across launches) and different per path (a second
 * checkout → a second profile).
 */
function checkoutFingerprint(checkoutPath) {
  const norm = path.resolve(String(checkoutPath || ''));
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 8);
}

/**
 * deriveRuntimeIdentity({
 *   packaged, checkoutPath, envUserDataDir, defaultUserDataDir, appName, version
 * }) → {
 *   packaged, generation, fingerprint, appId, appName, userDataDir,
 *   profileSource, windowTitle, checkoutPath, version
 * }
 *
 * `userDataDir === null` means "leave Electron's default alone" — the packaged
 * path, byte-identical to today.
 */
function deriveRuntimeIdentity(opts) {
  const o = opts || {};
  const packaged = o.packaged === true;
  const baseName = _str(o.appName) || 'fanmetrics';
  const version = _str(o.version);
  const checkoutPath = _str(o.checkoutPath);
  const env = _str(o.envUserDataDir);
  const defaultUserDataDir = _str(o.defaultUserDataDir);

  if (packaged) {
    return Object.freeze({
      packaged: true,
      generation: DESIGN_GENERATION,
      fingerprint: null,
      appId: PACKAGED_APP_ID,
      appName: baseName,
      // The env escape hatch predates this module and is honoured first in
      // BOTH modes — it is never set by the packaged app, but if someone does
      // set it the historical behaviour (isolated profile) is preserved.
      userDataDir: env,
      profileSource: env ? 'env' : 'packaged-default',
      // Packaged never renames; the keychain item is the product's own.
      osAppName: baseName,
      defaultUserDataDir,
      windowTitle: PRODUCT_TITLE,
      checkoutPath,
      version,
    });
  }

  const fingerprint = checkoutFingerprint(checkoutPath || process.cwd());
  const devName = `${baseName}-dev-${fingerprint}`;
  const derivedDir = defaultUserDataDir
    ? path.join(path.dirname(defaultUserDataDir), devName)
    : null;

  return Object.freeze({
    packaged: false,
    generation: DESIGN_GENERATION,
    fingerprint,
    appId: `${DEV_APP_ID_PREFIX}.${fingerprint}`,
    appName: devName,
    userDataDir: env || derivedDir,
    profileSource: env ? 'env' : 'derived',
    // The keychain/safeStorage identity: the PROFILE's name. An env-selected
    // profile (the operator pointing this checkout at their real data) keeps
    // the base name so its secrets.enc stays decryptable; only the derived,
    // checkout-private profile gets the fingerprinted name.
    osAppName: env ? baseName : devName,
    defaultUserDataDir,
    windowTitle: `${PRODUCT_TITLE} — ${DESIGN_GENERATION} (dev ${fingerprint})`,
    checkoutPath,
    version,
  });
}

function describeBuild(b) {
  if (!b || typeof b !== 'object') return 'an unidentified build';
  const bits = [];
  if (_str(b.version)) bits.push(`version ${_str(b.version)}`);
  if (_str(b.generation)) bits.push(_str(b.generation));
  if (_str(b.shortSha)) bits.push(_str(b.shortSha));
  if (_str(b.checkoutPath)) bits.push(_str(b.checkoutPath));
  return bits.length ? bits.join(' · ') : 'an unidentified build';
}

/**
 * The user-facing text for a lost single-instance lock. Names the OTHER build
 * when its marker could be read, and always names THIS one plus the contended
 * profile — the point of the dialog is that the launch no longer disappears
 * without explanation.
 */
function singletonConflictMessage(opts) {
  const o = opts || {};
  const self = o.self || {};
  const other = o.other || null;
  const profile = _str(o.userDataDir) || 'the default profile';
  const lines = [];
  lines.push('Another Fanmetrics build already holds the single-instance lock for this profile, so this launch stopped.');
  lines.push('');
  lines.push(other
    ? `Already running: ${describeBuild(other)}`
    : 'Already running: a Fanmetrics build that did not report its identity.');
  lines.push(`This launch:    ${describeBuild(self)}`);
  lines.push(`Profile:        ${profile}`);
  return lines.join('\n');
}

/**
 * A dev launch that has just been moved off the shared default profile starts
 * EMPTY, which looks exactly like data loss. This returns the one-line notice
 * to log in that case (derived profile absent, shared default present), and
 * null otherwise. Purely informational — nothing is copied or moved: the old
 * profile is left untouched and is still reachable via SA_USER_DATA_DIR.
 */
function legacyProfileNotice(identity) {
  const id = identity || {};
  const defaultUserDataDir = id.defaultUserDataDir;
  if (id.packaged === true) return null;
  if (id.profileSource !== 'derived') return null;
  const legacy = _str(defaultUserDataDir);
  const derived = _str(id.userDataDir);
  if (!legacy || !derived || legacy === derived) return null;
  try {
    if (fs.existsSync(derived)) return null;
    if (!fs.existsSync(legacy)) return null;
  } catch (_) {
    return null;
  }
  return `[main] this dev build now uses its own profile at ${derived}. `
    + `The previously shared profile at ${legacy} is untouched — `
    + `relaunch with SA_USER_DATA_DIR="${legacy}" to run against it.`;
}

const SINGLETON_DIALOG_TITLE = 'Fanmetrics is already running';

/**
 * The singleton-loss report. Injected `showErrorBox` (electron's dialog) and
 * `readMarker` keep this unit-testable without electron.
 *
 * PACKAGED IS UNCHANGED: a packaged build that loses the lock still exits
 * silently, exactly as it does today. The visible dialog is a dev-build
 * affordance for the two-checkout case that F-01 is about.
 *
 * Returns { shown, title, message } — message is null when nothing was shown.
 */
function reportSingletonLoss(opts) {
  const o = opts || {};
  const identity = o.identity || {};
  if (identity.packaged === true) return { shown: false, title: null, message: null };

  const userDataDir = _str(o.userDataDir);
  const readMarker = typeof o.readMarker === 'function' ? o.readMarker : readRunningBuildMarker;
  let other = null;
  try { other = readMarker(userDataDir); } catch (_) { other = null; }

  const message = singletonConflictMessage({
    self: {
      version: identity.version,
      generation: identity.generation,
      shortSha: _str(o.shortSha),
      checkoutPath: identity.checkoutPath,
    },
    other,
    userDataDir,
  });

  if (typeof o.showErrorBox === 'function') {
    try { o.showErrorBox(SINGLETON_DIALOG_TITLE, message); } catch (_) { /* never block the exit */ }
  }
  return { shown: true, title: SINGLETON_DIALOG_TITLE, message };
}

function markerPath(userDataDir) {
  return path.join(String(userDataDir || ''), RUNNING_BUILD_MARKER);
}

/** Best-effort; never throws, never blocks a launch. */
function writeRunningBuildMarker(userDataDir, identity, extra) {
  if (!_str(userDataDir)) return false;
  try {
    const id = identity || {};
    const payload = {
      version: _str(id.version),
      generation: _str(id.generation) || DESIGN_GENERATION,
      shortSha: _str(extra && extra.shortSha),
      checkoutPath: _str(id.checkoutPath),
      packaged: id.packaged === true,
      pid: typeof process.pid === 'number' ? process.pid : null,
      startedAt: new Date().toISOString(),
    };
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(markerPath(userDataDir), JSON.stringify(payload, null, 2));
    return true;
  } catch (_) {
    return false;
  }
}

/** Best-effort; returns null when absent or unreadable. */
function readRunningBuildMarker(userDataDir) {
  if (!_str(userDataDir)) return null;
  try {
    const raw = fs.readFileSync(markerPath(userDataDir), 'utf8');
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object') ? parsed : null;
  } catch (_) {
    return null;
  }
}

let _shaCache;
/**
 * Short git SHA of the checkout, or null. Never throws, never fabricates: a
 * packaged build with no .git alongside it returns null and the renderer
 * renders its typed-absent state.
 */
function readShortSha(repoRoot, opts) {
  const o = opts || {};
  if (_shaCache !== undefined && o.noCache !== true) return _shaCache;
  let out = null;
  try {
    const root = _str(repoRoot);
    if (root && fs.existsSync(path.join(root, '.git'))) {
      const res = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 5000,
      });
      const val = res && res.status === 0 ? _str(res.stdout) : null;
      if (val && /^[0-9a-f]{4,40}$/i.test(val)) out = val;
    }
  } catch (_) {
    out = null;
  }
  if (o.noCache !== true) _shaCache = out;
  return out;
}

module.exports = {
  DESIGN_GENERATION,
  PRODUCT_TITLE,
  PACKAGED_APP_ID,
  DEV_APP_ID_PREFIX,
  RUNNING_BUILD_MARKER,
  SINGLETON_DIALOG_TITLE,
  reportSingletonLoss,
  legacyProfileNotice,
  checkoutFingerprint,
  deriveRuntimeIdentity,
  describeBuild,
  singletonConflictMessage,
  markerPath,
  writeRunningBuildMarker,
  readRunningBuildMarker,
  readShortSha,
};
