'use strict';

// Covers the atomic storage write in electron/browser-launch.js:
//
//   - saveStorageAtomic writes via atomicWriteSync (tmp → fsync → rename)
//   - A crash BEFORE rename does not leave a torn storage.json on disk
//   - Non-object return from context.storageState() is rejected before writing
//   - A valid write produces a file that parses as JSON and round-trips
//
// We avoid booting a real browser: the Playwright `context` is shimmed to
// return a fixed storage-state object.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { saveStorageAtomic } = require('../electron/browser-launch');

function freshStoragePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-storage-'));
  return path.join(dir, '.shared', 'storage.json');
}

function fakeContext(state) {
  return { storageState: async () => state };
}

const validState = {
  cookies: [{ name: 'sessionid', value: 'abc123', domain: '.instagram.com', path: '/' }],
  origins: [],
};

test('saveStorageAtomic writes a parseable storage.json when context returns valid state', async () => {
  const storagePath = freshStoragePath();
  await saveStorageAtomic(fakeContext(validState), storagePath);
  assert.ok(fs.existsSync(storagePath), 'storage.json should exist after save');
  const parsed = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
  assert.equal(parsed.cookies[0].value, 'abc123');
});

test('saveStorageAtomic preserves the prior file when new state is unserializable', async () => {
  const storagePath = freshStoragePath();
  // Seed a prior-known-good file.
  fs.mkdirSync(path.dirname(storagePath), { recursive: true });
  fs.writeFileSync(storagePath, JSON.stringify({ cookies: [{ name: 'prior', value: 'kept' }], origins: [] }));
  const priorContents = fs.readFileSync(storagePath, 'utf8');

  // Build a circular structure that JSON.stringify cannot serialize.
  const circular = { cookies: [] };
  circular.self = circular;
  await assert.rejects(
    saveStorageAtomic(fakeContext(circular), storagePath),
    /circular|convert.*JSON|TypeError/i,
    'unserializable state should throw before clobbering the file',
  );

  // Prior-known-good content must still be on disk — atomic rename never fired.
  const after = fs.readFileSync(storagePath, 'utf8');
  assert.equal(after, priorContents, 'existing storage.json should survive a failed save attempt');
});

test('saveStorageAtomic rejects non-object return values', async () => {
  const storagePath = freshStoragePath();
  await assert.rejects(saveStorageAtomic(fakeContext(null), storagePath), /non-object/);
  await assert.rejects(saveStorageAtomic(fakeContext('string'), storagePath), /non-object/);
  assert.ok(!fs.existsSync(storagePath), 'nothing should have been written');
});

test('saveStorageAtomic does not leave .tmp stragglers next to storage.json on success', async () => {
  const storagePath = freshStoragePath();
  await saveStorageAtomic(fakeContext(validState), storagePath);
  const dir = path.dirname(storagePath);
  const entries = fs.readdirSync(dir);
  const strays = entries.filter((e) => /\.tmp$/.test(e));
  assert.equal(strays.length, 0, `no .tmp files should remain after a clean write; found: ${strays.join(', ')}`);
});
