'use strict';

// 1.9 Plan A · Task 1 (R2, D14) — services that only publish rounded counts
// (YouTube Music "13K" → "14K") are left out of the combined weekly gain,
// with the no-gain reason 'rounded-counts'. A stale reading keeps its stale
// reason. Every label map that words 'prior-too-old' also words the new
// reason, and the Explore growth family uses the shared registry rule instead
// of its own private regex.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ws = require('../electron/v2/read-models/presentation/weekly-streams');

const { combineWeekly } = ws;

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const entry = (platform, over) => Object.assign({
  platform,
  gain: 0,
  priorLifetime: 10000,
  perWeek: 0,
  spanMinDays: 7,
  spanMaxDays: 7,
  fromDate: '2026-09-28',
  toDate: '2026-10-05',
  dataThrough: '2026-10-05',
}, over);
const spotify = (over) => entry('spotify', over);
const ytMusic = (over) => entry('youtubemusic', over);

const LABEL_FILES = [
  'electron/v2/read-models/weekly-brief-read-model.js',
  'electron/v2/report/deck.js',
  'electron/v2/report/sections/streaming.js',
  'renderer/social/screens/explore/combined-gain-words.js',
  'renderer/social/screens/music/catalog/report-model.js',
  'renderer/social/screens/music/release/page-model.js',
  'renderer/social/screens/today/widgets/top-movers.js',
];

test('a rounded service with a numeric gain is left out of the weekly total', () => {
  const r = combineWeekly([spotify({ gain: 100 }), ytMusic({ gain: 1000 })], 50000, 7);
  assert.equal(r.gain, 100);
  assert.deepEqual(r.excludedPlatforms.map(e => [e.platform, e.reason]), [['youtubemusic', 'rounded-counts']]);
});

test('a stale rounded service keeps the stale reason', () => {
  const r = combineWeekly([ytMusic({ gain: 1000, stale: true })], 50000, 7);
  assert.equal(r.excludedPlatforms[0].reason, 'not-read-recently');
});

test('history bucket 0 leaves the rounded service out, so it equals the headline', () => {
  const pts = [];
  for (const [k, base, step] of [['spotify', 1000, 70], ['youtubemusic', 5000, 1000]]) {
    ['2026-09-21', '2026-09-28', '2026-10-05'].forEach((d, i) => pts.push({
      platform_key: k, captured_at: d, streams: base + step * i, source: 'passive', payload_json: '{}',
    }));
  }
  pts.sort((a, b) => (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0));
  const lanes = ws.lanesFromPoints(ws.normalizeCumulativeStreams(pts), 'r');
  const head = ws.weeklyStreamsChange(lanes).combined;
  const b0 = ws.weeklyGainHistory(lanes).get(0).combined;
  assert.equal(head.gain, 70);
  assert.equal(b0.gain, head.gain);
  assert.deepEqual(b0.excludedPlatforms.map((x) => [x.platform, x.reason]), [['youtubemusic', 'rounded-counts']]);
});

test('every label map that names prior-too-old also names rounded-counts', () => {
  for (const file of LABEL_FILES) {
    const src = read(file);
    if (src.includes("'prior-too-old'")) assert.ok(src.includes("'rounded-counts'"), file);
  }
});

test('growth.js has no private copy of the rounded-service rule', () => {
  assert.doesNotMatch(read('renderer/social/screens/explore/families/growth.js'), /\/\^youtubemusic\//, 'growth.js still holds a /^youtubemusic/ regex');
});

// Plan A fix wave A7 (rule c): the compact combined lifetime on the Explore
// growth row ("46K lifetime") carries ≈ when it holds a rounded service's
// lifetime, the same test deck.js uses for its lifetime total.
test('growth.js: the compact combined lifetime carries ≈ exactly when it holds a rounded service', async () => {
  const { growthVM, renderGrowthBody } = await import('file://' + path.join(ROOT, 'renderer/social/screens/explore/families/growth.js'));
  const rel = (id, platforms, lifetime) => ({
    id, title: 'Song ' + id, type: 'single', date: '2026-01-01', lifetime, gained: 800, anchorDate: '2025-12-01', spark: [1, 2, 3], isGroup: false,
    services: [{ platform: 'spotify', gain: 800, included: true, lifetime: 12000 }],
    combined: { gain: 800, pct: null, priorLifetime: 11200, lifePlatforms: platforms, lifeN: platforms.length, lifeOf: platforms.length, lifetime },
  });
  const raw = { unread: false, byWindow: { 90: [rel('a', ['spotify', 'youtubemusic'], 58000), rel('b', ['spotify'], 12000)] } };
  const params = { growth: { win: '90', rank: 'gained' } };
  assert.equal(growthVM(raw, params).rows.length, 2);
  const html = renderGrowthBody({ families: { growth: raw } }, { exploreParams: params, mediaCache: {} });
  assert.match(html, /≈ 58K lifetime/, 'a lifetime holding YouTube Music’s rounded figure carries ≈');
  assert.doesNotMatch(html, /(?<!≈ )58K lifetime/, 'never bare');
  assert.match(html, /(?<!≈ )12K lifetime/, 'a lifetime with no rounded part has no ≈');
  assert.doesNotMatch(html, /≈ 12K lifetime/);
});
