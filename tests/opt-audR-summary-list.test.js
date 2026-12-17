'use strict';
// opt-audR-summary-list.test.js — 2026-09-24 optimize-16, unit "Audience R".
//
// The Audience screen, condensed: the Summary tile strip became a compact
// persona-grouped list (shared metadata hoisted, only exceptions marked, the
// source-changed rule kept compact, small accounts folded but counted and
// named); Growth no longer repeats the list; only the active tab panel is
// built. Every honesty rule the tiles carried is pinned here on the list.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const esm = (...p) => import('file://' + path.resolve(__dirname, '..', ...p));

async function loadView() {
  const view = await esm('renderer', 'social', 'screens', 'explore', 'view.js');
  await esm('renderer', 'social', 'screens', 'explore', 'audience.js');
  return view;
}
const render = (view, aud, ctx) => view.renderExploreView({ audience: aud },
  { exploreSeg: 'audience', ...(ctx || {}) });

function acct(over) {
  return {
    platformKey: 'instagram',
    basePlatform: 'instagram',
    label: 'Instagram',
    username: 'eliasthorne',
    who: '@eliasthorne',
    kind: 'followers',
    persona: 'Elias Thorne III',
    series: [{ date: '2026-06-01', value: 1000 }, { date: '2026-09-21', value: 1100 }],
    latest: { date: '2026-09-21', value: 1100 },
    delta90: { change: 50, pctChange: 4.8, fromDate: '2026-06-20' },
    windowChange: { change: 100, pctChange: 10, fromDate: '2026-06-01', toDate: '2026-09-21' },
    ...(over || {}),
  };
}

function fixture(over) {
  return {
    unread: false,
    historyUnread: false,
    accounts: [
      acct(),
      acct({
        platformKey: 'tiktok_2', basePlatform: 'tiktok', who: '@mrsynthman', persona: 'MrSynthman',
        latest: { date: '2026-09-21', value: 877854 },
        windowChange: { change: -1246, pctChange: -0.1, fromDate: '2026-05-25', toDate: '2026-09-21', sourceChanged: true },
        delta90: { change: 0, pctChange: 0, fromDate: '2026-06-20' },
      }),
      acct({
        platformKey: 'facebook', basePlatform: 'facebook', who: '@eliasthornemusic',
        latest: { date: '2026-09-21', value: 15845 },
        windowChange: { change: null, pctChange: null, fromDate: null, toDate: '2026-09-21', sourceChanged: true },
        delta90: { change: null, pctChange: null, fromDate: null, sourceChanged: true },
      }),
      acct({
        platformKey: 'spotify', basePlatform: 'spotify', who: 'monthly listeners', kind: 'listeners',
        latest: { date: '2026-09-20', value: 2558 },
        delta90: null,
      }),
      acct({ platformKey: 'soundcloud', basePlatform: 'soundcloud', who: '@tiny', latest: { date: '2026-09-21', value: 14 } }),
      acct({ platformKey: 'bluesky', basePlatform: 'bluesky', who: '@tinier', latest: { date: '2026-09-21', value: 9 } }),
      acct({ platformKey: 'amazon', basePlatform: 'amazon', who: 'Amazon Music', persona: ' none', latest: { date: '2026-09-20', value: 109 } }),
    ],
    personaMap: { byPlatformKey: {}, names: ['Elias Thorne III', 'MrSynthman'] },
    demographics: [],
    geo: [],
    capability: [],
    geoSources: null,
    superListeners: { unread: false, connected: true, points: [] },
    twitch: { unread: true },
    sourceMix: { unread: false, platforms: [] },
    comments: { unread: false, volume: [], topComments: [], repeatCommenters: [], replyStats: null, totals: { comments: 0, postsWithComments: 0 } },
    tiers: {
      unread: false,
      byPlatformKey: {
        instagram: { source: 'exact' }, tiktok_2: { source: 'graph' }, facebook: { source: 'rounded' },
        soundcloud: { source: 'exact' }, bluesky: { source: 'exact' }, amazon: { source: null },
      },
    },
    ...(over || {}),
  };
}

const summaryOf = (html) => html.slice(html.indexOf('id="xa-orient-h"'), html.indexOf('<nav class="xa-tabs"'));

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · one row per account series, no tiles, and Growth does not repeat them')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · only the active tab panel is in the markup')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · personas become group headers with ACCOUNT counts; a chosen persona folds the others')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · rows sort by size inside their group')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · the shared "as of" date is hoisted; a row prints its own date only when it differs')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · only exceptions are marked; "exact" is the stated default')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · "source changed" stays visible, compact, and opens its reason')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR polish · at most ONE ↻ per row, never in the 90-day column')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR polish · the "since" column head never contradicts its rows')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR polish · off-scale lines leave the default chart, counted and named, one click back')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · absent is never zero: "no change yet" / "not enough history" vs a real 0 chip')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · small accounts fold behind a counted, named disclosure — never silently')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · nothing is summed across accounts except the labelled orientation total')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · rows link to Growth lines by one shared key')

test('audR · every external string is escaped and no inline handler is emitted', async () => {
  const view = await loadView();
  const XSS = '<img src=x onerror=alert(1)>';
  const html = render(view, fixture({
    accounts: [acct({ who: XSS, persona: XSS }), acct({ platformKey: 'x', who: 'b', persona: 'P' })],
  }));
  assert.ok(!html.includes(XSS));
  assert.ok(!/\son[a-z]+=["']?[a-z]/i.test(html.replace(/&lt;[^]*?&gt;/g, '')), 'no inline on* attribute');
});

test('audR · the super-listeners latest reads the read model\'s {date,value} point', async () => {
  const { loadExploreAudienceVM } = await esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');
  globalThis.window = {
    api: {
      v2: {
        spotifySuperListeners: {
          load: async () => ({
            generatedAt: 'x', connected: true, points: [{ date: '2026-09-20', value: 50 }],
            latest: { date: '2026-09-20', value: 50, source: 'extension' },
          }),
        },
      },
    },
  };
  try {
    const vm = await loadExploreAudienceVM('acct');
    assert.equal(vm.superListeners.latest, 50);
  } finally {
    delete globalThis.window;
  }
});

// ── audR · the Growth chart follows the same-source rule (2026-09-24) ───────

const SWITCHED = [
  { date: '2026-01-01', value: 2800, source: 'unknown' },
  { date: '2026-03-01', value: 3000, source: 'unknown' },
  { date: '2026-05-28', value: 13900, source: null },
  { date: '2026-09-21', value: 14400, source: null },
];

test('audR · chainedIndex carries the level across a source switch — no rise, a break, a record', async () => {
  const { chainedIndex } = await esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');
  const { points, switches } = chainedIndex(SWITCHED);
  const idx = points.map((p) => Math.round(p.idx * 10) / 10);
  assert.deepEqual(idx.slice(0, 2), [100, 107.1], 'within a run the index moves with the value');
  assert.equal(points[2].idx, points[1].idx, 'the switch adds no rise: the new run starts at the old level');
  assert.equal(points[2].brk, true, 'and the line breaks there');
  assert.ok(Math.abs(points[3].idx - points[1].idx * (14400 / 13900)) < 1e-9, 'the new run moves on its own ratio');
  assert.deepEqual(switches, [{ date: '2026-05-28', from: 'unknown', to: null, before: 3000, after: 13900 }]);
  // Listener gauges carry no source and never switch; identical readings across a switch draw through.
  assert.equal(chainedIndex([{ date: '2026-01-01', value: 5 }, { date: '2026-02-01', value: 50 }]).switches.length, 0);
  const same = chainedIndex([{ date: '2026-01-01', value: 10, source: 'unknown' }, { date: '2026-01-02', value: 10, source: null }]);
  assert.equal(same.points[1].brk, false);
});

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the Summary list / Growth chart (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('audR · a mid-span source switch never draws as a continuous rise, and carries a ↻ mark')
