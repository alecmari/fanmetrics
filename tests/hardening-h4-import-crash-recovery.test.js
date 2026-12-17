'use strict';

/**
 * H4 Import-crash atomicity tests.
 *
 * T1 — mid-extract throw still rolls back (Stage-6 invariant, must pass pre+post)
 * T2 — boot recovery from a KILL-simulated half-wiped workspace (RED pre-fix, GREEN post-fix)
 * T3 — no marker file → recoverInterruptedImport is a no-op
 * T4 — successful import leaves no marker/rollback residue
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Stub electron-log noise.
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* ok */ }

const workspaceTransfer = require('../electron/workspace-transfer');
const {
  exportWorkspace,
  importWorkspace,
  inspectBundle,
  buildSafetyBackup,
} = workspaceTransfer;

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'h4-crash-recovery-'));

function mkTmp(name) {
  return fs.mkdtempSync(path.join(TMP_ROOT, `${name}-`));
}

// Seed a minimal OLD workspace with a sentinel accounts.json for rollback assertions.
function seedOldWorkspace(userData, label) {
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    apifyToken: '',
    youtubeApiKey: '',
    uiTheme: 'dark',
    autoScrapeEnabled: false,
  }, null, 2));
  fs.writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({
    accounts: [
      { id: `old-sentinel-${label}`, name: `Old Sentinel ${label}`, platforms: {} },
    ],
    revision: 1,
    _sentinel: label,
  }, null, 2));
  fs.writeFileSync(path.join(userData, 'tombstones.json'), JSON.stringify({ accountIds: [], updatedAt: 0 }));
  fs.writeFileSync(path.join(userData, 'fanmetrics.sqlite'), Buffer.from(`SQLITE-OLD-${label}`, 'utf8'));
  fs.writeFileSync(path.join(userData, 'sqlite-import-state.json'), JSON.stringify({ _sentinel: label }));
  const ad = path.join(userData, 'analytics-data', `old-${label}`);
  fs.mkdirSync(ad, { recursive: true });
  fs.writeFileSync(path.join(ad, 'instagram-history.json'), JSON.stringify([{ _sentinel: label }]));
}

// Seed a NEW source workspace that will be imported over the OLD dest.
function seedNewWorkspace(userData, label) {
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    apifyToken: 'secret-new',
    youtubeApiKey: 'secret-new-yt',
    uiTheme: 'light',
    autoScrapeEnabled: true,
  }, null, 2));
  fs.writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({
    accounts: [
      { id: `new-sentinel-${label}`, name: `New Sentinel ${label}`, platforms: {} },
    ],
    revision: 10,
    _sentinel: label,
  }, null, 2));
  fs.writeFileSync(path.join(userData, 'tombstones.json'), JSON.stringify({ accountIds: [], updatedAt: 0 }));
  fs.writeFileSync(path.join(userData, 'fanmetrics.sqlite'), Buffer.from(`SQLITE-NEW-${label}`, 'utf8'));
  fs.writeFileSync(path.join(userData, 'sqlite-import-state.json'), JSON.stringify({ _sentinel: label }));
  const ad = path.join(userData, 'analytics-data', `new-${label}`);
  fs.mkdirSync(ad, { recursive: true });
  fs.writeFileSync(path.join(ad, 'instagram-history.json'), JSON.stringify([{ _sentinel: label }]));
}

// ---------------------------------------------------------------------------
// T1 — throw mid-extract still rolls back to OLD (Stage-6 characterization)
// Must PASS before AND after the H4 fix.
// ---------------------------------------------------------------------------
test('T1: mid-extract throw rolls back workspace to OLD state (Stage-6 invariant)', () => {
  const src = mkTmp('t1-src');
  seedNewWorkspace(src, 't1');
  const bundlePath = path.join(mkTmp('t1-bundle'), 'new.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('t1-dest');
  seedOldWorkspace(dest, 't1');

  const accountsBefore = fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8');
  const sqliteBefore = fs.readFileSync(path.join(dest, 'fanmetrics.sqlite'), 'utf8');

  // Simulate a crash AFTER the destructive clear, mid-import.
  let threw = false;
  try {
    importWorkspace(bundlePath, dest, {
      onAfterClear: () => { throw new Error('boom'); },
    });
  } catch (err) {
    threw = true;
    assert.match(err.message, /rolled back/, 'error must say rolled back');
  }
  assert.equal(threw, true, 'importWorkspace must throw on mid-extract failure');

  // Workspace must be restored verbatim to the OLD state.
  assert.ok(fs.existsSync(path.join(dest, 'accounts.json')), 'accounts.json must exist after rollback');
  assert.equal(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'), accountsBefore, 'accounts.json must be restored verbatim');
  assert.equal(fs.readFileSync(path.join(dest, 'fanmetrics.sqlite'), 'utf8'), sqliteBefore, 'sqlite must be restored verbatim');
  const accts = JSON.parse(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'));
  assert.ok(accts.accounts.some((a) => a.id === 'old-sentinel-t1'), 'old sentinel account must be restored');
  assert.ok(!accts.accounts.some((a) => a.id === 'new-sentinel-t1'), 'new sentinel account must NOT be present after rollback');

  // H4: the marker file must be gone after a HANDLED throw (rollback succeeded in catch).
  assert.ok(!fs.existsSync(path.join(dest, '.import-in-progress.json')), '.import-in-progress.json must be cleaned up after handled rollback');
});

// ---------------------------------------------------------------------------
// T2 — KILL recovery: recoverInterruptedImport restores the OLD workspace
// RED pre-fix (function does not exist) → GREEN post-fix.
// ---------------------------------------------------------------------------
test('T2: recoverInterruptedImport restores OLD workspace from rollback zip after a simulated KILL', () => {
  // recoverInterruptedImport must be exported from workspace-transfer.
  // Pre-fix this property is undefined → test fails → RED.
  const recoverInterruptedImport = workspaceTransfer.recoverInterruptedImport;
  assert.ok(typeof recoverInterruptedImport === 'function',
    'recoverInterruptedImport must be exported from workspace-transfer');

  const dest = mkTmp('t2-dest');
  seedOldWorkspace(dest, 't2');

  // Capture the OLD accounts.json before we damage the workspace.
  const accountsBefore = fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8');

  // Build a valid rollback zip of the OLD workspace, stored inside dest (durable).
  const rollbackPath = path.join(dest, '.import-rollback.zip');
  buildSafetyBackup(dest, rollbackPath);

  // Write the marker (simulating what importWorkspace writes before the destructive clear).
  fs.writeFileSync(
    path.join(dest, '.import-in-progress.json'),
    JSON.stringify({ rollbackPath, startedAt: Date.now() }),
  );

  // Simulate a KILL mid-extract: damage the dest to look half-wiped.
  fs.rmSync(path.join(dest, 'accounts.json'));
  // Also remove the analytics-data to mimic partial clear.
  fs.rmSync(path.join(dest, 'analytics-data'), { recursive: true, force: true });

  // Now boot recovery runs.
  const result = recoverInterruptedImport(dest);
  assert.equal(result.recovered, true, 'recoverInterruptedImport must return { recovered: true }');

  // Workspace restored to the OLD state.
  assert.ok(fs.existsSync(path.join(dest, 'accounts.json')), 'accounts.json must be restored');
  assert.equal(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'), accountsBefore, 'accounts.json must match old state verbatim');
  const accts = JSON.parse(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'));
  assert.ok(accts.accounts.some((a) => a.id === 'old-sentinel-t2'), 'old sentinel account must be restored');

  // Marker and rollback zip must be gone after successful recovery.
  assert.ok(!fs.existsSync(path.join(dest, '.import-in-progress.json')), 'marker must be removed after recovery');
  assert.ok(!fs.existsSync(rollbackPath), 'rollback zip must be removed after recovery');
});

// ---------------------------------------------------------------------------
// T3 — no marker → recoverInterruptedImport is a no-op
// ---------------------------------------------------------------------------
test('T3: recoverInterruptedImport is a no-op when no marker file exists', () => {
  const recoverInterruptedImport = workspaceTransfer.recoverInterruptedImport;
  assert.ok(typeof recoverInterruptedImport === 'function',
    'recoverInterruptedImport must be exported from workspace-transfer');

  const dest = mkTmp('t3-dest');
  seedOldWorkspace(dest, 't3');

  // Marker must not exist.
  assert.ok(!fs.existsSync(path.join(dest, '.import-in-progress.json')));

  const result = recoverInterruptedImport(dest);
  assert.equal(result.recovered, false, 'must return { recovered: false }');
  assert.equal(result.reason, 'no-marker', 'reason must be "no-marker"');

  // Workspace untouched.
  const accts = JSON.parse(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'));
  assert.ok(accts.accounts.some((a) => a.id === 'old-sentinel-t3'), 'workspace must be untouched');
});

// ---------------------------------------------------------------------------
// T4 — successful import leaves NO marker or rollback residue
// ---------------------------------------------------------------------------
test('T4: successful import leaves no .import-in-progress.json and no .import-rollback.zip', () => {
  const src = mkTmp('t4-src');
  seedNewWorkspace(src, 't4');
  const bundlePath = path.join(mkTmp('t4-bundle'), 'new.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('t4-dest');
  seedOldWorkspace(dest, 't4');

  const result = importWorkspace(bundlePath, dest);
  assert.equal(result.ok, true, 'import must succeed');

  // Dest has the NEW content.
  const accts = JSON.parse(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'));
  assert.ok(accts.accounts.some((a) => a.id === 'new-sentinel-t4'), 'new sentinel account must be in dest');
  assert.ok(!accts.accounts.some((a) => a.id === 'old-sentinel-t4'), 'old sentinel account must be gone');

  // No residual dotfiles from the import protocol.
  assert.ok(!fs.existsSync(path.join(dest, '.import-in-progress.json')), 'no marker file on success');
  assert.ok(!fs.existsSync(path.join(dest, '.import-rollback.zip')), 'no rollback zip on success');
});

process.on('exit', () => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {}
});
