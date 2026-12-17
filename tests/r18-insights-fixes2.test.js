'use strict';

// release-18 insights — fix round 2 regressions (critic findings).
//
//   · a dormant or slow account's trend reads calm and real: an absolute floor
//     under the flat band, and a rate printed per month or per year when it is
//     under one a day (never "0 a day … down 100% on … 0 a day");
//   · every kind names its baseline window the same way, and a level whose
//     readings resumed after a gap is named by the days its readings cover;
//   (more below, per finding)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);
const load = (rel) => import(url(rel));

const {
  gaugeTrend, levelTrend, flowTrend, compareAverages, baselineWindow,
} = require('../electron/v2/read-models/_long-trends');

const DAY = 86_400_000;
const ANCHOR = '2026-10-20';
const dayStr = (back) => new Date(Date.parse(`${ANCHOR}T00:00:00Z`) - back * DAY).toISOString().slice(0, 10);

// ── finding 1 · dormant accounts ───────────────────────────────────────────

// +8 followers spread over the year, none in the last 90 days (the critic's probe).
function dormant() {
  const pts = [];
  for (let back = 364; back >= 0; back -= 1) {
    const t = 364 - back;
    pts.push({ date: dayStr(back), value: 100 + Math.min(8, Math.floor(t / 34)) });
  }
  return pts;
}

test('gaugeTrend: a change under the absolute floor is flat (small), whatever its percent', () => {
  const t = gaugeTrend(dormant(), {});
  assert.equal(t.ready, true);
  assert.equal(t.recent.value, 0);
  assert.equal(t.direction, 'flat', 'not "down 100%"');
  assert.equal(t.small, true);
  // A real account well above the floor still reads its direction.
  const pts = [];
  let v = 1000;
  for (let back = 364; back >= 0; back -= 1) { pts.push({ date: dayStr(back), value: Math.round(v) }); v += back < 90 ? 8 : 12; }
  const real = gaugeTrend(pts, {});
  assert.equal(real.direction, 'down');
  assert.equal(real.small, undefined);
});

test('compareAverages: the floor applies with a zero baseline too; no floor keeps the old rule', () => {
  assert.deepEqual(compareAverages(0.05, 0, 5, 0.1), { direction: 'flat', pct: null, small: true });
  assert.deepEqual(compareAverages(0.5, 0, 5, 0.1), { direction: 'up', pct: null });
  assert.deepEqual(compareAverages(0, 0.02, 5, 0.1), { direction: 'flat', pct: -100, small: true });
  assert.deepEqual(compareAverages(0, 0.02, 5), { direction: 'down', pct: -100 });
});

test('flowTrend: one post fewer than usual in 90 days is flat, not "down"', () => {
  // Four posts a year, none in the last 90 days.
  const days = [dayStr(350), dayStr(260), dayStr(170), dayStr(120)];
  const t = flowTrend(days, { anchor: ANCHOR, historyStart: dayStr(364) });
  assert.equal(t.ready, true);
  assert.equal(t.direction, 'flat');
  assert.equal(t.small, true);
});

test('trendSentence: a dormant account reads "no net change … close to … 8 a year", no suggestion', async () => {
  const { trendSentence, trendSuggestion, shapeLongTrends } = await load('adapters/_shared/long-trends.js');
  const m = { ...gaugeTrend(dormant(), {}), metric: 'followers', basePlatform: 'twitter', platformKey: 'twitter', id: 'followers:twitter' };
  const s = trendSentence(m);
  assert.equal(s, 'X followers: no net change over the last 90 days, close to the 365-day average of 8 a year.');
  assert.doesNotMatch(s, /\b0 a day/);
  assert.doesNotMatch(s, /%/);
  assert.equal(trendSuggestion(m), null);
  const rows = shapeLongTrends({ metrics: [m] }).rows;
  assert.equal(rows[0].arrow, '→');
  assert.equal(rows[0].suggestion, null);
});

test('trendSentence: under one a day both figures share a month or year unit; a day stays a day', async () => {
  const { trendSentence, rateUnit } = await load('adapters/_shared/long-trends.js');
  const base = { ready: true, kind: 'gauge', metric: 'followers', basePlatform: 'facebook', platformKey: 'facebook' };
  const slow = { ...base, direction: 'down', pct: -40, recent: { value: 0.3 }, baseline: { value: 0.5, window: 365 } };
  assert.deepEqual(rateUnit(slow), ['a month', 30]);
  assert.equal(trendSentence(slow), 'Facebook followers: 9 a month over the last 90 days, down 40% on the 365-day average of 15 a month.');
  const fast = { ...base, direction: 'up', pct: 12, recent: { value: 14 }, baseline: { value: 12.5, window: 365 } };
  assert.match(trendSentence(fast), /14 a day over the last 90 days, up 12% on the 365-day average of 13 a day\./);
  // Posts: weeks, else months, else years.
  const posts = { ready: true, kind: 'flow', metric: 'posts', direction: 'down', pct: -50, recent: { value: 1 / 60 }, baseline: { value: 1 / 30, window: 365 } };
  assert.deepEqual(rateUnit(posts), ['a month', 30]);
  assert.match(trendSentence(posts), /^Posts: 0\.5 a month over the last 90 days, down 50% on the 365-day average of 1 a month\.$/);
  const none = { ...posts, direction: 'flat', small: true, pct: -100, recent: { value: 0 }, baseline: { value: 4 / 365, window: 365 } };
  assert.equal(trendSentence(none), 'Posts: none over the last 90 days, close to the 365-day average of 4 a year.');
});

test('postsTrendFor: the persona posts row uses the same absolute floor', async () => {
  const { postsTrendFor } = await load('adapters/_shared/long-trends.js');
  const raw = {
    rules: { recentDays: 90, baselineDays: 365, minHistoryDays: 180, flatPct: 5, flatAbs: { gauge: 10, flow: 3, level: 10 } },
    postsByKey: { end: ANCHOR, keys: { a: { first: dayStr(364), recent: 0, year: 4 } } },
  };
  const t = postsTrendFor(raw, ['a']);
  assert.equal(t.direction, 'flat');
  assert.equal(t.small, true);
  raw.postsByKey.keys.a = { first: dayStr(364), recent: 0, year: 40 };
  assert.equal(postsTrendFor(raw, ['a']).direction, 'down');
});

// ── finding 5 · one way to name the baseline ───────────────────────────────

test('baselineWindow: inclusive history capped at 365; a gap names the span its readings cover', () => {
  const a = 20000;
  assert.equal(baselineWindow(a, 364, a - 364), 365, 'a year of daily readings is the 365-day average');
  assert.equal(baselineWindow(a, 700, a - 361), 365, 'weekly readings a few days in are still the 365-day window');
  assert.equal(baselineWindow(a, 196, a - 196), 197);
  assert.equal(baselineWindow(a, 400, a - 99), 100, 'readings resumed 100 days ago after a gap');
});

test('gauge, level and flow name the same history the same way', () => {
  // 197 days of inclusive history ending on the anchor, for every kind.
  const gauge = [];
  const level = [];
  const flow = [];
  for (let back = 196; back >= 0; back -= 1) {
    gauge.push({ date: dayStr(back), value: 1000 + (196 - back) * 3 });
    level.push({ date: dayStr(back), value: back < 90 ? 1100 : 1000 });
    if (back % 2 === 0) flow.push(dayStr(back));
  }
  const g = gaugeTrend(gauge, {});
  const l = levelTrend(level, {});
  const f = flowTrend(flow, { anchor: ANCHOR, historyStart: dayStr(196) });
  assert.equal(g.baseline.window, 197);
  assert.equal(l.baseline.window, 197);
  assert.equal(f.baseline.window, 197);
  // A full year of daily readings: 365, never "364-day".
  const yr = [];
  for (let back = 364; back >= 0; back -= 1) yr.push({ date: dayStr(back), value: 1000 + (364 - back) * 3 });
  assert.equal(gaugeTrend(yr, {}).baseline.window, 365);
});

test('levelTrend: readings that resumed after a long gap are not called the 365-day average', async () => {
  const { trendSentence } = await load('adapters/_shared/long-trends.js');
  const pts = [{ date: dayStr(400), value: 900 }];
  for (let back = 99; back >= 0; back -= 7) pts.push({ date: dayStr(back), value: back < 90 ? 1100 : 1000 });
  pts.push({ date: ANCHOR, value: 1100 });
  const t = levelTrend(pts, {});
  assert.equal(t.ready, true);
  assert.equal(t.baseline.window, 100);
  const s = trendSentence({ ...t, metric: 'monthly_listeners', basePlatform: 'spotify', platformKey: 'spotify' });
  assert.match(s, /the 100-day average/);
  assert.doesNotMatch(s, /365-day/);
});

// ── finding 2 · Content's chart gets its finding headline ──────────────────

function upload(id, handle, readings) {
  return {
    postId: id, pk: 'instagram', handle, publishedAt: '2026-10-01T12:00:00.000Z',
    history: readings.map(([at, views]) => ({ capturedAt: at, views })),
  };
}

test('sinceHeadline: the lead upload\'s own first → latest reading, the period named by age', async () => {
  const S = await load('screens/content/post-since.js');
  const pts = (list) => list.map(([age, v]) => ({ age, v, t: age * DAY, at: '' }));
  const one = S.sinceHeadline([{ u: { p: { handle: 'a' } }, pts: pts([[5 / 24, 1000], [14.2, 1380]]) }], 'views');
  assert.equal(one.headline, 'Views are up 38% from hour 5 to day 14: 1,380');
  assert.equal(one.kicker, 'Since it was posted');
  // Several uploads: the figure is the lead's alone, and says whose it is.
  const two = S.sinceHeadline([
    { u: { p: { handle: 'lead' } }, pts: pts([[0, 200], [1.5, 260]]) },
    { u: { p: { handle: 'other' } }, pts: pts([[0, 9], [3, 99]]) },
  ], 'likes');
  assert.equal(two.headline, 'Likes are up 30% in the first 36 hours: 260 on @lead');
  // No honest base → the plain title.
  assert.equal(S.sinceHeadline([{ u: { p: {} }, pts: pts([[1, 50]]) }], 'views').kicker, null);
  assert.equal(S.sinceHeadline([{ u: { p: {} }, pts: pts([[0, 0], [2, 50]]) }], 'views').kicker, null);
  assert.equal(S.sinceHeadline([], 'views').kicker, null);
});

test('renderSince: the finding sits under the head, the h3 becomes its kicker', async () => {
  const S = await load('screens/content/post-since.js');
  const { BANNED_HEADLINE_WORDS } = await load('adapters/_shared/finding-headline.js');
  const up = upload(7, 'artist', [
    ['2026-10-01T18:00:00.000Z', 1000], ['2026-10-03T12:00:00.000Z', 1200], ['2026-10-15T12:00:00.000Z', 1500],
  ]);
  const html = S.renderSince({ first: up, uploads: [up] }, { status: 'ready', details: new Map() }, {});
  assert.match(html, /class="ctnt-sec ctnt-since ctnt-since--finding"/);
  assert.match(html, /<h3 id="content-since-h">Since it was posted<\/h3>/, 'the h3 stays the section\'s name');
  const m = html.match(/<p class="ins-headline ctnt-since__finding">([^<]+)<\/p>/);
  assert.ok(m, 'finding present');
  assert.equal(m[1], 'Views are up 50% from hour 6 to day 14: 1,500');
  for (const w of BANNED_HEADLINE_WORDS) assert.doesNotMatch(m[1].toLowerCase(), new RegExp(`\\b${w}\\b`));
  // One reading: no finding, the plain head.
  const lone = upload(8, 'artist', [['2026-10-02T12:00:00.000Z', 40]]);
  const plain = S.renderSince({ first: lone, uploads: [lone] }, { status: 'ready', details: new Map() }, {});
  assert.doesNotMatch(plain, /ctnt-since__finding/);
  assert.doesNotMatch(plain, /ctnt-since--finding/);
});

// ── finding 4 · a team edition that lands while Today is open ──────────────

test('editionAppliedMark: moves on an applied edition (base or service), never on a heartbeat or a check', async () => {
  const { editionAppliedMark, normalizeEditionStatus } = await load('adapters/edition-sync-adapter.js');
  const raw = (seq, check, svcSeq) => ({
    role: 'reader',
    heartbeat: { state: 'ok', at: check, beats: 3 },
    receiver: { cursor: 'c', lastCheckAt: check, partitions: { 'org/a1': { appliedSeq: seq, sha256: `h${seq}`, lastCheckAt: check } } },
    serviceEditions: { receiver: { partitions: { 'a1/spotify': { appliedSeq: svcSeq, sha256: `s${svcSeq}`, lastCheckAt: check, lastError: null } } } },
  });
  const a = editionAppliedMark(raw(4, '2026-10-26T09:00:00Z', 7));
  assert.equal(editionAppliedMark(raw(4, '2026-10-26T09:05:00Z', 7)), a, 'a heartbeat/check is not an arrival');
  assert.notEqual(editionAppliedMark(raw(5, '2026-10-26T09:05:00Z', 7)), a, 'a base edition applied');
  assert.notEqual(editionAppliedMark(raw(4, '2026-10-26T09:05:00Z', 8)), a, 'a streaming service edition applied');
  assert.equal(editionAppliedMark(null), '');
  assert.equal(normalizeEditionStatus(raw(4, 'x', 7)).appliedMark, a, 'carried on the normalized status app.js keeps');
});

test('revalidateBoardNow: with Today mounted the settled cards re-read now, last numbers kept; unmounted only marks', async () => {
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
  const store = new Map([[persist.BOARDS_KEY, JSON.stringify({
    v: 1, lv: persist.BOARD_LAYOUT_VERSION, seq: 1, chrome: 'hairline', chromeBy: {},
    boards: { a1: [{ iid: 'saved-investigations#1', tpl: 'saved-investigations', size: '2x1', cfg: {} }] }, mig: [],
  })]]);
  const prior = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const priorDoc = globalThis.document;
  try {
    const handlers = await load('screens/today/handlers.js');
    await load('screens/today/widgets/index.js');
    handlers.initBoard({ artists: [{ id: 'a1', name: 'A' }], activeArtistId: 'a1' });
    const iid = 'saved-investigations#1';
    await handlers.loadWidgetData();
    assert.equal(reads, 1);
    const value = handlers.widgetDataSnapshot()[iid].value;

    // Not on Today: nothing re-reads now, the card is marked for the next route load.
    assert.equal(handlers.revalidateBoardNow(), false);
    assert.equal(handlers.widgetReadingBehind(iid), true);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(reads, 1);
    handlers.beginWidgetData();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(reads, 2);

    // Today mounted: the edition re-reads right away, the last reading on screen meanwhile.
    const board = { innerHTML: '', clientWidth: 1200, dataset: {}, style: { setProperty() {} }, querySelectorAll: () => [], querySelector: () => null, parentNode: null };
    globalThis.document = {
      getElementById: (id) => (id === 'sa-board' ? board : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      documentElement: { clientWidth: 1440 },
      body: { classList: { toggle() {}, add() {}, remove() {}, contains: () => false } },
      addEventListener() {},
      removeEventListener() {},
    };
    let started;
    try { started = handlers.revalidateBoardNow(); } catch (err) { started = err; }
    assert.equal(started, true, `re-read started (${started})`);
    const during = handlers.widgetDataSnapshot()[iid];
    assert.equal(during.phase, 'loading');
    assert.deepEqual(during.last, value);
    assert.match(board.innerHTML, /data-fresh-state="stale"/, 'the card shows its last numbers under the stale marker');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(reads, 3);
  } finally {
    if (prior === undefined) delete globalThis.localStorage; else globalThis.localStorage = prior;
    if (priorDoc === undefined) delete globalThis.document; else globalThis.document = priorDoc;
  }
});

test('app.js: an edition re-reads Today only when the applied mark moved', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const i = src.indexOf('const _onEdition');
  const block = src.slice(i, i + 900);
  assert.match(block, /appliedMark/);
  assert.match(block, /mark !== _appliedMark/);
  assert.match(block, /state\.route === 'today'/);
  assert.match(block, /revalidateBoardNow\(\)/);
});

// ── finding 7 · the stale mark: in the head, in flow, no per-card live region ──

test('widgetHTML: a re-reading card wears "Refreshing" in its head; the body is never covered or announced', async () => {
  const board = await load('screens/today/board.js');
  const tpl = 'r18-stale-probe';
  board.registerWidget(tpl, {
    title: 'Probe', sizes: ['2x1'], defaultSize: '2x1',
    load: async () => ({ n: 1 }),
    render: (cfg, item, v) => `<b class="v">${v ? v.n : 'none'}</b>`,
  });
  const item = { iid: `${tpl}#1`, tpl, size: '2x1', cfg: {} };
  const p = { c: 0, r: 0, w: 2, h: 1 };
  const staleCard = board.widgetHTML(item, p, { data: { [item.iid]: { phase: 'loading', value: null, error: null, token: 2, last: { n: 41 } } } });
  // 1.9 Plan D Today Task 1: the head is the tray's head, ahead of the card's body.
  const head = staleCard.slice(staleCard.indexOf('class="kit-tray__head"'), staleCard.indexOf('class="wbody"'));
  const body = staleCard.slice(staleCard.indexOf('class="wbody"'));
  assert.match(head, /class="ins-stale-mark"[^>]*>.*Refreshing<\/span>/);
  assert.doesNotMatch(body, /ins-stale-mark/, 'nothing sits over the figures');
  assert.match(body, /<b class="v">41<\/b>/, 'the last numbers stay');
  assert.doesNotMatch(staleCard, /role="status"/, 'no per-card live region');
  assert.match(body, /aria-busy="true"/);
  // Settled, or never loaded: no mark.
  const ready = board.widgetHTML(item, p, { data: { [item.iid]: { phase: 'ready', value: { n: 42 }, error: null, token: 3 } } });
  assert.doesNotMatch(ready, /ins-stale/);
  const first = board.widgetHTML(item, p, { data: { [item.iid]: { phase: 'loading', value: null, error: null, token: 1 } } });
  assert.doesNotMatch(first, /ins-stale-mark/);
});

test('the stale mark CSS is in flow (never absolutely positioned over the body)', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles', '26-r18-insights.css'), 'utf8');
  const rule = css.slice(css.indexOf('.ins-stale-mark {'), css.indexOf('}', css.indexOf('.ins-stale-mark {')));
  assert.doesNotMatch(rule, /position:\s*absolute/);
});

// ── finding 6 · the row capsule: reachable words, and a young post looks young ──

test('typicalCapsuleHTML (row): words shown on row keyboard focus; a post under a week old is drawn faded', async () => {
  const { typicalCapsuleHTML } = await load('screens/content/typical-capsule.js');
  const range = { p25: 1200, p50: 2100, p75: 3400, n: 18, weeks: 12, position: 'below', young: true };
  const young = typicalCapsuleHTML({ views: 300, bp: 'instagram', type: 'reel', typicalRange: range });
  assert.match(young, /^<span class="ins-cap ins-cap--row ins-cap--young"/);
  assert.match(young, /<span class="ins-cap__w ins-cap__w--focus" aria-hidden="true">Below its typical range · still collecting views<\/span>/);
  assert.ok(!young.includes('tabindex'), 'still no extra tab stop per row');
  const settled = typicalCapsuleHTML({ views: 300, bp: 'instagram', type: 'reel', typicalRange: { ...range, young: false } });
  assert.doesNotMatch(settled, /ins-cap--young/);
  assert.match(settled, />Below its typical range<\/span>/);
  const css = fs.readFileSync(path.join(ROOT, 'styles', '26-r18-insights.css'), 'utf8');
  assert.match(css, /tr:focus-visible \.ins-cap__w--focus \{ display: inline-block; \}/);
  assert.match(css, /\.ins-cap--young \.ins-cap__dot \{[^}]*opacity/);
});

// ── finding 8 · "Updated …" on the Content grid and table, and the release lanes card ──

test('Content grid/table and the release lanes card carry an "Updated …" line from their own newest reading', async () => {
  const posts = await load('screens/content/posts.js');
  const page = await load('screens/music/release/page.js');
  const { updatedLineHTML } = await load('components/updated-line.js');
  assert.equal(posts.newestCaptureOf([{ capturedAt: '2026-10-24T09:00:00Z' }, { capturedAt: '2026-10-25T08:00:00Z' }, { capturedAt: null }, null]), '2026-10-25T08:00:00Z');
  assert.equal(posts.newestCaptureOf([]), null);
  assert.equal(page.newestLaneDay([{ lastDay: '2026-10-20' }, { lastDay: '2026-10-23' }, { lastDay: null }]), '2026-10-23');
  assert.equal(page.newestLaneDay(null), null);
  assert.match(updatedLineHTML('2026-10-23', { now: '2026-10-25T12:00:00Z', cls: 'rp-updated' }), /class="ins-updated-line rp-updated"/);
  const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  assert.match(src('screens/content/posts.js'), /updatedLineHTML\(newestCaptureOf\(uploads\)/);
  assert.match(src('screens/content/table.js'), /updatedLineHTML\(newestOf\(r\.rows\.map/);
  assert.match(src('screens/music/release/page.js'), /updatedLineHTML\(newestLaneDay\(lanes\)/);
});
