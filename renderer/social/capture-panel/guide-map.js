// Capture panel — GUIDE MAP SEED (PORT unit CAP-GUIDANCE).
//
// Page grouping for the capture checklist: which platform pages exist, and
// which checklist roles each page can feed. Consumed by panel.js to render the
// `On this page / Still needed / Not asked for` grouping (audit A355).
//
// PROVENANCE — read this before editing.
//   Transcribed mechanically from the APPROVED design contract's own inlined
//   GUIDE_MAP:
//     .claude/worktrees/capture-rewrite/mockups/capture/capture-panel.html:102
//   which the mockup documents as generated from the owner's recorded 4A
//   census by `ops/4a-census/tools/build-guide-map.js` and then stripped of
//   every metric value, every visit count, every evidence string and every real
//   entity id before being committed. The census source is NOT in this checkout,
//   so this file carries ONLY the mappings the contract itself demonstrates —
//   nothing here was inferred, guessed, or extended.
//
//   Fields carried: page id, display label, breadcrumb, templated url pattern
//   ({id} = an opaque path segment), and the role ids the page can feed.
//   Fields deliberately dropped: per-item `directions` and `required` — both
//   already travel on the live status DTO (step.hint / step.required), and a
//   second copy could drift out of sync with the run and lie.
//
// HONESTY CONTRACT (binding on any future edit): a page token that this map
// does not know renders the UNGROUPED checklist with a typed "page not in the
// guide map" line. It must NEVER be attributed to a nearby page. No synthesis.
//
// Plain classic script (the panel's CSP forbids inline script and the panel
// document loads plain scripts only). It publishes one global and does nothing
// else — no observation, no collection, no network.
'use strict';

(function attachGuideMap(scope) {
  if (!scope) return;
  scope.CAPTURE_GUIDE_MAP = {
    "spotify": {
      "label": "Spotify for Artists",
      "host": "artists.spotify.com",
      "pages": [
        {
          "id": "spotify--artists-spotify-com-c-artist-id-home",
          "label": "Home",
          "crumb": "Home",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/home",
          "roles": [
            "home-metrics"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-music-releases",
          "label": "Releases",
          "crumb": "Music ▸ Releases",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/music/releases",
          "roles": [
            "releases-v2"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-music-songs",
          "label": "Songs",
          "crumb": "Music ▸ Songs",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/music/songs",
          "roles": [
            "catalog-view"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-music-songs-time-filter",
          "label": "Songs (time-filter)",
          "crumb": "Music ▸ Songs · ?time-filter",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/music/songs?time-filter",
          "roles": [
            "catalog-view"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-song-id-stats",
          "label": "Overview",
          "crumb": "Song ▸ Overview",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/song/{id}/stats",
          "roles": [
            "song-info",
            "song-stats"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-song-id-stats-fromdate-metric-todate",
          "label": "Overview (fromDate, metric, toDate)",
          "crumb": "Song ▸ Overview · ?fromDate&metric&toDate",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/song/{id}/stats?fromDate&metric&toDate",
          "roles": [
            "song-stats"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-song-id-location",
          "label": "Location",
          "crumb": "Song ▸ Location",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/song/{id}/location",
          "roles": [
            "song-geo"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-song-id-playlists",
          "label": "Playlists",
          "crumb": "Song ▸ Playlists",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/song/{id}/playlists",
          "roles": [
            "song-playlists"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-audience-stats",
          "label": "Overview",
          "crumb": "Audience ▸ Overview",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/audience/stats",
          "roles": [
            "stats:28d",
            "annotations",
            "audience-headlines"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-audience-stats-fromdate-metric-todate",
          "label": "Overview (fromDate, metric, toDate)",
          "crumb": "Audience ▸ Overview · ?fromDate&metric&toDate",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/audience/stats?fromDate&metric&toDate",
          "roles": [
            "stats:28d",
            "annotations",
            "stats:12mo",
            "stats:7d"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-audience-segments",
          "label": "Segments",
          "crumb": "Audience ▸ Segments",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/audience/segments",
          "roles": [
            "audience-headlines"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-audience-demographic",
          "label": "Demographics",
          "crumb": "Audience ▸ Demographics",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/audience/demographic",
          "roles": [
            "gender",
            "gender-by-age"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-audience-location",
          "label": "Location",
          "crumb": "Audience ▸ Location",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/audience/location",
          "roles": [
            "locations",
            "top-cities"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-audience-release-engagement",
          "label": "Release Engagement",
          "crumb": "Audience ▸ Release Engagement",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/audience/release-engagement",
          "roles": [
            "release-engagement"
          ]
        },
        {
          "id": "spotify--artists-spotify-com-c-artist-id-audience-release-engagement-id-country",
          "label": "Release Engagement (country)",
          "crumb": "Audience ▸ Release Engagement · ?country",
          "urlPattern": "https://artists.spotify.com/c/artist/{id}/audience/release-engagement/{id}?country",
          "roles": [
            "release-engagement"
          ]
        }
      ]
    },
    "apple": {
      "label": "Apple Music for Artists",
      "host": "artists.apple.com",
      "pages": [
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-period",
          "label": "Home (period)",
          "crumb": "Home · ?period",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}?period",
          "roles": [
            "city",
            "details:songs",
            "kpi:l28",
            "kpi:l56",
            "kpi:l7",
            "kpi:l84",
            "kpi:ltd",
            "kpi:ytd",
            "milestones",
            "playlists",
            "shazam"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-trends-period-sortkey-sortorder",
          "label": "Trends (period, sortKey, sortOrder)",
          "crumb": "Trends · ?period&sortKey&sortOrder",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/trends?period&sortKey&sortOrder",
          "roles": [
            "kpi:ltd",
            "playlists",
            "regions",
            "stations"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-trends-annotationsvisible-groupby-measure-period-sortkey-sortorder-zoom",
          "label": "Trends (annotationsVisible, groupBy, measure, period, sortKey, sortOrder, zoom)",
          "crumb": "Trends · ?annotationsVisible&groupBy&measure&period&sortKey&sortOrder&zoom",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/trends?annotationsVisible&groupBy&measure&period&sortKey&sortOrder&zoom",
          "roles": [
            "kpi:ltd",
            "playlists"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-trends-annotationsvisible-filter-groupby-measure-period-rows-sortkey-sorto",
          "label": "Trends (annotationsVisible, filter, groupBy, measure, period, rows, sortKey, sortOrder, zoom)",
          "crumb": "Trends · ?annotationsVisible&filter&groupBy&measure&period&rows&sortKey&sortOrder&zoom",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/trends?annotationsVisible&filter&groupBy&measure&period&rows&sortKey&sortOrder&zoom",
          "roles": [
            "kpi:ltd",
            "playlists",
            "regions"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-places-period",
          "label": "Places (period)",
          "crumb": "Places · ?period",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/places?period",
          "roles": [
            "city",
            "kpi:l28",
            "territory",
            "kpi:ltd",
            "milestones"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-places-all-territories-period",
          "label": "Territories (period)",
          "crumb": "Places ▸ All ▸ Territories · ?period",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/places/all/territories?period",
          "roles": [
            "city",
            "kpi:l28",
            "territory",
            "kpi:ltd"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-places-all-cities-period",
          "label": "Cities (period)",
          "crumb": "Places ▸ All ▸ Cities · ?period",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/places/all/cities?period",
          "roles": [
            "city",
            "kpi:l28",
            "kpi:ltd"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-your-music-period",
          "label": "Your Music (period)",
          "crumb": "Your Music · ?period",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/your-music?period",
          "roles": [
            "details:songs",
            "details:albums",
            "shazam"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-your-music-songs-period-sortkey-sortorder",
          "label": "Songs (period, sortKey, sortOrder)",
          "crumb": "Your Music ▸ Songs · ?period&sortKey&sortOrder",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/your-music/songs?period&sortKey&sortOrder",
          "roles": [
            "details:songs"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-your-music-song-id-period-sortkey-sortorder",
          "label": "Song (period, sortKey, sortOrder)",
          "crumb": "Your Music ▸ Song · ?period&sortKey&sortOrder",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/your-music/song/{id}?period&sortKey&sortOrder",
          "roles": [
            "details:songs",
            "kpi:l28",
            "milestones",
            "playlists",
            "shazam",
            "song-geo"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-trends-filter-groupby-measure-period-sortkey-sortorder-zoom",
          "label": "Trends (filter, groupBy, measure, period, sortKey, sortOrder, zoom)",
          "crumb": "Trends · ?filter&groupBy&measure&period&sortKey&sortOrder&zoom",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/trends?filter&groupBy&measure&period&sortKey&sortOrder&zoom",
          "roles": [
            "kpi:ltd",
            "playlists",
            "regions",
            "song-geo",
            "stations"
          ]
        },
        {
          "id": "apple--artists-apple-com-ui-measure-artist-id-your-music-album-id-period-sortkey-sortorder",
          "label": "Album (period, sortKey, sortOrder)",
          "crumb": "Your Music ▸ Album · ?period&sortKey&sortOrder",
          "urlPattern": "https://artists.apple.com/ui/measure/artist/ami:identity:{id}/your-music/album/{id}?period&sortKey&sortOrder",
          "roles": [
            "details:songs",
            "kpi:l28",
            "details:albums",
            "milestones",
            "playlists",
            "song-geo"
          ]
        }
      ]
    },
    "amazon": {
      "label": "Amazon Music for Artists",
      "host": "artists.amazon.com",
      "pages": [
        {
          "id": "amazon--artists-amazon-com-reports-overview",
          "label": "Overview",
          "crumb": "Reports ▸ Overview",
          "urlPattern": "https://artists.amazon.com/reports/overview",
          "roles": [
            "listeners",
            "streams",
            "topTracks",
            "fanTiers",
            "pitchAlbums",
            "streamSources",
            "topAlbums"
          ]
        },
        {
          "id": "amazon--artists-amazon-com-reports-album-entity",
          "label": "One release",
          "crumb": "Reports ▸ Album ▸ One release",
          "urlPattern": "https://artists.amazon.com/reports/album/{asin}",
          "roles": [
            "listeners",
            "streams",
            "topTracks",
            "entityGeo",
            "topCountries"
          ]
        },
        {
          "id": "amazon--artists-amazon-com-reports-song-entity",
          "label": "One release",
          "crumb": "Reports ▸ Song ▸ One release",
          "urlPattern": "https://artists.amazon.com/reports/song/{asin}",
          "roles": [
            "listeners",
            "streams",
            "topTracks",
            "entityGeo",
            "featuredPlaylists",
            "streamSources",
            "topCountries"
          ]
        },
        {
          "id": "amazon--artists-amazon-com-reports-songs",
          "label": "Songs",
          "crumb": "Reports ▸ Songs",
          "urlPattern": "https://artists.amazon.com/reports/songs",
          "roles": [
            "topTracks",
            "topAlbums"
          ]
        },
        {
          "id": "amazon--artists-amazon-com-reports-fans",
          "label": "Fans",
          "crumb": "Reports ▸ Fans (Top Countries ▸ See All)",
          "urlPattern": "https://artists.amazon.com/reports/fans",
          "roles": [
            "listeners",
            "fanTiers",
            "topCountries"
          ]
        },
        {
          "id": "amazon--artists-amazon-com-reports-voice",
          "label": "Voice",
          "crumb": "Reports ▸ Voice",
          "urlPattern": "https://artists.amazon.com/reports/voice",
          "roles": [
            "alexaIndex",
            "voiceActions",
            "voiceRequests"
          ]
        },
        {
          "id": "amazon--artists-amazon-com-reports-programming",
          "label": "Programming",
          "crumb": "Reports ▸ Programming",
          "urlPattern": "https://artists.amazon.com/reports/programming",
          "roles": [
            "featuredPlaylists"
          ]
        }
      ]
    },
    "pandora": {
      "label": "Pandora AMP",
      "host": "amp.pandora.com",
      "pages": [
        {
          "id": "pandora--amp-pandora-com-creator-id-insights",
          "label": "Insights",
          "crumb": "Insights",
          "urlPattern": "https://amp.pandora.com/creator/{id}/insights",
          "roles": [
            "time-series",
            "top-tracks",
            "zip3",
            "events",
            "spotlights"
          ]
        },
        {
          "id": "pandora--amp-pandora-com-creator-id-catalog",
          "label": "Catalog",
          "crumb": "Catalog",
          "urlPattern": "https://amp.pandora.com/creator/{id}/catalog",
          "roles": [
            "catalog"
          ]
        },
        {
          "id": "pandora--amp-pandora-com-creator-id-catalog-id-details",
          "label": "Details",
          "crumb": "Catalog ▸ Details",
          "urlPattern": "https://amp.pandora.com/creator/{id}/catalog/{id}/details",
          "roles": [
            "track-detail",
            "track-sources"
          ]
        }
      ]
    },
    "groover": {
      "label": "Groover",
      "host": "groover.co",
      "pages": [
        {
          "id": "groover--groover-co-en-band-dashboard",
          "label": "Dashboard",
          "crumb": "Dashboard",
          "urlPattern": "https://groover.co/en/band/dashboard/",
          "roles": [
            "bandStats",
            "responseFeed",
            "tracks",
            "campaigns"
          ]
        },
        {
          "id": "groover--groover-co-en-next",
          "label": "Home",
          "crumb": "Home",
          "urlPattern": "https://groover.co/en/?next",
          "roles": [
            "bandStats"
          ]
        },
        {
          "id": "groover--groover-co-en-band-homepage",
          "label": "Homepage",
          "crumb": "Homepage",
          "urlPattern": "https://groover.co/en/band/homepage/",
          "roles": [
            "tracks",
            "perTrackView"
          ]
        },
        {
          "id": "groover--groover-co-en-band-dashboard-page-submission",
          "label": "Dashboard (page, submission)",
          "crumb": "Dashboard · ?page&submission",
          "urlPattern": "https://groover.co/en/band/dashboard/?page&submission",
          "roles": [
            "campaigns",
            "submissionDetail"
          ]
        },
        {
          "id": "groover--groover-co-en-band-dashboard-page",
          "label": "Dashboard (page)",
          "crumb": "Dashboard · ?page",
          "urlPattern": "https://groover.co/en/band/dashboard/?page",
          "roles": [
            "responseFeed"
          ]
        },
        {
          "id": "groover--groover-co-en-band-dashboard-page-track",
          "label": "Dashboard (page, track)",
          "crumb": "Dashboard · ?page&track",
          "urlPattern": "https://groover.co/en/band/dashboard/?page&track",
          "roles": [
            "responseFeed"
          ]
        }
      ]
    },
    "dailyplaylists": {
      "label": "Daily Playlists",
      "host": "dailyplaylists.com",
      "pages": [
        {
          "id": "dailyplaylists--dailyplaylists-com-dashboard",
          "label": "Dashboard",
          "crumb": "Dashboard",
          "urlPattern": "https://dailyplaylists.com/dashboard/",
          "roles": [
            "detailRows",
            "songCards",
            "headerStats"
          ]
        },
        {
          "id": "dailyplaylists--dailyplaylists-com-dashboard-reconnectspotify",
          "label": "Dashboard (reconnectSpotify)",
          "crumb": "Dashboard · ?reconnectSpotify",
          "urlPattern": "https://dailyplaylists.com/dashboard?reconnectSpotify",
          "roles": [
            "detailRows",
            "songCards",
            "headerStats"
          ]
        }
      ]
    },
    "submithub": {
      "label": "SubmitHub",
      "host": "submithub.com",
      "pages": [
        {
          "id": "submithub--www-submithub-com-submissions",
          "label": "Submissions",
          "crumb": "Submissions",
          "urlPattern": "https://www.submithub.com/submissions",
          "roles": [
            "songList"
          ]
        },
        {
          "id": "submithub--www-submithub-com-song-slug-view-campaigns",
          "label": "{Slug} (view=campaigns)",
          "crumb": "Song ▸ {Slug} · ?view=campaigns",
          "urlPattern": "https://www.submithub.com/song/{slug}?view=campaigns",
          "roles": [
            "campaigns"
          ]
        },
        {
          "id": "submithub--www-submithub-com-song-slug-view-activity",
          "label": "{Slug} (view=activity)",
          "crumb": "Song ▸ {Slug} · ?view=activity",
          "urlPattern": "https://www.submithub.com/song/{slug}?view=activity",
          "roles": [
            "activityBlocks"
          ]
        },
        {
          "id": "submithub--www-submithub-com",
          "label": "Home",
          "crumb": "Home",
          "urlPattern": "https://www.submithub.com/",
          "roles": [
            "songList"
          ]
        },
        {
          "id": "submithub--www-submithub-com-song-slug-view-results",
          "label": "{Slug} (view=results)",
          "crumb": "Song ▸ {Slug} · ?view=results",
          "urlPattern": "https://www.submithub.com/song/{slug}?view=results",
          "roles": [
            "resultsStats"
          ]
        }
      ]
    }
  };
}(typeof window !== 'undefined' ? window : null));
