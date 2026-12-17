// screens/content/search-all.js — 1.9 Plan D, Content Task 5 (P9): a caption
// search that reaches posts past the 400 cap.
//
// When a Caption token is present and the universe stopped short of the
// artist's posts, the universe is paged with the frozen adapter's
// loadMorePosts (rows already stored on this Mac, read on the read model's
// offset; nothing is captured and nothing leaves the Mac) until everything is
// read or 10 pages (about 4,000 posts) are loaded. The renderer then filters
// as it always does. A new word aborts the earlier run: its in-flight page is
// dropped, never appended. The server-side `q` is not used (the adapter's
// row mapping is private to the frozen file; plan decision 6).

import { loadMorePosts, CONTENT_PAGE_SIZE } from '../../adapters/content-adapter.js';

export const SEARCH_MAX_PAGES = 10;

/** { read, total, done } for a universe: how far the read got. */
export function reachOf(vm) {
  if (!vm || !vm.ok || !Array.isArray(vm.posts)) return null;
  const total = Number.isFinite(vm.total) ? vm.total : null;
  return { read: vm.posts.length, total, done: !!vm.complete };
}

/**
 * searchAll(ctx, { maxPages, signal }) → Promise<{ read, total, done }>.
 * Pages ctx.contentUniverse until done or `maxPages` pages are loaded, then
 * sets ctx.contentSearchReach. A stopped run (aborted, or the artist changed)
 * writes nothing more and resolves with how far the universe got.
 */
export async function searchAll(ctx, { maxPages = SEARCH_MAX_PAGES, signal } = {}) {
  const artist = ctx.activeArtistId;
  const stopped = () => !!(signal && signal.aborted) || ctx.activeArtistId !== artist;
  let vm = ctx.contentUniverse;
  const cap = Math.max(1, maxPages) * CONTENT_PAGE_SIZE;
  while (vm && vm.ok && !vm.complete && vm.posts.length < cap) {
    if (stopped()) return reachOf(vm);
    const next = await loadMorePosts(vm);
    if (stopped()) return reachOf(vm);
    if (!next || next === vm) break;
    const grew = next.posts.length > vm.posts.length;
    vm = next;
    ctx.contentUniverse = vm;
    ctx.contentLoadLimit = vm.posts.length;
    if (vm.pageError || !grew) break;
  }
  const reach = reachOf(vm);
  if (!stopped()) ctx.contentSearchReach = reach;
  return reach;
}

// The one run in flight (a new word aborts it).
let _run = null;

/** Abort the caption search in flight, if any. */
export function abortCaptionSearch() {
  const paging = !!(_run && _run.paging);
  if (_run) _run.ctl.abort();
  _run = null;
  return paging;
}

/** Resolves when the newest caption search has finished (tests, settle). */
export function captionSearchSettled() {
  return _run ? _run.done : Promise.resolve();
}

/**
 * startCaptionSearch(ctx, { after, onDone }) → Promise. Aborts the earlier
 * run, then (once `after` settles) pages for the current Caption token;
 * `onDone` redraws when the read starts and when it ends. With
 * no Caption token the search line is dropped.
 */
export function startCaptionSearch(ctx, { after = null, onDone = null } = {}) {
  const wasPaging = abortCaptionSearch();
  const q = ctx.contentFilters && typeof ctx.contentFilters.q === 'string' ? ctx.contentFilters.q.trim() : '';
  if (!q) {
    ctx.contentSearchReach = null;
    if (wasPaging) ctx.contentLoadingMore = false;
    return Promise.resolve(null);
  }
  const ctl = new AbortController();
  const run = { ctl, done: null, paging: false };
  run.done = (async () => {
    if (after) { try { await after; } catch (_) { /* the filter change failed: search what is loaded */ } }
    if (ctl.signal.aborted) return null;
    const vm = ctx.contentUniverse;
    const pages = !!(vm && vm.ok && !vm.complete);
    run.paging = pages;
    if (pages) { ctx.contentLoadingMore = true; if (onDone) onDone(); }
    let reach = null;
    try {
      reach = await searchAll(ctx, { signal: ctl.signal });
    } finally {
      if (!ctl.signal.aborted && pages) ctx.contentLoadingMore = false;
    }
    if (_run === run) _run = null;
    if (!ctl.signal.aborted && onDone) onDone();
    return reach;
  })();
  _run = run;
  return run.done;
}
