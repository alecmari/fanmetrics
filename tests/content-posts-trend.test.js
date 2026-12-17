'use strict';

// tests/content-posts-trend.test.js — the post page's "Since it was posted"
// and "Every capture" (1.6 post page, owner-approved round 3 of
// .sa-work/mocks/content-audience/post-page.html). Replaces the w2a1 Trend
// small multiples. Pins: one row per upload on its own scale, never summed;
// every capture a real dot (a Lens stop); gaps over 3× the median interval
// dashed and labelled; one reading says the line starts at the next capture;
// metric chips draw only the uploads that stored the metric (Saves only where
// stored); the range is named in the header; absent is "—", never 0; the
// page mode's list rail + "3 of N" head; every IPC string escaped.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);
const DAY = 86400000;
const PUB = '2026-06-03T18:00:00.000Z';
const at = (d) => new Date(Date.parse(PUB) + d * DAY).toISOString();

function row(o) {
  return {
    id: o.id, platform: o.pk, basePlatform: o.pk.replace(/_\d+$/, ''), postType: o.type || 'video', handle: o.handle || 'eliasthornemusic',
    caption: o.caption || 'the same clip everywhere', captionMissing: false, groupId: o.groupId || 'g1',
    publishedAt: o.at || PUB, url: `https://example.com/${o.id}`, coverUrl: null,
    views: null, likes: null, comments: null, capturedAt: '2026-09-21T18:00:00.000Z', history: o.history || [],
  };
}

const h = (d, v, l) => ({ day: at(d).slice(0, 10), capturedAt: at(d), views: v, likes: l, comments: null });

// 2026-09-27 owner: one grid→post model — the post page (Since it was posted,
// Every capture, ‹ Content) only renders when contentPostOpen is true; the grid
// no longer auto-selects/shows a detail pane. Every call in this file wants
// the post page unless it explicitly asks for the grid.
async function render(rows, sel, extra = {}, captures = null) {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const vm = await contentUniverseFixture({ rows });
  const fs = { ...F.initContentFilters(), win: 'life' };
  const groups = posts.postGroupsFor(fs, vm).groups;
  const ctx = { activeArtistId: 'artist-1', mediaCache: {}, contentSel: sel, contentPostOpen: true, ...extra };
  if (captures) {
    const g = groups.find((x) => x.uploads.some((p) => p.postId === sel));
    const details = new Map(Object.entries(captures).map(([id, list]) => [Number(id), { comments: [], totalCommentsCaptured: 0, captures: list }]));
    ctx.contentPage = { key: g.key, accountId: 'artist-1', status: 'ready', details, jumps: { status: 'ready', cards: [] }, notes: { status: 'ready', list: [] } };
    if (typeof extra.keyed === 'function') Object.assign(ctx, extra.keyed(g.first.postId));
  }
  return posts.renderPostsWorkspace({ fs, vm, ctx });
}
// 1.9 D Content Task 16 (M4): By platform now comes before Since; Since ends
// where "Around the same time" (always drawn) starts.
const since = (html) => html.slice(html.indexOf('id="content-since-h"'), html.indexOf('id="content-around-h"'));

// 1.9 D Content Task 15: the loading skeleton and the empty state are the kit's (K17).
test('no capture at all: a skeleton while reading, then the section says so and draws nothing', async () => {
  const busy = since(await render([row({ id: 1, pk: 'instagram' })], 1));
  assert.match(busy, /aria-busy="true"/);
  assert.match(busy, /class="kit-skel kit-skel--chart"/);
  const t = since(await render([row({ id: 1, pk: 'instagram' })], 1, {}, { 1: [] }));
  assert.match(t, /No readings for this post yet\./);
  assert.match(t, />Open Connections</);
  assert.doesNotMatch(t, /chart-hit/);
});

test('one reading: a single dot and "The line starts at the next capture", no invented change', async () => {
  const t = since(await render([row({ id: 1, pk: 'instagram', history: [h(4, 4221780, 198743)] })], 1));
  assert.equal((t.match(/class="chart-hit"/g) || []).length, 1);
  assert.match(t, /The line starts at the next capture\./);
  assert.doesNotMatch(t, /since first reading/);
});

test('one row per upload on its own scale, never a sum; +X since first reading and first → latest', async () => {
  const html = await render([
    row({ id: 1, pk: 'instagram', history: [h(4, 18533, 1), h(10, 20000, 2), h(110, 27933, 3)] }),
    row({ id: 2, pk: 'tiktok', history: [h(4, 3036, 1), h(110, 5839, 2)] }),
  ], 1);
  const t = since(html);
  assert.equal((t.match(/class="ctnt-since__row"/g) || []).length, 2);
  assert.match(t, /\+9,400<\/p><p class="ctnt-since__sub">since first reading/);
  assert.match(t, /18,533 → <strong>27,933<\/strong>/);
  assert.match(t, /\+2,803/);
  assert.match(t, /each upload on its own scale/);
  assert.match(t, /never added together/);
  assert.doesNotMatch(html, /33,772|12,203/, 'never the sum across uploads');
  assert.match(t, /day 4 → day 110 · 3 captures/);
  assert.match(t, /≈ \+\d[\d,]* \/ day/, 'the last interval per-day rate is marked approximate');
});

test('a gap over 3× the median interval is dashed and labelled "no reading · N d"', async () => {
  const hist = [4, 5, 6, 7, 8, 21].map((d, i) => h(d, 100 + i * 10, null));
  const t = since(await render([row({ id: 1, pk: 'tiktok', history: hist })], 1));
  assert.equal((t.match(/class="ctnt-since__seg is-gap"/g) || []).length, 1);
  assert.match(t, /no reading · 13 d/);
  assert.equal((t.match(/class="chart-hit"/g) || []).length, 6, 'every capture is a real dot');
});

test('metric chips: Saves only where stored, and a chip draws only the uploads that have it', async () => {
  const caps = {
    1: [{ capturedAt: at(4), views: 100, likes: 5, saves: null }, { capturedAt: at(5), views: 120, likes: 6, saves: null }],
    2: [{ capturedAt: at(4), views: 50, likes: 2, saves: 3 }, { capturedAt: at(5), views: 60, likes: 3, saves: 4 }],
  };
  const rows = [row({ id: 1, pk: 'instagram' }), row({ id: 2, pk: 'tiktok' })];
  let t = since(await render(rows, 1, {}, caps));
  assert.match(t, /data-m="saves"/);
  assert.equal((t.match(/class="ctnt-since__row"/g) || []).length, 2);
  t = since(await render(rows, 1, { keyed: (k) => ({ contentPpMetric: { key: String(k), value: 'saves' } }) }, caps));
  assert.equal((t.match(/class="ctnt-since__row"/g) || []).length, 1);
  assert.match(t, /Saves not stored for @eliasthornemusic\./);
  const noSaves = since(await render(rows, 1, {}, { 1: caps[1], 2: caps[1] }));
  assert.doesNotMatch(noSaves, /data-m="saves"/);
});

test('range chips: the chosen range is named in the header and cuts by age since posting', async () => {
  const caps = { 1: [0.5, 1, 1.5, 10, 40].map((d, i) => ({ capturedAt: at(d), views: 100 + i })) };
  const t = since(await render([row({ id: 1, pk: 'instagram' })], 1, { keyed: (k) => ({ contentPpRange: { key: String(k), value: '48h' } }) }, caps));
  assert.match(t, /First 48 h · Jun \d+ → Jun \d+/);
  assert.equal((t.match(/class="chart-hit"/g) || []).length, 3);
  // Task 15: the range is the kit segmented (K2): the chosen tab is aria-selected.
  assert.match(t, /aria-selected="true"[^>]*data-r="48h"/);
});

test('every capture: one table for the chosen upload, latest 7 with "All N"; absent is "—", never 0', async () => {
  const list = [];
  for (let d = 4; d < 14; d += 1) list.push({ capturedAt: at(d), views: d === 12 ? null : d * 100 });
  const html = await render([row({ id: 1, pk: 'facebook' }), row({ id: 2, pk: 'tiktok' })], 1, {}, { 1: list, 2: list.slice(0, 3) });
  // Task 16: Every capture is the page's last section (the raw log).
  const t = html.slice(html.indexOf('id="content-caps-h"'));
  assert.match(t, /latest 7 of 10/);
  assert.match(t, /data-action="content-pp-allcaps"[^>]*>All 10</);
  assert.equal((t.match(/data-action="content-pp-upload"/g) || []).length, 2, 'a segmented control of uploads');
  // Task 15: the kit table (K12); an absent reading is its gap mark, never 0.
  const body = t.slice(t.indexOf('<tbody>'), t.indexOf('</tbody>'));
  assert.equal((body.match(/<tr /g) || []).length, 7);
  assert.match(body, /class="kit-gap"[^>]*>—</);
  // Content WB fix wave (M-7): the figures sit inside a source trigger now,
  // so "never 0" is read there, and the day-12 row (no views read) is a gap.
  assert.doesNotMatch(body, /kit-source-trigger__num">0</);
  const day12 = (body.match(/<tr [^>]*>(?:(?!<\/tr>)[\s\S])*day 12(?:(?!<\/tr>)[\s\S])*<\/tr>/) || [''])[0];
  assert.ok(day12, 'the day-12 row is drawn');
  assert.match(day12, /class="kit-gap"[^>]*>—</, 'its absent reading is the gap mark');
  assert.doesNotMatch(day12, /kit-source-trigger__num/, 'and no figure');
  assert.match(t, /Change vs previous capture/);
});

test('page mode: the list rail in the grid order, "N of M", arrows and ‹ Content; the grid is not drawn', async () => {
  const rows = [
    row({ id: 1, pk: 'instagram', groupId: 'a', caption: 'one', at: '2026-09-10T18:00:00.000Z' }),
    row({ id: 2, pk: 'tiktok', groupId: 'b', caption: 'two', at: '2026-09-09T18:00:00.000Z' }),
    row({ id: 3, pk: 'facebook', groupId: 'c', caption: 'three', at: '2026-09-08T18:00:00.000Z' }),
  ];
  const html = await render(rows, 2, { contentPostOpen: true });
  assert.match(html, /class="ctnt-pm"/);
  // Task 13: the back link is a kit button (a chevron and "Content").
  assert.match(html, /<button type="button" class="kit-btn[^"]*" aria-label="Back to Content" data-action="content-pm-back">[\s\S]*?<span class="kit-btn__label">Content<\/span><\/button>/);
  assert.match(html, /class="ctnt-pm__pos n">2 of 3</);
  assert.match(html, /data-pm-dir="prev"/);
  assert.match(html, /data-pm-dir="next"/);
  assert.equal((html.match(/class="ctnt-pm__row/g) || []).length, 3);
  assert.match(html, /class="ctnt-pm__row is-cur"[^>]*data-i="2"/);
  assert.match(html, /data-scroll-preserve="content-pm-rail"/);
  assert.doesNotMatch(html, /id="content-grid"/);
  const grid = await render(rows, 2, { contentPostOpen: false });
  assert.match(grid, /id="content-grid"/, 'closed: the grid');
});

test('escaping: a hostile handle is escaped in the rows, the Lens stops and the rail', async () => {
  const html = await render([row({ id: 1, pk: 'tiktok', handle: '<b>x</b>', history: [h(4, 100, 5), h(11, 200, 9)] })], 1, { contentPostOpen: true });
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.match(since(html), /@&lt;b&gt;x&lt;\/b&gt;/);
});
