// adapters/release-geo-adapter.js — S9 U8: Music release-geo panel.
//
// Contract: docs/v5-redesign/S9-EXPLORE-REDESIGN.md §7 (the CROSS-SCREEN
// addendum) + §3B (the shared map instrument). A "Geography" section on
// Music › release detail: the release's country choropleth, a top-8 ranked
// table, "SEE ALL N →" in-place expansion, and a STATIC "one capture" honesty
// note (no movement/delta anywhere — §7's round-4 correction: the live store
// holds 23 release_geo rows on a SINGLE capture day).
//
// ── E-9, "ONE READ, MANY DOORS" ─────────────────────────────────────────────
// This module does not re-query `release_geo` and does not re-derive
// countries/cities/total/metro math. It calls the EXACT SAME pure functions
// Explore's geo family calls for the same read — `loadGeoFamilyVM`/`geoVM`
// from screens/explore/families/geo.js — so the two doors can never disagree
// about a number (the accept criterion's byte-parity test asserts this
// directly: same fixture, same release → same countries/cities/total/metro).
// What THIS module adds is Music's own presentation:
//   - a COUNTRY CHOROPLETH. Explore's per-song map plots city dots only
//     (geo.js's D-U52-5/6 rule — country rows would double-count against the
//     city dots drawn inside them). Music's addendum explicitly asks for the
//     release's country-level shading instead, so this builds its OWN point
//     set from `g.countries` via the shared `geoPointsFromRows()` — same
//     shared instrument (§3B), different (and Music-appropriate) map.
//   - a top-8-then-"SEE ALL" ranked table with the per-scope (metro / rest-of-
//     country / international) breakdown behind the same expansion.
//   - the static "as of <date> · one capture" honesty note. NEVER a movement
//     column, a delta, or trend copy (§7 round-4 — the no-go appendix, §8:
//     release-geo movement needs ≥2 capture dates and none exist yet).
//
// City-row coordinates arrive already resolved: `loadGeoFamilyVM` resolves
// every city through the map instrument's own GeoNames resolver (`cityLatLon`
// in components/geo-map.js — resolve-city.js over data/city-gazetteer.js, the
// one city dataset; 2026-09-24 optimize-16, U1 item 48). A miss is `null`,
// which is counted and printed as "not on map" (never a guessed dot).
//
// UNIT (2026-09-24 optimize-16): `release_geo.listeners` stores Apple Music
// PLAYS (migration 024_release_geo.sql:31), so the map and table say "plays"
// for an Apple window — `g.unitWord` from the shared derivation.
import { loadGeoFamilyVM, geoVM } from '../screens/explore/families/geo.js';
import { geoPointsFromRows, worldMapStats, isoOf, resolveRows } from '../components/geo-map.js';
import { sharePct } from '../lib/typed-null.js';
import { shortDateLabel, getPlatformMeta } from '../lib.js';

/** Ranked-table rows shown before "SEE ALL N →" (§7 / §1.6 Top-N + expand). */
const TOP_N = 8;

const EMPTY = Object.freeze({ unread: false, available: false, releaseId: null });

/**
 * loadReleaseGeoPanelVM(accountId, releaseId) → the Music Geography section VM,
 * or an honest empty/unread shape. ARTIST-LEVEL streaming data — no personaId
 * (personas are social-only, per-song geography is never persona-scoped).
 *
 * Shape:
 * ```
 * {
 *   unread, available, releaseId, title,
 *   platformKey, platformName, unitWord, capturedAt, asOfLabel, source, period,
 *   scopeUsed: 'country' | 'city' | null,
 *   total,                          // Σ captured COUNTRY listeners, or null
 *   ranked: [{ name, code, region, value, sharePct, onMap, dataKey }],
 *   cities: [{ name, region, code, value }],   // the city rows of a COUNTRY window, else []
 *   topN, remainderCount,
 *   points, mapStats,
 *   metro, metroNames, homeIso, homeName, homeTotal, restHome, intl,
 *   metroPct, homePct, restPct, intlPct,
 * }
 * ```
 */
export async function loadReleaseGeoPanelVM(accountId, releaseId) {
  if (!accountId || !releaseId) return { ...EMPTY, releaseId: releaseId || null };

  let raw;
  try { raw = await loadGeoFamilyVM(accountId); } catch (_) { raw = null; }
  if (!raw || raw.unread) return { ...EMPTY, unread: true, releaseId: String(releaseId) };
  if (!raw.available || !Array.isArray(raw.songs) || !raw.songs.length) {
    return { ...EMPTY, releaseId: String(releaseId) };
  }

  const rid = String(releaseId);
  const base = panelFromRaw(raw, rid, null);
  if (!base.available) return base;

  // optimize-16 U22 — the SOURCE SWITCH (Apple Music · Spotify). Spotify's
  // per-song geography now lands in release_geo too (platform 'spotify'), so a
  // song can carry one window per platform. The default panel keeps the shared
  // derivation's own choice (Apple first); each other platform with a window
  // for THIS song gets its own fully-derived panel, so switching is a repaint,
  // never a reload and never a blend of two platforms' numbers.
  const song = raw.songs.find((s) => s && s.id === rid) || null;
  const keys = song ? song.platforms.filter((p) => p && Array.isArray(p.scopes) && p.scopes.length)
    .map((p) => p.platformKey) : [];
  const bySource = { [base.platformKey]: base };
  for (const k of keys) {
    if (bySource[k]) continue;
    const vm = panelFromRaw(raw, rid, k);
    if (vm.available) bySource[k] = vm;
  }
  const sources = Object.keys(bySource).map((k) => ({ platformKey: k, name: bySource[k].platformName }));
  return { ...base, sources, bySource };
}

// Spotify's per-song geography counts STREAMS in each place (sync-import
// capture-extras.js writes payload.measure = 'streams'); the shared derivation
// only knows Apple's plays and falls back to "listeners". Music names the
// measurement it actually holds.
function unitWordFor(platformKey, sharedWord) {
  return platformKey === 'spotify' ? 'streams' : sharedWord;
}

/**
 * panelFromRaw(raw, releaseId, platformKey) — one platform's panel VM (or the
 * shared derivation's default platform when `platformKey` is null). Pure.
 */
export function panelFromRaw(raw, releaseId, platformKey) {
  const rid = String(releaseId);
  const scoped = platformKey
    ? {
      ...raw,
      songs: raw.songs.map((s) => (s && s.id === rid
        ? { ...s, platforms: s.platforms.filter((p) => p && p.platformKey === platformKey) }
        : s)),
    }
    : raw;
  // The SAME derivation Explore's geo family runs for this exact release —
  // params shaped exactly as families.js's defaultParams().geo, scoped to
  // this one release id (the "song" chip Explore's own UI would set).
  const g = geoVM(scoped, { geo: { song: rid } });
  if (!g.selected) return { ...EMPTY, releaseId: rid }; // no captured window for THIS release
  g.unitWord = unitWordFor(g.platformKey, g.unitWord);

  const scopeUsed = g.countries.length ? 'country' : (g.cities.length ? 'city' : null);
  const rankedSource = scopeUsed === 'country' ? g.countries : (scopeUsed === 'city' ? g.cities : []);
  if (!scopeUsed || !rankedSource.length) return { ...EMPTY, releaseId: rid };

  // Share % is computable ONLY against the country total (g.total is the sum
  // of COUNTRY rows — geo.js's own D-U52-6 note). A city-only window has no
  // comparable denominator, so share stays null (sharePct's own honest-ratio
  // rule) rather than being divided against a different measurement.
  const ranked = rankedSource.map((r) => {
    const iso = isoOf(r.name, r.code);
    return {
      name: r.name,
      code: r.code || null,
      region: r.region || null,
      value: r.value,
      sharePct: scopeUsed === 'country' ? sharePct(r.value, g.total) : null,
      dataKey: String(iso || r.name || '').trim().toLowerCase(),
      onMap: null, // filled in below once points are resolved
    };
  });

  // ── the map points — Music's OWN country choropleth (§7), or, when the
  // window carries only city rows, city dots resolved via the B3 gazetteer. ──
  let points = [];
  if (scopeUsed === 'country') {
    points = geoPointsFromRows(
      { top_countries: g.countries.map((c) => ({ name: c.name, code: c.code, value: c.value })), top_cities: [] },
      { unitWord: g.unitWord, countryPeriod: g.period || '' },
    );
  } else {
    points = geoPointsFromRows(
      {
        top_countries: [],
        top_cities: g.cities.map((c) => ({
          name: c.name, code: c.code, region: c.region, value: c.value, lat: c.lat, lon: c.lon,
        })),
      },
      { unitWord: g.unitWord, cityPeriod: g.period || '' },
    );
  }
  const mapStats = points.length ? worldMapStats(points, { cluster: 0 }) : null;

  // "not on map": a ranked row whose place reached no mark on the map — asked
  // of the instrument itself (`resolveRows`), so a country the map places at its
  // centroid (Bahrain, Malta …) is on the map even without a lat/lon, and a row
  // the map refuses is off it. Matched by the same key geo-map.js's `geoKey`
  // uses: iso when known, else the lower-cased name.
  const placed = new Set();
  const { shapes, dots } = resolveRows(points);
  for (const p of shapes.concat(dots)) placed.add(String(p.iso || p.name || '').trim().toLowerCase());
  for (const r of ranked) r.onMap = placed.has(r.dataKey);

  const platformMeta = g.platformKey ? getPlatformMeta(g.platformKey) : null;
  const asOfLabel = g.capturedAt ? shortDateLabel(g.capturedAt, false) : null;

  return {
    unread: false,
    available: true,
    releaseId: rid,
    title: g.selected.title || null,
    platformKey: g.platformKey,
    platformName: platformMeta ? platformMeta.name : g.platformKey,
    unitWord: g.unitWord,
    capturedAt: g.capturedAt,
    asOfLabel,
    source: g.source,
    period: g.period,
    scopeUsed,
    total: g.total,
    ranked,
    // U2b handoff (2026-09-24): the city rows of a COUNTRY window, for Music's
    // own per-song city list. A city-only window already ranks its cities.
    cities: scopeUsed === 'country'
      ? g.cities.map((c) => ({ name: c.name, region: c.region || null, code: c.code || null, value: c.value }))
      : [],
    topN: ranked.slice(0, TOP_N),
    remainderCount: Math.max(0, ranked.length - TOP_N),
    points,
    mapStats,
    // The per-scope (metro / rest-of-country / international) breakdown —
    // the SAME numbers geoVM already computed, carried through unchanged for
    // the "SEE ALL" expanded detail. STATIC by data: no movement, no delta.
    metro: g.metro,
    metroNames: g.metroNames,
    homeIso: g.homeIso,
    homeName: g.homeName,
    homeTotal: g.homeTotal,
    restHome: g.restHome,
    intl: g.intl,
    metroPct: g.metroPct,
    homePct: g.homePct,
    restPct: g.restPct,
    intlPct: g.intlPct,
  };
}
