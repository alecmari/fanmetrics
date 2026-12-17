'use strict';

// Iteration 10 (deep audit, storage integrity + error handling):
// `updatePostInIndex` previously had:
//   (a) a silent `catch (e) { return null; }` on a corrupt post-index file
//       — the IPC caller saw no error, the user saw no toast.
//   (b) a v1 → v2 migration that was applied in memory but never persisted,
//       so every subsequent call re-migrated the same v1 file.
// These tests cover both regressions: corrupt index must back up + log,
// v1 index must be persisted as v2 on first read.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The store reaches into electron.app.getPath('userData') at module load
// time. Point it at a fresh per-process tmp dir so each run is isolated.
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'post-index-corrupt-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => tmpRoot } },
};

const { updatePostInIndex, KEY_SEP, INDEX_FORMAT_VERSION } = require('../electron/store/post-index-store');

function _accountDir(accountId) {
  return path.join(tmpRoot, 'analytics-data', accountId);
}

test('updatePostInIndex: corrupt JSON triggers backup + returns null (no silent swallow)', async () => {
  const accountId = 'acct-corrupt';
  const dir = _accountDir(accountId);
  fs.mkdirSync(dir, { recursive: true });
  const indexPath = path.join(dir, 'post-index.json');
  fs.writeFileSync(indexPath, '{ this is not valid json');

  const result = await updatePostInIndex(accountId, `instagram${KEY_SEP}any`, { likes: 1 });
  assert.equal(result, null, 'corrupt index returns null');

  // A backup must exist (matches mergePostsIntoIndex behaviour) so we can
  // diagnose the corruption post-hoc.  _backupCorrupt names backups
  // `${path}.bak-${ts}`.
  const filesAfter = fs.readdirSync(dir);
  const backups = filesAfter.filter((f) => f.startsWith('post-index.json.bak-'));
  assert.ok(backups.length >= 1, 'corrupt index file should be backed up');
});

test('updatePostInIndex: v1 colon-keyed index is migrated AND persisted on first call', async () => {
  const accountId = 'acct-v1-migrate';
  const dir = _accountDir(accountId);
  fs.mkdirSync(dir, { recursive: true });
  const indexPath = path.join(dir, 'post-index.json');

  // v1 index: colon-separated keys, no _formatVersion stamp.
  const v1 = { 'instagram:postA': { id: 'postA', platform: 'instagram', likes: 10 } };
  fs.writeFileSync(indexPath, JSON.stringify(v1));

  const v2Key = `instagram${KEY_SEP}postA`;
  const updated = await updatePostInIndex(accountId, v2Key, { likes: 99 });
  assert.ok(updated, 'update should succeed against the migrated key');
  assert.equal(updated.likes, 99);

  // The on-disk file MUST now be v2 — otherwise the migration repeats on every call.
  const onDisk = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  assert.equal(onDisk._formatVersion, INDEX_FORMAT_VERSION, 'migration must be persisted');
  assert.ok(Object.prototype.hasOwnProperty.call(onDisk, v2Key), 'v2 key should be present after persist');
  assert.equal(onDisk['instagram:postA'], undefined, 'v1 key should be gone after persist');
});
