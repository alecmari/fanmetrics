'use strict';

// tests/r19-kit-segmented.test.js — K2, the segmented control with one sliding
// pill (1.9 Plan B, Task 8a).
//
// The pill is for a choice of views (a range, a figure, a layout). It is never
// used for main navigation: the sidebar and the settings rail are not
// segments, and a tablist of two to five options is all it draws.
//
// Markup: a role="tablist" .kit-seg holding exactly one decorative
// .kit-seg-pill and one real <button role="tab"> per option, with
// aria-selected and a roving tabindex. The group carries --seg-i (the
// selected index) and --seg-n (the count) inline; the partial places the pill
// one equal column wide, by --seg-i alone, and slides it over --dur. Arrow
// keys come from components/xtabs-keys.js (its selector takes .kit-seg too).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const KIT = path.join(SOCIAL, 'components', 'kit');
const PARTIAL = path.join(SOCIAL, 'styles', '13-kit-segmented.css');
let mod;
let segmented;
test.before(async () => {
  mod = await import(pathToFileURL(path.join(KIT, 'segmented.js')).href);
  ({ segmented } = mod);
});

const RANGE = [
  { value: '7', label: '7 days' },
  { value: '28', label: '28 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
];
const count = (html, re) => (html.match(re) || []).length;
const tabs = (html) => html.match(/<button [^>]*role="tab"[^>]*>/g) || [];

// ── the three standard kit tests ────────────────────────────────────────────
test('segmented: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('segmented: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-segmented.css'), []));
test('segmented: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/segmented.js'), []));

// ── states and specimens ────────────────────────────────────────────────────
test('the states are rest, hover, pressed, focus, second-selected and off, frozen', () => {
  assert.deepEqual([...mod.STATES], ['rest', 'hover', 'pressed', 'focus', 'second-selected', 'off']);
  assert.ok(Object.isFrozen(mod.STATES));
  assert.ok(Object.isFrozen(mod.SPECIMENS));
  for (const s of mod.SPECIMENS) {
    assert.ok(s.label && s.html, `${s.state} has a label and html`);
    assert.match(s.label, /^[A-Z][^A-Z]*$/, `${s.state} label is sentence case`);
  }
});

test('every specimen control has an accessible name', () => {
  for (const s of mod.SPECIMENS) {
    const lists = s.html.match(/<div class="kit-seg kit-seg--[^"]*"[^>]*>/g) || [];
    assert.ok(lists.length >= 1, `${s.state} draws a control`);
    for (const l of lists) assert.match(l, /aria-label="[^"]+"/, `${s.state}: ${l}`);
  }
});

test('the rest specimen also shows the sm size and an icon-and-label option', () => {
  const rest = mod.SPECIMENS.find((s) => s.state === 'rest').html;
  assert.match(rest, /kit-seg--md/);
  assert.match(rest, /kit-seg--sm/);
  assert.match(rest, /<span class="kit-seg-icon" aria-hidden="true"><svg/);
});

test('the specimens look different: focus forces a ring, second-selected moves the pill, off is disabled', () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  assert.match(by.focus, /class="kit-seg-tab is-focus"/);
  assert.match(by['second-selected'], /--seg-i: 1;/);
  assert.match(by['second-selected'], /role="tab" aria-selected="true" tabindex="0"[^>]*>(?:<span class="kit-seg-icon"[^]*?<\/span>)?<span class="kit-seg-label">28 days/);
  assert.match(by.off, /aria-disabled="true"/);
  for (const [state, cls] of [['hover', 'is-hover'], ['pressed', 'is-pressed']]) {
    const forced = by[state].match(new RegExp(`<button [^>]*class="kit-seg-tab ${cls}"[^>]*>`, 'g')) || [];
    assert.ok(forced.length >= 2, `${state} forces ${cls} in both sizes`);
    for (const b of forced) assert.match(b, /aria-selected="false"/, `${state} is forced on a tab that is not selected`);
    assert.match(by[state], /kit-seg--md/);
    assert.match(by[state], /kit-seg--sm/);
  }
  assert.ok(!by.rest.includes('aria-disabled'), 'rest is not disabled');
});

test('the kit page lists the item as K2 after the button, with two columns', async () => {
  const { KIT: list } = await import(pathToFileURL(path.join(KIT, 'index.js')).href);
  const entry = list.find((e) => e.id === 'segmented');
  assert.ok(entry, 'segmented is in KIT');
  assert.equal(entry.k, 2);
  assert.equal(entry.title, 'Segmented pill');
  assert.equal(entry.module.segmented, segmented);
  assert.equal(entry.cols, 2);
  assert.deepEqual(list.map((e) => e.k), [...list.map((e) => e.k)].sort((a, b) => a - b), 'KIT stays in K order');
});

// ── the markup contract ─────────────────────────────────────────────────────
test('a tablist with exactly one pill, not one per option', () => {
  const html = segmented({ action: 'range-set', options: RANGE, current: '28', ariaLabel: 'Range' });
  assert.match(html, /^<div class="kit-seg kit-seg--md" role="tablist" aria-label="Range" style="--seg-i: 1; --seg-n: 4;">/);
  assert.equal(count(html, /class="kit-seg-pill"/g), 1);
  assert.match(html, /<span class="kit-seg-pill" aria-hidden="true"><\/span>/);
  assert.equal(tabs(html).length, 4);
  assert.ok(html.endsWith('</div>'));
});

test('each option is a real button tab with aria-selected, roving tabindex, action and value', () => {
  const html = segmented({ action: 'range-set', options: RANGE, current: '28', ariaLabel: 'Range' });
  const t = tabs(html);
  t.forEach((b, i) => {
    assert.match(b, /^<button type="button" class="kit-seg-tab" role="tab"/);
    assert.match(b, new RegExp(`aria-selected="${i === 1}"`));
    assert.match(b, new RegExp(`tabindex="${i === 1 ? 0 : -1}"`));
    assert.match(b, /data-action="range-set"/);
    assert.match(b, new RegExp(`data-value="${RANGE[i].value}"`));
  });
  assert.equal(count(html, /aria-selected="true"/g), 1);
  assert.equal(count(html, /tabindex="0"/g), 1);
});

test('values compare as strings, so a number matches its option', () => {
  const html = segmented({ action: 'w', options: [{ value: 7, label: '7 days' }, { value: 0, label: 'All' }], current: 7, ariaLabel: 'Window' });
  assert.match(html, /aria-selected="true" tabindex="0" data-action="w" data-value="7"/);
});

test('with no option matching current: the first tab takes the tab stop, nothing is selected, no pill', () => {
  const html = segmented({ action: 'range-set', options: RANGE, current: 'nope', ariaLabel: 'Range' });
  assert.equal(count(html, /aria-selected="true"/g), 0);
  const t = tabs(html);
  assert.match(t[0], /tabindex="0"/);
  for (const b of t.slice(1)) assert.match(b, /tabindex="-1"/);
  assert.ok(!html.includes('kit-seg-pill'), 'the pill is not drawn');
  assert.match(html, /style="--seg-i: -1; --seg-n: 4;"/);
});

test('two to five options, else it throws', () => {
  const opt = (n) => Array.from({ length: n }, (_, i) => ({ value: String(i), label: `Option ${i}` }));
  assert.throws(() => segmented({ action: 'a', options: opt(1), current: '0' }), /two to five/);
  assert.throws(() => segmented({ action: 'a', options: opt(6), current: '0' }), /two to five/);
  assert.throws(() => segmented({ action: 'a', options: undefined }), /two to five/);
  assert.throws(() => segmented(), /two to five/);
  for (const n of [2, 3, 4, 5]) assert.equal(tabs(segmented({ action: 'a', options: opt(n), current: '0', ariaLabel: 'x' })).length, n);
});

test('size sm uses the small height class; an unknown size throws', () => {
  assert.match(segmented({ action: 'a', options: RANGE, current: '7', size: 'sm', ariaLabel: 'x' }), /^<div class="kit-seg kit-seg--sm"/);
  assert.throws(() => segmented({ action: 'a', options: RANGE, size: 'lg' }), /size/);
});

test('an icon is markup and passes through, ahead of the escaped label', () => {
  const svg = '<svg viewBox="0 0 16 16"><path d="M2 2h12" stroke="currentColor"/></svg>';
  const html = segmented({ action: 'a', options: [{ value: 'g', label: 'Grid', icon: svg }, { value: 'l', label: 'List' }], current: 'g', ariaLabel: 'Layout' });
  assert.ok(html.includes(`<span class="kit-seg-icon" aria-hidden="true">${svg}</span><span class="kit-seg-label">Grid</span>`));
  assert.equal(count(html, /kit-seg-icon/g), 1, 'no icon slot on an option without one');
});

test('dataAttrs are written escaped; action and value cannot be set through them; a bad name throws', () => {
  const html = segmented({ action: 'a', options: [{ value: 'x', label: 'X', dataAttrs: { 'artist-id': 'a"1' } }, { value: 'y', label: 'Y' }], current: 'x', ariaLabel: 'x' });
  assert.match(html, /data-value="x" data-artist-id="a&quot;1"/);
  assert.throws(() => segmented({ action: 'a', options: [{ value: 'x', label: 'X', dataAttrs: { action: 'b' } }, { value: 'y', label: 'Y' }] }), /data-action/);
  assert.throws(() => segmented({ action: 'a', options: [{ value: 'x', label: 'X', dataAttrs: { value: 'b' } }, { value: 'y', label: 'Y' }] }), /data-value/);
  assert.throws(() => segmented({ action: 'a', options: [{ value: 'x', label: 'X', dataAttrs: { 'Bad Name': 'b' } }, { value: 'y', label: 'Y' }] }), /lowercase/);
});

test('every value that reaches the string is escaped', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const html = segmented({ action: 'a"b', options: [{ value: '"v', label: hostile }, { value: 'w', label: 'W' }], current: '"v', ariaLabel: '"Range<' });
  assert.ok(!html.includes('<img'), 'no raw markup from a label');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('data-action="a&quot;b"'));
  assert.ok(html.includes('data-value="&quot;v"'));
  assert.ok(html.includes('aria-label="&quot;Range&lt;"'));
});

test('disabled (the off state): every tab is disabled with no action; the group is aria-disabled', () => {
  const html = segmented({ action: 'range-set', options: RANGE, current: '7', ariaLabel: 'Range', disabled: true });
  assert.match(html, /^<div class="kit-seg kit-seg--md" role="tablist" aria-label="Range" aria-disabled="true"/);
  for (const b of tabs(html)) {
    assert.match(b, / disabled/);
    assert.ok(!b.includes('data-action'), b);
  }
  assert.ok(!html.includes('data-action'));
  assert.match(html, /data-value="7"/, 'the values stay, for reading');
});

test('a missing ariaLabel is allowed (the older wrapper has none) and writes no aria-label', () => {
  const html = segmented({ action: 'a', options: RANGE, current: '7' });
  assert.ok(!html.includes('aria-label'));
});

test('the kit control never carries the old .segmented, .seg or .xtabs classes (no second pill, no second engine)', () => {
  const html = segmented({ action: 'a', options: RANGE, current: '7', ariaLabel: 'x' });
  assert.doesNotMatch(html, /class="(?:[^"]* )?(?:segmented|seg|xtabs|active|on)(?: [^"]*)?"/);
  assert.ok(!html.includes('aria-pressed'), 'a tab reports aria-selected, not aria-pressed');
});

// ── arrow keys: the xtabs engine acts on the kit control ─────────────────────
test('the xtabs engine selector matches both the old .xtabs tablist and the kit tablist', async () => {
  const keys = await import(pathToFileURL(path.join(SOCIAL, 'components', 'xtabs-keys.js')).href);
  assert.equal(typeof keys.TABLIST_SELECTOR, 'string');
  const parts = keys.TABLIST_SELECTOR.split(',').map((s) => s.trim());
  assert.ok(parts.includes('.xtabs[role="tablist"]'));
  assert.ok(parts.includes('.kit-seg[role="tablist"]'));
  const html = segmented({ action: 'a', options: RANGE, current: '7', ariaLabel: 'x' });
  assert.match(html, /^<div class="kit-seg[ "][^>]*role="tablist"/, 'the markup carries what the engine looks for');
});

test('the xtabs engine and the pill carrier are started once at app boot', () => {
  const app = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.match(app, /import \{ initXtabsKeys \} from '\.\/components\/xtabs-keys\.js';/);
  // SHARED-F4: app.js also imports armSegCarry (the Custom range Apply).
  assert.match(app, /import \{ initKitSegCarry(, armSegCarry)? \} from '\.\/components\/kit-seg-carry\.js';/);
  const boot = app.slice(app.indexOf('export async function initSocialApp'));
  assert.match(boot, /\n\s*initXtabsKeys\(\);/);
  assert.match(boot, /\n\s*initKitSegCarry\(\);/);
});

// ── the partial: equal columns, the pill placed by --seg-i alone ─────────────
test('the partial lays the tabs out as equal columns and places the pill by --seg-i and --seg-n', () => {
  const css = fs.readFileSync(PARTIAL, 'utf8');
  assert.match(css, /grid-auto-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /width:\s*calc\(\(100% - .*\) \/ var\(--seg-n\)\)/);
  assert.match(css, /translate:\s*calc\(var\(--seg-i\) \* 100%\) 0/);
  assert.match(css, /transition:\s*translate var\(--dur\) var\(--ease-standard\)/);
  assert.doesNotMatch(css, /spring|ease-enter/, 'the pill never overshoots');
});

test('ruling R57: a pressed unselected tab steps its ink to --text, with no scale and no filter', () => {
  const css = fs.readFileSync(PARTIAL, 'utf8');
  const rule = css.match(/\.kit-seg-tab:not\(\[aria-selected="true"\]\):is\(:active, \[data-pressing="1"\], \.is-pressed\)\s*\{([^}]*)\}/);
  assert.ok(rule, 'the pressed rule names :active, [data-pressing="1"] and .is-pressed on an unselected tab');
  assert.match(rule[1], /color:\s*var\(--text\)/);
  const still = css.match(/\.kit-seg-tab:is\(:active, \[data-pressing="1"\], \.is-pressed\)\s*\{([^}]*)\}/);
  assert.match(still[1], /transform:\s*none/);
  assert.match(still[1], /filter:\s*none/);
});

// ── the older helper is a wrapper ───────────────────────────────────────────
test('controls.segmented(a, options, x) returns the same markup as kit.segmented({ action: a, options, current: x })', async () => {
  const controls = await import(pathToFileURL(path.join(SOCIAL, 'components', 'controls.js')).href);
  const kit = await import(pathToFileURL(path.join(KIT, 'index.js')).href);
  const opts = [{ value: 'week', label: 'Per week' }, { value: 'total', label: 'Total' }];
  assert.equal(controls.segmented('a', opts, 'total'), kit.segmented({ action: 'a', options: opts, current: 'total' }));
  assert.equal(controls.segmented('a', RANGE, 'x'), kit.segmented({ action: 'a', options: RANGE, current: 'x' }));
});

test('controls.segmented resolves an icon name to the house icon() markup', async () => {
  const controls = await import(pathToFileURL(path.join(SOCIAL, 'components', 'controls.js')).href);
  const icons = await import(pathToFileURL(path.join(SOCIAL, 'icons.js')).href);
  const html = controls.segmented('m', [{ value: 'cards', label: 'Cards', icon: 'grid' }, { value: 'compact', label: 'Compact', icon: 'list' }], 'cards');
  assert.equal(html, segmented({
    action: 'm',
    options: [
      { value: 'cards', label: 'Cards', icon: icons.icon('grid', { size: 13 }) },
      { value: 'compact', label: 'Compact', icon: icons.icon('list', { size: 13 }) },
    ],
    current: 'cards',
  }));
});

// ── ruling R55 (fix round 1): the wrapper never throws on a live screen ─────
const LEGACY = (action, opts, current) => `<div class="segmented" role="group">${opts.map((o) => {
  const on = String(o.value) === String(current);
  return `<button class="seg${on ? ' active' : ''}" data-action="${action}" data-value="${o.value}" aria-pressed="${on}">${o.label}</button>`;
}).join('')}</div>`;

test('controls.segmented with one option or six draws the old .segmented markup, escaped, and does not throw', async () => {
  const controls = await import(pathToFileURL(path.join(SOCIAL, 'components', 'controls.js')).href);
  const one = [{ value: 'apple', label: 'Apple Music' }];
  assert.equal(controls.segmented('release-geo-source', one, 'apple'), LEGACY('release-geo-source', one, 'apple'));
  const six = Array.from({ length: 6 }, (_, i) => ({ value: `s${i}`, label: `Service ${i}` }));
  const html = controls.segmented('release-geo-source', six, 's2');
  assert.equal(html, LEGACY('release-geo-source', six, 's2'));
  assert.match(html, /data-action="release-geo-source" data-value="s2" aria-pressed="true"/);
  const hostile = controls.segmented('a', [{ value: 'x', label: '<img src=x onerror=alert(1)>' }], 'x');
  assert.ok(!hostile.includes('<img'), 'the hostile label is escaped on the old path too');
  assert.ok(hostile.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.equal(controls.segmented('a', [], 'x'), '<div class="segmented" role="group"></div>');
  assert.equal(controls.segmented('a', undefined, 'x'), '<div class="segmented" role="group"></div>');
});

test('controls.segmented with two or five options draws the kit control', async () => {
  const controls = await import(pathToFileURL(path.join(SOCIAL, 'components', 'controls.js')).href);
  const two = RANGE.slice(0, 2);
  const five = [...RANGE, { value: 'y', label: 'This year' }];
  assert.equal(controls.segmented('a', two, '7'), segmented({ action: 'a', options: two, current: '7' }));
  assert.equal(controls.segmented('a', five, 'y'), segmented({ action: 'a', options: five, current: 'y' }));
  assert.match(controls.segmented('a', five, 'y'), /^<div class="kit-seg /);
});

test('controls.segmented keeps the old markup for a dataAttrs name the kit refuses, rather than throwing', async () => {
  const controls = await import(pathToFileURL(path.join(SOCIAL, 'components', 'controls.js')).href);
  const opts = [{ value: 'a', label: 'A', dataAttrs: { artistId: 'x' } }, { value: 'b', label: 'B' }];
  const html = controls.segmented('m', opts, 'a');
  assert.match(html, /^<div class="segmented" role="group">/);
  assert.match(html, /data-artistId="x"/);
  const ok = [{ value: 'a', label: 'A', dataAttrs: { 'artist-id': 'x' } }, { value: 'b', label: 'B' }];
  assert.match(controls.segmented('m', ok, 'a'), /^<div class="kit-seg /);
});
