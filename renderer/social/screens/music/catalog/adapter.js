// screens/discography/adapter.js — Discography page VM loader.
//
// Per-screen adapter for the 3.5 rewire (mirrors screens/dashboard/adapter.js).
// Discography is ARTIST-LEVEL: streaming is not persona-scoped, so this loader
// takes only an accountId and NEVER threads a personaId (REWIRE-ARCHITECTURE
// rule 6). The heavy reshaping (formatted strings + largest-remainder source
// mix + chart geometry) already lives in the existing
// adapters/discography-adapter.js, which now reads the new backend fields; this
// module is a thin re-export so the screen pulls its VM from screens/<name>/
// like every other migrated screen.
import { loadDiscographyVM as loadDiscographyVMBase } from '../../../adapters/discography-adapter.js';
import { formatRelativeTime, getPlatformMeta } from '../../../lib.js';
import { buildStreamingFreshness } from '../../../adapters/streaming-freshness.js';
import { stableSort } from '../../../adapters/table-sort.js';
import { dayKey, fmtDay, fmtCount } from '../../../lib/passport-format.js';
import { baseStreamingPlatform } from '../../../adapters/_shared/platform-registry.js';
import { sourceLabel, isAppleSource } from '../../../lib/source-labels.js';
import { buildCatalogReport, streamsFacts, factsFor, factsText, availablePlatforms } from './report-model.js';
import { foldVersions } from '../../../adapters/music-versions.js';
import { windowWords } from '../source-cards.js';

// Sort options for the Releases header dropdown. value = the sort key the view's
// renderRows() applies; label = the visible option text.
// numbers-17 U3 (owner ruling 2026-10-12): "This week" was Spotify's own 7-day
// figure. The default is now the COMBINED streams gained (each service over its
// own window, summed) and the second option the combined total. The key 'week'
// is kept for stored sorts; 'total' is new. The state's initial 'streams' (the
// old all-time key) means "no explicit choice yet" and resolves to the default,
// so a fresh session opens ranked by streams gained.
export const SORTS = [
  { value: 'week', label: 'Streams gained' },
  { value: 'total', label: 'Total streams' },
  { value: 'newest', label: 'Newest' },
  { value: 'az', label: 'A–Z' },
];
/** The default sort: the combined streams gained. */
export const DEFAULT_SORT = 'week';

// 1.9 Plan D Releases Task 7: the List table's sortable headers. 'usual' (a
// usual week, Spotify between captures) sorts only from the List's header.
export const LIST_SORT_KEYS = Object.freeze(['week', 'total', 'usual']);

// Valid sort keys (used by handlers to gate the dropdown change). 'streams' is
// the legacy initial state value and stays accepted.
export const SORT_KEYS = new Set([...SORTS.map((s) => s.value), 'streams', 'usual']);

const SORT_DIRS = Object.freeze(['asc', 'desc']);
/** The direction a key starts in: A–Z ascending, every figure and Newest descending. */
export function defaultSortDir(key) { return key === 'az' ? 'asc' : 'desc'; }

/**
 * parseSort(v) -> { key, dir }. `ctx.discographySort` is the one sort state:
 * a key ('week', the stored per-Mac form, stays valid) or 'key:dir' once a
 * List header flipped it. Unknown / legacy 'streams' -> the default.
 */
export function parseSort(v) {
  const s = typeof v === 'string' ? v : '';
  const at = s.indexOf(':');
  const rawKey = at >= 0 ? s.slice(0, at) : s;
  const rawDir = at >= 0 ? s.slice(at + 1) : '';
  const key = SORTS.some((x) => x.value === rawKey) || rawKey === 'usual' ? rawKey : DEFAULT_SORT;
  const dir = SORT_DIRS.includes(rawDir) && key === rawKey ? rawDir : defaultSortDir(key);
  return { key, dir };
}

/** formatSort(key, dir) -> the stored form: the bare key in its own direction, else 'key:dir'. */
export function formatSort(key, dir) {
  return dir === defaultSortDir(key) ? key : `${key}:${dir}`;
}

/** resolveSort(v) → the sort key ('usual' only from the List's header); unknown / legacy 'streams' → the default. */
export function resolveSort(v) {
  return parseSort(v).key;
}

// ── the service filter (numbers-17 U3) ──────────────────────────────────────
// "Show one service": the cards, the Streams list and the rail then print that
// service's own gain and total only. A per-Mac convenience (localStorage, every
// access guarded), never state that has to survive a reload. 'all' = combined.
export const PLATFORM_FILTER_ALL = 'all';
export const PLATFORM_FILTER_KEY = 'sa_catalog_platform_filter';
let _platformFilter = null;
export function catalogPlatformFilter() {
  if (_platformFilter != null) return _platformFilter;
  let v = PLATFORM_FILTER_ALL;
  try {
    const raw = globalThis.localStorage && globalThis.localStorage.getItem(PLATFORM_FILTER_KEY);
    if (raw && /^[a-z0-9_]{1,40}$/.test(raw)) v = raw;
  } catch (_) { /* default */ }
  _platformFilter = v;
  return v;
}
export function setCatalogPlatformFilter(v) {
  const next = v && /^[a-z0-9_]{1,40}$/.test(String(v)) ? String(v) : PLATFORM_FILTER_ALL;
  _platformFilter = next;
  try { if (globalThis.localStorage) globalThis.localStorage.setItem(PLATFORM_FILTER_KEY, next); } catch (_) { /* not remembered */ }
  return next;
}
/** The filter in force for a catalog: a service no release has resets to 'all'. */
export function activePlatformFilter(releases) {
  const f = catalogPlatformFilter();
  if (f === PLATFORM_FILTER_ALL) return PLATFORM_FILTER_ALL;
  return availablePlatforms(releases).some((p) => p.platform === f) ? f : PLATFORM_FILTER_ALL;
}
/** Options for the service filter: All services + every service present. */
export function platformFilterOptions(releases) {
  return [{ value: PLATFORM_FILTER_ALL, label: 'All services' }]
    .concat(availablePlatforms(releases).map((p) => ({ value: p.platform, label: p.label })));
}

// ── V-2: Per-platform data-coverage strip ────────────────────────────────────
// Fix 11: COVERAGE_SERVICES is the UNION of (a) the fixed anchor services that
// every artist account targets, plus (b) any additional platforms actually present
// in the artist's catalog. This means: if an artist has YouTube data, YouTube
// appears in the strip; if they don't have Pandora, Pandora still appears (as
// "never") so the user sees there's nothing synced for it. The anchor list keeps
// the standard platforms always present; the catalog adds extras.
// Order: anchor-first, then catalog extras (alphabetical).
const ANCHOR_SERVICES = ['spotify', 'applemusic', 'amazon', 'pandora'];

// Short display label for each service. Falls back to getPlatformMeta.name.
function _coverageLabel(platformKey) {
  // The two Apple sources read apart (short forms: the strip is tight).
  const apple = sourceLabel(platformKey, { short: true });
  if (apple) return apple;
  const MAP = { spotify: 'Spotify', amazon: 'Amazon', pandora: 'Pandora', youtube: 'YouTube', youtubemusic: 'YouTube Music' };
  return MAP[platformKey] || getPlatformMeta(platformKey).name || platformKey;
}

// numbers-17 F-U4: the shared registry fold (apple ≡ applemusic; youtube and
// youtubemusic stay separate services; an _N account suffix is dropped), so the
// strip never double-lists Apple and never merges YouTube with YouTube Music.
function _baseService(platformKey) {
  return baseStreamingPlatform(platformKey);
}

// Fix 11: derive COVERAGE_SERVICES from the actual catalog platforms + anchors.
// sourceMix is the per-platform source mix from the discography VM (already loaded).
// Returns the merged list in display order. TAX-2: extras are normalized to their
// base service first (registry fold), so Apple folds into the "applemusic" anchor (no double row).
function _coverageServicesFromCatalog(sourceMix) {
  const seen = new Set(ANCHOR_SERVICES);
  const extras = [];
  if (Array.isArray(sourceMix)) {
    for (const m of sourceMix) {
      const key = _baseService(m.platformKey);
      if (key && !seen.has(key)) {
        seen.add(key);
        extras.push(key);
      }
    }
  }
  return [...ANCHOR_SERVICES, ...extras.sort()];
}

// TAX-2: base services that actually carry catalog streams (release_metric_points
// folded into sourceMix). A platform with real catalog data but no stream_imports
// row should read as covered ("in catalog"), never "never synced".
function _catalogServiceSet(sourceMix) {
  const set = new Set();
  if (Array.isArray(sourceMix)) {
    for (const m of sourceMix) {
      if (Number(m.total) > 0) set.add(_baseService(m.platformKey));
    }
  }
  return set;
}

// Load the per-platform coverage VM from the sync read model.
// Returns { coverage, syncRaw } where:
//   coverage: array of { platformKey, label, syncedLabel, isNever } covering
//             COVERAGE_SERVICES (derived from catalog), in canonical order.
//             "never" when no imports exist. null when the API is unavailable.
//   syncRaw:  raw result from window.api.v2.sync.load — passed back so the
//             caller can build streaming freshness chips without a second IPC call.
async function loadCoverageVM(accountId, sourceMix) {
  if (!accountId) return { coverage: null, syncRaw: null };
  const COVERAGE_SERVICES = _coverageServicesFromCatalog(sourceMix);
  if (
    !window.api?.v2?.sync ||
    typeof window.api.v2.sync.load !== 'function'
  ) {
    // No sync API but we can still render capability rows (all "never").
    return {
      coverage: COVERAGE_SERVICES.map((key) => ({
        platformKey: key,
        label: _coverageLabel(isAppleSource(key) ? 'apple' : key),
        syncedLabel: 'never',
        isNever: true,
      })),
      syncRaw: null,
    };
  }

  let raw;
  try { raw = await window.api.v2.sync.load(accountId); }
  catch (_) { raw = null; }

  // Build a lookup: platformKey → platform entry (normalized to base service so
  // an 'applemusic' metric key resolves the 'apple' sync entry).
  const byKey = new Map();
  if (raw && Array.isArray(raw.platforms)) {
    for (const p of raw.platforms) {
      if (p && p.platformKey) byKey.set(_baseService(p.platformKey), p);
    }
  }
  // Base services that have real catalog streams (used to avoid a false "never").
  const catalogServices = _catalogServiceSet(sourceMix);

  const coverage = COVERAGE_SERVICES.map((key) => {
    const entry = byKey.get(key) || null;
    const lastSyncedAt = entry?.lastSyncedAt || null;
    const hasCatalog = catalogServices.has(key);
    // TAX-2: "never" only when there's neither a sync timestamp NOR catalog data.
    // A platform with catalog streams but no stream_imports row (captured/scraped,
    // not CSV-imported) reads "in catalog" — honest, never a false "never synced".
    const isNever = !lastSyncedAt && !hasCatalog;
    const syncedLabel = lastSyncedAt
      ? formatRelativeTime(lastSyncedAt, 'never')
      : (hasCatalog ? 'in catalog' : 'never');
    return {
      platformKey: key,
      // The folded Apple row stands for the sync entry's own source: an
      // 'applemusic' entry is monthly listeners, 'apple' (or none) 28-day streams.
      label: _coverageLabel(isAppleSource(key) ? (entry && isAppleSource(entry.platformKey) ? entry.platformKey : 'apple') : key),
      syncedLabel,
      isNever,
    };
  });

  return { coverage, syncRaw: raw };
}

// Compose the Discography page VM. Artist-level only — opts is accepted for
// signature parity with other screen adapters but carries no persona scope.
// Includes the per-platform coverage strip (V-2) loaded from the sync read
// model. S7-A3: the account-scoped audience sections (discovery + demographics
// + geo) that used to feed the collapsed "Audience — moving to the Audience
// surface" card are RETIRED — that data now lives on the real Audience
// surface (screens/audience/**, window.api.v2.audience.load(accountId,
// {pooled:true})). See adapters/discography-adapter.js's retirement note
// (where loadAudienceForDiscographyVM used to be defined) for the full
// rationale, including why per-song geo has no Audience-surface equivalent.
// ── the Catalog report's Spotify readings (u24, 2026-09-25 optimize-16 w2a1)
// One read: window.api.v2.discography.spotifyReadings(accountId) → the per-song
// Spotify lifetime counter and Spotify's own 7-day figure per capture
// (read model loadSpotifyReadings). FEATURE-DETECTED: until the channel is
// wired the report renders its typed "not loaded in this build" state and
// every other part of the screen still works. A refused read is typed
// 'error', never an empty catalog.
export async function loadSpotifyReadings(accountId) {
  const fn = typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.discography
    ? window.api.v2.discography.spotifyReadings : null;
  if (typeof fn !== 'function') return { state: 'unavailable', readings: [] };
  try {
    const raw = await fn(accountId);
    if (!raw || raw.error || raw.ok === false || !Array.isArray(raw.readings)) {
      return { state: 'error', readings: [], message: raw && (raw.error || raw.reason) ? String(raw.error || raw.reason) : null };
    }
    return { state: 'ok', readings: raw.readings };
  } catch (e) {
    return { state: 'error', readings: [], message: e && e.message ? String(e.message) : null };
  }
}

/** Today's Central day, for the countdown only (never to judge a figure). */
export function todayDay(now = Date.now()) {
  return dayKey(new Date(now).toISOString());
}

// Decorate each release (and album member) with its streams facts (the combined
// gain, the combined total and the per-service breakdown, report-model.js
// streamsFacts) so every list (the rail, the grid, the table, the sort) reads
// one set of numbers. Spotify's own 7-day figure is NOT copied onto releases.
function _decorate(releases) {
  return releases.map((r) => ({
    ...r,
    streams: streamsFacts(r),
    ...(Array.isArray(r.members) ? { members: r.members.map((m) => ({ ...m, streams: streamsFacts(m) })) } : {}),
  }));
}

// Each service's newest data day across the catalog (the per-service data
// dates the report's subtitle and "Needs attention" print). Read from each
// release's per-platform totals (`platformShares[].capturedAt`, the day of the
// reading the total came from) — the data date, not when a capture ran.
const SERVICE_ORDER = ['spotify', 'apple', 'applemusic', 'youtubemusic', 'amazon', 'pandora', 'soundcloud', 'youtube'];
const SERVICE_NAMES = Object.freeze({
  spotify: 'Spotify', applemusic: sourceLabel('applemusic', { short: true }), apple: sourceLabel('apple', { short: true }), youtubemusic: 'YouTube Music',
  // The catalog read model files YouTube Music readings under 'youtube'
  // (discography-read-model.js METRIC_PLATFORM_ALIASES), so that key is YouTube Music.
  youtube: 'YouTube Music',
  amazon: 'Amazon Music', pandora: 'Pandora', soundcloud: 'SoundCloud',
});
export function serviceDataDates(releases) {
  const newest = new Map();
  const visit = (r) => {
    for (const s of (Array.isArray(r && r.platformShares) ? r.platformShares : [])) {
      const key = String(s && s.platformKey || '').toLowerCase().replace(/_\d+$/, '');
      const day = s && s.capturedAt ? dayKey(String(s.capturedAt)) : null;
      if (!key || !day) continue;
      if (!newest.has(key) || newest.get(key) < day) newest.set(key, day);
    }
  };
  for (const r of (Array.isArray(releases) ? releases : [])) {
    visit(r);
    for (const m of (Array.isArray(r && r.members) ? r.members : [])) visit(m);
  }
  return Array.from(newest.entries())
    .map(([key, day]) => ({ key, name: SERVICE_NAMES[key] || getPlatformMeta(key).name || key, day }))
    .sort((a, b) => {
      const ia = SERVICE_ORDER.indexOf(a.key); const ib = SERVICE_ORDER.indexOf(b.key);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.key.localeCompare(b.key);
    });
}

export async function loadDiscographyVM(accountId, opts = {}) {
  if (!accountId) return null;
  const [base, spotify] = await Promise.all([
    loadDiscographyVMBase(accountId),
    loadSpotifyReadings(accountId),
  ]);
  if (!base) return null;
  // The day this VM was read: the countdown and "N days before" in Needs
  // attention count from it, so a render never reads the wall clock.
  const today = opts && opts.today ? opts.today : todayDay();
  // The report stands on every service's facts; Spotify's per-song readings
  // only add the heat table, the moves and the cross-check.
  const anyStreams = (base.releases || []).some((r) => streamsFacts(r));
  const report = spotify.state === 'ok' || anyStreams
    ? buildCatalogReport({
      releases: base.releases || [],
      readings: spotify.state === 'ok' ? spotify.readings : [],
      today,
    })
    : null;
  // Fix 11: pass sourceMix so loadCoverageVM can derive COVERAGE_SERVICES
  // from the actual catalog platforms (extras like YouTube appear automatically).
  // ITEM 1: loadCoverageVM now also returns syncRaw so we can build freshness
  // chips without a second IPC call to sync.load.
  const { coverage, syncRaw } = await loadCoverageVM(accountId, base.sourceMix || []);
  // ITEM 1: compute aggregate streaming freshness for the discography header chip.
  const streamingFreshness = buildStreamingFreshness(syncRaw);
  return {
    ...base,
    releases: _decorate(base.releases || []),
    coverage: coverage || null,
    // ITEM 1: per-platform streaming freshness (oldest-platform age chip).
    streamingFreshness,
    // u24: the per-platform sync payload (Needs attention's capture lines).
    syncPlatforms: syncRaw && Array.isArray(syncRaw.platforms) ? syncRaw.platforms : [],
    // u24: each service's newest data day (subtitle, Needs attention).
    serviceDates: serviceDataDates(base.releases || []),
    // u24: the Catalog report (report-model.js) and how its read went.
    report,
    reportState: spotify.state,
    today,
  };
}

// ── Releases table sort (moved from view.js — pure data-shaping) ─────────────

// ── Streams mode table sort (1.9 Plan D Task 7b) ────────────────────────────
// The Streams gained table sorts by its Gained or Total so far header. The
// choice lives for the session in this module (no ctx key, no storage);
// default Gained, largest first. A gap sorts last in both directions.
export const STREAMS_SORT_KEYS = Object.freeze(['gained', 'total']);
const STREAMS_SORT_DEFAULT = Object.freeze({ key: 'gained', dir: 'desc' });
let _streamsSort = STREAMS_SORT_DEFAULT;

/** catalogStreamsSort() -> { key: 'gained'|'total', dir: 'asc'|'desc' } */
export function catalogStreamsSort() { return _streamsSort; }

/** setCatalogStreamsSort(v) -> the stored sort; null or an unknown key resets to the default. */
export function setCatalogStreamsSort(v) {
  const key = v && STREAMS_SORT_KEYS.includes(v.key) ? v.key : null;
  _streamsSort = key ? Object.freeze({ key, dir: v.dir === 'asc' ? 'asc' : 'desc' }) : STREAMS_SORT_DEFAULT;
  return _streamsSort;
}

/** nextStreamsSort(key) -> the same key flips its direction; another key starts largest first. */
export function nextStreamsSort(key) {
  if (!STREAMS_SORT_KEYS.includes(key)) return _streamsSort;
  const cur = _streamsSort;
  return setCatalogStreamsSort({ key, dir: cur.key === key ? (cur.dir === 'desc' ? 'asc' : 'desc') : 'desc' });
}

/**
 * sortStreamRows(rows, sort, scoped) -> a new array of report rows. Pure.
 * gained: the (scoped) gain, then the total; total: the (scoped) lifetime.
 */
export function sortStreamRows(rows, sort = STREAMS_SORT_DEFAULT, scoped = null) {
  const list = Array.isArray(rows) ? rows : [];
  const plat = scoped && scoped !== PLATFORM_FILTER_ALL ? scoped : null;
  const key = sort && STREAMS_SORT_KEYS.includes(sort.key) ? sort.key : 'gained';
  const dir = sort && sort.dir === 'asc' ? 'asc' : 'desc';
  const f = (r) => factsFor(r && r.streams, plat);
  const gain = (r) => { const x = f(r); return x && x.gain != null ? x.gain : null; };
  const life = (r) => { const x = f(r); return x && x.lifetime != null ? x.lifetime : null; };
  return key === 'total'
    ? stableSort(list, life, dir)
    : stableSort(list, (r) => [gain(r), life(r)], dir);
}


// render-efficiency-10: memoize the sorted result keyed by (sort, platform,
// releasesRef). renderRows re-runs on every shared re-render but the underlying
// `releases` array reference only changes when the adapter reloads; identity of
// `releases` is the cache key, so any genuine data change (new array) misses.
//
// Sorting is the shared adapters/table-sort.js stableSort:
//   'week'   → [streams gained, total] desc, the COMBINED gain (each service
//              over its own window, summed). With a `platform`, that one
//              service's own gain and total. A release with no gain sinks.
//              Spotify's own 7-day figure never ranks anything.
//   'total'  → the combined lifetime total desc (or the one service's).
//   'newest' → releaseDate desc (ISO strings; '' sinks last via missing rule).
//   'az'     → title asc, locale-aware.
// An older VM (no `streams` facts on its releases) falls back to the read
// model's weekAbs / totalNum, which are the same combined numbers.
let _sortMemoReleases = null;
let _sortMemoSort = null;
let _sortMemoPlatform = null;
let _sortMemoResult = null;
let _sortMemoUsual = null;
// 1.9 Plan D Releases Task 7: `sortIn` may carry a direction ('week:asc', see
// parseSort); `usualOf(release)` gives a release's usual week (the List's
// 'usual' key; a release with none is a gap). A gap sorts last in both
// directions, the same rule as the release page's tables.
export function sortReleases(releases, sortIn, platform = null, { usualOf = null } = {}) {
  const { key: sort, dir } = parseSort(sortIn);
  const plat = platform && platform !== PLATFORM_FILTER_ALL ? platform : null;
  const memoKey = `${sort}:${dir}`;
  if (releases === _sortMemoReleases && memoKey === _sortMemoSort && plat === _sortMemoPlatform && usualOf === _sortMemoUsual && _sortMemoResult) {
    return _sortMemoResult;
  }
  const factsOf = (r) => factsFor(r && r.streams !== undefined ? r.streams : streamsFacts(r), plat);
  const gainOf = (r) => {
    const f = factsOf(r);
    if (f) return f.gain;
    if (plat) return null;
    return r.weekAbs != null && Number.isFinite(Number(r.weekAbs)) ? Number(r.weekAbs) : null;
  };
  const lifeOf = (r) => {
    const f = factsOf(r);
    if (f) return f.lifetime;
    if (plat) return null;
    // A total never read is a gap that sorts last, never 0 (Number(null) is 0).
    return r.totalNum != null && r.totalNum !== '' && Number.isFinite(Number(r.totalNum)) ? Number(r.totalNum) : null;
  };
  const usual = (r) => {
    if (typeof usualOf !== 'function') return null;
    const v = usualOf(r);
    return v != null && Number.isFinite(Number(v)) ? Number(v) : null;
  };
  let list;
  if (sort === 'week') {
    list = stableSort(releases, (r) => [gainOf(r), lifeOf(r)], dir);
  } else if (sort === 'total') {
    list = stableSort(releases, (r) => lifeOf(r), dir);
  } else if (sort === 'usual') {
    list = stableSort(releases, (r) => usual(r), dir);
  } else if (sort === 'newest') {
    list = stableSort(releases, (r) => r.releaseDate || '', dir);
  } else {
    list = stableSort(releases, (r) => r.title, dir, { localeCompare: true, missingSinks: false });
  }
  _sortMemoReleases = releases;
  _sortMemoSort = memoKey;
  _sortMemoPlatform = plat;
  _sortMemoUsual = usualOf;
  _sortMemoResult = list;
  return list;
}

// ── remix and live versions (1.9 Plan D Releases, Task 6) ───────────────────
// Display only (adapters/music-versions.js): the grid and the List fold a
// version under its original from the titles; nothing is stored or summed.

function _sortFacts(r, plat) {
  return factsFor(r && r.streams !== undefined ? r.streams : streamsFacts(r), plat);
}

/**
 * foldCatalog(sorted, sortIn, platform) -> Array<{ release, versions }>: the
 * sorted releases with each version under its original. The figure ruling 7
 * reads is the one the sort ranks by (Total streams: the lifetime; otherwise
 * the gain), under the active service filter.
 */
export function foldCatalog(sorted, sortIn, platform = null) {
  const sort = resolveSort(sortIn);
  const plat = platform && platform !== PLATFORM_FILTER_ALL ? platform : null;
  const figureOf = (r) => {
    const f = _sortFacts(r, plat);
    if (!f) return null;
    return sort === 'total' ? f.lifetime : f.gain;
  };
  return foldVersions(sorted, { sort, figureOf });
}

/**
 * versionsInfo(versions, sortIn, platform, title) -> { label, aria, window }:
 * the closed disclosure's words and its accessible name. The figure is the one
 * each card prints (signed for a gain, "≈" kept on a rounded lifetime), left
 * out when every version's figure is a gap; it names its window (a gain's
 * first and last day, a lifetime's data-through day), as every number must:
 *   label '2 versions · biggest +120, Sep 13 to Sep 20'
 *   aria  '2 versions of Home. The biggest gained 120 streams, Sep 13 to Sep 20'
 *   label '1 version · ≈ 181,500, through Sep 22'
 *   aria  '1 version of Home. The version has ≈ 181,500 streams in total, through Sep 22'
 */
export function versionsInfo(versions, sortIn, platform = null, title = '') {
  const list = Array.isArray(versions) ? versions : [];
  const n = list.length;
  const sort = resolveSort(sortIn);
  const plat = platform && platform !== PLATFORM_FILTER_ALL ? platform : null;
  const lifetime = sort === 'total';
  let best = null;
  for (const v of list) {
    const f = _sortFacts(v, plat);
    const val = f ? (lifetime ? f.lifetime : f.gain) : null;
    if (val == null || !Number.isFinite(Number(val))) continue;
    if (!best || Number(val) > best.val) best = { val: Number(val), f };
  }
  const words = `${n} version${n === 1 ? '' : 's'}`;
  const name = String(title || '').trim() || 'Untitled release';
  const plain = { label: words, aria: `${words} of ${name}`, window: null };
  if (!best) return plain;
  const t = factsText(best.f);
  const fig = t ? (lifetime ? t.lifetime : t.gain) : null;
  if (!fig) return plain;
  const who = n === 1 ? 'The version' : 'The biggest';
  // R5 m6: the spoken name says "approximately", never the glyph.
  const spoken = (x) => String(x).replace(/^\u2248\s*/, 'approximately ');
  const approxGain = !lifetime && !!t.approxGain;
  if (lifetime) {
    const day = best.f.lifeThrough ? best.f.lifeThrough.to : null;
    const when = day ? `through ${fmtDay(day)}` : '';
    return {
      label: `${words} · ${fig}${when ? `, ${when}` : ''}`,
      aria: `${words} of ${name}. ${who} has ${spoken(fig)} streams in total${when ? `, ${when}` : ''}`,
      window: day ? { from: day, to: day } : null,
    };
  }
  const w = best.f.fromDate && best.f.toDate ? { from: best.f.fromDate, to: best.f.toDate } : null;
  const when = windowWords(w);
  const about = approxGain ? 'approximately ' : '';
  const moved = best.val >= 0 ? `gained ${about}${fmtCount(best.val)}` : `lost ${about}${fmtCount(Math.abs(best.val))}`;
  return {
    label: `${words} · ${n === 1 ? '' : 'biggest '}${fig}${when ? `, ${when}` : ''}`,
    aria: `${words} of ${name}. ${who} ${moved} streams${when ? `, ${when}` : ''}`,
    window: w,
  };
}

/** versionsLabel(versions, sortIn, platform) -> the disclosure's visible words. */
export function versionsLabel(versions, sortIn, platform = null) {
  return versionsInfo(versions, sortIn, platform).label;
}
