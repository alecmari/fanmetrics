'use strict';

// S1 / ONB-9 — the bootstrap importer must not trust sqlite-import-state.json's
// 'complete' marker on its own. A workspace-transfer import that landed a
// partial/db-less bundle, or a sqlite file replaced by hand while the state
// file survived, can leave every account marked 'complete' against a database
// that has never actually seen them — and since the caller SKIPS ENTIRELY once
// every account looks complete, that used to mean the DB stayed permanently
// empty forever (nothing would ever trigger a re-import).
//
// The fix grounds the 'complete' marker against a cheap row check on the
// canonical `accounts` table before trusting it. These tests exercise the
// REAL runBootstrapImport() / real SQLite — not a stand-in — so a state file
// that lies about completion is caught the same way it would be in production.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-import-bootstrap-ground-truth-'));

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
  return bootstrap(path.join(TEST_BASE, `ground-truth-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function _seedAccountsJson(accounts) {
  fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({ accounts }));
}

function _resetState() {
  const statePath = path.join(TEST_BASE, 'sqlite-import-state.json');
  if (fs.existsSync(statePath)) fs.unlinkSync(statePath);
}

// Write a sqlite-import-state.json that claims an account is complete WITHOUT
// ever having run a real import — this is the exact shape a db-less
// workspace-transfer bundle (or a hand-replaced sqlite file) would leave
// behind: a state file that is ahead of what the DB actually contains.
function _fakeCompleteMarker(accountId) {
  fs.writeFileSync(path.join(TEST_BASE, 'sqlite-import-state.json'), JSON.stringify({
    bootstrap_started_at: '2026-01-01T00:00:00Z',
    accounts: {
      [accountId]: {
        status: 'complete',
        last_attempt_at: '2026-01-01T00:00:00Z',
        counts: { snapshots: 12, posts: 4, comments: 9 },
      },
    },
  }, null, 2));
}

test('_accountRowPresent: false for a nonexistent account, true after a real upsert', () => {
  const db = freshDb();
  assert.equal(bootstrapImport._accountRowPresent(db, 'ghost-account'), false);
  db.prepare(`
    INSERT INTO accounts (id, name, revision, created_at, updated_at)
    VALUES (?, ?, 0, ?, ?)
  `).run('present-account', 'Present', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  assert.equal(bootstrapImport._accountRowPresent(db, 'present-account'), true);
});

test('ONB-9: a complete-marked state file with an EMPTY DB re-imports instead of staying empty forever', async () => {
  const db = freshDb();
  _resetState();
  importState.init(TEST_BASE);
  bootstrapImport.init(TEST_BASE);

  _seedAccountsJson([
    { id: 'onb9-ghost', name: 'Ghost Complete', platforms: { instagram: { enabled: true, username: 'onb9' } } },
  ]);

  // The state file says "done" — but the accounts table has never seen this
  // account (simulating a db-less/partial workspace-transfer import that
  // still carried the old sqlite-import-state.json forward).
  _fakeCompleteMarker('onb9-ghost');
  assert.equal(bootstrapImport._accountRowPresent(db, 'onb9-ghost'), false, 'precondition: DB has no row for this account yet');

  await bootstrapImport.runBootstrapImport();

  // The OLD behaviour would have hit "pending.length === 0 && accounts.length
  // > 0" and returned immediately without ever calling importAccounts — this
  // assertion is exactly what that bug would fail.
  const accountRow = getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('onb9-ghost');
  assert.ok(accountRow, 'account must be imported despite the stale complete marker — DB is the ground truth');
});

test('ONB-9: a complete-marked state file with a REAL row present is still skipped (no wasted re-import)', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);
  bootstrapImport.init(TEST_BASE);

  _seedAccountsJson([
    { id: 'onb9-real', name: 'Really Complete', platforms: { instagram: { enabled: true, username: 'onb9r' } } },
  ]);

  // First run performs the real import and marks it complete legitimately.
  await bootstrapImport.runBootstrapImport();
  const statuses = importState.getAllAccountStatuses();
  assert.equal(statuses['onb9-real']?.status, 'complete');
  assert.equal(bootstrapImport._accountRowPresent(getDb(), 'onb9-real'), true);

  // Second run: the row genuinely exists, so this must hit the "all accounts
  // up to date" skip path and not re-run per-account import work.
  const before = importState.getAccountStatus('onb9-real').last_attempt_at;
  await new Promise((r) => setTimeout(r, 5));
  await bootstrapImport.runBootstrapImport();
  const after = importState.getAccountStatus('onb9-real').last_attempt_at;
  assert.equal(after, before, 'a genuinely complete account must not be re-imported on a normal rerun');
});

test('ONB-9: mixed roster — the ghost-complete account re-imports, the real-complete account is left alone', async () => {
  freshDb();
  _resetState();
  importState.init(TEST_BASE);
  bootstrapImport.init(TEST_BASE);

  _seedAccountsJson([
    { id: 'onb9-mix-real', name: 'Mix Real', platforms: { instagram: { enabled: true, username: 'mr' } } },
  ]);
  await bootstrapImport.runBootstrapImport();
  assert.equal(importState.getAllAccountStatuses()['onb9-mix-real']?.status, 'complete');

  // Add a second account whose state file entry is a lie (complete, but no
  // DB row — as if it arrived via a bad workspace-transfer merge).
  _seedAccountsJson([
    { id: 'onb9-mix-real', name: 'Mix Real', platforms: { instagram: { enabled: true, username: 'mr' } } },
    { id: 'onb9-mix-ghost', name: 'Mix Ghost', platforms: { tiktok: { enabled: true, username: 'mg' } } },
  ]);
  const state = JSON.parse(fs.readFileSync(path.join(TEST_BASE, 'sqlite-import-state.json'), 'utf8'));
  state.accounts['onb9-mix-ghost'] = { status: 'complete', last_attempt_at: '2026-01-01T00:00:00Z', counts: {} };
  fs.writeFileSync(path.join(TEST_BASE, 'sqlite-import-state.json'), JSON.stringify(state, null, 2));

  await bootstrapImport.runBootstrapImport();

  const ghostRow = getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('onb9-mix-ghost');
  assert.ok(ghostRow, 'the falsely-complete account must be re-imported');
  const realRow = getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('onb9-mix-real');
  assert.ok(realRow, 'the genuinely-complete account must remain present');
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
});
