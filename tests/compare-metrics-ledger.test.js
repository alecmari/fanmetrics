'use strict';

// COMPARE — metric math + ledger partition (THE HONESTY CORE).
//
// Locks the owner's #1 mandate (COMPARE-SPEC §0): never show inaccurate data,
// never fabricate a number, never silently drop / mis-bucket a post, `null` is
// never `0`. This file covers spec §3 (metric math) + §2.5/§2.8 (ledger,
// feasibility) and reconciliation decisions B7/B8, D15/D16, C12 — the §10 test
// matrix Phase 2d / 2e / 2f rows.
//
// The helpers under test are PURE: they take the pre-fetched plain-object rows
// that `_fetchCandidates` returns (id, platform_key, base_platform, post_type,
// caption, published_at, likes, comments, views, shares, saves,
// has_metric_point, handle, ...). No DB, no electron stub needed — the
// read-model only requires `db-safe` at module load.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  _computeMetricValue,
  _classifyFeasibility,
  _buildLedger,
  _buildSamePostGroups,
  PLATFORMS_NO_VIEWS,
  MIN_AUTO_MATCH_CHARS,
} = require('../electron/v2/read-models/compare-read-model');

// ── Row fixture factory ──────────────────────────────────────────────────────
// Mirrors the shape `_fetchCandidates` emits (COALESCE'd raw metric columns +
// the load-bearing has_metric_point flag). Defaults are a fully-measured
// generic social row; override per-test.
let _autoId = 1000;
function row(over = {}) {
  return {
    id: over.id != null ? over.id : _autoId++,
    platform_key: 'generic_main',
    base_platform: 'tiktok',
    post_type: null,
    caption: 'a sufficiently long caption to auto-group across',
    title: null,
    description: null,
    published_at: '2026-05-01T12:00:00.000Z',
    url: null,
    handle: 'generic',
    platform_label: 'Generic',
    profile_url: null,
    likes: 0,
    comments: 0,
    views: 0,
    shares: 0,
    saves: 0,
    has_metric_point: 1,
    ...over,
  };
}

// =============================================================================
// §3 / B7 / B8 — _computeMetricValue: null-honesty metric math (Phase 2d)
// =============================================================================

test('no has_metric_point → null for EVERY metric (392 case), never 0', () => {
  // Even though COALESCE'd columns carry numbers, no real measurement means
  // EVERY metric is null. A `?? 0` anywhere here would fabricate a 0.
  const r = row({ has_metric_point: 0, likes: 50, comments: 10, views: 9000 });
  for (const m of ['engagement_rate', 'views', 'likes', 'comments', 'total_engagement']) {
    assert.equal(_computeMetricValue(r, m), null, `${m} must be null with no metric point`);
  }
});

test('views measured iff > 0 (B7): views=0 → null, NOT a real 0', () => {
  const zero = row({ base_platform: 'tiktok', views: 0, has_metric_point: 1 });
  assert.equal(_computeMetricValue(zero, 'views'), null,
    'a fabricated COALESCE(views,0) must null out, never render as a real 0');
  const real = row({ base_platform: 'tiktok', views: 1, has_metric_point: 1 });
  assert.equal(_computeMetricValue(real, 'views'), 1, 'a genuine >0 view count is measured');
});

test('facebook views → real value flows through (FB removed from PLATFORMS_NO_VIEWS)', () => {
  assert.ok(!PLATFORMS_NO_VIEWS.has('facebook'), 'facebook is no longer a no-views platform');
  const fb = row({ base_platform: 'facebook', views: 12345, has_metric_point: 1 });
  assert.equal(_computeMetricValue(fb, 'views'), 12345,
    'facebook reports real views now — a genuine value is preserved');
  // A views=0 FB arm still yields null via the B7 "measured iff > 0" rule.
  const fbZero = row({ base_platform: 'facebook', views: 0, has_metric_point: 1 });
  assert.equal(_computeMetricValue(fbZero, 'views'), null, 'a 0-view FB arm is still not a measurement');
});

test('bluesky views → null even when a value is present (PLATFORMS_NO_VIEWS, B7)', () => {
  assert.ok(PLATFORMS_NO_VIEWS.has('bluesky'));
  const bs = row({ base_platform: 'bluesky', views: 500, has_metric_point: 1 });
  assert.equal(_computeMetricValue(bs, 'views'), null);
});

test('bluesky all-null stays null end-to-end (null ?? 0 nowhere)', () => {
  // A bluesky row with no likes/comments/views and no metric point must never
  // collapse to 0 on any metric.
  const bs = row({
    base_platform: 'bluesky', has_metric_point: 0,
    likes: 0, comments: 0, views: 0,
  });
  for (const m of ['engagement_rate', 'views', 'likes', 'comments', 'total_engagement']) {
    assert.equal(_computeMetricValue(bs, m), null, `bluesky ${m} stays null`);
  }
});

test('instagram non-reel post_type → views null (and engagement_rate null); likes still captured', () => {
  // Genuine non-reels (image / generic Post, no /reel/ url): the IG view-bearing
  // gate does NOT fire, so views null regardless of the stored number.
  // HARD-017: 'video' is REMOVED from this non-reel list — the scraper stores IG
  // Reels as post_type='video' (media_type=VIDEO), so 'video' is now view-bearing
  // and is covered by its own test below. This loop keeps only the genuinely
  // non-view-bearing IG post types.
  for (const pt of ['image', 'Post']) {
    const ig = row({ base_platform: 'instagram', post_type: pt, views: 9999, has_metric_point: 1, likes: 100, comments: 5 });
    assert.equal(_computeMetricValue(ig, 'views'), null, `IG post_type='${pt}' is non-reel → views null`);
    assert.equal(_computeMetricValue(ig, 'engagement_rate'), null, `IG '${pt}' ER null (no view base)`);
    // ...but likes/comments are still captured (B7 only nulls views):
    assert.equal(_computeMetricValue(ig, 'likes'), 100, `IG '${pt}' likes still captured`);
    assert.equal(_computeMetricValue(ig, 'comments'), 5);
  }
});

test("HARD-017: instagram post_type='video' (the scraper's Reel typing) with views>0 → views + ER, NOT null", () => {
  // The scraper stores IG Reels as post_type='video' when media_type=VIDEO. The
  // old 'reel'-only gate nulled these real Reel views (210 mis-gated, 21 with
  // collected views>0). They must surface as the real measured value.
  const ig = row({ base_platform: 'instagram', post_type: 'video', views: 100000, likes: 4000, comments: 1000, has_metric_point: 1 });
  assert.equal(_computeMetricValue(ig, 'views'), 100000,
    "IG post_type='video' is the scraper's Reel typing → views must be the real measured count");
  const er = _computeMetricValue(ig, 'engagement_rate');
  assert.ok(er != null && Number.isFinite(er) && er > 0,
    'engagement_rate must be finite (not null/NaN) when IG video has real views');
  assert.equal(er, (4000 + 1000) / 100000, 'ER = (likes+comments)/views');
});

test("HARD-017: instagram /reel/ permalink with post_type absent → view-bearing via url", () => {
  // Defense-in-depth: even if post_type is null/unexpected, a /reel/ permalink
  // identifies a Reel, so its real views must not be nulled.
  const ig = row({ base_platform: 'instagram', post_type: null, url: 'https://www.instagram.com/reel/Cabc123/', views: 50000, likes: 2000, comments: 500, has_metric_point: 1 });
  assert.equal(_computeMetricValue(ig, 'views'), 50000, 'IG /reel/ url → views measured');
  assert.ok(_computeMetricValue(ig, 'engagement_rate') > 0, 'ER computable for /reel/ url Reel');
});

test('HARD-017: IG video gate is still VALUE-honest — views=0 → null (no fabricated 0)', () => {
  // Un-gating post_type='video' must NOT fabricate a 0: the B7 value rule still
  // nulls a video row whose real captured views are 0.
  const ig = row({ base_platform: 'instagram', post_type: 'video', views: 0, likes: 10, comments: 2, has_metric_point: 1 });
  assert.equal(_computeMetricValue(ig, 'views'), null,
    'IG video with real views=0 → null via the B7 value rule, never a fabricated 0');
  assert.equal(_computeMetricValue(ig, 'engagement_rate'), null, 'ER null when views=0');
  assert.equal(_computeMetricValue(ig, 'likes'), 10, 'likes still captured');
});

test("instagram capital 'Reel' is treated as a reel (case-insensitive); the B7 VALUE rule nulls it", () => {
  // Spec §3.2 footnote: the 51 capital-'Reel' rows have views NULL→0 in the DB,
  // and "pass through as null correctly" via the value-based rule — NOT via the
  // post_type-case guard (`'Reel'.toLowerCase() === 'reel'`, so the non-reel
  // guard does NOT fire). So with the real-data views=0, views nulls out:
  const realData = row({ base_platform: 'instagram', post_type: 'Reel', views: 0, likes: 50, comments: 5, has_metric_point: 1 });
  assert.equal(_computeMetricValue(realData, 'views'), null,
    "capital 'Reel' with views=0 (its real DB state) → null via the B7 value rule");
  assert.equal(_computeMetricValue(realData, 'engagement_rate'), null);
  assert.equal(_computeMetricValue(realData, 'likes'), 50, 'likes still captured');
});

test("instagram lowercase 'reel' with views>0 → views + engagement_rate computable", () => {
  const ig = row({ base_platform: 'instagram', post_type: 'reel', views: 1000, likes: 90, comments: 10, has_metric_point: 1 });
  assert.equal(_computeMetricValue(ig, 'views'), 1000, 'lowercase reel has real views');
  assert.equal(_computeMetricValue(ig, 'engagement_rate'), 0.10, 'reel ER computes off real views');
});

test('engagement_rate = (likes+comments)/views; comments are NOT dropped (B8 precedence guard)', () => {
  // THE precedence bug guard: likes=90, comments=10, views=1000 must be EXACTLY
  // 0.10. A `likes ?? 0 + comments ?? 0` without parens would compute
  // likes + (comments ?? 0)/views or drop comments → 0.09, exposing the bug.
  const r = row({ base_platform: 'tiktok', likes: 90, comments: 10, views: 1000, has_metric_point: 1 });
  assert.equal(_computeMetricValue(r, 'engagement_rate'), 0.10,
    'comments must be summed into the numerator — exactly (90+10)/1000');
});

test('engagement_rate with views<=0 or null → null (divide-by-zero never NaN, never 0)', () => {
  const zeroViews = row({ base_platform: 'tiktok', likes: 5, comments: 5, views: 0, has_metric_point: 1 });
  assert.equal(_computeMetricValue(zeroViews, 'engagement_rate'), null,
    'ER off a zero/null base is null, never NaN, never a real 0');
  const fb = row({ base_platform: 'facebook', likes: 50, comments: 50, views: 0, has_metric_point: 1 });
  assert.equal(_computeMetricValue(fb, 'engagement_rate'), null,
    'FB all-null views → engagement_rate null');
  // But the engagement_rate result must never be NaN:
  assert.equal(Number.isNaN(_computeMetricValue(zeroViews, 'engagement_rate')), false);
});

test('FB all-null views → ER null; likes/comments/total_engagement still return values', () => {
  const fb = row({ base_platform: 'facebook', likes: 200, comments: 34, views: 0, has_metric_point: 1 });
  assert.equal(_computeMetricValue(fb, 'engagement_rate'), null, 'no view base → no ER');
  assert.equal(_computeMetricValue(fb, 'views'), null, 'a 0-view FB arm is null (B7 measured-iff->0)');
  assert.equal(_computeMetricValue(fb, 'likes'), 200, 'FB likes captured');
  assert.equal(_computeMetricValue(fb, 'comments'), 34, 'FB comments captured');
  assert.equal(_computeMetricValue(fb, 'total_engagement'), 234,
    'FB still has a total_engagement (this is the metric that includes Facebook — C12)');
});

test('total_engagement = (likes??0)+(comments??0); FB with 0 views still has a total', () => {
  const fb = row({ base_platform: 'facebook', likes: 351, comments: 100, views: 0, has_metric_point: 1 });
  assert.equal(_computeMetricValue(fb, 'total_engagement'), 451);
});

test('total_engagement null ONLY when BOTH likes and comments are null', () => {
  // has_metric_point present but both component columns explicitly null (the
  // only way total_engagement is null — never when one is a real number).
  const both = row({ base_platform: 'tiktok', likes: null, comments: null, has_metric_point: 1 });
  assert.equal(_computeMetricValue(both, 'total_engagement'), null, 'both null → total null');

  const likesOnly = row({ base_platform: 'tiktok', likes: 7, comments: null, has_metric_point: 1 });
  assert.equal(_computeMetricValue(likesOnly, 'total_engagement'), 7,
    'one real component → total is that value, not null (the other counts as 0)');

  const commentsOnly = row({ base_platform: 'tiktok', likes: null, comments: 4, has_metric_point: 1 });
  assert.equal(_computeMetricValue(commentsOnly, 'total_engagement'), 4);
});

test('unknown metric key → null (no fabrication)', () => {
  assert.equal(_computeMetricValue(row({ has_metric_point: 1 }), 'shares'), null);
  assert.equal(_computeMetricValue(row({ has_metric_point: 1 }), 'bogus'), null);
});

test('null row → null for every metric (defensive)', () => {
  for (const m of ['engagement_rate', 'views', 'likes', 'comments', 'total_engagement']) {
    assert.equal(_computeMetricValue(null, m), null);
    assert.equal(_computeMetricValue(undefined, m), null);
  }
});

// =============================================================================
// §3.5 / D — _classifyFeasibility: graceful per-group metric downgrade (Phase 2e)
// =============================================================================

test("feasibility: 0 metric points → 'no_metrics'", () => {
  const rows = [
    row({ base_platform: 'tiktok', has_metric_point: 0 }),
    row({ base_platform: 'instagram', has_metric_point: 0 }),
  ];
  assert.equal(_classifyFeasibility(rows), 'no_metrics');
});

test("feasibility: ≥2 view arms → 'er'", () => {
  const rows = [
    row({ base_platform: 'tiktok', views: 1000, has_metric_point: 1 }),
    row({ base_platform: 'youtube', views: 500, has_metric_point: 1 }),
  ];
  assert.equal(_classifyFeasibility(rows), 'er');
});

test("feasibility: exactly 1 view arm → 'er_partial'", () => {
  // tiktok has views; bluesky never does (no impression metric → views nulled).
  const rows = [
    row({ base_platform: 'tiktok', views: 1000, has_metric_point: 1 }),
    row({ base_platform: 'bluesky', views: 1234, has_metric_point: 1, likes: 5, comments: 5 }),
  ];
  assert.equal(_classifyFeasibility(rows), 'er_partial');
});

test("feasibility: 0 view arms (Bluesky + IG-photo) → 'total_only'", () => {
  // Bluesky (no views) + an Instagram NON-reel (views nulled by B7). Both have
  // metric points, neither has a measurable view → total engagement only.
  // (Facebook is NOT used here anymore — it reports real views now.)
  const rows = [
    row({ base_platform: 'bluesky', views: 9999, likes: 100, comments: 20, has_metric_point: 1 }),
    row({ base_platform: 'instagram', post_type: 'image', views: 0, likes: 80, comments: 10, has_metric_point: 1 }),
  ];
  assert.equal(_classifyFeasibility(rows), 'total_only');
});

test('feasibility: a views=0 arm does NOT count as a view arm (B7 boundary)', () => {
  // One real view arm + one tiktok with views=0 (fabricated) → still er_partial,
  // proving 0 is not silently counted as "has views".
  const rows = [
    row({ base_platform: 'tiktok', views: 5000, has_metric_point: 1 }),
    row({ base_platform: 'youtube', views: 0, has_metric_point: 1 }),
  ];
  assert.equal(_classifyFeasibility(rows), 'er_partial');
});

test('feasibility: empty / non-array rows → no_metrics (never throws)', () => {
  assert.equal(_classifyFeasibility([]), 'no_metrics');
  assert.equal(_classifyFeasibility(null), 'no_metrics');
});

// =============================================================================
// §2.5 / D15 / D16 — _buildLedger: the TRUE PARTITION (Phase 2f)
// =============================================================================

// Helper: a caption guaranteed to clear the ≥12-char auto-group floor.
const LONG_A = 'first long cross-posted caption here';   // groups across platforms
const LONG_B = 'second distinct long caption value yes'; // single-platform → noCrossMatch

function partitionSum(l) {
  return l.postsInEvents + l.noCrossMatch + l.shortEmptyCount + l.catalogExcludedCount;
}

test('D16 TRUE PARTITION invariant: postsInEvents+noCrossMatch+shortEmptyCount+catalogExcludedCount === totalSocial', () => {
  // A deliberately mixed universe touching every bucket exactly:
  //  - 2 rows same long caption on DIFFERENT bases → one cross-post event (2 in event)
  //  - 1 row distinct long caption, single base → noCrossMatch
  //  - 1 row empty caption → shortEmptyCount
  //  - 1 row short (<12) caption → shortEmptyCount
  //  - 1 SoundCloud bare title → catalogExcludedCount
  const rawRows = [
    row({ id: 1, base_platform: 'tiktok', caption: LONG_A }),
    row({ id: 2, base_platform: 'instagram', caption: LONG_A }),
    row({ id: 3, base_platform: 'youtube', caption: LONG_B }),
    row({ id: 4, base_platform: 'facebook', caption: '' }),
    row({ id: 5, base_platform: 'facebook', caption: 'short' }), // < 12 chars
    row({ id: 6, base_platform: 'soundcloud', caption: 'Bare Track Title', has_metric_point: 1 }),
  ];
  const { ledger } = _buildSamePostGroups(rawRows);

  assert.equal(ledger.totalSocial, 6, 'every non-deleted social row counted exactly once in totalSocial');
  assert.equal(ledger.postsInEvents, 2, 'the two cross-posted rows landed in an event');
  assert.equal(ledger.noCrossMatch, 1, 'the distinct long-caption single-base row');
  assert.equal(ledger.shortEmptyCount, 2, 'empty + <12-char captions ONLY');
  assert.equal(ledger.catalogExcludedCount, 1, 'SoundCloud bare title is its own counter');
  assert.equal(partitionSum(ledger), ledger.totalSocial,
    'partition law must hold EXACTLY — no post dropped or double-counted');
});

test('catalogExcludedCount is SEPARATE — never folded into shortEmptyCount', () => {
  // A SoundCloud bare title is short AND a catalog title; it must increment ONLY
  // catalogExcludedCount, never shortEmptyCount.
  const rawRows = [
    row({ id: 1, base_platform: 'soundcloud', caption: 'Short Title', has_metric_point: 1 }),
  ];
  const ledger = _buildLedger(rawRows, []);
  assert.equal(ledger.catalogExcludedCount, 1);
  assert.equal(ledger.shortEmptyCount, 0, 'SoundCloud bare title must NOT also count as short/empty');
  assert.equal(partitionSum(ledger), ledger.totalSocial);
});

test('shortEmptyCount counts ONLY null/empty/<12-char captions', () => {
  const rawRows = [
    row({ id: 1, base_platform: 'tiktok', caption: null }),       // null
    row({ id: 2, base_platform: 'tiktok', caption: '' }),         // empty
    row({ id: 3, base_platform: 'tiktok', caption: '   ' }),      // whitespace-only → empty
    row({ id: 4, base_platform: 'tiktok', caption: 'tiny' }),     // < 12 chars
    row({ id: 5, base_platform: 'tiktok', caption: 'exactly12chr' }), // 12 chars → NOT short (>=12)
  ];
  const ledger = _buildLedger(rawRows, []);
  assert.ok('exactly12chr'.length === MIN_AUTO_MATCH_CHARS, 'fixture sanity: 12-char boundary');
  assert.equal(ledger.shortEmptyCount, 4, 'null/empty/whitespace/<12 count; the 12-char one does NOT');
  assert.equal(ledger.noCrossMatch, 1, 'the >=12 single-base caption is noCrossMatch, not short');
});

test('crossPostEvents === highConf + medConf + reviewCount (events, not posts)', () => {
  const groups = [
    { confidence: 'high', rows: [row({ id: 1 }), row({ id: 2 })] },
    { confidence: 'medium', rows: [row({ id: 3 }), row({ id: 4 })] },
    { confidence: 'review', rows: [row({ id: 5 }), row({ id: 6 })] },
    { confidence: 'high', rows: [row({ id: 7 }), row({ id: 8 })] },
  ];
  const rawRows = groups.flatMap((g) => g.rows);
  const ledger = _buildLedger(rawRows, groups);
  assert.equal(ledger.highConf, 2);
  assert.equal(ledger.medConf, 1);
  assert.equal(ledger.reviewCount, 1);
  assert.equal(ledger.crossPostEvents, ledger.highConf + ledger.medConf + ledger.reviewCount);
  assert.equal(ledger.crossPostEvents, 4, 'events, not posts (8 posts → 4 events)');
});

test('medConf is surfaced separately, NOT folded into reviewCount (D16)', () => {
  const groups = [
    { confidence: 'medium', rows: [row({ id: 1 }), row({ id: 2 })] },
  ];
  const ledger = _buildLedger([row({ id: 1 }), row({ id: 2 })], groups);
  assert.equal(ledger.medConf, 1, 'medium-confidence event is counted as medConf');
  assert.equal(ledger.reviewCount, 0, 'and must NOT be silently folded into reviewCount');
});

test('noMetricsCount is ORTHOGONAL: a no-metrics post in an event is counted in BOTH', () => {
  // A cross-post event whose rows have NO metric points. The rows are still in
  // the event (postsInEvents) AND annotated as no-metrics (noMetricsCount).
  // noMetricsCount is NOT a partition term.
  const groups = [
    { confidence: 'high', rows: [
      row({ id: 1, has_metric_point: 0 }),
      row({ id: 2, has_metric_point: 0 }),
    ] },
  ];
  const rawRows = [row({ id: 1, has_metric_point: 0 }), row({ id: 2, has_metric_point: 0 })];
  const ledger = _buildLedger(rawRows, groups);
  assert.equal(ledger.postsInEvents, 2, 'no-metrics posts still land in the event');
  assert.equal(ledger.noMetricsCount, 2, 'and are ALSO annotated as no-metrics');
  assert.equal(partitionSum(ledger), ledger.totalSocial,
    'noMetricsCount must NOT be added to the partition (orthogonal annotation)');
});

test('noCrossMatch: single-platform / same-base-only caption surfaces as its own segment', () => {
  const rawRows = [
    row({ id: 1, base_platform: 'tiktok', caption: 'a lonely long caption no twin' }),
  ];
  const ledger = _buildLedger(rawRows, []);
  assert.equal(ledger.noCrossMatch, 1);
  assert.equal(ledger.shortEmptyCount, 0);
  assert.equal(ledger.catalogExcludedCount, 0);
  assert.equal(partitionSum(ledger), ledger.totalSocial);
});

test('empty universe → zeroed ledger, partition law holds trivially', () => {
  const ledger = _buildLedger([], []);
  assert.equal(ledger.totalSocial, 0);
  assert.equal(ledger.crossPostEvents, 0);
  assert.equal(partitionSum(ledger), 0);
});

test('ledger never throws on non-array inputs (defensive)', () => {
  assert.doesNotThrow(() => _buildLedger(null, null));
  const ledger = _buildLedger(null, null);
  assert.equal(ledger.totalSocial, 0);
});

test('a SoundCloud post WITH a hashtag is NOT catalog-excluded (genuine social content)', () => {
  // Guards against over-eager catalog exclusion silently dropping a real post.
  const rawRows = [
    row({ id: 1, base_platform: 'soundcloud', caption: 'new track out now #release', has_metric_point: 1 }),
  ];
  const ledger = _buildLedger(rawRows, []);
  assert.equal(ledger.catalogExcludedCount, 0, 'hashtag → genuine content, not bare catalog title');
  assert.equal(partitionSum(ledger), ledger.totalSocial, 'still partitioned (as noCrossMatch here)');
});
