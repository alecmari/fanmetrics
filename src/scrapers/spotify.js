// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

const { ApifyClient } = require('apify-client');
const logger = require('../utils/logger');
const { resolveFollowerCount } = require('./resolve-followers');

// WU-B9: Spotify Web API supplementary connector (client_credentials)
let spotifyClient;
try {
  spotifyClient = require('../../electron/spotify/client');
} catch {
  spotifyClient = null;
}

const TIMEOUT_MS = 120_000;
function checkAborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });
}

async function runActor(client, actorId, input, signal) {
  checkAborted(signal);
  const run = await client.actor(actorId).call(input, { waitSecs: 0 });

  // If signal fires while polling, abort the Apify actor to save credits
  const abortHandler = () => { client.run(run.id).abort().catch(() => {}); };
  if (signal) signal.addEventListener('abort', abortHandler, { once: true });

  try {
    const startTime = Date.now();

    while (true) {
      checkAborted(signal);
      const runInfo = await client.run(run.id).get();
      if (runInfo.status === 'SUCCEEDED') break;
      if (runInfo.status === 'FAILED' || runInfo.status === 'ABORTED' || runInfo.status === 'TIMED-OUT') {
        throw new Error(`Actor ${actorId} finished with status: ${runInfo.status}`);
      }
      if (Date.now() - startTime > TIMEOUT_MS) {
        await client.run(run.id).abort();
        throw new Error('Actor timeout: Spotify exceeded 120s');
      }
      await new Promise((r) => setTimeout(r, 3000));
    }

    checkAborted(signal);
    const { items } = await client.dataset(run.defaultDatasetId).listItems();
    return items;
  } finally {
    if (signal) signal.removeEventListener('abort', abortHandler);
  }
}

async function scrape(config) {
  // WU-B9 §8 shared criterion 2: when the Spotify Web API client module is
  // present but credentials are not configured, fail fast with a clean
  // SPOTIFY_NOT_CONFIGURED error rather than silently falling back to Apify.
  // This mirrors the Twitch pattern (helix.isConfigured() check at scrape top).
  // If the module failed to load entirely (spotifyClient === null), the Apify
  // path remains the fallback for environments without the electron/ tree.
  if (spotifyClient && !spotifyClient.isConfigured()) {
    throw new Error('SPOTIFY_NOT_CONFIGURED — add your Spotify Client ID and Client Secret in Connections');
  }
  if (!config.apifyToken) throw new Error('Apify API token is required');
  const signal = config.signal;
  const client = new ApifyClient({ token: config.apifyToken });
  // Accept either a full URL or a bare artist ID, from any of the drawer
  // fields (url/username) or the legacy artistUrl/artistId keys. The drawer is
  // now URL-first so `url` is the common case; bare IDs still work.
  const rawInput = (
    config.platform.url
    || config.platform.artistUrl
    || config.platform.username
    || config.platform.artistId
    || ''
  ).trim();
  if (!rawInput) {
    throw new Error('Spotify: artist URL or ID is required — paste the artist page URL into Settings');
  }

  let artistUrl;
  if (/^https?:\/\//i.test(rawInput)) {
    artistUrl = rawInput;
  } else {
    // Strip any accidental "spotify:artist:ID" URI prefix users sometimes paste.
    const cleaned = rawInput.replace(/^spotify:artist:/i, '');
    artistUrl = `https://open.spotify.com/artist/${cleaned}`;
  }

  logger.info(`Spotify: fetching data for ${artistUrl}`);

  // automation-lab/spotify-scraper — pay-per-event, 100% success rate
  checkAborted(signal);
  const items = await runActor(client, 'automation-lab/spotify-scraper', {
    mode: 'urls',
    urls: [artistUrl],
    maxResults: Math.min(config.maxPosts || 50, 200),
  }, signal);

  if (!items || !items.length) {
    throw new Error('Spotify scraper returned 0 results');
  }

  // The actor returns one item per artist with nested topTracks
  const artist = items[0];
  logger.info(`Spotify: got artist "${artist.name}" with ${artist.topTracks?.length || 0} top tracks`);

  // Do NOT coerce an absent follower count to 0 (same rationale as the
  // monthly-listeners guard below). A present value (incl. a genuine 0) is
  // preserved; an absent one resolves to null (normalizeResult stores 0).
  //
  // Unlike twitter/bluesky we deliberately do NOT stamp followers_source:
  // 'unknown' here. Spotify's real audience is monthly_listeners; `followers`
  // is a secondary, often-omitted number. Tagging the snapshot 'unknown' would
  // drop the WHOLE entry to the lowest source tier and let the tier comparison
  // in choosePreferredEntry freeze a legitimate monthly_listeners update behind
  // a prior 'rounded' entry. The no-clobber guard still protects the follower
  // number (it is streaming-aware), so the fake-0 clobber is covered.
  const { value: followers } = resolveFollowerCount([artist.followers]);
  // Do NOT coerce an absent monthly-listeners value to 0: a real 0 is
  // implausible for a streaming artist, and a fabricated 0 on a failed/omitted
  // scrape gets persisted as a real row, charting as the impossible V-shaped
  // dive-and-recover in trends. Keep a legitimately-present value (including a
  // genuine numeric reading); otherwise leave it undefined so the snapshot
  // write (`?? null`) stores null and the trends read-model skips the point.
  //
  // HARD-029: a failed Apify scrape can return monthlyListeners:0 (and a
  // workbook backfill produced negatives) which passed the null/undefined
  // guard and got persisted as a real streaming-base 0. Treat any <=0 (or
  // non-finite) reading as absent so the write stores null, not a bogus 0.
  const rawMonthlyListeners = artist.monthlyListeners;
  const parsedMonthlyListeners = (rawMonthlyListeners === null || rawMonthlyListeners === undefined)
    ? undefined
    : Number(rawMonthlyListeners);
  const monthlyListeners = (parsedMonthlyListeners !== undefined
    && Number.isFinite(parsedMonthlyListeners)
    && parsedMonthlyListeners > 0)
    ? parsedMonthlyListeners
    : undefined;
  const topTracks = artist.topTracks || [];

  const recentPosts = topTracks.map((t) => ({
    id: t.trackId || '',
    caption: t.title || t.name || '',
    // The Apify actor may return releaseDate on tracks or album.releaseDate;
    // fall back to empty string if neither is available.
    date: t.releaseDate || (t.album && t.album.releaseDate) || '',
    likes: 0,
    comments: 0,
    views: t.playCount || 0,
    shares: 0,
    saves: null, // DB-AUDIT H1/D1: Spotify tracks have no saves concept — null, not a fabricated 0
    url: t.trackId ? `https://open.spotify.com/track/${t.trackId}` : '',
    duration: t.durationFormatted || '',
    top_comments: [],
  }));

  const postCount = recentPosts.length;
  const avgViews = postCount > 0
    ? recentPosts.reduce((sum, p) => sum + p.views, 0) / postCount
    : 0;

  // A4 (3.5): surface the artist's display name + id so the scrapers tab can
  // label the row by name instead of a bare "spotify" / artist URL. The
  // scraper previously returned `artist.name` only in a log line and dropped
  // it from the result. `username` carries the human-readable name; the id is
  // kept too so the accounts write-model can backfill a stable handle.
  const artistName = (artist.name || '').trim();
  const artistId = (artist.id || artist.artistId || '').trim();

  // Artist avatar — the actor exposes either an `images[]` array (largest
  // first) or a flat `imageUrl`. Warmed via the media:cover proxy in the
  // renderer.
  const avatar = artist.images?.[0]?.url || artist.imageUrl || '';

  // WU-B9: Supplementary Spotify Web API path (client_credentials)
  // When configured and an artist ID is available, fetch live follower count
  // + popularity via the Spotify Web API and override the Apify-scraped values.
  let overriddenFollowers = followers;
  let payloadJson = {};
  if (spotifyClient && spotifyClient.isConfigured() && artistId) {
    const webApiResult = await spotifyClient.getArtistStats(artistId);
    if (!webApiResult.error) {
      // Successfully fetched exact followers and popularity via Web API
      overriddenFollowers = webApiResult.followers;
      payloadJson = {
        popularity: webApiResult.popularity,
      };
      logger.info(`Spotify Web API: got ${webApiResult.followers} followers + popularity ${webApiResult.popularity} for ${artistId}`);
    } else {
      // Log the error but don't throw — Apify-based followers are still valid
      logger.info(`Spotify Web API error for ${artistId}: ${webApiResult.error}`);
    }
  }

  const baseResult = {
    platform: 'Spotify',
    ...(artistName ? { username: artistName } : {}),
    ...(artistId ? { artist_id: artistId } : {}),
    followers: overriddenFollowers,
    following: 0,
    total_posts: topTracks.length,
    avg_likes_recent: 0,
    avg_comments_recent: 0,
    avg_views_recent: avgViews,
    recent_posts_sampled: postCount,
    // Omit entirely when absent so the snapshot write stores null, not 0.
    ...(monthlyListeners === undefined ? {} : { monthly_listeners: monthlyListeners }),
    biography: (artist.biography || '').substring(0, 500),
    image_url: artist.imageUrl || '',
    ...(avatar ? { avatar } : {}),
    profile_url: artist.url || artistUrl,
    ...(Object.keys(payloadJson).length > 0 ? { payload_json: payloadJson } : {}),
    recent_posts: recentPosts,
  };

  // WU-B9: Only stamp followers_source when Web API successfully provided exact count
  if (spotifyClient && spotifyClient.isConfigured() && artistId && Object.keys(payloadJson).length > 0) {
    baseResult.followers_source = 'exact';
  }

  return baseResult;
}

// isConfigured: lets the runner's pre-run-row optional-integration guard ask
// THIS module (the same one tests stub via require.cache) whether Spotify API
// credentials exist, instead of reaching into electron/spotify/client directly.
// A stubbed module without this export is treated as configured (the injected
// scraper decides), preserving the test-harness DI seam.
function isConfigured() {
  try {
    return !spotifyClient || spotifyClient.isConfigured();
  } catch (_) {
    return true; // never block the scrape on a guard error — the scraper decides
  }
}

module.exports = { scrape, isConfigured };
