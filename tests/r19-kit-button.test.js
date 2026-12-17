'use strict';

// tests/r19-kit-button.test.js — K1, the button and the icon button (1.9 Plan
// B, Task 7). Four kinds (primary, plain, quiet, danger), two sizes (md, sm),
// eight states (rest, hover, pressed, focus, working, done, failed, off). The
// morph button is the progress and the receipt: a handler outside the kit
// swaps its inner HTML with morphState() and sets data-morph.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const KIT = path.join(SOCIAL, 'components', 'kit');
const STYLES = path.join(SOCIAL, 'styles');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const css = () => strip(fs.readFileSync(path.join(STYLES, '13-kit-button.css'), 'utf8'));

// Every innermost rule of a stylesheet as { selector, body, media }.
function rules(text) {
  const out = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '{') { stack.push({ prelude: text.slice(start, i).trim(), at: i + 1 }); start = i + 1; }
    else if (text[i] === '}') {
      const open = stack.pop();
      if (!open) continue;
      const body = text.slice(open.at, i);
      if (!body.includes('{')) {
        out.push({ selector: open.prelude.replace(/\s+/g, ' '), body, media: stack.map((s) => s.prelude).filter((p) => p.startsWith('@')).join(' ') });
      }
      start = i + 1;
    }
  }
  return out;
}
// Split a selector list on its top-level commas.
function splitList(sel) {
  const parts = []; let depth = 0; let cur = '';
  for (const c of sel) {
    if (c === '(') depth += 1;
    if (c === ')') depth -= 1;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  return parts.map((x) => x.trim()).filter(Boolean);
}
const cmp = (x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
// Specificity [ids, classes/attributes/pseudo-classes, elements] of ONE
// selector; :is() and :not() take their most specific argument.
function specificity(sel) {
  let a = 0; let b = 0; let c = 0;
  const rest = sel.replace(/:(is|not|where)\(((?:[^()]|\([^()]*\))*)\)/g, (m, fn, args) => {
    if (fn !== 'where') {
      const best = splitList(args).map(specificity).sort(cmp).pop();
      a += best[0]; b += best[1]; c += best[2];
    }
    return '';
  });
  a += (rest.match(/#[\w-]+/g) || []).length;
  b += (rest.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) || []).length;
  c += (rest.match(/(?:^|[\s>+~])[a-z][\w-]*/gi) || []).length;
  return [a, b, c];
}
const RELEASE = [0, 2, 0]; // [data-pressing="0"]:not(:active), 25-shell-motion.css, sorts after 13-*

const declNames = (body) => body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => d.slice(0, d.indexOf(':')).trim());

let mod;
let button;
let iconButton;
let morphButton;
let morphState;
test.before(async () => {
  mod = await import(pathToFileURL(path.join(KIT, 'button.js')).href);
  ({ button, iconButton, morphButton, morphState } = mod);
});

const ICON = '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>';

// ── the three standard kit tests ────────────────────────────────────────────
test('button: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('button: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-button.css'), []));
test('button: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/button.js'), []));

// ── the brief's own ─────────────────────────────────────────────────────────
test('the states are the brief seven plus failed, frozen, in order', () => {
  assert.deepEqual([...mod.STATES], ['rest', 'hover', 'pressed', 'focus', 'working', 'done', 'failed', 'off']);
  assert.ok(Object.isFrozen(mod.STATES));
  assert.ok(Object.isFrozen(mod.SPECIMENS));
  for (const s of mod.SPECIMENS) {
    assert.ok(s.label && s.html, `${s.state} has a label and html`);
    assert.match(s.label, /^[A-Z][^A-Z]*$/, `${s.state} label is sentence case`);
  }
});

test('iconButton without label throws', () => {
  assert.throws(() => iconButton({ icon: ICON }), /label/);
  assert.throws(() => iconButton({ icon: ICON, label: '' }), /label/);
  assert.throws(() => iconButton({ icon: ICON, label: '   ' }), /label/);
});

test('iconButton without an icon throws', () => {
  assert.throws(() => iconButton({ label: 'Add' }), /icon/);
  assert.throws(() => iconButton({ label: 'Add', icon: '  ' }), /icon/);
});

test('iconButton names itself with aria-label and hides its glyph', () => {
  const html = iconButton({ icon: ICON, label: 'Add "a" note', action: 'add' });
  assert.match(html, /^<button type="button" class="kit-btn kit-btn--plain kit-btn--md kit-btn--icon"/);
  assert.ok(html.includes('aria-label="Add &quot;a&quot; note"'));
  assert.ok(html.includes('data-action="add"'));
  assert.ok(html.includes(`<span class="kit-btn__icon" aria-hidden="true">${ICON}</span>`), 'the icon passes through unescaped');
  assert.ok(!html.includes('kit-btn__label'), 'no visible label');
});

test('button draws a real button with its kind, size, icon and escaped label', () => {
  const html = button({ label: 'Save <view> & "go"', icon: ICON, kind: 'primary', size: 'sm', action: 'save', title: 'Save "it"' });
  assert.match(html, /^<button type="button" class="kit-btn kit-btn--primary kit-btn--sm"/);
  assert.ok(html.includes('data-action="save"'));
  assert.ok(html.includes('title="Save &quot;it&quot;"'));
  assert.ok(html.includes('<span class="kit-btn__label">Save &lt;view&gt; &amp; &quot;go&quot;</span>'));
  assert.ok(html.includes(ICON), 'the icon is markup the caller built');
  assert.ok(html.indexOf(ICON) < html.indexOf('kit-btn__label'), 'the icon leads the label');
});

test('button defaults to plain and md, and has no stray attributes', () => {
  const html = button({ label: 'Cancel' });
  assert.equal(html, '<button type="button" class="kit-btn kit-btn--plain kit-btn--md"><span class="kit-btn__label">Cancel</span></button>');
});

test('button refuses an unknown kind or size, and a missing label', () => {
  assert.throws(() => button({ label: 'x', kind: 'loud' }), /kind/);
  assert.throws(() => button({ label: 'x', size: 'lg' }), /size/);
  assert.throws(() => button({}), /label/);
  assert.throws(() => iconButton({ icon: ICON, label: 'x', kind: 'nope' }), /kind/);
});

test('dataAttrs become escaped data-* attributes; a bad name throws', () => {
  const html = button({ label: 'Open', action: 'open', dataAttrs: { id: 'a"b', 'row-2': 7 } });
  assert.ok(html.includes('data-id="a&quot;b"'));
  assert.ok(html.includes('data-row-2="7"'));
  for (const bad of ['Id', 'x y', 'a"b', 'on_click', '', 'é']) {
    assert.throws(() => button({ label: 'x', dataAttrs: { [bad]: 1 } }), /data/, `"${bad}" is refused`);
  }
  assert.throws(() => button({ label: 'x', dataAttrs: { action: 'y' } }), /action/, 'data-action is set through action only');
});

test('off has disabled and no data-action', () => {
  for (const html of [
    button({ label: 'Save', action: 'save', disabled: true }),
    iconButton({ icon: ICON, label: 'Add', action: 'add', disabled: true }),
  ]) {
    assert.match(html, /\sdisabled[\s>]/);
    assert.ok(!html.includes('data-action'));
  }
  const off = mod.SPECIMENS.find((s) => s.state === 'off').html;
  assert.ok(!off.includes('data-action'));
  assert.ok((off.match(/\sdisabled[\s>]/g) || []).length >= 5, 'every button of the off row is disabled');
});

test('offFocusable: the off look with aria-disabled, no disabled, no data-action; off CSS covers both (R124)', () => {
  const html = button({ label: 'Compare', action: 'compare-toggle', disabled: true, offFocusable: true });
  assert.match(html, /\saria-disabled="true"/);
  assert.doesNotMatch(html, /\sdisabled[\s>]/);
  assert.ok(!html.includes('data-action'));
  assert.doesNotMatch(button({ label: 'Save', action: 'save', offFocusable: true }), /aria-disabled/, 'only with disabled');
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'styles', '13-kit-button.css'), 'utf8');
  assert.match(css, /\.kit-btn:is\(:disabled, \[aria-disabled="true"\]\) \{/);
  assert.ok(!/:not\(:disabled\):(hover|active)/.test(css), 'no hover or press on either off form');
});

test('morphState returns the inner HTML of each of the four states and refuses others', () => {
  const idle = morphState('idle', 'Export report');
  assert.equal(idle, '<span class="kit-btn__label">Export report</span>');
  const working = morphState('working', 'Exporting');
  assert.ok(working.includes('kit-btn__spin'), 'working has the spinner');
  assert.ok(working.includes('<span class="kit-btn__label">Exporting</span>'), 'and keeps the word');
  const done = morphState('done', 'Exported');
  assert.ok(done.includes('kit-btn__tick'), 'done has the tick');
  assert.ok(done.includes('<span class="kit-btn__label">Exported</span>'));
  const failed = morphState('failed', 'Not exported');
  assert.ok(failed.includes('kit-btn__fail'), 'failed has its glyph');
  assert.ok(failed.includes('<span class="kit-btn__label">Not exported</span>'));
  assert.ok(morphState('idle', '<b>').includes('&lt;b&gt;'), 'the text is escaped');
  assert.throws(() => morphState('busy', 'x'), /state/);
});

test('morphButton starts idle and carries data-morph for the handler', () => {
  const html = morphButton({ label: 'Export report', action: 'export', kind: 'primary', dataAttrs: { id: 'r1' } });
  assert.match(html, /^<button type="button" class="kit-btn kit-btn--primary kit-btn--md kit-btn--morph"/);
  assert.ok(html.includes('data-action="export"'));
  assert.ok(html.includes('data-morph="idle"'));
  assert.ok(html.includes('data-id="r1"'));
  assert.ok(html.includes(morphState('idle', 'Export report')));
  assert.ok(!html.includes('aria-busy'));
  assert.equal(mod.MORPH_DONE_MS, 2000, 'done returns to idle after 2000 ms');
  assert.throws(() => morphButton({ label: 'x', dataAttrs: { morph: 'done' } }), /morph/);
});

test('working has aria-busy="true" and the spinner, on every kind', () => {
  const w = mod.SPECIMENS.find((s) => s.state === 'working').html;
  for (const kind of ['primary', 'plain', 'quiet', 'danger']) {
    const one = w.match(new RegExp(`<button[^>]*kit-btn--${kind}[^>]*>[\\s\\S]*?</button>`));
    assert.ok(one, `the working row has a ${kind} button`);
    assert.match(one[0], /aria-busy="true"/);
    assert.match(one[0], /data-morph="working"/);
    assert.ok(one[0].includes('kit-btn__spin'));
    assert.ok(one[0].includes('kit-btn__label'), 'the word stays');
  }
});

test('done has the tick and the green done token', () => {
  const d = mod.SPECIMENS.find((s) => s.state === 'done').html;
  assert.ok(d.includes('data-morph="done"') && d.includes('kit-btn__tick'));
  const done = rules(css()).filter((r) => r.selector.includes('[data-morph="done"]'));
  assert.ok(done.length, 'the partial styles the done state');
  const body = done.map((r) => r.body).join(';');
  assert.match(body, /background:\s*var\(--good\)/, 'a solid green receipt');
  assert.match(body, /color:\s*var\(--inv-text\)/, 'in the inverse plane ink');
  assert.ok(rules(css()).some((r) => !r.media && r.selector === '.kit-btn__tick' && /color:\s*var\(--inv-text\)/.test(r.body)), 'the tick in the same ink');
});

test('the done tick draws in once over --dur, and is simply there where motion is off', () => {
  assert.match(morphState('done', 'x'), /<path [^>]*pathLength="1"/);
  const all = rules(css());
  const tick = all.find((r) => !r.media && r.selector === '.kit-btn__tick path');
  assert.ok(tick, 'the tick path rule');
  assert.match(tick.body, /stroke-dasharray:\s*1/);
  assert.match(tick.body, /stroke-dashoffset:\s*0/, 'its rest is fully drawn');
  assert.match(tick.body, /animation:\s*kit-btn-draw var\(--dur\) var\(--ease-standard\) both/, 'one shot, no loop');
  assert.doesNotMatch(tick.body, /infinite/);
  assert.match(css(), /@keyframes kit-btn-draw\s*\{\s*from\s*\{\s*stroke-dashoffset:\s*1;\s*\}\s*to\s*\{\s*stroke-dashoffset:\s*0;\s*\}\s*\}/);
  for (const id of ['reduced', 'instant']) {
    assert.ok(all.some((r) => !r.media && r.selector.includes(`data-motion="${id}"`) && r.selector.includes('kit-btn__tick path')
      && /animation:\s*none/.test(r.body)), `no draw on ${id}`);
  }
  assert.ok(all.some((r) => /prefers-reduced-motion:\s*reduce/.test(r.media) && r.selector.includes('kit-btn__tick path')
    && /animation:\s*none/.test(r.body)), 'no draw under Reduce Motion');
});

test('failed is a glyph and a word in the red ink, a result not a pointer state', () => {
  const f = mod.SPECIMENS.find((s) => s.state === 'failed').html;
  assert.ok(f.includes('data-morph="failed"') && f.includes('kit-btn__fail') && f.includes('kit-btn__label'));
  const body = rules(css()).filter((r) => r.selector.includes('[data-morph="failed"]')).map((r) => r.body).join(';');
  assert.match(body, /var\(--bad-sf\)/);
  assert.match(body, /var\(--bad-ink\)/);
});

test('the press rule is scale(.97) over --dur-micro and returns on --spring-press', () => {
  const all = rules(css());
  const press = all.filter((r) => !r.media && /\.kit-btn\[data-pressing="1"\]/.test(r.selector) && /\.kit-btn\.is-pressed/.test(r.selector));
  assert.ok(press.some((r) => /transform:\s*scale\(\.97\)/.test(r.body)), 'pressed (and the forcing class) is scale(.97)');
  const base = all.find((r) => !r.media && r.selector === '.kit-btn');
  assert.ok(base, 'the base rule');
  assert.match(base.body, /transition:[^;]*transform var\(--dur-micro\) var\(--ease-standard\)/, 'it presses over --dur-micro');
  assert.doesNotMatch(css(), /--spring/, 'the kit partial does not carry the spring itself');
  // The return is THE press return in 25-shell-motion.css (Task 5): every
  // element materialize.js marks [data-pressing] releases on --spring-press.
  // A kit button is marked: its class has a token containing "btn".
  const shell = strip(fs.readFileSync(path.join(STYLES, '25-shell-motion.css'), 'utf8'));
  const release = rules(shell).find((r) => r.selector === '[data-pressing="0"]:not(:active)');
  assert.ok(release && /transform var\(--dur-slow\) var\(--spring-press\)/.test(release.body), 'the release springs');
  const tokens = button({ label: 'x' }).match(/class="([^"]+)"/)[1].split(/\s+/);
  assert.ok(tokens.some((t) => t.includes('btn')), 'materialize.js marks it as a button-family control');
  assert.ok(!tokens.some((t) => /row|card|tile|cell|seg|tabs?$/.test(t)), 'and never as structure');
  // No kit rule outranks the release rule's transition (a tie loses: the
  // release sorts later, in 25-shell-motion.css).
  for (const r of all.filter((x) => declNames(x.body).includes('transition'))) {
    for (const sel of splitList(r.selector)) assert.ok(cmp(specificity(sel), RELEASE) <= 0, `${sel} would outrank the release`);
  }
});

test('no scale where the Motion setting says no scale; the tone step stays', () => {
  const all = rules(css());
  const drops = (pred) => all.some((r) => pred(r) && /is-pressed/.test(r.selector) && /data-pressing="1"/.test(r.selector)
    && /transform:\s*none/.test(r.body) && !/background/.test(r.body));
  assert.ok(drops((r) => !r.media && r.selector.includes('html:is(') && r.selector.includes('[data-motion="instant"]')), 'Instant');
  assert.ok(drops((r) => !r.media && r.selector.includes('html:is(') && r.selector.includes('[data-motion="reduced"]')), 'Reduced');
  assert.ok(drops((r) => /prefers-reduced-motion:\s*reduce/.test(r.media)), 'macOS Reduce Motion');
  // Each drop outranks the scale rule (or ties it and sorts after it).
  const scale = specificity('.kit-btn[data-pressing="1"]');
  assert.ok(cmp(specificity('html:is([data-motion="reduced"], [data-motion="instant"]) .kit-btn:is([data-pressing="1"], .is-pressed)'), scale) > 0);
});

test('a kit button takes no press brightness filter (it states its own pressed tone)', () => {
  const shell = rules(strip(fs.readFileSync(path.join(STYLES, '25-shell-motion.css'), 'utf8')));
  const bright = shell.filter((r) => !r.media && /filter:\s*brightness/.test(r.body));
  assert.ok(bright.length, '25-shell-motion.css still has the press filter');
  const none = rules(css()).find((r) => !r.media && /filter:\s*none/.test(r.body));
  assert.ok(none, 'the kit sets filter: none');
  for (const s of [':active', '[data-pressing="1"]', '.is-pressed']) assert.ok(none.selector.includes(s), `for ${s}`);
  const mine = splitList(none.selector).map(specificity).sort(cmp)[0];
  for (const r of bright) for (const sel of splitList(r.selector)) {
    assert.ok(cmp(mine, specificity(sel)) > 0, `filter: none (${mine}) beats ${sel} (${specificity(sel)})`);
  }
});

test('keyboard focus keeps the button transition', () => {
  const focusTr = rules(css()).filter((r) => !r.media && declNames(r.body).includes('transition') && r.selector.includes(':focus-visible'));
  assert.ok(focusTr.length, 'the transition is restated for :focus-visible');
  const body = focusTr.map((r) => r.body).join(';');
  for (const leg of ['background-color var(--dur-fast)', 'transform var(--dur-micro)', 'outline-color var(--dur-fast)']) assert.ok(body.includes(leg), leg);
  const global = specificity('button:focus-visible'); // 00-base.css, sets its own transition
  for (const r of focusTr) for (const sel of splitList(r.selector)) {
    assert.ok(cmp(specificity(sel), global) > 0, `${sel} beats button:focus-visible`);
    assert.ok(cmp(specificity(sel), RELEASE) <= 0, `${sel} does not outrank the press release`);
  }
  assert.match(strip(fs.readFileSync(path.join(STYLES, '00-base.css'), 'utf8')), /button:focus-visible,[\s\S]*?transition:/);
});

// R39: a button's 1px inset ring is its edge, not a shadow. Hover is a tone
// change: it never transforms, never lifts, never gains an outer shadow.
test('hover is a tone change: no transform, and any box-shadow is only a 1px inset rule ring', () => {
  const hovers = rules(css()).filter((r) => /:hover|\.is-hover/.test(r.selector));
  assert.ok(hovers.length >= 4, 'every kind has a hover');
  for (const kind of ['primary', 'plain', 'quiet', 'danger']) {
    assert.ok(hovers.some((r) => r.selector.includes(`kit-btn--${kind}`)), `${kind} has a hover`);
  }
  for (const r of hovers) {
    const d = r.body.split(';').map((x) => x.trim()).filter(Boolean);
    for (const decl of d) {
      const name = decl.slice(0, decl.indexOf(':')).trim();
      const value = decl.slice(decl.indexOf(':') + 1).trim();
      assert.match(name, /^(background(-color)?|box-shadow)$/, `${r.selector} sets ${name}`);
      if (name === 'box-shadow') assert.match(value, /^inset 0 0 0 1px var\(--rule(-faint|-strong)?\)$/, `${r.selector}: ${value}`);
    }
  }
  const plain = hovers.find((r) => r.selector.includes('kit-btn--plain'));
  assert.match(plain.body, /box-shadow:\s*inset 0 0 0 1px var\(--rule-strong\)/, 'plain\'s edge steps up, as in the mockup');
  // Each hover is written for the pseudo-class and the forcing class alike.
  for (const r of hovers) assert.ok(r.selector.includes(':hover') && r.selector.includes('.is-hover'), r.selector);
});

test('focus ring is 2 px accent with 2 px offset', () => {
  const focus = rules(css()).filter((r) => /:focus-visible/.test(r.selector) && /\.is-focus/.test(r.selector));
  assert.ok(focus.length, 'focus is styled for the pseudo-class and the forcing class');
  const body = focus.map((r) => r.body).join(';');
  assert.match(body, /outline:\s*var\(--focus-w\) solid var\(--interact\)/);
  assert.match(body, /outline-offset:\s*var\(--focus-off\)/);
  const base = strip(fs.readFileSync(path.join(STYLES, '00-base.css'), 'utf8'));
  assert.match(base, /--focus-w:\s*2px;/);
  assert.match(base, /--focus-off:\s*2px;/);
  for (const f of ['00-skins.css', '01-tokens.css']) {
    assert.doesNotMatch(fs.readFileSync(path.join(STYLES, f), 'utf8'), /--focus-(w|off):/, `${f} does not move the ring`);
  }
});

test('a danger button is red only in kind danger, never by state', () => {
  const all = rules(css());
  const pointer = all.filter((r) => /:hover|\.is-hover|:active|\.is-pressed|data-pressing|:focus-visible|\.is-focus/.test(r.selector));
  for (const r of pointer) {
    if (/--bad/.test(r.body)) assert.match(r.selector, /kit-btn--danger/, `${r.selector} turns red without being danger`);
  }
  // Every rule that uses the red reaches it through kind danger or the failed result.
  for (const r of all.filter((x) => /--bad/.test(x.body))) {
    assert.match(r.selector, /kit-btn--danger|data-morph="failed"|kit-btn__fail/, r.selector);
  }
  // In the hover, pressed and focus rows only the danger button has the danger class.
  for (const state of ['hover', 'pressed', 'focus']) {
    const html = mod.SPECIMENS.find((s) => s.state === state).html;
    for (const b of html.match(/<button[^>]*>/g)) {
      if (b.includes('kit-btn--danger')) continue;
      assert.ok(!/danger|failed/.test(b), `${state}: ${b}`);
    }
  }
});

test('each state row shows all four kinds in that state', () => {
  const FORCE = { hover: 'is-hover', pressed: 'is-pressed', focus: 'is-focus' };
  for (const s of mod.SPECIMENS) {
    for (const kind of ['primary', 'plain', 'quiet', 'danger']) {
      assert.ok(s.html.includes(`kit-btn--${kind}`), `${s.state} shows ${kind}`);
    }
    const buttons = s.html.match(/<button[^>]*>/g);
    if (FORCE[s.state]) for (const b of buttons) assert.ok(b.includes(FORCE[s.state]), `${s.state}: ${b}`);
    if (s.state === 'rest') for (const b of buttons) assert.doesNotMatch(b, /is-(hover|pressed|focus)|disabled|data-morph="(working|done|failed)"/);
  }
  const rest = mod.SPECIMENS.find((s) => s.state === 'rest').html;
  assert.ok(rest.includes('kit-btn--md') && rest.includes('kit-btn--sm'), 'rest shows both sizes');
  assert.ok(/kit-btn--md kit-btn--icon/.test(rest) && /kit-btn--sm kit-btn--icon/.test(rest), 'and an icon button in each size');
  for (const state of ['focus', 'off']) {
    assert.ok(mod.SPECIMENS.find((s) => s.state === state).html.includes('kit-btn--icon'), `${state} includes an icon button`);
  }
});

test('each sample keeps one verb through every state, and rows leave room for focus rings', () => {
  const words = (state) => [...mod.SPECIMENS.find((s) => s.state === state).html.matchAll(/kit-btn--(\w+) kit-btn--md(?! kit-btn--icon)[^>]*>(?:(?!<\/button>)[\s\S])*?<span class="kit-btn__label">([^<]+)</g)]
    .map((m) => [m[1], m[2]]);
  const rest = Object.fromEntries(words('rest'));
  const stem = (w) => w.replace(/^Not /, '').toLowerCase().slice(0, 3); // Send / Sending / Sent / Not sent
  for (const state of ['working', 'done', 'failed']) {
    for (const [kind, w] of words(state)) assert.equal(stem(w), stem(rest[kind]), `${kind}: ${rest[kind]} / ${w}`);
  }
  const row = rules(css()).find((r) => !r.media && r.selector === '.kit-btn-row');
  assert.match(row.body, /gap:\s*var\(--space-3\)/, 'a --space-3 gap: two 4px rings never touch');
});

test('the specimens use only inline glyphs that draw with currentColor', () => {
  for (const s of mod.SPECIMENS) {
    for (const svg of s.html.match(/<svg[\s\S]*?<\/svg>/g) || []) {
      assert.doesNotMatch(svg, /(fill|stroke)="(?!none|currentColor)/, `${s.state}: ${svg}`);
      assert.doesNotMatch(svg, /<use\b/, 'no sprite reference');
    }
  }
});

test('the working spinner is the one loop, and it stands still where durations collapse', () => {
  const all = rules(css());
  const spin = all.filter((r) => !r.media && r.selector.includes('kit-btn__spin') && /animation:/.test(r.body));
  assert.ok(spin.some((r) => /animation:\s*spin var\(--dur-chart\) var\(--ease-fade\) infinite/.test(r.body)), 'it reuses the sanctioned spin loop');
  for (const r of all.filter((x) => /infinite/.test(x.body))) assert.match(r.selector, /kit-btn__spin/, 'nothing else loops');
  assert.ok(all.some((r) => !r.media && /data-motion="reduced"/.test(r.selector) && /data-motion="instant"/.test(r.selector)
    && r.selector.includes('kit-btn__spin') && /animation:\s*none/.test(r.body)), 'still on Fades only and Instant');
  assert.ok(all.some((r) => /prefers-reduced-motion:\s*reduce/.test(r.media) && r.selector.includes('kit-btn__spin')
    && /animation:\s*none/.test(r.body)), 'still under macOS Reduce Motion');
});

test('sizes and radius use the control tokens', () => {
  const all = rules(css());
  const md = all.find((r) => !r.media && r.selector === '.kit-btn--md');
  const sm = all.find((r) => !r.media && r.selector === '.kit-btn--sm');
  assert.match(md.body, /height:\s*var\(--ctl-h\)/);
  assert.match(sm.body, /height:\s*var\(--ctl-h-sm\)/);
  const base = all.find((r) => !r.media && r.selector === '.kit-btn');
  assert.match(base.body, /border-radius:\s*var\(--r-ctl\)/);
  const primary = all.find((r) => !r.media && r.selector === '.kit-btn--primary');
  assert.match(primary.body, /background:\s*var\(--accent\)/);
  assert.match(primary.body, /color:\s*var\(--accent-ink\)/);
});

test('the barrel lists the button first, K1, with two wide columns', async () => {
  const kit = await import(pathToFileURL(path.join(KIT, 'index.js')).href);
  assert.equal(kit.KIT[0].id, 'button');
  assert.equal(kit.KIT[0].k, 1);
  assert.equal(kit.KIT[0].cols, 2);
  assert.equal(kit.KIT[0].title, 'Button and icon button');
  assert.equal(kit.KIT[0].module.button, button);
  for (const name of ['button', 'iconButton', 'morphButton', 'morphState', 'MORPH_DONE_MS']) assert.ok(name in kit, `${name} is re-exported`);
});
