'use strict';

// tests/r19-d-content-peek.test.js — 1.9 Plan D, Content Task 7: Peek on a
// post. Content owns the app's one `post` filler. A post in the universe
// fills at once (cover, the caption as a quote, views / likes / comments as
// kit stats with number hosts, source cards when the upload has facts, "Open
// post" in the foot); a post the universe has not read is read once through
// content-peek-adapter.js, and a null read is one line. Enter on Peek opens
// the post page; ⌘Z with Peek open does nothing (shared decision 52).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let PE; let PA; let F; let A; let SC; let H; let EV; let PK; let FL; let SH; let POP; let U;
test.before(async () => {
  PE = await import(url('screens', 'content', 'peek.js'));
  PA = await import(url('adapters', 'content-peek-adapter.js'));
  F = await import(url('screens', 'content', 'filters.js'));
  A = await import(url('adapters', 'content-adapter.js'));
  SC = await import(url('adapters', '_shared', 'source-card.js'));
  H = await import(url('screens', 'content', 'handlers.js'));
  EV = await import(url('core', 'events.js'));
  PK = await import(url('components', 'peek.js'));
  FL = await import(url('core', 'focus-layers.js'));
  SH = await import(url('components', 'sheet-host.js'));
  POP = await import(url('components', 'popover.js'));
  U = await import(url('core', 'undo-stack.js'));
});
test.afterEach(() => { delete global.window; });

const FACTS = {
  source: 'scrape', capturedAt: '2026-09-21T18:05:00.000Z', capturedBy: { peerId: 'p', label: 'Studio Mac' },
  dataThrough: '2026-09-21', dataThroughBasis: 'read-day', precision: 'exact', basis: 'lifetime',
};

function row(o) {
  return {
    id: o.id, platform: 'instagram', basePlatform: 'instagram', postType: 'video', handle: 'artist',
    caption: o.caption || `post ${o.id}`, captionMissing: false, groupId: null, publishedAt: '2026-09-18T18:00:00.000Z',
    url: `https://example.test/${o.id}`, coverUrl: null, likes: 'likes' in o ? o.likes : 40, comments: 3, views: 'views' in o ? o.views : 900,
    shares: null, saves: null, capturedAt: '2026-09-21T18:05:00.000Z', history: [],
  };
}

async function universe(rows) {
  global.window = {
    api: {
      v2: {
        postHistory: {
          load: async (_id, o) => ({
            accountId: 'artist-1', total: rows.length, posts: (o.platform == null ? rows : []).slice(0, o.limit),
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

const ctxFor = (vm) => ({ route: 'content', activeArtistId: 'artist-1', contentUniverse: vm, contentFilters: F.initContentFilters(), mediaCache: {}, _render() {} });

async function dom(html) {
  const doc = new KitDocument();
  await mount(doc, html);
  return doc;
}

test('a post in the universe fills at once: caption quote, three stats with number hosts, Open post', async () => {
  const vm = await universe([row({ id: 7, caption: 'Tour starts Friday', views: 900, likes: null })]);
  vm.posts[0].sourceFacts = FACTS;
  const out = PE.fillPostPeek({ id: '7', ctx: ctxFor(vm) });
  assert.equal(typeof out.then, 'undefined', 'no read for a post already loaded');
  assert.equal(out.title, 'Instagram post');
  const doc = await dom(out.html + out.foot);
  assert.equal(doc.querySelector('.ctnt-peek__cap q').textContent, 'Tour starts Friday');
  const labels = Array.from(doc.querySelectorAll('.kit-stat__label')).map((n) => n.textContent);
  assert.deepEqual(labels, ['Views', 'Likes', 'Comments']);
  const hosts = doc.querySelectorAll('[data-num-value]');
  assert.deepEqual(Array.from(hosts).map((h) => h.getAttribute('data-num-value')), ['900', '3'], 'the missing likes is a gap with no number menu');
  for (const h of hosts) assert.equal(h.getAttribute('data-num-account'), 'artist-1');
  assert.ok(out.sourceCards.has(SC.sourceCardId('post', 7)), 'the figures open their source card inside Peek');
  assert.equal(doc.querySelectorAll('.kit-source-trigger').length, 2);
  const open = doc.querySelector(`[data-action="${PE.PEEK_OPEN_ACTION}"]`);
  assert.equal(open.getAttribute('data-post'), '7');
  assert.match(open.textContent, /Open post/);
});

test('Peek for a post not in the universe reads it once; a null read shows one line', async () => {
  const vm = await universe([row({ id: 1 })]);
  const calls = [];
  global.window = { api: { v2: { postDetail: { load: async (acc, id) => { calls.push([acc, id]); return null; } } } } };
  const out = await PE.fillPostPeek({ id: '55', ctx: ctxFor(vm) });
  assert.deepEqual(calls, [['artist-1', 55]]);
  const doc = await dom(out.html);
  assert.equal(doc.querySelector('.kit-empty__line').textContent, 'This post could not be read just now.');
  assert.equal(out.foot, '');
});

test('a post read for Peek shows its latest figures with their source card', async () => {
  const vm = await universe([row({ id: 1 })]);
  global.window = {
    api: { v2: { postDetail: { load: async () => ({ post: { id: 55, platform: 'tiktok', basePlatform: 'tiktok', caption: 'Older one', publishedAt: '2025-01-02T10:00:00.000Z', latest: { views: 1500, likes: 70, comments: null, capturedAt: '2026-09-20T10:00:00.000Z', sourceFacts: FACTS } } }) } } },
  };
  const out = await PE.fillPostPeek({ id: '55', ctx: ctxFor(vm) });
  assert.equal(out.title, 'TikTok post');
  const doc = await dom(out.html);
  assert.equal(doc.querySelector('.ctnt-peek__cap q').textContent, 'Older one');
  assert.deepEqual(Array.from(doc.querySelectorAll('[data-num-value]')).map((h) => h.getAttribute('data-num-value')), ['1500', '70']);
  assert.ok(out.sourceCards.has(SC.sourceCardId('post', 55)));
});

test('the adapter refuses a non-id and a missing channel without a read', async () => {
  assert.equal(await PA.loadPostForPeek('artist-1', 'p7'), null);
  assert.equal(await PA.loadPostForPeek(null, 7), null);
  global.window = { api: {} };
  assert.equal(await PA.loadPostForPeek('artist-1', 7), null);
  global.window = { api: { v2: { postDetail: { load: async () => { throw new Error('boom'); } } } } };
  assert.equal(await PA.loadPostForPeek('artist-1', 7), null, 'a failed read is null, never a throw');
});

test('Open post closes Peek and opens the post page for that upload', async () => {
  const vm = await universe([row({ id: 7 })]);
  const ctx = ctxFor(vm);
  const fn = EV.getRegisteredAction(PE.PEEK_OPEN_ACTION, 'content');
  assert.equal(typeof fn, 'function');
  fn({ dataset: { post: '7' }, getAttribute: () => null }, ctx, 'click');
  assert.equal(ctx.contentPostOpen, true);
  assert.equal(ctx.contentSel, 7);
});

function withDom(run) {
  return async () => {
    const doc = new KitDocument();
    const restore = install(doc, { requestAnimationFrame: (fn) => fn() });
    FL.__resetFocusLayersForTest(); PK.__resetPeekForTest(); SH.__resetSheetHostsForTest(); POP.setPopoverContext(null);
    try { await run(doc); } finally {
      PK.__resetPeekForTest(); SH.__resetSheetHostsForTest(); FL.__resetFocusLayersForTest(); U.clearUndo();
      restore();
    }
  };
}

test('Enter on Peek’s title opens the post (the foot’s Open post); Enter on a control is its own', withDom(async (doc) => {
  const vm = await universe([row({ id: 7, caption: 'Tour starts Friday' })]);
  const ctx = ctxFor(vm);
  PE.ensurePostPeek();
  PE.ensurePostPeek(); // idempotent: a second call never throws
  await mount(doc, '<div id="content-page"><ul data-list-keys><li data-row tabindex="0" data-peek-action="peek-open" data-peek-kind="post" data-peek-id="7">r</li></ul></div>');
  H.initContentClickAway(ctx);
  H.initContentKeyboard();
  const r = doc.querySelector('[data-row]'); r.focus();
  assert.equal(PK.openPeek({ kind: 'post', id: '7', opener: r, ctx }), true);
  const root = doc.getElementById('peek-root');
  assert.match(root.textContent, /“?Tour starts Friday”?/);
  const open = root.querySelector(`[data-action="${PE.PEEK_OPEN_ACTION}"]`);
  let clicked = 0;
  open.addEventListener('click', () => { clicked += 1; });
  doc.getElementById('peek-sheet-title').focus();
  const ev = doc.key('Enter');
  assert.equal(ev.defaultPrevented, true);
  assert.equal(clicked, 1, 'Enter is the foot’s Open post');
  open.focus();
  const ev2 = doc.key('Enter');
  assert.equal(ev2.defaultPrevented, false, 'a focused button keeps its own Enter');
}));

test('⌘Z with Peek open does nothing; the stack entry stays for the toast’s own button', withDom(async (doc) => {
  const vm = await universe([row({ id: 7 })]);
  const ctx = ctxFor(vm);
  PE.ensurePostPeek();
  let undone = 0;
  U.clearUndo(); U.pushUndo({ label: 'Grouped 2 uploads', undo: async () => { undone += 1; return true; } });
  PK.openPeek({ kind: 'post', id: '7', opener: null, ctx });
  assert.equal(PK.isPeekOpen(), true);
  const z = { key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target: doc.activeElement, preventDefault() {} };
  assert.equal(U.handleUndoKey(z), false, '⌘Z is refused under Peek');
  assert.equal(undone, 0);
  assert.equal(U.canUndo(), true, 'nothing was used up');
  assert.equal(PK.isPeekOpen(), true, 'Peek stays');
}));
