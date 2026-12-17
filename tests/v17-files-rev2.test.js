'use strict';

// 1.7 U8 rev 2 · live-check fixes (.sa-work/UI-17-BUILD-PLAN.md §2 U8).
// 1. An artist scope also offers the library's no-artist files in Needs
//    attention (mock: "3 files need attention" under Elias Thorne with a
//    Elias · Delia · All picker): widenAttention, never double counting.
// 2. The grid/list switch beside the cover-size slider (mock toolbar): list
//    shows image rows with real thumbnails, every name escaped.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

const EVIL = '<img src=x onerror=alert(1)>.png';
const item = (o = {}) => ({
  id: 'f1', displayName: 'cover.png', type: 'cover', accountId: 'a1', accountName: 'Elias Thorne', ownerScope: 'artist',
  family: 'image', mime: 'image/png', sizeBytes: 4_800_000, createdAt: '2026-09-29T10:00:00Z', tags: [], needsAttention: [], ...o,
});
const UI = { scope: 'artist', view: 'all', query: '', artists: [{ id: 'a1', name: 'Elias Thorne' }, { id: 'a2', name: 'Delia Marsh' }], activeArtistId: 'a1', orgName: 'Green Door Artists', nowMs: Date.parse('2026-10-01T12:00:00Z') };

test('widenAttention adds no-artist files to an artist scope, counts once', async () => {
  const { widenAttention } = await import(url('adapters/files/library-adapter.js'));
  const facets = { ok: true, total: 5, needsAttention: 1, needsAttentionByReason: { 'no-type': 1 } };
  const allFacets = { ok: true, needsAttention: 4, needsAttentionByReason: { 'no-artist': 2, 'no-type': 2 } };
  const list = { ok: true, total: 1, items: [item({ id: 'mine', needsAttention: ['no-type'] })] };
  const allList = { ok: true, items: [
    item({ id: 'u1', accountId: null, ownerScope: 'artist', needsAttention: ['no-artist'] }),
    item({ id: 'k1', accountId: 'a2', needsAttention: ['no-type'] }), // Delia's: never shown under Elias
    item({ id: 'mine', needsAttention: ['no-type'] }),
    item({ id: 'u2', accountId: null, needsAttention: ['no-artist', 'no-type'] }),
  ] };
  const w = widenAttention({ facets, allFacets, list, allList });
  assert.equal(w.facets.needsAttention, 3);
  assert.deepEqual(w.facets.needsAttentionByReason, { 'no-type': 1, 'no-artist': 2 });
  assert.deepEqual(w.list.items.map((i) => i.id), ['u1', 'u2', 'mine']);
  assert.equal(w.list.total, 3);
  // inputs untouched
  assert.equal(facets.needsAttention, 1);
  assert.equal(list.items.length, 1);
});

test('widenAttention is a no-op without unscoped answers or with failed reads', async () => {
  const { widenAttention } = await import(url('adapters/files/library-adapter.js'));
  const facets = { ok: true, needsAttention: 1, needsAttentionByReason: {} };
  const list = { ok: true, total: 0, items: [] };
  assert.equal(widenAttention({ facets, list }).facets, facets);
  assert.equal(widenAttention({ facets, list }).list, list);
  const bad = { ok: false, code: 'E_NOT_READY' };
  assert.equal(widenAttention({ facets, allFacets: bad, list, allList: bad }).facets, facets);
  assert.equal(widenAttention({ facets: bad, allFacets: { ok: true, needsAttentionByReason: { 'no-artist': 3 } } }).facets, bad);
});

test('the Files loader asks the unscoped reads only for an artist scope', () => {
  const src = read('screens/files/handlers.js');
  assert.match(src, /scoped \? callFiles\('facets', \{\}\) : null/);
  assert.match(src, /widenAttention\(/);
});

test('grid/list switch: covers by default, rows with thumbnails in list, names escaped', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const { renderFilesPage } = await import(url('screens/files/view.js'));
  const data = {
    facets: { ok: true, total: 1, recentlyDeleted: 0, needsAttention: 0, byFamily: { image: 1, document: 0, import: 0 } },
    images: { ok: true, total: 1, items: [item({ displayName: EVIL })] },
    docs: { ok: true, total: 0, items: [] },
    attention: { ok: true, items: [] },
  };
  const vmG = A.filesPageVM(data, { ...UI, thumbs: { f1: 'data:image/jpeg;base64,AAAA' } });
  vmG.layout = 'grid';
  const g = renderFilesPage(vmG);
  assert.match(g, /data-action="files-layout" data-layout="grid" aria-pressed="true"/);
  assert.match(g, /class="fl-grid/);
  assert.match(g, /data-action="files-zoom"/);
  const vmL = A.filesPageVM(data, { ...UI, thumbs: { f1: 'data:image/jpeg;base64,AAAA' } });
  vmL.layout = 'list';
  const l = renderFilesPage(vmL);
  assert.match(l, /data-layout="list" aria-pressed="true"/);
  assert.doesNotMatch(l, /class="fl-grid/);
  assert.doesNotMatch(l, /data-action="files-zoom"/, 'the cover-size slider hides in list');
  assert.match(l, /aria-label="Covers and photos"/);
  assert.match(l, /class="fl-dthumb"><img src="data:image\/jpeg;base64,AAAA"/);
  assert.ok(!l.includes(EVIL) && !g.includes(EVIL), 'file names escaped');
});

test('files-layout action repaints without a reload; state seeds grid', async () => {
  const idx = read('screens/files/index.js');
  assert.match(idx, /filesLayout: 'grid'/);
  const src = read('screens/files/handlers.js');
  assert.match(src, /'files-layout': \(target, ctx, t\) => \{[\s\S]*?ctx\.filesLayout = l;[\s\S]*?return _repaint\(ctx\);/);
  const css = read('styles/23-files.css');
  assert.match(css, /\.fl-lay \{/);
  assert.match(css, /\.fl-dthumb \{/);
});
