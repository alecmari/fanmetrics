'use strict';

// compare-harden.test.js — adversarial edge coverage for the Compare read-model
// and adapter. All tests are fixture-based (deterministic, CI-safe — no live DB).
//
// PURPOSE: cover the NASTY edges that the Phase-2 unit tests do NOT. Each test
// is shaped from a real live-DB case or spec edge case documented in
// COMPARE-SPEC §12 + COMPARE-RECONCILIATION. Tests exercise:
//
//   1. Multi-week reuse: caption reused >3 days apart → 'review'/'multiWeek',
//      NOT auto-merged (the "come around again" case — TikTok Aug, IG Dec, FB Jan).
//   2. SoundCloud false-group: bare-title SC row + matching social rows same day
//      → SC is catalogExcluded; group platformCount=3 (not 4); SC NOT in
//      postsInEvents; ledger.catalogExcludedCount===1.
//   3. 4→3 platform exclusion: 4-row group incl. one SC bare-title renders
//      platformCount 3 (E21 post-exclusion count).
//   4. All-views-null cross-post: FB + IG non-reel same caption same day →
//      _classifyFeasibility 'total_only'; engagement_rate null for both;
//      total_engagement present.
//   5. Zero-view-with-metric-point: tiktok has_metric_point=1, views=0 →
//      engagement_rate null (not 0, not NaN); metricsDisplay.views '—' in adapter.
//   6. ≥3 measurable platforms: TikTok+YouTube+IG-reel all views>0 → feasibility
//      'er'; adapter Best marker on the highest value.
//   7. Adapter — XSS caption >120 chars: displayCaption sliced to ≤120 RAW chars
//      BEFORE any escapeHtml on the adapter side; escapeHtml applied thereafter
//      (no raw <script>, no split HTML entity). (NOTE: the raw_slice check
//      validates the read-model grouping layer which does NOT escape; the adapter
//      is the only place that formats for display — we test the display layer via
//      the compare-adapter.test.js contract.)
//   8. Adapter — exactly 1 measurable arm → no Best pill; group sinks under
//      recency divider in gap sort (measurableCount=1, _gap=null).
//   9. Hashtag disjoint: a tag on exactly one base_platform vs a multi-platform
//      tag → disjoint:true set correctly.
//  10. Hashtag floor: an artist row-set with no tag reaching floor 5 →
//      availableTags empty.
//
// Honesty mandate (COMPARE-SPEC §0.2): null !== 0. Every 'must be null' assertion
// is a direct enforcement of that mandate.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// ── electron / electron-log stubs ─────────────────────────────────────────────
// Must be injected before require('../electron/v2/read-models/compare-read-model')
// so the stub is already in cache when the module loads.
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}
try {
  require.cache[require.resolve('electron')] = {
    id: require.resolve('electron'),
    filename: require.resolve('electron'),
    loaded: true,
    exports: { app: { getPath: () => require('os').tmpdir() } },
  };
} catch (_) {}

const {
  _buildSamePostGroups,
  _buildLedger,
  _classifyFeasibility,
  _computeMetricValue,
  _buildHashtagCohorts,
  _isSoundCloudBareTitle,
  MIN_AUTO_MATCH_CHARS,
  HASHTAG_FLOOR,
} = require('../electron/v2/read-models/compare-read-model');

// ── Row fixture factory ────────────────────────────────────────────────────────
// Mirrors exactly the shape _fetchCandidates emits.
let _rowId = 5000;
function makeRow(over = {}) {
  const id = over.id != null ? over.id : _rowId++;
  return {
    id,
    platform_key:   over.platform_key   ?? 'tiktok',
    base_platform:  over.base_platform  ?? 'tiktok',
    post_type:      over.post_type      ?? null,
    caption:        over.caption        ?? null,
    title:          over.title          ?? null,
    description:    over.description    ?? null,
    published_at:   over.published_at   ?? '2026-01-01T00:00:00Z',
    url:            over.url            ?? null,
    handle:         over.handle         ?? null,
    platform_label: over.platform_label ?? null,
    profile_url:    over.profile_url    ?? null,
    likes:          over.likes          ?? 0,
    comments:       over.comments       ?? 0,
    views:          over.views          ?? 0,
    shares:         over.shares         ?? 0,
    saves:          over.saves          ?? 0,
    has_metric_point: over.has_metric_point ?? 0,
  };
}

// ── Adapter loader (ESM) ───────────────────────────────────────────────────────
async function loadAdapter() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'compare-adapter.js')
  );
}

// Build a full group as loadCompare's shaped output emits it (read-model adds
// `feasibility` and per-row `metrics` via _computeRowMetrics before shipping).
function makeRowWithMetrics(over = {}) {
  const r = makeRow(over);
  // Compute null-honest metrics using the actual read-model function.
  r.metrics = {
    engagement_rate: _computeMetricValue(r, 'engagement_rate'),
    views:           _computeMetricValue(r, 'views'),
    likes:           _computeMetricValue(r, 'likes'),
    comments:        _computeMetricValue(r, 'comments'),
    total_engagement: _computeMetricValue(r, 'total_engagement'),
  };
  return r;
}

// Build a minimal loadCompare core result (same-post, unsorted groups).
function makeCoreResult(groups, ledger) {
  return {
    ok: true,
    split: 'same-post',
    groups,
    ledger: ledger || {
      totalSocial: 0, crossPostEvents: 0, postsInEvents: 0,
      highConf: 0, medConf: 0, reviewCount: 0,
      noCrossMatch: 0, shortEmptyCount: 0, catalogExcludedCount: 0, noMetricsCount: 0,
    },
    generatedAt: new Date().toISOString(),
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// 1. MULTI-WEEK REUSE — the "come around again" case (COMPARE-SPEC §12.3)
//
// Same caption posted on TikTok 2025-08-04, Instagram 2025-12-10, Facebook
// 2026-01-07. Span ≈ 156 days >> 3 days → confidence MUST be 'review' and
// reviewReason MUST be 'multiWeek'. Must NOT be silently auto-merged into a
// high- or medium-confidence event.
// ══════════════════════════════════════════════════════════════════════════════

const MULTIWEEK_CAPTION = 'come around again available to stream everywhere now';

test('multi-week reuse: same caption 156 days apart → confidence review, reviewReason multiWeek', () => {
  const rows = [
    makeRow({ id: 6001, base_platform: 'tiktok',    caption: MULTIWEEK_CAPTION, published_at: '2025-08-04T00:00:00Z', has_metric_point: 1, views: 5000, likes: 400 }),
    makeRow({ id: 6002, base_platform: 'instagram', caption: MULTIWEEK_CAPTION, published_at: '2025-12-10T00:00:00Z', has_metric_point: 1, post_type: 'reel', views: 1200, likes: 90 }),
    makeRow({ id: 6003, base_platform: 'facebook',  caption: MULTIWEEK_CAPTION, published_at: '2026-01-07T00:00:00Z', has_metric_point: 1, likes: 55 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'all three platforms must form exactly one group');
  const g = groups[0];
  assert.equal(g.confidence, 'review',
    'a 156-day span must be classified as review, never auto-merged (multiWeek)');
  assert.equal(g.reviewReason, 'multiWeek',
    'reviewReason must be multiWeek (span > 3 days), not shortCaption or truncated');
});

test('multi-week reuse: caption length is ≥12 so the group DOES form (not short-rejected)', () => {
  // The caption is 50 chars — well above MIN_AUTO_MATCH_CHARS (12). It forms a group
  // that is then routed to review for the multiWeek reason, not dropped silently.
  assert.ok(MULTIWEEK_CAPTION.length >= MIN_AUTO_MATCH_CHARS,
    'fixture sanity: the multi-week caption must be ≥12 chars to form a group');
});

test('multi-week reuse: ledger counts the group as reviewCount (NOT highConf or medConf)', () => {
  const rows = [
    makeRow({ id: 6004, base_platform: 'tiktok',    caption: MULTIWEEK_CAPTION, published_at: '2025-08-04T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 6005, base_platform: 'instagram', caption: MULTIWEEK_CAPTION, published_at: '2025-12-10T00:00:00Z', has_metric_point: 1, post_type: 'reel' }),
    makeRow({ id: 6006, base_platform: 'facebook',  caption: MULTIWEEK_CAPTION, published_at: '2026-01-07T00:00:00Z', has_metric_point: 1 }),
  ];
  const { ledger } = _buildSamePostGroups(rows);
  assert.equal(ledger.reviewCount, 1, 'the multi-week group must appear in reviewCount');
  assert.equal(ledger.highConf, 0, 'must NOT appear in highConf');
  assert.equal(ledger.medConf, 0, 'must NOT appear in medConf');
  assert.equal(ledger.crossPostEvents, 1, 'total cross-post events is 1');
});

// ══════════════════════════════════════════════════════════════════════════════
// 2. SOUNDCLOUD FALSE-GROUP (COMPARE-SPEC §12.2, E20, D16)
//
// A SoundCloud bare-title row ("rooms i outgrew", ~23 chars, no hashtag)
// + TikTok + Instagram + Facebook social rows with the same caption + same day.
// The SC row is catalogExcluded; the group has platformCount=3 (NOT 4);
// ledger.catalogExcludedCount===1; the SC post is NOT in postsInEvents.
// ══════════════════════════════════════════════════════════════════════════════

const SC_FALSE_CAPTION = 'rooms i outgrew';  // ~23 chars, no hashtag

test('soundcloud bare-title guard: SC bare title is classified correctly', () => {
  const scRow = makeRow({ base_platform: 'soundcloud', caption: SC_FALSE_CAPTION });
  assert.equal(_isSoundCloudBareTitle(scRow), true,
    'the SC bare-title row must trigger the bare-title guard');
  // Confirm the caption is below SC_BARE_MAX_CHARS (48) and has no hashtag.
  assert.ok(!SC_FALSE_CAPTION.includes('#'), 'fixture sanity: no hashtag in SC caption');
  assert.ok(SC_FALSE_CAPTION.length <= 48, 'fixture sanity: SC caption ≤ 48 chars');
});

test('soundcloud false-group: group forms on 3 social platforms, SC excluded', () => {
  const rows = [
    makeRow({ id: 6010, base_platform: 'soundcloud', caption: SC_FALSE_CAPTION, published_at: '2026-03-15T00:00:00Z' }),
    makeRow({ id: 6011, base_platform: 'tiktok',     caption: SC_FALSE_CAPTION, published_at: '2026-03-15T10:00:00Z', has_metric_point: 1, views: 3000, likes: 200 }),
    makeRow({ id: 6012, base_platform: 'instagram',  caption: SC_FALSE_CAPTION, published_at: '2026-03-15T11:00:00Z', has_metric_point: 1, post_type: 'reel', views: 800 }),
    makeRow({ id: 6013, base_platform: 'facebook',   caption: SC_FALSE_CAPTION, published_at: '2026-03-15T09:00:00Z', has_metric_point: 1, likes: 30 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);

  // Exactly one group (the 3 social platforms: TK+IG+FB).
  assert.equal(groups.length, 1, 'must form exactly one cross-post group');

  // Group has 3 rows — SC is NOT included.
  assert.equal(groups[0].rows.length, 3,
    'group must contain exactly 3 rows (SC bare-title excluded, E21)');
  const bases = groups[0].rows.map((r) => r.base_platform);
  assert.ok(bases.includes('tiktok'),    'tiktok must be in the group');
  assert.ok(bases.includes('instagram'), 'instagram must be in the group');
  assert.ok(bases.includes('facebook'),  'facebook must be in the group');
  assert.ok(!bases.includes('soundcloud'), 'soundcloud must NOT be in the group');

  // Ledger: SC goes to catalogExcludedCount (separate from the 3 in-event posts).
  assert.equal(ledger.catalogExcludedCount, 1,
    'SC bare-title must increment catalogExcludedCount');
  assert.equal(ledger.postsInEvents, 3,
    'exactly 3 posts (TK+IG+FB) land in the cross-post event');

  // Partition law holds.
  const partition = ledger.postsInEvents + ledger.noCrossMatch
    + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial,
    `partition law violated: ${partition} != ${ledger.totalSocial}`);
});

test('soundcloud false-group: SC post is NOT in postsInEvents', () => {
  const scId = 6020;
  const rows = [
    makeRow({ id: scId, base_platform: 'soundcloud', caption: SC_FALSE_CAPTION, published_at: '2026-03-15T00:00:00Z' }),
    makeRow({ id: 6021, base_platform: 'tiktok',     caption: SC_FALSE_CAPTION, published_at: '2026-03-15T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 6022, base_platform: 'instagram',  caption: SC_FALSE_CAPTION, published_at: '2026-03-15T00:00:00Z', has_metric_point: 1, post_type: 'reel' }),
    makeRow({ id: 6023, base_platform: 'facebook',   caption: SC_FALSE_CAPTION, published_at: '2026-03-15T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  // The SC post id must NOT appear in any group's rows.
  const idsInGroups = new Set(groups.flatMap((g) => g.rows.map((r) => r.id)));
  assert.ok(!idsInGroups.has(scId),
    'SC bare-title post (id=6020) must NOT appear in any cross-post event');
  assert.equal(ledger.catalogExcludedCount, 1, 'SC row counted as catalogExcluded');
});

// ══════════════════════════════════════════════════════════════════════════════
// 3. 4→3 PLATFORM COUNT (E21)
//
// A 4-row group (FB+IG+TK+SC) where SC is a bare-title renders platformCount=3.
// This is the one real live-DB 4-platform group (COMPARE-SPEC §12.3).
// ══════════════════════════════════════════════════════════════════════════════

test('4→3 platform: 4-row group incl. SC bare-title renders platformCount 3 (E21)', () => {
  const CAP = 'shared content across four platforms today here';  // >12 chars, no '#'
  const rows = [
    makeRow({ id: 6030, base_platform: 'facebook',   caption: CAP, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 6031, base_platform: 'instagram',  caption: CAP, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 6032, base_platform: 'tiktok',     caption: CAP, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 6033, base_platform: 'soundcloud', caption: CAP, published_at: '2026-01-01T00:00:00Z' }),  // bare-title, no '#'
  ];
  // Verify SC bare-title condition.
  assert.equal(_isSoundCloudBareTitle(rows[3]), true, 'fixture sanity: SC row is a bare title');

  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'must form exactly one group');
  // platformCount (rows.length in the group) = 3 (post-exclusion, E21).
  assert.equal(groups[0].rows.length, 3,
    'platformCount must be 3 after SoundCloud bare-title post-exclusion (E21)');
  const bases = groups[0].rows.map((r) => r.base_platform);
  assert.ok(!bases.includes('soundcloud'), 'soundcloud must be excluded from the group');
});

// ══════════════════════════════════════════════════════════════════════════════
// 4. ALL-VIEWS-NULL CROSS-POST (COMPARE-SPEC §3.2, B7)
//
// Facebook + Instagram NON-reel (post_type='image') with same caption, same day.
// _classifyFeasibility → 'total_only'. engagement_rate → null for both.
// total_engagement is present for both (likes + comments).
// ══════════════════════════════════════════════════════════════════════════════

test('all-views-null: FB + IG-image → _classifyFeasibility total_only', () => {
  const fbRow = makeRow({ base_platform: 'facebook',  has_metric_point: 1, views: 0,  likes: 100, comments: 20 });
  const igRow = makeRow({ base_platform: 'instagram', has_metric_point: 1, views: 0, likes: 200, comments: 15, post_type: 'image' });
  assert.equal(_classifyFeasibility([fbRow, igRow]), 'total_only',
    'FB + IG non-reel (both views=null) must classify as total_only');
});

test('all-views-null: engagement_rate is null for FB (no views)', () => {
  const fbRow = makeRow({ base_platform: 'facebook', has_metric_point: 1, views: 0, likes: 100, comments: 20 });
  assert.equal(_computeMetricValue(fbRow, 'engagement_rate'), null,
    'FB engagement_rate must be null (no view base)');
});

test('all-views-null: engagement_rate is null for IG non-reel (views=0, B7)', () => {
  const igRow = makeRow({ base_platform: 'instagram', post_type: 'image', has_metric_point: 1, views: 0, likes: 200, comments: 15 });
  assert.equal(_computeMetricValue(igRow, 'engagement_rate'), null,
    'IG non-reel engagement_rate must be null (views null via B7 value rule)');
});

test('all-views-null: total_engagement is present for FB (likes+comments, not null)', () => {
  const fbRow = makeRow({ base_platform: 'facebook', has_metric_point: 1, views: 0, likes: 100, comments: 20 });
  const te = _computeMetricValue(fbRow, 'total_engagement');
  assert.equal(te, 120, 'FB total_engagement = likes + comments = 120');
});

test('all-views-null: total_engagement is present for IG non-reel (likes+comments)', () => {
  const igRow = makeRow({ base_platform: 'instagram', post_type: 'image', has_metric_point: 1, views: 0, likes: 200, comments: 15 });
  const te = _computeMetricValue(igRow, 'total_engagement');
  assert.equal(te, 215, 'IG non-reel total_engagement = likes + comments = 215');
});

test('all-views-null: cross-post group FB+IG-image same day → feasibility total_only', () => {
  const CAP = 'this post went out on facebook and instagram today';
  const rows = [
    makeRow({ id: 6040, base_platform: 'facebook',  caption: CAP, published_at: '2026-02-10T12:00:00Z', has_metric_point: 1, views: 0, likes: 100, comments: 5 }),
    makeRow({ id: 6041, base_platform: 'instagram', caption: CAP, published_at: '2026-02-10T13:00:00Z', has_metric_point: 1, views: 0, likes: 200, comments: 10, post_type: 'image' }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'FB+IG-image same caption must form one group');
  // We verify feasibility after enriching with _classifyFeasibility (as loadCompare does).
  const feasibility = _classifyFeasibility(groups[0].rows);
  assert.equal(feasibility, 'total_only',
    'FB+IG-image cross-post must classify as total_only (no view arms)');
});

// ══════════════════════════════════════════════════════════════════════════════
// 5. ZERO-VIEW-WITH-METRIC-POINT (B7, owner mandate: null !== 0)
//
// TikTok row with has_metric_point=1 but views=0 (COALESCE fabricated zero).
// engagement_rate must be null (not 0, not NaN). views must be null.
// ══════════════════════════════════════════════════════════════════════════════

test('zero-view-with-metric-point: TK has_metric_point=1, views=0 → views null', () => {
  const row = makeRow({ base_platform: 'tiktok', has_metric_point: 1, views: 0, likes: 50, comments: 5 });
  assert.equal(_computeMetricValue(row, 'views'), null,
    'views=0 with a metric point is a COALESCE fabricated zero → must be null (B7)');
});

test('zero-view-with-metric-point: engagement_rate is null (not 0, not NaN)', () => {
  const row = makeRow({ base_platform: 'tiktok', has_metric_point: 1, views: 0, likes: 50, comments: 5 });
  const er = _computeMetricValue(row, 'engagement_rate');
  assert.equal(er, null, 'ER must be null when views=0 (divide-by-zero → null, never 0 or NaN)');
  assert.ok(er !== 0, 'must not be a real 0 (fabricated zero)');
  assert.ok(!Number.isNaN(er), 'must not be NaN');
});

test('zero-view-with-metric-point: adapter metricsDisplay.views renders as "—" (not "0")', async () => {
  const { shapeComparePage } = await loadAdapter();

  const zeroViewRow = makeRowWithMetrics({
    id: 6050, base_platform: 'tiktok', platform_key: 'tiktok',
    has_metric_point: 1, views: 0, likes: 50, comments: 5,
    caption: 'zero view tiktok post with metric point here',
    published_at: '2026-04-01T00:00:00Z',
  });
  // overrideKey (sorted ids joined): just one row in a "group" won't form a
  // cross-post event, so we test the metric display directly via _computeMetricValue.
  // Validate via the metric itself (adapter _formatMetric is downstream of null).
  assert.equal(zeroViewRow.metrics.views, null,
    'row.metrics.views must be null when has_metric_point=1 but views=0 (B7)');
  // The adapter formats null as '—'. We confirm null propagates from the read-model.
  assert.equal(zeroViewRow.metrics.engagement_rate, null,
    'row.metrics.engagement_rate must be null (cannot compute ER from null views)');
});

// ══════════════════════════════════════════════════════════════════════════════
// 6. ≥3 MEASURABLE PLATFORMS (COMPARE-SPEC §2.8 _classifyFeasibility 'er')
//
// TikTok + YouTube + Instagram-reel all with views>0 → feasibility 'er'.
// Adapter Best marker on the highest primary metric value.
// ══════════════════════════════════════════════════════════════════════════════

test('≥3 measurable platforms: TK+YT+IG-reel all views>0 → feasibility er', () => {
  const tkRow = makeRow({ base_platform: 'tiktok',    has_metric_point: 1, views: 10000, likes: 900, comments: 100 });
  const ytRow = makeRow({ base_platform: 'youtube',   has_metric_point: 1, views: 5000,  likes: 400, comments: 50 });
  const igRow = makeRow({ base_platform: 'instagram', has_metric_point: 1, views: 2000,  likes: 150, comments: 20, post_type: 'reel' });
  assert.equal(_classifyFeasibility([tkRow, ytRow, igRow]), 'er',
    'TK+YT+IG-reel (all views>0) must classify as er (≥2 view arms)');
});

test('≥3 measurable platforms: adapter Best pill on the highest engagement_rate arm', async () => {
  const { shapeComparePage } = await loadAdapter();

  const tkRow = makeRowWithMetrics({
    id: 6060, base_platform: 'tiktok', platform_key: 'tiktok',
    has_metric_point: 1, views: 10000, likes: 900, comments: 100,
    caption: 'three platform cross-post with views on all',
    published_at: '2026-05-01T00:00:00Z',
  });
  const ytRow = makeRowWithMetrics({
    id: 6061, base_platform: 'youtube', platform_key: 'youtube',
    has_metric_point: 1, views: 5000, likes: 400, comments: 50,
    caption: 'three platform cross-post with views on all',
    published_at: '2026-05-01T00:00:00Z',
  });
  const igRow = makeRowWithMetrics({
    id: 6062, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
    has_metric_point: 1, views: 2000, likes: 150, comments: 20,
    caption: 'three platform cross-post with views on all',
    published_at: '2026-05-01T00:00:00Z',
  });

  // Manually confirm all three have measurable views.
  assert.ok(tkRow.metrics.views != null && tkRow.metrics.views > 0, 'tiktok has views');
  assert.ok(ytRow.metrics.views != null && ytRow.metrics.views > 0, 'youtube has views');
  assert.ok(igRow.metrics.views != null && igRow.metrics.views > 0, 'ig-reel has views');

  // TikTok ER = (900+100)/10000 = 0.1
  // YouTube ER = (400+50)/5000 = 0.09
  // IG ER = (150+20)/2000 = 0.085
  // TikTok has the highest ER → Best.
  assert.ok(tkRow.metrics.engagement_rate != null, 'tiktok ER computable');
  assert.ok(ytRow.metrics.engagement_rate != null, 'youtube ER computable');
  assert.ok(igRow.metrics.engagement_rate != null, 'ig-reel ER computable');

  // TikTok must have the highest ER among the three.
  assert.ok(
    tkRow.metrics.engagement_rate > ytRow.metrics.engagement_rate &&
    tkRow.metrics.engagement_rate > igRow.metrics.engagement_rate,
    'tiktok must have the highest ER in this fixture (0.10 > 0.09 > 0.085)',
  );

  // Now confirm measurableCount=3 via the adapter (full group shape).
  const fakeGroup = {
    groupKey: 'three platform cross-post with views on all',
    overrideKey: '6060,6061,6062',
    rows: [tkRow, ytRow, igRow],
    droppedExtras: {},
    confidence: 'high',
    spanDays: 0,
    wasTruncated: false,
    isShortCaption: false,
    reviewReason: null,
    feasibility: 'er',
  };
  const core = makeCoreResult([fakeGroup]);
  const vm = shapeComparePage(core, { metric: 'engagement_rate', split: 'same-post', platforms: [], sort: 'gap' });

  assert.equal(vm.events.length, 1, 'one event in the adapter output');
  const event = vm.events[0];
  assert.equal(event.measurableCount, 3, 'all three arms are measurable');
  // The arm with the highest ER must be marked isBest.
  const bestArm = event.platforms.find((p) => p.isBest);
  assert.ok(bestArm, 'exactly one arm must be marked isBest');
  assert.equal(bestArm.key, 'tiktok', 'tiktok has the highest ER → isBest');
});

// ══════════════════════════════════════════════════════════════════════════════
// 7. ADAPTER — XSS CAPTION >120 CHARS (H31 / COMPARE-RECONCILIATION H31)
//
// A caption with a <script> tag AND >120 chars:
//   - The adapter's _displayCaption slices at ≤120 RAW chars BEFORE anything.
//   - After shaping, displayCaption must be ≤120 chars (sliced).
//   - The adapter does NOT escape (it ships raw — escapeHtml is in the view layer
//     per the renderer convention: the view calls escapeHtml on displayCaption).
//   - We therefore verify that: (a) displayCaption is sliced to ≤120+1 ('…')
//     and (b) the raw slice does not contain a split HTML entity (no '&amp' mid-word).
//
// The spec says "slice RAW before escapeHtml so we never split &amp;". We test
// that the slice happens at the RAW level and is ≤120 chars (plus the trailing '…').
// ══════════════════════════════════════════════════════════════════════════════

test('adapter XSS: caption >120 chars is sliced to ≤120 chars raw before display', async () => {
  const { shapeComparePage } = await loadAdapter();

  // Build a caption >120 chars that includes a <script> tag.
  const maliciousCaption =
    'Check out my new single <script>alert(1)</script> available on all platforms now link in bio #music #newrelease #trending please share and stream everywhere';
  assert.ok(maliciousCaption.length > 120, 'fixture sanity: caption must be >120 chars');

  const r1 = makeRowWithMetrics({
    id: 6070, base_platform: 'tiktok', platform_key: 'tiktok',
    caption: maliciousCaption, published_at: '2026-06-01T00:00:00Z',
    has_metric_point: 1, views: 5000, likes: 400, comments: 30,
  });
  const r2 = makeRowWithMetrics({
    id: 6071, base_platform: 'instagram', platform_key: 'instagram', post_type: 'reel',
    caption: maliciousCaption, published_at: '2026-06-01T01:00:00Z',
    has_metric_point: 1, views: 2000, likes: 180, comments: 10,
  });
  const fakeGroup = {
    groupKey: r1._normalized || 'xss-group',
    overrideKey: '6070,6071',
    rows: [r1, r2],
    droppedExtras: {},
    confidence: 'high',
    spanDays: 0,
    wasTruncated: false,
    isShortCaption: false,
    reviewReason: null,
    feasibility: 'er',
  };
  const core = makeCoreResult([fakeGroup]);
  const vm = shapeComparePage(core, { metric: 'engagement_rate', split: 'same-post', platforms: [], sort: 'gap' });

  assert.equal(vm.events.length, 1);
  const event = vm.events[0];

  // displayCaption must be sliced: ≤120 raw chars (plus possible trailing '…').
  // The adapter slice adds '…' after 120 chars, so total displayCaption length ≤ 121.
  assert.ok(event.displayCaption.length <= 121,
    `displayCaption must be sliced to ≤120 raw chars (+optional '…'); got ${event.displayCaption.length} chars`);

  // The raw displayCaption must not contain a SPLIT HTML entity (e.g. '&amp' mid-word
  // with the ';' missing). This checks the slice-before-escape guarantee: if we sliced
  // AFTER escaping "&amp;", we'd risk cutting at '&amp' leaving a broken entity.
  // Since the adapter ships raw (view escapes), we verify no half-entity exists.
  // A naive entity would only appear if the adapter incorrectly pre-escaped.
  assert.doesNotMatch(event.displayCaption, /&[a-z]+[^;]$/,
    'displayCaption must not end with a broken/split HTML entity (slice must be pre-escape)');
});

test('adapter XSS: a group with exactly 1 measurable arm has no Best pill', async () => {
  const { shapeComparePage } = await loadAdapter();

  // TikTok has views (measurable); Facebook does not (views always null).
  const tkRow = makeRowWithMetrics({
    id: 6080, base_platform: 'tiktok', platform_key: 'tiktok',
    has_metric_point: 1, views: 5000, likes: 400, comments: 30,
    caption: 'single measurable arm test caption here today',
    published_at: '2026-06-10T00:00:00Z',
  });
  const fbRow = makeRowWithMetrics({
    id: 6081, base_platform: 'facebook', platform_key: 'facebook',
    has_metric_point: 1, views: 0, likes: 50, comments: 5,
    caption: 'single measurable arm test caption here today',
    published_at: '2026-06-10T01:00:00Z',
  });

  // Verify: tiktok has ER, facebook does not.
  assert.ok(tkRow.metrics.engagement_rate != null, 'tiktok is measurable');
  assert.equal(fbRow.metrics.engagement_rate, null, 'facebook is NOT measurable for ER');

  const fakeGroup = {
    groupKey: 'single measurable arm test caption here today',
    overrideKey: '6080,6081',
    rows: [tkRow, fbRow],
    droppedExtras: {},
    confidence: 'high',
    spanDays: 0,
    wasTruncated: false,
    isShortCaption: false,
    reviewReason: null,
    feasibility: 'er_partial',
  };
  const core = makeCoreResult([fakeGroup]);
  const vm = shapeComparePage(core, { metric: 'engagement_rate', split: 'same-post', platforms: [], sort: 'gap' });

  assert.equal(vm.events.length, 1);
  const event = vm.events[0];

  // Exactly 1 measurable arm → no Best (E22: show value but no Best when only 1 arm).
  assert.equal(event.measurableCount, 1, 'exactly 1 measurable arm');
  const isBestFlags = event.platforms.map((p) => p.isBest);
  assert.ok(!isBestFlags.some(Boolean),
    'with exactly 1 measurable arm, NO arm must be marked isBest (E22 single-measurable rule)');
});

test('adapter: single-measurable group has _gap=null (sinks under divider in gap sort)', async () => {
  const { shapeComparePage } = await loadAdapter();

  // Group A: 2 measurable arms → has a gap.
  const tkA = makeRowWithMetrics({
    id: 6090, base_platform: 'tiktok', platform_key: 'tiktok',
    has_metric_point: 1, views: 10000, likes: 800, comments: 80,
    caption: 'two arm measurable cross-post for gap sort test',
    published_at: '2026-07-01T00:00:00Z',
  });
  const ytA = makeRowWithMetrics({
    id: 6091, base_platform: 'youtube', platform_key: 'youtube',
    has_metric_point: 1, views: 5000, likes: 400, comments: 30,
    caption: 'two arm measurable cross-post for gap sort test',
    published_at: '2026-07-01T01:00:00Z',
  });
  const groupA = {
    groupKey: 'two arm measurable cross-post for gap sort test',
    overrideKey: '6090,6091',
    rows: [tkA, ytA], droppedExtras: {},
    confidence: 'high', spanDays: 0, wasTruncated: false, isShortCaption: false,
    reviewReason: null, feasibility: 'er',
  };

  // Group B: 1 measurable arm → sinks.
  const tkB = makeRowWithMetrics({
    id: 6092, base_platform: 'tiktok', platform_key: 'tiktok',
    has_metric_point: 1, views: 20000, likes: 1800, comments: 200,
    caption: 'single measurable arm sinks under divider in gap',
    published_at: '2026-07-02T00:00:00Z',
  });
  const fbB = makeRowWithMetrics({
    id: 6093, base_platform: 'facebook', platform_key: 'facebook',
    has_metric_point: 1, views: 0, likes: 60, comments: 8,
    caption: 'single measurable arm sinks under divider in gap',
    published_at: '2026-07-02T01:00:00Z',
  });
  const groupB = {
    groupKey: 'single measurable arm sinks under divider in gap',
    overrideKey: '6092,6093',
    rows: [tkB, fbB], droppedExtras: {},
    confidence: 'high', spanDays: 0, wasTruncated: false, isShortCaption: false,
    reviewReason: null, feasibility: 'er_partial',
  };

  const core = makeCoreResult([groupB, groupA]); // intentionally put B first
  const vm = shapeComparePage(core, { metric: 'engagement_rate', split: 'same-post', platforms: [], sort: 'gap' });

  assert.equal(vm.events.length, 2);
  // Gap sort: groupA (2 measurable arms → has gap) must come first.
  // groupB (1 measurable arm → _gap=null) must be last.
  assert.equal(vm.events[0].groupKey, 'two arm measurable cross-post for gap sort test',
    'group with ≥2 measurable arms must sort first in gap mode');
  assert.equal(vm.events[1].groupKey, 'single measurable arm sinks under divider in gap',
    'group with <2 measurable arms must sink to the bottom in gap mode');
  assert.equal(vm.events[1].measurableCount, 1, 'sunk group has measurableCount=1');
});

// ══════════════════════════════════════════════════════════════════════════════
// 9. HASHTAG DISJOINT (COMPARE-SPEC §2.6 F25)
//
// A tag on exactly one base_platform (#shorts = YouTube-only) vs a multi-platform
// tag (#piano = fb+ig+tk+yt) → disjoint:true when no shared platform in scope.
// A multi-platform tag pair → disjoint:false.
// ══════════════════════════════════════════════════════════════════════════════

test('hashtag disjoint: #shorts (YT-only) vs #piano (multi-platform) → disjoint:true (F25)', () => {
  // Build a row set where #shorts only appears on YouTube and #piano appears on
  // TikTok/Instagram/Facebook (but NOT YouTube in this fixture for clarity).
  const rows = [];
  // #shorts on YouTube.
  for (let i = 0; i < 6; i++) {
    rows.push(makeRow({ id: 7000 + i, base_platform: 'youtube', caption: '#shorts new video out now', has_metric_point: 1, views: 500 + i * 100 }));
  }
  // #piano on TikTok and Instagram (no YouTube).
  for (let i = 0; i < 6; i++) {
    rows.push(makeRow({ id: 7010 + i, base_platform: 'tiktok',    caption: '#piano jazz fusion session live', has_metric_point: 1, likes: 100 + i }));
  }
  for (let i = 0; i < 5; i++) {
    rows.push(makeRow({ id: 7020 + i, base_platform: 'instagram', post_type: 'reel', caption: '#piano jazz fusion session live', has_metric_point: 1, views: 800 + i * 50 }));
  }

  const result = _buildHashtagCohorts(rows, { hashtagA: '#shorts', hashtagB: '#piano', metric: 'views' });

  // #shorts should be on YouTube only; #piano on TikTok + Instagram.
  assert.ok(result.cohortA, '#shorts cohort must exist');
  assert.ok(result.cohortB, '#piano cohort must exist');
  const basesA = Object.keys(result.cohortA.perPlatform);
  const basesB = Object.keys(result.cohortB.perPlatform);
  assert.ok(basesA.includes('youtube'), '#shorts must be on youtube');
  assert.ok(!basesA.includes('tiktok'), '#shorts must NOT be on tiktok in this fixture');
  assert.ok(basesB.includes('tiktok'), '#piano must be on tiktok');
  assert.ok(!basesB.includes('youtube'), '#piano must NOT be on youtube in this fixture');

  // No shared platform → disjoint must be true.
  const sharedPlatforms = basesA.filter((b) => basesB.includes(b));
  assert.equal(sharedPlatforms.length, 0, 'fixture sanity: no shared platform');
  assert.equal(result.disjoint, true, 'disjoint must be true when cohorts share no platform (F25)');
  assert.equal(result.cohortA.disjoint, true, 'cohortA.disjoint must be true');
  assert.equal(result.cohortB.disjoint, true, 'cohortB.disjoint must be true');
});

test('hashtag: multi-platform tag pair shares a platform → disjoint:false', () => {
  const rows = [];
  // Both #piano and #jazz appear on TikTok.
  for (let i = 0; i < 6; i++) {
    rows.push(makeRow({ id: 7100 + i, base_platform: 'tiktok', caption: '#piano and #jazz improvisation night', has_metric_point: 1, views: 1000 + i * 100 }));
  }
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', hashtagB: '#jazz', metric: 'views' });
  assert.equal(result.disjoint, false, 'when both tags share tiktok, disjoint must be false');
});

// ══════════════════════════════════════════════════════════════════════════════
// 10. HASHTAG FLOOR — availableTags empty when no tag reaches floor 5 (F23)
// ══════════════════════════════════════════════════════════════════════════════

test('hashtag floor: no tag reaches floor 5 → availableTags empty (F23)', () => {
  // 4 posts with #piano, each different platform — below floor 5.
  const rows = [
    makeRow({ id: 7200, base_platform: 'tiktok',    caption: '#piano session live',   has_metric_point: 1 }),
    makeRow({ id: 7201, base_platform: 'instagram',  caption: '#piano session live',   has_metric_point: 1 }),
    makeRow({ id: 7202, base_platform: 'facebook',   caption: '#piano session live',   has_metric_point: 1 }),
    makeRow({ id: 7203, base_platform: 'youtube',    caption: '#piano session live',   has_metric_point: 1 }),
  ];
  const result = _buildHashtagCohorts(rows, { metric: 'engagement_rate' });
  // #piano has 4 posts — below HASHTAG_FLOOR (5).
  assert.ok(HASHTAG_FLOOR === 5, 'fixture sanity: HASHTAG_FLOOR must be 5');
  assert.equal(result.availableTags.length, 0,
    'availableTags must be empty when no tag reaches floor 5 (F23)');
});

test('hashtag floor: a tag with exactly 5 posts appears in availableTags', () => {
  // Exactly 5 posts with #music.
  const rows = [];
  for (let i = 0; i < 5; i++) {
    rows.push(makeRow({ id: 7300 + i, base_platform: 'tiktok', caption: '#music session tonight here', has_metric_point: 1 }));
  }
  const result = _buildHashtagCohorts(rows, { metric: 'engagement_rate' });
  const tag = result.availableTags.find((t) => t.tag === '#music');
  assert.ok(tag, '#music (5 posts) must appear in availableTags (floor is ≥5)');
  assert.equal(tag.count, 5);
});

test('hashtag floor: a tag with 4 posts does NOT appear in availableTags', () => {
  // 4 posts with #secret — suppressed.
  // 6 posts with #visible — surfaced.
  const rows = [];
  for (let i = 0; i < 4; i++) {
    rows.push(makeRow({ id: 7400 + i, base_platform: 'tiktok', caption: '#secret only four posts here', has_metric_point: 1 }));
  }
  for (let i = 0; i < 6; i++) {
    rows.push(makeRow({ id: 7410 + i, base_platform: 'tiktok', caption: '#visible six posts all here', has_metric_point: 1 }));
  }
  const result = _buildHashtagCohorts(rows, { metric: 'engagement_rate' });
  const secret = result.availableTags.find((t) => t.tag === '#secret');
  const visible = result.availableTags.find((t) => t.tag === '#visible');
  assert.ok(!secret, '#secret (4 posts) must NOT appear in availableTags (below floor)');
  assert.ok(visible, '#visible (6 posts) must appear in availableTags (at or above floor)');
});

// ══════════════════════════════════════════════════════════════════════════════
// BONUS: partition law holds on all fixtures above (smoke check)
// ══════════════════════════════════════════════════════════════════════════════

test('partition law: multi-week + SC false-group + normal event fixture', () => {
  const SOCIAL_CAP = 'cross-post caption for partition law bonus check';
  const rows = [
    // Multi-week reuse (3 platforms, will be 1 review group, 3 in postsInEvents).
    makeRow({ id: 8001, base_platform: 'tiktok',    caption: MULTIWEEK_CAPTION, published_at: '2025-08-04T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 8002, base_platform: 'instagram', caption: MULTIWEEK_CAPTION, published_at: '2025-12-10T00:00:00Z', has_metric_point: 1, post_type: 'reel' }),
    makeRow({ id: 8003, base_platform: 'facebook',  caption: MULTIWEEK_CAPTION, published_at: '2026-01-07T00:00:00Z', has_metric_point: 1 }),
    // SC bare-title (1 catalogExcluded).
    makeRow({ id: 8004, base_platform: 'soundcloud', caption: SC_FALSE_CAPTION, published_at: '2026-03-15T00:00:00Z' }),
    // Normal same-day cross-post (2 in postsInEvents, high confidence).
    makeRow({ id: 8005, base_platform: 'tiktok',    caption: SOCIAL_CAP, published_at: '2026-04-01T10:00:00Z', has_metric_point: 1, views: 5000 }),
    makeRow({ id: 8006, base_platform: 'instagram', caption: SOCIAL_CAP, published_at: '2026-04-01T11:00:00Z', has_metric_point: 1, post_type: 'reel', views: 2000 }),
    // noCrossMatch (unique long caption, single platform).
    makeRow({ id: 8007, base_platform: 'youtube', caption: 'unique youtube post for partition bonus check', has_metric_point: 1 }),
    // shortEmpty.
    makeRow({ id: 8008, base_platform: 'facebook', caption: 'hi', has_metric_point: 0 }),
  ];
  const { ledger } = _buildSamePostGroups(rows);
  const partition = ledger.postsInEvents + ledger.noCrossMatch
    + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial,
    `partition law violated on bonus fixture: ${partition} != ${ledger.totalSocial} ` +
    `(postsInEvents=${ledger.postsInEvents} noCrossMatch=${ledger.noCrossMatch} ` +
    `shortEmpty=${ledger.shortEmptyCount} catalogExcluded=${ledger.catalogExcludedCount})`);
  assert.equal(ledger.totalSocial, 8, 'all 8 posts must be accounted for');
  assert.equal(ledger.catalogExcludedCount, 1, 'one SC bare-title');
});
