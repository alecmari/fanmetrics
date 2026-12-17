'use strict';

// opt-u4-today-briefing.test.js — optimize-16 Unit U4 (Today), 2026-09-24.
//
// Pins the Today briefing pass:
//   item 4   the header's three status pills collapse into ONE health control
//   item 8   the lead "What changed" strip; the Quiet row; Alerts' one-line empty
//   item 9   digest: low-signal families de-emphasised + ordered last, top-3 list
//   item 10  movers: never difference two readings from different follower sources
//   item 11  signals: rows whose window closed > 30 days before the dataset age out
//   item 12  the new-goal sheet renders the existing write-flow's controls
//   item 13  trends: lines are indexed (100 at window start), table stays raw

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) { return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel); }

// ── item 10 · like-for-like differencing ────────────────────────────────────

test('sameSourceSpan: an og_likes → exact switch with one exact reading is NOT a measurable change', async () => {
  const { sameSourceSpan } = await import(rendererUrl('screens/today/source-span.js'));
  const span = sameSourceSpan([
    { date: '2026-08-31', value: 13532, source: 'og_likes' },
    { date: '2026-09-14', value: 13520, source: 'og_likes' },
    { date: '2026-09-21', value: 15845, source: 'exact' },
  ]);
  assert.equal(span.ok, false, 'one exact reading has nothing like-for-like to subtract from');
  assert.equal(span.changed, true, 'the switch is reported, not hidden');
});

test('sameSourceSpan: differences only readings that share the latest reading’s source', async () => {
  const { sameSourceSpan } = await import(rendererUrl('screens/today/source-span.js'));
  // 2026-09-25 optimize-16 w0bi: the rule is the source FAMILY (orchestrator
  // decision; DATA-BLUEPRINT F1): untagged and 'exact' are one instrument, so
  // the switch this test pins is a real one ('rounded' → 'exact').
  const span = sameSourceSpan([
    { date: '2026-07-01', value: 900, source: 'rounded' },
    { date: '2026-08-11', value: 1000, source: 'exact' },
    { date: '2026-09-21', value: 1100, source: 'exact' },
  ]);
  assert.equal(span.ok, true);
  assert.equal(span.changed, true);
  assert.equal(span.from.date, '2026-08-11');
  assert.equal(span.to.value - span.from.value, 100);
  // Stamping began is not a source change: untagged → 'exact' is one family.
  const stamped = sameSourceSpan([
    { date: '2026-07-01', value: 900, source: null },
    { date: '2026-08-11', value: 1000, source: 'exact' },
    { date: '2026-09-21', value: 1100, source: 'exact' },
  ]);
  assert.equal(stamped.changed, false);
  assert.equal(stamped.from.date, '2026-07-01');
});

test('sameSourceSpan: a series with no provenance field is compared exactly as before', async () => {
  const { sameSourceSpan, withSources } = await import(rendererUrl('screens/today/source-span.js'));
  const pts = [{ date: '2026-09-01', value: 1 }, { date: '2026-09-02', value: 3 }];
  const span = sameSourceSpan(withSources(pts, [{ date: '2026-09-01', value: 1 }]));
  assert.equal(span.ok, true);
  assert.equal(span.changed, false);
  assert.equal(span.pts.length, 2);
});

test('top-movers (accounts): a source switch is excluded and counted, never ranked as growth', async () => {
  await import(rendererUrl('screens/today/widgets/top-movers.js'));
  const { getWidget } = await import(rendererUrl('screens/today/board.js'));
  const def = getWidget('top-movers');
  const fb = {
    platformKey: 'facebook', basePlatform: 'facebook', label: 'Facebook',
    points: [{ date: '2026-09-14', value: 13520 }, { date: '2026-09-21', value: 15845 }],
    followerSeries: { points: [
      { date: '2026-09-14', value: 13520, source: 'og_likes' },
      { date: '2026-09-21', value: 15845, source: 'exact' },
    ] },
  };
  const tt = {
    platformKey: 'tiktok', basePlatform: 'tiktok', label: 'TikTok',
    points: [{ date: '2026-09-14', value: 500 }, { date: '2026-09-21', value: 540 }],
    followerSeries: { points: [
      { date: '2026-09-14', value: 500, source: 'exact' },
      { date: '2026-09-21', value: 540, source: 'exact' },
    ] },
  };
  const html = def.render({ scope: 'accounts', window: '30', style: 'ranks' },
    { iid: 'top-movers#1', tpl: 'top-movers', size: '2x2', cfg: {} }, { platforms: [fb, tt] });
  assert.ok(!/2,325/.test(html), 'the +2,325 instrument change is not ranked');
  assert.match(html, /\+40/);
  assert.match(html, /1 account left out · source changed/);
});

// ── item 11 · signals age out ───────────────────────────────────────────────

// ── item 8 · the quiet row ──────────────────────────────────────────────────

test('quietStatementOf: a bare statement is quiet; loading, errors and anything with a control are not', async () => {
  const { quietStatementOf } = await import(rendererUrl('screens/today/board.js'));
  const { noData, neverConfiguredState, loadingState, sectionErrorState } = await import(rendererUrl('components/absence.js'));
  assert.equal(quietStatementOf(noData('No release is selected.', 'why', { size: '2x1' })), 'No release is selected.');
  assert.equal(quietStatementOf(noData('Nothing here.', 'A long reason.', {})), 'Nothing here.');
  assert.ok(quietStatementOf(neverConfiguredState({ statement: 'Never set up.', size: '2x1' })));
  assert.equal(quietStatementOf(loadingState({ size: '2x1' })), null);
  assert.equal(quietStatementOf(sectionErrorState({ size: '2x1', why: 'x' })), null);
  assert.equal(quietStatementOf('<div class="nodata"><div class="nt">x</div></div><button data-action="y">go</button>'), null);
  assert.equal(quietStatementOf('<div class="kv">12</div>'), null);
});

test('renderBoardHTML: view mode folds quiet cards into ONE row; edit mode keeps every card', async () => {
  const board = await import(rendererUrl('screens/today/board.js'));
  const { noData } = await import(rendererUrl('components/absence.js'));
  board.registerWidget('opt-u4-empty', {
    title: 'Empty one', sizes: ['2x1'], render: () => noData('Nothing to show <yet>.', 'why', { size: '2x1' }),
  });
  board.registerWidget('opt-u4-full', {
    title: 'Full one', sizes: ['2x1'], render: () => '<div class="kv">42</div>',
  });
  const items = [
    { iid: 'opt-u4-empty#1', tpl: 'opt-u4-empty', size: '2x1', cfg: {} },
    { iid: 'opt-u4-full#2', tpl: 'opt-u4-full', size: '2x1', cfg: {} },
  ];
  const { pack } = await import(rendererUrl('screens/today/pack.js'));
  const view = board.renderBoardHTML(items, pack(items, 4), { editing: false, cols: 4, data: {} });
  assert.equal((view.match(/class="wcard" data-wid="/g) || []).length, 1);
  assert.match(view, /class="wcard wquiet" data-avail="quiet"/);
  assert.match(view, /<span class="quiet-name">Empty one<\/span>/);
  assert.ok(!/Nothing to show <yet>/.test(view), 'the statement stays escaped in the quiet row');
  const edit = board.renderBoardHTML(items, pack(items, 4), { editing: true, cols: 4, data: {} });
  assert.equal((edit.match(/class="wcard" data-wid="/g) || []).length, 2, 'Customize still sees every card');
  assert.ok(!/wquiet/.test(edit));
});

// ── item 9 · digest ─────────────────────────────────────────────────────────

test('findings-adapter passFamilies: top 3 most recent + "more", and the low flag', async () => {
  // 2026-09-25 optimize-16 w0: the fixture used four capture gaps on ONE
  // platform. Gaps now fold per capture LANE (one subject) and the digest
  // counts only the last 7 days of captures when no last-look stamp exists, so
  // the top-3 mechanism is pinned on four rate outliers on four songs, all
  // inside the 7-day window.
  const A = await import(rendererUrl('adapters/findings-adapter.js'));
  const mk = (i, end) => ({
    detectorId: 'mad-rate-outlier', entity: 'Song ' + i, metric: 'streams:spotify', platform: 'spotify',
    direction: 'up', window: { start: '2026-09-01', end }, evidence: [], presentedTier: 'badge',
  });
  const vm = { read: true, findings: [mk(1, '2026-09-05'), mk(2, '2026-09-08'), mk(3, '2026-09-06'), mk(4, '2026-09-10')] };
  const [fam] = A.passFamilies(vm);
  assert.equal(fam.n, 4);
  assert.equal(fam.low, true);
  assert.equal(fam.top.length, 3);
  assert.match(fam.top[0], /Song 4/);
  assert.equal(fam.more, 1);
  assert.match(fam.t, /in the last 7 days of captures$/);
  const rows = A.badgeTierRows({ read: true, findings: [{ ...mk(9, '2026-07-08'), presentedTier: 'badge' }] });
  assert.equal(rows[0].windowEnd, '2026-07-08');
});

// ── item 4 · the health control ─────────────────────────────────────────────

test('healthPillHTML: one control; worst facet decides the dot; detail is behind data-pop="health"', async () => {
  const { healthPillHTML } = await import(rendererUrl('screens/today/view.js'));
  const quiet = healthPillHTML({ findings: { tierGraded: true, passRan: true }, advisory: { days: 0 } });
  assert.match(quiet, /data-action="pop" data-pop="health"/);
  assert.match(quiet, /hpill--neutral/, 'an unreachable integrity lane is unknown, never "ok"');
  assert.match(quiet, /2 of 3 checks OK/);
  const gap = healthPillHTML({ findings: { tierGraded: true, passRan: true }, advisory: { days: 4 } });
  assert.match(gap, /hpill--warn/);
  assert.match(gap, /No capture on this Mac · 4d/);
});

test('boardKickerText writes "UTC"', async () => {
  const { boardKickerText } = await import(rendererUrl('screens/today/view.js'));
  assert.match(boardKickerText({ datasetDate: '2026-09-21', workspaceName: 'Elias Thorne' }), /2026-09-21 UTC/);
});

// ── item 12 · new-goal sheet ────────────────────────────────────────────────

test('goalSheetHTML: closed → nothing; open → the existing write-flow controls, escaped', async () => {
  const { goalSheetHTML } = await import(rendererUrl('screens/today/goal-form.js'));
  assert.equal(goalSheetHTML({ goalFormOpen: false }), '');
  const html = goalSheetHTML({
    goalFormOpen: true, goalFormType: 'metric_target',
    goalFormDraft: { title: '<img src=x>', metricKey: 'followers' }, goalFormError: 'Pick a <deadline>', goalFormBusy: false,
  });
  for (const act of ['goal-form-field', 'goal-form-submit', 'goal-create-cancel']) {
    assert.ok(html.includes('data-action="' + act + '"'), act + ' is emitted');
  }
  assert.ok(html.includes('name="type"') && html.includes('name="deadline"') && html.includes('name="metricKey"'));
  assert.ok(!html.includes('<img src=x>'), 'draft values are escaped');
  assert.ok(html.includes('Pick a &lt;deadline&gt;'));
  assert.ok(!/\son[a-z]+=/i.test(html), 'no inline handlers');
});

test('goal-tracker lends the Quiet row its New goal door', async () => {
  await import(rendererUrl('screens/today/widgets/goal-tracker.js'));
  const { getWidget } = await import(rendererUrl('screens/today/board.js'));
  assert.match(getWidget('goal-tracker').quietAction(), /data-action="goal-create-open"/);
});

// ── item 8 · What changed ───────────────────────────────────────────────────

test('what-changed: one movement per family; a source switch is not a follower movement', async () => {
  const W = await import(rendererUrl('screens/today/what-changed.js'));
  const s = W.pickStreams({ releases: [
    { title: 'A', weekAbs: 120, weekAnchorDate: '2026-09-14', spark: [1, 2, 3] },
    { title: 'B', weekAbs: -400, weekAnchorDate: '2026-09-14', spark: [] },
    { title: 'C', weekAbs: null },
  ] });
  assert.equal(s.what, 'B');
  const f = W.pickFollowers({ platforms: [{
    platformKey: 'facebook', label: 'Facebook',
    points: [{ date: '2026-09-14', value: 13520 }, { date: '2026-09-21', value: 15845 }],
    followerSeries: { points: [
      { date: '2026-09-14', value: 13520, source: 'og_likes' }, { date: '2026-09-21', value: 15845, source: 'exact' },
    ] },
  }] });
  assert.equal(f, null, 'no like-for-like pair → no follower movement claimed');
  assert.equal(W.pickRiser([]), null);
  const none = W.whatChangedHTML(false, { phase: 'ready', items: [] });
  assert.match(none, /No measured movement in the latest captures\./);
  assert.equal(W.whatChangedHTML(true, { phase: 'ready', items: [] }), '', 'hidden while arranging the board');
  const one = W.whatChangedHTML(false, { phase: 'ready', items: [s] });
  // 2026-09-25 optimize-16 w0r: the shared format kernel now prints a true
  // minus sign (U+2212) for a fall; either sign is the same measured -400.
  assert.match(one, /[-\u2212]400 streams/);
  assert.match(one, /class="wchg-list"/);
  assert.equal(W.sparkSVG([1]), '', 'one value is not a line');
  assert.match(W.sparkSVG([1, 2, 3]), /<polyline points="/);
});

// ── item 13 · indexed trends ────────────────────────────────────────────────

test('metric-chart: lines are indexed to 100 at window start; the table keeps captured figures', async () => {
  const clock = await import(rendererUrl('adapters/_shared/dataset-clock.js'));
  clock.setDatasetDate('2026-09-21');
  try {
    await import(rendererUrl('screens/today/widgets/metric-chart.js'));
    const { getWidget } = await import(rendererUrl('screens/today/board.js'));
    const model = {
      accounts: [
        { id: 'a', plat: 'facebook', handle: 'big', series: [['2026-08-01', 15000], ['2026-09-20', 16500]] },
        { id: 'b', plat: 'tiktok', handle: 'small', series: [['2026-08-01', 200], ['2026-09-20', 260]] },
      ],
      excluded: [],
    };
    const html = getWidget('metric-chart').render({ window: '90', style: 'line', accounts: null },
      { iid: 'metric-chart#7', size: '2x2', cfg: {} }, model);
    assert.match(html, /indexed/);
    assert.ok(!/log scale/.test(html));
    assert.match(html, /\+30\.0%/, 'the small account’s +30% is legible');
    assert.match(html, /16,500/, 'the captured figure survives in the legend/table');
  } finally {
    clock.resetDatasetClock();
  }
});
