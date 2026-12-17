'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub the electron module so the store can be loaded outside Electron.
// We point userData at a dedicated temp base so tests don't touch real data.
// ---------------------------------------------------------------------------

const TEST_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-compact-base-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_USER_DATA },
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function cleanDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

/**
 * Build an index object with `count` entries.
 * Entries are stamped with deterministic indexedAt values so sorting is stable.
 */
function buildIndex(count) {
  const { KEY_SEP, INDEX_FORMAT_VERSION } = require('../electron/store/post-index-store');
  const index = { _formatVersion: INDEX_FORMAT_VERSION };
  for (let i = 0; i < count; i++) {
    // Use padded millisecond offset from a base time for a deterministic order
    const ts = new Date(Date.UTC(2020, 0, 1, 0, 0, 0, i)).toISOString();
    const key = `testplatform${KEY_SEP}post${String(i).padStart(8, '0')}`;
    index[key] = { id: `post${i}`, platform: 'testplatform', indexedAt: ts };
  }
  return index;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('>20000 entries are trimmed to MAX_POST_INDEX_ENTRIES after compactPostIndex', async () => {
  const { compactPostIndex, MAX_POST_INDEX_ENTRIES } = require('../electron/store/post-index-store');
  const { dataDir } = require('../electron/store/shared/paths');

  const accountId = 'compact-test-' + Date.now();
  const accountDir = path.join(dataDir, accountId);
  fs.mkdirSync(accountDir, { recursive: true });
  const indexPath = path.join(accountDir, 'post-index.json');

  try {
    const OVER = MAX_POST_INDEX_ENTRIES + 1;
    const index = buildIndex(OVER);
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));

    const result = await compactPostIndex(accountId);
    assert.ok(result.total <= MAX_POST_INDEX_ENTRIES,
      `total should be <= ${MAX_POST_INDEX_ENTRIES}, got ${result.total}`);

    // Verify the file on disk also reflects the compacted count
    const onDisk = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    const postKeys = Object.keys(onDisk).filter(k => k !== '_formatVersion');
    assert.ok(postKeys.length <= MAX_POST_INDEX_ENTRIES,
      `on-disk entries should be <= ${MAX_POST_INDEX_ENTRIES}`);
  } finally {
    cleanDir(accountDir);
  }
});

test('compaction keeps the newest entries by indexedAt', async () => {
  const { compactPostIndex, MAX_POST_INDEX_ENTRIES, KEY_SEP } = require('../electron/store/post-index-store');
  const { dataDir } = require('../electron/store/shared/paths');

  const accountId = 'compact-newest-' + Date.now();
  const accountDir = path.join(dataDir, accountId);
  fs.mkdirSync(accountDir, { recursive: true });
  const indexPath = path.join(accountDir, 'post-index.json');

  try {
    const OVER = MAX_POST_INDEX_ENTRIES + 10;
    const index = buildIndex(OVER);

    // Inject one entry that is clearly the newest (far-future timestamp)
    const newestKey = `testplatform${KEY_SEP}newest-sentinel`;
    index[newestKey] = {
      id: 'newest-sentinel',
      platform: 'testplatform',
      indexedAt: new Date(Date.UTC(9999, 0, 1)).toISOString(),
    };

    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));

    await compactPostIndex(accountId);

    const onDisk = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    assert.ok(Object.prototype.hasOwnProperty.call(onDisk, newestKey),
      'the newest entry should be retained after compaction');
  } finally {
    cleanDir(accountDir);
  }
});

test('compaction on index with <= MAX_POST_INDEX_ENTRIES entries is a no-op', async () => {
  const { compactPostIndex, MAX_POST_INDEX_ENTRIES } = require('../electron/store/post-index-store');
  const { dataDir } = require('../electron/store/shared/paths');

  const accountId = 'compact-noop-' + Date.now();
  const accountDir = path.join(dataDir, accountId);
  fs.mkdirSync(accountDir, { recursive: true });
  const indexPath = path.join(accountDir, 'post-index.json');

  try {
    const UNDER = 5;
    const index = buildIndex(UNDER);
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    // Small sleep to ensure mtime would differ if a rewrite happened
    const statBefore = fs.statSync(indexPath).mtimeMs;

    const result = await compactPostIndex(accountId);
    assert.equal(result.total, UNDER, 'no-op compaction should report original count');

    // File mtime should not have changed (no rewrite triggered)
    const statAfter = fs.statSync(indexPath).mtimeMs;
    assert.equal(statBefore, statAfter, 'file should not be rewritten for small indexes');
  } finally {
    cleanDir(accountDir);
  }
});

test('mergePostsIntoIndex backs up and resets when index file exceeds 50 MB', async () => {
  // We patch fs.statSync to fake a large file size, then verify the backup was created.
  const { dataDir } = require('../electron/store/shared/paths');

  const accountId = 'compact-50mb-' + Date.now();
  const accountDir = path.join(dataDir, accountId);
  fs.mkdirSync(accountDir, { recursive: true });
  const indexPath = path.join(accountDir, 'post-index.json');

  // Write a minimal valid JSON file
  fs.writeFileSync(indexPath, '{"_formatVersion":2}');

  const origStat = fs.statSync.bind(fs);
  fs.statSync = (p, ...rest) => {
    const real = origStat(p, ...rest);
    if (p === indexPath) {
      // Return a plain object that mimics the parts of fs.Stats we need
      return {
        ...real,
        size: 51 * 1024 * 1024,
        isFile: () => real.isFile(),
        isDirectory: () => real.isDirectory(),
        mtime: real.mtime,
        mtimeMs: real.mtimeMs,
      };
    }
    return real;
  };

  // Bust the module cache so the store re-requires fs and sees the patched statSync
  delete require.cache[require.resolve('../electron/store/post-index-store')];

  try {
    const { mergePostsIntoIndex } = require('../electron/store/post-index-store');

    const result = await mergePostsIntoIndex(accountId, 'instagram', [{ id: 'postA', title: 'Hello' }]);
    assert.ok(typeof result.added === 'number', 'merge should complete successfully after reset');
    assert.equal(result.added, 1, 'one post should be added to the fresh index');

    // A backup file should exist in the accountDir
    const files = fs.readdirSync(accountDir);
    const backups = files.filter(f => f.includes('post-index.json.bak-'));
    assert.ok(backups.length >= 1, 'a backup of the oversized index should have been created');
  } finally {
    fs.statSync = origStat;
    delete require.cache[require.resolve('../electron/store/post-index-store')];
    cleanDir(accountDir);
  }
});
