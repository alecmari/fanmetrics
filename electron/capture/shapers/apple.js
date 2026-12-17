'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture shaper — Apple Music for Artists (PASSIVE, release 3.6).
//
// Parsing salvaged from extension/collectors/apple.js (live-verified 2026-06).
// The AM4A SPA calls /api/measure/** as the user navigates; we classify each
// response by URL + the `targets` query param (feature/breakout/period) and
// accumulate per-window data. PASSIVE ONLY — never issues a fetch.
//
// URL surface:
//   artists.apple.com/api/measure/stats/kpi?period=<P>&…&targets=[{feature,breakout?,targetId}]
//   artists.apple.com/api/measure/catalog/<identity>/details/songs?…&period=<P>
//   artists.apple.com/api/measure/locations/territories?…           (dictionary)
//   artists.apple.com/api/measure/locations/<identity>/top_cities?… (dictionary)
//   artists.apple.com/api/measure/stats/latest_data                  (capturedAt)
//   artists.apple.com/api/measure/user                               (identity)
//
// LIVE-VERIFY: the SPA's own period tokens when the user toggles the date
// range (UI shows w4; API uses l28) — see docs/release-3.6/CAPTURE-WINDOW.md.
// ─────────────────────────────────────────────────────────────────────────────

const { createStreamingPayload } = require('../contract');
// SHARED canonical title key — MUST match buildReleaseKey()/canonical_key so the
// shaper's per-title dedup lines up with the DB. Plain toLowerCase() would split
// "Song (feat. X)" from "Song" and double-upsert the same release row. Pure fn.
const { normalizeReleaseTitle } = require('../../v2/db/helpers/release-title');

const PLATFORM = 'apple';

// Gender code → canonical label (verified live: 0=Unknown/Other, 1=Male, 2=Female).
const GENDER_MAP = { 0: 'unspecified', 1: 'male', 2: 'female' };

// Age code → canonical band label (verified live: codes 0–7).
const AGE_MAP = {
  0: 'unknown', 1: '<18', 2: '18-24', 3: '25-34',
  4: '35-44', 5: '45-54', 6: '55-64', 7: '65+',
};

const MATCHERS = [
  { id: 'kpi',          test: (u) => u.includes('/api/measure/stats/kpi') },
  // LIVE Trends endpoint (passive). The AM4A SPA no longer fires /stats/kpi or
  // /stats/time_series in normal browsing — the Trends tab fires ONE consolidated
  // request /api/measure/insights/filter/<identity>?platform=WEB&highlight=N&period=<P>
  // that bundles the overview KPI + by-song + by-age series. Confirmed live
  // 2026-06-15 (capture run e54c5c40). period token (l28/l7/l84/ltd) classifies the window.
  { id: 'insights-filter', test: (u) => u.includes('/api/measure/insights/filter/') },
  // stats/time_series fires automatically on every Overview/Trends load (drives
  // the daily line chart). Purely passive — the SPA already requests it; we only
  // read the response. It carries per-day plays + a startDate/endDate, which we
  // use as a passive fallback for the data-through date when latest_data (which
  // the SPA never auto-fires) is absent. NB: must not match the unrelated
  // /locations/.../listeningNow/<id>/time_series ticker — that path lacks
  // '/stats/time_series'.
  { id: 'time-series',  test: (u) => u.includes('/api/measure/stats/time_series') },
  { id: 'details',      test: (u) => u.includes('/api/measure/catalog/') && u.includes('/details/songs') },
  // Optional album-detail grid (§2.5 item 6). Same body shape as details/songs
  // ({data:{results:[…], total}}) but a DIFFERENT entity — it must never merge
  // into the song release set.
  { id: 'details-albums', test: (u) => u.includes('/api/measure/catalog/') && u.includes('/details/albums') },
  // Optional Shazam charts (§2.5 item 6).
  { id: 'shazam',       test: (u) => u.includes('/api/measure/charts/shazam/') },
  // Optional region dictionary (§2.5 item 6). Ordered BEFORE 'territories' is
  // unnecessary (different path), but it must precede nothing else either.
  { id: 'regions',      test: (u) => u.includes('/api/measure/locations/regions') },
  // The bare catalog song list (NOT /details/songs) — the only source that pairs a
  // numeric adamId with a song title, so per-song geo (keyed by adamId) can join a
  // title-keyed release. MUST come after 'details' so a /details/songs URL is never
  // stolen (matches() returns the first hit); the !/details/ guard is belt-and-braces.
  { id: 'catalog-songs', test: (u) => u.includes('/api/measure/catalog/') && /\/songs(\?|$)/.test(u) && !u.includes('/details/') },
  { id: 'territories',  test: (u) => u.includes('/api/measure/locations/territories') },
  { id: 'top-cities',   test: (u) => u.includes('/api/measure/locations/') && u.includes('/top_cities') },
  { id: 'latest-data',  test: (u) => u.includes('/api/measure/stats/latest_data') },
  { id: 'user',         test: (u) => u.includes('/api/measure/user') },
  // The live song-detail grid (Music tab) fires /details/nri?id=-1 instead of
  // /details/songs in passive browsing. Same body shape ({data:{results:[{name,plays,...}]}}).
  { id: 'details-nri',  test: (u) => u.includes('/api/measure/catalog/') && u.includes('/details/nri') },
];

function matches(url) {
  const u = String(url || '');
  for (const m of MATCHERS) {
    if (m.test(u)) return m.id;
  }
  return null;
}

// Parse a kpi request into the period + a NORMALIZED list of target records.
// We parse EVERY target (not just the first) so a mixed/multi-target request can
// never be misclassified as the artist top-line. Each record carries the scope
// (artist vs song), the viewBy axis, and any per-value filter, so the 'kpi' case
// can classify strictly: ONLY a clean artist-total (incl. the by-song "All Songs"
// aggregate) may update win.streams.
//   Artist scope:  targetType==='artist' OR an `ami:` targetId (the artist identity).
//   Song scope:    any other targetId (Apple uses a numeric catalog/adam id).
//   viewBy:        'song' on an artist target => the by-song "All Songs" overview
//                  (Apple never fires a clean no-breakout total — see _allSongsTotal).
//   Filter:        the REAL Apple Trends demographic filter is a TOP-LEVEL string
//                  code on the target object: gender:"0|1|2", age:"1".."7". We also
//                  keep the legacy t.query/t.filter/t.filters probe as a defensive
//                  fallback for the older/guessed shape. Codes are normalized to
//                  strings (the URL carries them as strings; GENDER_MAP/AGE_MAP
//                  resolve via property-name coercion either way).
//   geoFilter:     a region/city-scoped artist request — parked, never the total.
function _kpiTarget(t) {
  if (!t || typeof t !== 'object') return null;
  const targetId = t.targetId != null ? String(t.targetId) : null;
  const targetType = t.targetType != null ? String(t.targetType) : null;
  const viewBy = t.viewBy != null ? String(t.viewBy) : null;

  // Demographic filter — real top-level shape first, legacy sub-object fallback.
  let filter = null;
  if (t.gender != null || t.age != null) {
    filter = {};
    if (t.gender != null) filter.gender = String(t.gender);
    if (t.age != null) filter.age = String(t.age);
  } else {
    const legacy = (t.query && typeof t.query === 'object') ? t.query
      : (t.filter && typeof t.filter === 'object') ? t.filter
      : (t.filters && typeof t.filters === 'object') ? t.filters
      : null;
    if (legacy && (legacy.gender != null || legacy.age != null)) {
      filter = {};
      if (legacy.gender != null) filter.gender = String(legacy.gender);
      if (legacy.age != null) filter.age = String(legacy.age);
    } else {
      filter = legacy; // a non-demographic legacy filter (location/etc.) — parked, never the total
    }
  }

  // Geo filter (region/city on the target) — never the artist total; parked.
  const geoFilter = (t.region != null || t.city != null)
    ? { region: t.region != null ? String(t.region) : null, city: t.city != null ? String(t.city) : null }
    : null;

  const isArtist = targetType === 'artist' || (targetId != null && /^ami:/i.test(targetId));
  const isSong = !isArtist && targetId != null;
  return {
    feature: t.feature || null,
    breakout: t.breakout || null,
    viewBy,
    targetId, targetType, filter, geoFilter, isArtist, isSong,
  };
}

function _parseKpiQuery(url) {
  try {
    const u = new URL(url);
    const period = u.searchParams.get('period') || null;
    const rawTargets = u.searchParams.get('targets');
    if (!rawTargets) return { period, targets: [] };
    let parsed = JSON.parse(rawTargets);
    if (!Array.isArray(parsed)) parsed = [parsed];
    const targets = parsed.map(_kpiTarget).filter(Boolean);
    return { period, targets };
  } catch (_) {
    return { period: null, targets: [] };
  }
}

// Per-song geo accumulator bucket: state.songGeo[adamId][period] = {terrResults, cityResults}.
// Keeps per-song territory/city OUT of the artist-level window so a song detail
// view can never clobber the artist geo.
function _songGeoBucket(state, songId, period) {
  if (!state.songGeo) state.songGeo = {};
  const sid = songId != null ? String(songId) : '__unknown__';
  const p = period || 'l28';
  if (!state.songGeo[sid]) state.songGeo[sid] = {};
  if (!state.songGeo[sid][p]) state.songGeo[sid][p] = { terrResults: null, cityResults: null };
  return state.songGeo[sid][p];
}

// Accumulate ONE filtered demographic value (Male=735, Female=675, age bucket…)
// into the same genderResults/ageResults arrays the breakout path feeds, so
// _normalizeWindow reconstructs the split. Re-toggling the same value replaces it.
function _accumFilteredDemo(win, dim, code, total) {
  const field = dim === 'gender' ? 'genderResults' : 'ageResults';
  const arr = Array.isArray(win[field]) ? win[field] : [];
  const next = arr.filter((r) => !(r && r.query && r.query[dim] === code));
  next.push({ kpiTotal: total != null ? total : null, query: { [dim]: code } });
  win[field] = next;
}

// U22 (2026-09-24 optimize-16) — per-value coverage for the Trends Gender/Age
// picks. Each pick is one filtered request, so the number of DISTINCT codes read
// in this window is exactly how much of the split the owner has walked. The
// denominators are the values the Trends control OFFERS, which is fewer than the
// codes the API knows (owner report 2026-10-12, confirmed on the recorded live
// walk and on stored captures for both artists): Gender lists Male and Female
// only (code 0 'unspecified' is never a pick), and Age lists the six bands
// 18–24 … 65+ (codes 2–7; no <18 pick, and code 0 'unknown' is not a band).
// A stray reading of an unlisted code still counts as read and raises the
// denominator with it, so coverage can never pass "all of them" on a wrong total.
const DEMO_PICK_OFFERED = { gender: ['1', '2'], age: ['2', '3', '4', '5', '6', '7'] };
function _demoPickCoverage(win, dim) {
  const field = dim === 'gender' ? 'genderResults' : 'ageResults';
  const codes = new Set();
  for (const r of (Array.isArray(win[field]) ? win[field] : [])) {
    const c = r && r.query ? r.query[dim] : null;
    if (c == null) continue;
    if (dim === 'age' && String(c) === '0') continue;
    codes.add(String(c));
  }
  const offered = new Set(DEMO_PICK_OFFERED[dim]);
  for (const c of codes) offered.add(c);
  return { observed: codes.size, expected: offered.size, source: 'api' };
}

// The authoritative artist Trends total in a kpi response: the rollup row whose
// query is the bare artist (no demographic/geo/song/playlist/station axis).
function _artistRollupRow(results) {
  if (!Array.isArray(results)) return null;
  return results.find((r) => r && r.query
    && r.query.targetType === 'artist'
    && r.query.feature === 'plays'
    && r.query.age == null && r.query.gender == null && r.query.city == null
    && r.query.song == null && r.query.playlist == null && r.query.station == null
    && r.query.territory == null
  ) || null;
}

// The artist "All Songs" total out of a viewBy/breakout-song PLAYS response.
// Apple never fires a clean no-breakout artist total — the headline number is the
// "All Songs" aggregate row inside a by-song response (e.g. 1,906), or the SUM of
// the per-song rows (741+…+68 = 1,906, confirmed live). Handles:
//   (A)  an explicit aggregate row (query.song === 'all');
//   (A') a single non-song row carrying the total (breakout:song, one row, no query);
//   (B)  no aggregate — SUM the per-song rows.
// Demographic/geo rows (query.gender|age|territory|city|region) are EXCLUDED so a
// stray filter row in the same response can never mis-total. Returns null for an
// empty/garbage body so an empty Trends view never false-satisfies kpi:<period>.
function _allSongsTotal(results) {
  if (!Array.isArray(results) || !results.length) return null;
  const hasDemoOrGeoQuery = (r) => r && r.query && (r.query.gender != null || r.query.age != null
    || r.query.territory != null || r.query.city != null || r.query.region != null);
  const isSongRow = (r) => r && r.query && r.query.song != null && String(r.query.song) !== 'all';
  const aggA = results.find((r) => r && r.query && String(r.query.song) === 'all' && r.kpiTotal != null);
  if (aggA) return Number(aggA.kpiTotal);
  const nonSong = results.filter((r) => r && r.kpiTotal != null && !isSongRow(r) && !hasDemoOrGeoQuery(r));
  if (nonSong.length === 1) return Number(nonSong[0].kpiTotal);
  const songRows = results.filter(isSongRow);
  if (songRows.length) {
    const sum = songRows.reduce((s, r) => s + (r.kpiTotal != null ? Number(r.kpiTotal) : 0), 0);
    if (sum > 0) return sum;
  }
  return null;
}

// The bucket value for a demographic-FILTERED response (one request per gender/age
// value). The REAL shape is viewBy:song → per-song rows we SUM (the All-Songs total
// under that filter — ground truth Male=735, Female=675). The LEGACY shape is a
// single pre-aggregated row. Distinct from _allSongsTotal (which EXCLUDES demo rows):
// here the whole response IS the demo slice, so its own rows ARE the bucket value.
//
// U13a (2026-09-24): the live filtered response (census apple-walkthrough-1,
// events 241–279) carries Apple's OWN filtered artist total as an `isRollup`
// artist row, followed by per-song rows keyed `query.targetType:'song'` (not
// `query.song`). The old fallback summed EVERY row — rollup + songs — roughly
// doubling each bucket. The rollup row is the number Apple shows for that
// filter, so it wins when present; the song-sum paths remain for bodies with
// no rollup row.
function _demoFilterRollup(results) {
  const isArtistRow = (r) => r && r.kpiTotal != null && r.query
    && String(r.query.targetType) === 'artist'
    && r.query.song == null && r.query.territory == null && r.query.city == null
    && r.query.region == null && r.query.playlist == null && r.query.station == null;
  return results.find((r) => isArtistRow(r) && r.isRollup === true)
    || results.find(isArtistRow)
    || null;
}
function _demoFilterTotal(results) {
  if (!Array.isArray(results) || !results.length) return null;
  const rollup = _demoFilterRollup(results);
  if (rollup) return Number(rollup.kpiTotal);
  const songRows = results.filter((r) => r && r.query && r.query.song != null && String(r.query.song) !== 'all');
  if (songRows.length) {
    return songRows.reduce((s, r) => s + (r.kpiTotal != null ? Number(r.kpiTotal) : 0), 0);
  }
  const agg = results.find((r) => r && r.query && String(r.query.song) === 'all' && r.kpiTotal != null);
  if (agg) return Number(agg.kpiTotal);
  let any = false;
  const sum = results.reduce((s, r) => {
    if (r && r.kpiTotal != null) { any = true; return s + Number(r.kpiTotal); }
    return s;
  }, 0);
  return any ? sum : null;
}

// Pull avg-daily-listeners (ADL) out of a multi-feature geo/song row. Apple appends
// &features=listeners,tags,spins so ONE response carries plays + ADL + Shazam +
// radio per row (e.g. US 1,143 plays / 23 ADL). The ADL lands under one of several
// spellings depending on the response variant — read all defensively. Returns null
// (never 0) when absent, so a row without ADL is honest rather than fabricated.
function _geoListeners(r) {
  if (!r) return null;
  if (r.kpiAverage != null) return Number(r.kpiAverage);
  if (r.listeners != null) return Number(r.listeners);
  if (r.listenersCount != null) return Number(r.listenersCount);
  const f = r.features && typeof r.features === 'object' ? r.features : null;
  if (f && f.listeners != null) {
    const v = typeof f.listeners === 'object'
      ? (f.listeners.kpiAverage != null ? f.listeners.kpiAverage : f.listeners.value)
      : f.listeners;
    if (v != null) return Number(v);
  }
  return null;
}

function _identityFromUrl(url) {
  const m = String(url || '').match(/\/api\/measure\/(?:catalog|locations)\/([^/?#]+)\//);
  return m ? decodeURIComponent(m[1]) : null;
}

function _periodFromUrl(url) {
  try { return new URL(url).searchParams.get('period') || null; } catch (_) { return null; }
}

function _pct(bucket, total) {
  if (bucket == null || total == null || total === 0) return null;
  return Math.round((bucket / total) * 10000) / 100;
}

// ── insights/filter parsing (tolerant; exact body shape UNCONFIRMED — no live
// body was captured before this matcher existed). Each helper returns null/[] on
// anything it doesn't recognise so a shape mismatch degrades to 'no data',
// never a throw. Refine once one real body is logged (see openQuestions).
function _insightsField(root, keys) {
  if (!root || typeof root !== 'object') return null;
  for (const k of keys) { if (root[k] != null) return root[k]; }
  // one level down (common envelope: {kpi:{...}} or {plays:{...}})
  for (const container of ['kpi', 'plays', 'overview', 'summary']) {
    const c = root[container];
    if (c && typeof c === 'object') for (const k of keys) { if (c[k] != null) return c[k]; }
  }
  return null;
}
function _insightsPlaysTotal(root) {
  const v = _insightsField(root, ['kpiTotal', 'total', 'plays', 'value', 'playsTotal']);
  if (v != null && !Number.isNaN(Number(v))) return Number(v);
  // results-array form: reuse the strict by-song aggregator (excludes demo/geo rows).
  const results = _insightsResults(root);
  if (results) { const t = _allSongsTotal(results); if (t != null) return t; }
  return null;
}
function _insightsResults(root) {
  if (!root || typeof root !== 'object') return null;
  if (Array.isArray(root.results)) return root.results;
  for (const container of ['kpi', 'plays', 'bySong', 'songs']) {
    const c = root[container];
    if (c && Array.isArray(c.results)) return c.results;
    if (Array.isArray(c)) return c;
  }
  return null;
}
function _insightsTimeSeries(root) {
  if (!root || typeof root !== 'object') return null;
  const raw = (root.timeSeries || root.time_series || root.series
    || (root.chart && (root.chart.series || root.chart.data))
    || (root.plays && (root.plays.timeSeries || root.plays.series)));
  if (!Array.isArray(raw)) return null;
  return raw.map((r) => ({
    date: r && (r.date != null ? r.date : (r.x != null ? r.x : null)),
    value: r && (r.value != null ? Number(r.value) : (r.y != null ? Number(r.y) : (r.plays != null ? Number(r.plays) : null))),
  })).filter((pt) => pt.date != null || pt.value != null);
}
function _insightsDemo(root, dim) {
  // dim: 'gender' | 'age'. Return rows shaped like the kpi breakout rows the
  // existing _normalizeWindow consumes: [{ kpiTotal, query:{gender|age:code} }].
  if (!root || typeof root !== 'object') return null;
  const byDim = root.demographics || root.demo || root;
  const block = byDim && (byDim[dim] || byDim[`by${dim[0].toUpperCase()}${dim.slice(1)}`]);
  const arr = Array.isArray(block) ? block : (block && Array.isArray(block.results) ? block.results : null);
  if (!arr) return null;
  const out = [];
  for (const r of arr) {
    if (!r) continue;
    const code = r.query && r.query[dim] != null ? r.query[dim]
      : (r[dim] != null ? r[dim] : (r.code != null ? r.code : null));
    const tot = r.kpiTotal != null ? r.kpiTotal : (r.plays != null ? r.plays : (r.value != null ? r.value : null));
    if (code != null && tot != null) out.push({ kpiTotal: Number(tot), query: { [dim]: code } });
  }
  return out.length ? out : null;
}

// ── Milestones parser (NC-11) ────────────────────────────────────────────────
//
// `insights/filter` is Apple's milestone-card feed. All four observed request
// variants (`?highlight&locale&period&platform`, `?songId`, `?geoId&geoType`,
// `?fields&id`) return the same `{ data: { insights: [...] }, messages: [] }`
// envelope. Every text field is DISPLAY COPY written by Apple — it is stored
// verbatim and no number is ever re-derived from it. A body we do not recognise
// yields [] (and the caller counts a parse issue), never a fabricated card.
function _parseMilestones(json, period) {
  const data = (json && json.data && typeof json.data === 'object') ? json.data : null;
  const list = data && Array.isArray(data.insights) ? data.insights
    : (Array.isArray(json && json.insights) ? json.insights : null);
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const id = it.insightId != null ? String(it.insightId) : null;
    if (!id) continue; // no identity → cannot be merged honestly, so it is dropped
    const q = (it.query && typeof it.query === 'object') ? it.query : {};
    const gm = (q.geoMetadata && typeof q.geoMetadata === 'object') ? q.geoMetadata : null;
    out.push({
      insightId: id,
      insightType: it.insightType != null ? String(it.insightType) : null,
      dataSet: it.dataSet != null ? String(it.dataSet) : null,
      // Verbatim Apple copy — never parsed for numbers.
      insightText: it.insightText != null ? String(it.insightText) : null,
      insightTextForCard: it.insightTextForCard != null ? String(it.insightTextForCard) : null,
      localizedTimestamp: it.localizedTimestamp != null ? String(it.localizedTimestamp) : null,
      songName: it.songName ? String(it.songName) : null,
      artistName: it.artistName ? String(it.artistName) : null,
      artwork: it.artwork != null ? String(it.artwork) : null,
      cardColor: it.cardColor != null ? String(it.cardColor) : null,
      link: it.link != null ? String(it.link) : null,
      // The period the REQUEST carried — the card itself makes no window claim.
      period: period || null,
      query: {
        artistId: q.artistId != null ? String(q.artistId) : null,
        feature: q.feature != null ? String(q.feature) : null,
        granularity: q.granularity != null ? String(q.granularity) : null,
        ageRange: q.ageRange != null ? String(q.ageRange) : null,
        gender: q.gender != null ? String(q.gender) : null,
        geoType: q.geoType != null ? String(q.geoType) : null,
        geoId: q.geoId != null ? String(q.geoId) : null,
        isoCodeCountry: q.isoCodeCountry != null ? String(q.isoCodeCountry) : null,
      },
      geo: gm ? {
        name: gm.name != null ? String(gm.name) : null,
        geoType: gm.geoType != null ? String(gm.geoType) : null,
        isoCodeCountry: gm.isoCodeCountry != null ? String(gm.isoCodeCountry) : null,
        isoCodeContinent: gm.isoCodeContinent != null ? String(gm.isoCodeContinent) : null,
        id: gm.id != null ? String(gm.id) : null,
      } : null,
    });
  }
  return out;
}

// ── U22 (2026-09-24 optimize-16) — placements + Shazam normalizers ─────────
//
// A station / playlist breakout row (census apple-walkthrough-1 events 218, 368,
// 460) carries `query.targetId` (the station/playlist id), `kpiTotal` (spins for
// stations, plays for playlists) and `meta` naming the thing. Only fields Apple
// sent are kept; a row with no name is dropped (and counted by the caller) —
// never shown as a nameless placement. No recording holds a non-empty PLAYLIST
// breakout, so the playlist name is read from the same `meta.<axis>` block the
// station rows use, with `meta.name` as the only other spelling tried. A row
// with an id but no name is KEPT here (the observation happened) with
// `name: null`; sync-import never persists a nameless placement.
function _normalizePlacementRows(rows, axis) {
  const out = [];
  for (const r of (Array.isArray(rows) ? rows : [])) {
    if (!r || typeof r !== 'object') continue;
    const q = (r.query && typeof r.query === 'object') ? r.query : {};
    const meta = (r.meta && typeof r.meta === 'object') ? r.meta : {};
    const m = (meta[axis] && typeof meta[axis] === 'object') ? meta[axis] : {};
    const g = (meta.geo && typeof meta.geo === 'object') ? meta.geo : null;
    const id = q.targetId != null ? String(q.targetId) : (m.id != null ? String(m.id) : null);
    const name = axis === 'station'
      ? (m.callSign != null ? String(m.callSign) : (m.name != null ? String(m.name) : null))
      : (m.name != null ? String(m.name) : (meta.name != null ? String(meta.name) : null));
    if (!name && !id) continue; // nothing identifies it — dropped
    const v = r.kpiTotal != null && r.kpiTotal !== '' ? Number(r.kpiTotal) : null;
    out.push({
      id,
      name,
      feature: q.feature != null ? String(q.feature) : null,
      value: Number.isFinite(v) ? v : null,
      band: m.band != null ? String(m.band) : null,
      frequency: m.frequency != null ? String(m.frequency) : null,
      city: g && g.name != null ? String(g.name) : null,
      region: g && g.areaName != null ? String(g.areaName) : null,
      countryCode: g && g.countryCode != null ? String(g.countryCode) : null,
      // The raw meta block rides along so a future reader can find Apple's own
      // editorial/algorithmic marker once a recording shows where it lives —
      // it is never inferred from the playlist's name here.
      meta: axis === 'playlist' ? m : undefined,
    });
  }
  return out;
}

// `charts/shazam/artists/<id>/total` → `{ data: "0", messages: [] }` (census
// event 140). A number or null; never a coerced 0 from a missing body.
function _shazamTotal(body) {
  if (body == null) return null;
  const raw = (typeof body === 'object' && !Array.isArray(body)) ? body.data : body;
  if (raw == null || raw === '' || typeof raw === 'object') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// ── Period tokens (CAP-7) ────────────────────────────────────────────────────
//
// The shaper accepted only l28/l7/l84/ltd, but the live SPA also sends `l56`
// and `ytd`. A capture taken in either window satisfied NO kpi:<period> role AND
// was still stamped `l28` in the payload period — the exact "labelled with a
// window the request did not carry" defect the census indicted.
const ACCEPTED_PERIODS = ['l28', 'l7', 'l56', 'l84', 'ltd', 'ytd'];
const _isKnownPeriod = (p) => ACCEPTED_PERIODS.includes(p);

// A geo row's OWN metadata, which Apple attaches to every geo-scoped kpi row.
// CAP-19: the territory/city dictionaries are keyed by NUMERIC id while the kpi
// rows key territories by ISO3 (`territory: "USA"`), so the dictionary lookup
// misses outright — and one observed dictionary row even carried a mismatched
// area code. The row's own meta is therefore the PREFERRED source, not merely a
// fallback, and the synthesised `City <id>` placeholder is the last resort.
function _rowGeoMeta(r) {
  const g = r && r.meta && r.meta.geo;
  if (!g || typeof g !== 'object') return null;
  return {
    name: g.name != null ? String(g.name) : null,
    countryCode: g.countryCode != null ? String(g.countryCode) : null,
    // RATIFIED DEVIATION (spec §7.1 row 3): when Apple omits the short form we
    // emit the LONG-form region name rather than dropping or synthesising one.
    region: g.areaShortName != null ? String(g.areaShortName)
      : (g.areaName != null ? String(g.areaName) : null),
  };
}

// ── State ─────────────────────────────────────────────────────────────────────

function createState() {
  return {
    identity: null,
    artistName: null,           // display name read from /api/measure/user (guards shared-scope attribution)
    capturedAt: null,           // data-through date: latest_data > kpi/time_series endDate > fallback
    capturedAtSource: null,     // 'latest_data' | 'kpi_enddate' | 'timeseries_enddate' | null(fallback)
    territoryDict: new Map(),   // id → {name, countryCode}
    cityDict: new Map(),        // id → {name, region, country}
    songGeo: {},                // adamId → { [period]: { terrResults, cityResults } } (per-song geo, persisted to release_geo)
    songTitles: {},             // adamId → raw title (from catalog/<id>/songs) — the join key to a title-keyed release
    // per-period accumulation: { [period]: { streams, prevStreams, change,
    //   avgDailyListeners, shazams, radioSpins, purchases,
    //   genderResults, ageResults, terrResults, cityResults, releases, timeSeries } }
    windows: {},
    // ── §7 dual-emit extension state ─────────────────────────────────────────
    milestones: [],       // NC-11 — the insights/filter feed, formerly a no-op
    playlistsByWindow: {},// §2.5 item 6 — breakout:playlist rows (normalized, U22)
    stationsByWindow: {}, // §2.5 item 6 — breakout:station rows (feature spins, normalized, U22)
    songPlaylistsByWindow: {}, // U22 — songId → period → normalized playlist rows
    songStationsByWindow: {},  // U22 — songId → period → normalized station rows
    albumDetails: {},     // period → { rows, total }
    shazam: {},           // url-family → raw rows
    regionDict: new Map(),
    windowSpans: {},      // period → { startDate, endDate } from the kpi envelope
    _parseIssues: [],
  };
}

// Record the data-through date from the highest-trust passive source seen.
// Precedence: latest_data (rare) > kpi.endDate > time_series.endDate. Once a
// higher-trust source has set it, lower-trust ones do not overwrite.
const _DATE_RANK = { latest_data: 3, kpi_enddate: 2, timeseries_enddate: 1 };
function _noteCapturedAt(state, dateStr, source) {
  if (!dateStr) return;
  const d = String(dateStr).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
  const incoming = _DATE_RANK[source] || 0;
  const current = _DATE_RANK[state.capturedAtSource] || 0;
  if (state.capturedAt == null || incoming > current) {
    state.capturedAt = d;
    state.capturedAtSource = source;
  }
}

function _win(state, period) {
  const p = period || 'l28';
  if (!state.windows[p]) {
    state.windows[p] = {
      streams: null, prevStreams: null, change: null,
      avgDailyListeners: null, shazams: null, radioSpins: null, purchases: null,
      genderResults: null, ageResults: null, terrResults: null, cityResults: null,
      releases: null, timeSeries: null,
    };
  }
  return state.windows[p];
}

/**
 * Feed one observed response. Returns { roles } per checklist-spec apple roles:
 * kpi:l28 / kpi:l7 / kpi:l84 / kpi:ltd / gender / age / territory / city /
 * details:songs.
 */
function shape(evt, state) {
  const url = String((evt && evt.url) || '');
  const json = evt ? evt.json : null;
  const role = matches(url);
  if (!role || json == null) return null;

  switch (role) {
    case 'user': {
      if (!state.identity) {
        if (json.identity) state.identity = json.identity;
        else if (Array.isArray(json.artists) && json.artists.length) {
          state.identity = json.artists[0].identity || json.artists[0].targetId || null;
        }
      }
      if (!state.artistName) {
        const a = (Array.isArray(json.artists) && json.artists.length) ? json.artists[0] : json;
        const nm = (a && (a.name || a.artistName || a.displayName)) || json.name || null;
        if (nm && typeof nm === 'string' && nm.trim()) state.artistName = nm.trim();
      }
      return { roles: [] };
    }

    case 'latest-data': {
      if (typeof json === 'string' && json.length >= 10) _noteCapturedAt(state, json, 'latest_data');
      else if (json && json.date) _noteCapturedAt(state, json.date, 'latest_data');
      return { roles: [] };
    }

    case 'time-series': {
      // Passive supplement: the daily line chart the Overview auto-loads. We read
      // its per-day plays + endDate. endDate is a passive substitute for the
      // (never-auto-fired) latest_data date. We do NOT emit a checklist role from
      // here — time_series is a bonus, not the authoritative KPI; the kpi handler
      // owns the kpi:<period> roles so a malformed/partial chart can't false-pass.
      const { period, targets } = _parseKpiQuery(url);
      const feature = targets[0] ? targets[0].feature : null;
      const p = period || _periodFromUrl(url) || 'l28';
      const body = (json && json.data && typeof json.data === 'object') ? json.data : json;
      const endDate = body && (body.endDate || body.end_date || body.toDate);
      if (endDate) _noteCapturedAt(state, endDate, 'timeseries_enddate');
      // U13a (2026-09-24): a demographic- or geo-FILTERED series (the Trends
      // Gender/Age control fires one alongside its kpi request — census events
      // 242/247/254…) or a song-scoped series is a SLICE, not the artist line.
      // It must never replace the window's series or seed its streams fallback.
      const t0 = targets[0] || null;
      if (t0 && (t0.filter || t0.geoFilter || t0.isSong)) return { roles: [] };
      const win = _win(state, p);
      const rows = body && Array.isArray(body.results) ? body.results
        : (body && Array.isArray(body.data) ? body.data : []);
      // Only treat as plays when the target feature is plays (or unspecified).
      if (!feature || feature === 'plays') {
        const series = rows.map((r) => ({
          date: r && (r.date != null ? r.date : (r.x != null ? r.x : null)),
          value: r && (r.value != null ? Number(r.value) : (r.y != null ? Number(r.y) : null)),
        })).filter((pt) => pt.date != null || pt.value != null);
        if (series.length) {
          win.timeSeries = series;
          // Streams fallback: if the kpi total never arrived for this window (user
          // stayed on Overview, never opened the Trends KPI tiles), approximate the
          // window total from the daily series so the account still shows a number.
          if (win.streams == null) {
            const sum = series.reduce((s, pt) => s + (pt.value != null && !Number.isNaN(pt.value) ? pt.value : 0), 0);
            if (sum > 0) win.streams = sum;
          }
        }
      }
      return { roles: [] };
    }

    case 'insights-filter': {
      // NC-11 — the MILESTONES feed (cards like "The Daydreamer hit 500
      // all-time plays in Japan"). It was correctly identified and then thrown
      // away with `return { roles: [] }`. It carries no stream totals, so it
      // never touches a win field; it carries DISPLAY COPY from Apple, which we
      // store VERBATIM and never re-derive numbers from.
      const items = _parseMilestones(json, _periodFromUrl(url));
      if (!items.length) {
        if (json && typeof json === 'object') state._parseIssues.push({ type: 'apple_insights_no_items' });
        return { roles: [] };
      }
      // Merge by insight id so the four observed request variants
      // (?highlight, ?songId, ?geoId&geoType, ?fields&id) union rather than fork.
      const byId = new Map(state.milestones.map((m) => [m.insightId, m]));
      for (const it of items) byId.set(it.insightId, it);
      state.milestones = [...byId.values()];
      return { roles: ['milestones'], coverage: { milestones: { observed: state.milestones.length, source: 'api' } } };
    }

    case 'regions': {
      const list = Array.isArray(json) ? json : (json && Array.isArray(json.regions) ? json.regions : []);
      for (const r of list) {
        if (r && r.id != null) {
          state.regionDict.set(String(r.id), {
            name: r.name != null ? String(r.name) : null,
            countryCode: r.countryCode != null ? String(r.countryCode) : null,
          });
        }
      }
      return { roles: list.length ? ['regions'] : [] };
    }

    case 'shazam': {
      const key = String(url).includes('/total') ? 'total' : 'songs';
      const rows = (json && json.data && Array.isArray(json.data.results)) ? json.data.results
        : (Array.isArray(json) ? json : null);
      state.shazam[key] = rows != null ? rows : json;
      return { roles: ['shazam'] };
    }

    case 'details-albums': {
      if (!state.identity) state.identity = _identityFromUrl(url);
      const period = _periodFromUrl(url) || 'l28';
      const data = (json && json.data && typeof json.data === 'object') ? json.data : {};
      const rows = Array.isArray(data.results) ? data.results : [];
      // Albums are a DIFFERENT entity from songs — they are kept in their own
      // bucket and never merged into the song release set.
      const prev = state.albumDetails[period];
      const merged = new Map((prev && prev.rows ? prev.rows : []).map((r) => [String(r && r.name), r]));
      for (const r of rows) merged.set(String(r && r.name), r);
      const total = data.total != null ? Number(data.total) : null;
      state.albumDetails[period] = { rows: [...merged.values()], total };
      return rows.length
        ? {
          roles: ['details:albums'],
          coverage: { 'details:albums': { observed: merged.size, expected: total, source: 'api' } },
        }
        : { roles: [] };
    }

    case 'territories': {
      if (Array.isArray(json)) {
        for (const t of json) {
          if (t && t.id != null) {
            state.territoryDict.set(String(t.id), {
              name: t.name != null ? t.name : null,
              countryCode: t.countryCode != null ? t.countryCode : null,
            });
          }
        }
      }
      return { roles: [] };
    }

    case 'top-cities': {
      if (!state.identity) state.identity = _identityFromUrl(url);
      const cityList = Array.isArray(json) ? json : (json && json.cities) || [];
      for (const c of cityList) {
        if (c && c.id != null) {
          state.cityDict.set(String(c.id), {
            name: c.name != null ? c.name : null,
            region: c.areaShortName != null ? c.areaShortName : (c.areaName != null ? c.areaName : null),
            country: c.countryCode != null ? c.countryCode : null,
          });
        }
      }
      return { roles: [] };
    }

    case 'details-nri':
    case 'details': {
      if (!state.identity) state.identity = _identityFromUrl(url);
      const period = _periodFromUrl(url) || 'l28';
      let results = (json && json.data && Array.isArray(json.data.results)) ? json.data.results : [];
      // U13a (2026-09-24): /details/nri on a song page (census fixture
      // details-nri-id-2677178824) returns COLLECTION rows — "X - Single",
      // "Y - EP", with isSingle/trackCount/songs[] and NO `plays`. Merged into
      // the song set they became phantom releases with a null stream point on
      // every capture (and falsely tripped the PROV-2 "limited time range"
      // warning). A row with no plays carries nothing the song grid measures,
      // so an nri body contributes only rows that DO carry plays; an nri body
      // with none of them is not a song-grid observation at all.
      if (role === 'details-nri') {
        results = results.filter((r) => r && r.plays != null && !Number.isNaN(Number(r.plays)));
        if (!results.length) return { roles: [] };
      }
      const win = _win(state, period);
      const incoming = results.map((r) => {
        const title = r && r.name != null ? String(r.name) : null;
        const plays = r && r.plays != null ? Number(r.plays) : null;
        // Defensive adamId→title capture: /details/songs is NOT a documented id
        // source, but if a row happens to carry one, record it (free join key).
        const did = r && (r.adamId != null ? r.adamId : (r.id != null ? r.id : (r.contentId != null ? r.contentId : null)));
        if (did != null && title != null) {
          if (!state.songTitles) state.songTitles = {};
          if (state.songTitles[String(did)] == null) state.songTitles[String(did)] = title;
        }
        return {
          title,
          isrc: null,
          allTimeStreams: period === 'ltd' ? plays : null,
          last7dStreams:  period === 'l7' ? plays : null,
          releaseDate: r && r.release != null ? r.release : null,
          signals: {
            plays,
            prevPlays: null,
            change: null,
            period,
            listeners: r && r.listenersCount != null ? Number(r.listenersCount) : null,
          },
        };
      });
      // ACCUMULATE same-period responses by title rather than replacing: a
      // large catalog may arrive as multiple paged/lazy-loaded details/songs
      // responses for the SAME period. Later entries win per title (a refire
      // of the same page refreshes rather than duplicating).
      if (Array.isArray(win.releases) && win.releases.length) {
        const byTitle = new Map();
        for (const rel of win.releases) byTitle.set(normalizeReleaseTitle(rel.title), rel);
        for (const rel of incoming) byTitle.set(normalizeReleaseTitle(rel.title), rel);
        win.releases = Array.from(byTitle.values());
      } else {
        win.releases = incoming;
      }
      // §4: `details:songs` declares a DENOMINATOR (`data.total`). Reporting it
      // is what turns "we saw the grid" into "we saw N of M of the grid".
      const total = (json && json.data && json.data.total != null) ? Number(json.data.total) : null;
      return {
        roles: ['details:songs'],
        coverage: {
          'details:songs': {
            observed: Array.isArray(win.releases) ? win.releases.length : 0,
            expected: Number.isFinite(total) ? total : null,
            source: 'api',
          },
        },
      };
    }

    case 'catalog-songs': {
      // The bare catalog song list — pairs a numeric adamId with a title so per-song
      // geo (keyed by adamId) can join a title-keyed release. DEEP-008: the field
      // names vary by Apple endpoint, so match defensively across the known shapes:
      //   • Apple Music API resources (api.music.apple.com): { id:"<adamId>",
      //     type:"songs", attributes:{ name } } — id is the adamId STRING, the title
      //     lives under attributes.name (NOT a top-level name).
      //   • A4A measure / amp catalog rows: { adamId|id|contentId, name|title }.
      // Try attributes.name first (standard resource), then top-level name/title.
      // Not a required checklist role — capture only. Never throws.
      if (!state.identity) state.identity = _identityFromUrl(url);
      if (!state.songTitles) state.songTitles = {};
      const rows = (json && json.data && Array.isArray(json.data.results)) ? json.data.results
        : (json && Array.isArray(json.data)) ? json.data
        : (Array.isArray(json) ? json : (json && Array.isArray(json.results) ? json.results : []));
      for (const r of rows) {
        const id = r && (r.adamId != null ? r.adamId
          : (r.id != null ? r.id : (r.contentId != null ? r.contentId : null)));
        const attrs = r && r.attributes;
        const title = r && (
          (attrs && attrs.name != null) ? attrs.name
            : (attrs && attrs.title != null) ? attrs.title
              : (r.name != null ? r.name : (r.title != null ? r.title : null))
        );
        if (id != null && title != null) state.songTitles[String(id)] = String(title);
      }
      return { roles: [] };
    }

    case 'kpi': {
      // STRICT KPI CLASSIFICATION CONTRACT (Phase 0). Every result is routed by
      // its target scope + filter. Only a CLEAN ARTIST TOTAL — exactly one
      // artist-scoped target, feature=plays, NO breakout, NO filter — may update
      // win.streams or satisfy a kpi:<period> role. Everything else (per-song
      // scope, demographic/location filters, breakouts) routes to its own bucket
      // and can NEVER clobber the artist top-line.
      const { period, targets } = _parseKpiQuery(url);
      const primary = targets[0] || null;
      // Identity comes ONLY from an `ami:` artist target — never a song id.
      // CAP-15: scan EVERY target, not just targets[0]; the artist identity can
      // ride on any of them (e.g. the `artistId` sibling of a song target).
      if (!state.identity) {
        for (const t of targets) {
          if (t && t.targetId && /^ami:/i.test(t.targetId)) { state.identity = t.targetId; break; }
        }
      }
      const results = (json && json.kpi && Array.isArray(json.kpi.results)) ? json.kpi.results : [];
      const win = _win(state, period);
      const first = results[0] || null;
      // Passive data-through date: the kpi envelope carries the period's endDate.
      // Higher trust than time_series; only latest_data outranks it.
      if (json && json.kpi && json.kpi.endDate) _noteCapturedAt(state, json.kpi.endDate, 'kpi_enddate');
      if (period && json && json.kpi && (json.kpi.startDate || json.kpi.endDate)) {
        state.windowSpans[period] = state.windowSpans[period] || {
          startDate: json.kpi.startDate != null ? String(json.kpi.startDate).slice(0, 10) : null,
          endDate: json.kpi.endDate != null ? String(json.kpi.endDate).slice(0, 10) : null,
        };
      }

      if (!primary) return { roles: [] };
      const { feature, breakout, viewBy, filter, geoFilter, isArtist, isSong } = primary;

      // (0) ARTIST TRENDS TOTAL — Apple's Trends-overview headline. The live SPA
      // fires it as an artist-scoped plays request with NO demo/geo filter; the
      // authoritative total is the isRollup artist row in results (the by-song
      // and by-age/by-gender requests carry the SAME rollup row as results[0]).
      // The live Trends tab fires artist-scoped plays requests (by-song / by-age /
      // by-gender), EACH carrying the bare-artist rollup row as the total — and
      // the real by-song request has TWO targets (rollup + per-song breakdown), so
      // we must NOT gate on targets.length. The rollup row is itself the safety:
      // per-song clicks (!isArtist) and demo/geo filters are gated out below, and a
      // breakout/city/station response has no clean artist-query row → _artistRollupRow
      // returns null and we fall through to the breakout/filter branches.
      const isSongView = (viewBy === 'song' || breakout === 'song');
      if (isArtist && feature === 'plays' && !filter && !geoFilter) {
        const rollup = _artistRollupRow(results);
        if (rollup && rollup.kpiTotal != null) {
          const total = Number(rollup.kpiTotal);
          if (win.streams == null || total > 0) win.streams = total;
          if (win.prevStreams == null && rollup.previousTotal != null) win.prevStreams = Number(rollup.previousTotal);
          if (win.change == null && rollup.change != null) win.change = Number(rollup.change);
          return { roles: _isKnownPeriod(period) ? [`kpi:${period}`] : [] };
        }
        // Fall back to the legacy all-songs aggregate path ONLY for a SINGLE-TARGET
        // song-view request that lacks a real rollup row (the old synthetic
        // {query:{song:'all'}} shape). The targets.length===1 guard is preserved
        // here so a multi-target period-comparison can't false-set the total via
        // the legacy path (T8.7) — the modern rollup path above already handles the
        // real 2-target by-song request without a target-count guard.
        if (isSongView && targets.length === 1) {
          const total = _allSongsTotal(results);
          if (total == null) return { roles: [] };
          if (win.streams == null || total > 0) win.streams = total;
          const agg = results.find((r) => r && r.query && String(r.query.song) === 'all') || null;
          if (agg) {
            if (win.prevStreams == null && agg.previousTotal != null) win.prevStreams = agg.previousTotal;
            if (win.change == null && agg.change != null) win.change = agg.change;
          }
          return { roles: _isKnownPeriod(period) ? [`kpi:${period}`] : [] };
        }
        // noAxis with no rollup row: fall through to branch (4) which handles the
        // old body shape (no `query` sub-object on the result row).
      }

      // ── (1) BREAKOUT requests — CAP-15: classify across ALL targets ─────────
      //
      // This branch used to gate on `primary.breakout`. The real per-song geo
      // request has targets[0] with NO breakout and targets[1] WITH
      // `breakout: territory|city`, so `primary.breakout` was undefined, the
      // branch was skipped, and execution fell through to `if (isSong) return
      // { roles: [] }` — the entire geo payload was discarded.
      //
      // Now every target that declares a breakout is classified, and the RESULT
      // ROWS are routed by the axis key their own `query` carries. targets[0]
      // keeps its identity role (the `ami:` extraction above) but loses its
      // monopoly on classification. The strict-artist-total contract in branch
      // (4) is untouched.
      //
      // U13a (2026-09-24) — a DEMOGRAPHIC-FILTERED request never enters this
      // branch. The live Trends Gender/Age control fires a 2-target request
      // whose targets BOTH carry `gender|age` and whose second target also
      // carries `breakout:"song"` (the per-song table under that filter —
      // census apple-walkthrough-1 events 241–279). Once CAP-15 started
      // classifying across ALL targets, that `breakout:"song"` pulled the
      // request in here, the song-axis rows matched no bucket, and it returned
      // `{roles:[]}` before branch (2) could read the filtered total. That is
      // the whole Apple gender/age regression after 2026-08-17. The filter is
      // the thing that defines the response; branch (2) owns it.
      const demoFiltered = !!(filter && (filter.gender != null || filter.age != null));
      const breakoutTargets = demoFiltered ? [] : targets.filter((t) => t && t.breakout);
      if (breakoutTargets.length) {
        const roles = [];
        const seenAxes = new Set();
        for (const bt of breakoutTargets) {
          const axis = String(bt.breakout);
          if (seenAxes.has(axis)) continue;
          seenAxes.add(axis);
          // Rows belonging to this breakout are the ones whose own query names
          // the axis. When NO row does (older single-target bodies that omitted
          // the axis key), fall back to the whole result set exactly as before.
          // U22 (2026-09-24 optimize-16) — radio STATION / PLAYLIST breakouts.
          // Their rows name the axis by `query.targetType` ('station' |
          // 'playlist'), never by a `query.station` key, so the axis filter
          // below found nothing, fell back to the whole result set, read every
          // row as entity-scoped and dropped it. Census apple-walkthrough-1
          // events 218 (artist, Lifetime), 368 and 460 (one song, Lifetime):
          // real station spins, all thrown away. They are routed here instead:
          // song-scoped (the target is a song) → per-song bucket; otherwise the
          // artist bucket. Values are Apple's own kpiTotal, stored verbatim.
          if (axis === 'station' || axis === 'playlist') {
            const axisRows = results.filter((r) => r && r.query
              && (String(r.query.targetType || '') === axis || r.query[axis] != null));
            const songScoped = !!bt.isSong;
            const placements = _normalizePlacementRows(axisRows, axis);
            if (!placements.length) {
              if (axisRows.length) state._parseIssues.push({ type: `apple_${axis}_rows_unidentified`, count: axisRows.length });
              continue;
            }
            const unnamed = placements.filter((p) => !p.name).length;
            if (unnamed) state._parseIssues.push({ type: `apple_${axis}_rows_unnamed`, count: unnamed });
            const per = period || 'unknown';
            if (songScoped) {
              const sid = bt.targetId != null && !/^ami:/i.test(bt.targetId) ? String(bt.targetId) : null;
              if (!sid) continue;
              const bucket = axis === 'station' ? state.songStationsByWindow : state.songPlaylistsByWindow;
              if (!bucket[sid]) bucket[sid] = {};
              bucket[sid][per] = placements;
            } else if (axis === 'station') {
              state.stationsByWindow[per] = placements;
            } else {
              state.playlistsByWindow[per] = placements;
            }
            if (axis === 'station') roles.push('stations');
            else roles.push('playlists');
            continue;
          }
          let rows = results.filter((r) => r && r.query && r.query[axis] != null);
          if (!rows.length && breakoutTargets.length === 1) rows = results;
          if (!rows.length) continue;
          // Scope from the ROWS, not from targets[0]. A row is entity-scoped
          // (song/album) when its own query says so; per-entity values never
          // merge into artist-level values, exactly as before — the only change
          // is that the rows now REACH this decision instead of being dropped.
          const entityRows = rows.filter((r) => r.query && r.query.targetType != null
            && String(r.query.targetType) !== 'artist');
          const entityScoped = entityRows.length === rows.length;
          if (entityScoped || bt.isSong) {
            const sid = (bt.targetId != null && !/^ami:/i.test(bt.targetId)) ? bt.targetId
              : (rows[0].query && rows[0].query.targetId != null ? String(rows[0].query.targetId)
                : (rows[0].query && rows[0].query.song != null ? String(rows[0].query.song) : null));
            if (axis === 'territory') {
              _songGeoBucket(state, sid, period).terrResults = rows;
              roles.push('song-geo');
            } else if (axis === 'city') {
              _songGeoBucket(state, sid, period).cityResults = rows;
              roles.push('song-geo');
            }
            continue;
          }
          if (axis === 'gender') { win.genderResults = rows; roles.push('gender'); continue; }
          if (axis === 'age') { win.ageResults = rows; roles.push('age'); continue; }
          if (axis === 'territory') { win.terrResults = rows; roles.push('territory'); continue; }
          if (axis === 'city') { win.cityResults = rows; roles.push('city'); continue; }
        }
        return { roles };
      }

      // (2) FILTERED demographic requests — the Trends Gender/Age dropdowns (one
      // value each). Real shape is target.gender/target.age (handled in _kpiTarget).
      // The bucket value is the SUM of the filtered response (the All-Songs total
      // under that filter — ground truth Male=735), reconstructed across however
      // many values the user steps through; partial is fine. NEVER touches the
      // artist top-line. Emit the gender/age role so the optional checklist item
      // lights up when data is actually present (honest UX).
      if (filter && (filter.gender != null || filter.age != null)) {
        if (isArtist && feature === 'plays') {
          const total = _demoFilterTotal(results);
          if (filter.gender != null) {
            _accumFilteredDemo(win, 'gender', String(filter.gender), total);
            // Emit 'gender:empty' when the API returned no data (null total) so
            // the checklist shows the "observed but empty for this account" marker
            // rather than leaving the step unchecked entirely (honest UX, Item 6a).
            // U22 (2026-09-24 optimize-16): also say HOW MANY values have been
            // read in this window, so the walkthrough can print "Gender 1 of 3
            // values read" instead of ticking a single pick as a full split.
            return {
              roles: total != null ? ['gender'] : ['gender:empty'],
              coverage: { gender: _demoPickCoverage(win, 'gender') },
            };
          }
          if (filter.age != null) {
            _accumFilteredDemo(win, 'age', String(filter.age), total);
            return {
              roles: total != null ? ['age'] : ['age:empty'],
              coverage: { age: _demoPickCoverage(win, 'age') },
            };
          }
        }
        return { roles: [] };
      }
      // Geo-filtered (region/city) artist plays — park it; never the artist total.
      if (geoFilter) return { roles: [] };
      // A non-demographic legacy filter object (location/playlist/etc.) — parked.
      if (filter) return { roles: [] };

      // (3) PER-SONG unfiltered plays — the song's totals come from /details/songs;
      // a song-scoped kpi must NOT clobber the artist top-line.
      if (isSong) return { roles: [] };

      // (4) ARTIST TOP-LINE — the ONLY path that may update win.streams. Strict:
      // exactly one artist-scoped target, no breakout, no filter. The extra
      // `!firstHasQuery` guard catches a filtered response even if Apple's filter
      // URL shape is one we don't yet parse — a genuine artist total has no
      // `query` sub-object on the result, whereas filtered/breakout rows do.
      const firstHasQuery = !!(first && first.query && typeof first.query === 'object');
      const isCleanArtistTotal = targets.length === 1 && isArtist && !firstHasQuery;
      if (feature === 'plays') {
        if (isCleanArtistTotal && first) {
          win.streams     = first.kpiTotal != null ? first.kpiTotal : null;
          win.prevStreams = first.previousTotal != null ? first.previousTotal : null;
          win.change      = first.change != null ? first.change : null;
        }
        const knownRole = (isCleanArtistTotal && _isKnownPeriod(period)) ? [`kpi:${period}`] : [];
        return { roles: knownRole };
      }
      // Other artist top-line features (only when artist-scoped + single target).
      if (isCleanArtistTotal && feature === 'listeners')  { win.avgDailyListeners = first ? (first.kpiAverage != null ? first.kpiAverage : null) : null; return { roles: [] }; }
      if (isCleanArtistTotal && feature === 'tags')       { win.shazams = first ? (first.kpiTotal != null ? first.kpiTotal : null) : null; return { roles: [] }; }
      if (isCleanArtistTotal && feature === 'spins')      { win.radioSpins = first ? (first.kpiTotal != null ? first.kpiTotal : null) : null; return { roles: [] }; }
      if (isCleanArtistTotal && feature === 'unit_sales') { win.purchases = first ? (first.kpiTotal != null ? first.kpiTotal : null) : null; return { roles: [] }; }
      return { roles: [] };
    }

    default:
      return null;
  }
}

// ── Per-window normalization (mirrors extension collect() §4c/§4d) ───────────

function _normalizeWindow(state, win) {
  const out = {
    streams: win.streams, prevStreams: win.prevStreams, change: win.change,
    avgDailyListeners: win.avgDailyListeners, shazams: win.shazams,
    radioSpins: win.radioSpins, purchases: win.purchases,
    demographics: null,
    geo: { countries: [], cities: [] },
    releases: Array.isArray(win.releases) ? win.releases : [],
    timeSeries: Array.isArray(win.timeSeries) ? win.timeSeries : null,
  };

  if (win.genderResults || win.ageResults) {
    const genderResults = win.genderResults || [];
    const ageResults = win.ageResults || [];
    const genderTotal = genderResults.reduce((s, r) => s + (r.kpiTotal != null ? r.kpiTotal : 0), 0);
    const ageTotal = ageResults.reduce((s, r) => s + (r.kpiTotal != null ? r.kpiTotal : 0), 0);

    const genderCounts = {};
    for (const r of genderResults) {
      const label = GENDER_MAP[r && r.query ? r.query.gender : undefined];
      if (label != null) genderCounts[label] = r.kpiTotal != null ? r.kpiTotal : null;
    }
    const ageCounts = {};
    for (const r of ageResults) {
      const label = AGE_MAP[r && r.query ? r.query.age : undefined];
      if (label != null) ageCounts[label] = r.kpiTotal != null ? r.kpiTotal : null;
    }

    out.demographics = {
      gender: {
        male:        _pct(genderCounts.male, genderTotal),
        female:      _pct(genderCounts.female, genderTotal),
        // NO nonBinary key: Apple's GENDER_MAP (0/1/2) structurally has no
        // non-binary code, so Apple can NEVER report it. Emitting a permanent
        // pct:null bucket here used to persist a forever-grey "Not reported"
        // row (owner ruling: structurally-absent buckets must not appear at
        // all). `unspecified` (code 0) IS a real Apple category and stays.
        unspecified: _pct(genderCounts.unspecified, genderTotal),
      },
      age: {
        '<18':   _pct(ageCounts['<18'], ageTotal),
        '18-24': _pct(ageCounts['18-24'], ageTotal),
        '25-34': _pct(ageCounts['25-34'], ageTotal),
        '35-44': _pct(ageCounts['35-44'], ageTotal),
        '45-54': _pct(ageCounts['45-54'], ageTotal),
        '55-64': _pct(ageCounts['55-64'], ageTotal),
        '65+':   _pct(ageCounts['65+'], ageTotal),
      },
      _genderCounts: genderCounts,
      _ageCounts: ageCounts,
    };
  }

  if (Array.isArray(win.terrResults)) {
    out.geo.countries = win.terrResults.map((r) => {
      const tid = r && r.query && r.query.territory != null ? String(r.query.territory) : null;
      const dict = tid ? (state.territoryDict.get(tid) || {}) : {};
      // CAP-19: the row's OWN meta is the preferred source. The dictionary is
      // keyed by numeric id while kpi rows key territories by ISO3, so the
      // lookup misses outright; and one observed dictionary row carried a
      // mismatched area code. Dictionary → ISO code → null, in that order after
      // the row's own name.
      const meta = _rowGeoMeta(r);
      const name = (meta && meta.name != null) ? meta.name
        : (dict.name != null ? dict.name
          : (dict.countryCode != null ? dict.countryCode
            : (meta && meta.countryCode != null ? meta.countryCode
              : (tid != null ? tid : null))));
      const adl = _geoListeners(r); // ADL rides free via &features=listeners
      return {
        code: dict.countryCode != null ? dict.countryCode
          : (meta && meta.countryCode != null ? meta.countryCode : null),
        name,
        listeners: r.kpiTotal != null ? r.kpiTotal : null, // Apple gives PLAYS here (back-compat: do not rename)
        activeListeners: adl,        // Avg Daily Listeners → persists to audience_geo.active_listeners
        avgDailyListeners: adl,      // explicit alias (same value)
        activePct: null,
      };
    });
  }

  if (Array.isArray(win.cityResults)) {
    out.geo.cities = win.cityResults.map((r) => {
      const cid = r && r.query && r.query.city != null ? String(r.query.city) : null;
      const dict = cid ? (state.cityDict.get(cid) || {}) : {};
      const adl = _geoListeners(r);
      // CAP-19: every city-scoped kpi row carries the city name on the SAME
      // object as the opaque id — read it BEFORE synthesising a `City <id>`
      // placeholder, and prefer it over the dictionary (which is not fully
      // trustworthy). The placeholder remains only so a truly nameless row
      // survives rather than vanishing (audience_geo.name is NOT NULL).
      const meta = _rowGeoMeta(r);
      const name = (meta && meta.name != null) ? meta.name
        : (dict.name != null ? dict.name : (cid != null ? `City ${cid}` : null));
      return {
        name,
        region: (meta && meta.region != null) ? meta.region
          : (dict.region != null ? dict.region : null),
        country: (meta && meta.countryCode != null) ? meta.countryCode
          : (dict.country != null ? dict.country : null),
        listeners: r.kpiTotal != null ? r.kpiTotal : null,
        activeListeners: adl,
        avgDailyListeners: adl,
        activePct: null,
      };
    });
  }

  return out;
}

// Normalize per-song geo (state.songGeo) into the payload. Each adamId carries its
// territory/city rows joined through the SAME dictionaries as the artist geo, plus
// the ADL that rides free. Shape: { [adamId]: { [period]: { countries, cities } } }.
// A country with no resolvable name (no dict entry, no ISO code) is dropped (there
// is nothing meaningful to show); a nameless city falls back to its id so it
// survives. Verdict: ONLY plays + ADL per row — never the sparse per-song Shazam/
// radio geo (Section 1 routes only territory/city breakouts into songGeo).
function _normalizeSongGeo(state) {
  const out = {};
  const sg = state.songGeo || {};
  for (const sid of Object.keys(sg)) {
    const perPeriod = {};
    const periods = sg[sid] || {};
    for (const period of Object.keys(periods)) {
      const b = periods[period] || {};
      const countries = Array.isArray(b.terrResults) ? b.terrResults.map((r) => {
        const tid = r && r.query && r.query.territory != null ? String(r.query.territory) : null;
        const dict = tid ? (state.territoryDict.get(tid) || {}) : {};
        const meta = _rowGeoMeta(r); // CAP-19 — the row's own name wins
        const name = (meta && meta.name != null) ? meta.name
          : (dict.name != null ? dict.name
            : (dict.countryCode != null ? dict.countryCode
              : (meta && meta.countryCode != null ? meta.countryCode
                : (tid != null ? tid : null))));
        const adl = _geoListeners(r);
        return {
          code: dict.countryCode != null ? dict.countryCode
            : (meta && meta.countryCode != null ? meta.countryCode : null),
          name,
          listeners: r.kpiTotal != null ? r.kpiTotal : null, // PLAYS
          avgDailyListeners: adl,
          activeListeners: adl,
        };
      }).filter((c) => c.name != null) : [];
      const cities = Array.isArray(b.cityResults) ? b.cityResults.map((r) => {
        const cid = r && r.query && r.query.city != null ? String(r.query.city) : null;
        const dict = cid ? (state.cityDict.get(cid) || {}) : {};
        const adl = _geoListeners(r);
        const meta = _rowGeoMeta(r); // CAP-19 — the row's own name wins
        const name = (meta && meta.name != null) ? meta.name
          : (dict.name != null ? dict.name : (cid != null ? `City ${cid}` : null));
        return {
          name,
          region: (meta && meta.region != null) ? meta.region
            : (dict.region != null ? dict.region : null),
          country: (meta && meta.countryCode != null) ? meta.countryCode
            : (dict.country != null ? dict.country : null),
          listeners: r.kpiTotal != null ? r.kpiTotal : null,
          avgDailyListeners: adl,
          activeListeners: adl,
        };
      }).filter((c) => c.name != null) : [];
      if (countries.length || cities.length) perPeriod[period] = { countries, cities };
    }
    if (Object.keys(perPeriod).length) out[sid] = perPeriod;
  }
  return out;
}

// Canonical preference order when choosing ONE window's slice. Geo/demographics
// are window-specific metrics (Apple's "4-week listeners" ≠ "12-week listeners"),
// so we pick a single best window per section rather than blending numbers across
// windows. l28 is Apple's default ("4 Weeks"); fall through to the next richest
// window the user actually browsed.
const WINDOW_PREF = ['l28', 'l30', 'l84', 'l7', 'ltd'];

// CAP-13/NC-13 — the territory BREAKOUT request is one the modern Places UI
// barely issues, and never under l28: the only window that ever has countries is
// `ltd`, which WINDOW_PREF puts LAST. Move `ltd` to the front for the
// country-scope pick SPECIFICALLY; every other scope keeps WINDOW_PREF. This is
// not a name fallback (name resolution is not the cause) — it is picking the
// window that actually carries the data.
const COUNTRY_WINDOW_PREF = ['ltd', 'l28', 'l30', 'l84', 'l7'];

function _orderedPeriods(windows, pref = WINDOW_PREF) {
  const head = pref.filter((p) => windows[p]);
  const rest = Object.keys(windows).filter((p) => !pref.includes(p));
  return head.concat(rest);
}

// First window (in preference order) whose normalized slice satisfies `has`.
function _pickWindow(windows, has, pref = WINDOW_PREF) {
  for (const p of _orderedPeriods(windows, pref)) {
    if (has(windows[p])) return windows[p];
  }
  return null;
}

// Same pick, returning the period KEY. CAP-7: `period.label` must be DERIVED
// from the window `_pickWindow` actually returned — it was hardcoded to 'l28',
// so a capture taken in any other window was stamped with a window it never
// requested.
function _pickWindowKey(windows, has, pref = WINDOW_PREF) {
  for (const p of _orderedPeriods(windows, pref)) {
    if (has(windows[p])) return p;
  }
  return null;
}

// Union releases across EVERY window so a song the user viewed under any window
// (e.g. Top Songs under 12 weeks) still imports. Per title: lifetime streams come
// from the ltd window (the only one that fills allTimeStreams), 7-day from l7, and
// releaseDate/signals/isrc from the first window that has them (l28-preferred).
function _mergeReleases(windows) {
  const byTitle = new Map();
  for (const p of _orderedPeriods(windows)) {
    const rels = windows[p] && Array.isArray(windows[p].releases) ? windows[p].releases : [];
    for (const rel of rels) {
      // Canonical key (matches the DB's canonical_key) so a feat-credited spelling
      // in one window and the bare title in another collapse to ONE merged release
      // — otherwise both upsert the same row and the later window clobbers it.
      const key = normalizeReleaseTitle(rel && rel.title != null ? rel.title : '');
      if (!key) continue;
      const cur = byTitle.get(key);
      if (!cur) {
        byTitle.set(key, {
          title: rel.title,
          isrc: rel.isrc != null ? rel.isrc : null,
          allTimeStreams: rel.allTimeStreams != null ? rel.allTimeStreams : null,
          last7dStreams: rel.last7dStreams != null ? rel.last7dStreams : null,
          releaseDate: rel.releaseDate != null ? rel.releaseDate : null,
          signals: rel.signals || null,
        });
      } else {
        if (cur.allTimeStreams == null && rel.allTimeStreams != null) cur.allTimeStreams = rel.allTimeStreams;
        if (cur.last7dStreams == null && rel.last7dStreams != null) cur.last7dStreams = rel.last7dStreams;
        if (cur.releaseDate == null && rel.releaseDate != null) cur.releaseDate = rel.releaseDate;
        if (cur.isrc == null && rel.isrc != null) cur.isrc = rel.isrc;
        if (cur.signals == null && rel.signals) cur.signals = rel.signals;
      }
    }
  }
  return Array.from(byTitle.values());
}

function buildPayload(state) {
  const windows = {};
  for (const [period, raw] of Object.entries(state.windows)) {
    windows[period] = _normalizeWindow(state, raw);
  }

  // Account-level signals are window metrics — read them all from ONE window
  // (prefer l28, else the richest window the user browsed; with the time_series
  // fallback, streams may be present even when the user never opened Trends KPIs).
  const hasAccountSignal = (w) => w && (w.streams != null || w.avgDailyListeners != null
    || w.shazams != null || w.radioSpins != null || w.purchases != null);
  const acctKey = _pickWindowKey(windows, hasAccountSignal)
    || (windows['l28'] ? 'l28' : null);
  const acct = (acctKey && windows[acctKey]) || {};

  // Releases: UNION across all windows — fixes the multi-window import-drop where
  // songs viewed under a non-l28 window were silently discarded at export.
  const releases = _mergeReleases(windows);

  // Attach adamId(s) to each release by matching the catalog title map
  // (normalizeReleaseTitle) so Section 2 can store payload_json.adamIds and join
  // per-song geo by EXACT numeric id (never lossy title). Best-effort: only when
  // catalog/<id>/songs (or a details row) supplied an id→title pairing. A single
  // release can legitimately carry multiple adamIds (variant spellings).
  const songTitlesForJoin = (state.songTitles && typeof state.songTitles === 'object') ? state.songTitles : {};
  const adamIdsByTitleKey = {};
  for (const adamId of Object.keys(songTitlesForJoin)) {
    const key = normalizeReleaseTitle(songTitlesForJoin[adamId] != null ? songTitlesForJoin[adamId] : '');
    if (!key) continue;
    if (!adamIdsByTitleKey[key]) adamIdsByTitleKey[key] = [];
    if (!adamIdsByTitleKey[key].includes(String(adamId))) adamIdsByTitleKey[key].push(String(adamId));
  }
  for (const rel of releases) {
    const key = normalizeReleaseTitle(rel && rel.title != null ? rel.title : '');
    const ids = key ? adamIdsByTitleKey[key] : null;
    if (ids && ids.length) { rel.adamIds = ids.slice(); rel.adamId = ids[0]; }
  }

  // Geo: best non-empty window per scope (countries & cities chosen independently
  // so a partially-loaded window can't blank the other scope).
  const countriesWin = _pickWindow(
    windows,
    (w) => w && w.geo && w.geo.countries && w.geo.countries.length,
    COUNTRY_WINDOW_PREF // CAP-13 — ltd first, and ONLY for the country scope
  );
  const citiesWin    = _pickWindow(windows, (w) => w && w.geo && w.geo.cities && w.geo.cities.length);
  const geo = {
    countries: countriesWin ? countriesWin.geo.countries : [],
    cities: citiesWin ? citiesWin.geo.cities : [],
  };

  // Demographics: best window that carries them (any window — fixes the drop where
  // gender/age viewed under a non-l28 window never imported).
  const demoWin = _pickWindow(windows, (w) => w && w.demographics != null);
  const demographics = demoWin ? demoWin.demographics : null;

  const capturedAt = state.capturedAt || new Date().toISOString().slice(0, 10);

  // CAP-7: the honest label for the account block. When no window carried an
  // account signal at all there is nothing to label, and 'unknown' says so
  // rather than claiming a default window that was never requested.
  const periodLabel = acctKey || (Object.keys(windows).length ? _orderedPeriods(windows)[0] : 'unknown');

  const payload = createStreamingPayload({
    platform: PLATFORM,
    artistRef: {
      id: state.identity != null ? state.identity : null,
      url: state.identity
        ? `https://artists.apple.com/ui/measure/artist/${encodeURIComponent(state.identity)}?period=w4`
        : null,
      name: state.artistName != null ? state.artistName : null,
    },
    capturedAt,
    // CAP-7 — DERIVED, never hardcoded. The account block comes from the window
    // `_pickWindow` selected, so the label must name THAT window. A capture
    // taken entirely in l56 or ytd used to be stamped `l28`.
    period: { start: null, end: null, label: periodLabel },
    account: {
      followers: null,              // Apple has no followers metric
      monthlyListeners: null,       // Apple has no monthly-listeners metric
      monthlyActiveListeners: null,
      newActiveListeners: null,
      superListeners: null,
      streams: acct.streams != null ? acct.streams : null,
      saves: null,
      playlistAdds: null,
      streamsPerListener: null,
    },
    geo,
    releases,
    sources: { playlists: [], streamSources: [] },
    signals: {
      avgDailyListeners: acct.avgDailyListeners != null ? acct.avgDailyListeners : null,
      shazams: acct.shazams != null ? acct.shazams : null,
      radioSpins: acct.radioSpins != null ? acct.radioSpins : null,
      purchases: acct.purchases != null ? acct.purchases : null,
      prevStreams: acct.prevStreams != null ? acct.prevStreams : null,
      streamsChange: acct.change != null ? acct.change : null,
      windows,
      // ── §7 dual-emit extension ─────────────────────────────────────────────
      tagged: {
        // Which window each payload section actually came from — the claim the
        // hardcoded 'l28' label used to hide.
        accountWindow: acctKey,
        countriesWindow: countriesWin ? _pickWindowKey(windows,
          (w) => w === countriesWin, COUNTRY_WINDOW_PREF) : null,
        citiesWindow: citiesWin ? _pickWindowKey(windows, (w) => w === citiesWin) : null,
        demographicsWindow: demoWin ? _pickWindowKey(windows, (w) => w === demoWin) : null,
        observedPeriods: Object.keys(windows),
        windowSpans: state.windowSpans,
        milestones: state.milestones,
        playlistsByWindow: state.playlistsByWindow,
        stationsByWindow: state.stationsByWindow,
        songPlaylistsByWindow: state.songPlaylistsByWindow,
        songStationsByWindow: state.songStationsByWindow,
        albumDetails: state.albumDetails,
        shazam: state.shazam,
        // U22: the Shazam chart total as a number (Apple sends it as a string,
        // e.g. {"data":"0"}), null when it was not read or is not numeric.
        shazamTotal: _shazamTotal(state.shazam && state.shazam.total),
        parseIssues: state._parseIssues,
      },
    },
  });

  if (demographics) {
    payload.demographics = { gender: demographics.gender, age: demographics.age };
  }

  // Per-song geo (the flagship feature) → release_geo via sync-import. OMITTED
  // entirely when empty so an empty session adds no payload weight (the renderer
  // loads it through a SEPARATE IPC, v2:audience:releaseGeo:load). The titles map
  // (adamId → raw title) is the fallback join key when a release didn't carry an
  // adamId. Canonical contract name: payload.releaseGeo (NOT data.songGeo).
  const songGeo = _normalizeSongGeo(state);
  if (Object.keys(songGeo).length) {
    payload.releaseGeo = { byAdamId: songGeo, titles: songTitlesForJoin };
  }
  // capturedAtSource: keep the legacy 'fallback' sentinel for the no-date case
  // (downstream provenance checks for it); otherwise the granular passive source.
  payload.capturedAtSource = state.capturedAt
    ? (state.capturedAtSource || 'meta')
    : 'fallback';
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
  _parseKpiQuery,
  _allSongsTotal,
  _artistRollupRow,
  _demoFilterTotal,
  _geoListeners,
  _normalizeSongGeo,
  _insightsPlaysTotal,
  _insightsTimeSeries,
  _insightsDemo,
  _parseMilestones,
  _normalizePlacementRows,
  _shazamTotal,
  _demoPickCoverage,
  _rowGeoMeta,
  _pickWindowKey,
  ACCEPTED_PERIODS,
  WINDOW_PREF,
  COUNTRY_WINDOW_PREF,
  GENDER_MAP,
  AGE_MAP,
};
