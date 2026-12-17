import { getPlatformMeta, cleanHandle, cleanUrl } from '../lib.js';

const VALID_SORTS = new Set(['recent', 'oldest', 'mostLikes', 'mostViews', 'topEngagement']);

function sanitizeOpts(opts = {}) {
  const out = {};
  // platform filter: an array of platform keys (multi-select) OR a single string
  // (back-compat). A cleaned non-empty array is forwarded; an empty array (or a
  // falsy value) is omitted = "show all". The read model + validator accept both.
  if (Array.isArray(opts.platform)) {
    const cleaned = opts.platform.filter((p) => typeof p === 'string' && p);
    if (cleaned.length) out.platform = cleaned;
  } else if (opts.platform) {
    out.platform = String(opts.platform);
  }
  if (Number.isInteger(opts.limit) && opts.limit > 0) out.limit = Math.min(opts.limit, 500);
  if (Number.isInteger(opts.offset) && opts.offset >= 0) out.offset = opts.offset;
  if (opts.sort && VALID_SORTS.has(opts.sort)) out.sort = opts.sort;
  // Persona filter (social-only). Forwarded so the read model can scope posts;
  // null/'all' is artist total and is omitted.
  if (opts.personaId && opts.personaId !== 'all') out.personaId = opts.personaId;
  // Post-type filter (reel/video/post/image…). Forwarded; the read model matches
  // post_type case-insensitively. null/'all' omitted = no filter.
  if (opts.type && opts.type !== 'all') out.type = String(opts.type);
  // Date-range window (days). Forwarded as rangeDays; read model filters
  // published_at >= now - N days. <=0 / null omitted = no lower bound.
  if (Number.isFinite(Number(opts.range)) && Number(opts.range) > 0) out.rangeDays = Math.floor(Number(opts.range));
  // W4: as-of-date upper bound on published_at. Forwarded as asOfDate; read
  // model filters published_at <= asOfDate. null/absent = no upper bound.
  if (opts.asOfDate && typeof opts.asOfDate === 'string') out.asOfDate = opts.asOfDate;
  // W4 compare-to: start-date inclusive lower bound on published_at. Forwarded
  // as startDate; the read model uses it to fetch an exact prior window
  // [startDate, asOfDate] for the Trends compare overlay. null/absent = no
  // explicit lower bound (rangeDays still applies if set).
  if (opts.startDate && typeof opts.startDate === 'string') out.startDate = opts.startDate;
  // q: free-text search over caption/title/description. Trimmed; empty → omit.
  if (opts.q && typeof opts.q === 'string' && opts.q.trim()) out.q = opts.q.trim();
  return out;
}

function mapPost(post) {
  const meta = getPlatformMeta(post.platform);
  // @handle for the row/grid. The read model joins account_platforms.username,
  // which can be a real handle OR a profile URL (Spotify stores the full artist
  // URL; a YT Music channel URL gets pasted). cleanHandle yields a leading-@
  // handle and rejects URLs/paths/ids so we never render "@https://…" or
  // "@<url>"; when the value is URL-like, fall back to a scheme-less profile URL
  // (`?si=…` stripped). null when neither (honest blank).
  const handle = cleanHandle(post.handle) || cleanUrl(post.handle) || null;
  return {
    key: post.externalPostId ? `${post.platform}:${post.externalPostId}` : String(post.id),
    id: post.id,
    platform: post.platform,
    basePlatform: post.basePlatform || null,
    platformLabel: meta.name,
    postType: post.postType || null,
    coverUrl: post.coverUrl || null,
    handle,
    accountLabel: post.platformLabel || null,
    profileUrl: post.profileUrl || null,
    hue: meta.hue,
    caption: post.caption || 'Untitled post',
    date: post.publishedAt || null,
    url: post.url || null,
    // FR-14 (d) / SD-BSET-2: match the `views`/`engagementRate` treatment two
    // lines below — `Number(post.likes || 0)` coerced a genuinely unmeasured
    // like/comment count (null from the read model, same class of gap
    // `views` already guards against) into a fabricated real zero, which
    // then rendered as the digit "0" everywhere downstream instead of the
    // typed-absent mark. Consumer audit at this fix: chart-metrics.js reads
    // these defensively already (no change needed); today/widgets/
    // latest-posts.js and today/widgets/pinned-post.js both render likes/
    // comments through the shared null-aware number formatter, so a null
    // here now renders their typed-absent mark instead of "0" on both.
    likes: post.likes != null ? Number(post.likes) : null,
    comments: post.comments != null ? Number(post.comments) : null,
    // FIX-3: preserve null for platforms that don't report these metrics (e.g.
    // Bluesky views=null from the read model). Coercing null→0 fabricates a fake
    // real-zero that renders as "0" instead of "—".
    views: post.views != null ? Number(post.views) : null,
    engagementRate: post.engagementRate != null ? Number(post.engagementRate) : null,
    // Imported CSV release metrics — present ONLY on Spotify posts that matched an
    // imported release (most posts are unmatched → null). Passed through verbatim
    // (null preserved as null, never coerced to 0) so the Posts adapter can decide
    // whether there's matching imported data to surface. Absent on non-Spotify
    // posts; the ?? null keeps the field shape stable.
    releaseStreams: post.releaseStreams ?? null,
    releaseSaves: post.releaseSaves ?? null,
    releasePlaylistAdds: post.releasePlaylistAdds ?? null,
    releaseCapturedAt: post.releaseCapturedAt ?? null,
    // FIX-11: server-side population baseline ratio — pass through as-is.
    // null means no baseline available (< 5 posts, no view metric, etc.).
    typicalMultiple: post.typicalMultiple ?? null,
  };
}

export async function loadPostHistoryVM(accountId, opts = {}) {
  if (!accountId) return { accountId: null, total: 0, posts: [], aggregates: null };
  const clean = sanitizeOpts(opts);
  const vm = await window.api.v2.postHistory.load(accountId, clean);
  return {
    accountId,
    total: Number(vm?.total || 0),
    posts: (vm?.posts || []).map(mapPost),
    aggregates: vm?.aggregates || null,
    filters: {
      platform: clean.platform || null,
      sort: clean.sort || 'recent',
      limit: clean.limit ?? 50,
      offset: clean.offset ?? 0,
      q: clean.q || null,
    },
  };
}

// Platform-smart content classifier (the taxonomy chosen for this workspace).
// D-49: this domain logic moved here from screens/trends/adapter.js — it's post
// domain knowledge (calendar's Type filter may reuse it), not trends-specific.
// trends re-exports it for back-compat.
//
// The raw scraper `post_type` tags are inconsistent (older Instagram Reels are
// saved as 'video'; TikTok/YouTube/Facebook leave many untyped), so we classify
// by PLATFORM + tag rather than tag alone. Returns one of 'reel' | 'video' |
// 'post', or null for items that aren't social content (streaming tracks/
// releases) — those never count toward the Content metric.
//   - reel  = short vertical: Instagram Reels (incl. legacy 'video' reels),
//             ALL TikTok, YouTube Shorts, Twitch clips.
//   - video = long-form: YouTube videos (incl. untyped), Twitch VODs.
//   - post  = static: Instagram images/carousels/text, ALL Facebook.
// NB: the base-platform strip here also lowercases (the includes() checks are
// lowercase), so it deliberately does NOT use basePlatform() (which preserves
// case) — keeping the classifier byte-identical to its former trends copy.
export function classifyContent(basePlatform, postType) {
  const base = String(basePlatform || '').toLowerCase().replace(/_\d+$/, '');
  const t = String(postType || '').toLowerCase();
  // Streaming "posts" are tracks/releases, not reel/post/video content.
  if (['spotify', 'soundcloud', 'youtubemusic', 'applemusic', 'apple', 'amazon', 'pandora'].includes(base)) {
    return null;
  }
  if (base === 'tiktok') return 'reel';                         // entirely short-form
  if (base === 'instagram') {
    // image/photo/carousel/album/text → Posts; reel + legacy 'video' + untyped → Reels.
    if (['image', 'photo', 'carousel', 'album', 'text'].includes(t)) return 'post';
    return 'reel';
  }
  if (base === 'youtube') {
    if (t === 'short' || t === 'shorts') return 'reel';
    return 'video';                                             // video / long-form / untyped
  }
  if (base === 'twitch') return (t === 'clip' || t === 'clips') ? 'reel' : 'video';
  if (base === 'facebook') return 'post';
  // Fallback for any other platform: token-based.
  if (['reel', 'clip', 'clips', 'short', 'shorts'].includes(t)) return 'reel';
  if (t === 'video') return 'video';
  return 'post';
}
