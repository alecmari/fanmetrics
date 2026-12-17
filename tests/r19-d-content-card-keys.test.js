'use strict';

// tests/r19-d-content-card-keys.test.js — 1.9 Plan D, Content (review C6
// m-6): the grid card's own keys on the REAL card markup
// (renderPostsWorkspace), with list keys bound first as app.js does at boot,
// then Content's keyboard. Enter opens the post exactly once; Space opens
// Peek and not the post page; Escape closes Peek and returns focus to the
// card. Its own file: Content binds its keyboard once per process, so this
// test must be the one that binds it.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let P; let F; let A; let H; let EV; let PK; let FL; let SH; let POP; let LK;
test.before(async () => {
  P = await import(url('screens', 'content', 'posts.js'));
  F = await import(url('screens', 'content', 'filters.js'));
  A = await import(url('adapters', 'content-adapter.js'));
  H = await import(url('screens', 'content', 'handlers.js'));
  EV = await import(url('core', 'events.js'));
  PK = await import(url('components', 'peek.js'));
  FL = await import(url('core', 'focus-layers.js'));
  SH = await import(url('components', 'sheet-host.js'));
  POP = await import(url('components', 'popover.js'));
  LK = await import(url('core', 'list-keys.js'));
});
test.afterEach(() => { delete global.window; });

function row(o) {
  return {
    id: o.id, platform: 'instagram', basePlatform: 'instagram', postType: 'video', handle: 'artist',
    caption: o.caption || `post ${o.id}`, captionMissing: false, groupId: null, publishedAt: `2026-09-1${o.id}T18:00:00.000Z`,
    url: `https://example.test/${o.id}`, coverUrl: null, likes: 40, comments: 3, views: 900,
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

test('on a real card: Enter opens the post once, Space opens Peek and not the post page, Escape returns focus to the card', async () => {
  const doc = new KitDocument();
  const restore = install(doc, { requestAnimationFrame: (fn) => fn() });
  FL.__resetFocusLayersForTest(); PK.__resetPeekForTest(); SH.__resetSheetHostsForTest(); POP.setPopoverContext(null);
  try {
    const vm = await universe([row({ id: 1, caption: 'First' }), row({ id: 2 }), row({ id: 3 })]);
    const fs = F.setWin(F.initContentFilters(), '90d');
    const ctx = { route: 'content', activeArtistId: 'artist-1', contentUniverse: vm, contentFilters: fs, mediaCache: {}, _render() {} };
    const html = P.renderPostsWorkspace({ fs, vm, ctx: { activeArtistId: 'artist-1', mediaCache: {} } });
    await mount(doc, `<div id="content-page">${html}</div>`);
    const log = [];
    doc.addEventListener('click', (e) => {
      const t = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-action]') : null;
      if (!t) return;
      const a = t.getAttribute('data-action');
      log.push(a);
      const fn = EV.getRegisteredAction(a, 'content');
      if (fn) fn(t, ctx, 'click');
    });
    LK.initListKeys(doc);
    H.initContentClickAway(ctx);
    assert.equal(H.initContentKeyboard(), true, 'this test binds Content\'s keyboard');
    const opened = [];
    PK.registerPeek('post', ({ id }) => { opened.push(id); return { title: `Post ${id}`, html: '<p>x</p>' }; });
    const card = doc.querySelector('.ctnt-card[data-row][tabindex="0"]');
    assert.ok(card, 'the grid has one card in the Tab order');
    const cardId = card.getAttribute('data-i');
    card.focus();
    let clicks = 0;
    card.addEventListener('click', () => { clicks += 1; });
    doc.key('Enter');
    assert.equal(clicks, 1, 'Enter clicks the card exactly once');
    assert.deepEqual(log, ['pick'], 'one pick, nothing else');
    assert.equal(ctx.contentPostOpen, true);
    assert.equal(String(ctx.contentSel), cardId);
    ctx.contentPostOpen = false; ctx.contentSel = null; log.length = 0;
    card.focus();
    const ev = doc.key(' ');
    assert.equal(ev.defaultPrevented, true);
    assert.deepEqual(opened, [cardId], 'Space opens Peek for that card');
    assert.equal(PK.isPeekOpen(), true);
    assert.equal(log.includes('pick'), false, 'Space does not pick the card');
    assert.notEqual(ctx.contentPostOpen, true, 'and does not open the post page');
    const esc = { key: 'Escape', target: doc.activeElement, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {} };
    assert.equal(FL.handleLayerKeydown(esc), true);
    assert.equal(PK.isPeekOpen(), false);
    const back = doc.activeElement;
    assert.ok(back && back.getAttribute && back.getAttribute('data-row') != null, 'focus is back on a card');
    assert.equal(back.getAttribute('data-i'), cardId, 'the same card');
  } finally {
    PK.__resetPeekForTest(); SH.__resetSheetHostsForTest(); FL.__resetFocusLayersForTest();
    restore();
  }
});
