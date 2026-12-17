'use strict';
// win32 tolerances in atomic-write: rename retry + dir-fsync error tolerance.
// Platform and fs are stubbed; both are restored after each test.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { atomicWriteSync } = require('../electron/atomic-write');

function withWin32(fn) {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', desc); }
}
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'aw-win-')); }

test('win32: rename retries EPERM then succeeds', () => {
  const dir = tmpDir();
  const orig = fs.renameSync;
  let calls = 0;
  fs.renameSync = (a, b) => {
    calls++;
    if (calls < 3) { const e = new Error('busy'); e.code = 'EPERM'; throw e; }
    return orig(a, b);
  };
  try {
    withWin32(() => atomicWriteSync(path.join(dir, 'f.json'), '{"a":1}'));
    assert.equal(calls, 3);
    assert.equal(fs.readFileSync(path.join(dir, 'f.json'), 'utf8'), '{"a":1}');
  } finally { fs.renameSync = orig; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('win32: rename gives up after 5 retries and throws', () => {
  const dir = tmpDir();
  const orig = fs.renameSync;
  let calls = 0;
  fs.renameSync = () => { calls++; const e = new Error('busy'); e.code = 'EBUSY'; throw e; };
  try {
    assert.throws(() => withWin32(() => atomicWriteSync(path.join(dir, 'f.json'), 'x')), { code: 'EBUSY' });
    assert.equal(calls, 6);
  } finally { fs.renameSync = orig; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('non-win32: rename is not retried', () => {
  const dir = tmpDir();
  const orig = fs.renameSync;
  let calls = 0;
  fs.renameSync = () => { calls++; const e = new Error('perm'); e.code = 'EPERM'; throw e; };
  try {
    assert.throws(() => atomicWriteSync(path.join(dir, 'f.json'), 'x'), { code: 'EPERM' });
    assert.equal(calls, 1);
  } finally { fs.renameSync = orig; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('win32: directory fsync EISDIR/EPERM/EACCES is tolerated', () => {
  for (const code of ['EISDIR', 'EPERM', 'EACCES']) {
    const dir = tmpDir();
    const origOpen = fs.openSync;
    fs.openSync = (p, flags, ...r) => {
      if (p === dir && flags === 'r') { const e = new Error('dir'); e.code = code; throw e; }
      return origOpen(p, flags, ...r);
    };
    try {
      withWin32(() => atomicWriteSync(path.join(dir, 'f.json'), 'ok'));
      assert.equal(fs.readFileSync(path.join(dir, 'f.json'), 'utf8'), 'ok');
    } finally { fs.openSync = origOpen; fs.rmSync(dir, { recursive: true, force: true }); }
  }
});
