'use strict';

// TTC-IDEM-1 DB-level test: TikTok comments re-run → ON CONFLICT DO NOTHING
//
// Asserts that upsertComments with identical (platform_key, external_comment_id,
// captured_at) fires DO NOTHING on the second run, leaving the row count unchanged.
// This is the TikTok mirror of IG-IDEM-3 in connector-instagram-comments.test.js.
//
// ALL tests are OFFLINE — fixture JSON only.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

// ─────────────────────────────────────────────────────────────────────────────
// DB bootstrap
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-comments-idem-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertComments } = require('../electron/v2/write-models/comments');

let _dbCounter = 0;
function freshDb() {
  closeDatabase();
  _dbCounter++;
  return bootstrap(path.join(TEST_BASE, `tiktok-idem-${_dbCounter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Fixture
// ─────────────────────────────────────────────────────────────────────────────
const COMMENT_LIST_FIXTURE = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, 'fixtures', 'tiktok', 'comment-list-page1.json'),
    'utf8'
  )
);

// ─────────────────────────────────────────────────────────────────────────────
// TTC-IDEM-1 DB-level: re-run → DO NOTHING
// ─────────────────────────────────────────────────────────────────────────────

test('TTC-IDEM-1 DB: re-run tiktok comments fixture → ON CONFLICT DO NOTHING yields 0 net-new rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-tt-idem', name: 'TikTok Idem Test' });
  const capturedAt = '2026-06-10T20:00:00.000Z';

  // Build comment objects that match the shape upsertComments expects:
  // flat comment objects with id = cid, user, text, date, likes.
  const comments = COMMENT_LIST_FIXTURE.comments.map(c => ({
    id: String(c.cid),
    user: c.user.unique_id,
    text: c.text,
    date: c.create_time ? new Date(c.create_time * 1000).toISOString() : '',
    likes: c.digg_count,
  }));

  // Wrap in a post-level object so upsertComments can resolve the externalPostId.
  const payload = {
    accountId: 'acc-tt-idem',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    capturedAt,
    comments: [{ id: 'video_7300000000000000001', comments }],
    resolvePostId: () => null,
  };

  const first = upsertComments(payload);
  assert.equal(first.inserted, 3, 'first run must insert all 3 fixture TikTok comments');
  assert.equal(first.skipped, 0, 'first run must skip 0');

  const second = upsertComments(payload);
  assert.equal(second.inserted, 0, 'second run (same capturedAt) must insert 0 — DO NOTHING fired');
  assert.equal(second.skipped, 3, 'second run must report 3 skipped');

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-tt-idem');
  assert.equal(rows.length, 3, 'DB must have exactly 3 rows after both runs');
});

test('TTC-IDEM-1 DB: each comment row carries the real cid as external_comment_id', () => {
  freshDb();
  upsertAccount({ id: 'acc-tt-cid', name: 'TikTok CID Test' });
  const capturedAt = '2026-06-10T21:00:00.000Z';

  const comments = COMMENT_LIST_FIXTURE.comments.map(c => ({
    id: String(c.cid),
    user: c.user.unique_id,
    text: c.text,
    date: c.create_time ? new Date(c.create_time * 1000).toISOString() : '',
    likes: c.digg_count,
  }));

  upsertComments({
    accountId: 'acc-tt-cid',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    capturedAt,
    comments: [{ id: 'video_7300000000000000001', comments }],
    resolvePostId: () => null,
  });

  const rows = getDb()
    .prepare('SELECT external_comment_id FROM comments WHERE account_id = ? ORDER BY external_comment_id')
    .all('acc-tt-cid');

  const storedIds = rows.map(r => r.external_comment_id).sort();
  const expectedIds = COMMENT_LIST_FIXTURE.comments.map(c => String(c.cid)).sort();

  assert.deepEqual(storedIds, expectedIds,
    'each stored external_comment_id must equal the real TikTok cid verbatim (no syn: prefix)');

  for (const id of storedIds) {
    assert.ok(!id.startsWith('syn:'),
      `external_comment_id "${id}" must NOT have a syn: prefix — real cid must be preserved`);
  }
});
