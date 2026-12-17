// core/overlay-modality.js — U3.4 (audit F-38 / F-43 / dangling aria-controls)
//
// ONE engine for every panel in the shell whose modality is decided at RUNTIME
// rather than at authoring time, plus the one aria-expanded/aria-controls
// pattern the topbar triggers all share.
//
// ── THE SEMANTICS RULE ────────────────────────────────────────────────────
// A surface is `role="complementary"` if and only if it is genuinely BESIDE
// the content: docked, non-covering, no scrim, the route body still visible
// and operable. The moment a surface COVERS the route body — because its box
// became a fixed full-bleed sheet, or because it paints a scrim over
// everything behind it — it is a dialog and owes the user the whole modal
// contract: `role="dialog"`, `aria-modal="true"`, focus entry, a focus trap,
// Escape, and focus returned to whatever opened it.
//
// WHICH KNOB OWNS WHICH HALF:
//   * CSS owns the BOX. `30-journal.css`'s `@media (max-width: 900px)` block
//     is what turns the Journal dock into a covering sheet; the breakpoint
//     value lives there and nowhere else.
//   * JS owns the MEANING. ARIA cannot be expressed from a stylesheet, so the
//     same 900px predicate is mirrored here as a live `matchMedia` listener
//     (the pattern components/glass.js:875-882 already uses for the
//     accessibility media queries: boot-eager, idempotent, no-DOM guarded).
//     The two halves must be changed together or they drift.
//
// Three surfaces, three coverage rules:
//   * `.jr-panel`   — covering only below 900px (width-derived).
//   * `.activity-panel` — ALWAYS covering: layout/activity-panel.js renders an
//     unconditional `.activity-backdrop` scrim, and a scrim plus
//     `role="complementary"` is a contradiction (F-38).
//   * `.sheet-dialog` — the `?` cheat-sheet, always covering; it already
//     CLAIMED `role="dialog" aria-modal="true"` with zero focus management
//     (F-43), so here it finally gets the behaviour behind the claim.
//
// HOME. `core/`, not `layout/`: this is a BEHAVIOUR engine (the sibling of
// core/toast.js, whose focus trap it mirrors, and core/islands.js), not an
// HTML-string renderer. It emits CSS selectors and ARIA attributes and never a
// byte of markup — which is also why it carries no escapeHtml import.
//
// Renderer law: vanilla ESM, no Node access, no DOM writes outside the focus/
// ARIA attributes this module owns. Every exported helper is pure enough to
// drive from the repo's hand-rolled DOM shims (there is no jsdom here).

// The Journal's covering predicate. MIRRORS 30-journal.css's own media query;
// changing one without the other is the defect this constant exists to name.
export const COVERING_MEDIA = '(max-width: 900px)';

// Real interactive nodes only — the panel headings carry `tabindex="-1"` so
// they can take programmatic focus without ever becoming a tab stop, and they
// are deliberately NOT part of the trap ring.
import { onAppCommit } from './commit-hook.js';
import { cycleFocus, pushLayer, popLayer, FOCUSABLE_SEL } from './focus-layers.js';

// The stack's selector: this file's copy was the same string, byte for byte.
const FOCUSABLE = FOCUSABLE_SEL;

function focusNode(node) {
  if (node && typeof node.focus === 'function') {
    try { node.focus(); } catch (_) { /* node swapped out mid-render */ }
  }
}

// ── Focus-restore IDENTITY (F-38, fix 2) ──────────────────────────────────
// The old contract stored the opener NODE. app.js:1204 replaces `#app.innerHTML`
// wholesale on EVERY render, so any render that happens while the panel is
// open detaches that node; at close `document.contains(opener)` is false and
// the restore silently no-ops, dropping focus to <body>. Storing a STRING
// selector and RE-QUERYING at close survives an arbitrary number of wipes,
// and is an honest no-op when the opener genuinely no longer exists.
// Selector values pass through CSS.escape when available (the no-DOM test env
// has no CSS global) — matching core/scroll-keeper.js's convention so an odd
// character in an id/action can only mis-match, never mis-parse the selector.
function _cssEscape(v) {
  return (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
    ? CSS.escape(v) : String(v);
}

export function openerSelectorFor(node) {
  if (!node || typeof node.getAttribute !== 'function') return null;
  const id = node.getAttribute('id');
  if (id) return `#${_cssEscape(id)}`;
  const action = node.getAttribute('data-action');
  if (action) {
    const route = node.getAttribute('data-route');
    return route
      ? `[data-action="${_cssEscape(action)}"][data-route="${_cssEscape(route)}"]`
      : `[data-action="${_cssEscape(action)}"]`;
  }
  return null;
}

export function restoreOpener(selector, doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!selector || !d || typeof d.querySelector !== 'function') return false;
  let el = null;
  try { el = d.querySelector(selector); } catch (_) { return false; }
  if (!el || typeof el.focus !== 'function') return false; // honest no-op
  focusNode(el);
  return true;
}

// ── Modality attributes ───────────────────────────────────────────────────
export function applyOverlayModality(panel, covering) {
  if (!panel || typeof panel.setAttribute !== 'function') return;
  if (covering) {
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
  } else {
    panel.setAttribute('role', 'complementary');
    if (typeof panel.removeAttribute === 'function') panel.removeAttribute('aria-modal');
  }
}

// ── Focus trap ────────────────────────────────────────────────────────────
// The confirm dialog STATES its ring (two buttons, nothing else), while these
// panels hold arbitrary user-authored content, so the ring is swept LIVE on
// every Tab. Both are cycled by the one stack (core/focus-layers.js), whose
// out-of-ring recovery pulls focus stolen by a re-render back rather than
// losing it.
export function panelFocusRing(panel) {
  if (!panel || typeof panel.querySelectorAll !== 'function') return [];
  let nodes = [];
  try { nodes = panel.querySelectorAll(FOCUSABLE); } catch (_) { return []; }
  return Array.prototype.slice.call(nodes || []).filter((n) => {
    if (!n || typeof n.focus !== 'function') return false;
    if (typeof n.getAttribute === 'function' && n.getAttribute('aria-hidden') === 'true') return false;
    return true;
  });
}

// 1.9 Plan B Task 10: the cycle itself is core/focus-layers.js cycleFocus()
// (the one stack's 'every' trap). Same contract: a non-Tab key and an empty
// ring are left alone; otherwise Tab is prevented (it never reaches the
// document behind a covering surface) and focus steps through the ring; focus
// out of the ring (first Tab before initial focus landed, or stolen by a
// re-render) is pulled back to the ring's first element on Tab, its last on
// Shift-Tab.
export function handleTrapKeydown(event, panel, doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  return cycleFocus(event, panelFocusRing(panel), d);
}

// ── The one aria-expanded / aria-controls pattern ─────────────────────────
// Three topbar triggers hardcoded `aria-expanded="false"` forever, and one of
// them pointed `aria-controls` at `#pal-listbox`, a node that exists ONLY
// while the command palette is open — a dangling reference for the entire
// rest of the session. One rule for all three:
//   * `aria-expanded` mirrors the target's REAL visibility (`hidden` absent).
//   * `aria-controls` is emitted only while the target is actually in the
//     document, and removed the moment it is not.
// `#wsmenu` and `#appearance` are always-mounted containers (shell.js renders
// them `hidden`), so their attribute is stable; `#pal-listbox` is transient,
// so shell.js no longer emits it statically and this sync owns it entirely.
export const ARIA_EXPANSION_LINKS = [
  { trigger: '#wsbtn', target: 'wsmenu' },
  { trigger: '#searchbtn', target: 'pal-listbox' },
  { trigger: '#apbtn', target: 'appearance' },
];

export function syncAriaExpansion(doc, links) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d || typeof d.querySelector !== 'function') return;
  for (const link of (links || ARIA_EXPANSION_LINKS)) {
    let btn = null;
    try { btn = d.querySelector(link.trigger); } catch (_) { continue; }
    if (!btn || typeof btn.setAttribute !== 'function') continue;
    let target = null;
    try { target = d.querySelector(`#${link.target}`); } catch (_) { target = null; }
    // Written only on a change (2026-09-27 optimize-16 w2c perf): this runs on
    // every commit, and an attribute write — even of the same value — is a
    // style invalidation and a mutation record.
    const setIf = (k, v) => {
      if (typeof btn.getAttribute === 'function' && btn.getAttribute(k) === v) return;
      btn.setAttribute(k, v);
    };
    if (!target) {
      if (typeof btn.removeAttribute === 'function'
        && !(typeof btn.hasAttribute === 'function' && !btn.hasAttribute('aria-controls'))) btn.removeAttribute('aria-controls');
      setIf('aria-expanded', 'false');
      continue;
    }
    setIf('aria-controls', link.target);
    const hidden = (typeof target.hasAttribute === 'function' && target.hasAttribute('hidden'))
      || (typeof target.getAttribute === 'function' && target.getAttribute('aria-hidden') === 'true');
    setIf('aria-expanded', hidden ? 'false' : 'true');
  }
}

// ── Live width predicate ──────────────────────────────────────────────────
// One matchMedia object per query, created lazily and cached, with a change
// listener that re-applies the modality of anything currently open. In the
// no-DOM test environment this resolves to `false` (docked) — the honest
// default, since a panel with no viewport is not covering anything.
const _mqCache = new Map();
function mediaQuery(query) {
  if (_mqCache.has(query)) return _mqCache.get(query);
  let mq = null;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try { mq = window.matchMedia(query); } catch (_) { mq = null; }
  }
  _mqCache.set(query, mq);
  return mq;
}

export function matchesMedia(query) {
  const mq = mediaQuery(query);
  return !!(mq && mq.matches);
}

// The Journal's public covering predicate — read by screens/journal/view.js so
// the rendered HTML STRING is already correct on first paint, and by the
// controller below so it stays correct across a resize.
export function isJournalCovering() {
  return matchesMedia(COVERING_MEDIA);
}

// ── The controller ────────────────────────────────────────────────────────
// One boot-eager MutationObserver on `#app` drives every registered surface,
// exactly as the two per-panel observers it replaces did. Idempotent (a second
// import is a no-op) and guarded for the no-DOM environment.
const _controllers = [];
let _observer = null;
let _mediaBound = false;

function createController(spec) {
  return {
    spec,
    seen: false,
    openerSelector: null,
    layerId: null,
    trapped: null,
  };
}

function coveringFor(spec) {
  return spec.covering === 'always' ? true : matchesMedia(spec.covering);
}

// 1.9 Plan B Task 10: a covering panel is a LAYER on the one focus stack
// (core/focus-layers.js) instead of a private capture-phase keydown listener.
// The stack re-queries the panel on every keypress (the node identity changes
// on every render, and a stale reference would arbitrate for a node that is
// gone) and cycles the same live ring, so the trap's behaviour is unchanged.
// A docked, non-covering panel is not a layer at all, exactly as it had no
// trap before.
function installTrap(ctl, panel) {
  if (ctl.layerId != null || typeof document === 'undefined') return;
  ctl.layerId = pushLayer({
    root: () => document.querySelector(ctl.spec.selector),
    modal: true,
    cycle: 'every',
    ring: (live) => panelFocusRing(live),
    // Escape is NOT handled here, so the layer names no onClose and the stack
    // passes the key on. app.js owns the whole Escape precedence chain
    // (app.js:3055-3200) and its ordering is load-bearing; a second Escape
    // owner would close two overlays on one keypress.
  });
  ctl.trapped = panel;
}

function removeTrap(ctl) {
  if (ctl.layerId == null) return;
  // Focus is returned below by the opener restore this engine has always
  // owned (an honest no-op when the opener is gone), so the stack moves none.
  popLayer(ctl.layerId, { restoreFocus: false });
  ctl.layerId = null;
  ctl.trapped = null;
}

function syncController(ctl) {
  if (typeof document === 'undefined') return;
  const panel = document.querySelector(ctl.spec.selector);
  const present = !!panel;
  const covering = present && coveringFor(ctl.spec);

  if (present && !ctl.seen) {
    // OPEN edge. Remember the opener AS A SELECTOR (F-38 fix 2), stamp the
    // modality, move focus in.
    ctl.openerSelector = openerSelectorFor(document.activeElement);
    applyOverlayModality(panel, covering);
    const heading = (ctl.spec.heading && panel.querySelector(ctl.spec.heading)) || panel;
    focusNode(heading);
    if (covering) installTrap(ctl, panel);
  } else if (present && ctl.seen) {
    // STILL OPEN across a re-render: the panel node is brand new and its HTML
    // string carries the authored default, so the modality is re-stamped.
    // Focus is deliberately NOT moved again — that would steal the caret from
    // whatever the user is doing inside the panel.
    applyOverlayModality(panel, covering);
    if (covering && ctl.layerId == null) installTrap(ctl, panel);
    if (!covering && ctl.layerId != null) removeTrap(ctl);
  } else if (!present && ctl.seen) {
    // CLOSE edge. TEARDOWN BEFORE RESTORE (core/toast.js:374-389): the trap
    // must stop arbitrating before the opener is refocused, or the restore
    // lands inside a ring that no longer has a panel.
    removeTrap(ctl);
    const selector = ctl.openerSelector;
    ctl.openerSelector = null;
    restoreOpener(selector, document);
  }
  ctl.seen = present;
}

function syncAll() {
  for (const ctl of _controllers) syncController(ctl);
  syncAriaExpansion(typeof document !== 'undefined' ? document : null);
}

export function registerCoveringOverlay(spec) {
  if (_controllers.some((c) => c.spec.selector === spec.selector)) return;
  _controllers.push(createController(spec));
}

export function bindOverlayModality() {
  if (_observer) return;
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  const appRoot = document.getElementById('app') || document.body;
  if (!appRoot) return;
  // 2026-09-27 optimize-16 w2c perf: the ONE shared commit observer
  // (core/commit-hook.js onAppCommit — childList + subtree + the same
  // hidden / aria-hidden attribute filter) instead of a private one.
  _observer = onAppCommit(syncAll);

  if (!_mediaBound) {
    _mediaBound = true;
    const mq = mediaQuery(COVERING_MEDIA);
    const onChange = () => syncAll();
    if (mq) {
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    }
  }
  // First pass so a panel already in the DOM at boot is stamped.
  syncAll();
}

// The roster. Registered at import time; the observer is installed by the same
// import. layout/activity-panel.js and screens/journal/view.js both import this
// module, so the engine is live wherever either panel can be.
registerCoveringOverlay({ selector: '.jr-panel', heading: '#jr-title', covering: COVERING_MEDIA });
registerCoveringOverlay({ selector: '.activity-panel', heading: '.activity-head-title', covering: 'always' });
// The command palette must own the same synchronous focus entry/trap contract.
//
// U-LC1 (re-film, a11y advisory) · THE PANEL IS `.pal-cluster`, NOT
// `.pal-dialog`. REGISTRATION ONLY — nothing in this engine changed. The
// palette's four scope satellites are real glass, which
// `96-glass.css`'s no-glass-on-glass law puts OUTSIDE the pill, so a ring swept
// from `.pal-dialog` could not reach them: Tab cycled the field and the rows and
// skipped the satellites entirely. `.pal-cluster` is the element that contains
// both, it already carried `data-modal-stop`, and it is where
// components/command-palette.js now emits `role="dialog" aria-modal="true"` —
// so there is still exactly ONE dialog in the tree, and it is the one a
// keyboard user is actually trapped inside. The sheet keeps its own separate
// registration below and no `.pal-cluster` exists for it, so the two
// controllers stay disjoint (one DOM node is never arbitrated by two).
// app.js still owns the palette's special selector-based opener restore path;
// this registration adds the missing trap, not a second dismissal policy.
registerCoveringOverlay({ selector: '.pal-cluster', heading: '#sa-palette-search', covering: 'always' });
registerCoveringOverlay({ selector: '.sheet-dialog', heading: '#sheet-title', covering: 'always' });

bindOverlayModality();

// Test seam only — lets a suite drive the engine against a DOM shim without
// waiting on a real MutationObserver.
export function __syncOverlayModality() { syncAll(); }
