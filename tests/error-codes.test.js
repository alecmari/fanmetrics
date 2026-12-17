'use strict';

// tests/error-codes.test.js
// Table-driven coverage for electron/shared/error-codes.js

const test = require('node:test');
const assert = require('node:assert/strict');

const { ERROR_CATALOG, classifyError, resolveError, KNOWN_CODES } =
  require('../electron/shared/error-codes');

// ── Catalog completeness ──────────────────────────────────────────────────────

test('ERROR_CATALOG contains at least 150 codes', () => {
  // Taxonomy table rows 1–151 minus 2 removed phantoms (rows 36–37) = 149
  // canonical codes, plus E_UNKNOWN added by this module = 150 minimum.
  const count = Object.keys(ERROR_CATALOG).length;
  assert.ok(count >= 150, `expected ≥150 codes, got ${count}`);
});

test('every catalog entry has required shape', () => {
  // 'connections' added for SPOTIFY_NOT_CONFIGURED (item 4a): Spotify creds live
  // on the Connections screen, not Settings. The health view maps fix='connections'
  // to the Connections route (or falls back to no button until the health-owning
  // wave adds the branch — safe, not crashing).
  const validFixes = new Set(['relogin', 'retry', 'fixdata', 'healthcheck', 'settings', 'connections', 'none']);
  for (const [code, entry] of Object.entries(ERROR_CATALOG)) {
    assert.ok(typeof entry.plainCause === 'string' && entry.plainCause.length > 0,
      `${code}: plainCause must be a non-empty string`);
    assert.ok(typeof entry.suggestedAction === 'string' && entry.suggestedAction.length > 0,
      `${code}: suggestedAction must be a non-empty string`);
    assert.ok(validFixes.has(entry.fix),
      `${code}: fix must be one of [${[...validFixes].join(',')}], got '${entry.fix}'`);
    assert.ok(typeof entry.transient === 'boolean',
      `${code}: transient must be boolean`);
  }
});

test('KNOWN_CODES matches ERROR_CATALOG keys', () => {
  const catalogKeys = new Set(Object.keys(ERROR_CATALOG));
  for (const code of KNOWN_CODES) {
    assert.ok(catalogKeys.has(code), `KNOWN_CODES contains '${code}' not in ERROR_CATALOG`);
  }
  assert.equal(KNOWN_CODES.size, catalogKeys.size, 'KNOWN_CODES and ERROR_CATALOG must have same size');
});

test('spot-check: E_UNKNOWN is in catalog with fix=none', () => {
  const e = ERROR_CATALOG.E_UNKNOWN;
  assert.ok(e, 'E_UNKNOWN must exist');
  assert.equal(e.fix, 'none');
  assert.equal(e.transient, false);
});

test('spot-check: sample of key catalog entries', () => {
  assert.equal(ERROR_CATALOG.TIKTOK_THROTTLED_OR_CHALLENGED.fix, 'retry');
  assert.equal(ERROR_CATALOG.TIKTOK_THROTTLED_OR_CHALLENGED.transient, true);

  assert.equal(ERROR_CATALOG.INSTAGRAM_AUTH_REQUIRED.fix, 'relogin');
  assert.equal(ERROR_CATALOG.FACEBOOK_NOT_CONFIGURED.fix, 'settings');
  assert.equal(ERROR_CATALOG.E_CHROMIUM_INSTALL_FAILED.fix, 'healthcheck');
  assert.equal(ERROR_CATALOG.E_YOUTUBE_CHANNEL_NOT_FOUND.fix, 'fixdata');
  assert.equal(ERROR_CATALOG.ENOSPC_WRITE.fix, 'healthcheck');
  assert.equal(ERROR_CATALOG.CANCELLED.fix, 'retry');
  assert.equal(ERROR_CATALOG.CANCELLED.transient, true);

  // lowercase post-visual-asset reason codes
  assert.ok(ERROR_CATALOG.invalid_post_id, 'invalid_post_id must exist');
  assert.ok(ERROR_CATALOG.too_large, 'too_large must exist');
  assert.ok(ERROR_CATALOG.db_unavailable, 'db_unavailable must exist');

  // Creative Analysis codes
  assert.ok(ERROR_CATALOG.SIDECAR_FAILED, 'SIDECAR_FAILED must exist');
  assert.equal(ERROR_CATALOG.MODEL_NOT_INSTALLED.fix, 'settings');

  // AI Chat codes
  assert.ok(ERROR_CATALOG.CONTEXT_OVERFLOW, 'CONTEXT_OVERFLOW must exist');
  assert.ok(ERROR_CATALOG.MESSAGE_TOO_LARGE, 'MESSAGE_TOO_LARGE must exist');
});

// ── classifyError — strategy (a): code token already in message ───────────────

const STRATEGY_A_CASES = [
  // Code token present verbatim
  ['TIKTOK_THROTTLED_OR_CHALLENGED', 'TIKTOK_THROTTLED_OR_CHALLENGED'],
  ['E_SESSION_MISSING', 'E_SESSION_MISSING'],
  ['INSTAGRAM_NOT_CONFIGURED', 'INSTAGRAM_NOT_CONFIGURED'],
  ['FACEBOOK_NOT_CONFIGURED', 'FACEBOOK_NOT_CONFIGURED'],
  ['TIKTOK_NOT_CONFIGURED', 'TIKTOK_NOT_CONFIGURED'],
  ['SPOTIFY_NOT_CONFIGURED', 'SPOTIFY_NOT_CONFIGURED'],
  ['TWITCH_NOT_CONFIGURED', 'TWITCH_NOT_CONFIGURED'],
  ['SOUNDCLOUD_NOT_CONFIGURED', 'SOUNDCLOUD_NOT_CONFIGURED'],
  ['BLUESKY_NOT_CONFIGURED', 'BLUESKY_NOT_CONFIGURED'],
  ['INSTAGRAM_AUTH_REQUIRED', 'INSTAGRAM_AUTH_REQUIRED'],
  ['FACEBOOK_AUTH_REQUIRED', 'FACEBOOK_AUTH_REQUIRED'],
  ['TIKTOK_AUTH_REQUIRED', 'TIKTOK_AUTH_REQUIRED'],
  ['SOUNDCLOUD_AUTH_REQUIRED', 'SOUNDCLOUD_AUTH_REQUIRED'],
  ['YOUTUBE_QUOTA_EXCEEDED', 'YOUTUBE_QUOTA_EXCEEDED'],
  ['E_YOUTUBE_API_KEY_MISSING', 'E_YOUTUBE_API_KEY_MISSING'],
  ['E_BROWSER_LAUNCH_FAILED', 'E_BROWSER_LAUNCH_FAILED'],
  ['CANCELLED', 'User CANCELLED the run'],
  // Embedded in a longer message
  ['E_RATE_LIMITED', 'Platform E_RATE_LIMITED after 5 retries'],
  ['E_APIFY_ACTOR_TIMEOUT', 'Apify failed: E_APIFY_ACTOR_TIMEOUT exceeded 300s'],
];

test('classifyError strategy (a): returns code when token present in message', () => {
  for (const [expected, input] of STRATEGY_A_CASES) {
    const result = classifyError(input);
    assert.equal(result, expected, `input "${input}" → expected "${expected}", got "${result}"`);
  }
});

// ── classifyError — strategy (b): pattern matching ───────────────────────────

const STRATEGY_B_CASES = [
  // browser-launch families
  ['E_BROWSER_LAUNCH_FAILED', 'browser failed to launch after 3 retries'],
  ['E_BROWSER_LAUNCH_FAILED', 'playwright launch error: ENOENT'],
  ['E_BROWSER_PROFILE_LOCKED', 'Browser profile locked — SingletonLock held'],
  ['E_CHROMIUM_INSTALL_FAILED', 'chromium executable not found after install'],

  // auth / not-configured generic patterns
  ['INSTAGRAM_NOT_CONFIGURED', 'Error: not configured for instagram'],
  ['FACEBOOK_AUTH_REQUIRED', 'facebook authentication required'],
  ['E_SESSION_MISSING', 'auth required — session expired'],

  // throttle / captcha
  ['TIKTOK_THROTTLED_OR_CHALLENGED', 'TikTok is CHALLENGED — captcha wall'],
  ['E_RATE_LIMITED', 'Platform responded with 429'],
  ['E_RATE_LIMITED', 'rate-limit hit after 10 requests'],

  // YouTube quota before generic rate-limit
  ['YOUTUBE_QUOTA_EXCEEDED', 'youtube quota exceeded for the day'],
  ['E_SHEETS_QUOTA', 'Google Sheets API 429 — sheets quota'],

  // Apify credits / quota
  ['E_APIFY_CREDITS_EXHAUSTED', 'apify credits exhausted'],

  // Timeout variants
  ['E_SCRAPE_TIMEOUT', 'scrape timed out after 5 minutes'],
  ['E_APIFY_ACTOR_TIMEOUT', 'apify actor timed out at 120s'],
  ['E_TIKTOK_NAV_TIMEOUT', 'TikTok page timed out after 25s'],

  // Disk errors
  ['ENOSPC_WRITE', 'ENOSPC: no space left on device'],
  ['EMFILE_WRITE', 'EMFILE: too many open files'],
  ['ENOMEM_WRITE', 'ENOMEM: out of memory'],

  // Network
  ['E_CONNECTOR_NETWORK', 'ECONNRESET during fetch'],
  ['E_SHEETS_NETWORK', 'network error writing to google sheets'],

  // Private / not-found variants
  ['E_PRIVATE_OR_NOT_FOUND', 'The account is private or not found'],
  ['E_SOUNDCLOUD_PROFILE_NOT_FOUND', 'soundcloud 404 — profile not found'],
  ['E_YOUTUBE_CHANNEL_NOT_FOUND', 'youtube channel not found for this handle'],
  ['E_TWITCH_USER_NOT_FOUND', 'Twitch: not found for username streamer42'],
  ['FACEBOOK_NO_DATA', 'facebook NO_DATA response on page load'],

  // SQLite
  ['E_SQLITE_MIRROR_FAILURE', 'SQLITE_CONSTRAINT_FOREIGNKEY in mirror.js'],

  // Cancelled / interrupted
  ['CANCELLED', 'interrupted (app restart)'],
  ['CANCELLED', 'run was cancelled by user'],
];

test('classifyError strategy (b): pattern-match families', () => {
  for (const [expected, input] of STRATEGY_B_CASES) {
    const result = classifyError(input);
    assert.equal(result, expected, `input "${input}" → expected "${expected}", got "${result}"`);
  }
});

// ── classifyError — strategy (c): E_UNKNOWN fallback ─────────────────────────

test('classifyError strategy (c): falls back to E_UNKNOWN for unrecognized messages', () => {
  assert.equal(classifyError('Something totally unrecognized happened'), 'E_UNKNOWN');
  assert.equal(classifyError(''), 'E_UNKNOWN');
  assert.equal(classifyError(null), 'E_UNKNOWN');
  assert.equal(classifyError(undefined), 'E_UNKNOWN');
  assert.equal(classifyError('42'), 'E_UNKNOWN');
});

// ── resolveError — placeholder substitution ───────────────────────────────────

test('resolveError: substitutes {platform} with platformLabel', () => {
  const r = resolveError('TIKTOK_NOT_CONFIGURED', { platformLabel: 'TikTok' });
  assert.equal(r.code, 'TIKTOK_NOT_CONFIGURED');
  assert.match(r.plainCause, /TikTok/);
  assert.equal(r.fix, 'settings');
  assert.equal(r.transient, false);
});

test('resolveError: uses fallback label when platformLabel absent', () => {
  const r = resolveError('E_RATE_LIMITED');
  assert.match(r.plainCause, /This platform/);
  assert.equal(r.fix, 'retry');
  assert.equal(r.transient, true);
});

test('resolveError: unknown code echoes E_UNKNOWN but preserves originalCode', () => {
  const r = resolveError('SOME_FUTURE_CODE');
  assert.equal(r.code, 'E_UNKNOWN');
  assert.equal(r.originalCode, 'SOME_FUTURE_CODE');
  assert.equal(r.fix, 'none');
  assert.equal(r.transient, false);
});

test('resolveError: unknown code with rawMessage includes first sentence in plainCause', () => {
  const r = resolveError('NOT_A_CODE', { rawMessage: 'Disk exploded. And another sentence.' });
  assert.match(r.plainCause, /Disk exploded/);
  assert.equal(r.code, 'E_UNKNOWN');
});

test('resolveError: known code does NOT append rawMessage snippet', () => {
  const r = resolveError('CANCELLED', { rawMessage: 'User hit the stop button.' });
  assert.ok(!r.plainCause.includes('User hit'), 'known code should not echo rawMessage');
});

test('resolveError: empty platformLabel falls back to "This platform"', () => {
  const r = resolveError('SPOTIFY_NOT_CONFIGURED', { platformLabel: '   ' });
  assert.match(r.plainCause, /This platform/);
});

test('resolveError: E_UNKNOWN itself resolves normally', () => {
  const r = resolveError('E_UNKNOWN');
  assert.equal(r.code, 'E_UNKNOWN');
  assert.equal(r.originalCode, 'E_UNKNOWN');
  assert.match(r.plainCause, /Something went wrong/);
});

// ── Re-login phrase family + platform-key routing (main-session fix) ──────────
// TikTok/IG/FB cookie expiry is the app's #1 recurring failure. The classifier
// must catch the PHRASINGS the scrapers emit (lib.js humanizeRunError parity),
// and must route a platform-less message via the run's platform_key.

test('classifyError catches the re-login phrase family', () => {
  assert.equal(classifyError('Instagram appears logged out'), 'INSTAGRAM_AUTH_REQUIRED');
  assert.equal(classifyError('Facebook session looks signed out'), 'FACEBOOK_AUTH_REQUIRED');
  assert.equal(classifyError('TikTok needs a re-login before comments can run'), 'TIKTOK_AUTH_REQUIRED');
  assert.equal(classifyError('login expired, please reconnect'), 'E_SESSION_MISSING');
});

test('classifyError routes by platformKey when the message names no platform', () => {
  assert.equal(classifyError('needs a re-login', { platformKey: 'tiktok' }), 'TIKTOK_AUTH_REQUIRED');
  assert.equal(classifyError('appears logged out', { platformKey: 'instagram-2' }), 'INSTAGRAM_AUTH_REQUIRED');
  assert.equal(classifyError('session expired', { platformKey: 'facebook' }), 'FACEBOOK_AUTH_REQUIRED');
  assert.equal(classifyError('not configured', { platformKey: 'spotify' }), 'SPOTIFY_NOT_CONFIGURED');
  assert.equal(classifyError('THROTTLED: too many requests', { platformKey: 'tiktok' }), 'TIKTOK_THROTTLED_OR_CHALLENGED');
});

test('classifyError message text wins over platformKey for routing', () => {
  assert.equal(classifyError('Instagram appears logged out', { platformKey: 'tiktok' }), 'INSTAGRAM_AUTH_REQUIRED');
});

// ── "session may be invalid" / "possible session expiry" family (HLTH-3) ──────
// Two real message families the classifier previously missed, both falling
// through to E_UNKNOWN: instagram-playwright-posts.js's profile-extraction
// guard ("Session may be invalid") and comments-runner.js's zero-comments
// guard for IG/FB ("possible session expiry"). Anchored on the word "session"
// so TikTok's unrelated "account may be private, suspended…" profile message
// (tiktok-profile.js) stays non-auth.

test('classifyError: Instagram "Session may be invalid" routes to INSTAGRAM_AUTH_REQUIRED', () => {
  const msg = 'Instagram: could not extract profile data for @somebody. Session may be invalid.';
  assert.equal(classifyError(msg, { platformKey: 'instagram' }), 'INSTAGRAM_AUTH_REQUIRED');
});

test('classifyError: Facebook comments "possible session expiry" routes to FACEBOOK_AUTH_REQUIRED', () => {
  const msg = 'Facebook comments could not be fetched (possible session expiry or layout change). '
    + 'Existing comments were kept — try reconnecting Facebook and retrying.';
  assert.equal(classifyError(msg, { platformKey: 'facebook' }), 'FACEBOOK_AUTH_REQUIRED');
});

test('classifyError: Instagram comments "possible session expiry" routes to INSTAGRAM_AUTH_REQUIRED', () => {
  const msg = 'Instagram comments could not be fetched (possible session expiry or layout change). '
    + 'Existing comments were kept — try reconnecting Instagram and retrying.';
  assert.equal(classifyError(msg, { platformKey: 'instagram' }), 'INSTAGRAM_AUTH_REQUIRED');
});

test('classifyError: TikTok "account may be private, suspended" stays NON-auth', () => {
  const msg = 'TikTok: could not extract profile data for @somebody. The account may be private, '
    + 'suspended, or TikTok changed their page format.';
  const code = classifyError(msg, { platformKey: 'tiktok' });
  assert.notEqual(code, 'TIKTOK_AUTH_REQUIRED');
  assert.notEqual(code, 'E_SESSION_MISSING');
});
