'use strict';

// 3.5 — Playlisting paginated table: pagination helpers + view integration.
//
// Tests the pure logic functions exported from view.js (clampRowsPerPage,
// pageWindow, paginateRows) and the view's behaviour with pagination ctx:
//   - pagination slicing math
//   - filter application (delegated to applyFilter, tested via renderTable)
//   - page-reset-on-filter-change (handlers)
//   - rowsPerPage clamping [8, 50]
//   - pagination footer renders (prev/next, numbered pages, count text)
//   - honest empty state when filters match nothing
//
// All assertions are on the HTML string (same pattern as playlisting-by-song.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

async function loadView() {
  const mod = await import(
    'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js')
  );
  return mod;
}

async function loadHandlers() {
  const mod = await import(
    'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'handlers.js')
  );
  return mod.actions;
}

// Mapped-row factory
let _id = 0;
function row({ track = 'Track A', statusKey = 'pending', platformKey = 'groover', curator = 'Curator', playlist = 'Playlist', datePitched = '2026-05-01' } = {}) {
  _id++;
  return {
    id: String(_id),
    curator,
    playlist,
    playlistUrl: '',
    platformKey,
    platformName: 'Groover',
    statusKey,
    statusLabel: statusKey.charAt(0).toUpperCase() + statusKey.slice(1),
    statusTone: statusKey === 'accepted' ? 'pos' : statusKey === 'rejected' ? 'neg' : 'muted',
    track,
    datePitched,
    dateResolved: null,
    feedback: '',
    creditsNum: null,
    credits: '—',
    source: 'extension',
    sourceBadge: 'From extension',
  };
}

function vmFor(submissions) {
  return {
    summary: [{ label: 'Total pitched', value: String(submissions.length), sub: null }],
    funnel: { submitted: submissions.length, responded: 0, accepted: 0, placed: 0 },
    filters: {
      statuses: [{ value: 'accepted', label: 'Accepted' }, { value: 'pending', label: 'Pending' }],
      platforms: [{ value: 'groover', label: 'Groover' }],
      tracks: [],
    },
    submissions,
  };
}

// 2026-09-25 optimize-16 w2b1 (u25): the pitch table lives in the Log tab of
// the 1.6 Pitching screen (Follow-ups | Curators | Log); the pager markup is
// the Log's own (`ptc-pg`), a real <nav> of native buttons.
const baseCtx = { artistName: 'Test Artist', playlistingViewMode: 'log' };

// ── clampRowsPerPage ──────────────────────────────────────────────────────────

test('clampRowsPerPage: clamps below 8 to 8', async () => {
  const { clampRowsPerPage } = await loadView();
  assert.equal(clampRowsPerPage(1), 8);
  assert.equal(clampRowsPerPage(0), 8);
  assert.equal(clampRowsPerPage(-5), 8);
  assert.equal(clampRowsPerPage(7), 8); // 7 < 8, clamps to 8
});

test('clampRowsPerPage: passes through values in [8, 50]', async () => {
  const { clampRowsPerPage } = await loadView();
  assert.equal(clampRowsPerPage(8), 8);
  assert.equal(clampRowsPerPage(15), 15);
  assert.equal(clampRowsPerPage(50), 50);
});

test('clampRowsPerPage: clamps above 50 to 50', async () => {
  const { clampRowsPerPage } = await loadView();
  assert.equal(clampRowsPerPage(51), 50);
  assert.equal(clampRowsPerPage(999), 50);
  assert.equal(clampRowsPerPage(Infinity), 8); // Infinity is not finite → falls back to 8
});

test('clampRowsPerPage: NaN / non-numeric returns 8', async () => {
  const { clampRowsPerPage } = await loadView();
  assert.equal(clampRowsPerPage(NaN), 8);
  assert.equal(clampRowsPerPage('abc'), 8);
  assert.equal(clampRowsPerPage(null), 8);
});

// ── pageWindow ────────────────────────────────────────────────────────────────

test('pageWindow: returns [] for 1-page datasets', async () => {
  const { pageWindow } = await loadView();
  assert.deepEqual(pageWindow(1, 0), []);
});

test('pageWindow: returns all pages for total ≤ 7', async () => {
  const { pageWindow } = await loadView();
  assert.deepEqual(pageWindow(5, 2), [0, 1, 2, 3, 4]);
  assert.deepEqual(pageWindow(7, 0), [0, 1, 2, 3, 4, 5, 6]);
});

test('pageWindow: inserts null gaps for large totals', async () => {
  const { pageWindow } = await loadView();
  const win = pageWindow(20, 10);
  assert.ok(win.includes(null), 'null gap present');
  // First and last pages always included
  assert.ok(win.includes(0), 'first page in window');
  assert.ok(win.includes(19), 'last page in window');
  // Neighbourhood of page 10 included
  assert.ok(win.includes(10), 'current page included');
  assert.ok(win.includes(9), 'page before current included');
  assert.ok(win.includes(11), 'page after current included');
  // Window stays ≤ 7 unique page entries (some may be null)
  const pages = win.filter((p) => p !== null);
  assert.ok(pages.length <= 7, 'at most 7 page entries');
});

test('pageWindow: no gap when pages are contiguous', async () => {
  const { pageWindow } = await loadView();
  // page 0 on a 5-page dataset — neighbourhood [0..2] covers all 5 (max 7)
  const win = pageWindow(5, 0);
  assert.ok(!win.includes(null), 'no null for small totals');
});

// ── paginateRows ─────────────────────────────────────────────────────────────

test('paginateRows: returns first-page slice', async () => {
  const { paginateRows } = await loadView();
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: String(i) }));
  const { slice, totalPages, safePage } = paginateRows(rows, 0, 10);
  assert.equal(slice.length, 10);
  assert.equal(slice[0].id, '0');
  assert.equal(totalPages, 3);
  assert.equal(safePage, 0);
});

test('paginateRows: returns correct slice for page 2 (0-based)', async () => {
  const { paginateRows } = await loadView();
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: String(i) }));
  const { slice, safePage } = paginateRows(rows, 2, 10);
  assert.equal(slice.length, 10);
  assert.equal(slice[0].id, '20');
  assert.equal(safePage, 2);
});

test('paginateRows: clamps out-of-range page to last page', async () => {
  const { paginateRows } = await loadView();
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: String(i) }));
  // page 99 is way out of range — should clamp to page 2 (last, rpp=10)
  const { slice, safePage } = paginateRows(rows, 99, 10);
  assert.equal(safePage, 2);
  assert.equal(slice.length, 5); // last page has 5 rows (25 - 2*10)
});

test('paginateRows: handles empty row set', async () => {
  const { paginateRows } = await loadView();
  const { slice, totalPages, safePage } = paginateRows([], 0, 10);
  assert.equal(slice.length, 0);
  assert.equal(totalPages, 1);
  assert.equal(safePage, 0);
});

test('paginateRows: clamps rowsPerPage via clampRowsPerPage', async () => {
  const { paginateRows } = await loadView();
  const rows = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }));
  // rowsPerPage=3 is below the minimum of 8, so clamped to 8
  const { totalPages } = paginateRows(rows, 0, 3);
  assert.equal(totalPages, Math.ceil(100 / 8));
});

// ── View: pagination footer renders correctly ─────────────────────────────────

test('pagination footer: shows count for single-page result (no buttons)', async () => {
  const { renderPlaylistingView } = await loadView();
  const vm = vmFor(Array.from({ length: 5 }, () => row()));
  const html = renderPlaylistingView(vm, { ...baseCtx, playlistingRowsPerPage: 15 });
  // ≤ 1 page — only the count line, no prev/next
  assert.match(html, /class="ptc-log__count n">5 pitches</, '5-pitch count shown');
  assert.ok(!/data-dir="prev"/.test(html), 'no prev button for single page');
  assert.ok(!/data-dir="next"/.test(html), 'no next button for single page');
});

test('pagination footer: shows prev/next and page buttons for multi-page results', async () => {
  const { renderPlaylistingView } = await loadView();
  // 25 rows, 10 per page → 3 pages
  const vm = vmFor(Array.from({ length: 25 }, (_, i) => row({ curator: `Curator${i}` })));
  const html = renderPlaylistingView(vm, { ...baseCtx, playlistingRowsPerPage: 10, playlistingPage: 0 });
  assert.match(html, /data-dir="prev"/, 'prev button rendered');
  assert.match(html, /data-dir="next"/, 'next button rendered');
  // Page 1 active
  assert.match(html, /class="ptc-pg__b is-on" data-action="playlisting-goto-page" data-page="0"[^>]*aria-current="page"/, 'page 1 is active');
  // Count "1–10 of 25"
  assert.match(html, /1–10 of 25/, 'count text correct');
});

test('pagination footer: prev disabled on first page', async () => {
  const { renderPlaylistingView } = await loadView();
  const vm = vmFor(Array.from({ length: 20 }, () => row()));
  const html = renderPlaylistingView(vm, { ...baseCtx, playlistingRowsPerPage: 8, playlistingPage: 0 });
  assert.match(html, /data-action="playlisting-page-nav" data-dir="prev" disabled/, 'prev disabled on page 0');
});

test('pagination footer: next disabled on last page', async () => {
  const { renderPlaylistingView } = await loadView();
  const vm = vmFor(Array.from({ length: 16 }, () => row()));
  // 16 rows, 8 per page → 2 pages; page=1 is the last
  const html = renderPlaylistingView(vm, { ...baseCtx, playlistingRowsPerPage: 8, playlistingPage: 1 });
  assert.match(html, /data-action="playlisting-page-nav" data-dir="next" disabled/, 'next disabled on last page');
});

test('pagination: only shows the correct rows for the current page', async () => {
  const { renderPlaylistingView } = await loadView();
  // 20 rows with distinct curator names, 10 per page
  const submissions = Array.from({ length: 20 }, (_, i) => row({ curator: `Curator${String(i).padStart(2, '0')}` }));
  const vm = vmFor(submissions);

  // Page 0: curators 0-9 visible. Scope to the log table — the kanban/scorecards
  // above render curator names for the whole scope, not just the current page.
  const html0 = renderPlaylistingView(vm, { ...baseCtx, playlistingRowsPerPage: 10, playlistingPage: 0 })
    .replace(/^[\s\S]*ptc-log__t/, '');
  assert.ok(html0.includes('Curator00'), 'first curator on page 0');
  assert.ok(!html0.includes('Curator10'), 'curator from page 1 not on page 0');

  // Page 1: curators 10-19 visible
  const html1 = renderPlaylistingView(vm, { ...baseCtx, playlistingRowsPerPage: 10, playlistingPage: 1 })
    .replace(/^[\s\S]*ptc-log__t/, '');
  assert.ok(html1.includes('Curator10'), 'first curator on page 1');
  assert.ok(!html1.includes('Curator00'), 'curator from page 0 not on page 1');
});

test('pagination: out-of-range page auto-clamps to last page', async () => {
  const { renderPlaylistingView } = await loadView();
  const vm = vmFor(Array.from({ length: 12 }, (_, i) => row({ curator: `C${i}` })));
  // 12 rows, 8 per page → 2 pages; page=99 should clamp to page 1
  const html = renderPlaylistingView(vm, { ...baseCtx, playlistingRowsPerPage: 8, playlistingPage: 99 });
  // Page 1 has rows 8-11
  assert.ok(html.includes('C8'), 'clamped to last page shows row 8');
  assert.match(html, /class="ptc-pg__b is-on" data-action="playlisting-goto-page" data-page="1"/, 'page 2 active (0-based 1)');
});

// ── Handlers: page-reset on filter change ────────────────────────────────────

test('handler: playlisting-set-status resets page to 0', async () => {
  const actions = await loadHandlers();
  const ctx = { playlistingPage: 3, playlistingFilter: {}, _rerenderWithLoad: () => {} };
  actions['playlisting-set-status']({ value: 'accepted' }, ctx, 'change');
  assert.equal(ctx.playlistingPage, 0, 'page reset to 0 on status change');
  assert.equal(ctx.playlistingFilter.status, 'accepted');
});

test('handler: playlisting-set-platform resets page to 0', async () => {
  const actions = await loadHandlers();
  const ctx = { playlistingPage: 5, playlistingFilter: {}, _rerenderWithLoad: () => {} };
  actions['playlisting-set-platform']({ value: 'groover' }, ctx, 'change');
  assert.equal(ctx.playlistingPage, 0, 'page reset to 0 on platform change');
});

test('handler: playlisting-set-track resets page to 0', async () => {
  const actions = await loadHandlers();
  const ctx = { playlistingPage: 2, playlistingFilter: {}, _rerenderWithLoad: () => {} };
  actions['playlisting-set-track']({ value: 'My Song' }, ctx, 'change');
  assert.equal(ctx.playlistingPage, 0, 'page reset to 0 on track change');
});

test('handler: playlisting-goto-page sets the page', async () => {
  const actions = await loadHandlers();
  let rerenders = 0;
  const ctx = { playlistingPage: 0, _rerenderWithLoad: () => { rerenders++; } };
  actions['playlisting-goto-page']({ dataset: { page: '3' } }, ctx, 'click');
  assert.equal(ctx.playlistingPage, 3);
  assert.equal(rerenders, 1);
  // Non-click events ignored
  actions['playlisting-goto-page']({ dataset: { page: '99' } }, ctx, 'change');
  assert.equal(ctx.playlistingPage, 3, 'change event ignored');
});

test('handler: playlisting-page-nav prev/next work and clamp at 0', async () => {
  const actions = await loadHandlers();
  const ctx = { playlistingPage: 5, _rerenderWithLoad: () => {} };
  actions['playlisting-page-nav']({ dataset: { dir: 'prev' } }, ctx, 'click');
  assert.equal(ctx.playlistingPage, 4, 'prev decrements');
  // Clamp at 0
  ctx.playlistingPage = 0;
  actions['playlisting-page-nav']({ dataset: { dir: 'prev' } }, ctx, 'click');
  assert.equal(ctx.playlistingPage, 0, 'prev clamped at 0');
  // Next
  ctx.playlistingPage = 2;
  actions['playlisting-page-nav']({ dataset: { dir: 'next' } }, ctx, 'click');
  assert.equal(ctx.playlistingPage, 3, 'next increments');
});

// ── Empty state ───────────────────────────────────────────────────────────────

test('empty state: no pitches yet when no rows match', async () => {
  const { renderPlaylistingView } = await loadView();
  const vm = vmFor([row({ statusKey: 'accepted' })]);
  // Filter to rejected — nothing matches
  const html = renderPlaylistingView(vm, { ...baseCtx, playlistingFilter: { status: 'rejected', platform: '', track: '' } });
  assert.match(html, /No pitch matches these filters/, 'honest empty state when filters match nothing');
  assert.ok(!/ptc-pg__b/.test(html), 'no pagination controls with zero results');
});
