'use strict';

// tests/ig3-renderer-shared-session-guard.test.js — UNIT S2b, the RENDERER
// half of IG-3. The backend (electron/{instagram,facebook,tiktok}-browser.js
// + the three LOGOUT handlers in electron/ipc-handlers.js — see
// tests/ig3-shared-session-clear-guard.test.js) now refuses to clear a
// shared `.shared` platform session — one saved login covers every artist —
// unless the caller passes `opts.confirmShared === true`. A refusal comes
// back as a typed `{ success:false, shared:true, message }` instead of
// deleting anything.
//
// This file pins the renderer's response to that contract:
//
//   (a) accounts-adapter.js's logoutSession() forwards an explicit opts
//       object through to window.api.<platform>.logout(null, opts) instead
//       of dropping it — the seam the whole flow depends on.
//   (b) a `{ shared:true }` logout result does NOT mark the platform
//       disconnected in the drawer's session state, and DOES surface the
//       backend's typed message — instead of silently retrying or failing
//       open. The confirm gate holds: logout is called exactly once unless
//       the confirm is accepted (pinned here via a no-DOM environment, in
//       which core/toast.js's confirmModal resolves false immediately by
//       its own documented contract — no separate mocking needed).
//   (c) accepting that confirm (via a minimal but real DOM, driving
//       confirmModal's actual accept button) re-invokes logout with
//       `{ confirmShared: true }`, and only on acceptance.
//   (d) overlays/artist-modal.js renders the shared-refusal state honestly
//       (message surfaced, not folded into the generic error pill) and the
//       Disconnect button's own copy/title make clear the login is
//       platform-wide, not per-artist.
//
// Harness note: runSessionAction (app.js) lives inside the giant, unexported
// handleAction switch, so (b)/(c) drive the confirm flow through
// `_performSessionLogoutForTest` — the same `_xForTest` seam convention the
// file already uses for otherwise-unreachable internals
// (`_liveConfirmDialogForTest`, `_globalKeydownForTest`, …). The minimal DOM
// node factory used for (c) mirrors the proven pattern in
// tests/confirm-modal.test.js (createElement/appendChild/classList/
// addEventListener + a test-only `.dispatch()` to fire stored listeners).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

// ── Minimal DOM node factory (trimmed from tests/confirm-modal.test.js's
// proven harness) — just enough surface for confirmModal to mount a real
// dialog and for a click on its accept button to resolve the promise. ──────
function makeNode(tag) {
  const _attrs = {};
  const _children = [];
  const _handlers = {};
  const node = {
    tagName: (tag || 'div').toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    _attrs,
    _children,
    parentNode: null,
    classList: {
      add(...cls) {
        cls.forEach((c) => {
          if (!node.className.split(' ').includes(c)) node.className = (node.className + ' ' + c).trim();
        });
      },
      remove(...cls) {
        cls.forEach((c) => { node.className = node.className.split(' ').filter((x) => x !== c).join(' '); });
      },
      contains(c) { return node.className.split(' ').includes(c); },
    },
    setAttribute(k, v) { _attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(_attrs, k) ? _attrs[k] : null; },
    appendChild(child) { child.parentNode = node; _children.push(child); return child; },
    removeChild(child) {
      child.parentNode = null;
      const i = _children.indexOf(child);
      if (i !== -1) _children.splice(i, 1);
    },
    addEventListener(type, fn) { (_handlers[type] = _handlers[type] || []).push(fn); },
    removeEventListener(type, fn) {
      if (!_handlers[type]) return;
      _handlers[type] = _handlers[type].filter((f) => f !== fn);
    },
    dispatch(type, evt) { (_handlers[type] || []).slice().forEach((fn) => fn(evt)); },
    focus() { if (globalThis.document) globalThis.document.activeElement = node; },
    closest(sel) {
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
      if (sel === '[data-action]') {
        let cur = node;
        while (cur) {
          if (Object.prototype.hasOwnProperty.call(cur._attrs || {}, 'data-action')) return cur;
          cur = cur.parentNode;
        }
        return null;
      }
      return null;
    },
  };
  return node;
}

// The text a button shows, its own and its children's (the kit button holds
// its label in a .kit-btn__label span; this stub does not aggregate).
function _textOf(node) {
  return String(node.textContent || '') + (node._children || []).map(_textOf).join('');
}

function _findDeep(root, pred) {
  const queue = [...(root._children || [])];
  while (queue.length) {
    const n = queue.shift();
    if (pred(n)) return n;
    queue.push(...(n._children || []));
  }
  return null;
}

function installConfirmableDom() {
  const _byId = {};
  const body = makeNode('div');
  const docObj = {
    _keydownHandlers: [],
    getElementById(id) { return Object.prototype.hasOwnProperty.call(_byId, id) ? _byId[id] : null; },
    createElement(tag) {
      const n = makeNode(tag);
      let _id = '';
      Object.defineProperty(n, 'id', {
        get() { return _id; },
        set(v) { if (_id) delete _byId[_id]; _id = v; if (v) _byId[v] = n; },
        configurable: true,
        enumerable: true,
      });
      return n;
    },
    body,
    activeElement: null,
    addEventListener(type, fn) { if (type === 'keydown') docObj._keydownHandlers.push(fn); },
    removeEventListener(type, fn) {
      if (type === 'keydown') docObj._keydownHandlers = docObj._keydownHandlers.filter((f) => f !== fn);
    },
  };
  globalThis.document = docObj;
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
  return { body, docObj };
}

function getBackdrop(body) {
  const root = body._children.find((n) => n.id === 'sa-confirm-root');
  if (!root) return null;
  return root._children[root._children.length - 1] || null;
}

function findActionBtn(backdrop, action) {
  return _findDeep(backdrop, (n) => (n._attrs || {})['data-action'] === action);
}

async function waitForBackdrop(body, maxTicks = 50) {
  for (let i = 0; i < maxTicks; i += 1) {
    const bd = getBackdrop(body);
    if (bd) return bd;
    await Promise.resolve();
  }
  throw new Error('confirm dialog never mounted — waitForBackdrop exceeded its bounded poll');
}

let _performSessionLogoutForTest;

test.before(async () => {
  ({ _performSessionLogoutForTest } = await import(rendererUrl('app.js')));
});

// ── (a) accounts-adapter.js forwards opts through to window.api.*.logout ──

test('accounts-adapter logoutSession forwards an explicit opts object to window.api.<platform>.logout', async () => {
  const { logoutSession } = await import(rendererUrl('adapters/accounts-adapter.js'));
  const calls = [];
  globalThis.window = {
    api: {
      instagram: {
        logout: async (username, opts) => { calls.push({ username, opts }); return { success: true }; },
      },
    },
  };

  const result = await logoutSession('instagram', null, { confirmShared: true });

  assert.equal(calls.length, 1, 'logout invoked once');
  assert.deepEqual(calls[0].opts, { confirmShared: true }, 'opts reaches window.api.instagram.logout unchanged');
  assert.deepEqual(result, { success: true }, 'the raw backend result is returned, not swallowed');
});

test('accounts-adapter logoutSession also forwards opts for facebook and tiktok', async () => {
  const { logoutSession } = await import(rendererUrl('adapters/accounts-adapter.js') + '?cb=fb-tt');
  for (const [platformKey, apiKey] of [['facebook', 'facebook'], ['tiktok', 'tiktok']]) {
    const calls = [];
    globalThis.window = {
      api: {
        [apiKey]: {
          logout: async (username, opts) => { calls.push(opts); return { success: false, shared: true, message: 'shared' }; },
        },
      },
    };
    const result = await logoutSession(platformKey, null, { confirmShared: true });
    assert.deepEqual(calls[0], { confirmShared: true }, `${platformKey}: opts forwarded`);
    assert.equal(result.shared, true, `${platformKey}: typed refusal is returned, not swallowed`);
  }
});

// ── (b) shared refusal: no disconnect, message surfaced, confirm gate holds ─

test('shared-session refusal does not mark the platform disconnected, surfaces the message, and the confirm gate holds (no-DOM auto-decline)', async () => {
  // A partial document stub: enough for render()'s bare
  // `document.getElementById('app')` to be safe (returns null → no-op), but
  // missing `createElement`, so confirmModal's own `_hasFullDom()` guard
  // reports false and it resolves false immediately without any DOM
  // interaction — precisely core/toast.js's documented no-DOM contract.
  globalThis.document = { getElementById: () => null };
  delete globalThis.window;

  const calls = [];
  globalThis.window = {
    api: {
      instagram: {
        logout: async (username, opts) => {
          calls.push(opts || null);
          return {
            success: false,
            shared: true,
            message: 'This Instagram login is shared by every artist on this platform. Clearing it would sign everyone out, not just this artist.',
          };
        },
      },
      sessions: { list: async () => ({ sessions: [] }) },
    },
  };

  const drawer = { sessionState: {} };
  await _performSessionLogoutForTest('instagram', drawer);

  assert.equal(calls.length, 1, 'logout is called exactly once — no auto-retry with confirmShared without an accepted confirm');
  assert.equal(calls[0], null, 'the first attempt does not itself pass confirmShared');
  assert.equal(drawer.sessionState.instagram.shared, true, 'the drawer records the typed refusal');
  assert.match(
    drawer.sessionState.instagram.message,
    /shared by every artist/i,
    "the backend's typed message survives to the drawer state",
  );
  assert.equal(drawer.sessionState.instagram.checked, undefined, 'refusal must not read as "checked" the way a real disconnect does');
  assert.equal(drawer.sessionState.instagram.valid, undefined, 'refusal must not set valid:false — that would read as disconnected');
});

// ── (c) accepting the confirm re-invokes logout with confirmShared:true ────

test('accepting the shared-session confirm re-invokes logout with { confirmShared: true }, and only then', async () => {
  const dom = installConfirmableDom();

  const calls = [];
  globalThis.window = {
    api: {
      instagram: {
        logout: async (username, opts) => {
          calls.push(opts || null);
          if (calls.length === 1) {
            return { success: false, shared: true, message: 'This login is shared across every artist on this platform.' };
          }
          return { success: true };
        },
      },
      sessions: { list: async () => ({ sessions: [] }) },
    },
  };

  const drawer = { sessionState: {} };
  const pending = _performSessionLogoutForTest('instagram', drawer);

  const backdrop = await waitForBackdrop(dom.body);
  const acceptBtn = findActionBtn(backdrop, 'confirm-modal-accept');
  const cancelBtn = findActionBtn(backdrop, 'confirm-modal-cancel');
  assert.ok(acceptBtn, 'the confirm dialog mounted with an accept button — the explicit confirm affordance');
  assert.ok(cancelBtn, 'and a cancel button, so declining is always available');
  // 2026-09-25 optimize-16 w1e: the Accounts & history sheet says "sign in / sign out" (AUDIT-PLAN product words).
  assert.match(_textOf(acceptBtn), /sign out for all artists/i, 'confirm copy is explicit and owner-honest, not a generic "OK"');

  backdrop.dispatch('click', { target: acceptBtn });
  await pending;

  assert.equal(calls.length, 2, 'logout called a second time only after the confirm is accepted');
  assert.deepEqual(calls[1], { confirmShared: true }, 'the re-invoked logout carries confirmShared:true');
  assert.equal(drawer.sessionState.instagram.checked, true, 'accepted disconnect now reads as checked');
  assert.equal(drawer.sessionState.instagram.valid, false, 'accepted disconnect marks the platform disconnected');
});

test('declining the shared-session confirm never re-invokes logout', async () => {
  const dom = installConfirmableDom();

  const calls = [];
  globalThis.window = {
    api: {
      instagram: {
        logout: async (username, opts) => {
          calls.push(opts || null);
          return { success: false, shared: true, message: 'Shared login.' };
        },
      },
      sessions: { list: async () => ({ sessions: [] }) },
    },
  };

  const drawer = { sessionState: {} };
  const pending = _performSessionLogoutForTest('instagram', drawer);

  const backdrop = await waitForBackdrop(dom.body);
  const cancelBtn = findActionBtn(backdrop, 'confirm-modal-cancel');
  assert.ok(cancelBtn, 'cancel button present');
  backdrop.dispatch('click', { target: cancelBtn });
  await pending;

  assert.equal(calls.length, 1, 'declining never triggers a second, confirmShared:true call');
  assert.equal(drawer.sessionState.instagram.shared, true, 'the refusal state is left on screen after declining');
});

// ── (d) overlays/artist-modal.js: honest shared-refusal rendering + copy ───

test('artist-modal renders the shared-refusal state with the typed message, not the generic error pill', async () => {
  const { renderArtistModal } = await import(rendererUrl('overlays/artist-modal.js'));

  const drawerState = {
    mode: 'edit',
    busy: false,
    error: null,
    existing: { id: 'acct-1', name: 'Test Artist' },
    draft: { name: 'Test Artist', platforms: { instagram: { enabled: true, username: 'testartist', url: '' } } },
    // 2026-09-25 optimize-16 w1e: sign-ins live on the sheet's "Capture sign-ins" tab.
    tab: 'signins',
    sessionState: {
      instagram: { shared: true, message: 'Shared login <script>xss</script> across every artist.' },
    },
  };

  const html = renderArtistModal(drawerState);
  assert.match(html, /Shared login &lt;script&gt;xss&lt;\/script&gt; across every artist\./, 'the typed message is escaped and rendered');
  assert.doesNotMatch(html, /<script>xss<\/script>/, 'no raw script tag reaches the output');
  // 2026-09-25 optimize-16 w1e: no em dash in copy (DESIGN-1.6 §1.1); the pill keeps its meaning.
  assert.match(html, /Shared sign-in · not signed out/, 'a distinct, non-error pill communicates the refusal');
});

test('artist-modal Disconnect button copy makes clear the login is platform-wide, not per-artist', async () => {
  const { renderArtistModal } = await import(rendererUrl('overlays/artist-modal.js') + '?cb=btn-copy');

  const drawerState = {
    mode: 'edit',
    busy: false,
    error: null,
    existing: { id: 'acct-1', name: 'Test Artist' },
    draft: { name: 'Test Artist', platforms: { instagram: { enabled: true, username: 'testartist', url: '' } } },
    tab: 'signins', // 2026-09-25 optimize-16 w1e: the sheet's "Capture sign-ins" tab
    sessionState: {},
  };

  const html = renderArtistModal(drawerState);
  // 2026-09-25 optimize-16 w1e: "Sign out (all artists)"; the title still states the platform-wide scope.
  assert.match(html, /data-action="artist-session-logout"[^>]*>Sign out \(all artists\)</, 'button copy names "all artists"');
  assert.match(html, /title="One sign-in is shared by every artist on this Mac[^"]*"/, 'a title attribute reinforces the platform-wide scope for assistive/hover discovery');
});
