'use strict';

// Settings › Data & storage — census correctness on a synthetic userData tree.
//
// These tests exercise electron/v2/storage/census.js directly (it depends on
// nothing but fs/path and backup.js's SQLite header check, so no Electron stubs
// are needed). Everything runs against a fixture directory under os.tmpdir();
// the real userData directory is never read, and every call passes an explicit
// `logDirPath` so the real ~/Library/Logs tree is never read either.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  buildStorageCensus,
  MAX_DEPTH,
  YIELD_EVERY,
  CATEGORY_ORDER,
} = require('../electron/v2/storage/census');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-census-'));

process.on('exit', () => {
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

let _n = 0;
function freshRoot() {
  const dir = path.join(TEST_BASE, `root-${++_n}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeFile(root, rel, bytes) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.alloc(bytes, 0x61));
  return full;
}

// A file that passes backup.js's SQLite header check. Pre-migration snapshots
// must carry the real 16-byte magic to be counted (see the B5 tests below), so
// the realistic fixture writes real ones.
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');
function writeSqlite(root, rel, bytes) {
  assert.ok(bytes >= SQLITE_HEADER.length, 'a valid sqlite fixture needs >= 16 bytes');
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.concat([
    SQLITE_HEADER,
    Buffer.alloc(bytes - SQLITE_HEADER.length, 0x61),
  ]));
  return full;
}

// Every census in this file is run through here so `logDirPath` is always
// explicit: the census must never be allowed to walk the machine's real log
// directory from a test.
function census(opts) {
  return buildStorageCensus({ logDirPath: null, ...opts });
}

function byKey(census_) {
  const out = Object.create(null);
  for (const cat of census_.categories) out[cat.key] = cat;
  return out;
}

// ---------------------------------------------------------------------------
// A realistic userData fixture
// ---------------------------------------------------------------------------

function buildFixture() {
  const root = freshRoot();

  // Live database + sidecars.
  writeFile(root, 'fanmetrics.sqlite', 100);
  writeFile(root, 'fanmetrics.sqlite-wal', 50);
  writeFile(root, 'fanmetrics.sqlite-shm', 20);

  // App-owned category directories. The two pre-migration snapshots carry a
  // real SQLite header — retention only ever deletes header-valid snapshots,
  // so only header-valid snapshots may be counted as prunable.
  writeSqlite(root, 'backups/20260101-010101-pre-migration.sqlite', 20);
  writeSqlite(root, 'backups/20260102-010101-pre-migration-0002.sqlite', 20);
  writeFile(root, 'backups/20260103-010101-manual.sqlite', 5);
  writeFile(root, 'models/gguf/model.bin', 1000);
  writeFile(root, 'playwright-browsers/chromium-1/headless_shell', 300);
  writeFile(root, 'Partitions/persist_tiktok/Cookies', 40);
  writeFile(root, 'Partitions/persist_tiktok/Cache/data_0', 60);
  writeFile(root, 'logs/main.log', 7);
  // lora-adapters was app-created by the retired electron/ai/llama-engine.js and
  // is grouped with `models`.
  writeFile(root, 'lora-adapters/adapter.bin', 25);

  // Chromium/Electron runtime artifacts for the DEFAULT session — created by
  // the runtime, never by the owner. Directories and top-level files both.
  writeFile(root, 'GPUCache/data_1', 15);
  writeFile(root, 'Code Cache/js/index', 6);
  writeFile(root, 'blob_storage/1', 8);
  writeFile(root, 'Local Storage/leveldb/000003.log', 9);
  writeFile(root, 'Crashpad/pending/report.dmp', 12);
  writeFile(root, 'Preferences', 4);
  writeFile(root, 'Trust Tokens-journal', 2);

  // The owner's own loose files — surfaced, never managed.
  writeFile(root, 'fanmetrics.bak', 2000);
  writeFile(root, 'notes.txt', 3);

  // An unrecognised directory: real bytes, but nothing the app created.
  writeFile(root, 'somethingelse/blob', 11);

  return root;
}

// Sum of everything the runtime-artifact block above adds, for tests that
// assert exact totals.
const RUNTIME_FIXTURE_BYTES = 15 + 6 + 8 + 9 + 12 + 4 + 2;
const LORA_FIXTURE_BYTES = 25;
const BACKUPS_FIXTURE_BYTES = 20 + 20 + 5;

const DB_PATH_FOR = (root) => path.join(root, 'fanmetrics.sqlite');

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

test('census reports every category in a stable order', async () => {
  const root = buildFixture();
  const c = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  assert.strictEqual(c.ok, true);
  assert.deepStrictEqual(c.categories.map((x) => x.key), [...CATEGORY_ORDER]);
});

test('database category counts the sqlite file plus its -wal/-shm sidecars', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  assert.strictEqual(cats.database.bytes, 170);
  assert.strictEqual(cats.database.files, 3);
});

test('app-owned directories are totalled recursively', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  assert.strictEqual(cats.backups.bytes, BACKUPS_FIXTURE_BYTES);
  assert.strictEqual(cats.backups.files, 3);
  // lora-adapters (25) is grouped into `models` alongside the gguf model (1000).
  assert.strictEqual(cats.models.bytes, 1000 + LORA_FIXTURE_BYTES);
  assert.strictEqual(cats.browsers.bytes, 300);
  assert.strictEqual(cats.partitions.bytes, 100); // 40 + 60, two levels deep
  assert.strictEqual(cats.partitions.files, 2);
  assert.strictEqual(cats.logs.bytes, 7);
});

// ---------------------------------------------------------------------------
// The `runtime` category — Chromium/Electron artifacts, never owner-authored
// (live-QA bug 3: these used to fall to `other` and be captioned as if the
// owner had added them)
// ---------------------------------------------------------------------------

test('recognised runtime artifacts (dirs and top-level files) are grouped, not owner-attributed', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  assert.strictEqual(cats.runtime.bytes, RUNTIME_FIXTURE_BYTES);
  assert.strictEqual(cats.runtime.managedByApp, true);
  assert.strictEqual(cats.runtime.prunable, false);
  // None of these names appear in `other`.
  const otherNames = cats.other.entries.map((e) => e.name);
  for (const n of ['GPUCache', 'Code Cache', 'blob_storage', 'Local Storage', 'Crashpad', 'Preferences', 'Trust Tokens-journal']) {
    assert.ok(!otherNames.includes(n), `${n} must not appear in the other bucket`);
  }
});

// ---------------------------------------------------------------------------
// Runtime-named symlinks and DB-sidecar-style runtime files
// (live-qa residue after commit 70a5f710: SingletonLock/SingletonCookie/
// SingletonSocket are symlinks, so the top-level symlink branch used to catch
// them and push them to `other` before the RUNTIME_NAMES checks ran; and
// DIPS-wal had no sidecar recognition at all.)
// ---------------------------------------------------------------------------

test('a runtime-named symlink (e.g. SingletonLock) is counted as runtime, lstat-sized, and never followed', async () => {
  const root = buildFixture();
  const outside = path.join(TEST_BASE, 'singleton-target-dir');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'huge.bin'), Buffer.alloc(90000, 0x65));
  const linkPath = path.join(root, 'SingletonLock');
  fs.symlinkSync(outside, linkPath);
  const expectedBytes = fs.lstatSync(linkPath).size;

  const c = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  const cats = byKey(c);

  assert.strictEqual(cats.runtime.bytes, RUNTIME_FIXTURE_BYTES + expectedBytes);
  assert.strictEqual(cats.runtime.files, 7 + 1);
  assert.ok(!cats.other.entries.some((e) => e.name === 'SingletonLock'), 'must not be misfiled into other');
  // The symlink target (90000 bytes) must never be followed or sized through.
  assert.ok(c.totalBytes < 90000, `symlink target was followed: ${c.totalBytes}`);
});

test('-wal/-shm/-journal sidecars of a runtime name are counted as runtime (DIPS-wal, Cookies-journal)', async () => {
  const root = buildFixture();
  writeFile(root, 'DIPS-wal', 45);
  writeFile(root, 'DIPS-shm', 5);
  writeFile(root, 'Cookies-journal', 3);

  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));

  assert.strictEqual(cats.runtime.bytes, RUNTIME_FIXTURE_BYTES + 45 + 5 + 3);
  const otherNames = cats.other.entries.map((e) => e.name);
  assert.ok(!otherNames.includes('DIPS-wal'), 'DIPS-wal must not be misfiled into other');
  assert.ok(!otherNames.includes('DIPS-shm'), 'DIPS-shm must not be misfiled into other');
  assert.ok(!otherNames.includes('Cookies-journal'), 'Cookies-journal must not be misfiled into other');
});

test('a foreign (unrecognised-name) symlink still lands in `other`, unfollowed', async () => {
  const root = buildFixture();
  const outside = path.join(TEST_BASE, 'foreign-symlink-target');
  fs.writeFileSync(outside, Buffer.alloc(70000, 0x66));
  const linkPath = path.join(root, 'a-name-nobody-recognises');
  fs.symlinkSync(outside, linkPath);

  const c = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  const cats = byKey(c);
  const link = cats.other.entries.find((e) => e.name === 'a-name-nobody-recognises');
  assert.ok(link, 'foreign symlink must still be surfaced under other');
  assert.strictEqual(link.isSymlink, true);
  // Sized by its OWN lstat (the length of the stored target path), never by the
  // target. See the B6 reconciliation tests below.
  assert.strictEqual(link.bytes, fs.lstatSync(linkPath).size);
  assert.ok(c.totalBytes < 70000, `symlink target was followed: ${c.totalBytes}`);
});

test('lora-adapters is app-created and lands in `models`, never `other`', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  assert.ok(cats.models.bytes >= LORA_FIXTURE_BYTES);
  assert.ok(!cats.other.entries.some((e) => e.name === 'lora-adapters'));
});

test('a genuinely unrecognised name still lands in `other`', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  const dirEntry = cats.other.entries.find((e) => e.name === 'somethingelse');
  assert.ok(dirEntry, 'an unrecognised directory must still be surfaced under other');
});

test('backups category counts pre-migration snapshots separately from other backups', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  // fix16 wire-backup: the figure is exactly what the retention pass would
  // free (backup.js preMigrationPrunable), not a count of every copy.
  const expected = require('../electron/v2/db/backup').preMigrationPrunable(path.join(root, 'backups')).length;
  assert.strictEqual(cats.backups.preMigrationCount, expected);
});

test('only the backups category is marked prunable; nothing else is managed for deletion', async () => {
  const root = buildFixture();
  const c = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  const prunable = c.categories.filter((x) => x.prunable).map((x) => x.key);
  assert.deepStrictEqual(prunable, ['backups']);
});

test('totals are the sum of the categories', async () => {
  const root = buildFixture();
  const c = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  const sum = c.categories.reduce((n, x) => n + x.bytes, 0);
  assert.strictEqual(c.totalBytes, sum);
  assert.strictEqual(
    c.totalBytes,
    170
      + BACKUPS_FIXTURE_BYTES
      + (1000 + LORA_FIXTURE_BYTES)
      + 300
      + 100
      + 7
      + RUNTIME_FIXTURE_BYTES
      + (2000 + 3 + 11),
  );
});

// ---------------------------------------------------------------------------
// The "other" bucket — the owner's files
// ---------------------------------------------------------------------------

test('loose top-level files land in `other` with name/bytes/mtime and notManagedByApp', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  const bak = cats.other.entries.find((e) => e.name === 'fanmetrics.bak');
  assert.ok(bak, 'the owner\'s .bak file must be surfaced');
  assert.strictEqual(bak.bytes, 2000);
  assert.strictEqual(bak.isDirectory, false);
  assert.strictEqual(bak.notManagedByApp, true);
  assert.match(bak.mtime, /^\d{4}-\d{2}-\d{2}T/);
});

test('`other` entries are sorted largest first', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  const sizes = cats.other.entries.map((e) => e.bytes);
  assert.deepStrictEqual(sizes, [...sizes].sort((a, b) => b - a));
});

test('unrecognised directories are counted and flagged as not managed by the app', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  const dirEntry = cats.other.entries.find((e) => e.name === 'somethingelse');
  assert.ok(dirEntry);
  assert.strictEqual(dirEntry.isDirectory, true);
  assert.strictEqual(dirEntry.bytes, 11);
  assert.strictEqual(dirEntry.notManagedByApp, true);
});

test('every `other` entry is marked notManagedByApp — the app never claims the owner\'s files', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  assert.ok(cats.other.entries.length > 0);
  for (const e of cats.other.entries) assert.strictEqual(e.notManagedByApp, true);
  assert.strictEqual(cats.other.managedByApp, false);
  assert.strictEqual(cats.other.prunable, false);
});

test('includeOther:false keeps the totals but omits the owner\'s file names', async () => {
  const root = buildFixture();
  const cats = byKey(
    await census({ userDataPath: root, dbPath: DB_PATH_FOR(root), includeOther: false }),
  );
  assert.strictEqual(cats.other.bytes, 2000 + 3 + 11);
  assert.deepStrictEqual(cats.other.entries, []);
  assert.strictEqual(cats.other.entriesOmitted, 3);
});

// ---------------------------------------------------------------------------
// Symlinks are never followed
// ---------------------------------------------------------------------------

test('a top-level symlink is sized by its own lstat and never followed', async () => {
  const root = buildFixture();
  const outside = path.join(TEST_BASE, 'outside-target.bin');
  fs.writeFileSync(outside, Buffer.alloc(50000, 0x62));
  const linkPath = path.join(root, 'link-to-music');
  fs.symlinkSync(outside, linkPath);

  const c = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  const cats = byKey(c);
  const link = cats.other.entries.find((e) => e.name === 'link-to-music');
  assert.ok(link, 'symlink must still be surfaced');
  assert.strictEqual(link.isSymlink, true);
  assert.strictEqual(link.bytes, fs.lstatSync(linkPath).size);
  // 50000 bytes of someone else's file must not appear anywhere in the totals.
  assert.ok(c.totalBytes < 50000, `symlink target was followed: ${c.totalBytes}`);
});

test('a symlinked directory inside an app category is not descended into', async () => {
  const root = buildFixture();
  const outsideDir = path.join(TEST_BASE, 'outside-dir');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'huge.bin'), Buffer.alloc(80000, 0x63));
  fs.symlinkSync(outsideDir, path.join(root, 'models', 'linked'));

  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  assert.strictEqual(cats.models.bytes, 1000 + LORA_FIXTURE_BYTES, 'symlinked directory must not be traversed');
});

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

test('a tree deeper than the depth cap sets truncated instead of walking forever', async () => {
  const root = freshRoot();
  const deep = path.join(root, 'deepdir', ...Array.from({ length: MAX_DEPTH + 4 }, (_, i) => `l${i}`));
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(deep, 'buried.bin'), Buffer.alloc(9, 0x64));

  const c = await census({ userDataPath: root, dbPath: null });
  assert.strictEqual(c.ok, true);
  assert.strictEqual(c.truncated, true, 'depth cap must set truncated');
  const cats = byKey(c);
  assert.strictEqual(cats.other.truncated, true);
  // The buried file is past the cap, so its bytes are honestly not counted.
  assert.strictEqual(cats.other.bytes, 0);
});

test('an ordinary tree is not marked truncated', async () => {
  const root = buildFixture();
  assert.strictEqual((await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) })).truncated, false);
});

test('census reports its limits so the renderer can explain a truncated result', async () => {
  const root = buildFixture();
  const c = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  assert.strictEqual(c.limits.maxDepth, MAX_DEPTH);
  assert.ok(Number.isInteger(c.limits.maxEntries) && c.limits.maxEntries > 0);
});

// ---------------------------------------------------------------------------
// Provenance / structural failures
// ---------------------------------------------------------------------------

test('census stamps generatedAt and elapsedMs', async () => {
  const root = buildFixture();
  const c = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  assert.match(c.generatedAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  assert.ok(Number.isInteger(c.elapsedMs) && c.elapsedMs >= 0);
  assert.strictEqual(c.root, root);
});

test('a database that lives outside this userData dir is not attributed to it', async () => {
  const root = buildFixture();
  const cats = byKey(
    await census({ userDataPath: root, dbPath: path.join(TEST_BASE, 'elsewhere.sqlite') }),
  );
  assert.strictEqual(cats.database.bytes, 0);
  // The local sqlite file is then honestly reported as an unattributed file.
  assert.ok(cats.other.entries.some((e) => e.name === 'fanmetrics.sqlite'));
});

test('a missing or unreadable root returns { error }, never throws', async () => {
  const missing = path.join(TEST_BASE, 'does-not-exist');
  const res = await census({ userDataPath: missing });
  assert.ok(res.error, 'expected an error result');
  assert.strictEqual(res.ok, undefined);
});

test('a missing userDataPath returns { error }', async () => {
  assert.ok((await census({})).error);
  assert.ok((await buildStorageCensus(null)).error);
});

// ===========================================================================
// Review-fix wave 1.5.2 — pinning tests
// ===========================================================================

// ---------------------------------------------------------------------------
// B1 · census.js:391 — prototype-polluted name lookups crashed the census
// ---------------------------------------------------------------------------

test('B1: a directory named `constructor` does not crash the census', async () => {
  const root = freshRoot();
  writeFile(root, 'constructor/payload.bin', 33);

  const c = await census({ userDataPath: root, dbPath: null });
  assert.strictEqual(c.ok, true, 'census must survive an Object.prototype member name');
  const cats = byKey(c);
  const entry = cats.other.entries.find((e) => e.name === 'constructor');
  assert.ok(entry, '`constructor` must be surfaced as an ordinary unrecognised directory');
  assert.strictEqual(entry.bytes, 33);
  assert.strictEqual(cats.other.bytes, 33);
});

test('B1: every Object.prototype member name is treated as an ordinary directory name', async () => {
  const root = freshRoot();
  const hostile = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', '__defineGetter__'];
  hostile.forEach((name, i) => writeFile(root, `${name}/blob.bin`, 10 + i));

  const c = await census({ userDataPath: root, dbPath: null });
  assert.strictEqual(c.ok, true);
  const cats = byKey(c);
  const names = cats.other.entries.map((e) => e.name);
  for (const name of hostile) {
    assert.ok(names.includes(name), `${name} must be surfaced under other`);
  }
  assert.strictEqual(cats.other.bytes, hostile.reduce((n, _, i) => n + 10 + i, 0));
  // And they must not have been silently mapped into an app-owned category.
  for (const key of CATEGORY_ORDER) {
    if (key === 'other') continue;
    assert.strictEqual(cats[key].bytes, 0, `${key} must not absorb a prototype-member name`);
  }
});

test('B1: a hostile name nested deep in an app category is walked, not resolved as a member', async () => {
  const root = freshRoot();
  writeFile(root, 'models/constructor/toString/valueOf/deep.bin', 64);
  const cats = byKey(await census({ userDataPath: root, dbPath: null }));
  assert.strictEqual(cats.models.bytes, 64);
  assert.strictEqual(cats.models.files, 1);
});

// ---------------------------------------------------------------------------
// B2 · census.js:57 — the app's own top-level artifacts were disowned
// ---------------------------------------------------------------------------

test('B2: appState is an app-owned, non-prunable category ordered before `other`', async () => {
  const root = freshRoot();
  const c = await census({ userDataPath: root, dbPath: null });
  const cats = byKey(c);
  assert.strictEqual(cats.appState.label, 'Settings & app data');
  assert.strictEqual(cats.appState.managedByApp, true);
  assert.strictEqual(cats.appState.prunable, false);
  assert.strictEqual(CATEGORY_ORDER.indexOf('appState'), CATEGORY_ORDER.indexOf('other') - 1);
});

test('B2: the app\'s own top-level state files are counted as appState, not disowned into `other`', async () => {
  const root = freshRoot();
  const own = {
    'settings.json': 11,
    'accounts.json': 12,
    'tombstones.json': 13,
    'scheduler-state.json': 14,
    'usage-log.json': 15,
    'sqlite-import-state.json': 16,
    'sheets-sync-state.json': 17,
    'pitching-ledger.json': 18,
    'secrets.enc': 19,
    'mesh-keys.enc': 20,
    '.import-in-progress.json': 21,
    '.import-rollback.zip': 22,
  };
  let expected = 0;
  for (const [name, bytes] of Object.entries(own)) {
    writeFile(root, name, bytes);
    expected += bytes;
  }

  const cats = byKey(await census({ userDataPath: root, dbPath: null }));
  assert.strictEqual(cats.appState.bytes, expected);
  assert.strictEqual(cats.appState.files, Object.keys(own).length);
  assert.strictEqual(cats.other.bytes, 0);
  assert.deepStrictEqual(cats.other.entries, []);
});

test('B2: the app\'s own top-level state directories are categorised, never `other`', async () => {
  const root = freshRoot();
  writeFile(root, 'analytics-data/2026-01.json', 100);
  writeFile(root, 'creative-analysis/model-install.json', 50);
  writeFile(root, 'tiktok-debug/capture.html', 25);
  writeFile(root, 'ai-cache/acct/a.json', 40);
  writeFile(root, 'cover-cache/abc123.jpg', 60);
  writeFile(root, 'ig-sessions/default/state.json', 7);
  writeFile(root, 'fb-sessions/default/state.json', 8);
  writeFile(root, 'tt-sessions/default/state.json', 9);

  const cats = byKey(await census({ userDataPath: root, dbPath: null }));
  assert.strictEqual(cats.appState.bytes, 100 + 50 + 25);
  assert.strictEqual(cats.runtime.bytes, 40 + 60, 'app-written caches belong with the other cache bytes');
  assert.strictEqual(cats.partitions.bytes, 7 + 8 + 9, 'scraper session dirs are login sessions');
  assert.strictEqual(cats.other.bytes, 0);
  assert.deepStrictEqual(cats.other.entries, []);
});

test('B2: atomic-write temporaries and corrupt-file quarantine copies of app files are appState', async () => {
  const root = freshRoot();
  writeFile(root, '.settings.json.a1b2c3d4.tmp', 30);
  writeFile(root, 'accounts.json.bak-1735689600000', 40);

  const cats = byKey(await census({ userDataPath: root, dbPath: null }));
  assert.strictEqual(cats.appState.bytes, 70);
  assert.strictEqual(cats.appState.files, 2);
  assert.strictEqual(cats.other.bytes, 0);
});

test('B2: a lookalike the app does not write is still honestly reported as `other`', async () => {
  const root = freshRoot();
  // The owner's own file that merely resembles a quarantine copy / a temp.
  writeFile(root, 'holiday-photos.bak-1', 60);
  writeFile(root, '.mystery.zzzzzzzz.tmp', 5);
  writeFile(root, 'settings.json.old', 7);

  const cats = byKey(await census({ userDataPath: root, dbPath: null }));
  assert.strictEqual(cats.appState.bytes, 0, 'the census must never claim a file the app does not write');
  assert.strictEqual(cats.other.bytes, 60 + 5 + 7);
  const names = cats.other.entries.map((e) => e.name).sort();
  assert.deepStrictEqual(names, ['.mystery.zzzzzzzz.tmp', 'holiday-photos.bak-1', 'settings.json.old']);
});

// ---------------------------------------------------------------------------
// B3 · census.js:47 — MAX_DEPTH 12 truncated on every stock install
// ---------------------------------------------------------------------------

test('B3: MAX_DEPTH clears Chromium\'s own cache tree depth', async () => {
  assert.strictEqual(MAX_DEPTH, 24);
});

test('B3: a 14-level-deep tree (Chromium cache depth) walks untruncated', async () => {
  const root = freshRoot();
  // 14 levels below the top-level category directory — deeper than the old cap
  // of 12, which made `truncated: true` unavoidable on a stock install.
  const rel = path.join('Partitions', ...Array.from({ length: 14 }, (_, i) => `d${i}`));
  writeFile(root, path.join(rel, 'data_0'), 128);

  const c = await census({ userDataPath: root, dbPath: null });
  const cats = byKey(c);
  assert.strictEqual(c.truncated, false, 'a stock-depth cache tree must not report truncated');
  assert.strictEqual(cats.partitions.truncated, false);
  assert.strictEqual(cats.partitions.bytes, 128, 'the deep file\'s bytes must be counted');
});

// ---------------------------------------------------------------------------
// B4 · census.js:63 — logs live outside userData (electron-log's own dir)
// ---------------------------------------------------------------------------

test('B4: the real log directory is walked as an extra root feeding the logs category', async () => {
  const root = buildFixture();
  const logDir = path.join(TEST_BASE, `logdir-${_n}`);
  fs.mkdirSync(path.join(logDir, 'archive'), { recursive: true });
  fs.writeFileSync(path.join(logDir, 'main.log'), Buffer.alloc(500, 0x61));
  fs.writeFileSync(path.join(logDir, 'main.old1.log'), Buffer.alloc(250, 0x61));
  fs.writeFileSync(path.join(logDir, 'archive', 'updater.log'), Buffer.alloc(100, 0x61));

  const c = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root), logDirPath: logDir });
  const cats = byKey(c);
  // 7 bytes from the in-userData logs/ dir + 850 from the real log directory.
  assert.strictEqual(cats.logs.bytes, 7 + 500 + 250 + 100);
  assert.strictEqual(cats.logs.files, 1 + 3);
  assert.strictEqual(cats.logs.externalPath, logDir, 'provenance of the extra root must be reported');
  assert.strictEqual(c.totalBytes, c.categories.reduce((n, x) => n + x.bytes, 0));
});

test('B4: the extra log root honours lstat/symlink discipline', async () => {
  const root = freshRoot();
  const logDir = path.join(TEST_BASE, `logdir-symlink-${_n}`);
  fs.mkdirSync(logDir, { recursive: true });
  const outside = path.join(TEST_BASE, `log-symlink-target-${_n}.bin`);
  fs.writeFileSync(outside, Buffer.alloc(40000, 0x67));
  fs.writeFileSync(path.join(logDir, 'main.log'), Buffer.alloc(20, 0x61));
  fs.symlinkSync(outside, path.join(logDir, 'linked.log'));

  const cats = byKey(await census({ userDataPath: root, dbPath: null, logDirPath: logDir }));
  assert.strictEqual(cats.logs.bytes, 20, 'a symlink in the log dir must never be followed or sized');
  assert.strictEqual(cats.logs.files, 1);
});

test('B4: logDirPath:null skips the extra root entirely and reports no external path', async () => {
  const root = buildFixture();
  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root), logDirPath: null }));
  assert.strictEqual(cats.logs.bytes, 7);
  assert.strictEqual(cats.logs.externalPath, null);
});

test('B4: a log dir that IS the userData dir is not walked twice', async () => {
  const root = buildFixture();
  const withSelf = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root), logDirPath: root }));
  const without = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root), logDirPath: null }));
  assert.strictEqual(withSelf.logs.bytes, without.logs.bytes);
  assert.strictEqual(withSelf.logs.externalPath, null);
});

test('B4: a missing log directory degrades to zero, never to an error', async () => {
  const root = freshRoot();
  const c = await census({
    userDataPath: root,
    dbPath: null,
    logDirPath: path.join(TEST_BASE, 'no-such-log-dir'),
  });
  assert.strictEqual(c.ok, true);
  assert.strictEqual(byKey(c).logs.bytes, 0);
  assert.strictEqual(byKey(c).logs.externalPath, null);
});

// ---------------------------------------------------------------------------
// B5 · census.js:264 — preMigrationCount counted snapshots the prune refuses
// ---------------------------------------------------------------------------

test('B5: a header-invalid pre-migration snapshot is not counted as prunable', async () => {
  const root = freshRoot();
  writeSqlite(root, 'backups/20260101-010101-pre-migration.sqlite', 32);
  // Truncated by a crash mid-VACUUM: matches the name pattern, fails the header
  // check, and backup.js's retention will never delete it.
  writeFile(root, 'backups/20260102-010101-pre-migration.sqlite', 32);

  const cats = byKey(await census({ userDataPath: root, dbPath: null }));
  const prunable = require('../electron/v2/db/backup').preMigrationPrunable(path.join(root, 'backups'));
  assert.strictEqual(cats.backups.preMigrationCount, prunable.length);
  assert.ok(!prunable.includes('20260102-010101-pre-migration.sqlite'), 'the header-invalid snapshot is never advertised');
  // Its bytes are still real and still reported.
  assert.strictEqual(cats.backups.bytes, 64);
  assert.strictEqual(cats.backups.files, 2);
});

test('B5: an all-corrupt backups dir reports zero prunable snapshots (the button never stays armed)', async () => {
  const root = freshRoot();
  writeFile(root, 'backups/20260101-010101-pre-migration.sqlite', 20);
  writeFile(root, 'backups/20260102-010101-pre-migration-0002.sqlite', 20);

  const cats = byKey(await census({ userDataPath: root, dbPath: null }));
  assert.strictEqual(cats.backups.preMigrationCount, 0);
});

test('B5: the census uses backup.js\'s own header check, not a private copy', () => {
  const backup = require('../electron/v2/db/backup');
  assert.strictEqual(typeof backup._looksLikeValidSqlite, 'function');
  const valid = writeSqlite(TEST_BASE, 'header-check-valid.sqlite', 24);
  const invalid = writeFile(TEST_BASE, 'header-check-invalid.sqlite', 24);
  assert.strictEqual(backup._looksLikeValidSqlite(valid), true);
  assert.strictEqual(backup._looksLikeValidSqlite(invalid), false);
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'storage', 'census.js'),
    'utf8',
  );
  assert.match(src, /preMigrationPrunable\b/);
  assert.ok(
    !/SQLite format 3/.test(src),
    'census.js must share backup.js\'s check, never duplicate the magic header',
  );
});

// ---------------------------------------------------------------------------
// B6 · census.js:378 — a listed symlink was never counted
// ---------------------------------------------------------------------------

test('B6: a top-level unrecognised symlink is counted in other.files and other.bytes', async () => {
  const root = freshRoot();
  const target = path.join(TEST_BASE, 'b6-target.bin');
  fs.writeFileSync(target, Buffer.alloc(30000, 0x68));
  const linkPath = path.join(root, 'b6-link');
  fs.symlinkSync(target, linkPath);
  const linkBytes = fs.lstatSync(linkPath).size;

  const c = await census({ userDataPath: root, dbPath: null });
  const cats = byKey(c);
  assert.strictEqual(cats.other.files, 1, 'a listed entry must be counted');
  assert.strictEqual(cats.other.bytes, linkBytes);
  assert.ok(linkBytes > 0 && linkBytes < 4096, 'sized by its own lstat, not the target');
  assert.strictEqual(c.totalFiles, 1);
  assert.ok(c.totalBytes < 30000, 'the symlink target must never be followed');
});

test('B6: `other` entries reconcile exactly with other.bytes and other.files', async () => {
  const root = buildFixture();
  const target = path.join(TEST_BASE, 'b6-reconcile-target.bin');
  fs.writeFileSync(target, Buffer.alloc(12345, 0x69));
  fs.symlinkSync(target, path.join(root, 'b6-reconcile-link'));

  const cats = byKey(await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) }));
  const listedBytes = cats.other.entries.reduce((n, e) => n + e.bytes, 0);
  assert.strictEqual(listedBytes, cats.other.bytes, 'entries must sum to the category bytes');
  // The listed set is: the .bak, notes.txt, the somethingelse/ dir, and the link.
  assert.strictEqual(cats.other.entries.length, 4);
  assert.ok(cats.other.entries.some((e) => e.name === 'b6-reconcile-link' && e.isSymlink));
});

test('B6: symlink accounting matches the runtime branch that already counted them', async () => {
  const root = freshRoot();
  const target = path.join(TEST_BASE, 'b6-parity-target.bin');
  fs.writeFileSync(target, Buffer.alloc(500, 0x6a));
  fs.symlinkSync(target, path.join(root, 'SingletonLock'));       // runtime-named
  fs.symlinkSync(target, path.join(root, 'not-a-runtime-name'));  // unrecognised

  const cats = byKey(await census({ userDataPath: root, dbPath: null }));
  assert.strictEqual(cats.runtime.files, 1);
  assert.strictEqual(cats.other.files, 1);
  assert.strictEqual(
    cats.other.bytes,
    cats.runtime.bytes,
    'the same symlink target must be sized the same way in both branches',
  );
});

// ---------------------------------------------------------------------------
// B7 · the walk is asynchronous and does not block the main process
// ---------------------------------------------------------------------------

test('B7: buildStorageCensus returns a Promise and never rejects', async () => {
  const root = buildFixture();
  const p = census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  assert.ok(typeof p.then === 'function', 'the census must be awaitable');
  assert.strictEqual((await p).ok, true);
  // Even a structurally impossible request resolves rather than rejecting.
  await assert.doesNotReject(() => buildStorageCensus(undefined));
});

test('B7: the async walk is deterministic — repeated runs agree byte for byte', async () => {
  const root = buildFixture();
  const strip = (c) => {
    const { generatedAt, elapsedMs, ...rest } = c;
    return rest;
  };
  const a = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  const b = await census({ userDataPath: root, dbPath: DB_PATH_FOR(root) });
  assert.deepStrictEqual(strip(a), strip(b));
});

test('B7: a many-entry tree does not starve a running timer', async () => {
  const root = freshRoot();
  // ~4000 entries across a nested tree — entry COUNT is what the walk costs,
  // not bytes, so the files are deliberately tiny.
  for (let d = 0; d < 40; d++) {
    const dir = path.join(root, 'bulk', `d${d}`);
    fs.mkdirSync(dir, { recursive: true });
    for (let f = 0; f < 100; f++) fs.writeFileSync(path.join(dir, `f${f}`), 'x');
  }

  const TICK_MS = 4;
  let maxSkew = 0;
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const skew = (now - last) - TICK_MS;
    if (skew > maxSkew) maxSkew = skew;
    last = now;
  }, TICK_MS);

  let c;
  try {
    last = Date.now();
    c = await census({ userDataPath: root, dbPath: null });
  } finally {
    clearInterval(timer);
  }

  assert.strictEqual(c.ok, true);
  assert.strictEqual(c.totalFiles, 4000);
  // The synchronous walker pinned the loop for the whole walk. Measured skew
  // for this fixture: ~1200 ms sync vs ~1 ms async (see the wave commit
  // message). The bound here is deliberately loose so a loaded CI box does not
  // flake, while still failing outright if the walk ever goes back to blocking.
  assert.ok(maxSkew < 250, `event loop was starved for ${maxSkew} ms during the walk`);
});

test('B7: the yield cadence is a positive, bounded constant', () => {
  assert.ok(Number.isInteger(YIELD_EVERY) && YIELD_EVERY > 0 && YIELD_EVERY <= 4096);
});
