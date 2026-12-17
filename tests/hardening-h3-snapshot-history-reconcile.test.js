'use strict';

// Hardening H3 — Snapshot-history crash atomicity gap.
//
// BUG: saveAnalyticsData writes the daily snapshot file + SQLite mirror under
// LOCK_SNAPSHOT, releases that lock, then writes the history file under a
// SEPARATE LOCK_HISTORY. A process kill between the two leaves the snapshot
// file present for today but history JSON missing today's entry. History is a
// live read source (CHANNELS.DATA.HISTORY chart loads, AI context), so the
// day is silently absent until the next scrape rewrites it.
//
// FIX: loadHistory reconciles any per-date snapshot file whose date is not
// already in the history array — folding the snapshot content in as a history
// entry on read (in-memory only, no writes on the read path).
//
// Test structure:
//   T1 — crash reproduction (RED pre-fix, GREEN post-fix):
//        snapshot file present for date D, history file missing date D
//        → loadHistory must return an entry for D after the fix.
//   T2 — no-op control (GREEN pre+post):
//        normal save (both snapshot + history written) → loadHistory returns
//        exactly one entry for D, reconcile must not duplicate it.
//   T3 — tolerance: malformed snapshot file must not throw, valid history returned.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  installElectronStub,
  makeTempBase,
  freshDb,
  cleanup,
} = require('./helpers/concurrency');

// One base directory for the entire file (store modules cache dataDir at load time).
const BASE = makeTempBase('h3-snapshot-history');

// Install electron stub BEFORE any store/db module is required.
installElectronStub(BASE);

// Silence electron-log.
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) { /* ok */ }

// Now safe to require store modules.
const { saveAnalyticsData, loadHistory } = require('../electron/store/analytics-store');
const { dataDir } = require('../electron/store/shared/paths');

// Bootstrap the database once for the file.
const db = freshDb(BASE, 'h3-snapshot-history.sqlite');

process.on('exit', () => cleanup(BASE));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a deterministic local date key (YYYY-MM-DD) from a fixed Date object
 * using the same _localDateKey logic the store uses.
 */
function localDateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Fixed reference date for deterministic file names.
// Using a past date avoids any ambiguity with "today" in live saveAnalyticsData calls.
const DATE_D = new Date('2026-06-05T12:00:00');
const DATE_KEY_D = localDateKey(DATE_D);
const SCRAPED_AT_D = '2026-06-05T12:00:00.000Z';

const DATE_D_MINUS_1 = new Date('2026-06-04T12:00:00');
const DATE_KEY_D_MINUS_1 = localDateKey(DATE_D_MINUS_1);
const SCRAPED_AT_D_MINUS_1 = '2026-06-04T12:00:00.000Z';

/**
 * Write a snapshot file directly to disk (simulating the first half of a
 * saveAnalyticsData that was killed before writing history).
 */
function writeSnapshotDirect(accountId, platform, dateKey, content) {
  const dir = path.join(dataDir, accountId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${platform}-${dateKey}.json`),
    JSON.stringify(content, null, 2)
  );
}

/**
 * Write a history file directly to disk (bypassing saveAnalyticsData).
 */
function writeHistoryDirect(accountId, platform, entries) {
  const dir = path.join(dataDir, accountId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${platform}-history.json`),
    JSON.stringify(entries, null, 2)
  );
}

// ---------------------------------------------------------------------------
// T1 — Crash reproduction (RED pre-fix, GREEN post-fix)
//
// Simulate a crash between the snapshot write and the history write:
//   - snapshot file for date D is present on disk
//   - history file exists but does NOT contain date D
// loadHistory must return an entry for D (via reconcile) after the fix.
// ---------------------------------------------------------------------------

test('H3-T1 — crash-gap: snapshot present for D, history missing D → loadHistory reconciles D', () => {
  const accountId = 'h3-t1-acct';
  const platform = 'instagram';

  // Ensure account dir exists.
  const dir = path.join(dataDir, accountId);
  fs.mkdirSync(dir, { recursive: true });

  // History has a legitimate entry for D-1 (the previous day's scrape succeeded).
  const historyEntryDMinus1 = {
    followers: 100,
    followers_source: 'graph',
    recent_posts: [{ id: 'p1', date: DATE_KEY_D_MINUS_1 }],
    scraped_at: SCRAPED_AT_D_MINUS_1,
  };
  writeHistoryDirect(accountId, platform, [historyEntryDMinus1]);

  // Snapshot for D was written (first half of saveAnalyticsData succeeded)
  // but the process was killed before the history file was updated.
  const snapshotD = {
    followers: 123,
    followers_source: 'graph',
    recent_posts: [{ id: 'p2', date: DATE_KEY_D }],
    scraped_at: SCRAPED_AT_D,
  };
  writeSnapshotDirect(accountId, platform, DATE_KEY_D, snapshotD);

  // loadHistory must include an entry for date D after the fix.
  const history = loadHistory(accountId, platform);

  // Must contain both D-1 and D.
  const dMinus1Entries = history.filter(e => {
    try { return localDateKey(new Date(e.scraped_at)) === DATE_KEY_D_MINUS_1; }
    catch (_) { return false; }
  });
  const dEntries = history.filter(e => {
    try { return localDateKey(new Date(e.scraped_at)) === DATE_KEY_D; }
    catch (_) { return false; }
  });

  assert.equal(
    dEntries.length,
    1,
    `loadHistory must reconcile the crash-written snapshot and return exactly 1 entry for ${DATE_KEY_D}. ` +
    `Got ${dEntries.length}. This is the H3 gap — snapshot present but history missing date D.`
  );

  assert.equal(
    dEntries[0].followers,
    123,
    `reconciled entry for ${DATE_KEY_D} must carry the snapshot's followers value (123)`
  );

  assert.equal(
    dMinus1Entries.length,
    1,
    `loadHistory must still return the existing D-1 entry (got ${dMinus1Entries.length})`
  );
});

// ---------------------------------------------------------------------------
// T2 — No-op control (GREEN pre+post)
//
// A fully-consistent account where saveAnalyticsData wrote both snapshot + history
// for date D. loadHistory must return exactly one entry for D — the reconcile
// must not duplicate an already-present date.
// ---------------------------------------------------------------------------

test('H3-T2 — no-op control: history already contains D → reconcile produces no duplicate', () => {
  const accountId = 'h3-t2-acct';
  const platform = 'instagram';

  const dir = path.join(dataDir, accountId);
  fs.mkdirSync(dir, { recursive: true });

  // Both snapshot and history are consistent (normal post-save state).
  const entry = {
    followers: 456,
    followers_source: 'graph',
    recent_posts: [{ id: 'q1', date: DATE_KEY_D }],
    scraped_at: SCRAPED_AT_D,
  };
  writeSnapshotDirect(accountId, platform, DATE_KEY_D, entry);
  writeHistoryDirect(accountId, platform, [entry]);

  const history = loadHistory(accountId, platform);

  const dEntries = history.filter(e => {
    try { return localDateKey(new Date(e.scraped_at)) === DATE_KEY_D; }
    catch (_) { return false; }
  });

  assert.equal(
    dEntries.length,
    1,
    `loadHistory must return exactly 1 entry for ${DATE_KEY_D} when snapshot+history are consistent. ` +
    `Got ${dEntries.length} — reconcile incorrectly duplicated an already-present date.`
  );

  assert.equal(
    dEntries[0].followers,
    456,
    'the single reconciled entry must carry the original followers value (456)'
  );
});

// ---------------------------------------------------------------------------
// T3 — Tolerance: malformed snapshot file must not throw
//
// A snapshot file matching the date-filename pattern but containing invalid
// JSON must be skipped silently — loadHistory still returns the valid history
// entries without throwing.
// ---------------------------------------------------------------------------

test('H3-T3 — tolerance: malformed snapshot file does not throw and valid history is returned', () => {
  const accountId = 'h3-t3-acct';
  const platform = 'instagram';

  const dir = path.join(dataDir, accountId);
  fs.mkdirSync(dir, { recursive: true });

  // A good history entry for D-1.
  const goodEntry = {
    followers: 789,
    followers_source: 'graph',
    recent_posts: [],
    scraped_at: SCRAPED_AT_D_MINUS_1,
  };
  writeHistoryDirect(accountId, platform, [goodEntry]);

  // Write a malformed snapshot file for D (bad JSON).
  fs.writeFileSync(
    path.join(dir, `${platform}-${DATE_KEY_D}.json`),
    '{ this is not valid JSON !!!'
  );

  let history;
  assert.doesNotThrow(() => {
    history = loadHistory(accountId, platform);
  }, 'loadHistory must not throw when a snapshot file contains invalid JSON');

  assert.ok(Array.isArray(history), 'loadHistory must return an array even with a malformed snapshot');

  const dMinus1Entries = history.filter(e => {
    try { return localDateKey(new Date(e.scraped_at)) === DATE_KEY_D_MINUS_1; }
    catch (_) { return false; }
  });

  assert.equal(
    dMinus1Entries.length,
    1,
    `valid history entry for ${DATE_KEY_D_MINUS_1} must still be returned despite malformed snapshot`
  );

  // Date D must NOT appear (the malformed file should be skipped).
  const dEntries = history.filter(e => {
    try { return localDateKey(new Date(e.scraped_at)) === DATE_KEY_D; }
    catch (_) { return false; }
  });

  assert.equal(
    dEntries.length,
    0,
    `no entry for ${DATE_KEY_D} should be reconciled from a malformed snapshot (must be skipped silently)`
  );
});
