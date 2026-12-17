'use strict';

// tests/r19-d-shared-undo-rules.test.js — 1.9 Plan D, Group 0, Task 17 (and
// its third-pass amendment): the undo rules. One place says a refused undo
// (core/undo-stack.js undoLast, decision 51); ⌘Z and the Edit menu's "Undo
// Last Change" do nothing behind an open sheet (hasModalLayer, decision 52);
// ⌘Z never skips to an older change when the newest one can no longer be
// undone; the toast's own Undo and the 'undo-last' button name their entry.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const SRC = (rel) => fs.readFileSync(path.join(SOCIAL, rel), 'utf8');

const toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);

let U;
let FL;
test.before(async () => {
  U = await import(url('core', 'undo-stack.js'));
  FL = await import(url('core', 'focus-layers.js'));
});
test.beforeEach(() => { U.clearUndo(); FL.__resetFocusLayersForTest(); toasts.length = 0; });

const BODY = { tagName: 'BODY', isContentEditable: false };
const SHEET = { tagName: 'DIV', isContentEditable: false, contains: () => false };
const POP = { tagName: 'DIV', isContentEditable: false, contains: () => false };
function cmdZ(target) {
  const ev = { key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target, defaultPrevented: false };
  ev.preventDefault = () => { ev.defaultPrevented = true; };
  return ev;
}
const tick = () => new Promise((r) => setImmediate(r));
const DEAD = 'That change can’t be undone any more. Nothing changed.';
const NEWER = 'Undo the newer change first.';

// ── Task 17: one place for refusals ────────────────────────────────────────
test('a refused undo shows its own reason once, and the default line has no em dash', async () => {
  U.pushUndo({ label: 'Imported 212 days', undo: async () => ({ ok: false, reason: 'Not undone: you corrected 2 days after the import.' }) });
  assert.deepEqual(await U.undoLast(), { ok: false, label: 'Imported 212 days', reason: 'Not undone: you corrected 2 days after the import.' });
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: you corrected 2 days after the import.']]);
  U.pushUndo({ label: 'x', undo: async () => false });
  assert.deepEqual(await U.undoLast(), { ok: false, label: 'x', reason: null });
  assert.equal(toasts.at(-1).text, 'Couldn’t undo. Nothing changed.');
  assert.equal(toasts.length, 2, 'one toast per refusal');
  assert.doesNotMatch(SRC('core/undo-stack.js'), /'[^'\n]*—[^'\n]*'/); // no em dash in a string the app shows (comments keep theirs)
});

test('a reason that is empty or not a string falls back to the default line', async () => {
  for (const r of [{ ok: false, reason: '' }, { ok: false, reason: '   ' }, { ok: false, reason: 42 }, { ok: false, reason: null }]) {
    toasts.length = 0;
    U.pushUndo({ label: 'x', undo: async () => r });
    assert.deepEqual(await U.undoLast(), { ok: false, label: 'x', reason: null }, JSON.stringify(r));
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Couldn’t undo. Nothing changed.']]);
  }
});

test('a refused undo drops its entry: the older change is not run in its place', async () => {
  const ran = [];
  U.pushUndo({ label: 'older', undo: async () => { ran.push('older'); return true; } });
  U.pushUndo({ label: 'newer', undo: async () => { ran.push('newer'); return { ok: false, reason: 'Not undone: the file moved.' }; } });
  assert.deepEqual(await U.undoLast(), { ok: false, label: 'newer', reason: 'Not undone: the file moved.' });
  assert.deepEqual(ran, ['newer']);
  assert.equal(toasts.length, 1);
  assert.equal(U.canUndo(), true, 'the older one is now the newest and live');
});

test('a success returns reason null and shows nothing from the stack', async () => {
  U.pushUndo({ label: 'ok', undo: async () => ({ ok: true, reason: 'ignored' }) });
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'ok', reason: null });
  assert.deepEqual(toasts, []);
});

// ── decision 52: no undo behind an open sheet ──────────────────────────────
test('⌘Z does nothing while a non-confirm modal layer is open, and works again after', async () => {
  let ran = 0; U.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  const id = FL.pushLayer({ root: SHEET, opener: null, onClose: () => {}, modal: true });
  assert.equal(FL.hasModalLayer(), true);
  const ev = cmdZ(BODY); assert.equal(U.handleUndoKey(ev, { doc: { activeElement: BODY } }), false);
  assert.equal(ev.defaultPrevented, false); assert.equal(ran, 0);
  assert.equal(await U.menuUndo(), null);
  await tick();
  assert.equal(ran, 0); assert.deepEqual(toasts, [], 'nothing said: nothing was asked of the stack');
  FL.popLayer(id, { restoreFocus: false });
  assert.equal(FL.hasModalLayer(), false);
  assert.equal(U.handleUndoKey(cmdZ(BODY), { doc: { activeElement: BODY } }), true); await tick(); assert.equal(ran, 1);
});

test('a dead newest entry behind an open sheet stays put: no line, the key is not taken', async () => {
  U.pushUndo({ label: 'a', undo: async () => true, valid: () => false });
  const id = FL.pushLayer({ root: SHEET, opener: null, modal: true });
  const ev = cmdZ(BODY); assert.equal(U.handleUndoKey(ev, { doc: { activeElement: BODY } }), false);
  assert.equal(ev.defaultPrevented, false);
  assert.equal(await U.menuUndo(), null);
  await tick();
  assert.deepEqual(toasts, []);
  FL.popLayer(id, { restoreFocus: false });
  assert.deepEqual(await U.menuUndo(), { ok: false, label: 'a', reason: DEAD });
});

test('a watched modal surface (the Customizer, the history import sheet) counts while present', async () => {
  let open = true;
  const unwatch = FL.watchLayer({ present: () => open, root: SHEET, doc: null });
  try {
    U.pushUndo({ label: 'x', undo: async () => true });
    assert.equal(FL.hasModalLayer(), true);
    assert.equal(U.handleUndoKey(cmdZ(BODY), { doc: { activeElement: BODY } }), false);
    open = false;
    assert.equal(FL.hasModalLayer(), false);
    assert.equal(U.handleUndoKey(cmdZ(BODY), { doc: { activeElement: BODY } }), true);
  } finally { unwatch(); }
});

test('the confirm rank is not counted here (app.js handles the confirm before ⌘Z)', () => {
  FL.pushLayer({ root: SHEET, opener: null, modal: true, rank: FL.LAYER_RANK.confirm });
  assert.equal(FL.hasModalLayer(), false);
});

test('a non-modal layer (a popover, an open capsule) does not block ⌘Z', () => {
  U.pushUndo({ label: 'x', undo: async () => true });
  FL.pushLayer({ root: POP, opener: null, onClose: () => {}, modal: false });
  assert.equal(FL.hasModalLayer(), false);
  assert.equal(U.handleUndoKey(cmdZ(BODY), { doc: { activeElement: BODY } }), true);
});

test('a modal "inside" layer (the number menu, a panel popover) blocks only while focus is in it', () => {
  const inner = { tagName: 'BUTTON' };
  const root = { tagName: 'DIV', contains: (n) => n === inner };
  const doc = { activeElement: BODY };
  FL.pushLayer({ root, opener: null, modal: 'inside', doc });
  assert.equal(FL.hasModalLayer(), false);
  doc.activeElement = inner;
  assert.equal(FL.hasModalLayer(), true);
});

test('app.js: the Edit menu item refuses behind an open sheet too', async () => {
  const app = await import(url('app.js'));
  const { state } = await import(url('state', 'index.js'));
  state.palette = null;
  let ran = 0;
  U.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  const prev = globalThis.document;
  globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], activeElement: BODY };
  try {
    const id = FL.pushLayer({ root: SHEET, opener: null, modal: true, doc: null });
    assert.equal(await app._menuUndoForTest(), null);
    assert.equal(ran, 0);
    FL.popLayer(id, { restoreFocus: false });
    assert.deepEqual(await app._menuUndoForTest(), { ok: true, label: 'x', reason: null });
    assert.equal(ran, 1);
  } finally { if (prev === undefined) delete globalThis.document; else globalThis.document = prev; }
});

// ── the undo-last action ───────────────────────────────────────────────────
test('undo-last runs the newest entry; with data-undo-id only while it is the newest', async () => {
  await import(url('app.js'));
  const { getRegisteredAction } = await import(url('core', 'events.js'));
  const act = getRegisteredAction('undo-last');
  assert.equal(typeof act, 'function', 'a global undo-last action');
  const ran = [];
  const a = U.pushUndo({ label: 'a', undo: async () => { ran.push('a'); return true; } });
  U.pushUndo({ label: 'b', undo: async () => { ran.push('b'); return true; } });
  assert.equal(await act({ dataset: { undoId: String(a) } }, {}, 'click'), null);
  assert.deepEqual(ran, []);
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', NEWER]]);
  assert.equal(act({ dataset: {} }, {}, 'keydown'), undefined, 'click only');
  assert.deepEqual(ran, []);
  assert.deepEqual(await act({ dataset: {} }, {}, 'click'), { ok: true, label: 'b', reason: null });
  assert.deepEqual(ran, ['b']);
  assert.deepEqual(await act({ dataset: { undoId: String(a) } }, {}, 'click'), { ok: true, label: 'a', reason: null });
  assert.deepEqual(ran, ['b', 'a']);
});

test('undo-last is a visible press: it still works with a sheet open', async () => {
  await import(url('app.js'));
  const { getRegisteredAction } = await import(url('core', 'events.js'));
  const a = U.pushUndo({ label: 'a', undo: async () => true });
  FL.pushLayer({ root: SHEET, opener: null, modal: true });
  assert.deepEqual(await getRegisteredAction('undo-last')({ dataset: { undoId: String(a) } }, {}, 'click'), { ok: true, label: 'a', reason: null });
});

// ── third pass: ⌘Z never skips to an older change ──────────────────────────
test('⌘Z never skips to an older change: a dead newest entry runs nothing and says so once', async () => {
  const ran = [];
  U.pushUndo({ label: 'Pinned to Today', undo: async () => { ran.push('a'); return true; } });
  U.pushUndo({ label: 'Merged 3 uploads into one post.', undo: async () => { ran.push('b'); return true; }, valid: () => false });
  assert.deepEqual(await U.undoLast(), { ok: false, label: 'Merged 3 uploads into one post.', reason: DEAD });
  assert.deepEqual(ran, []);
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'Pinned to Today', reason: null });
  assert.deepEqual(ran, ['a']);
  assert.equal(toasts.length, 1, 'the line was said once');
});

test('the same rule for an entry past its time limit and for a valid() that throws', async () => {
  const realNow = Date.now;
  const realErr = console.error;
  let now = 7_000_000;
  Date.now = () => now;
  console.error = () => {};
  try {
    const ran = [];
    U.pushUndo({ label: 'older', undo: async () => { ran.push('older'); return true; } });
    U.pushUndo({ label: 'timed', ttlMs: 10_000, undo: async () => { ran.push('timed'); return true; } });
    now += 10_001;
    assert.deepEqual(await U.undoLast(), { ok: false, label: 'timed', reason: DEAD });
    assert.deepEqual(ran, []);
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
    U.clearUndo(); toasts.length = 0;
    U.pushUndo({ label: 'older', undo: async () => { ran.push('older'); return true; } });
    U.pushUndo({ label: 'throws', undo: async () => { ran.push('throws'); return true; }, valid: () => { throw new Error('x'); } });
    assert.deepEqual(await U.undoLast(), { ok: false, label: 'throws', reason: DEAD });
    assert.deepEqual(ran, []);
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  } finally { Date.now = realNow; console.error = realErr; }
});

test('two dead entries above a live one: each press drops one, says so, and the live one runs only on the third', async () => {
  const ran = [];
  U.pushUndo({ label: 'live', undo: async () => { ran.push('live'); return true; } });
  U.pushUndo({ label: 'dead1', undo: async () => true, valid: () => false });
  U.pushUndo({ label: 'dead2', undo: async () => true, valid: () => false });
  assert.equal((await U.undoLast()).label, 'dead2');
  assert.equal((await U.undoLast()).label, 'dead1');
  assert.deepEqual(ran, []);
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'live', reason: null });
  assert.equal(toasts.filter((t) => t.text === DEAD).length, 2);
});

test('⌘Z takes the key for a dead newest entry, so the line shows; an empty stack takes nothing', async () => {
  U.pushUndo({ label: 'a', undo: async () => true }); U.pushUndo({ label: 'b', undo: async () => true, valid: () => false });
  assert.equal(U.canUndo(), false);
  const ev = cmdZ(BODY); assert.equal(U.handleUndoKey(ev, { doc: { activeElement: BODY } }), true); assert.equal(ev.defaultPrevented, true);
  await tick();
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.equal(U.canUndo(), true, 'a is the newest now');
  U.clearUndo();
  const empty = cmdZ(BODY); assert.equal(U.handleUndoKey(empty, { doc: { activeElement: BODY } }), false); assert.equal(empty.defaultPrevented, false);
});

test('the toast’s own Undo still names its entry', async () => {
  const a = U.pushUndo({ label: 'a', undo: async () => true }); U.pushUndo({ label: 'b', undo: async () => true, valid: () => false });
  assert.deepEqual(await U.undoLast({ id: a }), { ok: true, label: 'a', reason: null });
  assert.deepEqual(toasts, [], 'the dead entry above it is dropped without a line');
});

test('the toast’s Undo button (undoToast) runs its entry by id, even with a sheet open', async () => {
  // The button's click is pinned as a live press in tests/r19-kit-toast.test.js;
  // here: it is still the by-id call, and that call is not gated by a sheet.
  const src = SRC('core/toast.js');
  assert.match(src, /onClick: \(\) => \{ undoLast\(\{ id: undoId \}\)/, 'the toast button calls undoLast({ id })');
  let ran = 0;
  const id = U.pushUndo({ label: 'a', undo: async () => { ran += 1; return true; } });
  FL.pushLayer({ root: SHEET, opener: null, modal: true });
  assert.deepEqual(await U.undoLast({ id }), { ok: true, label: 'a', reason: null });
  assert.equal(ran, 1);
});

// ── the source ─────────────────────────────────────────────────────────────
test('hasModalLayer sits in focus-layers and adds no keydown listener; app.js maps undo-last', () => {
  const fl = SRC('core/focus-layers.js');
  assert.match(fl, /export function hasModalLayer\(\)/);
  const us = SRC('core/undo-stack.js');
  assert.match(us, /import \{[^}]*\bhasModalLayer\b[^}]*\} from '\.\/focus-layers\.js';/);
  assert.doesNotMatch(us, /addEventListener/);
  assert.match(SRC('app.js'), /'undo-last': \(target, ctx, eventType\) =>/);
  assert.match(us, /reason/, 'the header names reason');
});

// ── fix wave S4-F, I1: one undo at a time ──────────────────────────────────
function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('I1: a second press while the newest undo is still running runs nothing; the older runs only after it settles', async () => {
  const ran = [];
  const b = deferred();
  U.pushUndo({ label: 'A', undo: async () => { ran.push('A'); return true; } });
  U.pushUndo({ label: 'B', undo: () => { ran.push('B'); return b.promise; } });
  const first = cmdZ(BODY); assert.equal(U.handleUndoKey(first, { doc: { activeElement: BODY } }), true);
  const second = cmdZ(BODY); assert.equal(U.handleUndoKey(second, { doc: { activeElement: BODY } }), true);
  assert.equal(second.defaultPrevented, true, 'the key is taken, so it does not reach the menu');
  await tick();
  assert.deepEqual(ran, ['B'], 'A does not run while B is pending');
  b.resolve({ ok: false, reason: 'Not undone: B moved on.' });
  await tick(); await tick();
  assert.deepEqual(ran, ['B']);
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: B moved on.']], 'one toast, B’s reason');
  assert.equal(U.handleUndoKey(cmdZ(BODY), { doc: { activeElement: BODY } }), true);
  await tick();
  assert.deepEqual(ran, ['B', 'A'], 'the next press after B settles reaches A');
});

test('I1: undoLast while busy returns null at once, with or without an id', async () => {
  const b = deferred();
  const a = U.pushUndo({ label: 'A', undo: async () => true });
  U.pushUndo({ label: 'B', undo: () => b.promise });
  const running = U.undoLast();
  assert.equal(await U.undoLast(), null);
  assert.equal(await U.undoLast({ id: a }), null, 'the toast’s own Undo waits its turn too');
  assert.equal(await U.menuUndo(), null);
  b.resolve(true);
  assert.deepEqual(await running, { ok: true, label: 'B', reason: null });
  assert.deepEqual(await U.undoLast({ id: a }), { ok: true, label: 'A', reason: null });
  assert.deepEqual(toasts, []);
});

test('I1: a held key (repeat) runs nothing and still takes the key', async () => {
  let ran = 0;
  U.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  const ev = cmdZ(BODY); ev.repeat = true;
  assert.equal(U.handleUndoKey(ev, { doc: { activeElement: BODY } }), true);
  assert.equal(ev.defaultPrevented, true);
  await tick();
  assert.equal(ran, 0);
  assert.deepEqual(toasts, []);
  assert.equal(U.canUndo(), true, 'the entry is still there for a real press');
});

test('I1: the busy flag clears after an undo that throws, sync or async', async () => {
  const realErr = console.error;
  console.error = () => {};
  try {
    for (const undo of [() => { throw new Error('sync'); }, async () => { throw new Error('async'); }]) {
      U.clearUndo(); toasts.length = 0;
      let ran = 0;
      U.pushUndo({ label: 'ok', undo: async () => { ran += 1; return true; } });
      U.pushUndo({ label: 'throws', undo });
      assert.deepEqual(await U.undoLast(), { ok: false, label: 'throws', reason: null });
      assert.deepEqual(toasts.map((t) => t.text), ['Couldn’t undo. Nothing changed.']);
      assert.deepEqual(await U.undoLast(), { ok: true, label: 'ok', reason: null }, 'the next press works');
      assert.equal(ran, 1);
    }
  } finally { console.error = realErr; }
});

// ── fix wave S4-F, V1: no undo behind any modal dialog in the page ──────────
const { KitDocument, mount, install } = require('./helpers/kit-dom');

async function withDoc(fn) {
  const doc = new KitDocument();
  const restore = install(doc);
  try { return await fn(doc); } finally { restore(); }
}
// The real opening tag each screen draws, read from its source so a change
// there shows up here.
function openingTag(rel, cls) {
  const src = SRC(rel);
  const m = new RegExp(`<(div|aside) class="${cls}" role="dialog" aria-modal="true"[^>]*>`).exec(src);
  assert.ok(m, `${rel} still draws ${cls} as a modal dialog`);
  return { open: m[0], close: `</${m[1]}>` };
}

for (const [rel, cls] of [['screens/content/post-page.js', 'ctnt-preview'], ['screens/connections/cx-view.js', 'cx-sheet']]) {
  test(`V1: with .${cls} open, ⌘Z is not taken and nothing runs; once it is gone ⌘Z runs`, () => withDoc(async (doc) => {
    const t = openingTag(rel, cls);
    let ran = 0;
    U.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
    const [node] = await mount(doc, `${t.open}<p>inside</p>${t.close}`);
    assert.equal(FL.hasModalLayer(), true);
    const ev = cmdZ(doc.body); assert.equal(U.handleUndoKey(ev), false);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(await U.menuUndo(), null);
    await tick();
    assert.equal(ran, 0); assert.deepEqual(toasts, []);
    node.parentNode.removeChild(node);
    assert.equal(FL.hasModalLayer(), false);
    assert.equal(U.handleUndoKey(cmdZ(doc.body)), true);
    await tick();
    assert.equal(ran, 1);
  }));
}

test('V1: a modal node inside [hidden] does not block ⌘Z', () => withDoc(async (doc) => {
  U.pushUndo({ label: 'x', undo: async () => true });
  await mount(doc, '<div hidden><div role="dialog" aria-modal="true">kept for later</div></div>');
  await mount(doc, '<div role="dialog" aria-modal="true" hidden>itself hidden</div>');
  await mount(doc, '<div role="dialog" aria-modal="false">a live board sheet</div>');
  assert.equal(FL.hasModalLayer(), false);
  assert.equal(U.handleUndoKey(cmdZ(doc.body)), true);
}));

test('V1: the kit page’s sheet and modal specimens (drawn inline, not open) do not block ⌘Z', () => withDoc(async (doc) => {
  const { SPECIMENS } = await import(url('components', 'kit', 'sheet.js'));
  U.pushUndo({ label: 'x', undo: async () => true });
  await mount(doc, `<main>${SPECIMENS.map((s) => s.html).join('')}</main>`);
  assert.ok(doc.querySelectorAll('[aria-modal="true"]').length > 0, 'the specimens do carry aria-modal');
  assert.equal(FL.hasModalLayer(), false);
  assert.equal(U.handleUndoKey(cmdZ(doc.body)), true);
}));

test('V1: a text field keeps its own undo, with or without a dialog open', () => withDoc(async (doc) => {
  let ran = 0;
  U.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  const [field] = await mount(doc, '<input type="text">');
  field.focus();
  const ev = cmdZ(field); assert.equal(U.handleUndoKey(ev), false); assert.equal(ev.defaultPrevented, false);
  await mount(doc, '<div class="ctnt-preview" role="dialog" aria-modal="true"></div>');
  const ev2 = cmdZ(field); assert.equal(U.handleUndoKey(ev2), false); assert.equal(ev2.defaultPrevented, false);
  await tick();
  assert.equal(ran, 0);
  assert.equal(U.canUndo(), true);
}));

test('V1: the Journal docked (900 px and wider) lets ⌘Z run; covering (below 900 px) blocks it', () => withDoc(async (doc) => {
  const { renderJournalPanel } = await import(url('screens', 'journal', 'view.js'));
  const { applyOverlayModality } = await import(url('core', 'overlay-modality.js'));
  let ran = 0;
  U.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  U.pushUndo({ label: 'y', undo: async () => { ran += 1; return true; } });
  const docked = await mount(doc, renderJournalPanel(null, { covering: false }));
  assert.equal(FL.hasModalLayer(), false, 'docked: role complementary, no aria-modal');
  assert.equal(U.handleUndoKey(cmdZ(doc.body)), true);
  await tick();
  assert.equal(ran, 1);
  for (const n of docked) n.parentNode.removeChild(n);
  await mount(doc, renderJournalPanel(null, { covering: true }));
  const panel = doc.querySelector('.jr-panel');
  assert.equal(FL.hasModalLayer(), true, 'covering: the page behind is out of sight');
  assert.equal(U.handleUndoKey(cmdZ(doc.body)), false);
  // A window dragged past 900 px: overlay-modality re-stamps the live panel.
  applyOverlayModality(panel, false);
  assert.equal(FL.hasModalLayer(), false);
  applyOverlayModality(panel, true);
  assert.equal(FL.hasModalLayer(), true);
  await tick();
  assert.equal(ran, 1);
}));
