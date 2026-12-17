const log = require('./logger');

/**
 * Parse a metric value that may be a compact human-readable string (e.g. "12.3K", "1,234", "4.1M").
 * Returns an integer, or `null` for null/undefined/empty/non-finite/negative input.
 *
 * Rationale: using `null` (not `0`) lets downstream code distinguish
 * "the scraper couldn't find this field" from "the scraper found zero".
 * Call sites that need a defaulted number should coalesce with `?? 0`.
 */
function parseMetric(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const rounded = Math.round(value);
    return rounded < 0 ? null : rounded;
  }
  const s = String(value).trim();
  // Reject scientific notation garbage and other non-human-readable formats
  // that slipped through (e.g. "1e9K" from malformed API responses).
  // Allows: optional minus, digit groups separated by commas (e.g. "1,234,567"),
  // optional decimal part with period or comma, optional SI multiplier.
  if (!/^-?\d{1,3}(?:,\d{3})*(?:\.\d+)?\s*[kKmMbBtT]?$|^-?\d+(?:\.\d+)?\s*[kKmMbBtT]?$/.test(s.trim())) return null;
  const sNoCommas = s.replace(/,/g, ''); // strip commas
  const lower = sNoCommas.toLowerCase();
  let n;
  let multiplier = 1;
  if (lower.endsWith('b')) { n = parseFloat(lower); multiplier = 1_000_000_000; }
  else if (lower.endsWith('t')) { n = parseFloat(lower); multiplier = 1_000_000_000_000; }
  else if (lower.endsWith('m')) { n = parseFloat(lower); multiplier = 1_000_000; }
  else if (lower.endsWith('k')) { n = parseFloat(lower); multiplier = 1_000; }
  else { n = parseFloat(sNoCommas); }
  if (!Number.isFinite(n)) return null;
  const result = Math.round(n * multiplier);
  if (!Number.isFinite(result)) return null;
  return result < 0 ? null : result;
}

// Null-preserving integer coercion: returns parseMetric()'s result, which is
// null for null/undefined/empty/NaN/negative input and an integer otherwise.
// HARD-018: per-post metric fields keep null (so absent metrics render "—" not
// a fabricated "0"). Call sites that need a numeric default coalesce with `?? 0`.
function safeInt(val) {
  return parseMetric(val);
}

function safeFloat(val, decimals) {
  const n = parseFloat(val);
  if (!Number.isFinite(n)) return 0;
  return decimals !== undefined ? parseFloat(n.toFixed(decimals)) : n;
}

function safeStr(val) {
  return val == null ? '' : String(val);
}

function normalizeWarnings(rawWarnings) {
  if (!Array.isArray(rawWarnings)) return [];
  return rawWarnings
    .filter(warning => warning && typeof warning === 'object')
    .map(warning => {
      const normalized = {};
      if (warning.code != null) normalized.code = safeStr(warning.code);
      if (warning.message != null) normalized.message = safeStr(warning.message);
      if (warning.step != null) normalized.step = safeStr(warning.step);
      if (warning.logged_at != null) normalized.logged_at = safeStr(warning.logged_at);
      return normalized;
    })
    .filter(warning => Object.keys(warning).length > 0);
}

function normalizeScrapeMeta(rawMeta) {
  if (!rawMeta || typeof rawMeta !== 'object') return null;

  const steps = Array.isArray(rawMeta.steps)
    ? rawMeta.steps
      .filter(step => step && typeof step === 'object')
      .map(step => ({
        name: safeStr(step.name),
        status: safeStr(step.status),
        duration_ms: safeInt(step.duration_ms) ?? 0,
        ...(step.error != null ? { error: safeStr(step.error) } : {}),
      }))
    : [];

  return {
    ...(rawMeta.scraper_family != null ? { scraper_family: safeStr(rawMeta.scraper_family) } : {}),
    ...(rawMeta.platform != null ? { platform: safeStr(rawMeta.platform) } : {}),
    ...(rawMeta.target != null ? { target: safeStr(rawMeta.target) } : {}),
    ...(rawMeta.started_at != null ? { started_at: safeStr(rawMeta.started_at) } : {}),
    ...(rawMeta.completed_at != null ? { completed_at: safeStr(rawMeta.completed_at) } : {}),
    ...(rawMeta.warning_count != null ? { warning_count: safeInt(rawMeta.warning_count) ?? 0 } : {}),
    ...(steps.length > 0 ? { steps } : {}),
  };
}

function normalizeResult(platform, rawResult) {
  if (!rawResult || typeof rawResult !== 'object') {
    return { followers: 0, recent_posts: [], avg_likes_recent: 0, avg_comments_recent: 0, avg_views_recent: 0, engagement_rate: 0, warnings: [] };
  }
  const followers = safeInt(rawResult.followers) ?? 0;
  const posts = Array.isArray(rawResult.recent_posts) ? rawResult.recent_posts : [];
  const warnings = normalizeWarnings(rawResult.warnings);
  const scrapeMeta = normalizeScrapeMeta(rawResult.scrape_meta);

  // Normalize each post — coerce all numeric fields. Filter out null /
  // undefined / id-less entries BEFORE the map so a malformed scraper response
  // (e.g. `[null, {id:"x"}, {}]` from a partial API 429) cannot corrupt the
  // archive with rows that blow up on downstream `.id` / `.url` reads.
  const normalizedPosts = posts
    .filter(p => p && typeof p === 'object' && p.id != null && String(p.id).trim() !== '')
    .map(p => ({
      id: safeStr(p.id),
      caption: safeStr(p.caption || p.title).substring(0, 500),
      title: safeStr(p.title || p.caption).substring(0, 200),
      date: safeStr(p.date),
      likes: safeInt(p.likes),
      comments: safeInt(p.comments),
      views: safeInt(p.views),
      shares: safeInt(p.shares),
      saves: safeInt(p.saves),
      url: safeStr(p.url),
      top_comments: Array.isArray(p.top_comments) ? p.top_comments : [],
      ...(p.type ? { type: p.type } : {}),
      ...(p.duration ? { duration: p.duration } : {}),
      // HARD-053: preserve Bluesky's quote_count when the scraper provides it.
      // Opt-in (only kept when present) and null-preserving — never fabricated
      // for platforms that don't emit it.
      ...(p.quote_count != null ? { quote_count: safeInt(p.quote_count) } : {}),
      // Cover/thumbnail image URL for the post preview. Whitelisted here so it
      // survives into the stored payload_json. Optional — only kept when the
      // scraper provided a real http(s) URL; absent otherwise.
      ...(typeof p.cover === 'string' && /^https?:\/\//i.test(p.cover.trim())
        ? { cover: p.cover.trim() }
        : {}),
      // B6 addendum: per-post engagement provenance. facebook.js stamps
      // 'graph' on Graph-overlaid posts and tiktok.js stamps 'api' on Display
      // API posts (see tiktok.js's _mapVideo comment for the full rationale).
      // Informational-only, non-ranked — never fabricated for DOM-scraped/
      // unmatched posts, which intentionally carry no engagement_source.
      ...(p.engagement_source != null ? { engagement_source: safeStr(p.engagement_source) } : {}),
      // B6 addendum (D4): exact reaction-type breakdown (like/love/haha/wow/
      // sad/angry) that facebook.js's Graph overlay attaches per-post. Only
      // kept when the scraper provided a non-empty object — never fabricated.
      ...(p.reactions && typeof p.reactions === 'object' && Object.keys(p.reactions).length > 0
        ? { reactions: p.reactions }
        : {}),
    }))
    .filter(p => p.id); // belt-and-suspenders: safeStr may return '' for exotic ids

  const postCount = normalizedPosts.length;
  const avgLikes = postCount > 0 ? safeFloat(normalizedPosts.reduce((s, p) => s + (p.likes ?? 0), 0) / postCount, 1) : 0;
  const avgComments = postCount > 0 ? safeFloat(normalizedPosts.reduce((s, p) => s + (p.comments ?? 0), 0) / postCount, 1) : 0;
  const avgViews = postCount > 0 ? safeFloat(normalizedPosts.reduce((s, p) => s + (p.views ?? 0), 0) / postCount, 1) : 0;

  // Platform-specific engagement formula.
  //
  // Iteration 9 (deep audit, Category 3 — Section 7.7 canonical decision):
  // for social platforms, canonical = (avg likes + avg comments) / followers
  // * 100. This matches the team's manual "Social Media Report 2.0"
  // workflow, which is the source-of-truth the team has read from for
  // years. Previously the app emitted likes-only (likes/followers*100),
  // diverging silently from the manual report and producing dashboard +
  // CSV numbers that disagreed with the spreadsheet. Switching to the
  // manual formula resolves Section 7.7 of GEMINI_BUG_REPORT.md.
  // Historical snapshots persist their previously-stored value; new
  // snapshots will reflect the canonical formula going forward.
  //
  // Streaming platforms (Spotify, SoundCloud) keep likes/plays as a
  // proxy because they have no per-post "comments" channel that maps to
  // the social engagement model.
  let engagementRate;
  if (platform === 'spotify' || platform === 'soundcloud') {
    engagementRate = avgViews > 0 ? safeFloat((avgLikes / Math.max(avgViews, 1)) * 100, 2) : 0;
  } else {
    engagementRate = followers > 0 ? safeFloat(((avgLikes + avgComments) / followers) * 100, 2) : 0;
  }

  // Clamp to [0, 100] — malformed follower counts can produce absurd values
  if (typeof engagementRate === 'number') {
    const clamped = Math.min(100, Math.max(0, engagementRate));
    if (clamped !== engagementRate) {
      log.warn(`[normalize] engagementRate clamped from ${engagementRate} to ${clamped}`);
      engagementRate = clamped;
    }
  }

  return {
    platform: safeStr(rawResult.platform) || platform,
    followers,
    following: safeInt(rawResult.following) ?? 0,
    total_posts: safeInt(rawResult.total_posts) ?? 0,
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    engagement_rate: engagementRate,
    recent_posts_sampled: postCount,
    profile_url: safeStr(rawResult.profile_url),
    recent_posts: normalizedPosts,
    // Preserve platform-specific fields when present
    ...(rawResult.monthly_listeners != null ? { monthly_listeners: safeInt(rawResult.monthly_listeners) ?? 0 } : {}),
    ...(rawResult.biography ? { biography: safeStr(rawResult.biography) } : {}),
    ...(rawResult.image_url ? { image_url: safeStr(rawResult.image_url) } : {}),
    // Profile avatar (account picture). Whitelisted so it survives into the
    // stored payload_json; the dashboard read model surfaces it per card and
    // the renderer warms it through the media:cover proxy. Only kept when the
    // scraper provided a real http(s) URL.
    ...(typeof rawResult.avatar === 'string' && /^https?:\/\//i.test(rawResult.avatar.trim())
      ? { avatar: rawResult.avatar.trim() }
      : {}),
    // A4 (3.5): the scraped display name/handle (e.g. Spotify artist.name) and
    // platform id. normalizeResult drops anything not explicitly whitelisted,
    // so the scrapers-tab row label + the account_platforms.username backfill
    // both depend on these surviving here.
    ...(rawResult.username ? { username: safeStr(rawResult.username) } : {}),
    ...(rawResult.artist_id ? { artist_id: safeStr(rawResult.artist_id) } : {}),
    // Provenance for the headline `followers` integer. Set by platform
    // scrapers when they can distinguish an exact API value from a rounded
    // display value (e.g. TikTok's `followerCount` vs `fans`, Facebook's
    // Graph API vs DOM aria-label parse). The dashboard reads this to mark
    // the card as rounded and to keep the un-rounded displayed string
    // alongside the integer.
    ...(rawResult.followers_source ? { followers_source: safeStr(rawResult.followers_source) } : {}),
    // B6 addendum: WHICH transport produced followers_source (e.g.
    // 'tiktok_display_api' | 'tiktok_playwright' — see tiktok.js). Rides
    // alongside followers_source purely as informational provenance, never a
    // SOURCE_RANK member and never fabricated when absent.
    ...(rawResult.followers_source_detail ? { followers_source_detail: safeStr(rawResult.followers_source_detail) } : {}),
    ...(rawResult.followers_displayed != null ? { followers_displayed: safeInt(rawResult.followers_displayed) ?? 0 } : {}),
    // Facebook Graph token-invalid marker. Preserved so the dashboard can render
    // the "Graph token invalid" follower pill; dropping it here hid that state.
    ...(rawResult.followers_graph_error ? { followers_graph_error: safeStr(rawResult.followers_graph_error) } : {}),
    // Twitch live-stream fields. `viewers` is the current concurrent viewer
    // count (only meaningful while live; null/absent otherwise) and `is_live`
    // is the boolean live flag. Whitelisted so they survive into payload_json
    // for the dashboard's live badge + viewer pill. Only kept when provided.
    ...(rawResult.viewers != null ? { viewers: safeInt(rawResult.viewers) ?? 0 } : {}),
    ...(typeof rawResult.is_live === 'boolean' ? { is_live: rawResult.is_live } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(scrapeMeta ? { scrape_meta: scrapeMeta } : {}),
  };
}

module.exports = normalizeResult;
module.exports.parseMetric = parseMetric;
