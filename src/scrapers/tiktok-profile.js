// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

/**
 * tiktok-profile.js
 *
 * Extracts TikTok profile stats (followers, secUid, etc.) from a live browser page.
 *
 * 3-layer fallback:
 *   1. __UNIVERSAL_DATA_FOR_REHYDRATION__ embedded script (most reliable)
 *   2. SIGI_STATE embedded script
 *   3. Direct API: /api/user/detail/?uniqueId=<username>
 *
 * Resilience: the navigate + extract sequence is retried up to PROFILE_MAX_ATTEMPTS
 * times. The retry uses a longer post-nav wait (PROFILE_RETRY_WAIT_MS) and a
 * signal-aware backoff before re-navigating so transient TikTok throttling/challenges
 * don't produce a misleading "private/suspended" error.
 */

const logger = require('../utils/logger');
const { extractRehydrationData, extractSigiState, browserFetch, buildApiUrl } = require('./tiktok-client');
const { checkAborted, abortableGoto, delay } = require('./custom-scraper-helpers');

const NAV_TIMEOUT_MS = 30000;

// Retry configuration
const PROFILE_MAX_ATTEMPTS = 2;
// Wait after the first navigation before extraction (current behaviour preserved)
const PROFILE_INITIAL_WAIT_MS = 1500;
// Wait after the retry navigation — give TikTok more time to settle
const PROFILE_RETRY_WAIT_MS = 4000;
// Signal-aware backoff injected BEFORE the retry navigation
const PROFILE_RETRY_BACKOFF_MS = 2500;

/**
 * Classified error for transient TikTok throttle/challenge on profile load.
 * Uses the same code string as the comments path so callers can handle both uniformly.
 */
function classifiedThrottleError(message) {
  const err = new Error(message);
  err.code = 'TIKTOK_THROTTLED_OR_CHALLENGED';
  err.userMessage =
    'TikTok blocked or throttled the profile load (likely too many simultaneous scrapes). ' +
    'No data was overwritten — wait a few minutes and retry, or run TikTok on its own.';
  return err;
}

/**
 * Navigates to a TikTok profile page and extracts user stats.
 * Retries up to PROFILE_MAX_ATTEMPTS times before classifying the failure.
 *
 * @param {import('playwright-core').Page} page
 * @param {string} username
 * @param {AbortSignal|null} signal
 * @param {string|null} userDataPath  Path for debug artifact capture (optional; no-ops when null).
 * @returns {{ followers, following, totalPosts, secUid, userId }}
 */
async function scrapeProfile(page, username, signal = null, userDataPath = null) {
  checkAborted(signal);
  logger.info(`TikTok profile: loading @${username}`);

  for (let attempt = 1; attempt <= PROFILE_MAX_ATTEMPTS; attempt++) {
    checkAborted(signal);

    // On the retry: inject a signal-aware backoff BEFORE re-navigating so we
    // don't hammer TikTok immediately after a degraded-page response.
    if (attempt > 1) {
      logger.info(`TikTok profile: attempt ${attempt} — backing off ${PROFILE_RETRY_BACKOFF_MS}ms before retry nav`);
      await delay(PROFILE_RETRY_BACKOFF_MS, signal);
      checkAborted(signal);
    }

    await abortableGoto(page, `https://www.tiktok.com/@${username}?lang=en`, {
      waitUntil: 'domcontentloaded',
      timeout: NAV_TIMEOUT_MS,
    }, signal);

    // Wait for async script injection: longer on the patient retry pass.
    const waitMs = attempt === 1 ? PROFILE_INITIAL_WAIT_MS : PROFILE_RETRY_WAIT_MS;
    await page.waitForTimeout(waitMs);
    checkAborted(signal);

    // Layer 1: __UNIVERSAL_DATA_FOR_REHYDRATION__
    const rehydration = await extractRehydrationData(page);
    if (rehydration) {
      const result = _extractFromRehydration(rehydration, username);
      if (result) {
        logger.info(`TikTok profile: extracted from rehydration data (followers=${result.followers})`);
        return result;
      }
    }

    // Layer 2: SIGI_STATE
    const sigiState = await extractSigiState(page);
    if (sigiState) {
      const result = _extractFromSigiState(sigiState, username);
      if (result) {
        logger.info(`TikTok profile: extracted from SIGI_STATE (followers=${result.followers})`);
        return result;
      }
    }

    // Layer 3: Direct API fetch
    logger.info(`TikTok profile: attempt ${attempt} — falling back to /api/user/detail/`);
    const result = await _fetchUserDetail(page, username);
    if (result) {
      logger.info(`TikTok profile: extracted from API (followers=${result.followers})`);
      return result;
    }

    // Check for CAPTCHA — if detected, return the captcha error immediately
    // without retrying (a CAPTCHA won't resolve itself).
    try {
      const captchaEl = await page.$('div.captcha_wrap, div[class*="captcha"], iframe[src*="captcha"]');
      if (captchaEl) {
        return {
          error: {
            code: 'TIKTOK_CAPTCHA_REQUIRED',
            message: 'TikTok is showing a CAPTCHA. Please open the app and solve it, then retry.',
          },
        };
      }
    } catch (_) {}

    if (attempt < PROFILE_MAX_ATTEMPTS) {
      logger.warn(`TikTok profile: attempt ${attempt} failed — all 3 extraction layers empty; retrying with patient timing`);
    }
  }

  // All attempts exhausted. Capture a debug artifact then throw a classified error.
  const genericDetail = `TikTok: could not extract profile data for @${username}. The account may be private, suspended, or TikTok changed their page format.`;
  logger.warn(`TikTok profile: profile load failed after ${PROFILE_MAX_ATTEMPTS} attempts — capturing artifact`);

  let artifactDir = null;
  try {
    const { captureFailureArtifact } = require('../../electron/tiktok-debug-capture');
    artifactDir = await captureFailureArtifact(page, {
      username,
      videoId: 'profile',
      reason: 'profile-shell-no-rehydration-after-retry',
      userDataPath,
    });
    if (artifactDir) {
      logger.info(`TikTok profile: failure artifact captured at ${artifactDir}`);
    }
  } catch (_) {
    // Artifact capture must never crash the scraper.
  }

  throw classifiedThrottleError(
    `${genericDetail} (throttle/challenge suspected after ${PROFILE_MAX_ATTEMPTS} attempts)`
  );
}

// ─── Layer 1: Rehydration ───────────────────────────────────────────────────

function _extractFromRehydration(data, username) {
  try {
    // Modern TikTok embeds user detail under webapp.user-detail
    const scope = data?.__DEFAULT_SCOPE__;
    if (!scope) return null;

    const userDetail = scope['webapp.user-detail'];
    if (userDetail?.userInfo) {
      return _parseUserInfo(userDetail.userInfo);
    }

    // Also check for user-page scope (used on some profile views)
    const userPage = scope['webapp.user-page'];
    if (userPage?.userInfo) {
      return _parseUserInfo(userPage.userInfo);
    }

    // Recursive search for userInfo object containing secUid
    return _findUserInfoRecursive(data, username, 0);
  } catch (_) {
    return null;
  }
}

// ─── Layer 2: SIGI_STATE ────────────────────────────────────────────────────

function _extractFromSigiState(data, username) {
  try {
    // SIGI_STATE.UserModule.users[username]
    const userModule = data?.UserModule;
    if (userModule?.users) {
      // Try exact username match (case-insensitive)
      const lc = username.toLowerCase();
      const userKey = Object.keys(userModule.users).find(k => k.toLowerCase() === lc);
      if (userKey) {
        const user = userModule.users[userKey];
        const stats = userModule.stats?.[userKey] || user.stats || {};
        const statsV2 = userModule.statsV2?.[userKey] || user.statsV2 || {};
        return _buildProfileResult(user, stats, statsV2);
      }
    }
    return null;
  } catch (_) {
    return null;
  }
}

// ─── Layer 3: Direct API ───────────────────────────────────────────────────

async function _fetchUserDetail(page, username) {
  try {
    const url = buildApiUrl('/api/user/detail/', { uniqueId: username });
    const data = await browserFetch(page, url);
    const userInfo = data?.userInfo;
    if (!userInfo) return null;
    return _parseUserInfo(userInfo);
  } catch (e) {
    logger.warn(`TikTok profile: API fetch failed — ${e.message}`);
    return null;
  }
}

// ─── Shared parsers ─────────────────────────────────────────────────────────

function _parseUserInfo(userInfo) {
  const user = userInfo?.user || userInfo;
  const stats = userInfo?.stats || user?.stats || {};
  const statsV2 = userInfo?.statsV2 || user?.statsV2 || {};

  if (!user?.secUid) return null;

  return _buildProfileResult(user, stats, statsV2);
}

function _buildProfileResult(user, stats, statsV2) {
  if (!user.secUid) return null;
  statsV2 = statsV2 || {};

  // Followers: TikTok exposes two fields on user/stats: `followerCount`
  // (usually the exact integer) and `fans` (a rounded display value, e.g.
  // 88_100 when the real count is 88_143). The exact field is preferred; `fans`
  // is accepted only when nothing better is available.
  //
  // A5 (3.5): TikTok web ALSO rounds `followerCount` for large accounts —
  // e.g. it returns 88_000 (trailing 000) for an 88,143-follower profile, and
  // the dashboard then showed "88,000" labelled (wrongly) as `exact` and the
  // number never moved. We must not claim `exact` for a value that is visibly
  // rounded to the nearest thousand. Heuristic: a value >= 10_000 whose last
  // three digits are 000 is treated as rounded (it carries no sub-thousand
  // precision). Genuine sub-thousand precision (e.g. 88_143) keeps `exact`.
  // This mirrors Instagram's rounded-vs-exact handling.
  //
  // TikTok's userInfo carries TWO follower fields: `stats.followerCount` (a
  // NUMBER that TikTok rounds to the thousand for some accounts → 88_000) and
  // `statsV2.followerCount` (a STRING that is frequently the EXACT integer,
  // e.g. "88143", even when `stats` is rounded). Prefer statsV2 first so a real
  // exact count is surfaced instead of the stuck rounded one.
  const exactCandidates = [statsV2.followerCount, stats.followerCount, user.followerCount];
  const roundedCandidates = [stats.fans, user.fans, statsV2.fans];
  const pickFinite = (vals) => {
    for (const v of vals) {
      if (v == null) continue;
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) return n;
    }
    return null;
  };
  const looksRoundedToThousand = (n) =>
    Number.isFinite(n) && n >= 10000 && n % 1000 === 0;

  const exact = pickFinite(exactCandidates);
  const rounded = pickFinite(roundedCandidates);

  let followers;
  let followersSource;
  let displayed = null;
  if (exact != null && !looksRoundedToThousand(exact)) {
    // Genuine exact integer with sub-thousand precision.
    followers = exact;
    followersSource = 'exact';
  } else if (exact != null) {
    // `followerCount` is present but visibly rounded to the nearest thousand —
    // do NOT claim exact. If a (different) `fans` value exists prefer the larger
    // magnitude for display, but either way label it rounded with a displayed
    // value so the UI can mark it.
    followers = exact;
    followersSource = 'rounded';
    displayed = exact;
  } else if (rounded != null) {
    followers = rounded;
    followersSource = 'rounded';
    displayed = rounded;
  } else {
    followers = null;
    followersSource = 'unknown';
  }

  const following =
    stats.followingCount ?? stats.following ?? user.followingCount ?? user.following ?? 0;
  const totalPosts =
    stats.videoCount ?? stats.video ?? user.videoCount ?? user.video ?? 0;

  // Profile avatar (largest available). The browser blocks hotlinking these
  // CDN URLs directly, so the renderer warms them through the media:cover
  // proxy (same path as post covers).
  const avatar = user.avatarLarger || user.avatarMedium || user.avatarThumb || '';

  const result = {
    userId: user.id || user.uid || '',
    secUid: user.secUid,
    followers: followers != null ? Number(followers) : null,
    followers_source: followersSource,
    following: Number(following) || 0,
    totalPosts: Number(totalPosts) || 0,
    ...(avatar ? { avatar } : {}),
  };
  // When the value is rounded, preserve the displayed number too so the
  // dashboard can surface it next to the "rounded" badge. `displayed` is set
  // for both the fans-fallback case and the rounded-followerCount case (A5).
  if (followersSource === 'rounded' && displayed != null) {
    result.followers_displayed = displayed;
  }
  return result;
}

function _findUserInfoRecursive(obj, username, depth) {
  if (!obj || typeof obj !== 'object' || depth > 8) return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const r = _findUserInfoRecursive(item, username, depth + 1);
      if (r) return r;
    }
    return null;
  }
  // A userInfo-like node has secUid and stats
  if (obj.secUid && (obj.followerCount !== undefined || obj.fans !== undefined)) {
    const stats = obj.stats || {};
    const statsV2 = obj.statsV2 || {};
    return _buildProfileResult(obj, stats, statsV2);
  }
  for (const v of Object.values(obj)) {
    const r = _findUserInfoRecursive(v, username, depth + 1);
    if (r) return r;
  }
  return null;
}

module.exports = {
  scrapeProfile,
  // exported for unit tests only
  __test: { classifiedThrottleError },
};
