'use strict';

// tests/r19-d-content-post-markers.test.js — 1.9 Plan D, Content Task 15: the
// post page charts on the kit.
//
//   · Calendar events (shows, press) draw on "Since it was posted" at their
//     age since posting (primeCalendarMarkers / peekCalendarMarkers, the
//     shared P6 feed); a day before the post was published is dropped.
//   · The Since tray carries the What-else window (data-we-from / data-we-to).
//   · The first-48-hours share bar is still drawn (compared, never added).
//   · Every capture is a K12 kit table: one source card per reading, a missing
//     reading is the gap mark, never 0.
//   · The Metric, Range and Upload pills are kit segmented controls.
//
// Plan deviation (kit wins): the plan's test asked for role="radiogroup"; the
// kit segmented (K2) is role="tablist" (as in r19-d-content-head), so the
// controls are found by their aria-label on [role="tablist"].

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom');
const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const load = (rel) => import(pathToFileURL(path.join(SOCIAL, rel)).href);

const DAY = 86400000;
const PUB = '2026-11-01T00:00:00.000Z';
const at = (d) => new Date(Date.parse(PUB) + d * DAY).toISOString();

// Since geometry (post-since.js): viewBox 720 wide, PAD { l: 8, r: 64 }.
const IW = 720 - 8 - 64;

function stubBridge(markers) {
  global.window = global.window || {};
  global.window.api = {
    v2: { events: { chartMarkers: async () => ({ ok: true, available: true, markers }) } },
  };
}

async function stubMarkers(list) {
  const M = await load('components/chart-marker-sources.js');
  M.forgetCalendarMarkers();
  stubBridge(list.map((m, i) => ({ day: m.date, label: m.label, eventId: String(i + 1), type: m.type || 'show' })));
  await M.primeCalendarMarkers('a1', '2026-10-01', '2026-12-31');
}

function since({ views, publishedAt = PUB }) {
  const up = { postId: 7, pk: 'instagram', handle: 'artist', publishedAt, history: [] };
  const captures = views.map((v, i) => ({ capturedAt: at(i + 1), views: v, likes: null, comments: null, shares: null, saves: null }));
  const page = { key: 'g7', accountId: 'a1', status: 'ready', details: new Map([[7, { captures, comments: [] }]]) };
  return { g: { key: 'g7', first: up, uploads: [up] }, page };
}

async function renderSinceFor(opts) {
  const S = await load('screens/content/post-since.js');
  const { g, page } = since(opts);
  return S.renderSince(g, page, { activeArtistId: 'a1' });
}

const markerXs = (svg) => [...svg.matchAll(/<line class="chart-evt-tick" x1="([\d.]+)"/g)].map((m) => Number(m[1]));

// The real post page through the Posts workspace (as content-posts-trend does).
function row(o) {
  return {
    id: o.id, platform: o.pk, basePlatform: o.pk, postType: 'video', handle: o.handle || 'artist',
    caption: 'the same clip everywhere', captionMissing: false, groupId: 'g1',
    publishedAt: PUB, url: `https://example.com/${o.id}`, coverUrl: null,
    views: null, likes: null, comments: null, capturedAt: at(4), history: [],
  };
}

async function renderPostPage(captures) {
  const posts = await load('screens/content/posts.js');
  const F = await load('screens/content/filters.js');
  const ids = Object.keys(captures).map(Number);
  const vm = await contentUniverseFixture({ rows: ids.map((id, i) => row({ id, pk: ['instagram', 'tiktok', 'facebook'][i], handle: `h${id}` })), anchor: '2026-11-05' });
  const fs = { ...F.initContentFilters(), win: 'life' };
  const g = posts.postGroupsFor(fs, vm).groups.find((x) => x.uploads.some((p) => p.postId === ids[0]));
  const details = new Map(Object.entries(captures).map(([id, list]) => [Number(id), { comments: [], totalCommentsCaptured: 0, captures: list }]));
  const ctx = {
    activeArtistId: 'artist-1', mediaCache: {}, contentSel: ids[0], contentPostOpen: true,
    contentPage: { key: g.key, accountId: 'artist-1', status: 'ready', details, jumps: { status: 'ready', cards: [] }, notes: { status: 'ready', list: [] } },
  };
  return { html: posts.renderPostsWorkspace({ fs, vm, ctx }), g, ctx };
}

const caps = (vals) => vals.map((v, i) => ({ capturedAt: at(i + 1), views: v, likes: v == null ? null : v / 10, comments: null, shares: null, saves: null }));

test('a release two days after posting draws one marker at age 2 days', async () => {
  await stubMarkers([{ date: '2026-11-03', kind: 'calendar', label: 'Single out' }]);
  const svg = await renderSinceFor({ publishedAt: '2026-11-01', views: [10, 20, 30, 40] });
  // Readings at days 1..4: the x axis runs to 4 days.
  assert.equal(markerXs(svg).length, 1);
  assert.equal(markerXs(svg)[0], Math.round((8 + (2 / 4) * IW) * 10) / 10);
  assert.match(svg, /data-evt-items="[^"]*Single out"/, 'the hover card names it');
});

test('a marker outside the post life is dropped (xOf null)', async () => {
  await stubMarkers([{ date: '2026-10-28', label: 'Before posting' }, { date: '2026-12-20', label: 'After the last reading' }]);
  const svg = await renderSinceFor({ views: [10, 20, 30, 40] });
  assert.equal(markerXs(svg).length, 0);
  const S = await load('screens/content/post-since.js');
  const xOf = S.sinceDayX({ t: Date.parse(PUB), kind: 'posted' }, 4, (age) => age);
  assert.equal(xOf('2026-10-28'), null);
  assert.equal(xOf('2026-11-03'), 2);
  assert.equal(xOf('2026-11-09'), null, 'past the x axis');
});

test('markers not read yet are nothing drawn, never "no events"', async () => {
  const M = await load('components/chart-marker-sources.js');
  M.forgetCalendarMarkers();
  const svg = await renderSinceFor({ views: [10, 20, 30, 40] });
  assert.equal(markerXs(svg).length, 0);
});

test('the Since tray carries the What-else window', async () => {
  const svg = await renderSinceFor({ views: [10, 20, 30, 40] });
  assert.match(svg, /class="[^"]*ctnt-since__card[^"]*"[^>]*data-we-from="2026-11-01"/);
  assert.match(svg, /data-we-to="2026-11-05"/, 'the last reading’s day');
  assert.match(svg, /data-we-account="a1"/);
});

test('the first-48-hours share bar is still drawn, compared not added', async () => {
  const { html } = await renderPostPage({ 1: caps([100, 200, 300, 400]), 2: caps([50, 60, 70, 80]) });
  assert.match(html, /First 48 h/);
  assert.equal((html.match(/class="ctnt-s48[ "]/g) || []).length, 2, 'one bar per upload');
  assert.doesNotMatch(html, /Total share/);
});

test('Every capture is a K12 table with a source card per reading and gaps as gaps', async () => {
  const list = caps([100, null, 300]);
  const { html, g, ctx } = await renderPostPage({ 1: list });
  const t = html.slice(html.indexOf('id="content-caps-h"'));
  assert.match(t, /class="kit-table"/);
  const body = t.slice(t.indexOf('<tbody>'), t.indexOf('</tbody>'));
  assert.equal((body.match(/<tr /g) || []).length, 3);
  assert.match(body, /class="kit-gap"/, 'the missed reading is the gap mark');
  assert.doesNotMatch(body, />0</, 'never a 0');
  // One card per reading, each opened from its own figure.
  const S = await load('screens/content/post-since.js');
  const entries = S.everyCaptureSourceEntries(g, ctx.contentPage, ctx);
  assert.equal(entries.length, 2, 'the two real readings carry a card; the gap has none');
  for (const en of entries) assert.match(body, new RegExp(`data-pop="src:${en.id}"`));
  assert.ok(entries.every((en) => en.facts && en.facts.capturedAt), 'each card says when it was read');
});

test('the post page pills are kit segmented controls', async () => {
  const { html } = await renderPostPage({ 1: caps([100, 200, 300]), 2: caps([50, 60, 70]) });
  const doc = new KitDocument();
  await mount(doc, html);
  const byLabel = (label) => [...doc.querySelectorAll('[role="tablist"]')].find((el) => el.getAttribute('aria-label') === label);
  for (const name of ['Metric', 'Range', 'Upload']) assert.ok(byLabel(name), name);
  assert.equal(doc.querySelector('.ctnt-seg'), null);
  // The handlers keep reading data-key with data-m / data-r / data-id.
  assert.match(html, /data-action="content-pp-metric"[^>]*data-m="views"/);
  assert.match(html, /data-action="content-pp-range"[^>]*data-r="all"/);
  assert.match(html, /data-action="content-pp-upload"[^>]*data-id="1"/);
});

test('no readings: the kit empty state with the way to Connections', async () => {
  const S = await load('screens/content/post-since.js');
  const up = { postId: 7, pk: 'instagram', handle: 'artist', publishedAt: PUB, history: [] };
  const html = S.renderSince({ key: 'g7', first: up, uploads: [up] }, { status: 'ready', details: new Map([[7, { captures: [] }]]) }, {});
  assert.match(html, /class="kit-empty"/);
  assert.match(html, /No readings for this post yet\./);
  assert.match(html, /data-action="route"[^>]*data-route="connections"/);
  assert.match(html, />Open Connections</);
  const busy = S.renderSince({ key: 'g7', first: up, uploads: [up] }, { status: 'loading', details: new Map() }, {});
  assert.match(busy, /class="kit-skel kit-skel--chart"/);
});
