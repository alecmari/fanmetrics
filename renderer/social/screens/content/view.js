// screens/content/view.js — the Content screen (DESIGN-1.6 §5.3; optimize-16
// wave 2a-1, unit 2.2, 2026-09-25).
//
// The page head (renderContentHead: one title, the view switch), ONE toolbar
// (filters.js renderContentFilterBar) over ONE filter store, and
// three views of the same uploads:
//   Posts     the grid of posts | the post page, on the unit 1.3 splitter
//             (posts.js + post-page.js)
//   Table     one row per upload, raw-metric sort and minimum (table.js),
//             with its detail rail
//   Calendar  uploads on their publish day (calendar.js), with its rail
//
// The retired pieces: the Library / conditional Post section switch (a post
// now opens IN the Posts workspace, whichever screen asked for it), the
// three-column chassis of the old Posts view, the "Load 400 more" button (real
// paging, content-adapter loadMorePosts), and every workbench wrapper.
//
// The Posts and Table views have pinned headers (the sticky grid pane, the
// sticky table head), so their root carries data-scroll-edge="hard" (§2.5);
// Calendar keeps the soft edge.
//
// Pure HTML-string render, no DOM, no data fetching.
import { escapeHtml } from '../../lib.js';
import { sectionErrorState, routeAbsence } from '../../components/absence.js';
import { renderContentFilterBar, CONTENT_VIEWS } from './filters.js';
import { renderContentRail } from './rail.js';
import { infoTip } from '../../components/figure-kit.js';
import { pageHead } from '../../components/page-anatomy.js';
import { segmented } from '../../components/kit/segmented.js';

// The Post section is retired: a post opens in the Posts workspace. The name
// resolves for any stale state or cross-link that still asks for it.
export function resolveContentSection() {
  return 'library';
}

// ── the pane registry ───────────────────────────────────────────────────────
// posts.js, table.js and calendar.js register their bodies at module load
// (index.js imports all three), so this file never imports them and the
// module graph stays acyclic.
const _panes = new Map();

export const CONTENT_PANES = Object.freeze(['posts', 'table', 'calendar']);

export function registerContentPane(id, fn) {
  if (!id || typeof fn !== 'function') return false;
  _panes.set(id, fn);
  return true;
}

export function hasContentPane(id) {
  return _panes.has(id);
}

export function _clearContentPanesForTesting() {
  _panes.clear();
}

function _pane(id, arg) {
  const fn = _panes.get(id);
  if (fn) return fn(arg);
  return sectionErrorState({
    statement: 'This view has no renderer yet.',
    explanation: `The ${id} body is not registered, so there is nothing to draw here. `
      + 'Nothing is missing from the record; this is a renderer gap, reported rather than hidden behind a blank column.',
  });
}

const CHASSIS_PANEL_ID = 'content-page';

// ── the page head (1.9 Plan D, Content Task 1) ──────────────────────────────
// One title through the shared pageHead, and the view switch as the kit K2
// segmented. `content-view` writes the same store key (fs.view) the retired
// .xtabs switch wrote; the kit control is a tablist, so #content-page stays
// its tabpanel, named by the view it shows.
const VIEW_OPTIONS = Object.freeze([
  Object.freeze({ value: 'posts', label: 'Posts' }),
  Object.freeze({ value: 'table', label: 'Table' }),
  Object.freeze({ value: 'calendar', label: 'Calendar' }),
]);

function _viewLabel(view) {
  const o = VIEW_OPTIONS.find((x) => x.value === view);
  return o ? o.label : 'Posts';
}

export function renderContentHead(ctx = {}) {
  const fs = ctx.contentFilters || {};
  const view = CONTENT_VIEWS.includes(fs.view) ? fs.view : 'posts';
  // The kit takes no aria-controls, so each tab is pointed at the one panel
  // here (F-13: a tabpanel's tabs name it; content-chassis-failclosed).
  const seg = segmented({ action: 'content-view', options: VIEW_OPTIONS, current: view, ariaLabel: 'Content view' })
    .replace(/ role="tab" /g, ` role="tab" aria-controls="${CHASSIS_PANEL_ID}" `);
  return pageHead({ title: 'Content', actions: `<span class="ctnt-head__seg">${seg}</span>` });
}

// One foot line per rail (SCREEN-ANATOMY-17 §3); the longer honesty sentence is behind its ⓘ.
const REFNOTE_TIP = 'Figures as captured, never added across platforms; a dash is not captured, not zero. Days are Central time.';
function _refnote(view) {
  const line = view === 'table' ? 'Click any row to open it here.' : 'Figures as captured, never added across platforms.';
  return `<p id="content-refnote" class="ctnt-refnote"><span>${escapeHtml(line)}</span>${infoTip(REFNOTE_TIP, { label: 'About these figures' })}</p>`;
}

function _body(view, arg) {
  if (view === 'posts') return _pane('posts', arg);
  const { fs, vm, rail, ctx } = arg;
  const railHtml = vm ? renderContentRail(fs, vm, rail, ctx, ctx.contentRailNote) : '';
  if (view === 'table') {
    return `<div class="ctnt-pane" id="content-tablepane"><div class="inner" id="content-tableinner">${_pane('table', arg)}</div></div>`
      + `<div class="ctnt-detail" data-scroll-preserve="content-detail"><div class="ctnt-pane" id="content-side">${railHtml}${_refnote(view)}</div></div>`;
  }
  return `<div class="ctnt-pane" id="content-calpane"><div class="inner" id="content-calinner">${_pane('calendar', arg)}</div></div>`
    + `<div class="ctnt-detail" data-scroll-preserve="content-detail"><div class="ctnt-pane" id="content-side">${railHtml}${_refnote(view)}</div></div>`;
}

function _renderChassis(ctx) {
  const fs = ctx.contentFilters;
  const vm = ctx.contentUniverse;
  const rail = ctx.contentRail;
  const view = CONTENT_VIEWS.includes(fs.view) ? fs.view : 'posts';
  const pageClass = view === 'calendar' ? 'view-cal' : (view === 'table' ? 'view-table' : 'view-posts');
  const hard = view !== 'calendar';
  // Loading keeps the final geometry: the toolbar is drawn from the store and
  // each view draws its own skeleton when `vm` is null.
  const loading = !!(ctx.routeLoading && !vm);
  const arg = { fs, vm: loading ? null : vm, rail, ctx };
  const errored = !loading && vm && vm.ok === false && vm.error;
  const body = errored
    ? routeAbsence(sectionErrorState({
      statement: 'Couldn’t read the saved posts.',
      explanation: 'Nothing changed. Try again in a moment.',
      action: { label: 'Retry', dataAction: 'content-retry' },
    }))
    : (view === 'posts' || vm || loading ? _body(view, arg) : '');
  return `<div class="page ctnt-chassis" data-panes="1" data-view="${escapeHtml(view)}"${hard ? ' data-scroll-edge="hard"' : ''}>`
    + renderContentHead(ctx)
    + renderContentFilterBar(fs, vm || {}, { ctx, loadingMore: !!ctx.contentLoadingMore, coverage: ctx.contentCoverage || null })
    + `<div class="ctnt-page ${escapeHtml(pageClass)}" id="${CHASSIS_PANEL_ID}" role="tabpanel" aria-label="${escapeHtml(_viewLabel(view))}">`
    + body
    + '</div></div>';
}

function _renderChassisUnavailable(ctx) {
  const missing = [
    !ctx.contentFilters && 'the filter store (ctx.contentFilters)',
    !ctx.contentRail && 'the rail read model (ctx.contentRail)',
  ].filter(Boolean).join(' and ');
  return `
    <div class="page ctnt-chassis" data-panes="1">
      ${routeAbsence(sectionErrorState({
    statement: 'The Content screen could not be assembled.',
    explanation: `This route asked for the ${String(ctx.contentView)} view, but ${missing} `
      + 'never reached the renderer, so there is nothing to draw. '
      + 'Nothing is missing from the record: the posts, figures and dates are unchanged on disk.',
  }))}
    </div>`;
}

export function renderContentView(vm, ctx = {}) {
  if (ctx.contentFilters && ctx.contentRail) return _renderChassis(ctx);
  return _renderChassisUnavailable(ctx);
}
