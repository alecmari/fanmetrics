'use strict';

// tests/r19-kit-seg-carry.test.js — the K2 pill's slide across a rebuild
// (1.9 Plan B, Task 8a, ruling R47; components/kit-seg-carry.js).
//
// Screens rebuild a segmented control from an HTML string when the choice
// changes, so the new pill is born in place and its CSS transition never runs.
// The carrier remembers the pressed control and its old index, and when the
// rebuilt control appears with a different --seg-i, plays its pill from the
// old index to the new one over the computed --dur on the computed
// --ease-standard. Nothing runs while idle; no slide when motion is off.
// Tested on a small fake DOM: the pure parts first, then a whole press.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FILE = path.join(__dirname, '..', 'renderer', 'social', 'components', 'kit-seg-carry.js');
const load = () => import(`${pathToFileURL(FILE).href}?bust=${Math.random()}`);

// ── a fake DOM, just the surface the carrier touches ────────────────────────
function makePill() {
  return { calls: [], animate(frames, opts) { this.calls.push({ frames, opts }); return { cancel() {} }; } };
}
function makeGroup({ action = 'range-set', index = 0, id = '', pill = true, disabled = false, tabAttrs = {} } = {}) {
  const props = { '--seg-i': String(index), '--seg-n': '4' };
  const group = {
    id,
    isConnected: true,
    style: { getPropertyValue: (n) => (n in props ? ` ${props[n]}` : ''), _props: props },
    pill: pill ? makePill() : null,
    tab: null,
    querySelector(sel) {
      if (sel === '.kit-seg-pill') return this.pill;
      if (sel === '[role="tab"][data-action]') return disabled ? null : this.tab;
      throw new Error(`fake: unsupported selector ${sel}`);
    },
  };
  group.tab = {
    disabled: Boolean(tabAttrs.disabled),
    getAttribute: (n) => (n === 'data-action' ? action : (n in tabAttrs ? String(tabAttrs[n]) : null)),
    closest(sel) {
      if (sel === '.kit-seg[role="tablist"]') return group;
      if (sel === '[role="tab"]') return this;
      return null;
    },
  };
  return group;
}

function makeEnv({ motion = 'standard', reduce = false } = {}) {
  const listeners = {};
  const observers = [];
  let groups = [];
  let toggles = [];
  const timers = [];
  const doc = {
    groups,
    documentElement: { getAttribute: (n) => (n === 'data-motion' ? motion : null) },
    body: {},
    activeElement: null,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    querySelectorAll(sel) {
      if (sel === 'button.kit-toggle[role="switch"]') return toggles.filter((t) => t.isConnected);
      if (sel !== '.kit-seg[role="tablist"]') throw new Error(`fake: unsupported selector ${sel}`);
      return groups.filter((g) => g.isConnected);
    },
  };
  class FakeObserver {
    constructor(cb) { this.cb = cb; this.connected = false; observers.push(this); }
    observe() { this.connected = true; }
    disconnect() { this.connected = false; }
  }
  const env = {
    doc,
    listeners,
    observers,
    timers,
    setGroups(list) { groups = list; },
    setToggles(list) { toggles = list; },
    fire(type, ev) { for (const fn of listeners[type] || []) fn(ev); },
    flush() { for (const o of observers) if (o.connected) o.cb([]); },
    install() {
      const prev = {
        document: globalThis.document, MutationObserver: globalThis.MutationObserver,
        getComputedStyle: globalThis.getComputedStyle, matchMedia: globalThis.matchMedia,
        setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
      };
      globalThis.document = doc;
      globalThis.MutationObserver = FakeObserver;
      globalThis.getComputedStyle = (el) => ({
        backgroundColor: el && el._bg ? el._bg : '',
        getPropertyValue: (n) => ({
          '--dur': ' 0.18s', '--dur-fast': ' 0.12s', '--dur-slow': ' 0.28s',
          '--ease-standard': ' cubic-bezier(0.2, 0.8, 0.2, 1)', '--spring-press': ' linear(0, 1.005 84.8%, 1)',
        }[n] || ''),
      });
      globalThis.matchMedia = (q) => ({ matches: reduce && /reduce/.test(q) });
      globalThis.setTimeout = (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; };
      globalThis.clearTimeout = (t) => { if (t) t.live = false; };
      return () => Object.assign(globalThis, prev);
    },
  };
  return env;
}

// ── the pure parts ──────────────────────────────────────────────────────────
test('segIndexOf reads --seg-i, and -1 when there is none', async () => {
  const { segIndexOf } = await load();
  assert.equal(segIndexOf(makeGroup({ index: 2 })), 2);
  const none = makeGroup();
  none.style._props['--seg-i'] = '-1';
  assert.equal(segIndexOf(none), -1);
  delete none.style._props['--seg-i'];
  assert.equal(segIndexOf(none), -1);
  assert.equal(segIndexOf(null), -1);
});

test('segKey: the id when there is one, else the action and its place among same-action controls', async () => {
  const { segKey } = await load();
  const a = makeGroup({ action: 'zoom' });
  const b = makeGroup({ action: 'zoom' });
  const c = makeGroup({ action: 'mode' });
  const doc = { querySelectorAll: () => [c, a, b] };
  assert.equal(segKey(a, doc), 'zoom|0');
  assert.equal(segKey(b, doc), 'zoom|1');
  assert.equal(segKey(c, doc), 'mode|0');
  assert.equal(segKey(makeGroup({ id: 'week-seg' }), doc), '#week-seg');
  assert.equal(segKey(makeGroup({ disabled: true }), doc), null, 'a disabled control has no action and is not carried');
});

test('shouldSlide: only a new element, both indexes real, and a change', async () => {
  const { shouldSlide } = await load();
  const oldNode = {};
  const newNode = {};
  assert.equal(shouldSlide({ oldNode, newNode, from: 0, to: 2 }), true);
  assert.equal(shouldSlide({ oldNode, newNode: oldNode, from: 0, to: 2 }), false, 'same element: the CSS transition slides');
  assert.equal(shouldSlide({ oldNode, newNode, from: 1, to: 1 }), false);
  assert.equal(shouldSlide({ oldNode, newNode, from: -1, to: 2 }), false);
  assert.equal(shouldSlide({ oldNode, newNode, from: 0, to: -1 }), false);
  assert.equal(shouldSlide({ oldNode, newNode: null, from: 0, to: 1 }), false);
});

test('msOf turns a computed time into milliseconds', async () => {
  const { msOf } = await load();
  assert.equal(msOf('0.18s'), 180);
  assert.equal(msOf(' 280ms'), 280);
  assert.equal(msOf(''), 0);
  assert.equal(msOf('nonsense'), 0);
});

// ── a whole press on the fake DOM ───────────────────────────────────────────
test('nothing runs while idle: no observer and no timer before a press', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    initKitSegCarry();
    assert.equal((env.listeners.pointerdown || []).length, 1, 'idempotent');
    assert.equal((env.listeners.keydown || []).length, 1);
    assert.equal(env.observers.length, 0);
    assert.equal(env.timers.length, 0);
  } finally { restore(); }
});

test('a rebuilt control with a new index slides its pill from the old index over --dur on --ease-standard', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const old = makeGroup({ index: 0 });
    env.setGroups([old]);
    env.fire('pointerdown', { button: 0, target: old.tab });
    assert.equal(env.observers.length, 1);
    assert.ok(env.observers[0].connected, 'watching only after a press');
    const fresh = makeGroup({ index: 2 });
    old.isConnected = false;
    env.setGroups([fresh]);
    env.flush();
    assert.equal(fresh.pill.calls.length, 1);
    const { frames, opts } = fresh.pill.calls[0];
    assert.deepEqual(frames, [{ translate: '0% 0' }, { translate: '200% 0' }]);
    assert.equal(opts.duration, 180);
    assert.equal(opts.easing, 'cubic-bezier(0.2, 0.8, 0.2, 1)');
    assert.equal(env.observers[0].connected, false, 'disconnected once settled');
    assert.ok(env.timers.every((t) => !t.live), 'its one timer cleared');
  } finally { restore(); }
});

test('Enter or Space on a focused tab arms it too; other keys do not', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const old = makeGroup({ index: 1 });
    env.setGroups([old]);
    env.doc.activeElement = old.tab;
    env.fire('keydown', { key: 'ArrowRight' });
    assert.equal(env.observers.length, 0);
    env.fire('keydown', { key: ' ' });
    assert.equal(env.observers.length, 1);
    const fresh = makeGroup({ index: 0 });
    old.isConnected = false;
    env.setGroups([fresh]);
    env.flush();
    assert.deepEqual(fresh.pill.calls[0].frames, [{ translate: '100% 0' }, { translate: '0% 0' }]);
  } finally { restore(); }
});

test('the same element staying with a new --seg-i: the CSS transition slides, the carrier does nothing', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const g = makeGroup({ index: 0 });
    env.setGroups([g]);
    env.fire('pointerdown', { button: 0, target: g.tab });
    g.style._props['--seg-i'] = '3';
    env.flush();
    assert.equal(g.pill.calls.length, 0);
    assert.equal(env.observers[0].connected, false);
  } finally { restore(); }
});

test('an unrelated rebuild with the same index keeps watching; the watch ends on its own timer', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const old = makeGroup({ index: 1 });
    env.setGroups([old]);
    env.fire('pointerdown', { button: 0, target: old.tab });
    const same = makeGroup({ index: 1 });
    old.isConnected = false;
    env.setGroups([same]);
    env.flush();
    assert.equal(same.pill.calls.length, 0);
    assert.ok(env.observers[0].connected, 'still watching for the real change');
    const live = env.timers.filter((t) => t.live);
    assert.equal(live.length, 1);
    live[0].fn();
    assert.equal(env.observers[0].connected, false, 'the watch window closes');
  } finally { restore(); }
});

test('a slide whose element is replaced again, or whose pill is gone, is dropped without error', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const old = makeGroup({ index: 0 });
    env.setGroups([old]);
    env.fire('pointerdown', { button: 0, target: old.tab });
    const fresh = makeGroup({ index: 1, pill: false });
    old.isConnected = false;
    env.setGroups([fresh]);
    assert.doesNotThrow(() => env.flush());
    const thrower = makeGroup({ index: 0 });
    env.setGroups([thrower]);
    env.fire('pointerdown', { button: 0, target: thrower.tab });
    const bad = makeGroup({ index: 2 });
    bad.pill.animate = () => { throw new Error('detached'); };
    thrower.isConnected = false;
    env.setGroups([bad]);
    assert.doesNotThrow(() => env.flush());
  } finally { restore(); }
});

for (const [name, opts] of [
  ['html[data-motion="reduced"]', { motion: 'reduced' }],
  ['html[data-motion="instant"]', { motion: 'instant' }],
  ['prefers-reduced-motion: reduce', { reduce: true }],
]) {
  test(`no slide on ${name}: the pill is simply in place`, async () => {
    const env = makeEnv(opts);
    const restore = env.install();
    try {
      const { initKitSegCarry } = await load();
      initKitSegCarry();
      const old = makeGroup({ index: 0 });
      env.setGroups([old]);
      env.fire('pointerdown', { button: 0, target: old.tab });
      assert.equal(env.observers.length, 0, 'not even armed');
    } finally { restore(); }
  });
}

test('a right-button press or a press outside a kit control arms nothing', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const g = makeGroup();
    env.fire('pointerdown', { button: 2, target: g.tab });
    env.fire('pointerdown', { button: 0, target: { closest: () => null } });
    env.fire('pointerdown', { button: 0, target: null });
    assert.equal(env.observers.length, 0);
  } finally { restore(); }
});

test('a press on the tab that is already selected arms nothing: no observer, no timer', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const g = makeGroup({ index: 0, tabAttrs: { 'aria-selected': 'true' } });
    env.setGroups([g]);
    env.fire('pointerdown', { button: 0, target: g.tab });
    env.doc.activeElement = g.tab;
    env.fire('keydown', { key: 'Enter' });
    assert.equal(env.observers.length, 0);
    assert.equal(env.timers.length, 0);
  } finally { restore(); }
});

test('a press on a disabled tab arms nothing', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const g = makeGroup({ index: 0, tabAttrs: { disabled: true, 'aria-selected': 'false' } });
    env.setGroups([g]);
    env.fire('pointerdown', { button: 0, target: g.tab });
    assert.equal(env.observers.length, 0);
    assert.equal(env.timers.length, 0);
  } finally { restore(); }
});

// ── the K8 toggle's thumb, carried the same way (Task 9) ───────────────────
// A rebuilt switch is born in its new state; the carrier plays the thumb from
// the old side over --dur-slow on --spring-press and crossfades the track over
// --dur-fast. Same rules: arm only on a press, never on a disabled switch, one
// observer, a bounded watch, nothing when motion is off.
function makeToggle({ action = 'cz-cvd', on = false, id = '', disabled = false } = {}) {
  const anim = () => ({ calls: [], animate(frames, opts) { this.calls.push({ frames, opts }); return { cancel() {} }; } });
  const thumb = { ...anim(), offsetWidth: 20, offsetLeft: 3 };
  const track = { ...anim(), clientWidth: 44, _bg: on ? 'rgb(1, 2, 3)' : 'rgb(9, 9, 9)' };
  const btn = {
    id,
    isConnected: true,
    disabled,
    thumb,
    track,
    getAttribute: (n) => ({ 'aria-checked': on ? 'true' : 'false', 'data-action': disabled ? null : action, disabled: disabled ? '' : null }[n] ?? null),
    querySelector: (sel) => ({ '.kit-toggle__thumb': thumb, '.kit-toggle__track': track }[sel] || null),
    closest(sel) {
      if (sel === 'button.kit-toggle[role="switch"]') return this;
      return null;
    },
  };
  return btn;
}

test('toggleKey: the id, else the action and its place among switches with the same action', async () => {
  const { toggleKey } = await load();
  const a = makeToggle({ action: 'x' });
  const b = makeToggle({ action: 'x' });
  const doc = { querySelectorAll: () => [a, b] };
  assert.equal(toggleKey(a, doc), 'x|0');
  assert.equal(toggleKey(b, doc), 'x|1');
  assert.equal(toggleKey(makeToggle({ id: 'cvd' }), doc), '#cvd');
  assert.equal(toggleKey(makeToggle({ disabled: true }), doc), null);
});

test('shouldFlip: only a new element whose state changed', async () => {
  const { shouldFlip } = await load();
  const o = {};
  const n = {};
  assert.equal(shouldFlip({ oldNode: o, newNode: n, from: false, to: true }), true);
  assert.equal(shouldFlip({ oldNode: o, newNode: o, from: false, to: true }), false);
  assert.equal(shouldFlip({ oldNode: o, newNode: n, from: true, to: true }), false);
  assert.equal(shouldFlip({ oldNode: o, newNode: null, from: true, to: false }), false);
});

test('a rebuilt switch plays its thumb from the old side on --spring-press and crossfades its track', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const old = makeToggle({ on: false });
    env.setToggles([old]);
    env.fire('pointerdown', { button: 0, target: old });
    assert.equal(env.observers.length, 1, 'armed by the press');
    const fresh = makeToggle({ on: true });
    old.isConnected = false;
    env.setToggles([fresh]);
    env.flush();
    assert.equal(fresh.thumb.calls.length, 1);
    assert.deepEqual(fresh.thumb.calls[0].frames, [{ translate: '0px 0' }, { translate: '18px 0' }]);
    assert.equal(fresh.thumb.calls[0].opts.duration, 280);
    assert.equal(fresh.thumb.calls[0].opts.easing, 'linear(0, 1.005 84.8%, 1)');
    assert.deepEqual(fresh.track.calls[0].frames, [{ backgroundColor: 'rgb(9, 9, 9)' }, { backgroundColor: 'rgb(1, 2, 3)' }]);
    assert.equal(fresh.track.calls[0].opts.duration, 120);
    assert.equal(env.observers[0].connected, false, 'disconnected once settled');
    assert.ok(env.timers.every((t) => !t.live));
  } finally { restore(); }
});

test('turning off plays the thumb back to the start; Space on a focused switch arms it too', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const old = makeToggle({ on: true });
    env.setToggles([old]);
    env.doc.activeElement = old;
    env.fire('keydown', { key: ' ' });
    const fresh = makeToggle({ on: false });
    old.isConnected = false;
    env.setToggles([fresh]);
    env.flush();
    assert.deepEqual(fresh.thumb.calls[0].frames, [{ translate: '18px 0' }, { translate: '0px 0' }]);
  } finally { restore(); }
});

test('the same switch staying with a new aria-checked: CSS moves it, the carrier does nothing', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    let on = false;
    const t = makeToggle();
    t.getAttribute = (n) => (n === 'aria-checked' ? String(on) : (n === 'data-action' ? 'cz-cvd' : null));
    env.setToggles([t]);
    env.fire('pointerdown', { button: 0, target: t });
    on = true;
    env.flush();
    assert.equal(t.thumb.calls.length, 0);
    assert.equal(env.observers[0].connected, false);
  } finally { restore(); }
});

test('a press on a disabled switch arms nothing', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const t = makeToggle({ disabled: true });
    env.setToggles([t]);
    env.fire('pointerdown', { button: 0, target: t });
    assert.equal(env.observers.length, 0);
    assert.equal(env.timers.length, 0);
  } finally { restore(); }
});

for (const [name, opts] of [['Fades only', { motion: 'reduced' }], ['Instant', { motion: 'instant' }], ['Reduce Motion', { reduce: true }]]) {
  test(`no thumb travel on ${name}`, async () => {
    const env = makeEnv(opts);
    const restore = env.install();
    try {
      const { initKitSegCarry } = await load();
      initKitSegCarry();
      const t = makeToggle();
      env.setToggles([t]);
      env.fire('pointerdown', { button: 0, target: t });
      assert.equal(env.observers.length, 0, 'not even armed');
    } finally { restore(); }
  });
}

test('one observer at a time: a switch press after a tab press replaces the watch', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await load();
    initKitSegCarry();
    const g = makeGroup({ index: 0 });
    env.setGroups([g]);
    env.fire('pointerdown', { button: 0, target: g.tab });
    const t = makeToggle();
    env.setToggles([t]);
    env.fire('pointerdown', { button: 0, target: t });
    assert.equal(env.observers.filter((o) => o.connected).length, 1);
    assert.equal(env.timers.filter((x) => x.live).length, 1);
  } finally { restore(); }
});
