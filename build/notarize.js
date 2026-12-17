'use strict';

const { spawnSync } = require('child_process');

/**
 * electron-builder afterSign hook for macOS notarization.
 * No-ops automatically when APPLE_ID env vars are absent (local dev / unsigned builds).
 * Runs during `npm run build:signed` when all required env vars are present.
 *
 * Required env vars:
 *   APPLE_ID                    — your Apple ID email
 *   APPLE_APP_SPECIFIC_PASSWORD — app-specific password (not your account password)
 *   APPLE_TEAM_ID               — your Developer Team ID (10-char string)
 *
 * Requires @electron/notarize as a devDependency:
 *   npm install --save-dev @electron/notarize
 */

function runOrThrow(label, command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdout = result.stdout ? String(result.stdout) : '';
  const stderr = result.stderr ? String(result.stderr) : '';
  if (result.error || result.status !== 0) {
    const reason = result.error ? `${result.error.message}\n` : '';
    throw new Error(`[notarize] ${label} failed\n${reason}${stdout}${stderr}`.trim());
  }
  return `${stdout}${stderr}`.trim();
}

// Non-throwing signature inspection: `codesign -dv` exits non-zero on an
// unsigned/adhoc bundle, and this call must survive that (and a missing
// appPath) to make its decision — it runs BEFORE the credential check below,
// specifically so a missing credential can be told apart from "nothing to
// notarize".
function inspectSignature(appPath) {
  const result = spawnSync('codesign', ['-dv', '--verbose=4', appPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdout = result.stdout ? String(result.stdout) : '';
  const stderr = result.stderr ? String(result.stderr) : '';
  return `${stdout}${stderr}`;
}

// A bundle is on the DISTRIBUTION track exactly when it carries a real
// Developer ID Application signature — the same signal build/beforeBuild.js
// uses for its own `signed` detection (CSC_LINK / a resolvable local
// identity). An adhoc or unsigned bundle (plain `npm run build`, or
// `build:dev` with `--config.mac.identity=null`) was never headed for another
// machine's Gatekeeper and has nothing to notarize, so skipping there is
// correct. A Developer-ID-signed bundle IS headed for distribution, so from
// here on missing credentials must be a hard failure, not a silent no-op.
function isDeveloperIdSigned(signatureInfo) {
  return /Authority=Developer ID Application/.test(signatureInfo) && !/Signature=adhoc/.test(signatureInfo);
}

// Pure decision, split out from the I/O above so REL-4's fail-closed behavior
// (throw when a distribution-track build has no notarization credentials) is
// testable without a real signed .app bundle or shelling out to codesign.
//
// @returns {null} credentials are present — proceed to notarize.
// @returns {{skip: true}} no credentials, but nothing to notarize (dev build).
// @returns {{skip: false, error: Error}} no credentials on a distribution
//   build — the caller must throw `error`, never publish silently.
function decideCredentialFailure({ distributionTrack, keychainProfile, hasIdTriplet }) {
  if (keychainProfile || hasIdTriplet) return null;
  if (!distributionTrack) return { skip: true };
  return {
    skip: false,
    error: new Error(
      '[notarize] Refusing to continue: the app bundle is signed with a Developer ID Application ' +
      'certificate (a distribution-track build) but no notarization credentials were supplied. Set ' +
      'APPLE_KEYCHAIN_PROFILE (+ APPLE_TEAM_ID), or APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / ' +
      'APPLE_TEAM_ID, before running a signed build or publish. A signed-but-unnotarized build is ' +
      'rejected by Gatekeeper on every machine but the one that built it, and must never be ' +
      'published.'
    ),
  };
}

exports.default = async function notarize(context) {
  const { electronPlatformName } = context;
  if (electronPlatformName !== 'darwin') return;

  const appName = context.packager.appInfo.productFilename;
  const appPath = `${context.appOutDir}/${appName}.app`;

  const keychainProfile = process.env.APPLE_KEYCHAIN_PROFILE;
  const appleId = process.env.APPLE_ID;
  const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID;
  const hasIdTriplet = !!(appleId && appleIdPassword && teamId);

  const distributionTrack = isDeveloperIdSigned(inspectSignature(appPath));
  const credentialFailure = decideCredentialFailure({ distributionTrack, keychainProfile, hasIdTriplet });
  if (credentialFailure) {
    if (credentialFailure.skip) {
      console.log('[notarize] Neither APPLE_KEYCHAIN_PROFILE nor APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID set — skipping notarization (unsigned/dev build, nothing to notarize)');
      return;
    }
    throw credentialFailure.error;
  }
  // The signature preflight below compares the bundle's TeamIdentifier against
  // APPLE_TEAM_ID, which is required in both credential modes (it is public —
  // printed on the Developer ID certificate — so a keychain profile does not
  // exempt the caller from stating which team the bundle must belong to).
  if (!teamId) {
    throw new Error('[notarize] APPLE_TEAM_ID must be set (public team identifier) even when using APPLE_KEYCHAIN_PROFILE.');
  }

  // Pull the bundle id from electron-builder so this stays in sync with
  // package.json#build.appId — never hardcode it here.
  const appBundleId = context.packager.appInfo.id;

  console.log(`[notarize] Notarizing ${appPath} (bundle: ${appBundleId}, team: ${teamId})...`);

  console.log('[notarize] Preflight: verifying Developer ID signature...');
  runOrThrow('codesign verification', 'codesign', [
    '--verify',
    '--deep',
    '--strict',
    '--verbose=4',
    appPath,
  ]);

  const signatureInfo = runOrThrow('codesign display', 'codesign', [
    '-dv',
    '--verbose=4',
    appPath,
  ]);
  const interestingSignatureLines = signatureInfo
    .split('\n')
    .filter((line) => /Authority=|TeamIdentifier=|Runtime Version=|Timestamp=|Identifier=/.test(line));
  console.log(`[notarize] Signature info:\n${interestingSignatureLines.join('\n')}`);

  if (/Signature=adhoc/.test(signatureInfo) || !/Authority=Developer ID Application/.test(signatureInfo)) {
    throw new Error('[notarize] Refusing to notarize: app is not signed with a Developer ID Application certificate.');
  }
  if (!new RegExp(`TeamIdentifier=${teamId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(signatureInfo)) {
    throw new Error('[notarize] Refusing to notarize: signed app TeamIdentifier does not match APPLE_TEAM_ID.');
  }

  let notarizePackage;
  try {
    notarizePackage = require('@electron/notarize');
  } catch (e) {
    throw new Error(
      '[notarize] @electron/notarize is not installed.\n' +
      'Run: npm install --save-dev @electron/notarize\n' +
      e.message
    );
  }

  // Keychain profile wins: credentials stay in the macOS keychain (created via
  // `xcrun notarytool store-credentials`) and never pass through the environment.
  const credentials = keychainProfile
    ? { keychainProfile }
    : { appleId, appleIdPassword, teamId };
  console.log(`[notarize] Using ${keychainProfile ? `keychain profile "${keychainProfile}"` : 'APPLE_ID env credentials'}...`);
  await notarizePackage.notarize({
    appBundleId,
    appPath,
    ...credentials,
  });

  console.log('[notarize] Notarization complete. Validating stapled ticket...');

  // @electron/notarize staples successful submissions. Keep this as a strict
  // validation step so CI fails before publishing an unstapled release.
  runOrThrow('stapler validation', 'xcrun', ['stapler', 'validate', appPath]);
  console.log('[notarize] Stapled ticket validated — notarized=true.');
};

// Exposed for tests only (REL-4): the pure decision and the signature-shape
// predicate are unit-testable without a real Developer-ID-signed .app bundle.
exports._isDeveloperIdSigned = isDeveloperIdSigned;
exports._decideCredentialFailure = decideCredentialFailure;
exports._inspectSignature = inspectSignature;
