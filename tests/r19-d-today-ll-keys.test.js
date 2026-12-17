'use strict';

// tests/r19-d-today-ll-keys.test.js — Today live-look fix wave, commit 3: the
// number menu opens from the keyboard (Shift+F10 and the Menu key, from the
// number's source trigger or anything focusable inside a [data-num] host),
// anchored to the number; Escape returns focus to where it was. The edit hint
// and the handle labels name the same key.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let NM; let KIT; let FL; let doc; let restore;
test.before(async () => {
  NM = await import(url('components', 'number-menu.js'));
  KIT = await import(url('components', 'kit', 'index.js'));
  FL = await import(url('core', 'focus-layers.js'));
});
test.beforeEach(() => { doc = new KitDocument(); restore = install(doc, {}); FL.__resetFocusLayersForTest(); });
test.afterEach(() => { NM.closeNumberMenu({ restoreFocus: false }); FL.__resetFocusLayersForTest(); restore(); });

const HOST = () => `<span${NM.numAttrs({ ref: 'today-streams:a:2026-11-09..2026-11-16', value: '2,118', label: 'Streams gained, Demo Band Two, Nov 9 → Nov 16', src: 'today-streams' })}>`
  + KIT.sourceTrigger({ id: 'today-streams', label: '2,118' }) + '</span>';
const key = (target, k, shift = false) => {
  const ev = { key: k, shiftKey: shift, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
  return ev;
};

for (const [name, k, shift] of [['Shift+F10', 'F10', true], ['the Menu key', 'ContextMenu', false]]) {
  test(name + ' on the source trigger opens the number menu for that number; Escape returns focus', async () => {
    const [host] = await mount(doc, HOST());
    const trig = host.querySelector('.kit-source-trigger');
    trig.focus();
    const ev = key(trig, k, shift);
    assert.equal(NM.numberMenuKeydown(ev), true);
    assert.equal(ev.defaultPrevented, true);
    assert.equal(NM.isNumberMenuOpen(), true);
    assert.equal(NM.numberMenuHost(), host, 'anchored to that number');
    assert.equal(doc.activeElement.textContent, 'Copy value');
    FL.handleLayerKeydown({ key: 'Escape', target: doc.activeElement, preventDefault() {}, stopImmediatePropagation() {} });
    assert.equal(NM.isNumberMenuOpen(), false);
    assert.equal(doc.activeElement, trig, 'focus is back where it was');
  });
}

test('a key that is not the menu key, or focus outside a number, opens nothing', async () => {
  const [wrap] = await mount(doc, '<div>' + HOST() + '<button type="button" class="other">Other</button></div>');
  const trig = wrap.querySelector('.kit-source-trigger');
  const other = wrap.querySelector('.other');
  for (const ev of [key(trig, 'F10', false), key(trig, 'Enter', false), key(other, 'F10', true), key(other, 'ContextMenu')]) {
    assert.equal(NM.numberMenuKeydown(ev), false);
    assert.equal(ev.defaultPrevented, false);
  }
  assert.equal(NM.isNumberMenuOpen(), false);
});

test('a number inside a row with its own menu opens the number’s menu only', async () => {
  const [row] = await mount(doc, '<li data-row data-context-action="row-menu" tabindex="0">' + HOST() + '</li>');
  const trig = row.querySelector('.kit-source-trigger');
  trig.focus();
  assert.equal(NM.numberMenuKeydown(key(trig, 'F10', true)), true);
  assert.equal(NM.numberMenuHost(), row.querySelector('[data-num]'));
  NM.closeNumberMenu({ restoreFocus: false });
  // Focus on the row itself (outside the number): the row's menu is not ours.
  assert.equal(NM.numberMenuKeydown(key(row, 'F10', true)), false);
});

test('the edit hint and the handle labels name the same key', async () => {
  const brief = await import(url('screens', 'today', 'brief-view.js'));
  const board = await import(url('screens', 'today', 'board.js'));
  await import(url('screens', 'today', 'widgets', 'index.js'));
  const hint = brief.editHintHTML(true);
  assert.match(hint, /<kbd>Enter<\/kbd> to pick up/);
  assert.doesNotMatch(hint, /Space/);
  const card = board.widgetHTML({ iid: 'desk-since#1', tpl: 'desk-since', size: '1x1', cfg: {} }, { c: 0, r: 0, w: 1, h: 1 }, { editing: true }, '');
  assert.match(card, /aria-label="Move [^"]*Press Enter to pick up/);
});
