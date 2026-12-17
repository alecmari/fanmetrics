// screens/explore/families/geo.js — U-52, family B2: GEOGRAPHY.
//
// CONTRACT: EXPLORE-REFINED.html
//   :1000-1335 the shared WORLD MAP ENGINE — owned by U-14, CONSUMED here.
//              Nothing in this file re-implements a projection, a topology, a
//              symbol ramp or a cluster: it calls `worldMapHTML()` and lets
//              `initGeoMaps()` (already booted on every render from app.js:3613)
//              wire the hover/pin/keyboard behaviour.
//   :1233-1256 `audGeoPoints()` — ranked rows → map points, so the two surfaces
//              can never disagree about a name or a value. Ported by U-14 as
//              `geoPointsFromRows()`; consumed here.
//   :1258-1310 `cGeo()` — the headline, the `noTotal` ⓘ, the city rows, the
//              split bar + its two `nostate()` refusals, the international tail
//              and its legend note.
//   :1311-1335 `wireGeoMap()` — the 4-unit cluster radius and the metro naming
//              rule ("only a cluster that actually contains a Kansas City earns
//              the metro name — Denver + Aurora also merge at this radius").
//
// §4 D-07 — THIS IS A PENDING / AWAITING-COLLECTOR FAMILY. There is no passive
// per-song geography collector: Spotify exposes location on a ROLLING 28-day
// window per song, so two captures can never be differenced, and what exists in
// the store are hand-captured windows. The family menu therefore carries U-50's
// `AWAITING COLLECTOR` badge (families.js `INV.geo.pending`), and this body's
// FIRST state is "no song is selected", not a chart.
//
// It is NOT, however, a blank pane. Whatever `release_geo` windows the store
// really holds are drawn in full — map, ranked cities, split bar, international
// tail — and every one of them is a real captured row. What the family refuses
// to do is invent a song, a share, or a total it does not have.
//
// L2 — NO SYNTHESIS. Every symbol, every row and every segment width comes from
// a captured `release_geo` entry. The split bar's three segments are drawn ONLY
// when all three widths are defined; when they are not, the panel prints the
// typed refusal instead of a partial bar, because a partial bar reads as "the
// rest is international", which is not something this capture knows.
//
// L1 deviations recorded in this file: D-U52-5 (the "metro" is derived from the
// top city cluster inside the top country, not baked to one city), D-U52-6 (no
// per-song stream total exists separately from the geo rows, so the share
// denominator is the summed captured country total and the surface says so),
// D-U52-8 (city coordinates are resolved in the LOADER — since 2026-09-24
// through the map instrument's own GeoNames resolver, `cityLatLon`), D-U52-9 (the tail kicker
// says "listeners", which is what `release_geo` actually holds; the artifact's
// caveat sentence is carried verbatim, "streams" included).

import { escapeHtml, formatFullNumber, formatCompactNumber, platformGlyph } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { pr } from '../../../adapters/_shared/format.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../../components/popover-content.js';
import {
  worldMapHTML, worldMapStats, worldMapNotes, geoPointsFromRows, placePoints, clusterPoints, isoOf,
  whenCityIndexReady, cityLatLon,
} from '../../../components/geo-map.js';
import { registerFamilyBody } from '../view.js';
import { defaultParams } from '../families.js';
import { finiteNum, sharePct, geomPct } from './growth.js';
// S9 · U3 (E-2, one-answer register) — see answer-shape.js's header.
import { unanswerable, value } from '../answer-shape.js';
import { renderAnswerRegister, withFoot } from '../answer-register.js';

/** The artifact's cluster radius, in viewBox units (:1311-1314). ≈15 miles. */
const CLUSTER_RADIUS = 4;

/** The map's container id — also the key its ⓘ notes are registered under. */
const MAP_ID = 'explore-geo';

/** How many city rows the ranked list shows before it stops. */
const CITY_ROWS = 12;

// The selected-song answer is a route-level absence in the transparent
// investigation canvas. The earlier typed geo headline/subline states use the
// existing B253 canvas treatment; this wrapper covers only the no-selection
// branch and does not touch panel-local map refusals.
function fullDate(iso) {
  if (!iso) return null;
  const t = Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

/**
 * 2026-09-24 optimize-16 (U1 item 50). The captured windows are not all rolling:
 * Apple's per-song geography is `ltd` (lifetime to date) or `ytd`, cumulative as
 * of the capture. Only an `lNN` window (Spotify's `l28`) is rolling. The old
 * chip said "rolling · capture or lose" over every window.
 */
function isRollingPeriod(period) {
  return /^l\d+$/i.test(String(period || '')) || /28/.test(String(period || ''));
}
function periodLabel(period) {
  const p = String(period || '').toLowerCase();
  if (p === 'ltd') return 'lifetime to date';
  if (p === 'ytd') return 'year to date';
  const m = /^l(\d+)$/.exec(p);
  return m ? `last ${m[1]} days` : (p || 'this window');
}

/**
 * Which platform's window to read, when a song has several. Apple Music first —
 * it is where every captured per-song window in the store actually comes from —
 * then the platform with the most captured rows. Never a hardcoded platform.
 */
const PLATFORM_PREFERENCE = Object.freeze(['applemusic', 'apple', 'spotify']);
function platformRank(p) {
  const i = PLATFORM_PREFERENCE.indexOf(String(p && p.platformKey || ''));
  return i < 0 ? PLATFORM_PREFERENCE.length : i;
}
const rowCount = (p) => (p && Array.isArray(p.scopes) ? p.scopes : [])
  .reduce((n, sc) => n + (Array.isArray(sc.entries) ? sc.entries.length : 0), 0);

/** The unit the captured `listeners` column holds for this platform. */
export function geoUnitWord(platformKey) {
  // release_geo.listeners stores Apple PLAYS (migration 024_release_geo.sql:31).
  // Spotify per-song geography (1.6 · U22) stores per-song STREAMS.
  if (platformKey === 'spotify') return 'streams';
  return platformKey === 'applemusic' || platformKey === 'apple' ? 'plays' : 'listeners';
}

/** The dashboard a window was captured from, for the provenance sentence. */
export function geoSourceName(platformKey) {
  return sourceName(platformKey);
}
function sourceName(platformKey) {
  if (platformKey === 'applemusic' || platformKey === 'apple') return 'Apple Music for Artists';
  if (platformKey === 'spotify') return 'Spotify for Artists';
  return 'the platform\u2019s artist dashboard';
}

// ── 1 · THE ⓘ BODIES ────────────────────────────────────────────────────────
//
// `xp:geo:` — this family's own prefix, one member of the S9 U7 consolidated
// `xp:` ⓘ idiom (see screens/explore/pop-keys.js's header). U-51's group holds
// `xp:fam-a:`, timing.js holds `xp:timing:`, U-14's map engine holds a
// per-instance `${MAP_ID}:` (unrelated mechanism — see §1b below). No
// registration collision.

const POP_PREFIX = 'xp:geo:';

function popArg(v) {
  return encodeURIComponent(v == null ? '' : String(v));
}

export function geoPopKey(kind, ...args) {
  return POP_PREFIX + [popArg(kind)].concat(args.map(popArg)).join(':');
}

export function geoWhy(key, aria) {
  return (
    '<button type="button" class="whyq" data-action="pop"'
    + ` data-pop="${escapeHtml(key)}"`
    + ` aria-label="${escapeHtml(aria)}" aria-expanded="false">ⓘ</button>`
  );
}

function decodeKey(rest) {
  return String(rest || '').split(':').map((s) => {
    try { return decodeURIComponent(s); } catch (_) { return s; }
  });
}

registerPopKeys({
  [POP_PREFIX]: (rest) => {
    const parts = decodeKey(rest);
    const kind = parts[0];

    // The split bar's THREE refusals (`notot`, `nocountries`, `nocities`).
    // THREE DIFFERENT FACTS, three different sentences — the same A5 rule the
    // timing family's two no-baseline reasons obey. These keys belong to the
    // split bar alone; the map, the city list and the tail each have their own.
    if (kind === 'notot') {
      return popKicker('no total to divide by')
        + popBody('The captured country total for this window is zero or absent, so no share '
          + 'of it can be computed — there is nothing to divide by.')
        + popMeta('A split bar is a set of shares of one total. Nothing is drawn at 0% to '
          + 'imply a measured share. The counts below are what was actually captured.');
    }
    if (kind === 'nocountries') {
      return popKicker('no country rows')
        + popBody('The three segments are metro, rest-of-country, and international. '
          + 'Rest-of-country and international are both derived from the top country row, and '
          + 'no country rows were captured for this window — so two of the three segments have '
          + 'no defined width.')
        + popMeta('A partial bar would read as "the rest is international", which is not '
          + 'something this capture knows.');
    }

    if (kind === 'cities-only') {
      return popKicker('city symbols only')
        + popBody('The country rows for this song are the international tail below. Plotting '
          + 'both would draw a country circle on top of a city circle inside it and count the '
          + 'same listeners twice.')
        + popMeta('Places within roughly 15 miles of each other merge into one ringed symbol. '
          + 'The ring is drawn hollow so the towns inside it stay readable, and its readout '
          + 'names every place it absorbed.');
    }

    if (kind === 'denominator') {
      const total = parts[1] || '0';
      return popKicker('what the shares divide by')
        + popBody(`Every share on this panel divides by ${total} — the SUM OF THE CAPTURED `
          + 'COUNTRY ROWS for this window, not a separately reported stream total.')
        + popMeta('No per-song stream total is captured alongside the geography, so the rows '
          + 'are their own denominator. A country that was never captured is not in it.');
    }

    if (kind === 'metro') {
      const names = parts[1] || '';
      return popKicker('what "metro" means here')
        + popBody('The metro is the cluster of captured cities within roughly 15 miles of the '
          + `largest one${names ? `: ${names}` : ''}.`)
        + popMeta('It is derived from the captured city rows at the same radius the map merges '
          + 'symbols at, so the bar and the map are describing the same cluster. It is not a '
          + 'metropolitan-area boundary reported by anyone.');
    }

    if (kind === 'window') {
      const period = parts[1] || 'this';
      const captured = parts[2] || '';
      const source = parts[3] || 'capture';
      if (!isRollingPeriod(period)) {
        return popKicker('one captured window')
          + popBody(`This window (${periodLabel(period)}) is cumulative as of the day it was `
            + 'captured. It is one snapshot, not a trend — nothing here is a change over time.')
          + popMeta(`Window captured ${captured || 'at an unrecorded time'} via ${source}. `
            + 'There is no passive collector for per-song geography yet.');
      }
      return popKicker('capture or lose')
        + popBody(`This is a ${period} ROLLING window and it is overwritten in place. A week `
          + 'you do not capture is gone for good, and two captures must never be subtracted '
          + 'from each other to make a delta.')
        + popMeta(`Window captured ${captured || 'at an unrecorded time'} via ${source}. `
          + 'There is no passive collector for per-song geography yet.');
    }

    if (kind === 'nocities') {
      return popKicker('no city rows')
        + popBody('The metro segment is the cluster of captured cities inside the top country. '
          + 'No captured city row resolves to that country for this window, so that segment '
          + 'has no defined width.')
        + popMeta('The country counts below are shown unchanged. Nothing is drawn at 0% to '
          + 'imply a measured share.');
    }

    // The map's and the ranked list's refusals are about CITY rows, and neither
    // is about the split bar — they had been pointed at `nocountries`, whose body
    // is written solely about the three split segments. A5: one typed reason per
    // typed fact, so each surface names the thing IT could not draw.
    if (kind === 'nocitymap') {
      return popKicker('no city rows')
        + popBody('The map plots one symbol per captured city. No city row was captured for '
          + 'this song and window, so there is nothing to place on it.')
        + popMeta('An empty map is drawn as this line rather than as blank paper, so a bare '
          + 'outline is never mistaken for "we looked and found nobody".');
    }
    if (kind === 'nocitylist') {
      return popKicker('no city rows')
        + popBody('This list ranks the captured cities for this song and window. No city row '
          + 'was captured, so it has nothing to rank.')
        + popMeta('The country counts on this screen are unaffected — city and country rows '
          + 'are captured as separate scopes and either can be absent alone.');
    }

    // The tail's OWN two refusals. The tail is every country BELOW the top one,
    // so "one country captured" and "no countries captured" are different facts
    // and neither of them is the split bar's.
    if (kind === 'tail-none') {
      return popKicker('no country rows')
        + popBody('The international tail lists every country below the top one. No country '
          + 'row was captured for this song and window, so there is no top country and no '
          + 'tail beneath it.')
        + popMeta('Nothing is inferred from the city rows: a city capture does not tell this '
          + 'surface what the country totals were.');
    }
    if (kind === 'tail-one') {
      return popKicker('one country captured')
        + popBody('The international tail lists every country below the top one. Exactly one '
          + 'country row was captured for this song and window, and it IS the top country — '
          + 'so there is nothing below it to list.')
        + popMeta('This is not the same as "no international listeners". A single captured '
          + 'row means one country was recorded, not that the others were measured at zero.');
    }

    if (kind === 'awaiting') {
      const n = parts[1] || '0';
      return popKicker('awaiting collector')
        + popBody('Per-song location comes from captured windows in the platforms\u2019 artist '
          + 'dashboards (Apple Music for Artists, Spotify for Artists). There is no passive '
          + 'collector for it, so per-song geography exists only for songs whose window was '
          + 'captured.')
        + popMeta(`${n} song window(s) are in the store right now. This surface will fill in `
          + 'on its own as captures arrive; nothing is drawn for a song that has none.');
    }

    return '';
  },
});

// ── 1b · THE MAP ENGINE'S OWN TWO ⓘ, MADE LIVE (defect repair, in-lane) ─────
//
// FOUND BY DIRECT EXECUTION, not by reading: `components/geo-map.js` registers
// its popover bodies under the prefix `geomap:` (`_NOTES` keyed `<id>:<slot>`)
// but `whyMark()` emits `data-pop="<id>:<slot>"` WITHOUT that prefix
// (geo-map.js:431/437/446/448). Every world map in the tree therefore ships two
// DEAD ⓘ buttons — the scale key ("Symbol AREA is the value…", "Countries with
// no captured rows are left as plain paper…") and the unplaced-rows note, which
// is precisely the honesty affordance acceptance (c) is about.
//
// The one-line real fix is `whyMark(POP_PREFIX + key, …)` inside geo-map.js,
// which is U-14's file and not on this unit's R: list. This registration is the
// in-lane repair: a prefix scoped to THIS map's id only, resolving through the
// engine's own exported `worldMapNotes()`, so no sentence is restated here. It
// cannot collide with another surface's map, and when U-14's file is fixed the
// emitted key changes to `geomap:…` and this registration simply stops being
// consulted. Reported as CQ-U52-1.
registerPopKeys({
  [`${MAP_ID}:`]: (rest) => {
    const note = worldMapNotes(MAP_ID, String(rest || ''));
    if (!note || !note.parts.length) return '';
    return popKicker(note.kicker)
      + note.parts.map((s) => popBody(s)).join('')
      + (note.meta ? popMeta(note.meta) : '');
  },
});

// ── 2 · THE LOADER ──────────────────────────────────────────────────────────

/**
 * loadGeoFamilyVM(accountId) → `{ unread, available, songs }` | null
 *
 * ONE read: `window.api.v2.audience.releaseGeo(accountId, null)`, which is the
 * read model's `loadReleaseGeoAll` — every release that has per-song geo, joined
 * to its title, each carrying the SAME `platforms[].scopes[].entries[]` shape
 * `loadReleaseGeo` returns for one release. Reading them all at once is what
 * lets the song chip re-derive on a plain repaint (`chipset` does not reload).
 *
 * NO `personaId`. Streaming is ARTIST-LEVEL; per-song geography has no persona.
 *
 * `unread: true` and `available: false` are DIFFERENT ANSWERS and are kept
 * apart: "the store could not be read" and "the store holds no per-song
 * geography" must never print the same sentence.
 */
export async function loadGeoFamilyVM(accountId) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const load = api && api.v2 && api.v2.audience && api.v2.audience.releaseGeo;
  if (typeof load !== 'function') return { unread: true, available: false, songs: [] };

  let res = null;
  try {
    res = await load(accountId, null, null);
  } catch (_) {
    return { unread: true, available: false, songs: [] };
  }
  const vm = res && res.ok === true && res.data ? res.data : res;
  if (!vm || typeof vm !== 'object') return { unread: true, available: false, songs: [] };
  if (vm.available !== true || !Array.isArray(vm.songs)) {
    return { unread: false, available: false, songs: [] };
  }

  const out = {
    unread: false,
    available: true,
    songs: vm.songs.map((s) => ({
      id: s && s.releaseId != null ? String(s.releaseId) : null,
      title: s && s.title != null ? String(s.title) : null,
      plays: finiteNum(s && s.plays == null ? null : Number(s.plays)),
      platforms: (s && s.geo && Array.isArray(s.geo.platforms) ? s.geo.platforms : []).map((p) => ({
        platformKey: p && p.platformKey ? String(p.platformKey) : null,
        capturedAt: p && p.capturedAt ? String(p.capturedAt) : null,
        source: p && p.source ? String(p.source) : null,
        scopes: (p && Array.isArray(p.scopes) ? p.scopes : []).map((sc) => ({
          scope: sc && sc.scope ? String(sc.scope) : null,
          period: sc && sc.period != null ? String(sc.period) : null,
          entries: (sc && Array.isArray(sc.entries) ? sc.entries : []).map((e) => ({
            code: e && e.code != null ? String(e.code) : null,
            name: e && e.name != null ? String(e.name) : '',
            region: e && e.region != null ? String(e.region) : null,
            listeners: finiteNum(e && e.listeners == null ? null : Number(e.listeners)),
            // Filled in below for `scope: 'city'` rows only. `null` survives as
            // "no coordinate we could resolve" and the row is COUNTED and NAMED
            // as unplaced rather than guessed at.
            lat: null,
            lon: null,
          })),
        })),
      })),
    })).filter((s) => s.id),
  };
  await attachCityCoords(out.songs);
  return out;
}

/**
 * attachCityCoords(songs) — resolve `lat`/`lon` on every `scope: 'city'` entry.
 *
 * 2026-09-24 optimize-16 (U1 item 48). This used to build its own index over
 * data/world-cities.js. It now waits for the map instrument's gazetteer
 * (data/city-gazetteer.js via resolve-city.js — the one city dataset) and asks
 * the instrument's own resolver, `cityLatLon`, so this loader and the map can
 * never place one city in two places. Order inside the resolver: the
 * context-qualified overrides, the gazetteer narrowed to the row's own US state
 * and country, the bare overrides. A name the gazetteer does not know, or cannot
 * tell apart, stays `null` and is counted as unplaced.
 *
 * ASYNC + graceful degradation: if the gazetteer cannot load (tests / SSR) every
 * city keeps `null` and the surface prints its honest unplaced count.
 */
async function attachCityCoords(songs) {
  const rows = [];
  for (const s of songs) {
    for (const p of s.platforms) {
      for (const sc of p.scopes) {
        if (sc.scope !== 'city') continue;
        for (const e of sc.entries) if (e.name) rows.push(e);
      }
    }
  }
  if (!rows.length) return;
  try { await whenCityIndexReady(); } catch (_) { /* resolver still answers from overrides */ }
  for (const e of rows) {
    // `code` on a city row is the country it was captured under (Apple writes
    // ISO-3), `region` its state — together they keep London out of Ontario
    // and Lawrence, Kansas out of Massachusetts.
    const ll = cityLatLon({ name: e.name, code: e.code, region: e.region });
    if (!ll) continue;
    e.lat = finiteNum(ll[0]);
    e.lon = finiteNum(ll[1]);
  }
}

// ── 3 · THE DERIVATION (pure) ───────────────────────────────────────────────

/**
 * geoVM(raw, params) → the display model.
 *
 * ```
 * {
 *   unread, available, songs, selected,       // selected: the song, or null
 *   platformKey, capturedAt, source, period,
 *   countries: [{ name, code, value }],       // desc by value
 *   cities:    [{ name, code, region, value }],
 *   total,                                    // Σ captured country listeners
 *   metro, metroNames, homeIso, homeTotal, restHome, intl,
 *   metroPct, homePct, restPct, intlPct,      // null whenever undefined
 *   points, mapStats,
 * }
 * ```
 */
export function geoVM(raw, params) {
  const p = (params && params.geo) || defaultParams().geo;
  const want = p && p.song != null ? String(p.song) : null;

  const out = {
    unread: !!(raw && raw.unread),
    available: !!(raw && raw.available),
    songs: (raw && Array.isArray(raw.songs)) ? raw.songs : [],
    selected: null,
    platformKey: null,
    unitWord: 'listeners',
    capturedAt: null,
    source: null,
    period: null,
    countries: [],
    cities: [],
    total: null,
    metro: null,
    metroNames: [],
    homeIso: null,
    homeName: null,
    homeTotal: null,
    restHome: null,
    intl: null,
    metroPct: null,
    homePct: null,
    restPct: null,
    intlPct: null,
    points: [],
    mapStats: null,
  };
  if (!raw || out.unread || !out.available || !out.songs.length) return out;

  // A song is selected ONLY when the chip names one that really has a window.
  // An unknown id resolves to nothing — never to "the first song", which would
  // be this surface answering a question the user did not ask.
  out.selected = want ? (out.songs.filter((s) => s.id === want)[0] || null) : null;
  if (!out.selected) return out;

  // The window: the platform whose window this song actually has — Apple Music
  // first, then the one with the most captured rows (item 50; this was read as
  // Spotify's by assumption). `loadReleaseGeoAll` already reduced each platform
  // to its LATEST captured_at.
  const plat = out.selected.platforms
    .filter((q) => q.scopes.length)
    .sort((a, b) => (platformRank(a) - platformRank(b)) || (rowCount(b) - rowCount(a)))[0] || null;
  if (!plat) return out;
  out.platformKey = plat.platformKey;
  out.unitWord = geoUnitWord(plat.platformKey);
  out.capturedAt = plat.capturedAt;
  out.source = plat.source;

  for (const sc of plat.scopes) {
    if (out.period == null && sc.period) out.period = sc.period;
    const rows = sc.entries
      .filter((e) => e.name && finiteNum(e.listeners) !== null)
      .map((e) => ({
        name: e.name, code: e.code, region: e.region, value: e.listeners,
        // Carried, not re-derived: the loader resolved these once against the
        // gazetteer (attachCityCoords). `null` on a country row is correct —
        // country coordinates come from the engine's own `countryLL`.
        lat: finiteNum(e.lat == null ? null : e.lat),
        lon: finiteNum(e.lon == null ? null : e.lon),
      }))
      .sort((a, b) => b.value - a.value);
    if (sc.scope === 'country') out.countries = out.countries.concat(rows);
    else if (sc.scope === 'city') out.cities = out.cities.concat(rows);
  }
  out.countries.sort((a, b) => b.value - a.value);
  out.cities.sort((a, b) => b.value - a.value);

  // D-U52-6. The artifact divides every share by a separately captured 28-day
  // stream total (`g.total28`). No such figure is captured alongside
  // `release_geo`, so the denominator is the SUM OF THE CAPTURED COUNTRY ROWS
  // and the panel's ⓘ says exactly that. A denominator borrowed from another
  // window would be a different measurement wearing this one's label.
  const totalRaw = out.countries.reduce((s, c) => s + c.value, 0);
  out.total = out.countries.length ? totalRaw : null;

  // ── the map points ────────────────────────────────────────────────────────
  // CITY SYMBOLS ONLY (the artifact's own rule at :1272): plotting the country
  // rows too would draw a country circle on top of the city circles inside it
  // and count the same listeners twice. The country rows are the tail below.
  const unitWord = out.unitWord;
  out.points = geoPointsFromRows(
    {
      top_countries: [],
      // region carried through (W6 fix F2 residual) — geo-map.js needs it to
      // reach CITY_LL_OVERRIDES' context-qualified rows.
      top_cities: out.cities.map((c) => ({
        name: c.name, code: c.code, region: c.region, value: c.value, lat: c.lat, lon: c.lon,
      })),
    },
    { unitWord, cityPeriod: out.period || '' },
  );
  out.mapStats = worldMapStats(out.points, { cluster: CLUSTER_RADIUS });

  // ── the metro (D-U52-5) ───────────────────────────────────────────────────
  // The artifact bakes "the Kansas City metro" — a fact about ONE artist's one
  // hand-captured sample. Ported as drawn it would print Kansas City over every
  // workspace's numbers. Derived instead, at the SAME radius the map merges
  // symbols at, so the bar and the map describe the same cluster:
  //   home country = the largest captured country row;
  //   metro        = the cluster containing the largest city INSIDE that
  //                  country (restricting to it is what keeps rest-of-country
  //                  from going negative when a foreign city merges in).
  const home = out.countries[0] || null;
  if (home) {
    out.homeIso = isoOf(home.name, home.code);
    out.homeName = home.name;
    out.homeTotal = home.value;
  }
  if (out.homeIso && out.cities.length) {
    const homePts = out.points.filter((pt) => pt.iso === out.homeIso);
    if (homePts.length) {
      const { placed } = placePoints(homePts);
      const clusters = clusterPoints(placed, CLUSTER_RADIUS);
      if (clusters.length) {
        const top = clusters.slice().sort((a, b) => b.value - a.value)[0];
        out.metro = top.value;
        out.metroNames = Array.isArray(top.names) ? top.names.slice() : [];
      }
    }
  }

  // ── the three shares ──────────────────────────────────────────────────────
  // Each is null the moment its own denominator or numerator is undefined.
  // `sharePct` cannot return Infinity or NaN, so no width can ever be one.
  out.metroPct = sharePct(out.metro, out.total);
  out.homePct = sharePct(out.homeTotal, out.total);
  if (out.homePct != null && out.metroPct != null) out.restPct = out.homePct - out.metroPct;
  if (out.homePct != null) out.intlPct = 100 - out.homePct;
  if (out.homeTotal != null && out.metro != null) out.restHome = out.homeTotal - out.metro;
  if (out.total != null && out.homeTotal != null) out.intl = out.total - out.homeTotal;
  return out;
}

// ── 4 · THE TYPED REFUSAL ───────────────────────────────────────────────────

/**
 * nostate(label, why, aria) — the artifact's `nostate` (:1469): a one-line
 * refusal with its own ⓘ, NOT an empty box and NOT a bar drawn at zero.
 *
 * `label` is byte-matched by this unit's acceptance (d), so the two strings
 * below are written out literally at their call sites rather than composed.
 */
function nostate(label, popKey, aria) {
  return '<div class="xg-nostate"><span class="xg-nostate-ico" aria-hidden="true">–</span>'
    + `<span>${escapeHtml(label)}</span>${geoWhy(popKey, aria)}</div>`;
}

// ── 5 · THE RENDER ──────────────────────────────────────────────────────────

function panel(kicker, right, body, label) {
  return `<section class="xf-panel" aria-label="${escapeHtml(label)}">`
    + `<header class="xf-phead"><span class="xf-kicker">${kicker}</span>`
    + (right ? `<span class="xf-pmeta">${right}</span>` : '')
    + '</header>'
    + body
    + '</section>';
}

function wchip(label, popKey, aria) {
  return `<span class="xg-wchip">⚠ ${escapeHtml(label)}${geoWhy(popKey, aria)}</span>`;
}

/**
 * A229 — the SAME 26px Fraunces display register every ANSWERED state in
 * this file paints (the headline/subline pair built at the foot of
 * `renderGeoBody`, below), for a typed-absence answer. The contract's own
 * `emptyState(msg)` (EXPLORE-REFINED.html:663) returns
 * `<div id="headline" class="anim">msg</div>` — the same element, not a
 * smaller one — because a typed absence IS this family's answer to the
 * question asked, not a footnote beneath it. `noData()` (the shared,
 * app-wide, TABLE-density absence block) is what every other typed-absent
 * cell in this app still uses; this is a family-LOCAL rendering choice, not
 * a change to that shared component.
 *
 * Kept to plain-text headline/subline pairs (no embedded control markup) —
 * `pr()` escapes the whole string, matching what `noData()` already did to
 * the same two arguments.
 */
function emptyState(headline, subline) {
  return `<h2 class="xf-headline">${pr(headline)}</h2>`
    + (subline ? `<p class="xf-subline">${pr(subline)}</p>` : '');
}

/**
 * renderGeoBody(vm, ctx) → HTML string.
 *
 * `vm` is `state.explore`; this family's payload rides at `vm.families.geo`.
 */
// ── THE ANSWER (pure — E-2's one derivation for this family) ────────────────

/**
 * geoAnswer(raw, params) → the answer shape (answer-shape.js).
 *
 * STATIC BY RULING (§2.2, round-4): this family answers from ONE capture day.
 * No delta, no trend, no "since last capture" — and so the answer carries a
 * level, never a movement.
 */
export function geoAnswer(raw, params) {
  const g = geoVM(raw, params);
  if (g.unread) {
    return unanswerable('Per-song geography could not be read.',
      'No figure is stated for a read that did not answer.');
  }
  if (!g.available || !g.songs.length) {
    return unanswerable('No per-song geography is captured in this build.',
      'Per-song geography is captured from the artist dashboards and there is no passive '
      + 'collector for it, so this question has nothing to answer from.');
  }
  if (!g.selected || g.total == null) {
    return unanswerable('The song this question names has no captured geography window.',
      'A song is answered for only when a capture window exists for it — never by falling back '
      + 'to another song, which would answer a question that was not asked.');
  }
  const title = g.selected.title || 'this release';
  return value({
    sentence: `${title}\u2019s captured ${g.unitWord}${g.period ? `, ${periodLabel(g.period)}` : ''}`,
    val: g.total,
    unit: `captured ${g.unitWord} \u00b7 ${title}`,
    asOf: g.capturedAt || null,
    prov: `Captured from ${sourceName(g.platformKey)}. Geography is streaming-only; no social `
      + 'platform exposes it.'
      + (g.period && isRollingPeriod(g.period)
        ? ' 28-day windows are rolling and overwritten in place — never difference two captures.'
        : ''),
  });
}

export function renderGeoBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.geo : undefined;

  if (raw === undefined || raw === null) {
    return emptyState(
      'Per-song geography has not been read for this screen yet.',
      'This question is answered from captured per-song location windows. Nothing is drawn '
      + 'until that read lands.',
    );
  }

  const g = geoVM(raw, params);

  if (g.unread) {
    return emptyState(
      'Per-song geography could not be read.',
      'This is an unreadable store, not an empty one — no map is being shown rather than an '
      + 'empty world that would read as "nowhere".',
    );
  }
  if (!g.available || !g.songs.length) {
    // §4 D-07's own verdict, as a state rather than a placeholder chart.
    return emptyState(
      'No per-song geography has been captured yet.',
      'Per-song location comes from windows captured in the artist dashboards, and there is '
      + 'no passive collector for it yet. Nothing is drawn until a window is captured.',
    );
  }
  if (!g.selected) {
    // Songs EXIST but none is chosen. Naming the count is the honest half of
    // the awaiting-collector state: the chip's options are the songs listed
    // here, and while the collector is missing most of them carry no window.
    return routeAbsence(noData(
      'No song is selected.',
      `${g.songs.length} song window${g.songs.length === 1 ? ' is' : 's are'} captured in this `
      + 'workspace. Pick one in the question above to draw it. Nothing is drawn for a song '
      + 'that has no captured window.'
      + geoWhy(geoPopKey('awaiting', String(g.songs.length)), 'Why per-song geography is limited'),
    ));
  }

  const songTitle = g.selected.title || 'Untitled release';

  // ── headline ──────────────────────────────────────────────────────────────
  const metroLabel = g.metroNames.length
    ? (g.metroNames.length === 1 ? g.metroNames[0] : `the ${g.metroNames[0]} metro`)
    : null;
  const noTotal = geoWhy(geoPopKey('notot'), 'Why no share can be computed');

  // S9 · U3 (E-2): the HEADLINE is `geoAnswer`'s sentence now. The metro
  // concentration this family derives is NOT lost — it moves one level down
  // into the subline, where its ⓘ controls can still live (the register renders
  // plain text by contract, so a line carrying a button belongs below it).
  let metroClause;
  if (g.metroPct != null && metroLabel) {
    metroClause = `<span class="xf-hl">${escapeHtml(fmtPct(g.metroPct))}</span> of them come `
      + `from ${escapeHtml(metroLabel)}`;
  } else if (g.metro != null && metroLabel) {
    metroClause = `<span class="xf-hl">${escapeHtml(formatFullNumber(g.metro))}</span> of them come `
      + `from ${escapeHtml(metroLabel)} — no share can be computed${noTotal}`;
  } else if (g.total != null) {
    metroClause = '';
  } else {
    metroClause = `No country rows were captured for ${escapeHtml(songTitle)}${noTotal}`;
  }

  const windowChip = g.period
    ? wchip(isRollingPeriod(g.period) ? `${g.period} rolling · capture or lose` : periodLabel(g.period),
      geoPopKey('window', g.period, fullDate(g.capturedAt) || '', g.source || 'capture'),
      'Why this window cannot be differenced')
    : '';
  const manualChip = wchip('manual capture · no collector',
    geoPopKey('awaiting', String(g.songs.length)), 'Why per-song geography is limited');

  const subline = (g.total != null
    ? `${escapeHtml(formatFullNumber(g.total))} captured ${escapeHtml(g.unitWord)} across `
      + `${escapeHtml(String(g.countries.length))} countr${g.countries.length === 1 ? 'y' : 'ies'}`
    : 'No country rows were captured for this window')
    + (g.capturedAt ? ` · captured ${escapeHtml(fullDate(g.capturedAt) || g.capturedAt)}` : '')
    + geoWhy(geoPopKey('denominator', g.total != null ? formatFullNumber(g.total) : '0'),
      'What the shares divide by');

  // ── the map ───────────────────────────────────────────────────────────────
  const mapHTML = worldMapHTML(g.points, {
    id: MAP_ID,
    color: 'var(--chart-1)',
    cluster: CLUSTER_RADIUS,
    // Only a cluster that really absorbed the largest city earns the metro
    // name (:1315-1317) — a second cluster elsewhere on the map must not
    // inherit it.
    clusterName: (names) => (
      g.metroNames.length && names.some((n) => n === g.metroNames[0])
        ? (metroLabel || null)
        : null
    ),
    note: 'hover a symbol · click to pin',
    label: `World map of captured cities for ${songTitle}`,
    legendTip: `Hand-captured window for one song of ${g.songs.length} with geography in this `
      + 'workspace. Not a collector yet.',
  });

  const mapPanel = panel(
    `where the listeners came from · by city${geoWhy(geoPopKey('cities-only'), 'Why only cities are plotted')}`,
    // Item 50: the platform the window really came from — never a default.
    (g.platformKey
      ? `<span class="xf-kicker">${platformGlyph(g.platformKey, 13)} `
        + `${escapeHtml(sourceName(g.platformKey).replace(/ for Artists$/, ''))} only</span>`
      : '') + `${windowChip}${manualChip}`,
    mapHTML || nostate(
      'no city rows captured — the map cannot be drawn',
      geoPopKey('nocitymap'),
      'Why the map is not drawn',
    ),
    'Captured listener cities',
  );

  // ── the split bar ─────────────────────────────────────────────────────────
  // Drawn ONLY when all three widths are defined. The two refusal LABELS below
  // are byte-matched by acceptance (d) — do not reword them.
  //
  // THREE typed refusals, not one. Which segment has no width is a different
  // fact each time, and A5's rule against merging typed reasons applies here
  // exactly as it does to the timing family's two no-baseline reasons:
  //   no country rows at all    → the top-country row that rest-of-country and
  //                               international are both derived from is absent.
  //   a zero / absent total     → there is nothing to divide by.
  //   country rows but no city  → the metro segment has no cluster to measure.
  const splitUndefined = (g.metroPct == null || g.homePct == null || g.restPct == null || g.intlPct == null);
  let split;
  if (!splitUndefined) split = null;
  else if (!g.countries.length) {
    split = nostate('no country rows captured — the split cannot be drawn',
      geoPopKey('nocountries'), 'Why the split bar is not drawn');
  } else if (g.total == null || g.total === 0) {
    split = nostate('no 28-day total captured — the split cannot be drawn',
      geoPopKey('notot'), 'Why the split bar is not drawn');
  } else {
    split = nostate('no city rows inside the top country — the metro segment cannot be measured',
      geoPopKey('nocities'), 'Why the split bar is not drawn');
  }
  split = split || ('<div class="xg-split">'
      + `<div class="xg-seg xg-seg--metro" style="--w:${geomPct(g.metro, g.total, 0).toFixed(2)}%">`
      + `<span>${escapeHtml(metroLabel || 'Metro')} ${escapeHtml(fmtPct(g.metroPct))}</span></div>`
      + `<div class="xg-seg xg-seg--rest" style="--w:${Math.max(0, g.restPct).toFixed(2)}%">`
      + `<span>Rest of ${escapeHtml(String(g.homeName || 'the country'))}</span></div>`
    + `<div class="xg-seg xg-seg--intl" style="--w:${Math.max(0, g.intlPct).toFixed(2)}%"></div>`
    + '</div>');

  const legendRow = '<div class="xg-splitleg">'
    + `<span><i class="xg-sw xg-sw--metro"></i>${escapeHtml(metroLabel || 'Metro')} `
    + `${escapeHtml(g.metro != null ? formatFullNumber(g.metro) : 'not captured')}`
    + (g.metro != null ? geoWhy(geoPopKey('metro', g.metroNames.join(' · ')), 'What "metro" means here') : '')
    + '</span>'
    + `<span><i class="xg-sw xg-sw--rest"></i>Rest of ${escapeHtml(g.homeName || 'country')} `
    + `${escapeHtml(g.restHome != null ? formatFullNumber(g.restHome) : 'not captured')}</span>`
    + `<span><i class="xg-sw xg-sw--intl"></i>International `
    + `${escapeHtml(g.intl != null ? formatFullNumber(g.intl) : 'not captured')}</span>`
    + '</div>';

  const splitPanel = panel('where the captured listeners came from', '',
    split + legendRow, 'Metro, rest of country and international split');

  // ── the ranked city list ──────────────────────────────────────────────────
  const mxc = Math.max(1, ...g.cities.map((c) => c.value));
  const cityRows = g.cities.slice(0, CITY_ROWS).map((c) => {
    const w = Math.max(2, geomPct(c.value, mxc, 2));
    return '<div class="xg-row">'
      + `<div class="xg-bar" style="--w:${w.toFixed(2)}%"></div>`
      + `<span class="xg-name">${escapeHtml(c.name)}`
      + (c.region ? `<span class="xg-reg">${escapeHtml(c.region)}</span>` : '')
      + '</span>'
      + `<span class="xg-n">${escapeHtml(formatFullNumber(c.value))}</span>`
      + '</div>';
  }).join('');

  const cityPanel = panel(
    `top cities${g.period ? ` · ${escapeHtml(g.period)}` : ''}`,
    g.platformKey
      ? `<span class="xf-kicker">${platformGlyph(g.platformKey, 13)} `
        + `${escapeHtml(sourceName(g.platformKey).replace(/ for Artists$/, ''))} only</span>`
      : '',
    g.cities.length
      ? `<div class="xg-rows" data-scroll-preserve="explore-geo-cities">${cityRows}</div>`
      : nostate('no city rows captured — the list cannot be drawn',
        geoPopKey('nocitylist'), 'Why the city list is empty'),
    'Top captured cities',
  );

  // ── the international tail ────────────────────────────────────────────────
  const tail = g.countries.slice(1).map((c) => (
    `<span class="xg-tailchip">${escapeHtml(c.name)}<b>${escapeHtml(formatCompactNumber(c.value) ?? '—')}</b></span>`
  )).join('');

  const tailPanel = panel(`the international tail · ${escapeHtml(g.unitWord)} per country`, '',
    // TWO typed empties, not one. The tail is `countries.slice(1)`, so it is empty
    // for two different reasons and the surface must not claim the wrong one: with
    // exactly one captured country it is FALSE to say "no country rows captured",
    // and this panel never draws the split bar, so "the split cannot be drawn" was
    // false about the object as well.
    (tail
      ? `<div class="xg-tail">${tail}</div>`
      : (g.countries.length
        ? nostate('only one country was captured — there is no international tail',
          geoPopKey('tail-one'), 'Why the tail is empty')
        : nostate('no country rows captured — the tail cannot be drawn',
          geoPopKey('tail-none'), 'Why the tail is empty')))
    // The in-UI caveat, carried, not dropped (02-PORT-MAP.md U-52 density floor).
    + '<p class="xg-legendnote">1–2 streams per country is typical algorithmic-placement '
    + 'residue, not a fanbase signal.</p>',
    'International tail');

  // The map engine counts its own unplaced rows and prints them in its legend
  // (`N not placed` + its ⓘ). This line is the RANKED LIST's own restatement,
  // so a reader who never touches the map still learns the list is longer than
  // the map — acceptance (c).
  const unplaced = g.mapStats && g.mapStats.unplaced
    ? `<p class="xf-excl">${escapeHtml(String(g.mapStats.unplaced))} city row`
      + `${g.mapStats.unplaced === 1 ? '' : 's'} in the list carr`
      + `${g.mapStats.unplaced === 1 ? 'ies' : 'y'} no coordinate we could resolve, so the map `
      + 'leaves them out rather than guessing. They are still counted in every number above.</p>'
    : '';

  return renderAnswerRegister(geoAnswer(raw, params), { meta: [metroClause, subline].filter(Boolean).join(' ') })
    + withFoot(mapPanel, unplaced)
    + splitPanel
    + cityPanel
    + tailPanel;
}

registerFamilyBody('geo', renderGeoBody);
