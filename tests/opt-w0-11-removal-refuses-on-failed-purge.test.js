'use strict';
// 2026-09-25 optimize-16 (w0-11 audit): a failed purge must refuse the whole
// removal — the artist stays in accounts.json, no tombstone, no folder delete.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '../electron/store/accounts-store.js'), 'utf8');
const MIRROR = fs.readFileSync(path.join(__dirname, '../electron/v2/ingest/accounts-mirror.js'), 'utf8');

test('mirrorPurgeAccountData returns the purge result', () => {
  assert.match(MIRROR, /function mirrorPurgeAccountData\(id\)[\s\S]*?return mirror\(/);
});

test('removeAccount purges before the tombstone and throws when the purge is not ok', () => {
  const body = SRC.slice(SRC.indexOf('async function removeAccount'));
  const iPurge = body.indexOf('mirrorPurgeAccountData(id)');
  const iTomb = body.indexOf('_readTombstonesRaw()');
  const iWrite = body.indexOf('_writeAccountsInternal(cur)');
  assert.ok(iPurge > 0 && iPurge < iTomb && iPurge < iWrite, 'purge runs first');
  assert.match(body.slice(iPurge, iTomb), /if \(!purge \|\| !purge\.ok\)\s*\{\s*throw new Error/);
});
