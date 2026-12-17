import { getPlatformMeta, platformAccountLabel } from '../lib.js';

function mapPlatformCard(card) {
  const meta = getPlatformMeta(card.platform);
  return {
    platform: card.platform,
    basePlatform: card.basePlatform || null,
    label: platformAccountLabel({
      platformKey: card.platform,
      basePlatform: card.basePlatform,
      label: card.label,
      username: card.username,
    }),
    // Raw account handle, passed through so consumers (e.g. the Scrapers row)
    // can name the SPECIFIC account by @handle rather than the bare platform.
    username: card.username || null,
    hue: meta.hue,
    // D-37: preserve null for a never-scraped follower count so consumers can
    // render '—' (no data yet) distinctly from a genuine 0. The read model
    // distinguishes the two (presence-over-truthiness: row.followers != null),
    // so only Number()-coerce a real value.
    followers: card.followers == null ? null : Number(card.followers),
    delta7d: card.delta7d == null ? null : Number(card.delta7d),
    // 3.5 (D9): absolute follower change over the same 7d anchors as delta7d.
    // The read model emits delta7dAbs (null with insufficient history); surface
    // it so Scrapers/Audience can render ABSOLUTE deltas (+1,200) per the mockup.
    delta7dAbs: card.delta7dAbs == null ? null : Number(card.delta7dAbs),
    // D-37: null when post indexing never ran for this account, distinct from a
    // genuine 0 posts. Only Number()-coerce a real value.
    postCount: card.postCount == null ? null : Number(card.postCount),
    // 3.2.0: follower-source provenance for the rounded/exact badge.
    // `null` means legacy / unknown — the card renders no badge.
    followersSource: card.followersSource || null,
    followersDisplayed: Number.isFinite(card.followersDisplayed) ? card.followersDisplayed : null,
    followersGraphError: card.followersGraphError || null,
    // Account profile picture URL. Warmed via the media:cover proxy (same as
    // post covers) and rendered as the Scrapers-row avatar.
    avatarUrl: card.avatarUrl || null,
    // W-7: the backend dashboard-read-model emits profile_url → profileUrl on
    // each card. The live screen (screens/live) + the "Open on Twitch" profile
    // button already consume card.profileUrl gated on truthiness; mapPlatformCard
    // was silently dropping it, making the button dead. Surface it here.
    profileUrl: card.profileUrl || null,
    // Per-platform last-scrape timestamp (persisted) for the Scrapers row's
    // "last run" — so it's per-account and survives restarts/single scrapes.
    scrapedAt: card.scrapedAt || null,
  };
}

function scorePerfBucket(likes, views, comments) {
  const score = likes + comments * 2 + views * 0.1;
  if (score <= 0) return null;
  if (score > 8000) return 'exceptional';
  if (score > 2000) return 'strong';
  if (score > 200) return 'normal';
  return 'weak';
}

function mapRecentPost(post) {
  // D-37 / invariant I1: preserve null for a never-scraped metric so downstream
  // renders "—" (no data) distinctly from a genuine 0. Only Number()-coerce a
  // real value; never coerce null→0.
  const likes = post.likes != null ? Number(post.likes) : null;
  const comments = post.comments != null ? Number(post.comments) : null;
  const views = post.views != null ? Number(post.views) : null;
  return {
    key: post.externalPostId ? `${post.platform}:${post.externalPostId}` : String(post.id),
    id: post.id,
    externalPostId: post.externalPostId || null,
    platform: post.platform,
    basePlatform: post.basePlatform || null,
    caption: post.caption || 'Untitled post',
    date: post.publishedAt || null,
    url: post.url || null,
    likes,
    comments,
    views,
    // Raw external CDN thumbnail URL (TikTok/IG/etc) from the post payload's
    // `cover`. The renderer warms it through the media:cover proxy and then
    // renders the real image instead of caption initials. Null → initials.
    // (post_visual_assets is empty in practice, so the old thumbnailDataUrl
    // path was always null — this replaces it.)
    coverUrl: post.coverUrl || null,
    perf: scorePerfBucket(likes, views, comments),
  };
}

function mapRecentPostGroup(group) {
  const platformKey = group.platformKey;
  const basePlatform = group.basePlatform || platformKey;
  const label = platformAccountLabel({
    platformKey,
    label: group.label,
    username: group.username,
    basePlatform,
  });
  return {
    platformKey,
    basePlatform,
    label,
    username: group.username || null,
    profileUrl: group.profileUrl || null,
    lastSeenAt: group.lastSeenAt || null,
    count: Number(group.count || (group.posts ? group.posts.length : 0)),
    posts: (group.posts || []).map(mapRecentPost),
  };
}

export async function loadDashboardVM(accountId, opts) {
  if (!accountId) return null;
  // Persona filter is social-only and threaded as { personaId } (null/'all' =
  // artist total). W4: asOfDate caps dashboard queries to a prior week's data.
  // Only forward opts when there's a real value so the no-opts call shape
  // (asserted by the IPC wiring test) is preserved.
  const personaId = opts && opts.personaId && opts.personaId !== 'all' ? opts.personaId : null;
  const asOfDate = opts && opts.asOfDate && typeof opts.asOfDate === 'string' ? opts.asOfDate : null;
  const ipcOpts = {};
  if (personaId) ipcOpts.personaId = personaId;
  if (asOfDate) ipcOpts.asOfDate = asOfDate;
  const dashboardPromise = (personaId || asOfDate)
    ? window.api.v2.dashboard.load(accountId, ipcOpts)
    : window.api.v2.dashboard.load(accountId);
  const [vm, anomaliesRaw] = await Promise.all([
    dashboardPromise,
    // Statistical (non-LLM) anomaly detection. Renamed from window.api.ai
    // .getAnomalies at the 2026-08-31 LLM removal; same math, honest namespace.
    window.api.insights.getAnomalies(accountId).catch(() => []),
  ]);

  if (!vm || !vm.artist) return null;

  return {
    artist: {
      id: vm.artist.id,
      name: vm.artist.name || 'Untitled artist',
      enabledPlatforms: vm.artist.enabledPlatforms || [],
      // HARD-039: preserve a genuinely-absent reach as null so the Export
      // "Total reach" KPI can render "—" instead of a fabricated "0". The
      // dashboard screen's own KPI builder floors null→0 locally, so this is
      // safe for every consumer; only export distinguishes null from a real 0.
      totalReach: vm.artist.totalReach != null ? Number(vm.artist.totalReach) : null,
      lastScrapedAt: vm.artist.lastScrapedAt || null,
    },
    platformCards: (vm.platformCards || []).map(mapPlatformCard),
    // recentPostGroups is the source of truth for the new tabbed Recent posts
    // section. recentPosts stays as a flat union (group order preserved) so
    // state.findPostById() and any legacy consumers keep working.
    recentPostGroups: (vm.recentPostGroups || []).map(mapRecentPostGroup),
    recentPosts: (vm.recentPosts || []).map(mapRecentPost),
    // U-9: real 7d gained-views rollup from the read model (null = no coverage).
    viewsGained7d: vm.viewsGained7d && Number.isFinite(Number(vm.viewsGained7d.value))
      ? {
          value: Number(vm.viewsGained7d.value),
          coveredPosts: Number(vm.viewsGained7d.coveredPosts || 0),
          eligiblePosts: Number(vm.viewsGained7d.eligiblePosts || 0),
        }
      : null,
    anomalies: Array.isArray(anomaliesRaw) ? anomaliesRaw.slice(0, 3) : [],
    postsIndexed: Number(vm.postsIndexed || 0),
    lastIndexedAt: vm.lastIndexedAt || null,
    // Tracking-start markers: [{ date: 'YYYY-MM-DD', platformKeys: string[] }].
    // Emitted by the dashboard read model; passed through verbatim so the
    // reach-series builder can convert dates to chart fracs. Empty array when
    // the account has no tracking-start events beyond the very first platform.
    trackingStartMarkers: Array.isArray(vm.trackingStartMarkers) ? vm.trackingStartMarkers : [],
  };
}
