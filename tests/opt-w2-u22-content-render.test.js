'use strict';

// tests/opt-w2-u22-content-render.test.js — the 1.6 Content screen as
// rendered (DESIGN-1.6 §5.3, §4.6-4.7, §7; optimize-16 wave 2a-1, unit 2.2,
// 2026-09-25), from a real-shaped universe (tests/opt-w2-u22-fixture.cjs).
//
// Pins:
//   · the Posts workspace is the grid | post page on the 1.3 splitter, with a
//     hard scroll edge (pinned header) and a sticky grid head;
//   · the card chip is the LEAD upload's badge ("≈ 217×", Instagram), hidden
//     when there is no baseline; the post page names "best: Facebook 485×";
//   · "How it did on each platform" is one row per upload and never totals;
//     absent cells say why (Instagram photo views "not reported"), estimated
//     and day-only dates print "~";
//   · the Trend draws a multiple only for an upload with ≥ 2 captures, says
//     "nothing was measured between", and names the first reading's day
//     without an invented age;
//   · numbers are passport cells; no glass on content; every interpolation is
//     escaped (hostile caption, handle, group id).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { contentUniverseFixture, voicePerf } = require('./opt-w2-u22-fixture.cjs');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);

async function setup(extraCtx = {}, fsOver = {}) {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const { initContentRail } = await import(R('screens/content/rail.js'));
  const { renderContentView } = await import(R('screens/content/view.js'));
  await import(R('screens/content/table.js'));
  await import(R('screens/content/calendar.js'));
  const vm = extraCtx.contentUniverse || await contentUniverseFixture();
  const fs = { ...F.initContentFilters(), ...fsOver };
  const { groups } = posts.postGroupsFor(fs, vm);
  const voice = groups.find((g) => g.uploads.some((p) => p.postId === 1651));
  const ctx = {
    activeArtistId: 'artist-1', artistName: 'Elias Thorne', mediaCache: {},
    contentFilters: fs, contentRail: initContentRail(), contentUniverse: vm,
    contentPerf: { accountId: 'artist-1', status: 'ready', map: voice ? voicePerf(voice.key) : new Map() },
    contentSel: 1651,
    ...extraCtx,
  };
  return { html: renderContentView(null, ctx), ctx, vm, voice, posts, F };
}

const cardOf = (html, postId) => {
  const i = html.indexOf(`data-i="${postId}"`);
  assert.ok(i > 0, `card for ${postId}`);
  const start = html.lastIndexOf('<li class="ctnt-card', i);
  return html.slice(start, html.indexOf('</li>', i) + 5);
};

// 2026-09-27 owner: one grid→post model — the Posts split is retired. GRID is
// the whole page, full width, with no detail pane and no auto-selected post.
test('grid: the whole page, full width, hard scroll edge, the uploads count on the window line, no auto-selection', async () => {
  const { html } = await setup();
  assert.match(html, /class="page ctnt-chassis" data-panes="1" data-view="posts" data-scroll-edge="hard"/);
  assert.match(html, /class="ctnt-ws ctnt-ws--grid"/);
  assert.doesNotMatch(html, /class="psplit/);
  assert.doesNotMatch(html, /data-pane-split="content-posts"|aria-label="Resize post list"/);
  assert.doesNotMatch(html, /is-sel/, 'no card is auto-selected in the grid');
  // 1.9 Plan D Content Task 4 (S5): the uploads count is said once, on the
  // window line under the filter field; the grid head no longer prints it.
  assert.doesNotMatch(html, /ctnt-grid__n/);
  assert.doesNotMatch(html, /ctnt-grid__range/);
});

test('post page: picking a card opens the post page, which replaces the grid entirely, with the list rail always shown', async () => {
  const { html } = await setup({ contentPostOpen: true });
  assert.match(html, /class="ctnt-pm"/);
  assert.doesNotMatch(html, /class="ctnt-ws ctnt-ws--grid"|id="content-grid"/);
  assert.match(html, /class="ctnt-pm__rail"/);
  assert.doesNotMatch(html, /is-rail-hidden/);
  // 1.9 Plan D Content Task 13a: the toggle is a quiet kit button (K1) that
  // keeps aria-pressed (true while the list is shown).
  assert.match(html, /<button type="button" class="kit-btn kit-btn--quiet kit-btn--sm" data-action="content-pm-rail-toggle" aria-pressed="true"><span class="kit-btn__label">Hide list<\/span><\/button>/);
  const { html: hidden } = await setup({ contentPostOpen: true, contentPostRailHidden: true });
  assert.match(hidden, /class="ctnt-pm is-rail-hidden"/);
  assert.match(hidden, /<button type="button" class="kit-btn kit-btn--quiet kit-btn--sm" data-action="content-pm-rail-toggle" aria-pressed="false"><span class="kit-btn__label">Show list<\/span><\/button>/);
});

test('card: the LEAD upload\'s chip (Instagram ≈ 217×, ages differ, muted) — never the best upload\'s 485×', async () => {
  const { html } = await setup();
  const card = cardOf(html, 1631);
  // 1.9 Task 7 (M5): the card's one stat is the badge text exactly, "≈" kept,
  // muted, and named by the badge's words, never the bare number.
  assert.match(card, /<div class="kit-stat kit-stat--md ctnt-stat--muted" role="group" aria-label="≈ 217× usual \(ages differ\)">/);
  assert.match(card, /data-roll="≈ 217×"/);
  assert.match(card, /data-num="content:post:\d+:usual"/, 'the ratio answers a right-click');
  assert.doesNotMatch(card, /485/);
  // 2026-09-27 owner: one grid→post model — the grid never auto-selects a card.
  assert.doesNotMatch(card, /is-sel/);
});

test('card: no baseline → no "vs usual" figure at all (never a guess); the lead\'s own figure stands', async () => {
  const { html } = await setup();
  const tt = cardOf(html, 1644);
  assert.doesNotMatch(tt, /Vs usual|ctnt-stat--muted|data-num="content:post:\d+:usual"/);
  assert.match(tt, /<span class="kit-stat__label">(?:Views|Likes)<\/span>/);
});

test('card: Cards show → Views prints the lead figure compact in the chip', async () => {
  const { html } = await setup({}, { show: 'views' });
  const card = cardOf(html, 1631);
  assert.match(card, /<span class="kit-stat__label">Views<\/span>/);
  assert.match(card, /data-roll="4\.22M"/);
  assert.match(card, /data-num-value="4221780" data-num-label="Views, Instagram"/, 'the lead upload\'s own figure, never a sum');
});

test('post page: header, "best: Facebook 485×", one row per upload, never a total', async () => {
  const { html } = await setup({ contentPostOpen: true });
  assert.match(html, /3 uploads on 3 platforms/);
  assert.match(html, /Grouped automatically/);
  assert.match(html, /id="content-pp-title"[^>]*>singing with raphael dubré on the stage❤️<\/h2>/);
  assert.match(html, /best: Facebook 485×/);
  // 2026-09-27 owner restyle: "By platform" is a card of rows (kit.css's
  // bp-row idiom), one <li> per upload, never a <table>.
  const rowsHtml = html.slice(html.indexOf('<ul class="ctnt-plat__rows card">'), html.indexOf('</ul>', html.indexOf('ctnt-plat__rows')));
  assert.equal((rowsHtml.match(/<li class="ctnt-plat__row/g) || []).length, 3, 'one row per upload, no head row');
  assert.match(rowsHtml, /<span class="ctnt-plat__h" title="Facebook @eliasthornemusic">@eliasthornemusic<\/span>/);
  // Never totalled: 4,221,780 + 627,007 + 492,630 = 5,341,417 must not appear.
  assert.doesNotMatch(html, /5,341,417|5\.34M/);
  assert.match(html, /never added together/);
  assert.match(html, /as of the Sep 21 capture/);
});

// 2026-09-27 owner restyle: the vs-usual figure is a multiplierBar
// (components/figure-kit.js), not a <details> badge; its basis sentence
// ("Median of 8 Facebook videos…") is the meta's title (still in the html,
// reachable on hover/focus), not a click-to-open pop.
test('post page: vs usual per upload as a multiplierBar with its basis; no baseline says why', async () => {
  const { html } = await setup({ contentPostOpen: true });
  assert.match(html, /<span class="fk-mult-n" aria-hidden="true">485×<\/span>/);
  assert.match(html, /<span class="ctnt-plat__vsmeta" title="Median of 8 Facebook videos published Jun 16[^"]*">vs 8 videos, same age<\/span>/);
  assert.match(html, /<span class="fk-mult-n" aria-hidden="true">218×<\/span>/);
  assert.match(html, /vs 9 reels, ages differ/);
  assert.match(html, /No baseline<\/span><span class="ctnt-vu__why"[^>]*>no earlier YouTube Shorts on this account/);
  assert.match(html, /Median of 8 Facebook videos published Jun 16/);
});

test('post page: Facebook day-only date prints "~Sep 14 (day only)" as a date chip; absent likes say "not reported", never 0', async () => {
  const { html } = await setup({ contentPostOpen: true });
  assert.match(html, /<span class="ctnt-plat__date fk-chip" title="Published">~Sep 14 \(day only\)<\/span>/);
  const rowsHtml = html.slice(html.indexOf('<ul class="ctnt-plat__rows card">'), html.indexOf('</ul>', html.indexOf('ctnt-plat__rows')));
  const f0 = rowsHtml.indexOf('Facebook @eliasthornemusic');
  const fbRow = rowsHtml.slice(f0, rowsHtml.indexOf('</li>', f0));
  assert.match(fbRow, /aria-label="No value: the platform didn&#39;t report it"|aria-label="No value: the platform didn't report it"/);
  assert.doesNotMatch(fbRow, />0</);
  assert.match(html, /not on Instagram/, 'Instagram reports no shares: "not on Instagram"');
});

test('post page: an estimated Facebook date prints "~Sep 16 · estimated", never a quoted relative label', async () => {
  const { html } = await setup({ contentPostOpen: true, contentSel: 1648 });
  assert.match(html, /~Sep 16 · estimated/);
  assert.doesNotMatch(html, /estimated from/);
});

test('post page: an Instagram photo\'s views are "not reported" (not a metric for photos), never 0', async () => {
  const { html } = await setup({ contentPostOpen: true, contentSel: 1650 });
  const t0 = html.indexOf('ctnt-plat__rows');
  const row = html.slice(t0, html.indexOf('</ul>', t0));
  assert.match(row, /Instagram doesn&#39;t report this for photos|Instagram doesn't report this for photos/);
});

test('since it was posted (1.6 post page): one row per upload with captures, each capture a Lens stop, one reading says the line starts at the next capture', async () => {
  const { html } = await setup({ contentPostOpen: true });
  // 1.9 D Content Task 16 (M4): By platform comes first, then Since, then Around.
  const since = html.slice(html.indexOf('id="content-since-h"'), html.indexOf('id="content-around-h"'));
  assert.ok(since.length > 0, 'the section renders after By platform, before Around the same time');
  assert.ok(html.indexOf('id="content-ptab-h"') < html.indexOf('id="content-since-h"'));
  assert.match(since, /each upload on its own scale/);
  assert.match(since, /never added together/);
  assert.match(since, /class="chart-hit"[^>]*data-inspect/);
  assert.match(since, /data-roving-group/);
  assert.match(since, /The line starts at the next capture\./);
  assert.doesNotMatch(since, /hours old|hr old/);
});

test('top comments: coverage comes first and loading is a skeleton, not a number', async () => {
  const { html, voice } = await setup({ contentPostOpen: true, contentPage: null });
  const cm = html.slice(html.indexOf('id="content-cm-h"'), html.indexOf('id="content-notes-h"'));
  assert.match(cm, /aria-busy="true"/);
  const details = new Map([[1651, { comments: [{ author: 'eliasthornemusic', text: 'thank you', likedCount: 2322 }, { author: 'fan', text: 'wow', likedCount: 16702 }], totalCommentsCaptured: 203 }], [1631, { comments: [], totalCommentsCaptured: 21 }], [1646, { comments: [], totalCommentsCaptured: 0 }]]);
  const page = { key: voice.key, accountId: 'artist-1', status: 'ready', details, jumps: { status: 'ready', cards: [] }, notes: { status: 'ready', list: [] } };
  // 2026-09-27 owner restyle: the coverage line is chips per platform; each
  // comment is its own compact card. 1.9 D Content Task 16: with no comment
  // read outcome on record (no commentRead) a chip says only how many were
  // read, never "of" the platform's count from another read.
  const { html: ready } = await setup({ contentPostOpen: true, contentPage: page });
  // Content live-look fix (item 4): each chip names its upload ("Platform: …"),
  // and an upload with no read on record and nothing stored says "not read
  // here", never "0 comments read".
  assert.match(ready, /<span class="fk-chip ctnt-cm__read" data-comment-read[^>]*><svg[^>]*>.*?<\/svg><span>[^<:]+: 21 comments read<\/span><\/span>/);
  assert.match(ready, /<span>[^<:]+: 203 comments read<\/span>/);
  assert.doesNotMatch(ready, /[> ]0 comments read</);
  assert.match(ready, /<span>[^<:]+: not read here<\/span>/);
  assert.doesNotMatch(ready, / of (191|662|82) /);
  const i = ready.indexOf('>wow<');
  const j = ready.indexOf('>thank you<');
  assert.ok(i > 0 && j > i, 'most-liked first');
  assert.match(ready, /class="ctnt-cm__card card"/, 'each comment is its own compact card');
  assert.match(ready, /<span class="ctnt-cm__au">eliasthornemusic<\/span><span class="ctnt-cm__artist">\(artist\)<\/span>/);
  assert.match(ready, /No notes on this post yet/);
  assert.match(ready, /data-action="journal-open-for" data-journal-scope="post" data-journal-ref="1651"/);
  assert.match(ready, /On this Mac · not shared with your team/);
});

test('around the same time: the brief\'s jump card when this post falls in its interval; none otherwise', async () => {
  const { voice } = await setup();
  const card = {
    id: 'audience:instagram', jump: true, headline: 'Instagram followers rose +8,851',
    jumpWords: { headline: 'Unusual jump: +8,851 in the week to Sep 21 (a usual week is about +18)', shareText: '96% of the change over the last 90 days came between these two readings.' },
    timing: { lead: 'Posted between the Sep 14 and Sep 21 readings (timing only, ±7 days): the Sep 15 reel.', baseRateText: 'In the 12 weeks before, 8 of 12 weekly intervals had posts.', interval: { from: '2026-09-14', to: '2026-09-21' }, posts: [{ id: 1651 }] },
    passport: { metric: { kind: 'followers', noun: 'followers' }, whose: { platform: 'instagram', handle: 'eliasthornemusic' }, value: { n: 36802 }, period: { kind: 'point' }, asOf: { basis: 'moment', dataDate: '2026-09-21' }, exact: { mark: null }, compare: null },
  };
  const page = { key: voice.key, accountId: 'artist-1', status: 'ready', details: new Map(), jumps: { status: 'ready', cards: [card] }, notes: { status: 'ready', list: [] } };
  const { html } = await setup({ contentPostOpen: true, contentPage: page });
  assert.match(html, /Around the same time/);
  assert.match(html, /Unusual jump: \+8,851 in the week to Sep 21/);
  assert.doesNotMatch(html, /\[object Object\]/);
  const { html: tt } = await setup({ contentPostOpen: true, contentSel: 1644, contentPage: { ...page, key: 'nope' } });
  assert.doesNotMatch(tt, /Around the same time/);
});

// 2026-09-27 owner: one grid→post model — the grid and the post page are two
// separate renders now, never one html string.
test('no glass on content: cards, the post page and its table carry no .lg; only chrome (the view switch, menus) does', async () => {
  const { html: gridHtml } = await setup();
  const { html: pageHtml } = await setup({ contentPostOpen: true });
  const grid = gridHtml.slice(gridHtml.indexOf('class="ctnt-grid"'));
  const page = pageHtml.slice(pageHtml.indexOf('<article class="ctnt-pp"'));
  for (const part of [grid, page]) {
    // Task 13: `lg` as a whole class token (the kit cover's kit-cover--lg is a size, not glass).
    assert.doesNotMatch(part.replace(/<div class="ctnt-menu[^"]*lg lg--overlay[\s\S]*?<\/div><\/div>/g, ''), /class="(?:[^"]*\s)?lg(?=[\s"])(?! lg--overlay)/);
    assert.doesNotMatch(part, /backdrop-filter/);
  }
});

test('escaping: a hostile caption, handle and group id never reach the markup raw', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const vm = await contentUniverseFixture({
    rows: [{
      id: 7, platform: 'instagram', basePlatform: 'instagram', postType: 'video', handle: evil,
      caption: `${evil} don't stop #fyp`, captionMissing: false, groupId: `g"><script>1</script>`,
      publishedAt: '2026-09-18T10:00:00.000Z', url: 'javascript:alert(1)', coverUrl: null, views: 10, likes: 1, comments: 0,
      capturedAt: '2026-09-21T10:00:00.000Z', history: [],
    }],
  });
  const { html } = await setup({ contentPostOpen: true, contentUniverse: vm, contentSel: 7, contentPerf: null });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>1<\/script>/);
  assert.doesNotMatch(html, /data-url="javascript:/, 'a non-http link is never offered');
  assert.doesNotMatch(html, /&#39;#39|#39<\/span>/, 'an apostrophe is not turned into a tag');
  assert.match(html, /<span class="ctnt-tag">#fyp<\/span>/);
});

test('empty and error: "No posts from these accounts between …" with a 90-day door; a failed read has a Retry', async () => {
  const vm = await contentUniverseFixture({ rows: [{ id: 9, platform: 'tiktok', basePlatform: 'tiktok', postType: 'short', caption: 'old one', publishedAt: '2026-05-01T10:00:00.000Z', views: 5, history: [] }] });
  const { html } = await setup({ contentUniverse: vm, contentPerf: null, contentSel: null });
  // 1.9 Task 7 (note 43): one line, one action; dates live in the scope bar.
  assert.match(html, /<p class="kit-empty__line">No posts in this window\.<\/p>/);
  assert.match(html, /data-action="scope-set"[^>]*data-preset="90d"[^>]*>(?:<[^>]+>)*Show 90 days</);
  const { html: bad } = await setup({ contentUniverse: { ok: false, error: 'boom', accountId: 'artist-1', posts: [] }, contentPerf: null });
  assert.match(bad, /Couldn’t read the saved posts\./);
  assert.match(bad, /data-action="content-retry"/);
});

test('Table view: one row per upload, the format kernel\'s dates, number hosts on the kit table, typed absences, a hard edge', async () => {
  const { html } = await setup({}, { view: 'table' });
  assert.match(html, /data-view="table" data-scroll-edge="hard"/);
  assert.match(html, /<h2 class="tt">Uploads<\/h2>/);
  assert.match(html, /<span class="dt">~Sep 14<\/span>/);
  assert.doesNotMatch(html, /\d{1,2} Sep 26/, 'the retired "14 Sep 26" register is gone');
  // 1.9 Task 12: the table is the kit's K12; each figure sits in its number
  // host (the artist named) and a gap is the kit mark named by its reason.
  assert.match(html, /<div class="kit-table" id="content-ptable"/);
  assert.match(html, /<span class="ctnt-tnum" data-num="content:post:\d+:views" data-num-value="\d+"[^>]* data-num-account="artist-1"/);
  assert.match(html, /class="kit-gap" role="img" aria-label="No reading: [^"]+"/);
  assert.match(html, /Instagram doesn&#39;t report this for photos|Instagram doesn't report this for photos/);
  assert.match(html, /days are Central time/);
});

test('Calendar view keeps the soft edge (no pinned header)', async () => {
  const { html } = await setup({}, { view: 'calendar' });
  assert.match(html, /data-view="calendar">/);
  assert.doesNotMatch(html, /data-view="calendar" data-scroll-edge/);
});
