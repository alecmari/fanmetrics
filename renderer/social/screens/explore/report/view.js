// screens/explore/report/view.js — S9 · U10, THE REPORT SEGMENT.
//
// Pure HTML-string rendering. No `window.api`, no DOM, no await. Attaches
// through the SAME segment registry Audience and Compare use (this file ends in
// `registerSegmentBody('report', …)`), so screens/explore/view.js still knows
// nothing about it beyond the id.
//
// ═══════════════════════════════════════════════════════════════════════════
// THE COMPOSER UX, PER §2.5b's REFRAME — "hide the modularity".
//
// PRESETS LEAD. The segment opens on "Monthly artist report" already composed
// in the document pane. The reader's first impression is a finished document,
// not an empty configuration form waiting to be filled in.
//
// THE LIVE DOCUMENT IS THE INTERFACE. The paginated document fills the main
// pane and carries its own light in-margin affordances (a remove × beside each
// section, an "+ Add section" seam between sections) — both emitted by
// document.js, because they belong to the document's own margins and not to a
// control panel beside it. Picking sections must feel like EDITING A DOCUMENT,
// not configuring an export.
//
// THE CHECKBOX CATALOG IS DEMOTED, NOT REMOVED. §2.5's grouped checklist is
// complete and correct and it is still here — behind an "Edit sections"
// affordance, as a secondary panel. That is the whole reframe: the catalog was
// the centrepiece in round 2 and is a drawer in round 3.
//
// LIQUID GLASS — WHERE, AND WHY NOT ELSEWHERE. The preset row and the
// "Edit sections" panel are NAVIGATION: they move the reader between states of
// the document. They take `.lg[data-glass]`, matching the segment row and the
// Compare picker. The DOCUMENT PAGES take none, ever — a page is the content
// being navigated to, and glass on it would be the interface leaking into the
// artifact. Not one `data-glass` appears in document.js, deliberately.
//
// THE THREE-STATE READ IS NEVER FLATTENED. `payload.saved.read === false` is
// "the saved reports could not be read" and prints as that; `read === true`
// with no rows is "none saved yet". A surface that merged them would print
// "none saved" over a failed read.
// ═══════════════════════════════════════════════════════════════════════════

import { escapeHtml, relativeLabel, sentenceCap } from '../../../lib.js';
import { icon } from '../../../icons.js';
import { noData } from '../../../components/absence.js';
import { panel } from '../../../components/page-anatomy.js';
import { infoTip } from '../../../components/figure-kit.js';
import { registerSegmentBody, registerSegmentOverlay } from '../view.js';
import { renderReportDocument, renderRefusal } from './document.js';
import {
  PRESETS, PICKER_PRESET_IDS, WINDOW_OPTIONS, windowLabel, ensureReportState, pickedIds,
  getPickParams, AUDIENCE_TOGGLES, TOP_POSTS_METRIC_OPTIONS, TOP_POSTS_PLATFORM_OPTIONS, topPostsRankedBy,
  COMPARE_POST_METRIC_OPTIONS, COMPARE_ALIGN_OPTIONS, COMPARE_NORM_OPTIONS,
  RELEASE_PICKER_SECTIONS, paginate, SUMMARY_PRESET_ID,
} from './derive.js';
import { buildSummaryModel, renderSummaryDocument } from './summary.js';
import { annotateCatalog } from '../../../adapters/report-adapter.js';
import { fmtWindow, fmtDay } from '../../../lib/passport-format.js';
import { exportFlags } from './share.js';
import { withPinnedAnswers } from './pinned.js';
import { cachedSheetPlan, measurePreviewPlan, sheetPlanKey } from './sheet-pack.js';
import { answerPinsFor } from '../ask-pins.js';
// 2026-09-25 optimize-16 w2b2 (u28): Present (screens/present/**) registers
// its route and its delegated actions on import. Reports is its door, so this
// side-effect import guarantees the door works even before the screens barrel
// names the module (the barrel import is requested; ESM evaluates it once).
import '../../present/index.js';

// ── Reads off ctx ────────────────────────────────────────────────────────────

function _slice(ctx) {
  return ensureReportState(ctx && ctx.exploreRpt);
}

function _payload(ctx) {
  const p = ctx && ctx.exploreReport;
  if (!p || typeof p !== 'object') return null;
  // 2026-09-24 optimize-16 fix D — a payload stamped for another artist is
  // never painted (it reads as "not composed yet" until this artist's lands).
  if (p.accountId && p.accountId !== (ctx.activeArtistId || null)) return null;
  return p;
}

// ── 1 · The preset row (navigation → glass) ──────────────────────────────────

// 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7): THE TEMPLATE PICKER.
// A 44px segmented control of the five presets (Weekly · Last 30 days · Last
// 90 days · Release recap · Pitching recap); the selected segment is the
// neutral `--accent-sf` fill. The page count sits on the SELECTED segment and
// is paginate()'s own count of the document on screen, so it matches the
// output; the other segments make no page claim (their documents are not
// composed). "One-page summary" is a Weekly toggle; a Period menu overrides
// the preset's own span. Not glass: the bar sits on the content plane (§2.1).
function renderPresetRow(slice, pageCount) {
  const summary = isSummaryMode(slice);
  const activeId = summary ? 'weekly' : slice.preset;
  const segs = PICKER_PRESET_IDS.map((id) => {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return '';
    const on = activeId === id;
    // 1.7 U12 (SCREEN-ANATOMY-17 §5): the page count prints once, as the
    // paper's own folio ("page 1 of N"); the pill carries the template name.
    const pages = '';
    return '<button type="button" class="xrpt-seg-btn' + (on ? ' on' : '') + '"'
      + ' role="radio" aria-checked="' + (on ? 'true' : 'false') + '"'
      + ' data-action="x-rpt-preset" data-id="' + escapeHtml(id) + '"'
      + ' title="' + escapeHtml(p.blurb) + '">'
      + '<span class="xrpt-seg-label">' + escapeHtml(p.label) + '</span>' + pages + '</button>';
  }).join('');
  const edited = !slice.preset
    ? '<span class="xrpt-edited pa-chip">Edited · no template</span>'
    : '';
  const weeklyToggle = (slice.preset === 'weekly' || summary)
    ? '<button type="button" class="xrpt-toggle" data-action="x-rpt-summary-toggle"'
      + ' aria-pressed="' + (summary ? 'true' : 'false') + '">One-page summary</button>'
    : '';
  // One nowrap row: presets · Period · a fixed trailing slot that holds the
  // Weekly toggle OR the Edited chip, so the bar keeps one shape in every state.
  return '<div class="xrpt-bar">'
    + '<div class="xrpt-seg" role="radiogroup" aria-label="Report template">' + segs + '</div>'
    + renderWindowRow(slice)
    + '<div class="xrpt-slot">' + weeklyToggle + edited + '</div>'
    + '</div>';
}

/**
 * 1b · THE PERIOD MENU — overrides the preset's own span. Periods end on the
 * artist's newest capture (the engine's capture clock), never on today.
 * "All captures" is a real choice, listed by name.
 */
function renderWindowRow(slice) {
  const opts = WINDOW_OPTIONS.map((o) => '<option value="' + escapeHtml(String(o.days)) + '"'
    + (slice.windowDays === o.days ? ' selected' : '') + '>'
    + escapeHtml(o.days ? 'Last ' + o.label : o.label) + '</option>').join('');
  return '<label class="xrpt-period"><span class="xrpt-period-k">Period</span>'
    + '<select class="xrpt-period-select" data-action="x-rpt-period" aria-label="Report period">' + opts + '</select>'
    + icon('chevron-down', { size: 12 }) + '</label>';
}

/** The printed period for a composed document: "Aug 22 – Sep 21 (30 days)". */
export function periodText(doc) {
  const c = doc && doc.cover ? doc.cover : null;
  if (!c) return '';
  if (c.windowStart && c.windowEnd && c.windowDays > 0) {
    return fmtWindow(c.windowStart, c.windowEnd) + ' (' + c.windowDays + (c.windowDays === 1 ? ' day)' : ' days)');
  }
  return c.datasetClock ? 'All captures, through ' + fmtDay(String(c.datasetClock).slice(0, 10)) : 'All captures';
}

// ── 2 · The document pane ────────────────────────────────────────────────────

/** optimize-16 U12: is the one-page summary the live rendering? Only while the
 *  preset is still named — an edited composition is a full document again. */
export function isSummaryMode(slice) {
  return !!(slice && slice.preset === SUMMARY_PRESET_ID);
}

function renderDocumentPane(slice, payload, sheets = null) {
  if (!payload || payload.read !== true) {
    return noData(
      'The report has not been composed yet.',
      'Its sections are being read from this artist’s own captures. Nothing below is a reading.',
    );
  }
  if (payload.error) {
    return noData(
      'This report could not be composed.',
      String(payload.error),
    );
  }
  if (payload.refusal) return renderRefusal(payload.refusal);
  if (!payload.doc) {
    return noData(
      'This report has no sections in it yet.',
      'Pick a preset above, or open Edit sections and choose what the document should say.',
    );
  }
  if (!pickedIds(slice).length) {
    // The engine still returns a document (the colophon is mandatory), but a
    // reader who has removed every section is looking at an appendix with
    // nothing to append to. Saying so is more honest than printing it alone.
    return '<p class="xrpt-empty-note">Every section has been removed. '
      + 'The provenance appendix below is mandatory and cannot be unchecked; '
      + 'add a section to give it something to describe.</p>'
      + renderReportDocument(payload.doc, { editable: true, orgName: payload.orgName || '', preset: slice.preset, sheets });
  }
  if (isSummaryMode(slice)) {
    // The org (tenant) name — never the product brand — is stashed on the
    // payload by actions.js's ensureReportPayload from `state.org`, the same
    // source the PDF export reads.
    return renderSummaryDocument(buildSummaryModel(payload.doc, { orgName: payload.orgName || '' }));
  }
  return renderReportDocument(payload.doc, { editable: true, orgName: payload.orgName || '', preset: slice.preset, sheets });
}

// ── 3 · The "Edit sections" catalog (navigation → glass) ─────────────────────
//
// §2.5's grouped checklist, complete: mono group headers, one checkbox per
// section, per-section availability. A section the engine reported as
// `empty`/`unavailable` renders DISABLED WITH ITS COMPUTED REASON — the catalog
// is a live claim, like the family menu's askable count, and the reason is a
// fact the compose engine produced, never one this view invented.
//
// A DISABLED ROW CARRIES NO `data-action`. That is the house idiom for a seat
// that must not be clickable (question-bar.js's disabled segment): a dead click
// is made structurally impossible rather than merely styled inert.

function _groupLabel(id) {
  const t = String(id || 'other');
  return sentenceCap(t);
}

function renderCatalogPanel(slice, payload) {
  if (!slice.catalogOpen) return '';
  const catalog = (payload && payload.catalog) || null;

  let body;
  if (!catalog || catalog.read !== true) {
    body = noData(
      'The section catalog could not be read.',
      'Nothing is listed rather than a guessed list of sections.',
    );
  } else {
    const rows = annotateCatalog(catalog.sections, payload && payload.doc, pickedIds(slice));
    const groups = [];
    for (const row of rows) {
      let g = groups.find((x) => x.id === row.group);
      if (!g) { g = { id: row.group, rows: [] }; groups.push(g); }
      g.rows.push(row);
    }
    body = groups.map((g) => '<div class="xrpt-group">'
      + '<p class="xrpt-group-k">' + escapeHtml(_groupLabel(g.id)) + '</p>'
      + '<ul class="xrpt-cat-list">'
      + g.rows.map((row) => renderCatalogRow(row, slice, payload)).join('') + '</ul>'
      + '</div>').join('');
  }

  // S9 final-QA P1-1 — THE FULL OVERLAY CONTRACT, not just a panel.
  //
  // This surface shipped with one exit that did not work and no others: the ✕
  // was unreachable (see the mount note at the foot of this file), Escape was a
  // dead key, and there was no scrim, so a reader who opened Edit sections had
  // NO WAY OUT. The three house exits every covering surface in this app owes
  // its user are all present now and all land on the same `catalogOpen` flag:
  //
  //   · the SCRIM  — `x-rpt-edit-close` on the backdrop, the same
  //                  scrim-is-a-close-target idiom the Compare picker
  //                  (compare/view.js's `.xc-scrim`) already uses;
  //   · the ✕      — unchanged markup, now genuinely on top and hit-testable;
  //   · ESCAPE     — `closeReportCatalog()` in report/actions.js, consumed by
  //                  the Explore keydown cascade in screens/explore/handlers.js
  //                  ahead of the Compare picker and the question bar.
  //
  // The panel keeps `data-modal-stop` so a click INSIDE it never reaches the
  // scrim's close verb (app.js's backdrop-dismiss guard).
  return '<div class="xrpt-cat-scrim" data-action="x-rpt-edit-close">'
    + '<aside class="xrpt-catalog lg lg--overlay" data-glass data-modal-stop role="dialog"'
    + ' aria-label="Edit report sections">'
    + '<div class="lg__content">'
    + '<div class="xrpt-cat-head">'
    + '<h3 class="xrpt-cat-title">Edit sections'
    + infoTip('A section with a picker prints what this report is scoped to. Each group lists the sections the engine can compose from this artist’s captures.')
    + '</h3>'
    + '<button type="button" class="xrpt-cat-close" data-action="x-rpt-edit-close"'
    + ' aria-label="Close section catalog">' + icon('x', { size: 14 }) + '</button>'
    + '</div>'
    + '<div class="xrpt-cat-body" data-scroll-preserve="explore-report-catalog">' + body + '</div>'
    + '</div></aside></div>';
}

function renderCatalogRow(row, slice, payload) {
  const blocked = row.status === 'empty' || row.status === 'unavailable';

  // MANDATORY: the provenance colophon. It is present, checked and NOT
  // clickable — E-8 says it cannot be unchecked, so offering the control would
  // be a dead affordance. No `data-action`, same idiom as a disabled seat.
  if (row.mandatory) {
    return '<li class="xrpt-cat-row is-fixed">'
      + '<span class="xrpt-cat-mark" aria-hidden="true">' + icon('check', { size: 12 }) + '</span>'
      + '<span class="xrpt-cat-label">' + escapeHtml(row.label) + '</span>'
      + '<span class="xrpt-cat-why">Always included — every figure prints where it came from.</span>'
      + '</li>';
  }

  if (blocked) {
    const reasonId = 'xrpt-off-' + escapeHtml(row.id).replace(/[^a-z0-9-]/gi, '-');
    return '<li class="xrpt-cat-row is-off">'
      + '<span class="xrpt-cat-mark" aria-hidden="true"></span>'
      + '<span class="xrpt-cat-label" aria-disabled="true" aria-describedby="' + reasonId + '">'
      + escapeHtml(row.label) + '</span>'
      + '<span class="xrpt-cat-why" id="' + reasonId + '">'
      + escapeHtml(row.reason || 'Nothing was captured for this section in this period.')
      + '</span>'
      + '</li>';
  }

  // PARAMS PANEL (report R3, item 5) — only when the row is actually picked.
  // A control for a section not in the composition would edit params nothing
  // reads yet, and would visually claim the section is configured before the
  // reader has chosen to include it at all.
  const params = row.picked ? renderParamsPanel(row.id, slice, payload) : '';

  return '<li class="xrpt-cat-row">'
    + '<button type="button" class="xrpt-cat-toggle" data-action="x-rpt-toggle"'
    + ' data-id="' + escapeHtml(row.id) + '"'
    + ' aria-pressed="' + (row.picked ? 'true' : 'false') + '">'
    + '<span class="xrpt-cat-mark" aria-hidden="true">'
    + (row.picked ? icon('check', { size: 12 }) : '') + '</span>'
    + '<span class="xrpt-cat-label">' + escapeHtml(row.label) + '</span>'
    + '</button>'
    + params
    + '</li>';
}

// ── The params panel (report R3, item 5) ─────────────────────────────────────
//
// "The document IS the interface" applies to the DOCUMENT pane; the catalog
// is already its demoted secondary panel (this file's header), so a section's
// own params live right beside the checkbox that picked it, not in a third
// surface. KEPT MINIMAL, per the unit's own house rule: a control exists ONLY
// for a param a serializer actually reads (electron/v2/report/sections/*.js —
// verified at derive.js's own vocabulary comment, not guessed here a second
// time), and every control follows the EXISTING chip idiom the time-frame row
// set (commit 92521b39: `.xrpt-win`/`aria-pressed`, a chip IS the control) or
// the catalog's own checkbox-row idiom for a longer pick list — no new visual
// language is introduced for this panel.

/** A row of exclusive (single-pick, `x-rpt-param-set`) or additive
 *  (multi-pick, `x-rpt-param-toggle`) chips — the SAME markup shape
 *  `renderWindowRow`'s period chips already use. */
function _paramChipRow(sectionId, key, options, current, { multi = false, max = 0 } = {}) {
  const cur = multi ? (Array.isArray(current) ? current : []) : [current];
  const action = multi ? 'x-rpt-param-toggle' : 'x-rpt-param-set';
  return '<div class="xrpt-win-row" role="group">' + options.map((o) => {
    const on = cur.indexOf(o.id) >= 0;
    return '<button type="button" class="xrpt-win' + (on ? ' on' : '') + '"'
      + ' data-action="' + action + '" data-section="' + escapeHtml(sectionId) + '"'
      + ' data-key="' + escapeHtml(key) + '" data-value="' + escapeHtml(o.id) + '"'
      + (multi && max ? ' data-max="' + escapeHtml(String(max)) + '"' : '')
      + ' aria-pressed="' + (on ? 'true' : 'false') + '">'
      + escapeHtml(o.label) + '</button>';
  }).join('') + '</div>';
}

/** A checkbox list of ids to pick FROM (releases, saved questions) — the SAME
 *  toggle/mark/label markup a catalog row itself uses, one level down. */
function _paramCheckList(sectionId, key, items, current, { max = 0, empty } = {}) {
  const cur = Array.isArray(current) ? current : [];
  if (!items.length) {
    return '<p class="xrpt-cat-why">' + escapeHtml(empty || 'Nothing to choose from yet.') + '</p>';
  }
  return '<ul class="xrpt-cat-list">' + items.map((it) => {
    const on = cur.indexOf(String(it.id)) >= 0;
    return '<li class="xrpt-cat-row">'
      + '<button type="button" class="xrpt-cat-toggle" data-action="x-rpt-param-toggle"'
      + ' data-section="' + escapeHtml(sectionId) + '" data-key="' + escapeHtml(key) + '"'
      + ' data-value="' + escapeHtml(String(it.id)) + '"'
      + (max ? ' data-max="' + escapeHtml(String(max)) + '"' : '')
      + ' aria-pressed="' + (on ? 'true' : 'false') + '">'
      + '<span class="xrpt-cat-mark" aria-hidden="true">' + (on ? icon('check', { size: 12 }) : '') + '</span>'
      + '<span class="xrpt-cat-label">' + escapeHtml(it.label) + '</span>'
      + '</button></li>';
  }).join('') + '</ul>';
}

/** A free-text field — `x-rpt-param-set` reads its own `.value` on
 *  input/change (no `data-value`, matching `x-rpt-save-name`'s pattern).
 *  `data-list="1"` splits the raw text on commas into an array param; used
 *  ONLY for comparisons.recipe's posts-mode subjects, which name POST IDS —
 *  opaque numbers with no picker surface anywhere else in this build to
 *  source a list from (releases and saved questions both have one; posts, by
 *  id, do not) — a free-text field is the honest minimum rather than no
 *  control at all. */
function _paramTextInput(sectionId, key, value, { placeholder = '', numeric = false, list = false } = {}) {
  return '<input type="' + (numeric ? 'number' : 'text') + '" class="xrpt-save-input"'
    + (numeric ? ' min="1"' : '')
    + ' data-action="x-rpt-param-set" data-section="' + escapeHtml(sectionId) + '" data-key="' + escapeHtml(key) + '"'
    + (numeric ? ' data-numeric="1"' : '') + (list ? ' data-list="1"' : '')
    + ' placeholder="' + escapeHtml(placeholder) + '"'
    + ' value="' + escapeHtml(value == null ? '' : String(value)) + '" />';
}

function _paramLabel(text) {
  return '<p class="xrpt-presets-k">' + escapeHtml(text) + '</p>';
}

function renderParamsPanel(sectionId, slice, payload) {
  const params = getPickParams(slice, sectionId);

  if (sectionId === 'audience.reference') {
    return '<div class="xrpt-params">'
      + _paramLabel('Views to include (none chosen = every view)')
      + _paramChipRow(sectionId, 'toggles', AUDIENCE_TOGGLES, params.toggles, { multi: true })
      + '</div>';
  }

  if (RELEASE_PICKER_SECTIONS.indexOf(sectionId) >= 0) {
    const releases = (payload && Array.isArray(payload.releases)) ? payload.releases : [];
    const items = releases.map((r) => ({ id: r.id, label: r.title || 'Untitled release' }));
    return '<div class="xrpt-params">'
      + _paramLabel('Releases to include')
      + _paramCheckList(sectionId, 'releaseIds', items, params.releaseIds, {
        max: sectionId === 'streaming.release-detail' ? 12 : 6,
        empty: 'No release is in this artist’s catalog yet.',
      })
      + '</div>';
  }

  if (sectionId === 'content.top-posts') {
    return '<div class="xrpt-params">'
      + _paramLabel('Ranked by')
      // r4 (2026-09-25 optimize-16 w0r): the selected chip is what the engine
      // ranks by (derive.js topPostsRankedBy), default 'vsUsual' — it used to
      // fall back to 'recent' while the engine ranked against the usual.
      + _paramChipRow(sectionId, 'metric', TOP_POSTS_METRIC_OPTIONS,
        topPostsRankedBy(params, payload && payload.doc))
      + _paramLabel('How many')
      + _paramTextInput(sectionId, 'topN', params.topN, { placeholder: '10', numeric: true })
      + _paramLabel('Platforms (none chosen = every platform)')
      + _paramChipRow(sectionId, 'platform', TOP_POSTS_PLATFORM_OPTIONS, params.platform, { multi: true })
      + '</div>';
  }

  if (sectionId === 'answers.investigations') {
    const invs = (payload && payload.investigations && Array.isArray(payload.investigations.investigations))
      ? payload.investigations.investigations : [];
    const items = invs.map((q) => ({ id: q.id, label: q.name || q.question || 'Untitled question' }));
    return '<div class="xrpt-params">'
      + _paramLabel('Questions to include')
      + _paramCheckList(sectionId, 'investigationIds', items, params.investigationIds, {
        empty: 'No question has been saved for this artist yet.',
      })
      + '</div>';
  }

  if (sectionId === 'comparisons.recipe') {
    const compare = (params && params.compare && typeof params.compare === 'object') ? params.compare : {};
    const mode = compare.mode === 'releases' ? 'releases' : (compare.mode === 'posts' ? 'posts' : null);
    let body = _paramLabel('Compare')
      + _paramChipRow(sectionId, 'compare.mode', [
        { id: 'posts', label: 'Posts' }, { id: 'releases', label: 'Releases' },
      ], mode);
    if (mode === 'releases') {
      const releases = (payload && Array.isArray(payload.releases)) ? payload.releases : [];
      const items = releases.map((r) => ({ id: r.id, label: r.title || 'Untitled release' }));
      body += _paramLabel('Releases (pick 2 or more)')
        + _paramCheckList(sectionId, 'compare.subjects', items, compare.subjects, {
          max: 5, empty: 'No release is in this artist’s catalog yet.',
        })
        + _paramLabel('Aligned over')
        + _paramChipRow(sectionId, 'compare.align', COMPARE_ALIGN_OPTIONS, compare.align || '30')
        + _paramLabel('Scale')
        + _paramChipRow(sectionId, 'compare.norm', COMPARE_NORM_OPTIONS, compare.norm || 'absolute');
    } else if (mode === 'posts') {
      body += _paramLabel('Post IDs, 2 or more, comma-separated')
        + _paramTextInput(sectionId, 'compare.subjects',
          Array.isArray(compare.subjects) ? compare.subjects.join(', ') : '',
          { placeholder: 'e.g. 4821, 4907', list: true })
        + _paramLabel('Metric')
        + _paramChipRow(sectionId, 'compare.metric', COMPARE_POST_METRIC_OPTIONS, compare.metric || 'views');
    }
    return '<div class="xrpt-params">' + body + '</div>';
  }

  return '';
}

// ── 4 · The rail: actions + saved compositions ───────────────────────────────

/**
 * THE RAIL'S LEAD (§5.7): Present is the one tinted action; Share is one
 * button (the macOS share glyph) opening one menu — Export PDF, Export data
 * (Excel), Copy summary as image, Share… — with where files go written under
 * it. A refusal or failed compose has nothing to share: the controls are
 * absent rather than inert.
 */
function renderPresentPanel() {
  const body = '<div class="xrpt-present-row">'
    + '<button type="button" class="xrpt-present" data-action="present-enter"'
    + ' aria-label="Present this week full screen">'
    + icon('play', { size: 14 }) + 'Present</button>'
    + '<button type="button" class="xrpt-mini" data-action="present-rehearse">Rehearse</button>'
    + '<button type="button" class="xrpt-mini" data-action="present-print-notes">Speaker sheet</button>'
    + '</div>'
    + '<button type="button" class="xrpt-link" data-action="present-enter" data-mode="roster">Present all artists</button>';
  return panel({
    id: 'xrpt-p-present',
    title: 'Meeting mode',
    tip: 'Presents this week’s document, one idea per slide.',
    body,
    cls: 'xrpt-panel',
  });
}

function renderSharePanel(slice, payload) {
  const has = !!(payload && payload.doc);
  if (!has) {
    return panel({
      id: 'xrpt-p-share',
      title: 'Share',
      body: '<p class="xrpt-act-note">There is no document to share yet.</p>',
      cls: 'xrpt-panel',
    });
  }
  const busy = slice.exporting;
  const off = busy ? ' disabled' : '';
  const open = slice.shareOpen === true && !busy;
  const menu = open
    ? '<div class="xrpt-menu" role="menu" aria-label="Share this report" data-modal-stop>'
      + '<button type="button" class="xrpt-menu-item" role="menuitem" data-action="x-rpt-export-pdf">'
      + icon('download', { size: 14 }) + 'Export PDF</button>'
      + '<button type="button" class="xrpt-menu-item" role="menuitem" data-action="x-rpt-export-excel">'
      + icon('download', { size: 14 }) + 'Export data (Excel)</button>'
      + '<button type="button" class="xrpt-menu-item" role="menuitem" data-action="x-rpt-copy-image">'
      + icon('copy', { size: 14 }) + 'Copy summary as image</button>'
      // Share…: the macOS share sheet over the saved PDF (u28 fix round: it
      // was Web Share, hidden where navigator.share is missing).
      + '<button type="button" class="xrpt-menu-item" role="menuitem" data-action="x-rpt-share">'
      + icon('upload', { size: 14 }) + 'Share…</button>'
      + '</div>'
    : '';
  const body = '<div class="xrpt-share"' + (busy ? ' aria-busy="true"' : '') + '>'
    + '<button type="button" class="xrpt-act xrpt-share-btn" data-action="x-rpt-share-toggle"'
    + ' aria-haspopup="menu" aria-expanded="' + (open ? 'true' : 'false') + '"' + off + '>'
    + icon('upload', { size: 14 }) + (busy ? 'Exporting…' : 'Share') + '</button>'
    + menu
    + '</div>'
    + (busy
      ? '<p class="xrpt-act-note" role="status">Waiting for you to choose where to save. '
        + 'The save dialog may be behind this window.</p>'
      : '');
  return panel({
    id: 'xrpt-p-share',
    title: 'Share',
    tip: 'Files go to Documents › Fanmetrics › Reports. '
      + (isSummaryMode(slice)
        ? 'The PDF is this one page. Excel carries the sections behind it, sheet by sheet, over the same period.'
        : 'PDF and Excel carry the same sections over the same period.'),
    body,
    cls: 'xrpt-panel',
  });
}

/**
 * PINNED FROM ASK — the saved questions, and the section each becomes
 * ("Question answers"). Listed from the saved-question store (three states,
 * never merged); a question already in the document says so.
 */
function renderPinned(slice, payload) {
  const inv = payload && payload.investigations;
  if (!inv || inv.read !== true) {
    return '<p class="xrpt-act-note">Saved questions could not be read.</p>';
  }
  const rows = Array.isArray(inv.investigations) ? inv.investigations : [];
  if (!rows.length) {
    return '<p class="xrpt-act-note">Nothing pinned yet.</p>';
  }
  const inDoc = pickedIds(slice).indexOf('answers.investigations') >= 0;
  const chosen = inDoc ? (getPickParams(slice, 'answers.investigations').investigationIds || []) : [];
  return '<ul class="xrpt-pins">' + rows.slice(0, 8).map((q) => {
    const included = inDoc && (!chosen.length || chosen.indexOf(String(q.id)) >= 0);
    return '<li class="xrpt-pin">'
      + '<span class="xrpt-pin-q">' + escapeHtml(q.name || q.question || 'Untitled question') + '</span>'
      + '<span class="xrpt-pin-s">' + escapeHtml(included ? 'In this report · Question answers' : 'Becomes: Question answers') + '</span>'
      + '</li>';
  }).join('') + '</ul>';
}

function renderSaveForm(slice) {
  if (!slice.saveOpen) {
    return '<button type="button" class="xrpt-save-open" data-action="x-rpt-save-open">'
      + icon('plus', { size: 13 }) + 'Save this report…</button>';
  }
  return '<div class="xrpt-save">'
    + '<label class="xrpt-save-label" for="xrpt-save-name">Name this report</label>'
    + '<input type="text" id="xrpt-save-name" class="xrpt-save-input"'
    + ' data-action="x-rpt-save-name" autocomplete="off"'
    + ' value="' + escapeHtml(slice.saveDraft) + '" />'
    + '<div class="xrpt-save-row">'
    + '<button type="button" class="xrpt-act" data-action="x-rpt-save-confirm"'
    + (slice.busy || !slice.saveDraft.trim() ? ' disabled' : '') + '>Save</button>'
    + '<button type="button" class="xrpt-act ghost" data-action="x-rpt-save-cancel">Cancel</button>'
    + '</div>'
    + (slice.error ? '<p class="xrpt-err">' + escapeHtml(slice.error) + '</p>' : '')
    + '</div>';
}

function renderSavedList(slice, payload) {
  const saved = (payload && payload.saved) || null;
  if (!saved || saved.read !== true) {
    // No `size` is passed: the rail is a full-width section with no one-row
    // budget, so the block prints BOTH lines. (`ONE_ROW_SIZES` is exactly
    // '1x1' | '2x1' | 'row' — anything else is silently "no size", so an
    // invented token here would read as deliberate and do nothing.)
    return noData(
      'Saved reports could not be read.',
      'None are listed rather than an empty list that would read as “none saved”.',
    );
  }
  const rows = Array.isArray(saved.compositions) ? saved.compositions : [];
  if (!rows.length) {
    // The explanation of what a saved report stores lives behind the panel's
    // ⓘ (renderRail); an open save form already says the next step.
    return slice.saveOpen ? '' : '<p class="xrpt-saved-none">None saved yet.</p>';
  }
  return '<ul class="xrpt-saved">' + rows.map((r) => renderSavedRow(r, slice)).join('') + '</ul>';
}

function renderSavedRow(rec, slice) {
  if (slice.renameId === rec.id) {
    return '<li class="xrpt-saved-row is-renaming">'
      + '<label class="sr-only" for="xrpt-rename-input">New name for this report</label>'
      + '<input type="text" id="xrpt-rename-input" class="xrpt-save-input"'
      + ' data-action="x-rpt-rename-name" autocomplete="off"'
      + ' value="' + escapeHtml(slice.renameDraft) + '" />'
      + '<button type="button" class="xrpt-mini" data-action="x-rpt-rename-confirm"'
      + ' data-id="' + escapeHtml(rec.id) + '"'
      + (slice.busy || !slice.renameDraft.trim() ? ' disabled' : '') + '>Rename</button>'
      + '<button type="button" class="xrpt-mini ghost" data-action="x-rpt-rename-cancel">Cancel</button>'
      + '</li>';
  }
  const on = slice.savedId === rec.id;
  const count = rec.sections.length;
  // THE PERIOD IS PART OF A SAVED REPORT'S IDENTITY. Two reports with the same
  // sections over 30 and 365 days are different documents, and a list that
  // showed only the section count would make them indistinguishable. An absent
  // span reads "all captures" because that is what such a report composes under
  // — not because the period is unknown.
  const period = (rec.window && Number.isInteger(rec.window.days) && rec.window.days > 0)
    ? windowLabel(rec.window.days) || (rec.window.days + ' days')
    : 'all captures';
  return '<li class="xrpt-saved-row' + (on ? ' on' : '') + '">'
    + '<button type="button" class="xrpt-saved-open" data-action="x-rpt-open"'
    + ' data-id="' + escapeHtml(rec.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '">'
    + '<span class="xrpt-saved-name">' + escapeHtml(rec.name) + '</span>'
    + '<span class="xrpt-saved-meta">'
    + escapeHtml(String(count) + (count === 1 ? ' section' : ' sections'))
    + ' · ' + escapeHtml(period)
    + ' · ' + escapeHtml(relativeLabel(rec.updatedAt || rec.createdAt, 'not dated'))
    + '</span>'
    + (rec.scopeLine
      ? '<span class="xrpt-saved-scope">' + escapeHtml(rec.scopeLine) + '</span>' : '')
    + '</button>'
    + '<button type="button" class="xrpt-mini" data-action="x-rpt-rename-open"'
    + ' data-id="' + escapeHtml(rec.id) + '" data-name="' + escapeHtml(rec.name) + '"'
    + ' aria-label="Rename ' + escapeHtml(rec.name) + '">Rename</button>'
    + '<button type="button" class="xrpt-mini" data-action="x-rpt-delete"'
    + ' data-id="' + escapeHtml(rec.id) + '"'
    + ' aria-label="Delete ' + escapeHtml(rec.name) + '">Delete</button>'
    + '</li>';
}

/**
 * Recent exports — the workbench's own list, RELOCATED rather than dropped.
 *
 * §2.5b retires the legacy export SURFACE on the stated condition that no
 * capability is lost. The workbench's ledger list was the only human door onto
 * a past artifact, so it lands here beside the actions that create new ones.
 */
function renderRecentExports(payload) {
  const recent = (payload && payload.recent) || null;
  if (!recent || recent.read !== true) {
    return '<p class="xrpt-act-note">Past exports could not be read.</p>';
  }
  const rows = Array.isArray(recent.exports) ? recent.exports : [];
  if (!rows.length) {
    return '<p class="xrpt-act-note">Nothing has been exported for this artist yet.</p>';
  }
  // w2b2 (u28, §5.7): kind · period · artist, existence-checked, and every
  // file in a temporary folder flagged (it can vanish without warning).
  const shown = rows.slice(0, 8);
  const gone = shown.filter((e) => exportFlags(e).missing).length;
  const list = '<ul class="xrpt-recent">' + shown.map((e) => {
    const flags = exportFlags(e);
    const what = [e.format === 'excel' ? 'Excel' : (e.format ? String(e.format).toUpperCase() : ''), e.kind === 'report' ? 'report' : e.kind]
      .filter(Boolean).join(' ');
    // A missing file is dimmed, not struck through and not annotated per row:
    // the group says it once (below).
    const note = !flags.missing && flags.temporary ? 'In a temporary folder · may be deleted' : '';
    const open = !flags.missing
      ? '<button type="button" class="xrpt-recent-open" data-action="x-rpt-open-recent" data-id="' + escapeHtml(e.id) + '">'
      : '<div class="xrpt-recent-open is-missing" aria-disabled="true">';
    const close = !flags.missing ? '</button>' : '</div>';
    return '<li class="xrpt-recent-row' + (flags.missing ? ' is-missing' : '') + '">'
      + open
      + '<span class="xrpt-recent-what">' + escapeHtml(what || 'Export')
      + (e.rangeLabel ? ' · ' + escapeHtml(e.rangeLabel) : '') + '</span>'
      + '<span class="xrpt-recent-when">' + escapeHtml(relativeLabel(e.createdAt, 'not dated')) + '</span>'
      + (note ? '<span class="xrpt-recent-flag">' + escapeHtml(note) + '</span>' : '')
      + close + '</li>';
  }).join('') + '</ul>';
  return list + (gone
    ? '<p class="xrpt-act-note">' + escapeHtml(gone === shown.length
      ? 'These files are no longer there.'
      : (gone === 1 ? '1 file is no longer there.' : gone + ' files are no longer there.')) + '</p>'
    : '');
}

function renderRail(slice, payload) {
  return '<aside class="xrail xrpt-rail" data-scroll-preserve="explore-report-rail"'
    + ' aria-label="Report actions">'
    + renderPresentPanel()
    + renderSharePanel(slice, payload)
    + panel({
      id: 'xrpt-p-pinned',
      title: 'Pinned from Ask',
      tip: 'A question saved in Ask becomes a “Question answers” section in this report.',
      body: renderPinned(slice, payload),
      cls: 'xrpt-panel',
    })
    + panel({
      id: 'xrpt-p-sections',
      title: 'Sections',
      body: '<button type="button" class="xrpt-act" data-action="x-rpt-edit-open"'
        + ' aria-expanded="' + (slice.catalogOpen ? 'true' : 'false') + '">'
        + icon('list', { size: 14 }) + 'Edit sections</button>',
      cls: 'xrpt-panel',
    })
    + panel({
      id: 'xrpt-p-saved',
      title: 'Saved reports',
      tip: 'A saved report stores what it contains, never its numbers — every figure is measured again each time you open it.',
      body: renderSaveForm(slice) + renderSavedList(slice, payload),
      cls: 'xrpt-panel',
    })
    + panel({
      id: 'xrpt-p-recent',
      title: 'Recent exports',
      body: renderRecentExports(payload),
      cls: 'xrpt-panel',
    })
    + '</aside>';
}

// ── Root ─────────────────────────────────────────────────────────────────────

export function renderReportSegment(vm, ctx) {
  const slice = _slice(ctx);
  const raw = _payload(ctx);
  // 1.6 B7: pinned Ask answers print in the document ("Pinned to this
  // week's report") — the same augmented doc the PDF export prints.
  const pins = answerPinsFor(ctx && ctx.activeArtistId);
  const payload = raw && raw.doc && !isSummaryMode(slice)
    ? { ...raw, doc: withPinnedAnswers(raw.doc, pins) }
    : raw;
  // The preview's measured sheets (sheet-pack.js), once per composition.
  // Normally ensureReportPayload measured them before this paint; if not (a
  // pin changed since), the pages stand alone until the plan lands.
  const planKey = payload && payload.doc && !isSummaryMode(slice)
    ? sheetPlanKey(raw.key, { pins, orgName: raw.orgName || '', preset: slice.preset })
    : null;
  const sheets = cachedSheetPlan(planKey);
  if (planKey && !sheets) {
    measurePreviewPlan(planKey, payload.doc, { orgName: raw.orgName || '', preset: slice.preset })
      .then((plan) => { if (plan && ctx && typeof ctx._render === 'function' && ctx.exploreSeg === 'report') ctx._render(); })
      .catch(() => {});
  }
  // paginate() is document.js's real layout model, consumed here rather than
  // re-derived, so the count on the selected template matches the output. A
  // payload with no doc (not composed yet, refused, error) counts as 0 pages,
  // and 0 prints no count at all.
  const pageCount = (payload && payload.doc)
    ? (isSummaryMode(slice) ? 1 : (sheets && sheets.sheets ? sheets.sheets.length : paginate(payload.doc).length))
    : 0;
  return '<div class="xrpt-wrap">'
    + '<div class="xpage">'
    + '<div class="xrpt-main">'
    // design-17: the template pills and the period menu are one control panel,
    // not loose controls on the background.
    + '<section class="pa-panel xrpt-controls" aria-label="Report setup">' + renderPresetRow(slice, pageCount) + '</section>'
    // 2026-09-24 optimize-16 Scroll K: the document flows into `main.content`
    // (the one plane), so the canvas carries no scroll key of its own; the
    // sticky rail below is the one inner scroller and keeps its key.
    // w2b2 (u28): the canvas is a size container — at 2000px and wider the
    // preview lays the sheets out as a two-page spread (22-explore-rpt.css).
    + '<div class="xcanvas xrpt-canvas">'
    + '<div class="xcanvas-inner">' + renderDocumentPane(slice, payload, sheets) + '</div>'
    + '</div>'
    + '</div>'
    + renderRail(slice, payload)
    + '</div>'
    + '</div>';
}

registerSegmentBody('report', renderReportSegment);

// S9 final-QA P1-1 — THE CATALOG IS AN OVERLAY, NOT PART OF THE BODY.
//
// It used to be concatenated onto the end of `renderReportSegment` above. That
// put it inside `.route-workbench__content` — `position:relative; z-index:1`
// (96-glass.css), a STACKING CONTEXT — so its `z-index: 60` did not tie the
// topbar as the number suggested; it was capped at rung 1 in the root context
// and painted UNDER the chrome entirely. The ✕ was not clickable, and since
// this panel also had no scrim and no Escape, "Edit sections" opened a surface
// with no reachable exit at all.
//
// Registered here, app.js mounts it at `#app` root inside `.route-overlays`
// (00-base.css, z 230 — above `header.tb`'s 60), and it declares no z-index of
// its own. The layer owns the rung; see core/screens.js's `overlays` contract.
export function renderReportOverlay(vm, ctx) {
  return renderCatalogPanel(_slice(ctx), _payload(ctx));
}

registerSegmentOverlay('report', renderReportOverlay);
