'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-dedup-flip-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const {
  buildFbDedupSignature, normalizeCaption, isRealFbId,
} = require('../electron/v2/db/helpers/fb-post-dedup');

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

const LONG_CAPTION = 'New track out now — listen everywhere you stream music';

test('FB: pfbid then fb_ fallback for the SAME post collapse to one row', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb1', name: 'Elias Thorne' });

  // Scrape 1: real pfbid id extracted.
  const r1 = upsertPost({
    accountId: 'acc-fb1', platformKey: 'facebook', basePlatform: 'facebook',
    post: {
      id: 'pfbid0AaBbCc111', caption: LONG_CAPTION, date: '2026-04-10T12:00:00.000Z',
      likes: 100, url: 'https://facebook.com/eliasthornemusic/posts/pfbid0AaBbCc111',
      cover: 'https://cdn.fb/cover1.jpg',
    },
    indexedAt: '2026-04-10T12:00:00.000Z',
  });

  // Scrape 2: permalink missed → fb_<hash> fallback, no cover.
  const r2 = upsertPost({
    accountId: 'acc-fb1', platformKey: 'facebook', basePlatform: 'facebook',
    post: {
      id: 'fb_deadbeef0001', caption: LONG_CAPTION, date: '2026-04-10T12:00:00.000Z',
      likes: 120,
    },
    indexedAt: '2026-04-11T12:00:00.000Z',
  });

  assert.equal(r1.id, r2.id, 'both scrapes must map to the same post row');
  assert.equal(r2.merged, true, 'second scrape should merge, not insert');

  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-fb1');
  assert.equal(rows.length, 1, 'exactly one post row after the flip');

  const row = rows[0];
  assert.equal(row.external_post_id, 'pfbid0AaBbCc111', 'real pfbid survives as the id');
  assert.match(row.url, /pfbid0AaBbCc111/, 'real pfbid permalink survives');
  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.cover, 'https://cdn.fb/cover1.jpg', 'non-empty cover is retained on merge');
});

test('FB: fb_ first, then pfbid upgrades the surviving id (order-independent)', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb2', name: 'Artist' });

  upsertPost({
    accountId: 'acc-fb2', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'fb_cafef00d0002', caption: LONG_CAPTION, date: '2026-01-16T09:00:00.000Z', likes: 5 },
    indexedAt: '2026-01-16T09:00:00.000Z',
  });
  const r2 = upsertPost({
    accountId: 'acc-fb2', platformKey: 'facebook', basePlatform: 'facebook',
    post: {
      id: 'pfbidRealAbc222', caption: LONG_CAPTION, date: '2026-01-16T09:00:00.000Z', likes: 7,
      url: 'https://facebook.com/x/posts/pfbidRealAbc222',
    },
    indexedAt: '2026-01-17T09:00:00.000Z',
  });

  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-fb2');
  assert.equal(rows.length, 1, 'still one row');
  assert.equal(rows[0].external_post_id, 'pfbidRealAbc222', 'pfbid upgrades the fb_ survivor');
  assert.equal(r2.merged, true);
});

test('FB: re-scrape with the SAME id is idempotent (one row)', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb3', name: 'Idem' });
  upsertPost({
    accountId: 'acc-fb3', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidSame333', caption: LONG_CAPTION, date: '2026-02-01T00:00:00.000Z', likes: 1 },
    indexedAt: '2026-02-01T00:00:00.000Z',
  });
  upsertPost({
    accountId: 'acc-fb3', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidSame333', caption: LONG_CAPTION, date: '2026-02-01T00:00:00.000Z', likes: 2 },
    indexedAt: '2026-02-02T00:00:00.000Z',
  });
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-fb3');
  assert.equal(rows.length, 1);
});

test('FALSE-MERGE GUARD: distinct FB posts same day with short/garbage captions stay separate', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb4', name: 'Garbage' });

  // Two genuinely different posts on the same day, captions below MIN_CAPTION_LEN.
  upsertPost({
    accountId: 'acc-fb4', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidA444', caption: '🔥', date: '2026-03-03T08:00:00.000Z', likes: 10 },
    indexedAt: '2026-03-03T08:00:00.000Z',
  });
  upsertPost({
    accountId: 'acc-fb4', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidB555', caption: 'gm', date: '2026-03-03T20:00:00.000Z', likes: 20 },
    indexedAt: '2026-03-03T20:00:00.000Z',
  });

  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-fb4');
  assert.equal(rows.length, 2, 'short-caption posts are NOT merged — distinct rows preserved');
});

test('FALSE-MERGE GUARD: distinct FB posts same day with DIFFERENT long captions stay separate', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb5', name: 'TwoLong' });
  upsertPost({
    accountId: 'acc-fb5', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidC666', caption: 'Tour dates announced for the summer festival run', date: '2026-05-05T08:00:00.000Z' },
    indexedAt: '2026-05-05T08:00:00.000Z',
  });
  upsertPost({
    accountId: 'acc-fb5', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidD777', caption: 'Behind the scenes in the studio working on the album', date: '2026-05-05T18:00:00.000Z' },
    indexedAt: '2026-05-05T18:00:00.000Z',
  });
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-fb5');
  assert.equal(rows.length, 2, 'different long captions → distinct posts');
});

test('non-FB platforms are unaffected: same date+caption, different ids → distinct rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-ig1', name: 'IG' });
  upsertPost({
    accountId: 'acc-ig1', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'ig_aaa', caption: LONG_CAPTION, date: '2026-04-10T12:00:00.000Z' },
    indexedAt: '2026-04-10T12:00:00.000Z',
  });
  upsertPost({
    accountId: 'acc-ig1', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'ig_bbb', caption: LONG_CAPTION, date: '2026-04-10T12:00:00.000Z' },
    indexedAt: '2026-04-10T12:00:00.000Z',
  });
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-ig1');
  assert.equal(rows.length, 2, 'IG ids are stable; no signature dedup applied');
});

test('FB compound platform_key (facebook_2) dedups within its own base_platform', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb6', name: 'Compound' });
  const r1 = upsertPost({
    accountId: 'acc-fb6', platformKey: 'facebook_2', basePlatform: 'facebook',
    post: { id: 'pfbidE888', caption: LONG_CAPTION, date: '2026-06-01T10:00:00.000Z',
      url: 'https://facebook.com/x/posts/pfbidE888' },
    indexedAt: '2026-06-01T10:00:00.000Z',
  });
  const r2 = upsertPost({
    accountId: 'acc-fb6', platformKey: 'facebook_2', basePlatform: 'facebook',
    post: { id: 'fb_999', caption: LONG_CAPTION, date: '2026-06-01T10:00:00.000Z' },
    indexedAt: '2026-06-02T10:00:00.000Z',
  });
  assert.equal(r1.id, r2.id);
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-fb6');
  assert.equal(rows.length, 1);
});

test('REAL⇄REAL GUARD: two distinct posts, same day, IDENTICAL long caption, both real pfbid → 2 rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb7', name: 'Templated' });

  // e.g. a daily templated caption — two genuinely different posts that happen
  // to share the same long caption prefix. Both carry real, distinct pfbids.
  const r1 = upsertPost({
    accountId: 'acc-fb7', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidTemplateAAA', caption: LONG_CAPTION, date: '2026-07-01T08:00:00.000Z', likes: 5,
      url: 'https://facebook.com/x/posts/pfbidTemplateAAA' },
    indexedAt: '2026-07-01T08:00:00.000Z',
  });
  const r2 = upsertPost({
    accountId: 'acc-fb7', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidTemplateBBB', caption: LONG_CAPTION, date: '2026-07-01T18:00:00.000Z', likes: 9,
      url: 'https://facebook.com/x/posts/pfbidTemplateBBB' },
    indexedAt: '2026-07-01T18:00:00.000Z',
  });

  assert.notEqual(r1.id, r2.id, 'two real pfbids must NOT collapse into one row');
  assert.ok(!r2.merged, 'second real post inserts, does not merge');
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-fb7');
  assert.equal(rows.length, 2, 'both real posts preserved — no silent data loss');
});

test('REAL⇄REAL GUARD: facebook vs facebook_2 on same account, same day+caption, both real pfbid → 2 rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb8', name: 'CrossPost' });

  // Elias Thorne has two FB pages on one account_id. A real cross-post to both
  // pages must stay as two distinct rows (one per platform_key), not collapse.
  const r1 = upsertPost({
    accountId: 'acc-fb8', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidCrossAAA', caption: LONG_CAPTION, date: '2026-07-02T10:00:00.000Z',
      url: 'https://facebook.com/page1/posts/pfbidCrossAAA' },
    indexedAt: '2026-07-02T10:00:00.000Z',
  });
  const r2 = upsertPost({
    accountId: 'acc-fb8', platformKey: 'facebook_2', basePlatform: 'facebook',
    post: { id: 'pfbidCrossBBB', caption: LONG_CAPTION, date: '2026-07-02T10:00:00.000Z',
      url: 'https://facebook.com/page2/posts/pfbidCrossBBB' },
    indexedAt: '2026-07-02T10:00:00.000Z',
  });

  assert.notEqual(r1.id, r2.id, 'cross-post to two pages must not merge');
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-fb8');
  assert.equal(rows.length, 2, 'one row per page');
});

test('PRESERVED: wb- migration twin ⇄ real scraped post still merge (synthetic present)', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb9', name: 'Migrated' });

  // Workbook-migrated twin first (synthetic wb- id), then the real scrape.
  upsertPost({
    accountId: 'acc-fb9', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'wb-12345', caption: LONG_CAPTION, date: '2026-07-03T09:00:00.000Z', likes: 3 },
    indexedAt: '2026-07-03T09:00:00.000Z',
  });
  const r2 = upsertPost({
    accountId: 'acc-fb9', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidRealWb999', caption: LONG_CAPTION, date: '2026-07-03T09:00:00.000Z', likes: 4,
      url: 'https://facebook.com/x/posts/pfbidRealWb999' },
    indexedAt: '2026-07-04T09:00:00.000Z',
  });

  assert.equal(r2.merged, true, 'wb- twin is synthetic → merge preserved');
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-fb9');
  assert.equal(rows.length, 1, 'one row after migration dedup');
  assert.equal(rows[0].external_post_id, 'pfbidRealWb999', 'real pfbid upgrades the wb- survivor');
});

test('SOFT-DELETE RESILIENCE: signature INSERT colliding with a soft-deleted row revives it, no UNIQUE throw', () => {
  freshDb();
  upsertAccount({ id: 'acc-fb10', name: 'SoftDel' });

  // Insert a real post (fbsig_ canonical_key), then soft-delete it.
  const r1 = upsertPost({
    accountId: 'acc-fb10', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidSoft111', caption: LONG_CAPTION, date: '2026-07-05T09:00:00.000Z', likes: 1,
      url: 'https://facebook.com/x/posts/pfbidSoft111' },
    indexedAt: '2026-07-05T09:00:00.000Z',
  });
  getDb().prepare('UPDATE posts SET deleted_at = ? WHERE id = ?').run('2026-07-06T00:00:00.000Z', r1.id);

  // Re-scrape the same content with an fb_ fallback id: same fbsig_ canonical_key
  // as the soft-deleted row. Must not throw a UNIQUE constraint error.
  let r2;
  assert.doesNotThrow(() => {
    r2 = upsertPost({
      accountId: 'acc-fb10', platformKey: 'facebook', basePlatform: 'facebook',
      post: { id: 'fb_softhash222', caption: LONG_CAPTION, date: '2026-07-05T09:00:00.000Z', likes: 2 },
      indexedAt: '2026-07-07T09:00:00.000Z',
    });
  });
  assert.equal(r2.id, r1.id, 'revives the soft-deleted twin instead of inserting a duplicate');
  const row = getDb().prepare('SELECT * FROM posts WHERE id = ?').get(r1.id);
  assert.equal(row.deleted_at, null, 'soft-deleted row is revived (deleted_at cleared)');
});

// ── helper unit coverage ──────────────────────────────────────────────────────

test('buildFbDedupSignature: stable across id flip, null for short captions', () => {
  const a = buildFbDedupSignature({ accountId: 'x', basePlatform: 'facebook', publishedAt: '2026-04-10T12:00:00Z', caption: LONG_CAPTION });
  const b = buildFbDedupSignature({ accountId: 'x', basePlatform: 'facebook', publishedAt: '2026-04-10T23:59:00Z', caption: LONG_CAPTION });
  assert.equal(a, b, 'same day + caption → same signature regardless of time-of-day');
  assert.ok(a.startsWith('fbsig_'));
  assert.equal(buildFbDedupSignature({ accountId: 'x', basePlatform: 'facebook', publishedAt: '2026-04-10', caption: '🔥' }), null);
  assert.equal(buildFbDedupSignature({ accountId: 'x', basePlatform: 'facebook', publishedAt: null, caption: LONG_CAPTION }), null);
});

test('normalizeCaption: drops urls/punctuation, keeps unicode letters', () => {
  assert.equal(normalizeCaption('Hello, World! https://x.co/abc'), 'hello world');
  assert.equal(normalizeCaption('Привет мир'), 'привет мир');
});

test('isRealFbId: pfbid/numeric real; fb_/wb- synthetic', () => {
  assert.equal(isRealFbId('pfbid123'), true);
  assert.equal(isRealFbId('123456_7890'), true);
  assert.equal(isRealFbId('fb_deadbeef'), false);
  assert.equal(isRealFbId('wb-12'), false);
  assert.equal(isRealFbId(''), false);
});
