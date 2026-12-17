'use strict';

// escape-single-consume.test.js — B7
//
// TWO LISTENERS, ONE KEYPRESS. core/toast.js's confirm dialog mounts outside
// #app, at `#sa-confirm-root` on document.body, and registers its OWN
// document-level keydown listener for the lifetime of the dialog. app.js's
// `_globalKeydown` is a second listener on the same event, and it is where the
// whole Escape ladder lives (palette → `?` sheet → Meeting Mode → topbar
// popovers → modals → drawers → Lens → Journal).
//
// So one Escape ran both. A confirm opened from inside a drawer closed ITSELF
// from its own listener, and the ladder then found the drawer still open and
// closed that too — the user pressed Escape once and watched the question and
// the thing it was asking about both vanish.
//
// The dialog sits at z-index 4500 (95-toast.css), above the command palette,
// above Meeting Mode, above everything the ladder knows about. "Whatever is on
// top consumes Escape first" is the rule the Meeting Mode and Journal branches
// already state; this applies it to the one surface that was never a branch.
//
// FAILING-BEFORE: `_liveConfirmDialogForTest` did not exist and `_globalKeydown`
// had no confirm guard at all, so the third test below — one Escape, one
// surface closed — closed the overlay underneath as well.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

/** The smallest document that can answer the predicate honestly. */
function makeDoc() {
  const mk = (cls) => {
    const classes = new Set(String(cls || '').split(/\s+/).filter(Boolean));
    return {
      classList: {
        contains: (c) => classes.has(c),
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
      },
    };
  };
  const byId = new Map();
  return {
    mk,
    doc: {
      getElementById: (id) => byId.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}, removeEventListener() {},
      body: { children: [] },
      activeElement: null,
    },
    mount(id, children) {
      byId.set(id, { id, children });
    },
    unmount(id) { byId.delete(id); },
  };
}

function withDocument(doc, fn) {
  const prev = globalThis.document;
  globalThis.document = doc;
  try { return fn(); } finally {
    if (prev === undefined) delete globalThis.document; else globalThis.document = prev;
  }
}

test('B7 · the predicate is TRUE only while a confirm dialog is genuinely up', async () => {
  const app = await import(rendererUrl('app.js'));
  assert.equal(typeof app._liveConfirmDialogForTest, 'function',
    'app.js exposes the REAL predicate the Escape ladder consults, not a copy of it');

  const env = makeDoc();

  // 1 · nothing mounted at all — the ordinary case, every keypress in the app.
  assert.equal(withDocument(env.doc, app._liveConfirmDialogForTest), false,
    'no confirm root: the ladder runs normally');

  // 2 · the ROOT exists but holds no backdrop. This is the state the app spends
  //     most of its life in: _ensureConfirmRoot creates the container ONCE and
  //     keeps it forever, so "the root exists" says nothing about whether a
  //     dialog is open. A guard that tested for the root would have disabled
  //     Escape permanently after the first confirm of the session.
  env.mount('sa-confirm-root', []);
  assert.equal(withDocument(env.doc, app._liveConfirmDialogForTest), false,
    'an EMPTY confirm root does not claim Escape');

  // 3 · a live dialog.
  const backdrop = env.mk('sa-confirm-backdrop');
  env.mount('sa-confirm-root', [backdrop]);
  assert.equal(withDocument(env.doc, app._liveConfirmDialogForTest), true,
    'a mounted backdrop claims Escape');

  // 4 · the dialog is closing. `is-out` is stamped on close and the node stays
  //     in the DOM for up to 350ms while its exit transition runs. A second
  //     Escape in that window belongs to whatever is underneath.
  backdrop.classList.add('is-out');
  assert.equal(withDocument(env.doc, app._liveConfirmDialogForTest), false,
    'a dialog on its way out has already given up the key');
});

test('B7 · the guard is the FIRST thing the keyboard floor does', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'app.js'), 'utf8');

  const body = /function _globalKeydown\(event\) \{([\s\S]*?)\n\}/.exec(src);
  assert.ok(body, '_globalKeydown exists');

  const guardAt = body[1].indexOf('_liveConfirmDialog()');
  assert.ok(guardAt >= 0, 'the keyboard floor consults the confirm guard');

  // It must outrank ⌘K too. A confirm is a modal question; opening the command
  // palette over it is the same defect wearing a different key.
  const cmdKAt = body[1].indexOf("event.key === 'k'");
  assert.ok(cmdKAt >= 0, 'the palette hotkey branch is in this function');
  assert.ok(guardAt < cmdKAt,
    'the confirm guard runs BEFORE the palette hotkey — the dialog is on top of everything');

  // …and before every Escape branch in the ladder.
  const firstEscapeAt = body[1].indexOf("event.key === 'Escape'");
  assert.ok(firstEscapeAt >= 0, 'the ladder is in this function');
  assert.ok(guardAt < firstEscapeAt, 'and before the first Escape branch');
});

test('B7 · ONE Escape closes ONLY the confirm — the overlay underneath survives', async () => {
  const app = await import(rendererUrl('app.js'));
  const { state } = await import(rendererUrl('state/index.js'));

  const env = makeDoc();
  const backdrop = env.mk('sa-confirm-backdrop');
  env.mount('sa-confirm-root', [backdrop]);

  // An overlay is open underneath — the `?` sheet, which is the ladder's very
  // first Escape branch and therefore the strictest witness available: if the
  // guard leaks at all, this is what it closes.
  state.shortcutSheetOpen = true;
  state.palette = null;

  let prevented = 0;
  withDocument(env.doc, () => {
    app._globalKeydownForTest({ key: 'Escape', metaKey: false, ctrlKey: false, preventDefault() { prevented += 1; } });
  });

  assert.equal(state.shortcutSheetOpen, true,
    'the overlay underneath is UNTOUCHED — the confirm dialog consumed the keypress through its own listener');
  assert.equal(prevented, 0,
    'and the ladder did not claim the key either: it returned before doing anything at all');

  // Now the dialog is gone. The SAME keypress must reach the ladder — a guard
  // that only ever swallows is a keyboard floor that stopped working.
  env.unmount('sa-confirm-root');
  withDocument(env.doc, () => {
    app._globalKeydownForTest({ key: 'Escape', metaKey: false, ctrlKey: false, preventDefault() { prevented += 1; } });
  });
  assert.equal(state.shortcutSheetOpen, false,
    'with the dialog dismissed, the next Escape closes the overlay as it always did');

  state.shortcutSheetOpen = false;
});
