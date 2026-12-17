// components/weekly-bars.js — the one place the weekly-change / running-total
// choice lives (2026-09-27 optimize-16 w2c; owner ruling "weekly-change bars
// by default"). The drawing is the chart kernel's (components/chart-kernel.js
// weeklyChange, renderWeeklyBars, renderWeeklySpark, weeklyHeroText); this
// file only remembers which face a chart family shows and swaps it.
//
//   weeklyMode(family)            → 'bars' (default) | 'total'
//   setWeeklyMode(family, mode)   → remembers it (localStorage, try/catch)
//   weeklyToggle(family, mode)    → the two-button switch ("Weekly change" /
//                                   "Running total"), data-action="weekly:mode"
//   weeklyFaces(family, mode, { bars, total }) → both faces in one wrapper;
//                                   the inactive one is `hidden`, so a click
//                                   swaps them with no re-render or refetch.
//
// A family is a noun the owner would recognise ('followers'): every chart of
// that family (Audience's panels, the Roster's cells, the Present deck) shows
// the same face, and one click changes all of them on the page.
//
// Renderer law: vanilla ESM, HTML strings, escapeHtml, one delegated action.
import { escapeHtml } from '../lib.js';
import { registerActions } from '../core/events.js';

export const WEEKLY_MODE_KEY = 'sa_weekly_mode';
export const WEEKLY_MODES = Object.freeze(['bars', 'total']);
const WORDS = Object.freeze({ bars: 'Weekly change', total: 'Running total' });

function _all() {
  try {
    const raw = globalThis.localStorage ? globalThis.localStorage.getItem(WEEKLY_MODE_KEY) : null;
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) {
    return {};
  }
}

function _fam(family) {
  return String(family || 'followers').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'followers';
}

/** weeklyMode(family) → 'bars' | 'total'. Bars unless the owner chose the total. */
export function weeklyMode(family) {
  const v = _all()[_fam(family)];
  return v === 'total' ? 'total' : 'bars';
}

/** setWeeklyMode(family, mode) → true when remembered. */
export function setWeeklyMode(family, mode) {
  if (!WEEKLY_MODES.includes(mode)) return false;
  try {
    if (!globalThis.localStorage) return false;
    const all = _all();
    all[_fam(family)] = mode;
    globalThis.localStorage.setItem(WEEKLY_MODE_KEY, JSON.stringify(all));
    return true;
  } catch (_) {
    return false;
  }
}

/** weeklyToggle(family, mode, { label }) → the switch between the two faces. */
export function weeklyToggle(family, mode = weeklyMode(family), { label = 'Show' } = {}) {
  const f = _fam(family);
  const btn = (m) => `<button type="button" class="ck-wk-tog__b" data-action="weekly:mode" data-wk-family="${escapeHtml(f)}" data-wk-mode="${m}"`
    + ` aria-pressed="${mode === m ? 'true' : 'false'}">${escapeHtml(WORDS[m])}</button>`;
  return `<span class="ck-wk-tog" role="group" aria-label="${escapeHtml(label)}" data-wk-toggle="${escapeHtml(f)}">${btn('bars')}${btn('total')}</span>`;
}

/**
 * weeklyFaces(family, mode, { bars, total, cls }) → both faces of one chart.
 * An empty face falls back to the other (a rolling gauge has no bars).
 */
export function weeklyFaces(family, mode = weeklyMode(family), { bars = '', total = '', cls = '' } = {}) {
  const f = _fam(family);
  // A face passed as null is "not drawn yet": an empty, hidden placeholder
  // that the screen fills when it is first shown (Audience draws only the
  // face on screen, then the other on the switch). '' means no such face.
  let show = mode === 'total' ? 'total' : 'bars';
  if (show === 'bars' && !bars) show = 'total';
  if (show === 'total' && !total) show = 'bars';
  const face = (m, html) => {
    if (html === null) return `<div class="ck-wk-face" data-wk-face="${m}" data-wk-pending hidden></div>`;
    return html ? `<div class="ck-wk-face" data-wk-face="${m}"${show === m ? '' : ' hidden'}>${html}</div>` : '';
  };
  return `<div class="ck-wk-faces${cls ? ' ' + escapeHtml(cls) : ''}" data-wk-faces="${escapeHtml(f)}" data-wk-show="${show}">`
    + face('bars', bars) + face('total', total) + '</div>';
}

/**
 * applyWeeklyMode(root, family, mode) — swaps every chart of the family under
 * `root` to `mode` and presses the matching toggle buttons. DOM only.
 */
export function applyWeeklyMode(root, family, mode) {
  if (!root || typeof root.querySelectorAll !== 'function') return 0;
  const f = _fam(family);
  let n = 0;
  for (const box of root.querySelectorAll(`[data-wk-faces="${f}"]`)) {
    const faces = box.querySelectorAll(':scope > [data-wk-face]');
    const has = Array.from(faces).some((el) => el.getAttribute('data-wk-face') === mode);
    const show = has ? mode : (faces[0] ? faces[0].getAttribute('data-wk-face') : mode);
    for (const el of faces) el.hidden = el.getAttribute('data-wk-face') !== show;
    box.setAttribute('data-wk-show', show);
    n += 1;
  }
  for (const b of root.querySelectorAll(`[data-action="weekly:mode"][data-wk-family="${f}"]`)) {
    b.setAttribute('aria-pressed', b.getAttribute('data-wk-mode') === mode ? 'true' : 'false');
  }
  return n;
}

registerActions({
  'weekly:mode': (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const d = target && target.dataset ? target.dataset : {};
    const mode = d.wkMode;
    if (!WEEKLY_MODES.includes(mode)) return;
    setWeeklyMode(d.wkFamily, mode);
    if (typeof document === 'undefined') return;
    applyWeeklyMode(document, d.wkFamily, mode);
    // Screens that place overlays on a face (Audience's "first reading as
    // followers" label) re-measure once the face is visible.
    try { document.dispatchEvent(new CustomEvent('weekly:mode', { detail: { family: d.wkFamily, mode } })); } catch (_) { /* no CustomEvent */ }
  },
});
