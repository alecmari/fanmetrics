// components/popover.js — THE ⓘ POPOVER. One node, one behaviour, whole product.
//
// Unit U-10 (overnight renderer port, W0-B).
// Contract: TODAY-REFINED.html:7014-7391 — "the only real implementation": one
// page-level `<div id="pop" hidden role="dialog" aria-label="Detail" tabindex="-1">`,
// `positionPop()` below-left with flip-above and a 12px clamp, HOVER PEEKS /
// CLICK PINS, delegated `pointerover`/`pointerout` with a 160 ms close delay,
// moving the cursor INTO the popover keeps it open, previews inert, drags
// suppress it, non-mouse pointer types excluded, and any scroll/resize that moves
// the anchor CLOSES it (unlike the cfg sheet, which follows).
//
// Converged from CONTENT-CALENDAR.html:2551 (`#popover`, hover + click-pin),
// CONNECTIONS' `.hz{cursor:help}` + native `title=`, SETTINGS' `row({helpTip})`
// and EXPLORE's `.tip::after{content:attr(data-tip)}` + `.ihint`. Four idioms,
// one component — the same argument register A6 makes about absence states. A
// native `title` cannot carry the method notes these surfaces owe the reader, it
// cannot be reached by keyboard, and it cannot be styled; that is why the cheap
// idiom converges up here rather than the rich one converging down.
//
// WHAT THIS COMPONENT IS FOR. Everything the elevation pass took off the canvas
// went into it: the evidence line, the rule text, the per-item capture windows,
// the "this is a mix of measurements, never one audience" sentence. The screen
// got shorter; the record did not get smaller. So the popover is not decoration —
// it is where a number's provenance lives, and a surface that cannot open it is a
// surface printing unprovenanced numbers.
//
// Renderer law: vanilla ESM, no `require`, no Node access, delegated events only,
// ZERO inline `on*` attributes. Copy comes from `popover-content.js`; this file
// owns geometry, lifecycle and input, and holds no copy of its own.
//
// ── THE HOST-COORDINATION CONTRACT (amendment, U-20 fourth pass) ─────────────
//
// U-10 originally bound `click` and Escape in CAPTURE phase on `document`, and
// Escape called `stopPropagation()`. Capture always precedes bubble, and every
// host screen's delegated dispatcher is a BUBBLE listener on `document`, so the
// popover always moved first and no host could ever express an ordering rule
// about it. Three contract behaviours were unreachable as a direct result:
//
//   · "a click that dismisses something is CONSUMED by the dismissal"
//     (TODAY-REFINED.html:8324-8327 samples `hadOpen` BEFORE `closePop()`).
//     A host sampling `isPopoverOpen()` in its own handler always read `false`,
//     because capture had already closed it — so a click that only meant to
//     dismiss a ⓘ ALSO fired the card's verb.
//   · "config sheet > popover" unwinding (:8266-8273). A host's Escape ladder
//     never ran while a popover was open: capture consumed the key first.
//   · "supersession before pop" (:8343). A host could not run its own preamble
//     for a ⓘ click at all.
//
// THE SEAM, restated so every host inherits the right behaviour with ZERO
// per-screen code:
//
//   1. THE ACTOR RUNS LAST. `click` and Escape are bound on `window` in BUBBLE
//      phase. `window` is the final node in the bubble path, AFTER every
//      `document`-level listener, so the ordering guarantee is STRUCTURAL — it
//      does not depend on which module happened to bind first. Every host
//      handler on `document` (or on any node below it) gets first refusal;
//      whatever the host did not consume, the popover unwinds itself. A screen
//      with no ladder needs no ORDERING code — but every screen that emits
//      `data-action="pop"` must still boot the engine once from its own mount
//      (idempotent `initPopover()`); see CQ-U20-2 for the screens still owing
//      that call. Nothing here binds unless initPopover() has run.
//   2. THE PRE-EVENT STATE IS PUBLISHED. A side-effect-free sampler on `window`
//      in CAPTURE phase — structurally the FIRST listener in the path — records
//      the popover's state before anything could change it.
//      `popoverWasOpenBefore(event)` reads it back, so a host computes the
//      artifact's `hadOpen` from a fact rather than from timing.
//   3. ESCAPE IS YIELDABLE, CLICK IS NOT. A host that calls
//      `stopPropagation()` on Escape is CLAIMING that rung of its own unwind
//      ladder, and the popover honours it (that is precisely how "sheet first"
//      becomes expressible). A click is different: the artifact's rule that a
//      stray click dismisses an open popover is unconditional, and a host that
//      stops click propagation for an unrelated reason (an inner control that
//      does not want its click read as click-away — `geo-map-interactions.js`
//      does exactly this) must not be able to strand a popover open. So the
//      click sampler also arms a SAFETY NET: if the bubble actor never ran
//      and the same popover is still open when the dispatch is over, it is
//      dismissed after all. (1.9 Task 20 fix round: the net waits for a task,
//      setTimeout 0, not a microtask. For a trusted click the microtask
//      checkpoint runs after EACH listener, so a microtask net fired before
//      the actor and closed every open popover first: a second press on its
//      trigger closed and reopened it, and a press inside closed it.)
//
// Nothing about hover, geometry, pinning, inertness or content resolution
// changed. RECORDED DEVIATION (L1): none — this restores the artifact's own
// ordering, which the capture-phase binding had made unreachable.
//
// ── THE TOOLTIP (1.9 Plan B, Task 11; K7) ───────────────────────────────────
//
// A second, smaller job beside the ⓘ: initTips() draws the kit's tooltip
// bubble (components/kit/tooltip.js tipBubble) for any element carrying
// `data-tip` (and `data-tip-keys`, space-separated key caps; tip() writes
// both). A legacy `data-tip` with no keys is drawn whole as the label.
//   · It shows after TIP_HOLD_MS on a mouse hover, at once on a KEYBOARD
//     focus (:focus-visible) the person moved there themselves (the last key
//     was Tab, an arrow, Home or End), and never for touch or pen. Focus that
//     code returns (after Escape, Enter, Space or a press) shows nothing.
//   · It hides on pointer-out, focus-out, scroll, resize, any pointer press
//     and any key (Escape included), passively: it never calls
//     preventDefault or stopPropagation, takes no focus, and is never a layer
//     on the focus stack. A ⓘ, a dialog or a list keeps every key it had.
//   · One bubble, on <body> (#sa-tip, position: fixed), below the trigger
//     (flipped above when there is no room), clamped 12px inside the window.
//   · The control keeps its own name (aria-label, aria-keyshortcuts); the
//     bubble repeats it, so it is aria-hidden: tying it with
//     aria-describedby would read the name twice. While it shows, the
//     trigger's native `title` is set aside (restored on hide), so two
//     tooltips never show at once.
//   · A repaint that removes the trigger while the bubble shows removes the
//     bubble (a MutationObserver on <body>, live only while a bubble shows).
// initTips() is idempotent and booted once by app.js initSocialApp().
//
// ── PRESS-ONLY TRIGGERS AND THE FOCUS STACK (1.9 Plan B, Task 12; K6) ──────
//
// Spec K6: a source card "opens on press or the I key, never on hover"
// (ruling R68). A trigger carrying `data-pop-press` (the kit's sourceTrigger
// and figure-kit's infoTip, both through kit popPressAttrs) is never opened
// by a hover; a press, Enter, Space or the I key opens it. Every other
// [data-pop] trigger (the calendar and board chips) keeps its hover peek
// until Plan D moves its screen.
//   · A PRESSED-OPEN popover (the old "pinned" state, whichever trigger
//     opened it) is a NON-MODAL LAYER on the one focus stack
//     (core/focus-layers.js pushLayer, root #pop, opener the trigger). It is
//     popped on every close path: Escape, an outside press, scroll, resize,
//     another popover opening, a repaint that removes its trigger (a
//     MutationObserver on <body>, live only while a pressed popover is up),
//     keyboard focus leaving it, and resetPopoverState().
//   · ESCAPE, for a pressed popover, is the stack's: it calls the layer's
//     onClose and consumes the key, and focus goes back to the trigger. This
//     REPLACES rule 1 of the host contract above for Escape on a pressed
//     popover: the window-bubble Escape actor stands down while the popover
//     is a layer (one press, one close), and a host's own document-level
//     Escape no longer gets first refusal ahead of it. That is safe because a
//     pressed popover is now always the top-most thing it can be: any press
//     outside it closes it, so the only surface it can share the screen with
//     is the one its trigger sits in (a sheet), and the top-most closes first.
//     A hover peek is never a layer and never takes focus; the window actor
//     still closes it, as before.
//   · TAB is the stack's too. Inside a modal surface the stack moves Tab from
//     the popover back beside its trigger; on a plain page Tab is the
//     browser's. Either way focus leaves the trigger, and a pressed popover
//     closes when keyboard focus moves outside it and its trigger (a focusin
//     after a key; a focus that follows a press is left to the click actor so
//     popoverWasOpenBefore(click) stays truthful). The card has no controls
//     of its own, so this is the menu's rule.
//   · THE I KEY, Enter and Space are read in the window-capture keydown
//     sampler, the first listener any key meets: on a focused data-pop-press
//     trigger (Enter and Space only when it is not a native button or link,
//     which click by themselves) the key toggles its card and is stopped
//     there, so app.js's Lens shortcut on I, and the D-38 Enter/Space
//     activation, do not also run. I on a focused [data-row] opens the first
//     [data-row-trigger][data-pop-press] inside it, and Escape gives focus
//     back to the row (1.9 Plan D Task 15a; Enter and Space on a row are
//     untouched). Any other key, or I with focus anywhere else (a field
//     included), passes untouched.
//   · A SOURCE CARD comes through the same content contract: the engine
//     registers the "src:" prefix and builds components/kit/source-card.js
//     sourceCard() from the screen's popover context (ctx.sourceCards[id], an
//     object or a Map, or ctx.sourceCard(id)). The node shows it bare
//     (#pop[data-pop-card]: the card is its own opaque plane, 11-popover.css)
//     and the card's own CSS motion runs instead of the glass travel.
//
// ── PANELS: A POPOVER WITH CONTROLS (1.9 Plan B, Task 20) ───────────────────
//
// The top bar's Custom range (date fields, Apply) and freshness list (Capture
// buttons) are popovers with controls. Their content's root carries
// `data-pop-panel` and the source card's plane class (`kit-source-card`), and
// a key registered with registerPopKeys builds it, like "src:". For a panel:
//   · The node shows it bare, as a card (data-pop-card="panel").
//   · Its layer is `modal: 'inside'` with its own Tab (panelTab): Tab moves
//     between its controls; past the last one (Shift: before the first) it
//     closes and focus moves on beside its trigger.
//   · Opened from the keyboard, focus moves in: the `[data-pop-focus]`
//     control, else the first control, else the panel's tabindex=-1 heading.
//   · A press inside it is not a press outside. A control marked
//     `data-pop-close` (or the old `.pact`) closes it as its action runs;
//     any other control leaves it open (its handler closes it when done).
//   · Escape is the stack's, as for every pressed popover.
//   · While it is open the node's name is the panel's title (aria-labelledby).
import { popContent, registerPopKeys, hasPopKey } from './popover-content.js';
import { pushLayer, popLayer, updateLayer, focusRing } from '../core/focus-layers.js';
import { sourceCard, SOURCE_POP_PREFIX } from './kit/source-card.js';
import { initGlass, mountGlass, glassScan, glassSettle } from './glass.js';
import { materializeIn, materializeOut, interrupt as interruptTravel } from './materialize.js';
import { tipBubble } from './kit/tooltip.js';
import { nodesFromMarkup } from '../core/markup-nodes.js';

// ── CONSTANTS, ALL FROM THE CONTRACT ─────────────────────────────────────────
const POP_ID = 'pop';
/** positionPop's `M` — the viewport margin the box may never cross. :7312 */
const EDGE = 12;
/* L13 (POLISH ITER-1, B256/B233-anchor) · ONE GAP, AND A BEAK.
 *
 * MEASURED before, live at 1440×900: the ⓘ popover opened 8px below its trigger
 * (trigger bottom 168 → `#pop` top 176) with `arrow:false`; Explore's
 * `.xq-chippop` opened 21px below its chip (chip bottom 211 → pop top 232), also
 * with no pointer. One transient plane, two gap values, zero anchoring — against
 * DESIGN-STANDARD §1.4, which requires a summoned surface to "anchor to and
 * point at its trigger".
 *
 * The gap is now the 6px system value on both, and this module writes the beak
 * geometry the CSS recipe in 96-glass.css draws: `data-beak` names the side the
 * trigger is on (so the surface points BACK at it, and the flip-above case
 * flips the beak with it), and `--beak-pos` is the trigger's centre expressed in
 * the surface's own coordinate space, clamped in CSS so it can never ride onto
 * the corner radius. */
const GAP = 6;
/** pointerout → close delay. The number the contract names. :7379 */
const HOVER_CLOSE_MS = 160;
/* THE FADE-OUT before the node is actually hidden and emptied — the artifact's
 * 130 ms (:7348) — is GONE as a number. U5.7 replaced the opacity fade with a
 * coupled scale/diffusion/refraction/shadow travel back to the trigger, and its
 * duration is the --dur-overlay-close token, which is what makes the popover
 * obey the Calm/Lively/Instant profile axis and prefers-reduced-motion for the
 * first time. `materializeOut`'s onDone is now what hides and empties the node,
 * so there is no second clock to keep in sync with the first. */
/**
 * The trigger contract. Both halves (`data-action="pop"` + `data-pop`) are
 * required on every ⓘ, and every ⓘ still carries both — nothing here changes
 * for them. The selector itself matches on `[data-pop]` alone (2026-09-27
 * optimize-16 edit-mode): the board's size chip is a trigger for this SAME
 * engine (pop-keys.js's `sizemenu:<iid>`) but keeps `data-action="size"` —
 * its OWN delegated verb, asserted by a size-toggle test — rather than
 * `data-action="pop"`, which would make it indistinguishable from a plain ⓘ
 * to the board's own dispatcher. `[data-pop]` is the narrower, correct
 * contract: it is the attribute this engine actually reads (`openPopover`
 * takes `trigger.dataset.pop`), and every existing `data-pop` element in the
 * tree already carries `data-action="pop"` alongside it (audited: top-
 * movers/digest/head-to-head/geography/explore's ⓘ marks all pair the two),
 * so this widens what MATCHES the selector without changing WHICH elements
 * match it for any pre-existing trigger.
 */
const TRIGGER_SELECTOR = '[data-pop]';
/**
 * The port's generalisation of the artifact's `!t.closest('#dock')` guard
 * ("dock previews stay inert"). A dock preview is a picture OF a widget, not the
 * widget, so its ⓘ must not answer. Any surface that renders a preview of
 * something marks the preview `data-pop-inert` and inherits that behaviour
 * without this file learning that screen's ids. RECORDED DEVIATION (L1) —
 * mechanism translation, same behaviour.
 */
const INERT_SELECTOR = '[data-pop-inert]';
/** A trigger that opens on a press, Enter, Space or I only, never on hover (R68). */
const PRESS_ATTR = 'data-pop-press';
/** The source card's root class (components/kit/source-card.js). */
const CARD_SELECTOR = '.kit-source-card';
/** A panel: content with controls of its own (see "PANELS" in the header). */
const PANEL_SELECTOR = '[data-pop-panel]';
/** A control inside the popover whose press also closes it (its action moves on). */
const CLOSER_SELECTOR = '.pact, [data-pop-close]';

let _node = null;
let _booted = false;
let _for = null;            // the trigger the open popover belongs to
let _pinned = false;        // click-pinned (hover cannot close it)
let _suppressed = false;    // a drag is in progress
let _ctx = null;            // whatever the screen handed us for key resolution
let _hoverTimer = null;
let _layer = null;          // the focus-stack layer of a pressed-open popover
let _detach = null;         // watches for a repaint that removes that trigger
let _lastInput = null;      // 'key' | 'pointer': what moved focus last

/* `_hideTimer` and this module's own `reducedMotion()` are GONE (U5.7). Both
 * existed to run the opacity fade-out by hand; the travel now owns its own
 * clock (--dur-overlay-close) and materialize.js reads
 * prefers-reduced-motion in the one place the decision belongs, so a second
 * copy of that check here could only drift out of agreement with it. */

/* A drag suppresses the popover. Two sources, because there are two kinds: the
 * board's own widget drag (a screen calls setPopoverSuppressed) and the glass
 * engine's slider drag, which already stamps the root. */
function dragging() {
  if (_suppressed) return true;
  if (typeof document === 'undefined' || !document.documentElement) return false;
  return document.documentElement.hasAttribute('data-dragging');
}

// ── MOUNT ────────────────────────────────────────────────────────────────────

/**
 * The node. `hidden` from birth, on `<body>` so it survives every `#app`
 * re-render, `role="dialog"` + `tabindex="-1"` so Escape has somewhere to return
 * focus from, and `aria-label="Detail"` — the contract's own wording.
 */
function ensureNode() {
  if (typeof document === 'undefined' || !document.body) return null;
  if (_node && _node.isConnected) return _node;
  let el = document.getElementById(POP_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = POP_ID;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Detail');
    el.setAttribute('tabindex', '-1');
    el.hidden = true;
    document.body.appendChild(el);
  }
  _node = el;
  skinAsGlass(el);
  return el;
}

/* Z3 OVERLAY GLASS. The popover is a modal-tier overlay carrying the densest
 * small text in the product, so it takes `.lg--overlay`'s plate — the same
 * material the anchored menu takes (U-11), through the same `.pop .lg
 * .lg--overlay` triple the contract writes.
 *
 * Skinned ONCE, at mount, and settled after every unhide: the node is built while
 * `hidden` at 0x0, so the engine has no box to measure until it is shown. That is
 * precisely what `glassSettle()` is for.
 *
 * Every step is defensive. A popover must never fail to open because a decoration
 * failed — without glass it falls back to the opaque `#pop` surface in
 * `11-popover.css`, which is fully readable on its own. */
const GLASS_CLASSES = ['pop', 'lg', 'lg--overlay'];
let _glassBooted = false;

function skinAsGlass(el) {
  if (!el || el.dataset.popGlass) return;
  try {
    if (!_glassBooted) { initGlass(); _glassBooted = true; }
    const content = document.createElement('div');
    content.className = 'lg__content';
    el.appendChild(content);
    el.classList.add(...GLASS_CLASSES);
    el.setAttribute('data-glass', '');
    el.dataset.popGlass = '1';
    mountGlass(el);
    glassScan();
  } catch (_) {
    // Material unavailable. The opaque surface is the fallback and is enough.
  }
}

/** The slot the body goes in: the glass content layer if skinned, else the node. */
function bodySlot(el) {
  if (!el) return null;
  const content = el.querySelector(':scope > .lg__content');
  return content || el;
}

// ── POSITION ─────────────────────────────────────────────────────────────────

/**
 * positionPop, ported verbatim (TODAY-REFINED.html:7311-7321). Below-left of the
 * anchor; if it would cross the right edge it slides left; if it would cross the
 * bottom it FLIPS ABOVE. Measured at natural size first, because a box that has
 * already been clamped measures its clamp, not itself.
 */
export function positionPopover(trigger) {
  const el = _node;
  if (!el || !trigger || typeof trigger.getBoundingClientRect !== 'function') return;
  const r = trigger.getBoundingClientRect();
  el.style.left = '0px';
  el.style.top = '0px';
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = Math.round(r.left);
  let top = Math.round(r.bottom + GAP);
  if (left + w > vw - EDGE) left = Math.max(EDGE, vw - EDGE - w);
  let flipped = false;
  if (top + h > vh - EDGE) {
    top = Math.max(EDGE, Math.round(r.top - GAP - h));
    flipped = true;
  }
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  // The beak points back at the trigger: 'up' when the box hangs below it,
  // 'down' when it flipped above. The offset is the trigger's CENTRE relative
  // to the box's own left edge; CSS clamps it away from the corners.
  el.setAttribute('data-beak', flipped ? 'down' : 'up');
  el.style.setProperty('--beak-pos', `${Math.round(r.left + r.width / 2 - left)}px`);
}

// ── OPEN / CLOSE ─────────────────────────────────────────────────────────────

/**
 * openPopover(trigger) — resolves the trigger's `data-pop` key through the
 * registry and shows the node.
 *
 * AN EMPTY BODY OPENS NOTHING. `popContent` returns `''` for an unregistered key,
 * a vanished entity or an empty method note, and this returns `false` on all
 * three. There is no "no detail available" state, because that sentence would be
 * a claim about a surface that has nothing to say (L2).
 */
export function openPopover(trigger) {
  const el = ensureNode();
  if (!el || !trigger || !trigger.dataset) return false;
  const key = trigger.dataset.pop || '';
  const html = popContent(key, _ctx);
  if (!html) return false;
  closePopover(true);
  const slot = bodySlot(el);
  slot.innerHTML = html;
  const isPanel = !!(slot.querySelector && slot.querySelector(`:scope > ${PANEL_SELECTOR}`));
  const isCard = key.startsWith(SOURCE_POP_PREFIX) || isPanel;
  if (isCard) el.setAttribute('data-pop-card', isPanel ? 'panel' : 'source');
  else el.removeAttribute('data-pop-card');
  nameFromPanel(el, slot);
  el.hidden = false;
  if (!isCard) { try { glassSettle(); } catch (_) { /* material optional */ } }
  positionPopover(trigger);
  _for = trigger;
  if (trigger.setAttribute) trigger.setAttribute('aria-expanded', 'true');
  /* `.on` is now a STATE class, not an animation trigger: it carries the resting
   * opacity the surface lands on once materialize.js hands the inline overrides
   * back to the cascade. It is applied on the same tick as the unhide — the old
   * rAF hop existed only to give a CSS transition a start frame to interpolate
   * from, and a JS-driven travel has no such requirement. */
  el.classList.add('on');
  /* A source card is its own plane and carries its own entrance (the menu's:
   * scale .98 to 1 and a fade over --dur-fast from its anchor, a fade only on
   * Fades only, Instant and Reduce Motion; 13-kit-source-card.css), so the
   * glass travel stands aside for it. Flipped above, it grows from below. */
  if (isCard) {
    // A glass popover that closed before this one leaves its travel's end
    // state inline (scale and opacity 0): stop it and hand the node back to
    // the cascade, or the card would open invisible.
    try { interruptTravel(el); } catch (_) { /* motion optional */ }
    for (const p of ['transform', 'opacity', 'transform-origin', '--mat-op', '--mat-o']) el.style.removeProperty(p);
    el.removeAttribute('data-mat-fade');
    const card = slot.querySelector ? slot.querySelector(CARD_SELECTOR) : null;
    if (card && el.getAttribute('data-beak') === 'down') card.classList.add('kit-source-card--above');
    return true;
  }
  /* U5.7. The anchor is positionPopover's, not a second geometry: the surface is
   * already carrying `data-beak` + `--beak-pos`, and materialize.js reads that
   * pair in preference to the rect. The rect is passed for the fallback path
   * only (a surface with no beak). */
  try {
    materializeIn(el, trigger.getBoundingClientRect(), { trigger });
  } catch (_) {
    // Motion is a decoration; the popover must still be readable without it.
    el.style.removeProperty('transform');
    el.style.removeProperty('opacity');
  }
  return true;
}

/**
 * closePopover(immediate) → the trigger that was open, so Escape can return focus
 * to it (the artifact's `const t = closePop(); if (t && t.focus) t.focus();`).
 */
export function closePopover(immediate = false) {
  const el = _node;
  _pinned = false;
  dropLayer();
  unwatchDetach();
  if (!el) return null;
  if (el.hidden && !_for) return null;
  const was = _for;
  if (was && was.setAttribute) was.setAttribute('aria-expanded', 'false');
  _for = null;
  const hide = () => {
    if (_for) return;
    el.classList.remove('on');
    el.hidden = true;
    el.removeAttribute('data-pop-card');
    el.removeAttribute('aria-labelledby');
    const slot = bodySlot(el);
    if (slot) slot.innerHTML = '';
  };
  /* A source card leaves as a fade over --dur-fast (.is-closing), then the
   * node is hidden; `immediate` cuts it, for the same reasons as below. */
  if (el.hasAttribute('data-pop-card')) {
    const slot = bodySlot(el);
    const card = slot && slot.querySelector ? slot.querySelector(CARD_SELECTOR) : null;
    if (immediate || !card) { hide(); return was; }
    card.classList.add('is-closing');
    setTimeout(hide, cardOutMs(card));
    return was;
  }
  el.classList.remove('on');
  /* U5.7 · DISMISSAL REVERSES TO THE SAME SOURCE. `materializeOut` continues
   * from whatever the eye can currently see — including mid-arrival, where the
   * old `.on`-class fade produced a visible jump to opacity 1 before it could
   * start fading back down.
   *
   * `immediate` keeps the artifact's hard-cut semantics and now says WHY it is
   * a hard cut: every immediate caller (scroll, resize, drag-suppression, a
   * re-open superseding this one) is a case where the trigger's rect has moved
   * or is about to, and a reversal that travels back to a source which is no
   * longer there is worse than no reversal. */
  try {
    materializeOut(el, was && was.getBoundingClientRect ? was.getBoundingClientRect() : null, {
      trigger: was,
      instant: !!immediate,
      onDone: hide,
    });
  } catch (_) {
    hide();
  }
  return was;
}

/**
 * HOVER PEEKS, CLICK PINS — and a click on a hover-opened popover PINS it rather
 * than closing it. The artifact's comment is the specification: "closing there
 * would punish the natural gesture of moving in to read and then clicking to
 * keep."
 */
export function togglePopover(trigger) {
  if (_for === trigger) {
    if (_pinned) closePopover();
    else pin(trigger);
    return;
  }
  if (openPopover(trigger)) pin(trigger);
}

/* PRESSED OPEN: a non-modal layer on the focus stack (see the header). The
 * stack owns Escape (onClose, then focus back to the trigger) and Tab. */
function pin(trigger) {
  _pinned = true;
  const panel = openPanel();
  if (_layer == null) {
    try {
      _layer = pushLayer({
        root: () => _node,
        // A row trigger (out of the Tab order, decision 66) gives focus back
        // to its row, never to itself (SHARED-F M2).
        opener: (trigger.hasAttribute && trigger.hasAttribute('data-row-trigger') && trigger.closest && trigger.closest('[data-row]')) || trigger,
        // A panel holds Tab while focus is inside it, and Tab past its last
        // control closes it and moves on (panelTab); a card holds nothing.
        modal: panel ? 'inside' : false,
        ...(panel ? { tab: panelTab } : {}),
        onClose: () => { _layer = null; closePopover(); },
      });
    } catch (err) {
      _layer = null;
      if (typeof console !== 'undefined') console.error('[popover] pushLayer failed', err);
    }
  }
  watchDetach();
  // Opened from the keyboard, focus goes into a panel: its marked field, else
  // its first control, else its own heading.
  if (panel && _lastInput === 'key') enterPanel(panel);
}

// ── PANELS (1.9 Plan B, Task 20) ─────────────────────────────────────────────
// While a panel is open the node is named by the panel's own title (the
// panel's aria-labelledby), not "Detail"; closing, or any other content,
// takes the name back to "Detail".
function nameFromPanel(el, slot) {
  const panel = slot && slot.querySelector ? slot.querySelector(`:scope > ${PANEL_SELECTOR}`) : null;
  const by = panel && panel.getAttribute ? panel.getAttribute('aria-labelledby') : null;
  if (by) el.setAttribute('aria-labelledby', by);
  else el.removeAttribute('aria-labelledby');
}

function openPanel() {
  const slot = bodySlot(_node);
  return slot && slot.querySelector ? slot.querySelector(`:scope > ${PANEL_SELECTOR}`) : null;
}

function enterPanel(panel) {
  const stops = focusRing(panel, panel.ownerDocument || document);
  const target = panel.querySelector('[data-pop-focus]') || stops[0] || panel.querySelector('[tabindex="-1"]');
  if (target && typeof target.focus === 'function') {
    try { target.focus(); } catch (_) { /* detached */ }
  }
}

// The first tab stop after `node` in the page, outside the popover.
function stopAfter(node, doc) {
  if (!node || typeof node.compareDocumentPosition !== 'function' || !doc || !doc.body) return null;
  const all = focusRing(doc.body, doc);
  for (const el of all) {
    if (insidePopover(el)) continue;
    if (node.compareDocumentPosition(el) & 4) return el; // FOLLOWING
  }
  return null;
}

// The layer's own Tab (focus-layers `tab`): the browser moves between the
// panel's controls; past the last one (or before the first) the panel closes
// and focus moves on beside its trigger, as it does from a menu.
function panelTab(event, root) {
  const doc = (root && root.ownerDocument) || (typeof document !== 'undefined' ? document : null);
  if (!doc) return false;
  const stops = focusRing(root, doc);
  const active = doc.activeElement;
  const atEdge = !stops.length || (event.shiftKey ? active === stops[0] || stops.indexOf(active) === -1 : active === stops[stops.length - 1]);
  if (!atEdge) return false;
  if (event.preventDefault) event.preventDefault();
  const opener = _for;
  closePopover();
  const next = event.shiftKey ? opener : (stopAfter(opener, doc) || opener);
  if (next && typeof next.focus === 'function') {
    try { next.focus(); } catch (_) { /* detached */ }
  }
  return true;
}

function dropLayer() {
  if (_layer == null) return;
  const id = _layer;
  _layer = null;
  try { popLayer(id, { restoreFocus: false }); } catch (err) {
    if (typeof console !== 'undefined') console.error('[popover] popLayer failed', err);
  }
}

// A repaint that removes the trigger of a pressed popover closes it (and so
// pops its layer). Live only while a pressed popover is up.
function watchDetach() {
  if (_detach || typeof MutationObserver !== 'function' || typeof document === 'undefined' || !document.body) return;
  try {
    _detach = new MutationObserver(() => { if (_for && _for.isConnected === false) closePopover(true); });
    _detach.observe(document.body, { childList: true, subtree: true });
  } catch (_) { _detach = null; }
}

function unwatchDetach() {
  if (!_detach) return;
  try { _detach.disconnect(); } catch (_) { /* gone */ }
  _detach = null;
}

// The card's exit time, read from its computed animation (--dur-fast; a cut
// on Instant). 120 ms when it cannot be read.
function cardOutMs(card) {
  try {
    const v = String(getComputedStyle(card).animationDuration || '').split(',')[0].trim();
    const n = parseFloat(v);
    if (Number.isFinite(n)) return Math.max(0, v.endsWith('ms') ? n : n * 1000);
  } catch (_) { /* no layout */ }
  return 120;
}

/* THE KEYS OF A PRESS TRIGGER (see the header): I (no modifiers), and Enter
 * or Space on a trigger that is not a native button or link. Called from the
 * window-capture sampler, so it runs before app.js's Lens shortcut. */
function pressKey(e) {
  if (!e || e.defaultPrevented || e.repeat) return;
  const k = e.key;
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
  const isI = (k === 'i' || k === 'I') && plain;
  const isPress = (k === 'Enter' || k === ' ') && plain;
  if (!isI && !isPress) return;
  const t = e.target;
  if (!t || typeof t.hasAttribute !== 'function') return;
  if (!t.hasAttribute(PRESS_ATTR)) { if (isI) rowKey(e, t); return; }
  if (typeof t.closest === 'function' && t.closest(INERT_SELECTOR)) return;
  if (isPress && (t.tagName === 'BUTTON' || t.tagName === 'A')) return;
  e.preventDefault();
  e.stopPropagation();
  togglePopover(t);
}

/* I ON A ROW (1.9 Plan D Task 15a): a focused [data-row] that is not itself a
 * press trigger opens the first [data-row-trigger][data-pop-press] inside it
 * (the kit's sourceTrigger({ inRow: true }), out of the Tab order). The row
 * keeps focus and is the layer's opener, so Escape brings focus back to the
 * row, not the trigger. Enter and Space on a row are the row's own (its
 * action, Peek) and never reach here. */
function rowKey(e, row) {
  if (!row.hasAttribute('data-row') || typeof row.querySelector !== 'function') return;
  if (typeof row.closest === 'function' && row.closest(INERT_SELECTOR)) return;
  const trigger = row.querySelector(`[data-row-trigger][${PRESS_ATTR}]`);
  if (!trigger) return;
  e.preventDefault();
  e.stopPropagation();
  togglePopover(trigger);
  if (_for === trigger && _layer != null) {
    try { updateLayer(_layer, { opener: row }); } catch (err) {
      if (typeof console !== 'undefined') console.error('[popover] updateLayer failed', err);
    }
  }
}

// The cards of the open sheets (components/sheet-host.js), kept apart from
// the screen's context so a screen that sets its context while a sheet is up
// never drops the sheet's cards, and closing a sheet never puts back a stale
// context (SHARED-F I3). A Map, or null when no sheet is open.
let _sheetCards = null;

/** setSheetCards(map): the sheet host's merged cards, or null. */
export function setSheetCards(m) { _sheetCards = m instanceof Map && m.size ? m : null; }

// The "src:" prefix: a source card from an open sheet first, then from the
// screen's popover context.
function sourceCardFor(id, ctx) {
  if (!id) return '';
  let facts = _sheetCards ? _sheetCards.get(id) || null : null;
  if (!facts && ctx && typeof ctx === 'object') {
    if (typeof ctx.sourceCard === 'function') facts = ctx.sourceCard(id);
    else if (ctx.sourceCards instanceof Map) facts = ctx.sourceCards.get(id);
    else if (ctx.sourceCards && typeof ctx.sourceCards === 'object'
      && Object.prototype.hasOwnProperty.call(ctx.sourceCards, id)) facts = ctx.sourceCards[id];
  }
  return facts && typeof facts === 'object' ? sourceCard({ ...facts, id, inline: false }) : '';
}

function registerSourceCards() {
  try {
    if (!hasPopKey(SOURCE_POP_PREFIX)) registerPopKeys({ [SOURCE_POP_PREFIX]: sourceCardFor });
  } catch (err) {
    if (typeof console !== 'undefined') console.error('[popover] source cards not registered', err);
  }
}

export function isPopoverOpen() { return _for != null; }
export function isPopoverPinned() { return _for != null && _pinned; }
export function popoverAnchor() { return _for; }

// ── PRE-EVENT STATE (the host-coordination contract, point 2) ────────────────
//
// Keyed by the DOM Event object, so a record dies with the event it describes
// and two events can never be confused for one another. A WeakMap because
// nothing here may keep an Event (and through it a whole DOM subtree) alive.
const _seen = typeof WeakMap === 'function' ? new WeakMap() : null;

/** Record the popover's state as it was BEFORE this event reached anyone. */
function sampleEvent(e) {
  if (!_seen || !e || typeof e !== 'object') return null;
  let rec = _seen.get(e);
  if (rec) return rec;
  rec = { wasOpen: _for != null, anchor: _for, handled: false };
  _seen.set(e, rec);
  return rec;
}

function recordOf(e) { return (_seen && e && typeof e === 'object' && _seen.get(e)) || null; }

/**
 * popoverWasOpenBefore(event) — was a popover open when this event STARTED?
 *
 * The one primitive a host needs to honour "a click that dismisses something is
 * consumed by the dismissal" (TODAY-REFINED.html:8324) without depending on
 * listener order. Falls back to the live state for an event this component
 * never saw (a synthetic call, or a handler invoked directly by a test), which
 * is the same answer the old timing-based read gave in that case.
 */
export function popoverWasOpenBefore(event) {
  const rec = recordOf(event);
  return rec ? rec.wasOpen : _for != null;
}

/** The screen's data handle. Handed to every builder; never read here. */
export function setPopoverContext(ctx) { _ctx = ctx; }
export function getPopoverContext() { return _ctx; }

/** A drag suppresses hover peeks. The board calls this around its own drag. */
export function setPopoverSuppressed(on) {
  _suppressed = !!on;
  if (_suppressed) { clearTimeout(_hoverTimer); closePopover(true); }
}

// ── INPUT ────────────────────────────────────────────────────────────────────

function triggerFrom(target) {
  if (!target || typeof target.closest !== 'function') return null;
  const t = target.closest(TRIGGER_SELECTOR);
  if (!t || t.closest(INERT_SELECTOR)) return null;
  return t;
}

function insidePopover(target) {
  return !!(target && typeof target.closest === 'function' && _node && target.closest(`#${POP_ID}`));
}

/**
 * initPopover() — idempotent. Mounts the node, registers the "src:" source
 * card key, and binds the ten delegated listeners (two hover, two pre-event
 * samplers (the key sampler also reads a press trigger's I, Enter and Space),
 * the pointer note, the focus-leave close, two actors, scroll + resize).
 * Safe to call from every screen's boot; it binds once.
 */
export function initPopover() {
  if (typeof document === 'undefined') return null;
  const el = ensureNode();
  registerSourceCards();
  if (_booted) return el;
  _booted = true;

  /* HOVER IN. Pinned wins, a drag suppresses, and a non-mouse pointer type never
   * peeks — a touch "hover" is a tap that has not landed yet, and peeking on it
   * makes the ⓘ fire twice for one gesture. */
  document.addEventListener('pointerover', (e) => {
    if (_pinned || dragging()) return;
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (insidePopover(e.target)) { clearTimeout(_hoverTimer); return; }  // reading it keeps it
    const t = triggerFrom(e.target);
    if (!t) return;
    if (t.hasAttribute && t.hasAttribute(PRESS_ATTR)) return;  // R68: press only, never on hover
    clearTimeout(_hoverTimer);
    if (_for !== t) openPopover(t);
  });

  /* HOVER OUT, on a 160 ms delay, and the delay is the whole design: the gap
   * between the ⓘ and the box it opened is dead space the cursor must cross, and
   * closing on the first pointerout would make the popover unreachable. Moving
   * INTO the popover, or back onto its own trigger, cancels the close outright. */
  document.addEventListener('pointerout', (e) => {
    if (_pinned || !_for) return;
    const fromTrigger = triggerFrom(e.target);
    const fromPop = insidePopover(e.target);
    if (!fromTrigger && !fromPop) return;
    const to = e.relatedTarget;
    if (to && typeof to.closest === 'function'
      && (to.closest(`#${POP_ID}`) || to.closest(TRIGGER_SELECTOR) === _for)) return;
    clearTimeout(_hoverTimer);
    _hoverTimer = setTimeout(() => { if (!_pinned) closePopover(); }, HOVER_CLOSE_MS);
  });

  /* THE SAMPLER. `window`, CAPTURE phase — structurally the FIRST listener any
   * event meets, before a host could open, close or toggle anything. It has NO
   * side effects on the popover: it only writes the pre-event record that
   * `popoverWasOpenBefore(event)` reads back.
   *
   * For a CLICK it also arms the safety net described in point 3 of the header:
   * the actor below is the last listener in the path, so a host that stops
   * propagation mid-flight would otherwise leave an open popover stranded on
   * screen. The net fires on a task (setTimeout 0) — after the whole dispatch,
   * for a trusted click as for a synthetic one
   * — and refuses to act if the actor already ran, if the popover is already
   * closed (a host consumed the dismissal itself), or if the open popover is no
   * longer the one this event started with (a host opened a different one). */
  const armNet = (rec) => {
    if (!rec || !rec.wasOpen) return;
    if (typeof setTimeout !== 'function') return;
    setTimeout(() => {
      if (rec.handled) return;
      if (_for == null || _for !== rec.anchor) return;
      closePopover();
    }, 0);
  };
  window.addEventListener('click', (e) => { armNet(sampleEvent(e)); }, true);
  window.addEventListener('keydown', (e) => { sampleEvent(e); _lastInput = 'key'; pressKey(e); }, true);
  // Passive: notes that a pointer, not a key, is about to move focus.
  window.addEventListener('pointerdown', () => { _lastInput = 'pointer'; }, true);

  /* KEYBOARD FOCUS LEAVING A PRESSED POPOVER CLOSES IT (Tab on a plain page,
   * or the stack moving Tab inside a sheet). A focus that follows a press is
   * the click actor's to judge. */
  document.addEventListener('focusin', (e) => {
    if (!_pinned || !_for || _lastInput !== 'key') return;
    const t = e.target;
    if (!t || t === _for || insidePopover(t)) return;
    if (typeof _for.contains === 'function' && _for.contains(t)) return;
    closePopover();
  });

  /* CLICK. A ⓘ toggles; any OTHER delegated action supersedes an open popover; a
   * click that lands on nothing dismisses it. A click inside the popover is
   * inert — it is a reading surface with its own action pill.
   *
   * `window`, BUBBLE phase: LAST in the propagation path, so every host
   * dispatcher on `document` has already run and read a truthful
   * `popoverWasOpenBefore(event)` / `isPopoverOpen()`. */
  window.addEventListener('click', (e) => {
    const rec = recordOf(e);
    if (rec) rec.handled = true;
    if (insidePopover(e.target)) {
      const pact = e.target.closest && e.target.closest(CLOSER_SELECTOR);
      if (pact) closePopover(true);   // the action navigates; the anchor is gone
      return;
    }
    const t = triggerFrom(e.target);
    if (t) { togglePopover(t); return; }
    closePopover();
  });

  /* ESCAPE. `window`, BUBBLE phase — the LAST rung of every host's unwind
   * ladder. A screen with a deeper layer (the board's config sheet, which owns
   * focus) handles Escape on `document` and calls `stopPropagation()` when it
   * consumed that press; the event then never reaches here and one Escape never
   * dismisses two layers. A screen with no ladder does nothing and the popover
   * closes itself, exactly as before. `preventDefault()` only — a
   * `stopPropagation()` at `window` is vacuous and would misdescribe this as a
   * claim over the event. Focus returns to the trigger, which is why the node is
   * `tabindex="-1"` and the trigger is a real button. */
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !_for) return;
    // A pressed popover is a layer: the stack closes it (one press, one close).
    if (_layer != null) return;
    e.preventDefault();
    const t = closePopover();
    if (t && typeof t.focus === 'function') t.focus();
  });

  /* A POPOVER IS ANCHORED TO A RECT, SO ANYTHING THAT MOVES THE RECT CLOSES IT.
   * Capture phase catches scrolls in any inner container, not just the page. This
   * is the one behaviour where the popover and the config sheet deliberately
   * differ: the sheet FOLLOWS its widget, the popover closes. A box that has
   * drifted away from the number it explains is worse than no box. */
  window.addEventListener('scroll', () => { if (_for) closePopover(true); }, true);
  window.addEventListener('resize', () => { if (_for) closePopover(true); });

  return el;
}

/** Test teardown: unhook state (listeners are document-level and stay bound). */
export function resetPopoverState() {
  clearTimeout(_hoverTimer);
  dropLayer();
  unwatchDetach();
  _for = null;
  _pinned = false;
  _suppressed = false;
  _ctx = null;
  _lastInput = null;
  if (_node) { _node.hidden = true; _node.classList.remove('on'); _node.removeAttribute('data-pop-card'); }
}

/** Test seam: resetPopoverState(), and the next initPopover() mounts and binds again. */
export function __resetPopoverForTest() {
  resetPopoverState();
  _booted = false;
  _node = null;
}

// ── THE TOOLTIP ENGINE (Task 11; see the header) ─────────────────────────────

/** How long a mouse rests on a [data-tip] before its bubble shows. */
export const TIP_HOLD_MS = 450;
const TIP_ID = 'sa-tip';
const TIP_SELECTOR = '[data-tip]';

let _tipBooted = false;
let _tipFor = null;       // the trigger whose bubble shows
let _tipNode = null;
let _tipTitle = null;     // its native title, set aside while the bubble shows
let _tipPending = null;   // the trigger a hold is running for
let _tipTimer = null;
let _tipObserver = null;
let _tipLastKey = null;   // the last key pressed (null after a press or a focus)

// Keys a person moves focus with. Focus that follows any other key (Escape,
// Enter, Space) or a press was put there by code, and shows no bubble.
const TIP_MOVE_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

function tipTriggerFrom(target) {
  if (!target || typeof target.closest !== 'function') return null;
  const t = target.closest(TIP_SELECTOR);
  if (!t || t.closest(INERT_SELECTOR)) return null;
  return t;
}

function cancelTipHold() {
  clearTimeout(_tipTimer);
  _tipTimer = null;
  _tipPending = null;
}

function positionTip(node, trigger) {
  if (typeof window === 'undefined' || typeof trigger.getBoundingClientRect !== 'function') return;
  const r = trigger.getBoundingClientRect();
  const w = node.offsetWidth || 0;
  const h = node.offsetHeight || 0;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = Math.round(r.left + r.width / 2 - w / 2);
  left = Math.max(EDGE, Math.min(left, vw - EDGE - w));
  let top = Math.round(r.bottom + GAP);
  let side = 'below';
  if (top + h > vh - EDGE) { top = Math.max(EDGE, Math.round(r.top - GAP - h)); side = 'above'; }
  node.style.left = `${left}px`;
  node.style.top = `${top}px`;
  node.setAttribute('data-side', side);
}

/** hideTip() — remove the bubble (if any) and give the trigger its title back. */
export function hideTip() {
  cancelTipHold();
  if (_tipObserver) { try { _tipObserver.disconnect(); } catch (_) { /* gone */ } _tipObserver = null; }
  if (_tipNode) { try { _tipNode.remove(); } catch (_) { /* gone */ } _tipNode = null; }
  if (_tipFor && _tipTitle != null && typeof _tipFor.setAttribute === 'function') _tipFor.setAttribute('title', _tipTitle);
  _tipFor = null;
  _tipTitle = null;
}

/**
 * showTip(trigger) -> true when a bubble shows. Reads data-tip and
 * data-tip-keys; a label the kit refuses (empty, or a sentence over 60
 * characters) shows nothing, and the trigger keeps its native title.
 */
export function showTip(trigger) {
  hideTip();
  if (typeof document === 'undefined' || !document.body || !trigger || typeof trigger.getAttribute !== 'function') return false;
  const label = trigger.getAttribute('data-tip') || '';
  const keys = String(trigger.getAttribute('data-tip-keys') || '').split(/\s+/).filter(Boolean);
  let node = null;
  try {
    [node] = nodesFromMarkup(tipBubble({ label, keys }), document);
  } catch (_) {
    return false;
  }
  if (!node) return false;
  const stale = document.getElementById(TIP_ID);
  if (stale) stale.remove();
  node.id = TIP_ID;
  node.setAttribute('aria-hidden', 'true');
  document.body.appendChild(node);
  positionTip(node, trigger);
  _tipNode = node;
  _tipFor = trigger;
  if (trigger.hasAttribute && trigger.hasAttribute('title')) {
    _tipTitle = trigger.getAttribute('title');
    trigger.removeAttribute('title');
  }
  if (typeof MutationObserver === 'function') {
    try {
      _tipObserver = new MutationObserver(() => { if (_tipFor && _tipFor.isConnected === false) hideTip(); });
      _tipObserver.observe(document.body, { childList: true, subtree: true });
    } catch (_) { _tipObserver = null; }
  }
  return true;
}

/** initTips() — idempotent; binds the tooltip's passive listeners once. */
export function initTips() {
  if (_tipBooted || typeof document === 'undefined') return;
  _tipBooted = true;

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (dragging()) return;
    const t = tipTriggerFrom(e.target);
    if (!t || t === _tipFor || t === _tipPending) return;
    cancelTipHold();
    _tipPending = t;
    _tipTimer = setTimeout(() => {
      _tipTimer = null;
      _tipPending = null;
      if (t.isConnected !== false) showTip(t);
    }, TIP_HOLD_MS);
  });

  document.addEventListener('pointerout', (e) => {
    const t = tipTriggerFrom(e.target);
    if (!t) return;
    const to = e.relatedTarget;
    if (to && typeof t.contains === 'function' && t.contains(to)) return;
    if (_tipPending === t) cancelTipHold();
    if (_tipFor === t) hideTip();
  });

  document.addEventListener('focusin', (e) => {
    const moved = TIP_MOVE_KEYS.has(_tipLastKey);
    _tipLastKey = null;
    const t = tipTriggerFrom(e.target);
    if (!t || !moved) return;
    let keyboard = false;
    try { keyboard = !!(e.target.matches && e.target.matches(':focus-visible')); } catch (_) { keyboard = false; }
    if (keyboard) showTip(t);
  });

  document.addEventListener('focusout', (e) => {
    if (_tipFor && e.target && (e.target === _tipFor || (typeof _tipFor.contains === 'function' && _tipFor.contains(e.target)))) hideTip();
  });

  // Any press, any key: the bubble goes. On `window` in the capture phase,
  // the first listener any event meets (the same place as the ⓘ's sampler),
  // so a handler that stops the event cannot strand the bubble. Passive:
  // nothing is prevented or stopped; every other handler still gets it.
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pointerdown', () => { _tipLastKey = null; if (_tipFor || _tipPending) hideTip(); }, true);
    window.addEventListener('keydown', (e) => { _tipLastKey = e && e.key ? e.key : null; if (_tipFor || _tipPending) hideTip(); }, true);
    window.addEventListener('scroll', () => { if (_tipFor || _tipPending) hideTip(); }, true);
    window.addEventListener('resize', () => { if (_tipFor || _tipPending) hideTip(); });
  }
}

/** Test seam: no bubble, and the next initTips() binds again. */
export function __resetTipsForTest() {
  _tipLastKey = null;
  hideTip();
  _tipBooted = false;
}
