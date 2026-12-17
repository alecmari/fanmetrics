'use strict';

// compare-exclusive.test.js — locks the EXACT exclusive-cohort (A-not-B) feature
// (F24). The Phase-4 adversarial review found the exclusive toggle was a no-op;
// the fix ships per-post {value,inOverlap} from the read-model so the adapter
// re-medians over the non-overlap posts CLIENT-SIDE (_render). These tests prove
// the real numbers change, not just a flag.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { _buildHashtagCohorts } = require('../electron/v2/read-models/compare-read-model');

function loadAdapter() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'compare-adapter.js'));
}

let _id = 8000;
function row(o = {}) {
  return {
    id: o.id != null ? o.id : _id++,
    platform_key: o.platform_key || o.base_platform || 'tiktok',
    base_platform: o.base_platform || 'tiktok',
    post_type: o.post_type ?? null,
    caption: o.caption ?? null,
    title: null, description: null,
    published_at: o.published_at ?? '2026-01-01T00:00:00Z',
    url: null, handle: null, platform_label: null, profile_url: null,
    likes: o.likes ?? 0, comments: o.comments ?? 0, views: o.views ?? 0,
    shares: 0, saves: 0, has_metric_point: o.has_metric_point ?? 1,
  };
}

// 4 #a tiktok posts (views=1000): ids 1,2 also #b (ER 0.10, overlap); ids 3,4 are
// #a only (ER 0.02, 0.04). id 5 is #b-only so the overlap is well-defined.
function fixtureRows() {
  return [
    row({ id: 1, caption: '#a #b', likes: 100, views: 1000 }), // ER 0.10 (overlap)
    row({ id: 2, caption: '#a #b', likes: 100, views: 1000 }), // ER 0.10 (overlap)
    row({ id: 3, caption: '#a', likes: 20, views: 1000 }),     // ER 0.02
    row({ id: 4, caption: '#a', likes: 40, views: 1000 }),     // ER 0.04
    row({ id: 5, caption: '#b', likes: 50, views: 1000 }),     // ER 0.05 (#b only)
  ];
}

test('read-model ships per-post {value,inOverlap} per platform for exclusive re-derivation', () => {
  const ht = _buildHashtagCohorts(fixtureRows(), { metric: 'engagement_rate', hashtagA: '#a', hashtagB: '#b' });
  const tk = ht.cohortA.perPlatform.tiktok;
  assert.ok(Array.isArray(tk.posts), 'perPlatform cell ships a posts array');
  assert.equal(tk.posts.length, 4, 'all 4 #a tiktok posts present');
  const overlapVals = tk.posts.filter((p) => p.inOverlap).map((p) => p.value).sort();
  assert.deepEqual(overlapVals, [0.1, 0.1], 'the 2 #a∩#b posts are flagged inOverlap with their ER values');
  assert.equal(ht.overlapCount, 2, 'overlapCount = 2 shared posts');
});

test('adapter exclusive=true re-medians over NON-overlap posts (A-not-B), flags exclusive, adjusts postCount', async () => {
  const { shapeComparePage } = await loadAdapter();
  const ht = _buildHashtagCohorts(fixtureRows(), { metric: 'engagement_rate', hashtagA: '#a', hashtagB: '#b' });
  const loadData = { ok: true, split: 'hashtag', ...ht, ledger: {}, generatedAt: 'x' };
  const st = (o) => ({
    metric: 'engagement_rate', split: 'hashtag', platforms: [], sort: 'gap',
    hashtagA: '#a', hashtagB: '#b', exclusive: false, combinePlatforms: false,
    overrides: new Map(), ...o,
  });

  const full = shapeComparePage(loadData, st({ exclusive: false }));
  const fullTk = full.cohortA.perPlatform.find((p) => p.key === 'tiktok');
  assert.ok(Math.abs(fullTk.median - 0.07) < 1e-9, 'full #a median = median([0.02,0.04,0.10,0.10]) = 0.07');
  assert.equal(full.cohortA.exclusive, false, 'not exclusive by default');

  const excl = shapeComparePage(loadData, st({ exclusive: true }));
  const exclTk = excl.cohortA.perPlatform.find((p) => p.key === 'tiktok');
  assert.equal(excl.cohortA.exclusive, true, 'cohort flagged exclusive');
  assert.ok(Math.abs(exclTk.median - 0.03) < 1e-9, 'A-not-B median = median([0.02,0.04]) = 0.03 (overlap dropped)');
  assert.equal(exclTk.postCount, 2, 'exclusive per-platform postCount drops the 2 overlap posts');
  assert.equal(excl.cohortA.postCount, 2, 'cohort-level exclusive postCount = non-overlap count');
});
