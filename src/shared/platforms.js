// Canonical platform list — single source of truth for scraper routing and
// payload validation. The renderer's settings.js keeps richer per-platform UI
// metadata (display name, icon, cost note) but must import these identifiers
// from here instead of hardcoding its own allow-list.

const PLATFORMS = Object.freeze([
  'instagram',
  'tiktok',
  'youtube',
  'youtubemusic',
  'facebook',
  'twitter',
  'spotify',
  'soundcloud',
  'bluesky',
  'twitch',
]);

const ALLOWED_PLATFORMS = PLATFORMS; // alias for legacy call sites
const PLATFORM_SET = new Set(PLATFORMS);
const CUSTOM_SCRAPER_ORDER = Object.freeze(['facebook', 'instagram', 'tiktok']);
const CUSTOM_SCRAPER_RANK = new Map(CUSTOM_SCRAPER_ORDER.map((platform, index) => [platform, index]));

// Compound keys like "instagram_2" → base "instagram" (multi-account support).
function getBasePlatform(key) {
  if (typeof key !== 'string') return '';
  return key.replace(/_\d+$/, '');
}

function isAllowedPlatform(key) {
  return PLATFORM_SET.has(getBasePlatform(key));
}

function sortPlatformsForExecution(platformKeys) {
  if (!Array.isArray(platformKeys)) return [];
  return platformKeys
    .map((platform, index) => ({
      platform,
      index,
      rank: CUSTOM_SCRAPER_RANK.has(getBasePlatform(platform))
        ? CUSTOM_SCRAPER_RANK.get(getBasePlatform(platform))
        : CUSTOM_SCRAPER_ORDER.length + index,
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.platform);
}

// Validate compound-platform key (e.g. "instagram", "instagram_2"). Throws on bad input.
const COMPOUND_RE = /^[a-z]+(?:_\d+)?$/;
function validatePlatformKey(key) {
  if (typeof key !== 'string' || !COMPOUND_RE.test(key) || !PLATFORM_SET.has(getBasePlatform(key))) {
    throw new Error(`Invalid platform key: ${key}`);
  }
}

module.exports = {
  PLATFORMS,
  ALLOWED_PLATFORMS,
  PLATFORM_SET,
  CUSTOM_SCRAPER_ORDER,
  getBasePlatform,
  isAllowedPlatform,
  sortPlatformsForExecution,
  validatePlatformKey,
};
