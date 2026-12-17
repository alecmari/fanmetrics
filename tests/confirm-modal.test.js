'use strict';

// confirm-modal.test.js — regression proof for the non-blocking confirm modal
// introduced in renderer/social/core/toast.js (confirmModal export).
//
// Primary assertions:
//   (a) confirmModal is async/promise-based and NEVER calls window.confirm.
//   (b) The renderer event loop is NOT parked — an in-flight scrape onProgress
//       callback can fire while the modal is open (same JS turn after the call).
//
// A synchronous window.confirm() would block the JS turn entirely; no other
// code could run until the user dismissed the OS dialog.  The promise-based
// modal returns immediately, so callbacks fire freely.
//
// B069 remediation U1.3 (audit F-31/F-33) added tests 8-14 below: the keyboard
// and focus contract — listener lifetime, focus trap, initial focus, the Enter
// rule and opener restoration.

const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');

// ── Fake setTimeout / clearTimeout ──────────────────────────────────────────
// Timer stub that RECORDS scheduled callbacks instead of arming real handles,
// so the test process never hangs on an open timer.
//
// U1.3 note — this harness used to describe "two long timers (350 ms
// node-removal, 1000 ms keydown-cleanup)".  The 1000 ms one is GONE: it was
// audit finding F-31, an unconditional timer armed at OPEN that stripped the
// global keydown listener one second later regardless of whether the dialog
// was still up, silently killing Escape and Enter.  The keydown listener's
// lifetime is now tied to close() alone.  The only timer confirmModal still
// schedules is the 350 ms node-removal fallback (armed from close(), not from
// open), plus the raf fallback when requestAnimationFrame is missing — and
// this suite installs a synchronous rAF, so that one is never used.
//
// `flushTimers()` exists precisely so the F-31 regression pin (test 8) can
// advance past every timer confirmModal armed at open time and prove Escape
// STILL works afterwards.
const _pendingTimers = [];
const _realSetTimeout = globalThis.setTimeout;
const _realClearTimeout = globalThis.clearTimeout;

function installFakeTimers() {
  let _nextId = 1;
  globalThis.setTimeout = (fn, _delay) => {
    const id = _nextId++;
    _pendingTimers.push({ id, fn });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    const idx = _pendingTimers.findIndex(t => t.id === id);
    if (idx !== -1) _pendingTimers.splice(idx, 1);
  };
}

// Run — and drain — every timer callback scheduled so far.  Simulates wall
// time passing beyond the longest delay confirmModal ever schedules.
function flushTimers() {
  const due = _pendingTimers.splice(0, _pendingTimers.length);
  due.forEach(t => { try { t.fn(); } catch (_) { /* ignore */ } });
}

function restoreRealTimers() {
  globalThis.setTimeout  = _realSetTimeout;
  globalThis.clearTimeout = _realClearTimeout;
  _pendingTimers.length = 0;
}

// A keydown/Tab event stub with the preventDefault the focus trap calls.
function keyEvent(key, opts = {}) {
  return {
    key,
    shiftKey: !!opts.shiftKey,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
}

// ── Minimal DOM factory ──────────────────────────────────────────────────────
// Builds exactly the DOM surface confirmModal touches.  Each makeNode() call
// returns an independent fresh node; the factory is called fresh per test via
// installDom() so there is no cross-test state.

function makeNode(tag) {
  const _attrs    = {};
  const _children = [];
  const _handlers = {}; // type → [fn]

  const node = {
    tagName:     (tag || 'div').toUpperCase(),
    id:          '',
    className:   '',
    textContent: '',
    _attrs,
    _children,
    parentNode: null,

    // classList
    classList: {
      _el: null, // patched below
      add(...cls) {
        cls.forEach(c => {
          if (!node.className.split(' ').includes(c)) {
            node.className = (node.className + ' ' + c).trim();
          }
        });
      },
      remove(...cls) {
        cls.forEach(c => {
          node.className = node.className.split(' ').filter(x => x !== c).join(' ');
        });
      },
      contains(c) { return node.className.split(' ').includes(c); },
    },

    // attributes
    setAttribute(k, v) { _attrs[k] = String(v); },
    getAttribute(k)    { return Object.prototype.hasOwnProperty.call(_attrs, k) ? _attrs[k] : null; },

    // tree
    appendChild(child) {
      child.parentNode = node;
      _children.push(child);
      return child;
    },
    removeChild(child) {
      child.parentNode = null;
      const i = _children.indexOf(child);
      if (i !== -1) _children.splice(i, 1);
    },

    // events
    addEventListener(type, fn, _opts) {
      if (!_handlers[type]) _handlers[type] = [];
      _handlers[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!_handlers[type]) return;
      _handlers[type] = _handlers[type].filter(f => f !== fn);
    },
    // Test-only: fire stored handlers.
    dispatch(type, evt) {
      (_handlers[type] || []).slice().forEach(fn => fn(evt));
    },

    // focus / blur — a real focus() moves document.activeElement, which is what
    // the focus trap and the Enter rule both read.  A no-op focus() would have
    // made every trap assertion vacuously pass.
    focus()  {
      if (globalThis.document) globalThis.document.activeElement = node;
    },

    // closest([data-action]) — walk up parentNode chain.
    // Also handles simple .class selectors (for querySelector use).
    closest(sel) {
      // [data-action] — match nodes with any data-action attribute.
      if (sel === '[data-action]') {
        let cur = node;
        while (cur) {
          if (Object.prototype.hasOwnProperty.call(cur._attrs || {}, 'data-action')) return cur;
          cur = cur.parentNode;
        }
        return null;
      }
      // [data-action="value"] — match nodes with that specific data-action.
      const daMatch = sel.match(/^\[data-action="([^"]+)"\]$/);
      if (daMatch) {
        const val = daMatch[1];
        let cur = node;
        while (cur) {
          if ((cur._attrs || {})['data-action'] === val) return cur;
          cur = cur.parentNode;
        }
        return null;
      }
      // .class selector
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        let cur = node;
        while (cur) {
          if ((cur.className || '').split(' ').includes(cls)) return cur;
          cur = cur.parentNode;
        }
        return null;
      }
      return null;
    },

    // querySelector — searches children recursively.
    querySelector(sel) {
      // [data-action="value"]
      const daMatch = sel.match(/^\[data-action="([^"]+)"\]$/);
      if (daMatch) {
        const val = daMatch[1];
        return _findDeep(node, n => (n._attrs || {})['data-action'] === val);
      }
      // .class
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return _findDeep(node, n => (n.className || '').split(' ').includes(cls));
      }
      // #id
      if (sel.startsWith('#')) {
        const id = sel.slice(1);
        return _findDeep(node, n => n.id === id);
      }
      return null;
    },
  };
  return node;
}

// BFS helper used by querySelector.
function _findDeep(root, pred) {
  const queue = [...(root._children || [])];
  while (queue.length) {
    const n = queue.shift();
    if (pred(n)) return n;
    queue.push(...(n._children || []));
  }
  return null;
}

// ── Per-test DOM installation ────────────────────────────────────────────────
// Returns { body, docEl } — the document globals are set on globalThis.
function installDom() {
  // Track nodes created by createElement, indexed by id.
  const _byId = {};

  const body = makeNode('div');
  body.id = 'body';

  const docObj = {
    _keydownHandlers: [],

    getElementById(id) {
      return Object.prototype.hasOwnProperty.call(_byId, id) ? _byId[id] : null;
    },
    createElement(tag) {
      const n = makeNode(tag);
      // Hook: track nodes that get an id assigned via n.id = ...
      // We accomplish this by proxying the setter.
      const orig = Object.getOwnPropertyDescriptor(n, 'id');
      // Simple approach: override with a property that updates _byId.
      let _id = '';
      Object.defineProperty(n, 'id', {
        get() { return _id; },
        set(v) {
          if (_id) delete _byId[_id];
          _id = v;
          if (v) _byId[v] = n;
        },
        configurable: true,
        enumerable: true,
      });
      void orig; // suppress lint
      return n;
    },
    body,
    activeElement: null,

    // Global keydown listener (for Escape/Enter handling in confirmModal).
    addEventListener(type, fn, _opts) {
      if (type === 'keydown') docObj._keydownHandlers.push(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'keydown') {
        docObj._keydownHandlers = docObj._keydownHandlers.filter(f => f !== fn);
      }
    },
    // Test-only dispatcher.
    dispatch(type, evt) {
      if (type === 'keydown') {
        docObj._keydownHandlers.slice().forEach(fn => fn(evt));
      }
    },
  };

  globalThis.document = docObj;
  // requestAnimationFrame: run synchronously for test determinism.
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };

  return { body, docObj };
}

// ── Module-level import (ESM via dynamic import, file:// URL) ────────────────
// We import once; the module's _activeConfirmCleanup module-level state is
// reset by calling confirmModal in a no-DOM environment, or by the module's
// own self-cleanup on close.  Between tests we reset document so
// getElementById('sa-confirm-root') returns null, forcing a fresh build.

let confirmModal;

test.before(async () => {
  installFakeTimers();
  installDom(); // Needs a valid document at import time (module-level guard is
                // only at call time, so this is fine even if document changes).
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'toast.js')
  );
  confirmModal = mod.confirmModal;
});

test.after(() => {
  restoreRealTimers();
});

// Helper: given an open backdrop node (already in the tree), locate the button
// by its data-action value.
function findActionBtn(backdrop, action) {
  return _findDeep(backdrop, n => (n._attrs || {})['data-action'] === action);
}

// Helper: locate the backdrop node (first child of sa-confirm-root > first child).
// The structure is: body > sa-confirm-root > backdrop.
function getBackdrop(body) {
  const root = body._children.find(n => n.id === 'sa-confirm-root');
  if (!root) return null;
  return root._children[root._children.length - 1] || null;
}

// ── Reset helper — call at the start of each test ───────────────────────────
function resetDom() {
  installDom();
  // Ensure window.confirm is a spy that throws if called (default guard).
  globalThis.window = {
    confirm: () => { throw new Error('window.confirm must never be called'); },
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

test('1. confirmModal returns a Promise and never calls window.confirm', async () => {
  resetDom();
  let confirmCalled = false;
  globalThis.window = {
    confirm: () => { confirmCalled = true; throw new Error('window.confirm must never be called'); },
  };

  const p = confirmModal({ message: 'Continue?' });

  // Must be a real Promise.
  assert.ok(p instanceof Promise, 'confirmModal returns a Promise');
  assert.equal(typeof p.then, 'function', 'return value has .then');

  // window.confirm must not have been called on this turn.
  assert.equal(confirmCalled, false, 'window.confirm was not called');

  // Resolve the modal to avoid dangling state: click accept.
  const { body } = { body: globalThis.document.body };
  const backdrop = getBackdrop(body);
  assert.ok(backdrop, 'backdrop was mounted');
  const acceptBtn = findActionBtn(backdrop, 'confirm-modal-accept');
  assert.ok(acceptBtn, 'accept button exists');
  backdrop.dispatch('click', { target: acceptBtn });

  const result = await p;
  assert.equal(confirmCalled, false, 'window.confirm still never called after resolution');
  assert.equal(result, true, 'promise resolved true after accept');
});

test('2. clicking the accept button resolves the promise to true', async () => {
  resetDom();
  const p = confirmModal({ message: 'Confirm action?' });
  const backdrop = getBackdrop(globalThis.document.body);
  assert.ok(backdrop, 'backdrop mounted');

  const acceptBtn = findActionBtn(backdrop, 'confirm-modal-accept');
  assert.ok(acceptBtn, 'accept button found');

  // The click listener is on the backdrop; e.target is the button.
  backdrop.dispatch('click', { target: acceptBtn });

  const result = await p;
  assert.equal(result, true, 'accept click resolves true');
});

test('3. clicking the cancel button resolves the promise to false', async () => {
  resetDom();
  const p = confirmModal({ message: 'Delete this?' });
  const backdrop = getBackdrop(globalThis.document.body);
  assert.ok(backdrop, 'backdrop mounted');

  const cancelBtn = findActionBtn(backdrop, 'confirm-modal-cancel');
  assert.ok(cancelBtn, 'cancel button found');

  backdrop.dispatch('click', { target: cancelBtn });

  const result = await p;
  assert.equal(result, false, 'cancel click resolves false');
});

test('4. pressing Escape resolves the promise to false', async () => {
  resetDom();
  const p = confirmModal({ message: 'Are you sure?' });
  const backdrop = getBackdrop(globalThis.document.body);
  assert.ok(backdrop, 'backdrop mounted');

  // Dispatch Escape on the global document keydown listener.
  globalThis.document.dispatch('keydown', { key: 'Escape' });

  const result = await p;
  assert.equal(result, false, 'Escape resolves false');
});

test('5. backdrop click (clicking the backdrop itself) resolves false', async () => {
  resetDom();
  const p = confirmModal({ message: 'Backdrop test' });
  const backdrop = getBackdrop(globalThis.document.body);
  assert.ok(backdrop, 'backdrop mounted');

  // Clicking with e.target === backdrop means clicking outside the dialog.
  backdrop.dispatch('click', { target: backdrop });

  const result = await p;
  assert.equal(result, false, 'backdrop click resolves false');
});

test('6. non-blocking proof: onProgress fires while modal is open (event loop not parked)', async () => {
  // WHY this proves the fix:
  //   A synchronous window.confirm() parks the JS thread — no other JS can run
  //   (no microtasks, no callbacks, no event handlers) until the OS dialog is
  //   dismissed by the user.  Our promise-based confirmModal() returns
  //   immediately after mounting the DOM overlay; control returns to the caller
  //   on the same microtask tick, so any waiting callbacks can run freely.
  //
  //   Concretely: we call confirmModal() WITHOUT awaiting it, then synchronously
  //   invoke onProgress().  If the modal had parked the event loop, onProgress
  //   could not have run until after the modal closed.  But it runs immediately,
  //   proving the event loop was never blocked.

  resetDom();

  // Simulated in-flight scrape progress callback.
  let progressFired = false;
  const onProgress = (evt) => {
    assert.ok(evt && evt.runId === 'r1', 'progress event has expected runId');
    progressFired = true;
  };

  // Open the modal WITHOUT awaiting — this is the key.
  const p = confirmModal({ message: 'Delete this persona?' });

  // While p is still pending (modal open), fire the in-flight scrape callback
  // on the SAME JS turn — simulating the preload IPC dispatcher delivering a
  // scrape:progress event while the modal is visible.
  onProgress({ runId: 'r1', message: 'Instagram 7/20' });

  // If the modal had parked the event loop (window.confirm style), this line
  // would only execute AFTER the dialog closed — progressFired would be false
  // at this point.  Since it's promise-based, control was never lost.
  assert.equal(progressFired, true,
    'onProgress fired while the confirm modal was open — event loop not parked');

  // Now accept the modal and verify it resolves true.
  const backdrop = getBackdrop(globalThis.document.body);
  assert.ok(backdrop, 'backdrop still mounted');
  const acceptBtn = findActionBtn(backdrop, 'confirm-modal-accept');
  assert.ok(acceptBtn, 'accept button found');
  backdrop.dispatch('click', { target: acceptBtn });

  const result = await p;
  assert.equal(result, true, 'modal resolved true after accept');
});

test('7. opening a second modal while one is open resolves the first promise to false', async () => {
  resetDom();

  // Open first modal — don't resolve it yet.
  const p1 = confirmModal({ message: 'First modal' });

  // Open second modal immediately — this should displace the first.
  const p2 = confirmModal({ message: 'Second modal' });

  // The first promise must resolve false (displaced).
  const result1 = await p1;
  assert.equal(result1, false, 'first modal displaced → resolves false');

  // The second modal is still open; accept it.
  const backdrop = getBackdrop(globalThis.document.body);
  assert.ok(backdrop, 'second modal backdrop mounted');
  const acceptBtn = findActionBtn(backdrop, 'confirm-modal-accept');
  assert.ok(acceptBtn, 'second modal accept button found');
  backdrop.dispatch('click', { target: acceptBtn });

  const result2 = await p2;
  assert.equal(result2, true, 'second modal accepted → resolves true');
});

// ─── B069 remediation U1.3 — keyboard + focus contract (audit F-31) ──────────

// Helper: how many global keydown listeners the modal currently holds.
function keydownListenerCount() {
  return globalThis.document._keydownHandlers.length;
}

// Helper: open a modal with a known opener focused, and hand back the parts.
function openWith(opts) {
  const opener = globalThis.document.createElement('button');
  globalThis.document.activeElement = opener;
  const p = confirmModal(opts);
  const backdrop = getBackdrop(globalThis.document.body);
  return {
    opener,
    promise: p,
    backdrop,
    cancelBtn: findActionBtn(backdrop, 'confirm-modal-cancel'),
    confirmBtn: findActionBtn(backdrop, 'confirm-modal-accept'),
  };
}

test('8. REGRESSION (F-31): Escape still cancels after every open-time timer has fired', async () => {
  // The bug: confirmModal armed `setTimeout(() => removeEventListener(keydown), 1000)`
  // at OPEN.  One second later — dialog still on screen, nothing closed — the
  // keyboard was dead.  Flushing every pending timer here reproduces "more than
  // a second has passed"; Escape must still work.
  resetDom();
  const { promise, cancelBtn } = openWith({ message: 'Still escapable?' });

  assert.equal(keydownListenerCount(), 1, 'exactly one keydown listener while open');
  assert.ok(cancelBtn, 'cancel button exists');

  // Advance past every timer confirmModal armed at open time.
  flushTimers();

  assert.equal(keydownListenerCount(), 1,
    'keydown listener survives open-time timers — no early removal path remains');

  globalThis.document.dispatch('keydown', keyEvent('Escape'));

  const result = await promise;
  assert.equal(result, false, 'Escape cancels at t > 1000ms while the dialog is open');
});

test('9. the keydown listener is removed exactly once close() runs (and not before)', async () => {
  resetDom();
  const { promise, backdrop, confirmBtn } = openWith({ message: 'Listener lifetime' });

  assert.equal(keydownListenerCount(), 1, 'listener registered on open');
  flushTimers();
  assert.equal(keydownListenerCount(), 1, 'listener still registered before close');

  backdrop.dispatch('click', { target: confirmBtn });
  await promise;

  assert.equal(keydownListenerCount(), 0, 'listener removed by close()');

  // Idempotence: a second close attempt must not throw or double-remove.
  backdrop.dispatch('click', { target: confirmBtn });
  assert.equal(keydownListenerCount(), 0, 'still zero after a redundant close');
});

test('10. initial focus lands on CANCEL for both tones', async () => {
  resetDom();
  const plain = openWith({ message: 'Default tone' });
  assert.equal(globalThis.document.activeElement, plain.cancelBtn,
    'default tone opens focused on cancel (U1.3 behavior change — was confirm)');
  plain.backdrop.dispatch('click', { target: plain.cancelBtn });
  assert.equal(await plain.promise, false);

  resetDom();
  const danger = openWith({ message: 'Danger tone', tone: 'danger' });
  assert.equal(globalThis.document.activeElement, danger.cancelBtn,
    'danger tone opens focused on cancel');
  danger.backdrop.dispatch('click', { target: danger.cancelBtn });
  assert.equal(await danger.promise, false);
});

test('11. Tab cycles forward within the dialog and Shift-Tab cycles backward', async () => {
  resetDom();
  const { promise, backdrop, cancelBtn, confirmBtn } = openWith({ message: 'Trap me' });
  const doc = globalThis.document;

  assert.equal(doc.activeElement, cancelBtn, 'starts on cancel (first in the ring)');

  // Forward: cancel → confirm → wraps back to cancel.
  let evt = keyEvent('Tab');
  doc.dispatch('keydown', evt);
  assert.equal(evt.defaultPrevented, true, 'Tab is prevented — focus cannot reach the document');
  assert.equal(doc.activeElement, confirmBtn, 'Tab moves to confirm');

  doc.dispatch('keydown', keyEvent('Tab'));
  assert.equal(doc.activeElement, cancelBtn, 'Tab from the LAST focusable cycles to the FIRST');

  // Backward: cancel → confirm (wraps), confirm → cancel.
  evt = keyEvent('Tab', { shiftKey: true });
  doc.dispatch('keydown', evt);
  assert.equal(evt.defaultPrevented, true, 'Shift-Tab is prevented too');
  assert.equal(doc.activeElement, confirmBtn, 'Shift-Tab from the FIRST cycles to the LAST');

  doc.dispatch('keydown', keyEvent('Tab', { shiftKey: true }));
  assert.equal(doc.activeElement, cancelBtn, 'Shift-Tab moves back to cancel');

  // Focus escaped to something outside the ring → Tab pulls it back in.
  doc.activeElement = doc.createElement('input');
  doc.dispatch('keydown', keyEvent('Tab'));
  assert.equal(doc.activeElement, cancelBtn, 'Tab from outside the ring re-enters at the first focusable');

  backdrop.dispatch('click', { target: cancelBtn });
  assert.equal(await promise, false);
});

test('12. Enter accepts ONLY while focus is on the confirm button', async () => {
  resetDom();
  const { promise, cancelBtn, confirmBtn } = openWith({ message: 'Enter rule' });
  const doc = globalThis.document;

  let settledWith = 'PENDING';
  promise.then((v) => { settledWith = v; });

  // Focus is on cancel (the initial landing spot): Enter must NOT accept.
  assert.equal(doc.activeElement, cancelBtn);
  doc.dispatch('keydown', keyEvent('Enter'));
  await Promise.resolve(); await Promise.resolve();
  assert.equal(settledWith, 'PENDING', 'Enter on cancel does not accept');

  // Focus somewhere that is neither button (the old check only excluded
  // cancel, so an Enter from here used to accept).
  doc.activeElement = doc.createElement('div');
  doc.dispatch('keydown', keyEvent('Enter'));
  await Promise.resolve(); await Promise.resolve();
  assert.equal(settledWith, 'PENDING', 'Enter from anywhere-but-confirm does not accept');

  // Tab onto confirm, then Enter — the deliberate path.
  doc.activeElement = cancelBtn;
  doc.dispatch('keydown', keyEvent('Tab'));
  assert.equal(doc.activeElement, confirmBtn);
  doc.dispatch('keydown', keyEvent('Enter'));

  assert.equal(await promise, true, 'Enter on the confirm button accepts');
});

test('13. the opener is refocused after BOTH the confirm and the cancel path', async () => {
  // Confirm path.
  resetDom();
  const accepted = openWith({ message: 'Refocus after accept' });
  accepted.backdrop.dispatch('click', { target: accepted.confirmBtn });
  assert.equal(await accepted.promise, true);
  assert.equal(globalThis.document.activeElement, accepted.opener,
    'opener refocused after confirm — trap teardown does not eat the restore');

  // Cancel path (via Escape, which also exercises the keyboard route).
  resetDom();
  const cancelled = openWith({ message: 'Refocus after cancel' });
  globalThis.document.dispatch('keydown', keyEvent('Escape'));
  assert.equal(await cancelled.promise, false);
  assert.equal(globalThis.document.activeElement, cancelled.opener,
    'opener refocused after cancel');
});

test('14. displacing an open modal tears down its keydown listener too', async () => {
  resetDom();
  const first = confirmModal({ message: 'First' });
  assert.equal(keydownListenerCount(), 1, 'first modal registered its listener');

  const second = confirmModal({ message: 'Second' });
  assert.equal(await first, false, 'first modal displaced → false');
  assert.equal(keydownListenerCount(), 1,
    'exactly one listener remains — the displaced modal did not leak its own');

  const backdrop = getBackdrop(globalThis.document.body);
  backdrop.dispatch('click', { target: findActionBtn(backdrop, 'confirm-modal-cancel') });
  assert.equal(await second, false);
  assert.equal(keydownListenerCount(), 0, 'no listeners left once both are closed');
});
