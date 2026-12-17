'use strict';

// design-17 covers-group: a group's picture falls through to a sibling
// upload's cover when the lead's (expiring) link errors.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);

const IG = 'https://scontent.cdninstagram.com/v/a.jpg?oe=6A000000&oh=x';
const IG_FRESH = 'https://scontent.cdninstagram.com/v/b.jpg?oe=6B000000&oh=x';
const YT = 'https://i.ytimg.com/vi/abc/hq.jpg';
const TT = 'https://p16.tiktokcdn.com/x.jpeg?x-expires=1790000000&x-signature=s';

test('candidates: lead first, then non-expiring hosts, then freshest signed', async () => {
  const A = await import(R('adapters/content-adapter.js'));
  const ups = [{ cover: IG }, { cover: TT }, { cover: YT }, { cover: IG_FRESH }, { cover: IG }, {}];
  assert.deepEqual(A.coverCandidates(ups, IG), [IG, YT, IG_FRESH, TT]);
  assert.equal(A.coverExpiry(IG), 0x6A000000);
  assert.equal(A.coverExpiry(TT), 1790000000);
  assert.equal(A.coverExpiry(YT), null);
});

test('pickGroupCover prefers a resolved sibling over an errored lead', async () => {
  const A = await import(R('adapters/content-adapter.js'));
  const g = { cover: IG, covers: [IG, YT] };
  assert.equal(A.pickGroupCover(g, { [IG]: 'error', [YT]: 'sa-cover://yt' }).src, 'sa-cover://yt');
  assert.equal(A.pickGroupCover(g, { [IG]: 'sa-cover://ig', [YT]: 'sa-cover://yt' }).src, 'sa-cover://ig');
  assert.deepEqual(A.pickGroupCover(g, { [IG]: 'error', [YT]: 'pending' }), { url: null, src: null, pending: true });
  assert.equal(A.pickGroupCover(g, { [IG]: 'error', [YT]: 'error' }).pending, false);
});

test('cover slot repaints for the fallback candidate', async () => {
  const S = await import(R('cover-slots.js'));
  S.resetCoverSlots();
  const cache = { [IG]: 'pending', [YT]: 'pending' };
  const render = () => {
    const ok = [IG, YT].map((u) => cache[u]).find((v) => v && v !== 'pending' && v !== 'error');
    return `<span class="art">${ok || 'tile'}</span>`;
  };
  const html = S.coverSlot([IG, YT], render, cache);
  const id = /data-cover-slot="(cs\d+)"/.exec(html)[1];
  const doc = { node: { outerHTML: html }, querySelector(sel) { return sel.includes(id) ? this.node : null; } };
  cache[IG] = 'error';
  assert.equal(S.patchCoverSlots(IG, doc), 1);
  assert.match(doc.node.outerHTML, /tile/);
  assert.equal(S.coverSlotCount(), 1, 'still waiting on the YouTube cover');
  assert.match(doc.node.outerHTML, new RegExp(`data-cover-slot="${id}"`));
  cache[YT] = 'sa-cover://yt';
  assert.equal(S.patchCoverSlots(YT, doc), 1);
  assert.match(doc.node.outerHTML, /sa-cover:\/\/yt/);
  assert.equal(S.coverSlotCount(), 0);
});

test('Posts card draws the sibling cover when the lead cover errored', async () => {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');
  const vm = await contentUniverseFixture();
  const YTF = 'https://i.ytimg.com/vi/H2CAjLf8gGM/hq.jpg';
  for (const p of vm.posts) if (p.postId === 1646) p.cover = YTF;
  const card = (mediaCache) => {
    const html = posts.renderPostsWorkspace({ fs: F.initContentFilters(), vm, ctx: { activeArtistId: 'artist-1', mediaCache, contentSel: 1644 } });
    const i = html.indexOf('data-i="1631"');
    return html.slice(html.lastIndexOf('<li class="ctnt-card', i), html.indexOf('</li>', i));
  };
  const IGF = 'https://cdn.example/ig.jpg';
  assert.match(card({ [IGF]: 'error', [YTF]: 'sa-cover://yt' }), /<img class="ctnt-card__img" src="sa-cover:\/\/yt"/);
  assert.match(card({ [IGF]: 'error', [YTF]: 'error' }), /pk-tile/);
});
