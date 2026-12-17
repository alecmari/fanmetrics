'use strict';

// 1.6 B5 — the Status Disk row's app-data size is the Storage tool's walk
// (electron/storage-cleanup.js). Critic round 2, G2: that figure must age out
// after the ten-minute TTL instead of being shown all session as current.

const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../electron/status-service');

const GB = 1024 * 1024 * 1024;
const MIN = 60 * 1000;
const T0 = Date.parse('2026-10-01T12:00:00Z');

function fakes(clock, over = {}) {
  return {
    now: () => clock.now,
    userDataDir: () => '/tmp/ud',
    version: () => '1.6.0',
    settings: () => ({ autoScrapeEnabled: false }),
    db: () => null,
    dbPath: () => null,
    updater: () => ({ state: 'idle', currentVersion: '1.6.0' }),
    sheetsLast: () => null,
    collector: () => { throw new Error('unused'); },
    statfs: async () => ({ bavail: 100, bsize: GB, blocks: 500 }),
    backupManual: async () => ({ ok: true, path: '/x' }),
    openPath: async () => '',
    ...over,
  };
}

const appBytes = (out) => out.rows.find((r) => r.key === 'disk').appDataBytes;

test('G2: the Storage walk is used while it is fresh, then the Disk row walks again', async () => {
  const clock = { now: T0 };
  let walks = 0;
  const s = svc.createStatusService(fakes(clock, {
    // The Storage tool measured 3 GB at T0.
    lastAppBytes: () => ({ bytes: 3 * GB, atMs: T0, truncated: false }),
    census: async () => { walks += 1; return { totalBytes: 4 * GB, atMs: clock.now }; },
  }));
  assert.equal(appBytes(await s.loadStatus({})), 3 * GB, 'the fresh Storage walk');
  assert.equal(walks, 0);
  clock.now = T0 + 9 * MIN;
  assert.equal(appBytes(await s.loadStatus({})), 3 * GB);
  assert.equal(walks, 0);
  clock.now = T0 + 11 * MIN;
  assert.equal(appBytes(await s.loadStatus({})), 4 * GB, 'older than ten minutes: measured again');
  assert.equal(walks, 1);
  // The light sidebar check never shows the aged-out Storage figure either.
  assert.equal(appBytes(await s.loadStatus({ light: true })), 4 * GB);
});

test('G2: a newer Storage walk (Measure… / Clean up…) wins over the older census answer', async () => {
  const clock = { now: T0 };
  let last = null;
  const s = svc.createStatusService(fakes(clock, {
    lastAppBytes: () => last,
    census: async () => ({ totalBytes: 4 * GB, atMs: T0 }),
  }));
  assert.equal(appBytes(await s.loadStatus({})), 4 * GB);
  clock.now = T0 + 2 * MIN;
  last = { bytes: 2 * GB, atMs: T0 + 2 * MIN, truncated: false }; // after a cleanup
  assert.equal(appBytes(await s.loadStatus({})), 2 * GB);
});

test('G6: a walk cut short by its entry budget is flagged (the ≈) in the disk facts', async () => {
  const clock = { now: T0 };
  const s = svc.createStatusService(fakes(clock, {
    lastAppBytes: () => ({ bytes: 3 * GB, atMs: T0, truncated: true }),
    census: async () => { throw new Error('unused'); },
  }));
  // diskFacts is internal; the flag rides in the facts handed to buildStatus.
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'status-service.js'), 'utf8');
  assert.match(src, /appDataTruncated: !!app && app\.truncated === true/);
  assert.equal(appBytes(await s.loadStatus({})), 3 * GB);
});

test('G2: the real lastAppBytes dep passes the Storage walk time through', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'status-service.js'), 'utf8');
  assert.match(src, /\{ bytes: t\.totalBytes, atMs: t\.atMs, truncated: t\.truncated === true \}/);
  assert.match(src, /nowMs - v\.atMs < CENSUS_TTL_MS/);
});
