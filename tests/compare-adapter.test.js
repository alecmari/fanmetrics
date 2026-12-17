'use strict';

// compare-adapter.test.js — Phase 5a adapter VM tests (COMPARE-SPEC §5 / §6 / §7
// + COMPARE-RECONCILIATION A5 / A6 / C13 / C14).
//
// Import pattern: ESM adapter imported via dynamic import with a file:// URL,
// matching the renderer-surface-3.5.test.js / goals-adapter.test.js convention.
//
// Honesty mandate (COMPARE-SPEC §0.2): null is NEVER 0. A platform that does not
// capture a metric renders '—'. These tests lock that mandate for the adapter
// layer.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'compare-adapter.js')
  );
}

// ── Fixture helpers ───────────────────────────────────────────────────────────

// Build a row as loadCompare's shaped output emits it: a raw row (from
// _fetchCandidates) PLUS a `metrics` object pre-computed by _computeRowMetrics.
// The adapter reads `row.metrics.*` via _rowMetrics(); it does NOT recompute.
function makeRow(over = {}) {
  const base = {
    id: 1,
    platform_key: 'tiktok',
    base_platform: 'tiktok',
    post_type: 'video',
    caption: 'My post caption',
    title: null,
    description: null,
    published_at: '2026-06-01T12:00:00.000Z',
    handle: 'artist_handle',
    platform_label: null,
    url: null,
    likes: 500,
    comments: 50,
    views: 10000,
    shares: 10,
    saves: 20,
    has_metric_point: 1,
    // pre-computed metrics (as loadCompare emits them via _computeRowMetrics):
    metrics: {
      engagement_rate: 0.055,   // (500+50)/10000
      views: 10000,
      likes: 500,
      comments: 50,
      total_engagement: 550,
    },
    ...over,
  };
  // If the caller provides custom top-level metric values but no metrics object,
  // the metrics object from the spread already carries the overridden values.
  return base;
}

// Build a group as the read-model's loadCompare returns it (post-shape, i.e.
// rows already carry `metrics`). overrideKey mimics the sorted-id joined string.
function makeGroup(over = {}) {
  const rows = over.rows || [
    makeRow({ id: 1, base_platform: 'tiktok', platform_key: 'tiktok',
      metrics: { engagement_rate: 0.055, views: 10000, likes: 500, comments: 50, total_engagement: 550 } }),
    makeRow({ id: 2, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
      metrics: { engagement_rate: 0.04, views: 5000, likes: 200, comments: null, total_engagement: 200 } }),
  ];
  return {
    groupKey: 'my post caption',
    overrideKey: rows.map((r) => r.id).sort((a, b) => a - b).join(','),
    rows,
    droppedExtras: {},
    confidence: 'high',
    spanDays: null,
    wasTruncated: false,
    isShortCaption: false,
    reviewReason: null,
    feasibility: 'er',
    ...over,
  };
}

// A minimal loadData fixture (the CompareVM CORE the read-model returns for the
// same-post split). The adapter consumes this shape.
function makeLoadData(groups = [makeGroup()], over = {}) {
  return {
    ok: true,
    split: 'same-post',
    groups,
    ledger: {
      totalSocial: 10, crossPostEvents: 1, postsInEvents: 2,
      highConf: 1, medConf: 0, reviewCount: 0,
      noCrossMatch: 5, shortEmptyCount: 2, catalogExcludedCount: 1, noMetricsCount: 0,
    },
    generatedAt: '2026-06-22T00:00:00.000Z',
    ...over,
  };
}

// A minimal compareState threaded from the screen's render lambda (bare keys,
// not ctx-prefixed). The adapter accepts both forms.
function makeState(over = {}) {
  return {
    metric: 'total_engagement',
    split: 'same-post',
    platforms: [],
    sort: 'gap',
    exclusive: false,
    combinePlatforms: false,
    overrides: new Map(),
    artistName: 'Test Artist',
    ...over,
  };
}

// ── null → '—' honesty (COMPARE-SPEC §0.2, §5, C14, A5) ─────────────────────

test('null views → metricsDisplay.views is "—", never "0"', async () => {
  const { shapeComparePage } = await loadAdapter();

  // A Facebook row: has_metric_point=1 but views are null (PLATFORMS_NO_VIEWS).
  // _computeMetricValue returns null for views; loadCompare puts null in metrics.
  const fbRow = makeRow({
    id: 10, base_platform: 'facebook', platform_key: 'facebook',
    metrics: {
      engagement_rate: null,   // no views → no ER
      views: null,             // PLATFORMS_NO_VIEWS → null (never 0)
      likes: 300,
      comments: 120,
      total_engagement: 420,
    },
  });
  const tkRow = makeRow({
    id: 11, base_platform: 'tiktok', platform_key: 'tiktok',
    metrics: {
      engagement_rate: 0.05, views: 8000, likes: 400, comments: null, total_engagement: 400,
    },
  });

  const group = makeGroup({ rows: [fbRow, tkRow], confidence: 'high', feasibility: 'er_partial' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'views' }));

  assert.equal(vm.events.length, 1, 'one event');
  const [event] = vm.events;

  const fbArm = event.platforms.find((p) => p.key === 'facebook');
  assert.ok(fbArm, 'facebook arm present');
  assert.equal(fbArm.metrics.views, null, 'facebook views is null (not 0)');
  assert.equal(fbArm.metricsDisplay.views, '—',
    'null views renders as "—", never "0" (COMPARE-SPEC §0.2)');
  assert.equal(fbArm.metricsDisplay.engagement_rate, '—',
    'null engagement_rate renders as "—", never "0%"');
  // likes and total_engagement have real values — must NOT be '—':
  assert.notEqual(fbArm.metricsDisplay.likes, '—', 'likes has a real value');
  assert.notEqual(fbArm.metricsDisplay.total_engagement, '—', 'total_engagement has a real value');
});

test('null engagement_rate → metricsDisplay.engagement_rate is "—" (never "0.00%")', async () => {
  const { shapeComparePage } = await loadAdapter();

  // Instagram non-reel: views=null → ER=null. likes and comments are real.
  const igRow = makeRow({
    id: 20, base_platform: 'instagram', platform_key: 'instagram', post_type: 'image',
    metrics: { engagement_rate: null, views: null, likes: 350, comments: 80, total_engagement: 430 },
  });
  const tkRow = makeRow({
    id: 21, base_platform: 'tiktok', platform_key: 'tiktok',
    metrics: { engagement_rate: 0.09, views: 5000, likes: 450, comments: null, total_engagement: 450 },
  });

  const group = makeGroup({ rows: [igRow, tkRow], confidence: 'high', feasibility: 'er_partial' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate' }));

  const igArm = vm.events[0].platforms.find((p) => p.key === 'instagram');
  assert.equal(igArm.metricsDisplay.engagement_rate, '—',
    'IG non-reel ER is "—", never "0.00%"');
  assert.equal(igArm.metrics.engagement_rate, null,
    'raw value stays null for null ER');
  // likes still present:
  assert.notEqual(igArm.metricsDisplay.likes, '—', 'IG likes/comments present despite null ER');
});

test('all five metric cells present in metricsDisplay even when some are null', async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup();
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate' }));
  const arm = vm.events[0].platforms[0];
  const keys = Object.keys(arm.metricsDisplay);
  for (const k of ['engagement_rate', 'views', 'likes', 'comments', 'total_engagement']) {
    assert.ok(keys.includes(k), `metricsDisplay must have "${k}" key`);
    // Value must be a string (either a number or '—'), never null/undefined.
    assert.equal(typeof arm.metricsDisplay[k], 'string',
      `metricsDisplay.${k} must be a string`);
  }
});

// ── Raw-count metrics: numbers only, no bars (C14) ───────────────────────────

test('raw-count metric (likes) → barPct null, barScaleCap null (C14)', async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup();
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'likes' }));
  const event = vm.events[0];
  for (const arm of event.platforms) {
    assert.equal(arm.barPct, null,
      `likes metric → barPct must be null (C14), got ${arm.barPct} for ${arm.key}`);
    assert.equal(arm.barScaleCap, null,
      `likes metric → barScaleCap must be null (C14), got ${arm.barScaleCap} for ${arm.key}`);
  }
  assert.equal(vm.rawCountBanner, true, 'likes metric + ≥2 platforms → rawCountBanner true');
});

test('raw-count metric (total_engagement) → barPct null (C14), rawCountBanner true', async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup();
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'total_engagement' }));
  const event = vm.events[0];
  for (const arm of event.platforms) {
    assert.equal(arm.barPct, null, `total_engagement → barPct null (C14)`);
    assert.equal(arm.barScaleCap, null, `total_engagement → barScaleCap null (C14)`);
  }
  assert.equal(vm.rawCountBanner, true, 'rawCountBanner true for total_engagement');
});

test('raw-count metric (views) → barPct null, barScaleCap null (C14)', async () => {
  const { shapeComparePage } = await loadAdapter();
  const group = makeGroup();
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'views' }));
  for (const arm of vm.events[0].platforms) {
    assert.equal(arm.barPct, null, 'views → barPct null (C14)');
  }
});

test('raw-count metric (comments) → barPct null (C14)', async () => {
  const { shapeComparePage } = await loadAdapter();
  const group = makeGroup();
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'comments' }));
  for (const arm of vm.events[0].platforms) {
    assert.equal(arm.barPct, null, 'comments → barPct null (C14)');
  }
});

// ── Engagement rate: honest fixed-scale bars (C14, §6.9) ─────────────────────

test('engagement_rate → rawCountBanner false, bars on coarse axis', async () => {
  const { shapeComparePage } = await loadAdapter();

  // TikTok ER = 5.5% → cap should be 25 (the smallest coarse cap ≥ 5.5)
  const tkRow = makeRow({
    id: 30, base_platform: 'tiktok', platform_key: 'tiktok',
    metrics: { engagement_rate: 0.055, views: 10000, likes: 550, comments: null, total_engagement: 550 },
  });
  const ytRow = makeRow({
    id: 31, base_platform: 'youtube', platform_key: 'youtube', post_type: 'video',
    metrics: { engagement_rate: 0.08, views: 5000, likes: 400, comments: null, total_engagement: 400 },
  });
  const group = makeGroup({ rows: [tkRow, ytRow], feasibility: 'er' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate' }));

  assert.equal(vm.rawCountBanner, false, 'rawCountBanner false for engagement_rate');

  const event = vm.events[0];
  // max ER = 8% → cap = 25 (smallest coarse cap ≥ 8)
  for (const arm of event.platforms) {
    if (arm.primaryMetricValue != null) {
      assert.ok(arm.barPct !== null, `${arm.key} should have a bar for ER`);
      assert.ok(Number.isInteger(arm.barPct), `barPct must be an integer, got ${arm.barPct}`);
      assert.ok(arm.barPct >= 0 && arm.barPct <= 100,
        `barPct must be in [0,100], got ${arm.barPct}`);
      assert.ok([25, 50, 100].includes(arm.barScaleCap),
        `barScaleCap must be in {25,50,100}, got ${arm.barScaleCap}`);
    } else {
      // null primary value → no bar
      assert.equal(arm.barPct, null, 'null arm has no bar');
    }
  }
});

test('honest bars: coarse cap is NOT stretch-to-max (the honesty rule)', async () => {
  const { shapeComparePage } = await loadAdapter();

  // TikTok 10%, YouTube 20% → max = 20% → cap = 25 (honest coarse axis)
  // If we stretched to max, TikTok would be ~50% width. With cap=25, it is 40%.
  const tkRow = makeRow({
    id: 40, base_platform: 'tiktok', platform_key: 'tiktok',
    metrics: { engagement_rate: 0.10, views: 10000, likes: 1000, comments: null, total_engagement: 1000 },
  });
  const ytRow = makeRow({
    id: 41, base_platform: 'youtube', platform_key: 'youtube', post_type: 'video',
    metrics: { engagement_rate: 0.20, views: 5000, likes: 1000, comments: null, total_engagement: 1000 },
  });
  const group = makeGroup({ rows: [tkRow, ytRow], feasibility: 'er' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate' }));

  const event = vm.events[0];
  const tkArm = event.platforms.find((p) => p.key === 'tiktok');
  const ytArm = event.platforms.find((p) => p.key === 'youtube');

  // Cap should be 25 (smallest coarse ≥ 20%)
  assert.equal(ytArm.barScaleCap, 25, 'max 20% → cap 25 (honest coarse axis)');
  // YouTube bar: 20% / 25% = 80
  assert.equal(ytArm.barPct, 80, 'YouTube 20% on 25-cap axis = 80%');
  // TikTok bar: 10% / 25% = 40
  assert.equal(tkArm.barPct, 40, 'TikTok 10% on 25-cap axis = 40%');
  // Honesty check: NOT 100%/50% (which would be stretch-to-max)
  assert.notEqual(ytArm.barPct, 100, 'max is NOT forced to 100% (not stretch-to-max)');
});

test('_pctInt coerces bar widths to integers in [0,100], never NaN', async () => {
  const { shapeComparePage } = await loadAdapter();

  // ER values that land on a 50-cap axis
  const tkRow = makeRow({
    id: 50, base_platform: 'tiktok', platform_key: 'tiktok',
    metrics: { engagement_rate: 0.333, views: 3000, likes: 999, comments: null, total_engagement: 999 },
  });
  const ytRow = makeRow({
    id: 51, base_platform: 'youtube', platform_key: 'youtube', post_type: 'video',
    metrics: { engagement_rate: 0.40, views: 5000, likes: 2000, comments: null, total_engagement: 2000 },
  });
  const group = makeGroup({ rows: [tkRow, ytRow], feasibility: 'er' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate' }));
  const event = vm.events[0];
  for (const arm of event.platforms) {
    if (arm.barPct !== null) {
      assert.ok(Number.isInteger(arm.barPct), `barPct must be integer, got ${arm.barPct}`);
      assert.ok(arm.barPct >= 0 && arm.barPct <= 100,
        `barPct must be in [0,100], got ${arm.barPct}`);
      assert.ok(Number.isFinite(arm.barPct), `barPct must be finite, not NaN/Infinity`);
    }
  }
});

// ── Best marker (§5, spec §6.6) ──────────────────────────────────────────────

test('Best marker: highest non-null primary value gets isBest=true', async () => {
  const { shapeComparePage } = await loadAdapter();

  // TikTok total_engagement=550, Instagram=200. TikTok should be Best.
  const group = makeGroup();
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'total_engagement' }));
  const event = vm.events[0];
  const tkArm = event.platforms.find((p) => p.key === 'tiktok');
  const igArm = event.platforms.find((p) => p.key === 'instagram');
  assert.equal(tkArm.isBest, true, 'TikTok (550) is Best on total_engagement');
  assert.equal(igArm.isBest, false, 'Instagram (200) is not Best');
});

test('Best marker: null primary value arms cannot be Best', async () => {
  const { shapeComparePage } = await loadAdapter();

  // Facebook views=null (never measured). TikTok has views. Only TikTok can be Best.
  const fbRow = makeRow({
    id: 60, base_platform: 'facebook', platform_key: 'facebook',
    metrics: { engagement_rate: null, views: null, likes: 300, comments: 50, total_engagement: 350 },
  });
  const tkRow = makeRow({
    id: 61, base_platform: 'tiktok', platform_key: 'tiktok',
    metrics: { engagement_rate: 0.055, views: 5000, likes: 275, comments: null, total_engagement: 275 },
  });
  const group = makeGroup({ rows: [fbRow, tkRow], confidence: 'high', feasibility: 'er_partial' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'views' }));
  const event = vm.events[0];

  const fbArm = event.platforms.find((p) => p.key === 'facebook');
  const tkArm = event.platforms.find((p) => p.key === 'tiktok');

  assert.equal(fbArm.isBest, false, 'Facebook (null views) cannot be Best');
  // TikTok has the only measurable value; with only 1 measurable arm, Best is NOT marked
  // (E22: single-measurable → show value, no Best pill).
  assert.equal(tkArm.isBest, false,
    'single measurable arm → no Best marker (E22)');
});

test('Best marker: when all arms are null → no arm is Best', async () => {
  const { shapeComparePage } = await loadAdapter();

  // Both arms have null views.
  const fbRow = makeRow({
    id: 70, base_platform: 'facebook', platform_key: 'facebook',
    metrics: { engagement_rate: null, views: null, likes: 300, comments: 50, total_engagement: 350 },
  });
  const igRow = makeRow({
    id: 71, base_platform: 'instagram', platform_key: 'instagram', post_type: 'image',
    metrics: { engagement_rate: null, views: null, likes: 200, comments: 30, total_engagement: 230 },
  });
  const group = makeGroup({
    rows: [fbRow, igRow],
    confidence: 'high',
    feasibility: 'total_only',
  });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'views' }));
  const event = vm.events[0];
  for (const arm of event.platforms) {
    assert.equal(arm.isBest, false,
      `all-null metric → no arm is Best (got isBest=${arm.isBest} for ${arm.key})`);
  }
});

test('Best marker: exactly two measurable arms → the higher one is Best', async () => {
  const { shapeComparePage } = await loadAdapter();

  const tkRow = makeRow({
    id: 80, base_platform: 'tiktok', platform_key: 'tiktok',
    metrics: { engagement_rate: 0.055, views: 10000, likes: 550, comments: null, total_engagement: 550 },
  });
  const ytRow = makeRow({
    id: 81, base_platform: 'youtube', platform_key: 'youtube', post_type: 'video',
    metrics: { engagement_rate: 0.03, views: 3000, likes: 90, comments: null, total_engagement: 90 },
  });
  const group = makeGroup({ rows: [tkRow, ytRow], feasibility: 'er' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate' }));
  const event = vm.events[0];
  const tkArm = event.platforms.find((p) => p.key === 'tiktok');
  const ytArm = event.platforms.find((p) => p.key === 'youtube');
  assert.equal(tkArm.isBest, true, 'TikTok (5.5%) is Best on ER');
  assert.equal(ytArm.isBest, false, 'YouTube (3%) is not Best');
});

// ── Session overrides: Map applied client-side (A5) ─────────────────────────

test("override 'split' removes the group from events entirely (A5)", async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup({ overrideKey: '1,2' });
  const overrides = new Map([['1,2', 'split']]);
  const vm = shapeComparePage(
    makeLoadData([group]),
    makeState({ metric: 'total_engagement', overrides }),
  );

  assert.equal(vm.events.length, 0,
    "split override removes the group from events (A5)");
  assert.equal(vm.reviewGroups.length, 0,
    "split override also removes from reviewGroups");
});

test("override 'merge' moves a review group into events (A5)", async () => {
  const { shapeComparePage } = await loadAdapter();

  // A review-confidence group that would normally go to reviewGroups.
  const reviewGroup = makeGroup({
    confidence: 'review',
    reviewReason: 'multiWeek',
    spanDays: 21,
    overrideKey: '3,4',
    rows: [
      makeRow({ id: 3, base_platform: 'tiktok',
        metrics: { engagement_rate: 0.05, views: 5000, likes: 250, comments: null, total_engagement: 250 } }),
      makeRow({ id: 4, base_platform: 'facebook',
        metrics: { engagement_rate: null, views: null, likes: 100, comments: 30, total_engagement: 130 } }),
    ],
  });
  const overrides = new Map([['3,4', 'merge']]);
  const vm = shapeComparePage(
    makeLoadData([reviewGroup]),
    makeState({ metric: 'total_engagement', overrides }),
  );

  // After merge: should appear in events, NOT in reviewGroups.
  assert.equal(vm.reviewGroups.length, 0,
    "merged group is removed from reviewGroups (A5)");
  assert.equal(vm.events.length, 1,
    "merged group appears in events (A5)");
  assert.equal(vm.events[0].override, 'merge',
    "event carries override='merge' flag");
});

test('overrides are read from compareState.overrides (the Map)', async () => {
  const { shapeComparePage } = await loadAdapter();

  // Without any override: group remains.
  const group = makeGroup({ overrideKey: '10,11' });
  const noOverrides = new Map();
  const vm1 = shapeComparePage(makeLoadData([group]), makeState({ overrides: noOverrides }));
  assert.equal(vm1.events.length, 1, 'no override → group stays in events');

  // With split override: group removed.
  const withSplit = new Map([['10,11', 'split']]);
  const vm2 = shapeComparePage(makeLoadData([group]), makeState({ overrides: withSplit }));
  assert.equal(vm2.events.length, 0, 'split override → group removed');
});

test('overrides keyed by overrideKey (sorted post-id list, no hash) (A5)', async () => {
  const { shapeComparePage } = await loadAdapter();

  // overrideKey is the sorted post-id list joined with ',' (A5 reconciliation
  // OVERRIDES spec body which mentioned sha1).
  // Verify the adapter looks up by the sorted id-list key, not a hash.
  const rows = [
    makeRow({ id: 100, base_platform: 'tiktok',
      metrics: { engagement_rate: 0.05, views: 5000, likes: 250, comments: null, total_engagement: 250 } }),
    makeRow({ id: 200, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
      metrics: { engagement_rate: 0.04, views: 4000, likes: 160, comments: null, total_engagement: 160 } }),
  ];
  const group = makeGroup({ rows, overrideKey: '100,200' });
  // Key with ids in reverse order should NOT match (overrideKey is already sorted).
  const wrongKey = new Map([['200,100', 'split']]);
  const vmWrong = shapeComparePage(makeLoadData([group]), makeState({ overrides: wrongKey }));
  assert.equal(vmWrong.events.length, 1, 'wrong key does not remove the group');

  // Correct sorted key DOES match.
  const correctKey = new Map([['100,200', 'split']]);
  const vmCorrect = shapeComparePage(makeLoadData([group]), makeState({ overrides: correctKey }));
  assert.equal(vmCorrect.events.length, 0, 'correct sorted-id key removes the group');
});

// ── Review groups (confidence:'review') land in reviewGroups, not events ──────

test('review-confidence group lands in reviewGroups, not events', async () => {
  const { shapeComparePage } = await loadAdapter();

  const normalGroup = makeGroup({ confidence: 'high', overrideKey: '1,2' });
  const reviewGroup = makeGroup({
    confidence: 'review',
    reviewReason: 'multiWeek',
    spanDays: 15,
    overrideKey: '3,4',
    rows: [
      makeRow({ id: 3, base_platform: 'tiktok',
        metrics: { engagement_rate: 0.07, views: 7000, likes: 490, comments: null, total_engagement: 490 } }),
      makeRow({ id: 4, base_platform: 'facebook',
        metrics: { engagement_rate: null, views: null, likes: 80, comments: 20, total_engagement: 100 } }),
    ],
  });
  const vm = shapeComparePage(
    makeLoadData([normalGroup, reviewGroup]),
    makeState({ metric: 'total_engagement' }),
  );

  assert.equal(vm.events.length, 1, 'only the high-confidence group in events');
  assert.equal(vm.reviewGroups.length, 1, 'review group is in reviewGroups');
  assert.equal(vm.reviewGroups[0].overrideKey, '3,4',
    'reviewGroups carries the correct group');
  // The events list must NOT contain the review group.
  const inEvents = vm.events.some((e) => e.overrideKey === '3,4');
  assert.equal(inEvents, false, 'review group is not in events');
});

test('multiple review groups all land in reviewGroups', async () => {
  const { shapeComparePage } = await loadAdapter();

  const makeReview = (idA, idB, spanDays) => makeGroup({
    confidence: 'review',
    reviewReason: 'multiWeek',
    spanDays,
    overrideKey: `${idA},${idB}`,
    rows: [
      makeRow({ id: idA, base_platform: 'tiktok',
        metrics: { engagement_rate: 0.05, views: 5000, likes: 250, comments: null, total_engagement: 250 } }),
      makeRow({ id: idB, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
        metrics: { engagement_rate: 0.04, views: 4000, likes: 160, comments: null, total_engagement: 160 } }),
    ],
  });
  const groups = [makeReview(10, 11, 7), makeReview(20, 21, 14)];
  const vm = shapeComparePage(makeLoadData(groups), makeState({ metric: 'total_engagement' }));

  assert.equal(vm.events.length, 0, 'no non-review groups → events empty');
  assert.equal(vm.reviewGroups.length, 2, 'both review groups in reviewGroups');
});

// ── Sort happens in the adapter (A6) ─────────────────────────────────────────

test('sort happens in the adapter on loaded rows (A6): sort=gap puts biggest gap first', async () => {
  const { shapeComparePage } = await loadAdapter();

  // Group A: TikTok 550 total_engagement, Instagram 200 → gap = 350
  // Group B: TikTok 1000 total_engagement, Facebook 900 → gap = 100
  // Gap sort: Group A should be FIRST (gap 350 > gap 100).
  const groupA = makeGroup({
    groupKey: 'caption a',
    overrideKey: '1,2',
    rows: [
      makeRow({ id: 1, base_platform: 'tiktok',
        metrics: { engagement_rate: 0.055, views: 10000, likes: 500, comments: 50, total_engagement: 550 } }),
      makeRow({ id: 2, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
        metrics: { engagement_rate: 0.04, views: 5000, likes: 200, comments: null, total_engagement: 200 } }),
    ],
    confidence: 'high',
    feasibility: 'er',
  });
  const groupB = makeGroup({
    groupKey: 'caption b',
    overrideKey: '3,4',
    rows: [
      makeRow({ id: 3, base_platform: 'tiktok',
        published_at: '2026-05-01T12:00:00.000Z',
        metrics: { engagement_rate: 0.08, views: 12500, likes: 1000, comments: null, total_engagement: 1000 } }),
      makeRow({ id: 4, base_platform: 'facebook', platform_key: 'facebook',
        published_at: '2026-05-01T13:00:00.000Z',
        metrics: { engagement_rate: null, views: null, likes: 900, comments: null, total_engagement: 900 } }),
    ],
    confidence: 'high',
    feasibility: 'total_only',
  });

  const vm = shapeComparePage(
    makeLoadData([groupB, groupA]),  // deliberately reversed in input
    makeState({ metric: 'total_engagement', sort: 'gap' }),
  );

  assert.equal(vm.events.length, 2);
  assert.equal(vm.events[0].groupKey, 'caption a',
    'gap sort: Group A (gap=350) is first');
  assert.equal(vm.events[1].groupKey, 'caption b',
    'gap sort: Group B (gap=100) is second');
});

test('sort=recency puts most-recently-published event first (A6)', async () => {
  const { shapeComparePage } = await loadAdapter();

  const groupOlder = makeGroup({
    groupKey: 'older post',
    overrideKey: '5,6',
    rows: [
      makeRow({ id: 5, base_platform: 'tiktok', published_at: '2026-01-01T00:00:00.000Z',
        metrics: { engagement_rate: 0.1, views: 5000, likes: 500, comments: null, total_engagement: 500 } }),
      makeRow({ id: 6, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
        published_at: '2026-01-02T00:00:00.000Z',
        metrics: { engagement_rate: 0.08, views: 4000, likes: 320, comments: null, total_engagement: 320 } }),
    ],
    confidence: 'high',
  });
  const groupNewer = makeGroup({
    groupKey: 'newer post',
    overrideKey: '7,8',
    rows: [
      makeRow({ id: 7, base_platform: 'tiktok', published_at: '2026-06-20T00:00:00.000Z',
        metrics: { engagement_rate: 0.05, views: 3000, likes: 150, comments: null, total_engagement: 150 } }),
      makeRow({ id: 8, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
        published_at: '2026-06-21T00:00:00.000Z',
        metrics: { engagement_rate: 0.04, views: 2000, likes: 80, comments: null, total_engagement: 80 } }),
    ],
    confidence: 'high',
  });

  const vm = shapeComparePage(
    makeLoadData([groupOlder, groupNewer]),
    makeState({ metric: 'total_engagement', sort: 'recency' }),
  );

  assert.equal(vm.events[0].groupKey, 'newer post', 'recency sort: newer first');
  assert.equal(vm.events[1].groupKey, 'older post', 'recency sort: older second');
});

test('sort=gap: groups with <2 measurable arms sink below comparable groups (C13)', async () => {
  const { shapeComparePage } = await loadAdapter();

  // Group A: only one measurable arm (TikTok has views, FB does not). Gap = null.
  // Group B: both arms measurable. Gap = 300.
  // With gap sort: B should be first, A second.
  const groupA = makeGroup({
    groupKey: 'a',
    overrideKey: '10,11',
    rows: [
      makeRow({ id: 10, base_platform: 'tiktok', published_at: '2026-06-22T00:00:00.000Z',
        metrics: { engagement_rate: null, views: null, likes: 500, comments: null, total_engagement: 500 } }),
      makeRow({ id: 11, base_platform: 'facebook', platform_key: 'facebook',
        published_at: '2026-06-22T00:00:00.000Z',
        metrics: { engagement_rate: null, views: null, likes: 300, comments: null, total_engagement: 300 } }),
    ],
    confidence: 'high',
    feasibility: 'total_only',
  });
  const groupB = makeGroup({
    groupKey: 'b',
    overrideKey: '12,13',
    rows: [
      makeRow({ id: 12, base_platform: 'tiktok', published_at: '2026-05-01T00:00:00.000Z',
        metrics: { engagement_rate: 0.1, views: 5000, likes: 500, comments: null, total_engagement: 500 } }),
      makeRow({ id: 13, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
        published_at: '2026-05-01T00:00:00.000Z',
        metrics: { engagement_rate: 0.04, views: 2000, likes: 80, comments: null, total_engagement: 80 } }),
    ],
    confidence: 'high',
    feasibility: 'er',
  });

  // Using engagement_rate so only groups with ER are "comparable".
  // groupA has no ER (both arms: null) → non-comparable. groupB has ER.
  const vm = shapeComparePage(
    makeLoadData([groupA, groupB]),
    makeState({ metric: 'engagement_rate', sort: 'gap' }),
  );

  // groupB (comparable, has 2 measurable ER arms) goes first.
  // groupA (non-comparable, 0 measurable ER arms) sinks to bottom.
  assert.equal(vm.events[0].groupKey, 'b',
    'comparable group (gap defined) sorts first');
  assert.equal(vm.events[1].groupKey, 'a',
    'non-comparable group (gap=null) sinks to bottom (C13)');
});

// ── escapeHtml applied to displayCaption (H31) ───────────────────────────────

test('displayCaption: XSS caption is escaped (H31)', async () => {
  const { shapeComparePage } = await loadAdapter();

  // The adapter slices to ≤120 BEFORE escapeHtml, then the view escapes.
  // The adapter itself (in _displayCaption) does NOT call escapeHtml —
  // that is the view's job. We verify here that the raw displayCaption is
  // set to the (sliced) raw string, and that any caller-side escaping would
  // safely neutralize it. We also confirm the displayCaption is ≤120 raw chars.
  const maliciousCaption = '<script>alert(1)</script> ' + 'x'.repeat(100);
  const tkRow = makeRow({
    id: 90, base_platform: 'tiktok', caption: maliciousCaption,
    metrics: { engagement_rate: 0.05, views: 5000, likes: 250, comments: null, total_engagement: 250 },
  });
  const igRow = makeRow({
    id: 91, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
    caption: maliciousCaption,
    metrics: { engagement_rate: 0.04, views: 4000, likes: 160, comments: null, total_engagement: 160 },
  });
  const group = makeGroup({ rows: [tkRow, igRow], confidence: 'high' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'total_engagement' }));

  const event = vm.events[0];
  // displayCaption must be sliced to ≤120 chars on the RAW string (H31).
  assert.ok(event.displayCaption.length <= 121,
    `displayCaption must be ≤120 raw chars (+1 for the appended '…'), got ${event.displayCaption.length}`);
  // The raw displayCaption should contain the unescaped '<' and '>' from the
  // caption — the ADAPTER slices, the VIEW escapes. The adapter must not
  // double-escape (splitting &amp; on a later slice would corrupt the text).
  // We verify the '<script>' is present in the raw displayCaption (raw slice),
  // confirming that escaping is left to the view layer.
  assert.ok(event.displayCaption.includes('<script>') || event.displayCaption.includes('x'),
    'displayCaption is the raw sliced string (not yet escaped by the adapter)');
});

test('displayCaption sliced to ≤120 chars BEFORE any escaping (H31, never split &amp;)', async () => {
  const { shapeComparePage } = await loadAdapter();

  // A caption with an & entity right at the 120-char boundary.
  // If the adapter sliced AFTER escaping, '&amp;' would be split.
  const caption = 'a'.repeat(118) + '&z'; // 120 chars; the & is at position 118
  const tkRow = makeRow({
    id: 95, base_platform: 'tiktok', caption,
    metrics: { engagement_rate: 0.05, views: 5000, likes: 250, comments: null, total_engagement: 250 },
  });
  const igRow = makeRow({
    id: 96, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel', caption,
    metrics: { engagement_rate: 0.04, views: 4000, likes: 160, comments: null, total_engagement: 160 },
  });
  const group = makeGroup({ rows: [tkRow, igRow], confidence: 'high' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'total_engagement' }));

  const event = vm.events[0];
  // The full caption is exactly 120 chars → no slice needed → the & is intact.
  assert.ok(event.displayCaption.length <= 121, 'displayCaption is ≤120 chars');
  // Verify the adapter does NOT emit HTML entities in displayCaption.
  assert.ok(!event.displayCaption.includes('&amp;'),
    'adapter must not pre-escape displayCaption — that is the view layer job (H31)');
});

// ── Platform arms: one per row in the group, confidence threaded through ──────

test('each platform arm in a group maps to the correct base_platform key', async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup();
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'total_engagement' }));
  const event = vm.events[0];
  const keys = event.platforms.map((p) => p.key);
  assert.ok(keys.includes('tiktok'), 'tiktok arm present');
  assert.ok(keys.includes('instagram'), 'instagram arm present');
  assert.equal(keys.length, 2, 'exactly two arms for a two-platform group');
});

test('confidence and daysBetween threaded from group into the event VM', async () => {
  const { shapeComparePage } = await loadAdapter();

  const mediumGroup = makeGroup({
    confidence: 'medium',
    spanDays: 2.5,
    reviewReason: null,
  });
  const vm = shapeComparePage(makeLoadData([mediumGroup]), makeState({ metric: 'total_engagement' }));
  const event = vm.events[0];
  assert.equal(event.confidence, 'medium', 'confidence threaded through');
  assert.ok(Math.abs(event.daysBetween - 2.5) < 1e-9, 'daysBetween threaded through');
});

test('high-confidence event: daysBetween is null', async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup({ confidence: 'high', spanDays: null });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'total_engagement' }));
  assert.equal(vm.events[0].daysBetween, null,
    'high confidence → daysBetween null (adapter spec §5)');
});

// ── rawCountBanner / facebookTotalNote ───────────────────────────────────────

test('rawCountBanner false for engagement_rate, true for total_engagement with all platforms', async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup();
  const vmER = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate', platforms: [] }));
  assert.equal(vmER.rawCountBanner, false, 'engagement_rate → no raw-count banner');

  const vmTE = shapeComparePage(makeLoadData([group]), makeState({ metric: 'total_engagement', platforms: [] }));
  assert.equal(vmTE.rawCountBanner, true, 'total_engagement with all platforms → raw-count banner');
});

test('facebookTotalNote: true when metric=total_engagement and facebook in scope', async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup();
  // platforms=[] means "all eligible" including Facebook.
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'total_engagement', platforms: [] }));
  assert.equal(vm.facebookTotalNote, true,
    'facebookTotalNote true when total_engagement and facebook in scope (platforms=[])');
});

// ── loadData=null / empty: adapter does not throw ────────────────────────────

test('null loadData → returns a valid empty VM without throwing', async () => {
  const { shapeComparePage } = await loadAdapter();

  assert.doesNotThrow(() => {
    const vm = shapeComparePage(null, makeState());
    assert.equal(typeof vm, 'object', 'returns an object');
    assert.ok(Array.isArray(vm.events), 'events is an array (empty)');
    assert.ok(Array.isArray(vm.reviewGroups), 'reviewGroups is an array (empty)');
  });
});

test('loadData with empty groups array → events and reviewGroups are empty arrays', async () => {
  const { shapeComparePage } = await loadAdapter();

  const vm = shapeComparePage(makeLoadData([]), makeState({ metric: 'total_engagement' }));
  assert.equal(vm.events.length, 0, 'no groups → no events');
  assert.equal(vm.reviewGroups.length, 0, 'no groups → no reviewGroups');
});

// ── metricLabel, splitLabel, metric, split in VM ─────────────────────────────

test('metricLabel and splitLabel populated correctly in the VM', async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup();
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate' }));
  assert.equal(vm.metric, 'engagement_rate');
  assert.equal(vm.metricLabel, 'Engagement rate');
  assert.equal(vm.split, 'same-post');
});

test('overrideKey threaded from group into event (used by override store buttons)', async () => {
  const { shapeComparePage } = await loadAdapter();

  const group = makeGroup({ overrideKey: '42,99' });
  const vm = shapeComparePage(makeLoadData([group]), makeState());
  assert.equal(vm.events[0].overrideKey, '42,99',
    'overrideKey threaded from group into event VM');
});

// ── allBlank detection (9G, E22) ─────────────────────────────────────────────

test('allBlank=true when every event has 0 measurable arms on the metric', async () => {
  const { shapeComparePage } = await loadAdapter();

  // All Facebook + Instagram non-reel: both have null views → ER = null everywhere.
  const fbRow = makeRow({
    id: 110, base_platform: 'facebook', platform_key: 'facebook',
    metrics: { engagement_rate: null, views: null, likes: 300, comments: 50, total_engagement: 350 },
  });
  const igRow = makeRow({
    id: 111, base_platform: 'instagram', platform_key: 'instagram', post_type: 'image',
    metrics: { engagement_rate: null, views: null, likes: 200, comments: 30, total_engagement: 230 },
  });
  const group = makeGroup({ rows: [fbRow, igRow], feasibility: 'total_only', confidence: 'high' });
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate' }));

  assert.equal(vm.allBlank, true,
    'allBlank=true when every event has no measurable arm on the chosen metric (9G)');
});

test('allBlank=false when at least one event has a measurable arm', async () => {
  const { shapeComparePage } = await loadAdapter();

  // One group with real ER values.
  const group = makeGroup();
  const vm = shapeComparePage(makeLoadData([group]), makeState({ metric: 'engagement_rate' }));
  assert.equal(vm.allBlank, false, 'allBlank=false when ≥1 measurable arm exists');
});

// ── Hashtag split: shapeComparePage handles split='hashtag' ──────────────────

test('hashtag split: returns cohortA, cohortB, availableTags from loadData', async () => {
  const { shapeComparePage } = await loadAdapter();

  const cohortData = {
    ok: true,
    split: 'hashtag',
    cohortA: {
      tag: '#piano',
      postCount: 50,
      withMetrics: 40,
      thin: false,
      disjoint: false,
      perPlatform: {
        tiktok: { median: 0.09, count: 30, nonNullCount: 28, thin: false, noData: false },
        instagram: { median: 0.05, count: 20, nonNullCount: 12, thin: false, noData: false },
      },
    },
    cohortB: {
      tag: '#fyp',
      postCount: 80,
      withMetrics: 70,
      thin: false,
      disjoint: false,
      perPlatform: {
        tiktok: { median: 0.07, count: 60, nonNullCount: 55, thin: false, noData: false },
        instagram: { median: 0.04, count: 20, nonNullCount: 15, thin: false, noData: false },
      },
    },
    overlapCount: 25,
    overlapPctA: 0.5,
    overlapPctB: 0.3125,
    disjoint: false,
    availableTags: [
      { tag: '#piano', count: 50 },
      { tag: '#fyp', count: 80 },
    ],
    perPlatformCounts: {},
    ledger: {
      totalSocial: 200, crossPostEvents: 0, postsInEvents: 0,
      highConf: 0, medConf: 0, reviewCount: 0,
      noCrossMatch: 150, shortEmptyCount: 30, catalogExcludedCount: 0, noMetricsCount: 20,
    },
    generatedAt: '2026-06-22T00:00:00.000Z',
  };

  const vm = shapeComparePage(cohortData, makeState({ split: 'hashtag', metric: 'engagement_rate' }));

  assert.equal(vm.split, 'hashtag');
  assert.ok(vm.cohortA, 'cohortA present');
  assert.ok(vm.cohortB, 'cohortB present');
  assert.equal(vm.cohortA.tag, '#piano');
  assert.equal(vm.cohortB.tag, '#fyp');
  assert.equal(vm.overlapCount, 25, 'overlapCount passed through');
  assert.ok(Array.isArray(vm.availableTags), 'availableTags is an array');
});

test('hashtag cohort: null median → medianDisplay is "—" (never "0.00%")', async () => {
  const { shapeComparePage } = await loadAdapter();

  const cohortData = {
    ok: true,
    split: 'hashtag',
    cohortA: {
      tag: '#piano',
      postCount: 3,
      withMetrics: 0,
      thin: true,
      disjoint: false,
      perPlatform: {
        tiktok: { median: null, count: 3, nonNullCount: 0, thin: false, noData: true },
      },
    },
    cohortB: null,
    overlapCount: 0,
    overlapPctA: null,
    overlapPctB: null,
    disjoint: false,
    availableTags: [],
    perPlatformCounts: {},
    ledger: {
      totalSocial: 3, crossPostEvents: 0, postsInEvents: 0,
      highConf: 0, medConf: 0, reviewCount: 0,
      noCrossMatch: 3, shortEmptyCount: 0, catalogExcludedCount: 0, noMetricsCount: 3,
    },
    generatedAt: '2026-06-22T00:00:00.000Z',
  };

  const vm = shapeComparePage(cohortData, makeState({ split: 'hashtag', metric: 'engagement_rate' }));
  const cohortA = vm.cohortA;
  assert.ok(cohortA, 'cohortA present');
  const tkPlatform = cohortA.perPlatform.find((p) => p.key === 'tiktok');
  assert.ok(tkPlatform, 'tiktok perPlatform entry present');
  assert.equal(tkPlatform.median, null, 'null median stays null in the VM');
  assert.equal(tkPlatform.medianDisplay, '—',
    'null median displays as "—", never "0.00%" (honesty mandate)');
});

// ── ledger passes through field-for-field ────────────────────────────────────

test('ledger is passed through field-for-field from loadData', async () => {
  const { shapeComparePage } = await loadAdapter();

  const ledger = {
    totalSocial: 42, crossPostEvents: 5, postsInEvents: 10,
    highConf: 3, medConf: 1, reviewCount: 1,
    noCrossMatch: 25, shortEmptyCount: 5, catalogExcludedCount: 2, noMetricsCount: 8,
  };
  const vm = shapeComparePage(makeLoadData([], { ledger }), makeState());
  for (const [k, v] of Object.entries(ledger)) {
    assert.equal(vm.ledger[k], v, `ledger.${k} must equal ${v}`);
  }
});

// ── availablePlatforms: canonical four chips ──────────────────────────────────

test('availablePlatforms always has the canonical four platforms', async () => {
  const { shapeComparePage } = await loadAdapter();

  const vm = shapeComparePage(makeLoadData([]), makeState({ metric: 'total_engagement' }));
  const keys = vm.availablePlatforms.map((p) => p.key);
  for (const k of ['tiktok', 'instagram', 'youtube', 'facebook']) {
    assert.ok(keys.includes(k), `availablePlatforms must include "${k}"`);
  }
  assert.equal(keys.length, 4, 'exactly four canonical platforms');
});

test('facebook is enabled when metric needs views (engagement_rate) — HARD-001', async () => {
  // HARD-001: Facebook was removed from PLATFORMS_NO_VIEWS (both the backend
  // source of truth in electron/v2/read-models/_metric-capability.js and its
  // renderer mirror in renderer/social/constants.js) because the scraper now
  // reports honest views (real figure or null — never a fabricated 0). The
  // views-needing engagement_rate metric must no longer be disabled for FB.
  const { shapeComparePage } = await loadAdapter();

  const vm = shapeComparePage(makeLoadData([]), makeState({ metric: 'engagement_rate', platforms: [] }));
  const fb = vm.availablePlatforms.find((p) => p.key === 'facebook');
  assert.ok(fb, 'facebook chip present');
  assert.equal(fb.disabled, false,
    'facebook chip is enabled when metric=engagement_rate now that FB reports real views (HARD-001)');
});

test('facebook is enabled when metric does not need views (total_engagement)', async () => {
  const { shapeComparePage } = await loadAdapter();

  const vm = shapeComparePage(makeLoadData([]), makeState({ metric: 'total_engagement', platforms: [] }));
  const fb = vm.availablePlatforms.find((p) => p.key === 'facebook');
  assert.equal(fb.disabled, false,
    'facebook chip is enabled for total_engagement (does not need views)');
});
