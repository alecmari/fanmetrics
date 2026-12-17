// layout/sidebar-rail.js — Rail Q (2026-09-24 optimize-16).
//
// OWNER: "Have it collapsible down to just the icons so you can navigate using
// icons rather than words." The collapsed sidebar is an icon rail; this module
// owns the two behaviours CSS cannot express on its own (03-sidebar.css holds
// the rest — tooltips, the Music flyout, the active state):
//
//   1 · THE TRAVEL. toggleSidebarRail(commit) runs the collapse/expand. At rest
//       the glass plate is exactly as wide as the sidebar (so a collapsed rail
//       pays for a 64px lens, not a clipped 224px one — the area budget and the
//       GPU both see the real size). For the length of the travel only,
//       html[data-rail-moving] lays the plate out at the open width and the
//       clip-path interpolates on the compositor; the content plane rides
//       along on a transform (FLIP), so nothing animates width and the page
//       never jumps. Reduced motion and the Instant profile snap.
//
//   2 · THE FLYOUT'S ESCAPE. In the rail, Music's Catalog · Pitching ·
//       Playlists open as a flyout on hover or keyboard focus. Escape closes it
//       and returns focus to the Music icon; the flyout stays shut until the
//       pointer leaves or focus re-enters it.
//
// No state of its own beyond one DOM attribute per travel; the preference is
// still profile.ui.navCollapsed → html[data-rail] (profile.js applyProfile).

import { glassRefresh } from '../components/glass.js';
import { motionAllowed, withTransition } from '../core/view-transitions.js';
import { layerAbove } from '../core/focus-layers.js';

const hasDom = () => typeof document !== 'undefined' && !!document.documentElement;

/** True when the sidebar is currently drawn as the icon rail (preference OR a narrow window). */
export function railIsCollapsed() {
  if (!hasDom()) return false;
  const sb = document.getElementById('sidebar');
  if (!sb) return false;
  return sb.getBoundingClientRect().width <= 100;
}

function cssDurationMs(name, fallback) {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (!raw) return fallback;
    const n = parseFloat(raw);
    if (!Number.isFinite(n)) return fallback;
    return raw.endsWith('ms') ? n : n * 1000;
  } catch (_) {
    return fallback;
  }
}

function contentLeft() {
  const body = document.querySelector('.app--sidebar > .shell-body');
  if (!body) return null;
  const main = body.firstElementChild || body;
  return main.getBoundingClientRect().left;
}

let _travelTimer = null;
let _travelEpoch = 0;

/**
 * toggleSidebarRail(commit) — `commit()` flips the preference and repaints
 * (app.js: applyProfile + render). Everything else here is presentation.
 */
export function toggleSidebarRail(commit) {
  if (!hasDom()) { commit(); return; }
  const root = document.documentElement;
  const dur = cssDurationMs('--dur-slow', 280);
  // motionAllowed() returns a plan (DESIGN-1.6 §3.4) — always truthy, so read
  // its kind. Only 'full' may slide the plate. Reduce Motion ('fade') turns
  // the slide into one 150ms crossfade of the window (a 'crossfade' view
  // transition, 2026-09-25 fix round); Instant ('none') simply changes.
  const plan = motionAllowed();
  if (plan.kind === 'fade') {
    root.removeAttribute('data-rail-moving');
    withTransition(() => {
      commit();
      try { glassRefresh(); } catch (_) { /* the chrome must not fail on the meter */ }
    }, { kind: 'crossfade' });
    return;
  }
  if (plan.kind !== 'full' || dur <= 0) {
    root.removeAttribute('data-rail-moving');
    commit();
    try { glassRefresh(); } catch (_) { /* the chrome must not fail on the meter */ }
    return;
  }
  const sbBefore = document.getElementById('sidebar');
  const wBefore = sbBefore ? sbBefore.getBoundingClientRect().width : null;
  const before = contentLeft();
  // 1 · for the travel, the plate is laid out at the open width and clipped
  //     to the live one (03-sidebar.css html[data-rail-moving]).
  root.setAttribute('data-rail-moving', '');
  // 2 · the real change: --sb-w flips and the chrome repaints. The repaint
  //     builds a NEW sidebar and content plane, so the travel is driven here
  //     on the fresh nodes (a CSS transition would have no previous style to
  //     start from).
  commit();
  const sb = document.getElementById('sidebar');
  const plate = sb && sb.querySelector('.sb-plate');
  const wAfter = sb ? sb.getBoundingClientRect().width : null;
  const easing = 'cubic-bezier(0.2, 0.8, 0.2, 1)'; // --ease-standard
  if (plate && wBefore != null && wAfter != null && wBefore !== wAfter && typeof plate.animate === 'function') {
    const open = plate.getBoundingClientRect().width;
    const r = getComputedStyle(plate).borderTopLeftRadius || '0px';
    const clip = (w) => 'inset(0 ' + Math.max(0, open - w) + 'px 0 0 round ' + r + ')';
    plate.animate([{ clipPath: clip(wBefore) }, { clipPath: clip(wAfter) }], { duration: dur, easing });
  }
  // 3 · FLIP the content plane from where it was to where it now is.
  const after = contentLeft();
  const body = document.querySelector('.app--sidebar > .shell-body');
  const dx = before != null && after != null ? before - after : 0;
  if (body && dx && typeof body.animate === 'function') {
    body.animate(
      [{ transform: 'translateX(' + dx + 'px)' }, { transform: 'translateX(0)' }],
      { duration: dur, easing },
    );
  }
  // 4 · settle: the plate returns to its real width (no clip), and the lens is
  //     re-cut for the resting box, so the budget meter reads the true area.
  const epoch = ++_travelEpoch;
  clearTimeout(_travelTimer);
  _travelTimer = setTimeout(() => {
    if (epoch !== _travelEpoch) return;
    root.removeAttribute('data-rail-moving');
    try { glassRefresh(); } catch (_) { /* see above */ }
  }, dur + 40);
}

// ── The mode swap (app nav ⇄ Settings) ─────────────────────────────────────
// OWNER: "it's always one side tab, never two." Entering Settings swaps the
// one sidebar's list. DESIGN-1.6 §3.2 + the w1c ruling (2026-09-25
// optimize-16 w1d): the sidebar NEVER moves on a route change, so the swap is
// one 150ms opacity crossfade of the new list — no slide, no stagger, and
// never on an ancestor of the liquid indicator or the plate: the fade runs on
// the body's rows (sidebarFadeTargets), not on `.sb-body`, which holds #tabs.
// The Instant profile swaps with no fade; Reduce Motion is already a fade, so
// it is the same.

let _lastMode = null;
export const SIDEBAR_SWAP_MS = 150;

export function syncSidebarMode() {
  if (!hasDom()) return;
  syncSidebarWidthAria();
  const body = document.querySelector('#sidebar .sb-body');
  const mode = body ? body.getAttribute('data-sb-mode') : null;
  const prev = _lastMode;
  _lastMode = mode;
  const plan = motionAllowed();
  if (!body || !prev || !mode || prev === mode || plan.kind === 'none') return;
  for (const el of sidebarFadeTargets(body)) {
    if (typeof el.animate !== 'function') continue;
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SIDEBAR_SWAP_MS, easing: 'linear', fill: 'backwards' });
  }
}

/**
 * sidebarFadeTargets(body) → the elements the mode swap fades. Never `.sb-body`
 * itself and never any ANCESTOR of the liquid indicator (`.tab-liquid`, inside
 * #tabs): opacity < 1 on an ancestor would give the indicator's backdrop a new
 * root mid-fade. So a child that holds the indicator is descended into and its
 * own children fade instead; the indicator itself is skipped (its opacity is
 * owned by its CSS states, which a keyframe would override). Fix round
 * 2026-09-25 optimize-16 w1d: the first cut faded `.sb-body`, an ancestor.
 */
export function sidebarFadeTargets(body) {
  const out = [];
  if (!body || !body.children) return out;
  const walk = (parent) => {
    for (const el of Array.from(parent.children)) {
      if (el.classList && el.classList.contains('tab-liquid')) continue;
      const holds = typeof el.querySelector === 'function' && el.querySelector('.tab-liquid');
      if (holds) walk(el);
      else out.push(el);
    }
  };
  walk(body);
  return out;
}

// ── The sidebar's width (DESIGN-1.6 §2.2: 256px open, resizable 220–320) ────
// One CSS variable, `--sb-w-open`, written on <html> (the collapsed rail keeps
// its own `--sb-w-rail`). The trailing-edge handle (`.sb-resize`, a
// role="separator") drags 1:1 with no easing (§3.2 "Splitter"), takes ←/→ in
// 8px steps and Home/End, and a double-click or Return returns it to 256.
// The width is a per-Mac convenience (localStorage), never a synced value.

export const SB_W_DEFAULT = 256;
export const SB_W_MIN = 220;
export const SB_W_MAX = 320;
export const SB_W_KEY = 'sa_sidebar_w';

export function clampSidebarWidth(w) {
  const n = Math.round(Number(w));
  if (!Number.isFinite(n)) return SB_W_DEFAULT;
  return Math.min(SB_W_MAX, Math.max(SB_W_MIN, n));
}

function _readStoredWidth() {
  try {
    const raw = globalThis.localStorage && globalThis.localStorage.getItem(SB_W_KEY);
    return raw == null ? null : clampSidebarWidth(raw);
  } catch (_) {
    return null;
  }
}

function _writeStoredWidth(w) {
  try { if (globalThis.localStorage) globalThis.localStorage.setItem(SB_W_KEY, String(w)); } catch (_) { /* per-Mac only */ }
}

let _width = SB_W_DEFAULT;

export function setSidebarWidth(w, { persist = true } = {}) {
  _width = clampSidebarWidth(w);
  if (hasDom()) document.documentElement.style.setProperty('--sb-w-open', String(_width) + 'px');
  if (persist) _writeStoredWidth(_width);
  syncSidebarWidthAria();
  return _width;
}

export function syncSidebarWidthAria() {
  if (!hasDom()) return;
  const h = document.querySelector('#sidebar .sb-resize');
  if (!h) return;
  h.setAttribute('aria-valuenow', String(_width));
  h.setAttribute('aria-valuetext', String(_width) + ' pixels');
}

let _widthInstalled = false;

export function initSidebarWidth() {
  const stored = _readStoredWidth();
  setSidebarWidth(stored == null ? SB_W_DEFAULT : stored, { persist: false });
  if (_widthInstalled || !hasDom()) return;
  _widthInstalled = true;
  let drag = null;
  document.addEventListener('pointerdown', (ev) => {
    const h = ev.target && ev.target.closest ? ev.target.closest('#sidebar .sb-resize') : null;
    if (!h || ev.button !== 0 || railIsCollapsed()) return;
    drag = { x0: ev.clientX, w0: _width, id: ev.pointerId };
    try { h.setPointerCapture(ev.pointerId); } catch (_) { /* not capturable here */ }
    document.documentElement.setAttribute('data-sb-resizing', '');
    ev.preventDefault();
  });
  document.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    setSidebarWidth(drag.w0 + (ev.clientX - drag.x0), { persist: false });
  });
  const end = (ev) => {
    if (!drag || (ev && ev.pointerId !== drag.id)) return;
    drag = null;
    document.documentElement.removeAttribute('data-sb-resizing');
    _writeStoredWidth(_width);
    try { glassRefresh(); } catch (_) { /* the chrome must not fail on the meter */ }
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  document.addEventListener('dblclick', (ev) => {
    const h = ev.target && ev.target.closest ? ev.target.closest('#sidebar .sb-resize') : null;
    if (h) setSidebarWidth(SB_W_DEFAULT);
  });
  document.addEventListener('keydown', (ev) => {
    const h = ev.target && ev.target.closest ? ev.target.closest('#sidebar .sb-resize') : null;
    if (!h || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    let next = null;
    if (ev.key === 'ArrowLeft') next = _width - 8;
    else if (ev.key === 'ArrowRight') next = _width + 8;
    else if (ev.key === 'Home') next = SB_W_MIN;
    else if (ev.key === 'End') next = SB_W_MAX;
    else if (ev.key === 'Enter') next = SB_W_DEFAULT;
    if (next == null) return;
    ev.preventDefault();
    setSidebarWidth(next);
  });
}

// ── The flyout's Escape ─────────────────────────────────────────────────────

let _installed = false;

function groupOf(node) {
  return node && node.closest ? node.closest('#sidebar .sb-group') : null;
}

export function initSidebarRail() {
  if (_installed || !hasDom()) return;
  _installed = true;
  // Capture phase, so the app-wide Escape handlers (overlay close, drill back)
  // never also see a key that only closed this flyout.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !railIsCollapsed()) return;
    const active = document.activeElement;
    const hovered = document.querySelector('#sidebar .sb-group:hover');
    const group = groupOf(active) || hovered;
    if (!group || group.hasAttribute('data-flyout-shut')) return;
    // A layer on the focus stack that is not this flyout (a confirm, an open
    // list) is on top: its Escape, not ours (ruling R71).
    if (layerAbove(group)) return;
    group.setAttribute('data-flyout-shut', '');
    const parent = group.querySelector(':scope > .tab');
    if (parent && active && group.contains(active) && active !== parent) {
      // Hand the roving tab stop to the parent so Tab leaves from where focus is.
      for (const row of document.querySelectorAll('#tabs .tab[tabindex="0"]')) row.setAttribute('tabindex', '-1');
      parent.setAttribute('tabindex', '0');
      parent.focus();
    }
    event.preventDefault();
    event.stopPropagation();
  }, true);
  // Focus moving back INTO the flyout (↓ from the Music icon) reopens it.
  document.addEventListener('focusin', (event) => {
    const t = event.target;
    if (!t || !t.closest || !t.closest('#sidebar .sb-sub')) return;
    const group = groupOf(t);
    if (group) group.removeAttribute('data-flyout-shut');
  });
  // The pointer leaving the group re-arms hover.
  document.addEventListener('pointerout', (event) => {
    const group = groupOf(event.target);
    if (!group || !group.hasAttribute('data-flyout-shut')) return;
    const to = event.relatedTarget;
    if (to && group.contains(to)) return;
    if (group.contains(document.activeElement)) return;
    group.removeAttribute('data-flyout-shut');
  });
  document.addEventListener('focusout', (event) => {
    const group = groupOf(event.target);
    if (!group) return;
    const to = event.relatedTarget;
    if (to && group.contains(to)) return;
    group.removeAttribute('data-flyout-shut');
  });
}
