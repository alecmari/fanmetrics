'use strict';

// compare-corematch.test.js — I1 post-ship: core-match grouping tests.
//
// I1 (COMPARE-CHANGES-postship.md): grouping now keys on the caption CORE
// (hashtags stripped via /#[\p{L}\p{N}_]+/gu → ' ', then the same
// _normalizeCaption pipeline), with an 8-char floor (CORE_FLOOR_CHARS).
//
// Covers:
//   - _captionCore: basic strip + normalize + wasTruncated passthrough.
//   - Cross-platform hashtag-varied grouping: IG '#a #b' + TikTok '#b #c' +
//     YouTube bare title (same core, same day) → ONE group.
//   - YouTube bare title matches an IG hashtagged caption with the same words.
//   - "jazzy zelda" (11-char core) groups (≥8, real live-data case).
//   - A 7-char core does NOT auto-group (shortEmpty).
//   - displayCaption is the LONGEST full caption (with hashtags), never the
//     hashtag-stripped core.
//   - groupKey is the core (hashtag-stripped), not the full caption.
//   - Partition law holds over core-match groups.
//   - TikTok singular #nurseryrhyme vs Instagram plural #nurseryrhymes same
//     day → ONE group via core (the motivating live-data case from I1 spec).
//   - Hashtag-only caption (no body words) has an empty core → shortEmptyCount.

const test = require('node:test');
const assert = require('node:assert/strict');

// ── electron stubs (electron-log is lazily required inside _buildLedger) ──────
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
  _captionCore,
  _normalizeCaption,
  _buildSamePostGroups,
  _buildLedger,
  CORE_FLOOR_CHARS,
  MIN_AUTO_MATCH_CHARS,
} = require('../electron/v2/read-models/compare-read-model');

// ── Row fixture factory ────────────────────────────────────────────────────────
let _id = 9000;
function makeRow(over = {}) {
  const id = over.id != null ? over.id : _id++;
  return {
    id,
    platform_key:   over.platform_key   ?? over.base_platform ?? 'tiktok',
    base_platform:  over.base_platform  ?? 'tiktok',
    post_type:      over.post_type      ?? null,
    caption:        over.caption        ?? null,
    title:          over.title          ?? null,
    description:    over.description    ?? null,
    published_at:   over.published_at   ?? '2026-06-22T12:00:00Z',
    url:            null,
    handle:         over.handle         ?? null,
    platform_label: over.platform_label ?? null,
    profile_url:    null,
    likes:          over.likes          ?? 0,
    comments:       over.comments       ?? 0,
    views:          over.views          ?? 0,
    shares:         0,
    saves:          0,
    has_metric_point: over.has_metric_point ?? 0,
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// §1 — _captionCore: the new I1 helper
// ══════════════════════════════════════════════════════════════════════════════

test('_captionCore: strips hashtags and normalizes like _normalizeCaption', () => {
  // "jazzy zelda #piano #fyp" → hashtags stripped → "jazzy zelda  " → normalized → "jazzy zelda"
  const { core, wasTruncated } = _captionCore('jazzy zelda #piano #fyp');
  assert.equal(core, 'jazzy zelda', 'hashtags removed, whitespace collapsed, lowercased');
  assert.equal(wasTruncated, false);
});

test('_captionCore: hashtag-only caption → empty core', () => {
  // "#piano #fyp #newmusic" after stripping hashtags → "  " → normalized → ""
  const { core } = _captionCore('#piano #fyp #newmusic');
  assert.equal(core, '', 'hashtag-only caption → empty core (unmatchable)');
});

test('_captionCore: YouTube bare title (no hashtags) → core equals _normalizeCaption result', () => {
  // "jazzy zelda" has no hashtags; stripping is a no-op.
  const bare = 'jazzy zelda';
  const { core } = _captionCore(bare);
  const { normalized } = _normalizeCaption(bare);
  assert.equal(core, normalized,
    'bare title: _captionCore core must equal _normalizeCaption for hashtag-free text');
});

test('_captionCore: wasTruncated passes through from the underlying _normalizeCaption', () => {
  // Truncated caption with a hashtag: the trailing ellipsis is in a non-hashtag token.
  const { wasTruncated } = _captionCore('new song out now check it trun…');
  assert.equal(wasTruncated, true,
    'wasTruncated must be true when the caption ends with an ellipsis');
});

test('_captionCore: different hashtag sets → same core for the same body words', () => {
  const igCaption = 'life is a highway #song #covers #piano #reels';
  const tkCaption = 'life is a highway #fyp #nurseryrhymes #viral';
  const ytCaption = 'life is a highway';
  const { core: igCore } = _captionCore(igCaption);
  const { core: tkCore } = _captionCore(tkCaption);
  const { core: ytCore } = _captionCore(ytCaption);
  assert.equal(igCore, 'life is a highway', 'IG core is the body only');
  assert.equal(tkCore, 'life is a highway', 'TK core is the body only');
  assert.equal(ytCore, 'life is a highway', 'YT bare title core is the same');
  assert.equal(igCore, tkCore, 'IG and TK cores match despite different hashtags');
  assert.equal(tkCore, ytCore, 'TK and YT cores match (YT has no hashtags)');
});

test('_captionCore: null / empty / non-string → empty core, wasTruncated false', () => {
  assert.deepEqual(_captionCore(''),    { core: '', wasTruncated: false });
  assert.deepEqual(_captionCore(null),  { core: '', wasTruncated: false });
  assert.deepEqual(_captionCore(42),    { core: '', wasTruncated: false });
});

test('_captionCore: numeric/underscore hashtags stripped (#song2025 → body only)', () => {
  const { core } = _captionCore('hello world #song2025 #track_1');
  assert.equal(core, 'hello world', '#alphanumeric and #underscore tags are stripped');
});

// ══════════════════════════════════════════════════════════════════════════════
// §2 — CORE_FLOOR_CHARS constant
// ══════════════════════════════════════════════════════════════════════════════

test('CORE_FLOOR_CHARS is 8 (I1 lowered from 12 to capture "jazzy zelda" / "evil rhymes")', () => {
  assert.equal(CORE_FLOOR_CHARS, 8,
    'I1: CORE_FLOOR_CHARS must be 8; the legacy full-caption MIN_AUTO_MATCH_CHARS stays 12 for parity');
});

test('MIN_AUTO_MATCH_CHARS is still 12 (legacy parity export, not the live grouping floor)', () => {
  assert.equal(MIN_AUTO_MATCH_CHARS, 12,
    'legacy full-caption floor is kept as an exported constant for parity; grouping uses CORE_FLOOR_CHARS');
});

// ══════════════════════════════════════════════════════════════════════════════
// §3 — The motivating I1 case: IG '#a #b' + TikTok '#b #c' + YouTube bare
//       → ONE group (same core, same day)
// ══════════════════════════════════════════════════════════════════════════════

test('I1 core-match: IG "#a #b" + TikTok "#b #c" + YouTube bare → ONE group (same core, same day)', () => {
  // The three captions have different hashtag sets but the same body ("jazzy zelda"),
  // so _captionCore yields the same core for all three. Under v1 full-caption
  // matching these would be THREE separate entries (different normalized strings)
  // and no cross-post event would form. Under I1 they key on the core and merge.
  const igCaption = 'jazzy zelda #a #b';
  const tkCaption = 'jazzy zelda #b #c';
  const ytCaption = 'jazzy zelda';  // bare title — no hashtags on YouTube

  const rows = [
    makeRow({ id: 9010, base_platform: 'instagram', platform_key: 'instagram',
              caption: igCaption, published_at: '2026-06-22T10:00:00Z', has_metric_point: 1, views: 1200, post_type: 'reel' }),
    makeRow({ id: 9011, base_platform: 'tiktok',    platform_key: 'tiktok',
              caption: tkCaption, published_at: '2026-06-22T11:00:00Z', has_metric_point: 1, views: 8000 }),
    makeRow({ id: 9012, base_platform: 'youtube',   platform_key: 'youtube',
              caption: ytCaption, published_at: '2026-06-22T12:00:00Z', has_metric_point: 1, views: 400 }),
  ];

  const { groups, ledger } = _buildSamePostGroups(rows);

  // One group, not zero or three.
  assert.equal(groups.length, 1,
    'I1: all three captions share core "jazzy zelda" → ONE cross-post group');
  assert.equal(groups[0].rows.length, 3, 'all three arms in the group');

  // Confidence: all same-day → high.
  assert.equal(groups[0].confidence, 'high',
    'same-day (within 2 hours) → high confidence');

  // Partition law: 3 posts all in postsInEvents.
  assert.equal(ledger.postsInEvents, 3, 'all 3 posts land in the cross-post event');
  assert.equal(ledger.noCrossMatch, 0, 'no unmatched posts');
  assert.equal(ledger.shortEmptyCount, 0, 'no short-empty posts');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial, 'partition law holds');
});

// ══════════════════════════════════════════════════════════════════════════════
// §4 — YouTube bare title matching IG hashtagged caption
// ══════════════════════════════════════════════════════════════════════════════

test('I1 core-match: YouTube bare title matches IG hashtagged caption', () => {
  // Under v1: "life is a highway" ≠ "life is a highway #song #covers #piano"
  // Under I1: _captionCore('life is a highway #song #covers #piano') = "life is a highway"
  //           which matches _captionCore('life is a highway') = "life is a highway"
  const igCaption = 'life is a highway #song #covers #piano';
  const ytCaption = 'life is a highway';

  const rows = [
    makeRow({ id: 9020, base_platform: 'instagram', caption: igCaption,
              published_at: '2026-06-20T09:00:00Z', has_metric_point: 1, views: 2000, post_type: 'reel' }),
    makeRow({ id: 9021, base_platform: 'youtube',   caption: ytCaption,
              published_at: '2026-06-20T10:00:00Z', has_metric_point: 1, views: 900 }),
  ];

  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1,
    'I1: YouTube bare title "life is a highway" must match IG hashtagged caption via core');
  const bases = groups[0].rows.map((r) => r.base_platform);
  assert.ok(bases.includes('instagram'), 'IG arm in group');
  assert.ok(bases.includes('youtube'), 'YouTube arm in group');
  assert.equal(groups[0].confidence, 'high', 'same-day → high confidence');
});

// ══════════════════════════════════════════════════════════════════════════════
// §5 — "jazzy zelda": 11-char core groups (≥ CORE_FLOOR_CHARS = 8)
// ══════════════════════════════════════════════════════════════════════════════

test('I1 core "jazzy zelda" (11 chars) is ≥ CORE_FLOOR_CHARS (8) → auto-groups', () => {
  // Fixture sanity: confirm core length.
  const { core } = _captionCore('jazzy zelda #piano');
  assert.equal(core, 'jazzy zelda');
  assert.equal(core.length, 11, 'fixture sanity: core is 11 chars');
  assert.ok(core.length >= CORE_FLOOR_CHARS,
    `"jazzy zelda" core (${core.length}) must be ≥ CORE_FLOOR_CHARS (${CORE_FLOOR_CHARS}) to auto-group`);
});

test('I1: "jazzy zelda" cross-post forms a group (11-char core, real live-data case)', () => {
  const rows = [
    makeRow({ id: 9030, base_platform: 'tiktok',    caption: 'jazzy zelda #fyp #piano #fun',
              published_at: '2026-06-15T14:00:00Z', has_metric_point: 1, views: 12000 }),
    makeRow({ id: 9031, base_platform: 'youtube',   caption: 'jazzy zelda',
              published_at: '2026-06-15T15:00:00Z', has_metric_point: 1, views: 350 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, '"jazzy zelda" (11-char core) must form a cross-post group');
  assert.equal(groups[0].confidence, 'high', 'same-day → high confidence');
});

// ══════════════════════════════════════════════════════════════════════════════
// §6 — 7-char core does NOT auto-group (shortEmptyCount)
// ══════════════════════════════════════════════════════════════════════════════

test('I1: a 7-char core does NOT auto-group (below CORE_FLOOR_CHARS = 8)', () => {
  // "hi five" → core "hi five" (7 chars) < 8 → excluded, goes to shortEmptyCount.
  const shortCore = 'hi five'; // 7 chars
  assert.ok(shortCore.length === 7 && shortCore.length < CORE_FLOOR_CHARS,
    `fixture sanity: "${shortCore}" is ${shortCore.length} chars, which is < ${CORE_FLOOR_CHARS}`);

  const rows = [
    makeRow({ id: 9040, base_platform: 'tiktok',    caption: `${shortCore} #piano`,
              published_at: '2026-06-22T10:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 9041, base_platform: 'instagram', caption: `${shortCore} #reels`,
              published_at: '2026-06-22T11:00:00Z', has_metric_point: 1 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 0,
    `I1: core "${shortCore}" (7 chars) < 8 = CORE_FLOOR_CHARS → unmatchable, 0 groups`);
  assert.equal(ledger.shortEmptyCount, 2,
    'both posts with a 7-char core go to shortEmptyCount (not noCrossMatch or postsInEvents)');
  assert.equal(ledger.postsInEvents, 0, 'no posts in events');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial, 'partition law holds');
});

test('I1: exactly 8-char core IS the floor — auto-groups (boundary)', () => {
  // "hi there" → 8 chars == CORE_FLOOR_CHARS → should group.
  const exactFloor = 'hi there'; // 8 chars
  assert.equal(exactFloor.length, CORE_FLOOR_CHARS, 'fixture sanity: 8 chars = floor');

  const rows = [
    makeRow({ id: 9050, base_platform: 'tiktok',    caption: `${exactFloor} #fyp`,
              published_at: '2026-06-22T10:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 9051, base_platform: 'instagram', caption: exactFloor,
              published_at: '2026-06-22T11:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1,
    `I1: core "${exactFloor}" (8 chars = CORE_FLOOR_CHARS) must auto-group (boundary included)`);
});

// ══════════════════════════════════════════════════════════════════════════════
// §7 — displayCaption is the LONGEST full caption (with hashtags)
// ══════════════════════════════════════════════════════════════════════════════

test('I1: displayCaption is the longest full caption (with hashtags), never the stripped core', () => {
  // All three captions must share the SAME core. The key: hashtags must appear
  // at the END (after all body words), so stripping them leaves only the body.
  // IG has the most hashtags (making it the longest raw caption) but the same body.
  const igCaption  = 'jazzy zelda #piano #fyp #newmusic #viral';  // core = "jazzy zelda"
  const tkCaption  = 'jazzy zelda #fyp #viral';                   // core = "jazzy zelda"
  const ytCaption  = 'jazzy zelda';                               // core = "jazzy zelda"

  // Verify fixture sanity.
  const { core: igCore } = _captionCore(igCaption);
  const { core: tkCore } = _captionCore(tkCaption);
  const { core: ytCore } = _captionCore(ytCaption);
  assert.equal(igCore, 'jazzy zelda', 'fixture sanity: IG core');
  assert.equal(tkCore, 'jazzy zelda', 'fixture sanity: TK core');
  assert.equal(ytCore, 'jazzy zelda', 'fixture sanity: YT core');

  const rows = [
    makeRow({ id: 9060, base_platform: 'instagram', caption: igCaption,
              published_at: '2026-06-22T10:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 9061, base_platform: 'tiktok',    caption: tkCaption,
              published_at: '2026-06-22T11:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 9062, base_platform: 'youtube',   caption: ytCaption,
              published_at: '2026-06-22T12:00:00Z', has_metric_point: 1 }),
  ];

  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'one group');

  const g = groups[0];
  // groupKey is the CORE (hashtag-stripped match key).
  assert.equal(g.groupKey, 'jazzy zelda', 'groupKey is the hashtag-stripped core');
  // displayCaption is the LONGEST full caption (with hashtags).
  assert.equal(g.displayCaption, igCaption,
    'displayCaption must be the longest full caption with hashtags (IG), not the bare core or any stripped version');
  // displayCaption must NOT be the core.
  assert.notEqual(g.displayCaption, g.groupKey,
    'displayCaption differs from groupKey (groupKey is core, displayCaption retains hashtags)');
  // displayCaption must contain at least one '#' (from the IG or TK caption).
  assert.ok(g.displayCaption.includes('#'),
    'displayCaption must include hashtags (it is the full raw caption, not the stripped core)');
});

test('I1: when only YouTube bare title exists alongside a TK hashtagged caption, displayCaption is the TK version', () => {
  const tkCaption = 'thomas the tank engine #nurseryrhymes #kidsongs #fyp';
  const ytCaption = 'thomas the tank engine';

  const rows = [
    makeRow({ id: 9070, base_platform: 'tiktok',  caption: tkCaption,
              published_at: '2026-06-18T09:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 9071, base_platform: 'youtube', caption: ytCaption,
              published_at: '2026-06-18T10:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'one group');
  assert.equal(groups[0].displayCaption, tkCaption,
    'TK caption (longer, has hashtags) wins over YT bare title as displayCaption');
});

// ══════════════════════════════════════════════════════════════════════════════
// §8 — groupKey is the core, not the full caption (I1 groupKey semantics)
// ══════════════════════════════════════════════════════════════════════════════

test('I1: groupKey is the hashtag-stripped normalized core, not the full caption', () => {
  const igCaption = 'evil rhymes sing along #kidsongs #nurseryrhymes';
  const tkCaption = 'evil rhymes sing along #fyp #viral #kidsmusic';

  const rows = [
    makeRow({ id: 9080, base_platform: 'instagram', caption: igCaption,
              published_at: '2026-06-10T08:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 9081, base_platform: 'tiktok',    caption: tkCaption,
              published_at: '2026-06-10T09:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'one group');
  // groupKey must be the core.
  assert.equal(groups[0].groupKey, 'evil rhymes sing along',
    'groupKey is the hashtag-stripped normalized core');
  // groupKey must not contain '#'.
  assert.ok(!groups[0].groupKey.includes('#'),
    'groupKey must never contain hashtags (it is the stripped core)');
});

// ══════════════════════════════════════════════════════════════════════════════
// §9 — The motivating live-data case: singular vs plural hashtag
//       (#nurseryrhyme vs #nurseryrhymes) same day → ONE group
// ══════════════════════════════════════════════════════════════════════════════

test('I1: singular #nurseryrhyme (TK) vs plural #nurseryrhymes (IG) same day → ONE group', () => {
  // This is the real live-data case that motivated I1. Under v1 full-caption
  // matching, "wheels on the bus #nurseryrhyme" ≠
  // "wheels on the bus #nurseryrhymes", so the 37-post TikTok tiktok_2 library
  // fell through entirely. Under I1 both cores are "wheels on the bus" → match.
  const tkCaption = 'wheels on the bus #nurseryrhyme #kidsongs #fyp';
  const igCaption = 'wheels on the bus #nurseryrhymes #kids #reels';

  const rows = [
    makeRow({ id: 9090, base_platform: 'tiktok',    caption: tkCaption,
              published_at: '2026-05-01T10:00:00Z', has_metric_point: 1, views: 25000 }),
    makeRow({ id: 9091, base_platform: 'instagram', caption: igCaption,
              published_at: '2026-05-01T11:00:00Z', has_metric_point: 1, views: 3000, post_type: 'reel' }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1,
    'I1: singular #nurseryrhyme vs plural #nurseryrhymes — same body → ONE group via core');
  assert.equal(groups[0].confidence, 'high', 'same-day → high confidence');
  assert.equal(ledger.postsInEvents, 2, 'both posts in the event');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial, 'partition law holds');
});

// ══════════════════════════════════════════════════════════════════════════════
// §10 — Hashtag-only caption (no body words) → empty core → shortEmptyCount
// ══════════════════════════════════════════════════════════════════════════════

test('I1: hashtag-only caption → empty core → shortEmptyCount (unmatchable)', () => {
  // A caption that is purely hashtags has no body words after stripping.
  // The core is empty (< 8 chars) → unmatchable → shortEmptyCount.
  const rows = [
    makeRow({ id: 9100, base_platform: 'tiktok',    caption: '#piano #fyp #music',
              published_at: '2026-06-22T10:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 9101, base_platform: 'instagram', caption: '#piano #reels #trending',
              published_at: '2026-06-22T11:00:00Z', has_metric_point: 1 }),
  ];
  const { groups, ledger } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 0,
    'hashtag-only captions → empty core → unmatchable → 0 groups');
  assert.equal(ledger.shortEmptyCount, 2,
    'both hashtag-only posts go to shortEmptyCount (empty core < 8)');
  assert.equal(ledger.noCrossMatch, 0, 'not in noCrossMatch (too short for that bucket)');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial, 'partition law holds');
});

// ══════════════════════════════════════════════════════════════════════════════
// §11 — Partition law on a mixed I1 fixture (all bucket types)
// ══════════════════════════════════════════════════════════════════════════════

test('I1 partition law: mixed fixture (core-match group + shortEmpty + noCrossMatch + catalogExcluded)', () => {
  const rows = [
    // I1 core-match group (IG hashtagged + YT bare → ONE group, 2 posts in event).
    makeRow({ id: 9200, base_platform: 'instagram', caption: 'jazzy zelda #piano #reels',
              published_at: '2026-06-22T10:00:00Z', has_metric_point: 1, views: 1500, post_type: 'reel' }),
    makeRow({ id: 9201, base_platform: 'youtube',   caption: 'jazzy zelda',
              published_at: '2026-06-22T11:00:00Z', has_metric_point: 1, views: 300 }),
    // shortEmptyCount: 7-char core (< 8).
    makeRow({ id: 9202, base_platform: 'tiktok',    caption: 'hi five #fyp',
              published_at: '2026-06-22T12:00:00Z', has_metric_point: 1 }),
    // noCrossMatch: long caption, only on one platform.
    makeRow({ id: 9203, base_platform: 'facebook',  caption: 'unique facebook post about the concert last night',
              published_at: '2026-06-22T13:00:00Z', has_metric_point: 1 }),
    // catalogExcluded: SoundCloud bare title.
    makeRow({ id: 9204, base_platform: 'soundcloud', caption: 'piano ballad',
              published_at: '2026-06-22T14:00:00Z' }),
  ];

  const { groups, ledger } = _buildSamePostGroups(rows);

  assert.equal(ledger.totalSocial, 5, 'all 5 posts accounted for');
  assert.equal(groups.length, 1, 'one core-match cross-post group');
  assert.equal(ledger.postsInEvents, 2, 'IG + YT in the event');
  assert.equal(ledger.shortEmptyCount, 1, 'the 7-char-core tiktok post');
  assert.equal(ledger.noCrossMatch, 1, 'the facebook-only long caption');
  assert.equal(ledger.catalogExcludedCount, 1, 'the soundcloud bare title');
  const partition = ledger.postsInEvents + ledger.noCrossMatch + ledger.shortEmptyCount + ledger.catalogExcludedCount;
  assert.equal(partition, ledger.totalSocial,
    `I1 partition law holds: ${ledger.postsInEvents}+${ledger.noCrossMatch}+${ledger.shortEmptyCount}+${ledger.catalogExcludedCount}=${partition} == ${ledger.totalSocial}`);
  // Tier counts.
  assert.equal(ledger.crossPostEvents, ledger.highConf + ledger.medConf + ledger.reviewCount,
    'crossPostEvents = sum of tier counts');
  assert.equal(ledger.highConf, 1, 'the same-day group is high confidence');
});

// ══════════════════════════════════════════════════════════════════════════════
// §12 — isShortCaption is always false in I1 (structural no-op)
// ══════════════════════════════════════════════════════════════════════════════

test('I1: isShortCaption is always false in any formed group (short cores are excluded, not reviewed)', () => {
  // Under I1, short-core rows never reach the group formation loop.
  // The isShortCaption field is retained for VM shape stability but is never true.
  const rows = [
    makeRow({ id: 9300, base_platform: 'tiktok',    caption: 'valid caption for grouping here',
              published_at: '2026-06-22T10:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 9301, base_platform: 'instagram', caption: 'valid caption for grouping here',
              published_at: '2026-06-22T11:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'group forms');
  assert.equal(groups[0].isShortCaption, false,
    'I1: isShortCaption is always false — short-core rows are excluded before grouping');
  // The reviewReason 'shortCaption' is also now unreachable via normal grouping.
  assert.notEqual(groups[0].reviewReason, 'shortCaption',
    'I1: reviewReason "shortCaption" is unreachable through normal grouping');
});

// ══════════════════════════════════════════════════════════════════════════════
// §13 — Truncation + core: wasTruncated still demotes confidence
// ══════════════════════════════════════════════════════════════════════════════

test('I1: truncated caption still demotes confidence (wasTruncated passthrough works)', () => {
  // A caption ending in '…' → wasTruncated=true → confidence demoted one tier.
  // Same-day (would be high) + truncated → medium.
  const truncCap = 'this is a longer caption that gets trun…';  // ends with '…'
  // Core: strip hashtags (none), normalize (drop trailing token), get 'this is a longer caption that gets'
  // That core is >8 chars, so it groups. wasTruncated=true.
  const { core, wasTruncated } = _captionCore(truncCap);
  assert.ok(core.length >= CORE_FLOOR_CHARS, 'truncated caption core is ≥ 8 chars → groups');
  assert.equal(wasTruncated, true, 'wasTruncated is true for truncated caption');

  const rows = [
    makeRow({ id: 9310, base_platform: 'tiktok',    caption: truncCap,
              published_at: '2026-06-22T10:00:00Z', has_metric_point: 1 }),
    makeRow({ id: 9311, base_platform: 'instagram', caption: truncCap,
              published_at: '2026-06-22T11:00:00Z', has_metric_point: 1 }),
  ];
  const { groups } = _buildSamePostGroups(rows);
  assert.equal(groups.length, 1, 'truncated same-day group forms');
  assert.equal(groups[0].confidence, 'medium',
    'same-day + truncated → demoted from high to medium (E18 step 3)');
  assert.equal(groups[0].wasTruncated, true, 'wasTruncated field set on the group');
  assert.equal(groups[0].reviewReason, 'truncated', 'reviewReason: truncated (not shortCaption)');
});
