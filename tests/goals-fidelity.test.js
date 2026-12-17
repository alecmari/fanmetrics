'use strict';

// goals-fidelity.test.js — Goals, as ported (U-91, W4, U20-SWAP-RECIPE.md).
//
// RETIRED SUBJECT: `screens/today/goals.js`'s `renderGoals` (the briefing
// Today's Goals sub-tab: a full-page section with a "New goal" control, a
// distribution bar + pace marker per row, and an inline creation form) is
// DELETED in the same commit as the briefing→board swap. This file's original
// 14 tests pinned that page. tests/qa-pixel-remediation.test.js already
// recorded the swap's own disposition for the goal CONCEPT (its
// "PX-mid-31" retirement note): the goal-tracker WIDGET
// (screens/today/widgets/goal-tracker.js, U-24) is the direct replacement
// for the progress-bar/pace half of the old page, ownership of its render
// markup, and it had no dedicated test file of its own — this is that file,
// now, at the widget's actual (materially different: a `render(cfg, item,
// data)` CARD body, not a `renderGoals(vm, ctx)` PAGE) shape.
//
// NOT carried over, because there is genuinely nothing to carry it to: the
// old page's inline goal-CREATION FORM (type select + capturability-gated
// platform options) — `handlers.js`'s `actions['goal-create-open'/
// 'goal-form-field'/'goal-form-submit'/'goal-archive']` all survived the
// swap (index.js's header note), but nothing in the current tree RENDERS
// that form onto a page anymore; it is dead dispatch waiting on a UI surface
// (flagged out-of-lane via spawn_task, not invented here).
//
// Covers the widget's real contract: goalCalc's pace/required arithmetic
// (measured, never a forecast), render()'s two sizes (2x1 full card, 1x1
// caption-only), the three honest absent states (not-read-yet / no-paceable-
// goal / no-goal-selected), the fill-width = current/target contract (a
// DIFFERENT quantity than the read model's own baseline-travel `pct`, by
// design — D-U24-9), and the three-tone verdict (ahead/behind/neutral, where
// neutral is a REFUSAL to grade an unmeasurable pace, not a silent default).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) { return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel); }

async function loadGoalTracker() {
  // Side-effect import: registerWidget('goal-tracker', ...) runs at import.
  await import(rendererUrl('screens/today/widgets/goal-tracker.js'));
  const { getWidget } = await import(rendererUrl('screens/today/board.js'));
  return getWidget('goal-tracker');
}

function metricGoal(over = {}) {
  return {
    id: '1', type: 'metric_target', title: 'Hit 20k followers', target: 20000, matched: 14200,
    metricKey: 'followers', platform: 'instagram', windowEnd: '2026-09-01',
    lastDataAt: '2026-07-24', dataGapWarning: null,
    contributingItems: [
      { date: '2026-06-26', value: 12800 }, { date: '2026-07-24', value: 14200 },
    ],
    ...over,
  };
}

// A fresh iid per call — the widget's read cache is keyed by iid, and the
// kicker() tests below deliberately populate it via load(); a shared iid
// would leak that populated read into the "not read yet" test depending on
// declaration order.
let _iidSeq = 0;
function itemFor(size, cfg = {}) { _iidSeq += 1; return { iid: 'goal-tracker#test' + _iidSeq, size, cfg }; }

// ===========================================================================
// render(): the 2x1 full card
// ===========================================================================

test('render 2x1: value/target line, track fill width = current/target (NOT the baseline-travel pct — D-U24-9), pace pair, verdict', async () => {
  const widget = await loadGoalTracker();
  const g = metricGoal();
  const html = widget.render({ goal: '1' }, itemFor('2x1'), { goals: [g] });
  assert.match(html, /<div class="gv">14,200<span class="gvt"> of 20,000<\/span><\/div>/, 'the exact current/target value line');
  // fill = current/target = 14200/20000 = 71.0%
  assert.match(html, /<i style="width:71\.0%">/, 'the bar draws current ÷ target, not the read model\'s own baseline-travel pct');
  assert.match(html, /class="gp"><div class="gpk">actual<\/div>/);
  assert.match(html, /class="gp"><div class="gpk">required<\/div>/);
  assert.match(html, /class="gverdict gvc/, 'a verdict line renders');
});

test('render 2x1: an AHEAD pace tones the verdict "ahead" and states the surplus against the date\'s own required pace', async () => {
  const widget = await loadGoalTracker();
  // actual pace: (14200-12800)/(28/7) = 350/wk. required: (20000-14200)/weeksLeft.
  // windowEnd 2026-08-07, lastDataAt 2026-07-24 -> 14 days -> 2 weeks left ->
  // required = 5800/2 = 2900/wk... too high to be "ahead". Use a reachable target instead.
  const g = metricGoal({ target: 14500, windowEnd: '2026-12-01' }); // remaining=300 over ~19.4 weeks -> required ~15/wk, actual 350/wk -> ahead
  const html = widget.render({ goal: '1' }, itemFor('2x1'), { goals: [g] });
  assert.match(html, /gverdict gvc ahead/);
  assert.match(html, /Ahead by [\d,]+\/wk against what the date needs\./);
});

test('render 2x1: a BEHIND pace tones the verdict "behind" and states the deficit', async () => {
  const widget = await loadGoalTracker();
  const g = metricGoal({ target: 100000, windowEnd: '2026-07-31' }); // huge remaining, days left tiny -> required >> actual
  const html = widget.render({ goal: '1' }, itemFor('2x1'), { goals: [g] });
  assert.match(html, /gverdict gvc behind/);
  assert.match(html, /Behind by [\d,]+\/wk against what the date needs\./);
});

test('render 2x1: fewer than two captures inside the window → the actual-pace slot reads an em-dash, never a fabricated 0/wk (neutral tone)', async () => {
  const widget = await loadGoalTracker();
  const g = metricGoal({ contributingItems: [{ date: '2026-07-24', value: 14200 }] }); // one capture only
  const html = widget.render({ goal: '1' }, itemFor('2x1'), { goals: [g] });
  assert.match(html, /<div class="gpk">actual<\/div><div class="gpv"><span class="nd">—<\/span><\/div>/, 'no measurable pace prints an em-dash, not 0/wk');
  assert.match(html, /gverdict gvc">/, 'unmeasurable pace is neutral — never coloured ahead or behind');
  assert.match(html, /No pace to compare: this goal.s captures do not support one\./);
});

test('render 2x1: a target already passed states so, names the capture it passed at, and needs no pace comparison to be "ahead"', async () => {
  const widget = await loadGoalTracker();
  const g = metricGoal({ target: 10000, matched: 14200 });
  const html = widget.render({ goal: '1' }, itemFor('2x1'), { goals: [g] });
  assert.match(html, /gverdict gvc ahead/, 'a met target is ahead by definition');
  // 2026-09-25 optimize-16 w0b (u06 format kernel): an off-year display date carries a comma ("Jul 24, 2026").
  assert.match(html, /Target already passed at the Jul 24, 2026 capture\./);
  // The bar clamps to 100%, never overshoots past the track.
  assert.match(html, /<i style="width:100\.0%">/);
});

// ===========================================================================
// render(): the 1x1 caption-only card
// ===========================================================================

test('render 1x1: value/target + one caption line (capture date + pct); no pace pair, no verdict', async () => {
  const widget = await loadGoalTracker();
  const g = metricGoal();
  const html = widget.render({ goal: '1' }, itemFor('1x1'), { goals: [g] });
  assert.match(html, /<div class="gv">14,200<span class="gvt"> of 20,000<\/span><\/div>/);
  // 2026-09-25 optimize-16 w0b (u06 format kernel): "Jul 24, 2026" (comma before the year).
  assert.match(html, /<div class="gmark"><span><span class="nd">Jul(&nbsp;| )24,(&nbsp;| )2026<\/span> capture · 71\.0%<\/span><\/div>/);
  assert.ok(!html.includes('gpace'), '1x1 has no room for the pace pair');
  assert.ok(!html.includes('gverdict'), '1x1 has no room for the verdict line');
});

// ===========================================================================
// Honest absent states — the three distinct "nothing to draw" reasons
// ===========================================================================

test('render: this card\'s own read has not landed yet → a typed "not read" absence, never a blank card', async () => {
  const widget = await loadGoalTracker();
  const html = widget.render({ goal: null }, itemFor('2x1'), null); // no `data` handed in, no prior remember()
  assert.match(html, /has not read its goals yet/);
});

test('render: goals exist but none has a measurable target → the workspace-absent typed state, not a silent empty card', async () => {
  const widget = await loadGoalTracker();
  const g = { id: '2', type: 'placement_target', title: 'Land 3 placements', target: 3, matched: 0 };
  const html = widget.render({ goal: null }, itemFor('2x1'), { goals: [g] });
  // At this card size (2x1) the absence envelope is TIGHT — the short statement
  // renders alone; the longer "1 goal is recorded, none targets a captured
  // metric" explanation lives in the .nm line the tight size omits (asserted
  // directly against absentHere/noData's contract, not re-derived here).
  // 1.9 Plan B, Task 18: noData() draws the kit's empty state (the statement is its line).
  assert.match(html, /<p class="kit-empty__line">No goal with a measured target for this workspace in this dataset\.<\/p>/);
});

test('render: no goal chosen and the named cfg.goal id resolves to nothing → "no goal selected", never picks arbitrarily', async () => {
  const widget = await loadGoalTracker();
  // cfg.goal names an id that does not exist among the goals — pickGoal(want) returns null.
  const html = widget.render({ goal: 'nonexistent' }, itemFor('2x1'), { goals: [metricGoal()] });
  assert.match(html, /<p class="kit-empty__line">No goal is selected\.<\/p>/);
});

test('render: no goal chosen → auto-picks the FIRST paceable goal, not an arbitrary/first-of-any goal', async () => {
  const widget = await loadGoalTracker();
  const unpaceable = { id: 'u1', type: 'placement_target', title: 'Land 3', target: 3, matched: 0 };
  const paceable = metricGoal({ id: 'p1', title: 'The paceable one' });
  const html = widget.render({}, itemFor('2x1'), { goals: [unpaceable, paceable] });
  assert.match(html, /<div class="gv">14,200/, 'the auto-picked goal is the paceable one, skipping the unpaceable one ahead of it');
});

// ===========================================================================
// kicker() — the ⓘ header line, and its own honesty disclaimer
// ===========================================================================

test('kicker: names the target + date and always disclaims "not a finding" (this is an owner-set target, never dressed as a detector result)', async () => {
  const widget = await loadGoalTracker();
  const item = itemFor('2x1', { goal: '1' });
  globalThis.window = { api: { v2: { goals: { list: async () => ({ goals: [metricGoal()], capturable: {} }) } } } };
  try {
    await widget.load(item.cfg, { iid: item.iid, accountId: 'artist-1' });
    const text = widget.kicker(item.cfg, item);
    // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k, trailing zeros trimmed).
    // 2026-09-25 optimize-16 w0b (u06 format kernel): compact thousands are uppercase K.
    assert.match(text, /^20K by 2026-09-01 · your goal · not a finding$/, 'the kicker uses the compact form, unlike the exact card body');
  } finally {
    delete globalThis.window;
  }
});

test('kicker: no goal resolves (nothing ever loaded for this card) → the disclaimer alone, no fabricated target figure', async () => {
  const widget = await loadGoalTracker();
  const text = widget.kicker({ goal: null }, itemFor('2x1', { goal: null }));
  assert.strictEqual(text, 'your goal · not a finding');
});
