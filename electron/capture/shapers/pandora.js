'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture shaper — Pandora AMP (PASSIVE, release 3.6).
//
// The AMP SPA GETs a small REST surface as the user browses; we read whichever
// responses their own navigation produced. PASSIVE ONLY — no fetch/XHR/navigate/
// auto-pagination/synthetic click. Window toggles, the Catalog tab, and per-track
// detail opens are USER gestures we only read. Pandora has no domScript.
//
// Live surface (verified 2026-06-15 via CAPTURE_DIAG, artist AR:57398084):
//   ARTIST (singular /artist/):
//     /rest/artist/<AR>/insights/time-series?startDate&endDate&metrics=…  (artist windows)
//     /rest/artist/<AR>/insights/top-tracks                                (5-item preview)
//     /rest/artist/<AR>/insights/zip3?startDate&endDate&metric=…           (US ZIP3 geo)
//     /rest/artist/<AR>/catalog?startDate&endDate                          (FULL per-track grid)
//   PER-TRACK (PLURAL /artists/…/catalog/tracks/<TR>/):
//     …/top-line       (metadata + all-time + 28d cards)
//     …/time-series    (per-track windowed metrics incl. interactive/radio)
//     …/sources        (Algorithmic/Editorial/Organic + named Top Sources — Pandora-exclusive)
//     …/milestones     (release milestones; empty for most tracks)
//   CONTEXT:
//     /rest/user/my-creators            (artist id/name; NO follower count)
//     /rest/page-context/creator/<AR>   (monthlyListeners; NO followers/lifetime totals)
//
// Notes confirmed from real bodies:
//   • Pandora exposes NO ISRC anywhere → releases[].isrc stays null (SKIP, documented).
//   • NO follower count on any endpoint → account.followers stays null (SKIP, documented).
//   • Artist "Lifetime Streams" headline == sum of the catalog STREAMS column.
//   • zip3 has no indexing field (Under/Expected/Over is client-derived from
//     total/pandoraZip3Total) and no map-total (it is the sum of point totals).
// ─────────────────────────────────────────────────────────────────────────────

const { createStreamingPayload } = require('../contract');

const PLATFORM = 'pandora';

const MATCHERS = [
  { id: 'time-series', test: (u) => u.includes('/insights/time-series') },
  { id: 'top-tracks',  test: (u) => u.includes('/insights/top-tracks') },
  { id: 'zip3',        test: (u) => u.includes('/insights/zip3') },
  // NC-26 — the ONLY genuine lifetime source Pandora exposes. `/insights/
  // time-series` has no lifetime window (the grammar is 28d/90d/365d/quarter/
  // YTD), so before this matcher existed the "lifetime" headline was whichever
  // window happened to rank first (CAP-8).
  { id: 'spotlights',  test: (u) => u.includes('/insights/spotlights') },
  { id: 'my-creators', test: (u) => u.includes('/rest/user/my-creators') },
  // Optional tour-date feed (NC-28).
  { id: 'events',      test: (u) => /\/artist\/[^/]+\/events(\?|$)/.test(u) },
  // Per-track detail endpoints use /rest/artists/ (PLURAL) /catalog/tracks/<TR>/…;
  // order these BEFORE the catalog-list matcher so a track URL never falls into it.
  { id: 'track-sources',     test: (u) => /\/catalog\/tracks\/[^/]+\/sources/.test(u) },
  { id: 'track-top-line',    test: (u) => /\/catalog\/tracks\/[^/]+\/top-line/.test(u) },
  { id: 'track-time-series', test: (u) => /\/catalog\/tracks\/[^/]+\/time-series/.test(u) },
  { id: 'track-milestones',  test: (u) => /\/catalog\/tracks\/[^/]+\/milestones/.test(u) },
  // Catalog list: /rest/artist/<AR>/catalog?startDate&endDate (SINGULAR artist, no /tracks/).
  { id: 'catalog',     test: (u) => /\/artist\/[^/]+\/catalog(\?|$)/.test(u) },
  // Creator page context — carries monthlyListeners (and identity).
  { id: 'page-context', test: (u) => u.includes('/rest/page-context/creator/') },
];

function matches(url) {
  const u = String(url || '');
  for (const m of MATCHERS) {
    if (m.test(u)) return m.id;
  }
  return null;
}

function _num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
function _str(v) { return typeof v === 'string' ? v : null; }

function _arIdFromUrl(url) {
  // Handle both /artist/ (insights/catalog) and /artists/ (per-track) spellings.
  const m = String(url || '').match(/\/artists?\/(AR(?::|%3A)\d+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

function _trIdFromUrl(url) {
  const m = String(url || '').match(/\/tracks\/(TR(?::|%3A)\d+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

// CAP-6 — an endpoint that carried NO startDate/endDate makes NO window claim.
// `top-tracks`, `top-line`, `sources` and `milestones` carry no date params at
// all, so returning 'l28' filed four consumed endpoints as 28-day data that was
// never requested as 28-day. 'unwindowed' is the honest label: the value is
// real, its window is not knowable from the request.
const UNWINDOWED = 'unwindowed';

function _windowFromUrl(url) {
  try {
    const u = new URL(url);
    const start = u.searchParams.get('startDate');
    const end = u.searchParams.get('endDate');
    if (!start || !end) return { label: UNWINDOWED, startDate: null, endDate: null };
    const days = Math.round((new Date(end) - new Date(start)) / 86400000);
    // Calendar-anchored windows (Quarter, Year-To-Date) fire with boundary dates
    // the rolling windows never use. Classify them FIRST so they don't COLLIDE
    // with a same-length rolling window and silently overwrite it. Live grammar:
    //   YTD     = <year>-01-01 → <year>-12-31  (≈364d; was misread as l365)
    //   Quarter = <q-start>-01 → <q-end>       (≈90d;  was misread as l90)
    if (start.endsWith('-01-01') && end.endsWith('-12-31')) {
      return { label: 'ytd', startDate: start, endDate: end };
    }
    const isQuarterStart = /-(?:01|04|07|10)-01$/.test(start);
    const isQuarterEnd = /-(?:03-31|06-30|09-30|12-31)$/.test(end);
    if (isQuarterStart && isQuarterEnd && days >= 80 && days <= 95) {
      return { label: 'quarter', startDate: start, endDate: end };
    }
    let label;
    if (days <= 10) label = 'l7';
    else if (days <= 45) label = 'l28';
    else if (days <= 120) label = 'l90';
    else if (days <= 400) label = 'l365';
    else label = 'lifetime';
    return { label, startDate: start, endDate: end };
  } catch (_) {
    return { label: UNWINDOWED, startDate: null, endDate: null };
  }
}

function _metricFromUrl(url) {
  try { return new URL(url).searchParams.get('metric'); } catch (_) { return null; }
}

// Source-breakdown API window keys → our internal window labels.
const SRC_WINDOW_LABEL = {
  YESTERDAY: 'yesterday', LAST_7_DAYS: 'l7', LAST_28_DAYS: 'l28',
  LAST_90_DAYS: 'l90', LAST_365_DAYS: 'l365', LIFETIME: 'lifetime',
};

function _findMetric(metrics, name) {
  const found = (metrics || []).find((m) => m.metric === name);
  if (!found) return { total: null, previousTotal: null, percentChange: null, points: {} };
  return {
    total: typeof found.total === 'number' ? found.total : null,
    previousTotal: typeof found.previousTotal === 'number' ? found.previousTotal : null,
    percentChange: typeof found.percentChange === 'number' ? found.percentChange : null,
    points: found.points && typeof found.points === 'object' ? found.points : {},
  };
}

function _sortedPoints(points) {
  return Object.keys(points).sort().map((date) => ({ date, value: points[date] }));
}

function _yesterday() {
  return new Date(Date.now() - 86400000).toISOString().slice(0, 10);
}

function createState() {
  return {
    arId: null,
    artistName: null,
    monthlyListeners: null,
    // label → { label, startDate, endDate, tsMetrics, topTracks, zip3Points }
    windows: {},
    // catalog list (authoritative release set): { byTr, order, albumsById, window }
    catalog: null,
    // per-track detail keyed by TR id: { topLine, byWindow, sources }
    trackDetail: {},
    // ── §7 dual-emit extension state ─────────────────────────────────────────
    // NC-26: the ONLY thing that may fill the lifetime slot.
    spotlights: null,          // { lifetimeStreams, lifetimeStationAdds } | null
    // Item 4: the catalog endpoint fires for ALL FIVE windows and used to
    // overwrite state.catalog wholesale, so per-track thisPeriod/lastPeriod
    // figures were window-ambiguous (last response won).
    catalogByWindow: {},       // window label → { byTr, order, albumsById }
    // Item 5: zip3 was observed for the 28-day window only regardless of the
    // window in view — points carry the window their REQUEST carried.
    zip3Windows: [],           // window labels a zip3 response was seen under
    events: null,              // optional tour dates (NC-28)
    _parseIssues: [],
  };
}

function _win(state, info) {
  if (!state.windows[info.label]) {
    state.windows[info.label] = {
      label: info.label,
      startDate: info.startDate,
      endDate: info.endDate,
      tsMetrics: [],
      topTracks: [],
      zip3Points: [],
    };
  }
  return state.windows[info.label];
}

// ── Per-endpoint parsers (new gap endpoints) ─────────────────────────────────

// Catalog: the FULL per-track grid (every track, keyed by TR: id so same-title /
// different-album tracks stay distinct). metrics[].type ∈ STREAMS, RADIO_STREAMS,
// INTERACTIVE_STREAMS, THUMBS, STATIONADDS, each with lifetime/thisPeriod/lastPeriod.
function _parseCatalog(json, state, info) {
  const window = (info && info.label) || UNWINDOWED;
  const tracks = json && Array.isArray(json.tracks) ? json.tracks : [];
  const albums = json && Array.isArray(json.albums) ? json.albums : [];
  const albumsById = {};
  for (const a of albums) if (a && a.albumId) albumsById[a.albumId] = _str(a.name);
  const byTr = {};
  const order = [];
  for (const t of tracks) {
    const tr = _str(t && t.trackId);
    const title = _str(t && t.name);
    if (!tr || !title) continue; // a title is required to key the release
    const m = {};
    for (const e of (Array.isArray(t.metrics) ? t.metrics : [])) {
      if (e && typeof e.type === 'string') m[e.type] = e;
    }
    const S = m.STREAMS || {};
    byTr[tr] = {
      trackId: tr,
      title,
      albumId: _str(t.albumId),
      album: (t.albumId && albumsById[t.albumId]) || null,
      releaseDate: _str(t.releaseDate),
      duration: _num(t.duration),
      explicit: !!t.explicit,
      streamsLifetime: _num(S.lifetime),
      thisMonthStreams: _num(S.thisPeriod),
      lastMonthStreams: _num(S.lastPeriod),
      radioStreams: _num((m.RADIO_STREAMS || {}).lifetime),
      interactiveStreams: _num((m.INTERACTIVE_STREAMS || {}).lifetime),
      thumbs: _num((m.THUMBS || {}).lifetime),
      stationAdds: _num((m.STATIONADDS || {}).lifetime),
    };
    if (order.indexOf(tr) === -1) order.push(tr);
  }
  // LEGACY (byte-compatible): latest response wins, as before. `window` is an
  // additive field naming the span whose thisPeriod/lastPeriod figures these
  // rows carry — the ambiguity the census indicted is now at least VISIBLE.
  state.catalog = { byTr, order, albumsById, window };
  // NEW: the same rows kept per window so nothing is clobbered.
  state.catalogByWindow[window] = { byTr, order, albumsById, window };
}

function _trackDetail(state, tr) {
  if (!state.trackDetail[tr]) state.trackDetail[tr] = { topLine: null, byWindow: {}, sources: {} };
  return state.trackDetail[tr];
}

// Per-track Top Line: metadata (label/rights/releaseType/releaseDate/album) +
// metrics[].metric ∈ lifetimeStreams, lifetimeStationAdds, thumbs28Day, uniqueListeners28Day.
function _parseTopLine(json, tr, state) {
  if (!tr || !json || typeof json !== 'object') return;
  const meta = (json.metadata && typeof json.metadata === 'object') ? json.metadata : {};
  const metrics = {};
  for (const e of (Array.isArray(json.metrics) ? json.metrics : [])) {
    if (e && typeof e.metric === 'string') metrics[e.metric] = _num(e.total);
  }
  _trackDetail(state, tr).topLine = {
    metadata: {
      trackTitle: _str(meta.trackTitle),
      albumTitle: _str(meta.albumTitle),
      releaseType: _str(meta.releaseType),
      releaseDate: _str(meta.releaseDate),
      label: _str(meta.label),
      rights: _str(meta.rights),
      explicit: _str(meta.explicit),
      artUrl: _str(meta.artUrl),
    },
    metrics,
  };
}

// Per-track time-series (Track Analytics): metrics[].metricType ∈ interactive_streams,
// streams, thumbs, stationadds, radio_streams — each with current/previous/percentChange/
// lifetime + a daily timeSeries map. Windowed by startDate/endDate.
function _parseTrackTimeSeries(json, tr, info, state) {
  if (!tr) return;
  const metrics = json && Array.isArray(json.metrics) ? json.metrics : [];
  const m = {};
  for (const e of metrics) {
    if (!e || typeof e.metricType !== 'string') continue;
    m[e.metricType] = {
      current: _num(e.current),
      previous: _num(e.previous),
      percentChange: _num(e.percentChange),
      lifetime: _num(e.lifetime),
    };
  }
  _trackDetail(state, tr).byWindow[info.label] = m;
}

// Per-track Source Breakdown — the Pandora-exclusive surface. Body is keyed by
// window (LIFETIME/LAST_28_DAYS/…); each window → category entries (ALGORITHMIC/
// EDITORIAL/ORGANIC) with percentage + spins/thumbs/uniqueListeners, each holding
// the named trackTopSources (User Playlist / Track Play / Album Play / …).
function _parseTrackSources(json, tr, state) {
  if (!tr) return;
  const src = (json && json.sources && typeof json.sources === 'object') ? json.sources : {};
  const out = _trackDetail(state, tr).sources;
  for (const winKey of Object.keys(src)) {
    const label = SRC_WINDOW_LABEL[winKey] || String(winKey).toLowerCase();
    const cats = Array.isArray(src[winKey]) ? src[winKey] : [];
    const categories = [];
    const topSources = [];
    for (const c of cats) {
      if (!c || typeof c !== 'object') continue;
      const category = _str(c.sourceCategory);
      categories.push({
        category,
        percentage: _num(c.percentage),
        spins: _num(c.spinsTotal),
        thumbsUp: _num(c.thumbsUpTotal),
        uniqueListeners: _num(c.uniqueListenersTotal),
      });
      for (const ts of (Array.isArray(c.trackTopSources) ? c.trackTopSources : [])) {
        if (!ts || typeof ts !== 'object') continue;
        topSources.push({
          name: _str(ts.sourceName),
          category,
          sourceType: _str(ts.sourceType),
          uiSourceType: _str(ts.uiSourceType),
          spins: _num(ts.spinsTotal),
          thumbsUp: _num(ts.thumbsUpTotal),
          thumbsDown: _num(ts.thumbsDownTotal),
          uniqueListeners: _num(ts.uniqueListenersTotal),
          pandoraId: _str(ts.pandoraId),
          shareableUrl: _str(ts.shareableUrl),
        });
      }
    }
    out[label] = { categories, topSources };
  }
}

// Creator page context — the artist's Monthly Listeners (and identity fallbacks).
function _parsePageContext(json, state) {
  if (!json || typeof json !== 'object') return;
  if (state.monthlyListeners == null && typeof json.monthlyListeners === 'number') {
    state.monthlyListeners = json.monthlyListeners;
  }
  if (!state.artistName && typeof json.creatorName === 'string') state.artistName = json.creatorName;
  if (!state.arId && typeof json.artistId === 'string') state.arId = json.artistId;
}

function shape(evt, state) {
  const url = String((evt && evt.url) || '');
  const json = evt ? evt.json : null;
  const role = matches(url);
  if (!role || json == null) return null;

  if (role === 'my-creators') {
    const creators = Array.isArray(json.creators) ? json.creators : [];
    if (creators.length > 0) {
      if (!state.arId && creators[0].pandoraId) state.arId = creators[0].pandoraId;
      if (!state.artistName && creators[0].name) state.artistName = String(creators[0].name);
    }
    return { roles: [] };
  }

  if (role === 'page-context') {
    _parsePageContext(json, state);
    return { roles: [] };
  }

  if (role === 'spotlights') {
    // NC-26 — the genuine lifetime figures. `artistData` is the artist's own
    // totals; `artistDataWithCollaborations` is a WIDER number (it folds in
    // collaborator credits) and is deliberately NOT read into the lifetime slot.
    const a = (json && json.artistData && typeof json.artistData === 'object') ? json.artistData : null;
    if (!a) {
      state._parseIssues.push({ type: 'pandora_spotlights_unrecognised' });
      return { roles: [] };
    }
    const streams = _num(a.lifetimeStreams);
    const stationAdds = _num(a.lifetimeStationAdds);
    if (streams == null && stationAdds == null) {
      state._parseIssues.push({ type: 'pandora_spotlights_no_lifetime_fields' });
      return { roles: [] };
    }
    state.spotlights = { lifetimeStreams: streams, lifetimeStationAdds: stationAdds };
    return { roles: ['spotlights'] };
  }

  if (role === 'events') {
    const list = Array.isArray(json) ? json : (json && Array.isArray(json.events) ? json.events : null);
    if (!list) return { roles: [] };
    state.events = list;
    return { roles: list.length ? ['events'] : [] };
  }

  if (!state.arId) {
    const id = _arIdFromUrl(url);
    if (id) state.arId = id;
  }

  if (role === 'catalog') {
    const catInfo = _windowFromUrl(url);
    _parseCatalog(json, state, catInfo);
    // The catalog role declares a WINDOWS requirement (§4): a capture that
    // toggled one window is partial, not satisfied.
    return {
      roles: ['catalog'],
      coverage: { catalog: { source: 'api', parts: [catInfo.label] } },
      ...(catInfo.label === UNWINDOWED ? { degraded: ['unknown-window'] } : {}),
    };
  }

  if (role === 'track-top-line' || role === 'track-time-series'
      || role === 'track-sources' || role === 'track-milestones') {
    const tr = _trIdFromUrl(url);
    // Without a parseable TR id the parsers are no-ops, so don't claim a checklist
    // role (it would falsely mark a track as captured).
    if (!tr) return { roles: [] };
    if (role === 'track-top-line') { _parseTopLine(json, tr, state); return { roles: ['track-detail'] }; }
    if (role === 'track-time-series') { _parseTrackTimeSeries(json, tr, _windowFromUrl(url), state); return { roles: ['track-detail'] }; }
    if (role === 'track-sources') { _parseTrackSources(json, tr, state); return { roles: ['track-sources'] }; }
    return { roles: [] }; // milestones: empty array, no checklist role
  }

  const info = _windowFromUrl(url);
  const win = _win(state, info);

  // An `unwindowed` observation makes no window claim and can therefore never
  // satisfy a windows-requirement role — it degrades the run instead.
  const unknownWindow = info.label === UNWINDOWED ? { degraded: ['unknown-window'] } : {};

  switch (role) {
    case 'time-series':
      win.tsMetrics = (json && Array.isArray(json.metrics)) ? json.metrics : [];
      return {
        roles: ['time-series'],
        coverage: { 'time-series': { source: 'api', parts: [info.label] } },
        ...unknownWindow,
      };
    case 'top-tracks': {
      // ACCUMULATE same-window responses by trackId/title rather than
      // replacing: a re-fired or paged top-tracks call for the same window
      // must union with what's already captured (later entries win per track).
      const incoming = Array.isArray(json) ? json : [];
      if (Array.isArray(win.topTracks) && win.topTracks.length && incoming.length) {
        const byKey = new Map();
        const keyOf = (t) => (t && t.trackId != null ? `id:${t.trackId}` : `t:${String((t && t.title) || '').toLowerCase()}`);
        for (const t of [...win.topTracks, ...incoming]) byKey.set(keyOf(t), t);
        win.topTracks = Array.from(byKey.values());
      } else if (incoming.length) {
        win.topTracks = incoming;
      } else if (!Array.isArray(win.topTracks)) {
        win.topTracks = [];
      }
      // `top-tracks` carries no date params at all — it is `unwindowed` by
      // construction (CAP-6), and the §4 role is labelled as such.
      return { roles: ['top-tracks'], coverage: { 'top-tracks': { source: 'api', parts: [info.label] } } };
    }
    case 'zip3': {
      // The zip3 endpoint is per-metric (metric=streams|stationadds|thumbs|…) but
      // audience_geo has no metric dimension. Store ONLY the canonical Streams geo
      // so a later Station-Adds/Thumbs map view (same window) can't clobber it.
      // Still satisfy the role for any zip3 — the user reached the Audience Map —
      // and the non-Streams map totals remain derivable from the time-series.
      const metric = _metricFromUrl(url);
      if (metric == null || metric === 'streams') {
        win.zip3Points = (json && Array.isArray(json.points)) ? json.points : [];
      }
      // Item 5: geography was observed for the 28-day window only regardless of
      // the window in view. Record the window the REQUEST carried; the payload
      // tags the rows with it rather than with the page's displayed window.
      if (!state.zip3Windows.includes(info.label)) state.zip3Windows.push(info.label);
      return {
        roles: ['zip3'],
        coverage: { zip3: { source: 'api', parts: [info.label] } },
        ...unknownWindow,
      };
    }
    default:
      return null;
  }
}

// ── Catalog-authoritative release builder ────────────────────────────────────
// When the Catalog tab was visited, the catalog is the COMPLETE, TR-keyed release
// set; it supersedes the 5-item top-tracks preview and is enriched with per-track
// detail (top-line, windowed metrics, source breakdown) for tracks the user opened.

function _catalogStreamSum(state) {
  if (!state.catalog) return null;
  let sum = 0;
  let any = false;
  for (const tr of state.catalog.order) {
    const t = state.catalog.byTr[tr];
    if (t && typeof t.streamsLifetime === 'number') { sum += t.streamsLifetime; any = true; }
  }
  return any ? sum : null;
}

// Sum two nullable numeric metrics, keeping null ONLY when both are null.
function _sumNullable(a, b) {
  if (a == null && b == null) return null;
  return (a == null ? 0 : a) + (b == null ? 0 : b);
}

// True only for a bare ISO date (YYYY-MM-DD): zero-padded, 10 chars, dashes at
// indices 4 and 7, all other positions digits. Only such values are safe to
// compare chronologically with a bare lexical `<`.
function _isBareIso(s) {
  if (typeof s !== 'string' || s.length !== 10) return false;
  for (let i = 0; i < 10; i += 1) {
    const c = s[i];
    if (i === 4 || i === 7) { if (c !== '-') return false; }
    else if (c < '0' || c > '9') return false;
  }
  return true;
}

function _buildReleasesFromCatalog(state) {
  const cat = state.catalog;

  // Pandora exposes NO ISRC, so releases are title-keyed downstream (which lets
  // them merge cross-platform with Spotify/Apple). The SAME song can appear on
  // multiple Pandora catalog entries — a single AND its album version (e.g.
  // "Pantomime", "Marlow") — each with its own track id and stream count. They are
  // the same recording, so we AGGREGATE same-title entries into ONE title-keyed
  // release, SUMMING their stream counts so no entry's plays are lost.
  //
  // (Previously each same-title entry got a distinct `pandora-track:<id>` canonical
  // key. That minted duplicate releases that never merged with the title-keyed
  // sibling and inflated the discography count — see migration 035, which folds the
  // pre-existing husks created by the old behavior.)
  const byNorm = new Map();
  for (const tr of cat.order) {
    const t = cat.byTr[tr];
    if (!t) continue;
    const detail = state.trackDetail[tr] || null;
    const topLine = detail && detail.topLine ? detail.topLine : null;
    const tlMetrics = (topLine && topLine.metrics) ? topLine.metrics : {};
    const tlMeta = (topLine && topLine.metadata) ? topLine.metadata : {};

    // Per-window streams come ONLY from the per-track time-series (real window
    // params). The artist top-tracks endpoint carries no window param (it lands in
    // a single bucket and its figure is the lifetime preview == allTimeStreams), so
    // folding it in here would mislabel a lifetime number as l28. byWindow is thus
    // populated only for tracks the user actually opened.
    const byWindow = {};
    const windowMetrics = {};
    if (detail && detail.byWindow) {
      for (const label of Object.keys(detail.byWindow)) {
        const m = detail.byWindow[label] || {};
        const sCur = m.streams ? m.streams.current : null;
        if (typeof sCur === 'number') byWindow[label] = sCur;
        windowMetrics[label] = {
          streams: sCur,
          interactivePlays: m.interactive_streams ? m.interactive_streams.current : null,
          radioStreams: m.radio_streams ? m.radio_streams.current : null,
          thumbs: m.thumbs ? m.thumbs.current : null,
          stationAdds: m.stationadds ? m.stationadds.current : null,
        };
      }
    }

    const stationAddsLife = (t.stationAdds != null) ? t.stationAdds
      : (tlMetrics.lifetimeStationAdds != null ? tlMetrics.lifetimeStationAdds : null);
    // thumbsUp is a LIFETIME signal — use the catalog lifetime THUMBS only. Do NOT
    // fall back to the top-line thumbs28Day (a 28-day count); that would store a
    // window-mismatched value under a lifetime-implied key. The 28-day thumbs is
    // kept separately below.
    const thumbsLife = (t.thumbs != null) ? t.thumbs : null;
    const thumbs28d = (tlMetrics.thumbs28Day != null) ? tlMetrics.thumbs28Day : null;
    const listeners28d = (tlMetrics.uniqueListeners28Day != null) ? tlMetrics.uniqueListeners28Day : null;
    const last7d = (byWindow.l7 !== undefined) ? byWindow.l7 : null;

    const signals = {
      pandoraTrackId: tr,
      imageUrl: t.imageUrl || tlMeta.artUrl || null,
      album: t.album || tlMeta.albumTitle || null,
      // SIGNAL_META-allowlisted keys → render on the release-detail signals card.
      stationAdds: stationAddsLife,
      thumbsUp: thumbsLife,
      radioSpins: (t.radioStreams != null) ? t.radioStreams : null,
      interactivePlays: (t.interactiveStreams != null) ? t.interactiveStreams : null,
      listeners28d,
      // Stored; display of these richer per-track breakdowns is deferred (handoff §3).
      thumbs28d,
      thisMonthStreams: t.thisMonthStreams,
      lastMonthStreams: t.lastMonthStreams,
      // Item 4 — thisPeriod/lastPeriod are figures for the span the catalog
      // request carried. The catalog endpoint fires for all five windows, so
      // naming that span is the difference between a number and a claim.
      periodWindow: cat.window || null,
      byWindow,
    };
    if (Object.keys(windowMetrics).length) signals.windowMetrics = windowMetrics;
    if (topLine) {
      signals.metadata = {
        label: tlMeta.label || null,
        rights: tlMeta.rights || null,
        explicit: tlMeta.explicit || null,
        releaseType: tlMeta.releaseType || null,
      };
    }
    if (detail && detail.sources && Object.keys(detail.sources).length) {
      signals.sourceBreakdown = detail.sources;
    }

    const norm = t.title.trim().toLowerCase();
    const release = {
      title: t.title,
      isrc: null, // Pandora AMP exposes no ISRC (verified across catalog/top-line)
      allTimeStreams: (typeof t.streamsLifetime === 'number') ? t.streamsLifetime : null,
      last7dStreams: last7d,
      releaseType: tlMeta.releaseType || null,
      releaseDate: t.releaseDate || tlMeta.releaseDate || null,
      signals,
    };
    // Aggregate same-title catalog entries (the same song across its single/album
    // versions) into one title-keyed release so the discography counts it once and
    // it merges cross-platform. No `pandora-track:` key is set — every release is
    // title-keyed via buildReleaseKey() downstream.
    const prior = byNorm.get(norm);
    if (prior) {
      prior.allTimeStreams = _sumNullable(prior.allTimeStreams, release.allTimeStreams);
      prior.last7dStreams = _sumNullable(prior.last7dStreams, release.last7dStreams);
      // Fold the 2nd+ entry's ADDITIVE flat scalar signals into prior.signals.
      // listeners28d is deliberately excluded — it's a unique-listener count, not
      // additive, so summing it would over-count shared listeners.
      const ps = prior.signals;
      const rs = release.signals || {};
      for (const key of [
        'stationAdds', 'thumbsUp', 'radioSpins', 'interactivePlays',
        'thisMonthStreams', 'lastMonthStreams', 'thumbs28d',
      ]) {
        if (rs[key] != null) ps[key] = _sumNullable(ps[key], rs[key]);
      }
      // Structured window-keyed objects are NOT additive (naive-summing double-counts
      // or is semantically wrong) — fill-if-absent: copy onto prior only when missing.
      for (const key of ['sourceBreakdown', 'windowMetrics', 'byWindow']) {
        if (ps[key] == null && rs[key] != null) ps[key] = rs[key];
      }
      if (!prior.releaseType && release.releaseType) prior.releaseType = release.releaseType;
      if (release.releaseDate) {
        if (!prior.releaseDate) {
          prior.releaseDate = release.releaseDate;
        } else if (_isBareIso(prior.releaseDate) && _isBareIso(release.releaseDate)
          && release.releaseDate < prior.releaseDate) {
          // Both bare ISO → lexical < is a valid chronological "earliest wins".
          prior.releaseDate = release.releaseDate;
        }
        // Otherwise (a non-ISO value present) keep prior — first non-null wins,
        // rather than risk a wrong lexical pick.
      }
      // Preserve every merged Pandora track id for provenance.
      const ids = prior.signals.pandoraTrackIds
        || (prior.signals.pandoraTrackId != null ? [prior.signals.pandoraTrackId] : []);
      if (release.signals && release.signals.pandoraTrackId != null) ids.push(release.signals.pandoraTrackId);
      prior.signals.pandoraTrackIds = ids;
    } else {
      byNorm.set(norm, release);
    }
  }
  return [...byNorm.values()];
}

// ── Merge windows into one payload (artist signals/account/geo + fallback releases) ─

function _mergeWindows(arId, windowData, capturedAt, artistName) {
  const byLabel = {};
  for (const w of windowData) byLabel[w.label] = w;

  const WINDOW_ORDER = ['lifetime', 'l365', 'ytd', 'quarter', 'l90', 'l28', 'l7'];
  // CAP-6: `unwindowed` is where the dateless endpoints (top-tracks) now land.
  // It is a legitimate SOURCE of rows — it is never a window CLAIM, so it sits
  // last in every preference order and can never supply a period or a window
  // label to a number.
  const TRACK_ORDER = [...WINDOW_ORDER, UNWINDOWED];
  const baseWin = TRACK_ORDER.map((l) => byLabel[l]).find((w) => w && w.topTracks.length > 0)
    || WINDOW_ORDER.map((l) => byLabel[l]).find(Boolean)
    || byLabel[UNWINDOWED]
    || windowData[0];

  const releaseByWindow = {};
  for (const w of windowData) {
    for (const t of w.topTracks) {
      const title = typeof t.title === 'string' ? t.title : null;
      if (!title) continue;
      if (!releaseByWindow[title]) releaseByWindow[title] = {};
      if (typeof t.streams === 'number') releaseByWindow[title][w.label] = t.streams;
    }
  }

  const l7Win = byLabel['l7'];
  const l7ByTitle = {};
  if (l7Win) {
    for (const t of l7Win.topTracks) {
      if (typeof t.title === 'string' && typeof t.streams === 'number') l7ByTitle[t.title] = t.streams;
    }
  }

  // Release set = the UNION of tracks across ALL captured windows, not just
  // baseWin. For a large catalog the per-window top-tracks lists can be
  // non-overlapping top-N slices (a song hot this week may be absent from the
  // lifetime list and vice versa) — dropping non-base-window tracks silently
  // loses part of the catalog. baseWin tracks come first (their order is the
  // ranking users see); union extras follow in WINDOW_ORDER sequence.
  // allTimeStreams stays honest: only a baseWin (lifetime-priority) figure
  // qualifies; union extras carry their windowed counts in signals.byWindow.
  const baseTitles = new Set(
    baseWin.topTracks.map((t) => (typeof t.title === 'string' ? t.title : null)).filter(Boolean)
  );
  const unionTracks = [...baseWin.topTracks.map((t) => ({ t, fromBase: true }))];
  const seenUnion = new Set(baseTitles);
  for (const label of TRACK_ORDER) {
    const w = byLabel[label];
    if (!w || w === baseWin) continue;
    for (const t of w.topTracks) {
      const title = typeof t.title === 'string' ? t.title : null;
      if (!title || seenUnion.has(title)) continue;
      seenUnion.add(title);
      unionTracks.push({ t, fromBase: false });
    }
  }

  const releases = unionTracks.map(({ t, fromBase }) => {
    const title = typeof t.title === 'string' ? t.title : null;
    const allTimeStreams = (fromBase && typeof t.streams === 'number') ? t.streams : null;
    const last7dStreams = (title && l7ByTitle[title] !== undefined) ? l7ByTitle[title] : null;
    const windowMap = (title && releaseByWindow[title]) ? releaseByWindow[title] : {};
    return {
      title,
      isrc: null,
      allTimeStreams,
      last7dStreams,
      signals: {
        pandoraTrackId: typeof t.trackId === 'string' ? t.trackId : null,
        imageUrl: typeof t.imageUrl === 'string' ? t.imageUrl : null,
        byWindow: windowMap,
      },
    };
  });

  // Item 5 — zip3 points are tagged with the window their own REQUEST carried,
  // never with the window the page happened to be displaying. The geo window is
  // chosen independently of baseWin so a dateless top-tracks response can no
  // longer decide which geography ships.
  const geoWin = TRACK_ORDER.map((l) => byLabel[l]).find((w) => w && w.zip3Points.length > 0) || baseWin;
  const geoRegions = geoWin.zip3Points.map((p) => ({
    code: String(p.zip3 != null ? p.zip3 : ''),
    name: `ZIP3-${p.zip3 != null ? p.zip3 : ''}`,
    listeners: typeof p.total === 'number' ? p.total : null,
    activeListeners: null,
    activePct: null,
    signals: {
      pandoraZip3Total: typeof p.pandoraZip3Total === 'number' ? p.pandoraZip3Total : null,
      // Additive: the window this row's request actually asked for.
      window: geoWin.label,
    },
  }));

  // ── CAP-8: NO LIFETIME SUBSTITUTION ────────────────────────────────────────
  // This used to read `byLabel['lifetime'] || baseWin`. `/insights/time-series`
  // has no lifetime window in Pandora's grammar, so the fallback fired on EVERY
  // capture and the headline "lifetime" streams / listeners / thumbs /
  // station-adds were in fact whichever window ranked first. A windowed value
  // must never masquerade as lifetime: when no lifetime source is present the
  // lifetime scalars are null and `lifetimeSource` records that.
  const lifetimeWin = byLabel['lifetime'] || null;
  const NO_METRIC = { total: null, previousTotal: null, percentChange: null, points: {} };
  const l28Win = byLabel['l28'];

  const ltStreams = lifetimeWin ? _findMetric(lifetimeWin.tsMetrics, 'streams') : NO_METRIC;
  const ltListeners = lifetimeWin ? _findMetric(lifetimeWin.tsMetrics, 'listeners') : NO_METRIC;
  const ltThumbs = lifetimeWin ? _findMetric(lifetimeWin.tsMetrics, 'thumbs') : NO_METRIC;
  const ltStationAdds = lifetimeWin ? _findMetric(lifetimeWin.tsMetrics, 'stationadds') : NO_METRIC;
  const l28Listeners = l28Win ? _findMetric(l28Win.tsMetrics, 'listeners') : { total: null };

  const account = {
    followers: null,
    monthlyListeners: l28Listeners.total,
    monthlyActiveListeners: null,
    newActiveListeners: null,
    superListeners: null,
    streams: ltStreams.total,
    saves: null,
    playlistAdds: null,
    streamsPerListener: (
      ltStreams.total !== null && ltListeners.total !== null && ltListeners.total > 0
    ) ? ltStreams.total / ltListeners.total : null,
  };

  const signalsByWindow = {};
  for (const w of windowData) {
    const mS = _findMetric(w.tsMetrics, 'streams');
    const mL = _findMetric(w.tsMetrics, 'listeners');
    const mTh = _findMetric(w.tsMetrics, 'thumbs');
    const mSA = _findMetric(w.tsMetrics, 'stationadds');
    signalsByWindow[w.label] = {
      streams: mS.total,
      listeners: mL.total,
      thumbs: mTh.total,
      stationAdds: mSA.total,
      streamsPreviousTotal: mS.previousTotal,
      streamsPercentChange: mS.percentChange,
      listenersPreviousTotal: mL.previousTotal,
      listenersPercentChange: mL.percentChange,
      dailySeries: {
        streams: _sortedPoints(mS.points),
        thumbs: _sortedPoints(mTh.points),
        listeners: _sortedPoints(mL.points),
        stationAdds: _sortedPoints(mSA.points),
      },
    };
  }

  // The period block must describe a span that was actually REQUESTED. An
  // `unwindowed` bucket carries no dates and therefore no period claim; prefer
  // the l28 default the AMP dashboard opens on, then the rest in order.
  // Preference order is unchanged (widest genuinely-requested window first);
  // the only new rule is that a window with NO dates can never be the period.
  const periodWin = byLabel['lifetime']
    || (baseWin && baseWin.startDate && baseWin.endDate ? baseWin : null)
    || WINDOW_ORDER.map((l) => byLabel[l]).find((w) => w && w.startDate && w.endDate)
    || null;
  const period = periodWin
    ? { start: periodWin.startDate, end: periodWin.endDate, label: periodWin.label }
    : { start: null, end: null, label: UNWINDOWED };

  return createStreamingPayload({
    platform: PLATFORM,
    capturedAt,
    artistRef: {
      id: arId,
      url: arId ? `https://amp.pandora.com/creator/${arId}/insights` : null,
      name: artistName || null,
    },
    period,
    account,
    geo: { countries: geoRegions, cities: [] },
    releases,
    sources: { playlists: [], streamSources: [] },
    signals: {
      listeners: ltListeners.total,
      thumbs: ltThumbs.total,
      stationAdds: ltStationAdds.total,
      artistKey: arId,
      byWindow: signalsByWindow,
      // CAP-8 — what, if anything, actually supplied the lifetime slot.
      // buildPayload upgrades this to 'catalog-sum' / 'spotlights' when one of
      // those genuine lifetime sources is present.
      lifetimeSource: lifetimeWin ? 'time-series:lifetime' : null,
    },
  });
}

function buildPayload(state) {
  const windowData = Object.values(state.windows);

  let payload;
  if (windowData.length === 0) {
    // No insights windows — build a minimal envelope (catalog/detail may still
    // have arrived if the user went straight to the Catalog tab).
    payload = createStreamingPayload({
      platform: PLATFORM,
      capturedAt: _yesterday(),
      artistRef: {
        id: state.arId,
        url: state.arId ? `https://amp.pandora.com/creator/${state.arId}/insights` : null,
        name: state.artistName || null,
      },
    });
  } else {
    payload = _mergeWindows(state.arId, windowData, _yesterday(), state.artistName);
  }

  // page-context Monthly Listeners is the authoritative artist KPI (matches the
  // l28 time-series listeners total but is present even without that window).
  if (state.monthlyListeners != null) payload.account.monthlyListeners = state.monthlyListeners;

  // Catalog supersedes the top-tracks preview as the complete release set and
  // makes the artist Lifetime Streams headline (== the STREAMS column sum) honest.
  // The catalog's STREAMS metric carries a genuine `lifetime` field, so this is a
  // real lifetime source — not the CAP-8 substitution.
  if (state.catalog && state.catalog.order.length) {
    payload.releases = _buildReleasesFromCatalog(state);
    const sum = _catalogStreamSum(state);
    if (sum != null) {
      payload.account.streams = sum;
      payload.signals.lifetimeSource = 'catalog-sum';
    }
  }

  // NC-26 — /insights/spotlights is the ONLY endpoint that reports Pandora's own
  // lifetime figures. When it was observed it OUTRANKS every other source for
  // the lifetime slot; when it was not, the slot stays exactly as honest as
  // whatever else supplied it (possibly null).
  if (state.spotlights) {
    if (state.spotlights.lifetimeStreams != null) {
      payload.account.streams = state.spotlights.lifetimeStreams;
    }
    if (state.spotlights.lifetimeStationAdds != null) {
      payload.signals.stationAdds = state.spotlights.lifetimeStationAdds;
    }
    payload.signals.lifetimeSource = 'spotlights';
  }
  if (payload.signals.lifetimeSource === undefined) payload.signals.lifetimeSource = null;

  // ── §7 dual-emit extension ──────────────────────────────────────────────────
  payload.signals.tagged = {
    catalogWindow: state.catalog ? state.catalog.window : null,
    catalogWindows: Object.keys(state.catalogByWindow),
    zip3Windows: state.zip3Windows,
    spotlights: state.spotlights,
    trackSourcesByTrack: Object.fromEntries(
      Object.entries(state.trackDetail)
        .filter(([, d]) => d && d.sources && Object.keys(d.sources).length)
        .map(([tr, d]) => [tr, Object.keys(d.sources)])
    ),
    events: state.events ? state.events.length : null,
    parseIssues: state._parseIssues,
  };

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
  UNWINDOWED,
  _windowFromUrl,
  _arIdFromUrl,
  _trIdFromUrl,
  _mergeWindows,
  _buildReleasesFromCatalog,
};
