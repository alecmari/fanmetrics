// components/glass-pilot-controls.js — PILOT (2026-10-08, round 4): liquid,
// stable motion for the in-page controls, run only while the Liquid Glass
// pilot is on (components/glass-pilot.js starts and stops it).
//
// Owner, round 4: "make sure all the GUI features have nice animations that
// are efficient, effective, liquid, and stable."
//
// ── The problem this solves ─────────────────────────────────────────────────
// The renderer rebuilds most controls from HTML strings when their state
// changes, so a switch or a segmented control is BORN in its new state and its
// CSS transition never runs: the knob and the selection snap (2026-10-08
// inventory). This module CARRIES the motion across the rebuild:
//   1 · at pointerdown / Enter / Space it snapshots the control under the
//       pointer (selected segment's box, switch state and knob transform);
//   2 · for the next ~1.2 s a MutationObserver (connected only then) finds the
//       same control in the new DOM by a stable key and plays the change
//       forward from the snapshot.
//
//   SEGMENTED (.sn-seg, .seg, .segmented) — a pill slides from the old choice
//       to the new one on a crisp spring (k 420, c 32: 360 ms, 1.8% settle).
//   SWITCH (.sn-tog) — the knob slides from where it was and stretches mid-
//       travel; the track colour crossfades.
//   CHECKBOX / RADIO — a small gel pop on change.
//   DISCLOSURE (<details>, the Settings `disc` sections) — the revealed
//       content fades and rises 4px instead of snapping in.
//
// Efficiency: nothing runs while idle. The observer exists only for the
// ~1.2 s after a press, every animation is WAAPI on transform / opacity (the
// pill animates left/width on one small absolutely positioned box), and every
// animation is cancelled-safe if the next render replaces its element.
//
// Structure never bounces (the house rule, 25-shell-motion.css): segments and
// switches use the crisp spring, never the menus' gel.

// `.seg` is a GROUP in some screens (`.seg > button`) and a BUTTON in others
// (Calendar and the Music catalog: `.segmented > button.seg`), so a button
// never counts as the group (2026-10-08 review).
const SEG_GROUPS = '.sn-seg, .segmented, .seg:not(button)';
const SEG_SELECTED = '.sn-on, .on, [aria-pressed="true"], .active';
const SWITCHES = '.sn-tog';
const WATCH_MS = 1200;

// k 420, c 32 — 360 ms, 1.8% overshoot.
const CRISP = 'linear(0.0004, 0.0655, 0.1901, 0.3467, 0.5014, 0.6392, 0.7533, 0.8423, 0.9083, '
  + '0.9545, 0.9849, 1.0034, 1.0134, 1.0175, 1.0180, 1.0164, 1.0139, 1.0110, 1.0082, 1.0059, 1.0000)';
const CRISP_MS = 360;

// Hover that snapped now fades like the rest; entrance animations that
// replayed on every re-render (read as flicker) play only on arrival.
export const CONTROLS_CSS = `
html[data-glass-pilot="on"] :is(.data-table tbody tr, .disc-row) {
  transition: background-color 120ms cubic-bezier(.2, .8, .2, 1);
}
html[data-glass-pilot="on"] #sa-route:not([data-nav="fresh"]) :is(.wmap .wpop, .wcard .ptrk .pb, .dp-r.is-no) {
  animation: none !important;
}
.lgp-pill { position: absolute; z-index: -1; pointer-events: none; margin: 0; }
`;

let snap = null; // { kind, key, at, rect?, node?, on?, knob?, bg? }
let observer = null;
let watchTimer = null;
let bound = false;

const now = () => performance.now();

function motionOff() {
  const m = document.documentElement.getAttribute('data-motion');
  if (m === 'instant' || m === 'reduced') return true;
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_e) { return false; }
}

/* ── Keys: find "the same control" after a rebuild ──────────────────────── */

function segKey(group) {
  const b = group.querySelector('button, [role="button"]');
  const label = group.getAttribute('aria-label') || '';
  return [b && b.dataset.action, b && b.dataset.key, label].join('|');
}

// Not data-key and not the aria-label: both can carry the STATE (the contrast
// switch's key flips more → system, and tog() names itself "…, on" / "…, off"),
// so they would never match across the change.
function switchKey(el) {
  const row = el.closest('[data-row]');
  const name = (el.getAttribute('aria-label') || '').replace(/,\s*(on|off)$/i, '');
  return [el.dataset.action, row && row.dataset.row, name].join('|');
}

function findByKey(selector, keyFn, key) {
  for (const el of document.querySelectorAll(selector)) if (keyFn(el) === key) return el;
  return null;
}

/* ── Snapshot at the press ──────────────────────────────────────────────── */

function snapshot(target) {
  if (!target || !target.closest) return;
  const sw = target.closest(SWITCHES);
  if (sw) {
    snap = {
      kind: 'switch', key: switchKey(sw), node: sw, at: now(),
      on: sw.classList.contains('sn-on'),
      knob: getComputedStyle(sw, '::after').transform,
      bg: getComputedStyle(sw).backgroundColor,
    };
    return arm();
  }
  const group = target.closest(SEG_GROUPS);
  if (group && !group.closest('[data-liquid]')) {
    const sel = group.querySelector(SEG_SELECTED);
    if (!sel) return;
    // The old choice's box RELATIVE to its group: the change itself may move
    // the whole control (Density does), so window coordinates would be stale.
    const r = sel.getBoundingClientRect();
    const g = group.getBoundingClientRect();
    snap = { kind: 'seg', key: segKey(group), node: group, at: now(), rel: { left: r.left - g.left, top: r.top - g.top, width: r.width, height: r.height }, sel };
    return arm();
  }
  const disc = target.closest('[data-action="disc"]');
  if (disc) {
    snap = { kind: 'disc', key: disc.getAttribute('aria-controls'), at: now(), open: disc.getAttribute('aria-expanded') === 'true' };
    return arm();
  }
}

function onPress(e) {
  if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
  if (e.type === 'pointerdown' && e.button !== 0) return;
  if (motionOff()) return;
  snapshot(e.type === 'keydown' ? document.activeElement : e.target);
}

/* ── Watching for the rebuild ───────────────────────────────────────────── */

function arm() {
  if (typeof MutationObserver !== 'function') return;
  if (!observer) {
    observer = new MutationObserver(settle);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-pressed', 'aria-expanded'] });
  }
  clearTimeout(watchTimer);
  watchTimer = setTimeout(disarm, WATCH_MS);
  // An in-place update with no mutation batch of interest still settles.
  setTimeout(settle, 0);
}

function disarm() {
  clearTimeout(watchTimer);
  watchTimer = null;
  if (observer) observer.disconnect();
  observer = null;
  snap = null;
}

function settle() {
  if (!snap) return;
  if (now() - snap.at > WATCH_MS) { disarm(); return; }
  let done = false;
  if (snap.kind === 'seg') done = settleSeg(snap);
  else if (snap.kind === 'switch') done = settleSwitch(snap);
  else if (snap.kind === 'disc') done = settleDisc(snap);
  if (done) disarm();
}

/* ── Segmented: the travelling pill ─────────────────────────────────────── */

function settleSeg(s) {
  const group = s.node.isConnected ? s.node : findByKey(SEG_GROUPS, segKey, s.key);
  if (!group) return false;
  const sel = group.querySelector(SEG_SELECTED);
  if (!sel || (sel === s.sel && s.node === group)) return false; // not changed yet
  const gr = group.getBoundingClientRect();
  const to = sel.getBoundingClientRect();
  const from = { left: gr.left + s.rel.left, top: gr.top + s.rel.top, width: s.rel.width, height: s.rel.height };
  // Same box: an unrelated rebuild landed first; keep watching for the change.
  if (Math.abs(to.left - from.left) < 1 && Math.abs(to.top - from.top) < 1) return false;
  const cs = getComputedStyle(sel);
  const pill = document.createElement('div');
  pill.className = 'lgp-pill';
  Object.assign(pill.style, {
    background: cs.backgroundColor,
    backgroundImage: cs.backgroundImage,
    boxShadow: cs.boxShadow,
    borderRadius: cs.borderRadius,
  });
  // The pill paints under the labels: the group becomes a stacking context
  // and a containing block for the travel only, then gets its styles back.
  const gs = group.style;
  const prev = { position: gs.position, isolation: gs.isolation };
  if (getComputedStyle(group).position === 'static') gs.position = 'relative';
  gs.isolation = 'isolate';
  const ss = sel.style;
  const prevSel = { background: ss.background, boxShadow: ss.boxShadow, transition: ss.transition };
  ss.transition = 'none';
  ss.background = 'transparent';
  ss.boxShadow = 'none';
  group.appendChild(pill);
  const box = (r) => ({ left: `${r.left - gr.left - group.clientLeft}px`, top: `${r.top - gr.top - group.clientTop}px`, width: `${r.width}px`, height: `${r.height}px` });
  const a = pill.animate([box(from), box(to)], { duration: CRISP_MS, easing: CRISP, fill: 'forwards' });
  const restore = () => {
    pill.remove();
    Object.assign(ss, prevSel);
    gs.position = prev.position;
    gs.isolation = prev.isolation;
  };
  a.finished.then(restore, restore);
  return true;
}

/* ── Switch: knob carried across the rebuild ────────────────────────────── */

function settleSwitch(s) {
  const el = findByKey(SWITCHES, switchKey, s.key);
  if (!el) return false;
  const on = el.classList.contains('sn-on');
  if (on === s.on) return false; // not changed yet
  if (el === s.node) return true; // updated in place: its CSS transition runs
  const knob = getComputedStyle(el, '::after');
  const to = knob.transform;
  const w = parseFloat(knob.width) || 18;
  el.animate([{ transform: s.knob === 'none' ? 'translateX(0)' : s.knob }, { transform: to === 'none' ? 'translateX(0)' : to }],
    { duration: CRISP_MS, easing: CRISP, pseudoElement: '::after' });
  // The knob stretches mid-travel, toward where it is going.
  el.animate([{ width: `${w}px` }, { width: `${w * 1.3}px`, offset: 0.4 }, { width: `${w}px` }],
    { duration: CRISP_MS * 0.8, easing: 'cubic-bezier(.3,.7,.3,1)', pseudoElement: '::after' });
  el.animate([{ backgroundColor: s.bg }, { backgroundColor: getComputedStyle(el).backgroundColor }],
    { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
  return true;
}

/* ── Disclosures ────────────────────────────────────────────────────────── */

function reveal(nodes) {
  for (const n of nodes) {
    if (n.nodeType !== 1 || n.tagName === 'SUMMARY') continue;
    n.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }],
      { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}

function settleDisc(s) {
  if (!s.key || s.open) return true; // closing snaps: content below moves up at once
  const body = document.getElementById(s.key);
  if (!body || body.hidden || !body.getClientRects().length) return false;
  reveal(body.children.length ? body.children : [body]);
  return true;
}

function onToggle(e) {
  const d = e.target;
  if (!d || d.tagName !== 'DETAILS' || !d.open || motionOff()) return;
  reveal(d.children);
}

function onChange(e) {
  const t = e.target;
  if (!t || t.tagName !== 'INPUT' || (t.type !== 'checkbox' && t.type !== 'radio') || motionOff()) return;
  t.animate([{ scale: '0.82' }, { scale: '1' }], {
    duration: 320,
    easing: 'linear(0, 0.21, 0.56, 0.86, 1.04, 1.1, 1.08, 1.03, 1.0, 0.99, 1)',
  });
}

/* ── Lifecycle ──────────────────────────────────────────────────────────── */

export function startPilotControls() {
  if (bound) return;
  bound = true;
  document.addEventListener('pointerdown', onPress, true);
  document.addEventListener('keydown', onPress, true);
  document.addEventListener('toggle', onToggle, true);
  document.addEventListener('change', onChange, true);
}

export function stopPilotControls() {
  if (!bound) return;
  bound = false;
  document.removeEventListener('pointerdown', onPress, true);
  document.removeEventListener('keydown', onPress, true);
  document.removeEventListener('toggle', onToggle, true);
  document.removeEventListener('change', onChange, true);
  disarm();
}

/** Test seam (tests/glass-pilot-*.test.js): the pure matching helpers. */
export const __controlsTest = Object.freeze({
  switchKey,
  segKey,
  snapshot,
  settle,
  pending: () => snap,
  reset: disarm,
});
