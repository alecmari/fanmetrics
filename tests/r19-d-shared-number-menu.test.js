'use strict';

// tests/r19-d-shared-number-menu.test.js — 1.9 Plan D, Group 0, Task 4a: the
// number menu. A figure's wrapper carries numAttrs(...); right-click, the
// Menu key or Shift+F10 open one kit menu (Copy value, Show source, Pin to
// report) as one layer on the focus stack, in its own root on <body>.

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

let NM;
let KIT;
let FL;
let EV;
let POP;
let doc;
let restore;
let clipboard;
let toasts;
const ACT = (name) => EV.getRegisteredAction(name);

test.before(async () => {
  NM = await import(url('components', 'number-menu.js'));
  KIT = await import(url('components', 'kit', 'index.js'));
  FL = await import(url('core', 'focus-layers.js'));
  EV = await import(url('core', 'events.js'));
  POP = await import(url('components', 'popover.js'));
});
test.beforeEach(() => {
  doc = new KitDocument();
  clipboard = { writes: [], fail: false, writeText(v) { if (this.fail) return Promise.reject(new Error('denied')); this.writes.push(v); return Promise.resolve(); } };
  toasts = [];
  restore = install(doc, { navigator: { clipboard }, __SA_TOAST_SPY__: (t) => toasts.push(t) });
  FL.__resetFocusLayersForTest();
});
test.afterEach(() => {
  NM.closeNumberMenu({ restoreFocus: false });
  FL.__resetFocusLayersForTest();
  restore();
});

const HOST = (extra = '') => `<span${NM.numAttrs({ ref: 'stat:spotify:listeners', value: '12,408', label: 'Monthly listeners', asOf: '2026-11-09', src: 'src-spotify-listeners' })}${extra}>`
  + KIT.sourceTrigger({ id: 'src-spotify-listeners', label: '12,408' }) + '</span>';

test('numAttrs writes the contract and refuses a missing number', () => {
  assert.equal(NM.numAttrs({ ref: 'stat:a', value: '5', label: 'Posts' }),
    ' data-num="stat:a" data-num-value="5" data-num-label="Posts" data-context-action="num-menu" draggable="true"');
  for (const value of [null, undefined, '']) assert.throws(() => NM.numAttrs({ ref: 'stat:a', value }), /value/);
  assert.throws(() => NM.numAttrs({ ref: '', value: '5' }), /ref/);
});
test('numAttrs: the optional parts, in order, every value escaped', () => {
  assert.equal(
    NM.numAttrs({ ref: 'stat:a', value: '≈ 1.2K', label: 'A "b" <c>', asOf: '2026-11-09T22:12:00.000Z', src: 'src-a', we: { from: '2026-11-01', to: '2026-11-08', series: 'ig:likes' } }),
    ' data-num="stat:a" data-num-value="≈ 1.2K" data-num-label="A &quot;b&quot; &lt;c&gt;" data-num-asof="2026-11-09" data-num-src="src-a"'
    + ' data-context-action="num-menu" draggable="true" data-we-from="2026-11-01" data-we-to="2026-11-08" data-we-series="ig:likes"');
  assert.doesNotMatch(NM.numAttrs({ ref: 'stat:a', value: '5', asOf: 'last week' }), /asof/, 'an asOf that is not a day is left out');
  assert.doesNotMatch(NM.numAttrs({ ref: 'stat:a', value: '5', we: { from: '2026-11-01' } }), /data-we-/, 'a window needs both ends');
});
test('SHARED-F I4: numAttrs takes the number’s artist; the menu items carry it; a window takes it too', async () => {
  assert.equal(NM.numAttrs({ ref: 'stat:a', value: '5', label: 'Posts', accountId: 'acc-b' }),
    ' data-num="stat:a" data-num-value="5" data-num-label="Posts" data-num-account="acc-b" data-context-action="num-menu" draggable="true"');
  assert.match(NM.numAttrs({ ref: 'stat:a', value: '5', accountId: 'a"b' }), /data-num-account="a&quot;b"/);
  assert.match(NM.numAttrs({ ref: 'stat:a', value: '5', we: { from: '2026-11-01', to: '2026-11-08', accountId: 'acc-c' } }), /data-we-account="acc-c"/);
  assert.match(NM.numAttrs({ ref: 'stat:a', value: '5', accountId: 'acc-b', we: { from: '2026-11-01', to: '2026-11-08' } }), /data-we-account="acc-b"/, 'a move on a number is that number’s artist’s');
  const [host] = await mount(doc, `<span${NM.numAttrs({ ref: 'stat:a', value: '5', label: 'Posts', accountId: 'acc-b', we: { from: '2026-11-01', to: '2026-11-08' } })}>5</span>`);
  const items = NM.numberMenuItems(host);
  assert.equal(items.find((i) => i.action === 'pin-to-report').dataAttrs['num-account'], 'acc-b');
  assert.equal(items.find((i) => i.action === 'what-else-open').dataAttrs['we-account'], 'acc-b');
});
test('items in order; Show source only with a card trigger', async () => {
  const [host] = await mount(doc, HOST());
  assert.deepEqual(NM.numberMenuItems(host).map((i) => i.label), ['Copy value', 'Show source', 'Pin to Reports']);
  assert.deepEqual(NM.numberMenuItems(host).map((i) => i.action), ['num-copy', 'num-source', 'pin-to-report']);
  assert.deepEqual(NM.numberMenuItems(host)[1].keys, ['I']);
  assert.equal(NM.numberMenuItems(host)[2].dataAttrs['num-value'], '12,408', 'each item carries the host’s data-num* attributes');
  const [bare] = await mount(doc, `<span${NM.numAttrs({ ref: 'stat:b', value: '7', label: 'Posts' })}>7</span>`);
  assert.deepEqual(NM.numberMenuItems(bare).map((i) => i.label), ['Copy value', 'Pin to Reports']);
  const [noTrig] = await mount(doc, `<span${NM.numAttrs({ ref: 'stat:c', value: '7', src: 'src-c' })}>7</span>`);
  assert.deepEqual(NM.numberMenuItems(noTrig).map((i) => i.label), ['Copy value', 'Pin to Reports'], 'a src without its trigger inside gets no Show source');
});
test('opens on contextmenu as one layer; Escape closes it and focus returns to the number', async () => {
  const [host] = await mount(doc, HOST()); const trig = host.querySelector('.kit-source-trigger'); trig.focus();
  ACT('num-menu')(host, {}, 'contextmenu', { clientX: 0, clientY: 0, target: trig, preventDefault() {} });
  assert.ok(doc.getElementById('num-menu-root').querySelector('[role="menu"].kit-menu'));
  assert.equal(doc.getElementById('num-menu-root').parentNode, doc.body, 'the root sits on <body>');
  assert.equal(doc.activeElement.textContent, 'Copy value');
  assert.ok(FL.topLayer());
  FL.handleLayerKeydown({ key: 'Escape', target: doc.activeElement, preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(NM.isNumberMenuOpen(), false); assert.equal(doc.activeElement, trig);
  assert.equal(FL.topLayer(), null);
  assert.equal(doc.getElementById('num-menu-root').children.length, 0, 'the menu is gone from the page');
});
test('placement: at the pointer, or at the host from the keyboard, clamped inside the viewport', async () => {
  const [host] = await mount(doc, HOST());
  host.box = { left: 300, top: 200, width: 80, height: 20 };
  NM.openNumberMenu(host, { x: 0, y: 0 });
  const root = doc.getElementById('num-menu-root');
  assert.equal(root.style.left, '324px'); assert.equal(root.style.top, '220px');
  NM.openNumberMenu(host, { x: 40, y: 60 });
  assert.equal(root.style.left, '40px'); assert.equal(root.style.top, '60px');
  NM.openNumberMenu(host, { x: 5000, y: 5000 });
  assert.ok(parseInt(root.style.left, 10) < 1280); assert.ok(parseInt(root.style.top, 10) < 800);
  assert.equal(FL.topLayer() && typeof FL.topLayer().id, 'number', 'reopening keeps one layer');
  NM.closeNumberMenu({ restoreFocus: false });
  assert.equal(FL.topLayer(), null);
});
test('a press outside closes it without moving focus; a press inside does not', async () => {
  const [host] = await mount(doc, HOST() + '<button id="away">Away</button>');
  const trig = host.querySelector('.kit-source-trigger'); trig.focus();
  NM.openNumberMenu(host, { x: 10, y: 10 });
  const item = doc.getElementById('num-menu-root').querySelector('.kit-menu__item');
  doc.fire('pointerdown', { target: item });
  assert.equal(NM.isNumberMenuOpen(), true);
  doc.fire('pointerdown', { target: doc.getElementById('away') });
  assert.equal(NM.isNumberMenuOpen(), false);
  assert.equal(doc.activeElement, item, 'focus is not moved by an outside press');
  assert.equal(doc.listenersOf('pointerdown', true).length, 0, 'the outside-press listener exists only while open');
});
test('review focus 2: inside a row with its own context menu, the number is the host', async () => {
  const [row] = await mount(doc, `<div data-context-action="pitching-row-menu" data-row-key="k1">${HOST()}</div>`);
  const trig = row.querySelector('.kit-source-trigger');
  assert.equal(trig.closest('[data-context-action]').getAttribute('data-context-action'), 'num-menu');
  trig.focus();
  ACT('num-menu')(trig.closest('[data-context-action]'), {}, 'contextmenu', { clientX: 0, clientY: 0, target: trig, preventDefault() {} });
  assert.equal(doc.querySelectorAll('[role="menu"]').length, 1, 'one menu, the number’s');
  FL.handleLayerKeydown({ key: 'Escape', target: doc.activeElement, preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(NM.isNumberMenuOpen(), false); assert.equal(doc.activeElement, trig);
});
test('SHARED-F M2: from the pointer, Escape never returns focus to an untabbable row trigger inside the number', async () => {
  const trig = KIT.sourceTrigger({ id: 'src-x', label: '12', inRow: true });
  const [row] = await mount(doc, `<div data-row tabindex="0"><span${NM.numAttrs({ ref: 'r:x', value: '12', label: 'X', src: 'src-x' })}>${trig}<button id="nb">Open</button></span></div>`);
  const host = row.querySelector('[data-num]');
  doc.body.focus && doc.body.focus();
  assert.equal(NM.openNumberMenu(host, { x: 10, y: 10 }), true);
  FL.handleLayerKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.notEqual(doc.activeElement && doc.activeElement.getAttribute && doc.activeElement.getAttribute('tabindex'), '-1');
  assert.equal(doc.activeElement, doc.getElementById('nb'), 'the first control that takes Tab');
});
test('SHARED-F m5: with no inner control that takes Tab, Escape returns focus to the row, not the page title', async () => {
  const trig = KIT.sourceTrigger({ id: 'src-y', label: '12', inRow: true });
  await mount(doc, `<h1 id="pt" tabindex="-1">Page</h1><div id="r" data-row tabindex="0"><span${NM.numAttrs({ ref: 'r:y', value: '12', label: 'Y', src: 'src-y' })}>${trig}</span></div>`);
  const r = doc.getElementById('r');
  const host = r.querySelector('[data-num]');
  // The row itself is focused (it contains the number): focus comes back to it.
  r.focus();
  assert.equal(NM.openNumberMenu(host, { x: 10, y: 10 }), true);
  FL.handleLayerKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(doc.activeElement, r, 'the focused row');
  // Nothing focused: the number takes no Tab and its trigger is tabindex -1, so the row.
  doc.body.focus && doc.body.focus();
  assert.equal(NM.openNumberMenu(host, { x: 10, y: 10 }), true);
  FL.handleLayerKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(doc.activeElement, r, 'the number’s row');
  assert.notEqual(doc.activeElement, doc.getElementById('pt'));
  // A number that takes Tab itself keeps focus on the number.
  host.setAttribute('tabindex', '0');
  doc.body.focus && doc.body.focus();
  NM.openNumberMenu(host, { x: 10, y: 10 });
  FL.handleLayerKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(doc.activeElement, host, 'the number itself');
});

test('num-menu takes contextmenu only', async () => {
  const [host] = await mount(doc, HOST());
  ACT('num-menu')(host, {}, 'click', { clientX: 0, clientY: 0, target: host, preventDefault() {} });
  assert.equal(NM.isNumberMenuOpen(), false);
});
test('Copy value copies the number as drawn and says so', async () => {
  const [host] = await mount(doc, HOST()); NM.openNumberMenu(host, { x: 10, y: 10 });
  const copy = doc.getElementById('num-menu-root').querySelector('[data-action="num-copy"]');
  await ACT('num-copy')(copy, {}, 'click');
  assert.deepEqual(clipboard.writes, ['12,408']);
  assert.deepEqual(toasts.at(-1), { kind: 'success', text: 'Copied 12,408.' });
  assert.equal(NM.isNumberMenuOpen(), false);
});
test('a refused copy says it could not copy', async () => {
  clipboard.fail = true;
  const [host] = await mount(doc, HOST()); NM.openNumberMenu(host, { x: 10, y: 10 });
  const copy = doc.getElementById('num-menu-root').querySelector('[data-action="num-copy"]');
  await ACT('num-copy')(copy, {}, 'click');
  assert.deepEqual(toasts.at(-1), { kind: 'error', text: 'Could not copy.' });
});
test('Show source closes the menu, focuses the trigger and opens its card', async () => {
  const [host] = await mount(doc, HOST()); const trig = host.querySelector('.kit-source-trigger');
  const opened = [];
  NM.__setOpenPopoverForTest((t) => { opened.push(t); return true; });
  try {
    NM.openNumberMenu(host, { x: 10, y: 10 });
    const item = doc.getElementById('num-menu-root').querySelector('[data-action="num-source"]');
    ACT('num-source')(item, {}, 'click');
    assert.equal(NM.isNumberMenuOpen(), false);
    assert.equal(doc.activeElement, trig);
    assert.deepEqual(opened, [trig]);
  } finally { NM.__setOpenPopoverForTest(null); }
  assert.equal(typeof POP.openPopover, 'function');
});
test('no new capture-phase keydown listener (the R71 list is unchanged)', () => {
  assert.doesNotMatch(read('renderer/social/components/number-menu.js'), /addEventListener\(\s*['"]keydown['"][^)]*,\s*(?:true|\{[^}]*capture:\s*true)/);
});
test('paints with nodesFromMarkup, never innerHTML; app.js imports it; the root is fixed', () => {
  const src = read('renderer/social/components/number-menu.js');
  assert.match(src, /nodesFromMarkup\(/); assert.doesNotMatch(src, /\.innerHTML\s*=|insertAdjacentHTML/);
  assert.match(read('renderer/social/app.js'), /import '\.\/components\/number-menu\.js';/);
  assert.match(read('renderer/social/styles/13-shared-number-menu.css'), /#num-menu-root\s*\{[^}]*position:\s*fixed/);
});
