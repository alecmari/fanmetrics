'use strict';

// tests/opt-u9-content-toolbar-paging.test.js — optimize-16 unit U9 (Content).
//
// Pins the owner items this unit closed:
//   15  one filter row (search · persona · platform · account · window ·
//       Filters · Clear); the honesty chips live behind ONE ⓘ (`scope`) next
//       to the count, not in a row of their own.
//   16  platform chips come from platforms with posts; no "0" chip.
//   17  post-type categories match the stored tokens (song/long/repost) and
//       "Videos" is every non-short video, not "long-form YouTube only".
//   18  paging: the adapter walks the read model's offset/limit past the old
//       400 cap, and the "N older · Load 400 more" note is the true remainder.
//   19  a cover URL shared by posts published weeks apart is a placeholder,
//       not a picture of any one of them.
//   20  the refnote is inside the right rail, not a band under the panes.
//   21  the calendar's failed-run stamp is gone; the counts are in the tooltip.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const url = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);
const ADAPTER = url('adapters/content-adapter.js');
const FILTERS = url('screens/content/filters.js');
const CALENDAR = url('screens/content/calendar.js');
const CAL_ADAPTER = url('adapters/content-calendar-adapter.js');
const CLOCK = url('adapters/_shared/dataset-clock.js');

// A read-model double that honours limit/offset exactly like
// post-history-read-model.js (limit clamped at 500).
function readModelDouble(rows, calls) {
  return async (_id, opts) => {
    calls.push({ ...opts });
    const limit = Math.min(opts.limit ?? 50, 500);
    const offset = opts.offset ?? 0;
    return { accountId: 'a', total: rows.length, posts: rows.slice(offset, offset + limit), aggregates: null };
  };
}

function makeRows(n) {
  const out = [];
  const t0 = Date.parse('2026-09-01T00:00:00Z');
  for (let i = 0; i < n; i += 1) {
    const plat = i % 3 === 0 ? 'tiktok' : (i % 3 === 1 ? 'instagram' : 'youtube');
    out.push({
      id: 1000 + i,
      platform: plat,
      basePlatform: plat,
      caption: `post ${i}`,
      publishedAt: new Date(t0 - i * 86400000).toISOString(),
      postType: plat === 'tiktok' ? 'short' : (plat === 'instagram' ? 'video' : null),
      views: 10 + i,
    });
  }
  return out;
}

async function withApi(rows, accounts, fn) {
  const calls = [];
  global.window = {
    api: {
      v2: {
        postHistory: { load: readModelDouble(rows, calls) },
        personas: { list: async () => ({ personas: [] }) },
      },
      accounts: { list: async () => ({ accounts, revision: 1 }) },
    },
  };
  try {
    return await fn(calls);
  } finally {
    delete global.window;
    const { resetDatasetClock } = await import(CLOCK);
    resetDatasetClock();
  }
}

// ── 18 · paging ─────────────────────────────────────────────────────────────

test('U9/18: one page by default — 400 of 1,209 shown, the remainder is the true total minus shown', async () => {
  const { loadContentVM, CONTENT_DISPLAY_CAP } = await import(ADAPTER);
  const rows = makeRows(1209);
  await withApi(rows, [], async (calls) => {
    const vm = await loadContentVM('a');
    assert.equal(CONTENT_DISPLAY_CAP, 400);
    assert.equal(vm.shown, 400);
    assert.equal(vm.total, 1209);
    assert.equal(vm.hidden, 809);
    assert.equal(vm.nextPage, 400, 'one page is the next step');
    assert.equal(calls.length, 1);
    assert.deepEqual([calls[0].limit, calls[0].offset], [400, 0]);
  });
});

test('U9/18: a raised limit walks offset/limit in <=500-row calls, newest first, no duplicates', async () => {
  const { loadContentVM } = await import(ADAPTER);
  const rows = makeRows(1209);
  await withApi(rows, [], async (calls) => {
    const vm = await loadContentVM('a', { limit: 1600 });
    assert.equal(vm.shown, 1209, 'every post is reachable');
    assert.equal(vm.hidden, 0);
    assert.equal(vm.nextPage, 0);
    assert.ok(calls.every((c) => c.limit <= 500), 'never asks the read model past its clamp');
    assert.deepEqual(calls.map((c) => c.offset), [0, 500, 1000]);
    const ids = vm.posts.map((p) => p.postId);
    assert.equal(new Set(ids).size, ids.length, 'no row loaded twice');
    assert.equal(vm.posts[0].postId, 1000, 'newest first, so ids on screen do not move');
    assert.equal(vm.posts[400].id, 400, 'universe ids stay the load index');
  });
});

test('U9/18: the last step is the true remainder, not a full page', async () => {
  const { loadContentVM } = await import(ADAPTER);
  await withApi(makeRows(1209), [], async () => {
    const vm = await loadContentVM('a', { limit: 800 });
    assert.equal(vm.hidden, 409);
    assert.equal(vm.nextPage, 400);
    const vm2 = await loadContentVM('a', { limit: 1000 });
    assert.equal(vm2.hidden, 209);
    assert.equal(vm2.nextPage, 209);
  });
});

test('U9/18: paging is real — older posts arrive on the read model offset and are appended; the toolbar has no "Load 400 more"', async () => {
  // 2026-09-25 optimize-16 w2a1: DESIGN-1.6 §5.3 "paging is real (no 'Load 400
  // more')". loadMorePosts reads the NEXT page at offset = loaded, appends it,
  // and a count that more pages could raise is marked "+" (the grid head; the
  // Window menu that also marked it is retired, 1.9 Plan D Content Task 3).
  const { loadContentVM, loadMorePosts } = await import(ADAPTER);
  const F = await import(FILTERS);
  await withApi(makeRows(1209), [], async (calls) => {
    const vm = await loadContentVM('a');
    const html = F.renderContentFilterBar(F.initContentFilters(), vm, {});
    // 1.9 Plan D Content Task 5 (P9, design review M1): a capped universe says
    // so under the field, with Read older posts inline (one page, never a
    // reload); still no "Load 400 more".
    assert.match(html, /data-reach>Read 400 of 1,209 uploads\. <button[^>]*data-action="content-loadmore"/);
    assert.doesNotMatch(html, /Load 400 more/);
    assert.equal(vm.complete, false, 'more pages exist');
    assert.match(html, /data-window-line/, 'the window is said in one line');
    calls.length = 0;
    const more = await loadMorePosts(vm);
    assert.deepEqual(calls.map((c) => c.offset), [400], 'one read, at the offset already loaded');
    assert.equal(more.posts.length, 800);
    assert.equal(new Set(more.posts.map((p) => p.postId)).size, 800, 'no row loaded twice');
    assert.equal(more.posts[0], vm.posts[0], 'the loaded rows are kept, not re-read');
    assert.equal(more.hidden, 409);
    const all = await loadMorePosts(await loadMorePosts(more));
    assert.equal(all.complete, true);
    assert.equal(all.posts.length, 1209);
    assert.equal(all.hidden, 0, 'everything read');
    // Review I-5: the All window counts what is loaded, marked "+" while more
    // exist (the one uploads count; the field draws none while capped), and
    // no "+" once everything is read.
    const life = F.setWin(F.initContentFilters(), 'life');
    assert.match(F.renderContentFilterBar(life, vm, {}), /data-window-line><span class="ctnt-winline__count" id="content-window-count" aria-live="polite" aria-atomic="true">400\+ uploads<\/span> · /);
    assert.doesNotMatch(F.renderContentFilterBar(life, vm, {}), /id="content-filter-count"/);
    const done = F.renderContentFilterBar(life, all, {});
    assert.match(done, /data-window-line><span class="ctnt-winline__count">1,209 uploads<\/span> · /);
    assert.doesNotMatch(done, /data-window-line><span[^>]*>[^<]*\+/);
    assert.doesNotMatch(done, /id="content-window-count"/, 'the field count is the live one once complete');
  });
});

// ── 16 · platform chips ────────────────────────────────────────────────────

test('U9/16: platform chips and account rows come from platforms WITH posts; no zero chip', async () => {
  const { loadContentVM } = await import(ADAPTER);
  const F = await import(FILTERS);
  const accounts = [{
    id: 'a',
    platforms: {
      tiktok: { username: '@tt' }, instagram: { username: '@ig' }, youtube: { username: '@yt' },
      spotify: { username: 'Artist' }, youtubemusic: { username: 'https://music.youtube.com/x' },
    },
  }];
  await withApi(makeRows(30), accounts, async () => {
    const vm = await loadContentVM('a');
    assert.deepEqual(vm.plats, ['instagram', 'tiktok', 'youtube']);
    assert.ok(!vm.accounts.includes('spotify') && !vm.accounts.includes('youtubemusic'),
      'a roster account with no post is not a Content account');
    const html = F.renderContentFilterBar(F.initContentFilters(), vm, {});
    assert.doesNotMatch(html, /data-action="plat" data-p="spotify"/);
    assert.doesNotMatch(html, /aria-label="[^"]*— 0 posts"/, 'no chip prints a zero count at rest');
  });
});

// ── 17 · post-type categories ──────────────────────────────────────────────

test('U9/17: renderer categories match the stored tokens and the platform NULL routes', async () => {
  const { contentTypeCategory, CONTENT_TYPE_CATS } = await import(ADAPTER);
  assert.equal(contentTypeCategory('youtubemusic', 'song'), 'track');
  assert.equal(contentTypeCategory('youtube', 'Long'), 'video');
  assert.equal(contentTypeCategory('facebook', 'Repost'), 'post');
  assert.equal(contentTypeCategory('instagram', 'video'), 'video', 'an Instagram video is a video');
  assert.equal(contentTypeCategory('twitch', 'video'), 'video');
  assert.equal(contentTypeCategory('facebook', 'Reel'), 'reel');
  assert.equal(contentTypeCategory('tiktok', null), 'reel');
  assert.equal(contentTypeCategory('youtube', ''), 'video');
  assert.equal(contentTypeCategory('soundcloud', null), 'track');
  assert.equal(contentTypeCategory('facebook', null), 'post');
  assert.equal(contentTypeCategory('instagram', 'hologram'), 'other', 'an unmapped token is never silently a post');
  const videos = CONTENT_TYPE_CATS.find((c) => c.id === 'video');
  assert.doesNotMatch(videos.desc, /long-form YouTube only/i);
  assert.match(videos.desc, /Instagram/);
});

test('U9/17: the shared backend taxonomy knows song / long / repost', () => {
  const { classifyPostType, resolveTypeTokenSet } = require('../electron/v2/db/helpers/post-type-category');
  assert.equal(classifyPostType('youtubemusic', 'song'), 'track');
  assert.equal(classifyPostType('youtube', 'Long'), 'video');
  assert.equal(classifyPostType('facebook', 'Repost'), 'post');
  assert.ok(resolveTypeTokenSet('video').has('long'));
});

test('U9/17: the filter field offers the stored types; picking one filters every view', async () => {
  // 1.9 Plan D Content Task 4: the Type menu is a Type token in the one K4
  // filter field, in the platform's own words (Reel, Short, Video…); an
  // Instagram 'video' with a /reel/ link is a Reel (HARD-017).
  const { loadContentVM } = await import(ADAPTER);
  const F = await import(FILTERS);
  const FF = await import(url('screens/content/filter-field.js'));
  await withApi(makeRows(30), [], async () => {
    const vm = await loadContentVM('a');
    assert.deepEqual(vm.cats.slice().sort(), ['reel', 'video'], 'only the categories the posts carry');
    assert.deepEqual(vm.types, ['Video'], 'TikTok shorts, Instagram and YouTube videos are all Video');
    let st = F.initContentFilters();
    const html = F.renderContentFilterBar(st, vm, {});
    assert.doesNotMatch(html, /data-action="cmenu"/, 'no Type menu');
    assert.match(html, /id="content-filter-input"/);
    const rows = FF.suggestFor('type:', vm).map((r) => r.label);
    assert.deepEqual(rows, ['Type: Video']);
    assert.equal(FF.suggestFor('photo', vm).some((r) => r.key === 'type'), false, 'a type no post carries is not offered');
    st = FF.applyTokens(st, [{ key: 'type', value: 'Video' }]);
    const vis = F.visiblePosts(st, vm);
    assert.ok(vis.length > 0 && vis.every((p) => p.typeLabel === 'Video'));
    assert.equal(F.activeCount(st), 1);
    assert.equal(F.filtering(st), true);
    assert.deepEqual(F.resetFilters(st).types, []);
    assert.match(F.renderContentFilterBar(st, vm, {}), /Type: Video/, 'the type is a token in the field');
  });
});

// ── 15 · one filter row, honesty behind one ⓘ ─────────────────────────────

test('U9/15: one field, then the window line with the order (Posts view)', async () => {
  // 1.9 Plan D Content Task 4: the five toolbar menus (Search captions,
  // Scope, Type, Sort, Cards show) are one K4 filter field; the window line
  // under it ends with the order segmented in the Posts view. Still no
  // honesty-chip row and no uppercase labels.
  const { loadContentVM } = await import(ADAPTER);
  const F = await import(FILTERS);
  await withApi(makeRows(1209), [], async () => {
    const vm = await loadContentVM('a');
    const html = F.renderContentFilterBar(F.initContentFilters(), vm, {});
    assert.doesNotMatch(html, /class="nchip/, 'no honesty chip row');
    assert.doesNotMatch(html, /class="ctnt-title"|id="content-xtabs"/);
    assert.doesNotMatch(html, /data-action="cmenu"|id="content-search-input"/, 'no menus, no separate search');
    const order = ['id="content-filter-input"', 'data-window-line', 'data-action="content-sort"'];
    let at = -1;
    for (const mark of order) {
      const i = html.indexOf(mark);
      assert.ok(i > at, `${mark} is drawn, in order`);
      at = i;
    }
    assert.doesNotMatch(html, /class="flabel"/, 'no stacked uppercase group labels');
    const table = F.renderContentFilterBar(F.setView(F.initContentFilters(), 'table'), vm, {});
    assert.doesNotMatch(table, /data-action="content-sort"/, 'the order belongs to the Posts view');
    assert.match(table, /data-action="thstep"/, 'the Table keeps its minimum-views threshold');
  });
});

test('U9/15: the scope ⓘ composes the cap, coverage and hidden-by-filter bodies', async () => {
  const { popContent } = await import(url('components/popover-content.js'));
  await import(url('screens/content/pop-keys.js'));
  const { loadContentVM } = await import(ADAPTER);
  const F = await import(FILTERS);
  await withApi(makeRows(1209), [], async () => {
    const vm = await loadContentVM('a');
    const st = F.toggleType(F.initContentFilters(), 'reel');
    const body = popContent('scope', { fs: st, vm });
    assert.match(body, /809 of 1,209 posts on the record are not loaded/);
    assert.match(body, /Coverage/);
    assert.match(body, /hidden by the current chips/);
  });
});

// ── 19 · placeholder covers ────────────────────────────────────────────────

test('U9/19: one cover URL on posts weeks apart is a placeholder; a same-day duplicate keeps its cover', async () => {
  const { loadContentVM } = await import(ADAPTER);
  const PH = 'https://static.example/rsrc/placeholder.webp';
  const REAL = 'https://cdn.example/real.jpg';
  const rows = [
    { id: 1, platform: 'facebook', basePlatform: 'facebook', caption: 'a', publishedAt: '2026-08-30T00:00:00Z', coverUrl: PH },
    { id: 2, platform: 'facebook', basePlatform: 'facebook', caption: 'b', publishedAt: '2026-04-01T00:00:00Z', coverUrl: PH },
    { id: 3, platform: 'facebook', basePlatform: 'facebook', caption: 'c', publishedAt: '2026-06-24T00:00:00Z', coverUrl: REAL },
    { id: 4, platform: 'facebook', basePlatform: 'facebook', caption: 'c', publishedAt: '2026-06-23T00:00:00Z', coverUrl: REAL },
  ];
  await withApi(rows, [], async () => {
    const vm = await loadContentVM('a');
    const by = Object.fromEntries(vm.posts.map((p) => [p.postId, p]));
    assert.equal(by[1].cover, null);
    assert.equal(by[2].cover, null);
    assert.equal(by[1].coverShared, 2);
    assert.equal(by[3].cover, REAL, 'a duplicate row of one post keeps its picture');
    assert.equal(by[4].cover, REAL);
    assert.equal(vm.sharedCoverPosts, 2);
  });
});

// ── 20 · refnote placement ─────────────────────────────────────────────────

test('U9/20: the refnote closes the right rail and is short; the chassis has no fourth row', () => {
  const view = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/content/view.js'), 'utf8');
  // 2026-09-24 optimize-16 Scroll K: the rail pane no longer scrolls on its own
  // (it sits in the one sticky `.ctnt-detail`, which carries the only key).
  assert.match(view, /id="content-side">\$\{railHtml\}\$\{_refnote\(view\)\}/);
  assert.doesNotMatch(view, /one post universe · figures as captured/);
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-content.css'), 'utf8');
  const rule = css.match(/\n\.ctnt-chassis \{([^}]*)\}/);
  assert.ok(rule, '.ctnt-chassis rule present');
  // 2026-09-24 optimize-16 Scroll K: three rows still (no fourth), but the
  // last no longer bounds a fixed-height frame — the chassis grows in the plane.
  assert.match(rule[1], /grid-template-rows:\s*auto auto auto;/);
});

// ── 21 · calendar run health ───────────────────────────────────────────────

test('U9/21: a failed-run day draws the striped edge only; the counts are in its tooltip', async () => {
  const { renderContentCalendar } = await import(CALENDAR);
  const { coverageFromUniverse } = await import(CAL_ADAPTER);
  const posts = [
    { id: 0, pk: 'instagram', bp: 'instagram', d: '2026-06-04', caption: 'x' },
    { id: 1, pk: 'tiktok', bp: 'tiktok', d: '2026-06-10', caption: 'y' },
  ];
  const vm = { win: { from: '2026-06-01', to: '2026-06-30' }, total: 2, shown: 2, hidden: 0, posts };
  const cov = coverageFromUniverse(vm);
  cov.ok = true;
  cov.sources = { activity: true, coverage: false, sync: false };
  cov.newestCap = '2026-06-30';
  cov.capByDay = { '2026-06-04': { runs: 3, failed: 2 }, '2026-06-10': { runs: 2, failed: 0 } };
  cov.capDays = ['2026-06-04', '2026-06-10'];
  vm.coverage = cov;
  const html = renderContentCalendar({
    fs: { persona: 'all', plats: [], accts: [], win: 'life', view: 'calendar' },
    vm, rail: null, ctx: { contentCalMonth: '2026-06' },
  });
  assert.doesNotMatch(html, /captick-n/, 'no failed/total stamp inside a cell');
  assert.doesNotMatch(html, />2\/3</);
  assert.match(html, /class="captick fail" role="img" aria-label="Capture session · 3 runs · 2 failed"/);
  assert.match(html, /data-d="2026-06-04"[^>]*title="[^"]*3 capture runs, 2 failed"/);
  assert.match(html, /data-d="2026-06-10"[^>]*title="[^"]*2 capture runs"/);
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/22-content-cal.css'), 'utf8');
  assert.match(css, /\.captick\.fail \{\s*background: repeating-linear-gradient/, 'the failed edge has a non-colour (stripe) channel');
});
