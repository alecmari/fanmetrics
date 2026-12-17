// overlays/import-csv.js — the multi-file Import-CSV modal (D4).
//
// Per decision D4 (REWIRE-DECISIONS.md), CSV import is a MULTI-FILE staging
// flow: the user picks several files (e.g. audience-timeline.csv + songs.csv
// together), each is auto-detected (service + file-type) and previewed
// independently, and each is committed independently (or all at once). This
// module replaces the old single-file views/import-csv.js (retired — see
// integrationNeeds).
//
// It is an OVERLAY, not a registry route: app.js renders renderImportModal into
// its overlay slot when state.importState.open is true (mirrors the existing
// renderImportCsvModal call site). The handlers below mutate the ONE shared
// state object (passed as ctx by the central dispatch) and re-render through the
// shared ctx._rerenderWithLoad hook the boot installs — never a second render
// path (REWIRE-ARCHITECTURE rules 1 & 2). Because the overlay is rendered off
// state.importState (which survives the recompose), the shared reload-and-render
// hook is the correct re-render path here.
//
// State shape (state.importState):
//   { open, files:[{ name, path, service, detected:{serviceLabel,formatLabel,
//     dateRange,alreadyImported}, preview, status, error }], busy }
//   status ∈ 'detected' | 'previewing' | 'previewed' | 'committing'
//             | 'committed' | 'error'
// (A file enters as 'detected'+preview from the pick adapter; 'previewed' once
//  the preview is shown; 'committed'/'error' after commit.)
//
// Auto-detect is rendered as a READ-ONLY detected-format label (Q50): the
// service + file-type are shown as chips, with NO override dropdown (no backend
// supports a manual override yet). Service bubbles reflect the per-file detected
// service. Every CSV-derived cell is escaped.
import { escapeHtml, formatFullNumber, platformGlyph } from '../lib.js';
import { icon } from '../icons.js';
import { showToast } from '../core/toast.js';
import { installDialogFocusTrap } from '../components/dialog-focus.js';
import { FOCUSABLE_SEL } from '../core/focus-layers.js';
import {
  IMPORT_SERVICES,
  summarizeCounts,
  pickAndPreview,
  previewPath,
  commitImport,
  baseName,
} from '../adapters/import-adapter.js';

// ── E-18: focus-on-open + focus trap (delegated, scoped to .imp-modal) ───────
//
// The overlay renders as an HTML string into #app.innerHTML and has no mount
// lifecycle, so — following the dropdown-engine pattern (components/dropdown.js)
// — we install two boot-eager singletons (this module is imported at boot via
// overlays/index.js), both guarded for the no-DOM test environment:
//   1. a document keydown listener that cycles Tab/Shift-Tab within the live
//      `.imp-modal` (inert whenever the modal is absent), and
//   2. a MutationObserver on #app that, the first time `.imp-modal` appears,
//      moves focus into the dialog (the Close button) so keyboard users land
//      inside the overlay instead of behind it.
// Escape-to-close is handled by app.js's existing keydown block.
// The stack's selector: this file's copy was the same string, byte for byte.
const IMP_FOCUSABLE_SEL = FOCUSABLE_SEL;

function impFocusables(root) {
  return Array.from(root.querySelectorAll(IMP_FOCUSABLE_SEL)).filter(
    (el) => !el.hasAttribute('disabled')
      && el.getAttribute('aria-hidden') !== 'true'
      && (el.offsetWidth > 0 || el.offsetHeight > 0 || el === document.activeElement),
  );
}

let _impTrapBound = false;
function bindImportFocusTrap() {
  if (_impTrapBound) return;
  if (typeof document === 'undefined' || !document.addEventListener) return;
  _impTrapBound = true;
  // The import modal is a watched layer on the one focus stack
  // (core/focus-layers.js; 1.9 Task 10): while it is on the page, Tab wraps
  // inside it. Escape stays with the app's ladder.
  installDialogFocusTrap('.imp-modal');
}

let _impFocusObserver = null;
function bindImportFocusOnOpen() {
  if (_impFocusObserver) return;
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  const appRoot = document.getElementById('app') || document.body;
  if (!appRoot) return;
  let lastSeen = false;
  _impFocusObserver = new MutationObserver(() => {
    const root = document.querySelector('.imp-modal');
    const present = !!root;
    // Move focus only on the OPEN edge (absent → present), and only if focus
    // isn't already inside the dialog (e.g. a re-render after picking a file).
    if (present && !lastSeen && !root.contains(document.activeElement)) {
      const nodes = impFocusables(root);
      const target = nodes[0] || root;
      try { target.focus(); } catch (_) { /* element may have been swapped */ }
    }
    lastSeen = present;
  });
  _impFocusObserver.observe(appRoot, { childList: true, subtree: true });
}

// Install at import time (boot-eager). Guarded for the test/no-DOM environment.
bindImportFocusTrap();
bindImportFocusOnOpen();

// ── render helpers ──────────────────────────────────────────────────────────

// Service bubbles. The selected service (state.importState.service) tints; this
// is the service applied to the NEXT pick (auto-detect still overrides per file,
// but the bubble row mirrors the mockup + gives a hint for ambiguous exports).
function serviceBubbles(selected) {
  return IMPORT_SERVICES.map((sv) => `
    <button class="svc-bubble ${sv.id === selected ? 'selected' : ''}" data-action="import-select-service" data-service="${escapeHtml(sv.id)}">
      ${platformGlyph(sv.id, 22)}<span>${escapeHtml(sv.name)}</span>
    </button>`).join('');
}

// READ-ONLY auto-detect chips for a file (Q50 — no override dropdown). Service
// label + file-type label + optional date range. An "already imported" warn
// chip surfaces dedup. No dropdown is rendered (no backend override path).
function detectedChips(file) {
  const det = file.detected || {};
  const chips = [];
  if (det.serviceLabel) {
    chips.push(`<span class="imp-chip">${icon('check', { size: 12 })} ${escapeHtml(det.serviceLabel)}</span>`);
  }
  if (det.formatLabel) {
    chips.push(`<span class="imp-chip">${escapeHtml(det.formatLabel)}</span>`);
  }
  if (det.dateRange) {
    chips.push(`<span class="imp-chip">${escapeHtml(String(det.dateRange))}</span>`);
  }
  if (det.alreadyImported) {
    chips.push(`<span class="imp-chip warn">Already imported</span>`);
  }
  return `<div class="imp-detected">${chips.join('')}</div>`;
}

// Per-file diff (counts) + summary, shown once a file is previewed.
function fileDiff(file) {
  const p = file.preview;
  if (!p || !p.counts) return '';
  const c = p.counts;
  const items = [
    [c.newReleases, 'new releases'],
    [c.newPoints, 'metric points'],
    [c.newSnapshots, 'snapshots'],
    [c.updatedPoints, 'updated'],
    [c.noops, 'already imported'],
    [c.errors, 'errors'],
  ].map(([n, label]) => `
    <div class="imp-diff-item"><span class="imp-num">${formatFullNumber(n)}</span><span class="muted imp-sm">${escapeHtml(label)}</span></div>`).join('');

  const errs = Array.isArray(p.errors) && p.errors.length
    ? `<div class="imp-errors">
        <div class="muted imp-sm">Rows skipped:</div>
        ${p.errors.slice(0, 6).map((e) => `<div class="imp-error-row">${e.row != null ? `Row ${escapeHtml(String(e.row))}: ` : ''}${escapeHtml(e.reason)}</div>`).join('')}
      </div>`
    : '';

  return `
    <div class="imp-diff">${items}</div>
    <div class="imp-file-summary">${icon('inbox', { size: 13 })} ${escapeHtml(summarizeCounts(c))}</div>
    ${errs}`;
}

// Per-file status pill (right side of the row header).
function statusPill(file) {
  const status = file.status || 'detected';
  const map = {
    detected: { cls: 'detected', label: 'Detected' },
    previewing: { cls: 'busy', label: 'Previewing…' },
    previewed: { cls: 'previewed', label: 'Ready' },
    committing: { cls: 'busy', label: 'Importing…' },
    committed: { cls: 'committed', label: 'Imported' },
    error: { cls: 'error', label: 'Error' },
  };
  const s = map[status] || map.detected;
  const spin = (status === 'previewing' || status === 'committing') ? '<span class="mini-spinner"></span>' : '';
  const tick = status === 'committed' ? icon('check', { size: 12 }) : '';
  return `<span class="imp-status imp-status-${s.cls}">${spin}${tick}${escapeHtml(s.label)}</span>`;
}

// A single staged-file card. Index drives the per-file actions.
function fileRow(file, index) {
  const status = file.status || 'detected';
  const det = file.detected || {};
  const idx = String(index);
  // Re-preview needs the file PATH (previewPath, no dialog). The native pick
  // dialog (pickAndPreview) does NOT return the chosen path today (see
  // openQuestions), so dialog-picked files carry no path and skip the Preview
  // button — their preview already arrived with the pick. Path-backed files
  // (tests/automation via previewPath) can re-preview.
  const canPreview = !!file.path && (status === 'detected' || status === 'error');
  const canCommit = (status === 'previewed' || status === 'detected')
    && file.preview && file.preview.ok && file.preview.token && !det.alreadyImported;

  const error = (status === 'error' && file.error)
    ? `<div class="imp-error">${icon('alert-triangle', { size: 13 })} ${escapeHtml(file.error)}</div>`
    : '';

  const committedNote = status === 'committed' && file.result
    ? `<div class="imp-committed">${icon('check', { size: 13 })} Imported ${formatFullNumber(file.result.imported)} row${file.result.imported === 1 ? '' : 's'}${file.result.skipped ? `, skipped ${formatFullNumber(file.result.skipped)}` : ''}.</div>`
    : '';

  const actionsRow = status === 'committed'
    ? ''
    : `<div class="imp-file-actions">
        ${canPreview ? `<button class="btn imp-btn-sm" data-action="import-preview-file" data-index="${idx}">${icon('eye', { size: 13 })} Preview</button>` : ''}
        ${canCommit ? `<button class="btn primary imp-btn-sm" data-action="import-commit-file" data-index="${idx}">Import this file</button>` : ''}
        <button class="btn imp-btn-sm imp-btn-ghost" data-action="import-remove-file" data-index="${idx}" aria-label="Remove file">${icon('close', { size: 13 })}</button>
      </div>`;

  return `
    <div class="imp-file" data-index="${idx}">
      <div class="imp-file-head">
        <span class="imp-file-ic">${icon('file', { size: 16 })}</span>
        <div class="imp-file-name">
          <div class="imp-file-title">${escapeHtml(file.name || baseName(file.path) || 'CSV file')}</div>
          ${det.formatLabel ? `<div class="muted imp-sm imp-file-hint">${escapeHtml(det.serviceLabel || '')}${det.serviceLabel ? ' · ' : ''}${escapeHtml(det.formatLabel)}</div>` : ''}
        </div>
        ${statusPill(file)}
      </div>
      ${detectedChips(file)}
      ${status === 'previewed' || status === 'detected' ? fileDiff(file) : ''}
      ${committedNote}
      ${error}
      ${actionsRow}
    </div>`;
}

// ── overlay render ────────────────────────────────────────────────────────────

// renderImportModal(state, ctx) — the overlay slot calls this when
// state.importState.open. `ctx` is unused (kept for the (state, ctx) overlay
// signature parity); everything the modal needs lives on state.importState.
//
// A3 (Phase 5, LANE A): state.importState.closing (set by the 'import-close'
// handler below, before the actual open:false flip) renders the `.is-closing`
// modifier so 00-base.css's exit animation (mirrors core/toast.js's
// confirmModal close() choreography — add exit class, let the transition
// play, then remove) has a real DOM node to animate instead of an instant
// unmount. Kept narrow: only this render + the one handler below change.
export function renderImportModal(state, ctx) { // eslint-disable-line no-unused-vars
  const imp = state && state.importState;
  if (!imp || !imp.open) return '';

  const files = Array.isArray(imp.files) ? imp.files : [];
  const busy = imp.busy === true
    || files.some((f) => f.status === 'previewing' || f.status === 'committing');

  const service = imp.service || 'spotify';

  const fileList = files.length
    ? `<div class="imp-files">${files.map((f, i) => fileRow(f, i)).join('')}</div>`
    : '';

  const dzCount = files.length
    ? `<b>${files.length} file${files.length === 1 ? '' : 's'} added</b> · add more, or <span class="imp-link">browse</span>`
    : 'Choose CSV files to preview — pick several at once';

  // Commit-all is available when ≥1 staged file is committable.
  const anyCommittable = files.some((f) => (f.status === 'previewed' || f.status === 'detected')
    && f.preview && f.preview.ok && f.preview.token && !(f.detected && f.detected.alreadyImported));
  const allDone = files.length > 0 && files.every((f) => f.status === 'committed');

  const footer = allDone
    ? `<button class="btn primary" data-action="import-close">Done</button>
       <button class="btn" data-action="import-view-discography">View in Discography</button>`
    : `<button class="btn" data-action="import-close">Cancel</button>
       ${anyCommittable ? `<button class="btn primary" data-action="import-commit-all" ${busy ? 'disabled' : ''}>Import all</button>` : ''}`;

  const closingClass = imp.closing ? ' is-closing' : '';

  return `
    <div class="modal-overlay${closingClass}" data-action="import-close">
      <div class="modal imp-modal lg lg--overlay" data-glass data-modal-stop role="dialog" aria-modal="true" aria-label="Import CSV">
        <div class="lg__content imp-modal__content">
        <div class="modal-head">
          <div><h2>Import CSV</h2><p class="muted">Add streaming data from service exports — stage several files, preview, and import each.</p></div>
          <button class="icon-btn" data-action="import-close" aria-label="Close">${icon('close', { size: 18 })}</button>
        </div>

        <div class="imp-section-label">Service</div>
        <div class="svc-row">${serviceBubbles(service)}</div>

        <div class="imp-section-label">Files</div>
        <button class="dropzone imp-dropzone" data-action="import-pick" ${busy ? 'disabled' : ''}>
          ${icon('download', { size: 18 })}
          <span>${dzCount}</span>
        </button>
        ${imp.error ? `<div class="imp-error">${icon('alert-triangle', { size: 13 })} ${escapeHtml(imp.error)}</div>` : ''}
        ${fileList}

        <div class="modal-foot">${footer}</div>
        </div>
      </div>
    </div>`;
}

// ── handlers ────────────────────────────────────────────────────────────────
//
// Mutate the ONE shared state (ctx) and re-render through ctx._rerenderWithLoad.
// Click-gated (the modal has no input/change controls in the multi-file flow).

function rerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}

// Normalize a picked/previewed adapter result into a staged-file record.
function fileFromPreview(path, name, preview) {
  if (preview && preview.error) {
    return { name, path, service: null, detected: {}, preview: null, status: 'error', error: preview.error };
  }
  const detected = {
    serviceLabel: preview ? preview.serviceLabel : null,
    formatLabel: preview ? preview.formatLabel : null,
    dateRange: preview ? preview.dateRange : null,
    alreadyImported: !!(preview && preview.alreadyImported),
  };
  return {
    name,
    path,
    service: preview ? preview.serviceId : null,
    detected,
    preview,
    status: 'detected',
    error: null,
  };
}

// A3 (Phase 5, LANE A): the exit-choreography delay, in ms. Matches
// --dur-overlay-close with the same generous fallback padding core/toast.js's
// confirmModal() uses (setTimeout(removeNode, 350)) so a stalled/skipped
// transitionend (reduced-motion, a dropped animationend) still resolves the
// close.
//
// PLAYFULNESS PASS (2026-07-26): 150 → 200. The modal's exit moved onto
// §4.2's `overlay.close` row, whose LIVELY resolution is 180ms — a 150ms wait
// would have clipped the last 30ms of the exit for anyone on the Lively motion
// profile. 200 clears the slowest profile with margin and is still well inside
// the fallback. Calm (150ms) and Instant (0s) are unaffected in feel: the flag
// flip happens after the animation either way.
const CLOSE_ANIM_MS = 200;
const CLOSE_ANIM_FALLBACK_MS = 350;

// Finishes an in-flight is-closing modal: flips open:false and re-renders.
// Shared by every close path below so the exit choreography is consistent
// regardless of which action initiated it.
function _finishClose(ctx, nextState) {
  ctx.importState = { ...(ctx.importState || {}), ...nextState, open: false, closing: false };
  rerender(ctx);
}

export const actions = {
  // Close the modal. If anything was committed this session:
  //   - already on Music (any pill) → reload in place
  //   - elsewhere → navigate to Music's Catalog pill so new releases are visible
  // S5-M4: 'discography'/'release-detail' are no longer routes — both live
  // under the single 'music' route now (Catalog/Release pills).
  //
  // A3 (Phase 5, LANE A): mirrors core/toast.js's confirmModal() close()
  // choreography — mark .is-closing (still open:true so the modal keeps
  // rendering), let the exit animation play, THEN flip open:false. Guarded
  // against re-entrancy (a second click while already closing is a no-op).
  'import-close': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const imp = ctx.importState || {};
    if (imp.closing) return;
    const committed = Array.isArray(imp.files) && imp.files.some((f) => f.status === 'committed');
    ctx.importState = { ...imp, closing: true };
    rerender(ctx);
    setTimeout(() => {
      if (!ctx.importState || !ctx.importState.closing) return;
      if (committed) {
        if (ctx.route === 'music') {
          // Recompose the route VM so the imported releases show up.
          _finishClose(ctx);
        } else {
          // Navigate to Music's Catalog pill so the user can see what was imported.
          ctx.route = 'music';
          ctx.musicSection = 'catalog';
          _finishClose(ctx);
        }
        return;
      }
      _finishClose(ctx);
    }, CLOSE_ANIM_MS);
    // Fallback in case the primary timeout's own render somehow got skipped
    // (e.g. ctx swapped out from under this closure). Guarded on .closing so
    // it is a no-op once the primary timeout already finished the close.
    setTimeout(() => {
      if (ctx.importState && ctx.importState.closing) _finishClose(ctx);
    }, CLOSE_ANIM_FALLBACK_MS);
  },

  // View in Discography (label preserved — Catalog is Discography's direct
  // successor) — closes the modal and navigates to Music's Catalog pill,
  // reloading the VM so imported releases appear.
  'import-view-discography': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const imp = ctx.importState || {};
    ctx.importState = { ...imp, open: false };
    ctx.route = 'music';
    ctx.musicSection = 'catalog';
    rerender(ctx);
  },

  // Service bubble — sets the service hint applied to the NEXT pick. Auto-detect
  // still overrides per file; the bubble is a hint for ambiguous exports.
  'import-select-service': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.importState = { ...(ctx.importState || {}), service: target.dataset.service || 'spotify' };
    rerender(ctx);
  },

  // Pick files via the native dialog (window.api.csvImport.pickAndPreview). The
  // dialog returns ONE previewed file per invocation; the picked file is APPENDED
  // to the staging list (repeat to add more). Each picked file is auto-detected +
  // previewed by the backend, so it enters the list as 'detected' with a preview.
  'import-pick': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!ctx.activeArtistId) {
      showToast('error', 'Select an artist first.');
      rerender(ctx);
      return;
    }
    const imp = ctx.importState || {};
    ctx.importState = { ...imp, busy: true, error: null };
    rerender(ctx);
    let preview;
    try {
      preview = await pickAndPreview(ctx.activeArtistId, { service: imp.service });
    } catch (e) {
      preview = { error: e.message || String(e) };
    }
    const cur = ctx.importState || {};
    const files = Array.isArray(cur.files) ? cur.files.slice() : [];
    if (preview && preview.canceled) {
      ctx.importState = { ...cur, busy: false };
      rerender(ctx);
      return;
    }
    if (preview && preview.error) {
      ctx.importState = { ...cur, busy: false, error: preview.error };
      rerender(ctx);
      return;
    }
    const path = preview && preview.path ? preview.path : null;
    const name = (path && baseName(path))
      || (preview && preview.serviceLabel ? `${preview.serviceLabel} · ${preview.formatLabel}` : 'CSV file');
    files.push(fileFromPreview(path, name, preview));
    ctx.importState = { ...cur, files, busy: false, error: null };
    rerender(ctx);
  },

  // (Re)preview a staged file by its known path (no dialog) via
  // window.api.csvImport.previewPath. Used after an error or to refresh a file.
  'import-preview-file': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const index = Number(target.dataset.index);
    const imp = ctx.importState || {};
    const files = Array.isArray(imp.files) ? imp.files.slice() : [];
    const file = files[index];
    if (!file || !file.path || !ctx.activeArtistId) return;
    files[index] = { ...file, status: 'previewing', error: null };
    ctx.importState = { ...imp, files };
    rerender(ctx);
    let preview;
    try {
      preview = await previewPath(ctx.activeArtistId, file.path, { service: file.service || imp.service });
    } catch (e) {
      preview = { error: e.message || String(e) };
    }
    const cur = ctx.importState || {};
    const next = Array.isArray(cur.files) ? cur.files.slice() : [];
    if (!next[index]) { rerender(ctx); return; }
    if (preview && preview.error) {
      next[index] = { ...next[index], status: 'error', error: preview.error };
    } else {
      const detected = {
        serviceLabel: preview.serviceLabel,
        formatLabel: preview.formatLabel,
        dateRange: preview.dateRange,
        alreadyImported: !!preview.alreadyImported,
      };
      next[index] = { ...next[index], detected, service: preview.serviceId, preview, status: 'previewed', error: null };
    }
    ctx.importState = { ...cur, files: next };
    rerender(ctx);
  },

  // Remove a staged file from the list.
  'import-remove-file': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const index = Number(target.dataset.index);
    const imp = ctx.importState || {};
    const files = Array.isArray(imp.files) ? imp.files.slice() : [];
    if (index < 0 || index >= files.length) return;
    files.splice(index, 1);
    ctx.importState = { ...imp, files };
    rerender(ctx);
  },

  // Commit a single staged file by its preview token via
  // window.api.csvImport.commit.
  'import-commit-file': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const index = Number(target.dataset.index);
    await commitOne(ctx, index);
    rerender(ctx);
  },

  // Commit every committable staged file, sequentially (the backend serializes
  // per-account commits, so sequential is the safe order).
  'import-commit-all': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const imp = ctx.importState || {};
    const files = Array.isArray(imp.files) ? imp.files : [];
    for (let i = 0; i < files.length; i += 1) {
      const f = ctx.importState.files[i];
      const committable = f && (f.status === 'previewed' || f.status === 'detected')
        && f.preview && f.preview.ok && f.preview.token
        && !(f.detected && f.detected.alreadyImported);
      if (committable) {
        // eslint-disable-next-line no-await-in-loop
        await commitOne(ctx, i, { silent: true });
        rerender(ctx);
      }
    }
    rerender(ctx);
  },
};

// Commit one staged file in place. Mutates ctx.importState.files[index].
async function commitOne(ctx, index, opts = {}) {
  const imp = ctx.importState || {};
  const files = Array.isArray(imp.files) ? imp.files.slice() : [];
  const file = files[index];
  if (!file || !file.preview || !file.preview.token || !ctx.activeArtistId) return;
  files[index] = { ...file, status: 'committing', error: null };
  ctx.importState = { ...imp, files };
  if (!opts.silent) rerender(ctx);
  let result;
  try {
    result = await commitImport(ctx.activeArtistId, file.preview.token, { service: file.service || imp.service });
  } catch (e) {
    result = { error: e.message || String(e) };
  }
  const cur = ctx.importState || {};
  const next = Array.isArray(cur.files) ? cur.files.slice() : [];
  if (!next[index]) return;
  // IMP-22: a rolled-back commit (a transaction failure inside commitImport)
  // returns { ok: false, imported: N, ..., errors: [...] } with NO singular
  // `.error` string — only `.ok` and `.errors`. Checking `result.error` alone
  // let a full rollback fall into the else branch below and render as a green
  // "Imported" tick carrying whatever partial counts had accumulated before
  // the exception, even though every one of those writes was rolled back.
  // `result.ok === false` is the authoritative failure signal; `.error` (when
  // present) or the joined `.errors` array supplies the message.
  const failed = result && (result.error || result.ok === false);
  if (failed) {
    const message = result.error
      || (Array.isArray(result.errors) && result.errors.length ? result.errors.join('; ') : 'Import failed.');
    next[index] = { ...next[index], status: 'error', error: message };
  } else {
    next[index] = { ...next[index], status: 'committed', result, error: null };
  }
  ctx.importState = { ...cur, files: next };
}
