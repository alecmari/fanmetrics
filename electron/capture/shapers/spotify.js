'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture shaper — Spotify for Artists (PASSIVE, release 3.6).
//
// Watches the S4A SPA's OWN API responses (delivered by cdp-observer) and
// accumulates them into a StreamingPayload byte-compatible with the extension
// collector's output (extension/collectors/spotify.js, live-verified 2026-06).
// All parsing is delegated to the already-salvaged pure parsers in
// electron/internal-tier/observer/shapers/spotify.js — this file only owns
// URL classification, window inference, accumulation, and payload assembly.
//
// PASSIVE ONLY: never issues a fetch. The user navigates; we read.
//
// URL surface (live-verified by the extension 2026-06-09):
//   generic.wg.spotify.com/audience-engagement-view/v1/artist/<id>/stats?from_date&to_date
//   …/locations?time_filter=28day      …/top-cities?time_filter=28day
//   …/gender?time_filter=28day         …/gender-by-age?time_filter=28day
//   generic.wg.spotify.com/fanatic-audience-segments/v2/artist/<id>/segments
//   generic.wg.spotify.com/catalog-view/v1/artist/<id>/songs?time-filter=28day
//   generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date
//   generic.wg.spotify.com/artist-identity-view/v2/profile/<id>
//
// NEW endpoints observed live 2026-06-12 (artist dlcBTt8hKFL2r8D17YJlBf):
//   generic.wg.spotify.com/audience-engagement-view/v1/artist/<id>/active-audience-headlines
//     → audience segments (monthly active / previously active / programmed) + total audience
//   generic.wg.spotify.com/audience-engagement-view/v1/artist/<id>/info
//     → artist profile/info data (shape TBD — parsed tolerantly)
//   artists.spotify.com/c/_next/data/<buildId>/en/artist/<id>/audience/stats.json
//     → audience page props (NextJS SSR payload — may carry segments + sources)
//   artists.spotify.com/c/_next/data/<buildId>/en/artist/<id>/song/<songId>/stats.json
//     → per-song page props (may carry source-of-streams for that song)
//   generic.wg.spotify.com/s4x-insights-api/v1/artist/<id>/audience/timeline/annotations
//     → audience timeline annotations (metadata only; not currently parsed)
//
// NOTE: none of the new endpoints above matched the old SOURCE_MATCHERS, which is
// why audience_sources was staying empty. The _next/data URLs are now caught by
// the new 'next-data' matcher which tries _parseNextDataProps for sources + segments.
//
// Source-of-streams URL surface (observed passively as the user browses the
// "How listeners found this" / "Source of streams" section on artists.spotify.com).
// The exact endpoint path is not publicly documented; the S4A dashboard has
// historically used several patterns — we watch all plausible ones:
//   generic.wg.spotify.com/…/stream-source    …/streams-by-source
//   generic.wg.spotify.com/…/source-breakdown  …/discovery-breakdown
//   artists.spotify.com/c/api/…/stream-source  …/source-of-streams
//   (plus any URL containing both "audience-engagement-view" and "source" together)
// The parser supports multiple response shapes (percentage array, count array,
// object map — see _parseStreamSources in the internal-tier parsers).
// If Spotify exposes counts rather than percentages, percentage is computed
// honestly as count/total×100. If a response matches no known shape, it is
// logged and discarded — sources remains [] rather than fabricating data.
// ─────────────────────────────────────────────────────────────────────────────

const parsers = require('../../internal-tier/observer/shapers/spotify');
// Per-song surface parsers (wave B). They live in this directory's own
// spotify-parsers.js, NOT in the internal-tier module above.
const songParsers = require('./spotify-parsers');
const { createStreamingPayload } = require('../contract');

const PLATFORM = 'spotify';

// ── URL classification ────────────────────────────────────────────────────────

// Source-of-streams URL fragments the S4A dashboard has been observed to use.
// The test is intentionally broad so we catch any future endpoint rotation.
// Ordering: more-specific tests first so they win over the source-of-streams
// catch-all (e.g. a hypothetical audience-engagement-view source endpoint is
// caught by 'stream-source' before the generic 'source-breakdown' fallback).
const SOURCE_MATCHERS = [
  (u) => u.includes('stream-source'),
  (u) => u.includes('streams-by-source'),
  (u) => u.includes('source-breakdown'),
  (u) => u.includes('source-of-streams'),
  (u) => u.includes('discovery-breakdown'),
  (u) => u.includes('streams-discovery'),
  // Catch audience-engagement-view responses whose path contains "source"
  // (e.g. a future /v1/artist/<id>/stream-source-breakdown endpoint).
  (u) => u.includes('audience-engagement-view') && u.includes('source'),
];

function _isSourceUrl(url) {
  const lo = url.toLowerCase();
  return SOURCE_MATCHERS.some(fn => fn(lo));
}

const MATCHERS = [
  // ── Per-song / per-release / Web-API surfaces (2026-06-15 hardening) ─────────
  // The MOST specific paths come FIRST so a per-song source-of-streams
  // (song-stats-view/…/sos-*) is never swallowed by the artist-level
  // 'stream-sources' catch-all, and a per-release engagement is never read as a
  // generic /stats. Every one is a PASSIVE read-matcher on a response the user's
  // own browsing (open a song, pick a release) already produced.
  //
  // ISRC backfill — api.spotify.com/v1/tracks (gap J). Cross-platform match key.
  { id: 'tracks-isrc',            test: (u) => u.includes('api.spotify.com/v1/tracks') },
  // Per-song playlist placements (gap M) — Song → Playlists tab. /top-playlists
  // (12-month "Top N of M") + /recent-playlists (7-day). The page route
  // /song/<id>/playlists contains '/playlists' but NOT 'top-/recent-' so it can't
  // false-match. This is the ONLY source for per-song playlist placements.
  { id: 'song-playlists',         test: (u) => u.includes('top-playlists') || u.includes('recent-playlists') },
  // ── Per-song geography (NC-1/2/3) — live-confirmed, one matcher away ───────
  // song-stats-view/v1/artist/<id>/recording/<rid>/streams/{country,city}/aggregate
  // and …/streams/country/timeline. Ordered BEFORE 'song-sources' per spec
  // §2.4(1); no geo URL contains 'sos-' or '/source', so no existing matcher
  // changes meaning — the ordering is belt-and-braces.
  {
    id: 'song-geo',
    test: (u) => u.includes('song-stats-view')
      && (/\/streams\/(?:country|city)\/aggregate/.test(u) || u.includes('/streams/country/timeline')),
  },
  // Per-song windowed stats (NC-4). The old exclusion comment claimed this was
  // "redundant with catalog-view per-song streams"; the census obsoleted that —
  // catalog-view carries no per-song previous-period or daily series.
  { id: 'song-stats',             test: (u) => u.includes('song-stats-view') && /\/stats(\?|$)/.test(u) },
  // Per-song lifetime + metadata (NC-5). `total_stream_count` is a TRUE lifetime
  // figure, independent of time-filter.
  { id: 'song-info',              test: (u) => u.includes('song-stats-view') && /\/info(\?|$)/.test(u) },
  // Per-song source-of-streams (gap N) — Song → Overview "Source of streams".
  // song-stats-view/…/recording/<id>/sos-aggregates|sos-breakdown|sos-timelines.
  // Scoped to 'song-stats-view' so it never collides with the artist-level
  // SOURCE_MATCHERS.
  //
  // CAP-3 / NC-10 — DO NOT "FIX". This matcher and 'stream-sources' below fired
  // ZERO times across a 29-page census walkthrough; no observed URL contains
  // 'sos-', '/source', 'source-breakdown' or a sibling. The role-spelling defect
  // is real, and fixing it produces zero rows. Both matchers are left BYTE-
  // UNCHANGED and the role is marked blocked in the checklist (§4). Unblocking
  // requires a census top-up, not code.
  { id: 'song-sources',           test: (u) => u.includes('song-stats-view') && (u.includes('sos-') || u.includes('/source')) },
  // Per-release engagement (gap F/G/O) — Audience → Release engagement.
  // fanatic-release-engagement/v2/…/release/<id> + …/release-engagement/<id>.json
  // next-data. Matched before the generic next-data fallback below.
  { id: 'release-engagement',     test: (u) => u.includes('release-engagement') || u.includes('fanatic-release-engagement') },
  // Album-grouped releases (gap A/R) — Music → Releases tab. catalog-view/v2/…/
  // releases + music/releases.json next-data. Provides releaseType / first-released
  // + the album→track-id mapping. Distinct from the 'songs' matcher (/songs).
  { id: 'releases-v2',            test: (u) => (u.includes('catalog-view') && u.includes('/releases')) || (u.includes('/_next/data/') && u.includes('music/releases')) },
  // ── Artist-level surfaces (existing) ───────────────────────────────────────
  // Source-of-streams matchers must come before the 'stats' matcher to avoid
  // a hypothetical audience-engagement-view source endpoint being misclassified.
  { id: 'stream-sources',         test: (u) => _isSourceUrl(u) },
  { id: 'gender-by-age',          test: (u) => u.includes('audience-engagement-view') && u.includes('/gender-by-age') },
  { id: 'gender',                 test: (u) => u.includes('audience-engagement-view') && u.includes('/gender') && !u.includes('/gender-by-age') },
  { id: 'top-cities',             test: (u) => u.includes('audience-engagement-view') && u.includes('/top-cities') },
  { id: 'locations',              test: (u) => u.includes('audience-engagement-view') && u.includes('/locations') },
  // active-audience-headlines BEFORE generic /stats so it isn't swallowed by the stats matcher.
  { id: 'audience-headlines',     test: (u) => u.includes('audience-engagement-view') && u.includes('/active-audience-headlines') },
  // Modern S4A segments donut source — s4x-home-service /v1/artist-home carries
  // mostRecentSegmentCounts.listeners (the never-fired fanatic-audience-segments
  // replacement). MUST exclude '/artist-home-metrics' (a different endpoint that
  // is a substring of 'artist-home') so it is not misclassified as segments.
  // Parser and role emission are deferred pending live body confirmation; for now
  // the case only dumps the body under CAPTURE_DIAG so the real shape is revealed.
  //
  // NC-8 — the Home KPI tiles live on the SEPARATE /v1/artist-home-metrics path.
  // 'artist-home' above explicitly excludes it, so this matcher cannot collide.
  { id: 'home-metrics',           test: (u) => u.includes('s4x-home-service') && u.includes('artist-home-metrics') },
  { id: 'artist-home',            test: (u) => u.includes('s4x-home-service') && u.includes('/artist-home') && !u.includes('artist-home-metrics') },
  // NC-9 — release-day markers on the audience timeline.
  { id: 'annotations',            test: (u) => u.includes('audience-engagement-view') && u.includes('/annotations') },
  // /info endpoint (artist profile from audience-engagement-view)
  { id: 'aev-info',               test: (u) => u.includes('audience-engagement-view') && u.includes('/info') && !u.includes('/stats') && !u.includes('/gender') && !u.includes('/location') && !u.includes('/cities') && !u.includes('/headlines') },
  { id: 'stats',                  test: (u) => u.includes('audience-engagement-view') && u.includes('/stats') },
  { id: 'segments',               test: (u) => u.includes('fanatic-audience-segments') && u.includes('/segments') },
  { id: 'songs',                  test: (u) => u.includes('catalog-view') && u.includes('/songs') },
  { id: 'meta',                   test: (u) => u.includes('s4x-insights-api') && u.includes('meta/latest-date') },
  { id: 'profile',                test: (u) => u.includes('artist-identity-view') && u.includes('/profile') },
  // NextJS _next/data page-props blobs for artist audience and song pages.
  // Must come AFTER the api matchers above (api URLs don't contain '_next/data').
  // audience/segments.json carries the segments donut + audience-change trio (gap C).
  { id: 'audience-segments-next', test: (u) => u.includes('artists.spotify.com') && u.includes('/_next/data/') && u.includes('/segments.json') },
  // stats.json may carry source-of-streams AND audience-segment data under pageProps.
  { id: 'next-data',              test: (u) => u.includes('artists.spotify.com') && u.includes('/_next/data/') && u.includes('/stats.json') },
];

function matches(url) {
  const u = String(url || '');
  for (const m of MATCHERS) {
    if (m.test(u)) return m.id;
  }
  return null;
}

// Extract the artist id from an API URL path: …/artist/<id>/stats or
// …/profile/<id>. Returns null when absent.
function _artistIdFromApiUrl(url) {
  const m = String(url || '').match(/\/(?:artist|profile)\/([A-Za-z0-9]{8,})(?:[/?#]|$)/);
  return m ? m[1] : null;
}

// Extract the spotify SONG/recording id from a per-song URL — the join key for
// per-song playlists + source-of-streams (those endpoints fire per recording id).
// Matches …/recording/<id>/… (API) or …/song/<id>/… (page route). Spotify ids are
// 22-char base62; require ≥16 to avoid matching short path tokens. Null when absent.
function _songIdFromUrl(url) {
  const u = String(url || '');
  let m = u.match(/\/recording\/([A-Za-z0-9]{16,})/);
  if (m) return m[1];
  m = u.match(/\/song\/([A-Za-z0-9]{16,})/);
  return m ? m[1] : null;
}

// Extract the spotify RELEASE/album id from a release-engagement URL —
// …/release-engagement/<id> (page/next-data) or …/release/<id> (fanatic API).
// Secondary hint only: engagement primarily joins to our release by its NAME,
// which the response body carries. Null when absent.
function _releaseIdFromUrl(url) {
  const u = String(url || '');
  let m = u.match(/release-engagement\/([A-Za-z0-9]{16,})/);
  if (m) return m[1];
  m = u.match(/\/release\/([A-Za-z0-9]{16,})/);
  return m ? m[1] : null;
}

// Infer the stats window ('7d' | '28d' | '12mo') from from_date/to_date params.
// The S4A UI toggles fire the same /stats endpoint with shifted date spans.
// CAP-21: never label a value with a window the request did not carry. A /stats
// request with no from_date/to_date makes NO window claim — 'unknown' is a valid,
// honest label and a window that was never requested is ABSENT, not zero.
// Since 2026-09-28 the 7-day and 12-month toggles send a named window instead
// (`?time_filter.type=LAST_7_DAYS|LAST_12_MONTHS`, no dates); the 28-day view
// still sends from_date/to_date. A named window IS an explicit window claim.
const NAMED_STATS_WINDOWS = { LAST_7_DAYS: '7d', LAST_28_DAYS: '28d', LAST_12_MONTHS: '12mo' };

function _windowFromStatsUrl(url) {
  try {
    const u = new URL(url);
    const named = u.searchParams.get('time_filter.type');
    if (named) return NAMED_STATS_WINDOWS[named.toUpperCase()] || 'unknown';
    const from = u.searchParams.get('from_date');
    const to = u.searchParams.get('to_date');
    if (!from || !to) return 'unknown';
    const days = Math.round((new Date(to) - new Date(from)) / 86400000);
    if (!Number.isFinite(days)) return 'unknown';
    if (days <= 10) return '7d';
    if (days <= 45) return '28d';
    if (days >= 300) return '12mo';
    return `${days}d`;
  } catch (_) {
    return 'unknown';
  }
}

// The per-song /stats and /streams/** endpoints use camelCase date params
// (fromDate/toDate) rather than the artist endpoints' from_date/to_date.
function _windowFromSongDates(url) {
  try {
    const u = new URL(url);
    const from = u.searchParams.get('fromDate');
    const to = u.searchParams.get('toDate');
    if (!from || !to) return { window: 'unknown', fromDate: from || null, toDate: to || null };
    const days = Math.round((new Date(to) - new Date(from)) / 86400000);
    if (!Number.isFinite(days)) return { window: 'unknown', fromDate: from, toDate: to };
    let window;
    if (days <= 10) window = '7d';
    else if (days <= 45) window = '28d';
    else if (days >= 300) window = '12mo';
    else window = `${days}d`;
    return { window, fromDate: from, toDate: to };
  } catch (_) {
    return { window: 'unknown', fromDate: null, toDate: null };
  }
}

// Classify the time-filter for a catalog-view/songs request URL.
//
// S4A encodes the window as ?time-filter=<value> on the catalog-view/songs
// endpoint. `28day` AND `all` are BOTH live-confirmed (census 2026-08-17): the
// dashboard issues `time-filter=all` in normal browsing, so `all-time` is a
// first-class captured window, not a speculative one (CAP-30). The remaining
// spellings below are still defensive.
//
// Classification contract:
//   'all-time'   — the request is for a lifetime/all-time window
//                  (allTimeStreams is safe to populate)
//   '7d'         — 7-day windowed request (windowed count only)
//   '28d'        — 28-day windowed request (windowed count only)
//   '90d'        — 90-day windowed request (windowed count only)
//   '12mo'       — 12-month windowed request (windowed count only)
//   'unknown'    — no time-filter param present or value unrecognised
//                  → conservative: treat as windowed (allTimeStreams stays null)
//
// IMPORTANT: Only 'all-time' permits allTimeStreams to be populated.
// All other values (including 'unknown') must NOT write to allTimeStreams — the
// bug being fixed (3.6 capture-accuracy) was exactly this: '28d' windows were
// silently promoted to allTimeStreams, corrupting the cumulative DB column.
function _windowFromSongsUrl(url) {
  try {
    const u = new URL(url);
    // S4A uses "time-filter" (hyphen) on catalog-view, NOT "time_filter" (underscore)
    const tf = (u.searchParams.get('time-filter') || '').toLowerCase().trim();
    if (!tf) return 'unknown';
    // All-time variants. `all` is LIVE-CONFIRMED (census 2026-08-17).
    if (tf === 'alltime' || tf === 'all-time' || tf === 'all_time' ||
        tf === 'lifetime' || tf === 'all' || tf === 'all_time' ||
        tf === 'since_beginning' || tf === 'total') {
      return 'all-time';
    }
    // Windowed variants (28day confirmed live; 7day and others plausible):
    if (tf === '7day' || tf === '7d' || tf === '7days') return '7d';
    if (tf === '28day' || tf === '28d' || tf === '28days') return '28d';
    if (tf === '90day' || tf === '90d' || tf === '90days') return '90d';
    if (tf === '12month' || tf === '12mo' || tf === 'last_year' || tf === 'year' ||
        tf === '1year' || tf === '1yr' || tf === '365day') return '12mo';
    // Unrecognised value → conservative unknown
    return 'unknown';
  } catch (_) {
    return 'unknown';
  }
}

// D6 (2026-09-27): the audience-engagement-view endpoints carry their window
// as ?time_filter=28day (see the header). Map to the shaper's window labels;
// anything unrecognised → null (never guessed).
function _timeFilterWindow(url) {
  try {
    const tf = (new URL(url).searchParams.get('time_filter') || '').toLowerCase().trim();
    if (tf === '7day' || tf === '7d') return '7d';
    if (tf === '28day' || tf === '28d') return '28d';
    if (tf === '12month' || tf === '12mo') return '12mo';
    return null;
  } catch (_) {
    return null;
  }
}

// D6 (2026-09-27): gender WITHIN each age band, from the /gender-by-age body
// the shaper already holds (state.genderByAgeData). The legacy demographics
// path keeps only the age totals; this keeps Spotify's per-band gender counts
// as sent (strings → numbers; a missing or non-numeric cell stays absent).
const AGE_GENDER_BANDS = [
  ['age_0_17_gender', '<18'], ['age_18_24_gender', '18-24'], ['age_25_34_gender', '25-34'],
  ['age_35_44_gender', '35-44'], ['age_45_54_gender', '45-54'], ['age_55_64_gender', '55-64'],
  ['age_65_gender', '65+'],
];
function _ageGenderFromRaw(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const out = {};
  for (const [key, band] of AGE_GENDER_BANDS) {
    const cell = raw[key];
    if (!cell || typeof cell !== 'object') continue;
    const row = {
      female: num(cell.female), male: num(cell.male),
      non_binary: num(cell.nonbinary), unknown: num(cell.unknown),
    };
    if (Object.values(row).some((v) => v != null)) out[band] = row;
  }
  return Object.keys(out).length ? out : null;
}

function _datesFromStatsUrl(url) {
  try {
    const u = new URL(url);
    return { fromDate: u.searchParams.get('from_date') || null, toDate: u.searchParams.get('to_date') || null };
  } catch (_) {
    return { fromDate: null, toDate: null };
  }
}

// Named-window /stats requests carry no dates, so read the span the response
// itself reports: the first and last day of its streams timeseries.
function _datesFromStatsJson(json) {
  const series = json && json.streams && json.streams.current_period_timeseries;
  if (!Array.isArray(series) || !series.length) return { fromDate: null, toDate: null };
  const day = (p) => (p && typeof p.x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.x) ? p.x : null);
  return { fromDate: day(series[0]), toDate: day(series[series.length - 1]) };
}

const WINDOW_LABELS = { '7d': 'last_7_days', '28d': 'last_28_days', '12mo': 'last_12_months' };

// ── State / accumulation ──────────────────────────────────────────────────────

function createState() {
  return {
    artistId: null,
    // Artist display name captured from the artist-identity-view /profile response
    // (or from any _next/data pageProps that carry it). Populated as early as
    // possible so buildPayload can emit a non-null artistRef.name even when the
    // dedicated profile endpoint fires after (or instead of) the audience endpoints.
    displayName: null,
    statsByWindow: {},      // '7d'|'28d'|'12mo' → { fromDate, toDate, …parsed stats }
    locData: null,
    cityData: null,
    genderData: null,
    genderByAgeData: null,
    segData: null,
    // Songs data keyed by classified window ('all-time'|'7d'|'28d'|'90d'|'12mo'|'unknown').
    // Each value is the raw JSON body from the catalog-view/songs response for that window.
    // Multiple windows accumulate independently so buildPayload can assign each count to the
    // correct field: 'all-time' → allTimeStreams, windowed → last7dStreams or signals only.
    // The old flat relData field is GONE — never assign windowed counts to allTimeStreams.
    relDataByWindow: {},
    metaData: null,
    profileData: null,
    // Source-of-streams: accumulate candidates; last non-null parse wins.
    // Each entry is { url, parsed: [{source, percentage}] }.
    streamSourceCandidates: [],
    // Audience-segment data from active-audience-headlines (or _next/data page props).
    // { segments: {'Monthly active': pct, 'Previously active': pct, 'Programmed': pct}|null,
    //   totalAudience: number|null }
    // First non-null parse wins; log unparsedKeys when shape is unrecognised.
    headlinesData: null,
    // AEV /info endpoint data (shape TBD; kept for future parsing)
    aevInfoData: null,
    // _next/data page-props blobs. We only extract sources + segments; these are low-priority
    // candidates used only when the dedicated endpoints didn't fire.
    nextDataCandidates: [],
    // ── 2026-06-15 hardening: per-song / per-release surfaces ─────────────────
    // Per-song PLAYLISTS keyed by spotify track id → window label → { total, playlists }.
    // The user opens each song's Playlists tab (7-day + 12-month) — we read both.
    songPlaylists: {},
    // Per-song SOURCE-OF-STREAMS keyed by spotify track id → [{source, percentage}].
    // Last non-null parse wins per song (Song → Overview "Source of streams").
    songSources: {},
    // Per-release ENGAGEMENT keyed by LOWERCASED release title (the body carries the
    // name → joins to our title-keyed release). { '<titleLower>': { title, mal,
    // intentional, intentionalPct, albumId } }. First non-empty parse wins per title.
    releaseEngagement: {},
    // Album-grouped releases (catalog-view/v2) keyed by album id → parsed row.
    // Used to enrich releaseType/firstReleased + map album → track ids.
    releasesV2: {},
    // ISRC by spotify track id (api.spotify.com/v1/tracks): { '<trackId>': isrc }.
    trackIsrc: {},
    // Audience-change trio { reactivated, newActive, newListeners } (first non-null wins).
    audienceChange: null,
    // ── §7 dual-emit extension state (wave B) ────────────────────────────────
    // PER-SONG buckets. CAP-22: per-song values NEVER merge into artist-level
    // values, so every one of these is keyed by recording id first and window
    // second, and nothing here is ever folded into `geo` or `account`.
    songGeo: {},        // rid → window → { countries, cities, timeline }
    songStats: {},      // rid → window → { fromDate, toDate, metrics }
    songInfo: {},       // rid → { title, releaseDate, imageUrl, lifetimeStreams }
    homeMetrics: null,  // NC-8 — s4x-home-service artist-home-metrics
    annotations: [],    // NC-9 — release-day markers
    // CAP-23/33: a parser that recognises no known shape emits nothing and
    // increments a counter. This is the counter.
    _parseIssues: [],
    _unknownWindows: [],
  };
}

// Per-song accumulator. Keyed by recording id, then by the window the REQUEST
// carried — never by the window a page happened to be displaying.
function _songBucket(state, rid, window) {
  if (!state.songGeo[rid]) state.songGeo[rid] = {};
  if (!state.songGeo[rid][window]) {
    state.songGeo[rid][window] = { countries: null, cities: null, timeline: null, fromDate: null, toDate: null };
  }
  return state.songGeo[rid][window];
}

/**
 * Feed one observed response into the state.
 * @param {{url: string, json: any}} evt
 * @param {object} state
 * @returns {{ roles: string[] }|null} checklist roles satisfied by this event
 */
function shape(evt, state) {
  const url = String((evt && evt.url) || '');
  const json = evt ? evt.json : null;
  const role = matches(url);
  if (!role || json == null) return null;

  if (!state.artistId) {
    const id = _artistIdFromApiUrl(url);
    if (id) state.artistId = id;
  }

  switch (role) {
    case 'stats': {
      const win = _windowFromStatsUrl(url);
      let { fromDate, toDate } = _datesFromStatsUrl(url);
      if (!fromDate && !toDate) ({ fromDate, toDate } = _datesFromStatsJson(json));
      state.statsByWindow[win] = { fromDate, toDate, ...parsers._parseStatsJson(json) };
      const checklistRole = (win === '7d' || win === '28d' || win === '12mo') ? `stats:${win}` : null;
      if (win === 'unknown') {
        if (!state._unknownWindows.includes('stats')) state._unknownWindows.push('stats');
        return { roles: [], degraded: ['unknown-window'] };
      }
      return { roles: checklistRole ? [checklistRole] : [] };
    }

    // ── NC-1/2/3 — per-song geography (retires half of CAP-16/18) ────────────
    // Three sub-observations feed ONE 3-part role. All of them write into a
    // per-recording bucket; none of them may ever touch the artist-level `geo`.
    case 'song-geo': {
      const rid = _songIdFromUrl(url);
      const { window, fromDate, toDate } = _windowFromSongDates(url);
      if (!rid) {
        state._parseIssues.push({ type: 'spotify_song_geo_no_recording_id' });
        return { roles: [] };
      }
      let part = null;
      let parsed = null;
      if (/\/streams\/country\/aggregate/.test(url)) {
        part = 'country'; parsed = songParsers._parseSongCountryAggregate(json);
      } else if (/\/streams\/city\/aggregate/.test(url)) {
        part = 'city'; parsed = songParsers._parseSongCityAggregate(json);
      } else if (url.includes('/streams/country/timeline')) {
        part = 'timeline'; parsed = songParsers._parseSongCountryTimeline(json);
      }
      if (!part || parsed == null) {
        state._parseIssues.push({ type: 'spotify_song_geo_unrecognised', part });
        return { roles: [] };
      }
      const bucket = _songBucket(state, rid, window);
      bucket.fromDate = fromDate;
      bucket.toDate = toDate;
      if (part === 'country') bucket.countries = parsed;
      else if (part === 'city') bucket.cities = parsed;
      else {
        // A timeline response may arrive with or without an explicit
        // `countries=` filter; union by country code so neither is lost.
        const prior = Array.isArray(bucket.timeline) ? bucket.timeline : [];
        const byCode = new Map(prior.map((t) => [t.countryCode, t]));
        for (const t of parsed) byCode.set(t.countryCode, t);
        bucket.timeline = [...byCode.values()];
      }
      const out = {
        roles: ['song-geo'],
        coverage: { 'song-geo': { source: 'api', parts: [part] } },
      };
      if (window === 'unknown') {
        if (!state._unknownWindows.includes('song-geo')) state._unknownWindows.push('song-geo');
        out.degraded = ['unknown-window'];
      }
      return out;
    }

    // ── NC-4 / CAP-30 — per-song windowed stats ──────────────────────────────
    case 'song-stats': {
      const rid = _songIdFromUrl(url);
      const { window, fromDate, toDate } = _windowFromSongDates(url);
      const parsed = songParsers._parseSongStats(json);
      if (!rid || parsed == null) {
        state._parseIssues.push({ type: 'spotify_song_stats_unrecognised' });
        return { roles: [] };
      }
      if (!state.songStats[rid]) state.songStats[rid] = {};
      // CAP-24/25: previous_period_agg and period_change_pct live INSIDE the
      // window-tagged object, so they can never be read against another window.
      state.songStats[rid][window] = { fromDate, toDate, metrics: parsed };
      const out = { roles: ['song-stats'], coverage: { 'song-stats': { source: 'api', parts: [window] } } };
      if (window === 'unknown') {
        if (!state._unknownWindows.includes('song-stats')) state._unknownWindows.push('song-stats');
        out.degraded = ['unknown-window'];
      }
      return out;
    }

    // ── NC-5 — per-song lifetime (carries no window claim at all) ────────────
    case 'song-info': {
      const rid = _songIdFromUrl(url);
      const parsed = songParsers._parseSongInfo(json);
      if (parsed == null) {
        state._parseIssues.push({ type: 'spotify_song_info_unrecognised' });
        return { roles: [] };
      }
      const key = rid || parsed.trackId;
      if (!key) return { roles: [] };
      state.songInfo[key] = parsed;
      return { roles: ['song-info'] };
    }

    // ── NC-8 — Home KPI tiles ────────────────────────────────────────────────
    case 'home-metrics': {
      if (json == null || typeof json !== 'object') {
        state._parseIssues.push({ type: 'spotify_home_metrics_unrecognised' });
        return { roles: [] };
      }
      state.homeMetrics = json;
      return { roles: ['home-metrics'] };
    }

    // ── NC-9 — audience-timeline annotations (release-day markers) ───────────
    case 'annotations': {
      // Live shape (census 2026-08-17):
      //   { timelineAnnotations: [{ date, annotations: { releasedNewMusicAnnotations:
      //     { releases: [{id,type,name,imageUri}], total } } }] }
      const list = (json && Array.isArray(json.timelineAnnotations)) ? json.timelineAnnotations
        : (Array.isArray(json) ? json
          : (json && Array.isArray(json.annotations) ? json.annotations : null));
      if (!list) {
        state._parseIssues.push({ type: 'spotify_annotations_unrecognised' });
        return { roles: [] };
      }
      const byKey = new Map(state.annotations.map((a) => [JSON.stringify(a), a]));
      for (const a of list) byKey.set(JSON.stringify(a), a);
      state.annotations = [...byKey.values()];
      return { roles: list.length ? ['annotations'] : [] };
    }
    case 'stream-sources': {
      // Try to parse the response body as source-of-streams.
      // We accumulate all candidates; buildPayload uses the last non-null result.
      // Honest null if the shape is unrecognised — never fabricate.
      const parsed = parsers._parseStreamSources(json);
      state.streamSourceCandidates.push({ url, parsed });
      return { roles: parsed ? ['stream-sources'] : [] };
    }
    case 'locations':      state.locData = json;        return { roles: ['locations'] };
    case 'top-cities':     state.cityData = json;       return { roles: ['top-cities'] };
    case 'gender':         state.genderData = json;     return { roles: ['gender'] };
    case 'gender-by-age':
      state.genderByAgeData = json;
      // D6 (2026-09-27): remember the window this ALREADY-RECEIVED response was
      // requested under (its own time_filter) so the age×gender cross-tab is
      // stored with it. Reads the URL in hand — no request is added.
      state.genderByAgeWindow = _timeFilterWindow(url);
      return { roles: ['gender-by-age'] };
    case 'segments': {
      state.segData = json;
      const mrc = json && json.mostRecentSegmentCounts;
      const L = mrc && mrc.listeners;
      if (L) {
        const active = L.active && L.active.total != null ? Number(L.active.total) : null;
        const prev   = L.previouslyActive != null ? Number(L.previouslyActive) : null;
        const prog   = L.programmed != null ? Number(L.programmed) : null;
        const total  = [active, prev, prog].every((v) => v != null) ? (active + prev + prog) : null;
        // Segments donut: true % on the real total (honest — count/total, not stretch).
        if (state.headlinesData === null && total && total > 0) {
          state.headlinesData = {
            segments: {
              'Monthly active':    Math.round((active / total) * 1000) / 10,
              'Previously active': Math.round((prev   / total) * 1000) / 10,
              'Programmed':        Math.round((prog   / total) * 1000) / 10,
            },
            totalAudience: total,
          };
        }
        // Audience-change trio (Reactivated / New active / New listeners).
        if (state.audienceChange === null) {
          const ch = {
            reactivated:  L.reactivated  != null ? Number(L.reactivated)  : null,
            newActive:    L.newActive    != null ? Number(L.newActive)    : null,
            newListeners: L.newListeners != null ? Number(L.newListeners) : null,
          };
          if (ch.reactivated != null || ch.newActive != null || ch.newListeners != null) {
            state.audienceChange = ch;
          }
        }
        // The fanatic-audience-segments endpoint IS the "Audience segments" source,
        // so satisfy that checklist role when we parsed a real donut.
        if (total && total > 0) return { roles: ['audience-headlines'] };
      }
      return { roles: [] };
    }
    case 'audience-headlines': {
      // Parse active-audience-headlines tolerantly; store the first non-null result.
      const parsed = parsers._parseActiveAudienceHeadlines(json);
      if (state.headlinesData === null) {
        state.headlinesData = parsed;
        if (parsed.segments === null && parsed.totalAudience === null) {
          // Shape not recognised — log top-level keys so next session reveals shape
          const topKeys = json && typeof json === 'object' ? Object.keys(json).slice(0, 20) : [];
          if (topKeys.length) {
            // Single diagnostic line only — never dump body.
            // eslint-disable-next-line no-console
            console.warn('[spotify-shaper][audience-headlines] unrecognised shape — top-level keys:', topKeys.join(', '));
          }
        }
      }
      // The audience-change trio (Reactivated / New active / New listeners) may
      // ride in the same headlines response — capture it honestly (first non-null).
      const chFromHeadlines = parsers._parseAudienceChange(json);
      if (state.audienceChange === null &&
          (chFromHeadlines.reactivated != null || chFromHeadlines.newActive != null || chFromHeadlines.newListeners != null)) {
        state.audienceChange = chFromHeadlines;
      }
      // Satisfy the optional 'audience-headlines' checklist item when segments were found.
      const segFound = parsed.segments !== null;
      return { roles: segFound ? ['audience-headlines'] : [] };
    }
    case 'artist-home': {
      // s4x-home-service /v1/artist-home — the modern segments donut source.
      // Parser and role emission are DEFERRED pending live body confirmation.
      // For now: capture the artist display name (present in most home responses)
      // and, when CAPTURE_DIAG is set, dump the full body so the real shape is
      // revealed in the next live run. Passive: reads only what the SPA fetched.
      if (!state.displayName && json && typeof json === 'object') {
        const nm = json.artistName || json.name || (json.artist && json.artist.name) || null;
        if (nm && typeof nm === 'string' && nm.trim()) state.displayName = nm.trim();
      }
      return { roles: [] };
    }
    case 'aev-info': {
      // /info endpoint — store raw JSON for now; shape TBD.
      state.aevInfoData = json;
      return { roles: [] };
    }
    case 'next-data': {
      // _next/data page-props blob — try to extract sources + segments.
      const nd = parsers._parseNextDataProps(json);
      if (nd.unparsedKeys) {
        // Log diagnostic without dumping body.
        // eslint-disable-next-line no-console
        console.warn('[spotify-shaper][next-data] unrecognised pageProps — keys:', nd.unparsedKeys.join(', '));
      }
      // Also try to capture the artist display name from pageProps (the S4A
      // _next/data responses carry artist info even when artist-identity-view
      // never fires in the migrated dashboard). Defensive multi-key probe;
      // stays null if not found (no fabrication, no regression).
      if (!state.displayName && json && typeof json === 'object') {
        const props = json.pageProps || json;
        const nm = (props && (
          (props.artist && (props.artist.name || props.artist.artistName)) ||
          props.artistName ||
          props.name
        )) || null;
        if (nm && typeof nm === 'string' && nm.trim()) state.displayName = nm.trim();
      }
      state.nextDataCandidates.push({ url, parsed: nd });
      return { roles: nd.streamSources ? ['stream-sources'] : [] };
    }
    case 'tracks-isrc': {
      // api.spotify.com/v1/tracks — ISRC by spotify track id (supplemental; not a
      // checklist item). Accumulate across batched/single requests.
      const map = parsers._parseTrackIsrc(json);
      Object.assign(state.trackIsrc, map);
      return { roles: [] };
    }
    case 'song-playlists': {
      // Per-song playlist placements, keyed by the recording id from the URL, then
      // by the window label (7-day vs 12-month). Honest: only store when parseable.
      const songId = _songIdFromUrl(url);
      const win = _windowFromSongsUrl(url);
      const label = WINDOW_LABELS[win] || win;
      const parsed = parsers._parseSongPlaylists(json);
      if (songId && parsed && parsed.playlists.length) {
        if (!state.songPlaylists[songId]) state.songPlaylists[songId] = {};
        state.songPlaylists[songId][label] = parsed;
      }
      return { roles: (parsed && parsed.playlists.length) ? ['song-playlists'] : [] };
    }
    case 'song-sources': {
      // Per-song source-of-streams. Reuse the tolerant _parseStreamSources (same
      // shapes as the artist-level endpoint). Last non-null parse wins per song.
      const songId = _songIdFromUrl(url);
      const parsed = parsers._parseStreamSources(json);
      if (songId && parsed) state.songSources[songId] = parsed;
      return { roles: parsed ? ['song-sources'] : [] };
    }
    case 'release-engagement': {
      // Per-release engagement. Join key is the release NAME (the body carries it);
      // fall back to the album id from the URL when the body omits the name.
      const parsed = parsers._parseReleaseEngagement(json);
      const albumId = _releaseIdFromUrl(url);
      const titleKey = parsed.title ? parsed.title.toLowerCase().trim() : (albumId || null);
      if (titleKey && (parsed.mal != null || parsed.intentional != null)) {
        if (!state.releaseEngagement[titleKey]) {
          state.releaseEngagement[titleKey] = { ...parsed, albumId };
        }
      }
      return { roles: (parsed.mal != null || parsed.intentional != null) ? ['release-engagement'] : [] };
    }
    case 'releases-v2': {
      // Album-grouped releases (catalog-view/v2 OR music/releases.json next-data).
      const rows = parsers._parseReleasesV2(json);
      for (const r of rows) {
        if (r.albumId) state.releasesV2[r.albumId] = r;
      }
      return { roles: rows.length ? ['releases-v2'] : [] };
    }
    case 'audience-segments-next': {
      // segments.json next-data — feeds BOTH the segments donut (headlines) AND the
      // audience-change trio. First non-null wins so a dedicated endpoint isn't lost.
      if (state.headlinesData === null) {
        const h = parsers._parseActiveAudienceHeadlines(json.pageProps || json);
        if (h.segments !== null) state.headlinesData = h;
      }
      const ch = parsers._parseAudienceChange(json);
      if (state.audienceChange === null &&
          (ch.reactivated != null || ch.newActive != null || ch.newListeners != null)) {
        state.audienceChange = ch;
      }
      return { roles: [] };
    }
    case 'songs': {
      // Classify the time-filter window from the request URL before storing.
      // NEVER store into relData without a window label — the window determines
      // whether numStreams can be used as allTimeStreams (all-time window only)
      // or must be kept as a windowed signal (all other windows).
      //
      // ACCUMULATE same-window responses rather than replacing: a large catalog
      // (80+ songs) may arrive as multiple lazy-loaded/paged responses for the
      // SAME time-filter as the user scrolls the Songs tab. Union by track name
      // with the NEWEST response winning per track — disjoint pages all survive,
      // and a revisited tab refreshes counts instead of duplicating (buildPayload
      // merges per-title with first-observed-wins, so dedup must happen here).
      const songsWin = _windowFromSongsUrl(url);
      const prev = state.relDataByWindow[songsWin];
      if (prev && Array.isArray(prev.songs) && Array.isArray(json.songs)) {
        const byName = new Map();
        const nameOf = (s, i) =>
          String((s && (s.trackName || s.name)) || '').toLowerCase().trim() || `_unnamed_${i}`;
        prev.songs.forEach((s, i) => byName.set(nameOf(s, i), s));
        json.songs.forEach((s, i) => byName.set(nameOf(s, `n${i}`), s));
        state.relDataByWindow[songsWin] = { ...json, songs: [...byName.values()] };
      } else {
        state.relDataByWindow[songsWin] = json;
      }
      return { roles: ['catalog-view'] };
    }
    case 'meta':           state.metaData = json;       return { roles: [] };
    case 'profile': {
      state.profileData = json;
      // Also capture the artist display name immediately so buildPayload has it
      // even if profileData is later the only source (artist-identity-view /profile
      // is the authoritative name carrier for the Spotify shaper).
      if (!state.displayName) {
        const nm = parsers._extractProfile(json).name;
        if (nm && nm.trim()) state.displayName = nm.trim();
      }
      return { roles: [] };
    }
    default: return null;
  }
}

// ── Payload assembly (mirrors extension/collectors/spotify.js §10) ───────────

function buildPayload(state) {
  const capturedAtInfo = parsers._parseCapturedAt(state.metaData);
  const capturedAt = capturedAtInfo.date;

  const profile = state.profileData ? parsers._extractProfile(state.profileData) : { followers: null, monthlyListeners: null, name: null };

  const geo = parsers._parseLocationJson(state.locData, state.cityData);
  const demographics = (state.genderData || state.genderByAgeData)
    ? parsers._parseDemographicsJson(state.genderData, state.genderByAgeData)
    : null;
  const { superListeners, newActiveListeners } = parsers._parseSegmentsJson(state.segData);

  // ── Release merge: window-aware songs accumulation ───────────────────────────
  // Mirror the Amazon shaper's per-track merge pattern (electron/capture/shapers/amazon.js).
  //
  // allTimeStreams comes ONLY from the 'all-time' classified window.
  // Windowed counts ('7d', '28d', '90d', '12mo', 'unknown') go to last7dStreams
  // (for 7-day) or into signals — NEVER into allTimeStreams.
  //
  // S4A has never been observed sending a lifetime catalog-view request (as of
  // 2026-06-11), so in practice allTimeStreams will be null for all current
  // captures. That is correct: a null is honest; a windowed count in the
  // cumulative column is data corruption (the bug fixed here).
  //
  // Track deduplication: the catalog-view API has no stable ISRC in its v1
  // response, so we key by trackName (normalised lowercase). This is weaker than
  // ASIN keying in Amazon, but it's the best identifier available. Title
  // collisions across different windows produce a merge (which is correct — they
  // represent the same track measured at different windows).
  const byTrack = new Map(); // normalisedTitle → entry
  // Process all-time window first (sets allTimeStreams), then 7d, then others.
  const songsWindowOrder = [
    'all-time',
    '7d',
    '28d', '90d', '12mo', 'unknown',
  ];
  // HARD-018/HARD-010: listeners28d / saves28d / canvasViews are 28-DAY-only
  // signals. The all-time catalog-view /songs response does NOT populate them,
  // but it sends them as a literal 0 (not absent). A 0 from the 'all-time'
  // window is therefore a window artifact, NOT an authoritative measurement —
  // it must never seed nor block the real 28d value. We null those keys out of
  // any all-time row before it touches the merge so the existing
  // "first non-null wins" guard does the right thing. (A 0 from a genuine 28d
  // window IS authoritative and is preserved.)
  const WINDOW_28D_ONLY_SIGNALS = ['listeners28d', 'saves28d', 'canvasViews'];
  for (const win of songsWindowOrder) {
    const relJson = state.relDataByWindow[win];
    if (!relJson) continue;
    const rows = parsers._parseReleasesJson(relJson);
    for (const row of rows) {
      // Demote non-authoritative all-time-window 0s for 28d-only signals to null
      // so they neither seed a fresh entry nor block a later real 28d value.
      let rowSignals = row.signals;
      if (win === 'all-time' && rowSignals) {
        for (const k of WINDOW_28D_ONLY_SIGNALS) {
          if (rowSignals[k] === 0) {
            if (rowSignals === row.signals) rowSignals = { ...row.signals };
            rowSignals[k] = null;
          }
        }
      }
      const normKey = (row.title || '').toLowerCase().trim();
      const key = normKey || `_unnamed_${win}_${byTrack.size}`;
      let entry = byTrack.get(key);
      if (!entry) {
        entry = {
          title: row.title,
          isrc: row.isrc,
          spotifyId: row.spotifyId || null,
          allTimeStreams: null,
          last7dStreams: null,
          signals: { ...rowSignals, observedWindows: [], streamsByWindow: {} },
        };
        byTrack.set(key, entry);
      }
      // ── CAP-30 — KEEP BOTH WINDOWS, TAGGED ────────────────────────────────
      // `time-filter=all` and `time-filter=28day` are BOTH live-confirmed. The
      // merge below writes allTimeStreams only from 'all-time' and
      // last7dStreams only from '7d', which silently DROPPED the 28-day (and
      // 90d/12mo) per-song counts. Every observed window's count is now kept,
      // labelled with the window that produced it. Neither overwrites the other.
      if (row.allTimeStreams != null) {
        if (!entry.signals.streamsByWindow) entry.signals.streamsByWindow = {};
        if (entry.signals.streamsByWindow[win] == null) {
          entry.signals.streamsByWindow[win] = row.allTimeStreams;
        }
      }
      // Carry the spotify track id forward (first non-null wins) — the join key
      // for per-song playlists / source-of-streams below.
      if (entry.spotifyId == null && row.spotifyId != null) entry.spotifyId = row.spotifyId;
      // Only the all-time window may populate allTimeStreams.
      if (win === 'all-time' && row.allTimeStreams != null) {
        entry.allTimeStreams = row.allTimeStreams;
      }
      // 7-day window populates last7dStreams (first observed wins).
      if (win === '7d' && row.allTimeStreams != null && entry.last7dStreams == null) {
        entry.last7dStreams = row.allTimeStreams;
      }
      // Carry signals (listeners, saves) — first observed non-null wins per key.
      if (rowSignals) {
        for (const [k, v] of Object.entries(rowSignals)) {
          if (entry.signals[k] == null && v != null) entry.signals[k] = v;
        }
      }
      entry.signals.observedWindows.push(win);
    }
  }
  const releases = [...byTrack.values()];

  // ── Attach per-song / per-release surfaces (2026-06-15 hardening) ────────────
  // Everything joins HERE, in the shaper, where all the data is in hand:
  //   • playlists / source-of-streams → by spotify track id
  //   • engagement                    → by release title (album-id fallback)
  //   • ISRC                          → by spotify track id (stored on the release
  //                                     payload for display/match, NOT fed to the
  //                                     canonical key — re-keying title-keyed
  //                                     releases is a cross-platform concern that
  //                                     would spawn duplicates, out of spotify scope)
  //   • releaseType / firstReleased   → from catalog-view/v2 (track id, title fallback)
  // sync-import writes playlists/sources/engagement into release_insights (migration
  // 018). All honest: a release with no observed per-song data carries no extra fields.
  const v2ByTrack = new Map();
  const v2ByTitle = new Map();
  for (const albumId of Object.keys(state.releasesV2 || {})) {
    const rv = state.releasesV2[albumId];
    if (rv && rv.title) v2ByTitle.set(rv.title.toLowerCase().trim(), rv);
    for (const tid of (rv && rv.trackIds) || []) v2ByTrack.set(String(tid), rv);
  }
  for (const entry of releases) {
    const sid = entry.spotifyId;
    const titleKey = (entry.title || '').toLowerCase().trim();
    if (sid && state.songPlaylists[sid]) entry.playlistsByWindow = state.songPlaylists[sid];
    if (sid && state.songSources[sid]) entry.sourceOfStreams = state.songSources[sid];
    // Engagement: title join, album-id fallback (via the v2 album→track mapping).
    let eng = titleKey ? state.releaseEngagement[titleKey] : null;
    if (!eng && sid) {
      const rvForSid = v2ByTrack.get(sid);
      if (rvForSid && rvForSid.albumId) {
        for (const k of Object.keys(state.releaseEngagement)) {
          const e = state.releaseEngagement[k];
          if (e && e.albumId && e.albumId === rvForSid.albumId) { eng = e; break; }
        }
      }
    }
    if (eng && (eng.mal != null || eng.intentional != null)) {
      entry.engagement = { mal: eng.mal, intentional: eng.intentional, intentionalPct: eng.intentionalPct };
    }
    if (sid && state.trackIsrc[sid]) entry.isrcCode = state.trackIsrc[sid];
    // NC-5: the per-song lifetime total is a TRUE lifetime figure, independent
    // of time-filter — so it may fill allTimeStreams when the catalog's
    // all-time window was never browsed. It is tagged with its own provenance.
    if (sid && state.songInfo[sid]) {
      const info = state.songInfo[sid];
      entry.signals.lifetimeStreams = info.lifetimeStreams;
      entry.signals.lifetimeStreamsSource = 'song-info';
      if (entry.allTimeStreams == null && info.lifetimeStreams != null) {
        entry.allTimeStreams = info.lifetimeStreams;
      }
      if (!entry.releaseDate && info.releaseDate) entry.releaseDate = info.releaseDate;
    }
    const rv = (sid && v2ByTrack.get(sid)) || v2ByTitle.get(titleKey) || null;
    if (rv) {
      if (rv.releaseType && !entry.releaseType) entry.releaseType = rv.releaseType;
      if (rv.firstReleased && !entry.releaseDate) entry.releaseDate = rv.firstReleased;
    }
  }

  const windows = [];
  for (const win of ['7d', '28d', '12mo']) {
    const s = state.statsByWindow[win];
    if (s) windows.push({ window: win, label: WINDOW_LABELS[win] || win, ...s });
  }

  const w28 = state.statsByWindow['28d'] || {};
  const followers = (w28.followers != null ? w28.followers : profile.followers);
  const monthlyListeners = (profile.monthlyListeners != null ? profile.monthlyListeners : (w28.monthlyListeners != null ? w28.monthlyListeners : null));

  const account = {
    followers:              followers != null ? followers : null,
    monthlyListeners,
    monthlyActiveListeners: w28.monthlyActiveListeners != null ? w28.monthlyActiveListeners : null,
    newActiveListeners,
    superListeners,
    streams:                w28.streams != null ? w28.streams : null,
    saves:                  w28.saves != null ? w28.saves : null,
    playlistAdds:           w28.playlistAdds != null ? w28.playlistAdds : null,
    streamsPerListener:     w28.streamsPerListener != null ? w28.streamsPerListener : null,
  };

  const period = {
    start: w28.fromDate || null,
    end:   w28.toDate || null,
    label: 'last_28_days',
  };

  // ── Audience segments (new 2026-06-12) ──────────────────────────────────────
  // Priority: active-audience-headlines endpoint > _next/data page props.
  // Shape: { 'Monthly active': pct, 'Previously active': pct, 'Programmed': pct }
  // Values are percentages (0–100). Missing → honest null for that bucket.
  // Segments are emitted as demographics.segments so they flow through
  // demographicRows() → upsertAudienceDemographic → _buildDemographics exactly like
  // gender/age — no new DB column or write-model change needed.
  const headlinesResult = state.headlinesData || (() => {
    // Fall back to _next/data candidates when dedicated endpoint never fired.
    for (const c of state.nextDataCandidates || []) {
      if (c.parsed && c.parsed.segments) return c.parsed;
    }
    return null;
  })();

  const audienceSegments = (headlinesResult && headlinesResult.segments)
    ? headlinesResult.segments
    : null;

  const totalAudience = (headlinesResult && headlinesResult.totalAudience != null)
    ? headlinesResult.totalAudience
    : null;

  // Source-of-streams: priority — dedicated stream-source endpoints > _next/data.
  // Honest empty array when no matching response was observed.
  const streamSources = (() => {
    // 1. Dedicated stream-source endpoints (highest confidence)
    const candidates = state.streamSourceCandidates || [];
    for (let i = candidates.length - 1; i >= 0; i--) {
      if (candidates[i].parsed !== null) return candidates[i].parsed;
    }
    // 2. _next/data page-props fallback
    for (const c of state.nextDataCandidates || []) {
      if (c.parsed && c.parsed.streamSources) return c.parsed.streamSources;
    }
    return [];
  })();

  // Merge audience segments into the demographics object.
  // demographics comes from gender+age; segments add a third dimension.
  // If neither gender/age NOR segments landed, demographics stays null (honest).
  let finalDemographics = demographics;
  if (audienceSegments !== null) {
    finalDemographics = { ...(demographics || {}), segments: audienceSegments };
  }

  // Audience-change trio (Segments → "How your total audience has changed (28d)")
  // as a dedicated demographics dimension. These are absolute listener COUNTS, so
  // pct stays null (never coerced to 0); demographicRows carries the listeners
  // column through to audience_demographics. Honest: omitted when not captured.
  if (state.audienceChange) {
    const ac = state.audienceChange;
    const buckets = {};
    if (ac.reactivated != null)  buckets['Reactivated']   = { pct: null, listeners: ac.reactivated };
    if (ac.newActive != null)    buckets['New active']    = { pct: null, listeners: ac.newActive };
    if (ac.newListeners != null) buckets['New listeners'] = { pct: null, listeners: ac.newListeners };
    if (Object.keys(buckets).length) {
      finalDemographics = { ...(finalDemographics || {}), audienceChange: buckets };
    }
  }

  const demoBuckets = (() => {
    if (!finalDemographics) return 0;
    let n = 0;
    for (const dim of Object.values(finalDemographics)) {
      if (dim && typeof dim === 'object') {
        for (const v of Object.values(dim)) {
          if (v !== null && v !== undefined && !Number.isNaN(v)) n++;
        }
      }
    }
    return n;
  })();

  const partial = {
    platform: PLATFORM,
    artistRef: {
      id:   state.artistId,
      url:  state.artistId ? `https://artists.spotify.com/c/artist/${state.artistId}` : null,
      // Use displayName (captured eagerly from any response that carries it) with
      // profile.name as a secondary source. This ensures artistRef.name is non-null
      // when the artist-identity-view endpoint fires, and survives the S4A _next/data
      // migration where artist-identity-view may not fire at all.
      name: state.displayName || profile.name || null,
    },
    capturedAt,
    period,
    account,
    geo,
    releases,
    sources: { playlists: [], streamSources },
    signals: { windows },
  };
  if (demoBuckets > 0) partial.demographics = finalDemographics;
  // Emit totalAudience as a signal for the renderer (displayed next to the segments bar).
  if (totalAudience != null) {
    partial.signals = { ...partial.signals, totalAudience };
  }

  const payload = createStreamingPayload(partial);
  payload.capturedAtSource = capturedAtInfo.source;

  // ── §7 dual-emit extension ──────────────────────────────────────────────────
  // Every legacy key above keeps its shape and semantics. Everything the census
  // unlocked rides here, in a sibling key today's sync-import ignores. CAP-22:
  // per-song data lives ONLY here — it is never folded into `geo` or `account`.
  payload.signals.tagged = {
    songGeo: state.songGeo,
    songStats: state.songStats,
    songInfo: state.songInfo,
    homeMetrics: state.homeMetrics,
    annotations: state.annotations,
    catalogWindows: Object.keys(state.relDataByWindow),
    statsWindows: Object.keys(state.statsByWindow),
    unknownWindows: state._unknownWindows,
    parseIssues: state._parseIssues,
  };
  // D6 (2026-09-27): emit-only — the age×gender cross-tab already parsed from
  // the gender-by-age response in hand, with that response's own window.
  const ageGender = _ageGenderFromRaw(state.genderByAgeData);
  if (ageGender) {
    payload.signals.tagged.ageGender = ageGender;
    payload.signals.tagged.ageGenderWindow = state.genderByAgeWindow || null;
  }
  return payload;
}

module.exports = {
  platform: PLATFORM,
  kind: 'streaming',
  matchers: MATCHERS,
  matches,
  createState,
  shape,
  buildPayload,
  // exported for tests
  _windowFromStatsUrl,
  _windowFromSongsUrl,
  _windowFromSongDates,
  _artistIdFromApiUrl,
  _isSourceUrl,
  _songIdFromUrl,
  _releaseIdFromUrl,
};
