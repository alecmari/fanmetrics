'use strict';

// UNIT R3 (backend half) — the report composer's depth wave, final batch: the
// four depth fixes — audience repeat-commenters, pitching per-platform
// funnel/aging/by-song, catalog per-platform splits + provenance, and
// content.top-posts params (metric/topN/platform).
//
// SCOPE, matching report-r1/r2-backend-sections.test.js's own split: this
// pins the BACKEND half (electron/v2/report/sections/audience.js,
// pitching.js, content.js, streaming.js) against a real seeded SQLite
// database, through composeReport. tests/report-r3-sections.test.js covers
// the matching renderer half (blocks.js's new `kind` renderers, plus the
// release-detail field-name bug fix).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'report-r3-backend-'));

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
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const { upsertPitchSubmission, upsertPitchSongStats } = require('../electron/v2/write-models/pitches');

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

function seedAccount(id = 'r3-artist') {
  upsertAccount({ id, name: 'R3 Test Artist' });
  return id;
}

function pick(sectionId, params) { return { sectionId, params: params || {} }; }

function sectionOf(doc, id) {
  return doc.sections.find((s) => s.sectionId === id);
}

function blockOf(section, kind) {
  return (section.blocks || []).find((b) => b.kind === kind);
}

const WINDOW = { days: 0, end: '2026-08-24' };

function seedPost(db, accountId, id, platformKey, basePlatform) {
  db.prepare(`
    INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id,
      canonical_key, indexed_at, published_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(id, accountId, platformKey, basePlatform, `ext-${id}`, `key-${id}`,
    '2026-07-10T00:00:00.000Z', '2026-07-10T00:00:00.000Z');
}

function seedComment(db, accountId, postId, platformKey, basePlatform, opts) {
  db.prepare(`
    INSERT INTO comments (account_id, platform_key, base_platform, post_id,
      external_comment_id, external_post_id, author_name, text, posted_at,
      captured_at, likes, replies, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, postId,
    opts.externalId, String(postId), opts.author || 'fan', opts.text || 'nice!',
    opts.postedAt || null, opts.capturedAt, opts.likes ?? null, opts.replies ?? null);
}

// ── audience.conversation-depth: repeat commenters (item 1) ─────────────────

test('conversation-depth: a commenter with 2+ comments prints as a repeat commenter, across services', () => {
  const db = freshDb();
  const accountId = seedAccount();
  seedPost(db, accountId, 1, 'instagram', 'instagram');
  seedPost(db, accountId, 2, 'tiktok', 'tiktok');

  // "Alex" comments on both platforms; "Sam" comments once — below the min.
  seedComment(db, accountId, 1, 'instagram', 'instagram', {
    externalId: 'a1', author: 'Alex', postedAt: '2026-07-06T00:00:00.000Z', capturedAt: '2026-07-06T00:00:00.000Z',
  });
  seedComment(db, accountId, 2, 'tiktok', 'tiktok', {
    externalId: 'a2', author: 'Alex', postedAt: '2026-07-08T00:00:00.000Z', capturedAt: '2026-07-08T00:00:00.000Z',
  });
  seedComment(db, accountId, 1, 'instagram', 'instagram', {
    externalId: 's1', author: 'Sam', postedAt: '2026-07-07T00:00:00.000Z', capturedAt: '2026-07-07T00:00:00.000Z',
  });

  const doc = composeReport({ accountId, sections: [pick('audience.conversation-depth')], window: WINDOW });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  const s = sectionOf(doc, 'audience.conversation-depth');
  assert.strictEqual(s.status, 'ok');

  const repeats = blockOf(s, 'repeat-commenters');
  assert.ok(repeats, 'a repeat-commenters block is emitted');
  assert.strictEqual(repeats.data.repeatCommenters.length, 1);
  const alex = repeats.data.repeatCommenters[0];
  assert.strictEqual(alex.author, 'Alex');
  assert.strictEqual(alex.count, 2);
  assert.deepStrictEqual(alex.platforms.slice().sort(), ['instagram', 'tiktok']);
  assert.ok(s.entities.platformKeys.includes('tiktok'), 'a repeat commenter’s platforms feed the bridge entities');
});

test('conversation-depth: no commenter with 2+ comments emits no repeat-commenters block', () => {
  const db = freshDb();
  const accountId = seedAccount();
  seedPost(db, accountId, 1, 'instagram', 'instagram');
  seedComment(db, accountId, 1, 'instagram', 'instagram', {
    externalId: 'x1', author: 'Solo', postedAt: '2026-07-06T00:00:00.000Z', capturedAt: '2026-07-06T00:00:00.000Z',
  });
  const doc = composeReport({ accountId, sections: [pick('audience.conversation-depth')], window: WINDOW });
  const s = sectionOf(doc, 'audience.conversation-depth');
  assert.strictEqual(s.status, 'ok');
  assert.strictEqual(blockOf(s, 'repeat-commenters'), undefined, 'no fabricated block for zero repeat commenters');
});

// ── pitching.results-spend: per-platform funnel, aging, by-song (item 2) ────

test('pitching results-spend: per-platform funnel, aging and by-song all print from the existing read', () => {
  freshDb();
  const accountId = seedAccount();
  upsertPitchSubmission({
    accountId, platformKey: 'submithub', trackTitle: 'Song A', curatorName: 'Curator One',
    status: 'accepted', datePitched: '2026-08-01', dateResolved: '2026-08-05',
  });
  upsertPitchSubmission({
    accountId, platformKey: 'submithub', trackTitle: 'Song A', curatorName: 'Curator Two',
    status: 'pending', datePitched: '2026-07-01',
  });
  upsertPitchSubmission({
    accountId, platformKey: 'groover', trackTitle: 'Song B', curatorName: 'Curator Three',
    status: 'rejected', datePitched: '2026-08-10', dateResolved: '2026-08-12',
  });
  upsertPitchSongStats({
    accountId, platformKey: 'submithub', slug: 'song-a', trackTitle: 'Song A',
    totalCredits: 12, refundedCredits: 0, approvedCount: 1, approvalPct: 50,
    recipients: 20, responses: 10, shared: 2,
  });

  const doc = composeReport({ accountId, sections: [pick('pitching.results-spend')], window: WINDOW });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  const s = sectionOf(doc, 'pitching.results-spend');
  assert.strictEqual(s.status, 'ok');

  const perPlatform = blockOf(s, 'pitch-platform-funnel');
  assert.ok(perPlatform, 'a per-platform funnel block is emitted');
  const platforms = perPlatform.data.map((p) => p.platformKey).sort();
  assert.deepStrictEqual(platforms, ['groover', 'submithub']);
  const submithub = perPlatform.data.find((p) => p.platformKey === 'submithub');
  assert.strictEqual(submithub.submitted, 2);
  assert.strictEqual(submithub.accepted, 1);
  assert.strictEqual(submithub.pending, 1);

  const aging = blockOf(s, 'pitch-aging');
  assert.ok(aging, 'an aging block is emitted');
  assert.strictEqual(aging.data.length, 1, 'only the one still-pending pitch ages');
  assert.strictEqual(aging.data[0].curator, 'Curator Two');

  const bySong = blockOf(s, 'pitch-by-song');
  assert.ok(bySong, 'a by-song block is emitted');
  assert.strictEqual(bySong.data.length, 1);
  assert.strictEqual(bySong.data[0].trackTitle, 'Song A');
  assert.strictEqual(bySong.data[0].totalCredits, 12);

  assert.ok(s.entities.platformKeys.includes('groover'), 'per-platform funnel platforms feed the bridge entities');
});

test('pitching results-spend: no pending pitches and no song stats emit no aging/by-song block', () => {
  freshDb();
  const accountId = seedAccount();
  upsertPitchSubmission({
    accountId, platformKey: 'daily-playlists', trackTitle: 'Song C', curatorName: 'Curator Four',
    status: 'accepted', datePitched: '2026-08-01', dateResolved: '2026-08-03',
  });
  const doc = composeReport({ accountId, sections: [pick('pitching.results-spend')], window: WINDOW });
  const s = sectionOf(doc, 'pitching.results-spend');
  assert.strictEqual(s.status, 'ok');
  assert.strictEqual(blockOf(s, 'pitch-aging'), undefined, 'nothing is pending, so no aging block is fabricated');
  assert.strictEqual(blockOf(s, 'pitch-by-song'), undefined, 'no song-stats rows exist, so no by-song block is fabricated');
  assert.ok(blockOf(s, 'pitch-platform-funnel'), 'the per-platform funnel still prints — it has real rows');
});

// ── content.top-posts: metric / topN / platform params (item 4) ────────────

function seedPostWithMetric(db, accountId, { extId, platformKey, basePlatform, caption, publishedAt, views, likes }) {
  const res = upsertPost({
    accountId, platformKey, basePlatform,
    post: { id: extId, caption, date: publishedAt, type: 'video' },
    indexedAt: publishedAt,
  });
  upsertMetricPoint({
    postId: res.id, accountId, capturedAt: publishedAt,
    likes: likes ?? null, comments: null, views: views ?? null, shares: null, saves: null,
  });
  return res.id;
}

test('top-posts: default params are 10-most-recent, unchanged from before this unit', () => {
  const db = freshDb();
  const accountId = seedAccount();
  seedPostWithMetric(db, accountId, { extId: 'p1', platformKey: 'instagram', basePlatform: 'instagram', caption: 'Old', publishedAt: '2026-06-01T00:00:00.000Z', views: 10 });
  seedPostWithMetric(db, accountId, { extId: 'p2', platformKey: 'instagram', basePlatform: 'instagram', caption: 'New', publishedAt: '2026-08-01T00:00:00.000Z', views: 5 });

  const doc = composeReport({ accountId, sections: [pick('content.top-posts')], window: WINDOW });
  const s = sectionOf(doc, 'content.top-posts');
  assert.strictEqual(s.status, 'ok');
  const table = blockOf(s, 'post-table');
  assert.strictEqual(table.data[0].caption, 'New', 'default sort is most-recent-first');
});

test('top-posts: metric/topN/platform params are respected and change what is printed', () => {
  const db = freshDb();
  const accountId = seedAccount();
  seedPostWithMetric(db, accountId, { extId: 'p1', platformKey: 'instagram', basePlatform: 'instagram', caption: 'Low views', publishedAt: '2026-08-01T00:00:00.000Z', views: 10 });
  seedPostWithMetric(db, accountId, { extId: 'p2', platformKey: 'instagram', basePlatform: 'instagram', caption: 'High views', publishedAt: '2026-07-01T00:00:00.000Z', views: 500 });
  seedPostWithMetric(db, accountId, { extId: 'p3', platformKey: 'tiktok', basePlatform: 'tiktok', caption: 'TikTok post', publishedAt: '2026-07-15T00:00:00.000Z', views: 900 });

  const doc = composeReport({
    accountId,
    sections: [pick('content.top-posts', { metric: 'mostViews', topN: 1, platform: ['instagram'] })],
    window: WINDOW,
  });
  const s = sectionOf(doc, 'content.top-posts');
  assert.strictEqual(s.status, 'ok');
  const table = blockOf(s, 'post-table');
  assert.strictEqual(table.data.length, 1, 'topN=1 caps the rows');
  assert.strictEqual(table.data[0].caption, 'High views', 'metric=mostViews ranks by views, not recency');
  assert.strictEqual(table.data[0].platform, 'instagram', 'platform filter excludes the tiktok post even though it out-views everything');
  assert.match(table.caption, /Most viewed first/);
  assert.ok(s.entities.platformKeys.includes('instagram'), 'the platform bridge entity now reads the real field name');
});

// 2026-09-25 optimize-16 w0-4: the default (and the fallback for an unknown
// metric) is now 'vsUsual' — ranked against the account's usual views, which is
// what "Top posts & outliers" promises — not 'recent'.
test('top-posts: an unrecognised metric falls back to the default ranking rather than throwing', () => {
  const db = freshDb();
  const accountId = seedAccount();
  seedPostWithMetric(db, accountId, { extId: 'p1', platformKey: 'instagram', basePlatform: 'instagram', caption: 'Only post', publishedAt: '2026-08-01T00:00:00.000Z', views: 10 });
  const doc = composeReport({
    accountId, sections: [pick('content.top-posts', { metric: 'not-a-real-metric' })], window: WINDOW,
  });
  const s = sectionOf(doc, 'content.top-posts');
  assert.strictEqual(s.status, 'ok');
  assert.match(blockOf(s, 'post-table').caption, /usual views/);
});

// ── streaming.catalog-momentum: per-platform splits + provenance (item 3) ──

test('catalog momentum: per-platform splits and provenance print alongside the rolled-up tables', () => {
  freshDb();
  const accountId = seedAccount();
  const release = upsertRelease({ accountId, title: 'Test Release', releaseType: 'single', releaseDate: '2026-06-01' });
  upsertReleaseMetricPoint({
    releaseId: release.id, platformKey: 'spotify', capturedAt: '2026-08-20T00:00:00.000Z',
    streams: 1000, source: 'imported',
  });
  upsertReleaseMetricPoint({
    releaseId: release.id, platformKey: 'apple', capturedAt: '2026-08-21T00:00:00.000Z',
    streams: 500, source: 'api',
  });

  const doc = composeReport({ accountId, sections: [pick('streaming.catalog-momentum')], window: WINDOW });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  const s = sectionOf(doc, 'streaming.catalog-momentum');
  assert.strictEqual(s.status, 'ok');

  const splits = blockOf(s, 'catalog-platform-splits');
  assert.ok(splits, 'a catalog-platform-splits block is emitted');
  const rel = splits.data.releases.find((r) => r.title === 'Test Release');
  assert.ok(rel, 'the release carries its own platformTotals');
  const platformKeys = rel.platformTotals.map((p) => p.platformKey).sort();
  assert.deepStrictEqual(platformKeys, ['applemusic', 'spotify']); // apple folds into applemusic (registry)
  const spotify = rel.platformTotals.find((p) => p.platformKey === 'spotify');
  assert.strictEqual(spotify.total, 1000);
  assert.strictEqual(spotify.provenance, 'imported');

  // The rolled-up "Full catalog" table still prints too — this is additive,
  // never a replacement of the existing summary.
  assert.ok(blockOf(s, 'table'), 'the full-catalog rollup table is unaffected');
  assert.ok(blockOf(s, 'ranked-bars'), 'the top-movers chart is unaffected');
});

// ── Item 1 (Codex cold-audit, HIGH): "Top by movement" must be ranked by
// MEASURABLE movement (weekAbs), a null-movement release must never become
// the leader, and an all-null catalog must state that honestly instead of
// crowning a chronologically-first release with a substituted lifetime
// total. All three fixtures share the same 7-day window (asOf 2026-08-24,
// cutoff 2026-08-17): a capture BEFORE the cutoff plus one after it gives a
// release real, measurable movement; a single capture placed AFTER the
// cutoff gives it none (tracking "started inside the window").

function seedMomentumRelease(accountId, title, points) {
  const release = upsertRelease({ accountId, title, releaseType: 'single', releaseDate: '2026-06-01' });
  for (const pt of points) {
    upsertReleaseMetricPoint({
      releaseId: release.id, platformKey: pt.platformKey || 'spotify',
      capturedAt: pt.capturedAt, streams: pt.streams, source: 'imported',
    });
  }
  return release.id;
}

test('item 1: "Top by movement" is ranked by measurable movement, not release-date order', () => {
  freshDb();
  const accountId = seedAccount();
  // Seeded in an order that does NOT match the movement ranking, so a
  // release-date-order bug (the old behavior) would be caught.
  seedMomentumRelease(accountId, 'Low Mover', [
    { capturedAt: '2026-08-10T00:00:00.000Z', streams: 1000 },
    { capturedAt: '2026-08-24T00:00:00.000Z', streams: 1200 },
  ]);
  seedMomentumRelease(accountId, 'High Mover', [
    { capturedAt: '2026-08-10T00:00:00.000Z', streams: 1000 },
    { capturedAt: '2026-08-24T00:00:00.000Z', streams: 5000 },
  ]);
  seedMomentumRelease(accountId, 'Mid Mover', [
    { capturedAt: '2026-08-10T00:00:00.000Z', streams: 1000 },
    { capturedAt: '2026-08-24T00:00:00.000Z', streams: 2500 },
  ]);

  const doc = composeReport({ accountId, sections: [pick('streaming.catalog-momentum')], window: WINDOW });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  const s = sectionOf(doc, 'streaming.catalog-momentum');
  assert.strictEqual(s.status, 'ok');

  const bars = blockOf(s, 'ranked-bars');
  assert.deepStrictEqual(bars.data.map((r) => r.title), ['High Mover', 'Mid Mover', 'Low Mover']);
  // numbers-17: ranked on the explicit combined gain field.
  assert.deepStrictEqual(bars.data.map((r) => r.combinedGain), [4000, 1500, 200]);

  // 2026-09-25 optimize-16 w0-4: the sentence names what the figure is.
  assert.match(s.headline.sentence, /^High Mover gained the most streams/);
  assert.strictEqual(s.headline.figure, 4000);
});

test('item 1: a release with no measurable movement never becomes the leader, even with a huge lifetime total', () => {
  freshDb();
  const accountId = seedAccount();
  // Single capture placed AFTER the 7-day cutoff (2026-08-17): tracking
  // "started inside the window", so this release has NO valid prior anchor
  // — weekAbs stays null — despite an enormous lifetime total.
  seedMomentumRelease(accountId, 'Big Total No Movement', [
    { capturedAt: '2026-08-21T00:00:00.000Z', streams: 900000 },
  ]);
  seedMomentumRelease(accountId, 'Modest Real Mover', [
    { capturedAt: '2026-08-10T00:00:00.000Z', streams: 1000 },
    { capturedAt: '2026-08-24T00:00:00.000Z', streams: 1200 },
  ]);

  const doc = composeReport({ accountId, sections: [pick('streaming.catalog-momentum')], window: WINDOW });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  const s = sectionOf(doc, 'streaming.catalog-momentum');
  assert.strictEqual(s.status, 'ok');

  const bars = blockOf(s, 'ranked-bars');
  // The measurable release ranks first; the null-movement release ranks
  // AFTER it, never ahead of it and never as the leader.
  assert.strictEqual(bars.data[0].title, 'Modest Real Mover');
  assert.strictEqual(bars.data[1].title, 'Big Total No Movement');
  assert.strictEqual(bars.data[1].combinedGain, null);

  assert.match(s.headline.sentence, /^Modest Real Mover gained the most streams/); // w0-4 wording
  assert.strictEqual(s.headline.figure, 200,
    'the headline figure must be the real movement, never the null release’s 900000 lifetime total');
});

test('item 1: no release anywhere with measurable movement states that honestly — no leader, no substituted figure', () => {
  freshDb();
  const accountId = seedAccount();
  // Both releases have exactly one capture, placed after the cutoff — no
  // release in this catalog has a valid prior anchor at all.
  seedMomentumRelease(accountId, 'Only One', [
    { capturedAt: '2026-08-21T00:00:00.000Z', streams: 500 },
  ]);
  seedMomentumRelease(accountId, 'Only Two', [
    { capturedAt: '2026-08-20T00:00:00.000Z', streams: 700, platformKey: 'apple' },
  ]);

  const doc = composeReport({ accountId, sections: [pick('streaming.catalog-momentum')], window: WINDOW });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  const s = sectionOf(doc, 'streaming.catalog-momentum');
  assert.strictEqual(s.status, 'ok');

  const bars = blockOf(s, 'ranked-bars');
  assert.ok(bars.data.every((r) => r.combinedGain == null));

  assert.match(s.headline.sentence, /no release has a measurable change/i);
  assert.strictEqual(s.headline.figure, null, 'no lifetime total may stand in for a missing movement figure');
  assert.ok(s.honesty.limits.some((l) => /no release in this catalog has a valid prior capture/i.test(l.why)),
    'the honest absence must be stated as a typed note, not left implicit');
});

// ── UNIT FIX-RM B2: content.top-posts must thread ctx.personaId through to
// loadPostHistory, the same way serializeTrajectories/serializeShareLed
// already do — a persona-scoped report was silently printing EVERY persona's
// posts in the Top posts table.

function seedPersonaPlatform(db, accountId, platformKey, basePlatform, personaId) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?)
  `).run(accountId, platformKey, basePlatform, personaId, '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z');
}

function seedPersonaRow(db, id, accountId, name) {
  db.prepare(`
    INSERT INTO personas (id, account_id, name, is_primary, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 0, '{}', ?, ?)
  `).run(id, accountId, name, '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z');
}

test('B2: content.top-posts threads ctx.personaId to loadPostHistory — a persona scope narrows the printed posts', () => {
  const db = freshDb();
  const accountId = seedAccount();
  seedPersonaRow(db, 'persona-a', accountId, 'Solo Project');
  // Only 'instagram' belongs to persona-a; 'tiktok' belongs to no persona
  // (or another one) and must be excluded once the persona filter is active.
  seedPersonaPlatform(db, accountId, 'instagram', 'instagram', 'persona-a');
  seedPersonaPlatform(db, accountId, 'tiktok', 'tiktok', null);
  seedPost(db, accountId, 1, 'instagram', 'instagram');
  seedPost(db, accountId, 2, 'tiktok', 'tiktok');

  // Baseline sanity: with NO persona filter, both posts print (today's
  // unscoped behavior must stay byte-for-byte the same).
  const allDoc = composeReport({ accountId, sections: [pick('content.top-posts')], window: WINDOW });
  const allSection = sectionOf(allDoc, 'content.top-posts');
  assert.strictEqual(allSection.status, 'ok');
  // NOTE: the 'post-table' block's `data` IS the posts array directly (not
  // wrapped in `{ posts }`) — see content.js's `block({ kind: 'post-table',
  // ..., data: posts })`.
  const allPlatforms = blockOf(allSection, 'post-table').data.map((p) => p.platform).sort();
  assert.deepStrictEqual(allPlatforms, ['instagram', 'tiktok'], 'unscoped report prints every platform\'s posts');

  // Persona-scoped: only the instagram post (persona-a's own platform) must
  // print. Before the B2 fix, ctx.personaId was never passed to
  // loadPostHistory, so this would have returned the SAME two posts as above.
  const scopedDoc = composeReport({
    accountId, personaId: 'persona-a', sections: [pick('content.top-posts')], window: WINDOW,
  });
  const scopedSection = sectionOf(scopedDoc, 'content.top-posts');
  assert.strictEqual(scopedSection.status, 'ok');
  const scopedPosts = blockOf(scopedSection, 'post-table').data;
  assert.strictEqual(scopedPosts.length, 1, 'only persona-a\'s own platform (instagram) should print');
  assert.strictEqual(scopedPosts[0].platform, 'instagram');
});
