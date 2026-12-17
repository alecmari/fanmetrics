// ---------------------------------------------------------------------------
// RENDER REGIONS (154-4 / 154-6 B1)
//
// THE DEFECT THIS EXISTS TO KILL. app.js had ONE commit point —
// `app.innerHTML = ${shellHtml}${artistDrawerHtml}…` — and 83 render() call
// sites aimed at it. Every one of them destroyed and rebuilt the ENTIRE
// document: the topbar, the routed body, and all nine overlays, whatever had
// actually changed. Measured on the packaged build against a real-shape DB:
//
//   · one nav click       → 3–7 full-document rebuilds
//   · Content route       → 10.5 MB of innerHTML written
//   · a 1 Hz elapsed tick → a full rebuild every second, which annihilated
//                           100% of clicks that straddled it (mousedown landed
//                           on a node the swap deleted before mouseup)
//   · every overlay       → replayed its `modalin`/`ovfade` entrance on every
//                           unrelated swap (6 restarts measured)
//
// WHAT THIS IS. A three-region commit engine, generalised from two carve-outs
// this codebase had already grown for exactly this reason: the post drawer's
// keep-mounted slot (removed in 1.9 as unreachable) and renderRouteWorkbench's
// template-diff swap. Both say the same thing — *do not rewrite a node whose
// markup did not change* — and this module says it once, for the whole app.
//
// THE THREE REGIONS, and the rule for which one owns a surface:
//
//   'chrome'   the shell: topbar, primary nav, sub-bar, notice/banner slots,
//              the docked Journal column. Re-renders on route/nav/theme/shell
//              state. Owns the `#sa-route` host element as its body slot, so a
//              chrome commit necessarily carries the route body with it.
//   'route'    the routed screen body (`#sa-route`) AND that screen's own
//              `screens.overlays()` layer. Both are products of the SAME
//              screen render against the SAME ctx (see core/screens.js), so
//              they can never be in different regions without one of them
//              reading a ctx the other already moved past.
//   'overlays' every shell-level surface: artist drawer, Activity panel,
//              import modal, what's-new, compare tray + expanded, the `?`
//              sheet — plus the two surfaces that already mount OUTSIDE
//              `#app` on the same reasoning (command palette, scrape status
//              rail).
//
// TWO INDEPENDENT GATES, and it matters that they are independent:
//
//   1. DIRTY FLAGS decide what gets BUILT. `requestRender(['overlays'])` from
//      the 1 Hz activity ticker never calls the screen's render() at all, so a
//      ticking scrape does not pay to rebuild the Content body 30 times.
//   2. STRING DIFF decides what gets WRITTEN. A region that was rebuilt but
//      produced byte-identical markup is NOT assigned — no node is destroyed,
//      no entrance keyframe restarts, no click in flight is lost, no scroll
//      position is clamped, no cover slot is orphaned.
//
// Gate 2 is the one that makes a coarse gate 1 safe: over-marking a region
// costs string building, never a DOM swap. That is deliberate — a future
// author who is unsure which region a change belongs to should mark MORE, not
// fewer, and the diff will absorb it.
//
// rAF COALESCING. `scheduleCommit()` folds every request that arrives inside
// one frame into a single commit that runs before the browser paints, so a
// navigation's three renders (the immediate activation paint, the
// liquid-travel data commit, a cover tick landing in between) settle to ONE.
// `cancelScheduledCommit()` exists so the synchronous `render()` entry point
// can absorb a pending frame instead of committing twice.
//
// NO DOM AT IMPORT TIME. Everything here is pure or DOM-optional, so tests
// exercise the dirty-flag algebra and the diff without a document.
// ---------------------------------------------------------------------------

export const REGION_CHROME = 'chrome';
export const REGION_ROUTE = 'route';
export const REGION_OVERLAYS = 'overlays';

/** Canonical region order — also the DOM order the hosts are committed in. */
export const ALL_REGIONS = Object.freeze([REGION_CHROME, REGION_ROUTE, REGION_OVERLAYS]);

const _known = new Set(ALL_REGIONS);
const _dirty = new Set();

let _scheduled = null;
let _pendingCommit = null;

/**
 * markRegions(regions) — flag one or more regions as needing a rebuild.
 * Unknown names are ignored rather than thrown: a mis-typed region must not be
 * able to take the renderer down, and the census test below pins the spelling.
 */
export function markRegions(regions) {
  const list = Array.isArray(regions) ? regions : [regions];
  for (const r of list) {
    if (_known.has(r)) _dirty.add(r);
  }
  return _dirty.size;
}

/** markAllRegions() — the legacy `render()` posture: rebuild everything. */
export function markAllRegions() {
  for (const r of ALL_REGIONS) _dirty.add(r);
  return _dirty.size;
}

/** A snapshot of the dirty set. Does NOT clear — see clearRegions(). */
export function dirtyRegions() {
  return new Set(_dirty);
}

export function hasDirtyRegions() {
  return _dirty.size > 0;
}

/**
 * clearRegions() — drop every flag. Called by the commit pass AFTER it has
 * taken its snapshot, and never by a pass that bailed out (a render deferred
 * for a mid-interaction guard must keep its flags so the next one honours
 * them).
 */
export function clearRegions() {
  _dirty.clear();
}

/**
 * scheduleCommit(commit) — coalesce to one rAF-timed commit.
 *
 * The LAST function handed in wins, which is correct: they are all the same
 * commit closure in practice, and a later caller has strictly more state.
 * Returns true when this call armed the frame, false when it joined one that
 * was already armed (the coalescing signal the pin test reads).
 *
 * Without requestAnimationFrame (node:test, a headless shim) the commit runs
 * synchronously — the renderer must never silently stop painting.
 */
export function scheduleCommit(commit) {
  if (typeof commit !== 'function') return false;
  _pendingCommit = commit;
  if (_scheduled !== null) return false;
  if (typeof requestAnimationFrame !== 'function') {
    _pendingCommit = null;
    commit();
    return true;
  }
  _scheduled = requestAnimationFrame(() => {
    _scheduled = null;
    const fn = _pendingCommit;
    _pendingCommit = null;
    if (fn) fn();
  });
  return true;
}

/** True while a coalesced commit is armed for this frame. */
export function isCommitScheduled() {
  return _scheduled !== null;
}

/**
 * cancelScheduledCommit() — absorb a pending frame. The synchronous render()
 * entry point calls this before committing so the work is done ONCE, not once
 * now and again on the frame boundary.
 */
export function cancelScheduledCommit() {
  if (_scheduled !== null && typeof cancelAnimationFrame === 'function') {
    try { cancelAnimationFrame(_scheduled); } catch (_) { /* shim without cancel */ }
  }
  _scheduled = null;
  _pendingCommit = null;
}

// ── THE STRING DIFF ────────────────────────────────────────────────────────
// Keyed on the host ELEMENT, not on a region name, so a host that was itself
// replaced (a chrome commit rebuilds `#sa-route`) starts with a clean record
// automatically — there is no stale-key window to reason about.
let _committed = new WeakMap();

function _norm(html) {
  return html == null ? '' : String(html);
}

/**
 * wouldCommit(el, html) — would commitHost() actually write?
 *
 * The commit pass asks this BEFORE it harvests islands: harvesting DETACHES
 * nodes (core/islands.js), so it may only run for a region that is genuinely
 * about to be replaced, or the parked node has no fresh placeholder to be
 * reunited with and is simply gone.
 */
export function wouldCommit(el, html) {
  if (!el) return false;
  return _committed.get(el) !== _norm(html);
}

/**
 * commitHost(el, html) — assign innerHTML only when the markup changed.
 * Returns true when the DOM was actually written.
 */
export function commitHost(el, html) {
  if (!el) return false;
  const next = _norm(html);
  if (_committed.get(el) === next) return false;
  el.innerHTML = next;
  _committed.set(el, next);
  return true;
}

/**
 * noteHost(el, html) — record markup that reached the DOM by some other route.
 * Used for `#sa-route` after a chrome commit: the shell template carried the
 * route body inside it, so the route host is already correct and the next
 * route-only render must be able to see that.
 */
export function noteHost(el, html) {
  if (!el) return false;
  _committed.set(el, _norm(html));
  return true;
}

/**
 * resetCommitCache() — forget every recorded string. Called whenever the host
 * skeleton itself is rebuilt (boot, and the return trip from the loading
 * screen), so nothing is diffed against markup that belonged to a DOM that no
 * longer exists.
 */
export function resetCommitCache() {
  _committed = new WeakMap();
}

// ── perf U3 · CHROME NAVIGATION PATCH ───────────────────────────────────────
//
// Measured before this (harness on a cloned real profile): 100% of sidebar
// clicks rewrote `#sa-chrome` — the whole sidebar, toolbar, every glass
// capsule (re-mounted with new filter ids) and, because the shell template
// carries it, the route host too. The settled markup of two screens differed
// in exactly three places: the sidebar rows' own attributes (aria-current,
// tabindex, and the row action on Music/Explore), the header's data-nav
// freshness flag, and the toolbar title. Those are the NAVIGATION SLOTS.
//
// planChromePatch(prev, next) masks the slots in both templates. Equal masks
// mean every other byte is identical, so writing the slots' new values into
// the live nodes yields exactly the DOM a full write would have built (the
// parity test pins this). Unequal masks, a slot that is missing or repeated
// in the live DOM, or anything unexpected → null → the full write.
export const CHROME_ROUTE_SLOT = '<!--sa-route-slot-->';
// One alternation, scanned in document order:
//   1. the header's freshness attribute
//   2. a sidebar row's opening tag (identified by data-nav-id)
//   1a. <main>'s width policy (reading | workbench) — per route
//   1b. the artist switcher (#wscap) and its menu (#wsmenu), whole — an
//       org-scoped screen (Calendar, Files) relabels the pill "All artists"
//   1c. the sidebar's middle zone (Up next · Pinned), between the tablist
//       and the footer — artist-scoped, so it leaves on org-scoped screens
//   2b. a chrome island's freshness hash (the artist switcher's hash carries
//       the route, so its MARKUP is otherwise identical between two screens)
//   3. the toolbar title span (text is escaped, so `</span></span>` ends it)
const CHROME_SLOT_RE = /(<header class="tb" id="chrome" data-nav=")([^"]*)(")|(<main id="main-content" class="content" tabindex="-1" aria-label="Main content" data-width=")([^"]*)(")|<div id="(wscap)" class="sb-ws tb-nodrag">[\s\S]*?<\/button>\s*<\/div>|<div id="(wsmenu)" [\s\S]*?wsmenu-foot"[^>]*>[^<]*<\/p>\s*<\/div>\s*<\/div>|<\/button><\/nav>([\s\S]*?)<nav class="sb-foot"|( data-island-id="([^"]*)" data-island-hash=")([^"]*)(")|<button\b[^>]*?\sdata-nav-id="([^"]*)"[^>]*>|<button class="iconbtn" type="button" data-action="(history-back|history-forward)"[^>]*>|<span class="tb-title" data-nav-title>[\s\S]*?<\/span><\/span>/g;

const ISLAND_HASH_RE = / data-island-id="([^"]*)" data-island-hash="([^"]*)"/;

export function fillChromeSlot(tpl, routeHostHtml) {
  const i = tpl.indexOf(CHROME_ROUTE_SLOT);
  if (i < 0) return tpl;
  return tpl.slice(0, i) + (routeHostHtml || '') + tpl.slice(i + CHROME_ROUTE_SLOT.length);
}

function _chromeSlots(tpl) {
  const slots = [];
  const masked = String(tpl).replace(CHROME_SLOT_RE, (m, hPre, hVal, hPost, wPre, wVal, wPost, outerA, outerB, mid, iPre, iId, iVal, iPost, navId, histAction) => {
    if (hPre) { slots.push({ kind: 'nav', value: hVal, raw: m }); return `${hPre}@${hPost}`; }
    if (wPre) { slots.push({ kind: 'width', value: wVal, raw: m }); return `${wPre}@${wPost}`; }
    if (mid != null) { slots.push({ kind: 'mid', value: mid, raw: m }); return '</button></nav>@mid<nav class="sb-foot"'; }
    if (outerA || outerB) { slots.push({ kind: 'outer', id: outerA || outerB, raw: m }); return `@outer:${outerA || outerB}`; }
    if (iPre) { slots.push({ kind: 'island', id: iId, value: iVal, raw: m }); return `${iPre}@${iPost}`; }
    if (navId != null) { slots.push({ kind: 'row', id: navId, raw: m }); return `@row:${navId}@`; } // a comparison token, never markup
    if (histAction) { slots.push({ kind: 'hist', id: histAction, raw: m }); return `@hist:${histAction}@`; }
    slots.push({ kind: 'title', raw: m });
    return '@title';
  });
  return { masked, slots };
}

// The coarse slot: the sidebar's whole body. Settings hands the sidebar its
// own section list in place of the app nav, so entering or leaving Settings
// swaps the body — still never the toolbar, the glass plate or the route host.
// It ends where the workspace popover's own comment begins (layout/shell.js).
const SB_BODY_RE = /<div class="sb-body" data-sb-mode="[^"]*"[\s\S]*?(?=\s*<!-- Never a child of the sidebar)/;

function _splitBody(tpl) {
  const m = SB_BODY_RE.exec(tpl);
  if (!m) return null;
  return { body: m[0], rest: `${tpl.slice(0, m.index)}@sb-body${tpl.slice(m.index + m[0].length)}` };
}

/**
 * → { ops } when prev/next differ ONLY in navigation slots, else null. Fine
 * slots first (row attributes); failing that, the sidebar body as one slot.
 */
export function planChromePatch(prevTpl, nextTpl) {
  if (typeof prevTpl !== 'string' || typeof nextTpl !== 'string') return null;
  const fine = _planSlots(prevTpl, nextTpl);
  if (fine) return fine;
  const a = _splitBody(prevTpl);
  const b = _splitBody(nextTpl);
  if (!a || !b) return null;
  const coarse = _planSlots(a.rest, b.rest);
  if (!coarse) return null;
  if (a.body !== b.body) coarse.ops.unshift({ kind: 'body', raw: b.body });
  return coarse;
}

function _planSlots(prevTpl, nextTpl) {
  const a = _chromeSlots(prevTpl);
  const b = _chromeSlots(nextTpl);
  if (a.masked !== b.masked || a.slots.length !== b.slots.length) return null;
  const ops = [];
  const seenRows = new Set();
  for (let i = 0; i < b.slots.length; i += 1) {
    const s = b.slots[i];
    if (s.kind === 'row' || s.kind === 'hist') {
      const k = `${s.kind}:${s.id}`;
      if (seenRows.has(k)) return null; // a repeated id cannot be addressed
      seenRows.add(k);
    }
    if (s.raw === a.slots[i].raw) continue;
    if (s.kind === 'outer') {
      // An island whose markup differs only by its freshness hash keeps its
      // live node (and its glass mount); only the hash attribute moves.
      const ha = ISLAND_HASH_RE.exec(a.slots[i].raw);
      const hb = ISLAND_HASH_RE.exec(s.raw);
      if (ha && hb && ha[1] === hb[1]
        && a.slots[i].raw.replace(ISLAND_HASH_RE, '') === s.raw.replace(ISLAND_HASH_RE, '')) {
        ops.push({ kind: 'island', id: hb[1], value: hb[2], raw: hb[0] });
        continue;
      }
    }
    ops.push(s);
  }
  return { ops };
}

/** Test seam: drop all flags AND any armed frame AND the diff record. */
export function _resetRenderRegionsForTest() {
  cancelScheduledCommit();
  clearRegions();
  resetCommitCache();
}
