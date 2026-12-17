'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-import-accounts-only-'));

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

function _resetState() {
  const statePath = path.join(TEST_BASE, 'sqlite-import-state.json');
  if (fs.existsSync(statePath)) fs.unlinkSync(statePath);
}

test('accounts-only import: accounts.json present, no analytics-data dir — accounts rows created, no snapshot error', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);

  // Write accounts.json but do NOT create analytics-data
  fs.writeFileSync(
    path.join(TEST_BASE, 'accounts.json'),
    JSON.stringify({
      accounts: [
        {
          id: 'ao-1',
          name: 'No Scrapes Yet',
          platforms: { instagram: { enabled: true, username: 'nodata' } },
        },
        {
          id: 'ao-2',
          name: 'Another Fresh',
          platforms: { tiktok: { enabled: true, username: 'tt_fresh' } },
        },
      ],
    })
  );

  bootstrapImport.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  // Accounts rows should exist
  const a1 = getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('ao-1');
  const a2 = getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('ao-2');
  assert.ok(a1, 'first account should be in SQLite');
  assert.ok(a2, 'second account should be in SQLite');

  // Platform rows should exist
  const p1 = getDb().prepare('SELECT platform_key FROM account_platforms WHERE account_id = ?').get('ao-1');
  assert.equal(p1.platform_key, 'instagram');
  const p2 = getDb().prepare('SELECT platform_key FROM account_platforms WHERE account_id = ?').get('ao-2');
  assert.equal(p2.platform_key, 'tiktok');

  // No snapshots or posts should exist (analytics-data absent)
  const snapshots = getDb().prepare('SELECT COUNT(*) as n FROM daily_snapshots').get();
  assert.equal(snapshots.n, 0, 'no snapshots without analytics-data');
  const posts = getDb().prepare('SELECT COUNT(*) as n FROM posts').get();
  assert.equal(posts.n, 0, 'no posts without analytics-data');
  const comments = getDb().prepare('SELECT COUNT(*) as n FROM comments').get();
  assert.equal(comments.n, 0, 'no comments without analytics-data');

  // Import state should mark both accounts complete
  const statuses = importState.getAllAccountStatuses();
  assert.equal(statuses['ao-1']?.status, 'complete');
  assert.equal(statuses['ao-2']?.status, 'complete');
});

test('accounts-only import: subsequent run with analytics-data present imports snapshots', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);

  fs.writeFileSync(
    path.join(TEST_BASE, 'accounts.json'),
    JSON.stringify({
      accounts: [
        { id: 'ao-3', name: 'Late Data', platforms: { instagram: { enabled: true, username: 'late' } } },
      ],
    })
  );

  // First pass: no analytics-data
  bootstrapImport.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  const firstStatus = importState.getAccountStatus('ao-3');
  assert.equal(firstStatus.status, 'complete', 'account marked complete after accounts-only run');

  // Now add analytics-data and reset state to force reimport
  const dir = path.join(TEST_BASE, 'analytics-data', 'ao-3');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'instagram-2025-04-01.json'), JSON.stringify({
    scraped_at: '2025-04-01T10:00:00.000Z',
    followers: 999,
    recent_posts: [],
  }));

  _resetState();
  importState.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  const snapshotRow = getDb().prepare('SELECT followers FROM daily_snapshots WHERE account_id = ?').get('ao-3');
  assert.equal(snapshotRow.followers, 999, 'snapshot imported after analytics-data added');
});
