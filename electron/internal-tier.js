'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// INTERNAL-TIER GATE — the ONE flag/site (Track A §6, DECISIONS.md D2/D4)
// ─────────────────────────────────────────────────────────────────────────────
// THE single site that enables/disables the entire internal-only tier. When the
// gate is OFF (the default in every packaged / production / public path):
//   • no host view, no CDP observer, no capture IPC, no capture screen
//   • no TikTok-comments scraper (D2), no InnerTube fetch (D4)
//   • no session partitions, no credential vault
//   • internalTierAllows() returns false for EVERYTHING
// The tier is INVISIBLE and the shippable core behaves exactly as if the tier did
// not exist. See docs/oauth-migration/design/TRACK-A-PASSIVE-CAPTURE.md §6 and
// docs/oauth-migration/RESEARCH.md.
//
// ── Why two conditions (belt-and-suspenders, §6.2) ──────────────────────────
//   ENABLED = explicit opt-in env  AND  build-stamp says this is an internal build.
//   The env var ALONE cannot turn the tier on in a public artifact (no build
//   stamp present → isInternalBuild() is false). A leaked env in production is
//   therefore physically inert.
//
// ── Removability (§6.6) ──────────────────────────────────────────────────────
//   This module imports NOTHING from electron/** or src/** — only node builtins
//   (fs, path). Deleting electron/internal-tier.js (+ electron/internal-tier/ +
//   electron/internal-tier-build.json) removes the tier with zero core changes.
//   The tos-guard kill-switch is NOT weakened here: internalTierAllows()
//   composes a SEPARATE, narrower permit for exactly the two human-approved
//   active exceptions (D2 TikTok-comments, D4 YouTube-Music InnerTube) and is
//   independent of tos-guard's BLOCKED/SANCTIONED membership.
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs');
const path = require('path');

// The two human-approved active exceptions (DECISIONS.md D2 + D4). This is the
// COMPLETE allow-set: nothing else is ever permitted by the tier, by design.
//   D2 — TikTok comment text: app-driven navigation, context 'comments' ONLY.
//   D4 — YouTube-Music InnerTube: anonymous public song-level streams.
const TIER_EXCEPTIONS = Object.freeze([
  { platform: 'tiktok', context: 'comments' }, // D2
  { platform: 'youtubemusic', context: null }, // D4 (any context)
]);

/**
 * Explicit opt-in env present? The tier design uses SA_INTERNAL_TIER=1; the test
 * harness alias INTERNAL_TIER=1 is also honored. Only the exact string '1' counts
 * (mirrors tos-guard's ALLOW_LEGACY_COLLECTION discipline).
 * @returns {boolean}
 */
function tierEnvOptIn() {
  if (typeof process === 'undefined' || !process.env) return false;
  return process.env.SA_INTERNAL_TIER === '1' || process.env.INTERNAL_TIER === '1';
}

/**
 * Build-stamp check (§6.2). True ONLY for an internal build:
 *   • an optional electron/internal-tier-build.json exists with { "internalTier": true }, OR
 *   • the opt-in env is set AND SA_INTERNAL_TIER_TEST_BUILD=1 (the explicit test
 *     build-stamp the tier tests set, so no real build artifact is needed offline).
 * A public release ships neither, so isInternalBuild() is false there and the env
 * var alone cannot enable the tier.
 * @returns {boolean}
 */
function isInternalBuild() {
  // Explicit test build-stamp — lets the offline suite exercise the ON path
  // without writing a packaged build artifact. Never set in a public build.
  if (typeof process !== 'undefined' && process.env
    && process.env.SA_INTERNAL_TIER_TEST_BUILD === '1'
    && tierEnvOptIn()) {
    return true;
  }
  // Optional build-stamp file written by the internal build script.
  try {
    const stampPath = path.join(__dirname, 'internal-tier-build.json');
    if (!fs.existsSync(stampPath)) return false;
    const raw = fs.readFileSync(stampPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && parsed.internalTier === true;
  } catch (_err) {
    // A missing/unreadable/malformed stamp is treated as "not an internal build".
    return false;
  }
}

/**
 * The ONE flag. True only when the explicit opt-in env is set AND this is an
 * internal build. False by default in every packaged/production/public path.
 * Evaluated live (not cached at module load) so tests can flip the env/stamp
 * deterministically, exactly like tos-guard.isLegacyCollectionAllowed().
 * @returns {boolean}
 */
function internalTierEnabled() {
  return tierEnvOptIn() && isInternalBuild();
}

/**
 * The SEPARATE, narrower permit predicate (§6.4 composition helper). Returns true
 * ONLY for the two human-approved active exceptions AND only when the tier is on.
 * INDEPENDENT of tos-guard's BLOCKED/SANCTIONED membership — even a platform that
 * tos-guard now SANCTIONS (e.g. tiktok stats) is NOT permitted by this predicate
 * with the tier off. Everything else still flows through assertCollectionAllowed().
 *   D2: internalTierAllows('tiktok','comments') — context must be 'comments'.
 *   D4: internalTierAllows('youtubemusic')       — any context.
 * @param {string} platform base platform key
 * @param {string} [context] e.g. 'comments' | 'scrape'
 * @returns {boolean}
 */
function internalTierAllows(platform, context) {
  if (!internalTierEnabled()) return false;
  const p = String(platform || '').toLowerCase();
  for (const ex of TIER_EXCEPTIONS) {
    if (ex.platform !== p) continue;
    if (ex.context === null || ex.context === context) return true;
  }
  return false;
}

/**
 * Throw BEFORE any tier-gated active path if internalTierAllows() is false. Mirrors
 * tos-guard.assertCollectionAllowed's message discipline + E_TOS_BLOCKED code so a
 * caller (e.g. comments-runner via WU-B0d) surfaces a consistent failed-run error.
 * The error points at the migration research doc, never leaks internals.
 * @param {string} platform base platform key
 * @param {string} [context] e.g. 'comments' | 'scrape'
 */
function assertInternalTierAllowed(platform, context = 'scrape') {
  if (internalTierAllows(platform, context)) return;
  const err = new Error(
    `Collection for "${platform}" is disabled: this method (${context}) uses ` +
    `automated access / browser control that may violate the platform's Terms of ` +
    `Service. It is permitted only inside the internal-only tier, which is off. ` +
    `Use the official API or CSV import instead. ` +
    `(See docs/oauth-migration/RESEARCH.md)`
  );
  err.code = 'E_TOS_BLOCKED';
  err.platform = platform;
  throw err;
}

module.exports = {
  internalTierEnabled,
  internalTierAllows,
  isInternalBuild,
  assertInternalTierAllowed,
};
