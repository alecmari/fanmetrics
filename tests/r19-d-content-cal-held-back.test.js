'use strict';

// tests/r19-d-content-cal-held-back.test.js — 1.9 Plan D, Content
// whole-branch fix wave (review I-1). Calendar: "No posts this month." is
// never drawn for a month whose posts sit behind the display cap; that month
// says what its "posts held back" chip says, with Read older posts. A month
// inside the loaded range with no post still says "No posts this month."
// (from the review's probe wb-cal-capped).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const ARTIST = 'artist-1';
function row(o) {
  return { id: o.id, platform: 'instagram', basePlatform: 'instagram', postType: 'video', handle: 'artist', caption: `post ${o.id}`, captionMissing: false, groupId: null, publishedAt: o.at, url: null, coverUrl: null, likes: 10, comments: 3, views: 100, shares: 2, saves: 1, capturedAt: '2026-09-21T18:05:00.000Z', history: [], sourceFacts: null };
}
const ROWS = [row({ id: 1, at: '2026-07-14T18:00:00.000Z' }), row({ id: 2, at: '2026-09-12T18:00:00.000Z' })];

let M;
test.before(async () => {
  M = {
    V: await import(url('screens', 'content', 'view.js')), R: await import(url('screens', 'content', 'rail.js')),
    F: await import(url('screens', 'content', 'filters.js')), A: await import(url('adapters', 'content-adapter.js')),
    CA: await import(url('adapters', 'content-calendar-adapter.js')),
  };
  await import(url('screens', 'content', 'handlers.js'));
  await import(url('screens', 'content', 'calendar.js'));
});

async function pane(month, total) {
  global.window = { api: { v2: { postHistory: { load: async (_id, o) => ({ accountId: ARTIST, total, posts: (o.platform == null ? ROWS : []).slice(o.offset || 0, (o.offset || 0) + o.limit), aggregates: null, window: { anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: '2026-09-21' } }) }, personas: { list: async () => ({ personas: [] }) } }, accounts: { list: async () => ({ accounts: [], revision: 1 }) } } };
  const vm = await M.A.loadContentVM(ARTIST, { limit: 400 });
  delete global.window;
  const cov = M.CA.coverageFromUniverse(vm);
  vm.coverage = { ...cov, oldestCap: '2026-03-02', capDays: [], capByDay: {}, sources: { activity: true, coverage: true, sync: false }, ok: true };
  const ctx = { route: 'content', activeArtistId: ARTIST, collectRole: 'writer', editionRole: 'writer', contentUniverse: vm, contentFilters: { ...M.F.initContentFilters(), view: 'calendar' }, contentRail: M.R.initContentRail(), mediaCache: {}, contentCalMonth: month };
  const doc = new KitDocument();
  await mount(doc, M.V.renderContentView(vm, ctx));
  return { doc, el: doc.querySelector('#content-calpane'), cov };
}

test('a whole month behind the display cap says it is held back, with Read older posts; never "No posts this month."', async () => {
  const { el, cov } = await pane('2026-05', 900);
  assert.ok(cov.cappedBefore, 'the universe is capped');
  const txt = el ? el.textContent : '';
  assert.doesNotMatch(txt, /No posts this month/);
  const empty = el.querySelector('.kit-empty');
  assert.ok(empty, 'one kit line');
  assert.match(empty.textContent, /Posts held back by the display cap\./);
  assert.match(empty.textContent, /The record keeps the newest 2 of 900 posts; this whole month falls outside that cap\./);
  const door = empty.querySelector('[data-action="content-loadmore"]');
  assert.ok(door, 'Read older posts');
  assert.match(door.textContent, /Read older posts/);
  assert.match(txt, /posts held back by the display cap/, 'the chip says the same');
});

test('a month inside the loaded range with no post still says "No posts this month."', async () => {
  const { el } = await pane('2026-08', 900);
  assert.match(el.textContent, /No posts this month\./);
  assert.doesNotMatch(el.querySelector('.kit-empty').textContent, /display cap/);
});

test('every post loaded: an empty month is "No posts this month." (no cap)', async () => {
  const { el, cov } = await pane('2026-05', 2);
  assert.ok(!cov.cappedBefore, 'not capped');
  assert.match(el.textContent, /No posts this month\./);
});
