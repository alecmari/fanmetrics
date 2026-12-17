'use strict';

// Stage 4 (hardening, fix #8) — the CSV importer's captured-date key must use the
// SAME LOCAL-date convention as the scraper's daily_snapshots.snapshot_date
// (built by toDateKey). The old todayDate() used toISOString() (UTC), so a
// negative-UTC-offset evening import landed on tomorrow's date and double-counted
// / failed to dedup against the same-evening scraped snapshot.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-date-test-'));

// Minimal Electron/electron-log stubs so requiring the importer module loads.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* ok */ }

const { toDateKey } = require('../electron/v2/db/helpers/timestamps');
const { __test } = require('../electron/csv-import/index');
const { todayDate } = __test;

test('import captured-date equals the scraper date convention (toDateKey) for any instant', () => {
  const samples = [
    new Date('2026-06-02T23:30:00'),
    new Date('2026-01-01T04:30:00Z'),
    new Date('2026-12-31T22:15:00'),
    new Date('2026-03-08T02:30:00'),
    new Date(),
  ];
  for (const d of samples) {
    assert.equal(todayDate(d), toDateKey(d), `import date must match scraper date for ${d.toISOString()}`);
  }
});

test('import captured-date is the LOCAL calendar day (getFullYear/Month/Date), not the UTC slice', () => {
  // A local-time evening instant: its LOCAL date is the day it was typed. The fix
  // makes todayDate track that local day regardless of the runner timezone.
  const d = new Date('2026-06-02T23:30:00'); // parsed in the runner's local tz
  const localKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.equal(todayDate(d), localKey);
});

test('same-evening import and scraped snapshot share a date key (would dedup, no double point)', () => {
  // Simulate the scrape and the CSV import happening at the same local evening:
  // both derive their date the same way, so the importer's captured_at dedups
  // against the scraper's snapshot_date instead of landing a day apart.
  const evening = new Date('2026-06-02T21:45:00');
  const scraperSnapshotDate = toDateKey(evening);
  const importCapturedDate = todayDate(evening);
  assert.equal(importCapturedDate, scraperSnapshotDate);
});

process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {} });
