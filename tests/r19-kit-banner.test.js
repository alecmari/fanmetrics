'use strict';

// tests/r19-kit-banner.test.js — K19, the banner and the date block (1.9 Plan
// B, Task 18; mockups/1.9/design-direction.html `.banner` and `.date`).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const css = (name) => fs.readFileSync(path.join(SOCIAL, 'styles', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

let mod;
test.before(async () => { mod = await import(url('components', 'kit', 'banner.js')); });

// ── the three standard kit tests ────────────────────────────────────────────
test('banner: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
  assert.ok(Object.isFrozen(mod.STATES) && Object.isFrozen(mod.SPECIMENS));
});
test('banner: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-banner.css'), []));
test('banner: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/banner.js'), []));

test('banner: one state per tone, the button at rest and with focus, three date states', () => {
  assert.deepEqual([...mod.BANNER_TONES], ['info', 'needs-you', 'broken', 'done']);
  assert.deepEqual([...mod.STATES], ['info', 'needs-you', 'broken', 'done', 'action-focus', 'date-rest', 'date-weekday', 'date-unreadable']);
});

// ── the brief's own assertion ───────────────────────────────────────────────
test('banner({ tone: \'broken\' }) is the only tone using the red token', () => {
  const sheet = css('13-kit-banner.css');
  const blocks = sheet.split('}').filter((b) => /var\(--bad[\w-]*\)/.test(b));
  assert.ok(blocks.length >= 1, 'the broken tone reads the red tokens');
  for (const b of blocks) assert.match(b, /\.kit-banner--broken/, `only the broken tone reads --bad: ${b.trim()}`);
  for (const tone of mod.BANNER_TONES) {
    assert.match(mod.banner({ tone, text: 'x' }), new RegExp(`^<div class="kit-banner kit-banner--${tone}"`));
  }
});

// ── the dispatch's decisions ────────────────────────────────────────────────
test('each tone has its own icon shape, on the 16 grid at 1.6, and a spoken tone word', () => {
  const icons = mod.BANNER_TONES.map((tone) => {
    const html = mod.banner({ tone, text: 'Words' });
    const svg = html.match(/<svg[^>]*>([\s\S]*?)<\/svg>/);
    assert.ok(svg, `${tone} draws an icon`);
    assert.match(svg[0], /^<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1\.6" stroke-linecap="round" stroke-linejoin="round"/);
    assert.match(html, /<span class="kit-banner__icon" aria-hidden="true"><svg/);
    assert.match(html, new RegExp(`<span class="kit-vh">${mod.BANNER_WORDS[tone]}: </span>`));
    return svg[1];
  });
  assert.equal(new Set(icons).size, 4, 'four different shapes');
});

test('icon overrides the tone icon with the caller\'s markup (trusted); text is escaped', () => {
  const html = mod.banner({ tone: 'info', text: 'You are capturing <Juniper Vale>', icon: '<span class="av">J</span>' });
  assert.match(html, /<span class="kit-banner__icon" aria-hidden="true"><span class="av">J<\/span><\/span>/);
  assert.doesNotMatch(html, /<svg/);
  assert.match(html, /You are capturing &lt;Juniper Vale&gt;/);
});

test('unknown tone and missing text throw', () => {
  assert.throws(() => mod.banner({ tone: 'warn', text: 'x' }), /tone/);
  assert.throws(() => mod.banner({ tone: 'info' }), /text/);
});

test('roles (R119): no role and no label by default; alert only for broken and needs-you when live', () => {
  for (const tone of ['info', 'needs-you', 'broken', 'done']) {
    const plain = mod.banner({ tone, text: 'Sync stopped.' });
    assert.match(plain, new RegExp(`^<div class="kit-banner kit-banner--${tone}">`), tone);
    assert.doesNotMatch(plain.slice(0, plain.indexOf('>') + 1), /role=|aria-label/, `${tone}: not a landmark`);
    assert.match(plain, /<span class="kit-vh">[^<]+: <\/span>Sync stopped\./, `${tone}: the hidden tone word speaks`);
  }
  assert.match(mod.banner({ tone: 'broken', text: 'x', live: true }), /^<div class="kit-banner kit-banner--broken" role="alert">/);
  assert.match(mod.banner({ tone: 'needs-you', text: 'x', live: true }), /role="alert"/);
  assert.match(mod.banner({ tone: 'info', text: 'x', live: true }), /role="status"/);
  assert.match(mod.banner({ tone: 'done', text: 'x', live: true }), /role="status"/);
});

test('one action is one kit button', () => {
  const html = mod.banner({ tone: 'needs-you', text: 'x', action: { label: 'Review', action: 'review', dataAttrs: { id: '3' } } });
  assert.match(html, /<span class="kit-banner__act"><button type="button" class="kit-btn kit-btn--plain kit-btn--sm" data-action="review" data-id="3">/);
  assert.throws(() => mod.banner({ tone: 'info', text: 'x', action: [{}, {}] }), /one action/);
  const focus = mod.SPECIMENS.find((s) => s.state === 'action-focus');
  assert.match(focus.html, /class="kit-btn is-focus /);
});

test('the banner\'s look: the control radius, ink on each tint is that tint\'s ink', () => {
  const sheet = css('13-kit-banner.css');
  assert.match(sheet, /\.kit-banner\s*\{[^}]*border-radius:\s*var\(--r-ctl\)/);
  assert.match(sheet, /\.kit-banner--info\s*\{[^}]*background:\s*var\(--accent-tint\);[^}]*color:\s*var\(--accent-tint-ink\)/);
  assert.match(sheet, /\.kit-banner--needs-you\s*\{[^}]*background:\s*var\(--warn-sf\);[^}]*color:\s*var\(--warn-ink\)/);
  assert.match(sheet, /\.kit-banner--broken\s*\{[^}]*background:\s*var\(--bad-sf\);[^}]*color:\s*var\(--bad-ink\)/);
  assert.match(sheet, /\.kit-banner--done\s*\{[^}]*background:\s*var\(--good-sf\);[^}]*color:\s*var\(--good-ink\)/);
});

// ── the date block ──────────────────────────────────────────────────────────
test('dateBlock: month over the day by default, a <time> with the full date spoken', () => {
  const html = mod.dateBlock('2026-11-16');
  assert.equal(html, '<time class="kit-date" datetime="2026-11-16">'
    + '<span class="kit-date__top" aria-hidden="true">Nov</span>'
    + '<span class="kit-date__day" aria-hidden="true">16</span>'
    + '<span class="kit-vh">Nov 16, 2026</span></time>');
});

test('dateBlock: weekday on top when asked; Date, ISO day and timestamp all read', () => {
  assert.match(mod.dateBlock('2026-11-16', { top: 'weekday' }), /kit-date__top" aria-hidden="true">Mon<\/span>.*kit-vh">Mon, Nov 16, 2026</);
  assert.match(mod.dateBlock(Date.UTC(2026, 10, 13, 18)), /datetime="2026-11-13"/);
  assert.match(mod.dateBlock(new Date(Date.UTC(2026, 10, 13, 18))), /kit-date__day" aria-hidden="true">13</);
  assert.match(mod.dateBlock('2026-11-13T18:00:00Z', { top: 'weekday' }), />Fri</);
});

test('dateBlock: an unreadable date draws the gap mark, never "Invalid Date"', () => {
  for (const bad of ['nope', null, undefined, '', NaN, new Date('x'), '2026-02-31']) {
    const html = mod.dateBlock(bad);
    assert.match(html, /^<span class="kit-date kit-date--gap"><span class="kit-gap" role="img" aria-label="No date">—<\/span><\/span>$/, String(bad));
    assert.doesNotMatch(html, /Invalid|NaN|undefined/);
  }
});

test('dateBlock: the small line is mono in the mockup\'s case (no caps), the day tabular', () => {
  const sheet = css('13-kit-banner.css');
  assert.match(sheet, /\.kit-date__top\s*\{[^}]*font-family:\s*var\(--font-mono\)/);
  assert.doesNotMatch(sheet.match(/\.kit-date__top\s*\{[^}]*\}/)[0], /uppercase/);
  assert.match(sheet, /\.kit-date__day\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
  assert.doesNotMatch(sheet, /\.kit-vh\s*\{/, 'the hidden class lives in the kit base partial (13-kit-tray.css)');
});
