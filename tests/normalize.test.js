'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const normalizeResult = require('../src/utils/normalize');
const { parseMetric } = require('../src/utils/normalize');

test('parseMetric rejects null/undefined/empty -> null', () => {
  assert.equal(parseMetric(null), null);
  assert.equal(parseMetric(undefined), null);
  assert.equal(parseMetric(''), null);
});

test('parseMetric rejects Infinity / -Infinity', () => {
  assert.equal(parseMetric(Infinity), null);
  assert.equal(parseMetric(-Infinity), null);
});

test('parseMetric rejects NaN', () => {
  assert.equal(parseMetric(NaN), null);
});

test('parseMetric rejects negative numbers', () => {
  assert.equal(parseMetric(-1), null);
  assert.equal(parseMetric(-100), null);
  assert.equal(parseMetric('-5K'), null);
});

test('parseMetric accepts plain integer strings', () => {
  assert.equal(parseMetric('1234'), 1234);
  assert.equal(parseMetric('0'), 0);
});

test('parseMetric accepts comma-separated thousands', () => {
  assert.equal(parseMetric('1,234,567'), 1234567);
});

test('parseMetric accepts "1.2K"', () => {
  assert.equal(parseMetric('1.2K'), 1200);
});

test('parseMetric accepts "3M"', () => {
  assert.equal(parseMetric('3M'), 3_000_000);
});

test('parseMetric accepts "2B"', () => {
  assert.equal(parseMetric('2B'), 2_000_000_000);
});

test('parseMetric accepts numeric input directly', () => {
  assert.equal(parseMetric(42), 42);
  assert.equal(parseMetric(3.7), 4); // rounds
});

test('parseMetric returns null for unparseable strings', () => {
  assert.equal(parseMetric('hello'), null);
  assert.equal(parseMetric('xyz'), null);
});

test('normalizeResult preserves enterprise scrape warnings and metadata', () => {
  const result = normalizeResult('instagram', {
    platform: 'Instagram',
    followers: '1.2K',
    recent_posts: [],
    warnings: [
      {
        code: 'INSTAGRAM_POST_ENRICHMENT_FAILED',
        message: 'GraphQL response missing',
        step: 'enrich_posts',
        logged_at: '2026-04-15T12:00:00.000Z',
      },
    ],
    scrape_meta: {
      scraper_family: 'custom_browser',
      platform: 'instagram',
      target: 'artistname',
      started_at: '2026-04-15T11:59:00.000Z',
      completed_at: '2026-04-15T12:00:30.000Z',
      warning_count: 1,
      steps: [
        { name: 'launch_context', status: 'success', duration_ms: 1234 },
        { name: 'enrich_posts', status: 'warning', duration_ms: 456, error: 'GraphQL response missing' },
      ],
    },
  });

  assert.equal(result.followers, 1200);
  assert.deepEqual(result.warnings, [
    {
      code: 'INSTAGRAM_POST_ENRICHMENT_FAILED',
      message: 'GraphQL response missing',
      step: 'enrich_posts',
      logged_at: '2026-04-15T12:00:00.000Z',
    },
  ]);
  assert.deepEqual(result.scrape_meta, {
    scraper_family: 'custom_browser',
    platform: 'instagram',
    target: 'artistname',
    started_at: '2026-04-15T11:59:00.000Z',
    completed_at: '2026-04-15T12:00:30.000Z',
    warning_count: 1,
    steps: [
      { name: 'launch_context', status: 'success', duration_ms: 1234 },
      { name: 'enrich_posts', status: 'warning', duration_ms: 456, error: 'GraphQL response missing' },
    ],
  });
});

// --- Phase 2.5: null/undefined/id-less post filtering ---

test('normalizeResult drops null entries from recent_posts', () => {
  const result = normalizeResult('instagram', {
    followers: 1000,
    recent_posts: [null, null, null],
  });
  assert.deepEqual(result.recent_posts, []);
});

test('normalizeResult drops undefined entries from recent_posts', () => {
  const result = normalizeResult('instagram', {
    followers: 1000,
    recent_posts: [undefined, undefined],
  });
  assert.deepEqual(result.recent_posts, []);
});

test('normalizeResult drops entries with no id', () => {
  const result = normalizeResult('instagram', {
    followers: 1000,
    recent_posts: [{}, { id: '' }, { id: '   ' }],
  });
  assert.deepEqual(result.recent_posts, []);
});

test('normalizeResult preserves valid posts around malformed ones', () => {
  const result = normalizeResult('instagram', {
    followers: 1000,
    recent_posts: [
      null,
      { id: 'good-1', likes: 10 },
      undefined,
      { id: 'good-2', likes: 20 },
      { not_id: 'bad' },
    ],
  });
  assert.equal(result.recent_posts.length, 2);
  assert.equal(result.recent_posts[0].id, 'good-1');
  assert.equal(result.recent_posts[1].id, 'good-2');
});

// --- E18: parseMetric strict regex ---

test('parseMetric rejects scientific notation "1e9K"', () => {
  assert.equal(parseMetric('1e9K'), null);
});

test('parseMetric rejects scientific notation "1e9"', () => {
  assert.equal(parseMetric('1e9'), null);
});

test('parseMetric accepts "12.3K" -> 12300', () => {
  assert.equal(parseMetric('12.3K'), 12300);
});

test('parseMetric accepts "1,234" -> 1234', () => {
  assert.equal(parseMetric('1,234'), 1234);
});

test('parseMetric accepts "1.2T" -> 1.2e12', () => {
  assert.equal(parseMetric('1.2T'), 1_200_000_000_000);
});

// --- E20: engagement rate clamped to [0, 100] ---

test('normalizeResult clamps engagement_rate to 100 when followers are near-zero', () => {
  // 1 follower, 1000 avg likes → engagement would be 100000% without clamp
  const result = normalizeResult('instagram', {
    followers: 1,
    recent_posts: [{ id: 'p1', likes: 1000 }],
  });
  assert.ok(result.engagement_rate <= 100, `engagement_rate should be <= 100, got ${result.engagement_rate}`);
});

test('normalizeResult does not clamp normal engagement_rate', () => {
  const result = normalizeResult('instagram', {
    followers: 10000,
    recent_posts: [{ id: 'p1', likes: 300 }],
  });
  assert.ok(result.engagement_rate >= 0 && result.engagement_rate <= 100);
  assert.equal(result.engagement_rate, 3);
});

test('normalizeResult engagement_rate is 0 when followers is 0', () => {
  const result = normalizeResult('instagram', {
    followers: 0,
    recent_posts: [{ id: 'p1', likes: 500 }],
  });
  assert.equal(result.engagement_rate, 0);
});

// Iteration 9 (deep audit, Section 7.7 canonical formula):
// engagement_rate = (avg likes + avg comments) / followers * 100 for
// social platforms. Manual report convention — not likes-only.
test('normalizeResult engagement_rate includes comments (manual canonical formula)', () => {
  const result = normalizeResult('instagram', {
    followers: 10_000,
    recent_posts: [
      { id: 'p1', likes: 200, comments: 100 },
      { id: 'p2', likes: 400, comments: 100 },
    ],
  });
  // avg likes = 300, avg comments = 100, followers = 10_000
  // (300 + 100) / 10_000 * 100 = 4.0
  assert.equal(result.engagement_rate, 4);
});

test('normalizeResult engagement_rate streaming platforms still use likes/views proxy', () => {
  // Spotify/SoundCloud keep the legacy "engagement = likes/plays" because
  // they don't have a per-post comments channel that matches the social
  // engagement model.
  const result = normalizeResult('spotify', {
    followers: 1000,
    recent_posts: [{ id: 'p1', likes: 50, views: 1000, comments: 999 }],
  });
  // (50 / 1000) * 100 = 5.0 — comments not in formula for streaming.
  assert.equal(result.engagement_rate, 5);
});

// --- B6 addendum: provenance fields (followers_source_detail, engagement_source, reactions) ---
// normalizeResult() is a strict field allowlist. These fields were being
// silently dropped: followers_source_detail (envelope, added by d065b3b for
// TikTok transport provenance), engagement_source and reactions (per-post,
// pre-existing gaps from facebook.js/tiktok.js). Additive, pass-through only
// — present when the scraper provided it, absent otherwise, never fabricated.

test('normalizeResult preserves followers_source_detail when present', () => {
  const result = normalizeResult('tiktok', {
    followers: 1000,
    followers_source: 'exact',
    followers_source_detail: 'tiktok_display_api',
    recent_posts: [],
  });
  assert.equal(result.followers_source_detail, 'tiktok_display_api');
});

test('normalizeResult omits followers_source_detail key when absent', () => {
  const result = normalizeResult('tiktok', {
    followers: 1000,
    recent_posts: [],
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(result, 'followers_source_detail'),
    false,
  );
});

test('normalizeResult preserves per-post engagement_source when present', () => {
  const result = normalizeResult('facebook', {
    followers: 1000,
    recent_posts: [{ id: 'p1', likes: 10, engagement_source: 'graph' }],
  });
  assert.equal(result.recent_posts[0].engagement_source, 'graph');
});

test('normalizeResult preserves engagement_source "api" for tiktok posts', () => {
  const result = normalizeResult('tiktok', {
    followers: 1000,
    recent_posts: [{ id: 'p1', likes: 10, engagement_source: 'api' }],
  });
  assert.equal(result.recent_posts[0].engagement_source, 'api');
});

test('normalizeResult omits engagement_source key on posts where absent', () => {
  const result = normalizeResult('facebook', {
    followers: 1000,
    recent_posts: [{ id: 'p1', likes: 10 }],
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(result.recent_posts[0], 'engagement_source'),
    false,
  );
});

test('normalizeResult preserves per-post reactions object when present and non-empty', () => {
  const reactions = { like: 100, love: 20, haha: 3, wow: 1, sad: 0, angry: 0 };
  const result = normalizeResult('facebook', {
    followers: 1000,
    recent_posts: [{ id: 'p1', likes: 124, reactions }],
  });
  assert.deepEqual(result.recent_posts[0].reactions, reactions);
});

test('normalizeResult omits reactions key on posts where absent', () => {
  const result = normalizeResult('facebook', {
    followers: 1000,
    recent_posts: [{ id: 'p1', likes: 10 }],
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(result.recent_posts[0], 'reactions'),
    false,
  );
});

test('normalizeResult omits reactions key when reactions is an empty object', () => {
  const result = normalizeResult('facebook', {
    followers: 1000,
    recent_posts: [{ id: 'p1', likes: 10, reactions: {} }],
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(result.recent_posts[0], 'reactions'),
    false,
  );
});
