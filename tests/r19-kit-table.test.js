'use strict';

// tests/r19-kit-table.test.js — K12, the sortable table (1.9 Plan B, Task 17).
// components/kit/table.js draws a scroll region around a real <table>: a
// sticky head whose sortable headers are real buttons inside <th aria-sort>,
// rows that carry data-row (and a row action when the caller gives one), the
// kit gap mark for a missing cell, and the K17 empty state when there are no
// rows. No existing table moves onto it (ruling R85).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');
const { KitDocument, mount } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const css = () => fs.readFileSync(path.join(SOCIAL, 'styles', '13-kit-table.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

let mod;
let kit;
test.before(async () => {
  mod = await import(url('components', 'kit', 'table.js'));
  kit = await import(url('components', 'kit', 'index.js'));
});

const COLS = [
  { key: 'title', label: 'Release', sortable: true },
  { key: 'artist', label: 'Artist' },
  { key: 'gained', label: 'Gained', align: 'end', sortable: true },
];
const ROWS = [
  { id: 'r1', cells: { title: 'Low Tide', artist: 'Mara Vale', gained: 1200 } },
  { id: 'r2', cells: { title: 'Paper Moons', artist: 'Mara Vale', gained: 0 } },
  { id: 'r3', cells: { title: 'Northbound', artist: null, gained: undefined } },
];
const base = (over = {}) => ({ id: 't1', caption: 'Releases', columns: COLS, rows: ROWS, action: 'sort-releases', ...over });

async function dom(html) {
  const doc = new KitDocument();
  const [root] = await mount(doc, html);
  return { doc, root };
}

// ── the three standard kit tests ────────────────────────────────────────────
test('table: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
  assert.ok(Object.isFrozen(mod.STATES) && Object.isFrozen(mod.SPECIMENS));
});
test('table: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-table.css'), []));
test('table: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/table.js'), []));

test('table: the states are the brief\'s and the dispatch\'s, with every state of both controls', () => {
  assert.deepEqual([...mod.STATES], [
    'rest', 'sorted-asc', 'sorted-desc', 'header-hover', 'header-pressed', 'header-focus',
    'row-hover', 'row-pressed', 'row-focus', 'with-gaps', 'no-row-action', 'empty', 'region-focus',
  ]);
});

test('table: it is entry K12 with id table, between K11 and K13, and the barrel re-exports table()', () => {
  const i = kit.KIT.findIndex((e) => e.id === 'table');
  assert.ok(i > 0, 'table is in KIT');
  const e = kit.KIT[i];
  assert.equal(e.k, 12);
  assert.equal(e.title, 'Table');
  assert.equal(e.module.table, mod.table);
  assert.equal(kit.KIT[i - 1].k, 11);
  assert.equal(kit.KIT[i + 1].k, 13);
  assert.equal(typeof kit.table, 'function');
});

// ── the brief's own assertions ──────────────────────────────────────────────
test('exactly one <th> has aria-sort other than none when sorted; none at all with sort null', async () => {
  for (const sort of [{ key: 'title', dir: 'asc' }, { key: 'gained', dir: 'desc' }]) {
    const { root } = await dom(mod.table(base({ sort })));
    const ths = root.querySelectorAll('th');
    const sorted = ths.filter((th) => th.hasAttribute('aria-sort') && th.getAttribute('aria-sort') !== 'none');
    assert.equal(sorted.length, 1, JSON.stringify(sort));
    assert.equal(sorted[0].getAttribute('aria-sort'), sort.dir === 'asc' ? 'ascending' : 'descending');
    assert.equal(sorted[0].querySelector('button').getAttribute('data-sort-key'), sort.key);
  }
  const { root } = await dom(mod.table(base({ sort: null })));
  const withSort = root.querySelectorAll('th[aria-sort]');
  assert.equal(withSort.length, 2, 'every sortable header carries aria-sort');
  for (const th of withSort) assert.equal(th.getAttribute('aria-sort'), 'none');
});

test('a header without sortable has no button and no aria-sort', async () => {
  const { root } = await dom(mod.table(base({ sort: { key: 'title', dir: 'asc' } })));
  const ths = root.querySelectorAll('th');
  assert.equal(ths.length, 3);
  assert.equal(ths[1].querySelector('button'), null);
  assert.equal(ths[1].hasAttribute('aria-sort'), false);
  assert.match(ths[1].textContent, /Artist/);
});

test('a null or undefined cell prints the gap mark, never 0 and never blank; the number 0 prints as 0', async () => {
  const { root } = await dom(mod.table(base()));
  const rows = root.querySelectorAll('tbody tr');
  const cells = (tr) => tr.querySelectorAll('td');
  assert.equal(cells(rows[1])[2].textContent.trim(), '0', 'a stated zero is a value');
  for (const td of [cells(rows[2])[1], cells(rows[2])[2]]) {
    const gap = td.querySelector('.kit-gap');
    assert.ok(gap, 'the kit gap mark');
    assert.equal(gap.getAttribute('aria-label'), 'No reading');
    assert.notEqual(td.textContent.trim(), '0');
    assert.notEqual(td.textContent.trim(), '');
  }
  assert.ok(mod.table(base()).includes(kit.gapMark()), 'the gap mark is K13\'s, not a dash of its own');
});

test('NaN, and a format that returns nothing or the absent dash, are gaps too', async () => {
  const cols = [{ key: 'n', label: 'Streams', align: 'end', format: (v) => (v > 5 ? '—' : v === 3 ? null : `${v} streams`) }];
  const html = mod.table({ id: 't2', caption: 'C', columns: cols, rows: [
    { id: 'a', cells: { n: Number.NaN } }, { id: 'b', cells: { n: 3 } }, { id: 'c', cells: { n: 9 } }, { id: 'd', cells: { n: 0 } },
  ] });
  const { root } = await dom(html);
  const tds = root.querySelectorAll('tbody td');
  for (const i of [0, 1, 2]) assert.ok(tds[i].querySelector('.kit-gap'), `row ${i} is a gap`);
  assert.equal(tds[3].textContent.trim(), '0 streams', 'format is called and its result printed');
});

test('numeric (end) columns are right-aligned with tabular figures, head and cells', () => {
  const html = mod.table(base());
  assert.match(html, /<th scope="col" class="kit-table__h kit-table__c--end"/);
  assert.equal((html.match(/<td class="kit-table__c kit-table__c--end">/g) || []).length, 3);
  const sheet = css();
  const rule = sheet.match(/\.kit-table__c--end\s*\{([^}]*)\}/);
  assert.ok(rule, 'one rule for the end column');
  assert.match(rule[1], /text-align:\s*end/);
  assert.match(rule[1], /font-variant-numeric:\s*tabular-nums/);
});

test('the head is position: sticky inside the region, on an opaque plane', () => {
  const sheet = css();
  const head = sheet.match(/\.kit-table__h\s*\{([^}]*)\}/);
  assert.ok(head, 'a rule for the header cell');
  assert.match(head[1], /position:\s*sticky/);
  assert.match(head[1], /inset-block-start:\s*0/);
  assert.match(head[1], /background:\s*var\(--kit-table-plane\)/);
  const region = sheet.match(/\.kit-table\s*\{([^}]*)\}/);
  assert.match(region[1], /overflow:\s*auto/);
  assert.match(region[1], /--kit-table-plane:\s*var\(--sf-[\w-]+\)/, 'the plane is a surface token');
  assert.match(region[1], /background:\s*var\(--kit-table-plane\)/);
  assert.doesNotMatch(sheet, /nth-child\(\s*(even|odd|2n)/, 'no zebra stripes');
  assert.doesNotMatch(sheet, /overscroll-behavior/, 'no contained secondary scroller (Scroll K)');
});

test('keyboard sort: the header is a real <button type="button"> (Enter and Space are native), with the action and the key', async () => {
  const { root } = await dom(mod.table(base({ sort: { key: 'gained', dir: 'desc' } })));
  const buttons = root.querySelectorAll('th > button');
  assert.equal(buttons.length, 2);
  for (const b of buttons) {
    assert.equal(b.getAttribute('type'), 'button');
    assert.equal(b.getAttribute('data-action'), 'sort-releases');
    assert.equal(b.hasAttribute('tabindex'), false, 'in the Tab order as any button');
    assert.equal(b.hasAttribute('disabled'), false);
  }
  assert.deepEqual(buttons.map((b) => b.getAttribute('data-sort-key')), ['title', 'gained']);
  for (const th of root.querySelectorAll('th')) assert.equal(th.getAttribute('scope'), 'col');
  assert.equal(root.querySelectorAll('[data-action="sort-releases"]').length, 2, 'only the buttons carry the sort action, not the <th>');
});

test('the direction mark is a 16-grid arrow, aria-hidden, and the drawn mark agrees with aria-sort', async () => {
  const html = mod.table(base({ sort: { key: 'title', dir: 'asc' } }));
  const arrows = html.match(/<svg class="kit-table__arr"[^>]*>/g) || [];
  assert.equal(arrows.length, 2, 'one per sortable header');
  for (const a of arrows) {
    assert.match(a, /viewBox="0 0 16 16"/);
    assert.match(a, /stroke-width="1\.6"/);
    assert.match(a, /aria-hidden="true"/);
  }
  const sheet = css();
  // Shown only on the sorted column; up for ascending, turned for descending.
  assert.match(sheet, /\.kit-table__arr\s*\{[^}]*opacity:\s*0[;\s]/);
  assert.match(sheet, /\[aria-sort="ascending"\]\s*\.kit-table__arr\s*\{[^}]*opacity:\s*1/);
  assert.match(sheet, /\[aria-sort="descending"\]\s*\.kit-table__arr\s*\{[^}]*opacity:\s*1[^}]*transform:\s*rotate\(180deg\)/);
  assert.doesNotMatch(sheet, /\[aria-sort="ascending"\]\s*\.kit-table__arr\s*\{[^}]*rotate/);
});

test('rows carry data-row and tabindex -1; with rowAction the first is 0 and every row has the action', async () => {
  const { root } = await dom(mod.table(base({ rowAction: 'open-release' })));
  const trs = root.querySelectorAll('tbody tr');
  assert.deepEqual(trs.map((t) => t.getAttribute('data-row')), ['r1', 'r2', 'r3']);
  assert.deepEqual(trs.map((t) => t.getAttribute('tabindex')), ['0', '-1', '-1']);
  for (const t of trs) assert.equal(t.getAttribute('data-action'), 'open-release');
  for (const t of trs) assert.ok(t.classList.contains('kit-table__row--act'));
  const plain = (await dom(mod.table(base()))).root.querySelectorAll('tbody tr');
  assert.deepEqual(plain.map((t) => t.getAttribute('tabindex')), ['-1', '-1', '-1']);
  for (const t of plain) {
    assert.equal(t.hasAttribute('data-action'), false);
    assert.equal(t.classList.contains('kit-table__row--act'), false);
  }
});

test('row dataAttrs are written and escaped; a bad or reserved name throws', () => {
  const rows = [{ id: 'a"b', cells: { title: '<b>x</b>' }, dataAttrs: { i: 4, 'release-id': 'r"1' } }];
  const html = mod.table({ id: 't3', caption: 'C', columns: [{ key: 'title', label: 'Release' }], rows, rowAction: 'go' });
  assert.match(html, /data-row="a&quot;b"/);
  assert.match(html, /data-i="4"/);
  assert.match(html, /data-release-id="r&quot;1"/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>x/);
  const bad = (dataAttrs) => mod.table({ id: 't', caption: 'C', columns: [{ key: 'k', label: 'K' }], rows: [{ id: 'a', cells: {}, dataAttrs }] });
  assert.throws(() => bad({ 'Bad Name': 1 }), /data attribute name/);
  assert.throws(() => bad({ row: 'x' }), /set by the kit/);
  assert.throws(() => bad({ action: 'x' }), /set by the kit/);
});

test('a cell of { html } is the one trusted-markup path; anything else is escaped', () => {
  const html = mod.table({ id: 't4', caption: 'C', columns: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }],
    rows: [{ id: 'x', cells: { a: { html: '<span class="mark">ok</span>' }, b: '<img src=x>' } }] });
  assert.match(html, /<span class="mark">ok<\/span>/);
  assert.match(html, /&lt;img src=x&gt;/);
});

test('the wrapper is a named, focusable scroll region with data-list-keys around a real table and caption', async () => {
  const { root } = await dom(mod.table(base()));
  assert.ok(root.classList.contains('kit-table'));
  assert.equal(root.getAttribute('role'), 'region');
  assert.equal(root.getAttribute('tabindex'), '0');
  assert.equal(root.id, 't1');
  assert.ok(root.hasAttribute('data-list-keys'));
  assert.equal(root.getAttribute('data-scroll-preserve'), 't1-rows', 'a redraw keeps the region\'s place');
  const cap = root.querySelector('table > caption');
  assert.ok(cap, 'a real caption');
  assert.equal(root.getAttribute('aria-labelledby'), cap.id);
  assert.equal(cap.textContent, 'Releases');
  assert.equal(cap.classList.contains('kit-vh'), false);
  const hidden = (await dom(mod.table(base({ caption: { text: 'Releases', hidden: true } })))).root.querySelector('caption');
  assert.ok(hidden.classList.contains('kit-vh'), 'hidden when the caller says so, with the kit\'s one hidden class');
  assert.doesNotMatch(mod.table(base()), /pp-vh/);
});

test('width goes on a <col>: a length token that exists or a CSS length; anything else throws', () => {
  const html = mod.table(base({ columns: [
    { key: 'title', label: 'Release', width: '--space-8' }, { key: 'artist', label: 'Artist', width: '40%' },
    { key: 'gained', label: 'Gained', align: 'end', width: '96px' },
  ] }));
  assert.match(html, /<colgroup><col style="inline-size: var\(--space-8\)"><col style="inline-size: 40%"><col style="inline-size: 96px"><\/colgroup>/);
  assert.doesNotMatch(mod.table(base()), /<colgroup>/, 'no colgroup without a width');
  for (const width of ['red', '1px; background: red', 'calc(1px)', '--x)', '--x', '--space-9', '--accent', '--ctl-h-xl', '--fs-body']) {
    assert.throws(() => mod.table(base({ columns: [{ key: 'title', label: 'R', width }] })), /width "[^"]*" must be a length token \(--space-1/, width);
  }
  for (const width of ['--space-1', '--space-8', '--ctl-h', '--ctl-h-sm', '--ctl-h-lg', '12ch', '8rem', '6em']) {
    assert.doesNotThrow(() => mod.table(base({ columns: [{ key: 'title', label: 'R', width }] })), width);
  }
});

test('empty: the head stays and the body is one full-width cell holding the K17 empty state; no rows and no empty throws', async () => {
  const empty = { line: 'No releases yet.', action: { label: 'Add a release', action: 'add-release' } };
  const html = mod.table(base({ rows: [], empty, rowAction: 'open' }));
  const { root } = await dom(html);
  assert.equal(root.querySelectorAll('thead th').length, 3);
  const trs = root.querySelectorAll('tbody tr');
  assert.equal(trs.length, 1);
  assert.equal(trs[0].hasAttribute('data-row'), false);
  assert.equal(trs[0].hasAttribute('tabindex'), false);
  assert.equal(trs[0].hasAttribute('data-action'), false);
  const td = trs[0].querySelector('td');
  assert.equal(td.getAttribute('colspan'), '3');
  assert.ok(html.includes(kit.emptyState(empty)), 'the kit\'s own empty state');
  assert.throws(() => mod.table(base({ rows: [] })), /empty/);
});

test('it throws on what would draw a lie or nothing: no id, no caption, no columns, a bad sort dir, a sortable header with no action', () => {
  assert.throws(() => mod.table(base({ id: '' })), /id/);
  assert.throws(() => mod.table(base({ caption: '' })), /caption/);
  assert.throws(() => mod.table(base({ columns: [] })), /columns/);
  assert.throws(() => mod.table(base({ sort: { key: 'title', dir: 'up' } })), /dir/);
  assert.throws(() => mod.table(base({ action: undefined })), /action/);
  assert.throws(() => mod.table(base({ columns: [{ key: 'a', label: 'A', align: 'center' }] })), /align/);
  assert.throws(() => mod.table(base({ rows: [{ cells: {} }] })), /id/);
  assert.doesNotThrow(() => mod.table(base({ action: undefined, columns: [{ key: 'title', label: 'Release' }] })));
});

// ── the look: hover is a plane, nothing moves; focus rings read --interact ──
test('every pointer state is written for the pseudo-class and its forcing class', () => {
  const sheet = css();
  const pairs = [
    ['.kit-table__sort:hover', '.kit-table__sort.is-hover'],
    ['.kit-table__sort:active', '.kit-table__sort.is-pressed'],
    ['.kit-table__sort:focus-visible', '.kit-table__sort.is-focus'],
    ['.kit-table__row--act:hover', '.kit-table__row--act.is-hover'],
    ['.kit-table__row--act:active', '.kit-table__row--act.is-pressed'],
    ['.kit-table__row:focus-visible', '.kit-table__row.is-focus'],
    ['.kit-table:focus-visible', '.kit-table.is-focus'],
  ];
  for (const [live, forced] of pairs) {
    const sel = sheet.split('{').map((s) => s.split('}').pop().trim()).filter((s) => s.includes(live));
    assert.ok(sel.some((s) => s.includes(forced)), `${live} shares a rule with ${forced}`);
  }
});

test('the focus rings read --interact; the row ring is inset; nothing transforms or scales', () => {
  const sheet = css();
  const rules = [...sheet.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const rings = rules.filter((r) => /focus-visible|is-focus/.test(r.sel) && /outline:/.test(r.body));
  assert.ok(rings.length >= 2, 'a ring for the header button and one for the row');
  for (const r of rings) assert.match(r.body, /outline:\s*var\(--focus-w\) solid var\(--interact\)/, r.sel);
  const row = rings.find((r) => r.sel.includes('kit-table__row'));
  assert.match(row.body, /outline-offset:\s*calc\(-1 \* var\(--focus-w\)\)/, 'inset, so the region does not clip it');
  assert.doesNotMatch(sheet, /scale\(|translate/, 'hover and press are planes only');
  assert.doesNotMatch(sheet, /@keyframes|animation/, 'no entrance and nothing that loops');
});

test('row hover belongs to rows with an action only, scoped under the kit table class', () => {
  const sheet = css();
  for (const m of sheet.matchAll(/([^{}]+)\{/g)) {
    const sel = m[1].trim();
    if (/data-row/.test(sel)) assert.match(sel, /\.kit-table/, `${sel}: scoped`);
    if (/:hover/.test(sel) && /row/.test(sel)) assert.match(sel, /kit-table__row--act/, `${sel}: action rows only`);
  }
  assert.match(sheet, /\.kit-table__row--act\s*\{[^}]*cursor:\s*pointer/);
});

test('specimens are true: the state the label names is the state drawn', async () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  const sortOf = async (html) => (await dom(html)).root.querySelectorAll('th[aria-sort]').map((t) => t.getAttribute('aria-sort'));
  assert.ok((await sortOf(by.rest)).every((v) => v === 'none'));
  assert.ok((await sortOf(by['sorted-asc'])).includes('ascending'));
  assert.ok((await sortOf(by['sorted-desc'])).includes('descending'));
  assert.match(by['header-hover'], /class="kit-table__sort is-hover"/);
  assert.match(by['header-pressed'], /class="kit-table__sort is-pressed"/);
  assert.match(by['header-focus'], /class="kit-table__sort is-focus"/);
  assert.match(by['row-hover'], /kit-table__row--act is-hover"/);
  assert.match(by['row-pressed'], /kit-table__row--act is-pressed"/);
  assert.match(by['row-focus'], /kit-table__row--act is-focus"/);
  assert.match(by['with-gaps'], /class="kit-gap"/);
  assert.doesNotMatch(by['no-row-action'], /kit-table__row--act/);
  assert.match(by.empty, /class="kit-empty"/);
  for (const s of mod.SPECIMENS) {
    assert.equal((s.html.match(/is-(hover|pressed|focus)/g) || []).length <= 1, true, `${s.state}: one forced state at most`);
    assert.match(s.label, /^[A-Z][^A-Z]*$/, `${s.state}: sentence case`);
  }
  assert.match(by.rest, /--kit-table-max/, 'the rest specimen is bounded so its head can be seen to stay');
});

// ── Task 21 (controller items b to e, rulings R120 and R121) ───────────────

test('R121: a sort whose key is unknown or not sortable draws unsorted and does not throw', async () => {
  for (const key of ['nope', 'artist', '', null, 'constructor']) {
    let html;
    assert.doesNotThrow(() => { html = mod.table(base({ sort: { key, dir: 'asc' } })); }, String(key));
    const { root } = await dom(html);
    const sorts = root.querySelectorAll('th[aria-sort]').map((t) => t.getAttribute('aria-sort'));
    assert.deepEqual(sorts, ['none', 'none'], `${key}: every sortable header is unsorted`);
  }
  assert.throws(() => mod.table(base({ sort: { key: 'nope', dir: 'up' } })), /dir/, 'a bad dir is still a programming error');
});

test('a cell is read from the row\'s own properties only: an inherited key prints the gap mark', () => {
  const cols = [{ key: 'constructor', label: 'C' }, { key: 'toString', label: 'T' }, { key: 'title', label: 'R' }];
  const html = mod.table({ id: 't5', caption: 'C', columns: cols, rows: [{ id: 'x', cells: { title: 'Kites' } }] });
  assert.equal((html.match(/class="kit-gap"/g) || []).length, 2);
  assert.doesNotMatch(html, /function|native code|\[object/);
  const own = mod.table({ id: 't6', caption: 'C', columns: [{ key: 'constructor', label: 'C' }], rows: [{ id: 'x', cells: { constructor: 'Own' } }] });
  assert.match(own, />Own</, 'an own value under that key prints');
});

test('format is guarded: a throw, a non-text result or only whitespace draws the gap mark; the table never throws from a cell', () => {
  const formats = [
    () => { throw new Error('boom'); },
    () => ({ a: 1 }),
    () => true,
    () => '   ',
    () => NaN,
    () => undefined,
    () => ['x'],
  ];
  for (const format of formats) {
    let html;
    assert.doesNotThrow(() => {
      html = mod.table({ id: 't7', caption: 'C', columns: [{ key: 'v', label: 'V', format }], rows: [{ id: 'x', cells: { v: 5 } }] });
    });
    assert.match(html, /<td class="kit-table__c"><span class="kit-gap"/, String(format));
  }
  const ok = mod.table({ id: 't8', caption: 'C', columns: [{ key: 'v', label: 'V', format: (v) => v * 2 }, { key: 'w', label: 'W', format: () => 0 }],
    rows: [{ id: 'x', cells: { v: 5, w: 1 } }] });
  assert.match(ok, />10</);
  assert.match(ok, />0</, 'a stated zero from format still prints zero');
  const badHtml = mod.table({ id: 't9', caption: 'C', columns: [{ key: 'v', label: 'V' }], rows: [{ id: 'x', cells: { v: { html: 42 } } }] });
  assert.match(badHtml, /class="kit-gap"/, 'an { html } whose html is not a string is a gap');
  assert.doesNotMatch(badHtml, /42|\[object/);
});

test('no format: only a non-blank string or a finite number prints; an object, a boolean, an array or a blank string is a gap', () => {
  const bad = [{ a: 1 }, true, false, ['a', 'b'], [], '   ', () => 1, new Date(NaN)];
  for (const v of bad) {
    const html = mod.table({ id: 't10', caption: 'C', columns: [{ key: 'v', label: 'V' }], rows: [{ id: 'x', cells: { v } }] });
    assert.match(html, /<td class="kit-table__c"><span class="kit-gap"/, String(v));
    assert.doesNotMatch(html, /\[object|>true<|>false<|>a,b<|=>/, String(v));
  }
  const ok = mod.table({ id: 't11', caption: 'C', columns: [{ key: 's', label: 'S' }, { key: 'n', label: 'N' }, { key: 'z', label: 'Z' }],
    rows: [{ id: 'x', cells: { s: 'Kites', n: 12, z: 0 } }] });
  assert.match(ok, />Kites</);
  assert.match(ok, />12</);
  assert.match(ok, />0</, 'zero still prints zero');
});

test('the scroll region has a forced focus twin and a region-focus specimen', async () => {
  const s = mod.SPECIMENS.find((x) => x.state === 'region-focus');
  assert.ok(s);
  const { root } = await dom(s.html);
  const region = root.classList.contains('kit-table') ? root : root.querySelector('.kit-table');
  assert.ok(region.classList.contains('is-focus'));
  const sheet = css();
  assert.match(sheet, /\.kit-table:focus-visible,\s*\.kit-table\.is-focus\s*\{[^}]*outline:\s*var\(--focus-w\) solid var\(--interact\)/);
});
