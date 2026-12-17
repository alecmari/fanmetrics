// overlays/whats-new.js — the "What's new in <version>" popup.
//
// Shown ONCE per update: the first launch on a version newer than the one this
// install last saw. Reopenable from Settings › Diagnostics & about (1.6) via the
// `whats-new-open` action below. Fresh installs show nothing (the adapter seeds
// lastSeenVersion silently instead) — see adapters/whats-new-adapter.js for the
// whole decision, which is pure and lives there, not here.
//
// This module is PRESENTATION + dismiss only. It follows the house overlay
// pattern established by overlays/artist-modal.js exactly: a fixed `.wn-overlay`
// scrim, a separate `.wn-backdrop` element carrying the close action (so a click
// inside the card never bubbles out to close), and a `role="dialog"
// aria-modal="true"` card wearing the shared glass (`lg lg--overlay` +
// `data-glass`) with its geometry on an inner `__content` layer. Tab is trapped
// by the shared components/dialog-focus.js floor and focus is moved INTO the
// card on open by app.js's one focusFirstIn('.wn-modal', '.wn-ok') call after
// the boot render (the trap only keeps focus in; something has to put it
// there — the same split both sibling overlays use). Escape is handled by
// app.js's existing keydown cascade.
//
// View-model (from decideWhatsNew().vm):
//   { version: string, entries: [{ version, date|null, notes: string[] }] }
// Notes are first-party bundled strings; every one of them is escaped anyway.
import { escapeHtml } from '../lib.js';
import { icon } from '../icons.js';
import { installDialogFocusTrap, focusFirstIn } from '../components/dialog-focus.js';
import {
  buildReopenWhatsNewVM,
  loadWhatsNewInputs,
  markVersionSeen,
} from '../adapters/whats-new-adapter.js';

// The Settings affordance that reopens the notes (1.6, Release M). Focus goes
// back to it when a reopened sheet closes, so a keyboard reader lands where
// they started instead of on <body>.
const REOPEN_SELECTOR = '[data-action="whats-new-open"]';

// Boot-eager, idempotent, inert while `.wn-modal` is not in the DOM.
installDialogFocusTrap('.wn-modal');

function renderEntry(entry, { showHeading }) {
  const heading = showHeading
    ? `<div class="wn-entry-head">
         <span class="wn-entry-version">Version ${escapeHtml(entry.version)}</span>
         ${entry.date ? `<span class="wn-entry-date">${escapeHtml(entry.date)}</span>` : ''}
       </div>`
    : '';
  // 1.6: the adapter shapes each note into { icon, title, text }. A titled
  // item draws its icon and a bold lead; anything else (older notes, or a VM
  // built without items) stays the plain bulleted line it always was.
  const items = Array.isArray(entry.items) && entry.items.length === entry.notes.length
    ? entry.items
    : entry.notes.map((text) => ({ icon: null, title: null, text }));
  const notes = items
    .map((it) => (it.title
      ? `<li class="wn-note wn-note--item">`
        + `<span class="wn-note-icon" aria-hidden="true">${it.icon ? icon(it.icon, { size: 16 }) : ''}</span>`
        + `<span class="wn-note-body"><span class="wn-note-title">${escapeHtml(it.title)}</span> `
        + `${escapeHtml(it.text)}</span></li>`
      : `<li class="wn-note">${escapeHtml(it.text)}</li>`))
    .join('');
  return `<section class="wn-entry">${heading}<ul class="wn-notes">${notes}</ul></section>`;
}

/**
 * @param {{ version: string, entries: Array }} vm
 * @returns {string} HTML — '' when there is nothing to say.
 */
export function renderWhatsNewModal(vm) {
  if (!vm || !Array.isArray(vm.entries) || vm.entries.length === 0) return '';
  // With a single entry the card title already names the version, so repeating
  // it as a section heading is noise. Several versions at once (someone who
  // skipped an update) need the headings to stay readable.
  const showHeading = vm.entries.length > 1;
  const body = vm.entries.map((e) => renderEntry(e, { showHeading })).join('');
  return `
    <div class="wn-overlay">
      <div class="wn-backdrop" data-action="whats-new-dismiss" aria-hidden="true"></div>
      <div class="wn-modal lg lg--overlay" data-glass role="dialog" aria-modal="true"
           tabindex="-1" aria-labelledby="whats-new-title">
        <div class="lg__content wn-modal__content">
          <div class="wn-head">
            <div>
              <div class="wn-eyebrow">Fanmetrics</div>
              <h2 class="wn-title" id="whats-new-title">What's new in ${escapeHtml(vm.version)}</h2>
            </div>
            <button class="wn-x" data-action="whats-new-dismiss" title="Close" aria-label="Close">
              ${icon('close', { size: 18 })}
            </button>
          </div>
          <div class="wn-body" data-scroll-preserve="whats-new-body">${body}</div>
          <div class="wn-foot">
            <button class="wn-ok" data-action="whats-new-dismiss">Got it</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Actions — registered through overlays/index.js, dispatched centrally.
// ---------------------------------------------------------------------------

export const actions = {
  // Dismiss. Clears the popup and records the running version as seen, so the
  // next launch on this build is quiet. The write is fire-and-forget: a failed
  // patch means the notes are shown once more, which is a far better failure
  // than a dismissal that blocks on disk.
  // A reopened sheet (from Settings) records nothing — the version was already
  // seen — and hands focus back to the button that opened it.
  'whats-new-dismiss': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const version = ctx.whatsNew && ctx.whatsNew.version;
    const reopened = !!(ctx.whatsNew && ctx.whatsNew.reopened);
    ctx.whatsNew = null;
    if (version && !reopened) markVersionSeen(version);
    if (typeof ctx._render === 'function') ctx._render();
    if (reopened) _refocusOpener();
  },
  // Settings › Diagnostics & about → "Show". Reads the same bundled changelog
  // the boot path reads (no new channel) and opens the same sheet. When the
  // bundle has no notes at or below the running version it says so in a
  // one-line notice instead of opening an empty sheet.
  'whats-new-open': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const { entries } = await loadWhatsNewInputs();
    const vm = buildReopenWhatsNewVM(ctx.appVersion, entries);
    if (!vm) {
      ctx.notice = { kind: 'info', text: 'No release notes are bundled with this version.' };
    } else {
      ctx.whatsNew = vm;
    }
    if (typeof ctx._render === 'function') ctx._render();
    if (vm) focusFirstIn('.wn-modal', '.wn-ok');
  },
};

function _refocusOpener() {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return;
  const apply = () => {
    const el = document.querySelector(REOPEN_SELECTOR);
    if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
  else apply();
}
