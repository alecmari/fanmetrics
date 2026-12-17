'use strict';

// release-18 insights — fix round 1 regressions (critic findings).
//
//   · Audience Trends follow the persona filter (accounts, and a posts row
//     rebuilt from the persona's own accounts);
//   · a gauge that flips from gaining to losing prints no percent, and the
//     baseline is named by its window, not the span between readings;
//   · Today: a sync/refresh re-reads data cards with the last numbers kept
//     under the stale marker; the exact-time tooltip is reachable;
//   · "Updated …" on Audience, the release momentum card and Content;
//   · the Today chart headline never truncates its figure and the plot gives
//     back the height the headline takes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);
const load = (rel) => import(url(rel));

const metric = (over) => Object.assign({
  id: 'followers:instagram', metric: 'followers', platformKey: 'instagram', basePlatform: 'instagram',
  label: null, latest: 50000, ready: true, kind: 'gauge', direction: 'up', pct: 12,
  recent: { value: 14, days: 90 }, baseline: { value: 12.5, days: 365 },
}, over);

// ── finding 1 · persona filter ─────────────────────────────────────────────

function rawTrends() {
  return {
    anchor: '2026-10-20',
    rules: { recentDays: 90, baselineDays: 365, minHistoryDays: 180, flatPct: 5 },
    ready: true,
    metrics: [
      metric({ id: 'followers:instagram', platformKey: 'instagram', label: 'A', latest: 900 }),
      metric({ id: 'followers:instagram_2', platformKey: 'instagram_2', label: 'B', latest: 9000 }),
      metric({ id: 'followers:tiktok', platformKey: 'tiktok', basePlatform: 'tiktok', latest: 50 }),
      metric({ id: 'monthly_listeners:spotify', metric: 'monthly_listeners', kind: 'level', platformKey: 'spotify', basePlatform: 'spotify', latest: 4000, direction: 'flat', pct: 1, recent: { value: 4000 }, baseline: { value: 3960, days: 365 } }),
      metric({ id: 'posts:all', metric: 'posts', kind: 'flow', platformKey: null, basePlatform: null, latest: null, direction: 'flat', pct: 0, recent: { value: 0.6, days: 90 }, baseline: { value: 0.6, days: 365 } }),
    ],
    postsByKey: {
      end: '2026-10-20',
      keys: {
        instagram: { first: '2025-01-01', recent: 45, year: 180 },
        instagram_2: { first: '2025-01-01', recent: 9, year: 37 },
      },
    },
  };
}

test('scopeLongTrends: a persona keeps its own accounts, streaming, and its OWN posts row', async () => {
  const { scopeLongTrends, shapeLongTrends } = await load('adapters/_shared/long-trends.js');
  const raw = rawTrends();
  const personaOf = (pk) => ({ instagram: 'A', instagram_2: 'B' })[pk] || null;
  const a = scopeLongTrends(raw, { persona: 'A', personaOf, noPersona: ' none' });
  const ids = a.metrics.map((m) => m.id);
  assert.ok(ids.includes('followers:instagram'));
  assert.ok(!ids.includes('followers:instagram_2'), 'another persona\'s account is never listed');
  assert.ok(!ids.includes('followers:tiktok'), 'an unnamed account belongs to the no-persona bucket');
  assert.ok(ids.includes('monthly_listeners:spotify'), 'streaming is artist-level and stays');
  assert.ok(!ids.includes('posts:all'), 'the artist-wide posts row is never shown as the persona\'s');
  const posts = a.metrics.find((m) => m.metric === 'posts');
  assert.equal(posts.recent.events, 45, 'persona A\'s posts only');
  assert.equal(posts.baseline.events, 180);
  assert.equal(posts.ready, true);
  // 45 in 90 days vs 180 in 365 → 0.5 vs 0.493 a day → flat
  assert.equal(posts.direction, 'flat');

  const none = scopeLongTrends(raw, { persona: ' none', personaOf, noPersona: ' none' });
  assert.deepEqual(none.metrics.map((m) => m.id).sort(), ['followers:tiktok', 'monthly_listeners:spotify']);

  // 'all' is untouched.
  assert.equal(scopeLongTrends(raw, { persona: 'all', personaOf }), raw);
  // Without the per-account counts (an older read model) the posts row is dropped.
  const old = rawTrends();
  delete old.postsByKey;
  assert.ok(!scopeLongTrends(old, { persona: 'A', personaOf, noPersona: ' none' }).metrics.some((m) => m.metric === 'posts'));
  // And the shaped rows read only persona A's things.
  const rows = shapeLongTrends(a).rows.map((r) => r.sentence).join(' | ');
  assert.doesNotMatch(rows, /\(B\)/);
});

test('postsTrendFor: the 180-day rule and a short history use the history that exists', async () => {
  const { postsTrendFor } = await load('adapters/_shared/long-trends.js');
  const raw = rawTrends();
  raw.postsByKey.keys.young = { first: '2026-06-01', recent: 20, year: 30 };
  const young = postsTrendFor(raw, ['young']);
  assert.equal(young.ready, false);
  assert.equal(young.reason, 'short-history');
  raw.postsByKey.keys.mid = { first: '2026-03-01', recent: 30, year: 40 };
  const mid = postsTrendFor(raw, ['mid']);
  assert.equal(mid.ready, true);
  assert.equal(mid.baseline.window, 234, 'Mar 1 → Oct 20 inclusive');
  assert.equal(postsTrendFor(raw, ['nobody']), null);
  assert.equal(postsTrendFor({ metrics: [] }, ['instagram']), null);
});

test('buildAudiencePage: the Trends block follows the persona chip', async () => {
  const { buildAudiencePage, NOPERSONA } = await load('adapters/explore-audience-adapter.js');
  const aud = {
    readings: { unread: true },
    personaMap: { byPlatformKey: { instagram: 'A', instagram_2: 'B' }, names: ['A', 'B'] },
    tiers: { unread: false, byPlatformKey: {}, longTrends: rawTrends() },
  };
  const all = buildAudiencePage(aud, { persona: 'all' }).longTrends.rows.map((r) => r.id);
  assert.ok(all.includes('followers:instagram_2') && all.includes('posts:all'));
  const a = buildAudiencePage(aud, { persona: 'A' }).longTrends.rows.map((r) => r.id);
  assert.ok(!a.includes('followers:instagram_2'));
  assert.ok(!a.includes('posts:all'));
  assert.ok(a.includes('posts:persona'));
  const none = buildAudiencePage(aud, { persona: NOPERSONA }).longTrends.rows.map((r) => r.id);
  assert.ok(none.includes('followers:tiktok') && !none.includes('followers:instagram'));
});

// ── finding 6 · awkward sentences ──────────────────────────────────────────

test('trendSentence: a gain that turned into a loss prints both figures and no percent', async () => {
  const { trendSentence } = await load('adapters/_shared/long-trends.js');
  const { gaugeTrend } = require('../electron/v2/read-models/_long-trends');
  // +1.5/day for 275 days, then −1/day for 90 days (the critic's probe).
  const pts = [];
  let v = 1000;
  for (let i = 0; i <= 365; i += 1) {
    const d = new Date(Date.parse('2025-10-20T00:00:00Z') + i * 86400000).toISOString().slice(0, 10);
    pts.push({ date: d, value: Math.round(v) });
    v += i < 275 ? 1.5 : -1;
  }
  const t = gaugeTrend(pts, {});
  assert.equal(t.direction, 'down');
  assert.ok(t.pct < -100, 'the raw percent is past 100 — exactly what must not be printed');
  const s = trendSentence({ ...metric(), ...t });
  assert.doesNotMatch(s, /%/);
  assert.match(s, /compared with the 365-day average of/);
  assert.match(s, /−1 a day over the last 90 days/);
});

test('trendSentence: the baseline is named by its window (365), not the span between readings', async () => {
  const { trendSentence } = await load('adapters/_shared/long-trends.js');
  const s = trendSentence(metric({ baseline: { value: 12.5, days: 362, window: 365 } }));
  assert.match(s, /the 365-day average/);
  assert.doesNotMatch(s, /362/);
  // A shorter history names the history that exists.
  assert.match(trendSentence(metric({ baseline: { value: 12.5, days: 198, window: 200 } })), /the 200-day average/);
});

// ── finding 3b · a sync or a refresh re-reads data cards, last numbers kept ──

function memoryStorage(seed) {
  const values = new Map(Object.entries(seed || {}));
  return { getItem: (k) => (values.has(k) ? values.get(k) : null), setItem: (k, v) => { values.set(k, String(v)); }, removeItem: (k) => { values.delete(k); } };
}
const tick = () => new Promise((r) => setTimeout(r, 15));

test('Today: a store change or the manual refresh re-reads settled cards on the route load, keeping the last value', async () => {
  let reads = 0;
  globalThis.window = {
    api: {
      v2: {
        workspace: { load: async () => ({ artists: [{ id: 'a1', name: 'A' }], activeArtistId: 'a1' }) },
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
    const { bumpDataEpoch } = await load('core/vm-cache.js');
    await load('screens/today/widgets/index.js');
    handlers.initBoard({ artists: [{ id: 'a1', name: 'A' }], activeArtistId: 'a1' });
    const iid = 'saved-investigations#1';
    await handlers.loadWidgetData();
    assert.equal(reads, 1);
    const value = handlers.widgetDataSnapshot()[iid].value;

    // A route load with nothing changed: no re-read (the lane's old contract).
    handlers.beginWidgetData();
    await tick();
    assert.equal(reads, 1);

    // A click bumps the epoch conservatively — that is not a store change.
    bumpDataEpoch('action');
    assert.equal(handlers.widgetReadingBehind(iid), false);
    handlers.beginWidgetData();
    await tick();
    assert.equal(reads, 1, 'a gesture never re-reads every card');

    // A team sync edition landed: the next route load re-reads, last value kept.
    bumpDataEpoch('sync');
    assert.equal(handlers.widgetReadingBehind(iid), true);
    handlers.beginWidgetData();
    const during = handlers.widgetDataSnapshot()[iid];
    assert.equal(during.phase, 'loading');
    assert.deepEqual(during.last, value, 'the card keeps its last numbers while it re-reads');
    await tick();
    assert.equal(reads, 2);
    assert.equal(handlers.widgetDataSnapshot()[iid].phase, 'ready');
    assert.equal(handlers.widgetReadingBehind(iid), false);

    // A board mutation's sync (no revalidate) never re-reads, even when behind.
    bumpDataEpoch('activity');
    await handlers.loadWidgetData();
    assert.equal(reads, 2);

    // The manual refresh marks every card behind and reloads the route.
    let reloaded = 0;
    handlers.actions['today-refresh'](null, { _rerenderWithLoad: () => { reloaded += 1; handlers.beginWidgetData(); } }, 'click');
    assert.equal(reloaded, 1);
    assert.deepEqual(handlers.widgetDataSnapshot()[iid].last, value);
    await tick();
    assert.equal(reads, 3);
  } finally {
    if (prior === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prior;
  }
});

// ── findings 4 + 7 · the Today chart headline: wraps, and the plot pays for it ──

function accountsModel(n) {
  const plats = ['instagram', 'tiktok', 'youtube', 'facebook', 'twitter', 'instagram'];
  const day = (back) => new Date(Date.parse('2026-10-25T00:00:00Z') - back * 86400000).toISOString().slice(0, 10);
  const accounts = [];
  for (let i = 0; i < n; i += 1) {
    const series = [];
    for (let b = 420; b >= 0; b -= 7) series.push([day(b), (i + 1) * 10000 + (420 - b) * (3 + i)]);
    const key = plats[i] + (i === 5 ? '_2' : '');
    accounts.push({ id: key, platformKey: key, plat: plats[i], handle: `h${i}`, persona: `P${i}`, artist: 'A', src: 'exact', alt: i === 5, series, correctedDates: [] });
  }
  return { accounts, excluded: [], artist: 'A' };
}

test('Today metric chart: the headline costs the plot exactly its own height, so the legend never moves down', async () => {
  const clock = await load('adapters/_shared/dataset-clock.js');
  const mc = await load('screens/today/widgets/metric-chart.js');
  const board = await load('screens/today/board.js');
  clock.resetDatasetClock();
  clock.setDatasetDate('2026-10-25');
  try {
    assert.equal(mc.headlineCut(''), 0);
    assert.equal(mc.headlineCut('x'.repeat(mc.HEADLINE_LINE_CHARS)), 24, 'one line');
    assert.equal(mc.headlineCut('x'.repeat(mc.HEADLINE_LINE_CHARS + 1)), 44, 'a headline that might wrap is paid for as two');
    const def = board.getWidget('metric-chart');
    const model = accountsModel(6);
    const cfg = { window: '365', accounts: model.accounts.map((a) => a.id) };
    const html = def.render(cfg, { iid: 'metric-chart#9', size: '2x2', cfg }, model);
    const head = /<p class="ins-headline"[^>]*>([^<]*)<\/p>/.exec(html);
    assert.ok(head, 'a headline is drawn');
    const vb = /viewBox="0 0 520 (\d+)"/.exec(html);
    assert.equal(Number(vb[1]), 138 - mc.headlineCut(head[1]), 'the plot gives back the headline height');
    // With every drawn account counted, the figure is the sentence's last word —
    // no "across N accounts" tail that a narrow card would cut.
    assert.match(head[1], /: [\d,]+$/);
    assert.ok(head[1].length <= mc.HEADLINE_LINE_CHARS, `"${head[1]}" fits one line`);
    // The strip form never draws a headline and keeps its own geometry.
    const row = def.render(cfg, { iid: 'metric-chart#9', size: 'row', cfg }, model);
    assert.ok(!row.includes('ins-headline'));
    assert.match(row, /viewBox="0 0 1120 44"/);
    // No headline (all captures) → the full 138 plot, as before.
    const all = def.render({ ...cfg, window: 'all' }, { iid: 'metric-chart#9', size: '2x2', cfg }, model);
    assert.match(all, /viewBox="0 0 520 138"/);
  } finally {
    clock.resetDatasetClock();
  }
});

test('CSS: a finding headline wraps (never an ellipsis); the card clamps it at two lines', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles', '26-r18-insights.css'), 'utf8');
  const base = /\.ins-headline \{([^}]*)\}/.exec(css)[1];
  assert.doesNotMatch(base, /nowrap|ellipsis/);
  const card = /\.wbody > \.ins-headline \{([^}]*)\}/.exec(css)[1];
  assert.match(card, /-webkit-line-clamp: 2/);
});

// ── finding 5 · the hover/focus-only footnote ruling stands; its tooltip is reachable ──

test('CSS: Today\'s "Updated …" footnote stays hover/focus-only and takes the pointer while shown', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles', '26-r18-insights.css'), 'utf8');
  assert.doesNotMatch(css, /\.wfresh:has\(\.ins-updated\) \{ opacity: 1; \}/, 'no at-rest override of the footnote ruling');
  assert.match(css, /\.wcard:hover \.wfresh:has\(\.ins-updated\) \{ pointer-events: auto; \}/);
});

// ── finding 3a · "Updated …" beyond the Today board ────────────────────────

test('updatedLineHTML: one quiet line with the exact time on a <time> element; nothing without a time', async () => {
  const { updatedLineHTML, newestOf } = await load('components/updated-line.js');
  const now = Date.parse('2026-10-26T15:00:00Z');
  const html = updatedLineHTML('2026-10-24', { now, cls: 'x' });
  assert.match(html, /^<p class="ins-updated-line x"><time class="ins-updated" datetime="2026-10-24" title="[^"]+">Updated 2 days ago<\/time><\/p>$/);
  assert.equal(updatedLineHTML(null), '');
  assert.equal(updatedLineHTML('nope'), '');
  assert.equal(newestOf(['2026-10-01', null, '2026-10-24T09:00:00Z', '2026-10-24']), '2026-10-24T09:00:00Z');
  assert.equal(newestOf([]), null);
});

test('Audience sections carry "Updated …" from their newest capture (never on a lazy placeholder)', async () => {
  const { sectionFrame } = await load('screens/explore/audience/common.js');
  const now = Date.parse('2026-10-26T15:00:00Z');
  const on = sectionFrame({ id: 'overtime', title: 'Followers over time', body: '<p>x</p>', updated: '2026-10-25', now });
  assert.match(on, /<div class="aud-sec__body"><p>x<\/p><\/div><p class="ins-updated-line aud-sec__updated"><time class="ins-updated" datetime="2026-10-25"[^>]*>Updated yesterday<\/time><\/p><\/section>$/);
  assert.ok(!sectionFrame({ id: 'overtime', title: 't', lazy: true, updated: '2026-10-25', now }).includes('ins-updated'));
  assert.ok(!sectionFrame({ id: 'overtime', title: 't', body: '' }).includes('ins-updated'));
  // Wired in each section that shows captured numbers.
  for (const f of ['over-time.js', 'growing.js', 'who.js', 'arrive.js', 'where.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'screens', 'explore', 'audience', f), 'utf8');
    assert.match(src, /updated: /, `${f} passes its newest capture`);
  }
});

test('Release momentum card and the post page say when their numbers were captured', () => {
  const rel = fs.readFileSync(path.join(ROOT, 'screens', 'music', 'release', 'page.js'), 'utf8');
  assert.match(rel, /updatedLineHTML\(newest, \{ now: m\.today \|\| null, cls: 'rp-updated' \}\)/);
  const post = fs.readFileSync(path.join(ROOT, 'screens', 'content', 'post-page.js'), 'utf8');
  assert.match(post, /updatedLineHTML\(newestOf\(g\.uploads\.map/);
});
