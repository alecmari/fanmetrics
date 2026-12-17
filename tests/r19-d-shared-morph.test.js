'use strict';

// tests/r19-d-shared-morph.test.js — 1.9 Plan D, Group 0, Task 3a: one morph
// runner for kit.morphButton. core/morph.js holds each job's state by key
// (data-morph-key, else the data-action), ignores a second press while it
// works, keeps a failed face until the next press, returns a quiet result
// (a dismissed dialog, a skipped publish) to idle at once, and redraws a
// button the screen repainted mid-run in the job's state.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let M;
let KIT;
let doc;
let restore;
test.before(async () => {
  M = await import(url('core', 'morph.js'));
  KIT = await import(url('components', 'kit', 'index.js'));
});
test.beforeEach(() => {
  test.mock.timers.enable({ apis: ['setTimeout'] });
  doc = new KitDocument();
  restore = install(doc);
  M.__resetMorphForTest();
});
test.afterEach(() => {
  M.__resetMorphForTest();
  restore();
  test.mock.timers.reset();
});

const WORDS = { idle: 'Export report', working: 'Exporting', done: 'Exported', failed: 'Not exported' };
const BTN = () => KIT.morphButton({ label: 'Export report', action: 'report-export', kind: 'primary', dataAttrs: { 'morph-key': 'report-export:acc-mel' } });

test('working, then done, then idle after MORPH_DONE_MS', async () => {
  const [btn] = await mount(doc, BTN());
  let finish; const h = M.morphAction(WORDS, () => new Promise((r) => { finish = r; }));
  const run = h(btn, {}, 'click');
  assert.equal(btn.getAttribute('data-morph'), 'working');
  assert.equal(btn.getAttribute('aria-busy'), 'true');
  assert.match(btn.textContent, /Exporting/);
  assert.equal(M.morphStateOf('report-export:acc-mel'), 'working');
  finish(true); assert.deepEqual(await run, { ok: true });
  assert.equal(btn.getAttribute('data-morph'), 'done'); assert.equal(btn.hasAttribute('aria-busy'), false);
  assert.match(btn.textContent, /Exported/);
  test.mock.timers.tick(KIT.MORPH_DONE_MS - 1);
  assert.equal(btn.getAttribute('data-morph'), 'done');
  test.mock.timers.tick(1);
  assert.equal(btn.getAttribute('data-morph'), 'idle'); assert.match(btn.textContent, /Export report/);
  assert.equal(M.morphStateOf('report-export:acc-mel'), 'idle');
});
test('review focus 5: a second press while working runs nothing', async () => {
  let calls = 0; const h = M.morphAction(WORDS, () => { calls += 1; return new Promise(() => {}); });
  const [btn] = await mount(doc, BTN());
  h(btn, {}, 'click'); assert.equal(h(btn, {}, 'click'), null); assert.equal(calls, 1);
  const [twin] = await mount(doc, BTN());
  assert.equal(h(twin, {}, 'click'), null, 'another button with the same key is the same job');
  assert.equal(calls, 1);
});
test('review focus 5: failed stays until the next press; a throw is failed, never thrown', async () => {
  const [btn] = await mount(doc, BTN());
  assert.deepEqual(await M.morphAction(WORDS, () => ({ ok: false }))(btn, {}, 'click'), { ok: false });
  test.mock.timers.tick(10000);
  assert.equal(btn.getAttribute('data-morph'), 'failed'); assert.match(btn.textContent, /Not exported/);
  const errors = [];
  const orig = console.error; console.error = (...a) => errors.push(a);
  try {
    assert.deepEqual(await M.morphAction(WORDS, () => { throw new Error('disk full'); })(btn, {}, 'click'), { ok: false });
    assert.deepEqual(await M.morphAction(WORDS, () => Promise.reject(new Error('gone')))(btn, {}, 'click'), { ok: false });
  } finally { console.error = orig; }
  assert.equal(errors.length, 2); assert.equal(errors[0][0], '[morph] work failed');
  assert.equal(btn.getAttribute('data-morph'), 'failed');
  assert.deepEqual(await M.morphAction(WORDS, () => ({ ok: true }))(btn, {}, 'click'), { ok: true }, 'the next press runs');
  assert.equal(btn.getAttribute('data-morph'), 'done');
});
test('a quiet outcome (a cancelled save dialog, a skipped publish) goes back to idle, never failed', async () => {
  for (const r of [{ canceled: true }, { quiet: true }]) {
    const [btn] = await mount(doc, BTN());
    assert.deepEqual(await M.morphAction(WORDS, () => r)(btn, {}, 'click'), { ok: false, quiet: true });
    assert.equal(btn.getAttribute('data-morph'), 'idle'); assert.doesNotMatch(btn.textContent, /Not exported/);
    assert.equal(btn.hasAttribute('aria-busy'), false);
    btn.remove();
  }
  assert.equal(M.isQuietResult({ canceled: true }), true); assert.equal(M.isQuietResult({ quiet: true }), true);
  assert.equal(M.isQuietResult({ ok: false }), false); assert.equal(M.isQuietResult(null), false);
  assert.equal(M.isQuietResult(true), false); assert.equal(M.isQuietResult({ canceled: false }), false);
});
test('review focus 5: a repaint mid-run keeps Exporting on the new node', async () => {
  const [old] = await mount(doc, BTN());
  let finish; M.morphAction(WORDS, () => new Promise((r) => { finish = r; }))(old, {}, 'click');
  old.remove(); const [fresh] = await mount(doc, BTN());
  assert.equal(fresh.getAttribute('data-morph'), 'idle', 'the repaint draws idle');
  M.reapplyMorphs(doc.body);
  assert.equal(fresh.getAttribute('data-morph'), 'working');
  assert.equal(fresh.getAttribute('aria-busy'), 'true');
  assert.match(fresh.textContent, /Exporting/);
  finish({ ok: true }); await Promise.resolve(); await Promise.resolve();
  assert.equal(fresh.getAttribute('data-morph'), 'done');
});
test('without data-morph-key the key is the data-action', async () => {
  const [btn] = await mount(doc, KIT.morphButton({ label: 'Back up now', action: 'backup-now', kind: 'plain' }));
  let finish; M.morphAction(WORDS, () => new Promise((r) => { finish = r; }))(btn, {}, 'click');
  assert.equal(M.morphStateOf('backup-now'), 'working');
  assert.equal(btn.getAttribute('data-morph'), 'working');
  finish(true); await Promise.resolve(); await Promise.resolve();
  assert.equal(btn.getAttribute('data-morph'), 'done');
});
test('reapplyMorphs leaves idle keys alone; words are required', async () => {
  const [btn] = await mount(doc, BTN());
  doc.writes.length = 0;
  M.reapplyMorphs(doc.body);
  assert.deepEqual(doc.writes, [], 'nothing is written for an idle key');
  assert.equal(btn.getAttribute('data-morph'), 'idle');
  assert.throws(() => M.morphAction({ idle: 'A', working: 'B', done: 'C' }, () => true), /failed/);
});
test('installMorph: a commit that adds a morph button redraws it in its job state; installing twice subscribes once', async () => {
  const HOOK = await import(url('core', 'commit-hook.js'));
  HOOK._resetCommitHookForTest();
  const observers = [];
  restore();
  doc = new KitDocument();
  restore = install(doc, { MutationObserver: class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} } });
  try {
    M.installMorph(); M.installMorph();
    assert.equal(HOOK._commitSubscriberCount(), 1);
    const [old] = await mount(doc, BTN());
    M.morphAction(WORDS, () => new Promise(() => {}))(old, {}, 'click');
    old.remove();
    const [fresh] = await mount(doc, BTN());
    observers[0].cb([{ type: 'childList', addedNodes: [fresh], removedNodes: [] }]);
    assert.equal(fresh.getAttribute('data-morph'), 'working');
  } finally {
    HOOK._resetCommitHookForTest();
  }
});
test('installMorph subscribes once to the app commit; app.js calls it beside initPopover', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'core', 'morph.js'), 'utf8');
  assert.match(src, /onAppCommit\(/);
  assert.match(src, /addedMatching\(/);
  const app = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.match(app, /import \{ installMorph \} from '\.\/core\/morph\.js';/);
  assert.match(app, /initPopover\(\);\s*\n\s*installMorph\(\);/);
});
