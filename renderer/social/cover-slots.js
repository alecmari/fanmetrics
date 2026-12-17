// ---------------------------------------------------------------------------
// COVER SLOTS (154-6 A1)
//
// THE DEFECT THIS EXISTS TO KILL. Every cover that resolved used to arm an
// 80 ms debounce that ran a FULL app render() — 30 complete rebuilds and
// 13.6 s of main-thread work in 30 s of IDLE time on the Content route, for
// nothing but a handful of thumbnails swapping in.
//
// A cover placeholder is a leaf. When its fetch lands, the only thing that has
// to change is that leaf, so this module lets a view hand over the recipe for
// its own cover fragment and then re-runs THAT ONE fragment against the live
// DOM when the cover arrives. No render, no diff, no rebuild.
//
// HOW A VIEW USES IT (one line at the cover site):
//
//     function _art(row, ctx) { return coverSlot(rawUrl, () => _artInner(row, ctx)); }
//
// `coverSlot` stamps `data-cover-slot="csN"` onto the fragment's outermost tag
// and remembers the closure. `patchCoverSlots(url)` — called from the cover
// fetch's own .then — finds those nodes and replaces each with a freshly
// rendered fragment, which now reads the resolved value out of the same
// mediaCache object the closure captured.
//
// WHAT IS DELIBERATELY NOT TAGGED. Only fragments drawn while the cover is
// still IN FLIGHT get a slot: a resolved cover and a terminally failed one are
// final and will never be repainted, so their markup is left byte-identical to
// what it was before this change. `data:` covers are already drawable and
// never travel through the proxy at all.
//
// The registry is cleared by every full render (`resetCoverSlots()` in app.js's
// render()) and hard-capped besides, so it cannot outlive the DOM it describes.
// ---------------------------------------------------------------------------

// slot id -> { url, render }
const _slots = new Map();
let _seq = 0;

// A ceiling on live slots. One route paints tens of covers, not thousands; a
// cap this size can only be reached by a leak, and dropping the oldest entries
// costs at most a cover that repaints on the next render anyway.
const MAX_SLOTS = 400;

export function resetCoverSlots() {
  _slots.clear();
}

/**
 * pruneDetachedCoverSlots(root) → number of entries dropped.
 *
 * 154-4/154-6 B1 · THE REGION-SPLIT REPLACEMENT FOR THE BLANKET RESET.
 *
 * `resetCoverSlots()` was correct while render() replaced the WHOLE document
 * on every pass: every registered fragment was about to be destroyed, so
 * clearing the registry wholesale could not lose anything. Under the region
 * split that is no longer true — a route-only commit leaves the chrome's
 * campaign-strip cover standing, and a blanket reset would silently ORPHAN it:
 * the node is still on screen waiting for its thumbnail, but nothing in the
 * registry knows how to repaint it, so the cover would never arrive.
 *
 * This drops exactly the entries whose node has left the document and keeps
 * every entry whose node is still mounted — region-agnostic and exact, because
 * it asks the DOM rather than guessing from which region committed. Same
 * cheap `[data-cover-slot]` lookup patchCoverSlots() already performs.
 */
export function pruneDetachedCoverSlots(root) {
  const doc = root || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.querySelector !== 'function') return 0;
  let dropped = 0;
  for (const id of Array.from(_slots.keys())) {
    let el = null;
    try { el = doc.querySelector(`[data-cover-slot="${id}"]`); } catch (_) { el = null; }
    if (!el) { _slots.delete(id); dropped += 1; }
  }
  return dropped;
}

// Test/diagnostic seam: how many fragments are currently waiting on a cover.
export function coverSlotCount() {
  return _slots.size;
}

// Stamp the slot id onto the outermost tag of an HTML fragment. Returns the
// input unchanged when there is no leading tag to stamp (the caller then
// simply does not register the fragment — a missed repaint, never bad markup).
function _tagRoot(html, id) {
  const s = String(html);
  const tagged = s.replace(/^(\s*<[a-zA-Z][a-zA-Z0-9-]*)/, `$1 data-cover-slot="${id}"`);
  return tagged === s ? null : tagged;
}

/**
 * coverSlot(rawUrl, renderFragment) → HTML string
 *
 * `renderFragment` must be pure enough to be re-run later against the same
 * captured view-model + media cache; it is called once immediately, and again
 * for each cover that resolves for `rawUrl`.
 */
export function coverSlot(rawUrl, renderFragment, mediaCache) {
  const html = renderFragment();
  // A group may offer several candidate covers; the slot waits on every one
  // that is still in flight and repaints as each lands (the fallback too).
  const urls = (Array.isArray(rawUrl) ? rawUrl : [rawUrl])
    .filter((u) => u && typeof u === 'string' && !u.startsWith('data:'));
  if (!urls.length) return html;
  // Already settled (resolved or terminally failed) → nothing will repaint it.
  const open = urls.filter((u) => !(mediaCache && Object.prototype.hasOwnProperty.call(mediaCache, u)
    && mediaCache[u] !== 'pending'));
  if (!open.length) return html;
  _seq += 1;
  const id = `cs${_seq}`;
  const tagged = _tagRoot(html, id);
  if (tagged == null) return html;
  if (_slots.size >= MAX_SLOTS) {
    const oldest = _slots.keys().next();
    if (!oldest.done) _slots.delete(oldest.value);
  }
  _slots.set(id, { url: urls[0], urls, mediaCache, render: renderFragment });
  return tagged;
}

/**
 * patchCoverSlots(url, root) → number of fragments repainted.
 *
 * Replaces every live fragment waiting on `url` with its re-rendered self.
 * Slots whose node is gone (the route moved on) are dropped. Never throws —
 * a cover repaint is not allowed to take the app down.
 */
export function patchCoverSlots(url, root) {
  const doc = root || (typeof document !== 'undefined' ? document : null);
  if (!doc || !url) return 0;
  let patched = 0;
  for (const [id, slot] of Array.from(_slots)) {
    if (!(slot.urls || [slot.url]).includes(url)) continue;
    let el = null;
    try { el = doc.querySelector(`[data-cover-slot="${id}"]`); } catch (_) { el = null; }
    if (!el) { _slots.delete(id); continue; }
    let html;
    try { html = slot.render(); } catch (_) { _slots.delete(id); continue; }
    // Still waiting on another candidate (a group's fallback cover)? Keep the
    // slot alive and keep its tag on the repainted node.
    const stillOpen = (slot.urls || []).some((u) => u !== url && slot.mediaCache
      && (!Object.prototype.hasOwnProperty.call(slot.mediaCache, u) || slot.mediaCache[u] === 'pending'));
    const keep = stillOpen && !(slot.mediaCache && slot.mediaCache[url] && slot.mediaCache[url] !== 'pending' && slot.mediaCache[url] !== 'error');
    if (keep) { const t = _tagRoot(html, id); if (t != null) html = t; }
    try {
      el.outerHTML = String(html);
      patched += 1;
    } catch (_) { /* node detached mid-patch — drop it */ }
    // Settled (resolved, or every candidate failed): the slot is done.
    if (!keep) _slots.delete(id);
  }
  return patched;
}
