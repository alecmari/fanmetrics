'use strict';

// tests/r19-kit-sheet.test.js — K11, the sheet and the modal (1.9 Plan B,
// Task 10). Markup only: a sheet is for a task or a detail (from the right,
// or from the bottom), a modal is for a decision (two or three actions), and
// a scrim is the dimmed backdrop a caller mounts them in. The behaviour
// (Escape, Tab, focus return) is core/focus-layers.js, tested in
// tests/r19-b-focus-layers.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const KIT = path.join(SOCIAL, 'components', 'kit');
const CSS_FILE = path.join(SOCIAL, 'styles', '13-kit-sheet.css');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
let mod; let sheet; let modal; let scrim;

test.before(async () => {
  mod = await import(pathToFileURL(path.join(KIT, 'sheet.js')).href);
  ({ sheet, modal, scrim } = mod);
});

// ── the three standard kit tests ────────────────────────────────────────────
test('sheet: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('sheet: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-sheet.css'), []));
test('sheet: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/sheet.js'), []));

// ── the brief's own ─────────────────────────────────────────────────────────
test('the states are open, no-title and with-foot, plus the close button\'s focus ring', () => {
  assert.deepEqual([...mod.STATES], ['open', 'no-title', 'with-foot', 'focus']);
  assert.ok(Object.isFrozen(mod.STATES) && Object.isFrozen(mod.SPECIMENS));
  for (const s of mod.SPECIMENS) assert.ok(s.label && s.html, `${s.state} has a label and html`);
});

test('no-title: a modal with a message and two buttons, no title and no close button', () => {
  const sp = mod.SPECIMENS.find((s) => s.state === 'no-title');
  assert.ok(sp, 'a no-title specimen');
  assert.equal((sp.html.match(/class="kit-modal"/g) || []).length, 1, 'one modal');
  assert.doesNotMatch(sp.html, /kit-modal__title|kit-modal__head/, 'no title, no head');
  assert.doesNotMatch(sp.html, /aria-label="Close"/, 'no close button');
  assert.match(sp.html, /aria-labelledby="([^"]+)-body"/, 'labelled by its message');
  assert.match(sp.html, /<p class="kit-modal__text">[^<]+<\/p>/);
  assert.equal((sp.html.match(/<button /g) || []).length, 2, 'two buttons');
});

test('sheet and modal both carry role="dialog", aria-modal="true" and aria-labelledby their title', () => {
  for (const html of [
    sheet({ id: 'rel', title: 'Release details', body: '<p>b</p>' }),
    modal({ id: 'leave', title: 'Leave without saving?', body: '<p>b</p>', actions: '' }),
  ]) {
    assert.match(html, /role="dialog"/);
    assert.match(html, /aria-modal="true"/);
    const by = /aria-labelledby="([^"]+)"/.exec(html);
    assert.ok(by, 'labelled');
    assert.ok(html.includes(`id="${by[1]}"`), 'the label points at an element in the markup');
    assert.ok(!/<(section|div)[^>]*role="dialog"[^>]*aria-label=/.test(html), 'the title is the name once; no aria-label beside it');
  }
});

test('sheet comes from the right by default, or from the bottom', () => {
  assert.match(sheet({ id: 's', title: 'T', body: '' }), /^<section class="kit-sheet kit-sheet--right"/);
  assert.match(sheet({ id: 's', title: 'T', body: '', side: 'bottom' }), /^<section class="kit-sheet kit-sheet--bottom"/);
  assert.throws(() => sheet({ id: 's', title: 'T', side: 'left' }), /side/);
});

test('with-foot: a foot adds the foot row and its state class; without one there is none', () => {
  const plain = sheet({ id: 's', title: 'T', body: 'b' });
  assert.ok(!plain.includes('kit-sheet__foot') && !plain.includes('kit-sheet--with-foot'));
  const footed = sheet({ id: 's', title: 'T', body: 'b', foot: '<button>Save</button>' });
  assert.ok(footed.includes('kit-sheet--with-foot'));
  assert.ok(footed.includes('<footer class="kit-sheet__foot"><button>Save</button></footer>'));
});

test('the close button is a kit icon button with an accessible name and a delegated action', () => {
  const html = sheet({ id: 's', title: 'T', body: '' });
  assert.match(html, /<button type="button" class="kit-btn kit-btn--quiet kit-btn--sm kit-btn--icon" aria-label="Close" data-action="kit-overlay-close">/);
  assert.match(sheet({ id: 's', title: 'T', body: '', closeAction: 'evs-close' }), /data-action="evs-close"/);
});

test('a modal holds its actions in a foot, and may leave out the close button', () => {
  const html = modal({ id: 'm', title: 'Leave?', body: 'b', actions: '<button>Leave</button>' });
  assert.ok(html.includes('<footer class="kit-modal__foot"><button>Leave</button></footer>'));
  assert.ok(html.includes('aria-label="Close"'));
  assert.ok(!modal({ id: 'm', title: 'Leave?', body: 'b', closable: false }).includes('aria-label="Close"'));
});

test('a modal without a title is labelled by its body (the confirm dialog with a message only)', () => {
  const html = modal({ id: 'm', body: 'Remove this persona?', closable: false });
  assert.match(html, /aria-labelledby="m-body"/);
  assert.ok(html.includes('<div class="kit-modal__body" id="m-body" data-scroll-preserve="m-body">Remove this persona?</div>'));
  assert.ok(!html.includes('kit-modal__head'), 'no empty head');
});

test('a body that scrolls keeps its place across a repaint (data-scroll-preserve keyed by the dialog id)', () => {
  assert.ok(sheet({ id: 'rel', title: 'T', body: 'b' }).includes('<div class="kit-sheet__body" data-scroll-preserve="rel-body">b</div>'));
  assert.ok(modal({ id: 'm', title: 'T', body: 'b' }).includes('data-scroll-preserve="m-body"'));
});

test('sheet needs an id and a title; modal needs an id', () => {
  assert.throws(() => sheet({ title: 'T' }), /id/);
  assert.throws(() => sheet({ id: 's' }), /title/);
  assert.throws(() => modal({ title: 'T' }), /id/);
});

test('titles and ids are escaped; body, foot and actions pass through', () => {
  const html = sheet({ id: 'a"b', title: '<b>Tom & "Jerry"</b>', body: '<i>x</i>', foot: '<u>y</u>' });
  assert.ok(html.includes('&lt;b&gt;Tom &amp; &quot;Jerry&quot;&lt;/b&gt;'));
  assert.ok(html.includes('id="a&quot;b"') && html.includes('aria-labelledby="a&quot;b-title"'));
  assert.ok(html.includes('<i>x</i>') && html.includes('<u>y</u>'));
});

test('scrim is fixed in real use and contained on the kit page by its inline modifier', () => {
  assert.match(scrim({ body: 'x' }), /^<div class="kit-scrim"><div class="kit-scrim__veil" aria-hidden="true"><\/div>x<\/div>$/);
  assert.match(scrim({ body: 'x', inline: true }), /^<div class="kit-scrim kit-scrim--inline">/);
  assert.match(scrim({ id: 'z', body: '', action: 'close-it' }), /<div class="kit-scrim__veil" aria-hidden="true" data-action="close-it"><\/div>/);
  const css = strip(fs.readFileSync(CSS_FILE, 'utf8'));
  assert.match(css, /\.kit-scrim\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /\.kit-scrim--inline\s*\{[^}]*position:\s*relative/);
  for (const s of mod.SPECIMENS) assert.ok(s.html.includes('kit-scrim--inline'), `${s.state} is framed on the page`);
});

test('material: opaque overlay plane, the modal elevation, card corners; a sheet squares the edge it is attached to', () => {
  const css = strip(fs.readFileSync(CSS_FILE, 'utf8'));
  for (const sel of ['\\.kit-sheet', '\\.kit-modal']) {
    const rule = new RegExp(`${sel}\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(rule, `${sel} rule`);
    assert.match(rule[1], /background:\s*var\(--sf-overlay\)/);
    assert.match(rule[1], /box-shadow:\s*var\(--elev-modal\)/);
  }
  assert.match(css, /\.kit-modal\s*\{[^}]*border-radius:\s*var\(--r-card\)/);
  assert.match(css, /\.kit-sheet--right\s*\{[^}]*border-radius:\s*var\(--r-card\) 0 0 var\(--r-card\)/);
  assert.match(css, /\.kit-sheet--bottom\s*\{[^}]*border-radius:\s*var\(--r-card\) var\(--r-card\) 0 0/);
});

test('motion: sheets enter over --dur-slow on --ease-enter with no overshoot and leave over --dur on --ease-exit', () => {
  const css = strip(fs.readFileSync(CSS_FILE, 'utf8'));
  assert.match(css, /\.kit-sheet\s*\{[^}]*animation:\s*kit-sheet-in-right var\(--dur-slow\) var\(--ease-enter\) both/);
  assert.match(css, /\.kit-sheet--bottom\s*\{[^}]*animation-name:\s*kit-sheet-in-bottom/);
  assert.match(css, /\.kit-sheet\.is-closing\s*\{[^}]*animation:\s*kit-sheet-out-right var\(--dur\) var\(--ease-exit\) both/);
  assert.match(css, /\.kit-modal\s*\{[^}]*animation:\s*kit-modal-in var\(--dur\) var\(--ease-enter\) both/);
  assert.match(css, /\.kit-scrim__veil\s*\{[^}]*animation:\s*kit-scrim-in var\(--dur-fast\) var\(--ease-fade\) both/);
  assert.doesNotMatch(css, /--spring|scale\(/, 'nothing springs or scales');
  // The sheet keyframes travel from their edge only; the modal rises a few pixels.
  assert.match(css, /@keyframes kit-sheet-in-right\s*\{\s*from\s*\{\s*transform:\s*translateX\(100%\);?\s*\}/);
  assert.match(css, /@keyframes kit-sheet-in-bottom\s*\{\s*from\s*\{\s*transform:\s*translateY\(100%\);?\s*\}/);
  assert.match(css, /@keyframes kit-modal-in\s*\{\s*from\s*\{\s*opacity:\s*0;\s*transform:\s*translateY\(var\(--space-2\)\);?\s*\}/);
});

test('the kit lists K11 between the field and the tray', async () => {
  const { KIT: list } = await import(pathToFileURL(path.join(KIT, 'index.js')).href);
  const ids = list.map((e) => `${e.k}:${e.id}`);
  assert.ok(ids.includes('11:sheet'));
  const ks = list.map((e) => e.k);
  assert.deepEqual(ks, [...ks].sort((a, b) => a - b), 'K order');
  const entry = list.find((e) => e.id === 'sheet');
  assert.equal(entry.title, 'Sheet and modal');
});

test('every specimen has its own ids (the page holds them all at once)', () => {
  const ids = mod.SPECIMENS.flatMap((s) => [...s.html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  assert.equal(new Set(ids).size, ids.length);
});

test('the focus specimen forces the close button\'s ring, nothing else', () => {
  const f = mod.SPECIMENS.find((s) => s.state === 'focus');
  assert.equal((f.html.match(/is-focus/g) || []).length, 1);
  assert.match(f.html, /class="kit-btn [^"]*is-focus[^"]*" aria-label="Close"/);
});

// ── the confirm dialog draws with the kit modal (core/toast.js) ─────────────
test('confirmModal draws the kit modal, its buttons are kit buttons, and it opens on the one stack', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'core', 'toast.js'), 'utf8');
  // Fix round 1 (B3): straight from the two kit modules, not the barrel.
  assert.match(src, /import \{ modal as kitModal \} from '\.\.\/components\/kit\/sheet\.js';/);
  assert.match(src, /import \{ button as kitButton \} from '\.\.\/components\/kit\/button\.js';/);
  assert.doesNotMatch(src, /components\/kit\/index\.js/);
  // R72: the confirm is a question asked over everything: the top rank.
  assert.match(src, /rank: LAYER_RANK\.confirm/);
  assert.match(src, /kitModal\(\{/);
  assert.match(src, /pushLayer\(\{/);
  assert.doesNotMatch(src, /addEventListener\('keydown'/, 'no private keydown listener: the stack owns the keys');
});

// A3: a confirm that cannot be drawn is declined, and the failure is logged.
test('confirmModal: a dialog that cannot be drawn resolves false and logs why', async () => {
  const toast = await import(pathToFileURL(path.join(SOCIAL, 'core', 'toast.js')).href);
  const mk = (tag) => ({
    tag, attrs: {}, kids: [], className: '', id: '', textContent: '', classList: { add() {}, remove() {} },
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.kids.push(c); return c; },
  });
  const saved = globalThis.document;
  const calls = [];
  const orig = console.error;
  console.error = (...a) => { calls.push(a.map(String).join(' ')); };
  try {
    globalThis.document = {
      body: mk('body'),
      activeElement: null,
      getElementById: () => null,
      createElement: (tag) => { if (tag === 'footer') throw new Error('no footer here'); return mk(tag); },
      createElementNS: (ns, tag) => mk(tag),
      createTextNode: (t) => ({ text: t }),
    };
    const answer = await toast.confirmModal({ message: 'Remove this note?' });
    assert.equal(answer, false, 'declined, never thrown');
    assert.equal(calls.length, 1);
    assert.match(calls[0], /^\[toast\] confirm dialog draw failed/);
    assert.match(calls[0], /no footer here/);
  } finally {
    console.error = orig;
    if (saved === undefined) delete globalThis.document; else globalThis.document = saved;
  }
});

// ── the confirm's node builder (core/markup-nodes.js): no innerHTML ────────
test('nodesFromMarkup builds the kit modal node by node, decodes escaped text and drops event handlers', async () => {
  const { nodesFromMarkup } = await import(pathToFileURL(path.join(SOCIAL, 'core', 'markup-nodes.js')).href);
  const mk = (tag) => ({
    tag, attrs: {}, kids: [], className: '', id: '', textContent: '',
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.kids.push(c); return c; },
  });
  const doc = { createElement: mk, createElementNS: (ns, tag) => ({ ...mk(tag), ns }), createTextNode: (t) => ({ text: t }) };
  const [root] = nodesFromMarkup(modal({
    id: 'c1', body: '<p class="kit-modal__text">Tom &amp; &quot;Jerry&quot; &lt;3</p>', closable: false,
    actions: '<button type="button" onclick="x()" data-action="go"><span class="kit-btn__label">Go</span></button>',
  }), doc);
  assert.equal(root.tag, 'div');
  assert.equal(root.className, 'kit-modal');
  assert.equal(root.id, 'c1');
  assert.equal(root.attrs.role, 'dialog');
  assert.equal(root.attrs['aria-labelledby'], 'c1-body');
  const body = root.kids[0];
  assert.equal(body.kids[0].textContent, 'Tom & "Jerry" <3', 'entities decode to text, never markup');
  const btn = root.kids[1].kids[0];
  assert.equal(btn.attrs['data-action'], 'go');
  assert.equal(btn.attrs.onclick, undefined, 'an event-handler attribute is never set');
  assert.equal(btn.kids[0].textContent, 'Go');
  assert.throws(() => nodesFromMarkup('<div><span></div>', doc), /unexpected/);
});
