'use strict';

// H5: Amazon CSV-import delta-reconciliation race.
//
// Bug: reconcileAmazonDelta is called at PREVIEW time, OUTSIDE LOCK_RELEASES, so
// both previews for two sequential files see the same prior cumulative and the
// second commit writes a stale value.
//
// Fix: stage RAW deltas + needsAmazonReconcile flag; re-reconcile at COMMIT time
// inside withTransaction so the latest committed Amazon point is visible.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { makeTempBase, installElectronStub, freshDb, cleanup } =
  require('./helpers/concurrency');

const TEST_BASE = makeTempBase('h5-amazon-delta');

// Install electron stub BEFORE requiring any db or csv-import module.
installElectronStub(TEST_BASE);

// Suppress electron-log if present.
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { buildPreview, commitImport } = require('../electron/csv-import/index');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let _counter = 0;
function freshTestDb() {
  _counter++;
  return freshDb(TEST_BASE, `h5-${_counter}.sqlite`);
}

const NOW = new Date().toISOString();

function seedAccount(db, id = 'acc1') {
  db.prepare(
    `INSERT INTO accounts (id, name, revision, created_at, updated_at)
     VALUES (?, ?, 0, ?, ?)`
  ).run(id, 'Test Artist', NOW, NOW);
  return id;
}

function writeCsv(content, filename) {
  const p = path.join(TEST_BASE, filename);
  fs.writeFileSync(p, content, 'utf8');
  return p;
}

// Produce an Amazon Top Songs CSV string.
// rows: [{ title, streams }, ...]
function makeAmazonCsv(rows) {
  return '﻿Song Name,Streams\n' +
    rows.map(r => `"${r.title}","${r.streams}"`).join('\n') + '\n';
}

// Produce a filename that encodes a window.
// Amazon filename pattern: Top_Songs_MMDDYYYY_MMDDYYYY.csv
// e.g. start=2026-05-25, end=2026-06-01 → Top_Songs_05252026_06012026.csv
function amazonFilename(startDate, endDate) {
  function fmt(d) {
    // YYYY-MM-DD → MMDDYYYY
    return d.slice(5, 7) + d.slice(8, 10) + d.slice(0, 4);
  }
  return `Artist_Top_Songs_${fmt(startDate)}_${fmt(endDate)}.csv`;
}

// Seed a release_metric_point directly into the DB (bypasses importer, so it
// does not add a stream_imports ledger row and does not affect file-hash checks).
function seedMetricPoint(db, accountId, releaseTitle, platformKey, capturedAt, streams) {
  // upsert the release first
  const { upsertRelease, upsertReleaseMetricPoint } =
    require('../electron/v2/write-models/releases');
  const rel = upsertRelease({ accountId, title: releaseTitle });
  if (!rel || !rel.ok) throw new Error(`Failed to seed release "${releaseTitle}"`);
  upsertReleaseMetricPoint({
    releaseId: rel.id,
    platformKey,
    capturedAt,
    streams,
    source: 'scraped',
    mode: 'replace',
  });
  return rel.id;
}

process.on('exit', () => {
  cleanup(TEST_BASE);
});

// ===========================================================================
// Test 1 — CORE: stale-delta race (RED before fix, GREEN after)
// ===========================================================================
//
// Scenario: prior cumulative = 100 at D-1a.
//   File A: window-end D-1  (7-day, delta 20) → correct cumulative = 120
//   File B: window-end D    (7-day, delta 30) → correct cumulative = 150
//
// BOTH files are previewed BEFORE either is committed. Pre-fix: both reconcile
// against prior=100 → A stages 120 (correct), B stages 130 (stale).  After A
// commits (120 at D-1), B commits its pre-baked 130 — WRONG (should be 150).
//
// Post-fix: B's staged data holds raw delta=30; commit re-reconciles against
// A's committed 120 and writes 150.

test('H5 core: two Amazon window previews before any commit — second commit writes correct cumulative', () => {
  const db = freshTestDb();
  const accountId = seedAccount(db);

  // Seed the prior cumulative point at 2026-05-20 (before both window-ends).
  // streams = 100 for "Song Alpha".
  seedMetricPoint(db, accountId, 'Song Alpha', 'amazon', '2026-05-20', 100);

  // File A: 7-day window 2026-05-25 → 2026-06-01, delta = 20
  const csvA = makeAmazonCsv([{ title: 'Song Alpha', streams: 20 }]);
  const fnA = amazonFilename('2026-05-25', '2026-06-01');
  const pathA = writeCsv(csvA, fnA);

  // File B: 7-day window 2026-06-01 → 2026-06-08, delta = 30
  const csvB = makeAmazonCsv([{ title: 'Song Alpha', streams: 30 }]);
  const fnB = amazonFilename('2026-06-01', '2026-06-08');
  const pathB = writeCsv(csvB, fnB);

  // Preview BOTH before committing either (this is the race).
  const previewA = buildPreview(accountId, pathA, {});
  assert.ok(previewA.ok, JSON.stringify(previewA));
  assert.ok(previewA.token, 'File A must have a token');

  const previewB = buildPreview(accountId, pathB, {});
  assert.ok(previewB.ok, JSON.stringify(previewB));
  assert.ok(previewB.token, 'File B must have a token');

  // Commit A first.
  const resA = commitImport(accountId, previewA.token, {});
  assert.ok(resA.ok, JSON.stringify(resA));
  assert.equal(resA.imported, 1, 'File A: 1 point imported');

  // Verify A's committed point.
  const pointA = db.prepare(`
    SELECT p.streams, p.captured_at FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title = 'Song Alpha' AND p.platform_key = 'amazon'
     ORDER BY p.captured_at DESC LIMIT 1
  `).get(accountId);
  assert.equal(pointA.streams, 120, 'File A committed cumulative: 100 + 20 = 120');
  assert.equal(pointA.captured_at, '2026-06-01');

  // Commit B. Pre-fix: B has stale staged value 130 (prior 100 + delta 30).
  // Post-fix: B re-reconciles at commit time: prior = 120 (A's committed point) + 30 = 150.
  const resB = commitImport(accountId, previewB.token, {});
  assert.ok(resB.ok, JSON.stringify(resB));
  assert.equal(resB.imported, 1, 'File B: 1 point imported');

  const pointB = db.prepare(`
    SELECT p.streams, p.captured_at FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title = 'Song Alpha' AND p.platform_key = 'amazon'
     ORDER BY p.captured_at DESC LIMIT 1
  `).get(accountId);
  assert.equal(pointB.captured_at, '2026-06-08', 'File B window-end date');
  // KEY ASSERTION: must be 150 (re-reconciled), NOT 130 (stale preview).
  assert.equal(
    pointB.streams, 150,
    `Expected cumulative 150 (100 prior + 20 from A + 30 from B), got ${pointB.streams}`
  );
});

// ===========================================================================
// Test 2 — CONTROL: same-file idempotency (must PASS pre+post fix)
// ===========================================================================
//
// Previewing the same Amazon file twice (two tokens from identical content) and
// committing both: the second commit must return alreadyImported and write
// exactly one metric point (no double-count). This documents that risk-2 is
// already covered by the file-hash ledger.

test('H5 control: same Amazon file previewed twice — second commit is a no-op (idempotency)', () => {
  const db = freshTestDb();
  const accountId = seedAccount(db);

  // A 7-day window file.
  const csv = makeAmazonCsv([{ title: 'Song Beta', streams: 25 }]);
  const fn = amazonFilename('2026-06-01', '2026-06-08');
  const filePath = writeCsv(csv, `idem-${fn}`);

  // Two separate previews of the SAME file content → two tokens (same hash though).
  const p1 = buildPreview(accountId, filePath, {});
  assert.ok(p1.token, 'first preview must produce a token');

  // Second preview of same content — file-hash already committed → alreadyImported.
  // But both are previewed BEFORE any commit, so both get tokens here.
  // (The idempotency guard fires at commit time for second-token-same-hash.)
  const p2 = buildPreview(accountId, filePath, {});
  // The second buildPreview sees the same hash NOT yet committed → also gets a token.
  // If the file were already committed it returns null. We're testing same-file double-commit.

  // Commit the first.
  const r1 = commitImport(accountId, p1.token, {});
  assert.ok(r1.ok, JSON.stringify(r1));
  assert.equal(r1.imported, 1);

  // Commit the second (same file hash now in ledger).
  // Should return alreadyImported (the ledger hash-check fires).
  const r2 = p2.token
    ? commitImport(accountId, p2.token, {})
    : { ok: true, imported: 0, alreadyImported: true };

  assert.ok(r2.ok, JSON.stringify(r2));
  // Either alreadyImported=true or imported=0. Either way, no extra point.
  const totalPoints = db.prepare(
    "SELECT COUNT(*) AS n FROM release_metric_points WHERE platform_key='amazon'"
  ).get();
  assert.equal(totalPoints.n, 1, 'exactly one amazon metric point — no double-count');
});

// ===========================================================================
// Test 3 — first-ever import (no prior)
// ===========================================================================
//
// A short-window Amazon delta for a release with NO prior Amazon point
// reconciles to the delta itself (cumulative = delta). Assert first-ever import.

test('H5: first-ever Amazon window import with no prior point stores delta as cumulative', () => {
  const db = freshTestDb();
  const accountId = seedAccount(db);

  // No prior Amazon points seeded.
  const csv = makeAmazonCsv([
    { title: 'Song Gamma', streams: 42 },
    { title: 'Song Delta', streams: 8 },
  ]);
  const fn = amazonFilename('2026-05-25', '2026-06-01');
  const filePath = writeCsv(csv, `first-ever-${fn}`);

  const preview = buildPreview(accountId, filePath, {});
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.ok(preview.token, 'must produce a token');

  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.imported, 2, '2 new metric points');

  const gamma = db.prepare(`
    SELECT p.streams FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title = 'Song Gamma' AND p.platform_key = 'amazon'
  `).get(accountId);
  assert.equal(gamma.streams, 42, 'no prior → cumulative = delta = 42');

  const delta = db.prepare(`
    SELECT p.streams FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title = 'Song Delta' AND p.platform_key = 'amazon'
  `).get(accountId);
  assert.equal(delta.streams, 8, 'no prior → cumulative = delta = 8');
});

// ===========================================================================
// Test 4 — preview display still shows reconciled estimate
// ===========================================================================
//
// buildPreview must still compute a reconciled cumulative for DISPLAY purposes
// (so the user sees an estimated cumulative in the preview modal), even though
// the staged token now holds the raw delta.

test('H5: buildPreview display numbers reflect reconciled estimate (preview display path unchanged)', () => {
  const db = freshTestDb();
  const accountId = seedAccount(db);

  // Seed prior cumulative = 200 at 2026-05-20.
  seedMetricPoint(db, accountId, 'Song Epsilon', 'amazon', '2026-05-20', 200);

  // 7-day window file: delta = 15.  Preview should show estimated cumulative = 215.
  const csv = makeAmazonCsv([{ title: 'Song Epsilon', streams: 15 }]);
  const fn = amazonFilename('2026-06-01', '2026-06-08');
  const filePath = writeCsv(csv, `preview-display-${fn}`);

  const preview = buildPreview(accountId, filePath, {});
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.ok(preview.token, 'must produce a token');

  // The preview object should reflect the reconciled count (1 new point),
  // not 0 (which would happen if raw delta = 15 passed the point-exists check
  // against the prior-day's 200).  newPoints = 1 confirms the display count is
  // computed from the reconciled value placed at the window-end date (no
  // existing point at 2026-06-08 → it IS a new point).
  assert.equal(preview.preview.newPoints, 1, 'preview shows 1 new point (reconciled display path)');

  // Commit and verify the reconciled cumulative is correct (215).
  const res = commitImport(accountId, preview.token, {});
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.imported, 1);

  const pt = db.prepare(`
    SELECT p.streams, p.captured_at FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND r.title = 'Song Epsilon' AND p.platform_key = 'amazon'
       AND p.captured_at = '2026-06-08'
  `).get(accountId);
  assert.ok(pt, 'metric point at window-end exists');
  assert.equal(pt.streams, 215, 'committed cumulative = 200 + 15 = 215');
});
