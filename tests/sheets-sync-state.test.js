'use strict';

// Stage 3 (hardening, fix #9) — auto-sync failures must be recorded durably and
// surfaced, not swallowed. This covers the persisted last-sync status: the pure
// summarizer over a runSheetsSync `results` array (incl. partial ok:false rows)
// and a hard thrown error, plus a record -> read round-trip.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Silence electron-log before requiring the module.
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) { /* ok */ }

const { _summarize, recordSheetsSync, readSheetsSyncState } = require('../electron/sheets-sync-state');

const AT = '2026-06-02T12:00:00.000Z';

test('_summarize: all-ok results -> ok:true, no error', () => {
  const s = _summarize({ accountId: 'a1', at: AT, results: [
    { accountId: 'a1', artist: 'Elias', ok: true },
    { accountId: null, artist: '(followers overview)', ok: true },
  ] });
  assert.equal(s.ok, true);
  assert.equal(s.failedCount, 0);
  assert.equal(s.syncedCount, 2);
  assert.equal(s.error, undefined);
  assert.equal(s.at, AT);
});

test('_summarize: a PARTIAL per-tab failure -> ok:false with the failure captured', () => {
  const s = _summarize({ at: AT, results: [
    { artist: 'Elias', ok: true },
    { artist: '(listeners view)', ok: false, error: 'Sheets 503' },
  ] });
  assert.equal(s.ok, false);
  assert.equal(s.failedCount, 1);
  assert.equal(s.syncedCount, 1);
  assert.deepEqual(s.failures, [{ artist: '(listeners view)', error: 'Sheets 503' }]);
  assert.equal(s.error, 'Sheets 503');
});

test('_summarize: a hard thrown error -> ok:false with the message', () => {
  const s = _summarize({ accountId: 'a1', at: AT, error: new Error('token expired') });
  assert.equal(s.ok, false);
  assert.equal(s.failedCount, 1);
  assert.equal(s.error, 'token expired');
  assert.equal(s.failures[0].error, 'token expired');
});

test('_summarize: caps the failures list to 20 entries', () => {
  const results = Array.from({ length: 40 }, (_, i) => ({ artist: `A${i}`, ok: false, error: `e${i}` }));
  const s = _summarize({ at: AT, results });
  assert.equal(s.failedCount, 40);
  assert.equal(s.failures.length, 20);
});

test('record -> read round-trip persists the status to the given path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-state-'));
  const statePath = path.join(dir, 'sheets-sync-state.json');
  try {
    // First a failure...
    const failRec = recordSheetsSync({ accountId: 'a1', at: AT, error: new Error('boom'), statePath });
    assert.equal(failRec.ok, false);
    const readBack = readSheetsSyncState(statePath);
    assert.equal(readBack.ok, false);
    assert.equal(readBack.error, 'boom');

    // ...then a clean run clears it to ok:true (the next read shows recovered).
    recordSheetsSync({ accountId: 'a1', at: '2026-06-02T13:00:00.000Z', results: [{ artist: 'Elias', ok: true }], statePath });
    const recovered = readSheetsSyncState(statePath);
    assert.equal(recovered.ok, true);
    assert.equal(recovered.error, undefined);
    assert.equal(recovered.at, '2026-06-02T13:00:00.000Z');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readSheetsSyncState: missing file -> null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-state-'));
  try {
    assert.equal(readSheetsSyncState(path.join(dir, 'does-not-exist.json')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
