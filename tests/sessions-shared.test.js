'use strict';

// Covers the platform-scoped session model:
//   - sharedSessionStoragePath resolves to <userData>/<dir>/.shared/storage.json
//   - sessionDirPath/sessionStoragePath ignore the handle and return the shared path
//   - listAllSessions returns exactly one entry per supported platform
//   - migrateLegacyToShared promotes the newest legacy storage.json into the shared slot

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  sharedSessionStoragePath,
  sharedSessionDirPath,
  sessionDirPath,
  sessionStoragePath,
  listAllSessions,
  listLegacyHandleSessions,
  migrateLegacyToShared,
  PLATFORM_DIRS,
  SHARED_SENTINEL,
} = require('../electron/sessions');

function freshUserData() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-shared-'));
}

test('sharedSessionStoragePath lands under .shared sentinel dir', () => {
  const userData = freshUserData();
  for (const [platform, dirName] of Object.entries(PLATFORM_DIRS)) {
    const p = sharedSessionStoragePath(platform, userData);
    const expected = path.join(userData, dirName, SHARED_SENTINEL, 'storage.json');
    assert.equal(p, expected);
  }
});

test('sessionDirPath/sessionStoragePath ignore the handle and return the shared path', () => {
  const userData = freshUserData();
  const sharedDir = sharedSessionDirPath('instagram', userData);
  const sharedFile = sharedSessionStoragePath('instagram', userData);
  // Without a handle
  assert.equal(sessionDirPath('instagram', null, userData), sharedDir);
  assert.equal(sessionStoragePath('instagram', null, userData), sharedFile);
  // With a handle — same result
  assert.equal(sessionDirPath('instagram', 'some_artist', userData), sharedDir);
  assert.equal(sessionStoragePath('instagram', 'some_artist', userData), sharedFile);
});

test('sessionDirPath still rejects obviously invalid handles (defense-in-depth)', () => {
  const userData = freshUserData();
  assert.throws(() => sessionDirPath('instagram', '../escape', userData));
  assert.throws(() => sessionDirPath('instagram', '.leading-dot', userData));
});

test('listAllSessions returns exactly one entry per platform, hasStorage reflects disk', () => {
  const userData = freshUserData();
  let inv = listAllSessions(userData);
  assert.equal(inv.length, Object.keys(PLATFORM_DIRS).length);
  for (const entry of inv) {
    assert.equal(entry.hasStorage, false);
    assert.equal(entry.sizeBytes, 0);
    assert.equal(entry.lastSavedAt, null);
  }
  // Create an IG shared storage.json and re-read
  const igPath = sharedSessionStoragePath('instagram', userData);
  fs.mkdirSync(path.dirname(igPath), { recursive: true });
  fs.writeFileSync(igPath, JSON.stringify({ cookies: [] }));
  inv = listAllSessions(userData);
  const ig = inv.find((e) => e.platform === 'instagram');
  assert.ok(ig.hasStorage, 'IG should now report hasStorage=true');
  assert.ok(ig.sizeBytes > 0);
  assert.ok(ig.lastSavedAt);
});

// Minimal valid payload helpers — mirror what Playwright emits.
function validStorage(marker) {
  return JSON.stringify({
    cookies: [
      { name: 'sessionid', value: `session_${marker}`, domain: '.instagram.com', path: '/' },
    ],
    origins: [],
  });
}

function seedLegacy(userData, platformDir, handle, content, mtime) {
  const dir = path.join(userData, platformDir, handle);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'storage.json');
  fs.writeFileSync(file, content);
  if (mtime) fs.utimesSync(file, mtime, mtime);
  return file;
}

test('migrateLegacyToShared promotes the newest legacy storage.json and leaves legacy intact', () => {
  const userData = freshUserData();
  const base = Date.now();
  const olderFile = seedLegacy(userData, PLATFORM_DIRS.instagram, 'old_handle', validStorage('older'), new Date(base - 60_000));
  const newerFile = seedLegacy(userData, PLATFORM_DIRS.instagram, 'new_handle', validStorage('newer'), new Date(base));

  const legacy = listLegacyHandleSessions(userData);
  assert.equal(legacy.filter((e) => e.platform === 'instagram').length, 2);

  const summary = migrateLegacyToShared(userData);
  assert.equal(summary.instagram.action, 'promoted');
  assert.equal(summary.instagram.promotedFrom, 'new_handle');

  // Shared file now exists with newer content
  const sharedPath = sharedSessionStoragePath('instagram', userData);
  assert.ok(fs.existsSync(sharedPath));
  const moved = JSON.parse(fs.readFileSync(sharedPath, 'utf8'));
  assert.equal(moved.cookies[0].value, 'session_newer');

  // Legacy dirs untouched
  assert.ok(fs.existsSync(olderFile));
  assert.ok(fs.existsSync(newerFile));

  // Second migration is a no-op on IG; remaining platforms report no-legacy
  const second = migrateLegacyToShared(userData);
  assert.equal(second.instagram.action, 'skipped-exists');
  assert.equal(second.facebook.action, 'no-legacy');
  assert.equal(second.tiktok.action, 'no-legacy');
});

test('migrateLegacyToShared falls back to older valid entry when newest candidate is malformed', () => {
  const userData = freshUserData();
  const base = Date.now();
  seedLegacy(userData, PLATFORM_DIRS.instagram, 'broken', '{"cookies":', new Date(base));
  seedLegacy(userData, PLATFORM_DIRS.instagram, 'older_good', validStorage('older_good'), new Date(base - 60_000));

  const summary = migrateLegacyToShared(userData);
  assert.equal(summary.instagram.action, 'promoted');
  assert.equal(summary.instagram.promotedFrom, 'older_good');
  assert.ok(Array.isArray(summary.instagram.skipped));
  assert.equal(summary.instagram.skipped.length, 1);
  assert.equal(summary.instagram.skipped[0].handle, 'broken');
  assert.equal(summary.instagram.skipped[0].reason, 'malformed-json');

  const sharedPath = sharedSessionStoragePath('instagram', userData);
  const moved = JSON.parse(fs.readFileSync(sharedPath, 'utf8'));
  assert.equal(moved.cookies[0].value, 'session_older_good');
});

test('migrateLegacyToShared does not promote when all candidates are invalid', () => {
  const userData = freshUserData();
  const base = Date.now();
  seedLegacy(userData, PLATFORM_DIRS.instagram, 'empty_file', '', new Date(base));
  seedLegacy(userData, PLATFORM_DIRS.instagram, 'no_cookies_key', JSON.stringify({ origins: [] }), new Date(base - 30_000));
  seedLegacy(userData, PLATFORM_DIRS.instagram, 'cookies_empty', JSON.stringify({ cookies: [], origins: [] }), new Date(base - 60_000));

  const summary = migrateLegacyToShared(userData);
  assert.equal(summary.instagram.action, 'no-valid-legacy');
  assert.equal(summary.instagram.promotedFrom, null);
  assert.equal(summary.instagram.skipped.length, 3);
  // Reasons reflect the classification order (newest → oldest)
  assert.equal(summary.instagram.skipped[0].reason, 'empty');
  assert.equal(summary.instagram.skipped[1].reason, 'cookies-missing');
  assert.equal(summary.instagram.skipped[2].reason, 'cookies-empty');

  // Nothing is promoted — shared file stays absent
  const sharedPath = sharedSessionStoragePath('instagram', userData);
  assert.ok(!fs.existsSync(sharedPath));
});

test('migrateLegacyToShared treats zero-byte storage.json as invalid', () => {
  const userData = freshUserData();
  seedLegacy(userData, PLATFORM_DIRS.tiktok, 'truncated', '', new Date());
  const summary = migrateLegacyToShared(userData);
  assert.equal(summary.tiktok.action, 'no-valid-legacy');
  assert.equal(summary.tiktok.skipped[0].reason, 'empty');
});

test('migrateLegacyToShared is idempotent across repeated runs', () => {
  const userData = freshUserData();
  seedLegacy(userData, PLATFORM_DIRS.facebook, 'page_a', validStorage('page_a'));
  const first = migrateLegacyToShared(userData);
  const second = migrateLegacyToShared(userData);
  const third = migrateLegacyToShared(userData);
  assert.equal(first.facebook.action, 'promoted');
  assert.equal(second.facebook.action, 'skipped-exists');
  assert.equal(third.facebook.action, 'skipped-exists');
});

test('migrateLegacyToShared skips newest cookie-empty and promotes the next valid', () => {
  const userData = freshUserData();
  const base = Date.now();
  seedLegacy(userData, PLATFORM_DIRS.instagram, 'logout_victim', JSON.stringify({ cookies: [], origins: [] }), new Date(base));
  seedLegacy(userData, PLATFORM_DIRS.instagram, 'still_good',  validStorage('still_good'), new Date(base - 120_000));

  const summary = migrateLegacyToShared(userData);
  assert.equal(summary.instagram.action, 'promoted');
  assert.equal(summary.instagram.promotedFrom, 'still_good');
  assert.equal(summary.instagram.skipped[0].handle, 'logout_victim');
  assert.equal(summary.instagram.skipped[0].reason, 'cookies-empty');
});

test('migrateLegacyToShared ignores the .shared sentinel dir when scanning legacy entries', () => {
  const userData = freshUserData();
  // Pre-create the shared dir for IG so it appears as a child of ig-sessions
  const sharedDir = sharedSessionDirPath('instagram', userData);
  fs.mkdirSync(sharedDir, { recursive: true });
  // No storage.json in it yet
  const legacy = listLegacyHandleSessions(userData);
  assert.equal(legacy.length, 0, 'sentinel dir alone is not a legacy entry');
});
