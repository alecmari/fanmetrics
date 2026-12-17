// screens/event-calendar/fit.js — the Calendar's layout pass and keyboard
// (UI-17-BUILD-PLAN §2 U5; the mock's calScript, ported).
//
//  1. fit: every month cell shows as many chips as fit, then "+N more"; when
//     not even one fits, its chips fold into kind dots beside the day number.
//     Nothing is clipped silently. An open chip is never the one hidden.
//  2. place: a popover tries right, left, below, above of its anchor
//     (data-prefer first), keeps inside .cal-main, never covers its anchor,
//     and takes the placement covering the least release-day pill area.
//  3. keys: arrows move one roving focus across days, Return opens the day,
//     T = today, W / M = week / month, Esc closes a popover (through the one
//     focus stack: calPopLayer below).
//  4. focus: an opened popover takes focus (first row, or Open), Tab stays
//     inside it, a repaint keeps focus on the same control; a keyboard Today
//     focuses today's cell. Today's tick never covers a window's name.
//
// Runs after every #app commit that adds calendar nodes (core/commit-hook.js)
// and on resize (ResizeObserver on .cal-main). Reads first, then writes.
// Renderer law: no Node, no fetch; delegated; idempotent boot.
import { onAppCommit, hasChildListChange, addedMatching } from '../../core/commit-hook.js';
import { watchLayer } from '../../core/focus-layers.js';

let _inited = false;
let _ro = null;
let _observed = null;
let _raf = 0;
let _popId = '';       // the popover on screen last pass ('' = none)
let _popSig = '';      // the control last focused inside it (kept across repaints)
let _todayUntil = 0;   // a keyboard "Today" asked for focus on today's cell until then
let _popFree = false;  // the user clicked outside the popover: stop keeping focus in it
let _awayEl = null;    // the control that surface last focused (given back if the shell's restore steals it)
let _modalAtKey = false;  // a modal from elsewhere was open when the current key went down
let _lastInput = 0;    // last keydown / pointerdown (ms)
let _lastPointer = null;  // the node the last pointerdown hit (null after a key)

function _q(root, sel) { return Array.prototype.slice.call(root.querySelectorAll(sel)); }

// Another surface took focus on purpose (the ⌘K palette, Help, a sheet, a menu,
// anything outside the Calendar page): the popover stops keeping focus.
const _FOREIGN = '[role="dialog"]:not(.cal-pop), [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"]';
function _foreignModal() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return null;
  return _q(document, '[aria-modal="true"]').find((m) => !m.closest('.cal-page')) || null;
}
export function isForeignFocus(t) {
  if (!t || t.nodeType !== 1 || typeof t.closest !== 'function') return false;
  if (typeof document !== 'undefined' && (t === document.body || t === document.documentElement)) return false;
  if (typeof t.isConnected === 'boolean' && !t.isConnected) return false;
  if (t.closest('.cal-main .cal-pop')) return false;
  return !t.closest('.cal-page') || !!t.closest(_FOREIGN);
}

export function fitStacks(root) {
  const stacks = _q(root, '.cal-grid .cal-stack');
  // read phase
  const plans = stacks.map((s) => {
    const chips = _q(s, ':scope > .ev-chip');
    if (!chips.length || !s.offsetParent) return null;
    chips.forEach((c) => { c.hidden = false; });
    return { s, chips };
  }).filter(Boolean);
  const measured = plans.map((p) => {
    const cs = getComputedStyle(p.s);
    const gap = parseFloat(cs.rowGap) || 0;
    const ch = p.chips[0].offsetHeight || 24;
    const avail = p.s.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    return { ...p, gap, ch, avail };
  });
  // write phase
  for (const m of measured) {
    const more = m.s.querySelector(':scope > .ev-more');
    const head = m.s.parentElement && m.s.parentElement.querySelector(`.ev-kd[data-day="${m.s.dataset.day}"]`);
    if (more) more.hidden = true;
    if (head) head.hidden = true;
    const n = m.chips.length;
    if (n * m.ch + (n - 1) * m.gap <= m.avail + 0.5) continue;
    const v = Math.floor((m.avail - 20) / (m.ch + m.gap));
    if (v >= 1) {
      const open = m.chips.findIndex((c) => c.classList.contains('is-open'));
      const keep = new Set();
      for (let i = 0; i < m.chips.length && keep.size < v; i += 1) keep.add(i);
      if (open >= 0 && !keep.has(open)) { keep.delete(v - 1); keep.add(open); }
      m.chips.forEach((c, i) => { c.hidden = !keep.has(i); });
      const hid = m.chips.filter((c) => c.hidden).length;
      if (more) {
        if (more.textContent !== `+${hid} more`) more.textContent = `+${hid} more`;
        more.setAttribute('aria-label', `${hid} more on this day`);
        more.hidden = false;
      }
    } else {
      m.chips.forEach((c) => { c.hidden = true; });
      if (head) head.hidden = false;
    }
  }
}

function _overlap(a, b) {
  return Math.max(0, Math.min(a.r, b.right) - Math.max(a.l, b.left)) * Math.max(0, Math.min(a.b, b.bottom) - Math.max(a.t, b.top));
}

function _anchor(main, pop) {
  const ds = pop.dataset.forDay;
  if (pop.dataset.popFor === 'day' && ds) {
    return main.querySelector(`.ev-more[data-day="${ds}"]:not([hidden]), .ev-kd[data-day="${ds}"]:not([hidden])`)
      || main.querySelector(`.cal-cell[data-day="${ds}"]`) || main.querySelector(`.wk-pd .wk-pl[data-day="${ds}"]`);
  }
  if (pop.dataset.popFor === 'posts' && ds) {
    return main.querySelector(`.cal-dots[data-day="${ds}"], .wk-pl[data-day="${ds}"]`) || main.querySelector(`.cal-cell[data-day="${ds}"]`);
  }
  return main.querySelector('[data-anchor]') || main.querySelector('.ev-chip.is-open');
}

function _placeOne(pop, last) {
  const main = pop.closest('.cal-main');
  if (!main) return true;
  const anc = _anchor(main, pop);
  const M = main.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  if (!anc) {
    pop.classList.remove('is-left', 'is-right', 'is-above');
    pop.classList.add('is-below');
    pop.style.left = `${Math.max(8, (M.width - w) / 2)}px`;
    pop.style.top = '64px';
    return true;
  }
  const A = anc.getBoundingClientRect();
  const g = 10;
  const ax = A.left - M.left;
  const ay = A.top - M.top;
  const cx = (x) => Math.max(8, Math.min(M.width - w - 8, x));
  const cy = (y) => Math.max(8, Math.min(M.height - h - 8, y));
  const pills = _q(main, '.rel-out').map((el) => el.getBoundingClientRect());
  const c = [
    { k: 'is-right', x: ax + A.width + g, y: cy(ay - 24) },
    { k: 'is-left', x: ax - w - g, y: cy(ay - 24) },
    { k: 'is-below', x: cx(ax - 12), y: ay + A.height + g },
    { k: 'is-above', x: cx(ax - 12), y: ay - h - g },
  ];
  const pf = pop.dataset.prefer;
  if (pf) c.sort((a, b) => (b.k === pf) - (a.k === pf));
  for (const o of c) {
    const r = { l: M.left + o.x, t: M.top + o.y, r: M.left + o.x + w, b: M.top + o.y + h };
    if (o.x < 0 || o.y < 0 || o.x + w > M.width + 0.5 || o.y + h > M.height + 0.5 || _overlap(r, A) > 0) { o.s = Infinity; continue; }
    o.s = pills.reduce((n, p) => n + _overlap(r, p), 0);
  }
  let best = c.reduce((m, o) => (o.s < m.s ? o : m));
  const fits = best.s !== Infinity;
  if (!fits && !last) return false;
  if (!fits) {
    // Nothing fits: the side with more room, clamped inside the grid.
    best = ax > M.width / 2 ? { k: 'is-left', x: Math.max(8, ax - w - g), y: cy(ay - 24) } : { k: 'is-right', x: cx(ax + A.width + g), y: cy(ay - 24) };
  }
  pop.classList.remove('is-left', 'is-right', 'is-below', 'is-above');
  pop.classList.add(best.k);
  pop.style.left = `${best.x}px`;
  pop.style.top = `${best.y}px`;
  pop.style.setProperty('--ay', `${Math.max(14, Math.min(h - 14, ay + Math.min(A.height, 28) / 2 - best.y))}px`);
  pop.style.setProperty('--ax', `${Math.max(14, Math.min(w - 14, ax + Math.min(A.width, 28) / 2 - best.x))}px`);
  return fits;
}

/**
 * Today's tick never cuts through a window's name: when the 2 px tick lands on
 * the label it is hidden (the darker "gone" fill still ends at today).
 */
export function fitTicks(root) {
  const plans = _q(root, '.rel-win').map((w) => {
    const t = w.querySelector('.rel-prog');
    const l = w.querySelector('.rel-wl');
    if (!t || !l) return null;
    t.hidden = false;
    return { t, l };
  }).filter(Boolean);
  const hits = plans.map(({ t, l }) => {
    const T = t.getBoundingClientRect();
    const L = l.getBoundingClientRect();
    return T.right > L.left - 2 && T.left < L.right + 2;
  });
  plans.forEach((p, i) => { p.t.hidden = hits[i]; });
}

const FOCUSABLE = 'button:not([disabled]):not([hidden]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
function _focusables(pop) { return _q(pop, FOCUSABLE).filter((el) => !el.hidden && el.offsetParent !== null); }
function _sig(el) {
  if (!el || !el.dataset) return '';
  const d = el.dataset;
  return [d.action || el.className || '', d.id || d.postId || d.day || d.releaseId || '', d.tab || '', d.edit || ''].join('|');
}
function _popKey(pop) { return `${pop.dataset.popFor || ''}|${pop.dataset.popId || ''}|${pop.dataset.forDay || ''}`; }
function _defaultTarget(pop) {
  if (pop.dataset.popFor === 'event') return pop.querySelector('.pop-f .btn.primary') || pop;
  return pop.querySelector('.dp-row, .pp-row') || pop;
}
function _focus(el) { try { el.focus({ preventScroll: true }); } catch (_) { /* focus is a nicety */ } }

/** A keyboard "Today" (T, or Return on the button): focus today's cell once it is drawn. */
export function requestTodayFocus() {
  _todayUntil = Date.now() + 3000;
  _schedule();
}

/**
 * Focus follows the popover and the keyboard Today.
 *  - A new popover takes focus (its first row, or Open). Until the user
 *    clicks outside it, every later pass keeps focus on the control they last
 *    chose inside it (the app's same-route focus restore re-focuses by a
 *    selector that can match a different control, or the opener).
 *  - A keyboard Today keeps today's cell focused across the reload's commits
 *    until the user presses a key or clicks (3 s at most).
 * Closing returns focus to the opener (handlers._closePop).
 */
export function focusPass(root) {
  const ae = typeof document !== 'undefined' ? document.activeElement : null;
  if (_todayUntil) {
    if (Date.now() > _todayUntil) _todayUntil = 0;
    const td = _todayUntil ? root.querySelector('.cal-cell.is-today') : null;
    if (td) {
      if (ae !== td) {
        for (const c of _q(td.closest('.cal-grid') || root, '.cal-cell[tabindex="0"]')) c.tabIndex = -1;
        td.tabIndex = 0;
        _focus(td);
      }
      return;
    }
  }
  const pop = root.querySelector('.cal-main .cal-pop');
  if (!pop) { _popId = ''; _popSig = ''; _popFree = false; return; }
  const key = _popKey(pop);
  if (key !== _popId) { _popId = key; _popSig = ''; _popFree = false; }
  if (_popFree) return;
  // While the palette / Help / a sheet is open, never pull focus into the popover;
  // if the shell's same-route restore dragged it back here, give it to that surface.
  // When it closes (focus back in the Calendar or lost), resume on the user's control.
  const modal = _foreignModal();
  if (modal) {
    if (!isForeignFocus(ae)) {
      const back = _awayEl && _awayEl.isConnected !== false && modal.contains(_awayEl) ? _awayEl : modal;
      _focus(back);
    }
    return;
  }
  if (isForeignFocus(ae)) return;
  _awayEl = null;
  const want = (_popSig && _focusables(pop).find((el) => _sig(el) === _popSig)) || _defaultTarget(pop);
  if (ae !== want) _focus(want);
}

function _onFocusIn(ev) {
  const t = ev.target;
  // Focus went to the palette, Help or another sheet: never pull it back.
  if (_popId && isForeignFocus(t)) { _awayEl = t; return; }
  const pop = t && t.closest && t.closest('.cal-main .cal-pop');
  // Only a click inside the popover is remembered here (trapTab records Tab);
  // the app's focus restore is not a user choice.
  if (pop && t !== pop && _lastPointer && t.contains && t.contains(_lastPointer) && Date.now() - _lastInput < 800) { _popSig = _sig(t); return; }
  // Focus moved by something other than the user (the app's focus restore runs
  // even on a render that changes no nodes) while focus is being kept: one more pass.
  // (A user's own move either cancels the intent or is recorded above.)
  // (Focus returning from the palette / Help lands here too and is restored.)
  if ((_popId && !_popFree) || _todayUntil) _schedule();
}
/** Capture-phase keydown / pointerdown (exported for tests). */
export function inputStart(ev) {
  _lastInput = Date.now();
  _lastPointer = ev.type === 'pointerdown' ? ev.target || null : null;
  // Read before any handler runs: the app's own Esc may close Help / the palette
  // first, and that Esc must not also close the popover underneath.
  if (ev.type === 'keydown') _modalAtKey = !!_foreignModal();
  // The triggering T / Return sets the request after this (capture) listener.
  _todayUntil = 0;
  if (ev.type === 'pointerdown') {
    const t = ev.target;
    if (_popId && !(t && t.closest && t.closest('.cal-main .cal-pop')) && !isForeignFocus(t)) _popFree = true;
  }
}

// Tab stays inside an open popover until Esc (like the app's other sheets).
export function trapTab(ev, pop) {
  const els = _focusables(pop);
  if (!els.length) { ev.preventDefault(); _focus(pop); return; }
  const n = els.length;
  const i = els.indexOf(ev.target);
  const step = ev.shiftKey ? -1 : 1;
  ev.preventDefault();
  // The next control that actually takes focus (one may refuse, e.g. hidden by style).
  for (let k = 1; k <= n; k += 1) {
    const next = els[(((i < 0 ? (step > 0 ? -1 : 0) : i) + step * k) % n + n) % n];
    _focus(next);
    if (document.activeElement === next) { _popSig = _sig(next); return; }
  }
}

export function placePopovers(root) {
  for (const pop of _q(root, '.cal-main .cal-pop')) {
    pop.classList.remove('is-compact');
    if (!_placeOne(pop, false)) {
      pop.classList.add('is-compact');
      _placeOne(pop, true);
    }
  }
}

function _run() {
  _raf = 0;
  const page = document.querySelector('.cal-page');
  if (!page) return;
  fitStacks(page);
  fitTicks(page);
  placePopovers(page);
  focusPass(page);
  const main = page.querySelector('.cal-main');
  if (_ro && main && main !== _observed) {
    if (_observed) _ro.unobserve(_observed);
    _ro.observe(main);
    _observed = main;
  }
}
function _schedule() {
  if (_raf) return;
  _raf = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f) => setTimeout(f, 16))(_run);
}

function _inField(t) {
  return !!(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')));
}
function _synthetic(action, data) {
  const el = document.createElement('button');
  el.type = 'button';
  el.dataset.action = action;
  for (const [k, v] of Object.entries(data || {})) el.dataset[k] = String(v);
  el.hidden = true;
  const host = document.querySelector('.cal-page') || document.body;
  host.appendChild(el);
  el.click();
  el.remove();
}

function _onKey(ev) {
  const page = document.querySelector('.cal-page');
  if (!page || ev.metaKey || ev.ctrlKey || ev.altKey || _inField(ev.target)) return;
  // A modal from elsewhere (palette, Help) is open: its keys are not the Calendar's.
  if (_modalAtKey || _foreignModal()) return;
  // Tab and Esc in an open popover are the focus stack's (calPopLayer below).
  // Single letters only when focus is on the page body (not a dialog / menu).
  if (ev.target && ev.target.closest && ev.target.closest('[role="dialog"]:not(.cal-pop), [role="menu"]')) return;
  if (ev.key === 't' || ev.key === 'T') {
    const b = page.querySelector('[data-action="cal-today"]');
    if (b) { ev.preventDefault(); requestTodayFocus(); b.click(); }
    return;
  }
  if (ev.key === 'w' || ev.key === 'W' || ev.key === 'm' || ev.key === 'M') {
    const v = /w/i.test(ev.key) ? 'week' : 'month';
    const b = page.querySelector(`[data-action="cal-view"][data-view="${v}"]`);
    if (b) { ev.preventDefault(); b.click(); }
    return;
  }
  const t = ev.target;
  if (!t || !t.classList || !t.classList.contains('cal-cell')) return;
  const grid = t.closest('.cal-grid');
  const cells = _q(grid, '.cal-cell');
  const i = cells.indexOf(t);
  const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[ev.key];
  if (d && cells[i + d]) {
    ev.preventDefault();
    t.tabIndex = -1;
    cells[i + d].tabIndex = 0;
    cells[i + d].focus();
    return;
  }
  if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    _synthetic('cal-day', { day: t.dataset.day });
  }
}

// THE POPOVER ON THE FOCUS STACK (1.9 Task 10 fix round 1, A1). An open
// popover is a watched layer on core/focus-layers.js, with the rules this
// file kept for itself before:
//   · present while a popover is open and no modal from elsewhere is (the
//     palette, Help, a sheet): under a modal it stands down entirely;
//   · Tab is held only while focus is already inside it (modal: 'inside'), so
//     it never pulls focus in from the page, and trapTab steps through the
//     popover's own controls;
//   · Esc clicks its close button, whose action returns focus as it always
//     has (so the layer names no opener), and is passed on untouched when a
//     modifier is held, focus is in a field, or the popover has no close.
function _calPage() { return typeof document !== 'undefined' ? document.querySelector('.cal-page') : null; }
function _popRoot() {
  const page = _calPage();
  if (!page) return null;
  const a = document.activeElement;
  const inPop = a && typeof a.closest === 'function' ? a.closest('.cal-main .cal-pop') : null;
  return inPop && page.contains(inPop) ? inPop : page.querySelector('.cal-main .cal-pop');
}
function _popClose() { const page = _calPage(); return page ? page.querySelector('.cal-pop .pop-x') : null; }
const _plainKey = (ev) => !(ev.metaKey || ev.ctrlKey || ev.altKey || _inField(ev.target));
export function calPopLayer() {
  return {
    present: () => !!_popRoot() && !_foreignModal(),
    root: _popRoot,
    modal: 'inside',
    tab: (ev, pop) => {
      if (!_plainKey(ev)) return false;
      trapTab(ev, pop);
      return true;
    },
    takesEscape: (ev) => _plainKey(ev) && !!_popClose(),
    onClose: () => { const x = _popClose(); if (x) x.click(); },
  };
}

// A click on a cell's empty space focuses that day (one roving stop).
function _onPointer(ev) {
  const cell = ev.target && ev.target.closest && ev.target.closest('.cal-cell');
  if (!cell) return;
  const grid = cell.closest('.cal-grid');
  if (!grid) return;
  for (const c of _q(grid, '.cal-cell[tabindex="0"]')) c.tabIndex = -1;
  cell.tabIndex = 0;
}

export function initCalendarFit() {
  if (_inited || typeof document === 'undefined') return;
  _inited = true;
  if (typeof ResizeObserver === 'function') _ro = new ResizeObserver(() => _schedule());
  onAppCommit((records) => {
    if (!hasChildListChange(records)) return; // our own `hidden` flips never loop
    // Only a new calendar subtree: the "+N more" text this pass writes adds a
    // bare text node, which matches nothing here, so the pass never loops.
    if (addedMatching(records, '.cal-page, .cal-main, .cal-grid, .cal-pop, .wk').length) _schedule();
    // While focus is being kept (a popover, a keyboard Today), every commit gets
    // a pass after the app's own focus restore. Idempotent: focus() adds no nodes.
    else if (_popId || _todayUntil) _schedule();
  });
  document.addEventListener('keydown', _onKey);
  document.addEventListener('pointerdown', _onPointer);
  document.addEventListener('focusin', _onFocusIn);
  document.addEventListener('keydown', inputStart, true);
  document.addEventListener('pointerdown', inputStart, true);
  watchLayer(calPopLayer());
  if (typeof window !== 'undefined') window.addEventListener('resize', _schedule);
  _schedule();
}
