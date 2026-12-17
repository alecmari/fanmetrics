'use strict';

// 1.7 U8 rev1 · the critic's repros as tests (.sa-work/UI-17-BUILD-PLAN.md §2 U8).
//   C1-01 search groups by WHY a file matched (name / tag / artist or release)
//         and the tag sentence is computed, never a fixed claim;
//   C1-02 arrow keys: after the repaint focus stays on the newly selected tile
//         (the app's focus restore keys on data-uid), so Right, Right moves 2;
//   C1-03 the Files card never hides images silently: "+N" per column count,
//         the summary from byFamily;
//   C1-04 Esc closes the slot picker; card document rows open on Enter / dblclick;
//   C1-05 the footer Delete now means all; one file only from a named button;
//         the inspector's own pick is marked (is-auto) so the page draws it;
//   C1-06 the deleted inspector carries artist, deleted by, removed after,
//         size, Was on, Quick Look;
//   C1-08..10 plurals, document type picks, attention counts from byReason.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

const item = (o = {}) => ({
  id: 'f1', displayName: 'cover.png', type: 'cover', accountId: 'a1', accountName: 'Elias Thorne', ownerScope: 'artist',
  family: 'image', mime: 'image/png', sizeBytes: 4_800_000, createdAt: '2026-09-29T10:00:00Z', tags: [], needsAttention: [], ...o,
});
const pdf = (o = {}) => item({ family: 'document', mime: 'application/pdf', type: 'rider', ...o });
const UI = { scope: 'all', view: 'all', query: '', artists: [{ id: 'a1', name: 'Elias Thorne' }, { id: 'a2', name: 'Delia Marsh' }], activeArtistId: 'a1', orgName: 'Green Door Artists', nowMs: Date.parse('2026-10-01T12:00:00Z') };
const FACETS = { ok: true, total: 6, recentlyDeleted: 1, needsAttention: 3, needsAttentionByReason: { 'no-artist': 2, 'no-type': 1 }, byFamily: { image: 3, document: 3, import: 0 } };

test('C1-01 an artist-name query lists the file under "Artist or release", not "In the name"', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const vm = A.searchVM({ ok: true, name: [pdf({ id: 'r1', displayName: 'Liberty Hall rider.pdf', accountName: 'Delia Marsh', matched: ['artist'] })], text: [], tags: [], deletedCount: 0 }, { q: 'Delia' });
  assert.equal(vm.name.length, 0);
  assert.equal(vm.other.length, 1);
  assert.deepEqual(vm.other[0].viaParts.filter((p) => p.hit).map((p) => p.text), ['Delia']);
  assert.equal(vm.total, 1);
  const { renderSearch } = await import(url('screens/files/search.js'));
  const html = renderSearch(vm);
  assert.doesNotMatch(html, /In the name/);
  assert.match(html, /Artist or release<span class="fl-n">1</);
});

test('C1-01 a tag-only file sits under Tagged and the tag sentence is computed', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const res = { ok: true, tags: [{ id: 'g', name: 'Riders', count: 2 }], text: [], deletedCount: 0, name: [
    pdf({ id: 'n1', displayName: 'Liberty Hall rider.pdf', matched: ['name', 'tag'], tags: [{ id: 'g', name: 'Riders' }] }),
    pdf({ id: 't1', displayName: 'Max_one_sheet.pdf', type: 'one_sheet', matched: ['tag'], tags: [{ id: 'g', name: 'Riders' }] }),
  ] };
  const vm = A.searchVM(res, { q: 'rider' });
  assert.deepEqual(vm.name.map((f) => f.id), ['n1']);
  assert.deepEqual(vm.tagged.map((f) => f.id), ['t1']);
  assert.equal(vm.total, 2);
  assert.equal(vm.tagNote, '1 file only by tag, under Tagged');
  const { renderSearch } = await import(url('screens/files/search.js'));
  const html = renderSearch(vm);
  assert.doesNotMatch(html, /The same files as In the name/);
  assert.match(html, /Tagged<span class="fl-n">1</);
  // The sentence "the same files" only when it is true.
  const same = A.searchVM({ ...res, name: [res.name[0]] }, { q: 'rider' });
  assert.equal(same.tagNote, 'The same files as In the name');
  const subset = A.searchVM({ ...res, name: [res.name[0], pdf({ id: 'n2', displayName: 'rider2.pdf', matched: ['name'] })] }, { q: 'rider' });
  assert.equal(subset.tagNote, 'Already listed in In the name');
});

// A tiny fake DOM, enough for the keyboard path: the tiles, the main column,
// and the app's own render cycle (snapshotFocus → new nodes → restoreFocus).
function fakePage(ids, actions, SK) {
  const doc = { activeElement: null };
  const body = { tagName: 'BODY' };
  const app = { contains: (el) => doc.nodes.includes(el) };
  const match = (node, sel) => {
    const pairs = [...sel.matchAll(/\[([\w-]+)="([^"]*)"\]/g)];
    return pairs.length > 0 && pairs.every(([, k, v]) => node.attrs[k] === v);
  };
  const grid = { kind: 'grid' };
  const main = {
    classList: { contains: (c) => c === 'fl-main' },
    querySelectorAll: () => doc.nodes,
    querySelector: (sel) => doc.nodes.find((n) => match(n, sel)) || null,
  };
  const ctx = { route: 'files', filesView: 'all', filesData: {} };
  const make = () => ids.map((id) => {
    const n = {
      tagName: 'BUTTON', id: '', offsetParent: {},
      attrs: { 'data-action': 'file-select', 'data-file-id': id, 'data-uid': id },
      dataset: { action: 'file-select', fileId: id, uid: id },
      hasAttribute: () => false,
      closest: (sel) => (/fl-grid/.test(sel) ? grid : /fl-main/.test(sel) ? main : /data-file-id/.test(sel) ? n : null),
      focus() { doc.activeElement = n; },
      click() { actions['file-select'](n, ctx, 'click'); },
    };
    return n;
  });
  doc.nodes = make();
  doc.getElementById = (id) => (id === 'app' ? app : null);
  doc.querySelector = (sel) => (sel === '.fl-main' ? main : doc.nodes.find((n) => match(n, sel)) || null);
  doc.querySelectorAll = () => [];
  ctx._render = () => {
    const snap = SK.snapshotFocus(doc);
    doc.nodes = make(); // the repaint replaces every node
    doc.activeElement = body;
    SK.restoreFocus(snap, doc);
  };
  return { doc, ctx };
}

test('C1-02 Right, Right from tile 2 lands focus and selection on tile 4', async () => {
  globalThis.CSS = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  globalThis.window = { api: { v2: { files: new Proxy({}, { get: () => async () => ({ ok: false }) }) } } };
  globalThis.getComputedStyle = () => ({ gridTemplateColumns: '1fr 1fr 1fr 1fr' });
  try {
    const SK = await import(url('core/scroll-keeper.js'));
    const { actions } = await import(url('screens/files/handlers.js'));
    const { onFilesKeydown } = await import(url('screens/files/index.js'));
    const { doc, ctx } = fakePage(['t0', 't1', 't2', 't3', 't4', 't5'], actions, SK);
    globalThis.document = doc;
    doc.nodes[2].focus();
    const key = (k) => onFilesKeydown({ key: k, preventDefault() {}, stopPropagation() {} });
    key('ArrowRight');
    assert.equal(doc.activeElement && doc.activeElement.dataset.fileId, 't3');
    key('ArrowRight');
    assert.equal(ctx.filesSelectedId, 't4');
    assert.equal(doc.activeElement && doc.activeElement.dataset.fileId, 't4', 'focus follows the selection after the repaint');
    key('ArrowLeft');
    assert.equal(doc.activeElement.dataset.fileId, 't3');
    // The app's focus restore keys on data-uid (not the first file-select on the page).
    assert.equal(SK.stableSelectorFor(doc.activeElement), '[data-action="file-select"][data-uid="t3"]');
  } finally {
    delete globalThis.document; delete globalThis.window; delete globalThis.getComputedStyle; delete globalThis.CSS;
  }
});

test('C1-02 every file-select control carries data-uid', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const { renderFilesPage } = await import(url('screens/files/view.js'));
  const html = renderFilesPage(A.filesPageVM({ facets: FACETS, images: { ok: true, items: [item({ id: 'i1' })] }, docs: { ok: true, items: [pdf({ id: 'd1' })] } }, UI));
  const sel = html.match(/data-action="file-select"[^>]*>/g) || [];
  assert.ok(sel.length >= 2);
  for (const s of sel) assert.match(s, /data-uid="/);
});

test('C1-03 a card with 6 images draws "+N" at every column count; summary from byFamily', async () => {
  const C = await import(url('adapters/files/card-adapter.js'));
  const { renderFilesCard } = await import(url('components/files-card.js'));
  const imgs = [1, 2, 3, 4, 5, 6].map((n) => item({ id: `i${n}` }));
  const vm = C.cardVM({ ok: true, count: 7, byFamily: { image: 6, document: 1, import: 0 }, slots: [], items: [...imgs, pdf({ id: 'd1' })] }, { owner: 'release', id: 'r1' });
  assert.equal(vm.summary, '6 images · 1 document');
  assert.deepEqual(vm.fit[3], { shown: 2, more: 4 });
  assert.deepEqual(vm.fit[4], { shown: 3, more: 3 });
  assert.deepEqual(vm.fit[6], { shown: 6, more: 0 }, 'six fit in six columns');
  for (const c of [3, 4, 6]) assert.equal(vm.fit[c].shown + vm.fit[c].more, 6);
  const html = renderFilesCard(vm);
  assert.match(html, /fc-img--more fc-m3"[\s\S]*?\+4/);
  assert.match(html, /fc-img--more fc-m4"[\s\S]*?\+3/);
  assert.doesNotMatch(html, /fc-m6/);
  // A truncated read: the summary still counts every image on the card.
  const cut = C.cardVM({ ok: true, count: 20, byFamily: { image: 15, document: 5, import: 0 }, slots: [], items: imgs }, { owner: 'release', id: 'r1' });
  assert.equal(cut.summary, '15 images · 5 documents');
  assert.deepEqual(cut.fit[6], { shown: 5, more: 10 });
  assert.equal(cut.docsHidden, 5);
  assert.match(renderFilesCard(cut), /5 more documents in Files/);
});

test('C1-04 Esc closes the slot picker; card document rows open', async () => {
  globalThis.window = { api: { v2: { files: new Proxy({}, { get: () => async () => ({ ok: true, items: [] }) }) } } };
  globalThis.document = { activeElement: null, querySelector: () => null };
  try {
    const C = await import(url('adapters/files/card-adapter.js'));
    const { actions } = await import(url('screens/files/handlers.js'));
    const { onFilesKeydown } = await import(url('screens/files/index.js'));
    let paints = 0;
    const ctx = { _render: () => { paints += 1; }, workspace: { artists: [] } };
    await actions['file-slot']({ dataset: { owner: 'release', ownerId: 'r1', type: 'bio' } }, ctx, 'click');
    assert.ok(C.slotPick(), 'the picker is open');
    let stopped = false;
    onFilesKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true; } });
    assert.equal(C.slotPick(), null, 'Esc closed it');
    assert.ok(stopped && paints >= 2);
    const { renderFilesCard } = await import(url('components/files-card.js'));
    const html = renderFilesCard(C.cardVM({ ok: true, count: 1, slots: [], items: [pdf({ id: 'd1' })] }, { owner: 'release', id: 'r1' }));
    assert.match(html, /class="fc-row-b"[^>]*data-file-open[^>]*data-file-drag/);
  } finally {
    delete globalThis.window; delete globalThis.document;
  }
});

test('C1-05 the footer purges all; one file only from a button that names it', async () => {
  const calls = [];
  globalThis.window = { api: { v2: { files: new Proxy({}, { get: (_t, k) => async (p) => { calls.push([k, p]); return { ok: true }; } }) } } };
  try {
    const { actions, __setConfirmForTest } = await import(url('screens/files/handlers.js'));
    const rows = [item({ id: 'a' }), item({ id: 'b' })];
    const ctx = { filesSelectedId: 'a', filesData: { list: { ok: true, items: rows } }, _rerenderWithLoad: async () => {} };
    const asks = [];
    __setConfirmForTest(async (o) => { asks.push(o.title); return true; });
    await actions['files-purge']({ dataset: {} }, ctx, 'click');
    assert.deepEqual(calls.filter(([k]) => k === 'purgeNow').pop()[1].ids, ['a', 'b'], 'a selected row does not narrow the footer');
    await actions['files-purge']({ dataset: { fileId: 'b' } }, ctx, 'click');
    assert.deepEqual(calls.filter(([k]) => k === 'purgeNow').pop()[1].ids, ['b']);
    assert.equal(asks.length, 4, 'each purge asks twice');
    assert.match(asks[2], /“b\.png”|“cover\.png”/);
    __setConfirmForTest(null);
  } finally {
    delete globalThis.window;
  }
});

test('C1-05/06 deleted page: footer says all; the inspector names the file and carries the mock fields', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const { renderFilesPage } = await import(url('screens/files/view.js'));
  const del = (o) => item({ deletedAt: '2026-09-12T12:00:00Z', purgeAt: '2026-10-12T12:00:00Z', ...o });
  const vm = A.filesPageVM({ facets: FACETS, list: { ok: true, total: 2, sizeBytesSum: 2_000, items: [
    del({ id: 'x1', displayName: 'old_logo_small.png', deletedBy: 'Zoe <Q>', releaseId: 'r9', releaseTitle: 'Gilded Hour', wasOn: { label: 'Gilded Hour', day: null } }),
    del({ id: 'x2', displayName: 'b.png', purgeAt: '2026-10-20T00:00:00Z' }),
  ] } }, { ...UI, view: 'deleted' });
  assert.equal(vm.selected.id, 'x1');
  assert.equal(vm.selected.auto, true, 'the inspector’s own pick is marked');
  const html = renderFilesPage(vm);
  assert.match(html, /fl-delr[^"]*is-auto/);
  assert.match(html, /data-action="files-purge">Delete all now…/);
  assert.match(html, /data-action="files-purge" data-file-id="x1"/);
  assert.match(html, /<dt>Deleted<\/dt><dd>Sep 12 by Zoe &lt;Q&gt;<\/dd>/);
  assert.match(html, /<dt>Removed after<\/dt>/);
  assert.match(html, /11 days left/);
  assert.match(html, /<dt>Size<\/dt>/);
  assert.match(html, /Was on<\/p><button type="button" class="fl-used-r" data-action="open-release" data-release-id="r9"/);
  assert.match(html, /aria-label="Deleted file"[\s\S]*data-action="file-quicklook" data-file-id="x1"/);
});

test('C1-07 search selects its first result for the wide inspector; a collection scope appears', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const vm = A.filesPageVM({ facets: FACETS, collections: { ok: true, collections: [{ id: 'c1', name: 'Tour <2026>', children: [] }] },
    search: { ok: true, name: [pdf({ id: 'n1', displayName: 'rider.pdf', matched: ['name'] })], text: [], tags: [], deletedCount: 0 } },
  { ...UI, query: 'rider', searchFrom: 'col:c1', searchIn: 'col' });
  assert.equal(vm.selected.id, 'n1');
  assert.deepEqual(vm.searchScope, { id: 'c1', name: 'Tour <2026>', on: true });
  const { renderFilesPage } = await import(url('screens/files/view.js'));
  const html = renderFilesPage(vm);
  assert.match(html, /data-action="files-search-in" data-in="col" aria-pressed="true">Tour &lt;2026&gt;/);
  assert.match(html, /aria-label="File details"/);
});

test('C1-08 slot picker plurals; C1-09 a PDF is offered document types first', async () => {
  const C = await import(url('adapters/files/card-adapter.js'));
  const vm = C.cardVM({ ok: true, count: 0, items: [], slots: [{ type: 'press', count: 0 }, { type: 'one_sheet', count: 0 }, { type: 'bio', count: 0 }] }, { owner: 'release', id: 'r1' });
  assert.deepEqual(vm.slots.map((s) => s.plural), ['press files', 'one-sheets', 'bios']);
  C.setSlotPick({ owner: 'release', id: 'r1', type: 'press', artistName: 'Elias Thorne', items: [] });
  const { renderFilesCard } = await import(url('components/files-card.js'));
  assert.match(renderFilesCard(vm), /Elias Thorne’s press files/);
  assert.doesNotMatch(renderFilesCard(vm), /presss/);
  C.setSlotPick(null);
  const A = await import(url('adapters/files/library-adapter.js'));
  const at = A.attentionVM([pdf({ id: 'p', displayName: 'invoicegpj.pdf', type: null, needsAttention: ['low-confidence'] }),
    pdf({ id: 'q', displayName: 'Delia_rider_2026.pdf', type: null, needsAttention: ['no-type'] })], { artists: [] });
  const low = at.groups.find((g) => g.reason === 'low-confidence').items[0];
  assert.deepEqual(low.picks.map((p) => p.value), ['one_sheet', 'press', 'bio', 'rider']);
  assert.ok(low.more.some((o) => o.value === 'cover'), 'image types stay behind ▾');
  const rider = at.groups.find((g) => g.reason === 'no-type').items[0];
  assert.equal(rider.picks.find((p) => p.suggested).value, 'rider');
});

test('C1-10 attention group counts come from needsAttentionByReason; a file sits in each of its groups', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const at = A.attentionVM([item({ id: 'n1', accountId: null, type: null, needsAttention: ['no-artist', 'no-type'] })],
    { artists: [{ id: 'a1', name: 'Elias Thorne' }], total: 14, byReason: { 'no-artist': 12, 'no-type': 5 } });
  assert.deepEqual(at.groups.map((g) => [g.reason, g.count, g.items.length, g.hidden]), [['no-artist', 12, 1, 11], ['no-type', 5, 1, 4]]);
  assert.equal(at.count, 14);
  const { renderAttention } = await import(url('screens/files/grid.js'));
  assert.match(renderAttention(at), /11 more in Needs attention/);
});
