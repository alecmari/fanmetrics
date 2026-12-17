'use strict';

// 1.6 B5 — the built-in Help (⌘?): searchable guide, ~20 articles, Save guide
// as PDF. Pins: article shape and length, search ranking, escaped rendering with
// no inline handlers, the ⌘? / menu / ⌘K openers, the validated PDF channel, and
// that every button label an article quotes in **bold** exists in the app's own
// renderer source (so the guide cannot drift from the UI).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => 'file://' + path.join(SOCIAL, ...p);
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const HELP = () => import(url('help', 'index.js'));
const MARKUP = () => import(url('help', 'markup.js'));
const SEARCH = () => import(url('help', 'search.js'));
const OVERLAY = () => import(url('overlays', 'help.js'));

// ── articles ────────────────────────────────────────────────────────────────

test('articles: required fields, unique ids, known sections, about twenty', async () => {
  const { ARTICLES, SECTIONS } = await HELP();
  const { FIGURES } = await import(url('help', 'figures.js'));
  const sectionIds = new Set(SECTIONS.map((s) => s.id));
  const seen = new Set();
  // 1.8.3: +6 safety-net articles (help/articles/safety-net.js: team-data-hold ... sync-details) took the guide from 21 to 27.
  // 1.9: +1 (size-check-defaults) took it to 28.
  assert.ok(ARTICLES.length >= 20 && ARTICLES.length <= 28, `expected about 20 articles, got ${ARTICLES.length}`);
  for (const a of ARTICLES) {
    assert.match(a.id, /^[a-z0-9-]+$/, `id ${a.id}`);
    assert.ok(!seen.has(a.id), `duplicate id ${a.id}`);
    seen.add(a.id);
    assert.ok(sectionIds.has(a.section), `${a.id}: unknown section ${a.section}`);
    assert.equal(typeof a.title, 'string');
    assert.ok(a.title.trim().length > 0, `${a.id}: title`);
    assert.ok(Array.isArray(a.keywords) && a.keywords.length > 0, `${a.id}: keywords`);
    assert.ok(Array.isArray(a.body) && a.body.length > 0, `${a.id}: body`);
    let figures = 0;
    for (const b of a.body) {
      assert.ok(['h', 'p', 'steps', 'figure'].includes(b[0]), `${a.id}: block kind ${b[0]}`);
      if (b[0] === 'steps') assert.ok(Array.isArray(b[1]) && b[1].length > 0, `${a.id}: steps`);
      if (b[0] === 'figure') { figures += 1; assert.ok(FIGURES[b[1]], `${a.id}: unknown figure ${b[1]}`); }
    }
    assert.ok(figures <= 1, `${a.id}: at most one figure`);
  }
  for (const s of SECTIONS) assert.ok(ARTICLES.some((a) => a.section === s.id), `section ${s.id} has no article`);
});

test('articles: every article is 120 words or fewer, with no all-caps words', async () => {
  const { ARTICLES } = await HELP();
  const { bodyText } = await MARKUP();
  for (const a of ARTICLES) {
    const text = bodyText(a.body);
    const n = text.split(/\s+/).filter(Boolean).length;
    assert.ok(n <= 120, `${a.id} is ${n} words`);
    // "PDF", "API" and the like are names, not shouting: only long caps runs fail.
    assert.ok(!/\b[A-Z]{6,}\b/.test(text), `${a.id}: all-caps word`);
  }
});

test('articles: every **button label** an article quotes exists in the renderer source', async () => {
  const { ARTICLES } = await HELP();
  const { quotedLabels } = await MARKUP();
  // The app's own source, minus the guide itself (which would match itself).
  const files = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (ent.name !== 'help' && ent.name !== 'node_modules') walk(p); }
      else if (ent.name.endsWith('.js') && ent.name !== 'help.js') files.push(p);
    }
  }(SOCIAL));
  const source = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n').toLowerCase();
  const missing = [];
  let checked = 0;
  for (const a of ARTICLES) {
    for (const label of quotedLabels(a.body)) {
      checked += 1;
      if (!source.includes(label.toLowerCase())) missing.push(`${a.id}: "${label}"`);
    }
  }
  assert.ok(checked >= 60, `expected many quoted labels, checked ${checked}`);
  assert.deepEqual(missing, [], 'labels an article quotes that the UI does not contain');
});

// ── search ──────────────────────────────────────────────────────────────────

test('search: title beats keyword beats body; every word must match', async () => {
  const { searchArticles } = await SEARCH();
  const articles = [
    { id: 'body-only', title: 'Alpha', keywords: ['zzz'], body: [['p', 'Talks about sheep here.']] },
    { id: 'kw-only', title: 'Beta', keywords: ['sheep'], body: [['p', 'nothing']] },
    { id: 'title', title: 'Sheep counting', keywords: ['zzz'], body: [['p', 'nothing']] },
  ];
  const r = searchArticles(articles, 'sheep');
  assert.deepEqual(r.map((x) => x.article.id), ['title', 'kw-only', 'body-only']);
  assert.deepEqual(r.map((x) => x.tier), ['title', 'keyword', 'body']);
  assert.deepEqual(searchArticles(articles, 'sheep zebra'), [], 'AND: a word nobody has');
  assert.deepEqual(searchArticles(articles, '   '), []);
  assert.deepEqual(searchArticles(articles, ''), []);
  // prefix, not substring: "eep" is not a word start
  assert.deepEqual(searchArticles(articles, 'eep'), []);
});

test('search: the real guide finds its own topics', async () => {
  const { ARTICLES } = await HELP();
  const { searchArticles } = await SEARCH();
  const top = (q) => (searchArticles(ARTICLES, q)[0] || {}).article;
  assert.equal(top('today').id, 'today-board');
  assert.equal(top('backup').id, 'backups-restore');
  assert.equal(top('cover').id, 'release-covers');
  assert.equal(top('pdf').section === 'reports' || top('pdf').section === 'backups', true);
  assert.ok(searchArticles(ARTICLES, 'stopped').some((r) => r.article.id === 'due-and-stopped'));
  assert.ok(searchArticles(ARTICLES, 'as of').some((r) => r.article.id === 'as-of-strip'));
  assert.equal(searchArticles(ARTICLES, 'qwertyzzz').length, 0);
});

// ── rendering ───────────────────────────────────────────────────────────────

test('markup: article text is escaped; only **bold** becomes markup; unknown blocks vanish', async () => {
  const { renderBody, inline } = await MARKUP();
  const hostile = '<img src=x onerror=alert(1)> **<b>Go</b>** & "q"';
  const html = renderBody([['p', hostile], ['h', '<script>x</script>'], ['steps', ['<i>a</i>']], ['raw', '<b>no</b>'], ['figure', 'nope']]);
  assert.ok(!/<img|<script|<b>|<i>/.test(html), 'no hostile tag survives');
  assert.ok(html.includes('&lt;img'), 'escaped, not dropped');
  assert.ok(html.includes('<strong class="hlp-ui">&lt;b&gt;Go&lt;/b&gt;</strong>'));
  assert.ok(!html.includes('no</b>'), 'unknown block kind is dropped');
  assert.equal(inline('plain'), 'plain');
});

test('sheet: index, search and article render escaped with no inline handlers', async () => {
  const { renderHelpSheet, initialHelp, highlight } = await OVERLAY();
  const { ARTICLES } = await HELP();
  const states = [
    initialHelp(),
    { ...initialHelp(), sectionId: 'status' },
    { ...initialHelp(), query: '<img src=x onerror=alert(1)>' },
    { ...initialHelp(), query: 'sync' },
    { ...initialHelp(), query: 'zzzz"><svg/onload=1>' },
    ...ARTICLES.map((a) => ({ ...initialHelp(), articleId: a.id })),
  ];
  for (const s of states) {
    const html = renderHelpSheet(s);
    assert.ok(html.includes('role="dialog"') && html.includes('aria-modal="true"'), 'dialog semantics');
    // Only real tags are checked, with attribute VALUES stripped: an escaped
    // hostile query legitimately carries the text "onerror=" as inert content.
    const tags = (html.match(/<[a-z][^>]*>/gi) || []).map((t) => t.replace(/="[^"]*"/g, '=""')).join('\n');
    assert.ok(!/\son[a-z]+\s*=/i.test(tags), 'no inline event handler on any real tag');
    assert.ok(!/<script/i.test(html), 'no script');
    assert.ok(!html.includes('<img src=x'), 'hostile query is escaped');
    assert.ok(html.includes('data-action="help-close"'));
    assert.ok(html.includes('data-action="help-save-pdf"'), 'Save guide as PDF in the rail');
    assert.ok(html.includes('Save guide as PDF'));
  }
  assert.equal(renderHelpSheet(null), '');
  const a = renderHelpSheet({ ...initialHelp(), articleId: 'today-board' });
  assert.ok(a.includes('data-action="help-back"') && a.includes('Back'), 'article has Back');
  assert.ok(a.includes('hlp-crumbs'), 'breadcrumb');
  assert.equal(highlight('Sync <b>', 'sync'), '<mark>Sync</mark> &lt;b&gt;');
});

test('sheet: every data-action it draws is a registered help action', async () => {
  const { actions, renderHelpSheet, initialHelp } = await OVERLAY();
  const { ARTICLES } = await HELP();
  const used = new Set();
  for (const s of [initialHelp(), { ...initialHelp(), query: 'sync' }, ...ARTICLES.map((a) => ({ ...initialHelp(), articleId: a.id }))]) {
    for (const m of renderHelpSheet(s).matchAll(/data-action="([^"]+)"/g)) used.add(m[1]);
  }
  for (const name of used) assert.equal(typeof actions[name], 'function', `no handler for ${name}`);
});

test('actions: open, search, article, back, close move the state', async () => {
  const { actions } = await OVERLAY();
  const ctx = { help: null, _render() { this.renders = (this.renders || 0) + 1; } };
  actions['help-open']({ dataset: {} }, ctx, 'click');
  assert.deepEqual({ q: ctx.help.query, a: ctx.help.articleId }, { q: '', a: null });
  actions['help-search']({ value: 'sync' }, ctx, 'input');
  assert.equal(ctx.help.query, 'sync');
  actions['help-article']({ dataset: { id: 'share-numbers' } }, ctx, 'click');
  assert.equal(ctx.help.articleId, 'share-numbers');
  actions['help-back']({}, ctx, 'click');
  assert.equal(ctx.help.articleId, null);
  assert.equal(ctx.help.query, 'sync', 'Back keeps the search it came from');
  actions['help-article']({ dataset: { id: 'not-an-article' } }, ctx, 'click');
  assert.equal(ctx.help.articleId, null, 'an unknown id is ignored');
  actions['help-section']({ dataset: { section: 'team' } }, ctx, 'click');
  assert.equal(ctx.help.sectionId, 'team');
  actions['help-close']({}, ctx, 'click');
  assert.equal(ctx.help, null);
});

// ── the ways in ─────────────────────────────────────────────────────────────

test('openers: ⌘? keydown, Escape, the Help menu item and ⌘K all reach Help', async () => {
  const app = read('renderer', 'social', 'app.js');
  assert.ok(/event\.key === '\?'[^)]*\)\s*&&\s*\(event\.metaKey \|\| event\.ctrlKey\)/.test(app) || /\(event\.key === '\?' \|\| \(event\.key === '\/' && event\.shiftKey\)\) && \(event\.metaKey \|\| event\.ctrlKey\)/.test(app), '⌘? keydown');
  assert.ok(/openHelp\(state\)/.test(app) && /closeHelp\(state\)/.test(app));
  assert.ok(/event\.key === 'Escape' && state\.help\)/.test(app), 'Escape closes Help');
  assert.ok(app.includes("if (cmd === 'help') _dispatchSynthetic('help-open');"), 'menu command handled');
  assert.ok(app.includes('renderHelpSheet(state.help)'), 'rendered through the overlay host');
  const nav = read('renderer', 'social', 'core', 'nav-index.js');
  assert.ok(nav.includes("id: 'cmd-help-open'") && nav.includes("action: 'help-open'"), '⌘K "help" entry');
  const shell = read('renderer', 'social', 'layout', 'shell.js');
  assert.ok(shell.includes("action: 'help-open'"), 'avatar menu Help row');
  const { buildShellEntries } = await import(url('core', 'nav-index.js'));
  assert.ok(buildShellEntries({ artists: [] }).some((e) => e.id === 'cmd-help-open'));
});

test('menu: Help › Fanmetrics Help ⌘? is shown, not registered, and sends the help command', () => {
  const M = require('../electron/app-menu.js');
  const flat = [];
  (function walk(items) { for (const i of items) { flat.push(i); if (i.submenu) walk(i.submenu); } }(M.buildMenuTemplate({ isPackaged: true, actions: {} })));
  const item = flat.find((i) => i.id === 'help-open');
  assert.ok(item, 'Help menu item exists');
  assert.equal(item.label, 'Fanmetrics Help');
  assert.equal(item.accelerator, 'CmdOrCtrl+?');
  assert.equal(item.registerAccelerator, false, 'the renderer owns the key');
  assert.equal(M.MENU_COMMANDS.HELP, 'help');
  const calls = [];
  const t = M.buildMenuTemplate({ isPackaged: true, actions: { help: () => calls.push('help') } });
  const all = []; (function walk(items) { for (const i of items) { all.push(i); if (i.submenu) walk(i.submenu); } }(t));
  all.find((i) => i.id === 'help-open').click();
  assert.deepEqual(calls, ['help']);
});

// ── Save guide as PDF ───────────────────────────────────────────────────────

test('PDF channel: declared in the contract, mirrored in preload, handled, and validated', () => {
  const { CHANNELS } = require('../electron/ipc-contract.js');
  assert.equal(CHANNELS.HELP.SAVE_GUIDE_PDF, 'help:save-guide-pdf');
  assert.ok(Object.isFrozen(CHANNELS.HELP));
  assert.ok(read('electron', 'preload.js').includes("SAVE_GUIDE_PDF: 'help:save-guide-pdf'"));
  assert.ok(read('electron', 'preload.js').includes('C.HELP.SAVE_GUIDE_PDF'));
  const handlers = read('electron', 'ipc-handlers.js');
  assert.ok(handlers.includes('CHANNELS.HELP.SAVE_GUIDE_PDF'));
  assert.ok(/ipcMain\.handle\(CHANNELS\.HELP\.SAVE_GUIDE_PDF[\s\S]*?validateSender\(event\)/.test(handlers), 'sender validated');
  assert.ok(handlers.includes('validateGuidePdfPayload'));
});

test('PDF payload validation: string html only, capped, no script or inline handler', () => {
  const { validateGuidePdfPayload, MAX_GUIDE_HTML_BYTES } = require('../electron/help-guide-pdf.js');
  assert.deepEqual(validateGuidePdfPayload({ html: '<p>ok</p>' }), { html: '<p>ok</p>' });
  for (const bad of [null, undefined, 'x', 7, [], {}, { html: '' }, { html: '   ' }, { html: 5 }, { html: ['<p>'] }]) {
    assert.throws(() => validateGuidePdfPayload(bad), /guide/i, `rejects ${JSON.stringify(bad)}`);
  }
  assert.throws(() => validateGuidePdfPayload({ html: '<script>1</script>' }), /scripts/);
  assert.throws(() => validateGuidePdfPayload({ html: '<p onclick="x()">a</p>' }), /inline handlers/);
  assert.throws(() => validateGuidePdfPayload({ html: 'a'.repeat(MAX_GUIDE_HTML_BYTES + 1) }), /cap/);
  // a renderer-supplied file name is never read
  assert.deepEqual(Object.keys(validateGuidePdfPayload({ html: '<p>x</p>', filename: '../../evil.pdf' })), ['html']);
});

test('PDF document: the whole guide, every article, valid under the main-process validator', async () => {
  const { buildGuideHtml } = await import(url('help', 'print.js'));
  const { ARTICLES, SECTIONS } = await HELP();
  const { validateGuidePdfPayload } = require('../electron/help-guide-pdf.js');
  const html = buildGuideHtml();
  assert.doesNotThrow(() => validateGuidePdfPayload({ html }));
  for (const s of SECTIONS) assert.ok(html.includes(s.label.replace(/&/g, '&amp;')), `section ${s.label}`);
  for (const a of ARTICLES) assert.ok(html.includes(a.title.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')) || html.includes(a.title.split(/[’“”]/)[0]), `article ${a.id}`);
  assert.ok(!/<script|\son[a-z]+=/i.test(html));
  assert.ok(!/https?:\/\//i.test(html.replaceAll('http://www.w3.org/2000/svg', '')), 'no network reference');
});

test('renderer: Save guide as PDF calls window.api.help.saveGuidePdf with the guide html', async () => {
  const { actions } = await OVERLAY();
  const calls = [];
  globalThis.window = { api: { help: { saveGuidePdf: async (p) => { calls.push(p); return { success: true, filePath: '/x.pdf' }; } } } };
  try {
    const ctx = { help: { query: '', sectionId: null, articleId: null, saving: false }, _render() {} };
    await actions['help-save-pdf']({}, ctx, 'click');
    assert.equal(calls.length, 1);
    assert.ok(typeof calls[0].html === 'string' && calls[0].html.includes('Fanmetrics Guide'));
    assert.deepEqual(Object.keys(calls[0]), ['html']);
    assert.equal(ctx.help.saving, false, 'saving flag cleared');
  } finally { delete globalThis.window; }
});

test('css: the partial exists, is in the bundle, and keeps type at 12px or more with no capitals', () => {
  const css = read('renderer', 'social', 'styles', '30-help.css');
  assert.ok(!/text-transform:\s*uppercase/.test(css));
  const small = [...css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].filter((m) => Number(m[1]) < 12);
  assert.deepEqual(small, []);
  assert.ok(!/--fs-meta|--fs-stamp|--fs-kicker/.test(css), 'floor tokens under 12px are not used');
  assert.ok(read('renderer', 'social', 'styles.css').includes('.hlp-modal'), 'bundle carries the partial');
});
