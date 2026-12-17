// screens/explore/report/derive.js — S9 · U10, the Report composer's PURE
// derivations: the preset vocabulary, the composer state slice, the compose
// request builder, and THE PAGINATOR.
//
// No `window.api`, no HTML, no DOM, no wall clock. Everything here is a pure
// function of the composer slice and the composed document, so the layout law
// below is testable without a browser and without a database.

import { ROWS_PER_PAGE, SERIES_CLASSES, CHART_GRID_AFTER } from './blocks.js';

// ═══════════════════════════════════════════════════════════════════════════
// THE COMPOSED-NEVER-RAGGED LAW AT THE RENDERER (§2.5b).
//
// The DATA half of the law lives in electron/v2/report/compose.js: a
// composition with nothing printable REFUSES in owner language rather than
// wrapping a cover and a colophon around nothing, and every document comes back
// in canonical arc order with its colophon last. This file owns the LAYOUT
// half — "the paginator packs them without orphans" — and it enforces it
// STRUCTURALLY rather than by measurement, because a renderer that measured
// would give a different answer on a different display and the law would hold
// only sometimes.
//
// THE SLOT MODEL. A page is TWO half-slots. A section declares its unit and
// takes slots accordingly:
//
//   'full'  → both slots of a page it starts. Always page-top.
//   'half'  → one slot; two halves share a page, in reading order.
//
// Four invariants fall out of the model rather than being checked afterwards,
// which is why they cannot be violated by a section combination:
//
//   1 · NO PAGE EXCEEDS TWO SLOTS. Pagination cannot overflow a page.
//   2 · A SECTION IS NEVER SPLIT ACROSS PAGES, and therefore neither is any
//       block inside it. §2.5b's "a chart NEVER separates from its caption +
//       provenance line" is already guaranteed one level lower — the engine
//       ships caption and provenance as FIELDS of the block, not siblings — and
//       this keeps the block whole on one page as well.
//   3 · A SECTION OPENER IS NEVER IN A PAGE'S LAST FIFTH. An opener only ever
//       begins a slot, and the latest slot on a page begins at its half — the
//       midpoint, not the last fifth.
//   4 · A HALF NEVER SITS ALONE ON A PAGE BOTTOM. Slot 1 is only ever filled
//       after slot 0, so a lone half is a page TOP with the page's rest empty —
//       which is a deliberate, composed page, not an orphan.
//
// The cover and the at-a-glance page are pages of their own by construction and
// never share slots with a section — a document's first impression is never
// half a section.
//
// ─────────────────────────────────────────────────────────────────────────────
// S9 FOLLOW-UP (the final-QA fixer's flagged residual): THE SLOT MODEL KNEW
// PAGES, NOT HEIGHT. Four invariants above hold `unit` accountable for a
// section's SHARE of a page, but nothing ever asked whether a `full` section's
// BLOCKS actually fit the one page `unit:'full'` grants it. Three fixtures
// proved they don't: two `multi-line-chart` blocks (12 drawn panels) on Totals
// & trends, a capped table + bars + 12 quotes on Audience, and an
// every-section-scales colophon appendix — each measured taller than one sheet
// while the paginator, reasoning only in slots, called it one page.
//
// THE FIX EXTENDS THE MODEL, NOT THE MEASUREMENT. A section may now SPAN
// MULTIPLE SHEETS, broken at BLOCK granularity — a block itself never splits
// (it stays the one atomic claim it always was) — and the weight that decides
// where a break falls is derived the same way `blocks.js`'s `ROWS_PER_PAGE`
// was: mm math against the page geometry, never a live DOM measurement (a
// renderer that measured would answer differently on a different display, and
// the law would hold only sometimes).
//
// THE ROW CURRENCY. `blocks.js`'s own derivation is reused rather than
// re-invented: 297mm sheet less 36mm margin is a 261mm column, and a body row
// there is ~7.4mm (`MM_PER_ROW` below — the same rung `ROWS_PER_PAGE=24`
// divides that 261mm column by, after the ~70mm a section opener and a table
// head spend). Every block kind gets a weight in that same currency:
//   * a chart PANEL (label + 34mm svg + scale line + spacing) is ~46mm ≈ 6 rows
//     (`CHART_PANEL_ROWS`) — `multi-line-chart` draws up to `SERIES_CLASSES`
//     panels, so its weight is exactly the panels it will actually draw;
//   * a table/bar/list ROW sits at the same ~7.4mm rung `ROWS_PER_PAGE` already
//     budgets a table by (`ROW_WEIGHT` = 1), counted from the SAME field the
//     block's own renderer reads — never a separate guess at row count;
//   * a quote (`comment-list`, capped at 12 same as the renderer) is ~15mm ≈ 2
//     rows (`QUOTE_ROWS`);
//   * every block pays a fixed chrome cost (`BLOCK_CHROME_ROWS`) for its title,
//     caption and provenance line — the ~20mm `.rpt-block` spends before its
//     body starts.
//
// THREE BUDGETS, ONE CURRENCY. A FULL page's first placement gets
// `FULL_PAGE_BUDGET` rows — literally `blocks.js`'s `ROWS_PER_PAGE`, reused
// rather than re-derived, since it is the same "one opener, one page" mm math.
// A HALF page's placement gets `HALF_PAGE_BUDGET` — two openers now share the
// 261mm column instead of one, so the row rung is halved after doubling the
// opener cost. A CONTINUATION sheet — a page devoted to nothing but the
// remainder of one section — reuses `FULL_PAGE_BUDGET` too: its own header is
// SMALLER than a full opener (mono eyebrow + "continued", no headline, no
// figure — the decision this file records because the design system's §2.5b
// is silent on what a continued section's header says), so this is a
// deliberately conservative reuse that errs toward one extra sheet rather than
// a sheet that overflows.
//
// THE ATOMIC EXCEPTION IS STRUCTURAL, NOT A SPECIAL CASE BOLTED ON AFTER. A
// block whose own weight exceeds an entire page's budget (a 6-series chart
// panel block can, on its own, run past `FULL_PAGE_BUDGET`) still gets printed
// — splitting it is the one thing §2.5b forbids — so the packer always places
// AT LEAST the first block of a placement regardless of budget, and a placement
// holding exactly one oversized block is legal, never a fault. Two or more
// blocks summing past budget is the fault the law still catches.
//
// THE LAW, RESTATED: no sheet exceeds its slot budget (unchanged — two halves
// or one full); no sheet exceeds its ROW budget either, except a placement of
// exactly one block too big to share a sheet with anything; continuation
// sheets are legal and always sit alone (their `slotsFor` reports a full two
// slots, same as any other section that cannot share); and a section's opener
// is never orphaned — the packer always seats the FIRST block of a section
// beside its own opener, on the section's own first sheet, so an opener is
// never left alone with nothing beneath it while its content waits on the next
// page.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * THE PRESETS (§2.5). Editable starting points, not modes: picking one sets
 * the pick list, and the moment the reader edits it the composition stops
 * claiming a preset name (see `applyPreset` / the `preset: ''` write in
 * actions.js) — a document that says "Monthly artist report" after three
 * sections were removed is a label that has stopped being true.
 *
 * The colophon is in NO preset list. It is mandatory and the engine appends it
 * whether or not it was picked; listing it here would imply it is a choice.
 */
// 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7): THE FIVE SEGMENTS.
// Mirrors electron/v2/report/presets.js REPORT_PRESETS (ids, labels, periods
// and section lists) — tests/opt-w2-u28-report.test.js fails if they drift.
// Weekly is the default AND the Present deck's document. Ids are kept
// (`monthly`/`quarterly` are saved in compositions; `release` is opened by
// components/release-window.js 'rw-recap' through applyPreset). A preset
// carries its period (`windowDays`, null = keep the reader's); the Period
// menu overrides it. `answers` and `summary` stay registered for saved
// compositions but are not picker segments: "One-page summary" is a Weekly
// toggle and "Answers only" a section toggle.
export const PRESETS = Object.freeze([
  Object.freeze({
    id: 'weekly',
    label: 'Weekly',
    blurb: 'What moved this week, streaming, the posts that beat their usual, the audience, what is coming up, and what was captured.',
    windowDays: 7,
    sections: Object.freeze([
      'period.what-changed',
      'period.coming-up',
      'streaming.totals-trends',
      'streaming.catalog-momentum',
      'content.top-posts',
      'audience.reference',
      'data.coverage',
    ]),
  }),
  Object.freeze({
    id: 'monthly',
    label: 'Last 30 days',
    blurb: 'Thirty days: the period story, the catalog, the posts and the audience.',
    windowDays: 30,
    sections: Object.freeze([
      'period.what-changed',
      'streaming.totals-trends',
      'streaming.catalog-momentum',
      'content.top-posts',
      'audience.reference',
      'data.coverage',
    ]),
  }),
  Object.freeze({
    id: 'quarterly',
    label: 'Last 90 days',
    blurb: 'Ninety days: the period story, the catalog, posts, audience and pitching.',
    windowDays: 90,
    sections: Object.freeze([
      'period.what-changed',
      'streaming.totals-trends',
      'streaming.catalog-momentum',
      'content.top-posts',
      'pitching.results-spend',
      'audience.reference',
      'data.coverage',
    ]),
  }),
  Object.freeze({
    id: 'release',
    label: 'Release recap',
    blurb: 'One release, service by service, with where it is played.',
    windowDays: null,
    sections: Object.freeze([
      'period.what-changed',
      'streaming.catalog-momentum',
      'streaming.release-detail',
      'streaming.milestones',
      'content.top-posts',
    ]),
  }),
  Object.freeze({
    id: 'pitching',
    label: 'Pitching recap',
    blurb: 'What was pitched, what came back, and what it cost.',
    windowDays: 90,
    sections: Object.freeze([
      'pitching.results-spend',
      'streaming.catalog-momentum',
      'data.what-backs-totals',
    ]),
  }),
  Object.freeze({
    id: 'answers',
    label: 'Answers only',
    blurb: 'Saved questions, re-run against today’s captures.',
    windowDays: null,
    sections: Object.freeze(['answers.investigations']),
  }),
  // optimize-16 U12: the ONE-PAGE SUMMARY. The four sections the page distils
  // (summary.js `buildSummaryModel` reads only these). While this preset is
  // the live one the document pane draws ONE sheet instead of the paginated
  // document, and Export PDF sends that sheet; the moment the reader edits
  // the section list the preset name clears (same rule as every preset) and
  // the full document returns. w2b2: reached from the Weekly toggle.
  Object.freeze({
    id: 'summary',
    label: 'One-page summary',
    blurb: 'One page for teammates: headline figures, one chart, the top moves.',
    windowDays: 7,
    sections: Object.freeze([
      'streaming.totals-trends',
      'streaming.catalog-momentum',
      'pitching.results-spend',
      'data.coverage',
    ]),
  }),
]);

/** The picker's five segments, in order (§5.7). */
export const PICKER_PRESET_IDS = Object.freeze(['weekly', 'monthly', 'quarterly', 'release', 'pitching']);

/** The preset id that switches the document pane to the one-page summary. */
export const SUMMARY_PRESET_ID = 'summary';

export const DEFAULT_PRESET = 'weekly';

/**
 * THE REPORT PERIOD (S9 follow-up, owner defect: "the report has no time
 * frame"). A first-class composer control, not an inherited default.
 *
 * WHAT WAS WRONG. `composition.window` ran all the way to the store's
 * `window_json` column and NOTHING ever put a span in it, so the cover printed
 * "all captures" while each section quietly applied whatever default its own
 * read model carried — Totals & trends defaults to ninety days. The document's
 * cover and the document's contents were describing different periods.
 *
 * THE VOCABULARY IS EXPLORE'S OWN (families.js:81 — 30/90/180/365), plus "all
 * captures" as an EXPLICIT, NAMED choice rather than the silent fallback it
 * used to be. `days: 0` is that choice. One period vocabulary across the
 * product, not a second one invented for this segment.
 *
 * WHAT THE SPAN MEANS IS THE ENGINE'S TO SAY, NOT THIS FILE'S. The composer
 * sends a number of days; each section's serializer either applies it in its
 * own read model's idiom or DECLARES in its honesty payload that it cannot
 * (electron/v2/report/honesty.js's `windowLimit`). No start/end pair is
 * fabricated here — the read models that window are already anchored on facts
 * they know better than the renderer does.
 */
export const WINDOW_OPTIONS = Object.freeze([
  // w2b2 (u28): the Weekly preset's own span, so the Period menu can show it.
  Object.freeze({ days: 7, label: '7 days' }),
  Object.freeze({ days: 30, label: '30 days' }),
  Object.freeze({ days: 90, label: '90 days' }),
  Object.freeze({ days: 180, label: '180 days' }),
  Object.freeze({ days: 365, label: '12 months' }),
  Object.freeze({ days: 0, label: 'All captures' }),
]);

/** The span a fresh composition opens on: the Weekly preset's 7 days
 *  (w2b2 u28 — Weekly is the default preset, §5.7). A slice repaired from an
 *  older shape keeps its own span. */
export const DEFAULT_WINDOW_DAYS = 7;

/** windowLabel(days) → the chip label for a span, or '' for an unknown one. */
export function windowLabel(days) {
  const opt = WINDOW_OPTIONS.find((o) => o.days === days);
  return opt ? opt.label : '';
}

/** presetById(id) → the preset, or null. */
export function presetById(id) {
  return PRESETS.find((p) => p.id === id) || null;
}

/** The empty composer slice, seeded on the preset the segment opens on. */
export function defaultReportState() {
  const preset = presetById(DEFAULT_PRESET);
  return {
    preset: DEFAULT_PRESET,
    picks: (preset ? preset.sections : []).map((id) => ({ sectionId: id, params: {} })),
    // The period lives in the SLICE, not beside it, because it is part of the
    // composition: it is saved with the recipe, restored with it, and it is one
    // of the three things `compositionKey` re-composes on.
    windowDays: DEFAULT_WINDOW_DAYS,
    catalogOpen: false,
    addAfter: null,
    savedId: null,
    saveOpen: false,
    saveDraft: '',
    busy: false,
    error: null,
    renameId: null,
    renameDraft: '',
    exporting: false,
    // w2b2 (u28): the Share menu (one button, one menu).
    shareOpen: false,
  };
}

/**
 * ensureReportState(slice) → a COMPLETE slice, repaired in place-free fashion.
 *
 * Read-repair-write, so a slice persisted by an older shape self-repairs rather
 * than throwing, and so no verb can leave a half-shape behind.
 */
export function ensureReportState(slice) {
  const d = defaultReportState();
  if (!slice || typeof slice !== 'object') return d;
  const picks = Array.isArray(slice.picks)
    ? slice.picks.map(normalizePick).filter((p) => p.sectionId)
    : d.picks;
  return {
    preset: typeof slice.preset === 'string' ? slice.preset : '',
    picks,
    // A slice written before the period control existed has no `windowDays`
    // and repairs to the default rather than to 0: a composition that never
    // chose "all captures" must not silently acquire it.
    windowDays: normalizeWindowDays(slice.windowDays, d.windowDays),
    catalogOpen: slice.catalogOpen === true,
    addAfter: typeof slice.addAfter === 'string' ? slice.addAfter : null,
    savedId: slice.savedId == null ? null : String(slice.savedId),
    saveOpen: slice.saveOpen === true,
    saveDraft: typeof slice.saveDraft === 'string' ? slice.saveDraft : '',
    busy: slice.busy === true,
    error: slice.error == null ? null : String(slice.error),
    renameId: slice.renameId == null ? null : String(slice.renameId),
    renameDraft: typeof slice.renameDraft === 'string' ? slice.renameDraft : '',
    exporting: slice.exporting === true,
    shareOpen: slice.shareOpen === true,
  };
}

/**
 * normalizeWindowDays(value, fallback) → one of `WINDOW_OPTIONS`' spans.
 *
 * An UNRECOGNISED span falls back rather than being carried: the chips are the
 * only way to set this, so a value that is not one of them came from a
 * composition saved by a different build, and silently honouring an unknown
 * number would print a period no chip is lit for. `0` IS recognised — it is
 * "all captures", a real choice.
 */
export function normalizeWindowDays(value, fallback = DEFAULT_WINDOW_DAYS) {
  const n = Number(value);
  if (!Number.isInteger(n)) return fallback;
  return WINDOW_OPTIONS.some((o) => o.days === n) ? n : fallback;
}

/** normalizePick(pick) → { sectionId, params }. Accepts a bare id string. */
export function normalizePick(pick) {
  if (typeof pick === 'string') return { sectionId: pick, params: {} };
  const p = pick && typeof pick === 'object' ? pick : {};
  return {
    sectionId: typeof p.sectionId === 'string' ? p.sectionId : '',
    params: (p.params && typeof p.params === 'object' && !Array.isArray(p.params))
      ? { ...p.params } : {},
  };
}

/** pickedIds(slice) → the section ids in the current composition, in pick order. */
export function pickedIds(slice) {
  return ensureReportState(slice).picks.map((p) => p.sectionId);
}

/** isPicked(slice, sectionId) → boolean. */
export function isPicked(slice, sectionId) {
  return pickedIds(slice).indexOf(sectionId) >= 0;
}

/**
 * togglePick(slice, sectionId) → a NEW pick list.
 *
 * Immutable-style throughout: never a `push`/`splice` on the caller's array.
 * PICK ORDER IS NOT PRINT ORDER — the engine reorders to the canonical arc — so
 * appending is not a layout decision, it is only what the "Edit sections"
 * checklist needs to remember.
 */
export function togglePick(slice, sectionId) {
  const cur = ensureReportState(slice).picks;
  const at = cur.findIndex((p) => p.sectionId === sectionId);
  if (at >= 0) return cur.filter((_, i) => i !== at);
  return [...cur, { sectionId, params: {} }];
}

/** removePick(slice, sectionId) → a NEW pick list without that section. */
export function removePick(slice, sectionId) {
  return ensureReportState(slice).picks.filter((p) => p.sectionId !== sectionId);
}

/** presetWindowDays(id) → the preset's own period, or null when it keeps the reader's. */
export function presetWindowDays(id) {
  const p = presetById(id);
  return p && Number.isInteger(p.windowDays) && p.windowDays > 0 ? p.windowDays : null;
}

/** applyPreset(id) → the pick list a preset seeds, or null for an unknown id. */
export function applyPreset(id) {
  const preset = presetById(id);
  if (!preset) return null;
  return preset.sections.map((sectionId) => ({ sectionId, params: {} }));
}

// ═══════════════════════════════════════════════════════════════════════════
// COMPOSER PARAMS — S9 report R3 item 5.
//
// Every param vocabulary here mirrors a value a SERIALIZER ACTUALLY READS
// (electron/v2/report/sections/*.js), verified against that file rather than
// guessed — "controls only for params serializers actually read" (the unit's
// own house rule). Nothing here invents a new recipe field; it exposes ones
// that already existed with no composer UI in front of them (`releaseIds` on
// the two multiPick streaming sections and on comparisons.recipe's release
// mode; `investigationIds` on answers.investigations; `toggles` on
// audience.reference; `metric`/`topN`/`platform` on content.top-posts,
// added by this same unit's item 4; `compare.*` on comparisons.recipe, batch
// 2's own contract).
//
// PICK ORDER MATTERS FOR NONE OF THIS. A param lives on ONE pick (keyed by
// sectionId), so two different sections can never share or clobber a
// parameter object — `withPickParams` below always finds the pick by its own
// sectionId and touches nothing else.

/** AUDIENCE_TOGGLES — audience.js's own TOGGLES vocabulary, owner-labelled. */
export const AUDIENCE_TOGGLES = Object.freeze([
  Object.freeze({ id: 'orientation', label: 'Orientation' }),
  Object.freeze({ id: 'growth', label: 'Growth' }),
  Object.freeze({ id: 'who', label: 'Who' }),
  Object.freeze({ id: 'where', label: 'Where' }),
  Object.freeze({ id: 'say', label: 'What they say' }),
]);

/** content.js's TOP_POSTS_METRICS, owner-labelled — the read model's own sort keys.
 *  2026-09-25 optimize-16 w0r (r4-report): 'vsUsual' (each post against its own
 *  account's usual views, electron/v2/report/outlier-rule.js) is listed first
 *  and is the default, matching the engine's TOP_POSTS_DEFAULT_METRIC. Before,
 *  the chip row had no such option and showed "Most recent" as selected while
 *  the engine ranked against the usual, and a reader who picked another sort
 *  could never get the vs-usual ranking back. */
export const TOP_POSTS_METRIC_OPTIONS = Object.freeze([
  Object.freeze({ id: 'vsUsual', label: 'Vs usual' }),
  Object.freeze({ id: 'recent', label: 'Most recent' }),
  Object.freeze({ id: 'oldest', label: 'Oldest' }),
  Object.freeze({ id: 'mostLikes', label: 'Most liked' }),
  Object.freeze({ id: 'mostViews', label: 'Most viewed' }),
  Object.freeze({ id: 'topEngagement', label: 'Top engagement' }),
]);

/** The engine's default ranking (content.js TOP_POSTS_DEFAULT_METRIC). */
export const TOP_POSTS_DEFAULT_METRIC = 'vsUsual';

/**
 * topPostsRankedBy(params, doc) → the metric id the "Ranked by" chip shows as
 * selected: WHAT THE ENGINE RANKS BY, never a renderer guess.
 *   1. the reader's own choice, when it is one the engine accepts (the engine
 *      ranks by exactly that on the next compose);
 *   2. otherwise the metric the composed document reports it used
 *      (`sections[].params.metric` on content.top-posts, set by the engine);
 *   3. otherwise the engine's default, 'vsUsual'.
 */
export function topPostsRankedBy(params, doc) {
  const known = (id) => TOP_POSTS_METRIC_OPTIONS.some((o) => o.id === id);
  const chosen = params && typeof params === 'object' ? params.metric : null;
  if (known(chosen)) return chosen;
  const sections = doc && Array.isArray(doc.sections) ? doc.sections : [];
  const sec = sections.find((x) => x && x.sectionId === 'content.top-posts');
  const used = sec && sec.params && typeof sec.params === 'object' ? sec.params.metric : null;
  if (known(used)) return used;
  return TOP_POSTS_DEFAULT_METRIC;
}

/** content.js's own social-platform label dict — the platform filter's choices. */
export const TOP_POSTS_PLATFORM_OPTIONS = Object.freeze([
  Object.freeze({ id: 'instagram', label: 'Instagram' }),
  Object.freeze({ id: 'tiktok', label: 'TikTok' }),
  Object.freeze({ id: 'facebook', label: 'Facebook' }),
  Object.freeze({ id: 'twitter', label: 'Twitter' }),
  Object.freeze({ id: 'youtube', label: 'YouTube' }),
  Object.freeze({ id: 'soundcloud', label: 'SoundCloud' }),
  Object.freeze({ id: 'bluesky', label: 'Bluesky' }),
  Object.freeze({ id: 'twitch', label: 'Twitch' }),
]);

/** compare.js's POST_METRIC_KEYS / RELEASE_ALIGN_KEYS, owner-labelled. */
export const COMPARE_POST_METRIC_OPTIONS = Object.freeze([
  Object.freeze({ id: 'views', label: 'Views' }),
  Object.freeze({ id: 'likes', label: 'Likes' }),
  Object.freeze({ id: 'comments', label: 'Comments' }),
  Object.freeze({ id: 'engagementRate', label: 'Engagement rate' }),
]);
export const COMPARE_ALIGN_OPTIONS = Object.freeze([
  Object.freeze({ id: '30', label: 'First 30 days' }),
  Object.freeze({ id: '90', label: 'First 90 days' }),
  Object.freeze({ id: 'calendar', label: 'Calendar window' }),
]);
export const COMPARE_NORM_OPTIONS = Object.freeze([
  Object.freeze({ id: 'absolute', label: 'Absolute' }),
  Object.freeze({ id: 'indexed', label: 'Indexed to 100' }),
]);

/** The multiPick sections whose params carry `releaseIds` — the release picker
 *  applies to both (streaming.js's own `ctx.params.releaseIds` reader). */
export const RELEASE_PICKER_SECTIONS = Object.freeze(['streaming.release-detail', 'streaming.release-source-mix']);

/**
 * getPickParams(slice, sectionId) → that pick's own params object, or {} when
 * the section is not picked. Never the live object — a caller edits a copy.
 */
export function getPickParams(slice, sectionId) {
  const pick = ensureReportState(slice).picks.find((p) => p.sectionId === sectionId);
  return pick ? { ...pick.params } : {};
}

/**
 * withPickParams(slice, sectionId, updater) → a NEW pick list where ONE pick's
 * params have been replaced by `updater(currentParams)`'s return value. A
 * section that is not currently picked is left untouched — there is no pick
 * to attach params to, and this never creates one (picking a section is
 * `togglePick`'s job, not this one's).
 */
export function withPickParams(slice, sectionId, updater) {
  const picks = ensureReportState(slice).picks;
  return picks.map((p) => (p.sectionId === sectionId
    ? { sectionId, params: updater({ ...p.params }) || {} }
    : p));
}

/** _pathGet(obj, path) / _pathSet(obj, path, value) — a minimal dot-path pair
 *  for `comparisons.recipe`'s nested `params.compare.*` (compare.js's own
 *  `ctx.params.compare` contract). Never more than one level deep in
 *  practice, so this stays deliberately small rather than a general-purpose
 *  path library. */
function _pathGet(obj, path) {
  return String(path).split('.').reduce((acc, k) => (acc && typeof acc === 'object' ? acc[k] : undefined), obj);
}
function _pathSet(obj, path, value) {
  const keys = String(path).split('.');
  const root = { ...obj };
  let cur = root;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const k = keys[i];
    cur[k] = (cur[k] && typeof cur[k] === 'object' && !Array.isArray(cur[k])) ? { ...cur[k] } : {};
    cur = cur[k];
  }
  cur[keys[keys.length - 1]] = value;
  return root;
}

/**
 * setParam(slice, sectionId, path, value) → a NEW pick list with a SCALAR
 * param set (a chip/select verb: metric, topN, compare.mode, compare.align…).
 */
export function setParam(slice, sectionId, path, value) {
  return withPickParams(slice, sectionId, (params) => _pathSet(params, path, value));
}

/**
 * toggleArrayParam(slice, sectionId, path, value, { max } = {}) → a NEW pick
 * list with ONE value added to (or removed from) the array param at `path` —
 * `toggles`, `releaseIds`, `investigationIds`, `platform`, `compare.subjects`.
 * `max`, when given, caps how many values the array is allowed to carry; a
 * toggle-on past the cap is a no-op rather than a silent truncation the
 * reader never asked for — the serializer's own cap (e.g.
 * `RECIPE_MAX_SUBJECTS`) still applies at compose time regardless, this is
 * only about not growing the CONTROL past a size nothing will use.
 */
export function toggleArrayParam(slice, sectionId, path, value, { max = 0 } = {}) {
  return withPickParams(slice, sectionId, (params) => {
    const cur = _pathGet(params, path);
    const list = Array.isArray(cur) ? cur.slice() : [];
    const at = list.indexOf(value);
    if (at >= 0) { list.splice(at, 1); return _pathSet(params, path, list); }
    if (max > 0 && list.length >= max) return params;
    list.push(value);
    return _pathSet(params, path, list);
  });
}

/**
 * composeRequest(slice, { personaId, window, name }) → the `compose()` argument.
 *
 * Always the EXPLICIT form (`{ sections, … }`), never `{ compositionId }`, even
 * when a saved composition is loaded: the reader may have edited it since, and
 * composing the stored recipe instead of what is on screen would print a
 * document that does not match the preview it was exported from.
 */
export function composeRequest(slice, { personaId = null, name = '' } = {}) {
  const s = ensureReportState(slice);
  return {
    sections: s.picks.map((p) => ({ sectionId: p.sectionId, params: p.params })),
    personaId: personaId || null,
    // THE PERIOD COMES FROM THE SLICE, NOT FROM A CALLER-SUPPLIED WINDOW. It
    // used to be a parameter nobody ever passed, which is exactly how a report
    // ended up with no time frame at all. `days: 0` ("all captures") is sent as
    // an empty window: the engine reads an absent span as all captures, and
    // persisting a 0 would be a second way to say the same thing.
    window: s.windowDays > 0 ? { days: s.windowDays } : {},
    name: name || '',
    preset: s.preset || '',
  };
}

/**
 * compositionKey(slice, personaId, win) → a stable fingerprint of everything
 * `compose()` reads.
 *
 * The payload is re-composed when and only when this changes, so opening the
 * segment twice on the same composition costs one round trip, and a chip that
 * changes nothing about the recipe costs none. It is NOT a cache of figures —
 * the document itself is re-run whenever the key changes, and the export path
 * re-composes unconditionally.
 */
export function compositionKey(slice, personaId) {
  const s = ensureReportState(slice);
  const picks = s.picks
    .map((p) => p.sectionId + ':' + JSON.stringify(p.params || {}))
    .join('|');
  // The PERIOD is part of the fingerprint. It was not, and could not have been:
  // the `win` argument this used to take was never passed, so a period change
  // could not have invalidated the composed document even if a period had
  // existed. Reading it off the slice is what makes a chip click re-compose.
  return [picks, personaId || '', String(s.windowDays)].join('#');
}

// ── THE PAGINATOR ────────────────────────────────────────────────────────────

/**
 * Slots a section (or a section PLACEMENT — see `_splitSection`) occupies.
 * A continuation placement — the remainder of a section that spilled past its
 * own sheet — is always a page devoted to nothing else, so it reports the full
 * two slots regardless of the section's own `unit`: it has already stopped
 * sharing a page the moment it needed to continue.
 */
export function slotsFor(section) {
  if (section && section.continued && !section.continued.first) return SLOTS_PER_PAGE;
  return (section && section.unit === 'half') ? 1 : 2;
}

/** SLOTS_PER_PAGE — two halves, or one full. */
export const SLOTS_PER_PAGE = 2;

// ── Per-block row weights — the height half of the model ────────────────────
// See this file's header for the mm derivation. MM_PER_ROW is `blocks.js`'s
// own ~7.4mm row rung; everything below converts a block's actual data shape
// into that same currency, reading the SAME fields its renderer counts rather
// than guessing a size independently — the weight and the print can never
// disagree about how much a block holds.
// (the ~7.4mm row rung itself lives only in the comment above — every constant
// below is already expressed in rows, so there is nothing left to compute with it)
const BLOCK_CHROME_ROWS = 3;   // title + caption + provenance + block margin, ~20mm
const CHART_PANEL_ROWS = 6;    // one `<figure class="rpt-chart">`: label + 34mm svg + scale, ~46mm
const QUOTE_ROWS = 2;          // one quote (text + meta line), ~15mm
const ROW_WEIGHT = 1;          // one table/bar/pair/list row, the ROWS_PER_PAGE rung itself
const POST_ROW_WEIGHT = 1.5;   // a post row: its caption wraps to two lines
const POST_LINE_ROWS = 0.75;   // each caption line past that (~5.5mm)
const POST_CAPTION_CHARS = 60; // characters one line of the Post column holds
const COMMENT_CAP = 12;        // matches blocks.js's `_commentList` slice(0, 12)

function _len(v) { return Array.isArray(v) ? v.length : 0; }

/**
 * chartPanelRows(panels) → the rows `printLineChart` spends on its panels.
 * 2026-09-27 optimize-16 W2 integration (u28): above CHART_GRID_AFTER panels
 * the chart prints two to a row (blocks.js), so the weight is per ROW of
 * panels. Before this, a six-service chart weighed 39 rows (> a page), was
 * seated as an "atomic" oversized block, and printed ~1,170px tall — the PDF
 * gained a physical page the picker's page count never counted.
 */
export function chartPanelRows(panels) {
  const n = Math.max(1, Math.min(Number(panels) || 1, SERIES_CLASSES));
  const rows = n > CHART_GRID_AFTER ? Math.ceil(n / 2) : n;
  return rows * CHART_PANEL_ROWS;
}

/** Characters one printed line holds in the 261mm column at list size, and
 *  the row-rung share of one list entry (its spacing) and of each line it
 *  wraps to — a list line (~5mm) is shorter than a table row (~7.4mm). */
const CHARS_PER_LINE = 110;
const LIST_ENTRY_ROWS = 0.25;
const LIST_LINE_ROWS = 0.6;
function _textRows(text) {
  const lines = Math.max(1, Math.ceil(String(text == null ? '' : text).length / CHARS_PER_LINE));
  return LIST_ENTRY_ROWS + lines * LIST_LINE_ROWS;
}

/** The printed text of each colophon-methods entry, in print order. */
const COLO_LISTS = Object.freeze(['methods', 'orientationTotals', 'limits', 'stale', 'unavailable']);
function _coloText(list, x) {
  if (list === 'methods') return String(x == null ? '' : x);
  const o = x && typeof x === 'object' ? x : {};
  return [o.label, o.what, o.section, o.counted != null && o.of != null ? o.counted + ' of ' + o.of + ' — ' : '', o.why]
    .filter(Boolean).join(' ');
}
function _coloRows(data) {
  const d = data && typeof data === 'object' ? data : {};
  let n = 0;
  for (const k of COLO_LISTS) for (const x of (Array.isArray(d[k]) ? d[k] : [])) n += _textRows(_coloText(k, x));
  return n;
}

/**
 * _chunkBlock(block, budget) → [block, ...] — a LIST block that alone runs
 * past a page is cut between entries (never inside one), so it never spills a
 * physical sheet. Only kinds whose entries are independent sentences are cut;
 * every other block stays atomic (§2.5b). 2026-09-27 (u28 integration): the
 * colophon's Methods & limits (30+ wrapped sentences) printed ~1,110px tall.
 */
function _chunkBlock(block, budget) {
  if (!block || block.kind !== 'colophon-methods' || blockRows(block) <= budget) return [block];
  const d = block.data && typeof block.data === 'object' ? block.data : {};
  const room = Math.max(1, budget - BLOCK_CHROME_ROWS);
  const chunks = [];
  let cur = null;
  let used = 0;
  for (const k of COLO_LISTS) {
    for (const x of (Array.isArray(d[k]) ? d[k] : [])) {
      const w = _textRows(_coloText(k, x));
      if (!cur || (used + w > room && used > 0)) {
        cur = {};
        chunks.push(cur);
        used = 0;
      }
      (cur[k] = cur[k] || []).push(x);
      used += w;
    }
  }
  if (chunks.length <= 1) return [block];
  return chunks.map((data, i) => ({
    ...block,
    data,
    // The caption closes the list, so it prints once, under the last part.
    caption: i === chunks.length - 1 ? block.caption : null,
  }));
}

/** Total entries a `geo-table` block will actually list — same flattening
 *  `_geoRows` (blocks.js) does, counted rather than sorted; the count is what
 *  the weight needs, not the order. */
function _geoTableRowCount(data) {
  let n = 0;
  for (const p of (Array.isArray(data && data.platforms) ? data.platforms : [])) {
    for (const scope of (Array.isArray(p && p.scopes) ? p.scopes : [])) {
      n += _len(scope && scope.entries);
    }
  }
  return n;
}

// ── UNIT R1 row counts — mirror blocks.js's own flattening exactly, so the
// weight and the print can never disagree about how many rows a block holds
// (this file's header rule). See blocks.js's `_geoMovement`/`_commentDepth`/
// `_pitchLifecycle`/`_sourceMixShift` doc comments for the data contracts.

/** `geo-movement`: one row per matched mover across every scope × platform. */
function _geoMovementRowCount(data) {
  let n = 0;
  for (const s of (Array.isArray(data && data.scopes) ? data.scopes : [])) {
    for (const p of (Array.isArray(s && s.platforms) ? s.platforms : [])) {
      n += _len(p && p.movers);
    }
  }
  return n;
}

/** `comment-depth`: one row per platform × week. */
function _commentDepthRowCount(data) {
  let n = 0;
  for (const p of (Array.isArray(data && data.platforms) ? data.platforms : [])) {
    n += _len(p && p.weeks);
  }
  return n;
}

/** `source-mix-shift`: one row per changed source across every platform. */
function _sourceMixShiftRowCount(data) {
  let n = 0;
  for (const p of (Array.isArray(data && data.platforms) ? data.platforms : [])) {
    n += _len(p && p.change);
  }
  return n;
}

// ── UNIT R2 row counts — mirror blocks.js's own flattening exactly (see this
// file's header rule) for the four kinds content.js/streaming.js/compare.js
// now emit: post-trajectories, release-source-mix, share-led-content,
// composed-comparison.

/** `post-trajectories`: a chart panel per chartable post (capped at
 *  SERIES_CLASSES, blocks.js's own `_postTrajectories` cap) plus one table
 *  row per post (the table lists every post, not just the charted ones). */
function _postTrajectoriesChartCount(data) {
  const posts = Array.isArray(data && data.posts) ? data.posts : [];
  const chartable = posts.filter((p) => p && Array.isArray(p.series) && p.series.length >= 2);
  return Math.min(chartable.length, SERIES_CLASSES);
}

/** `release-source-mix`: one chart line per distinct category across every
 *  window, plus one table row per named top source. */
function _releaseSourceMixCategoryCount(data) {
  const cats = new Set();
  for (const w of (Array.isArray(data && data.windows) ? data.windows : [])) {
    for (const c of (Array.isArray(w && w.categories) ? w.categories : [])) {
      if (c && c.category) cats.add(c.category);
    }
  }
  return cats.size;
}

// ── UNIT R3 row counts — mirror blocks.js's own flattening exactly (see this
// file's header rule) for the five kinds audience.js/pitching.js/streaming.js
// now emit: repeat-commenters, pitch-platform-funnel, pitch-aging,
// pitch-by-song, catalog-platform-splits.

/** `catalog-platform-splits`: one row per release × platform. */
function _catalogPlatformSplitsRowCount(data) {
  let n = 0;
  for (const r of (Array.isArray(data && data.releases) ? data.releases : [])) {
    n += _len(r && r.platformTotals);
  }
  return n;
}

/** `composed-comparison`: one chart series per drawable panel (a release
 *  panel's per-platform lanes each count as their own series, mirroring
 *  blocks.js's `_composedComparison` flattening) plus one coverage pair per
 *  panel (drawable or refused). */
function _composedComparisonSeriesCount(data) {
  let n = 0;
  for (const p of (Array.isArray(data && data.panels) ? data.panels : [])) {
    if (!p || p.status !== 'series') continue;
    n += Array.isArray(p.lanes) ? p.lanes.length : (Array.isArray(p.points) ? 1 : 0);
  }
  return n;
}

/** Rows a `table`/`post-table`/list-of-objects block prints — the array IS the
 *  row set for these kinds, same as `factTable` receives it. */
function _plainRowCount(kind, data) {
  if (kind === 'coverage-grid') {
    let n = 0;
    for (const a of (Array.isArray(data) ? data : [])) n += _len(a && a.platforms);
    return n;
  }
  if (kind === 'lineage-table') return _len(data && data.platforms);
  if (kind === 'colophon-sources') return _len(data && data.sources);
  return _len(data);
}

/**
 * blockRows(block) → this ONE block's honest weight, in the row currency
 * `ROWS_PER_PAGE` already budgets a page in. Never a live measurement — see
 * this file's header for why that would make the law hold only sometimes.
 */
export function blockRows(b) {
  const kind = b && b.kind;
  const data = b && b.data;
  switch (kind) {
    case 'multi-line-chart': {
      return BLOCK_CHROME_ROWS + chartPanelRows(_len(data && data.platforms));
    }
    case 'comment-list': {
      const n = Math.max(1, Math.min(_len(data && data.topComments), COMMENT_CAP));
      return BLOCK_CHROME_ROWS + n * QUOTE_ROWS;
    }
    case 'ranked-bars':
      return BLOCK_CHROME_ROWS + Math.max(1, _len(data)) * ROW_WEIGHT;
    case 'demographics': {
      const buckets = (data && Array.isArray(data.buckets)) ? data.buckets
        : ((data && Array.isArray(data.age)) ? data.age : []);
      return BLOCK_CHROME_ROWS + Math.max(1, buckets.length) * ROW_WEIGHT;
    }
    case 'post-table': {
      // 2026-09-27 (u28 integration): a post row carries a caption that wraps
      // to two lines (~11mm), so it weighs 1.5 rungs, not 1 — at 1 a 10-post
      // table plus its strip printed ~90px past the sheet.
      const list = (Array.isArray(data) ? data : []).slice(0, ROWS_PER_PAGE);
      let rows = 0;
      for (const r of list) {
        const cap = String((r && (r.caption || r.title)) || '');
        rows += Math.max(POST_ROW_WEIGHT, POST_LINE_ROWS * Math.ceil(cap.length / POST_CAPTION_CHARS));
      }
      return BLOCK_CHROME_ROWS + Math.max(1, Math.ceil(rows));
    }
    case 'mover-list':
    case 'surge-list':
    case 'signal-list':
    case 'dated-list':
    case 'timeline':
    case 'table':
    case 'coverage-grid':
    case 'lineage-table':
    case 'colophon-sources': {
      const n = Math.max(1, Math.min(_plainRowCount(kind, data), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'release-detail': {
      const table = Array.isArray(data && data.table) ? data.table : [];
      const n = Math.max(1, Math.min(table.length, ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + 2 /* the head `factPairs` */ + n * ROW_WEIGHT;
    }
    case 'geo-table':
    case 'geo-map': {
      const raw = kind === 'geo-map'
        ? (_len(data && data.countries) + _len(data && data.cities))
        : _geoTableRowCount(data);
      const n = Math.max(1, Math.min(raw, ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'geo-movement': {
      const n = Math.max(1, Math.min(_geoMovementRowCount(data), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'comment-depth': {
      const n = Math.max(1, Math.min(_commentDepthRowCount(data), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'pitch-lifecycle': {
      const n = Math.max(1, Math.min(_len(data && data.weeks), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'source-mix-shift': {
      const n = Math.max(1, Math.min(_sourceMixShiftRowCount(data), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'repeat-commenters': {
      const n = Math.max(1, Math.min(_len(data && data.repeatCommenters), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'pitch-platform-funnel':
    case 'pitch-aging':
    case 'pitch-by-song': {
      const n = Math.max(1, Math.min(_len(data), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'catalog-platform-splits': {
      const n = Math.max(1, Math.min(_catalogPlatformSplitsRowCount(data), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'post-trajectories': {
      const panels = _postTrajectoriesChartCount(data);
      const rows = Math.max(1, Math.min(_len(data && data.posts), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + (panels ? chartPanelRows(panels) : 0) + rows * ROW_WEIGHT;
    }
    case 'release-source-mix': {
      const rows = Math.max(1, Math.min(_len(data && data.topSources), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + chartPanelRows(_releaseSourceMixCategoryCount(data)) + rows * ROW_WEIGHT;
    }
    case 'share-led-content': {
      const n = Math.max(1, Math.min(_len(data && data.posts), ROWS_PER_PAGE));
      return BLOCK_CHROME_ROWS + n * ROW_WEIGHT;
    }
    case 'composed-comparison': {
      const pairs = Math.max(1, _len(data && data.panels));
      return BLOCK_CHROME_ROWS + chartPanelRows(_composedComparisonSeriesCount(data)) + pairs * ROW_WEIGHT;
    }
    case 'audience-orientation':
    case 'aggregate-strip':
    case 'funnel':
    case 'spend':
      return BLOCK_CHROME_ROWS + 3 * ROW_WEIGHT; // a handful of label/value pairs
    case 'colophon-methods':
      // 2026-09-27 (u28 integration): each entry weighs the LINES it wraps to.
      return BLOCK_CHROME_ROWS + Math.max(1, Math.ceil(_coloRows(data))) * ROW_WEIGHT;
    case 'answer':
    case 'note':
    default:
      return BLOCK_CHROME_ROWS + 2; // a sentence or two — the smallest atomic block
  }
}

// ── Per-page row budgets, in the same currency ──────────────────────────────
// FULL reuses `ROWS_PER_PAGE` outright: it is the identical "one opener, one
// 261mm column" mm math blocks.js already derived. HALF halves the column
// AFTER doubling the opener cost, because two half sections share one column
// with two openers, not one. CONTINUATION reuses FULL: a continuation sheet's
// own header (mono eyebrow + "continued") is smaller than a full opener, so
// this is deliberately conservative — it costs an extra sheet before it ever
// costs an overflowing one.
export const FULL_PAGE_BUDGET = ROWS_PER_PAGE;
export const HALF_PAGE_BUDGET = 8;
export const CONTINUATION_PAGE_BUDGET = ROWS_PER_PAGE;

/**
 * _splitSection(section, budgets) → [placement, ...placements], where every
 * placement is `{ ...section, blocks: <a contiguous slice>, continued: null |
 * { of, index, count, first, last } }`.
 *
 * BLOCKS NEVER SPLIT — the packer always seats at least one block per
 * placement, even a block whose own weight already exceeds the WHOLE budget
 * (the atomic exception this file's header names): refusing to place it would
 * refuse to ever print it, and §2.5b forbids splitting it instead. A section
 * that fits its first budget returns exactly one placement, byte-identical to
 * the section it was handed — the common case is not rewritten.
 */
function _splitSection(section, budgets) {
  const blocks = (Array.isArray(section.blocks) ? section.blocks : [])
    .flatMap((b) => _chunkBlock(b, budgets.rest));
  if (!blocks.length) return [section];

  const parts = [];
  let i = 0;
  let budgetIndex = 0;
  while (i < blocks.length) {
    const budget = budgetIndex === 0 ? budgets.first : budgets.rest;
    let acc = 0;
    let cut = blocks.length;
    for (let j = i; j < blocks.length; j += 1) {
      const w = blockRows(blocks[j]);
      if (j > i && acc + w > budget) { cut = j; break; }
      acc += w;
    }
    parts.push(blocks.slice(i, cut));
    i = cut;
    budgetIndex += 1;
  }

  if (parts.length === 1) {
    return parts[0].length === (Array.isArray(section.blocks) ? section.blocks.length : 0)
      ? [section] : [{ ...section, blocks: parts[0] }];
  }

  return parts.map((chunk, idx) => ({
    ...section,
    blocks: chunk,
    continued: {
      of: section.sectionId,
      index: idx,
      count: parts.length,
      first: idx === 0,
      last: idx === parts.length - 1,
    },
  }));
}

/**
 * paginate(doc) → [Page], where
 *   Page = { kind: 'cover' | 'glance' | 'sections', index, slots: Placement[] }
 *
 * Cover and at-a-glance are pages of their own. Section pages carry one or two
 * PLACEMENTS in canonical arc order — the order the ENGINE returned them in,
 * never re-sorted here: reordering at the renderer would put a second arc in
 * the tree and the two would drift (§2.5b, "canonical order, never pick order").
 * A placement is usually a whole section; a section too tall for its own sheet
 * becomes several placements sharing one `sectionId`, one after another, each
 * on its own dedicated continuation sheet (see `_splitSection`).
 *
 * An `empty`/`unavailable` section is paginated exactly like an `ok` one. It
 * prints its reason at full dignity (E-7) and is never dropped to tidy the
 * layout — dropping it is what would make the document ragged, because the
 * at-a-glance contents and the colophon both still name it. (Its `blocks` are
 * always empty — see `section.js` — so it never spills.)
 */
export function paginate(doc) {
  const pages = [];
  if (!doc || doc.ok !== true) return pages;

  pages.push({ kind: 'cover', index: pages.length, slots: [] });
  if (doc.atAGlance) pages.push({ kind: 'glance', index: pages.length, slots: [] });

  const sections = Array.isArray(doc.sections) ? doc.sections : [];
  let page = null;
  let used = 0;

  for (const section of sections) {
    const need = slotsFor(section);
    if (!page || used + need > SLOTS_PER_PAGE) {
      page = { kind: 'sections', index: pages.length, slots: [] };
      pages.push(page);
      used = 0;
    }

    const firstBudget = need === 1 ? HALF_PAGE_BUDGET : FULL_PAGE_BUDGET;
    const placements = _splitSection(section, { first: firstBudget, rest: CONTINUATION_PAGE_BUDGET });

    // The first placement lands on the page the ordinary slot rules already
    // chose — it may still share a page with a sibling half, exactly as
    // before. Only the OVERFLOW gets dedicated sheets, appended immediately
    // so the continuation stays adjacent to the section it continues.
    page.slots.push(placements[0]);
    used += need;

    for (let k = 1; k < placements.length; k += 1) {
      page = { kind: 'sections', index: pages.length, slots: [placements[k]] };
      pages.push(page);
      used = SLOTS_PER_PAGE; // a continuation sheet is spent in full; nothing else may join it
    }
    if (placements.length > 1) { page = null; used = 0; } // force the NEXT section onto a fresh sheet
  }

  return pages;
}

/** The row budget that applied to this placement, for the fault check below. */
function _budgetFor(placement) {
  if (placement && placement.continued && !placement.continued.first) return CONTINUATION_PAGE_BUDGET;
  return slotsFor(placement) === 1 ? HALF_PAGE_BUDGET : FULL_PAGE_BUDGET;
}

/**
 * paginationFaults(pages) → [string], one owner-language line per broken
 * invariant. An empty array is the law holding.
 *
 * This is the LAW STATED AS CODE, not a test helper that happens to live in the
 * source tree: `renderReportDocument` calls it and prints any fault it finds
 * rather than emitting a document that quietly violates §2.5b. A layout law
 * nothing checks at run time is a layout suggestion.
 */
export function paginationFaults(pages) {
  const faults = [];
  const list = Array.isArray(pages) ? pages : [];
  if (!list.length) return faults;
  if (list[0].kind !== 'cover') faults.push('The document does not open on its cover page.');

  for (const page of list) {
    if (page.kind !== 'sections') {
      if (page.slots.length) faults.push('The cover or contents page carries a section.');
      continue;
    }
    if (!page.slots.length) {
      faults.push('A page was laid out with nothing on it.');
      continue;
    }
    const used = page.slots.reduce((n, s) => n + slotsFor(s), 0);
    if (used > SLOTS_PER_PAGE) {
      faults.push('A page was packed past its two halves, so a section would run off it.');
    }
    // Invariant 4 restated as a check rather than assumed: a page whose ONLY
    // occupant is a half is a page top, which is legal; a page carrying a full
    // (or a continuation sheet, which always reports full) AND anything else
    // is not — a continuation sheet is, by construction, never shared.
    if (page.slots.length > 1 && page.slots.some((s) => slotsFor(s) === SLOTS_PER_PAGE)) {
      faults.push('A full-page section was made to share a page, which would split it.');
    }
    // NEW LAW (the S9 follow-up): no sheet's BLOCKS may exceed its row budget
    // either, unless the sheet holds exactly the one atomic block too big to
    // share a sheet with anything — the exception `_splitSection` is built
    // around, never a silent overflow.
    for (const s of page.slots) {
      const blocks = Array.isArray(s && s.blocks) ? s.blocks : [];
      if (!blocks.length) continue;
      const budget = _budgetFor(s);
      const rows = blocks.reduce((n, b) => n + blockRows(b), 0);
      const atomicException = blocks.length === 1 && blockRows(blocks[0]) > budget;
      if (rows > budget && !atomicException) {
        faults.push('A sheet was packed past its row budget, so its blocks would run off the sheet.');
      }
    }
  }
  return faults;
}
