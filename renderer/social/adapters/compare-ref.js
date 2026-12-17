// renderer/social/adapters/compare-ref.js — W-INT-4 (docs/v5-redesign/
// INTERACTION-SPEC.md §2 VERB 3, §7 W-INT-4). Normalizes the THREE natural
// pinnable-entity shapes the brief names (Music catalog cards, Explore
// series, Timeline events) into one `core/compare-set.js` pin candidate.
//
// WHY THIS IS AN ADAPTER, NOT A VIEW HELPER: house rule — "put ALL
// compatibility/data-shaping logic in adapters/**, NOT in views." Each
// `fromXxx()` below reads a screen's already-loaded row/series/event object
// (never re-fetches — adapters here are called from a view/handler that
// already has the data in hand) and reshapes it into the pin's `{ kind,
// entityRef, base, label, sublabel, color, snapshot }` contract.
//
// THE SNAPSHOT CONTRACT (why a pin freezes its own display data): the
// Compare Tray is a SHELL-LEVEL surface (renders every route, survives
// navigation — INTERACTION-SPEC §2 V3: "a pin made on Music must still be
// there on Timeline"). None of the three source screens keep their loaded VM
// in shell-level ctx (state.explore/state.timelineRaw/state.music are all
// screen-local, nulled on route leave per the router's clear block) — so a
// pin CANNOT hold a live reference back into a screen's state; it must carry
// enough of its own display data to render a small-multiples panel on ANY
// screen, indefinitely, with zero re-fetch (adapters never fetch; islands
// never fetch — the same law extends to a cross-screen pinned snapshot).
//
// BASE CLASSIFICATION (the same-base honesty rail, INTERACTION-SPEC §2 V3 +
// reach.js:19-28's STREAMING_BASES precedent): 'streaming' for the bases that
// report monthly listeners/streams, 'social' for the bases that report
// followers/engagement. This LOCAL copy mirrors the renderer's existing
// per-file convention (adapters/data-adapter.js already keeps its own local
// STREAMING_BASES rather than importing across adapters — adapters import
// only lib.js per house rule) — reach.js's own header comment calls this
// "triplicated" and asks for ONE backend source; this is the renderer-side
// leg of that same duplicated-by-design set, kept in sync by hand until a
// shared lib.js export is warranted by a 4th consumer.
import { escapeHtml, basePlatform, formatCompactNumber } from '../lib.js';

const STREAMING_BASES = new Set(['spotify', 'apple', 'applemusic', 'amazon', 'pandora', 'youtube', 'youtubemusic', 'soundcloud']);

// Discography/catalog entities (releases, tracks) are always streaming-base —
// the product law "streaming is ARTIST-LEVEL" applies here too (see
// CLAUDE.md's Personas section): a release's stream/listener numbers never
// share an axis with a social follower/engagement number.
export function baseForPlatformKey(platformKey) {
  const base = basePlatform(platformKey);
  return STREAMING_BASES.has(base) ? 'streaming' : 'social';
}

/**
 * fromRelease(release) → a pin candidate for a Music catalog-card /
 * discography row (catalog-cards.js's `r` shape: { id, title, meta, total,
 * week, weekTone }). Releases are always the 'streaming' base (catalog
 * streams, never a follower count).
 */
export function fromRelease(release) {
  if (!release || !release.id) return null;
  return {
    kind: 'release',
    entityRef: `release:${release.id}`,
    base: 'streaming',
    label: String(release.title || 'Untitled release'),
    sublabel: release.meta ? String(release.meta) : null,
    color: null,
    snapshot: {
      total: release.total != null ? String(release.total) : null,
      deltaLabel: release.week != null ? String(release.week) : null,
      deltaTone: release.weekTone || null,
    },
  };
}

// The 'Streaming' group's real metric ids from screens/explore/hub.js's
// HUB_METRICS catalog (grepped, not guessed — id: 'streamsTotal'/'streams'/
// 'listeners' all carry group:'Streaming'; every other id is 'Social' or
// 'Playlisting', neither of which shares an axis with a catalog-streams
// number either, so both fold to 'social' here — the only distinction the
// same-base gate needs is "streaming vs. everything else"). Kept as a LOCAL
// literal rather than importing screens/explore/hub.js directly — this
// adapter must not reach into a screen-owned module (house rule: adapters
// import only lib.js); the 3-id set is small and stable, matching the same
// duplicated-by-design posture as STREAMING_BASES above.
const STREAMING_METRIC_IDS = new Set(['streamsTotal', 'streams', 'listeners']);

/**
 * fromExploreSeries(series) → a pin candidate for one plotted Explore series
 * (hub.js's `chartSeries[i]` shape: { seriesId, ref, name, platform, color,
 * points }). `series.platform` — when present — carries the base account's
 * platform key so the same-base gate can classify a per-platform series
 * (e.g. 'followers:instagram'); an aggregate series with no single platform
 * (e.g. a cross-account 'streamsTotal') classifies by its OWN metricId
 * against STREAMING_METRIC_IDS above instead.
 */
export function fromExploreSeries(series) {
  if (!series || !series.seriesId) return null;
  const ref = series.ref || series.seriesId;
  const metricId = String(ref).split(':')[0];
  const base = series.platform
    ? baseForPlatformKey(series.platform)
    : (STREAMING_METRIC_IDS.has(metricId) ? 'streaming' : 'social');
  const points = Array.isArray(series.points) ? series.points : [];
  const last = points.filter((v) => v != null).slice(-1)[0];
  return {
    kind: 'platform',
    entityRef: `series:${ref}`,
    base,
    label: String(series.name || ref),
    sublabel: series.platform ? String(series.platform) : null,
    color: series.color || null,
    snapshot: {
      lastValue: last != null ? last : null,
      points: points.slice(),
      xFracs: Array.isArray(series.xFracs) ? series.xFracs.slice() : [],
    },
  };
}

const TIMELINE_LANE_LABEL = {
  posts: 'Post', releases: 'Release', pitching: 'Pitch',
  milestones: 'Milestone', imports: 'Import', goals: 'Goal',
};

/**
 * fromTimelineEvent(sel, rawEvent) → a pin candidate for a Timeline
 * lane-event (handlers.js's `ctx.timelineSelected` shape: { laneId,
 * eventRef, date, metricKey } — paired with view.js's own findRawEvent()
 * result for the display title). Timeline events span both streaming
 * (releases lane) and social (posts/pitching lanes) — base is derived from
 * the lane, honestly null for lanes with no clear single base (milestones/
 * imports/goals are cross-cutting annotations, not a metric reading, so they
 * never claim a base — an unknown base can never conflict per
 * core/compare-set.js's basesConflict()).
 */
export function fromTimelineEvent(sel, rawEvent) {
  if (!sel || !sel.eventRef) return null;
  const laneId = sel.laneId || 'events';
  const base = laneId === 'releases' ? 'streaming' : (laneId === 'posts' || laneId === 'pitching' ? 'social' : null);
  const headline = TIMELINE_LANE_LABEL[laneId] || 'Event';
  const title = rawEvent ? (rawEvent.title || rawEvent.label || rawEvent.trackTitle || headline) : headline;
  return {
    kind: 'post',
    entityRef: `timeline:${laneId}:${sel.eventRef}`,
    base,
    label: String(title),
    sublabel: sel.date ? String(sel.date) : null,
    color: null,
    snapshot: {
      laneId,
      date: sel.date || null,
      headline,
    },
  };
}

/**
 * fromPost(post) → a pin candidate for a Content/Library row or card
 * (screens/posts/adapter.js's shaped `p` shape: { id, platform, caption,
 * views, engagementRate, engagementLabel, vsTypical, vsTypicalTone, date }).
 * Always 'social' base (a post's views/engagement never shares an axis with
 * a catalog stream count — CLAUDE.md's Personas section: "streaming is
 * ARTIST-LEVEL; personas are social-only", the same base law reach.js
 * applies to platform-level pins). No time series is snapshotted (post-
 * history only exposes each post's LATEST metric point, not a captured
 * history — see loadCohortsVM's own header comment on why cohorts needed a
 * NEW read-model method for that) — the panel renders as compare-tray.js's
 * honest stat-card (total + delta), never a fabricated one-point "chart".
 * entityRef is namespaced `post:<id>` — distinct from
 * fromTimelineEvent's `timeline:posts:<eventRef>` pins, so a post pinned from
 * Library and the "same" post's Timeline event never collide/dedupe against
 * each other (they are genuinely different pin identities today; a future
 * unit could reconcile them if that proves confusing in practice).
 */
export function fromPost(post) {
  if (!post || post.id == null) return null;
  const views = post.views != null ? Number(post.views) : null;
  return {
    kind: 'post',
    entityRef: `post:${post.id}`,
    base: 'social',
    label: String(post.caption || 'Untitled post'),
    sublabel: post.platformLabel ? String(post.platformLabel) : null,
    color: null,
    snapshot: {
      // total prefers views (the headline metric on the row), PRE-FORMATTED
      // (compare-tray.js's stat-card renders pin.snapshot.total as a raw
      // string, mirroring fromRelease's own already-formatted `total` field
      // above) — when a platform never reports views (Facebook/Bluesky —
      // views is honestly null), falls back to the engagement label so the
      // panel still shows SOMETHING real rather than a bare "Not provided by
      // platform" with no other context — still never a fabricated number.
      total: views != null ? formatCompactNumber(views) : null,
      deltaLabel: post.vsTypical ? `${post.vsTypical} typical` : null,
      headline: views == null ? (post.engagementLabel && post.engagementLabel !== '—' ? `${post.engagementLabel} engagement` : null) : null,
    },
  };
}

/**
 * fromPostDetail(vm) → a pin candidate for the Content Post pill's OWN detail
 * page (S6-C4) — a DIFFERENT source shape from fromPost() above:
 * screens/post-detail/adapter.js's loadPostDetailVM shape ({ id, caption,
 * platformName, platform, metrics: [{label,value}] — already-formatted
 * display strings, not raw numbers; see that adapter's buildMetrics()} for
 * why the tray only ever gets to a page for a post it hasn't already loaded
 * as a Library row (e.g. arrived via a deep link, a Timeline drill, or a
 * search result) — a straight fromPost(post) call is not possible there
 * because the raw-numbers `views`/`engagementRate` fields fromPost expects
 * don't exist on this VM shape.
 *
 * Always 'social' base, same reasoning as fromPost(). No time series
 * snapshotted here either — post-detail's OWN "Performance since posting"
 * chart already exists on this exact page (the Lens/chart-island documented
 * separately in view.js), so re-snapshotting it into the cross-screen
 * Compare Tray would duplicate — not add — information; the tray gets the
 * SAME honest stat-card shape fromPost() uses (Views total + vs-typical
 * delta, falling back to the Engagement tile when Views is honestly absent
 * for this platform — Facebook/Bluesky).
 */
export function fromPostDetail(vm) {
  if (!vm || vm.id == null) return null;
  const metrics = Array.isArray(vm.metrics) ? vm.metrics : [];
  const findTile = (label) => {
    const m = metrics.find((t) => t && t.label === label);
    return m ? m.value : null;
  };
  const viewsLabel = findTile('Views');
  const engagementLabel = findTile('Engagement');
  return {
    kind: 'post',
    entityRef: `post:${vm.id}`,
    base: 'social',
    label: String(vm.caption || 'Untitled post'),
    sublabel: vm.platformName ? String(vm.platformName) : null,
    color: null,
    snapshot: {
      // Both fields are already-formatted display strings straight off the
      // metric tiles (never re-parsed to a Number here) — mirrors fromPost's
      // own pre-formatted `total` convention exactly.
      total: viewsLabel != null ? String(viewsLabel) : null,
      deltaLabel: null,
      headline: viewsLabel == null && engagementLabel != null ? `${engagementLabel} engagement` : null,
    },
  };
}

/**
 * fromAudiencePlatformRow(row) → a pin candidate for one row of the Audience
 * capability matrix (S7-A2, screens/audience/view.js's `row` shape: {
 * platformKey, platformName, demographics, geoCountry, geoCity }). A matrix
 * row has no time series to snapshot (it's a capability summary, not a
 * captured metric) — always renders via compare-tray.js's honest stat-card
 * path (`snapshot.headline`, no `total`/`points`), never a fabricated flat
 * line. Base is ALWAYS 'streaming': every platform the D5 capability map can
 * name (spotify/apple/amazon/pandora/youtube) is a streaming-side listener
 * platform — Audience pools demographics/geo/discovery data that arrives
 * from monthly-listener platforms, never a follower/engagement social
 * metric (CLAUDE.md's "streaming is ARTIST-LEVEL" + this screen's own scope:
 * it never mixes in Instagram/TikTok/etc rows).
 */
export function fromAudiencePlatformRow(row) {
  if (!row || !row.platformKey) return null;
  const available = [
    row.demographics === 'available' ? 'Demographics' : null,
    row.geoCountry === 'available' ? 'Geo · country' : null,
    row.geoCity === 'available' ? 'Geo · city' : null,
  ].filter(Boolean);
  return {
    kind: 'platform',
    entityRef: `audience-platform:${row.platformKey}`,
    base: 'streaming',
    label: String(row.platformName || row.platformKey),
    sublabel: 'Audience coverage',
    color: null,
    snapshot: {
      total: null,
      deltaLabel: null,
      headline: available.length ? `${available.join(' + ')} available` : 'No dimensions captured yet',
    },
  };
}

/**
 * escapeSnapshotStrings — a small defensive pass so any RAW-looking string
 * fields on a snapshot are still subject to the SAME escapeHtml() boundary
 * the panel's own view applies (belt-and-braces; compare-tray.js escapes on
 * render regardless — this exists only so a future caller that stringifies a
 * snapshot for, e.g., localStorage doesn't need its own escaping pass).
 */
export function safeLabel(value) {
  return escapeHtml(String(value ?? ''));
}
