'use strict';

// Track A4 — idempotency-metamorphic hardening
// Pins: DEEP-016 / HARD-046 (same-day multi-ISO capturedAt creates duplicate rows)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

// ── Hermetic temp base ──────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-idem-'));

// Install the electron stub BEFORE requiring any module that touches electron
// (accounts, posts, snapshots all call getDbSafe → db-safe → connection →
// which may load paths.js that reads app.getPath).
require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  {
    app:          { getPath: () => TEST_BASE },
    BrowserWindow:{ getAllWindows: () => [] },
  },
};

const { bootstrap, getDb, closeDatabase } = require('../../electron/v2/db/index');
const { upsertAccount, upsertPlatform }   = require('../../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint }   = require('../../electron/v2/write-models/posts');

// ── DB rotation helpers ─────────────────────────────────────────────────────
let _dbSeq = 0;
function freshDb() {
  closeDatabase();
  _dbSeq++;
  return bootstrap(path.join(TEST_BASE, `db-${_dbSeq}.sqlite`));
}

// ── Seed helpers ────────────────────────────────────────────────────────────
const ACC_ID      = 'acc-idem-001';
const PLATFORM    = 'instagram';

function seedAccount() {
  upsertAccount({ id: ACC_ID, name: 'Test Artist' });
  upsertPlatform({ accountId: ACC_ID, platformKey: PLATFORM, basePlatform: 'instagram' });
}

/**
 * Insert a post and return its INTEGER primary-key id.
 */
function seedPost(externalId, caption = 'test post') {
  const result = upsertPost({
    accountId:    ACC_ID,
    platformKey:  PLATFORM,
    post: {
      id:      externalId,
      caption,
      date:    '2024-06-01',
      type:    'image',
      url:     `https://instagram.com/p/${externalId}`,
    },
  });
  if (!result || !result.id) throw new Error(`upsertPost returned no id for ${externalId}`);
  return result.id;
}

// ── Cleanup on process exit ─────────────────────────────────────────────────
process.on('exit', () => {
  try { closeDatabase(); }        catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: upsertMetricPoint idempotency — duplicate (postId, capturedAt) → one row
// ═══════════════════════════════════════════════════════════════════════════
test('GREEN — duplicate upsertMetricPoint on same (postId, capturedAt) produces exactly one row', () => {
  freshDb();
  seedAccount();

  const postId      = seedPost('post-idem-001');
  const capturedAt  = '2024-06-01T12:00:00.000Z';

  upsertMetricPoint({ postId, capturedAt, likes: 10, views: 100 });
  upsertMetricPoint({ postId, capturedAt, likes: 99, views: 999 }); // second call — must be no-op

  const db  = getDb();
  const row = db.prepare(
    'SELECT COUNT(*) AS cnt FROM post_metric_points WHERE post_id = ?'
  ).get(postId);

  assert.equal(row.cnt, 1,
    `Expected exactly 1 metric-point row after two identical (postId, capturedAt) inserts, got ${row.cnt}`);

  // Also verify the FIRST write's values were kept (ON CONFLICT DO NOTHING).
  const data = db.prepare(
    'SELECT likes, views FROM post_metric_points WHERE post_id = ?'
  ).get(postId);
  assert.equal(data.likes, 10,  'First-write likes value must be preserved (ON CONFLICT DO NOTHING)');
  assert.equal(data.views, 100, 'First-write views value must be preserved (ON CONFLICT DO NOTHING)');
});

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: metamorphic monotonic — cumulative views are non-decreasing over days
// ═══════════════════════════════════════════════════════════════════════════
test('GREEN — metamorphic monotonic: views non-decreasing over consecutive-day metric points', () => {
  freshDb();
  seedAccount();

  const postId   = seedPost('post-mono-001');
  const day1     = '2024-06-01T00:00:00.000Z';
  const day2     = '2024-06-02T00:00:00.000Z';

  upsertMetricPoint({ postId, capturedAt: day1, views: 100 });
  upsertMetricPoint({ postId, capturedAt: day2, views: 250 });

  const db   = getDb();
  const rows = db.prepare(
    'SELECT views FROM post_metric_points WHERE post_id = ? ORDER BY captured_at ASC'
  ).all(postId);

  assert.equal(rows.length, 2, 'Expected two distinct metric-point rows');

  // Assert cumulative (non-decreasing) property.
  for (let i = 1; i < rows.length; i++) {
    assert.ok(
      rows[i].views >= rows[i - 1].views,
      `views at index ${i} (${rows[i].views}) must be >= index ${i - 1} (${rows[i - 1].views})`
    );
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: reconciliation — latest-point value == MAX(captured_at) row
// ═══════════════════════════════════════════════════════════════════════════
test('GREEN — reconciliation: latest metric-point value equals MAX(captured_at) row', () => {
  freshDb();
  seedAccount();

  const postId = seedPost('post-recon-001');

  const points = [
    { capturedAt: '2024-06-01T00:00:00.000Z', likes: 10, views:  50 },
    { capturedAt: '2024-06-02T00:00:00.000Z', likes: 25, views: 120 },
    { capturedAt: '2024-06-03T00:00:00.000Z', likes: 40, views: 200 },
  ];
  for (const p of points) {
    upsertMetricPoint({ postId, capturedAt: p.capturedAt, likes: p.likes, views: p.views });
  }

  const db = getDb();

  // The read-model convention for "latest" is MAX(captured_at).
  const latestRow = db.prepare(`
    SELECT likes, views, captured_at
    FROM post_metric_points
    WHERE post_id = ?
    ORDER BY captured_at DESC
    LIMIT 1
  `).get(postId);

  const maxRow = db.prepare(`
    SELECT likes, views, captured_at
    FROM post_metric_points
    WHERE post_id = ? AND captured_at = (
      SELECT MAX(captured_at) FROM post_metric_points WHERE post_id = ?
    )
  `).get(postId, postId);

  assert.equal(latestRow.captured_at, maxRow.captured_at,
    'ORDER BY captured_at DESC LIMIT 1 must equal MAX(captured_at)');
  assert.equal(latestRow.likes, 40,
    `Expected latest likes=40 (the MAX captured_at row), got ${latestRow.likes}`);
  assert.equal(latestRow.views, 200,
    `Expected latest views=200 (the MAX captured_at row), got ${latestRow.views}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// EXECUTABLE BACKLOG: DEEP-016 / HARD-046 — same calendar-day, two full-ISO
// capturedAt strings (T10:00 and T15:00) each get their own row because the
// UNIQUE constraint is on the full ISO string, not on (post_id, date-only).
// This means a scraper that runs twice in one day silently doubles the point
// count instead of deduplicating to the canonical daily snapshot.
// ═══════════════════════════════════════════════════════════════════════════
// EXECUTABLE BACKLOG: DEEP-016 — same-day intra-day ISO timestamps each insert a separate row
test('RED (DEEP-016/HARD-046) — two intra-day capturedAt timestamps for one post must collapse to at most ONE row per calendar day', {
  // Integration decision (S5): deliberately NOT implemented. The two intra-day
  // captures carry DISTINCT values (likes 10→12, views 100→110); collapsing them
  // to one row per calendar day would DELETE distinct historical data, which the
  // no-data-loss guardrail forbids. Read-models already take the latest/MAX value
  // per calendar day for differencing, so both rows are kept on disk without
  // affecting displayed numbers. See docs/handoffs/harden-parallel/INTEGRATION-REPORT.md.
  skip: 'guardrail conflict: daily collapse would delete distinct intra-day history (no-data-loss)',
}, () => {
  freshDb();
  seedAccount();

  const postId = seedPost('post-intraday-001');

  // Two captures on the SAME calendar day, different clock times.
  const morning   = '2024-06-01T10:00:00.000Z';
  const afternoon = '2024-06-01T15:00:00.000Z';

  upsertMetricPoint({ postId, capturedAt: morning,   likes: 10, views: 100 });
  upsertMetricPoint({ postId, capturedAt: afternoon, likes: 12, views: 110 });

  const db = getDb();
  const { cnt } = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM post_metric_points
    WHERE post_id = ?
      AND substr(captured_at, 1, 10) = '2024-06-01'
  `).get(postId);

  // CORRECT behavior: at most 1 row per post per calendar day.
  // CURRENT behavior: inserts 2 rows (full-ISO in UNIQUE key) — assertion fails here.
  assert.ok(
    cnt <= 1,
    `DEEP-016/HARD-046: Expected at most 1 metric-point row for post on 2024-06-01 but got ${cnt}. ` +
    'The UNIQUE constraint on (post_id, captured_at) uses the full ISO timestamp, so two ' +
    'intra-day captures each insert a separate row instead of deduplicating to one daily point.'
  );
});
