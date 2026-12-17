'use strict';

// tests/r19-d-today-desk-page.test.js — 1.9 Plan D, Today Task 13: the brief
// band leaves; the desk carries it. The page is one head (day, week, Edit
// widgets, Present), the What's missing block when there are lines, and the
// board of desk tiles. None of the old band markup is drawn.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const EVIL = '<img src=x onerror=alert(1)>';
const ARTISTS = [{ id: 'ws-a', name: EVIL }];

const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;
const unref = (t) => { if (t && typeof t.unref === 'function') t.unref(); return t; };
const TIMERS = {
  setTimeout: (fn, ms, ...a) => unref(realSetTimeout(fn, ms, ...a)),
  setInterval: (fn, ms, ...a) => unref(realSetInterval(fn, ms, ...a)),
};
const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
};

let H; let V; let BV; let restore; let fresh = 0;

test.afterEach(() => { if (restore) { restore(); restore = null; } });

async function boot() {
  const doc = new KitDocument();
  await mount(doc, '<div id="sa-board-live" class="sr" aria-live="polite" role="status"></div>');
  restore = install(doc, { localStorage: memoryStorage(), ...TIMERS });
  fresh += 1;
  H = await import(url('screens', 'today', 'handlers.js') + '?desk-page=' + fresh);
  V = await import(url('screens', 'today', 'view.js'));
  BV = await import(url('screens', 'today', 'brief-view.js'));
  await import(url('screens', 'today', 'widgets', 'index.js'));
  H.initBoard({ artists: ARTISTS, activeArtistId: 'ws-a' });
}

const MASTHEAD = { line: 'Week ending Sun, Nov 9', endLabel: 'Week ending Sun, Nov 9', ageText: '3 days ago', sinceLastSeen: null };
const missingLine = (over = {}) => ({
  kind: 'gap', platform: 'instagram', label: 'Instagram gap', text: 'No reading this week.',
  artistId: 'ws-a', artistName: EVIL, action: null, ...over,
});
const vmOf = (missing) => ({
  datasetDate: '2026-11-09', workspaceName: EVIL, findings: { tierGraded: false },
  advisory: { days: null }, integrity: { gate: 'not-paired' },
  brief: { masthead: MASTHEAD, missing, coverage: { summary: { text: '' }, chips: [] }, whatChanged: { top: null, more: [], also: [], moreCount: 0 }, needsYou: {}, roster: { state: 'empty' } },
});
const render = (vm, extra = {}) => V.renderTodayBoardPage(vm, { collectRole: 'writer', activeArtistId: 'ws-a' }, { ...H.boardSnapshot(), today: '2026-11-12', ...extra });
const count = (s, re) => (s.match(re) || []).length;

test('one head, then the board of eight desk tiles, with none of the old band', async () => {
  await boot();
  const html = render(vmOf([]));
  assert.equal(count(html, /<header class="pa-head"/g), 1);
  assert.equal(count(html, /<h1[ >]/g), 1);
  assert.ok(html.indexOf('pa-head') < html.indexOf('id="sa-board"'), 'the head sits above the board');
  for (const t of ['desk-streams', 'desk-capture', 'desk-needs', 'desk-coverage', 'desk-changed', 'desk-next', 'desk-unusual', 'desk-since']) {
    assert.ok(html.includes('data-tpl="' + t + '"') || html.includes(t), t + ' is on the board');
  }
  assert.doesNotMatch(html, /tb-brief|tb-changed|tb-needs|tb-roster|tb-masthead/);
});

test('an artist name with markup is escaped in the tiles and the head', async () => {
  await boot();
  const html = render(vmOf([missingLine()]));
  assert.ok(!html.includes(EVIL), 'the raw name never appears');
  assert.doesNotMatch(html, /<img src=x onerror/);
});

test('Edit widgets sits in the head beside Present, once, with the day chip', async () => {
  await boot();
  const html = render(vmOf([]));
  const head = html.slice(html.indexOf('<header class="pa-head"'), html.indexOf('</header>'));
  assert.match(head, /pa-head__actions[\s\S]*>Edit widgets<[\s\S]*Present this week/);
  assert.equal(count(html, />Edit widgets</g), 1);
  assert.ok(head.includes('Thu, Nov 12 · week 46'), 'the day chip');
  assert.match(html, /id="tb-edit-hint"[^>]*hidden/, 'the hint line is hidden while viewing');
});

test('editing puts Restore defaults and Done in the head and shows the hint line under it', async () => {
  await boot();
  const html = render(vmOf([]), { editing: true });
  const headEnd = html.indexOf('</header>');
  const head = html.slice(html.indexOf('<header class="pa-head"'), headEnd);
  assert.match(head, /data-action="reset">Restore defaults</);
  assert.match(head, /data-action="edit"[^>]*>Done</);
  assert.equal(count(html, />Edit widgets</g), 0, 'no second Edit widgets while editing');
  assert.equal(count(html, />Done</g), 1);
  const hintAt = html.indexOf('id="tb-edit-hint"');
  assert.ok(hintAt > headEnd, 'the hint sits under the head');
  assert.doesNotMatch(html.slice(hintAt, hintAt + 120), /hidden/);
  assert.match(html, /Drag to move, or <kbd>Tab<\/kbd>/);
});

test('the edit controls swap in place for the board verbs (editControlsHTML / editHintHTML)', async () => {
  await boot();
  assert.match(BV.editControlsHTML(false), /id="widgets-band-head"[\s\S]*>Edit widgets</);
  assert.match(BV.editControlsHTML(true), /Restore defaults[\s\S]*Done/);
  assert.match(BV.editHintHTML(true), /Esc/);
  assert.match(BV.editHintHTML(false), /hidden/);
});

test('What’s missing draws above the board when there are lines, and not otherwise', async () => {
  await boot();
  const withLines = render(vmOf([missingLine()]));
  assert.ok(withLines.includes('tb-missing'));
  assert.ok(withLines.indexOf('tb-missing') < withLines.indexOf('id="sa-board"'));
  assert.ok(withLines.includes('Instagram gap'));
  const none = render(vmOf([]));
  assert.ok(!none.includes('tb-missing'));
});
