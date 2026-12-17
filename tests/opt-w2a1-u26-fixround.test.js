'use strict';

// opt-w2a1-u26-fixround.test.js — 2026-09-25 optimize-16 w2a1, unit u26,
// FIX ROUND. Pins what the independent verifier found wrong on the Audience
// page and what now holds instead:
//   1. untagged → 'exact' is ONE source family (DESIGN-1.6 §10): the Followers
//      over time chart draws no ↻ "followers → followers" break at that seam;
//      page likes → followers still breaks;
//   2. the section index says "Followers over time";
//   3. jump cards carry the ••• notes menu, keyed by account AND interval;
//   4. the Growing? empty state names the artist and offers Capture (writers)
//      or "Ask your team" (readers);
//   5. the listener-movement key defines "New listeners" and never invents the
//      service's other definitions; the legend never reads "New listeners
//      people";
//   6. "See all comments" is a working door;
//   7. the current section is written to the hash in the form app.js parses;
//   8. small multiples: never ragged, never stretched, and the Facebook panel
//      labels its first follower reading;
//   9. a no-change row reads the usual week, not "about 100% below".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { allAudiencePages } = require('./fixtures/audience-all-pages.cjs');

const esm = (...p) => import('file://' + path.resolve(__dirname, '..', ...p));
const NOW = '2026-09-25T15:00:00.000Z';

function days(from, to, step) {
  const out = [];
  let t = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  while (t <= end) { out.push(new Date(t).toISOString().slice(0, 10)); t += step * 86400000; }
  return out;
}
const pt = (date, extra) => ({
  date, at: `${date}T18:00:00.000Z`, followers: null, source: null, displayed: null,
  monthlyListeners: null, listeners: null, window: null, origin: null, ...extra,
});

function fixture({ empty = false } = {}) {
  const weeks = days('2026-06-01', '2026-09-21', 7);
  // Instagram: untagged through Aug 24, then the collector stamps 'exact'.
  const igPts = weeks.map((d, i) => pt(d, { followers: 5360 - i, source: d >= '2026-08-24' ? 'exact' : null }));
  const fbPts = weeks.map((d) => (d === '2026-09-21'
    ? pt(d, { followers: 15845, source: 'exact' })
    : pt(d, { followers: 13520, source: 'og_likes' })));
  // TikTok: +1 a week, then no change in the last week (a usual week is +1).
  const tkPts = weeks.map((d, i) => pt(d, { followers: 100 + Math.min(i, weeks.length - 2), source: 'exact' }));
  const accounts = [
    { platformKey: 'instagram', basePlatform: 'instagram', username: 'kh', persona: 'Delia', personaPrimary: true, enabled: true },
    { platformKey: 'facebook', basePlatform: 'facebook', username: 'khpage', persona: 'Delia', personaPrimary: true, enabled: true },
    { platformKey: 'tiktok', basePlatform: 'tiktok', username: 'khtk', persona: 'Delia', personaPrimary: true, enabled: true },
  ];
  const win = (d) => ({
    capturedAt: d,
    gender: { period: 'last_28_days', rows: [{ label: 'female', pct: 50, listeners: null }, { label: 'male', pct: 45, listeners: null }, { label: 'unspecified', pct: 5, listeners: null }] },
    age: { period: 'last_28_days', rows: [{ label: '25-34', pct: 37, listeners: null }, { label: '18-24', pct: 26, listeners: null }] },
    audienceChange: { period: 'last_28_days', rows: [{ label: 'New listeners', pct: null, listeners: 1300 }, { label: 'Reactivated', pct: null, listeners: 575 }, { label: 'New active', pct: null, listeners: 210 }] },
    segments: null,
  });
  const wins = ['2026-08-30', '2026-09-06', '2026-09-13', '2026-09-20'].map(win);
  return {
    unread: false,
    historyUnread: false,
    accounts: [],
    personaMap: { byPlatformKey: {}, names: ['Delia'] },
    readings: {
      unread: false,
      anchor: empty ? null : '2026-09-21',
      accounts: empty ? [] : accounts,
      series: empty ? [] : [
        { platformKey: 'instagram', basePlatform: 'instagram', points: igPts },
        { platformKey: 'facebook', basePlatform: 'facebook', points: fbPts },
        { platformKey: 'tiktok', basePlatform: 'tiktok', points: tkPts },
      ],
      posts: [],
      zip: [],
      songs: [],
    },
    demographics: [
      { platformKey: 'spotify', capturedAt: '2026-09-20', source: 'extension', gender: wins[3].gender, age: wins[3].age, segments: null, audienceChange: null, windows: wins },
    ],
    geo: [],
    capability: [],
    geoSources: null,
    superListeners: { unread: true },
    twitch: { unread: true },
    sourceMix: { unread: false, platforms: [] },
    comments: {
      unread: false, volume: [], topComments: [], repeatCommenters: [], replyStats: null,
      totals: { comments: 10, postsWithComments: 2 },
      depthByPlatform: [{ platform: 'instagram', dateBasis: 'posted', weeks: [{ weekStart: '2026-09-14', comments: 10 }] }],
      questions: { days: 14, from: '2026-09-08', to: '2026-09-21', scanned: 10, matched: 0, rows: [], undatedPlatforms: [] },
      regulars: { days: 90, minPosts: 5, from: '2026-06-24', to: '2026-09-21', people: 3, more: 0, rows: [], undatedPlatforms: [] },
    },
    tiers: { unread: true, byPlatformKey: {} },
  };
}

const A = () => esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');
async function V() {
  const v = await esm('renderer', 'social', 'screens', 'explore', 'view.js');
  const a = await esm('renderer', 'social', 'screens', 'explore', 'audience.js');
  return { v, a };
}
// release-18 (Summary → detail): every section is on its tile's detail page;
// `render` reads all the pages, `renderOverview` the overview itself.
const render = (v, aud, ctx) => allAudiencePages((c) => v.renderExploreView({ audience: aud }, c),
  { exploreSeg: 'audience', audNow: NOW, collectRole: 'writer', ...(ctx || {}) });
const renderOverview = (v, aud, ctx) => v.renderExploreView({ audience: aud },
  { exploreSeg: 'audience', audNow: NOW, collectRole: 'writer', ...(ctx || {}) });
const readCss = () => fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/styles/22-explore-aud.css'), 'utf8');

test('fix 1 · untagged → exact is one source family: no ↻ break on the chart, and Growing? compares across it', async () => {
  const ad = await A();
  const page = ad.buildAudiencePage(fixture(), { now: NOW });
  const ig = page.overTime.groups.flatMap((g) => g.panels).find((p) => p.platformKey === 'instagram');
  assert.ok(ig, 'the Instagram panel is drawn');
  assert.deepEqual(Array.from(new Set(ig.series.points.map((p) => p.source))), ['captured'],
    'untagged and exact readings share one kernel source');
  assert.equal(ig.switched, false);
  assert.equal(ig.switchNoun, null);
  const { renderChart } = await esm('renderer', 'social', 'components', 'chart-kernel.js');
  const html = renderChart(ig.series, { width: 300, height: 112, legend: false, footer: false, table: false, now: NOW });
  assert.ok(!/followers → followers/.test(html), 'no "followers → followers" chip');
  assert.ok(!/class="ck-chip"/.test(html), 'no switch chip at all');
  const row = page.growing.rows.find((r) => r.platformKey === 'instagram');
  assert.equal(row.kind === 'not_comparable', false, 'Growing? reads the same seam as comparable');

  const fb = page.overTime.groups.flatMap((g) => g.panels).find((p) => p.platformKey === 'facebook');
  assert.equal(fb.switched, true, 'page likes → followers is still a change of measure');
  assert.equal(fb.switchNoun, 'page likes');
  assert.equal(fb.switchDate, '2026-09-21');
});

test('fix 2 · the section index reads "Followers over time"', async () => {
  const tabs = await esm('renderer', 'social', 'screens', 'explore', 'audience-tabs.js');
  const s = tabs.AUD_SECTIONS.find((x) => x.id === 'overtime');
  assert.equal(s.label, 'Followers over time');
  assert.equal(s.short, undefined, 'no shorter index label');
  const { v } = await V();
  const html = render(v, fixture());
  // release-18 (Summary → detail): the ⌥ index is retired; the section keeps
  // its full title on the Followers page.
  assert.match(html, /<h2 class="aud-sec__t" id="aud-overtime-h" tabindex="-1">Followers over time<\/h2>/);
  assert.ok(!/>Over time</.test(html));
});

test('fix 3 · jump cards carry the ••• notes menu, keyed by account and interval', async () => {
  const g = await esm('renderer', 'social', 'screens', 'explore', 'audience', 'growing.js');
  assert.equal(g.jumpCardId({ platformKey: 'instagram', interval: { from: '2026-09-14', to: '2026-09-21' } }),
    'aud-jump-instagram-2026-09-14-2026-09-21');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/explore/audience/growing.js'), 'utf8');
  // 2026-09-27 round 4: the figure-first card carries the same ••• notes and
  // takes its id from jumpCardId (renderJumpFigure).
  assert.match(src, /id="\$\{e\(jumpCardId\(j\)\)\}"/);
  assert.match(src, /data-action="jump:note" data-note="looks-right"/);
  const a = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/explore/audience.js'), 'utf8');
  assert.match(a, /'jump:note': \(target, state, eventType\)/, 'the note action is handled on Explore');
});

test('fix 4 · the empty Growing? names the artist; Capture for a writer, "Ask your team" for a reader', async () => {
  const { v } = await V();
  const w = render(v, fixture({ empty: true }), { artistName: 'Delia Marsh', collectRole: 'writer' });
  assert.match(w, /No follower captures yet for Delia Marsh\./);
  assert.match(w, /class="pp-btn aud-empty__do" data-action="route" data-route="connections">Capture…/);
  const r = render(v, fixture({ empty: true }), { artistName: 'Delia Marsh', collectRole: 'reader' });
  assert.match(r, /No follower captures yet for Delia Marsh\./);
  assert.match(r, /Ask your team to capture Delia Marsh\./);
  assert.ok(!/aud-empty__do/.test(r), 'a reader\'s markup holds no capture door');
});

test('fix 5 · the listener-movement key defines New listeners and invents no other definition', async () => {
  const ad = await A();
  const page = ad.buildAudiencePage(fixture(), { now: NOW });
  const labels = page.who.moveSeries.map((s) => `${s.label} ${s.noun}`);
  assert.deepEqual(labels.sort(), ['New active listeners', 'New listeners', 'Reactivated listeners']);
  const { v } = await V();
  const html = render(v, fixture());
  assert.match(html, /New listeners = listened for the first time in the 28-day window/);
  assert.match(html, /Reactivated and New active = Spotify’s own groups, named as Spotify names them \(Spotify’s definitions; the capture does not store them\)/);
  assert.ok(!/New listeners people/.test(html), 'the legend never reads "New listeners people"');
});

test('fix 6 · "See all comments" is a working door to Content, most commented first', async () => {
  const { v } = await V();
  const html = render(v, fixture());
  assert.match(html, /data-action="aud:see-comments"[^>]*>See all comments, post by post/);
  const a = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/explore/audience.js'), 'utf8');
  assert.match(a, /'aud:see-comments': async/);
  assert.match(a, /view: 'table', sortK: 'comments', sortDir: 'desc'/);
});

test('fix 7 · the section is written to the hash in the #/explore?… form, and read back', async () => {
  const { a } = await V();
  assert.equal(a.sectionLink('who', ''), '#/explore?seg=audience&section=who');
  // release-18: the section names the page on its own, so a drill stack is
  // dropped (Back from a detail would otherwise leave a stale drill to boot
  // into); every other Explore parameter is kept.
  assert.equal(a.sectionLink('where', '#/explore?drill=abc&q=1&section=who'), '#/explore?q=1&seg=audience&section=where',
    'an Explore hash keeps its other parameters');
  assert.equal(a.sectionLink(null, '#/explore?seg=audience&section=who'), '#/explore?seg=audience', 'the overview names no section');
  assert.equal(a.sectionLink('say', '#/music?drill=x'), '#/explore?seg=audience&section=say', 'another route is replaced');
  assert.equal(a.sectionLink('nope', ''), null);
  for (const id of ['growth', 'listeners', 'overtime', 'who', 'where', 'arrive', 'say']) {
    assert.equal(a.sectionFromHash(a.sectionLink(id, '')), id);
    assert.equal(a.sectionFromHash(a.sectionHash(id)), id);
  }
  assert.equal(a.sectionFromHash('#/music?section=who'), null, 'another screen\'s section= is not an Audience section');
  // The boot parser reads the written form as the Explore route.
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/explore/audience.js'), 'utf8');
  assert.match(src, /window\.history\.replaceState\(window\.history\.state, '', next\)/);
});

test('fix 8 · small multiples: min(n,5) columns at every width, never stretched; Facebook labels its first follower reading', async () => {
  const css = readCss();
  assert.ok(!/repeat\(min\(var\(--aud-cols, 4\), 3\)/.test(css), 'no 3-column cap under 1100px (it made 3+1 and 3+2 rows)');
  assert.ok(!/\.aud-panel__chart \.ck-svg \{ aspect-ratio/.test(css), 'no aspect-ratio stretch on the panel charts');
  assert.match(css, /\.aud-ot-grid \{\n  display: grid;\n  grid-template-columns: repeat\(var\(--aud-cols, 4\), minmax\(0, 340px\)\);/);
  assert.match(css, /grid-template-rows: subgrid;/, 'panel parts share the row tracks');
  const { v } = await V();
  const html = render(v, fixture());
  assert.match(html, /<span class="aud-panel__first" data-aud-first="2026-09-21" hidden>first reading as followers<\/span>/);
  assert.match(html, /class="aud-panel__chart" data-aud-fit="300"/, 'each chart is marked for the measured-width redraw');
  const ot = await esm('renderer', 'social', 'screens', 'explore', 'audience', 'over-time.js');
  const ad = await A();
  const page = ad.buildAudiencePage(fixture(), { now: NOW });
  const ig = page.overTime.groups.flatMap((g) => g.panels).find((p) => p.platformKey === 'instagram');
  const drawn = ot.panelChart(ig, { range: page.overTime.range, width: 187, height: ot.PANEL_H, now: NOW });
  assert.match(drawn, /viewBox="0 0 187 /, 'a panel chart is drawn at the width it is given (1:1, never stretched)');
  assert.ok(/font-size="12"/.test(drawn), 'axis type is the 12px caption floor');
});

test('fix 9 · a row with no change reads the usual week, never "about 100% below a usual week"', async () => {
  const { v } = await V();
  const html = render(v, fixture());
  const row = html.split('data-aud-row="tiktok"')[1].split('</tr>')[0];
  const cell = row.split('<td class="aud-c-usual">')[1].split('</td>')[0];
  assert.ok(!/% below a usual week/.test(cell), cell);
  assert.match(cell, /A usual week is about \+1/);
});
