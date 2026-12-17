// components/page-anatomy.js — shared page anatomy (1.7, SCREEN-ANATOMY-17 §9).
//
//   pageTitle({ text, id, focusable, vt })                → <h1 class="pa-title">, the one page title
//   pageHead({ title, kicker, chips, tip, actions, id })  → <header class="pa-head">
//   panel({ id, title, chips, tip, control, body, foot, cls }) → <section class="pa-panel">
//   panelFoot(text, { tip })                              → one-line foot (trusted HTML for panel.foot)
//   pageWrap(inner)                                       → .pa-wrap content edge
//
// Every plain value is escapeHtml'd. `actions`, `control`, `body`, `foot`, `inner`
// are trusted HTML built by the caller (from escaped parts). The ⓘ (infoTip) sits
// inside the chip row, kept on the same line as the LAST chip (nowrap wrapper).
//
// ONE PAGE TITLE (1.9 Plan D, Task 2). Under renderer/social/screens/** an <h1
// appears only through pageTitle() or pageHead(); .pa-title is the one rule
// that sets the display face for a title. tests/r19-d-shared-page-title.test.js
// holds the shrinking allow-list of screens that still draw their own.
import { escapeHtml } from '../lib.js';
import { infoTip } from './figure-kit.js';
import { vtName } from '../core/view-transitions.js';

const TONES = new Set(['warn', 'bad', 'good']);

function chipHtml(c) {
  if (!c) return '';
  const label = c.label == null ? '' : String(c.label).trim();
  const value = c.value == null ? '' : String(c.value).trim();
  if (!label && !value) return '';
  const tone = TONES.has(c.tone) ? ` pa-chip--${c.tone}` : '';
  const l = label ? `<span class="pa-chip__l">${escapeHtml(label)}</span>` : '';
  const v = value ? `<span class="pa-chip__v">${escapeHtml(value)}</span>` : '';
  return `<span class="pa-chip${tone}">${l}${v}</span>`;
}

// chips + ⓘ: the last chip and the ⓘ share a nowrap span so the ⓘ never orphans.
function metaInner(chips, tip) {
  const list = (Array.isArray(chips) ? chips : []).map(chipHtml).filter(Boolean);
  const t = infoTip(tip);
  if (!list.length) return t;
  const last = list.pop();
  return list.join('') + (t ? `<span class="pa-meta__end">${last}${t}</span>` : last);
}

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * pageTitle({ text, id, focusable, vt }) → the page's one <h1>. `text` is
 * required and escaped. `focusable` adds tabindex="-1" (route-change focus
 * lands on it). `vt: { kind, id, part, role }` adds vtName(kind, id, part, role).
 */
export function pageTitle({ text, id = '', focusable = false, vt = null } = {}) {
  const t = text == null ? '' : String(text);
  if (!t.trim()) throw new Error('pageTitle: text is required');
  const idAttr = id ? ` id="${escapeHtml(id)}"` : '';
  const tab = focusable ? ' tabindex="-1"' : '';
  const vtAttr = vt && typeof vt === 'object' ? vtName(vt.kind, vt.id, vt.part, vt.role) : '';
  return `<h1 class="pa-title"${idAttr}${tab}${vtAttr}>${escapeHtml(t)}</h1>`;
}

export function pageHead({ title = '', kicker = '', chips = [], tip = '', actions = '', id = '' } = {}) {
  const meta = metaInner(chips, tip);
  const idAttr = id ? ` id="${escapeHtml(id)}"` : '';
  return `<header class="pa-head"${idAttr}>`
    + `<div class="pa-head__text">`
    + (kicker ? `<div class="pa-kicker">${escapeHtml(kicker)}</div>` : '')
    // An empty title keeps today's empty <h1> rather than throwing.
    + (String(title ?? '').trim() ? pageTitle({ text: title, id: '' }) : `<h1 class="pa-title">${escapeHtml(title)}</h1>`)
    + (meta ? `<div class="pa-meta">${meta}</div>` : '')
    + `</div>`
    + (actions ? `<div class="pa-head__actions">${actions}</div>` : '')
    + `</header>`;
}

export function panel({ id = '', title = '', chips = [], tip = '', control = '', body = '', foot = '', cls = '' } = {}) {
  const base = id || slug(title) || 'panel';
  const tid = `${escapeHtml(base)}-t`;
  const meta = metaInner(chips, tip);
  const idAttr = id ? ` id="${escapeHtml(id)}"` : '';
  const klass = `pa-panel${cls ? ` ${escapeHtml(cls)}` : ''}`;
  return `<section class="${klass}"${idAttr} aria-labelledby="${tid}">`
    + `<div class="pa-panel__head">`
    + `<h2 class="pa-panel__title" id="${tid}">${escapeHtml(title)}</h2>`
    + (meta ? `<div class="pa-panel__meta">${meta}</div>` : '')
    + (control ? `<div class="pa-panel__control">${control}</div>` : '')
    + `</div>`
    + `<div class="pa-panel__body">${body}</div>`
    + (foot ? `<div class="pa-foot">${foot}</div>` : '')
    + `</section>`;
}

export function panelFoot(text, { tip = '' } = {}) {
  const t = text == null ? '' : String(text).trim();
  const i = infoTip(tip);
  if (!t && !i) return '';
  return (t ? `<span class="pa-foot__t">${escapeHtml(t)}</span>` : '') + i;
}

export function pageWrap(inner = '') {
  return `<div class="pa-wrap">${inner}</div>`;
}
