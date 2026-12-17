// core/route-cache.js — optimize-16 U23: instant screen switching.
//
// THE PROBLEM. Leaving a route nulls its view-model (router/index.js's clear
// block), so coming BACK to Music or Content paints a skeleton for the whole
// IPC round-trip before the real screen reappears — every time, even though
// the user was looking at that exact screen seconds ago.
//
// THE FIX. Keep the last settled route HTML of the most recently visited
// screens (the app's cache: all 12 sidebar destinations, perf U3). On a navigation whose first paint would be a skeleton, paint the
// remembered HTML instead (marked stale + non-interactive), and let the real
// load patch it — app.js's per-host string diff means an unchanged screen is
// not rewritten at all, so there is no flash.
//
// THE ISOLATION RULE (non-negotiable): another artist's data is never shown.
//   - Every key starts with the active artist id, AND
//   - the cache holds ONE artist at a time: any get/set for a different artist
//     empties it first. A missed invalidation hook therefore cannot leak — the
//     check is structural, not a convention.
//   - No active artist → no caching at all.
//
// Only SETTLED html is cached (never a skeleton), and only a skeleton is ever
// replaced — a screen that already paints real (retained) data paints it.
//
// Scroll position is not stored here: core/scroll-keeper.js already persists
// the outgoing route's scrollTop and restores it on return. What was missing is
// a page tall enough to restore it INTO — a skeleton clamps it to 0 — which is
// exactly what the cached paint provides.
//
// Pure module: no DOM writes, no window.api.

export const ROUTE_CACHE_MAX = 4;
// A settled route string larger than this is not remembered (memory ceiling:
// 4 × 1.5 MB worst case). Real screens measure 25–180 KB.
export const ROUTE_CACHE_MAX_BYTES = 1_500_000;
// perf U3: the app's own cache holds every sidebar destination (12), so a
// round of the sidebar never falls back to a skeleton; the factory default
// above stays the generic LRU size. Bounded in total as well as per page.
export const ROUTE_CACHE_DESTINATIONS = 12;
export const ROUTE_CACHE_TOTAL_BYTES = 6_000_000;

const PLACEHOLDER_RE = /\bsk-route\b/;

/** True for the shared route skeleton (components/skeleton.js). */
export function isPlaceholderHtml(html) {
  if (typeof html !== 'string' || !html) return true;
  return PLACEHOLDER_RE.test(html);
}

/**
 * routeCacheKey(state) → string | null. Everything that decides WHICH screen
 * (and which entity on it) the route html depicts. Missing a field here can
 * only paint the wrong screen for one load; so it errs on the side of more.
 */
// release-18 Audience overview: `view` (default true) adds the Audience
// detail page open on Explore (`state.audienceSection`), so the overview and
// each detail page keep their own settled html and scroll position. The
// retained VM is the SAME for all of them (one audience read), so the VM
// cache asks for the key without it (`{ view: false }`).
export function routeCacheKey(state, { view = true } = {}) {
  if (!state || typeof state !== 'object') return null;
  if (state.activeArtistId == null || state.activeArtistId === '' || !state.route) return null;
  const route = String(state.route);
  const s = (v) => (v == null ? '' : String(v));
  const parts = [s(state.activeArtistId), route, s(state[`${route}Section`]), s(state.selectedPersonaId)];
  if (route === 'music') parts.push(state.musicSection === 'release' ? s(state.currentReleaseId) : '');
  if (route === 'content') {
    parts.push(state.contentSection === 'post' ? s(state.contentPostId) : '', s(state.contentView));
  }
  if (route === 'explore') {
    parts.push(s(state.exploreSeg), s(state.exploreFamily));
    if (view && state.exploreSeg === 'audience' && state.audienceSection != null) parts.push(`aud:${s(state.audienceSection)}`);
  }
  return JSON.stringify(parts);
}

/** createRouteCache({ max }) — an artist-scoped LRU of settled route html. */
export function createRouteCache({ max = ROUTE_CACHE_MAX, totalBytes = Infinity } = {}) {
  const map = new Map(); // key → html, insertion order = recency
  let artist = null;
  let bytes = 0;
  const drop = (key) => {
    if (!map.has(key)) return;
    bytes -= map.get(key).length;
    map.delete(key);
  };

  const retain = (artistId) => {
    const a = artistId == null ? null : String(artistId);
    if (a !== artist) {
      map.clear();
      bytes = 0;
      artist = a;
    }
    return a;
  };

  return {
    get(key, artistId) {
      if (!key || retain(artistId) == null) return null;
      if (!map.has(key)) return null;
      const html = map.get(key);
      map.delete(key);
      map.set(key, html);
      return html;
    },
    set(key, artistId, html) {
      if (!key || retain(artistId) == null) return false;
      if (isPlaceholderHtml(html) || html.length > ROUTE_CACHE_MAX_BYTES) return false;
      drop(key);
      map.set(key, html);
      bytes += html.length;
      while (map.size > max || (bytes > totalBytes && map.size > 1)) drop(map.keys().next().value);
      return true;
    },
    clear() {
      map.clear();
      bytes = 0;
      artist = null;
    },
    get bytes() { return bytes; },
    get size() { return map.size; },
    keys() { return Array.from(map.keys()); },
    get artist() { return artist; },
  };
}

// The app's one cache.
export const routeCache = createRouteCache({ max: ROUTE_CACHE_DESTINATIONS, totalBytes: ROUTE_CACHE_TOTAL_BYTES });

// ── Navigation timing ───────────────────────────────────────────────────────
//
// Two numbers per navigation, as performance marks/measures (visible in
// DevTools ▸ Performance and via performance.getEntriesByName):
//   sa:nav:ttfp — navigation start → first commit of the new screen
//   sa:nav:ttc  — navigation start → first commit that shows CONTENT (not a
//                 skeleton). This is the one the cache moves: without it, ttc
//                 is the full load round-trip; with a cache hit ttc == ttfp.
export function createNavTimer({ now, perf } = {}) {
  const clock = typeof now === 'function'
    ? now
    : () => ((globalThis.performance && globalThis.performance.now) ? globalThis.performance.now() : Date.now());
  const p = perf === undefined ? globalThis.performance : perf;
  const mark = (name) => { try { if (p && p.mark) p.mark(name); } catch (_) { /* optional */ } };
  const measure = (name, from, to) => { try { if (p && p.measure) p.measure(name, from, to); } catch (_) { /* optional */ } };

  let cur = null;
  let last = null;
  return {
    start(label) {
      cur = { label: String(label || ''), t0: clock(), ttfp: null, ttc: null, cached: false };
      mark('sa:nav:start');
    },
    get active() { return !!cur; },
    paint({ meaningful = false, cached = false } = {}) {
      if (!cur) return null;
      const t = clock() - cur.t0;
      if (cur.ttfp == null) {
        cur.ttfp = t;
        mark('sa:nav:first-paint');
        measure('sa:nav:ttfp', 'sa:nav:start', 'sa:nav:first-paint');
      }
      if (meaningful && cur.ttc == null) {
        cur.ttc = t;
        cur.cached = !!cached;
        mark('sa:nav:content');
        measure('sa:nav:ttc', 'sa:nav:start', 'sa:nav:content');
        last = cur;
        cur = null;
      }
      return last;
    },
    last() { return last; },
  };
}

export const navTimer = createNavTimer();
