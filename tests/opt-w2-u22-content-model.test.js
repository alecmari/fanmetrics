'use strict';

// tests/opt-w2-u22-content-model.test.js — the 1.6 Content model
// (DESIGN-1.6 §5.3, §4.2, §4.6; optimize-16 wave 2a-1, unit 2.2, 2026-09-25).
//
// Pins, all against adapters/content-adapter.js (pure where it can be):
//   · publish precision: exact / day only / estimated; an estimate prints
//     "~Sep 16 · estimated" and never a quoted relative label (not stored);
//   · the window: 7 / 28 (default) / 90 days / All, ending on the newest
//     CAPTURE (the read model's anchor), never the wall clock;
//   · grouping stage 1: manual override > the automatic rule (18-character
//     normalised caption prefix, DIFFERENT accounts, within 2 days, 3 when a
//     date is only known to the day) > single; captionMissing never merges;
//   · the lead upload is the largest single-platform figure, never a sum;
//   · Sort: Best vs usual (highest same-age multiple) and Needs attention;
//   · coverage: a Facebook/Twitch profile count (0 or 20) is never a
//     denominator;
//   · suggestions already grouped are not shown again;
//   · real paging: loadMorePosts reads the next offset and appends.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { ROWS, contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

const ROOT = path.resolve(__dirname, '..');
const ADAPTER = 'file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'content-adapter.js');
const A = () => import(ADAPTER);

function up(o) {
  return {
    id: o.postId, postId: o.postId, d: o.d, prec: o.prec || 'exact', publishedAt: o.publishedAt || `${o.d}T18:00:00.000Z`,
    pk: o.pk, bp: o.pk.replace(/_\d+$/, ''), handle: 'h', caption: o.caption, type: 'video', typeLabel: 'Video', cat: 'video',
    views: o.views == null ? null : o.views, likes: o.likes == null ? null : o.likes, comments: null, shares: null, saves: null,
    capDay: o.capDay || '2026-09-21', history: [], groupId: o.groupId || null, captionMissing: !!o.captionMissing, hasMetrics: true,
  };
}

// ── precision ───────────────────────────────────────────────────────────────

test('publishInfo: exact, day only (bare date, UTC midnight, Central midnight) and estimated (a millisecond fraction)', async () => {
  const { publishInfo } = await A();
  assert.deepEqual(publishInfo('2026-09-15T18:06:30.000Z'), { day: '2026-09-15', precision: 'exact' });
  assert.deepEqual(publishInfo('2026-09-14'), { day: '2026-09-14', precision: 'day' });
  assert.deepEqual(publishInfo('2026-09-14T00:00:00Z'), { day: '2026-09-14', precision: 'day' });
  assert.deepEqual(publishInfo('2026-09-14T05:00:00.000Z'), { day: '2026-09-14', precision: 'day' }, 'Central midnight (CDT)');
  assert.deepEqual(publishInfo('2026-09-16T17:05:10.123Z'), { day: '2026-09-16', precision: 'estimated' });
  assert.deepEqual(publishInfo('2026-09-16T03:01:11Z'), { day: '2026-09-15', precision: 'exact' }, 'filed on the Central calendar');
  assert.equal(publishInfo(null), null);
  assert.equal(publishInfo('not a date'), null);
});

test('publishText: "~Sep 16 · estimated" and "~Sep 14 (day only)"; the relative label is never quoted', async () => {
  const { publishText, publishShort } = await A();
  const est = publishText({ d: '2026-09-16', prec: 'estimated' }, { now: '2026-09-25' });
  assert.equal(est, '~Sep 16 · estimated');
  assert.doesNotMatch(est, /"|from/, 'the "5d" label is not stored, so it is never printed');
  assert.equal(publishText({ d: '2026-09-14', prec: 'day' }, { now: '2026-09-25' }), '~Sep 14 (day only)');
  assert.equal(publishText({ d: '2026-09-15', prec: 'exact' }, { now: '2026-09-25' }), 'Sep 15');
  assert.equal(publishShort({ d: '2026-09-14', prec: 'day' }, { now: '2026-09-25' }), '~Sep 14');
  assert.equal(publishText({ d: null }), null, 'no date is absent, never invented');
});

// ── windows ─────────────────────────────────────────────────────────────────

test('windows: 7 / 28 / 90 days / All, each ending on the anchor; 28 days is the default', async () => {
  const { contentWindows, CONTENT_DEFAULT_WINDOW, CONTENT_WINDOW_IDS } = await A();
  assert.equal(CONTENT_DEFAULT_WINDOW, '28d');
  assert.deepEqual(CONTENT_WINDOW_IDS, ['7d', '28d', '90d', 'life']);
  const w = contentWindows('2026-09-21');
  assert.deepEqual(w.map((x) => [x.id, x.lab, x.from, x.to]), [
    ['7d', '7 days', '2026-09-15', '2026-09-21'],
    ['28d', '28 days', '2026-08-25', '2026-09-21'],
    ['90d', '90 days', '2026-06-24', '2026-09-21'],
    ['life', 'All', null, '2026-09-21'],
  ]);
  const none = contentWindows(null);
  assert.ok(none.filter((x) => x.id !== 'life').every((x) => x.disabled && x.reason), 'no anchor: each dated window says why');
});

test('loadContentVM: the anchor is the read model\'s newest CAPTURE, not the newest publish date', async () => {
  const vm = await contentUniverseFixture({ anchor: '2026-09-21' });
  assert.equal(vm.anchor, '2026-09-21');
  assert.equal(vm.anchorSource, 'capture');
  assert.equal(vm.win.to, '2026-09-19', 'the newest publish is a different fact');
  const w28 = vm.windows.find((x) => x.id === '28d');
  assert.equal(w28.from, '2026-08-25');
});

test('loadContentVM: absent figures stay null, never 0; an estimated Facebook date keeps its precision', async () => {
  const vm = await contentUniverseFixture();
  const fb = vm.posts.find((p) => p.postId === 1648);
  assert.equal(fb.likes, null);
  assert.equal(fb.prec, 'estimated');
  const photo = vm.posts.find((p) => p.postId === 1650);
  assert.equal(photo.views, null);
  assert.equal(photo.typeLabel, 'Photo');
  const reel = vm.posts.find((p) => p.postId === 1651);
  assert.equal(reel.typeLabel, 'Reel', 'an Instagram video with a /reel/ link is a Reel');
  assert.equal(reel.cat, 'reel');
});

// ── grouping ────────────────────────────────────────────────────────────────

test('grouping: the real Voice clip — Facebook (day only), Instagram and YouTube group; TikTok 4 days later stands alone', async () => {
  const { buildPostGroups } = await A();
  const vm = await contentUniverseFixture();
  const groups = buildPostGroups(vm.posts);
  const voice = groups.find((g) => g.uploads.some((p) => p.postId === 1651));
  assert.deepEqual(voice.uploads.map((p) => p.postId).sort(), [1631, 1646, 1651]);
  assert.equal(voice.basis, 'auto');
  assert.equal(voice.lead.postId, 1651, 'the lead is the largest single-platform figure (Instagram 4,221,780 views)');
  assert.equal(voice.first.postId, 1631, 'the first upload is the earliest published');
  const tt = groups.find((g) => g.uploads.some((p) => p.postId === 1644));
  assert.equal(tt.uploads.length, 1);
  const reaction = groups.find((g) => g.uploads.some((p) => p.postId === 1648));
  assert.equal(reaction.uploads.length, 1, 'a different caption is a different post');
  assert.equal(groups.length, 4);
  assert.equal(groups[0].uploads[0].postId, 1644, 'newest first');
});

test('grouping: two uploads on the SAME account never auto-group, however alike', async () => {
  const { buildPostGroups } = await A();
  const g = buildPostGroups([
    up({ postId: 1, pk: 'instagram', d: '2026-09-10', caption: 'just the two of us #funk' }),
    up({ postId: 2, pk: 'instagram', d: '2026-09-10', caption: 'just the two of us #piano' }),
  ]);
  assert.equal(g.length, 2);
});

test('grouping: different accounts on one platform (instagram, instagram_2) can group', async () => {
  const { buildPostGroups } = await A();
  const g = buildPostGroups([
    up({ postId: 1, pk: 'instagram', d: '2026-09-10', caption: 'the lost woods #pixel' }),
    up({ postId: 2, pk: 'instagram_2', d: '2026-09-11', caption: 'the lost woods #arcadian' }),
  ]);
  assert.equal(g.length, 1);
});

test('grouping: 2 days apart groups, 3 days does not — unless a date is only known to the day (3)', async () => {
  const { buildPostGroups, AUTO_GROUP_RULE } = await A();
  assert.deepEqual([AUTO_GROUP_RULE.prefixChars, AUTO_GROUP_RULE.withinDays, AUTO_GROUP_RULE.impreciseExtraDays], [18, 2, 1]);
  const cap = 'dancing queen #abba #music';
  assert.equal(buildPostGroups([up({ postId: 1, pk: 'tiktok', d: '2026-07-28', caption: cap }), up({ postId: 2, pk: 'facebook', d: '2026-07-30', caption: cap })]).length, 1);
  assert.equal(buildPostGroups([up({ postId: 1, pk: 'tiktok', d: '2026-07-27', caption: cap }), up({ postId: 2, pk: 'facebook', d: '2026-07-30', caption: cap })]).length, 2);
  assert.equal(buildPostGroups([up({ postId: 1, pk: 'tiktok', d: '2026-07-27', caption: cap }), up({ postId: 2, pk: 'facebook', d: '2026-07-30', prec: 'day', caption: cap })]).length, 1);
});

test('grouping: the key is the normalised 18-character prefix — accents fold, tags and mentions drop, short captions never auto-group', async () => {
  const { groupCaptionKey } = await A();
  assert.equal(groupCaptionKey('singing with raphael dubré on the stage❤️ @btvthestage'), 'singing with rapha');
  assert.equal(groupCaptionKey('Singing with Raphael Dubre on The Stage'), 'singing with rapha');
  assert.equal(groupCaptionKey('#fyp #music'), null, 'nothing but tags');
  assert.equal(groupCaptionKey('hi'), null, 'too short to be evidence');
  assert.equal(groupCaptionKey(null), null);
});

test('grouping: a manual override wins; solo: forces a single post; captionMissing never merges', async () => {
  const { buildPostGroups } = await A();
  const g = buildPostGroups([
    up({ postId: 1, pk: 'instagram', d: '2026-09-10', caption: 'first caption entirely', groupId: 'cr-1-2' }),
    up({ postId: 2, pk: 'facebook', d: '2026-09-01', caption: 'something else', groupId: 'cr-1-2' }),
    up({ postId: 3, pk: 'tiktok', d: '2026-09-10', caption: 'first caption entirely', groupId: 'solo:3' }),
    up({ postId: 4, pk: 'youtube', d: '2026-09-12', caption: 'Untitled post', captionMissing: true }),
    up({ postId: 5, pk: 'twitch', d: '2026-09-12', caption: 'Untitled post', captionMissing: true }),
  ]);
  const manual = g.find((x) => x.basis === 'manual');
  assert.deepEqual(manual.uploads.map((p) => p.postId).sort(), [1, 2], 'different captions, one post, because the owner said so');
  assert.ok(g.find((x) => x.uploads.length === 1 && x.uploads[0].postId === 3), 'solo stays alone');
  assert.equal(g.filter((x) => x.uploads.some((p) => p.postId === 4 || p.postId === 5)).length, 2, 'missing captions never merge');
});

test('leadUpload: views when any upload has views, else likes; figures are compared, never added', async () => {
  const { leadUpload } = await A();
  const a = up({ postId: 1, pk: 'instagram', d: '2026-09-10', caption: 'x', views: 100, likes: 900 });
  const b = up({ postId: 2, pk: 'facebook', d: '2026-09-09', caption: 'x', views: 300 });
  assert.equal(leadUpload([a, b]).postId, 2);
  const c = up({ postId: 3, pk: 'instagram', d: '2026-09-10', caption: 'x', likes: 50 });
  const d = up({ postId: 4, pk: 'facebook', d: '2026-09-10', caption: 'x', likes: 70 });
  assert.equal(leadUpload([c, d]).postId, 4);
});

// ── sort ────────────────────────────────────────────────────────────────────

test('sortGroups: Best vs usual ranks the highest SAME-AGE multiple first, then ages-differ, then no baseline', async () => {
  const { sortGroups } = await A();
  const g = (key, sortKey) => ({ key, sortKey, uploads: [] });
  const groups = [g('a', '3'), g('b', '2'), g('c', '1'), g('d', '4')];
  const perf = new Map([
    ['a', { best: null, lead: { basis: 'ages_differ', ratio: 900 }, byPost: new Map(), needsAttention: false }],
    ['b', { best: { basis: 'same_age', ratio: 12 }, lead: { basis: 'same_age', ratio: 12 }, byPost: new Map(), needsAttention: false }],
    ['c', { best: { basis: 'same_age', ratio: 485 }, lead: { basis: 'ages_differ', ratio: 217 }, byPost: new Map(), needsAttention: false }],
  ]);
  assert.deepEqual(sortGroups(groups, 'best', perf).map((x) => x.key), ['c', 'b', 'a', 'd']);
  assert.deepEqual(sortGroups(groups, 'newest', perf).map((x) => x.key), ['d', 'a', 'b', 'c']);
});

test('sortGroups: Needs attention puts posts whose best upload is under half of usual first, lowest first', async () => {
  const { sortGroups } = await A();
  const g = (key, sortKey) => ({ key, sortKey, uploads: [] });
  const mk = (ratio) => ({ needsAttention: ratio < 0.5, byPost: new Map([[1, { basis: 'same_age', ratio }]]) });
  const perf = new Map([['a', mk(0.4)], ['b', mk(0.1)], ['c', mk(3)]]);
  assert.deepEqual(sortGroups([g('a', '3'), g('b', '1'), g('c', '9')], 'attention', perf).map((x) => x.key), ['b', 'a', 'c']);
});

// ── coverage ────────────────────────────────────────────────────────────────

test('coverage: a Facebook or Twitch profile count (20, 0) is never a denominator; others print "N of M"', async () => {
  const { coverageRows } = await A();
  const vm = { accounts: ['facebook', 'twitch', 'tiktok_2', 'instagram'], handles: { tiktok_2: 'mrsynthman' } };
  const rows = coverageRows(vm, {
    saved: { facebook: 191, twitch: 12, tiktok_2: 71, instagram: 191 },
    reported: { facebook: { n: 20 }, twitch: { n: 0 }, tiktok_2: { n: 819, day: '2026-09-21' }, instagram: { n: 151 } },
  });
  const by = Object.fromEntries(rows.map((r) => [r.pk, r]));
  assert.equal(by.facebook.denominator, null);
  assert.match(by.facebook.note, /doesn't report a lifetime count/);
  assert.equal(by.twitch.denominator, null);
  assert.equal(by.tiktok_2.denominator, 819);
  assert.equal(by.instagram.denominator, null, 'saved above the profile count: no fraction, the two facts stated');
  assert.equal(by.instagram.note, '191 saved · profile shows 151');
  const none = coverageRows(vm, { saved: { facebook: 3 } });
  // 2026-09-25 optimize-16 w2a1i: absent here never claims the count was not
  // read (the clone holds total_posts from Sep 21); it says only that none is
  // on file for this screen.
  assert.equal(none.find((r) => r.pk === 'tiktok_2').note, 'no profile count on file here');
  assert.equal(none.find((r) => r.pk === 'tiktok_2').saved, null, 'an unread count is absent, never 0');
});

// ── suggestions ─────────────────────────────────────────────────────────────

test('openSuggestions: a suggestion already grouped (or out of view) is not shown again', async () => {
  const { buildPostGroups, openSuggestions } = await A();
  const vm = await contentUniverseFixture();
  const groups = buildPostGroups(vm.posts);
  const ids = new Set(vm.posts.map((p) => p.postId));
  const sug = [
    { suggestionId: 'x', postIds: [1631, 1651], reason: 'Same caption' },
    { suggestionId: 'y', postIds: [1644, 1651], reason: 'Captions start the same way' },
    { suggestionId: 'z', postIds: [1644, 999999], reason: 'out of view' },
  ];
  assert.deepEqual(openSuggestions(sug, groups, ids).map((s) => s.suggestionId), ['y']);
});

// ── real paging ─────────────────────────────────────────────────────────────

test('loadMorePosts: the next page at offset = loaded, appended; windowNeedsMore says when a window is not covered yet', async () => {
  const { loadMorePosts, windowNeedsMore } = await A();
  const vm = await contentUniverseFixture({ rows: ROWS.slice(0, 3), total: 6 });
  assert.equal(vm.complete, false);
  const w90 = vm.windows.find((w) => w.id === '90d');
  assert.equal(windowNeedsMore(vm, w90), true);
  let offsets = [];
  global.window = { api: { v2: { postHistory: { load: async (_id, o) => { offsets.push(o.offset); return { total: 6, posts: ROWS.slice(o.offset, o.offset + o.limit) }; } } } } };
  try {
    const more = await loadMorePosts(vm);
    assert.deepEqual(offsets, [3]);
    assert.equal(more.posts.length, 6);
    assert.equal(more.complete, true);
    assert.equal(more.posts[0], vm.posts[0], 'loaded rows kept as they were');
    assert.equal(windowNeedsMore(more, w90), false);
    offsets = [];
    const again = await loadMorePosts(more);
    assert.equal(again, more, 'nothing left: no read');
    assert.deepEqual(offsets, []);
  } finally { delete global.window; }
});
