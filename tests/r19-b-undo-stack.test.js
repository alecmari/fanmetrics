'use strict';

// tests/r19-b-undo-stack.test.js — F6, one undo stack for the renderer (1.9
// Plan B, Task 13). core/undo-stack.js holds the entries; ⌘Z (app.js
// _globalKeydown through handleUndoKey) and the Edit menu's Undo command run
// the newest one when it is still valid and inside its time limit (1.9 Plan D
// Task 17, third pass: a dead newest entry is dropped unrun with one line,
// never skipped to an older change). A text field keeps its own undo.
// Content's group, merge, split and keep-apart writes push onto it with
// today's 10-second limit.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const read = (...p) => fs.readFileSync(path.join(SOCIAL, ...p), 'utf8');

const toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);

let S;
test.before(async () => { S = await import(url('core', 'undo-stack.js')); });
test.beforeEach(() => { S.clearUndo(); toasts.length = 0; });

const INPUT = { tagName: 'INPUT', type: 'text', isContentEditable: false };
const TEXTAREA = { tagName: 'TEXTAREA', isContentEditable: false };
const EDITABLE = { tagName: 'DIV', isContentEditable: true };
const BUTTON = { tagName: 'BUTTON', isContentEditable: false };
function key(k, { meta = false, ctrl = false, shift = false, alt = false, target = BUTTON } = {}) {
  const ev = { key: k, metaKey: meta, ctrlKey: ctrl, shiftKey: shift, altKey: alt, target, prevented: 0 };
  ev.preventDefault = () => { ev.prevented += 1; };
  return ev;
}
const flush = () => new Promise((r) => setImmediate(r));
const DEAD = 'That change can’t be undone any more. Nothing changed.';

// ── the brief's own ─────────────────────────────────────────────────────────
test('undo runs newest first; an entry no longer valid is dropped unrun, never skipped past', async () => {
  const ran = [];
  const ua = async () => { ran.push('a'); return true; };
  const ub = async () => { ran.push('b'); return true; };
  S.pushUndo({ label: 'a', undo: ua }); S.pushUndo({ label: 'b', undo: ub, valid: () => false });
  assert.deepEqual(await S.undoLast(), { ok: false, label: 'b', reason: DEAD });
  assert.deepEqual(ran, [], 'the invalid entry is dropped, never run, and the older one is not run in its place');
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.deepEqual(await S.undoLast(), { ok: true, label: 'a', reason: null }, 'the next press reaches it');
  assert.deepEqual(ran, ['a']);
  assert.equal(S.canUndo(), false);
});

test('an entry past its time limit is dropped', async () => {
  const realNow = Date.now;
  let now = 5_000_000;
  Date.now = () => now;
  try {
    const ran = [];
    S.pushUndo({ label: 'old', undo: async () => { ran.push('old'); return true; } });
    S.pushUndo({ label: 'timed', ttlMs: 10000, undo: async () => { ran.push('timed'); return true; } });
    now += 9999;
    assert.equal(S.canUndo(), true);
    now += 2;
    assert.equal(S.canUndo(), false, 'the newest one is past its limit');
    assert.deepEqual(await S.undoLast(), { ok: false, label: 'timed', reason: DEAD }, 'the timed one is past its limit: dropped unrun');
    assert.deepEqual(ran, [], 'and the older one is not run in its place');
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
    assert.deepEqual(await S.undoLast(), { ok: true, label: 'old', reason: null });
    assert.deepEqual(ran, ['old']);
    assert.equal(await S.undoLast(), null);
  } finally { Date.now = realNow; }
});

test('⌘Z in a text field undoes the text and leaves the stack alone', async () => {
  const app = await import(url('app.js'));
  const { state } = await import(url('state', 'index.js'));
  state.palette = null;
  let execUndoCalls = 0;
  S.pushUndo({ label: 'x', undo: async () => true });
  for (const target of [INPUT, TEXTAREA, EDITABLE]) {
    const prev = globalThis.document;
    globalThis.document = {
      getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      activeElement: target, execCommand: () => { execUndoCalls += 1; return true; },
    };
    try {
      const ev = key('z', { meta: true, target });
      await app._globalKeydownForTest(ev);
      assert.equal(ev.prevented, 0, 'the browser keeps the key: its own text undo runs');
    } finally { if (prev === undefined) delete globalThis.document; else globalThis.document = prev; }
  }
  assert.equal(S.canUndo(), true);
  // Dispatch decision 3 (wins over the brief's execUndoCalls === 1): the key
  // path does nothing in a field and lets the browser undo the text, so the
  // renderer itself makes no execCommand call (one would undo twice).
  assert.equal(execUndoCalls, 0);
});

test('⌘Z anywhere else runs the stack, on any screen', async () => {
  const app = await import(url('app.js'));
  const { state } = await import(url('state', 'index.js'));
  state.palette = null;
  for (const route of ['today', 'explore', 'settings']) {
    state.route = route;
    let ran = 0;
    S.pushUndo({ label: route, undo: async () => { ran += 1; return true; } });
    const prev = globalThis.document;
    globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], activeElement: { tagName: 'BODY' } };
    try {
      const ev = key('z', { meta: true, target: { tagName: 'BODY' } });
      app._globalKeydownForTest(ev);
      await flush();
      assert.equal(ev.prevented, 1, `${route}: the key is taken`);
      assert.equal(ran, 1, `${route}: the entry ran`);
    } finally { if (prev === undefined) delete globalThis.document; else globalThis.document = prev; }
  }
  assert.equal(S.canUndo(), false);
});

test('a failed undo reports it and keeps nothing half done', async () => {
  let calls = 0;
  S.pushUndo({ label: 'Hide post', undo: async () => { calls += 1; return false; } });
  assert.deepEqual(await S.undoLast(), { ok: false, label: 'Hide post', reason: null });
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].kind, 'error');
  assert.match(toasts[0].text, /^Couldn’t undo/);
  assert.match(toasts[0].text, /[Nn]othing changed/);
  assert.equal(S.canUndo(), false, 'the entry is dropped, not left half done');
  assert.equal(await S.undoLast(), null, 'and never retried silently');
  assert.equal(calls, 1);
});

// ── the stack beyond the brief ─────────────────────────────────────────────
test('an undo that resolves { ok: true } is done, as true is; { ok: false } is not (ruling R107)', async () => {
  S.pushUndo({ label: 'adapter', undo: async () => ({ ok: true, undone: 2 }) });
  assert.deepEqual(await S.undoLast(), { ok: true, label: 'adapter', reason: null });
  assert.deepEqual(toasts, [], 'no "Couldn’t undo" after an undo that worked');
  S.pushUndo({ label: 'plain', undo: async () => true });
  assert.deepEqual(await S.undoLast(), { ok: true, label: 'plain', reason: null });
  for (const r of [{ ok: false }, { ok: 'yes' }, { undone: 1 }, null, undefined, 1, 'true']) {
    toasts.length = 0;
    S.pushUndo({ label: 'not done', undo: async () => r });
    assert.deepEqual(await S.undoLast(), { ok: false, label: 'not done', reason: null }, `${JSON.stringify(r)} is not done`);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].kind, 'error');
  }
});

test('an undo that throws is a failed undo: logged, reported, dropped', async () => {
  const errors = [];
  const realErr = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    S.pushUndo({ label: 'Pin', undo: async () => { throw new Error('boom'); } });
    assert.deepEqual(await S.undoLast(), { ok: false, label: 'Pin', reason: null });
  } finally { console.error = realErr; }
  assert.equal(toasts[0].kind, 'error');
  assert.ok(errors.some((e) => /^\[undo\]/.test(e)));
  assert.equal(S.canUndo(), false);
});

test('nothing to undo returns null and shows nothing', async () => {
  assert.equal(S.canUndo(), false);
  assert.equal(await S.undoLast(), null);
  assert.deepEqual(toasts, []);
});

test('at most 20 entries: the oldest drops', async () => {
  const ids = [];
  for (let i = 0; i < 25; i += 1) ids.push(S.pushUndo({ label: `e${i}`, undo: async () => true }));
  assert.equal(new Set(ids).size, 25, 'every push gets its own id');
  const out = [];
  for (let r = await S.undoLast(); r; r = await S.undoLast()) out.push(r.label);
  assert.equal(out.length, 20);
  assert.equal(out[0], 'e24');
  assert.equal(out[19], 'e5');
  assert.equal(S.MAX_UNDO, 20);
});

test('a valid() that throws counts as not valid', async () => {
  const realErr = console.error;
  console.error = () => {};
  try {
    const ran = [];
    S.pushUndo({ label: 'a', undo: async () => { ran.push('a'); return true; } });
    S.pushUndo({ label: 'b', undo: async () => { ran.push('b'); return true; }, valid: () => { throw new Error('x'); } });
    assert.deepEqual(await S.undoLast(), { ok: false, label: 'b', reason: DEAD });
    assert.deepEqual(ran, [], 'b is dropped unrun, and a is not run in its place');
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
    assert.deepEqual(await S.undoLast(), { ok: true, label: 'a', reason: null });
  } finally { console.error = realErr; }
});

test('undoLast({ id }) runs that entry only while it is the newest valid one', async () => {
  const a = S.pushUndo({ label: 'a', undo: async () => true });
  const b = S.pushUndo({ label: 'b', undo: async () => true });
  assert.equal(await S.undoLast({ id: a }), null, 'b is newer');
  assert.equal(toasts[toasts.length - 1].kind, 'info');
  assert.deepEqual(await S.undoLast({ id: b }), { ok: true, label: 'b', reason: null });
  toasts.length = 0;
  assert.deepEqual(await S.undoLast({ id: a }), { ok: true, label: 'a', reason: null });
  assert.equal(await S.undoLast({ id: a }), null, 'already undone: nothing else runs');
  assert.deepEqual(toasts, []);
});

test('pushUndo needs an undo function', () => {
  assert.throws(() => S.pushUndo({ label: 'x' }), /undo/);
});

test('the module runs nothing at import', () => {
  const src = read('core', 'undo-stack.js');
  const top = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(top, /^(?:addEventListener|setInterval|setTimeout|document\.)/m);
  assert.doesNotMatch(src, /window\.api/);
});

// ── handleUndoKey, the one ⌘Z rule (ruling R7) ──────────────────────────────
test('handleUndoKey: a text field, a select or contenteditable keeps the key', () => {
  S.pushUndo({ label: 'x', undo: async () => true });
  for (const target of [INPUT, TEXTAREA, EDITABLE, { tagName: 'SELECT' }]) {
    const ev = key('z', { meta: true, target });
    assert.equal(S.handleUndoKey(ev, { doc: { activeElement: target } }), false);
    assert.equal(ev.prevented, 0);
  }
  // Focus in a field counts even if the event target is elsewhere.
  const ev = key('z', { meta: true, target: BUTTON });
  assert.equal(S.handleUndoKey(ev, { doc: { activeElement: INPUT } }), false);
  assert.equal(S.canUndo(), true);
});

test('handleUndoKey: a checkbox or a slider has no text to undo, so the stack runs', async () => {
  let ran = 0;
  S.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  const slider = { tagName: 'INPUT', type: 'range' };
  const ev = key('z', { meta: true, target: slider });
  assert.equal(S.handleUndoKey(ev, { doc: { activeElement: slider } }), true);
  await flush();
  assert.equal(ran, 1);
});

test('handleUndoKey: ⌘⇧Z, ⌥⌘Z, a bare z and an empty stack are never taken', () => {
  for (const ev of [key('z', { meta: true, shift: true }), key('Z', { meta: true, shift: true }), key('z', { meta: true, alt: true }), key('z')]) {
    S.pushUndo({ label: 'x', undo: async () => true });
    assert.equal(S.handleUndoKey(ev, { doc: { activeElement: null } }), false);
    assert.equal(ev.prevented, 0);
  }
  S.clearUndo();
  const ev = key('z', { meta: true });
  assert.equal(S.handleUndoKey(ev, { doc: { activeElement: null } }), false);
  assert.equal(ev.prevented, 0, 'nothing to undo: the key is left for the menu');
});

test('handleUndoKey: Caps Lock ⌘Z (key "Z", no Shift) runs the stack; ⌘⇧Z with key "Z" does not', async () => {
  let ran = 0;
  S.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  const shifted = key('Z', { meta: true, shift: true });
  assert.equal(S.handleUndoKey(shifted, { doc: { activeElement: null } }), false);
  assert.equal(shifted.prevented, 0, '⌘⇧Z is never taken');
  const caps = key('Z', { meta: true });
  assert.equal(S.handleUndoKey(caps, { doc: { activeElement: null } }), true);
  assert.equal(caps.prevented, 1);
  await flush();
  assert.equal(ran, 1);
});

test('handleUndoKey: ⌘Z (or Ctrl+Z) elsewhere prevents the default and runs the stack', async () => {
  for (const mods of [{ meta: true }, { ctrl: true }]) {
    let ran = 0;
    S.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
    const ev = key('z', mods);
    assert.equal(S.handleUndoKey(ev, { doc: { activeElement: null } }), true);
    assert.equal(ev.prevented, 1);
    await flush();
    assert.equal(ran, 1);
  }
});

test('_globalKeydown calls handleUndoKey after the confirm guard and the palette', () => {
  const src = read('app.js');
  const body = /function _globalKeydown\(event\) \{([\s\S]*?)\n\}/.exec(src)[1];
  const at = body.indexOf('handleUndoKey(event)');
  assert.ok(at > 0, '_globalKeydown calls handleUndoKey');
  assert.ok(body.indexOf('_liveConfirmDialog()') < at, 'the confirm dialog comes first');
  assert.ok(body.indexOf('if (state.palette && state.palette.open) {') < at, 'the palette comes first');
  assert.match(src, /import \{[^}]*\bhandleUndoKey\b[^}]*\} from '\.\/core\/undo-stack\.js';/);
});

test('the Content page no longer keeps its own undo slot or ⌘Z check', () => {
  const src = read('screens', 'content', 'handlers.js');
  assert.doesNotMatch(src, /_lastUndo|_undoLast/);
  assert.doesNotMatch(src, /event\.key === 'z'/);
  assert.match(src, /pushUndo\(\{/);
  assert.match(src, /ttlMs: 10000/);
});

// ── the Edit menu's Undo command (renderer half only, ruling R8) ────────────
// Fix round 1: the menu keeps its stock Undo (native text undo in every
// window); the stack has its own item, "Undo Last Change", which sends
// 'undo'. So the command always means the stack and never undoes text.
test('menuUndo (Undo Last Change): the stack runs whatever has focus; no execCommand', async () => {
  let exec = 0;
  let ran = 0;
  const prev = globalThis.document;
  globalThis.document = { activeElement: INPUT, execCommand: () => { exec += 1; return true; } };
  try {
    S.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
    assert.deepEqual(await S.menuUndo(), { ok: true, label: 'x', reason: null });
    assert.equal(ran, 1);
    assert.equal(await S.menuUndo(), null, 'nothing left: nothing runs');
    assert.equal(exec, 0, 'text undo is the stock Undo item, never this command');
  } finally { if (prev === undefined) delete globalThis.document; else globalThis.document = prev; }
  assert.doesNotMatch(read('core', 'undo-stack.js'), /execCommand/);
});

test('the menu command "undo" is routed to the same rule, never over a live confirm', async () => {
  const app = await import(url('app.js'));
  const { state } = await import(url('state', 'index.js'));
  state.palette = null;
  let ran = 0;
  S.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  const confirmRoot = { children: [{ classList: { contains: (c) => c === 'sa-confirm-backdrop' } }] };
  const prev = globalThis.document;
  globalThis.document = { getElementById: (id) => (id === 'sa-confirm-root' ? confirmRoot : null), activeElement: { tagName: 'BODY' } };
  try {
    assert.equal(await app._menuUndoForTest(), null, 'refused over a live confirm');
    assert.equal(ran, 0);
    confirmRoot.children = [];
    state.palette = { open: true };
    assert.equal(await app._menuUndoForTest(), null, 'refused while the palette owns the keyboard');
    globalThis.document.activeElement = INPUT;
    assert.equal(await app._menuUndoForTest(), null, 'even with the palette field focused');
    globalThis.document.activeElement = { tagName: 'BODY' };
    state.palette = null;
    assert.deepEqual(await app._menuUndoForTest(), { ok: true, label: 'x', reason: null });
    assert.equal(ran, 1);
  } finally { if (prev === undefined) delete globalThis.document; else globalThis.document = prev; }
  const src = read('app.js');
  assert.match(src, /if \(cmd === 'undo'\) \{ _menuUndo\(\)/);
});

// ── Content on the stack ────────────────────────────────────────────────────
// C11 (review C-1): a grouping write pushes an Undo entry only when the screen
// read every named upload and none sits under an override made by hand. These
// fixtures are uploads 1 to 8, read, with no override.
// CONTENT-LL item 1: an ungroup offers its Undo without asking only when the
// rows read show the named uploads under one group made by hand.
function groupedUniverse() {
  return { accountId: 'artist-1', posts: [1, 2, 3, 4, 5, 6, 7, 8].map((postId) => ({ postId, groupId: postId <= 2 ? 'm-1' : null })) };
}
function plainUniverse() {
  return { accountId: 'artist-1', posts: [1, 2, 3, 4, 5, 6, 7, 8].map((postId) => ({ postId, groupId: null })) };
}
function contentApi(writes) {
  return { api: { v2: { postGroups: {
    suggest: async () => ({ groups: [] }),
    create: async (id, p) => { writes.push(['create', id, p]); return { ok: true }; },
    split: async (id, p) => { writes.push(['split', id, p]); return { ok: true }; },
    undo: async (id, p) => { writes.push(['undo', id, p]); return { ok: true, undone: p.postIds.length }; },
  } } } };
}

test('Content: merge, group (group with), split and keep apart each push one 10 second entry that undoes the grouping', async () => {
  const { getRegisteredAction } = await import(url('core', 'events.js'));
  await import(url('screens', 'content', 'handlers.js'));
  const act = (n) => getRegisteredAction(n, 'content');
  const writes = [];
  global.window = contentApi(writes);
  try {
    const ctx = { activeArtistId: 'artist-1', contentSuggest: { rulesVersion: 1 }, contentUniverse: plainUniverse(), _rerenderWithLoad: () => {} };
    const cases = [
      ['content-merge', { ids: '1,2' }, [1, 2]],
      ['content-groupwith', { ids: '6,7,8' }, [6, 7, 8]],
      ['content-notsame', { ids: '3,4' }, [3, 4]],
      ['content-split', { id: '5' }, [5]],
    ];
    for (const [name, dataset, ids] of cases) {
      S.clearUndo();
      writes.length = 0;
      await act(name)({ dataset }, { ...ctx, contentFilters: null }, 'click');
      assert.equal(S.canUndo(), true, `${name} pushed an entry`);
      const r = await S.undoLast();
      assert.equal(r.ok, true);
      assert.deepEqual(writes[writes.length - 1], ['undo', 'artist-1', { postIds: ids }], `${name}: undo sets the rows aside`);
    }
    assert.ok(toasts.some((t) => t.text === 'Grouping undone.'));
  } finally { delete global.window; }
});

test('Content: an entry is dropped when the artist changes, after 10 s, or after an ungroup', async () => {
  const { getRegisteredAction } = await import(url('core', 'events.js'));
  await import(url('screens', 'content', 'handlers.js'));
  const act = (n) => getRegisteredAction(n, 'content');
  const writes = [];
  global.window = contentApi(writes);
  const realNow = Date.now;
  let now = 9_000_000;
  Date.now = () => now;
  try {
    const ctx = { activeArtistId: 'artist-1', contentSuggest: { rulesVersion: 1 }, contentUniverse: plainUniverse(), _rerenderWithLoad: () => {} };
    await act('content-merge')({ dataset: { ids: '1,2' } }, ctx, 'click');
    ctx.activeArtistId = 'artist-2';
    assert.equal(S.canUndo(), false, 'another artist: not valid');
    ctx.activeArtistId = 'artist-1';
    now += 10001;
    assert.equal(S.canUndo(), false, 'past 10 s');
    now += 1;
    S.clearUndo();
    await act('content-merge')({ dataset: { ids: '1,2' } }, ctx, 'click');
    await act('content-ungroup')({ dataset: { ids: '1,2' } }, { ...ctx, contentFilters: null, contentUniverse: groupedUniverse() }, 'click');
    assert.equal(S.canUndo(), false, 'an ungroup leaves nothing earlier to undo (as the one slot did)');
  } finally { Date.now = realNow; delete global.window; }
});

test('Content: an ungroup whose answer carries no stamp pushes no entry and its toast has no Undo (R106; Task 9 pushes one only with a full answer and its stamp)', async () => {
  const { getRegisteredAction } = await import(url('core', 'events.js'));
  await import(url('screens', 'content', 'handlers.js'));
  const writes = [];
  global.window = contentApi(writes);
  try {
    const ctx = { activeArtistId: 'artist-1', contentSuggest: { rulesVersion: 1 }, contentUniverse: plainUniverse(), _rerenderWithLoad: () => {} };
    toasts.length = 0;
    await getRegisteredAction('content-ungroup', 'content')({ dataset: { ids: '1,2' } }, { ...ctx, contentFilters: null, contentUniverse: groupedUniverse() }, 'click');
    assert.deepEqual(writes, [['undo', 'artist-1', { postIds: [1, 2] }]]);
    assert.equal(S.canUndo(), false, 'nothing was pushed for the ungroup (the fake answer has no undoneAt)');
    const t = toasts[toasts.length - 1];
    assert.equal(t.kind, 'success');
    assert.equal(t.text, 'This grouping is undone.');
  } finally { delete global.window; }
  const src = read('screens', 'content', 'handlers.js');
  // The spy carries kind and text only, so the "no Undo button" half is read
  // from the one branch an ungroup takes: a plain two-argument success toast
  // (an Undo button comes only from undoToast or an action option).
  const branch = /\} else \{\n([\s\S]*?)\n {2}\}/.exec(src.slice(src.indexOf('async function _regroup(')));
  assert.ok(branch, 'the no-undo branch of _regroup');
  assert.match(branch[1], /^\s*_regroupEpoch \+= 1;\n\s*showToast\('success', done\);$/, 'a plain success toast, no action, no countdown');
  const at = src.indexOf("'content-ungroup':");
  assert.match(src.slice(Math.max(0, at - 700), at), /R106/, 'the reason it pushes nothing is written at the action');
});

test('Content: ⌘Z after an ungroup drops the merge pushed before it, unrun, and says so', async () => {
  const { getRegisteredAction } = await import(url('core', 'events.js'));
  await import(url('screens', 'content', 'handlers.js'));
  const app = await import(url('app.js'));
  const { state } = await import(url('state', 'index.js'));
  state.palette = null;
  const writes = [];
  global.window = contentApi(writes);
  const prev = globalThis.document;
  try {
    const ctx = { activeArtistId: 'artist-1', contentSuggest: { rulesVersion: 1 }, contentUniverse: plainUniverse(), _rerenderWithLoad: () => {} };
    await getRegisteredAction('content-merge', 'content')({ dataset: { ids: '1,2' } }, ctx, 'click');
    assert.equal(S.canUndo(), true);
    await getRegisteredAction('content-ungroup', 'content')({ dataset: { ids: '1,2' } }, { ...ctx, contentFilters: null, contentUniverse: groupedUniverse() }, 'click');
    writes.length = 0;
    toasts.length = 0;
    globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], activeElement: { tagName: 'BODY' } };
    const ev = key('z', { meta: true, target: { tagName: 'BODY' } });
    await app._globalKeydownForTest(ev);
    await flush();
    assert.equal(ev.prevented, 1, 'the dead merge entry is the newest: the key is taken so its line shows');
    assert.deepEqual(writes, [], 'the merge entry was dropped, never run');
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
    assert.equal(await S.undoLast(), null);
  } finally {
    if (prev === undefined) delete globalThis.document; else globalThis.document = prev;
    delete global.window;
  }
});

test('Content: a failed undo of a grouping is reported once, by the stack', async () => {
  const { getRegisteredAction } = await import(url('core', 'events.js'));
  await import(url('screens', 'content', 'handlers.js'));
  const writes = [];
  global.window = contentApi(writes);
  global.window.api.v2.postGroups.undo = async () => ({ error: 'E' });
  try {
    const ctx = { activeArtistId: 'artist-1', contentSuggest: { rulesVersion: 1 }, contentUniverse: plainUniverse(), _rerenderWithLoad: () => {} };
    await getRegisteredAction('content-merge', 'content')({ dataset: { ids: '1,2' } }, ctx, 'click');
    toasts.length = 0;
    assert.deepEqual(await S.undoLast(), { ok: false, label: 'Merged 2 uploads into one post.', reason: null });
    assert.equal(toasts.filter((t) => t.kind === 'error').length, 1);
  } finally { delete global.window; }
});

// ── the shortcut sheet ──────────────────────────────────────────────────────
test('the shortcut sheet lists ⌘Z and the six sidebar rows', async () => {
  const { shortcutSheetHtml } = await import(url('components', 'command-palette.js'));
  const html = shortcutSheetHtml({ shortcutSheetOpen: true });
  assert.match(html, /⌘\/Ctrl\+Z<\/span>[\s\S]*?undo the last change/);
  assert.match(html, /⌘\/Ctrl\+1…6/);
  assert.match(html, /go to: Today, Audience, Releases, Content, Reports, Calendar/);
});
