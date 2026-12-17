'use strict';

// electron/shared/error-codes.js
//
// Single backend source of truth for canonical error codes, mirroring
// docs/release-3.6/ERROR-TAXONOMY.md. Dependency-free pure CJS module — loaded
// cheaply from both the main process and from tests.
//
// fix values:
//   'relogin'    — user must reconnect / re-authenticate
//   'retry'      — transient; try again
//   'fixdata'    — user must correct a config value (URL, ID, handle)
//   'healthcheck'— run health check; disk/install/permissions issue
//   'settings'   — open Settings to complete or fix configuration
//   'none'       — no user action available / warning only

// {platform} in plainCause / suggestedAction is substituted by resolveError().

const ERROR_CATALOG = Object.freeze({
  // ── Scraper Runner ────────────────────────────────────────────────────────

  E_TOS_BLOCKED: {
    plainCause: 'Collection is permanently disabled for {platform} (ToS guard or permanent drop)',
    suggestedAction: 'For Twitter: use historical data only. Otherwise check SA_DISABLE_LEGACY_COLLECTION env var',
    fix: 'none',
    transient: false,
  },
  // 154-1 — the desktop app no longer collects at all. Distinct from
  // E_TOS_BLOCKED (a per-platform posture question): this one is about WHICH
  // APP does the collecting, and no platform, setting, or re-login changes it.
  // 1.8.4 (owner ruling 2026-11-20): sweeps run on the team's ONE collector
  // Mac (electron/collection-switch.js); every other Mac refuses with this code.
  COLLECTION_DISABLED: {
    plainCause: 'Sweeps run on the team’s collector Mac — this Mac reads and reports on data that has already been collected',
    suggestedAction: 'Run sweeps on the collector Mac; the data appears here once it syncs',
    fix: 'none',
    transient: false,
  },
  E_SESSION_MISSING: {
    plainCause: 'You have never connected Instagram or Facebook in this app',
    suggestedAction: 'Click Connect next to the platform in the artist drawer',
    fix: 'relogin',
    transient: false,
  },
  INSTAGRAM_AUTH_REQUIRED: {
    plainCause: 'Your Instagram session has expired',
    suggestedAction: 'Reconnect Instagram in Settings',
    fix: 'relogin',
    transient: false,
  },
  INSTAGRAM_NOT_CONFIGURED: {
    plainCause: '{platform} is missing a required asset ID or API credentials',
    suggestedAction: 'Complete Instagram setup in the artist drawer or Settings',
    fix: 'settings',
    transient: false,
  },
  INSTAGRAM_API_ERROR: {
    plainCause: "Instagram's API returned an unexpected error",
    suggestedAction: 'Try again in a few minutes; check Meta API credentials',
    fix: 'retry',
    transient: true,
  },
  INSTAGRAM_NO_POSTS_DISCOVERED: {
    plainCause: 'Instagram loaded but no posts were found (warning only)',
    suggestedAction: 'Check the profile is public and has posts; retry',
    fix: 'retry',
    transient: true,
  },
  INSTAGRAM_PARTIAL_POST_COLLECTION: {
    plainCause: 'Got some but not all posts (warning only)',
    suggestedAction: 'Retry for a more complete result',
    fix: 'retry',
    transient: true,
  },
  INSTAGRAM_POST_ENRICHMENT_FAILED: {
    plainCause: 'Enrichment of individual post metadata failed; basic post data is still saved',
    suggestedAction: 'Retry; if INSTAGRAM_AUTH_REQUIRED is also raised the enrichment failure is auth-driven',
    fix: 'retry',
    transient: true,
  },
  FACEBOOK_AUTH_REQUIRED: {
    plainCause: 'Your Facebook session has expired',
    suggestedAction: 'Reconnect Facebook in Settings',
    fix: 'relogin',
    transient: false,
  },
  FACEBOOK_NO_DATA: {
    plainCause: 'Facebook loaded without a login prompt but returned nothing',
    suggestedAction: 'Reconnect Facebook and verify the page ID is correct',
    fix: 'relogin',
    transient: true,
  },
  FACEBOOK_NOT_CONFIGURED: {
    plainCause: '{platform} missing required IDs or API credentials',
    suggestedAction: 'Complete Facebook setup in the artist drawer',
    fix: 'settings',
    transient: false,
  },
  FACEBOOK_GRAPH_API_FAILED: {
    plainCause: 'The Facebook API token was rejected (partial failure; scrape continues with DOM follower count)',
    suggestedAction: 'Check the Page Access Token in Settings',
    fix: 'settings',
    transient: false,
  },
  FACEBOOK_NO_POSTS_DISCOVERED: {
    plainCause: 'Facebook profile loaded but no posts extracted (warning only)',
    suggestedAction: 'Verify the page has posts and retry',
    fix: 'retry',
    transient: true,
  },
  FACEBOOK_PROFILE_STATS_FAILED: {
    plainCause: 'DOM extraction of Facebook profile follower/like stats threw or returned null; scrape continues with zeros',
    suggestedAction: "Retry; Facebook's page markup may have shifted",
    fix: 'retry',
    transient: true,
  },
  FACEBOOK_STATS_ZERO: {
    plainCause: 'Facebook profile stats were returned but all counts are zero',
    suggestedAction: 'Reconnect Facebook; verify the page ID is correct',
    fix: 'relogin',
    transient: true,
  },
  FACEBOOK_POST_COLLECTION_FAILED: {
    plainCause: 'Post list collection threw partway through; follower stats saved but posts lost',
    suggestedAction: 'Retry; the post list selector may have shifted',
    fix: 'retry',
    transient: true,
  },
  FACEBOOK_URL_RESOLUTION_FAILED: {
    plainCause: 'Anonymous URL resolution for a Facebook post link failed; post recorded with unresolved URL',
    suggestedAction: 'Retry; temporary network or redirect failure',
    fix: 'retry',
    transient: true,
  },
  FACEBOOK_GRAPH_POSTS_FAILED: {
    plainCause: 'Graph API overlay fetch of exact post engagement failed; DOM-rounded values used instead',
    suggestedAction: 'Check the Page Access Token in Settings',
    fix: 'settings',
    transient: true,
  },
  FACEBOOK_PARTIAL_POST_COLLECTION: {
    plainCause: 'Fewer posts collected than requested (distinct from zero-posts case)',
    suggestedAction: 'Retry for a more complete post set',
    fix: 'retry',
    transient: true,
  },
  TIKTOK_NOT_CONFIGURED: {
    plainCause: '{platform} missing credentials or username',
    suggestedAction: 'Add TikTok username or credentials in the artist drawer',
    fix: 'settings',
    transient: false,
  },
  TIKTOK_AUTH_REQUIRED: {
    plainCause: 'TikTok OAuth token expired',
    suggestedAction: 'Reconnect TikTok in Settings',
    fix: 'relogin',
    transient: false,
  },
  TIKTOK_API_ERROR: {
    plainCause: "TikTok's API returned an unexpected error",
    suggestedAction: 'Try again in a few minutes',
    fix: 'retry',
    transient: true,
  },
  TIKTOK_THROTTLED_OR_CHALLENGED: {
    plainCause: 'TikTok blocked the browser session after all retries',
    suggestedAction: 'Wait a few minutes; run TikTok scrapes on their own',
    fix: 'retry',
    transient: true,
  },
  TIKTOK_CAPTCHA_REQUIRED: {
    plainCause: 'TikTok is showing a CAPTCHA challenge',
    suggestedAction: 'Open the TikTok session manually in Usage & Debug and solve the CAPTCHA',
    fix: 'relogin',
    transient: false,
  },
  TIKTOK_POST_COLLECTION_FAILED: {
    plainCause: 'TikTok profile fetched but post list failed (scrape marked success)',
    suggestedAction: 'Retry for posts; follower data was saved',
    fix: 'retry',
    transient: true,
  },
  TIKTOK_NO_POSTS_DISCOVERED: {
    plainCause: 'TikTok profile reports posts but none were extracted from the page',
    suggestedAction: 'Retry; profile may be throttled or post grid markup changed',
    fix: 'retry',
    transient: true,
  },
  TIKTOK_PARTIAL_POST_COLLECTION: {
    plainCause: "Fewer TikTok posts collected than the profile's reported count",
    suggestedAction: 'Retry for a more complete result',
    fix: 'retry',
    transient: true,
  },
  YOUTUBE_QUOTA_EXCEEDED: {
    plainCause: 'YouTube API quota used up for the day or key is invalid',
    suggestedAction: 'Wait for quota reset (midnight Pacific) or check the API key',
    fix: 'settings',
    transient: true,
  },
  E_YOUTUBE_API_KEY_MISSING: {
    plainCause: 'No YouTube Data API key is configured',
    suggestedAction: 'Add your YouTube Data API key in Settings',
    fix: 'settings',
    transient: false,
  },
  E_YOUTUBE_CHANNEL_NOT_FOUND: {
    plainCause: 'YouTube cannot find the channel — ID or handle may be wrong',
    suggestedAction: 'Correct the channel handle or ID in the artist drawer',
    fix: 'fixdata',
    transient: false,
  },
  E_YOUTUBE_CHANNEL_MISSING_CONFIG: {
    plainCause: 'No YouTube channel ID or handle set for this artist',
    suggestedAction: 'Add the YouTube channel handle or ID in the artist drawer',
    fix: 'settings',
    transient: false,
  },
  E_YOUTUBE_COMMENT_NON_FATAL: {
    plainCause: 'A video has comments disabled or is private — expected behavior',
    suggestedAction: 'No action needed',
    fix: 'none',
    transient: false,
  },
  SPOTIFY_NOT_CONFIGURED: {
    plainCause: '{platform} client credentials not saved',
    suggestedAction: 'Add Spotify Client ID and Secret in Connections',
    fix: 'connections',
    transient: false,
  },
  E_APIFY_TOKEN_MISSING: {
    plainCause: 'No Apify API token configured',
    suggestedAction: 'Add your Apify token in Settings',
    fix: 'settings',
    transient: false,
  },
  E_APIFY_ACTOR_FAILED: {
    plainCause: 'The Apify cloud scraper task failed or timed out',
    suggestedAction: 'Try again; check apify.com if persistent',
    fix: 'retry',
    transient: true,
  },
  E_APIFY_ACTOR_TIMEOUT: {
    plainCause: 'Apify actor took too long to finish',
    suggestedAction: 'Try again later',
    fix: 'retry',
    transient: true,
  },
  E_APIFY_ZERO_RESULTS: {
    plainCause: 'Apify actor returned no data',
    suggestedAction: 'Check the artist URL or ID in the artist drawer',
    fix: 'fixdata',
    transient: false,
  },
  E_SPOTIFY_INPUT_MISSING: {
    plainCause: 'No Spotify artist URL or ID configured',
    suggestedAction: 'Paste the Spotify artist page URL in the artist drawer',
    fix: 'settings',
    transient: false,
  },
  TWITCH_NOT_CONFIGURED: {
    plainCause: '{platform} client secret not entered',
    suggestedAction: 'Add your Twitch Client Secret in Settings',
    fix: 'settings',
    transient: false,
  },
  E_TWITCH_USERNAME_MISSING: {
    plainCause: 'No Twitch username set for this artist',
    suggestedAction: 'Add the Twitch handle in the artist drawer',
    fix: 'settings',
    transient: false,
  },
  E_TWITCH_AUTH_FAILED: {
    plainCause: 'Twitch rejected the app credentials',
    suggestedAction: 'Check Twitch Client ID and Secret in Settings',
    fix: 'settings',
    transient: false,
  },
  E_TWITCH_USER_NOT_FOUND: {
    plainCause: 'The Twitch username does not exist',
    suggestedAction: 'Check the username in the artist drawer',
    fix: 'fixdata',
    transient: false,
  },
  BLUESKY_NOT_CONFIGURED: {
    plainCause: '{platform} connector unavailable (defensive guard)',
    suggestedAction: 'Contact support — this should not occur',
    fix: 'none',
    transient: false,
  },
  E_BLUESKY_PROFILE_FETCH_FAILED: {
    plainCause: 'Bluesky profile could not be fetched',
    suggestedAction: 'Check the handle format (user.bsky.social); retry if service is down',
    fix: 'fixdata',
    transient: true,
  },
  E_BLUESKY_FEED_FETCH_FAILED: {
    plainCause: 'Bluesky post feed could not be fetched',
    suggestedAction: 'Try again in a few minutes',
    fix: 'retry',
    transient: true,
  },
  SOUNDCLOUD_NOT_CONFIGURED: {
    plainCause: '{platform} artist ID or credentials missing',
    suggestedAction: 'Add SoundCloud artist ID or configure credentials in Settings',
    fix: 'settings',
    transient: false,
  },
  SOUNDCLOUD_AUTH_REQUIRED: {
    plainCause: 'SoundCloud credentials expired or revoked',
    suggestedAction: 'Reconnect SoundCloud in Settings',
    fix: 'relogin',
    transient: false,
  },
  E_SOUNDCLOUD_PROFILE_NOT_FOUND: {
    plainCause: 'SoundCloud profile not found at this URL',
    suggestedAction: 'Check the SoundCloud URL or slug in the artist drawer',
    fix: 'fixdata',
    transient: false,
  },
  E_SOUNDCLOUD_CLIENT_ID_FAILED: {
    plainCause: "SoundCloud changed their page; auto-extraction of API key failed",
    suggestedAction: 'Developer fix needed; try again later',
    fix: 'none',
    transient: false,
  },
  E_SOUNDCLOUD_TRACKS_AUTH_ERROR: {
    plainCause: 'SoundCloud private API rejected the request even with a fresh key',
    suggestedAction: 'Try again in a few minutes',
    fix: 'retry',
    transient: true,
  },
  E_YOUTUBEMUSIC_CHANNEL_MISSING: {
    plainCause: 'No YouTube Music channel configured',
    suggestedAction: 'Add the channel URL or ID in the artist drawer',
    fix: 'settings',
    transient: false,
  },
  E_YOUTUBEMUSIC_CHANNEL_NOT_RESOLVED: {
    plainCause: 'YouTube Music channel handle could not be resolved',
    suggestedAction: 'Check the channel URL or handle in the artist drawer',
    fix: 'fixdata',
    transient: true,
  },
  E_YOUTUBEMUSIC_INNERTUBE_KEY_MISSING: {
    plainCause: 'YouTube Music page changed; InnerTube key not found',
    suggestedAction: 'Developer fix needed; try again later',
    fix: 'none',
    transient: false,
  },
  E_YOUTUBEMUSIC_HTTP_ERROR: {
    plainCause: 'YouTube Music server returned an error response',
    suggestedAction: 'Try again later',
    fix: 'retry',
    transient: true,
  },
  CANCELLED: {
    plainCause: 'Scrape cancelled by user or gate drain',
    suggestedAction: 'No action needed if intentional; otherwise retry',
    fix: 'retry',
    transient: true,
  },
  E_SCRAPE_TIMEOUT: {
    plainCause: 'Scrape took longer than 5 minutes',
    suggestedAction: 'Check internet connection and try again',
    fix: 'retry',
    transient: true,
  },
  E_BROWSER_LAUNCH_FAILED: {
    plainCause: 'Browser crashed and could not restart after 3 attempts',
    suggestedAction: 'Wait a few seconds and retry; restart app if persistent',
    fix: 'retry',
    transient: true,
  },
  E_BROWSER_PROFILE_LOCKED: {
    plainCause: 'Another browser process is holding the profile directory',
    suggestedAction: 'Wait for in-progress scrape to finish; restart app to clear',
    fix: 'retry',
    transient: true,
  },
  E_CHROMIUM_INSTALL_FAILED: {
    plainCause: 'Chromium executable not found after install attempt',
    suggestedAction: 'Check disk space and app permissions; restart app',
    fix: 'healthcheck',
    transient: false,
  },
  E_STORAGE_SAVE_FAILED: {
    plainCause: 'Session cookies could not be saved after scrape',
    suggestedAction: 'Disk space or permission issue; reconnect if login prompts appear',
    fix: 'relogin',
    transient: true,
  },
  E_RATE_LIMITED: {
    plainCause: '{platform} is temporarily blocking requests (429/rate-limit)',
    suggestedAction: 'Wait a few minutes and retry',
    fix: 'retry',
    transient: true,
  },
  E_PRIVATE_OR_NOT_FOUND: {
    plainCause: 'Account not found or set to private',
    suggestedAction: 'Check the platform username/URL; private accounts cannot be scraped',
    fix: 'fixdata',
    transient: false,
  },
  E_APIFY_CREDITS_EXHAUSTED: {
    plainCause: 'Apify credits used up (also triggered by YouTube API quota)',
    suggestedAction: 'Add more credits at apify.com; also check YouTube quota',
    fix: 'settings',
    transient: false,
  },
  E_COMMENTS_SCRAPE_FAILED: {
    plainCause: 'Post scrape succeeded but comment fetch failed',
    suggestedAction: 'Comments will retry next scrape; post data is safe',
    fix: 'retry',
    transient: true,
  },
  E_SQLITE_MIRROR_FAILURE: {
    plainCause: 'Database write failed; JSON data safe but dashboard may lag',
    suggestedAction: 'Restart app if this recurs; run another scrape to resync',
    fix: 'retry',
    transient: true,
  },
  E_SCRAPE_GATE_DRAIN_TIMEOUT: {
    plainCause: 'Delete operation ran after 30 s even though scrape was still going',
    suggestedAction: 'Refresh the view if data looks inconsistent',
    fix: 'retry',
    transient: true,
  },
  E_SCHEDULED_SCRAPE_EMPTY_PLATFORM: {
    plainCause: 'Artist has an enabled platform row with no actual config',
    suggestedAction: 'Fill in platform details or disable the platform',
    fix: 'settings',
    transient: false,
  },
  E_STALE_RUN_ON_RESTART: {
    plainCause: 'App crashed during scrape; in-flight runs marked cancelled',
    suggestedAction: 'Re-run the scrape',
    fix: 'retry',
    transient: true,
  },
  E_ACCOUNT_NOT_FOUND: {
    plainCause: 'The artist was deleted while a scrape was in progress',
    suggestedAction: 'No action needed unless you want to re-add them',
    fix: 'none',
    transient: false,
  },
  E_PLATFORM_NOT_ENABLED: {
    plainCause: 'The platform is toggled off for this artist',
    suggestedAction: 'Enable the platform in the artist drawer',
    fix: 'settings',
    transient: false,
  },
  E_UNKNOWN_PLATFORM: {
    plainCause: 'Platform name in artist config is not recognized',
    suggestedAction: 'Check the artist drawer for an unrecognized platform name',
    fix: 'fixdata',
    transient: false,
  },
  E_SCRAPER_NO_DATA: {
    plainCause: 'The scraper ran but returned nothing',
    suggestedAction: 'Try again; the platform may have changed its response format',
    fix: 'retry',
    transient: true,
  },
  E_SCRAPE_DRIFT_DETECTED: {
    plainCause:
      'A {platform} scrape returned an unexpected shape — a required field was missing or a value dropped to zero versus its recent baseline',
    suggestedAction: 'Open Health and re-run; if it persists, the platform layout may have changed',
    fix: 'healthcheck',
    transient: false,
  },
  E_SCRAPE_CONSECUTIVE_EMPTY: {
    plainCause: '{platform} has returned empty results several times in a row',
    suggestedAction: 'Check the account is still connected and the profile still has data; re-run collection',
    fix: 'healthcheck',
    transient: false,
  },
  E_FETCH_NOT_AVAILABLE: {
    plainCause: 'Global fetch not available in runtime (environment issue)',
    suggestedAction: 'Restart the app',
    fix: 'retry',
    transient: false,
  },
  E_ACCOUNT_TOMBSTONED_MID_SCRAPE: {
    plainCause: 'Artist deleted while scrape was running; data discarded',
    suggestedAction: 'No action needed — artist was removed cleanly',
    fix: 'none',
    transient: false,
  },

  // ── Comments Runner ───────────────────────────────────────────────────────

  E_COMMENTS_NO_SCRAPED_DATA: {
    plainCause: 'No prior scrape exists for this platform; nothing to extract comments from',
    suggestedAction: 'Run a regular analytics scrape first, then retry comments',
    fix: 'retry',
    transient: false,
  },
  TIKTOK_AUTH_OR_SIGNING: {
    plainCause: 'TikTok session looks logged out or request signing is broken',
    suggestedAction: 'Reconnect TikTok and retry',
    fix: 'relogin',
    transient: false,
  },
  E_COMMENTS_GLOBAL_TIMEOUT: {
    plainCause: 'Comments scrape exceeded the 10-minute limit',
    suggestedAction: 'Retry; reduce active posts if it keeps timing out',
    fix: 'retry',
    transient: true,
  },
  E_TIKTOK_USERNAME_MISSING: {
    plainCause: 'TikTok username not set for this artist',
    suggestedAction: 'Add the TikTok username in the artist drawer',
    fix: 'settings',
    transient: false,
  },
  E_TIKTOK_NAV_TIMEOUT: {
    plainCause: 'TikTok video page did not load within 25 seconds',
    suggestedAction: 'Check internet connection and retry',
    fix: 'retry',
    transient: true,
  },
  E_TIKTOK_NO_COMMENT_API: {
    plainCause: "TikTok's comments API call never fired after tab click",
    suggestedAction: 'Retry shortly; reconnect TikTok if persistent',
    fix: 'retry',
    transient: true,
  },
  E_TIKTOK_COMMENT_PARSE_FAILURE: {
    plainCause: 'TikTok returned non-JSON in comments response',
    suggestedAction: 'Retry; platform may have changed API format',
    fix: 'retry',
    transient: true,
  },
  E_INSTAGRAM_COMMENT_HTTP_ERROR: {
    plainCause: 'Instagram rejected comment API request (429 or 401)',
    suggestedAction: 'Wait a few minutes; reconnect if 401 persists',
    fix: 'retry',
    transient: true,
  },
  E_FACEBOOK_NAV_TIMEOUT: {
    plainCause: 'Facebook page did not load within 30 seconds',
    suggestedAction: 'Check internet connection and retry',
    fix: 'retry',
    transient: true,
  },
  E_FACEBOOK_NO_POSTS_FOR_COMMENTS: {
    plainCause: 'No Facebook posts found; cannot fetch comments',
    suggestedAction: 'Run a regular Facebook scrape first',
    fix: 'retry',
    transient: true,
  },
  E_COMMENT_DATA_SAVE_DISK_ERROR: {
    plainCause: 'Comments collected but could not be written to disk',
    suggestedAction: 'Free disk space or check permissions; retry',
    fix: 'healthcheck',
    transient: false,
  },
  E_IPC_SENDER_BLOCKED: {
    plainCause: 'IPC call blocked from untrusted frame',
    suggestedAction: 'Restart the app',
    fix: 'retry',
    transient: false,
  },

  // ── Capture Window ────────────────────────────────────────────────────────

  E_CAPTURE_CDP_ATTACH_FAILED: {
    plainCause: 'Could not attach network listener; no data will be captured',
    suggestedAction: 'Close and reopen the capture window',
    fix: 'retry',
    transient: true,
  },
  E_CAPTURE_NOTHING_CAPTURED: {
    plainCause: 'Import triggered but no data collected yet',
    suggestedAction: "Navigate the platform's analytics pages before importing",
    fix: 'none',
    transient: false,
  },
  E_CAPTURE_IMPORT_FAILED: {
    plainCause: 'Capture data passed validation but the database write failed',
    suggestedAction: 'Check disk space; try importing again',
    fix: 'healthcheck',
    transient: true,
  },
  E_CAPTURE_FORMAT_DRIFT: {
    plainCause: 'A {platform} capture saw a page layout it did not fully recognise (format drift)',
    suggestedAction: 'Re-run the capture; if it persists the site layout may have changed',
    fix: 'healthcheck',
    transient: false,
  },
  E_SECRETS_UNAVAILABLE: {
    plainCause: 'OS keychain unavailable; credentials cannot be saved or read',
    suggestedAction: 'Unlock your keychain and try saving again',
    fix: 'relogin',
    transient: true,
  },
  E_SECRETS_WEAK_BACKEND: {
    plainCause: 'Linux keyring uses reversible obfuscation; save refused',
    suggestedAction: 'Install gnome-keyring or kwallet and restart',
    fix: 'settings',
    transient: false,
  },
  E_SECRETS_CORRUPT: {
    plainCause: 'Saved credentials encrypted on a different machine or damaged',
    suggestedAction: 'Delete secrets.enc and reconnect',
    fix: 'fixdata',
    transient: false,
  },
  E_SYNC_ATTRIBUTION_MISMATCH: {
    plainCause: 'Captured dashboard belongs to a different artist than the one selected',
    suggestedAction: 'Switch to the correct artist and collect again',
    fix: 'settings',
    transient: false,
  },
  E_SYNC_LEGACY_PROTOCOL: {
    plainCause: 'Legacy team sync uses a retired transport that this build does not support',
    suggestedAction: 'No action is available until a supported team sync transport ships',
    fix: 'none',
    transient: false,
  },
  E_TEAM_IDENTITY_UNRESOLVED: {
    plainCause: 'This device is not linked to a current cloud organization',
    suggestedAction: 'Reconnect this device from Settings',
    fix: 'settings',
    transient: false,
  },
  E_TEAM_REVOKED: {
    plainCause: 'The server explicitly reports that this membership or device was revoked',
    suggestedAction: 'Ask the team owner for a new invitation before reconnecting this device',
    fix: 'relogin',
    transient: false,
  },

  // ── Sync Import ───────────────────────────────────────────────────────────

  E_SYNC_EMPTY_HARVEST: {
    plainCause: 'Collector ran but captured nothing from the dashboard',
    suggestedAction: 'Keep the dashboard tab open and visible; retry',
    fix: 'retry',
    transient: true,
  },
  E_SYNC_TOKEN_EXPIRED: {
    plainCause: 'Import token expired (app restarted or >1 hour elapsed)',
    suggestedAction: 'Start the import process again',
    fix: 'retry',
    transient: true,
  },
  E_SYNC_DB_UNAVAILABLE: {
    plainCause: 'Database not available when import is committed',
    suggestedAction: 'Restart the app and try importing again',
    fix: 'retry',
    transient: true,
  },
  E_SYNC_SERVER_BIND_FAILURE: {
    plainCause: 'Local sync server could not open a port',
    suggestedAction: 'Use Repair Pairing in Sync settings; restart app',
    fix: 'healthcheck',
    transient: true,
  },
  E_SYNC_SERVER_UNAUTHORIZED: {
    plainCause: 'Extension using wrong or stale pairing token',
    suggestedAction: 'Use Repair Pairing to generate a new token',
    fix: 'settings',
    transient: false,
  },

  // ── CSV Import ────────────────────────────────────────────────────────────

  E_CSV_FILE_READ_ERROR: {
    plainCause: 'Selected file cannot be read from disk',
    suggestedAction: 'Re-select the file; make sure it has not been moved',
    fix: 'retry',
    transient: true,
  },
  E_CSV_UNKNOWN_SERVICE: {
    plainCause: 'CSV column layout not recognized as any supported platform',
    suggestedAction: 'Check that you exported from a supported platform',
    fix: 'none',
    transient: false,
  },
  E_CSV_TOKEN_EXPIRED: {
    plainCause: 'Import token expired (>1 hour or app restarted between preview and confirm)',
    suggestedAction: 'Re-select and preview the file; confirm immediately',
    fix: 'retry',
    transient: true,
  },
  E_CSV_DB_NOT_AVAILABLE: {
    plainCause: 'Database not available when import is committed',
    suggestedAction: 'Restart app and try again',
    fix: 'healthcheck',
    transient: true,
  },

  // ── Google Sheets ─────────────────────────────────────────────────────────

  E_SHEETS_NOT_CONFIGURED: {
    plainCause: 'Google Sheets service account file path or spreadsheet ID not set',
    suggestedAction: 'Open Settings and enter both values',
    fix: 'settings',
    transient: false,
  },
  E_SHEETS_AUTH_FAILURE: {
    plainCause: 'Google service account credentials rejected',
    suggestedAction: 'Verify the key is active; regenerate if needed in Google Cloud Console',
    fix: 'settings',
    transient: false,
  },
  E_SHEETS_NOT_FOUND: {
    plainCause: 'Spreadsheet not found or service account lacks Editor access',
    suggestedAction: 'Share the sheet with the service account email as Editor',
    fix: 'settings',
    transient: false,
  },
  E_SHEETS_QUOTA: {
    plainCause: 'Google Sheets API rate-limited (429/503)',
    suggestedAction: 'Wait a few minutes; spread out scrape schedules',
    fix: 'retry',
    transient: true,
  },
  E_SHEETS_NETWORK: {
    plainCause: 'Network dropped during Google Sheets write',
    suggestedAction: 'Check internet connection and sync again',
    fix: 'retry',
    transient: true,
  },

  // ── Connectors ────────────────────────────────────────────────────────────

  E_CONNECTOR_TIMEOUT: {
    plainCause: 'API connector request timed out (15 seconds)',
    suggestedAction: 'Check internet connection and try again',
    fix: 'retry',
    transient: true,
  },
  E_CONNECTOR_NETWORK: {
    plainCause: 'App lost internet connection during an API request',
    suggestedAction: 'Check internet and try again',
    fix: 'retry',
    transient: true,
  },
  E_REFRESH_JOB_REVOKED: {
    plainCause: 'Background token refresh detected a revoked token but did not notify the user',
    suggestedAction: 'No action until next sync fails with an auth error',
    fix: 'none',
    transient: false,
  },

  // ── Sessions ──────────────────────────────────────────────────────────────

  E_LOGIN_WINDOW_TIMEOUT: {
    plainCause: 'Login window open 10 minutes without a successful login',
    suggestedAction: 'Click Connect again and complete login within 10 minutes',
    fix: 'relogin',
    transient: true,
  },
  E_LOGIN_WINDOW_CANCELLED: {
    plainCause: 'Login window closed before completing login',
    suggestedAction: 'Click Connect again and log in without closing the window',
    fix: 'relogin',
    transient: true,
  },

  // ── DB / Store ────────────────────────────────────────────────────────────

  E_CORRUPT_JSON_SETTINGS: {
    plainCause: 'settings.json is damaged',
    suggestedAction: 'Dismiss corruption banner; re-enter API keys',
    fix: 'settings',
    transient: false,
  },
  E_CORRUPT_JSON_ACCOUNTS: {
    plainCause: 'accounts.json is damaged; artist list unreadable',
    suggestedAction: 'Dismiss banner; re-add missing artists',
    fix: 'fixdata',
    transient: false,
  },
  E_CORRUPT_JSON_HISTORY: {
    plainCause: 'Platform history file damaged; history reset',
    suggestedAction: 'Trend history will rebuild from future scrapes',
    fix: 'none',
    transient: false,
  },
  E_CORRUPT_JSON_POST_INDEX: {
    plainCause: 'Post archive damaged; index reset',
    suggestedAction: 'Future scrapes will repopulate',
    fix: 'retry',
    transient: false,
  },
  E_WRITE_BLOCKED_CORRUPT_FILE: {
    plainCause: 'Saves paused until corruption warning dismissed',
    suggestedAction: 'Click the corruption banner to re-enable saves',
    fix: 'settings',
    transient: false,
  },
  STALE_REVISION: {
    plainCause: 'Settings changed by another window between read and save',
    suggestedAction: 'Reload settings and apply change again',
    fix: 'retry',
    transient: true,
  },
  ENOSPC_WRITE: {
    plainCause: 'Disk full; save failed',
    suggestedAction: 'Free disk space and retry',
    fix: 'healthcheck',
    transient: false,
  },
  EMFILE_WRITE: {
    plainCause: 'Too many open file descriptors',
    suggestedAction: 'Restart app; close other programs',
    fix: 'retry',
    transient: true,
  },
  ENOMEM_WRITE: {
    plainCause: 'Out of memory during write',
    suggestedAction: 'Restart app; close memory-intensive programs',
    fix: 'retry',
    transient: true,
  },
  INVALID_SETTINGS_PATCH: {
    plainCause: 'Settings patch rejected (unknown keys or prototype pollution)',
    suggestedAction: 'Reload settings and retry',
    fix: 'retry',
    transient: false,
  },
  INVALID_SETTINGS_SAVE: {
    plainCause: 'Full settings payload rejected',
    suggestedAction: 'Reload settings and retry',
    fix: 'retry',
    transient: false,
  },
  E_LOCK_ACQUIRE_EXHAUSTED: {
    plainCause: 'File lock held too long; write timed out',
    suggestedAction: 'Restart app; close extra windows',
    fix: 'retry',
    transient: true,
  },
  E_SQLITE_OPEN_FAILED: {
    plainCause: 'App database could not be opened at startup',
    suggestedAction: 'Check disk space and permissions; restart',
    fix: 'healthcheck',
    transient: false,
  },
  E_SQLITE_MIGRATION_FAILED: {
    plainCause: 'Database schema migration failed at startup',
    suggestedAction: 'Restart; contact support if recurs',
    fix: 'none',
    transient: false,
  },

  // ── Post Visual Assets (lowercase reason codes) ───────────────────────────

  invalid_post_id: {
    plainCause: 'Thumbnail save failed: post not yet in DB',
    suggestedAction: 'Retry after the post scrape completes',
    fix: 'retry',
    transient: true,
  },
  invalid_asset_type: {
    plainCause: 'Thumbnail save failed: unrecognized asset type',
    suggestedAction: 'Developer fix needed',
    fix: 'none',
    transient: false,
  },
  invalid_mime_type: {
    plainCause: 'Thumbnail save failed: unsupported image format',
    suggestedAction: 'Developer fix needed',
    fix: 'none',
    transient: false,
  },
  too_large: {
    plainCause: 'Thumbnail too large to store (>300 KB)',
    suggestedAction: 'No action needed; thumbnail will not be shown',
    fix: 'none',
    transient: false,
  },
  db_unavailable: {
    plainCause: 'Thumbnail save skipped: DB not ready',
    suggestedAction: 'Restart app and run another scrape',
    fix: 'retry',
    transient: true,
  },

  // ── Creative Analysis ─────────────────────────────────────────────────────

  DISABLED: {
    plainCause: 'Creative Analysis is turned off in Settings',
    suggestedAction: 'Enable it in Settings → Experimental → Creative Analysis',
    fix: 'settings',
    transient: false,
  },
  MODEL_NOT_INSTALLED: {
    plainCause: 'The Creative Analysis model has not been downloaded yet',
    suggestedAction: 'Open Settings → Experimental → Creative Analysis and click Download',
    fix: 'settings',
    transient: false,
  },
  SIDECAR_FAILED: {
    plainCause: 'The local AI (llama) server failed to start',
    suggestedAction: 'Retry; restart app if persistent',
    fix: 'retry',
    transient: true,
  },
  SIDECAR_BUSY: {
    plainCause: 'A model uninstall was attempted while an analysis is in progress',
    suggestedAction: 'Cancel the in-progress analysis before removing the model',
    fix: 'none',
    transient: true,
  },
  UNSUPPORTED_PLATFORM: {
    plainCause: 'Creative Analysis is not supported on this OS/architecture combination',
    suggestedAction: 'No action; feature unavailable on this machine',
    fix: 'none',
    transient: false,
  },
  HEALTH_TIMEOUT: {
    plainCause: 'AI server process started but did not respond to health ping within the timeout',
    suggestedAction: 'Retry; close other apps if CPU is saturated',
    fix: 'retry',
    transient: true,
  },
  EARLY_EXIT: {
    plainCause: 'AI server process exited unexpectedly before completing',
    suggestedAction: 'Retry; check available disk space and memory',
    fix: 'retry',
    transient: true,
  },
  BIN_MISSING: {
    plainCause: 'Creative AI server binary not found at expected path after install',
    suggestedAction: 'Reinstall the app or re-download the model',
    fix: 'none',
    transient: false,
  },
  AI_SERVER_DISCONNECTED: {
    plainCause: 'Connection to the local AI server was dropped mid-analysis',
    suggestedAction: 'Retry; the sidecar may have crashed',
    fix: 'retry',
    transient: true,
  },
  PYTHON_OUTDATED: {
    plainCause: 'Python 3.10+ is required but an older version is detected',
    suggestedAction: 'Update Python and restart the app',
    fix: 'none',
    transient: false,
  },
  MEDIA_TOO_LONG: {
    plainCause: "The video in this post exceeds the analyzer's duration limit",
    suggestedAction: 'No action; analysis cannot run on this post',
    fix: 'none',
    transient: false,
  },
  SCHEMA_INVALID: {
    plainCause: 'Analyzer output did not match expected schema (also used when payload is entirely missing)',
    suggestedAction: 'Retry; may indicate a model or version mismatch',
    fix: 'retry',
    transient: true,
  },
  MISSING_PAYLOAD: {
    plainCause: 'Analyzer produced no output — presented to users as SCHEMA_INVALID',
    suggestedAction: 'Retry',
    fix: 'retry',
    transient: true,
  },
  PROVIDER_UNAVAILABLE: {
    plainCause: 'Creative Analysis provider not available on this install',
    suggestedAction: 'No action; contact support',
    fix: 'none',
    transient: false,
  },
  ACQUISITION_NO_VIDEO: {
    plainCause: 'The post does not contain a video the analyzer can read',
    suggestedAction: 'No action; analysis skipped for this post',
    fix: 'none',
    transient: false,
  },
  DOWNLOAD_FORBIDDEN: {
    plainCause: 'Platform returned 403 when downloading media for analysis',
    suggestedAction: 'Reconnect the platform account and retry',
    fix: 'relogin',
    transient: true,
  },

  // ── AI Chat ───────────────────────────────────────────────────────────────

  CONTEXT_OVERFLOW: {
    plainCause: "The conversation context cannot be reduced to fit the model's context window",
    suggestedAction: 'Start a new conversation or summarize prior messages',
    fix: 'none',
    transient: false,
  },
  MESSAGE_TOO_LARGE: {
    plainCause: 'A single chat message exceeds the 16 KB limit',
    suggestedAction: 'Shorten the message and try again',
    fix: 'none',
    transient: false,
  },

  // ── Standing facts (not failures) ─────────────────────────────────────────
  // 2026-09-25 optimize-16 (DATA-BLUEPRINT §6.8): identity-writeback logs this
  // on every YouTube Music run; it must read as a standing fact on the card,
  // never as "restart the app".
  E_IDENTITY_CAPTURE_WITHOUT_PROVENANCE: {
    plainCause: 'The {platform} collector reads a channel id but does not say how, so it is not stored; numbers are matched by the channel URL',
    suggestedAction: 'Nothing to do: a standing fact, not a failure',
    fix: 'none',
    transient: false,
  },

  // ── Unknown ───────────────────────────────────────────────────────────────

  E_UNKNOWN: {
    plainCause: 'Something went wrong that the app does not recognize yet',
    suggestedAction: 'Restart the app; contact support if it recurs',
    fix: 'none',
    transient: false,
  },
});

// ── Classifier ────────────────────────────────────────────────────────────────
//
// Strategy:
//  (a) If rawMessage already contains a known canonical code token, return it.
//  (b) Pattern-match against common families (throttle, captcha, timeout, auth,
//      not-configured, ENOSPC, quota, browser-launch, cancelled/interrupted).
//  (c) Fallback: E_UNKNOWN.
//
// Note on ordering: more-specific patterns tested before generic catch-alls.

const KNOWN_CODES = new Set(Object.keys(ERROR_CATALOG));

// Build a sorted list of known codes for substring scan — longer codes first so
// e.g. TIKTOK_AUTH_OR_SIGNING is found before a hypothetical TIKTOK_AUTH.
const CODES_BY_LENGTH = Array.from(KNOWN_CODES).sort((a, b) => b.length - a.length);

// Strip ANSI escape codes from a string.  Playwright and Chromium occasionally
// embed colour/bold sequences in error messages (e.g. net::ERR_* banners), which
// produce polluted messages and prevent pattern matching.
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1B\[[0-9;]*[A-Za-z]|\x1B[()][AB012]|\x1B[^[\]()#;?]*(?:(?:;[-a-zA-Z\d\/#&.:=?%@~_])*[A-PR-TZcf-ntqry=><~])/g;

function stripAnsi(str) {
  if (!str) return str;
  return String(str).replace(ANSI_RE, '');
}

function classifyError(rawMessage, { platformKey } = {}) {
  // HLTH-2: strip ANSI before matching so net::ERR_* and similar codes are
  // not hidden inside escape sequences that prevent regex matching.
  const text = stripAnsi((rawMessage == null) ? '' : String(rawMessage));
  // Platform routing checks the MESSAGE first, then falls back to the run's
  // platform_key (so a bare "needs a re-login" on a tiktok run still routes).
  // Substring match on the key tolerates doubled-account keys ('instagram-2').
  const key = (platformKey == null) ? '' : String(platformKey).toLowerCase();
  const onPlatform = (name) => new RegExp(name, 'i').test(text) || key.includes(name);

  // (a) Exact code token already present in the message.
  for (const code of CODES_BY_LENGTH) {
    if (text.includes(code)) return code;
  }

  // (b) Pattern matching.

  // 154-1 — collection hard-disable. The thrown message is deliberately plain
  // English (it is shown to the user verbatim), so it carries no code token for
  // branch (a) to find. Matched first: it is a refusal, never a failure, and
  // must not fall through to a re-login or browser-launch classification.
  // 1.8.4: the refusal now names the collector Mac; the older wording is still
  // matched so a run recorded by an earlier build classifies the same way.
  if (/collection has moved to the scraper app|sweeps run on the team.s collector mac/i.test(text)) {
    return 'COLLECTION_DISABLED';
  }

  // Cancelled / interrupted
  if (/interrupted\s*\(app\s*restart\)/i.test(text) || /\bcancelled\b|\bcancel(l?ed)?\b/i.test(text)) {
    return 'CANCELLED';
  }

  // Browser launch failures
  if (/browser.*launch|launch.*browser|browser.*crash|puppeteer.*launch|playwright.*launch|failed to launch/i.test(text)) {
    return 'E_BROWSER_LAUNCH_FAILED';
  }
  if (/profile.*lock|SingletonLock/i.test(text)) {
    return 'E_BROWSER_PROFILE_LOCKED';
  }
  if (/chromium.*install|executable.*not found|chromium.*missing/i.test(text)) {
    return 'E_CHROMIUM_INSTALL_FAILED';
  }

  // Auth / not-configured patterns (generic)
  if (/_NOT_CONFIGURED/.test(text) || /\bnot configured\b/i.test(text)) {
    // Platform-specific mappings (message text, then the run's platform key)
    if (onPlatform('instagram')) return 'INSTAGRAM_NOT_CONFIGURED';
    if (onPlatform('facebook')) return 'FACEBOOK_NOT_CONFIGURED';
    if (onPlatform('tiktok')) return 'TIKTOK_NOT_CONFIGURED';
    if (onPlatform('spotify')) return 'SPOTIFY_NOT_CONFIGURED';
    if (onPlatform('twitch')) return 'TWITCH_NOT_CONFIGURED';
    if (onPlatform('soundcloud')) return 'SOUNDCLOUD_NOT_CONFIGURED';
    if (onPlatform('bluesky')) return 'BLUESKY_NOT_CONFIGURED';
    return 'E_UNKNOWN'; // generic not-configured without known platform
  }

  // The re-login family is the app's #1 recurring failure (cookie expiry) —
  // match every phrasing the scrapers emit (lib.js humanizeRunError parity:
  // "logged out", "needs a re-login"), not just the literal code tokens.
  if (/_AUTH_REQUIRED/.test(text) || /\bauth(entication)?\s*required\b/i.test(text) || /\bsession expired\b/i.test(text)
    || /logged.?out|signed.?out|re.?login|log.?in (required|again)|login (required|expired)/i.test(text)
    || /\bsession\s+expir(y|ed|ing)\b/i.test(text) || /\bsession\s+may\s+be\s+invalid\b/i.test(text) || /possible\s+session\s+(expiry|issue)/i.test(text)) {
    if (onPlatform('instagram')) return 'INSTAGRAM_AUTH_REQUIRED';
    if (onPlatform('facebook')) return 'FACEBOOK_AUTH_REQUIRED';
    if (onPlatform('tiktok')) return 'TIKTOK_AUTH_REQUIRED';
    if (onPlatform('soundcloud')) return 'SOUNDCLOUD_AUTH_REQUIRED';
    if (onPlatform('twitch')) return 'E_TWITCH_AUTH_FAILED';
    return 'E_SESSION_MISSING';
  }

  // Throttle / rate-limit / CAPTCHA
  if (/THROTTLED|CHALLENGED|captcha/i.test(text)) {
    if (onPlatform('tiktok')) return 'TIKTOK_THROTTLED_OR_CHALLENGED';
    return 'E_RATE_LIMITED';
  }
  if (/\b429\b|rate.?limit/i.test(text)) {
    // YouTube quota check before generic rate-limit
    if (/youtube.*quota|quotaExceeded/i.test(text)) return 'YOUTUBE_QUOTA_EXCEEDED';
    if (/sheets?/i.test(text)) return 'E_SHEETS_QUOTA';
    return 'E_RATE_LIMITED';
  }

  // Quota / credits
  if (/quota|credit/i.test(text)) {
    if (/youtube/i.test(text)) return 'YOUTUBE_QUOTA_EXCEEDED';
    if (/apify/i.test(text)) return 'E_APIFY_CREDITS_EXHAUSTED';
    return 'E_APIFY_CREDITS_EXHAUSTED';
  }

  // Timeout
  if (/\btimeout\b|\btimedout\b|\btimed.?out\b/i.test(text)) {
    if (/scrape|run/i.test(text)) return 'E_SCRAPE_TIMEOUT';
    if (/apify/i.test(text)) return 'E_APIFY_ACTOR_TIMEOUT';
    if (/connector|api.*request/i.test(text)) return 'E_CONNECTOR_TIMEOUT';
    if (/comments.*global|global.*comments/i.test(text)) return 'E_COMMENTS_GLOBAL_TIMEOUT';
    if (/tiktok/i.test(text)) return 'E_TIKTOK_NAV_TIMEOUT';
    if (/facebook/i.test(text)) return 'E_FACEBOOK_NAV_TIMEOUT';
    return 'E_SCRAPE_TIMEOUT';
  }

  // Disk full
  if (/ENOSPC|no space left|disk full/i.test(text)) {
    return 'ENOSPC_WRITE';
  }
  if (/EMFILE/i.test(text)) {
    return 'EMFILE_WRITE';
  }
  if (/ENOMEM/i.test(text)) {
    return 'ENOMEM_WRITE';
  }

  // Private / not-found
  if (/\b404\b|NO_DATA|\bno data\b|\bnot found\b|\bprivate\b/i.test(text)) {
    if (/soundcloud/i.test(text)) return 'E_SOUNDCLOUD_PROFILE_NOT_FOUND';
    if (/youtube/i.test(text)) return 'E_YOUTUBE_CHANNEL_NOT_FOUND';
    if (/twitch/i.test(text)) return 'E_TWITCH_USER_NOT_FOUND';
    if (/bluesky/i.test(text)) return 'E_BLUESKY_PROFILE_FETCH_FAILED';
    if (/facebook.*no.?data|no.?data.*facebook/i.test(text)) return 'FACEBOOK_NO_DATA';
    return 'E_PRIVATE_OR_NOT_FOUND';
  }

  // Playwright / Chromium net::ERR_* errors — these are network-layer failures
  // surfaced by the browser, not OS-level socket errors. Map them to
  // E_CONNECTOR_NETWORK before the generic catch-all so they are not mis-coded
  // as E_UNKNOWN.
  if (/net::ERR_/i.test(text)) {
    return 'E_CONNECTOR_NETWORK';
  }

  // Network / connection
  if (/network.*error|ECONNRESET|ENOTFOUND|ECONNREFUSED|fetch.*failed/i.test(text)) {
    if (/sheets?/i.test(text)) return 'E_SHEETS_NETWORK';
    return 'E_CONNECTOR_NETWORK';
  }

  // SQLite mirror
  if (/sqlite|SQLITE_/i.test(text)) {
    return 'E_SQLITE_MIRROR_FAILURE';
  }

  // (c) Fallback.
  return 'E_UNKNOWN';
}

// ── Resolver ──────────────────────────────────────────────────────────────────
//
// Substitutes {platform} placeholders and returns the full entry plus metadata.
// Unknown codes are resolved as E_UNKNOWN but the original code is echoed back.

function resolveError(code, { platformLabel, rawMessage } = {}) {
  const label = (typeof platformLabel === 'string' && platformLabel.trim())
    ? platformLabel.trim()
    : 'This platform';

  const entry = KNOWN_CODES.has(code)
    ? ERROR_CATALOG[code]
    : ERROR_CATALOG.E_UNKNOWN;

  const sub = (s) => s.replace(/\{platform\}/g, label);

  // HLTH-2: strip ANSI from rawMessage before embedding it in plainCause so
  // colour/bold sequences from Playwright never reach stored messages or the UI.
  const cleanRaw = rawMessage ? stripAnsi(String(rawMessage)).trim() : '';

  return {
    code: KNOWN_CODES.has(code) ? code : 'E_UNKNOWN',
    originalCode: code, // echoes back even when unknown
    plainCause: sub(entry.plainCause) +
      (!KNOWN_CODES.has(code) && cleanRaw
        ? ` (original: ${cleanRaw.split(/[.!?\n]/)[0].trim().slice(0, 120)})`
        : ''),
    suggestedAction: sub(entry.suggestedAction),
    fix: entry.fix,
    transient: entry.transient,
  };
}

module.exports = { ERROR_CATALOG, classifyError, resolveError, KNOWN_CODES };
