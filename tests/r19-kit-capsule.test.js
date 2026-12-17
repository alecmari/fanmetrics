'use strict';

// tests/r19-kit-capsule.test.js — K21, the live capsule (1.9 Plan B, Task 16).
// components/kit/capsule.js draws one running job (closed: the ring and a
// short title; open: the detail and one action); core/capsules.js holds the
// jobs (at most two shown, a third waits), paints them into the top bar's
// slot in place and keeps an open capsule on the focus stack as a non-modal
// layer. layout/shell.js draws the empty slot.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');
const { KitDocument, mount } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const css = (name) => fs.readFileSync(path.join(SOCIAL, 'styles', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

let mod;
let core;
let layers;
let SH;
test.before(async () => {
  mod = await import(url('components', 'kit', 'capsule.js'));
  core = await import(url('core', 'capsules.js'));
  layers = await import(url('core', 'focus-layers.js'));
  SH = await import(url('layout', 'shell.js'));
});
test.beforeEach(() => {
  if (core) core.__resetCapsulesForTest();
  if (layers) layers.__resetFocusLayersForTest();
});

const SLOT = '<div id="capslot" class="kit-capsules" role="group" aria-label="Running jobs"><span class="pp-vh kit-capsules__live" role="status" aria-live="polite"></span></div>';
async function slotDoc() {
  const doc = new KitDocument();
  const [slot] = await mount(doc, SLOT);
  return { doc, slot };
}
const capsOf = (slot) => [...slot.children].filter((c) => c.getAttribute('data-capsule-id') !== null).map((c) => c.getAttribute('data-capsule-id'));
const liveOf = (slot) => slot.querySelector('.kit-capsules__live');
const liveWrites = (doc, live) => doc.writes.filter((w) => w[0] === 'text' && w.target === live);
const job = (over = {}) => ({ kind: 'capture', title: 'Capturing', ring: { value: 3, total: 19 }, detail: 'Juniper Vale · Apple Music next', action: { label: 'Open capture', action: 'route', dataAttrs: { route: 'capture' } }, ...over });

// ── the three standard kit tests ────────────────────────────────────────────
test('capsule: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('capsule: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-capsule.css'), []));
test('capsule: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/capsule.js'), []));

test('capsule: the states and kinds are the brief\'s', () => {
  // no-ring: 1.9 Plan D Task 15 (a job with no progress draws its still icon).
  assert.deepEqual([...mod.STATES], ['closed', 'open', 'done', 'two-at-once', 'no-ring']);
  assert.deepEqual([...mod.CAPSULE_KINDS], ['capture', 'sync', 'export', 'import', 'backup']);
});

// ── the kit markup ──────────────────────────────────────────────────────────
test('closed: the ring, a short title and rolled digits on one button; the detail is inert', () => {
  const html = mod.liveCapsule({ id: 'cap1', ...job({ ring: { value: 12, total: 19 } }) });
  assert.match(html, /^<div class="kit-capsule kit-capsule--capture" data-capsule-id="cap1">/);
  assert.match(html, /<button type="button" class="kit-capsule__face kit-capsule__btn" data-action="capsule-toggle" data-capsule-id="cap1" aria-expanded="false" aria-controls="cap1-more" aria-label="Capturing, 12 of 19" data-tip="Capturing, 12 of 19">/);
  assert.match(html, /class="kit-ring__svg"/);
  assert.match(html, /class="kit-roll" data-roll="12"/);
  assert.match(html, /<div class="kit-capsule__more" id="cap1-more" inert>/);
  // R114: the capsule carries no spoken line of its own (the slot's live node does).
  assert.doesNotMatch(html, /kit-capsule__say|aria-live|role="status"/);
  // Every digit and word on the face is hidden: the button's name speaks for it.
  assert.match(html, /<span class="kit-capsule__in" aria-hidden="true">/);
});

test('open: the detail and one kit button, not inert, aria-expanded true', () => {
  const html = mod.liveCapsule({ id: 'cap1', ...job(), open: true });
  assert.match(html, /kit-capsule kit-capsule--capture is-open/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /<div class="kit-capsule__more" id="cap1-more">/);
  assert.match(html, /Juniper Vale · Apple Music next/);
  assert.match(html, /class="kit-btn kit-btn--plain kit-btn--sm"[^>]*data-action="route"[^>]*data-route="capture"/);
});

test('ring null draws the still kind icon and no digits; an unstated total the unknown arc; done draws the tick', () => {
  // 1.9 Plan D Task 15: no progress at all draws no turning arc.
  const unknown = mod.liveCapsule({ id: 'u', kind: 'sync', ring: null, title: 'Syncing' });
  assert.doesNotMatch(unknown, /kit-ring__svg|is-unknown/);
  assert.ok(unknown.includes(`<span class="kit-capsule__ring"><span class="kit-capsule__still" data-kind="sync">${mod.CAPSULE_ICONS.sync}</span></span>`));
  assert.doesNotMatch(unknown, /kit-roll/);
  assert.match(unknown, /aria-label="Syncing, working"/);
  const untotalled = mod.liveCapsule({ id: 'v', kind: 'sync', ring: { value: 12 }, title: 'Syncing' });
  assert.match(untotalled, /kit-ring__svg is-unknown/);
  const done = mod.liveCapsule({ id: 'd', kind: 'export', ring: { value: 4, total: 4 }, title: 'Exported', done: true });
  assert.match(done, /kit-capsule--export is-done/);
  assert.match(done, /kit-capsule__tick/);
  assert.doesNotMatch(done, /kit-ring__svg/);
  // Done: the title is the done words, and the whole name.
  assert.match(done, /aria-label="Exported"/);
});

test('each kind has its own icon, drawn on the 16 grid at 1.6', () => {
  const icons = mod.CAPSULE_KINDS.map((kind) => mod.liveCapsule({ id: kind, kind, ring: null, title: 'x', open: true })
    .match(/<span class="kit-capsule__icon">(<svg[\s\S]*?<\/svg>)<\/span>/)[1]);
  assert.equal(new Set(icons).size, 5);
  for (const svg of icons) {
    assert.match(svg, /^<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">/);
  }
});

test('a wrong id or kind throws in the kit; values are escaped', () => {
  assert.throws(() => mod.liveCapsule({ kind: 'capture', title: 'x' }), /id/);
  assert.throws(() => mod.liveCapsule({ id: 'a', kind: 'upload', title: 'x' }), /kind/);
  const html = mod.liveCapsule({ id: 'a', kind: 'capture', title: '<i>x</i>', detail: '<b>y</b>', open: true });
  assert.ok(!html.includes('<i>x</i>') && !html.includes('<b>y</b>'));
});

// ── every state of the face (fix round 1, item 2) ───────────────────────────
test('closed specimen: the face at rest, hover, pressed and focus, side by side; open: focus on the action', () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((x) => [x.state, x]));
  const faces = [...by.closed.html.matchAll(/<button type="button" class="kit-capsule__face kit-capsule__btn([^"]*)"/g)].map((m) => m[1].trim());
  assert.deepEqual(faces, ['', 'is-hover', 'is-pressed', 'is-focus']);
  assert.match(by.closed.label, /rest, hover, pressed and focus/);
  // Every face draws the same capsule: the same name and count.
  assert.equal(by.closed.html.split('aria-label="Capturing, 12 of 19"').length, 5);
  assert.match(by.open.html, /<button type="button" class="kit-btn is-focus kit-btn--plain kit-btn--sm"/);
  assert.match(by.open.label, /focus on the action/);
  assert.deepEqual([...mod.CAPSULE_FACES], ['hover', 'pressed', 'focus']);
  assert.throws(() => mod.liveCapsule({ id: 'x', kind: 'capture', title: 'x', face: 'disabled' }), /face/);
  // A capsule has no disabled state, and says so.
  assert.match(fs.readFileSync(path.join(SOCIAL, 'components', 'kit', 'capsule.js'), 'utf8'), /A capsule has no disabled state/);
});

test('the forced faces read the same rules as the live control (hover, pressed, focus), and pressed is complete', () => {
  const sheet = css('13-kit-capsule.css');
  assert.match(sheet, /\.kit-capsule__face:is\(:hover, \.is-hover\)\s*\{/);
  // Pressed: the wash and filter: none under all three, the squeeze under two.
  assert.match(sheet, /\.kit-capsule__face:is\(:active, \[data-pressing="1"\], \.is-pressed\)\s*\{[^}]*background:[^}]*filter:\s*none/);
  // The real press is :active (materialize.js does not mark the face), so the squeeze is there too.
  assert.match(sheet, /\.kit-capsule__face:is\(:active, \[data-pressing="1"\], \.is-pressed\)\s*\{\s*transform:\s*scale\(\.97\)/);
  assert.match(sheet, /\.kit-capsule__face\s*\{[^}]*transition:[^;]*transform var\(--dur-fast\)/);
  // The press rule's transition would drop the wash's fade: restated, after the focus rule.
  const press = sheet.indexOf('.kit-capsule__face[data-pressing="1"] {');
  assert.ok(press > sheet.indexOf('.kit-capsule__face:is(:focus-visible, .is-focus)'));
  assert.match(sheet.slice(press), /^[^}]*transition:\s*transform var\(--dur-micro\) var\(--ease-standard\), background-color var\(--dur-fast\) var\(--ease-standard\)/);
  assert.match(sheet, /\.kit-capsule__face:is\(:focus-visible, \.is-focus\)\s*\{[^}]*outline: var\(--focus-w\) solid var\(--interact\)/);
});

test('the ring track on the pill reads in both themes (--cap-track), the arc is --inv-good', () => {
  const sheet = css('13-kit-capsule.css');
  assert.match(sheet, /--cap-track:\s*color-mix\(in oklab, var\(--inv-text-2\) 45%, var\(--inv\)\)/);
  assert.match(sheet, /\.kit-capsule \.kit-ring__track\s*\{\s*stroke:\s*var\(--cap-track\)/);
  assert.match(sheet, /\.kit-capsule \.kit-ring__arc\s*\{\s*stroke:\s*var\(--inv-good\)/);
});

test('the face is a press materialize.js marks (so the real press squeezes like the forced one)', async () => {
  const M = await import(url('components', 'materialize.js'));
  const doc = new KitDocument();
  const [el] = await mount(doc, mod.liveCapsule({ id: 'p', kind: 'capture', title: 'x' }));
  assert.equal(M.pressKind(el.querySelector('.kit-capsule__face')), 'button');
});

test('the capsule takes the pointer inside the top bar (which takes none) and is no drag handle', () => {
  const sheet = css('13-kit-capsule.css');
  assert.match(sheet, /\.kit-capsule\s*\{[^}]*pointer-events:\s*auto;[^}]*-webkit-app-region:\s*no-drag/);
});

test('R115: narrow, the second capsule collapses to its ring (title and count hidden, the name keeps both)', () => {
  const sheet = css('13-kit-capsule.css');
  const narrow = sheet.slice(sheet.indexOf('@media (max-width: 1100px)'));
  assert.match(narrow, /\.kit-capsule \+ \.kit-capsule :is\(\.kit-capsule__title, \.kit-capsule__n\)\s*\{\s*display:\s*none/);
  // The ring host stays, so a done capsule shows its tick there.
  assert.doesNotMatch(narrow.slice(0, narrow.indexOf('@media', 10)), /kit-capsule__ring\s*\{[^}]*display:\s*none/);
});

// ── what it says (R114) ─────────────────────────────────────────────────────
// Every string assistive tech can reach under a node: text not inside
// aria-hidden, and aria-labels.
function spoken(node) {
  if (!node) return [];
  if (node.nodeType === 3) return [node.textContent];
  if (node.nodeType !== 1) return [];
  if (node.getAttribute('aria-hidden') === 'true') return [];
  const out = [];
  if (node._text) out.push(node._text);
  const label = node.getAttribute('aria-label');
  if (label) out.push(label);
  for (const c of node.childNodes) out.push(...spoken(c));
  return out;
}
const numbersIn = (strings) => strings.join(' ').match(/\d+/g) || [];

test('R114: the line has no digits; capsuleSay and its key change on entering and done only', () => {
  assert.equal(mod.capsuleSay({ title: 'Capturing', ring: { value: 12, total: 19 } }), 'Capturing started');
  assert.equal(mod.capsuleSay({ title: 'Exported', done: true }), 'Exported');
  assert.equal(mod.capsuleSayKey({ title: 'A' }), mod.capsuleSayKey({ title: 'B' }));
  assert.notEqual(mod.capsuleSayKey({ done: false }), mod.capsuleSayKey({ done: true }));
  assert.equal(mod.capsuleLabel({ title: 'Capturing', ring: { value: 12, total: 19 } }), 'Capturing, 12 of 19');
});

test('R114 (a): no number in the slot differs from the face\'s label, after 3 -> 12 -> 19 and after done', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { slot } = await slotDoc();
  core.mountCapsules(slot);
  for (const value of [3, 12, 19]) {
    core.setCapsule('a', job({ ring: { value, total: 19 } }));
    const face = slot.querySelector('.kit-capsule__face');
    const allowed = new Set(numbersIn([face.getAttribute('aria-label')]));
    // The probe sees the name, and the hidden roll digits are really there (and skipped).
    assert.ok(spoken(slot).includes(`Capturing, ${value} of 19`));
    assert.ok(slot.textContent.includes('0123456789') && !spoken(slot).join(' ').includes('0123456789'));
    assert.deepEqual(numbersIn(spoken(slot)).filter((n) => !allowed.has(n)), [], `at ${value}`);
    assert.deepEqual(numbersIn([liveOf(slot).textContent]), [], 'the live line has no digits');
  }
  core.clearCapsule('a', { done: true, title: 'Captured' });
  assert.deepEqual(numbersIn(spoken(slot)), [], 'done: no number anywhere');
  assert.equal(liveOf(slot).textContent, 'Captured');
});

test('the tip follows the job: a tick and done change it; a name over 60 characters takes the title alone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { slot } = await slotDoc();
  core.mountCapsules(slot);
  const face = () => slot.querySelector('.kit-capsule__face');
  core.setCapsule('a', job());
  assert.equal(face().getAttribute('data-tip'), 'Capturing, 3 of 19');
  core.setCapsule('a', job({ ring: { value: 12, total: 19 } }));
  assert.equal(face().getAttribute('data-tip'), 'Capturing, 12 of 19', 'a tick changes the tip');
  assert.equal(face().getAttribute('data-tip'), face().getAttribute('aria-label'));
  const long = 'Capturing every source for the whole workspace at once now';
  core.setCapsule('a', job({ title: long, ring: { value: 123, total: 190 } }));
  assert.ok(face().getAttribute('aria-label').length > 60, 'the name itself keeps every word');
  assert.equal(face().getAttribute('data-tip'), long.slice(0, 60), 'over 60 characters: the title alone');
  assert.equal(mod.capsuleTip({ title: long, ring: { value: 123, total: 190 } }), long.slice(0, 60));
  assert.ok(mod.liveCapsule({ id: 'x', kind: 'capture', title: long, ring: { value: 123, total: 190 } }).includes(`data-tip="${long.slice(0, 60)}"`), 'the render uses the same helper');
  core.clearCapsule('a', { done: true, title: 'Captured' });
  assert.equal(face().getAttribute('data-tip'), 'Captured', 'done changes the tip');
});

test('R114 (b, c, d): entering writes the live node once, a tick writes nothing, done writes once', async () => {
  const { doc, slot } = await slotDoc();
  core.mountCapsules(slot);
  const live = liveOf(slot);
  doc.writes.length = 0;
  core.setCapsule('a', job());
  assert.equal(liveWrites(doc, live).length, 1, 'entering: one write');
  assert.equal(live.textContent, 'Capturing started');
  doc.writes.length = 0;
  for (const value of [4, 5, 12, 19]) core.setCapsule('a', job({ ring: { value, total: 19 } }));
  assert.equal(liveWrites(doc, live).length, 0, 'ticks: no write');
  core.clearCapsule('a', { done: true, title: 'Captured' });
  assert.equal(liveWrites(doc, live).length, 1, 'done: one write');
  assert.equal(live.textContent, 'Captured');
  // The buttons are outside the live node; the slot is a named group, not live.
  assert.equal(live.querySelector('button'), null);
  assert.equal(slot.getAttribute('role'), 'group');
  assert.equal(slot.getAttribute('aria-live'), null);
});

test('R114 (e): two capsules entering in one paint are one joined write, never a lost line', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  core.setCapsule('a', job());
  core.setCapsule('b', job({ kind: 'sync', title: 'Syncing', ring: null }));
  core.setCapsule('c', job({ kind: 'backup', title: 'Backing up' }));
  const { doc, slot } = await slotDoc();
  doc.writes.length = 0;
  core.mountCapsules(slot);
  const live = liveOf(slot);
  assert.equal(liveWrites(doc, live).length, 1);
  assert.equal(live.textContent, 'Capturing started. Syncing started.');
  // The third enters when the first leaves: its own line, once.
  core.clearCapsule('a', { done: true, title: 'Captured' });
  assert.equal(live.textContent, 'Captured');
  doc.writes.length = 0;
  t.mock.timers.tick(2000);
  assert.deepEqual(capsOf(slot), ['b', 'c']);
  assert.equal(liveWrites(doc, live).length, 1);
  assert.equal(live.textContent, 'Backing up started');
});

test('the live node is added to a slot drawn without one, and stays last', async () => {
  const doc = new KitDocument();
  const [slot] = await mount(doc, '<div class="kit-capsules" role="group" aria-label="Running jobs"></div>');
  core.mountCapsules(slot);
  core.setCapsule('a', job());
  core.setCapsule('b', job({ kind: 'sync', title: 'Syncing' }));
  const kids = [...slot.children];
  assert.equal(kids.length, 3);
  assert.ok(kids[2].classList.contains('kit-capsules__live'));
  assert.equal(kids[2].getAttribute('role'), 'status');
});

// ── focus when a capsule leaves (item 4c) ───────────────────────────────────
const BAR = '<header class="tb"><div class="cx cx-r">'
  + '<div id="capslot" class="kit-capsules" role="group" aria-label="Running jobs"><span class="pp-vh kit-capsules__live" role="status" aria-live="polite"></span></div>'
  + '<div id="utilcap" role="group"><button id="journalbtn" type="button" disabled>J</button><button id="questionsbtn" type="button">Q</button></div>'
  + '</div></header>';
async function barDoc() {
  const doc = new KitDocument();
  await mount(doc, BAR);
  return { doc, slot: doc.getElementById('capslot') };
}

test('4c: removing the capsule that has focus moves it to the next shown capsule\'s face', async () => {
  const { doc, slot } = await barDoc();
  core.mountCapsules(slot);
  core.setCapsule('a', job());
  core.setCapsule('b', job({ kind: 'sync', title: 'Syncing' }));
  slot.querySelector('.kit-capsule__face').focus();
  core.clearCapsule('a');
  assert.equal(doc.activeElement, slot.querySelector('[data-capsule-id="b"] .kit-capsule__face'));
  // Focus on the open panel's button: the same.
  core.setCapsule('c', job({ kind: 'backup', title: 'Backing up' }));
  core.toggleCapsule('c');
  const act = slot.querySelector('[data-capsule-id="c"] .kit-capsule__more button');
  act.focus();
  core.clearCapsule('c');
  assert.equal(doc.activeElement, slot.querySelector('[data-capsule-id="b"] .kit-capsule__face'));
});

test('4c: with no capsule left, focus goes to the first focusable control after the slot; elsewhere it is left alone', async () => {
  const { doc, slot } = await barDoc();
  core.mountCapsules(slot);
  core.setCapsule('a', job());
  slot.querySelector('.kit-capsule__face').focus();
  core.clearCapsule('a');
  assert.equal(doc.activeElement, doc.getElementById('questionsbtn'), 'skips the disabled control');
  // Focus elsewhere: untouched.
  core.setCapsule('b', job());
  const other = doc.getElementById('questionsbtn');
  other.focus();
  const before = other._focusCount;
  core.clearCapsule('b');
  assert.equal(doc.activeElement, other);
  assert.equal(other._focusCount, before);
});

test('clearCapsule with done takes a done title; setCapsule with done says its title as it is', async () => {
  const { slot } = await slotDoc();
  core.mountCapsules(slot);
  core.setCapsule('e', { kind: 'export', title: 'Exported', ring: { value: 4, total: 4 }, done: true });
  assert.equal(liveOf(slot).textContent, 'Exported');
  assert.equal(slot.querySelector('.kit-capsule__face').getAttribute('aria-label'), 'Exported');
});

// ── the partial ─────────────────────────────────────────────────────────────
test('the capsule partial has no infinite loop; opening moves transform and opacity only', () => {
  const sheet = css('13-kit-capsule.css');
  assert.doesNotMatch(sheet, /infinite/);
  for (const m of sheet.matchAll(/transition:\s*([^;]+);/g)) {
    assert.doesNotMatch(m[1], /\b(width|height|inline-size|block-size|top|left|right|bottom|margin|padding)\b/, m[1]);
  }
  assert.match(sheet, /\.kit-capsule__more\s*\{[^}]*transition:\s*opacity var\(--dur\) var\(--ease-standard\), transform var\(--dur\) var\(--ease-standard\)/);
  // The slot takes no room: it is not a box of its own.
  assert.match(sheet, /\.kit-capsules\s*\{[^}]*display:\s*contents/);
  // Fades only and Reduce Motion: a fade, no growing.
  const shell = css('25-shell-motion.css');
  assert.match(shell, /html\[data-motion="reduced"\] \.kit-capsule__more\s*\{[^}]*transform:\s*none !important/);
  assert.match(shell, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.kit-capsule__more\s*\{[^}]*transform:\s*none !important/);
});

// ── the core module ─────────────────────────────────────────────────────────
test('setCapsule three times: two are shown, the third waits, and takes the first free place', () => {
  core.setCapsule('a', job());
  core.setCapsule('b', job({ kind: 'sync', title: 'Syncing' }));
  core.setCapsule('c', job({ kind: 'backup', title: 'Backing up' }));
  assert.deepEqual(core.capsulesNow().slice(0, 2).map((m) => m.id), ['a', 'b']);
  assert.deepEqual(core.capsulesNow().map((m) => m.id), ['a', 'b', 'c']);
  core.clearCapsule('a');
  assert.deepEqual(core.capsulesNow().slice(0, 2).map((m) => m.id), ['b', 'c']);
  // Setting an id again updates it in place, it does not move to the back.
  core.setCapsule('b', job({ title: 'Still syncing' }));
  assert.deepEqual(core.capsulesNow().map((m) => m.id), ['b', 'c']);
  assert.equal(core.capsulesNow()[0].title, 'Still syncing');
});

test('clearCapsule with done shows the tick for 2000 ms, then removes it; setting it again cancels the timer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(core.CAPSULE_DONE_MS, 2000);
  core.setCapsule('a', job());
  core.clearCapsule('a', { done: true });
  t.mock.timers.tick(100);
  assert.equal(core.capsulesNow()[0].done, true);
  t.mock.timers.tick(1899);
  assert.equal(core.capsulesNow().length, 1);
  t.mock.timers.tick(1);
  assert.equal(core.capsulesNow().length, 0);
  core.setCapsule('b', job());
  core.clearCapsule('b', { done: true });
  t.mock.timers.tick(1000);
  core.setCapsule('b', job({ title: 'Again' }));
  t.mock.timers.tick(5000);
  assert.deepEqual(core.capsulesNow().map((m) => [m.id, m.done]), [['b', false]]);
});

test('mount: paints into the slot; a tick of digits patches in place (same nodes, a roll, the arc moves, nothing re-announced)', async () => {
  const { doc, slot } = await slotDoc();
  assert.equal(core.mountCapsules(slot), true);
  assert.deepEqual(capsOf(slot), [], 'empty: nothing drawn but the live node');
  core.setCapsule('a', job());
  assert.deepEqual(capsOf(slot), ['a']);
  const cap = slot.children[0];
  const rollEl = cap.querySelector('.kit-roll');
  const arc = cap.querySelector('.kit-ring__arc');
  const live = liveOf(slot);
  assert.equal(live.textContent, 'Capturing started');
  assert.equal(rollEl.getAttribute('data-roll'), '3');
  assert.ok(!rollEl.classList.contains('is-armed'), 'first paint never rolls');
  doc.writes.length = 0;
  core.setCapsule('a', job({ ring: { value: 12, total: 19 } }));
  assert.equal(slot.children[0], cap, 'the capsule node is kept');
  assert.equal(cap.querySelector('.kit-roll'), rollEl, 'the roll node is kept');
  assert.equal(rollEl.getAttribute('data-roll'), '12');
  assert.ok(rollEl.classList.contains('is-armed'), 'the digits rolled');
  assert.equal(arc.style.getPropertyValue('--ring-p'), '63.16');
  assert.deepEqual(liveWrites(doc, live), [], 'a digit tick writes nothing to the live node');
  assert.equal(cap.querySelector('.kit-capsule__face').getAttribute('aria-label'), 'Capturing, 12 of 19');
  // A new title is not announced (R114: only entering and done are).
  core.setCapsule('a', job({ title: 'Capturing Spotify', ring: { value: 13, total: 19 } }));
  assert.deepEqual(liveWrites(doc, live), []);
  assert.equal(cap.querySelector('.kit-capsule__title').textContent, 'Capturing Spotify');
  // The same model again writes nothing.
  doc.writes.length = 0;
  core.setCapsule('a', job({ title: 'Capturing Spotify', ring: { value: 13, total: 19 } }));
  assert.deepEqual(doc.writes, []);
});

test('mount: two are painted, a third waits, done swaps the ring for the tick in place and then leaves', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { slot } = await slotDoc();
  core.mountCapsules(slot);
  core.setCapsule('a', job());
  core.setCapsule('b', job({ kind: 'sync', title: 'Syncing', ring: null }));
  core.setCapsule('c', job({ kind: 'backup', title: 'Backing up' }));
  assert.deepEqual(capsOf(slot), ['a', 'b']);
  const a = slot.children[0];
  core.clearCapsule('a', { done: true });
  assert.equal(slot.children[0], a);
  assert.ok(a.classList.contains('is-done'));
  assert.ok(a.querySelector('.kit-capsule__tick'));
  assert.equal(liveOf(slot).textContent, 'Capturing, done', 'no done title given: "<title>, done"');
  assert.equal(a.querySelector('.kit-capsule__face').getAttribute('aria-label'), 'Capturing, done');
  t.mock.timers.tick(2000);
  assert.deepEqual(capsOf(slot), ['b', 'c']);
  core.clearCapsule('b');
  core.clearCapsule('c');
  assert.deepEqual(capsOf(slot), []);
});

test('mount: a missing or wrong root is a no-op', async () => {
  const doc = new KitDocument();
  const [other] = await mount(doc, '<div class="not-a-slot"></div>');
  assert.equal(core.mountCapsules(null), false);
  assert.equal(core.mountCapsules(other), false);
  core.setCapsule('a', job());
  assert.equal(other.children.length, 0);
  assert.deepEqual(doc.writes, []);
});

test('open: a press opens it as a non-modal layer; Escape closes it and focus goes back to the capsule', async () => {
  const { doc, slot } = await slotDoc();
  const restore = require('./helpers/kit-dom').install(doc);
  try {
    core.mountCapsules(slot);
    core.setCapsule('a', job());
    const cap = slot.children[0];
    const face = cap.querySelector('.kit-capsule__face');
    face.focus();
    assert.equal(core.toggleCapsule('a', { opener: face }), true);
    assert.equal(slot.children[0], cap, 'opening keeps the node');
    assert.ok(cap.classList.contains('is-open'));
    assert.equal(face.getAttribute('aria-expanded'), 'true');
    assert.ok(!cap.querySelector('.kit-capsule__more').hasAttribute('inert'));
    assert.equal(layers.topLayer().root, cap);
    // Tab is untouched (non-modal).
    assert.equal(layers.handleLayerKeydown({ key: 'Tab', preventDefault() {}, stopPropagation() {} }), false);
    const ev = doc.key('Escape');
    assert.ok(ev.defaultPrevented);
    assert.equal(layers.topLayer(), null);
    assert.ok(!cap.classList.contains('is-open'));
    assert.equal(face.getAttribute('aria-expanded'), 'false');
    assert.ok(cap.querySelector('.kit-capsule__more').hasAttribute('inert'));
    assert.equal(doc.activeElement, face);
    // A second press closes it too, with no layer left behind.
    core.toggleCapsule('a', { opener: face });
    core.toggleCapsule('a', { opener: face });
    assert.equal(layers.topLayer(), null);
  } finally { restore(); }
});

test('core/capsules.js adds no keydown listener and touches no DOM at import', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'core', 'capsules.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /addEventListener/);
  assert.doesNotMatch(src, /innerHTML/);
  assert.match(src, /export function __resetCapsulesForTest/);
});

// ── the slot in the top bar ─────────────────────────────────────────────────
const SHELL_ARGS = {
  workspace: { artists: [{ id: 'a622d8bb', name: 'Elias Thorne', postCount: 1 }], user: { name: 'Alec Marinov', role: 'Admin' } },
  route: 'today', activeArtistId: 'a622d8bb', bodyHtml: '<p>b</p>', themeMode: 'dark', theme: { mode: 'dark' },
  notice: null, activity: { running: true }, org: { id: 'o', name: 'Fanmetrics' },
};

test('shell: one empty status slot at the right end of the top bar, before the utility group, kept across renders', () => {
  const html = SH.renderShell(SHELL_ARGS);
  const slot = '<div id="capslot" class="kit-capsules tb-nodrag" role="group" aria-label="Running jobs" data-island="capsules" data-island-id="capslot" data-island-hash="capslot-1">'
    + '<span class="pp-vh kit-capsules__live" role="status" aria-live="polite"></span></div>';
  assert.equal(html.split('<div id="capslot"').length, 2, 'exactly one slot');
  assert.ok(html.includes(slot), 'a named group holding only its live node, an island with a constant hash');
  assert.equal(slot.split('aria-live').length, 2, 'one live node in the slot, and the slot itself is not live');
  const r = html.indexOf('<div class="cx cx-r">');
  assert.ok(r > 0 && r < html.indexOf(slot) && html.indexOf('id="searchcap"') < html.indexOf(slot) && html.indexOf(slot) < html.indexOf('id="utilcap"'));
  // The activity prop is still discarded (nothing drives the capsule yet).
  assert.equal(SH.renderShell({ ...SHELL_ARGS, activity: null }), html);
});

test('1.9 Plan D Task 15: a patch with no progress keeps the still kind icon, never a turning arc', async () => {
  const { slot } = await slotDoc();
  core.mountCapsules(slot);
  core.setCapsule('np', job({ kind: 'import', title: 'Importing', ring: null }));
  const ring = () => slot.querySelector('[data-capsule-id="np"] .kit-capsule__ring');
  assert.ok(ring().querySelector('.kit-capsule__still'));
  assert.equal(ring().querySelector('.kit-ring__svg'), null);
  core.setCapsule('np', job({ kind: 'import', title: 'Importing', ring: { value: 2, total: 5 } }));
  assert.ok(ring().querySelector('.kit-ring__svg'));
  assert.equal(ring().querySelector('.kit-capsule__still'), null);
  core.setCapsule('np', job({ kind: 'import', title: 'Importing', ring: null }));
  assert.ok(ring().querySelector('.kit-capsule__still'));
  assert.equal(ring().querySelector('.is-unknown'), null);
  core.clearCapsule('np');
});
