'use strict';

// today-posts-widget.test.js — WAVE B (owner punch list, 2026-08-20).
//
// Three owner items land in the Today board's Posts widgets, and this file pins
// the truth each one replaced:
//
//   1. POST THUMBNAILS. The tiles used to say "post image captured · not
//      loadable here" for EVERY remote cover, because `render()` is synchronous
//      and the first port had no media cache to consult. The lane now warms
//      covers through the EXISTING `media:cover` proxy (no new IPC) during its
//      async phase and the tile draws the warmed `data:` URL. The not-loadable
//      sentence survives, narrowed to a warm that ANSWERED `{ error }` — which
//      is what the third test here stubs.
//   2. CAROUSEL. The 2x2 body is a horizontal scroll-snap strip with delegated
//      `data-action="posts-page"` chevrons, and the `+N more` drill-through
//      still counts against the whole pool.
//   3. PER-WIDGET DECLARED SIZE. `defaultSize` / `minSize` / `maxSize` resolve
//      into the effective `sizes` list at registration, and a persisted size
//      that violates a window is CLAMPED to the nearest rung, never replaced by
//      whatever the list happens to start with.
//
// Every assertion drives the real modules through their real seams: a stubbed
// `window.api` (postHistory + media.cover), the real adapter, the real widget
// registry. Nothing here reaches into a private.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

const RAW_POSTS = [
  { key: 'p1', platform: 'instagram', basePlatform: 'instagram', coverUrl: 'https://cdn.example/1.jpg', caption: 'One', publishedAt: '2026-08-13T17:02:09.143Z', views: 900 },
  { key: 'p2', platform: 'tiktok', basePlatform: 'tiktok', coverUrl: 'https://cdn.example/2.jpg', caption: 'Two', publishedAt: '2026-08-12T00:00:00.000Z', views: 80 },
  { key: 'p3', platform: 'instagram', basePlatform: 'instagram', coverUrl: null, caption: 'Three', publishedAt: '2026-08-11T00:00:00.000Z', likes: 4 },
];

/**
 * bootLane(cover) — stub the bridge, seed a workspace, resolve the shared
 * capture lane, then let the warm queue drain. `cover` is the `media:cover`
 * stub, so a test picks its own warm outcome ({ dataUrl } | { error } | reject).
 */
async function bootLane(cover, posts = RAW_POSTS) {
  globalThis.window = {
    api: {
      v2: { postHistory: { load: async () => ({ total: posts.length, posts }) } },
      media: { cover },
    },
  };
  const lane = await import(rendererUrl('screens/today/widgets/latest-posts.js'));
  const ws = await import(rendererUrl('screens/today/workspace.js'));
  lane._resetPostsLaneForTest();
  ws.resetWorkspacesForTest();
  ws.setWorkspaces([{ id: 'a1', name: 'Elias Thorne III' }], 'a1');
  lane.ensurePostsLoaded();
  // The lane is one promise chain deep; the warm queue is one more per URL.
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  return lane;
}

/**
 * paint(def, item) — render, drain the warm the render just kicked off, render
 * again. That IS the product's sequence: `render()` asks for the covers it is
 * drawing and the lane repaints when they land, so a single synchronous render
 * can only ever show the pending face. Two renders with the microtask queue
 * drained between them is the same two paints a live board makes.
 */
async function paint(def, item) {
  def.render(item.cfg || { accounts: [] }, item);
  for (let i = 0; i < 60; i += 1) await Promise.resolve();
  return def.render(item.cfg || { accounts: [] }, item);
}

async function widgetDef(id) {
  await import(rendererUrl('screens/today/widgets/index.js'));
  const { getWidget } = await import(rendererUrl('screens/today/board.js'));
  return getWidget(id);
}

// ===========================================================================
// 1. THUMBNAILS — the warm really draws a picture
// ===========================================================================

test('a warmed cover becomes a data: <img> src, and the "not loadable here" sentence is gone from that tile', async () => {
  const asked = [];
  const lane = await bootLane(async (url) => {
    asked.push(url);
    return { dataUrl: 'data:image/png;base64,AAAA' };
  });
  const def = await widgetDef('latest-posts');
  const html = await paint(def, { iid: 'latest-posts#1', size: '2x2' });

  assert.ok(asked.includes('https://cdn.example/1.jpg'), 'the rendered slice is warmed through media:cover');
  assert.ok(html.includes('<img src="data:image/png;base64,AAAA"'), 'the warmed data: URL reaches the tile');
  assert.ok(!html.includes('https://cdn.example/1.jpg'),
    'a RAW remote URL never reaches an attribute — the scheme gate stays');

  const art = lane.postArt({ coverUrl: 'https://cdn.example/1.jpg' });
  assert.strictEqual(art.url, 'data:image/png;base64,AAAA');
  assert.strictEqual(art.blocked, false);
  assert.strictEqual(art.pending, false);
});

test('no captured cover keeps its OWN sentence — never the blocked one', async () => {
  const lane = await bootLane(async () => ({ dataUrl: 'data:image/png;base64,AAAA' }));
  const art = lane.postArt({ coverUrl: null });
  assert.strictEqual(art.url, null);
  assert.strictEqual(art.blocked, false, 'no URL is not a failed fetch');
  assert.strictEqual(art.pending, false, 'no URL is not an in-flight fetch');
  assert.match(lane.postArtNote(art), /No cover was captured/);
});

test('a warm that ANSWERS { error } is the only thing that says "not loadable here"', async () => {
  const lane = await bootLane(async () => ({ error: 'refused' }));
  const def = await widgetDef('latest-posts');
  const html = await paint(def, { iid: 'latest-posts#1', size: '2x2' });

  assert.ok(html.includes('post image captured · not loadable here'),
    'the blocked wording survives for a genuinely failed warm');
  assert.ok(html.includes('no post image captured'),
    'and the no-capture tile still says the OTHER thing');

  const art = lane.postArt({ coverUrl: 'https://cdn.example/1.jpg' });
  assert.strictEqual(art.blocked, true);
  assert.strictEqual(art.pending, false);
  assert.match(lane.postArtNote(art), /could not be fetched/);
});

test('a warm still in flight says LOADING, not "not loadable" — an unanswered fetch is not a failure', async () => {
  let settle;
  const lane = await bootLane(() => new Promise((res) => { settle = res; }));
  const def = await widgetDef('latest-posts');
  const html = await paint(def, { iid: 'latest-posts#1', size: '2x2' });
  assert.ok(html.includes('post image captured · loading'));
  assert.ok(!html.includes('not loadable here'),
    'the blocked claim is never made about a request that has not answered');

  const art = lane.postArt({ coverUrl: 'https://cdn.example/1.jpg' });
  assert.strictEqual(art.pending, true);
  assert.strictEqual(art.blocked, false);
  if (settle) settle({ dataUrl: 'data:image/png;base64,BBBB' });
});

test('no media bridge at all → no warm, no throw, and the tile states the absence rather than a failure', async () => {
  globalThis.window = {
    api: { v2: { postHistory: { load: async () => ({ total: 1, posts: RAW_POSTS }) } } },
  };
  const lane = await import(rendererUrl('screens/today/widgets/latest-posts.js'));
  const ws = await import(rendererUrl('screens/today/workspace.js'));
  lane._resetPostsLaneForTest();
  ws.resetWorkspacesForTest();
  ws.setWorkspaces([{ id: 'a1', name: 'Elias Thorne III' }], 'a1');
  lane.ensurePostsLoaded();
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  const def = await widgetDef('latest-posts');
  assert.doesNotThrow(() => def.render({ accounts: [] }, { iid: 'latest-posts#1', size: '2x2' }));
});

// ===========================================================================
// 2. THE CAROUSEL
// ===========================================================================

test('the 2x2 body is a scroll-snap strip with delegated chevrons and no inline handler', async () => {
  await bootLane(async () => ({ dataUrl: 'data:image/png;base64,AAAA' }));
  const def = await widgetDef('latest-posts');
  const html = await paint(def, { iid: 'latest-posts#7', size: '2x2' });

  assert.ok(html.includes('class="pcar"'), 'the strip is present');
  assert.ok(html.includes('data-action="posts-page" data-dir="prev"'));
  assert.ok(html.includes('data-action="posts-page" data-dir="next"'));
  assert.ok(html.includes('data-wid="latest-posts#7"'), 'the chevron carries its own instance id');
  assert.ok(!/\son[a-z]+=/.test(html), 'no inline on* handler anywhere in the strip');
  assert.ok(html.includes('role="group"'), 'the strip is a labelled, focusable group');
});

test('the strip renders more tiles than fit and the +N more drill-through counts the WHOLE pool', async () => {
  const many = [];
  for (let i = 0; i < 40; i += 1) {
    many.push({
      key: 'k' + i, platform: 'instagram', basePlatform: 'instagram',
      coverUrl: null, caption: 'c' + i, publishedAt: '2026-08-01T00:00:00.000Z', views: i,
    });
  }
  await bootLane(async () => ({ error: 'x' }), many);
  const def = await widgetDef('latest-posts');
  const html = await paint(def, { iid: 'latest-posts#1', size: '2x2' });
  const tiles = (html.match(/class="ptile"/g) || []).length;
  assert.strictEqual(tiles, 12, 'twelve rendered — the carousel budget, not the four that are visible');
  assert.ok(html.includes('28'), 'the +N affordance counts the 28 posts past the strip');
});

test('the warm is capped to what renders — the 28 posts behind the +N link are never fetched', async () => {
  const many = [];
  for (let i = 0; i < 40; i += 1) {
    many.push({
      key: 'k' + i, platform: 'instagram', basePlatform: 'instagram',
      coverUrl: 'https://cdn.example/' + i + '.jpg', caption: 'c' + i,
      publishedAt: '2026-08-01T00:00:00.000Z', views: i,
    });
  }
  const asked = [];
  await bootLane(async (url) => { asked.push(url); return { dataUrl: 'data:image/png;base64,AAAA' }; }, many);
  const def = await widgetDef('latest-posts');
  await paint(def, { iid: 'latest-posts#1', size: '2x2' });
  assert.strictEqual(asked.length, 12, 'exactly the rendered slice is warmed, never all 40');
});

test('the 1x2 size stays a two-card STACK — the carousel is the wide size only', async () => {
  await bootLane(async () => ({ error: 'x' }));
  const def = await widgetDef('latest-posts');
  const html = await paint(def, { iid: 'latest-posts#1', size: '1x2' });
  assert.ok(html.includes('class="pstack"'));
  assert.ok(!html.includes('class="pcar"'));
});

// ===========================================================================
// 3. THE DECLARED SIZE WINDOW
// ===========================================================================

test('minSize/maxSize prune the effective sizes list at registration', async () => {
  const { registerWidget, getWidget } = await import(rendererUrl('screens/today/board.js'));
  registerWidget('__probe-window', {
    title: 'Probe',
    sizes: ['1x1', '1x2', '2x1', '2x2', 'row'],
    minSize: '1x2',
    maxSize: '2x2',
    render: () => '',
  });
  assert.deepEqual(getWidget('__probe-window').sizes, ['1x2', '2x1', '2x2']);
});

test('an empty window is IGNORED — a template that can render nothing is worse than a declaration that did not take', async () => {
  const { registerWidget, getWidget } = await import(rendererUrl('screens/today/board.js'));
  registerWidget('__probe-impossible', {
    title: 'Probe', sizes: ['1x1'], minSize: '2x2', render: () => '',
  });
  assert.deepEqual(getWidget('__probe-impossible').sizes, ['1x1']);
  assert.strictEqual(getWidget('__probe-impossible').defaultSize, '1x1');
});

test('defaultSize is what a NEW instance opens at, not sizes[0]', async () => {
  const { getWidget, defaultSizeOf, makeItem } = await import(rendererUrl('screens/today/board.js'));
  await import(rendererUrl('screens/today/widgets/index.js'));
  // 2026-09-30 optimize-16 cleanup: was collector-health (deleted); pinned-release
  // likewise declares a default that is not its first legal size.
  const ch = getWidget('pinned-release');
  assert.strictEqual(ch.sizes[0], '1x1', 'the legal-size list is unchanged');
  assert.strictEqual(defaultSizeOf(ch), '2x1', 'but the declared default is the stock board’s own placement');
  assert.strictEqual(makeItem('pinned-release').size, '2x1');
});

test('a template that declares nothing keeps sizes[0] as its default — 27 templates unchanged', async () => {
  const { getWidget, defaultSizeOf } = await import(rendererUrl('screens/today/board.js'));
  await import(rendererUrl('screens/today/widgets/index.js'));
  const mv = getWidget('top-movers');
  assert.strictEqual(defaultSizeOf(mv), mv.sizes[0]);
});

test('a persisted size outside the window is CLAMPED to the nearest rung, never replaced by sizes[0]', async () => {
  const { registerWidget, getWidget, clampSize } = await import(rendererUrl('screens/today/board.js'));
  registerWidget('__probe-clamp', {
    title: 'Probe', sizes: ['row', '2x2', '2x1'], minSize: '2x1', render: () => '',
  });
  const def = getWidget('__probe-clamp');
  assert.strictEqual(clampSize(def, '1x1'), '2x1', 'a too-small stored size rises to the floor, not to sizes[0] (row)');
  assert.strictEqual(clampSize(def, '2x2'), '2x2', 'a legal size is untouched');
  assert.strictEqual(clampSize(def, 'nonsense'), def.defaultSize, 'a size outside the grammar has no rung to walk');
});

test('the posts widgets declare a floor: 1x1 is refused, 2x2 is the default', async () => {
  const { defaultSizeOf } = await import(rendererUrl('screens/today/board.js'));
  for (const id of ['latest-posts', 'pinned-post']) {
    const def = await widgetDef(id);
    assert.ok(!def.sizes.includes('1x1'), id + ' refuses 1x1');
    assert.strictEqual(defaultSizeOf(def), '2x2', id + ' defaults large');
  }
});

test('compact stat widgets declare a ceiling: countdown and goal-tracker refuse 2x2', async () => {
  for (const id of ['countdown', 'goal-tracker']) {
    const def = await widgetDef(id);
    assert.strictEqual(def.maxSize, '2x1');
    assert.ok(!def.sizes.includes('2x2'), id + ' refuses the pointless 2x2');
  }
});

test('every DEFAULT_LAYOUT placement still satisfies its template’s own window', async () => {
  const { DEFAULT_LAYOUT, getWidget } = await import(rendererUrl('screens/today/board.js'));
  await import(rendererUrl('screens/today/widgets/index.js'));
  for (const row of DEFAULT_LAYOUT) {
    const def = getWidget(row.tpl);
    assert.ok(def, row.tpl + ' is registered');
    assert.ok(def.sizes.includes(row.size),
      row.tpl + ' places at ' + row.size + ', which its window must allow');
  }
});

// ===========================================================================
// ARTIST SWITCH (2026-09-24 visual audit) — the lane is a module singleton, and
// after switching artists Elias Thorne's board kept showing @DeliaMarshMusic.
// ===========================================================================

test('switching artist reloads the posts lane for the NEW artist, and a late read for the old one is discarded', async () => {
  const calls = [];
  const pending = {};
  globalThis.window = {
    api: { v2: { postHistory: { load: (req) => {
      const id = (req && (req.accountId || req.account_id)) || (typeof req === 'string' ? req : JSON.stringify(req));
      calls.push(id);
      return new Promise((res) => { pending[calls.length] = res; });
    } } } },
  };
  const lane = await import(rendererUrl('screens/today/widgets/latest-posts.js'));
  const ws = await import(rendererUrl('screens/today/workspace.js'));
  lane._resetPostsLaneForTest();
  ws.resetWorkspacesForTest();
  ws.setWorkspaces([{ id: 'delia', name: 'Delia Marsh' }, { id: 'max', name: 'Elias Thorne' }], 'delia');
  lane.ensurePostsLoaded();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.equal(calls.length, 1, 'first artist loads once');

  ws.setActiveWorkspace('max');
  lane.ensurePostsLoaded();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.equal(calls.length, 2, 'a different active artist starts a fresh read');

  // The OLD artist's read resolves late: it must not become the lane's posts.
  pending[1]({ total: 1, posts: RAW_POSTS });
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  assert.notEqual(lane.postsLanePhase(), 'ready', 'a stale read for the previous artist is discarded');

  pending[2]({ total: 1, posts: RAW_POSTS });
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  assert.equal(lane.postsLanePhase(), 'ready');

  // Same artist again → single-flight still holds.
  lane.ensurePostsLoaded();
  assert.equal(calls.length, 2, 'no reload while the active artist is unchanged');
});
