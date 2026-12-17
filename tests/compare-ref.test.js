'use strict';

// tests/compare-ref.test.js — W-INT-4 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 3 COMPARE, §7 W-INT-4). adapters/compare-ref.js normalizes the
// THREE natural pinnable-entity shapes (Music release row, Explore chart
// series, Timeline lane-event) into one core/compare-set.js pin candidate.
//
// Covers:
//   - fromRelease: always 'streaming' base, snapshot carries total/delta,
//     honest null on a malformed release
//   - fromExploreSeries: base derived from series.platform (streaming vs
//     social base platforms) OR the metricId prefix for an aggregate series;
//     snapshot carries the real points/xFracs (no re-fetch)
//   - fromTimelineEvent: base from laneId (releases→streaming,
//     posts/pitching→social, milestones/imports/goals→null/unknown — never
//     guessed); title resolution falls back through rawEvent fields
//   - baseForPlatformKey: streaming vs social classification, compound-key
//     stripping (instagram_2 → social)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadModule() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'compare-ref.js')
  );
}

// ===========================================================================
// (A) baseForPlatformKey
// ===========================================================================

test('baseForPlatformKey: streaming bases classify as streaming', async () => {
  const { baseForPlatformKey } = await loadModule();
  for (const key of ['spotify', 'apple', 'applemusic', 'amazon', 'pandora', 'youtube', 'youtubemusic', 'soundcloud']) {
    assert.strictEqual(baseForPlatformKey(key), 'streaming', key);
  }
});

test('baseForPlatformKey: social bases classify as social', async () => {
  const { baseForPlatformKey } = await loadModule();
  for (const key of ['instagram', 'tiktok', 'facebook', 'twitter', 'bluesky', 'twitch']) {
    assert.strictEqual(baseForPlatformKey(key), 'social', key);
  }
});

test('baseForPlatformKey: compound keys strip the _N suffix before classifying', async () => {
  const { baseForPlatformKey } = await loadModule();
  assert.strictEqual(baseForPlatformKey('instagram_2'), 'social');
  assert.strictEqual(baseForPlatformKey('spotify_3'), 'streaming');
});

// ===========================================================================
// (B) fromRelease
// ===========================================================================

test('fromRelease: always base "streaming", carries id/title/meta into the pin', async () => {
  const { fromRelease } = await loadModule();
  const pin = fromRelease({ id: 'r1', title: 'Glass', meta: 'Single · Jul 2026', total: '294,525', week: '+1.2K', weekTone: 'pos' });
  assert.strictEqual(pin.kind, 'release');
  assert.strictEqual(pin.base, 'streaming');
  assert.strictEqual(pin.entityRef, 'release:r1');
  assert.strictEqual(pin.label, 'Glass');
  assert.strictEqual(pin.sublabel, 'Single · Jul 2026');
  assert.strictEqual(pin.snapshot.total, '294,525');
  assert.strictEqual(pin.snapshot.deltaLabel, '+1.2K');
  assert.strictEqual(pin.snapshot.deltaTone, 'pos');
});

test('fromRelease: a missing/untitled release still returns an honest fallback label, never throws', async () => {
  const { fromRelease } = await loadModule();
  const pin = fromRelease({ id: 'r2' });
  assert.strictEqual(pin.label, 'Untitled release');
  assert.strictEqual(pin.sublabel, null);
});

test('fromRelease: null/malformed input returns null (no id → not a pinnable entity)', async () => {
  const { fromRelease } = await loadModule();
  assert.strictEqual(fromRelease(null), null);
  assert.strictEqual(fromRelease({}), null);
  assert.strictEqual(fromRelease(undefined), null);
});

// ===========================================================================
// (B2) fromPost — S6-C2 (docs/v5-redesign/S6-CONTENT-DECISIONS.md), the
// Content/Library pin normalizer. Always base "social" (a post's views/
// engagement never shares an axis with a catalog stream count — the SAME
// law reach.js/fromRelease apply, just the other direction). entityRef is
// namespaced 'post:<id>', distinct from fromTimelineEvent's own
// 'timeline:posts:<eventRef>' namespace for a Timeline post-lane pin — the
// two are genuinely different pin identities today (see fromPost's own
// header comment for why), not a dedupe bug.
// ===========================================================================

test('fromPost: always base "social", entityRef namespaced "post:<id>" (distinct from fromTimelineEvent\'s "timeline:posts:<ref>")', async () => {
  const { fromPost } = await loadModule();
  const pin = fromPost({ id: 42, caption: 'september is out', platformLabel: 'Instagram', views: 25900, vsTypical: '×2.1' });
  assert.strictEqual(pin.kind, 'post');
  assert.strictEqual(pin.base, 'social');
  assert.strictEqual(pin.entityRef, 'post:42');
  assert.strictEqual(pin.label, 'september is out');
  assert.strictEqual(pin.sublabel, 'Instagram');
});

test('fromPost: snapshot.total is the PRE-FORMATTED compact views string (matches compare-tray.js\'s stat-card contract, which renders it raw)', async () => {
  const { fromPost } = await loadModule();
  const pin = fromPost({ id: 42, caption: 'september is out', views: 25900 });
  // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k).
  // 2026-09-25 optimize-16 w0b (u06 format kernel): compact thousands are uppercase K (DESIGN-1.6 §4.2).
  assert.strictEqual(pin.snapshot.total, '25.9K');
  assert.strictEqual(pin.snapshot.headline, null);
});

test('fromPost: snapshot.deltaLabel carries vsTypical when present, honestly null otherwise', async () => {
  const { fromPost } = await loadModule();
  const withTypical = fromPost({ id: 42, caption: 'a', views: 100, vsTypical: '×2.1' });
  assert.strictEqual(withTypical.snapshot.deltaLabel, '×2.1 typical');
  const withoutTypical = fromPost({ id: 43, caption: 'b', views: 100, vsTypical: null });
  assert.strictEqual(withoutTypical.snapshot.deltaLabel, null);
});

test('fromPost: a platform that never reports views (Facebook/Bluesky — views null) falls back to the engagement label, never a fabricated total', async () => {
  const { fromPost } = await loadModule();
  const pin = fromPost({ id: 9, caption: 'KC show recap', views: null, engagementRate: 4.5, engagementLabel: '4.5%' });
  assert.strictEqual(pin.snapshot.total, null, 'never a fabricated total when the platform does not report views');
  assert.strictEqual(pin.snapshot.headline, '4.5% engagement');
});

test('fromPost: no views AND no real engagement (engagementLabel "—") → both total and headline stay honestly null, never a placeholder string', async () => {
  const { fromPost } = await loadModule();
  const pin = fromPost({ id: 10, caption: 'no data yet', views: null, engagementRate: 0, engagementLabel: '—' });
  assert.strictEqual(pin.snapshot.total, null);
  assert.strictEqual(pin.snapshot.headline, null);
});

test('fromPost: an untitled post falls back to an honest label, never throws', async () => {
  const { fromPost } = await loadModule();
  const pin = fromPost({ id: 11, caption: null, views: 10 });
  assert.strictEqual(pin.label, 'Untitled post');
  assert.strictEqual(pin.sublabel, null);
});

test('fromPost: null/malformed input returns null (no id → not a pinnable entity)', async () => {
  const { fromPost } = await loadModule();
  assert.strictEqual(fromPost(null), null);
  assert.strictEqual(fromPost({}), null);
  assert.strictEqual(fromPost(undefined), null);
});

// ===========================================================================
// (C) fromExploreSeries
// ===========================================================================

test('fromExploreSeries: a per-platform series classifies base from series.platform', async () => {
  const { fromExploreSeries } = await loadModule();
  const social = fromExploreSeries({ seriesId: 's1', ref: 'followers:instagram', name: 'Instagram · Followers', platform: 'instagram', color: '#fff', points: [1, 2, 3] });
  assert.strictEqual(social.base, 'social');
  const streaming = fromExploreSeries({ seriesId: 's2', ref: 'listeners:spotify', name: 'Spotify · Listeners', platform: 'spotify', color: '#fff', points: [1, 2, 3] });
  assert.strictEqual(streaming.base, 'streaming');
});

test('fromExploreSeries: an aggregate series (no platform) classifies from its metricId — streamsTotal/streams/listeners (HUB_METRICS group:"Streaming" ids) → streaming, else social', async () => {
  const { fromExploreSeries } = await loadModule();
  const streamsTotalAgg = fromExploreSeries({ seriesId: 'streamsTotal', ref: 'streamsTotal', name: 'Catalog streams', points: [1, 2] });
  assert.strictEqual(streamsTotalAgg.base, 'streaming', 'streamsTotal is the real hub.js HUB_METRICS id for the catalog-total aggregate');
  const streamsAgg = fromExploreSeries({ seriesId: 'streams', ref: 'streams', name: 'Streams by service', points: [1, 2] });
  assert.strictEqual(streamsAgg.base, 'streaming');
  const listenersAgg = fromExploreSeries({ seriesId: 'listeners', ref: 'listeners', name: 'Monthly listeners', points: [1, 2] });
  assert.strictEqual(listenersAgg.base, 'streaming');
  const postsAgg = fromExploreSeries({ seriesId: 'posts', ref: 'posts', name: 'Content published', points: [1, 2] });
  assert.strictEqual(postsAgg.base, 'social');
  const engagementAgg = fromExploreSeries({ seriesId: 'engagement', ref: 'engagement', name: 'Engagement', points: [1, 2] });
  assert.strictEqual(engagementAgg.base, 'social');
  const pitchesAgg = fromExploreSeries({ seriesId: 'pitchesSent', ref: 'pitchesSent', name: 'Pitches sent', points: [1, 2] });
  assert.strictEqual(pitchesAgg.base, 'social', 'Playlisting group also folds to social — never shares an axis with a streams number either');
});

test('fromExploreSeries: snapshot carries the REAL points/xFracs arrays (a copy, not a live reference) + the last non-null value', async () => {
  const { fromExploreSeries } = await loadModule();
  const points = [10, null, 30];
  const xFracs = [0, 0.5, 1];
  const pin = fromExploreSeries({ seriesId: 's1', ref: 'followers:instagram', name: 'IG', platform: 'instagram', color: 'red', points, xFracs });
  assert.deepStrictEqual(pin.snapshot.points, [10, null, 30]);
  assert.notStrictEqual(pin.snapshot.points, points, 'must be a copy, not the same array reference');
  assert.deepStrictEqual(pin.snapshot.xFracs, [0, 0.5, 1]);
  assert.strictEqual(pin.snapshot.lastValue, 30, 'last NON-NULL value, not the trailing null');
});

test('fromExploreSeries: falls back to seriesId when ref is absent (a legacy metric-mode series)', async () => {
  const { fromExploreSeries } = await loadModule();
  const pin = fromExploreSeries({ seriesId: 'followers', name: 'Followers', points: [1] });
  assert.strictEqual(pin.entityRef, 'series:followers');
});

test('fromExploreSeries: null/malformed input returns null', async () => {
  const { fromExploreSeries } = await loadModule();
  assert.strictEqual(fromExploreSeries(null), null);
  assert.strictEqual(fromExploreSeries({}), null);
});

// ===========================================================================
// (D) fromTimelineEvent
// ===========================================================================

test('fromTimelineEvent: releases lane → streaming base; posts/pitching → social; milestones/imports/goals → null (never guessed)', async () => {
  const { fromTimelineEvent } = await loadModule();
  const rel = fromTimelineEvent({ laneId: 'releases', eventRef: 'e1', date: '2026-07-01' }, { title: 'Glass' });
  assert.strictEqual(rel.base, 'streaming');
  const post = fromTimelineEvent({ laneId: 'posts', eventRef: 'e2', date: '2026-07-02' }, { title: 'A post' });
  assert.strictEqual(post.base, 'social');
  const pitch = fromTimelineEvent({ laneId: 'pitching', eventRef: 'e3', date: '2026-07-03' }, { title: 'A pitch' });
  assert.strictEqual(pitch.base, 'social');
  const milestone = fromTimelineEvent({ laneId: 'milestones', eventRef: 'e4', date: '2026-07-04' }, { title: 'A milestone' });
  assert.strictEqual(milestone.base, null);
});

test('fromTimelineEvent: title resolution falls back title → label → trackTitle → headline', async () => {
  const { fromTimelineEvent } = await loadModule();
  const sel = { laneId: 'posts', eventRef: 'e1', date: '2026-07-01' };
  assert.strictEqual(fromTimelineEvent(sel, { title: 'T' }).label, 'T');
  assert.strictEqual(fromTimelineEvent(sel, { label: 'L' }).label, 'L');
  assert.strictEqual(fromTimelineEvent(sel, { trackTitle: 'TT' }).label, 'TT');
  assert.strictEqual(fromTimelineEvent(sel, {}).label, 'Post', 'no title fields at all → the lane headline');
  assert.strictEqual(fromTimelineEvent(sel, null).label, 'Post', 'no raw event resolved at all (out-of-window) → still an honest headline, never a crash');
});

test('fromTimelineEvent: entityRef mirrors the exact `timeline:<laneId>:<eventRef>` shape the view/handler both build', async () => {
  const { fromTimelineEvent } = await loadModule();
  const pin = fromTimelineEvent({ laneId: 'releases', eventRef: 'abc123', date: '2026-07-01' }, { title: 'Glass' });
  assert.strictEqual(pin.entityRef, 'timeline:releases:abc123');
});

test('fromTimelineEvent: null/malformed selection returns null', async () => {
  const { fromTimelineEvent } = await loadModule();
  assert.strictEqual(fromTimelineEvent(null, null), null);
  assert.strictEqual(fromTimelineEvent({}, null), null);
});

// ===========================================================================
// (F) fromAudiencePlatformRow (S7-A2, docs/v5-redesign/S7-AUDIENCE-DECISIONS.md)
// ===========================================================================

test('fromAudiencePlatformRow: always base "streaming" (every D5 capability-map platform is a listener platform)', async () => {
  const { fromAudiencePlatformRow } = await loadModule();
  const pin = fromAudiencePlatformRow({ platformKey: 'spotify', platformName: 'Spotify', demographics: 'available', geoCountry: 'available', geoCity: 'not-captured-yet' });
  assert.strictEqual(pin.base, 'streaming');
  assert.strictEqual(pin.kind, 'platform');
  assert.strictEqual(pin.entityRef, 'audience-platform:spotify');
  assert.strictEqual(pin.label, 'Spotify');
});

test('fromAudiencePlatformRow: no time series in the snapshot — always the honest stat-card path (a matrix row has no captured series)', async () => {
  const { fromAudiencePlatformRow } = await loadModule();
  const pin = fromAudiencePlatformRow({ platformKey: 'spotify', platformName: 'Spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' });
  assert.strictEqual(pin.snapshot.total, null);
  assert.ok(!('points' in pin.snapshot));
  assert.ok(!('xFracs' in pin.snapshot));
});

test('fromAudiencePlatformRow: headline names the available dimensions', async () => {
  const { fromAudiencePlatformRow } = await loadModule();
  const pin = fromAudiencePlatformRow({ platformKey: 'apple', platformName: 'Apple Music', demographics: 'available', geoCountry: 'available', geoCity: 'not-captured-yet' });
  assert.strictEqual(pin.snapshot.headline, 'Demographics + Geo · country available');
});

test('fromAudiencePlatformRow: zero available dimensions renders an honest headline, never fabricated', async () => {
  const { fromAudiencePlatformRow } = await loadModule();
  const pin = fromAudiencePlatformRow({ platformKey: 'apple', platformName: 'Apple Music', demographics: 'not-captured-yet', geoCountry: 'not-captured-yet', geoCity: 'not-captured-yet' });
  assert.strictEqual(pin.snapshot.headline, 'No dimensions captured yet');
});

test('fromAudiencePlatformRow: falls back to platformKey when platformName is absent, never throws', async () => {
  const { fromAudiencePlatformRow } = await loadModule();
  const pin = fromAudiencePlatformRow({ platformKey: 'amazon', demographics: 'not-provided-by-platform', geoCountry: 'available', geoCity: 'partial' });
  assert.strictEqual(pin.label, 'amazon');
});

test('fromAudiencePlatformRow: null/malformed input returns null (no platformKey → not a pinnable entity)', async () => {
  const { fromAudiencePlatformRow } = await loadModule();
  assert.strictEqual(fromAudiencePlatformRow(null), null);
  assert.strictEqual(fromAudiencePlatformRow({}), null);
  assert.strictEqual(fromAudiencePlatformRow(undefined), null);
});
