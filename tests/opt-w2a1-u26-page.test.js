'use strict';

// opt-w2a1-u26-page.test.js — 2026-09-25 optimize-16 w2a1, unit u26.
//
// The 1.6 Audience page (DESIGN-1.6 §5.5): its model (adapters/explore-
// audience-adapter.js buildAudiencePage and friends) and its markup
// (screens/explore/audience.js + audience/**), on one synthetic artist whose
// readings reproduce the real shapes the clone holds: a steady account with
// one unusual jump, a page-likes → followers switch, a display-rounded
// YouTube count, a failed streaming zero, a windowed Spotify gauge with
// unwindowed history, Amazon's odd 523–530 readings, Pandora's mislabelled
// l365 window, a spreadsheet-era Apple Music gauge, Spotify's weekly
// demographics with two gaps, and a stale Apple split.

const test = require('node:test');
const assert = require('node:assert/strict');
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

function fixture({ questions = true } = {}) {
  const weeks = days('2026-06-01', '2026-09-21', 7);           // Mondays → Sep 21 (a Monday)
  let ig = 27000;
  const igPts = weeks.map((d, i) => {
    if (d === '2026-09-21') return pt(d, { followers: 36802, source: 'exact' });
    ig += [12, 18, 25, 9, 30, 15, 21, 18, 11, 24, 17, 20, 16, 19, 14, 22][i % 16];
    return pt(d, { followers: ig, source: 'exact' });
  });
  const igBase = igPts[igPts.length - 2].followers;
  const tkPts = weeks.map((d, i) => pt(d, { followers: 88000 - i * 40, source: 'exact' }));
  const fbPts = weeks.map((d) => (d === '2026-09-21'
    ? pt(d, { followers: 15845, source: 'exact' })
    : pt(d, { followers: 13520, source: 'og_likes' })));
  const ytPts = weeks.map((d) => pt(d, { followers: d === '2026-09-21' ? 6720 : 6260, source: null }));
  const spFollow = weeks.map((d, i) => pt(d, { followers: i === 3 ? 0 : 2000 + i * 4, source: null }));
  const spMl = days('2026-06-02', '2026-09-20', 7).map((d) => (d >= '2026-08-30'
    ? pt(d, { monthlyListeners: d === '2026-09-20' ? 2558 : 2196, window: 'last_28_days' })
    : pt(d, { monthlyListeners: 2400 })));
  const amz = days('2026-06-02', '2026-09-20', 7).map((d) => {
    if (d >= '2026-08-30') return pt(d, { monthlyListeners: d === '2026-09-20' ? 24 : 17, window: 'last_7_days' });
    if (d >= '2026-07-20' && d <= '2026-08-05') return pt(d, { monthlyListeners: 523 + (d.charCodeAt(9) % 8) });
    return pt(d, { monthlyListeners: 14 });
  });
  const pandora = [pt('2026-09-13', { monthlyListeners: 6, window: 'l365' }), pt('2026-09-20', { monthlyListeners: 2, window: 'l365' })];
  const appleMl = days('2026-04-06', '2026-05-25', 7).map((d) => pt(d, { monthlyListeners: 41, origin: 'workbook-backfill' }));

  const accounts = [
    { platformKey: 'instagram', basePlatform: 'instagram', username: 'maxc<b>', persona: 'Elias', personaPrimary: true, enabled: true },
    { platformKey: 'tiktok', basePlatform: 'tiktok', username: 'maxc', persona: 'Elias', personaPrimary: true, enabled: true },
    { platformKey: 'facebook', basePlatform: 'facebook', username: 'maxpage', persona: 'Elias', personaPrimary: true, enabled: true },
    { platformKey: 'youtube', basePlatform: 'youtube', username: 'maxyt', persona: 'Synthman', personaPrimary: false, enabled: true },
    { platformKey: 'twitch', basePlatform: 'twitch', username: 'maxtw', persona: 'Synthman', personaPrimary: false, enabled: true },
    { platformKey: 'spotify', basePlatform: 'spotify', username: 'Elias Thorne', persona: 'Elias', personaPrimary: true, enabled: true },
  ];
  const posts = [
    { id: '11', platformKey: 'instagram', publishedAt: '2026-09-15T20:00:00.000Z', type: 'reel', caption: 'singing <i>live</i>', figure: { n: 4221780, noun: 'views', asOf: '2026-09-21' } },
    { id: '12', platformKey: 'instagram', publishedAt: '2026-09-17T20:00:00.000Z', type: 'photo', caption: 'shows', figure: { n: 82, noun: 'likes', asOf: '2026-09-21' } },
  ].concat(weeks.slice(0, 12).map((d, i) => ({ id: String(100 + i), platformKey: 'instagram', publishedAt: `${d}T12:00:00.000Z`, type: 'reel', caption: `p${i}`, figure: null })));

  const demoWin = (d, age, female) => ({
    capturedAt: d,
    gender: { period: 'last_28_days', rows: [{ label: 'female', pct: female, listeners: null }, { label: 'male', pct: 95 - female, listeners: null }, { label: 'unspecified', pct: 5, listeners: null }] },
    age: { period: 'last_28_days', rows: [{ label: '18-24', pct: 26, listeners: null }, { label: '25-34', pct: age, listeners: null }, { label: '35-44', pct: 13, listeners: null }] },
    audienceChange: { period: 'last_28_days', rows: [{ label: 'New listeners', pct: null, listeners: 1300 }, { label: 'Reactivated', pct: null, listeners: 575 }] },
    segments: null,
  });
  const spWins = ['2026-06-24', '2026-07-01', '2026-07-08', '2026-07-15', '2026-07-22', '2026-07-29', '2026-08-04', '2026-08-17', '2026-08-30', '2026-09-06', '2026-09-12', '2026-09-20']
    .map((d, i) => demoWin(d, 36 + (i % 3) * 0.5, 39.5 + (i % 4) * 0.4));
  const appleWins = ['2026-07-18', '2026-08-04'].map((d) => demoWin(d, 25, 42));

  const stop = (d, us, uk) => ({
    capturedAt: d, date: d, lead: '28 days ending',
    countries: [{ code: 'US', name: 'United States', value: us }, { code: 'GB', name: 'United Kingdom', value: uk }, { code: 'CA', name: 'Canada', value: 116 }],
    cities: [{ code: 'US', name: 'Kansas City', region: 'MO', value: 36 }, { code: 'PH', name: 'Quezon City', region: '00', value: 23 }],
  });
  return {
    unread: false,
    historyUnread: false,
    accounts: [],
    personaMap: { byPlatformKey: {}, names: ['Elias', 'Synthman'] },
    readings: {
      unread: false,
      anchor: '2026-09-21',
      accounts,
      series: [
        { platformKey: 'instagram', basePlatform: 'instagram', points: igPts },
        { platformKey: 'tiktok', basePlatform: 'tiktok', points: tkPts },
        { platformKey: 'facebook', basePlatform: 'facebook', points: fbPts },
        { platformKey: 'youtube', basePlatform: 'youtube', points: ytPts },
        { platformKey: 'spotify', basePlatform: 'spotify', points: spFollow.map((p, i) => ({ ...p, ...(spMl[i] ? { monthlyListeners: spMl[i].monthlyListeners, window: spMl[i].window, date: p.date } : {}) })) },
        { platformKey: 'amazon', basePlatform: 'amazon', points: amz },
        { platformKey: 'pandora', basePlatform: 'pandora', points: pandora },
        { platformKey: 'applemusic', basePlatform: 'applemusic', points: appleMl },
      ],
      posts,
      zip: [
        { platformKey: 'pandora', period: 'lifetime', capturedAt: '2026-06-10', captures: 2, areas: [{ zip: '660', value: 173 }, { zip: '346', value: 98 }] },
        { platformKey: 'pandora', period: 'l365', capturedAt: '2026-09-20', captures: 5, areas: [{ zip: '945', value: 12 }, { zip: '327', value: 4 }] },
      ],
      songs: [],
    },
    _igBase: igBase,
    demographics: [
      { platformKey: 'spotify', capturedAt: '2026-09-20', source: 'extension', gender: spWins[spWins.length - 1].gender, age: spWins[spWins.length - 1].age, segments: null, audienceChange: null, windows: spWins },
      { platformKey: 'apple', capturedAt: '2026-08-04', source: 'extension', gender: null, age: null, segments: null, audienceChange: null, windows: appleWins },
    ],
    geo: [{
      platformKey: 'spotify', capturedAt: '2026-09-20', source: 'extension',
      countries: { period: 'last_28_days', rows: stop('2026-09-20', 1016, 170).countries },
      cities: { period: 'last_28_days', rows: stop('2026-09-20', 1016, 170).cities },
      movement: { country: { available: false, rows: [], unpaired: [] }, city: { available: false, rows: [], unpaired: [] } },
      windowCount: 3,
      timeline: {
        key: 'spotify|last_28_days|last_28_days', hasCountry: true, hasCity: true,
        countryPeriod: 'last_28_days', cityPeriod: 'last_28_days',
        stops: [
          { ...stop('2026-06-24', 1184, 148), cities: [{ code: 'US', name: 'Kansas City', region: 'MO', value: 28 }] },
          stop('2026-09-12', 1100, 160),
          stop('2026-09-20', 1016, 170),
        ],
      },
      unitWord: 'listeners', countryPartial: false, cityPartial: false,
    }],
    capability: [
      { platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
      { platformKey: 'instagram', demographics: 'not-provided-by-platform', geoCountry: 'not-provided-by-platform', geoCity: 'not-provided-by-platform' },
    ],
    geoSources: null,
    superListeners: { unread: true },
    twitch: { unread: true },
    sourceMix: {
      unread: false,
      platforms: [{
        platformKey: 'amazon', sourceOrigin: 'passive',
        windows: [
          { capturedAt: '2026-09-13', sourceOrigin: 'passive', segments: [{ source: 'Library', pct: 53 }, { source: 'Browse', pct: 43 }, { source: 'Station', pct: 4 }] },
          { capturedAt: '2026-09-20', sourceOrigin: 'passive', segments: [{ source: 'Library', pct: 55 }, { source: 'Browse', pct: 45 }] },
        ],
        change: [], gone: [{ source: 'Station', priorPct: 4 }], fromDate: '2026-09-13', toDate: '2026-09-20',
      }],
    },
    comments: {
      unread: false, volume: [], topComments: [], repeatCommenters: [], replyStats: null,
      totals: { comments: 40, postsWithComments: 9 },
      depthByPlatform: [{ platform: 'instagram', dateBasis: 'posted', weeks: [{ weekStart: '2026-09-14', comments: 40 }] }],
      questions: questions ? {
        days: 14, from: '2026-09-08', to: '2026-09-21', scanned: 470, matched: 2,
        rows: [
          { id: '1', platformKey: 'instagram', author: 'fan<script>', text: 'What key is this? <img src=x onerror=alert(1)>', likes: 44, postedAt: '2026-09-08T10:00:00.000Z', postId: '11', postCaption: 'singing', postType: 'reel' },
          { id: '2', platformKey: 'instagram', author: 'fan_b', text: 'Tickets for Chicago?', likes: null, postedAt: '2026-09-19T10:00:00.000Z', postId: null, postCaption: null, postType: null },
        ],
        undatedPlatforms: [{ platformKey: 'facebook', comments: 71, dated: 0 }, { platformKey: 'tiktok', comments: 3, dated: 900 }],
      } : null,
      regulars: {
        days: 90, minPosts: 5, from: '2026-06-24', to: '2026-09-21', people: 1551, more: 0,
        rows: [{ author: 'supercooper6', posts: 16, comments: 16, platforms: ['instagram'], lastSeen: '2026-09-08T10:00:00.000Z' }],
        undatedPlatforms: [{ platformKey: 'facebook', comments: 400, dated: 0 }],
      },
    },
    tiers: { unread: true, byPlatformKey: {} },
  };
}

async function adapter() { return esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js'); }
async function view() {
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

// ── the model ────────────────────────────────────────────────────────────────

test('u26 model · Growing? judges each account by Rule W, and one unusual jump gets its card', async () => {
  const A = await adapter();
  const aud = fixture();
  const g = A.buildGrowing(aud, { now: NOW });
  assert.equal(g.state, 'ok');
  assert.deepEqual(g.interval && [g.interval.from, g.interval.to, g.interval.days], ['2026-09-14', '2026-09-21', 7],
    'the head interval is the one most rows share');
  const ig = g.rows.find((r) => r.platformKey === 'instagram');
  assert.equal(ig.kind, 'up');
  assert.equal(ig.passport.compare.delta, 36802 - aud._igBase, 'this week is the same-source change');
  assert.equal(ig.jump, true, 'a move far outside the usual week, carrying the 90-day change, is a jump');
  assert.deepEqual(g.jumps.map((j) => j.platformKey), g.rows.filter((r) => r.jump).map((r) => r.platformKey),
    'a card for every jump and for nothing else');
  assert.ok(!g.jumps.some((j) => j.platformKey === 'tiktok'), 'a usual week never gets a card');
  assert.match(g.jumps[0].headline, /^Unusual jump: \+[\d,]+ in the week to Sep 21 \(a usual week is about \+\d+\)$/);
  assert.equal(g.jumps[0].posts.length, 2, 'the posts published between the two readings');
  assert.ok(!/drove|caused|because|thanks to|boosted|led to/i.test(JSON.stringify(g.jumps[0].timing)),
    'the timing note never claims a cause');
});

test('u26 model · a changed measure is not compared; a missing reading is absent, never 0', async () => {
  const A = await adapter();
  const g = A.buildGrowing(fixture(), { now: NOW });
  const fb = g.rows.find((r) => r.platformKey === 'facebook');
  assert.equal(fb.kind, 'not_comparable');
  assert.deepEqual(fb.switchText, { noun: 'page likes', n: 13520, date: '2026-09-14', to: 'followers' });
  const tw = g.rows.find((r) => r.platformKey === 'twitch');
  assert.equal(tw.passport.value.n, null, 'no reading → no value');
  assert.equal(tw.passport.absent.reason, 'not_captured_yet');
  const sp = g.rows.find((r) => r.platformKey === 'spotify');
  assert.ok(!sp.points.some((p) => p.value === 0), 'a streaming follower count of 0 is a failed read, dropped');
});

test('u26 model · the orientation total is per name, labelled, lists its members, and never spans streaming', async () => {
  const A = await adapter();
  const g = A.buildGrowing(fixture(), { now: NOW });
  const max = g.groups.find((x) => x.name === 'Elias');
  const stream = g.groups.find((x) => x.kind === 'streaming');
  assert.ok(max.orientation, 'a name with two or more accounts carries its orientation total');
  assert.equal(max.orientation.members.length, 3);
  assert.equal(max.orientation.n, max.orientation.members.reduce((n, m) => n + m.n, 0));
  assert.equal(stream.orientation, null, 'streaming counts belong to the whole artist and are never totalled');
  const pia = g.groups.find((x) => x.name === 'Synthman');
  assert.equal(pia.orientation, null, 'one account with a reading is not a total');
  assert.deepEqual(g.groups.map((x) => x.kind), ['persona', 'persona', 'streaming'], 'names first, streaming last');
  for (const grp of g.groups) {
    const vals = grp.rows.filter((r) => r.passport.value.n != null).map((r) => r.passport.value.n);
    assert.deepEqual(vals, vals.slice().sort((a, b) => b - a), 'rows sort by size inside their group');
  }
  const scoped = A.buildGrowing(fixture(), { persona: 'Synthman', now: NOW });
  assert.deepEqual(scoped.rows.filter((r) => !r.streaming).map((r) => r.platformKey).sort(), ['twitch', 'youtube'],
    'a name scope keeps that name\'s accounts (and the whole artist\'s streaming)');
});

test('u26 model · Listeners: windowed readings only; stale tiles; the Pandora check; no comparison across windows', async () => {
  const A = await adapter();
  const L = A.buildListeners(fixture(), { now: NOW });
  const sp = L.tiles.find((t) => t.platformKey === 'spotify');
  assert.ok(sp.points.every((p) => p.window === 'last_28_days'), 'only readings with a recorded window');
  assert.equal(sp.passport.period.label, 'Last 28 days');
  assert.equal(sp.passport.compare.from.n, 2196, 'compared with the windowed reading before');
  const amz = L.tiles.find((t) => t.platformKey === 'amazon');
  assert.ok(amz.leftOut && amz.leftOut.odd, 'unwindowed readings far off the windowed range are named');
  assert.ok(amz.leftOut.odd.lo >= 523 && amz.leftOut.odd.hi <= 530);
  const pan = L.tiles.find((t) => t.platformKey === 'pandora');
  assert.ok(pan.check, 'the l365 label is flagged');
  assert.equal(pan.check.zipPlays, 16, 'the same capture\'s ZIP-area plays are named beside it (plays, not listeners)');
  assert.equal(pan.passport.compare, null, 'a disputed reading carries no comparison');
  assert.equal(pan.passport.period.recorded, false, 'and claims no window');
  const apple = L.tiles.find((t) => t.platformKey === 'applemusic');
  assert.equal(apple.stale, true, 'a spreadsheet-era gauge is restored as a stale tile');
  assert.equal(apple.passport.collector.lane, 'import');
  assert.deepEqual(L.tiles.map((t) => t.stale), [false, false, false, true], 'stale tiles come last');
});

test('u26 model · Who: one service over its windows, gaps named, the stale second service flagged', async () => {
  const A = await adapter();
  const page = A.buildAudiencePage(fixture(), { now: NOW });
  const w = page.who;
  assert.equal(w.platformKey, 'spotify');
  assert.deepEqual(w.gaps.map((x) => [x.from, x.to]), [['2026-08-04', '2026-08-17'], ['2026-08-17', '2026-08-30']],
    'both gaps are named');
  assert.deepEqual(w.stale.map((s) => [s.platformKey, s.lastCaptured]), [['apple', '2026-08-04']]);
  const cats = w.ageSeries.map((s) => s.category);
  assert.equal(new Set(cats).size, cats.length, 'each age line gets its own colour category');
  const f = w.gender.find((x) => x.label === 'female');
  assert.ok(f.lo <= f.pct && f.pct <= f.hi, 'each part carries its range across the window');
});

test('u26 model · geography bars scale to the largest NON-leading value; "View as table" never fills a gap with 0', async () => {
  const A = await adapter();
  assert.deepEqual(A.geoBarScale([{ value: 1016 }, { value: 170 }, { value: 131 }]), { scale: 170, capped: true });
  assert.deepEqual(A.geoBarScale([{ value: 5 }]), { scale: 5, capped: false });
  const ot = A.buildAudiencePage(fixture(), { now: NOW }).overTime;
  const t = ot.groups[0].table;
  assert.ok(t.rows.length > 0 && t.columns.length === ot.groups[0].panels.length);
  for (const row of t.rows) for (const c of row.cells) assert.notEqual(c.text, '0', 'an absent reading is "—", never 0');
});

// ── the page ─────────────────────────────────────────────────────────────────

test('u26 page · release-18 Summary → detail: grouped tiles in the spec\'s order, then one page per tile', async () => {
  const { v } = await view();
  const ov = renderOverview(v, fixture());
  // The overview draws no section; it is three labelled groups of tiles.
  assert.ok(!/data-aud-section="/.test(ov), 'the overview draws tiles, not sections');
  assert.ok(!/class="aud-index/.test(ov), 'the ⌥ index of the single page is retired');
  const groups = [...ov.matchAll(/<h2 class="aud-ov__gt" id="aud-g-([a-z]+)">([^<]+)</g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(groups, ['growth:Growth', 'people:People', 'engagement:Engagement']);
  const tiles = [...ov.matchAll(/data-action="aud:open" data-detail="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tiles, ['followers', 'listeners', 'trends', 'who', 'where', 'arrive', 'say']);
  assert.match(ov, /aria-keyshortcuts="Alt\+1"/);
  // Every section still renders, each on its detail page, in reading order.
  const html = render(v, fixture());
  const ids = [...html.matchAll(/data-aud-section="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['overtime', 'growth', 'listeners', 'trends', 'who', 'where', 'arrive', 'say']);
  assert.match(html, /data-scroll-edge="hard"/, 'the pinned toolbar and column heads make a detail a hard-edge view');
  const titles = [...html.matchAll(/<h2 class="aud-sec__t"[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(titles, ['Followers over time', 'Growing?', 'Listeners', 'Trends', 'Who', 'Where', 'How they arrive', 'What they say']);
});

test('u26 page · no lazy placeholders: the overview builds tiles only, a detail builds only its own sections', async () => {
  const { v } = await view();
  const g = globalThis;
  const hadIO = 'IntersectionObserver' in g;
  const hadDoc = 'document' in g;
  g.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
  g.document = { querySelector: () => null };
  try {
    const ov = v.renderExploreView({ audience: fixture() }, { exploreSeg: 'audience', audNow: NOW, collectRole: 'writer' });
    assert.ok(!/data-aud-lazy=/.test(ov));
    assert.ok(!/data-aud-section=/.test(ov));
    const who = v.renderExploreView({ audience: fixture() }, { exploreSeg: 'audience', audienceSection: 'who', audNow: NOW, collectRole: 'writer' });
    assert.ok(!/data-aud-lazy=/.test(who));
    assert.deepEqual([...who.matchAll(/data-aud-section="([a-z]+)"/g)].map((m) => m[1]), ['who']);
    const fol = v.renderExploreView({ audience: fixture() }, { exploreSeg: 'audience', audienceSection: 'followers', audNow: NOW, collectRole: 'writer' });
    assert.deepEqual([...fol.matchAll(/data-aud-section="([a-z]+)"/g)].map((m) => m[1]), ['overtime', 'growth']);
    assert.match(fol, /data-aud-section="growth"[\s\S]*<table class="aud-table"/, 'Growing? is drawn on the Followers page');
  } finally {
    if (!hadIO) delete g.IntersectionObserver;
    if (!hadDoc) delete g.document;
  }
});

test('u26 page · Growing?: the table, its group rows, the orientation total and the jump card', async () => {
  const { v } = await view();
  const html = render(v, fixture());
  assert.match(html, /<th scope="col" class="aud-h-tw">This week<span class="aud-th-sub n">Sep 14 → Sep 21 · 7 days<\/span><\/th>/);
  assert.match(html, /<th scope="rowgroup" colspan="5">/, 'group rows are real row-group headers');
  assert.match(html, /≈\u2009[\d,]+ followers<\/span>/, 'the orientation total is marked ≈ and says what it adds');
  assert.match(html, /aria-label="Orientation total, about [\d,]+ followers, across 3 accounts"/);
  assert.match(html, /the same person following on two platforms counts twice/);
  assert.match(html, /class="aud-row is-jump"/);
  assert.match(html, /Unusual jump<\/span>/);
  // 2026-09-27 round 4 (owner-approved figure-first Audience): the jump card
  // is Audience's own figure card (renderJumpFigure), still keyed for notes.
  assert.match(html, /<article class="aud-jc" data-pp-block id="aud-jump-instagram-/, 'the figure-first jump card');
  assert.match(html, /Not comparable: page likes <span class="n">13,520<\/span> \(Sep 14\) → followers/);
  assert.ok(!/Streaming services[\s\S]{0,400}aud-orient/.test(html), 'no total on the streaming group');
  assert.match(html, /class="pp-num pp-num--row n" data-action="passport:open"/, 'every number is a passport cell');
  assert.match(html, /aria-label="[^"]*not captured yet/, 'an account with no reading says so — no 0');
});

test('u26 page · Listeners never print a percent or an "Unusual" tag; stale tiles are restored', async () => {
  const { v } = await view();
  const html = render(v, fixture());
  const tiles = html.slice(html.indexOf('data-aud-section="listeners"'), html.indexOf('data-aud-section="trends"'));
  assert.ok(!/aud-tile__cmp[^<]*%/.test(tiles), 'no percent on a rolling gauge');
  assert.ok(!/pp-flag/.test(tiles), 'no materiality tag on a gauge');
  assert.match(tiles, /the two 28-day windows overlap, so the difference is not new listeners/);
  assert.match(tiles, /class="aud-tile is-stale"/);
  assert.match(tiles, /Last captured May 25 \(spreadsheet\)/);
  assert.match(tiles, /Data check/);
  assert.match(tiles, /Why some readings are left out/);
});

test('u26 page · Who: gender as one stacked bar, both gaps named, the capture door for writers only', async () => {
  const { v } = await view();
  const writer = render(v, fixture());
  assert.match(writer, /<div class="aud-gbar" role="img"/);
  assert.match(writer, /No capture Aug 4–17 and Aug 17–30\./);
  assert.match(writer, /data-action="connections-open-capture" data-platform="apple"/);
  const reader = render(v, fixture(), { collectRole: 'reader' });
  assert.ok(!/connections-open-capture/.test(reader), 'a reader\'s markup never carries the capture control');
  assert.match(reader, /Ask your team to capture it\./);
});

test('u26 page · Where: the scrubber is not glass, lists follow it, the compare column never invents 0', async () => {
  const { v } = await view();
  const html = render(v, fixture());
  const where = html.slice(html.indexOf('data-aud-section="where"'), html.indexOf('data-aud-section="arrive"'));
  assert.ok(!/data-glass|class="[^"]*\blg\b/.test(where), 'no glass on content');
  assert.match(where, /class="wscrub-knob">/);
  assert.ok(!/wscrub-past/.test(where), 'the lists follow the scrubber, so no "lists show the latest" line');
  assert.match(where, /Spotify listeners · last 28 days to Sep 20/, 'units and windows live in the table heads');
  assert.match(where, /<th scope="col" class="aud-geo-hc r n">Jun 24<\/th>/, 'compared with the first capture in the window');
  assert.match(where, /title="Not in that capture’s list">—<\/td>/, 'a place missing from the compare capture is "—"');
  assert.match(where, /class="aud-gbarcell is-capped"/, 'the leader\'s bar is capped');
  assert.match(where, /Pandora · US ZIP areas/);
  assert.match(where, /the windows are never mixed/);
  assert.match(where, />MO</, 'a real region is printed');
  assert.ok(!/aud-geo-reg">00</.test(where), 'a region code with no letters is not');
});

test('u26 page · How they arrive and What they say state their rules and who is left out', async () => {
  const { v } = await view();
  const html = render(v, fixture());
  assert.match(html, /Only Amazon Music reports this/);
  // 2026-09-25 optimize-16 w2a1i: shares print through the format kernel
  // (fmtPct, §4.2), so a whole share reads "4.0%".
  assert.match(html, /Station <span class="aud-mix__kd">not in the latest capture \(was 4\.0%\)<\/span>/,
    'a vanished source keeps its prior share, never a fall to 0%');
  assert.match(html, /A question mark, and either “you” or a request/);
  assert.match(html, /Facebook comments are left out because Facebook gives no comment dates\./);
  assert.match(html, /3 TikTok comments with no date are left out\./);
  assert.match(html, /data-action="open-post-detail" data-post-id="11"/, 'the whole row opens the post');
  assert.match(html, /likes not measured/, 'an unmeasured like count is said, never 0');
  assert.match(html, /The artist’s own accounts are left out\./);
});

test('u26 page · every external string is escaped; no inline handlers; every control is delegated', async () => {
  const { v } = await view();
  const html = render(v, fixture());
  assert.ok(!html.includes('<script>') && !html.includes('<img src=x'), 'comment text and names are escaped');
  assert.ok(!html.includes('maxc<b>'), 'handles are escaped');
  assert.ok(!/\son[a-z]+\s*=/i.test(html.replace(/onerror=alert\(1\)/g, '')), 'no inline event handlers');
  for (const m of html.matchAll(/<button\b([^>]*)>/g)) {
    // the figure-kit ⓘ (class fk-tip, data-pop) is delegated by components/popover.js on [data-pop]
    assert.ok(/data-action="/.test(m[1]) || /class="wscrub-play"/.test(m[1]) || /class="fk-tip" data-pop="/.test(m[1]),
      `every button routes through a delegated action: <button${m[1]}>`);
  }
});

test('u26 page · no data → one quiet line per section; an unread leg → a typed error with Retry', async () => {
  const { v } = await view();
  const aud = fixture({ questions: false });
  aud.readings = { unread: true };
  aud.sourceMix = { unread: true, platforms: [] };
  const html = render(v, aud);
  assert.match(html, /Couldn’t read the follower readings\./);
  assert.match(html, /Couldn’t read the source mix\./);
  assert.match(html, /data-action="aud:retry"/);
  assert.match(html, /not available from this build’s comment reader/, 'an older reader is said, not hidden');
});

test('u26 page · deep links: #audience/{section} and the tab-era state value both name a section', async () => {
  const { a } = await view();
  assert.equal(a.sectionFromHash('#audience/who'), 'who');
  assert.equal(a.sectionFromHash('#/audience/where'), 'where');
  assert.equal(a.sectionFromHash('#/explore?seg=audience&section=say'), 'say');
  assert.equal(a.sectionFromHash('#audience/nope'), null);
  assert.equal(a.sectionHash('arrive'), '#audience/arrive');
  const tabs = await esm('renderer', 'social', 'screens', 'explore', 'audience-tabs.js');
  assert.deepEqual(tabs.AUD_TAB_IDS, tabs.AUD_SECTION_IDS, 'handlers.js validates against the same seven ids');
  assert.equal(tabs.AUD_SECTION_IDS[0], 'growth', 'the tab era\'s seeded value still lands on the first section');
});
