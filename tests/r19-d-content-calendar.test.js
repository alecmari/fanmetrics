'use strict';

// tests/r19-d-content-calendar.test.js — 1.9 Plan D, Content Task 17: the
// Calendar view onto the kit (notes 34, 36, 43, 50).
//
//   · every [data-pop] chip in the calendar (pane and rail) is press-only:
//     it carries data-pop-press, so hover opens nothing (note 36);
//   · the month grid keeps its grid roles;
//   · a month with no posts says so in one kit line, "No posts this month.",
//     with one button, "Go to the newest post" (note 43);
//   · a day's posts are a [data-list-keys] list whose rows Peek on Space
//     (note 50);
//   · the right rail is drawn beside the month at levels 1, 2 and 3, each
//     inside the kit card, with level 1 and 2 figures on the kit stat;
//   · a day press opens level 2, Back returns to level 1 with focus on that
//     day cell; a hover on a day cell opens nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const ARTIST = 'artist-1';

// Posts in July and September 2026; August has none.
function row(o) {
  return {
    id: o.id, platform: o.pk || 'instagram', basePlatform: o.pk || 'instagram', postType: 'video', handle: 'artist',
    caption: o.caption || `post ${o.id}`, captionMissing: false, groupId: null,
    publishedAt: o.at, url: `https://example.test/${o.id}`, coverUrl: null,
    likes: 10, comments: 3, views: 100, shares: 2, saves: 1,
    capturedAt: '2026-09-21T18:05:00.000Z', history: [], sourceFacts: null,
  };
}
const ROWS = [
  row({ id: 1, at: '2026-07-14T18:00:00.000Z' }),
  row({ id: 2, at: '2026-09-12T18:00:00.000Z', caption: 'Tour starts <b>Friday</b>' }),
  row({ id: 3, at: '2026-09-12T19:00:00.000Z', pk: 'tiktok' }),
  row({ id: 4, at: '2026-09-20T18:00:00.000Z' }),
];

let M;
test.before(async () => {
  M = {
    V: await import(url('screens', 'content', 'view.js')),
    R: await import(url('screens', 'content', 'rail.js')),
    F: await import(url('screens', 'content', 'filters.js')),
    A: await import(url('adapters', 'content-adapter.js')),
    EV: await import(url('core', 'events.js')),
    MN: await import(url('core', 'markup-nodes.js')),
  };
  await import(url('screens', 'content', 'handlers.js'));
  await import(url('screens', 'content', 'table.js'));
  await import(url('screens', 'content', 'calendar.js'));
  await import(url('screens', 'content', 'posts.js'));
});

async function universe(rows = ROWS) {
  const prev = global.window;
  global.window = {
    api: {
      v2: {
        postHistory: {
          load: async (_id, o) => ({
            accountId: ARTIST, total: rows.length, posts: (o.platform == null ? rows : []).slice(o.offset || 0, (o.offset || 0) + o.limit),
            aggregates: null, window: { anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: '2026-09-21' },
          }),
        },
        personas: { list: async () => ({ personas: [] }) },
      },
      accounts: { list: async () => ({ accounts: [], revision: 1 }) },
    },
  };
  const vm = await M.A.loadContentVM(ARTIST, { limit: 400 });
  if (prev === undefined) delete global.window; else global.window = prev;
  return vm;
}

const fsCal = () => ({ ...M.F.initContentFilters(), view: 'calendar' });
const ctxFor = (vm, extra = {}) => ({
  route: 'content', activeArtistId: ARTIST, collectRole: 'writer', editionRole: 'writer',
  contentUniverse: vm, contentFilters: fsCal(), contentRail: M.R.initContentRail(), mediaCache: {},
  contentCalMonth: '2026-09', ...extra,
});
const postIdOf = (vm, id) => vm.posts.find((p) => p.id === id || p.postId === id);

async function drawn(ctx) {
  const doc = new KitDocument();
  await mount(doc, M.V.renderContentView(ctx.contentUniverse, ctx));
  return doc;
}

test('every [data-pop] chip in the calendar, pane and rail, is press-only (hover opens nothing)', async () => {
  const vm = await universe();
  for (const rail of [M.R.initContentRail(), { ...M.R.initContentRail(), level: 2, day: '2026-09-12' }]) {
    const doc = await drawn(ctxFor(vm, { contentRail: rail }));
    const pops = [
      ...doc.querySelectorAll('#content-calpane [data-pop]'),
      ...doc.querySelectorAll('#content-side [data-pop]'),
    ];
    assert.ok(pops.length >= 2, `the calendar draws its chips (${pops.length})`);
    for (const el of pops) {
      assert.ok(el.hasAttribute('data-pop-press'), `[data-pop="${el.getAttribute('data-pop')}"] carries data-pop-press`);
    }
  }
});

test('the month grid keeps its grid roles', async () => {
  const vm = await universe();
  const doc = await drawn(ctxFor(vm));
  const grid = doc.querySelector('#content-calgridwrap');
  assert.equal(grid.getAttribute('role'), 'grid');
  assert.equal(doc.querySelector('#content-calgrid').getAttribute('role'), 'rowgroup');
  assert.equal(doc.querySelectorAll('#content-caldow [role="columnheader"]').length, 7);
  assert.equal(doc.querySelectorAll('#content-calgrid [role="gridcell"]').length, 30, 'September has 30 day cells');
  for (const r of doc.querySelectorAll('#content-calgrid > *')) assert.equal(r.getAttribute('role'), 'row');
});

test('a month with no posts says so in one line, with the way to the newest post', async () => {
  const vm = await universe();
  const doc = await drawn(ctxFor(vm, { contentCalMonth: '2026-08' }));
  const pane = doc.querySelector('#content-calpane');
  const empty = pane.querySelector('.kit-empty');
  assert.ok(empty, 'the kit empty state');
  assert.match(empty.textContent, /No posts this month\./);
  const btn = empty.querySelector('button');
  assert.ok(btn, 'one button');
  assert.equal(empty.querySelectorAll('button').length, 1);
  assert.match(btn.textContent, /Go to the newest post/);
  assert.equal(btn.getAttribute('data-action'), 'jump');
  assert.equal(btn.getAttribute('data-month'), '2026-09', 'to the newest post’s month');
  assert.ok(pane.querySelector('#content-calgridwrap'), 'the grid still says which kind of empty each day is');
  // A month with posts draws no such line.
  const full = await drawn(ctxFor(vm));
  assert.doesNotMatch(full.querySelector('#content-calpane').textContent, /No posts this month/);
});

test('a day’s posts are a list with keys, and each row Peeks', async () => {
  const vm = await universe();
  const doc = await drawn(ctxFor(vm, { contentRail: { ...M.R.initContentRail(), level: 2, day: '2026-09-12' } }));
  const list = doc.querySelector('#content-side [data-list-keys]');
  assert.ok(list, 'the day list is a [data-list-keys] list');
  assert.ok(list.getAttribute('id'), 'with an id, so its stop survives a repaint');
  assert.ok(list.getAttribute('aria-label'));
  const rows = list.querySelectorAll('[data-row]');
  assert.equal(rows.length, 2, 'two posts on Sep 12');
  for (const r of rows) {
    assert.equal(r.getAttribute('data-peek-action'), 'peek-open');
    assert.equal(r.getAttribute('data-peek-kind'), 'post');
    assert.ok(r.getAttribute('data-peek-id'));
    assert.equal(r.getAttribute('data-action'), 'railpost', 'Enter still opens the post in the rail');
  }
  assert.equal(rows.filter((r) => r.getAttribute('tabindex') === '0').length, 1, 'one tab stop');
  assert.doesNotMatch(list.innerHTML || '', /<b>Friday<\/b>/, 'a caption is escaped');
});

test('the rail is drawn beside the month at levels 1, 2 and 3, each in the kit card', async () => {
  const vm = await universe();
  const p2 = postIdOf(vm, 2);
  const levels = [
    M.R.initContentRail(),
    { ...M.R.initContentRail(), level: 2, day: '2026-09-12' },
    { ...M.R.initContentRail(), level: 3, day: '2026-09-12', post: p2.id },
  ];
  for (const rail of levels) {
    const doc = await drawn(ctxFor(vm, { contentRail: rail }));
    assert.ok(doc.querySelector('#content-calpane #content-calgridwrap'), `the month at level ${rail.level}`);
    const side = doc.querySelector('#content-side');
    assert.ok(side, `the rail at level ${rail.level}`);
    assert.ok(side.querySelector('.kit-card'), `the kit card at level ${rail.level}`);
    if (rail.level < 3) {
      assert.ok(side.querySelectorAll('.kit-stat').length >= 1, `level ${rail.level} figures on the kit stat`);
      assert.equal(side.querySelectorAll('.freshbig').length, 0, 'the old big number is gone');
      assert.equal(side.querySelectorAll('.dct').length, 0, 'the old day count line is gone');
    }
  }
});

test('a day press opens level 2; Back returns to the month with focus on that day cell; hover opens nothing', async () => {
  const vm = await universe();
  const doc = new KitDocument();
  const restore = install(doc, { requestAnimationFrame: (fn) => fn() });
  try {
    const host = (await mount(doc, '<div id="app"></div>'))[0];
    const ctx = ctxFor(vm);
    ctx._render = () => {
      while (host.firstChild) host.removeChild(host.firstChild);
      for (const n of M.MN.nodesFromMarkup(M.V.renderContentView(vm, ctx), doc)) host.appendChild(n);
    };
    ctx._render();
    const day = M.EV.getRegisteredAction('day', 'content');
    const cell = () => doc.querySelector('#content-calgrid .cell[data-d="2026-09-12"]');
    // A hover is not a press.
    await day(cell(), ctx, 'mouseover');
    assert.equal(ctx.contentRail.level, 1, 'a hover opens nothing');
    let pending = null;
    doc.addEventListener('click', (e) => {
      const t = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-action]') : null;
      if (!t) return;
      const fn = M.EV.getRegisteredAction(t.getAttribute('data-action'), 'content');
      if (fn) pending = fn(t, ctx, 'click');
    });
    cell().click();
    await pending;
    assert.equal(ctx.contentRail.level, 2, 'the day level opens');
    const back = doc.querySelector('#content-side [data-action="rback"]');
    assert.ok(back, 'Back');
    assert.equal(doc.activeElement, back, 'focus moves to Back');
    assert.match(cell().getAttribute('class'), /\bopen\b/, 'the open day is marked in the grid');
    back.click();
    await pending;
    assert.equal(ctx.contentRail.level, 1, 'the month again');
    assert.equal(doc.activeElement, cell(), 'focus on the day cell that opened it');
  } finally {
    restore();
  }
});

test('a month change slides once, in the direction pressed; any other paint does not slide', async () => {
  const vm = await universe();
  const doc = new KitDocument();
  const restore = install(doc, { requestAnimationFrame: (fn) => fn() });
  try {
    const host = (await mount(doc, '<div id="app"></div>'))[0];
    const ctx = ctxFor(vm);
    let seen = [];
    ctx._render = () => {
      while (host.firstChild) host.removeChild(host.firstChild);
      for (const n of M.MN.nodesFromMarkup(M.V.renderContentView(vm, ctx), doc)) host.appendChild(n);
      seen.push(doc.querySelector('#content-calgrid').getAttribute('data-slide'));
    };
    ctx._render();
    assert.equal(seen[0], null, 'the first paint does not slide');
    const prev = doc.querySelector('#content-calhead [data-action="calpg"][data-dir="prev"]');
    assert.ok(prev, 'the pager says its direction');
    seen = [];
    await M.EV.getRegisteredAction('calpg', 'content')(prev, ctx, 'click');
    assert.ok(seen.includes('prev'), `the month slides back (${seen})`);
    assert.equal(ctx.contentCalSlide, null, 'the slide is spent');
    seen = [];
    ctx._render();
    assert.equal(seen[0], null, 'a later paint does not slide again');
  } finally {
    restore();
  }
});

test('the month slide rides --dur and stops under Reduce Motion', () => {
  const css = require('node:fs').readFileSync(path.join(SOCIAL, 'styles', '22-content-cal.css'), 'utf8');
  assert.match(css, /#content-calgrid\[data-slide="next"\]\s*\{[^}]*animation:[^;]*var\(--dur\)/);
  assert.match(css, /#content-calgrid\[data-slide="prev"\]\s*\{[^}]*animation:[^;]*var\(--dur\)/);
  assert.match(css, /prefers-reduced-motion: reduce\)\s*\{[^}]*#content-calgrid\[data-slide\][^{]*\{\s*animation: none/);
  assert.match(css, /html\[data-motion="reduced"\][^{]*#content-calgrid\[data-slide\][^{]*\{\s*animation: none/);
});
