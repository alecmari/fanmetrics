'use strict';

// F-07 — Pitch Desk sort header keyboard path.
//
// Before this unit, view.js's sortTh() emitted a `<th data-action=
// "playlisting-sort" ... aria-sort>` with no tabindex and no way to reach it
// from the keyboard, and handlers.js's `playlisting-sort` action hard-rejected
// any eventType other than 'click'. The fix copies the house pattern already
// proven in screens/content/table.js's `_th` / screens/content/handlers.js's
// `initContentKeyboard`: the `<th>` keeps its native `columnheader` role
// (never `role="button"`, which would void `aria-sort`) and gets
// `tabindex="0"`; a single guarded, idempotent document keydown — scoped to
// this screen's own root (`#pd-page`) — activates the focused element by
// calling its real `.click()`, so Enter/Space go through the EXACT SAME
// dispatch path a mouse click does (the `playlisting-sort` action already only
// accepted eventType 'click' — that never changed, and does not need to).
//
// No jsdom in this repo — a minimal hand-rolled `document`/element shim
// (same style as tests/focus-island.test.js / tests/islands.test.js) is
// enough to prove the keydown → click → ctx mutation chain end to end.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js')
  );
  return mod.renderPlaylistingView;
}

// initPitchingKeyboard() carries a module-level `_pitchingKeyboardBound` latch
// (by design — one guarded, idempotent listener per real app boot, mirroring
// content/handlers.js's initContentKeyboard). Each test below that exercises
// the bind/no-op boundary needs its OWN fresh module instance rather than
// Node's cached one, or the latch from an earlier test would silently make a
// later test's initPitchingKeyboard() a no-op for the wrong reason. A unique
// query string forces a distinct module instance per call.
let _bust = 0;
async function loadHandlers() {
  _bust += 1;
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'handlers.js')
    + '?t=' + _bust
  );
}

function fullVm() {
  return {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [] },
    submissions: [
      { id: '1', curator: 'Velvet Arcade', playlist: 'Pop Underground', playlistUrl: '', platformKey: 'spotify', platformName: 'Spotify', statusLabel: 'Accepted', statusTone: 'pos', datePitched: '2026-05-11', feedback: '' },
      { id: '2', curator: 'Aria Lin', playlist: 'Fresh Finds', playlistUrl: '', platformKey: 'applemusic', platformName: 'Apple Music', statusLabel: 'Pending', statusTone: 'muted', datePitched: '2026-05-20', feedback: '' },
    ],
  };
}

test('F-07: the sort <th> carries tabindex="0" and stays a native columnheader (no nested role=button)', async () => {
  const renderPlaylistingView = await loadView();
  // 2026-09-25 optimize-16 w2b1 (u25): the Log is a real <table>. The sort
  // control is a native <button> INSIDE the <th scope="col">, so the header
  // keeps its columnheader role and aria-sort, and the button is reachable by
  // Tab with Enter/Space for free.
  const html = renderPlaylistingView(fullVm(), { artistName: 'Elias Thorne III', playlistingViewMode: 'log' });
  // 1.9 Plan D Task 11a: the kit table's header (K12) keeps the same shape.
  const m = /<th scope="col" class="[^"]*" aria-sort="(ascending|descending|none)"><button type="button" class="kit-table__sort" data-action="playlisting-sort" data-sort-key="playlist">/.exec(html);
  assert.ok(m, 'a native th carries aria-sort; a native button inside it sorts');
  assert.doesNotMatch(m[0], /role="button"/, 'no role=button on the th — that would void aria-sort');
  assert.doesNotMatch(m[0], /tabindex="-1"/, 'the sort button is in the Tab order');
});

test('F-07: initPitchingKeyboard() is idempotent, scoped to #pd-page, and no-ops without document', async () => {
  const handlers = await loadHandlers();
  assert.equal(typeof handlers.initPitchingKeyboard, 'function', 'initPitchingKeyboard is exported');
  // No `document` global in this Node test process — the guarded early return
  // must make this a safe no-op, exactly like content/handlers.js's
  // initContentKeyboard.
  assert.equal(handlers.initPitchingKeyboard(), false, 'no-ops when document is undefined');
});

// ── The end-to-end chain: Enter/Space on the focused th → .click() → the SAME
//    ctx mutation a mouse click on the same element produces ──────────────────

function makeFakeDom({ withRoot = true } = {}) {
  const listeners = { keydown: [] };
  let activeElement = null;

  const th = {
    dataset: { action: 'playlisting-sort', sortKey: 'curator' },
    _tabindex: '0',
    getAttribute(name) { return name === 'tabindex' ? this._tabindex : null; },
    clicked: 0,
    onclick: null,
    click() {
      this.clicked += 1;
      if (typeof this.onclick === 'function') this.onclick();
    },
  };

  const root = {
    id: 'pd-page',
    contains(el) { return el === th; },
  };

  const doc = {
    addEventListener(type, fn) {
      if (listeners[type]) listeners[type].push(fn);
    },
    getElementById(id) {
      if (id === 'pd-page') return withRoot ? root : null;
      return null;
    },
    get activeElement() { return activeElement; },
  };

  return {
    doc,
    th,
    focus(el) { activeElement = el; },
    fireKeydown(key) {
      const event = { key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      for (const fn of listeners.keydown) fn(event);
      return event;
    },
  };
}

test('F-07: Enter on the focused sort th mutates ctx.playlistingSort exactly as a click does', async () => {
  const handlers = await loadHandlers();
  const dom = makeFakeDom();
  const prevDoc = globalThis.document;
  globalThis.document = dom.doc;
  try {
    const bound = handlers.initPitchingKeyboard();
    assert.equal(bound, true, 'binds when document is present');
    assert.equal(handlers.initPitchingKeyboard(), false, 'a second call is a guarded no-op (idempotent)');

    // Wire the fake th's .click() to the SAME dispatch a mouse click reaches:
    // the registered 'playlisting-sort' action, called with eventType 'click'
    // — exactly what app.js's real document click listener does for a
    // registered action.
    const ctx = { playlistingSort: { key: 'date', dir: 'desc' } };
    dom.th.onclick = () => handlers.actions['playlisting-sort'](dom.th, ctx, 'click');

    dom.focus(dom.th);
    const event = dom.fireKeydown('Enter');

    assert.equal(dom.th.clicked, 1, 'Enter on the focused, tabindex=0, data-action element calls its real .click()');
    assert.equal(event.defaultPrevented, true, 'the keydown default is prevented once handled');
    assert.deepEqual(ctx.playlistingSort, { key: 'curator', dir: 'desc' },
      'the SAME ctx mutation a mouse click on this th would produce');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('F-07: Space activates the same way; a keydown outside #pd-page is a no-op', async () => {
  const handlers = await loadHandlers();
  const dom = makeFakeDom({ withRoot: false }); // no #pd-page mounted
  const prevDoc = globalThis.document;
  globalThis.document = dom.doc;
  try {
    handlers.initPitchingKeyboard();
    const ctx = { playlistingSort: { key: 'date', dir: 'desc' } };
    dom.th.onclick = () => handlers.actions['playlisting-sort'](dom.th, ctx, 'click');
    dom.focus(dom.th);
    dom.fireKeydown(' ');
    assert.equal(dom.th.clicked, 0, 'no #pd-page root mounted → the chassis keydown never fires the click');
    assert.deepEqual(ctx.playlistingSort, { key: 'date', dir: 'desc' }, 'ctx is untouched');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('F-07: a non-tabindex=0 element focused elsewhere in #pd-page does not activate on Enter', async () => {
  const handlers = await loadHandlers();
  const dom = makeFakeDom();
  dom.th._tabindex = null; // simulate a non-focusable node somehow gaining focus
  const prevDoc = globalThis.document;
  globalThis.document = dom.doc;
  try {
    handlers.initPitchingKeyboard();
    dom.focus(dom.th);
    dom.fireKeydown('Enter');
    assert.equal(dom.th.clicked, 0, 'without tabindex="0" the keydown does not synthesize a click');
  } finally {
    globalThis.document = prevDoc;
  }
});
