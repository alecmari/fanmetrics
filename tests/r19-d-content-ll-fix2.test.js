'use strict';

// tests/r19-d-content-ll-fix2.test.js — 1.9 Plan D, Content: the fix wave
// after the live look, items 3 to 7.
//
// 3. No raw remote cover in <img src>: the Calendar's day rows (where the live
//    look's CSP errors came from) and the Table go through the media cache
//    (sa-cover://); no cover yet is the kit letter tile.
// 4. Comment lines: a platform with no read shows no "0 comments read"; "No
//    comments have been read" only when no upload has a read; each line names
//    its platform (and its handle when two uploads share a platform).
// 5. Deleting a saved view: covered in r19-d-content-fixwave.test.js (I-4).
// 6. A linked post says so: "Linked to <release>", the name a door to the
//    release page, with or without a pace card.
// 7. W on the post page: the Since section carries the post's own window,
//    also when the chosen figure is not stored and no card is drawn.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const load = (rel) => import(pathToFileURL(path.join(SOCIAL, rel)).href);

const DAY = 86400000;
const PUB = '2026-11-01T00:00:00.000Z';
const at = (d) => new Date(Date.parse(PUB) + d * DAY).toISOString();
const COVER = 'https://example.invalid/cover/ct-ig-m.jpg';

function row(o) {
  return {
    id: o.id, platform: o.pk, basePlatform: o.pk, postType: 'video', handle: o.handle || `h${o.id}`,
    caption: 'the same clip everywhere', captionMissing: false, groupId: 'm-1',
    publishedAt: PUB, url: `https://example.com/${o.id}`, coverUrl: o.cover === undefined ? COVER : o.cover,
    views: o.views === undefined ? 1000 + o.id : o.views, likes: 10, comments: 5, capturedAt: at(3), history: [],
  };
}

async function world(rows, details, { releases = null, cache = {} } = {}) {
  const posts = await load('screens/content/posts.js');
  const F = await load('screens/content/filters.js');
  const vm = await contentUniverseFixture({ rows, anchor: '2026-11-05' });
  const fs = { ...F.initContentFilters(), win: 'life' };
  const g = posts.postGroupsFor(fs, vm).groups.find((x) => x.uploads.some((p) => p.postId === 1));
  const ctx = {
    activeArtistId: 'artist-1', mediaCache: cache, contentSel: 1, contentPostOpen: true,
    contentPage: {
      key: g.key, accountId: 'artist-1', status: 'ready', details: new Map(Object.entries(details).map(([k, v]) => [Number(k), v])),
      jumps: { status: 'ready', cards: [], releases: [] }, notes: { status: 'ready', list: [] },
      releases: releases || { status: 'ready', linked: [], mentions: [] },
    },
  };
  return { posts, F, vm, fs, g, ctx, html: () => posts.renderPostsWorkspace({ fs, vm, ctx }) };
}

const caps = (views = true) => [{ capturedAt: at(1), views: views ? 900 : null, likes: 8 }, { capturedAt: at(3), views: views ? 1000 : null, likes: 10 }];
const detail = (o = {}) => ({ comments: o.comments || [], totalCommentsCaptured: o.captured == null ? 0 : o.captured, commentRead: o.read || null, captures: caps(o.views !== false) });
const THREE = [row({ id: 1, pk: 'instagram' }), row({ id: 2, pk: 'tiktok' }), row({ id: 3, pk: 'youtube' })];

// ── item 3 ───────────────────────────────────────────────────────────────────

test('item 3: the Calendar day rows never put a raw remote cover in <img src>', async () => {
  const C = await load('screens/content/calendar.js');
  const w = await world(THREE, {});
  const day = String(w.vm.posts.find((p) => p.postId === 1).d).slice(0, 10);
  const rail = { day };
  const cold = C.renderCalendarRailDay({ fs: w.fs, vm: w.vm, rail, ctx: { ...w.ctx, mediaCache: {} } });
  assert.match(cold, /class="l2row/, 'the day rows are drawn');
  assert.doesNotMatch(cold, /<img[^>]*src="http/, 'no raw remote cover');
  assert.match(cold, /kit-cover/, 'not resolved yet: the kit letter tile');
  const warm = C.renderCalendarRailDay({ fs: w.fs, vm: w.vm, rail, ctx: { ...w.ctx, mediaCache: { [COVER]: 'sa-cover://abc' } } });
  assert.match(warm, /<img class="th" src="sa-cover:\/\/abc"/, 'the resolved cover, as the cards draw it');
  assert.doesNotMatch(warm, /src="http/);
});

test('item 3: the Table draws no raw remote cover for a group\'s uploads', async () => {
  const T = await load('screens/content/table.js');
  const w = await world(THREE, {});
  const fs = { ...w.fs, view: 'table' };
  for (const cache of [{}, { [COVER]: 'sa-cover://abc' }]) {
    const html = T.renderContentTable({ fs, vm: w.vm, rail: null, ctx: { ...w.ctx, mediaCache: cache } });
    assert.match(html, /<table|role="table"|ctnt-trow/, 'the table is drawn');
    assert.doesNotMatch(html, /<img[^>]*src="http/);
  }
});

// ── item 4 ───────────────────────────────────────────────────────────────────

test('item 4: two uploads read, one never read: no "0 comments read", no "No comments have been read", every line names its platform', async () => {
  const w = await world(THREE, {
    1: detail({ captured: 96, read: { at: at(3), reportedCount: 140, readCount: 96, reportedRounded: false, truncated: false } }),
    2: detail({ captured: 310, read: { at: at(3), reportedCount: 310, readCount: 310, reportedRounded: false, truncated: false } }),
    3: detail({ captured: 0, read: null }),
  });
  const html = w.html();
  const cm = html.slice(html.indexOf('ctnt-cm__cov'), html.indexOf('</section>', html.indexOf('ctnt-cm__cov')));
  assert.doesNotMatch(cm, /\b0 comments read/);
  assert.doesNotMatch(cm, /No comments have been read/);
  assert.match(cm, /No comment text was stored from these reads\./);
  assert.match(cm, /Instagram: Read 96 of /);
  assert.match(cm, /TikTok: Read 310 of /);
  assert.match(cm, /YouTube: not read here/);
});

test('item 4: no upload read at all says "No comments have been read for these uploads."', async () => {
  const w = await world(THREE, { 1: detail(), 2: detail(), 3: detail() });
  const html = w.html();
  assert.match(html, /No comments have been read for these uploads\./);
  assert.doesNotMatch(html, /\b0 comments read/);
});

test('item 4: two uploads on one platform are told apart by handle', async () => {
  const rows = [row({ id: 1, pk: 'instagram', handle: 'one' }), row({ id: 2, pk: 'instagram', handle: 'two' })];
  const w = await world(rows, { 1: detail({ captured: 4 }), 2: detail() });
  const html = w.html();
  assert.match(html, /Instagram @one: 4 comments read/);
  assert.match(html, /Instagram @two: not read here/);
});

// ── item 6 ───────────────────────────────────────────────────────────────────

test('item 6: a linked post names its release, the name a door to the release page (no pace card needed)', async () => {
  const w = await world(THREE, { 1: detail(), 2: detail(), 3: detail() }, {
    releases: { status: 'ready', linked: [{ releaseId: 'rel-night', title: 'Night Drive' }], mentions: [] },
  });
  const html = w.html();
  assert.match(html, /data-around/, 'the Around region stays');
  assert.match(html, /Linked to <button type="button" class="ctnt-link ctnt-rel__door" data-action="open-release" data-release-id="rel-night">Night Drive<\/button>/);
  assert.doesNotMatch(html, /data-action="content-rel-link"/, 'no write control');
});

// ── item 7 ───────────────────────────────────────────────────────────────────

test('item 7: the Since section carries the post\'s own window, also with no card drawn', async () => {
  for (const views of [true, false]) {
    const w = await world([row({ id: 1, pk: 'instagram', views: views ? 1001 : null })], { 1: detail({ views }) });
    const html = w.html();
    const sec = /<section class="ctnt-sec ctnt-since[^"]*"[^>]*>/.exec(html);
    assert.ok(sec, 'the Since section');
    assert.match(sec[0], /data-we-from="\d{4}-\d{2}-\d{2}" data-we-to="\d{4}-\d{2}-\d{2}" data-we-account="artist-1"/, `views ${views}`);
  }
});
