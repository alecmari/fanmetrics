'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-import-bootstrap-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const bootstrapImport = require('../electron/v2/import/bootstrap-import');
const importState = require('../electron/v2/import/import-state');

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

function _seedAccountsJson(accounts) {
  fs.writeFileSync(
    path.join(TEST_BASE, 'accounts.json'),
    JSON.stringify({ accounts })
  );
}

function _seedAnalyticsFile(accountId, platform, date, snapshot) {
  const dir = path.join(TEST_BASE, 'analytics-data', accountId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${platform}-${date}.json`),
    JSON.stringify(snapshot)
  );
}

function _seedPostIndex(accountId, index) {
  const dir = path.join(TEST_BASE, 'analytics-data', accountId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'post-index.json'), JSON.stringify(index));
}

function _seedComments(accountId, platform, date, snapshot) {
  const dir = path.join(TEST_BASE, 'analytics-data', accountId, 'comments');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${platform}-${date}.json`),
    JSON.stringify(snapshot)
  );
}

function _resetState() {
  const statePath = path.join(TEST_BASE, 'sqlite-import-state.json');
  if (fs.existsSync(statePath)) fs.unlinkSync(statePath);
}

test('bootstrap import: seeds accounts + snapshots + posts from JSON', async () => {
  freshDb();
  _resetState();
  _seedAccountsJson([
    { id: 'imp-a1', name: 'Import Artist', platforms: { instagram: { enabled: true, username: 'imp_ig' } } },
  ]);
  _seedAnalyticsFile('imp-a1', 'instagram', '2025-03-01', {
    scraped_at: '2025-03-01T12:00:00.000Z',
    followers: 1000,
    recent_posts: [],
  });
  _seedPostIndex('imp-a1', {
    'instagram\x00post-abc': { id: 'post-abc', likes: 200, lastRefreshed: '2025-03-01T10:00:00.000Z', indexedAt: '2025-03-01T10:00:00.000Z' },
  });

  bootstrapImport.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  const accountRow = getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('imp-a1');
  assert.ok(accountRow, 'account should be imported');

  const snapshotRow = getDb().prepare('SELECT followers FROM daily_snapshots WHERE account_id = ?').get('imp-a1');
  assert.equal(snapshotRow.followers, 1000, 'snapshot should be imported');

  const postRow = getDb().prepare('SELECT external_post_id FROM posts WHERE account_id = ?').get('imp-a1');
  assert.equal(postRow.external_post_id, 'post-abc', 'post should be imported');

  const metricRow = getDb().prepare('SELECT likes FROM post_metric_points WHERE post_id = (SELECT id FROM posts WHERE account_id = ?)').get('imp-a1');
  assert.equal(metricRow.likes, 200, 'metric point should be imported');
});

test('bootstrap import: idempotent — rerun produces no duplicate rows', async () => {
  freshDb();
  _resetState();
  _seedAccountsJson([
    { id: 'imp-idem', name: 'Idem Account', platforms: { instagram: { enabled: true, username: 'idem_ig' } } },
  ]);
  _seedAnalyticsFile('imp-idem', 'instagram', '2025-03-02', {
    scraped_at: '2025-03-02T08:00:00.000Z',
    followers: 500,
    recent_posts: [],
  });
  _seedPostIndex('imp-idem', {
    'instagram\x00p1': { id: 'p1', likes: 50, lastRefreshed: '2025-03-02T08:00:00.000Z', indexedAt: '2025-03-02T08:00:00.000Z' },
  });

  // Force re-run (clear state so it processes again)
  bootstrapImport.init(TEST_BASE);
  _resetState();
  importState.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  _resetState();
  importState.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  const snapshots = getDb().prepare('SELECT * FROM daily_snapshots WHERE account_id = ?').all('imp-idem');
  assert.equal(snapshots.length, 1, 'no duplicate snapshots on rerun');

  const posts = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('imp-idem');
  assert.equal(posts.length, 1, 'no duplicate posts on rerun');

  const metrics = getDb().prepare('SELECT * FROM post_metric_points WHERE post_id = (SELECT id FROM posts WHERE account_id = ?)').all('imp-idem');
  assert.equal(metrics.length, 1, 'no duplicate metric points on rerun');
});

test('bootstrap import: new account added — first 2 complete, 3rd imported on next run', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);

  // First run: 2 accounts
  _seedAccountsJson([
    { id: 'imp-b1', name: 'B1', platforms: { instagram: { enabled: true, username: 'b1' } } },
    { id: 'imp-b2', name: 'B2', platforms: { tiktok: { enabled: true, username: 'b2' } } },
  ]);
  bootstrapImport.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  const statusesAfterFirst = importState.getAllAccountStatuses();
  assert.equal(statusesAfterFirst['imp-b1']?.status, 'complete');
  assert.equal(statusesAfterFirst['imp-b2']?.status, 'complete');

  // Second run: add 3rd account, update accounts.json
  _seedAccountsJson([
    { id: 'imp-b1', name: 'B1', platforms: { instagram: { enabled: true, username: 'b1' } } },
    { id: 'imp-b2', name: 'B2', platforms: { tiktok: { enabled: true, username: 'b2' } } },
    { id: 'imp-b3', name: 'B3', platforms: { youtube: { enabled: true, username: 'b3' } } },
  ]);
  await bootstrapImport.runBootstrapImport();

  const statusesAfterSecond = importState.getAllAccountStatuses();
  assert.equal(statusesAfterSecond['imp-b3']?.status, 'complete', '3rd account should be imported on 2nd run');

  const b3Row = getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('imp-b3');
  assert.ok(b3Row, '3rd account row should exist in SQLite');
});

test('bootstrap import: comments imported and linked to posts', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);

  _seedAccountsJson([
    { id: 'imp-c1', name: 'Comments Import', platforms: { instagram: { enabled: true, username: 'ci' } } },
  ]);
  _seedPostIndex('imp-c1', {
    'instagram\x00shortcode-x': { id: 'shortcode-x', likes: 10, lastRefreshed: '2025-03-01T09:00:00.000Z', indexedAt: '2025-03-01T09:00:00.000Z' },
  });
  _seedComments('imp-c1', 'instagram', '2025-03-01', {
    saved_at: '2025-03-01T12:00:00.000Z',
    posts: [
      { shortcode: 'shortcode-x', id: 'shortcode-x', comments: [
        { id: 'cmt1', user: 'user_a', text: 'Nice' },
        { id: 'cmt2', user: 'user_b', text: 'Fire' },
      ]},
    ],
  });

  bootstrapImport.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  const commentRows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('imp-c1');
  assert.equal(commentRows.length, 2, 'both comments should be imported');

  const postRow = getDb().prepare('SELECT id FROM posts WHERE external_post_id = ?').get('shortcode-x');
  assert.ok(postRow, 'post should be imported');
  const linked = commentRows.filter(r => r.post_id === postRow.id);
  assert.equal(linked.length, 2, 'comments should be linked to post');
});
