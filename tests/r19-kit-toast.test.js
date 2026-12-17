'use strict';

// tests/r19-kit-toast.test.js — K10, the toast with a countdown line (1.9 Plan
// B, Task 13). The kit draws the toast's face (components/kit/toast.js, pure);
// core/toast.js showToast() draws every toast with it inside the glass host it
// always had, and undoToast() is the 10-second toast with an Undo button.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const CSS_PATH = path.join(SOCIAL, 'styles', '13-kit-toast.css');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const css = () => fs.readFileSync(CSS_PATH, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

let mod;
let toast;
test.before(async () => {
  mod = await import(url('components', 'kit', 'toast.js'));
  ({ toast } = mod);
});

// ── the three standard kit tests ────────────────────────────────────────────
test('toast: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('toast: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-toast.css'), []));
test('toast: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/toast.js'), []));

// ── the brief's own ─────────────────────────────────────────────────────────
test('the countdown line runs for exactly the toast duration', () => {
  const html = toast({ kind: 'success', text: 'Hidden.', countdown: true, durationMs: 10000 });
  assert.match(html, /--toast-ms:\s*10000ms/);
  assert.equal((html.match(/class="kit-toast__line"/g) || []).length, 1, 'one line element');
  const short = toast({ kind: 'info', text: 'x', countdown: true, durationMs: 4200 });
  assert.match(short, /--toast-ms:\s*4200ms/);
});

// ── states and specimens ────────────────────────────────────────────────────
test('the states are the eight the dispatch lists, frozen, each with a plain label', () => {
  assert.deepEqual([...mod.STATES], ['info', 'success', 'warn', 'error', 'with-action', 'countdown', 'countdown-reduced', 'action-focus']);
  assert.ok(Object.isFrozen(mod.STATES));
  assert.ok(Object.isFrozen(mod.SPECIMENS));
  for (const s of mod.SPECIMENS) {
    assert.ok(s.label && s.html, `${s.state} has a label and html`);
    assert.match(s.label, /^[A-Z][^A-Z]*$/, `${s.state}: sentence case`);
  }
});

test('every specimen really looks different from the rest state', () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  assert.equal(new Set(Object.values(by)).size, mod.STATES.length, 'no two specimens are the same markup');
  for (const k of ['info', 'success', 'warn', 'error']) assert.match(by[k], new RegExp(`kit-toast--${k}\\b`));
  assert.match(by['with-action'], /class="kit-btn /);
  assert.match(by.countdown, /kit-toast__line/);
  assert.match(by.countdown, /\bis-held\b/, 'the mid-run specimen holds its line still on the page');
  assert.match(by.countdown, /--toast-left:\s*0\.\d+/, 'and shows it part spent');
  assert.match(by['countdown-reduced'], /\bis-reduced\b/);
  assert.match(by['countdown-reduced'], /<span class="kit-toast__secs" aria-hidden="true">\d+ s<\/span>/);
  assert.match(by['action-focus'], /class="kit-btn [^"]*\bis-focus\b/);
});

test('each kind has its own glyph as well as its tone; nothing is told by colour alone', () => {
  const glyphs = new Set();
  for (const kind of mod.TOAST_KINDS) {
    const html = toast({ kind, text: 'x' });
    const g = /<span class="kit-toast__glyph" aria-hidden="true">([\s\S]*?)<\/span>/.exec(html);
    assert.ok(g && /<svg/.test(g[1]), `${kind} has a glyph`);
    glyphs.add(g[1]);
  }
  assert.equal(glyphs.size, 4, 'four different glyphs');
  assert.deepEqual([...mod.TOAST_KINDS], ['info', 'success', 'warn', 'error']);
});

test('red is the error kind only', () => {
  const sheet = css();
  const usesBad = [...sheet.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /--bad\b/.test(m[2])).map((m) => m[1].trim());
  assert.ok(usesBad.length > 0, 'the error kind is red');
  for (const sel of usesBad) assert.match(sel, /kit-toast--error/, `${sel} names --bad`);
});

test('an unknown kind throws in the kit (the showToast wrapper never passes one)', () => {
  assert.throws(() => toast({ kind: 'party', text: 'x' }), /kind/);
});

test('the text and the action label are escaped; the action is a kit button with no nesting', () => {
  const html = toast({ kind: 'info', text: '<b>Tom & "Jerry"</b>', action: { label: 'Un<do>', action: 'kit-toast-undo', dataAttrs: { id: '7' } } });
  assert.ok(html.includes('&lt;b&gt;Tom &amp; &quot;Jerry&quot;&lt;/b&gt;'));
  assert.ok(html.includes('Un&lt;do&gt;'));
  assert.match(html, /<button type="button" class="kit-btn kit-btn--plain kit-btn--sm"[^>]*data-action="kit-toast-undo"[^>]*data-id="7"/);
  assert.equal((html.match(/<button/g) || []).length, 1);
  assert.doesNotMatch(html, /<button[^>]*>[^]*<button/);
});

test('without a countdown there is no line, no seconds and no duration', () => {
  const html = toast({ kind: 'success', text: 'Saved.' });
  assert.doesNotMatch(html, /kit-toast__line|kit-toast__secs|--toast-ms/);
});

test('the seconds left are drawn as text for Reduce Motion, hidden from assistive tech', () => {
  const html = toast({ kind: 'success', text: 'Hidden.', countdown: true, durationMs: 10000 });
  assert.match(html, /<span class="kit-toast__secs" aria-hidden="true">10 s<\/span>/);
  assert.match(toast({ kind: 'success', text: 'x', countdown: true, durationMs: 10000, secondsLeft: 3 }), />3 s</);
  assert.equal(mod.secondsText(8), '8 s');
  assert.match(html, /<span class="kit-toast__line" aria-hidden="true"><\/span>/);
});

// ── the partial ─────────────────────────────────────────────────────────────
test('the seconds read "8 s" with one plain space: tabular figures, never the mono face', () => {
  assert.equal(mod.secondsText(8), '8 s');
  const rule = /\.kit-toast__secs\s*\{([^}]*)\}/.exec(css());
  assert.ok(rule, 'the seconds rule exists');
  assert.match(rule[1], /font-variant-numeric:\s*tabular-nums/);
  assert.doesNotMatch(rule[1], /font-family|letter-spacing|word-spacing/, 'a mono space is a full figure wide');
});

test('the line is one transform over --toast-ms, linear, from the start edge, never looping', () => {
  const sheet = css();
  const line = /\.kit-toast__line\s*\{([^}]*)\}/.exec(sheet);
  assert.ok(line, 'the line rule exists');
  assert.match(line[1], /transform-origin:\s*left/);
  const run = /\.kit-toast--count\s+\.kit-toast__line\s*\{([^}]*)\}/.exec(sheet);
  assert.ok(run, 'a counting toast runs its line');
  assert.match(run[1], /animation:\s*kit-toast-drain\s+var\(--toast-ms\)\s+linear\s+(?:1\s+)?forwards/);
  assert.match(sheet, /@keyframes kit-toast-drain\s*\{\s*from\s*\{\s*transform:\s*scaleX\(var\(--toast-left,\s*1\)\);\s*\}\s*to\s*\{\s*transform:\s*scaleX\(0\);\s*\}\s*\}/);
  assert.doesNotMatch(sheet, /infinite|alternate/);
});

test('Reduced, Instant and Reduce Motion drop the line and show the seconds', () => {
  const sheet = css();
  for (const ctx of ['html\\[data-motion="reduced"\\]', 'html\\[data-motion="instant"\\]']) {
    assert.match(sheet, new RegExp(`${ctx} \\.kit-toast__line[^{]*\\{[^}]*display:\\s*none`), `${ctx} hides the line`);
    assert.match(sheet, new RegExp(`${ctx} \\.kit-toast__secs[^{]*\\{[^}]*display:\\s*inline`), `${ctx} shows the seconds`);
  }
  const rm = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(sheet);
  assert.ok(rm, 'a Reduce Motion block');
  assert.match(rm[1], /\.kit-toast__line[^{]*\{[^}]*display:\s*none/);
  assert.match(rm[1], /\.kit-toast__secs[^{]*\{[^}]*display:\s*inline/);
  assert.match(sheet, /\.kit-toast\.is-reduced \.kit-toast__line[^{]*\{[^}]*display:\s*none/, 'the kit page forcing class');
});

test('the toast sits on the inverse plane and its button reads that plane', () => {
  const sheet = css();
  const root = /\.kit-toast\s*\{([^}]*)\}/.exec(sheet);
  assert.ok(root);
  assert.match(root[1], /background:\s*var\(--inv\)/);
  assert.match(root[1], /color:\s*var\(--inv-text\)/);
  assert.match(root[1], /--sf-raised-2:\s*var\(--inv-2\)/, 'the plain button plate is the inverse step');
  assert.match(root[1], /--text:\s*var\(--inv-text\)/);
  assert.doesNotMatch(sheet, /\.kit-btn\b/, 'the toast restyles no kit button class');
  assert.doesNotMatch(sheet, /--font-display/);
});

// ── showToast draws with the kit (core/toast.js) ────────────────────────────

class FakeClassList {
  constructor(el) { this.el = el; }
  get set() { return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)); }
  add(...c) { const s = this.set; c.forEach((x) => s.add(x)); this.el.className = [...s].join(' '); }
  remove(...c) { const s = this.set; c.forEach((x) => s.delete(x)); this.el.className = [...s].join(' '); }
  contains(c) { return this.set.has(c); }
}
class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.className = '';
    this.id = '';
    this.attrs = new Map();
    this.listeners = {};
    this._text = '';
    this.classList = new FakeClassList(this);
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) { const i = this.children.indexOf(ref); c.parentNode = this; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  fire(t) { (this.listeners[t] || []).forEach((fn) => fn({ type: t, target: this })); }
}
class FakeText { constructor(t) { this.textContent = String(t); this.children = []; } }
const walk = (n, pred, out = []) => { if (pred(n)) out.push(n); for (const c of n.children || []) walk(c, pred, out); return out; };
const byClass = (n, c) => walk(n, (x) => String(x.className || '').split(/\s+/).includes(c));

function installDom() {
  const body = new FakeEl('body');
  const doc = {
    body,
    createElement: (t) => new FakeEl(t),
    createElementNS: (_ns, t) => new FakeEl(t),
    createTextNode: (t) => new FakeText(t),
    getElementById: (id) => walk(body, (x) => x.id === id)[0] || null,
    querySelectorAll: () => [],
    activeElement: null,
  };
  globalThis.document = doc;
  globalThis.requestAnimationFrame = (fn) => fn();
  return doc;
}
// Timers recorded, never armed.
function fakeTimers() {
  const timers = [];
  let next = 1;
  const real = { st: globalThis.setTimeout, ct: globalThis.clearTimeout, si: globalThis.setInterval, ci: globalThis.clearInterval };
  globalThis.setTimeout = (fn, ms) => { const id = next++; timers.push({ id, fn, ms, kind: 'timeout' }); return id; };
  globalThis.clearTimeout = (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; };
  globalThis.setInterval = (fn, ms) => { const id = next++; timers.push({ id, fn, ms, kind: 'interval' }); return id; };
  globalThis.clearInterval = (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; };
  const restore = () => { globalThis.setTimeout = real.st; globalThis.clearTimeout = real.ct; globalThis.setInterval = real.si; globalThis.clearInterval = real.ci; };
  return { timers, restore };
}
function uninstall() { delete globalThis.document; delete globalThis.requestAnimationFrame; }

test('showToast keeps the glass host and draws the kit toast as its content layer', async () => {
  installDom();
  const T = fakeTimers();
  try {
    const { showToast } = await import(url('core', 'toast.js'));
    const el = showToast('success', 'Saved the view.');
    assert.ok(el, 'returns the toast element');
    assert.match(el.className, /\bsa-toast\b/);
    assert.match(el.className, /\bsa-toast-success\b/);
    assert.match(el.className, /\blg lg--overlay\b/);
    assert.equal(el.getAttribute('data-glass'), '');
    const face = el.children.find((c) => /\blg__content\b/.test(c.className));
    assert.ok(face, 'one content layer above the glass');
    assert.match(face.className, /\bkit-toast kit-toast--success\b/);
    assert.equal(byClass(face, 'kit-toast__text')[0].textContent, 'Saved the view.');
    assert.equal(byClass(face, 'kit-toast__line').length, 0, 'no line without a countdown');
    assert.equal(T.timers.filter((t) => t.kind === 'interval').length, 0, 'no seconds timer without a countdown');
    const root = globalThis.document.getElementById('sa-toast-root');
    assert.equal(root.getAttribute('role'), 'status');
    assert.equal(root.getAttribute('aria-live'), 'polite');
  } finally { T.restore(); uninstall(); }
});

test('showToast still accepts any kind it did before (an unknown one is info) and never throws', async () => {
  installDom();
  const T = fakeTimers();
  try {
    const { showToast } = await import(url('core', 'toast.js'));
    const seen = [];
    globalThis.__SA_TOAST_SPY__ = (t) => seen.push(t);
    const el = showToast('party', null);
    assert.match(el.className, /sa-toast-info/);
    assert.deepEqual(seen, [{ kind: 'info', text: '' }]);
    assert.doesNotThrow(() => showToast('warn', 'x', { action: { label: '', onClick: () => {} } }));
    assert.doesNotThrow(() => showToast('error', 'x', { duration: -5, countdown: true }));
  } finally { delete globalThis.__SA_TOAST_SPY__; T.restore(); uninstall(); }
});

test('showToast with an action draws a kit button that runs it once and dismisses', async () => {
  installDom();
  const T = fakeTimers();
  try {
    const { showToast } = await import(url('core', 'toast.js'));
    let runs = 0;
    const el = showToast('success', 'Linked 4 posts.', { action: { label: 'Undo', onClick: () => { runs += 1; } } });
    const btn = byClass(el, 'kit-btn')[0];
    assert.ok(btn, 'a kit button');
    assert.equal(btn.textContent, 'Undo');
    assert.equal(byClass(btn, 'kit-btn__icon').length, 0, 'no icon unless the caller passes one');
    btn.fire('click');
    assert.equal(runs, 1);
    assert.ok(el.classList.contains('is-out'), 'the toast leaves');
  } finally { T.restore(); uninstall(); }
});

test('showToast countdown: --toast-ms is the duration, and the seconds tick once a second until dismissed', async () => {
  installDom();
  const T = fakeTimers();
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const { showToast } = await import(url('core', 'toast.js'));
    const el = showToast('success', 'Hidden.', { countdown: true, duration: 10000 });
    const face = byClass(el, 'kit-toast')[0];
    assert.match(face.getAttribute('style'), /--toast-ms:\s*10000ms/);
    assert.match(face.className, /kit-toast--count/);
    const secs = byClass(el, 'kit-toast__secs')[0];
    assert.equal(secs.textContent, '10 s');
    const ticks = T.timers.filter((t) => t.kind === 'interval');
    assert.equal(ticks.length, 1, 'one seconds timer');
    assert.equal(ticks[0].ms, 1000);
    now += 2000; ticks[0].fn();
    assert.equal(secs.textContent, '8 s');
    const dismiss = T.timers.find((t) => t.kind === 'timeout' && t.ms === 10000);
    assert.ok(dismiss, 'the toast leaves after exactly its duration');
    dismiss.fn();
    assert.equal(ticks[0].cleared, true, 'the seconds timer is cleared on dismiss');
  } finally { Date.now = realNow; T.restore(); uninstall(); }
});

test('a toast is never a layer on the focus stack and never takes focus', async () => {
  installDom();
  const T = fakeTimers();
  try {
    const { showToast, undoToast } = await import(url('core', 'toast.js'));
    const layers = await import(url('core', 'focus-layers.js'));
    let focused = 0;
    const el = undoToast('Hidden.', 1);
    for (const b of byClass(el, 'kit-btn')) b.focus = () => { focused += 1; };
    showToast('info', 'x', { countdown: true, duration: 3000 });
    assert.equal(layers.topLayer(), null);
    assert.equal(focused, 0);
    const src = fs.readFileSync(path.join(SOCIAL, 'core', 'toast.js'), 'utf8');
    const body = src.slice(src.indexOf('export function showToast'), src.indexOf('export function needsWiring'));
    assert.doesNotMatch(body, /pushLayer|\.focus\(/);
  } finally { T.restore(); uninstall(); }
});

test('undoToast: a 10 second success toast with the countdown line and an Undo button wired to the stack', async () => {
  installDom();
  const T = fakeTimers();
  try {
    const { undoToast, UNDO_TOAST_MS } = await import(url('core', 'toast.js'));
    const stack = await import(url('core', 'undo-stack.js'));
    stack.clearUndo();
    let undone = 0;
    const id = stack.pushUndo({ label: 'Hide post', undo: async () => { undone += 1; return true; } });
    const el = undoToast('Post hidden from totals.', id);
    assert.equal(UNDO_TOAST_MS, 10000);
    assert.match(el.className, /sa-toast-success/);
    const face = byClass(el, 'kit-toast')[0];
    assert.match(face.getAttribute('style'), /--toast-ms:\s*10000ms/);
    const btn = byClass(el, 'kit-btn')[0];
    assert.equal(btn.textContent, 'Undo');
    // The same face as the K10 specimens: the undo arrow before the label.
    const icon = byClass(btn, 'kit-btn__icon');
    assert.equal(icon.length, 1, 'the Undo button draws the undo arrow');
    assert.equal(icon[0].getAttribute('aria-hidden'), 'true');
    const paths = walk(icon[0], (x) => x.tagName === 'path' || x.tagName === 'PATH').map((x) => x.getAttribute('d'));
    assert.deepEqual(paths, ['M5.5 3.5L2.75 6.25 5.5 9', 'M3 6.25h6.5a3.5 3.5 0 0 1 0 7H8']);
    btn.fire('click');
    await new Promise((r) => setImmediate(r));
    assert.equal(undone, 1, 'Undo ran the entry');
    assert.equal(stack.canUndo(), false);
  } finally { T.restore(); uninstall(); }
});

test('undoToast: when a newer change sits on top, its Undo leaves both alone and says so', async () => {
  installDom();
  const T = fakeTimers();
  const seen = [];
  globalThis.__SA_TOAST_SPY__ = (t) => seen.push(t);
  try {
    const { undoToast } = await import(url('core', 'toast.js'));
    const stack = await import(url('core', 'undo-stack.js'));
    stack.clearUndo();
    const ran = [];
    const a = stack.pushUndo({ label: 'a', undo: async () => { ran.push('a'); return true; } });
    const el = undoToast('A done.', a);
    stack.pushUndo({ label: 'b', undo: async () => { ran.push('b'); return true; } });
    byClass(el, 'kit-btn')[0].fire('click');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(ran, [], 'nothing is undone out of order');
    assert.equal(seen[seen.length - 1].kind, 'info');
    assert.match(seen[seen.length - 1].text, /newer change/);
    assert.deepEqual(await stack.undoLast(), { ok: true, label: 'b', reason: null });
    assert.deepEqual(await stack.undoLast(), { ok: true, label: 'a', reason: null });
  } finally { delete globalThis.__SA_TOAST_SPY__; T.restore(); uninstall(); }
});

test('core/toast.js imports the kit toast directly, never the kit barrel', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'core', 'toast.js'), 'utf8');
  assert.match(src, /from '\.\.\/components\/kit\/toast\.js'/);
  assert.doesNotMatch(src, /components\/kit\/index\.js/);
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ''), /innerHTML/);
});

test('the kit page lists the toast as K10', async () => {
  const { KIT } = await import(url('components', 'kit', 'index.js'));
  const e = KIT.find((x) => x.id === 'toast');
  assert.ok(e);
  assert.equal(e.k, 10);
  assert.equal(e.title, 'Toast');
  assert.equal(e.module, mod.default ?? e.module);
  assert.ok(e.module.toast === toast);
});
