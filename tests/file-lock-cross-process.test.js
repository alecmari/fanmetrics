'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('withFileLock serializes concurrent callers on the same file', async (t) => {
  try {
    require('proper-lockfile');
  } catch (_) {
    t.skip('proper-lockfile not installed — run npm install first');
    return;
  }

  const { withFileLock } = require('../electron/file-lock');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filelock-test-'));
  const lockTarget = path.join(tmpDir, 'shared.json');
  // Create the file so proper-lockfile can lock it
  fs.writeFileSync(lockTarget, '');

  try {
    let inside = 0;          // number of callers currently holding the lock
    let maxConcurrent = 0;   // high-water mark
    const results = [];

    // Launch two concurrent lock attempts
    const task = async (label) => {
      return withFileLock(lockTarget, async () => {
        inside++;
        maxConcurrent = Math.max(maxConcurrent, inside);
        // Small async tick to give the other caller a chance to slip in
        await new Promise(resolve => setImmediate(resolve));
        results.push(label);
        inside--;
      });
    };

    await Promise.all([task('A'), task('B')]);

    // At no point should two callers have been inside simultaneously
    assert.equal(maxConcurrent, 1,
      `max concurrent holders should be 1, got ${maxConcurrent}`);

    // Both tasks should have completed
    assert.equal(results.length, 2, 'both tasks should complete');
    assert.ok(results.includes('A') && results.includes('B'),
      'both A and B should have run');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test('withFileLock: ENOENT creates the file and succeeds', async (t) => {
  try {
    require('proper-lockfile');
  } catch (_) {
    t.skip('proper-lockfile not installed — run npm install first');
    return;
  }

  const { withFileLock } = require('../electron/file-lock');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filelock-test-'));
  const lockTarget = path.join(tmpDir, 'nonexistent.json');
  // Do NOT create the file — withFileLock should create it when ENOENT is caught

  try {
    let ran = false;
    await withFileLock(lockTarget, async () => {
      ran = true;
    });
    assert.ok(ran, 'fn should have been called even when the target file did not exist');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});
