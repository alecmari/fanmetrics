'use strict';

// optimize-16 · w2b2 · u28 (2026-09-25) — PRESENT, the stage (DESIGN-1.6 §5.7).
//
//   running order: single and roster (overview + chapter dividers replacing the
//     cover), the count covers rendered slides, chapter keys, pill position;
//   motion: a press before 70% of the build completes it, after it advances;
//     Reduce Motion never builds; the dissolve renders both slides once;
//   theme: Stage Dark / Stage Light remembered per output display;
//   the stage computes nothing: every string on it is a deck field;
//   stage tokens: the spec's lightness values and the contrast they promise;
//   CSS: no glass, no blur, every size in stage-height units;
//   hidden spans are dropped from follower series (display only).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const css = (f) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', f), 'utf8');

let M; let V; let H; let T; let A; let C;
test.before(async () => {
  M = await import(url('screens/present/model.js'));
  V = await import(url('screens/present/view.js'));
  H = await import(url('screens/present/handlers.js'));
  T = await import(url('screens/present/theme.js'));
  A = await import(url('screens/present/adapter.js'));
  C = await import(url('components/stage-chart.js'));
});

function trendSlide() {
  return {
    key: 'trend', kind: 'trend', title: 'Streaming trend', headline: 'Spotify monthly listeners: 2,558 on Sep 20, vs 2,196 on Sep 12',
    delta: { dir: 'up', text: 'Up 362 (16.5%) since Sep 12 · 8 days earlier', head: 'Up 362 (16.5%)', basis: 'since Sep 12 · 8 days earlier', span: 'over 8 days' },
    unitLine: 'monthly listeners, Spotify · a rolling count Spotify reports · precision not recorded',
    points: [{ date: '2026-08-30', value: 2234 }, { date: '2026-09-06', value: 2258 }, { date: '2026-09-12', value: 2196 }, { date: '2026-09-20', value: 2558 }],
    buildFrom: 2, endLabel: '2,558 · Sep 20', startLabel: '2,234 · Aug 30', rangeText: 'Aug 30 → Sep 20 · 4 weekly readings', gaps: [],
  };
}
function deck(name = 'Elias Thorne') {
  return {
    ok: true, artistName: name, week: { from: '2026-09-15', to: '2026-09-21', days: 7, text: 'Sep 15–21' },
    slides: [
      { key: 'cover', kind: 'cover', title: 'Cover', kicker: 'Weekly sweep', artistName: name, periodText: 'Sep 15–21', sourcesLine: 'Sources through Sep 20–21 · captured Sep 21' },
      trendSlide(),
      { key: 'sources', kind: 'sources', title: 'Sources and limits', standing: ['a', 'b'], notes: [], skipped: [], throughGroups: [] },
    ],
    notes: { trend: ['Spotify monthly listeners: 2,558 on Sep 20.'] },
    roster: { artistName: name, tiles: [{ label: 'Spotify monthly listeners', pctText: '+16.5%', valueText: '2,558', dir: 'up', readings: 'Sep 12 → Sep 20 · 8 days' }], readings: ['Sep 12 → Sep 20 · 8 days'], closing: '8 unusual moves this week.' },
  };
}
const ok = (id, name) => ({ artistId: id, name, result: { state: 'ok', deck: deck(name) } });

test('u28 present: roster mode is an overview, then per artist a divider that REPLACES the cover', () => {
  const o = M.buildRunningOrder({ mode: 'roster', decks: [ok('a', 'Elias Thorne'), ok('b', 'Delia Marsh')] });
  assert.deepEqual(o.slides.map((s) => s.slide.kind), ['roster', 'divider', 'trend', 'sources', 'divider', 'trend', 'sources']);
  assert.equal(o.total, 7, 'the count covers rendered slides only');
  const div = o.slides[1].slide;
  assert.equal(div.index, 1); assert.equal(div.total, 2); assert.equal(div.slideCount, 3);
  assert.equal(M.pillPosition(o, 2), 'Elias Thorne 2/3 · 3/7');
  assert.equal(M.chapterStep(o, 2, 1), 4, '] jumps to the next artist');
  assert.equal(M.chapterStep(o, 5, -1), 4, '[ goes to the start of this chapter first');
  assert.equal(M.chapterStep(o, 4, -1), 1, 'then to the previous chapter');
  const bad = M.buildRunningOrder({ mode: 'roster', decks: [ok('a', 'Elias Thorne'), { artistId: 'b', name: 'Delia Marsh', result: { state: 'error', why: 'Read failed.' } }] });
  assert.equal(bad.slides[bad.slides.length - 1].slide.kind, 'state', 'a failed artist keeps its chapter with a typed state');
});

// 2026-09-25 optimize-16 w2b2 (u28 fix round): the overview used to print each
// deck's own weekly basis side by side (Elias vs Sep 12, Delia vs Sep 13), a
// long not-comparable reason wrapped out of the safe area, and no line said the
// artists' weeks differ. It now applies §4.3's ONE shared base date per metric
// family to each deck's stored readings (deck.roster.series) through the truth
// layer's own sharedBaseDate + weeklyComparison (adapters/_shared/usual.js).
function rosterDeck(name, week, series) {
  const d = deck(name);
  d.week = { from: week[0], to: week[1], days: 7, text: week[2] };
  d.roster = { artistName: name, tiles: [], readings: [], closing: name + ': 1 unusual move this week.', week: { from: week[0], to: week[1] }, series };
  return d;
}
const ML = (points) => ({ role: 'listeners', family: 'spotify_monthly_listeners', label: 'Spotify monthly listeners', platform: 'spotify', opts: { kind: 'rolling', window: '28d' }, points });
const FB = (points) => ({ role: 'social', family: 'followers', label: 'Facebook followers · DeliaMarshMusic', platform: 'facebook', accountKey: 'facebook', opts: { kind: 'audience', rounding: null }, points });

test('u28 present: the roster overview compares each artist over its OWN window, the one its week slide prints (deck-17 P2), and says when weeks differ', () => {
  const max = rosterDeck('Elias Thorne', ['2026-09-15', '2026-09-21', 'Sep 15–21'], [
    ML([{ date: '2026-09-06', value: 2258 }, { date: '2026-09-12', value: 2196 }, { date: '2026-09-20', value: 2558 }]),
  ]);
  const kit = rosterDeck('Delia Marsh', ['2026-09-18', '2026-09-24', 'Sep 18–24'], [
    ML([{ date: '2026-09-12', value: 12991 }, { date: '2026-09-13', value: 12947 }, { date: '2026-09-20', value: 12814 }]),
    FB([{ date: '2026-09-14', value: 7101, source: 'og_likes' }, { date: '2026-09-21', value: 6614, source: 'exact' }, { date: '2026-09-24', value: 6612, source: 'exact' }]),
  ]);
  const o = M.buildRunningOrder({ mode: 'roster', decks: [
    { artistId: 'a', name: 'Elias Thorne', result: { state: 'ok', deck: max } },
    { artistId: 'b', name: 'Delia Marsh', result: { state: 'ok', deck: kit } },
  ] });
  const ov = o.slides[0].slide.overview;
  const [m, k] = ov.rows;
  assert.equal(m.tiles[0].pctText, '+16.5%', '(2,558 − 2,196) / 2,196, Elias\u2019s own latest comparison');
  assert.equal(m.tiles[0].windowText, '8 days');
  assert.equal(k.tiles[0].pctText, '\u22121.0%', 'Delia against her OWN base (Sep 13), not Elias\u2019s date: (12,814 − 12,947) / 12,947');
  assert.equal(k.tiles[0].windowText, '7 days');
  // Delia's Facebook changed measure (page likes → followers) after the base.
  assert.equal(k.tiles[1].state, 'not-comparable');
  assert.equal(k.tiles[1].pctText, 'Measure changed Sep 21');
  assert.equal(m.tiles[1].state, 'missing', 'a family one artist lacks is a quiet tile, never a 0');
  assert.match(ov.spansLine, /^Weeks differ: Elias Thorne Sep 15–21 · Delia Marsh Sep 18–24\./);
  const html = V.renderStage({ order: o, notesFor: () => [] }, { index: 0, theme: 'dark', status: 'ready' }, {});
  assert.match(html, /\+16\.5%/);
  assert.match(html, /Weeks differ/);
  assert.match(html, /Delia Marsh: 1 unusual move this week\./, 'the closing sentence sits behind the info mark');
  assert.ok(!/NaN|undefined/.test(html));
});

test('u28 present: an under-0.1% change prints "under 0.1%" with its count on the sub-line', () => {
  const t = M.rosterTile(ML([{ date: '2026-09-14', value: 878172 }, { date: '2026-09-21', value: 877854 }]), '2026-09-14', 2026);
  assert.equal(t.pctText, 'under 0.1%');
  assert.equal(t.underTenth, true);
  assert.equal(t.subText, '877,854 · \u2212318 · vs Sep 14 · 7 days');
});

test('u28 present: a press before 70% of the build completes it; after, it advances; Reduce Motion never builds', () => {
  // 1.9 Plan B R30: timings come from the five speeds. Under node there is no
  // document, so Standard applies: settle 370, build 600, 70% at 370 + 420.
  const s = { mode: 'single', results: [ok('a', 'Elias Thorne')], index: 1, changedAt: 1000, built: false };
  assert.equal(H.advanceDecision(s, 1000 + 200), 'complete-build', 'during the dissolve');
  assert.equal(H.advanceDecision(s, 1000 + 370 + 419), 'complete-build', 'just before 70% of 600 ms');
  assert.equal(H.advanceDecision(s, 1000 + 370 + 421), 'advance', 'after 70%');
  assert.equal(H.advanceDecision(s, 1000 + 100, { reduced: true }), 'advance');
  s.index = 0;
  assert.equal(H.advanceDecision(s, 1000 + 100), 'advance', 'a slide with no build advances');
  assert.equal(H.BUILD_ADVANCE_AT, 0.7);
});

test('u28 present: the JS timings are the CSS formula on the five speeds (Standard, Calm, Instant)', () => {
  // settle = slow + micro · build = chart · animate window = settle + build + fast
  assert.deepEqual(H.readSpeeds(), { micro: 90, fast: 120, dur: 180, slow: 280, chart: 600 }, 'no document: Standard');
  assert.deepEqual(H.presentTimings(), { settleMs: 370, buildMs: 600, animateWindowMs: 1090 });
  const calm = Object.fromEntries(Object.entries(H.STANDARD_SPEEDS).map(([k, v]) => [k, v * 0.8]));
  const c = H.presentTimings(calm);
  assert.ok(Math.abs(c.settleMs - 296) < 1e-9 && Math.abs(c.buildMs - 480) < 1e-9 && Math.abs(c.animateWindowMs - 872) < 1e-9, JSON.stringify(c));
  assert.deepEqual(H.presentTimings({ micro: 0, fast: 0, dur: 0, slow: 0, chart: 0 }), { settleMs: 0, buildMs: 0, animateWindowMs: 0 }, 'Instant');
  // the press decision follows the timings it is given
  const s = { mode: 'single', results: [ok('a', 'Elias Thorne')], index: 1, changedAt: 0, built: false };
  assert.equal(H.advanceDecision(s, 296 + 480 * 0.7 - 1, { timings: c }), 'complete-build', 'Calm: before 70%');
  assert.equal(H.advanceDecision(s, 296 + 480 * 0.7 + 1, { timings: c }), 'advance', 'Calm: after 70%');
  assert.equal(H.advanceDecision(s, 1, { timings: H.presentTimings({ micro: 0, fast: 0, dur: 0, slow: 0, chart: 0 }) }), 'advance', 'Instant: nothing to complete');
});

test('u28 present: the dissolve draws the outgoing and incoming slides once; the resting render draws one', () => {
  const o = M.buildRunningOrder({ mode: 'single', decks: [ok('a', 'Elias Thorne')] });
  const moving = V.renderStage({ order: o, notesFor: () => [] }, { index: 1, prevIndex: 0, theme: 'dark', status: 'ready' }, { animate: true, build: true });
  assert.equal((moving.match(/class="pr-slide /g) || []).length, 2);
  assert.match(moving, /pr-slide--cover is-out" aria-roledescription="slide"[^>]*aria-hidden="true" inert/);
  assert.match(moving, /pr-slide--trend is-in/);
  assert.match(moving, /pr-line--build is-building/, 'the one build runs on Streaming trend');
  const resting = V.renderStage({ order: o, notesFor: () => [] }, { index: 1, prevIndex: 0, theme: 'dark', status: 'ready' }, { animate: false, build: true });
  assert.equal((resting.match(/class="pr-slide /g) || []).length, 1);
  const reduced = V.renderStage({ order: o, notesFor: () => [] }, { index: 1, prevIndex: 0, theme: 'dark', status: 'ready' }, { animate: true, build: true, reduced: true });
  assert.ok(!/is-building/.test(reduced), 'Reduce Motion: no build');
  assert.match(reduced, /data-reduced="1"/);
});

test('u28 present: the theme is remembered per output display (width × height × DPR)', () => {
  const store = new Map();
  const env = (w, h, dpr) => ({ screen: { width: w, height: h }, devicePixelRatio: dpr, localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) } });
  assert.equal(T.displayKey({ width: 1920, height: 1080 }, 2), '1920x1080@2');
  assert.equal(T.loadStageTheme(env(1920, 1080, 1)), 'dark');
  T.saveStageTheme('light', env(1920, 1080, 1));
  assert.equal(T.loadStageTheme(env(1920, 1080, 1)), 'light', 'the projector remembers Lit room');
  assert.equal(T.loadStageTheme(env(1728, 1117, 2)), 'dark', 'the laptop keeps its own');
  assert.equal(T.loadStageTheme({ screen: {}, localStorage: { getItem() { throw new Error('blocked'); } } }), 'dark', 'a blocked store opens Dark');
  const html = V.renderStage({ order: M.buildRunningOrder({ mode: 'single', decks: [ok('a', 'Elias Thorne')] }), notesFor: () => [] }, { index: 0, theme: 'light', status: 'ready' }, {});
  assert.match(html, /data-pr-theme="light"/);
  assert.match(html, />Lit room</);
});

test('u28 present: the stage chart follows the kernel — joins ≤10 days, hatches and labels gaps, breaks at a switch', () => {
  const plan = C.planLine([{ date: '2026-08-01', value: 10 }, { date: '2026-08-08', value: 11 }, { date: '2026-08-30', value: 12 }, { date: '2026-09-06', value: 13 }], { buildFrom: 2 });
  assert.equal(plan.segments.length, 2);
  assert.equal(plan.gaps.length, 1);
  assert.ok(plan.build, 'the last joined hop is the build');
  const gapped = C.planLine([{ date: '2026-08-01', value: 10 }, { date: '2026-08-30', value: 12 }], { buildFrom: 0 });
  assert.equal(gapped.build, null, 'a build never crosses a gap');
  const sw = C.planLine([{ date: '2026-09-07', value: 13500 }, { date: '2026-09-14', value: 13520 }, { date: '2026-09-21', value: 15845 }], { buildFrom: 1, breakAt: '2026-09-21' });
  assert.equal(sw.segments.length, 2, 'never joined across a source switch');
  assert.equal(sw.build, null, 'and never built across one');
  const html = C.stageLine({ points: [{ date: '2026-08-01', value: 10 }, { date: '2026-08-30', value: 12 }], gapLabels: ['No capture Aug 1 – 30'] });
  assert.match(html, /class="pr-gap"/);
  assert.match(html, /No capture Aug 1 – 30/);
  assert.match(html, /role="img"/);
});

test('u28 present: best-post evidence — two bars from zero above 20×, a range with a tick below', () => {
  const bars = C.stageEvidence({ mode: 'bars', post: 154657, usual: 1136.5, postLabel: 'this video 154,657', usualLabel: 'usual video 1,137', rangeText: 'earlier videos: 184–492,630 views' });
  assert.match(bars, /pr-ev-bar--usual/); assert.match(bars, /pr-ev-bar--post/);
  const range = C.stageEvidence({ mode: 'range', post: 70, usual: 24, lo: 0, hi: 268, postLabel: 'this post 70', usualLabel: 'usual post 24' });
  assert.match(range, /pr-ev-tick/); assert.match(range, /pr-ev-dot/);
  assert.equal(C.stageEvidence({ mode: 'bars', post: null, usual: 3 }), '', 'no figure, no evidence');
  // 2026-09-27 (u28 integration): without peer values the band stays, no peer
  // dot is invented, and the slide says so in plain words.
  const note = 'Each earlier post’s own figure isn’t listed, so the band shows their range, lowest to highest.';
  const r2 = C.stageEvidence({ mode: 'range', post: 70, usual: 24, lo: 0, hi: 268, postLabel: 'this post 70', usualLabel: 'usual post 24', rangeNote: note, rangeMaxText: '268' });
  assert.match(r2, /pr-ev-band/);
  assert.ok(!/pr-ev-peer/.test(r2), 'no fabricated peer dots');
  assert.ok(r2.includes('isn’t listed, so the band shows their range'));
  assert.match(r2, /pr-ev-end--max">268</);
});

test('u28 present: journal notes — Rehearse lists them, the stage shows one opted-in note per chart', async () => {
  const J = await import(url('screens/present/journal.js'));
  assert.equal(J.stageLabel('a'.repeat(50)).length, 40);
  assert.ok(J.stageLabel('a'.repeat(50)).endsWith('…'));
  const deck = { week: { from: '2026-09-15', to: '2026-09-21' }, slides: [trendSlide(), { key: 'geography', kind: 'geography' }] };
  assert.deepEqual(J.slideRange(deck.slides[0], deck), { from: '2026-08-30', to: '2026-09-20' });
  const journal = { read: true, notes: [
    { noteId: 'n1', date: '2026-09-16', label: 'Voice clip went out', initial: 'A' },
    { noteId: 'n2', date: '2026-07-01', label: 'Too early', initial: 'A' },
  ] };
  assert.deepEqual(J.notesInRange(journal, J.slideRange(deck.slides[0], deck)).map((n) => n.noteId), ['n1']);
  assert.deepEqual(J.notesInRange({ read: false, notes: [] }, { from: 'a', to: 'z' }), [], 'unread is never "no notes"');
  // one pin per chart: pinning another note replaces it; pinning it again removes it
  let pins = J.togglePin({}, J.pinScope('a', 'trend'), 'n1');
  pins = J.togglePin(pins, J.pinScope('a', 'trend'), 'n2');
  assert.deepEqual(pins, { 'a|trend': 'n2' });
  assert.deepEqual(J.togglePin(pins, 'a|trend', 'n2'), {});
  const mk = J.markerFor(deck.slides[0], deck, journal, 'n1');
  assert.equal(mk.label, 'Voice clip went out'); assert.equal(mk.initial, 'A');
  assert.equal(J.markerFor(deck.slides[1], deck, journal, 'n1'), null, 'only a chart slide carries a marker');
  assert.equal(J.markerFor(deck.slides[0], deck, journal, 'n2'), null, 'a note outside the chart span is never drawn');
  const failing = await J.loadDeckJournal('a', deck, async () => { throw new Error('x'); });
  assert.deepEqual(failing, { read: false, notes: [] });
  const html = C.stageLine({ points: deck.slides[0].points, label: 'Spotify', marker: mk });
  assert.match(html, /pr-mark-note/);
  assert.ok(html.includes('Voice clip went out'));
});

test('u28 present: hidden spans are dropped from follower series and noted (display only)', () => {
  const d = { ok: true, slides: [{ kind: 'followers', hero: { accountKey: 'facebook_2', points: [{ date: '2025-04-12', value: 1 }, { date: '2026-09-21', value: 2 }] }, others: [] }] };
  const out = A.applyHiddenSpans(d, [{ platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', reason: 'copied_history' }]);
  assert.equal(out.slides[0].hero.points.length, 1);
  assert.match(out.slides[0].hero.hiddenNote, /hidden on charts \(looks copied\)/);
  assert.equal(d.slides[0].hero.points.length, 2, 'the input is untouched');
});

test('u28 present: the stage computes no value — no Math on figures, no number formatting in the view', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/present/view.js'), 'utf8');
  assert.ok(!/toLocaleString|fmtCount|fmtSigned|fmtPct|Intl\.NumberFormat|toFixed/.test(src), 'no number formatting on stage');
  assert.ok(!/passport-format/.test(src));
});

test('u28 present: Stage Dark and Stage Light tokens are exactly the spec’s, and the contrasts hold', () => {
  // the --pr-bg … --pr-hatch declarations moved to 01-tokens.css (raw-value gate, 1.9 Plan B R26)
  const c = css('30-present.css') + css('01-tokens.css');
  for (const [k, v] of [['--pr-bg', 'oklch(.155 .008 255)'], ['--pr-bg-2', 'oklch(.205 .008 255)'], ['--pr-ink', 'oklch(.975'], ['--pr-ink-2', 'oklch(.80'], ['--pr-rule', 'oklch(.52'], ['--pr-hatch', 'oklch(.40']]) {
    assert.ok(c.includes(`${k}: ${v}`), `dark ${k}`);
  }
  for (const [k, v] of [['--pr-bg', 'oklch(.962 .012 85)'], ['--pr-bg-2', 'oklch(.925 .012 85)'], ['--pr-ink', 'oklch(.19'], ['--pr-ink-2', 'oklch(.38'], ['--pr-rule', 'oklch(.56'], ['--pr-hatch', 'oklch(.76']]) {
    assert.ok(c.includes(`${k}: ${v}`), `light ${k}`);
  }
  // Contrast from OKLab lightness (near-neutral greys; chroma ≤ .012 moves it < 1%).
  const Y = (L) => L ** 3;
  const ratio = (a, b) => (Math.max(Y(a), Y(b)) + 0.05) / (Math.min(Y(a), Y(b)) + 0.05);
  assert.ok(ratio(0.80, 0.155) >= 10, 'dark ink-2 ≥ 10:1');
  assert.ok(ratio(0.52, 0.155) >= 3, 'dark rule ≥ 3:1');
  assert.ok(ratio(0.38, 0.962) >= 7, 'light ink-2 ≥ 7:1');
  assert.ok(ratio(0.56, 0.962) >= 3, 'light rule ≥ 3:1');
});

test('u28 present: no glass, no blur; every mark-defining size ≥ 2.7% of stage height, 2.1% only for provenance', () => {
  const c = css('30-present.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/backdrop-filter|data-glass|\blg\b/.test(c));
  const stageCss = c.slice(0, c.indexOf('/* ── Rehearse'));
  const sizes = [...stageCss.matchAll(/([.\w-][^{}]*)\{[^}]*font-size:\s*calc\(([\d.]+)\s*\*\s*var\(--pr-sh\)\)/g)];
  assert.ok(sizes.length > 20);
  for (const [, sel, n] of sizes) {
    const v = Number(n);
    if (v < 2.7) assert.ok(/pr-foot|pr-passport|pr-acct-note|pr-help-foot|pr-pill/.test(sel), `${sel.trim()} is ${v}% — only provenance/count/controls may be under 2.7%`);
  }
  assert.match(c, /--pr-sh: min\(1vh, 0\.5625vw\)/);
  assert.match(c, /--pr-sh: 0\.5625cqw/, 'Rehearse thumbnails use the same maths');
});

test('u28 present: the palette entry and the Reports door both reach Present', async () => {
  const nav = await import(url('core/nav-index.js'));
  const e = nav.COMMAND_ENTRIES.find((x) => x.id === 'cmd-present');
  assert.equal(e.route, 'present');
  assert.equal(e.label, 'Present this week');
  const rail = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/explore/report/view.js'), 'utf8');
  assert.match(rail, /data-action="present-enter"/);
  assert.match(rail, /data-mode="roster"/);
  assert.match(rail, /data-action="present-print-notes"/, 'Print speaker sheet is reachable next to Present');
});

test('u28 present: Rehearse renders thumbnails in the resting state and the auto-seeded notes', () => {
  const s = { mode: 'single', results: [ok('a', 'Elias Thorne')] };
  const order = M.buildRunningOrder({ mode: 'single', decks: s.results });
  const html = V.renderRehearse({ order, notesFor: H.notesFor(s), artistLabel: 'Elias Thorne', weekText: 'Sep 15–21' }, { index: 1, theme: 'dark' }, {});
  assert.equal((html.match(/class="pr-thumb[ "]/g) || []).length, 3);
  assert.ok(!/is-building|is-in"/.test(html), 'thumbnails show the resting state');
  assert.match(html, /Spotify monthly listeners: 2,558 on Sep 20\./);
  const sheet = V.speakerSheetHtml({ order, weekText: 'Sep 15–21', notesFor: H.notesFor(s) }, { title: 'Speaker sheet' });
  assert.match(sheet, /<h2>2\. Streaming trend · Elias Thorne<\/h2>/);
});
