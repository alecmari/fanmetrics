'use strict';

// Hardening H1 — import abort on onBeforeReplace throw (pre-fix RED test).
//
// BUG: importWorkspace swallows throws from opts.onBeforeReplace at line ~515
// (try/catch with only a log.warn). The intent of onBeforeReplace is to let
// callers close the SQLite handle and flush stores BEFORE the destructive clear.
// If that hook throws (e.g. DB close failed), the import MUST abort so the
// workspace is never left in an indeterminate half-cleared state.
//
// Current behaviour:  the throw is caught+logged, import proceeds → workspace replaced.
// Required behaviour: the throw propagates out of importWorkspace → workspace unchanged.
//
// EXPECTED: test FAILS against current code (no throw + destination replaced).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Silence electron-log.
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) { /* ok */ }

const { exportWorkspace, importWorkspace } = require('../electron/workspace-transfer');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'h1-import-abort-'));
function mkTmp(label) {
  return fs.mkdtempSync(path.join(TMP_ROOT, `${label}-`));
}

// Seed a minimal valid workspace — enough for exportWorkspace to produce a
// valid bundle accepted by inspectBundle. Includes a non-empty
// fanmetrics.sqlite placeholder (mirrors tests/workspace-transfer.test.js
// and tests/workspace-transfer-missing-db.test.js): IMP-1 hardening now makes
// exportWorkspace refuse (typed E_EXPORT_MISSING_DB) when the source has no
// readable, non-empty DB, so this fixture must carry one for the export in
// this test to succeed and reach its actual subject (the onBeforeReplace abort).
function seedMinimalWorkspace(userData) {
  fs.writeFileSync(
    path.join(userData, 'accounts.json'),
    JSON.stringify({ accounts: [{ id: 'acct-src', name: 'Source', platforms: {} }], revision: 1 }),
  );
  fs.writeFileSync(
    path.join(userData, 'tombstones.json'),
    JSON.stringify({ accountIds: [], updatedAt: 0 }),
  );
  fs.writeFileSync(
    path.join(userData, 'fanmetrics.sqlite'),
    Buffer.from('H1-FIXTURE-SQLITE-CONTENTS', 'utf8'),
  );
  // Minimal analytics-data so the bundle has a transferable directory section.
  const adDir = path.join(userData, 'analytics-data', 'acct-src');
  fs.mkdirSync(adDir, { recursive: true });
  fs.writeFileSync(
    path.join(adDir, 'instagram-2026-06-07.json'),
    JSON.stringify({ scraped_at: '2026-06-07T00:00:00Z', followers: 42, recent_posts: [] }),
  );
}

process.on('exit', () => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// Test (d) — onBeforeReplace throw must abort the import, destination unchanged
// ---------------------------------------------------------------------------

test('import(d) — onBeforeReplace throw must abort and leave the destination unchanged', () => {
  // 1. Build a valid export bundle from a source workspace.
  const src = mkTmp('src');
  seedMinimalWorkspace(src);
  const bundleDir = mkTmp('bundle');
  const zipPath = path.join(bundleDir, 'transfer.zip');
  exportWorkspace(src, zipPath);

  // 2. Seed a destination with DIFFERENT content (sentinel).
  const dest = mkTmp('dest');
  const sentinelAccounts = {
    accounts: [{ id: 'dest-acct', name: 'Destination Artist', platforms: {} }],
    revision: 99,
  };
  fs.writeFileSync(
    path.join(dest, 'accounts.json'),
    JSON.stringify(sentinelAccounts),
  );
  fs.writeFileSync(
    path.join(dest, 'tombstones.json'),
    JSON.stringify({ accountIds: ['dest-tombstone'], updatedAt: 1 }),
  );
  const destDataDir = path.join(dest, 'analytics-data', 'dest-acct');
  fs.mkdirSync(destDataDir, { recursive: true });
  const sentinelAnalyticsPath = path.join(destDataDir, 'instagram-2026-01-01.json');
  fs.writeFileSync(sentinelAnalyticsPath, JSON.stringify({ scraped_at: '2026-01-01T00:00:00Z', followers: 999 }));

  // 3. Attempt import with an onBeforeReplace hook that throws (simulates DB close failure).
  let threwFromImport = false;
  try {
    importWorkspace(zipPath, dest, {
      onBeforeReplace: () => { throw new Error('db close failed — cannot proceed'); },
    });
  } catch (err) {
    threwFromImport = true;
  }

  // ----- Assertions (SHOULD FAIL on current code) -----

  // 3a. importWorkspace MUST throw when onBeforeReplace throws.
  // Pre-fix: the throw is swallowed → threwFromImport remains false → FAILS.
  assert.equal(
    threwFromImport,
    true,
    'importWorkspace must throw when onBeforeReplace throws (currently swallows the error)',
  );

  // 3b. The destination's accounts.json must still contain the sentinel content
  //     (the workspace must be UNCHANGED — no destructive clear happened).
  // Pre-fix: the import proceeds after swallowing → accounts.json replaced → FAILS.
  const destAccountsRaw = (() => {
    try { return fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'); }
    catch (_) { return null; }
  })();
  assert.ok(
    destAccountsRaw !== null,
    'accounts.json must still exist at destination after aborted import',
  );
  const destAccounts = JSON.parse(destAccountsRaw);
  assert.equal(
    destAccounts.accounts[0].id,
    'dest-acct',
    'destination accounts.json must still contain the original sentinel account (workspace was modified)',
  );

  // 3c. Sentinel analytics file must still exist.
  assert.equal(
    fs.existsSync(sentinelAnalyticsPath),
    true,
    'destination analytics file must still exist after aborted import (workspace was cleared)',
  );
});
