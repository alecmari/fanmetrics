function recentPostCount(entry) {
  return Array.isArray(entry?.recent_posts) ? entry.recent_posts.length : 0;
}

// Followers-source quality ranks. Higher = more precise.
// graph/exact/manual are exact integers; rounded came from a DOM aria-label
// ("13K" → 13000); unknown means we never resolved a number.
//
// 3.2.0 (Gemini B.1): a newer rounded entry must not silently clobber an
// older graph/manual entry just because the new one happens to have posts.
// We let post-count break ties WITHIN the same quality band; cross-band,
// quality wins.
//
// Iteration 11 (deep audit): the TikTok scraper labels its API-derived
// `stats.followerCount` as `'exact'` ([src/scrapers/tiktok-profile.js:181]),
// not `'graph'`. Without an `exact` entry here it ranked 0 (legacy
// "unknown" fallback) and lost to a stale `rounded` entry from a
// compound TikTok platform — a silent quality regression. `exact` is an
// API-exact integer, so it belongs in the same top tier as `graph`.
//
// 3.5 (Stage 3b, og:description upgrade): Facebook never ships the exact
// Page *follower* integer to the browser — only the rounded "13K". But the
// public page's `og:description` meta tag exposes the exact *likes/fan_count*
// (e.g. 13,659), which FB rounds to that "13K". Likes ≈ followers (close,
// not identical), so `og_likes` is an exact-ish PROXY, not the true follower
// count. Tier placement is deliberate:
//   - ABOVE `rounded`  — 13,659 is far more precise than "13K" (13000).
//   - BELOW `manual`   — a human who read the true follower count from
//                        Business Suite and typed it in must not be clobbered
//                        by the likes proxy.
//   - BELOW `graph`/`exact` — those are the true follower integer; the proxy
//                        must never outrank the real thing.
// So the band is: graph/exact (4) > manual (3) > og_likes (2) > rounded (1)
// > unknown (0). The absolute numbers changed from the prior 3/2/1/0 scheme,
// but every consumer (tests, sheets-sync mirror) only relies on the relative
// ordering — re-numbering to open a slot for og_likes is safe.
const SOURCE_RANK = { graph: 4, exact: 4, manual: 3, og_likes: 2, rounded: 1, unknown: 0 };

function followersQuality(entry) {
  const src = entry && typeof entry.followers_source === 'string' ? entry.followers_source : null;
  if (src && Object.prototype.hasOwnProperty.call(SOURCE_RANK, src)) return SOURCE_RANK[src];
  // Legacy entries (pre-Bug 6.5) have no source label. Treat them as
  // 'rounded' — the dashboard already assumed that pre-fix.
  return SOURCE_RANK.rounded;
}

// ---------------------------------------------------------------------------
// Stage 1 (hardening) no-clobber helpers.
//
// choosePreferredEntry historically compared ONLY the follower-source tier, the
// recent_posts COUNT, and scraped_at — never the follower NUMBER and never post
// ENGAGEMENT. That let a "successful" but drifted scrape (followers coerced to
// 0, or posts scraped as all-zero stubs) win on a newer timestamp and overwrite
// real data. These helpers let the guards below refuse those overwrites without
// suppressing legitimate updates.
// ---------------------------------------------------------------------------

function finitePositive(v) {
  const n = typeof v === 'number'
    ? v
    : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isPositiveFollowers(entry) {
  return finitePositive(entry?.followers) !== null;
}

// Spotify is the only base whose real audience lives in a field SEPARATE from
// `followers` AND survives normalizeResult (monthly_listeners — see
// src/utils/normalize.js whitelist). Other streaming bases (YouTube Music
// subscribers, SoundCloud) store their audience in `followers`, already covered
// by isPositiveFollowers(). The followers guard consults this so it can never
// freeze a legitimate streaming update whose `followers` happens to be blank.
function positiveStreamingReach(entry) {
  return finitePositive(entry?.monthly_listeners);
}

function isPositiveStreamingReach(entry) {
  return positiveStreamingReach(entry) !== null;
}

function postEngagement(post) {
  if (!post || typeof post !== 'object') return 0;
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return n(post.likes) + n(post.comments) + n(post.views) + n(post.shares) + n(post.saves);
}

function totalEngagement(entry) {
  if (!Array.isArray(entry?.recent_posts)) return 0;
  return entry.recent_posts.reduce((sum, p) => sum + postEngagement(p), 0);
}

// Posts EXIST but every engagement metric is zero — the signature of a
// DOM/selector regression that scraped post stubs with the numbers blanked. An
// EMPTY posts array is deliberately NOT "all-zero engagement" (it is handled by
// the post-count tiebreak: 0 never beats >0 on count).
function isAllZeroEngagement(entry) {
  return recentPostCount(entry) > 0 && totalEngagement(entry) === 0;
}

function hasNonZeroEngagement(entry) {
  return recentPostCount(entry) > 0 && totalEngagement(entry) > 0;
}

// Does `incoming` bring a strictly better audience signal than `existing`?
// A higher source-quality tier, a higher positive follower count, or a higher
// positive streaming reach. Used as the escape hatch on the engagement guard so
// a genuine follower/listener gain is never suppressed just because the posts
// came back empty.
function hasStrongerReachSignal(incoming, existing) {
  if (followersQuality(incoming) > followersQuality(existing)) return true;
  const ef = finitePositive(existing?.followers);
  const inf = finitePositive(incoming?.followers);
  if (inf !== null && (ef === null || inf > ef)) return true;
  const es = positiveStreamingReach(existing);
  const is = positiveStreamingReach(incoming);
  if (is !== null && (es === null || is > es)) return true;
  return false;
}

// W2 (accuracy toggles): choosePreferredEntry accepts an optional third argument
// `{ preferExact = true }`. When `preferExact` is false, Step 3 (quality-tier
// comparison) is SKIPPED — a fresher rounded scrape may update the stored number
// even when an older exact value exists. The no-clobber guards (Steps 1 + 2)
// remain active regardless so zero-follower and all-zero-engagement regressions
// are still blocked. The provenance regression detector in detectAnomalies will
// surface the downgrade via a `provenance_regression` anomaly if scrapingAlertDrop
// is also on — giving the user the fresher number AND the honest audit trail.
//
// NOTE — same-day scope: preferExact only affects SAME-DAY merge decisions.
// On a new calendar day there is no existing same-day entry yet, so the incoming
// scrape is saved directly without any tier comparison — the preferExact flag has
// no effect in that path. Semantics are: "prefer the stored exact number over a
// fresh rounded scrape arriving on the SAME day", not "freeze exact values forever".
//
// DEFAULT = true (existing behavior, characterisation tests stay green).
function choosePreferredEntry(existing, incoming, { preferExact = true } = {}) {
  if (!existing || typeof existing !== 'object') return incoming;
  if (!incoming || typeof incoming !== 'object') return existing;

  // --- Stage 1 no-clobber guards (run BEFORE the tier/count/timestamp logic
  // so a higher-tier-but-empty incoming entry still cannot clobber real data) --
  //
  // #1 Followers: a scrape that resolved NO real audience signal — followers
  // 0/absent/unknown AND no positive streaming reach — must never overwrite a
  // stored entry that HAS a positive follower count. This blocks the drifted-
  // meta fake `0` (and a failed graph fetch's null) from destroying good data.
  //   - 0→N growth: unaffected — existing is not yet positive, so the guard is
  //     skipped and the real incoming number wins via the normal logic.
  //   - Legitimate decline to a still-positive number: unaffected — incoming is
  //     still positive.
  //   - First-ever entry: nothing to protect (the null guards above returned).
  //   - Legitimate streaming update (followers blank, monthly_listeners real):
  //     unaffected — isPositiveStreamingReach short-circuits the guard.
  if (
    isPositiveFollowers(existing) &&
    !isPositiveFollowers(incoming) &&
    !isPositiveStreamingReach(incoming)
  ) {
    return existing;
  }

  // #2 Engagement: an all-zero-engagement post array (DOM/selector regression)
  // must not overwrite a prior array that carried real engagement — UNLESS the
  // incoming entry brings a strictly better audience signal, in which case we
  // accept the update (and tolerate the empty posts) rather than suppress a
  // real follower/listener gain.
  if (
    hasNonZeroEngagement(existing) &&
    isAllZeroEngagement(incoming) &&
    !hasStrongerReachSignal(incoming, existing)
  ) {
    return existing;
  }

  // Step 3: Quality tier comparison. Skipped when preferExact === false so a
  // fresher rounded scrape can win over an older exact entry. The no-clobber
  // guards above still fire regardless of this flag.
  if (preferExact) {
    // Quality tier wins outright. We never trade an exact follower count for
    // a rounded one even if the rounded scrape happens to carry more posts.
    const existingQuality = followersQuality(existing);
    const incomingQuality = followersQuality(incoming);
    if (existingQuality > incomingQuality) return existing;
    if (incomingQuality > existingQuality) return incoming;
  }

  // Same quality tier (or tier comparison skipped) — fall back to the original
  // post-count then scraped_at tiebreaker so a tier-tied newer entry with richer
  // posts still wins, matching the pre-3.2 behavior.
  const existingPostCount = recentPostCount(existing);
  const incomingPostCount = recentPostCount(incoming);
  const existingScrapedAt = typeof existing.scraped_at === 'string' ? existing.scraped_at : '';
  const incomingScrapedAt = typeof incoming.scraped_at === 'string' ? incoming.scraped_at : '';

  if (existingPostCount > incomingPostCount) return existing;
  if (existingPostCount === incomingPostCount && existingScrapedAt && incomingScrapedAt && existingScrapedAt >= incomingScrapedAt) {
    return existing;
  }

  return incoming;
}

module.exports = {
  recentPostCount,
  choosePreferredEntry,
  followersQuality,
  SOURCE_RANK,
  // Stage 1 no-clobber helpers (exported for targeted unit tests).
  isPositiveFollowers,
  isPositiveStreamingReach,
  totalEngagement,
  isAllZeroEngagement,
  hasNonZeroEngagement,
  hasStrongerReachSignal,
};
