'use strict';

// tests/opt-w2-u210-roster-integrate.test.js — optimize-16 W2 integration
// round (2026-09-27), Roster (DESIGN-1.6 §5.10, §4.5, §6). Pins the three
// fixes the second verifier verdict asked for:
//   1  the top post with a cover: the cover in its own grid column (no
//      float), the figure never breaks mid-phrase, no unbalanced quotes;
//   2  five data tracks that fit 1280–1728 with the sidebar open (pinned in
//      opt-w2-u210-roster-fixround.test.js items 2 and 6);
//   3  the size flag's door opens components/jump-card.js with the posts in
//      that interval, and the card's one door goes to Content for that
//      artist and account;
// and that renderRosterTable is the table alone, for Today to reuse.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer/social', rel);
const CSS = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-roster.css'), 'utf8');
const CSS_NC = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
const NOW = '2026-09-25T15:00:00.000Z';

let A; let V; let H; let EV;
test.before(async () => {
  A = await import(url('screens/roster/adapter.js'));
  V = await import(url('screens/roster/view.js'));
  H = await import(url('screens/roster/handlers.js'));
  EV = await import(url('core/events.js'));
  await import(url('screens/roster/index.js'));
});

const textOf = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function passport(n, from, extra = {}) {
  return {
    metric: { kind: 'followers', noun: 'followers' },
    whose: { platform: 'instagram', platformKey: 'instagram', accountKey: 'instagram', handle: '@xan' },
    value: { n }, period: { kind: 'point' },
    asOf: { basis: 'moment', dataDate: '2026-09-21' }, exact: { mark: null },
    compare: from == null ? null : {
      from: { n: from, date: '2026-09-14' }, to: { n, date: '2026-09-21' }, sameSource: true, reason: null,
      delta: n - from, pct: ((n - from) / from) * 100, days: 7, ...extra,
    },
  };
}

const JUMP = {
  pct: 31.666, days: 7, usualPct: 0.06, postsBetween: 2, postIds: [11, 12],
  interval: { from: '2026-09-14', to: '2026-09-21', precisionDays: 7 },
  headline: 'Unusual jump: +8,851 in the week to Sep 21 (a usual week is about +18)',
};

function block(over = {}) {
  return {
    ok: true, now: NOW,
    windows: { followers: { ok: true, from: '2026-09-14', to: '2026-09-21', days: 7 }, spotify: { ok: false } },
    artists: [{
      id: 'x', name: 'Xan', names: 1, accounts: 1, up: { up: 1, of: 1 }, asOf: '2026-09-21', newer: null,
      followers: {
        ok: true, narrow: ['instagram'], wide: ['instagram'],
        rows: [{
          key: 'instagram', platformKey: 'instagram', platform: 'instagram', handleText: '@xan', noun: 'followers', state: 'change',
          change: 8851, primary: true, passport: passport(36802, 27951, { unusual: true, jump: true }), jump: JUMP, spark: null,
        }],
      },
      listeners: { state: 'absent', reason: 'not_collected' }, streams: { state: 'absent', reason: 'not_collected' },
      topPost: {
        state: 'ok',
        post: {
          postId: 7, platform: 'instagram', platformKey: 'instagram', typeWord: 'reel', publishDay: '2026-09-17',
          caption: 'Winter Solace! A long caption that the cell clamps', cover: 'https://cdn.example/c.jpg',
          figure: { value: 1094, noun: 'views', metricKey: 'views', date: '2026-09-21', ageDays: 4 },
          words: { display: 'about half of usual' },
        },
      },
      postsThisWeek: { state: 'ok', from: '2026-09-15', to: '2026-09-21', perPlatform: [{ platform: 'instagram', count: 2 }] },
      errors: {},
      ...over,
    }],
  };
}

const POSTS = [
  { id: 13, postType: 'reel', publishedAt: '2026-09-23T15:00:00Z', caption: 'after the window', coverUrl: null, views: 5, capturedAt: '2026-09-24T12:00:00Z' },
  { id: 12, postType: 'photo', publishedAt: '2026-09-17T15:00:00Z', caption: 'Second ... See more', coverUrl: 'https://cdn.example/12.jpg', views: null, likes: 310, capturedAt: '2026-09-21T18:00:00Z' },
  { id: 11, postType: 'reel', publishedAt: '2026-09-15T15:00:00Z', caption: 'First <b>', coverUrl: 'https://cdn.example/11.jpg', views: 12000, capturedAt: '2026-09-21T18:00:00Z' },
];

// ── 1 · the top post with a cover ──────────────────────────────────────────
test('1: with a cover the post block is a grid (cover | text); the figure keeps its phrases whole; no added quotes', () => {
  const b = block();
  const cover = b.artists[0].topPost.post.cover;
  const html = V.renderRoster(A.buildRosterVM({ status: 'ready', block: b, spans: {} }), { collectRole: 'writer', mediaCache: { [cover]: 'data:image/png;base64,AAAA' } });
  const post = html.match(/<div class="rst-post rst-post--art">[\s\S]*?<\/div><\/div><\/div>/)[0];
  assert.match(post, /^<div class="rst-post rst-post--art"><div class="rst-post__g"><span class="rst-post__art"><img [^>]+><\/span><div class="rst-post__tx"><p class="rst-post__t">/,
    'the cover is its own grid item; the type line, caption and figure share the other column');
  assert.match(post, /<p class="rst-post__cap">Winter Solace! A long caption that the cell clamps<\/p>/, 'no quote marks a clamp could leave open');
  assert.doesNotMatch(html, /[“”]/);
  assert.match(post, /<span class="rst-nw"><button [^>]*class="pp-num[^"]*"[^>]*><span class="pp-num__v">1,094<\/span><\/button> views<\/span>/, '"1,094 views" is one unit');
  assert.match(post, /<span class="rst-nw">\(4 days old\)<\/span>/, '"(4 days old)" is one unit');
  assert.match(post, /<span class="rst-nw rst-post__asof">· as of Sep 21<\/span>/, '"· as of Sep 21" is one unit');
  assert.doesNotMatch(CSS_NC, /float:/, 'no float anywhere in the roster');
  assert.match(CSS_NC, /\.rst-post__g \{[^}]*display: grid;[^}]*grid-template-columns: var\(--rst-art-w\) minmax\(0, 1fr\);/);
  assert.match(CSS_NC, /@container rstpost \(max-width: 199px\)/, 'a narrow cell stacks the cover above the text');
  assert.match(CSS_NC, /\.rst-post__cap \{[^}]*-webkit-line-clamp: 3;/);
});

// ── 3 · the jump card behind the size flag ─────────────────────────────────
test('3: the flag door is a disclosure for the jump card (not a Content jump)', () => {
  const html = V.renderRoster(A.buildRosterVM({ status: 'ready', block: block(), spans: {} }), { collectRole: 'writer' });
  const flag = html.match(/<p class="rst-flag">[\s\S]*?<\/p>/)[0];
  assert.match(flag, /data-action="roster-jump" data-artist-id="x" data-key="instagram" aria-expanded="false" aria-controls="rst-jump-x-instagram"/);
  assert.match(textOf(flag), /2 posts between the readings/);
  assert.doesNotMatch(flag, /open-artist-at/, 'the door opens the card, not Content in general');
  assert.doesNotMatch(html, /rst-jrow/, 'closed until asked');
});

test('3: open, the card sits in a full-width row under the artist with the interval’s posts (main’s ids only), oldest first', () => {
  const b = block();
  const vm = A.buildRosterVM({ status: 'ready', block: b, spans: {} });
  const ctx = {
    collectRole: 'writer',
    mediaCache: { 'https://cdn.example/11.jpg': 'data:image/png;base64,BBBB', 'https://cdn.example/12.jpg': 'pending' },
    rosterJump: { artistId: 'x', key: 'instagram', status: 'ready', posts: POSTS },
  };
  const html = V.renderRoster(vm, ctx);
  const row = html.match(/<tr class="rst-jrow" data-artist-id="x"><td class="rst-jcell" colspan="5">[\s\S]*?<\/td><\/tr>/);
  assert.ok(row, 'one full-width row, colspan = the five tracks');
  assert.match(html, /<tr class="rst-row is-jump-open" data-artist-id="x">[\s\S]*?<\/tr><tr class="rst-jrow"/, 'directly under its artist');
  const card = row[0];
  assert.match(card, /<article class="pp-jump"/, 'the shared jump card');
  assert.match(card, /id="rst-jump-x-instagram"/);
  assert.match(textOf(card), /Unusual jump: \+8,851 in the week to Sep 21 \(a usual week is about \+18\)/, 'main’s sentence, verbatim');
  const caps = [...card.matchAll(/<span class="pp-jump__cap">([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(caps, ['First &lt;b&gt;', 'Second…'], 'the two posts in the interval, oldest first, escaped, the fold removed');
  assert.doesNotMatch(card, /after the window/, 'a post outside main’s interval ids is never shown');
  assert.match(card, /<img class="pp-jump__cover" src="data:image\/png;base64,BBBB"/, 'a cover resolved through media:cover');
  assert.equal((card.match(/pp-jump__cover/g) || []).length, 1, 'a pending cover is not drawn (the row is text-only until it lands)');
  assert.match(textOf(card), /12,000 views as of Sep 21/);
  assert.match(textOf(card), /310 likes as of Sep 21/, 'no views reported → likes, named');
  assert.match(card, /data-action="jump:open-posts" data-account="instagram" data-platform="instagram" data-from="2026-09-14" data-to="2026-09-21">Open these posts in Content</);
  assert.match(card, /data-action="roster-jump" data-artist-id="x" data-key="instagram" aria-expanded="true">Close</);
  assert.match(html.match(/<p class="rst-flag">[\s\S]*?<\/p>/)[0], /aria-expanded="true"/);
});

test('3: while reading it says so; a failed read says so with Retry; a missing post is counted, never invented', () => {
  const vm = A.buildRosterVM({ status: 'ready', block: block(), spans: {} });
  const loading = V.renderRoster(vm, { collectRole: 'writer', rosterJump: { artistId: 'x', key: 'instagram', status: 'loading', posts: [] } });
  assert.match(textOf(loading), /Reading the 2 posts…/);
  assert.doesNotMatch(loading, /jump:open-posts/, 'no door until there are posts to open');
  const err = V.renderRoster(vm, { collectRole: 'writer', rosterJump: { artistId: 'x', key: 'instagram', status: 'error', posts: [] } });
  assert.match(textOf(err), /Couldn’t read these posts\. Retry/);
  assert.match(err, /data-action="roster-jump-retry"/);
  const partial = V.renderRoster(vm, { collectRole: 'writer', rosterJump: { artistId: 'x', key: 'instagram', status: 'ready', posts: [POSTS[2]] } });
  assert.match(textOf(partial), /1 of the 2 posts is not in this Mac’s post list\./);
});

test('3: rosterJumpModel uses main’s timing note when the block carries it, and never words one itself', () => {
  const vm = A.buildRosterVM({ status: 'ready', block: block(), spans: {} });
  const row = vm.artists[0].followers.rows[0];
  const m = A.rosterJumpModel(row, { status: 'ready', posts: POSTS });
  assert.equal(m.timing, null);
  assert.equal(m.expected, 2);
  const withTiming = { ...row, jump: { ...JUMP, timing: { lead: 'Posted between the Sep 14 and Sep 21 readings (timing only, ±7 days): the Sep 15 reel and the Sep 17 photo.', baseRateText: 'In the 12 weeks before, 8 of 12 weekly intervals on this account had posts, and the largest weekly move was +244.' } } };
  const m2 = A.rosterJumpModel(withTiming, { status: 'ready', posts: POSTS });
  assert.match(m2.timing.lead, /^Posted between/);
  assert.equal(A.rosterJumpModel({ ...row, jump: null }, null), null);
});

test('3: unfoldCaption and contentWindowFor', () => {
  assert.equal(A.unfoldCaption('The Voice ... See more'), 'The Voice…');
  assert.equal(A.unfoldCaption('see more of us'), 'see more of us');
  assert.equal(A.contentWindowFor('2026-09-21', '2026-09-25T15:00:00Z'), '7d');
  assert.equal(A.contentWindowFor('2026-09-14', '2026-09-25T15:00:00Z'), '28d');
  assert.equal(A.contentWindowFor('2026-06-01', '2026-09-25T15:00:00Z'), '90d');
});

test('3: roster-jump opens, reads the account’s posts through postHistory, repaints; a second click closes', async () => {
  const calls = [];
  let paints = 0;
  globalThis.window = { api: { v2: { postHistory: { load: async (id, opts) => { calls.push([id, opts]); return { posts: POSTS }; } } } } };
  try {
    const ctx = { rosterData: { status: 'ready', block: block(), spans: {} }, mediaCache: {}, _render: () => { paints += 1; } };
    const btn = { dataset: { artistId: 'x', key: 'instagram' } };
    await H.actions['roster-jump'](btn, ctx, 'click');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'x');
    assert.equal(calls[0][1].platform, 'instagram');
    assert.equal(calls[0][1].sort, 'recent');
    assert.ok(Number.isInteger(calls[0][1].rangeDays) && calls[0][1].rangeDays > 0);
    assert.equal(ctx.rosterJump.status, 'ready');
    assert.equal(ctx.rosterJump.posts.length, 3);
    assert.ok(paints >= 2, 'painted while reading and again when read');
    await H.actions['roster-jump'](btn, ctx, 'click');
    assert.equal(ctx.rosterJump, null, 'the same door closes it');
    globalThis.window.api.v2.postHistory.load = async () => { throw new Error('boom'); };
    await H.actions['roster-jump'](btn, ctx, 'click');
    assert.equal(ctx.rosterJump.status, 'error');
    await H.actions['roster-jump']({ dataset: {} }, ctx, 'click');
    assert.equal(ctx.rosterJump.status, 'error', 'a door with no data does nothing');
  } finally {
    delete globalThis.window;
  }
});

test('3: jump:open-posts is Roster’s own route-scoped door: Content filtered to that account, for that row’s artist', async () => {
  const fn = EV.getRegisteredAction('jump:open-posts', 'roster');
  assert.equal(typeof fn, 'function', 'registered for the roster route');
  const events = [];
  globalThis.window = { dispatchEvent: (ev) => { events.push(ev); return true; } };
  const hadCE = typeof globalThis.CustomEvent === 'function';
  if (!hadCE) globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };
  try {
    const ctx = { rosterData: { block: { now: NOW } }, rosterJump: { artistId: 'x', key: 'instagram' } };
    const target = {
      dataset: { platform: 'instagram', from: '2026-09-14', to: '2026-09-21' },
      closest: () => ({ getAttribute: (k) => (k === 'data-artist-id' ? 'x' : null) }),
    };
    await fn(target, ctx, 'click');
    assert.deepEqual(ctx.contentFilters.accts, ['instagram']);
    assert.equal(ctx.contentFilters.win, '28d');
    assert.equal(ctx.contentFilters.view, 'posts');
    assert.equal(ctx.rosterJump, null);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'sa:open-artist-at');
    assert.deepEqual(events[0].detail, { artistId: 'x', route: 'content' });
  } finally {
    delete globalThis.window;
    if (!hadCE) delete globalThis.CustomEvent;
  }
});

// ── reuse: the table alone ─────────────────────────────────────────────────
test('renderRosterTable is the table alone (no page head, lede or footer), for Today to draw', () => {
  const vm = A.buildRosterVM({ status: 'ready', block: block(), spans: {} });
  const t = V.renderRosterTable(vm, { collectRole: 'reader' });
  assert.match(t, /^<div class="rst-tbl"><div class="rst-plate"><table class="rst-table">/);
  assert.doesNotMatch(t, /rst-head|rst-lede|rst-foot|<h1/);
  assert.equal((t.match(/<th scope="col"/g) || []).length, 5);
  assert.match(CSS_NC, /\.rst-tbl \{ container: rst \/ inline-size; \}/, 'the container queries run on the table’s own box');
  assert.equal(V.renderRosterTable(null, {}).includes('<tbody></tbody>'), true, 'no model → an empty table, never a throw');
});
