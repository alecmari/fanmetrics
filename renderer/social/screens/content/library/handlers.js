// screens/content/library/handlers.js — Posts (Library pill) delegated
// actions + route loader.
//
// S6-C5 (THE SWAP, docs/v5-redesign/S6-CONTENT-DECISIONS.md): relocated
// verbatim from the former screens/posts/handlers.js (git mv, history
// preserved) — the standalone Posts route is retired; this is now reachable
// ONLY as Content's Library pill (screens/content/index.js). Zero logic
// changes beyond the relative-import depth (../../ → ../../../, one extra
// directory level) and this header.
//
// Per-screen handler module for the 3.5 rewire (mirrors screens/trends/
// handlers.js). Handlers mutate the ONE shared `state` object (passed as `ctx`
// by the central dispatch) and re-render via the shared `ctx._rerenderWithLoad`
// hook the boot installs — never a second render loop (REWIRE-ARCHITECTURE
// rules 1 & 2). Persona-set + open-post-detail + the global needs-wiring action
// are registered elsewhere; this module owns the posts-specific filter controls.
//
// These action NAMES (posts-set-platform/type/sort/range) match the legacy
// handlers still living in app.js. The central dispatch consults this registry
// BEFORE app.js's legacy switch, so registering them here OVERRIDES the legacy
// branches (which are then dormant and retired in the cleanup pass — see
// integrationNeeds). The view-mode toggle (posts-set-viewmode) is NEW (D4).
//
// All controls re-render the list/summary because the adapter (loadPostsPageVM)
// re-fetches + re-summarizes for the platform/type/sort/range/persona on each
// load. The view-mode toggle is body-only but goes through the same path for
// simplicity (the adapter result is stable for a viewMode flip).
import {
  loadPostsPageVM, loadCohortsVM, SORTS, RANGES, PLATFORMS, TYPES, VIEW_MODES, DEFAULT_FILTER, PAGE_SIZE,
} from './adapter.js';
import { loadReleaseOptionsForPicker } from '../../../adapters/attribution-adapter.js';
import { showToast } from '../../../core/toast.js';
import { registerRouteActions } from '../../../core/events.js';
import { fromPost } from '../../../adapters/compare-ref.js';
import { canPin, addPin, removePin, isPinned } from '../../../core/compare-set.js';

const SORT_KEYS = new Set(SORTS.map((s) => s.value));
const RANGE_VALUES = new Set(RANGES.map((r) => r.value));
const PLATFORM_KEYS = new Set(PLATFORMS.map((p) => p.key)); // includes null (All)
const TYPE_KEYS = new Set(TYPES.map((t) => t.key)); // includes null (All)
const VIEW_MODE_SET = new Set(VIEW_MODES);

// Ensure state.postsFilter carries the 3.5 fields this screen reads. (app.js
// initializes postsFilter with {platform,type,sort,range}; we add viewMode
// and q lazily so an older persisted state still works.)
function ensureFilter(ctx) {
  if (!ctx.postsFilter || typeof ctx.postsFilter !== 'object') {
    ctx.postsFilter = { ...DEFAULT_FILTER, viewMode: 'list' };
  }
  if (!ctx.postsFilter.viewMode) ctx.postsFilter.viewMode = 'list';
  if (ctx.postsFilter.q === undefined) ctx.postsFilter.q = null;
  // Migrate the legacy single-select platform (null | string) to the multi-
  // select ARRAY shape. A non-empty string wraps to [string]; '' / null / any
  // non-array → [] ("show all"). Idempotent: an existing array is left as-is.
  if (!Array.isArray(ctx.postsFilter.platform)) {
    const p = ctx.postsFilter.platform;
    ctx.postsFilter.platform = (typeof p === 'string' && p) ? [p] : [];
  }
  return ctx.postsFilter;
}

// Debounce timers keyed by action name (module-level, survives renders).
const _debounceTimers = {};
function debounce(key, fn, delay = 250) {
  if (_debounceTimers[key]) clearTimeout(_debounceTimers[key]);
  _debounceTimers[key] = setTimeout(() => {
    delete _debounceTimers[key];
    fn();
  }, delay);
}

function rerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}

export const actions = {
  // Platform chip → MULTI-SELECT filter. data-platform carries the base-platform
  // key; '' = the "All" chip, which CLEARS the selection to [] (show all). Each
  // platform chip TOGGLES its own membership in the array. Re-renders with a
  // fresh load (the read model OR-s the selected platforms server-side).
  'posts-set-platform': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const raw = target.dataset.platform || '';
    const f = ensureFilter(ctx);
    const current = f.platform; // ensureFilter guarantees an array
    let next;
    if (!raw) {
      // "All" → clear to []. No-op when already showing all.
      if (current.length === 0) return;
      next = [];
    } else {
      // Validate against the known platform keys (PLATFORM_KEYS also holds null
      // for the All chip, but raw is a non-empty string here).
      if (!PLATFORM_KEYS.has(raw)) return;
      next = current.includes(raw)
        ? current.filter((k) => k !== raw) // toggle OFF
        : [...current, raw];               // toggle ON
    }
    ctx.postsFilter = { ...f, platform: next };
    ctx.postsLoadedOffset = 0;
    ctx.postsAccumulated = null;
    rerender(ctx);
  },

  // Type chip → FILTER the list. data-type carries the post_type token ('' =
  // All → null).
  'posts-set-type': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const raw = target.dataset.type || '';
    const next = raw || null;
    if (!TYPE_KEYS.has(next)) return;
    const f = ensureFilter(ctx);
    if ((f.type || null) === next) return;
    ctx.postsFilter = { ...f, type: next };
    ctx.postsLoadedOffset = 0;
    ctx.postsAccumulated = null;
    rerender(ctx);
  },

  // Sort dropdown (Top views / Most recent / Most likes / Top engagement). Native
  // <select> → only act on 'change'.
  'posts-set-sort': (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const next = String(target.value || 'mostViews');
    if (!SORT_KEYS.has(next)) return;
    const f = ensureFilter(ctx);
    if (f.sort === next) return;
    ctx.postsFilter = { ...f, sort: next };
    ctx.postsLoadedOffset = 0;
    ctx.postsAccumulated = null;
    rerender(ctx);
  },

  // Range control. Two surfaces drive the SAME filter.range field:
  //   • the legacy header <select> (fires 'change', value on target.value), and
  //   • the Content filter-bar pills (fire 'click', value on data-range) — the
  //     header select is chrome-stripped away on the Content screen
  //     (screens/content/view.js's _renderLibrarySection → stripPageChrome), so
  //     the pills are the ONLY visible range control there; the select stays for
  //     any surface that renders the header rail. Accept both event kinds and
  //     read the value from whichever surface fired (data-range takes precedence
  //     when present, since a pill button carries no `.value`).
  'posts-set-range': (target, ctx, eventType) => {
    if (eventType && eventType !== 'change' && eventType !== 'click') return;
    const raw = (target.dataset && target.dataset.range != null)
      ? target.dataset.range : target.value;
    const next = Number(raw);
    if (!RANGE_VALUES.has(next)) return;
    const f = ensureFilter(ctx);
    if (Number(f.range) === next) return;
    ctx.postsFilter = { ...f, range: next };
    ctx.postsLoadedOffset = 0;
    ctx.postsAccumulated = null;
    rerender(ctx);
  },

  // View-mode segmented toggle (D4, extended S6-C2/D2). List ↔ Grid ↔ Cohorts.
  // Routed through the full load-then-render path (not a bare re-render)
  // because switching TO 'cohorts' needs its own fetch (load()'s own
  // viewMode==='cohorts' branch) — a bare render would show a stale/absent
  // cohorts VM on first switch. data-mode carries 'list'|'grid'|'cohorts'.
  'posts-set-viewmode': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const next = target.dataset.mode;
    if (!VIEW_MODE_SET.has(next)) return;
    const f = ensureFilter(ctx);
    if (f.viewMode === next) return;
    ctx.postsFilter = { ...f, viewMode: next };
    try { localStorage.setItem('sa_posts_viewmode', next); } catch (_) { /* ignore */ }
    rerender(ctx);
  },

  // Search input — debounced 250ms, resets offset/accumulated posts.
  'posts-set-search': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return;
    const raw = target.value != null ? String(target.value) : '';
    const next = raw.trim() || null;
    const f = ensureFilter(ctx);
    if ((f.q || null) === next) return;
    debounce('posts-search', () => {
      ctx.postsFilter = { ...ensureFilter(ctx), q: next };
      ctx.postsLoadedOffset = 0;
      ctx.postsAccumulated = null;
      rerender(ctx);
    }, 250);
  },

  // "Load more" — append the next page to the accumulated list.
  'posts-load-more': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    rerender(ctx);
  },

  // Attribution v1 (§1.4/§5.1): manual "Tag this post → pick release". Native
  // <select> → only act on 'change'. data-post-id carries the post's integer id
  // (set on the hidden <select> via renderTagPicker's dataAttrs); target.value
  // is the chosen release id (empty string = the "Tag to release…" placeholder,
  // a no-op). Always accepted, no gate (manual links are first-class per D9).
  'attribution-tag-post': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const releaseId = target.value || '';
    const postId = Number(target.dataset.postId);
    if (!releaseId || !Number.isInteger(postId) || !ctx.activeArtistId) return;
    if (!window.api?.v2?.attribution?.link) return;
    try {
      const res = await window.api.v2.attribution.link(ctx.activeArtistId, { postId, releaseId });
      if (res && res.error) throw new Error(res.error);
      showToast('success', 'Post tagged to release.');
    } catch (err) {
      showToast('error', `Could not tag post: ${err && err.message ? err.message : 'Unknown error'}`);
      return;
    }
    // Refresh just this page's promo pills by re-running the loader — simplest
    // honest way to pick up the new pill without a bespoke single-row patch.
    rerender(ctx);
  },
};

// W-INT-4 (INTERACTION-SPEC.md §2 VERB 3 COMPARE), S6-C2: pin/unpin a Library
// row/card. Route-scoped (registerRouteActions below, for BOTH 'posts' and
// 'content' — see registration comment at the bottom of this file) rather
// than a flat registerActions() entry — mirrors Music's/Explore's/Timeline's
// own 'compare-pin' handlers exactly (see W-INTERACT-FIX-2's header comment
// on screens/music/handlers.js for why this MUST be route-scoped: a flat
// global registerActions('compare-pin', ...) would let whichever screen
// imports last at boot silently steal every other screen's pin button).
// data-post-id carries the row/card's integer id; the post itself is looked
// up from ctx.posts.posts (the currently-loaded page) — a pin can only be
// made from a post that's actually on screen, so this lookup can never miss
// for a real click.
export const routeActions = {
  'compare-pin': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const postId = Number(target && target.dataset ? target.dataset.postId : NaN);
    if (!Number.isInteger(postId) || postId <= 0) return;
    const entityRef = `post:${postId}`;
    if (isPinned(ctx.comparePins || [], 'post', entityRef)) {
      ctx.comparePins = removePin(ctx.comparePins, 'post', entityRef);
      if (!ctx.comparePins.length) ctx.compareOpen = false;
      rerender(ctx);
      return;
    }
    const list = (ctx.posts && Array.isArray(ctx.posts.posts)) ? ctx.posts.posts : [];
    const post = list.find((p) => p && p.id === postId);
    if (!post) return;
    const candidate = fromPost(post);
    if (!candidate) return;
    const check = canPin(ctx.comparePins || [], candidate);
    if (!check.ok) {
      showToast('error', check.reason);
      rerender(ctx);
      return;
    }
    ctx.comparePins = addPin(ctx.comparePins, candidate);
    rerender(ctx);
  },
};

// Registered for BOTH routes that render Library's post rows/cards: the
// standalone 'posts' route AND Content's 'content' route (which reuses this
// same view — see screens/content/view.js's _renderLibrarySection). A single
// registerRouteActions() call only binds one route key, so this needs two
// calls, not one — mirrors content/handlers.js's own two-call precedent for
// 'open-post'/'open-post-detail' being route-scoped onto 'content' ALONGSIDE
// post-detail/handlers.js's separate global registration for the standalone
// route.
registerRouteActions('posts', routeActions);
registerRouteActions('content', routeActions);

// Route loader. Composes the Posts page VM from the existing post-history read
// path. Persona-scoped (state.selectedPersonaId) + platform/type/sort/range/q
// filtered. Supports "Load more" paging via state.postsLoadedOffset.
export async function load(state) {
  const f = ensureFilter(state);
  if (!state.activeArtistId) {
    state.posts = null;
    state.postsCohorts = null;
    state.postsLoadedOffset = 0;
    state.postsAccumulated = null;
    return;
  }

  // S6-C2/D2: the cohorts view mode fetches its OWN VM (a different channel,
  // a different shape — not a re-slice of the list/grid posts VM) ONLY when
  // that mode is active, so switching list<->grid never pays for a cohorts
  // fetch nobody's looking at. Uses the SAME range window as the list/grid
  // filter (f.range) so "Last 28 days" means the same thing in every mode.
  if (f.viewMode === 'cohorts') {
    const loadArtistForCohorts = state.activeArtistId;
    const cohorts = await loadCohortsVM(state.activeArtistId, {
      range: f.range,
      personaId: state.selectedPersonaId,
    }).catch(() => null);
    if (state.activeArtistId === loadArtistForCohorts) state.postsCohorts = cohorts;
  } else {
    // Explicitly cleared (not left stale) when the user is on list/grid — a
    // future switch back to cohorts always shows a genuine skeleton/fresh
    // fetch rather than a momentarily-stale prior VM.
    state.postsCohorts = null;
  }

  // "Load more" uses the previously-accumulated list as a base so DOM can just
  // re-render the full accumulated set (no manual DOM append — scroll keeper
  // handles preservation).
  const offset = Number.isInteger(state.postsLoadedOffset) && state.postsLoadedOffset > 0
    ? state.postsLoadedOffset : 0;
  const prevPosts = (offset > 0 && Array.isArray(state.postsAccumulated)) ? state.postsAccumulated : [];

  // DEEP-015: capture the artist this page is FOR; a slow fetch for the prior
  // artist must not land its results (or its offset/accumulated bookkeeping)
  // on top of the newly-switched-to artist.
  const loadArtist = state.activeArtistId;
  const vm = await loadPostsPageVM(state.activeArtistId, {
    platform: f.platform,
    type: f.type,
    sort: f.sort,
    range: f.range,
    personaId: state.selectedPersonaId,
    limit: PAGE_SIZE,
    offset,
    q: f.q || null,
    prevPosts,
  });
  if (state.activeArtistId !== loadArtist) return;
  state.posts = vm;

  // Update offset for the NEXT "Load more" — advance by the new page we fetched.
  if (state.posts) {
    state.postsLoadedOffset = state.posts.loadedCount;
    state.postsAccumulated = state.posts.posts;
  }

  // Attribution v1 (§1.4/§5.1): the release list for the manual "Tag to
  // release" picker. Cached by the adapter helper so repeated loads (filter
  // changes, "Load more") don't re-fetch discography every time.
  state.releaseOptionsForTagPicker = await loadReleaseOptionsForPicker(state.activeArtistId).catch(() => []);
}
