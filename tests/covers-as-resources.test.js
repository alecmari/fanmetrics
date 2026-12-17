'use strict';

// tests/covers-as-resources.test.js — 154-6 A1, renderer half.
//
// THE DEFECT. Post covers arrived as full-resolution base64 data URIs and were
// inlined into the rendered HTML: 10.5 MB of Content-route HTML per render,
// 79.7 MP decoded for 3.1 MP displayed. Worse, EVERY resolving cover armed an
// 80 ms debounce that ran a full app render — 30 rebuilds and 13.6 s of
// main-thread work in 30 s of IDLE time on Content.
//
// What this pins:
//   (a) the Content route's HTML carries NO `data:` URI once covers resolve —
//       every cover is a `sa-cover://<sha1>` resource reference instead;
//   (b) a resolving cover patches the waiting node DIRECTLY (cover-slots.js),
//       and app.js no longer has a cover timer that calls render() at all;
//   (b') the slot registry is dropped by each render and by each patch, so it
//       cannot outlive the DOM it describes.
//
// ESM dynamic-import + node:test conventions of tests/content-posts-cover-error.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (...p) => 'file://' + path.join(ROOT, ...p);

const COVER_URL = 'https://cdn.example/cover.jpg';
const SA_COVER = `sa-cover://${'a'.repeat(40)}`;

function baseFs() {
  return { persona: 'all', plats: [], accts: [], rangeDays: 0 };
}
function basePost(overrides = {}) {
  return {
    id: 1, hasMetrics: true, cover: COVER_URL, caption: 'a real post',
    pk: 'ig:artist', bp: 'instagram', views: 1200, likes: 40, comments: 3,
    d: '2026-01-01', ...overrides,
  };
}

// ── (a) no data: URIs in the Content route's HTML ──────────────────────────

// 2026-09-25 optimize-16 w2a1i: the 1.6 Content grid (unit 2.2) replaced
// renderPostsRail with renderPostsWorkspace over the content universe; the
// same rule is pinned on its cards (fixture: tests/opt-w2-u22-fixture.cjs,
// whose Instagram reel cover is https://cdn.example/ig.jpg).
const U22_COVER = 'https://cdn.example/ig.jpg';
async function workspaceHtml(cacheValue) {
  const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');
  const posts = await import(url('renderer', 'social', 'screens', 'content', 'posts.js'));
  const F = await import(url('renderer', 'social', 'screens', 'content', 'filters.js'));
  const vm = await contentUniverseFixture();
  return posts.renderPostsWorkspace({ fs: F.initContentFilters(), vm, ctx: { activeArtistId: 'artist-1', mediaCache: { [U22_COVER]: cacheValue } } });
}

test('154-6 A1 (a): the Content card grid emits a sa-cover:// reference, never a data: URI', async () => {
  const html = await workspaceHtml(SA_COVER);
  assert.match(html, new RegExp(`<img class="ctnt-card__img" src="${SA_COVER}"`));
  assert.ok(!/src="data:/.test(html), 'no inlined image payload in the rendered HTML');
  assert.match(html, /loading="lazy"/, 'the cover is fetched lazily by the image loader');
});

test('154-6 A1 (a): the Content table row emits a sa-cover:// reference, never a data: URI', async () => {
  const mod = await import(url('renderer', 'social', 'screens', 'content', 'table.js'));
  const vm = { posts: [basePost()], handles: { 'ig:artist': '@artist' } };
  const html = mod.renderContentTable({
    fs: baseFs(), vm, ctx: { contentOpenId: null, mediaCache: { [COVER_URL]: SA_COVER } },
  });
  assert.match(html, new RegExp(`<img src="${SA_COVER}"`));
  assert.ok(!/src="data:/.test(html), 'no inlined image payload in the rendered HTML');
});

test('154-6 A1 (a): the Content post detail emits a sa-cover:// reference, never a data: URI', async () => {
  const { postDetailBody } = await import(url('renderer', 'social', 'screens', 'content', 'post-detail.js'));
  const html = postDetailBody(basePost(), { [COVER_URL]: SA_COVER });
  // 1.9 Plan D Content Task 12a: the detail's cover is the kit cover tile.
  assert.match(html, new RegExp(`<img class="kit-cover__img" src="${SA_COVER}"`));
  assert.ok(!/src="data:/.test(html));
});

test('154-6 A1 (a): a data: cover (a manual upload) still renders inline — the fallback is intact', async () => {
  const html = await workspaceHtml('data:image/png;base64,AAAA');
  assert.match(html, /src="data:image\/png;base64,AAAA"/);
});

// ── (b) a resolving cover patches its own node — no render ─────────────────

// The smallest DOM the patch actually uses: querySelector by attribute and an
// outerHTML setter. Nothing else is touched, which is the point.
function fakeDoc() {
  const nodes = new Map();
  return {
    nodes,
    add(id) {
      const node = { id, outerHTML: `<span data-cover-slot="${id}"></span>`, replaced: 0 };
      Object.defineProperty(node, 'outerHTML', {
        get() { return this._html; },
        set(v) { this._html = v; this.replaced += 1; },
      });
      node._html = `<span data-cover-slot="${id}"></span>`;
      nodes.set(id, node);
      return node;
    },
    querySelector(sel) {
      const m = /\[data-cover-slot="([^"]+)"\]/.exec(sel);
      return (m && nodes.get(m[1])) || null;
    },
  };
}

async function freshSlots() {
  // A cache-busted import per test: the registry is module state.
  return import(`${url('renderer', 'social', 'cover-slots.js')}?t=${Math.random()}`);
}

test('154-6 A1 (b): an in-flight cover fragment is tagged, and resolving it repaints THAT node only', async () => {
  const { coverSlot, patchCoverSlots, coverSlotCount } = await freshSlots();
  const cache = {};
  let phase = 'pending';
  const html = coverSlot(COVER_URL, () => (phase === 'pending'
    ? '<span class="ph"></span>'
    : `<img src="${SA_COVER}" alt="">`), cache);
  assert.match(html, /^<span data-cover-slot="cs\d+" class="ph">/, 'the fragment root carries the slot id');
  assert.equal(coverSlotCount(), 1);

  const id = /data-cover-slot="(cs\d+)"/.exec(html)[1];
  const doc = fakeDoc();
  const node = doc.add(id);

  phase = 'resolved';
  cache[COVER_URL] = SA_COVER;
  const patched = patchCoverSlots(COVER_URL, doc);
  assert.equal(patched, 1, 'exactly one node repainted');
  assert.equal(node.replaced, 1);
  assert.equal(node.outerHTML, `<img src="${SA_COVER}" alt="">`);
  assert.equal(coverSlotCount(), 0, 'a settled slot is dropped — the registry cannot grow without bound');
});

test('154-6 A1 (b): a cover that is already settled is NOT tagged (its markup is untouched)', async () => {
  const { coverSlot, coverSlotCount } = await freshSlots();
  const resolved = coverSlot(COVER_URL, () => `<img src="${SA_COVER}" alt="">`, { [COVER_URL]: SA_COVER });
  assert.equal(resolved, `<img src="${SA_COVER}" alt="">`);
  const failed = coverSlot(COVER_URL, () => '<span class="failed"></span>', { [COVER_URL]: 'error' });
  assert.equal(failed, '<span class="failed"></span>');
  const inline = coverSlot('data:image/png;base64,AAAA', () => '<img src="data:image/png;base64,AAAA">', {});
  assert.equal(inline, '<img src="data:image/png;base64,AAAA">');
  assert.equal(coverSlotCount(), 0);
});

test('154-6 A1 (b): patching another URL, or a node that is gone, touches nothing', async () => {
  const { coverSlot, patchCoverSlots, coverSlotCount } = await freshSlots();
  const html = coverSlot(COVER_URL, () => '<span class="ph"></span>', {});
  const id = /data-cover-slot="(cs\d+)"/.exec(html)[1];
  const doc = fakeDoc();
  const node = doc.add(id);

  assert.equal(patchCoverSlots('https://cdn.example/other.jpg', doc), 0, 'a different cover repaints nothing');
  assert.equal(node.replaced, 0);

  doc.nodes.delete(id); // the route moved on
  assert.equal(patchCoverSlots(COVER_URL, doc), 0);
  assert.equal(coverSlotCount(), 0, 'the orphaned slot was dropped');
});

test('154-6 A1 (b): resetCoverSlots drops the registry for the DOM a render is replacing', async () => {
  const { coverSlot, resetCoverSlots, coverSlotCount } = await freshSlots();
  coverSlot(COVER_URL, () => '<span class="ph"></span>', {});
  coverSlot('https://cdn.example/b.jpg', () => '<span class="ph"></span>', {});
  assert.equal(coverSlotCount(), 2);
  resetCoverSlots();
  assert.equal(coverSlotCount(), 0);
});

test('154-6 A1 (b): app.js resolves covers into slot patches, with no render timer left', () => {
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
  // 154-4/154-6 B1 added `pruneDetachedCoverSlots` to the same import: under
  // the region split a blanket `resetCoverSlots()` per render would ORPHAN a
  // slot in a region that did not re-render (the chrome's campaign-strip cover
  // during a route-only commit), so the drop became exact and moved to AFTER
  // the commits. `resetCoverSlots` survives for the boot/loading path, which
  // still owns `#app` wholesale.
  assert.match(app, /import \{ resetCoverSlots, pruneDetachedCoverSlots, patchCoverSlots \} from '\.\/cover-slots\.js';/);
  assert.match(app, /pruneDetachedCoverSlots\(\);/, 'the prune runs after the region commits');
  assert.doesNotMatch(app, /^\s*resetCoverSlots\(\);\n\s*ensureCovers\(/m,
    'and the old per-render blanket reset before ensureCovers is gone');
  assert.match(app, /\.finally\(\(\) => \{ patchCoverSlots\(url\); \}\)/,
    'the cover fetch patches its slot instead of scheduling a render');
  // (the name survives ONLY in the comment that records why it went)
  assert.doesNotMatch(app, /_coverRerenderTimer\s*=/, 'the cover render debounce is gone entirely');
  assert.doesNotMatch(app, /_coverRerenderTick/, 'and so is the guarded tick it used to schedule');
  assert.match(app, /const resolved = \(res && \(res\.coverUrl \|\| res\.dataUrl\)\) \|\| null;/,
    'the resource reference is preferred over the inline payload');
});

test('154-6 A1: the media:cover handler answers with the resource reference and a DOWNSCALED fallback', () => {
  const handlers = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  assert.match(handlers, /coverProtocol\.coverUrlFor\(key\)/, 'the reply carries sa-cover://<sha1>');
  assert.match(handlers, /coverProtocol\.downscaleCoverBuffer\(/, 'the bytes are downscaled at fetch time');
  assert.match(handlers, /coverProtocol\.writeSmallCover\(/, 'and the small variant is cached separately');
  assert.doesNotMatch(handlers, /require\('sharp'\)/, 'sharp is not a dependency of this app');
  // The verbatim original still goes to cover-cache/<sha1> for the export
  // surfaces, exactly as before.
  assert.match(handlers, /const cacheFile = path\.join\(cacheDir, key\);/);
});

test('154-6 A1: the renderer CSP admits the cover scheme and nothing else new', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
  assert.match(html, /img-src 'self' data: sa-cover:;/);
  assert.match(html, /connect-src 'none';/, 'the rest of the policy is unchanged');
  assert.match(html, /object-src 'none';/);
});
