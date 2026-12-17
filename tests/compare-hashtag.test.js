'use strict';

// compare-hashtag.test.js — Phase 2g (hashtag cohorts) coverage.
//
// Covers COMPARE-SPEC §2 (hashtag section) + reconciliation decisions F23–F26:
//   F23: availableTags floor ≥5, sorted desc count then tag asc; per-platform counts
//        table ships once for renderer rescoping.
//   F24: overlapCount + overlapPctA/B (posts carrying BOTH); exclusive toggle
//        (A-not-B / B-not-A) is adapter-side, but post-set membership is tested here.
//   F25: disjoint flag when A and B share no base_platform in scope.
//   F26: per-platform median per-post value; nulls excluded (never 0); thin (<8).
//
// These tests call _buildHashtagCohorts with PRE-FETCHED row fixtures — no DB.
// Row fixture fields mirror _fetchCandidates output:
//   { id, platform_key, base_platform, post_type, caption, published_at,
//     likes, comments, views, shares, saves, has_metric_point, handle }
//
// Honesty mandate (COMPARE-SPEC §0.2, enforced everywhere):
//   - null is NEVER 0 in the median (nulls excluded from the calculation).
//   - noData:true when a platform has 0 non-null values.
//   - thin:true when < 8 measurable posts.
//   - Truncated captions suppress chopped phantom tags (e.g. "#fy" from "#fyp…").

const test = require('node:test');
const assert = require('node:assert/strict');

// Stub electron and electron-log so the read-model's require('electron-log') in
// _buildLedger's partition-warning block does not throw outside Electron.
try {
  require.cache[require.resolve('electron')] = {
    id: require.resolve('electron'),
    filename: require.resolve('electron'),
    loaded: true,
    exports: { app: { getPath: () => '/tmp' } },
  };
} catch (_) {}
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const {
  _buildHashtagCohorts,
  _normalizeCaption,
  _computeMetricValue,
  HASHTAG_FLOOR,
  THIN_COHORT_THRESHOLD,
} = require('../electron/v2/read-models/compare-read-model');

// ── Row fixture factory ──────────────────────────────────────────────────────
// Returns a minimal pre-fetched row that _buildHashtagCohorts accepts.
let _nextId = 1;
function makeRow(opts = {}) {
  const id = opts.id ?? _nextId++;
  return {
    id,
    platform_key: opts.platform_key || opts.base_platform || 'tiktok',
    base_platform: opts.base_platform || 'tiktok',
    post_type: opts.post_type || 'video',
    caption: opts.caption ?? '',
    title: opts.title ?? null,
    description: opts.description ?? null,
    published_at: opts.published_at || '2026-01-01T00:00:00Z',
    likes: opts.likes ?? 0,
    comments: opts.comments ?? 0,
    views: opts.views ?? 0,
    shares: opts.shares ?? 0,
    saves: opts.saves ?? 0,
    has_metric_point: opts.has_metric_point ?? 1,
    handle: opts.handle || null,
  };
}

// Build N rows all with the same caption/base_platform, incrementing ids.
function makeRows(n, base = {}) {
  return Array.from({ length: n }, () => makeRow(base));
}


// ── §2.6 / F23 — Tag extraction and the ≥5 floor ───────────────────────────

test('extraction: /#[\\p{L}\\p{N}_]+/gu matches unicode letters, digits, underscores; lowercased', () => {
  // Caption with a unicode letter in a tag, an underscore tag, and a digit tag.
  const row = makeRow({ caption: '#Piano_2026 #café #音楽 normal word' });
  const { availableTags } = _buildHashtagCohorts([row], {});
  // The unicode tags must all appear (floor ≥5 check: with 1 post each these will
  // be suppressed by the floor, so build enough rows).
  // Build 5 rows each with the same unicode-letter tag to confirm the regex matches.
  const rows5 = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#piano_2026 #café #音楽', base_platform: 'tiktok' }),
  );
  const { availableTags: tags5 } = _buildHashtagCohorts(rows5, {});
  const tagStrings = tags5.map((t) => t.tag);
  assert.ok(tagStrings.includes('#piano_2026'), '#piano_2026 (underscore, digit) must be extracted');
  assert.ok(tagStrings.includes('#café'), '#café (accented unicode letter) must be extracted');
  assert.ok(tagStrings.includes('#音楽'), '#音楽 (CJK unicode) must be extracted');
});

test('extraction: tags are lowercased (NFC first, then toLowerCase)', () => {
  // Mix of caps in caption — extraction must lowercase them all and de-dup.
  const rows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#FYP #Fyp #fyp', base_platform: 'tiktok' }),
  );
  const { availableTags } = _buildHashtagCohorts(rows, {});
  const tagStrings = availableTags.map((t) => t.tag);
  // '#FYP' and '#Fyp' must normalize to '#fyp'; there must be exactly one entry.
  assert.ok(tagStrings.includes('#fyp'), '#fyp must appear in available tags');
  assert.ok(!tagStrings.includes('#FYP'), '#FYP (uppercase) must NOT appear as a separate tag');
  assert.ok(!tagStrings.includes('#Fyp'), '#Fyp (mixed) must NOT appear as a separate tag');
});

test('extraction: a post tagged #fyp twice counts once per post (de-dup per post)', () => {
  // A post with "#fyp #fyp" should count as 1 post for #fyp, not 2.
  const rows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#fyp #fyp more text', base_platform: 'tiktok' }),
  );
  const { availableTags } = _buildHashtagCohorts(rows, {});
  const fypEntry = availableTags.find((t) => t.tag === '#fyp');
  assert.ok(fypEntry, '#fyp must appear');
  // 5 posts, each counts once, so count must be exactly 5 (not 10).
  assert.strictEqual(fypEntry.count, 5, 'count must be 5, not 10 (no double-count per post)');
});

test('availableTags floor: a tag on exactly 4 posts is absent; on 5 is present (F23)', () => {
  // 4 posts with #rare, 5 with #common.
  const rows4 = Array.from({ length: 4 }, () =>
    makeRow({ caption: '#rare', base_platform: 'instagram' }),
  );
  const rows5 = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#common', base_platform: 'instagram' }),
  );
  const { availableTags } = _buildHashtagCohorts([...rows4, ...rows5], {});
  const tagStrings = availableTags.map((t) => t.tag);
  assert.ok(!tagStrings.includes('#rare'), 'tag on 4 posts must be below the ≥5 floor');
  assert.ok(tagStrings.includes('#common'), 'tag on 5 posts must pass the ≥5 floor');
});

test('availableTags sorted by count desc then tag asc (F23)', () => {
  // #fyp 7 posts, #piano 5 posts, #music 5 posts — music < piano alphabetically.
  const rows = [
    ...Array.from({ length: 7 }, () => makeRow({ caption: '#fyp' })),
    ...Array.from({ length: 5 }, () => makeRow({ caption: '#piano' })),
    ...Array.from({ length: 5 }, () => makeRow({ caption: '#music' })),
  ];
  const { availableTags } = _buildHashtagCohorts(rows, {});
  // First must be #fyp (most); then #music before #piano (tie broken alphabetically).
  assert.strictEqual(availableTags[0].tag, '#fyp', 'highest count first');
  const twoAndThree = [availableTags[1].tag, availableTags[2].tag];
  assert.deepStrictEqual(twoAndThree, ['#music', '#piano'], 'tie broken asc by tag string');
});

test('perPlatformCounts[tag][base] is correct per base_platform (F23)', () => {
  // #fyp: 3 tiktok + 2 instagram. #music: 4 youtube.
  const rows = [
    ...Array.from({ length: 3 }, () => makeRow({ caption: '#fyp', base_platform: 'tiktok' })),
    ...Array.from({ length: 2 }, () => makeRow({ caption: '#fyp', base_platform: 'instagram' })),
    ...Array.from({ length: 4 }, () => makeRow({ caption: '#music', base_platform: 'youtube' })),
    // add 2 more #music rows so it hits the floor of 5 on youtube
    makeRow({ caption: '#music', base_platform: 'youtube' }),
  ];
  // Note: #fyp has 5 posts total (3+2) → passes floor; #music has 5 on youtube → passes.
  const { perPlatformCounts } = _buildHashtagCohorts(rows, {});
  assert.strictEqual(perPlatformCounts['#fyp']['tiktok'], 3, '#fyp tiktok count = 3');
  assert.strictEqual(perPlatformCounts['#fyp']['instagram'], 2, '#fyp instagram count = 2');
  assert.ok(!perPlatformCounts['#fyp']['youtube'], '#fyp not on youtube');
  assert.strictEqual(perPlatformCounts['#music']['youtube'], 5, '#music youtube count = 5');
  assert.ok(!perPlatformCounts['#music']['tiktok'], '#music not on tiktok');
});


// ── Truncation phantom suppression ──────────────────────────────────────────

test('phantom part-tag suppressed when caption is truncated (e.g. "... #fy…" does not produce #fy)', () => {
  // A caption ending in a partial hashtag after an ellipsis must NOT be extracted.
  // The canonical example from the live DB: '#fyp…' would produce '#fy' if unguarded.
  // We need 5 rows to hit the floor; these MUST NOT produce any partial-tag.
  const rows5Phantom = Array.from({ length: 5 }, () =>
    makeRow({ caption: 'some text #fyp…', base_platform: 'tiktok' }),
  );
  const { availableTags } = _buildHashtagCohorts(rows5Phantom, {});
  const tagStrings = availableTags.map((t) => t.tag);
  // The truncated '#fyp…' → after phantom suppression only '' remains for that tag.
  // '#fy' or '#fyp' (if extracted from the chopped token) must NOT appear.
  assert.ok(!tagStrings.includes('#fy'), '#fy phantom from truncated caption must be suppressed');
  // '#fyp' itself should NOT appear because the truncated caption should suppress
  // the chopped trailing token (the token IS '#fyp…' which is the chopped word).
  // The regex extracts from the text before the ellipsis, so '#fyp' in '#fyp…'
  // is considered the chopped trailing token and should be dropped.
  assert.ok(!tagStrings.includes('#fyp'), '#fyp chopped token must not appear from "... #fyp…"');
});

test('non-truncated captions with #fyp are NOT suppressed', () => {
  // A real, non-truncated '#fyp' must pass through normally.
  const rows = Array.from({ length: 5 }, () =>
    makeRow({ caption: 'some text #fyp #music', base_platform: 'tiktok' }),
  );
  const { availableTags } = _buildHashtagCohorts(rows, {});
  const tagStrings = availableTags.map((t) => t.tag);
  assert.ok(tagStrings.includes('#fyp'), 'real #fyp (non-truncated) must appear');
  assert.ok(tagStrings.includes('#music'), 'real #music (non-truncated) must appear');
});


// ── §2.6 / F24 — Overlap count and percentages ─────────────────────────────

test('overlapCount: posts carrying BOTH tags; overlapPctA = overlap/|A|, overlapPctB = overlap/|B| (F24)', () => {
  // Fixture: A = 10 posts with #piano, B = 8 posts with #fyp, 6 shared (carry both).
  // Expected: overlapCount=6, overlapPctA=6/10=0.6, overlapPctB=6/8=0.75.
  const sharedRows = Array.from({ length: 6 }, () =>
    makeRow({ caption: '#piano #fyp', base_platform: 'tiktok', views: 1000, likes: 100, comments: 10 }),
  );
  const onlyPiano = Array.from({ length: 4 }, () =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', views: 800, likes: 80, comments: 8 }),
  );
  const onlyFyp = Array.from({ length: 2 }, () =>
    makeRow({ caption: '#fyp', base_platform: 'tiktok', views: 600, likes: 60, comments: 6 }),
  );
  // Total: #piano = 10 posts (6 shared + 4 only), #fyp = 8 posts (6 shared + 2 only).
  const rows = [...sharedRows, ...onlyPiano, ...onlyFyp];
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', hashtagB: '#fyp', metric: 'engagement_rate' });

  assert.strictEqual(result.overlapCount, 6, 'overlapCount must be 6');
  assert.ok(
    Math.abs(result.overlapPctA - 0.6) < 0.0001,
    `overlapPctA must be 0.6 (was ${result.overlapPctA})`,
  );
  assert.ok(
    Math.abs(result.overlapPctB - 0.75) < 0.0001,
    `overlapPctB must be 0.75 (was ${result.overlapPctB})`,
  );
});

test('overlapCount: posts with no shared tag → overlapCount=0, pctA=0, pctB=0 (F24)', () => {
  const pianoRows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#piano', base_platform: 'tiktok' }),
  );
  const fypRows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#fyp', base_platform: 'tiktok' }),
  );
  const result = _buildHashtagCohorts([...pianoRows, ...fypRows], {
    hashtagA: '#piano', hashtagB: '#fyp',
  });
  assert.strictEqual(result.overlapCount, 0, 'no shared posts → overlapCount = 0');
  assert.strictEqual(result.overlapPctA, 0, 'overlapPctA = 0/5 = 0');
  assert.strictEqual(result.overlapPctB, 0, 'overlapPctB = 0/5 = 0');
});

test('multi-tag membership: a post in both cohorts counts in BOTH (§2.6 / F24)', () => {
  // The cohortA postCount and cohortB postCount both include the overlapping posts.
  const sharedRows = Array.from({ length: 6 }, () =>
    makeRow({ caption: '#piano #fyp', base_platform: 'tiktok' }),
  );
  const onlyPiano = Array.from({ length: 4 }, () =>
    makeRow({ caption: '#piano', base_platform: 'tiktok' }),
  );
  const onlyFyp = Array.from({ length: 2 }, () =>
    makeRow({ caption: '#fyp', base_platform: 'tiktok' }),
  );
  const result = _buildHashtagCohorts([...sharedRows, ...onlyPiano, ...onlyFyp], {
    hashtagA: '#piano', hashtagB: '#fyp',
  });
  assert.strictEqual(result.cohortA.postCount, 10, 'cohortA must count all 10 #piano posts (including shared)');
  assert.strictEqual(result.cohortB.postCount, 8, 'cohortB must count all 8 #fyp posts (including shared)');
});

test('overlapPctA/B are null when cohortA or cohortB is absent (no tag set)', () => {
  const rows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#piano', base_platform: 'tiktok' }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', hashtagB: null });
  // Only tagA set, no tagB → no overlap computation.
  assert.strictEqual(result.cohortB, null, 'cohortB null when hashtagB not set');
  assert.strictEqual(result.overlapCount, 0, 'overlapCount = 0 with no B');
  assert.strictEqual(result.overlapPctA, null, 'overlapPctA null when B absent');
  assert.strictEqual(result.overlapPctB, null, 'overlapPctB null when B absent');
});


// ── §2.6 / F25 — Disjoint flag ─────────────────────────────────────────────

test('disjoint: cohorts sharing no base_platform → disjoint:true (F25)', () => {
  // #shorts = YouTube-only; #fyp = TikTok-only → disjoint.
  const youtubeRows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#shorts', base_platform: 'youtube' }),
  );
  const tiktokRows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#fyp', base_platform: 'tiktok' }),
  );
  const result = _buildHashtagCohorts([...youtubeRows, ...tiktokRows], {
    hashtagA: '#shorts', hashtagB: '#fyp',
  });
  assert.strictEqual(result.disjoint, true, '#shorts (YouTube-only) vs #fyp (TikTok-only) must be disjoint');
  // The flag must also be set on the individual cohorts.
  assert.strictEqual(result.cohortA.disjoint, true, 'cohortA.disjoint must be true');
  assert.strictEqual(result.cohortB.disjoint, true, 'cohortB.disjoint must be true');
});

test('disjoint:false when cohorts share at least one platform (F25)', () => {
  // Both tags appear on tiktok.
  const rows = [
    ...Array.from({ length: 5 }, () => makeRow({ caption: '#piano', base_platform: 'tiktok' })),
    ...Array.from({ length: 5 }, () => makeRow({ caption: '#fyp', base_platform: 'tiktok' })),
  ];
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', hashtagB: '#fyp' });
  assert.strictEqual(result.disjoint, false, 'tags sharing tiktok must NOT be disjoint');
  assert.strictEqual(result.cohortA.disjoint, false, 'cohortA.disjoint must be false');
  assert.strictEqual(result.cohortB.disjoint, false, 'cohortB.disjoint must be false');
});

test('disjoint:false when cohorts overlap on a platform (F25)', () => {
  // #piano on tiktok+instagram; #fyp on tiktok — they share tiktok → not disjoint.
  const rows = [
    ...Array.from({ length: 5 }, () => makeRow({ caption: '#piano', base_platform: 'tiktok' })),
    ...Array.from({ length: 5 }, () => makeRow({ caption: '#piano', base_platform: 'instagram' })),
    ...Array.from({ length: 5 }, () => makeRow({ caption: '#fyp', base_platform: 'tiktok' })),
  ];
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', hashtagB: '#fyp' });
  assert.strictEqual(result.disjoint, false, 'shared tiktok platform → disjoint:false');
});

test('disjoint is false (not set) when tagB is null — no comparison attempted (F25)', () => {
  const rows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#piano', base_platform: 'youtube' }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano' });
  // With no cohortB there is nothing to compare — disjoint must be false (the
  // field exists but the two-cohort check was never attempted).
  assert.strictEqual(result.disjoint, false, 'disjoint cannot be set with no tagB');
});


// ── §2.6 / F26 — Per-platform median per cohort, nulls excluded ─────────────

test('cohort statistic is median per-post value (robust to viral outlier) (F26)', () => {
  // 9 posts on tiktok with views: [100, 100, 100, 100, 100, 100, 100, 100, 900000]
  // Median (middle value at index 4) = 100; mean would be much higher.
  const views = [100, 100, 100, 100, 100, 100, 100, 100, 900000];
  const rows = views.map((v) =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', views: v, has_metric_point: 1 }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', metric: 'views' });
  const tiktokCell = result.cohortA.perPlatform['tiktok'];
  assert.ok(tiktokCell, 'tiktok cell must exist in perPlatform');
  // Sorted: [100,100,100,100,100,100,100,100,900000] → median = values[4] = 100.
  assert.strictEqual(tiktokCell.median, 100, 'median must be 100, not the mean (outlier excluded from median)');
});

test('nulls excluded from median (F26): null is not treated as 0', () => {
  // 5 posts with views, 3 posts with has_metric_point=0 (no views → null).
  // The median must be computed from only the 5 non-null values.
  const viewRows = [100, 200, 300, 400, 500].map((v) =>
    makeRow({ caption: '#fyp', base_platform: 'tiktok', views: v, has_metric_point: 1 }),
  );
  const nullRows = Array.from({ length: 3 }, () =>
    makeRow({ caption: '#fyp', base_platform: 'tiktok', views: 0, has_metric_point: 0 }),
  );
  const result = _buildHashtagCohorts([...viewRows, ...nullRows], {
    hashtagA: '#fyp', metric: 'views',
  });
  const cell = result.cohortA.perPlatform['tiktok'];
  assert.ok(cell, 'tiktok cell must exist');
  // nonNullCount must be 5 (not 8 — the 3 no-metric-point rows are excluded).
  assert.strictEqual(cell.nonNullCount, 5, 'nonNullCount must exclude the 3 null-view rows');
  // Median of [100,200,300,400,500] = 300.
  assert.strictEqual(cell.median, 300, 'median must be 300 (computed over 5 non-null values, not 8)');
});

test('noData:true when a platform has 0 non-null values (F26)', () => {
  // All posts have has_metric_point=0 → views = null → noData for that platform.
  const rows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#piano', base_platform: 'facebook', views: 0, has_metric_point: 0 }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', metric: 'views' });
  const cell = result.cohortA.perPlatform['facebook'];
  assert.ok(cell, 'facebook cell must exist');
  assert.strictEqual(cell.noData, true, 'noData must be true when all values are null');
  assert.strictEqual(cell.nonNullCount, 0, 'nonNullCount must be 0');
  assert.strictEqual(cell.median, null, 'median must be null (not 0) when all values are null');
});

test('thin:true when the overall cohort has < 8 measurable posts (F26)', () => {
  // 7 posts with actual views → thin overall.
  const rows = Array.from({ length: 7 }, () =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', views: 500, has_metric_point: 1 }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', metric: 'views' });
  assert.strictEqual(result.cohortA.thin, true, 'cohortA.thin must be true with 7 measurable posts');
});

test('thin:false when the overall cohort has >= 8 measurable posts (F26)', () => {
  // 8 posts with actual views → NOT thin.
  const rows = Array.from({ length: 8 }, () =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', views: 500, has_metric_point: 1 }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', metric: 'views' });
  assert.strictEqual(result.cohortA.thin, false, 'cohortA.thin must be false with 8 measurable posts');
});

test('per-platform thin: a platform with 1 measurable post → cell.thin:true (F26)', () => {
  // 1 tiktok post with a view → that platform's cell is thin.
  const row = makeRow({ caption: '#piano', base_platform: 'tiktok', views: 500, has_metric_point: 1 });
  // We need ≥5 rows overall to pass the floor for #piano; add 4 no-metric rows.
  const nullRows = Array.from({ length: 4 }, () =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', views: 0, has_metric_point: 0 }),
  );
  const result = _buildHashtagCohorts([row, ...nullRows], { hashtagA: '#piano', metric: 'views' });
  const cell = result.cohortA.perPlatform['tiktok'];
  // nonNullCount = 1, which is > 0 but < 8 → thin per cell.
  assert.strictEqual(cell.thin, true, 'platform cell with 1 non-null must be thin');
  assert.strictEqual(cell.nonNullCount, 1, 'nonNullCount = 1');
});

test('per-platform thin:false when ≥8 non-null on that platform (F26)', () => {
  const rows = Array.from({ length: 8 }, () =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', views: 200, has_metric_point: 1 }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', metric: 'views' });
  const cell = result.cohortA.perPlatform['tiktok'];
  assert.strictEqual(cell.thin, false, 'cell with 8 non-null must NOT be thin');
  assert.strictEqual(cell.nonNullCount, 8, 'nonNullCount = 8');
});

test('engagement_rate cohort uses median per-post RATE (not pooled total-likes/total-views) (F26 / §3.3)', () => {
  // 5 tiktok posts: [200 views, 10 likes, 5 comments], [100 views, 5 likes, 0 comments], etc.
  // Per-post ER = (likes+comments)/views for each; then take the median.
  const posts = [
    { views: 200, likes: 10, comments: 5 },  // ER = 15/200 = 0.075
    { views: 100, likes: 5, comments: 0 },   // ER = 5/100 = 0.05
    { views: 400, likes: 40, comments: 0 },  // ER = 40/400 = 0.1
    { views: 50,  likes: 5, comments: 5 },   // ER = 10/50 = 0.2
    { views: 1000,likes: 10,comments: 0 },   // ER = 10/1000 = 0.01
  ];
  const rows = posts.map((p) =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', ...p, has_metric_point: 1 }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', metric: 'engagement_rate' });
  const cell = result.cohortA.perPlatform['tiktok'];
  // Sorted per-post ERs: [0.01, 0.05, 0.075, 0.1, 0.2]; median = 0.075.
  // Pooled ER (wrong): (10+5+40+10+5+5+5+0+40+0+10+0) / (200+100+400+50+1000) = 70/1750 ≈ 0.04.
  // They differ significantly, so this test distinguishes the two.
  const expectedMedianER = 0.075;
  assert.ok(
    Math.abs(cell.median - expectedMedianER) < 0.0001,
    `median ER must be ${expectedMedianER} (median per-post rate), got ${cell.median}`,
  );
});

test('FB has no views → engagement_rate is null → excluded from ER median (B7/F26)', () => {
  // Facebook rows: PLATFORMS_NO_VIEWS so views=null → ER=null → excluded from median.
  // 5 FB rows + 5 TikTok rows. FB's ER cell must be noData:true.
  const fbRows = Array.from({ length: 5 }, () =>
    makeRow({
      caption: '#piano', base_platform: 'facebook',
      views: 0, likes: 100, comments: 10, has_metric_point: 1,
    }),
  );
  const tkRows = Array.from({ length: 5 }, () =>
    makeRow({
      caption: '#piano', base_platform: 'tiktok',
      views: 1000, likes: 100, comments: 10, has_metric_point: 1,
    }),
  );
  const result = _buildHashtagCohorts([...fbRows, ...tkRows], {
    hashtagA: '#piano', metric: 'engagement_rate',
  });
  const fbCell = result.cohortA.perPlatform['facebook'];
  assert.ok(fbCell, 'facebook cell must exist in perPlatform');
  assert.strictEqual(fbCell.noData, true, 'FB ER must be noData (views always null)');
  assert.strictEqual(fbCell.median, null, 'FB ER median must be null, never 0');
  assert.strictEqual(fbCell.nonNullCount, 0, 'FB ER nonNullCount must be 0');
  // TikTok must still have a valid median.
  const tkCell = result.cohortA.perPlatform['tiktok'];
  assert.ok(tkCell.median != null, 'TikTok ER median must be non-null');
});


// ── Return shape guards ─────────────────────────────────────────────────────

test('cohortA is null when hashtagA is not set', () => {
  const rows = Array.from({ length: 5 }, () => makeRow({ caption: '#fyp', base_platform: 'tiktok' }));
  const result = _buildHashtagCohorts(rows, {});
  assert.strictEqual(result.cohortA, null, 'cohortA must be null when no hashtagA');
});

test('cohortB is null when hashtagB is not set', () => {
  const rows = Array.from({ length: 5 }, () => makeRow({ caption: '#fyp', base_platform: 'tiktok' }));
  const result = _buildHashtagCohorts(rows, { hashtagA: '#fyp' });
  assert.strictEqual(result.cohortB, null, 'cohortB must be null when no hashtagB');
});

test('empty rows: availableTags is empty, cohorts have 0 posts, overlapCount 0', () => {
  // When the tag is SET but there are no rows, _cohortFor returns an empty-but-valid
  // cohort object (tag is not null, so the cohort is not null). The view must handle
  // postCount:0 as the "no data" empty state rather than a null guard.
  const result = _buildHashtagCohorts([], { hashtagA: '#fyp', hashtagB: '#piano' });
  assert.deepStrictEqual(result.availableTags, [], 'empty rows → empty availableTags');
  // cohortA is NOT null (tag is set); it has postCount:0.
  assert.ok(result.cohortA !== null, 'cohortA is not null when tag is set (even with 0 rows)');
  assert.strictEqual(result.cohortA.postCount, 0, 'cohortA.postCount = 0 with empty rows');
  assert.ok(result.cohortB !== null, 'cohortB is not null when tag is set (even with 0 rows)');
  assert.strictEqual(result.cohortB.postCount, 0, 'cohortB.postCount = 0 with empty rows');
  assert.strictEqual(result.overlapCount, 0, 'no posts → overlapCount 0');
});

test('availableTags is an array of {tag, count} objects', () => {
  const rows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#fyp #music', base_platform: 'tiktok' }),
  );
  const { availableTags } = _buildHashtagCohorts(rows, {});
  for (const entry of availableTags) {
    assert.ok(typeof entry.tag === 'string', 'each entry must have a tag string');
    assert.ok(typeof entry.count === 'number', 'each entry must have a count number');
    assert.ok(entry.tag.startsWith('#'), 'tag must start with #');
  }
});

test('perPlatformCounts ships for all tags (not just floor-passing ones) — for renderer rescoping (F23)', () => {
  // A tag on 3 posts (below floor) must still appear in perPlatformCounts for rescoping.
  const rows = [
    ...Array.from({ length: 3 }, () => makeRow({ caption: '#rare', base_platform: 'tiktok' })),
    ...Array.from({ length: 5 }, () => makeRow({ caption: '#common', base_platform: 'tiktok' })),
  ];
  const { perPlatformCounts } = _buildHashtagCohorts(rows, {});
  // #rare is below the floor (3 < 5) but perPlatformCounts must still carry it
  // so the renderer can rescope when the platform filter changes.
  assert.ok('#rare' in perPlatformCounts, '#rare must appear in perPlatformCounts even though below floor');
  assert.ok('#common' in perPlatformCounts, '#common must appear in perPlatformCounts');
});


// ── Honesty: null cell is never 0 for views-absent platforms ─────────────────

test('null !== 0: a platform with 0 metric-point rows renders null median, NOT 0 (§0.2)', () => {
  // 5 rows on tiktok with caption #piano but has_metric_point=0 → no metrics.
  const rows = Array.from({ length: 5 }, () =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', views: 0, likes: 0, comments: 0, has_metric_point: 0 }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', metric: 'views' });
  const cell = result.cohortA.perPlatform['tiktok'];
  assert.strictEqual(cell.median, null, 'median must be null, never 0, when no metric points');
  assert.strictEqual(cell.noData, true, 'noData must be true');
});

test('median is computed correctly for even number of values (interpolated middle)', () => {
  // Even count: 4 values [10, 20, 30, 40] → median = (20+30)/2 = 25.
  const vals = [10, 20, 30, 40];
  const rows = vals.map((v) =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', views: v, has_metric_point: 1 }),
  );
  // Add 1 extra row to hit floor=5.
  rows.push(makeRow({ caption: '#piano', base_platform: 'youtube', views: 50, has_metric_point: 1 }));
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', metric: 'views' });
  const cell = result.cohortA.perPlatform['tiktok'];
  assert.strictEqual(cell.median, 25, 'even-count median: (20+30)/2 = 25');
});

test('median for odd count: middle value (no interpolation)', () => {
  // 5 values [10, 20, 30, 40, 50] → median = 30.
  const vals = [50, 10, 30, 40, 20]; // deliberately unordered
  const rows = vals.map((v) =>
    makeRow({ caption: '#piano', base_platform: 'tiktok', views: v, has_metric_point: 1 }),
  );
  const result = _buildHashtagCohorts(rows, { hashtagA: '#piano', metric: 'views' });
  const cell = result.cohortA.perPlatform['tiktok'];
  assert.strictEqual(cell.median, 30, 'odd-count median: middle of sorted [10,20,30,40,50] = 30');
});
