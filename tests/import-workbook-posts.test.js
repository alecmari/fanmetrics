// Unit tests for electron/v2/import/import-workbook-posts.js — the legacy-workbook
// post-history migration parser + count-reconciliation. The parser/reconciler tests
// are pure (no Sheets/DB); the importParsedPosts metric-point test (HARD-001) uses a
// fresh SQLite DB via the standard electron-stub-in-require.cache convention.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'import-workbook-posts-'));

// Stub electron BEFORE requiring any v2/db module (it reads app.getPath).
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { parseMaxPostTab, buildImportRecords, importParsedPosts, _syntheticId, __test } = require('../electron/v2/import/import-workbook-posts');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// A minimal Elias-tab shape: header row then data rows. Columns mirror the real
// workbook (TikTok block X-AC, etc.) but compacted — the parser is header-driven,
// so only the header TEXT and relative order matter, not absolute column letters.
function maxTab() {
  return [
    ['Tiktok posted', 'TikTok Update', 'TT Views', 'TT Likes', 'Comments', 'TT Desc.',
      'Instagram posed', 'Instagram Update', 'Type of Post', 'Reel views', 'Likes (Insta)', 'Comments', 'Insta Desc.'],
    ['5/29/2026', '5/30/2026', '1,654', '129', '4', 'kansas city', '5/28/2026', '5/30/2026', 'Reel', '7,230', '104', '5', 'faith'],
    ['3/31/2026', '4/19/2026', '25.9K', '3,635', '44', 'southern nights', '', '', '', '', '', '', ''],
  ];
}

test('parseMaxPostTab: header-driven block parse with K-suffix + comments=likes+1', () => {
  const parsed = parseMaxPostTab(maxTab());
  assert.equal(parsed.tiktok.length, 2);
  assert.equal(parsed.instagram.length, 1); // only row with an instagram date
  const tt0 = parsed.tiktok[0];
  assert.equal(tt0.posted_at, '2026-05-29');
  assert.equal(tt0.updated_at, '2026-05-30');
  assert.equal(tt0.views, 1654);
  assert.equal(tt0.likes, 129);
  assert.equal(tt0.comments, 4); // the "Comments" col right after TT Likes
  assert.equal(tt0.type, 'short'); // TikTok default
  assert.equal(parsed.tiktok[1].views, 25900); // 25.9K expanded
  const ig0 = parsed.instagram[0];
  assert.equal(ig0.posted_at, '2026-05-28');
  assert.equal(ig0.type, 'Reel');
  assert.equal(ig0.views, 7230);
  assert.equal(ig0.comments, 5);
});

test('_iso + _num coercions', () => {
  assert.equal(__test._iso('1/6/2026'), '2026-01-06');
  assert.equal(__test._iso('not a date'), '');
  assert.equal(__test._num('1,700,000'), 1700000);
  assert.equal(__test._num('4.7M'), 4700000);
  assert.equal(__test._num('N/A'), null);
  assert.equal(__test._num(''), null);
});

test('_syntheticId is stable for the same (platform, date, desc)', () => {
  const a = _syntheticId('tiktok', '2026-05-29', 'Kansas City');
  const b = _syntheticId('tiktok', '2026-05-29', 'kansas city '); // case/space-insensitive
  assert.equal(a, b);
  assert.match(a, /^wb-tiktok-2026-05-29-[0-9a-f]{16}$/);
});

test('buildImportRecords: collapses cross-era dupes + count-reconciles vs scraped', () => {
  const parsed = {
    tiktok: [
      { posted_at: '2026-05-29', updated_at: '2026-05-30', desc: 'a', views: 100, likes: 1, comments: 0, shares: null },
      // same post re-listed in another era (newer update) → collapses, keeps fresher
      { posted_at: '2026-05-29', updated_at: '2026-06-01', desc: 'a', views: 120, likes: 2, comments: 0, shares: null },
      { posted_at: '2026-05-20', updated_at: '2026-05-21', desc: 'b', views: 50, likes: 1, comments: 0, shares: null },
      { posted_at: '2026-05-10', updated_at: '2026-05-11', desc: 'c', views: 30, likes: 1, comments: 0, shares: null },
    ],
  };
  // Scraper already has 1 post on 2026-05-20 → that day's single workbook row is skipped.
  const { records, skippedAsScraped, dedupedEras } = buildImportRecords(parsed, {
    existingCountByPlatformDate: { 'tiktok|2026-05-20': 1 },
  });
  assert.equal(dedupedEras, 1); // the duplicate 05-29 row
  assert.equal(skippedAsScraped, 1); // 05-20 covered by the scrape
  const dates = records.map((r) => r.postedAt).sort();
  assert.deepEqual(dates, ['2026-05-10', '2026-05-29']); // 05-20 skipped
  const may29 = records.find((r) => r.postedAt === '2026-05-29');
  assert.equal(may29.views, 120); // kept the fresher era's metrics
});

// HARD-001: imported workbook posts must get a post_metric_points row so they don't
// surface as a fabricated confident '0 views/likes/comments' (the read model
// LEFT JOINs metric points then COALESCE(...,0); TikTok is not in PLATFORMS_NO_VIEWS).
test('importParsedPosts: every imported post gets a metric point with the source views', () => {
  freshDb();
  upsertAccount({ id: 'acc-wb', name: 'Workbook Account' });
  const records = [
    { platformKey: 'tiktok', externalPostId: 'wb-tt-1', canonicalKey: 'wb-tt-1',
      postedAt: '2026-05-29', updatedAt: '2026-05-30', type: 'short', caption: 'kansas city',
      views: 1654, likes: 129, comments: 4, shares: null },
    { platformKey: 'tiktok', externalPostId: 'wb-tt-2', canonicalKey: 'wb-tt-2',
      postedAt: '2026-03-31', updatedAt: '2026-04-19', type: 'short', caption: 'southern nights',
      views: 25900, likes: 3635, comments: 44, shares: null },
  ];
  const { imported } = importParsedPosts(records, 'acc-wb', { commit: true });
  assert.equal(imported, 2);

  const db = getDb();
  for (const rec of records) {
    const post = db.prepare('SELECT id FROM posts WHERE external_post_id = ?').get(rec.externalPostId);
    assert.ok(post && post.id, `post ${rec.externalPostId} should exist`);
    const mp = db.prepare('SELECT * FROM post_metric_points WHERE post_id = ?').get(post.id);
    assert.ok(mp, `post ${rec.externalPostId} should have a metric point`);
    assert.equal(mp.views, rec.views, 'metric-point views equals the source row views');
    assert.equal(mp.likes, rec.likes);
    assert.equal(mp.comments, rec.comments);
    assert.equal(mp.captured_at, rec.updatedAt, 'capturedAt is the stable workbook Update date');
  }
});

test('importParsedPosts: re-import is idempotent — no duplicate metric points', () => {
  freshDb();
  upsertAccount({ id: 'acc-wb2', name: 'Workbook Account 2' });
  const records = [
    { platformKey: 'tiktok', externalPostId: 'wb-tt-x', canonicalKey: 'wb-tt-x',
      postedAt: '2026-05-29', updatedAt: '2026-05-30', type: 'short', caption: 'kc',
      views: 1654, likes: 129, comments: 4, shares: null },
  ];
  importParsedPosts(records, 'acc-wb2', { commit: true });
  importParsedPosts(records, 'acc-wb2', { commit: true }); // same stable capturedAt → no-op

  const db = getDb();
  const post = db.prepare('SELECT id FROM posts WHERE external_post_id = ?').get('wb-tt-x');
  const count = db.prepare('SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id = ?').get(post.id);
  assert.equal(count.n, 1, 're-import must not add a second metric point');
});
