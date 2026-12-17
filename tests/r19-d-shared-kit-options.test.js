'use strict';

// tests/r19-d-shared-kit-options.test.js — 1.9 Plan D, Group 0, Task 15
// (amended): the kit options the screens asked for. combobox and textField
// take dataAttrs and labelHidden; textField takes a type and a maxlength and
// never writes a password autofill hint by default; button takes ariaLabel;
// a live capsule with no ring draws its still kind icon, never a turning arc.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let KIT;
let MENU;
let FIELD;
let CAPS;
test.before(async () => {
  KIT = await import(url('components', 'kit', 'index.js'));
  MENU = await import(url('components', 'kit', 'menu.js'));
  FIELD = await import(url('components', 'kit', 'field.js'));
  CAPS = await import(url('components', 'kit', 'capsule.js'));
});

const OPTS = [{ value: 'plays', label: 'Plays' }, { value: 'skip', label: 'Skip this column' }];

// ── Task 15 ─────────────────────────────────────────────────────────────────
test('combobox: dataAttrs ride on the carrier select; data-action cannot be passed in', () => {
  const html = KIT.combobox({ id: 'col-3', label: 'Column 3', action: 'imp-map', options: OPTS, dataAttrs: { row: '3', col: 'plays' } });
  assert.match(html, /<select class="sa-select-hidden" data-action="imp-map"[^>]* data-row="3" data-col="plays"/);
  assert.throws(() => KIT.combobox({ id: 'x', label: 'X', options: OPTS, dataAttrs: { action: 'y' } }), /action/);
});

test('combobox and textField: labelHidden keeps the label for assistive tech only', () => {
  assert.match(KIT.combobox({ id: 'c', label: 'Account', options: OPTS, labelHidden: true }), /<label class="kit-combo__label sr-only" id="c-label" for="c">Account<\/label>/);
  assert.match(KIT.textField({ id: 't', label: 'Email', labelHidden: true }), /<label class="kit-field__label sr-only" for="t">Email<\/label>/);
  // Without it, the label is unchanged.
  assert.match(KIT.combobox({ id: 'c', label: 'Account', options: OPTS }), /<label class="kit-combo__label" id="c-label" for="c">/);
  assert.match(KIT.textField({ id: 't', label: 'Email' }), /<label class="kit-field__label" for="t">/);
});

test('textField: type, maxlength and dataAttrs', () => {
  assert.match(KIT.textField({ id: 'd', label: 'Day', type: 'date' }), /type="date"/);
  assert.match(KIT.textField({ id: 'h', label: 'Hour', type: 'time' }), /type="time"/);
  assert.match(KIT.textField({ id: 'x', label: 'X' }), /type="text"/);
  assert.match(KIT.textField({ id: 'n', label: 'Name', maxlength: 80, dataAttrs: { field: 'name' } }), /maxlength="80"[^>]*data-field="name"|data-field="name"[^>]*maxlength="80"/);
  assert.doesNotMatch(KIT.textField({ id: 'n', label: 'Name', maxlength: 0 }), /maxlength/);
  assert.doesNotMatch(KIT.textField({ id: 'n', label: 'Name', maxlength: 2.5 }), /maxlength/);
  assert.doesNotMatch(KIT.textField({ id: 'n', label: 'Name', maxlength: '80' }), /maxlength/);
  assert.throws(() => KIT.textField({ id: 'x', label: 'X', type: 'number' }), /type must be one of/);
  assert.throws(() => KIT.textField({ id: 'x', label: 'X', dataAttrs: { action: 'y' } }), /data-action/);
  assert.match(KIT.textField({ id: 'x', label: 'X', dataAttrs: { v: '"><x' } }), /data-v="&quot;&gt;&lt;x"/);
});

// Task 15, amended: a key field must never be offered this Mac's saved passwords.
test('textField writes no autofill hint by default, for every type', () => {
  for (const type of ['text', 'email', 'password', 'date', 'time']) {
    const html = KIT.textField({ id: `f-${type}`, label: 'X', type });
    assert.match(html, /autocomplete="off"/, type);
    assert.doesNotMatch(html, /autocomplete="(current-password|new-password|username|one-time-code|email)"/, type);
  }
  assert.match(KIT.textField({ id: 'e', label: 'Email', type: 'email' }), /type="email"[^>]*spellcheck="false"|spellcheck="false"[^>]*type="email"/);
  assert.match(KIT.textField({ id: 'p', label: 'Key', type: 'password' }), /type="password"/);
});

test('button: ariaLabel names the button and keeps the visible word', () => {
  const html = KIT.button({ label: 'Delete', ariaLabel: 'Delete the old pre-migration backups', action: 'x' });
  assert.match(html, /aria-label="Delete the old pre-migration backups"/); assert.match(html, />Delete</);
  assert.doesNotMatch(KIT.button({ label: 'Delete', action: 'x' }), /aria-label/);
  assert.match(KIT.button({ label: 'Go', ariaLabel: '"><x', action: 'x' }), /aria-label="&quot;&gt;&lt;x"/);
});

test('liveCapsule with ring null draws no turning arc', () => {
  const html = KIT.liveCapsule({ id: 'import:hist', kind: 'import', title: 'Importing', ring: null });
  assert.doesNotMatch(html, /is-unknown|kit-ring__arc/);
  assert.match(html, /kit-capsule__ring[^>]*>[\s\S]*<svg/); // the still kind icon
  assert.match(html, /aria-label="Importing, working"/);
  assert.match(KIT.liveCapsule({ id: 'c', kind: 'capture', title: 'Capturing', ring: { value: 12, total: 19 } }), /kit-ring__arc/);
  // A value with an unknown total keeps today's drawing.
  assert.match(KIT.liveCapsule({ id: 'c', kind: 'capture', title: 'Capturing', ring: { value: 12 } }), /kit-ring__arc/);
});

test('the new states are on the kit page', () => {
  for (const [mod, st] of [[MENU, 'label-hidden'], [FIELD, 'field-label-hidden'], [FIELD, 'field-password'], [FIELD, 'field-date'], [CAPS, 'no-ring']]) {
    assert.ok(mod.STATES.includes(st), st); assert.ok(mod.SPECIMENS.some((s) => s.state === st), st);
  }
});

// ── Task 15a: row triggers, starter suggestions, a pressed button ────────────
const { KitDocument, mount, install } = require('./helpers/kit-dom');

class FakeMO {
  constructor(cb) { this.cb = cb; }
  observe() {}
  disconnect() {}
}

// One fake document per test, with the popover engine and the filter-field
// key engine bound to it (helpers/kit-dom.js).
async function withDoc(fn) {
  const doc = new KitDocument();
  const restore = install(doc, { MutationObserver: FakeMO, getComputedStyle: () => ({ animationDuration: '0s', getPropertyValue: () => '' }) });
  const FL = await import(url('core', 'focus-layers.js'));
  const POP = await import(url('components', 'popover.js'));
  const FFK = await import(url('components', 'filter-field-keys.js'));
  FL.__resetFocusLayersForTest();
  POP.__resetPopoverForTest();
  FFK.__resetFilterFieldKeysForTest();
  try {
    await fn({ doc, FL, POP, FFK });
  } finally {
    FFK.__resetFilterFieldKeysForTest();
    POP.__resetPopoverForTest();
    FL.__resetFocusLayersForTest();
    restore();
  }
}

test('a source trigger inside a row is reached by I on the row, not by Tab', async () => {
  await withDoc(async ({ doc, FL, POP }) => {
    const trig = KIT.sourceTrigger({ id: 'src-p1', label: '1,204', inRow: true });
    assert.match(trig, /tabindex="-1"[^>]*data-row-trigger|data-row-trigger[^>]*tabindex="-1"/);
    assert.match(KIT.sourceTrigger({ id: 'src-p1', label: '1,204' }), /tabindex="0"/);
    assert.doesNotMatch(KIT.sourceTrigger({ id: 'src-p1', label: '1,204' }), /data-row-trigger/);
    POP.initPopover();
    POP.setPopoverContext({ sourceCards: { 'src-p1': { glyph: 'exact', source: 'Spotify for Artists' } } });
    const [list] = await mount(doc, `<div data-list-keys><div data-row tabindex="0">Post ${trig}</div></div>`);
    const row = list.querySelector('[data-row]'); row.focus();
    const e = doc.fire('keydown', { target: row, key: 'i' });
    assert.equal(e.defaultPrevented, true, 'the I key is the row trigger\'s, not the Lens shortcut');
    assert.equal(POP.popoverAnchor(), list.querySelector('[data-row-trigger]'));
    FL.handleLayerKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    assert.equal(POP.isPopoverOpen(), false);
    assert.equal(doc.activeElement, row, 'focus goes back to the row, not the trigger');
  });
});

test('SHARED-F M2: a row trigger opened by the pointer returns focus to its row, never to the untabbable trigger', async () => {
  await withDoc(async ({ doc, FL, POP }) => {
    POP.initPopover();
    POP.setPopoverContext({ sourceCards: { 'src-p3': { glyph: 'exact', source: 'Spotify for Artists' } } });
    const trig = KIT.sourceTrigger({ id: 'src-p3', label: '1,204', inRow: true });
    const [list] = await mount(doc, `<div data-list-keys><div data-row tabindex="0">Post ${trig}</div></div>`);
    const row = list.querySelector('[data-row]');
    const t = list.querySelector('[data-row-trigger]');
    t.focus(); // a click lands focus on the trigger
    POP.togglePopover(t);
    assert.equal(POP.isPopoverOpen(), true);
    FL.handleLayerKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    assert.equal(doc.activeElement, row, 'focus goes to the row (decision 66)');
  });
});

test('Enter and Space on a row are untouched; I on a row with no trigger passes', async () => {
  await withDoc(async ({ doc, POP }) => {
    POP.initPopover();
    POP.setPopoverContext({ sourceCards: { 'src-p2': { glyph: 'exact', source: 'Spotify for Artists' } } });
    const trig = KIT.sourceTrigger({ id: 'src-p2', label: '88', inRow: true });
    const [list] = await mount(doc, `<div><div data-row tabindex="0" id="r1">Post ${trig}</div><div data-row tabindex="0" id="r2">Plain</div></div>`);
    const row = list.querySelector('#r1'); row.focus();
    for (const key of ['Enter', ' ']) {
      const e = doc.fire('keydown', { target: row, key });
      assert.equal(e.defaultPrevented, false, key);
      assert.equal(POP.isPopoverOpen(), false, key);
    }
    const plain = list.querySelector('#r2'); plain.focus();
    assert.equal(doc.fire('keydown', { target: plain, key: 'i' }).defaultPrevented, false);
    assert.equal(doc.fire('keydown', { target: row, key: 'i', metaKey: true }).defaultPrevented, false, 'Cmd+I is not I');
  });
});

test('starter suggestions show only while the empty field has focus', async () => {
  await withDoc(async ({ doc, FFK }) => {
    const html = KIT.filterField({ id: 'cf', actionPrefix: 'content-filter', draft: '', starters: [{ key: 'platform', label: 'platform:' }] });
    assert.match(html, /role="listbox"[^>]*hidden|hidden[^>]*role="listbox"/);
    assert.match(html, /data-starters/);
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /aria-controls/);
    FFK.initFilterFieldKeys();
    const [root] = await mount(doc, html); const input = root.querySelector('input');
    const listbox = () => root.querySelector('[role="listbox"]');
    input.focus(); doc.fire('focusin', { target: input });
    assert.equal(listbox().hidden, false); assert.equal(input.getAttribute('aria-expanded'), 'true');
    assert.equal(input.getAttribute('aria-controls'), 'cf-list');
    input.value = 'p'; doc.fire('input', { target: input });
    assert.equal(listbox().hidden, true);
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    // Empty again with focus: back. Escape hides it; focusout hides it.
    input.value = ''; doc.fire('input', { target: input });
    assert.equal(listbox().hidden, false);
    doc.key('Escape');
    assert.equal(listbox().hidden, true, 'Escape hides it');
    doc.fire('input', { target: input });
    assert.equal(listbox().hidden, false);
    input.blur(); doc.fire('focusout', { target: input });
    assert.equal(listbox().hidden, true, 'focusout hides it');
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.doesNotMatch(KIT.filterField({ id: 'cf', actionPrefix: 'content-filter', draft: '' }), /role="listbox"/);
  });
});

test('suggestions win over starters; a draft draws no starters', () => {
  const S = [{ key: 'platform', label: 'platform:' }];
  const withSugg = KIT.filterField({ id: 'cf', actionPrefix: 'content-filter', draft: '', suggestions: [{ key: 'since', label: 'since:' }], starters: S });
  assert.doesNotMatch(withSugg, /data-starters|platform:/);
  assert.match(withSugg, /aria-expanded="true"/);
  assert.doesNotMatch(KIT.filterField({ id: 'cf', actionPrefix: 'content-filter', draft: 'x', starters: S }), /role="listbox"/);
});

test('a pressed toggle says so to assistive tech', () => {
  assert.match(KIT.button({ label: 'Pinned to Today', action: 'release-pin-today', pressed: true }), /aria-pressed="true"/);
  assert.match(KIT.button({ label: 'Pin to Today', action: 'release-pin-today', pressed: false }), /aria-pressed="false"/);
  assert.doesNotMatch(KIT.button({ label: 'Save', action: 'x' }), /aria-pressed/);
  assert.doesNotMatch(KIT.button({ label: 'Save', action: 'x', pressed: null }), /aria-pressed/);
});

test('the in-row trigger is on the kit page', async () => {
  const SRC_CARD = await import(url('components', 'kit', 'source-card.js'));
  assert.ok(SRC_CARD.STATES.includes('in-row')); assert.ok(SRC_CARD.SPECIMENS.some((s) => s.state === 'in-row'));
});
