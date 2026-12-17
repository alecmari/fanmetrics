'use strict';

// tests/opt-w2-u22-content-handlers.test.js — the 1.6 Content screen's
// actions and loader (DESIGN-1.6 §5.3; optimize-16 wave 2a-1, unit 2.2,
// 2026-09-25).
//
// Pins:
//   · stage-2 grouping is FEATURE-DETECTED: with no postGroups.create/split/
//     undo channel there is no Merge / Not the same / Split control at all
//     (never a dead button); with it, Merge writes source
//     'suggestion-accepted' with the suggestion's reason and rules version,
//     and Undo sets the rows aside (post-groups:undo);
//   · the loader pages the read model's OFFSET until the chosen window is
//     covered (real paging), and drops a read that finished for another artist;
//   · the artist switch clears everything that belonged to the previous one;
//   · opening a post from another screen selects it in the Posts workspace;
//   · the filter field and the order segmented set the store (1.9 Plan D
//     Content Task 4 retired the toolbar menus).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { ROWS, contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);

async function mods() {
  const H = await import(R('screens/content/handlers.js'));
  const { getRegisteredAction } = await import(R('core/events.js'));
  const F = await import(R('screens/content/filters.js'));
  const posts = await import(R('screens/content/posts.js'));
  return { H, F, posts, act: (name) => getRegisteredAction(name, 'content') };
}

function rowsApi({ rows = ROWS, total = null, anchor = '2026-09-21', calls = [], extra = {} } = {}) {
  return {
    api: {
      v2: {
        postHistory: {
          load: async (_id, o) => {
            calls.push({ ...o });
            const off = o.offset || 0;
            const lim = Math.min(o.limit || 50, 500);
            return { total: total == null ? rows.length : total, posts: rows.slice(off, off + lim).map((r) => ({ ...r })), window: { anchorDate: anchor } };
          },
        },
        personas: { list: async () => ({ personas: [] }) },
        ...extra.v2,
      },
      accounts: { list: async () => ({ accounts: [], revision: 1 }) },
      ...extra.root,
    },
  };
}

test('stage 2 is feature-detected: no postGroups write channel → no Merge, Not the same or Split anywhere', async () => {
  const { posts, F } = await mods();
  const vm = await contentUniverseFixture();
  global.window = rowsApi();
  try {
    const html = posts.renderPostsWorkspace({
      fs: F.initContentFilters(), vm,
      // 1.9 D Content Task 11: the suggestions are listed in the review region.
      ctx: { activeArtistId: 'artist-1', mediaCache: {}, contentSel: 1651, contentReviewOpen: true, contentReview: { accountId: 'artist-1', status: 'ready', removed: 0, duplicates: 1, suggestions: [{ suggestionId: 'y', postIds: [1644, 1651], reason: 'Captions start the same way' }] } },
    });
    assert.match(html, /1 possible duplicate/, 'the read-only suggestion row still shows');
    assert.doesNotMatch(html, /content-merge|content-notsame|content-split|content-ungroup/);
    assert.match(html, /Read-only: these are suggestions/);
  } finally { delete global.window; }
});

test('stage 2 with the audited channel: Merge writes suggestion-accepted with its reason; Undo sets the rows aside', async () => {
  const { act } = await mods();
  const writes = [];
  global.window = rowsApi({ extra: { v2: { postGroups: {
    suggest: async () => ({ groups: [] }),
    create: async (id, p) => { writes.push(['create', id, p]); return { ok: true }; },
    split: async (id, p) => { writes.push(['split', id, p]); return { ok: true }; },
    undo: async (id, p) => { writes.push(['undo', id, p]); return { ok: true, undone: p.postIds.length }; },
  } } } });
  _toasts.length = 0;
  try {
    let reloads = 0;
    const ctx = { activeArtistId: 'artist-1', contentSuggest: { accountId: 'artist-1', ok: true, groups: [], rulesVersion: 1 }, _rerenderWithLoad: () => { reloads += 1; } };
    await act('content-merge')({ dataset: { ids: '1631,1644,1646,1651', reason: 'Captions start the same way, published within 6 days' } }, ctx, 'click');
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(writes[0], ['create', 'artist-1', { postIds: [1631, 1644, 1646, 1651], source: 'suggestion-accepted', reason: 'Captions start the same way, published within 6 days', rulesVersion: 1 }]);
    assert.equal(reloads, 1);
    assert.equal(ctx.contentReload, true, 'the universe is read again so the new groupId arrives');
    assert.match(_toasts[_toasts.length - 1].text, /Merged 4 uploads into one post\./);
    await act('content-split')({ dataset: { id: '1644' } }, { ...ctx, contentFilters: null }, 'click');
    assert.deepEqual(writes[1], ['split', 'artist-1', { postId: 1644 }]);
    await act('content-notsame')({ dataset: { ids: '1644,1651' } }, ctx, 'click');
    assert.deepEqual(writes.slice(2).map((w) => w[2]), [{ postId: 1644 }, { postId: 1651 }]);
  } finally { delete global.window; }
});

test('a failed merge says nothing changed and does not reload', async () => {
  const { act } = await mods();
  global.window = rowsApi({ extra: { v2: { postGroups: { create: async () => ({ error: 'E_POST_GROUP_POST_DELETED' }), split: async () => ({}), undo: async () => ({}) } } } });
  _toasts.length = 0;
  try {
    let reloads = 0;
    const ctx = { activeArtistId: 'artist-1', _rerenderWithLoad: () => { reloads += 1; } };
    await act('content-merge')({ dataset: { ids: '1,2' } }, ctx, 'click');
    assert.equal(reloads, 0);
    assert.equal(_toasts[_toasts.length - 1].kind, 'error');
    assert.match(_toasts[_toasts.length - 1].text, /nothing changed/);
  } finally { delete global.window; }
});

test('loader: the 90-day window pages the read model OFFSET until it is covered; loaded rows are never re-read', async () => {
  const { H, F } = await mods();
  // 30 rows a week apart: page 1 (the 3 newest) covers only 3 weeks.
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: 5000 - i, platform: i % 2 ? 'instagram' : 'tiktok', basePlatform: i % 2 ? 'instagram' : 'tiktok', postType: 'video',
    caption: `post number ${i} unique words here`, publishedAt: new Date(Date.parse('2026-09-20T18:00:00Z') - i * 7 * 86400000).toISOString(),
    views: 100 + i, history: [],
  }));
  const calls = [];
  global.window = rowsApi({ rows, calls });
  const content = await import(R('adapters/content-adapter.js'));
  try {
    const state = { activeArtistId: 'artist-1', route: 'content', contentView: 'posts', contentFilters: { ...F.initContentFilters(), win: '90d' } };
    // A small first page so the window needs a second read.
    state.contentUniverse = await content.loadContentVM('artist-1', { limit: 3 });
    calls.length = 0;
    await H.loadContentChassis(state);
    const offsets = calls.filter((c) => c.limit !== 1).map((c) => c.offset);
    assert.ok(offsets.length >= 1 && offsets[0] === 3, `the next read starts at the loaded count (got ${offsets})`);
    assert.ok(state.contentUniverse.oldestLoaded < '2026-06-24', 'the 90-day window is covered');
    const ids = state.contentUniverse.posts.map((p) => p.postId);
    assert.equal(new Set(ids).size, ids.length, 'no row loaded twice');
  } finally { delete global.window; }
});

test('artist switch: every piece of the previous artist\'s Content state is cleared; a stale read is dropped', async () => {
  const { H, F } = await mods();
  global.window = rowsApi();
  try {
    const prev = await contentUniverseFixture();
    prev.accountId = 'artist-OLD';
    const state = {
      activeArtistId: 'artist-1', route: 'content', contentView: 'posts', contentFilters: { ...F.initContentFilters(), accts: ['tiktok'], q: 'dubré' },
      contentUniverse: prev, contentPerf: { accountId: 'artist-OLD', map: new Map() }, contentPage: { key: 'a:1' },
      contentSuggest: { accountId: 'artist-OLD' }, contentCoverage: { accountId: 'artist-OLD' }, contentJumps: { accountId: 'artist-OLD' }, contentSel: 99,
    };
    const run = H.loadContentChassis(state);
    assert.equal(state.contentUniverse, null, 'dropped the moment the switch is seen');
    assert.deepEqual([state.contentFilters.accts, state.contentFilters.q], [[], '']);
    assert.equal(state.contentPage, null);
    assert.equal(state.contentSel, null);
    await run;
    assert.equal(state.contentUniverse.accountId, 'artist-1');
  } finally { delete global.window; }
});

test('open-post from another screen selects the upload in the Posts workspace and asks the loader to reveal it', async () => {
  const { getRegisteredAction } = await import(R('core/events.js'));
  await mods();
  const ctx = { route: 'today', activeArtistId: 'artist-1', drillStack: [], contentFilters: null };
  getRegisteredAction('open-post-detail', 'today')({ dataset: { postId: '1651' } }, ctx);
  assert.equal(ctx.route, 'content');
  assert.equal(ctx.contentView, 'posts');
  assert.equal(ctx.contentSel, 1651);
  assert.equal(ctx.contentSelReveal, 1651);
});

test('the field and the order set the store (1.9 Plan D Content Task 4: the menus are retired)', async () => {
  const { act, F } = await mods();
  let renders = 0;
  const ctx = { activeArtistId: 'artist-1', contentFilters: F.initContentFilters(), _render: () => { renders += 1; } };
  for (const gone of ['order', 'show', 'content-search', 'sortchip']) assert.equal(act(gone), undefined, `${gone} is retired`);
  act('cmenu')({ dataset: { menu: 'page' } }, ctx, 'click');
  assert.equal(ctx.contentFilters.menu, 'page', 'the post page menu keeps its opener');
  act('cmenu')({ dataset: { menu: 'page' } }, ctx, 'click');
  assert.equal(ctx.contentFilters.menu, null);
  await act('content-filter-add')({ dataset: { key: 'show', value: 'likes' } }, ctx, 'click');
  assert.equal(ctx.contentFilters.show, 'likes');
  act('content-sort')({ dataset: { value: 'newest' } }, ctx, 'click');
  assert.equal(ctx.contentFilters.order, 'newest');
  act('content-sort')({ dataset: { value: 'bogus' } }, ctx, 'click');
  assert.equal(ctx.contentFilters.order, 'newest', 'an unknown sort is refused');
  assert.ok(renders >= 2);
});
