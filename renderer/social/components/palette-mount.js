// components/palette-mount.js — U-LC1 (Liquid Command) · THE PALETTE'S
// STABLE-NODE UPDATE PATH.
//
// WHY THIS EXISTS (live-QA send-back 2026-08-24, blocking defects 1/2/5).
//
//   The palette was composed into `#app.innerHTML` like every other screen, so
//   every keystroke destroyed and rebuilt the whole surface. Measured live:
//   TWO fresh `.pal-dialog` nodes per keystroke, a NEW SVG displacement filter
//   per node (`lgf-17 → 37 → 57 → 77` across four letters, because
//   components/glass.js's `glassScan()` mounts and generates a filter for every
//   `.lg[data-glass]` it has not seen), and an 85–120ms main-thread stall each
//   time — the "the search window flashes when I type" the owner reported. The
//   same mechanism froze the two-phase Escape: each phase timer's repaint cost
//   ~186ms, so a 60ms evaporate measured 245ms.
//
//   It also produced a STITCHED DOM that no single `commandPaletteHtml()` call
//   could ever return (send-back defect 2, mechanism isolated by
//   `docs/v5-redesign/CAMPAIGN-RECEIPTS/u-lc1-liveqa/mech-desync.cjs`): the
//   palette's `<input>` is `document.activeElement`, so core/islands.js's
//   IMPLICIT FOCUS ISLAND (T-ISL-4) re-adopted the LIVE input — value and all —
//   in place of the freshly-rendered one on every render. That is exactly right
//   for an ordinary uncontrolled field (it is what preserves the caret), but the
//   palette has one state transition where the STATE, not the user, owns the
//   field: the Escape-clear. The list cleared, the field did not, and Enter then
//   ran the wrong entry. Probe output, before: `inputSurvived:
//   'INPUT-BEFORE-ESC', focusIslandReadopted: true, val: 'mus', rows: 11`.
//
// WHAT THIS IS. The same "mount outside `#app` and swap only what changed"
// bracket the post drawer used before 1.9 removed it as unreachable, and for
// the same reason: a surface whose animation/material state must
// survive a repaint cannot live inside the wholesale innerHTML swap. The
// palette mounts into its own `#palette-root` on `document.body`; while it is
// open, the OVERLAY, the DIALOG, its mounted glass layers and its `<input>` are
// the same DOM nodes from open to close, and only the regions that actually
// changed are patched.
//
// Because the input node is never rebuilt, the focus island never has a fresh
// node to reconcile against, the caret/selection survive by node identity, and
// the ONE case where state must win over the live field — a programmatic query
// clear — is an explicit, named write (`_patchSearchRow` below), not an
// accident of which mechanism ran last.
//
// RENDERER LAW. This module does DOM work, which is why it is a component and
// not a view: `commandPaletteHtml()` stays a pure string function, this file
// never builds markup, and every string it parses came from that view already
// escaped. No new listener is added anywhere — the palette's interactions still
// route through app.js's delegated `data-action` dispatcher on `document`,
// which is why moving the surface out of `#app` changes nothing about them.
//
// THE PATCH CONTRACT (why this is a fixed region list and not a differ). The
// view emits a KNOWN, INVARIANT skeleton while the palette is open:
//
//   .pal-overlay > .pal-cluster > .pal-dialog
//   (optimize-16: .pal-satellites now lives inside .pal-search-row)
//   .pal-dialog  > .lg__content > [ .pal-search-row , .pal-hint ,
//                                   .pal-results-grow , .pal-foot ]
//
// Every one of those elements is ALWAYS present (`.pal-hint` and the filter-tab
// row render empty rather than absent, and `:empty` hides them in CSS), so the
// reconciliation is a fixed walk with no membership question to get wrong. A
// structural surprise — a missing region, a satellite count that does not match
// — falls back to a full re-mount, which is exactly today's behaviour and is
// therefore always safe.
//
// Nothing here is a general reconciliation layer, and nothing else may use it.

/** The mount point, created once and kept for the life of the window. */
const ROOT_ID = 'palette-root';

function _root() {
  let root = document.getElementById(ROOT_ID);
  if (!root) {
    root = document.createElement('div');
    if (!root || typeof root.querySelector !== 'function') return null;
    root.id = ROOT_ID;
    document.body.appendChild(root);
  }
  return root;
}

/**
 * The satellites are GLASS (`.lg[data-glass]`), so `glassScan()` has injected
 * five absolutely-positioned layer children into each one and stamped it with
 * `data-lg-id`. Rewriting the group's innerHTML would throw those away and mint
 * four new SVG filters on every scope change — the very cost this module
 * exists to remove. So the only things patched here are the two attributes that
 * actually carry state: the active class and `aria-pressed`. (optimize-16:
 * they are plain buttons in the search row now; the attribute-only patch
 * stays — it still keeps focus and hover stable across a keystroke.)
 */
function _patchSatellites(live, fresh) {
  if (!live || !fresh) return;
  const ls = live.querySelectorAll('.pal-sat');
  const fs = fresh.querySelectorAll('.pal-sat');
  if (ls.length !== fs.length) { live.innerHTML = fresh.innerHTML; return; }
  for (let i = 0; i < ls.length; i += 1) {
    const a = ls[i];
    const b = fs[i];
    if (a.className !== b.className) a.className = b.className;
    const pressed = b.getAttribute('aria-pressed');
    if (a.getAttribute('aria-pressed') !== pressed) a.setAttribute('aria-pressed', pressed);
  }
}

/**
 * The search row, surgically — because the `<input>` inside it is the ONE node
 * in this surface whose live state (value, caret, selection, focus) is
 * authoritative over the rendered string for most of its life.
 *
 * THE ONE EXCEPTION, and the whole of send-back defect 2: when the palette's
 * own state clears the query (the two-phase Escape's first phase, a scope
 * change that resets it), the rendered `value=` attribute is the truth and the
 * live field is stale. `fresh.value` is the parser-decoded attribute — i.e.
 * exactly `ctx.palette.query` — so a plain inequality is a complete and honest
 * test in BOTH directions: while typing, state was set FROM the field on the
 * same tick and the two agree (no write, no caret disturbance); on a
 * programmatic clear they disagree and state wins.
 */
function _patchSearchRow(live, fresh) {
  if (!live || !fresh) return;

  // Leading glyph — swaps to the scope's icon in scoped mode.
  const liveIcon = live.querySelector('.pal-search-icon');
  const freshIcon = fresh.querySelector('.pal-search-icon');
  if (liveIcon && freshIcon && liveIcon.innerHTML !== freshIcon.innerHTML) {
    liveIcon.innerHTML = freshIcon.innerHTML;
  }

  const input = live.querySelector('.pal-search-input');
  const freshInput = fresh.querySelector('.pal-search-input');
  if (input && freshInput) {
    const placeholder = freshInput.getAttribute('placeholder') || '';
    if (input.getAttribute('placeholder') !== placeholder) {
      input.setAttribute('placeholder', placeholder);
    }
    const want = freshInput.value || '';
    if (input.value !== want) {
      input.value = want;
      // Keep the ATTRIBUTE in step with the property. Nothing in the app reads
      // it, but a live-DOM probe does, and a node whose attribute says "mus"
      // while its value says "" is the same stitched-DOM confusion this fix is
      // about — one step further down.
      input.setAttribute('value', want);
      try {
        const n = want.length;
        if (typeof input.setSelectionRange === 'function') input.setSelectionRange(n, n);
      } catch (_) { /* selectionRange unsupported on this input type */ }
    }
    // aria-activedescendant is written HERE as well as in app.js's applyRestore
    // pass, because a palette-only repaint (an arrow step, a keystroke) never
    // reaches applyRestore at all — and the attribute has to keep moving with
    // the highlight or a screen reader is told the selection did not change.
    const ad = freshInput.getAttribute('aria-activedescendant');
    if (ad) {
      if (input.getAttribute('aria-activedescendant') !== ad) input.setAttribute('aria-activedescendant', ad);
    } else if (input.hasAttribute('aria-activedescendant')) {
      input.removeAttribute('aria-activedescendant');
    }
  }

  // The ghost-completion overlay is a plain sibling of the input inside
  // `.pal-input-wrap`; it may appear, change or vanish on any keystroke, and it
  // holds no state of its own, so it is replaced wholesale.
  const wrap = live.querySelector('.pal-input-wrap');
  const freshWrap = fresh.querySelector('.pal-input-wrap');
  if (wrap && freshWrap) {
    const oldGhost = wrap.querySelector('.pal-ghost');
    const newGhost = freshWrap.querySelector('.pal-ghost');
    if (oldGhost && !newGhost) oldGhost.remove();
    else if (!oldGhost && newGhost) wrap.appendChild(newGhost);
    else if (oldGhost && newGhost && oldGhost.outerHTML !== newGhost.outerHTML) oldGhost.replaceWith(newGhost);
  }
}

/**
 * A plain region: class list plus inner content. `.pal-results-grow` carries
 * the growth/retract one-shot animation classes, and assigning a DIFFERENT
 * className is precisely what (re)starts a CSS animation — which is the whole
 * point of the flag the view computes. An UNCHANGED className is left alone so
 * a running growth is never restarted mid-flight by an unrelated repaint.
 */
function _syncRegion(live, fresh) {
  if (!live || !fresh) return;
  if (live.className !== fresh.className) live.className = fresh.className;
  if (live.innerHTML !== fresh.innerHTML) live.innerHTML = fresh.innerHTML;
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE RESULTS SUBTREE IS KEYED — RE-FILM BLOCKING-1 / BLOCKING-2.
   ═══════════════════════════════════════════════════════════════════════════

   THE DEFECT. The first click on a result row did nothing (the second worked,
   and a synthetic `dispatchEvent` worked, which is what proves it was node
   identity and not the handler). Trace, `rowclick.json`: `mousedown` on
   `row#23` → the input's `focusout` → app.js's `setTimeout(_flushDeferredRender, 0)`
   → a full render → this module → `.pal-results-grow.innerHTML = …` → `mouseup`
   lands on `row#25`. A click event is only synthesized when mousedown and
   mouseup share a node; they no longer did. The filter tabs died of the exact
   same cause, being in the same subtree.

   WHY THE SUBTREE WAS REPLACED AT ALL, given `_syncRegion` compares first: the
   LIVE listbox carries state no rendered string ever contains — the liquid
   indicator writes `data-liquid` onto `.pal-listbox` and an inline transform
   onto `.pal-liquid`. So `live.innerHTML` NEVER equals `fresh.innerHTML`, and
   the comparison that was supposed to make an unchanged render free instead
   guaranteed a full subtree rebuild on EVERY render while the palette was open.

   THE FIX, and the property it buys. Rows and tabs reconcile by their own
   stable keys — `data-pal-key` (already emitted for exactly this reason: the
   liquid indicator needs a row identity that survives a filter change) and
   `data-scope`. A render whose content did not change now performs ZERO DOM
   mutations, so a repaint arriving between mousedown and mouseup is invisible
   to the browser's click synthesis. That is a stronger guarantee than
   suppressing this one focusout-scheduled repaint would have been: ANY
   repaint from ANY source is now safe mid-click, and the liquid indicator's
   own inline state stops being destroyed sixty times a minute.  */

/** The identity a child of the results subtree reconciles on. */
function _childKey(el) {
  if (!el || el.nodeType !== 1) return null;
  const k = typeof el.getAttribute === 'function' ? el.getAttribute('data-pal-key') : null;
  if (k) return `row:${k}`;
  const scope = el.dataset ? el.dataset.scope : null;
  if (scope) return `scope:${scope}`;
  // The empty-state notes: one per class shape, and stable across renders.
  return `cls:${el.className}`;
}

/** Sync only the attributes the VIEW owns; never the engine-written ones. */
const _PATCH_ATTRS = ['class', 'id', 'aria-selected', 'aria-pressed', 'aria-label', 'data-index'];

function _syncElement(live, fresh) {
  for (const name of _PATCH_ATTRS) {
    const want = fresh.getAttribute(name);
    const have = live.getAttribute(name);
    if (want === have) continue;
    if (want == null) live.removeAttribute(name);
    else live.setAttribute(name, want);
  }
  if (live.innerHTML !== fresh.innerHTML) live.innerHTML = fresh.innerHTML;
}

/**
 * Keyed, in-place reconcile of one container's element children.
 *
 * `skip` names a child that belongs to the LIVE tree only and must be left
 * exactly where it is — `.pal-liquid`, the indicator span the frozen
 * liquid-indicator engine drives. It is re-rendered in the fresh string too,
 * so the fresh copy is discarded rather than adopted.
 *
 * A matched child is patched WITHOUT being detached, and is moved only when it
 * is genuinely out of order — so the no-change case mutates nothing at all.
 */
function _reconcileChildren(live, fresh, skipClass) {
  const reusable = new Map();
  for (const child of live.children) {
    if (skipClass && child.classList && child.classList.contains(skipClass)) continue;
    const key = _childKey(child);
    if (key && !reusable.has(key)) reusable.set(key, child);
  }
  // Start after the skipped node so the indicator keeps its position as the
  // listbox's first child.
  let cursor = live.firstElementChild;
  while (cursor && skipClass && cursor.classList && cursor.classList.contains(skipClass)) {
    cursor = cursor.nextElementSibling;
  }
  for (const freshChild of Array.from(fresh.children)) {
    if (skipClass && freshChild.classList && freshChild.classList.contains(skipClass)) continue;
    const key = _childKey(freshChild);
    const match = key ? reusable.get(key) : null;
    if (match) {
      reusable.delete(key);
      _syncElement(match, freshChild);
      if (match === cursor) cursor = cursor.nextElementSibling;
      else live.insertBefore(match, cursor);
    } else {
      live.insertBefore(freshChild, cursor);
    }
  }
  // Anything still ahead of the cursor is a child the fresh render dropped.
  while (cursor) {
    const next = cursor.nextElementSibling;
    if (!(skipClass && cursor.classList && cursor.classList.contains(skipClass))) cursor.remove();
    cursor = next;
  }
}

function _patchResults(live, fresh) {
  if (!live || !fresh) return;
  if (live.className !== fresh.className) live.className = fresh.className;
  const liveInner = live.querySelector('.pal-grow-inner');
  const freshInner = fresh.querySelector('.pal-grow-inner');
  if (!liveInner || !freshInner) { _syncRegion(live, fresh); return; }
  if (liveInner.className !== freshInner.className) liveInner.className = freshInner.className;
  const liveTabs = liveInner.querySelector('.pal-filter-tabs');
  const freshTabs = freshInner.querySelector('.pal-filter-tabs');
  if (liveTabs && freshTabs) _reconcileChildren(liveTabs, freshTabs, null);
  const liveBox = liveInner.querySelector('.pal-listbox');
  const freshBox = freshInner.querySelector('.pal-listbox');
  if (liveBox && freshBox) {
    if (liveBox.className !== freshBox.className) liveBox.className = freshBox.className;
    _reconcileChildren(liveBox, freshBox, 'pal-liquid');
  }
}

/* ── The height change nobody should watch collapse to nothing ──────────────
   RE-FILM: typing that made the list TALLER replayed the `0fr → 1fr` growth
   keyframe, so the container fell to zero for a frame before growing —
   155 → 0 → … → 270, the same flash class the owner first reported. The
   keyframe is honest for exactly one transition (a container that really is
   empty growing out of the pill) and dishonest for every other, so the
   `justGrew` flag is now confined to that edge (components/command-palette.js)
   and a non-empty resize is animated HERE, from the height it actually has to
   the height it is about to have.

   This is possible only because the subtree is keyed now: a stable node has a
   measurable before-height. Reduced motion / the Instant skin resolve
   `--dur-pal-grow` to 0s and it is skipped entirely. */
const RESIZE_MIN_PX = 8;

function _readDurMs(prop) {
  try {
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
    const raw = String(getComputedStyle(document.documentElement).getPropertyValue(prop) || '').trim();
    if (!raw) return 0;
    const n = parseFloat(raw);
    if (!Number.isFinite(n)) return 0;
    // 1.9 F3: Instant's 0.001ms (and anything under a millisecond) is no motion.
    const ms = /ms\s*$/i.test(raw) ? n : n * 1000;
    return ms < 1 ? 0 : ms;
  } catch (_) { return 0; }
}

function _readEase(prop, fallback) {
  try {
    const raw = String(getComputedStyle(document.documentElement).getPropertyValue(prop) || '').trim();
    return raw || fallback;
  } catch (_) { return fallback; }
}

function _cancelResize(grow) {
  if (!grow || !grow.__saResize) return;
  try { grow.__saResize.cancel(); } catch (_) { /* already finished */ }
  grow.__saResize = null;
}

function _animateResize(grow, from) {
  if (!grow || !(from > 0) || typeof grow.animate !== 'function') return;
  // A one-shot entrance/exit keyframe owns the box for its whole beat — and a
  // stale `max-height` from a resize would fight it, so it is cancelled first.
  if (grow.className.indexOf('pal-results-grow--') !== -1) { _cancelResize(grow); return; }
  // CANCEL BEFORE MEASURING. `from` was read before the patch and is correctly
  // the height the eye currently sees — including a resize still in flight. The
  // TARGET must be the natural height, and a running animation's `max-height`
  // clamps `getBoundingClientRect()` to whatever it happens to be mid-flight.
  // Measured live (fast typing, `click.cjs`): consecutive keystrokes each read
  // the previous animation's clamped height as their target, so every ramp was
  // a no-op and the box snapped 122 → 270.5 the instant the last one released.
  _cancelResize(grow);
  let to = 0;
  try { to = grow.getBoundingClientRect().height; } catch (_) { return; }
  if (!(to > 0) || Math.abs(to - from) < RESIZE_MIN_PX) return;
  const dur = _readDurMs('--dur-slow');
  if (!(dur > 0)) return;
  try {
    grow.__saResize = grow.animate(
      [{ maxHeight: `${from}px` }, { maxHeight: `${to}px` }],
      { duration: dur, easing: _readEase('--ease-standard', 'ease'), fill: 'none' },
    );
  } catch (_) { /* WAAPI unavailable — the resize is simply instant */ }
}

/**
 * mountPaletteSurface(html)
 *
 * `html` is `commandPaletteHtml(ctx)` — '' when the palette is closed.
 *
 *   closed        → the root is emptied (the box-level exit travel has already
 *                   run by this point: app.js's `_transientBeforeRender()`
 *                   materializes the live `.pal-dialog` out BEFORE the repaint
 *                   that clears it, exactly as it did when the surface lived in
 *                   `#app`).
 *   first open    → a full mount; `glassScan()` (app.js's
 *                   `_transientAfterRender`) mounts the material and
 *                   `materializeIn` starts the arrival travel, once.
 *   already open  → the fixed-region patch above. The dialog node, its glass
 *                   layers and its input all survive.
 */
export function mountPaletteSurface(html) {
  // Guarded the same way `_q()` and every other DOM toucher in this codebase
  // is: the suites that drive app.js's real keyboard floor install a minimal
  // hand-rolled `document` shim with no element factory, and a repaint helper
  // must degrade to a no-op there rather than throwing out of a keydown.
  if (typeof document === 'undefined'
    || typeof document.createElement !== 'function'
    || typeof document.getElementById !== 'function'
    || !document.body) return;
  const root = _root();
  if (!root) return;
  if (!html) {
    if (root.firstChild) root.textContent = '';
    return;
  }
  const liveDialog = root.querySelector('.pal-dialog');
  if (!liveDialog) { root.innerHTML = html; return; }

  const tpl = document.createElement('div');
  tpl.innerHTML = html;
  const freshDialog = tpl.querySelector('.pal-dialog');
  if (!freshDialog) { root.innerHTML = html; return; }

  try {
    const grow = root.querySelector('.pal-results-grow');
    let heightBefore = 0;
    try { heightBefore = grow ? grow.getBoundingClientRect().height : 0; } catch (_) { heightBefore = 0; }
    _patchSatellites(root.querySelector('.pal-satellites'), tpl.querySelector('.pal-satellites'));
    _patchSearchRow(root.querySelector('.pal-search-row'), tpl.querySelector('.pal-search-row'));
    _syncRegion(root.querySelector('.pal-hint'), tpl.querySelector('.pal-hint'));
    _patchResults(grow, tpl.querySelector('.pal-results-grow'));
    _animateResize(grow, heightBefore);
  } catch (_) {
    // A structural surprise must never leave a half-patched dialog on screen:
    // fall back to the wholesale mount, which is what every render did before
    // this module existed.
    root.innerHTML = html;
  }
}

/** Test seam: the live dialog node, or null. Never used in app code. */
export function _livePaletteDialog() {
  if (typeof document === 'undefined') return null;
  const root = document.getElementById(ROOT_ID);
  return root ? root.querySelector('.pal-dialog') : null;
}
