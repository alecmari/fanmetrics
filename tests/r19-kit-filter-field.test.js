'use strict';

// tests/r19-kit-filter-field.test.js — K4, the filter field (1.9 Plan B,
// Task 19), its key engine (components/filter-field-keys.js, ruling R86) and
// the kit page's working specimens (screens/kit/filter-demo.js).
//
// One field holds the tokens, then the text input, then the live count. The
// input is a combobox over a listbox of suggestions; the count is a polite
// live region that holds words only. Saved views sit under the field as kit
// tokens. The key engine gives Backspace, the arrows, Home, End, Enter and
// Escape their meaning; an open list is one watched non-modal focus layer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const partial = () => strip(fs.readFileSync(path.join(SOCIAL, 'styles', '13-kit-filter-field.css'), 'utf8'));

let mod;
let filterField;
let parseFilterText;
test.before(async () => {
  mod = await import(url('components', 'kit', 'filter-field.js'));
  ({ filterField, parseFilterText } = mod);
});

const TOKENS = [
  { key: 'platform', label: 'Platform', value: 'TikTok' },
  { key: 'since', label: 'Since release' },
  { key: 'artist', label: 'Artist', value: 'The Lanterns' },
];
const SUGG = [
  { key: 'platform', label: 'Platform', hint: 'platform:tiktok' },
  { key: 'type', label: 'Type', hint: 'type:reel' },
  { key: 'artist', label: 'Artist' },
];
const base = (extra = {}) => ({ id: 'ff', actionPrefix: 'flt', ...extra });
const openTags = (html, re) => html.match(re) || [];
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`)); return m ? m[1] : null; };
const inputTag = (html) => openTags(html, /<input\b[^>]*>/g)[0];

async function withDoc(fn) {
  const doc = new KitDocument();
  doc.documentElement.dataset.motion = 'instant';
  const restore = install(doc);
  try { return await fn(doc); } finally { restore(); }
}

// ── the three standard kit tests ────────────────────────────────────────────
test('filter-field: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('filter-field: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-filter-field.css'), []));
test('filter-field: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/filter-field.js'), []));

// ── states ─────────────────────────────────────────────────────────────────
test('the states are the brief\'s six, plus focus, one-result, and the hover looks', () => {
  for (const s of ['empty', 'typing', 'with-tokens', 'suggesting', 'no-results', 'saved-view', 'focus', 'one-result', 'hover', 'row-hover']) {
    assert.ok(mod.STATES.includes(s), `state ${s}`);
  }
  assert.ok(Object.isFrozen(mod.STATES));
  assert.ok(Object.isFrozen(mod.SPECIMENS));
  const ids = mod.SPECIMENS.flatMap((s) => openTags(s.html, /\sid="([^"]+)"/g));
  assert.equal(new Set(ids).size, ids.length, 'every id on the kit page is unique');
});

// ── parseFilterText (the brief's assertions, verbatim) ──────────────────────
test('parseFilterText: platform:spotify lofi', () => {
  assert.deepEqual(parseFilterText('platform:spotify lofi', ['platform']), [{ key: 'platform', value: 'spotify' }, { key: 'text', value: 'lofi' }]);
});
test('parseFilterText: empty text gives []', () => {
  assert.deepEqual(parseFilterText('', ['platform', 'type']), []);
  assert.deepEqual(parseFilterText('   \t ', ['platform']), []);
  assert.deepEqual(parseFilterText(null, ['platform']), []);
});
test('parseFilterText: quoted values keep spaces, unknown keys stay text, bare words join in order, keys ignore case', () => {
  assert.deepEqual(parseFilterText('artist:"The Lanterns" type:reel', ['artist', 'type']),
    [{ key: 'artist', value: 'The Lanterns' }, { key: 'type', value: 'reel' }]);
  assert.deepEqual(parseFilterText('late mood:calm night', ['platform']), [{ key: 'text', value: 'late mood:calm night' }]);
  assert.deepEqual(parseFilterText('PLATFORM:TikTok', ['platform']), [{ key: 'platform', value: 'TikTok' }]);
  assert.deepEqual(parseFilterText('lofi Platform:spotify beats', ['platform']),
    [{ key: 'platform', value: 'spotify' }, { key: 'text', value: 'lofi beats' }]);
  assert.deepEqual(parseFilterText('"slow jams" type:reel', ['type']),
    [{ key: 'type', value: 'reel' }, { key: 'text', value: 'slow jams' }]);
  assert.deepEqual(parseFilterText('platform:', ['platform']), [{ key: 'text', value: 'platform:' }], 'a key with no value yet is text');
  assert.deepEqual(parseFilterText('type:reel', null), [{ key: 'text', value: 'type:reel' }], 'no fields: everything is text');
});

// ── markup: the combobox ────────────────────────────────────────────────────
test('the input is a named combobox with stable ids and the input action', () => {
  const html = filterField(base({ tokens: [], resultCount: 148 }));
  const tag = inputTag(html);
  assert.equal(attr(tag, 'id'), 'ff-input');
  assert.equal(attr(tag, 'role'), 'combobox');
  assert.equal(attr(tag, 'aria-autocomplete'), 'list');
  assert.equal(attr(tag, 'aria-label'), 'Filter');
  assert.equal(attr(tag, 'data-action'), 'flt-input');
  assert.equal(attr(filterField(base({ label: 'Filter posts' })).match(/<input\b[^>]*>/)[0], 'aria-label'), 'Filter posts');
});

test('no suggestions: no listbox element and aria-expanded="false" (nothing points at a missing list)', () => {
  const html = filterField(base({ suggestions: [] }));
  assert.doesNotMatch(html, /role="listbox"/);
  assert.equal(attr(inputTag(html), 'aria-expanded'), 'false');
  assert.equal(attr(inputTag(html), 'aria-controls'), null);
  assert.equal(attr(inputTag(html), 'aria-activedescendant'), null);
});

test('suggestions: a listbox of options with label, quiet hint, the add action and stable ids', () => {
  const html = filterField(base({ draft: 'p', suggestions: SUGG }));
  assert.equal(attr(inputTag(html), 'aria-expanded'), 'true');
  assert.equal(attr(inputTag(html), 'aria-controls'), 'ff-list');
  const list = openTags(html, /<[a-z]+\b[^>]*role="listbox"[^>]*>/g);
  assert.equal(list.length, 1);
  assert.equal(attr(list[0], 'id'), 'ff-list');
  assert.match(list[0], /class="[^"]*\bkit-menu\b/, 'drawn with the K5 list look');
  const opts = openTags(html, /<[a-z]+\b[^>]*role="option"[^>]*>/g);
  assert.equal(opts.length, 3);
  opts.forEach((o, i) => {
    assert.equal(attr(o, 'id'), `ff-opt-${i}`);
    assert.equal(attr(o, 'data-action'), 'flt-add');
    assert.equal(attr(o, 'data-key'), SUGG[i].key);
    assert.match(o, /class="[^"]*\bkit-menu__item\b/);
    assert.equal(attr(o, 'aria-selected'), 'false');
  });
  assert.match(html, /class="kit-filter__hint">platform:tiktok</);
  assert.equal(openTags(html, /class="kit-filter__hint"/g).length, 2, 'a suggestion with no hint draws none');
});

// ── markup: tokens ──────────────────────────────────────────────────────────
test('tokens are kit tokens; each remove carries the remove action and key; only the last is data-last', () => {
  const html = filterField(base({ tokens: TOKENS }));
  const xs = openTags(html, /<button\b[^>]*class="kit-token__x[^"]*"[^>]*>/g);
  assert.equal(xs.length, 3);
  xs.forEach((x, i) => {
    assert.equal(attr(x, 'data-action'), 'flt-remove');
    assert.equal(attr(x, 'data-key'), TOKENS[i].key);
  });
  assert.deepEqual(xs.map((x) => /\sdata-last=""/.test(x)), [false, false, true], 'Backspace is expressed as -remove on the data-last token');
  assert.equal(attr(xs[0], 'aria-label'), 'Remove Platform: TikTok');
  assert.equal(attr(xs[1], 'aria-label'), 'Remove Since release');
  assert.match(html, /class="kit-token kit-token--neutral kit-token--sel kit-token--removable"/);
  // tokens come before the input, the count after it
  assert.ok(html.indexOf('kit-token') < html.indexOf('<input'));
});

test('a token plays its entrance only when the caller passes entering', () => {
  const html = filterField(base({ tokens: [TOKENS[0], { ...TOKENS[1], entering: true }] }));
  assert.equal(openTags(html, /kit-token--in/g).length, 1);
});

// ── markup: the count ───────────────────────────────────────────────────────
test('the count is a polite live region with the rolled number and the noun', async () => {
  await withDoc(async (doc) => {
    const [root] = await mount(doc, filterField(base({ resultCount: 148, resultNoun: 'posts' })));
    const live = doc.getElementById('ff-count');
    assert.ok(live);
    assert.equal(live.getAttribute('aria-live'), 'polite');
    assert.ok(live.querySelector('.kit-roll'), 'drawn with rollMarkup so a screen can rollTo it');
    const spoken = live.querySelector('.kit-roll .kit-vh').textContent + live.querySelector('.kit-filter__noun').textContent;
    assert.equal(spoken.replace(/\s+/g, ' ').trim(), '148 posts');
    assert.equal(live.querySelectorAll('button, input, a, [tabindex]').length, 0, 'a live region holds words only');
    assert.equal(root.querySelectorAll('[aria-live]').length, 1);
  });
});

test('one result reads singular; zero reads "No posts match" with Clear; null draws no count', async () => {
  await withDoc(async (doc) => {
    const [one] = await mount(doc, filterField(base({ resultCount: 1, resultNoun: 'posts' })));
    assert.equal(one.querySelector('.kit-filter__noun').textContent.trim(), 'post');
    assert.equal(one.querySelector('.kit-roll .kit-vh').textContent, '1');
  });
  const none = filterField(base({ resultCount: 0, resultNoun: 'posts' }));
  assert.match(none, /id="ff-count"[^>]*>No posts match</);
  assert.match(none, /data-action="flt-clear"/, 'the Clear button shows with no results');
  assert.match(filterField(base({ resultCount: 0, resultNoun: { one: 'match', other: 'matches' } })), />No matches match</);
  assert.doesNotMatch(filterField(base({ resultCount: null })), /aria-live/);
  assert.doesNotMatch(filterField(base({})), /aria-live/);
});

test('Clear shows with a token or a draft and is the kit button; not on a bare field with results', () => {
  assert.doesNotMatch(filterField(base({ resultCount: 148 })), /flt-clear/);
  for (const extra of [{ tokens: [TOKENS[0]] }, { draft: 'lo' }]) {
    const html = filterField(base({ resultCount: 12, ...extra }));
    const btn = openTags(html, /<button\b[^>]*data-action="flt-clear"[^>]*>/g);
    assert.equal(btn.length, 1);
    assert.match(btn[0], /class="kit-btn\b/);
  }
  // the Clear button sits outside the live region
  const html = filterField(base({ resultCount: 0, tokens: [TOKENS[0]] }));
  const live = html.slice(html.indexOf('id="ff-count"'));
  assert.ok(live.indexOf('</span>') < live.indexOf('flt-clear'));
});

// ── markup: saved views ─────────────────────────────────────────────────────
test('saved views: kit tokens with the apply action; the active one pressed; Save view only with tokens and no active view', () => {
  const views = [{ id: 'v1', name: 'Lanterns on TikTok' }, { id: 'v2', name: 'Since release' }];
  const html = filterField(base({ tokens: [TOKENS[0]], views, activeView: 'v2' }));
  const vt = openTags(html, /<button\b[^>]*data-action="flt-apply-view"[^>]*>/g);
  assert.deepEqual(vt.map((t) => attr(t, 'data-view')), ['v1', 'v2']);
  assert.deepEqual(vt.map((t) => attr(t, 'aria-pressed')), ['false', 'true']);
  assert.doesNotMatch(html, /flt-save-view/, 'an active view needs no Save view');
  const save = filterField(base({ tokens: [TOKENS[0]], views }));
  assert.equal(openTags(save, /<button\b[^>]*data-action="flt-save-view"[^>]*class="kit-btn|<button\b[^>]*class="kit-btn[^"]*"[^>]*data-action="flt-save-view"/g).length, 1);
  assert.doesNotMatch(filterField(base({ views })), /flt-save-view/, 'no tokens: nothing to save');
  const stale = filterField(base({ tokens: [TOKENS[0]], views, activeView: 'gone' }));
  assert.match(stale, /flt-save-view/, 'a stale active view is no view');
  assert.doesNotMatch(stale, /aria-pressed="true"/);
});

// ── escaping, errors, runtime data ──────────────────────────────────────────
test('every caller string is escaped', () => {
  const bad = '<img src=x onerror=alert(1)>"';
  const html = filterField(base({
    tokens: [{ key: bad, label: bad, value: bad }],
    draft: bad,
    suggestions: [{ key: bad, label: bad, hint: bad, value: bad }],
    views: [{ id: bad, name: bad }],
    resultCount: 0,
    resultNoun: bad,
    label: bad,
  }));
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /onerror=alert\(1\)>"/);
});

test('a programming error throws at call time; runtime data never throws', () => {
  assert.throws(() => filterField({ actionPrefix: 'flt' }), /id/);
  assert.throws(() => filterField({ id: 'ff' }), /actionPrefix/);
  assert.throws(() => filterField({ id: 'ff', actionPrefix: 'Bad Prefix' }), /actionPrefix/);
  assert.doesNotThrow(() => filterField(base({
    tokens: [{ key: 'mystery' }, null, { label: '' }], suggestions: [{ key: 'x' }, null], views: [null, { id: 'v' }],
    activeView: 'nope', resultCount: 'many', draft: 42,
  })));
  const html = filterField(base({ tokens: [{ key: 'mystery' }] }));
  assert.match(html, /Remove mystery/, 'a token with no label is named by its key');
  assert.doesNotThrow(() => filterField(base({ tokens: 'nope', suggestions: 'nope', views: 'nope' })));
});

// ── the partial ─────────────────────────────────────────────────────────────
test('the partial: the ring on the field when the input has focus, once; hover and focus forcing classes; no serif; no entrance of its own', () => {
  const css = partial();
  assert.match(css, /\.kit-filter__field:has\(\.kit-filter__input:focus\)[^{]*\{[^}]*outline:\s*var\(--focus-w\)\s+solid\s+var\(--interact\)/);
  assert.match(css, /\.kit-filter__field\.is-focus/);
  assert.match(css, /\.kit-filter__field\.is-hover/);
  assert.match(css, /\.kit-filter__input:focus-visible[^{]*\{[^}]*outline:\s*none/);
  assert.match(css, /\.is-active/);
  assert.doesNotMatch(css, /--font-display/);
  assert.doesNotMatch(css, /@keyframes|animation\s*:(?!\s*none\b)/, 'the list opens with the K5 menu entrance and its fade twins');
  assert.doesNotMatch(css, /--accent\b(?!-)/, 'rings read --interact');
});

// ── the barrel and the kit page ────────────────────────────────────────────
test('the barrel lists the filter field as K4 between K3 and K5, a wide cell', async () => {
  const kit = await import(url('components', 'kit', 'index.js'));
  const i = kit.KIT.findIndex((e) => e.id === 'filter-field');
  assert.ok(i > 0);
  assert.equal(kit.KIT[i].k, 4);
  assert.equal(kit.KIT[i].title, 'Filter field');
  assert.equal(kit.KIT[i - 1].k, 3);
  assert.equal(kit.KIT[i + 1].k, 5);
  assert.ok(kit.KIT[i].cols === 1 || kit.KIT[i].cols === 2);
  assert.equal(typeof kit.filterField, 'function');
  assert.equal(typeof kit.parseFilterText, 'function');
});

// ── the key engine ──────────────────────────────────────────────────────────
async function engineSetup(doc, html) {
  const FL = await import(url('core', 'focus-layers.js'));
  const keys = await import(url('components', 'filter-field-keys.js'));
  FL.__resetFocusLayersForTest();
  keys.__resetFilterFieldKeysForTest();
  keys.initFilterFieldKeys();
  keys.initFilterFieldKeys(); // idempotent
  const clicks = [];
  doc.addEventListener('click', (e) => {
    const t = e.target;
    clicks.push({ action: t.getAttribute('data-action'), key: t.getAttribute('data-key') });
  });
  const [root] = await mount(doc, html);
  const input = doc.getElementById('ff-input');
  input.focus();
  return { FL, keys, root, input, clicks };
}

test('engine: one bubble-phase keydown listener, no capture-phase one of its own', async () => {
  await withDoc(async (doc) => {
    await engineSetup(doc, filterField(base({})));
    const kd = doc._ls.filter((l) => l.type === 'keydown');
    assert.equal(kd.filter((l) => !l.capture).length, 1);
    // the only capture listener is the focus stack's own (it watches the list)
    const src = fs.readFileSync(path.join(SOCIAL, 'components', 'filter-field-keys.js'), 'utf8');
    assert.doesNotMatch(src, /addEventListener\(\s*'keydown'[^)]*true\s*\)/);
    assert.doesNotMatch(src, /capture\s*:\s*true/);
  });
});

test('engine: Backspace in an empty input clicks the last token\'s remove; with text it does nothing', async () => {
  await withDoc(async (doc) => {
    const { input, clicks } = await engineSetup(doc, filterField(base({ tokens: TOKENS })));
    const ev = doc.key('Backspace');
    assert.deepEqual(clicks, [{ action: 'flt-remove', key: 'artist' }]);
    assert.equal(ev.defaultPrevented, true);
    assert.equal(doc.activeElement, input, 'focus stays in the input');
    input.value = 'lo';
    const ev2 = doc.key('Backspace');
    assert.equal(clicks.length, 1);
    assert.equal(ev2.defaultPrevented, false);
  });
  await withDoc(async (doc) => {
    const { clicks } = await engineSetup(doc, filterField(base({})));
    doc.key('Backspace');
    assert.deepEqual(clicks, [], 'no tokens: nothing to remove');
  });
});

test('engine: the arrows move the active option (wrapping), Home and End inside the list, Enter clicks it', async () => {
  await withDoc(async (doc) => {
    const { input, clicks } = await engineSetup(doc, filterField(base({ draft: 'p', suggestions: SUGG })));
    const opt = (i) => doc.getElementById(`ff-opt-${i}`);
    const ad = () => input.getAttribute('aria-activedescendant');
    assert.ok(!ad());
    const h = doc.key('Home');
    assert.equal(h.defaultPrevented, false, 'Home with no active option moves the caret');
    let ev = doc.key('ArrowDown');
    assert.equal(ev.defaultPrevented, true);
    assert.equal(ad(), 'ff-opt-0');
    doc.key('ArrowDown');
    assert.equal(ad(), 'ff-opt-1');
    assert.ok(opt(1).classList.contains('is-active'));
    assert.equal(opt(1).getAttribute('aria-selected'), 'true');
    assert.ok(!opt(0).classList.contains('is-active'));
    assert.equal(opt(0).getAttribute('aria-selected'), 'false');
    doc.key('End'); assert.equal(ad(), 'ff-opt-2');
    doc.key('ArrowDown'); assert.equal(ad(), 'ff-opt-0', 'wraps to the first');
    doc.key('ArrowUp'); assert.equal(ad(), 'ff-opt-2', 'wraps to the last');
    doc.key('Home'); assert.equal(ad(), 'ff-opt-0');
    ev = doc.key('Enter');
    assert.equal(ev.defaultPrevented, true);
    assert.deepEqual(clicks, [{ action: 'flt-add', key: 'platform' }]);
    assert.equal(doc.activeElement, input);
  });
});

test('engine: Enter with no active option is let through; Tab is never trapped; a modifier passes', async () => {
  await withDoc(async (doc) => {
    const { clicks } = await engineSetup(doc, filterField(base({ draft: 'p', suggestions: SUGG })));
    assert.equal(doc.key('Enter').defaultPrevented, false);
    assert.deepEqual(clicks, []);
    assert.equal(doc.key('Tab').defaultPrevented, false);
    assert.equal(doc.key('ArrowDown', { metaKey: true }).defaultPrevented, false);
  });
});

test('engine: an open list is one non-modal layer; Escape closes it first, focus stays, the page does not hear it', async () => {
  await withDoc(async (doc) => {
    const { FL, input, root } = await engineSetup(doc, filterField(base({ draft: 'pl', suggestions: SUGG })));
    let pageHeard = 0;
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape') pageHeard += 1; });
    doc.key('ArrowDown');
    const top = FL.topLayer();
    assert.ok(top, 'the list is on the stack');
    assert.equal(top.root, root, 'the layer is the field (the input is inside it)');
    const ev = doc.key('Escape');
    assert.equal(ev.defaultPrevented, true);
    assert.equal(pageHeard, 0, 'the page under it did not react');
    const list = doc.getElementById('ff-list');
    assert.ok(list.hasAttribute('hidden'), 'the list is closed');
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.ok(!input.getAttribute('aria-activedescendant'));
    assert.equal(doc.activeElement, input, 'focus stayed in the input');
    doc.key('Shift'); // any key re-reads the stack
    assert.equal(FL.topLayer(), null, 'a closed list is no layer');
    doc.key('Escape');
    assert.equal(pageHeard, 1, 'with the list closed, Escape goes on to the page');
    doc.fire('input', { target: input });
    assert.ok(!list.hasAttribute('hidden'), 'the next input opens it again');
    assert.equal(input.getAttribute('aria-expanded'), 'true');
  });
});

test('engine: a static open list on the page is no layer while focus is elsewhere', async () => {
  await withDoc(async (doc) => {
    const { FL } = await engineSetup(doc, filterField(base({ draft: 'pl', suggestions: SUGG })));
    const other = doc.createElement('button');
    doc.body.appendChild(other);
    other.focus();
    doc.key('Shift');
    assert.equal(FL.topLayer(), null);
  });
});

test('engine: syncFilterField makes the input agree with the drawn list', async () => {
  await withDoc(async (doc) => {
    const { keys, input } = await engineSetup(doc, filterField(base({})));
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'ff-list');
    input.setAttribute('aria-activedescendant', 'ff-opt-3');
    assert.equal(keys.syncFilterField(input), true);
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(input.getAttribute('aria-controls'), null);
    assert.equal(input.getAttribute('aria-activedescendant'), null);
    assert.equal(keys.syncFilterField(null), false, 'a missing input is a no-op');
    assert.equal(keys.syncFilterField(doc.body), false, 'a node that is not a filter input is a no-op');
  });
});

test('engine: keys on any other element are left alone', async () => {
  await withDoc(async (doc) => {
    const { clicks } = await engineSetup(doc, filterField(base({ tokens: TOKENS })));
    const other = doc.createElement('input');
    doc.body.appendChild(other);
    other.focus();
    assert.equal(doc.key('Backspace').defaultPrevented, false);
    assert.equal(doc.key('ArrowDown').defaultPrevented, false);
    assert.deepEqual(clicks, []);
  });
});

test('app.js starts the engine once, next to initXtabsKeys()', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.match(src, /import \{ initFilterFieldKeys \} from '\.\/components\/filter-field-keys\.js';/);
  assert.match(src, /initXtabsKeys\(\);[\s\S]{0,400}initFilterFieldKeys\(\);/);
});

// ── the kit page's working specimens ────────────────────────────────────────
test('kit page demo: the typing and suggesting specimens use the demo prefix, and its reducer is honest', async () => {
  const demo = await import(url('screens', 'kit', 'filter-demo.js'));
  const live = mod.SPECIMENS.filter((s) => s.state === 'typing' || s.state === 'suggesting');
  for (const s of live) assert.match(s.html, new RegExp(`data-action="${demo.DEMO_PREFIX}-input"`));
  let m = demo.demoInit();
  assert.equal(m.resultCount, demo.DEMO_TOTAL);
  m = demo.demoStep(m, 'input', { value: 'platform:' });
  assert.ok(m.suggestions.length > 0, 'typing a key suggests its values');
  assert.ok(m.suggestions.every((s) => s.key === 'platform'));
  const pick = m.suggestions[0];
  m = demo.demoStep(m, 'add', { key: pick.key, value: pick.value });
  assert.equal(m.tokens.length, 1);
  assert.equal(m.draft, '');
  assert.deepEqual(m.suggestions, []);
  assert.ok(m.resultCount < demo.DEMO_TOTAL);
  m = demo.demoStep(m, 'remove', { key: pick.key });
  assert.equal(m.tokens.length, 0, 'shorter again');
  assert.equal(m.resultCount, demo.DEMO_TOTAL);
  m = demo.demoStep(m, 'input', { value: 'zzzz' });
  assert.deepEqual(m.suggestions, []);
  assert.equal(m.resultCount, 0, 'a word nothing matches leaves no posts');
  m = demo.demoStep(m, 'clear', {});
  assert.equal(m.draft, '');
  assert.equal(m.resultCount, demo.DEMO_TOTAL);
  assert.doesNotThrow(() => filterField({ id: 'x', actionPrefix: demo.DEMO_PREFIX, ...m }));
});

test('kit page demo: the working specimens tell the truth about the demo data', async () => {
  const demo = await import(url('screens', 'kit', 'filter-demo.js'));
  const typing = mod.SPECIMENS.find((s) => s.state === 'typing').html;
  const lo = demo.demoInit('lo');
  assert.match(typing, new RegExp(`data-roll="${lo.resultCount}"`));
  const sug = mod.SPECIMENS.find((s) => s.state === 'suggesting').html;
  const pl = demo.demoInit('platform:');
  assert.match(sug, new RegExp(`data-roll="${pl.resultCount}"`));
  assert.equal(openTags(sug, /role="option"/g).length, pl.suggestions.length);
  for (const s of pl.suggestions) assert.ok(sug.includes(`>${s.label}<`) && sug.includes(`>${s.hint}<`), s.label);
});

// ── fix round 1 ─────────────────────────────────────────────────────────────

test('R1-1: one ring — the field rings only while the INPUT has focus (not a remove button, not Clear)', () => {
  const css = partial();
  assert.doesNotMatch(css, /\.kit-filter__field:focus-within/);
  assert.match(css, /\.kit-filter__field:has\(\.kit-filter__input:focus\)[^{]*\{[^}]*outline:\s*var\(--focus-w\)\s+solid\s+var\(--interact\)/);
  assert.match(css, /\.kit-filter__field\.is-focus/);
});

test('R1-2: listHeld draws the list without its entrance (a list already open last render)', () => {
  const held = filterField(base({ draft: 'p', suggestions: SUGG, listHeld: true }));
  const fresh = filterField(base({ draft: 'p', suggestions: SUGG }));
  assert.match(held, /class="kit-menu kit-filter__list kit-filter__list--held"/);
  assert.doesNotMatch(fresh, /kit-filter__list--held/);
  assert.doesNotMatch(filterField(base({ listHeld: true })), /role="listbox"/, 'no suggestions: still no list');
  const css = partial();
  const body = (css.match(/\.kit-menu\.kit-filter__list--held\s*\{([^}]*)\}/) || [])[1] || '';
  assert.match(body, /animation:\s*none/);
  assert.match(body, /--sa-rm-anim:\s*none/, 'the fade twins (Fades only, Reduce Motion) read it too');
});

test('R1-3: updateFilterCount keeps the same live region node and writes only when the words change', async () => {
  await withDoc(async (doc) => {
    const { updateFilterCount } = await import(url('components', 'filter-field-keys.js'));
    await mount(doc, filterField(base({ resultCount: 148, resultNoun: 'posts' })));
    const node = doc.getElementById('ff-count');
    const words = () => {
      const r = node.querySelector('.kit-roll .kit-vh');
      const n = node.querySelector('.kit-filter__noun');
      return r ? `${r.textContent}${n ? n.textContent : ''}`.trim() : node.textContent.trim();
    };
    assert.equal(updateFilterCount(node, 64, 'posts'), true);
    assert.equal(doc.getElementById('ff-count'), node); assert.equal(words(), '64 posts');
    assert.equal(updateFilterCount(node, 1, 'posts'), true);
    assert.equal(doc.getElementById('ff-count'), node); assert.equal(words(), '1 post');
    assert.equal(updateFilterCount(node, 0, 'posts'), true);
    assert.equal(doc.getElementById('ff-count'), node); assert.equal(words(), 'No posts match');
    assert.equal(updateFilterCount(node, 12, 'posts'), true);
    assert.equal(words(), '12 posts', 'back from no results to a number');
    doc.writes.length = 0;
    assert.equal(updateFilterCount(node, 12, 'posts'), false);
    assert.deepEqual(doc.writes, [], 'the same words write nothing');
    assert.equal(updateFilterCount(null, 3, 'posts'), false, 'a missing node is a no-op');
    assert.equal(updateFilterCount(doc.body, 3, 'posts'), false, 'a node that is not a filter count is a no-op');
  });
});

test('R1-4a: a key during IME composition is left alone', async () => {
  await withDoc(async (doc) => {
    const { clicks } = await engineSetup(doc, filterField(base({ tokens: TOKENS, draft: '', suggestions: SUGG })));
    assert.equal(doc.key('Backspace', { isComposing: true }).defaultPrevented, false);
    assert.equal(doc.key('ArrowDown', { keyCode: 229 }).defaultPrevented, false);
    assert.deepEqual(clicks, []);
  });
});

test('R1-4b: Shift+Home and Shift+End select text even with an active option', async () => {
  await withDoc(async (doc) => {
    const { input } = await engineSetup(doc, filterField(base({ draft: 'p', suggestions: SUGG })));
    doc.key('ArrowDown'); doc.key('ArrowDown');
    assert.equal(doc.key('Home', { shiftKey: true }).defaultPrevented, false);
    assert.equal(doc.key('End', { shiftKey: true }).defaultPrevented, false);
    assert.equal(input.getAttribute('aria-activedescendant'), 'ff-opt-1');
  });
});

test('R1-4c: after Escape, ArrowDown reopens on the first option; a re-render keeps it closed until then', async () => {
  await withDoc(async (doc) => {
    const { keys, input, root } = await engineSetup(doc, filterField(base({ draft: 'p', suggestions: SUGG })));
    doc.key('ArrowDown');
    doc.key('Escape');
    assert.ok(doc.getElementById('ff-list').hasAttribute('hidden'));
    // a re-render draws a fresh, shown list
    const box = root.querySelector('.kit-filter__box');
    const [fresh] = await mount(doc, filterField(base({ draft: 'pl', suggestions: SUGG })));
    const newList = fresh.querySelector('[role="listbox"]');
    box.replaceChild ? box.replaceChild(newList, doc.getElementById('ff-list')) : (box.removeChild(doc.getElementById('ff-list')), box.appendChild(newList));
    fresh.parentNode.removeChild(fresh);
    keys.syncFilterField(input);
    assert.ok(newList.hasAttribute('hidden'), 'still closed after the re-render');
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    const ev = doc.key('ArrowDown');
    assert.equal(ev.defaultPrevented, true);
    assert.ok(!newList.hasAttribute('hidden'), 'ArrowDown reopens it');
    assert.equal(input.getAttribute('aria-expanded'), 'true');
    assert.equal(input.getAttribute('aria-activedescendant'), 'ff-opt-0');
  });
});

test('R1-4e: the observer disconnects itself once focus has left the filter input', async () => {
  const made = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; this.on = false; made.push(this); }
    observe() { this.on = true; }
    disconnect() { this.on = false; }
  }
  const doc = new KitDocument();
  const restore = install(doc, { MutationObserver: FakeMO });
  try {
    const { input } = await engineSetup(doc, filterField(base({ draft: 'p', suggestions: SUGG })));
    doc.fire('focusin', { target: input });
    assert.equal(made.length, 1);
    assert.ok(made[0].on);
    made[0].cb([]);
    assert.ok(made[0].on, 'still watching while the input has focus');
    doc.body.focus();
    made[0].cb([]);
    assert.equal(made[0].on, false, 'it stopped itself');
  } finally { restore(); }
});

test('R1-3/R1-2: the demo patches the field in place: same root, input and count; the list keeps still while open', async () => {
  const demo = await import(url('screens', 'kit', 'filter-demo.js'));
  await withDoc(async (doc) => {
    demo.resetFilterDemo();
    const [root] = await mount(doc, filterField({ id: 'dm', actionPrefix: demo.DEMO_PREFIX, inline: true, ...demo.demoInit() }));
    const input = doc.getElementById('dm-input');
    const count = doc.getElementById('dm-count');
    input.focus();
    const type = (v) => { input.value = v; demo.demoStepFor(input, 'input', { value: v }); };
    type('p'); type('pl'); type('platform:');
    assert.equal(doc.getElementById('dm'), root, 'the root is never replaced');
    assert.equal(doc.getElementById('dm-input'), input, 'the input is never replaced');
    assert.equal(doc.getElementById('dm-count'), count, 'the live region is never replaced');
    const list = doc.getElementById('dm-list');
    assert.ok(list, 'the list is open');
    assert.ok(list.classList.contains('kit-filter__list--held'), 'opened two renders ago: drawn held');
    assert.equal(input.getAttribute('aria-expanded'), 'true');
    type('platform:t');
    demo.demoStepFor(doc.getElementById('dm-opt-0'), 'add', { key: 'platform', value: 'TikTok' });
    assert.equal(doc.getElementById('dm-count'), count);
    assert.equal(count.querySelector('.kit-roll').getAttribute('data-roll'), '31');
    assert.equal(input.value, '', 'the draft is cleared on the same input');
    assert.equal(doc.getElementById('dm-list'), null);
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(root.querySelectorAll('.kit-filter__field .kit-token').length, 1);
    assert.equal(doc.activeElement, input);
  });
  demo.resetFilterDemo();
});

test('R1-4d: rendering the kit page drops the demo\'s models (coming back shows the fresh specimen)', async () => {
  const demo = await import(url('screens', 'kit', 'filter-demo.js'));
  await import(url('screens', 'kit', 'index.js'));
  const screens = await import(url('core', 'screens.js'));
  await withDoc(async (doc) => {
    demo.resetFilterDemo();
    await mount(doc, filterField({ id: 'dm2', actionPrefix: demo.DEMO_PREFIX, inline: true, ...demo.demoInit() }));
    const input = doc.getElementById('dm2-input');
    input.value = 'lo';
    demo.demoStepFor(input, 'input', { value: 'lo' });
    assert.equal(demo.demoModelCount(), 1);
  });
  screens.getScreen('kit').render(); // no document now: the live row does not start
  assert.equal(demo.demoModelCount(), 0);
});
