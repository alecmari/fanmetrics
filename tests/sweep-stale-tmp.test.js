'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { sweepStaleTmp } = require('../electron/atomic-write');

function mkTmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-test-'));
}

function writeOld(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, 'x');
  const old = new Date(Date.now() - 5 * 60 * 1000); // 5 minutes ago
  fs.utimesSync(filePath, old, old);
}

function writeFresh(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, 'x');
  // mtime = now (default)
}

test('sweepStaleTmp: recursive — removes old .tmp files in nested dirs', () => {
  const root = mkTmpRoot();
  const a = path.join(root, '.settings.abcd.tmp');
  const b = path.join(root, 'sub', '.history.ef01.tmp');
  const c = path.join(root, 'sub', 'deep', '.index.2345.tmp');
  writeOld(a); writeOld(b); writeOld(c);

  const result = sweepStaleTmp([root]);
  assert.equal(result.swept, 3);
  assert.equal(result.failed, 0);
  assert.ok(!fs.existsSync(a));
  assert.ok(!fs.existsSync(b));
  assert.ok(!fs.existsSync(c));

  fs.rmSync(root, { recursive: true, force: true });
});

test('sweepStaleTmp: mtime guard — fresh .tmp files are not removed', () => {
  const root = mkTmpRoot();
  const fresh = path.join(root, 'sub', '.post-index.abcd.tmp');
  writeFresh(fresh);

  const result = sweepStaleTmp([root]); // maxAgeMs=60000, file is ~0ms old
  assert.equal(result.swept, 0);
  assert.ok(fs.existsSync(fresh));

  fs.rmSync(root, { recursive: true, force: true });
});

test('sweepStaleTmp: non-.tmp files are left alone', () => {
  const root = mkTmpRoot();
  const keep = path.join(root, 'settings.json');
  writeOld(keep);

  const result = sweepStaleTmp([root]);
  assert.equal(result.swept, 0);
  assert.ok(fs.existsSync(keep));

  fs.rmSync(root, { recursive: true, force: true });
});

test('sweepStaleTmp: recursive:false — only sweeps the given dir, not subdirs', () => {
  const root = mkTmpRoot();
  const top = path.join(root, '.settings.0000.tmp');
  const sub = path.join(root, 'sub', '.history.1111.tmp');
  writeOld(top); writeOld(sub);

  const result = sweepStaleTmp([root], { recursive: false });
  assert.equal(result.swept, 1);
  assert.ok(!fs.existsSync(top), 'top-level tmp should be removed');
  assert.ok(fs.existsSync(sub), 'subdir tmp should be left alone');

  fs.rmSync(root, { recursive: true, force: true });
});

test('sweepStaleTmp: symlink to directory is not followed (no infinite loop)', () => {
  const root = mkTmpRoot();
  const old = path.join(root, '.a.tmp');
  writeOld(old);
  try {
    // Create a symlink that points back to root — cycle
    fs.symlinkSync(root, path.join(root, 'cycle'));
  } catch (_) {
    // Skip if symlinks not supported (Windows without privileges)
    fs.rmSync(root, { recursive: true, force: true });
    return;
  }

  // Should complete without hanging and still sweep the one real file
  const result = sweepStaleTmp([root]);
  assert.equal(result.swept, 1);
  assert.ok(!fs.existsSync(old));

  fs.rmSync(root, { recursive: true, force: true });
});

test('sweepStaleTmp: back-compat numeric second arg', () => {
  const root = mkTmpRoot();
  const old = path.join(root, '.x.tmp');
  writeOld(old); // 5 minutes old — well past any sane maxAgeMs

  // Old signature: sweepStaleTmp(dirs, maxAgeMs)
  const result = sweepStaleTmp([root], 60000); // maxAge=60s, file is 5min old → swept
  assert.equal(result.swept, 1);
  assert.ok(!fs.existsSync(old));

  fs.rmSync(root, { recursive: true, force: true });
});

test('sweepStaleTmp: nonexistent dir does not throw', () => {
  const result = sweepStaleTmp(['/nonexistent/path/that/does/not/exist']);
  assert.equal(result.swept, 0);
});
