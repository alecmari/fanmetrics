'use strict';

// tests/w3-live-qa-sendback.test.js — WAVE 3 LIVE-QA SEND-BACK.
//
// Four defects live-QA found in the RUNNING app after the Wave 3 units were
// declared green. Every one of them had already been "covered" by a unit test
// that passed while the feature was inert, because the unit tests exercised the
// mechanism directly and the LIVE code path never reached it. So each row here
// drives the shipping path — the exported handler app.js really registers, the
// loader the Music route really calls, the ctx buildCtx() really produces —
// rather than a second, agreeable copy of the logic.
//
//   BUG 1 (F-43 inert)  `?` flipped state.shortcutSheetOpen and then had its
//                       repaint swallowed by the TYPE-01 typing guard, because
//                       the branch never stamped `_lastDispatchAt`. The palette
//                       parks focus in its own <input>, which IS a typing
//                       context, so the guard fired every time.
//   BUG 2 (F-07 inert)  initPitchingKeyboard() was called only from
//                       screens/music/pitching/handlers.js's own orphaned route
//                       load(). Music imports { actions } from that file and
//                       loads the section through its OWN loader, so the
//                       listener was never installed in the running app.
//   BUG 3 (F-12 partial) Appearance's change subscriber stashed the ctx it was
//                       last rendered with, but a RENDER-time ctx carried no
//                       `_render` hook (only a dispatch ctx — which IS `state`
//                       — does). The first commit made on the overlay therefore
//                       found a memory it could not fire.
//   BUG 4               The palette dropped focus to <body> on close: no close
//                       path went through the overlay engine's opener identity.
//
//   FINDING 7           onboarding deep-linked at a Settings section
//                       ('connections') that no longer exists.
//   FINDING 8           the Diagnostics subtitle said "fleet".
//
// No jsdom in this repo — the DOM work runs against the same hand-rolled shim
// idiom tests/u34-overlay-modality.test.js and tests/islands.test.js use.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const rendererUrl = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

// ───────────────────────────────────────────────────────────────────────────
// DOM shim (same shape as tests/u34-overlay-modality.test.js's)
// ───────────────────────────────────────────────────────────────────────────
function makeDom() {
  let doc;
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.children = [];
      this.parent = null;
      this.focusCount = 0;
      this.clickCount = 0;
      this.dataset = {};
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith('data-')) {
          const name = k.slice(5).replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
          this.dataset[name] = v;
        }
      }
    }
    appendChild(c) { c.parent = this; this.children.push(c); return c; }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    focus() { this.focusCount += 1; doc.activeElement = this; }
    click() { this.clickCount += 1; }
    contains(n) { let p = n; while (p) { if (p === this) return true; p = p.parent; } return false; }
    _descendants() {
      const out = [];
      const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).filter(Boolean).some((s) => this._matchOne(s));
    }
    _matchOne(sel) {
      let rest = sel;
      const tag = /^[a-zA-Z]+/.exec(rest);
      if (tag) {
        if (this.tagName !== tag[0].toUpperCase()) return false;
        rest = rest.slice(tag[0].length);
      }
      const RE = /:not\((\[[^\]]+\])\)|\[[^\]]+\]|\.[-\w]+|#[-\w]+/g;
      let m;
      while ((m = RE.exec(rest))) {
        const tok = m[0];
        if (tok.startsWith(':not(')) {
          if (this._attrToken(m[1])) return false;
        } else if (tok[0] === '.') {
          if (!(this.attrs.class || '').split(/\s+/).includes(tok.slice(1))) return false;
        } else if (tok[0] === '#') {
          if (this.attrs.id !== tok.slice(1)) return false;
        } else if (!this._attrToken(tok)) return false;
      }
      return true;
    }
    _attrToken(tok) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(tok);
      if (!m) return false;
      if (m[2] === undefined) return this.hasAttribute(m[1]);
      return this.getAttribute(m[1]) === m[2];
    }
    querySelector(sel) { return this._descendants().find((n) => n.matches(sel)) || null; }
    querySelectorAll(sel) { return this._descendants().filter((n) => n.matches(sel)); }
  }
  const root = new El('div', { id: 'app' });
  const keydownListeners = [];
  doc = {
    activeElement: null,
    body: root,
    _root: root,
    _keydownListeners: keydownListeners,
    getElementById: (id) => (root.attrs.id === id ? root : root.querySelector('#' + id)),
    querySelector: (sel) => (root.matches(sel) ? root : root.querySelector(sel)),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    contains: (n) => root.contains(n),
    addEventListener(type, fn) { if (type === 'keydown') keydownListeners.push(fn); },
    removeEventListener() {},
  };
  // Mimic app.js's wholesale `#app.innerHTML` swap: children are DETACHED.
  const wipe = () => { for (const c of root.children) c.parent = null; root.children = []; };
  return { El, root, doc, wipe };
}

function installDocument(doc) {
  const prev = globalThis.document;
  globalThis.document = doc;
  return () => {
    if (prev === undefined) delete globalThis.document;
    else globalThis.document = prev;
  };
}

function installLocalStorage(seed = {}) {
  const store = { ...seed };
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; },
  };
  return () => {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// BUG 1 — `?` must not have its repaint deferred by the typing guard
// ═══════════════════════════════════════════════════════════════════════════
//
// The LIVE shape: the palette is open, so focus sits in `#sa-palette-search`
// (A292 puts it there on every render while the palette is up) — a text input
// inside `#app`, i.e. exactly `_isTypingContext()`. `?` in that state is a
// request for the cheat-sheet (U3.4's own F-43 ruling). The branch flipped the
// state and called a bare `render()`; with `_lastDispatchAt` un-stamped and the
// last real dispatch >800 ms ago, `_shouldDeferForInteraction()` swallowed the
// paint. State moved, nothing appeared.
//
// FAILING-BEFORE: with `render()` in place of `_keyboardRender()`, the stamp
// assertion below fails — `_lastDispatchAtForTest()` stays at its module
// initial 0 while state.shortcutSheetOpen has already flipped to true, which is
// the divergence itself.

test('BUG 1 (F-43): `?` with the palette open stamps the TYPE-01 clock, so its repaint cannot be deferred', async () => {
  const app = await import(rendererUrl('app.js'));
  const { state } = await import(rendererUrl('state/index.js'));
  assert.equal(typeof app._globalKeydownForTest, 'function', 'app.js exports the REAL keyboard floor, not a copy of it');
  assert.equal(typeof app._lastDispatchAtForTest, 'function', 'app.js exposes the REAL clock the defer guard reads');

  const { El, root, doc } = makeDom();
  // The palette, painted, with focus parked in its own query input — the exact
  // live state, and a text-entry context by `_isTypingContext()`'s definition.
  const input = root.appendChild(new El('input', { id: 'sa-palette-search', type: 'text' }));
  doc.activeElement = input;
  // render() bails on its first line when there is no `#app` to paint into.
  // That is deliberate here: the stamp under test is written by
  // `_keyboardRender()` BEFORE it calls render(), and letting the real render
  // proceed would only drag the whole shell (window, IPC, covers) into a test
  // about one clock.
  root.attrs.id = 'app-absent-in-this-fixture';
  const restoreDoc = installDocument(doc);

  const before = app._lastDispatchAtForTest();
  const paletteBefore = { open: true, query: '', activeIndex: 0 };
  state.palette = paletteBefore;
  state.shortcutSheetOpen = false;

  let prevented = 0;
  const t0 = Date.now();
  try {
    app._globalKeydownForTest({ key: '?', metaKey: false, ctrlKey: false, preventDefault() { prevented += 1; } });
  } finally {
    restoreDoc();
  }

  assert.equal(prevented, 1, 'the branch claims the key rather than letting a literal "?" reach the input');
  assert.equal(state.shortcutSheetOpen, true, 'the sheet state flipped — this half always worked');
  assert.equal(state.palette, null, 'the sheet supersedes the palette (single-open invariant)');

  const stamped = app._lastDispatchAtForTest();
  assert.notEqual(stamped, before, 'the `?` branch must stamp the dispatch clock — an unstamped keyboard render is a deferrable render');
  assert.ok(stamped >= t0, 'the stamp is THIS keypress, not a leftover from an earlier one');
  // The guard's own arithmetic (app.js `_shouldDeferForInteraction`): a render
  // is deferred only when the last dispatch is more than 800 ms old.
  assert.ok(Date.now() - stamped <= 800, 'the guard would not defer a repaint issued now');

  state.palette = null;
  state.shortcutSheetOpen = false;
});

// ═══════════════════════════════════════════════════════════════════════════
// BUG 4 — the palette hands focus back to its opener
// ═══════════════════════════════════════════════════════════════════════════
//
// FAILING-BEFORE: `_paletteFocusEdge` / `_restorePaletteOpener` did not exist —
// no palette close path touched the overlay engine's opener identity at all, so
// focus fell to <body>. The first assertion in each row (the export check) is
// what fails against the pre-fix file.

test('BUG 4: the palette records its opener AS A SELECTOR and hands focus back after the close render', async () => {
  const app = await import(rendererUrl('app.js'));
  assert.equal(typeof app._paletteFocusEdge, 'function', 'app.js exports the REAL open/close edge detector render() calls');
  assert.equal(typeof app._restorePaletteOpener, 'function', 'app.js exports the REAL restore render() calls');

  const { El, root, doc, wipe } = makeDom();
  const restoreDoc = installDocument(doc);
  try {
    // Paint the shell with the palette CLOSED; the search capsule holds focus
    // (⌘K's most common opener, and the one with a stable id).
    const mount = (withPalette) => {
      wipe();
      const btn = root.appendChild(new El('button', { id: 'searchbtn', 'data-action': 'search' }));
      if (withPalette) {
        const dialog = root.appendChild(new El('div', { class: 'pal-dialog' }));
        const input = dialog.appendChild(new El('input', { id: 'sa-palette-search', type: 'text' }));
        doc.activeElement = input;
      } else {
        doc.activeElement = btn;
      }
      return btn;
    };

    const opener = mount(false);
    assert.equal(app._paletteFocusEdge(false), false, 'a closed palette staying closed is not a close edge');

    // OPEN. The capture must happen HERE, while the pre-palette focus still
    // exists — a render later and it is the palette input.
    assert.equal(app._paletteFocusEdge(true), false, 'opening is not the close edge');

    // Two further renders while the palette is up (every keystroke re-renders
    // it), each one detaching the node that held focus at open time.
    mount(true);
    mount(true);
    assert.equal(doc.contains(opener), false, 'the node focused at open time is genuinely detached — a stored NODE could not survive this');
    assert.ok(doc.activeElement && doc.activeElement.attrs.id === 'sa-palette-search', 'focus is inside the palette, as A292 asserts');

    // CLOSE (Escape / outside click / a verb result that stays on the route).
    mount(false);
    doc.activeElement = null; // what the wipe really leaves behind: <body>
    assert.equal(app._paletteFocusEdge(false), true, 'this render IS the close edge');
    assert.equal(app._restorePaletteOpener(), true, 'the opener is found again by selector');
    assert.ok(doc.activeElement, 'focus is not left on <body>');
    assert.equal(doc.activeElement.attrs.id, 'searchbtn', 'focus returned to the FRESH opener node, re-queried after the wipes');
  } finally {
    restoreDoc();
  }
});

test('BUG 4: an unrecordable opener falls back to the search capsule, never to <body>', async () => {
  const app = await import(rendererUrl('app.js'));
  const { El, root, doc } = makeDom();
  const restoreDoc = installDocument(doc);
  try {
    root.appendChild(new El('button', { id: 'searchbtn', 'data-action': 'search' }));
    // ⌘K pressed while focus sat on an anonymous node — openerSelectorFor()
    // honestly returns null rather than inventing a selector.
    const anon = root.appendChild(new El('div', {}));
    doc.activeElement = anon;
    app._paletteFocusEdge(true);
    doc.activeElement = null;
    assert.equal(app._paletteFocusEdge(false), true);
    assert.equal(app._restorePaletteOpener(), true, 'the fallback fires');
    assert.equal(doc.activeElement.attrs.id, 'searchbtn', 'the search capsule is the named fallback — the control that means "the palette lives here"');
  } finally {
    restoreDoc();
  }
});

test('BUG 4: render() actually calls both halves — the wiring, not just the mechanism', () => {
  const APP_JS = read('renderer', 'social', 'app.js');
  assert.match(
    APP_JS,
    /const _paletteClosing = _paletteFocusEdge\(!!\(state\.palette && state\.palette\.open\)\);/,
    'the edge detector runs inside render(), BEFORE the innerHTML swap destroys the opener',
  );
  // B-5 ROUND 2 widened this guard by one conjunct. The pin was:
  //   /if \(_paletteClosing && sameRoute\) _restorePaletteOpener\(\);/
  // and it is now `&& !state.shortcutSheetOpen` as well, because `?` over an
  // open palette is a HANDOFF, not a dismissal — restoring the palette's
  // opener there yanked focus off the `#sheet-title` the sheet had just taken.
  // Nothing about BUG 4's own contract is weakened: the two original conjuncts
  // are still both required, and the clean close-with-nothing-taking-its-place
  // path is exactly the path this line still serves.
  assert.match(
    APP_JS,
    /if \(_paletteClosing && sameRoute && !state\.shortcutSheetOpen\) _restorePaletteOpener\(\);/,
    'the restore runs inside applyRestore(), AFTER restoreFocus/moveFocusOnRouteChange, only when the close kept the user on the route, and never against an open sheet',
  );
  assert.match(
    APP_JS,
    /import \{ openerSelectorFor, restoreOpener \} from '\.\/core\/overlay-modality\.js';/,
    'the identity contract is the overlay engine\'s, not a second one',
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// BUG 2 — Pitching's keyboard sort, bound on the SHIPPING route
// ═══════════════════════════════════════════════════════════════════════════
//
// FAILING-BEFORE: driving screens/music/handlers.js's load() registered ZERO
// keydown listeners, because initPitchingKeyboard() was reachable only from
// screens/music/pitching/handlers.js's own load() — a route loader nothing on
// the Music route calls. The listener count assertion is the one that fails.

test('BUG 2 (F-07): the MUSIC route loader installs Pitching\'s sort-header keyboard contract', async () => {
  const { El, root, doc } = makeDom();
  const restoreDoc = installDocument(doc);
  const restoreLs = installLocalStorage();
  try {
    // The shim must be in place BEFORE the loader runs — initPitchingKeyboard
    // is guarded on `typeof document === 'undefined'`.
    const music = await import(rendererUrl('screens/music/handlers.js'));
    assert.equal(typeof music.load, 'function');
    assert.equal(doc._keydownListeners.length, 0, 'nothing is bound at import time');

    // Drive the REAL Music-route load path (not pitching/handlers.js's own
    // orphaned load()). No artist and no window.api: the loader may bail or
    // reject, which is fine — the binding is not allowed to depend on data.
    const state = { activeArtistId: null, musicSection: 'catalog', musicEntryPending: true };
    try { await music.load(state); } catch (_) { /* data path is not under test */ }

    assert.ok(doc._keydownListeners.length >= 1, 'the loader installs document keydown listeners');

    // …and one of them does the thing: Enter on a focused sort <th> inside
    // #pd-page activates it through the same click a mouse user would make.
    // Fanned out to EVERY listener the loader registered (Music also installs
    // its tablist key handler) — the count is not the claim, the behaviour is.
    const fire = (event) => { for (const fn of doc._keydownListeners) fn(event); };
    const page = root.appendChild(new El('div', { id: 'pd-page' }));
    const th = page.appendChild(new El('th', {
      'data-action': 'pitch-sort', 'data-key': 'adds', tabindex: '0', role: 'columnheader',
    }));
    doc.activeElement = th;
    let prevented = 0;
    fire({ key: 'Enter', preventDefault() { prevented += 1; } });
    assert.equal(th.clickCount, 1, 'Enter on the focused header mutates the sort by clicking it — one code path per gesture; before the fix nothing was listening and this stayed 0');
    assert.equal(prevented, 1, 'the key is claimed exactly once, so Enter does not also scroll/submit');

    // Scoped: the same key outside #pd-page is none of this listener's business.
    const stray = root.appendChild(new El('button', { 'data-action': 'something-else', tabindex: '0' }));
    doc.activeElement = stray;
    fire({ key: 'Enter', preventDefault() {} });
    assert.equal(stray.clickCount, 0, 'the listener never reaches outside this screen\'s own root');
  } finally {
    restoreLs();
    restoreDoc();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// BUG 3 — Appearance's FIRST cross-surface commit
// ═══════════════════════════════════════════════════════════════════════════
//
// The live sequence: Settings › Appearance renders (the section remembers the
// ctx it was handed), the appearance overlay is opened over it, ONE commit is
// made on the overlay. Live-QA's diagnostic was a marker on `.sn-inner` that
// SURVIVED the first commit and was gone after the second.
//
// ROOT CAUSE: `state._render` is installed onto `state` at boot, and dispatch
// hands handlers `state` itself — so an ACTION ctx can repaint. A RENDER ctx is
// buildCtx()'s output, which carried no `_render` at all. The section's memory
// was therefore un-fireable until the user clicked something on the Settings
// surface (which replaces the memory with `state`), which is precisely why
// commit #2 onward converged.
//
// FAILING-BEFORE: `buildCtx(state, …)._render` was `undefined`, so the first
// assertion below fails; and with the ctx-shaped fake the subscriber never
// fired, so the render count stayed 0.

test('BUG 3 (F-12): buildCtx() threads the repaint hook, so a RENDER-time ctx can schedule a later repaint', async () => {
  const { buildCtx } = await import(rendererUrl('ctx/build-ctx.js'));
  const { state } = await import(rendererUrl('state/index.js'));
  const { getScreenMeta } = await import(rendererUrl('core/screens.js'));
  await import(rendererUrl('screens/index.js'));

  const hook = () => {};
  const prev = state._render;
  state._render = hook;
  try {
    const ctx = buildCtx(state, {
      activeArtistInFlight: [],
      activeArtistCommentsInFlight: [],
      activeArtistPlatformsInFlight: [],
      recentRuns: [],
      platformRefreshingForArtist: {},
      artistName: null,
      activeArtistRefreshing: false,
      hasUmbrellaInFlight: false,
      hasUmbrellaComments: false,
    });
    assert.equal(ctx._render, hook, 'the boot hook reaches a render-time ctx');
  } finally {
    state._render = prev;
  }

  // …and the read is DECLARED, so the ctx-contract enforcement permits it.
  assert.ok(
    getScreenMeta('settings').ctxKeys.includes('_render'),
    "the settings screen declares '_render' — an undeclared read is a dead control by construction",
  );
});

test('BUG 3 (F-12): the FIRST commit made on the overlay repaints a Settings body that was only ever RENDERED', async () => {
  const restoreLs = installLocalStorage();
  const { El, root, doc } = makeDom();
  // documentElement + a matchMedia-free window: the appearance engine writes
  // CSS custom properties onto the root element when a commit is applied.
  const html = new El('html', {});
  html.style = { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' };
  html.classList = { add() {}, remove() {}, contains: () => false, toggle() {} };
  doc.documentElement = html;
  doc.head = root;
  doc.createElement = (tag) => new El(tag, {});
  const restoreDoc = installDocument(doc);
  try {
    const { renderAppearanceSection } = await import(rendererUrl('screens/settings/sections/appearance.js'));
    const { handleAppearanceAction } = await import(rendererUrl('components/appearance-panel.js'));
    const { buildCtx } = await import(rendererUrl('ctx/build-ctx.js'));
    const { state } = await import(rendererUrl('state/index.js'));

    let renders = 0;
    // THE REAL RENDER CTX — buildCtx()'s own output, not a hand-shaped stand-in.
    // This is the whole point of the row: the pre-fix ctx looked complete and
    // was simply missing the one hook the subscriber needed.
    state._render = () => { renders += 1; };
    const renderCtx = buildCtx(state, {
      activeArtistInFlight: [],
      activeArtistCommentsInFlight: [],
      activeArtistPlatformsInFlight: [],
      recentRuns: [],
      platformRefreshingForArtist: {},
      artistName: null,
      activeArtistRefreshing: false,
      hasUmbrellaInFlight: false,
      hasUmbrellaComments: false,
    });

    // 1 · the Settings body renders. This is the ONLY thing that has happened
    //     on this surface — nothing here has been clicked.
    const htmlOut = renderAppearanceSection(null, renderCtx);
    assert.equal(typeof htmlOut, 'string');
    assert.equal(renders, 0, 'rendering does not repaint anything by itself');

    // 2 · the overlay is opened over it and ONE commit is made there. This
    //     goes through the SAME single write path the overlay's own delegated
    //     listener calls — handleAppearanceAction, with the overlay's own
    //     `data-v` target shape.
    const committed = handleAppearanceAction({ dataset: { action: 'ap-theme', v: 'dark' } }, 'click');
    assert.equal(committed, true, 'the commit is a real write, not a no-op');

    // 3 · the FIRST commit — not the second — repaints the section.
    assert.equal(renders, 1, 'the first cross-surface commit converged; before the fix this stayed 0 and the stale row survived');

    // And it keeps converging, without stacking duplicate repaints.
    handleAppearanceAction({ dataset: { action: 'ap-theme', v: 'light' } }, 'click');
    assert.equal(renders, 2, 'every later commit converges too — exactly once each');

    // A preview (`input`) is still deliberately NOT a commit: a re-render
    // mid-drag destroys the range under the pointer.
    const rendersBeforePreview = renders;
    handleAppearanceAction({ dataset: { action: 'ap-accent-hue' }, value: '210' }, 'input');
    assert.equal(renders, rendersBeforePreview, 'a drag preview must not repaint the other surface');
    delete state._render;
  } finally {
    restoreDoc();
    restoreLs();
  }
});

test('BUG 3 (F-12): a ctx that cannot repaint never DEMOTES a remembered one that can', async () => {
  const restoreLs = installLocalStorage();
  const { El, root, doc } = makeDom();
  const html = new El('html', {});
  html.style = { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' };
  html.classList = { add() {}, remove() {}, contains: () => false, toggle() {} };
  doc.documentElement = html;
  doc.head = root;
  doc.createElement = (tag) => new El(tag, {});
  const restoreDoc = installDocument(doc);
  try {
    const { renderAppearanceSection } = await import(rendererUrl('screens/settings/sections/appearance.js'));
    const { handleAppearanceAction } = await import(rendererUrl('components/appearance-panel.js'));

    let renders = 0;
    renderAppearanceSection(null, { settingsDisc: {}, _render: () => { renders += 1; } });
    // A later render hands back a hookless ctx (the pre-fix shape, or a screen
    // rendered before boot installed the hook). It must not blind the channel.
    renderAppearanceSection(null, { settingsDisc: {} });
    handleAppearanceAction({ dataset: { action: 'ap-theme', v: 'dark' } }, 'click');
    assert.equal(renders, 1, 'the working hook survived a hookless render');
  } finally {
    restoreDoc();
    restoreLs();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// FINDING 7 — onboarding's Connections deep link
// ═══════════════════════════════════════════════════════════════════════════

test('FINDING 7: onboarding step 2 deep-links to the connections ROUTE, not a Settings section that no longer exists', async () => {
  const { isSettingsSection } = await import(rendererUrl('screens/settings/rail.js'));
  assert.equal(isSettingsSection('connections'), false, 'the premise: connections is not a Settings section any more');

  const ADAPTER = read('renderer', 'social', 'screens', 'onboarding', 'adapter.js');
  assert.ok(
    !/section: 'connections'/.test(ADAPTER),
    'no step may still point at a Settings section id that isSettingsSection() rejects',
  );
  assert.match(ADAPTER, /label: 'Open Connections', action: 'route', route: 'connections'/);
  assert.match(ADAPTER, /label: 'Manage connections', action: 'route', route: 'connections'/);
});

// ═══════════════════════════════════════════════════════════════════════════
// FINDING 8 — Diagnostics subtitle
// ═══════════════════════════════════════════════════════════════════════════

test('FINDING 8: the Diagnostics subtitle names paired devices, not the internal word "fleet"', async () => {
  const DIAG = read('renderer', 'social', 'screens', 'settings', 'sections', 'diagnostics.js');
  const sub = /sub: '([^']*)'/.exec(DIAG);
  assert.ok(sub, 'the section still has a subtitle');
  // 2026-09-25 optimize-16 w1a: the build panel's question subtitle (the
  // probe bands are deleted — DESIGN-1.6 §5.9).
  assert.equal(sub[1], 'Which version is this Mac running?');
  assert.ok(!/fleet/.test(sub[1]), 'internal jargon must not reach customer copy');
});

// ═══════════════════════════════════════════════════════════════════════════
// NEW-1 / NEW-2 (Wave 5 exit gate, round 2) — the palette's ARROW KEYS
// ═══════════════════════════════════════════════════════════════════════════
//
// The same class as BUG 1 above, one branch further down the same handler, and
// missed by round 1 because BUG 1's fix was applied to the `?` branch alone.
//
// LIVE SHAPE. ⌘K opens the palette; A292 parks focus in `#sa-palette-search`
// on every render while it is up. That input is a text field inside `#app`, so
// `_isTypingContext()` (app.js:964) is true for the ENTIRE life of the
// surface. The ArrowUp/ArrowDown branch (app.js:3580) mutated
// `state.palette.activeIndex` and then called a bare `render()`. With the last
// real dispatch more than 800 ms old — i.e. any user who reads the list before
// pressing a key — `_shouldDeferForInteraction()` (app.js:989-993) swallowed
// the repaint. The index moved and the screen did not: the highlight sat still
// under the arrow keys.
//
// NEW-2 is the accessibility half of the same swallow, and it is why this is
// not merely cosmetic. command-palette.js computes `activeIndex` and `activeId`
// AT RENDER TIME (:277, :289) and writes them into the input's
// `aria-activedescendant` and each row's `aria-selected`. A deferred render
// therefore leaves a screen reader announcing the OLD row while Enter would run
// the new one — the two disagree until something else happens to repaint.
//
// FAILING-BEFORE: with `render()` in place of `_keyboardRender()` on the arrow
// branch, `_lastDispatchAtForTest()` stays where it was while
// `state.palette.activeIndex` has already moved — the divergence itself, and
// exactly the shape BUG 1's assertion uses.

test('NEW-1: an ArrowDown in the open palette stamps the TYPE-01 clock, so its repaint cannot be deferred', async (t) => {
  const app = await import(rendererUrl('app.js'));
  const { state } = await import(rendererUrl('state/index.js'));
  const { paletteResults } = await import(rendererUrl('components/command-palette.js'));

  const { El, root, doc } = makeDom();
  // Focus parked in the palette's own query box — a text-entry context by
  // `_isTypingContext()`'s definition, which is the precondition of the bug.
  const input = root.appendChild(new El('input', { id: 'sa-palette-search', type: 'text' }));
  doc.activeElement = input;
  root.attrs.id = 'app-absent-in-this-fixture';   // render() bails; the clock is what is under test
  const restoreDoc = installDocument(doc);

  const before = app._lastDispatchAtForTest();
  // 2026-09-27 optimize-16 cmdk: the empty palette lists Suggested questions
  // for the ACTIVE ARTIST (no "Go to" head any more), so the fixture has one.
  const prevArtist = state.activeArtistId; const prevWs = state.workspace;
  t.after(() => { state.activeArtistId = prevArtist; state.workspace = prevWs; });
  state.activeArtistId = 'a1';
  state.workspace = { ...(prevWs || {}), artists: [{ id: 'a1', name: 'Elias Thorne' }] };
  state.palette = { open: true, query: '', activeIndex: 0 };
  state.shortcutSheetOpen = false;
  const results = paletteResults(state);
  assert.ok(results.length > 1, 'the fixture must offer somewhere to navigate TO');

  let prevented = 0;
  const t0 = Date.now();
  try {
    app._globalKeydownForTest({ key: 'ArrowDown', metaKey: false, ctrlKey: false, preventDefault() { prevented += 1; } });
  } finally {
    restoreDoc();
  }

  assert.equal(prevented, 1, 'the palette claims its own navigation keys');
  assert.equal(state.palette.activeIndex, 1, 'the index moved — this half always worked');

  const stamped = app._lastDispatchAtForTest();
  assert.notEqual(stamped, before, 'the arrow branch must stamp the dispatch clock — an unstamped keyboard render is a deferrable render');
  assert.ok(stamped >= t0, 'the stamp is THIS keypress, not a leftover from an earlier one');
  assert.ok(Date.now() - stamped <= 800, 'the guard would not defer a repaint issued now');

  state.palette = null;
});

test('NEW-1: every navigation key the palette block claims goes through the stamping render', () => {
  // The palette block owns exactly three keys besides its typing fall-through.
  // Escape and Enter were already covered (`_keyboardRender()` and a real row
  // `.click()` dispatch); this pins that the arrow branch joined them and that
  // no bare `render()` survives anywhere in the block. It also pins that the
  // block grew no Home/End/PageUp/PageDown branch behind this gate's back — if
  // one is ever added it must arrive with the same stamp, and this assertion
  // is what forces that conversation.
  const APP_JS = read('renderer', 'social', 'app.js');
  const code = APP_JS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  // Anchored AFTER the `?` branch: the same predicate also opens applyRestore's
  // A292 focus block near the top of render(), and a plain indexOf would slice
  // two thousand unrelated lines into the "block".
  const qBranch = code.indexOf("if (event.key === '?'");
  assert.ok(qBranch > 0, 'the `?` branch must still precede the palette keyboard floor');
  const start = code.indexOf('if (state.palette && state.palette.open) {', qBranch);
  assert.ok(start > qBranch, 'the palette keyboard floor must still exist');
  const end = code.indexOf("if (event.key === 'Escape' && state.shortcutSheetOpen)", start);
  assert.ok(end > start, 'the block must still be bounded by the sheet\'s own Escape branch');
  const block = code.slice(start, end);

  assert.ok(/ArrowDown/.test(block) && /ArrowUp/.test(block), 'the arrow branch is in this block');
  assert.ok(
    !/(^|[^_\w])render\(\);/.test(block),
    'NO bare render() may survive in the palette keyboard block — every branch here is user-initiated'
  );
  // U-LC1 RESCUE (live-QA send-back 2026-08-24). There are now TWO stamping
  // helpers, and the invariant this assertion protects is unchanged: every
  // repaint issued from this block stamps `_lastDispatchAt` so the TYPE-01
  // guard can never defer it. `_keyboardRender()` is the full-app render, kept
  // for the paths that CLOSE the palette (they need the transient family's
  // exit travel, the opener restore and the shell underneath).
  // `_palettePaint()` is its palette-scoped sibling — same stamp, first line of
  // its body — used by the paths that leave the palette OPEN, because a
  // keystroke, an arrow step or a ⌘N scope change never needed the whole app
  // rebuilt and paying for one cost 85-120ms per keystroke live. The count is
  // asserted across BOTH, so a future branch that renders through neither is
  // still caught.
  const APP_CODE_ALL = code;
  assert.match(APP_CODE_ALL, /function _palettePaint\(\) \{\n\s*_lastDispatchAt = Date\.now\(\);/,
    '_palettePaint stamps the TYPE-01 clock on its first line, exactly like _keyboardRender');
  const stamped = (block.match(/_keyboardRender\(\);/g) || []).length
    + (block.match(/_palettePaint\(\);/g) || []).length;
  assert.equal(
    stamped, 4,
    'Escape (both outcomes), the ⌘1..⌘4 scope branch and the arrow branch all render through a stamping helper'
  );
  for (const k of ['Home', 'End', 'PageUp', 'PageDown']) {
    assert.ok(
      !new RegExp(`'${k}'`).test(block),
      `the palette block grew a ${k} branch; it must render through _keyboardRender() too — see NEW-1`
    );
  }
});

// NEW-2 is a CORRECTNESS pin on the RENDERED STRING, and — as live-QA then
// proved — the string is NOT the whole story. Read the companion pin below
// before trusting this one on its own.
//
// It calls commandPaletteHtml() directly, so it asserts what the next paint
// would announce and passes against the pre-fix file too. That is the honest
// shape: the render-time computation was never wrong; NEW-1's swallowed
// repaint was what stopped it reaching the screen.
test('NEW-2: aria-activedescendant and aria-selected track the active row on EVERY arrow step', async (t) => {
  const app = await import(rendererUrl('app.js'));
  const { state } = await import(rendererUrl('state/index.js'));
  const { commandPaletteHtml, paletteResults } = await import(rendererUrl('components/command-palette.js'));

  const { El, root, doc } = makeDom();
  const input = root.appendChild(new El('input', { id: 'sa-palette-search', type: 'text' }));
  doc.activeElement = input;
  root.attrs.id = 'app-absent-in-this-fixture';
  const restoreDoc = installDocument(doc);

  // 2026-09-27 optimize-16 cmdk: the empty palette lists Suggested questions
  // for the ACTIVE ARTIST (no "Go to" head any more), so the fixture has one.
  const prevArtist = state.activeArtistId; const prevWs = state.workspace;
  t.after(() => { state.activeArtistId = prevArtist; state.workspace = prevWs; });
  state.activeArtistId = 'a1';
  state.workspace = { ...(prevWs || {}), artists: [{ id: 'a1', name: 'Elias Thorne' }] };
  state.palette = { open: true, query: '', activeIndex: 0 };
  state.shortcutSheetOpen = false;
  const total = paletteResults(state).length;
  assert.ok(total > 2, 'the fixture must offer several rows');

  const press = (key) => app._globalKeydownForTest({ key, metaKey: false, ctrlKey: false, preventDefault() {} });

  // What the NEXT paint would put on screen, given the state the handler left.
  const announced = () => {
    const html = commandPaletteHtml(state);
    const ad = /aria-activedescendant="([^"]*)"/.exec(html);
    assert.ok(ad, 'the combobox input must still declare aria-activedescendant');
    const selected = [...html.matchAll(/id="(pal-opt-\d+)"\s*\n?\s*aria-selected="true"/g)].map((m) => m[1]);
    return { activedescendant: ad[1], selected };
  };

  try {
    for (const step of [1, 2, 3]) {
      press('ArrowDown');
      assert.equal(state.palette.activeIndex, Math.min(step, total - 1), `ArrowDown ${step} moved the index`);
      const a = announced();
      assert.equal(
        a.activedescendant, `pal-opt-${state.palette.activeIndex}`,
        'aria-activedescendant is recomputed at render time and names the row Enter would run'
      );
      assert.deepEqual(
        a.selected, [`pal-opt-${state.palette.activeIndex}`],
        'exactly ONE row carries aria-selected="true", and it is that same row'
      );
    }
    press('ArrowUp');
    const a = announced();
    assert.equal(a.activedescendant, `pal-opt-${state.palette.activeIndex}`, 'and on the way back up');
    assert.deepEqual(a.selected, [`pal-opt-${state.palette.activeIndex}`]);

    // The floor: ArrowUp at row 0 stays at row 0 and still announces it.
    state.palette = { ...state.palette, activeIndex: 0 };
    press('ArrowUp');
    assert.equal(state.palette.activeIndex, 0, 'the top of the list is a floor, not a wrap');
    assert.equal(announced().activedescendant, 'pal-opt-0');
  } finally {
    restoreDoc();
    state.palette = null;
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// NEW-2 ROUND 2 — THE STRING IS NOT THE LIVE DOM (island-swap trap)
// ═══════════════════════════════════════════════════════════════════════════
//
// LIVE-QA FINDING. The pin above is green and the attribute STILL never
// changed on screen. `commandPaletteHtml()` emits the right
// `aria-activedescendant` (command-palette.js:315) into the fresh string, but
// the focus island (core/islands.js:664-668) then replaces the freshly-parsed
// input with the PARKED LIVE NODE — on purpose, so the query text, caret and
// selection survive the render. The parked node keeps every attribute it was
// rendered with when focus first landed on it, so the fresh string's attribute
// is discarded along with the fresh node.
//
// The live proof was a MutationObserver on the input: ZERO mutations across an
// arrow step, while a JS property tagged onto the node survived the render —
// same node, stale attributes. This is the repo's own "test stub became the
// spec" class: a test that asserts the value a module RETURNS cannot see a
// consumer that throws that value away.
//
// So for any ARIA that must track state on a focused island node, the live
// node is the authority and something must write it imperatively. This row
// pins that such a writer exists, that it sits on the per-render path, and
// that it is not gated behind the "focus is elsewhere" branch — because a user
// arrowing through results has focus INSIDE the dialog, which is exactly when
// the attribute has to keep moving.

test('NEW-2 r2: an IMPERATIVE writer sets aria-activedescendant on the LIVE input, every render', () => {
  const APP_JS = read('renderer', 'social', 'app.js');
  const code = APP_JS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

  // The palette focus-assert block inside applyRestore — the one place that
  // runs on the synchronous restore AND on every double-rAF replay.
  const start = code.indexOf('if (state.palette && state.palette.open) {');
  assert.ok(start > 0, "render()'s applyRestore must still carry the palette focus block");
  const end = code.indexOf('if (state.shortcutSheetOpen) {', start);
  assert.ok(end > start, 'the sheet block still bounds it');
  const block = code.slice(start, end);

  assert.match(
    block,
    /setAttribute\('aria-activedescendant', row\.id\)/,
    'the LIVE input must be written imperatively — the rendered string is discarded by the focus island',
  );
  assert.match(block, /removeAttribute\('aria-activedescendant'\)/, 'and cleared when there is no active row');
  assert.match(block, /state\.palette\.activeIndex/, 'the id comes from the same state the highlight comes from');
  assert.match(block, /pal-opt-\$\{/, 'and it is the row-id convention command-palette.js emits');

  // NOT gated behind `!inDialog`. That branch exists to avoid stealing focus
  // that is already in the dialog; the attribute write must happen precisely
  // THEN. Slice from the end of the focus-steal guard to the end of the block
  // and require the writer to live there.
  const guard = block.indexOf('if (!inDialog) {');
  assert.ok(guard > 0, 'the focus-steal guard is still there');
  const guardEnd = block.indexOf('\n        }', guard);
  assert.ok(guardEnd > guard);
  assert.ok(
    block.slice(guardEnd).includes("setAttribute('aria-activedescendant'"),
    'the attribute writer must sit OUTSIDE the !inDialog guard — arrowing happens with focus inside the dialog',
  );

  // It runs on the per-render path, not from a one-shot hotkey handler.
  const applyStart = code.indexOf('const applyRestore = ');
  const applyEnd = code.indexOf('applyRestore();', applyStart);
  assert.ok(applyStart > 0 && applyEnd > applyStart);
  assert.ok(
    start > applyStart && start < applyEnd,
    'the writer lives INSIDE applyRestore, so it fires on the synchronous restore and on every rAF replay',
  );

  // And the fix stayed out of the island engine, per the send-back's ruling.
  const ISLANDS = read('renderer', 'social', 'core', 'islands.js');
  assert.ok(
    !/aria-activedescendant/.test(ISLANDS),
    'core/islands.js must not grow a generic attribute-sync — unknown blast radius across every focused field',
  );
});
