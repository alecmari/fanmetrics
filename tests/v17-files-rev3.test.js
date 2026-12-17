'use strict';

// 1.7 U8 rev 3 · critic round 1 fixes (.sa-work/UI-17-BUILD-PLAN.md §2 U8).
// U8C1-1 a long collection or tag name never widens the rail past its column.
// U8C1-2 search and Recently deleted open widened to All artists (as drawn);
//        clearing restores the switcher scope.
// U8C1-5 the inspector carries Collections when known; trash rides the row.
// U8C1-6 Recently deleted has no Add files button.
// U8C1-7 a failed Needs-attention fix brings the item back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

const item = (o = {}) => ({
  id: 'f1', displayName: 'cover.png', type: 'cover', accountId: 'a1', accountName: 'Elias Thorne', ownerScope: 'artist',
  family: 'image', mime: 'image/png', sizeBytes: 4_800_000, createdAt: '2026-09-29T10:00:00Z', tags: [], needsAttention: [], ...o,
});
const UI = { scope: 'artist', view: 'all', query: '', artists: [{ id: 'a1', name: 'Elias Thorne' }], activeArtistId: 'a1', orgName: 'Green Door Artists', nowMs: Date.parse('2026-10-01T12:00:00Z') };
const FACETS = { ok: true, total: 3, recentlyDeleted: 1, needsAttention: 0, byFamily: { image: 3, document: 0, import: 0 } };
const LONG = 'Halloween 2026 press assets and flyer drafts'; // 44 characters

async function page(data, ui = {}) {
  const A = await import(url('adapters/files/library-adapter.js'));
  const { renderFilesPage } = await import(url('screens/files/view.js'));
  return renderFilesPage(A.filesPageVM(data, { ...UI, ...ui }));
}

function rule(css, sel) {
  const i = css.indexOf(`${sel} {`);
  assert.ok(i >= 0, `${sel} rule exists`);
  return css.slice(i, css.indexOf('}', i));
}

test('U8C1-1 the rail track is pinned to its column; long names ellipsize with a title', async () => {
  const css = read('styles/23-files.css');
  assert.match(rule(css, '.fl-side'), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.fl-side > \* \{ min-width: 0; \}/);
  const tag = rule(css, '.fl-tagcloud .fl-tag');
  assert.match(tag, /max-width:\s*100%/);
  assert.match(tag, /overflow:\s*hidden/);
  assert.match(tag, /text-overflow:\s*ellipsis/);
  assert.match(rule(css, '.fl-tagcloud'), /min-width:\s*0/);
  assert.match(rule(css, '.fl-si-l'), /text-overflow:\s*ellipsis/);
  const html = await page({
    facets: FACETS,
    collections: { ok: true, collections: [{ id: 'c1', name: LONG, itemCount: 2, children: [] }] },
    tags: { ok: true, tags: [{ id: 't1', name: LONG, count: 1 }] },
    images: { ok: true, items: [item()] },
  });
  assert.ok(html.includes(`<span class="fl-si-l" title="${LONG}">${LONG}</span>`), 'collection label truncates with its full name as a title');
  assert.ok(html.includes(`class="fl-tag" data-action="files-tag" data-tag="${LONG}" title="${LONG}"`), 'tag chip carries its full name');
});

test('U8C1-2 search and Recently deleted widen to All artists; clearing restores the switcher scope', async () => {
  const calls = [];
  globalThis.window = { api: { v2: { files: new Proxy({}, { get: (_t, k) => async (p) => { calls.push([k, p]); return { ok: true, items: [], name: [], text: [], tags: [] }; } }) } } };
  globalThis.document = { activeElement: null, querySelector: () => null, getElementById: () => null };
  try {
    const { actions, load } = await import(url('screens/files/handlers.js'));
    const ctx = { filesScope: 'artist', filesView: 'all', filesQuery: '', activeArtistId: 'a1', route: 'files' };
    ctx._rerenderWithLoad = async () => load(ctx);
    // A tag click starts a search: widened, and the search read carries no artist.
    await actions['files-tag']({ dataset: { tag: 'rider' } }, ctx, 'click');
    assert.equal(ctx.filesScope, 'all');
    const s = calls.filter(([k]) => k === 'search').pop();
    assert.ok(s, 'a search read ran');
    assert.equal(s[1].accountId, undefined, 'search is not scoped to the artist');
    // The page draws the segment on All artists and the kicker says so.
    const html = await page({ facets: FACETS, search: { ok: true, name: [], text: [], tags: [] } }, { scope: ctx.filesScope, query: 'rider' });
    // U9: the kicker is gone; the pressed All artists segment carries the scope.
    assert.doesNotMatch(html, /Search · All artists/);
    assert.match(html, /class="is-on" data-action="files-scope" data-scope="all" aria-pressed="true"/);
    // Clearing the query brings the switcher scope back.
    await actions['files-search-clear']({ dataset: {} }, ctx, 'click');
    assert.equal(ctx.filesScope, 'artist');
    assert.equal(ctx.filesScopeBefore, null);
    // Recently deleted opens widened; leaving it restores.
    await actions['files-view']({ dataset: { view: 'deleted' } }, ctx, 'click');
    assert.equal(ctx.filesScope, 'all');
    const d = calls.filter(([k, p]) => k === 'list' && p && p.view === 'recently_deleted').pop();
    assert.equal(d[1].accountId, undefined, 'deleted read is not scoped to the artist');
    await actions['files-view']({ dataset: { view: 'all' } }, ctx, 'click');
    assert.equal(ctx.filesScope, 'artist');
    // A scope picked by hand while widened is kept after clearing.
    await actions['files-tag']({ dataset: { tag: 'rider' } }, ctx, 'click');
    await actions['files-scope']({ dataset: { scope: 'artist' } }, ctx, 'click');
    await actions['files-scope']({ dataset: { scope: 'all' } }, ctx, 'click');
    await actions['files-search-clear']({ dataset: {} }, ctx, 'click');
    assert.equal(ctx.filesScope, 'all', 'the hand-picked scope wins');
  } finally {
    delete globalThis.window; delete globalThis.document;
  }
});

test('U8C1-6 Recently deleted has no Add files; the library still does', async () => {
  const del = await page({ facets: FACETS, list: { ok: true, total: 1, items: [item({ id: 'z', deletedAt: '2026-09-20T00:00:00Z', purgeAt: '2026-10-20T00:00:00Z' })] } }, { view: 'deleted' });
  assert.doesNotMatch(del, /data-action="files-add"/);
  assert.match(del, /id="fl-q"/, 'the search field stays');
  const lib = await page({ facets: FACETS, images: { ok: true, items: [item()] } });
  assert.match(lib, /data-action="files-add"/);
});

test('U8C1-5 inspector: Collections row only when the read carries them; trash rides the action row', async () => {
  const withCol = await page({ facets: FACETS, images: { ok: true, items: [item({ collections: [{ id: 'c', name: 'Press <kit>' }] })] } }, { selectedId: 'f1' });
  assert.match(withCol, /<dt>Collections<\/dt><dd>Press &lt;kit&gt;<\/dd>/);
  const without = await page({ facets: FACETS, images: { ok: true, items: [item()] } }, { selectedId: 'f1' });
  assert.doesNotMatch(without, /<dt>Collections<\/dt>/, 'unknown is left out, never drawn as none');
  assert.match(without, /<div class="fl-in-nr"><p class="fl-in-n">cover\.png<\/p><button type="button" class="fl-in-del" data-action="file-delete" data-file-id="f1"/, 'delete sits beside the name');
  const actions = without.slice(without.indexOf('class="fl-in-a"'));
  assert.doesNotMatch(actions, /file-delete/, 'the action row holds Quick Look, Open, Show in Finder only');
});

test('U8C1-7 a failed fix removes is-leaving so the item comes back', async () => {
  globalThis.window = { api: { v2: { files: new Proxy({}, { get: () => async () => ({ ok: false, error: 'nope' }) }) } } };
  globalThis.document = { createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {}, remove() {}, setAttribute() {}, addEventListener() {} }), body: { appendChild() {} }, querySelector: () => null, getElementById: () => null };
  try {
    const { actions } = await import(url('screens/files/handlers.js'));
    const cls = new Set();
    const li = { classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c) } };
    const target = { tagName: 'BUTTON', dataset: { fileId: 'n1', owner: 'a1' }, closest: () => li };
    let reloads = 0;
    await actions['file-assign'](target, { _rerenderWithLoad: async () => { reloads += 1; } }, 'click');
    assert.equal(cls.has('is-leaving'), false, 'the item is visible again');
    assert.equal(reloads, 0, 'a failed write does not re-read');
  } finally {
    delete globalThis.window; delete globalThis.document;
  }
});
