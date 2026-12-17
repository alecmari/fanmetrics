'use strict';

// tests/r19-kit-stat.test.js — K13, the stat and the rolling number (1.9 Plan
// B, Task 14). components/kit/roll.js draws a number as one clipped column
// per digit and rolls only the columns whose digit changed (rollTo);
// components/kit/stat.js is the stat: label, number, change chip, sparkline
// slot, age meter, wrapped in the K6 source trigger. statPill() in
// components/figure-kit.js is a wrapper over the stat.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');
const { KitDocument } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const css = (name) => fs.readFileSync(path.join(SOCIAL, 'styles', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

let mod;
let roll;
let fmt;
let stat;
let fmtCount;
let nodesFromMarkup;
test.before(async () => {
  ({ nodesFromMarkup } = await import(url('core', 'markup-nodes.js')));
  mod = await import(url('components', 'kit', 'stat.js'));
  roll = await import(url('components', 'kit', 'roll.js'));
  fmt = await import(url('lib', 'passport-format.js'));
  ({ stat } = mod);
  ({ fmtCount } = fmt);
});

// Kit markup built into the one DOM double (tests/helpers/kit-dom.js: live
// children, a write log cleared after the build).
function parse(html) {
  const doc = new KitDocument();
  const nodes = nodesFromMarkup(html, doc);
  for (const n of nodes) doc.body.appendChild(n);
  doc.writes.length = 0;
  return { doc, root: nodes[0], body: doc.body };
}

// The digits a rolled element shows, read from its columns and static cells.
const shown = (el) => [...el.querySelector('.kit-roll__cells').children]
  .map((c) => (c.classList.contains('kit-roll__d') ? c.getAttribute('data-digit') : c.textContent)).join('');
const cols = (el) => el.querySelectorAll('.kit-roll__col');

// ── the three standard kit tests (and the helper's purity) ─────────────────
test('stat: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('stat: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-stat.css'), []));
test('stat: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/stat.js'), []));
test('roll: the helper is pure', () => assert.deepEqual(importsOutsideKit('components/kit/roll.js'), []));

// ── the brief's own ─────────────────────────────────────────────────────────
test('a missing value is a gap, never zero', () => {
  const html = stat({ label: 'Streams', value: null, format: fmtCount });
  assert.match(html, /aria-label="No reading"/); assert.doesNotMatch(html, />0<|NaN/);
});
test('a falling number stays neutral ink', () => assert.doesNotMatch(stat({ label: 'x', value: 5, delta: { value: -3 }, format: fmtCount }), /tone-bad|kit-red/));
test('a rounded source shows the approximately sign', () => assert.match(stat({ label: 'x', value: 1000, delta: { value: 100, rounded: true }, format: fmtCount }), /≈/));
test('old data still dims one step', () => assert.match(css('13-kit-stat.css'), /\[data-age="late"\][^{]*\{[^}]*opacity/));
test('rollTo with an unchanged value changes nothing', () => {
  const { doc, root } = parse(roll.rollMarkup(36802, { format: fmtCount }));
  assert.equal(roll.rollTo(root, 36802, { format: fmtCount }), false);
  assert.deepEqual(doc.writes, [], 'no class change, no style write, no text write');
  const gap = parse(roll.rollMarkup(null, { format: fmtCount }));
  assert.equal(roll.rollTo(gap.root, null, { format: fmtCount }), false);
  assert.equal(roll.rollTo(gap.root, Number.NaN, { format: fmtCount }), false, 'NaN is a gap too');
  assert.deepEqual(gap.doc.writes, []);
});

// ── the gap mark (an export for Tasks 17 and 18) ────────────────────────────
test('gapMark is the dash with a name a span may carry (role="img")', () => {
  assert.equal(roll.gapMark(), '<span class="kit-gap" role="img" aria-label="No reading">—</span>');
  assert.match(roll.gapMark({ label: 'Not <yet>' }), /aria-label="Not &lt;yet&gt;"/);
  assert.equal(roll.GAP_LABEL, 'No reading');
});

// ── rollMarkup: first paint ─────────────────────────────────────────────────
test('rollMarkup: one column per digit, every other character a static cell, final value, nothing armed', () => {
  const html = roll.rollMarkup(36802, { format: fmtCount });
  const { root } = parse(html);
  assert.ok(root.classList.contains('kit-roll'));
  assert.equal(root.getAttribute('data-roll'), '36,802');
  assert.ok(!root.classList.contains('is-armed'), 'first paint never rolls');
  assert.equal(shown(root), '36,802');
  assert.equal(cols(root).length, 5, 'five digits, five columns');
  assert.equal(root.querySelectorAll('.kit-roll__c').length, 1, 'the separator is static');
  for (const c of cols(root)) assert.equal(c.children.length, 10, 'each column holds 0 to 9');
  assert.deepEqual(cols(root).map((c) => c.style.getPropertyValue('--roll-d')), ['3', '6', '8', '0', '2']);
});

test('rollMarkup: the columns are hidden; the whole value is one visually hidden text', () => {
  const { root } = parse(roll.rollMarkup(1204, { format: fmtCount }));
  assert.equal(root.querySelector('.kit-roll__cells').getAttribute('aria-hidden'), 'true');
  const sr = root.querySelectorAll('.kit-vh');
  assert.equal(sr.length, 1);
  assert.equal(sr[0].textContent, '1,204');
});

test('rollMarkup: signs, units and the approximately sign are static cells', () => {
  const { root } = parse(roll.rollMarkup(1200, { format: (v) => fmt.fmtRounded(v) }));
  assert.equal(shown(root), fmt.fmtRounded(1200));
  assert.ok(root.querySelectorAll('.kit-roll__c').some((c) => c.textContent === '≈'));
  const signed = parse(roll.rollMarkup(-269, { format: fmt.fmtSigned })).root;
  assert.equal(shown(signed), '−269');
});

test('rollMarkup: a missing value is the gap mark and never rolls', () => {
  for (const v of [null, undefined, '', Number.NaN]) {
    const html = roll.rollMarkup(v, { format: fmtCount });
    assert.ok(html.includes(roll.gapMark()), `${String(v)} is a gap`);
    assert.doesNotMatch(html, /kit-roll__col|NaN|>0</);
  }
});

test('rollMarkup: without a format it counts; with a string format it passes the text as given', () => {
  assert.equal(parse(roll.rollMarkup(1234)).root.getAttribute('data-roll'), '1,234');
  assert.equal(parse(roll.rollMarkup('312K', { format: (v) => v })).root.getAttribute('data-roll'), '312K');
});

test('rollMarkup escapes whatever the format returns', () => {
  const html = roll.rollMarkup(1, { format: () => '<b>1</b>' });
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, /&lt;/);
});

// ── rollTo ──────────────────────────────────────────────────────────────────
test('rollTo moves only the columns whose digit changed', () => {
  const { doc, root } = parse(roll.rollMarkup(36802, { format: fmtCount }));
  const before = cols(root);
  assert.equal(roll.rollTo(root, 36812, { format: fmtCount }), true);
  const styleWrites = doc.writes.filter((w) => w[0] === 'style');
  assert.deepEqual(styleWrites, [['style', '--roll-d', '1']], 'one column moved');
  assert.deepEqual(cols(root), before, 'the same column elements, none rebuilt');
  assert.equal(shown(root), '36,812');
  assert.ok(root.classList.contains('is-armed'), 'the roll is armed once a value changes');
  assert.equal(root.querySelector('.kit-vh').textContent, '36,812');
  assert.equal(root.getAttribute('data-roll'), '36,812');
});

test('rollTo mid-roll retargets the same columns: nothing is reset or rebuilt', () => {
  const { doc, root } = parse(roll.rollMarkup(100, { format: fmtCount }));
  roll.rollTo(root, 150, { format: fmtCount });
  const col = cols(root)[1];
  doc.writes.length = 0;
  roll.rollTo(root, 170, { format: fmtCount });
  assert.equal(cols(root)[1], col);
  assert.deepEqual(doc.writes.filter((w) => w[0] === 'style'), [['style', '--roll-d', '7']]);
  assert.ok(!doc.writes.some((w) => w[0] === 'class-' || w[0] === 'remove'), 'no class removed, no cell dropped');
});

test('rollTo lines cells up from the right; a new leading cell fades in, it does not roll from zero', () => {
  const { root } = parse(roll.rollMarkup(999, { format: fmtCount }));
  const [h, t, u] = cols(root);
  roll.rollTo(root, 1000, { format: fmtCount });
  assert.equal(shown(root), '1,000');
  const now = cols(root);
  assert.deepEqual(now.slice(1), [h, t, u], 'the three right-hand columns are the same elements');
  assert.ok(now[0].parentNode.classList.contains('is-new'), 'the new leading digit is marked to fade in');
  assert.equal(now[0].style.getPropertyValue('--roll-d'), '1', 'drawn at its digit, not at 0');
  const sep = root.querySelector('.kit-roll__c');
  assert.ok(sep.classList.contains('is-new'));
  // and back down: the leading cells go, the rest stay
  roll.rollTo(root, 998, { format: fmtCount });
  assert.equal(shown(root), '998');
  assert.deepEqual(cols(root), [h, t, u]);
});

test('rollTo to and from null swaps with no roll', () => {
  const { root } = parse(roll.rollMarkup(42, { format: fmtCount }));
  assert.equal(roll.rollTo(root, null, { format: fmtCount }), true);
  assert.equal(root.querySelector('.kit-gap').getAttribute('aria-label'), 'No reading');
  assert.equal(root.querySelector('.kit-roll__cells'), null);
  assert.ok(root.classList.contains('kit-roll--gap'));
  assert.equal(root.getAttribute('data-roll'), '');
  assert.equal(roll.rollTo(root, 57, { format: fmtCount }), true);
  assert.equal(root.querySelector('.kit-gap'), null);
  assert.ok(!root.classList.contains('kit-roll--gap'));
  assert.ok(!root.classList.contains('is-armed'), 'back from a gap is a swap, not a roll');
  assert.equal(shown(root), '57');
  assert.equal(root.querySelector('.kit-vh').textContent, '57');
});

test('rollTo keeps the source trigger\'s spoken name in step', () => {
  const html = stat({ label: 'Listeners', value: 1200, format: fmtCount, source: { id: 'src-a' } });
  const { body } = parse(html);
  const trig = body.querySelector('.kit-source-trigger');
  assert.match(trig.getAttribute('aria-label'), /^1,200, /);
  roll.rollTo(body.querySelector('.kit-roll'), 1300, { format: fmtCount });
  assert.match(trig.getAttribute('aria-label'), /^1,300, /);
  roll.rollTo(body.querySelector('.kit-roll'), null, { format: fmtCount });
  assert.match(trig.getAttribute('aria-label'), /^No reading, /);
});

test('rollTo ignores something that is not an element', () => {
  assert.equal(roll.rollTo(null, 1), false);
  assert.equal(roll.rollTo({}, 1), false);
});

test('roll.js does nothing at import and adds no listeners', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'components', 'kit', 'roll.js'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(src, /addEventListener|innerHTML|\bdocument\./);
});

// ── the roll's partial ──────────────────────────────────────────────────────
test('the roll is a transform over --dur-chart, armed only after a change, never looping', () => {
  const sheet = css('13-kit-stat.css');
  const col = /\.kit-roll__col\s*\{([^}]*)\}/.exec(sheet);
  assert.ok(col, 'the column rule exists');
  assert.match(col[1], /transform:\s*translateY\(/);
  assert.doesNotMatch(col[1], /transition/, 'first paint: no transition armed');
  const armed = /\.kit-roll\.is-armed\s+\.kit-roll__col\s*\{([^}]*)\}/.exec(sheet);
  assert.ok(armed, 'an armed roll transitions');
  assert.match(armed[1], /transition:\s*transform var\(--dur-chart\) var\(--ease-standard\)/);
  assert.doesNotMatch(sheet, /\binfinite\b/);
  assert.match(sheet, /\.kit-roll\s*\{[^}]*tabular-nums/);
});

test('Reduced, Instant and Reduce Motion swap the value with no roll and no fade travel', () => {
  const shell = css('25-shell-motion.css');
  assert.match(shell, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.kit-roll[^{]*\.kit-roll__col[^{]*\{[^}]*transition:\s*none/);
  assert.match(shell, /html\[data-motion="reduced"\][^{]*\.kit-roll__col[^{]*\{[^}]*transition:\s*none/);
  assert.match(shell, /html\[data-motion="instant"\][^{]*\.kit-roll__col[^{]*\{[^}]*transition:\s*none/);
});

// ── the stat ────────────────────────────────────────────────────────────────
test('the states are the brief\'s six plus large, with-age and with-source, frozen, plain labels', () => {
  assert.deepEqual([...mod.STATES], ['rest', 'rising', 'falling', 'missing', 'rounded', 'inverse', 'large', 'with-age', 'with-source']);
  assert.ok(Object.isFrozen(mod.STATES));
  assert.ok(Object.isFrozen(mod.SPECIMENS));
  for (const s of mod.SPECIMENS) {
    assert.ok(s.label && s.html, `${s.state} has a label and html`);
    assert.match(s.label, /^[A-Z][^A-Z]*$/, `${s.state}: sentence case`);
  }
});

test('every specimen really looks different', () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  assert.equal(new Set(Object.values(by)).size, mod.STATES.length);
  assert.match(by.rising, /kit-stat__delta--up/);
  assert.match(by.falling, /kit-stat__delta--down/);
  assert.match(by.missing, /kit-gap/);
  assert.match(by.rounded, /≈/);
  assert.match(by.inverse, /kit-stat--inv/);
  assert.match(by.large, /kit-stat--lg/);
  assert.match(by['with-age'], /data-age="late"/);
  assert.match(by['with-age'], /kit-age/);
  assert.match(by['with-source'], /kit-source-trigger/);
  assert.equal(mod.SPECIMENS.filter((s) => /kit-card--inv/.test(s.html)).length, 0, 'the stat draws its own plane, never a second inverse card');
});

test('the stat: label, then the number drawn by rollMarkup, escaped label', () => {
  const html = stat({ label: 'Saves <all>', value: 96, format: fmtCount });
  assert.match(html, /^<div class="kit-stat kit-stat--md">/);
  assert.ok(html.includes('<span class="kit-stat__label">Saves &lt;all&gt;</span>'));
  assert.ok(html.includes(`<span class="kit-stat__value">${roll.rollMarkup(96, { format: fmtCount })}</span>`));
  assert.doesNotMatch(html, /kit-stat__delta|kit-stat__spark|data-age|kit-source-trigger/, 'nothing that was not given');
});

test('a rise is the good tint with an up glyph; a fall and no change are neutral with their own mark', () => {
  const up = stat({ label: 'x', value: 412, delta: { value: 12 }, format: fmtCount });
  assert.match(up, /class="kit-stat__delta kit-stat__delta--up"/);
  assert.match(up, /<span class="kit-stat__glyph" aria-hidden="true">▲<\/span>/);
  const down = stat({ label: 'x', value: 412, delta: { value: -12 }, format: fmtCount });
  assert.match(down, /class="kit-stat__delta kit-stat__delta--down"/);
  assert.match(down, />▼</);
  assert.ok(down.includes(fmt.MINUS + '12'), 'the fall is written with the minus sign');
  const flat = stat({ label: 'x', value: 412, delta: { value: 0 }, format: fmtCount });
  assert.match(flat, /kit-stat__delta--flat/);
  assert.ok(flat.includes(fmt.NO_CHANGE));
  const sheet = css('13-kit-stat.css');
  assert.match(sheet, /\.kit-stat__delta--up\s*\{[^}]*--good-sf[^}]*--good-ink|\.kit-stat__delta--up\s*\{[^}]*--good-ink[^}]*--good-sf/);
  const neutral = /\.kit-stat__delta\s*\{([^}]*)\}/.exec(sheet);
  assert.ok(neutral && /--text-2/.test(neutral[1]), 'the default chip is neutral ink');
  assert.doesNotMatch(sheet, /--bad\b|--bad-/, 'the stat never names red');
});

test('the change words come from describeChange: the same text the passport writes', () => {
  const html = stat({ label: 'x', value: 1930, delta: { value: 58 }, format: fmtCount });
  const d = fmt.describeChange({ from: 1872, to: 1930 });
  assert.ok(html.includes(d.text.replace(/&/g, '&amp;')), d.text);
  const r = stat({ label: 'x', value: 1000, delta: { value: 40, rounded: true }, format: fmtCount });
  assert.ok(r.includes(fmt.NO_MEASURABLE_CHANGE), 'a rounded change under one step is not measurable');
  const missing = stat({ label: 'x', value: null, delta: { value: 5 }, format: fmtCount });
  assert.ok(missing.includes('+5'), 'with no value the change is still its signed number');
  assert.equal(/kit-stat__delta/.test(stat({ label: 'x', value: 1, delta: null })), false);
  assert.equal(/kit-stat__delta/.test(stat({ label: 'x', value: 1, delta: { value: null } })), false);
  const unit = stat({ label: 'x', value: 50, delta: { value: 3, unit: 'pts' }, format: fmtCount });
  assert.ok(unit.includes('+3 pts'));
});

test('the age model sets data-age on the root and draws the meter', () => {
  const html = stat({ label: 'x', value: 3, format: fmtCount, age: { state: 'late', label: 'Late' } });
  assert.match(html, /^<div class="kit-stat kit-stat--md" data-age="late">/);
  assert.match(html, /class="kit-age kit-age--late/);
  const bad = stat({ label: 'x', value: 3, age: { state: '"><b>' } });
  assert.doesNotMatch(bad, /<b>/);
  const sheet = css('13-kit-stat.css');
  const dims = [...sheet.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /opacity/.test(m[2])).map((m) => m[1]);
  for (const sel of dims) {
    if (/data-age/.test(sel)) assert.match(sel, /data-age="late"/, `${sel.trim()}: only late dims`);
  }
});

test('with a source the number is wrapped in the K6 trigger; without one it is plain', () => {
  const html = stat({ label: 'x', value: 12408, format: fmtCount, source: { id: 'src-1' } });
  assert.match(html, /<span class="kit-source-trigger" role="button" tabindex="0" aria-label="12,408, where this number came from" data-action="pop" data-pop="src:src-1"/);
  assert.match(html, /<span class="kit-source-trigger__num"><span class="kit-roll"/);
  assert.equal(/kit-source-trigger/.test(stat({ label: 'x', value: 1 })), false);
  const noId = stat({ label: 'x', value: 1, source: {} });
  assert.equal(/kit-source-trigger/.test(noId), false, 'a source with no card id draws the plain number, it never throws');
  const gap = stat({ label: 'x', value: null, source: { id: 's' } });
  assert.match(gap, /aria-label="No reading, where this number came from"/);
});

test('size and inverse', () => {
  assert.match(stat({ label: 'x', value: 1, size: 'lg' }), /^<div class="kit-stat kit-stat--lg">/);
  assert.match(stat({ label: 'x', value: 1, size: 'huge' }), /^<div class="kit-stat kit-stat--md">/);
  assert.match(stat({ label: 'x', value: 1, inverse: true }), /^<div class="kit-stat kit-stat--md kit-stat--inv">/);
  const sheet = css('13-kit-stat.css');
  assert.match(sheet, /\.kit-stat--inv\s*\{[^}]*background:\s*var\(--inv\)/);
  assert.match(sheet, /\.kit-stat--lg\s+\.kit-stat__value\s*\{[^}]*--fs-figure/);
  assert.doesNotMatch(sheet, /--font-display/, 'the hero number is Hanken, never the serif');
});

test('the sparkline slot is the one trusted-markup field, and only when given', () => {
  const svg = '<svg class="spark" viewBox="0 0 10 4"></svg>';
  assert.ok(stat({ label: 'x', value: 1, spark: svg }).includes(`<span class="kit-stat__spark">${svg}</span>`));
  assert.equal(/kit-stat__spark/.test(stat({ label: 'x', value: 1 })), false);
  assert.equal(/kit-stat__spark/.test(stat({ label: 'x', value: 1, spark: 42 })), false, 'only a string');
});

test('the stat never throws on odd input', () => {
  assert.doesNotThrow(() => stat());
  assert.doesNotThrow(() => stat({ value: {}, format: () => { throw new Error('x'); } }));
  assert.match(stat({ value: 1, format: () => { throw new Error('x'); } }), /kit-gap/);
});

// ── the wrapper ─────────────────────────────────────────────────────────────
test('statPill draws the kit stat; a pre-formatted value is shown as given; icon and tone kept', async () => {
  const k = await import(url('components', 'figure-kit.js'));
  const html = k.statPill({ value: '312K', label: 'streams' });
  assert.match(html, /^<div class="fk-stat fk-tone-neutral">/);
  assert.match(html, /class="kit-stat kit-stat--md"/);
  assert.match(html, /data-roll="312K"/);
  assert.match(html, /<span class="kit-stat__label">streams<\/span>/);
  const gap = k.statPill({ value: null, label: 'saves' });
  assert.match(gap, /aria-label="No reading"/);
  assert.doesNotMatch(gap, />0</);
  const ic = k.statPill({ icon: '<svg></svg>', value: 3, label: 'x', tone: 'good' });
  assert.match(ic, /^<div class="fk-stat fk-tone-good"><span class="fk-stat-ic" aria-hidden="true"><svg><\/svg><\/span>/);
  assert.match(k.statPill({ value: 1, tone: 'loud' }), /fk-tone-neutral/);
  assert.doesNotThrow(() => k.statPill());
  assert.doesNotThrow(() => k.statPill({ value: { toString() { throw new Error('x'); } } }));
});

// ── fix round 1 ─────────────────────────────────────────────────────────────
// The visible cells, data-roll and the hidden text must agree after every
// change, including a change of length (Critical 1: removing cells while
// looping over the live `children` skipped every second cell to drop).
const agree = (root) => {
  const sr = root.querySelector('.kit-vh');
  return { cells: shown(root), roll: root.getAttribute('data-roll'), sr: sr ? sr.textContent : null };
};

test('a number that gets shorter by two or more cells draws right (live children)', () => {
  for (const [from, to] of [[1000, 999], [1000000, 999999], [999, 1000], [12, 1234567], [1234567, 12], [100000, 7]]) {
    const { root } = parse(roll.rollMarkup(from, { format: fmtCount }));
    assert.equal(roll.rollTo(root, to, { format: fmtCount }), true);
    const want = fmtCount(to);
    assert.deepEqual(agree(root), { cells: want, roll: want, sr: want }, `${from} -> ${to}`);
    assert.equal(root.querySelector('.kit-roll__cells').children.length, [...want].length, `${from} -> ${to}: one cell per character`);
  }
  // and a chain: every later call aligns from the right count
  const { root } = parse(roll.rollMarkup(1000000, { format: fmtCount }));
  for (const v of [999999, 1000, 12, 1234567, 998, 1000]) {
    roll.rollTo(root, v, { format: fmtCount });
    assert.deepEqual(agree(root), { cells: fmtCount(v), roll: fmtCount(v), sr: fmtCount(v) }, `chain to ${v}`);
  }
});

test('kit-dom children are live: removing while iterating skips, as in a browser', () => {
  const { root } = parse('<span class="a"><span class="x"></span><span class="y"></span><span class="z"></span></span>');
  const kids = root.children;
  const visited = [];
  for (const k of kids) { visited.push(k.className); root.removeChild(k); }
  assert.deepEqual(visited, ['x', 'z'], 'the live collection skips the node that slid into place');
  assert.equal(kids.length, 1, 'and its length follows the list');
});

test('rollTo on something that is not a .kit-roll root returns false and writes nothing', () => {
  const html = stat({ label: 'Listeners', value: 1200, format: fmtCount, source: { id: 'src-a' } });
  const { doc, body } = parse(html);
  const value = body.querySelector('.kit-stat__value');
  const before = value.querySelector('.kit-source-trigger');
  assert.equal(roll.rollTo(value, 1300, { format: fmtCount }), false);
  assert.equal(roll.rollTo(body.querySelector('.kit-stat'), 1300, { format: fmtCount }), false);
  assert.deepEqual(doc.writes, []);
  assert.equal(value.querySelector('.kit-source-trigger'), before, 'the source trigger survives');
  assert.equal(body.querySelector('.kit-roll').getAttribute('data-roll'), '1,200');
  assert.equal(roll.rollTo(undefined, 1), false);
});

test('the source-trigger splice: the trigger\'s inner shape stat.js depends on', async () => {
  // stat.js puts the roll inside .kit-source-trigger__num by finding the first
  // </span> after that span opens. If sourceTrigger's inner shape changes,
  // this fails here first.
  const { sourceTrigger } = await import(url('components', 'kit', 'source-card.js'));
  const t = sourceTrigger({ id: 'x', label: '1,200' });
  assert.match(t, /<span class="kit-source-trigger__num">1,200<\/span><span class="kit-source-trigger__mark">/);
  const html = stat({ label: 'L', value: 1200, format: fmtCount, source: { id: 'x' } });
  const { body } = parse(html);
  const num = body.querySelector('.kit-source-trigger__num');
  assert.ok(num.querySelector('.kit-roll'), 'the roll is inside the number span');
  assert.ok(body.querySelector('.kit-source-trigger__mark'), 'the info mark survives the splice');
  assert.equal(num.parentNode.className, 'kit-source-trigger');
});

test('the rounded specimen carries the approximately sign on the number itself', () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  const { body } = parse(by.rounded);
  assert.match(body.querySelector('.kit-roll').getAttribute('data-roll'), /^≈/);
});

// Ruling R109: the kit roll is the one licensed rolling number outside the
// Lens (law M-12 as re-decided 2026-11-12). tests/v5-design-gate.test.js
// check 13 keys on numeral-named classes and does not see the digit column,
// so the licence is held here.
test('the roll licence: one place for the digit column, armed only after a change, one rollTo', () => {
  const dir = path.join(SOCIAL, 'styles');
  const homes = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.css')) continue;
    const sheet = fs.readFileSync(path.join(dir, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    if (/kit-roll__col|--roll-d\b/.test(sheet)) homes.push(name);
  }
  assert.deepEqual(homes.sort(), ['13-kit-stat.css', '25-shell-motion.css']);
  const stat_ = css('13-kit-stat.css');
  const moving = [...stat_.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /kit-roll__col/.test(m[1]) && /transition\s*:/.test(m[2]));
  assert.equal(moving.length, 1, 'one rule gives the column a transition');
  assert.match(moving[0][1], /\.kit-roll\.is-armed\s+\.kit-roll__col/, 'and only under .is-armed');
  const shell = css('25-shell-motion.css');
  for (const m of shell.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/kit-roll__col/.test(m[1]) && /transition\s*:/.test(m[2])) assert.match(m[2], /transition:\s*none/, 'the twins only stop it');
  }
  const defs = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js') && /\b(?:function\s+rollTo\b|(?:const|let|var)\s+rollTo\s*=|rollTo\s*[:=]\s*(?:function|\())/.test(fs.readFileSync(p, 'utf8'))) {
        defs.push(path.relative(SOCIAL, p));
      }
    }
  };
  walk(SOCIAL);
  assert.deepEqual(defs, [path.join('components', 'kit', 'roll.js')]);
});
