'use strict';

// tests/r19-d-content-table.test.js — 1.9 Plan D, Content Task 12: the Table
// view on the kit table (K12). Headers are real buttons inside th[aria-sort];
// both directions work; a missing figure sorts last in both directions and
// the sort is stable; the caption states an order no header owns; the rows are
// one keyboard list with Peek; a null figure is the gap mark with no number
// menu; every number names its artist; the first cell is a button naming the
// post by its caption; no rows is one line and one action; after a sort the
// focus returns to the header that was pressed (scroll-keeper).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let T; let F; let A; let SC; let EV; let SK;
test.before(async () => {
  T = await import(url('screens', 'content', 'table.js'));
  F = await import(url('screens', 'content', 'filters.js'));
  A = await import(url('adapters', 'content-adapter.js'));
  SC = await import(url('adapters', '_shared', 'source-card.js'));
  await import(url('screens', 'content', 'handlers.js'));
  EV = await import(url('core', 'events.js'));
  SK = await import(url('core', 'scroll-keeper.js'));
});
test.afterEach(() => { delete global.window; });

const FACTS = {
  source: 'scrape', capturedAt: '2026-09-21T18:05:00.000Z',
  capturedBy: { peerId: 'peer-al', label: 'Studio Mac' },
  dataThrough: '2026-09-21', dataThroughBasis: 'read-day', precision: 'exact', basis: 'lifetime',
};

function row(o) {
  return {
    id: o.id, platform: o.pk || 'instagram', basePlatform: o.pk || 'instagram', postType: 'video', handle: 'artist',
    caption: 'caption' in o ? o.caption : `post ${o.id}`, captionMissing: false, groupId: null,
    publishedAt: o.at || `2026-09-${String(20 - (o.id % 15)).padStart(2, '0')}T18:00:00.000Z`,
    url: `https://example.test/${o.id}`, coverUrl: null,
    likes: 'likes' in o ? o.likes : 10, comments: 1, views: 'views' in o ? o.views : 100, shares: null, saves: null,
    capturedAt: '2026-09-21T18:05:00.000Z', history: [],
  };
}

async function universe(rows) {
  global.window = {
    api: {
      v2: {
        postHistory: {
          load: async (_id, o) => ({
            accountId: 'artist-1', total: rows.length, posts: (o.platform == null ? rows : []).slice(o.offset || 0, (o.offset || 0) + o.limit),
            aggregates: null, window: { anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: '2026-09-21' },
          }),
        },
        personas: { list: async () => ({ personas: [] }) },
      },
      accounts: { list: async () => ({ accounts: [], revision: 1 }) },
    },
  };
  const vm = await A.loadContentVM('artist-1', { limit: 400 });
  delete global.window;
  return vm;
}

const fsWith = (o = {}) => ({ ...F.setWin(F.initContentFilters(), '90d'), view: 'table', ...o });
const html = (vm, fs, ctx = {}) => T.renderContentTable({ fs, vm, rail: null, ctx: { activeArtistId: 'artist-1', mediaCache: {}, ...ctx } });
async function dom(h) { const doc = new KitDocument(); await mount(doc, h); return doc; }
const rowIds = (doc) => doc.querySelectorAll('#content-ptable tbody tr[data-row]').map((tr) => tr.getAttribute('data-peek-id'));
const sort = (ctx, key) => EV.getRegisteredAction('sort', 'content')({ dataset: { sortKey: key } }, ctx, 'click');

test('headers are buttons inside th[aria-sort]; Views sorts descending then ascending', async () => {
  const vm = await universe([row({ id: 1, views: 5 }), row({ id: 2, views: 9 })]);
  const ctx = { contentFilters: fsWith(), contentUniverse: vm, activeArtistId: 'artist-1' };
  let doc = await dom(html(vm, ctx.contentFilters));
  const btn = doc.querySelector('th[aria-sort] button[data-action="sort"][data-sort-key="views"]');
  assert.ok(btn, 'the Views header is a real button with data-sort-key');
  assert.equal(btn.getAttribute('type'), 'button');
  sort(ctx, 'views');
  assert.equal(ctx.contentFilters.sortK, 'views');
  assert.equal(ctx.contentFilters.sortDir, 'desc');
  doc = await dom(html(vm, ctx.contentFilters));
  assert.deepEqual(rowIds(doc), ['2', '1']);
  assert.equal(doc.querySelector('button[data-sort-key="views"]').closest('th').getAttribute('aria-sort'), 'descending');
  sort(ctx, 'views');
  assert.equal(ctx.contentFilters.sortDir, 'asc');
  doc = await dom(html(vm, ctx.contentFilters));
  assert.deepEqual(rowIds(doc), ['1', '2']);
  assert.equal(doc.querySelector('button[data-sort-key="views"]').closest('th').getAttribute('aria-sort'), 'ascending');
  assert.equal(doc.querySelectorAll('th[aria-sort="ascending"], th[aria-sort="descending"]').length, 1, 'one header owns the order');
});

test('a gap sorts last in both directions, and equal values keep one stable order', async () => {
  const vm = await universe([
    row({ id: 1, views: null, at: '2026-09-10T18:00:00.000Z' }), row({ id: 2, views: 50, at: '2026-09-12T18:00:00.000Z' }),
    row({ id: 3, views: 50, at: '2026-09-14T18:00:00.000Z' }), row({ id: 4, views: 80, at: '2026-09-11T18:00:00.000Z' }),
  ]);
  const desc = await dom(html(vm, fsWith({ sortK: 'views', sortDir: 'desc' })));
  assert.deepEqual(rowIds(desc), ['4', '3', '2', '1']);
  const asc = await dom(html(vm, fsWith({ sortK: 'views', sortDir: 'asc' })));
  assert.deepEqual(rowIds(asc), ['3', '2', '4', '1'], 'the gap is still last; the tie keeps newest first in both directions');
});

test('an order no header owns: every header says none and the caption states the order', async () => {
  const vm = await universe([row({ id: 1 }), row({ id: 2 })]);
  const doc = await dom(html(vm, fsWith({ sortK: 'retired-key', sortDir: 'desc' })));
  assert.equal(doc.querySelectorAll('th[aria-sort="ascending"], th[aria-sort="descending"]').length, 0);
  const cap = doc.querySelector('#content-ptable caption');
  assert.equal(cap.textContent, 'Posts, newest first');
  assert.doesNotMatch(cap.getAttribute('class') || '', /kit-vh/, 'the order is shown, not only read');
  const owned = await dom(html(vm, fsWith({ sortK: 'date', sortDir: 'desc' })));
  assert.equal(owned.querySelector('#content-ptable caption').textContent, 'Posts');
});

test('the table is a keyboard list with Peek', async () => {
  const vm = await universe([row({ id: 11 }), row({ id: 12 })]);
  const doc = await dom(html(vm, fsWith()));
  const region = doc.querySelector('#content-ptable[data-list-keys]');
  assert.ok(region, 'the kit table region carries data-list-keys');
  const rows = region.querySelectorAll('tbody tr[data-row][data-peek-action="peek-open"][data-peek-kind="post"]');
  assert.equal(rows.length, 2);
  for (const r of rows) assert.equal(r.getAttribute('data-action'), 'row');
  assert.equal(region.querySelectorAll('tbody tr[tabindex="0"]').length, 1, 'one Tab stop for the rows');
});

test('a null like count is a gap, not 0, with no number menu', async () => {
  const vm = await universe([row({ id: 3, likes: null, views: 400 })]);
  const doc = await dom(html(vm, fsWith()));
  const cells = doc.querySelectorAll('#content-ptable tbody tr td');
  const likes = cells[6];
  assert.ok(likes.querySelector('.kit-gap'), 'the kit gap mark');
  assert.equal(likes.querySelector('[data-num-value]'), null);
  assert.doesNotMatch(likes.textContent, /\b0\b/);
});

test('every figure names its artist; a post with facts opens its source card, out of the Tab order', async () => {
  const vm = await universe([row({ id: 7, views: 1200 })]);
  vm.posts[0].sourceFacts = FACTS;
  const doc = await dom(html(vm, fsWith()));
  const host = doc.querySelector('#content-ptable [data-num-value="1200"]');
  assert.ok(host);
  assert.equal(host.getAttribute('data-num-account'), 'artist-1');
  assert.equal(host.getAttribute('data-num-src'), SC.sourceCardId('post', 7));
  assert.match(host.getAttribute('data-num-label'), /^Views, Instagram$/);
  const trig = host.querySelector('.kit-source-trigger');
  assert.equal(trig.getAttribute('tabindex'), '-1');
});

test('the first cell is a button naming the post; the caption is escaped and quoted', async () => {
  const vm = await universe([row({ id: 4, caption: 'Tour <b>starts</b> Friday' })]);
  const h = html(vm, fsWith());
  assert.doesNotMatch(h, /<b>starts<\/b>/);
  const doc = await dom(h);
  const b = doc.querySelector('#content-ptable tbody tr button[data-action="row"]');
  assert.ok(b);
  assert.equal(b.getAttribute('data-i'), doc.querySelector('#content-ptable tbody tr').getAttribute('data-i'));
  assert.equal(b.querySelector('q').textContent, 'Tour <b>starts</b> Friday');
});

test('a capped list with nothing matching says what the Posts grid says (C9 concern 7)', async () => {
  const rows = [row({ id: 1, caption: 'hello' }), row({ id: 2, caption: 'there' })];
  global.window = {
    api: {
      v2: {
        postHistory: {
          load: async (_id, o) => ({
            accountId: 'artist-1', total: 900, posts: (o.platform == null ? rows : []).slice(o.offset || 0, (o.offset || 0) + o.limit),
            aggregates: null, window: { anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: '2026-09-21' },
          }),
        },
        personas: { list: async () => ({ personas: [] }) },
      },
      accounts: { list: async () => ({ accounts: [], revision: 1 }) },
    },
  };
  const vm = await A.loadContentVM('artist-1', { limit: 400 });
  delete global.window;
  const fs = fsWith({ ...F.setWin(F.initContentFilters(), 'life'), view: 'table', q: 'zzz-no-match' });
  assert.equal(F.listCapped(vm, F.winDef(fs, vm)), true, 'the fixture is capped');
  const doc = await dom(html(vm, fs));
  const region = doc.querySelector('#content-ptable');
  assert.match(region.textContent, /No posts match these filters in the posts read so far\./);
  const clear = region.querySelectorAll('button').filter((b) => /Clear filters/.test(b.textContent));
  assert.equal(clear.length, 1);
});

test('no rows: one line, one action', async () => {
  const vm = await universe([row({ id: 1, views: 5 })]);
  const doc = await dom(html(vm, fsWith({ thMetric: 'views', thStep: 1000 })));
  const region = doc.querySelector('#content-ptable');
  assert.match(region.textContent, /No posts match these filters\./);
  const acts = region.querySelectorAll('button');
  const clear = acts.filter((b) => /Clear filters/.test(b.textContent));
  assert.equal(clear.length, 1);
  assert.equal(clear[0].getAttribute('data-action'), 'reset');
});

test('after a sort, focus can return to the header pressed: its selector names only that header', async () => {
  const vm = await universe([row({ id: 1 }), row({ id: 2 })]);
  const doc = await dom(html(vm, fsWith()));
  global.CSS = global.CSS || { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  const second = doc.querySelectorAll('#content-ptable button[data-action="sort"]')[1];
  const sel = SK.stableSelectorFor(second);
  assert.equal(sel, '[data-action="sort"][data-sort-key="platform"]');
  const hits = doc.querySelectorAll(sel);
  assert.equal(hits.length, 1);
  assert.equal(hits[0], second);
});

test('the row open in the rail keeps its in-plate selection', async () => {
  const vm = await universe([row({ id: 1 }), row({ id: 2 })]);
  const open = vm.posts[1].id;
  const h = T.renderContentTable({ fs: fsWith(), vm, rail: { tblPost: open }, ctx: { activeArtistId: 'artist-1', mediaCache: {} } });
  const doc = await dom(h);
  const sel = doc.querySelectorAll('#content-ptable tbody tr.open');
  assert.equal(sel.length, 1);
  assert.equal(sel[0].getAttribute('data-i'), String(open));
  assert.equal(sel[0].getAttribute('data-open'), 'true');
  // C8 follow-up: the open row is said to a screen reader, and only that row.
  assert.equal(sel[0].getAttribute('aria-current'), 'true');
  assert.equal(doc.querySelectorAll('#content-ptable tbody tr[aria-current]').length, 1);
  const closed = await dom(T.renderContentTable({ fs: fsWith(), vm, rail: { tblPost: null }, ctx: { activeArtistId: 'artist-1', mediaCache: {} } }));
  assert.equal(closed.querySelectorAll('#content-ptable tbody tr[aria-current]').length, 0);
});
