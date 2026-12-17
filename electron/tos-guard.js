'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// ToS kill-switch (Node / Electron side)
// ─────────────────────────────────────────────────────────────────────────────
// Single, REVERSIBLE switch that makes the app physically unable to trigger any
// platform-side data collection that relies on automated access, browser
// control, unofficial/internal endpoints, or third-party scraping actors.
//
// Decision (2026-06-10): we move to a "catch, don't trigger" posture. The app
// must not initiate requests against a platform's servers nor drive a logged-in
// browser session. Only sanctioned official APIs (key/OAuth) are permitted.
// See docs/oauth-migration/RESEARCH.md.
//
// This guard does NOT delete any code — every parser/scraper is left intact so
// its response-shaping logic can be salvaged for the passive-capture rewrite.
// It simply refuses to dispatch a blocked collector BEFORE any network call or
// browser navigation happens.
//
// ⚑ DELIBERATE TWO-TIER SPLIT: collection is intentionally divided into a
//   shippable core (official APIs + user-initiated CSV) and a separate,
//   internal-only, trivially-removable tier. This boundary is by design — keep
//   the two tiers separate. See docs/oauth-migration/RESEARCH.md.
//
// ── Reversing the kill-switch ────────────────────────────────────────────────
//   • Per-process escape hatch: set env ALLOW_LEGACY_COLLECTION=1. This is how
//     the test harness exercises the dispatch machinery with mocked I/O (no real
//     ToS-risk occurs in a test), and how a developer can temporarily restore
//     the legacy path. Production (the packaged Electron app) never sets it.
//   • Permanent re-enable: remove a platform from BLOCKED_PLATFORMS.
// ─────────────────────────────────────────────────────────────────────────────

// 3.6 posture (internal agency build — user decision 2026-06-11): the legacy
// scraper paths RETURN TO SERVICE for the social platforms. This app is an
// internal tool operating on the agency's own artists' accounts; the official
// connectors (youtube/twitch/bluesky/spotify) remain the PREFERRED source
// where they exist, and legacy scraping covers the rest. The streaming
// dashboards (Spotify S4A / Apple / Amazon / Pandora) and pitching dashboards
// (Groover / SubmitHub / Daily Playlists) move to the in-app passive capture
// window (electron/capture/) instead of the extension. Only twitter remains
// dropped (D1: API access removed upstream — not reversible by posture).
//
// Platforms permanently DROPPED — no connector, no legacy path, and the
// legacy-collection toggle does NOT revive them.
const DROPPED_PLATFORMS = new Set([
  'twitter',      // D1: permanently dropped, no connector (DECISIONS.md §D1)
]);

// Platforms whose CURRENT collection method is ToS-risky and therefore gated
// behind isLegacyCollectionAllowed(). Empty in the 3.6 internal posture (the
// dropped set above is still reported as blocked); the mechanism is kept so a
// future public build can re-populate it via one edit.
const BLOCKED_PLATFORMS = new Set([
  ...DROPPED_PLATFORMS,
  // Public build: YouTube Music has no official path — its only collector is
  // the unofficial InnerTube scraper, so it stays off until the user opts in
  // (SA_ENABLE_SCRAPERS=1). Instagram / TikTok / Facebook / SoundCloud gate
  // their legacy paths inside the scraper via isLegacyCollectionAllowed(),
  // so their official connectors keep working with scrapers off.
  'youtubemusic',
]);

// Sanctioned official APIs — documented here so the list is explicit, never
// blocked.
//   youtube    = YouTube Data API (key) + YouTube Analytics/Reporting API (OAuth)
//   twitch     = Twitch Helix API (official app access token / client_credentials)
//   bluesky    = AT Protocol public AppView (no auth required, official public API;
//                previously blocked as third-party Apify — now replaced by the
//                keyless electron/bluesky/client.js connector)
//   spotify    = Spotify Web API (client_credentials; supplementary follower +
//                popularity snapshots via GET /artists/{id})
const SANCTIONED_PLATFORMS = new Set(['youtube', 'twitch', 'bluesky', 'spotify']);

/**
 * Is the legacy (browser-control / unofficial-endpoint) collection path
 * allowed in THIS process?
 *
 * Public build: FALSE by default. Set SA_ENABLE_SCRAPERS=1 to opt in to the
 * scrapers at your own risk (they may break a platform's Terms of Service).
 * SA_DISABLE_LEGACY_COLLECTION=1 forces them off and takes precedence over
 * everything. DROPPED_PLATFORMS (twitter) are unaffected either way.
 * @returns {boolean}
 */
function isLegacyCollectionAllowed() {
  if (typeof process === 'undefined' || !process.env) return false;
  const env = process.env;
  // Hard off-switch always wins.
  if (env.SA_DISABLE_LEGACY_COLLECTION === '1') return false;
  // Public build: scrapers are OFF unless the user opts in explicitly.
  // SA_ENABLE_SCRAPERS=1 is the user-facing switch (see README, "Scrapers");
  // ALLOW_LEGACY_COLLECTION=1 is the test harness's switch.
  return env.SA_ENABLE_SCRAPERS === '1' || env.ALLOW_LEGACY_COLLECTION === '1';
}

/**
 * @param {string} basePlatform
 * @returns {boolean} true if this platform's current collection method is ToS-risky.
 */
function isBlockedPlatform(basePlatform) {
  return BLOCKED_PLATFORMS.has(String(basePlatform || '').toLowerCase());
}

/**
 * Throw BEFORE any request/navigation if the platform is blocked and the escape
 * hatch is not set. Callers (scraper-runner, comments-runner) already surface a
 * thrown error as a failed run with the message shown to the user.
 * @param {string} basePlatform
 * @param {string} [context] e.g. 'scrape' | 'comments' — for the message only.
 */
function assertCollectionAllowed(basePlatform, context = 'scrape') {
  const key = String(basePlatform || '').toLowerCase();
  if (DROPPED_PLATFORMS.has(key)) {
    // Permanently dropped — the legacy toggle does NOT revive these.
    const err = new Error(
      `Collection for "${key}" is permanently discontinued: the platform ` +
      `removed the access this app relied on. Historical data remains readable.`
    );
    err.code = 'E_TOS_BLOCKED';
    err.platform = key;
    throw err;
  }
  if (!isBlockedPlatform(key)) return;
  if (isLegacyCollectionAllowed()) return;
  const err = new Error(
    `Collection for "${key}" is disabled: this method (${context}) uses ` +
    `automated access / browser control that may violate the platform's Terms of ` +
    `Service. Use the official API or CSV import instead, ` +
    `or set SA_ENABLE_SCRAPERS=1 to opt in at your own risk (see README).`
  );
  err.code = 'E_TOS_BLOCKED';
  err.platform = key;
  throw err;
}

module.exports = {
  BLOCKED_PLATFORMS,
  DROPPED_PLATFORMS,
  SANCTIONED_PLATFORMS,
  isLegacyCollectionAllowed,
  isBlockedPlatform,
  assertCollectionAllowed,
};
