'use strict';

// tests/r19-kit-tooltip.test.js — K7, the tooltip (1.9 Plan B, Task 11).
//
// tip(label, { keys }) is an attribute string for a control: a short label
// and key caps, nothing longer (a sentence belongs in a source card, so over
// 60 characters it throws). tipBubble() is the drawn bubble: the inverse
// plane, the label, one <kbd class="kit-key"> per key. The app's tooltip
// engine (components/popover.js initTips()) draws tipBubble for any
// [data-tip]: after a short hold on mouse hover, at once on keyboard focus,
// never on touch; it hides on pointer-out, focus-out, scroll, any press and
// Escape, passively, and is never a layer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const STYLES = path.join(SOCIAL, 'styles');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const css = () => strip(fs.readFileSync(path.join(STYLES, '13-kit-tooltip.css'), 'utf8'));
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let mod; let tip; let tipBubble;
test.before(async () => {
  mod = await import(url('components', 'kit', 'tooltip.js'));
  ({ tip, tipBubble } = mod);
});

// ── the three standard kit tests ────────────────────────────────────────────
test('tooltip: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('tooltip: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-tooltip.css'), []));
test('tooltip: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/tooltip.js'), []));

test('the states are label and label-and-key; specimens are drawn in flow', () => {
  assert.deepEqual([...mod.STATES], ['label', 'label-and-key']);
  for (const s of mod.SPECIMENS) assert.match(s.html, /class="kit-tip kit-tip--inline"/);
  const both = mod.SPECIMENS.find((s) => s.state === 'label-and-key').html;
  assert.ok((both.match(/<kbd class="kit-key">/g) || []).length >= 2);
});

// ── tip() ──────────────────────────────────────────────────────────────────
test('tip() returns the attribute string: data-tip, and data-tip-keys when there are keys', () => {
  assert.equal(tip('Questions', { keys: ['⇧', '⌘', 'K'] }), ' data-tip="Questions" data-tip-keys="⇧ ⌘ K"');
  assert.equal(tip('Refresh'), ' data-tip="Refresh"');
  assert.equal(tip('A & "B"'), ' data-tip="A &amp; &quot;B&quot;"');
});

test('a tooltip never holds a sentence: over 60 characters throws; so does an empty label or a key with a space', () => {
  assert.doesNotThrow(() => tip('x'.repeat(60)));
  assert.throws(() => tip('x'.repeat(61)), /60/);
  assert.throws(() => tip(''), /label/);
  assert.throws(() => tip('   '), /label/);
  assert.throws(() => tip('Go', { keys: ['⌘ K'] }), /key/);
});

// ── tipBubble() ────────────────────────────────────────────────────────────
test('tipBubble(): role="tooltip", the label, then one <kbd class="kit-key"> per key', () => {
  assert.equal(tipBubble({ label: 'Questions', keys: ['⇧', '⌘', 'K'] }),
    '<div class="kit-tip" role="tooltip"><span class="kit-tip__label">Questions</span>'
    + '<span class="kit-tip__keys"><kbd class="kit-key">⇧</kbd><kbd class="kit-key">⌘</kbd><kbd class="kit-key">K</kbd></span></div>');
  assert.equal(tipBubble({ label: '<b>' }), '<div class="kit-tip" role="tooltip"><span class="kit-tip__label">&lt;b&gt;</span></div>');
  assert.match(tipBubble({ label: 'x', inline: true }), /^<div class="kit-tip kit-tip--inline"/);
});

// ── the look ───────────────────────────────────────────────────────────────
test('the bubble is the inverse plane, a small radius, text at least 12px; it fades in with no travel or scale', () => {
  const c = css();
  const tipBlock = c.match(/\.kit-tip\s*\{([^}]*)\}/)[1];
  assert.match(tipBlock, /background:\s*var\(--inv\)/);
  assert.match(tipBlock, /color:\s*var\(--inv-text\)/);
  assert.match(tipBlock, /border-radius:\s*var\(--r-sm\)/);
  assert.match(tipBlock, /font-size:\s*var\(--fs-meta\)/);
  assert.match(tipBlock, /animation:\s*kit-tip-in var\(--dur-fast\) var\(--ease-fade\) both/);
  assert.match(c, /@keyframes kit-tip-in\s*\{\s*from\s*\{\s*opacity:\s*0;\s*\}\s*to\s*\{\s*opacity:\s*1;\s*\}\s*\}/);
  assert.ok(!/transform/.test(c), 'no transform anywhere in the tooltip partial');
});

test('a key cap is styled here, once: mono, a faint ring, the smallest type token at or above 12px', () => {
  const c = css();
  const key = c.match(/(^|\n)\.kit-key\s*\{([^}]*)\}/)[2];
  assert.match(key, /font-family:\s*var\(--font-mono\)/);
  assert.match(key, /font-size:\s*var\(--fs-stamp\)/);
  assert.match(key, /box-shadow:\s*inset 0 0 0 1px var\(--rule\)/);
  assert.match(c, /\.kit-tip \.kit-key\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px var\(--inv-rule\)/);
});

// ── the Questions button (the one-line shell edit) ─────────────────────────
test('the Questions button carries tip("Questions", ⇧ ⌘ K) and keeps its aria-label', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'layout', 'shell.js'), 'utf8');
  const line = src.split('\n').find((l) => l.includes('aria-label="Questions"'));
  assert.ok(line, 'the Questions button line');
  assert.match(line, /\$\{tip\('Questions', \{ keys: \['⇧', '⌘', 'K'\] \}\)\}/);
  assert.ok(!line.includes('data-tip="Questions ⇧⌘K"'));
  assert.match(line, /aria-keyshortcuts="Shift\+Meta\+K"/);
});

// ── the engine (components/popover.js initTips) ────────────────────────────
async function withTips(fn) {
  const doc = new KitDocument();
  const observers = [];
  class MO {
    constructor(cb) { this.cb = cb; this.on = false; observers.push(this); }
    observe() { this.on = true; }
    disconnect() { this.on = false; }
  }
  const restore = install(doc, { MutationObserver: MO });
  try {
    const pop = await import(url('components', 'popover.js'));
    pop.__resetTipsForTest();
    pop.initTips();
    await fn({ doc, pop, observers });
  } finally {
    restore();
  }
}
const bubble = (doc) => doc.getElementById('sa-tip');
// The person moves focus with Tab: the key, then the focus it lands.
const tabTo = (doc, el, key = 'Tab') => {
  doc.fire('keydown', { key, target: doc.activeElement });
  el._focusVisible = true;
  el.focus();
  doc.fire('focusin', { target: el });
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('initTips: a mouse hover shows the bubble after the hold, with the label and one kbd per key', async () => {
  await withTips(async ({ doc, pop }) => {
    const [btn] = await mount(doc, `<button aria-label="Questions" title="Questions ⇧⌘K"${tip('Questions', { keys: ['⇧', '⌘', 'K'] })}>?</button>`);
    doc.fire('pointerover', { target: btn, pointerType: 'mouse' });
    assert.equal(bubble(doc), null, 'not yet: the hold');
    await wait(pop.TIP_HOLD_MS + 40);
    const b = bubble(doc);
    assert.ok(b, 'shown after the hold');
    assert.equal(b.querySelector('.kit-tip__label').textContent, 'Questions');
    assert.equal(b.querySelectorAll('kbd.kit-key').length, 3);
    assert.equal(b.getAttribute('aria-hidden'), 'true', 'the control already has its name');
    assert.equal(btn.hasAttribute('title'), false, 'the native title is set aside while the bubble shows');
    doc.fire('pointerout', { target: btn, pointerType: 'mouse', relatedTarget: doc.body });
    assert.equal(bubble(doc), null, 'hidden on pointer-out');
    assert.equal(btn.getAttribute('title'), 'Questions ⇧⌘K', 'title restored');
  });
});

test('initTips: keyboard focus shows it at once; focus-out, a press, a key, Escape and scroll hide it, passively', async () => {
  await withTips(async ({ doc }) => {
    const [btn] = await mount(doc, `<button aria-label="Questions"${tip('Questions', { keys: ['⇧', '⌘', 'K'] })}>?</button>`);
    const show = () => { tabTo(doc, btn); assert.ok(bubble(doc), 'shown at once'); };
    show();
    doc.fire('focusout', { target: btn });
    assert.equal(bubble(doc), null, 'focus-out');
    for (const [name, ev] of [
      ['press', ['pointerdown', { target: btn, pointerType: 'mouse' }]],
      ['Escape', ['keydown', { key: 'Escape', target: btn }]],
      ['a key', ['keydown', { key: 'Enter', target: btn }]],
      ['scroll', ['scroll', { target: doc.body }]],
    ]) {
      show();
      const e = doc.fire(...ev);
      assert.equal(bubble(doc), null, `${name} hides it`);
      assert.equal(e.defaultPrevented, false, `${name}: passive`);
      assert.equal(e._stop, false, `${name}: not stopped`);
    }
  });
});

test('initTips: never on touch, never on a mouse focus, never a layer', async () => {
  await withTips(async ({ doc, pop }) => {
    const FL = await import(url('core', 'focus-layers.js'));
    FL.__resetFocusLayersForTest();
    const [btn] = await mount(doc, `<button aria-label="Go"${tip('Go')}>Go</button>`);
    doc.fire('pointerover', { target: btn, pointerType: 'touch' });
    await wait(pop.TIP_HOLD_MS + 40);
    assert.equal(bubble(doc), null, 'no touch tooltip');
    doc.fire('pointerdown', { target: btn, pointerType: 'mouse' });
    btn._focusVisible = false; btn.focus(); doc.fire('focusin', { target: btn });
    assert.equal(bubble(doc), null, 'a pointer focus is not a keyboard focus');
    tabTo(doc, btn);
    assert.ok(bubble(doc));
    assert.equal(FL.topLayer(), null, 'the tooltip is never a layer');
  });
});

test('initTips: a legacy data-tip with no data-tip-keys draws the whole string as the label, no caps', async () => {
  await withTips(async ({ doc }) => {
    const [btn] = await mount(doc, '<button aria-label="Questions" data-tip="Questions ⇧⌘K">?</button>');
    tabTo(doc, btn);
    assert.equal(bubble(doc).querySelector('.kit-tip__label').textContent, 'Questions ⇧⌘K');
    assert.equal(bubble(doc).querySelectorAll('kbd').length, 0);
  });
});

test('initTips: a re-render that removes the trigger while the bubble shows removes the bubble too', async () => {
  await withTips(async ({ doc, observers }) => {
    const [btn] = await mount(doc, `<button aria-label="Go"${tip('Go')}>Go</button>`);
    tabTo(doc, btn);
    assert.ok(bubble(doc));
    const live = observers.filter((o) => o.on);
    assert.equal(live.length, 1, 'one observer while a bubble shows');
    btn.remove();
    live[0].cb([]);
    assert.equal(bubble(doc), null, 'no orphan on <body>');
    assert.equal(observers.filter((o) => o.on).length, 0, 'the observer is gone with it');
  });
});

test('initTips: a mouse that leaves before the hold ends cancels the hold; nothing shows later', async () => {
  await withTips(async ({ doc, pop }) => {
    const [btn] = await mount(doc, `<button aria-label="Go"${tip('Go')}>Go</button>`);
    doc.fire('pointerover', { target: btn, pointerType: 'mouse' });
    await wait(pop.TIP_HOLD_MS / 3);
    doc.fire('pointerout', { target: btn, pointerType: 'mouse', relatedTarget: doc.body });
    await wait(pop.TIP_HOLD_MS + 40);
    assert.equal(bubble(doc), null, 'the hold was cancelled');
  });
});

test('initTips: focus shows at once only when the person moved it (Tab, an arrow, Home, End); returned focus shows nothing', async () => {
  await withTips(async ({ doc }) => {
    const [btn] = await mount(doc, `<button aria-label="Questions"${tip('Questions', { keys: ['⇧', '⌘', 'K'] })}>?</button>`);
    const other = doc.createElement('button'); doc.body.appendChild(other);
    const reset = () => { doc.fire('focusout', { target: btn }); other.focus(); assert.equal(bubble(doc), null); };
    for (const key of ['Tab', 'ArrowDown', 'ArrowRight', 'Home', 'End']) {
      tabTo(doc, btn, key);
      assert.ok(bubble(doc), `${key} then focusin: shown`);
      reset();
    }
    for (const key of ['Escape', 'Enter', ' ']) {
      tabTo(doc, btn, key);
      assert.equal(bubble(doc), null, `${JSON.stringify(key)} then focusin (focus returned by code): nothing`);
      reset();
    }
    btn._focusVisible = true; btn.focus(); doc.fire('focusin', { target: btn });
    assert.equal(bubble(doc), null, 'a focusin with no key before it: nothing');
    reset();
    tabTo(doc, btn);
    doc.fire('focusout', { target: btn });
    btn.focus(); doc.fire('focusin', { target: btn });
    assert.equal(bubble(doc), null, 'one Tab shows once; a later focus with no key shows nothing');
  });
});
