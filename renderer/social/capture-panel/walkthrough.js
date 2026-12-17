// Capture panel — THE WALKTHROUGH (optimize-16 U13b, 2026-09-24).
//
// The ordered, plain-language steps the owner follows in the capture window,
// per platform. Each step names ONE place to go and one thing to do there, and
// lists the checklist roles (data kinds) that step feeds. panel.js turns this
// into the "what to do next" rail: the current step is the first required step
// whose required roles have not all been captured, and a step is ticked ONLY
// from the capture's own live role states (status.steps[].state) — never from
// this file and never from a click.
//
// PROVENANCE — every page, tab and control named below is taken from the hint
// text of the checklist spec (electron/internal-tier/observer/checklist-spec.js),
// which is itself grounded in the 4A census walkthroughs. Nothing here is a new
// gesture. The wording is shortened into an instruction; the spec's full hint
// still renders under "Run details".
//
// COVERAGE CONTRACT (tests/opt-u13b-walkthrough-model.test.js enforces it):
//   · every non-blocked spec role of every platform appears in exactly one step;
//   · a role listed here that the live run does not report is dropped at render
//     time (it is never shown as captured or as missing);
//   · a role the live run reports that this file does not list is NOT dropped —
//     panel.js appends it to an "Other data kinds" step with its own hint.
// So a drift between this file and the spec can make the guidance plainer, but
// it can never hide a data kind or claim one.
//
// Step fields: id (stable), title (the instruction — one line), detail (one or
// two plain sentences: the specifics that make the gesture work), optional
// note (a stated limit), optional caution (a limit of the capture SIGNAL that
// keeps a done step from reading as plainly done), optional recommended
// (true), roles.
// A step is REQUIRED when any of its roles is required on the live run; the
// other roles in a required step are captured by the same visit ("comes with
// this page") and never hold the step open.
//
// RECOMMENDED (optimize-16 Walk S, 2026-09-24) is a display tier, separate
// from `required` (which is the checklist spec's own gate on Finish & import).
// A step is marked `recommended: true` only when EVERY role it captures is
// audience demographics, or is data a main app screen already renders and
// would otherwise sit empty — verified against the actual read model/adapter,
// never assumed. It renders in the main numbered sequence, right after the
// required steps, labelled "Recommended", and never blocks Finish & import.
//   · apple.demographics — the owner flagged Apple age/gender specifically as
//     under-collected while buried in Optional extras (roles: gender, age).
//   · spotify.song-pages — song-stats/song-info/song-geo feed the release
//     detail screen's Discovery section and the Spotify source of its
//     Geography section (electron/v2/read-models/capture-extras-read-model.js
//     songStats/lifetime, renderer/social/adapters/release-geo-adapter.js —
//     confirmed wired, not aspirational).
// Every other optional step was checked against the same bar and left in
// Optional extras: Apple's own `milestones` role (insight cards) reads into
// `platform_milestones` and has a read-side hook
// (capture-extras-read-model.js loadPlatformMilestones /
// capture-extras-adapter.js's Today hook), but no view calls it yet — the
// adapter's own comment marks it `unwired: true` — so it is NOT shown on any
// screen and does not qualify. Amazon's `entityGeo` and Pandora's
// `spotlights` were checked the same way and are not read by any current
// view either.
//
// WHAT EACH STEP UNLOCKS (optimize-16 w2a1 u29, 2026-09-25; DESIGN-1.6 §5.8,
// DATA-BLUEPRINT §6.4). Every step carries exactly one of:
//   · unlocks: [{ screen, section }] — the screen section that reads what the
//     step saves ("Unlocks: Audience › Who");
//   · skip: true — no screen reads it in this version; the step says "Not
//     shown in this version, skip" and is never queued
//     (tests/walkthrough-unlocks.test.js). The wording is "shown", not
//     "saved": for some of these (Spotify Home) the capture does keep the
//     data, so "not saved" would be untrue.
// Presentation only: nothing here changes which pages the capture reads,
// what it keeps or when Finish & import is allowed.
//
// CAPTURE_ROLE_WORDS: owner words for each data kind, so "Last time you
// skipped: Gender, Age (Sep 21)" never prints a role id. Connections and the
// panel read the same words.
//
// Plain classic script, like guide-map.js: the panel CSP loads plain scripts
// only. It publishes two globals and does nothing else — no observation, no
// collection, no network. The renderer imports it for the same side effect
// (screens/connections/cx-walkthrough.js), so Connections and the capture
// window render one step list.
'use strict';

(function attachWalkthrough(scope) {
  if (!scope) return;
  // A limit stated rather than hidden (U13a coverage matrix, 2026-09-24): the
  // capture keeps these data kinds, but no screen in the app shows them yet.
  // Only steps whose EVERY role is in that position carry the note.
  var NOT_SHOWN = 'The capture keeps these, but the app does not show them yet — skip this unless you need them.';
  scope.CAPTURE_ROLE_WORDS = {
    spotify: {
      'stats:28d': '28-day figures', annotations: 'release-day markers', gender: 'gender', 'gender-by-age': 'age',
      locations: 'countries', 'top-cities': 'cities', 'catalog-view': 'song streams', 'stats:7d': '7-day figures',
      'stats:12mo': '12-month figures', 'audience-headlines': 'listener segments', 'release-engagement': 'release engagement',
      'releases-v2': 'release dates', 'song-playlists': 'song playlists', 'song-stats': 'song stats',
      'song-info': 'song lifetime totals', 'song-geo': 'song locations', 'home-metrics': 'Home tiles',
      'stream-sources': 'source of streams', 'song-sources': 'song sources of streams',
    },
    apple: {
      'kpi:l28': '4-week plays and listeners', playlists: 'playlist placements', regions: 'country names',
      territory: 'countries', city: 'cities', 'details:songs': 'song plays', gender: 'gender', age: 'age',
      'kpi:l7': 'last week', 'kpi:l56': 'past 8 weeks', 'kpi:l84': 'past 12 weeks', 'kpi:ytd': 'year to date',
      'kpi:ltd': 'lifetime', stations: 'radio station spins', 'song-geo': 'song locations', shazam: 'Shazam counts',
      milestones: 'milestone cards', 'details:albums': 'album plays',
    },
    amazon: {
      streams: 'streams', listeners: 'listeners', topAlbums: 'top albums', pitchAlbums: 'album pitch history',
      topTracks: 'top songs', streamSources: 'sources of streams', topCountries: 'top countries', fanTiers: 'fan tiers',
      entityGeo: 'song and album countries', alexaIndex: 'voice index', voiceRequests: 'voice requests',
      voiceActions: 'voice actions', featuredPlaylists: 'playlist and station features',
    },
    pandora: {
      'time-series': 'artist figures', events: 'tour dates', 'top-tracks': 'top tracks', zip3: 'audience map',
      catalog: 'track catalog', spotlights: 'lifetime spotlights', 'track-detail': 'track analytics',
      'track-sources': 'track sources',
    },
    groover: {
      bandStats: 'counters', tracks: 'tracks', campaigns: 'campaigns', responseFeed: 'all responses',
      submissionDetail: 'response details', perTrackView: 'per-track view',
    },
    dailyplaylists: { songCards: 'song cards', detailRows: 'submission ledger', headerStats: 'totals' },
    submithub: { songList: 'songs', activityBlocks: 'curator responses', resultsStats: 'popularity score', campaigns: 'campaigns', myArtists: 'My Artists overview' },
  };
  // ONE PROGRESS MODEL (DESIGN-1.6 §5.8 "Connections and runbooks render the
  // same step list"; optimize-16 w2a1i, 2026-09-25). The capture window and
  // Connections number steps with THIS function and nothing else:
  //   · required steps first, then recommended (or G-APPLE "needed") steps,
  //     each in walkthrough order, form ONE numbered sequence 1..M;
  //   · every other step (optional extras, and the "not shown in this
  //     version" skips) is unnumbered ("Extra").
  // It sets s.n (null for extras) and s.total (= M) on the objects passed in.
  scope.CAPTURE_NUMBER_STEPS = function numberSteps(steps) {
    var list = Array.isArray(steps) ? steps : [];
    var required = [];
    var recommended = [];
    var extras = [];
    for (var i = 0; i < list.length; i += 1) {
      var st = list[i];
      if (!st) continue;
      if (st.required) required.push(st);
      else if (st.recommended) recommended.push(st);
      else extras.push(st);
    }
    var main = required.concat(recommended);
    for (var j = 0; j < main.length; j += 1) { main[j].n = j + 1; main[j].total = main.length; }
    for (var k = 0; k < extras.length; k += 1) { extras[k].n = null; extras[k].total = main.length; }
    return { main: main, required: required, recommended: recommended, extras: extras, total: main.length };
  };

  // The checklist spec's REQUIRED roles per platform (non-blocked), mirrored
  // from electron/internal-tier/observer/checklist-spec.js so a screen with no
  // live run (Connections) marks the same steps required as the capture
  // window does from status.steps. tests/opt-w2a1i-u2a1-one-progress-model
  // .test.js fails the moment the two drift.
  scope.CAPTURE_REQUIRED_ROLES = {
    spotify: ['stats:28d', 'gender', 'gender-by-age', 'locations', 'top-cities', 'catalog-view'],
    apple: ['kpi:l28', 'territory', 'city', 'details:songs'],
    amazon: ['streams', 'listeners', 'topTracks'],
    // 1.9 C Task 10: top-tracks is optional (the Catalog step brings the same
    // songs); zip3 stays required, asked for once its map is 28 days old.
    pandora: ['time-series', 'zip3', 'catalog'],
    groover: ['bandStats', 'tracks', 'responseFeed'],
    dailyplaylists: ['songCards', 'detailRows'],
    submithub: ['songList', 'activityBlocks'],
  };

  scope.CAPTURE_WALKTHROUGH = {
    spotify: [
      {
        id: 'overview',
        unlocks: [{ screen: 'Audience', section: 'Listeners' }],
        title: 'Open Audience › Overview',
        detail: 'The 28-day view loads by itself — no clicks needed. Release-day markers come with it.',
        roles: ['stats:28d', 'annotations'],
      },
      {
        id: 'demographics',
        unlocks: [{ screen: 'Audience', section: 'Who' }],
        title: 'Open Audience › Demographics',
        detail: 'Age and gender load together in one go.',
        roles: ['gender', 'gender-by-age'],
      },
      {
        id: 'location',
        unlocks: [{ screen: 'Audience', section: 'Where' }],
        title: 'Open Audience › Location',
        detail: 'Countries and cities load together. Switch on “Show countries with less than 1%”, and scroll the Top cities list for ranks past the first page.',
        roles: ['locations', 'top-cities'],
      },
      {
        id: 'songs',
        unlocks: [{ screen: 'Music', section: 'Catalog' }],
        title: 'Open Music › Songs and scroll to the bottom',
        detail: 'Let the whole catalog load, then switch the time filter to “All time” and let it reload. Both views are kept.',
        roles: ['catalog-view'],
      },
      {
        id: 'ranges',
        unlocks: [{ screen: 'Audience', section: 'Listeners' }],
        title: 'On Audience › Overview, switch the range to Last 7 days, then Last 12 months',
        detail: 'Each range lands on its own: 7 days gives the weekly change, 12 months the yearly totals.',
        roles: ['stats:7d', 'stats:12mo'],
      },
      {
        id: 'segments',
        unlocks: [{ screen: 'Audience', section: 'Listeners' }],
        title: 'Open Audience › Segments',
        detail: 'Let it settle — it holds the active / previously active / programmed listener mix.',
        roles: ['audience-headlines'],
      },
      {
        id: 'release-engagement',
        skip: true,
        title: 'Open Audience › Release engagement and pick a release',
        detail: 'Pick each release you want covered from the dropdown.',
        roles: ['release-engagement'],
      },
      {
        id: 'releases',
        unlocks: [{ screen: 'Music', section: 'Catalog' }],
        title: 'Open Music › Releases',
        detail: 'Captures each release’s type and first-release date.',
        roles: ['releases-v2'],
      },
      {
        id: 'song-playlists',
        unlocks: [{ screen: 'Music', section: 'Playlists' }],
        title: 'Open a song, then its Playlists tab',
        detail: 'Repeat for each song you want covered — there is no bulk export.',
        roles: ['song-playlists'],
      },
      {
        id: 'song-pages',
        unlocks: [{ screen: 'Music', section: 'Release › Who and where' }],
        title: 'Open a song’s Stats and Location tabs',
        detail: 'Stats gives the song’s windowed figures and lifetime total; Location gives its countries, cities and country timeline. Repeat per song. These fill the release’s Discovery section and the Spotify source in its Geography.',
        recommended: true,
        roles: ['song-stats', 'song-info', 'song-geo'],
      },
      {
        id: 'home',
        skip: true,
        title: 'Open Home',
        detail: 'The headline tiles capture when the page loads.',
        note: NOT_SHOWN,
        roles: ['home-metrics'],
      },
    ],

    apple: [
      {
        id: 'trends',
        unlocks: [{ screen: 'Audience', section: 'Listeners' }],
        title: 'Open Trends and set the range to 4 Weeks',
        detail: 'The plays and listeners tiles load with the page; playlist placements and region names come with it.',
        roles: ['kpi:l28', 'playlists', 'regions'],
      },
      {
        id: 'places',
        unlocks: [{ screen: 'Audience', section: 'Where' }],
        title: 'Set the range to Lifetime, then open Places',
        detail: 'Countries and cities load together in one go. Countries only arrive under the Lifetime range, so set it first.',
        roles: ['territory', 'city'],
      },
      {
        id: 'songs',
        unlocks: [{ screen: 'Music', section: 'Catalog' }],
        title: 'Open Your Music › Songs, click See All, and scroll to the bottom',
        detail: 'Set the range to Lifetime first for lifetime per-song totals. The page says how many songs there are, so a short scroll shows “N of M”.',
        roles: ['details:songs'],
      },
      {
        id: 'demographics',
        unlocks: [{ screen: 'Audience', section: 'Who' }],
        title: 'On Trends, pick every value in Gender, then every band in Age',
        detail: 'Both controls sit in the top-right row of Trends. Each pick is one reading, and the split is worked out from the picks you make — so pick EVERY gender value in turn (Male, Female, Unknown) and every age band (under 18, 18–24 … 65+). Picking only Male would read as 100% male.',
        // The run reports ONE signal per role, not one per value picked, so the
        // panel cannot tell a full walk from a single pick. It says so instead
        // of ticking the step as plainly done (U13a coverage matrix gap 3).
        caution: 'The panel sees that a reading arrived, not how many values you picked — make sure every Gender value and every Age band was picked before you finish.',
        recommended: true,
        roles: ['gender', 'age'],
      },
      {
        id: 'ranges',
        unlocks: [{ screen: 'Audience', section: 'Listeners' }],
        title: 'On Trends, step through the other ranges',
        detail: 'Last Week, Past 8 Weeks, Past 12 Weeks, Year to Date and Lifetime each land on their own. The artist’s radio station spins only arrive under Lifetime; a song’s own spins come from that song’s page.',
        roles: ['kpi:l7', 'kpi:l56', 'kpi:l84', 'kpi:ytd', 'kpi:ltd', 'stations'],
      },
      {
        id: 'song-page',
        unlocks: [{ screen: 'Music', section: 'Release › Who and where' }],
        title: 'With the range on Lifetime, open a song in Your Music',
        detail: 'Let its map load for the song’s own countries and cities — one song per visit, so repeat per song. The song’s radio station spins, Shazam counts and milestone cards come with it.',
        roles: ['song-geo', 'shazam', 'milestones'],
      },
      {
        id: 'album-page',
        skip: true,
        title: 'Open an album in Your Music',
        detail: 'The album grid says how many albums there are, so a short scroll shows “N of M”.',
        roles: ['details:albums'],
      },
    ],

    amazon: [
      {
        id: 'overview',
        unlocks: [{ screen: 'Audience', section: 'Listeners' }],
        title: 'Open Overview in a dated range, then Last 3 Years',
        detail: 'Pick a dated window (for example Last 28 Days), then Last 3 Years (the widest choice in the range menu). Both readings are kept; one range alone leaves streams and listeners partly captured. Top albums and album-pitch history come with the page.',
        roles: ['streams', 'listeners', 'topAlbums', 'pitchAlbums'],
      },
      {
        id: 'top-songs',
        unlocks: [{ screen: 'Music', section: 'Catalog' }],
        title: 'Open Songs in a dated range, then Last 3 Years',
        detail: 'Open Songs in the left menu (Top Songs, with streams per song), once in a dated range and once in Last 3 Years.',
        roles: ['topTracks'],
      },
      {
        id: 'sources',
        unlocks: [{ screen: 'Audience', section: 'How they arrive' }],
        title: 'On Overview, scroll to Source of Streams in a dated range and Last 3 Years',
        detail: 'Stations, Amazon playlists, user libraries and search — once in a dated range, once in Last 3 Years.',
        roles: ['streamSources'],
      },
      {
        id: 'countries',
        unlocks: [{ screen: 'Audience', section: 'Where' }],
        title: 'Open Fans, then See All on Top Countries',
        detail: 'There is no Countries tab: Top Countries sits on the Fans page. One range is enough; Last 24 Hours has no countries.',
        roles: ['topCountries'],
      },
      {
        id: 'fans',
        skip: true,
        title: 'Open Fans on any range except Last 24 Hours',
        detail: 'Fans and Superfans show here; fan counts are absent in the 24-hour window.',
        roles: ['fanTiers'],
      },
      {
        id: 'entity',
        skip: true,
        title: 'Open a song or an album from Songs',
        detail: 'Its own country breakdown is captured separately from the artist-level one.',
        roles: ['entityGeo'],
      },
      {
        id: 'voice',
        unlocks: [{ screen: 'Music', section: 'Release' }],
        title: 'Open Voice, then step to Last 3 Years',
        detail: 'The Daily Voice Index, Total Voice Requests and the request details load on open; Last 3 Years gives the fullest history.',
        roles: ['alexaIndex', 'voiceRequests', 'voiceActions'],
      },
      {
        id: 'programming',
        skip: true,
        title: 'Open Programming',
        detail: 'Featured in Playlists and Featured in Stations (use See All on either list).',
        roles: ['featuredPlaylists'],
      },
    ],

    pandora: [
      {
        id: 'insights',
        unlocks: [{ screen: 'Audience', section: 'Listeners' }],
        title: 'Open Insights and click each of the five ranges',
        detail: '28 days loads by itself; then click 90 days, 365 days, Quarter and Year To Date. There is no 7-day or lifetime range here. Tour dates come with the page.',
        roles: ['time-series', 'events'],
      },
      {
        id: 'top-tracks',
        // 1.9 C Task 10 (R89 M-4): optional, and no screen reads it (the
        // Catalog step brings the same songs), so it claims no unlock.
        skip: true,
        title: 'Scroll Insights down to Top Tracks',
        detail: 'The list loads when it comes into view.',
        note: 'The Catalog step brings the same songs, so this one is optional.',
        roles: ['top-tracks'],
      },
      {
        id: 'map',
        unlocks: [{ screen: 'Audience', section: 'Where' }],
        title: 'Keep scrolling Insights to the Audience Map',
        detail: 'The US map is below the fold and loads when you reach it.',
        roles: ['zip3'],
      },
      {
        id: 'catalog',
        unlocks: [{ screen: 'Music', section: 'Catalog' }],
        title: 'Open Catalog and click each of the five ranges',
        detail: 'Let the full track grid load, then click 28 days, 90 days, 365 days, Quarter and Year To Date. Each range is kept separately.',
        roles: ['catalog'],
      },
      {
        id: 'spotlights',
        skip: true,
        title: 'On Insights, find the Spotlights block',
        detail: 'It is the only source of true lifetime streams and station adds — without it those stay empty rather than guessed.',
        roles: ['spotlights'],
      },
      {
        id: 'track-page',
        unlocks: [{ screen: 'Music', section: 'Release › Who and where' }],
        title: 'Open a track from Catalog and scroll through it',
        detail: 'Let the Top Line cards load, then scroll to Track Analytics and Source Breakdown. Repeat for each track you want covered.',
        roles: ['track-detail', 'track-sources'],
      },
    ],

    groover: [
      {
        id: 'dashboard',
        unlocks: [{ screen: 'Music', section: 'Pitching' }],
        title: 'Open the Band dashboard and wait for the counters',
        detail: 'Responses, shares, promises to share and asks to know more load at the top; the track list and campaigns come with the page.',
        roles: ['bandStats', 'tracks', 'campaigns'],
      },
      {
        id: 'responses',
        unlocks: [{ screen: 'Music', section: 'Pitching' }],
        title: 'Scroll All Responses until it stops loading',
        detail: 'Use the full list, not a per-track filter. It loads 20 at a time and shows “N of M” until every page is in.',
        roles: ['responseFeed'],
      },
      {
        id: 'response-detail',
        unlocks: [{ screen: 'Music', section: 'Pitching' }],
        title: 'Open a response and scroll to the bottom',
        detail: 'Gives the full feedback and rating criteria. Repeat for each response you want covered.',
        roles: ['submissionDetail'],
      },
      {
        id: 'track',
        unlocks: [{ screen: 'Music', section: 'Pitching' }],
        title: 'Click a track in the left sidebar',
        detail: 'Wait for the track header to load. Repeat for each track you want covered.',
        roles: ['perTrackView'],
      },
    ],

    dailyplaylists: [
      {
        id: 'dashboard',
        unlocks: [{ screen: 'Music', section: 'Pitching' }],
        title: 'Open the dashboard and wait about 15 seconds',
        detail: 'The song cards, the full submission ledger and the totals at the top all arrive in one load. Nothing to click.',
        roles: ['songCards', 'detailRows', 'headerStats'],
      },
    ],

    submithub: [
      {
        id: 'songs',
        unlocks: [{ screen: 'Music', section: 'Pitching' }],
        title: 'Open My Songs › Songs',
        detail: 'The submissions list loads by itself (the home page shows the same list).',
        roles: ['songList'],
      },
      {
        id: 'responses',
        unlocks: [{ screen: 'Music', section: 'Pitching' }],
        title: 'Open a song’s Responses and scroll every curator block into view',
        detail: 'Use the “Responses” link on the song’s row. Repeat for each song. No total is given, so this counts what it read without calling it all.',
        roles: ['activityBlocks'],
      },
      {
        id: 'results',
        unlocks: [{ screen: 'Music', section: 'Pitching' }],
        title: 'Open a song’s Results',
        detail: 'The popularity score loads immediately.',
        roles: ['resultsStats'],
      },
      {
        id: 'campaigns',
        unlocks: [{ screen: 'Music', section: 'Pitching' }],
        title: 'Open a song’s Campaigns tab',
        detail: 'Approval rate, credits and genre tags load on open.',
        roles: ['campaigns'],
      },
    ],
  };
}(typeof window !== 'undefined' ? window : null));
