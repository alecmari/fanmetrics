'use strict';

// optimize-16 w0-7 (2026-09-25) — ONE definition of "the same post".
//
// Finding content-cross-post-fragmented: Elias Thorne's Voice/Dubré clip sat on
// four separate Content cards (IG reel 1651 at 4,221,780 views, YT short 1646 at
// 627,007, FB video 1631 at 492,630, TikTok 1644 at 69,274) because each
// platform's caption was worded differently, and Compare's exact caption-core
// matcher did not group them either. The rows below are copied from the real
// clone (captions, publish times, platforms, latest views) so the regression is
// pinned on the data that exposed it.
//
// Pins:
//   1 · Compare's primitives now live in _same-post-match.js and
//       compare-read-model re-exports the SAME functions (no second copy);
//   2 · captionStem folds accents, drops @mentions/hashtags/URLs/emoji and a
//       Facebook "... See more" tail (the glued, chopped word with it);
//   3 · suggestSameCreatives groups the four Dubré placements, groups the
//       reaction video separately, pairs Delia's 9/11 posts only as 'review',
//       and never merges two posts from one platform account;
//   4 · group ids are deterministic and valid for the overrides write model.

const test = require('node:test');
const assert = require('node:assert/strict');

const match = require('../electron/v2/read-models/_same-post-match');
const compare = require('../electron/v2/read-models/compare-read-model');
const { normalizeGroupId } = require('../electron/v2/write-models/post-group-overrides');

// Real clone rows (Elias Thorne a622d8bb…, Delia Marsh 5e92973e…), 2026-09-25.
const ELIAS_ROWS = [
  { id: 1631, platform_key: 'facebook', base_platform: 'facebook', post_type: 'video', published_at: '2026-09-14T05:00:00.000Z',
    caption: 'singing with raphael dubré on the stage❤️ The\nStage Raphael Dubré... See more', views: 492630 },
  { id: 1644, platform_key: 'tiktok', base_platform: 'tiktok', post_type: 'short', published_at: '2026-09-19T19:27:06.000Z',
    caption: "singing with raphael dubré on the stage❤️ @BTV's The Stage #thestage #raphaeldubré #blindaudition ", views: 69274 },
  { id: 1645, platform_key: 'youtube', base_platform: 'youtube', post_type: 'short', published_at: '2026-09-19T19:23:42Z',
    caption: 'my reaction to singing with raphael dubré #thestage #raphaeldubre #blindauditions', views: 426 },
  { id: 1646, platform_key: 'youtube', base_platform: 'youtube', post_type: 'short', published_at: '2026-09-16T03:01:11Z',
    caption: 'singing with raphael dubré on The Stage #thestage #raphaeldubre #blindauditions', views: 627007 },
  { id: 1647, platform_key: 'facebook', base_platform: 'facebook', post_type: 'video', published_at: '2026-09-16T18:05:44.043Z',
    caption: 'a life changing moment The Stage \n\n#coolerthanme #mikeposner #ma... See more', views: 84278 },
  { id: 1648, platform_key: 'facebook', base_platform: 'facebook', post_type: 'video', published_at: '2026-09-16T18:05:44.043Z',
    caption: 'My reaction to singing with Raphael Dubré The\nStage ... See more', views: 154657 },
  { id: 1651, platform_key: 'instagram', base_platform: 'instagram', post_type: 'reel', published_at: '2026-09-15T18:06:30.000Z',
    caption: 'singing with raphael dubré on the stage❤️ @btvthestage @raphaeldubre \n\n#thestage #raphaeldubré #eliasthorne #haventseenyouyet #thestageblinds',
    views: 4221780 },
];
const DELIA_ROWS = [
  { id: 1640, platform_key: 'instagram', base_platform: 'instagram', post_type: 'reel', published_at: '2026-09-11T17:13:55.000Z',
    caption: 'Remembering 9/11 in the Heartland. Love, Peace and Mercy to you all. \n#911 #remember #kansas #healing #sunflowers' },
  { id: 1641, platform_key: 'facebook', base_platform: 'facebook', post_type: 'post', published_at: '2026-09-11T05:00:00.000Z',
    caption: 'In remembrance of this day, 9/11. Sending\nmercy, love and peace to all. 💜' },
];

test('1 · compare-read-model re-exports the extracted primitives, not a copy', () => {
  assert.equal(compare._normalizeCaption, match.normalizeCaption);
  assert.equal(compare._captionCore, match.captionCore);
  assert.equal(compare._isSoundCloudBareTitle, match.isSoundCloudBareTitle);
  assert.equal(compare.CORE_FLOOR_CHARS, 8);
  assert.equal(compare.MIN_AUTO_MATCH_CHARS, 12);
  // Compare's own grouping is unchanged: exact cores still split the Dubré clip
  // (it auto-groups, so it keeps the strict rule; Content gets suggestions).
  const rows = ELIAS_ROWS.map((r) => ({ ...r, has_metric_point: 1 }));
  const { groups } = compare._buildSamePostGroups(rows);
  assert.equal(groups.filter((g) => g.rows.some((r) => r.id === 1651)).length, 0);
});

test('2 · captionStem: accents, mentions, hashtags, emoji and a "See more" tail', () => {
  assert.deepEqual(match.captionStem(ELIAS_ROWS[6].caption).stem, 'singing with raphael dubre on the stage');
  assert.deepEqual(match.captionStem(ELIAS_ROWS[1].caption).stem, 'singing with raphael dubre on the stage the stage');
  // The glued, chopped word ("Dubré...") goes with the tail; truncation is flagged.
  const fb = match.captionStem(ELIAS_ROWS[0].caption);
  assert.equal(fb.stem, 'singing with raphael dubre on the stage the stage raphael');
  assert.equal(fb.wasTruncated, true);
  // A word separated from the ellipsis by a space was complete and is kept.
  assert.equal(match.captionStem(ELIAS_ROWS[5].caption).stem, 'my reaction to singing with raphael dubre the stage');
  assert.equal(match.captionStem('see https://x.co/a now 9/11').stem, 'see now 9 11');
  assert.deepEqual(match.captionStem(null), { stem: '', words: [], wasTruncated: false });
  assert.deepEqual(match.captionStem('#only #tags @someone'), { stem: '', words: [], wasTruncated: false });
});

test('3a · the four Dubré placements are ONE suggested creative (real clone rows)', () => {
  const out = match.suggestSameCreatives(ELIAS_ROWS);
  const clip = out.find((g) => g.postIds.includes(1651));
  assert.ok(clip, 'the IG reel is in a suggestion');
  assert.deepEqual(clip.postIds, [1631, 1644, 1646, 1651]);
  assert.equal(clip.kind, 'caption-start');
  assert.equal(clip.spanDays, 5.6);               // Sep 14 05:00 → Sep 19 19:27
  assert.equal(clip.confidence, 'review');        // > 3 days apart: the owner confirms
  assert.equal(clip.reason, 'Captions start the same way, published within 6 days');
  // Members keep their own rows (and their own figures) — nothing is summed.
  assert.deepEqual(clip.rows.map((r) => r.views).sort((a, b) => b - a), [4221780, 627007, 492630, 69274]);
  assert.equal(clip.suggestionId, 'cr-1631-1644-1646-1651');
});

test('3b · the reaction video is its own creative; the unrelated FB video joins nothing', () => {
  const out = match.suggestSameCreatives(ELIAS_ROWS);
  const reaction = out.find((g) => g.postIds.includes(1645));
  assert.deepEqual(reaction.postIds, [1645, 1648]);
  assert.equal(reaction.kind, 'caption-start');
  assert.ok(!out.some((g) => g.postIds.includes(1647)), '"a life changing moment" matches nothing');
  // Every post appears in at most one suggestion.
  const seen = out.flatMap((g) => g.postIds);
  assert.equal(new Set(seen).size, seen.length);
});

test("3c · Delia's differently-worded 9/11 posts are suggested only as 'review'", () => {
  const out = match.suggestSameCreatives(DELIA_ROWS);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].postIds, [1640, 1641]);
  assert.equal(out[0].kind, 'similar-caption');
  assert.equal(out[0].confidence, 'review');
  // The same two captions two days apart are NOT suggested (the loose tier is same-day only).
  const later = [DELIA_ROWS[0], { ...DELIA_ROWS[1], published_at: '2026-09-13T05:00:00.000Z' }];
  assert.equal(match.suggestSameCreatives(later).length, 0);
});

test('3d · never two placements from one account; undated posts are left out', () => {
  const a = { id: 1, platform_key: 'instagram', base_platform: 'instagram', published_at: '2026-09-01T10:00:00Z', caption: 'the long caption about my new single today' };
  const b = { id: 2, platform_key: 'instagram', base_platform: 'instagram', published_at: '2026-09-01T11:00:00Z', caption: 'the long caption about my new single today' };
  const c = { id: 3, platform_key: 'tiktok', base_platform: 'tiktok', published_at: '2026-09-01T12:00:00Z', caption: 'the long caption about my new single today' };
  const d = { id: 4, platform_key: 'facebook', base_platform: 'facebook', published_at: null, caption: 'the long caption about my new single today' };
  assert.equal(match.matchPair(a, b), null);
  const out = match.suggestSameCreatives([a, b, c, d]);
  assert.equal(out.length, 1);
  assert.equal(out[0].postIds.length, 2);
  assert.ok(out[0].postIds.includes(3));
  assert.equal(out[0].kind, 'same-caption');
  assert.equal(out[0].confidence, 'high');
  // instagram_2 is a different account of the same platform: allowed.
  const a2 = { ...a, id: 5, platform_key: 'instagram_2' };
  assert.deepEqual(match.matchPair(a, a2).kind, 'same-caption');
});

test('3e · a caption start more than 7 days apart is not suggested; short starts never match', () => {
  const a = { id: 1, platform_key: 'youtube', base_platform: 'youtube', published_at: '2026-09-01T00:00:00Z', caption: 'singing with raphael dubré on The Stage' };
  const b = { id: 2, platform_key: 'instagram', base_platform: 'instagram', published_at: '2026-09-09T00:00:01Z', caption: 'singing with raphael dubré on the stage ❤️ tonight' };
  assert.equal(match.matchPair(a, b), null);
  const shortA = { ...a, caption: 'new song' };
  const shortB = { ...b, published_at: '2026-09-01T01:00:00Z', caption: 'new song out on all platforms' };
  assert.equal(match.matchPair(shortA, shortB), null);
});

test('4 · creativeGroupId is deterministic and passes the write model rules', () => {
  assert.equal(match.creativeGroupId([1651, 1631, 1646, 1644, 1651]), 'cr-1631-1644-1646-1651');
  assert.equal(normalizeGroupId(match.creativeGroupId([1651, 1631])), 'cr-1631-1651');
  const many = Array.from({ length: 40 }, (_, i) => 100000 + i);
  const id = match.creativeGroupId(many);
  assert.equal(id, 'cr-100000-100039-n40');
  assert.equal(normalizeGroupId(id), id);
  assert.equal(match.creativeGroupId([]), null);
});

test('confidence tiers: exact captions follow the date tiers; looser matches are capped', () => {
  assert.equal(match.suggestionConfidence('same-caption', 0.5, false), 'high');
  assert.equal(match.suggestionConfidence('same-caption', 0.5, true), 'medium');
  assert.equal(match.suggestionConfidence('same-caption', 2, false), 'medium');
  assert.equal(match.suggestionConfidence('caption-start', 0.2, false), 'medium');
  assert.equal(match.suggestionConfidence('caption-start', 5.6, false), 'review');
  assert.equal(match.suggestionConfidence('similar-caption', 0, false), 'review');
});
