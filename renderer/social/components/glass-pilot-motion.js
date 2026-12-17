// components/glass-pilot-motion.js — PILOT (2026-10-08, round 3): one liquid
// open/close motion for the transient surfaces that had none, run only while
// the Liquid Glass pilot is on (components/glass-pilot.js starts and stops it).
//
// Owner, round 3: "do the popovers and animations for other parts". The
// 2026-10-08 inventory found the palette, the dropdowns, the ⓘ popover and the
// activity panel already travel out of their opener (components/materialize.js),
// but the chrome menus (#wsmenu, #acctmenu, #notifmenu), Help, What's New,
// the Customizer and the import modal have no working entrance (their
// `ovfade` / `modalin` keyframes are not defined anywhere), most have no exit,
// and the route menus each roll their own keyframe. This module gives all of
// them the same motion:
//
//   OPEN  — the surface grows out of the control that opened it on a gel
//           spring (k 300, c 22: 7% overshoot, ~540 ms), squashed at the start
//           so it stretches as it lands; its scrim tints in.
//   CLOSE — it shrinks back toward that control and fades (180 ms). A surface
//           a re-render REMOVES (most of these are present-or-absent markup)
//           leaves as a ghost: the detached node is re-attached, inert, at its
//           last box for the length of the exit.
//
// Glass rule (components/glass.js header): opacity or filter on a `.lg`
// container makes it a Backdrop Root and empties its lens. So the container
// only scales; the FADE runs on its direct children (lens layers and content).
//
// Detection is one MutationObserver on <body>. Per batch a surface is keyed
// (its id, else its first class): a key both removed and added in the same
// batch is a re-render of an open surface, not an open or a close, so it never
// replays. Surfaces that close with their own exit (`.is-closing`) keep it.
//
// Reduced motion / the Instant profile: no travel; Reduce Motion keeps a short
// fade, Instant shows and hides in one step.

const SURFACES = [
  '#wsmenu', '#acctmenu', '#notifmenu',
  '.hlp-modal', '.wn-modal', '.cz-modal', '.modal-overlay > .modal',
  '.evs-sheet', '.ge-sheet', '.am-modal',
  '.ctnt-menu', '.aud-menu__list', '.cal-pop', '.cx-pop', '.ck-keyall__pop',
  '.ptc-menu', '.ah-menu', '.fc-pop',
].join(', ');
const SCRIMS = '.hlp-overlay, .wn-overlay, .cz-overlay, .modal-overlay, .evs-overlay, .ge-overlay, .am-overlay';

// A damped spring, k 300 c 22: ~540 ms, 7% overshoot (the "gel").
const GEL = 'linear(0.0003, 0.0545, 0.1736, 0.3332, 0.4920, 0.6409, 0.7765, 0.8803, 0.9589, '
  + '1.0164, 1.0503, 1.0681, 1.0737, 1.0706, 1.0622, 1.0506, 1.0389, 1.0272, 1.0176, 1.0097, '
  + '1.0034, 0.9992, 0.9965, 0.9950, 0.9946, 0.9947, 0.9954, 0.9962, 1.0000)';
const GEL_MS = 540;
const FADE_IN_MS = 150;
const EXIT_MS = 180;
const OPENER_TTL = 1500;

// The surfaces' own entrance keyframes step aside while the pilot drives them
// (a closing surface keeps its own exit). Scoped to the pilot attribute.
export const MOTION_CSS = `
html[data-glass-pilot="on"] :is(${SURFACES}):not(.is-closing),
html[data-glass-pilot="on"] :is(${SCRIMS}):not(.is-closing) { animation: none !important; }
.lgp-ghost-host { position: fixed; inset: 0; pointer-events: none; z-index: 2147483000; contain: layout style; }
`;

let observer = null;
let opener = null; // { rect, at }
let pointerBound = false;
const lastBox = new Map(); // key → { rect, origin }
let visible = new WeakSet(); // surfaces known to be on screen

/* ── Motion preference ──────────────────────────────────────────────────── */

function motionMode() {
  const m = document.documentElement.getAttribute('data-motion');
  if (m === 'instant') return 'none';
  if (m === 'reduced') return 'fade';
  try {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return 'fade';
  } catch (_e) { /* */ }
  return 'full';
}

// The fade plan (Reduced, Reduce Motion) runs the app's fast speed, read
// from the document so it follows the token (1.9 F3, R27). 120 if unread.
function fadeMs() {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--dur-fast').trim();
    const n = parseFloat(v);
    if (Number.isFinite(n) && n >= 0) return /ms$/.test(v) ? n : (/s$/.test(v) ? n * 1000 : n);
  } catch (_e) { /* */ }
  return 120;
}

/* ── The opener ─────────────────────────────────────────────────────────── */

function noteOpener(e) {
  const t = e.target && e.target.closest
    ? e.target.closest('button, [role="button"], a, summary, [data-action], .tab, [data-pop]')
    : null;
  if (!t) return;
  const r = t.getBoundingClientRect();
  if (r.width < 1) return;
  opener = { rect: { left: r.left, top: r.top, width: r.width, height: r.height }, at: performance.now() };
}

function noteKeyOpener(e) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  noteOpener({ target: document.activeElement });
}

function freshOpener() {
  return opener && performance.now() - opener.at < OPENER_TTL ? opener.rect : null;
}

/* ── Keys and visibility ────────────────────────────────────────────────── */

const keyOf = (el) => el.id || String(el.className || '').split(/\s+/)[0] || el.tagName;

const shown = (el) => !el.hidden
  && !el.closest('[hidden]')
  && el.getClientRects().length > 0;

// Ghosts are this module's own exits: never treat one as a surface, or its
// removal would spawn the next ghost (found 2026-10-08: an endless chain).
const isGhost = (el) => !!(el.closest && el.closest('.lgp-ghost, .lgp-ghost-host'));

function surfacesIn(node) {
  if (!node || node.nodeType !== 1 || isGhost(node)) return [];
  const out = [];
  if (node.matches(SURFACES)) out.push(node);
  for (const el of node.querySelectorAll(SURFACES)) out.push(el);
  return out;
}

function scrimsIn(node) {
  if (!node || node.nodeType !== 1 || isGhost(node)) return [];
  const out = [];
  if (node.matches(SCRIMS)) out.push(node);
  for (const el of node.querySelectorAll(SCRIMS)) out.push(el);
  return out;
}

/* ── The motions ────────────────────────────────────────────────────────── */

// The point on the surface nearest the opener's centre: the spot it grows
// out of and shrinks back into.
function originFor(rect, from) {
  if (!from) return { x: rect.width / 2, y: 0 };
  const cx = from.left + from.width / 2;
  const cy = from.top + from.height / 2;
  return {
    x: Math.min(rect.width, Math.max(0, cx - rect.left)),
    y: Math.min(rect.height, Math.max(0, cy - rect.top)),
  };
}

// `from`/`to` are FRACTIONS of each child's own resting opacity: a glass
// layer that rests at 0.026 (the grain) must never flash to 1 mid-fade
// (found by the 2026-10-08 adversarial review).
function fadeChildren(el, from, to, ms, easing) {
  for (const c of el.children) {
    const rest = Number(getComputedStyle(c).opacity);
    const r = Number.isFinite(rest) ? rest : 1;
    c.animate([{ opacity: from * r }, { opacity: to * r }], { duration: ms, easing, fill: 'both' })
      .finished.then((a) => { try { a.cancel(); } catch (_e) { /* */ } }, () => {});
  }
}

function enter(el) {
  const mode = motionMode();
  if (mode === 'none') return;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;
  const from = freshOpener();
  const o = originFor(rect, from);
  lastBox.set(keyOf(el), { rect, origin: o });
  if (mode === 'fade') {
    fadeChildren(el, 0, 1, fadeMs(), 'linear');
    return;
  }
  // Squash toward the opener, then stretch past and settle (the gel). The
  // start scale is the opener's share of the surface, clamped so a tiny
  // trigger does not start from a dot.
  const sx = from ? Math.max(0.35, Math.min(0.85, from.width / rect.width)) : 0.6;
  const sy = from ? Math.max(0.25, Math.min(0.8, from.height / rect.height)) : 0.5;
  const prevOrigin = el.style.transformOrigin;
  el.style.transformOrigin = `${o.x}px ${o.y}px`;
  const a = el.animate(
    [{ scale: `${sx} ${sy}` }, { scale: '1 1' }],
    { duration: GEL_MS, easing: GEL, fill: 'backwards' },
  );
  a.finished.then(() => { el.style.transformOrigin = prevOrigin; }, () => {});
  fadeChildren(el, 0, 1, FADE_IN_MS, 'cubic-bezier(.2,.8,.2,1)');
}

// A surface that was removed (or hidden) leaves as a ghost at its last box.
//
// The ghost lives in a CLOSED SHADOW ROOT. A clone in the light DOM keeps the
// surface's id and classes, and the app finds it: the dialog focus traps
// (components/dialog-focus.js) resolved `.hlp-modal` to a closing ghost and
// swallowed Tab for ~200 ms (2026-10-08 adversarial review, 3/3). Behind a
// shadow boundary no document query can reach it, while a copy of the app's
// stylesheet (selectors keyed on `html[...]` rewritten to `:host(...)`, the
// host mirroring <html>'s attributes) keeps its look. No sheet yet → no
// ghost: the surface simply closes, as it did before the pilot.
let ghostSheet = null;
let sheetJob = null;

function rewriteSelector(sel) {
  return sel.replace(/(^|,\s*)html((?:\[[^\]]*\])*)(?=[\s>~+:.#,]|$)/g,
    (_m, lead, attrs) => `${lead}${attrs ? `:host(${attrs})` : ':host'}`);
}

function ruleText(rule) {
  if (rule.selectorText != null && rule.style) {
    return `${rewriteSelector(rule.selectorText)}{${rule.style.cssText}}`;
  }
  if (rule.cssRules && rule.conditionText != null) {
    const inner = [...rule.cssRules].map(ruleText).join('');
    const kind = rule.constructor && rule.constructor.name === 'CSSSupportsRule' ? '@supports' : '@media';
    return `${kind} ${rule.conditionText}{${inner}}`;
  }
  return rule.cssText || '';
}

function buildGhostSheet() {
  if (ghostSheet || typeof CSSStyleSheet !== 'function') return;
  try {
    let text = '';
    for (const sh of document.styleSheets) {
      let rules;
      try { rules = sh.cssRules; } catch (_e) { continue; }
      for (const r of rules) text += ruleText(r);
    }
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    ghostSheet = sheet;
  } catch (_e) {
    ghostSheet = null;
  }
}

function scheduleGhostSheet() {
  if (ghostSheet || sheetJob) return;
  const run = () => { sheetJob = null; buildGhostSheet(); };
  sheetJob = typeof requestIdleCallback === 'function'
    ? { idle: requestIdleCallback(run, { timeout: 3000 }) }
    : { t: setTimeout(run, 800) };
}

function exitGhost(el, box) {
  const mode = motionMode();
  if (mode === 'none' || !box || !ghostSheet) return;
  if (el.classList.contains('is-closing')) return; // it played its own exit
  const host = document.createElement('div');
  host.className = 'lgp-ghost-host';
  for (const a of document.documentElement.attributes) {
    if (a.name.startsWith('data-') || a.name === 'class' || a.name === 'lang') host.setAttribute(a.name, a.value);
  }
  host.classList.add('lgp-ghost-host');
  // Rules rewritten from `html …` land on the host as `:host …`, including the
  // page background (index.html paints html #0d1117), which turned the whole
  // window black mid-exit (2026-10-08). Inline styles beat :host rules, and
  // `all: unset` keeps inheritance for colour, font and the custom properties.
  host.setAttribute('style', 'all: unset; display: block; position: fixed; inset: 0; '
    + 'pointer-events: none; z-index: 2147483000; contain: layout style; background: none;');
  host.setAttribute('aria-hidden', 'true');
  host.setAttribute('inert', '');
  const root = host.attachShadow({ mode: 'closed' });
  root.adoptedStyleSheets = [ghostSheet];
  const g = el.cloneNode(true);
  g.hidden = false;
  g.classList.add('lgp-ghost');
  const r = box.rect;
  Object.assign(g.style, {
    position: 'fixed', margin: '0', pointerEvents: 'none',
    left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`,
    right: 'auto', bottom: 'auto', transform: 'none', translate: 'none',
    transformOrigin: `${box.origin.x}px ${box.origin.y}px`,
  });
  root.appendChild(g);
  document.body.appendChild(host);
  const done = () => host.remove();
  if (mode === 'fade') {
    const ms = fadeMs();
    fadeChildren(g, 1, 0, ms, 'linear');
    setTimeout(done, ms + 10);
    return;
  }
  g.animate([{ scale: '1 1' }, { scale: '0.82 0.7' }],
    { duration: EXIT_MS, easing: 'cubic-bezier(.4,0,.8,.4)', fill: 'forwards' });
  fadeChildren(g, 1, 0, EXIT_MS, 'cubic-bezier(.4,0,1,1)');
  setTimeout(done, EXIT_MS + 20);
}

function scrimIn(el) {
  const mode = motionMode();
  if (mode === 'none') return;
  const cs = getComputedStyle(el);
  const frames = [{ backgroundColor: 'transparent' }, { backgroundColor: cs.backgroundColor }];
  if (cs.backdropFilter && cs.backdropFilter !== 'none') {
    frames[0].backdropFilter = 'blur(0px)';
    frames[1].backdropFilter = cs.backdropFilter;
  }
  el.animate(frames, { duration: mode === 'fade' ? fadeMs() : 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
}

/* ── The observer ───────────────────────────────────────────────────────── */

function onMutations(list) {
  const added = new Map();
  const removed = new Map();
  const toggled = new Set();
  const scrims = [];
  for (const m of list) {
    if (m.type === 'childList') {
      for (const n of m.addedNodes) {
        for (const el of surfacesIn(n)) added.set(keyOf(el), el);
        scrims.push(...scrimsIn(n));
      }
      for (const n of m.removedNodes) {
        for (const el of surfacesIn(n)) removed.set(keyOf(el), el);
      }
    } else if (m.type === 'attributes') {
      const el = m.target;
      if (!el.matches || !el.matches(SURFACES) || !el.isConnected || isGhost(el)) continue;
      toggled.add(el); // settled after the childList pass below
    }
  }
  if (!added.size && !removed.size && !toggled.size) return;
  const enters = [];
  for (const [k, el] of removed) {
    if (added.has(k)) continue; // handled with its replacement below
    if (visible.has(el)) exitGhost(el, lastBox.get(k));
    visible.delete(el);
    lastBox.delete(k);
  }
  for (const [k, el] of added) {
    const now = shown(el);
    if (removed.has(k)) {
      // The same surface re-rendered. Compare the old node with the new one:
      // still open → keep the box fresh; closed by the render → exit; opened
      // by the render → enter.
      const old = removed.get(k);
      const was = visible.has(old);
      visible.delete(old);
      if (was && now) {
        const r = el.getBoundingClientRect();
        const prev = lastBox.get(k);
        if (r.width > 1) lastBox.set(k, { rect: r, origin: prev ? prev.origin : originFor(r, null) });
        visible.add(el);
      } else if (was && !now) {
        exitGhost(old, lastBox.get(k));
        lastBox.delete(k);
      } else if (!was && now) {
        enters.push(el);
        visible.add(el);
      }
      continue;
    }
    if (now) { enters.push(el); visible.add(el); }
  }
  // Shown/hidden in place (the `hidden` attribute or an `.on` class), when a
  // childList change in this batch did not already account for the node.
  for (const el of toggled) {
    const k = keyOf(el);
    if ((added.get(k) === el) || (removed.get(k) === el)) continue;
    const was = visible.has(el);
    const now = shown(el);
    if (now && !was) { enters.push(el); visible.add(el); }
    else if (!now && was) { exitGhost(el, lastBox.get(k)); visible.delete(el); lastBox.delete(k); }
  }
  for (const el of enters) enter(el);
  for (const s of scrims) if (s.isConnected && shown(s)) scrimIn(s);
}

export function startPilotMotion() {
  if (observer || typeof MutationObserver !== 'function') return;
  scheduleGhostSheet();
  observer = new MutationObserver(onMutations);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'class'],
    attributeOldValue: true,
  });
  if (!pointerBound) {
    document.addEventListener('pointerdown', noteOpener, true);
    document.addEventListener('keydown', noteKeyOpener, true);
    pointerBound = true;
  }
}

export function stopPilotMotion() {
  if (observer) observer.disconnect();
  observer = null;
  if (pointerBound) {
    document.removeEventListener('pointerdown', noteOpener, true);
    document.removeEventListener('keydown', noteKeyOpener, true);
    pointerBound = false;
  }
  lastBox.clear();
  visible = new WeakSet();
  for (const g of document.querySelectorAll('.lgp-ghost-host')) g.remove();
  if (sheetJob) {
    if (sheetJob.idle != null && typeof cancelIdleCallback === 'function') cancelIdleCallback(sheetJob.idle);
    if (sheetJob.t != null) clearTimeout(sheetJob.t);
    sheetJob = null;
  }
}

/** Test seam (tests/glass-pilot-*.test.js): the batch reconciler and helpers. */
export const __motionTest = Object.freeze({
  keyOf,
  originFor,
  onMutations,
  isVisible: (el) => visible.has(el),
  boxFor: (key) => lastBox.get(key),
  setOpener: (rect) => { opener = rect ? { rect, at: performance.now() } : null; },
  rewriteSelector,
  setGhostSheet: (sheet) => { ghostSheet = sheet; },
  hasGhostSheet: () => !!ghostSheet,
});
