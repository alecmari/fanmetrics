'use strict';

// UNIT R2 (backend half) — the report composer's depth wave, batch 2: four new
// catalog sections and their serializers — content.trajectories,
// content.share-led, streaming.release-source-mix, comparisons.recipe.
//
// SCOPE, matching tests/report-r1-backend-sections.test.js's own split: this
// pins the BACKEND half (electron/v2/report/catalog.js + sections/content.js
// + sections/streaming.js + sections/compare.js) against a real seeded
// SQLite database, through composeReport. tests/report-r2-sections.test.js
// covers the matching renderer half (blocks.js's four new `kind` renderers).
//
// Fixtures cover, per section: a realistic ok case, a null-field/edge case,
// and an empty case, mirroring report-r1-backend-sections.test.js's own
// convention.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'report-r2-backend-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { composeReport } = require('../electron/v2/report/compose');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');
const { upsertRelease, upsertReleaseMetricPoint, upsertReleaseSource } = require('../electron/v2/write-models/releases');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter += 1;
  bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seedAccount(id = 'r2-artist') {
  upsertAccount({ id, name: 'R2 Test Artist' });
  return id;
}

function pick(sectionId, params) { return { sectionId, params: params || {} }; }

function sectionOf(doc, id) {
  return doc.sections.find((s) => s.sectionId === id);
}

function reasonFor(doc, id) {
  if (doc.ok) {
    const s = sectionOf(doc, id);
    return { status: s.status, why: s.reason && s.reason.why };
  }
  const s = doc.refusal.sections.find((x) => x.sectionId === id);
  return { status: s.status, why: s.why };
}

function blockOf(section, kind) {
  return (section.blocks || []).find((b) => b.kind === kind);
}

const WINDOW = { days: 0, end: '2026-08-24' };

function seedPostWithPoints(accountId, { extId, platformKey, basePlatform, caption, publishedAt, points }) {
  const res = upsertPost({
    accountId, platformKey, basePlatform,
    post: { id: extId, caption, date: publishedAt, type: 'video' },
    indexedAt: publishedAt,
  });
  for (const pt of points) {
    upsertMetricPoint({
      postId: res.id, accountId, capturedAt: pt.capturedAt,
      likes: pt.likes ?? null, comments: pt.comments ?? null, views: pt.views ?? null,
      shares: pt.shares ?? null, saves: pt.saves ?? null,
    });
  }
  return res.id;
}

// ── content.trajectories ─────────────────────────────────────────────────────

test('trajectories: a 3-post cohort prints a chartable post and a table of every post', () => {
  freshDb();
  const accountId = seedAccount();
  // Week of 2026-07-06 (Monday): 3 posts, so the cohort clears MIN_COHORT_POSTS.
  seedPostWithPoints(accountId, {
    extId: 'ig-1', platformKey: 'instagram', basePlatform: 'instagram', caption: 'Post One',
    publishedAt: '2026-07-07T00:00:00.000Z',
    points: [
      { capturedAt: '2026-07-07T00:00:00.000Z', views: 100, likes: 10, comments: 2 },
      { capturedAt: '2026-07-12T00:00:00.000Z', views: 800, likes: 90, comments: 20 },
    ],
  });
  seedPostWithPoints(accountId, {
    extId: 'ig-2', platformKey: 'instagram', basePlatform: 'instagram', caption: 'Post Two',
    publishedAt: '2026-07-08T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-08T00:00:00.000Z', views: 50, likes: 5, comments: 1 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'ig-3', platformKey: 'instagram', basePlatform: 'instagram', caption: 'Post Three',
    publishedAt: '2026-07-09T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-09T00:00:00.000Z', views: 60, likes: 6, comments: 1 }],
  });

  const doc = composeReport({ accountId, sections: [pick('content.trajectories')], window: WINDOW });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  const s = sectionOf(doc, 'content.trajectories');
  assert.strictEqual(s.status, 'ok');
  assert.match(s.honesty.scope, /r2-artist|artist/i);

  const trajBlock = blockOf(s, 'post-trajectories');
  assert.ok(trajBlock, 'a post-trajectories block is emitted');
  assert.strictEqual(trajBlock.data.posts.length, 3);
  const one = trajBlock.data.posts.find((p) => p.caption === 'Post One');
  assert.strictEqual(one.thin, false);
  assert.strictEqual(one.series.length, 2);
  assert.strictEqual(one.series[0].x, 0);
  assert.strictEqual(one.series[1].x, 5);
  assert.strictEqual(one.latestValue, 800);
  const two = trajBlock.data.posts.find((p) => p.caption === 'Post Two');
  assert.strictEqual(two.thin, true, 'a single-capture post is flagged thin, not fabricated a curve');

  assert.strictEqual(s.entities.postIds.length, 3);
});

test('trajectories: engagementRate metric param selects the engagement series, not views', () => {
  freshDb();
  const accountId = seedAccount();
  for (let i = 0; i < 3; i += 1) {
    seedPostWithPoints(accountId, {
      extId: `p-${i}`, platformKey: 'tiktok', basePlatform: 'tiktok', caption: `Post ${i}`,
      publishedAt: `2026-07-0${7 + i}T00:00:00.000Z`,
      points: [
        { capturedAt: `2026-07-0${7 + i}T00:00:00.000Z`, views: 1000, likes: 50, comments: 50 },
        { capturedAt: `2026-07-1${2 + i}T00:00:00.000Z`, views: 2000, likes: 200, comments: 200 },
      ],
    });
  }
  const doc = composeReport({
    accountId, sections: [pick('content.trajectories', { metric: 'engagementRate' })], window: WINDOW,
  });
  const s = sectionOf(doc, 'content.trajectories');
  assert.strictEqual(s.status, 'ok');
  const trajBlock = blockOf(s, 'post-trajectories');
  assert.strictEqual(trajBlock.data.metric, 'engagementRate');
  const p0 = trajBlock.data.posts[0];
  // engagementRate = (likes+comments)/views*100 = (50+50)/1000*100 = 10, then (200+200)/2000*100=20
  assert.strictEqual(p0.series[0].v, 10);
  assert.strictEqual(p0.series[1].v, 20);
});

test('trajectories: no posts with a known publish date is an honest empty', () => {
  freshDb();
  const accountId = seedAccount();
  const r = reasonFor(composeReport({ accountId, sections: [pick('content.trajectories')], window: WINDOW }), 'content.trajectories');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /no posts with a known publish date/i);
});

test('trajectories: every cohort under the floor is a distinct empty reason', () => {
  freshDb();
  const accountId = seedAccount();
  // Only 2 posts in the week — below MIN_COHORT_POSTS(3), so the cohort is
  // suppressed by the read model itself, not by this serializer.
  seedPostWithPoints(accountId, {
    extId: 'a', platformKey: 'instagram', basePlatform: 'instagram', caption: 'A',
    publishedAt: '2026-07-07T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-07T00:00:00.000Z', views: 10 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'b', platformKey: 'instagram', basePlatform: 'instagram', caption: 'B',
    publishedAt: '2026-07-08T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-08T00:00:00.000Z', views: 10 }],
  });
  const r = reasonFor(composeReport({ accountId, sections: [pick('content.trajectories')], window: WINDOW }), 'content.trajectories');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /fewer than 3 posts/i);
});

// Item 2 (Codex cold-audit, HIGH): a post published exactly one day before
// the report window's start must never leak into the cohort, the printed
// post list, or the headline figure — even though it falls in the SAME
// publish-week as the in-window posts (so a wall-clock-relative query would
// have silently merged them into one bloated cohort). The out-of-period post
// carries a wildly larger views figure specifically so a leak is impossible
// to miss in the headline.
test('item 2: a post one day before the window start is excluded from cohorts and the headline', () => {
  freshDb();
  const accountId = seedAccount();
  const REPORT_WINDOW = { days: 3, end: '2026-07-09' }; // resolves to [2026-07-07, 2026-07-09]

  // One day before the window start — same publish-week as the in-window
  // posts (Monday 2026-07-06), so only the explicit date bound (not the week
  // bucket) can keep it out.
  seedPostWithPoints(accountId, {
    extId: 'oop', platformKey: 'instagram', basePlatform: 'instagram', caption: 'Out of period',
    publishedAt: '2026-07-06T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-06T00:00:00.000Z', views: 900000 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'w1', platformKey: 'instagram', basePlatform: 'instagram', caption: 'In window one',
    publishedAt: '2026-07-07T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-07T00:00:00.000Z', views: 100 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'w2', platformKey: 'instagram', basePlatform: 'instagram', caption: 'In window two',
    publishedAt: '2026-07-08T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-08T00:00:00.000Z', views: 150 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'w3', platformKey: 'instagram', basePlatform: 'instagram', caption: 'In window three',
    publishedAt: '2026-07-09T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-09T00:00:00.000Z', views: 120 }],
  });

  const doc = composeReport({ accountId, sections: [pick('content.trajectories')], window: REPORT_WINDOW });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  const s = sectionOf(doc, 'content.trajectories');
  assert.strictEqual(s.status, 'ok');

  const trajBlock = blockOf(s, 'post-trajectories');
  assert.strictEqual(trajBlock.data.posts.length, 3, 'the out-of-period post must not join the cohort');
  assert.ok(!trajBlock.data.posts.some((p) => p.caption === 'Out of period'));

  // The headline figure must be the true in-window max (150), never the
  // out-of-period post's 900000.
  assert.strictEqual(s.headline.figure, 150);
  assert.ok(!s.entities.postIds.some((id) => {
    const p = trajBlock.data.posts.find((x) => x.postId === id);
    return p && p.caption === 'Out of period';
  }));
});

// ── content.share-led ─────────────────────────────────────────────────────────

test('share-led: ranks posts by shares-per-view, excluding a platform that never measures shares', () => {
  freshDb();
  const accountId = seedAccount();
  // Week of 2026-07-06: 3 posts, so the cohort clears MIN_COHORT_POSTS(3) —
  // loadCohortTrajectories suppresses any smaller bucket, and share-led reads
  // the SAME cohorts, so this floor applies here too.
  // Facebook measures shares (MEASURED_ON precedent) — real ratio.
  seedPostWithPoints(accountId, {
    extId: 'fb-1', platformKey: 'facebook', basePlatform: 'facebook', caption: 'Shared a lot',
    publishedAt: '2026-07-07T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-07T00:00:00.000Z', views: 1000, shares: 50, likes: 10, comments: 2 }],
  });
  // A platform that never records shares — null every point — must contribute
  // no ratio, never a fabricated shares:0.
  seedPostWithPoints(accountId, {
    extId: 'yt-1', platformKey: 'youtube', basePlatform: 'youtube', caption: 'No shares here',
    publishedAt: '2026-07-08T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-08T00:00:00.000Z', views: 1000, shares: null, likes: 5 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'fb-2', platformKey: 'facebook', basePlatform: 'facebook', caption: 'Padding post',
    publishedAt: '2026-07-09T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-09T00:00:00.000Z', views: 200, shares: null, likes: 1 }],
  });

  const doc = composeReport({ accountId, sections: [pick('content.share-led')], window: WINDOW });
  const s = sectionOf(doc, 'content.share-led');
  assert.strictEqual(s.status, 'ok');
  const led = blockOf(s, 'share-led-content');
  assert.strictEqual(led.data.basis, 'shares');
  assert.strictEqual(led.data.posts.length, 1, 'the never-measuring platform contributes no post');
  assert.strictEqual(led.data.posts[0].caption, 'Shared a lot');
  assert.strictEqual(led.data.posts[0].ratio, 5); // 50/1000*100
});

test('share-led: saves basis param ranks on saves instead of shares', () => {
  freshDb();
  const accountId = seedAccount();
  seedPostWithPoints(accountId, {
    extId: 'tt-1', platformKey: 'tiktok', basePlatform: 'tiktok', caption: 'Saved often',
    publishedAt: '2026-07-07T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-07T00:00:00.000Z', views: 2000, saves: 20, shares: 4 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'tt-2', platformKey: 'tiktok', basePlatform: 'tiktok', caption: 'Padding A',
    publishedAt: '2026-07-08T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-08T00:00:00.000Z', views: 300, saves: null }],
  });
  seedPostWithPoints(accountId, {
    extId: 'tt-3', platformKey: 'tiktok', basePlatform: 'tiktok', caption: 'Padding B',
    publishedAt: '2026-07-09T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-09T00:00:00.000Z', views: 300, saves: null }],
  });
  const doc = composeReport({ accountId, sections: [pick('content.share-led', { basis: 'saves' })], window: WINDOW });
  const s = sectionOf(doc, 'content.share-led');
  assert.strictEqual(s.status, 'ok');
  const led = blockOf(s, 'share-led-content');
  assert.strictEqual(led.data.basis, 'saves');
  assert.strictEqual(led.data.posts[0].basisValue, 20);
  assert.strictEqual(led.data.posts[0].ratio, 1); // 20/2000*100
});

test('share-led: no platform measures the basis is an honest empty, not a zero ranking', () => {
  freshDb();
  const accountId = seedAccount();
  seedPostWithPoints(accountId, {
    extId: 'yt-1', platformKey: 'youtube', basePlatform: 'youtube', caption: 'No shares',
    publishedAt: '2026-07-07T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-07T00:00:00.000Z', views: 500, shares: null }],
  });
  const r = reasonFor(composeReport({ accountId, sections: [pick('content.share-led')], window: WINDOW }), 'content.share-led');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /no connection.*measures shares/i);
});

// Item 2 (Codex cold-audit, HIGH): mirrors the trajectories pin above — a
// post one day before the window start must not leak into the share-led
// ranking or displace the true leader, even though it shares the in-window
// posts' publish-week.
test('item 2: a post one day before the window start is excluded from the share-led ranking', () => {
  freshDb();
  const accountId = seedAccount();
  const REPORT_WINDOW = { days: 3, end: '2026-07-09' }; // resolves to [2026-07-07, 2026-07-09]

  // Out-of-period post: a much higher shares-per-view ratio (900/1000*100 =
  // 90) than any in-window post, so a leak is unmistakable in the ranking.
  seedPostWithPoints(accountId, {
    extId: 'oop-sl', platformKey: 'facebook', basePlatform: 'facebook', caption: 'Out of period',
    publishedAt: '2026-07-06T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-06T00:00:00.000Z', views: 1000, shares: 900, likes: 1 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'sl-1', platformKey: 'facebook', basePlatform: 'facebook', caption: 'In window one',
    publishedAt: '2026-07-07T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-07T00:00:00.000Z', views: 1000, shares: 10, likes: 1 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'sl-2', platformKey: 'facebook', basePlatform: 'facebook', caption: 'In window two — true leader',
    publishedAt: '2026-07-08T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-08T00:00:00.000Z', views: 1000, shares: 20, likes: 1 }],
  });
  seedPostWithPoints(accountId, {
    extId: 'sl-3', platformKey: 'facebook', basePlatform: 'facebook', caption: 'In window three',
    publishedAt: '2026-07-09T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-09T00:00:00.000Z', views: 1000, shares: 5, likes: 1 }],
  });

  const doc = composeReport({ accountId, sections: [pick('content.share-led')], window: REPORT_WINDOW });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  const s = sectionOf(doc, 'content.share-led');
  assert.strictEqual(s.status, 'ok');
  const led = blockOf(s, 'share-led-content');
  assert.strictEqual(led.data.posts.length, 3, 'the out-of-period post must not join the ranking');
  assert.ok(!led.data.posts.some((p) => p.caption === 'Out of period'));
  assert.strictEqual(led.data.posts[0].caption, 'In window two — true leader');
  assert.strictEqual(led.data.posts[0].ratio, 2); // 20/1000*100 — never the OOP post's 90
});

// ── streaming.release-source-mix ─────────────────────────────────────────────

function seedRelease(accountId, id, title) {
  upsertRelease({ id, accountId, title, releaseType: 'single', releaseDate: '2026-05-01' });
  return id;
}

test('release-source-mix: two dated windows print one line per category, oldest first', () => {
  freshDb();
  const accountId = seedAccount();
  seedRelease(accountId, 'rel-1', 'My Single');
  upsertReleaseSource({
    accountId, releaseId: 'rel-1', platformKey: 'pandora', capturedAt: '2026-06-01T00:00:00.000Z',
    period: 'lifetime', kind: 'category', ref: 'cat:ALGORITHMIC', name: 'Algorithmic', category: 'ALGORITHMIC', pct: 30, streams: 100,
  });
  upsertReleaseSource({
    accountId, releaseId: 'rel-1', platformKey: 'pandora', capturedAt: '2026-07-01T00:00:00.000Z',
    period: 'lifetime', kind: 'category', ref: 'cat:ALGORITHMIC', name: 'Algorithmic', category: 'ALGORITHMIC', pct: 42, streams: 200,
  });
  upsertReleaseSource({
    accountId, releaseId: 'rel-1', platformKey: 'pandora', capturedAt: '2026-07-01T00:00:00.000Z',
    period: 'lifetime', kind: 'source', ref: 'src:x|User Playlist', name: 'Discover Weekly', category: 'ALGORITHMIC', sourceType: 'User Playlist', streams: 80,
  });

  const doc = composeReport({
    accountId, sections: [pick('streaming.release-source-mix', { releaseIds: ['rel-1'] })], window: WINDOW,
  });
  assert.ok(doc.ok);
  const s = sectionOf(doc, 'streaming.release-source-mix');
  assert.strictEqual(s.status, 'ok');
  assert.match(s.honesty.scope, /artist total/);

  const mix = blockOf(s, 'release-source-mix');
  assert.ok(mix, 'a release-source-mix block is emitted');
  assert.strictEqual(mix.data.windows.length, 2);
  // Oldest first.
  assert.ok(mix.data.windows[0].capturedAt < mix.data.windows[1].capturedAt);
  const latestCat = mix.data.windows[1].categories.find((c) => c.category === 'ALGORITHMIC');
  assert.strictEqual(latestCat.pct, 42);
  assert.strictEqual(mix.data.topSources[0].name, 'Discover Weekly');
  assert.deepStrictEqual(s.entities.releaseIds, ['rel-1']);
});

test('release-source-mix: no release chosen is the honest empty', () => {
  freshDb();
  const accountId = seedAccount();
  const r = reasonFor(composeReport({ accountId, sections: [pick('streaming.release-source-mix')], window: WINDOW }), 'streaming.release-source-mix');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /no release was chosen/i);
});

test('release-source-mix: a chosen release with no captured breakdown is left out, not invented', () => {
  freshDb();
  const accountId = seedAccount();
  seedRelease(accountId, 'rel-2', 'No Pandora Data');
  const r = reasonFor(composeReport({
    accountId, sections: [pick('streaming.release-source-mix', { releaseIds: ['rel-2'] })], window: WINDOW,
  }), 'streaming.release-source-mix');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /captured source breakdown/i);
});

// ── comparisons.recipe ────────────────────────────────────────────────────────

test('recipe: no subjects picked is the honest empty, pointing at the composer', () => {
  freshDb();
  const accountId = seedAccount();
  const r = reasonFor(composeReport({ accountId, sections: [pick('comparisons.recipe')], window: WINDOW }), 'comparisons.recipe');
  assert.strictEqual(r.status, 'empty');
  assert.match(r.why, /pick at least two/i);
});

test('recipe: NEVER FROM DEFAULTS — an explicit mode with no subjects still refuses to guess', () => {
  freshDb();
  const accountId = seedAccount();
  const r = reasonFor(composeReport({
    accountId, sections: [pick('comparisons.recipe', { compare: { mode: 'posts', subjects: [] } })], window: WINDOW,
  }), 'comparisons.recipe');
  assert.strictEqual(r.status, 'empty');
});

test('recipe: posts mode compares two named posts, day-aligned', () => {
  freshDb();
  const accountId = seedAccount();
  const idA = seedPostWithPoints(accountId, {
    extId: 'cmp-a', platformKey: 'instagram', basePlatform: 'instagram', caption: 'Post A',
    publishedAt: '2026-07-01T00:00:00.000Z',
    points: [
      { capturedAt: '2026-07-01T00:00:00.000Z', views: 100 },
      { capturedAt: '2026-07-06T00:00:00.000Z', views: 900 },
    ],
  });
  const idB = seedPostWithPoints(accountId, {
    extId: 'cmp-b', platformKey: 'tiktok', basePlatform: 'tiktok', caption: 'Post B',
    publishedAt: '2026-07-02T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-02T00:00:00.000Z', views: 40 }],
  });
  // A third post in the same publish week so the cohort clears
  // MIN_COHORT_POSTS(3) — loadCohortTrajectories suppresses smaller buckets,
  // and this section reads that same cohort map, unmatched or not.
  seedPostWithPoints(accountId, {
    extId: 'cmp-c', platformKey: 'facebook', basePlatform: 'facebook', caption: 'Post C',
    publishedAt: '2026-07-03T00:00:00.000Z',
    points: [{ capturedAt: '2026-07-03T00:00:00.000Z', views: 20 }],
  });

  const doc = composeReport({
    accountId,
    sections: [pick('comparisons.recipe', { compare: { mode: 'posts', subjects: [String(idA), String(idB)], metric: 'views' } })],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const s = sectionOf(doc, 'comparisons.recipe');
  assert.strictEqual(s.status, 'ok');
  const cmp = blockOf(s, 'composed-comparison');
  assert.strictEqual(cmp.data.mode, 'posts');
  const panelA = cmp.data.panels.find((p) => p.title === 'Post A');
  assert.strictEqual(panelA.status, 'series');
  assert.strictEqual(panelA.points.length, 2);
  const panelB = cmp.data.panels.find((p) => p.title === 'Post B');
  assert.strictEqual(panelB.status, 'refused', 'a single-capture post has a point but no trajectory');
  assert.match(panelB.reason, /fewer than two/i);
  assert.strictEqual(s.entities.postIds.length, 1);
});

test('recipe: a subject id that matches no post is refused by name, not silently dropped', () => {
  freshDb();
  const accountId = seedAccount();
  const doc = composeReport({
    accountId,
    sections: [pick('comparisons.recipe', { compare: { mode: 'posts', subjects: ['999999', '888888'] } })],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const s = sectionOf(doc, 'comparisons.recipe');
  assert.strictEqual(s.status, 'ok');
  const cmp = blockOf(s, 'composed-comparison');
  assert.ok(cmp.data.panels.every((p) => p.status === 'refused'));
});

test('recipe: releases mode aligns at day 0 and never sums platforms', () => {
  freshDb();
  const accountId = seedAccount();
  upsertRelease({ id: 'rel-a', accountId, title: 'Release A', releaseType: 'single', releaseDate: '2026-06-01' });
  upsertReleaseMetricPoint({ releaseId: 'rel-a', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00.000Z', streams: 1000 });
  upsertReleaseMetricPoint({ releaseId: 'rel-a', platformKey: 'spotify', capturedAt: '2026-06-15T00:00:00.000Z', streams: 5000 });
  upsertRelease({ id: 'rel-b', accountId, title: 'Release B', releaseType: 'single', releaseDate: '2026-06-01' });
  upsertReleaseMetricPoint({ releaseId: 'rel-b', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00.000Z', streams: 200 });
  upsertReleaseMetricPoint({ releaseId: 'rel-b', platformKey: 'spotify', capturedAt: '2026-06-15T00:00:00.000Z', streams: 800 });

  const doc = composeReport({
    accountId,
    sections: [pick('comparisons.recipe', { compare: { mode: 'releases', subjects: ['rel-a', 'rel-b'], align: '30' } })],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const s = sectionOf(doc, 'comparisons.recipe');
  assert.strictEqual(s.status, 'ok');
  assert.match(s.honesty.scope, /artist total/);
  const cmp = blockOf(s, 'composed-comparison');
  const panelA = cmp.data.panels.find((p) => p.title === 'Release A');
  assert.strictEqual(panelA.status, 'series');
  assert.strictEqual(panelA.lanes.length, 1);
  assert.strictEqual(panelA.lanes[0].platformKey, 'spotify');
  assert.deepStrictEqual(panelA.lanes[0].points.map((p) => p.x), [0, 14]);
  assert.strictEqual(s.entities.releaseIds.length, 2);
});

test('recipe: releases mode, indexed norm — no day-0..7 capture refuses rather than fabricating a base', () => {
  freshDb();
  const accountId = seedAccount();
  upsertRelease({ id: 'rel-late', accountId, title: 'Late Capture', releaseType: 'single', releaseDate: '2026-06-01' });
  // Both captures land AFTER day 7 — no real day-0 band reading to index against.
  upsertReleaseMetricPoint({ releaseId: 'rel-late', platformKey: 'spotify', capturedAt: '2026-06-20T00:00:00.000Z', streams: 400 });
  upsertReleaseMetricPoint({ releaseId: 'rel-late', platformKey: 'spotify', capturedAt: '2026-06-25T00:00:00.000Z', streams: 900 });
  upsertRelease({ id: 'rel-b2', accountId, title: 'Release B2', releaseType: 'single', releaseDate: '2026-06-01' });
  upsertReleaseMetricPoint({ releaseId: 'rel-b2', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00.000Z', streams: 10 });
  upsertReleaseMetricPoint({ releaseId: 'rel-b2', platformKey: 'spotify', capturedAt: '2026-06-10T00:00:00.000Z', streams: 100 });

  const doc = composeReport({
    accountId,
    sections: [pick('comparisons.recipe', { compare: { mode: 'releases', subjects: ['rel-late', 'rel-b2'], align: '30', norm: 'indexed' } })],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const s = sectionOf(doc, 'comparisons.recipe');
  const cmp = blockOf(s, 'composed-comparison');
  const late = cmp.data.panels.find((p) => p.title === 'Late Capture');
  assert.strictEqual(late.status, 'refused');
  assert.match(late.reason, /no real day-0/i);
});

test('recipe: a release id not in this artist’s catalog is refused by name', () => {
  freshDb();
  const accountId = seedAccount();
  upsertRelease({ id: 'rel-only', accountId, title: 'Only Release', releaseType: 'single', releaseDate: '2026-06-01' });
  upsertReleaseMetricPoint({ releaseId: 'rel-only', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00.000Z', streams: 10 });
  upsertReleaseMetricPoint({ releaseId: 'rel-only', platformKey: 'spotify', capturedAt: '2026-06-10T00:00:00.000Z', streams: 20 });

  const doc = composeReport({
    accountId,
    sections: [pick('comparisons.recipe', { compare: { mode: 'releases', subjects: ['rel-only', 'nope'] } })],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const s = sectionOf(doc, 'comparisons.recipe');
  const cmp = blockOf(s, 'composed-comparison');
  const missing = cmp.data.panels.find((p) => p.id === 'nope');
  assert.strictEqual(missing.status, 'refused');
  assert.match(missing.reason, /not in this artist/i);
});
