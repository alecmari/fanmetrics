'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// CHECKLIST-SPEC — declarative per-platform coverage definition
//
// Rewritten for CAPTURE-REDESIGN-SPEC §4 (Wave D, 2026-08-17).
//
// Each platform spec lists the dashboard pages the USER must visit for the
// passive observer to collect the data it needs. The spec is consumed by:
//   • CaptureSession (observer/capture-session.js) — three-state role
//     evaluation, canImport, completeness, hint text.
//   • The capture panel / mockups — to render the ☑ / ◐ / ☐ / ⃠ checklist rail.
//   • ops/4a-census/tools/build-guide-map.js — to emit the per-page GUIDE_MAP.
//
// ── Item shape (spec §4) ─────────────────────────────────────────────────────
//
//   { role, label, required, hint,
//     satisfy: { kind: 'presence' | 'windows' | 'denominator' | 'all-of',
//                windows: [...], parts: [...], denominatorFrom: 'api'|'dom'|null },
//     blocked: null | '<reason>' }
//
//   presence     — one classified, usable observation satisfies the role.
//   windows      — every label in `windows` must be observed (the shaper reports
//                  them as coverage `parts`). A subset is `partial`, never done.
//   all-of       — every sub-observation in `parts` must land (Spotify song-geo).
//   denominator  — a declared total is REQUIRED to claim satisfaction; an
//                  unknown denominator is an honest `partial`, never `complete`.
//   blocked      — the census proved there is nothing to fetch here. Blocked
//                  roles render greyed with their reason, never count toward
//                  `percent`, and must never be `required` (a required blocked
//                  role would hard-disable Finish forever).
//
// ── Law this file obeys ──────────────────────────────────────────────────────
//
//   1. GROUND TRUTH IS THE SHAPER. Every `role` here is a string some shaper in
//      electron/capture/shapers/** actually emits, or is `blocked` with a
//      reason. tests/capture-roles.test.js asserts both directions mechanically
//      and fails if either side drifts.
//   2. NO FANTASY GESTURES. Every hint names a page, tab, control or link the
//      4A census (ops/4a-census/census/**, 2026-08-17) actually recorded. Where
//      a gesture exists in the recorded UI but produced no captured response,
//      the hint says so rather than promising data.
//   3. `role:empty` SENTINELS ARE NOT ITEMS. A shaper that emits `fanTiers:empty`
//      is reporting "the slot was observed and the platform has nothing there"
//      for the `fanTiers` item; CaptureSession resolves the suffix.
//   4. D2 (TikTok comments) and D4 (YouTube Music) are NOT in this spec; they
//      are active exceptions with separate plumbing. Never add them here.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} SatisfyDescriptor
 * @property {'presence'|'windows'|'denominator'|'all-of'} kind
 * @property {string[]}      [windows]         - required window labels (kind: 'windows')
 * @property {string[]}      [parts]           - required sub-observations (kind: 'all-of')
 * @property {'api'|'dom'|null} [denominatorFrom] - where the total comes from
 */

/**
 * @typedef {Object} ChecklistItem
 * @property {string}  role     - The capture fragment key (e.g. 'stats:28d')
 * @property {string}  label    - Short display label
 * @property {boolean} required - Counts toward canImport / completeness
 * @property {string}  hint     - User instruction rendered when unsatisfied
 * @property {SatisfyDescriptor} satisfy
 * @property {string|null} blocked - Reason the role cannot be captured, or null
 * @property {number} [everyDays] - A slow part: required only once its last
 *   good capture is this many days old (part-feeds.js isAskedFor). Absent on
 *   every other part. Always SLOW_PART_EVERY_DAYS.
 */

// 1.9 Plan C Task 10 (ruling R7): a part that only feeds places moves slowly,
// so it is asked for once its last good capture is 28 days old, not every run.
// docs/CAPTURE-PART-TRACE-2026-11.md holds the contents check for each one.
const SLOW_PART_EVERY_DAYS = 28;

/**
 * @typedef {Object} PlatformSpec
 * @property {string}          platform
 * @property {ChecklistItem[]} items
 */

const PRESENCE = { kind: 'presence' };

/** @type {Object.<string, PlatformSpec>} */
const SPECS = {

  // ── Spotify for Artists (S4A) ──────────────────────────────────────────────
  // Census walkthrough (spotify-walkthrough-1, 29 pages / 95 JSON endpoint
  // patterns). Product pages recorded:
  //   /c/artist/{id}/home                      → artist-home-metrics
  //   /c/artist/{id}/audience/stats            → stats?from_date&to_date, annotations
  //   /c/artist/{id}/audience/demographic      → gender, gender-by-age
  //   /c/artist/{id}/audience/location         → locations, top-cities
  //   /c/artist/{id}/audience/segments         → fanatic-audience-segments/v2
  //   /c/artist/{id}/audience/release-engagement[/{id}]
  //   /c/artist/{id}/music/songs[?time-filter] → catalog-view/v1 songs
  //   /c/artist/{id}/music/releases            → catalog-view/v2 releases
  //   /c/artist/{id}/song/{id}/stats           → song stats + info + annotations
  //   /c/artist/{id}/song/{id}/location        → song country/city/timeline
  //   /c/artist/{id}/song/{id}/playlists       → top-playlists
  //
  // Source-of-streams (CAP-3 / NC-10): the `stream-sources` and `song-sources`
  // matchers fired ZERO times across the whole 29-page walkthrough and no
  // observed URL carries `sos-`, `/source` or a sibling. Both roles are BLOCKED
  // with that reason rather than prompting a gesture that yields nothing.
  // Unblocking them requires a census top-up, not code (spec §2.4 item 7).
  spotify: {
    platform: 'spotify',
    items: [
      {
        role: 'stats:28d',
        label: 'Audience · 28-day overview',
        required: true,
        hint: 'Step 1 — open Audience ▸ Overview. The 28-day window loads on its own; no clicks needed.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'stats:7d',
        label: 'Audience · 7-day window',
        required: false,
        hint: 'Optional — on Audience ▸ Overview, set the date range to "Last 7 days" so the 7-day deltas import.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'stats:12mo',
        label: 'Audience · 12-month window',
        required: false,
        hint: 'Optional — on Audience ▸ Overview, set the date range to "Last 12 months" so the yearly totals import.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'gender',
        label: 'Audience · demographics (gender)',
        required: true,
        hint: 'Step 2 — open Audience ▸ Demographics. Gender and age load together in one response.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'gender-by-age',
        label: 'Audience · demographics (age)',
        required: true,
        hint: 'Step 2 — open Audience ▸ Demographics (gender and age load together).',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'locations',
        label: 'Audience · country geography',
        required: true,
        everyDays: SLOW_PART_EVERY_DAYS,
        hint: 'Step 3 — open Audience ▸ Location. Countries and cities load together; switch on "Show countries with less than 1%" for the long tail.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'top-cities',
        label: 'Audience · city geography',
        required: true,
        everyDays: SLOW_PART_EVERY_DAYS,
        hint: 'Step 3 — open Audience ▸ Location (the Top cities list is on the same page; scroll it for ranks past the first page).',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        // One role covers BOTH catalog windows: the shaper stores
        // relDataByWindow keyed by `time-filter`, so 28day and all are kept
        // side by side (CAP-30) but only one checklist role exists.
        role: 'catalog-view',
        label: 'Music · Songs (per-track signals)',
        required: true,
        hint: 'Step 4 — open Music ▸ Songs and scroll to the bottom so the whole catalog loads. Then switch the time filter to "All time" and let it reload — both windows are kept, tagged, and neither overwrites the other.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        // The segments donut. Both the fanatic-audience-segments endpoint and
        // the /active-audience-headlines endpoint feed this one role.
        role: 'audience-headlines',
        label: 'Audience · segments',
        required: false,
        hint: 'Optional — open Audience ▸ Segments and let it settle (captures the monthly-active / previously-active / programmed mix and the audience-change trio).',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'releases-v2',
        label: 'Music · Releases (album view)',
        required: false,
        hint: 'Optional — open Music ▸ Releases so each release\'s type and first-release date are captured.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'song-playlists',
        label: 'Per-song playlists',
        required: false,
        hint: 'Optional — open a song, then its Playlists tab. Repeat for each song you want covered.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        // NC-1/2/3 — the 3-part role. All three sub-observations must land for
        // a given recording before this counts as satisfied; one or two is
        // `partial`. The census recorded all three on one page load of
        // /song/{id}/location, so this is reachable in a single gesture.
        role: 'song-geo',
        label: 'Per-song geography (country · city · timeline)',
        required: false,
        hint: 'Optional — open a song, then its Location tab. One page load fires all three parts (country totals, city totals and the country timeline). Repeat per song you want covered.',
        satisfy: { kind: 'all-of', parts: ['country', 'city', 'timeline'] },
        blocked: null,
      },
      {
        role: 'song-stats',
        label: 'Per-song windowed stats',
        required: false,
        hint: 'Optional — open a song and stay on its Stats tab; the windowed per-song figures load with the page.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'song-info',
        label: 'Per-song lifetime total',
        required: false,
        hint: 'Optional — the lifetime total for a song loads alongside its Stats tab; no separate click.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'home-metrics',
        label: 'Home · KPI tiles',
        required: false,
        hint: 'Optional — open the Home tab; the headline KPI tiles capture on load.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'annotations',
        label: 'Release-day markers',
        required: false,
        hint: 'Optional — release-day markers load with Audience ▸ Overview and with a song\'s Stats tab; no separate click.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'release-engagement',
        label: 'Per-release engagement',
        required: false,
        hint: 'Optional — open Audience ▸ Release engagement and pick a release from the dropdown. Repeat per release you want covered.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'stream-sources',
        label: 'Artist source of streams',
        required: false,
        hint: 'Not capturable — nothing to do here.',
        satisfy: PRESENCE,
        blocked: 'no source-of-streams endpoint observed in the 4A census (CAP-3 / NC-10): the matcher fired zero times across a 29-page walkthrough. Unblocking needs a census top-up, not code.',
      },
      {
        role: 'song-sources',
        label: 'Per-song source of streams',
        required: false,
        hint: 'Not capturable — nothing to do here.',
        satisfy: PRESENCE,
        blocked: 'no per-song source-of-streams endpoint observed in the 4A census (CAP-3 / NC-10): no recorded URL carries sos-, /source or a sibling.',
      },
    ],
  },

  // ── Apple Music for Artists (AM4A) ────────────────────────────────────────
  // Census walkthrough (apple-walkthrough-1). Product pages recorded:
  //   /ui/measure/artist/{ami}?period                    → overview + milestones
  //   /ui/measure/artist/{ami}/trends?…&period&…          → kpi, regions, top_cities
  //   /ui/measure/artist/{ami}/places?period              → territory/city + geo milestones
  //   /ui/measure/artist/{ami}/places/all/territories?period
  //   /ui/measure/artist/{ami}/places/all/cities?period
  //   /ui/measure/artist/{ami}/your-music?period          → shazam, details
  //   /ui/measure/artist/{ami}/your-music/songs?period&…  → catalog/details/songs
  //   /ui/measure/artist/{ami}/your-music/song/{id}?…     → per-song kpi + shazam
  //   /ui/measure/artist/{ami}/your-music/album/{id}?…    → details/albums
  //
  // Period tokens actually observed in this census: l7, l28, l56, l84, ltd, ytd
  // (plus the UI's own w4 / w8 / w12 / lw aliases). The old "the Trends tab has
  // no date picker" hints are census-contradicted and are gone (CAP-7).
  //
  // Territory breakout was observed ONLY under `ltd` (spec §2.5 item 3), so the
  // countries hint names the Lifetime range explicitly.
  apple: {
    platform: 'apple',
    items: [
      {
        role: 'kpi:l28',
        label: 'Trends · 4 weeks',
        required: true,
        hint: 'Step 1 — open the Trends tab and set its range to "4 Weeks" (l28). The headline plays / listeners tiles load with the page.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'kpi:l7',
        label: 'Trends · 7 days',
        required: false,
        hint: 'Optional — on Trends, pick "Last Week" / 7 days from the range control.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'kpi:l56',
        label: 'Trends · 8 weeks',
        required: false,
        hint: 'Optional — on Trends, pick "Past 8 Weeks" from the range control.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'kpi:l84',
        label: 'Trends · 12 weeks',
        required: false,
        hint: 'Optional — on Trends, pick "Past 12 Weeks" from the range control.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'kpi:ltd',
        label: 'Trends · lifetime',
        required: false,
        hint: 'Optional — on Trends, pick "Lifetime" from the range control. This is also the range that makes the Places country breakout fire, so it is worth doing before Step 2.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'kpi:ytd',
        label: 'Trends · year to date',
        required: false,
        hint: 'Optional — on Trends, pick "Year to Date" from the range control.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'territory',
        label: 'Places · countries',
        required: true,
        hint: 'Step 2 — set the range to "Lifetime", then open Places. The country + city map loads in one go (no scrolling and no "See All" needed), but the census only ever saw the country breakout fire under the Lifetime range, so a shorter range leaves this unchecked. Places ▸ All Territories reaches the same data directly.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'city',
        label: 'Places · cities',
        required: true,
        hint: 'Step 2 — open Places (countries and cities load together, in one go). Cities arrive under every range, so no special range is needed here.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'details:songs',
        label: 'Your Music · song grid',
        required: true,
        hint: 'Step 3 — open Your Music ▸ Songs, click "See All", and scroll to the bottom so every page of the grid loads. Switch the range to "Lifetime" first to capture lifetime per-song totals. The response declares the true total, so a short scroll reads "N of M" rather than complete.',
        satisfy: { kind: 'denominator', denominatorFrom: 'api' },
        blocked: null,
      },
      {
        role: 'milestones',
        label: 'Milestones / insight cards',
        required: false,
        hint: 'Optional — the milestone cards load with the artist overview, with Places, and with a song or album page; no separate click.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'song-geo',
        label: 'Per-song geography',
        required: false,
        hint: 'Optional — with the range on "Lifetime", open Your Music ▸ a song and let its map load. The census only saw song-scoped territory / city breakouts under the Lifetime range.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'playlists',
        label: 'Playlist placements',
        required: false,
        hint: 'Optional — the playlist breakout loads with the Trends tab under any range.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'stations',
        label: 'Radio stations (spins)',
        required: false,
        hint: 'Optional — set the range to "Lifetime" on Trends; the station-spins breakout was only observed under that range.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'details:albums',
        label: 'Your Music · album grid',
        required: false,
        hint: 'Optional — open Your Music ▸ an album. The album grid declares its own total, so a short scroll reads "N of M".',
        satisfy: { kind: 'denominator', denominatorFrom: 'api' },
        blocked: null,
      },
      {
        role: 'shazam',
        label: 'Shazam counts',
        required: false,
        hint: 'Optional — Shazam totals load with the artist overview and with Your Music ▸ a song; no separate click.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'regions',
        label: 'Region dictionary',
        required: false,
        hint: 'Optional — the region name dictionary loads with the Trends tab; no separate click.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        // The Gender/Age controls ARE in the recorded Trends DOM (the census
        // captured a `filter=gender~1` page-URL state), but NO kpi request
        // carrying a gender/age filter or breakout was recorded — Apple returned
        // nothing for this account. The hint names the observed control and says
        // so, rather than promising a number that may never arrive.
        role: 'gender',
        label: 'Trends · gender split',
        required: false,
        // 2026-09-24 optimize-16 U13b: hint text only. The census DID record the
        // gender response (U13a coverage matrix); the old "no response came back"
        // note was wrong. Each pick is one reading, so every value must be picked.
        hint: 'Optional — on Trends, open the "Gender" control in the top-right row and pick every value in turn (Male, Female, Unknown). Each pick is one reading; picking only one value reads as 100% of it.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'age',
        label: 'Trends · age split',
        required: false,
        hint: 'Optional — on Trends, open the "Age" control next to "Gender" and pick every age band in turn (under 18, 18–24 … 65+). Each pick is one reading; picking only some bands reads as a split of just those.',
        satisfy: PRESENCE,
        blocked: null,
      },
    ],
  },

  // ── Amazon Music for Artists ───────────────────────────────────────────────
  // Census walkthroughs (amazon-walkthrough-1..3). Product pages recorded:
  //   /reports/overview · /reports/songs · /reports/fans (Top Countries lives here,
  //   behind SEE ALL — the menu has NO Countries tab) · /reports/voice · /reports/programming
  //   /reports/song/{asin} · /reports/album/{asin}
  //
  // CAP-1: every scalar report arrives inside a "query bag" POST whose window
  // lives only in the REQUEST. A bag with both startTime and endTime is a
  // WINDOWED reading; a bag with endTime and no startTime is Amazon's LIFETIME
  // form. 15 of 24 observed bags were the lifetime form. The three headline
  // roles therefore declare a both-windows requirement: a capture that only
  // ever sat on one range is `partial`, not done.
  amazon: {
    platform: 'amazon',
    items: [
      {
        role: 'streams',
        label: 'Overview · total streams',
        required: true,
        hint: 'Step 1 — open the Overview tab, then step the range control through a dated window (e.g. Last 28 Days) AND the widest range (Last 3 Years). Both readings are kept and tagged; a single range leaves this partial.',
        satisfy: { kind: 'windows', windows: ['windowed', 'lifetime'] },
        blocked: null,
      },
      {
        role: 'listeners',
        label: 'Overview · total listeners',
        required: true,
        hint: 'Step 1 — the listener tile loads alongside streams on Overview. Step through a dated range AND Last 3 Years so both readings are captured.',
        satisfy: { kind: 'windows', windows: ['windowed', 'lifetime'] },
        blocked: null,
      },
      {
        role: 'topTracks',
        label: 'Top Songs',
        required: true,
        hint: 'Step 2 — on Overview click SEE ALL on Top Songs, or open the Songs tab; step through a dated range AND Last 3 Years so both readings are captured.',
        satisfy: { kind: 'windows', windows: ['windowed', 'lifetime'] },
        blocked: null,
      },
      {
        role: 'streamSources',
        label: 'Source of Streams',
        required: false,
        hint: 'Optional — on Overview, scroll to "Source of Streams" (Stations / Amazon Playlists / User Libraries / Search & Browse) and step through both a dated range and Last 3 Years.',
        satisfy: { kind: 'windows', windows: ['windowed', 'lifetime'] },
        blocked: null,
      },
      {
        role: 'topCountries',
        label: 'Top Countries',
        required: false,
        hint: 'Optional — open Fans, then SEE ALL on Top Countries. One range is enough (any range except Last 24 Hours, which returns no countries).',
        // Amazon has no Countries tab and its widest range is "Last 3 Years";
        // one observed range completes the role (owner screenshots 2026-10-12).
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'fanTiers',
        label: 'Fans & audience tiers',
        required: false,
        hint: 'Optional — open the Fans tab on any range EXCEPT Last 24 Hours (fan counts are absent in the 24-hour window; the step will show as observed-but-empty if you try it there).',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'topAlbums',
        label: 'Top Albums',
        required: false,
        hint: 'Optional — the album list arrives with the Overview report bag; no separate click.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'entityGeo',
        label: 'Per-release geography',
        required: false,
        hint: 'Optional — open a song or an album from the Songs tab; its own country breakdown is captured separately from the artist-level geography.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'alexaIndex',
        label: 'Voice · Daily Voice Index',
        required: false,
        hint: 'Optional — open the Voice tab; the Daily Voice Index gauge loads on open.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'voiceRequests',
        label: 'Voice · request totals',
        required: false,
        hint: 'Optional — on the Voice tab, step the range control out to the longest range to capture the full voice-request history.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'voiceActions',
        label: 'Voice · request breakdown',
        required: false,
        hint: 'Optional — on the Voice tab, the "Voice Request Details" table loads with the request totals.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'featuredPlaylists',
        label: 'Programming (playlists & stations)',
        required: false,
        hint: 'Optional — open the Programming tab (Featured in Playlists + Featured in Stations).',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'pitchAlbums',
        label: 'Album-pitch history',
        required: false,
        hint: 'Optional — the album-pitch history is read from the Overview tab in the background; it is empty for artists with no editorial pitches submitted.',
        satisfy: PRESENCE,
        blocked: null,
      },
    ],
  },

  // ── Pandora AMP ───────────────────────────────────────────────────────────
  // Census walkthrough (pandora-walkthrough-1). Product pages recorded:
  //   /creator/{id}/insights → time-series, top-tracks, zip3, spotlights, events
  //   /creator/{id}/catalog  → catalog?startDate&endDate
  //   /creator/{id}/catalog/{tr}/details → track top-line / time-series / sources
  //   /creator/{id}/home · /creator/{id}/campaigns · /creator/{id}/programs
  //
  // CAP-8: there is NO lifetime window and NO 7-day window in Pandora's observed
  // grammar. The five real windows are 28d / 90d / 365d / Quarter / Year-To-Date.
  // The old "click 7 / 90 / 365 / Quarter / Year To Date" hint named a 7-day
  // range that does not exist and is REMOVED.
  //
  // Genuine lifetime figures come only from /insights/spotlights (NC-26); when
  // that response is absent, the lifetime slots stay null rather than borrowing
  // a windowed value.
  pandora: {
    platform: 'pandora',
    items: [
      {
        role: 'time-series',
        label: 'Insights · artist metrics (all 5 windows)',
        required: true,
        hint: 'Step 1 — open the Insights tab. The 28-day chart loads on its own; then click each of the other four ranges (90 days, 365 days, Quarter, Year To Date). There is no 7-day and no lifetime range here — five windows is the whole grammar.',
        satisfy: { kind: 'windows', windows: ['l28', 'l90', 'l365', 'quarter', 'ytd'] },
        blocked: null,
      },
      {
        role: 'top-tracks',
        label: 'Insights · Top Tracks',
        // 1.9 Plan C Task 10: optional. The Catalog step brings the same songs
        // and supersedes these rows (shapers/pandora.js), so a run without it
        // reads the same (docs/CAPTURE-PART-TRACE-2026-11.md).
        required: false,
        hint: 'Optional — the Catalog step brings the same songs. Step 2 — on the Insights page, scroll down to the Top Tracks list so it loads. This request carries no date range at all, so its values are recorded as unwindowed rather than being filed under the range on screen.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'zip3',
        label: 'Insights · Audience Map (ZIP3)',
        required: true,
        everyDays: SLOW_PART_EVERY_DAYS,
        hint: 'Step 3 — keep scrolling the Insights page down to the Audience Map so the US geography loads (it is below the fold). The rows are tagged with the range the request actually carried, not the range on screen.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'catalog',
        label: 'Catalog · full track grid (all 5 windows)',
        required: true,
        hint: 'Step 4 — open the Catalog tab and let the full track grid load, then click each of the five ranges (28 days, 90 days, 365 days, Quarter, Year To Date). The grid is re-fetched per range and each one is kept separately, so a single range leaves this partial.',
        satisfy: { kind: 'windows', windows: ['l28', 'l90', 'l365', 'quarter', 'ytd'] },
        blocked: null,
      },
      {
        role: 'spotlights',
        label: 'Insights · Spotlights (true lifetime)',
        required: false,
        hint: 'Optional but valuable — the Spotlights block on the Insights page is the ONLY source of genuine lifetime streams and station adds. Without it the lifetime figures stay empty rather than being faked from a window.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'track-sources',
        label: 'Track Source Breakdown (per track)',
        required: false,
        hint: 'Optional — open a track from the Catalog and scroll to Source Breakdown (Algorithmic / Editorial / Organic). Repeat per track you want covered.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'track-detail',
        label: 'Track Analytics (per track)',
        required: false,
        hint: 'Optional — on a track detail page, let the Top Line cards load and scroll to Track Analytics. Repeat per track you want covered.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'events',
        label: 'Tour dates',
        required: false,
        hint: 'Optional — the tour-date list loads with the Insights page; no separate click. It is empty for artists with no listed dates.',
        satisfy: PRESENCE,
        blocked: null,
      },
    ],
  },

  // ── Groover ───────────────────────────────────────────────────────────────
  // Census walkthroughs (groover-walkthrough-1/2). Product pages recorded:
  //   /en/band/dashboard/                → band self/stats, track dashboard,
  //                                        filter-campaign, submissions page 0
  //   /en/band/dashboard/?page=N         → submissions?limit=20&offset=N (105 visits)
  //   /en/band/dashboard/?page&submission=NNN → rating-criteria, sent_for_track
  //   /en/band/dashboard/?page&track=NNN → submissions?track_ids, submissions/count
  //   /en/band/homepage/                 → track list, per-track detail
  //
  // There is NO /en/band/campaigns/ page in the census — the campaign list is
  // fetched by the Band dashboard itself. The old hint pointing at that URL was
  // a fantasy gesture and is removed.
  //
  // responseFeed retires the 3-of-73 class: the denominator is the DRF envelope
  // `count`, and the role is satisfied only when the union of rows across every
  // observed offset reaches it.
  groover: {
    platform: 'groover',
    items: [
      {
        role: 'bandStats',
        label: 'Band dashboard · headline stats',
        required: true,
        hint: 'Step 1 — open the Band dashboard and wait for the top counters (Responses received / Shares / Promises to share / Asks to know more).',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'tracks',
        label: 'Track list',
        required: true,
        hint: 'Step 1 — the left-sidebar track list loads with the Band dashboard; the band homepage carries the same list if the sidebar is collapsed.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'responseFeed',
        label: 'All responses',
        required: true,
        hint: 'Step 2 — scroll the All Responses list (not a per-track filtered list) and keep paging until it stops loading. The feed arrives 20 rows at a time and the API declares the true total, so the step reads "N of M" until every page has been reached.',
        satisfy: { kind: 'denominator', denominatorFrom: 'api' },
        blocked: null,
      },
      {
        role: 'campaigns',
        label: 'Campaigns',
        required: false,
        hint: 'Optional — the campaign list is fetched by the Band dashboard itself; opening a response row also pulls the services sent for that track. Nothing extra to click.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'submissionDetail',
        label: 'Submission details',
        required: false,
        hint: 'Optional — click a response row to open it (the URL gains ?submission=NNN), then scroll to the bottom of the detail for the full feedback and rating criteria. Repeat per response you want covered.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'perTrackView',
        label: 'Per-track views',
        required: false,
        hint: 'Optional — click a track in the left sidebar (the URL gains ?track=NNN) and wait for the track header to load. Repeat per track you want covered.',
        satisfy: PRESENCE,
        blocked: null,
      },
    ],
  },

  // ── Daily Playlists ───────────────────────────────────────────────────────
  // Census walkthroughs (dp-walkthrough-1, dp-walkthrough-mel). Product pages:
  //   /dashboard · /dashboard/ · /dashboard?reconnectSpotify
  // Every dashboard payload arrives on ONE endpoint: POST /graphql. The whole
  // submission ledger resolves in a single round trip as data.allTrackSubmissions,
  // so the old "expand every card and scroll each table" instruction is no longer
  // how the rows are collected — it is a fallback only.
  dailyplaylists: {
    platform: 'dailyplaylists',
    items: [
      {
        role: 'songCards',
        label: 'Dashboard · song cards',
        required: true,
        hint: 'Step 1 — open the dashboard and wait for it to hydrate (about 15 seconds). The song list arrives in one response; you do not need to click anything.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'detailRows',
        label: 'Submission ledger',
        required: true,
        hint: 'Step 2 — stay on the dashboard until it has fully hydrated. The full submission ledger arrives in the same response as the song cards; the step reads "N of M" against the dashboard\'s own submission total and only completes when they agree.',
        satisfy: { kind: 'denominator', denominatorFrom: 'api' },
        blocked: null,
      },
      {
        role: 'headerStats',
        label: 'Dashboard totals (Songs / Submissions / Approved / Pending)',
        required: false,
        hint: 'Optional — the KPI tiles at the top of the dashboard capture with the song cards; no extra click. They also supply the denominator for the submission ledger.',
        satisfy: PRESENCE,
        blocked: null,
      },
    ],
  },

  // ── SubmitHub ─────────────────────────────────────────────────────────────
  // Census walkthrough (sh-walkthrough-1). Product pages recorded:
  //   /                                  (song list)
  //   /submissions                       (song list — identical render)
  //   /song/<slug>?view=campaigns        (per-song campaign stats)
  // The recorded DOM of the song list also carries ?view=activity and
  // ?view=results links on every row, so those tabs are proven affordances even
  // though the walkthrough did not open them.
  //
  // SubmitHub is a Meteor/DDP app: the only real data path is the WebSocket, so
  // roles carry a source badge (ws | dom | both). Rows merge into one keyed
  // store with DDP winning on conflict.
  //
  // NO /my-artists page and NO link to one appears anywhere in the census, so
  // that role is BLOCKED rather than prompting a page we cannot prove exists.
  submithub: {
    platform: 'submithub',
    items: [
      {
        role: 'songList',
        label: 'Submissions list',
        required: true,
        hint: 'Step 1 — open My Songs ▸ Songs (submithub.com/submissions, or the home page — both render the same list). It loads on its own.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'activityBlocks',
        label: 'Per-curator responses',
        required: true,
        hint: 'Step 2 — from the song list, click a song\'s "Responses" link (the row link ending ?view=activity) and scroll so every curator block renders. Repeat for each song. Neither lane declares a per-song response total, so the step reports how many blocks it read without claiming that is all of them.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'resultsStats',
        label: 'Song Results · popularity score',
        required: false,
        hint: 'Optional — from the song list, click a song\'s "Results" link (the row link ending ?view=results). It loads immediately, no scrolling needed.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'campaigns',
        label: 'Per-song campaign stats',
        required: false,
        hint: 'Optional — open a song\'s Campaigns tab (?view=campaigns). Popularity score, approval rate, credit totals and genre tags capture on load.',
        satisfy: PRESENCE,
        blocked: null,
      },
      {
        role: 'myArtists',
        label: 'My Artists overview',
        required: false,
        hint: 'Not capturable in this build — nothing to do here.',
        satisfy: PRESENCE,
        blocked: 'no My Artists page and no link to one was recorded anywhere in the 4A census; the shaper keeps the parser, but the checklist will not prompt a gesture the census cannot prove exists.',
      },
    ],
  },
};

/**
 * Get the checklist spec for a platform.
 * Returns null for unknown platforms (caller should treat as not capturable
 * via the passive-tier checklist).
 * @param {string} platformKey
 * @returns {PlatformSpec|null}
 */
function getSpec(platformKey) {
  const key = String(platformKey || '').toLowerCase();
  return SPECS[key] || null;
}

/**
 * List the platforms that have a passive-capture checklist spec.
 * @returns {string[]}
 */
function listPlatforms() {
  return Object.keys(SPECS);
}

/**
 * Flat list of every role declared anywhere in the spec, as
 * `{ platform, role, required, blocked }`. Used by the mechanical role
 * cross-check (tests/capture-roles.test.js) and by the guide-map builder.
 * @returns {Array<{platform:string, role:string, required:boolean, blocked:string|null}>}
 */
function allRoles() {
  const out = [];
  for (const [platform, spec] of Object.entries(SPECS)) {
    for (const item of spec.items) {
      out.push({
        platform,
        role: item.role,
        required: !!item.required,
        blocked: item.blocked || null,
      });
    }
  }
  return out;
}

module.exports = { getSpec, listPlatforms, allRoles, SPECS, SLOW_PART_EVERY_DAYS };
