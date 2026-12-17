// screens/today/widgets/latest-posts.js — U-25 · Social / pins batch.
//
// PORTED FROM TODAY-REFINED.html:3205-3268 (`WIDGETS['latest-posts']`), with the
// renderers at :4904-4977 (`postsPool`, `postsFor`, `postThumbHTML`, `postTile`,
// `postsHTML`), the B12 budget block at :4911-4916 and the tile CSS at :636-660 /
// :1165-1174.
//
// ── THE TWO DATA GAPS THIS FILE IS BUILT AROUND ────────────────────────────
//
// D-03 (thumbnails, [verified]). `post-visual-assets.loadRecentPostThumbnails`
// HAS NO IPC CHANNEL, so a grid of four tiles cannot fetch its pictures in one
// call. The disposition the port map records is the artifact's own: a tile shows
// one of exactly two things — a release cover borrowed from the same artist's
// catalogue, CLEARLY TAGGED "stand-in art" on its face, or the platform-tinted
// fallback card, which carries words and no picture. There is no third state in
// which an image is present and unlabelled. *"Nothing here is a fake image
// pretending to be the post."*
//
// THE BOARD DATA SEAM, and the lane this file uses instead (D-U22-1, the
// convention U-22 landed and this batch reuses rather than inventing a second
// one). A template's `render(cfg, item)` is SYNCHRONOUS and is handed no
// view-model: `board.js:renderBody` calls it with the instance alone, and the
// board route's `load()` resolves only the page CHROME's VM. Adding a real seam
// means editing the barrel, the router or the board core — none of which is this
// unit's lane.
//
// So the card OWNS its own read, the sanctioned way: it calls an EXISTING
// ADAPTER (`loadPostHistoryVM`, the one place `window.api.v2.postHistory.load`
// is called and shaped) rather than reaching for `window.api` itself. No
// data-shaping lives in this file beyond naming which of the VM's fields is this
// board's `metric` — the view consumes a documented view-model exactly as every
// other screen does. What deviates is WHERE the call is kicked off.
//
// The kick-off is lazy (first render), guarded (no bridge → a typed state, never
// a throw, so importing this file in a harness costs nothing) and single-flight.
// On resolution the lane repaints ITS OWN cards and `pinned-post`'s — the two
// templates that read this one capture set — and nothing else on the board.
//
// THE SEAM TO ADD AT W4, stated so it is not re-derived:
//   `registerWidget(id, { data: async (ctx) => vm })`, resolved once per route
//   load by `index.js` and handed to `render(cfg, item, data)`. Then the lane
//   block deletes and this file is a pure view again.
//   (FR-7 has since landed exactly this as `load(cfg, api)` / `render(cfg, item,
//   data)`. This file's lane predates it and is left as-is: moving it is a
//   behaviour-neutral refactor of a working read, and this pass is a fix pass.)
//
// FIX-U25-F — THE PER-POST CAPTURE SERIES. The first port's ground for parking
// it (*"no per-post capture SERIES read model exists anywhere in the product"*)
// was FALSE — `post_metric_points` is read by `post-detail-read-model.js` and
// exposed as `v2:postDetail:load`. Every sentence built on that ground has been
// replaced: `hasHistory` is `null` (unasked), not `false` (answered), and the
// consumers state the GATE rather than a fact about the posts. See
// `postCaptureSeries()` for the corrected ground and the adapter contract.
//
// FIX-U25-G — the `post:` ⓘ. Both templates on this lane emitted
// `data-pop="post:<i>"` and nothing registered it, so every tile opened onto
// nothing. The artifact's builder (:7113-7143) is ported at `postPop()` below
// and self-registered at import.
//
// `null` from `capturedPosts()` means THERE IS NO READING. FIX-U25-A: the four
// ways of having no reading are FOUR STATES, not one. The first port collapsed
// them into the workspace-absent block, so a card that was still loading, or
// that had no bridge, or whose read had just failed, all printed "No captured
// posts for <workspace> in this dataset" — a claim about the DATA made on the
// strength of not having read it, which is the one thing this board may not do.
// `postsLaneAbsent()` below splits them into `loading` / `unconfigured` (no
// bridge) / `unconfigured` (no active workspace) / `section-error` (the read
// failed), each naming its own gate; only a READ THAT CAME BACK EMPTY reaches
// the workspace-absent wording. Same split in the ⓘ (`postsLaneNote`), because
// a note that says the dataset is empty while the read is still in flight is
// the same untruth one layer down.
//
// RECORDED DEVIATION (L1) — D-U25-1. The artifact's `postTile` emits
// `animation-delay` only on the matchup bars, not here, but its `.pgrid` siblings
// ride a shared entrance. This port emits NO per-item entrance delay from JS
// anywhere in the batch: `tests/v5-design-gate.test.js` check 11 forbids inline
// `animation-delay` from a scoped .js file, and `screens/today/` is scoped. A
// frozen test is not weakened to land a mount cascade.
//
// No DOM, no `await`, no `window.api`, no wall clock, no inline `on*`. Every
// interpolated value goes through `escapeHtml`/`pr`/`nw`.

import { registerWidget, budget, getWidget, renderBody } from '../board.js';
import { _BOARD, noteLaneRepainted } from '../handlers.js';
import { activeWorkspaceName, activeWorkspaceId } from '../workspace.js';
import { loadPostHistoryVM } from '../../../adapters/post-history-adapter.js';
import {
  absentHere, absentNote, noData,
  loadingState, neverConfiguredState, sectionErrorState,
} from '../../../components/absence.js';
import { moreLink } from '../../../components/chips.js';
import {
  registerPopKeys, popKicker, popBody, popMeta,
} from '../../../components/popover-content.js';
import { escapeHtml, bidi, getPlatformMeta, resolveArtworkUrl } from '../../../lib.js';
import { exact, dsp } from '../../../adapters/_shared/format.js';
import { datasetDate, toIsoDate } from '../../../adapters/_shared/dataset-clock.js';
import { platformBrandGlyph, platformColor } from '../../../components/platform.js';

/** The workspace name the absent copy is about. Never blank on the face. */
function ws() { return activeWorkspaceName() || 'this workspace'; }

// ── THE LANE ───────────────────────────────────────────────────────────────
// `accountId` is the artist the lane was loaded FOR. The lane is a module
// singleton, and nothing on an artist switch reset it, so after switching
// artists Today kept showing the previous artist's posts (2026-09-24 audit —
// Elias Thorne's board showed @DeliaMarshMusic). The lane now reloads whenever
// the active artist differs from the one it holds.
const LANE = { phase: 'idle', posts: null, accountId: null };
/* perf-17: the last capture set read for each of the most recent artists.
   Switching back to an artist paints its posts at once (the read is the same
   post history this session already showed) and the fresh read replaces them
   when it lands, instead of the card saying "being read" on every switch.
   Keyed by artist id, so one artist's posts are never shown for another. */
const RETAINED_MAX = 4;
const RETAINED = new Map();
function retain(accountId, posts) {
  RETAINED.delete(accountId);
  RETAINED.set(accountId, posts);
  while (RETAINED.size > RETAINED_MAX) RETAINED.delete(RETAINED.keys().next().value);
}

/* How many tiles the 2x2 carousel RENDERS. Four are visible; see the B12 budget
   block on the template for why the two numbers are now different and what
   bounds the eight that are not. */
const CAROUSEL_TILES = 12;

/** The templates that read this one capture set. `posts` is the v3 kind
 *  that absorbed the other two (migration.js KIND_MAP) and reads the lane
 *  through `capturedPosts()`; without it here a lane that lands after the
 *  board painted never reached the live board's Posts card, which then said
 *  "Loading." until some unrelated full render happened to run (perf U2-C6). */
export const LANE_TPLS = Object.freeze(['latest-posts', 'pinned-post', 'posts']);

/**
 * repaint() — re-render only the cards that read this lane.
 *
 * Each card is re-rendered from ITS OWN live instance (cfg included), read off
 * `handlers.js`'s board record by `data-wid`. A cfg-less repaint would silently
 * drop this template's account filter and show a scope the owner did not pick.
 * `#sa-board` confines it to the board: dock tray previews live outside it and
 * carry no `data-wid`, so this selector can never touch them.
 *
 * WAVE-B-2 · THE CAROUSEL'S SCROLL POSITION IS CARRIED ACROSS THE REPAINT.
 * A repaint rewrites `.wbody.innerHTML`, which destroys the strip's scroll
 * container and resets `scrollLeft` to 0. Covers land one at a time, so without
 * this the strip would snap back to the first tile up to twelve times while the
 * owner is reading the fourth — the same class of defect the app-wide
 * `preserveScrollAround()` exists to prevent, applied at this card's boundary
 * because the repaint is this file's own and never goes through `render()`.
 */
function repaint() {
  if (typeof document === 'undefined') return;
  const items = (_BOARD && Array.isArray(_BOARD.items)) ? _BOARD.items : [];
  for (let t = 0; t < LANE_TPLS.length; t += 1) {
    const def = getWidget(LANE_TPLS[t]);
    if (!def) continue;
    let cards;
    try {
      cards = document.querySelectorAll('#sa-board .wcard[data-tpl="' + LANE_TPLS[t] + '"]');
    } catch (_) { cards = []; }
    for (let i = 0; i < cards.length; i += 1) {
      const wid = cards[i].getAttribute('data-wid');
      const item = items.filter((x) => x && x.iid === wid)[0];
      const body = cards[i].querySelector(':scope > .wbody');
      if (!body || !item) continue;
      const strip = body.querySelector('.pcar');
      const left = strip ? strip.scrollLeft : 0;
      body.innerHTML = renderBody(def, item);
      if (left) {
        const next = body.querySelector('.pcar');
        if (next) next.scrollLeft = left;
      }
    }
  }
  noteLaneRepainted();
}

/* Covers settle one at a time and each one would otherwise be a full repaint of
   every card on this lane. Coalesced on the same 80ms window `app.js`'s cover
   warm uses, for the same reason: twelve covers landing inside one frame budget
   are one repaint, not twelve. */
let repaintTimer = null;
function scheduleRepaint() {
  if (repaintTimer) return;
  repaintTimer = setTimeout(() => { repaintTimer = null; repaint(); }, 80);
}

/**
 * ensurePostsLoaded() — lazy, guarded, single-flight. Exported because
 * `pinned-post.js` reads the same lane and must be able to start it when it is
 * the only one of the two on the board.
 */
export function ensurePostsLoaded() {
  const accountId = activeWorkspaceId();
  if (LANE.phase !== 'idle' && LANE.accountId === accountId) return;
  LANE.phase = 'idle';
  LANE.posts = null;
  LANE.accountId = accountId;
  const api = globalThis.window && globalThis.window.api;
  // No bridge and no artist are DIFFERENT absences, and neither is an empty
  // capture set — FIX-U25-A gives each its own phase and its own sentence rather
  // than one `no-bridge` bucket that two unrelated gates fell into.
  if (!api) { LANE.phase = 'no-bridge'; return; }
  if (!accountId) { LANE.phase = 'no-workspace'; return; }
  const kept = RETAINED.get(accountId);
  if (kept) { LANE.phase = 'ready'; LANE.posts = kept; } else LANE.phase = 'loading';
  Promise.resolve()
    /* B12: the two surviving sizes show at most four tiles, but the `+N more`
       affordance counts against the POOL, so the pool is what is fetched. The
       adapter clamps `limit` at 500. */
    .then(() => loadPostHistoryVM(accountId, { limit: 60, sort: 'recent' }))
    .then((vm) => {
      // A read that lands after the artist changed belongs to the OLD artist.
      if (LANE.accountId !== accountId) return;
      LANE.phase = 'ready';
      LANE.posts = ((vm && vm.posts) || []).map(mapCapturedPost);
      retain(accountId, LANE.posts);
      repaint();
    })
    .catch(() => {
      if (LANE.accountId !== accountId) return;
      RETAINED.delete(accountId);
      LANE.phase = 'failed'; LANE.posts = null; repaint();
    });
}

/**
 * postsLanePhase() → the lane's own phase, for the two templates that read it.
 * 'idle' | 'loading' | 'no-bridge' | 'no-workspace' | 'failed' | 'ready'.
 */
export function postsLanePhase() { return LANE.phase; }

/**
 * postsLaneAbsent(size, lead) → the typed block for a lane that has not produced
 * a reading, or `null` when it HAS (`ready`) and the caller may render data.
 *
 * FIX-U25-A. Four gates, four states, four sentences. `lead` is the calling
 * template's one-line description of what it reads, so the state names the gate
 * AND what was being read, and no branch asserts anything about the dataset's
 * contents. Shared by both templates on this lane so the two can never drift
 * into describing the same gate differently.
 */
export function postsLaneAbsent(size, lead) {
  ensurePostsLoaded();
  const ph = LANE.phase;
  if (ph === 'idle' || ph === 'loading') {
    return loadingState({
      size,
      why: lead + ' The capture set is being read; nothing is claimed about what is in it yet.',
    });
  }
  if (ph === 'no-workspace') {
    return neverConfiguredState({
      size,
      why: lead + ' No workspace is active, so there was no capture set to read. This is an unselected '
        + 'workspace, not an empty one.',
    });
  }
  if (ph === 'no-bridge') {
    return neverConfiguredState({
      size,
      why: lead + ' The application bridge is not available here, so no capture set was read and nothing '
        + 'is claimed about how many posts exist.',
    });
  }
  if (ph === 'failed') {
    return sectionErrorState({
      size,
      why: lead + ' The post capture set did not answer. No posts are shown in its place and nothing is '
        + 'assumed about what was captured.',
    });
  }
  return null;
}

/** The same four gates as a ⓘ sentence, or `null` once the lane is `ready`. */
export function postsLaneNote(lead) {
  ensurePostsLoaded();
  const ph = LANE.phase;
  if (ph === 'idle' || ph === 'loading') {
    return lead + ' THE CAPTURE SET IS STILL BEING READ, so this card is not yet stating anything about '
      + 'what it holds. The reading replaces this note the moment it lands.';
  }
  if (ph === 'no-workspace') {
    return lead + ' NO WORKSPACE IS ACTIVE, so there was no capture set to read. An unselected workspace '
      + 'and an empty one are different facts and this card states the one that is true.';
  }
  if (ph === 'no-bridge') {
    return lead + ' THE APPLICATION BRIDGE IS NOT AVAILABLE HERE, so nothing was read. The card states '
      + 'the closed lane rather than describing a dataset it never opened.';
  }
  if (ph === 'failed') {
    return lead + ' THE READ DID NOT ANSWER. A failed reading is not an empty dataset, and nothing about '
      + 'this workspace’s posts is inferred from it.';
  }
  return null;
}

/**
 * THE IMAGE GATE (FIX-U25-C, and WAVE-B-1 which closes the gap it recorded).
 *
 * `coverUrl` is a PLATFORM CDN URL for every post whose collector stored one,
 * and this tree's own record is that those hosts block hotlinking from the
 * renderer (`state/index.js`: covers are warmed through the main-process
 * `media:cover` proxy first). A raw CDN URL in `src` therefore renders as a
 * BROKEN IMAGE — the exact outcome D-03 exists to prevent — and an unvetted URL
 * in an attribute is also the wrong shape to hand a hostile payload.
 *
 * WHAT CHANGED AT WAVE B. The first port's ground for showing every tile the
 * fallback was *"the board's synchronous `render()` has no media cache to
 * consult and no way to warm one"*. The first half stays true and the second
 * half was never true of this file: THIS TEMPLATE ALREADY OWNS AN ASYNC LANE
 * (see `ensurePostsLoaded` above), and `media:cover` is an existing channel
 * (`electron/ipc-contract.js:623`, `(url) → { key, coverUrl?: 'sa-cover://<sha1>',
 * dataUrl } | { error }`) — the same proxy `app.js`'s `ensureCovers()` runs for
 * Music/Content. So the lane warms covers the same way, into a module-level
 * cache, and `render()` reads that cache SYNCHRONOUSLY exactly as
 * `catalog/view.js` reads `ctx.mediaCache`.
 *
 * THE CACHE PROTOCOL is `app.js`'s, verbatim in kind: `url → 'pending' |
 * <sa-cover: or data: URL> | 'error'`, and `resolveArtworkUrl` (lib.js) answers `null` for
 * both non-terminal and failed entries. This file does NOT reuse
 * `state.mediaCache` — `app.js`'s cache is cleared on artist switch by the app
 * shell and warmed from `_currentRouteCoverUrls()`, which has no Today branch;
 * a widget reaching into the app's state object would be a second writer on a
 * cache with one owner. One lane, one cache, one eviction rule.
 *
 * THREE OUTCOMES, THREE SENTENCES (the FIX-U25-C split, now with the warm's own
 * middle state): no cover was captured · a cover is being warmed · the warm came
 * back `{ error }` and the picture genuinely cannot be drawn here. The last one
 * keeps the `artBlocked` wording; the middle one is NEW and exists because
 * "not loadable here" said while a fetch is in flight is the same untruth the
 * lane's four-state split exists to prevent, one layer down.
 */
// 154-6 A1: `sa-cover:` joins the gate — the app's OWN read-only cover
// resource scheme (electron/cover-protocol.js), served from the local cache.
const SAFE_IMG_SCHEME = /^(data:image\/|file:|https?:|sa-cover:)/i;

/** url → 'pending' | <sa-cover: or data: URL> | 'error'. The lane's own media cache. */
const COVERS = Object.create(null);

/* WARM CONCURRENCY. `media:cover` is a main-process fetch per URL and the lane's
   pool is 60 posts deep, so an unbounded warm would be 60 simultaneous round
   trips for a card that draws twelve tiles. Two bounds, both cheap:
     · only what RENDERS is warmed — `render()` asks for its own slice and
       nothing beyond it, so the 48 posts behind the `+N more` affordance cost
       nothing until Content is opened;
     · at most WARM_CONCURRENCY are in flight, FIFO, the rest queue.
   MEDIA_CAP mirrors `app.js`'s MEDIA_CACHE_CAP posture at this lane's own scale:
   a long session on one board cannot grow the cache without bound. An entry
   still 'pending' is NEVER evicted — evicting it would leak the promise's
   settle into a key that is already gone and the cover would never appear. */
const WARM_CONCURRENCY = 4;
const MEDIA_CAP = 60;
const warmQueue = [];
let warmActive = 0;

function mediaBridge() {
  const api = globalThis.window && globalThis.window.api;
  return (api && api.media && typeof api.media.cover === 'function') ? api.media : null;
}

function evictCoverOverflow() {
  const keys = Object.keys(COVERS);
  let overflow = keys.length - MEDIA_CAP;
  if (overflow <= 0) return;
  for (let i = 0; i < keys.length && overflow > 0; i += 1) {
    if (COVERS[keys[i]] === 'pending') continue;
    delete COVERS[keys[i]];
    overflow -= 1;
  }
}

function pumpWarm() {
  const media = mediaBridge();
  if (!media) return;
  while (warmActive < WARM_CONCURRENCY && warmQueue.length) {
    const url = warmQueue.shift();
    if (COVERS[url] !== 'pending') continue;
    warmActive += 1;
    Promise.resolve()
      .then(() => media.cover(url))
      // 154-6 A1: `coverUrl` is the `sa-cover://<sha1>` RESOURCE reference the
      // lane paints; `dataUrl` remains the fallback for a cover main could not
      // downscale.
      .then((res) => { COVERS[url] = (res && (res.coverUrl || res.dataUrl)) || 'error'; })
      .catch(() => { COVERS[url] = 'error'; })
      .finally(() => {
        warmActive -= 1;
        scheduleRepaint();
        pumpWarm();
      });
  }
}

/**
 * warmPostCovers(urls) — request the proxy for covers this board is DRAWING.
 *
 * Idempotent per URL: a URL already terminal, already in flight or already
 * queued is skipped, so calling it from every render costs one array walk.
 * `data:` covers (manual uploads) are never sent to the http proxy — they are
 * already drawable and `resolveArtworkUrl` returns them inline.
 *
 * Exported because `pinned-post.js` draws ONE post from this same lane and must
 * be able to warm its own pin without pulling in this card's slice.
 */
export function warmPostCovers(urls) {
  const list = Array.isArray(urls) ? urls : [urls];
  let queued = false;
  for (let i = 0; i < list.length; i += 1) {
    const url = list[i];
    if (!url || typeof url !== 'string') continue;
    if (url.startsWith('data:')) continue;
    if (Object.prototype.hasOwnProperty.call(COVERS, url)) continue;
    if (!mediaBridge()) continue;
    COVERS[url] = 'pending';
    warmQueue.push(url);
    queued = true;
  }
  if (queued) { evictCoverOverflow(); pumpWarm(); }
}

/** TEST SEAM. The lane and its cache are module-level singletons (one capture
 *  set, two templates), so a test that stubs a bridge must be able to start from
 *  a known one. Never called by the product — the product's own reset is a
 *  workspace switch, which goes through `handlers.js`. */
export function _resetPostsLaneForTest() {
  Object.keys(COVERS).forEach((k) => { delete COVERS[k]; });
  warmQueue.length = 0;
  warmActive = 0;
  RETAINED.clear();
  LANE.phase = 'idle';
  LANE.posts = null;
  LANE.accountId = null;
}

/**
 * postArt(p) → { url, standIn, blocked, pending }, computed AT RENDER TIME.
 *
 * It used to be three frozen fields on the mapped post (`artUrl`, `artStandIn`,
 * `artBlocked`), decided once when the lane resolved. That cannot survive a warm
 * cache: the posts are mapped BEFORE any cover is fetched, so a frozen `artUrl`
 * would be null for every post forever and the warm would repaint the same
 * fallback it drew the first time. The raw `coverUrl` is what the post carries;
 * what is DRAWABLE is a fact about the cache and is read when the tile is drawn.
 *
 *   url      a directly-renderable, scheme-gated URL, or null
 *   standIn  the url is a BORROWED release cover, which puts the "stand-in art"
 *            tag on the tile's face. Always false today — this lane draws only
 *            a post's OWN captured cover, and tagging a genuine one would be its
 *            own small lie — kept because the tag is part of the image rule
 *   pending  a cover was captured and its warm has not answered YET
 *   blocked  a cover was captured and its warm ANSWERED that it cannot be had
 */
export function postArt(p) {
  const raw = (p && p.coverUrl) || null;
  const resolved = resolveArtworkUrl(raw, COVERS);
  const url = (resolved && SAFE_IMG_SCHEME.test(resolved)) ? resolved : null;
  const state = raw ? COVERS[raw] : undefined;
  return {
    url,
    standIn: !!(p && p.artStandIn),
    pending: !!(raw && !url && state !== 'error'),
    blocked: !!(raw && !url && state === 'error'),
  };
}

/**
 * mapCapturedPost(p) — the ONE naming decision this file makes over the adapter's
 * view-model, and it is a data-HONESTY decision rather than a shaping one.
 *
 * THE HEADLINE METRIC. The artifact's posts each carry one `metric`, and the
 * whole template rests on it: *"views and likes are different measurements and
 * are never added, ranked against each other, or filled in for one another."*
 * The adapter preserves `views: null` for platforms that do not report it (a
 * deliberate FIX-3 there), so views is presence-tested with `!= null`. A null
 * views is never back-filled from likes, and the tile prints its absence rather
 * than the other measurement wearing the wrong label.
 *
 * FIX-U25-L (CLOSED at FR-14 (d) / SD-BSET-2) — LIKES USED TO BE UNABLE TO BE
 * PRESENCE-TESTED THE SAME WAY AS VIEWS, and reading it as if it could put a
 * fabricated zero on the face. `post-history-adapter.js`'s `mapPost` used to
 * read `likes: Number(post.likes || 0)`, while the read model passes
 * `mp.likes` through RAW (`post-history-read-model.js:432,:474`) and it is
 * nullable — a post with no metric point arrived here as `likes: 0`, so
 * `p.likes != null` was TRUE for every post in existence and a post the
 * collector never got a likes figure for printed `0 likes` on its tile, in
 * its aria-label and in its ⓘ. The park this comment used to name (SD-U25-3:
 * "the null-preserving adapter change… is parked, `adapters/**` is outside
 * this unit's writable list") is now closed — `mapPost` matches `views`'
 * treatment exactly (`likes: post.likes != null ? Number(post.likes) : null`)
 * — so the gate below is presence-tested the SAME way `views` already was:
 * `p.likes != null`, not `p.likes > 0`. A genuinely captured zero now states
 * "0 likes" honestly instead of being indistinguishable from an unread one.
 *
 * B3 — the handle. `handle` is the account's own, `accountLabel` the account row's
 * name, `platformLabel` the platform's human name. A RAW PLATFORM KEY is never a
 * fallback: `instagram_2` on a face is a defect (A30).
 *
 * D-03 — the picture. `coverUrl` is the post's OWN captured cover where the read
 * model has one; there is no bulk-thumbnail channel, so where it is absent the
 * tile draws the platform-tinted fallback. `artStandIn` stays false here because
 * a real cover is not a stand-in — the tag exists to mark a BORROWED image, and
 * tagging a genuine one would be its own small lie.
 *
 * WAVE-B-1: the RAW url is what is carried. Whether it is DRAWABLE is a fact
 * about the warm cache at the moment the tile is drawn, not about the post, so
 * it is read by `postArt()` at render time. Freezing it here (as `artUrl` /
 * `artBlocked` did) decided the answer before a single cover had been fetched.
 */
function mapCapturedPost(p) {
  const metric = p.views != null ? 'views' : (p.likes != null ? 'likes' : null);
  return {
    i: p.key,
    pk: p.platform,
    bp: p.basePlatform || p.platform,
    handle: p.handle || p.accountLabel || p.platformLabel || 'this account',
    /* A106 — NORMALISED TO THE UTC DAY AT THE MAPPING BOUNDARY.
       `post-history-adapter.js:63` passes `publishedAt` through as the FULL ISO
       instant ('2026-08-13T17:02:09.143Z'). The display formatter `dsp`/`dspRaw`
       (_shared/format.js:225) matches only a bare 'YYYY-MM-DD' and returns
       anything else UNCHANGED, so the raw machine string reached the tile face
       inside `.nd` — the unbreakable date carrier — where the widest of the four
       ran off the card's right rule. `format.js:215-220` states the register the
       tile owes: "Faces print the DISPLAY form; the ISO string stays in
       popovers, stamps and every engine-facing byte."
       `toIsoDate` truncates to the UTC day and returns null for anything it
       cannot parse — which lands on `pubFaceHTML`'s existing "no publish date"
       absence rather than on a malformed string being printed as a date. */
    date: toIsoDate(p.date),
    value: metric === 'views' ? p.views : (metric === 'likes' ? p.likes : null),
    /* `metric` is `null` — not a word — when no figure is statable, so every
       consumer has to branch rather than print a noun that reads like one. */
    metric,
    caption: p.caption || '',
    /* The post's own captured cover, RAW. `postArt()` turns it into a drawable
       url (or into the pending / blocked sentence) against the warm cache. */
    coverUrl: p.coverUrl || null,
    artStandIn: false,
    /* FIX-U25-F · `null` = NOT KNOWN HERE, and it is deliberately not `false`.
       The per-post capture series exists in the product (see
       `postCaptureSeries()` below) but this board does not fetch it, so whether
       THIS post carries one is a question this card has not asked. `false` would
       have been an answer, and the ⓘ printed it as one ("0 of 4 also carry a
       capture series"). */
    hasHistory: null,
  };
}

/**
 * capturedPosts() → `[post]` | null.
 *
 * LIVE via the lane above. `null` while the lane has not resolved, when there is
 * no bridge/artist, or when the load failed — three ways of having no reading,
 * none of them an empty capture set.
 *
 * THE SHAPE, which is also the contract the W4 seam must hand in:
 *   i        stable index/id — the `post:<i>` popover key addresses it
 *   pk       the ACCOUNT key this post was captured from (compound-safe:
 *            `instagram_2` stays distinct from `instagram`)
 *   bp       the base platform key, for the brand mark and the tint
 *   handle   the account's human label. B3: a raw platform key never leaks to a
 *            face, and a persona account renders the PERSONA's name
 *   date     ISO publish date
 *   value    the post's HEADLINE captured figure
 *   metric   the metric that figure is in ('views' | 'likes'), plural as the
 *            capture carries it, or `null` when this board can state no figure
 *            for the post (FIX-U25-L). `null`, never a stand-in noun: a
 *            consumer has to branch rather than print a word that reads like a
 *            measurement, and `value` is `null` in exactly the same cases
 *   caption  the post's caption — face-less by budget, first thing in the ⓘ
 *   coverUrl the post's OWN captured cover, RAW and un-vetted, or null for a
 *            post the collector stored no cover for. It is NEVER put in an
 *            attribute: `postArt(p)` resolves it against the warm cache and
 *            scheme-gates the result, so a src is a `data:` URL or nothing
 *   artStandIn  true when the drawn image is a RELEASE COVER standing in for a
 *            picture the collector has not stored. A true value is what puts the
 *            "stand-in art" tag on the tile's face; there is no unlabelled image.
 *   hasHistory  whether this post also carries a capture SERIES — `true`/`false`
 *            once something reads it, and `null` for NOT ASKED HERE, which is
 *            what this board holds today (FIX-U25-F). Never charted on the tile
 *
 * EXPORTED because `pinned-post.js` reads the SAME capture set. One lane, one
 * contract, one place to wire: two private copies would be two things to land
 * and two things to drift.
 */
export function capturedPosts() {
  ensurePostsLoaded();
  return LANE.phase === 'ready' ? LANE.posts : null;
}

/**
 * postCaptureSeries(i) → `[[isoDate, { metric: value, … }], …]` | null —
 * NOT FETCHED BY THIS BOARD. `null` means UNKNOWN HERE, never "this post has
 * none".
 *
 * FIX-U25-F · THE GROUND, CORRECTED. The first port parked this on the claim
 * that *"no per-post capture SERIES read model exists anywhere in the product"*.
 * THAT CLAIM IS FALSE, and every sentence built on it was a statement about the
 * dataset made on the strength of not having read it — the one thing this board
 * may not do. The series does exist:
 *
 *   · `electron/v2/read-models/post-detail-read-model.js` reads
 *     `post_metric_points` — the insert-only per-post time series — and emits
 *     `chart.xLabels` (raw `captured_at`) with parallel `views` / `likes` point
 *     arrays.
 *   · It is exposed as `v2:postDetail:load` (`electron/ipc-contract.js`,
 *     `electron/preload.js`) and is already consumed by Content's post detail
 *     (`screens/content/post/adapter.js`).
 *
 * WHY IT IS STILL NOT READ HERE, stated as a SCOPE fact rather than a data one:
 *
 *   · It is a PER-POST read. There is no bulk channel, so a board that wanted
 *     the series for its post pool would issue one IPC round trip per post —
 *     60 for this lane's pool, and `movement` needs the whole pool, not the four
 *     tiles a card shows.
 *   · The only renderer path to it, `loadPostDetailVM`, returns a DISPLAY-SHAPED
 *     chart: x labels thinned to seven, a views series suppressed when flat, and
 *     `hasData:false` (no series at all) whenever the read model judges the
 *     history unplottable. Raw capture dates survive only as fractions against a
 *     window. Reconstructing per-capture ISO dates out of that would be deriving
 *     a measurement from a rendering, which is worse than not having it.
 *   · The thin adapter that WOULD serve this — a raw per-capture series, no
 *     chart geometry — does not exist, and `adapters/**` is outside this unit's
 *     writable file list. Adding it is the fix; guessing around it is not.
 *
 * So this returns `null` and every consumer states THE GATE ("not fetched by
 * this board") instead of a fact about the post. `pinned-post` prints its
 * `notfetched` outcome, distinct from `nohist`; `movement` prints its post
 * numbers as not fetched rather than as "0 of N measurable"; this template's ⓘ
 * says how many of its tiles carry a series is not known here. SCOPE-DEBT
 * SD-U25-1.
 *
 * REQUIRED CONTRACT for the unit that lands it — one adapter export,
 * `loadPostSeriesVM(accountId, postId) -> { points: [[isoCaptureDate,
 * { views, likes, comments, … }], …] }`, OLDEST FIRST, one entry per row of
 * `post_metric_points`, with a metric absent at one end left ABSENT rather than
 * filled with zero (a metric present at one end and missing at the other is not
 * a change from zero) and NO thinning, suppression or `hasData` gate — the
 * absence of a plottable chart is not the absence of captures.
 */
export function postCaptureSeries() {
  return null;
}

/**
 * postAccountKeys() → `[{ k, handle, bp }]` | null.
 *
 * The scope knob's option list: every account that has captured posts, derived
 * from the lane's own rows rather than from a second read. Compound-safe — two
 * Instagram accounts are two entries and `instagram_2` never collapses into
 * `instagram`.
 */
export function postAccountKeys() {
  const all = capturedPosts();
  if (!all) return null;
  const seen = {};
  const out = [];
  for (let i = 0; i < all.length; i += 1) {
    const p = all[i];
    if (seen[p.pk]) continue;
    seen[p.pk] = 1;
    out.push({ k: p.pk, handle: p.handle, bp: p.bp });
  }
  return out;
}

/**
 * pubLabel(p) — the post's PUBLISH date as a sentence-safe string.
 *
 * FIX-U25-J. `date` is `post.publishedAt || null` in the adapter — genuinely
 * nullable — and six sites concatenated it straight into prose, an aria-label or
 * a knob label, so a post with no captured publish date printed the literal word
 * "null" on a face. (`dsp()` renders it as an empty chip rather than "null", but
 * a blank date chip beside a handle is its own small lie.) One helper, one
 * sentence, used everywhere the date becomes words. Exported because
 * `pinned-post.js` prints the same date in four places.
 */
export function pubLabel(p) {
  return (p && p.date) ? p.date : 'no publish date captured';
}

/**
 * The face form: the display date, or the absence said in words.
 *
 * NOT wrapped in `.nd`. That class is B4's unbreakable-date carrier and a
 * three-word phrase is not a date — nowrapping it would push the meta line out
 * of its own budget rather than let it wrap.
 */
export function pubFaceHTML(p) {
  return (p && p.date) ? dsp(p.date) : '<span>' + escapeHtml('no publish date') + '</span>';
}

/** The route the `+N more` affordance opens. `sourceOf()` sends this template to
 *  Content, and the overflow goes to the same place the header chip does. */
const TO_CONTENT = { action: 'route', data: { route: 'content' } };

/**
 * postThumbHTML(p, mode) — THE IMAGE RULE, in one function.
 *
 * Exported because `pinned-post.js` reuses the tile parts wholesale (the
 * artifact shares them as file-level functions inside one HTML document; the
 * port's one-file-per-template split makes the sharing an explicit export rather
 * than a second copy that could drift).
 *
 * The tint is a HINT of the platform laid over the page's own surface, at an
 * alpha low enough that a red platform mark cannot read as an error state — red
 * on this board means a finding, and a tile with no image is not one.
 */
export function postThumbHTML(p, mode) {
  const tint = 'color-mix(in srgb, ' + platformColor(p.bp) + ' 5%, transparent)';
  const art = postArt(p);
  return '<span class="pth" style="background-image:linear-gradient(' + escapeHtml(tint) + ','
      + escapeHtml(tint) + ')">'
    + (art.url
      ? '<img src="' + escapeHtml(art.url) + '" alt="" aria-hidden="true">'
        + (art.standIn ? '<span class="ptag">stand-in art</span>' : '')
        + '<span class="plg">' + platformBrandGlyph(p.bp, 12) + '</span>'
      : '<span class="artfall"><span class="afl">'
        + platformBrandGlyph(p.bp, mode === 'grid' ? 26 : 16) + '</span>'
        /* FIX-U25-C · THREE fallbacks, never one (was two before WAVE-B-1's warm
           landed). "A cover was captured and the proxy could not fetch it", "a
           cover was captured and is being fetched" and "no cover was captured"
           are three different facts, and a card that prints any of them while
           another is true is describing a gap that is not there. The BLOCKED
           wording is reserved for a warm that ANSWERED `{ error }` — it is never
           said about a fetch still in flight. */
        + '<span class="afm">'
        + escapeHtml(artFallbackText(art, mode))
        + '</span></span>')
    + '</span>';
}

/**
 * The image rule as a ⓘ sentence, one per outcome. Exported because
 * `pinned-post.js` opens its own record on the same lane and owes the reader the
 * same four sentences rather than a fifth wording of the same facts.
 */
export function postArtNote(art) {
  if (art.url) {
    return art.standIn
      ? 'The tile image is NOT this post’s picture. A release cover from this artist’s own '
        + 'catalogue stands in and the tile is tagged “stand-in art” on its face.'
      : 'The tile image is this post’s OWN captured cover, fetched through the app’s media proxy. '
        + 'It is not tagged as a stand-in because it is not one.';
  }
  if (art.blocked) {
    return 'A cover WAS captured for this post and could not be fetched: the platform that hosts it '
      + 'refused the request. The tile draws the platform-tinted fallback rather than a broken '
      + 'picture — that is a different fact from no image being captured, and it is stated only '
      + 'because the fetch ANSWERED, not because it is slow.';
  }
  if (art.pending) {
    return 'A cover WAS captured for this post and is still being fetched, so the tile draws the '
      + 'platform-tinted fallback for now. Nothing is claimed about whether it can be had — the '
      + 'picture replaces this card the moment it arrives.';
  }
  return 'No cover was captured for this post, so the tile draws the platform-tinted fallback card, '
    + 'which carries words and no picture. Nothing here is a fake image pretending to be the post.';
}

/** The fallback card's words, at the tile's two densities. */
function artFallbackText(art, mode) {
  const grid = mode === 'grid';
  // The small list thumb is the platform mark alone: no sentence in a tiny tile.
  if (!grid) return '';
  if (art.blocked) return grid ? 'post image captured · not loadable here' : 'image not loadable';
  if (art.pending) return grid ? 'post image captured · loading' : 'image loading';
  return grid ? 'no post image captured' : 'no image';
}

/**
 * postTileHTML(p) — ONE TILE, at the two densities the two surviving sizes ask
 * for. Exported for `pinned-post.js`'s own tile, which adds the progress line.
 *
 * A6 · the thumb is PORTRAIT at both: the content is vertical video, and a
 * landscape crop was a claim about shape the posts never made.
 * B4 · the publish date is the DISPLAY form and is unbreakable.
 * The CAPTION is gone from the face — it was the source of every clipped-text
 * record on this template, and it is not lost: it is the first thing in the
 * tile's popover.
 */
/* FIX-U25-L · the face words for a post with no statable figure. "No captured
   figure" is a claim about the COLLECTOR, and this board cannot make it: it
   cannot tell a captured zero from an unread likes count (see
   `mapCapturedPost`). The words name the reader instead. */
export const NO_FIGURE_FACE = 'figure not readable here';
export const NO_FIGURE_ARIA = 'no figure this board can state';

export function postTileHTML(p) {
  const value = exact(p.value);
  const aria = getPlatformMeta(p.bp).name + ' ' + p.handle + ', published ' + pubLabel(p) + ', '
    + (value === null ? NO_FIGURE_ARIA : value + ' ' + p.metric) + '. '
    + (p.caption || '') + '. Show capture detail.';
  return '<button class="ptile" type="button" data-action="pop" data-pop="post:'
      + escapeHtml(String(p.i)) + '" aria-expanded="false" aria-label="' + escapeHtml(aria) + '">'
    + postThumbHTML(p, 'grid')
    + '<span class="pmeta">' + platformBrandGlyph(p.bp, 10) + ' ' + bidi(p.handle) + ' · '
      + pubFaceHTML(p) + '</span>'
    /* H-2: a post with no statable figure prints the ABSENCE, never a zero. */
    + '<span class="pval">' + (value === null ? '<span>' + NO_FIGURE_FACE + '</span>'
      : escapeHtml(value) + ' <span>' + escapeHtml(p.metric) + '</span>') + '</span>'
    + '</button>';
}

/* Every post the current scope matches, newest first — the DENOMINATOR the
   `+N` affordance counts against.

   AN EMPTY SELECTION IS NOT A FILTER. The knob is `min: 1`, so an owner can
   never reach an empty `accounts` through the UI; the only way to hold one is to
   have been normalised BEFORE the lane resolved, when the option list was still
   empty. Reading that as "you filtered everything out" would hide every post
   behind a filter nobody set, so an empty selection means the template's own
   default — all of them — exactly as `cfgDefault()` would have produced had the
   data been there first. */
function postsPool(cfg) {
  const all = capturedPosts();
  if (!all) return null;
  const keys = (cfg && cfg.accounts) || [];
  if (!keys.length) return all.slice();
  return all.filter((p) => keys.indexOf(p.pk) >= 0);
}

registerWidget('latest-posts', {
  // 2026-09-27 optimize-16 widgets: merged into `posts`. Hidden from the
  // add gallery/dock; the code stays and migration.js pass 3 maps existing
  // placements onto `posts`.
  hidden: true,
  /* `multi` (TODAY-REFINED.html:3206): two instances of this template are a
     legitimate board — one scoped to a persona's accounts, one to another's —
     because the scope knob is what distinguishes them. */
  multi: true,
  /* B13. Title is the plain noun; the scope sentence it used to carry ("Latest
     posts from 3 of 6 accounts") demotes onto the kicker, which is where scope
     belongs and where it was already half-printed. */
  title: 'Posts',
  tray: 'Posts',

  kicker(cfg, item) {
    /* FIX-U25-A: a kicker that says "no captured posts in this workspace" while
       the read is in flight, or while the bridge is closed, is the same claim
       the face is forbidden to make. The kicker states the LANE until the lane
       has an answer. */
    if (postsLanePhase() !== 'ready') {
      const ph = postsLanePhase();
      return ph === 'failed' ? 'the post capture set did not answer'
        : ph === 'no-bridge' ? 'no application bridge here'
          : ph === 'no-workspace' ? 'no workspace selected'
            : 'reading the capture set';
    }
    const keys = postAccountKeys();
    if (!keys || !keys.length) return 'no captured posts in this workspace';
    const ks = (cfg && cfg.accounts) || [];
    const scope = ks.length === 1
      ? (keys.filter((k) => k.k === ks[0])[0] || { handle: ks[0] }).handle
      : ks.length >= keys.length ? 'all ' + keys.length + ' accounts'
        : ks.length + ' of ' + keys.length + ' accounts';
    const list = postsFor(cfg, item) || [];
    return scope + ' · ' + list.length + ' most recent · each on its own metric';
  },

  /* The artifact stamps the newest shown post's own capture date. With no
     reading there is no capture date to claim, so the stamp is the dataset
     clock — `as of <utc date>` when something real seeded it, `local · not a
     capture` when nothing has. */
  stamp(cfg, item) {
    const list = postsFor(cfg, item);
    return (list && list.length && list[0].date) ? list[0].date : datasetDate();
  },

  note(cfg, item) {
    /* FIX-U25-A · the four lane gates, before any sentence about the dataset. */
    const gate = postsLaneNote('This widget reads the capture set’s most recent posts.');
    if (gate) return gate;
    const list = postsFor(cfg, item);
    if (!list) {
      return absentNote('captured posts',
        'No post capture for ' + ws() + ' is in this dataset.',
        { stampIso: datasetDate() });
    }
    const keys = postAccountKeys() || [];
    const art = list.map(postArt);
    const own = art.filter((a) => a.url && !a.standIn).length;
    const stand = art.filter((a) => a.url && a.standIn).length;
    const blocked = art.filter((a) => a.blocked).length;
    const pending = art.filter((a) => a.pending).length;
    const none = list.length - own - stand - blocked - pending;
    /* FIX-U25-L · only posts that STATE a figure contribute a metric name, and
       the ones that do not are counted separately rather than joined into the
       list as if "no figure" were a third measurement. */
    const metrics = list.map((p) => p.metric).filter(Boolean)
      .filter((m, i, a) => a.indexOf(m) === i);
    const unstated = list.filter((p) => p.metric === null).length;
    const scope = ((cfg && cfg.accounts) || []).length || keys.length;
    return 'The ' + list.length + ' most recently captured posts from ' + scope + ' of '
      + keys.length + ' accounts, newest first. '
      /* THE IMAGE SENTENCE COUNTS ALL FOUR CASES (WAVE-B-1 adds the warm's own
         middle state to FIX-U25-C's three), because the read model does carry a
         cover for some posts and claiming otherwise would be as untrue as
         claiming a fallback is the post. Covers are fetched through the same
         main-process proxy the catalogue uses; a post whose cover was not
         captured, or whose fetch failed, draws the platform-tinted card and says
         which of the two it is. */
      + own + ' of these tiles ' + (own === 1 ? 'shows' : 'show') + ' the post’s OWN captured cover; '
      + stand + ' ' + (stand === 1 ? 'borrows' : 'borrow') + ' a release cover from the same '
      + 'artist’s catalogue as a clearly tagged stand-in; ' + pending + ' '
      + (pending === 1 ? 'is still fetching its captured cover' : 'are still fetching their captured covers')
      + '; ' + blocked + ' '
      + (blocked === 1 ? 'has a cover that was captured but could not be fetched'
        : 'have covers that were captured but could not be fetched')
      + ' — the platforms that host them refused the request, and an image is never '
      + 'drawn broken to stand in for one that loaded; ' + none + ' ' + (none === 1 ? 'has' : 'have')
      + ' no captured image at all. Every tile without a picture draws the platform-tinted '
      + 'fallback card, which carries words and no picture and says which of the three it is. Nothing here '
      + 'is a fake image pretending to be the post. '
      + (metrics.length
        ? 'Each post that states a figure is shown on the metric its own capture carries ('
          + metrics.join(' and ') + '); '
        : 'No post here states a figure; ')
      + 'views and likes are different measurements and are never added, ranked against each other, or '
      + 'filled in for one another. Each tile prints its post’s HEADLINE capture only. '
      /* FIX-U25-L · the likes gate, counted rather than hidden. */
      + (unstated
        ? unstated + ' of these ' + (unstated === 1 ? 'tiles states' : 'tiles state')
          + ' no figure, and that is a limit of THIS BOARD rather than a fact about the posts: views '
          + 'are absent for them, and the only path this card has to a likes count turns an unread '
          + 'value into 0 before it arrives, so a 0 here cannot be told apart from no reading. A '
          + 'positive likes figure is stated; an indistinguishable one is left unstated instead of '
          + 'being printed as a zero that may have been manufactured. '
        : '')
      /* FIX-U25-F. The first port counted `hasHistory` and printed "0 of 4 also
         carry a capture series" — a claim about the dataset produced by never
         asking it. A per-post capture series DOES exist in this product; this
         board does not fetch it, so the honest sentence names the gate. */
      + 'HOW MANY OF THESE POSTS CARRY A CAPTURE SERIES IS NOT KNOWN HERE. The per-post series is a '
      + 'per-post read and this board does not make it, so no count is stated — not a zero, which '
      + 'would be an answer this card never asked for. Nothing is charted over time on the tile '
      + 'itself either way.';
  },

  cat: 'Social',
  desc: 'The newest posts in the capture set, as portrait tiles at the shape the content actually is.',

  /* B12 PRUNE: `row` and `2x1` removed. A6 makes a post tile PORTRAIT (4:5
     floor), and 81px of usable body cannot hold a picture of a vertical video at
     any width — the landscape tile was 153.5px before A6 even applied. The two
     surviving sizes are the two shapes a portrait tile fits.
     RESTORE CRITERION (M2): a one-row size returns only if a form exists that is
     a post rather than a stripe. */
  sizes: ['2x2', '1x2'],
  /* WAVE-B-3 · THE DECLARED SIZE WINDOW (see board.js §2c). A post tile is a
     PORTRAIT PICTURE with two lines under it; there is no honest 1x1 of it, and
     the floor says so as a DECLARATION rather than leaving it to be inferred
     from the list above. `2x2` is both the default and the ceiling: it is the
     size the stock board places and the only one the carousel is authored for. */
  defaultSize: '2x2',
  minSize: '1x2',
  maxSize: '2x2',

  /* The presentation and count knobs are gone, and this is a budget decision
     rather than a simplification: the matrix fixes BOTH per size (2x2 = a
     horizontal carousel of portrait tiles, four visible; 1x2 = two stacked
     mini-cards), so a knob offering "8 posts" or "Strip" would be offering an
     arrangement the box cannot hold.
     Scope stays a knob, because which accounts to watch is the owner's. */
  cfgDefault() {
    const keys = postAccountKeys();
    return { accounts: keys ? keys.map((k) => k.k) : [] };
  },
  cfgSchema: [
    {
      key: 'accounts',
      label(cfg) {
        const keys = postAccountKeys() || [];
        return 'Accounts · ' + ((cfg && cfg.accounts) || []).length + ' of ' + keys.length;
      },
      kind: 'multi',
      min: 1,
      options() {
        const keys = postAccountKeys();
        /* An empty control that says why is a fact and a missing control is a
           guess: the row is SHOWN, disabled, carrying its own reason. */
        if (!keys || !keys.length) {
          return [{
            v: '__none',
            lbl: 'No captured posts',
            disabled: true,
            reason: 'No post capture for ' + ws() + ' is in this dataset, so there is no account to '
              + 'filter by. The chip is shown rather than the row vanishing, because an empty control '
              + 'that says why is a fact and a missing control is a guess.',
          }];
        }
        return [{ v: '*', lbl: 'All ' + keys.length, all: true }].concat(
          keys.map((k) => ({ v: k.k, lbl: k.handle, pre: platformBrandGlyph(k.bp, 10) })),
        );
      },
    },
  ],

  /* B12 BUDGET — latest-posts. The count is the SIZE's, not a knob's:
       2x2 : a horizontal carousel of portrait tiles (thumb 4:5) · handle ·
             nowrap date · one metric. FOUR ARE VISIBLE, twelve are rendered;
             1–3 posts sit LEFT-ALIGNED at their real tile size
       1x2 : 2 stacked mini-cards (portrait thumb 88px + handle · date · metric)
     Overflow always routes to Content through the `+N more` affordance, so a
     truncated list is never silently truncated.

     WAVE-B-2 · THE 2x2 BUDGET CHANGED AND THIS RECORDS IT. It was FOUR tiles,
     all four visible at once, because a fixed grid can hold no more than it can
     show. The carousel separates the two numbers: the VISIBLE budget is
     unchanged at four (same tile, same 4:5 thumb, same two lines — B12 is a
     statement about what fits in 281.5×2 px of card, and none of that moved),
     while the RENDERED budget is CAROUSEL_TILES = 12, three swipes of it. The
     cost of the extra eight is bounded on both axes that matter: they are the
     same markup the four already were, and their covers go through the same
     4-deep warm queue rather than eight more simultaneous fetches. Twelve is
     three pages — enough that the strip is worth scrolling and few enough that
     `+N more` is still the honest door to the rest. */
  render(cfg, item) {
    /* SIX ABSENCES, NEVER ONE (FIX-U25-A extends the port's three to six).
       The four LANE states come first and each names its own gate: still
       loading, no bridge, no workspace, the read failed. Only past all four is
       `all` a real reading, and only then may a branch say anything about what
       the dataset holds. `all.length === 0` is "the capture set was read and
       holds no posts". An empty POOL under a non-empty set is "your filter
       matched nothing" — a filtered window, not missing data. Collapsing any of
       them would make a loading card, a closed bridge or a working filter all
       look like a broken collector. */
    const gate = postsLaneAbsent(item && item.size,
      'This widget reads the capture set’s most recent posts.');
    if (gate) return gate;
    const all = capturedPosts();
    if (!all) {
      return absentHere('captured posts',
        'This widget reads the capture set’s most recent posts. No post capture for ' + ws()
        + ' is in this dataset, so this is an absent class and not an empty filter.',
        { workspace: ws(), size: item && item.size, stampIso: datasetDate() });
    }
    if (!all.length) {
      return absentHere('captured posts',
        'The capture set for ' + ws() + ' was read and holds no posts, so there is nothing to show '
        + 'here. This is an empty capture set, not a failed reading and not a filter.',
        { workspace: ws(), size: item && item.size, stampIso: datasetDate() });
    }
    const pool = postsPool(cfg) || [];
    if (!pool.length) {
      return noData('No captured post matches this account filter.',
        'This is a filtered selection, not missing data and not a zero: ' + all.length
        + ' posts are captured, none of them from the accounts currently selected. Widen the filter '
        + 'in Edit widget to see them.',
        { size: item && item.size });
    }
    const size = (item && item.size) || '2x2';
    const list = pool.slice(0, budget(item, { '2x2': CAROUSEL_TILES, '1x2': 2 }, '2x2'));
    const rest = pool.length - list.length;
    /* WARM WHAT RENDERS, AND ONLY THAT. The pool is 60 deep and the slice is at
       most twelve; the 48 behind the `+N more` affordance are never fetched from
       this board, and the twelve go through a 4-deep queue rather than twelve
       simultaneous round trips (`warmPostCovers`). Requesting the warm from
       `render()` is the same lane deviation this file already carries for
       `ensurePostsLoaded()` — this template owns its own read — and it is
       idempotent per URL, so a repaint costs one array walk. */
    warmPostCovers(list.map((p) => p.coverUrl));
    const tiles = list.map(postTileHTML).join('');
    if (size === '1x2') {
      return '<div class="pstack">' + tiles + '</div>' + moreLink(rest, TO_CONTENT, 'captured posts');
    }
    /* MINIMUM-DATA: the track count stays at four so one, two or three posts sit
       LEFT-ALIGNED at their real tile size. Collapsing the grid would stretch a
       single post across half the board, which reads as emphasis the capture set
       did not ask for. */
    return postCarouselHTML(item, tiles, list.length)
      + moreLink(rest, TO_CONTENT, 'captured posts');
  },
});

/**
 * postCarouselHTML(item, tiles, count) — THE STRIP, at 2x2 (owner request,
 * wave B item 2: "the tile sizing is good; make the Posts strip a horizontal
 * carousel that scrolls left/right").
 *
 * APPLE ANALOG, and what each half of it is made of:
 *   · MOMENTUM + SNAP is the platform's, not ours: the strip is a real
 *     `overflow-x:auto` scroller with `scroll-snap-type:x mandatory`, so a
 *     trackpad swipe carries its own inertia and lands on a tile boundary. No
 *     JS scroll loop, no transform ladder, nothing to fight the OS with.
 *   · THE CHEVRONS are the pointer/keyboard affordance for the same motion, as
 *     delegated `data-action="posts-page"` buttons carrying the instance id and
 *     a direction. They are BUTTONS, so they are in the tab order and Enter
 *     works; `handlers.js`'s verb does the one `scrollBy` and nothing else.
 *
 * The strip is `tabindex="0"` and labelled as a group: a keyboard user reaches
 * it and the arrow keys scroll it natively, which is the same contract every
 * other horizontal scroller in this app keeps.
 *
 * `data-scroll-keep` is this card's own scroll identity — see `repaint()`, which
 * carries `scrollLeft` across the cover-warm repaints rather than snapping the
 * owner back to the first tile twelve times.
 */
function postCarouselHTML(item, tiles, count) {
  const iid = (item && item.iid) || '';
  const nav = (dir, glyph, label) => '<button class="pcar-nav ' + dir + '" type="button"'
    + ' data-action="posts-page" data-dir="' + dir + '"'
    + ' data-wid="' + escapeHtml(iid) + '" tabindex="-1" aria-hidden="true"'
    + ' title="' + escapeHtml(label) + '">' + glyph + '</button>';
  return '<div class="pcar-wrap">'
    + '<div class="pcar" data-scroll-keep="posts:' + escapeHtml(iid) + '" tabindex="0"'
      + ' role="group" aria-label="' + escapeHtml(count + ' captured posts, scrolls left and right')
      + '" style="--pn:4">' + tiles + '</div>'
    /* The chevrons are aria-hidden and out of the tab order ON PURPOSE: the
       strip itself is the focusable, labelled control and its arrow keys already
       do this, so announcing two more buttons for the same motion would be three
       ways to do one thing in the accessibility tree. They are a POINTER
       affordance — the visible edge cue that the strip continues. */
    + nav('prev', '‹', 'Scroll posts left')
    + nav('next', '›', 'Scroll posts right')
    + '</div>';
}

/**
 * `post:<i>` — ONE CAPTURED POST'S OWN RECORD, the ⓘ every tile on this lane
 * opens. PORTED FROM TODAY-REFINED.html:7113-7143 (`popContent`'s `post:`
 * branch).
 *
 * FIX-U25-G. Both templates on this lane emitted `data-pop="post:<i>"` and
 * NOTHING REGISTERED IT, so every tile was a button that opened onto nothing —
 * under an explicit on-face promise (`postTileHTML`'s aria-label ends "Show
 * capture detail", and this template's own note calls the caption "the first
 * thing in the tile's popover"). U-10's registry resolves an unregistered key to
 * `''` and `''` means the popover does not open at all, so the failure was
 * silent.
 *
 * It registers HERE rather than in `screens/today/pop-keys.js` because this file
 * owns the lane, the post shape and the image rule the last paragraph states —
 * `registerPopKeys` is an import-time registry precisely so a module can carry
 * its own words (the house `registerScreen()` side-effect pattern), and
 * `pop-keys.js` is not this unit's file.
 *
 * The artifact's last paragraph says thumbnails "are not wired into this board
 * yet". In this port they ARE wired, into three states, so the sentence states
 * the state this tile is actually in — the same three-way split `note()` counts.
 */
function postPop(rest) {
  const all = capturedPosts();
  /* The lane's own typed sentence, not `''`. An ⓘ that opens onto nothing is
     exactly the defect this registration fixes, and the pristine no-bridge /
     still-loading state is where a tile is most likely to be clicked first. */
  if (!all) {
    const gate = postsLaneNote('This tile’s post record is read from the capture set.');
    return gate ? popKicker('captured post') + popBody(gate) : '';
  }
  const p = all.filter((x) => String(x.i) === String(rest))[0];
  if (!p) return '';
  const value = exact(p.value);
  return popKicker(getPlatformMeta(p.bp).name + ' · ' + p.handle)
    + (p.caption ? popBody(p.caption) : popBody('This post carries no captured caption.'))
    + popMeta('published ' + pubLabel(p) + ' · headline figure '
      + (value === null ? NO_FIGURE_ARIA : value + ' ' + p.metric))
    /* FIX-U25-L · why no figure, in the reader's terms. "Not captured" was a
       claim about the collector that this board has no way to make. */
    + (value === null
      ? popMeta('THIS BOARD CANNOT TELL A ZERO FROM AN UNREAD LIKES COUNT. Views are absent for this '
        + 'capture, and the only path this card has to a likes count turns an unread value into 0 '
        + 'before it arrives — so a 0 here could be a real zero or no reading at all. A positive '
        + 'likes figure would be stated; an indistinguishable one is left unstated rather than '
        + 'printed as a number that may have been manufactured. Nothing is claimed about what the '
        + 'collector holds for this post.')
      : '')
    /* FIX-U25-F · the series line names the GATE, not the post. "This post has
       no capture history" would be a finding; "this board did not read it" is
       what is true. */
    + popMeta('WHETHER THIS POST CARRIES A CAPTURE SERIES IS NOT KNOWN HERE. The per-post capture '
      + 'series is a per-post read and this board does not make it, so no series is shown and none '
      + 'is claimed absent. This is an unasked question, not an empty answer, and no second point is '
      + 'invented from the headline figure to fake a change.')
    + popMeta(p.metric
      ? 'The headline stays on the metric this post’s capture led with (' + p.metric + '). Views, '
        + 'likes and comments are different measurements and are never added, ranked against each '
        + 'other, or filled in for one another.'
      : 'No metric is stated for this post, and none is substituted. Views, likes and comments are '
        + 'different measurements and are never added, ranked against each other, or filled in for '
        + 'one another — so an unstatable views figure is not replaced by a likes one.')
    + popMeta(postArtNote(postArt(p)));
}

registerPopKeys({ 'post:': postPop });

/* The per-size slice, declared after the registration so the budget table reads
   next to the block that documents it. */
function postsFor(cfg, item) {
  const pool = postsPool(cfg);
  if (!pool) return null;
  return pool.slice(0, budget(item, { '2x2': CAROUSEL_TILES, '1x2': 2 }, '2x2'));
}
