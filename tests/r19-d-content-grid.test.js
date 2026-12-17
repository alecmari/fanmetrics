'use strict';

// tests/r19-d-content-grid.test.js — 1.9 Plan D, Content Task 7: the grid
// cards on the kit. The grid is one keyboard list ([data-list-keys], one
// [data-row] per post with Peek on Space), each card's one figure is a kit
// stat with its number host and its source card (post:<id>), a missing figure
// is a gap with no number menu, the "vs usual" figure keeps "≈", its muting
// and its words (design review M5), the empty state is one line and one
// action, loading is the kit's static tiles, and the dot strip is one Tab
// stop per account row with Space opening Peek on a dot (S2, C4).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let P; let F; let A; let SC; let H; let PK; let FL; let SH; let POP;
test.before(async () => {
  P = await import(url('screens', 'content', 'posts.js'));
  F = await import(url('screens', 'content', 'filters.js'));
  A = await import(url('adapters', 'content-adapter.js'));
  SC = await import(url('adapters', '_shared', 'source-card.js'));
  H = await import(url('screens', 'content', 'handlers.js'));
  PK = await import(url('components', 'peek.js'));
  FL = await import(url('core', 'focus-layers.js'));
  SH = await import(url('components', 'sheet-host.js'));
  POP = await import(url('components', 'popover.js'));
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
    caption: o.caption || `post ${o.id}`, captionMissing: false, groupId: null,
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

const fsWith = (o = {}) => ({ ...F.setWin(F.initContentFilters(), '90d'), ...o });
const renderGrid = (vm, ctx = {}, fso = {}) => P.renderPostsWorkspace({ fs: fsWith(fso), vm, ctx: { activeArtistId: 'artist-1', mediaCache: {}, ...ctx } });

async function dom(html) {
  const doc = new KitDocument();
  await mount(doc, html);
  return doc;
}

// ── the list ────────────────────────────────────────────────────────────────

test('posts are one keyboard list with Peek on each row; one Tab stop for the grid', async () => {
  const vm = await universe([row({ id: 1 }), row({ id: 2 }), row({ id: 3 })]);
  const doc = await dom(renderGrid(vm));
  const list = doc.querySelector('ul[data-list-keys]');
  assert.ok(list, 'the grid is a [data-list-keys] list');
  assert.equal(list.getAttribute('aria-label'), 'Posts');
  const rows = list.querySelectorAll('li[data-row][data-peek-action="peek-open"][data-peek-kind="post"]');
  assert.equal(rows.length, 3);
  for (const r of rows) {
    assert.equal(r.getAttribute('data-action'), 'pick', 'Enter on the row opens the post page');
    assert.equal(r.getAttribute('data-peek-id'), r.getAttribute('data-i'));
  }
  assert.equal(list.querySelectorAll('[data-row][tabindex="0"]').length, 1, 'one Tab stop');
  assert.equal(list.querySelectorAll('button').length, 0, 'no card is a button of its own (no 60 Tab stops)');
});

test('the caption is the owner’s words, drawn as a quote', async () => {
  const vm = await universe([row({ id: 1, caption: 'Tour starts <Friday>' })]);
  const doc = await dom(renderGrid(vm));
  const q = doc.querySelector('[data-row] .ctnt-card__cap q');
  assert.ok(q);
  assert.equal(q.textContent, 'Tour starts <Friday>');
});

test('the dot strip is still the first region above the grid', async () => {
  const vm = await universe([row({ id: 1 }), row({ id: 2, pk: 'tiktok' })]);
  const { groups } = P.postGroupsFor(fsWith(), vm);
  const map = new Map(groups.map((g) => [g.key, { byPost: new Map(g.uploads.map((u) => [Number(u.postId), { ratio: 1.5, basis: 'same_age' }])) }]));
  const html = renderGrid(vm, { contentPerf: { accountId: 'artist-1', map } }, { show: 'views' });
  assert.ok(html.indexOf('class="ctnt-strip"') > 0, 'the strip is drawn');
  assert.ok(html.indexOf('class="ctnt-strip"') < html.indexOf('data-list-keys'));
});

// ── the figure ──────────────────────────────────────────────────────────────

test('a missing view count is a gap with no number menu', async () => {
  const vm = await universe([row({ id: 1, views: null, likes: null })]);
  const doc = await dom(renderGrid(vm, {}, { show: 'views' }));
  const st = doc.querySelector('[data-row] .kit-stat');
  assert.match(st.textContent, /—/);
  assert.equal(doc.querySelector('[data-row] [data-num-value]'), null, 'a gap gets no number menu');
  assert.equal(doc.querySelector('[data-row] .kit-source-trigger'), null, 'and no source card');
});

test('a figure carries numAttrs (artist and day) and a source card registered under post:<id>', async () => {
  const vm = await universe([row({ id: 7, views: 1200 })]);
  vm.posts[0].sourceFacts = FACTS;
  const doc = await dom(renderGrid(vm, {}, { show: 'views' }));
  const host = doc.querySelector('[data-row] [data-num-value]');
  assert.equal(host.getAttribute('data-num-value'), '1200');
  assert.equal(host.getAttribute('data-num-account'), 'artist-1', 'the number says which artist it is for');
  assert.equal(host.getAttribute('data-num-asof'), '2026-09-21');
  assert.equal(host.getAttribute('data-num-src'), SC.sourceCardId('post', 7));
  const trig = host.querySelector('.kit-source-trigger');
  assert.equal(trig.getAttribute('tabindex'), '-1', 'inside a row the trigger is reached by I, not Tab');
  assert.ok(trig.hasAttribute('data-row-trigger'));
  const cards = SC.collectSourceCards(P.postSourceEntries(vm.posts));
  assert.ok(cards.has(SC.sourceCardId('post', 7)));
});

test('a row with sourceFacts null (no reading) gets no source card, never a made-up date', async () => {
  const vm = await universe([row({ id: 8, views: 50 })]);
  vm.posts[0].sourceFacts = null;
  const doc = await dom(renderGrid(vm, {}, { show: 'views' }));
  assert.equal(doc.querySelector('[data-row] .kit-source-trigger'), null);
  assert.equal(P.postSourceEntries(vm.posts).length, 0);
});

// C3 fix wave, second commit: the shared adapter's _toPost carries the row's
// sourceFacts (one additive line), so the card's source card shows the real
// facts; a null stays a gap ("Not recorded" for one fact, no card for none),
// never a time made up from the row.

test('the shared adapter carries each row\'s sourceFacts; a row without them carries null', async () => {
  const vm = await universe([{ ...row({ id: 9, views: 50 }), sourceFacts: FACTS }, row({ id: 10, views: 40 })]);
  const by = Object.fromEntries(vm.posts.map((p) => [p.postId, p]));
  assert.deepEqual(by[9].sourceFacts, FACTS);
  assert.equal(Object.prototype.hasOwnProperty.call(by[10], 'sourceFacts'), true, 'the key is always there');
  assert.equal(by[10].sourceFacts, null);
});

test('a card\'s source card shows the real facts the read model gave', async () => {
  const vm = await universe([{ ...row({ id: 9, views: 50 }), sourceFacts: FACTS }]);
  const [e] = P.postSourceEntries(vm.posts);
  assert.deepEqual(e.facts, FACTS);
  const card = SC.sourceCardFrom(e.facts, { id: e.id, platform: e.platform });
  assert.equal(card.capturedAt, FACTS.capturedAt);
  assert.equal(card.capturedBy, 'Studio Mac', 'the Mac that read it, not "Not recorded"');
  assert.equal(card.source, 'Instagram, read on screen');
  assert.match(card.precision, /^Exact, as the service shows it/);
  const doc = await dom(renderGrid(vm, {}, { show: 'views' }));
  assert.equal(doc.querySelector('[data-row] [data-num-value]').getAttribute('data-num-src'), SC.sourceCardId('post', 9));
});

test('no facts from the read model: no card, never one built from the row\'s capture time', async () => {
  const vm = await universe([row({ id: 12, views: 50 })]); // capturedAt has a time, sourceFacts absent
  assert.match(vm.posts[0].capturedAt, /T18:05/);
  assert.equal(P.postSourceEntries(vm.posts).length, 0);
  const doc = await dom(renderGrid(vm, {}, { show: 'views' }));
  assert.equal(doc.querySelector('[data-row] .kit-source-trigger'), null, 'no source card');
  assert.ok(doc.querySelector('[data-row] [data-num-value]'), 'the number is still drawn, with its day');
});

test('a point stored as a bare day: the card says "Not recorded", never a made-up time', async () => {
  const vm = await universe([{ ...row({ id: 11, views: 60 }), capturedAt: '2026-09-20', sourceFacts: { ...FACTS, capturedAt: null } }]);
  assert.equal(vm.posts[0].capturedAt, '2026-09-20');
  const [e] = P.postSourceEntries(vm.posts);
  const card = SC.sourceCardFrom(e.facts, { id: e.id });
  assert.equal(card.capturedAt, '', 'the kit card prints its gap words for it');
  const KSC = await import(url('components', 'kit', 'source-card.js'));
  const cardDoc = await dom(KSC.sourceCard(card));
  assert.match(cardDoc.body.textContent, /Not recorded/);
  assert.doesNotMatch(cardDoc.body.textContent, /\d{1,2}:\d{2}/, 'no time of day is made up');
  const doc = await dom(renderGrid(vm, {}, { show: 'views' }));
  assert.equal(doc.querySelector('[data-row] [data-num-value]').getAttribute('data-num-asof'), '2026-09-20', 'the number keeps its stored day');
});

test('Show vs usual with no comparison yet: the card\'s figure is labelled Views, not vs usual', async () => {
  const vm = await universe([{ ...row({ id: 13, views: 4400 }), sourceFacts: FACTS }]);
  const doc = await dom(renderGrid(vm, {}, { show: 'usual' })); // no contentPerf: nothing compared yet
  const st = doc.querySelector('[data-row] .kit-stat');
  assert.equal(st.querySelector('.kit-stat__label').textContent, 'Views');
  assert.doesNotMatch(st.textContent, /usual/i);
  assert.ok(!st.getAttribute('aria-label') || !/usual/i.test(st.getAttribute('aria-label')));
  const host = doc.querySelector('[data-row] [data-num-value]');
  assert.equal(host.getAttribute('data-num-value'), '4400');
  assert.equal(host.getAttribute('data-num-label'), 'Views, Instagram');
  assert.doesNotMatch(doc.querySelector('[data-row]').getAttribute('aria-label'), /usual/i);
});

test('an upload compared at a different age keeps "≈" in its card figure and its words', async () => {
  const vm = await universe([row({ id: 1 })]);
  const g = P.postGroupsFor(fsWith(), vm).groups[0];
  const badge = { text: '≈ 2.1×', words: '≈ 2.1 times its usual', approx: true, muted: true, label: 'ages differ' };
  const map = new Map([[g.key, { badge, lead: { ratio: 2.1, basis: 'ages_differ' }, byPost: new Map() }]]);
  const doc = await dom(renderGrid(vm, { contentPerf: { accountId: 'artist-1', map } }, { show: 'usual' }));
  const st = doc.querySelector('[data-row] .kit-stat');
  assert.match(st.textContent, /≈ 2\.1×/);
  assert.equal(st.getAttribute('aria-label'), '≈ 2.1 times its usual (ages differ)');
  assert.ok(st.classList.contains('ctnt-stat--muted'), 'a muted badge draws a muted stat');
  assert.equal(doc.querySelector('[data-row] [data-num]').getAttribute('data-num-value'), '2.1');
});

test('a same-age badge is not muted; no badge falls back to the lead’s own figure', async () => {
  const vm = await universe([row({ id: 1, views: 4400 }), row({ id: 2, views: 300 })]);
  const groups = P.postGroupsFor(fsWith(), vm).groups;
  const badge = { text: '3×', words: '3 times its usual', approx: false, muted: false, label: null };
  const map = new Map([[groups[0].key, { badge, lead: { ratio: 3, basis: 'same_age' }, byPost: new Map() }]]);
  const doc = await dom(renderGrid(vm, { contentPerf: { accountId: 'artist-1', map } }, { show: 'usual' }));
  const stats = doc.querySelectorAll('[data-row] .kit-stat');
  assert.equal(stats.length, 2);
  const labels = Array.from(stats).map((s) => s.querySelector('.kit-stat__label').textContent).sort();
  assert.deepEqual(labels, ['Views', 'Vs usual']);
  assert.ok(!doc.querySelector('.ctnt-stat--muted'));
});

test('the vs-usual figure\'s number host names its artist (C6 m-7)', async () => {
  const vm = await universe([row({ id: 1 })]);
  const g = P.postGroupsFor(fsWith(), vm).groups[0];
  const badge = { text: '3×', words: '3 times its usual', approx: false, muted: false, label: null };
  const map = new Map([[g.key, { badge, lead: { ratio: 3, basis: 'same_age' }, byPost: new Map() }]]);
  const doc = await dom(renderGrid(vm, { contentPerf: { accountId: 'artist-1', map } }, { show: 'usual' }));
  const host = doc.querySelector('[data-row] [data-num]');
  assert.equal(host.getAttribute('data-num'), 'content:post:1:usual');
  assert.equal(host.getAttribute('data-num-account'), 'artist-1', 'the usual figure says which artist it is for');
});

test('markup in a caption, a badge\'s words or a platform is drawn as text: card label, stat words, Peek caption and meta (C6 m-5)', async () => {
  const BAD = '<img src=x onerror=alert(1)> "q" & a';
  const vm = await universe([row({ id: 1, caption: BAD })]);
  const g = P.postGroupsFor(fsWith(), vm).groups[0];
  const badge = { text: '3×', words: `${BAD} usual`, approx: false, muted: false, label: null };
  const map = new Map([[g.key, { badge, lead: { ratio: 3, basis: 'same_age' }, byPost: new Map() }]]);
  const doc = await dom(renderGrid(vm, { contentPerf: { accountId: 'artist-1', map } }, { show: 'usual' }));
  assert.equal(doc.querySelectorAll('img[src="x"]').length, 0, 'no element made from the caption or the words');
  const card = doc.querySelector('[data-row]');
  assert.ok(card.getAttribute('aria-label').startsWith(`${BAD}.`), 'the card label holds the caption as text');
  assert.equal(card.querySelector('q.ctnt-card__q').textContent, BAD);
  assert.equal(card.querySelector('.kit-stat').getAttribute('aria-label'), `${BAD} usual`, 'the stat words are text');
  // Peek, from the universe (caption) and from a read (platform words in the meta line).
  const PE = await import(url('screens', 'content', 'peek.js'));
  const ctx = { route: 'content', activeArtistId: 'artist-1', contentUniverse: vm, contentFilters: fsWith(), mediaCache: {} };
  const inU = PE.fillPostPeek({ id: '1', ctx });
  const pdoc = await dom(inU.html);
  assert.equal(pdoc.querySelectorAll('img[src="x"]').length, 0);
  assert.equal(pdoc.querySelector('.ctnt-peek__cap q').textContent, BAD);
  global.window = { api: { v2: { postDetail: { load: async () => ({ post: { id: 55, platform: BAD, basePlatform: BAD, caption: 'ok', publishedAt: '2025-01-02T10:00:00.000Z', latest: {} } }) } } } };
  const read = await PE.fillPostPeek({ id: '55', ctx });
  const rdoc = await dom(read.html);
  assert.equal(rdoc.querySelectorAll('img[src="x"]').length, 0, 'the meta line makes no element');
  assert.ok(rdoc.querySelector('.ctnt-peek__meta').textContent.includes(BAD), 'the meta line holds the words as text');
});

// ── empty and loading ───────────────────────────────────────────────────────

test('a capped list with nothing matching says it speaks for the posts read so far (C6 m-9)', async () => {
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
  assert.equal(vm.complete, false, 'the fixture is capped: 2 of 900 read');
  const fs = { ...F.setWin(F.initContentFilters(), 'life'), q: 'zzz-no-match' };
  assert.equal(F.listCapped(vm, F.winDef(fs, vm)), true);
  const doc = await dom(P.renderPostsWorkspace({ fs, vm, ctx: { activeArtistId: 'artist-1', mediaCache: {} } }));
  assert.equal(doc.querySelector('.kit-empty__line').textContent, 'No posts match these filters in the posts read so far.');
  const btns = doc.querySelectorAll('.kit-empty button');
  assert.equal(btns.length, 1);
  assert.equal(btns[0].getAttribute('data-action'), 'reset');
  assert.ok(doc.querySelector('[data-action="content-loadmore"]'), 'the foot still offers to read older posts');
});

test('no posts match: one line, one action (Clear filters)', async () => {
  const vm = await universe([row({ id: 1, caption: 'hello' })]);
  const doc = await dom(renderGrid(vm, {}, { q: 'zzz-no-match' }));
  assert.equal(doc.querySelector('.kit-empty__line').textContent, 'No posts match these filters.');
  const btns = doc.querySelectorAll('.kit-empty button');
  assert.equal(btns.length, 1);
  assert.equal(btns[0].getAttribute('data-action'), 'reset');
});

test('first run: no posts read yet, one way to Connections', async () => {
  const vm = await universe([]);
  const doc = await dom(renderGrid(vm));
  assert.equal(doc.querySelector('.kit-empty__line').textContent, 'No posts read yet for this artist.');
  const btn = doc.querySelector('.kit-empty button');
  assert.equal(btn.getAttribute('data-action'), 'route');
  assert.equal(btn.getAttribute('data-route'), 'connections');
});

test('loading: the kit tiles (shown only after the kit hold), the busy grid says so once', () => {
  const html = P.renderPostsWorkspace({ fs: fsWith(), vm: null, ctx: {} });
  assert.match(html, /class="kit-skel kit-skel--tile" data-skel-delay aria-hidden="true"/);
  assert.equal((html.match(/kit-skel__tile/g) || []).length, 6);
  assert.match(html, /aria-busy="true"/);
  assert.doesNotMatch(html, /ctnt-card--sk/, 'the hand-built skeleton cards are gone');
});

// ── the strip (S2, C4) ──────────────────────────────────────────────────────

function stripFixture() {
  const groups = [];
  const byKey = new Map();
  for (let i = 1; i <= 6; i += 1) {
    const pk = i % 2 ? 'instagram' : 'tiktok';
    const g = { key: `g${i}`, first: { postId: i }, uploads: [{ postId: i, pk, handle: pk }] };
    groups.push(g);
    byKey.set(g.key, { byPost: new Map([[i, { ratio: 0.5 + i, basis: i === 3 ? 'ages_differ' : 'same_age' }]]) });
  }
  return { groups, perf: byKey, vm: { accounts: ['instagram', 'tiktok'] } };
}

test('the strip is one Tab stop per account row; each dot carries Peek', async () => {
  const { groups, perf, vm } = stripFixture();
  const doc = await dom(P.renderDotStrip(F.setWin(F.initContentFilters(), '90d'), vm, groups, perf));
  const rows = doc.querySelectorAll('.ctnt-strip [data-roving-group]');
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.querySelectorAll('.ctnt-strip__dot[tabindex="0"]').length, 1);
    assert.equal(r.querySelectorAll('.ctnt-strip__dot[tabindex="-1"]').length, 2);
    for (const d of r.querySelectorAll('.ctnt-strip__dot')) {
      assert.ok(d.hasAttribute('data-inspect'), 'the roving engine moves Left and Right over it');
      assert.equal(d.getAttribute('data-peek-kind'), 'post');
      assert.equal(d.getAttribute('data-peek-id'), d.getAttribute('data-post'));
      assert.equal(d.getAttribute('data-action'), 'content-strip-pick', 'Enter still opens the post page');
    }
  }
  assert.match(doc.querySelector('.is-differ').getAttribute('aria-label'), /^≈ /, 'the hollow dot keeps "≈ "');
});

test('Space on a focused dot opens Peek for that upload; with a sheet open it does nothing', async () => {
  const { groups, perf, vm } = stripFixture();
  const doc = new KitDocument();
  const restore = install(doc, { requestAnimationFrame: (fn) => fn() });
  try {
    FL.__resetFocusLayersForTest(); PK.__resetPeekForTest(); SH.__resetSheetHostsForTest(); POP.setPopoverContext(null);
    const opened = [];
    PK.registerPeek('post', ({ id }) => { opened.push(id); return { title: `Post ${id}`, html: '<p>x</p>' }; });
    await mount(doc, `<div id="content-page">${P.renderDotStrip(F.setWin(F.initContentFilters(), '90d'), vm, groups, perf)}</div>`);
    H.initContentClickAway({ route: 'content', contentFilters: F.initContentFilters() });
    H.initContentKeyboard();
    const dot = doc.querySelector('.ctnt-strip__dot[tabindex="0"]');
    dot.focus();
    const ev = doc.key(' ');
    assert.equal(ev.defaultPrevented, true, 'the page does not scroll and the dot is not clicked');
    assert.deepEqual(opened, [dot.getAttribute('data-peek-id')]);
    assert.equal(PK.isPeekOpen(), true);
    const ev2 = doc.fire('keydown', { key: ' ', target: dot });
    assert.equal(ev2.defaultPrevented, false, 'under an open sheet the screen’s own key does nothing');
    assert.equal(opened.length, 1);
  } finally {
    PK.__resetPeekForTest(); SH.__resetSheetHostsForTest(); FL.__resetFocusLayersForTest();
    restore();
  }
});

// ── CSS (S7): the source mark is quiet in the grid until the card is touched ─

test('the grid’s source marks show on hover or focus only', () => {
  const css = fs.readFileSync(path.join(SOCIAL, 'styles', '22-content-posts.css'), 'utf8');
  assert.match(css, /\.ctnt-grid \.kit-source-trigger__mark\s*\{[^}]*opacity:\s*0/);
  assert.match(css, /\[data-row\]:hover \.kit-source-trigger__mark[\s\S]*?\[data-row\]:focus-within \.kit-source-trigger__mark[\s\S]*?opacity:\s*1/);
  assert.match(css, /\.ctnt-card\[data-row\]:focus-visible/);
});
