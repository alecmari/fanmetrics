'use strict';

// glass-pilot-controls.test.js — the stable-key / snapshot helpers of
// components/glass-pilot-controls.js through its __controlsTest seam, on the
// hand-rolled DOM in tests/helpers/glass-pilot-dom.js (the repo has no jsdom).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { FakeDocument, h, setGlobals } = require('./helpers/glass-pilot-dom');

const CONTROLS_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'glass-pilot-controls.js');

let doc;
let restoreGlobals;
let M;
let T;
let observers;

test.before(async () => {
  M = await import(CONTROLS_URL);
  T = M.__controlsTest;
});

test.beforeEach((t) => {
  doc = new FakeDocument();
  observers = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; this.connected = false; observers.push(this); }
    observe() { this.connected = true; }
    disconnect() { this.connected = false; }
  }
  restoreGlobals = setGlobals({
    document: doc,
    MutationObserver: FakeMO,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ transform: 'none', backgroundColor: 'rgb(0, 0, 0)' }),
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  T.reset();
});

test.afterEach((t) => {
  T.reset();
  t.mock.timers.reset();
  restoreGlobals();
});

const tog = (attrs) => h(doc, 'button', { class: 'sn-tog', ...attrs });

/* ── switchKey ───────────────────────────────────────────────────────────── */

test('switchKey is identical across the rebuilt contrast switch (key and label flip with state)', () => {
  const before = tog({ 'data-action': 'ap-contrast', 'data-key': 'more', 'aria-label': 'Increase contrast, off' });
  h(doc, 'div', { 'data-row': 'contrast' }, [before]);
  const after = tog({ 'data-action': 'ap-contrast', 'data-key': 'system', 'aria-label': 'Increase contrast, on' });
  h(doc, 'div', { 'data-row': 'contrast' }, [after]);
  assert.equal(T.switchKey(before), T.switchKey(after));
  assert.equal(T.switchKey(before), 'ap-contrast|contrast|Increase contrast');
});

test('switchKey ignores the on/off suffix case, and a missing suffix keeps the name', () => {
  const a = tog({ 'data-action': 'x', 'aria-label': 'Sounds, ON' });
  const b = tog({ 'data-action': 'x', 'aria-label': 'Sounds' });
  assert.equal(T.switchKey(a), T.switchKey(b));
});

test('switchKey distinguishes different actions, rows and names', () => {
  const mk = (action, row, label) => {
    const el = tog({ 'data-action': action, 'aria-label': label });
    h(doc, 'div', { 'data-row': row }, [el]);
    return T.switchKey(el);
  };
  const base = mk('a', 'r1', 'Sounds, off');
  assert.notEqual(base, mk('b', 'r1', 'Sounds, off'));
  assert.notEqual(base, mk('a', 'r2', 'Sounds, off'));
  assert.notEqual(base, mk('a', 'r1', 'Haptics, off'));
});

test('switchKey tolerates a switch with no row and no label', () => {
  const el = tog({});
  assert.equal(T.switchKey(el), '||');
});

/* ── segKey ──────────────────────────────────────────────────────────────── */

function seg(selected, extra = {}) {
  const mk = (key, on) => h(doc, 'button', { 'data-action': 'density', 'data-key': key, ...(on ? { class: 'sn-on', 'aria-pressed': 'true' } : {}) });
  const g = h(doc, 'div', { class: 'sn-seg', 'aria-label': 'Density', ...extra }, [mk('cozy', selected === 'cozy'), mk('compact', selected === 'compact')]);
  return g;
}

test('segKey is stable across a rebuilt .sn-seg with the selection moved', () => {
  const a = seg('cozy');
  const b = seg('compact');
  assert.equal(T.segKey(a), T.segKey(b));
  assert.equal(T.segKey(a), 'density|cozy|Density');
});

test('segKey differs for groups with a different label or action', () => {
  assert.notEqual(T.segKey(seg('cozy')), T.segKey(seg('cozy', { 'aria-label': 'Radius' })));
});

test('segKey on an empty group does not throw', () => {
  assert.equal(T.segKey(h(doc, 'div', { class: 'sn-seg' })), '||');
});

/* ── snapshot / pending / reset ──────────────────────────────────────────── */

test('snapshot of a segment button stores a seg snapshot with a group-relative box', () => {
  const g = seg('cozy');
  const [cozy, compact] = g.children;
  g.box = { left: 100, top: 50, width: 200, height: 36 };
  cozy.box = { left: 130, top: 54, width: 60, height: 28 };
  compact.box = { left: 190, top: 54, width: 60, height: 28 };
  doc.body.appendChild(g);

  assert.equal(T.pending(), null);
  T.snapshot(compact); // the press lands on the NOT-yet-selected button
  const p = T.pending();
  assert.ok(p);
  assert.equal(p.kind, 'seg');
  assert.equal(p.node, g);
  assert.equal(p.sel, cozy, 'the OLD selected segment');
  assert.equal(p.key, T.segKey(g));
  assert.deepEqual(p.rel, { left: 30, top: 4, width: 60, height: 28 });
  assert.ok(observers.some((o) => o.connected), 'arm() connects the short-lived observer');

  T.reset();
  assert.equal(T.pending(), null);
  assert.ok(observers.every((o) => !o.connected), 'reset() disconnects it');
});

test('the rel box is relative: moving the whole group does not change it', () => {
  const g = seg('cozy');
  g.box = { left: 400, top: 300, width: 200, height: 36 };
  g.children[0].box = { left: 430, top: 304, width: 60, height: 28 };
  doc.body.appendChild(g);
  T.snapshot(g.children[1]);
  assert.deepEqual(T.pending().rel, { left: 30, top: 4, width: 60, height: 28 });
});

test('snapshot is a no-op for a segment group with nothing selected', () => {
  const g = seg(null);
  doc.body.appendChild(g);
  T.snapshot(g.children[0]);
  assert.equal(T.pending(), null);
});

test('snapshot ignores a group inside [data-liquid] and non-controls', () => {
  const g = seg('cozy');
  doc.body.appendChild(h(doc, 'div', { 'data-liquid': '' }, [g]));
  T.snapshot(g.children[1]);
  assert.equal(T.pending(), null);
  T.snapshot(h(doc, 'p'));
  T.snapshot(null);
  T.snapshot({});
  assert.equal(T.pending(), null);
});

test('snapshot of a switch records its state, knob and colour', () => {
  const el = tog({ 'data-action': 'ap-contrast', 'aria-label': 'Increase contrast, on', class: 'sn-tog sn-on' });
  h(doc, 'div', { 'data-row': 'contrast' }, [el]);
  doc.body.appendChild(el.parentNode);
  T.snapshot(el);
  const p = T.pending();
  assert.equal(p.kind, 'switch');
  assert.equal(p.on, true);
  assert.equal(p.key, 'ap-contrast|contrast|Increase contrast');
  assert.equal(p.node, el);
  assert.equal(p.knob, 'none');
  assert.equal(p.bg, 'rgb(0, 0, 0)');
});

test('snapshot of a disclosure records its target and open state', () => {
  const d = h(doc, 'button', { 'data-action': 'disc', 'aria-controls': 'sec1', 'aria-expanded': 'false' });
  T.snapshot(d);
  assert.deepEqual({ kind: T.pending().kind, key: T.pending().key, open: T.pending().open }, { kind: 'disc', key: 'sec1', open: false });
});

test('the snapshot expires: the 1.2s watch timer disarms it', (t) => {
  const g = seg('cozy');
  doc.body.appendChild(g);
  T.snapshot(g.children[1]);
  assert.ok(T.pending());
  t.mock.timers.tick(1250);
  assert.equal(T.pending(), null);
});

test('settle with no snapshot is a no-op', () => {
  assert.doesNotThrow(() => T.settle());
  assert.equal(T.pending(), null);
});

test('start/stopPilotControls are idempotent and stop disarms a pending snapshot', () => {
  M.startPilotControls();
  M.startPilotControls();
  const g = seg('cozy');
  doc.body.appendChild(g);
  T.snapshot(g.children[1]);
  assert.ok(T.pending());
  M.stopPilotControls();
  M.stopPilotControls();
  assert.equal(T.pending(), null);
});

/* ── CONTROLS_CSS ────────────────────────────────────────────────────────── */

// Split on top-level commas only (":is(a, b)" keeps its inner comma).
function splitSelectors(sel) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of sel) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

test('CONTROLS_CSS scopes every rule to html[data-glass-pilot="on"] except the .lgp-pill helper', () => {
  const rules = M.CONTROLS_CSS.split('}').map((r) => r.trim()).filter(Boolean);
  assert.ok(rules.length >= 3);
  let sawPill = false;
  for (const rule of rules) {
    const sel = rule.slice(0, rule.indexOf('{')).trim();
    for (const part of splitSelectors(sel)) {
      if (part === '.lgp-pill') { sawPill = true; continue; }
      assert.ok(part.startsWith('html[data-glass-pilot="on"]'), 'unscoped selector: ' + part);
    }
  }
  assert.ok(sawPill, 'the .lgp-pill helper is present');
});
