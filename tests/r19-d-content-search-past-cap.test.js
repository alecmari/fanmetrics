'use strict';

// tests/r19-d-content-search-past-cap.test.js — 1.9 Plan D, Content Task 5
// (P9): posts past the 400 cap are reachable. A Caption token pages the
// universe with the frozen adapter's loadMorePosts (rows already stored on
// this Mac, the read model's offset) up to 10 pages, then the renderer
// filters; a new word aborts the earlier read. A line under the filter field
// says how far the read got (with a Read older posts button), and never reads
// "of 0" when the total is not known.
//
// Review focus 1: a search that says "no posts" when the post exists past the
// 400 cap.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let VIEW; let F; let RAIL; let EV; let SS; let A; let SA;
test.before(async () => {
  VIEW = await import(url('screens', 'content', 'view.js'));
  F = await import(url('screens', 'content', 'filters.js'));
  RAIL = await import(url('screens', 'content', 'rail.js'));
  await import(url('screens', 'content', 'posts.js'));
  await import(url('screens', 'content', 'handlers.js'));
  EV = await import(url('core', 'events.js'));
  SS = await import(url('core', 'scope-state.js'));
  A = await import(url('adapters', 'content-adapter.js'));
  SA = await import(url('screens', 'content', 'search-all.js'));
});
test.afterEach(() => { delete global.window; });

const NOW = Date.parse('2026-09-22T15:00:00Z');
const PLATS = ['instagram', 'tiktok', 'youtube'];
const DAY = 86400000;

// Rows shaped like post-history-read-model output, newest first. Post #n
// (1-based) is published `(n-1) / perDay` days before Sep 21.
function makeRows(n, { captionAt = {}, perDay = 1 } = {}) {
  const end = Date.parse('2026-09-21T18:00:00.000Z');
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    const pk = PLATS[i % 3];
    const pub = new Date(end - Math.floor(i / perDay) * DAY).toISOString();
    rows.push({
      id: 100000 - i, platform: pk, basePlatform: pk, postType: 'video', handle: 'artist',
      caption: captionAt[i + 1] || `post number ${i + 1}`, captionMissing: false, groupId: null,
      publishedAt: pub, url: `https://example.test/${pk}/${i}`, coverUrl: null,
      likes: 10, comments: 1, views: 100, shares: null, saves: null, capturedAt: '2026-09-21T18:05:00.000Z',
      history: [{ day: '2026-09-21', capturedAt: '2026-09-21T18:05:00.000Z', views: 100, likes: 10, comments: 1 }],
    });
  }
  return rows;
}

// A Content ctx over a paged read-model double. `calls` lists every page
// offset read; `delay` (ms) holds each page so two runs can overlap.
async function fixtureCtxPaged({ total = 520, loaded = 400, captionAt = {}, perDay = 1, preset = 'all', delay = 0, delays = null } = {}) {
  const rows = makeRows(total == null ? 900 : total, { captionAt, perDay });
  const calls = [];
  let pageReads = -1; // page reads after the first load (the `delays` index)
  global.window = {
    api: {
      v2: {
        postHistory: {
          load: async (_id, o) => {
            // 1.9 D Content Task 11: the review region's removed-posts count is
            // its own read (removed: true), not a page of the universe.
            if (o.removed === true) return { accountId: 'artist-1', total: 0, posts: [] };
            // Page reads only (the per-platform coverage probe reads limit 1 by platform).
            if (o.platform == null) calls.push(o.offset);
            const nth = o.platform == null ? pageReads : -1;
            if (o.platform == null) pageReads += 1;
            const wait = Array.isArray(delays) && nth >= 0 ? (delays[nth] || 0) : delay;
            if (wait) await new Promise((r) => setTimeout(r, wait));
            const off = o.offset || 0;
            return {
              accountId: 'artist-1',
              total: total == null ? undefined : total,
              posts: rows.slice(off, off + o.limit).map((r) => ({ ...r })),
              aggregates: null,
              window: { anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: '2026-09-21' },
            };
          },
        },
        personas: { list: async () => ({ personas: [] }) },
      },
      accounts: { list: async () => ({ accounts: [], revision: 1 }) },
    },
  };
  const vm = await A.loadContentVM('artist-1', { limit: loaded });
  calls.length = 0;
  pageReads = 0;
  const scope = SS.scopeFor(preset, NOW);
  return {
    route: 'content',
    activeArtistId: 'artist-1',
    artistName: 'Test Artist',
    contentView: 'posts',
    contentFilters: { ...F.syncContentWindow(F.initContentFilters(), scope), view: 'posts' },
    contentRail: RAIL.initContentRail(),
    contentUniverse: vm,
    globalScope: scope,
    scope,
    _render() {},
    _calls: calls,
  };
}

const renderContentChassisFor = (ctx) => VIEW.renderContentView(null, ctx);

async function mountHtml(html) {
  const doc = new KitDocument();
  await mount(doc, html);
  return doc;
}

function target(data = {}) {
  return { dataset: { ...data }, getAttribute: (n) => (n.startsWith('data-') ? (data[n.slice(5)] ?? null) : null), classList: { contains: () => false }, closest: () => null };
}

function action(name, data, ctx) {
  const fn = EV.getRegisteredAction(name, 'content');
  assert.equal(typeof fn, 'function', `${name} is registered for Content`);
  return fn(target(data), ctx, 'click');
}

async function runAction(name, data, ctx) {
  await action(name, data, ctx);
  await new Promise((r) => setImmediate(r));
}

async function settle() {
  await SA.captionSearchSettled();
  await new Promise((r) => setImmediate(r));
}

const visiblePostIds = (ctx) => F.visiblePosts(ctx.contentFilters, ctx.contentUniverse).map((p) => p.postId);

async function reachText(ctx) {
  const doc = await mountHtml(renderContentChassisFor(ctx));
  const line = doc.querySelector('[data-reach]');
  return line ? line.textContent.replace(/\s+/g, ' ').trim() : null;
}

test('a word in post #470 is found past the 400 cap', async () => {
  const ctx = await fixtureCtxPaged({ total: 520, captionAt: { 470: 'by lanternlight tonight' } });
  assert.equal(ctx.contentUniverse.posts.length, 400);
  await runAction('content-filter-add', { key: 'caption', value: 'lanternlight' }, ctx);
  await settle();
  assert.equal(visiblePostIds(ctx).length, 1);
  assert.equal(visiblePostIds(ctx)[0], 100000 - 469);
  assert.deepEqual(ctx.contentSearchReach, { read: 520, total: 520, done: true });
  assert.match(await reachText(ctx), /^Searched 520 of 520 uploads$/);
  assert.deepEqual(ctx._calls, [400], 'one read, at the offset already loaded');
});

test('the read stops at 10 pages and says how far it got', async () => {
  const ctx = await fixtureCtxPaged({ total: 5210 });
  await runAction('content-filter-add', { key: 'caption', value: 'x' }, ctx);
  await settle();
  assert.equal(ctx.contentUniverse.posts.length, 4000);
  assert.deepEqual(ctx.contentSearchReach, { read: 4000, total: 5210, done: false });
  const text = await reachText(ctx);
  assert.match(text, /Searched 4,000 of 5,210 uploads\. Read older posts to search the rest\./);
  const doc = await mountHtml(renderContentChassisFor(ctx));
  assert.ok(doc.querySelector('[data-reach]').querySelector('button[data-action="content-loadmore"]'), 'Read older posts is a button');
});

test('the scope of the read is said beside the line: the artist and how far back', async () => {
  const ctx = await fixtureCtxPaged({ total: 5210 });
  await runAction('content-filter-add', { key: 'caption', value: 'x' }, ctx);
  await settle();
  const doc = await mountHtml(renderContentChassisFor(ctx));
  const scope = doc.querySelector('[data-reach-scope]');
  assert.ok(scope, 'a scope line');
  assert.match(scope.textContent, /^Test Artist, newest first, back to [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/);
});

test('a new word aborts the earlier read', async () => {
  const ctx = await fixtureCtxPaged({ total: 2000, delay: 30 });
  const first = action('content-filter-add', { key: 'caption', value: 'number 1' }, ctx);
  await new Promise((r) => setTimeout(r, 10));
  const second = action('content-filter-add', { key: 'caption', value: 'number 1999' }, ctx);
  await Promise.all([first, second]);
  await settle();
  // The first run had one page in flight when it was aborted; its answer is
  // dropped and it reads no further. The second reads 400, 800, 1200, 1600.
  assert.deepEqual(ctx._calls, [400, 400, 800, 1200, 1600]);
  const ids = ctx.contentUniverse.posts.map((p) => p.postId);
  assert.equal(ids.length, 2000);
  assert.equal(new Set(ids).size, 2000, 'no page appended twice');
  assert.equal(ctx.contentFilters.q, 'number 1999');
  assert.deepEqual(visiblePostIds(ctx), [100000 - 1998]);
  assert.deepEqual(ctx.contentSearchReach, { read: 2000, total: 2000, done: true });
});

test('removing the Caption token drops the search line', async () => {
  const ctx = await fixtureCtxPaged({ total: 520 });
  await runAction('content-filter-add', { key: 'caption', value: 'post' }, ctx);
  await settle();
  assert.ok(ctx.contentSearchReach);
  await runAction('content-filter-remove', { key: 'caption' }, ctx);
  await settle();
  assert.equal(ctx.contentSearchReach, null);
  assert.equal(await reachText(ctx), null, 'everything is read: no line');
});

test('a capped universe says so under the count with no search', async () => {
  const ctx = await fixtureCtxPaged({ total: 1610, loaded: 400, preset: '90d', perDay: 10 });
  assert.equal(A.windowNeedsMore(ctx.contentUniverse, F.winDef(ctx.contentFilters, ctx.contentUniverse)), true);
  const doc = await mountHtml(renderContentChassisFor(ctx));
  const line = doc.querySelector('[data-reach]');
  assert.match(line.textContent.replace(/\s+/g, ' ').trim(), /^Read 400 of 1,610 uploads\. Read older posts$/);
  assert.ok(line.querySelector('button[data-action="content-loadmore"]'));
});

test('an unknown total never reads as "of 0"', async () => {
  const ctx = await fixtureCtxPaged({ total: null, loaded: 400, perDay: 10, preset: '90d' });
  assert.equal(ctx.contentUniverse.total, null);
  const text = await reachText(ctx);
  assert.match(text, /^Read 400 uploads so far\. Read older posts$/);
  assert.doesNotMatch(text, /of 0/);
});

test('everything read: no reach line', async () => {
  const ctx = await fixtureCtxPaged({ total: 120, loaded: 120 });
  const doc = await mountHtml(renderContentChassisFor(ctx));
  assert.equal(doc.querySelector('[data-reach]'), null);
});

test('Read older posts still pages without a search', async () => {
  const ctx = await fixtureCtxPaged({ total: 520 });
  await runAction('content-loadmore', {}, ctx);
  assert.equal(ctx.contentUniverse.posts.length, 520);
  assert.equal(ctx.contentSearchReach == null, true, 'no search line without a Caption token');
});

test('reading: the button says "Reading…" and is disabled; a failed read says so with Retry', async () => {
  const ctx = await fixtureCtxPaged({ total: 1610, perDay: 10, preset: '90d' });
  ctx.contentLoadingMore = true;
  let doc = await mountHtml(renderContentChassisFor(ctx));
  const busy = doc.querySelector('[data-reach]').querySelector('button');
  assert.equal(busy.textContent.trim(), 'Reading…');
  assert.ok(busy.hasAttribute('disabled'));
  ctx.contentLoadingMore = false;
  ctx.contentUniverse = { ...ctx.contentUniverse, pageError: 'boom' };
  doc = await mountHtml(renderContentChassisFor(ctx));
  const line = doc.querySelector('[data-reach]');
  assert.match(line.textContent.replace(/\s+/g, ' '), /Older posts could not be read just now\. Retry/);
  assert.doesNotMatch(line.textContent, /boom/, 'the raw error is not shown');
});

// ── C3 review fix wave (reports/CONTENT-C3-review.md M-1, M-2, M-3) ─────────

test('M-1: an aborted run whose page lands last is dropped; the universe and reach are the second run\'s', async () => {
  // The first page read waits 200 ms; every later read answers at once. The
  // first run's page therefore lands after the second run has finished.
  const ctx = await fixtureCtxPaged({ total: 2000, delays: [200] });
  const first = action('content-filter-add', { key: 'caption', value: 'number 1' }, ctx);
  await new Promise((r) => setTimeout(r, 10));
  const second = action('content-filter-add', { key: 'caption', value: 'number 1999' }, ctx);
  await Promise.all([first, second]);
  await settle();
  await new Promise((r) => setTimeout(r, 260)); // the first run's late page lands
  await new Promise((r) => setImmediate(r));
  const ids = ctx.contentUniverse.posts.map((p) => p.postId);
  assert.equal(ids.length, 2000, 'the second run\'s universe stays');
  assert.equal(new Set(ids).size, 2000);
  assert.deepEqual(ctx.contentSearchReach, { read: 2000, total: 2000, done: true });
  assert.deepEqual(visiblePostIds(ctx), [100000 - 1998]);
});

test('M-3: a late Read older posts answer cannot overwrite a finished search', async () => {
  // Read older posts asks first (200 ms); a caption search starts while it is
  // in flight and reads everything at once. The late answer must be dropped.
  const ctx = await fixtureCtxPaged({ total: 820, captionAt: { 810: 'by lanternlight tonight' }, delays: [200] });
  const more = action('content-loadmore', {}, ctx);
  await new Promise((r) => setTimeout(r, 10));
  await runAction('content-filter-add', { key: 'caption', value: 'lanternlight' }, ctx);
  await settle();
  assert.equal(ctx.contentUniverse.posts.length, 820, 'the search read everything');
  await more;
  await new Promise((r) => setImmediate(r));
  assert.equal(ctx.contentUniverse.posts.length, 820, 'the late page did not replace the universe');
  assert.deepEqual(visiblePostIds(ctx), [100000 - 809], 'the matching post is still shown');
  assert.match(await reachText(ctx), /^Searched 820 of 820 uploads$/);
  assert.equal(ctx.contentLoadingMore, false);
});

test('M-2: the grid foot offers Read older posts as a kit button, says what is left, and morphs while reading', async () => {
  const ctx = await fixtureCtxPaged({ total: 1610, loaded: 400, preset: '90d', perDay: 10 });
  ctx.contentGridLimit = 10000; // every card shown, so the foot offers the read
  let doc = await mountHtml(renderContentChassisFor(ctx));
  const foot = doc.querySelector('.ctnt-grid__foot');
  assert.ok(foot, 'a grid foot');
  const btn = foot.querySelector('button[data-action="content-loadmore"]');
  assert.ok(btn, 'Read older posts in the foot');
  assert.equal(btn.textContent.trim(), 'Read older posts');
  assert.equal(ctx.contentUniverse.hidden, 1210, 'the fixture knows what is left');
  assert.match(foot.textContent.replace(/\s+/g, ' '), /1,210 not read yet/);
  ctx.contentLoadingMore = true;
  doc = await mountHtml(renderContentChassisFor(ctx));
  const busy = doc.querySelector('.ctnt-grid__foot button');
  assert.ok(busy, 'a button while reading');
  assert.equal(busy.textContent.trim(), 'Reading…');
  assert.ok(busy.hasAttribute('disabled'));
  assert.equal(doc.querySelector('.ctnt-grid__foot button[data-action="content-loadmore"]'), null, 'no second read while reading');
});
