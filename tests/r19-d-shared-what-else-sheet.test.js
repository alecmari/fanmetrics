'use strict';

// tests/r19-d-shared-what-else-sheet.test.js — 1.9 Plan D, Group 0, Task 7b:
// the "What else happened" sheet. W on a focused move (an element carrying
// data-we-from / data-we-to) opens it in the one sheet host, with the kit
// skeleton first; groups paint in the model's order, each line's day is its
// source trigger when it has facts, the owner's words sit apart in a
// blockquote; closing puts the screen's popover context back; the number
// menu offers it only on a move; Pin to report pins the sheet as evidence.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function memoryStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key(i) { return Array.from(m.keys())[i] ?? null; },
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(k, String(v)); },
    removeItem(k) { m.delete(k); },
    clear() { m.clear(); },
  };
}

const FACTS = { source: 'scrape', capturedAt: '2026-11-05T10:00:00.000Z', capturedBy: null, dataThrough: '2026-11-04', dataThroughBasis: 'reported', precision: 'exact', basis: null };
const ANSWER = { available: true, window: { from: '2026-11-03', to: '2026-11-09' }, sourceFacts: FACTS,
  heldHere: { thisMacOnly: true, tables: ['events', 'journal_notes', 'comments'], text: 'Comments, events and notes stay on this Mac, so this shows what this Mac holds.' },
  groups: [
    { kind: 'capture', label: 'How this was captured', measurement: true, baseRate: null, baseRateReason: 'measurement', baseRateText: null,
      items: [{ type: 'gap', day: '2026-11-04', text: 'Spotify: no reading for 9 days, Oct 26 to Nov 4', sourceFacts: FACTS }] },
    { kind: 'posts', label: 'Posts published', measurement: false, baseRateReason: null,
      baseRateText: 'Posts landed in 9 of the last 12 weeks; 7 of those had no unusual move',
      items: [{ day: '2026-11-03', at: '2026-11-03T18:00:00.000Z', text: 'A reel posted Nov 3', caption: 'Thanks to everyone who came, because of the radio spot', sourceFacts: null }] },
    { kind: 'notes', label: 'Your notes', measurement: false, baseRateReason: 'no-series', baseRateText: null,
      items: [{ day: '2026-11-05', text: 'Note written Nov 5', body: '<b>Big</b> week', sourceFacts: null }] },
  ] };

let WE; let WK; let NM; let FL; let POP; let POPC; let PK; let SH; let EV; let P; let U; let STATE;
let doc; let restore; let calls; let answerFn; let toasts;
const ACT = (name) => EV.getRegisteredAction(name);
const tick = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
const key = (k) => ({ key: k, target: doc.activeElement, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() {}, stopPropagation() {} });
const root = () => doc.getElementById('what-else-root');

test.before(async () => {
  WE = await import(url('overlays', 'what-else', 'index.js'));
  WK = await import(url('overlays', 'what-else', 'keys.js'));
  NM = await import(url('components', 'number-menu.js'));
  FL = await import(url('core', 'focus-layers.js'));
  POP = await import(url('components', 'popover.js'));
  POPC = await import(url('components', 'popover-content.js'));
  PK = await import(url('components', 'peek.js'));
  SH = await import(url('components', 'sheet-host.js'));
  EV = await import(url('core', 'events.js'));
  P = await import(url('adapters', 'pins-adapter.js'));
  U = await import(url('core', 'undo-stack.js'));
  ({ state: STATE } = await import(url('state', 'index.js')));
});
test.beforeEach(() => {
  doc = new KitDocument();
  calls = [];
  toasts = [];
  answerFn = async () => ANSWER;
  restore = install(doc, { localStorage: memoryStorage(), __SA_TOAST_SPY__: (t) => toasts.push(t) });
  doc.window.api = { v2: { crossData: { whatElse: { load: (accountId, range) => { calls.push([accountId, range]); return answerFn(); } } } } };
  FL.__resetFocusLayersForTest();
  SH.__resetSheetHostsForTest();
  WE.__resetWhatElseForTest();
  POP.setPopoverContext(null);
  U.clearUndo();
  STATE.activeArtistId = 'acc-mel';
  STATE.workspace = { artists: ARTISTS };
});
test.afterEach(() => {
  WE.__resetWhatElseForTest();
  NM.closeNumberMenu({ restoreFocus: false });
  SH.__resetSheetHostsForTest();
  FL.__resetFocusLayersForTest();
  U.clearUndo();
  restore();
});

const ARTISTS = [{ id: 'acc-mel', name: 'Elias Thorne' }, { id: 'acc-delia', name: 'Delia <Marsh>' }];
const MOVE = '<div data-we-from="2026-11-03" data-we-to="2026-11-09" data-we-series="streams:spotify"><button id="b">Week of Nov 3</button></div>';

test('W on a move opens the sheet for its window', async () => {
  await mount(doc, MOVE);
  WK.initWhatElseKey(doc);
  doc.getElementById('b').focus();
  const ev = doc.key('w'); await tick();
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(calls, [['acc-mel', { from: '2026-11-03', to: '2026-11-09', seriesKey: 'streams:spotify' }]]);
  assert.equal(doc.getElementById('what-else-title').textContent, 'What else happened');
  assert.equal(root().parentNode, doc.body, 'the root sits on <body>, outside #app');
  assert.equal(WK.initWhatElseKey(doc), false, 'idempotent per document');
  // Escape returns focus to the move.
  assert.equal(FL.handleLayerKeydown(key('Escape')), true);
  assert.equal(doc.activeElement, doc.getElementById('b'));
  assert.equal(WE.isWhatElseOpen(), false);
});

test('no series: the load asks for the window only', async () => {
  await mount(doc, '<div data-we-from="2026-11-03" data-we-to="2026-11-09"><button id="b">x</button></div>');
  WK.initWhatElseKey(doc);
  doc.getElementById('b').focus(); doc.key('W'); await tick();
  assert.deepEqual(calls, [['acc-mel', { from: '2026-11-03', to: '2026-11-09' }]]);
});

test('W does nothing while typing, with a modifier, outside a move, or under a layer', async () => {
  await mount(doc, MOVE + '<div data-we-from="2026-11-03" data-we-to="2026-11-09"><input id="i" type="text"></div><button id="out">Out</button><div id="layer"><button id="lb">L</button></div>');
  WK.initWhatElseKey(doc);
  doc.getElementById('i').focus(); doc.key('w'); await tick();
  doc.getElementById('b').focus(); doc.key('w', { metaKey: true }); doc.key('w', { ctrlKey: true }); doc.key('w', { altKey: true }); doc.key('w', { repeat: true });
  doc.key('w', { defaultPrevented: true }); await tick();
  doc.getElementById('out').focus(); doc.key('w'); await tick();
  FL.pushLayer({ root: doc.getElementById('layer'), modal: true });
  doc.getElementById('b').focus(); const ev = doc.key('w'); await tick();
  assert.equal(ev.defaultPrevented, false, 'a key it does not take passes untouched');
  assert.deepEqual(calls, []);
  assert.equal(root(), null);
});

// SHARED-F I4 rewrote this test: W with no artist used to do nothing and say
// nothing (a dead control under All artists). It still protects: no load
// runs and no sheet opens without an artist; now the person is told why.
test('W with no artist at all loads nothing and says to choose one', async () => {
  STATE.activeArtistId = null;
  await mount(doc, MOVE);
  WK.initWhatElseKey(doc);
  doc.getElementById('b').focus(); doc.key('w'); await tick();
  assert.deepEqual(calls, []);
  assert.equal(WE.isWhatElseOpen(), false);
  assert.deepEqual(toasts.at(-1), { kind: 'info', text: 'Choose an artist to see what else happened.' });
});

test('SHARED-F I4: a move that names its artist opens for that artist, under All artists or another artist', async () => {
  STATE.activeArtistId = null;
  await mount(doc, '<div data-we-from="2026-11-03" data-we-to="2026-11-09" data-we-account="acc-delia"><button id="b">x</button></div>');
  WK.initWhatElseKey(doc);
  doc.getElementById('b').focus(); doc.key('w'); await tick();
  assert.deepEqual(calls, [['acc-delia', { from: '2026-11-03', to: '2026-11-09' }]]);
  // The sheet's Pin files the evidence under the artist it shows.
  const pin = root().querySelector('[data-action="what-else-pin"]');
  assert.equal(pin.getAttribute('data-we-account'), 'acc-delia');
  ACT('what-else-pin')(pin, { activeArtistId: 'acc-mel', workspace: { artists: ARTISTS } }, 'click');
  assert.equal(P.reportPinsFor('acc-delia').length, 1);
  assert.equal(P.reportPinsFor('acc-mel').length, 0);
  WE.closeWhatElse();
  // The click path (Today's "Review N", the menu item) reads it the same way.
  calls.length = 0;
  const [btn] = await mount(doc, '<button data-action="what-else-open" data-we-from="2026-11-03" data-we-to="2026-11-09" data-we-account="acc-delia">Review 2</button>');
  await ACT('what-else-open')(btn, { activeArtistId: 'acc-mel', workspace: { artists: ARTISTS } }, 'click');
  assert.deepEqual(calls.map((c) => c[0]), ['acc-delia']);
});

test('SHARED-F I-2: the active artist’s own sheet has no “For” line', async () => {
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', accountId: 'acc-mel', opener: null, ctx: { activeArtistId: 'acc-mel', workspace: { artists: ARTISTS } } });
  assert.equal(root().querySelector('.we-artist'), null);
  assert.doesNotMatch(root().textContent, /For Elias Thorne/);
  ACT('what-else-pin')(root().querySelector('[data-action="what-else-pin"]'), { activeArtistId: 'acc-mel', workspace: { artists: ARTISTS } }, 'click');
  assert.equal(P.reportPinsFor('acc-mel')[0].label, 'What else happened, Nov 3 to Nov 9');
});

test('SHARED-F I-2: another artist’s sheet names them in the head, the live text and the pin label', async () => {
  const ctx = { activeArtistId: 'acc-mel', workspace: { artists: ARTISTS } };
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', accountId: 'acc-delia', opener: null, ctx });
  const line = root().querySelector('.we-head .we-artist');
  assert.ok(line, 'the head carries the artist line');
  // Escaped: an unescaped <Marsh> would parse as an element and drop out of the text.
  assert.equal(line.textContent, 'For Delia <Marsh>');
  assert.equal(line.children.length, 0, 'the name is text, not markup');
  assert.equal(root().querySelector('[role="status"]').textContent, 'What else happened for Delia <Marsh>, Nov 3 to Nov 9.', 'the live text says whose');
  ACT('what-else-pin')(root().querySelector('[data-action="what-else-pin"]'), ctx, 'click');
  assert.equal(P.reportPinsFor('acc-delia')[0].label, 'What else happened for Delia <Marsh>, Nov 3 to Nov 9');
  // Under All artists the line shows too.
  WE.closeWhatElse();
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', accountId: 'acc-delia', opener: null, ctx: { activeArtistId: null, workspace: { artists: ARTISTS } } });
  assert.equal(root().querySelector('.we-artist').textContent, 'For Delia <Marsh>');
});

test('SHARED-F I-2: an account not in the artist list says so and loads nothing', async () => {
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', accountId: 'acc-gone', opener: null, ctx: { activeArtistId: 'acc-mel', workspace: { artists: ARTISTS } } });
  assert.deepEqual(calls, []);
  assert.equal(WE.isWhatElseOpen(), false);
  assert.deepEqual(toasts.at(-1), { kind: 'info', text: 'This artist is not in your list.' });
});

test('SHARED-F I4: Review with no artist at all says to choose one', async () => {
  const [btn] = await mount(doc, '<button data-action="what-else-open" data-we-from="2026-11-03" data-we-to="2026-11-09">Review 2</button>');
  await ACT('what-else-open')(btn, { activeArtistId: null }, 'click');
  assert.deepEqual(calls, []);
  assert.deepEqual(toasts.at(-1), { kind: 'info', text: 'Choose an artist to see what else happened.' });
});

test('loading shows the kit skeleton and says Loading; the result replaces it', async () => {
  let resolve; answerFn = () => new Promise((r) => { resolve = r; });
  const done = WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  assert.ok(root().querySelector('.kit-skel'));
  assert.equal(root().querySelector('[role="status"]').textContent, 'Loading what else happened.');
  resolve(ANSWER); await done;
  assert.equal(root().querySelector('.kit-skel'), null);
  const labels = Array.from(root().querySelectorAll('.kit-tray__label')).map((n) => n.textContent);
  assert.deepEqual(labels, ['Posts published', 'Your notes', 'How this was captured']);
  assert.equal(root().querySelector('.we-range').textContent, 'Nov 3 to Nov 9');
  assert.equal(root().querySelector('.we-rate').textContent, 'Posts landed in 9 of the last 12 weeks; 7 of those had no unusual move');
  assert.match(root().textContent, /Comments, events and notes stay on this Mac/);
});

test('the quote is drawn apart from the line, in a blockquote, and escaped', async () => {
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  const items = root().querySelectorAll('.we-item');
  assert.equal(items[0].querySelector('.we-line').textContent, 'A reel posted Nov 3');
  assert.equal(items[0].querySelector('blockquote.we-quote').textContent, '“Thanks to everyone who came, because of the radio spot”');
  assert.equal(items[1].querySelector('blockquote.we-quote').textContent, '“<b>Big</b> week”', 'the owner’s words are text, never markup');
  assert.equal(items[1].querySelector('b'), null);
  // The capture line's day is its source trigger; a line without facts has the day as text.
  assert.ok(items[2].querySelector('.kit-source-trigger'));
  assert.equal(items[0].querySelector('.kit-source-trigger'), null);
  assert.equal(items[0].querySelector('.we-day').textContent, 'Nov 3');
});

// SHARED-F I3 rewrote this test: the sheet's cards no longer ride in the
// screen's popover context (the host keeps them beside it). It still
// protects: the sheet's cards and the screen's both open while it is up, and
// after close the screen's context is the very object it set.
test('the sheet’s cards open while it is up; the screen’s popover context is never replaced', async () => {
  const before = { sourceCards: new Map([['src-a', { id: 'src-a', source: 'x' }]]) };
  POP.setPopoverContext(before);
  POP.initPopover();
  const card = (id) => POPC.popContent(`src:${id}`, POP.getPopoverContext());
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  assert.equal(POP.getPopoverContext(), before);
  assert.notEqual(card('src-we-capture-0'), '');
  assert.notEqual(card('src-a'), '');
  FL.handleLayerKeydown(key('Escape'));
  assert.equal(POP.getPopoverContext(), before);
  assert.equal(card('src-we-capture-0'), '');
});

test('an unavailable or empty answer is one line and no Pin button', async () => {
  answerFn = async () => ({ available: false, reason: 'span' });
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  assert.equal(root().querySelector('.kit-empty__line').textContent, 'Pick a window of 120 days or less.');
  assert.equal(root().querySelector('[data-action="what-else-pin"]'), null);
  WE.closeWhatElse();
  answerFn = async () => ({ ...ANSWER, groups: [] });
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  assert.equal(root().querySelector('.kit-empty__line').textContent, 'Nothing else is on record for Nov 3 to Nov 9.');
  assert.match(root().querySelector('.we-held').textContent, /stay on this Mac/);
  assert.equal(root().querySelector('[data-action="what-else-pin"]'), null);
  WE.closeWhatElse();
  answerFn = async () => { throw new Error('boom'); };
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  assert.equal(root().querySelector('.kit-empty__line').textContent, 'This could not be read.');
});

test('a window over 120 days asks for the last 120 and says so', async () => {
  await WE.openWhatElse({ from: '2026-06-01', to: '2026-11-09', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  assert.deepEqual(calls, [['acc-mel', { from: '2026-07-12', to: '2026-11-09' }]]);
  assert.equal(root().querySelector('.we-note').textContent, 'Showing Jul 12 to Nov 9, the last 120 days of this window.');
});

test('the number menu offers What else happened only on a move', async () => {
  const attrs = NM.numAttrs({ ref: 'wk:streams', value: '1,204', label: 'Streams', we: { from: '2026-11-03', to: '2026-11-09' } });
  const [onMove] = await mount(doc, `<span${attrs}>1,204</span>`);
  const items = NM.numberMenuItems(onMove);
  assert.equal(items.at(-1).label, 'What else happened');
  assert.equal(items.at(-1).action, 'what-else-open');
  assert.deepEqual(items.at(-1).keys, ['W']);
  assert.deepEqual(items.at(-1).dataAttrs, { 'we-from': '2026-11-03', 'we-to': '2026-11-09' });
  const [inMove] = await mount(doc, `<div data-we-from="2026-11-03" data-we-to="2026-11-09" data-we-series="streams:spotify"><span${NM.numAttrs({ ref: 'x', value: '1' })}>1</span></div>`);
  assert.deepEqual(NM.numberMenuItems(inMove.firstChild).at(-1).dataAttrs, { 'we-from': '2026-11-03', 'we-to': '2026-11-09', 'we-series': 'streams:spotify' });
  const [plain] = await mount(doc, `<span${NM.numAttrs({ ref: 'y', value: '2' })}>2</span>`);
  assert.ok(!NM.numberMenuItems(plain).some((i) => i.label === 'What else happened'));
  // The item opens the sheet for its window and closes the menu.
  NM.openNumberMenu(onMove, {});
  const item = doc.getElementById('num-menu-root').querySelector('[data-action="what-else-open"]');
  await ACT('what-else-open')(item, { activeArtistId: 'acc-mel' }, 'click');
  assert.equal(NM.isNumberMenuOpen(), false);
  assert.deepEqual(calls, [['acc-mel', { from: '2026-11-03', to: '2026-11-09' }]]);
  assert.ok(WE.isWhatElseOpen());
});

test('Pin to Reports pins the sheet as evidence, with Undo', async () => {
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', series: 'streams:spotify', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  const btn = root().querySelector('[data-action="what-else-pin"]');
  assert.ok(btn);
  ACT('what-else-pin')(btn, { activeArtistId: 'acc-mel', route: 'explore' }, 'click');
  const [pin] = P.reportPinsFor('acc-mel');
  assert.equal(pin.kind, 'what-else');
  assert.equal(pin.ref, '2026-11-03..2026-11-09|streams:spotify');
  assert.equal(pin.asOf, '2026-11-09');
  assert.equal(pin.valueText, null);
  assert.equal(pin.label, 'What else happened, Nov 3 to Nov 9');
  assert.equal(toasts.at(-1).text, 'Pinned to Reports: What else happened, Nov 3 to Nov 9.');
  assert.equal((await U.undoLast()).ok, true);
  assert.equal(P.reportPinsFor('acc-mel').length, 0);
  // SHARED-F I4: the button carries the sheet's artist, so it pins with no
  // active artist; with neither, it says to choose one (as before).
  assert.equal(btn.getAttribute('data-we-account'), 'acc-mel');
  assert.equal(btn.textContent.trim(), 'Pin to Reports');
  btn.removeAttribute('data-we-account');
  ACT('what-else-pin')(btn, {}, 'click');
  assert.equal(toasts.at(-1).text, 'Choose an artist to pin this.');
});

test('app.js imports the overlay and binds W once beside the list keys; the listener is bubble phase', () => {
  const app = read('renderer/social/app.js');
  assert.match(app, /import \{ initWhatElseKey \} from '\.\/overlays\/what-else\/keys\.js';/);
  assert.match(app, /initListKeys\(\);[^\n]*\n\s*initWhatElseKey\(\);/);
  const keys = read('renderer/social/overlays/what-else/keys.js');
  assert.doesNotMatch(keys, /addEventListener\(\s*'keydown'[\s\S]*?,\s*true\s*\)/);
  const css = read('renderer/social/styles/13-shared-what-else.css');
  assert.match(css, /\.we-quote\s*\{[^}]*color: var\(--text-2\)/);
});

// ── Fix wave S6-F ────────────────────────────────────────────────────────────

test('S6-F I1: W on the number menu’s own item closes the menu; Escape puts focus back on the number', async () => {
  const [num] = await mount(doc, `<span tabindex="0"${NM.numAttrs({ ref: 'wk:streams', value: '1,204', label: 'Streams', we: { from: '2026-11-03', to: '2026-11-09' } })}>1,204</span>`);
  WK.initWhatElseKey(doc);
  num.focus();
  assert.equal(NM.openNumberMenu(num, {}), true);
  assert.equal(NM.numberMenuHost(), num);
  const item = doc.getElementById('num-menu-root').querySelector('[data-action="what-else-open"]');
  item.focus();
  doc.key('w'); await tick();
  assert.equal(NM.isNumberMenuOpen(), false);
  assert.equal(NM.numberMenuHost(), null);
  assert.ok(WE.isWhatElseOpen());
  assert.equal(calls.length, 1);
  assert.equal(FL.handleLayerKeydown(key('Escape')), true);
  assert.equal(doc.activeElement, num, 'focus is on the number, not on the removed menu item');
});

test('S6-F I1: the click path with a number that cannot take focus never returns focus to a detached node', async () => {
  const [num] = await mount(doc, `<span${NM.numAttrs({ ref: 'wk:x', value: '9', label: 'X', we: { from: '2026-11-03', to: '2026-11-09' } })}>9</span>`);
  let numTries = 0;
  num.focus = () => { numTries += 1; }; // a real <span> without tabindex cannot take focus
  NM.openNumberMenu(num, {});
  const item = doc.getElementById('num-menu-root').querySelector('[data-action="what-else-open"]');
  let itemTries = 0;
  const realFocus = item.focus.bind(item);
  item.focus = () => { itemTries += 1; realFocus(); };
  item.focus(); itemTries = 0;
  await ACT('what-else-open')(item, { activeArtistId: 'acc-mel' }, 'click');
  assert.ok(WE.isWhatElseOpen());
  const before = numTries;
  FL.handleLayerKeydown(key('Escape'));
  assert.equal(itemTries, 0, 'the detached menu item is never the opener');
  assert.ok(numTries > before, 'focus goes back to the number');
});

test('S6-F: W on the sheet’s own Pin button starts no second load', async () => {
  WK.initWhatElseKey(doc);
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  const pin = root().querySelector('[data-action="what-else-pin"]');
  pin.focus();
  const ev = doc.key('w'); await tick();
  assert.equal(ev.defaultPrevented, false);
  assert.equal(calls.length, 1);
});

// ── SHARED-F M5: Peek, then W, then What else, then Escape twice ───────────────

test('SHARED-F M5: W on a move inside Peek opens What else on top; Escape twice returns focus to the row', async () => {
  PK.__resetPeekForTest();
  PK.registerPeek('post', () => ({ title: 'Post p1', html: MOVE }));
  const [list] = await mount(doc, '<div data-list-keys><div data-row tabindex="0" data-peek-action="peek-open" data-peek-kind="post" data-peek-id="p1">R</div></div>');
  const row = list.querySelector('[data-row]'); row.focus();
  WK.initWhatElseKey(doc);
  PK.openPeek({ kind: 'post', id: 'p1', opener: row, ctx: {} });
  const inPeek = doc.getElementById('peek-root').querySelector('#b'); inPeek.focus();
  doc.key('w'); await tick();
  assert.ok(WE.isWhatElseOpen());
  const kids = Array.from(doc.body.children);
  assert.equal(kids[kids.length - 1].id, 'what-else-root', 'What else is on top');
  assert.equal(FL.handleLayerKeydown(key('Escape')), true);
  assert.equal(WE.isWhatElseOpen(), false); assert.equal(PK.isPeekOpen(), true);
  assert.equal(doc.activeElement, inPeek, 'back on the move inside Peek');
  assert.equal(FL.handleLayerKeydown(key('Escape')), true);
  assert.equal(PK.isPeekOpen(), false);
  assert.equal(doc.activeElement, row, 'back on the row');
  PK.__resetPeekForTest();
});

// ── SHARED-F S6 m3, m4, m5 ───────────────────────────────────────────────────

test('SHARED-F S6 m5: a line with source facts but no day still draws its source trigger', async () => {
  answerFn = async () => ({ ...ANSWER, groups: [{ kind: 'capture', label: 'How this was captured', measurement: true, items: [{ text: 'A gap', sourceFacts: FACTS }] }] });
  await WE.openWhatElse({ from: '2026-11-03', to: '2026-11-09', opener: null, ctx: { activeArtistId: 'acc-mel' } });
  const trig = root().querySelector('.we-item .kit-source-trigger');
  assert.ok(trig, 'its source is in reach');
  assert.match(trig.textContent, /Source/);
});

test('SHARED-F S6 m3: a long line wraps inside its column', () => {
  assert.match(read('renderer/social/styles/13-shared-what-else.css'), /\.we-line\s*\{[^}]*overflow-wrap: anywhere/);
});
