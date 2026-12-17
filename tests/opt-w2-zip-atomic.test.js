'use strict';

// 2026-09-25 optimize-16 (store audit, older finding): writeZip is atomic.
// A failed write never truncates the previous export, and the result reads back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zip = require('../electron/shared/zip.js');

test('writeZip replaces the file whole and leaves no tmp sibling', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-atomic-'));
  const out = path.join(dir, 'export.zip');
  fs.writeFileSync(out, 'OLD EXPORT');
  const n = zip.writeZip(out, [{ name: 'a.txt', data: Buffer.from('hello') }]);
  assert.equal(fs.statSync(out).size, n);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  const entries = zip.readZipEntries(out);
  const a = (Array.isArray(entries) ? entries : Object.values(entries)).find((e) => e && (e.name === 'a.txt'));
  assert.ok(a, 'entry reads back');
});

test('the zip writer no longer opens the target for truncation', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'shared', 'zip.js'), 'utf8');
  assert.doesNotMatch(src, /openSync\(outPath, 'w'\)/);
  assert.match(src, /atomicWriteSync\(outPath/);
});
