'use strict';

// Phase 7 — Coordination & Freshness Board local data layer.
//
// Pure node:sqlite :memory: with a hand-rolled schema mirror (like
// tests/mesh-merge.test.js), driven through the REAL code paths: the write-model
// and read-model both resolve the DB via the connection.js singleton, so we
// initialise an in-memory DB on that singleton and exec the schema onto it. This
// exercises recordConnectionCapture() / computeFreshnessBoard() exactly as the
// app would, without booting Electron or running migrations.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

// Electron shim — scraper-runner (required lazily below for the Finding-7 case)
// pulls in `electron` at module load. Install before requiring it.
const _origLoad = Module._load;
const _origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, parent, ...rest) {
  if (req === 'electron') return req;
  return _origResolve.call(this, req, parent, ...rest);
};
Module._load = function (req, parent, ...rest) {
  if (req === 'electron') return { app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } };
  return _origLoad.call(this, req, parent, ...rest);
};

const { initDatabase, getDb, closeDatabase } = require('../electron/v2/db/connection');
const { recordConnectionCapture, setCaptureListener, LOCAL_SELF_PEER_ID } = require('../electron/v2/write-models/connection-freshness');
const { computeFreshnessBoard } = require('../electron/v2/read-models/freshness-board-read-model');
const { getBaseService } = require('../electron/v2/db/helpers/base-platform');
// commit-freshness wrapper (Finding 8) and social-freshness wrapper (Finding 7).
const { __test: syncImportTest } = require('../electron/sync-import');
const { __test: scraperRunnerTest } = require('../electron/scraper-runner');

// Injected synced-clock "now" for deterministic status boundaries.
const NOW = '2026-06-28T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const DAY_MS = 24 * 60 * 60 * 1000;

// ISO `days` before NOW.
function daysAgo(days) {
  return new Date(NOW_MS - days * DAY_MS).toISOString();
}

// Build a fresh in-memory DB on the connection singleton with the minimal
// schema the write-model + read-model touch.
function freshDb() {
  closeDatabase();
  initDatabase(':memory:');
  const db = getDb();
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE accounts (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      archived_at TEXT
    );

    CREATE TABLE personas (
      id         TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      is_primary INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE account_platforms (
      id            INTEGER PRIMARY KEY,
      account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      platform_key  TEXT NOT NULL,
      base_platform TEXT NOT NULL,
      persona_id    TEXT REFERENCES personas(id) ON DELETE SET NULL,
      UNIQUE (account_id, platform_key)
    );

    CREATE TABLE connection_freshness (
      account_id              TEXT NOT NULL,
      platform_key            TEXT NOT NULL,
      peer_id                 TEXT NOT NULL,
      persona_id              TEXT,
      base_platform           TEXT NOT NULL,
      last_captured_synced_at TEXT NOT NULL,
      source_tier             TEXT NOT NULL,
      source_origin           TEXT NOT NULL,
      capture_outcome         TEXT NOT NULL DEFAULT 'ok',
      row_count               INTEGER NOT NULL DEFAULT 0,
      last_run_id             TEXT,
      updated_synced_at       TEXT NOT NULL,
      PRIMARY KEY (account_id, platform_key, peer_id),
      CHECK (source_origin IN ('scrape','api','passive','imported'))
    );

    CREATE TABLE sync_peers (
      peer_id           TEXT PRIMARY KEY,
      org_id            TEXT NOT NULL,
      device_label      TEXT NOT NULL DEFAULT '',
      schema_version    INTEGER,
      last_seen_at      TEXT,
      first_seen_at     TEXT NOT NULL,
      is_current_member INTEGER NOT NULL DEFAULT 1,
      revoked_at        TEXT
    );

    CREATE TABLE sync_local_identity (
      id            TEXT PRIMARY KEY CHECK (id = 'self'),
      peer_id       TEXT NOT NULL,
      org_id        TEXT NOT NULL,
      device_label  TEXT NOT NULL DEFAULT '',
      paired_at     TEXT NOT NULL
    );
  `);
  return db;
}

function addAccount(db, id, name, archivedAt = null) {
  db.prepare('INSERT INTO accounts (id, name, archived_at) VALUES (?, ?, ?)').run(id, name, archivedAt);
}
function addPersona(db, id, accountId, name) {
  db.prepare('INSERT INTO personas (id, account_id, name) VALUES (?, ?, ?)').run(id, accountId, name);
}
function addConnection(db, accountId, platformKey, basePlatform, personaId = null) {
  db.prepare(
    'INSERT INTO account_platforms (account_id, platform_key, base_platform, persona_id) VALUES (?, ?, ?, ?)'
  ).run(accountId, platformKey, basePlatform, personaId);
}
function addPeer(db, peerId, label, { revokedAt = null, isCurrentMember = 1 } = {}) {
  db.prepare(`
    INSERT INTO sync_peers (peer_id, org_id, device_label, first_seen_at, is_current_member, revoked_at)
    VALUES (?, 'org-1', ?, ?, ?, ?)
  `).run(peerId, label, NOW, isCurrentMember, revokedAt);
}

// Find a connection entry in a board result by account + platform_key.
function findConn(board, accountId, platformKey) {
  for (const a of board.artists) {
    if (a.accountId !== accountId) continue;
    for (const p of a.personas) {
      for (const c of p.connections) {
        if (c.platformKey === platformKey) return { conn: c, persona: p, artist: a };
      }
    }
  }
  return null;
}

test.after(() => { closeDatabase(); });

// ---------------------------------------------------------------------------
// (a) insert then upsert newest-wins for the SAME peer; distinct peers distinct rows.
// ---------------------------------------------------------------------------
test('(a) recordConnectionCapture inserts then upserts newest-wins; distinct peers create distinct rows', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');

  // First write for peer-a.
  let res = recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social',
    sourceOrigin: 'scrape', captureOutcome: 'ok', rowCount: 10, runId: 'run-1',
    peerId: 'peer-a', nowSyncedIso: daysAgo(5),
  });
  assert.equal(res.ok, true);
  assert.equal(res.freshness.peerId, 'peer-a');

  // Upsert same peer with a newer capture → overwrites the same row.
  res = recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social',
    sourceOrigin: 'scrape', captureOutcome: 'ok', rowCount: 42, runId: 'run-2',
    peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });
  assert.equal(res.ok, true);

  let rows = db.prepare(
    'SELECT peer_id, row_count, last_captured_synced_at FROM connection_freshness WHERE account_id=? AND platform_key=?'
  ).all('acct-1', 'instagram');
  assert.equal(rows.length, 1, 'same peer upserts a single row');
  assert.equal(rows[0].row_count, 42, 'newest write wins for that peer');
  assert.equal(rows[0].last_captured_synced_at, daysAgo(1));

  // A different peer creates a distinct row.
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social',
    sourceOrigin: 'scrape', captureOutcome: 'ok', rowCount: 7,
    peerId: 'peer-b', nowSyncedIso: daysAgo(2),
  });
  rows = db.prepare(
    'SELECT peer_id FROM connection_freshness WHERE account_id=? AND platform_key=? ORDER BY peer_id'
  ).all('acct-1', 'instagram');
  assert.deepEqual(rows.map(r => r.peer_id), ['peer-a', 'peer-b']);
});

test('(a2) a same-peer ERROR write records the attempt but never clobbers the last good capture', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'apple', 'apple');

  // A good passive capture lands.
  let res = recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'apple', sourceTier: 'streaming',
    sourceOrigin: 'passive', captureOutcome: 'ok', rowCount: 488, runId: 'run-good',
    peerId: 'peer-a', nowSyncedIso: daysAgo(2),
  });
  assert.equal(res.ok, true);

  // The next attempt FAILS on the same peer — the single-session passive case.
  res = recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'apple', sourceTier: 'streaming',
    sourceOrigin: 'passive', captureOutcome: 'error', rowCount: 0, runId: 'run-bad',
    peerId: 'peer-a', nowSyncedIso: daysAgo(0),
  });
  assert.equal(res.ok, true);

  const row = db.prepare(
    'SELECT last_captured_synced_at, source_origin, capture_outcome, row_count, last_run_id, updated_synced_at'
    + ' FROM connection_freshness WHERE account_id=? AND platform_key=?'
  ).get('acct-1', 'apple');
  // The attempt is recorded…
  assert.equal(row.capture_outcome, 'error');
  assert.equal(row.last_run_id, 'run-bad');
  assert.equal(row.updated_synced_at, daysAgo(0));
  // …but the good capture survives.
  assert.equal(row.last_captured_synced_at, daysAgo(2), 'error must not advance the capture instant');
  assert.equal(row.row_count, 488, 'error must not zero the good row count');
  assert.equal(row.source_origin, 'passive');

  // A later good capture still overwrites normally.
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'apple', sourceTier: 'streaming',
    sourceOrigin: 'passive', captureOutcome: 'ok', rowCount: 500, runId: 'run-good-2',
    peerId: 'peer-a', nowSyncedIso: daysAgo(0),
  });
  const after = db.prepare(
    'SELECT last_captured_synced_at, capture_outcome, row_count FROM connection_freshness WHERE account_id=? AND platform_key=?'
  ).get('acct-1', 'apple');
  assert.equal(after.capture_outcome, 'ok');
  assert.equal(after.row_count, 500);
  assert.equal(after.last_captured_synced_at, daysAgo(0));
});

test('recordConnectionCapture resolves SELF peer_id from sync_local_identity, else local-self', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'spotify', 'spotify');

  // No identity → local-self fallback (§1.5).
  let res = recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'spotify', sourceTier: 'streaming',
    sourceOrigin: 'imported', rowCount: 3, nowSyncedIso: NOW,
  });
  assert.equal(res.freshness.peerId, LOCAL_SELF_PEER_ID);

  // With a paired identity → that peer_id.
  db.prepare(
    "INSERT INTO sync_local_identity (id, peer_id, org_id, paired_at) VALUES ('self', 'peer-self', 'org-1', ?)"
  ).run(NOW);
  res = recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'spotify', sourceTier: 'streaming',
    sourceOrigin: 'imported', rowCount: 4, nowSyncedIso: NOW,
  });
  assert.equal(res.freshness.peerId, 'peer-self');
});

test('recordConnectionCapture derives base_platform when not passed', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram_2', 'instagram');
  const res = recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'instagram_2', sourceTier: 'social',
    sourceOrigin: 'scrape', peerId: 'peer-a', nowSyncedIso: NOW,
  });
  assert.equal(res.freshness.basePlatform, 'instagram');
  const row = db.prepare('SELECT base_platform FROM connection_freshness').get();
  assert.equal(row.base_platform, 'instagram');
});

// ---------------------------------------------------------------------------
// (b) fold picks freshest NON-error; error excluded from freshest but surfaced.
// ---------------------------------------------------------------------------
test('(b) board fold picks freshest non-error heartbeat; error surfaces as lastAttemptError', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'tiktok', 'tiktok');
  addPeer(db, 'peer-a', 'Alec — Air');
  addPeer(db, 'peer-b', 'Delia — Mac');

  // peer-a: a clean capture 2 days ago.
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'tiktok', sourceTier: 'social',
    sourceOrigin: 'scrape', captureOutcome: 'ok', rowCount: 100,
    peerId: 'peer-a', nowSyncedIso: daysAgo(2),
  });
  // peer-b: a MORE RECENT attempt that ERRORED (must not win freshest).
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'tiktok', sourceTier: 'social',
    sourceOrigin: 'scrape', captureOutcome: 'error', rowCount: 0,
    peerId: 'peer-b', nowSyncedIso: daysAgo(0.5),
  });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  const hit = findConn(board, 'acct-1', 'tiktok');
  assert.ok(hit, 'tiktok connection present');
  assert.equal(hit.conn.freshestPeerId, 'peer-a', 'freshest is the non-error peer');
  assert.equal(hit.conn.lastCapturedSyncedAt, daysAgo(2));
  assert.equal(hit.conn.captureOutcome, 'ok');
  assert.equal(hit.conn.lastAttemptError, true, 'the newer error attempt is surfaced');
  // 2.0d < 0.8*3=2.4 → fresh (the error attempt does not advance freshness).
  assert.equal(hit.conn.status, 'fresh');
});

test('all-error heartbeats → status never but lastAttemptError set', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  addPeer(db, 'peer-a', 'Alec — Air');

  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social',
    sourceOrigin: 'scrape', captureOutcome: 'error', rowCount: 0,
    peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  const hit = findConn(board, 'acct-1', 'instagram');
  assert.equal(hit.conn.status, 'never');
  assert.equal(hit.conn.lastAttemptError, true);
  assert.equal(hit.conn.lastCapturedSyncedAt, null);
  assert.equal(hit.conn.freshestPeerId, null);
  // HARD-023: never-captured → no row count, must be null (renders "—"), not 0.
  assert.equal(hit.conn.rowCount, null);
});

// ---------------------------------------------------------------------------
// (c) status boundaries at 3/3/5.
// ---------------------------------------------------------------------------
test('(c) status boundaries: social 2.0d fresh, 2.5d due-soon, 4.0d stale', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');      // fresh
  addConnection(db, 'acct-1', 'tiktok', 'tiktok');            // due-soon
  addConnection(db, 'acct-1', 'facebook', 'facebook');        // stale
  addPeer(db, 'peer-a', 'Alec');

  const beat = (pk, days) => recordConnectionCapture({
    accountId: 'acct-1', platformKey: pk, sourceTier: 'social',
    sourceOrigin: 'scrape', captureOutcome: 'ok', rowCount: 1,
    peerId: 'peer-a', nowSyncedIso: daysAgo(days),
  });
  beat('instagram', 2.0); // 2.0 < 0.8*3=2.4 → fresh
  beat('tiktok', 2.5);    // 2.4 <= 2.5 < 3 → due-soon
  beat('facebook', 4.0);  // 4.0 >= 3 → stale

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  assert.equal(findConn(board, 'acct-1', 'instagram').conn.status, 'fresh');
  assert.equal(findConn(board, 'acct-1', 'tiktok').conn.status, 'due-soon');
  assert.equal(findConn(board, 'acct-1', 'facebook').conn.status, 'stale');
});

test('(c) status boundary is exact at 80% of cadence (integer-ms, no float drift)', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  addPeer(db, 'peer-a', 'Alec');

  // EXACTLY 80% of a 3-day cadence = 2.4d = 207360000ms (integer-exact).
  // `0.8 * 3` drifts to 2.4000000000000004 in IEEE-754, which mislabeled a
  // connection captured at this precise instant as 'fresh'; it must be 'due-soon'.
  const exact80 = new Date(NOW_MS - (3 * DAY_MS * 4) / 5).toISOString();
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social',
    sourceOrigin: 'scrape', captureOutcome: 'ok', rowCount: 1,
    peerId: 'peer-a', nowSyncedIso: exact80,
  });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  assert.equal(findConn(board, 'acct-1', 'instagram').conn.status, 'due-soon');
});

test('(c) status boundaries: pitching 17.0d due-soon, 22.0d stale (stale-after 21)', () => {
  // 2026-09-24 optimize-16 U26: cadence is per capture LANE × 3 (pitching/For-Artists 7d → 21d stale-after), not 3/3/5.
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'groover', 'groover');         // due-soon
  addConnection(db, 'acct-1', 'submithub', 'submithub');     // stale
  addPeer(db, 'peer-a', 'Alec');

  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'groover', sourceTier: 'pitching',
    sourceOrigin: 'imported', captureOutcome: 'ok', rowCount: 1,
    peerId: 'peer-a', nowSyncedIso: daysAgo(17.0), // 0.8*21=16.8 → 17 >= 16.8 and <= 21 → due-soon
  });
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'submithub', sourceTier: 'pitching',
    sourceOrigin: 'imported', captureOutcome: 'ok', rowCount: 1,
    peerId: 'peer-a', nowSyncedIso: daysAgo(22.0), // 22 > 21 → stale
  });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  assert.equal(findConn(board, 'acct-1', 'groover').conn.status, 'due-soon');
  assert.equal(findConn(board, 'acct-1', 'submithub').conn.status, 'stale');
});

test('For-Artists streaming stale-after is 21 days (4.0d fresh, 22.0d stale)', () => {
  // 2026-09-24 optimize-16 U26: cadence is per capture LANE × 3 (pitching/For-Artists 7d → 21d stale-after), not 3/3/5.
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'spotify', 'spotify');
  addConnection(db, 'acct-1', 'apple', 'apple');
  addPeer(db, 'peer-a', 'Alec');

  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'spotify', sourceTier: 'streaming',
    sourceOrigin: 'imported', rowCount: 1, peerId: 'peer-a', nowSyncedIso: daysAgo(4.0),
  });
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'apple', sourceTier: 'streaming',
    sourceOrigin: 'imported', rowCount: 1, peerId: 'peer-a', nowSyncedIso: daysAgo(22.0),
  });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  assert.equal(findConn(board, 'acct-1', 'spotify').conn.status, 'fresh');
  assert.equal(findConn(board, 'acct-1', 'apple').conn.status, 'stale');
});

// ---------------------------------------------------------------------------
// (d) connection with no heartbeat → never.
// ---------------------------------------------------------------------------
test('(d) connection in account_platforms with no heartbeat → never', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'youtube', 'youtube');

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  const hit = findConn(board, 'acct-1', 'youtube');
  assert.ok(hit, 'never connection still listed (LEFT JOIN)');
  assert.equal(hit.conn.status, 'never');
  assert.equal(hit.conn.lastCapturedSyncedAt, null);
  assert.equal(hit.conn.freshestPeerId, null);
  assert.equal(hit.conn.lastAttemptError, false);
  assert.equal(hit.conn.sourceTier, 'social', 'tier inferred from youtube base');
  // HARD-023: never-captured → no row count, must be null (renders "—"), not 0.
  assert.equal(hit.conn.rowCount, null);
  assert.deepEqual(hit.conn.alsoCapturedBy, []);
});

// ---------------------------------------------------------------------------
// (e) alsoCapturedBy lists non-freshest peers recency-desc.
// ---------------------------------------------------------------------------
test('(e) alsoCapturedBy lists non-freshest peers, recency-desc', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  addPeer(db, 'peer-a', 'Alec');
  addPeer(db, 'peer-b', 'Delia');
  addPeer(db, 'peer-c', 'Sam');

  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 1, peerId: 'peer-a', nowSyncedIso: daysAgo(0.5) }); // freshest
  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 1, peerId: 'peer-b', nowSyncedIso: daysAgo(1.0) });
  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 1, peerId: 'peer-c', nowSyncedIso: daysAgo(2.0) });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  const c = findConn(board, 'acct-1', 'instagram').conn;
  assert.equal(c.freshestPeerId, 'peer-a');
  assert.deepEqual(c.alsoCapturedBy.map(x => x.peerId), ['peer-b', 'peer-c'], 'recency-desc, excluding freshest');
  assert.equal(c.alsoCapturedBy[0].peerLabel, 'Delia');
});

// ---------------------------------------------------------------------------
// (f) revoked peer labeled '(former teammate)' and never wins over a live peer.
// ---------------------------------------------------------------------------
test('(f) revoked peer is labeled (former teammate) and does not win freshest over a live peer', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  addPeer(db, 'peer-live', 'Alec');
  addPeer(db, 'peer-gone', 'Ex Teammate', { revokedAt: NOW });

  // Revoked peer captured MORE recently than the live one.
  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 1, peerId: 'peer-gone', nowSyncedIso: daysAgo(0.5) });
  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 1, peerId: 'peer-live', nowSyncedIso: daysAgo(1.0) });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  const c = findConn(board, 'acct-1', 'instagram').conn;
  assert.equal(c.freshestPeerId, 'peer-live', 'live peer wins despite older capture');
  // The revoked peer appears in alsoCapturedBy with the marker.
  const gone = c.alsoCapturedBy.find(x => x.peerId === 'peer-gone');
  assert.ok(gone, 'revoked peer still shown');
  assert.equal(gone.peerLabel, 'Ex Teammate (former teammate)');
});

test('revoked peer wins only when it is the only author (still labeled)', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  addPeer(db, 'peer-gone', 'Ex Teammate', { revokedAt: NOW });

  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 1, peerId: 'peer-gone', nowSyncedIso: daysAgo(1.0) });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  const c = findConn(board, 'acct-1', 'instagram').conn;
  assert.equal(c.freshestPeerId, 'peer-gone');
  assert.equal(c.freshestPeerLabel, 'Ex Teammate (former teammate)');
  assert.equal(c.status, 'fresh');
});

// ---------------------------------------------------------------------------
// (g) orphan heartbeat (no live account_platforms parent) → omitted, no crash.
// ---------------------------------------------------------------------------
test('(g) connection_freshness row with no live account_platforms parent is omitted (archived)', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  addPeer(db, 'peer-a', 'Alec');

  // Live connection heartbeat.
  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 1, peerId: 'peer-a', nowSyncedIso: daysAgo(1) });
  // Orphan heartbeat: a platform_key NOT present in account_platforms.
  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'tiktok', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 9, peerId: 'peer-a', nowSyncedIso: daysAgo(1) });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  assert.ok(findConn(board, 'acct-1', 'instagram'), 'live connection present');
  assert.equal(findConn(board, 'acct-1', 'tiktok'), null, 'orphan heartbeat omitted from active board');
});

// ---------------------------------------------------------------------------
// (h) shared-login two-lane case — two connections each yield their own entry.
// ---------------------------------------------------------------------------
test('(h) shared-login two-lane: apple for two artists each yields its own entry', () => {
  const db = freshDb();
  addAccount(db, 'acct-mel', 'Elias');
  addAccount(db, 'acct-delia', 'Delia');
  addConnection(db, 'acct-mel', 'apple', 'apple');
  addConnection(db, 'acct-delia', 'apple', 'apple');
  addPeer(db, 'peer-a', 'Alec');

  recordConnectionCapture({ accountId: 'acct-mel', platformKey: 'apple', sourceTier: 'streaming', sourceOrigin: 'imported', rowCount: 5, peerId: 'peer-a', nowSyncedIso: daysAgo(1) });
  // 2026-09-24 optimize-16 U26: For-Artists lane stale-after is 21d, so Delia's capture is 22d old.
  recordConnectionCapture({ accountId: 'acct-delia', platformKey: 'apple', sourceTier: 'streaming', sourceOrigin: 'imported', rowCount: 8, peerId: 'peer-a', nowSyncedIso: daysAgo(22) });

  const board = computeFreshnessBoard(null, { nowSyncedIso: NOW }); // all artists
  const max = findConn(board, 'acct-mel', 'apple');
  const delia = findConn(board, 'acct-delia', 'apple');
  assert.ok(max && delia, 'both apple lanes present');
  assert.equal(max.conn.status, 'fresh');     // 1d < 16.8
  assert.equal(delia.conn.status, 'stale');  // 22d > 21
  assert.equal(max.conn.rowCount, 5);
  assert.equal(delia.conn.rowCount, 8);
});

test('two platform_keys for one artist each yield their own connection entry', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  addConnection(db, 'acct-1', 'instagram_2', 'instagram');
  addPeer(db, 'peer-a', 'Alec');

  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 1, peerId: 'peer-a', nowSyncedIso: daysAgo(1) });
  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram_2', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 2, peerId: 'peer-a', nowSyncedIso: daysAgo(4) });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  assert.equal(findConn(board, 'acct-1', 'instagram').conn.status, 'fresh');
  assert.equal(findConn(board, 'acct-1', 'instagram_2').conn.status, 'stale');
});

// ---------------------------------------------------------------------------
// Persona grouping.
// ---------------------------------------------------------------------------
test('connections group under their LIVE account_platforms persona; null persona → All bucket', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Elias');
  addPersona(db, 'persona-1', 'acct-1', 'eliasthornemusic');
  addConnection(db, 'acct-1', 'instagram', 'instagram', 'persona-1');
  addConnection(db, 'acct-1', 'spotify', 'spotify', null); // artist-level

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  const artist = board.artists.find(a => a.accountId === 'acct-1');
  const named = artist.personas.find(p => p.personaId === 'persona-1');
  const all = artist.personas.find(p => p.personaId === null);
  assert.ok(named, 'named persona bucket present');
  assert.equal(named.label, 'eliasthornemusic');
  assert.equal(named.connections[0].platformKey, 'instagram');
  assert.ok(all, 'artist-level bucket present');
  assert.equal(all.label, 'All');
  assert.equal(all.connections[0].platformKey, 'spotify');
});

// ---------------------------------------------------------------------------
// (i) empty DB → honest empty.
// ---------------------------------------------------------------------------
test('(i) empty DB → { artists: [] }, honest empty, no throw', () => {
  freshDb(); // schema present, no rows
  const board = computeFreshnessBoard(null, { nowSyncedIso: NOW });
  assert.deepEqual(board.artists, []);
  assert.equal(board.generatedSyncedAt, NOW);
  assert.deepEqual(board.cadenceDaysByBasePlatform, {});
  assert.equal(board.coordinationOnline, true);
});

test('archived account is excluded from the board', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Live');
  addAccount(db, 'acct-2', 'Archived', NOW);
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  addConnection(db, 'acct-2', 'instagram', 'instagram');

  const board = computeFreshnessBoard(null, { nowSyncedIso: NOW });
  assert.ok(board.artists.find(a => a.accountId === 'acct-1'));
  assert.equal(board.artists.find(a => a.accountId === 'acct-2'), undefined);
});

test('return shape matches §3.3 (top-level + connection keys)', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  addPeer(db, 'peer-a', 'Alec');
  recordConnectionCapture({ accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 1, peerId: 'peer-a', nowSyncedIso: daysAgo(1) });

  const board = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  for (const k of ['artists', 'generatedSyncedAt', 'cadenceDaysByBasePlatform', 'coordinationOnline']) {
    assert.ok(Object.prototype.hasOwnProperty.call(board, k), `top-level key ${k}`);
  }
  assert.equal(board.cadenceDaysByBasePlatform.instagram, 3);
  const c = findConn(board, 'acct-1', 'instagram').conn;
  for (const k of ['platformKey', 'basePlatform', 'sourceTier', 'status', 'lastCapturedSyncedAt',
    'freshestPeerId', 'freshestPeerLabel', 'rowCount', 'captureOutcome', 'lastAttemptError',
    'alsoCapturedBy', 'lock']) {
    assert.ok(Object.prototype.hasOwnProperty.call(c, k), `connection key ${k}`);
  }
  assert.equal(c.lock, null, 'lock always null (deferred)');
});

// ---------------------------------------------------------------------------
// (8) FINDING 8 — a skipped-all sync import (imported+updated==0, skipped>0,
// errors==[]) is 'empty' and MUST carry rowCount 0, not a positive skipped
// count. The 'empty' outcome and the row_count must agree.
// ---------------------------------------------------------------------------
test('(8) skipped-all commit-freshness beat is empty AND carries rowCount 0', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'spotify', 'spotify');

  syncImportTest._recordCommitFreshness({
    accountId: 'acct-1', kind: 'streaming', platform: 'spotify', data: {},
    imported: 0, updated: 0, skipped: 7, errors: [],
  });

  const row = db.prepare(
    'SELECT capture_outcome, row_count FROM connection_freshness WHERE account_id=? AND platform_key=?'
  ).get('acct-1', 'spotify');
  assert.ok(row, 'heartbeat written');
  assert.equal(row.capture_outcome, 'empty', 'skipped-all is empty');
  assert.equal(row.row_count, 0, 'empty beat carries rowCount 0, not the skipped count');
});

// ---------------------------------------------------------------------------
// (7) FINDING 7 — a followers-only social refresh (0 posts, followers>0) is a
// successful capture, not 'empty'. rowCount stays the post count (0).
// ---------------------------------------------------------------------------
test('(7) followers-only social capture (0 posts, followers>0) is ok', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');

  scraperRunnerTest._recordSocialFreshness({
    accountId: 'acct-1', platform: 'instagram', basePlatform: 'instagram',
    normalizedResult: { recent_posts: [], followers: 12345 },
    runId: 'run-followers-only',
  });

  const row = db.prepare(
    'SELECT capture_outcome, row_count FROM connection_freshness WHERE account_id=? AND platform_key=?'
  ).get('acct-1', 'instagram');
  assert.ok(row, 'heartbeat written');
  assert.equal(row.capture_outcome, 'ok', 'a followers refresh is a successful capture');
  assert.equal(row.row_count, 0, 'rowCount stays the post count (not skewed by followers)');

  // Control: 0 posts AND no followers reading → still empty.
  scraperRunnerTest._recordSocialFreshness({
    accountId: 'acct-1', platform: 'instagram', basePlatform: 'instagram',
    normalizedResult: { recent_posts: [], followers: 0 },
    runId: 'run-truly-empty',
  });
  const row2 = db.prepare(
    'SELECT capture_outcome FROM connection_freshness WHERE account_id=? AND platform_key=?'
  ).get('acct-1', 'instagram');
  assert.equal(row2.capture_outcome, 'empty', 'no posts and no followers stays empty');
});

// ---------------------------------------------------------------------------
// base-platform helper unit assertions.
// ---------------------------------------------------------------------------
test('getBaseService folds applemusic→apple, youtubemusic→youtube, instagram_2→instagram', () => {
  assert.equal(getBaseService('applemusic'), 'apple');
  assert.equal(getBaseService('youtubemusic'), 'youtube');
  assert.equal(getBaseService('instagram_2'), 'instagram');
  assert.equal(getBaseService('spotify'), 'spotify');
  assert.equal(getBaseService('TikTok_3'), 'tiktok');
  assert.equal(getBaseService(''), '');
  assert.equal(getBaseService(null), '');
});

// ---------------------------------------------------------------------------
// setCaptureListener seam: listener fires after a successful recordConnectionCapture.
// ---------------------------------------------------------------------------
test('setCaptureListener: listener fires exactly once after a successful capture, not on failure', () => {
  const db = freshDb();
  addAccount(db, 'seam-acct', 'Seam Artist');
  addConnection(db, 'seam-acct', 'spotify', 'spotify');

  let fired = 0;
  setCaptureListener(() => { fired++; });

  try {
    // Successful capture — listener should fire.
    recordConnectionCapture({
      accountId: 'seam-acct', platformKey: 'spotify', sourceTier: 'streaming',
      sourceOrigin: 'scrape', peerId: 'peer-seam', nowSyncedIso: NOW,
    });
    assert.equal(fired, 1, 'listener fires once on successful capture');

    // Failed capture (invalid args) — listener must NOT fire.
    recordConnectionCapture({ accountId: null, platformKey: null, sourceTier: 'streaming', sourceOrigin: 'scrape' });
    assert.equal(fired, 1, 'listener does not fire on validation failure');
  } finally {
    setCaptureListener(null); // reset for subsequent tests
  }
});

// ---------------------------------------------------------------------------
// UNROSTERED PASSIVE HEARTBEATS — the passive for-Artists lane.
//
// Passive captures (apple, amazon, pandora, dailyplaylists, groover, …) never
// get an account_platforms row, so grounding the whole board in the live roster
// hid every real passive capture and made the pitch lane claim "no freshness
// row" for connections that have one. The origin gate is read off migration
// 034's CHECK enum: 'scrape' is the roster-managed origin (archived case,
// omitted); 'passive'/'imported'/'api' are surfaced.
// ---------------------------------------------------------------------------

test('(u-a) an unrostered passive heartbeat surfaces with rostered:false and a null persona', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addPersona(db, 'persona-1', 'acct-1', 'Solo');
  // A rostered social connection, so the artist exists on the board either way.
  addConnection(db, 'acct-1', 'instagram', 'instagram', 'persona-1');
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social',
    sourceOrigin: 'scrape', rowCount: 5, peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });
  // The passive capture: a heartbeat with NO account_platforms parent. Its
  // persona_id HINT is deliberately set — the board must ignore it.
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'apple', basePlatform: 'apple',
    personaId: 'persona-1', sourceTier: 'streaming', sourceOrigin: 'passive',
    rowCount: 31, peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });

  const board = computeFreshnessBoard(null, { nowSyncedIso: NOW });
  const hit = findConn(board, 'acct-1', 'apple');
  assert.ok(hit, 'the unrostered passive connection is on the board');
  assert.equal(hit.conn.rostered, false, 'it is marked unrostered');
  assert.equal(hit.conn.status, 'fresh');
  assert.equal(hit.conn.rowCount, 31, 'the real captured row count survives');
  assert.equal(hit.persona.personaId, null, 'it groups at the artist level');
  assert.equal(hit.persona.label, 'All');
  // 2026-09-24 optimize-16 U26: a passive capture is the For-Artists lane (7d × 3).
  assert.equal(board.cadenceDaysByBasePlatform.apple, 21, 'its base carries a cadence');

  // The rostered row is unchanged and still says so.
  const rostered = findConn(board, 'acct-1', 'instagram');
  assert.equal(rostered.conn.rostered, true);
  assert.equal(rostered.conn.sharedSession, null, 'a rostered row claims nothing about sessions');
  assert.equal(rostered.persona.personaId, 'persona-1');
});

test('(u-b) an unrostered SCRAPE-origin orphan stays omitted (the real archived case)', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addConnection(db, 'acct-1', 'instagram', 'instagram');
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'instagram', sourceTier: 'social',
    sourceOrigin: 'scrape', rowCount: 5, peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });
  // A scraper config that was deleted: heartbeat survives, roster row does not.
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'tiktok', basePlatform: 'tiktok',
    sourceTier: 'social', sourceOrigin: 'scrape', rowCount: 9,
    peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });

  const board = computeFreshnessBoard(null, { nowSyncedIso: NOW });
  assert.equal(findConn(board, 'acct-1', 'tiktok'), null, 'the archived scrape orphan stays hidden');
  assert.ok(findConn(board, 'acct-1', 'instagram'), 'the live roster connection is untouched');

  // An archived ACCOUNT's passive orphan is hidden too.
  addAccount(db, 'acct-gone', 'Archived Artist', daysAgo(30));
  recordConnectionCapture({
    accountId: 'acct-gone', platformKey: 'apple', basePlatform: 'apple',
    sourceTier: 'streaming', sourceOrigin: 'passive', rowCount: 4,
    peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });
  const board2 = computeFreshnessBoard(null, { nowSyncedIso: NOW });
  assert.equal(findConn(board2, 'acct-gone', 'apple'), null, 'an archived artist stays off the board');
});

test('(u-c) a SCOPED board returns only its own unrostered rows, but sharedSession still sees the whole DB', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addAccount(db, 'acct-2', 'Artist Two');
  for (const acct of ['acct-1', 'acct-2']) {
    recordConnectionCapture({
      accountId: acct, platformKey: 'apple', basePlatform: 'apple',
      sourceTier: 'streaming', sourceOrigin: 'passive', rowCount: 12,
      peerId: 'peer-a', nowSyncedIso: daysAgo(1),
    });
  }

  const scoped = computeFreshnessBoard('acct-1', { nowSyncedIso: NOW });
  assert.equal(scoped.artists.length, 1, 'the scope holds');
  assert.equal(scoped.artists[0].accountId, 'acct-1');
  assert.equal(findConn(scoped, 'acct-2', 'apple'), null, 'the other artist stays out of scope');
  const hit = findConn(scoped, 'acct-1', 'apple');
  assert.ok(hit, 'the scoped artist keeps its passive connection');
  assert.equal(hit.conn.sharedSession, true, 'a scoped board still knows the base is shared DB-wide');

  const unscoped = computeFreshnessBoard(null, { nowSyncedIso: NOW });
  assert.equal(findConn(unscoped, 'acct-1', 'apple').conn.sharedSession, true);
  assert.equal(findConn(unscoped, 'acct-2', 'apple').conn.sharedSession, true);
});

test('(u-d) a passive base captured for ONE artist is not a shared session', () => {
  const db = freshDb();
  addAccount(db, 'acct-1', 'Artist One');
  addAccount(db, 'acct-2', 'Artist Two');
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'groover', basePlatform: 'groover',
    sourceTier: 'pitching', sourceOrigin: 'passive', rowCount: 2,
    peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });
  // A DIFFERENT base for the second artist must not make groover shared.
  recordConnectionCapture({
    accountId: 'acct-2', platformKey: 'pandora', basePlatform: 'pandora',
    sourceTier: 'streaming', sourceOrigin: 'passive', rowCount: 2,
    peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });
  // An IMPORTED orphan is real, but it is not a session.
  recordConnectionCapture({
    accountId: 'acct-1', platformKey: 'amazon', basePlatform: 'amazon',
    sourceTier: 'streaming', sourceOrigin: 'imported', rowCount: 6,
    peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });

  const board = computeFreshnessBoard(null, { nowSyncedIso: NOW });
  assert.equal(findConn(board, 'acct-1', 'groover').conn.sharedSession, false);
  assert.equal(findConn(board, 'acct-2', 'pandora').conn.sharedSession, false);
  const imported = findConn(board, 'acct-1', 'amazon');
  assert.equal(imported.conn.rostered, false, 'the imported orphan is surfaced');
  assert.equal(imported.conn.sharedSession, false, 'but an import is not a shared session');
});

// ---------------------------------------------------------------------------
// PERF-154-6 (unit A3, DB quick wins) — finding 7: the unrostered-heartbeats
// pass used to read account_platforms and connection_freshness UNCONDITIONALLY
// (every tenant, live or archived); it now bounds both to LIVE accounts
// (archived_at IS NULL) via an account_id IN (...) predicate. This must change
// NOTHING about the result — every archived-account row was already discarded
// downstream (`if (!liveAccountNames.has(acctId)) continue;`) before it could
// reach orphanConns or sharedSessionAccountsByBase. This fixture stresses the
// specific edge the bound touches: an ARCHIVED account that still carries a
// roster row (account_platforms) AND a matching heartbeat on the SAME
// platform_key a live account is also unrostered on — proving the archived
// account's roster row never leaks into rosterPairs in a way that would
// (wrongly) suppress the live account's own orphan, and that the archived
// account's own passive heartbeat still never appears on the board.
// ---------------------------------------------------------------------------

test('PERF-154-6 finding 7: an archived account with a roster row AND a heartbeat never appears, and never suppresses a live account\'s own orphan on the same platform_key', () => {
  const db = freshDb();
  addAccount(db, 'acct-live', 'Live Artist');
  // Archived AFTER being rostered — an edge case where the roster row and a
  // heartbeat both still physically exist for a non-live account.
  addAccount(db, 'acct-archived', 'Archived Artist', daysAgo(30));
  addConnection(db, 'acct-archived', 'apple', 'apple'); // roster row survives archival
  recordConnectionCapture({
    accountId: 'acct-archived', platformKey: 'apple', basePlatform: 'apple',
    sourceTier: 'streaming', sourceOrigin: 'passive', rowCount: 7,
    peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });
  // The live account has its OWN unrostered apple heartbeat — same platform_key
  // as the archived account's roster row, different account_id.
  recordConnectionCapture({
    accountId: 'acct-live', platformKey: 'apple', basePlatform: 'apple',
    sourceTier: 'streaming', sourceOrigin: 'passive', rowCount: 11,
    peerId: 'peer-a', nowSyncedIso: daysAgo(1),
  });

  const board = computeFreshnessBoard(null, { nowSyncedIso: NOW });
  assert.equal(findConn(board, 'acct-archived', 'apple'), null, 'the archived account never appears, roster row notwithstanding');
  const live = findConn(board, 'acct-live', 'apple');
  assert.ok(live, 'the live account\'s own orphan surfaces — unaffected by the archived account\'s roster row on the same platform_key');
  assert.equal(live.conn.rostered, false);
  assert.equal(live.conn.rowCount, 11);
  // apple only has ONE live-account contributor, so it is not a shared session.
  assert.equal(live.conn.sharedSession, false);
});
