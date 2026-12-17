// screens/explore/report/actions.js — S9 · U10, THE REPORT SEGMENT'S VERBS AND
// ITS PAYLOAD ORCHESTRATION.
//
// Delegated `x-rpt-*` actions, registered ROUTE-SCOPED by
// screens/explore/index.js alongside the chassis and Compare verbs. The prefix
// is deliberate and load-bearing for the same reason `x-cmp-*` is: bare names
// like `save`, `remove`, `toggle` or `export-download` would collide with verbs
// other screens already own in the flat global map, and the last screen to
// import at boot would silently win.
//
// State mutation is immutable-style throughout: `ctx.exploreRpt = { ...s, … }`,
// never a field written in place, and never a `push`/`splice` on `picks`
// (derive.js's `togglePick`/`removePick` return NEW lists).
//
// ═══════════════════════════════════════════════════════════════════════════
// THE EXPORT PATH IS REUSED, NOT FORKED (§2.5's "no new pipeline", and
// electron/v2/report/compose.js's own header ruling).
//
// There is exactly ONE export engine in this app and this segment does not add
// a second. Both actions below build a payload and hand it to the EXISTING
// `window.api.export.save` / `.copyLink` channels, which own the save dialog,
// the offscreen-PDF generator, the SpreadsheetML writer and the export-history
// ledger — the same channels the retired workbench called, with the same
// payload shapes `electron/shared/validate.js`'s `validateExportSavePayload`
// already accepts. Not one electron file changed for this segment.
//
//   Export PDF   → `{ kind:'report', format:'pdf', html, … }` where `html` is
//                  document.js's `buildExportHtml(doc)` — THE SAME renderer the
//                  preview draws, so WYSIWYG is structural rather than
//                  maintained.
//   Export Excel → `{ kind:'report', format:'excel', sheets, … }` where
//                  `sheets` is document.js's `buildExportSheets(doc)` — the
//                  SAME composed `doc` the PDF action builds `html` from
//                  (report R3, item 6: this action used to reach a SEPARATE
//                  raw-data workbook engine that read the artist's whole
//                  dataset regardless of the composition, so PDF and Excel
//                  could disagree; it now reads exactly what the PDF reads).
//
// EVERY EXPORT RE-COMPOSES FIRST. `_freshDocument()` calls `compose()` again
// rather than exporting the document already on screen. A preview can be
// minutes old; a PDF on someone else's desk is not one refresh from correction
// (E-8), so the artifact is built from a compose that ran at the moment the
// button was pressed and carries an as-of date it actually earned. Both
// export actions call it, so PDF and Excel are always built from the SAME
// fresh compose, never two composes that could drift apart.
// ═══════════════════════════════════════════════════════════════════════════

import { showToast } from '../../../core/toast.js';
import {
  loadReportCatalogVM, loadCompositionsVM, composeDocument,
  saveComposition, renameComposition, deleteComposition,
  openExport,
} from '../../../adapters/report-adapter.js';
import { buildExportHtml, buildExportSheets } from './document.js';
import { withPinnedAnswers } from './pinned.js';
import { measurePreviewPlan, paginateExportHtml, sheetPlanKey } from './sheet-pack.js';
import { answerPinsFor } from '../ask-pins.js';
import { buildSummaryModel, buildSummaryExportHtml } from './summary.js';
import { copySummaryImage } from './share.js';
import { warmDocCoversForExport } from '../../present/adapter.js';
// u28 fix round: the screen's own ledger read keeps `exists` / `temporary`.
import { loadRecentExports as loadRecentExportsVM } from './recent-exports.js';
import {
  ensureReportState, applyPreset, togglePick, removePick,
  composeRequest, compositionKey, presetById, normalizeWindowDays,
  setParam, toggleArrayParam, SUMMARY_PRESET_ID, presetWindowDays,
} from './derive.js';
// The composer's params panel (item 5) needs a release list and a saved-
// investigation list to pick FROM — the SAME adapters the Discography and
// Investigations surfaces already call, reused rather than a new read.
import { loadDiscographyVM } from '../../../adapters/discography-adapter.js';
import { loadSavedInvestigationsVM } from '../../../adapters/investigations-adapter.js';

function _render(ctx) { if (typeof ctx._render === 'function') ctx._render(); }

/** Read-repair-write the slice in one place, so no verb can leave a half-shape. */
function _slice(ctx) {
  const s = ensureReportState(ctx.exploreRpt);
  ctx.exploreRpt = s;
  return s;
}

function _set(ctx, patch) {
  ctx.exploreRpt = { ...ensureReportState(ctx.exploreRpt), ...patch };
  return ctx.exploreRpt;
}

/** The composer scope. Persona is threaded so the engine can scope the SOCIAL
 *  sections; every streaming section ignores it and prints "artist total"
 *  regardless (electron/v2/report/honesty.js's `scopeLine`), which is the
 *  CLAUDE.md rule enforced where it belongs — in the engine, not here.
 *
 *  THE PERIOD IS NOT HERE ANY MORE, AND THAT IS THE FIX. This used to read
 *  `state.reportWindow` — a field NOTHING in the tree ever wrote, so every
 *  compose ran with a null window and every cover printed "all captures" over
 *  sections applying their own private defaults. The period now lives in the
 *  composer slice (derive.js's `windowDays`) and `composeRequest` reads it from
 *  there, so there is exactly one place it can come from. */
/** The boot-loaded org (tenant) name, or ''. Never the product brand. */
function _orgName(state) {
  const org = state && state.org;
  return (org && typeof org === 'object' && org.name) ? String(org.name) : '';
}

function _scope(state) {
  return { personaId: state.selectedPersonaId || null };
}

// ── THE PAYLOAD ──────────────────────────────────────────────────────────────

/**
 * ensureReportPayload(state) → Promise<void>
 *
 * Fetches ONLY what the segment needs and does not already have, onto
 * `state.exploreReport`. Re-entrant: a second call with an unchanged
 * composition does no compose at all.
 *
 * The artist guard makes an artist switch mid-flight DROP the result rather
 * than write it onto the next artist's payload — the same guard
 * `ensureComparePayload` uses, and for the same reason.
 */
export async function ensureReportPayload(state) {
  if (!state) return;
  const accountId = state.activeArtistId;
  if (!accountId) { state.exploreReport = null; return; }

  const slice = ensureReportState(state.exploreRpt);
  state.exploreRpt = slice;
  // 2026-09-24 optimize-16 fix D — THE PAYLOAD IS STAMPED WITH ITS ARTIST.
  // It used to be keyed on the composition alone (picks · persona · period),
  // so after a switch Elias Thorne -> Delia Marsh the unchanged "Monthly artist
  // report" matched its own key and Elias's composed document, saved list,
  // export ledger and release list stayed on Delia's screen. A payload read
  // for another artist is discarded whole (the catalog is static vocabulary
  // and is the one thing carried over), synchronously, before any await — so
  // the very next paint states "not composed yet" instead of Elias's figures.
  const prev = (state.exploreReport && typeof state.exploreReport === 'object')
    ? state.exploreReport
    : null;
  const cur = (prev && prev.accountId === accountId)
    ? prev
    : {
      accountId,
      read: false, doc: null, refusal: null, error: null,
      catalog: prev ? prev.catalog || null : null,
      saved: null, recent: null, key: null,
      releases: null, investigations: null,
    };
  if (cur !== prev) state.exploreReport = cur;
  // optimize-16 U12: the tenant (org) name rides on the payload so the
  // one-page summary's preview reads the SAME name the PDF prints (the render
  // ctx does not carry `state.org`; this is the one place both can see it).
  const orgName = _orgName(state);
  state.exploreReport = cur.orgName === orgName ? cur : { ...cur, orgName };

  const scope = _scope(state);
  const key = accountId + '@' + compositionKey(slice, scope.personaId);

  const jobs = [];
  // The catalog is static vocabulary and is read ONCE per session, not per
  // composition: the channel runs no read, so re-fetching it would be I/O whose
  // result cannot have changed.
  if (!cur.catalog) jobs.push(loadReportCatalogVM().then((v) => ['catalog', v]));
  if (!cur.saved) jobs.push(loadCompositionsVM(accountId).then((v) => ['saved', v]));
  // The export ledger, relocated here from the retired workbench (see the
  // adapter's note): it is what keeps "open a past export" a capability the
  // product still has after §2.5b's retirement.
  if (!cur.recent) jobs.push(loadRecentExportsVM(accountId).then((v) => ['recent', v]));
  // Item 5's release picker (streaming.release-detail / streaming.
  // release-source-mix / comparisons.recipe's release mode) and investigation
  // selector (answers.investigations) need something to pick FROM. Read once
  // per artist, same cadence as `saved`/`recent` — the underlying catalog
  // changes only when the reader adds a release or saves a question, neither
  // of which happens while this panel is open.
  if (!cur.releases) {
    jobs.push(loadDiscographyVM(accountId).then((v) => ['releases', Array.isArray(v && v.releases) ? v.releases : []]));
  }
  if (!cur.investigations) {
    jobs.push(loadSavedInvestigationsVM(accountId).then((v) => ['investigations', v]));
  }
  if (cur.key !== key) {
    jobs.push(
      composeDocument(accountId, composeRequest(slice, scope)).then((v) => ['compose', v, key]),
    );
  }
  if (!jobs.length) return;

  const done = await Promise.all(jobs);
  if (state.activeArtistId !== accountId) return;
  // Belt and braces: the payload on state must still be THIS artist's (a
  // flight for another artist may have re-seeded it in between).
  if (!state.exploreReport || state.exploreReport.accountId !== accountId) return;

  const next = { ...(state.exploreReport || {}) };
  for (const [what, value, composedKey] of done) {
    if (what === 'compose') {
      next.key = composedKey;
      next.read = true;
      // THE THREE STATES ARE NEVER MERGED. A refusal is not an error and
      // neither is an empty document; each renders its own sentence.
      if (value && value.ok === true) {
        next.doc = value; next.refusal = null; next.error = null;
      } else if (value && value.refusal) {
        next.doc = null; next.refusal = value.refusal; next.error = null;
      } else {
        next.doc = null; next.refusal = null;
        next.error = (value && value.error) || 'The report could not be composed';
      }
    } else {
      next[what] = value;
    }
  }
  // Measure the preview's sheets BEFORE the document lands, so its first
  // paint is already on its final sheets (no regrouping jump a moment later).
  // The plan is cached under the same key the view looks up.
  if (next.doc && slice.preset !== SUMMARY_PRESET_ID) {
    const pins = answerPinsFor(accountId);
    const opts = { orgName: next.orgName || '', preset: slice.preset };
    await measurePreviewPlan(sheetPlanKey(next.key, { pins, ...opts }), withPinnedAnswers(next.doc, pins), opts);
    if (state.activeArtistId !== accountId) return;
    if (!state.exploreReport || state.exploreReport.accountId !== accountId) return;
  }
  state.exploreReport = next;
}

/** Invalidate the composed document so the next `ensureReportPayload` re-runs
 *  it. Called by every verb that changes what the document contains. */
function _invalidate(ctx) {
  const cur = ctx.exploreReport;
  ctx.exploreReport = cur && typeof cur === 'object' ? { ...cur, key: null } : cur;
}

/** Recompose and repaint, after a verb that changed the composition. */
function _recompose(ctx) {
  _invalidate(ctx);
  _render(ctx);
  ensureReportPayload(ctx)
    .then(() => { if (ctx.exploreSeg === 'report') _render(ctx); })
    .catch(() => { /* composeDocument is null-honest; the pane says so */ });
}

/** Re-read the export ledger after a successful export, so the new artifact
 *  appears in the rail immediately rather than after a route reload. */
function _refreshRecent(ctx) {
  const accountId = ctx.activeArtistId;
  if (!accountId) return Promise.resolve();
  return loadRecentExportsVM(accountId).then((recent) => {
    if (ctx.activeArtistId !== accountId) return;
    const cur = ctx.exploreReport && typeof ctx.exploreReport === 'object' ? ctx.exploreReport : {};
    ctx.exploreReport = { ...cur, recent };
    _render(ctx);
  }).catch(() => { /* the rail prints "could not be read" */ });
}

/** Re-read the saved list after a save/rename/delete. */
function _refreshSaved(ctx) {
  const accountId = ctx.activeArtistId;
  if (!accountId) return Promise.resolve();
  return loadCompositionsVM(accountId).then((saved) => {
    if (ctx.activeArtistId !== accountId) return;
    const cur = ctx.exploreReport && typeof ctx.exploreReport === 'object' ? ctx.exploreReport : {};
    ctx.exploreReport = { ...cur, saved };
    _render(ctx);
  }).catch(() => { /* the rail prints "could not be read" */ });
}

// ── THE EXPORT ACTIONS ───────────────────────────────────────────────────────

/**
 * _freshDocument(ctx) → the document composed AT THIS INSTANT, or null after
 * having already told the reader why there is nothing to export.
 */
async function _freshDocument(ctx) {
  const accountId = ctx.activeArtistId;
  if (!accountId) {
    showToast('info', 'Pick an artist before exporting a report.');
    return null;
  }
  const slice = _slice(ctx);
  const result = await composeDocument(accountId, composeRequest(slice, _scope(ctx)));
  if (result && result.ok === true) return result;
  if (result && result.refusal) {
    showToast('info', String(result.refusal.why || 'There is nothing to report yet.'));
    return null;
  }
  showToast('error', String((result && result.error) || 'The report could not be composed.'));
  return null;
}

function _filename(ctx, suffix) {
  const artist = String(ctx.artistName || 'artist');
  return (artist.replace(/[^a-z0-9]/gi, '_') + '_' + suffix).toLowerCase();
}

async function _sendToExport(ctx, payload, { copyLink = false } = {}) {
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  const fn = copyLink ? (api && api.export && api.export.copyLink) : (api && api.export && api.export.save);
  if (typeof fn !== 'function') {
    showToast('error', 'Exporting is not available in this build.');
    return;
  }
  try {
    const result = await fn(ctx.activeArtistId || null, payload);
    if (result && result.success === false && result.reason === 'canceled') return;
    if (result && result.success) {
      const where = result.filePath || result.value || '';
      if (copyLink && result.copied === false) {
        // Honest about the half-success: the file exists, the clipboard write
        // did not happen, and saying "Link copied" would be a small lie.
        showToast('warn', where
          ? 'Report saved to ' + where + ' — clipboard copy failed.'
          : 'Report saved — clipboard copy failed.');
      } else if (result.shared) {
        showToast('success', 'Saved to ' + (where || 'disk') + ' and opened the Share menu.');
      } else {
        showToast('success', (copyLink ? 'Link copied: ' : 'Saved to ') + (where || 'disk'));
      }
      await _refreshRecent(ctx);
      return;
    }
    showToast('error', 'Export failed: ' + ((result && result.error) || 'Unknown error'));
  } catch (err) {
    showToast('error', 'Export failed: ' + ((err && err.message) || String(err)));
  }
}

// ── THE LATCH ────────────────────────────────────────────────────────────────
//
// AN EXPORT MAY NEVER FAIL IN SILENCE (blocker B-1, 2026-08-28). Three separate
// holes made the same silence possible, and all three are closed here rather
// than in each verb — the PDF, copy-link and Excel actions all run through
// `_runExport`, so the guarantees below cannot drift apart between them the way
// two hand-copied try/finally blocks did.
//
//  1 · THE LATCH RELEASES ON EVERY EXIT. `finally` clears `exporting` after a
//      success, a refusal, a cancel, a validator refusal and a throw alike. It
//      already did — this pins it, because a latch that leaks is a button that
//      is dead for the rest of the session.
//
//  2 · THE LATCH SAYS IT IS LATCHED. `exporting` used to disable the buttons
//      while leaving their labels untouched, so a disabled "Export PDF" read as
//      a finished export rather than a running one. view.js's `renderActions`
//      now prints "Exporting…" and an in-flight note; see its own comment.
//
//  3 · A LONG WAIT IS ANNOUNCED. The save dialog is a WINDOW-MODAL SHEET whose
//      promise does not settle until someone dismisses it, so an export can
//      legitimately sit in flight for minutes — but a sheet the reader cannot
//      see is indistinguishable from a dead button. After `WAIT_NOTICE_MS` the
//      reader is told, in words, that a save dialog is waiting for them.
//      (electron/ipc-handlers.js's `_showSaveDialogVisible` is the other half:
//      it stops the sheet landing somewhere invisible in the first place.)
//
//  4 · A THROW IS A TYPED SENTENCE, NOT A SHRUG. `buildExportHtml` /
//      `buildExportSheets` run over a freshly composed document and can throw on
//      a shape they have not met; before, that reached app.js's dispatcher and
//      became the generic "Something went wrong. Please try again." — a message
//      that names neither the action nor the reason. It is now caught here and
//      reported as an export failure with the real message. showToast writes
//      through `textContent` (core/toast.js), so the message is escaped by
//      construction and no error string can carry markup into the DOM.
const WAIT_NOTICE_MS = 12000;

async function _runExport(ctx, buildPayload, { copyLink = false } = {}) {
  if (_slice(ctx).exporting) return;
  _set(ctx, { exporting: true });
  _render(ctx);
  const waitNotice = setTimeout(() => {
    // Only speaks if the export is still in flight — a fast export never sees it.
    if (_slice(ctx).exporting) {
      showToast('info', 'Still exporting — a save dialog is waiting for you. It may be behind this window.');
    }
  }, WAIT_NOTICE_MS);
  try {
    const doc = await _freshDocument(ctx);
    // `_freshDocument` has already said why there is nothing to export.
    if (!doc) return;
    const payload = await buildPayload(doc);
    // A builder may decline (nothing tabular in the composition); it says so
    // itself and returns null rather than sending an empty artifact.
    if (!payload) return;
    await _sendToExport(ctx, payload, { copyLink });
  } catch (err) {
    showToast('error', 'Export failed: ' + ((err && err.message) || String(err)));
  } finally {
    clearTimeout(waitNotice);
    _set(ctx, { exporting: false });
    _render(ctx);
  }
}

async function _pdfPayload(ctx, doc) {
  // optimize-16 U12: while the one-page summary is the live rendering, the PDF
  // is that one page — the SAME `renderSummaryPage` markup the preview draws,
  // built from the SAME fresh compose, through the SAME export.save path.
  if (_slice(ctx).preset === SUMMARY_PRESET_ID) {
    const model = buildSummaryModel(doc, { orgName: _orgName(ctx) });
    return {
      kind: 'report',
      format: 'pdf',
      filename: _filename(ctx, 'summary'),
      html: buildSummaryExportHtml(model, String((doc.cover && doc.cover.artistName) || ctx.artistName || 'Summary') + ' summary'),
      rangeLabel: (doc.cover && doc.cover.periodLabel) || null,
    };
  }
  // 1.6 B7: the pinned Ask answers the preview shows print in the PDF too.
  // 2026-10-22: post thumbnails embed as data:image, or the file prints tiles.
  const warmed = await warmDocCoversForExport(doc);
  const pinned = withPinnedAnswers(warmed, answerPinsFor(ctx.activeArtistId));
  const opts = { orgName: _orgName(ctx), preset: _slice(ctx).preset };
  // This fresh compose is measured on its own (sheet-pack.js) and its page
  // breaks set where its own content says; if it cannot be measured, the
  // document prints flowing, unchanged.
  const flowing = buildExportHtml(pinned, String(ctx.artistName || 'Report'), opts);
  const html = (await paginateExportHtml(flowing)) || flowing;
  return {
    kind: 'report',
    format: 'pdf',
    filename: _filename(ctx, 'report'),
    html,
    rangeLabel: (doc.cover && doc.cover.periodLabel) || null,
  };
}

// ── THE VERBS ────────────────────────────────────────────────────────────────

export const reportActions = {
  // 1 · Presets LEAD. Picking one seeds the pick list and names the preset;
  // every edit after that clears the name (see `x-rpt-toggle`/`x-rpt-remove`).
  'x-rpt-preset': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    const picks = applyPreset(id);
    if (!picks) return;
    // w2b2 (u28): a preset carries its own period (Weekly 7, Last 30 days 30,
    // Last 90 days 90, Pitching recap 90); Release recap keeps the reader's.
    const days = presetWindowDays(id);
    const patch = { preset: id, picks, savedId: null, catalogOpen: false, addAfter: null, shareOpen: false, saveOpen: false, saveDraft: '' };
    if (days) patch.windowDays = days;
    _set(ctx, patch);
    _recompose(ctx);
  },

  // w2b2 (u28): the Period menu (a <select>) overrides the preset's span.
  'x-rpt-period': (target, ctx, eventType) => {
    if (eventType && eventType !== 'change') return;
    const raw = target && 'value' in target ? target.value : null;
    const windowDays = normalizeWindowDays(Number(raw), null);
    if (windowDays === null || _slice(ctx).windowDays === windowDays) return;
    _set(ctx, { windowDays });
    _recompose(ctx);
  },

  // w2b2 (u28): "One-page summary" is a Weekly toggle, not a sixth template.
  'x-rpt-summary-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const on = _slice(ctx).preset === SUMMARY_PRESET_ID;
    const id = on ? 'weekly' : SUMMARY_PRESET_ID;
    const picks = applyPreset(id);
    if (!picks) return;
    _set(ctx, { preset: id, picks, savedId: null, windowDays: presetWindowDays(id) || _slice(ctx).windowDays, shareOpen: false });
    _recompose(ctx);
  },

  // w2b2 (u28): Share — one button, one menu.
  'x-rpt-share-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { shareOpen: !_slice(ctx).shareOpen });
    _render(ctx);
  },

  'x-rpt-copy-image': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { shareOpen: false });
    _render(ctx);
    const doc = ctx.exploreReport && ctx.exploreReport.doc;
    if (!doc) { showToast('info', 'There is no report to copy yet.'); return; }
    try {
      await copySummaryImage(doc, { orgName: _orgName(ctx) });
      showToast('success', 'Summary copied as an image.');
    } catch (err) {
      showToast('error', 'The summary could not be copied: ' + ((err && err.message) || String(err)));
    }
  },

  // Share… (§5.7: "the macOS sheet, no default recipient"). The SAME fresh
  // compose and PDF as Export PDF, through the SAME export.save channel with
  // `share: true`: the main process writes the PDF into the Reports folder
  // (no save dialog) and opens the system share menu on it. 2026-09-25 u28
  // fix round: this used Web Share and was hidden where it was missing.
  'x-rpt-share': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { shareOpen: false });
    await _runExport(ctx, async (doc) => ({ ...(await _pdfPayload(ctx, doc)), share: true }), { copyLink: false });
  },

  // 1b · THE PERIOD. A first-class composer control, alongside the presets and
  // above the document — the period is part of what the document SAYS, not a
  // filter beside it, so it sits on the same scope bar the preset chips do.
  //
  // Changing it does NOT clear the preset name, unlike editing the section
  // list: "Monthly artist report over 90 days" is still a monthly artist
  // report. The name describes what the document contains; the period
  // describes how far back it looks, and those are different claims.
  'x-rpt-window': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const raw = (target && target.dataset) ? target.dataset.days : null;
    if (raw == null) return;
    const windowDays = normalizeWindowDays(Number(raw), null);
    if (windowDays === null) return;
    if (_slice(ctx).windowDays === windowDays) return;
    _set(ctx, { windowDays });
    _recompose(ctx);
  },

  // 2 · The in-margin remove ×. The document IS the interface (§2.5b).
  'x-rpt-remove': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    const s = _slice(ctx);
    const picks = removePick(s, id);
    if (picks.length === s.picks.length) return;
    _set(ctx, { picks, preset: '' });
    _recompose(ctx);
  },

  // 3 · The "+ Add section" seam. It opens the catalog AT that arc position —
  // the seam chooses WHAT is added; the canonical arc still chooses WHERE it
  // prints, which is the system's decision and never the reader's (§2.5b).
  'x-rpt-add-here': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const after = (target && target.dataset && target.dataset.after) || null;
    _set(ctx, { catalogOpen: true, addAfter: after });
    _render(ctx);
  },

  'x-rpt-edit-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { catalogOpen: true, addAfter: null });
    _render(ctx);
  },

  'x-rpt-edit-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { catalogOpen: false, addAfter: null });
    _render(ctx);
  },

  // 4 · The demoted checkbox catalog's one verb.
  'x-rpt-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    _set(ctx, { picks: togglePick(_slice(ctx), id), preset: '', addAfter: null });
    _recompose(ctx);
  },

  // 4b · THE PARAMS PANEL (report R3, item 5) — two GENERIC verbs rather than
  // one per control, matching how `x-rpt-toggle`/`x-rpt-window` already read
  // their target off `data-*` instead of the app inventing a bespoke verb per
  // chip. Every control view.js's params panel renders carries `data-section`
  // (which pick to touch) and `data-key` (a possibly-dotted param path —
  // derive.js's `setParam`/`toggleArrayParam` read it with the same
  // dot-path helper `comparisons.recipe`'s nested `compare.*` params need).
  //
  // A params edit is a recipe edit like any other picked-section change, so it
  // clears the preset name exactly the way `x-rpt-toggle` does: a document
  // still called "Monthly artist report" after its release picker was
  // narrowed to one release is a label that stopped being true.
  'x-rpt-param-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const d = (target && target.dataset) || {};
    if (!d.section || !d.key || d.value == null) return;
    const max = Number.isFinite(Number(d.max)) ? Number(d.max) : 0;
    const picks = toggleArrayParam(_slice(ctx), d.section, d.key, d.value, { max });
    _set(ctx, { picks, preset: '' });
    _recompose(ctx);
  },

  'x-rpt-param-set': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click' && eventType !== 'change' && eventType !== 'input') return;
    const d = (target && target.dataset) || {};
    if (!d.section || !d.key) return;
    // A <button> chip carries its value in `data-value`; a <select>/<input>
    // carries it in the element's own `.value` — same split `x-rpt-window`'s
    // click handling and `x-rpt-save-name`'s input handling already keep
    // separately, unified here since one verb now serves both control shapes.
    const raw = d.value != null ? d.value : (target && target.value != null ? String(target.value) : '');
    // `data-list="1"` (comparisons.recipe's posts-mode subjects, view.js's own
    // `_paramTextInput`): a comma-separated free-text field becomes an array
    // param, the one control kind that needs no picker surface to source a
    // list from — everything else here comes from a real list of ids.
    const value = d.numeric === '1' ? (Number(raw) || 0)
      : d.list === '1' ? raw.split(',').map((s) => s.trim()).filter(Boolean)
        : raw;
    const picks = setParam(_slice(ctx), d.section, d.key, value);
    _set(ctx, { picks, preset: '' });
    _recompose(ctx);
  },

  // 5 · Saved compositions — the 047 pattern (saved investigations) applied to
  // migration 048. The RECIPE is stored; every figure is re-run on open.
  'x-rpt-save-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = _slice(ctx);
    const preset = presetById(s.preset);
    _set(ctx, {
      saveOpen: true,
      // A sensible default the reader can overwrite, never a name they must
      // invent from nothing.
      saveDraft: s.saveDraft || (preset ? preset.label : 'Report'),
      error: null,
    });
    _render(ctx);
  },

  'x-rpt-save-cancel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { saveOpen: false, saveDraft: '', error: null });
    _render(ctx);
  },

  // A silent state write. It repaints ONLY on the empty↔non-empty edge, which
  // is the only transition that changes what is on screen (the Save button's
  // enabled state) — the same perf idiom `x-inv-save-name` uses.
  'x-rpt-save-name': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input' && eventType !== 'change') return;
    const value = (target && target.value != null) ? String(target.value) : '';
    const before = _slice(ctx).saveDraft.trim().length > 0;
    _set(ctx, { saveDraft: value });
    if (before !== (value.trim().length > 0)) _render(ctx);
  },

  'x-rpt-save-confirm': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = _slice(ctx);
    if (s.busy) return;
    const name = s.saveDraft.trim();
    if (!name) return;
    const accountId = ctx.activeArtistId;
    if (!accountId) return;
    _set(ctx, { busy: true, error: null });
    _render(ctx);
    const scope = _scope(ctx);
    const result = await saveComposition(accountId, {
      name,
      sections: s.picks.map((p) => ({ sectionId: p.sectionId, params: p.params })),
      preset: s.preset || '',
      personaId: scope.personaId,
      // The period is saved WITH the recipe (migration 048's `window_json`),
      // so re-opening a report re-runs it over the period it was composed for
      // rather than over whatever the composer happens to be set to. `days: 0`
      // is sent as an empty window — see composeRequest's own note.
      window: s.windowDays > 0 ? { days: s.windowDays } : {},
    });
    // The artist may have changed while the write was in flight; writing the
    // result onto the next artist's slice would attach a report to the wrong
    // artist on screen.
    if (ctx.activeArtistId !== accountId) return;
    if (result.ok) {
      _set(ctx, {
        busy: false, saveOpen: false, saveDraft: '', error: null,
        savedId: result.composition.id,
      });
      showToast('success', 'Report saved.');
      await _refreshSaved(ctx);
    } else {
      _set(ctx, { busy: false, error: result.error });
      _render(ctx);
    }
  },

  'x-rpt-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    const payload = ctx.exploreReport;
    const rows = (payload && payload.saved && Array.isArray(payload.saved.compositions))
      ? payload.saved.compositions : [];
    const rec = rows.find((r) => r.id === id);
    if (!rec) return;
    _set(ctx, {
      savedId: rec.id,
      picks: rec.sections.map((p) => ({ sectionId: p.sectionId, params: p.params })),
      preset: rec.preset || '',
      // THE OTHER HALF OF THE ROUND TRIP. A saved report stores its period; a
      // report opened without restoring it would re-run over the composer's
      // current period and print a document its own name no longer describes.
      // An ABSENT `days` on a composition saved before the period control is
      // "all captures" — that IS what that report composed under, so it is
      // restored as 0 rather than repaired up to the default.
      windowDays: normalizeWindowDays(
        (rec.window && rec.window.days) || 0, 0,
      ),
      catalogOpen: false,
      addAfter: null,
    });
    _recompose(ctx);
  },

  'x-rpt-rename-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const d = (target && target.dataset) || {};
    if (!d.id) return;
    _set(ctx, { renameId: String(d.id), renameDraft: String(d.name || ''), error: null });
    _render(ctx);
  },

  'x-rpt-rename-cancel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { renameId: null, renameDraft: '' });
    _render(ctx);
  },

  'x-rpt-rename-name': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input' && eventType !== 'change') return;
    const value = (target && target.value != null) ? String(target.value) : '';
    const before = _slice(ctx).renameDraft.trim().length > 0;
    _set(ctx, { renameDraft: value });
    if (before !== (value.trim().length > 0)) _render(ctx);
  },

  'x-rpt-rename-confirm': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = _slice(ctx);
    if (s.busy) return;
    const id = (target && target.dataset && target.dataset.id) || s.renameId;
    const name = s.renameDraft.trim();
    if (!id || !name) return;
    const accountId = ctx.activeArtistId;
    if (!accountId) return;
    _set(ctx, { busy: true, error: null });
    _render(ctx);
    const result = await renameComposition(accountId, id, name);
    if (ctx.activeArtistId !== accountId) return;
    if (result.ok) {
      _set(ctx, { busy: false, renameId: null, renameDraft: '' });
      await _refreshSaved(ctx);
    } else {
      _set(ctx, { busy: false, error: result.error });
      _render(ctx);
    }
  },

  'x-rpt-delete': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = _slice(ctx);
    if (s.busy) return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    const accountId = ctx.activeArtistId;
    if (!accountId) return;
    _set(ctx, { busy: true, error: null });
    _render(ctx);
    const result = await deleteComposition(accountId, id);
    if (ctx.activeArtistId !== accountId) return;
    // A deleted report that was the one on screen stops being "open"; the
    // composition itself stays exactly as the reader left it — deleting the
    // saved recipe is not a reason to throw away their unsaved edits.
    _set(ctx, { busy: false, savedId: s.savedId === id ? null : s.savedId });
    if (result.ok) {
      showToast('success', 'Report deleted.');
      await _refreshSaved(ctx);
    } else {
      _set(ctx, { error: result.error });
      _render(ctx);
    }
  },

  // 6 · Open a past export. The workbench's own capability, relocated rather
  // than dropped — §2.5b retires the second SURFACE, not the ability.
  'x-rpt-open-recent': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    const result = await openExport(id);
    if (!result.ok) showToast('error', result.error);
  },

  // 7 · The export actions. See this file's header: the machinery is REUSED.
  'x-rpt-export-pdf': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { shareOpen: false });
    await _runExport(ctx, (doc) => _pdfPayload(ctx, doc), { copyLink: false });
  },

  // 2026-09-25 optimize-16 w2b2 (u28): 'x-rpt-copy-link' is RETIRED (§1.6
  // Share: "Copy link (temp path) retired") — it wrote the report into the
  // temporary folder and copied that path. Share… and Export PDF replace it.

  /**
   * Export data (Excel) — RECIPE-AWARE (report R3, item 6). This USED to call
   * a separate dormant raw-data workbook engine (screens/data/export's own
   * VM-and-payload builder), which read this artist's WHOLE dataset
   * regardless of which sections were picked, what window was chosen, or
   * what params a section carried — so a reader could compose a 2-section
   * report, export PDF and Excel, and get two different documents. It now
   * calls `_freshDocument` — the EXACT SAME re-compose the PDF/copy-link
   * actions call just above — and hands the resulting `doc` to
   * `buildExportSheets` (document.js), which reads sections, window and
   * params the same way `buildExportHtml` does. One compose, two renderers,
   * never two composes that could drift apart.
   */
  'x-rpt-export-excel': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { shareOpen: false });
    // The SAME `_runExport` the PDF and copy-link actions use, so the latch,
    // the long-wait notice and the typed failure sentence are one implementation
    // rather than three — the hand-copied try/finally this action used to carry
    // is what let the two halves of the export surface drift apart.
    await _runExport(ctx, (doc) => {
      const sheets = buildExportSheets(doc, String(ctx.artistName || ''));
      if (!sheets.length) {
        showToast('info', 'There is nothing in this report to export yet.');
        return null;
      }
      return {
        kind: 'report',
        format: 'excel',
        filename: _filename(ctx, 'report'),
        sheets,
        rangeLabel: (doc.cover && doc.cover.periodLabel) || null,
      };
    });
  },
};

/** S9 final-QA P1-1 — ESCAPE CLOSES THE EDIT-SECTIONS CATALOG.
 *
 * The third of the panel's three exits (the scrim and the ✕ are the other two;
 * all three land on this same `catalogOpen` flag), and the one that was simply
 * missing: the catalog shipped with no keyboard exit at all, on a surface whose
 * ✕ was also unreachable. Mirrors compare/actions.js's `closeComparePicker`
 * exactly — same signature, same immutable-style write, same true/false return
 * so the caller in screens/explore/handlers.js can CONSUME the keystroke and
 * stop it reaching the question bar's own cascade.
 *
 * `addAfter` is cleared alongside the flag for the same reason the ✕ clears it:
 * an "+ Add section" seam position that outlives its catalog would silently
 * insert the reader's NEXT pick at a slot they can no longer see.
 */
export function closeReportCatalog(state) {
  if (!state || !state.exploreRpt || state.exploreRpt.catalogOpen !== true) return false;
  state.exploreRpt = { ...state.exploreRpt, catalogOpen: false, addAfter: null };
  return true;
}
