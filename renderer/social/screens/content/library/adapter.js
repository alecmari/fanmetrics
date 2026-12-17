// screens/content/library/adapter.js — composes the Posts/Library pill
// view-model.
//
// S6-C5 (THE SWAP, docs/v5-redesign/S6-CONTENT-DECISIONS.md): relocated
// verbatim from the former screens/posts/adapter.js (git mv, history
// preserved) — the standalone Posts route is retired; this is now reachable
// ONLY as Content's Library pill (screens/content/index.js). Zero logic
// changes beyond the relative-import depth and this header.
//
// Per-screen adapter for the 3.5 rewire (mirrors screens/trends/adapter.js and
// screens/content/post/adapter.js). It adds NO backend: it composes the mockup
// `posts` shape (see docs/redesign-reference/3.5-wireframe/views/posts.js +
// data/mock.js → the `posts` export) purely from the EXISTING read path:
//   - loadPostHistoryVM (adapters/post-history-adapter.js) — persona-scoped,
//     platform/type/sort/range filtered. It NOW exposes @handle, accountLabel,
//     profileUrl per post and supports the 'topEngagement' sort.
//
// Persona-scope invariant (REWIRE-ARCHITECTURE rule 6): personaId threads into
// the posts read (social). Posts is NEVER discography.
//
// Honest-data posture (D1/D5/D6): every post rendered comes from a real read
// model. The summary cards (Posts / Total views / Avg engagement / Top post)
// are recomputed from the SAME loaded list the rows render from, so they always
// reflect the live filters (no separate "totals" backend). Per-post cover
// artwork is NOT in the read model yet (D4 acknowledges this) so the row/grid
// covers fall back to an honest initials tile — never a faked image.
//
// The view stays a pure HTML string: this module shapes the list + summary so
// the view does no math.
import { loadPostHistoryVM } from '../../../adapters/post-history-adapter.js';
import { formatCompactNumber, formatFullNumber, formatPostNumber, formatDateLabel, getPlatformMeta } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
// S6-C2 (cohorts view mode): platformColor is a chart-geometry-adjacent brand
// helper, not a view-only concern — mirrors screens/content/post/adapter.js's
// own precedent (`niceAxis` from components/charts.js) for a SCREEN-owned
// adapter (screens/content/library/adapter.js, not the shared adapters/**
// tree) reaching into components/ for this kind of helper.
import { platformColor } from '../../../components/platform.js';

// ── vs-typical context (FIX-11) ──────────────────────────────────────────────
// typicalMultiple is now computed SERVER-SIDE in post-history-read-model.js over
// the full 90-day population, not the current page. The renderer reads
// post.typicalMultiple (a raw ratio number) and formats it here as "×N.N".
//
// vsTypicalLabel formats a pre-computed typicalMultiple from the read model.
// Thresholds for badge tone: accent ≥2×, muted ≤0.5×, omit when null.
function vsTypicalLabel(p) {
  const mult = p.typicalMultiple;
  if (mult == null || !Number.isFinite(mult)) return null;
  return `×${mult.toFixed(1)}`;
}

// S6-C2: the badge's own comment above already documented these thresholds
// (accent >=2x, muted <=0.5x) but nothing consumed them as a rendered TONE —
// the badge always painted the same neutral muted pill regardless of value
// (styles/20-posts.css's .vs-typical-badge has no tone modifier). This is
// the "engagement-vs-typical tone" the brief asks for: 'pos' at/above 2x
// (a real standout — the fun-bar "so what"), 'neg' at/below 0.5x (a real
// underperform), '' (neutral) in between. Mirrors the existing deltaTone
// 3-state convention used elsewhere (chart-grids.js's DISP-5 comment: an
// absent/neutral tone renders bare, never fabricated green/red).
function vsTypicalTone(p) {
  const mult = p.typicalMultiple;
  if (mult == null || !Number.isFinite(mult)) return '';
  if (mult >= 2) return 'pos';
  if (mult <= 0.5) return 'neg';
  return '';
}

// Platform chips. value = the base-platform key the read model filters on; null
// = "All" (no filter). The chips FILTER the list (real — the read model matches
// platform server-side). Order matches the mockup.
export const PLATFORMS = [
  { key: null, label: 'All' },
  { key: 'tiktok', label: 'TikTok' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'facebook', label: 'Facebook' },
  { key: 'youtube', label: 'YouTube' },
  // Twitch VODs (post_type 'video') + clips (post_type 'clip') are scraped into
  // posts; the read model filters base_platform 'twitch' and maps those types
  // into the Videos/Reels categories, so this chip surfaces them like any other.
  { key: 'twitch', label: 'Twitch' },
];

// Type chips. value = the CATEGORY token the read model maps to the set of
// concrete post_type values scrapers store (E2 — TYPE_CATEGORY_TOKENS in
// post-history-read-model.js). null = "All". These are broad buckets, not exact
// post_type strings:
//   "Reels"  → ALL short-form video: IG Reels + TikTok + YouTube Shorts
//              (concrete tokens reel/clip/short/shorts).
//   "Posts"  → static content (post/image/carousel/text/untyped).
//   "Videos" → every video that is not short-form (concrete tokens 'video'
//              and YouTube's 'long'). 'video' is stored by YouTube, Instagram,
//              Facebook and Twitch alike, so this is NOT a YouTube-only bucket
//              (2026-09-24 optimize-16 — the old "long-form YouTube only" note
//              did not match the data).
// Labels are plural to read as categories. Order matches the mockup.
export const TYPES = [
  { key: null, label: 'All' },
  { key: 'reel', label: 'Reels' },
  { key: 'post', label: 'Posts' },
  { key: 'video', label: 'Videos' },
];

// Sort dropdown. value = the sort key the read model honors (VALID_SORTS in the
// post-history adapter). FOUR options incl. Top engagement (D4 — the backend now
// supports 'topEngagement'). Labels match the mockup's postSortOptions.
export const SORTS = [
  { value: 'mostViews', label: 'Top views' },
  { value: 'recent', label: 'Most recent' },
  { value: 'mostLikes', label: 'Most likes' },
  { value: 'topEngagement', label: 'Top engagement' },
];

// Date-range dropdown. value = rangeDays the read model windows on; 365 =
// "This year". Labels match the mockup's postRangeOptions.
// value 0 = "All time" — the read model treats rangeDays<=0 as no date filter,
// so every stored post for the persona/platform shows (up to the read limit).
// `short`: the compact pill label used in the Content filter bar (mirrors
// Explore's own {7:'7d',…,0:'All'} range-pill option set). The full `label`
// stays for the legacy <select> (still emitted in the header actions rail, see
// view.js). Both drive the SAME posts-set-range handler + rangeDays read path,
// so pills and select stay in perfect sync.
export const RANGES = [
  { value: 0, label: 'All time', short: 'All' },
  { value: 7, label: 'Last 7 days', short: '7d' },
  { value: 28, label: 'Last 28 days', short: '28d' },
  { value: 90, label: 'Last 90 days', short: '90d' },
  { value: 365, label: 'This year', short: '1y' },
];

// View-mode segmented toggle (D4, extended S6-C2/D2). 'list' = the table;
// 'grid' = the .posts-grid / .post-card layout; 'cohorts' = the small-
// multiples engagement-trajectory grid (loadCohortsVM below) — a REAL third
// mode backed by S6-C1's cohort-trajectories read model, not a stub.
export const VIEW_MODES = ['list', 'grid', 'cohorts'];

// Default filter shape (parity with state.postsFilter in app.js). Kept here so
// the screen + handlers can normalize a partial/legacy filter.
// Default to "All time" so every scraped post is visible immediately (a 28-day
// default was hiding most of the ~20 scraped posts behind the date window). The
// user can narrow with the range dropdown.
// platform is now MULTI-SELECT: an ARRAY of platform keys. EMPTY ARRAY = "show
// all" (no filter emitted), which preserves the original all-or-one default
// behavior. The {key:null,label:'All'} chip clears the selection back to [].
// q: free-text search; null = no filter.
export const DEFAULT_FILTER = {
  platform: [], type: null, sort: 'recent', range: 0, q: null,
};

// Page size for the "Load more" pagination. 50 rows per page keeps the initial
// load fast and each "Load more" fetch snappy.
export const PAGE_SIZE = 50;

const VALID_SORT_KEYS = new Set(SORTS.map((s) => s.value));
const VALID_RANGE_VALUES = new Set(RANGES.map((r) => r.value));

// Engagement-rate label for a post. The read model stores engagementRate as a
// number (percentage points, e.g. 14.2). One decimal.
//
// A DASH BESIDE THREE ZEROS HAS TO EXPLAIN ITSELF (QA fix, PX-edge-17).
//
// The row read "VIEWS 0 · LIKES 0 · COMMENTS 0 · ENGAGEMENT —", which invites
// exactly one question the table refused to answer: three columns measured a
// zero, so why couldn't the fourth? Two separate faults were tangled here:
//
//   1. `v <= 0` swallowed a GENUINE zero. A post with real views and no
//      interactions has a measured engagement rate of 0.0% — a fact — and it
//      was being hidden behind the same dash used for "not captured".
//   2. With views = 0 the rate is 0/0. There is no rate to print, and the dash
//      is right — but it must say so. That is the difference between an Honest
//      Gap and a blank.
//
// So: a real rate (including 0.0%) always prints; the dash survives only where
// the rate genuinely cannot exist, and `engagementGapReason` gives it the
// sentence the row was missing.
function engagementLabel(rate, views) {
  const viewsNum = views == null ? null : Number(views);
  if (viewsNum === 0) return '—'; // no denominator — the rate is undefined, not zero
  const v = Number(rate);
  if (!Number.isFinite(v) || v < 0) return '—';
  return `${v.toFixed(1)}%`;
}

// Why a row's engagement cell is a dash. null when the cell holds a real rate.
function engagementGapReason(rate, views) {
  const viewsNum = views == null ? null : Number(views);
  if (viewsNum === 0) return 'No views recorded — an engagement rate needs views to divide by';
  const v = Number(rate);
  if (Number.isFinite(v) && v >= 0) return null;
  if (viewsNum == null) return "This platform doesn't report views, so no rate can be computed";
  return 'No engagement rate captured for this post yet';
}
// Test hooks — the "measured zero vs. no denominator" split is the whole point
// of PX-edge-17 and is pinned at this layer. Not used by the app.
export { engagementLabel as _engagementLabelForTest, engagementGapReason as _engagementGapReasonForTest };

// Build a compact scope suffix for the summary cards header, shown when any
// filter is active so the user understands which subset the cards reflect.
// Returns a string like "· Facebook, YouTube, Twitch" for a platform filter,
// "· Reels" for a type filter, "· filtered" for multiple active filters —
// or '' when no filter is active (the default all-content state).
function buildScopeSuffix(filter) {
  if (!filter) return '';
  const parts = [];
  const selectedPlatforms = Array.isArray(filter.platform) ? filter.platform : [];
  if (selectedPlatforms.length > 0) {
    // Map platform keys to display labels using the PLATFORMS list.
    const labelMap = Object.fromEntries(PLATFORMS.filter((p) => p.key).map((p) => [p.key, p.label]));
    const names = selectedPlatforms.map((k) => labelMap[k] || k);
    parts.push(names.join(', '));
  }
  const activeType = filter.type || null;
  if (activeType) {
    const typeMap = Object.fromEntries(TYPES.filter((t) => t.key).map((t) => [t.key, t.label]));
    parts.push(typeMap[activeType] || activeType);
  }
  if (parts.length === 0) return '';
  // If both platform and type are active, collapse to '· filtered' to avoid
  // a very long suffix on the card labels.
  if (parts.length > 1) return '· filtered';
  return `· ${parts[0]}`;
}

// Build the four summary cards. When SQL aggregates are available (item 1b)
// they are used directly so the cards reflect the FULL filter population, not
// just the visible page. Falls back to computing from the list when aggregates
// are absent (back-compat for callers that don't pass them).
// POST-01: Top post (by views) now comes from aggregates.topPost — a dedicated
// population-wide SQL aggregate in the read model (MAX views over the full
// filtered population, honoring the same platform/type/persona filters as the
// list) — NOT a reduction over the loaded page. A page-scoped reduce used to
// silently disagree with the true population top whenever the real top post
// wasn't on the currently-loaded page (e.g. sorted "Most recent", or a
// "Load more" not yet reached). Falls back to the old page-reduce only when the
// caller doesn't supply aggregates at all (back-compat for legacy callers).
function buildSummary(posts, total, filter, aggregates) {
  const list = Array.isArray(posts) ? posts : [];
  const scopeSuffix = buildScopeSuffix(filter);

  let totalViews, avgEng;
  if (aggregates) {
    // SQL aggregates: honest population-level totals independent of sort/page.
    totalViews = Number(aggregates.totalViews || 0);
    // W6-FIX B-8: `avgEngagement == null` used to fall to `0` — a MISSING
    // average (no post in the population reports a rate) rendered identically
    // to a genuine population average of exactly 0.0%. `null` here, not `0`,
    // so the render check below (`avgEng != null`) can tell them apart.
    avgEng = aggregates.avgEngagement != null ? Number(aggregates.avgEngagement) : null;
  } else {
    // Fallback: derive from loaded list (may under-count when paged).
    totalViews = list.reduce((s, p) => s + (p.views != null ? (Number(p.views) || 0) : 0), 0);
    // PX-indie-23 (second half, unfiled) — this filter was `v > 0`, which drops a
    // GENUINE MEASURED 0.0% engagement from the mean. NULL ≠ 0 cuts both ways:
    // an unreported rate must be excluded, an observed zero must be counted. The
    // `> 0` test conflated them and biased the average upward by exactly the
    // posts that performed worst. Same rule the wave established one click away,
    // on the post dossier: a dash only when the rate cannot exist.
    const engVals = list.map((p) => Number(p.engagementRate)).filter((v) => Number.isFinite(v));
    // W6-FIX B-8: same fix as the aggregates branch — no reporting post means
    // the average is UNKNOWN, not zero. `null`, never `0`.
    avgEng = engVals.length ? engVals.reduce((a, b) => a + b, 0) / engVals.length : null;
  }

  // Top post by views: prefer the population-wide SQL aggregate (aggregates.topPost)
  // so the card always reflects the TRUE top across every filtered post, not just
  // the loaded page. The read model already returns { id, caption, views } (or
  // null when the filtered population has no view-reporting post). Fall back to
  // reducing over the loaded list only when the caller didn't pass aggregates at
  // all (legacy back-compat path — see the function comment above).
  const top = aggregates
    ? (aggregates.topPost ? { views: aggregates.topPost.views, caption: aggregates.topPost.caption } : null)
    : list.reduce((m, p) => {
        const v = p.views != null ? (Number(p.views) || 0) : -1;
        const mv = m ? (m.views != null ? (Number(m.views) || 0) : -1) : -1;
        return v > mv ? p : m;
      }, null);

  const postCount = aggregates ? Number(aggregates.count || 0) : (total != null ? total : list.length);

  // CALPOST-3: honest "—" for Total views when the filtered population has no
  // VIEW-REPORTING posts (e.g. a Facebook-only or Bluesky-only filter — those
  // platforms never produce a per-post view count, so the read model nulls every
  // post's `views`). A bare formatCompactNumber(0) renders "0", which falsely
  // implies a measured zero. We mirror per-post + Avg-engagement honesty: a post
  // is view-reporting only when its `views` is non-null. When the aggregate
  // population sums to 0 views AND no loaded post reports views, the metric is
  // not-applicable, not zero → render "—". A population that genuinely measured
  // 0 views (posts with views === 0, a real zero) still has view-reporting posts,
  // so it keeps the honest "0".
  const anyViewReporting = list.some((p) => p.views != null);
  const totalViewsLabel = (totalViews === 0 && !anyViewReporting)
    ? '—'
    : (formatCompactNumber(totalViews) ?? '—');

  // When a finite range window is active (not All-time), totalViews is the
  // period gain — label and sub reflect this so the card is not misleading.
  const isWindowGain = filter && Number(filter.range) > 0;
  const rangeInfo = isWindowGain && RANGES.find((r) => r.value === Number(filter.range));
  const rangeSub = rangeInfo ? rangeInfo.label.toLowerCase() : (isWindowGain ? `last ${filter.range} days` : null);
  const viewsCardLabel = isWindowGain
    ? (scopeSuffix ? `Views gained ${scopeSuffix}` : 'Views gained')
    : (scopeSuffix ? `Total views ${scopeSuffix}` : 'Total views');

  // PX-indie-23 — THE PARTIAL CASE. This file has extensive honesty machinery for
  // the WHOLLY-inapplicable case (`totalViewsLabel` above renders an em dash
  // rather than a false "0" when no post reports views at all) and had none for
  // the partial one, which is the more common. On the indie set the section note
  // read "Showing 3 of 3 posts" while row 2 reported an em dash for both VIEWS and
  // ENGAGEMENT, and the tiles printed "Total views 4.8K" (the sum of the other
  // two) and "Avg engagement 4.7%" (the mean of the other two) with no qualifier
  // anywhere. The numbers were right; the denominator was invisible.
  //
  // The `sub` slot already exists on these cards (the range label uses it), so
  // the denominator goes there. Two conditions, both required:
  //   · the loaded list must BE the whole filtered population (`list.length ===
  //     postCount`) — a page of a larger set cannot state a population
  //     denominator, so it says nothing rather than something wrong;
  //   · some post must actually be missing the metric — when every post reports,
  //     there is nothing to disclose and the slot stays empty.
  const listIsWholePopulation = list.length > 0 && list.length === postCount;
  function reportingSub(reportingCount, existingSub) {
    if (!listIsWholePopulation || reportingCount >= postCount) return existingSub;
    const basis = `based on ${formatFullNumber(reportingCount)} of ${formatFullNumber(postCount)} posts`;
    return existingSub ? `${existingSub} · ${basis}` : basis;
  }
  const viewsReporting = list.filter((p) => p.views != null).length;
  const engReporting = list.filter((p) => Number.isFinite(Number(p.engagementRate))).length;

  return [
    // R2-01 thousands separators: the Posts count is a raw integer from the read
    // model — render it with grouping ("1,077") via formatFullNumber, never a bare
    // String() ("1077").
    { label: scopeSuffix ? `Posts ${scopeSuffix}` : 'Posts', value: formatFullNumber(postCount) },
    { label: viewsCardLabel, value: totalViewsLabel, sub: reportingSub(viewsReporting, isWindowGain ? rangeSub : undefined) },
    {
      label: scopeSuffix ? `Avg engagement ${scopeSuffix}` : 'Avg engagement',
      // W6-FIX B-8: `avgEng != null`, not truthiness — `avgEng === 0` is a real
      // measured 0.0% population average and must render as "0.0%", the same
      // as any other real value. `reason` (plain text; the view wraps it, this
      // adapter never emits HTML) travels ONLY on the missing-average branch,
      // so a real 0.0% carries no dash-shaped reason at all.
      value: avgEng != null ? `${avgEng.toFixed(1)}%` : '—',
      reason: avgEng != null ? null : 'no post in this window reports an engagement rate',
      sub: reportingSub(engReporting, undefined),
    },
    {
      label: 'Top post',
      value: top ? top.caption : '—',
      sub: (top && top.views != null) ? `${formatCompactNumber(top.views) ?? '—'} views` : '',
      isTop: true,
    },
  ];
}

// Shape one post into a row/grid item. Adds the display-ready labels the mockup
// row needs: platform name, 'Type · Date' meta, view/like/comment/engagement
// strings. @handle + profileUrl pass through from the read model (honest blank
// when the read model has neither).
// Map a stored post_type to the broad display category shown on the row, using
// the same buckets the Type filter chips offer (reel / video / post). Mirrors
// TYPE_CATEGORY_TOKENS in post-history-read-model.js so the visible label always
// agrees with which chip the post matches. Untyped/static content → "Post".
// P6-D: streaming-catalog base platforms (old Apify-era Spotify/YouTube Music
// catalog-track rows in `posts`; post_type NULL, streams stored as 'views').
// loadPostHistory (post-history-read-model.js's STREAMING_CATALOG_BASE_
// PLATFORMS exclusion) structurally excludes these from every Library list/
// grid read, so this branch is defensive parity with the post/adapter.js twin
// (post-detail's per-id read does NOT exclude them, so the label must agree
// wherever a catalog row could ever render) — never a reachable filter state
// here, just an honest label if the exclusion is ever relaxed.
const CATALOG_BASE_PLATFORMS = new Set(['spotify', 'youtubemusic']);

function postTypeLabel(postType, basePlatform) {
  const t = String(postType || '').toLowerCase();
  // Short-form video — IG Reels, TikTok, YouTube Shorts — all read as "Reel" so
  // the per-row badge agrees with the "Reels" chip (which now buckets all
  // short-form content via TYPE_CATEGORY_TOKENS).
  if (t === 'reel' || t === 'clip' || t === 'clips' || t === 'short' || t === 'shorts') return 'Reel';
  if (t === 'video' || t === 'long') return 'Video';
  if (t === 'song' || t === 'track') return 'Track';
  // Older posts were stored with a blank type. Base-aware fallback: TikTok is
  // all short-form → "Reel"; YouTube defaults to long-form "Video"; a
  // streaming-catalog base → "Track". A re-scrape now tags these explicitly
  // ('short' for TikTok/Shorts, 'video' for long-form).
  const base = String(basePlatform || '').toLowerCase();
  if (!t && base === 'tiktok') return 'Reel';
  if (!t && base === 'youtube') return 'Video';
  if (!t && CATALOG_BASE_PLATFORMS.has(base)) return 'Track';
  return 'Post';
}

// Shape the imported CSV release metrics into a display-ready group, or null when
// there's no matching imported data. The read model only enriches Spotify posts,
// and a non-matching Spotify post (the common case) has releaseStreams === null —
// we gate on that so the row/detail show NOTHING extra unless real imported data
// exists (no "—" clutter for the unmatched majority). All shaping (null handling,
// number/date formatting) lives here; the view renders the strings 1:1.
//   streams/saves/playlistAdds: formatPostNumber (full commas under 10K, compact
//     above — same treatment scraped engagement uses on post-facing surfaces).
//   capturedLabel: "Imported May 8, 2026" caption (null capturedAt → no date suffix).
function shapeImported(p) {
  const base = String(p.basePlatform || p.platform || '').toLowerCase();
  if (base !== 'spotify') return null;
  if (p.releaseStreams == null) return null; // no matching imported release
  const playlist = p.releasePlaylistAdds;
  return {
    streamsLabel: formatPostNumber(p.releaseStreams) ?? '—',
    savesLabel: p.releaseSaves == null ? null : formatPostNumber(p.releaseSaves),
    playlistAddsLabel: playlist == null ? null : formatPostNumber(playlist),
    capturedLabel: p.releaseCapturedAt ? `Imported ${formatDateLabel(p.releaseCapturedAt)}` : 'Imported',
  };
}

// shapePost: shapes a raw post-history row into the display VM. vsTypical is
// derived from the server-attached typicalMultiple (FIX-11: population baseline,
// not page-limited). medians parameter removed — no longer needed.
function shapePost(p) {
  const meta = getPlatformMeta(p.platform);
  // Preserve null metrics — null means the platform doesn't report that metric
  // (e.g. Bluesky views=null, Facebook views=null). The view renders '—' for
  // null values. '0' means a real (but zero) measurement and renders as '0'.
  // Do NOT coerce null to 0 here; coercing would fabricate a fake real-zero.
  const nullableNum = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    id: p.id,
    key: p.key,
    platform: p.platform,
    basePlatform: p.basePlatform || null,
    platformLabel: p.platformLabel || meta.name,
    postType: p.postType || null,
    typeLabel: postTypeLabel(p.postType, p.basePlatform),
    coverUrl: p.coverUrl || null,
    handle: p.handle || null,
    accountLabel: p.accountLabel || null,
    profileUrl: p.profileUrl || null,
    caption: p.caption || 'Untitled post',
    date: p.date || null,
    likes: nullableNum(p.likes),
    comments: nullableNum(p.comments),
    views: nullableNum(p.views),
    engagementRate: nullableNum(p.engagementRate),
    engagementLabel: engagementLabel(p.engagementRate, nullableNum(p.views)),
    // Non-null only when engagementLabel is a dash — the view hangs it on the
    // cell's `title` so the gap states its own reason (PX-edge-17).
    engagementGapReason: engagementGapReason(p.engagementRate, nullableNum(p.views)),
    // Imported CSV release metrics group, or null when this isn't a Spotify post
    // with matching imported data. The view renders an extra "from CSV import"
    // metric group only when this is non-null.
    imported: shapeImported(p),
    // "vs typical": ×N multiplier relative to the trailing-90d population median.
    // typicalMultiple is attached server-side (FIX-11) so it reflects the full
    // 90-day baseline, not just the current page.
    vsTypical: vsTypicalLabel(p),
    // S6-C2: 'pos'|'neg'|'' tone for the badge — see vsTypicalTone's own
    // comment for the thresholds.
    vsTypicalTone: vsTypicalTone(p),
    // Attribution v1 promo-pill (§5.1): { releaseId, releaseTitle, matchType } or
    // null. Attached AFTER shapePost by loadPostsPageVM (a single batch IPC call
    // over the loaded page's ids) — never a per-row query.
    promo: null,
  };
}

// Attribution v1 (§5.1): batch-fetch promo pills for a loaded page of posts and
// attach them onto each shaped post's `promo` field. A single IPC round-trip
// keyed on the page's post ids — never a per-row query. Silently no-ops (every
// post keeps promo:null) when the API is unavailable or the call fails, so a
// missing/older preload never breaks the Posts list.
async function attachPromoPills(accountId, posts) {
  if (!accountId || !posts.length) return posts;
  if (!window.api?.v2?.attribution || typeof window.api.v2.attribution.promoPills !== 'function') return posts;
  const ids = posts.map((p) => p.id).filter((id) => Number.isInteger(id));
  if (!ids.length) return posts;
  let res;
  try { res = await window.api.v2.attribution.promoPills(accountId, ids); }
  catch (_) { return posts; }
  const pills = (res && res.pills) || null;
  if (!pills) return posts;
  for (const p of posts) {
    const pill = pills[p.id] || pills[String(p.id)];
    if (pill) p.promo = pill;
  }
  return posts;
}

/**
 * loadPostsPageVM(accountId, opts) → the Posts page VM, or null when there's no
 * account (the view shows an honest empty state). Composed entirely from
 * loadPostHistoryVM — persona-scoped + platform/type/sort/range/q filtered.
 *
 * `opts`: { platform, type, sort, range, personaId, limit, offset, q, prevPosts,
 *           startDate, asOfDate }
 *   - platform: an ARRAY of platform keys (multi-select); [] = show all.
 *   - type: null/'all' omitted = no filter (the chips filter the list).
 *   - sort: one of SORTS' values (incl. 'topEngagement'); defaults to 'mostViews'.
 *   - range: rangeDays window; defaults to 28.
 *   - personaId: 'all'/null = artist total; otherwise scopes the read.
 *   - limit: rows per page (defaults to PAGE_SIZE).
 *   - offset: for "Load more" paging (defaults to 0).
 *   - q: free-text search string; null = no filter.
 *   - prevPosts: already-loaded posts to prepend (for "Load more" accumulation).
 *   - startDate: ISO date string (YYYY-MM-DD); Calendar day deep-link lower bound.
 *   - asOfDate: ISO date string (YYYY-MM-DD); Calendar day deep-link upper bound.
 */
export async function loadPostsPageVM(accountId, opts = {}) {
  if (!accountId) return null;

  const sort = VALID_SORT_KEYS.has(opts.sort) ? opts.sort : 'mostViews';
  const range = VALID_RANGE_VALUES.has(Number(opts.range)) ? Number(opts.range) : 28;
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : PAGE_SIZE;
  const offset = Number.isInteger(opts.offset) && opts.offset >= 0 ? opts.offset : 0;
  const q = opts.q && typeof opts.q === 'string' && opts.q.trim() ? opts.q.trim() : null;

  // Calendar deep-link: a pinned day window (startDate/asOfDate) supersedes the
  // default 28-day range so posts on days older than 28d are not accidentally
  // excluded. When a day is pinned, range is set to 0 (no rolling-window cap).
  const startDate = (opts.startDate && typeof opts.startDate === 'string') ? opts.startDate : null;
  const asOfDate = (opts.asOfDate && typeof opts.asOfDate === 'string') ? opts.asOfDate : null;
  const effectiveRange = (startDate || asOfDate) ? 0 : range;

  // platform is an array of platform keys (multi-select); [] / undefined = show
  // all. Passed through to the post-history read; sanitizeOpts drops an empty
  // selection so no filter clause is emitted.
  const vm = await loadPostHistoryVM(accountId, {
    platform: opts.platform,
    type: opts.type || null,
    sort,
    range: effectiveRange,
    personaId: opts.personaId || null,
    limit,
    offset,
    q,
    startDate,
    asOfDate,
  });
  if (!vm) return null;

  // FIX-11: typicalMultiple is now computed server-side over the full 90-day
  // population, so we just shape each post (which reads p.typicalMultiple directly).
  // prevPosts already have vsTypical set from their prior load; new posts get it
  // from the server-attached typicalMultiple. No page-limited median needed.
  const newPosts = (vm.posts || []).map((p) => shapePost(p));
  // Attribution v1 (§5.1): batch-fetch promo pills for just the NEWLY loaded page
  // (prevPosts already carry theirs from an earlier "Load more" call).
  await attachPromoPills(accountId, newPosts);
  const prevPosts = Array.isArray(opts.prevPosts) ? opts.prevPosts : [];
  const posts = [...prevPosts, ...newPosts];

  const activeFilter = {
    platform: Array.isArray(opts.platform) ? opts.platform : (opts.platform ? [opts.platform] : []),
    type: opts.type || null,
    sort,
    range,
    q,
  };
  return {
    accountId,
    total: Number(vm.total || posts.length),
    posts,
    // Number of posts fetched so far (for "Showing X of Y" readout).
    loadedCount: posts.length,
    // Whether there are more posts to load.
    hasMore: posts.length < Number(vm.total || 0),
    aggregates: vm.aggregates || null,
    summary: buildSummary(posts, vm.total, activeFilter, vm.aggregates),
    // Echo the active filters so the view's chips/dropdowns highlight correctly
    // even before buildCtx threads postsFilter (it already does — this is parity
    // insurance, mirroring post-detail's `sort` echo).
    filter: activeFilter,
  };
}

// ── S6-C2 / D2: Library's third view mode (grid|list|cohorts) ───────────────
// loadCohortsVM composes window.api.v2.cohortTrajectories.load (S6-C1's own
// unit — see electron/v2/read-models/cohort-trajectories-read-model.js's
// header for the full contract) into a display VM for
// components/chart-grids.js's smallMultiplesGrid: one mini panel PER POST
// (never a synthesized cross-post average — the read model's own gap-honesty
// law), grouped visually under its cohort's header. No new backend call
// shape is invented here — this function only shapes what the channel
// already returns.
//
// Geometry (§ the caller's job per chart-grids.js's own header comment):
// each COHORT gets its own shared x-domain (0..maxDayOffset observed across
// that cohort's posts) so its member panels are visually comparable on the
// same "days since publish" scale; each PANEL keeps its OWN y-domain (an
// engagement-rate that peaked at 40% for one post must not flatten a 4%
// peak on another — the same "individual y-domains" rule
// buildMultiplesPanels/chart-grids.js already establish for Explore).
//
// Thin-panel honesty: a post with <2 real points is passed through with
// however many points it has (0 or 1) — lineChart's own `usable` filter
// (points.length >= 2) already renders `chart-empty` for those, which IS
// the "thin data" honest treatment D2 calls for; this function does not
// special-case or hide a thin post, it only flags `thin`/`pointCount` on
// each panel entry so the view can add a "thin data" caption.
const COHORT_GROUP_BYS = new Set(['week', 'month']);

function _nice5Ticks(min, max) {
  let lo = min;
  let hi = max;
  if (lo === hi) hi = lo + 1;
  const rawStep = (hi - lo) / 4 || 1;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.abs(rawStep) || 1)));
  const m = rawStep / pow;
  const step = (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * pow;
  const niceLo = Math.floor(lo / step) * step;
  const niceHi = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = niceLo; v <= niceHi + step * 1e-6; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { min: niceLo, max: niceHi, ticks };
}

// Shapes one member post's series into a smallMultiplesGrid panel. `maxOffset`
// is the cohort-shared x-domain ceiling (>=1, so a single-day-old post still
// gets a valid xFrac denominator). Returns null when the post has fewer than
// 2 REAL engagementRate points (nothing plottable — chart-grids.js's own
// `usable` filter would drop it anyway; returning null here lets the caller
// count it honestly as `thin` in the cohort's panel list without asking
// lineChart to render a doomed single-point/zero-point mini chart body — the
// caller still surfaces it as a thin-data card, just not via smallMultiplesGrid).
function _buildCohortPanel(post, maxOffset) {
  const realPoints = (post.series || []).filter((pt) => pt && pt.engagementRate != null);
  const denom = Math.max(1, maxOffset);
  const caption = String(post.caption || 'Untitled post');
  const meta = getPlatformMeta(post.platform);
  const platformLabel = post.platform ? (meta.name || post.basePlatform || '') : '';
  const typeLabel = postTypeLabel(post.postType, post.basePlatform);
  const name = [platformLabel, typeLabel].filter(Boolean).join(' · ') || caption;
  if (realPoints.length < 2) {
    return {
      postId: post.postId,
      thin: true,
      pointCount: post.pointCount || 0,
      name,
      caption,
      platform: post.platform,
    };
  }
  const values = realPoints.map((pt) => pt.engagementRate);
  const axis = _nice5Ticks(Math.min(0, ...values), Math.max(...values));
  const points = realPoints.map((pt) => pt.engagementRate);
  const xFracs = realPoints.map((pt) => Math.max(0, Math.min(1, pt.dayOffset / denom)));
  const pointDates = realPoints.map((pt) => `Day ${pt.dayOffset}`);
  const lastVal = values[values.length - 1];
  return {
    postId: post.postId,
    thin: post.thin || false,
    pointCount: post.pointCount || realPoints.length,
    seriesId: `cohort-post-${post.postId}`,
    name,
    caption,
    platform: post.platform,
    color: post.platform ? platformColor(post.platform) : 'var(--accent)',
    points,
    xFracs,
    yMin: axis.min,
    yMax: axis.max,
    yTicks: axis.ticks.length ? [axis.ticks[0], axis.ticks[axis.ticks.length - 1]] : [],
    yFmt: (v) => fmtPct(v),
    lastLabel: lastVal != null ? fmtPct(lastVal) : '',
    pointDates,
  };
}

/**
 * loadCohortsVM(accountId, opts) → the Library "cohorts" view-mode VM, or
 * null when there's no account (mirrors loadPostsPageVM's own null-account
 * contract so the view's stale-while-revalidate guard works identically).
 *
 * opts: { range?: number (days, publish-window lookback; 0/absent = all
 *         time — mirrors RANGES' 0 = "All time" convention), groupBy?:
 *         'week'|'month' (default 'week'), personaId? }
 *
 * Returns { accountId, groupBy, rangeDays, totalEligiblePosts,
 *           suppressedCohortCount, cohorts: [{ key, label, weekStart,
 *           postCount, panels: [panel|thinEntry] }] }.
 */
export async function loadCohortsVM(accountId, opts = {}) {
  if (!accountId) return null;
  if (!window.api?.v2?.cohortTrajectories?.load) return { accountId, groupBy: 'week', rangeDays: null, totalEligiblePosts: 0, suppressedCohortCount: 0, cohorts: [] };
  const groupBy = COHORT_GROUP_BYS.has(opts.groupBy) ? opts.groupBy : 'week';
  const range = Number.isFinite(Number(opts.range)) && Number(opts.range) > 0 ? Number(opts.range) : undefined;
  let raw;
  try {
    raw = await window.api.v2.cohortTrajectories.load(accountId, {
      groupBy,
      range,
      personaId: opts.personaId || null,
    });
  } catch (_) {
    raw = null;
  }
  if (!raw) return { accountId, groupBy, rangeDays: range || null, totalEligiblePosts: 0, suppressedCohortCount: 0, cohorts: [] };

  const cohorts = (raw.cohorts || []).map((c) => {
    const posts = Array.isArray(c.posts) ? c.posts : [];
    const maxOffset = posts.reduce((mx, p) => {
      const localMax = (p.series || []).reduce((m, pt) => Math.max(m, Number(pt.dayOffset) || 0), 0);
      return Math.max(mx, localMax);
    }, 1);
    const panels = posts.map((p) => _buildCohortPanel(p, maxOffset)).filter(Boolean);
    return {
      key: c.key,
      label: c.label,
      weekStart: c.weekStart || null,
      postCount: c.postCount,
      maxOffset,
      panels,
    };
  });

  return {
    accountId,
    groupBy: raw.groupBy || groupBy,
    rangeDays: raw.rangeDays != null ? raw.rangeDays : (range || null),
    totalEligiblePosts: Number(raw.totalEligiblePosts || 0),
    suppressedCohortCount: Number(raw.suppressedCohortCount || 0),
    cohorts,
  };
}
