// components/section-grammar.js — the shared V5 section grammar.
//
// This is the Today screen's `_ui.js` (the golden reference — see
// docs/v5-redesign/OVERNIGHT-SHELL-REDESIGN/KICKOFF.md §4.5) promoted into a
// module every screen can share, instead of copy-pasted per screen. It is the
// factory behind Today's own `screens/today/_ui.js`, which is now a thin
// re-export bound to the 'tdy' prefix — Today's markup is unchanged.
//
// Law this module enforces:
//   - Sections are FLAT: a Hanken title + hairline + right-aligned mono
//     honesty note, then the body. Never a floating card shell (THEME §6:
//     containment follows relationship — grouping is space + a hairline, not
//     a box). Cards stay reserved for independently actionable objects.
//   - One Fraunces anchor per SCREEN, authored by the screen itself. This
//     module never emits Fraunces — every helper here is Hanken (--font-sans)
//     for titles/body or JetBrains Mono (--font-mono) for honesty notes/meta.
//   - Voice is dry-plain: condition → consequence → at most one action. No
//     cheer, no blame, no exclamation.
//   - Every interpolated string is escapeHtml()'d. No inline on* handlers —
//     actions are delegated `data-action` attributes only.
//   - Static geometry only: no shimmer/pulse on skeletons, no count-up, no
//     colored "stale" badges (dimming the row IS the staleness signal — see
//     staleNote below).
//
// createSectionGrammar(prefix) returns the section grammar with every
// emitted class scoped to `${prefix}-…`, so multiple screens can use this
// module on the same page without class collisions. The bare exports at the
// bottom of this file are the same helpers pre-bound to prefix 'sg' — the
// default a NEW screen should import.
import { escapeHtml } from '../lib.js';
import { icon } from '../icons.js';
import { emptyState as kitEmptyState } from './kit/empty.js';

export function createSectionGrammar(prefix) {
  const c = (name) => `${prefix}-${name}`;

  // Flat section: direct Hanken title + hairline + optional right-aligned
  // mono honesty note, then the body. NOT a floating card.
  function section({ id, title, note = '', control = '', body }) {
    const noteHtml = note ? `<span class="${c('sec-note')}">${escapeHtml(note)}</span>` : '';
    const controlHtml = control || '';
    return `
    <section class="${c('sec')}" aria-labelledby="${escapeHtml(id)}-h">
      <div class="${c('sec-head')}">
        <h2 class="${c('sec-title')}" id="${escapeHtml(id)}-h">${escapeHtml(title)}</h2>
        <div class="${c('sec-head-right')}">${noteHtml}${controlHtml}</div>
      </div>
      <div class="${c('sec-body')}">${body}</div>
    </section>`;
  }

  // The ratified quiet state — one dashed note, calm, never padded with
  // filler. "Nothing new overnight. All platforms quiet." is the ceiling.
  function quietNote(text) {
    return `<p class="${c('quiet')}" role="status">${escapeHtml(text)}</p>`;
  }

  // Guided empty: a never-configured state teaches its own setup — one idea,
  // one action. Not a modal, not a tour. 1.9 Plan B, Task 18 (ruling R84):
  // the body is the kit's one empty state (components/kit/empty.js) inside
  // the unchanged `${prefix}-guided` root with role="status": `title` is the
  // line, `body` the note, the CTA the one primary button (data-route kept).
  // No illustrations: `iconName` is still accepted and is ignored. A wrapper
  // never throws on a live screen (R55): with neither title nor body the
  // root is empty.
  function guidedEmpty({ iconName = 'sparkles', title, body, ctaLabel = '', ctaAction = '', ctaRoute = '' } = {}) {
    void iconName;
    const t = title == null ? '' : String(title).trim();
    const b = body == null ? '' : String(body).trim();
    const line = t || b;
    const action = ctaLabel && ctaAction
      ? { label: ctaLabel, action: ctaAction, kind: 'primary', dataAttrs: ctaRoute ? { route: ctaRoute } : undefined }
      : null;
    const inner = line ? kitEmptyState({ line, note: t ? b : '', action }) : '';
    return `<div class="${c('guided')}" role="status">${inner}</div>`;
  }

  // Inline section error (the four-tier error ladder's tier-3 rung) — say
  // what broke, what it means, one action. No cheer, no blame. `retryAction`
  // is the data-action string a screen's own handler map registers (Today
  // wires it to 'today-refresh'); it is NOT derived from the class prefix,
  // since the action name is handler wiring, not a CSS namespace.
  function sectionError(text, { retryAction = 'section-refresh' } = {}) {
    return `
    <div class="${c('sec-error')}" role="alert">
      <span class="${c('sec-error-ic')}" aria-hidden="true">${icon('alert-triangle', { size: 15 })}</span>
      <span class="${c('sec-error-text')}">${escapeHtml(text)}</span>
      <button type="button" class="btn sm ghost ${c('retry')}" data-action="${escapeHtml(retryAction)}">Retry</button>
    </div>`;
  }

  // Static first-load skeleton rows — geometry only, no shimmer/pulse. `rows`
  // is the row count; each row is a two-segment line pair mirroring Today's
  // proven skeleton rhythm (a short label-width line + a longer value-width
  // line).
  function loadingRows({ rows = 3 } = {}) {
    const widths = ['40%', '64%'];
    const row = `<div class="${c('sk-row')}">${widths
      .map((w) => `<span class="${c('sk-line')}" style="width:${w}"></span>`)
      .join('')}</div>`;
    return `<div class="${c('sk-rows')}" aria-hidden="true">${Array.from({ length: Math.max(0, rows) }, () => row).join('')}</div>`;
  }

  // "Prior data still shown" — dimming IS the staleness signal (THEME §…);
  // no colored badge. `action`, if given, is a data-action string for a
  // single quiet refresh affordance.
  function staleNote({ label, action = '' } = {}) {
    const actionHtml = action
      ? `<button type="button" class="btn xs ghost ${c('stale-action')}" data-action="${escapeHtml(action)}">Refresh</button>`
      : '';
    return `
    <div class="${c('stale')}" role="status">
      <span class="${c('stale-text')}">${escapeHtml(label)}</span>${actionHtml}
    </div>`;
  }

  // Partial/insufficient capture — same calm register as quietNote, its own
  // class so a screen can style the distinction if ever needed.
  function sparseNote(text) {
    return `<p class="${c('sparse')}" role="status">${escapeHtml(text)}</p>`;
  }

  // Private / permission-withheld — the data exists but isn't visible here.
  function privateNote(text) {
    return `<p class="${c('private')}" role="status">${escapeHtml(text)}</p>`;
  }

  // The platform does not provide this metric. Per capability doctrine this
  // is normally OMITTED silently — this helper exists only for the rare case
  // a surface must name it explicitly rather than omit it.
  function unsupportedNote(text) {
    return `<p class="${c('unsupported')}" role="status">${escapeHtml(text)}</p>`;
  }

  // No filter results — one "Clear filters" action, never a dead end.
  function noResults({ text, clearAction = '' } = {}) {
    const clearHtml = clearAction
      ? `<button type="button" class="btn sm ghost ${c('no-results-clear')}" data-action="${escapeHtml(clearAction)}">Clear filters</button>`
      : '';
    return `
    <div class="${c('no-results')}" role="status">
      <p class="${c('no-results-text')}">${escapeHtml(text)}</p>
      ${clearHtml}
    </div>`;
  }

  // Offline — the same icon+text ribbon Today already ships.
  function offlineNote(text) {
    return `<div class="${c('offline')}" role="status">${icon('globe', { size: 14 })}<span class="${c('offline-text')}">${escapeHtml(text)}</span></div>`;
  }

  // The fatal rung (Q22 tier 4) — self-measured (var(--measure-working)) so
  // it can stand in for a whole screen's content even before that screen's
  // own page wrapper exists (e.g. a first-load failure).
  function fatalPanel({ title, body, retryAction = '' } = {}) {
    const retryHtml = retryAction
      ? `<button type="button" class="btn primary ${c('fatal-retry')}" data-action="${escapeHtml(retryAction)}">Retry</button>`
      : '';
    return `
    <div class="${c('fatal')}" role="alert">
      <div class="${c('fatal-ic')}" aria-hidden="true">${icon('alert-triangle', { size: 20 })}</div>
      <p class="${c('fatal-title')}">${escapeHtml(title)}</p>
      <p class="${c('fatal-body')}">${escapeHtml(body)}</p>
      ${retryHtml}
    </div>`;
  }

  return {
    section,
    quietNote,
    guidedEmpty,
    sectionError,
    loadingRows,
    staleNote,
    sparseNote,
    privateNote,
    unsupportedNote,
    noResults,
    offlineNote,
    fatalPanel,
  };
}

// Pre-bound to the generic 'sg' prefix — the default import for every NEW
// screen (Today keeps its own 'tdy'-bound instance via screens/today/_ui.js).
const sg = createSectionGrammar('sg');

export const section = sg.section;
export const quietNote = sg.quietNote;
export const guidedEmpty = sg.guidedEmpty;
export const sectionError = sg.sectionError;
export const loadingRows = sg.loadingRows;
export const staleNote = sg.staleNote;
export const sparseNote = sg.sparseNote;
export const privateNote = sg.privateNote;
export const unsupportedNote = sg.unsupportedNote;
export const noResults = sg.noResults;
export const offlineNote = sg.offlineNote;
export const fatalPanel = sg.fatalPanel;
