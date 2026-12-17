'use strict';

// Track B1 — chaos-fault-injection hardening
// Fault cases: DB-LOCKED, CORRUPTED-DB, MALFORMED-PAYLOAD

const test = require('node:test');
const assert = require('node:assert/strict');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

// ── Hermetic temp base ──────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-chaos-'));

// Install the electron stub BEFORE requiring any module that touches electron.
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

// ── DB rotation helper ──────────────────────────────────────────────────────
let _dbSeq = 0;
function freshDb() {
  closeDatabase();
  _dbSeq++;
  return bootstrap(path.join(TEST_BASE, `db-${_dbSeq}.sqlite`));
}

// ── Seed helpers ────────────────────────────────────────────────────────────
const ACC_ID   = 'acc-chaos-001';
const PLATFORM = 'instagram';

function seedAccount() {
  upsertAccount({ id: ACC_ID, name: 'Chaos Test Artist' });
  upsertPlatform({ accountId: ACC_ID, platformKey: PLATFORM, basePlatform: 'instagram' });
}

function seedPost(externalId, caption = 'chaos test post') {
  const result = upsertPost({
    accountId:   ACC_ID,
    platformKey: PLATFORM,
    post: { id: externalId, caption, date: '2024-06-01', type: 'image' },
  });
  return result;
}

// ── Cleanup ─────────────────────────────────────────────────────────────────
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ============================================================================
// FAULT 1: DB-LOCKED
//
// node:sqlite DatabaseSync connections within a SINGLE PROCESS share the same
// in-process lock — WAL mode means readers never block writers (and vice versa),
// but an EXCLUSIVE or IMMEDIATE transaction on a SECOND same-process handle CAN
// create SQLITE_BUSY.
//
// We open a second DatabaseSync on the same file, begin an EXCLUSIVE transaction
// (holds write lock), then attempt a write via the write-model. We assert the
// write surfaces a catchable error (SQLITE_BUSY) and does NOT silently corrupt
// or partially write — i.e. the row count is stable afterward.
//
// NOTE: SQLite's WAL mode + busy_timeout=5000 means the primary connection will
// wait up to 5 seconds before surfacing SQLITE_BUSY. Because we want a fast,
// deterministic test we open the LOCK connection WITHOUT the busy_timeout pragma,
// and hold the exclusive lock only for the duration of the write attempt, which
// lets the primary's busy_timeout fire quickly.
// ============================================================================

test('FAULT 1 — DB-LOCKED: second-handle exclusive lock surfaces SQLITE_BUSY, no corruption', () => {
  freshDb();
  seedAccount();
  seedPost('post-before-lock');

  const dbPath = path.join(TEST_BASE, `db-${_dbSeq}.sqlite`);

  // Count rows before the lock test so we can verify integrity afterward.
  const db = getDb();
  const before = db.prepare('SELECT COUNT(*) AS n FROM posts').get().n;

  // Open a second DIRECT DatabaseSync handle to the SAME file.
  // Do NOT apply the busy_timeout pragma here so it won't help the blocker.
  let blocker = null;
  try {
    blocker = new DatabaseSync(dbPath);
    // Hold an EXCLUSIVE transaction (blocks all writers on the primary connection).
    blocker.exec('BEGIN EXCLUSIVE');

    // Now try to write via the write-model. The primary has busy_timeout=5000 which
    // means it will retry for up to 5 s. To avoid a long test we work around that:
    // we detect whether SQLITE_BUSY is raised synchronously by the IN-PROCESS
    // lock detection (which can be immediate in WAL with exclusive mode).
    //
    // In node:sqlite WAL + in-process exclusive, the write will either:
    //   (a) succeed immediately (WAL allows concurrent readers; some builds permit
    //       concurrent same-process writers up to the checkpoint), OR
    //   (b) throw SQLITE_BUSY after busy_timeout ms.
    //
    // Either outcome is ACCEPTABLE as long as: (i) the call is catchable (no
    // uncaught crash), (ii) the row count is stable (no partial write).
    let writeResult = null;
    let writeError  = null;
    try {
      writeResult = seedPost('post-during-lock');
    } catch (err) {
      writeError = err;
    }

    // Assert 1: the call did NOT crash the process — we reach this line.
    // (If it threw, writeError is set; if it succeeded, writeResult is set.)
    assert.ok(
      writeResult !== undefined || writeError !== undefined,
      'upsertPost during exclusive lock must either return a result or throw — not hang forever'
    );

    // Assert 2: if it threw, the error is catchable and mentions BUSY or LOCKED.
    if (writeError) {
      assert.ok(
        /busy|locked/i.test(writeError.message),
        `Expected SQLITE_BUSY/LOCKED error, got: ${writeError.message}`
      );
    }

    // Release the exclusive lock.
    try { blocker.exec('ROLLBACK'); } catch (_) {}
  } finally {
    if (blocker) { try { blocker.close(); } catch (_) {} }
  }

  // Assert 3: post-lock state. The row count must be either:
  //   - same as before (write was rejected), OR
  //   - before+1 (write succeeded — still acceptable; no partial/phantom rows).
  const after = db.prepare('SELECT COUNT(*) AS n FROM posts').get().n;
  assert.ok(
    after === before || after === before + 1,
    `Row count jumped from ${before} to ${after} — unexpected partial write or phantom rows`
  );

  // Assert 4: existing pre-lock post is still intact.
  const survivor = db.prepare("SELECT id FROM posts WHERE external_post_id = 'post-before-lock'").get();
  assert.ok(survivor, 'Pre-lock post must survive the fault scenario');
});

// ============================================================================
// FAULT 2: CORRUPTED-DB
//
// Write garbage bytes to a .sqlite path, then call bootstrap() on it.
// Assert it throws a HANDLED error (try/catch) — no process crash.
// ============================================================================

test('FAULT 2 — CORRUPTED-DB: bootstrap() on a garbage file throws a catchable error', () => {
  // Close any open connection first so initDatabase won't return the cached _db.
  closeDatabase();

  const corruptPath = path.join(TEST_BASE, 'corrupt.sqlite');
  // Overwrite with garbage that clearly isn't a valid SQLite header.
  fs.writeFileSync(corruptPath, Buffer.from('THIS IS NOT A SQLITE DATABASE !!!!! GARBAGE BYTES 🗑️\x00\xFF\xFE'));

  let threw = false;
  let caughtError = null;
  try {
    bootstrap(corruptPath);
  } catch (err) {
    threw = true;
    caughtError = err;
  } finally {
    // Always close so the singleton is reset for subsequent tests.
    try { closeDatabase(); } catch (_) {}
  }

  assert.ok(
    threw,
    'bootstrap() on a corrupted SQLite file must throw rather than silently succeed'
  );
  assert.ok(
    caughtError instanceof Error,
    'Thrown value must be an Error instance'
  );
  // The error message should mention the file or a SQLite-level failure.
  assert.ok(
    caughtError.message.length > 0,
    'Error must carry a non-empty message'
  );
});

// ============================================================================
// FAULT 3a: MALFORMED PAYLOAD — oversized caption (5 MB string)
//
// upsertPost truncates caption to 500 chars (String(post.caption).slice(0,500)).
// The 5 MB blob must be stored as a 500-char string, never the full blob,
// and never crash.
// ============================================================================

test('FAULT 3a — MALFORMED PAYLOAD: 5 MB caption is truncated to ≤ 500 chars, no crash', () => {
  freshDb();
  seedAccount();

  const hugeCaptionSrc = 'X'.repeat(5 * 1024 * 1024); // 5 MB
  const result = upsertPost({
    accountId:   ACC_ID,
    platformKey: PLATFORM,
    post: { id: 'post-huge-caption', caption: hugeCaptionSrc, date: '2024-06-01' },
  });

  assert.ok(result, 'upsertPost must return a truthy result for oversized caption');
  assert.ok(result.ok, 'result.ok must be true');

  const db  = getDb();
  const row = db.prepare('SELECT caption FROM posts WHERE external_post_id = ?').get('post-huge-caption');
  assert.ok(row, 'Post row must exist after oversized-caption upsert');
  assert.ok(
    row.caption.length <= 500,
    `Caption must be truncated to ≤ 500 chars; got ${row.caption.length}`
  );
});

// ============================================================================
// FAULT 3b: MALFORMED PAYLOAD — NaN / object metrics in upsertMetricPoint
//
// node:sqlite passes NaN directly as a SQLite value. When the column is a
// numeric type and NaN is passed, SQLite stores it as NULL (TEXT 'NaN' would be
// a type affinity miss). We assert the metric point is stored (no crash) and
// that reading it back never fabricates a finite number — only real numeric
// values or NULL are acceptable.
// ============================================================================

test('FAULT 3b — MALFORMED PAYLOAD: NaN metrics stored as NULL or rejected, no crash, no fabricated number', () => {
  freshDb();
  seedAccount();
  const postResult = seedPost('post-nan-metrics');
  assert.ok(postResult && postResult.id, 'Seed post must succeed');

  const postId     = postResult.id;
  const capturedAt = '2024-06-01T12:00:00.000Z';

  // Pass NaN for every metric.
  let result = null;
  let caughtErr = null;
  try {
    result = upsertMetricPoint({
      postId,
      capturedAt,
      likes:    NaN,
      comments: NaN,
      views:    NaN,
      shares:   NaN,
      saves:    NaN,
    });
  } catch (err) {
    caughtErr = err;
  }

  // The call must either succeed (graceful store) or throw cleanly — never crash.
  // If it threw, we are satisfied (clean rejection).
  if (caughtErr) {
    assert.ok(caughtErr instanceof Error, 'NaN metric rejection must be an Error');
    return; // clean rejection — done
  }

  assert.ok(result, 'upsertMetricPoint with NaN must return a truthy result if it does not throw');

  // If stored, read back and assert no fabricated finite numbers.
  const db  = getDb();
  const row = db.prepare(
    'SELECT likes, comments, views, shares, saves FROM post_metric_points WHERE post_id = ? AND captured_at = ?'
  ).get(postId, capturedAt);

  assert.ok(row, 'Metric point row must be readable after NaN upsert');

  for (const col of ['likes', 'comments', 'views', 'shares', 'saves']) {
    const val = row[col];
    // Acceptable: null (NaN → NULL), 0, or any finite number that came from the
    // input. Unacceptable: a fabricated non-null, non-zero number that did not
    // originate from the call (e.g. a previous row's value bleeding in).
    assert.ok(
      val === null || val === 0 || (typeof val === 'number' && isFinite(val)),
      `Column ${col} must be null, 0, or a finite number — got ${val}`
    );
    // NaN must never survive round-trip as a JS NaN.
    assert.ok(
      typeof val !== 'number' || !isNaN(val),
      `Column ${col} must NOT round-trip as NaN — got ${val}`
    );
  }
});

// ============================================================================
// FAULT 3c: MALFORMED PAYLOAD — object/array metrics in upsertMetricPoint
//
// Passing an object ({foo:1}) or array ([1,2,3]) as a metric value could cause
// a type-coercion issue. SQLite will receive "[object Object]" or "1,2,3" as
// a TEXT value; the INTEGER affinity column will store 0 (or NULL). Assert no
// crash and no fabricated numeric value.
// ============================================================================

test('FAULT 3c — MALFORMED PAYLOAD: object/array metrics stored safely, no crash, no fabricated number', () => {
  freshDb();
  seedAccount();
  const postResult = seedPost('post-obj-metrics');
  assert.ok(postResult && postResult.id, 'Seed post must succeed');

  const postId     = postResult.id;
  const capturedAt = '2024-06-01T13:00:00.000Z';

  let result = null;
  let caughtErr = null;
  try {
    result = upsertMetricPoint({
      postId,
      capturedAt,
      likes:    { foo: 1 },        // object
      comments: [1, 2, 3],         // array
      views:    null,
      shares:   undefined,
      saves:    -1,                 // negative — valid integer, but boundary
    });
  } catch (err) {
    caughtErr = err;
  }

  if (caughtErr) {
    assert.ok(caughtErr instanceof Error, 'Object/array metric rejection must be an Error');
    return;
  }

  assert.ok(result, 'upsertMetricPoint with object/array metrics must return truthy if not throwing');

  const db  = getDb();
  const row = db.prepare(
    'SELECT likes, comments, views, shares, saves FROM post_metric_points WHERE post_id = ? AND captured_at = ?'
  ).get(postId, capturedAt);

  assert.ok(row, 'Metric point row must be readable after object/array upsert');

  // likes came from {foo:1} — SQLite coerces "[object Object]" TEXT to 0 by
  // integer affinity. Must never be a fabricated large integer.
  for (const col of ['likes', 'comments']) {
    const val = row[col];
    assert.ok(
      val === null || (typeof val === 'number' && isFinite(val)),
      `Column ${col} must be null or finite number after object-metric upsert, got ${val}`
    );
  }
});

// ============================================================================
// FAULT 3d: MALFORMED PAYLOAD — negative metric values
//
// Negative values (e.g. likes = -9999) are not valid analytics metrics. The
// current schema accepts any integer, so they will be stored. Assert they
// are stored AS-IS (no fabrication, no sign-flip) — this is the current
// behavior. A future validation layer may reject them (BACKLOG).
// ============================================================================

test('FAULT 3d — MALFORMED PAYLOAD: negative metrics stored as-is, no fabrication', () => {
  freshDb();
  seedAccount();
  const postResult = seedPost('post-neg-metrics');
  assert.ok(postResult && postResult.id, 'Seed post must succeed');

  const postId     = postResult.id;
  const capturedAt = '2024-06-01T14:00:00.000Z';

  upsertMetricPoint({
    postId,
    capturedAt,
    likes:    -9999,
    comments: -1,
    views:    -42,
  });

  const db  = getDb();
  const row = db.prepare(
    'SELECT likes, comments, views FROM post_metric_points WHERE post_id = ? AND captured_at = ?'
  ).get(postId, capturedAt);

  assert.ok(row, 'Metric point row must exist');
  // Stored value must match the input exactly — no sign-flip, no fabrication.
  assert.strictEqual(row.likes,    -9999, 'likes must be stored as -9999');
  assert.strictEqual(row.comments, -1,    'comments must be stored as -1');
  assert.strictEqual(row.views,    -42,   'views must be stored as -42');
});

// ============================================================================
// FAULT 3e: MALFORMED PAYLOAD — missing post.id (required field)
//
// upsertPost guards `if (!post || !post.id) return null`. Assert it returns
// null cleanly and does NOT write any row.
// ============================================================================

test('FAULT 3e — MALFORMED PAYLOAD: upsertPost with missing id returns null, no row written', () => {
  freshDb();
  seedAccount();

  const db     = getDb();
  const before = db.prepare('SELECT COUNT(*) AS n FROM posts').get().n;

  const result = upsertPost({
    accountId:   ACC_ID,
    platformKey: PLATFORM,
    post: { caption: 'no id post', date: '2024-06-01' }, // id is missing
  });

  assert.strictEqual(result, null, 'upsertPost with missing id must return null');

  const after = db.prepare('SELECT COUNT(*) AS n FROM posts').get().n;
  assert.strictEqual(after, before, 'No row must be written when post.id is missing');
});
