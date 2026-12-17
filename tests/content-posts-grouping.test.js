'use strict';

// tests/content-posts-grouping.test.js — grouping as the 1.6 Posts grid does
// it (2026-09-25 optimize-16 w2a1). The old creativeKey()/buildCreatives()
// grid (exact normalised caption) is retired; DESIGN-1.6 §5.3 stage 1 groups
// through adapters/content-adapter.js buildPostGroups:
//   a manual override (post_group_overrides) > the automatic rule (the same
//   18-character normalised caption prefix, different accounts, within 2
//   days, 3 when a date is only known to the day) > a single upload.
// The pins this file always held survive, restated: a manual group never
// claims a shared caption; solo: stands alone; captionMissing never merges;
// a hostile group id never reaches the markup; a caption with an apostrophe
// is escaped once and its hashtags still mark.
// (The rule's own arithmetic is pinned in tests/opt-w2-u22-content-model.test.js.)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);

function row(o) {
  return {
    id: o.id, platform: o.pk, basePlatform: o.pk.replace(/_\d+$/, ''), postType: 'video', handle: 'eliasthornemusic',
    caption: o.caption, captionMissing: !!o.captionMissing, groupId: o.groupId || null,
    publishedAt: o.at, url: `https://example.com/${o.id}`, coverUrl: null,
    views: o.views == null ? 100 : o.views, likes: 5, comments: 1, capturedAt: '2026-09-21T18:00:00.000Z',
    history: [],
  };
}

// 2026-09-27 owner: one grid→post model — "Grouped on this Mac" /
// "Grouped automatically" and the escaped caption/tags only render on the
// post page now, so this helper opens it directly.
async function render(rows, sel) {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const vm = await contentUniverseFixture({ rows });
  const html = posts.renderPostsWorkspace({ fs: { ...F.initContentFilters(), win: 'life' }, vm, ctx: { activeArtistId: 'artist-1', mediaCache: {}, contentSel: sel, contentPostOpen: sel != null } });
  return { html, vm, groups: posts.postGroupsFor({ ...F.initContentFilters(), win: 'life' }, vm).groups };
}

test('a manual group with different captions is ONE post, tagged "Grouped on this Mac", never "same caption"', async () => {
  const { html, groups } = await render([
    row({ id: 1, pk: 'instagram', caption: 'first caption entirely', groupId: 'cr-1-2', at: '2026-09-10T18:00:00.000Z' }),
    row({ id: 2, pk: 'facebook', caption: 'something else', groupId: 'cr-1-2', at: '2026-09-01T18:00:00.000Z' }),
  ], 1);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].basis, 'manual');
  assert.match(html, /2 uploads on 2 platforms<span class="ctnt-ptag">Grouped on this Mac<\/span>/);
  assert.doesNotMatch(html, /Grouped automatically/);
});

test('solo: pulls an upload out of its automatic group; the rest stay grouped', async () => {
  const { groups } = await render([
    row({ id: 1, pk: 'instagram', caption: 'dancing queen #abba', at: '2026-07-30T18:00:00.000Z' }),
    row({ id: 2, pk: 'tiktok', caption: 'dancing queen #music', at: '2026-07-30T19:00:00.000Z' }),
    row({ id: 3, pk: 'facebook', caption: 'dancing queen #piano', groupId: 'solo:3', at: '2026-07-30T20:00:00.000Z' }),
  ]);
  const sizes = groups.map((g) => g.uploads.length).sort();
  assert.deepEqual(sizes, [1, 2]);
  assert.ok(groups.find((g) => g.uploads.length === 1 && g.uploads[0].postId === 3));
});

test('captionMissing uploads never merge, even when every placeholder reads "Untitled post"', async () => {
  const { groups } = await render([
    row({ id: 1, pk: 'youtube', caption: 'Untitled post', captionMissing: true, at: '2026-09-12T18:00:00.000Z' }),
    row({ id: 2, pk: 'twitch', caption: 'Untitled post', captionMissing: true, at: '2026-09-12T19:00:00.000Z' }),
  ]);
  assert.equal(groups.length, 2);
});

test('an automatic group is tagged "Grouped automatically" (post page) and heads with its largest single-platform figure (grid card)', async () => {
  const rows = [
    row({ id: 1, pk: 'instagram', caption: 'the lost woods #pixel', views: 125144, at: '2026-09-08T23:36:11.000Z' }),
    row({ id: 2, pk: 'tiktok', caption: 'the lost woods #arcadian', views: 3373, at: '2026-09-08T23:32:44.000Z' }),
  ];
  const { html, groups } = await render(rows, 2);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].lead.postId, 1);
  assert.match(html, /Grouped automatically/);
  // 2026-09-27 owner: one grid→post model — the card's figure is grid-only.
  const { html: grid } = await render(rows, null);
  // 2026-09-25 optimize-16 w2a1 (fix round): the noun is its own ellipsis
  // cell (the number never gives way), with its full words as a title.
  // 1.9 Task 7: the card's figure is a kit stat with its number host.
  assert.match(grid, /data-num-value="125144" data-num-label="Views, Instagram"/);
  assert.doesNotMatch(grid, /128,517|128517|129K/, 'never the sum of the two uploads');
});

test('escaping: a hostile group id never reaches the markup, raw or escaped', async () => {
  const evil = 'x"><img src=y onerror=alert(1)>';
  const { html } = await render([
    row({ id: 1, pk: 'instagram', caption: 'one', groupId: evil, at: '2026-09-10T18:00:00.000Z' }),
    row({ id: 2, pk: 'facebook', caption: 'two', groupId: evil, at: '2026-09-10T18:00:00.000Z' }),
  ], 1);
  assert.doesNotMatch(html, /<img src=y/);
  assert.doesNotMatch(html, /onerror=alert/, 'the id is a Map key only: it is never printed');
});

test('caption: an apostrophe is escaped once, never a "#39" tag, and real hashtags still mark', async () => {
  const { html } = await render([row({ id: 1, pk: 'instagram', caption: "don't stop me now #queen #piano", at: '2026-09-10T18:00:00.000Z' })], 1);
  assert.match(html, /don&#39;t stop me now <span class="ctnt-tag">#queen<\/span> <span class="ctnt-tag">#piano<\/span>/);
  assert.doesNotMatch(html, /<span class="ctnt-tag">#39<\/span>/);
});
