// screens/explore/ask-select.js — U17 (optimize-16, 2026-09-24): COMPARE AS AN
// ACTION. The selection toggle a ranked list row carries, and the selection
// slice's pure helpers.
//
// Its own tiny module (imports lib.js only) because the family bodies that draw
// the toggle (families/growth.js, families/outliers.js) sit inside the
// view.js ↔ families import cycle; nothing here can close a second one.
//
// THE SLICE lives on `state.exploreAsk.sel`:
//   { kind: 'releases' | 'posts' | null, ids: string[], labels: { [id]: string } }
// One KIND at a time — Compare compares like with like (its own E-principle:
// posts with posts, releases with releases), so picking a post after two
// releases starts a new selection rather than mixing them.

import { escapeHtml } from '../../lib.js';

/** Compare's own subject budget (compare/derive.js MAX_SUBJECTS). */
export const ASK_SEL_MAX = 5;
export const ASK_SEL_MIN = 2;

export function emptySel() {
  return { kind: null, ids: [], labels: {} };
}

/** Repair any stored/partial slice into the documented shape. */
export function ensureSel(sel) {
  const s = (sel && typeof sel === 'object') ? sel : {};
  const kind = s.kind === 'releases' || s.kind === 'posts' ? s.kind : null;
  const ids = kind && Array.isArray(s.ids) ? s.ids.map(String).slice(0, ASK_SEL_MAX) : [];
  const labels = (s.labels && typeof s.labels === 'object') ? s.labels : {};
  return { kind: ids.length ? kind : null, ids, labels: ids.length ? labels : {} };
}

/**
 * toggleSel(sel, kind, id, label) → the NEW slice (never mutated in place).
 * A different kind starts over; past the budget the slice is returned
 * unchanged (the bar says why) — never a silent swap of the oldest pick.
 */
export function toggleSel(sel, kind, id, label) {
  const s = ensureSel(sel);
  if (kind !== 'releases' && kind !== 'posts') return s;
  const key = String(id);
  if (s.kind && s.kind !== kind) {
    return { kind, ids: [key], labels: { [key]: String(label || '') } };
  }
  if (s.ids.indexOf(key) >= 0) {
    const ids = s.ids.filter((x) => x !== key);
    const labels = { ...s.labels };
    delete labels[key];
    return ids.length ? { kind, ids, labels } : emptySel();
  }
  if (s.ids.length >= ASK_SEL_MAX) return s;
  return { kind, ids: s.ids.concat([key]), labels: { ...s.labels, [key]: String(label || '') } };
}

/**
 * selToggle({ kind, id, label, sel }) → the row's toggle button.
 *
 * A real <button> with `aria-pressed`, keyboard reachable, carrying its own
 * accessible name. `data-action="x-ask-sel"` is route-scoped (handlers.js).
 * An id-less row gets no toggle at all rather than a control that cannot work.
 */
export function selToggle({ kind, id, label, sel }) {
  if (id == null || id === '') return '';
  const s = ensureSel(sel);
  const on = s.kind === kind && s.ids.indexOf(String(id)) >= 0;
  const full = !on && s.kind === kind && s.ids.length >= ASK_SEL_MAX;
  const name = (on ? 'Remove ' : 'Select ') + (label || 'this item') + (on ? ' from the comparison' : ' to compare');
  return '<button type="button" class="xask-pick' + (on ? ' on' : '') + '"'
    + ' data-action="x-ask-sel" data-kind="' + escapeHtml(kind) + '"'
    + ' data-id="' + escapeHtml(String(id)) + '" data-label="' + escapeHtml(String(label || '')) + '"'
    + ' aria-pressed="' + (on ? 'true' : 'false') + '"'
    + (full ? ' aria-disabled="true" title="' + escapeHtml(ASK_SEL_MAX + ' is the comparison budget — remove one to add another.') + '"' : '')
    + ' aria-label="' + escapeHtml(name) + '">'
    + '<span aria-hidden="true">' + (on ? '✓' : '+') + '</span></button>';
}
