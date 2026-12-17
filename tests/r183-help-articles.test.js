'use strict';

// tests/r183-help-articles.test.js — 1.8.3 Help articles: the "Use the team’s
// data" prompt, Spotify "All time" capture and the sync safety net
// (renderer/social/help/articles/safety-net.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const SOCIAL = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (...p) => 'file://' + path.join(SOCIAL, ...p);

const HELP = () => import(url('help', 'index.js'));
const NEW = () => import(url('help', 'articles', 'safety-net.js'));
const MARKUP = () => import(url('help', 'markup.js'));

const EXPECTED = [
  ['team-data-hold', 'team'],
  ['spotify-all-time', 'connections'],
  ['sync-dot', 'status'],
  ['size-check', 'status'],
  ['size-check-defaults', 'status'],
  ['undo-team-update', 'backups'],
  ['sync-details', 'status'],
];

test('r183 help: the new articles exist with their sections', async () => {
  const { articles } = await NEW();
  assert.ok(articles.length >= 6, `expected at least 6 new articles, got ${articles.length}`);
  assert.deepEqual(articles.map((a) => [a.id, a.section]), EXPECTED);
});

test('r183 help: every id is unique across ARTICLES', async () => {
  const { ARTICLES } = await HELP();
  const seen = new Set();
  for (const a of ARTICLES) {
    assert.ok(!seen.has(a.id), `duplicate id ${a.id}`);
    seen.add(a.id);
  }
});

test('r183 help: each new article uses a known section and articleById finds it', async () => {
  const { articles } = await NEW();
  const { SECTIONS, articleById, sectionById, articlesIn } = await HELP();
  const sectionIds = new Set(SECTIONS.map((s) => s.id));
  for (const a of articles) {
    assert.ok(sectionIds.has(a.section), `${a.id}: unknown section ${a.section}`);
    assert.ok(sectionById(a.section));
    const found = articleById(a.id);
    assert.ok(found, `articleById misses ${a.id}`);
    assert.equal(found.title, a.title);
    assert.ok(articlesIn(a.section).some((x) => x.id === a.id), `${a.id} not listed in its section`);
  }
});

test('r183 help: shape, length and plain words', async () => {
  const { articles } = await NEW();
  const { bodyText } = await MARKUP();
  for (const a of articles) {
    assert.match(a.id, /^[a-z0-9-]+$/);
    assert.ok(typeof a.title === 'string' && a.title.trim().length > 0, `${a.id}: title`);
    assert.ok(Array.isArray(a.keywords) && a.keywords.length > 0, `${a.id}: keywords`);
    assert.ok(Array.isArray(a.body) && a.body.length > 0, `${a.id}: body`);
    for (const b of a.body) {
      assert.ok(['h', 'p', 'steps'].includes(b[0]), `${a.id}: block kind ${b[0]}`);
      if (b[0] === 'steps') assert.ok(Array.isArray(b[1]) && b[1].length > 0, `${a.id}: steps`);
    }
    const all = [a.title, ...a.keywords, bodyText(a.body)].join(' ');
    assert.ok(!/blue\s*key/i.test(all), `${a.id}: mentions Green Door`);
    assert.ok(!all.includes('—'), `${a.id}: em dash`);
    const n = bodyText(a.body).split(/\s+/).filter(Boolean).length;
    assert.ok(n <= 120, `${a.id} is ${n} words`);
    assert.ok(!/\b[A-Z]{6,}\b/.test(bodyText(a.body)), `${a.id}: all-caps word`);
  }
});

test('r183 help: no article in the whole guide mentions Green Door', async () => {
  const { ARTICLES } = await HELP();
  const { bodyText } = await MARKUP();
  for (const a of ARTICLES) assert.ok(!/blue\s*key/i.test(`${a.title} ${bodyText(a.body)}`), `${a.id}: Green Door`);
});

test('r183 help: the articles carry the facts they are about', async () => {
  const { articleById } = await HELP();
  const { bodyText } = await MARKUP();
  const text = (id) => bodyText(articleById(id).body);
  assert.match(text('team-data-hold'), /Use the team’s data/);
  assert.match(text('team-data-hold'), /copy of this Mac’s data is saved first/);
  assert.match(text('team-data-hold'), /1\.8\.3/);
  assert.match(text('spotify-all-time'), /“All time”/);
  assert.match(text('spotify-all-time'), /Both views are kept/);
  assert.match(text('undo-team-update'), /Before team update/);
  assert.match(text('undo-team-update'), /newest 10/);
  assert.match(text('sync-details'), /never includes your data file, passwords or keys/);
});

// ── 1.9 (Task 10): the articles stay, the size check states its defaults, and
// every control an article names is really in the app ────────────────────────

const textOf = async (id) => {
  const { articleById } = await HELP();
  const { bodyText } = await MARKUP();
  return bodyText(articleById(id).body);
};

for (const id of ['team-data-hold', 'spotify-all-time']) {
  test(`help has the ${id} article`, async () => {
    const { articleById } = await HELP();
    assert.ok(articleById(id), `missing ${id}`);
  });
}

test('the size check defaults article states the numbers the code holds', async () => {
  const { DEFAULT_POLICY: p } = require('../electron/v2/sync/shrink-policy');
  const { articleById } = await HELP();
  assert.ok(articleById('size-check-defaults'), 'missing size-check-defaults');
  const text = await textOf('size-check-defaults');
  assert.match(text, /by default/i);
  assert.equal(p.mode, 'warn');
  assert.match(text, /By default the size check only warns/);
  assert.match(text, new RegExp(`All history together loses at least ${p.totalPct}% and at least ${p.totalRows} rows`));
  assert.match(text, new RegExp(`One day-by-day history table loses at least ${p.seriesPct}% and at least ${p.seriesRows} rows`));
  assert.match(text, new RegExp(`Any one history table loses at least ${p.tablePct}% and at least ${p.tableRows} rows`));
  assert.match(text, new RegExp(`Everything goes to zero from ${p.emptiedFrom} or more rows`));
  assert.equal(p.artistsShare, 0.5, 'the article says "more than half"');
  assert.match(text, /more than half the artists are left with no rows/);
});

test('the size check article describes the default and points at the defaults', async () => {
  const text = await textOf('size-check');
  assert.match(text, /By default a big drop is let through/);
  assert.match(text, /The limits are in “The size check’s defaults”/);
  const { articleById } = await HELP();
  assert.equal(articleById('size-check-defaults').title, 'The size check’s defaults');
});

test('team data: nothing is replaced when the copy cannot be saved', async () => {
  assert.match(await textOf('team-data-hold'), /Without that copy, nothing is replaced/);
});

// The names an article marks as controls: its **bold** labels (help/markup.js).
async function controlsNamedIn(article) {
  const { quotedLabels } = await MARKUP();
  return quotedLabels(article.body);
}

// The app's own renderer source, outside the guide (help/ and the help overlay),
// so an article can never prove its own claim. A JS ’ escape is read as ’.
let appSource = null;
function appHasControl(label) {
  if (appSource == null) {
    const files = [];
    (function walk(dir) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) { if (p !== path.join(SOCIAL, 'help') && ent.name !== 'node_modules' && ent.name !== 'vendor') walk(p); }
        else if (/\.(js|html)$/.test(ent.name) && p !== path.join(SOCIAL, 'overlays', 'help.js')) files.push(p);
      }
    }(SOCIAL));
    appSource = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n').replace(/\\u2019/g, '’').replace(/\\u2026/g, '…');
  }
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Exact label, case and all, not part of a longer word.
  return new RegExp(`(^|[^A-Za-z0-9])${esc}($|[^A-Za-z0-9])`).test(appSource);
}

test('every control a help article names exists in the app', async () => {
  const { ARTICLES } = await HELP();
  let checked = 0;
  const missing = [];
  for (const a of ARTICLES) {
    for (const name of await controlsNamedIn(a)) {
      checked += 1;
      if (!appHasControl(name)) missing.push(`${a.id}: ${name}`);
    }
  }
  assert.ok(checked >= 100, `expected many named controls, checked ${checked}`);
  assert.deepEqual(missing, []);
  assert.equal(appHasControl('Use the team’s data'), true);
  assert.equal(appHasControl('Use the team’s dat'), false, 'part of a word is not a control');
  assert.equal(appHasControl('Keep This Mac’s Numbers'), false, 'case counts');
});
