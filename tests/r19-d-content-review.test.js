'use strict';

// tests/r19-d-content-review.test.js — 1.9 Plan D, Content Task 11: one
// review region (#content-review) under the dot strip, closed by default:
// "To review: 12 marked removed · 3 possible duplicates". Opening it lists the
// posts marked removed (platform, day, caption quote, "Marked removed on …",
// never a restore) and the possible duplicates (Merge and Not the same, with
// Undo; a reader sees the lists and no buttons). A count that could not be
// read is null, never 0, and its half of the line is left out; nothing to
// review draws no region at all. The saved-vs-profile coverage table is its
// own quiet line ([data-coverage-line]) above, whatever the review counts
// (design review M6); the old grid head is gone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const read = (...p) => fs.readFileSync(path.join(SOCIAL, ...p), 'utf8');

let P; let F; let A; let RA; let RV; let EV; let U;
test.before(async () => {
  P = await import(url('screens', 'content', 'posts.js'));
  F = await import(url('screens', 'content', 'filters.js'));
  A = await import(url('adapters', 'content-adapter.js'));
  RA = await import(url('adapters', 'content-removed-adapter.js'));
  RV = await import(url('screens', 'content', 'review.js'));
  EV = await import(url('core', 'events.js'));
  U = await import(url('core', 'undo-stack.js'));
  await import(url('screens', 'content', 'handlers.js'));
});
test.afterEach(() => { delete global.window; });

const ART = 'artist-1';
const PKS = ['instagram', 'tiktok', 'youtube', 'facebook'];

function row(o) {
  return {
    id: o.id, platform: o.pk || 'instagram', basePlatform: o.pk || 'instagram', postType: 'video', handle: 'artist',
    caption: o.caption || `post ${o.id}`, captionMissing: false, groupId: null,
    publishedAt: `2026-09-${String(20 - (o.id % 15)).padStart(2, '0')}T18:00:00.000Z`,
    url: `https://example.test/${o.id}`, coverUrl: null,
    likes: 10, comments: 1, views: 100, shares: null, saves: null,
    capturedAt: '2026-09-21T18:05:00.000Z', history: [],
  };
}

async function universe(rows) {
  global.window = { api: { v2: {
    postHistory: { load: async (_id, o) => ({
      accountId: ART, total: rows.length, posts: (o.platform == null ? rows : []).slice(o.offset || 0, (o.offset || 0) + o.limit),
      aggregates: null, window: { anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: '2026-09-21' },
    }) },
    personas: { list: async () => ({ personas: [] }) },
  }, accounts: { list: async () => ({ accounts: [], revision: 1 }) } } };
  const vm = await A.loadContentVM(ART, { limit: 400 });
  delete global.window;
  return vm;
}

const fsWith = (o = {}) => ({ ...F.setWin(F.initContentFilters(), '90d'), ...o });
const renderGrid = (vm, ctx = {}) => P.renderPostsWorkspace({ fs: fsWith(), vm, ctx: { activeArtistId: ART, mediaCache: {}, ...ctx } });
async function dom(html) { const doc = new KitDocument(); await mount(doc, html); return doc; }

const COV_OK = { accountId: ART, ok: true, status: 'ready', basis: 'dashboard', saved: { instagram: 900, tiktok: 410, youtube: 200, facebook: 100 }, reported: {}, oldest: {} };

function removedPosts(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: 900 + i, platform: PKS[i % 4], caption: i === 0 ? 'Gone <b>soon</b>' : `Removed ${i}`,
    publishedAt: `2026-10-${String(10 + i).padStart(2, '0')}T15:00:00.000Z`, removedAt: '2026-11-02T16:00:00.000Z',
  }));
}

const SUGGESTIONS = [
  { suggestionId: 's1', postIds: [1, 2], reason: 'Captions start the same way', members: [
    { postId: 1, platform: 'instagram', publishedAt: '2026-09-19T18:00:00.000Z', caption: 'Tour <starts>' },
    { postId: 2, platform: 'tiktok', publishedAt: '2026-09-18T18:00:00.000Z', caption: 'Tour starts' }] },
  { suggestionId: 's2', postIds: [3, 4], reason: 'Same video', members: [
    { postId: 3, platform: 'youtube', publishedAt: '2026-09-17T18:00:00.000Z', caption: 'Single out' },
    { postId: 4, platform: 'facebook', publishedAt: '2026-09-16T18:00:00.000Z', caption: 'Single out now' }] },
  { suggestionId: 's3', postIds: [5, 6], reason: 'Same video', members: [
    { postId: 5, platform: 'instagram', publishedAt: '2026-09-15T18:00:00.000Z', caption: 'Live' },
    { postId: 6, platform: 'tiktok', publishedAt: '2026-09-14T18:00:00.000Z', caption: 'Live' }] },
];

const READY = (o = {}) => ({ accountId: ART, status: 'ready', removed: 12, duplicates: 3, suggestions: SUGGESTIONS, rulesVersion: 3, ...o });
const LIST = (n = 12) => ({ accountId: ART, status: 'ready', posts: removedPosts(n), total: n });
const writer = { v2: { postGroups: { create() {}, split() {}, undo() {} } } };
const asWriter = () => { global.window = { api: writer }; };

async function vm4() { return universe(PKS.map((pk, i) => row({ id: i + 1, pk }))); }

// ── the adapter: contentReviewCounts ────────────────────────────────────────

function api({ total = 12, groups = SUGGESTIONS, histFail = false, sugFail = false } = {}) {
  const calls = [];
  global.window = { api: { v2: {
    postHistory: { load: async (...a) => { calls.push(['postHistory', ...a]); if (histFail) throw new Error('x'); return { total, posts: total ? [{ id: 9, platform: 'instagram', caption: 'c', publishedAt: null, removedAt: '2026-11-02T00:00:00.000Z' }] : [] }; } },
    postGroups: { suggest: async (...a) => { calls.push(['suggest', ...a]); if (sugFail) return { error: 'x' }; return { groups, rulesVersion: 3 }; } },
  } } };
  return calls;
}

test('contentReviewCounts: null with no artist; otherwise both counts from one removed read and the suggestions', async () => {
  api();
  assert.equal(await RA.contentReviewCounts(null), null);
  const calls = api({ total: 12 });
  assert.deepEqual(await RA.contentReviewCounts(ART), { removed: 12, duplicates: 3 });
  assert.deepEqual(calls.find((c) => c[0] === 'postHistory'), ['postHistory', ART, { removed: true, limit: 1, offset: 0 }]);
  assert.deepEqual(calls.find((c) => c[0] === 'suggest'), ['suggest', ART]);
  api({ total: 0, groups: [] });
  assert.deepEqual(await RA.contentReviewCounts(ART), { removed: 0, duplicates: 0 });
});

test('one count unread gives null for that field, never 0, and the line drops that half', async () => {
  api({ histFail: true });
  const a = await RA.contentReviewCounts(ART);
  assert.deepEqual(a, { removed: null, duplicates: 3 });
  assert.equal(RV.reviewLine(a), 'To review: 3 possible duplicates');
  api({ sugFail: true });
  const b = await RA.contentReviewCounts(ART);
  assert.deepEqual(b, { removed: 12, duplicates: null });
  assert.equal(RV.reviewLine(b), 'To review: 12 marked removed, all time');
  assert.equal(RV.reviewLine({ removed: null, duplicates: null }), null);
  assert.equal(RV.reviewLine({ removed: 1, duplicates: 1 }), 'To review: 1 marked removed, all time · 1 possible duplicate');
  assert.equal(RV.reviewLine({ removed: 1210, duplicates: 0 }), 'To review: 1,210 marked removed, all time');
});

test('loadReviewFacts carries the same suggestions the duplicates count is taken from', async () => {
  api();
  const f = await RA.loadReviewFacts(ART);
  assert.equal(f.duplicates, f.suggestions.length);
  assert.deepEqual(f.suggestions.map((s) => s.suggestionId), ['s1', 's2', 's3']);
  assert.equal(f.rulesVersion, 3);
});

// ── the region ──────────────────────────────────────────────────────────────

test('the disclosure line counts both lists and is closed by default', async () => {
  const vm = await vm4();
  const doc = await dom(renderGrid(vm, { contentReview: READY() }));
  const region = doc.querySelector('#content-review');
  assert.ok(region);
  const btn = region.querySelector('[data-action="content-review-open"]');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(btn.getAttribute('aria-controls'), 'content-review-body');
  assert.match(btn.textContent, /^To review: 12 marked removed, all time · 3 possible duplicates/);
  assert.equal(doc.querySelector('#content-review-body'), null, 'closed: no list drawn');
});

test('zero removed and zero duplicates: no review region, but the coverage line is still drawn', async () => {
  const vm = await vm4();
  const doc = await dom(renderGrid(vm, { contentReview: READY({ removed: 0, duplicates: 0, suggestions: [] }), contentCoverage: COV_OK }));
  assert.equal(doc.querySelector('#content-review'), null);
  assert.match(doc.querySelector('[data-coverage-line]').textContent, /^Saved 1,610 posts across 4 accounts/);
});

test('both counts unread, or still reading: no region (never an empty state, never a 0)', async () => {
  const vm = await vm4();
  for (const rv of [READY({ removed: null, duplicates: null, suggestions: null }), { accountId: ART, status: 'loading' }, READY({ accountId: 'artist-2' })]) {
    const html = renderGrid(vm, { contentReview: rv });
    assert.doesNotMatch(html, /id="content-review"/);
  }
});

test('the coverage line opens the per-account table', async () => {
  const vm = await vm4();
  const ctx = { activeArtistId: ART, contentCoverage: COV_OK, contentUniverse: vm, contentFilters: fsWith() };
  const closed = await dom(renderGrid(vm, ctx));
  const sum = closed.querySelector('[data-coverage-line] [aria-expanded]');
  assert.equal(sum.getAttribute('aria-expanded'), 'false');
  assert.equal(sum.getAttribute('data-action'), 'content-cov-toggle');
  EV.getRegisteredAction('content-cov-toggle', 'content')(sum, ctx, 'click');
  assert.equal(ctx.contentCovOpen, true);
  const doc = await dom(renderGrid(vm, ctx));
  assert.deepEqual([...doc.querySelectorAll('[data-coverage-line] thead th')].map((t) => t.textContent), ['Account', 'Saved', 'Of the profile’s count']);
});

test('the coverage line keeps its reading and retry states; with no saved total it reads "Posts saved in the app"', async () => {
  const vm = await vm4();
  const reading = renderGrid(vm, { contentCovOpen: true });
  assert.match(reading, /data-coverage-line[\s\S]*Posts saved in the app[\s\S]*Reading the saved counts…/);
  const failed = renderGrid(vm, { contentCovOpen: true, contentCoverage: { accountId: ART, ok: false, status: 'error' } });
  assert.match(failed, /Couldn’t read the saved counts\. <button type="button" class="ctnt-link" data-action="content-cov-retry">Retry<\/button>/);
});

test('the old grid head is gone; the coverage line sits above the strip, the review region under it, then the cards', async () => {
  const vm = await vm4();
  const { groups } = P.postGroupsFor(fsWith(), vm);
  const map = new Map(groups.map((g) => [g.key, { byPost: new Map(g.uploads.map((u) => [Number(u.postId), { ratio: 1.5, basis: 'same_age' }])) }]));
  const html = renderGrid(vm, { contentReview: READY(), contentCoverage: COV_OK, contentPerf: { accountId: ART, map } });
  assert.doesNotMatch(html, /ctnt-grid__head/);
  assert.doesNotMatch(html, /content-sug-toggle|class="ctnt-sug/, 'the old suggestion row moved into the review region');
  const cov = html.indexOf('data-coverage-line');
  const strip = html.indexOf('class="ctnt-strip"');
  const review = html.indexOf('id="content-review"');
  const cards = html.indexOf('data-list-keys');
  assert.ok(cov >= 0 && strip > cov && review > strip && cards > review, `${cov} ${strip} ${review} ${cards}`);
});

test('opened: 12 removed rows with "Marked removed on" days, the caption a quote, and no restore', async () => {
  const vm = await vm4();
  asWriter();
  const doc = await dom(renderGrid(vm, { contentReview: READY(), contentReviewOpen: true, contentReviewRemoved: LIST(12) }));
  const region = doc.querySelector('#content-review');
  assert.equal(region.querySelector('[data-action="content-review-open"]').getAttribute('aria-expanded'), 'true');
  const rows = region.querySelectorAll('[data-removed-row]');
  assert.equal(rows.length, 12);
  for (const r of rows) assert.match(r.textContent, /Marked removed on Nov 2/);
  assert.match(rows[0].textContent, /Instagram/);
  assert.match(rows[0].textContent, /Oct 10/);
  assert.equal(rows[0].querySelector('q').textContent, 'Gone <b>soon</b>', 'escaped, drawn as the owner’s words');
  const removedPart = region.querySelector('[data-review-removed]');
  assert.equal(removedPart.querySelectorAll('button').length, 0, 'no restore, no action on a removed row');
  assert.doesNotMatch(region.textContent, /restore|put back|undelete/i);
});

test('a removed list longer than one page says how much is shown and reads more on request', async () => {
  const vm = await vm4();
  const list = { ...LIST(50), total: 73 };
  const html = renderGrid(vm, { contentReview: READY({ removed: 73 }), contentReviewOpen: true, contentReviewRemoved: list });
  assert.match(html, /Showing 50 of 73/);
  assert.match(html, /data-action="content-review-more"/);
});

test('opened: the duplicates are the suggestions, each with Merge and Not the same for a writer', async () => {
  const vm = await vm4();
  asWriter();
  const doc = await dom(renderGrid(vm, { contentReview: READY(), contentReviewOpen: true, contentReviewRemoved: LIST(12) }));
  const dups = doc.querySelectorAll('#content-review [data-dup-row]');
  assert.equal(dups.length, 3);
  const first = dups[0];
  assert.equal(first.querySelector('[data-action="content-merge"]').getAttribute('data-ids'), '1,2');
  assert.equal(first.querySelector('[data-action="content-notsame"]').getAttribute('data-ids'), '1,2');
  assert.equal(first.querySelector('[data-action="content-merge"]').getAttribute('data-reason'), 'Captions start the same way');
  assert.equal(first.querySelectorAll('q')[0].textContent, 'Tour <starts>');
});

test('reader view: the lists show, Merge and Not the same are not drawn', async () => {
  const vm = await vm4();
  global.window = { api: { v2: {} } };
  const doc = await dom(renderGrid(vm, { contentReview: READY(), contentReviewOpen: true, contentReviewRemoved: LIST(12) }));
  assert.equal(doc.querySelectorAll('#content-review [data-dup-row]').length, 3);
  assert.equal(doc.querySelectorAll('#content-review [data-removed-row]').length, 12);
  assert.equal(doc.querySelector('#content-review [data-action="content-merge"]'), null);
  assert.equal(doc.querySelector('#content-review [data-action="content-notsame"]'), null);
});

test('opened while the removed list reads: kit skeleton rows (held 300 ms by the kit); a failed read: one line and Retry', async () => {
  const vm = await vm4();
  const loading = renderGrid(vm, { contentReview: READY(), contentReviewOpen: true, contentReviewRemoved: { accountId: ART, status: 'loading' } });
  assert.match(loading, /data-review-removed[\s\S]*aria-busy="true"[\s\S]*class="kit-skel kit-skel--rows" data-skel-delay/);
  const failed = await dom(renderGrid(vm, { contentReview: READY(), contentReviewOpen: true, contentReviewRemoved: { accountId: ART, status: 'error' } }));
  const err = failed.querySelector('[data-review-removed] .ctnt-review__err');
  assert.match(err.textContent, /^The removed posts could not be read just now\./);
  assert.equal(err.querySelector('button').getAttribute('data-action'), 'content-review-retry');
});

// ── the actions ─────────────────────────────────────────────────────────────

test('content-review-open toggles the region and reads the removed list once', async () => {
  const calls = [];
  global.window = { api: { v2: { postHistory: { load: async (...a) => { calls.push(a); return { total: 12, posts: removedPosts(12) }; } } } } };
  let renders = 0;
  const ctx = { activeArtistId: ART, route: 'content', contentReview: READY(), _render: () => { renders += 1; } };
  await EV.getRegisteredAction('content-review-open', 'content')({ dataset: {} }, ctx, 'click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(ctx.contentReviewOpen, true);
  assert.deepEqual(calls, [[ART, { removed: true, limit: 50, offset: 0 }]]);
  assert.equal(ctx.contentReviewRemoved.status, 'ready');
  assert.equal(ctx.contentReviewRemoved.posts.length, 12);
  await EV.getRegisteredAction('content-review-open', 'content')({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.contentReviewOpen, false);
  await EV.getRegisteredAction('content-review-open', 'content')({ dataset: {} }, ctx, 'click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 1, 'read once per artist');
});

test('Merge in the review then ⌘Z restores the pair (one undo entry that sets the rows aside)', async () => {
  const writes = [];
  global.window = { api: { v2: { postGroups: {
    suggest: async () => ({ groups: [] }),
    create: async (id, p) => { writes.push(['create', id, p]); return { ok: true }; },
    split: async (id, p) => { writes.push(['split', id, p]); return { ok: true }; },
    undo: async (id, p) => { writes.push(['undo', id, p]); return { ok: true, undone: p.postIds.length }; },
  } } } };
  U.clearUndo();
  const ctx = { activeArtistId: ART, contentReview: READY(), _rerenderWithLoad: () => {} };
  await EV.getRegisteredAction('content-merge', 'content')({ dataset: { ids: '1,2', reason: 'Captions start the same way' } }, ctx, 'click');
  assert.deepEqual(writes[0], ['create', ART, { postIds: [1, 2], source: 'suggestion-accepted', reason: 'Captions start the same way', rulesVersion: 3 }],
    'the rules version comes from the review read when the screen has no other');
  assert.equal(ctx.contentReview, null, 'the counts are read again');
  assert.equal(U.canUndo(), true);
  const r = await U.undoLast();
  assert.equal(r.ok, true);
  assert.deepEqual(writes[writes.length - 1], ['undo', ART, { postIds: [1, 2] }]);
});

test('an artist switch drops the review state', async () => {
  const src = read('screens', 'content', 'handlers.js');
  assert.match(src, /state\.contentReview = null;\s*\n\s*state\.contentReviewRemoved = null;/);
});

test('the review CSS uses only the kit motion tokens (no raw ms) and is in the bundle', () => {
  const css = read('styles', '22-content-review.css');
  assert.doesNotMatch(css, /\d+ms\b/);
  assert.match(css, /\.ctnt-review/);
  assert.match(read('styles.css'), /\.ctnt-review__sum/);
});

// ── C11 fix wave (review M-7, M-8) ──────────────────────────────────────────

test('M-7 each duplicate row\'s buttons name their pair (captions escaped and cut; platform and day when a caption is missing)', async () => {
  const vm = await vm4();
  asWriter();
  const long = 'A very long caption that goes on and on about the tour and the new single out now';
  const sugs = [
    SUGGESTIONS[0],
    { suggestionId: 's9', postIds: [7, 8], reason: 'Same video', members: [
      { postId: 7, platform: 'youtube', publishedAt: '2026-09-17T18:00:00.000Z', caption: long },
      { postId: 8, platform: 'facebook', publishedAt: '2026-09-16T18:00:00.000Z', caption: null }] },
  ];
  const doc = await dom(renderGrid(vm, { contentReview: READY({ duplicates: 2, suggestions: sugs }), contentReviewOpen: true, contentReviewRemoved: LIST(12) }));
  const [a, b] = doc.querySelectorAll('#content-review [data-dup-row]');
  assert.equal(a.querySelector('[data-action="content-merge"]').getAttribute('aria-label'), 'Merge “Tour <starts>” and “Tour starts”');
  assert.equal(a.querySelector('[data-action="content-notsame"]').getAttribute('aria-label'), 'Not the same: “Tour <starts>” and “Tour starts”');
  const m = b.querySelector('[data-action="content-merge"]').getAttribute('aria-label');
  assert.match(m, /^Merge “A very long caption that goes on and on…” and the Facebook post from Sep 16$/);
  assert.equal(doc.querySelectorAll('#content-review starts').length, 0, 'nothing injected');
});

test('M-8 after "Show more" focus goes to the first newly shown row; while it reads the button keeps focus', async () => {
  const vm = await vm4();
  const doc = new KitDocument();
  const { install } = require('./helpers/kit-dom');
  const restore = install(doc, { requestAnimationFrame: (fn) => fn() });
  let release;
  const gate = new Promise((r) => { release = r; });
  doc.window.api = { v2: { postHistory: { load: async (_a, o) => { await gate; return { total: 73, posts: removedPosts(73).slice(o.offset, o.offset + o.limit) }; } } } };
  const ctx = { activeArtistId: ART, route: 'content', contentUniverse: vm, contentFilters: fsWith(), mediaCache: {},
    contentReview: READY({ removed: 73 }), contentReviewOpen: true, contentReviewRemoved: { ...LIST(50), total: 73 } };
  const MN = await import(url('core', 'markup-nodes.js'));
  ctx._render = () => {
    let page = doc.getElementById('content-page');
    if (!page) { [page] = MN.nodesFromMarkup('<div id="content-page"></div>', doc); doc.body.appendChild(page); }
    while (page.firstChild) page.removeChild(page.firstChild);
    for (const n of MN.nodesFromMarkup(P.renderPostsWorkspace({ fs: ctx.contentFilters, vm, ctx }), doc)) page.appendChild(n);
  };
  try {
    ctx._render();
    const more = doc.querySelector('[data-action="content-review-more"]');
    more.focus();
    const p = EV.getRegisteredAction('content-review-more', 'content')(more, ctx, 'click');
    await new Promise((r) => setTimeout(r, 0));
    const reading = doc.querySelector('[data-review-more]');
    assert.equal(reading.getAttribute('aria-disabled'), 'true', 'Reading… is off but focusable');
    assert.equal(doc.activeElement, reading, 'focus stays on the button while it reads');
    release();
    await p;
    await new Promise((r) => setTimeout(r, 0));
    const rows = doc.querySelectorAll('[data-removed-row]');
    assert.equal(rows.length, 73);
    assert.equal(doc.activeElement, rows[50], 'focus on the first newly shown row');
    assert.notEqual(doc.activeElement, doc.body);
  } finally {
    restore();
  }
});

test('M-10 the review partial spaces with --space-* tokens: no raw px in padding, margin or gap above 2px', () => {
  const css = read('styles', '22-content-review.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const raw = [];
  for (const m of css.matchAll(/\b(padding|margin|gap)(?:-[a-z]+)?\s*:\s*([^;}]+)/g)) {
    for (const px of m[2].matchAll(/(\d+(?:\.\d+)?)px/g)) if (Number(px[1]) > 2) raw.push(`${m[1]}: ${m[2].trim()}`);
  }
  assert.deepEqual(raw, []);
});
