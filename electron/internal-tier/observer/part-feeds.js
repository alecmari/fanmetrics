'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// What each capture part feeds (1.9 Plan C, Task 10 — C13, C4, D24).
//
// Written from docs/CAPTURE-PART-TRACE-2026-11.md, which traces every part
// from the import table it writes, through the read models, to the screens
// that show it (file:line for each). One entry per part the spec asks for
// (blocked parts are not asked for, so they have none):
//
//   PART_FEEDS[platform][role] = {
//     feeds:     ['Screen › section', ...],  // [] when nothing on screen shows it
//     skipMeans: 'One plain sentence: what a run without this part leaves.',
//   }
//
// Slow parts (checklist-spec.js `everyDays`) are asked for only once their
// last good capture is EVERY_DAYS old:
//
//   isAskedFor(item, { lastGoodDaysAgo })  -> boolean
//   dueInDays(item, { lastGoodDaysAgo })   -> number | null
//   slowParts(platform)                    -> spec items with everyDays
//
// Pure: no Electron, no database, no clock.
// ─────────────────────────────────────────────────────────────────────────────

const { getSpec, SLOW_PART_EVERY_DAYS } = require('./checklist-spec');

const EVERY_DAYS = SLOW_PART_EVERY_DAYS;

const NOTHING = 'Nothing on screen changes: no screen shows this part yet.';

const PART_FEEDS = Object.freeze({
  spotify: {
    'stats:28d': { feeds: ['Today', 'Audience › Listeners'], skipMeans: 'Today and Listeners would have no new 28-day figures, so Save needs this part.' },
    'stats:7d': { feeds: [], skipMeans: NOTHING },
    'stats:12mo': { feeds: [], skipMeans: NOTHING },
    gender: { feeds: ['Audience › Who (gender)'], skipMeans: 'Gender shares would go blank until the next run with them, so Save needs this part.' },
    'gender-by-age': { feeds: ['Audience › Who (age)'], skipMeans: 'Age shares would go blank until the next run with them, so Save needs this part.' },
    locations: { feeds: ['Audience › Where (countries)'], skipMeans: 'Country numbers stay at the last capture\'s date.' },
    'top-cities': { feeds: ['Audience › Where (cities)'], skipMeans: 'City numbers stay at the last capture\'s date.' },
    'catalog-view': { feeds: ['Music › Catalog', 'Music › Release'], skipMeans: 'Song numbers would not move, and the song pages have nothing to join onto, so Save needs this part.' },
    'audience-headlines': { feeds: ['Audience › Listeners'], skipMeans: 'The listener segment mix goes blank until the next run with it.' },
    'releases-v2': { feeds: ['Music › Catalog'], skipMeans: 'Release types and first-release dates stay as they were.' },
    'song-playlists': { feeds: ['Music › Playlists'], skipMeans: 'The playlists a song is on stay as the last capture left them.' },
    'song-geo': { feeds: ['Music › Release › Who and where'], skipMeans: 'Where a song is heard stays as the last capture left it.' },
    'song-stats': { feeds: ['Music › Release › Discovery'], skipMeans: 'A song\'s discovery figures stay as the last capture left them.' },
    'song-info': { feeds: ['Music › Release › Discovery'], skipMeans: 'A song\'s discovery figures stay as the last capture left them.' },
    'home-metrics': { feeds: [], skipMeans: NOTHING },
    annotations: { feeds: [], skipMeans: NOTHING },
    'release-engagement': { feeds: [], skipMeans: NOTHING },
  },
  apple: {
    'kpi:l28': { feeds: ['Today', 'Audience › Listeners'], skipMeans: 'Today and Listeners would have no new 4-week figures, so Save needs this part.' },
    'kpi:l7': { feeds: ['Music › Catalog'], skipMeans: '7-day song plays stay as the last capture left them.' },
    'kpi:l56': { feeds: [], skipMeans: NOTHING },
    'kpi:l84': { feeds: [], skipMeans: NOTHING },
    'kpi:ltd': { feeds: ['Music › Catalog'], skipMeans: 'Lifetime song plays stay as the last capture left them.' },
    'kpi:ytd': { feeds: [], skipMeans: NOTHING },
    territory: { feeds: ['Audience › Where (countries)'], skipMeans: 'Apple country numbers would not move, so Save needs this part.' },
    city: { feeds: ['Audience › Where (cities)'], skipMeans: 'Apple city numbers would not move, so Save needs this part.' },
    'details:songs': { feeds: ['Music › Catalog', 'Music › Release'], skipMeans: 'Song numbers would not move, so Save needs this part.' },
    milestones: { feeds: ['Today › Milestones', 'Music › Catalog'], skipMeans: 'Milestones and release artwork stay as the last capture left them.' },
    'song-geo': { feeds: ['Music › Release › Who and where'], skipMeans: 'Where a song is heard stays as the last capture left it.' },
    playlists: { feeds: [], skipMeans: NOTHING },
    stations: { feeds: [], skipMeans: NOTHING },
    'details:albums': { feeds: ['Music › Release › Discovery'], skipMeans: 'Album figures stay as the last capture left them.' },
    shazam: { feeds: ['Music › Release › Discovery'], skipMeans: 'Shazam counts stay as the last capture left them.' },
    regions: { feeds: [], skipMeans: NOTHING },
    gender: { feeds: ['Audience › Who (gender)'], skipMeans: 'Apple gender shares stay as the last capture left them.' },
    age: { feeds: ['Audience › Who (age)'], skipMeans: 'Apple age shares stay as the last capture left them.' },
  },
  amazon: {
    streams: { feeds: ['Today', 'Audience › Listeners', 'Audience › How they arrive'], skipMeans: 'Today and Listeners would have no new figures, so Save needs this part.' },
    listeners: { feeds: ['Today', 'Audience › Listeners', 'Audience › How they arrive'], skipMeans: 'Today and Listeners would have no new figures, so Save needs this part.' },
    topTracks: { feeds: ['Music › Catalog'], skipMeans: 'Song numbers would not move, so Save needs this part.' },
    streamSources: { feeds: ['Audience › How they arrive'], skipMeans: 'Where streams come from stays as the last capture left it.' },
    topCountries: { feeds: ['Audience › Where (countries)'], skipMeans: 'Country numbers stay at the last capture\'s date.' },
    fanTiers: { feeds: [], skipMeans: NOTHING },
    topAlbums: { feeds: ['Music › Catalog'], skipMeans: 'Album numbers stay as the last capture left them.' },
    entityGeo: { feeds: [], skipMeans: NOTHING },
    alexaIndex: { feeds: ['Music › Release'], skipMeans: 'The voice signals stay as the last capture left them.' },
    voiceRequests: { feeds: ['Music › Release'], skipMeans: 'The voice signals stay as the last capture left them.' },
    voiceActions: { feeds: ['Music › Release'], skipMeans: 'The voice signals stay as the last capture left them.' },
    featuredPlaylists: { feeds: [], skipMeans: NOTHING },
    pitchAlbums: { feeds: [], skipMeans: NOTHING },
  },
  pandora: {
    'time-series': { feeds: ['Today', 'Audience › Listeners'], skipMeans: 'Today and Listeners would have no new figures, so Save needs this part.' },
    'top-tracks': { feeds: [], skipMeans: 'Nothing changes on screen: the Catalog step brings the same songs.' },
    zip3: { feeds: ['Audience › Where (Pandora map)'], skipMeans: 'The Pandora map stays at the last capture\'s date.' },
    catalog: { feeds: ['Music › Catalog', 'Music › Release'], skipMeans: 'Song numbers would not move, so Save needs this part.' },
    spotlights: { feeds: ['Today'], skipMeans: 'Lifetime streams stay as the last capture left them.' },
    'track-sources': { feeds: ['Music › Release › Who and where'], skipMeans: 'Where a song\'s streams come from stays as the last capture left it.' },
    'track-detail': { feeds: ['Music › Release'], skipMeans: 'A song\'s detail stays as the last capture left it.' },
    events: { feeds: [], skipMeans: NOTHING },
  },
  groover: {
    bandStats: { feeds: ['Music › Pitching'], skipMeans: 'Pitching totals would not move, so Save needs this part.' },
    tracks: { feeds: ['Music › Pitching'], skipMeans: 'Responses read from the page would have no song titles, so Save needs this part.' },
    responseFeed: { feeds: ['Music › Pitching'], skipMeans: 'New responses would not come in, so Save needs this part.' },
    campaigns: { feeds: ['Music › Pitching'], skipMeans: 'Some responses read from the page may have no song title.' },
    submissionDetail: { feeds: ['Music › Pitching'], skipMeans: 'Curator feedback stays as the last capture left it.' },
    perTrackView: { feeds: ['Music › Pitching'], skipMeans: 'Some responses read from the page may have no song title.' },
  },
  dailyplaylists: {
    songCards: { feeds: ['Music › Pitching'], skipMeans: 'Song summaries would not move, so Save needs this part.' },
    detailRows: { feeds: ['Music › Pitching', 'Music › Playlists'], skipMeans: 'Placements and playlist sizes would not move, so Save needs this part.' },
    headerStats: { feeds: ['Music › Pitching'], skipMeans: 'Daily Playlists totals stay as the last capture left them.' },
  },
  submithub: {
    songList: { feeds: ['Music › Pitching'], skipMeans: 'Pitches would not move, so Save needs this part.' },
    activityBlocks: { feeds: ['Music › Pitching'], skipMeans: 'New responses would not come in, so Save needs this part.' },
    resultsStats: { feeds: ['Music › Pitching'], skipMeans: 'SubmitHub totals stay as the last capture left them.' },
    campaigns: { feeds: ['Music › Pitching'], skipMeans: 'Campaign figures stay as the last capture left them.' },
  },
});

/** { feeds, skipMeans } for a part, or null for one the table does not name. */
function feedsOf(platform, role) {
  const site = PART_FEEDS[platform];
  if (!site || !Object.prototype.hasOwnProperty.call(site, role)) return null;
  return site[role];
}

function everyDaysOf(item) {
  const n = item && item.everyDays;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

/** The spec items of a site that are slow parts (have everyDays). */
function slowParts(platform) {
  let spec;
  try { spec = getSpec(platform); } catch (_) { return []; }
  if (!spec || !Array.isArray(spec.items)) return [];
  return spec.items.filter((i) => !i.blocked && i.required && everyDaysOf(i) !== null);
}

function knownAge(lastGoodDaysAgo) {
  return typeof lastGoodDaysAgo === 'number' && Number.isFinite(lastGoodDaysAgo) && lastGoodDaysAgo >= 0
    ? lastGoodDaysAgo : null;
}

/**
 * Is this part asked for (required) on this run? A plain required part always
 * is; an optional or blocked part never is. A slow part is asked for once its
 * last good capture is everyDays old — and whenever its age is unknown (no
 * history, or a date after today), exactly as before it was slow.
 */
function isAskedFor(item, { lastGoodDaysAgo } = {}) {
  if (!item || item.blocked || !item.required) return false;
  const every = everyDaysOf(item);
  if (every === null) return true;
  const age = knownAge(lastGoodDaysAgo);
  if (age === null) return true;
  return age >= every;
}

/** Days until a slow part that is not due is asked for again; null otherwise. */
function dueInDays(item, { lastGoodDaysAgo } = {}) {
  if (isAskedFor(item, { lastGoodDaysAgo })) return null;
  const every = everyDaysOf(item);
  const age = knownAge(lastGoodDaysAgo);
  if (every === null || age === null) return null;
  return Math.max(1, Math.ceil(every - age));
}

module.exports = { PART_FEEDS, EVERY_DAYS, feedsOf, slowParts, isAskedFor, dueInDays };
