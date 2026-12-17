// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// Twitch scraper (MAIN-process API client).
//
// Unlike the browser-based scrapers (Instagram/Facebook/TikTok), Twitch is an
// API platform: it talks to the Helix client (electron/twitch/helix.js) which
// authenticates via the app-access-token / client-credentials grant. The helix
// client reads twitchClientId (default) + twitchClientSecret from settings and
// never throws — every call resolves to data or a `{ error }` shape. We turn
// those error shapes into thrown Errors here so scraper-runner classifies them
// like any other scraper failure.
//
// Followers: the Helix /channels/followers endpoint returns the exact follower
// total with an app access token (no broadcaster OAuth needed). We read the
// total count and stamp `followers_source: 'exact'` (true API value). If the
// call fails we fall back to `followers: null` / `followers_source: 'unknown'`
// rather than guess.
//
// Relative require into electron/ mirrors how facebook.js reaches
// ../../electron/facebook-browser.
const helix = require('../../electron/twitch/helix');

// Map a Helix `{ error }` code to a user-facing message. TWITCH_NOT_CONFIGURED
// is the one the UI keys on to prompt for the Client Secret.
function _errorToMessage(code) {
  switch (code) {
    case 'twitch_not_configured':
      return 'TWITCH_NOT_CONFIGURED — add your Twitch Client Secret in Settings';
    case 'twitch_auth_failed':
      return 'Twitch authentication failed — check your Client ID / Client Secret in Settings';
    case 'twitch_timeout':
      return 'Twitch request timed out — check your internet connection';
    case 'twitch_invalid_login':
      return 'Twitch username is invalid or empty';
    default:
      return `Twitch request failed (${code || 'unknown'})`;
  }
}

// True when the helix helper returned an `{ error }` shape (vs. data / null).
function _isError(v) {
  return v && typeof v === 'object' && !Array.isArray(v) && typeof v.error === 'string';
}

/**
 * Scrape a Twitch channel: profile, live status, recent VODs + clips.
 *
 * @param {object} config - scraper-runner config. Uses `config.platform.username`
 *   for the Twitch login.
 * @returns {Promise<object>} standard scraper result shape.
 */
async function scrape(config = {}) {
  // Fail fast (and clearly) when the Client Secret is unset — no point hitting
  // the network just to get a token error back.
  if (!helix.isConfigured()) {
    throw new Error('TWITCH_NOT_CONFIGURED — add your Twitch Client Secret in Settings');
  }

  const platform = (config && config.platform) || {};
  const login = typeof platform.username === 'string' ? platform.username.trim() : '';
  if (!login) {
    throw new Error('Twitch username is required — set the @handle on the Twitch row');
  }

  // 1) Resolve the user.
  const user = await helix.getUserByLogin(login);
  if (_isError(user)) {
    throw new Error(_errorToMessage(user.error));
  }
  if (!user) {
    throw new Error(`Twitch user not found: ${login}`);
  }

  // 2) Follower total (Helix API) + live status + recent VODs + clips,
  //    all in parallel. The follower read can take up to the full request
  //    timeout, so it rides in the same Promise.all rather than blocking the
  //    others serially first. Each call is independently tolerant: a failure
  //    degrades that section (empty / null followers) rather than failing the
  //    whole scrape (we already have the user).
  //
  //    Followers via Helix /channels/followers: returns the exact total count
  //    with an app access token (no broadcaster OAuth needed). This is a true
  //    (non-rounded) value, so followers_source is 'exact' (rank 4, same top
  //    tier as 'graph'). Never throws; null → keep the 'unknown' fallback
  //    rather than guess.
  const [followerTotal, streams, videos, clips] = await Promise.all([
    helix.getChannelFollowers(user.id),
    helix.getStreams(user.id),
    helix.getVideos(user.id),
    helix.getClips(user.id),
  ]);

  const followers = typeof followerTotal === 'number' ? followerTotal : null;
  const followersSource = followers === null ? 'unknown' : 'exact';

  const live = !_isError(streams) ? streams : null;
  const isLive = Boolean(live && live.isLive);
  const viewers = isLive && typeof live.viewerCount === 'number' ? live.viewerCount : null;

  const vodList = Array.isArray(videos) ? videos : [];
  const clipList = Array.isArray(clips) ? clips : [];

  // 3) Map VODs + clips into the shared post shape. VODs are `type:'video'`,
  //    clips are `type:'clip'`. Likes/comments aren't exposed by Helix for
  //    either, so they're null (HARD-007/018: honest "not measured", never a
  //    fabricated 0 that renders a flat-zero Likes series); views come straight
  //    from the API.
  const recent_posts = [
    ...vodList.map((v) => ({
      id: String(v.id),
      caption: v.title || '',
      date: v.createdAt || '',
      type: 'video',
      likes: null,
      comments: null,
      views: typeof v.viewCount === 'number' ? v.viewCount : 0,
      url: v.url || '',
      cover: v.thumbnailUrl || '',
    })),
    ...clipList.map((c) => ({
      id: String(c.id),
      caption: c.title || '',
      date: c.createdAt || '',
      type: 'clip',
      likes: null,
      comments: null,
      views: typeof c.viewCount === 'number' ? c.viewCount : 0,
      url: c.url || '',
      cover: c.thumbnailUrl || '',
    })),
  ];

  return {
    platform: 'Twitch',
    username: user.display_name || login,
    avatar: user.profile_image_url || '',
    // Follower total via Helix API ('exact' = true API value);
    // null + 'unknown' when the API call fails rather than guessing.
    followers,
    followers_source: followersSource,
    // Live-only viewer count; null when offline.
    viewers,
    is_live: isLive,
    profile_url: `https://www.twitch.tv/${login}`,
    recent_posts,
  };
}

module.exports = { scrape };
