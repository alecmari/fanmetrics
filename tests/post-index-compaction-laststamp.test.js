'use strict';

// Area (d) store compaction + pins audit fix.
//
// `_compactInMemory` / `compactPostIndex` sort the index by
// `indexedAt || lastSeen || ''` (newest first) and keep the
// MAX_POST_INDEX_ENTRIES highest-ranked entries. The fix under test:
// legacy/migrated entries that were written before the `indexedAt` stamp
// existed carry ONLY a `lastSeen`. The sort must fall back to `lastSeen`
// for those entries so a recently-seen-but-unstamped post is NOT evicted
// ahead of a genuinely-older stamped one.
//
// These tests seed post-index.json on disk directly, call compactPostIndex,
// and inspect the resulting file:
//   1. recent unstamped (lastSeen-only) entries are RETAINED while
//      genuinely-older stamped (indexedAt) entries are evicted.
//   2. control: when every entry has indexedAt, the newest survive and the
//      oldest are evicted, exactly as before.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub the electron module so the store can be loaded outside Electron.
// paths.js reads app.getPath('userData') at module-load time; point it at a
// dedicated temp base so tests don't touch real data. (Matches the harness in
// tests/post-index-compaction.test.js + tests/post-index-corrupt-recovery.test.js.)
// ---------------------------------------------------------------------------

const TEST_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-compact-laststamp-'));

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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('compaction retains recent lastSeen-only entries and evicts genuinely-older indexedAt entries', async () => {
  const { compactPostIndex, MAX_POST_INDEX_ENTRIES, KEY_SEP, INDEX_FORMAT_VERSION } =
    require('../electron/store/post-index-store');
  const { dataDir } = require('../electron/store/shared/paths');

  const accountId = 'compact-laststamp-' + Date.now();
  const accountDir = path.join(dataDir, accountId);
  fs.mkdirSync(accountDir, { recursive: true });
  const indexPath = path.join(accountDir, 'post-index.json');

  // Keys for the entries whose fate we assert on.
  const RECENT_UNSTAMPED = [
    `testplatform${KEY_SEP}recent-lastseen-A`,
    `testplatform${KEY_SEP}recent-lastseen-B`,
  ];
  const OLDER_STAMPED = [
    `testplatform${KEY_SEP}older-indexed-A`,
    `testplatform${KEY_SEP}older-indexed-B`,
    `testplatform${KEY_SEP}older-indexed-C`,
  ];

  try {
    const index = { _formatVersion: INDEX_FORMAT_VERSION };

    // Filler: (MAX - 2) entries stamped in a MID range (2020). These survive.
    const FILLER = MAX_POST_INDEX_ENTRIES - RECENT_UNSTAMPED.length;
    for (let i = 0; i < FILLER; i++) {
      const ts = new Date(Date.UTC(2020, 0, 1, 0, 0, 0, i)).toISOString();
      const key = `testplatform${KEY_SEP}filler${String(i).padStart(8, '0')}`;
      index[key] = { id: `filler${i}`, platform: 'testplatform', indexedAt: ts };
    }

    // Recent, UNSTAMPED entries: only `lastSeen`, NO `indexedAt`. These are
    // newer (2025) than every filler entry, simulating legacy/migrated posts
    // that were recently re-seen. The fix must keep these.
    for (let i = 0; i < RECENT_UNSTAMPED.length; i++) {
      index[RECENT_UNSTAMPED[i]] = {
        id: `recent-lastseen-${i}`,
        platform: 'testplatform',
        // NOTE: deliberately no `indexedAt`
        lastSeen: new Date(Date.UTC(2025, 0, 1, 0, 0, 0, i)).toISOString(),
      };
    }

    // Genuinely OLDER, stamped entries: have `indexedAt` (2010), older than
    // all filler and recent entries. These must be evicted.
    for (let i = 0; i < OLDER_STAMPED.length; i++) {
      index[OLDER_STAMPED[i]] = {
        id: `older-indexed-${i}`,
        platform: 'testplatform',
        indexedAt: new Date(Date.UTC(2010, 0, 1, 0, 0, 0, i)).toISOString(),
      };
    }

    // Total = (MAX - 2) + 2 + 3 = MAX + 3 → over the limit, so compaction runs.
    const totalSeeded = Object.keys(index).filter(k => k !== '_formatVersion').length;
    assert.equal(totalSeeded, MAX_POST_INDEX_ENTRIES + OLDER_STAMPED.length,
      'sanity: seeded index must be over MAX so compaction is triggered');

    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));

    const result = await compactPostIndex(accountId);
    assert.equal(result.total, MAX_POST_INDEX_ENTRIES,
      'compaction should trim down to exactly MAX_POST_INDEX_ENTRIES');

    const onDisk = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    const postKeys = Object.keys(onDisk).filter(k => k !== '_formatVersion');
    assert.equal(postKeys.length, MAX_POST_INDEX_ENTRIES,
      'on-disk entry count should equal MAX_POST_INDEX_ENTRIES');

    // The fix: recent lastSeen-only entries are retained because the sort
    // falls back to lastSeen rather than treating missing indexedAt as oldest.
    for (const key of RECENT_UNSTAMPED) {
      assert.ok(Object.prototype.hasOwnProperty.call(onDisk, key),
        `recent lastSeen-only entry ${JSON.stringify(key)} must be retained`);
      // And it should still be unstamped — compaction must not synthesize indexedAt.
      assert.equal(onDisk[key].indexedAt, undefined,
        'retained legacy entry should keep its shape (no indexedAt fabricated)');
    }

    // The genuinely-older stamped entries are the ones evicted.
    for (const key of OLDER_STAMPED) {
      assert.equal(Object.prototype.hasOwnProperty.call(onDisk, key), false,
        `genuinely-older indexedAt entry ${JSON.stringify(key)} must be evicted`);
    }
  } finally {
    cleanDir(accountDir);
  }
});

test('control: when every entry has indexedAt, newest are kept and oldest are evicted', async () => {
  const { compactPostIndex, MAX_POST_INDEX_ENTRIES, KEY_SEP, INDEX_FORMAT_VERSION } =
    require('../electron/store/post-index-store');
  const { dataDir } = require('../electron/store/shared/paths');

  const accountId = 'compact-control-' + Date.now();
  const accountDir = path.join(dataDir, accountId);
  fs.mkdirSync(accountDir, { recursive: true });
  const indexPath = path.join(accountDir, 'post-index.json');

  // 3 oldest entries that must be evicted, 1 sentinel that must be kept.
  const OLDEST = [
    `testplatform${KEY_SEP}control-oldest-A`,
    `testplatform${KEY_SEP}control-oldest-B`,
    `testplatform${KEY_SEP}control-oldest-C`,
  ];
  const NEWEST = `testplatform${KEY_SEP}control-newest-sentinel`;

  try {
    const index = { _formatVersion: INDEX_FORMAT_VERSION };

    // Filler: (MAX - 1) entries in a mid range (2020). All have indexedAt.
    const FILLER = MAX_POST_INDEX_ENTRIES - 1;
    for (let i = 0; i < FILLER; i++) {
      const ts = new Date(Date.UTC(2020, 0, 1, 0, 0, 0, i)).toISOString();
      const key = `testplatform${KEY_SEP}cfiller${String(i).padStart(8, '0')}`;
      index[key] = { id: `cfiller${i}`, platform: 'testplatform', indexedAt: ts };
    }

    // One clearly-newest sentinel (far-future indexedAt) — must be retained.
    index[NEWEST] = {
      id: 'control-newest-sentinel',
      platform: 'testplatform',
      indexedAt: new Date(Date.UTC(9999, 0, 1)).toISOString(),
    };

    // Three clearly-oldest stamped entries (year 2000) — must be evicted.
    for (let i = 0; i < OLDEST.length; i++) {
      index[OLDEST[i]] = {
        id: `control-oldest-${i}`,
        platform: 'testplatform',
        indexedAt: new Date(Date.UTC(2000, 0, 1, 0, 0, 0, i)).toISOString(),
      };
    }

    // Total = (MAX - 1) + 1 + 3 = MAX + 3 → over the limit.
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));

    const result = await compactPostIndex(accountId);
    assert.equal(result.total, MAX_POST_INDEX_ENTRIES,
      'compaction should trim down to exactly MAX_POST_INDEX_ENTRIES');

    const onDisk = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    const postKeys = Object.keys(onDisk).filter(k => k !== '_formatVersion');
    assert.equal(postKeys.length, MAX_POST_INDEX_ENTRIES,
      'on-disk entry count should equal MAX_POST_INDEX_ENTRIES');

    assert.ok(Object.prototype.hasOwnProperty.call(onDisk, NEWEST),
      'the newest stamped entry must be retained');

    for (const key of OLDEST) {
      assert.equal(Object.prototype.hasOwnProperty.call(onDisk, key), false,
        `oldest stamped entry ${JSON.stringify(key)} must be evicted`);
    }
  } finally {
    cleanDir(accountDir);
  }
});
