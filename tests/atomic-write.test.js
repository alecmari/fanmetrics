'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// We need to test with stubbed fs calls. Use monkey-patching since node:test
// mock.method requires the target object and method name.

test('normal write: writes correct content to destination', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-test-'));
  const dest = path.join(tmpDir, 'output.json');
  try {
    const { atomicWriteSync } = require('../electron/atomic-write');
    atomicWriteSync(dest, '{"ok":true}');
    const contents = fs.readFileSync(dest, 'utf8');
    assert.equal(contents, '{"ok":true}');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test('normal write: no .tmp files left behind after success', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-test-'));
  const dest = path.join(tmpDir, 'output.json');
  try {
    const { atomicWriteSync } = require('../electron/atomic-write');
    atomicWriteSync(dest, 'hello');
    const files = fs.readdirSync(tmpDir);
    const leftoverTmp = files.filter(f => f.endsWith('.tmp'));
    assert.deepEqual(leftoverTmp, [], 'no .tmp files should remain after a successful write');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test('EXDEV fallback: uses copyFileSync and removes tmp on cross-device rename failure', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-test-'));
  const dest = path.join(tmpDir, 'output.json');

  // Patch fs.renameSync to throw EXDEV, track copyFileSync and unlinkSync calls
  const origRename = fs.renameSync;
  const origCopy = fs.copyFileSync;
  const origUnlink = fs.unlinkSync;

  let renameCalled = false;
  let copyCalled = false;
  let copyArgs = null;
  let unlinkCalledOnTmp = false;

  fs.renameSync = (src, dst) => {
    renameCalled = true;
    const err = new Error('cross-device link not permitted');
    err.code = 'EXDEV';
    throw err;
  };

  fs.copyFileSync = (src, dst) => {
    copyCalled = true;
    copyArgs = { src, dst };
    // Actually perform the copy so the file lands at dest
    origCopy(src, dst);
  };

  fs.unlinkSync = (p) => {
    if (typeof p === 'string' && p.endsWith('.tmp')) {
      unlinkCalledOnTmp = true;
    }
    try { origUnlink(p); } catch (_) {}
  };

  try {
    // Re-require to get a fresh module with the patched fs
    delete require.cache[require.resolve('../electron/atomic-write')];
    const { atomicWriteSync } = require('../electron/atomic-write');
    atomicWriteSync(dest, '{"exdev":true}');

    assert.ok(renameCalled, 'renameSync should have been called');
    assert.ok(copyCalled, 'copyFileSync should have been called as EXDEV fallback');
    assert.ok(copyArgs && copyArgs.dst === dest, 'copyFileSync destination should be the final path');
    assert.ok(unlinkCalledOnTmp, 'unlinkSync should have been called on the .tmp file');

    // Verify destination was written correctly
    const contents = fs.readFileSync(dest, 'utf8');
    assert.equal(contents, '{"exdev":true}');

    // Verify no .tmp files left
    const files = fs.readdirSync(tmpDir);
    const leftoverTmp = files.filter(f => f.endsWith('.tmp'));
    assert.deepEqual(leftoverTmp, []);
  } finally {
    fs.renameSync = origRename;
    fs.copyFileSync = origCopy;
    fs.unlinkSync = origUnlink;
    delete require.cache[require.resolve('../electron/atomic-write')];
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test('.tmp removed on non-EXDEV rename failure (e.g. ENOENT)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-test-'));
  const dest = path.join(tmpDir, 'output.json');

  const origRename = fs.renameSync;
  const origUnlink = fs.unlinkSync;

  let unlinkCalledOnTmp = false;
  let capturedTmpPath = null;

  fs.renameSync = (src, dst) => {
    capturedTmpPath = src;
    const err = new Error('no such file or directory');
    err.code = 'ENOENT';
    throw err;
  };

  fs.unlinkSync = (p) => {
    if (typeof p === 'string' && p.endsWith('.tmp')) {
      unlinkCalledOnTmp = true;
    }
    try { origUnlink(p); } catch (_) {}
  };

  try {
    delete require.cache[require.resolve('../electron/atomic-write')];
    const { atomicWriteSync } = require('../electron/atomic-write');

    assert.throws(
      () => atomicWriteSync(dest, 'data'),
      (err) => err.code === 'ENOENT',
      'should rethrow the rename error'
    );

    assert.ok(unlinkCalledOnTmp, '.tmp file should be cleaned up even when rename fails');

    // Verify the tmp file is actually gone (or was cleaned up)
    if (capturedTmpPath && fs.existsSync(capturedTmpPath)) {
      assert.fail('.tmp file should not persist after a rename failure');
    }
  } finally {
    fs.renameSync = origRename;
    fs.unlinkSync = origUnlink;
    delete require.cache[require.resolve('../electron/atomic-write')];
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});

// SA-003: copy-fallback path used to swallow ENOSPC/EMFILE/ENOMEM without
// emitting on storageEvents. Mirror the rename-path emit so subscribers (e.g.
// main.js storage-health surface) see the failure.
test('EXDEV copy fallback: emits storage-health event on ENOSPC and rethrows', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-test-'));
  const dest = path.join(tmpDir, 'output.json');

  const origRename = fs.renameSync;
  const origCopy = fs.copyFileSync;
  const origUnlink = fs.unlinkSync;

  fs.renameSync = () => {
    const err = new Error('cross-device link not permitted');
    err.code = 'EXDEV';
    throw err;
  };

  fs.copyFileSync = () => {
    const err = new Error('no space left on device');
    err.code = 'ENOSPC';
    throw err;
  };

  let unlinkCalledOnTmp = false;
  fs.unlinkSync = (p) => {
    if (typeof p === 'string' && p.endsWith('.tmp')) unlinkCalledOnTmp = true;
    try { origUnlink(p); } catch (_) {}
  };

  try {
    delete require.cache[require.resolve('../electron/atomic-write')];
    const { atomicWriteSync, storageEvents } = require('../electron/atomic-write');

    const events = [];
    storageEvents.on('health', (ev) => events.push(ev));

    assert.throws(
      () => atomicWriteSync(dest, 'data'),
      (err) => err.code === 'ENOSPC',
      'copy-fallback ENOSPC should be re-thrown'
    );

    const copyEvent = events.find((e) => e.op === 'copy-fallback');
    assert.ok(copyEvent, 'expected a storage-health event with op=copy-fallback');
    assert.equal(copyEvent.code, 'ENOSPC');
    assert.equal(copyEvent.file, dest);
    assert.ok(unlinkCalledOnTmp, '.tmp file should still be cleaned up after copy failure');
  } finally {
    fs.renameSync = origRename;
    fs.copyFileSync = origCopy;
    fs.unlinkSync = origUnlink;
    delete require.cache[require.resolve('../electron/atomic-write')];
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test('ENOSPC on write: surfaces the error', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-test-'));
  const dest = path.join(tmpDir, 'output.json');

  const origWrite = fs.writeSync;

  fs.writeSync = (fd, data) => {
    const err = new Error('no space left on device');
    err.code = 'ENOSPC';
    throw err;
  };

  try {
    delete require.cache[require.resolve('../electron/atomic-write')];
    const { atomicWriteSync } = require('../electron/atomic-write');

    assert.throws(
      () => atomicWriteSync(dest, 'data'),
      (err) => err.code === 'ENOSPC',
      'ENOSPC should be re-thrown to the caller'
    );
  } finally {
    fs.writeSync = origWrite;
    delete require.cache[require.resolve('../electron/atomic-write')];
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});
