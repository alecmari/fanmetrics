// screens/kit/live.js — the kit page's live row, "Try it" (1.9 Plan B, Task
// 19L, ruling R48). Dev page only.
//
// The stills below this row show every state at rest. A state change with
// motion cannot be judged from a still, so this row holds one WORKING
// specimen per kit item whose state change moves. Each one is at rest until
// pressed and comes back to rest; nothing here loops by itself.
//
// WHAT IT USES. The app's real engines, never a copy: the segmented and
// toggle carrier (components/kit-seg-carry.js, started by app.js) slides the
// pill and flips the thumb when a press here redraws the control; the
// dropdown engine opens the combobox; the tooltip and popover engines
// (components/popover.js) show the tip, the popover and the source card; the
// one focus stack (core/focus-layers.js) holds the menu, the sheet and the
// modal (Escape, the Tab trap, focus return); core/toast.js raises the
// toasts and core/undo-stack.js holds the Undo; core/capsules.js paints the
// capsule in the top bar's real slot; rollTo rolls the number; the
// Liveliness slider is the real control and its one handler
// (screens/settings/liveliness.js) sets the real Motion setting. The filter
// field is Task 19's demo (./filter-demo.js), not a second one.
//
// HOW A PRESS WORKS. Page state is the plain object `_m`. A press changes it
// and redraws that one specimen from the kit function with the new state,
// the way a screen does; the full page render (screens/kit/index.js) draws
// the row from the same object, so a repaint of the page shows what the row
// shows. Presses arrive through the app's delegated data-action dispatcher,
// scoped to the kit route (registerRouteActions), and no capture-phase
// keydown is added. The one listener is the open menu's outside press (see
// THE MENU below), on only while the menu is open. Two specimens change in place
// instead of being redrawn, as the kit contract says: the morph button
// (morphState and data-morph) and the rolling number (rollTo).
//
// LIFECYCLE. ONE for the whole page. The kit screen's render() calls
// startLive() (idempotent); while it runs, a MutationObserver on <body>
// notices the page leaving and calls stopLive(). stopLive() clears every
// timer this module set, closes its menu, sheet, modal and popover (popping
// their layers), clears its capsule, unregisters its popover key, puts the
// popover context back, stops the filter demo (its models), leaves no valid
// undo entry and resets the page state. If render() ran but the page never
// mounted, it stops itself after one frame. Nothing outside screens/kit/
// imports this file.

import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { registerRouteActions } from '../../core/events.js';
import { nodesFromMarkup } from '../../core/markup-nodes.js';
import { pushLayer, popLayer, focusRing } from '../../core/focus-layers.js';
import { showToast, undoToast, UNDO_TOAST_MS } from '../../core/toast.js';
import { pushUndo } from '../../core/undo-stack.js';
import { setCapsule, clearCapsule } from '../../core/capsules.js';
import {
  initPopover, closePopover, isPopoverOpen, popoverAnchor, setPopoverContext, getPopoverContext,
} from '../../components/popover.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../components/popover-content.js';
import { msOf } from '../../components/kit-seg-carry.js';
import {
  tray, card, KIT, button, iconButton, morphButton, morphState, MORPH_DONE_MS, segmented, token, toggle, tickRow, slider,
  livelinessControl, menu, combobox, tip, sourceTrigger, popPressAttrs, sheet, modal, scrim, stat, rollTo,
  progressRing, progressBar, stepTracker, syncDot, SYNC_TONES, table, skeleton, emptyState, banner, filterField,
} from '../../components/kit/index.js';
import { DEMO_PREFIX, demoInit, resetFilterDemo } from './filter-demo.js';
import { fmtSigned, fmtCount } from '../../lib/passport-format.js';

export const LIVE_CAPSULE_ID = 'kitlive';
export const LIVE_SOURCE_ID = 'kitlive-src';
const POP_KEY = 'kitlive:about';
const SCRIM_ID = 'kitlive-scrim';
const MENU_ID = 'kitlive-menu';
const CLOSE = 'kitlive-overlay-close';

// ── timers: every one this module sets, so stopLive() can clear them ────────
let _clock = null;
const _timers = new Set();
const _frames = new Set();
const FRAME_MS = 16;
const clockNow = () => _clock || {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
  frame: typeof requestAnimationFrame === 'function' ? (fn) => requestAnimationFrame(fn) : null,
  cancelFrame: typeof cancelAnimationFrame === 'function' ? (id) => cancelAnimationFrame(id) : null,
};

function later(fn, ms) {
  const c = clockNow();
  const id = c.setTimeout(() => {
    _timers.delete(id);
    try { fn(); } catch (err) { console.error('[kit live] a step failed', err); }
  }, ms);
  _timers.add(id);
  return id;
}

// After the next frame has been drawn: two animation frames, so a page whose
// mount waits for a view transition's swap (it runs after the frame that
// captures the old view) has mounted by then. Without animation frames (a
// test clock, a headless shim): one frame's worth of timer.
function afterFrame(fn) {
  const c = clockNow();
  if (typeof c.frame !== 'function') return later(fn, FRAME_MS);
  const rec = { id: null };
  _frames.add(rec);
  const step = (left) => {
    rec.id = c.frame(() => {
      if (left > 1) { step(left - 1); return; }
      _frames.delete(rec);
      try { fn(); } catch (err) { console.error('[kit live] a step failed', err); }
    });
  };
  step(2);
  return rec;
}

function clearTimers() {
  const c = clockNow();
  for (const id of _timers) c.clearTimeout(id);
  _timers.clear();
  for (const rec of _frames) if (typeof c.cancelFrame === 'function') c.cancelFrame(rec.id);
  _frames.clear();
}

/** Test seam: route this module's timers through a fake clock (null: the real one). */
export function __setLiveClockForTest(clock) {
  clearTimers();
  _clock = clock || null;
}

// A motion token in ms, from the live computed style (Liveliness and Reduce
// Motion change it), with the token's own value when it cannot be read.
function tokenMs(name, fallback) {
  try {
    if (typeof getComputedStyle !== 'function' || typeof document === 'undefined') return fallback;
    const ms = msOf(getComputedStyle(document.documentElement).getPropertyValue(name));
    return ms > 0 ? ms : fallback;
  } catch (_) { return fallback; }
}

// ── page state ──────────────────────────────────────────────────────────────
const TOKEN_POOL = Object.freeze(['TikTok', 'YouTube', 'Apple Music', 'Last 28 days', 'Reels']);
const ROLL_STEPS = Object.freeze([87, 998, 1204, 48200, 125000]);
const RING_TOTAL = 19;
const BAR_TOTAL = 4;
const STEP_NAMES = Object.freeze(['Spotify', 'TikTok', 'Apple Music', 'YouTube']);
const CAPSULE_TOTAL = 12;
const SYNC_WORDS = Object.freeze({ ok: 'Synced', sending: 'Sending', held: 'Held for a look', offline: 'Offline', bad: 'Sync failed' });
const SYNC_COUNTS = Object.freeze({ sending: 3, held: 2 });
const FAST_MS = 120;
const SLOW_MS = 1600;
const WORK_MS = 1000;

function freshState() {
  return {
    seg: 'day',
    tokens: [{ label: 'Instagram' }, { label: 'Spotify' }],
    tokenNext: 0,
    toggle: false,
    tick: false,
    slider: 70,
    combo: 'total',
    menuOpen: false,
    picked: '',
    morph: { done: 'idle', failed: 'idle' },
    rollAt: 1,
    ring: 0,
    bar: 0,
    step: 0,
    capsule: null,
    tone: 0,
    sort: null,
    loading: false,
    loaded: false,
    banner: false,
  };
}

let _m = freshState();
let _running = false;
let _watch = null;
let _seen = false;
let _unregisterPop = null;
let _popCtx = null;
let _popCtxBefore = null;
let _overlay = null;
let _menu = null;
const _fading = new Set();
// The undo entry: one per visit at most. `_visit` changes at every start and
// stop, so an entry from an earlier visit is never valid again.
let _visit = 0;
let _undo = null; // { id, visit, at } while the kit's one entry is live

// ── the specimens ───────────────────────────────────────────────────────────
// The app's icon set (a screen may import it; the kit may not).
const ICON_LINK = icon('link', { size: 16 });

const row = (...items) => `<div class="kitl-row">${items.join('')}</div>`;
const stack = (...items) => `<div class="kitl-stack">${items.join('')}</div>`;
const note = (text) => `<p class="kitl-note">${escapeHtml(text)}</p>`;
// Splice attributes onto a kit button's open tag (a tooltip, a popover
// trigger's aria): the kit button takes no free attributes.
const withAttrs = (html, attrs) => html.replace('<button ', `<button${attrs} `);

const MORPH_WORDS = Object.freeze({
  done: { label: 'Save view', idle: 'Save view', working: 'Saving', done: 'Saved' },
  failed: { label: 'Send', idle: 'Send', working: 'Sending', failed: 'Not sent' },
});

function morphHtml(ends) {
  const w = MORPH_WORDS[ends];
  const st = _m.morph[ends];
  const idle = morphButton({ label: w.label, action: 'kitlive-morph', kind: ends === 'done' ? 'primary' : 'plain', dataAttrs: { ends } });
  if (st === 'idle') return idle;
  const busy = st === 'working' ? ' aria-busy="true"' : '';
  return idle.replace('data-morph="idle"', `data-morph="${st}"${busy}`)
    .replace(/(<button [^>]*>)[\s\S]*<\/button>$/, `$1${morphState(st, w[st])}</button>`);
}

const RELEASES = Object.freeze([
  { id: 'low-tide', cells: { title: 'Low Tide', artist: 'Mara Vale', gained: 12480 } },
  { id: 'paper-moons', cells: { title: 'Paper Moons', artist: 'The Hollow Pines', gained: 8215 } },
  { id: 'northbound', cells: { title: 'Northbound', artist: 'Ivy Calder', gained: 3960 } },
  { id: 'glasshouse', cells: { title: 'Glasshouse', artist: 'Mara Vale', gained: 1702 } },
  { id: 'saltwater', cells: { title: 'Saltwater', artist: 'June Arden', gained: 640 } },
]);
const COLUMNS = Object.freeze([
  { key: 'title', label: 'Release', sortable: true },
  { key: 'artist', label: 'Artist' },
  { key: 'gained', label: 'Gained', align: 'end', sortable: true, format: (v) => fmtSigned(v) },
]);

function sortedRows() {
  const s = _m.sort;
  if (!s) return RELEASES;
  return [...RELEASES].sort((a, b) => {
    const x = a.cells[s.key];
    const y = b.cells[s.key];
    const d = typeof x === 'number' ? x - y : String(x).localeCompare(String(y));
    return s.dir === 'asc' ? d : -d;
  });
}

const CONTENT = Object.freeze(['Studio teaser, 2.4k plays', 'Tour dates reel, 1.9k plays', 'Acoustic take, 860 plays']);

const SOURCE_FACTS = Object.freeze({
  glyph: 'exact',
  source: 'Spotify for Artists, read on screen',
  capturedAt: 'Nov 9, 4:12 PM',
  capturedBy: 'Al, on the studio Mac',
  dataThrough: 'Nov 7',
  basis: 'calendar',
  precision: 'Exact, as the service shows it',
  runGaps: [],
});

// At rest: the empty state (nothing loaded yet). A load swaps the skeleton
// for content, fast or slow.
function loadedHtml() {
  if (_m.loading) return skeleton({ kind: 'rows', rows: 3 });
  if (!_m.loaded) return emptyState({ line: 'Nothing loaded yet.' });
  return `<ul class="kitl-list">${CONTENT.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>`;
}

function currentMotion() {
  try {
    const el = typeof document !== 'undefined' ? document.documentElement : null;
    const m = el && typeof el.getAttribute === 'function' ? el.getAttribute('data-motion') : null;
    return m || 'standard';
  } catch (_) { return 'standard'; }
}

const SPEC = {
  button: () => row(
    button({ label: 'Press me', kind: 'plain', action: 'kitlive-press' }),
    morphHtml('done'),
    morphHtml('failed'),
  ),
  segmented: () => segmented({
    action: 'kitlive-seg',
    ariaLabel: 'Range',
    current: _m.seg,
    options: [{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }],
  }),
  token: () => row(
    `<div class="kit-token-row">${_m.tokens.map((t) => token({
      label: t.label, removeAction: 'kitlive-token-remove', dataAttrs: { label: t.label }, entering: t.entering === true,
    })).join('')}</div>`,
    button({ label: 'Add one', kind: 'quiet', size: 'sm', action: 'kitlive-token-add' }),
  ),
  field: () => stack(
    toggle({ on: _m.toggle, label: 'Colour-blind safe charts', action: 'kitlive-toggle' }),
    tickRow({ id: 'kitlive-tick', checked: _m.tick, label: 'Spotify', hint: 'All time', action: 'kitlive-tick' }),
    slider({ id: 'kitlive-slider', label: 'Glass', action: 'kitlive-slider', min: 0, max: 100, step: 5, value: _m.slider }),
  ),
  liveliness: () => livelinessControl(currentMotion(), { id: 'kitlive-liveliness' }),
  menu: () => stack(
    row(
      `<div class="kitl-anchor">${withAttrs(
        button({ label: 'Actions', kind: 'plain', action: 'kitlive-menu' }),
        ` aria-haspopup="menu" aria-expanded="${_m.menuOpen ? 'true' : 'false'}" aria-controls="${MENU_ID}"`,
      )}${_m.menuOpen ? menu({
        id: MENU_ID,
        ariaLabel: 'Post actions',
        items: [
          { label: 'Rename', action: 'kitlive-menu-pick', dataAttrs: { pick: 'Rename' } },
          { label: 'Duplicate', action: 'kitlive-menu-pick', dataAttrs: { pick: 'Duplicate' } },
          { divider: true },
          { label: 'Hide from reports', action: 'kitlive-menu-pick', dataAttrs: { pick: 'Hide from reports' } },
        ],
      }) : ''}</div>`,
      combobox({
        id: 'kitlive-combo', label: 'Show', action: 'kitlive-combo', current: _m.combo,
        options: [{ value: 'total', label: 'Total' }, { value: 'per-day', label: 'Per day' }, { value: 'change', label: 'Change' }],
      }),
    ),
    note(_m.picked ? `Picked: ${_m.picked}` : 'Nothing picked yet'),
  ),
  tooltip: () => row(
    withAttrs(iconButton({ icon: ICON_LINK, label: 'Copy link', kind: 'plain' }), tip('Copy link', { keys: ['⌘', 'C'] })),
    withAttrs(button({ label: 'Export', kind: 'plain' }), tip('Export this view')),
  ),
  'source-card': () => row(
    `<div class="kit-source-num"><span class="kit-source-num__label">Monthly listeners</span>`
      + `<span class="kit-source-num__fig">${sourceTrigger({ id: LIVE_SOURCE_ID, label: '48,200' })}</span></div>`,
    withAttrs(button({ label: 'About this number', kind: 'quiet', size: 'sm' }), popPressAttrs({ pop: POP_KEY, controls: 'pop' })),
  ),
  sheet: () => row(
    button({ label: 'Open sheet', kind: 'plain', action: 'kitlive-open', dataAttrs: { which: 'sheet' } }),
    button({ label: 'Open modal', kind: 'plain', action: 'kitlive-open', dataAttrs: { which: 'modal' } }),
  ),
  toast: () => row(
    button({ label: 'Info', kind: 'plain', size: 'sm', action: 'kitlive-toast', dataAttrs: { kind: 'info' } }),
    button({ label: 'Done', kind: 'plain', size: 'sm', action: 'kitlive-toast', dataAttrs: { kind: 'success' } }),
    button({ label: 'Needs you', kind: 'plain', size: 'sm', action: 'kitlive-toast', dataAttrs: { kind: 'warn' } }),
    button({ label: 'Broken', kind: 'plain', size: 'sm', action: 'kitlive-toast', dataAttrs: { kind: 'error' } }),
    button({ label: 'With undo', kind: 'plain', size: 'sm', action: 'kitlive-toast', dataAttrs: { kind: 'undo' } }),
  ),
  stat: () => stack(
    stat({ label: 'Monthly listeners', value: ROLL_STEPS[_m.rollAt], source: { id: LIVE_SOURCE_ID } }),
    row(
      button({ label: 'Roll up', kind: 'plain', size: 'sm', action: 'kitlive-roll', dataAttrs: { dir: 'up' } }),
      button({ label: 'Roll down', kind: 'plain', size: 'sm', action: 'kitlive-roll', dataAttrs: { dir: 'down' } }),
    ),
  ),
  progress: () => stack(
    row(
      progressRing({ value: _m.ring, total: RING_TOTAL, size: 40, label: 'Captured' }),
      `<div class="kitl-grow">${progressBar({ value: _m.bar, total: BAR_TOTAL, label: 'Backup', next: _m.bar >= BAR_TOTAL ? 'Backup saved on this Mac' : `Next: step ${_m.bar + 1} of ${BAR_TOTAL}` })}</div>`,
    ),
    stepTracker({
      steps: STEP_NAMES.map((label, i) => ({ label, state: i < _m.step ? 'done' : i === _m.step ? 'now' : 'todo' })),
      current: Math.min(_m.step, STEP_NAMES.length - 1),
    }),
    row(
      button({ label: 'Advance', kind: 'plain', size: 'sm', action: 'kitlive-advance' }),
      button({ label: 'Reset', kind: 'quiet', size: 'sm', action: 'kitlive-reset' }),
    ),
  ),
  capsule: () => stack(
    row(
      button({ label: 'Start', kind: 'plain', size: 'sm', action: 'kitlive-capsule', dataAttrs: { step: 'start' } }),
      button({ label: 'Advance', kind: 'plain', size: 'sm', action: 'kitlive-capsule', dataAttrs: { step: 'advance' } }),
      button({ label: 'Finish', kind: 'plain', size: 'sm', action: 'kitlive-capsule', dataAttrs: { step: 'finish' } }),
      button({ label: 'Clear', kind: 'quiet', size: 'sm', action: 'kitlive-capsule', dataAttrs: { step: 'clear' } }),
    ),
    note('It shows in the top bar, beside search.'),
  ),
  'sync-dot': () => {
    const tone = SYNC_TONES[_m.tone % SYNC_TONES.length];
    return row(
      `<span class="kitl-sync">${syncDot({ tone, count: SYNC_COUNTS[tone], label: SYNC_WORDS[tone] })}`
        + `<span class="kitl-note">${escapeHtml(SYNC_WORDS[tone])}</span></span>`,
      button({ label: 'Next tone', kind: 'plain', size: 'sm', action: 'kitlive-sync' }),
    );
  },
  table: () => table({
    id: 'kitlive-table', caption: { text: 'Releases by streams gained', hidden: true }, columns: COLUMNS,
    rows: sortedRows(), sort: _m.sort, action: 'kitlive-sort',
  }),
  // A fast load lands inside the skeleton's hold (it never shows); a slow one
  // lands after it (the skeleton shows). Both end on content.
  empty: () => stack(
    `<div class="kitl-load">${loadedHtml()}</div>`,
    row(
      button({ label: 'Load fast', kind: 'plain', size: 'sm', action: 'kitlive-load', dataAttrs: { speed: 'fast' } }),
      button({ label: 'Load slow', kind: 'plain', size: 'sm', action: 'kitlive-load', dataAttrs: { speed: 'slow' } }),
    ),
  ),
  banner: () => (_m.banner
    ? banner({ tone: 'needs-you', text: 'Two team updates are held for a look.', action: { label: 'Dismiss', action: 'kitlive-banner' } })
    : button({ label: 'Show banner', kind: 'plain', action: 'kitlive-banner' })),
  'filter-field': () => filterField({
    id: 'kitlive-filter', label: 'Filter posts', actionPrefix: DEMO_PREFIX, inline: true, ...demoInit(),
  }),
};

// One name for one thing on the page: a specimen that is a KIT entry is
// titled as its tray below is (components/kit/index.js KIT). Liveliness is
// not a KIT entry and keeps its own name.
const KIT_TITLE = Object.freeze(Object.fromEntries(KIT.map((k) => [k.id, k.title])));

/** The specimens, in the dispatch's order: id, title and what to do. */
export const LIVE_ITEMS = Object.freeze([
  ['button', 'Press it'],
  ['segmented', 'Press a tab'],
  ['token', 'Add one, remove one'],
  ['field', 'Flip it, tick it, drag it'],
  ['liveliness', 'Drag it', 'Liveliness'],
  ['menu', 'Open it, pick one'],
  ['tooltip', 'Hover it or tab to it'],
  ['source-card', 'Open it'],
  ['sheet', 'Open each'],
  ['toast', 'Raise one'],
  ['stat', 'Roll it'],
  ['progress', 'Advance it'],
  ['capsule', 'Start it'],
  ['sync-dot', 'Step it'],
  ['table', 'Sort it'],
  ['empty', 'Load it'],
  ['banner', 'Show it, dismiss it'],
  ['filter-field', 'Type in it'],
].map(([id, todo, own]) => Object.freeze({ id, title: KIT_TITLE[id] || own, todo })));

// The table and the filter field need the tray's width; the rest pair up.
const WIDE = new Set(['table', 'filter-field']);

function cellHtml(item) {
  return `<figure class="kitp-spec${WIDE.has(item.id) ? ' kitl-wide' : ''}">`
    + card({ body: `<div class="kitl-spec" data-live="${escapeHtml(item.id)}">${SPEC[item.id]()}</div>`, cls: 'kitp-stage kitl-stage' })
    + `<figcaption class="kitp-cap"><span class="kitp-state">${escapeHtml(item.title)}</span>`
    + `<span class="kitp-label" title="${escapeHtml(item.todo)}">${escapeHtml(item.todo)}</span></figcaption></figure>`;
}

/**
 * liveTrayHtml() -> the "Try it" tray, drawn from the page state. A full
 * render draws the menu closed: an open menu's layer and listener go first,
 * so the trigger, the drawn menu and the stack agree.
 */
export function liveTrayHtml() {
  dropMenu();
  const meta = `<span class="kitp-meta">${LIVE_ITEMS.length} working specimens</span>`;
  const body = `<div class="kitl-specs">${LIVE_ITEMS.map(cellHtml).join('')}</div>`;
  return '<div class="kitp-entry kitl" data-kit-live="live">'
    + tray({ id: 'kit-live', label: 'Try it', actions: meta, body })
    + '</div>';
}

// ── redraw one specimen ─────────────────────────────────────────────────────
const docNow = (node) => (node && node.ownerDocument) || (typeof document !== 'undefined' ? document : null);

function hostOf(id, doc = docNow()) {
  return doc && typeof doc.querySelector === 'function' ? doc.querySelector(`[data-live="${id}"]`) : null;
}

const SIG_ATTRS = ['data-value', 'data-sort-key', 'data-which', 'data-kind', 'data-dir', 'data-step', 'data-speed', 'data-ends', 'data-label'];

// A selector that finds "the same control" in the redrawn specimen.
function signature(el) {
  if (!el || typeof el.getAttribute !== 'function') return null;
  if (el.id) return `#${el.id}`;
  const action = el.getAttribute('data-action');
  if (!action) return null;
  let sel = `[data-action="${action}"]`;
  for (const a of SIG_ATTRS) {
    const v = el.getAttribute(a);
    if (v != null) sel += `[${a}="${String(v).replace(/"/g, '\\"')}"]`;
  }
  return sel;
}

function firstControl(host) {
  return host.querySelector('[data-action]') || host.querySelector('button, input');
}

// Inline motion values carried across a redraw, so a CSS transition runs
// from the old value to the new one (the ring's arc and the bar's fill).
const CARRY = Object.freeze([['.kit-ring__arc', '--ring-p'], ['.kit-bar__fill', '--bar-f']]);

function repaint(id, { focus } = {}) {
  const host = hostOf(id);
  if (!host) return false;
  const doc = host.ownerDocument;
  const active = doc.activeElement;
  const had = active && active !== host && typeof host.contains === 'function' && host.contains(active);
  const sig = had ? signature(active) : null;
  const old = CARRY.map(([sel, prop]) => Array.from(host.querySelectorAll(sel)).map((n) => n.style.getPropertyValue(prop)));
  const nodes = nodesFromMarkup(SPEC[id](), doc);
  const holder = { querySelectorAll: (sel) => nodes.flatMap((n) => (n.nodeType === 1 ? [...(n.matches && n.matches(sel) ? [n] : []), ...Array.from(n.querySelectorAll(sel))] : [])) };
  const next = CARRY.map(([sel, prop], i) => holder.querySelectorAll(sel).map((n, j) => {
    const want = n.style.getPropertyValue(prop);
    if (old[i][j] != null && old[i][j] !== '' && old[i][j] !== want) n.style.setProperty(prop, old[i][j]);
    return [n, prop, want];
  }));
  for (const n of Array.from(host.childNodes)) host.removeChild(n);
  for (const n of nodes) host.appendChild(n);
  const moved = next.flat();
  if (moved.length) {
    if (typeof host.getBoundingClientRect === 'function') host.getBoundingClientRect(); // one style pass at the old values
    for (const [n, prop, want] of moved) n.style.setProperty(prop, want);
  }
  const target = focus === undefined
    ? (had ? ((sig && host.querySelector(sig)) || firstControl(host)) : null)
    : focus;
  if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  return true;
}

// ── the morph button: in place, as the kit contract says ────────────────────
function paintMorph(ends) {
  const host = hostOf('button');
  const btn = host ? host.querySelector(`[data-ends="${ends}"]`) : null;
  if (!btn) return;
  const st = _m.morph[ends];
  btn.setAttribute('data-morph', st);
  if (st === 'working') btn.setAttribute('aria-busy', 'true');
  else btn.removeAttribute('aria-busy');
  for (const n of Array.from(btn.childNodes)) btn.removeChild(n);
  for (const n of nodesFromMarkup(morphState(st, MORPH_WORDS[ends][st]), btn.ownerDocument)) btn.appendChild(n);
}

function runMorph(ends) {
  if (_m.morph[ends] !== 'idle') return;
  _m.morph[ends] = 'working';
  paintMorph(ends);
  later(() => {
    _m.morph[ends] = ends;
    paintMorph(ends);
    later(() => { _m.morph[ends] = 'idle'; paintMorph(ends); }, MORPH_DONE_MS);
  }, WORK_MS);
}

// ── the menu: a layer on the one stack ─────────────────────────────────────
// It closes as the app's menus do: on Escape (the stack), on a pick, on a
// press outside it and when focus leaves it by Tab. The app's dropdown engine
// (components/dropdown.js) cannot drive it: that engine mirrors a native
// <select> (.sa-dd-wrap, role="listbox" options, a picked value written back
// to the select), and this is an action menu (role="menuitem" rows that each
// run an action). So it matches the engine's two behaviours instead: an
// outside press (a document pointerdown, the engine's and app.js's own
// convention, on only while the menu is open) and Tab (the stack's `tab`
// hook: the menu closes, focus goes back to the trigger and the browser's own
// Tab moves on from there, as a menu button does).
const within = (root, node) => !!(root && node && typeof root.contains === 'function' && root.contains(node));

function onOutsidePress(event) {
  const m = _menu;
  if (!m) return;
  const t = event && event.target;
  if (within(m.el, t) || within(m.trigger, t)) return; // inside, or the toggle's own press
  closeMenu();
}

function unlisten(m) {
  if (m && m.doc && typeof m.doc.removeEventListener === 'function') m.doc.removeEventListener('pointerdown', onOutsidePress, true);
}

function fadeMenu() {
  const m = _menu;
  _menu = null;
  _m.menuOpen = false;
  if (!m) return;
  unlisten(m);
  if (m.trigger && typeof m.trigger.setAttribute === 'function') m.trigger.setAttribute('aria-expanded', 'false');
  if (m.el && m.el.classList) {
    m.el.classList.add('is-closing');
    // It sits after the trigger in page order: while it fades it takes no
    // focus, so a Tab from the trigger moves past it, not back into it.
    if (typeof m.el.setAttribute === 'function') m.el.setAttribute('inert', '');
    _fading.add(m.el);
    later(() => { _fading.delete(m.el); if (m.el.parentNode) m.el.parentNode.removeChild(m.el); }, tokenMs('--dur-fast', 120));
  }
}

// Gone at once, no fade, no focus move: a full render or a stop.
function dropMenu() {
  const m = _menu;
  _menu = null;
  _m.menuOpen = false;
  if (!m) return;
  unlisten(m);
  popLayer(m.layer, { restoreFocus: false });
  removeNode(m.el);
}

function openMenu() {
  _m.menuOpen = true;
  repaint('menu', { focus: null });
  const host = hostOf('menu');
  const el = host && host.ownerDocument.getElementById(MENU_ID);
  const trigger = host && host.querySelector('[data-action="kitlive-menu"]');
  if (!el || !trigger) { _m.menuOpen = false; return; }
  const doc = el.ownerDocument;
  const layer = pushLayer({
    root: el,
    opener: trigger,
    // Tab is the layer's: it closes the menu and lets the browser move on.
    modal: true,
    tab: () => { closeMenu(); return false; },
    onClose: () => { fadeMenu(); return true; },
    doc,
  });
  _menu = { el, trigger, layer, doc };
  if (typeof doc.addEventListener === 'function') doc.addEventListener('pointerdown', onOutsidePress, true);
  const first = el.querySelector('[role="menuitem"][tabindex="0"]');
  if (first) first.focus({ preventScroll: true });
}

function closeMenu() {
  if (!_menu) return;
  popLayer(_menu.layer);
  fadeMenu();
}

// ── the sheet and the modal: the real overlay, over the page ────────────────
function removeNode(n) { if (n && n.parentNode) n.parentNode.removeChild(n); }

function fadeOverlay() {
  const o = _overlay;
  _overlay = null;
  if (!o) return;
  o.root.classList.add('is-closing');
  if (o.box && o.box.classList) o.box.classList.add('is-closing');
  _fading.add(o.root);
  later(() => { _fading.delete(o.root); removeNode(o.root); }, tokenMs('--dur', 280));
}

function closeOverlay() {
  if (!_overlay) return;
  popLayer(_overlay.layer);
  fadeOverlay();
}

function dropOverlay() {
  if (_overlay) { popLayer(_overlay.layer, { restoreFocus: false }); removeNode(_overlay.root); _overlay = null; }
}

function openOverlay(which, opener) {
  const doc = docNow(opener);
  if (!doc || !doc.body) return;
  dropOverlay();
  for (const n of Array.from(_fading)) if (n.id === SCRIM_ID) { _fading.delete(n); removeNode(n); }
  const dialog = which === 'modal'
    ? modal({
      id: 'kitlive-modal',
      title: 'Leave without saving?',
      body: '<p class="kit-modal__text">Your note on Low Tide is not saved yet.</p>',
      actions: button({ label: 'Keep editing', kind: 'plain', action: CLOSE }) + button({ label: 'Leave', kind: 'primary', action: CLOSE }),
      closeAction: CLOSE,
    })
    : sheet({
      id: 'kitlive-sheet',
      title: 'Note on Low Tide',
      body: '<p class="kitl-note">A sheet comes in from the side. Escape, the close button or the backdrop closes it, and focus goes back to the button that opened it.</p>',
      foot: button({ label: 'Cancel', kind: 'plain', action: CLOSE }) + button({ label: 'Save note', kind: 'primary', action: CLOSE }),
      closeAction: CLOSE,
    });
  for (const n of nodesFromMarkup(scrim({ id: SCRIM_ID, body: dialog, action: CLOSE }), doc)) doc.body.appendChild(n);
  const root = doc.getElementById(SCRIM_ID);
  const box = root ? root.querySelector('[role="dialog"]') : null;
  if (!root || !box) return;
  const layer = pushLayer({ root: box, opener, modal: true, onClose: () => { fadeOverlay(); return true; }, doc });
  _overlay = { root, box, layer };
  const ring = focusRing(box, doc);
  if (ring && ring[0]) ring[0].focus({ preventScroll: true });
}

// ── the popover key and context ─────────────────────────────────────────────
function aboutPop() {
  return popKicker('Monthly listeners')
    + popBody('People who played at least one track in the last 28 days.')
    + popMeta('Read from Spotify for Artists; the service counts it, not this app.');
}

// ── the undo entry: on the app's real stack, so it is kept on a short lead ──
// One entry at a time: a press while the kit's entry is still live raises the
// toast on that same entry (no second slot of the stack's 20 is taken). It is
// valid only during the visit that pushed it, while it is still the kit's
// entry, and for the toast's 10 s.
function kitUndoId() {
  const now = Date.now();
  if (_undo && _undo.visit === _visit && now - _undo.at < UNDO_TOAST_MS) return _undo.id;
  const visit = _visit;
  const rec = { id: null, visit, at: now };
  rec.id = pushUndo({
    label: 'Hide Low Tide',
    undo: () => { if (_undo === rec) _undo = null; return true; },
    valid: () => _running && visit === _visit && _undo === rec,
    ttlMs: UNDO_TOAST_MS,
  });
  _undo = rec;
  return rec.id;
}

// ── actions ─────────────────────────────────────────────────────────────────
const attr = (t, name) => (t && typeof t.getAttribute === 'function' ? t.getAttribute(name) : null);
const onClick = (fn) => (target, ctx, eventType, event) => {
  if (eventType && eventType !== 'click') return undefined;
  if (!_running) startLive();
  return fn(target, ctx, event);
};

export const LIVE_ACTIONS = Object.freeze({
  'kitlive-press': onClick(() => {}),
  'kitlive-morph': onClick((t) => { const ends = attr(t, 'data-ends'); if (MORPH_WORDS[ends]) runMorph(ends); }),
  'kitlive-seg': onClick((t) => {
    const v = attr(t, 'data-value');
    if (!v || v === _m.seg) return;
    _m.seg = v;
    repaint('segmented');
  }),
  'kitlive-token-add': onClick(() => {
    const label = TOKEN_POOL[_m.tokenNext % TOKEN_POOL.length];
    _m.tokenNext += 1;
    _m.tokens = _m.tokens.filter((x) => x.label !== label).map((x) => ({ label: x.label }));
    _m.tokens.push({ label, entering: true });
    repaint('token');
  }),
  'kitlive-token-remove': onClick((t) => {
    const label = attr(t, 'data-label');
    const at = _m.tokens.findIndex((x) => x.label === label);
    if (at < 0) return;
    _m.tokens = _m.tokens.filter((_, i) => i !== at).map((x) => ({ label: x.label }));
    const hadFocus = !!(t && t.ownerDocument && t.ownerDocument.activeElement === t);
    repaint('token', { focus: null });
    // The pressed remove button is gone: focus goes to the next one, else to Add one.
    const host = hostOf('token');
    if (hadFocus && host) {
      const xs = Array.from(host.querySelectorAll('[data-action="kitlive-token-remove"]'));
      const next = xs[Math.min(at, xs.length - 1)] || host.querySelector('[data-action="kitlive-token-add"]');
      if (next) next.focus({ preventScroll: true });
    }
  }),
  'kitlive-toggle': onClick(() => { _m.toggle = !_m.toggle; repaint('field'); }),
  // The tick row and the slider are native controls already in their new
  // state: the model follows, nothing is redrawn (a redraw would end a drag).
  'kitlive-tick': (target, _ctx, eventType) => {
    if (eventType !== 'change') return;
    _m.tick = !!target.checked;
  },
  'kitlive-slider': (target, _ctx, eventType) => {
    if (eventType !== 'input' && eventType !== 'change') return;
    const v = Math.min(100, Math.max(0, Number(target.value) || 0));
    _m.slider = v;
    const wrap = typeof target.closest === 'function' ? target.closest('.kit-slider') : null;
    if (!wrap) return;
    wrap.style.setProperty('--val', String(v / 100));
    const out = wrap.querySelector('.kit-slider__out');
    if (out) out.textContent = fmtCount(v);
  },
  'kitlive-combo': (target, _ctx, eventType) => {
    if (eventType !== 'change') return;
    _m.combo = String(target.value || _m.combo);
  },
  'kitlive-menu': onClick(() => { if (_menu) closeMenu(); else openMenu(); }),
  'kitlive-menu-pick': onClick((t) => {
    _m.picked = attr(t, 'data-pick') || '';
    closeMenu();
    const n = hostOf('menu') && hostOf('menu').querySelector('.kitl-note');
    if (n) n.textContent = `Picked: ${_m.picked}`;
  }),
  'kitlive-open': onClick((t) => openOverlay(attr(t, 'data-which') === 'modal' ? 'modal' : 'sheet', t)),
  [CLOSE]: onClick(() => closeOverlay()),
  'kitlive-toast': onClick((t) => {
    const kind = attr(t, 'data-kind');
    if (kind === 'undo') {
      undoToast('Low Tide is hidden from reports.', kitUndoId());
      return;
    }
    const words = {
      info: 'Capture is manual: press Capture when you are ready.',
      success: 'Backup saved on this Mac.',
      warn: 'Two team updates are held for a look.',
      error: 'Spotify did not answer. Try again in a minute.',
    };
    if (words[kind]) showToast(kind, words[kind]);
  }),
  'kitlive-roll': onClick((t) => {
    const up = attr(t, 'data-dir') === 'up';
    const at = Math.min(ROLL_STEPS.length - 1, Math.max(0, _m.rollAt + (up ? 1 : -1)));
    if (at === _m.rollAt) return;
    _m.rollAt = at;
    const host = hostOf('stat');
    const el = host && host.querySelector('.kit-roll');
    if (!el || !rollTo(el, ROLL_STEPS[at])) repaint('stat');
  }),
  'kitlive-advance': onClick(() => {
    _m.ring = Math.min(RING_TOTAL, _m.ring + 5);
    _m.bar = Math.min(BAR_TOTAL, _m.bar + 1);
    _m.step = Math.min(STEP_NAMES.length, _m.step + 1);
    repaint('progress');
  }),
  'kitlive-reset': onClick(() => { _m.ring = 0; _m.bar = 0; _m.step = 0; repaint('progress'); }),
  'kitlive-capsule': onClick((t) => {
    const step = attr(t, 'data-step');
    const model = (value) => ({ kind: 'capture', ring: { value, total: CAPSULE_TOTAL }, title: 'Capturing', detail: 'A kit page sample' });
    if (step === 'start') { _m.capsule = 0; setCapsule(LIVE_CAPSULE_ID, model(0)); }
    else if (step === 'advance' && _m.capsule != null) { _m.capsule = Math.min(CAPSULE_TOTAL, _m.capsule + 3); setCapsule(LIVE_CAPSULE_ID, model(_m.capsule)); }
    else if (step === 'finish' && _m.capsule != null) { _m.capsule = null; clearCapsule(LIVE_CAPSULE_ID, { done: true, title: 'Captured' }); }
    else if (step === 'clear') { _m.capsule = null; clearCapsule(LIVE_CAPSULE_ID); }
  }),
  'kitlive-sync': onClick(() => { _m.tone = (_m.tone + 1) % SYNC_TONES.length; repaint('sync-dot'); }),
  'kitlive-sort': onClick((t) => {
    const key = attr(t, 'data-sort-key');
    if (!COLUMNS.some((c) => c.key === key && c.sortable)) return;
    const s = _m.sort;
    _m.sort = s && s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'title' ? 'asc' : 'desc' };
    repaint('table');
  }),
  'kitlive-load': onClick((t) => {
    if (_m.loading) return;
    _m.loading = true;
    repaint('empty');
    const speed = attr(t, 'data-speed') === 'slow' ? 'slow' : 'fast';
    later(() => { _m.loading = false; _m.loaded = true; repaint('empty'); }, speed === 'slow' ? SLOW_MS : FAST_MS);
  }),
  'kitlive-banner': onClick(() => { _m.banner = !_m.banner; repaint('banner'); }),
});

registerRouteActions('kit', LIVE_ACTIONS);

// ── the lifecycle ───────────────────────────────────────────────────────────
const pageOn = (doc) => !!(doc && typeof doc.querySelector === 'function' && doc.querySelector('[data-kit-page]'));

/** isLiveRunning() -> true between startLive() and stopLive(). */
export function isLiveRunning() { return _running; }

/**
 * startLive() -> true when it started (or was running). Called by the kit
 * screen's render(); idempotent; a no-op without a document.
 */
export function startLive() {
  if (_running) return true;
  if (typeof document === 'undefined' || !document) return false;
  _running = true;
  _visit += 1;
  _seen = pageOn(document);
  try { initPopover(); } catch (err) { console.error('[kit live] popover engine', err); }
  try { _unregisterPop = registerPopKeys({ [POP_KEY]: aboutPop }); } catch (err) { console.error('[kit live] popover key', err); _unregisterPop = null; }
  _popCtxBefore = getPopoverContext();
  _popCtx = { sourceCards: { [LIVE_SOURCE_ID]: SOURCE_FACTS } };
  setPopoverContext(_popCtx);
  if (typeof MutationObserver === 'function' && document.body) {
    _watch = new MutationObserver(() => {
      if (pageOn(document)) { _seen = true; return; }
      if (_seen) stopLive();
    });
    _watch.observe(document.body, { childList: true, subtree: true });
  }
  // render() ran but the page never came: stop after one frame rather than
  // leave the observer, the popover key and the context override alive.
  if (!_seen) afterFrame(() => { if (_running && !_seen && !pageOn(document)) stopLive(); });
  return true;
}

/** stopLive() — everything startLive() and the presses set up, undone. */
export function stopLive() {
  if (_watch) { _watch.disconnect(); _watch = null; }
  clearTimers();
  dropMenu();
  dropOverlay();
  for (const n of _fading) removeNode(n);
  _fading.clear();
  try {
    const a = isPopoverOpen() ? popoverAnchor() : null;
    if (a && typeof a.closest === 'function' && a.closest('[data-kit-live]')) closePopover(true);
  } catch (err) { console.error('[kit live] popover close', err); }
  if (_unregisterPop) { _unregisterPop(); _unregisterPop = null; }
  if (_popCtx && getPopoverContext() === _popCtx) setPopoverContext(_popCtxBefore);
  _popCtx = null;
  _popCtxBefore = null;
  clearCapsule(LIVE_CAPSULE_ID);
  resetFilterDemo();
  _undo = null;
  _visit += 1;
  _m = freshState();
  _running = false;
  _seen = false;
}
