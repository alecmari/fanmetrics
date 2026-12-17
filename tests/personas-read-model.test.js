'use strict';

// personas-read-model: loadPersonas(accountId) shape + ordering + platform join.
// Stubs electron, bootstraps a fresh per-test SQLite, seeds rows directly.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'personas-rm-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
require.cache[require.resolve('electron-log')] = {
  id: require.resolve('electron-log'),
  filename: require.resolve('electron-log'),
  loaded: true,
  exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPersonas } = require('../electron/v2/read-models/personas-read-model');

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

function seedAccount(db, id) {
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, 'Artist', now, now);
}

test('loadPersonas: empty account returns { personas: [] }', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, 'acc-empty');
  assert.deepStrictEqual(loadPersonas('acc-empty'), { personas: [], unassigned: [] });
});

test('loadPersonas: primary first, then alphabetical; platforms joined', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  seedAccount(db, 'acc-1');
  db.prepare('INSERT INTO personas (id, account_id, name, is_primary, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run('p-piano', 'acc-1', 'Mr. Synth Man', 0, now, now);
  db.prepare('INSERT INTO personas (id, account_id, name, is_primary, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run('p-mel', 'acc-1', 'Elias Thorne III', 1, now, now);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, persona_id, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?)`).run('acc-1', 'tiktok', 'tiktok', 1, '@eliasthorneiii', 'p-mel', now, now);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, persona_id, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?)`).run('acc-1', 'instagram', 'instagram', 1, '', 'p-mel', now, now);
  // A disabled platform must NOT surface.
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, persona_id, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?)`).run('acc-1', 'spotify', 'spotify', 0, '', 'p-piano', now, now);

  const { personas } = loadPersonas('acc-1');
  assert.strictEqual(personas.length, 2);
  // primary first
  assert.strictEqual(personas[0].name, 'Elias Thorne III');
  assert.strictEqual(personas[0].isPrimary, true);
  assert.strictEqual(personas[0].platformCount, 2);
  assert.deepStrictEqual(personas[0].platforms.map(p => p.platformKey).sort(), ['instagram', 'tiktok']);
  // second persona has no enabled platforms (spotify was disabled)
  assert.strictEqual(personas[1].name, 'Mr. Synth Man');
  assert.strictEqual(personas[1].platformCount, 0);
});

test('loadPersonas: enabled accounts in no persona come back as `unassigned` (2026-10-01)', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  seedAccount(db, 'acc-u');
  db.prepare('INSERT INTO personas (id, account_id, name, is_primary, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run('p-main', 'acc-u', 'Main', 1, now, now);
  const ins = db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, persona_id, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?)`);
  ins.run('acc-u', 'instagram', 'instagram', 1, 'a', 'p-main', now, now);
  ins.run('acc-u', 'twitch', 'twitch', 1, 'b', null, now, now);
  ins.run('acc-u', 'tiktok', 'tiktok', 0, 'c', null, now, now); // disabled: never surfaces
  const vm = loadPersonas('acc-u');
  assert.deepStrictEqual(vm.personas[0].platforms.map((p) => p.platformKey), ['instagram']);
  assert.deepStrictEqual(vm.unassigned.map((p) => p.platformKey), ['twitch']);
  assert.strictEqual(vm.unassigned[0].followers, null, 'no reading → null, never 0');

  // An artist with no personas yet still reports its loose accounts.
  seedAccount(db, 'acc-none');
  ins.run('acc-none', 'youtube', 'youtube', 1, 'y', null, now, now);
  const none = loadPersonas('acc-none');
  assert.deepStrictEqual(none.personas, []);
  assert.deepStrictEqual(none.unassigned.map((p) => p.platformKey), ['youtube']);
});
