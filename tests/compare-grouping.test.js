'use strict';

// compare-grouping.test.js
//
// Covers COMPARE-SPEC §2.3/_normalizeCaption, §2.4/_buildSamePostGroups,
// _isSoundCloudBareTitle, and §2.5/_buildLedger — all using pre-fetched row
// fixtures (no DB needed). Also covers _classifyFeasibility and _computeMetricValue
// null-honesty for the confidence/ledger assertions.
//
// Spec references: E18–E22 (confidence, dedupe, platformCount, same-base),
// G27 (canonical four), D15/D16 (ledger partition law).
// Reconciliation references: A4 (export surface), A5 (overrideKey), B7/B8
// (null-honesty), E18–E22.
//
// IMPORTANT: tests assert SPEC-CORRECT behaviour. Any test listed in the
// `failingAgainstSource` report enforces a spec rule that the current source
// does not satisfy; these are tracked for Phase 3 fixes.

const test = require('node:test');
const assert = require('node:assert/strict');

// ── electron stub (electron-log is required at import time inside the read-model) ─
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

// Stub electron itself in case any transitive dep needs it.
try {
  require.cache[require.resolve('electron')] = {
    id: require.resolve('electron'),
    filename: require.resolve('electron'),
    loaded: true,
    exports: { app: { getPath: () => require('os').tmpdir() } },
  };
} catch (_) {}

const {
  _normalizeCaption,
  _isSoundCloudBareTitle,
  _buildSamePostGroups,
  _buildLedger,
  _classifyFeasibility,
  _computeMetricValue,
  EMPTY_COMPARE,
  MIN_AUTO_MATCH_CHARS,
} = require('../electron/v2/read-models/compare-read-model');

// ── Row fixture factory ────────────────────────────────────────────────────────
// Matches the shape _fetchCandidates returns: plain object with the SQL column names.
let _rowId = 1000;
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

// ══════════════════════════════════════════════════════════════════════════════
// §1 — _normalizeCaption (COMPARE-SPEC §2.3)
// ══════════════════════════════════════════════════════════════════════════════

test('_normalizeCaption: NFC → strip-invisibles → lowercase → collapse whitespace → trim', () => {
  // Simple all-step check with multiple uppercase words and extra spaces.
  const { normalized, wasTruncated } = _normalizeCaption('  Hello   World  ');
  assert.equal(normalized, 'hello world');
  assert.equal(wasTruncated, false);
});

test('_normalizeCaption: strips zero-width characters (U+200B U+200C U+200D U+FEFF)', () => {
  // Build a string with all four targeted zero-width chars.
  const zwsp  = '​';
  const zwnj  = '‌';
  const zwj   = '‍';
  const bom   = '﻿';
  const raw   = `foo${zwsp}bar${zwnj}baz${zwj}qux${bom}`;
  const { normalized } = _normalizeCaption(raw);
  assert.equal(normalized, 'foobarbazqux');
});

test('_normalizeCaption: post id=200 scenario — U+200B presence does not prevent a match', () => {
  // Both captions should normalize to the same string so cross-post grouping works.
  const withZW  = _normalizeCaption('New single out now​').normalized;
  const without = _normalizeCaption('New single out now').normalized;
  assert.equal(withZW, without);
});

test('_normalizeCaption: case-insensitive (#Thestage == #thestage)', () => {
  const a = _normalizeCaption('#Thestage').normalized;
  const b = _normalizeCaption('#thestage').normalized;
  assert.equal(a, b);
});

test('_normalizeCaption: truncation drops chopped token, prefix-matches, sets wasTruncated', () => {
  // "my new song …" — the trailing partial-word + ellipsis should be dropped.
  const { normalized, wasTruncated } = _normalizeCaption('my new song tit…');
  // The trailing token "tit…" is removed; remaining prefix is "my new song".
  assert.equal(normalized, 'my new song');
  assert.equal(wasTruncated, true);
});

test('_normalizeCaption: truncation of a clean-ellipsis sets wasTruncated', () => {
  // Caption ends with literal '…' (U+2026) after whitespace – trailing token dropped.
  const { normalized, wasTruncated } = _normalizeCaption('hello world abc…');
  assert.equal(wasTruncated, true);
  // "abc…" is the trailing token; only "hello world" should remain.
  assert.equal(normalized, 'hello world');
});

test('_normalizeCaption: truncation prefix < 12 chars — caption is short after drop', () => {
  // "foo bar…" → normalized prefix is "foo" (3 chars) < MIN_AUTO_MATCH_CHARS (12).
  // The _normalizeCaption function itself doesn't reject short; it just reports.
  // The short-cap guard (<12) lives in the caller. Verify wasTruncated and short result.
  const { normalized, wasTruncated } = _normalizeCaption('foo bar…');
  assert.equal(wasTruncated, true);
  // Prefix is whatever remains after dropping trailing token. It will be < 12 chars.
  assert.ok(normalized.length < MIN_AUTO_MATCH_CHARS,
    `expected prefix < ${MIN_AUTO_MATCH_CHARS} chars, got "${normalized}" (${normalized.length})`);
});

test('_normalizeCaption: no stemming — #cover !== #covers', () => {
  const a = _normalizeCaption('#cover').normalized;
  const b = _normalizeCaption('#covers').normalized;
  assert.notEqual(a, b, '#cover and #covers must remain distinct (no stemming)');
  assert.equal(a,  '#cover');
  assert.equal(b,  '#covers');
});

test('_normalizeCaption: empty / null / non-string → empty normalized, wasTruncated false', () => {
  assert.deepEqual(_normalizeCaption(''),    { normalized: '', wasTruncated: false });
  assert.deepEqual(_normalizeCaption(null),  { normalized: '', wasTruncated: false });
  assert.deepEqual(_normalizeCaption(42),    { normalized: '', wasTruncated: false });
});

// ══════════════════════════════════════════════════════════════════════════════
// §2 — _isSoundCloudBareTitle (COMPARE-SPEC §2.4)
// ══════════════════════════════════════════════════════════════════════════════

test('_isSoundCloudBareTitle: soundcloud + no hashtag + normalized ≤ 48 → true', () => {
  const row = makeRow({ base_platform: 'soundcloud', caption: 'My Track Title' });
  assert.equal(_isSoundCloudBareTitle(row), true);
});

test('_isSoundCloudBareTitle: soundcloud WITH a hashtag → false (genuine social content)', () => {
  const row = makeRow({ base_platform: 'soundcloud', caption: 'My Track #newmusic' });
  assert.equal(_isSoundCloudBareTitle(row), false);
});

test('_isSoundCloudBareTitle: non-soundcloud platform → false', () => {
  const row = makeRow({ base_platform: 'tiktok', caption: 'Short title' });
  assert.equal(_isSoundCloudBareTitle(row), false);
});

test('_isSoundCloudBareTitle: soundcloud with long caption (>48 normalized) → false', () => {
  // 49+ chars after normalization should NOT be a bare catalog title.
  const long = 'A'.repeat(49);
  const row = makeRow({ base_platform: 'soundcloud', caption: long });
  assert.equal(_isSoundCloudBareTitle(row), false);
});

test('_isSoundCloudBareTitle: soundcloud at exactly 48 chars → true (boundary)', () => {
  const cap = 'x'.repeat(48);
  const row = makeRow({ base_platform: 'soundcloud', caption: cap });
  assert.equal(_isSoundCloudBareTitle(row), true);
});

// ══════════════════════════════════════════════════════════════════════════════
// §3 — _buildSamePostGroups: same-base dedupe (E20)
// ══════════════════════════════════════════════════════════════════════════════

test('same-base dedupe: instagram + instagram_2 is one family, never a cross-post', () => {
  // Both rows have the same base_platform so they cannot form a cross-post group.
  const caption = 'same post on two instagram accounts';
  const rows = [
    makeRow({ base_platform: 'instagram', platform_key: 'instagram',   caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', platform_key: 'instagram_2', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 0 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 0, 'two same-base rows must never form a cross-post group');
});

test('same-base dedupe: instagram + tiktok with same caption IS a cross-post', () => {
  const caption = 'crossposted to two platforms today';
  const rows = [
    makeRow({ base_platform: 'instagram', platform_key: 'instagram', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'tiktok',    platform_key: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'different base_platforms with same caption should form one group');
  assert.equal(groups[0].rows.length, 2);
});

test('same-base dedupe: representative row picked by has_metric_point, then recency, then platform_key (E20)', () => {
  // Three tiktok-family rows; one with metrics, one more recent without, one older without.
  const caption = 'tiktok duplication test for dedupe priority';
  const rowWithMetrics  = makeRow({ id: 10, base_platform: 'tiktok', platform_key: 'tiktok',   caption, published_at: '2026-01-03T00:00:00Z', has_metric_point: 1, likes: 100 });
  const rowNoMetricsNew = makeRow({ id: 11, base_platform: 'tiktok', platform_key: 'tiktok_2', caption, published_at: '2026-01-05T00:00:00Z', has_metric_point: 0 });
  const igRow           = makeRow({ id: 12, base_platform: 'instagram', platform_key: 'instagram', caption, published_at: '2026-01-04T00:00:00Z', has_metric_point: 1 });
  const { groups } = _buildSamePostGroups([rowWithMetrics, rowNoMetricsNew, igRow]);
  assert.equal(groups.length, 1, 'should form exactly one cross-post group');
  const tiktokRep = groups[0].rows.find((r) => r.base_platform === 'tiktok');
  assert.ok(tiktokRep, 'tiktok should have a representative row');
  // has_metric_point=1 takes priority over recency — rowWithMetrics (id=10) should win.
  assert.equal(tiktokRep.id, 10,
    'has_metric_point=1 row (id=10) must win over a more-recent no-metrics tiktok_2 row (id=11)');
});

test('same-base dedupe: dropped extra surfaces as droppedExtras, still counted in totalSocial', () => {
  const caption = 'multi-account platform test value';
  const row1 = makeRow({ id: 20, base_platform: 'tiktok', platform_key: 'tiktok',   caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 });
  const row2 = makeRow({ id: 21, base_platform: 'tiktok', platform_key: 'tiktok_2', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 0 });
  const row3 = makeRow({ id: 22, base_platform: 'instagram', platform_key: 'instagram', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 });
  const { groups, ledger } = _buildSamePostGroups([row1, row2, row3]);
  assert.equal(groups.length, 1);
  const g = groups[0];
  // droppedExtras should record 1 extra tiktok.
  assert.equal(g.droppedExtras.tiktok, 1, 'dropped tiktok_2 should appear as droppedExtras.tiktok=1');
  // The group should have 2 rows (tiktok rep + instagram), not 3.
  assert.equal(g.rows.length, 2);
  // But totalSocial must account for all 3 original posts.
  assert.equal(ledger.totalSocial, 3,
    'dropped tiktok_2 row stays in totalSocial (nothing is silently dropped)');
});

// ══════════════════════════════════════════════════════════════════════════════
// §4 — _buildSamePostGroups: confidence precedence (E18)
// ══════════════════════════════════════════════════════════════════════════════

test('confidence: ≤1 day → high (UTC midnight straddle)', () => {
  // 2026-02-17T23:00Z and 2026-02-18T02:00Z are 3 hours apart (<1 day) → high.
  const caption = 'midnight straddle caption test phrase';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption, published_at: '2026-02-17T23:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption, published_at: '2026-02-18T02:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].confidence, 'high',
    'a UTC-midnight straddle of only 3 hours must yield high confidence');
});

test('confidence: exactly 1 day apart → high (boundary)', () => {
  const caption = 'exactly one day apart boundary test';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption, published_at: '2026-01-02T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].confidence, 'high', 'exactly 1 day apart must be high confidence');
});

test('confidence: 2–3 days → medium', () => {
  const caption = 'two day cross-post separation test case';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption, published_at: '2026-01-03T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].confidence, 'medium',
    '2-day separation should yield medium confidence');
});

test('confidence: exactly 3 days → medium (upper boundary)', () => {
  const caption = 'exactly three days apart boundary medium';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption, published_at: '2026-01-04T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].confidence, 'medium',
    'exactly 3 days apart should still be medium (not review)');
});

test('confidence: >3 days → review (multi-week reuse never silently merged)', () => {
  const caption = 'multiweek reuse test cannot be silently merged';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption, published_at: '2026-01-10T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].confidence, 'review',
    '9-day separation should yield review confidence');
  assert.equal(groups[0].reviewReason, 'multiWeek',
    'reviewReason should be multiWeek when span > 3 days');
});

test('confidence: short-caption override forces review regardless of time window (E18) [I1 UPDATE]', () => {
  // I1 (post-ship): the grouping key is now the hashtag-stripped caption CORE,
  // and the auto-group floor is CORE_FLOOR_CHARS = 8 (not 12). Short-core posts
  // (core.length < 8) are EXCLUDED FROM GROUPING ENTIRELY — they go to
  // shortEmptyCount in the ledger, never into a review group.
  //
  // Old v1 assertion: groups.length === 1, confidence === 'review', reviewReason
  // === 'shortCaption'. Under I1 this is WRONG: a 5-char core is unmatchable, so
  // the post pair forms 0 groups and the posts land in shortEmptyCount.
  //
  // The short-caption force-review step (E18 step 2) is now structurally a no-op
  // (see read-model comment: "I1: short-core rows are excluded from grouping
  // entirely (the 8-char floor in the loop above), so no in-group row is ever
  // short"). The spec field isShortCaption is retained for VM shape stability but
  // is always false. The reviewReason 'shortCaption' is also now unreachable
  // through normal grouping (it can only be set if isShortCaption were true, which
  // the source structurally prevents for in-group rows post-I1).
  const caption = 'short';   // 5 chars → core 'short' (5 chars) < 8 = CORE_FLOOR_CHARS → excluded
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption, published_at: '2026-01-01T01:00:00Z', has_metric_point: 1 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  // I1 correct assertion: 0 groups (short core is unmatchable, not force-reviewed).
  assert.equal(groups.length, 0,
    'I1: a 5-char core (< 8 = CORE_FLOOR_CHARS) is excluded from grouping entirely — 0 groups form');
  // Both posts land in shortEmptyCount (not postsInEvents, not noCrossMatch).
  assert.equal(ledger.shortEmptyCount, 2,
    'I1: both short-core posts go to shortEmptyCount (the ledger bucket for cores < 8)');
  assert.equal(ledger.postsInEvents, 0, 'no posts in events — none were grouped');
  // Partition law still holds.
  assert.equal(ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount, ledger.totalSocial);
});

test('confidence: truncation demotes one tier, floored at review — high→medium (E18)', () => {
  // Same-day (would be high) + truncated caption → demoted to medium.
  const raw = 'this is a longer caption that gets trun…';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption: raw, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption: raw, published_at: '2026-01-01T02:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'truncated same-day captions should still form a group');
  assert.equal(groups[0].confidence, 'medium',
    'truncated same-day cross-post must be demoted from high to medium');
  assert.equal(groups[0].wasTruncated, true);
});

test('confidence: truncation demotes one tier, floored at review — medium→review (E18)', () => {
  // 2-day separation (would be medium) + truncated → demoted to review.
  const raw = 'this is a longer caption that gets trun…';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption: raw, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption: raw, published_at: '2026-01-03T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].confidence, 'review',
    'truncated medium cross-post must be demoted further to review');
  assert.equal(groups[0].reviewReason, 'truncated',
    'reviewReason should be truncated (not multiWeek: spanDays=2 which is ≤3)');
});

test('confidence: reviewReason priority shortCaption > multiWeek > truncated (E18) [I1 UPDATE]', () => {
  // I1 (post-ship): grouping keys on the CORE (hashtags stripped, 8-char floor).
  //
  // Old v1 scenario: "hi there…" → _normalizeCaption drops the trailing token
  // "there…" → prefix "hi" (2 chars) < 12 = MIN_AUTO_MATCH_CHARS → isShort=true
  // → group forms as review with reviewReason='shortCaption'.
  //
  // Under I1 the grouping key is the CORE, and the floor is CORE_FLOOR_CHARS=8.
  // _captionCore('hi there…'):
  //   1. Strip hashtags (none) → 'hi there…'
  //   2. _normalizeCaption → drops trailing token 'there…' → core 'hi' (2 chars)
  //   3. 2 < 8 → core is too short to auto-group
  // Result: 0 groups; both posts go to shortEmptyCount.
  //
  // The reviewReason priority test (shortCaption > multiWeek > truncated) still
  // applies to any group that CAN form — but this particular fixture no longer
  // produces a group at all under I1. We assert the new correct behavior and
  // test the priority rule via a separate fixture in compare-corematch.test.js.
  const raw = 'hi there…';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption: raw, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption: raw, published_at: '2026-01-10T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  // I1 correct assertion: 0 groups. The core 'hi' (2 chars) < 8 → excluded entirely.
  assert.equal(groups.length, 0,
    'I1: "hi there…" → core "hi" (2 chars) < 8 = CORE_FLOOR_CHARS → excluded from grouping entirely');
  // Both posts land in shortEmptyCount.
  assert.equal(ledger.shortEmptyCount, 2,
    'I1: both posts with a sub-8-char core go to shortEmptyCount');
  assert.equal(ledger.postsInEvents, 0, 'no posts in events');
  // Partition law holds.
  assert.equal(ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount, ledger.totalSocial);
});

test('confidence: 1 day + 1 hour → medium (meaningfully over the high boundary)', () => {
  // The source rounds spanDays to 2 decimal places (Math.round(... * 100) / 100).
  // 1 day + 1 second = 86401s / 86400 = 1.000011... → rounds to 1.00 → still ≤1 → high.
  // 1 day + 1 hour = 90000s / 86400 = 1.0416... → rounds to 1.04 → >1 → medium.
  // Use a 1-hour buffer to ensure the boundary is crossed past 2dp rounding.
  const caption = 'one day and one hour apart post test';
  const t1 = new Date('2026-01-01T00:00:00Z').getTime();
  const t2 = t1 + (86400 * 1000) + (3600 * 1000); // +1 day +1 hour
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption, published_at: new Date(t1).toISOString(), has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption, published_at: new Date(t2).toISOString(), has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].confidence, 'medium',
    '1 day + 1 hour apart (1.04 days) must yield medium (not high)');
});

// ══════════════════════════════════════════════════════════════════════════════
// §5 — overrideKey is numerically sorted post-id list joined ',' (A5)
// ══════════════════════════════════════════════════════════════════════════════

test('overrideKey: numerically-sorted post-id list joined by comma, no hash', () => {
  const caption = 'override key determinism test caption value';
  // Use specific IDs so we can assert the key.
  const row1 = makeRow({ id: 5,  base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 });
  const row2 = makeRow({ id: 12, base_platform: 'instagram', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 });
  const { groups } = _buildSamePostGroups([row1, row2]);
  assert.equal(groups.length, 1);
  // Per reconciliation A5: sorted numerically by id, joined by ',', NO hashing.
  assert.equal(groups[0].overrideKey, '5,12',
    'overrideKey must be the sorted post-id list joined by comma');
});

test('overrideKey: IDs in any input order produce the same key (stable)', () => {
  const caption = 'override key order invariance test caption';
  const rowA1 = makeRow({ id: 99,  base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 });
  const rowA2 = makeRow({ id: 7,   base_platform: 'instagram', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 });
  // Reverse order.
  const rowB1 = makeRow({ id: 99,  base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 });
  const rowB2 = makeRow({ id: 7,   base_platform: 'instagram', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 });
  const { groups: ga } = _buildSamePostGroups([rowA1, rowA2]);
  const { groups: gb } = _buildSamePostGroups([rowB2, rowB1]);
  assert.equal(ga.length, 1);
  assert.equal(gb.length, 1);
  assert.equal(ga[0].overrideKey, gb[0].overrideKey,
    'overrideKey must be identical regardless of input row order');
  assert.equal(ga[0].overrideKey, '7,99');
});

// ══════════════════════════════════════════════════════════════════════════════
// §6 — _buildLedger: TRUE partition law (D15/D16)
// ══════════════════════════════════════════════════════════════════════════════

test('partition law: postsInEvents + noCrossMatch + shortEmptyCount + catalogExcludedCount === totalSocial', () => {
  // Build a mixed set:
  //   - 2 posts that form a cross-post group (ig + tiktok, same caption)
  //   - 1 soundcloud bare-title (catalogExcluded)
  //   - 1 post with short/empty caption (shortEmpty)
  //   - 1 post with a long caption but no cross-platform match (noCrossMatch)
  const caption = 'cross-posted caption content for testing';
  const rows = [
    makeRow({ id: 100, base_platform: 'tiktok',     caption,          published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 101, base_platform: 'instagram',  caption,          published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 102, base_platform: 'soundcloud', caption: 'short', published_at: '2026-01-01T00:00:00Z' }),  // catalogExcluded (≤48, no '#')
    makeRow({ id: 103, base_platform: 'tiktok',     caption: 'hi',    published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),  // shortEmpty (<12)
    makeRow({ id: 104, base_platform: 'facebook',   caption: 'unique long caption only on facebook platform', published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }), // noCrossMatch
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(ledger.totalSocial, 5, 'totalSocial must count all 5 posts');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial,
    `partition law violated: ${ledger.postsInEvents}+${ledger.noCrossMatch}+${ledger.shortEmptyCount}+${ledger.catalogExcludedCount}=${partition} != ${ledger.totalSocial}`);
});

test('crossPostEvents === highConf + medConf + reviewCount (events, not posts) [I1 UPDATE]', () => {
  // I1 (post-ship): short-core posts (core < 8 chars) are excluded from grouping
  // entirely and go to shortEmptyCount — they do NOT form review groups. So the
  // old fixture that used capReview='short' (5-char core) to produce one review
  // event is wrong under I1. We now use a >3-day gap to trigger a multiWeek review
  // event, which is the real-world review path for legitimate cross-posts.
  const capHigh   = 'same-day event caption that is long enough';
  const capMedium = 'medium confidence caption with three day gap';
  // I1 review via multiWeek (>3 day span), not short caption:
  const capReview = 'multiweek reuse this caption posted again later here';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption: capHigh,   published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption: capHigh,   published_at: '2026-01-01T01:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'tiktok',    caption: capMedium, published_at: '2026-02-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption: capMedium, published_at: '2026-02-03T00:00:00Z', has_metric_point: 1 }),
    // >3 days apart → review (multiWeek reason, not shortCaption):
    makeRow({ base_platform: 'tiktok',    caption: capReview, published_at: '2026-03-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption: capReview, published_at: '2026-03-10T00:00:00Z', has_metric_point: 1 }),
  ];
  const { ledger } = _buildSamePostGroups(rows);
  assert.equal(ledger.crossPostEvents, ledger.highConf + ledger.medConf + ledger.reviewCount,
    'crossPostEvents must equal the sum of tier event counts');
  assert.equal(ledger.highConf,    1, 'one high-confidence event');
  assert.equal(ledger.medConf,     1, 'one medium-confidence event');
  // I1: review event triggered by multiWeek gap, not short caption.
  assert.equal(ledger.reviewCount, 1, 'one review event (multiWeek gap, not short caption under I1)');
});

test('medConf is surfaced separately, not folded into reviewCount (D16)', () => {
  const caption = 'caption that is two days apart for medium';
  const rows = [
    makeRow({ base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ base_platform: 'instagram', caption, published_at: '2026-01-03T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(groups[0].confidence, 'medium');
  assert.equal(ledger.medConf, 1, 'medConf must be 1 for a medium-confidence group');
  assert.equal(ledger.reviewCount, 0, 'medium group must NOT inflate reviewCount');
});

test('noMetricsCount is orthogonal: a no-metrics post in an event still counted in postsInEvents (D16)', () => {
  const caption = 'cross-post with one arm missing metrics point';
  const rows = [
    makeRow({ id: 200, base_platform: 'tiktok',    caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1, likes: 50 }),
    makeRow({ id: 201, base_platform: 'instagram', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 0 }),  // no metric point
  ];
  const { ledger } = _buildSamePostGroups(rows);
  // Both are in the group → postsInEvents = 2.
  assert.equal(ledger.postsInEvents, 2,
    'both rows (with and without metrics) must appear in postsInEvents');
  // noMetricsCount = 1 (orthogonal annotation, not a partition term).
  assert.equal(ledger.noMetricsCount, 1,
    'noMetricsCount must count the no-metrics row orthogonally');
  // Partition: 2 postsInEvents + 0 + 0 + 0 = 2 = totalSocial.
  assert.equal(ledger.totalSocial, 2);
  assert.equal(ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount, ledger.totalSocial);
});

test('shortEmptyCount counts null/empty/<12 ONLY; catalogExcludedCount is separate (D16)', () => {
  // soundcloud bare title → catalogExcludedCount (NOT shortEmptyCount).
  const rows = [
    makeRow({ id: 300, base_platform: 'soundcloud', caption: 'My Track', has_metric_point: 0 }), // bare title, 8 chars norm → catalogExcluded
    makeRow({ id: 301, base_platform: 'tiktok',     caption: 'hi',       has_metric_point: 0 }), // 2 chars < 12 → shortEmpty
    makeRow({ id: 302, base_platform: 'instagram',  caption: null,       has_metric_point: 0 }), // null → shortEmpty
  ];
  const { ledger } = _buildSamePostGroups(rows);
  assert.equal(ledger.catalogExcludedCount, 1, 'soundcloud bare title → catalogExcludedCount only');
  assert.equal(ledger.shortEmptyCount, 2, 'tiktok <12 and null caption → shortEmptyCount');
  // They must NOT overlap.
  assert.equal(ledger.catalogExcludedCount + ledger.shortEmptyCount, 3);
});

test('noCrossMatch: single-platform caption surfaces as its own ledger segment (D16)', () => {
  // One long caption on only facebook → noCrossMatch.
  const rows = [
    makeRow({ id: 400, base_platform: 'facebook', caption: 'a unique post with only one platform match', has_metric_point: 1 }),
  ];
  const { ledger } = _buildSamePostGroups(rows);
  assert.equal(ledger.noCrossMatch, 1, 'single-platform post must go to noCrossMatch segment');
  assert.equal(ledger.postsInEvents, 0);
  assert.equal(ledger.shortEmptyCount, 0);
  assert.equal(ledger.catalogExcludedCount, 0);
  assert.equal(ledger.totalSocial, 1);
});

test('_buildLedger: SoundCloud bare-title increments catalogExcludedCount, never shortEmptyCount (D16)', () => {
  // Direct _buildLedger call with no groups (no cross-post events).
  const rows = [
    makeRow({ id: 500, base_platform: 'soundcloud', caption: 'Short title', has_metric_point: 0 }),
  ];
  const ledger = _buildLedger(rows, []);
  assert.equal(ledger.catalogExcludedCount, 1);
  assert.equal(ledger.shortEmptyCount, 0,
    'soundcloud bare-title must not inflate shortEmptyCount');
  assert.equal(ledger.totalSocial, 1);
  assert.equal(ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount, ledger.totalSocial);
});

// ══════════════════════════════════════════════════════════════════════════════
// §7 — platformCount (E21): post-exclusion count
// ══════════════════════════════════════════════════════════════════════════════

test('platformCount (rows.length) is post-exclusion: fb+ig+soundcloud+tiktok group renders as 3 (E21)', () => {
  // One cross-post event with 4 candidate rows: fb, ig, tiktok, and a soundcloud BARE title.
  // The soundcloud bare title is excluded by _isSoundCloudBareTitle before grouping.
  // Result: the group should have 3 rows (fb, ig, tiktok).
  const caption = 'shared content across four platforms today';
  const rows = [
    makeRow({ id: 600, base_platform: 'facebook',   caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 601, base_platform: 'instagram',  caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 602, base_platform: 'tiktok',     caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 603, base_platform: 'soundcloud', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 0 }),  // bare title, no '#'
  ];
  const { groups } = _buildSamePostGroups(rows);
  // soundcloud row is excluded from grouping by _isSoundCloudBareTitle.
  // The group should have 3 rows.
  assert.equal(groups.length, 1, 'should form exactly one group');
  assert.equal(groups[0].rows.length, 3,
    'platformCount (rows.length) must be 3 after SoundCloud bare-title exclusion (E21)');
  const bases = groups[0].rows.map((r) => r.base_platform);
  assert.ok(bases.includes('facebook'),   'facebook must be in the group');
  assert.ok(bases.includes('instagram'),  'instagram must be in the group');
  assert.ok(bases.includes('tiktok'),     'tiktok must be in the group');
  assert.ok(!bases.includes('soundcloud'), 'soundcloud must NOT be in the group');
});

// ══════════════════════════════════════════════════════════════════════════════
// §8 — _buildSamePostGroups: SoundCloud exclusion
// ══════════════════════════════════════════════════════════════════════════════

test('SoundCloud bare-title: excluded from cross-post groups, counted as catalogExcludedCount', () => {
  const caption = 'short track';  // no '#', ≤48 chars → bare title
  const rows = [
    makeRow({ id: 700, base_platform: 'soundcloud', caption, published_at: '2026-01-01T00:00:00Z' }),
    makeRow({ id: 701, base_platform: 'tiktok',     caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  // soundcloud row excluded → not enough distinct bases for a cross-post group.
  assert.equal(groups.length, 0, 'soundcloud bare-title should prevent group formation');
  assert.equal(ledger.catalogExcludedCount, 1,
    'soundcloud bare-title must be counted as catalogExcludedCount');
  assert.equal(ledger.totalSocial, 2, 'both posts counted in totalSocial');
});

test('SoundCloud WITH hashtags is NOT excluded from cross-post groups', () => {
  const caption = 'my track #newmusic posting now all'; // has '#', length ≤48 — should NOT be bare title
  const rows = [
    makeRow({ id: 710, base_platform: 'soundcloud', caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 711, base_platform: 'tiktok',     caption, published_at: '2026-01-01T00:00:00Z', has_metric_point: 1 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'soundcloud WITH hashtag must participate in cross-post group');
  assert.equal(ledger.catalogExcludedCount, 0, 'must not be counted as catalogExcluded');
});

// ══════════════════════════════════════════════════════════════════════════════
// §9 — _computeMetricValue null-honesty (B7, B8)
// ══════════════════════════════════════════════════════════════════════════════

test('_computeMetricValue: no metric point → null for ALL metrics (the 392 case)', () => {
  const row = makeRow({ has_metric_point: 0, views: 0, likes: 50, comments: 5 });
  assert.equal(_computeMetricValue(row, 'views'),            null);
  assert.equal(_computeMetricValue(row, 'likes'),            null);
  assert.equal(_computeMetricValue(row, 'comments'),         null);
  assert.equal(_computeMetricValue(row, 'total_engagement'), null);
  assert.equal(_computeMetricValue(row, 'engagement_rate'),  null);
});

test('_computeMetricValue: views=0 → null, not a real 0 (B7: measured iff > 0)', () => {
  const row = makeRow({ base_platform: 'tiktok', has_metric_point: 1, views: 0, likes: 10, comments: 2 });
  assert.equal(_computeMetricValue(row, 'views'), null,
    'views=0 from SQL COALESCE must be treated as null (fabricated zero)');
});

test('_computeMetricValue: FB all-null views → engagement_rate null; likes/total still return values', () => {
  const row = makeRow({ base_platform: 'facebook', has_metric_point: 1, views: 0, likes: 100, comments: 20 });
  assert.equal(_computeMetricValue(row, 'views'),            null, 'FB views always null');
  assert.equal(_computeMetricValue(row, 'engagement_rate'),  null, 'FB ER always null (no views)');
  assert.equal(_computeMetricValue(row, 'likes'),            100,  'FB likes should be returned');
  assert.equal(_computeMetricValue(row, 'total_engagement'), 120,  'FB total engagement = likes + comments');
});

test('_computeMetricValue: IG non-reel (views=0) → views null, engagement_rate null; likes still captured (B7)', () => {
  const row = makeRow({ base_platform: 'instagram', post_type: 'image', has_metric_point: 1, views: 0, likes: 200, comments: 15 });
  assert.equal(_computeMetricValue(row, 'views'),            null, 'IG non-reel views=0 → null');
  assert.equal(_computeMetricValue(row, 'engagement_rate'),  null, 'IG non-reel ER → null (no views)');
  assert.equal(_computeMetricValue(row, 'likes'),            200,  'IG non-reel likes still captured');
});

test('_computeMetricValue: IG reel (views>0) → views + engagement_rate computable', () => {
  const row = makeRow({ base_platform: 'instagram', post_type: 'reel', has_metric_point: 1, views: 5000, likes: 400, comments: 30 });
  assert.equal(_computeMetricValue(row, 'views'),            5000, 'reel views must be returned');
  const er = _computeMetricValue(row, 'engagement_rate');
  assert.ok(er != null && er > 0, 'reel ER must be computable');
  const expected = (400 + 30) / 5000;
  assert.ok(Math.abs(er - expected) < 1e-10, `expected ER ${expected}, got ${er}`);
});

test('_computeMetricValue: divide-by-zero → null (never NaN, never 0)', () => {
  // views=0 on a platform that normally has views → null (not NaN).
  const row = makeRow({ base_platform: 'tiktok', post_type: null, has_metric_point: 1, views: 0, likes: 10, comments: 1 });
  const er = _computeMetricValue(row, 'engagement_rate');
  assert.equal(er, null, 'divide-by-zero (views=0) must yield null, not NaN or 0');
  assert.ok(er !== 0, 'must not be 0');
  assert.ok(!Number.isNaN(er), 'must not be NaN');
});

test('_computeMetricValue: engagement_rate ?? precedence: comments not dropped (B8 parenthesization)', () => {
  // likes=0, comments=5 → total = 5/views. Must not be 0 (which would happen if comments were dropped by
  // wrong ?? precedence: likes ?? 0 + comments ?? 0 === likes ?? (0 + comments) ?? 0 === likes).
  const row = makeRow({ base_platform: 'tiktok', post_type: null, has_metric_point: 1, views: 100, likes: 0, comments: 5 });
  const er = _computeMetricValue(row, 'engagement_rate');
  assert.ok(er != null, 'ER must be computable when views=100, likes=0, comments=5');
  assert.ok(Math.abs(er - 0.05) < 1e-10,
    `expected ER=0.05 (5/100), got ${er} — comments must not be silently dropped by precedence bug`);
});

test('_computeMetricValue: total_engagement parenthesization — 0 likes + 5 comments = 5', () => {
  // Verify that likes=0 does not zero out comments via precedence bug.
  const row = makeRow({ base_platform: 'tiktok', has_metric_point: 1, likes: 0, comments: 5 });
  const te = _computeMetricValue(row, 'total_engagement');
  assert.equal(te, 5, 'total_engagement must sum both; comments must not be lost to precedence');
});

// ══════════════════════════════════════════════════════════════════════════════
// §10 — _classifyFeasibility (COMPARE-SPEC §2.8)
// ══════════════════════════════════════════════════════════════════════════════

test('_classifyFeasibility: ≥2 view arms → "er"', () => {
  const rows = [
    makeRow({ base_platform: 'tiktok',   post_type: null, has_metric_point: 1, views: 1000 }),
    makeRow({ base_platform: 'youtube',  post_type: null, has_metric_point: 1, views: 500  }),
  ];
  assert.equal(_classifyFeasibility(rows), 'er');
});

test('_classifyFeasibility: exactly 1 view arm → "er_partial"', () => {
  const rows = [
    makeRow({ base_platform: 'tiktok',   has_metric_point: 1, views: 800 }),
    makeRow({ base_platform: 'facebook', has_metric_point: 1, views: 0   }),  // FB → null views
  ];
  assert.equal(_classifyFeasibility(rows), 'er_partial');
});

test('_classifyFeasibility: 0 view arms (FB+IG non-reel) → "total_only"', () => {
  const rows = [
    makeRow({ base_platform: 'facebook', has_metric_point: 1, views: 0, likes: 50 }),
    makeRow({ base_platform: 'instagram', post_type: 'image', has_metric_point: 1, views: 0, likes: 80 }),
  ];
  assert.equal(_classifyFeasibility(rows), 'total_only');
});

test('_classifyFeasibility: no metric points → "no_metrics"', () => {
  const rows = [
    makeRow({ base_platform: 'tiktok',    has_metric_point: 0 }),
    makeRow({ base_platform: 'instagram', has_metric_point: 0 }),
  ];
  assert.equal(_classifyFeasibility(rows), 'no_metrics');
});

// ══════════════════════════════════════════════════════════════════════════════
// §11 — Export surface (A4)
// ══════════════════════════════════════════════════════════════════════════════

test('export surface (A4): all required names are exported', () => {
  const mod = require('../electron/v2/read-models/compare-read-model');
  const required = [
    'loadCompare',
    '_normalizeCaption',
    '_buildSamePostGroups',
    '_buildHashtagCohorts',
    '_buildLedger',
    '_computeMetricValue',
    '_classifyFeasibility',
    '_isSoundCloudBareTitle',
    'EMPTY_COMPARE',
  ];
  for (const name of required) {
    assert.ok(name in mod, `${name} must be exported (A4)`);
  }
});

test('EMPTY_COMPARE is frozen and has the correct ledger shape', () => {
  assert.ok(Object.isFrozen(EMPTY_COMPARE), 'EMPTY_COMPARE must be frozen');
  assert.ok(EMPTY_COMPARE.ok === true, 'EMPTY_COMPARE.ok must be true');
  assert.ok(Array.isArray(EMPTY_COMPARE.groups), 'EMPTY_COMPARE.groups must be an array');
  const L = EMPTY_COMPARE.ledger;
  assert.ok(L != null, 'ledger must exist');
  // All partition fields must be 0.
  for (const field of ['totalSocial','postsInEvents','noCrossMatch','shortEmptyCount','catalogExcludedCount']) {
    assert.equal(L[field], 0, `EMPTY_COMPARE.ledger.${field} must be 0`);
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// §12 — Edge cases: empty/null input to _build* helpers
// ══════════════════════════════════════════════════════════════════════════════

test('_buildSamePostGroups: empty array → no groups, zero ledger', () => {
  const { groups, ledger } = _buildSamePostGroups([]);
  assert.equal(groups.length, 0);
  assert.equal(ledger.totalSocial, 0);
  assert.equal(ledger.crossPostEvents, 0);
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial);
});

test('_buildLedger: empty arrays → all-zero ledger satisfying partition law', () => {
  const ledger = _buildLedger([], []);
  assert.equal(ledger.totalSocial, 0);
  assert.equal(ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount, 0);
});

test('_buildSamePostGroups: all empty-caption rows → no groups, all shortEmptyCount', () => {
  const rows = [
    makeRow({ id: 900, base_platform: 'tiktok',    caption: null }),
    makeRow({ id: 901, base_platform: 'instagram', caption: '' }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 0, 'no groups should form from empty captions');
  assert.equal(ledger.shortEmptyCount, 2, 'null and empty captions → shortEmptyCount');
  assert.equal(ledger.totalSocial, 2);
  assert.equal(ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount, ledger.totalSocial);
});

// ══════════════════════════════════════════════════════════════════════════════
// §13 — _normalizeCaption: whitespace collapse edge cases
// ══════════════════════════════════════════════════════════════════════════════

test('_normalizeCaption: multiple internal spaces collapsed to single space', () => {
  const { normalized } = _normalizeCaption('foo   bar    baz');
  assert.equal(normalized, 'foo bar baz');
});

test('_normalizeCaption: tab and newline collapse to single space', () => {
  const { normalized } = _normalizeCaption('foo\t\nbar');
  assert.equal(normalized, 'foo bar');
});

test('_normalizeCaption: leading/trailing whitespace trimmed', () => {
  const { normalized } = _normalizeCaption('   hello world   ');
  assert.equal(normalized, 'hello world');
});

// ══════════════════════════════════════════════════════════════════════════════
// §14 — Partition law with a mixed realistic fixture
// ══════════════════════════════════════════════════════════════════════════════

test('partition law holds on a complex fixture with all bucket types', () => {
  const capHigh    = 'same-day cross-post between tiktok and instagram';
  const capMedium  = 'two days apart cross post medium confidence ev';
  const capReview  = 'old song posted again weeks later review';

  const rows = [
    // High-confidence cross-post event (2 posts in event).
    makeRow({ id: 1000, base_platform: 'tiktok',     caption: capHigh,   published_at: '2026-01-01T00:00:00Z', has_metric_point: 1, views: 500 }),
    makeRow({ id: 1001, base_platform: 'instagram',  caption: capHigh,   published_at: '2026-01-01T02:00:00Z', has_metric_point: 1, views: 0, post_type: 'reel' }),
    // Medium-confidence event (2 posts in event).
    makeRow({ id: 1002, base_platform: 'tiktok',     caption: capMedium, published_at: '2026-02-01T00:00:00Z', has_metric_point: 1, views: 300 }),
    makeRow({ id: 1003, base_platform: 'instagram',  caption: capMedium, published_at: '2026-02-03T00:00:00Z', has_metric_point: 1, views: 0, post_type: 'image' }),
    // Review event (>3 day gap).
    makeRow({ id: 1004, base_platform: 'tiktok',     caption: capReview, published_at: '2026-03-01T00:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 1005, base_platform: 'instagram',  caption: capReview, published_at: '2026-04-01T00:00:00Z', has_metric_point: 1 }),
    // noCrossMatch (unique long caption, single platform).
    makeRow({ id: 1006, base_platform: 'facebook',   caption: 'this is a facebook-only post with no match here', published_at: '2026-01-15T00:00:00Z', has_metric_point: 1 }),
    // shortEmpty (2 chars).
    makeRow({ id: 1007, base_platform: 'youtube',    caption: 'ok',      published_at: '2026-01-10T00:00:00Z', has_metric_point: 0 }),
    // catalogExcluded (soundcloud bare title).
    makeRow({ id: 1008, base_platform: 'soundcloud', caption: 'Piano Jazz', published_at: '2026-01-05T00:00:00Z', has_metric_point: 0 }),
    // no-metrics tiktok (orthogonal annotation, also noCrossMatch because it's unique).
    makeRow({ id: 1009, base_platform: 'tiktok',     caption: 'unique tiktok post without metric point data', published_at: '2026-01-20T00:00:00Z', has_metric_point: 0 }),
  ];

  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(ledger.totalSocial, 10, 'all 10 posts must be counted');

  // Verify partition law.
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial,
    `partition law failed: ${ledger.postsInEvents}+${ledger.noCrossMatch}+${ledger.shortEmptyCount}+${ledger.catalogExcludedCount}=${partition} != ${ledger.totalSocial}`);

  // crossPostEvents invariant.
  assert.equal(ledger.crossPostEvents, ledger.highConf + ledger.medConf + ledger.reviewCount,
    'crossPostEvents must equal sum of tier event counts');

  // Basic tier expectations.
  assert.ok(ledger.highConf >= 1,    'at least one high-conf event');
  assert.ok(ledger.medConf >= 1,     'at least one medium-conf event');
  assert.ok(ledger.reviewCount >= 1, 'at least one review event');
  assert.ok(ledger.noCrossMatch >= 1, 'at least one noCrossMatch post');
  assert.ok(ledger.shortEmptyCount >= 1, 'at least one shortEmpty post');
  assert.equal(ledger.catalogExcludedCount, 1, 'one soundcloud bare-title catalogExcluded');
});
