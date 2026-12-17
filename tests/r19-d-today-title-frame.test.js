'use strict';

// tests/r19-d-today-title-frame.test.js — 1.9 Plan D, Today Task 1: one page
// title, the kit's frame and the kit's states. Today draws one <h1> through
// pageHead/pageTitle (never a raw one), every widget frame is a kit tray
// holding one raised card, and the empty, loading and error faces are the
// kit's (emptyState, skeleton, banner).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

const BRIEF_VM = {
  datasetDate: '2026-07-06', workspaceName: 'Elias Thorne III', findings: { tierGraded: false },
  advisory: { days: null }, integrity: { gate: 'not-paired' },
  brief: {
    masthead: { line: 'Week ending Sun, Jul 6', endLabel: 'Week ending Sun, Jul 6', ageText: '2 days ago', leadText: 'No unusual moves', lead: { unusual: 0, missing: 0, captures: 0, text: 'x' }, sinceLastSeen: null },
    coverage: { summary: { text: 'Coverage unknown.' }, chips: [] },
    missing: [],
    whatChanged: { top: null, more: [], also: [], moreCount: 0 },
    needsYou: {},
    roster: { state: 'empty' },
  },
};

async function mods() {
  const view = await import(url('screens/today/view.js'));
  const board = await import(url('screens/today/board.js'));
  const brief = await import(url('screens/today/brief-view.js'));
  const { pack } = await import(url('screens/today/pack.js'));
  return { view, board, brief, pack };
}

function renderOne(board, pack, item, opts = {}) {
  const items = [item];
  return board.renderBoardHTML(items, pack(items, 4), { editing: false, cols: 4, data: {}, ...opts });
}

test('Today draws one title, through pageHead, with no raw h1', async () => {
  const { view } = await mods();
  const html = view.renderTodayBoardPage(BRIEF_VM, { collectRole: 'writer' }, { ready: true, items: [] });
  assert.equal((html.match(/<h1[ >]/g) || []).length, 1);
  assert.match(html, /<h1 class="pa-title">Today<\/h1>/);
  assert.doesNotMatch(html, /tb-week/);
});

test('the head with no brief also uses pageTitle', async () => {
  const { brief } = await mods();
  assert.match(brief.todayHeadHTML({ masthead: null }, {}), /<h1 class="pa-title">Today<\/h1>/);
  assert.doesNotMatch(brief.todayHeadHTML({ masthead: null }, {}), /tb-week/);
  assert.match(brief.todayHeadHTML(null, {}), /<h1 class="pa-title">Today<\/h1>/);
});

test('no workspace draws the kit empty state: one line, one action, for a writer', async () => {
  const { view } = await mods();
  const html = view.renderTodayBoardPage(null, { collectRole: 'writer' }, { ready: false, items: [] });
  assert.match(html, /class="kit-empty"/);
  assert.match(html, /There is no artist workspace to draw a board for\./);
  const empty = html.slice(html.indexOf('class="board-empty absence-plate"'));
  assert.equal((empty.match(/<button/g) || []).length, 1);
  assert.match(empty, /Add an artist/);
  assert.match(empty, /data-route="settings"/);
  // The envelope wears the shared plate (U6.4, foreground ledger): the kit
  // empty state has no surface of its own and must never sit on the backdrop.
  assert.match(html, /class="board-empty absence-plate"><div class="kit-empty"/);
  assert.doesNotMatch(html, /class="nt"|class="nm"/, 'the old absence sentences are gone');
});

test('the reader gets one line and no action on the empty face', async () => {
  const { view } = await mods();
  const html = view.renderTodayBoardPage(null, { collectRole: 'reader' }, { ready: false, items: [] });
  const empty = html.slice(html.indexOf('class="board-empty absence-plate"'));
  assert.match(empty, /There is no artist on this Mac yet\./);
  assert.equal((empty.match(/<button/g) || []).length, 0);
});

test('a board with no widgets draws the kit empty state with one action', async () => {
  const { board } = await mods();
  const html = board.renderBoardHTML([], { placed: [], holes: [] }, { editing: false, cols: 4 });
  assert.match(html, /class="kit-empty"/);
  assert.match(html, /^<div class="board-empty absence-plate"><div class="kit-empty"/);
  assert.equal((html.match(/<button/g) || []).length, 1);
});

test('a widget still loading draws the tile skeleton, held back by the kit', async () => {
  const { board, pack } = await mods();
  board.registerWidget('t1-loading', { title: 'Loads', sizes: ['2x1'], load: async () => ({}), render: () => '<div class="kv">1</div>' });
  const item = { iid: 't1-loading#1', tpl: 't1-loading', size: '2x1', cfg: {} };
  const html = renderOne(board, pack, item, { editing: true, data: { [item.iid]: { phase: 'loading' } } });
  assert.match(html, /kit-skel kit-skel--tile" data-skel-delay aria-hidden="true"/);
  assert.match(html, /role="status"><span class="kit-vh">Loading<\/span>/);
});

test('a widget whose read failed draws the broken banner, in words', async () => {
  const { board, pack } = await mods();
  board.registerWidget('t1-failed', { title: 'Fails', sizes: ['2x1'], load: async () => ({}), render: () => '<div class="kv">1</div>' });
  const item = { iid: 't1-failed#1', tpl: 't1-failed', size: '2x1', cfg: {} };
  const html = renderOne(board, pack, item, { editing: true, data: { [item.iid]: { phase: 'error', error: 'database <busy>' } } });
  assert.match(html, /kit-banner kit-banner--broken/);
  assert.match(html, /Couldn’t read this card\. database &lt;busy&gt;/);
  assert.doesNotMatch(html, /—/);
});

test('a widget frame is a tray holding one raised card, the head-right from the template', async () => {
  const { board, pack } = await mods();
  board.registerWidget('t1-frame', {
    title: 'Frame <one>', sizes: ['2x1'], quiet: false,
    render: () => '<div class="kv">42</div>',
    headActions: () => '<span class="t1-head">Open ›</span>',
  });
  const item = { iid: 't1-frame#1', tpl: 't1-frame', size: '2x1', cfg: {} };
  const html = renderOne(board, pack, item);
  // the grid slot keeps the identity; the tray is inside it
  assert.match(html, /<section class="wcard" data-wid="t1-frame#1"/);
  assert.match(html, /<section class="kit-tray wtray" id="w-t1-frame#1" aria-labelledby="w-t1-frame#1-label">/);
  assert.match(html, /class="kit-tray__label" id="w-t1-frame#1-label">Frame &lt;one&gt;</);
  assert.match(html, /kit-tray__actions"><span class="t1-head">Open ›<\/span>/);
  assert.match(html, /kit-tray__body"><div class="kit-card wcardface"/);
  assert.match(html, /<div class="wbody"><div class="kv">42<\/div><\/div>/);
  assert.doesNotMatch(html, /kit-card[^>]*>[\s\S]*<section class="kit-tray/, 'no tray inside a card');
  assert.equal((html.match(/class="kit-tray /g) || []).length, 1);
});

test('edit mode keeps the resize and remove controls and drops the template head actions', async () => {
  const { board, pack } = await mods();
  board.registerWidget('t1-edit', {
    title: 'Edit me', sizes: ['2x1', '2x2'], quiet: false,
    render: () => '<div class="kv">1</div>', headActions: () => '<span class="t1-head">Open ›</span>',
  });
  const item = { iid: 't1-edit#1', tpl: 't1-edit', size: '2x1', cfg: {} };
  const html = renderOne(board, pack, item, { editing: true });
  assert.match(html, /data-action="remove"/);
  assert.match(html, /data-action="size"/);
  assert.doesNotMatch(html, /t1-head/);
});

test('an inverse template wears the one loud plane', async () => {
  const { board, pack } = await mods();
  board.registerWidget('t1-inv', { title: 'Loud', sizes: ['2x2'], quiet: false, inverse: true, render: () => '<div class="kv">1</div>' });
  const html = renderOne(board, pack, { iid: 't1-inv#1', tpl: 't1-inv', size: '2x2', cfg: {} });
  assert.match(html, /kit-card kit-card--inv wcardface/);
});

test('the quiet row and the parked strip are trays too, and the old surfaces are gone', async () => {
  const { board } = await mods();
  const quiet = board.quietRowHTML([{ item: { iid: 'q#1', tpl: 'nope' }, stmt: 'Nothing here.' }], 0, 4, false);
  assert.match(quiet, /<section class="wcard wquiet" data-avail="quiet"/);
  assert.match(quiet, /kit-tray__label" id="w-quiet-label">Nothing to show yet</);
  assert.equal((quiet.match(/class="kit-card /g) || []).length, 1, 'one card for the list, not one per line');
  const src = fs.readFileSync(path.join(ROOT, 'screens', 'today', 'board.js'), 'utf8');
  assert.equal((src.match(/absence-plate/g) || []).length, 1, 'only the empty board envelope wears the plate');
  assert.doesNotMatch(src, /components\/absence\.js/, 'the board no longer draws its states from the old absence blocks');
});

test('the empty face of a Today metric card is the kit empty state', async () => {
  const wk = await import(url('screens/today/widgets/wk-anatomy.js'));
  const html = wk.emptyHTML('2x1', 'Elias <Thorne>', 'No posts captured for this artist yet.');
  assert.match(html, /class="kit-empty"/);
  assert.match(html, /Elias &lt;Thorne&gt;/);
  assert.doesNotMatch(html, /wk-sup/);
});

test('the .tb-week display-face rule is gone from the Today partials', () => {
  for (const f of ['20-today.css', '22-today-brief.css', '22-today-w1.css']) {
    const css = fs.readFileSync(path.join(ROOT, 'styles', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(css, /\.tb-week\s*\{/, f);
    assert.doesNotMatch(css, /var\(\s*--font-display/, f);
  }
});

// ── Task 1 review fix wave (I1, I2, I3, I5) ────────────────────────────────

test('view mode: a failed read on a tile that holds its place stays in the grid with the broken banner', async () => {
  const { board, pack } = await mods();
  board.registerWidget('t1-desk-fail', { title: 'Desk', sizes: ['2x1'], quiet: false, load: async () => ({}), render: () => '<div class="kv">1</div>' });
  const item = { iid: 't1-desk-fail#1', tpl: 't1-desk-fail', size: '2x1', cfg: {} };
  const data = { [item.iid]: { phase: 'error', error: 'disk <full>' } };
  assert.equal(board.classifyAvailability(board.getWidget('t1-desk-fail'), item, data[item.iid]), 'failed');
  const html = renderOne(board, pack, item, { editing: false, data });
  assert.match(html, /<section class="wcard" data-wid="t1-desk-fail#1"[^>]*data-avail="failed"/);
  assert.match(html, /kit-banner kit-banner--broken/);
  assert.match(html, /disk &lt;full&gt;/);
  assert.doesNotMatch(html, /wparked/);
});

test('the parked strip label says what is true: all failed, some failed, none failed', async () => {
  const { board, pack } = await mods();
  board.registerWidget('t1-park', { title: 'Parks', sizes: ['2x1'], load: async () => ({}), render: () => '<div class="kv">1</div>' });
  const a = { iid: 't1-park#1', tpl: 't1-park', size: '2x1', cfg: {} };
  const b = { iid: 't1-park#2', tpl: 't1-park', size: '2x1', cfg: {} };
  const draw = (data) => {
    const items = [a, b];
    return board.renderBoardHTML(items, pack(items, 4), { editing: false, cols: 4, data });
  };
  const err = { phase: 'error', error: 'x' };
  // A phase-less envelope is the one non-failed record that still parks.
  const waiting = {};
  const all = draw({ [a.iid]: err, [b.iid]: err });
  assert.match(all, /kit-tray__label" id="w-parked-label">Couldn’t read these widgets</);
  const some = draw({ [a.iid]: err, [b.iid]: waiting });
  assert.match(some, /kit-tray__label" id="w-parked-label">Parked, 1 couldn’t be read</);
  const none = draw({ [a.iid]: waiting, [b.iid]: waiting });
  assert.match(none, /kit-tray__label" id="w-parked-label">Parked, waiting on a reading</);
});

test('the outer slot is never a second region with the same name; the tray keeps the name', async () => {
  const { board, pack } = await mods();
  board.registerWidget('t1-name', { title: 'Named', sizes: ['2x1'], quiet: false, render: () => '<div class="kv">1</div>' });
  board.registerWidget('t1-name-park', { title: 'Parks', sizes: ['2x1'], load: async () => ({}), render: () => '<div class="kv">1</div>' });
  const items = [
    { iid: 't1-name#1', tpl: 't1-name', size: '2x1', cfg: {} },
    { iid: 't1-name-park#1', tpl: 't1-name-park', size: '2x1', cfg: {} },
  ];
  const html = board.renderBoardHTML(items, pack(items, 4), { editing: false, cols: 4, data: { 't1-name-park#1': { phase: 'error', error: 'x' } } })
    + board.quietRowHTML([{ item: { iid: 'q#1', tpl: 'nope' }, stmt: 'Nothing here.' }], 0, 4, false);
  assert.doesNotMatch(html, /<section class="wcard[^"]*"[^>]*aria-label=/);
  assert.match(html, /<section class="kit-tray wtray" id="w-t1-name#1" aria-labelledby="w-t1-name#1-label">/);
  assert.match(html, /aria-labelledby="w-quiet-label"/);
  assert.match(html, /aria-labelledby="w-parked-label"/);
});

test('the bare and tinted chromes never paint over the inverse card, and the frame keeps the nested radius', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles', '20-today.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.board\[data-chrome="bare"\] \.wcard \.wcardface:not\(\.kit-card--inv\)\s*\{/);
  assert.match(css, /\.board\[data-chrome="tinted"\] \.wcard \.wcardface:not\(\.kit-card--inv\)\s*\{/);
  assert.doesNotMatch(css, /\.board\[data-chrome="(?:bare|tinted)"\] \.wcard \.wcardface\s*\{/);
  assert.match(css, /\.wcard > \.kit-tray \{[^}]*padding: var\(--tray-pad\);/);
  assert.match(css, /\.wcard \.wcardface \{[^}]*padding: var\(--space-2\) var\(--space-3\);/);
  assert.match(css, /\.wcard \.wsub \{ margin-bottom: var\(--space-1\); \}/);
});
