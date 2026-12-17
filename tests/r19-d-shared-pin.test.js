'use strict';

// tests/r19-d-shared-pin.test.js — 1.9 Plan D, Group 0, Task 5: pin a number
// to Reports, by the number menu's item or by dragging the number onto the
// Reports row, with Undo. Report pins live in today.pins.v1 beside Today's
// pins (target: 'report') and never show among them.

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
    failWrites: false,
    get length() { return m.size; },
    key(i) { return Array.from(m.keys())[i] ?? null; },
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { if (this.failWrites) throw new Error('quota'); m.set(k, String(v)); },
    removeItem(k) { m.delete(k); },
    clear() { m.clear(); },
  };
}

function dt(types, data = {}) {
  const store = { ...data };
  return {
    types: types.slice(),
    dropEffect: 'none',
    effectAllowed: 'all',
    getData: (t) => (t in store ? store[t] : ''),
    setData(t, v) { store[t] = String(v); if (!this.types.includes(t)) this.types.push(t); },
  };
}

let P;
let PR;
let U;
let EV;
let NM;
let doc;
let restore;
let toasts;
let ls;
const ACT = (name) => EV.getRegisteredAction(name);

test.before(async () => {
  P = await import(url('adapters', 'pins-adapter.js'));
  PR = await import(url('core', 'pin-report.js'));
  U = await import(url('core', 'undo-stack.js'));
  EV = await import(url('core', 'events.js'));
  NM = await import(url('components', 'number-menu.js'));
});
test.beforeEach(() => {
  doc = new KitDocument();
  toasts = [];
  ls = memoryStorage();
  restore = install(doc, { localStorage: ls, __SA_TOAST_SPY__: (t) => toasts.push(t) });
  U.clearUndo();
});
test.afterEach(() => { U.clearUndo(); restore(); });

const CTX = { activeArtistId: 'acc-mel', route: 'explore', exploreSeg: 'audience' };
const ITEM = '<button data-action="pin-to-report" data-num="stat:spotify:listeners" data-num-value="12,408" data-num-label="Monthly listeners" data-num-asof="2026-11-09">Pin to report</button>';

test('a report pin is stored beside Today pins and kept apart from them', () => {
  P.addPin({ accountId: 'acc-mel', kind: 'release', ref: 'r1', label: 'Molten' });
  P.addReportPin({ accountId: 'acc-mel', kind: 'number', ref: 'stat:spotify:listeners', label: 'Monthly listeners', valueText: '12,408', asOf: '2026-11-09' });
  assert.deepEqual(P.pinsForArtist('acc-mel').map((p) => p.ref), ['r1']);
  assert.deepEqual(P.reportPinsFor('acc-mel').map((p) => [p.target, p.kind, p.valueText, p.asOf]), [['report', 'number', '12,408', '2026-11-09']]);
  const raw = JSON.parse(ls.getItem(P.PINS_KEY));
  assert.equal(raw.pins.length, 2, 'one record, both pins');
  assert.ok(P.BOARD_KEY_RE.test(P.PINS_KEY), 'report pins travel in the workspace export with the key');
});
test('addReportPin: clips, keeps only a day for asOf, refuses a non-pin, and a repeat is not created', () => {
  const long = 'x'.repeat(200);
  const r = P.addReportPin({ accountId: 'acc-mel', kind: 'number', ref: 'stat:a', label: long, valueText: '9'.repeat(60), asOf: 'yesterday', route: 'explore', section: 'audience' }, { now: '2026-11-16T10:00:00.000Z' });
  assert.equal(r.created, true);
  assert.equal(r.pin.label.length, 140); assert.equal(r.pin.valueText.length, 40); assert.equal(r.pin.asOf, null);
  assert.equal(r.pin.pinnedAt, '2026-11-16T10:00:00.000Z'); assert.equal(r.pin.section, 'audience');
  const again = P.addReportPin({ accountId: 'acc-mel', kind: 'number', ref: 'stat:a', label: 'A' });
  assert.equal(again.created, false); assert.equal(again.pin.id, r.pin.id);
  assert.equal(P.addReportPin({ accountId: 'acc-mel', kind: 'figure', ref: 'stat:a' }), null, 'an unknown kind');
  assert.equal(P.addReportPin({ accountId: '', kind: 'number', ref: 'stat:a' }), null, 'no artist');
  assert.equal(P.addReportPin({ accountId: 'acc-mel', kind: 'number', ref: '' }), null, 'no ref');
  assert.equal(P.addPin({ accountId: 'acc-mel', kind: 'number', ref: 'stat:a', label: 'A' }), null, 'a Today pin keeps its three kinds');
  assert.deepEqual(P.reportPinsFor('acc-mel').map((p) => p.ref), ['stat:a']);
});
test('reportPinsFor is newest first and per artist', () => {
  P.addReportPin({ accountId: 'acc-mel', kind: 'number', ref: 'a', label: 'A' }, { now: '2026-11-01T00:00:00.000Z' });
  P.addReportPin({ accountId: 'acc-mel', kind: 'what-else', ref: 'b', label: 'B' }, { now: '2026-11-03T00:00:00.000Z' });
  P.addReportPin({ accountId: 'acc-kit', kind: 'number', ref: 'c', label: 'C' }, { now: '2026-11-02T00:00:00.000Z' });
  assert.deepEqual(P.reportPinsFor('acc-mel').map((p) => p.ref), ['b', 'a']);
  assert.deepEqual(P.reportPinsFor(null), []);
});
test('pinPayloadFrom reads the number and the screen; null without an artist or a value', async () => {
  const [btn] = await mount(doc, ITEM);
  assert.deepEqual(PR.pinPayloadFrom(btn, CTX), {
    accountId: 'acc-mel', kind: 'number', ref: 'stat:spotify:listeners', label: 'Monthly listeners',
    valueText: '12,408', asOf: '2026-11-09', route: 'explore', section: 'audience',
  });
  assert.equal(PR.pinPayloadFrom(btn, { ...CTX, activeArtistId: null }), null);
  const [bare] = await mount(doc, '<button data-num="stat:x">x</button>');
  assert.equal(PR.pinPayloadFrom(bare, CTX), null);
});
test('pin-to-report pins the number, with Undo', async () => {
  const [btn] = await mount(doc, ITEM);
  ACT('pin-to-report')(btn, CTX, 'click');
  assert.equal(P.reportPinsFor('acc-mel').length, 1);
  assert.equal(toasts.at(-1).text, 'Pinned to Reports: Monthly listeners.');
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'Pinned to Reports.', reason: null });
  assert.equal(P.reportPinsFor('acc-mel').length, 0);
});
test('pinning twice says so and adds no undo entry', async () => {
  const [btn] = await mount(doc, ITEM);
  ACT('pin-to-report')(btn, CTX, 'click'); U.clearUndo();
  ACT('pin-to-report')(btn, CTX, 'click');
  assert.deepEqual(toasts.at(-1), { kind: 'info', text: 'Already pinned to Reports.' }); assert.equal(U.canUndo(), false);
});
test('a failed write says nothing changed', async () => {
  const [btn] = await mount(doc, ITEM);
  ls.failWrites = true;
  assert.equal(ACT('pin-to-report')(btn, CTX, 'click'), null);
  assert.deepEqual(toasts.at(-1), { kind: 'error', text: 'Could not pin this. Nothing changed.' });
  assert.equal(U.canUndo(), false);
});
test('m2: with no artist active, Pin to report says to choose one; a number with no value keeps the old words', async () => {
  const [btn] = await mount(doc, ITEM);
  assert.equal(ACT('pin-to-report')(btn, { ...CTX, activeArtistId: null }, 'click'), null);
  assert.deepEqual(toasts.at(-1), { kind: 'info', text: 'Choose an artist to pin this.' });
  const [bare] = await mount(doc, '<button data-action="pin-to-report" data-num="stat:x">x</button>');
  ACT('pin-to-report')(bare, CTX, 'click');
  assert.deepEqual(toasts.at(-1), { kind: 'error', text: 'Could not pin this. Nothing changed.' });
  assert.equal(PR.pinToReport(null), null);
  assert.deepEqual(toasts.at(-1), { kind: 'error', text: 'Could not pin this. Nothing changed.' });
  assert.equal(P.reportPinsFor('acc-mel').length, 0);
});
test('m3: the 200-pin limit counts Today pins and report pins apart', () => {
  const at = (i) => new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString();
  for (let i = 0; i < 200; i += 1) P.addPin({ accountId: 'acc-mel', kind: 'post', ref: `p${i}`, label: 'P' }, { now: at(i) });
  P.addReportPin({ accountId: 'acc-mel', kind: 'number', ref: 'r0', label: 'R' }, { now: at(500) });
  assert.equal(P.pinsForArtist('acc-mel').length, 200); assert.equal(P.reportPinsFor('acc-mel').length, 1);
  for (let i = 1; i <= 200; i += 1) P.addReportPin({ accountId: 'acc-mel', kind: 'number', ref: `r${i}`, label: 'R' }, { now: at(500 + i) });
  const report = P.reportPinsFor('acc-mel');
  assert.equal(report.length, 200, 'the newest 200 report pins');
  assert.equal(report.some((p) => p.ref === 'r0'), false, 'the oldest report pin went');
  assert.equal(report[0].ref, 'r200');
  assert.equal(P.pinsForArtist('acc-mel').length, 200, 'every Today pin stays');
  assert.equal(JSON.parse(ls.getItem(P.PINS_KEY)).v, 1, 'the stored shape is unchanged');
});
test('the number menu’s Pin to report item pins the host’s number and closes the menu', async () => {
  const [host] = await mount(doc, `<span${NM.numAttrs({ ref: 'stat:b', value: '7', label: 'Posts', asOf: '2026-11-09' })}>7</span>`);
  NM.openNumberMenu(host, { x: 10, y: 10 });
  const item = doc.getElementById('num-menu-root').querySelector('[data-action="pin-to-report"]');
  ACT('pin-to-report')(item, CTX, 'click');
  assert.equal(NM.isNumberMenuOpen(), false);
  assert.deepEqual(P.reportPinsFor('acc-mel').map((p) => [p.ref, p.valueText, p.label, p.asOf]), [['stat:b', '7', 'Posts', '2026-11-09']]);
});
test('review focus 3: a pin drag is caught before the file drop; files pass untouched', async () => {
  PR.installPinDrag(doc, { ctx: () => CTX });
  let fileDropSaw = 0;
  doc.addEventListener('dragover', () => { fileDropSaw += 1; }); // the file drop listens in the bubble phase
  doc.addEventListener('drop', () => { fileDropSaw += 1; });
  const [row] = await mount(doc, '<button data-nav-id="reports">Reports</button><div id="elsewhere"></div>');
  const over = doc.fire('dragover', { target: row, dataTransfer: dt([PR.PIN_MIME]) });
  assert.equal(over.defaultPrevented, true); assert.equal(over._stop, true); assert.equal(over.dataTransfer.dropEffect, 'copy');
  assert.equal(row.classList.contains('is-pin-target'), true);
  const away = doc.fire('dragover', { target: doc.getElementById('elsewhere'), dataTransfer: dt([PR.PIN_MIME]) });
  assert.equal(away.dataTransfer.dropEffect, 'none');
  assert.equal(row.classList.contains('is-pin-target'), false);
  assert.equal(fileDropSaw, 0, 'the file drop never saw a pin drag');
  const files = doc.fire('dragover', { target: row, dataTransfer: dt(['Files']) });
  assert.equal(files._stop, false); assert.equal(files.defaultPrevented, false);
  assert.equal(fileDropSaw, 1, 'a file drag reaches the file drop');
  doc.fire('drop', { target: doc.getElementById('elsewhere'), dataTransfer: dt([PR.PIN_MIME], { [PR.PIN_MIME]: JSON.stringify({ kind: 'number', ref: 'stat:a', label: 'Posts', valueText: '7' }) }) });
  assert.equal(P.reportPinsFor('acc-mel').length, 0, 'a drop anywhere but the Reports row pins nothing');
  doc.fire('drop', { target: row, dataTransfer: dt([PR.PIN_MIME], { [PR.PIN_MIME]: JSON.stringify({ kind: 'number', ref: 'stat:a', label: 'Posts', valueText: '7' }) }) });
  assert.equal(P.reportPinsFor('acc-mel').length, 1);
  assert.equal(fileDropSaw, 1);
  assert.equal(PR.installPinDrag(doc, { ctx: () => CTX }), false, 'once per document');
});
test('dragstart on a number carries the pin and the value as text', async () => {
  PR.installPinDrag(doc, { ctx: () => CTX });
  const [host] = await mount(doc, `<span${NM.numAttrs({ ref: 'stat:b', value: '7', label: 'Posts' })}><b>7</b></span>`);
  const data = dt([]);
  doc.fire('dragstart', { target: host.querySelector('b'), dataTransfer: data });
  assert.equal(data.getData('text/plain'), '7');
  assert.deepEqual(JSON.parse(data.getData(PR.PIN_MIME)), { kind: 'number', ref: 'stat:b', label: 'Posts', valueText: '7', asOf: null, route: 'explore', section: 'audience' });
  const other = dt([]);
  const [plain] = await mount(doc, '<a href="#x" draggable="true">x</a>');
  doc.fire('dragstart', { target: plain, dataTransfer: other });
  assert.deepEqual(other.types, [], 'a drag that is not a number carries nothing of ours');
});
test('a stored report pin survives a read and a write of Today pins', () => {
  P.addReportPin({ accountId: 'acc-mel', kind: 'number', ref: 'stat:a', label: 'Posts', valueText: '7' });
  const t = P.addPin({ accountId: 'acc-mel', kind: 'post', ref: 'p1', label: 'A post' });
  assert.equal(P.removePin(t.pin.id), true);
  assert.deepEqual(P.pinsForArtist('acc-mel'), []);
  assert.deepEqual(P.reportPinsFor('acc-mel').map((p) => p.ref), ['stat:a']);
  P.addReportPin({ accountId: 'acc-mel', kind: 'release', ref: 'r9', label: 'Molten' });
  const same = P.addPin({ accountId: 'acc-mel', kind: 'release', ref: 'r9', label: 'Molten' });
  assert.equal(same.created, true, 'a Today pin is never mistaken for a report pin with the same ref');
});
test('app.js installs the pin drag once; the row ring is the focus ring', () => {
  assert.match(read('renderer/social/app.js'), /\n\s*installPinDrag\(\);/);
  assert.match(read('renderer/social/styles/13-shared-pin-drop.css'), /\[data-nav-id="reports"\]\.is-pin-target\s*\{[^}]*outline: var\(--focus-w\) solid var\(--interact\)/);
});

// ── SHARED-F I4: a number carries its artist ─────────────────────────────────

test('SHARED-F I4: a row drawn for artist B and pinned while A is chosen is filed under B', async () => {
  const [host] = await mount(doc, `<span${NM.numAttrs({ ref: 'cx:current:acc-delia', value: '3', label: 'Connections', accountId: 'acc-delia' })}>3</span>`);
  assert.equal(host.getAttribute('data-num-account'), 'acc-delia');
  assert.equal(PR.pinPayloadFrom(host, CTX).accountId, 'acc-delia', 'the element’s artist first');
  assert.equal(PR.pinPayloadFrom(host, { ...CTX, activeArtistId: null }).accountId, 'acc-delia', 'under All artists too');
  NM.openNumberMenu(host, { x: 10, y: 10 });
  const item = doc.getElementById('num-menu-root').querySelector('[data-action="pin-to-report"]');
  assert.equal(item.getAttribute('data-num-account'), 'acc-delia', 'the menu item carries the artist');
  ACT('pin-to-report')(item, CTX, 'click');
  assert.equal(P.reportPinsFor('acc-delia').length, 1);
  assert.equal(P.reportPinsFor('acc-mel').length, 0);
});

test('SHARED-F I4: a drag carries the number’s artist; a drop with no artist says to choose one', async () => {
  PR.installPinDrag(doc, { ctx: () => CTX });
  const [host] = await mount(doc, `<span${NM.numAttrs({ ref: 'cx:current:acc-delia', value: '3', label: 'Connections', accountId: 'acc-delia' })}>3</span><button data-nav-id="reports">Reports</button>`);
  const data = dt([]);
  doc.fire('dragstart', { target: host, dataTransfer: data });
  assert.equal(JSON.parse(data.getData(PR.PIN_MIME)).accountId, 'acc-delia');
  const row = doc.querySelector('[data-nav-id="reports"]');
  doc.fire('drop', { target: row, dataTransfer: data });
  assert.equal(P.reportPinsFor('acc-delia').length, 1, 'filed under the number’s artist');
  assert.equal(P.reportPinsFor('acc-mel').length, 0);
});

test('SHARED-F I4: a drop on Reports with no artist at all says “Choose an artist to pin this.”', async () => {
  PR.installPinDrag(doc, { ctx: () => ({ ...CTX, activeArtistId: null }) });
  const [row] = await mount(doc, '<button data-nav-id="reports">Reports</button>');
  doc.fire('drop', { target: row, dataTransfer: dt([PR.PIN_MIME], { [PR.PIN_MIME]: JSON.stringify({ kind: 'number', ref: 'stat:a', label: 'Posts', valueText: '7' }) }) });
  assert.deepEqual(toasts.at(-1), { kind: 'info', text: 'Choose an artist to pin this.' });
  assert.equal(P.reportPinsFor('acc-mel').length, 0);
});
