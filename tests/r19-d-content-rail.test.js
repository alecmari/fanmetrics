'use strict';

// tests/r19-d-content-rail.test.js — 1.9 Plan D, Content Task 12a: the Table
// and Calendar right rail, KEPT as it is (same width, same levels, same Enter
// and Back), with its pieces moved onto the kit: the host frame on the kit
// card, the Back control on the kit button, level 3's cover on the kit cover
// tile, the caption as a quote, each figure a kit stat in its number host
// with its source trigger, a missing figure the gap mark; level 1's figures on
// the kit stat; a missing level one kit banner line.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const ARTIST = 'artist-1';
const FACTS = {
  source: 'scrape', capturedAt: '2026-09-21T18:05:00.000Z',
  capturedBy: { peerId: 'peer-al', label: 'Studio Mac' },
  dataThrough: '2026-09-21', dataThroughBasis: 'read-day', precision: 'exact', basis: 'lifetime',
};

function row(o) {
  return {
    id: o.id, platform: o.pk || 'instagram', basePlatform: o.pk || 'instagram', postType: 'video', handle: 'artist',
    caption: 'caption' in o ? o.caption : `post ${o.id}`, captionMissing: false, groupId: null,
    publishedAt: `2026-09-${String(10 + o.id).padStart(2, '0')}T18:00:00.000Z`,
    url: `https://example.test/${o.id}`, coverUrl: null,
    likes: 'likes' in o ? o.likes : 10, comments: 'comments' in o ? o.comments : 3, views: 'views' in o ? o.views : 100,
    shares: 'shares' in o ? o.shares : 2, saves: 'saves' in o ? o.saves : 1,
    capturedAt: '2026-09-21T18:05:00.000Z', history: [], sourceFacts: o.facts === undefined ? FACTS : o.facts,
  };
}

let M;
test.before(async () => {
  M = {
    V: await import(url('screens', 'content', 'view.js')),
    R: await import(url('screens', 'content', 'rail.js')),
    PD: await import(url('screens', 'content', 'post-detail.js')),
    F: await import(url('screens', 'content', 'filters.js')),
    A: await import(url('adapters', 'content-adapter.js')),
    EV: await import(url('core', 'events.js')),
    LK: await import(url('core', 'list-keys.js')),
    MN: await import(url('core', 'markup-nodes.js')),
    SC: await import(url('adapters', '_shared', 'source-card.js')),
  };
  await import(url('screens', 'content', 'handlers.js'));
  await import(url('screens', 'content', 'table.js'));
  await import(url('screens', 'content', 'calendar.js'));
  await import(url('screens', 'content', 'posts.js'));
});

async function universe(rows) {
  const prev = global.window;
  global.window = {
    api: {
      v2: {
        postHistory: {
          load: async (_id, o) => ({
            accountId: ARTIST, total: rows.length, posts: (o.platform == null ? rows : []).slice(o.offset || 0, (o.offset || 0) + o.limit),
            aggregates: null, window: { anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: '2026-09-21' },
          }),
        },
        personas: { list: async () => ({ personas: [] }) },
      },
      accounts: { list: async () => ({ accounts: [], revision: 1 }) },
    },
  };
  const vm = await M.A.loadContentVM(ARTIST, { limit: 400 });
  if (prev === undefined) delete global.window; else global.window = prev;
  return vm;
}

const fsFor = (view) => ({ ...M.F.setWin(M.F.initContentFilters(), '90d'), view });
const ctxFor = (vm, view, extra = {}) => ({
  route: 'content', activeArtistId: ARTIST, collectRole: 'writer', editionRole: 'writer',
  contentUniverse: vm, contentFilters: fsFor(view), contentRail: M.R.initContentRail(), mediaCache: {}, ...extra,
});

test('the Table view keeps its right rail at level 1 beside the table, framed by the kit card', async () => {
  const vm = await universe([1, 2, 3, 4, 5].map((id) => row({ id })));
  const doc = new KitDocument();
  await mount(doc, M.V.renderContentView(vm, ctxFor(vm, 'table')));
  const rail = doc.querySelector('#content-side');
  assert.ok(rail, 'the rail host is drawn');
  assert.ok(rail.querySelector('.kit-card'), 'the host frame is the kit card');
  assert.ok(doc.querySelector('#content-tablepane'), 'beside the table');
  // Level 1: the result summary, its figures on the kit stat.
  const stats = rail.querySelectorAll('.kit-stat');
  assert.ok(stats.length >= 2, `level 1 draws its figures as kit stats (${stats.length})`);
  assert.match(rail.textContent, /Uploads in this result/);
  assert.equal(rail.querySelectorAll('.freshbig').length, 0, 'the old big number is gone');
});

test('the Calendar view keeps its rail, inside the same kit card frame', async () => {
  const vm = await universe([1, 2].map((id) => row({ id })));
  const doc = new KitDocument();
  await mount(doc, M.V.renderContentView(vm, ctxFor(vm, 'calendar')));
  assert.ok(doc.querySelector('#content-side .kit-card'));
});

test('Enter on a row still opens that post in the rail; Back walks one rung and returns focus to the row', async () => {
  const vm = await universe([row({ id: 4, caption: 'Tour starts Friday', views: 900 }), row({ id: 5 })]);
  const doc = new KitDocument();
  const restore = install(doc, { requestAnimationFrame: (fn) => fn() });
  try {
    const host = (await mount(doc, '<div id="app"></div>'))[0];
    const ctx = ctxFor(vm, 'table');
    ctx._render = () => {
      while (host.firstChild) host.removeChild(host.firstChild);
      for (const n of M.MN.nodesFromMarkup(M.V.renderContentView(vm, ctx), doc)) host.appendChild(n);
    };
    ctx._render();
    let pending = null;
    doc.addEventListener('click', (e) => {
      const t = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-action]') : null;
      if (!t) return;
      const fn = M.EV.getRegisteredAction(t.getAttribute('data-action'), 'content');
      if (fn) pending = fn(t, ctx, 'click');
    });
    M.LK.initListKeys(doc);
    const tr = doc.querySelector('#content-ptable tbody tr[data-peek-id="4"]');
    assert.ok(tr, 'the row for post 4');
    tr.focus();
    await doc.key('Enter');
    await pending;
    const side = doc.querySelector('#content-side');
    assert.match(side.textContent, /“Tour starts Friday”/, 'the caption, drawn as a quote');
    const back = side.querySelector('[data-action="rback"]');
    assert.ok(back, 'the Back control');
    assert.match(back.getAttribute('class'), /\bkit-btn\b/, 'on the kit button');
    assert.equal(doc.activeElement, back, 'focus moves to Back when the level opens');
    back.click();
    await pending;
    assert.equal(doc.activeElement.closest('[data-row]').getAttribute('data-peek-id'), '4', 'focus back on the row');
    assert.equal(doc.querySelector('#content-side [data-action="rback"]'), null, 'level 1 again');
  } finally {
    restore();
  }
});

test('Escape on the open post walks the same rung (the Back control is still found)', async () => {
  const src = require('node:fs').readFileSync(path.join(SOCIAL, 'screens', 'content', 'handlers.js'), 'utf8');
  assert.doesNotMatch(src, /#content-side \.railback/, 'no selector for the retired class');
  assert.equal(M.R.RAIL_TOP_FOCUS, '#content-side [data-action="rback"]');
});

test('rail figures carry a source and a gap stays a gap', async () => {
  const vm = await universe([row({ id: 4, views: 900, likes: null })]);
  const p = vm.posts.find((x) => x.postId === 4);
  const doc = new KitDocument();
  await mount(doc, M.PD.renderRailPost(p, vm, 'All posts', 'Back to the result summary', '', { activeArtistId: ARTIST, mediaCache: {} }));
  const views = doc.querySelector('[data-num="content:post:4:views"]');
  assert.ok(views, 'the views figure is a number host');
  assert.equal(views.getAttribute('data-num-value'), '900');
  assert.equal(views.getAttribute('data-num-account'), ARTIST, 'the number names its artist');
  assert.equal(views.getAttribute('data-num-src'), M.SC.sourceCardId('post', 4), 'the card the grid and table open');
  assert.ok(views.querySelector('.kit-stat'), 'a kit stat');
  assert.ok(views.querySelector('.kit-source-trigger[data-action="pop"]'), 'its source trigger');
  const gaps = doc.querySelectorAll('.kit-stat').filter((s) => s.querySelector('.kit-gap'));
  // Likes was not read; engagement is worked out from likes, so it is a gap
  // too. Nothing else is.
  assert.deepEqual(gaps.map((g) => g.querySelector('.kit-stat__label').textContent), ['Likes', 'Engagement'], 'one gap per missing figure, never 0');
  assert.equal(doc.querySelector('[data-num="content:post:4:likes"]'), null, 'a gap has no number menu');
  assert.match(gaps[0].querySelector('.kit-gap').getAttribute('aria-label'), /^No reading: /, 'the gap says why');
  assert.equal(doc.querySelectorAll('.misc').length, 0, 'the old figure cells are gone');
});

test('a figure from an upload with no reading facts has no source trigger, and still names its artist', async () => {
  const vm = await universe([row({ id: 6, views: 50, facts: null })]);
  const p = vm.posts.find((x) => x.postId === 6);
  const doc = new KitDocument();
  await mount(doc, M.PD.renderRailPost(p, vm, 'All posts', '', '', { activeArtistId: ARTIST, mediaCache: {} }));
  const views = doc.querySelector('[data-num="content:post:6:views"]');
  assert.equal(views.getAttribute('data-num-account'), ARTIST);
  assert.equal(views.querySelector('.kit-source-trigger'), null);
});

test('the cover is the kit cover tile and stays a resource reference', async () => {
  const COVER = 'https://cdn.example.test/c.jpg';
  const SA = 'sa-cover://abc123';
  const vm = await universe([row({ id: 4 })]);
  const p = { ...vm.posts[0], cover: COVER };
  const html = M.PD.postDetailBody(p, { [COVER]: SA });
  assert.match(html, /class="kit-cover kit-cover--lg kit-cover--art"/);
  assert.match(html, new RegExp(`<img class="kit-cover__img" src="${SA}"`));
});

test('a caption with markup is drawn as text inside the quote', async () => {
  const vm = await universe([row({ id: 4, caption: 'Tour <img src=x onerror=alert(1)> #live' })]);
  const doc = new KitDocument();
  await mount(doc, M.PD.renderRailPost(vm.posts[0], vm, 'All posts', '', '', { activeArtistId: ARTIST, mediaCache: {} }));
  assert.equal(doc.querySelector('img[src="x"]'), null);
  assert.match(doc.querySelector('.caption').textContent, /^“Tour <img src=x onerror=alert\(1\)> #live”$/);
});

test('an empty Table result: level 1 says so in one line, with no second action', async () => {
  const vm = await universe([row({ id: 1, views: 5 })]);
  const fs = { ...fsFor('table'), thMetric: 'views', thStep: 1000 };
  const T = await import(url('screens', 'content', 'table.js'));
  const html = T.renderTableRail({ fs, vm, rail: M.R.initContentRail(), ctx: { activeArtistId: ARTIST } });
  const doc = new KitDocument();
  await mount(doc, html);
  assert.match(doc.body.textContent, /No posts match these filters\./);
  assert.equal(doc.querySelectorAll('button').filter((b) => /Clear filters/.test(b.textContent)).length, 0, 'the table carries Clear filters');
});

test('the rail rules sit on the spacing and radius tokens', () => {
  const css = require('node:fs').readFileSync(path.join(SOCIAL, 'styles', '20-content.css'), 'utf8');
  const start = css.indexOf('/* ---------- the drill-down rail ---------- */');
  const end = css.indexOf('/* A pane whose renderer has not registered yet');
  assert.ok(start > 0 && end > start);
  const block = css.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '');
  const bad = [...block.matchAll(/(?:^|[;{\s])((?:padding|margin|gap|border-radius|row-gap|column-gap)[a-z-]*)\s*:\s*([^;}]*\d+px[^;}]*)/g)]
    .map((m) => `${m[1]}: ${m[2].trim()}`);
  assert.deepEqual(bad, [], 'spacing and radii come from --space-* and --r-*');
});

// Last in the file: it clears the level registry.
test('a missing level says so in one kit banner, without a dash in the copy', () => {
  M.R._clearRailLevelsForTesting();
  const html = M.R.renderContentRail(fsFor('table'), { posts: [] }, M.R.initContentRail(), {}, '');
  assert.match(html, /kit-banner/);
  assert.match(html, /This is a drawing gap in the app, not missing data\./);
  assert.doesNotMatch(html, /—/);
  assert.doesNotMatch(html, /renderer/, 'the rest of the old words are gone');
});
