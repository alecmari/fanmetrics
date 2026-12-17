'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-snapshots-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');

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

test('upsertDailySnapshot: inserts a daily_snapshots row', () => {
  freshDb();
  upsertAccount({ id: 'acc-s1', name: 'Snapshot Account' });
  upsertDailySnapshot({
    accountId: 'acc-s1',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    snapshotDate: '2025-03-01',
    scrapedAt: '2025-03-01T12:00:00.000Z',
    snapshot: { followers: 1000, following: 200, total_posts: 50, engagement_rate: 5.2, recent_posts: [] },
  });
  const row = getDb().prepare('SELECT * FROM daily_snapshots WHERE account_id = ?').get('acc-s1');
  assert.equal(row.snapshot_date, '2025-03-01');
  assert.equal(row.followers, 1000);
  assert.equal(row.following, 200);
  assert.ok(row.payload_json.includes('"followers"'));
});

test('upsertDailySnapshot: UPSERT on same (account, platform, date) updates rather than failing', () => {
  freshDb();
  upsertAccount({ id: 'acc-s2', name: 'Update Test' });
  upsertDailySnapshot({
    accountId: 'acc-s2', platformKey: 'instagram', basePlatform: 'instagram',
    snapshotDate: '2025-03-01', scrapedAt: '2025-03-01T10:00:00.000Z',
    snapshot: { followers: 900, recent_posts: [] },
  });
  // Second upsert with more followers (this is the preferred entry)
  upsertDailySnapshot({
    accountId: 'acc-s2', platformKey: 'instagram', basePlatform: 'instagram',
    snapshotDate: '2025-03-01', scrapedAt: '2025-03-01T14:00:00.000Z',
    snapshot: { followers: 1200, recent_posts: [{ id: 'p1' }, { id: 'p2' }] },
  });
  const rows = getDb().prepare('SELECT * FROM daily_snapshots WHERE account_id = ?').all('acc-s2');
  assert.equal(rows.length, 1, 'should still be one row, not two');
  assert.equal(rows[0].followers, 1200, 'should reflect the updated snapshot');
});

test('upsertDailySnapshot: payload_json contains full snapshot including preview fields', () => {
  freshDb();
  upsertAccount({ id: 'acc-s3', name: 'Media Fields' });
  upsertDailySnapshot({
    accountId: 'acc-s3', platformKey: 'tiktok', basePlatform: 'tiktok',
    snapshotDate: '2025-03-02', scrapedAt: '2025-03-02T08:00:00.000Z',
    snapshot: {
      followers: 5000,
      image_url: 'https://example.com/avatar.jpg',
      recent_posts: [{ id: 'v1', thumbnail_url: 'https://example.com/thumb.jpg' }],
    },
  });
  const row = getDb().prepare('SELECT payload_json FROM daily_snapshots WHERE account_id = ?').get('acc-s3');
  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.image_url, 'https://example.com/avatar.jpg', 'image_url should be preserved in payload_json');
  assert.equal(payload.recent_posts[0].thumbnail_url, 'https://example.com/thumb.jpg', 'thumbnail_url should be in posts');
});

test('upsertDailySnapshot: monthly_listeners stored for Spotify snapshots', () => {
  freshDb();
  upsertAccount({ id: 'acc-s4', name: 'Spotify Artist' });
  upsertDailySnapshot({
    accountId: 'acc-s4', platformKey: 'spotify', basePlatform: 'spotify',
    snapshotDate: '2025-03-03', scrapedAt: '2025-03-03T06:00:00.000Z',
    snapshot: { monthly_listeners: 250000, followers: 5000, recent_posts: [] },
  });
  const row = getDb().prepare('SELECT monthly_listeners FROM daily_snapshots WHERE account_id = ?').get('acc-s4');
  assert.equal(row.monthly_listeners, 250000);
});
