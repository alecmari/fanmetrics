// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// YouTube Music scraper (MAIN-process, network-only — no browser, no API key).
//
// Unlike src/scrapers/youtube.js (which uses the official Data API v3 and reports
// regular-YouTube *video views* + channel subscribers), this scraper reads the
// public YouTube Music artist surface (music.youtube.com) via its InnerTube
// endpoint. That surface reports a *different* metric — per-track **plays** — plus
// the channel subscriber count, both visible without logging in (exactly what the
// product wants for the Discography).
//
// How it works (mirrors how ytmusicapi reads public data unauthenticated):
//   1. GET the artist's music.youtube.com/channel/<UC…> page → scrape the embedded
//      INNERTUBE_API_KEY, client version, and visitorData out of the HTML bootstrap.
//   2. POST {browseId, context} to /youtubei/v1/browse?key=<apiKey> → JSON.
//   3. Parse the immersive header (name, subscribers, avatar) and the "Top songs"
//      shelf (title, videoId, album, "N plays").
//
// Like facebook-og.js this is a lightweight `fetch` scraper: it combines the
// caller's AbortSignal with an inner timeout, and never fabricates zeros — a
// missing count stays null rather than charting a false dive.
//
// Output is the shared scraper-result shape (followers/recent_posts/…). The
// per-track plays additionally feed the Discography: scraper-runner routes a
// youtubemusic result through electron/v2/ingest/youtubemusic-discography.js,
// which maps each top song onto a release_metric_point (platform_key
// 'youtubemusic') so the releases page shows a YouTube Music column with weekly
// deltas, alongside the CSV-imported Spotify/Apple/YouTube columns.

const logger = require('../utils/logger');
const { parseMetric } = require('../utils/normalize');

const MUSIC_BASE = 'https://music.youtube.com';
const YT_BASE = 'https://www.youtube.com';
const BROWSE_PATH = '/youtubei/v1/browse';

// Hard cap per request so a hung fetch can't stall the whole scrape run.
const FETCH_TIMEOUT_MS = 15000;

// Full-catalog caps. The artist page's "Top songs" shelf only carries ~5 items;
// the shelf's bottomEndpoint browses the full songs playlist (every track with
// its play count). These caps bound that walk so a mega-catalog (or a broken
// continuation loop) can never stall a scrape run: at most MAX_CATALOG_SONGS
// tracks across at most MAX_CATALOG_PAGES continuation requests.
const MAX_CATALOG_SONGS = 1000;
const MAX_CATALOG_PAGES = 10;

// A desktop browser UA — music.youtube.com serves the InnerTube bootstrap to it.
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// ---------------------------------------------------------------------------
// HTTP helpers (global fetch + combined abort/timeout, per facebook-og pattern)
// ---------------------------------------------------------------------------

function _resolveFetch(opts) {
  if (opts && typeof opts.fetchImpl === 'function') return opts.fetchImpl;
  return typeof fetch === 'function' ? fetch : null;
}

// Run `fetchImpl(url, init)` with the caller's signal merged into an inner
// timeout controller. Returns the Response, or throws (AbortError on cancel).
async function _fetch(url, { method = 'GET', headers = {}, body = null } = {}, opts = {}) {
  const fetchImpl = _resolveFetch(opts);
  if (!fetchImpl) throw new Error('global fetch is not available in this runtime');

  const callerSignal = opts.signal;
  if (callerSignal && callerSignal.aborted) {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  }

  const timeoutController = new AbortController();
  const onAbort = () => timeoutController.abort();
  if (callerSignal) callerSignal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => timeoutController.abort(), FETCH_TIMEOUT_MS);

  try {
    return await fetchImpl(url, {
      method,
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9', ...headers },
      body,
      signal: timeoutController.signal,
      redirect: 'follow',
    });
  } finally {
    clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onAbort);
  }
}

// ---------------------------------------------------------------------------
// Channel-ID resolution
// ---------------------------------------------------------------------------

// Pull a "UC…" channel id out of arbitrary user input: a bare id, a
// /channel/UC… URL (music or regular YouTube), or null when the input is a
// handle/custom URL that needs a network resolve.
function extractChannelId(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // Bare channel id.
  if (/^UC[0-9A-Za-z_-]{22}$/.test(s)) return s;
  // /channel/UC… anywhere in a URL.
  const m = s.match(/\/channel\/(UC[0-9A-Za-z_-]{22})/);
  if (m) return m[1];
  return null;
}

// Extract a leading "@handle" from raw input or a /@handle URL. Returns the
// handle WITHOUT the leading "@", or null.
function extractHandle(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.startsWith('@')) return s.slice(1).split(/[/?#\s]/)[0] || null;
  const m = s.match(/youtube\.com\/@([^/?#\s]+)/i);
  if (m) return m[1];
  // A bare custom token (no slashes, not a URL) — treat as a handle attempt.
  if (!/[\s/]/.test(s) && !/^https?:/i.test(s)) return s.replace(/^@/, '');
  return null;
}

// Resolve arbitrary input to a "UC…" channel id, hitting www.youtube.com to
// turn an @handle / custom URL into its canonical channel id when needed.
async function resolveChannelId(raw, opts = {}) {
  const direct = extractChannelId(raw);
  if (direct) return direct;

  const handle = extractHandle(raw);
  if (!handle) return null;

  // Fetch the public www.youtube.com handle page and read the canonical id out
  // of its bootstrap (works without auth). Try @handle then /c/ fallbacks.
  const candidates = [`${YT_BASE}/@${handle}`, `${YT_BASE}/${handle}`, `${YT_BASE}/c/${handle}`];
  for (const url of candidates) {
    try {
      const res = await _fetch(url, {}, opts);
      if (!res.ok) continue;
      const html = await res.text();
      const id =
        (html.match(/"externalId":"(UC[0-9A-Za-z_-]{22})"/) || [])[1] ||
        (html.match(/"channelId":"(UC[0-9A-Za-z_-]{22})"/) || [])[1] ||
        (html.match(/\/channel\/(UC[0-9A-Za-z_-]{22})/) || [])[1] ||
        null;
      if (id) return id;
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      // try the next candidate
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// InnerTube bootstrap + browse
// ---------------------------------------------------------------------------

// Scrape the InnerTube context (api key, client version, visitorData) out of a
// music.youtube.com channel page. These are public values embedded in the page.
async function fetchInnertubeContext(channelId, opts = {}) {
  const res = await _fetch(`${MUSIC_BASE}/channel/${channelId}`, {}, opts);
  if (!res.ok) {
    throw new Error(`YouTube Music page returned HTTP ${res.status}`);
  }
  const html = await res.text();
  const apiKey = (html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1];
  const clientVersion =
    (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || '1.20240101.01.00';
  const visitorData = (html.match(/"VISITOR_DATA":"([^"]+)"/) || [])[1] || null;
  if (!apiKey) {
    throw new Error('Could not read YouTube Music InnerTube key (page layout changed?)');
  }
  return { apiKey, clientVersion, visitorData };
}

// POST an InnerTube browse request and return the parsed JSON. `body` carries
// either { browseId, params? } (artist page / songs playlist) or {} when the
// continuation token rides in the query string. `referer` keeps the request
// looking like the in-page XHR it mirrors.
async function _browse(body, query, referer, ctx, opts = {}) {
  const url =
    `${MUSIC_BASE}${BROWSE_PATH}?key=${encodeURIComponent(ctx.apiKey)}&prettyPrint=false` +
    (query || '');
  const client = {
    clientName: 'WEB_REMIX',
    clientVersion: ctx.clientVersion,
    hl: 'en',
    gl: 'US',
  };
  if (ctx.visitorData) client.visitorData = ctx.visitorData;

  const res = await _fetch(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: MUSIC_BASE,
        Referer: referer,
        ...(ctx.visitorData ? { 'X-Goog-Visitor-Id': ctx.visitorData } : {}),
      },
      body: JSON.stringify({ ...body, context: { client } }),
    },
    opts
  );
  if (!res.ok) {
    throw new Error(`YouTube Music browse returned HTTP ${res.status}`);
  }
  return res.json();
}

// POST a browse request for an artist channel and return the parsed JSON.
async function browseArtist(channelId, ctx, opts = {}) {
  return _browse({ browseId: channelId }, '', `${MUSIC_BASE}/channel/${channelId}`, ctx, opts);
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function _runText(node) {
  const runs = node && node.runs;
  if (Array.isArray(runs) && runs.length) return String(runs[0].text || '');
  if (node && typeof node.simpleText === 'string') return node.simpleText;
  return '';
}

// Pick the largest thumbnail URL from a musicThumbnailRenderer-style node.
function _bestThumb(thumbNode) {
  const list =
    thumbNode &&
    thumbNode.musicThumbnailRenderer &&
    thumbNode.musicThumbnailRenderer.thumbnail &&
    thumbNode.musicThumbnailRenderer.thumbnail.thumbnails;
  const arr = Array.isArray(list) ? list : Array.isArray(thumbNode && thumbNode.thumbnails) ? thumbNode.thumbnails : [];
  if (!arr.length) return '';
  const best = arr.reduce((a, b) => ((b.width || 0) > (a.width || 0) ? b : a), arr[0]);
  return (best && best.url) || '';
}

// Find the artist immersive/visual header across known renderer keys.
function _getHeader(data) {
  const h = data && data.header;
  if (!h) return null;
  return h.musicImmersiveHeaderRenderer || h.musicVisualHeaderRenderer || h.musicHeaderRenderer || null;
}

// Parse a "12.3K" / "1.9B" / "173" magnitude string into an integer, tolerating
// a trailing word ("173 subscribers", "1.9B plays"). Returns null when absent.
function parseCount(text) {
  if (text == null) return null;
  const m = String(text).match(/[\d.,]+\s*[KMBT]?/i);
  if (!m) return null;
  return parseMetric(m[0].replace(/\s+/g, ''));
}

// Locate the section list (tab 0) of an artist browse response.
function _sections(data) {
  const tabs =
    data &&
    data.contents &&
    data.contents.singleColumnBrowseResultsRenderer &&
    data.contents.singleColumnBrowseResultsRenderer.tabs;
  const content = Array.isArray(tabs) && tabs[0] && tabs[0].tabRenderer && tabs[0].tabRenderer.content;
  const list = content && content.sectionListRenderer && content.sectionListRenderer.contents;
  return Array.isArray(list) ? list : [];
}

// Parse one "Top songs" musicResponsiveListItemRenderer into a song object.
function _parseSongItem(item) {
  if (!item) return null;
  const cols = Array.isArray(item.flexColumns) ? item.flexColumns : [];
  const colText = (i) => {
    const r = cols[i] && cols[i].musicResponsiveListItemFlexColumnRenderer;
    return r ? _runText(r.text) : '';
  };

  const title = colText(0);
  if (!title) return null;

  const videoId =
    (item.playlistItemData && item.playlistItemData.videoId) ||
    (() => {
      const r = cols[0] && cols[0].musicResponsiveListItemFlexColumnRenderer;
      const run = r && r.text && Array.isArray(r.text.runs) ? r.text.runs[0] : null;
      const we = run && run.navigationEndpoint && run.navigationEndpoint.watchEndpoint;
      return we && we.videoId;
    })() ||
    '';

  // Plays: scan every column for a run whose text reads like "N plays".
  let plays = null;
  let album = '';
  for (const c of cols) {
    const r = c && c.musicResponsiveListItemFlexColumnRenderer;
    const runs = r && r.text && Array.isArray(r.text.runs) ? r.text.runs : [];
    for (const run of runs) {
      const t = String(run.text || '');
      if (plays == null && /plays?/i.test(t)) {
        plays = parseCount(t);
      }
      // Album: a run that navigates to an album browse (MPREb…).
      const bid =
        run.navigationEndpoint &&
        run.navigationEndpoint.browseEndpoint &&
        run.navigationEndpoint.browseEndpoint.browseId;
      if (!album && typeof bid === 'string' && bid.startsWith('MPRE')) album = t;
    }
  }

  return {
    title,
    videoId: String(videoId || ''),
    plays,
    album,
    thumbnail: _bestThumb(item.thumbnail),
  };
}

// Parse the full artist browse JSON into { name, channelId, subscribers,
// subscribersText, subscribersSource, avatar, songs[] }.
function parseArtistBrowse(data, fallbackChannelId) {
  const header = _getHeader(data);
  const name = header ? _runText(header.title) : '';
  const avatar = header ? _bestThumb(header.thumbnail || header.foregroundThumbnail) : '';

  let subscribers = null;
  let subscribersText = '';
  const subBtn =
    header && header.subscriptionButton && header.subscriptionButton.subscribeButtonRenderer;
  if (subBtn) {
    subscribersText =
      _runText(subBtn.subscriberCountText) || _runText(subBtn.longSubscriberCountText) || '';
    subscribers = parseCount(subscribersText);
  }
  const channelId = (subBtn && subBtn.channelId) || fallbackChannelId || '';

  // A magnitude-suffixed display ("4.5M") is rounded; a plain integer ("173")
  // is exact. Mirrors the followers-provenance source-rank used elsewhere.
  const subscribersSource =
    subscribers == null ? 'unknown' : /[KMBT]/i.test(subscribersText) ? 'rounded' : 'exact';

  // Find the "Top songs" shelf. Its bottomEndpoint (when present) browses the
  // artist's FULL songs playlist — every track with plays, not just the top ~5.
  let songs = [];
  let songsBrowse = null;
  for (const sec of _sections(data)) {
    const shelf = sec && sec.musicShelfRenderer;
    if (!shelf) continue;
    const shelfTitle = _runText(shelf.title);
    if (!/songs?/i.test(shelfTitle)) continue;
    songs = (Array.isArray(shelf.contents) ? shelf.contents : [])
      .map((c) => _parseSongItem(c && c.musicResponsiveListItemRenderer))
      .filter(Boolean);
    const be = shelf.bottomEndpoint && shelf.bottomEndpoint.browseEndpoint;
    if (be && be.browseId) {
      songsBrowse = { browseId: be.browseId, params: be.params || null };
    }
    break;
  }

  return { name, channelId, subscribers, subscribersText, subscribersSource, avatar, songs, songsBrowse };
}

// ---------------------------------------------------------------------------
// Full-catalog songs playlist (the shelf's bottomEndpoint target)
// ---------------------------------------------------------------------------

// Pull the playlist shelf out of a songs-playlist browse response, or the
// continuation shelf out of a continuation response. Returns { items: [raw
// musicResponsiveListItemRenderer wrappers], continuation: token|null }.
function _playlistShelf(data) {
  // First page: tabs[0] → sectionList → musicPlaylistShelfRenderer.
  const tabs =
    data &&
    data.contents &&
    data.contents.singleColumnBrowseResultsRenderer &&
    data.contents.singleColumnBrowseResultsRenderer.tabs;
  const content = Array.isArray(tabs) && tabs[0] && tabs[0].tabRenderer && tabs[0].tabRenderer.content;
  const sections = (content && content.sectionListRenderer && content.sectionListRenderer.contents) || [];
  let shelf = null;
  for (const sec of sections) {
    if (sec && sec.musicPlaylistShelfRenderer) { shelf = sec.musicPlaylistShelfRenderer; break; }
    // Some responses nest the playlist shelf under a musicShelfRenderer.
    if (sec && sec.musicShelfRenderer) { shelf = sec.musicShelfRenderer; break; }
  }
  // Continuation page: continuationContents.musicPlaylistShelfContinuation.
  if (!shelf && data && data.continuationContents) {
    shelf =
      data.continuationContents.musicPlaylistShelfContinuation ||
      data.continuationContents.musicShelfContinuation ||
      null;
  }
  if (!shelf) return { items: [], continuation: null };

  const items = Array.isArray(shelf.contents) ? shelf.contents : [];
  const cont =
    (Array.isArray(shelf.continuations) &&
      shelf.continuations[0] &&
      shelf.continuations[0].nextContinuationData &&
      shelf.continuations[0].nextContinuationData.continuation) ||
    null;
  return { items, continuation: cont };
}

// Parse a songs-playlist (or continuation) response into song objects.
function parsePlaylistSongs(data) {
  const { items, continuation } = _playlistShelf(data);
  const songs = items
    .map((c) => _parseSongItem(c && c.musicResponsiveListItemRenderer))
    .filter(Boolean);
  return { songs, continuation };
}

// Walk the artist's full songs playlist starting from the Top-songs shelf's
// bottomEndpoint, following continuations up to the hard caps. Honors the
// caller's AbortSignal (every page goes through _fetch). Throws on network
// failure — the caller decides whether to fall back to the shelf-only list.
async function fetchAllSongs(songsBrowse, channelId, ctx, opts = {}) {
  const referer = `${MUSIC_BASE}/channel/${channelId}`;
  const first = await _browse(
    { browseId: songsBrowse.browseId, ...(songsBrowse.params ? { params: songsBrowse.params } : {}) },
    '', referer, ctx, opts
  );
  let { songs, continuation } = parsePlaylistSongs(first);

  let pages = 0;
  while (continuation && pages < MAX_CATALOG_PAGES && songs.length < MAX_CATALOG_SONGS) {
    if (opts.signal && opts.signal.aborted) {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    }
    pages += 1;
    const q = `&ctoken=${encodeURIComponent(continuation)}&continuation=${encodeURIComponent(continuation)}&type=next`;
    const page = await _browse({}, q, referer, ctx, opts);
    const next = parsePlaylistSongs(page);
    if (!next.songs.length) break; // empty page → stop rather than spin
    songs = songs.concat(next.songs);
    continuation = next.continuation;
  }
  return songs.slice(0, MAX_CATALOG_SONGS);
}

// Merge the full-playlist songs with the Top-songs shelf list, deduping by
// videoId (fall back to lowercased title). Playlist entries win on conflicts —
// but never let a null plays value clobber a known count from the shelf.
function mergeSongLists(shelfSongs, playlistSongs) {
  const keyOf = (s) => (s.videoId ? `v:${s.videoId}` : `t:${String(s.title || '').toLowerCase()}`);
  const merged = new Map();
  for (const s of shelfSongs || []) merged.set(keyOf(s), s);
  for (const s of playlistSongs || []) {
    const k = keyOf(s);
    const prev = merged.get(k);
    if (!prev) { merged.set(k, s); continue; }
    merged.set(k, {
      ...prev,
      ...s,
      plays: s.plays != null ? s.plays : prev.plays,
      album: s.album || prev.album,
      thumbnail: s.thumbnail || prev.thumbnail,
    });
  }
  return Array.from(merged.values());
}

// ---------------------------------------------------------------------------
// Public scrape entry
// ---------------------------------------------------------------------------

/**
 * Scrape a YouTube Music artist page: subscriber count + top songs (with plays).
 *
 * @param {object} config - scraper-runner config.
 *   config.platform.username|url|channelId : artist channel URL, @handle, or UC id.
 *   config.maxPosts : cap on top songs returned (default 50).
 *   config.signal   : AbortSignal (honored — aborts the underlying fetch).
 *   config.onProgress, config.fetchImpl (tests) : optional.
 * @returns {Promise<object>} shared scraper-result shape.
 */
async function scrape(config = {}) {
  const platform = (config && config.platform) || {};
  const raw =
    (typeof platform.username === 'string' && platform.username.trim()) ||
    (typeof platform.url === 'string' && platform.url.trim()) ||
    (typeof platform.channelId === 'string' && platform.channelId.trim()) ||
    '';
  if (!raw) {
    throw new Error('YouTube Music channel is required — set the channel URL or ID');
  }

  const opts = { signal: config.signal, fetchImpl: config.fetchImpl };
  const onProgress = typeof config.onProgress === 'function' ? config.onProgress : () => {};

  onProgress({ phase: 'resolve' });
  const channelId = await resolveChannelId(raw, opts);
  if (!channelId) {
    throw new Error(`Could not resolve a YouTube Music channel from "${raw}"`);
  }

  onProgress({ phase: 'bootstrap' });
  const ctx = await fetchInnertubeContext(channelId, opts);

  onProgress({ phase: 'browse' });
  const data = await browseArtist(channelId, ctx, opts);
  const parsed = parseArtistBrowse(data, channelId);

  // Full catalog: follow the Top-songs shelf's bottomEndpoint to the artist's
  // complete songs playlist. Scale-agnostic — a 10-song artist returns one tiny
  // page, an 80+-song artist pages continuations up to the hard caps, with zero
  // per-artist configuration. Any failure here (layout change, transient HTTP)
  // falls back to the shelf-only list rather than failing the whole run; a
  // cancel (AbortError) still propagates.
  let allSongs = parsed.songs;
  if (parsed.songsBrowse) {
    onProgress({ phase: 'catalog' });
    try {
      const playlistSongs = await fetchAllSongs(parsed.songsBrowse, channelId, ctx, opts);
      if (playlistSongs.length) allSongs = mergeSongLists(parsed.songs, playlistSongs);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      logger.warn(`youtubemusic: full-catalog fetch failed (${err.message}); using Top-songs shelf only`);
    }
  }

  const maxPosts = Number.isFinite(config.maxPosts) && config.maxPosts > 0 ? config.maxPosts : 50;
  const songs = allSongs.slice(0, maxPosts);

  const recent_posts = songs.map((s) => ({
    id: s.videoId || s.title,
    caption: s.title,
    title: s.title,
    date: '', // YouTube Music's "Top songs" shelf carries no per-track date.
    type: 'song',
    // HARD-006/018: InnerTube exposes plays only — likes/comments are
    // uncollectable for Top-songs items. Emit null (honest "not measured"),
    // never a fabricated 0 that would drive avg_likes/engagement_rate=0.
    likes: null,
    comments: null,
    // Plays drive both the dashboard avg-views and the Discography stream count.
    views: s.plays == null ? 0 : s.plays,
    url: s.videoId ? `${MUSIC_BASE}/watch?v=${s.videoId}` : `${MUSIC_BASE}/channel/${channelId}`,
    ...(s.thumbnail ? { cover: s.thumbnail } : {}),
    // Extra fields for the discography mapper (stripped by normalizeResult, so
    // the discography ingest reads them off the RAW result, not the normalized one).
    album: s.album || '',
    plays: s.plays,
  }));

  return {
    platform: 'YouTube Music',
    username: parsed.name || raw,
    artist_id: parsed.channelId || channelId,
    // Channel subscriber count. 'rounded' when YouTube only exposes a compact
    // "4.5M"; 'exact' for a plain integer; null + 'unknown' when unavailable
    // (never fabricated as 0).
    followers: parsed.subscribers,
    followers_source: parsed.subscribersSource,
    ...(parsed.subscribers != null ? { followers_displayed: parsed.subscribers } : {}),
    total_posts: allSongs.length,
    ...(parsed.avatar ? { avatar: parsed.avatar } : {}),
    profile_url: `${MUSIC_BASE}/channel/${channelId}`,
    recent_posts,
    // FULL catalog for the discography ingest (recent_posts stays capped at
    // maxPosts for the dashboard/post surfaces). normalizeResult strips this;
    // the ingest reads the RAW result.
    songs: allSongs.map((s) => ({
      title: s.title,
      videoId: s.videoId || '',
      plays: s.plays,
      album: s.album || '',
    })),
  };
}

module.exports = {
  scrape,
  // Exposed for tests + the discography ingest.
  parseArtistBrowse,
  parsePlaylistSongs,
  mergeSongLists,
  parseCount,
  extractChannelId,
  extractHandle,
};
