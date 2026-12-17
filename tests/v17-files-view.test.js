'use strict';

// 1.7 U8 · Files library view + Files card (.sa-work/UI-17-BUILD-PLAN.md §2 U8).
// Pins: every name/tag/snippet is escaped (fixture names carry markup); a tile
// without a thumbnail shows the .ft badge (never a broken image); a Needs-
// attention fix calls files:correct (never updateItem); the release page mounts
// the Files card; delegated actions only (no inline handlers); the CSS answers
// to container width and keeps text at 12 px or larger.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

const EVIL = '<img src=x onerror=alert(1)>.png';
const item = (o = {}) => ({
  id: 'f1', displayName: 'cover.png', type: 'cover', accountId: 'a1', accountName: 'Elias <Thorne>', ownerScope: 'artist',
  family: 'image', mime: 'image/png', sizeBytes: 4_800_000, createdAt: '2026-09-29T10:00:00Z', tags: [], needsAttention: [], ...o,
});
const UI = { scope: 'artist', view: 'all', query: '', artists: [{ id: 'a1', name: 'Elias <Thorne>' }, { id: 'a2', name: 'Delia Marsh' }], activeArtistId: 'a1', orgName: 'Green Door Artists', nowMs: Date.parse('2026-10-01T12:00:00Z') };
const FACETS = { ok: true, total: 3, recentlyDeleted: 1, needsAttention: 1, byFamily: { image: 2, document: 1, import: 0 } };

async function page(data, ui = {}) {
  const A = await import(url('adapters/files/library-adapter.js'));
  const { renderFilesPage } = await import(url('screens/files/view.js'));
  return renderFilesPage(A.filesPageVM(data, { ...UI, ...ui }));
}

test('library: escaped names, tags and owners; tiles fall back to the .ft badge', async () => {
  const html = await page({
    facets: FACETS,
    attention: { ok: true, items: [item({ id: 'n1', displayName: EVIL, accountId: null, needsAttention: ['no-artist'] })] },
    images: { ok: true, items: [item({ id: 'i1', displayName: EVIL, tags: [{ id: 't', name: '<b>tag</b>' }] })] },
    docs: { ok: true, items: [item({ id: 'd1', displayName: '<script>x</script>.pdf', mime: 'application/pdf', family: 'document', tags: [{ id: 't', name: '<b>tag</b>' }] })] },
  });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<b>tag<\/b>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;\.png/);
  assert.match(html, /class="fl-cover fl-cover--badge"><span class="ft ft-png"/, 'no thumbnail = badge');
  assert.doesNotMatch(html, /\son[a-z]+="/i, 'no inline handlers (an escaped value never carries a quote)');
  assert.match(html, /<h1 class="fl-h1">Files<\/h1>/);
  assert.doesNotMatch(html, /fl-kicker/, 'U9: kicker removed');
  assert.match(html, /data-action="file-assign" data-file-id="n1" data-owner="a2"/);
  assert.match(html, /data-action="files-scope" data-scope="all"/);
});

test('empty library: one graphic, one line, one button; the rail shows no counts', async () => {
  const html = await page({ facets: { ok: true, total: 0, recentlyDeleted: 0, needsAttention: 0, byFamily: {} } });
  assert.match(html, /Drop files anywhere/);
  assert.doesNotMatch(html, /Nothing here yet/, 'U9: kicker removed');
  assert.equal((html.match(/class="btn primary" data-action="files-add"/g) || []).length, 1, 'one primary Add files');
  assert.doesNotMatch(html, /class="fl-sn">0</);
});

test('search and deleted render their own frames, escaped', async () => {
  const s = await page({ facets: FACETS, search: { ok: true, name: [item({ displayName: 'Liberty <rider>.pdf', mime: 'application/pdf', family: 'document' })],
    text: [item({ id: 'x2', displayName: 'm.eml', mime: 'message/rfc822', snippet: 'send <rider> now', ranges: [[5, 12]] })], tags: [], deletedCount: 1 } }, { query: 'rider' });
  assert.match(s, /In the name/);
  assert.match(s, /<mark>&lt;rider&gt;<\/mark>/);
  assert.match(s, /<b>2<\/b> matches/);
  assert.match(s, /Also 1 in Recently deleted/);
  const d = await page({ facets: FACETS, list: { ok: true, total: 1, sizeBytesSum: 1_100_000, items: [item({ id: 'z', deletedAt: '2026-09-03T00:00:00Z', purgeAt: '2026-10-03T00:00:00Z', wasOn: { label: 'Halloween <pianos>', day: '2026-10-31' } })] } }, { view: 'deleted' });
  assert.match(d, /<h1 class="fl-h1">Recently deleted<\/h1>/);
  assert.match(d, /Halloween &lt;pianos&gt; · Oct 31/);
  assert.match(d, /fl-delr is-soon/);
  assert.match(d, /data-action="files-purge"/);
});

test('a Needs-attention fix calls files:correct, never updateItem', async () => {
  const calls = [];
  globalThis.window = { api: { v2: { files: new Proxy({}, { get: (_t, k) => async (p) => { calls.push([k, p]); return k === 'correct' ? { ok: true } : { ok: false, code: 'X' }; } }) } } };
  try {
    const { actions } = await import(url('screens/files/handlers.js'));
    const ctx = { filesScope: 'artist', filesView: 'all', filesQuery: '', activeArtistId: 'a1', _rerenderWithLoad: async () => {} };
    await actions['file-assign']({ tagName: 'BUTTON', dataset: { fileId: 'n1', owner: 'a2' } }, ctx, 'click');
    await actions['file-assign']({ tagName: 'BUTTON', dataset: { fileId: 'n2', owner: 'org' } }, ctx, 'click');
    await actions['file-assign']({ tagName: 'SELECT', value: 'bio', dataset: { fileId: 'n3' } }, ctx, 'change');
    assert.deepEqual(calls.filter(([k]) => k === 'correct').map(([, p]) => p), [
      { id: 'n1', accountId: 'a2', ownerScope: 'artist' },
      { id: 'n2', accountId: null, ownerScope: 'org' },
      { id: 'n3', type: 'bio' },
    ]);
    assert.ok(!calls.some(([k]) => /update/i.test(k)));
  } finally {
    delete globalThis.window;
  }
});

test('Files card: escaped, drop target attributes, Bio slot button, Open in Files', async () => {
  const C = await import(url('adapters/files/card-adapter.js'));
  const { renderFilesCard } = await import(url('components/files-card.js'));
  const html = renderFilesCard(C.cardVM({ ok: true, count: 2, slots: [{ type: 'cover', count: 1 }, { type: 'bio', count: 0 }],
    items: [item({ id: 'c1', displayName: EVIL }), item({ id: 'd1', displayName: '<x>.pdf', mime: 'application/pdf', family: 'document' })] },
  { owner: 'release', id: 'r"1', label: 'Golden <Hour>' }));
  assert.doesNotMatch(html, /<img src=x|<x>/);
  assert.match(html, /data-drop-target="release" data-drop-id="r&quot;1"/);
  assert.match(html, /data-action="file-slot"[^>]*data-type="bio"/);
  assert.match(html, /data-action="files-open-in"/);
  assert.match(html, /Drop files on Golden &lt;Hour&gt;/);
  const empty = renderFilesCard(C.cardVM({ ok: true, count: 0, items: [], slots: [] }, { owner: 'event', id: 'e1', label: 'Folly Theater' }));
  assert.match(empty, /class="fc-well"/);
  assert.match(empty, /A rider, flyer or booking email/);
});

test('release page mounts the Files card above Placements; CSS uses container queries and no sub-12px text', () => {
  const pg = read('screens/music/release/page.js');
  assert.match(pg, /filesCardSlot\('release', m\.id, ctx, \{ label: m\.title \}\)/);
  assert.match(pg, /\$\{_files\(m, ctx\)\}\$\{_placements\(m\)\}/, 'design-17: Files sits directly above Placements');
  const css = read('styles/23-files.css');
  assert.match(css, /@container fl-main/);
  assert.match(css, /@container fl-page \(min-width: 1900px\)/);
  assert.doesNotMatch(css, /--fs-(meta|stamp|kicker)/);
  assert.doesNotMatch(css, /font-size:\s*(?:[0-9]|1[01])px/);
  assert.doesNotMatch(css, /@media \((?:min|max)-width/, 'container, not viewport');
});
