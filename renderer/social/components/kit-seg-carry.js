// components/kit-seg-carry.js — carries the K2 pill's slide across a rebuild
// (1.9 Plan B, Task 8a, ruling R47). Started once at boot (app.js
// initSocialApp, beside the xtabs keys engine). Not a kit file: it touches the
// DOM, so it lives outside components/kit/.
//
// THE PROBLEM. Screens rebuild a segmented control (components/kit/
// segmented.js) from an HTML string when the choice changes, so the new pill
// is born in its new place and its CSS transition never runs.
//
// WHAT THIS DOES.
//   1 · On a press of a tab inside a `.kit-seg[role="tablist"]` (pointer, or
//       Enter / Space on a focused tab) it remembers that control: a stable
//       key (its id, or its data-action plus its place among controls with
//       the same action) and its old --seg-i.
//   2 · Only then it connects one MutationObserver and starts one timer
//       (WATCH_MS). When the rebuilt control appears under the same key with a
//       different --seg-i, it plays the new pill from the old index to the new
//       one (WAAPI on `translate`) over the document's computed --dur on the
//       computed --ease-standard. No overshoot.
//   3 · If the same element stays and only --seg-i changes, the partial's CSS
//       transition does the slide and this does nothing.
//   4 · Once settled, or when the timer ends, the observer is disconnected
//       and the timer cleared: nothing runs while idle. A slide whose element
//       is replaced again, or whose pill is gone, is dropped without error.
//   A press on the tab that is already selected, or on a disabled tab, arms
//   nothing: it cannot move the pill.
//   A second press while a slide is still running starts the new slide from
//   the target index of the first, not from where the pill visibly is.
//   No slide on html[data-motion="reduced"], html[data-motion="instant"] or
//   under prefers-reduced-motion: reduce: nothing is even armed, and the pill
//   is simply in place.
//
// SHARED-F4 (live look: the scope bar's selection jumped on every change).
//   · A tab activated with no pointer-down and no Enter / Space keydown (a
//     screen reader's activation, a synthetic click) armed nothing, so its
//     rebuild was never carried. The click (capture) now arms too, unless the
//     same press already armed that control.
//   · A change that is not a press on a tab (the scope bar's Custom range
//     Apply) arms through armSegCarry(group), called just before the change.
//   · A control whose pill is not one column wide (the scope bar's dated
//     Custom tab has its own column, 13-shell-scope.css) slides by its
//     measured box: the pill starts at its old place and width, relative to
//     the control, and moves and resizes to its new one (translate and
//     scale, the same speed and curve). Equal columns keep the index slide.
//
// components/glass-pilot-controls.js solves the same problem for the old
// `.segmented` while the glass pilot is on; the kit control carries none of
// its classes, so the two never act on the same element.
//
// The speed and the curve come from the computed tokens, never literals.
//
// THE K8 TOGGLE (Task 9). A kit switch (components/kit/field.js toggle,
// `button.kit-toggle[role="switch"]`) is rebuilt the same way, so its thumb
// would snap. The same watch carries it: a press (pointer, Enter or Space) on
// a switch that is not disabled remembers its key (id, or action plus place
// among switches with that action), its aria-checked and its track colour.
// When the rebuilt switch appears in the other state, the new thumb plays from
// the old side (WAAPI on `translate`) over the computed --dur-slow on the
// computed --spring-press — with the pressed return, the only overshoot the
// motion rules allow — and the track crossfades from the old colour over
// --dur-fast. If the same element stays and only aria-checked changes, the
// partial's CSS transition moves it and this does nothing. One observer, one
// timer, nothing idle, nothing on Fades only, Instant or Reduce Motion.

const GROUP = '.kit-seg[role="tablist"]';
const TAB = '[role="tab"]';
const SWITCH = 'button.kit-toggle[role="switch"]';
// How long a press waits for its rebuild. A watch window, not a speed.
const WATCH_MS = 1000;

let _inited = false;
let snap = null; // { kind: 'seg' | 'toggle', key, node, from, geom?, bg? }
let observer = null;
let timer = null;

/** segIndexOf(group) -> the group's --seg-i, or -1 when there is none. */
export function segIndexOf(group) {
  if (!group || !group.style || typeof group.style.getPropertyValue !== 'function') return -1;
  const n = Number.parseInt(String(group.style.getPropertyValue('--seg-i')).trim(), 10);
  return Number.isInteger(n) && n >= 0 ? n : -1;
}

function actionOf(group) {
  let tab = null;
  try { tab = group.querySelector('[role="tab"][data-action]'); } catch (_) { tab = null; }
  return tab ? tab.getAttribute('data-action') : null;
}

/**
 * segKey(group, doc) -> '#<id>', or '<action>|<place among controls with the
 * same action>', or null when the control has no action (disabled).
 */
export function segKey(group, doc = document) {
  if (!group) return null;
  if (group.id) return `#${group.id}`;
  const action = actionOf(group);
  if (action == null) return null;
  const same = Array.from(doc.querySelectorAll(GROUP)).filter((g) => !g.id && actionOf(g) === action);
  const at = same.indexOf(group);
  return at === -1 ? null : `${action}|${at}`;
}

/** shouldSlide({ oldNode, newNode, from, to }) -> true only for a new element with a real change. */
export function shouldSlide({ oldNode, newNode, from, to }) {
  return Boolean(newNode) && newNode !== oldNode && from >= 0 && to >= 0 && from !== to;
}

/**
 * toggleKey(btn, doc) -> '#<id>', or '<action>|<place among switches with the
 * same action>', or null when the switch has no action (disabled).
 */
export function toggleKey(btn, doc = document) {
  if (!btn) return null;
  if (btn.id) return `#${btn.id}`;
  const action = btn.getAttribute('data-action');
  if (action == null) return null;
  const same = Array.from(doc.querySelectorAll(SWITCH)).filter((t) => !t.id && t.getAttribute('data-action') === action);
  const at = same.indexOf(btn);
  return at === -1 ? null : `${action}|${at}`;
}

const isOn = (btn) => btn.getAttribute('aria-checked') === 'true';

/** shouldFlip({ oldNode, newNode, from, to }) -> true only for a new element whose state changed. */
export function shouldFlip({ oldNode, newNode, from, to }) {
  return Boolean(newNode) && newNode !== oldNode && Boolean(from) !== Boolean(to);
}

/** msOf(' 0.18s') -> 180; '280ms' -> 280; anything else -> 0. */
export function msOf(value) {
  const m = /^\s*(-?\d*\.?\d+)(ms|s)\s*$/.exec(String(value ?? ''));
  if (!m) return 0;
  return Math.round(Number(m[1]) * (m[2] === 's' ? 1000 : 1));
}

function motionOff() {
  try {
    const m = document.documentElement.getAttribute('data-motion');
    if (m === 'reduced' || m === 'instant') return true;
  } catch (_) { /* no document element: judge the media query */ }
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (_) { return false; }
}

function token(name) {
  try { return String(getComputedStyle(document.documentElement).getPropertyValue(name)).trim(); } catch (_) { return ''; }
}

function findByKey(key) {
  for (const g of document.querySelectorAll(GROUP)) if (segKey(g) === key) return g;
  return null;
}

function findSwitch(key) {
  for (const t of document.querySelectorAll(SWITCH)) if (toggleKey(t) === key) return t;
  return null;
}

function bgOf(el) {
  try { return el ? String(getComputedStyle(el).backgroundColor || '') : ''; } catch (_) { return ''; }
}

function flip(btn, wasOn, oldBg) {
  let thumb = null;
  let track = null;
  try {
    thumb = btn.querySelector('.kit-toggle__thumb');
    track = btn.querySelector('.kit-toggle__track');
  } catch (_) { return; }
  if (!thumb || !track) return;
  const slow = msOf(token('--dur-slow'));
  const fast = msOf(token('--dur-fast'));
  const travel = Math.max(0, (track.clientWidth || 0) - (thumb.offsetWidth || 0) - 2 * (thumb.offsetLeft || 0));
  try {
    if (slow && typeof thumb.animate === 'function') {
      const [a, b] = wasOn ? [travel, 0] : [0, travel];
      thumb.animate([{ translate: `${a}px 0` }, { translate: `${b}px 0` }], {
        duration: slow, easing: token('--spring-press') || 'ease',
      });
    }
    const newBg = bgOf(track);
    if (fast && oldBg && newBg && oldBg !== newBg && typeof track.animate === 'function') {
      track.animate([{ backgroundColor: oldBg }, { backgroundColor: newBg }], {
        duration: fast, easing: token('--ease-standard') || 'ease',
      });
    }
  } catch (_) { /* replaced or detached mid-flight: dropped */ }
}

function disarm() {
  if (observer) observer.disconnect();
  if (timer) clearTimeout(timer);
  observer = null;
  timer = null;
  snap = null;
}

/**
 * pillGeom(group) -> { x, w }: the pill's left edge from the control's and its
 * width, in px, or null when either cannot be measured or the pill is not
 * drawn.
 */
export function pillGeom(group) {
  let pill = null;
  try { pill = group && group.querySelector('.kit-seg-pill'); } catch (_) { pill = null; }
  if (!pill || typeof pill.getBoundingClientRect !== 'function' || typeof group.getBoundingClientRect !== 'function') return null;
  try {
    const p = pill.getBoundingClientRect();
    const g = group.getBoundingClientRect();
    if (!p || !g || !(p.width > 0)) return null;
    return { x: p.left - g.left, w: p.width };
  } catch (_) { return null; }
}

/**
 * fitFrames({ from: {x,w}, to: {x,w}, index, fit }) -> the two keyframes that
 * play a pill from its old box to its new one. Scale is about the centre, so
 * the start translate also takes half the width change. `fit` is a pill with
 * no translate of its own (it sits in its tab's column); otherwise its own
 * translate is `index` columns and the offset is added to it.
 */
export function fitFrames({ from, to, index = 0, fit = false }) {
  const t = Math.round(((from.x - to.x) + (from.w - to.w) / 2) * 100) / 100;
  const s = Math.round((from.w / to.w) * 1000) / 1000;
  const base = `${index * 100}%`;
  return [
    { translate: fit ? `${t}px 0` : `calc(${base} + ${t}px) 0`, scale: `${s} 1` },
    { translate: fit ? '0px 0' : `${base} 0`, scale: '1 1' },
  ];
}

function slide(group, from, to, geom = null) {
  let pill = null;
  try { pill = group.querySelector('.kit-seg-pill'); } catch (_) { pill = null; }
  if (!pill || typeof pill.animate !== 'function') return;
  const duration = msOf(token('--dur'));
  if (!duration) return;
  const easing = token('--ease-standard') || 'ease';
  const now = geom ? pillGeom(group) : null;
  try {
    if (geom && now && Math.abs(geom.w - now.w) > 0.5) {
      let own = '';
      try { own = String(getComputedStyle(pill).translate || '').trim(); } catch (_) { own = ''; }
      pill.animate(fitFrames({ from: geom, to: now, index: to, fit: own === '' || own === 'none' }), { duration, easing });
      return;
    }
    pill.animate([{ translate: `${from * 100}% 0` }, { translate: `${to * 100}% 0` }], { duration, easing });
  } catch (_) { /* replaced or detached mid-flight: dropped */ }
}

function settleSwitch(s) {
  if (s.node.isConnected) {
    // The same element: once aria-checked moves, the CSS transition does it.
    if (isOn(s.node) !== s.from) disarm();
    return;
  }
  const btn = findSwitch(s.key);
  if (!btn) return; // not rebuilt yet
  const to = isOn(btn);
  if (to === s.from) return; // an unrelated rebuild; keep watching
  if (shouldFlip({ oldNode: s.node, newNode: btn, from: s.from, to })) flip(btn, s.from, s.bg);
  disarm();
}

function settle() {
  if (!snap) return;
  const s = snap;
  if (s.kind === 'toggle') { settleSwitch(s); return; }
  if (s.node.isConnected) {
    // The same element: once its index moves, the CSS transition slides it.
    if (segIndexOf(s.node) !== s.from) disarm();
    return;
  }
  const group = findByKey(s.key);
  if (!group) return; // not rebuilt yet
  const to = segIndexOf(group);
  if (to === s.from) return; // an unrelated rebuild; keep watching for the change
  if (shouldSlide({ oldNode: s.node, newNode: group, from: s.from, to })) slide(group, s.from, to, s.geom);
  disarm();
}

function watch(next, attributes) {
  if (typeof MutationObserver !== 'function') return;
  disarm();
  snap = next;
  observer = new MutationObserver(settle);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: attributes });
  timer = setTimeout(disarm, WATCH_MS);
}

function arm(group) {
  const key = segKey(group);
  const from = segIndexOf(group);
  if (key == null || from < 0) return;
  watch({ kind: 'seg', key, node: group, from, geom: pillGeom(group) }, ['style']);
}

/**
 * armSegCarry(group) — arm the carry for a change to `group` that does not
 * come from a press on one of its tabs (SHARED-F4: the scope bar's Custom
 * range Apply). Call it just before the change. Nothing on Fades only,
 * Instant or Reduce Motion, nothing without a selection to slide from.
 */
export function armSegCarry(group) {
  if (!group || typeof group.closest !== 'function' || motionOff()) return;
  if (!group.closest(GROUP)) return;
  arm(group);
}

function armSwitch(btn) {
  const key = toggleKey(btn);
  if (key == null) return;
  let track = null;
  try { track = btn.querySelector('.kit-toggle__track'); } catch (_) { track = null; }
  watch({ kind: 'toggle', key, node: btn, from: isOn(btn), bg: bgOf(track) }, ['aria-checked']);
}

function pressed(target, { click = false } = {}) {
  if (!target || typeof target.closest !== 'function') return;
  if (motionOff()) return;
  const tab = target.closest(TAB);
  if (!tab) {
    // A kit switch (Task 9). A disabled one cannot change, so it arms nothing.
    const sw = target.closest(SWITCH);
    if (!sw || sw.disabled || sw.getAttribute('disabled') != null) return;
    if (click && snap && snap.node === sw) return; // this press already armed it
    armSwitch(sw);
    return;
  }
  // A press that moves nothing arms nothing (fix round 1, A3): the tab that is
  // already selected, or a disabled one.
  if (tab.getAttribute('aria-selected') === 'true') return;
  if (tab.disabled || tab.getAttribute('disabled') != null) return;
  const group = tab.closest(GROUP);
  if (!group) return;
  if (click && snap && snap.node === group) return; // this press already armed it
  arm(group);
}

/**
 * initKitSegCarry() — one capture pointerdown, one keydown and one click
 * listener on the document, idempotent. Nothing else runs until a kit tab or switch is pressed.
 */
export function initKitSegCarry() {
  if (_inited || typeof document === 'undefined') return;
  _inited = true;
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    pressed(e.target);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    pressed(document.activeElement);
  }, true);
  // SHARED-F4: an activation with no pointer-down or key (a screen reader's,
  // a synthetic click) arms on its click, before the action rebuilds.
  document.addEventListener('click', (e) => {
    if (e.button != null && e.button !== 0) return;
    pressed(e.target, { click: true });
  }, true);
}
