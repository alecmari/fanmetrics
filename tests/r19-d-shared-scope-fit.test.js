'use strict';

// tests/r19-d-shared-scope-fit.test.js — 1.9 Plan D shared pieces, SHARED-F4
// ("the scope bar fits from 1024 and its selection slides"), from the live
// look of the top bar (reports/shared-live-look.md).
//
// A · the transparent page title gives way before the scope bar's tabs
//     scroll, and below 1100 the right group folds in the ladder's order
//     while a scope is set. Measured on a static render (the report has the
//     sweep); these tests pin the rules that sweep measured.
// B · a pointer press on a partly hidden tab acts the first time: the box is
//     not scrolled under a held press.
// C · the selection slides: a click with no pointer-down arms the carry, the
//     Custom range Apply arms it, and the pill sits in (and slides into and
//     out of) the dated Custom tab's own column. Nothing with motion off.
// D · a cut toolbar title ends in an ellipsis and carries its whole title as
//     a kit tip.
// E · on Roster exactly one row carries aria-current="page".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom.js');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const read = (rel) => fs.readFileSync(path.join(SOCIAL, rel), 'utf8');
const rule = (css, selector) => {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `rule ${selector}`);
  return css.slice(at, css.indexOf('}', at) + 1);
};
const media = (css, q) => {
  const at = css.indexOf(`@media ${q} {`);
  assert.ok(at >= 0, `@media ${q}`);
  return css.slice(at, css.indexOf('\n}\n', at) + 2);
};

// ── A ───────────────────────────────────────────────────────────────────────

test('A: the page title shrinks first, all the way to nothing, and ends in one ellipsis', () => {
  const css = read('styles/03-sidebar.css');
  const t = rule(css, '#chrome .tb-title');
  assert.match(t, /flex: 0 1000 auto;/, 'it takes the shrink before the scope bar (1)');
  assert.match(t, /min-width: 0;/);
  assert.match(t, /padding: 0;/, 'no padding to hold it open');
  assert.match(t, /display: block;/);
  assert.match(t, /overflow: hidden;/);
  assert.match(t, /white-space: nowrap;/);
  assert.match(t, /text-overflow: ellipsis;/);
  const before = rule(css, '#chrome .tb-title::before');
  assert.match(before, /display: inline-block;/);
  assert.match(before, /width: var\(--space-2\);/, 'its leading space is inline, so it shrinks away');
  assert.doesNotMatch(rule(css, '#chrome .tb-title-leaf'), /text-overflow|overflow: hidden/, 'one ellipsis for the line, not a clipped leaf');
});

test('A: the scope capsule keeps a shrink of 1 where its tabs may scroll', () => {
  const css = read('styles/13-shell-scope.css');
  // The R140 box is the last 1099 block (the pill's own 1099 rule comes first).
  const narrow = css.slice(css.lastIndexOf('@media (max-width: 1099px) {'));
  assert.match(narrow, /#scopecap \{\n    flex: 0 1 auto;\n    min-width: 0;\n  \}/);
  const band = media(css, '(min-width: 1100px) and (max-width: 1199px)');
  assert.match(band, /#scopecap \{\n    flex: 0 1 auto;\n    min-width: 0;\n  \}/);
});

test('A: below 1100 the right group folds in the ladder\'s order while a scope is set (measured rungs)', () => {
  const css = read('styles/02-shell-topbar.css');
  const set = '#chrome:not(:has(#capslot .kit-capsule)):has(#scopecap .scope-bar__clear)';
  const years = '#chrome:not(:has(#capslot .kit-capsule)):has(#scopecap [data-scope-years])';
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const r1099 = media(css, '(max-width: 1099px)');
  assert.match(r1099, new RegExp(`${esc(years)} #searchcap \\{ min-width: 0; width: var\\(--pill-h\\); \\}`));
  const r1071 = media(css, '(max-width: 1071px)');
  assert.match(r1071, new RegExp(`${esc(set)} #searchcap :is\\(\\.srch-ph, \\.kbd\\) \\{ display: none; \\}`));
  const r1064 = media(css, '(max-width: 1064px)');
  assert.match(r1064, new RegExp(`${esc(years)} #journalcap \\{ width: var\\(--pill-h\\); \\}`));
  const r1030 = media(css, '(max-width: 1030px)');
  assert.match(r1030, new RegExp(`${esc(set)} #utilcap \\.tb-textbtn-label \\{ display: none; \\}`));
  // The search folds before Journal at every width (the ladder's order).
  assert.ok(css.indexOf('@media (max-width: 1071px)') < css.indexOf('@media (max-width: 1030px)'));
  assert.ok(css.indexOf('@media (max-width: 1099px) {\n  #chrome') < css.indexOf('@media (max-width: 1064px)'));
  assert.ok(css.indexOf('@media (max-width: 1030px)') < css.indexOf('@media (max-width: 1000px)'), 'authored in descending order');
});

// ── B ───────────────────────────────────────────────────────────────────────

let SB;
test.before(async () => { SB = await import(url('layout', 'scope-bar.js')); });
const S28 = () => ({ startMs: Date.UTC(2026, 9, 20), endMs: Date.UTC(2026, 10, 16), preset: '28d' });

async function boundBar() {
  const doc = new KitDocument();
  await mount(doc, `<div id="scopecap">${SB.renderScopeBar({ scope: S28() })}</div><button id="away" type="button">x</button>`);
  const seen = [];
  const unbind = SB.bindScopeTabReveal(doc, (tab) => seen.push(tab));
  return { doc, seen, unbind };
}

test('B: a tab focused under a held pointer press is not scrolled into view, so the press acts where it is', async () => {
  const { doc, seen } = await boundBar();
  const custom = doc.querySelector('#scopecap [data-value="custom"]');
  const label = custom.querySelector('.kit-seg-label');
  doc.fire('pointerdown', { target: label, button: 0 });
  doc.fire('focusin', { target: custom });
  assert.deepEqual(seen, [], 'the box does not move under the pointer');
  doc.fire('pointerup', { target: label, button: 0 });
  doc.fire('focusin', { target: custom });
  assert.deepEqual(seen, [custom], 'a later keyboard focus still brings the tab into view');
});

test('B: a keyboard focus brings the tab into view; a cancelled press ends the hold', async () => {
  const { doc, seen } = await boundBar();
  const seven = doc.querySelector('#scopecap [data-value="7d"]');
  doc.fire('focusin', { target: seven });
  assert.deepEqual(seen, [seven]);
  doc.fire('pointerdown', { target: seven, button: 0 });
  doc.fire('pointercancel', { target: seven });
  doc.fire('focusin', { target: seven });
  assert.equal(seen.length, 2);
  doc.fire('pointerdown', { target: doc.querySelector('#away'), button: 0 });
  doc.fire('focusin', { target: seven });
  assert.equal(seen.length, 3, 'a press elsewhere does not hold the reveal');
  doc.fire('focusin', { target: doc.querySelector('#away') });
  assert.equal(seen.length, 3, 'only range tabs');
});

test('B: unbind removes every listener; app.js binds the one helper', async () => {
  const { doc, seen, unbind } = await boundBar();
  unbind();
  doc.fire('focusin', { target: doc.querySelector('#scopecap [data-value="7d"]') });
  assert.deepEqual(seen, []);
  const app = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.match(app, /bindScopeTabReveal\(document, _revealScopeTab\);/);
  assert.doesNotMatch(app, /document\.addEventListener\('focusin'[\s\S]{0,200}_revealScopeTab\(t\)/, 'no second, unguarded focus path');
});

// ── C ───────────────────────────────────────────────────────────────────────

const CARRY = path.join(SOCIAL, 'components', 'kit-seg-carry.js');
const loadCarry = () => import(`${pathToFileURL(CARRY).href}?bust=${Math.random()}`);

function makeGroup({ index = 0, rect = null, pillRect = null } = {}) {
  const props = { '--seg-i': String(index), '--seg-n': '5' };
  const pill = { calls: [], animate(frames, opts) { this.calls.push({ frames, opts }); return { cancel() {} }; } };
  if (pillRect) pill.getBoundingClientRect = () => pillRect;
  const group = {
    id: '', isConnected: true, pill,
    style: { getPropertyValue: (n) => (n in props ? ` ${props[n]}` : '') },
    querySelector(sel) {
      if (sel === '.kit-seg-pill') return pill;
      if (sel === '[role="tab"][data-action]') return this.tab;
      throw new Error(`fake: unsupported selector ${sel}`);
    },
    closest(sel) { return sel === '.kit-seg[role="tablist"]' ? group : null; },
  };
  if (rect) group.getBoundingClientRect = () => rect;
  group.tab = {
    disabled: false,
    getAttribute: (n) => (n === 'data-action' ? 'scope-set' : (n === 'aria-selected' ? 'false' : null)),
    closest(sel) {
      if (sel === '.kit-seg[role="tablist"]') return group;
      if (sel === '[role="tab"]') return this;
      return null;
    },
  };
  return group;
}

function makeEnv({ motion = 'standard', reduce = false, translate = 'none' } = {}) {
  const listeners = {};
  const observers = [];
  let groups = [];
  const doc = {
    documentElement: { getAttribute: (n) => (n === 'data-motion' ? motion : null) },
    body: {},
    activeElement: null,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    querySelectorAll(sel) {
      if (sel === 'button.kit-toggle[role="switch"]') return [];
      return groups.filter((g) => g.isConnected);
    },
  };
  class FakeObserver {
    constructor(cb) { this.cb = cb; this.connected = false; observers.push(this); }
    observe() { this.connected = true; }
    disconnect() { this.connected = false; }
  }
  return {
    listeners, observers,
    setGroups(list) { groups = list; },
    fire(type, ev) { for (const fn of listeners[type] || []) fn(ev); },
    flush() { for (const o of observers) if (o.connected) o.cb([]); },
    install() {
      const prev = {
        document: globalThis.document, MutationObserver: globalThis.MutationObserver,
        getComputedStyle: globalThis.getComputedStyle, matchMedia: globalThis.matchMedia,
        setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
      };
      globalThis.document = doc;
      globalThis.MutationObserver = FakeObserver;
      globalThis.getComputedStyle = () => ({
        translate,
        getPropertyValue: (n) => ({ '--dur': ' 0.18s', '--ease-standard': ' ease-out' }[n] || ''),
      });
      globalThis.matchMedia = (q) => ({ matches: reduce && /reduce/.test(q) });
      globalThis.setTimeout = () => ({});
      globalThis.clearTimeout = () => {};
      return () => Object.assign(globalThis, prev);
    },
  };
}

function rebuild(env, old, fresh) {
  old.isConnected = false;
  env.setGroups([fresh]);
  env.flush();
}

test('C: a click with no pointer-down (a screen reader, a synthetic click) arms the carry, and the pill slides', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await loadCarry();
    initKitSegCarry();
    const old = makeGroup({ index: 2 });
    env.setGroups([old]);
    env.fire('click', { button: 0, target: old.tab });
    assert.equal(env.observers.length, 1, 'armed by the click');
    const fresh = makeGroup({ index: 0 });
    rebuild(env, old, fresh);
    assert.deepEqual(fresh.pill.calls[0].frames, [{ translate: '200% 0' }, { translate: '0% 0' }]);
  } finally { restore(); }
});

test('C: the click after a pointer-down does not arm the same press twice', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await loadCarry();
    initKitSegCarry();
    const old = makeGroup({ index: 1 });
    env.setGroups([old]);
    env.fire('pointerdown', { button: 0, target: old.tab });
    env.fire('click', { button: 0, target: old.tab });
    assert.equal(env.observers.length, 1, 'one watch for one press');
  } finally { restore(); }
});

test('C: armSegCarry arms a change that is not a press (Apply), and app.js calls it before Apply changes the scope', async () => {
  const env = makeEnv();
  const restore = env.install();
  try {
    const { armSegCarry } = await loadCarry();
    const old = makeGroup({ index: 1 });
    env.setGroups([old]);
    armSegCarry(old);
    assert.equal(env.observers.length, 1);
    const fresh = makeGroup({ index: 4 });
    rebuild(env, old, fresh);
    assert.equal(fresh.pill.calls.length, 1);
  } finally { restore(); }
  const app = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  const apply = app.slice(app.indexOf("'scope-custom-apply':"), app.indexOf("'freshness-open':"));
  assert.match(apply, /armSegCarry\(document\.querySelector\(`#\$\{SCOPE_BAR_ID\} \.kit-seg\[role="tablist"\]`\)\);\n    state\.globalScope = next;/);
});

test('C: into the dated tab the pill moves and resizes from its old box (translate and scale, the same speed and curve)', async () => {
  const env = makeEnv({ translate: 'none' });
  const restore = env.install();
  try {
    const { initKitSegCarry } = await loadCarry();
    initKitSegCarry();
    const old = makeGroup({ index: 1, rect: { left: 100 }, pillRect: { left: 160, width: 57 } });
    env.setGroups([old]);
    env.fire('pointerdown', { button: 0, target: old.tab });
    const fresh = makeGroup({ index: 4, rect: { left: 90 }, pillRect: { left: 240, width: 111 } });
    rebuild(env, old, fresh);
    const { frames, opts } = fresh.pill.calls[0];
    // old box 60/57 from the control, new 150/111: -90 + (57 - 111) / 2 = -117
    assert.deepEqual(frames, [{ translate: '-117px 0', scale: '0.514 1' }, { translate: '0px 0', scale: '1 1' }]);
    assert.equal(opts.duration, 180);
    assert.equal(opts.easing, 'ease-out');
  } finally { restore(); }
});

test('C: out of the dated tab the offset is added to the new column\'s own translate', async () => {
  const { fitFrames } = await loadCarry();
  assert.deepEqual(fitFrames({ from: { x: 150, w: 111 }, to: { x: 60, w: 57 }, index: 1, fit: false }), [
    { translate: 'calc(100% + 117px) 0', scale: '1.947 1' },
    { translate: '100% 0', scale: '1 1' },
  ]);
});

test('C: equal widths keep the index slide; nothing is armed with motion off', async () => {
  for (const env of [makeEnv({ motion: 'reduced' }), makeEnv({ motion: 'instant' }), makeEnv({ reduce: true })]) {
    const restore = env.install();
    try {
      const { initKitSegCarry, armSegCarry } = await loadCarry();
      initKitSegCarry();
      const old = makeGroup({ index: 1 });
      env.setGroups([old]);
      env.fire('click', { button: 0, target: old.tab });
      armSegCarry(old);
      assert.equal(env.observers.length, 0, 'no slide under Fades only, Instant or Reduce Motion');
    } finally { restore(); }
  }
  const env = makeEnv();
  const restore = env.install();
  try {
    const { initKitSegCarry } = await loadCarry();
    initKitSegCarry();
    const old = makeGroup({ index: 0, rect: { left: 0 }, pillRect: { left: 3, width: 57 } });
    env.setGroups([old]);
    env.fire('pointerdown', { button: 0, target: old.tab });
    const fresh = makeGroup({ index: 3, rect: { left: 0 }, pillRect: { left: 174, width: 57 } });
    rebuild(env, old, fresh);
    assert.deepEqual(fresh.pill.calls[0].frames, [{ translate: '0% 0' }, { translate: '300% 0' }]);
  } finally { restore(); }
});

test('C: the dated tab keeps the pill in its own column (no hidden pill, no second raised look)', () => {
  const css = read('styles/13-shell-scope.css');
  const pill = rule(css, '#scopecap .kit-seg:has([data-scope-dates]) > .kit-seg-pill');
  assert.match(pill, /grid-column: 5;/);
  assert.match(pill, /translate: none;/);
  assert.match(pill, /width: auto;/);
  assert.doesNotMatch(pill, /display: none/);
  assert.doesNotMatch(css, /\.kit-seg-tab\[data-scope-dates\]\[aria-selected="true"\] \{/, 'the pill is the raised look');
});

// ── D ───────────────────────────────────────────────────────────────────────

function titleDoc(text, { scrollWidth, clientWidth }) {
  const attrs = {};
  const el = {
    textContent: text, scrollWidth, clientWidth,
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    setAttribute: (n, v) => { attrs[n] = String(v); },
    removeAttribute: (n) => { delete attrs[n]; },
  };
  return { el, attrs, doc: { querySelector: (s) => (s === '#chrome [data-nav-title]' ? el : null) } };
}

test('D: a cut title carries its whole title as a tip; a whole one carries none', async () => {
  const shell = await import(url('layout', 'shell.js'));
  const cut = titleDoc('Releases›Paper Lanterns', { scrollWidth: 190, clientWidth: 87 });
  assert.equal(shell.syncTitleTip(cut.doc), true);
  assert.equal(cut.attrs['data-tip'], 'Releases›Paper Lanterns');
  cut.el.clientWidth = 200;
  assert.equal(shell.syncTitleTip(cut.doc), false);
  assert.equal('data-tip' in cut.attrs, false, 'the tip goes when the whole title shows');
  const long = titleDoc(`Releases›${'A very long release name '.repeat(3)}`, { scrollWidth: 400, clientWidth: 87 });
  shell.syncTitleTip(long.doc);
  assert.equal('data-tip' in long.attrs, false, 'over the kit\'s 60 characters: no tip (the kit would refuse it)');
  assert.equal(shell.syncTitleTip({ querySelector: () => null }), false);
});

test('D: app.js syncs the tip after a chrome write and after a resize; a cut title takes the pointer only while shown', () => {
  const app = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.match(app, /if \(wantChrome\) \{ try \{ syncTitleTip\(document\); \}/);
  assert.match(app, /_revealScopeTab\(null\); syncTitleTip\(document\);/);
  const css = read('styles/03-sidebar.css');
  assert.match(css, /html\[data-scrolled="1"\] #chrome \.tb-title\[data-tip\] \{ pointer-events: auto; \}/);
  assert.match(rule(css, '#chrome .tb-title'), /pointer-events: none;/, 'at rest it stays inert');
});

// ── E ───────────────────────────────────────────────────────────────────────

test('E: on Roster exactly one row carries aria-current="page": All artists (Roster)', async () => {
  const shell = await import(url('layout', 'shell.js'));
  const html = shell.renderShell({
    workspace: { artists: [{ id: 'a', name: 'Mara Vale' }] }, route: 'roster', activeArtistId: 'a',
    bodyHtml: '<div>body</div>', themeMode: 'light', theme: {}, notice: null,
  });
  const tags = [...html.matchAll(/<[a-z]+\b[^>]*aria-current="page"[^>]*>/g)].map((m) => m[0]);
  assert.equal(tags.length, 1, `one current row, got: ${tags.join(' | ')}`);
  assert.match(tags[0], /data-route="roster"/);
  assert.match(tags[0], /aria-label="All artists \(Roster\)"/);
  assert.equal(shell.sidebarCurrentId('roster', {}), null);
});

test('E: every other screen still has at most one', async () => {
  const shell = await import(url('layout', 'shell.js'));
  for (const route of ['today', 'content', 'connections', 'settings', 'event-calendar']) {
    const html = shell.renderShell({
      workspace: { artists: [{ id: 'a', name: 'Mara Vale' }] }, route, activeArtistId: 'a',
      bodyHtml: '<div>body</div>', themeMode: 'light', theme: {}, notice: null,
    });
    const n = (html.match(/aria-current="page"/g) || []).length;
    assert.ok(n <= 1, `${route}: ${n}`);
  }
});

// ── Ruling follow-on: the freshness pill gives way before a scope tab is hidden ──

const OPEN = 'html:not([data-rail="collapsed"]) #chrome:not(:has(#capslot .kit-capsule))';

test('ruling 1: with the sidebar open and a scope set, the pill draws its mark alone only where a tab would scroll out', () => {
  const css = read('styles/13-shell-scope.css');
  const years = media(css, '(min-width: 1100px) and (max-width: 1177px)');
  assert.ok(years.includes(`${OPEN}:has(#scopecap [data-scope-years]) #freshcap .kit-through__text { display: none; }`));
  const preset = media(css, '(min-width: 1100px) and (max-width: 1143px)');
  assert.ok(preset.includes(`${OPEN}:has(#scopecap .scope-bar__clear):not(:has(#scopecap [data-scope-dates])) #freshcap .kit-through__text { display: none; }`));
  const dates = media(css, '(min-width: 1100px) and (max-width: 1113px)');
  assert.ok(dates.includes(`${OPEN}:has(#scopecap [data-scope-dates]) #freshcap .kit-through__text { display: none; }`));
  // R130 stands: without a job the pill itself never steps out.
  assert.doesNotMatch(css.replace(/#chrome:has\(#capslot \.kit-capsule\)[^{]*#freshcap \{ display: none; \}/g, ''), /#freshcap \{ display: none; \}/);
});

test('ruling 2: a pill dated in an earlier year carries its hook and draws its mark alone where it would not fit', async () => {
  const fp = await import(url('layout', 'freshness-pill.js'));
  const old = fp.renderFreshnessPill(fp.freshnessPillModel({ datasetDate: '2025-12-31', today: '2026-11-16', staleItems: [] }));
  assert.match(old, /<button id="freshpill"[^>]* data-pill-years[ >]/);
  const now = fp.renderFreshnessPill(fp.freshnessPillModel({ datasetDate: '2026-05-31', today: '2026-11-16', staleItems: [] }));
  assert.doesNotMatch(now, /data-pill-years/, 'a date in the current year has no hook');
  const css = read('styles/13-shell-scope.css');
  assert.ok(media(css, '(max-width: 1262px)').includes('html:not([data-rail="collapsed"]) #freshcap:has([data-pill-years]) .kit-through__text { display: none; }'));
  assert.ok(media(css, '(max-width: 1099px)').includes('html[data-rail="collapsed"] #freshcap:has([data-pill-years]) .kit-through__text { display: none; }'));
});

test('ruling: the mark-only pill keeps its whole words in its name and its tip, and its mark stays drawn', async () => {
  const fp = await import(url('layout', 'freshness-pill.js'));
  for (const d of ['2025-12-31', '2026-11-15']) {
    const html = fp.renderFreshnessPill(fp.freshnessPillModel({ datasetDate: d, today: '2026-11-16', staleItems: [] }));
    const day = d === '2025-12-31' ? 'Dec 31, 2025' : 'Nov 15';
    assert.match(html, new RegExp(`aria-label="Data through ${day}, (\\d+ days|1 day) old, (Late|Current|Due)"`), 'the name has the date, the age and the state');
    assert.match(html, new RegExp(`data-tip="Data through ${day} · (\\d+ days|1 day) old"`), 'the tip has the date and the age');
    assert.match(html, /data-pop="fresh:pill"/, 'the popover is unchanged');
    // Only the words go: the meter sits outside .kit-through__text.
    const text = html.indexOf('<span class="kit-through__text">');
    assert.ok(html.indexOf('kit-age__meter') > 0 && html.indexOf('kit-age__meter') < text);
  }
});
