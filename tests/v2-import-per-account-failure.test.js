'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-import-per-acct-'));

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

test('per-account failure: corrupt post-index does not abort good account', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);

  // Good account with valid post index
  const goodDir = path.join(TEST_BASE, 'analytics-data', 'paf-good');
  fs.mkdirSync(goodDir, { recursive: true });
  fs.writeFileSync(path.join(goodDir, 'post-index.json'), JSON.stringify({
    'instagram\x00good-post': { id: 'good-post', likes: 100, lastRefreshed: '2025-03-01T10:00:00.000Z', indexedAt: '2025-03-01T10:00:00.000Z' },
  }));

  // Bad account with corrupt post index
  const badDir = path.join(TEST_BASE, 'analytics-data', 'paf-bad');
  fs.mkdirSync(badDir, { recursive: true });
  fs.writeFileSync(path.join(badDir, 'post-index.json'), 'NOT VALID JSON {{{');

  fs.writeFileSync(
    path.join(TEST_BASE, 'accounts.json'),
    JSON.stringify({
      accounts: [
        { id: 'paf-good', name: 'Good Account', platforms: { instagram: { enabled: true, username: 'good' } } },
        { id: 'paf-bad', name: 'Bad Account', platforms: { instagram: { enabled: true, username: 'bad' } } },
      ],
    })
  );

  bootstrapImport.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  // Good account should succeed
  const goodStatus = importState.getAccountStatus('paf-good');
  assert.equal(goodStatus.status, 'complete', 'good account should be marked complete');

  // Good account posts should exist
  const goodPost = getDb().prepare('SELECT id FROM posts WHERE account_id = ?').get('paf-good');
  assert.ok(goodPost, 'good account post should be imported');

  // Bad account should be marked 'failed' so next boot retries it
  const badStatus = importState.getAccountStatus('paf-bad');
  assert.equal(badStatus.status, 'failed', 'bad account should be marked failed when post-index is corrupt');

  // Accounts-level import still ran first, so the account row exists even though data import failed
  const badAcctRow = getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('paf-bad');
  assert.ok(badAcctRow, 'bad account row should still be inserted (accounts import ran first)');
});

test('per-account failure: failed account retried on next boot', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);

  // Seed accounts.json
  fs.writeFileSync(
    path.join(TEST_BASE, 'accounts.json'),
    JSON.stringify({
      accounts: [
        { id: 'paf-retry', name: 'Retry Me', platforms: { instagram: { enabled: true, username: 'retry' } } },
      ],
    })
  );

  // Manually mark account as failed in state
  importState.markAccountFailed('paf-retry', 'simulated failure');

  bootstrapImport.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  // Account should now be complete after retry
  const status = importState.getAccountStatus('paf-retry');
  assert.equal(status.status, 'complete', 'failed account should be retried and completed');
});

test('per-account failure: complete accounts are skipped on rerun', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);

  const dir = path.join(TEST_BASE, 'analytics-data', 'paf-skip');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'instagram-2025-01-01.json'), JSON.stringify({
    scraped_at: '2025-01-01T00:00:00.000Z',
    followers: 777,
    recent_posts: [],
  }));

  fs.writeFileSync(
    path.join(TEST_BASE, 'accounts.json'),
    JSON.stringify({
      accounts: [
        { id: 'paf-skip', name: 'Skip Me', platforms: { instagram: { enabled: true, username: 'skip' } } },
      ],
    })
  );

  bootstrapImport.init(TEST_BASE);
  await bootstrapImport.runBootstrapImport();

  // Manually update the snapshot to verify no overwrite on second run
  getDb().prepare('UPDATE daily_snapshots SET followers = 999 WHERE account_id = ?').run('paf-skip');

  // Second run — should skip because account is 'complete'
  await bootstrapImport.runBootstrapImport();

  const snapshotRow = getDb().prepare('SELECT followers FROM daily_snapshots WHERE account_id = ?').get('paf-skip');
  assert.equal(snapshotRow.followers, 999, 'snapshot should not be overwritten — account was skipped');
});
