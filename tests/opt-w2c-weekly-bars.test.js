'use strict';

// tests/opt-w2c-weekly-bars.test.js — optimize-16 w2c (2026-09-27), the
// owner-approved "weekly-change bars by default" encoding.
//
// The chart kernel's weekly mode (components/chart-kernel.js weeklyChange,
// renderWeeklyBars, renderWeeklySpark, weeklyHeroText), the per-family switch
// (components/weekly-bars.js), and its adoption on the Roster cells, the
// Audience "Followers over time" panels and the Present Followers slides.
// Real numbers from the read-only clone: Elias Thorne's Instagram gained
// +8,851 in the week to Sep 21 (27,951 → 36,802) against a usual week of
// about +18; his YouTube count is rounded to 3 significant figures, so its
// week reads "≈ +460" and its usual is smaller than YouTube's rounding.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer/social', rel);
const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;
const skipClone = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const NOW = '2026-09-25T15:00:00.000Z';

// Elias Thorne's stored follower readings, Jun 1 – Sep 21 2026 (daily_snapshots
// on the clone; untagged and 'exact' are one live-capture source family).
const IG = [['06-01', 27689], ['06-02', 27677], ['06-03', 27677], ['06-07', 27667], ['06-08', 27664], ['06-09', 27654], ['06-10', 27647], ['06-11', 27655], ['06-12', 27653], ['06-15', 27641], ['06-16', 27642], ['06-17', 27637], ['06-18', 27628], ['06-19', 27614], ['06-21', 27597], ['06-22', 27591], ['06-23', 27586], ['06-24', 27579], ['06-26', 27587], ['06-29', 27562], ['06-30', 27548], ['07-01', 27546], ['07-02', 27544], ['07-05', 27522], ['07-06', 27519], ['07-08', 27497], ['07-09', 27497], ['07-10', 27501], ['07-12', 27502], ['07-13', 27520], ['07-14', 27568], ['07-16', 27645], ['07-20', 27764], ['07-22', 27789], ['07-27', 27831], ['07-28', 27841], ['07-30', 27848], ['08-03', 27852], ['08-05', 27875], ['08-06', 27871], ['08-10', 27885], ['08-11', 27876, 'exact'], ['08-13', 27900, 'exact'], ['08-14', 27939, 'exact'], ['08-18', 27944], ['08-24', 27957, 'exact'], ['08-25', 27958, 'exact'], ['08-31', 27950, 'exact'], ['09-08', 27952, 'exact'], ['09-14', 27951, 'exact'], ['09-21', 36802, 'exact']];
const YT = [['06-01', 6230], ['06-02', 6230], ['06-03', 6230], ['06-07', 6230], ['06-08', 6230], ['06-09', 6230], ['06-10', 6230], ['06-11', 6240], ['06-12', 6240], ['06-15', 6240], ['06-16', 6240], ['06-17', 6240], ['06-18', 6240], ['06-19', 6240], ['06-21', 6240], ['06-22', 6240], ['06-23', 6240], ['06-24', 6240], ['06-26', 6240], ['06-29', 6240], ['06-30', 6240], ['07-01', 6240], ['07-02', 6240], ['07-05', 6240], ['07-06', 6240], ['07-08', 6240], ['07-09', 6240], ['07-10', 6250], ['07-12', 6250], ['07-13', 6250], ['07-14', 6250], ['07-16', 6260], ['07-20', 6260], ['07-22', 6260], ['07-27', 6260], ['07-28', 6260], ['07-30', 6260], ['08-03', 6260], ['08-05', 6260], ['08-06', 6260], ['08-10', 6270], ['08-11', 6270], ['08-13', 6270], ['08-14', 6270], ['08-18', 6270], ['08-25', 6270], ['09-08', 6260], ['09-14', 6260], ['09-21', 6720]];
const pts = (rows) => rows.map(([d, value, source]) => ({ date: '2026-' + d, value, source: source || null }));
const WIN = { from: '2026-06-29', to: '2026-09-21' };

let K; let WB;
test.before(async () => {
  K = await import(url('components/chart-kernel.js'));
  WB = await import(url('components/weekly-bars.js'));
});

const textOf = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('clone numbers: Elias Instagram +8,851 this week against a usual week of about +18', () => {
  const m = K.weeklyChange(pts(IG), { platform: 'instagram', noun: 'followers', window: WIN });
  assert.equal(m.ok, true);
  assert.equal(m.current.from, '2026-09-14');
  assert.equal(m.current.to, '2026-09-21');
  assert.equal(m.current.change, 8851, 'this week is Rule W: 36,802 − 27,951');
  assert.equal(m.current.state, 'week');
  assert.equal(m.usual.ok, true);
  assert.equal(Math.round(m.usual.median), 18);
  assert.equal(m.usual.lo, -7);
  assert.equal(m.usual.hi, 68);
  assert.equal(K.weeklyHeroText(m, { platform: 'instagram' }), '+8,851 this week · a usual week is about +18');
  // The bars chain back week by week from the base; they add up to the
  // running total's change between the first and last reading drawn.
  const first = m.bars[0];
  const sum = m.bars.reduce((n, b) => n + b.change, 0);
  const at = (d) => IG.find((r) => '2026-' + r[0] === d)[1];
  assert.equal(sum, at('2026-09-21') - at(first.from), 'no week is counted twice or skipped');
  for (let i = 1; i < m.bars.length; i += 1) assert.equal(m.bars[i].from, m.bars[i - 1].to, 'contiguous hops');
  assert.ok(m.bars.every((b) => b.state === 'week'), 'every hop is 6–8 days apart');
  assert.match(K.weeklySummary(m), /\+8,851 in the week to Sep 21; a usual week is about \+18 \(the last 8 weeks ran −7 to \+68\)/);
});

test('clone numbers: Elias YouTube is rounded — ≈ on every label, a flat week is "No measurable change", never 0', () => {
  const m = K.weeklyChange(pts(YT), { platform: 'youtube', noun: 'subscribers', rounding: 'sig3', window: WIN });
  assert.equal(m.current.change, 460);
  assert.equal(m.current.approx, true);
  assert.equal(K.weeklyHeroText(m, { platform: 'youtube' }), '≈\u2009+460 this week · a usual week is smaller than YouTube’s rounding (nearest 10)');
  const flat = m.bars.filter((b) => b.unmeasurable);
  assert.ok(flat.length >= 3, 'weeks inside one rounding step');
  assert.ok(flat.every((b) => K.weeklyBarText(b) === 'No measurable change'));
  // The Aug 25 → Sep 8 readings are 14 days apart: a hatched gap, not a bar.
  const gap = m.bars.find((b) => b.state === 'gap');
  assert.deepEqual([gap.from, gap.to, gap.days], ['2026-08-25', '2026-09-08', 14]);
  const html = K.renderWeeklyBars(m, { width: 600 });
  assert.match(html, /class="ck-hole"/, 'the gap is hatched');
  assert.match(html, /≈\u2009\+460/);
  assert.match(html, /class="ck-wk__bar ck-wk__bar--flat/, 'a flat week is a hollow tick');
  assert.match(html, /No capture Aug 25\u2009–\u2009Sep 8 \(14 days\)/);
});

test('renderWeeklyBars: zero line, usual band, this week highlighted, loss colour, labels outside, role=img and View as table', () => {
  const m = K.weeklyChange(pts(IG), { platform: 'instagram', noun: 'followers', window: WIN });
  const html = K.renderWeeklyBars(m, { width: 640, height: 160 });
  assert.match(html, /data-kind="weekly-bars"/);
  assert.match(html, /<svg class="ck-svg"[^>]*role="img" aria-label="Instagram followers, change each week/);
  assert.match(html, /class="ck-wk__band"/);
  assert.match(html, /class="ck-wk__usual"/);
  assert.equal((html.match(/class="ck-wk__bar is-current"/g) || []).length, 1, 'one highlighted bar');
  assert.match(html, /class="ck-wk__bar is-loss" [^>]*fill="var\(--bad\)"/, 'a loss is --bad');
  assert.doesNotMatch(html, /var\(--warn\)/, 'never warning amber');
  assert.match(html, /<details class="ck-table"><summary>View as table<\/summary>/);
  assert.match(html, /<th scope="col">Week<\/th>/);
  assert.match(html, /<td>week to Sep 21<\/td><td class="ck-num">\+8,851<\/td>/);
  // The two gutter labels sit right of the plot (x beyond the last bar).
  // 2026-09-27 optimize-16 figure-first: this Instagram bar (+8,851 vs a
  // usual week of about +18) is exactly the "one bar dwarfs the rest" case,
  // so it also carries a ck-wk__lab--break true-value label centred ON the
  // bar (adaptive-scale cap) — excluded here, this assertion is only about
  // the two GUTTER labels ("this week" + "usual").
  const labs = [...html.matchAll(/<text class="ck-wk__lab ck-wk__lab--(?:cur|usual)" x="([\d.]+)"/g)].map((x) => Number(x[1]));
  const bars = [...html.matchAll(/<rect class="ck-wk__bar[^"]*" x="([\d.]+)" y="[\d.-]+" width="([\d.]+)"/g)].map((x) => Number(x[1]) + Number(x[2]));
  assert.equal(labs.length, 2);
  assert.ok(labs.every((x) => x > Math.max(...bars)), 'labels outside the plot');
});

test('Rule W edges: a missing week is a hatched gap (never a 0 bar); a 9–10 day week is drawn per week and labelled; a switch is never crossed', () => {
  const m = K.weeklyChange([
    { date: '2026-07-05', value: 1000 }, { date: '2026-07-12', value: 1010 }, { date: '2026-07-19', value: 1020 },
    { date: '2026-08-09', value: 1080 }, { date: '2026-08-16', value: 1090 }, { date: '2026-08-26', value: 1110 },
    { date: '2026-09-02', value: 500, source: 'og_likes' }, { date: '2026-09-09', value: 505, source: 'og_likes' },
  ], { platform: 'facebook', window: { from: '2026-07-01', to: '2026-09-09' } });
  const gap = m.bars.find((b) => b.from === '2026-07-19');
  assert.equal(gap.state, 'gap');
  assert.equal(gap.days, 21);
  const long = m.bars.find((b) => b.from === '2026-08-16');
  assert.equal(long.state, 'normalised');
  assert.equal(long.days, 10);
  assert.equal(long.height, 14, 'per week: 20 × 7 / 10');
  assert.equal(K.weeklyBarText(long), '+20 over 10 days (about +14 a week)');
  assert.ok(!m.bars.some((b) => b.from === '2026-08-26' && b.to === '2026-09-02'), 'no bar across the source switch');
  assert.equal(m.switches.length, 1);
  assert.equal(m.switches[0].date, '2026-09-02');
  assert.equal(m.current.change, 5);
  const html = K.renderWeeklyBars(m, { width: 600 });
  assert.doesNotMatch(html, /<rect class="ck-wk__bar[^"]*"[^>]*height="0"/);
  assert.match(html, /class="ck-wk__switch"/);
  assert.match(html, /stroke-dasharray="3 2"/, 'the per-week bar is dashed');
});

test('rolling gauges and rates are refused (the line stays); absent values are never zero', () => {
  const r = K.weeklyChange({ metricKind: 'rolling:28d', points: [{ t: '2026-09-01', v: 10 }, { t: '2026-09-08', v: 12 }] });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not-cumulative');
  assert.match(K.renderWeeklyBars(r), /data-kernel-refused="not-cumulative"/);
  assert.equal(K.renderWeeklySpark(r), '');
  const m = K.weeklyChange([{ date: '2026-09-01', value: 100 }, { date: '2026-09-08', value: null }, { date: '2026-09-15', value: 110 }]);
  assert.equal(m.current.from, '2026-09-01');
  assert.equal(m.current.change, 10);
  assert.equal(m.current.days, 14, 'the null is not a reading: the change spans the two real ones');
  assert.equal(m.current.state, 'gap', 'more than 10 days apart: no bar, never a 0');
  assert.equal(K.weeklyHeroText(m, { usual: false }), '+10 over 14 days (about +5 a week)');
});

test('renderWeeklySpark: bars only, aria-hidden, this week highlighted, and it refuses when this week is not the printed change', () => {
  const m = K.weeklyChange(pts(IG), { platform: 'instagram', window: { from: '2026-06-30', to: '2026-09-21' } });
  const sp = K.renderWeeklySpark(m, { width: 96, height: 28, change: 8851 });
  assert.match(sp, /^<svg class="ck-spark ck-spark--weekly"[^>]*aria-hidden="true"/);
  assert.equal((sp.match(/is-current/g) || []).length, 1);
  assert.match(sp, /class="ck-wk__band"/);
  assert.doesNotMatch(sp, /<text/, 'no axes or labels');
  assert.equal(K.renderWeeklySpark(m, { change: 8850 }), '', 'K15 for bars: the spark ends on the number beside it');
});

test('weekly-bars: bars by default, the choice is remembered per family, storage failures never throw', () => {
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  try {
    assert.equal(WB.weeklyMode('followers'), 'bars');
    assert.equal(WB.setWeeklyMode('followers', 'total'), true);
    assert.equal(WB.weeklyMode('followers'), 'total');
    assert.equal(WB.weeklyMode('streams'), 'bars', 'per family');
    assert.equal(WB.setWeeklyMode('followers', 'pie'), false);
    const t = WB.weeklyToggle('followers', 'total');
    assert.match(t, /data-action="weekly:mode" data-wk-family="followers" data-wk-mode="total" aria-pressed="true">Running total</);
    assert.match(t, /data-wk-mode="bars" aria-pressed="false">Weekly change</);
    const f = WB.weeklyFaces('followers', 'bars', { bars: '<i>b</i>', total: '<i>t</i>' });
    assert.match(f, /<div class="ck-wk-face" data-wk-face="bars"><i>b<\/i><\/div><div class="ck-wk-face" data-wk-face="total" hidden>/);
    assert.match(WB.weeklyFaces('followers', 'bars', { bars: '', total: '<i>t</i>' }), /data-wk-show="total"/, 'no bars → the line');
    globalThis.localStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    assert.equal(WB.weeklyMode('followers'), 'bars');
    assert.equal(WB.setWeeklyMode('followers', 'total'), false);
  } finally {
    globalThis.localStorage = prev;
  }
});

test('the weekly:mode action is registered (delegated, no inline handlers)', async () => {
  const ev = await import(url('core/events.js'));
  assert.ok(ev.hasRegisteredAction('weekly:mode'));
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/components/weekly-bars.js'), 'utf8');
  assert.doesNotMatch(src, /\son[a-z]+=/);
});

test('Present: the Followers hero reads "+8,851 this week · a usual week is about +18" over weekly bars, the bar builds, thumbnails rest', async () => {
  const view = await import(url('screens/present/view.js'));
  const SC = await import(url('components/stage-chart.js'));
  const hero = {
    key: 'social:instagram', accountKey: 'instagram', platform: 'instagram', platformName: 'Instagram', handle: '@eliasthornemax',
    noun: 'followers', valueText: '36,802', delta: { dir: 'up', head: 'Up 8,851 (31.7%)', text: 'Up 8,851 (31.7%) since Sep 14', basis: 'since Sep 14 · 7 days earlier' },
    points: pts(IG).filter((p) => p.date >= '2026-06-29'), gaps: [], endLabel: '36,802 · Sep 21', startLabel: '27,562 · Jun 29',
  };
  const wa = SC.weeklyForAccount(hero);
  assert.equal(wa.heroText, '+8,851 this week · a usual week is about +18');
  assert.equal(wa.endLabel, '+8,851');
  const slide = { kind: 'followers', key: 'followers:Elias Thorne', title: 'Followers · Elias Thorne', headline: 'Accounts under the name Elias Thorne', hero, others: [], windowText: '12 weeks, each account on its own scale' };
  const built = view.renderSlide({ slide }, { index: 0, total: 1, build: true, anim: 'in' });
  const t = textOf(built);
  assert.match(t, /\+8,851 this week · a usual week is about \+18/);
  assert.match(t, /since Sep 14 · 7 days earlier/);
  assert.match(built, /class="pr-chart pr-chart--hero pr-chart--weekly"/);
  assert.match(built, /class="pr-wk-bar is-current is-building"/);
  assert.doesNotMatch(built, /Up 8,851/, 'no duplicate of the week’s change');
  const rest = view.renderSlide({ slide }, { index: 0, total: 1, build: false, anim: 'static' });
  assert.doesNotMatch(rest, /is-building/, 'the resting state for thumbnails and exports');
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/30-present.css'), 'utf8');
  assert.match(css, /\.pr-wk-bar\.is-building \{[^}]*animation: pr-grow/);
  assert.match(css, /--pr-loss: oklch\(from var\(--bad\)/);
});

test('Audience: each Followers-over-time panel carries both faces, bars shown by default, and the section has the switch', async () => {
  const ot = await import(url('screens/explore/audience/over-time.js'));
  const series = { id: 'instagram', label: '@eliasthornemax', noun: 'followers', platform: 'instagram', metricKind: 'level', points: pts(IG).filter((p) => p.date >= WIN.from).map((p) => ({ t: p.date, v: p.value, source: 'captured' })) };
  const panel = { platformKey: 'instagram', series, passport: { compare: null } };
  const html = ot.panelChart(panel, { range: WIN, width: 300, height: 112 });
  assert.match(html, /data-wk-faces="followers" data-wk-show="bars"/);
  assert.match(html, /data-wk-face="bars"><figure class="ck ck--bars ck--weekly"/);
  assert.match(html, /<div class="ck-wk-face" data-wk-face="total" data-wk-pending hidden><\/div>/, 'the line is drawn only when shown');
  assert.match(html, /viewBox="0 0 300 /);
  const line = ot.panelChart(panel, { range: WIN, width: 300, height: 112, mode: 'total' });
  assert.match(line, /data-wk-face="total"><figure class="ck" data-chart-kernel data-kind="line"/);
  assert.match(line, /data-wk-face="bars" data-wk-pending hidden>/);
});

test('clone: the Roster followers cells draw weekly bars by default, with the line one click away in the head', { skip: skipClone }, async () => {
  const M = require('../electron/v2/read-models/workspace-read-model.js');
  const A = await import(url('screens/roster/adapter.js'));
  const V = await import(url('screens/roster/view.js'));
  const db = new DatabaseSync(CLONE, { readOnly: true });
  let b;
  try { b = M.loadRoster(db, { now: NOW }); } finally { db.close(); }
  const vm = A.buildRosterVM({ status: 'ready', block: b, spans: {} });
  V.renderRoster(vm, { collectRole: 'writer' });                    // warm (module JIT)
  const t0 = performance.now();
  const html = V.renderRoster(vm, { collectRole: 'writer' });
  const ms = performance.now() - t0;
  assert.ok(ms < 50, `roster HTML in ${ms.toFixed(1)} ms (< 50, both faces of every spark)`);
  assert.match(html, /<th scope="col" class="rst-th rst-th--followers">[\s\S]*?data-action="weekly:mode"/);
  const maxRow = html.slice(html.indexOf(`data-artist-id="${MAX}"`));
  const ig = maxRow.slice(0, maxRow.indexOf('</li>', maxRow.indexOf('+8,851')));
  assert.match(ig, /<svg class="ck-spark ck-spark--weekly"/, 'the +8,851 row draws its weekly bars');
  assert.match(ig, /data-wk-face="total" hidden><svg class="ck-spark"/, 'and keeps the line one click away');
});

// ── Adaptive scale + broken outlier bar (2026-09-27 optimize-16 figure-first) ─
// A bars > OUTLIER_CAP_RATIO(5)× the next-largest bar gets its own capped,
// broken drawing instead of flattening the usual weeks to hairlines. The
// owner's own example: Elias's Instagram this week (+8,851) against a usual
// week of about ±70.

test('adaptive scale: the +8,851 outlier caps the axis near the usual band and is drawn broken, with its true value always labelled', () => {
  const m = K.weeklyChange(pts(IG), { platform: 'instagram', noun: 'followers', window: WIN });
  const nonCurrent = m.bars.filter((b) => b.state !== 'gap' && !b.current).map((b) => Math.abs(b.height));
  const secondLargest = Math.max(...nonCurrent);
  assert.ok(m.current.change > secondLargest * K.OUTLIER_CAP_RATIO, 'fixture is the dwarfing case the rule targets');
  const html = K.renderWeeklyBars(m, { width: 640, height: 160 });
  // The axis itself must be capped: no y-axis tick anywhere near 8,851 (the
  // usual band and the other weeks would otherwise be crushed to nothing).
  const ticks = [...html.matchAll(/<text x="[\d.]+" y="[\d.]+" text-anchor="end"[^>]*>([\d,]+)<\/text>/g)]
    .map((x) => Number(x[1].replace(/,/g, '')));
  assert.ok(ticks.every((t) => t < 2000), 'no axis tick reaches toward the 8,851 outlier: ' + ticks.join(','));
  // The outlier bar is drawn broken (two diagonal cut marks) and its own
  // rect is CLIPPED at the cap — never as tall as the true value would need.
  assert.match(html, /class="ck-wk__break"/, 'a break mark is drawn on the outlier bar');
  const barRect = [...html.matchAll(/<rect class="ck-wk__bar is-current"[^>]* height="([\d.]+)"/g)][0];
  assert.ok(barRect, 'the current bar still renders as a ck-wk__bar rect');
  assert.ok(Number(barRect[1]) < 160, 'the rect height is clipped well under the full plot height');
  // The rule's whole point: capping the axis never hides the number. The
  // true value +8,851 is printed on the bar itself, in the table, and in the
  // aria description — three independent readers of the honest figure.
  // The "+8,851 this week" annotation prints it; the bar-top label is dropped
  // so the two never overlap. Without the annotation the bar keeps its label.
  assert.doesNotMatch(html, /ck-wk__lab--break/, 'no duplicate bar-top label beside the annotation');
  assert.equal([...html.matchAll(/<text class="ck-wk__lab ck-wk__lab--cur"[^>]*>([^<]+)</g)].map((x) => x[1]).join('|'), '+8,851 this week');
  assert.match(html, /<td>week to Sep 21<\/td><td class="ck-num">\+8,851<\/td>/, 'the table row keeps the true value');
  assert.match(html, /<desc>[^<]*\+8,851[^<]*<\/desc>/, 'the aria description names the true value too');
  assert.match(html, /Broken bar: this week is far bigger than the rest/, 'the footer explains the cap');
});

test('adaptive scale: renderWeeklySpark clips the same outlier and draws a break mark, but stays decorative (no <text>)', () => {
  const m = K.weeklyChange(pts(IG), { platform: 'instagram', window: { from: '2026-06-30', to: '2026-09-21' } });
  const sp = K.renderWeeklySpark(m, { width: 96, height: 28, change: 8851 });
  assert.match(sp, /class="ck-wk__break"/);
  assert.doesNotMatch(sp, /<text/, 'the spark carries no label of its own — the caller prints the true value beside it');
  const barRect = [...sp.matchAll(/<rect class="ck-wk__bar is-current"[^>]* height="([\d.]+)"/g)][0];
  assert.ok(Number(barRect[1]) < 26, 'the spark bar is clipped under the full 28px height');
});

test('adaptive scale: no cap when bars are within 5× of each other — the usual bars keep their real height, no break marks', () => {
  const m = K.weeklyChange([
    { date: '2026-07-05', value: 1000 }, { date: '2026-07-12', value: 1040 },
    { date: '2026-07-19', value: 1090 }, { date: '2026-07-26', value: 1150 },
  ], { platform: 'instagram', window: { from: '2026-07-01', to: '2026-07-26' } });
  const html = K.renderWeeklyBars(m, { width: 500 });
  assert.doesNotMatch(html, /class="ck-wk__break"/, 'nothing dwarfs anything else — no broken bar');
  assert.doesNotMatch(html, /ck-wk__lab--break/);
});

test('adaptive scale: OUTLIER_CAP_RATIO boundary — exactly 5× does not cap, just over 5× does', () => {
  const at5x = [{ date: '2026-08-01', value: 0 }, { date: '2026-08-08', value: 10 }, { date: '2026-08-15', value: 60 }];
  const m5 = K.weeklyChange(at5x, { platform: 'instagram', window: { from: '2026-08-01', to: '2026-08-15' } });
  assert.doesNotMatch(K.renderWeeklyBars(m5, { width: 400 }), /class="ck-wk__break"/, 'exactly 5x is not "more than" the ratio');
  const over5x = [{ date: '2026-08-01', value: 0 }, { date: '2026-08-08', value: 10 }, { date: '2026-08-15', value: 61 }];
  const m6 = K.weeklyChange(over5x, { platform: 'instagram', window: { from: '2026-08-01', to: '2026-08-15' } });
  assert.match(K.renderWeeklyBars(m6, { width: 400 }), /class="ck-wk__break"/, 'just over 5x caps and breaks');
});

test('weekly bars: the current-week value prints once on the chart (annotation), or once on the bar when there is no annotation; ≈ kept', () => {
  const count = (html, needle) => (html.replace(/<(title|desc)>[\s\S]*?<\/\1>/g, '').replace(/<details[\s\S]*?<\/details>/, '').replace(/aria-label="[^"]*"|data-[a-z-]+="[^"]*"/g, '').split(needle).length - 1);
  const ig = K.weeklyChange(pts(IG), { platform: 'instagram', noun: 'followers', window: WIN });
  for (const width of [640, 300]) {
    const a = K.renderWeeklyBars(ig, { width, height: 160, summary: false, footer: false });
    assert.equal(count(a, '+8,851'), 1, 'annotation only, width ' + width);
    assert.match(a, /\+8,851 this week/);
    const b = K.renderWeeklyBars(ig, { width, height: 160, summary: false, footer: false, annotate: false });
    assert.equal(count(b, '+8,851'), 1, 'bar-top label only, width ' + width);
    assert.match(b, /class="ck-wk__lab ck-wk__lab--break"/);
    assert.doesNotMatch(b, /<text[^>]*ck-wk__lab--cur/);
  }
  const yt = K.weeklyChange(pts(YT), { platform: 'youtube', noun: 'subscribers', rounding: 'sig3', window: WIN });
  const ya = K.renderWeeklyBars(yt, { width: 640, height: 160, summary: false, footer: false });
  assert.match(ya, /≈\u2009\+460 this week/);
  assert.equal(count(ya, '+460'), 1);
  const yb = K.renderWeeklyBars(yt, { width: 640, height: 160, summary: false, footer: false, annotate: false });
  assert.equal(count(yb, '+460'), yb.includes('lab--break') ? 1 : 0);
  if (yb.includes('lab--break')) assert.match(yb, /lab--break"[^>]*>≈\u2009\+460</);
});
