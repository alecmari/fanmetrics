'use strict';

// tests/opt-w2-u22-fixround.test.js — the unit 2.2 Content fix round
// (DESIGN-1.6 §5.3, §1.6, §10; optimize-16 wave 2a-1, 2026-09-25).
//
// Each test pins one verifier finding:
//   1. coverage saved counts are per EXACT account (dashboard postCount), never
//      the post-history platform filter (which also matches base_platform:
//      Elias's "Facebook 382" was 207 + facebook_2's 175);
//   2. a value the newest capture did not re-read prints its last value, muted
//      and dated ("14 · Sep 14, not re-read"), never "not reported";
//   3. a 2-capture trend is two readings, not a line;
//   4. the .ptab row head stays a table cell (no display:flex on a <th>/<td>);
//   5. the coverage disclosure's "N of M posts" + bar and the removed line
//      (fed by the read-model fields when present);
//   6. Pin to Today (feature-detected), Group with…, release pace and the
//      link suggestion, server-side auto-groups, the precision exception;
//   7. the card meta line keeps one rhythm;
//   8. the toolbar is one row, the Scope button carries its count.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROWS, contentUniverseFixture, voicePerf } = require('./opt-w2-u22-fixture.cjs');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);
const A = () => import(R('adapters/content-adapter.js'));
const css = (f) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', f), 'utf8');

async function withWindow(win, fn) {
  const prev = global.window;
  global.window = win;
  try { return await fn(); } finally { if (prev === undefined) delete global.window; else global.window = prev; }
}

// FB 1631 as the clone holds it: likes 14 on the Sep 14 capture, null on Sep 21.
const ROWS_STALE = ROWS.map((r) => (r.id !== 1631 ? r : {
  ...r,
  likes: null,
  history: [
    { day: '2026-09-14', capturedAt: '2026-09-14T19:03:04.515Z', views: 172, likes: 14, comments: null },
    { day: '2026-09-21', capturedAt: '2026-09-21T18:06:07.944Z', views: 492630, likes: null, comments: 191 },
  ],
}));

async function page(extraCtx = {}, rows = ROWS_STALE) {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const { initContentRail } = await import(R('screens/content/rail.js'));
  const { renderContentView } = await import(R('screens/content/view.js'));
  const vm = await contentUniverseFixture({ rows });
  const fsx = F.initContentFilters();
  const { groups } = posts.postGroupsFor(fsx, vm);
  const voice = groups.find((g) => g.uploads.some((p) => p.postId === 1651));
  // 2026-09-27 owner: one grid→post model — this fixture pins post-page
  // behavior, so it opens the post page by default (callers that want the
  // grid instead pass contentPostOpen: false explicitly).
  const ctx = {
    activeArtistId: 'artist-1', artistName: 'Elias Thorne', mediaCache: {},
    contentFilters: fsx, contentRail: initContentRail(), contentUniverse: vm,
    contentPerf: { accountId: 'artist-1', status: 'ready', map: voicePerf(voice.key) },
    contentSel: 1651, contentPostOpen: true,
    ...extraCtx,
  };
  return { html: renderContentView(null, ctx), ctx, vm, voice, groups };
}

// ── 1. coverage counts ──────────────────────────────────────────────────────

test('coverage: saved counts come from the exact account (dashboard postCount), never the base-platform filter', async () => {
  const { loadCoverage } = await A();
  let historyCalls = 0;
  const vm = { ok: true, accountId: 'max', accounts: ['facebook', 'facebook_2', 'instagram', 'instagram_2', 'tiktok_2', 'twitch'] };
  const r = await withWindow({
    api: { v2: {
      dashboard: { load: async () => ({ platformCards: [
        { platform: 'facebook', postCount: 207 }, { platform: 'facebook_2', postCount: 175 },
        { platform: 'instagram', postCount: 191 }, { platform: 'instagram_2', postCount: 135 },
        { platform: 'tiktok_2', postCount: 71 }, { platform: 'twitch', postCount: 24 },
        { platform: 'spotify', postCount: 10 },
      ] }) },
      postHistory: { load: async () => { historyCalls += 1; return { total: 382 }; } },
    } },
  }, () => loadCoverage(vm));
  assert.equal(historyCalls, 0, 'one dashboard read, no per-platform post-history reads');
  assert.deepEqual(r.saved, { facebook: 207, facebook_2: 175, instagram: 191, instagram_2: 135, tiktok_2: 71, twitch: 24 });
  assert.equal(Object.values(r.saved).reduce((a, b) => a + b, 0), 803, 'not a platform outside the view (spotify)');
  assert.equal(r.removed, null, 'no removed line until the read model reports it');
});

test('coverage fallback: post-history totals with the base-platform overlap taken back out (382 − 175 = 207)', async () => {
  const { savedFromTotals } = await A();
  assert.deepEqual(
    savedFromTotals(['facebook', 'facebook_2', 'instagram', 'instagram_2', 'twitch'], { facebook: 382, facebook_2: 175, instagram: 326, instagram_2: 135, twitch: 24 }),
    { facebook: 207, facebook_2: 175, instagram: 191, instagram_2: 135, twitch: 24 },
  );
  // A sibling whose total is unknown: the primary cannot be separated, so it stays unknown (never a guess).
  assert.deepEqual(savedFromTotals(['youtube', 'youtube_2'], { youtube: 124 }), {});
});

test('coverage: "71 of 819 posts" with an 80px bar and the removed line, when the read model carries the fields', async () => {
  const { loadCoverage, coverageRows, removedLine } = await A();
  const vm = { ok: true, accountId: 'max', accounts: ['facebook', 'instagram', 'tiktok_2'], handles: { facebook: 'eliasthornemusic', instagram: 'eliasthornemusic', tiktok_2: 'mrsynthman' } };
  const cov = await withWindow({ api: { v2: { dashboard: { load: async () => ({ platformCards: [
    { platform: 'facebook', postCount: 207, profilePostCount: 20, profilePostCountDay: '2026-09-21', removedPostCount: 67, removedPostDay: '2026-06-02' },
    { platform: 'instagram', postCount: 191, profilePostCount: 151, profilePostCountDay: '2026-09-21', removedPostCount: 6, removedPostDay: '2026-06-02' },
    { platform: 'tiktok_2', postCount: 71, profilePostCount: 819, profilePostCountDay: '2026-09-21', removedPostCount: 0, removedPostDay: null },
  ] }) } } } }, () => loadCoverage(vm));
  const by = Object.fromEntries(coverageRows(vm, cov).map((x) => [x.pk, x]));
  assert.equal(by.tiktok_2.denominator, 819);
  assert.equal(by.facebook.denominator, null, 'Facebook\'s 20 is never a denominator');
  assert.equal(by.instagram.note, '191 saved · profile shows 151');
  const rm = removedLine(vm, cov);
  assert.equal(rm.total, 73);
  assert.deepEqual(rm.days, ['2026-06-02']);

  // The fixture universe's accounts are tiktok, youtube, instagram, facebook:
  // tiktok_2 is not in it, so only Facebook and Instagram count.
  const { html } = await page({ contentPostOpen: false, contentCovOpen: true, contentCoverage: { accountId: 'artist-1', ...cov } });
  assert.match(html, />Saved 398 posts across 2 accounts</);
  // VISUAL-FIRST-17: the sentence now rides in the removed line's ⓘ (data-pop + aria-label).
  assert.match(html, /class="ctnt-cov__rm">[\s\S]*?data-pop="fk:73 saved posts were marked removed on Jun 2 and are not counted above: Facebook @eliasthornemusic 67 · Instagram @eliasthornemusic 6\."/);
  assert.match(html, /aria-label="Removed posts: 73 saved posts were marked removed on Jun 2 and are not counted above: Facebook @eliasthornemusic 67 · Instagram @eliasthornemusic 6\."/);
});

test('coverage render: the bar is 80px with a track, and the count sits beside it (one row per account)', async () => {
  const { html } = await page({
    contentPostOpen: false,
    contentCovOpen: true,
    contentCoverage: { accountId: 'artist-1', ok: true, saved: { tiktok: 257, instagram: 191 }, reported: { tiktok: { n: 274, day: '2026-09-21' }, instagram: { n: 151, day: '2026-09-21' } }, removed: null },
  });
  // 2026-09-25 optimize-16 w2a1i: the bar carries a unitless fraction (the
  // CSS scales it; no hand-built percent string for the sweep ratchet) and
  // its name says the two counts, not a percentage.
  assert.match(html, /<span class="ctnt-cov__bar" role="img" aria-label="257 of 274 posts saved"><span style="--w:0\.94"><\/span><\/span><span class="ctnt-cov__of n">257 of 274 posts<\/span>/);
  assert.match(html, /191 saved · profile shows 151/);
  assert.match(html, /on the day it was read \(Sep 21\)/, 'one reading day, said once');
  const c = css('22-content-posts.css');
  assert.match(c, /\.ctnt-cov__bar \{[^}]*width: 80px;/);
  assert.match(c, /\.ctnt-cov__bar > span \{[^}]*width: calc\(var\(--w, 0\) \* 100%\)/);
});

// ── 2. not re-read ──────────────────────────────────────────────────────────

test('carriedFigure: the last value read when the newest capture holds none; null when the newest read it', async () => {
  const { carriedFigure } = await A();
  const p = { likes: null, capDay: '2026-09-21', history: [{ day: '2026-09-14', likes: 14, capturedAt: 'x' }, { day: '2026-09-21', likes: null }] };
  assert.deepEqual(carriedFigure(p, 'likes'), { n: 14, day: '2026-09-14', capturedAt: 'x' });
  assert.equal(carriedFigure({ ...p, likes: 20 }, 'likes'), null);
  assert.equal(carriedFigure({ ...p, history: [{ day: '2026-09-21', likes: null }] }, 'likes'), null);
  assert.equal(carriedFigure(p, 'shares'), null, 'shares have no history: absent, never carried');
});

// 2026-09-27 owner restyle: the value is a stat pill (a card row, not a
// table cell), but the same muted+dated markup underneath.
test('.ptab: Facebook likes print "14 · Sep 14, not re-read", muted, never "not reported"', async () => {
  const { html } = await page();
  const rowsHtml = html.slice(html.indexOf('ctnt-plat__rows'), html.indexOf('</ul>', html.indexOf('ctnt-plat__rows')));
  const f0 = rowsHtml.indexOf('Facebook @eliasthornemusic');
  const fb = rowsHtml.slice(f0, rowsHtml.indexOf('</li>', f0));
  assert.match(fb, /<span class="ctnt-ptab__v is-muted"><button[^>]*class="pp-num pp-num--row n"[^>]*><span class="pp-num__v">14<\/span><\/button><\/span><span class="ctnt-ptab__stale">Sep 14, not re‑read<\/span>/);
  assert.doesNotMatch(fb, /not reported/);
  // The generic "not re-read" explanation now lives behind the section's ⓘ.
  assert.match(html, /A figure the newest capture did not re-read keeps its last value, muted and dated\./);
});

// ── 3. two captures ─────────────────────────────────────────────────────────

test('since it was posted: two captures are two real dots and one segment (no invented readings between)', async () => {
  const { html } = await page();
  // 1.9 D Content Task 16 (M4): Since now sits between By platform and Around.
  const since = html.slice(html.indexOf('id="content-since-h"'), html.indexOf('id="content-around-h"'));
  const row = since.slice(since.indexOf('class="ctnt-since__row"'), since.indexOf('</li>', since.indexOf('class="ctnt-since__row"')));
  assert.equal((row.match(/class="chart-hit"/g) || []).length, 2, 'one Lens stop per capture');
  // 1.9 D Content Task 15: a stretch of readings is one stroked run (since-line).
  assert.equal((row.match(/class="ctnt-since__line since-line"/g) || []).length, 1, 'one run joining the two captures');
  assert.doesNotMatch(row, /ctnt-since__miss/, 'no capture missed between them');
  assert.match(row, /since first reading/);
});

// ── 4. table cells stay table cells ─────────────────────────────────────────

// 2026-09-27 owner restyle: "By platform" is a card of rows, not a table,
// so the table-cell discipline this test pinned no longer applies to it —
// restated for the card-row layout: the coverage table (still a real
// <table>) keeps its own no-flex-th discipline, and the narrow-pane rule
// folds the card row to one column instead of hiding table cells.
test('CSS: no display:flex on a table row head anywhere in Content; the narrow pane folds the platform card to one column', () => {
  const page = css('22-content-page.css');
  const posts = css('22-content-posts.css');
  assert.doesNotMatch(posts, /\.ctnt-cov__table tbody th \{[^}]*display\s*:\s*flex/);
  const narrow = page.slice(page.indexOf('@container ctntpage (max-width: 820px)'));
  assert.match(narrow, /\.ctnt-plat__row \{ grid-template-columns: minmax\(0, 1fr\);/);
});

// ── 6. the doors and the release lines ──────────────────────────────────────

test('Pin to Today: absent until the pins module is detected; then a toggle that says its state', async () => {
  const doors = await import(R('screens/content/doors.js'));
  doors._setPinDoorForTest(null);
  let { html } = await page();
  assert.doesNotMatch(html, /content-pin-today/, 'no dead button');
  const pins = [];
  doors._setPinDoorForTest({ addPin: () => null, removePin: () => true, pinsForArtist: () => pins });
  ({ html } = await page());
  assert.match(html, /data-action="content-pin-today" data-key="1631" aria-pressed="false">Pin to Today<\/button>/);
  pins.push({ id: 'p', kind: 'post', ref: '1631', accountId: 'artist-1' });
  ({ html } = await page());
  assert.match(html, /aria-pressed="true">Pinned to Today<\/button>/);
  doors._setPinDoorForTest(null);
});

test('Group with…: in the ••• menu with the stage-2 channel; candidates are other accounts within 7 days', async () => {
  const pp = await import(R('screens/content/post-page.js'));
  const win = { api: { v2: { postGroups: { create() {}, split() {}, undo() {} } } } };
  await withWindow(win, async () => {
    const { html, voice, groups } = await page({ contentFilters: undefined });
    assert.ok(html);
    const cands = pp.groupWithCandidates(voice, groups);
    assert.ok(cands.every((o) => !o.uploads.some((p) => voice.uploads.some((q) => q.pk === p.pk))), 'never an account already in the post');
    const withMenu = await page({ contentGroupWith: '1631' });
    assert.match(withMenu.html, /id="content-gw-h">Group with…<\/h3>/);
    assert.match(withMenu.html, /data-action="content-groupwith-close"/);
  });
  const { html } = await page({ contentGroupWith: '1631' });
  assert.doesNotMatch(html, /content-gw-h/, 'no stage-2 channel: no picker');
});

test('release: the artist\'s own comment names the release → a suggestion with the brief\'s pace line; one-word titles need quotes', async () => {
  const { namesRelease, releaseMentions, releasePaceFor } = await A();
  assert.equal(namesRelease('I released my blind audition song, “Paper Lanterns” by Elias', 'Paper Lanterns'), true);
  assert.equal(namesRelease('going home tonight', 'Home'), false);
  assert.equal(namesRelease('new single "Home" out now', 'Home'), true);
  assert.equal(namesRelease('this is so cool', 'Coo'), false);
  const vm = await contentUniverseFixture({ rows: ROWS_STALE });
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const voice = posts.postGroupsFor(F.initContentFilters(), vm).groups.find((g) => g.uploads.some((p) => p.postId === 1651));
  const details = new Map([[1651, { comments: [
    { author: 'eliasthornemusic', text: 'I released a full version of my blind audition song, “Paper Lanterns” by Elias Thorne III' },
    { author: 'someone', text: 'Paper Lanterns is great' },
  ] }]]);
  const m = releaseMentions(voice, { releases: [{ id: 'r1', title: 'Paper Lanterns' }, { id: 'r2', title: 'Other Song' }], details });
  assert.deepEqual(m.map((x) => [x.releaseId, x.where.kind, x.where.pk]), [['r1', 'comment', 'instagram']]);
  const card = { kind: 'release', headline: '"Paper Lanterns" had 1,238 Spotify plays in the 7 days to Sep 20 (Spotify\'s own figure).', usualLine: 'A usual week is about +718', readings: { base: { date: '2026-09-12' }, new: { date: '2026-09-20' }, text: 'Sep 12 → Sep 20 · 8 days' }, evidence: { ref: { releaseId: 'r1' } }, kicker: { platformName: 'Spotify' } };
  assert.equal(releasePaceFor(card, voice), card);
  assert.equal(releasePaceFor({ ...card, readings: { ...card.readings, base: { date: '2026-08-01' }, new: { date: '2026-08-08' } } }, voice), null, 'outside the readings: not "around the same time"');

  const win = { api: { v2: { attribution: { link() {}, undo() {} } } } };
  await withWindow(win, async () => {
    const { html } = await page({ contentPage: { key: voice.key, accountId: 'artist-1', status: 'ready', details, notes: { status: 'ready', list: [] }, jumps: { status: 'ready', cards: [], releases: [card] }, releases: { status: 'ready', linked: [], mentions: m } } });
    const around = html.slice(html.indexOf('id="content-around-h"'), html.indexOf('id="content-cm-h"'));
    assert.match(around, /Promotes a release\?<\/strong> The artist’s own comment on Instagram names “Paper Lanterns”/);
    assert.match(around, /had 1,238 Spotify plays in the 7 days to Sep 20/);
    assert.match(around, /data-action="content-rel-link"[^>]*>Link to Paper Lanterns<\/button>/);
    assert.match(around, /data-action="content-rel-no"[^>]*>Not related<\/button>/);
    assert.match(around, /timing only, never a cause/);
  });
});

test('grouping: when the read model stamps autoGroupKey, the server\'s groups are the groups (no renderer rule)', async () => {
  const { buildPostGroups } = await A();
  const up = (postId, pk, caption, d, autoGroupKey) => ({ postId, pk, bp: pk, caption, d, prec: 'exact', publishedAt: `${d}T12:00:00Z`, autoGroupKey, typeLabel: 'Reel', capDay: d });
  // Same caption, same day, different platforms — but the server says apart.
  const g = buildPostGroups([up(1, 'instagram', 'singing with raphael dubre on the stage', '2026-09-15', 's:1'), up(2, 'tiktok', 'singing with raphael dubre on the stage', '2026-09-15', 's:2')]);
  assert.equal(g.length, 2);
  const g2 = buildPostGroups([up(1, 'instagram', 'one caption entirely', '2026-09-15', 's:9'), up(2, 'youtube', 'another caption words', '2026-09-16', 's:9')]);
  assert.equal(g2.length, 1);
  assert.equal(g2[0].basis, 'auto');
  // Without the field, the renderer twin still groups (feature-detected).
  const g3 = buildPostGroups([up(1, 'instagram', 'singing with raphael dubre on the stage', '2026-09-15', undefined), up(2, 'tiktok', 'singing with raphael dubre on the stage', '2026-09-15', undefined)]);
  assert.equal(g3.length, 1);
});

// 2026-09-27 owner restyle: the precision exception moved behind the
// section's one ⓘ (components/figure-kit.js infoTip), alongside the "vs
// usual" explanation, instead of its own loose paragraph.
test('precision: the section\'s ⓘ states the exception when a printed figure\'s precision was not recorded', async () => {
  const { html } = await page();
  assert.match(html, /data-pop="fk:[^"]*Precision not recorded[^"]*: a figure may be the platform’s rounded display\.[^"]*"/);
});

// ── 7. card rhythm and 8. the toolbar ───────────────────────────────────────

test('card meta: one grid line — the figure left (it may shrink), the date right; a narrow card stacks every date', () => {
  const c = css('22-content-posts.css');
  assert.match(c, /\.ctnt-card__meta \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\) auto;/);
  // 1.9 Task 7: the figure is a kit stat in .ctnt-fig, which may shrink.
  assert.match(c, /\.ctnt-fig \{ min-width: 0; \}/);
  assert.match(c, /@container ctntcard \(max-width: 200px\)/);
  assert.doesNotMatch(c, /\.ctnt-card__meta \{[^}]*flex-wrap: wrap/);
});

test('toolbar: one filter field; the window line carries the uploads count (1.9 Plan D Content Task 4)', async () => {
  const c = css('22-content-posts.css');
  assert.doesNotMatch(c, /\.ctnt-tbrow|\.ctnt-searchslot|\.ctnt-mb\b/, 'the retired toolbar row, search slot and menu buttons leave no rules');
  const { html } = await page({ contentPostOpen: false });
  assert.doesNotMatch(html, /id="content-acctbtn"|ctnt-search__kbd/);
  assert.match(html, /id="content-filter-input"/);
  assert.match(html, /<p class="ctnt-winline" data-window-line><span class="ctnt-winline__count"[^>]*>\d+\+? uploads?<\/span> · /, 'the window line says the uploads once');
});

test('Table view: the folding columns follow the table PANE (container query), and the row keeps its platform glyph', async () => {
  const c = css('22-content-table.css');
  assert.doesNotMatch(c, /@media \(max-width: 1080px\)\s*\{\s*\.ctnt-chassis #content-ptable \.colhide/, 'no viewport rule: at 1280 the rail leaves ~600px');
  assert.match(c, /#content-tablepane \{ container: ctnttable \/ inline-size; \}/);
  // 1.9 Task 12: on the kit table the Platform and Type columns are the third
  // and fourth cells of every row (the kit takes no cell classes).
  assert.match(c, /@container ctnttable \(max-width: 900px\) \{\s*\.ctnt-chassis #content-ptable :is\(th, td\):is\(:nth-child\(3\), :nth-child\(4\)\) \{ display: none; \}/);
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/content/table.js'), 'utf8');
  assert.doesNotMatch(src, /<col style="width:/, 'widths live in CSS so the pane can tighten them');
  assert.match(src, /<div class="h">\$\{sourceGlyph\(p\.bp, \{ size: 'micro', label: false \}\)\}/);
});

test('Group with…: the picker state reaches the render ctx (stateInit, ctxKeys and the render copy)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/content/index.js'), 'utf8');
  assert.match(src, /ctx\.contentGroupWith = state\.contentGroupWith \|\| null;/);
  assert.match(src, /contentGroupWith: null,/);
  assert.match(src, /'contentGroupWith',/);
});
