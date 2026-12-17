'use strict';

// compare-adversarial-edges.test.js — NASTY real-data edge coverage for the
// COMPARE honesty mandate (COMPARE-SPEC §0.2, COMPARE-RECONCILIATION B/D/F).
//
// These are deliberately NOT duplicates of compare-grouping / compare-metrics-
// ledger / compare-hashtag / compare-adapter. They hunt the edges those files do
// NOT pin: NFC combining-mark tag unification, emoji/numeric/prefix tag bounds,
// same-base dedupe that would mask a MEASURED arm, ledger partition under the
// dropped-extra path, sort stability under NaN-recency, the >120-char truncated
// caption double-ellipsis (H31), overlap-percent exactness, and the two adapter
// gaps the spec promises but the current VM does not deliver (exclusive cohorts,
// combinePlatforms pooling).
//
// Tests assert SPEC-CORRECT behaviour. A few are EXPECTED to fail against the
// current source — they document a real honesty defect for the orchestrator to
// fix (the exclusive-cohort relabel signal). Each such test is tagged
// `[DEFECT]` in its title so the failure is self-describing.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// electron-log is required lazily inside _buildLedger's partition-warning block.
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
  _buildHashtagCohorts,
  _normalizeCaption,
} = require('../electron/v2/read-models/compare-read-model');

async function loadAdapter() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'compare-adapter.js')
  );
}

// ── Row fixture (mirrors _fetchCandidates output) ────────────────────────────
let _id = 5000;
function row(o = {}) {
  return {
    id: o.id != null ? o.id : _id++,
    platform_key: o.platform_key || o.base_platform || 'tiktok',
    base_platform: o.base_platform || 'tiktok',
    post_type: o.post_type ?? null,
    caption: o.caption ?? null,
    title: o.title ?? null,
    description: o.description ?? null,
    published_at: o.published_at ?? '2026-01-01T00:00:00Z',
    url: null,
    handle: o.handle ?? null,
    platform_label: o.platform_label ?? null,
    profile_url: null,
    likes: o.likes ?? 0,
    comments: o.comments ?? 0,
    views: o.views ?? 0,
    shares: o.shares ?? 0,
    saves: o.saves ?? 0,
    has_metric_point: o.has_metric_point ?? 0,
  };
}

// Adapter fixtures (rows carry pre-computed `metrics`, as loadCompare emits).
function arow(o = {}) {
  return {
    id: o.id,
    platform_key: o.platform_key || o.base_platform,
    base_platform: o.base_platform,
    post_type: o.post_type || 'video',
    caption: o.caption ?? 'caption',
    title: null, description: null,
    published_at: o.published_at ?? '2026-01-01T00:00:00Z',
    handle: o.handle || null, platform_label: o.platform_label || null, url: null,
    likes: 0, comments: 0, views: 0, shares: 0, saves: 0, has_metric_point: 1,
    metrics: o.metrics || { engagement_rate: null, views: null, likes: null, comments: null, total_engagement: null },
  };
}
function group(o = {}) {
  return {
    groupKey: o.groupKey || 'k', overrideKey: o.overrideKey || '1,2',
    rows: o.rows, droppedExtras: o.droppedExtras || {},
    confidence: o.confidence || 'high', spanDays: o.spanDays ?? null,
    wasTruncated: !!o.wasTruncated, isShortCaption: false,
    reviewReason: o.reviewReason || null, feasibility: o.feasibility || 'er',
  };
}
function loadData(groups, over = {}) {
  return { ok: true, split: 'same-post', groups, ledger: {}, generatedAt: 'x', ...over };
}
function state(o = {}) {
  return {
    metric: 'total_engagement', split: 'same-post', platforms: [], sort: 'gap',
    exclusive: false, combinePlatforms: false, overrides: new Map(), ...o,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 1 — Unicode tag unification & boundaries (the normalization-gap hunt)
// ═════════════════════════════════════════════════════════════════════════════

test('NFC unifies a combining-mark tag: decomposed #cafe\\u0301 and precomposed #café are ONE tag', () => {
  const decomposed = '#café';   // e + U+0301 combining acute
  const precomposed = '#café';    // precomposed é
  assert.notEqual(decomposed, precomposed, 'fixture sanity: the two byte sequences differ pre-NFC');
  const rows = [
    ...[1, 2].map((id) => row({ id, base_platform: 'tiktok', caption: decomposed })),
    ...[3, 4, 5].map((id) => row({ id, base_platform: 'tiktok', caption: precomposed })),
  ];
  const { availableTags } = _buildHashtagCohorts(rows, {});
  const cafe = availableTags.filter((t) => t.tag.normalize('NFC') === '#café');
  assert.equal(cafe.length, 1, 'decomposed + precomposed café must collapse to ONE tag (NFC), not two');
  assert.equal(cafe[0].count, 5, 'all 5 café posts count in the single unified tag');
});

test('tag extraction is whole-token: #a does NOT match posts tagged only #ab (no prefix bleed)', () => {
  const abRows = [10, 11, 12, 13, 14].map((id) => row({ id, base_platform: 'tiktok', caption: '#ab body' }));
  const r = _buildHashtagCohorts(abRows, { hashtagA: '#a', hashtagB: '#ab' });
  assert.equal(r.cohortA.postCount, 0, '#a must not prefix-match #ab posts');
  assert.equal(r.cohortB.postCount, 5, '#ab matches its own posts');
});

test('emoji directly abutting a tag does not corrupt extraction (🔥#piano → #piano)', () => {
  const rows = [20, 21, 22, 23, 24].map((id) => row({ id, base_platform: 'tiktok', caption: '\u{1F525}#piano fire' }));
  const { availableTags } = _buildHashtagCohorts(rows, {});
  assert.deepEqual(availableTags.map((t) => t.tag), ['#piano'], 'emoji is a clean token boundary');
});

test('a tag whose ONLY non-# body is a combining mark is not silently coerced to a bare "#"', () => {
  // "#́" — a hash followed by a lone combining acute. \p{L}\p{N}_ excludes
  // combining marks, so the regex must NOT yield a degenerate "#" tag.
  const rows = [30, 31, 32, 33, 34].map((id) => row({ id, base_platform: 'tiktok', caption: '#́ text' }));
  const { availableTags } = _buildHashtagCohorts(rows, {});
  assert.ok(!availableTags.some((t) => t.tag === '#'), 'never emit a bare "#" pseudo-tag');
});

// ═════════════════════════════════════════════════════════════════════════════
// 2 — Same-base dedupe must never MASK a measured arm dishonestly
// ═════════════════════════════════════════════════════════════════════════════

test('same-base dedupe keeps the METRIC-bearing row over a metric-less base (no measured arm masked)', () => {
  // base tiktok has NO metrics; tiktok_2 HAS metrics. The representative MUST be
  // the measured one, else a real measurement is hidden behind an empty arm.
  const cap = 'a sufficiently long shared cross-post caption';
  const rows = [
    row({ id: 1, base_platform: 'tiktok', platform_key: 'tiktok', caption: cap, has_metric_point: 0 }),
    row({ id: 2, base_platform: 'tiktok', platform_key: 'tiktok_2', caption: cap, has_metric_point: 1, views: 5000, likes: 50 }),
    row({ id: 3, base_platform: 'instagram', caption: cap, has_metric_point: 1, views: 2000 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  const tkRep = groups[0].rows.find((r) => r.base_platform === 'tiktok');
  assert.equal(tkRep.id, 2, 'the measured tiktok_2 must win the representative slot (E20 has_metric_point first)');
  assert.equal(tkRep.has_metric_point, 1, 'representative arm carries the real measurement');
});

test('a DROPPED same-base extra stays in totalSocial and the partition law still holds exactly', () => {
  // tiktok + tiktok_2 (dropped) + instagram. The dropped tiktok_2 must remain in
  // totalSocial and be accounted by some partition bucket — never vanish.
  const cap = 'another sufficiently long shared caption value';
  const rows = [
    row({ id: 1, base_platform: 'tiktok', platform_key: 'tiktok', caption: cap, has_metric_point: 1, views: 1000 }),
    row({ id: 2, base_platform: 'tiktok', platform_key: 'tiktok_2', caption: cap, has_metric_point: 1, views: 9000 }),
    row({ id: 3, base_platform: 'instagram', caption: cap, has_metric_point: 1, views: 2000 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(groups[0].droppedExtras.tiktok, 1, 'the extra tiktok is recorded as a dropped extra');
  assert.equal(ledger.totalSocial, 3, 'all 3 rows remain counted (nothing silently dropped)');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial, 'partition law holds with the dropped extra accounted exactly once');
  // The dropped extra is NOT double-counted in postsInEvents (only the rep is in the event).
  assert.equal(ledger.postsInEvents, 2, 'only the 2 deduped rows land in the event, not the dropped extra');
});

// ═════════════════════════════════════════════════════════════════════════════
// 3 — Ledger partition under a hostile mix (no bucket leak, no double count)
// ═════════════════════════════════════════════════════════════════════════════

test('partition is EXACT (not just ≥) on a hostile mix incl. a no-metrics post inside an event', () => {
  const xpost = 'cross posted long enough caption to group';
  const rows = [
    row({ id: 1, base_platform: 'tiktok', caption: xpost, has_metric_point: 1, views: 100 }),
    row({ id: 2, base_platform: 'instagram', post_type: 'reel', caption: xpost, has_metric_point: 0 }), // in-event, no metrics
    row({ id: 3, base_platform: 'facebook', caption: 'a distinct long facebook only caption here', has_metric_point: 1 }),
    row({ id: 4, base_platform: 'youtube', caption: '   ', has_metric_point: 0 }),               // whitespace → shortEmpty
    row({ id: 5, base_platform: 'soundcloud', caption: 'Bare Title', has_metric_point: 0 }),       // catalogExcluded
  ];
  const { ledger } = _buildSamePostGroups(rows);
  assert.equal(ledger.totalSocial, 5);
  assert.equal(ledger.postsInEvents, 2, 'the two cross-post rows (incl. the no-metrics arm)');
  assert.equal(ledger.noCrossMatch, 1, 'the facebook-only long caption');
  assert.equal(ledger.shortEmptyCount, 1, 'the whitespace-only caption');
  assert.equal(ledger.catalogExcludedCount, 1, 'the soundcloud bare title');
  assert.equal(ledger.noMetricsCount, 3, 'orthogonal: ids 2,4,5 have no metric point');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial, 'EXACT partition — every post in exactly one bucket');
});

// ═════════════════════════════════════════════════════════════════════════════
// 4 — Adapter sort never loses or duplicates a group (NaN-comparator safety)
// ═════════════════════════════════════════════════════════════════════════════

test('sort=gap with identical gaps preserves BOTH groups (no loss, no dup)', async () => {
  const { shapeComparePage } = await loadAdapter();
  const mk = (gk, ids) => group({
    groupKey: gk, overrideKey: ids.join(','),
    rows: [
      arow({ id: ids[0], base_platform: 'tiktok', metrics: { engagement_rate: null, views: null, likes: 0, comments: 0, total_engagement: 100 } }),
      arow({ id: ids[1], base_platform: 'instagram', post_type: 'reel', metrics: { engagement_rate: null, views: null, likes: 0, comments: 0, total_engagement: 50 } }),
    ],
  });
  const vm = shapeComparePage(loadData([mk('aaa', [1, 2]), mk('bbb', [3, 4])]), state({ sort: 'gap' }));
  assert.equal(vm.events.length, 2, 'both equal-gap events survive the sort');
  assert.deepEqual([...new Set(vm.events.map((e) => e.groupKey))].sort(), ['aaa', 'bbb'], 'no group duplicated');
});

test('sort=gap with ALL non-comparable, undated groups (recency=-Infinity) loses no group', async () => {
  const { shapeComparePage } = await loadAdapter();
  // No published_at and no measurable ER on either arm → both _gap=null and
  // _recency=-Infinity → the comparator can return NaN; the result must still
  // contain both events exactly once.
  const mk = (gk, ids) => group({
    groupKey: gk, overrideKey: ids.join(','), feasibility: 'total_only',
    rows: [
      arow({ id: ids[0], base_platform: 'facebook', published_at: null, metrics: { engagement_rate: null, views: null, likes: 1, comments: 1, total_engagement: 2 } }),
      arow({ id: ids[1], base_platform: 'instagram', post_type: 'image', published_at: null, metrics: { engagement_rate: null, views: null, likes: 1, comments: 1, total_engagement: 2 } }),
    ],
  });
  const vm = shapeComparePage(loadData([mk('na', [5, 6]), mk('nb', [7, 8])]), state({ metric: 'engagement_rate', sort: 'gap' }));
  assert.equal(vm.events.length, 2, 'NaN comparator must not drop or duplicate a group');
  assert.deepEqual([...new Set(vm.events.map((e) => e.groupKey))].sort(), ['na', 'nb']);
});

// ═════════════════════════════════════════════════════════════════════════════
// 5 — displayCaption (H31): >120-char all-truncated group → no double ellipsis,
//     never the normalized key
// ═════════════════════════════════════════════════════════════════════════════

test('displayCaption: a >120-char truncated caption yields a single trailing ellipsis, not "……"', async () => {
  const { shapeComparePage } = await loadAdapter();
  const longTrunc = ('word '.repeat(40)).trim() + '…'; // ~199 chars, ends with …
  assert.ok(longTrunc.length > 120, 'fixture is >120 chars');
  const rows = [
    arow({ id: 1, base_platform: 'tiktok', caption: longTrunc, metrics: { engagement_rate: null, views: null, likes: 1, comments: 0, total_engagement: 1 } }),
    arow({ id: 2, base_platform: 'instagram', post_type: 'reel', caption: longTrunc, metrics: { engagement_rate: null, views: null, likes: 1, comments: 0, total_engagement: 1 } }),
  ];
  const vm = shapeComparePage(loadData([group({ rows, wasTruncated: true })]), state());
  const dc = vm.events[0].displayCaption;
  assert.ok(dc.length <= 121, `≤120 raw + 1 ellipsis, got ${dc.length}`);
  assert.ok(!dc.includes('……'), 'no doubled ellipsis');
  assert.ok(dc.endsWith('…'), 'a single trailing ellipsis is preserved (H31)');
  // Must be drawn from the RAW caption text, never the normalized key.
  assert.ok(dc.startsWith('word'), 'displayCaption is the raw caption, never the normalized group key');
});

// ═════════════════════════════════════════════════════════════════════════════
// 6 — Overlap percent exactness (off-by-one hunt, F24)
// ═════════════════════════════════════════════════════════════════════════════

test('overlap percent is exact: 3 shared of |A|=5 / |B|=5 → 0.6 / 0.6 (no off-by-one)', () => {
  const shared = [1, 2, 3].map((id) => row({ id, base_platform: 'tiktok', caption: '#a #b' }));
  const fillA = [4, 5].map((id) => row({ id, base_platform: 'tiktok', caption: '#a' }));
  const fillB = [6, 7].map((id) => row({ id, base_platform: 'tiktok', caption: '#b' }));
  const r = _buildHashtagCohorts([...shared, ...fillA, ...fillB], { hashtagA: '#a', hashtagB: '#b' });
  assert.equal(r.overlapCount, 3, 'exactly 3 posts carry both');
  assert.ok(Math.abs(r.overlapPctA - 0.6) < 1e-12, 'overlapPctA = 3/5');
  assert.ok(Math.abs(r.overlapPctB - 0.6) < 1e-12, 'overlapPctB = 3/5');
});

test('a post carrying a tag TWICE counts once toward overlap (no inflation)', () => {
  // "#a #a #b" must contribute 1 to |A|, 1 to |B|, and 1 to the overlap — not 2.
  const rows = [
    row({ id: 1, base_platform: 'tiktok', caption: '#a #a #b' }),
    ...[2, 3, 4, 5].map((id) => row({ id, base_platform: 'tiktok', caption: '#a' })),
    ...[6, 7, 8, 9].map((id) => row({ id, base_platform: 'tiktok', caption: '#b' })),
  ];
  const r = _buildHashtagCohorts(rows, { hashtagA: '#a', hashtagB: '#b' });
  assert.equal(r.overlapCount, 1, 'the double-#a post counts once in the overlap');
  assert.equal(r.cohortA.postCount, 5, '|A| = the dual post + 4 = 5');
  assert.equal(r.cohortB.postCount, 5, '|B| = the dual post + 4 = 5');
});

// ═════════════════════════════════════════════════════════════════════════════
// 7 — total_engagement: real 0 is a measured 0, not a null (null !== 0, inverse)
// ═════════════════════════════════════════════════════════════════════════════

test('total_engagement of a measured post with 0 likes AND 0 comments is 0, not null', async () => {
  const { shapeComparePage } = await loadAdapter();
  // A genuinely measured row (has_metric_point) with 0 likes + 0 comments has a
  // REAL total of 0 — it must format as a number, never collapse to "—".
  const rows = [
    arow({ id: 1, base_platform: 'tiktok', metrics: { engagement_rate: null, views: null, likes: 0, comments: 0, total_engagement: 0 } }),
    arow({ id: 2, base_platform: 'instagram', post_type: 'reel', metrics: { engagement_rate: null, views: null, likes: 5, comments: 0, total_engagement: 5 } }),
  ];
  const vm = shapeComparePage(loadData([group({ rows })]), state({ metric: 'total_engagement' }));
  const arm = vm.events[0].platforms.find((p) => p.key === 'tiktok');
  assert.equal(arm.metrics.total_engagement, 0, 'a real measured 0 stays 0');
  assert.notEqual(arm.metricsDisplay.total_engagement, '—',
    'a measured 0 must display as a number, never "—" (— is reserved for null/unmeasured)');
});

// ═════════════════════════════════════════════════════════════════════════════
// 8 — [DEFECT] exclusive cohorts: the VM must signal A-not-B so the view can be
//     honest. The current adapter ignores `exclusive` for cohorts (does NOT set
//     cohort.exclusive and leaves the full-overlap medians in place), so a view
//     reading vm.exclusive would relabel "A-not-B" over unchanged overlap numbers.
// ═════════════════════════════════════════════════════════════════════════════

const cohortFixture = () => ({
  ok: true, split: 'hashtag',
  cohortA: {
    tag: '#piano', postCount: 100, withMetrics: 90, thin: false, disjoint: false,
    perPlatform: {
      tiktok: { median: 0.10, count: 50, nonNullCount: 50, thin: false, noData: false },
      instagram: { median: 0.02, count: 50, nonNullCount: 50, thin: false, noData: false },
    },
  },
  cohortB: {
    tag: '#fyp', postCount: 80, withMetrics: 70, thin: false, disjoint: false,
    perPlatform: { tiktok: { median: 0.07, count: 60, nonNullCount: 60, thin: false, noData: false } },
  },
  overlapCount: 70, overlapPctA: 0.70, overlapPctB: 0.875, disjoint: false,
  availableTags: [], perPlatformCounts: {}, ledger: {}, generatedAt: 'x',
});

test('[DEFECT] exclusive=true must mark the cohort exclusive so the view cannot present overlap medians as A-not-B', async () => {
  const { shapeComparePage } = await loadAdapter();
  const vm = shapeComparePage(cohortFixture(), state({ split: 'hashtag', metric: 'engagement_rate', exclusive: true }));
  assert.equal(vm.exclusive, true, 'top-level exclusive flag is threaded');
  // The cohort itself must carry the signal, OR the per-platform medians must be
  // nulled — otherwise the view labels "A-not-B" over the FULL #piano∩#fyp medians
  // (overlap here is 70% of A). Either of these is acceptable; presenting the
  // full-overlap median UNDER an exclusive label is the honesty violation.
  const cohortSignalsExclusive = vm.cohortA && vm.cohortA.exclusive === true;
  const mediansSuppressed = vm.cohortA && vm.cohortA.perPlatform.every((p) => p.median == null);
  assert.ok(cohortSignalsExclusive || mediansSuppressed,
    'with exclusive=true the cohort must EITHER set cohort.exclusive=true OR null its medians — '
    + 'the current VM does neither, so the view would show full-overlap medians under an "A-not-B" label');
});

// ═════════════════════════════════════════════════════════════════════════════
// 9 — combinePlatforms pooling honesty (F26/§3.3): the pooled figure must NOT be
//     presented without the count context that makes median-of-medians honest.
// ═════════════════════════════════════════════════════════════════════════════

test('combinePlatforms pooled figure reports how many platforms contributed (count context for the caveat)', async () => {
  const { shapeComparePage } = await loadAdapter();
  const vm = shapeComparePage(cohortFixture(), state({ split: 'hashtag', metric: 'engagement_rate', combinePlatforms: true }));
  const pooled = vm.cohortA.pooled;
  assert.ok(pooled, 'pooled present when combinePlatforms');
  // median([0.10, 0.02]) = 0.06 — a median OF medians, not a post-weighted pool.
  assert.ok(Math.abs(pooled.median - 0.06) < 1e-12, 'pooled is the median of the per-platform medians');
  // The honesty guard: the VM must expose nonNullCount so the view can caveat
  // "pooled across N platform medians" rather than implying a true per-post pool.
  assert.equal(pooled.nonNullCount, 2, 'pooled.nonNullCount = number of contributing platform medians');
});

test('combinePlatforms pooled median EXCLUDES a noData platform (null !== 0 in the pool)', async () => {
  const { shapeComparePage } = await loadAdapter();
  const fx = cohortFixture();
  fx.cohortA.perPlatform.facebook = { median: null, count: 30, nonNullCount: 0, thin: false, noData: true };
  const vm = shapeComparePage(fx, state({ split: 'hashtag', metric: 'engagement_rate', combinePlatforms: true }));
  const pooled = vm.cohortA.pooled;
  assert.equal(pooled.nonNullCount, 2, 'the noData facebook platform must NOT contribute a 0 to the pool');
  assert.ok(Math.abs(pooled.median - 0.06) < 1e-12, 'pool stays median([0.10,0.02]); null is not pooled as 0');
});

// ═════════════════════════════════════════════════════════════════════════════
// 10 — escapeHtml-readiness: a scraped tag with HTML metacharacters passes
//      through as a raw value (the view escapes; the adapter/read-model must NOT
//      pre-mangle, but must also not strip the danger and hide it).
// ═════════════════════════════════════════════════════════════════════════════

test('a hashtag-like tag cannot contain HTML metacharacters (regex body excludes < > " &)', () => {
  // "#a<b" — the regex /#[\p{L}\p{N}_]+/gu stops at '<', so the extracted tag is
  // "#a", never "#a<b". The view still escapes, but confirm no raw '<' leaks into
  // a tag token that a downstream consumer might trust as safe.
  const rows = [1, 2, 3, 4, 5].map((id) => row({ id, base_platform: 'tiktok', caption: '#a<script> x' }));
  const { availableTags } = _buildHashtagCohorts(rows, {});
  for (const t of availableTags) {
    assert.ok(!/[<>"&]/.test(t.tag), `tag "${t.tag}" must not carry HTML metacharacters`);
  }
});

test('escaped displayCaption path: adapter leaves raw < intact (the VIEW escapes; no pre-escape, H31)', async () => {
  const { shapeComparePage } = await loadAdapter();
  const malicious = '<img src=x onerror=alert(1)> ' + 'y'.repeat(60);
  const rows = [
    arow({ id: 1, base_platform: 'tiktok', caption: malicious, metrics: { engagement_rate: null, views: null, likes: 1, comments: 0, total_engagement: 1 } }),
    arow({ id: 2, base_platform: 'instagram', post_type: 'reel', caption: malicious, metrics: { engagement_rate: null, views: null, likes: 1, comments: 0, total_engagement: 1 } }),
  ];
  const vm = shapeComparePage(loadData([group({ rows })]), state());
  const dc = vm.events[0].displayCaption;
  assert.ok(!dc.includes('&amp;') && !dc.includes('&lt;'),
    'adapter must NOT pre-escape — leaving an &amp; here would be double-escaped by the view (H31)');
});
