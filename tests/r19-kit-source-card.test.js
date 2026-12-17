'use strict';

// tests/r19-kit-source-card.test.js — K6, the popover and the source card
// (1.9 Plan B, Task 12; spec 5.7 and K6; rulings R67, R68).
//
// sourceCard() lists the six facts in the spec's order (Source, Captured,
// Captured by, Data through, Precision, Run), prints "Not recorded" for a
// fact that is not on record, draws one of the six source marks (the
// existing .prov-glyph; unknown when missing) and says when the run missed a
// part. sourceTrigger() is a real control that opens its card on a press or
// the I key, never on hover. The popover engine (components/popover.js) is
// driven here with the small event-capable DOM (tests/helpers/kit-dom.js):
// a press-only trigger never opens on hover; a pressed popover is a
// non-modal layer on the focus stack, Escape closes it once and focus goes
// back to the trigger; I opens it and app.js's Lens shortcut does not also
// run; keyboard focus leaving it closes it; the calendar and board chips
// keep their hover peek.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const STYLES = path.join(SOCIAL, 'styles');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const read = (...p) => fs.readFileSync(path.join(SOCIAL, ...p), 'utf8');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let mod; let sourceCard; let sourceTrigger;
test.before(async () => {
  mod = await import(url('components', 'kit', 'source-card.js'));
  ({ sourceCard, sourceTrigger } = mod);
});

// ── the three standard kit tests ────────────────────────────────────────────
test('source-card: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('source-card: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-source-card.css'), []));
test('source-card: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/source-card.js'), []));

// ── the card ────────────────────────────────────────────────────────────────
const terms = (html) => [...html.matchAll(/<dt class="kit-source-card__term">([^<]*)<\/dt>/g)].map((m) => m[1]);
const values = (html) => [...html.matchAll(/<dd class="kit-source-card__value[^"]*">([\s\S]*?)<\/dd>/g)]
  .map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
const FULL = Object.freeze({
  glyph: 'exact', source: 'Spotify for Artists, read on screen', capturedAt: 'Nov 9, 4:12 PM', capturedBy: 'Al',
  dataThrough: 'Nov 7', basis: 'calendar', precision: 'Exact', runGaps: [],
});

test('source-card: the six facts, in the order of spec 5.7', () => {
  assert.deepEqual(terms(sourceCard(FULL)), ['Source', 'Captured', 'Captured by', 'Data through', 'Precision', 'Run']);
  assert.deepEqual([...mod.SOURCE_FACTS], ['Source', 'Captured', 'Captured by', 'Data through', 'Precision', 'Run']);
  assert.deepEqual(values(sourceCard(FULL)), [
    'Spotify for Artists, read on screen', 'Nov 9, 4:12 PM', 'Al', 'Nov 7 by calendar day', 'Exact', 'The run was complete',
  ]);
});

test('source-card: an unknown fact prints "Not recorded", never a blank, a dash or a zero', () => {
  const html = sourceCard({});
  assert.deepEqual(terms(html), ['Source', 'Captured', 'Captured by', 'Data through', 'Precision', 'Run']);
  assert.deepEqual(values(html), Array(6).fill('Not recorded'));
  assert.equal((html.match(/is-missing/g) || []).length, 6);
  assert.doesNotMatch(html, />\s*(0|—|-)\s*</);
  // A basis without a date adds nothing: there is no day to qualify.
  assert.equal(values(sourceCard({ basis: 'calendar' }))[3], 'Not recorded');
});

test('source-card: runGaps — missed parts in plain words, null is not recorded, [] is complete', () => {
  const one = sourceCard({ ...FULL, runGaps: [{ part: 'the audience page' }] });
  assert.match(one, /This reading came from a run that missed the audience page</);
  const why = sourceCard({ ...FULL, runGaps: [{ part: 'the audience page', reason: 'it did not load' }] });
  assert.match(why, /This reading came from a run that missed the audience page \(it did not load\)</);
  const three = sourceCard({ ...FULL, runGaps: [{ part: 'A' }, { part: 'B', reason: 'timed out' }, { part: 'C' }] });
  assert.match(three, /run that missed A, B \(timed out\) and C</);
  assert.equal(values(sourceCard({ ...FULL, runGaps: null }))[5], 'Not recorded');
  assert.equal(values(sourceCard({ ...FULL, runGaps: [] }))[5], 'The run was complete');
});

test('source-card: basis words ride on the Data through line', () => {
  assert.equal(values(sourceCard({ ...FULL, basis: 'calendar' }))[3], 'Nov 7 by calendar day');
  assert.equal(values(sourceCard({ ...FULL, basis: 'since-last-capture' }))[3], 'Nov 7 since the last capture');
  assert.equal(values(sourceCard({ ...FULL, basis: 'weekly' }))[3], 'Nov 7');
  assert.deepEqual([...mod.SOURCE_BASES], ['calendar', 'since-last-capture']);
});

test('source-card: ISO dates are printed by passport-format; words pass as they are', () => {
  const v = values(sourceCard({ ...FULL, capturedAt: '2026-11-09T22:12:00Z', dataThrough: '2026-11-07' }));
  assert.match(v[1], /^Nov 9(, 2026)?, 4:12 PM$/);
  assert.match(v[3], /^Nov 7(, 2026)? by calendar day$/);
});

test('source-card: the glyph is one of the six source marks, pinned to adapters/provenance-map.js (R67)', () => {
  const src = read('adapters', 'provenance-map.js');
  const block = src.slice(src.indexOf('export const PROV_RANK'), src.indexOf('});', src.indexOf('export const PROV_RANK')));
  const keys = [...block.matchAll(/^\s*([a-z]+):\s*\d/gm)].map((m) => m[1]);
  assert.equal(keys.length, 6);
  assert.deepEqual([...mod.SOURCE_GLYPHS].sort(), keys.sort());
  for (const k of mod.SOURCE_GLYPHS) {
    assert.match(sourceCard({ ...FULL, glyph: k }), new RegExp(`<span class="prov-glyph ${k}" aria-hidden="true"></span>`));
  }
  assert.match(sourceCard({ ...FULL, glyph: 'bogus' }), /class="prov-glyph unknown"/, 'an unknown key draws the dashed mark');
  assert.match(sourceCard({ ...FULL, glyph: undefined }), /class="prov-glyph unknown"/, 'a missing key draws the dashed mark, never nothing');
  // The mark is never the only signal: the Source line names it in words.
  assert.match(sourceCard({ ...FULL, glyph: 'rounded' }), /prov-glyph rounded[\s\S]*Spotify for Artists/);
  // The kit draws no second glyph: the existing CSS does.
  assert.doesNotMatch(strip(fs.readFileSync(path.join(STYLES, '13-kit-source-card.css'), 'utf8')), /\.prov-glyph\./);
});

test('source-card: every value is escaped; sentence is one line under the list', () => {
  const html = sourceCard({ ...FULL, id: 'x"y', source: '<b>Spotify</b>', capturedBy: 'A & B', sentence: 'Rounded <i>here</i>.' });
  assert.match(html, /id="x&quot;y"/);
  assert.match(html, /&lt;b&gt;Spotify&lt;\/b&gt;/);
  assert.match(html, /A &amp; B/);
  assert.match(html, /<\/dl><p class="kit-source-card__sentence">Rounded &lt;i&gt;here&lt;\/i&gt;\.<\/p><\/div>$/);
  assert.doesNotMatch(sourceCard(FULL), /kit-source-card__sentence/);
});

// ── the trigger ─────────────────────────────────────────────────────────────
test('source-card: the trigger is a real control that opens its card on press, never on hover', () => {
  const html = sourceTrigger({ id: 'card-1', label: '12,408' });
  assert.match(html, /^<span class="kit-source-trigger" role="button" tabindex="0"/);
  assert.match(html, /tabindex="0"/);
  assert.match(html, /aria-haspopup="dialog"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-controls="card-1"/);
  assert.match(html, /data-action="pop"/);
  assert.match(html, /data-pop="src:card-1"/);
  assert.match(html, / data-pop-press /);
  assert.match(html, /aria-label="12,408, where this number came from"/);
  assert.match(html, /<span class="kit-source-trigger__num">12,408<\/span><span class="kit-source-trigger__mark"><svg/);
  assert.doesNotMatch(html, /data-tip/, 'a card on press, never also a name on hover');
  assert.match(sourceTrigger({ id: 'c', label: '1', expanded: true }), /class="kit-source-trigger is-open"[\s\S]*aria-expanded="true"/);
  assert.match(sourceTrigger({ id: 'a"b', label: '<1>' }), /aria-controls="a&quot;b"[\s\S]*&lt;1&gt;/);
  assert.throws(() => sourceTrigger({ label: '1' }), /card id/);
  assert.throws(() => sourceTrigger({ id: 'x' }), /label/);
});

test('source-card: no hover behaviour anywhere in the module or the partial', () => {
  const js = read('components', 'kit', 'source-card.js');
  assert.doesNotMatch(js, /mouseenter|mouseover|pointerover|addEventListener/);
  const css = strip(fs.readFileSync(path.join(STYLES, '13-kit-source-card.css'), 'utf8'));
  const hoverRules = [...css.matchAll(/([^{}]*:hover[^{}]*)\{([^}]*)\}/g)];
  assert.ok(hoverRules.length >= 1, 'the scan sees the hover rule');
  for (const [, sel, body] of hoverRules) {
    assert.doesNotMatch(body, /\b(display|opacity|visibility)\s*:/, `${sel.trim()} changes what shows on hover`);
  }
});

test('source-card: the focus ring reads --interact; motion only fast speeds and standard curves', () => {
  const css = strip(fs.readFileSync(path.join(STYLES, '13-kit-source-card.css'), 'utf8'));
  assert.match(css, /\.kit-source-trigger:is\(:focus-visible, \.is-focus\)\s*\{[^}]*outline: var\(--focus-w\) solid var\(--interact\)/);
  assert.match(css, /\.kit-source-card\s*\{[^}]*animation: kit-source-card-in var\(--dur-fast\) var\(--ease-enter\) both/);
  assert.match(css, /\.kit-source-card\.is-closing\s*\{[^}]*animation: kit-source-card-out var\(--dur-fast\) var\(--ease-exit\) both/);
  assert.match(css, /@keyframes kit-source-card-in\s*\{\s*from \{ opacity: 0; transform: scale\(\.98\); \}/);
  const shell = strip(fs.readFileSync(path.join(STYLES, '25-shell-motion.css'), 'utf8'));
  assert.match(shell, /:root \.kit-source-card \{[^}]*transform: none !important;[^}]*animation-duration: var\(--dur-fast\) !important;/);
  assert.match(shell, /html\[data-motion="reduced"\] \.kit-source-card \{[^}]*transform: none !important;/);
  assert.match(shell, /html\[data-motion="reduced"\] \.kit-source-card\.is-closing \{\s*--sa-rm-anim: sa-rm-out;/);
});

test('source-card: K6 is in the barrel at its K place, two columns', async () => {
  const kit = await import(url('components', 'kit', 'index.js'));
  const e = kit.KIT.find((x) => x.id === 'source-card');
  assert.ok(e);
  assert.equal(e.k, 6);
  assert.equal(e.title, 'Popover and source card');
  assert.equal(e.cols, 2);
  assert.equal(typeof kit.sourceCard, 'function');
  assert.equal(typeof kit.sourceTrigger, 'function');
  assert.equal(typeof kit.popPressAttrs, 'function');
});

test('source-card: the specimens show a trigger at rest, with focus, and the card open beside its number', () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  assert.match(by['trigger-rest'], /class="kit-source-trigger"/);
  assert.match(by['trigger-focus'], /class="kit-source-trigger is-focus"/);
  assert.match(by['trigger-hover'], /class="kit-source-trigger is-hover"/);
  assert.match(by['trigger-pressed'], /class="kit-source-trigger is-pressed"/);
  // in-row: 1.9 Plan D Task 15a (out of the Tab order; I on the row opens it).
  assert.deepEqual(mod.STATES.slice(4), ['trigger-rest', 'trigger-hover', 'trigger-pressed', 'trigger-focus', 'trigger-open', 'in-row']);
  assert.match(by['in-row'], /class="kit-source-trigger" role="button" tabindex="-1" data-row-trigger/);
  assert.match(mod.SPECIMENS.find((x) => x.state === 'trigger-open').label, /^Open: /);
  assert.match(by['trigger-open'], /kit-source-pair[\s\S]*aria-expanded="true"[\s\S]*kit-source-card kit-source-card--inline" id="kitsp-src-open"/);
  for (const s of ['complete', 'with-gaps', 'unknown-fields', 'rounded-source']) assert.match(by[s], /kit-source-card--inline/);
  assert.match(by['with-gaps'], /run that missed/);
  assert.match(by['rounded-source'], /prov-glyph rounded/);
  const ids = mod.SPECIMENS.flatMap((s) => [...s.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  assert.equal(new Set(ids).size, ids.length, 'one id per card on the page');
});

// ── infoTip: a wrapper over popPressAttrs ───────────────────────────────────
test('infoTip: press or I, never hover — data-pop-press, aria-haspopup, aria-expanded, no data-tip', async () => {
  const k = await import(url('components', 'figure-kit.js'));
  const html = k.infoTip('Delia <b>x</b> rose');
  assert.match(html, /^<button type="button" class="fk-tip" data-pop="fk:Delia &lt;b&gt;x&lt;\/b&gt; rose" data-pop-press aria-haspopup="dialog" aria-expanded="false" aria-label="Details: Delia &lt;b&gt;x&lt;\/b&gt; rose"><span aria-hidden="true">ⓘ<\/span><\/button>$/);
  assert.doesNotMatch(html, /data-tip/);
  assert.equal(k.infoTip(''), '');
  assert.equal(k.infoTip('   '), '');
  for (const odd of [null, undefined, 0, 42, {}, [], true]) assert.equal(k.infoTip(odd), '', `never throws on ${JSON.stringify(odd)}`);
  assert.match(k.infoTip('A sentence', { label: 'Method' }), /aria-label="Method: A sentence"/);
  assert.match(k.infoTip('x', {}), /aria-label="Details: x"/);
  const src = read('components', 'figure-kit.js');
  assert.match(src, /import \{ popPressAttrs \} from '\.\/kit\/source-card\.js';/);
  assert.match(src.slice(src.indexOf('export function infoTip')), /popPressAttrs\(\{ pop: FK_POP_PREFIX \+ s \}\)/);
});

// ── the engine ──────────────────────────────────────────────────────────────
// One fake document per bind (helpers/kit-dom.js).
async function withEngine(fn) {
  const doc = new KitDocument();
  const observers = [];
  class MO {
    constructor(cb) { this.cb = cb; this.on = false; observers.push(this); }
    observe() { this.on = true; }
    disconnect() { this.on = false; }
  }
  const restore = install(doc, { MutationObserver: MO, getComputedStyle: () => ({ animationDuration: '0s', getPropertyValue: () => '' }) });
  const FL = await import(url('core', 'focus-layers.js'));
  const pop = await import(url('components', 'popover.js'));
  const content = await import(url('components', 'popover-content.js'));
  FL.__resetFocusLayersForTest();
  pop.__resetPopoverForTest();
  const unreg = content.registerPopKeys({ 'test:': (rest) => `<div class="pb">${rest}</div>` }, { replace: true });
  try {
    pop.initPopover();
    await fn({ doc, pop, FL, observers });
  } finally {
    unreg();
    pop.__resetPopoverForTest();
    FL.__resetFocusLayersForTest();
    restore();
  }
}
const node = (doc) => doc.getElementById('pop');
const isOpen = (doc) => !!node(doc) && !node(doc).hidden;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('engine: a press-only trigger never opens on hover; a press opens it as a non-modal layer', async () => {
  await withEngine(async ({ doc, pop, FL }) => {
    const [btn] = await mount(doc, '<button type="button" class="fk-tip" data-pop="test:hello" data-pop-press aria-haspopup="dialog" aria-expanded="false">i</button>');
    doc.fire('pointerover', { target: btn, pointerType: 'mouse' });
    await wait(30);
    assert.equal(isOpen(doc), false, 'hover opened nothing');
    assert.equal(pop.isPopoverOpen(), false);
    btn.focus();
    doc.fire('click', { target: btn });
    assert.equal(isOpen(doc), true, 'a press opens it');
    assert.equal(pop.isPopoverPinned(), true);
    assert.equal(btn.getAttribute('aria-expanded'), 'true');
    const top = FL.topLayer();
    assert.ok(top, 'a layer on the stack');
    assert.equal(top.root, node(doc), 'its root is the popover');
    // Non-modal: with no modal layer, Tab is the browser's.
    const tab = doc.key('Tab');
    assert.equal(tab.defaultPrevented, false, 'Tab is untouched on a plain page');
    doc.fire('click', { target: btn });
    assert.equal(pop.isPopoverOpen(), false, 'a second press closes it');
    assert.equal(FL.topLayer(), null, 'and pops its layer');
  });
});

test('engine: Escape closes a pressed popover once, through the stack, and focus returns to the trigger', async () => {
  await withEngine(async ({ doc, pop, FL }) => {
    const [btn] = await mount(doc, '<button type="button" data-pop="test:a" data-pop-press aria-expanded="false">i</button>');
    let hostSaw = 0;
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape') hostSaw += 1; });
    btn.focus();
    doc.fire('click', { target: btn });
    assert.equal(pop.isPopoverOpen(), true);
    doc.body.focus();
    const e = doc.key('Escape');
    assert.equal(pop.isPopoverOpen(), false, 'closed');
    assert.equal(e.defaultPrevented, true);
    assert.equal(hostSaw, 0, 'one press, one close: the key stopped at the stack');
    assert.equal(FL.topLayer(), null);
    assert.equal(doc.activeElement, btn, 'focus is back on the trigger');
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
    const again = doc.key('Escape');
    assert.equal(again.defaultPrevented, false, 'a second Escape has nothing of the popover\'s to close');
  });
});

test('engine: with a sheet open under it, one Escape closes only the popover', async () => {
  await withEngine(async ({ doc, pop, FL }) => {
    const [sheet] = await mount(doc, '<div class="sheet"><button type="button" id="in-sheet" data-pop="test:s" data-pop-press>i</button><button type="button" id="next">Next</button></div>');
    let sheetClosed = 0;
    FL.pushLayer({ root: sheet, onClose: () => { sheetClosed += 1; } });
    const btn = doc.getElementById('in-sheet');
    btn.focus();
    doc.fire('click', { target: btn });
    assert.equal(pop.isPopoverOpen(), true);
    doc.key('Escape');
    assert.equal(pop.isPopoverOpen(), false, 'the popover closed');
    assert.equal(sheetClosed, 0, 'the sheet stays');
    assert.equal(FL.topLayer().root, sheet, 'the sheet is the top layer again');
    assert.equal(doc.activeElement, btn);
    doc.key('Escape');
    assert.equal(sheetClosed, 1, 'the next Escape is the sheet\'s');
  });
});

test('engine: I on a focused press trigger opens its card and the Lens shortcut does not also run; elsewhere the Lens keeps I', async () => {
  await withEngine(async ({ doc, pop }) => {
    const [btn, field, other] = await mount(doc, '<button type="button" data-pop="test:i" data-pop-press>i</button><input type="text"><button type="button">Other</button>');
    // app.js binds its keyboard floor (the Lens' `i`) on document, bubble.
    let lens = 0;
    doc.addEventListener('keydown', (e) => { if (e.key === 'i') lens += 1; });
    btn.focus();
    const e = doc.key('i');
    assert.equal(pop.isPopoverOpen(), true, 'I opened the card');
    assert.equal(pop.popoverAnchor(), btn);
    assert.equal(lens, 0, 'the Lens did not also fire');
    assert.equal(e.defaultPrevented, true);
    doc.key('I');
    assert.equal(pop.isPopoverOpen(), false, 'I again closes it');
    doc.key('i', { metaKey: true });
    assert.equal(pop.isPopoverOpen(), false, '⌘I is not this key');
    field.focus();
    doc.key('i');
    assert.equal(pop.isPopoverOpen(), false, 'I typed into a field opens nothing');
    other.focus();
    doc.key('i');
    assert.equal(pop.isPopoverOpen(), false, 'I with focus elsewhere opens nothing');
    assert.equal(lens, 3, 'the Lens kept the field\'s and the other control\'s I, and saw the ⌘I');
    const src = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
    assert.match(src, /document\.addEventListener\('keydown', _globalKeydown\);/, 'the Lens floor is a document bubble listener');
    assert.match(src, /if \(event\.key === 'i' && !state\.lens\)/);
  });
});

test('engine: Enter and Space open a sourceTrigger (a span); a native button is left to its own click', async () => {
  await withEngine(async ({ doc, pop }) => {
    const [trig] = await mount(doc, sourceTrigger({ id: 'c1', label: '12,408' }));
    trig.focus();
    let d38 = 0;
    doc.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') d38 += 1; });
    const e = doc.key('Enter');
    // "src:c1" has no record in the context: nothing opens (no synthesis).
    assert.equal(pop.isPopoverOpen(), false);
    assert.equal(e.defaultPrevented, true, 'the key was the trigger\'s');
    assert.equal(d38, 0, 'app.js\'s D-38 activation does not also dispatch it');
    pop.setPopoverContext({ sourceCards: { c1: { glyph: 'rounded', source: 'Instagram' } } });
    // A glass popover's close leaves its travel's end state inline (live pass
    // finding): the card must not inherit it and open invisible.
    node(doc).style.setProperty('opacity', '0');
    node(doc).style.setProperty('transform', 'scale(0.94)');
    node(doc).setAttribute('data-mat-fade', '');
    doc.key(' ');
    assert.equal(node(doc).style.getPropertyValue('opacity'), '', 'no stale inline opacity');
    assert.equal(node(doc).style.getPropertyValue('transform'), '', 'no stale inline scale');
    assert.equal(node(doc).hasAttribute('data-mat-fade'), false);
    assert.equal(pop.isPopoverOpen(), true, 'Space opened it');
    assert.equal(node(doc).getAttribute('data-pop-card'), 'source', 'the node shows a bare card');
    assert.match(node(doc).innerHTML, /<div class="kit-source-card" id="c1" data-source-glyph="rounded">/);
    assert.match(node(doc).innerHTML, /Instagram/);
    assert.equal(trig.getAttribute('aria-expanded'), 'true');
    doc.key('Enter');
    assert.equal(pop.isPopoverOpen(), false, 'Enter closes it');
    const [btn] = await mount(doc, '<button type="button" data-pop="test:b" data-pop-press>i</button>');
    btn.focus();
    const n = doc.key('Enter');
    assert.equal(n.defaultPrevented, false, 'a native button clicks by itself');
    assert.equal(pop.isPopoverOpen(), false);
  });
});

test('engine: a source card resolves from ctx.sourceCards (object or Map) or ctx.sourceCard(id); no record, nothing opens', async () => {
  await withEngine(async ({ pop }) => {
    const { popContent } = await import(url('components', 'popover-content.js'));
    assert.equal(popContent('src:a', null), '');
    assert.equal(popContent('src:a', { sourceCards: {} }), '');
    assert.match(popContent('src:a', { sourceCards: { a: { source: 'X' } } }), /id="a"[\s\S]*X/);
    assert.match(popContent('src:a', { sourceCards: new Map([['a', { source: 'Y' }]]) }), /Y/);
    assert.match(popContent('src:a', { sourceCard: (id) => ({ source: `Z ${id}` }) }), /Z a/);
    assert.doesNotMatch(popContent('src:a', { sourceCards: { a: { source: 'X', inline: true } } }), /--inline/, 'never the kit page\'s in-flow form');
    pop.initPopover();
    assert.match(popContent('src:a', { sourceCards: { a: {} } }), /Not recorded/, 'registered once, idempotently');
  });
});

test('engine: keyboard focus leaving a pressed popover closes it; a press elsewhere is the click actor\'s', async () => {
  await withEngine(async ({ doc, pop, FL }) => {
    const [btn, next] = await mount(doc, '<button type="button" data-pop="test:f" data-pop-press>i</button><button type="button">Next</button>');
    btn.focus();
    doc.key('i');
    assert.equal(pop.isPopoverOpen(), true);
    // Tab: the browser moves focus.
    doc.key('Tab');
    next.focus();
    doc.fire('focusin', { target: next });
    assert.equal(pop.isPopoverOpen(), false, 'Tab moved on and the popover closed');
    assert.equal(FL.topLayer(), null);
    // A press elsewhere: the focus that follows is left to the click actor,
    // so the host can still read that the click dismissed a popover.
    btn.focus();
    doc.key('i');
    doc.fire('pointerdown', { target: next, pointerType: 'mouse' });
    next.focus();
    doc.fire('focusin', { target: next });
    assert.equal(pop.isPopoverOpen(), true, 'not yet: the click decides');
    let hadOpen = null;
    doc.addEventListener('click', (e) => { hadOpen = pop.popoverWasOpenBefore(e); });
    doc.fire('click', { target: next });
    assert.equal(hadOpen, true, 'the host read a truthful hadOpen');
    assert.equal(pop.isPopoverOpen(), false, 'the click actor closed it');
    assert.equal(FL.topLayer(), null);
  });
});

test('engine: every other close path pops the layer — scroll, resize, another popover, a repaint, resetPopoverState', async () => {
  await withEngine(async ({ doc, pop, FL, observers }) => {
    const [a, b] = await mount(doc, '<button type="button" data-pop="test:1" data-pop-press>a</button><button type="button" data-pop="test:2" data-pop-press>b</button>');
    const open = (t) => { t.focus(); doc.fire('click', { target: t }); assert.ok(FL.topLayer(), 'open'); };
    open(a);
    doc.window._ls.filter((l) => l.type === 'scroll').forEach((l) => l.fn({}));
    assert.equal(FL.topLayer(), null, 'scroll');
    open(a);
    doc.window._ls.filter((l) => l.type === 'resize').forEach((l) => l.fn({}));
    assert.equal(FL.topLayer(), null, 'resize');
    open(a);
    open(b);
    assert.equal(pop.popoverAnchor(), b);
    assert.equal(FL.topLayer() && FL.topLayer().root, node(doc));
    // Exactly one layer: popping it empties the stack.
    pop.closePopover();
    assert.equal(FL.topLayer(), null, 'another popover replaced the first layer, it did not stack a second');
    open(a);
    const live = observers.filter((o) => o.on);
    assert.equal(live.length, 1, 'one observer while a pressed popover is up');
    a.remove();
    live[0].cb([]);
    assert.equal(pop.isPopoverOpen(), false, 'a repaint removed the trigger');
    assert.equal(FL.topLayer(), null);
    assert.equal(observers.filter((o) => o.on).length, 0);
    open(b);
    pop.resetPopoverState();
    assert.equal(FL.topLayer(), null, 'resetPopoverState');
  });
});

test('engine: a plain [data-pop] chip (calendar, board) still peeks on hover, never as a layer, never taking focus', async () => {
  await withEngine(async ({ doc, pop, FL }) => {
    const [chip, other] = await mount(doc, '<button type="button" data-action="pop" data-pop="test:chip">chip</button><button type="button">x</button>');
    other.focus();
    doc.fire('pointerover', { target: chip, pointerType: 'mouse' });
    assert.equal(pop.isPopoverOpen(), true, 'the hover peek still opens');
    assert.equal(pop.isPopoverPinned(), false);
    assert.equal(FL.topLayer(), null, 'a peek is never a layer');
    assert.equal(doc.activeElement, other, 'and takes no focus');
    const e = doc.key('Escape');
    assert.equal(pop.isPopoverOpen(), false, 'the window actor still closes a peek');
    assert.equal(e.defaultPrevented, true);
    // A press on a peeking chip pins it: now it is a layer.
    doc.fire('pointerover', { target: chip, pointerType: 'mouse' });
    doc.fire('click', { target: chip });
    assert.equal(pop.isPopoverPinned(), true);
    assert.ok(FL.topLayer());
  });
});

test('engine: popover.js reads I in the window-capture sampler and the R71 entry says so', () => {
  const src = read('components', 'popover.js');
  assert.match(src, /window\.addEventListener\('keydown', \(e\) => \{ sampleEvent\(e\); _lastInput = 'key'; pressKey\(e\); \}, true\);/);
  assert.doesNotMatch(src.slice(src.indexOf('function pressKey'), src.indexOf('function sourceCardFor')), /'Escape'|'Tab'/,
    'the press keys never act on Escape or Tab');
  const fl = fs.readFileSync(path.join(__dirname, 'r19-b-focus-layers.test.js'), 'utf8');
  assert.match(fl, /'renderer\/social\/components\/popover\.js': 'different key: /);
});

// ── task 20 fix round 1: the net runs after the press, for trusted clicks too ──
const PANEL_KEY = { 'panel:': () => '<div class="kit-source-card" data-pop-panel role="group" aria-labelledby="pt"><p id="pt" tabindex="-1">Custom range</p></div>' };
async function withPanel(fn) {
  await withEngine(async (env) => {
    const unreg = (await import(url('components', 'popover-content.js'))).registerPopKeys(PANEL_KEY, { replace: true });
    try {
      const [btn] = await mount(env.doc, '<button type="button" data-pop="panel:x" data-pop-press aria-haspopup="dialog" aria-expanded="false">Custom</button>');
      await env.doc.fireTrusted('click', { target: btn });
      await wait(5);
      assert.equal(isOpen(env.doc), true, 'a trusted press opens the panel');
      // The fake keeps innerHTML as text, so a control inside is put in by hand.
      const inside = (attrs = {}) => {
        const el = env.doc.createElement('button');
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
        node(env.doc).appendChild(el);
        return el;
      };
      await fn({ ...env, btn, inside });
    } finally { unreg(); }
  });
}

test('engine: a second trusted press on the open popover\'s trigger closes it and does not reopen it', async () => {
  await withPanel(async ({ doc, pop, btn }) => {
    await doc.fireTrusted('click', { target: btn });
    assert.equal(pop.isPopoverOpen(), false, 'closed by the press');
    await wait(5);
    assert.equal(pop.isPopoverOpen(), false, 'and still closed once the net has run');
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
  });
});

test('engine: a trusted press on a control inside a panel leaves it open', async () => {
  await withPanel(async ({ doc, inside }) => {
    const apply = inside({ 'data-action': 'scope-custom-apply' });
    await doc.fireTrusted('click', { target: apply });
    await wait(5);
    assert.equal(isOpen(doc), true, 'Apply inside the panel did not close it');
  });
});

test('engine: a closer inside still closes under a host that stops the press', async () => {
  await withPanel(async ({ doc, inside }) => {
    const closer = inside({ 'data-action': 'open-artist-at', 'data-pop-close': '' });
    const stop = (e) => e.stopPropagation();
    doc.addEventListener('click', stop);
    try {
      await doc.fireTrusted('click', { target: closer });
      await wait(5);
      assert.equal(isOpen(doc), false, 'the net closed it after the dispatch');
    } finally { doc.removeEventListener('click', stop); }
  });
});

test('engine: a stopped press outside is still closed by the net', async () => {
  await withPanel(async ({ doc, pop }) => {
    const stop = (e) => e.stopPropagation();
    doc.addEventListener('click', stop);
    try {
      await doc.fireTrusted('click', { target: doc.body });
      await wait(5);
      assert.equal(pop.isPopoverOpen(), false);
    } finally { doc.removeEventListener('click', stop); }
  });
});

// The node's name while a panel is open (aria-labelledby, popover.js
// nameFromPanel) needs parsed content, which this fake does not build from
// innerHTML: it is pinned by source here and printed live in the report.
test('engine: an open panel names the node by its title; closing takes "Detail" back', () => {
  const src = read('components', 'popover.js');
  assert.match(src, /function nameFromPanel\(el, slot\)/);
  assert.match(src, /if \(by\) el\.setAttribute\('aria-labelledby', by\);\n  else el\.removeAttribute\('aria-labelledby'\);/);
  assert.match(src, /el\.removeAttribute\('data-pop-card'\);\n    el\.removeAttribute\('aria-labelledby'\);/);
  assert.match(src, /nameFromPanel\(el, slot\);/);
});

test('engine: a press inside a hover peek leaves the peek as it was', async () => {
  await withEngine(async ({ doc, pop }) => {
    const [chip] = await mount(doc, '<span class="chip" data-pop="test:peek">chip</span>');
    doc.fire('pointerover', { target: chip, pointerType: 'mouse' });
    await wait(400);
    assert.equal(isOpen(doc), true, 'the hover peek is open');
    const el = doc.createElement('span');
    node(doc).appendChild(el);
    await doc.fireTrusted('click', { target: el });
    await wait(5);
    assert.equal(isOpen(doc), true, 'a press inside the peek is inert');
    assert.equal(pop.isPopoverPinned(), false, 'and does not pin it');
  });
});
