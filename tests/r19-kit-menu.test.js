'use strict';

// tests/r19-kit-menu.test.js — K5, the menu and the combobox (1.9 Plan B,
// Task 11; A11Y-02; ruling R69).
//
// menu() is an ACTION menu (role="menu", <button role="menuitem">): label,
// optional icon, key caps, danger, disabled, dividers. combobox() is a
// CHOICE: a labelled trigger (role="combobox") over a listbox, drawn with
// the dropdown engine's hooks so the one engine (components/dropdown.js)
// opens, moves, picks and closes it. The data-dd-look="kit" hook (R69) keeps
// the engine's glass and spring off the kit list. Behaviour is tested here
// with a small event-capable DOM (tests/helpers/kit-dom.js): the arrow keys
// of a mounted menu (components/xtabs-keys.js), the open list as a layer on
// the focus stack (core/focus-layers.js, addendum A2), and the R69 close.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const KIT = path.join(SOCIAL, 'components', 'kit');
const STYLES = path.join(SOCIAL, 'styles');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const css = () => strip(fs.readFileSync(path.join(STYLES, '13-kit-menu.css'), 'utf8'));
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let mod; let menu; let combobox;

test.before(async () => {
  mod = await import(url('components', 'kit', 'menu.js'));
  ({ menu, combobox } = mod);
});

// ── the three standard kit tests ────────────────────────────────────────────
test('menu: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('menu: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-menu.css'), []));
test('menu: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/menu.js'), []));

// ── states ─────────────────────────────────────────────────────────────────
test('the states: the menu six and the combobox nine, plain names, one list (open shows both)', () => {
  // label-hidden: 1.9 Plan D Task 15.
  assert.deepEqual([...mod.STATES], ['open', 'item-focus', 'row-pressed', 'with-keys', 'disabled-item', 'danger-item',
    'closed', 'closed-hover', 'closed-pressed', 'closed-focus', 'active-option', 'searchable', 'no-match', 'off', 'label-hidden']);
  assert.ok(Object.isFrozen(mod.STATES) && Object.isFrozen(mod.SPECIMENS));
  const html = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  for (const s of mod.SPECIMENS) assert.ok(s.label && s.html, `${s.state} has a label and html`);
  assert.match(html.open, /role="menu"/); assert.match(html.open, /role="listbox"/);
  assert.match(html['item-focus'], /kit-menu__item is-focus/);
  assert.match(html['with-keys'], /<kbd class="kit-key">/);
  assert.match(html['disabled-item'], /aria-disabled="true"/);
  assert.match(html['danger-item'], /kit-menu__item--danger/);
  assert.match(html['closed-hover'], /kit-combo__btn is-hover/);
  assert.match(html['closed-focus'], /kit-combo__btn is-focus/);
  assert.match(html['active-option'], /sa-dd-focused/);
  assert.match(html.searchable, /class="sa-dd-search kit-combo__search"/);
  assert.match(html.searchable, /<div class="sa-dd-empty kit-combo__empty" hidden>No matches<\/div>/);
  assert.match(html['row-pressed'], /kit-menu__item is-pressed/);
  assert.match(html['closed-pressed'], /kit-combo__btn is-pressed/);
  assert.match(html['no-match'], /class="sa-dd-search kit-combo__search"[^>]* value="Zed">/);
  assert.match(html['no-match'], /<div class="sa-dd-empty kit-combo__empty">No matches<\/div>/);
  assert.equal((html['no-match'].match(/sa-dd-item-hidden/g) || []).length, 4, 'every row is filtered out');
  assert.match(html.off, /<button[^>]*class="sa-dd-btn kit-combo__btn"[^>]* disabled/);
  // Every popup on the page is drawn in flow (A1).
  for (const s of mod.SPECIMENS) {
    for (const m of s.html.matchAll(/<div class="([^"]*)"[^>]*role="menu"/g)) {
      assert.ok(/kit-menu--inline/.test(m[1]), `${s.state}: a menu on the kit page is inline`);
    }
    if (/sa-dd-open/.test(s.html)) {
      assert.match(s.html, /class="sa-dd-menu kit-menu kit-combo__list[^"]*kit-menu--inline"/, `${s.state}: an open list is inline`);
    }
  }
});

// ── menu() ─────────────────────────────────────────────────────────────────
const ITEMS = [
  { label: 'Copy link', action: 'kit-copy', keys: ['⌘', 'L'], icon: '<svg class="i"></svg>' },
  { label: 'Rename', action: 'kit-rename', dataAttrs: { 'view-id': 'v1' } },
  { label: 'Export', disabled: true, action: 'kit-export' },
  { divider: true },
  { label: 'Delete view', action: 'kit-delete', danger: true },
];

test('menu(): role="menu" holding real <button role="menuitem"> rows, one tab stop', () => {
  const html = menu({ id: 'm1', ariaLabel: 'View actions', items: ITEMS });
  assert.match(html, /^<div class="kit-menu kit-menu--from-top-start" id="m1" role="menu" aria-label="View actions">/);
  const rows = html.match(/<button type="button" class="kit-menu__item[^"]*" role="menuitem"[^>]*>/g);
  assert.equal(rows.length, 4);
  assert.equal(rows.filter((r) => /tabindex="0"/.test(r)).length, 1, 'one row is the tab stop');
  assert.match(rows[0], /tabindex="0"/);
  assert.match(html, /<div class="kit-menu__divider" role="separator"><\/div>/);
  assert.match(rows[1], /data-action="kit-rename" data-view-id="v1"/);
});

test('menu(): an icon leads, keys are one <kbd class="kit-key"> each and name the shortcut', () => {
  const html = menu({ id: 'm1', ariaLabel: 'View actions', items: ITEMS });
  assert.match(html, /<span class="kit-menu__icon" aria-hidden="true"><svg class="i"><\/svg><\/span><span class="kit-menu__label">Copy link<\/span>/);
  assert.match(html, /<span class="kit-menu__keys" aria-hidden="true"><kbd class="kit-key">⌘<\/kbd><kbd class="kit-key">L<\/kbd><\/span>/);
  assert.match(html, /aria-keyshortcuts="Meta\+L"/);
});

test('menu(): a disabled row is faded, aria-disabled, has no data-action and is no tab stop', () => {
  const html = menu({ id: 'm1', items: ITEMS, ariaLabel: 'x' });
  const row = html.match(/<button[^>]*>(?:(?!<\/button>).)*Export/)[0];
  assert.match(row, /aria-disabled="true"/);
  assert.match(row, /tabindex="-1"/);
  assert.ok(!/data-action/.test(row));
  assert.ok(!/ disabled[ >]/.test(row), 'not natively disabled: it stays readable');
});

test('menu(): a danger row has the danger class, its own word, and is never the only signal by colour', () => {
  const html = menu({ id: 'm1', items: ITEMS, ariaLabel: 'x' });
  assert.match(html, /class="kit-menu__item kit-menu__item--danger"[^>]*data-action="kit-delete"[^>]*>(?:<span class="kit-menu__icon"[^>]*>.*?<\/span>)?<span class="kit-menu__label">Delete view<\/span>/);
});

test('menu(): escapes ids, labels, actions and data values; refuses bad data names and long rows of nothing', () => {
  const html = menu({ id: 'x"y', ariaLabel: '<b>', items: [{ label: '<script>', action: 'a"b', dataAttrs: { k: '"v' } }] });
  assert.ok(!html.includes('<script>') && !html.includes('<b>'));
  assert.match(html, /id="x&quot;y"/);
  assert.match(html, /data-action="a&quot;b" data-k="&quot;v"/);
  assert.throws(() => menu({ items: [{ label: 'a', dataAttrs: { Bad: 1 } }] }), /data attribute/);
  assert.throws(() => menu({ items: [{ label: '' }] }), /label/);
  assert.throws(() => menu({ items: [{ label: 'a', keys: ['⌘ K'] }] }), /key/);
});

test('menu(): the origin corner is a modifier class; inline is the kit page frame', () => {
  assert.match(menu({ items: [{ label: 'a' }], from: 'bottom-end' }), /class="kit-menu kit-menu--from-bottom-end"/);
  assert.match(menu({ items: [{ label: 'a' }], inline: true }), /class="kit-menu kit-menu--from-top-start kit-menu--inline"/);
  assert.throws(() => menu({ items: [{ label: 'a' }], from: 'left' }), /from/);
});

// ── combobox() ─────────────────────────────────────────────────────────────
const OPTS = [
  { value: 'week', label: 'Weekly change' },
  { value: 'total', label: 'Running total' },
  { value: 'track', label: 'Per track' },
];

test('combobox(): a real visible <label> for the trigger, which is the combobox over a listbox', () => {
  const html = combobox({ id: 'kc', label: 'Show', action: 'set-show', options: OPTS, current: 'total' });
  assert.match(html, /<label class="kit-combo__label" id="kc-label" for="kc">Show<\/label>/);
  const btn = html.match(/<button class="sa-dd-btn kit-combo__btn"[^>]*>/)[0];
  for (const a of ['role="combobox"', 'aria-haspopup="listbox"', 'aria-expanded="false"', 'aria-controls="kc-list"', 'aria-activedescendant=""', 'id="kc"']) {
    assert.ok(btn.includes(a), `trigger has ${a}`);
  }
  assert.match(html, /<div class="sa-dd-menu kit-menu kit-combo__list" id="kc-list" role="listbox" aria-labelledby="kc-label">/);
  const opts = html.match(/<button class="sa-dd-item[^"]*"[^>]*role="option"[^>]*>/g);
  assert.equal(opts.length, 3);
  assert.equal(opts.filter((o) => /aria-selected="true"/.test(o)).length, 1);
  assert.match(opts[1], /id="kc-list-o1"/);
});

test('combobox(): the chosen option has aria-selected AND a check glyph at the row end', () => {
  const html = combobox({ id: 'kc', label: 'Show', action: 'a', options: OPTS, current: 'total' });
  assert.match(html, /aria-selected="true"[^>]*><span class="kit-menu__label">Running total<\/span><svg class="kit-combo__check"/);
});

test('combobox(): it carries exactly the engine hooks, plus data-dd-look="kit" (R69)', () => {
  const html = combobox({ id: 'kc', label: 'Show', action: 'set-show', options: OPTS, current: 'week' });
  assert.match(html, /<div class="sa-dd-wrap kit-combo__wrap" data-dd-action="set-show" data-dd-look="kit">/);
  assert.match(html, /<select class="sa-select-hidden" data-action="set-show" aria-hidden="true" tabindex="-1">/);
  assert.match(html, /<option value="week" selected>Weekly change<\/option>/);
  assert.match(html, /<span class="sa-dd-label kit-combo__value">Weekly change<\/span>/);
  assert.match(html, /data-value="total" data-idx="1" tabindex="-1"/);
});

test('combobox(): off drops the action and disables the trigger and the carrier', () => {
  const html = combobox({ id: 'kc', label: 'Show', action: 'set-show', options: OPTS, current: 'week', disabled: true });
  assert.ok(!/data-action=|data-dd-action=/.test(html), 'no action while off');
  assert.match(html, /class="sa-dd-wrap kit-combo__wrap sa-dd-disabled"/);
  assert.match(html, /<select class="sa-select-hidden"[^>]* disabled>/);
  assert.match(html, /<button class="sa-dd-btn kit-combo__btn"[^>]* disabled>/);
});

test('combobox(): searchable puts a search box at the top of the list and a no-matches line', () => {
  const html = combobox({ id: 'kc', label: 'Show', action: 'a', options: OPTS, searchable: true });
  assert.match(html, /<div class="sa-dd-menu kit-menu kit-combo__list sa-dd-searchable"/);
  assert.match(html, /<input class="sa-dd-search kit-combo__search" type="text" autocomplete="off" placeholder="Search…" aria-label="Search Show" aria-controls="kc-list" aria-activedescendant="">/);
  assert.match(html, /<div class="sa-dd-empty kit-combo__empty" hidden>No matches<\/div>/);
});

test('combobox(): escapes everything it writes and throws without an id or a label', () => {
  const html = combobox({ id: 'k"c', label: '<i>', action: 'a"', options: [{ value: 'v"', label: '<b>' }], current: 'v"' });
  assert.ok(!/<i>|<b>/.test(html));
  assert.match(html, /data-value="v&quot;"/);
  assert.throws(() => combobox({ label: 'x', options: OPTS }), /id/);
  assert.throws(() => combobox({ id: 'x', options: OPTS }), /label/);
});

// ── the look and the motion (CSS) ──────────────────────────────────────────
function block(src, selector) {
  const re = new RegExp('(^|\\}|\\n)\\s*' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}');
  const m = src.match(re);
  return m ? m[2] : null;
}

test('a menu and a list open from the anchor: scale(.98) to 1 with a fade, over --dur-fast on --ease-enter', () => {
  const c = css();
  assert.match(c, /@keyframes kit-menu-in\s*\{\s*from\s*\{\s*opacity:\s*0;\s*transform:\s*scale\(\.98\);\s*\}\s*to\s*\{\s*opacity:\s*1;\s*transform:\s*none;\s*\}\s*\}/);
  assert.match(block(c, '.kit-menu'), /animation:\s*kit-menu-in var\(--dur-fast\) var\(--ease-enter\) both/);
  assert.match(c, /@keyframes kit-menu-out\s*\{\s*from\s*\{\s*opacity:\s*1;\s*\}\s*to\s*\{\s*opacity:\s*0;\s*\}\s*\}/);
  assert.match(c, /\.kit-menu\.is-closing\s*\{[^}]*animation:\s*kit-menu-out var\(--dur-fast\) var\(--ease-exit\) both/);
  for (const corner of ['top-start', 'top-end', 'bottom-start', 'bottom-end']) {
    assert.ok(c.includes(`.kit-menu--from-${corner}`), `origin corner ${corner}`);
  }
  // The engine's side and alignment attributes pick the corner of a portaled list.
  assert.match(c, /\[data-dd-side="above"\]/);
  assert.match(c, /\[data-dd-align="end"\]/);
  assert.ok(!/spring/.test(c), 'no spring in this partial');
});

test('the lists are the opaque overlay plane; the highlighted row is the accent tint with --accent-tint-ink (R59)', () => {
  const c = css();
  const base = block(c, '.kit-menu');
  assert.match(base, /background:\s*var\(--sf-overlay\)/);
  assert.match(base, /box-shadow:\s*var\(--elev-3\),\s*inset 0 0 0 1px var\(--rule-faint\)/);
  assert.match(base, /border-radius:\s*var\(--r-lg\)/);
  assert.match(c, /\.sa-dd-focused[^{]*\{[^}]*background:\s*var\(--accent-tint\);[^}]*color:\s*var\(--accent-tint-ink\)/);
  assert.ok(!/--accent-text/.test(c), 'never --accent-text on the tint');
  assert.match(c, /--danger[^{]*\{[^}]*color:\s*var\(--bad-ink\)/);
});

test('a key cap is styled once, in the tooltip partial; the menu partial does not restyle it', () => {
  assert.ok(!/\.kit-key\b/.test(css()));
});

test('a portaled kit list (R69) is styled by its own classes, not by .kit-combo descendants', () => {
  const c = css();
  assert.match(c, /\.kit-combo__list\.is-portaled\s*\{/);
  assert.ok(!/\.kit-combo[ \w.-]*\s+\.kit-combo__list/.test(c), 'no .kit-combo … .kit-combo__list descendant rule');
});

test('Reduced and Reduce Motion: the kit menu and list fade in over --dur-fast with no scale', () => {
  const shell = strip(fs.readFileSync(path.join(STYLES, '25-shell-motion.css'), 'utf8'));
  assert.ok(/html\[data-motion="reduced"\] :is\([^)]*\.kit-menu[,\s)]/.test(shell), 'Reduced twin names .kit-menu');
  const rm = shell.slice(shell.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(/:root :is\([^)]*\.kit-menu[,\s)]/.test(rm), 'Reduce Motion twin names .kit-menu');
  assert.match(shell, /\.kit-menu\.is-closing[^{]*\{\s*--sa-rm-anim:\s*sa-rm-out;/);
});

// ── behaviour: the arrow keys of a mounted menu ───────────────────────────
async function withDoc(fn, extra) {
  const doc = new KitDocument();
  doc.documentElement.dataset.motion = 'instant';
  const restore = install(doc, extra);
  try { return await fn(doc); } finally { restore(); }
}

test('a mounted .kit-menu[role="menu"]: Down, Up, Home and End move and wrap, skipping disabled rows and dividers', async () => {
  await withDoc(async (doc) => {
    const xk = await import(url('components', 'xtabs-keys.js') + '?menu=' + Math.random());
    assert.ok(/\[role="menu"\]\.kit-menu/.test(xk.MENU_SELECTOR));
    xk.initXtabsKeys();
    const [root] = await mount(doc, menu({ id: 'mk', ariaLabel: 'x', items: ITEMS }));
    const rows = root.querySelectorAll('[role="menuitem"]');
    const name = () => doc.activeElement.textContent;
    rows[0].focus();
    doc.key('ArrowDown'); assert.equal(name(), 'Rename');
    doc.key('ArrowDown'); assert.equal(name(), 'Delete view', 'skips the disabled row and the divider');
    doc.key('ArrowDown'); assert.equal(name(), 'Copy link⌘L', 'wraps to the first');
    doc.key('ArrowUp'); assert.equal(name(), 'Delete view', 'wraps to the last');
    doc.key('Home'); assert.match(name(), /^Copy link/);
    doc.key('End'); assert.equal(name(), 'Delete view');
    const stops = rows.filter((r) => r.getAttribute('tabindex') === '0');
    assert.deepEqual(stops, [doc.activeElement], 'one tab stop, where focus is');
    const ev = doc.key('ArrowDown', { metaKey: true });
    assert.equal(ev.defaultPrevented, false, 'a modifier passes through');
  });
});

// ── behaviour: the engine (selectWidget and the kit combobox) ───────────────
async function engine() {
  const dd = await import(url('components', 'dropdown.js'));
  const FL = await import(url('core', 'focus-layers.js'));
  return { dd, FL };
}

async function setup(doc, html) {
  const { dd, FL } = await engine();
  dd._resetEngineForTesting();
  FL.__resetFocusLayersForTest();
  dd.bindDropdownEngine();
  const page = doc.createElement('div');
  doc.body.appendChild(page);
  const [node] = await mount(doc, html, page);
  const wrap = node.classList.contains('sa-dd-wrap') ? node : node.querySelector('.sa-dd-wrap');
  const btn = wrap.querySelector('.sa-dd-btn');
  return { dd, FL, page, wrap, btn, list: () => doc.getElementById(btn.getAttribute('aria-controls')) };
}

test('A2: a list open inside a modal layer is the top layer; one Escape closes the list only, the second closes the modal', async () => {
  await withDoc(async (doc) => {
    const { selectWidget } = await import(url('components', 'dropdown.js'));
    const { FL, page, wrap, btn } = await setup(doc, selectWidget('kit-a2', OPTS, 'total', { ariaLabel: 'Show' }));
    const opener = doc.createElement('button'); doc.body.appendChild(opener);
    let closedA = 0;
    const A = FL.pushLayer({ root: page, opener, onClose: () => { closedA += 1; }, modal: true });
    btn.focus();
    doc.key('Enter');
    assert.ok(wrap.classList.contains('sa-dd-open'), 'the list opened');
    assert.notEqual(FL.topLayer().id, A, 'the open list is a layer above A');
    doc.key('Escape');
    assert.ok(!wrap.classList.contains('sa-dd-open'), 'the list closed');
    assert.ok(FL.hasLayer(A), 'A is still on the stack');
    assert.equal(closedA, 0);
    assert.equal(doc.activeElement, btn, 'focus is back on the trigger');
    assert.equal(FL.topLayer().id, A);
    doc.key('Escape');
    assert.equal(closedA, 1, 'the second Escape closes A');
    assert.equal(FL.hasLayer(A), false);
    assert.equal(doc.activeElement, opener);
  });
});

test('A2: every close path of the engine leaves no layer for the list (no leak)', async () => {
  await withDoc(async (doc) => {
    const { selectWidget } = await import(url('components', 'dropdown.js'));
    const html = selectWidget('kit-leak', OPTS, 'week', { ariaLabel: 'Show' })
      + selectWidget('kit-leak-2', OPTS, 'week', { ariaLabel: 'Other' });
    const { FL, page, wrap, btn } = await setup(doc, `<div>${html}</div>`);
    const wraps = page.querySelectorAll('.sa-dd-wrap');
    const btn2 = wraps[1].querySelector('.sa-dd-btn');
    const open = () => { btn.focus(); doc.key('Enter'); assert.ok(FL.topLayer(), 'a layer while open'); };
    const paths = {
      pick: () => { const item = doc.getElementById(btn.getAttribute('aria-controls')).querySelectorAll('.sa-dd-item')[2]; doc.fire('click', { target: item }); },
      'outside click': () => { doc.fire('click', { target: doc.body }); },
      Tab: () => { doc.key('Tab'); },
      Escape: () => { doc.key('Escape'); },
      'another list opening': () => { doc.fire('click', { target: btn2 }); doc.key('Escape'); },
      're-render (close-all)': () => { doc.fire('sa:dd:close-all', { target: doc.body }); },
      're-render (removed, stale guard)': () => { wrap.remove(); doc.fire('click', { target: doc.body }); page.insertBefore(wrap, page.firstChild); },
    };
    for (const [name, close] of Object.entries(paths)) {
      open();
      close();
      assert.equal(FL.topLayer(), null, `${name}: no layer left for the list`);
      assert.ok(!wrap.classList.contains('sa-dd-open'), `${name}: closed`);
    }
  });
});

test('aria-activedescendant follows Down, Up, Home and End, and is emptied on close', async () => {
  await withDoc(async (doc) => {
    const { selectWidget } = await import(url('components', 'dropdown.js'));
    const { btn } = await setup(doc, selectWidget('kit-ad', OPTS, 'week', { ariaLabel: 'Show' }));
    btn.focus();
    assert.equal(btn.getAttribute('aria-activedescendant'), '');
    doc.key('Enter');
    const id = () => btn.getAttribute('aria-activedescendant');
    assert.equal(id(), 'sa-ddlist-kit-ad-o0');
    doc.key('ArrowDown'); assert.equal(id(), 'sa-ddlist-kit-ad-o1');
    doc.key('End'); assert.equal(id(), 'sa-ddlist-kit-ad-o2');
    doc.key('Home'); assert.equal(id(), 'sa-ddlist-kit-ad-o0');
    doc.key('Escape');
    assert.equal(btn.getAttribute('aria-activedescendant'), '', 'present and empty when closed');
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
  });
});

test('searchable: the search box has focus, so it carries aria-controls and the active descendant', async () => {
  await withDoc(async (doc) => {
    const { selectWidget } = await import(url('components', 'dropdown.js'));
    const { btn, list } = await setup(doc, selectWidget('kit-se', OPTS, 'week', { ariaLabel: 'Show', searchable: true }));
    btn.focus();
    doc.key('Enter');
    const search = list().querySelector('.sa-dd-search');
    assert.equal(doc.activeElement, search);
    assert.equal(search.getAttribute('aria-controls'), list().id);
    assert.equal(search.getAttribute('aria-activedescendant'), `${list().id}-o0`);
    doc.key('ArrowDown');
    assert.equal(search.getAttribute('aria-activedescendant'), `${list().id}-o1`);
    search.value = 'zzz';
    doc.fire('input', { target: search });
    assert.equal(search.getAttribute('aria-activedescendant'), '', 'no match, no active option');
    doc.key('Escape');
    assert.equal(search.getAttribute('aria-activedescendant'), '');
    assert.equal(doc.activeElement, btn);
  });
});

test('a kit combobox works through the one engine: opens, moves, picks, closes on Esc with focus on the trigger', async () => {
  await withDoc(async (doc) => {
    const changes = [];
    const { wrap, btn, list } = await setup(doc, combobox({ id: 'kce', label: 'Show', action: 'set-show', options: OPTS, current: 'week' }));
    wrap.querySelector('select').addEventListener('change', (e) => changes.push(e.target.value));
    btn.focus();
    doc.key('ArrowDown');
    assert.equal(btn.getAttribute('aria-expanded'), 'true');
    assert.equal(list().parentNode, doc.body, 'portaled while open');
    doc.key('ArrowDown');
    assert.equal(btn.getAttribute('aria-activedescendant'), 'kce-list-o1');
    doc.key('Enter');
    assert.deepEqual(changes, ['total']);
    assert.equal(wrap.querySelector('.kit-combo__value').textContent, 'Running total');
    assert.equal(list().parentNode, wrap, 'back in its wrap (no animation: a cut)');
    doc.key('Enter');
    doc.key('Escape');
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
    assert.equal(doc.activeElement, btn);
  });
});

// ── R69: the kit look hook ─────────────────────────────────────────────────
test('R69: only a wrap with data-dd-look="kit" takes the kit branches; a plain widget is glassed and materialized as before', async () => {
  await withDoc(async (doc) => {
    const { selectWidget } = await import(url('components', 'dropdown.js'));
    // Plain widget.
    const s = await setup(doc, selectWidget('kit-plain', OPTS, 'week', { ariaLabel: 'Show' }));
    s.btn.focus(); doc.key('Enter');
    const l = s.list();
    assert.ok(l.hasAttribute('data-mat'), 'plain: materialize drove the open');
    assert.ok(!l.hasAttribute('data-dd-side'), 'plain: no kit side attribute');
    doc.key('Escape');
    assert.ok(!l.classList.contains('is-closing'), 'plain: no kit close class');
  });
  // Kit widget, in a fresh document (one bound engine per document).
  await withDoc(async (doc) => {
    const s = await setup(doc, combobox({ id: 'kc-r69', label: 'Show', action: 'a', options: OPTS, current: 'week' }));
    s.btn.focus(); doc.key('Enter');
    const l = s.list();
    assert.ok(!l.hasAttribute('data-mat'), 'kit: no materialize');
    assert.ok(!l.hasAttribute('data-dd-glass') && !l.classList.contains('lg') && !l.classList.contains('pop'), 'kit: no glass skin');
    assert.equal(l.getAttribute('data-dd-side'), 'below');
    assert.equal(l.getAttribute('data-dd-align'), 'start');
    doc.key('Escape');
    assert.equal(l.parentNode, s.wrap, 'no animation readable: cut at once');
  });
});

test('R69: a kit list closes on animationend, or on the one-speed fallback; never stays on <body>; reopens while closing', async () => {
  const styles = new Map();
  // Pessimistic on purpose: a node that still carries .is-reopened reads no
  // animation (as the round-1 CSS did), so the engine's class state alone
  // must make the next close fade (fix round 2; the CSS half is tested below).
  const getComputedStyle = (el) => ({
    animationName: el.classList.contains('is-reopened') ? 'none' : (el.classList.contains('is-closing') ? 'kit-menu-out' : 'kit-menu-in'),
    animationDuration: '0.12s',
    getPropertyValue: (p) => (p === '--dur' ? '0.18s' : (styles.get(p) || '')),
  });
  await withDoc(async (doc) => {
    const s = await setup(doc, combobox({ id: 'kc-close', label: 'Show', action: 'a', options: OPTS, current: 'week' }));
    const open = () => { s.btn.focus(); doc.key('Enter'); };
    // 1. animationend returns it; an entrance's end queued before a fast
    //    close does not cut the fade (B2).
    open();
    const l = s.list();
    doc.key('Escape');
    assert.equal(l.parentNode, doc.body, 'still fading on <body>');
    assert.ok(l.classList.contains('is-closing'));
    doc.fire('animationend', { target: l, animationName: 'kit-menu-in' });
    assert.equal(l.parentNode, doc.body, 'the entrance end does not cut the fade');
    assert.ok(l.classList.contains('is-closing'));
    doc.fire('animationend', { target: l, animationName: 'kit-menu-out' });
    assert.equal(l.parentNode, s.wrap, 'back in its wrap on animationend');
    assert.ok(!l.classList.contains('is-closing'));
    // 2. No animationend: the fallback (one speed, --dur) returns it.
    open();
    doc.key('Escape');
    assert.equal(l.parentNode, doc.body);
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(l.parentNode, s.wrap, 'the fallback returned it');
    // 3. Reopen while closing.
    open();
    doc.key('Escape');
    assert.ok(l.classList.contains('is-closing'));
    s.btn.focus(); doc.key('Enter');
    assert.ok(!l.classList.contains('is-closing'), 'turned around');
    assert.ok(l.classList.contains('is-reopened'), 'caught mid-fade: no second entrance, so no blink (B1)');
    assert.equal(l.parentNode, doc.body);
    assert.equal(s.btn.getAttribute('aria-expanded'), 'true');
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(l.parentNode, doc.body, 'the stale fallback does not tear down a reopened list');
    doc.key('Escape');
    assert.ok(!l.classList.contains('is-reopened'), 'the close drops the no-entrance modifier');
    assert.ok(l.classList.contains('is-closing'), 'and starts the fade');
    assert.equal(l.parentNode, doc.body, 'a list reopened mid-fade still fades on its next close (not cut)');
    doc.fire('animationend', { target: l, animationName: 'kit-menu-out' });
    assert.equal(l.parentNode, s.wrap);
    assert.ok(!l.classList.contains('is-reopened'), 'parked: the modifier is gone');
    open();
    assert.ok(!l.classList.contains('is-reopened'), 'a fresh open has its entrance');
    doc.key('Escape');
    doc.fire('animationend', { target: l, animationName: 'kit-menu-out' });
  }, { getComputedStyle });
});

test('B1: a reopened list takes no entrance animation, in every motion setting', () => {
  const css = strip(fs.readFileSync(path.join(STYLES, '13-kit-menu.css'), 'utf8'));
  assert.match(css, /\.kit-combo__list\.sa-dd-menu\.is-portaled:not\(\[data-mat\]\)\.is-reopened:not\(\.is-closing\)\s*\{\s*animation:\s*none;/);
  const shell = strip(fs.readFileSync(path.join(STYLES, '25-shell-motion.css'), 'utf8'));
  assert.match(shell, /\.kit-menu\.is-reopened:not\(\.is-closing\)\s*\{\s*--sa-rm-anim:\s*none;/);
  assert.match(shell, /html\[data-motion="reduced"\] \.kit-menu\.is-reopened:not\(\.is-closing\)\s*\{\s*--sa-rm-anim:\s*none;/);
});

test('fix round 2: on a node carrying both .is-reopened and .is-closing the closing animation wins, in the partial and in both twins', () => {
  const rulesOf = (file) => [...strip(fs.readFileSync(path.join(STYLES, file), 'utf8')).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const reopenSels = [];
  for (const file of ['13-kit-menu.css', '25-shell-motion.css']) {
    for (const r of rulesOf(file)) {
      for (const sel of r.sel.split(/,(?![^(]*\))/).map((x) => x.trim()).filter((x) => /is-reopened/.test(x))) {
        reopenSels.push(`${file}: ${sel}`);
        // A reopen rule can never match a closing node, whatever the order.
        assert.match(sel, /\.is-reopened:not\(\.is-closing\)/, `${file}: ${sel} stands down while the list closes`);
      }
    }
  }
  assert.equal(reopenSels.length, 3, `the partial and both twins: ${reopenSels.join(' | ')}`);
  // And the closing rules a closing node then gets.
  const menuCss = rulesOf('13-kit-menu.css');
  assert.ok(menuCss.some((r) => /:not\(\[data-mat\]\)\.is-closing$/.test(r.sel) && /animation:\s*kit-menu-out/.test(r.body)), 'the partial: kit-menu-out');
  const shell = rulesOf('25-shell-motion.css');
  assert.ok(shell.some((r) => /^\.kit-menu\.is-closing$/.test(r.sel) && /--sa-rm-anim:\s*sa-rm-out/.test(r.body)), 'Reduce Motion twin: sa-rm-out');
  assert.ok(shell.some((r) => /^html\[data-motion="reduced"\] \.kit-menu\.is-closing$/.test(r.sel) && /--sa-rm-anim:\s*sa-rm-out/.test(r.body)), 'Reduced twin: sa-rm-out');
});

test('R73: a scroll that moved nothing leaves a searchable list open with focus in its search box; a scroll that moved the trigger closes it', async () => {
  await withDoc(async (doc) => {
    const { selectWidget } = await import(url('components', 'dropdown.js'));
    const { btn, list, wrap } = await setup(doc, selectWidget('kit-r73', OPTS, 'week', { ariaLabel: 'Show', searchable: true }));
    const plate = doc.createElement('div'); doc.body.appendChild(plate);
    btn.box = { left: 40, top: 600, width: 200, height: 28 };
    btn.focus();
    doc.key('Enter');
    const search = list().querySelector('.sa-dd-search');
    assert.equal(doc.activeElement, search);
    doc.fire('scroll', { target: plate });
    assert.equal(btn.getAttribute('aria-expanded'), 'true', 'nothing moved: still open');
    assert.equal(doc.activeElement, search, 'focus stays in the search box');
    doc.fire('resize', { target: doc.body });
    assert.equal(btn.getAttribute('aria-expanded'), 'false', 'a resize still closes it');
    btn.focus();
    doc.key('Enter');
    btn.box = { left: 40, top: 480, width: 200, height: 28 };
    doc.fire('scroll', { target: plate });
    assert.equal(btn.getAttribute('aria-expanded'), 'false', 'the trigger moved: closed');
    assert.ok(!wrap.classList.contains('sa-dd-open'));
    assert.equal(list().parentNode, wrap, 'not left on <body>');
  });
});

test('B3: Escape on the layer of a list whose widget a repaint removed closes it and never focuses the detached trigger', async () => {
  await withDoc(async (doc) => {
    const { selectWidget } = await import(url('components', 'dropdown.js'));
    const { FL, btn, wrap } = await setup(doc, selectWidget('kit-b3', OPTS, 'week', { ariaLabel: 'Show' }));
    btn.focus();
    doc.key('Enter');
    assert.ok(FL.topLayer());
    const before = btn._focusCount;
    wrap.remove();
    doc.activeElement = doc.body;
    doc.key('Escape');
    assert.equal(btn._focusCount, before, 'the detached trigger was not focused');
    assert.notEqual(doc.activeElement, btn);
    assert.equal(FL.topLayer(), null, 'the list layer is gone');
    assert.equal(doc.body.querySelector('.sa-dd-menu'), null, 'no list left on <body>');
  });
});

test('B4: a current that matches no option: the label, the carrier and the ticked row all name the first option (as selectWidget)', async () => {
  const html = combobox({ id: 'kc-b4', label: 'Show', action: 'a', options: OPTS, current: 'nope' });
  const doc = new KitDocument();
  const [root] = await mount(doc, html);
  const label = root.querySelector('.kit-combo__value').textContent;
  const sel = root.querySelectorAll('[role="option"]').filter((o) => o.getAttribute('aria-selected') === 'true');
  assert.equal(sel.length, 1);
  assert.equal(sel[0].textContent, label);
  assert.equal(label, OPTS[0].label);
  assert.equal(root.querySelector('select').value, OPTS[0].value);
  assert.match(html, new RegExp(`<option value="${OPTS[0].value}" selected>`));
});

test('filtering moves the active descendant to the first match', async () => {
  await withDoc(async (doc) => {
    const { selectWidget } = await import(url('components', 'dropdown.js'));
    const { btn, list } = await setup(doc, selectWidget('kit-flt', OPTS, 'week', { ariaLabel: 'Show', searchable: true }));
    btn.focus();
    doc.key('Enter');
    const search = list().querySelector('.sa-dd-search');
    const last = OPTS[OPTS.length - 1];
    search.value = last.label.slice(0, 3);
    doc.fire('input', { target: search });
    const id = search.getAttribute('aria-activedescendant');
    assert.equal(id, `${list().id}-o${OPTS.length - 1}`, 'the first (and only) match is active');
    assert.equal(btn.getAttribute('aria-activedescendant'), id, 'the trigger agrees');
  });
});

// A2 (fix round 1): the engine's fallback entrance, `:root .sa-dd-menu.is-portaled:not([data-mat])`
// in 25-shell-motion.css (specificity 0-4-0), used to outrank the kit list's own
// entrance, origin and close. Every kit rule for a portaled list must sit above it.
test('A2: a portaled kit list\'s entrance, origin, close and reopen rules outrank the engine\'s fallback entrance', () => {
  const spec = (sel) => {
    let b = 0; let c = 0;
    const s = sel.replace(/:not\(([^)]*)\)/g, (_, inner) => { const r = spec(inner); b += r[0]; c += r[1]; return ' '; });
    b += (s.match(/#[\w-]+/g) || []).length;
    c += (s.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) || []).length;
    return [b, c];
  };
  const fallback = spec(':root .sa-dd-menu.is-portaled:not([data-mat])');
  assert.deepEqual(fallback, [0, 4]);
  const shell = strip(fs.readFileSync(path.join(STYLES, '25-shell-motion.css'), 'utf8'));
  assert.ok(shell.includes(':root .sa-dd-menu.is-portaled:not([data-mat])'), 'the fallback this guards against is still there');
  const c = css();
  const rules = [...c.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
    .filter((r) => /kit-combo__list/.test(r.sel) && /is-portaled/.test(r.sel) && /(animation|transform-origin)\s*:/.test(r.body));
  assert.ok(rules.length >= 6, 'entrance, three origins, close and reopen');
  for (const r of rules) {
    const sp = spec(r.sel);
    assert.ok(sp[0] > fallback[0] || (sp[0] === fallback[0] && sp[1] > fallback[1]), `${r.sel} (${sp}) outranks the fallback (0,4)`);
  }
  assert.match(c, /\.kit-combo__list\.sa-dd-menu\s*\{[^}]*max-inline-size:\s*none/, 'the list is never narrower than its trigger');
});

test('A2: the list is sized from the trigger\'s layout box, not its pressed (scaled) box; the press ending is not a move', async () => {
  let pressed = true;
  const getComputedStyle = (el) => ({
    transform: pressed && el.classList.contains('kit-combo__btn') ? 'matrix(0.96, 0, 0, 0.96, 0, 0)' : 'none',
    getPropertyValue: () => '',
  });
  await withDoc(async (doc) => {
    const { btn, list } = await setup(doc, combobox({ id: 'kc-press', label: 'Show', action: 'a', options: OPTS, current: 'week' }));
    // Mid-press: painted at .96 about its centre; its layout box is 410 × 32 at (785, 434).
    btn.box = { left: 793.2, top: 434.64, width: 393.6, height: 30.72 };
    Object.defineProperty(btn, 'offsetWidth', { configurable: true, get: () => 410 });
    Object.defineProperty(btn, 'offsetHeight', { configurable: true, get: () => 32 });
    btn.focus();
    doc.key('Enter');
    assert.equal(list().style.minWidth, '410px', 'as wide as the trigger at rest');
    // The press ends: the painted box returns to the layout box. Nothing moved.
    pressed = false;
    btn.box = { left: 785, top: 434, width: 410, height: 32 };
    doc.fire('scroll', { target: doc.body });
    assert.equal(btn.getAttribute('aria-expanded'), 'true', 'the press ending is not a scroll that moved the trigger');
  }, { getComputedStyle });
});

test('fix round 2: under a scaled ancestor (no transform of its own) the trigger\'s painted box is used as it is', async () => {
  const getComputedStyle = () => ({ transform: 'none', getPropertyValue: () => '' });
  await withDoc(async (doc) => {
    const { btn, list } = await setup(doc, combobox({ id: 'kc-anc', label: 'Show', action: 'a', options: OPTS, current: 'week' }));
    // A sheet mid-entrance at scale(.98): painted 401.8 wide, layout 410.
    btn.box = { left: 100, top: 300, width: 401.8, height: 31.36 };
    Object.defineProperty(btn, 'offsetWidth', { configurable: true, get: () => 410 });
    Object.defineProperty(btn, 'offsetHeight', { configurable: true, get: () => 32 });
    btn.focus();
    doc.key('Enter');
    assert.equal(list().style.minWidth, '402px', 'as wide as the trigger as painted');
  }, { getComputedStyle });
});

test('keyboard focus on a menu or list row is an inset --interact ring at --focus-w; hover keeps the tint alone (live gate Minor 1)', () => {
  const c = css();
  assert.match(c, /\.kit-menu \.kit-menu__item:is\(:focus-visible, \.is-focus\):not\(\[aria-disabled="true"\]\) \{\n  outline: var\(--focus-w\) solid var\(--interact\);\n  outline-offset: calc\(-1 \* var\(--focus-w\)\);\n\}/);
  // It comes after the tint rule (same weight), so the tint's `outline: none` gives way.
  const tint = c.indexOf('.kit-menu .kit-menu__item:is(:hover, .is-hover, :focus-visible, .is-focus, .sa-dd-focused)');
  const ring = c.indexOf('.kit-menu .kit-menu__item:is(:focus-visible, .is-focus)');
  assert.ok(tint > 0 && ring > tint, 'the ring rule follows the tint rule');
  assert.ok(!/\.sa-dd-focused[^{]*\{[^}]*outline:\s*var\(--focus-w\)/.test(c), 'the engine highlight (also on hover) draws no ring');
  // Combobox list rows are kit menu rows, so the one rule rings them too.
  assert.match(combobox({ id: 'kc', label: 'Show', action: 'set-show', options: OPTS, current: 'total' }), /class="sa-dd-item kit-menu__item kit-combo__opt/);
});
