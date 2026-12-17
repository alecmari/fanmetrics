'use strict';

// Phase 2 — goals-adapter logic tests: goalCardVM (pure bar+pace-marker shaping,
// every status/type + the honesty rules) + loadGoalsVM/createGoal/archiveGoal
// (against a stubbed window.api.v2.goals).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'goals-adapter.js'));
}

// A baseline cadence GoalProgressResult (as the engine returns it).
function cadence(over = {}) {
  return {
    id: 1, type: 'content_cadence', title: 'Post 3×/week', target: 3, matched: 2, pct: 2 / 3,
    status: 'behind', dataGapWarning: null, contributingItems: [{ id: 10 }, { id: 11 }],
    trendSince: '2026-06-09', lastDataAt: '2026-06-14', windowUnit: 'week',
    windowAnchor: '2026-06-15', windowStart: '2026-06-09', windowEnd: '2026-06-15',
    elapsedFrac: 1, platform: 'tiktok', marker: '', metricKey: '', ...over,
  };
}

// ── goalCardVM — cadence ─────────────────────────────────────────────────────
test('goalCardVM cadence (behind): honest bar, warn chip, no pace marker, posts link', async () => {
  const { goalCardVM } = await loadAdapter();
  const vm = goalCardVM(cadence());
  assert.equal(vm.hasBar, true);
  assert.ok(Math.abs(vm.barFrac - 2 / 3) < 1e-9, 'bar fills to true pct (never stretch-to-max)');
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (U+2212, one decimal)
  assert.equal(vm.pctLabel, '66.7%');
  assert.equal(vm.statusLabel, 'Behind');
  assert.equal(vm.statusTone, 'warn', 'behind = amber warn, never --bad red');
  assert.equal(vm.statusIcon, 'alert-triangle');
  assert.equal(vm.showPaceMarker, false, 'cadence window is trailing (elapsedFrac 1) → no marker');
  assert.equal(vm.countLabel, '2 of 3 posts');
  assert.equal(vm.typeLabel, 'Cadence');
  assert.equal(vm.metaLine, 'TikTok');
  // 2026-09-30: the never-rendered `contributing` link (action goal-view-items,
  // no handler, no view) was removed from the VM.
  assert.equal(vm.contributing, undefined);
  assert.equal(vm.spark, null, 'cadence has no sparkline');
});

test('goalCardVM cadence (achieved): success chip + check icon, full bar', async () => {
  const { goalCardVM } = await loadAdapter();
  const vm = goalCardVM(cadence({ matched: 3, pct: 1, status: 'achieved' }));
  assert.equal(vm.statusLabel, 'Achieved');
  assert.equal(vm.statusTone, 'success');
  assert.equal(vm.statusIcon, 'check');
  assert.equal(vm.barFrac, 1);
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (U+2212, one decimal)
  assert.equal(vm.pctLabel, '100.0%');
});

test('goalCardVM cadence: #tag in metaLine, caveat passthrough (NULL-dated warning)', async () => {
  const { goalCardVM } = await loadAdapter();
  const vm = goalCardVM(cadence({ marker: '#dreamcatcher', platform: '', dataGapWarning: '11.2% of posts have no date and are excluded' }));
  assert.equal(vm.metaLine, 'All platforms · #dreamcatcher');
  assert.equal(vm.caveat, '11.2% of posts have no date and are excluded');
});

// ── goalCardVM — placement (anti-nag) ────────────────────────────────────────
test('goalCardVM placement (waiting): empty 0-bar, muted chip, anti-nag note, no marker', async () => {
  const { goalCardVM } = await loadAdapter();
  const vm = goalCardVM({
    id: 2, type: 'placement_target', title: 'Land 3 placements', target: 3, matched: 0, pct: 0,
    status: 'no_data', dataGapWarning: null, contributingItems: [], trendSince: null,
    lastDataAt: null, windowUnit: 'deadline', windowAnchor: '2026-08-01',
    windowStart: '2026-06-01', windowEnd: '2026-08-01', elapsedFrac: 0.3, platform: '', metricKey: '',
  });
  assert.equal(vm.hasBar, true, '0 of 3 is a real measured 0 (not a skeleton)');
  assert.equal(vm.barFrac, 0);
  assert.equal(vm.matchedDisplay, '0', 'a genuine captured 0 renders 0');
  assert.equal(vm.countLabel, '0 of 3 placements');
  assert.equal(vm.statusLabel, 'Awaiting acceptances');
  assert.equal(vm.statusTone, 'muted', 'waiting is not a red behind');
  assert.match(vm.stateNote, /confirmed by curators on their own schedule/);
  assert.equal(vm.showPaceMarker, false, 'no pace projection on zero data (trendSince null)');
  assert.equal(vm.contributing, undefined);
});

test('goalCardVM placement (in-window, mid-window): pace marker shows at elapsedFrac', async () => {
  const { goalCardVM } = await loadAdapter();
  const vm = goalCardVM({
    id: 3, type: 'placement_target', title: 'Land 4', target: 4, matched: 1, pct: 0.25,
    status: 'behind', dataGapWarning: null, contributingItems: [{ id: 1 }], trendSince: '2026-06-01',
    lastDataAt: '2026-06-20', windowUnit: 'deadline', windowAnchor: '2026-08-01',
    windowStart: '2026-06-01', windowEnd: '2026-08-01', elapsedFrac: 0.5, platform: '', metricKey: '',
  });
  assert.equal(vm.showPaceMarker, true, 'mid-window (>=25%, <100%) with trendSince → marker');
  assert.ok(Math.abs(vm.paceFrac - 0.5) < 1e-9, 'marker at elapsedFrac');
  assert.equal(vm.contributing, undefined);
});

// ── goalCardVM — metric ──────────────────────────────────────────────────────
test('goalCardVM metric (fresh): travel-pct bar, sparkline, pace marker', async () => {
  const { goalCardVM } = await loadAdapter();
  const vm = goalCardVM({
    id: 4, type: 'metric_target', title: 'Grow to 3k', target: 3000, matched: 2900, pct: 124 / 224,
    status: 'on_track', dataGapWarning: null,
    contributingItems: [{ date: '2026-06-05', value: 2800 }, { date: '2026-06-10', value: 2850 }, { date: '2026-06-14', value: 2900 }],
    trendSince: '2026-06-01', lastDataAt: '2026-06-14', windowUnit: 'deadline', windowAnchor: '2026-07-31',
    windowStart: '2026-06-01', windowEnd: '2026-07-31', elapsedFrac: 0.4, platform: 'spotify', metricKey: 'monthly_listeners',
    baselineValue: 2776,
  });
  assert.ok(Math.abs(vm.barFrac - 124 / 224) < 1e-9, 'bar = baseline-travel pct, not absolute level');
  assert.ok(vm.barFrac < 0.6, 'not the misleading 2900/3000 ≈ 0.97');
  assert.deepEqual(vm.spark, [2800, 2850, 2900], 'sparkline from >=3 snapshot points');
  // W-INT-2 (G1): sparkDates is the SAME filter's date, index-aligned with
  // spark, so the view can feed real per-point dates into sparkline()'s
  // labels option (the chart's INSPECT target needs a real data-cl per hit).
  assert.deepEqual(vm.sparkDates, ['2026-06-05', '2026-06-10', '2026-06-14'], 'sparkDates stays index-aligned with spark');
  assert.equal(vm.metaLine, 'Spotify · monthly listeners');
  // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k, 2dp at M/B, trailing zeros trimmed).
  // 2026-09-25 optimize-16 w0b (u06 format kernel): compact thousands are uppercase K.
  assert.equal(vm.matchedDisplay, '2.9K');
  assert.equal(vm.showPaceMarker, true);
  assert.equal(vm.contributing, undefined, 'no posts/placements link on any goal (sparkline instead)');
});

test('goalCardVM metric (stale): bar still shows travel, no marker, "Last data" caveat, no spark', async () => {
  const { goalCardVM } = await loadAdapter();
  const vm = goalCardVM({
    id: 5, type: 'metric_target', title: 'Grow to 3k', target: 3000, matched: 2900, pct: 124 / 224,
    status: 'no_data', dataGapWarning: 'Last data 20 days ago', contributingItems: null,
    trendSince: null, lastDataAt: '2026-05-26', windowUnit: 'deadline', windowAnchor: '2026-07-31',
    windowStart: '2026-06-01', windowEnd: '2026-07-31', elapsedFrac: 0.4, platform: 'spotify', metricKey: 'monthly_listeners',
    baselineValue: 2776,
  });
  assert.equal(vm.hasBar, true, 'stale still shows level-to-date travel bar');
  assert.equal(vm.showPaceMarker, false, 'refuse pace on stale data');
  assert.equal(vm.caveat, 'Last data 20 days ago');
  assert.equal(vm.spark, null, 'no sparkline when contributingItems is null');
  assert.equal(vm.sparkDates, null, 'sparkDates stays null in lockstep with spark — never a dates array with no values');
});

test('goalCardVM metric (no snapshot): null pct → skeleton, "—" matched', async () => {
  const { goalCardVM } = await loadAdapter();
  const vm = goalCardVM({
    id: 6, type: 'metric_target', title: 'Grow', target: 3000, matched: null, pct: null,
    status: 'no_data', dataGapWarning: 'No snapshot captured for this metric yet', contributingItems: null,
    trendSince: null, lastDataAt: null, windowUnit: 'deadline', windowAnchor: '2026-07-31',
    windowStart: '2026-06-01', windowEnd: '2026-07-31', elapsedFrac: 0.4, platform: 'spotify', metricKey: 'followers',
    baselineValue: null,
  });
  assert.equal(vm.hasBar, false, 'null pct → skeleton, never a fabricated 0-fill');
  assert.equal(vm.pctLabel, null);
  assert.equal(vm.matchedDisplay, '—', 'null matched → em-dash, never 0');
  assert.equal(vm.statusLabel, 'No data yet');
});

test('goalCardVM deadline (<25% elapsed): on_track + "Tracking started" note, no marker', async () => {
  const { goalCardVM } = await loadAdapter();
  const vm = goalCardVM({
    id: 7, type: 'metric_target', title: 'Grow to 3k', target: 3000, matched: 2800, pct: 24 / 224,
    status: 'on_track', dataGapWarning: null,
    contributingItems: [{ date: '2026-06-02', value: 2790 }, { date: '2026-06-03', value: 2795 }, { date: '2026-06-04', value: 2800 }],
    trendSince: '2026-06-01', lastDataAt: '2026-06-04', windowUnit: 'deadline', windowAnchor: '2026-09-01',
    windowStart: '2026-06-01', windowEnd: '2026-09-01', elapsedFrac: 0.1, platform: 'spotify', metricKey: 'monthly_listeners',
    baselineValue: 2776,
  });
  assert.equal(vm.showPaceMarker, false, '<25% elapsed → no pace marker yet');
  assert.match(vm.stateNote, /Tracking started — check back/);
});

// ── loadGoalsVM / createGoal / archiveGoal (stubbed IPC) ─────────────────────
function stubGoalsApi(impl) {
  globalThis.window = { api: { v2: { goals: impl } } };
}

test('loadGoalsVM: passes through goals + capturable; honest-empty on failure', async () => {
  const { loadGoalsVM } = await loadAdapter();
  stubGoalsApi({ list: async () => ({ goals: [{ id: 1 }], capturable: { followers: [{ platformKey: 'spotify' }] } }) });
  const ok = await loadGoalsVM('acct-1');
  assert.equal(ok.goals.length, 1);
  assert.ok(ok.capturable.followers);

  stubGoalsApi({ list: async () => { throw new Error('ipc down'); } });
  const bad = await loadGoalsVM('acct-1');
  assert.deepEqual(bad, { goals: [], capturable: {} }, 'never throws — honest empty');

  const noArtist = await loadGoalsVM(null);
  assert.deepEqual(noArtist, { goals: [], capturable: {} });
});

// ── chip / windowLabel / stale / coherence (audit coverage gaps) ─────────────
test('goalCardVM: on_track chip label/tone/icon + windowLabel', async () => {
  const { goalCardVM } = await loadAdapter();
  const cad = goalCardVM(cadence({ matched: 3, pct: 1, status: 'on_track' }));
  assert.equal(cad.statusLabel, 'On track');
  assert.equal(cad.statusTone, 'success');
  assert.equal(cad.statusIcon, 'trending-up');
  assert.equal(cad.windowLabel, 'This week');
  const mo = goalCardVM(cadence({ windowUnit: 'month' }));
  assert.equal(mo.windowLabel, 'Last 28 days');
  const dl = goalCardVM(cadence({ type: 'placement_target', windowUnit: 'deadline', windowAnchor: '2026-08-01', windowEnd: '2026-08-01', status: 'behind', matched: 1, pct: 0.33 }));
  assert.match(dl.windowLabel, /^by /);
});

test('goalCardVM: null pct → barFrac null (never a fabricated 0)', async () => {
  const { goalCardVM } = await loadAdapter();
  const v = goalCardVM({ id: 1, type: 'metric_target', target: 3000, matched: null, pct: null, status: 'no_data', baselineValue: null, contributingItems: null, elapsedFrac: 0.4, windowUnit: 'deadline' });
  assert.equal(v.barFrac, null, 'barFrac mirrors pct (null), not a fake 0');
  assert.equal(v.hasBar, false);
});

test('goalCardVM: stale metric chip says "Data stale" (amber), not "No data yet"', async () => {
  const { goalCardVM } = await loadAdapter();
  const v = goalCardVM({ id: 1, type: 'metric_target', target: 3000, matched: 2900, pct: 0.55, status: 'no_data', dataGapWarning: 'Last data 20 days ago', baselineValue: 2776, contributingItems: null, trendSince: null, elapsedFrac: 0.4, windowUnit: 'deadline', metricKey: 'monthly_listeners', platform: 'spotify' });
  assert.equal(v.statusLabel, 'Data stale', 'stale ≠ no-data: the filled bar + "Data stale" agree');
  assert.equal(v.statusTone, 'warn');
  assert.equal(v.isStale, true);
  assert.equal(v.hasBar, true, 'stale still shows the travel bar');
});

test('goalCardVM: on_track but no computable bar (null baseline) → chip degraded to muted', async () => {
  const { goalCardVM } = await loadAdapter();
  const v = goalCardVM({ id: 1, type: 'metric_target', target: 4000, matched: 3000, pct: null, status: 'on_track', dataGapWarning: 'Baseline not captured at creation', baselineValue: null, contributingItems: null, trendSince: '2026-06-01', elapsedFrac: 0.4, windowUnit: 'deadline', metricKey: 'monthly_listeners', platform: 'spotify' });
  assert.equal(v.hasBar, false, 'no baseline → skeleton');
  assert.equal(v.statusTone, 'muted', 'a green chip beside a skeleton would contradict — degraded');
  assert.equal(v.statusLabel, 'Not enough data');
});

test('goalCardVM: achieved with null baseline → full bar (not a contradictory skeleton)', async () => {
  const { goalCardVM } = await loadAdapter();
  const v = goalCardVM({ id: 1, type: 'metric_target', target: 3000, matched: 3100, pct: null, status: 'achieved', baselineValue: null, contributingItems: null, elapsedFrac: 0.4, windowUnit: 'deadline', metricKey: 'followers', platform: 'spotify' });
  assert.equal(v.hasBar, true, 'achieved is 100% by definition → full bar');
  assert.equal(v.barFrac, 1);
  assert.equal(v.statusLabel, 'Achieved');
});

test('createGoal / archiveGoal: map ok + error shapes, never throw', async () => {
  const { createGoal, archiveGoal } = await loadAdapter();
  stubGoalsApi({ create: async () => ({ ok: true, goal: { id: 9 } }), archive: async () => ({ ok: true, archived: 1 }) });
  assert.deepEqual(await createGoal('a', { type: 'content_cadence' }), { ok: true, goal: { id: 9 } });
  assert.deepEqual(await archiveGoal('a', 9), { ok: true, archived: 1 });

  stubGoalsApi({ create: async () => ({ error: 'dupe' }), archive: async () => ({ error: 'gone' }) });
  assert.deepEqual(await createGoal('a', {}), { ok: false, error: 'dupe' });
  assert.deepEqual(await archiveGoal('a', 1), { ok: false, error: 'gone' });

  stubGoalsApi({ create: async () => { throw new Error('boom'); } });
  assert.equal((await createGoal('a', {})).ok, false, 'thrown error → { ok:false }');
  assert.equal((await createGoal(null, {})).ok, false, 'no artist → error');
});
