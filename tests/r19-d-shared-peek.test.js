'use strict';

// tests/r19-d-shared-peek.test.js — 1.9 Plan D, Group 0, Task 4b: Peek and
// the one sheet host. Space on a list row opens its Peek (one filler per
// kind, returning { title, html, foot?, sourceCards? }); the sheet host mounts
// one kit sheet in its own root on <body>, as one layer, saves the popover
// context once and puts back that very object on close. A screen may open its
// own sheet through openSheetHost; an in-place popover inside #app needs no
// new API.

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

let PK;
let SH;
let FL;
let EV;
let POP;
let POPC;
let NM;
let U;
let SC;
let KIT;
let M;
let doc;
let restore;
const ACT = (name) => EV.getRegisteredAction(name);
const key = (k) => ({ key: k, target: doc.activeElement, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() {}, stopPropagation() {} });
const tick = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

// list-keys turns Space on a row into a click on a momentary hidden button
// that carries the row's other data-* attributes.
function hiddenButtonLike(row) {
  const btn = doc.createElement('button');
  for (const name of ['data-row', 'data-peek-kind', 'data-peek-id']) {
    if (row.hasAttribute(name)) btn.setAttribute(name, row.getAttribute(name));
  }
  btn.setAttribute('data-action', row.getAttribute('data-peek-action'));
  return btn;
}

const FACTS = {
  source: 'scrape', capturedAt: '2026-11-09T22:12:00.000Z',
  capturedBy: { peerId: 'peer-al', label: 'Studio Mac' },
  dataThrough: '2026-11-07', dataThroughBasis: 'reported', precision: 'exact', basis: 'lifetime',
};

test.before(async () => {
  PK = await import(url('components', 'peek.js'));
  SH = await import(url('components', 'sheet-host.js'));
  FL = await import(url('core', 'focus-layers.js'));
  EV = await import(url('core', 'events.js'));
  POP = await import(url('components', 'popover.js'));
  POPC = await import(url('components', 'popover-content.js'));
  NM = await import(url('components', 'number-menu.js'));
  U = await import(url('core', 'undo-stack.js'));
  SC = await import(url('adapters', '_shared', 'source-card.js'));
  KIT = await import(url('components', 'kit', 'index.js'));
  M = await import(url('core', 'morph.js'));
});
test.beforeEach(() => {
  doc = new KitDocument();
  restore = install(doc);
  FL.__resetFocusLayersForTest();
  PK.__resetPeekForTest();
  SH.__resetSheetHostsForTest();
  POP.setPopoverContext(null);
  POP.initPopover(); // registers the src: card key
});
test.afterEach(() => {
  PK.__resetPeekForTest();
  SH.__resetSheetHostsForTest();
  FL.__resetFocusLayersForTest();
  M.__resetMorphForTest();
  restore();
});

const ROW = (kind, id) => `<div data-list-keys><div data-row tabindex="0" data-peek-action="peek-open" data-peek-kind="${kind}" data-peek-id="${id}">R</div></div>`;

test('Space on a row opens its Peek; focus goes to the title, Escape returns it to the row', async () => {
  PK.registerPeek('post', ({ id }) => ({ title: `Post ${id}`, html: '<p>48 hours</p>' }));
  const [row] = await mount(doc, ROW('post', 'p1'));
  const r = row.querySelector('[data-row]'); r.focus();
  await ACT('peek-open')(hiddenButtonLike(r), {}, 'click');
  assert.equal(PK.isPeekOpen(), true);
  const root = doc.getElementById('peek-root');
  assert.equal(root.parentNode, doc.body, 'the root sits on <body>, outside #app');
  assert.ok(root.querySelector('.kit-scrim .kit-sheet[role="dialog"]'));
  assert.match(root.textContent, /48 hours/);
  assert.equal(doc.activeElement.id, 'peek-sheet-title'); assert.equal(doc.activeElement.textContent, 'Post p1');
  assert.equal(doc.activeElement.getAttribute('tabindex'), '-1');
  assert.equal(FL.handleLayerKeydown(key('Escape')), true);
  assert.equal(PK.isPeekOpen(), false); assert.equal(doc.activeElement, r);
  assert.equal(FL.topLayer(), null);
  assert.equal(root.children.length, 0);
});
test('Space closes from the sheet, but a focused button keeps its own Space', async () => {
  PK.registerPeek('post', () => ({ title: 'Post p1', html: '<p>x</p>', foot: '<button data-action="x">Open post</button>' }));
  const [row] = await mount(doc, ROW('post', 'p1'));
  const r = row.querySelector('[data-row]'); r.focus();
  ACT('peek-open')(hiddenButtonLike(r), {}, 'click');
  const btn = doc.getElementById('peek-root').querySelector('[data-action="x"]');
  btn.focus();
  assert.equal(FL.handleLayerKeydown(key(' ')), false);
  assert.equal(PK.isPeekOpen(), true);
  doc.getElementById('peek-sheet-title').focus();
  assert.equal(FL.handleLayerKeydown(key(' ')), true);
  assert.equal(PK.isPeekOpen(), false); assert.equal(doc.activeElement, r);
});
test('a slow filler shows the kit skeleton first; a failure says so in one line', async () => {
  let resolve; PK.registerPeek('release', () => new Promise((r) => { resolve = r; }));
  PK.openPeek({ kind: 'release', id: 'r1', opener: null, ctx: {} });
  const root = () => doc.getElementById('peek-root');
  assert.ok(root().querySelector('.kit-skel[data-skel-delay]'));
  assert.equal(doc.getElementById('peek-sheet-title').textContent, 'Loading');
  assert.equal(root().querySelector('[role="status"]').textContent, 'Loading.');
  resolve({ title: 'Molten', html: '<p>x</p>' }); await tick();
  assert.equal(root().querySelector('.kit-skel'), null);
  assert.equal(doc.getElementById('peek-sheet-title').textContent, 'Molten');
  assert.equal(doc.activeElement, doc.getElementById('peek-sheet-title'), 'focus stays on the title across the swap');
  PK.__resetPeekForTest(); PK.registerPeek('release', () => Promise.reject(new Error('gone')));
  const errors = []; const orig = console.error; console.error = (...a) => errors.push(a);
  try {
    PK.openPeek({ kind: 'release', id: 'r2', opener: null, ctx: {} }); await tick();
    assert.match(root().textContent, /This could not be read\./);
    PK.__resetPeekForTest(); PK.registerPeek('release', () => { throw new Error('bad'); });
    PK.openPeek({ kind: 'release', id: 'r3', opener: null, ctx: {} });
    assert.match(root().textContent, /This could not be read\./);
  } finally { console.error = orig; }
  assert.equal(errors.length, 2);
});
test('one filler per kind: a second registration throws', () => {
  PK.registerPeek('post', () => null);
  assert.throws(() => PK.registerPeek('post', () => null), /"post" already has a filler/);
  assert.deepEqual(PK.peekKinds(), ['post']);
});
test('a row whose kind has no filler does nothing on Space', async () => {
  const [row] = await mount(doc, ROW('release', 'r9'));
  const r = row.querySelector('[data-row]'); r.focus();
  assert.doesNotThrow(() => ACT('peek-open')(hiddenButtonLike(r), {}, 'click'));
  assert.equal(PK.isPeekOpen(), false); assert.equal(FL.topLayer(), null); assert.equal(doc.activeElement, r);
  assert.equal(doc.getElementById('peek-root')?.children.length || 0, 0);
});
test('a null filler opens nothing', () => {
  PK.registerPeek('post', () => null);
  assert.equal(PK.openPeek({ kind: 'post', id: 'p1', opener: null, ctx: {} }), false);
  assert.equal(PK.isPeekOpen(), false); assert.equal(FL.topLayer(), null);
});
// SHARED-F I3: the sheet's cards live beside the screen's context, never in
// it. (These two tests used to read the cards out of a saved-and-restored
// popover context; they still protect: the filler's cards open inside Peek,
// the screen's cards stay reachable, the screen's own map is never written,
// and the screen's context is exactly what it was after close.)
const cardHtml = (id) => POPC.popContent(`src:${id}`, POP.getPopoverContext());
test('the filler’s source cards open inside Peek; the screen’s context is never touched', async () => {
  const screenCards = new Map([['src-a', { id: 'src-a', source: 'Read on screen' }]]);
  const before = { sourceCards: screenCards, other: 1 };
  POP.setPopoverContext(before);
  const peekCards = SC.collectSourceCards([{ id: 'src-post-p1-likes', facts: FACTS }]);
  PK.registerPeek('post', () => ({ title: 'Post p1', html: KIT.sourceTrigger({ id: 'src-post-p1-likes', label: '412' }), sourceCards: peekCards }));
  PK.openPeek({ kind: 'post', id: 'p1', opener: null, ctx: {} });
  assert.equal(POP.getPopoverContext(), before, 'the screen’s context object is not replaced');
  assert.match(cardHtml('src-post-p1-likes'), /id="src-post-p1-likes"/, 'Peek’s card opens');
  assert.match(cardHtml('src-a'), /id="src-a"/, 'the screen’s card is still in reach');
  assert.equal(screenCards.has('src-post-p1-likes'), false, 'the screen’s own map is not written');
  PK.closePeek({ restoreFocus: false });
  assert.equal(POP.getPopoverContext(), before);
  assert.equal(cardHtml('src-post-p1-likes'), '', 'Peek’s card is gone with Peek');
});
test('opening a second Peek while one is open replaces its cards; the screen’s stay', async () => {
  const before = { sourceCards: { 'src-s': { id: 'src-s' } } };
  POP.setPopoverContext(before);
  PK.registerPeek('post', ({ id }) => ({ title: `Post ${id}`, html: '<p>x</p>', sourceCards: { [`src-${id}`]: { id: `src-${id}` } } }));
  PK.openPeek({ kind: 'post', id: 'A', opener: null, ctx: {} });
  PK.openPeek({ kind: 'post', id: 'B', opener: null, ctx: {} });
  assert.notEqual(cardHtml('src-B'), ''); assert.equal(cardHtml('src-A'), ''); assert.notEqual(cardHtml('src-s'), '');
  PK.closePeek({ restoreFocus: false });
  assert.equal(POP.getPopoverContext(), before);
  assert.equal(FL.topLayer(), null, 'two opens, one layer');
});
test('SHARED-F I3: a screen that sets its context while Peek is open keeps Peek’s cards; close leaves the newest context', async () => {
  POP.setPopoverContext({ sourceCards: { 'src-old': { id: 'src-old' } } });
  PK.registerPeek('post', () => ({ title: 'Post p1', html: '<p>x</p>', sourceCards: { 'src-peek': { id: 'src-peek' } } }));
  PK.openPeek({ kind: 'post', id: 'p1', opener: null, ctx: {} });
  // The screen repaints under the sheet and sets its context again.
  const newest = { sourceCards: { 'src-new': { id: 'src-new' } } };
  POP.setPopoverContext(newest);
  assert.notEqual(cardHtml('src-peek'), '', 'Peek’s card still opens');
  assert.notEqual(cardHtml('src-new'), '');
  PK.closePeek({ restoreFocus: false });
  assert.equal(POP.getPopoverContext(), newest, 'close never puts back a stale context');
  assert.equal(cardHtml('src-peek'), '');
});
test('SHARED-F I3: a sheet’s cards win over a context whose sourceCard() function knows nothing of them', async () => {
  POP.setPopoverContext({ sourceCard: () => null });
  const h = SH.openSheetHost({ rootId: 'a-sheet-root', id: 'a-sheet', title: 'A', body: '<p>x</p>', sourceCards: { 'src-in-a': { id: 'src-in-a' } } });
  assert.notEqual(cardHtml('src-in-a'), '');
  h.close({ restoreFocus: false });
});
test('SHARED-F M3 + I3: a route change closes two open sheets newest first and drops every sheet card', async () => {
  const closed = [];
  POP.setPopoverContext({ sourceCards: { 'src-s': { id: 'src-s' } } });
  SH.openSheetHost({ rootId: 'a-sheet-root', id: 'a-sheet', title: 'A', body: '<p>a</p>', sourceCards: { 'src-a1': {} }, onClose: () => closed.push('a') });
  SH.openSheetHost({ rootId: 'b-sheet-root', id: 'b-sheet', title: 'B', body: '<p>b</p>', sourceCards: { 'src-b1': {} }, onClose: () => closed.push('b') });
  assert.notEqual(cardHtml('src-a1'), ''); assert.notEqual(cardHtml('src-b1'), '', 'both open sheets’ cards are in reach');
  SH.closeAllSheetHosts({ restoreFocus: false });
  assert.deepEqual(closed, ['b', 'a'], 'each close finds its own layer on top');
  assert.equal(FL.topLayer(), null);
  assert.equal(cardHtml('src-a1'), ''); assert.equal(cardHtml('src-b1'), '');
  assert.notEqual(cardHtml('src-s'), '', 'the screen’s cards stay');
  assert.match(read('renderer/social/components/sheet-host.js'), /onRouteLeave\(\(\) => \{\s*closeAllSheetHosts\(\{ restoreFocus: false \}\);?\s*\}\)/);
  assert.doesNotMatch(read('renderer/social/components/sheet-host.js'), /setPopoverContext|getPopoverContext/);
});
test('SHARED-F M1: after a repaint under Peek, Escape returns focus to the re-drawn row', async () => {
  PK.registerPeek('post', ({ id }) => ({ title: `Post ${id}`, html: '<p>x</p>' }));
  const paint = () => mount(doc, `<div id="app">${ROW('post', 'p1')}${ROW('post', 'p2')}</div>`);
  await paint();
  const r = doc.querySelector('[data-peek-id="p2"]'); r.focus();
  await ACT('peek-open')(hiddenButtonLike(r), {}, 'click');
  doc.getElementById('app').remove(); await paint(); // the page repaints: every node is new
  const fresh = doc.querySelector('[data-peek-id="p2"]');
  assert.notEqual(fresh, r);
  assert.equal(FL.handleLayerKeydown(key('Escape')), true);
  assert.equal(doc.activeElement, fresh, 'focus is back on the row, not on the page title');
});
test('mergeCards: Maps, objects and null; ids in the second win', () => {
  const m = SH.mergeCards(new Map([['a', 1], ['b', 2]]), { b: 3, c: 4 });
  assert.ok(m instanceof Map);
  assert.deepEqual(Array.from(m.entries()), [['a', 1], ['b', 3], ['c', 4]]);
  assert.deepEqual(Array.from(SH.mergeCards(null, null).entries()), []);
});
test('a screen opens its own sheet through openSheetHost with its own root', async () => {
  const h = SH.openSheetHost({ rootId: 'conn-sheet-root', id: 'conn-plat', title: 'Instagram', body: '<p>x</p>', opener: null, live: 'Instagram, 3 accounts.' });
  assert.ok(doc.getElementById('conn-sheet-root')); assert.equal(h.isOpen(), true);
  assert.ok(doc.getElementById('conn-sheet-root').querySelector('[data-action="conn-plat-close"]'), 'the close action is <id>-close');
  assert.equal(doc.getElementById('conn-sheet-root').querySelector('[role="status"]').textContent, 'Instagram, 3 accounts.');
  h.update({ title: 'Instagram accounts' });
  assert.equal(doc.getElementById('conn-plat-title').textContent, 'Instagram accounts');
  h.close({ restoreFocus: false }); assert.equal(FL.topLayer(), null); assert.equal(h.isOpen(), false);
});
test('a morph button inside a sheet keeps its job state when the sheet repaints', async () => {
  const WORDS = { idle: 'Export', working: 'Exporting', done: 'Exported', failed: 'Not exported' };
  const BTN = KIT.morphButton({ label: 'Export', action: 'conn-export', kind: 'plain', dataAttrs: { 'morph-key': 'conn-export:a' } });
  const h = SH.openSheetHost({ rootId: 'conn-sheet-root', id: 'conn-plat', title: 'Instagram', body: BTN, opener: null });
  const first = doc.getElementById('conn-sheet-root').querySelector('[data-morph]');
  M.morphAction(WORDS, () => new Promise(() => {}))(first, {}, 'click');
  h.update({ body: BTN });
  const fresh = doc.getElementById('conn-sheet-root').querySelector('[data-morph]');
  assert.notEqual(fresh, first, 'the repaint drew a new node');
  assert.equal(fresh.getAttribute('data-morph'), 'working');
  h.close({ restoreFocus: false });
});
test('an in-place popover inside #app: modal false, repainted, Escape returns focus to the re-found opener', async () => {
  const paint = () => mount(doc, '<div id="app"><button data-cell="a:ig">Cell</button><div id="cov-pop"><button>Open</button></div></div>');
  await paint(); doc.querySelector('[data-cell="a:ig"]').focus();
  let closed = false;
  FL.pushLayer({ root: '#cov-pop', opener: () => doc.querySelector('[data-cell="a:ig"]'), onClose: () => { closed = true; }, modal: false });
  doc.getElementById('app').remove(); await paint(); // the page repaints: every node is new
  doc.querySelector('#cov-pop button').focus();
  assert.equal(FL.handleLayerKeydown(key('Escape')), true);
  assert.equal(closed, true); assert.equal(doc.activeElement, doc.querySelector('[data-cell="a:ig"]'));
  assert.equal(FL.topLayer(), null);
});
test('I1: a source card opened inside a mounted sheet draws above the scrim and under the number menu', () => {
  const zOf = (css, sel) => {
    const at = css.indexOf(sel + ' {');
    assert.notEqual(at, -1, `${sel} rule`);
    const m = /z-index:\s*(\d+)/.exec(css.slice(at, css.indexOf('}', at)));
    return m ? Number(m[1]) : NaN;
  };
  const host = read('renderer/social/styles/13-shared-sheet-host.css');
  const pop = zOf(host, 'body:has(.kit-scrim:not(.kit-scrim--inline)) #pop');
  const scrim = zOf(read('renderer/social/styles/13-kit-sheet.css'), '.kit-scrim');
  assert.ok(pop > scrim, `#pop ${pop} above the scrim ${scrim}`);
  assert.ok(pop < 4450, `#pop ${pop} under the number menu (4450)`);
});
test('app.js imports Peek; neither module writes innerHTML or adds a keydown listener', () => {
  assert.match(read('renderer/social/app.js'), /import '\.\/components\/peek\.js';/);
  for (const f of ['renderer/social/components/peek.js', 'renderer/social/components/sheet-host.js']) {
    const src = read(f);
    assert.doesNotMatch(src, /\.innerHTML\s*=|insertAdjacentHTML/);
    assert.doesNotMatch(src, /addEventListener\(\s*['"]keydown['"]/);
  }
});

// S6-F I3: every kit sheet scrim draws at the same z-index, so the newest
// open sheet must be <body>'s last element child or it draws under an older
// root while it holds focus and the modal layer.
test('S6-F I3: the newest sheet’s root is the last on <body>; an open sheet is never moved', async () => {
  const last = () => { const kids = Array.from(doc.body.children); return kids[kids.length - 1]; };
  const a = SH.openSheetHost({ rootId: 'a-sheet-root', id: 'a-sheet', title: 'A', body: '<button id="in-a">x</button>' });
  a.close({ restoreFocus: false });
  const b = SH.openSheetHost({ rootId: 'b-sheet-root', id: 'b-sheet', title: 'B', body: '<button id="in-b">y</button>' });
  b.close({ restoreFocus: false });
  // Both roots exist, A first. Open A, then B from inside A.
  const a2 = SH.openSheetHost({ rootId: 'a-sheet-root', id: 'a-sheet', title: 'A', body: '<button id="in-a">x</button>' });
  assert.equal(last().id, 'a-sheet-root');
  doc.getElementById('in-a').focus();
  const b2 = SH.openSheetHost({ rootId: 'b-sheet-root', id: 'b-sheet', title: 'B', body: '<p>y</p>' });
  assert.equal(last().id, 'b-sheet-root');
  // A second open of the already-open B (new content) does not move anything.
  const order = () => Array.from(doc.body.children).map((n) => n.id).join(',');
  const before = order();
  SH.openSheetHost({ rootId: 'b-sheet-root', id: 'b-sheet', title: 'B2', body: '<p>z</p>' });
  assert.equal(order(), before);
  // An open A is not moved by a repaint while B is on top.
  a2.update({ body: '<p>again</p>' });
  assert.equal(last().id, 'b-sheet-root');
  b2.close({ restoreFocus: false }); a2.close({ restoreFocus: false });
  // The reverse order: B open first, then A from inside B.
  SH.openSheetHost({ rootId: 'b-sheet-root', id: 'b-sheet', title: 'B', body: '<p>y</p>' });
  SH.openSheetHost({ rootId: 'a-sheet-root', id: 'a-sheet', title: 'A', body: '<p>x</p>' });
  assert.equal(last().id, 'a-sheet-root');
});

// ── SHARED-F: nothing opens or draws under an open sheet ─────────────────────

test('SHARED-F I1: while a sheet is up, a toast (and its Undo) and the About card draw above the veil', () => {
  const zOf = (css, sel) => {
    const at = css.indexOf(sel + ' {');
    assert.notEqual(at, -1, `${sel} rule`);
    const m = /z-index:\s*(\d+)/.exec(css.slice(at, css.indexOf('}', at)));
    return m ? Number(m[1]) : NaN;
  };
  const host = read('renderer/social/styles/13-shared-sheet-host.css');
  const scrim = zOf(read('renderer/social/styles/13-kit-sheet.css'), '.kit-scrim');
  const toast = zOf(host, 'body:has(.kit-scrim:not(.kit-scrim--inline)) .sa-toast-root');
  const about = zOf(host, 'body:has(.kit-scrim:not(.kit-scrim--inline)) .pp-about-layer');
  assert.ok(toast > scrim, `toast root ${toast} above the scrim ${scrim}`);
  assert.ok(about > scrim, `About layer ${about} above the scrim ${scrim}`);
  assert.ok(toast < 4450 && about < 4450, 'both under the number menu (4450)');
  assert.ok(toast < 4500 && about < 4500, 'both under the confirm dialog (4500)');
  // The bundle carries them (npm run build:css).
  const bundle = read('renderer/social/styles.css');
  assert.ok(bundle.includes('body:has(.kit-scrim:not(.kit-scrim--inline)) .sa-toast-root'));
  assert.ok(bundle.includes('body:has(.kit-scrim:not(.kit-scrim--inline)) .pp-about-layer'));
});

test('SHARED-F M5: a number menu inside Peek: Escape closes only the menu, and ⌘Z is still refused', async () => {
  const num = `<span id="n" tabindex="0"${NM.numAttrs({ ref: 'post:p1:likes', value: '412', label: 'Likes' })}>412</span>`;
  PK.registerPeek('post', () => ({ title: 'Post p1', html: num }));
  const [row] = await mount(doc, ROW('post', 'p1'));
  const r = row.querySelector('[data-row]'); r.focus();
  await ACT('peek-open')(hiddenButtonLike(r), {}, 'click');
  const host = doc.getElementById('n'); host.focus();
  assert.equal(NM.openNumberMenu(host, {}), true);
  U.clearUndo(); U.pushUndo({ label: 'x', undo: async () => true });
  const z = () => ({ key: 'z', metaKey: true, target: doc.activeElement, preventDefault() { this.prevented = true; } });
  assert.equal(U.handleUndoKey(z()), false, 'refused while the menu is open');
  assert.equal(FL.handleLayerKeydown(key('Escape')), true);
  assert.equal(NM.isNumberMenuOpen(), false);
  assert.equal(PK.isPeekOpen(), true, 'Peek stays');
  assert.equal(doc.activeElement, host, 'focus is back on the number inside Peek');
  assert.equal(U.handleUndoKey(z()), false, 'still refused while Peek is open');
  assert.equal(U.canUndo(), true, 'nothing ran');
  U.clearUndo();
});

test('SHARED-F I2: with a sheet open, the shell’s shortcuts open nothing beneath it', async () => {
  const app = await import(url('app.js'));
  const { state } = await import(url('state', 'index.js'));
  state.palette = null; state.help = null; state.shortcutSheetOpen = false; state.importState = null;
  assert.equal(SH.isSheetHostOpen(), false);
  PK.registerPeek('post', () => ({ title: 'Post p1', html: '<input id="q" type="text">' }));
  PK.openPeek({ kind: 'post', id: 'p1', opener: null, ctx: {} });
  assert.equal(SH.isSheetHostOpen(), true);
  const ev = (k, mods = {}) => ({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: doc.activeElement, preventDefault() { this.prevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...mods });
  for (const [k, mods] of [['k', { metaKey: true }], ['K', { metaKey: true, shiftKey: true }], ['?', { metaKey: true }], ['i', { metaKey: true }], ['?', {}]]) {
    const e = ev(k, mods);
    app._globalKeydownForTest(e);
    assert.equal(e.prevented, true, `${k} ${JSON.stringify(mods)} is taken, so the menu bar does not get it`);
  }
  assert.ok(!(state.palette && state.palette.open), 'the palette did not open');
  assert.ok(!state.help, 'help did not open');
  assert.equal(!!state.shortcutSheetOpen, false, 'the ? sheet did not open');
  assert.notEqual(state.importState && state.importState.open, true, '⌘I did not open import');
  assert.equal(PK.isPeekOpen(), true);
  // `?` typed in a field inside the sheet is a character, not a shortcut.
  doc.getElementById('q').focus();
  const typed = ev('?', { target: doc.getElementById('q') });
  app._globalKeydownForTest(typed);
  assert.equal(typed.prevented, undefined, 'the field keeps its “?”');
  PK.closePeek({ restoreFocus: false });
  assert.equal(SH.isSheetHostOpen(), false);
});

test('SHARED-F I-1: with a sheet open, a menu bar click opens nothing beneath it', async () => {
  const app = await import(url('app.js'));
  const { state } = await import(url('state', 'index.js'));
  state.palette = null; state.importState = null;
  PK.registerPeek('post', () => ({ title: 'Post p1', html: '<p>48 hours</p>' }));
  PK.openPeek({ kind: 'post', id: 'p1', opener: null, ctx: {} });
  assert.equal(SH.isSheetHostOpen(), true);
  assert.equal(app._shellMenuCommandForTest('palette'), true, 'the command is taken (refused)');
  assert.equal(app._shellMenuCommandForTest('import-csv'), true, 'the command is taken (refused)');
  assert.ok(!(state.palette && state.palette.open), 'View › Command palette did not open it');
  assert.notEqual(state.importState && state.importState.open, true, 'File › Import CSV did not open import');
  assert.equal(PK.isPeekOpen(), true, 'Peek stays');
  // The router's callback carries the same rule for the menu's other items.
  const src = read('renderer/social/app.js');
  assert.match(src, /const cmd = m && typeof m\.command === 'string' \? m\.command : '';\s*\n\s*(?:\/\/[^\n]*\n\s*)*if \(isSheetHostOpen\(\) && cmd !== 'undo' && cmd !== 'room-view' && cmd !== 'sidebar'\) return;/);
  PK.closePeek({ restoreFocus: false });
});
