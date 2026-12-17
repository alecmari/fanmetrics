'use strict';

// tests/r19-kit-live.test.js — the kit page's live row, "Try it" (1.9 Plan B,
// Task 19L, ruling R48). One tray at the top of the dev-only kit page holds
// one working specimen per kit item whose state change moves, driven by one
// dev-only module, screens/kit/live.js, on the app's real engines. The
// stills below it are unchanged (tests/r19-kit-page.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (rel) => pathToFileURL(path.join(SOCIAL, rel)).href;
const LIVE_SRC = path.join(SOCIAL, 'screens', 'kit', 'live.js');

// The dispatch's list, in its order, as the ids the tray uses.
const EXPECTED = [
  'button', 'segmented', 'token', 'field', 'liveliness', 'menu', 'tooltip', 'source-card', 'sheet',
  'toast', 'stat', 'progress', 'capsule', 'sync-dot', 'table', 'empty', 'banner', 'filter-field',
];

let page;
let live;
let kit;
let layers;
let capsules;
let popover;
let demo;
test.before(async () => {
  kit = await import(url('components/kit/index.js'));
  page = await import(url('screens/kit/index.js'));
  live = await import(url('screens/kit/live.js'));
  layers = await import(url('core/focus-layers.js'));
  capsules = await import(url('core/capsules.js'));
  popover = await import(url('components/popover.js'));
  demo = await import(url('screens/kit/filter-demo.js'));
  undo = await import(url('core/undo-stack.js'));
  popKeys = await import(url('components/popover-content.js'));
});
let undo;
let popKeys;

const count = (s, needle) => s.split(needle).length - 1;

// ── the page ────────────────────────────────────────────────────────────────
test('the page draws the "Try it" tray first, before every KIT tray', () => {
  const html = page.renderKitPage();
  const at = html.indexOf('data-kit-live="live"');
  const firstKit = html.indexOf('data-kit-id="');
  assert.ok(at >= 0, 'the live tray has its hook');
  assert.ok(at < firstKit, 'drawn before the first KIT tray');
  const label = /class="kit-tray__label"[^>]*>([^<]+)</.exec(html.slice(at));
  assert.equal(label && label[1], 'Try it');
  assert.equal(count(html, 'data-kit-live="'), 1, 'one live tray');
  assert.equal(count(html, 'data-kit-id="'), kit.KIT.length, 'the stills keep one hook each, and only theirs');
});

test('one working specimen per listed item, each with a plain label saying what to do', () => {
  assert.deepEqual(live.LIVE_ITEMS.map((i) => i.id), EXPECTED);
  // One name for one thing: a specimen that is a KIT entry carries its tray's title.
  const titles = Object.fromEntries(kit.KIT.map((k) => [k.id, k.title]));
  for (const item of live.LIVE_ITEMS) {
    assert.equal(item.title, item.id === 'liveliness' ? 'Liveliness' : titles[item.id], `${item.id}: the KIT title`);
  }
  // The stage is the kit card (card()), not hand-built markup.
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'kit', 'live.js'), 'utf8');
  assert.match(src, /card\(\{ body: `<div class="kitl-spec"[^`]*`, cls: 'kitp-stage kitl-stage' \}\)/);
  assert.doesNotMatch(src, /<div class="kit-card /);
  const html = page.renderKitPage();
  const tray = html.slice(html.indexOf('data-kit-live="live"'), html.indexOf('data-kit-id="'));
  for (const item of live.LIVE_ITEMS) {
    assert.equal(count(tray, `data-live="${item.id}"`), 1, `${item.id}: one specimen`);
    assert.match(item.todo, /^[A-Z][a-z]+( [a-z]+)*(, [a-z]+( [a-z]+)*)*$/, `${item.id}: "${item.todo}" is a plain do-label`);
    assert.ok(tray.includes(`>${item.todo}<`), `${item.id}: the label is on the page`);
  }
});

test('every specimen is at rest when drawn: nothing loops, nothing is open, no overlay in the row', () => {
  const tray = live.liveTrayHtml();
  assert.ok(!/kit-scrim/.test(tray), 'sheets and modals open over the page, not inline');
  assert.ok(!/kit-skel/.test(tray), 'no skeleton until a load is pressed');
  assert.ok(!/data-morph="working"/.test(tray), 'no button is working at rest');
  assert.ok(!/kit-ring--unknown|data-total=""/.test(tray), 'no turning ring at rest');
  assert.ok(!/role="menu"/.test(tray), 'the menu is closed at rest');
});

// ── the module's place ──────────────────────────────────────────────────────
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// ONE regex: every static import, re-export or dynamic import whose path ends
// in live.js (so `kit/live.js` from any folder, and `./live.js` beside it);
// each match is resolved against the importing file, so only the real
// screens/kit/live.js counts.
const LIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]((?:[^'"]*\/)?live\.js)['"]/g;
const importsLive = (file, src) => [...src.matchAll(LIVE_IMPORT)]
  .some((m) => path.resolve(path.dirname(file), m[1]) === LIVE_SRC);

test('screens/kit/live.js is imported only from screens/kit/', () => {
  // The matcher itself, on paths from other folders.
  const at = (rel) => path.join(SOCIAL, rel);
  assert.ok(importsLive(at('screens/today/x.js'), "import { a } from '../kit/live.js';"));
  assert.ok(importsLive(at('core/x.js'), "import '../screens/kit/live.js';"));
  assert.ok(importsLive(at('app.js'), "const m = await import('./screens/kit/live.js');"));
  assert.ok(importsLive(at('components/kit/x.js'), "export { b } from '../../screens/kit/live.js';"));
  assert.ok(!importsLive(at('screens/today/x.js'), "import { a } from './live.js';"), 'another folder\'s live.js is not this one');
  const importers = walk(SOCIAL).filter((f) => f !== LIVE_SRC)
    .filter((f) => importsLive(f, fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(SOCIAL, f));
  assert.ok(importers.length >= 1, 'the page loads it');
  for (const f of importers) assert.ok(f.startsWith(path.join('screens', 'kit') + path.sep), `${f} imports live.js`);
});

test('it names the real engines and holds no copy of one; its one listener is the open menu\'s outside press', () => {
  const src = fs.readFileSync(LIVE_SRC, 'utf8');
  for (const mod of ['../../core/toast.js', '../../core/capsules.js', '../../core/focus-layers.js', '../../components/popover.js',
    '../../core/undo-stack.js', '../../components/kit/index.js', '../../core/events.js', '../../core/markup-nodes.js', './filter-demo.js']) {
    assert.ok(src.includes(`from '${mod}'`), `imports ${mod}`);
  }
  for (const name of ['rollTo', 'pushLayer', 'popLayer', 'showToast', 'undoToast', 'setCapsule', 'clearCapsule', 'openPopover',
    'initPopover', 'segmented', 'morphState', 'filterField', 'nodesFromMarkup']) {
    assert.ok(!new RegExp(`function\\s+${name}\\b|const\\s+${name}\\s*=`).test(src), `no private ${name}`);
  }
  // Presses come through the delegated data-action dispatcher. The one
  // listener is the open menu's outside press (a press with no data-action
  // never reaches the dispatcher), added on open and taken off on every close.
  const adds = src.match(/addEventListener\s*\([^)]*\)/g) || [];
  assert.deepEqual(adds, ["addEventListener('pointerdown', onOutsidePress, true)"]);
  assert.equal(count(src, "removeEventListener('pointerdown', onOutsidePress, true)"), 1);
  assert.ok(!/\binnerHTML\b|outerHTML|insertAdjacentHTML/.test(src), 'markup becomes nodes through nodesFromMarkup');
});

// ── behaviour, in the one DOM double ────────────────────────────────────────
class FakeObserver {
  constructor(fn) { this.fn = fn; this.on = false; FakeObserver.all.push(this); }
  observe() { this.on = true; }
  disconnect() { this.on = false; }
}
FakeObserver.all = [];

function fakeClock() {
  const pending = new Map();
  let n = 0;
  return {
    pending,
    setTimeout: (fn, ms) => { n += 1; pending.set(n, { fn, ms }); return n; },
    clearTimeout: (id) => { pending.delete(id); },
    run(id) { const t = pending.get(id); pending.delete(id); t.fn(); },
    runAll() { for (let guard = 0; pending.size && guard < 50; guard += 1) for (const id of [...pending.keys()]) this.run(id); },
  };
}

const CAPSLOT = '<div id="capslot" class="kit-capsules" role="group" aria-label="Running jobs"></div>';

async function setUp() {
  const doc = new KitDocument();
  const clock = fakeClock();
  const restore = install(doc, {
    MutationObserver: FakeObserver,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  });
  live.__setLiveClockForTest(clock);
  layers.__resetFocusLayersForTest();
  capsules.__resetCapsulesForTest();
  popover.__resetPopoverForTest();
  popover.initPopover();
  await mount(doc, `<div data-kit-page>${live.liveTrayHtml()}</div>${CAPSLOT}`);
  return { doc, clock, restore };
}

function tearDown({ restore }) {
  live.stopLive();
  live.__setLiveClockForTest(null);
  layers.__resetFocusLayersForTest();
  capsules.__resetCapsulesForTest();
  popover.__resetPopoverForTest();
  restore();
}

const listenerCount = (doc) => doc._ls.length + doc.window._ls.length;
const hostOf = (doc, id) => doc.querySelector(`[data-live="${id}"]`);
const press = (el, eventType = 'click') => {
  const action = el.getAttribute('data-action');
  const fn = live.LIVE_ACTIONS[action];
  assert.equal(typeof fn, 'function', `a live handler for ${action}`);
  return fn(el, {}, eventType, { type: eventType, target: el });
};
const find = (root, sel) => {
  const el = root.querySelector(sel);
  assert.ok(el, `found ${sel}`);
  return el;
};

test('a press redraws that specimen from the kit function with the new state', async () => {
  const env = await setUp();
  try {
    const { doc } = env;
    live.startLive();
    // Segmented: the pressed tab is now the selected one.
    const seg = hostOf(doc, 'segmented');
    press(find(seg, '[data-value="week"]'));
    assert.equal(find(hostOf(doc, 'segmented'), '[data-value="week"]').getAttribute('aria-selected'), 'true');
    assert.equal(find(hostOf(doc, 'segmented'), '[data-value="day"]').getAttribute('aria-selected'), 'false');
    // Token: one more, then fewer than at the start (a change of length both ways).
    const tokens = () => hostOf(doc, 'token').querySelectorAll('.kit-token').length;
    const start = tokens();
    press(find(hostOf(doc, 'token'), '[data-action="kitlive-token-add"]'));
    assert.equal(tokens(), start + 1);
    assert.ok(hostOf(doc, 'token').querySelector('.kit-token--in'), 'the new one pops in');
    press(find(hostOf(doc, 'token'), '[data-action="kitlive-token-remove"]'));
    press(find(hostOf(doc, 'token'), '[data-action="kitlive-token-remove"]'));
    assert.equal(tokens(), start - 1);
    // Toggle flips.
    const sw = () => find(hostOf(doc, 'field'), '[role="switch"]');
    const was = sw().getAttribute('aria-checked');
    press(sw());
    assert.notEqual(sw().getAttribute('aria-checked'), was);
    // Table: a header sort reorders the rows.
    const order = () => hostOf(doc, 'table').querySelectorAll('[data-row]').map((r) => r.getAttribute('data-row'));
    const before = order();
    press(find(hostOf(doc, 'table'), '[data-sort-key="title"]'));
    const after = order();
    assert.equal(after.length, before.length);
    assert.notDeepEqual(after, before, 'the rows reordered');
    assert.deepEqual(after, [...after].sort((a, b) => a.localeCompare(b)), 'by release, a to z');
    // Progress: advance, then reset.
    const bar = () => find(hostOf(doc, 'progress'), '.kit-bar__fill').style.getPropertyValue('--bar-f');
    const bar0 = bar();
    press(find(hostOf(doc, 'progress'), '[data-action="kitlive-advance"]'));
    assert.notEqual(bar(), bar0, 'the bar moved on');
    press(find(hostOf(doc, 'progress'), '[data-action="kitlive-reset"]'));
    assert.equal(bar(), bar0, 'and back');
    // Rolling number: up then down, to a value with fewer digits.
    const roll = () => find(hostOf(doc, 'stat'), '.kit-roll').getAttribute('data-roll').replace(/\D/g, '');
    press(find(hostOf(doc, 'stat'), '[data-action="kitlive-roll"][data-dir="up"]'));
    const up = roll();
    press(find(hostOf(doc, 'stat'), '[data-action="kitlive-roll"][data-dir="down"]'));
    const down = roll();
    assert.ok(Number(up) > Number(down), `${up} then ${down}`);
    assert.ok(String(down).length < String(up).length, 'fewer digits on the way down');
  } finally { tearDown(env); }
});

test('the morph button runs idle, working, done, idle; the second ends in failed', async () => {
  const env = await setUp();
  try {
    const { doc, clock } = env;
    live.startLive();
    const ok = () => find(hostOf(doc, 'button'), '[data-morph][data-ends="done"]');
    const bad = () => find(hostOf(doc, 'button'), '[data-morph][data-ends="failed"]');
    assert.equal(ok().getAttribute('data-morph'), 'idle');
    press(ok());
    assert.equal(ok().getAttribute('data-morph'), 'working');
    assert.equal(ok().getAttribute('aria-busy'), 'true');
    const [first] = [...clock.pending.keys()];
    clock.run(first);
    assert.equal(ok().getAttribute('data-morph'), 'done');
    clock.runAll();
    assert.equal(ok().getAttribute('data-morph'), 'idle', 'back to rest');
    press(bad());
    const [second] = [...clock.pending.keys()];
    clock.run(second);
    assert.equal(bad().getAttribute('data-morph'), 'failed');
    clock.runAll();
    assert.equal(bad().getAttribute('data-morph'), 'idle');
  } finally { tearDown(env); }
});

test('the sheet opens over the page on the focus stack; the close button closes it and focus returns', async () => {
  const env = await setUp();
  try {
    const { doc, clock } = env;
    live.startLive();
    const opener = find(hostOf(doc, 'sheet'), '[data-action="kitlive-open"][data-which="sheet"]');
    opener.focus();
    press(opener);
    const scrimEl = doc.getElementById('kitlive-scrim');
    assert.ok(scrimEl, 'mounted over the page');
    assert.ok(!hostOf(doc, 'sheet').contains(scrimEl), 'not inline in the row');
    assert.ok(layers.topLayer(), 'a layer on the one stack');
    assert.ok(scrimEl.querySelector('[role="dialog"]'));
    press(find(scrimEl, '[data-action="kitlive-overlay-close"]'));
    assert.equal(layers.topLayer(), null, 'the layer is gone');
    assert.equal(doc.activeElement, opener, 'focus is back on the opener');
    clock.runAll();
    assert.equal(doc.getElementById('kitlive-scrim'), null, 'removed once it has faded');
  } finally { tearDown(env); }
});

test('Escape closes the modal through the stack and focus returns to its opener', async () => {
  const env = await setUp();
  try {
    const { doc } = env;
    live.startLive();
    const opener = find(hostOf(doc, 'sheet'), '[data-action="kitlive-open"][data-which="modal"]');
    opener.focus();
    press(opener);
    assert.ok(doc.getElementById('kitlive-scrim'));
    doc.key('Escape');
    assert.equal(layers.topLayer(), null);
    assert.equal(doc.activeElement, opener);
  } finally { tearDown(env); }
});

test('the skeleton: a fast load swaps before the hold, a slow one after it', async () => {
  const env = await setUp();
  try {
    const { doc, clock } = env;
    live.startLive();
    assert.ok(hostOf(doc, 'empty').querySelector('.kit-empty'), 'at rest: the empty state, nothing loaded yet');
    press(find(hostOf(doc, 'empty'), '[data-action="kitlive-load"][data-speed="slow"]'));
    assert.ok(hostOf(doc, 'empty').querySelector('.kit-skel'), 'loading: the skeleton is drawn (it shows after its hold)');
    const slow = [...clock.pending.values()].map((t) => t.ms);
    clock.runAll();
    assert.ok(!hostOf(doc, 'empty').querySelector('.kit-skel'), 'the skeleton is gone');
    assert.ok(hostOf(doc, 'empty').querySelector('.kitl-list li'), 'the slow load ends on content');
    assert.ok(!hostOf(doc, 'empty').querySelector('.kit-empty'), 'not on an empty state');
    press(find(hostOf(doc, 'empty'), '[data-action="kitlive-load"][data-speed="fast"]'));
    const fast = [...clock.pending.values()].map((t) => t.ms);
    clock.runAll();
    assert.ok(hostOf(doc, 'empty').querySelector('.kitl-list li'), 'the fast load ends on content');
    assert.ok(!hostOf(doc, 'empty').querySelector('.kit-empty'), 'not on an empty state');
    assert.ok(Math.max(...fast) < 300, `the fast load lands inside the hold (${fast})`);
    assert.ok(Math.min(...slow) > 600, `the slow load lands after it (${slow})`);
  } finally { tearDown(env); }
});

test('the capsule goes into the top bar\'s real slot, advances and clears', async () => {
  const env = await setUp();
  try {
    const { doc } = env;
    live.startLive();
    const btn = (step) => find(hostOf(doc, 'capsule'), `[data-action="kitlive-capsule"][data-step="${step}"]`);
    press(btn('start'));
    const mine = () => capsules.capsulesNow().find((c) => c.id === live.LIVE_CAPSULE_ID);
    assert.ok(mine(), 'set through core/capsules.js');
    const v0 = mine().ring.value;
    press(btn('advance'));
    assert.ok(mine().ring.value > v0);
    press(btn('clear'));
    assert.equal(mine(), undefined);
  } finally { tearDown(env); }
});

test('stop leaves no timer, no listener, no layer, no capsule, no overlay and no filter model', async () => {
  const env = await setUp();
  try {
    const { doc, clock } = env;
    const base = listenerCount(doc);
    live.startLive();
    assert.equal(listenerCount(doc), base, 'start adds no listener');
    assert.ok(FakeObserver.all.some((o) => o.on), 'it watches for the page leaving while it runs');
    press(find(hostOf(doc, 'button'), '[data-morph][data-ends="done"]'));
    press(find(hostOf(doc, 'empty'), '[data-action="kitlive-load"][data-speed="slow"]'));
    press(find(hostOf(doc, 'capsule'), '[data-action="kitlive-capsule"][data-step="start"]'));
    press(find(hostOf(doc, 'menu'), '[data-action="kitlive-menu"]'));
    assert.ok(layers.topLayer(), 'the menu is a layer');
    press(find(hostOf(doc, 'sheet'), '[data-action="kitlive-open"][data-which="sheet"]'));
    const input = find(hostOf(doc, 'filter-field'), 'input');
    input.value = 'lo';
    demo.demoStepFor(input, 'input', { value: 'lo' });
    assert.ok(demo.demoModelCount() > 0, 'the filter demo holds a model');
    assert.ok(clock.pending.size > 0);
    live.stopLive();
    assert.equal(clock.pending.size, 0, 'no timer left');
    assert.equal(listenerCount(doc), base, 'no listener left (the stack dropped its key listener with its last layer)');
    assert.equal(layers.topLayer(), null, 'no layer left');
    assert.equal(capsules.capsulesNow().find((c) => c.id === live.LIVE_CAPSULE_ID), undefined, 'no capsule left');
    assert.equal(doc.getElementById('kitlive-scrim'), null, 'no overlay left');
    assert.equal(demo.demoModelCount(), 0, 'the filter demo is stopped with it: one lifecycle');
    assert.ok(FakeObserver.all.every((o) => !o.on), 'the watch is disconnected');
    assert.equal(live.isLiveRunning(), false);
  } finally { tearDown(env); }
});

test('it stops by itself when the kit page leaves the screen', async () => {
  const env = await setUp();
  try {
    const { doc } = env;
    live.startLive();
    const watch = FakeObserver.all.filter((o) => o.on).pop();
    watch.fn([]);
    assert.equal(live.isLiveRunning(), true, 'still on screen');
    const pageEl = doc.querySelector('[data-kit-page]');
    pageEl.parentNode.removeChild(pageEl);
    watch.fn([]);
    assert.equal(live.isLiveRunning(), false, 'stopped once the page is gone');
    assert.equal(watch.on, false);
  } finally { tearDown(env); }
});

// ── fix round 1 ─────────────────────────────────────────────────────────────
// The undo entry: the kit's "With undo" toast is on the app's real stack, so
// it must never outlive the visit, never come back on the next one, and never
// take more than one of the stack's slots at a time.
const undoBtn = (doc) => find(hostOf(doc, 'toast'), '[data-action="kitlive-toast"][data-kind="undo"]');
async function kitUndosLeft() {
  let n = 0;
  for (let guard = 0; guard < 30; guard += 1) {
    const r = await undo.undoLast();
    if (!r) break;
    // A dead entry now comes back as { ok: false, reason } (Plan D Task 17):
    // only an entry that really ran counts as a valid kit entry.
    if (r.ok && r.label === 'Hide Low Tide') n += 1;
  }
  return n;
}

test('"With undo": ten presses leave at most one valid kit entry on the stack', async () => {
  const env = await setUp();
  try {
    undo.clearUndo();
    live.startLive();
    for (let i = 0; i < 10; i += 1) press(undoBtn(env.doc));
    assert.equal(await kitUndosLeft(), 1);
  } finally { undo.clearUndo(); tearDown(env); }
});

test('"With undo": after stop no kit entry is valid, and none comes back on the next visit', async () => {
  const env = await setUp();
  try {
    undo.clearUndo();
    live.startLive();
    press(undoBtn(env.doc));
    assert.equal(undo.canUndo(), true, 'valid while the visit runs');
    live.stopLive();
    assert.equal(undo.canUndo(), false, 'none valid after stop');
    live.startLive();
    assert.equal(undo.canUndo(), false, 'the first visit\'s entry stays invalid on the next visit');
    assert.equal(await kitUndosLeft(), 0);
  } finally { undo.clearUndo(); tearDown(env); }
});

test('"With undo": the entry ends with its toast (10 s)', async () => {
  const env = await setUp();
  const realNow = Date.now;
  try {
    undo.clearUndo();
    live.startLive();
    press(undoBtn(env.doc));
    assert.equal(undo.canUndo(), true);
    const t0 = realNow();
    Date.now = () => t0 + 10001;
    assert.equal(undo.canUndo(), false, 'gone once the toast\'s 10 s are up');
  } finally { Date.now = realNow; undo.clearUndo(); tearDown(env); }
});

// The menu.
const trigger = (doc) => find(hostOf(doc, 'menu'), '[data-action="kitlive-menu"]');
const menuShut = (doc) => {
  assert.equal(trigger(doc).getAttribute('aria-expanded'), 'false', 'aria-expanded says closed');
  assert.equal(layers.topLayer(), null, 'no layer on the stack');
};

test('a full kit render while the menu is open: the trigger, the drawn menu and the stack agree', async () => {
  const env = await setUp();
  try {
    const { doc } = env;
    live.startLive();
    press(trigger(doc));
    assert.ok(doc.getElementById('kitlive-menu'), 'open');
    assert.ok(layers.topLayer(), 'a layer');
    // What the kit screen's render() draws, swapped in for the page.
    const html = live.liveTrayHtml();
    const pageEl = doc.querySelector('[data-kit-page]');
    for (const n of Array.from(pageEl.childNodes)) pageEl.removeChild(n);
    await mount(doc, html, pageEl);
    const drawn = doc.getElementById('kitlive-menu');
    if (drawn) {
      assert.equal(trigger(doc).getAttribute('aria-expanded'), 'true');
      assert.ok(layers.topLayer(), 'a drawn menu has its layer');
    } else {
      menuShut(doc);
    }
    // And it opens again from there.
    press(trigger(doc));
    assert.ok(doc.getElementById('kitlive-menu'));
    assert.equal(trigger(doc).getAttribute('aria-expanded'), 'true');
    assert.ok(layers.topLayer());
  } finally { tearDown(env); }
});

test('the menu closes on a press outside it, and stays open for a press inside it', async () => {
  const env = await setUp();
  try {
    const { doc } = env;
    live.startLive();
    const base = listenerCount(doc);
    press(trigger(doc));
    const item = find(doc.getElementById('kitlive-menu'), '[role="menuitem"]');
    doc.fire('pointerdown', { target: item });
    assert.ok(layers.topLayer(), 'a press inside keeps it open');
    doc.fire('pointerdown', { target: trigger(doc) });
    assert.ok(layers.topLayer(), 'a press on its own trigger is the toggle\'s');
    doc.fire('pointerdown', { target: find(hostOf(doc, 'table'), 'th, td') });
    menuShut(doc);
    assert.equal(listenerCount(doc), base, 'the outside-press listener went with it');
  } finally { tearDown(env); }
});

test('the menu closes when focus leaves it by Tab, and Tab goes on from the trigger', async () => {
  const env = await setUp();
  try {
    const { doc } = env;
    live.startLive();
    press(trigger(doc));
    const first = find(doc.getElementById('kitlive-menu'), '[role="menuitem"][tabindex="0"]');
    assert.equal(doc.activeElement, first, 'focus is in the menu');
    const ev = doc.key('Tab');
    menuShut(doc);
    assert.equal(ev.defaultPrevented, false, 'the browser moves focus on');
    assert.equal(doc.activeElement, trigger(doc), 'from the trigger, so Tab lands on what follows it');
    // The menu fades after the trigger in page order: while it fades it takes
    // no focus, or the browser's Tab would land back in it (seen live).
    const fading = doc.getElementById('kitlive-menu');
    assert.ok(!fading || fading.hasAttribute('inert'), 'the fading menu is inert');
    env.clock.runAll();
    press(trigger(doc));
    doc.key('Tab', { shiftKey: true });
    menuShut(doc);
  } finally { tearDown(env); }
});

test('render() ran but the page never mounted: it stops itself after one frame', async () => {
  const env = await setUp();
  try {
    const { doc, clock } = env;
    const ctxBefore = popover.getPopoverContext();
    const pageEl = doc.querySelector('[data-kit-page]');
    pageEl.parentNode.removeChild(pageEl);
    live.startLive();
    assert.equal(live.isLiveRunning(), true);
    assert.equal(popKeys.hasPopKey('kitlive:about'), true);
    clock.runAll();
    assert.equal(live.isLiveRunning(), false, 'stopped');
    assert.ok(FakeObserver.all.every((o) => !o.on), 'no observer left');
    assert.equal(popKeys.hasPopKey('kitlive:about'), false, 'no popover key left');
    assert.equal(popover.getPopoverContext(), ctxBefore, 'the popover context is put back');
  } finally { tearDown(env); }
});

test('a full re-render (the page node replaced in one task) keeps it running; leaving stops it', async () => {
  const env = await setUp();
  try {
    const { doc, clock } = env;
    live.startLive();
    const watch = FakeObserver.all.filter((o) => o.on).pop();
    const old = doc.querySelector('[data-kit-page]');
    const [fresh] = await mount(doc, `<div data-kit-page>${live.liveTrayHtml()}</div>`, doc.createElement('div'));
    old.replaceWith(fresh);
    watch.fn([]);
    clock.runAll();
    assert.equal(live.isLiveRunning(), true, 'still running after a re-render');
    assert.equal(watch.on, true);
    fresh.parentNode.removeChild(fresh);
    watch.fn([]);
    assert.equal(live.isLiveRunning(), false, 'stopped once the page left');
    assert.equal(watch.on, false);
  } finally { tearDown(env); }
});

test('the live row\'s captions carry their full words, escaped, in a title (live gate Minor 2)', () => {
  const src = fs.readFileSync(LIVE_SRC, 'utf8');
  assert.match(src, /<span class="kitp-label" title="\$\{escapeHtml\(item\.todo\)\}">\$\{escapeHtml\(item\.todo\)\}<\/span>/);
  const html = page.renderKitPage();
  const tray = html.slice(html.indexOf('data-kit-live'), html.indexOf('data-kit-id'));
  const labels = [...tray.matchAll(/<span class="kitp-label"([^>]*)>([^<]*)<\/span>/g)];
  assert.equal(labels.length, EXPECTED.length);
  for (const [, attrs, text] of labels) assert.equal(attrs, ` title="${text}"`);
});
