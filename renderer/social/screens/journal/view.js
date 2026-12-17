// screens/journal/view.js — the Journal Inspector dock.
//
// DESIGN-1.6 §5.11 / §1.7 (unit 1.4, optimize-16 w1a 2026-09-25). The dock is
// the window's third pane: a right Inspector, 380px, that pushes the content
// at ≥1600px and overlays it below that (30-journal.css owns the box). It
// holds the owner's own NOTES and TASKS, never a figure:
//
//   header    "Journal" + New + close; "On this Mac · not shared with your
//             team" said once
//   composer  Note | Task, the text, "About" scope chips (Artist · Release ·
//             Post · Date) prefilled from the screen, a due day for tasks
//   filters   All | Notes | Tasks, and what the entries are about
//   list      To do (open tasks, due first) → Pinned → notes by the day they
//             were written → Done (collapsed)
//   empty     one line and a New note button
//
// The body is OPAQUE (`--sf-overlay`), never glass (§2.1 "Never glass: the
// Journal dock body").
//
// U9-R1 (kept): the dock is a SHELL COLUMN, not a modal drawer. It is a
// sibling of <main> inside layout/shell.js's `.shell-body`, so the main
// window stays fully interactive while it is open:
//   * docked or overlaying (> 900px): role="complementary", no aria-modal, no
//     focus trap;
//   * below the 900px sheet breakpoint the dock covers the route body, so at
//     that width — and only there — it IS a dialog and says so (U3.4 / audit
//     F-38: role="dialog" + aria-modal + trap + focus return).
//
// Renderer law: pure `render*Html` string functions, no DOM writes, no fetch,
// escapeHtml() on every interpolated value (entry bodies, release titles and
// captions are free text), delegated `data-action` only, never an inline on*
// handler.
import { escapeHtml } from '../../lib.js';
import { whereThisLives } from '../../components/where-this-lives.js';
import { icon } from '../../icons.js';
import { loadingRows, sectionError } from '../../components/section-grammar.js';
import { BODY_MAX, SCOPE_TYPES } from './adapter.js';

// ── U3.4 (audit F-38): modality is WIDTH-DERIVED, not authored ────────────
// CSS owns the box, JS owns the meaning: core/overlay-modality.js mirrors the
// SAME 900px predicate as a live matchMedia listener and re-stamps the
// attributes on resize. The breakpoint VALUE is declared once, in
// 30-journal.css.
import { isJournalCovering } from '../../core/overlay-modality.js';
import { rovingGroupAttr } from '../../core/roving-tabindex.js';
import { paneEdgeParts } from '../../components/pane-split.js';

const SCOPE_NOUN = { release: 'Release', post: 'Post', date: 'Date' };
export const WHERE_LINE = 'On this Mac · not shared with your team';

/**
 * The dock's width (DESIGN-1.6 §5.11 "380px (resizable 320–520)"), resized
 * from its leading edge through components/pane-split.js (w1ai-b 2026-09-25):
 * the same hairline hit area, keys (← wider, → narrower, ⇧ ×4, Home/End),
 * double-click to reset to 380, and the per-Mac `sa_pane_split` memory. It
 * never hides the dock (the toolbar button and Esc do that). The rest of the
 * row keeps 480px, so a narrow window caps the dock rather than the content.
 */
export const JOURNAL_DOCK_SPLIT = Object.freeze({
  storageKey: 'journal',
  label: 'Journal',
  min: Object.freeze({ lead: 320, detail: 480 }),
  max: 520,
  leadDefault: 380,
  side: 'trailing',
  widthVar: '--jr-w',
  paneId: 'jr-panel',
});
export const EMPTY_LINE = 'No notes yet. Notes you add on a post, release or date show here and as markers on charts.';

const DISABLED = ' disabled aria-disabled="true"';

/**
 * journalDoorAttrs(scope) → the attribute string for a button that opens the
 * Journal composed for `scope` (routes through the `journal-open-for`
 * action → openJournalFor). For wave-2 screens:
 *   `<button type="button" class="btn sm"${journalDoorAttrs({ type: 'release', ref: id, label: title })}>Add note</button>`
 */
export function journalDoorAttrs(scope = {}) {
  const s = scope && typeof scope === 'object' ? scope : {};
  const type = SCOPE_TYPES.includes(s.type) ? s.type : 'artist';
  let out = ` data-action="journal-open-for" data-journal-scope="${escapeHtml(type)}"`;
  if (s.ref != null && s.ref !== '') out += ` data-journal-ref="${escapeHtml(String(s.ref))}"`;
  if (typeof s.label === 'string' && s.label) out += ` data-journal-label="${escapeHtml(s.label)}"`;
  if (s.kind === 'task' || s.kind === 'note') out += ` data-journal-kind="${s.kind}"`;
  return out;
}

// ── Glyphs (SVG, currentColor) ────────────────────────────────────────────
const CHECK_OFF = '<svg class="jr-check-glyph" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="7.25" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
const CHECK_ON = '<svg class="jr-check-glyph" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="currentColor"/><path d="M6.4 10.3l2.4 2.4 4.8-5.2" fill="none" style="stroke:var(--sf-overlay)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const DOT = '<svg class="jr-dot" viewBox="0 0 8 8" width="7" height="7" aria-hidden="true"><circle cx="4" cy="4" r="3.5" fill="currentColor"/></svg>';

// ── Scope chip on a row ───────────────────────────────────────────────────
// Artist entries carry no chip (the whole dock is already the artist's). A
// release or post that still resolves is a real door through the app's own
// actions; a date is a plain label; a ref that no longer resolves says so
// rather than quietly reading as an artist entry.
function _scopeChip(n) {
  if (!n || n.scopeType === 'artist' || !n.scopeText) return '';
  if (n.scopeType === 'release' && !n.scopeMissing && n.scopeRef) {
    return `<button type="button" class="jr-chip" data-action="open-release" data-release-id="${escapeHtml(n.scopeRef)}" title="Open release"><span class="jr-chip-label">${escapeHtml(n.scopeText)}</span></button>`;
  }
  if (n.scopeType === 'post' && !n.scopeMissing && n.scopeRef) {
    return `<button type="button" class="jr-chip" data-action="open-post-detail" data-post-id="${escapeHtml(n.scopeRef)}" title="Open post"><span class="jr-chip-label">${escapeHtml(n.scopeText)}</span></button>`;
  }
  const missing = n.scopeMissing ? ' jr-scope--missing' : '';
  return `<span class="jr-scope${missing}">${escapeHtml(n.scopeText)}</span>`;
}

// ── Composer ──────────────────────────────────────────────────────────────
// A radio group with a roving tab stop (2026-09-25 optimize-16 w1a fix
// round, §7 "every action is reachable"): only the selected option is a Tab
// stop, and ArrowLeft/ArrowRight reach the others through the app's one
// roving-tabindex listener (core/roving-tabindex.js keys on
// [data-roving-group] > [data-inspect], the same opt-in
// settings/sections/appearance.js uses). Enter/Space then pick the focused
// option (native <button>). If no option is selected, the first one holds
// the stop so the group is never skipped.
function _segmented({ label, action, attr, options, value }) {
  const anyOn = options.some((o) => o.key === value);
  const btns = options.map((o, i) => {
    const on = o.key === value;
    const stop = on || (!anyOn && i === 0);
    return `<button type="button" role="radio" class="jr-seg-btn${on ? ' on' : ''}" aria-checked="${on ? 'true' : 'false'}" tabindex="${stop ? '0' : '-1'}" data-inspect data-action="${escapeHtml(action)}" data-${escapeHtml(attr)}="${escapeHtml(o.key)}">${escapeHtml(o.label)}</button>`;
  }).join('');
  return `<div class="jr-seg" role="radiogroup" aria-label="${escapeHtml(label)}"${rovingGroupAttr()}>${btns}</div>`;
}

// A scope menu (Release▾, Post▾): a quiet capsule around a native <select>.
// The capsule's title carries the full chosen label, which the capsule itself
// may ellipsize.
function _scopeMenu({ name, action, items, value, status }) {
  const on = !!value;
  const chosen = on ? items.find((i) => i.key === value) : null;
  const note = status === 'loading' ? 'Loading posts…'
    : (status === 'error' ? 'Posts could not be read' : (!items.length ? `No ${name.toLowerCase()}s yet` : ''));
  const opts = [`<option value=""${on ? '' : ' selected'}>${escapeHtml(name)}</option>`]
    .concat(items.map((r) => `<option value="${escapeHtml(r.key)}"${r.key === value ? ' selected' : ''}>${escapeHtml(r.label)}</option>`))
    .concat(note ? [`<option value="" disabled>${escapeHtml(note)}</option>`] : [])
    .join('');
  const title = chosen ? ` title="${escapeHtml(chosen.label)}"` : '';
  return `<label class="jr-pick jr-pick--menu${on ? ' on' : ''}"${title}><span class="jr-sr">${escapeHtml(name)}</span><select class="jr-pick-select" data-action="${escapeHtml(action)}">${opts}</select><span class="jr-pick-chev" aria-hidden="true">${icon('chevron-down', { size: 12 })}</span></label>`;
}

// About: Artist · Release▾ · Post▾ · Date, on one line (§5.11). The two
// menus shrink and ellipsize before the row would wrap.
function _scopeChips(comp) {
  const chips = Array.isArray(comp.chips) ? comp.chips : [];
  const btn = (c) => `<button type="button" class="jr-pick jr-pick--${escapeHtml(c.type)}${c.selected ? ' on' : ''}" aria-pressed="${c.selected ? 'true' : 'false'}" data-action="journal-draft-scope" data-scope-key="${escapeHtml(c.key)}"${c.type === 'artist' ? ` title="${escapeHtml(c.label)}"` : ''}><span class="jr-pick-text">${escapeHtml(c.label)}</span></button>`;
  const artist = chips.filter((c) => c.type === 'artist').map(btn).join('');
  const date = chips.filter((c) => c.type === 'date').map(btn).join('');
  const rels = Array.isArray(comp.releases) ? comp.releases : [];
  const release = rels.length
    ? _scopeMenu({ name: 'Release', action: 'journal-draft-release', items: rels, value: comp.releaseKey || '', status: 'ready' })
    : '';
  const posts = Array.isArray(comp.posts) ? comp.posts : [];
  const post = _scopeMenu({ name: 'Post', action: 'journal-draft-post', items: posts, value: comp.postKey || '', status: comp.postsState || 'ready' });
  return `<div class="jr-about" role="group" aria-labelledby="jr-about-label"><span class="jr-about-label" id="jr-about-label">About</span><div class="jr-about-chips">${artist}${release}${post}${date}</div></div>`;
}

function _composer(vm) {
  const comp = vm.composer || {};
  if (!comp.open) return '';
  const busy = vm.busy ? DISABLED : '';
  const dateField = comp.scopeKey === 'date'
    ? `<label class="jr-field"><span>On</span><input type="date" class="input jr-date" id="jr-composer-date" data-action="journal-draft-date" value="${escapeHtml(comp.date || '')}"></label>`
    : '';
  const dueField = comp.kind === 'task'
    ? `<label class="jr-field"><span>Due</span><input type="date" class="input jr-date" id="jr-composer-due" data-action="journal-draft-due" value="${escapeHtml(comp.due || '')}"></label>`
    : '';
  const fields = dateField || dueField ? `<div class="jr-fields">${dateField}${dueField}</div>` : '';
  return `
    <div class="jr-composer" role="group" aria-label="New ${comp.kind === 'task' ? 'task' : 'note'}">
      ${_segmented({ label: 'Kind', action: 'journal-draft-kind', attr: 'kind', value: comp.kind, options: [{ key: 'note', label: 'Note' }, { key: 'task', label: 'Task' }] })}
      <label class="jr-sr" for="jr-composer-input">${comp.kind === 'task' ? 'Task' : 'Note'}</label>
      <textarea class="input jr-input" id="jr-composer-input" rows="3" maxlength="${BODY_MAX}"
                placeholder="${escapeHtml(comp.placeholder || 'Write a note…')}" data-action="journal-draft-input">${escapeHtml(comp.body || '')}</textarea>
      ${_scopeChips(comp)}
      ${fields}
      <div class="jr-composer-foot">
        <button type="button" class="btn sm ghost" data-action="journal-composer-cancel">Cancel</button>
        <button type="button" class="btn sm primary jr-save" data-action="journal-create"${busy}>${escapeHtml(comp.saveLabel || 'Add note')}</button>
      </div>
    </div>`;
}

// ── Filters ───────────────────────────────────────────────────────────────
function _filters(vm) {
  const s = vm.sections || {};
  if (!s.total) return '';
  const f = vm.filter || { kind: 'all', scope: 'all' };
  const opts = (Array.isArray(vm.scopeOptions) ? vm.scopeOptions : [{ key: 'all', label: 'Everything' }])
    .map((o) => `<option value="${escapeHtml(o.key)}"${o.key === f.scope ? ' selected' : ''}>${escapeHtml(o.label)}</option>`)
    .join('');
  return `
    <div class="jr-filters">
      ${_segmented({ label: 'Show', action: 'journal-filter-kind', attr: 'kind', value: f.kind, options: [{ key: 'all', label: 'All' }, { key: 'note', label: 'Notes' }, { key: 'task', label: 'Tasks' }] })}
      <label class="jr-pick jr-pick--menu jr-filter-scope${f.scope !== 'all' ? ' on' : ''}"><span class="jr-sr">About</span><select class="jr-pick-select" data-action="journal-filter-scope">${opts}</select><span class="jr-pick-chev" aria-hidden="true">${icon('chevron-down', { size: 12 })}</span></label>
    </div>`;
}

// ── One entry ─────────────────────────────────────────────────────────────
function _actions(n, vm) {
  if (vm.provenance === 'fixture') return '';
  const id = escapeHtml(String(n.id));
  const noun = n.kind === 'task' ? 'task' : 'note';
  if (vm.confirmDeleteId === n.id) {
    return `
        <div class="jr-confirm-row" role="group" aria-label="Confirm delete">
          <span class="jr-confirm">Delete this ${noun}?</span>
          <button type="button" class="btn xs ghost jr-danger" data-action="journal-delete-confirm" data-note-id="${id}">Delete</button>
          <button type="button" class="btn xs ghost" data-action="journal-delete-cancel" data-note-id="${id}">Keep</button>
        </div>`;
  }
  const pin = n.kind === 'note'
    ? `<button type="button" class="icon-btn jr-act" data-action="journal-pin" data-note-id="${id}" aria-pressed="${n.pinned ? 'true' : 'false'}" aria-label="${n.pinned ? 'Unpin note' : 'Pin note'}" title="${n.pinned ? 'Unpin' : 'Pin'}">${icon('pin', { size: 13 })}</button>`
    : '';
  return `
        <div class="jr-item-actions">
          ${pin}
          <button type="button" class="icon-btn jr-act" data-action="journal-edit" data-note-id="${id}" aria-label="Edit ${noun}" title="Edit">${icon('pencil', { size: 13 })}</button>
          <button type="button" class="icon-btn jr-act" data-action="journal-delete" data-note-id="${id}" aria-label="Delete ${noun}" title="Delete">${icon('trash', { size: 13 })}</button>
        </div>`;
}

function _editing(n, vm) {
  const id = escapeHtml(String(n.id));
  const draft = typeof vm.editDraft === 'string' ? vm.editDraft : n.body;
  const due = n.kind === 'task' && !n.doneAt
    ? `<label class="jr-field"><span>Due</span><input type="date" class="input jr-date" id="jr-edit-due" data-action="journal-edit-due" data-note-id="${id}" value="${escapeHtml(typeof vm.editDueDraft === 'string' ? vm.editDueDraft : (n.due || ''))}"></label>`
    : '';
  return `
      <li class="jr-item is-editing" data-note-id="${id}">
        <label class="jr-sr" for="jr-edit-input">Edit ${n.kind === 'task' ? 'task' : 'note'}</label>
        <textarea class="input jr-input" id="jr-edit-input" rows="4" maxlength="${BODY_MAX}" data-action="journal-edit-input" data-note-id="${id}">${escapeHtml(draft)}</textarea>
        ${due ? `<div class="jr-fields">${due}</div>` : ''}
        <div class="jr-composer-foot">
          <button type="button" class="btn xs ghost" data-action="journal-edit-cancel" data-note-id="${id}">Cancel</button>
          <button type="button" class="btn xs primary" data-action="journal-edit-save" data-note-id="${id}"${vm.busy ? DISABLED : ''}>Save</button>
        </div>
      </li>`;
}

function _meta(parts) {
  const kept = parts.filter(Boolean);
  return kept.length ? `<p class="jr-item-meta">${kept.join('')}</p>` : '';
}

// The row's last line: its facts on the left, its actions at the right end.
// The actions sit IN the flow (never over the words), so revealing them on
// hover or focus moves nothing (2026-09-25 optimize-16 w1a fix round: the
// old absolutely-placed strip covered a note's first line).
function _foot(meta, actions) {
  if (!meta && !actions) return '';
  return `<div class="jr-item-foot">${meta}${actions}</div>`;
}

function _task(n, vm) {
  if (vm.editingId === n.id) return _editing(n, vm);
  const id = escapeHtml(String(n.id));
  const done = !!n.doneAt;
  const due = n.dueLabel
    ? `<span class="jr-due jr-due--${escapeHtml(n.dueState || 'upcoming')}">${n.dueState === 'overdue' || n.dueState === 'today' ? DOT : ''}${escapeHtml(n.dueLabel)}</span>`
    : '';
  const doneText = done ? `<span class="jr-meta-text">${escapeHtml(n.doneLabel)}</span>` : '';
  const origin = n.originText ? `<span class="jr-meta-text">${escapeHtml(n.originText)}</span>` : '';
  const toggle = vm.provenance === 'fixture'
    ? `<span class="jr-check" aria-hidden="true">${done ? CHECK_ON : CHECK_OFF}</span>`
    : `<button type="button" class="jr-check" role="checkbox" aria-checked="${done ? 'true' : 'false'}" data-action="journal-task-toggle" data-note-id="${id}" aria-label="${escapeHtml(`${done ? 'Mark not done' : 'Mark done'}: ${n.body.split('\n')[0].slice(0, 80)}`)}"${vm.busy ? DISABLED : ''}>${done ? CHECK_ON : CHECK_OFF}</button>`;
  return `
      <li class="jr-item jr-item--task${done ? ' is-done' : ''}" data-note-id="${id}">
        ${toggle}
        <div class="jr-item-main">
          <p class="jr-item-body">${escapeHtml(n.body)}</p>
          ${_foot(_meta([due, doneText, _scopeChip(n), origin]), _actions(n, vm))}
        </div>
      </li>`;
}

function _note(n, vm) {
  if (vm.editingId === n.id) return _editing(n, vm);
  const id = escapeHtml(String(n.id));
  // A pinned note sits outside its day group, so it carries its whole date.
  const when = n.pinned ? n.whenLabel : n.timeLabel;
  const time = when ? `<time class="jr-time" datetime="${escapeHtml(n.createdAt || '')}">${escapeHtml(when)}</time>` : '';
  const edited = n.edited ? '<span class="jr-meta-text">Edited</span>' : '';
  return `
      <li class="jr-item jr-item--note${n.pinned ? ' is-pinned' : ''}" data-note-id="${id}">
        <div class="jr-item-main">
          <p class="jr-item-body">${escapeHtml(n.body)}</p>
          ${_foot(_meta([time, _scopeChip(n), edited]), _actions(n, vm))}
        </div>
      </li>`;
}

function _group(id, title, count, items, render, vm) {
  if (!items.length) return '';
  const countHtml = count != null ? `<span class="jr-count">${escapeHtml(String(count))}</span>` : '';
  return `
    <section class="jr-group" aria-labelledby="jr-g-${escapeHtml(id)}">
      <h3 class="jr-group-head" id="jr-g-${escapeHtml(id)}">${escapeHtml(title)}${countHtml}</h3>
      <ul class="jr-list">${items.map((n) => render(n, vm)).join('')}</ul>
    </section>`;
}

function _list(vm) {
  const s = vm.sections || { todo: [], pinned: [], days: [], done: [], total: 0, shown: 0 };
  if (!s.total) {
    const composing = vm.composer && vm.composer.open;
    return `
    <div class="jr-empty" role="status">
      <p class="jr-empty-text">${escapeHtml(EMPTY_LINE)}</p>
      ${composing || vm.provenance === 'fixture' ? '' : '<button type="button" class="btn sm jr-empty-cta" data-action="journal-new">New note…</button>'}
    </div>`;
  }
  if (!s.shown) {
    return `
    <div class="jr-empty" role="status">
      <p class="jr-empty-text">Nothing here matches this filter.</p>
      <button type="button" class="btn sm ghost" data-action="journal-filter-reset">Show everything</button>
    </div>`;
  }
  const days = (s.days || []).map((g) => _group(`d-${g.day}`, g.label, null, g.entries, _note, vm)).join('');
  const done = s.done || [];
  const doneBlock = done.length
    ? `
    <section class="jr-group jr-group--done" aria-labelledby="jr-g-done">
      <h3 class="jr-group-head" id="jr-g-done">
        <button type="button" class="jr-disclose" data-action="journal-toggle-done" aria-expanded="${vm.showDone ? 'true' : 'false'}" aria-controls="jr-done-list">
          <span class="jr-disclose-chev" aria-hidden="true">${icon('chevron-right', { size: 12 })}</span>Done<span class="jr-count">${escapeHtml(String(done.length))}</span>
        </button>
      </h3>
      ${vm.showDone ? `<ul class="jr-list" id="jr-done-list">${done.map((n) => _task(n, vm)).join('')}</ul>` : ''}
    </section>`
    : '';
  return `${_group('todo', 'To do', s.todo.length, s.todo, _task, vm)}${_group('pinned', 'Pinned', null, s.pinned || [], _note, vm)}${days}${doneBlock}`;
}

// ── Body by state ──────────────────────────────────────────────────────────
function _body(vm) {
  if (vm.state === 'no-artist') {
    return `
    <div class="jr-empty" role="status">
      <p class="jr-empty-text">Pick an artist first. Notes and tasks belong to one artist.</p>
    </div>`;
  }
  if (vm.state === 'loading') {
    return `${_composer(vm)}${loadingRows({ rows: 3 })}`;
  }
  if (vm.state === 'error') {
    return `${_composer(vm)}${sectionError(vm.error || 'The Journal could not be read.', { retryAction: 'journal-retry' })}`;
  }
  const truncated = vm.truncated
    ? '<p class="jr-foot">Showing the newest 500 entries, open tasks first.</p>'
    : '';
  return `${_composer(vm)}${_filters(vm)}${_list(vm)}${truncated}`;
}

/**
 * renderJournalPanel(vm, ui) → HTML string
 *
 * `vm` is screens/journal/adapter.js's JournalVM. `ui.covering` is the test
 * seam for the width-derived modality.
 */
export function renderJournalPanel(vm, ui = {}) {
  const covering = (ui && typeof ui.covering === 'boolean') ? ui.covering : isJournalCovering();
  const modality = covering
    ? 'role="dialog" aria-modal="true"'
    : 'role="complementary"';
  const data = vm || { state: 'no-artist', notes: [], provenance: 'none' };
  const model = { ...data, notes: Array.isArray(data.notes) ? data.notes : [] };
  // Fixture honesty: fixture entries never read as the owner's own.
  const provenanceNote = model.provenance === 'fixture'
    ? '<p class="jr-foot">Illustrative fixture notes for review. Nothing here was written.</p>'
    : '';
  const notice = model.notice
    ? `<p class="jr-notice" role="alert">${escapeHtml(model.notice)}</p>`
    : '';
  const canWrite = model.state !== 'no-artist' && model.provenance !== 'fixture';
  const newBtn = canWrite
    ? `<button type="button" class="jr-new" data-action="journal-new" aria-label="New note or task" title="New note or task">${icon('plus', { size: 14 })}<span>New</span></button>`
    : '';
  // B2d (2026-08-25) · THE SHEET'S SCRIM, EMITTED UNCONDITIONALLY AND GATED
  // BY CSS — deliberately NOT by `covering` above. core/overlay-modality.js
  // re-stamps the ARIA on a live matchMedia change WITHOUT a re-render, so a
  // window dragged across 900px would otherwise leave a panel claiming
  // aria-modal="true" with no scrim under it.
  const edge = paneEdgeParts(JOURNAL_DOCK_SPLIT);
  return `
    <div class="jr-backdrop" data-action="journal-close"></div>
    <aside class="jr-panel" ${modality} aria-label="Journal" data-state="${escapeHtml(model.state || 'no-artist')}" id="jr-panel"${edge.attrs}>
      ${edge.divider}
      <header class="jr-head">
        <div class="jr-head-row">
          <h2 class="jr-title" id="jr-title" tabindex="-1">Journal</h2>
          ${newBtn}
          <button type="button" class="icon-btn jr-close" data-action="journal-close" aria-label="Close journal" title="Close journal">
            ${icon('close', { size: 14 })}
          </button>
        </div>
        <p class="jr-where">${whereThisLives('journal')}</p>
      </header>
      <div class="jr-body" data-scroll-preserve="jr-body">
        ${provenanceNote}
        ${notice}
        ${_body(model)}
      </div>
    </aside>`;
}

export { SCOPE_NOUN };
