'use strict';

// tests/r19-b-list-keys.test.js — 1.9 Plan B, Task 21 (F10, rulings R98, R99,
// R120): core/list-keys.js initListKeys(). Inside a [data-list-keys]
// container, J and K move focus between its own [data-row]s (roving
// tabindex), Enter fires the focused row's action, Space fires its
// data-peek-action. Ignored while typing, with Cmd, Ctrl or Alt, and while a
// layer of the focus stack sits above the list. I belongs to the popover
// engine (components/popover.js), which this module does not touch.
//
// Runs on the one kit DOM double (tests/helpers/kit-dom.js). The engine is a
// bubble-phase listener on the document, so a key is fired with doc.key().

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let LK;
let FL;
let kit;
test.before(async () => {
  LK = await import(url('core', 'list-keys.js'));
  FL = await import(url('core', 'focus-layers.js'));
  kit = await import(url('components', 'kit', 'index.js'));
});

const COLS = [{ key: 'title', label: 'Release', sortable: true }, { key: 'gained', label: 'Gained', align: 'end' }];
const ROWS = [
  { id: 'r1', cells: { title: 'Low Tide', gained: 3 } },
  { id: 'r2', cells: { title: 'Paper Moons', gained: 2 } },
  { id: 'r3', cells: { title: 'Kites', gained: 1 } },
];
const tableHtml = (over = {}) => kit.table({ id: 'lk', caption: 'Releases', columns: COLS, rows: ROWS, action: 'lk-sort', rowAction: 'lk-open', ...over });

// One fresh document per test, with the engine bound to it and every click
// recorded as the delegation layer would read it (closest [data-action]).
async function setup(html = tableHtml()) {
  const doc = new KitDocument();
  const restore = install(doc);
  FL.__resetFocusLayersForTest();
  const nodes = await mount(doc, html);
  const clicks = [];
  doc.addEventListener('click', (e) => {
    const host = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
    if (host) clicks.push({ action: host.getAttribute('data-action'), row: host.getAttribute('data-row'), attrs: host.attributes });
  });
  LK.initListKeys(doc);
  const rows = () => doc.body.querySelectorAll('.kit-table [data-row]');
  const region = doc.body.querySelector('[data-list-keys]');
  return { doc, restore, nodes, clicks, rows, region };
}

const tabs = (rows) => rows.map((r) => r.getAttribute('tabindex'));

test('initListKeys adds one bubble-phase keydown listener and is idempotent', async () => {
  const { doc, restore } = await setup();
  try {
    LK.initListKeys(doc);
    LK.initListKeys(doc);
    const keys = doc.listenersOf('keydown');
    assert.equal(keys.length, 1);
    assert.equal(keys[0].capture, false, 'bubble phase: no new capture-phase listener');
  } finally { restore(); }
});

test('J and K move focus between the rows, with a roving tabindex', async () => {
  const { doc, restore, rows } = await setup();
  try {
    const r = rows();
    assert.deepEqual(tabs(r), ['0', '-1', '-1'], 'the table enters the list at its first row');
    r[0].focus();
    const ev = doc.key('j');
    assert.equal(doc.activeElement, r[1]);
    assert.ok(ev.defaultPrevented);
    assert.deepEqual(tabs(r), ['-1', '0', '-1']);
    doc.key('J');
    assert.equal(doc.activeElement, r[2]);
    assert.deepEqual(tabs(r), ['-1', '-1', '0']);
    doc.key('k');
    assert.equal(doc.activeElement, r[1]);
    assert.deepEqual(tabs(r), ['-1', '0', '-1']);
  } finally { restore(); }
});

test('J at the last row stays on the last row', async () => {
  const { doc, restore, rows } = await setup();
  try {
    const r = rows();
    r[2].focus();
    doc.key('j');
    assert.equal(doc.activeElement, r[2]);
    doc.key('j');
    assert.equal(doc.activeElement, r[2]);
    r[0].focus();
    doc.key('k');
    assert.equal(doc.activeElement, r[0], 'K at the first row stays too');
  } finally { restore(); }
});

test('J with the container focused goes to the first row', async () => {
  const { doc, restore, rows, region } = await setup(tableHtml({ rowAction: undefined }));
  try {
    assert.deepEqual(tabs(rows()), ['-1', '-1', '-1']);
    region.focus();
    doc.key('j');
    assert.equal(doc.activeElement, rows()[0]);
    assert.deepEqual(tabs(rows()), ['0', '-1', '-1']);
  } finally { restore(); }
});

test('list keys do nothing while typing or while a sheet is open', async () => {
  const html = tableHtml() + '<input id="q" type="text"><div id="sheet" class="kit-sheet"><button id="in-sheet">Close</button></div>';
  const { doc, restore, rows, clicks } = await setup(html);
  try {
    const r = rows();
    // Typing: the focus is in a field, not a row.
    const input = doc.getElementById('q');
    input.focus();
    const typed = doc.key('j');
    assert.equal(doc.activeElement, input);
    assert.equal(typed.defaultPrevented, false, 'the letter is typed');
    // A row with contenteditable focus inside it is typing too.
    const ed = doc.createElement('span');
    ed.setAttribute('contenteditable', 'true');
    ed.isContentEditable = true;
    r[0].appendChild(ed);
    ed.focus();
    assert.equal(doc.key('j').defaultPrevented, false);
    // A sheet above the list: J, K, Enter and Space do nothing to it.
    r[0].focus();
    const sheet = doc.getElementById('sheet');
    const id = FL.pushLayer({ root: sheet, doc, modal: true });
    for (const k of ['j', 'k', 'Enter', ' ']) {
      const ev = doc.key(k);
      assert.equal(ev.defaultPrevented, false, `${k} is left alone`);
    }
    assert.equal(doc.activeElement, r[0], 'nothing moved');
    assert.equal(clicks.length, 0, 'nothing fired');
    FL.popLayer(id, { restoreFocus: false });
    doc.key('j');
    assert.equal(doc.activeElement, r[1], 'live again once the sheet is gone');
  } finally { restore(); FL.__resetFocusLayersForTest(); }
});

test('a list inside the open sheet still works', async () => {
  const html = '<div id="sheet" class="kit-sheet">' + tableHtml() + '</div>';
  const { doc, restore, rows } = await setup(html);
  try {
    FL.pushLayer({ root: doc.getElementById('sheet'), doc, modal: true });
    const r = rows();
    r[0].focus();
    doc.key('j');
    assert.equal(doc.activeElement, r[1]);
  } finally { restore(); FL.__resetFocusLayersForTest(); }
});

test('Cmd, Ctrl and Alt chords and keys already taken are left alone', async () => {
  const { doc, restore, rows } = await setup();
  try {
    const r = rows();
    r[0].focus();
    for (const mod of ['metaKey', 'ctrlKey', 'altKey']) {
      const ev = doc.key('j', { [mod]: true });
      assert.equal(doc.activeElement, r[0], mod);
      assert.equal(ev.defaultPrevented, false, mod);
    }
    // A key another handler already took (Present mode consumes its keys at
    // window capture and stops them; one that only prevents is honoured too).
    doc.fire('keydown', { key: 'j', target: r[0], defaultPrevented: true });
    assert.equal(doc.activeElement, r[0]);
  } finally { restore(); }
});

test('R120: Enter on a focused kit table row fires the row\'s action with its data-row', async () => {
  const { doc, restore, rows, clicks } = await setup();
  try {
    const r = rows();
    r[1].focus();
    const ev = doc.key('Enter');
    assert.ok(ev.defaultPrevented);
    assert.deepEqual(clicks.map((c) => [c.action, c.row]), [['lk-open', 'r2']]);
  } finally { restore(); }
});

test('Enter on a row without its own action clicks its first [data-action]', async () => {
  const html = '<ul data-list-keys><li data-row="a" tabindex="0"><span>A</span><button type="button" data-action="go-a">Open</button><button type="button" data-action="second">2</button></li></ul>';
  const { doc, restore, clicks } = await setup(html);
  try {
    doc.body.querySelector('[data-row]').focus();
    doc.key('Enter');
    assert.deepEqual(clicks.map((c) => c.action), ['go-a']);
  } finally { restore(); }
});

test('Enter on a button inside a row keeps the button\'s own Enter (the engine does not fire)', async () => {
  const html = '<ul data-list-keys><li data-row="a" tabindex="0" data-action="row-open"><button type="button" data-action="inner">Inner</button></li></ul>';
  const { doc, restore, clicks } = await setup(html);
  try {
    doc.body.querySelector('button').focus();
    const ev = doc.key('Enter');
    assert.equal(ev.defaultPrevented, false);
    assert.equal(clicks.length, 0, 'the native button would click itself; the engine adds nothing');
  } finally { restore(); }
});

test('Space fires the row\'s data-peek-action for that row, and prevents the scroll', async () => {
  const html = '<ul data-list-keys><li data-row="a" tabindex="0" data-action="row-open" data-peek-action="row-peek" data-release-id="r-9">A</li>'
    + '<li data-row="b" tabindex="-1" data-action="row-open">B</li></ul>';
  const { doc, restore, clicks } = await setup(html);
  try {
    const [a, b] = doc.body.querySelectorAll('[data-row]');
    a.focus();
    const ev = doc.key(' ');
    assert.ok(ev.defaultPrevented);
    assert.equal(clicks.length, 1);
    assert.equal(clicks[0].action, 'row-peek');
    assert.equal(clicks[0].row, 'a');
    assert.ok(clicks[0].attrs.some((x) => x.name === 'data-release-id' && x.value === 'r-9'), 'the row\'s own data rides along');
    assert.equal(doc.body.querySelectorAll('[data-action="row-peek"]').length, 0, 'the momentary button is gone');
    // No peek action: nothing fires and nothing is prevented.
    b.focus();
    const plain = doc.key(' ');
    assert.equal(plain.defaultPrevented, false);
    assert.equal(clicks.length, 1);
  } finally { restore(); }
});

test('nested lists: J moves among the list\'s own rows, never into a list inside a row', async () => {
  const html = '<div data-list-keys id="outer">'
    + '<div data-row="o1" tabindex="0">O1<div data-list-keys id="inner"><div data-row="i1" tabindex="0">I1</div><div data-row="i2" tabindex="-1">I2</div></div></div>'
    + '<div data-row="o2" tabindex="-1">O2</div></div>';
  const { doc, restore } = await setup(html);
  try {
    const q = (id) => doc.body.querySelector(`[data-row="${id}"]`);
    q('o1').focus();
    doc.key('j');
    assert.equal(doc.activeElement, q('o2'), 'outer J skips the inner rows');
    q('i1').focus();
    doc.key('j');
    assert.equal(doc.activeElement, q('i2'), 'inner J stays in the inner list');
    doc.key('j');
    assert.equal(doc.activeElement, q('i2'), 'and stops at its last row');
    assert.equal(q('o1').getAttribute('tabindex'), '-1', 'outer roving moved to o2 earlier');
    assert.equal(q('o2').getAttribute('tabindex'), '0');
  } finally { restore(); }
});

test('R99: I on a focused source trigger in a row opens its card; list keys do not also act', async () => {
  const doc = new KitDocument();
  class MO { observe() {} disconnect() {} }
  const restore = install(doc, { MutationObserver: MO, getComputedStyle: () => ({ animationDuration: '0s', getPropertyValue: () => '' }) });
  const pop = await import(url('components', 'popover.js'));
  FL.__resetFocusLayersForTest();
  pop.__resetPopoverForTest();
  try {
    pop.initPopover();
    pop.setPopoverContext({ sourceCards: { 'lk-src': { glyph: 'exact', source: 'Spotify for Artists' } } });
    const trigger = kit.sourceTrigger({ id: 'lk-src', label: 'Where 12 comes from' });
    await mount(doc, '<ul data-list-keys><li data-row="a" tabindex="0" data-action="row-open">A ' + trigger + '</li>'
      + '<li data-row="b" tabindex="-1" data-action="row-open">B</li></ul>');
    const clicks = [];
    doc.addEventListener('click', (e) => {
      const host = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
      if (host) clicks.push(host.getAttribute('data-action'));
    });
    LK.initListKeys(doc);
    const t = doc.body.querySelector('.kit-source-trigger[data-pop-press]');
    t.focus();
    const ev = doc.key('i');
    assert.ok(ev.defaultPrevented, 'the popover engine took the key');
    assert.equal(pop.isPopoverOpen(), true, 'its card opened');
    assert.equal(pop.popoverAnchor(), t);
    assert.equal(doc.activeElement, t, 'focus did not move to a row');
    assert.deepEqual(clicks.filter((c) => c === 'row-open'), [], 'the row did not fire');
    // J on the trigger (not a row) is not the engine's either.
    assert.equal(doc.key('j').defaultPrevented, false);
  } finally {
    pop.__resetPopoverForTest();
    FL.__resetFocusLayersForTest();
    restore();
  }
});

test('the module writes no second I handler and no W binding', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'core', 'list-keys.js'), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(src, /'[iIwW]'/);
  assert.doesNotMatch(src, /addEventListener\([^)]*true\)|capture:\s*true/);
});

test('app.js starts the engine once beside initXtabsKeys', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.match(src, /import \{ initListKeys, forgetListStops \} from '\.\/core\/list-keys\.js';/);
  assert.equal((src.match(/initListKeys\(\)/g) || []).length, 1);
  assert.match(src, /initXtabsKeys\(\);[\s\S]{0,400}initListKeys\(\);/);
});

test('KEYBOARD_MAP lists J and K, Enter, Space and I in its own style', async () => {
  const { shortcutSheetHtml } = await import(url('components', 'command-palette.js'));
  const html = shortcutSheetHtml({ shortcutSheetOpen: true });
  assert.match(html, /<span class="kbd">J<\/span> <span class="kbd">K<\/span>[\s\S]*?next and previous row in a list/);
  assert.match(html, /<span class="kbd">Space<\/span>[\s\S]*?peek at the focused row/);
  assert.match(html, /<span class="kbd">I<\/span>[\s\S]*?on a source mark: where a number comes from/);
  assert.match(html, /on a chart datum: pin the Lens/, 'the neighbouring i row names its context first too');
  assert.match(html, /<span class="kbd">Enter<\/span>[\s\S]*?open the focused row/);
  assert.doesNotMatch(html, /<span class="kbd">W<\/span>/, 'W is Plan F\'s');
});

// ── fix round 1 (task-21-round1-open-findings.md, items 4a, 4b, 4c, 4f) ─────

test('4a: Space on a row inside an open layer fires the peek once and the layer stays open', async () => {
  const html = '<div id="sheet" class="kit-sheet"><ul data-list-keys id="in-sheet">'
    + '<li data-row="a" tabindex="0" data-action="row-open" data-peek-action="row-peek">A</li></ul></div>';
  const { doc, restore, clicks } = await setup(html);
  try {
    const sheet = doc.getElementById('sheet');
    const id = FL.pushLayer({ root: sheet, doc, modal: true });
    // The layer's click-away, as a sheet or popover has: a click outside closes it.
    doc.addEventListener('click', (e) => { if (FL.hasLayer(id) && !sheet.contains(e.target)) FL.popLayer(id, { restoreFocus: false }); });
    doc.body.querySelector('[data-row]').focus();
    const ev = doc.key(' ');
    assert.ok(ev.defaultPrevented);
    assert.deepEqual(clicks.map((c) => c.action), ['row-peek'], 'the peek fired once');
    assert.equal(FL.hasLayer(id), true, 'the click landed inside the layer: it stays open');
    assert.equal(sheet.querySelectorAll('button[data-action="row-peek"]').length, 0, 'the momentary button is gone');
  } finally { restore(); FL.__resetFocusLayersForTest(); }
});

test('4c: J and K skip rows that are hidden or not drawn; they never hold the stop', async () => {
  const html = '<ul data-list-keys id="hl">'
    + '<li data-row="a" tabindex="0">A</li>'
    + '<li data-row="b" tabindex="-1" hidden>B</li>'
    + '<li data-row="c" tabindex="-1">C</li>'
    + '<li data-row="d" tabindex="-1">D</li>'
    + '<li data-row="e" tabindex="-1"><span hidden><span>x</span></span>E</li></ul>';
  const { doc, restore } = await setup(html);
  try {
    const q = (id) => doc.body.querySelector(`[data-row="${id}"]`);
    q('d').getClientRects = () => [];
    q('a').focus();
    doc.key('j');
    assert.equal(doc.activeElement, q('c'), 'the hidden row is skipped');
    doc.key('j');
    assert.equal(doc.activeElement, q('e'), 'the undrawn row is skipped; a hidden child does not hide its row');
    doc.key('k');
    assert.equal(doc.activeElement, q('c'));
    assert.equal(q('b').getAttribute('tabindex'), '-1');
    assert.equal(q('d').getAttribute('tabindex'), '-1');
  } finally { restore(); }
});

test('4f: a focused row that is removed: the next J lands on the row now in its place, K on the one before; one stop', async () => {
  for (const [k, want] of [['j', 'r3'], ['k', 'r1']]) {
    const { doc, restore, rows } = await setup();
    try {
      const r = rows();
      r[0].focus();
      doc.key('j');
      assert.equal(doc.activeElement, r[1]);
      r[1].parentNode.removeChild(r[1]);
      doc.activeElement = doc.body; // what a browser does when the focused node leaves
      LK.restoreListStops(doc); // the #app commit observer's run
      assert.equal(rows().filter((x) => x.getAttribute('tabindex') === '0').length, 1, 'one row keeps the stop');
      const ev = doc.key(k);
      assert.ok(ev.defaultPrevented, k);
      assert.equal(doc.activeElement.getAttribute('data-row'), want, k);
      assert.deepEqual(rows().map((x) => x.getAttribute('tabindex')).filter((t) => t === '0').length, 1);
    } finally { restore(); }
  }
});

test('4f: J with focus on <body> and nothing removed is left alone', async () => {
  const { doc, restore, rows } = await setup();
  try {
    rows()[0].focus();
    doc.key('j');
    doc.activeElement = doc.body; // a click on empty page, the row is still there
    const ev = doc.key('j');
    assert.equal(ev.defaultPrevented, false);
    assert.equal(doc.activeElement, doc.body);
  } finally { restore(); }
});

test('4f: a re-render after a sort keeps the roving stop on the same row id', async () => {
  const { doc, restore, rows } = await setup();
  try {
    rows()[0].focus();
    doc.key('j'); // r2 holds the stop
    const region = doc.getElementById('lk');
    const [next] = await mount(doc, tableHtml({ rows: [...ROWS].reverse(), sort: { key: 'title', dir: 'desc' } }));
    region.replaceWith(next);
    assert.deepEqual(rows().map((x) => x.getAttribute('data-row')), ['r3', 'r2', 'r1']);
    assert.equal(rows()[0].getAttribute('tabindex'), '0', 'the fresh markup enters at its first row');
    LK.restoreListStops(doc);
    assert.deepEqual(rows().map((x) => [x.getAttribute('data-row'), x.getAttribute('tabindex')]), [['r3', '-1'], ['r2', '0'], ['r1', '-1']]);
    assert.equal(doc.activeElement === rows()[1], false, 'restoring the stop moves no focus');
  } finally { restore(); }
});

test('4f: the stop is put back on every #app commit through the one shared observer', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'core', 'list-keys.js'), 'utf8');
  assert.match(src, /import \{ onAppCommit, hasChildListChange \} from '\.\/commit-hook\.js';/);
  assert.match(src, /onAppCommit\(\(records\) => \{ if \(hasChildListChange\(records\)\) restoreListStops\(doc\); \}\)/);
  assert.doesNotMatch(src, /new MutationObserver/, 'no observer of its own');
});

test('4f: K on the container with no row focused does nothing and leaves the key alone', async () => {
  const { doc, restore, rows, region } = await setup();
  try {
    region.focus();
    const ev = doc.key('k');
    assert.equal(ev.defaultPrevented, false);
    assert.equal(doc.activeElement, region);
    assert.deepEqual(tabs(rows()), ['0', '-1', '-1']);
  } finally { restore(); }
});

test('4b: Enter on a list-keys row on Content fires once (Content\'s own Enter skips a key already taken)', async () => {
  const html = '<div id="content-page"><ul data-list-keys id="cl"><li data-row="a" tabindex="0" data-action="row-open">A</li></ul></div>';
  const { doc, restore, clicks } = await setup(html);
  try {
    const handlers = await import(url('screens', 'content', 'handlers.js'));
    handlers.initContentKeyboard(); // bound after list keys, as on a live app (Content binds on its first visit)
    doc.body.querySelector('[data-row]').focus();
    doc.key('Enter');
    assert.deepEqual(clicks.map((c) => c.action), ['row-open']);
    const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'content', 'handlers.js'), 'utf8');
    assert.match(src, /\(event\.key === 'Enter' \|\| event\.key === ' '\) && !event\.defaultPrevented/);
  } finally { restore(); }
});

// ── fix round 2 (task-21-round2-open-findings.md, items 2a to 2c) ───────────

test('2a: a route change forgets every stop; a list on the next screen with the same id inherits none', async () => {
  const { doc, restore, rows } = await setup();
  try {
    rows()[0].focus();
    doc.key('j'); // r2 holds the stop on this screen
    LK.forgetListStops(doc); // app.js render, when !sameRoute
    const region = doc.getElementById('lk');
    const [next] = await mount(doc, tableHtml());
    region.replaceWith(next);
    LK.restoreListStops(doc);
    assert.deepEqual(tabs(rows()), ['0', '-1', '-1'], 'the new screen enters at its own first row');
    const src = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
    assert.match(src, /const focusSel = sameRoute \? snapshotFocus\(\) : null;\n\s*if \(!sameRoute\) forgetListStops\(\);/);
  } finally { restore(); }
});

test('2b: J on the bare page jumps into a list only right after its focused row was removed', async () => {
  // (1) the row is removed while focus is elsewhere: no jump.
  {
    const { doc, restore, rows } = await setup(tableHtml() + '<button id="out">Out</button>');
    try {
      rows()[0].focus();
      doc.key('j'); // r2 remembered
      const out = doc.getElementById('out');
      out.focus();
      doc.fire('focusin', { target: out });
      rows()[1].parentNode.removeChild(rows()[1]);
      doc.activeElement = doc.body;
      LK.restoreListStops(doc);
      assert.equal(doc.key('j').defaultPrevented, false, 'the removed row did not have focus');
      assert.equal(doc.activeElement, doc.body);
    } finally { restore(); }
  }
  // (2) removed with focus: one jump; later, once focus has moved and come back to <body>, J does nothing.
  {
    const { doc, restore, rows } = await setup(tableHtml() + '<button id="out">Out</button>');
    try {
      rows()[0].focus();
      doc.key('j');
      rows()[1].parentNode.removeChild(rows()[1]);
      doc.activeElement = doc.body;
      LK.restoreListStops(doc);
      const out = doc.getElementById('out');
      out.focus();
      doc.fire('focusin', { target: out }); // focus moved on before any key
      doc.activeElement = doc.body;
      LK.restoreListStops(doc); // a later commit
      assert.equal(doc.key('j').defaultPrevented, false, 'nothing was just removed');
      assert.equal(doc.activeElement, doc.body);
    } finally { restore(); }
  }
  // (3) a later commit with nothing removed does not re-arm the jump.
  {
    const { doc, restore, rows } = await setup();
    try {
      rows()[0].focus();
      doc.key('j');
      rows()[1].parentNode.removeChild(rows()[1]);
      doc.activeElement = doc.body;
      LK.restoreListStops(doc);
      doc.key('j'); // the one jump
      assert.equal(doc.activeElement.getAttribute('data-row'), 'r3');
      doc.activeElement = doc.body; // a click on empty page
      LK.restoreListStops(doc);
      assert.equal(doc.key('k').defaultPrevented, false, 'no second jump');
    } finally { restore(); }
  }
});

test('2c: the stop follows focus: a row reached by a click or Tab becomes the remembered row', async () => {
  const { doc, restore, rows } = await setup();
  try {
    const r = rows();
    r[2].focus();
    doc.fire('focusin', { target: r[2] }); // a click or Tab, as a browser reports it
    assert.deepEqual(tabs(rows()), ['-1', '-1', '0'], 'the focused row holds the stop');
    const region = doc.getElementById('lk');
    const [next] = await mount(doc, tableHtml());
    region.replaceWith(next);
    LK.restoreListStops(doc);
    assert.deepEqual(tabs(rows()), ['-1', '-1', '0'], 'a repaint keeps it on the clicked row');
    // Removed while focused after a click: the next J lands on its neighbour.
    rows()[2].focus();
    doc.fire('focusin', { target: rows()[2] });
    rows()[2].parentNode.removeChild(rows()[2]);
    doc.activeElement = doc.body;
    LK.restoreListStops(doc);
    doc.key('k');
    assert.equal(doc.activeElement.getAttribute('data-row'), 'r2');
    const keys = doc.listenersOf('focusin');
    assert.equal(keys.length, 1);
    assert.equal(keys[0].capture, false, 'bubble phase');
  } finally { restore(); }
});

// ── fix round 3 (task-21-round3-open-findings.md, item 3) ───────────────────

test('round 3: two lists that share a row value cannot arm each other\'s jump', async () => {
  const list = (id) => `<ul data-list-keys id="${id}"><li data-row="x" tabindex="0">X</li><li data-row="y" tabindex="-1">Y</li><li data-row="z" tabindex="-1">Z</li></ul>`;
  const { doc, restore } = await setup(list('la') + list('lb'));
  try {
    const row = (l, v) => doc.getElementById(l).querySelector(`[data-row="${v}"]`);
    const focusIn = (el) => { el.focus(); doc.fire('focusin', { target: el }); };
    focusIn(row('la', 'y')); // la remembered first
    focusIn(row('lb', 'y')); // lb remembered second
    focusIn(row('la', 'y')); // the row that has focus: la's y
    // One commit removes both lists' "y"; focus falls to <body>.
    for (const l of ['la', 'lb']) { const r = row(l, 'y'); r.parentNode.removeChild(r); }
    doc.activeElement = doc.body;
    LK.restoreListStops(doc);
    doc.key('j');
    assert.equal(doc.activeElement.parentNode.getAttribute('id'), 'la', 'the jump lands in the list the focused row came from');
    assert.equal(doc.activeElement.getAttribute('data-row'), 'z');
  } finally { restore(); }
});
