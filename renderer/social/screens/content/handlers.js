// screens/content/handlers.js — Content's delegated actions and route loader
// (DESIGN-1.6 §5.3; optimize-16 wave 2a-1, unit 2.2, 2026-09-25).
//
// LOAD ORDER (load → loadContentChassis):
//   1. the universe: one page of the newest uploads (content-adapter
//      loadContentVM); when the chosen window reaches older than what is
//      loaded, further pages on the read model's OFFSET (loadMorePosts) —
//      real paging, never a reload from zero;
//   2. then, without holding the paint: "vs usual" for the posts in view
//      (posts:performance), the read-only grouping suggestions
//      (post-groups:suggest), and the selected post's page (top comments per
//      upload, the brief's jump cards, the post's Journal notes).
//   Every async result is stamped with its artist and dropped if the artist
//   changed while it was in flight (the artist switch clears state).
//
// OPENING A POST from anywhere (Today's cards, the palette, a jump card):
// the GLOBAL 'open-post' / 'open-post-detail' select that upload in the Posts
// workspace; the window widens to one that holds it when needed.
//
// STAGE-2 GROUPING (Merge / Not the same / Split / Undo) writes
// post_group_overrides through the audited 0.7 channel, feature-detected
// (content-adapter canRegroup). Each write that can be taken back pushes one
// entry on the renderer's undo stack (core/undo-stack.js, 1.9 F6) with a
// 10 s limit, and shows the Undo toast (core/toast.js undoToast); ⌘Z undoes
// the newest one on any screen while it is valid (same artist, no ungroup
// since).
import { registerActions, registerRouteActions } from '../../core/events.js';
import { drillTo } from '../../adapters/drill.js';
import { actions as postsActions } from './library/handlers.js';
import { actions as postDetailActionsRaw } from './post/handlers.js';
import { refreshPostMetrics } from './post/adapter.js';
import { fromPostDetail } from '../../adapters/compare-ref.js';
import { isPinned, addPin, removePin, canPin } from '../../core/compare-set.js';
import { automatedScrapingEnabledFrom } from '../../components/collection-moved.js';
import { showToast, undoToast, confirmModal } from '../../core/toast.js';
import { pushUndo, isTextField } from '../../core/undo-stack.js';
import { hasModalLayer, layerAbove, watchLayer } from '../../core/focus-layers.js';
import { dismissUndoable, undismissRelease } from '../../adapters/content-dismiss-adapter.js';
import { restoreGrouping } from '../../adapters/content-groups-adapter.js';
import { selectedSet, toggled, selectionPlan, selectionMode, selectBusy, setSelectBusy, handMadeIn, keepShown, ungroupRestorable, SELECT_STATUS_ID } from './select.js';
import { loadReviewFacts, loadRemovedPosts } from '../../adapters/content-removed-adapter.js';
import { REVIEW_PAGE, REVIEW_ID } from './review.js';
import { renderContentView, resolveContentSection } from './view.js';
import {
  initContentFilters, setView, setPersona, toggleAcct, allAccts,
  resetFilters, passPost, passTable, winDef, CONTENT_VIEWS, syncContentWindow,
  toggleType, clearTypes, setMenu, setOrder, windowOrder, fsWindow,
  contentFieldOpts, fieldCount, CONTENT_FIELD_ID, WINDOW_COUNT_ID,
} from './filters.js';
import { tokensFromStore, applyTokens, tokenFor, keyDraft } from './filter-field.js';
import {
  saveContentView, applyContentView, renameContentView, deleteContentView,
} from './views.js';
import { filterField } from '../../components/kit/index.js';
import { syncFilterField, updateFilterCount } from '../../components/filter-field-keys.js';
import { nodesFromMarkup } from '../../core/markup-nodes.js';
import { morphAction } from '../../core/morph.js';
import { isSheetHostOpen } from '../../components/sheet-host.js';
import {
  initContentRail, pruneRailDetail, railStepBack, openRailDay, openRailPost,
  openTableRow, RAIL_TOP_FOCUS,
} from './rail.js';
import {
  loadContentVM, loadMorePosts, windowNeedsMore, loadGroupPerformance, loadSuggestions,
  loadCoverage, loadPostPage, loadJumpCards, mergeUploads, splitUpload, undoGrouping,
  canRegroup, canLinkRelease, CONTENT_PAGE_SIZE, contentWindows,
  loadPostLinks, loadReleaseTitles, releaseMentions, linkUploadsToRelease, unlinkRelease, dismissRelease,
  liveLinksFor,
} from '../../adapters/content-adapter.js';
import { probeDoors, pinDoor, pinnedPost } from './doors.js';
import { titleOf, POST_MENU_ID, POST_MENU_BTN, commentSourceEntries } from './post-page.js';
import { attachCalendarCoverage } from '../../adapters/content-calendar-adapter.js';
import { loadJournalMarkerFeed } from '../journal/adapter.js';
import { initPopover, setPopoverContext } from '../../components/popover.js';
import { initXtabsKeys } from '../../components/xtabs-keys.js';
import { postGroupsFor, sortedGroups, shownGroups, selectedGroup, GRID_PAGE, postSourceEntries } from './posts.js';
import { ensurePostPeek, closePostPeek, PEEK_OPEN_ACTION } from './peek.js';
import { openPeek, isPeekOpen, PEEK_ROOT_ID } from '../../components/peek.js';
import { collectSourceCards } from '../../adapters/_shared/source-card.js';
import { everyCaptureSourceEntries } from './post-since.js';
import { primeCalendarMarkers } from '../../components/chart-marker-sources.js';
import { startCaptionSearch, abortCaptionSearch, reachOf } from './search-all.js';

// The legacy Post pill's action map, minus the keys this file owns now.
const {
  'attribution-tag-post': _dupTagPost,
  'open-post': _dupOpenPost,
  'open-post-detail': _dupOpenPostDetail,
  'post-detail-sort': _dupPostDetailSort,
  ...postDetailActions
} = postDetailActionsRaw;

function _paint(ctx) {
  if (typeof ctx._render === 'function') ctx._render();
  else if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}

// Review I-2: the field's count is a live region; a region re-inserted with
// its words already in it is often not announced (the kit's filter-field
// contract). Every full render carries the old count node across and updates
// it in place, so a filter change (and a late redraw after it) is announced.
// C3 review I-1 (ruling b): while the list is capped the window line's count
// is the one live region instead, carried the same way. Exactly one of the two
// exists at a time; when a render hands over from one to the other (a caption
// search that reads the list to complete), the new region is put in empty and
// its words follow a moment later, so they are announced.
function _fillLater(doc, node, fill) {
  while (node.firstChild) node.removeChild(node.firstChild);
  node.textContent = '';
  setTimeout(() => {
    if (doc.getElementById(node.id) !== node) return; // redrawn meanwhile
    fill(node);
  }, 0);
}

// Task 9: the selection count's one live region is carried across a redraw
// the same way, so "2 selected" is a change to a node already in the page.
function _carrySelectStatus(doc, oldSel) {
  if (!doc) return;
  const fresh = doc.getElementById(SELECT_STATUS_ID);
  if (!fresh || fresh === oldSel) return;
  const words = fresh.textContent;
  if (oldSel && typeof fresh.replaceWith === 'function') {
    fresh.replaceWith(oldSel);
    if (oldSel.textContent !== words) oldSel.textContent = words;
  } else if (!oldSel && words) {
    _fillLater(doc, fresh, (node) => { if (!node.textContent) node.textContent = words; });
  }
}

// CONTENT-LL item 2: the selection only ever holds posts on screen. Before
// every redraw (and after every load), a selected card the grid no longer
// draws (a filter, the window, the order or the page limit hid it) leaves the
// selection; another view drops it whole. The post page and a load in flight
// leave it as it is; so does a group or ungroup waiting for its answer (the
// selection it was made from stays until it is answered).
function _pruneSelection(ctx) {
  if (!ctx || !ctx.contentSelected || selectBusy()) return;
  const sel = selectedSet(ctx);
  if (!sel.size) return;
  const fs = _fs(ctx);
  if (fs.view !== 'posts') { ctx.contentSelected = new Set(); return; }
  if (ctx.contentPostOpen === true) return;
  const vm = ctx.contentUniverse;
  if (!vm || vm.accountId !== ctx.activeArtistId) return;
  const next = keepShown(sel, shownGroups(fs, vm, ctx));
  if (next.size !== sel.size) ctx.contentSelected = next;
}

function rerender(ctx) {
  _pruneSelection(ctx);
  const doc = typeof document !== 'undefined' && document && typeof document.getElementById === 'function' ? document : null;
  const fieldId = `${CONTENT_FIELD_ID}-count`;
  const oldField = doc ? doc.getElementById(fieldId) : null;
  const oldWin = doc ? doc.getElementById(WINDOW_COUNT_ID) : null;
  const oldSel = doc ? doc.getElementById(SELECT_STATUS_ID) : null;
  _paint(ctx);
  _carrySelectStatus(doc, oldSel);
  if (!doc || (!oldField && !oldWin)) return;
  const freshField = doc.getElementById(fieldId);
  const freshWin = doc.getElementById(WINDOW_COUNT_ID);
  const fieldWords = (node) => {
    const o = contentFieldOpts(_fs(ctx), ctx.contentUniverse, ctx);
    updateFilterCount(node, o.resultCount, o.resultNoun);
  };
  if (freshField && freshField !== oldField) {
    if (oldField && typeof freshField.replaceWith === 'function') {
      freshField.replaceWith(oldField);
      fieldWords(oldField);
    } else if (!oldField && oldWin) {
      _fillLater(doc, freshField, fieldWords);
    }
  }
  if (freshWin && freshWin !== oldWin) {
    const words = freshWin.textContent;
    if (oldWin && typeof freshWin.replaceWith === 'function') {
      freshWin.replaceWith(oldWin);
      if (oldWin.textContent !== words) oldWin.textContent = words;
    } else if (!oldWin && oldField) {
      _fillLater(doc, freshWin, (node) => { if (!node.textContent) node.textContent = words; });
    }
  }
}

// The one popover context per render (1.9 Plan D Content Task 7): the filter
// set, the universe and the source cards of every visible upload that carries
// sourceFacts (a card's figure opens its card under post:<id>).
function _publishPopover(ctx, vm = ctx ? ctx.contentUniverse : null) {
  const fs = ctx ? ctx.contentFilters : null;
  let sourceCards = null;
  if (vm && vm.ok && fs) {
    try { sourceCards = collectSourceCards(postSourceEntries(postGroupsFor(fs, vm).uploads).concat(_pageSourceEntries(ctx, vm, fs))); } catch (_) { sourceCards = null; }
  }
  setPopoverContext({ fs, vm, sourceCards });
}

// Task 15: the open post page's Every capture table, one card per reading
// shown (the chosen upload and metric), keyed to the page that is loaded;
// Task 16: and each upload's comment count.
function _pageSourceEntries(ctx, vm, fs) {
  const page = ctx && ctx.contentPage;
  if (!ctx.contentPostOpen || !page || page.status !== 'ready' || page.accountId !== (ctx.activeArtistId || null)) return [];
  const perf = ctx.contentPerf && ctx.contentPerf.accountId === ctx.activeArtistId ? ctx.contentPerf.map : new Map();
  const group = selectedGroup(sortedGroups(fs, vm, perf), ctx.contentSel);
  if (!group || group.key !== page.key) return [];
  return everyCaptureSourceEntries(group, page, ctx).concat(commentSourceEntries(group, page));
}

// Task 15: calendar events (shows, press) on "Since it was posted", from the
// earliest posting day of the post's uploads to today. A failed read primes
// "not read", which the chart draws as nothing.
function _primeMarkers(artist, group) {
  const days = group.uploads.map((p) => (p && p.publishedAt ? String(p.publishedAt).slice(0, 10) : null)).filter(Boolean).sort();
  if (!days.length) return Promise.resolve();
  return primeCalendarMarkers(artist, days[0], new Date().toISOString().slice(0, 10));
}

function _fs(ctx) {
  if (!ctx.contentFilters) ctx.contentFilters = initContentFilters();
  return ctx.contentFilters;
}
function _rail(ctx) {
  if (!ctx.contentRail) ctx.contentRail = initContentRail();
  return ctx.contentRail;
}

// ── opening a post from anywhere ────────────────────────────────────────────

function openPostInContent(target, ctx) {
  const postId = Number(target && target.dataset ? target.dataset.postId : NaN);
  if (!Number.isInteger(postId) || postId <= 0) return;
  const fs = { ...(ctx.contentFilters || initContentFilters()), view: 'posts', acctOpen: false, menu: null };
  drillTo(ctx, {
    level: 'entity',
    label: 'Post',
    route: 'content',
    section: 'library',
    sectionKey: 'contentSection',
    bypassNavigate: true,
    anchorId: postId,
    seed: {
      contentView: 'posts',
      contentFilters: fs,
      contentSel: postId,
      contentSelReveal: postId,
      contentPreview: null,
    },
  });
}

// ── async follow-ups (never hold the paint) ─────────────────────────────────

function _pickPost(i, ctx, eventType) {
  if (!_click(eventType)) return;
  if (i == null) return;
  _clearNotes(ctx);
  // The post page opens over the grid; the grid's scroll is kept so ‹ Content
  // and Esc land on the same spot.
  const wasOpen = ctx.contentPostOpen === true;
  if (!wasOpen) ctx.contentGridScroll = _readGridScroll();
  ctx.contentPostOpen = true;
  ctx.contentSel = i;
  ctx.contentPpUpload = null;
  ctx.contentPpAllCaps = null;
  ctx.contentPreview = null;
  ctx.contentCapOpen = null;
  ctx.contentCmMore = null;
  ctx.contentGroupWith = null;
  if (ctx.contentFilters && ctx.contentFilters.menu === 'page') ctx.contentFilters = setMenu(ctx.contentFilters, null);
  _publishPopover(ctx);
  rerender(ctx);
  _ensurePage(ctx).catch(() => {});
  // The post page starts at its top; the rail shows the current row.
  if (typeof document !== 'undefined') {
    const run = () => {
      const cur = document.querySelector('.ctnt-pm__row.is-cur');
      if (cur && typeof cur.scrollIntoView === 'function') cur.scrollIntoView({ block: 'nearest' });
      const pm = document.querySelector('.ctnt-pm');
      const plane0 = document.querySelector('.content');
      if (pm && plane0) { plane0.scrollTop = 0; return; }
      const page = document.querySelector('.ctnt-ws .psplit__detail');
      const plane = document.querySelector('.content');
      if (page && plane) {
        const top = page.getBoundingClientRect().top - plane.getBoundingClientRect().top + plane.scrollTop
          - (parseFloat(getComputedStyle(plane).paddingTop) || 0);
        if (plane.scrollTop > top) plane.scrollTop = Math.max(0, top);
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  }
}

const _inflight = new Set();

function _stale(state, artist) {
  return state.activeArtistId !== artist || state.route !== 'content';
}

/** Fetch "vs usual" for the posts in view that do not have it yet. */
async function _ensurePerf(state) {
  const artist = state.activeArtistId;
  const vm = state.contentUniverse;
  if (!artist || !vm || !vm.ok) return;
  const api = window.api && window.api.posts && typeof window.api.posts.performance === 'function';
  if (!api) {
    if (!state.contentPerf || state.contentPerf.status !== 'unavailable' || state.contentPerf.accountId !== artist) {
      state.contentPerf = { accountId: artist, status: 'unavailable', map: new Map() };
    }
    return;
  }
  if (!state.contentPerf || state.contentPerf.accountId !== artist) {
    state.contentPerf = { accountId: artist, status: 'loading', map: new Map() };
  }
  const fs = _fs(state);
  const groups = sortedGroups(fs, vm, state.contentPerf.map);
  const want = groups.slice(0, Math.max(GRID_PAGE, Number(state.contentGridLimit) || GRID_PAGE) + 20)
    .filter((g) => !state.contentPerf.map.has(g.key) && !_inflight.has(`perf:${g.key}`));
  if (!want.length) return;
  for (const g of want) _inflight.add(`perf:${g.key}`);
  try {
    const got = await loadGroupPerformance(artist, want);
    if (state.activeArtistId !== artist) return;
    const map = new Map(state.contentPerf && state.contentPerf.accountId === artist ? state.contentPerf.map : []);
    for (const [k, v] of got) map.set(k, v);
    state.contentPerf = { accountId: artist, status: 'ready', map };
  } finally {
    for (const g of want) _inflight.delete(`perf:${g.key}`);
  }
  if (!_stale(state, artist)) rerender(state);
}

async function _ensureSuggestions(state, { force = false } = {}) {
  const artist = state.activeArtistId;
  if (!artist) return;
  if (!force && state.contentSuggest && state.contentSuggest.accountId === artist) return;
  if (_inflight.has(`sug:${artist}`)) return;
  _inflight.add(`sug:${artist}`);
  try {
    const r = await loadSuggestions(artist);
    if (state.activeArtistId !== artist) return;
    state.contentSuggest = { accountId: artist, ok: r.ok, groups: r.groups, rulesVersion: r.rulesVersion };
  } finally {
    _inflight.delete(`sug:${artist}`);
  }
  if (!_stale(state, artist)) rerender(state);
}

// 1.9 D Content Task 11: the review counts and the suggestions they list, one
// read per artist (adapters/content-removed-adapter.js loadReviewFacts).
async function _ensureReview(state, { force = false } = {}) {
  const artist = state.activeArtistId;
  if (!artist) return;
  const rv = state.contentReview;
  if (!force && rv && rv.accountId === artist && rv.status !== 'error') return;
  if (_inflight.has(`rev:${artist}`)) return;
  _inflight.add(`rev:${artist}`);
  try {
    if (!rv || rv.accountId !== artist) state.contentReview = { accountId: artist, status: 'loading' };
    const f = await loadReviewFacts(artist);
    if (state.activeArtistId !== artist) return;
    state.contentReview = f ? { accountId: artist, status: 'ready', ...f } : { accountId: artist, status: 'error' };
  } finally {
    _inflight.delete(`rev:${artist}`);
  }
  if (!_stale(state, artist)) rerender(state);
}

// C11 (review M-8): "Show more" keeps focus. While the next page reads, the
// button (now "Reading…", off but focusable) keeps it; once it is read, focus
// goes to the first newly shown row (or back to the button when no row came).
// Only when focus was on that button and has not moved on since.
function _reviewMoreFocused() {
  if (typeof document === 'undefined' || !document) return false;
  const a = document.activeElement;
  return !!(a && typeof a.closest === 'function' && a.closest('[data-review-more]'));
}
function _reviewMoreFocusLost() {
  const a = typeof document !== 'undefined' && document ? document.activeElement : null;
  return !a || a === document.body || _reviewMoreFocused();
}
function _focusReviewMore(rowIndex) {
  if (typeof document === 'undefined' || !document || !_reviewMoreFocusLost()) return;
  const rows = document.querySelectorAll(`#${REVIEW_ID} [data-removed-row]`);
  const row = rowIndex != null && rows ? rows[rowIndex] : null;
  const el = row || document.querySelector(`#${REVIEW_ID} [data-review-more]`);
  if (el && typeof el.focus === 'function') el.focus();
}

// The removed posts themselves, read when the review region opens (and the
// next page on "Show more"). Read only; a failed read is said, never a 0.
async function _ensureRemoved(state, { more = false } = {}) {
  const artist = state.activeArtistId;
  if (!artist) return;
  const cur = state.contentReviewRemoved;
  const same = cur && cur.accountId === artist;
  if (!more && same && cur.status !== 'error') return;
  if (more && !(same && cur.status === 'ready' && cur.posts.length < cur.total)) return;
  if (_inflight.has(`rm:${artist}`)) return;
  _inflight.add(`rm:${artist}`);
  const offset = more ? cur.posts.length : 0;
  const keepFocus = more && _reviewMoreFocused();
  state.contentReviewRemoved = more ? { ...cur, more: 'loading' } : { accountId: artist, status: 'loading' };
  if (!_stale(state, artist)) rerender(state);
  if (keepFocus) _focusReviewMore(null);
  try {
    const r = await loadRemovedPosts(artist, { limit: REVIEW_PAGE, offset });
    if (state.activeArtistId !== artist) return;
    if (more) {
      state.contentReviewRemoved = r
        ? { accountId: artist, status: 'ready', posts: [...cur.posts, ...r.posts], total: r.total, more: null }
        : { ...cur, more: 'error' };
    } else {
      state.contentReviewRemoved = r
        ? { accountId: artist, status: 'ready', posts: r.posts, total: r.total, more: null }
        : { accountId: artist, status: 'error' };
    }
  } finally {
    _inflight.delete(`rm:${artist}`);
  }
  if (!_stale(state, artist)) {
    rerender(state);
    if (keepFocus) {
      const now = state.contentReviewRemoved;
      _focusReviewMore(now && now.status === 'ready' && Array.isArray(now.posts) && now.posts.length > offset ? offset : null);
    }
  }
}

async function _ensureCoverage(state) {
  const artist = state.activeArtistId;
  const vm = state.contentUniverse;
  if (!artist || !vm || !vm.ok) return;
  if (state.contentCoverage && state.contentCoverage.accountId === artist && state.contentCoverage.status !== 'error') return;
  if (_inflight.has(`cov:${artist}`)) return;
  _inflight.add(`cov:${artist}`);
  try {
    const r = await loadCoverage(vm);
    if (state.activeArtistId !== artist) return;
    state.contentCoverage = { accountId: artist, ...r, status: r.ok ? 'ready' : 'error' };
  } finally {
    _inflight.delete(`cov:${artist}`);
  }
  if (!_stale(state, artist)) rerender(state);
}

async function _ensureJumps(state) {
  const artist = state.activeArtistId;
  if (!artist) return null;
  if (state.contentJumps && state.contentJumps.accountId === artist) return state.contentJumps;
  if (_inflight.has(`jumps:${artist}`)) return null;
  _inflight.add(`jumps:${artist}`);
  try {
    const r = await loadJumpCards(artist);
    if (state.activeArtistId !== artist) return null;
    state.contentJumps = { accountId: artist, status: r.ok ? 'ready' : 'error', cards: r.cards, releases: Array.isArray(r.releases) ? r.releases : [] };
    return state.contentJumps;
  } finally {
    _inflight.delete(`jumps:${artist}`);
  }
}

async function _notesFor(artist, group) {
  const lists = await Promise.all(group.uploads.map((p) => loadJournalMarkerFeed(artist, { scope: { type: 'post', ref: String(p.postId) } })
    .catch(() => ({ read: false, notes: [] }))));
  if (lists.some((l) => !l.read)) return { status: 'error', list: [] };
  const seen = new Set();
  const list = [];
  for (const l of lists) for (const n of l.notes) {
    if (seen.has(n.noteId)) continue;
    seen.add(n.noteId);
    list.push(n);
  }
  list.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { status: 'ready', list };
}

// ── the post page's grid return (1.6) ──
function _readGridScroll() {
  if (typeof document === 'undefined') return null;
  const plane = document.querySelector('.content');
  const grid = document.querySelector('.ctnt-grid__scroll');
  return { plane: plane ? plane.scrollTop : 0, grid: grid ? grid.scrollTop : 0 };
}

function _backToGrid(state) {
  if (state.contentPostOpen !== true) return false;
  state.contentPostOpen = false;
  const keep = state.contentGridScroll;
  state.contentGridScroll = null;
  rerender(state);
  if (keep && typeof document !== 'undefined' && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const plane = document.querySelector('.content');
      const grid = document.querySelector('.ctnt-grid__scroll');
      if (grid) grid.scrollTop = keep.grid || 0;
      if (plane) plane.scrollTop = keep.plane || 0;
      const sel = state.contentSel != null ? document.querySelector(`.ctnt-card[data-row][data-i="${String(state.contentSel).replace(/[^0-9]/g, '')}"]`) : null;
      if (sel && typeof sel.focus === 'function') sel.focus({ preventScroll: true });
    });
  }
  return true;
}

/** Load the selected post's page (comments, jump cards, notes). */
async function _ensurePage(state, { force = false } = {}) {
  const artist = state.activeArtistId;
  const vm = state.contentUniverse;
  if (!artist || !vm || !vm.ok) return;
  const fs = _fs(state);
  if (fs.view !== 'posts') return;
  const perf = state.contentPerf && state.contentPerf.accountId === artist ? state.contentPerf.map : new Map();
  const group = selectedGroup(sortedGroups(fs, vm, perf), state.contentSel);
  if (!group) return;
  const cur = state.contentPage;
  if (!force && cur && cur.key === group.key && cur.accountId === artist && cur.status !== 'error') return;
  const key = group.key;
  state.contentPage = { key, accountId: artist, status: 'loading', details: new Map(), failed: [], jumps: state.contentJumps && state.contentJumps.accountId === artist ? state.contentJumps : null, notes: { status: 'loading', list: [] }, releases: { status: 'loading', linked: [], mentions: [] } };
  rerender(state);
  const postIds = group.uploads.map((p) => p.postId).filter((id) => Number.isInteger(id) && id > 0);
  const [page, jumps, notes, links, titles] = await Promise.all([
    loadPostPage(artist, group).catch(() => ({ ok: false, details: new Map(), failed: group.uploads.map((p) => p.postId) })),
    _ensureJumps(state).catch(() => null),
    _notesFor(artist, group).catch(() => ({ status: 'error', list: [] })),
    loadPostLinks(artist, postIds).catch(() => ({ ok: false, pills: {} })),
    loadReleaseTitles(artist).catch(() => []),
    _primeMarkers(artist, group).catch(() => {}),
  ]);
  if (state.activeArtistId !== artist || !state.contentPage || state.contentPage.key !== key) return;
  // The releases this post is linked to (live links), and the ones its
  // caption or the artist's own comments name (the suggestion).
  const linked = [];
  for (const pill of Object.values(links.pills || {})) {
    if (pill && pill.releaseId != null && !linked.some((l) => String(l.releaseId) === String(pill.releaseId))) {
      // CONTENT-LL item 6: the page names the release; a pill without its
      // title takes it from the artist's release list.
      const known = (Array.isArray(titles) ? titles : []).find((t) => t && String(t.id) === String(pill.releaseId));
      linked.push({ releaseId: String(pill.releaseId), title: pill.releaseTitle || (known && known.title) || null });
    }
  }
  const mentions = releaseMentions(group, { releases: titles, details: page.details });
  // CONTENT-WB C-1: the pills keep one release per post (the newest link), so
  // a named release is checked against its own live links (the linked-posts
  // read) before Link is offered: a release this post is already linked to is
  // drawn as linked, never as a suggestion. A failed read leaves it offered
  // (the Link handler reads again before it writes).
  const named = mentions.filter((m) => !linked.some((l) => String(l.releaseId) === String(m.releaseId)));
  const held = await Promise.all(named.map((m) => liveLinksFor(artist, m.releaseId, postIds).catch(() => ({ ok: false, links: [] }))));
  if (state.activeArtistId !== artist || !state.contentPage || state.contentPage.key !== key) return;
  named.forEach((m, i) => {
    if (held[i].ok && held[i].links.length) linked.push({ releaseId: String(m.releaseId), title: m.title || null });
  });
  state.contentPage = {
    key,
    accountId: artist,
    status: page.ok ? 'ready' : 'error',
    details: page.details,
    failed: page.failed,
    jumps: jumps || state.contentJumps || { status: 'error', cards: [], releases: [] },
    notes,
    releases: { status: 'ready', linked, mentions },
  };
  _publishPopover(state);
  if (!_stale(state, artist)) rerender(state);
}

function _followUps(state) {
  _ensurePerf(state).catch(() => {});
  _ensureSuggestions(state).catch(() => {});
  _ensureReview(state).catch(() => {});
  _ensurePage(state).catch(() => {});
  // w2a1i: always (one read-only dashboard read): the collapsed coverage
  // summary and the "All" window's true start both need it.
  _ensureCoverage(state).catch(() => {});
}

/** Page the universe until window `w` is covered (or everything is read). */
async function _fillWindow(state, artist, maxPages = 6) {
  let vm = state.contentUniverse;
  let n = 0;
  while (vm && vm.ok && !vm.complete && windowNeedsMore(vm, winDef(_fs(state), vm)) && n < maxPages) {
    vm = await loadMorePosts(vm);
    if (state.activeArtistId !== artist) return false;
    state.contentUniverse = vm;
    n += 1;
    if (vm.pageError) break;
  }
  return true;
}

// A post opened from elsewhere: make sure it is loaded and in view.
async function _reveal(state, artist) {
  const id = Number(state.contentSelReveal);
  if (!Number.isInteger(id) || id <= 0) return;
  let vm = state.contentUniverse;
  let n = 0;
  while (vm && vm.ok && !vm.posts.some((p) => Number(p.postId) === id) && !vm.complete && n < 8) {
    vm = await loadMorePosts(vm);
    if (state.activeArtistId !== artist) return;
    state.contentUniverse = vm;
    n += 1;
  }
  state.contentSelReveal = null;
  const p = vm && vm.ok ? vm.posts.find((x) => Number(x.postId) === id) : null;
  if (!p) return;
  let fs = _fs(state);
  if (!passPost(fs, vm, p)) {
    // Widen to the smallest window that holds it and drop the other filters.
    const wins = vm.windows && vm.windows.length ? vm.windows : contentWindows(vm.anchor);
    const fit = wins.find((w) => !w.from || (p.d && p.d >= w.from && (!w.to || p.d <= w.to))) || wins[wins.length - 1];
    fs = { ...resetFilters(fs), win: fit.id, view: 'posts' };
    state.contentFilters = fs;
  }
  state.contentGridLimit = GRID_PAGE;
}

export async function load(state) {
  try { initPopover(); } catch (_) { /* non-fatal */ }
  try { initXtabsKeys(); } catch (_) { /* non-fatal */ }
  if (!CONTENT_VIEWS.includes(state.contentView)) state.contentView = 'posts';
  state.contentSection = resolveContentSection(state.contentSection);
  await loadContentChassis(state);
}

export async function loadContentChassis(state) {
  if (!state.contentFilters) state.contentFilters = initContentFilters();
  if (!state.contentRail) state.contentRail = initContentRail();
  if (state.contentFilters.view !== state.contentView) {
    state.contentFilters = { ...state.contentFilters, view: state.contentView };
  }
  // 1.9 Plan D Content Task 3: the window follows the app's one scope (the
  // top bar); a scope change reaches here through the shell's reload.
  state.contentFilters = syncContentWindow(state.contentFilters, state.globalScope || null);
  initContentKeyboard();
  initContentClickAway(state);
  ensurePostPeek();
  try { initXtabsKeys(); } catch (_) { /* non-fatal */ }
  // The 1.5 doors (Pin to Today): found once, then the page re-renders with them.
  probeDoors().then((appeared) => { if (appeared && state.route === 'content') rerender(state); }).catch(() => {});

  const artist = state.activeArtistId;
  if (!artist) {
    state.contentUniverse = null;
    state.contentLoadingMore = false;
    _publishPopover(state, null);
    return;
  }
  const prev = state.contentUniverse;
  // The artist switch clears everything that belonged to the previous one.
  if (prev && prev.accountId !== artist) {
    state.contentUniverse = null;
    abortCaptionSearch();
    state.contentSearchReach = null;
    state.contentFilters = {
      ...state.contentFilters, persona: 'all', plats: [], accts: [], types: [], q: '', page: 1, acctOpen: false, acctFocus: 0, menu: null,
    };
    state.contentRail = initContentRail();
    state.contentPerf = null;
    state.contentPage = null;
    state.contentSuggest = null;
    state.contentReview = null;
    state.contentReviewRemoved = null;
    state.contentCoverage = null;
    state.contentJumps = null;
    state.contentSel = state.contentSelReveal || null;
    state.contentGridLimit = GRID_PAGE;
    state.contentPreview = null;
    state.contentGroupWith = null;
    state.contentSelected = null;
    _publishPopover(state, null);
  }
  // Reuse the loaded universe for the same artist (paging appended to it);
  // read it fresh on the first visit or when a reload was asked for.
  let vm = state.contentUniverse;
  if (!vm || vm.accountId !== artist || state.contentReload) {
    const limit = Math.max(CONTENT_PAGE_SIZE, Number(state.contentLoadLimit) || 0);
    vm = await loadContentVM(artist, { limit }).catch(() => null);
    state.contentReload = false;
    if (state.activeArtistId !== artist) return; // stale
    vm = vm ? await attachCalendarCoverage(vm, artist).catch(() => vm) : vm;
    if (state.activeArtistId !== artist) return; // stale
    state.contentUniverse = vm;
  }
  state.contentLoadingMore = false;
  if (state.contentSelReveal) await _reveal(state, artist);
  if (state.activeArtistId !== artist) return;
  await _fillWindow(state, artist);
  if (state.activeArtistId !== artist) return;
  state.contentLoadLimit = state.contentUniverse ? state.contentUniverse.posts.length : null;
  state.contentRail = pruneRailDetail(state.contentRail, state.contentFilters, state.contentUniverse, passPost, winDef, passTable);
  _pruneSelection(state);
  _publishPopover(state);
  _followUps(state);
}

// ── filter changes ──────────────────────────────────────────────────────────

function _clearNotes(ctx) {
  const rail = _rail(ctx);
  if (rail.notes && (rail.notes.table || rail.notes.calendar || rail.notes.posts)) {
    ctx.contentRail = { ...rail, notes: { table: null, calendar: null, posts: null } };
  }
}

async function _applyFilterChange(ctx, nextFs) {
  _clearNotes(ctx);
  ctx.contentFilters = { ...nextFs, page: 1 };
  ctx.contentGridLimit = GRID_PAGE;
  ctx.contentRail = pruneRailDetail(_rail(ctx), ctx.contentFilters, ctx.contentUniverse, passPost, winDef, passTable);
  _publishPopover(ctx);
  rerender(ctx);
  const artist = ctx.activeArtistId;
  const vm = ctx.contentUniverse;
  if (vm && windowNeedsMore(vm, winDef(ctx.contentFilters, vm))) {
    ctx.contentLoadingMore = true;
    rerender(ctx);
    await _fillWindow(ctx, artist);
    if (ctx.activeArtistId !== artist) return;
    ctx.contentLoadingMore = false;
    rerender(ctx);
  }
  _followUps(ctx);
}

function _applyTableChange(ctx, nextFs) {
  _clearNotes(ctx);
  ctx.contentFilters = { ...nextFs, page: 1 };
  ctx.contentRail = pruneRailDetail(_rail(ctx), ctx.contentFilters, ctx.contentUniverse, passPost, winDef, passTable);
  rerender(ctx);
}

function _moveFocus(selector) {
  if (!selector || typeof document === 'undefined') return;
  const run = () => {
    const el = document.querySelector(selector) || document.querySelector(RAIL_TOP_FOCUS);
    if (el && typeof el.focus === 'function') el.focus();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(run));
  else run();
}

function _resetPaneScroll(...ids) {
  if (typeof document === 'undefined') return;
  const run = () => {
    const plane = document.querySelector('.content');
    if (!plane || typeof plane.getBoundingClientRect !== 'function') return;
    const pad = typeof getComputedStyle === 'function' ? (parseFloat(getComputedStyle(plane).paddingTop) || 0) : 0;
    for (const id of ids) {
      const el = document.getElementById(id);
      if (!el || !el.offsetParent) continue;
      const top = el.getBoundingClientRect().top - plane.getBoundingClientRect().top + plane.scrollTop - pad;
      if (plane.scrollTop > top) plane.scrollTop = Math.max(0, top);
    }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(run));
  else run();
}

const _debounceTimers = Object.create(null);
function _debounce(key, fn, delay = 250) {
  if (_debounceTimers[key]) clearTimeout(_debounceTimers[key]);
  _debounceTimers[key] = setTimeout(() => {
    delete _debounceTimers[key];
    fn();
  }, delay);
}

const _num = (target, key) => {
  const raw = target && target.dataset ? target.dataset[key] : null;
  const v = Number(raw);
  return Number.isInteger(v) ? v : null;
};
const _isDisabled = (target) => !!(target && ((target.classList && target.classList.contains('dis'))
  || (target.getAttribute && target.getAttribute('aria-disabled') === 'true')));
const _click = (eventType) => !eventType || eventType === 'click';

// 1.9 Plan D, Content Task 17: a month change paints once with the slide
// (calendar.js reads ctx.contentCalSlide), then the flag is spent so no later
// paint slides again. The direction is the pressed control's data-dir.
function _slidePaint(ctx, target) {
  const dir = target && target.dataset ? target.dataset.dir : null;
  ctx.contentCalSlide = dir === 'prev' || dir === 'next' ? dir : null;
  try { rerender(ctx); } finally { ctx.contentCalSlide = null; }
}
const _ids = (target) => String((target && target.dataset && target.dataset.ids) || '')
  .split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);

// ── the filter field: helpers (Task 4) ─────────────────────────────────────

const _data = (target, key) => {
  if (!target) return null;
  if (target.dataset && target.dataset[key] != null) return String(target.dataset[key]);
  const v = typeof target.getAttribute === 'function' ? target.getAttribute(`data-${key}`) : null;
  return v == null ? null : String(v);
};

function fieldViewsOf(ctx) {
  return contentFieldOpts(_fs(ctx), ctx.contentUniverse, ctx);
}

function _focusField() {
  _moveFocus(`#${CONTENT_FIELD_ID}-input`);
}

// CONTENT-LL item 5: after a saved view is deleted, focus goes to the saved
// views control, never into the text field (where ⌘Z would undo typing, not
// the delete): the More menu's opener while one is drawn, else the first
// control of the "Saved views" group (a view, or Save view), else the field.
function _focusViewsControl() {
  if (typeof document === 'undefined' || !document || typeof document.querySelector !== 'function') return;
  const sel = ['[data-action="content-view-more"]', '.kit-filter__views button']
    .find((q) => document.querySelector(q));
  if (sel) _moveFocus(sel);
  else _focusField();
}

// A token change: the store changes, the page renders, the field keeps focus.
// A set the person typed leaves the saved view it came from (activeView is
// worked out from the tokens and the scope, so it follows by itself).
// A Caption token reaches past the 400 cap (Task 5, P9): once the filter
// change has settled, the universe is paged for it (search-all.js); a new
// token change aborts the earlier read.
function _fieldChange(ctx, fs) {
  ctx.contentViewMenu = false;
  ctx.contentGridLimit = GRID_PAGE;
  const p = _applyFilterChange(ctx, fs);
  _focusField();
  const artist = ctx.activeArtistId;
  const s = startCaptionSearch(ctx, {
    after: p,
    onDone: () => {
      if (ctx.activeArtistId !== artist) return;
      _publishPopover(ctx);
      rerender(ctx);
    },
  });
  return Promise.all([p, s]).then(() => {
    if (ctx.contentSearchReach && ctx.activeArtistId === artist) _ensurePerf(ctx).catch(() => {});
  });
}

const _kids = (el) => (el ? [...el.children] : []);
const _has = (el, cls) => !!(el && el.classList && el.classList.contains(cls));

// Patch the field IN PLACE after a keystroke (the kit's contract, as the kit
// page's filter-demo.js does): the input and the count stay the same nodes;
// the tokens, Clear and the list are swapped for fresh ones.
function _paintField(target, ctx) {
  const root = target && typeof target.closest === 'function' ? target.closest('.kit-filter') : null;
  if (!root) { rerender(ctx); return; }
  const doc = root.ownerDocument;
  const oldList = root.querySelector('[role="listbox"]');
  const held = !!(oldList && !oldList.hasAttribute('hidden'));
  const opts = { ...contentFieldOpts(_fs(ctx), ctx.contentUniverse, ctx), listHeld: held };
  const [fresh] = nodesFromMarkup(filterField(opts), doc);
  if (!fresh) return;
  const box = root.querySelector('.kit-filter__box');
  const field = root.querySelector('.kit-filter__field');
  const input = doc.getElementById(`${CONTENT_FIELD_ID}-input`);
  const freshField = fresh.querySelector('.kit-filter__field');
  if (!box || !field || !input || !freshField) { rerender(ctx); return; }
  let end = field.querySelector('.kit-filter__end');
  const freshEnd = freshField.querySelector('.kit-filter__end');
  if (!end && freshEnd) field.appendChild(freshEnd);
  else if (end) {
    const count = end.querySelector('.kit-filter__count');
    for (const c of _kids(end)) if (c !== count) end.removeChild(c);
    if (count) updateFilterCount(count, opts.resultCount, opts.resultNoun);
    for (const c of _kids(freshEnd)) if (!_has(c, 'kit-filter__count')) end.appendChild(c);
  }
  const freshList = fresh.querySelector('[role="listbox"]');
  if (oldList) box.removeChild(oldList);
  if (freshList) box.appendChild(freshList);
  syncFilterField(input);
}

// Rename from the name row: the typed name (trimmed) through the store; a
// refusal is the store's own words under the field and the row stays.
function _renameFromRow(target, ctx) {
  const id = _data(target, 'view') || (ctx.contentViewNaming && ctx.contentViewNaming.id);
  const doc = (target && target.ownerDocument) || (typeof document !== 'undefined' ? document : null);
  const input = doc && doc.getElementById ? doc.getElementById('content-view-name') : null;
  const name = input ? String(input.value || '') : String((ctx.contentViewNaming && ctx.contentViewNaming.name) || '');
  if (!id) return { quiet: true };
  const cur = ctx.contentViewNaming;
  if (cur && cur.suggested != null && name.trim() === String(cur.suggested).trim()) {
    ctx.contentViewNaming = null;
    ctx.contentViewError = null;
    rerender(ctx);
    return { quiet: true };
  }
  const got = renameContentView(ctx, id, name);
  if (!got || !got.ok) {
    ctx.contentViewNaming = { ...(cur || { id }), name };
    ctx.contentViewError = (got && got.text) || 'Could not save this view. Nothing changed.';
    rerender(ctx);
    return { ok: false };
  }
  ctx.contentViewNaming = null;
  ctx.contentViewError = null;
  rerender(ctx);
  return { ok: true };
}

// The name row's keys: Enter keeps the typed name, Esc keeps the suggested one.
function _nameRowKey(event) {
  const t = event.target;
  if (!t || t.id !== 'content-view-name' || !_stateRef) return false;
  if (event.key === 'Enter') {
    event.preventDefault();
    const btn = document.querySelector('[data-action="content-view-rename"]');
    if (btn && !btn.disabled) btn.click();
    return true;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    _stateRef.contentViewNaming = null;
    _stateRef.contentViewError = null;
    rerender(_stateRef);
    _focusField();
    return true;
  }
  return false;
}

// ── stage-2 grouping writes (with Undo) ─────────────────────────────────────

// 1.9 F6: the old one-slot undo moved onto the shared undo stack. An
// entry is valid while the same artist is active and no grouping write
// without an undo (an ungroup) has happened since: the one slot was cleared
// by such a write, and undoing an older merge across it would act on rows
// the ungroup already changed.
let _regroupEpoch = 0;

async function _regroup(ctx, run, opts) {
  const { done, undoIds, verb = 'change the grouping', undoFrom = null } = opts;
  const artist = ctx.activeArtistId;
  if (!artist || !canRegroup(ctx)) return false;
  const r = await run(artist);
  if (ctx.activeArtistId !== artist) return false;
  if (!r.ok) {
    // w2a1i (2026-09-25, §5.3 States): "Couldn't merge — nothing changed ·
    // Retry" — the verb names the write that failed, and Retry runs it again.
    showToast('error', `Couldn’t ${verb} — nothing changed.`, {
      action: { label: 'Retry', onClick: () => { _regroup(ctx, run, opts).catch(() => {}); } },
    });
    return false;
  }
  // Task 9: a write whose undo is built from its own answer (the ungroup's
  // stamp). It still ends every older Content entry (_regroupEpoch), then
  // pushes its own. No entry when the answer cannot be put back exactly.
  const fromAnswer = typeof undoFrom === 'function' ? undoFrom(r, artist) : null;
  if (fromAnswer) {
    _regroupEpoch += 1;
    const epoch = _regroupEpoch;
    const id = pushUndo({
      label: fromAnswer.label,
      ttlMs: 10000,
      valid: () => ctx.activeArtistId === artist && _regroupEpoch === epoch,
      undo: _whenIdle(fromAnswer.undo),
    });
    undoToast(fromAnswer.label, id);
  } else if (undoIds && undoIds.length) {
    const epoch = _regroupEpoch;
    const ids = undoIds.slice();
    const id = pushUndo({
      label: done,
      ttlMs: 10000,
      valid: () => ctx.activeArtistId === artist && _regroupEpoch === epoch,
      undo: _whenIdle(() => _undoGroupingFor(ctx, artist, ids)),
    });
    undoToast(done, id);
  } else {
    _regroupEpoch += 1;
    showToast('success', done);
  }
  ctx.contentReload = true;
  ctx.contentSuggest = null;
  ctx.contentReview = null;
  ctx.contentPerf = null;
  ctx.contentPage = null;
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  return true;
}

// C10 ride (concern 3): while a group or ungroup from the bar or G waits for
// its answer, a Content undo makes no call. The stack meets the entry first,
// so the refusal is said once (the stack's one place for refusal words) and
// the entry is spent, as every refused undo is.
const BUSY_REFUSAL = 'A grouping change is still being saved, so nothing was undone.';
function _whenIdle(undo) {
  return () => (selectBusy() ? { ok: false, reason: BUSY_REFUSAL } : undo());
}

// Every grouping write and undo re-reads the list through the central load:
// the grid never shows a row the database did not answer.
function _reload(ctx) {
  ctx.contentReload = true;
  ctx.contentSuggest = null;
  ctx.contentReview = null;
  ctx.contentPerf = null;
  ctx.contentPage = null;
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}

// Task 9 (note 51, via Task 8): the ungroup's undo. Its entry is pushed only
// when the ungroup's answer set aside EVERY named upload and carries the stamp
// it wrote (review C6 m-1: a partial ungroup can never be put back). The undo
// calls post-groups:restore with exactly those ids and that stamp, for the
// artist it was made for: after an artist switch the stack finds the entry no
// longer valid and drops it unrun (core/undo-stack.js says so, once); the check
// here is a second guard and never reaches the channel. A refusal comes back
// as the channel's own sentence for the stack to say once; the entry is spent
// either way, and the list is re-read either way.
function _ungroupUndoFrom(ctx, ids) {
  return (r, artist) => {
    const a = r && r.result;
    if (!a || a.ok !== true || a.undone !== ids.length || typeof a.undoneAt !== 'string' || !a.undoneAt) return null;
    const stamp = a.undoneAt;
    const keep = ids.slice();
    return {
      label: `Ungrouped ${keep.length} uploads.`,
      undo: async () => {
        if (ctx.activeArtistId !== artist) return { ok: false, reason: 'That ungroup was for another artist. Nothing changed.' };
        const res = await restoreGrouping(artist, keep, stamp);
        if (ctx.activeArtistId === artist) _reload(ctx);
        if (!res || res.ok !== true) return { ok: false, reason: (res && res.error) || null };
        showToast('info', 'Grouping put back.');
        return true;
      },
    };
  };
}

// The ungroup the post page's More menu runs (content-ungroup), shared with G
// on one selected manual group (C10 ride): the same call and the same Undo
// entry (_ungroupUndoFrom: pushed only when every named upload was set aside
// and the answer carries its stamp).
//
// CONTENT-LL item 1: the entry lives its normal life (the stack's own time
// limit and the same artist); clearing the selection or the toast going away
// never touches it. When the rows read say post-groups:restore could not put
// back exactly what this ungroup sets aside (an upload that is not under the
// one group made by hand, or a row not read), the ungroup asks first with the
// app's confirm dialog and pushes no Undo entry; Cancel changes nothing.
const UNGROUP_ASK = 'This ungroup can’t be undone. The uploads go back to being separate posts.';
async function _askUngroup(ctx, ids) {
  // A reader Mac (or no artist) writes nothing and is asked nothing.
  if (!ctx || !ctx.activeArtistId || !canRegroup(ctx)) return null;
  const artist = ctx && ctx.activeArtistId;
  const vm = ctx && ctx.contentUniverse;
  const posts = vm && vm.accountId === artist && Array.isArray(vm.posts) ? vm.posts : [];
  if (ungroupRestorable(posts, ids)) return 'undo';
  if (_fs(ctx).menu) { ctx.contentFilters = setMenu(_fs(ctx), null); rerender(ctx); }
  const go = await confirmModal({ message: UNGROUP_ASK, confirmLabel: 'Ungroup', cancelLabel: 'Cancel' });
  return go === true && ctx.activeArtistId === artist ? 'plain' : null;
}

function _ungroupAs(ctx, ids, how) {
  ctx.contentFilters = setMenu(_fs(ctx), null);
  return _regroup(ctx, (a) => undoGrouping(a, ids), {
    done: 'This grouping is undone.', undoIds: [], verb: 'undo the grouping',
    undoFrom: how === 'undo' ? _ungroupUndoFrom(ctx, ids) : null,
  });
}

async function _ungroup(ctx, ids) {
  const how = await _askUngroup(ctx, ids);
  if (!how) return false;
  return _ungroupAs(ctx, ids, how);
}

function _onContentPage() {
  return typeof document !== 'undefined' && !!document && typeof document.getElementById === 'function'
    && !!document.getElementById('content-page');
}

// The bar's action keeps focus across the redraws that draw it working and
// idle again (it is the same control; only its state changed).
function _redrawBar(ctx) {
  if (!_onContentPage()) return;
  const had = document.activeElement && typeof document.activeElement.closest === 'function'
    && document.activeElement.closest('[data-select-bar] [data-select-act]');
  rerender(ctx);
  if (had) {
    const act = document.querySelector('[data-select-bar] [data-select-act]');
    if (act && typeof act.focus === 'function') act.focus();
  }
}

// C10 ride (concern 3): one write at a time from the bar or G. While it waits
// the bar's action says it is working and G, the bar's actions and ⌘Z make
// no second call. The selection is spent once the write is answered; a
// refused write keeps it.
async function _selectionWrite(ctx, kind, run) {
  if (selectBusy()) return false;
  setSelectBusy(kind);
  _redrawBar(ctx);
  let ok = false;
  try {
    ok = await run();
  } finally {
    setSelectBusy(null);
  }
  if (ok) ctx.contentSelected = new Set();
  _redrawBar(ctx);
  return ok;
}

// C11 fix wave (review C-1): a merge or a split writes over an upload's
// override row in place, and no renderer call can bring the old row back (a
// manual group's id, source and reason, or a split). So before the write the
// screen works out whether any named upload already sits under a live
// override made by hand, from the rows it read (the list, and the suggestion
// reads, which answer only uploads with no override). When one does, or when
// an upload is known to neither read, the write pushes NO Undo entry and its
// toast says nothing about undoing. -> the ids for an Undo entry, or [].
function _undoIdsFor(ctx, artist, ids) {
  const vm = ctx && ctx.contentUniverse;
  const posts = vm && vm.accountId === artist && Array.isArray(vm.posts) ? vm.posts : [];
  const free = new Set();
  const reads = [
    ctx && ctx.contentReview && ctx.contentReview.accountId === artist ? ctx.contentReview.suggestions : null,
    ctx && ctx.contentSuggest && ctx.contentSuggest.accountId === artist ? ctx.contentSuggest.groups : null,
  ];
  for (const list of reads) {
    for (const sg of Array.isArray(list) ? list : []) {
      for (const id of (sg && Array.isArray(sg.postIds) ? sg.postIds : [])) free.add(Number(id));
      for (const m of (sg && Array.isArray(sg.members) ? sg.members : [])) if (m && m.postId != null) free.add(Number(m.postId));
    }
  }
  return handMadeIn(posts, ids, free) ? [] : ids.slice();
}

// CONTENT-WB M-10: Group with…, the review's Merge and "Not the same" write
// over an override made by hand (its group id, source and reason are gone,
// and no Undo can bring them back). When an upload they name is known to sit
// under one, they ask first with the app's confirm dialog; Cancel changes
// nothing. -> true to go on.
const HAND_MADE_ASK = 'This replaces the grouping you made by hand.';
async function _askOverHand(ctx, ids) {
  const artist = ctx && ctx.activeArtistId;
  const vm = ctx && ctx.contentUniverse;
  const posts = vm && vm.accountId === artist && Array.isArray(vm.posts) ? vm.posts : [];
  const want = new Set(ids.map(Number));
  if (!posts.some((p) => p && want.has(Number(p.postId)) && p.groupId)) return true;
  const go = await confirmModal({ message: HAND_MADE_ASK, confirmLabel: 'Replace it', cancelLabel: 'Cancel' });
  return go === true && ctx.activeArtistId === artist;
}

function _selectionNow(ctx) {
  if (!ctx || !canRegroup(ctx) || !ctx.activeArtistId) return null;
  const vm = ctx.contentUniverse;
  if (!vm || vm.accountId !== ctx.activeArtistId) return null;
  // CONTENT-LL item 2: the drawn cards only, the same set the bar counts.
  return selectionPlan(shownGroups(_fs(ctx), vm, ctx), selectedSet(ctx));
}

// Task 9: G (or the bar's Group button) groups the selected posts: every
// upload they hold, merged by hand (source manual), with the same Undo as
// Group with… C11 (review C-1): when any selected upload is already grouped
// or split by hand, nothing is written and G says why, once.
const HAND_MADE_REFUSAL = 'One of these is already grouped or split by hand. Ungroup it first.';
// CONTENT-WB M-9: a split has no Ungroup; the refusal says what is true.
const HAND_SPLIT_REFUSAL = 'One of these was split by hand, so they can’t be grouped here.';
async function _groupSelected(ctx) {
  if (selectBusy()) return false;
  const plan = _selectionNow(ctx);
  const mode = selectionMode(plan);
  if (mode === 'blocked') { showToast('info', plan.handSplit ? HAND_SPLIT_REFUSAL : HAND_MADE_REFUSAL); return false; }
  if (mode !== 'group') return false;
  const ids = plan.postIds;
  const artist = ctx.activeArtistId;
  if (_undoIdsFor(ctx, artist, ids).length !== ids.length) { showToast('info', HAND_MADE_REFUSAL); return false; }
  return _selectionWrite(ctx, 'group', () => _regroup(ctx, (a) => mergeUploads(a, ids, { source: 'manual' }), { done: `Grouped ${ids.length} uploads into one post.`, undoIds: ids, verb: 'group' }));
}

// C10 ride (concern 1): G (or the bar's Ungroup button) on exactly one
// selected manual group runs the post page's ungroup over its uploads.
async function _ungroupSelected(ctx) {
  if (selectBusy()) return false;
  const plan = _selectionNow(ctx);
  if (selectionMode(plan) !== 'ungroup') return false;
  const ids = plan.postIds;
  // CONTENT-LL item 1: asked (when it must be) before the write is marked busy.
  const how = await _askUngroup(ctx, ids);
  if (!how || selectBusy()) return false;
  return _selectionWrite(ctx, 'ungroup', () => _ungroupAs(ctx, ids, how));
}

function _focusCard(id) {
  if (typeof document === 'undefined' || id == null) return;
  const el = document.querySelector(`#content-cards .ctnt-card[data-row][data-i="${Number(id)}"]`);
  if (el && typeof el.focus === 'function') el.focus();
}

function _toggleSelect(ctx, id) {
  if (selectBusy() || !canRegroup(ctx) || !Number.isInteger(id) || id <= 0) return;
  ctx.contentSelected = toggled(selectedSet(ctx), id);
  rerender(ctx);
  _focusCard(id);
}

function _clearSelect(ctx) {
  ctx.contentSelected = new Set();
  rerender(ctx);
}

// An entry's undo: the old one-slot undo's body. A failure resolves false and the
// stack reports it ("Couldn’t undo — nothing changed.").
async function _undoGroupingFor(ctx, artist, ids) {
  const r = await undoGrouping(artist, ids);
  if (!r.ok) return false;
  showToast('info', 'Grouping undone.');
  ctx.contentReload = true;
  ctx.contentSuggest = null;
  ctx.contentReview = null;
  ctx.contentPerf = null;
  ctx.contentPage = null;
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  return true;
}

// ── the global action map ───────────────────────────────────────────────────

// ── Task 13: the post page's undo paths (link, pin) ─────────────────────────

// The link's undo: sets aside exactly the links one press made. A refusal
// never says "undone" and, when some links were set aside before one failed,
// never says "nothing changed" either: the page is re-read and shows what is
// linked now.
//
// CONTENT-WB C-1: `made` holds each link as the press left it ({ id, postId,
// matchType, marker, linkedAt }, read back right after the write). At undo
// time the links are read again; when one is no longer live, or was changed
// since (a scan re-linked it, the release page set it aside), the undo
// refuses in one line and changes nothing.
const _sameLink = (a, b) => a && b && String(a.id) === String(b.id) && a.postId === b.postId
  && a.matchType === b.matchType && a.marker === b.marker && a.linkedAt === b.linkedAt;
async function _unlinkUndo(ctx, artist, releaseId, made) {
  if (ctx.activeArtistId !== artist) return { ok: false, reason: 'That link was for another artist. Nothing changed.' };
  const now = await liveLinksFor(artist, releaseId, made.map((l) => l.postId));
  if (!now.ok) return { ok: false, reason: 'Couldn’t check the link. Nothing changed.' };
  if (!made.every((m) => now.links.some((l) => _sameLink(l, m)))) {
    return { ok: false, reason: 'That link changed since. Nothing changed.' };
  }
  const links = made.map((l) => l.id);
  const u = await unlinkRelease(artist, links);
  if (ctx.activeArtistId === artist) _ensurePage(ctx, { force: true }).catch(() => {});
  if (!u || u.ok !== true) {
    return {
      ok: false,
      reason: links.length > 1
        ? 'Couldn’t undo the whole link. The post page shows what is linked now.'
        : 'Couldn’t undo the link. It is still in place.',
    };
  }
  showToast('info', 'Link undone.');
  return true;
}

function _pinUndo(ctx, artist, label, undo) {
  const id = pushUndo({ label, ttlMs: 10000, valid: () => ctx.activeArtistId === artist, undo });
  undoToast(label, id);
}

// Undo of a pin: removes that pin only.
function _unpin(ctx, m, artist, pinId) {
  const ok = m.removePin(pinId);
  if (ctx.activeArtistId === artist) rerender(ctx);
  if (!ok) return { ok: false, reason: 'That pin is already gone. Nothing changed.' };
  showToast('info', 'Removed from Today.');
  return true;
}

// Undo of an unpin: the same pin back (its label, screen, place and pinned
// time; the store gives it a new id, which nothing outside the store keeps).
// Refused when the post is pinned again already, or when Today is full (the
// store would drop an older pin to make room: never exact).
const PIN_ROOM = 200; // pins-adapter MAX_PINS, per target
function _repin(ctx, m, artist, had) {
  if (pinnedPost(artist, had.ref)) return { ok: false, reason: 'This post is pinned again already. Nothing changed.' };
  if (typeof m.listPins === 'function') {
    const today = m.listPins().filter((p) => p && p.target == null).length;
    if (today >= PIN_ROOM) return { ok: false, reason: 'Today has no room for this pin. Nothing changed.' };
  }
  const r = m.addPin({ accountId: had.accountId, kind: had.kind, ref: had.ref, label: had.label, route: had.route, section: had.section }, { now: had.pinnedAt });
  if (ctx.activeArtistId === artist) rerender(ctx);
  if (!r || !r.created) return { ok: false, reason: 'Couldn’t pin it again. Nothing changed.' };
  showToast('info', 'Pinned to Today again.');
  return true;
}

export const actions = {
  ...postsActions,
  ...postDetailActions,
  // 154-1: collection has moved to the scraper app. The Post pill's refresh
  // button is retired with the pill, and the refusal stays at the handler.
  'content-post-refresh': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!automatedScrapingEnabledFrom(ctx)) return;
    const postId = Number(target && target.dataset ? target.dataset.postId : NaN);
    if (!Number.isInteger(postId) || postId <= 0 || !ctx.activeArtistId) return;
    const result = await refreshPostMetrics(ctx.activeArtistId, postId);
    if (result.ok && result.skipped) showToast('info', result.hint || 'This platform refreshes during a full collect.');
    else if (result.ok) showToast('success', 'Post metrics refreshed.');
    else showToast('error', result.error || 'Couldn’t refresh this post. Check this Mac is online, then try again.');
  },
  'comment-open-thread': (target, ctx) => openPostInContent(target, ctx),
  // The retired Post pill's own controls (post-extras.js, unrouted since
  // 2026-09-25 w2a1 like Comments before it): kept so the module stays one
  // line from coming back, exactly as the Comments pane was kept.
  'content-post-pin': (target, ctx, eventType) => {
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
    const vm = ctx.contentPostDetailPage;
    if (!vm || vm.id !== postId) return; // the open post must match the pin target
    const candidate = fromPostDetail(vm);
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
  'content-evidence-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.contentEvidenceOpen = !ctx.contentEvidenceOpen;
    rerender(ctx);
  },
  // The Library/Post section switch is retired (a post opens in the Posts
  // workspace): a stale dispatch is inert.
  'content-section-set': () => {},
};
actions['open-post'] = openPostInContent;
actions['open-post-detail'] = openPostInContent;
registerActions(actions);

// ── the route-scoped actions ────────────────────────────────────────────────

registerRouteActions('content', {
  // The retired Post pill's comment sort (post/view.js, unrouted).
  'post-detail-sort': (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const next = String(target.value);
    if (next !== 'top' && next !== 'newest') return;
    if (ctx.contentPostDetailSort === next) return;
    ctx.contentPostDetailSort = next;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },
  'subbar-select': (target, ctx, eventType) => { if (_click(eventType)) rerender(ctx); },
  // 1.9 Plan D Content Task 1: the page head's kit segmented (was the .xtabs
  // `view` action); same store key, same re-render path.
  'content-view': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const v = target && target.dataset ? target.dataset.value : null;
    if (!CONTENT_VIEWS.includes(v)) return;
    const fs = _fs(ctx);
    if (fs.view === v) return;
    _clearNotes(ctx);
    ctx.contentView = v;
    ctx.contentFilters = setView(fs, v);
    ctx.contentRail = pruneRailDetail(_rail(ctx), ctx.contentFilters, ctx.contentUniverse, passPost, winDef, passTable);
    rerender(ctx);
    _resetPaneScroll('content-page');
    _followUps(ctx);
  },
  // The post page's More menu (post-page.js, the kit menu since Task 13).
  // Opening it watches it as a focus layer (_watchPostMenu): Esc and Tab
  // close it, and ⌘Z does nothing while it is open.
  cmenu: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const id = target && target.dataset ? target.dataset.menu : null;
    if (id !== 'page') return;
    const fs = _fs(ctx);
    const opening = fs.menu !== id;
    ctx.contentFilters = setMenu(fs, opening ? id : null);
    if (opening) _watchPostMenu(ctx);
    rerender(ctx);
    _moveFocus(opening ? `#${POST_MENU_ID} [role="menuitem"][tabindex="0"]` : `#${POST_MENU_BTN}`);
  },
  persona: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    _applyFilterChange(ctx, { ...setPersona({ ..._fs(ctx), accts: [] }, ctx.contentUniverse, id) });
  },
  acctall: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    _applyFilterChange(ctx, allAccts(_fs(ctx)));
  },
  acct: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const pk = target && target.dataset ? target.dataset.p : null;
    if (!pk) return;
    const fs = _fs(ctx);
    // Picking an account inside a name scope starts from that name's accounts.
    const base = fs.persona !== 'all' && !fs.accts.length
      ? { ...fs, persona: 'all', accts: ((ctx.contentUniverse && ctx.contentUniverse.accounts) || []).filter((k) => (ctx.contentUniverse.personaOf || {})[k] === fs.persona) }
      : fs;
    _applyFilterChange(ctx, toggleAcct(base, pk));
  },
  ptype: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const t = target && target.dataset ? target.dataset.t : null;
    if (t) _applyFilterChange(ctx, toggleType(_fs(ctx), t));
  },
  'ptype-all': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    _applyFilterChange(ctx, clearTypes(_fs(ctx)));
  },
  // ── the K4 filter field (1.9 Plan D Content Task 4) ──
  // Typing changes only the draft and its suggestions: the field is patched
  // in place (the input and the count are the same nodes), never a page
  // render. A pick, a remove, Clear and a view change the store and render.
  'content-filter-input': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return;
    const raw = target && target.value != null ? String(target.value) : '';
    if ((ctx.contentFilterDraft || '') === raw) return;
    ctx.contentFilterDraft = raw;
    _paintField(target, ctx);
  },
  'content-filter-add': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const key = _data(target, 'key');
    const value = _data(target, 'value');
    if (key === 'range') {
      // Dates live in the top bar (ruling 4): the row points there.
      ctx.contentFilterDraft = '';
      rerender(ctx);
      _moveFocus('.scope-bar__tabs [role="tab"][tabindex="0"], .scope-bar__tabs button');
      return;
    }
    if (value == null || value === '') {
      const draft = keyDraft(key);
      if (!draft) return;
      ctx.contentFilterDraft = draft;
      rerender(ctx);
      _focusField();
      return;
    }
    const t = tokenFor(key, value, ctx.contentUniverse);
    if (!t) return;
    const fs = _fs(ctx);
    const one = ['name', 'caption', 'sort', 'show', 'atleast'];
    const rest = tokensFromStore(fs, ctx.contentUniverse).filter((x) => !(one.includes(t.key) && x.key === t.key));
    ctx.contentFilterDraft = '';
    return _fieldChange(ctx, applyTokens(fs, [...rest, t]));
  },
  'content-filter-remove': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const key = _data(target, 'key');
    const value = _data(target, 'value');
    const fs = _fs(ctx);
    const toks = tokensFromStore(fs, ctx.contentUniverse);
    let at = -1;
    toks.forEach((x, i) => { if (x.key === key && (value == null || String(x.value) === String(value))) at = i; });
    if (at < 0) return;
    toks.splice(at, 1);
    return _fieldChange(ctx, applyTokens(fs, toks));
  },
  'content-filter-clear': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentFilterDraft = '';
    return _fieldChange(ctx, { ...applyTokens(_fs(ctx), []), hideMeta: false });
  },
  'content-filter-save-view': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const got = saveContentView(ctx);
    if (!got || !got.ok) {
      ctx.contentViewError = (got && got.text) || 'Could not save this view. Nothing changed.';
      rerender(ctx);
      return;
    }
    ctx.contentViewError = null;
    ctx.contentActiveView = got.view.id;
    ctx.contentViewNaming = { id: got.view.id, name: got.view.name, suggested: got.view.name };
    rerender(ctx);
    _moveFocus('#content-view-name');
  },
  'content-filter-apply-view': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const id = _data(target, 'view');
    if (!id) return;
    const before = _fs(ctx);
    if (!applyContentView(ctx, id)) return;
    const next = ctx.contentFilters;
    ctx.contentFilters = before;
    ctx.contentActiveView = id;
    ctx.contentViewNaming = null;
    ctx.contentViewMenu = false;
    ctx.contentViewError = null;
    ctx.contentFilterDraft = '';
    // The scope may have moved with the view: the window follows it.
    _fieldChange(ctx, syncContentWindow(next, ctx.globalScope));
  },
  'content-view-name': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return;
    if (!ctx.contentViewNaming) return;
    ctx.contentViewNaming = { ...ctx.contentViewNaming, name: target && target.value != null ? String(target.value) : '' };
    const doc = target && target.ownerDocument;
    const btn = doc && doc.querySelector ? doc.querySelector('[data-action="content-view-rename"]') : null;
    if (btn) {
      const blank = !ctx.contentViewNaming.name.trim();
      if (blank) { btn.setAttribute('disabled', ''); btn.setAttribute('aria-disabled', 'true'); } else { btn.removeAttribute('disabled'); btn.removeAttribute('aria-disabled'); }
    }
  },
  'content-view-rename': morphAction(
    { idle: 'Rename', working: 'Saving…', done: 'Saved', failed: 'Rename' },
    (target, ctx) => _renameFromRow(target, ctx),
  ),
  'content-view-more': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentViewMenu = !ctx.contentViewMenu;
    if (ctx.contentViewMenu) _watchViewMenu(ctx);
    rerender(ctx);
    _moveFocus(ctx.contentViewMenu ? '#content-view-more-menu [role="menuitem"]' : '[data-action="content-view-more"]');
  },
  'content-view-rename-open': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const id = _data(target, 'view');
    const v = (fieldViewsOf(ctx).views || []).find((x) => x.id === id);
    if (!v) return;
    ctx.contentViewMenu = false;
    ctx.contentViewError = null;
    ctx.contentViewNaming = { id, name: v.name, suggested: v.name };
    rerender(ctx);
    _moveFocus('#content-view-name');
  },
  'content-view-delete': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const id = _data(target, 'view');
    if (!id) return;
    ctx.contentViewMenu = false;
    // The store toasts a failure itself and pushes its own undo (no second toast).
    const got = deleteContentView(ctx, id);
    if (got && got.ok) {
      if (ctx.contentActiveView === id) ctx.contentActiveView = null;
      if (ctx.contentViewNaming && ctx.contentViewNaming.id === id) ctx.contentViewNaming = null;
    }
    rerender(ctx);
    // Review I-4 / CONTENT-LL item 5: the More button left with the view;
    // focus goes to the saved views control, so ⌘Z undoes the delete.
    _focusViewsControl();
  },
  // The order, seen (S1b): the segmented and the Sort token write fs.order.
  'content-sort': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const o = _data(target, 'value');
    const fs = _fs(ctx);
    if (!o || fs.order === o) return;
    const next = setOrder(fs, o);
    if (next === fs) return;
    ctx.contentFilters = next;
    ctx.contentGridLimit = GRID_PAGE;
    rerender(ctx);
    _followUps(ctx);
  },
  reset: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    _applyFilterChange(ctx, resetFilters(_fs(ctx)));
  },
  'content-retry': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentReload = true;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  // ── the Posts workspace ──
  // A dot of the Best vs usual strip (B6 #34) opens its post like its card.
  'content-strip-pick': (target, ctx, eventType) => _pickPost(_num(target, 'post'), ctx, eventType),
  pick: (target, ctx, eventType) => _pickPost(_num(target, 'i'), ctx, eventType),
  // Peek's foot (Task 7): Open post closes Peek and opens the post page.
  [PEEK_OPEN_ACTION]: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const id = _num(target, 'post');
    if (id == null) return;
    closePostPeek();
    _pickPost(id, ctx, eventType);
  },
  'content-pm-back': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    _backToGrid(ctx);
  },
  // 2026-09-27 owner: one grid→post model — the rail is never hidden by
  // width; only this toggle hides it, and the choice sticks (persisted).
  'content-pm-rail-toggle': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentPostRailHidden = !ctx.contentPostRailHidden;
    rerender(ctx);
  },
  'content-pp-metric': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentPpMetric = { key: String(target.dataset.key || ''), value: String(target.dataset.m || '') };
    _publishPopover(ctx);
    rerender(ctx);
  },
  'content-pp-range': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentPpRange = { key: String(target.dataset.key || ''), value: String(target.dataset.r || '') };
    rerender(ctx);
  },
  'content-pp-upload': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentPpUpload = { key: String(target.dataset.key || ''), value: String(target.dataset.id || '') };
    _publishPopover(ctx);
    rerender(ctx);
  },
  'content-pp-allcaps': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const key = String(target.dataset.key || '');
    const on = !!(ctx.contentPpAllCaps && ctx.contentPpAllCaps.key === key && ctx.contentPpAllCaps.value === true);
    ctx.contentPpAllCaps = { key, value: !on };
    _publishPopover(ctx);
    rerender(ctx);
  },
  'content-grid-more': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentGridLimit = (Number(ctx.contentGridLimit) || GRID_PAGE) + GRID_PAGE;
    rerender(ctx);
    _ensurePerf(ctx).catch(() => {});
  },
  'content-loadmore': async (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    if (ctx.contentLoadingMore) return;
    const vm = ctx.contentUniverse;
    if (!vm || !vm.ok || vm.complete) return;
    const artist = ctx.activeArtistId;
    ctx.contentLoadingMore = true;
    rerender(ctx);
    const next = await loadMorePosts(vm);
    if (ctx.activeArtistId !== artist) return;
    // C3 review M-3: a caption search (or another read) replaced the universe
    // while this page was in flight: its answer is dropped, and the busy state
    // belongs to whoever owns the newer read.
    if (ctx.contentUniverse !== vm) return;
    ctx.contentUniverse = next;
    ctx.contentLoadLimit = next.posts.length;
    ctx.contentLoadingMore = false;
    // A caption search line follows the read (Task 5): it counts what is read now.
    if (ctx.contentSearchReach && _fs(ctx).q && String(_fs(ctx).q).trim()) ctx.contentSearchReach = reachOf(next);
    _publishPopover(ctx, next);
    rerender(ctx);
    _ensurePerf(ctx).catch(() => {});
  },
  'content-cov-toggle': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentCovOpen = !ctx.contentCovOpen;
    rerender(ctx);
    if (ctx.contentCovOpen) _ensureCoverage(ctx).catch(() => {});
  },
  'content-cov-retry': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentCoverage = null;
    rerender(ctx);
    _ensureCoverage(ctx).catch(() => {});
  },
  // 1.9 D Content Task 11: the review region (removed posts and possible
  // duplicates). Opening it reads the removed list once per artist.
  'content-review-open': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentReviewOpen = !ctx.contentReviewOpen;
    rerender(ctx);
    const rv = ctx.contentReview;
    if (ctx.contentReviewOpen && rv && rv.status === 'ready' && rv.removed > 0) return _ensureRemoved(ctx).catch(() => {});
    return undefined;
  },
  'content-review-retry': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentReviewRemoved = null;
    return _ensureRemoved(ctx).catch(() => {});
  },
  'content-review-more': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    return _ensureRemoved(ctx, { more: true }).catch(() => {});
  },
  'content-merge': async (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const ids = _ids(target);
    if (ids.length < 2) return;
    if (!(await _askOverHand(ctx, ids))) return;
    // The review region's own read carries the rules version when the
    // screen's suggestion read has not arrived (Task 11).
    const sg = (ctx.contentSuggest && ctx.contentSuggest.rulesVersion != null) ? ctx.contentSuggest : (ctx.contentReview || {});
    const reason = target && target.dataset ? target.dataset.reason : null;
    // C11 (review C-1): no Undo when an upload is already grouped or split by hand.
    const undoIds = _undoIdsFor(ctx, ctx.activeArtistId, ids);
    return _regroup(ctx, (a) => mergeUploads(a, ids, { reason, rulesVersion: sg.rulesVersion }), { done: `Merged ${ids.length} uploads into one post.`, undoIds, verb: 'merge' });
  },
  'content-notsame': async (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const ids = _ids(target);
    if (ids.length < 2) return;
    if (!(await _askOverHand(ctx, ids))) return;
    return _regroup(ctx, async (a) => {
      for (const id of ids) {
        const r = await splitUpload(a, id);
        if (!r.ok) return r;
      }
      return { ok: true };
    }, { done: 'Kept these uploads apart.', undoIds: _undoIdsFor(ctx, ctx.activeArtistId, ids), verb: 'keep these apart' });
  },
  'content-split': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const id = _num(target, 'id');
    if (id == null) return;
    ctx.contentFilters = setMenu(_fs(ctx), null);
    // C11 (review C-1): a split of an upload in a manual group writes over its
    // row; its Undo could only set the upload aside, so none is offered.
    return _regroup(ctx, (a) => splitUpload(a, id), { done: 'Split the upload off into its own post.', undoIds: _undoIdsFor(ctx, ctx.activeArtistId, [id]), verb: 'split' });
  },
  // Ruling R106 (an ungroup pushes no undo entry: no channel could un-mark the
  // rows) is answered by Task 8: post-groups:restore puts back exactly the rows
  // one ungroup set aside. Task 9: the entry is pushed only when the answer set
  // aside every named upload and carries its stamp (_ungroupUndoFrom); a partial
  // ungroup keeps the old plain toast and offers nothing. Either way it makes
  // older Content entries invalid (_regroupEpoch).
  'content-ungroup': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const ids = [...new Set(_ids(target))];
    if (!ids.length) return;
    return _ungroup(ctx, ids);
  },
  // Task 9: select a post (the card's toggle), group the selection, clear it.
  'content-select': (target, ctx, eventType) => {
    if (!_click(eventType) || !canRegroup(ctx)) return;
    _toggleSelect(ctx, _num(target, 'i'));
  },
  'content-group-selected': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    return _groupSelected(ctx);
  },
  'content-ungroup-selected': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    return _ungroupSelected(ctx);
  },
  'content-select-clear': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    _clearSelect(ctx);
  },
  'content-cap-more': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const k = target && target.dataset ? target.dataset.key : null;
    ctx.contentCapOpen = ctx.contentCapOpen === k ? null : k;
    rerender(ctx);
  },
  'content-cm-more': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const k = target && target.dataset ? target.dataset.key : '';
    ctx.contentCmMore = k || null;
    rerender(ctx);
  },
  'content-preview': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentPreview = target && target.dataset ? target.dataset.key : null;
    rerender(ctx);
    _moveFocus('.ctnt-preview__close');
  },
  'content-preview-close': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentPreview = null;
    rerender(ctx);
    _moveFocus('.ctnt-pp__cover');
  },
  // Pin to Today (unit 1.5's pins; the button exists only once the door is found).
  // Task 13: both directions push an Undo (pins are stored only on this Mac,
  // so a reader Mac may pin and undo too). See _pinUndo.
  'content-pin-today': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const m = pinDoor();
    const ref = target && target.dataset ? target.dataset.key : null;
    const artist = ctx.activeArtistId;
    if (!m || !ref || !artist) return;
    const had = pinnedPost(artist, ref);
    if (had) {
      if (!m.removePin(had.id)) { showToast('error', 'Couldn’t remove the pin. Nothing changed.'); return; }
      _pinUndo(ctx, artist, 'Removed from Today.', () => _repin(ctx, m, artist, had));
    } else {
      const vm = ctx.contentUniverse;
      const p = vm && vm.posts ? vm.posts.find((x) => String(x.postId) === String(ref)) : null;
      const r = m.addPin({ accountId: artist, kind: 'post', ref: String(ref), label: p ? titleOf(p.caption) : 'This post', route: 'content', section: null });
      if (!r) { showToast('error', 'Couldn’t pin. Nothing changed.'); return; }
      if (r.created) _pinUndo(ctx, artist, 'Pinned to Today. Pins stay on this Mac.', () => _unpin(ctx, m, artist, r.pin.id));
      else showToast('info', 'Already pinned to Today.');
    }
    rerender(ctx);
  },
  // Group with… (stage 2): the picker opens under the post header.
  'content-groupwith-open': (target, ctx, eventType) => {
    if (!_click(eventType) || !canRegroup(ctx)) return;
    ctx.contentGroupWith = target && target.dataset ? target.dataset.key : null;
    ctx.contentFilters = setMenu(_fs(ctx), null);
    rerender(ctx);
    _moveFocus('.ctnt-gw__row, .ctnt-gw .ctnt-btn');
  },
  'content-groupwith-close': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentGroupWith = null;
    rerender(ctx);
    _moveFocus('#content-pagebtn');
  },
  'content-groupwith': async (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const ids = _ids(target);
    if (ids.length < 2) return;
    if (!(await _askOverHand(ctx, ids))) return;
    ctx.contentGroupWith = null;
    // C11 (review C-1): no Undo when an upload is already grouped or split by hand.
    const undoIds = _undoIdsFor(ctx, ctx.activeArtistId, ids);
    return _regroup(ctx, (a) => mergeUploads(a, ids, { source: 'manual' }), { done: `Grouped ${ids.length} uploads into one post.`, undoIds, verb: 'group' });
  },
  // A release the post names: link it (post_release_links, with Undo) or say
  // it is not related (kept on this Mac).
  'content-rel-link': async (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const ids = _ids(target);
    const rid = target && target.dataset ? target.dataset.releaseId : null;
    const title = target && target.dataset ? target.dataset.title : '';
    const artist = ctx.activeArtistId;
    if (!ids.length || !rid || !artist || !canLinkRelease(ctx)) return;
    // CONTENT-WB C-1: the link write is an upsert that answers an existing
    // link's id, so the links live before the write are read first. An upload
    // already linked live to this release is never written again (its match
    // type, marker and time stay); all of them linked: nothing to do. When
    // that read fails nothing can say which links are new: the link is made
    // and no Undo is offered.
    const before = await liveLinksFor(artist, rid, ids);
    if (ctx.activeArtistId !== artist) return;
    const liveIds = new Set(before.links.map((l) => String(l.id)));
    const livePosts = new Set(before.links.map((l) => l.postId));
    const todo = before.ok ? ids.filter((pid) => !livePosts.has(pid)) : ids;
    if (!todo.length) {
      showToast('info', 'Already linked.');
      _ensurePage(ctx, { force: true }).catch(() => {});
      return;
    }
    const r = await linkUploadsToRelease(artist, todo, rid);
    if (ctx.activeArtistId !== artist) return;
    if (!r.ok) {
      // Take back only links known to be new; without the read, none.
      const back = before.ok ? r.ids.filter((id) => !liveIds.has(String(id))) : [];
      const u = back.length ? await unlinkRelease(artist, back) : { ok: true };
      const clean = u && u.ok === true && back.length === r.ids.length;
      showToast('error', clean
        ? `Couldn’t link. Nothing changed.${r.error ? ` (${r.error})` : ''}`
        : 'Couldn’t link all of them. The post page shows what is linked now.');
      _ensurePage(ctx, { force: true }).catch(() => {});
      return;
    }
    // Task 13: the Undo is on the one stack. It sets aside exactly the links
    // this press made, for this artist, while this Mac may still write owner
    // data. C-1: only links that were not live before, as read back right
    // after the write (the undo checks them again). No prior read, or the
    // read back fails: no entry.
    const fresh = before.ok ? r.ids.filter((id) => !liveIds.has(String(id))) : [];
    const after = fresh.length ? await liveLinksFor(artist, rid, todo) : { ok: false, links: [] };
    if (ctx.activeArtistId !== artist) return;
    // A failed read back has no links: every made link must be found in it.
    const made = fresh.map((id) => after.links.find((l) => String(l.id) === String(id)));
    const label = `Linked this post to “${title}”. It now appears on the release page.`;
    if (made.length && made.every(Boolean)) {
      const id = pushUndo({
        label,
        ttlMs: 10000,
        valid: () => ctx.activeArtistId === artist && canLinkRelease(ctx),
        undo: () => _unlinkUndo(ctx, artist, rid, made),
      });
      undoToast(label, id);
    } else {
      showToast('success', label);
    }
    _ensurePage(ctx, { force: true }).catch(() => {});
  },
  // "Not related" is kept on this Mac (a reader Mac too). Task 13: its Undo
  // removes exactly the answer this press stored, and is pushed only when that
  // gives back the list as it was (content-dismiss-adapter dismissUndoable).
  'content-rel-no': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const key = target && target.dataset ? target.dataset.key : null;
    const rid = target && target.dataset ? target.dataset.releaseId : null;
    const artist = ctx.activeArtistId;
    if (!key || !rid || !artist) return;
    const undoable = dismissUndoable(artist, key, rid);
    if (!dismissRelease(artist, key, rid)) {
      showToast('error', 'Couldn’t save that on this Mac. Nothing changed.');
      return;
    }
    if (undoable) {
      const label = 'Marked not related, on this Mac.';
      const id = pushUndo({
        label,
        ttlMs: 10000,
        valid: () => ctx.activeArtistId === artist,
        undo: () => {
          const u = undismissRelease(artist, key, rid);
          if (ctx.activeArtistId === artist) rerender(ctx);
          if (!u.ok) return { ok: false, reason: u.reason || null };
          showToast('info', 'The suggestion is back.');
          return true;
        },
      });
      undoToast(label, id);
    }
    rerender(ctx);
  },
  'content-page-retry': (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    ctx.contentJumps = null;
    _ensurePage(ctx, { force: true }).catch(() => {});
  },

  // ── Table and Calendar (kept) ──
  lane: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const lane = target && target.dataset ? target.dataset.lane : null;
    if (!lane) return;
    ctx.contentLane = lane;
    rerender(ctx);
  },
  day: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const d = target && target.dataset ? target.dataset.d : null;
    if (!d) return;
    _clearNotes(ctx);
    const out = openRailDay(_rail(ctx), d);
    ctx.contentRail = out.rail;
    rerender(ctx);
    _moveFocus(out.focus);
  },
  railpost: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const i = _num(target, 'i');
    if (i == null) return;
    _clearNotes(ctx);
    const out = openRailPost(_rail(ctx), i);
    ctx.contentRail = out.rail;
    rerender(ctx);
    _moveFocus(out.focus);
  },
  rback: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    _clearNotes(ctx);
    const out = railStepBack(_rail(ctx), _fs(ctx).view);
    if (!out.changed) return;
    ctx.contentRail = out.rail;
    rerender(ctx);
    _moveFocus(out.focus);
  },
  calpg: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    if (_isDisabled(target)) return;
    const to = target && target.dataset ? target.dataset.to : null;
    if (!to) return;
    _clearNotes(ctx);
    ctx.contentCalMonth = to;
    ctx.contentRail = { ..._rail(ctx), level: 1, day: null, post: null };
    _slidePaint(ctx, target);
    _resetPaneScroll('content-calpane');
  },
  jump: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    if (_isDisabled(target)) return;
    const month = target && target.dataset ? target.dataset.month : null;
    if (!month) return;
    _clearNotes(ctx);
    ctx.contentCalMonth = month;
    ctx.contentRail = { ..._rail(ctx), level: 1, day: null, post: null };
    _slidePaint(ctx, target);
    _resetPaneScroll('content-calpane');
  },
  row: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const i = _num(target, 'i');
    if (i == null) return;
    _clearNotes(ctx);
    const out = openTableRow(_rail(ctx), i);
    ctx.contentRail = out.rail;
    rerender(ctx);
    _moveFocus(out.focus);
  },
  page: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    if (_isDisabled(target) || (target.classList && target.classList.contains('on'))) return;
    const p = _num(target, 'p');
    if (p == null || p < 1) return;
    _clearNotes(ctx);
    ctx.contentFilters = { ..._fs(ctx), page: p };
    rerender(ctx);
    _resetPaneScroll('content-tablepane');
  },
  sort: (target, ctx, eventType) => _sortAction(target, ctx, eventType),
  thmetric: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const m = target && target.dataset ? target.dataset.m : null;
    if (!m) return;
    _applyTableChange(ctx, { ..._fs(ctx), thMetric: m, thStep: null });
  },
  thstep: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    const raw = target && target.dataset ? target.dataset.v : '';
    const step = (raw === '' || raw == null) ? null : Number(raw);
    if (step != null && !Number.isFinite(step)) return;
    _applyTableChange(ctx, { ..._fs(ctx), thStep: step });
  },
  metatoggle: (target, ctx, eventType) => {
    if (!_click(eventType)) return;
    _applyTableChange(ctx, { ..._fs(ctx), hideMeta: !_fs(ctx).hideMeta });
  },
});

function _sortAction(target, ctx, eventType) {
  if (!_click(eventType)) return;
  // 1.9 Task 12: the kit table's header buttons carry data-sort-key.
  const k = target && target.dataset ? (target.dataset.sortKey || target.dataset.k) : null;
  if (!k) return;
  const fs = _fs(ctx);
  if (fs.sortK === k) {
    _applyTableChange(ctx, { ...fs, sortDir: fs.sortDir === 'desc' ? 'asc' : 'desc' });
    return;
  }
  const dir = (k === 'post' || k === 'platform' || k === 'type') ? 'asc' : 'desc';
  _applyTableChange(ctx, { ...fs, sortK: k, sortDir: dir });
}

// ── keys ────────────────────────────────────────────────────────────────────
// ⌘F focuses the filter field (never while a sheet is open: the field is
// behind it). In the name row, Enter keeps the typed name and Esc the
// suggested one. Inside the post page's open menu: ↑/↓/Home/End move, Esc
// closes it and returns focus to its button, Tab closes it. Esc also closes
// the cover preview, then steps a Table/Calendar rail back. Enter/Space
// activate the role="button" chips of the Table and Calendar views.
let _keyboardBound = false;
let _stateRef = null;

// Peek (Task 7). Enter on Peek's title or body (not on a control) opens the
// post page, as the foot's Open post does. Space on a focused strip dot opens
// Peek for that upload: the dots are not list rows, so list keys leave them.
function _peekKey(event) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return false;
  const t = event.target;
  if (event.key === 'Enter' && isPeekOpen()) {
    const root = document.getElementById(PEEK_ROOT_ID);
    if (!root || !t || !root.contains(t)) return false;
    if (typeof t.closest === 'function' && t.closest('button, a, input, select, textarea, [role="button"]')) return false;
    const open = root.querySelector(`[data-action="${PEEK_OPEN_ACTION}"]`);
    if (!open) return false;
    event.preventDefault();
    open.click();
    return true;
  }
  if (event.key !== ' ' || isSheetHostOpen()) return false;
  if (!t || !t.classList || !t.classList.contains('ctnt-strip__dot')) return false;
  const id = t.getAttribute('data-peek-id');
  if (!id || !_stateRef) return false;
  event.preventDefault();
  openPeek({ kind: 'post', id, opener: t, ctx: _stateRef });
  return true;
}

// Task 9: X selects the focused card, G groups the selection (two or more
// posts) or ungroups one selected manual group (C10 ride), Esc clears it
// before anything else the page's Escape does. None of them acts while typing (a text field, textarea, select or contenteditable),
// with a modifier held, under an open sheet, Peek or modal layer (or any layer
// above the page), while a menu is open or has focus (C11, review I-1), on the
// post page, outside the Posts view, or on a reader Mac. While the bar's or G's
// write waits, X and G are taken and do nothing (C11, review I-2). With two or
// more posts selected and one already grouped or split by hand, G writes
// nothing and says why (C11, review C-1).
function _selectKey(event) {
  const k = event.key;
  const isG = k === 'g' || k === 'G';
  const isX = k === 'x' || k === 'X';
  if (!isG && !isX && k !== 'Escape') return false;
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  const ctx = _stateRef;
  if (!ctx || !canRegroup(ctx)) return false;
  const t = event.target;
  if (isTextField(t) || isTextField(document.activeElement)) return false;
  if (isSheetHostOpen() || hasModalLayer() || layerAbove(t)) return false;
  if (ctx.contentPostOpen === true || _fs(ctx).view !== 'posts') return false;
  // C11 (review I-1): an open menu has the keys (the saved view's More menu is
  // drawn inline, not a focus layer): nothing here acts on the selection.
  if (ctx.contentViewMenu === true) return false;
  if (t && typeof t.closest === 'function' && t.closest('[role="menu"], .ctnt-filter__more')) return false;
  if (k === 'Escape') {
    if (!selectedSet(ctx).size) return false;
    event.preventDefault();
    _clearSelect(ctx);
    return true;
  }
  if (isX) {
    const row = t && typeof t.closest === 'function' ? t.closest('#content-cards .ctnt-card[data-row]') : null;
    const id = row ? Number(row.getAttribute('data-i')) : NaN;
    if (!Number.isInteger(id) || id <= 0) return false;
    event.preventDefault();
    // C11 (review I-2): while the bar's or G's write waits, the selection it
    // was made from stays as it is.
    if (selectBusy()) return true;
    _toggleSelect(ctx, id);
    return true;
  }
  if (selectBusy()) {
    // The bar's or G's write is still waiting: the key is taken, nothing runs.
    event.preventDefault();
    return true;
  }
  const mode = selectionMode(_selectionNow(ctx));
  if (mode !== 'group' && mode !== 'ungroup' && mode !== 'blocked') return false;
  event.preventDefault();
  (mode === 'ungroup' ? _ungroupSelected(ctx) : _groupSelected(ctx)).catch(() => {});
  return true;
}

// Task 13: the post page's open More menu is a focus layer while it is in
// the page (watchLayer: it joins when drawn and leaves when gone). It is
// modal, so ⌘Z does nothing while it is open (core/undo-stack.js asks
// hasModalLayer). Esc closes it and focus goes back to More; Tab closes it,
// puts focus on More and lets the browser move on from there. The arrow keys
// come from components/xtabs-keys.js (the kit menu). One watch at a time:
// opening the menu again replaces it.
let _unwatchPostMenu = null;
function _closePostMenu(ctx) {
  const fs = _fs(ctx);
  if (fs.menu !== 'page') return false;
  ctx.contentFilters = setMenu(fs, null);
  rerender(ctx);
  return true;
}
function _watchPostMenu(ctx) {
  if (typeof document === 'undefined') return;
  if (_unwatchPostMenu) _unwatchPostMenu();
  _unwatchPostMenu = watchLayer({
    selector: `#${POST_MENU_ID}`,
    opener: `#${POST_MENU_BTN}`,
    modal: true,
    onClose: () => { _closePostMenu(ctx); },
    tab: () => {
      _closePostMenu(ctx);
      const btn = document.getElementById(POST_MENU_BTN);
      if (btn && typeof btn.focus === 'function') btn.focus();
      return false; // the browser's Tab moves on from More
    },
  });
}

// CONTENT-WB I-2/I-3: the saved view's More menu (filters.js, the kit menu)
// is a focus layer while it is in the page, as the post page's menu is. It is
// modal for the undo stack, so ⌘Z does nothing while it is open; it does not
// hold Tab: Tab closes it, puts focus on More and the browser moves on from
// there. Esc closes it and focus goes back to More (the stack's opener). The
// arrow keys come from components/xtabs-keys.js (the kit menu). Review I-4's
// hand-written Esc/Tab handling is gone.
let _unwatchViewMenu = null;
const VIEW_MORE_BTN = '[data-action="content-view-more"]';
function _closeViewMenu(ctx) {
  if (!ctx.contentViewMenu) return false;
  ctx.contentViewMenu = false;
  rerender(ctx);
  return true;
}
function _watchViewMenu(ctx) {
  if (typeof document === 'undefined') return;
  if (_unwatchViewMenu) _unwatchViewMenu();
  _unwatchViewMenu = watchLayer({
    selector: '#content-view-more-menu',
    opener: VIEW_MORE_BTN,
    modal: true,
    onClose: () => { _closeViewMenu(ctx); },
    tab: () => {
      _closeViewMenu(ctx);
      const more = document.querySelector(VIEW_MORE_BTN);
      if (more && typeof more.focus === 'function') more.focus();
      return false; // the browser's Tab moves on from More
    },
  });
}

export function initContentKeyboard() {
  if (_keyboardBound || typeof document === 'undefined' || !document.addEventListener) return false;
  _keyboardBound = true;
  document.addEventListener('keydown', (event) => {
    const page = document.getElementById('content-page');
    if (!page) return;
    if (_peekKey(event)) return;
    if (_selectKey(event)) return;
    if (event.key === 'f' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      if (isSheetHostOpen()) return;
      const input = document.getElementById(`${CONTENT_FIELD_ID}-input`);
      if (input) { event.preventDefault(); input.focus(); if (typeof input.select === 'function') input.select(); }
      return;
    }
    if (_nameRowKey(event)) return;
    // Task 13: Esc goes back one level, and never under another layer (Peek,
    // a sheet, an open menu): that layer keeps its own Escape (ruling R71).
    if (event.key === 'Escape') {
      if (event.defaultPrevented || layerAbove(page)) return;
      const close = document.querySelector('.ctnt-preview__close');
      if (close) { event.preventDefault(); close.click(); return; }
      const pmBack = document.querySelector('.ctnt-pm__head [data-action="content-pm-back"]');
      if (pmBack) { event.preventDefault(); pmBack.click(); return; }
      const back = document.querySelector(RAIL_TOP_FOCUS);
      if (back) { event.preventDefault(); back.click(); }
      return;
    }
    // The post page: ↑/↓ and J/K move through the grid's list.
    if (!event.metaKey && !event.ctrlKey && !event.altKey && document.querySelector('.ctnt-pm')) {
      const t = event.target;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      const inWidget = t && typeof t.closest === 'function' && t.closest('[role="slider"], [role="listbox"], [role="menu"], [data-roving]');
      const k = event.key;
      const dir = (k === 'ArrowDown' || k === 'j' || k === 'J') ? 'next' : ((k === 'ArrowUp' || k === 'k' || k === 'K') ? 'prev' : null);
      if (dir && !typing && !inWidget) {
        const btn = document.querySelector(`.ctnt-pm__head [data-pm-dir="${dir}"]`);
        event.preventDefault();
        if (btn) btn.click();
        return;
      }
    }
    // 1.9 Task 21 fix round: a key list-keys (core/list-keys.js) already took
    // is not fired a second time here.
    if ((event.key === 'Enter' || event.key === ' ') && !event.defaultPrevented) {
      const el = document.activeElement;
      if (el && el.dataset && el.dataset.action && el.getAttribute
        && el.getAttribute('tabindex') === '0' && el.tagName !== 'BUTTON' && page.contains(el)) {
        event.preventDefault();
        el.click();
      }
    }
  });
  return true;
}

// A click outside an open menu (the post page's, or the saved view's More)
// closes it; so does a click on one of the post menu's rows (Task 13).
let _clickAwayBound = false;
export function initContentClickAway(state) {
  if (state) _stateRef = state;
  if (_clickAwayBound || typeof document === 'undefined' || !document.addEventListener) return false;
  _clickAwayBound = true;
  document.addEventListener('click', (event) => {
    const page = document.getElementById('content-page');
    if (!page || !_stateRef) return;
    const fs = _fs(_stateRef);
    const inside = (sel) => !!(event.target && typeof event.target.closest === 'function' && event.target.closest(sel));
    if (_stateRef.contentViewMenu && !inside('.ctnt-filter__more')) {
      _stateRef.contentViewMenu = false;
      rerender(_stateRef);
      return;
    }
    if (inside('.ctnt-mwrap') && !inside(`#${POST_MENU_ID} [role="menuitem"]`)) return;
    if (fs.menu) {
      _stateRef.contentFilters = { ...fs, menu: null };
      rerender(_stateRef);
    }
  });
  return true;
}

export { renderContentView, postGroupsFor };
