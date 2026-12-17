'use strict';

// tests/r19-kit-tray.test.js — K16, the tray and the card (1.9 Plan B, Task 6).
// A tray holds the label on the recessed plane; a card holds the content on
// the raised plane inside it. A tray never sits inside a card.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const KIT = path.join(__dirname, '..', 'renderer', 'social', 'components', 'kit');
let mod;
let tray;
let card;
test.before(async () => {
  mod = await import(pathToFileURL(path.join(KIT, 'tray.js')).href);
  ({ tray, card } = mod);
});

// ── the three standard kit tests ────────────────────────────────────────────
test('tray: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('tray: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-tray.css'), []));
test('tray: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/tray.js'), []));
test('tray: the shared escape helper is pure', () => assert.deepEqual(importsOutsideKit('components/kit/_html.js'), []));

// ── the brief's own ─────────────────────────────────────────────────────────
test('a tray never sits inside a card', () => assert.throws(() => card({ body: tray({ label: 'x', body: '' }) })));

test('the states are rest, inverse and framed, frozen', () => {
  assert.deepEqual([...mod.STATES], ['rest', 'inverse', 'framed']);
  assert.ok(Object.isFrozen(mod.STATES));
  assert.ok(Object.isFrozen(mod.SPECIMENS));
  for (const s of mod.SPECIMENS) assert.ok(s.label && s.html, `${s.state} has a label and html`);
});

test('the inverse specimen is the only one on the inverse plane', () => {
  const inv = mod.SPECIMENS.filter((s) => s.html.includes('kit-card--inv'));
  assert.deepEqual(inv.map((s) => s.state), ['inverse']);
});

test('tray draws the label on its head and the body below it', () => {
  const html = tray({ id: 'week', label: 'Streams gained', body: '<p>b</p>' });
  assert.match(html, /^<section class="kit-tray" id="week" aria-labelledby="week-label">/);
  assert.ok(html.includes('<span class="kit-tray__label" id="week-label">Streams gained</span>'));
  assert.ok(html.includes('<div class="kit-tray__body"><p>b</p></div>'));
  assert.ok(!html.includes('kit-tray__actions'), 'no actions slot when none are given');
});

test('tray passes actions through on the head', () => {
  const html = tray({ label: 'Coverage', actions: '<a href="#x">Open</a>', body: '' });
  assert.ok(html.includes('<div class="kit-tray__actions"><a href="#x">Open</a></div>'));
});

test('tray with no id has no id and no label reference', () => {
  const html = tray({ label: 'x', body: '' });
  assert.ok(!/\sid=/.test(html));
  assert.ok(!html.includes('aria-labelledby'));
});

test('tray with no label and no actions has no head', () => {
  const html = tray({ body: 'b' });
  assert.ok(!html.includes('kit-tray__head'));
  assert.ok(html.includes('<div class="kit-tray__body">b</div>'));
});

test('tray escapes the label, the id and the extra class', () => {
  const html = tray({ id: 'a"b', label: '<b>Tom & "Jerry"</b>', cls: 'x" onclick="y', body: '' });
  assert.ok(html.includes('&lt;b&gt;Tom &amp; &quot;Jerry&quot;&lt;/b&gt;'));
  assert.ok(html.includes('id="a&quot;b"'));
  assert.ok(html.includes('class="kit-tray x&quot; onclick=&quot;y"'));
  assert.ok(!html.includes('onclick="y'));
});

test('card draws the raised plane, and the inverse plane on request', () => {
  assert.equal(card({ body: 'b' }), '<div class="kit-card">b</div>');
  assert.equal(card({ body: 'b', inverse: true }), '<div class="kit-card kit-card--inv">b</div>');
  assert.equal(card({ body: '', cls: 'wide' }), '<div class="kit-card wide"></div>');
  assert.equal(card(), '<div class="kit-card"></div>');
});

test('card escapes the extra class', () => {
  assert.equal(card({ body: '', cls: '"><x' }), '<div class="kit-card &quot;&gt;&lt;x"></div>');
});

test('a card may hold a card, and a class that only starts with kit-tray is not a tray', () => {
  assert.doesNotThrow(() => card({ body: card({ body: 'inner' }) }));
  assert.doesNotThrow(() => card({ body: '<span class="kit-tray__label">x</span>' }));
  assert.throws(() => card({ body: '<section class="wide kit-tray">x</section>' }), /tray/);
});

test('isCard says whether markup is a card at its root', () => {
  assert.equal(mod.isCard(card({ body: 'x' })), true);
  assert.equal(mod.isCard(card({ body: 'x', inverse: true })), true);
  assert.equal(mod.isCard('<button class="kit-btn">x</button>'), false);
  assert.equal(mod.isCard(tray({ body: card({ body: 'x' }) })), false);
});

test('the partial nests the radii: tray outside, card inside, tray padding between', () => {
  const fs = require('node:fs');
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'styles', '13-kit-tray.css'), 'utf8');
  assert.match(css, /\.kit-tray\s*\{[^}]*border-radius:\s*var\(--r-tray\)[^}]*\}/);
  assert.match(css, /\.kit-tray\s*\{[^}]*padding:\s*var\(--tray-pad\)[^}]*\}/);
  assert.match(css, /\.kit-tray\s*\{[^}]*background:\s*var\(--sf-sunken\)[^}]*\}/);
  assert.match(css, /\.kit-card\s*\{[^}]*border-radius:\s*var\(--r-card\)[^}]*\}/);
  assert.match(css, /\.kit-card\s*\{[^}]*background:\s*var\(--sf-raised\)[^}]*\}/);
  assert.match(css, /\.kit-card--inv\s*\{[^}]*background:\s*var\(--inv\)[^}]*\}/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /box-shadow:(?!\s*(?:inset|none)\b)/, 'no outer shadow does the work of depth');
});

test('the kit\'s one visually hidden class .kit-vh lives in the base partial and clips, not hides', () => {
  const fs = require('node:fs');
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'styles', '13-kit-tray.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const m = css.match(/\.kit-vh\s*\{([^}]*)\}/);
  assert.ok(m, '.kit-vh is defined in 13-kit-tray.css');
  assert.match(m[1], /position:\s*absolute\s*!important/);
  assert.match(m[1], /clip-path:\s*inset\(50%\)/);
  assert.doesNotMatch(m[1], /display:\s*none|visibility:\s*hidden/);
});

// ── 1.9 Plan D Task 12 (amended): card takes attrs and tag; tray takes attrs ─
test('card takes a tag and escaped attributes, in order', () => {
  assert.equal(card({ body: 'b', tag: 'section', attrs: { 'data-iid': 'w-3', 'data-tpl': 'stat', 'aria-labelledby': 'w-3-t', 'aria-grabbed': false } }),
    '<section class="kit-card" data-iid="w-3" data-tpl="stat" aria-labelledby="w-3-t" aria-grabbed="false">b</section>');
  assert.equal(card({ body: '', attrs: { 'data-tpl': '"><x' } }), '<div class="kit-card" data-tpl="&quot;&gt;&lt;x"></div>');
  assert.equal(card({ body: '', attrs: { 'data-x': null, id: undefined } }), '<div class="kit-card"></div>');
  assert.equal(card({ body: 'b', inverse: true, cls: 'wide', tag: 'article', attrs: { id: 'hero' } }), '<article class="kit-card kit-card--inv wide" id="hero">b</article>');
});
test('only div, section and article; only data-, aria-, id, role, tabindex, draggable', () => {
  assert.throws(() => card({ tag: 'button' }), /tag must be div, section or article/);
  for (const name of ['class', 'style', 'onclick', 'href', 'data-X']) assert.throws(() => card({ attrs: { [name]: 'x' } }), /is not allowed/);
  assert.throws(() => card({ attrs: new Map([['id', 'x']]) }), /plain object/);
});
test('a tray never sits inside a card, whatever the tag', () => {
  assert.throws(() => card({ tag: 'section', body: tray({ label: 'x', body: '' }) }), /tray/);
});
test('isCard reads a section or article card; the old calls are unchanged', () => {
  assert.equal(mod.isCard(card({ tag: 'section', body: 'x' })), true);
  assert.equal(mod.isCard(card({ tag: 'article', body: 'x' })), true);
  assert.equal(card({ body: 'b' }), '<div class="kit-card">b</div>');
});
test('the kit page shows the framed card as itself', () => {
  const s = mod.SPECIMENS.find((x) => x.state === 'framed');
  assert.match(s.html, /^<section class="kit-card" aria-label="Framed card">/);
  assert.ok(mod.STATES.includes('framed'));
});
test('tray takes escaped attributes after its own label link', () => {
  assert.equal(tray({ id: 'w-3', label: 'Streams gained', body: 'b', attrs: { 'data-iid': '3', 'data-tpl': 'desk-streams', 'aria-grabbed': false, 'data-dragging': null } }),
    '<section class="kit-tray" id="w-3" aria-labelledby="w-3-label" data-iid="3" data-tpl="desk-streams" aria-grabbed="false">'
    + '<header class="kit-tray__head"><span class="kit-tray__label" id="w-3-label">Streams gained</span></header><div class="kit-tray__body">b</div></section>');
});
test('tray refuses the names it writes itself, and anything outside the allow-list', () => {
  for (const name of ['class', 'id', 'aria-labelledby', 'style', 'onclick', 'href']) {
    assert.throws(() => tray({ id: 't', label: 'x', body: '', attrs: { [name]: 'x' } }), /is not allowed/);
  }
  assert.equal(tray({ id: 't', label: 'x', body: '' }), tray({ id: 't', label: 'x', body: '', attrs: {} }));
});
