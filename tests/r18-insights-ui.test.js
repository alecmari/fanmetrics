'use strict';

// release-18 insights — the screens.
//
//   · Today's metric chart, Audience's "Followers over time" and the release
//     page's momentum chart lead with a finding-first headline (or keep the
//     plain title when there is not enough data);
//   · Today's cards say "Updated …" and, while a card re-reads, keep its last
//     reading on screen under a quiet stale marker (skeleton only for a card
//     that never loaded) — cleared when the workspace changes;
//   · Audience draws the calm Trends rows only when ready;
//   · Content rows and the post page draw the typical-range capsule.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const load = (rel) => import(url(rel));

// ── Today · metric chart headline ──────────────────────────────────────────

test('chartHeadline: summed captured followers over the named window, accounts that started late left out', async () => {
  const clock = await load('adapters/_shared/dataset-clock.js');
  const { chartHeadline } = await load('screens/today/widgets/metric-chart.js');
  clock.resetDatasetClock();
  clock.setDatasetDate('2026-10-25');
  try {
    const ig = { a: { plat: 'instagram' }, raw: [['2026-09-25', 1000], ['2026-10-10', 1050], ['2026-10-25', 1100]] };
    const tt = { a: { plat: 'tiktok' }, raw: [['2026-09-27', 2000], ['2026-10-25', 2100]] };
    const late = { a: { plat: 'youtube' }, raw: [['2026-10-20', 50000], ['2026-10-25', 50010]] };

    const one = chartHeadline([ig, late], { window: '30' });
    assert.equal(one.headline, 'Instagram followers are up 10% over the last 30 days: 1,100');
    assert.equal(one.kicker, 'Trends');

    const two = chartHeadline([ig, tt, late], { window: '30' });
    assert.equal(two.headline, 'Followers are up 6.7% over the last 30 days: 3,200 across 2 accounts');

    // Not enough data → the plain title, no kicker.
    assert.equal(chartHeadline([late], { window: '30' }).kicker, null);
    assert.equal(chartHeadline([ig], { window: 'all' }).kicker, null, '"all captures" has no one period to name');
    assert.equal(chartHeadline([], { window: '30' }).kicker, null);
    assert.equal(chartHeadline([{ a: { plat: 'instagram' }, raw: [['2026-09-25', 0], ['2026-10-25', 10]] }], { window: '30' }).kicker, null,
      'a zero base has no honest percentage');
  } finally {
    clock.resetDatasetClock();
  }
  assert.equal(chartHeadline([{ a: { plat: 'instagram' }, raw: [['2026-09-25', 1], ['2026-10-25', 2]] }], { window: '30' }).kicker, null,
    'no dataset date → no window → no headline');
});

// ── Audience · Followers over time headline + Trends ───────────────────────

function overTimeModel(panels) {
  return {
    state: 'ok',
    range: { from: '2026-07-28', to: '2026-10-26' },
    groups: [{ kind: 'social', panels }, {
      kind: 'streaming',
      panels: [{ noun: 'followers', window: { ok: true, from: { date: '2026-07-28', n: 1 }, to: { date: '2026-10-26', n: 999 } } }],
    }],
  };
}
const panel = (from, to, over = {}) => Object.assign({
  noun: 'followers',
  window: { ok: true, from: { date: '2026-07-29', n: from }, to: { date: '2026-10-25', n: to } },
}, over);

test('overTimeHeadline: sums measurable social follower panels; streaming and late starters left out', async () => {
  const { overTimeHeadline } = await load('screens/explore/audience/over-time.js');
  const h = overTimeHeadline(overTimeModel([panel(1000, 1100), panel(3000, 3100)]));
  assert.match(h.headline, /^Followers are up 5\.0% since Jul 28(, 2026)?: 4,200 across 2 accounts$/);
  assert.equal(h.kicker, 'Followers over time');

  const late = panel(500, 900, { window: { ok: true, from: { date: '2026-10-01', n: 500 }, to: { date: '2026-10-25', n: 900 } } });
  const one = overTimeHeadline(overTimeModel([panel(1000, 1100), late]));
  assert.match(one.headline, /: 1,100$/, 'a panel first read weeks into the window does not count');

  const rounded = overTimeHeadline(overTimeModel([panel(10000, 12000, { window: { ok: true, rounded: true, from: { date: '2026-07-29', n: 10000 }, to: { date: '2026-10-25', n: 12000 } } })]));
  assert.match(rounded.headline, /: ≈/, 'a platform-rounded figure is marked ≈');

  const skipped = [
    panel(1, 2, { noun: 'subscribers' }),
    panel(1, 2, { window: { ok: false } }),
    panel(1, 2, { window: { ok: true, sourceChanged: true, from: { date: '2026-07-29', n: 1 }, to: { date: '2026-10-25', n: 2 } } }),
  ];
  assert.equal(overTimeHeadline(overTimeModel(skipped)).kicker, null);
  assert.equal(overTimeHeadline({ state: 'empty' }).headline, 'Followers over time');
  assert.equal(overTimeHeadline(null).kicker, null);
});

test('sectionFrame: a finding keeps the h2 (anchor + name) and adds the headline line', async () => {
  const { sectionFrame } = await load('screens/explore/audience/common.js');
  const plain = sectionFrame({ id: 'overtime', title: 'Followers over time', body: 'x' });
  assert.ok(!plain.includes('ins-headline'));
  assert.ok(!plain.includes('aud-sec--finding'));
  const withFinding = sectionFrame({ id: 'overtime', title: 'Followers over time', body: 'x', headline: 'Followers are up 5.0% since Jul 28: <4,200>' });
  assert.match(withFinding, /class="aud-sec aud-sec--finding"/);
  assert.match(withFinding, /<h2 class="aud-sec__t" id="aud-overtime-h" tabindex="-1">Followers over time<\/h2><p class="ins-headline aud-sec__finding">/);
  assert.ok(withFinding.includes('&lt;4,200&gt;'), 'the headline is escaped');
});

test('renderLongTrends: nothing until ready; one ink, arrow shape, a suggestion only on down', async () => {
  const { renderLongTrends } = await load('screens/explore/audience/trends.js');
  const { shapeLongTrends } = await load('adapters/_shared/long-trends.js');
  assert.equal(renderLongTrends(null), '');
  assert.equal(renderLongTrends(shapeLongTrends({ metrics: [{ id: 'x', ready: false, reason: 'short-history' }] })), '');

  const base = { metric: 'followers', platformKey: 'instagram', basePlatform: 'instagram', kind: 'gauge', ready: true, recent: { value: 3 }, baseline: { value: 4, days: 365 } };
  const html = renderLongTrends(shapeLongTrends({
    anchor: '2026-10-25',
    metrics: [
      { ...base, id: 'down', latest: 10, direction: 'down', pct: -25 },
      { ...base, id: 'up', latest: 5, direction: 'up', pct: 33, recent: { value: 4 }, baseline: { value: 3, days: 365 } },
    ],
  }));
  assert.match(html, /data-kind="long-trends"/);
  assert.match(html, /Trends · Last 90 days vs last year/);
  assert.equal((html.match(/<li class="ins-trend"/g) || []).length, 2);
  assert.equal((html.match(/ins-trend__tip/g) || []).length, 1, 'exactly one suggestion, on the down row');
  assert.match(html, /data-trend="down"[^]*↓[^]*One thing to try/);
  assert.ok(!/\b(is-red|red|danger|negative|bad|neg|down-red)\b|--(red|danger|bad|neg|negative)\b|style="[^"]*color/i.test(html.replace(/>[^<]*</g, '><')),
    'no colour judgement in the markup (classes, tokens, inline colour)');
});

// ── Release page · momentum headline ───────────────────────────────────────

test('momentumHeadline: the newest week against the usual week, or the week before; gaps and revisions keep the title', async () => {
  const { momentumHeadline } = await load('screens/music/release/page.js');
  const prev = { state: 'week', perWeek: 1000, change: 1000, from: '2026-10-05', to: '2026-10-12' };
  const cur = { state: 'week', perWeek: 1120, change: 1120, from: '2026-10-12', to: '2026-10-19' };
  const usual = momentumHeadline({ ok: true, current: cur, bars: [prev, cur], usual: { ok: true, median: 1000 }, fmtOpts: {} });
  assert.match(usual.headline, /^Spotify streams are up 12% on a usual week: 1,120 in the week to Oct 19(, 2026)?$/);
  assert.equal(usual.kicker, 'Spotify, week by week');

  const before = momentumHeadline({ ok: true, current: cur, bars: [prev, cur], usual: { ok: false }, fmtOpts: {} });
  assert.match(before.headline, /on the week before: 1,120 in the week to Oct 19/);

  const stretched = { state: 'span', perWeek: 950.4, change: 1901, approx: true, from: '2026-10-05', to: '2026-10-19' };
  const span = momentumHeadline({ ok: true, current: stretched, bars: [prev, stretched], usual: { ok: true, median: 1000 }, fmtOpts: {} });
  assert.match(span.headline, /^Spotify streams are down 5\.0% on a usual week: ≈ ?950 a week, /);

  for (const bad of [
    { ...cur, state: 'gap' }, { ...cur, unmeasurable: true }, { ...cur, revision: true }, { ...cur, perWeek: -5 },
  ]) {
    assert.equal(momentumHeadline({ ok: true, current: bad, bars: [prev, bad], usual: { ok: true, median: 1000 } }).kicker, null);
  }
  assert.equal(momentumHeadline({ ok: true, current: cur, bars: [cur], usual: null }).kicker, null, 'no comparison → title only');
  assert.equal(momentumHeadline(null).headline, 'Spotify, week by week');
});

// ── Today · freshness foot + stale body ────────────────────────────────────

test('freshnessFootHTML: "Updated …" for a capture-dated card, the exact sentence on its title; template statements unchanged', async () => {
  const { freshnessFootHTML, freshTextOf } = await load('screens/today/board.js');
  const now = Date.parse('2026-10-26T17:00:00Z');
  const dated = { stamp: '2026-10-24' };
  const html = freshnessFootHTML(dated, { cfg: {} }, { now });
  assert.ok(html.startsWith('<div class="wfresh">'), 'the foot keeps its exact opening tag');
  assert.match(html, /<span class="ins-updated" title="[^"]+">Updated 2 days ago<\/span>/);
  assert.ok(html.includes(`title="${freshTextOf(dated, { cfg: {} })}"`));

  const local = { stampText: 'Local · not a capture', stamp: '2026-10-24' };
  assert.equal(freshnessFootHTML(local, { cfg: {} }, { now }), '<div class="wfresh">Local · not a capture</div>');
  // No stamp at all: the board's existing honest default statement, unchanged.
  assert.equal(freshnessFootHTML({}, { cfg: {} }, { now }), '<div class="wfresh">Local · not a capture</div>');
  assert.equal(freshnessFootHTML(null, { cfg: {} }, { now }), '');
});

test('renderBody: a re-reading card keeps its last reading under the stale marker; a never-loaded card gets the loading face', async () => {
  const { renderBody, staleBodyHTML } = await load('screens/today/board.js');
  const def = { load: async () => ({ n: 1 }), render: (cfg, item, v) => `<b class="v">${v ? v.n : 'none'}</b>` };
  const item = { iid: 'x#1', tpl: 'x', size: '2x1', cfg: {} };

  const stale = renderBody(def, item, { phase: 'loading', value: null, error: null, token: 2, last: { n: 41 } });
  assert.equal(stale, '<div class="ins-stale" data-fresh-state="stale" aria-busy="true"><b class="v">41</b></div>');
  // Fix round 2: the visible mark lives in the card head (staleMarkHTML), not over the body.
  assert.doesNotMatch(stale, /ins-stale-mark/);

  const first = renderBody(def, item, { phase: 'loading', value: null, error: null, token: 1 });
  assert.ok(!first.includes('ins-stale'), 'a card that never loaded draws the loading face');
  assert.ok(!first.includes('class="v"'));

  const ready = renderBody(def, item, { phase: 'ready', value: { n: 42 }, error: null, token: 2 });
  assert.equal(ready, '<b class="v">42</b>');

  assert.equal(staleBodyHTML(null), '<div class="ins-stale" data-fresh-state="stale" aria-busy="true"></div>');
});

// The handlers lane, driven for real (same harness as
// today-saved-investigation-widget-invalidation.test.js).
function memoryStorage(seed) {
  const values = new Map(Object.entries(seed || {}));
  return { getItem: (k) => (values.has(k) ? values.get(k) : null), setItem: (k, v) => { values.set(k, String(v)); } };
}

test('LAST_READY: an invalidated card re-reads with its last value carried; a workspace switch forgets it', async () => {
  let reads = 0;
  globalThis.window = {
    api: {
      v2: {
        workspace: { load: async () => ({ artists: [{ id: 'a1', name: 'A' }, { id: 'a2', name: 'B' }], activeArtistId: 'a1' }) },
        investigations: {
          list: async () => { reads += 1; return { investigations: [], generatedAt: '2026-10-26T00:00:00.000Z' }; },
        },
      },
    },
  };
  const persist = await load('screens/today/persistence.js');
  const prior = globalThis.localStorage;
  globalThis.localStorage = memoryStorage({
    [persist.BOARDS_KEY]: JSON.stringify({
      v: 1, lv: persist.BOARD_LAYOUT_VERSION, seq: 1, chrome: 'hairline', chromeBy: {},
      boards: { a1: [{ iid: 'saved-investigations#1', tpl: 'saved-investigations', size: '2x1', cfg: {} }] }, mig: [],
    }),
  });
  try {
    const handlers = await load('screens/today/handlers.js');
    await load('screens/today/widgets/index.js');
    handlers.initBoard({ artists: [{ id: 'a1', name: 'A' }, { id: 'a2', name: 'B' }], activeArtistId: 'a1' });
    const iid = 'saved-investigations#1';
    assert.ok(handlers.boardSnapshot().items.some((it) => it.iid === iid));

    // First read: no `last` on the loading envelope (byte-identical to before).
    const firstLoad = handlers.loadWidgetData();
    assert.equal(handlers.widgetDataSnapshot()[iid].phase, 'loading');
    assert.ok(!('last' in handlers.widgetDataSnapshot()[iid]), 'a first read carries no last value');
    await firstLoad;
    const value = handlers.widgetDataSnapshot()[iid].value;
    assert.equal(handlers.widgetDataSnapshot()[iid].phase, 'ready');
    assert.equal(handlers.hasLastReading(iid), true);

    // Same question, newer answer: the envelope is dropped (the existing
    // contract) and the re-read's loading envelope carries the last value.
    assert.equal(handlers.invalidateWidgetsByTemplate(['saved-investigations']), 1);
    assert.equal(handlers.widgetDataSnapshot()[iid], undefined);
    const reload = handlers.loadWidgetData();
    const during = handlers.widgetDataSnapshot()[iid];
    assert.equal(during.phase, 'loading');
    assert.deepEqual(during.last, value, 'the card keeps its last reading while it re-reads');
    await reload;
    assert.equal(handlers.widgetDataSnapshot()[iid].phase, 'ready');
    assert.ok(!('last' in handlers.widgetDataSnapshot()[iid]));
    assert.equal(reads, 2);

    // Another artist: the last reading is forgotten, never shown stale.
    handlers.initBoard({ artists: [{ id: 'a1', name: 'A' }, { id: 'a2', name: 'B' }], activeArtistId: 'a2' });
    assert.equal(handlers.hasLastReading(iid), false);
  } finally {
    if (prior === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prior;
  }
});

// ── Content · typical-range capsule ────────────────────────────────────────

test('typicalCapsuleHTML: drawn only with a range and a views figure; tooltip and position carried; detail adds words and a focus stop', async () => {
  const { typicalCapsuleHTML } = await load('screens/content/typical-capsule.js');
  const range = { p25: 1200, p50: 2100, p75: 3400, n: 18, weeks: 12, position: 'above', young: false };
  assert.equal(typicalCapsuleHTML({ views: 100 }), '');
  assert.equal(typicalCapsuleHTML({ views: null, typicalRange: range }), '');
  assert.equal(typicalCapsuleHTML(null), '');

  const row = typicalCapsuleHTML({ views: 5600, bp: 'instagram', type: 'reel', typicalRange: range });
  assert.match(row, /^<span class="ins-cap ins-cap--row" data-pos="above" role="img" title="Typical range for Instagram reels and shorts: 1,200–3,400 views/);
  assert.ok(!row.includes('tabindex'), 'a table row is already a focus stop');
  assert.match(row, /class="ins-cap__range" style="left:17\.6%;width:32\.4%"/);
  assert.match(row, /class="ins-cap__dot" style="left:82\.4%"/);

  const past = typicalCapsuleHTML({ views: 99999, bp: 'instagram', type: 'reel', typicalRange: range });
  assert.match(past, /ins-cap__dot ins-cap__dot--past" style="left:100%"/);

  const detail = typicalCapsuleHTML({ views: 2000, bp: 'tiktok', type: '', typicalRange: { ...range, position: 'within', young: true } }, { size: 'detail' });
  assert.match(detail, /class="ins-cap ins-cap--detail ins-cap--young"[^>]*tabindex="0"/);
  assert.match(detail, /Inside its typical range · still collecting views<\/span><\/span>$/);
});
