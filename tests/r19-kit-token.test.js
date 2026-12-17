'use strict';

// tests/r19-kit-token.test.js — K3, the chip and token (1.9 Plan B, Task 8b).
//
// A token is a filter or a fact, with an optional remove. With an `action` it
// is a real button (a filter you press, aria-pressed); without one it is a
// span (a fact you read). A removable token is a plain wrapper holding the
// label part and its own remove button (buttons never nest).
//
// Tone is never the only signal. `warn`, `good` and `bad` colour the token,
// but the label's words carry the meaning ("Needs a look", "Captured",
// "Capture failed"); the colour only repeats them. Selected is the accent
// (you are here) and also aria-pressed on a token you can press.
//
// components/controls.js chip() is a wrapper over token(); components/chips.js
// chip() stays the chip, and its shared base shape and selected look take the
// kit token's values (styles/11-chips.css section 2).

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
const partial = () => strip(fs.readFileSync(path.join(STYLES, '13-kit-token.css'), 'utf8'));
const chipsCss = () => strip(fs.readFileSync(path.join(STYLES, '11-chips.css'), 'utf8'));

// The body of the first rule whose selector list is exactly `selector`.
function ruleBody(css, selector) {
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) if (norm(m[1]) === norm(selector)) return m[2];
  return null;
}

let mod;
let token;
test.before(async () => {
  mod = await import(pathToFileURL(path.join(KIT, 'token.js')).href);
  ({ token } = mod);
});

const count = (html, re) => (html.match(re) || []).length;
const openTags = (html, tag) => html.match(new RegExp(`<${tag}\\b[^>]*>`, 'g')) || [];

// ── the three standard kit tests ────────────────────────────────────────────
test('token: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('token: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-token.css'), []));
test('token: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/token.js'), []));

// ── states and specimens ────────────────────────────────────────────────────
test('the states are rest, hover, pressed, focus, removable and selected, frozen', () => {
  assert.deepEqual([...mod.STATES], ['rest', 'hover', 'pressed', 'focus', 'removable', 'selected']);
  assert.ok(Object.isFrozen(mod.STATES));
  assert.ok(Object.isFrozen(mod.SPECIMENS));
  for (const s of mod.SPECIMENS) {
    assert.ok(Object.isFrozen(s));
    assert.ok(s.label && s.html, `${s.state} has a label and html`);
    assert.match(s.label, /^[A-Z][^A-Z]*$/, `${s.state} label is sentence case`);
  }
});

test('the rest specimen shows the three tones beside a neutral token', () => {
  const rest = mod.SPECIMENS.find((s) => s.state === 'rest').html;
  for (const tone of ['neutral', 'warn', 'good', 'bad']) assert.match(rest, new RegExp(`kit-token--${tone}\\b`), tone);
});

test('the removable specimen shows a selected removable token too', () => {
  const html = mod.SPECIMENS.find((s) => s.state === 'removable').html;
  const roots = html.match(/<span class="kit-token [^"]*kit-token--removable[^"]*"/g) || [];
  assert.ok(roots.length >= 2, 'at least two removable tokens');
  assert.ok(roots.some((r) => r.includes('kit-token--sel')), 'one of them is selected');
  assert.ok(roots.some((r) => !r.includes('kit-token--sel')), 'one of them is not');
});

test('the specimens look different: hover, pressed and focus force their class; selected is the accent', () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  for (const [state, cls] of [['hover', 'is-hover'], ['pressed', 'is-pressed'], ['focus', 'is-focus']]) {
    const forced = by[state].match(new RegExp(`<button [^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>`, 'g')) || [];
    assert.ok(forced.length >= 1, `${state} forces ${cls} on a button`);
  }
  assert.ok(by.hover.includes('kit-token--sel'), 'hover also shows a selected token hovered');
  assert.ok(by.pressed.includes('kit-token--sel'), 'pressed also shows a selected token pressed');
  assert.match(by.focus, /class="kit-token__x is-focus"/, 'the remove button takes its own ring');
  assert.match(by.selected, /kit-token--sel/);
  assert.match(by.selected, /aria-pressed="true"/);
  assert.ok(!by.rest.includes('is-hover') && !by.rest.includes('kit-token--sel'), 'rest is neither forced nor selected');
});

test('a token with no action never takes a forced hover or pressed look in the specimens', () => {
  for (const s of mod.SPECIMENS) {
    for (const span of openTags(s.html, 'span')) {
      if (!/class="kit-token\b/.test(span)) continue;
      if (span.includes('kit-token--removable')) continue;
      assert.doesNotMatch(span, /is-hover|is-pressed|is-focus/, `${s.state}: ${span}`);
    }
  }
});

test('the kit page lists the item as K3 after the segmented pill', async () => {
  const { KIT: list } = await import(pathToFileURL(path.join(KIT, 'index.js')).href);
  const entry = list.find((e) => e.id === 'token');
  assert.ok(entry, 'token is in KIT');
  assert.equal(entry.k, 3);
  assert.equal(entry.title, 'Chip and token');
  assert.equal(entry.module.token, token);
  const ids = list.map((e) => e.id);
  assert.equal(ids.indexOf('token'), ids.indexOf('segmented') + 1);
  assert.deepEqual(list.map((e) => e.k), [...list.map((e) => e.k)].sort((a, b) => a - b), 'KIT stays in K order');
  const kit = await import(pathToFileURL(path.join(KIT, 'index.js')).href);
  assert.equal(kit.token, token, 'the barrel re-exports token by name');
});

// ── the markup contract ─────────────────────────────────────────────────────
test('label is required; it throws without one', () => {
  assert.throws(() => token(), /label/);
  assert.throws(() => token({}), /label/);
  assert.throws(() => token({ label: '' }), /label/);
  assert.throws(() => token({ label: null, action: 'a' }), /label/);
});

test('a token with no action is a span with no button and no aria-pressed', () => {
  const html = token({ label: 'Instagram' });
  assert.equal(html, '<span class="kit-token kit-token--neutral"><span class="kit-token__label">Instagram</span></span>');
});

test('a token with an action is a real button with aria-pressed false', () => {
  const html = token({ label: 'Instagram', action: 'filter-platform' });
  assert.equal(html, '<button type="button" class="kit-token kit-token--neutral" data-action="filter-platform" aria-pressed="false">'
    + '<span class="kit-token__label">Instagram</span></button>');
});

test('selected draws the accent class, and aria-pressed true when it has an action', () => {
  assert.match(token({ label: 'A', action: 'x', selected: true }), /^<button type="button" class="kit-token kit-token--neutral kit-token--sel" data-action="x" aria-pressed="true">/);
  const fact = token({ label: 'A', selected: true });
  assert.match(fact, /^<span class="kit-token kit-token--neutral kit-token--sel">/);
  assert.ok(!fact.includes('aria-pressed'), 'a fact has no pressed state to report');
});

test('tone is neutral by default; warn, good and bad set their class; any other tone throws', () => {
  assert.match(token({ label: 'A' }), /kit-token--neutral/);
  for (const tone of ['neutral', 'warn', 'good', 'bad']) assert.match(token({ label: 'A', tone }), new RegExp(`class="kit-token kit-token--${tone}"`));
  assert.throws(() => token({ label: 'A', tone: 'red' }), /tone/);
  assert.throws(() => token({ label: 'A', tone: 'accent' }), /tone/);
});

test('removeAction: a non-interactive wrapper holding the label and its own remove button; buttons never nest', () => {
  const html = token({ label: 'Instagram', action: 'filter-platform', removeAction: 'filter-remove', dataAttrs: { platform: 'instagram' } });
  assert.match(html, /^<span class="kit-token kit-token--neutral kit-token--removable">/);
  assert.ok(html.endsWith('</span>'));
  const buttons = openTags(html, 'button');
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0], '<button type="button" class="kit-token__main" data-action="filter-platform" data-platform="instagram" aria-pressed="false">');
  assert.equal(buttons[1], '<button type="button" class="kit-token__x" data-action="filter-remove" data-platform="instagram" aria-label="Remove Instagram">');
  // No button opens before the previous one closes.
  let depth = 0;
  for (const m of html.matchAll(/<(\/?)button\b/g)) {
    depth += m[1] ? -1 : 1;
    assert.ok(depth <= 1, 'a button never holds a button');
  }
  assert.match(html, /<span class="kit-token__label">Instagram<\/span><\/button><button/);
  assert.match(html, /<svg [^>]*aria-hidden="true"[^>]*>/, 'the glyph is hidden; the name is on the button');
});

test('a removable token with no action holds the label in a span', () => {
  const html = token({ label: 'Since release', removeAction: 'filter-remove' });
  assert.match(html, /^<span class="kit-token kit-token--neutral kit-token--removable"><span class="kit-token__main"><span class="kit-token__label">Since release<\/span><\/span><button type="button" class="kit-token__x" data-action="filter-remove" aria-label="Remove Since release">/);
  assert.equal(openTags(html, 'button').length, 1);
});

test('a selected removable token: the label part reports aria-pressed, the wrapper is not a control', () => {
  const html = token({ label: 'Spotify', action: 'f', removeAction: 'r', selected: true });
  assert.match(html, /^<span class="kit-token kit-token--neutral kit-token--sel kit-token--removable">/);
  assert.match(html, /class="kit-token__main" data-action="f" aria-pressed="true"/);
  assert.ok(!/^<span[^>]*(role|tabindex|data-action)/.test(html), 'the wrapper has no role, tab stop or action');
});

test('entering plays the arrival once; without it a token has no entrance', () => {
  assert.match(token({ label: 'A', entering: true }), /class="kit-token kit-token--neutral kit-token--in"/);
  assert.ok(!token({ label: 'A' }).includes('kit-token--in'));
});

test('B4: a dataAttrs that is not a plain object throws; null and undefined mean none', () => {
  for (const bad of ['x', ['a'], 7, true, new Map([['a', 1]])]) {
    assert.throws(() => token({ label: 'A', dataAttrs: bad }), /plain object/, JSON.stringify(bad));
  }
  assert.equal(token({ label: 'A', dataAttrs: null }), token({ label: 'A' }));
  assert.equal(token({ label: 'A', dataAttrs: undefined }), token({ label: 'A' }));
  assert.match(token({ label: 'A', action: 'f', dataAttrs: Object.assign(Object.create(null), { k: 'v' }) }), /data-k="v"/);
});

test('dataAttrs are written escaped; action cannot be set through them; a bad name throws', () => {
  const html = token({ label: 'A', action: 'x', dataAttrs: { 'artist-id': 'a"1', skip: null } });
  assert.match(html, /data-action="x" data-artist-id="a&quot;1" aria-pressed/);
  assert.ok(!html.includes('data-skip'), 'a null value writes nothing');
  assert.throws(() => token({ label: 'A', dataAttrs: { action: 'b' } }), /data-action/);
  assert.throws(() => token({ label: 'A', dataAttrs: { artistId: 'b' } }), /lowercase/);
  assert.throws(() => token({ label: 'A', dataAttrs: { 'a b': 'b' } }), /lowercase/);
});

test('every value that reaches the string is escaped', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const html = token({ label: hostile, action: 'a"b', removeAction: 'r"m', dataAttrs: { k: '<v>' } });
  assert.ok(!html.includes('<img'), 'no raw markup from a label');
  assert.ok(html.includes('<span class="kit-token__label">&lt;img src=x onerror=alert(1)&gt;</span>'));
  assert.ok(html.includes('aria-label="Remove &lt;img src=x onerror=alert(1)&gt;"'));
  assert.ok(html.includes('data-action="a&quot;b"'));
  assert.ok(html.includes('data-action="r&quot;m"'));
  assert.ok(html.includes('data-k="&lt;v&gt;"'));
});

test('the kit token never carries the old .chip, .chp, .active or .on classes', () => {
  for (const html of [token({ label: 'A', action: 'x', selected: true }), token({ label: 'A', removeAction: 'r' })]) {
    assert.doesNotMatch(html, /class="(?:[^"]* )?(?:chip|chp|active|on)(?: [^"]*)?"/);
  }
});

// ── the partial ─────────────────────────────────────────────────────────────
test('the partial draws the mockup chip: --ctl-h-sm tall, pill radius, sunken plane, faint inset edge, 12px medium', () => {
  const body = ruleBody(partial(), '.kit-token');
  assert.ok(body, 'a .kit-token rule');
  assert.match(body, /height:\s*var\(--ctl-h-sm\)/);
  assert.match(body, /border-radius:\s*var\(--r-pill\)/);
  assert.match(body, /background:\s*var\(--sf-sunken\)/);
  assert.match(body, /box-shadow:\s*inset 0 0 0 1px var\(--rule-faint\)/);
  assert.match(body, /color:\s*var\(--text-2\)/);
  assert.match(body, /font-size:\s*var\(--fs-label\)/);
  assert.match(body, /font-weight:\s*var\(--fw-label\)/);
});

test('selected is the accent tint with its edge and --accent-tint-ink (ruling R59)', () => {
  const body = ruleBody(partial(), '.kit-token--sel');
  assert.ok(body);
  assert.match(body, /background:\s*var\(--accent-tint\)/);
  assert.match(body, /box-shadow:\s*inset 0 0 0 1px var\(--accent-tint-2\)/);
  assert.match(body, /color:\s*var\(--accent-tint-ink\)/);
});

// Every innermost rule of the partial as { selector, body }.
function rulesOf(css) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) out.push({ selector: m[1].replace(/\s+/g, ' ').trim(), body: m[2] });
  return out;
}

test('R59: every selected rule inks with --accent-tint-ink, never --accent-text or --accent-text-small', () => {
  const sel = rulesOf(partial()).filter((r) => r.selector.replace(/:not\(\.kit-token--sel\)/g, '').includes('kit-token--sel'));
  assert.ok(sel.length >= 3, 'rest, hover and pressed');
  const inked = sel.filter((r) => /(^|;)\s*color:/.test(r.body));
  assert.ok(inked.length >= 3, 'rest, hover and pressed each set the ink');
  for (const r of inked) assert.match(r.body, /(^|;)\s*color:\s*var\(--accent-tint-ink\)/, r.selector);
  for (const r of sel) assert.doesNotMatch(r.body, /--accent-text/, r.selector);
  assert.doesNotMatch(partial(), /var\(--accent-text(-small)?\)/, 'no --accent-text ink anywhere in the partial');
});

test('B3: hover steps the inset edge to --rule-strong and keeps the wash; pressed is a deeper wash on that edge', () => {
  const css = partial();
  const hover = rulesOf(css).find((r) => r.selector.startsWith('button.kit-token:not(:disabled):hover,'));
  assert.ok(hover, 'the neutral hover rule');
  assert.match(hover.body, /box-shadow:\s*inset 0 0 0 1px var\(--rule-strong\)/);
  assert.match(hover.body, /background:\s*color-mix\(in oklab, var\(--text\) 6%, var\(--sf-sunken\)\)/);
  const pressed = rulesOf(css).find((r) => r.selector.startsWith('button.kit-token:is(:active, [data-pressing="1"], .is-pressed),'));
  assert.ok(pressed, 'the neutral pressed rule');
  assert.match(pressed.body, /box-shadow:\s*inset 0 0 0 1px var\(--rule-strong\)/);
  assert.match(pressed.body, /background:\s*color-mix\(in oklab, var\(--text\) 12%, var\(--sf-sunken\)\)/);
});

test('hover and pressed exist only on a token you can press, for the pseudo-class and the forcing class', () => {
  const css = partial();
  assert.match(css, /button\.kit-token:not\(:disabled\):hover/);
  assert.match(css, /button\.kit-token\.is-hover/);
  assert.match(css, /button\.kit-token__main:hover/);
  assert.match(css, /button\.kit-token:is\(:active, \[data-pressing="1"\], \.is-pressed\)/);
  assert.doesNotMatch(css, /(^|[\s,])\.kit-token:hover/m, 'no hover on a bare .kit-token (a fact)');
  assert.doesNotMatch(css, /span\.kit-token[^{]*:hover/, 'a span token has no hover');
});

test('B1: the remove button is a 24px hit area holding a drawn 16px circle that carries the wash', () => {
  const css = partial();
  const x = ruleBody(css, '.kit-token__x');
  assert.match(x, /width:\s*var\(--space-6\)/, '--space-6 is 24px');
  assert.match(x, /height:\s*var\(--space-6\)/);
  const circle = ruleBody(css, '.kit-token__x::before');
  assert.ok(circle, 'the drawn circle');
  assert.match(circle, /inset:\s*var\(--space-1\)/, '24 - 2 x 4 = 16px');
  assert.match(circle, /border-radius:\s*var\(--r-pill\)/);
  assert.match(ruleBody(css, '.kit-token__x:not(:disabled):hover::before, .kit-token__x.is-hover::before'), /background:\s*color-mix/);
  const base = fs.readFileSync(path.join(STYLES, '00-base.css'), 'utf8');
  assert.match(base, /--space-6:\s*24px;/);
  assert.match(base, /--space-1:\s*4px;/);
});

test('B2: the label part keeps a gap before the remove ring (ring outer edge = the hit area edge)', () => {
  const main = ruleBody(partial(), '.kit-token__main');
  assert.match(main, /padding:\s*0 var\(--space-1\) 0 calc\(var\(--space-1\) \* 2\.25\)/);
});

test('a press is a tone: no scale and no press brightness filter on any part', () => {
  const body = ruleBody(partial(), ':is(.kit-token, .kit-token__main, .kit-token__x):is(:active, [data-pressing="1"], .is-pressed)');
  assert.ok(body, 'one rule stills every pressable part');
  assert.match(body, /transform:\s*none/);
  assert.match(body, /filter:\s*none/);
});

test('focus is a 2px ring (--interact) at a 2px offset on each button, and each restates its transition', () => {
  const css = partial();
  const ring = ruleBody(css, ':is(.kit-token, .kit-token__main):focus-visible, :is(.kit-token, .kit-token__main).is-focus, .kit-token__x:focus-visible::before, .kit-token__x.is-focus::before');
  assert.ok(ring, 'the ring rule names the pseudo-class and the forcing class on every button (the remove button on its drawn circle)');
  assert.match(ruleBody(css, '.kit-token__x:focus-visible'), /outline:\s*none/, 'no second ring on the remove hit area');
  assert.match(ring, /outline:\s*var\(--focus-w\) solid var\(--interact\)/);
  assert.match(ring, /outline-offset:\s*var\(--focus-off\)/);
  for (const sel of ['.kit-token:focus-visible', '.kit-token__main:focus-visible', '.kit-token__x:focus-visible']) {
    const body = ruleBody(css, sel);
    assert.ok(body, `${sel} restates its transition`);
    assert.match(body, /transition:/);
  }
});

test('the arrival pops once over --dur-slow on --ease-enter, without overshoot, and fades only where motion is off', () => {
  const css = partial();
  const body = ruleBody(css, '.kit-token--in');
  assert.ok(body);
  assert.match(body, /animation:\s*kit-token-in var\(--dur-slow\) var\(--ease-enter\)/);
  assert.doesNotMatch(body, /infinite/);
  assert.match(css, /@keyframes kit-token-in\s*\{\s*from\s*\{\s*transform:\s*scale\(\.8\);\s*opacity:\s*0;\s*\}\s*\}/);
  assert.doesNotMatch(css, /--spring/, 'nothing springs on a token');
  const reduced = ruleBody(css, 'html[data-motion="reduced"] .kit-token--in');
  assert.match(reduced, /animation:\s*kit-token-fade var\(--dur-fast\) var\(--ease-fade\)/);
  assert.match(ruleBody(css, 'html[data-motion="instant"] .kit-token--in'), /animation:\s*none/);
  assert.match(css, /@keyframes kit-token-fade\s*\{\s*from\s*\{\s*opacity:\s*0;\s*\}\s*\}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.kit-token--in\s*\{\s*animation:\s*kit-token-fade var\(--dur-fast\) var\(--ease-fade\);?\s*\}/);
});

// ── controls.chip is a wrapper (ruling R44, R55) ────────────────────────────
test('controls.chip(text, { active, action, dataAttrs }) returns exactly kit.token({ label, action, dataAttrs, selected })', async () => {
  const controls = await import(pathToFileURL(path.join(SOCIAL, 'components', 'controls.js')).href);
  const kit = await import(pathToFileURL(path.join(KIT, 'index.js')).href);
  assert.equal(controls.chip('Instagram'), kit.token({ label: 'Instagram', action: '', dataAttrs: undefined, selected: false }));
  assert.equal(controls.chip('Instagram', { active: true, action: 'filter', dataAttrs: { platform: 'instagram' } }),
    kit.token({ label: 'Instagram', action: 'filter', dataAttrs: { platform: 'instagram' }, selected: true }));
  assert.equal(controls.chip('Instagram', { action: 'filter' }), kit.token({ label: 'Instagram', action: 'filter', selected: false }));
  assert.match(controls.chip('Instagram', { action: 'filter' }), /^<button type="button" class="kit-token /);
});

// The pre-1.9 .chip markup, byte for byte.
const LEGACY = (text, { active = false, action = '', attrs = '' } = {}) =>
  `<button class="chip ${active ? 'active' : ''}"${action ? ` data-action="${action}"` : ''}${attrs}>${text}</button>`;

test('controls.chip draws the old .chip markup (and does not throw) for an empty text or a dataAttrs name the kit refuses', async () => {
  const controls = await import(pathToFileURL(path.join(SOCIAL, 'components', 'controls.js')).href);
  assert.equal(controls.chip(''), LEGACY(''));
  assert.equal(controls.chip(), LEGACY(''));
  assert.equal(controls.chip(null, { action: 'a' }), LEGACY('', { action: 'a' }));
  assert.equal(controls.chip('Instagram', { active: true, action: 'f', dataAttrs: { artistId: 'x"1' } }),
    LEGACY('Instagram', { active: true, action: 'f', attrs: ' data-artistId="x&quot;1"' }));
  assert.equal(controls.chip('A', { dataAttrs: { action: 'b' } }), LEGACY('A', { attrs: ' data-action="b"' }));
  const hostile = controls.chip('<img src=x onerror=alert(1)>', { dataAttrs: { Bad: 1 } });
  assert.ok(!hostile.includes('<img'), 'the old path escapes too');
});

test('controls.chip never throws on the inputs the old helper drew', async () => {
  const controls = await import(pathToFileURL(path.join(SOCIAL, 'components', 'controls.js')).href);
  for (const args of [[], [''], [0], [12], ['A', undefined], ['A', { dataAttrs: 'x' }], ['A', { dataAttrs: { 'a b': 1 } }], [undefined, { active: true }]]) {
    assert.doesNotThrow(() => controls.chip(...args), JSON.stringify(args));
  }
  assert.match(controls.chip(12), /<span class="kit-token__label">12<\/span>/, 'a number label draws on the kit path');
});

// ── chips.js chips read as one family with the kit token ────────────────────
test('R60: chips.js chips keep their own look until Plan D: .chp is raised, .chp.on inks with --accent-tint-ink', () => {
  const base = ruleBody(chipsCss(), '.chp');
  assert.ok(base, 'the .chp base rule');
  assert.match(base, /background:\s*var\(--sf-raised\)/, 'a control chip stands on the raised plane; a fact chip is sunken');
  const on = ruleBody(chipsCss(), '.chp.on');
  assert.ok(on);
  assert.match(on, /color:\s*var\(--accent-tint-ink\)/);
});
