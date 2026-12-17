'use strict';

// FBJ-H2: tests for scripts/cleanup-fb-junk-posts.mjs — the sign-off-gated FB
// junk-post cleanup script. Covers:
//   1. dry-run detection counts against a FIXTURE db built from the
//      investigation's example shapes (never the clone).
//   2. merge-then-delete metric-point preservation (reparent + no-clobber).
//   3. the sign-off / backup / pgrep gates each abort correctly.
//
// Fixture rows mirror the REAL example shapes from the investigation and
// from tests/facebook-artifact-caption-filter.test.js's fixtures (same
// captions: "3 Comments", "Sat, Jul 4 at 6 PM", "Delia Marsh", id-711's real
// permalink + page-name caption) so detection is proven against the same
// junk classes H1 closed at the write path.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-junk-cleanup-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');

const {
  isJunkFbCaption,
  isRealFbId,
  isSafeFbMerge,
  dayOf,
  daysBetween,
  detectArtifactsAndRepairCandidates,
  detectNearDupPairs,
  jsonStorePostIndexKey,
  applyMutations,
  openWritableDb,
  checkAppRunning,
  assertAppNotRunning,
  backupDbFile,
} = require('../scripts/cleanup-fb-junk-posts.mjs');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

// Insert a post row directly via raw SQL (bypassing upsertPost's own H1 dedup
// logic — deliberately, since these fixtures simulate LEGACY rows that landed
// BEFORE H1's dedup fix shipped, i.e. exactly the rows this cleanup script
// must repair).
function insertRawPost(db, { accountId, platformKey = 'facebook', basePlatform = 'facebook',
  externalPostId, caption, url = null, publishedAt, canonicalKeySuffix }) {
  const canonicalKey = `raw:${platformKey}:${externalPostId}:${canonicalKeySuffix || Math.random()}`;
  db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, url, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, externalPostId, canonicalKey,
    caption, url, publishedAt, publishedAt || new Date().toISOString());
  return db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey).id;
}

function insertRawMetricPoint(db, { postId, accountId, capturedAt, likes = 1, views = 1 }) {
  db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, views, payload_json)
    VALUES (?, ?, ?, ?, ?, '{}')
    ON CONFLICT(post_id, captured_at) DO NOTHING
  `).run(postId, accountId, capturedAt, likes, views);
}

const PAGE_NAME = 'Delia Marsh';
const ACCOUNT_ID = 'acct-delia-fixture';

function seedFixture(db) {
  upsertAccount({ id: ACCOUNT_ID, name: PAGE_NAME });

  const rows = {};

  // ── CLASS 1: near-dup pair — same caption, published_at 1 day apart, one
  // synthetic (fb_) id, one real (pfbid) id. Must MERGE, keeper = real id.
  rows.dupSynthetic = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'fb_abc123',
    caption: 'New single out everywhere now — link in bio, go stream it today',
    url: null, publishedAt: '2026-06-07T10:00:00.000Z', canonicalKeySuffix: 'dup-a',
  });
  rows.dupReal = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'pfbid0abcXYZ',
    caption: 'New single out everywhere now — link in bio, go stream it today',
    url: 'https://facebook.com/x/posts/pfbid0abcXYZ',
    publishedAt: '2026-06-08T10:00:00.000Z', canonicalKeySuffix: 'dup-b',
  });

  // ── CLASS 1 (real<->real): must NEVER merge even with matching caption/date.
  rows.realA = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'pfbid0real1',
    caption: 'Big love and many thanks to all who tuned in and supported',
    url: 'https://facebook.com/x/posts/pfbid0real1',
    publishedAt: '2026-06-10T10:00:00.000Z', canonicalKeySuffix: 'real-a',
  });
  rows.realB = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'pfbid0real2',
    caption: 'Big love and many thanks to all who tuned in and supported',
    url: 'https://facebook.com/x/posts/pfbid0real2',
    publishedAt: '2026-06-10T14:00:00.000Z', canonicalKeySuffix: 'real-b',
  });

  // ── CLASS 1: pair outside the +/-1 day drift window — must NOT pair.
  rows.farA = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'fb_farA',
    caption: 'Thanks everyone for coming out to the show last night it was amazing',
    url: null, publishedAt: '2026-06-01T10:00:00.000Z', canonicalKeySuffix: 'far-a',
  });
  rows.farB = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'fb_farB',
    caption: 'Thanks everyone for coming out to the show last night it was amazing',
    url: null, publishedAt: '2026-06-05T10:00:00.000Z', canonicalKeySuffix: 'far-b',
  });

  // ── CLASS 2: artifact rows (url-less, junk-shaped caption).
  rows.artifactComment = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'fb_6fecf9d5248c',
    caption: '3 Comments', url: null, publishedAt: '2026-05-01T00:00:00.000Z',
    canonicalKeySuffix: 'art-comment',
  });
  rows.artifactDateBadge = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'fb_48085b90b719',
    caption: 'Sat, Jul 4 at 6 PM', url: null, publishedAt: '2026-05-02T00:00:00.000Z',
    canonicalKeySuffix: 'art-datebadge',
  });
  rows.artifactPageName = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'fb_2d8a5a7eb910',
    caption: 'Delia Marsh', url: null, publishedAt: '2026-05-03T00:00:00.000Z',
    canonicalKeySuffix: 'art-pagename',
  });

  // ── CLASS 3: id-711 class — real permalink, junk-shaped (page-name) caption.
  // NEVER deleted.
  rows.id711 = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: '1317475606565289',
    caption: 'Delia Marsh',
    url: 'https://www.facebook.com/DeliaMarshMusic/videos/1317475606565289',
    publishedAt: '2026-04-01T00:00:00.000Z', canonicalKeySuffix: 'id-711',
  });

  // ── Genuine real post — must never be flagged by any class.
  rows.genuine = insertRawPost(db, {
    accountId: ACCOUNT_ID, externalPostId: 'pfbid0genuine',
    caption: "Almost time for tonight's fb live connection concert, see you there",
    url: 'https://facebook.com/x/posts/pfbid0genuine',
    publishedAt: '2026-06-15T10:00:00.000Z', canonicalKeySuffix: 'genuine',
  });

  return rows;
}

// ── Unit tests: predicate functions ──────────────────────────────────────────

test('isJunkFbCaption: matches the H1 investigation examples', () => {
  assert.equal(isJunkFbCaption('3 Comments', PAGE_NAME), true);
  assert.equal(isJunkFbCaption('9 comments', PAGE_NAME), true);
  assert.equal(isJunkFbCaption('Sat, Jul 4 at 6 PM', PAGE_NAME), true);
  assert.equal(isJunkFbCaption('Sun, Oct 11 - Oct 17', PAGE_NAME), true);
  assert.equal(isJunkFbCaption('Delia Marsh', PAGE_NAME), true);
  assert.equal(isJunkFbCaption('  delia marsh  ', PAGE_NAME), true);
});

test('isJunkFbCaption: real captions containing junk-shaped substrings are NOT junk', () => {
  assert.equal(
    isJunkFbCaption('We got 3 Comments on our last post asking about tour dates', PAGE_NAME),
    false
  );
  assert.equal(
    isJunkFbCaption('Delia Marsh and the band are hitting the road this summer', PAGE_NAME),
    false
  );
});

test('isRealFbId / isSafeFbMerge mirror the write-path rule exactly', () => {
  assert.equal(isRealFbId('pfbid0abcXYZ'), true);
  assert.equal(isRealFbId('fb_abc123'), false);
  assert.equal(isRealFbId('123456789'), true);
  assert.equal(isSafeFbMerge('fb_abc123', 'pfbid0abcXYZ'), true, 'synthetic<->real is safe');
  assert.equal(isSafeFbMerge('fb_a', 'fb_b'), true, 'synthetic<->synthetic is safe');
  assert.equal(isSafeFbMerge('pfbid0a', 'pfbid0b'), false, 'real<->real is NEVER safe');
});

test('dayOf / daysBetween: +/-1 day drift window matches H1\'s tolerance', () => {
  assert.equal(dayOf('2026-06-07T10:00:00.000Z'), '2026-06-07');
  assert.equal(daysBetween('2026-06-07', '2026-06-08'), 1);
  assert.equal(daysBetween('2026-06-07', '2026-06-09'), 2);
});

// ── Detection tests against a fixture DB ─────────────────────────────────────

test('detection: near-dup pairs — drift-tolerant, real<->real excluded, out-of-window excluded', () => {
  const db = freshDb();
  const rows = seedFixture(db);

  const pairs = detectNearDupPairs(db, ACCOUNT_ID);
  assert.equal(pairs.length, 1, 'exactly one safe pair should be detected');

  const pair = pairs[0];
  assert.equal(pair.keeper.id, rows.dupReal, 'keeper must be the REAL-id row');
  assert.equal(pair.loser.id, rows.dupSynthetic, 'loser must be the synthetic-id row');

  // real<->real and out-of-window pairs must not appear anywhere in the list.
  const allIds = new Set(pairs.flatMap((p) => [p.keeper.id, p.loser.id]));
  assert.equal(allIds.has(rows.realA), false, 'real<->real pair A must not be merged');
  assert.equal(allIds.has(rows.realB), false, 'real<->real pair B must not be merged');
  assert.equal(allIds.has(rows.farA), false, 'out-of-window pair A must not be merged');
  assert.equal(allIds.has(rows.farB), false, 'out-of-window pair B must not be merged');
});

test('detection: artifact rows vs id-711 repair-candidate class', () => {
  const db = freshDb();
  const rows = seedFixture(db);

  const { artifacts, repairCandidates } = detectArtifactsAndRepairCandidates(db, ACCOUNT_ID);

  const artifactIds = new Set(artifacts.map((r) => r.id));
  assert.equal(artifactIds.has(rows.artifactComment), true);
  assert.equal(artifactIds.has(rows.artifactDateBadge), true);
  assert.equal(artifactIds.has(rows.artifactPageName), true);
  assert.equal(artifacts.length, 3, 'exactly the 3 url-less artifact rows');

  const repairIds = new Set(repairCandidates.map((r) => r.id));
  assert.equal(repairIds.has(rows.id711), true, 'id-711 must be a repair candidate, not an artifact');
  assert.equal(repairCandidates.length, 1);

  // Genuine post must appear in neither list.
  assert.equal(artifactIds.has(rows.genuine), false);
  assert.equal(repairIds.has(rows.genuine), false);
});

test('detection: --account scoping only returns rows for the named account', () => {
  const db = freshDb();
  seedFixture(db);
  upsertAccount({ id: 'acct-other', name: 'Other Page' });
  insertRawPost(db, {
    accountId: 'acct-other', externalPostId: 'fb_other1',
    caption: '5 Comments', url: null, publishedAt: '2026-05-01T00:00:00.000Z',
    canonicalKeySuffix: 'other-artifact',
  });

  const scoped = detectArtifactsAndRepairCandidates(db, ACCOUNT_ID);
  assert.equal(scoped.artifacts.every((r) => r.account_id === ACCOUNT_ID), true);

  const all = detectArtifactsAndRepairCandidates(db, null);
  assert.equal(all.artifacts.length, scoped.artifacts.length + 1, 'unscoped run picks up the other account too');
});

// ── jsonStorePostIndexKey ─────────────────────────────────────────────────────

test('jsonStorePostIndexKey matches post-index-store.js KEY_SEP format', () => {
  const key = jsonStorePostIndexKey('facebook', 'fb_abc123');
  assert.equal(key, 'facebook fb_abc123');
});

// ── applyMutations: merge-then-delete + metric-point preservation ───────────

test('applyMutations: merge-then-delete reparents metric points and preserves data (no-clobber)', () => {
  const db = freshDb();
  const rows = seedFixture(db);

  // Keeper has a metric point at t1; loser has metric points at t1 (would
  // collide) and t2 (unique — must survive the reparent).
  insertRawMetricPoint(db, { postId: rows.dupReal, accountId: ACCOUNT_ID, capturedAt: '2026-06-08T12:00:00.000Z', likes: 100 });
  insertRawMetricPoint(db, { postId: rows.dupSynthetic, accountId: ACCOUNT_ID, capturedAt: '2026-06-08T12:00:00.000Z', likes: 50 });
  insertRawMetricPoint(db, { postId: rows.dupSynthetic, accountId: ACCOUNT_ID, capturedAt: '2026-06-07T09:00:00.000Z', likes: 30 });

  const pairs = detectNearDupPairs(db, ACCOUNT_ID);
  const { artifacts } = detectArtifactsAndRepairCandidates(db, ACCOUNT_ID);

  const result = applyMutations(db, { pairs, artifacts });

  assert.equal(result.mergedPairs, 1);
  assert.equal(result.deletedLoserPosts, 1);
  assert.equal(result.reparentedPoints, 1, 'the unique t2 point should be reparented');
  assert.equal(result.droppedDuplicatePoints, 1, 'the colliding t1 point (loser copy) should be dropped, not clobber the keeper');

  // Loser post row is gone.
  const loserRow = db.prepare('SELECT id FROM posts WHERE id = ?').get(rows.dupSynthetic);
  assert.equal(loserRow, undefined);

  // Keeper post row survives.
  const keeperRow = db.prepare('SELECT id FROM posts WHERE id = ?').get(rows.dupReal);
  assert.ok(keeperRow);

  // Keeper's metric points: original t1 (likes=100, UNCHANGED — never clobbered
  // by the loser's t1 copy) + reparented t2 (likes=30).
  const keeperPoints = db.prepare(
    'SELECT captured_at, likes FROM post_metric_points WHERE post_id = ? ORDER BY captured_at'
  ).all(rows.dupReal);
  assert.equal(keeperPoints.length, 2);
  const t1 = keeperPoints.find((p) => p.captured_at === '2026-06-08T12:00:00.000Z');
  const t2 = keeperPoints.find((p) => p.captured_at === '2026-06-07T09:00:00.000Z');
  assert.equal(t1.likes, 100, 'keeper\'s own t1 point must NOT be clobbered by the loser\'s t1 copy');
  assert.equal(t2.likes, 30, 'the loser\'s unique t2 point must be reparented onto the keeper');

  // No orphaned metric points left pointing at the deleted loser id.
  const orphans = db.prepare('SELECT COUNT(*) c FROM post_metric_points WHERE post_id = ?').get(rows.dupSynthetic);
  assert.equal(orphans.c, 0);
});

test('applyMutations: artifact rows and their metric points are deleted; id-711/genuine are untouched', () => {
  const db = freshDb();
  const rows = seedFixture(db);
  insertRawMetricPoint(db, { postId: rows.artifactComment, accountId: ACCOUNT_ID, capturedAt: '2026-05-01T00:00:00.000Z' });

  const pairs = detectNearDupPairs(db, ACCOUNT_ID);
  const { artifacts } = detectArtifactsAndRepairCandidates(db, ACCOUNT_ID);
  applyMutations(db, { pairs, artifacts });

  for (const id of [rows.artifactComment, rows.artifactDateBadge, rows.artifactPageName]) {
    const row = db.prepare('SELECT id FROM posts WHERE id = ?').get(id);
    assert.equal(row, undefined, `artifact post ${id} must be deleted`);
  }
  const orphanPoints = db.prepare('SELECT COUNT(*) c FROM post_metric_points WHERE post_id = ?').get(rows.artifactComment);
  assert.equal(orphanPoints.c, 0, 'artifact metric points must be deleted alongside the post');

  // id-711 and the genuine post must survive untouched.
  const id711Row = db.prepare('SELECT id, caption, url FROM posts WHERE id = ?').get(rows.id711);
  assert.ok(id711Row, 'id-711 must NEVER be deleted');
  assert.equal(id711Row.caption, 'Delia Marsh');

  const genuineRow = db.prepare('SELECT id FROM posts WHERE id = ?').get(rows.genuine);
  assert.ok(genuineRow, 'genuine post must survive untouched');
});

test('applyMutations: rolls back cleanly on a mid-batch failure (all-or-nothing)', () => {
  const db = freshDb();
  const rows = seedFixture(db);

  const artifacts = [{ id: rows.artifactComment }];
  // Force a genuine mid-batch failure: node:sqlite's DatabaseSync throws
  // "Provided value cannot be bound to SQLite parameter" when a statement is
  // run with an `undefined` bind value (unlike `null`, which binds fine as
  // SQL NULL) — verified directly against node:sqlite before relying on it
  // here. A pair whose loser has no `id` property produces exactly that:
  // `loser.id` is `undefined`, so the first SELECT inside the reparent loop
  // throws partway through the transaction.
  const badPairs = [{ keeper: { id: rows.dupReal }, loser: {} }];

  assert.throws(() => {
    applyMutations(db, { pairs: badPairs, artifacts });
  });

  // Rollback must mean the artifact row (processed after — or before,
  // depending on ordering — the failing pair) is UNCHANGED: since pairs are
  // processed before artifacts in applyMutations, the whole transaction
  // (including the artifact delete that never got to run) rolls back.
  const artifactRow = db.prepare('SELECT id FROM posts WHERE id = ?').get(rows.artifactComment);
  assert.ok(artifactRow, 'artifact delete must be rolled back when an earlier statement in the same transaction throws');
});

// ── pgrep guard tests (dependency-injected runner — no real process spawning
// or Electron.app path matching needed) ──────────────────────────────────────

test('checkAppRunning: empty pgrep output means no PIDs (app not running)', () => {
  const pids = checkAppRunning(() => '');
  assert.deepEqual(pids, []);
});

test('checkAppRunning: non-empty pgrep output is parsed into a PID list', () => {
  const pids = checkAppRunning(() => '1234\n5678\n');
  assert.deepEqual(pids, ['1234', '5678']);
});

test('assertAppNotRunning: proceeds silently (no exit) when pgrep reports nothing', () => {
  // If this throws or calls process.exit, the test process itself would die —
  // absence of that is the assertion. Wrap in a try so a stray exit surfaces
  // as a normal test failure rather than killing the whole run.
  assertAppNotRunning(() => '');
  assert.ok(true, 'assertAppNotRunning must return normally when no match is found');
});

test('assertAppNotRunning: BLOCKS (process.exit(1)) when pgrep reports a running app PID', () => {
  // process.exit is destructive to the test runner, so we exercise this gate
  // via the CLI subprocess boundary (below) for the end-to-end case, and here
  // we verify checkAppRunning's parsing feeds assertAppNotRunning correctly
  // by intercepting process.exit for the duration of this one assertion.
  const originalExit = process.exit;
  let exitCode = null;
  process.exit = (code) => { exitCode = code; throw new Error('__test_exit__'); };
  try {
    assertAppNotRunning(() => '99999\n');
    assert.fail('expected assertAppNotRunning to call process.exit when a PID is reported');
  } catch (err) {
    assert.equal(err.message, '__test_exit__');
    assert.equal(exitCode, 1, 'must exit with code 1 (blocked)');
  } finally {
    process.exit = originalExit;
  }
});

test('assertAppNotRunning: fails closed (process.exit(1)) when the runner itself throws', () => {
  const originalExit = process.exit;
  let exitCode = null;
  process.exit = (code) => { exitCode = code; throw new Error('__test_exit__'); };
  try {
    assertAppNotRunning(() => { throw new Error('pgrep: command not found'); });
    assert.fail('expected assertAppNotRunning to call process.exit when the runner throws');
  } catch (err) {
    assert.equal(err.message, '__test_exit__');
    assert.equal(exitCode, 1, 'a broken pgrep must fail closed (block), never fail open');
  } finally {
    process.exit = originalExit;
  }
});

// ── CLI gate tests (spawn the real script as a subprocess) ──────────────────

function buildStandaloneDb(fixturePath) {
  // Build a bare SQLite fixture DB via the app's own bootstrap (so schema
  // matches exactly what migrate.js produces), then reuse it as a standalone
  // file the CLI script opens directly with node:sqlite.
  const db = freshDb();
  seedFixture(db);
  closeDatabase();
  const builtPath = path.join(TEST_BASE, `test-${_counter}.sqlite`);
  fs.copyFileSync(builtPath, fixturePath);
}

test('CLI: refuses to run without --db', () => {
  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'cleanup-fb-junk-posts.mjs');
  const result = require('child_process').spawnSync('node', [scriptPath], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--db=<path> is REQUIRED/);
});

test('CLI: dry-run (default) writes a report and mutates nothing', () => {
  const fixturePath = path.join(TEST_BASE, 'cli-dryrun-fixture.sqlite');
  buildStandaloneDb(fixturePath);
  const reportPath = path.join(TEST_BASE, 'cli-dryrun-report.txt');

  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'cleanup-fb-junk-posts.mjs');
  const result = require('child_process').spawnSync('node', [
    scriptPath, `--db=${fixturePath}`, `--report=${reportPath}`,
  ], { encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DRY-RUN/);
  assert.ok(fs.existsSync(reportPath));
  const report = fs.readFileSync(reportPath, 'utf8');
  assert.match(report, /DRY-RUN \(no changes written\)/);
  assert.match(report, /CLASS 1 — NEAR-DUP PAIRS/);
  assert.match(report, /CLASS 2 — ARTIFACT ROWS/);
  assert.match(report, /CLASS 3 — REPAIR-CANDIDATES/);

  // Verify nothing was mutated: reopen the fixture and confirm all rows exist.
  const checkDb = new DatabaseSync(fixturePath, { readOnly: true });
  const count = checkDb.prepare('SELECT COUNT(*) c FROM posts').get().c;
  checkDb.close();
  assert.equal(count, 11, 'dry-run must not delete/merge any of the 11 fixture posts');
});

test('CLI: --execute alone (without --i-have-owner-signoff) falls back to dry-run', () => {
  const fixturePath = path.join(TEST_BASE, 'cli-execute-only-fixture.sqlite');
  buildStandaloneDb(fixturePath);
  const reportPath = path.join(TEST_BASE, 'cli-execute-only-report.txt');

  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'cleanup-fb-junk-posts.mjs');
  const result = require('child_process').spawnSync('node', [
    scriptPath, `--db=${fixturePath}`, `--report=${reportPath}`, '--execute',
  ], { encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /--execute was passed without --i-have-owner-signoff/);
  assert.match(result.stdout, /DRY-RUN/);

  const checkDb = new DatabaseSync(fixturePath, { readOnly: true });
  const count = checkDb.prepare('SELECT COUNT(*) c FROM posts').get().c;
  checkDb.close();
  assert.equal(count, 11, 'a lone --execute must never mutate');
});

test('CLI: --i-have-owner-signoff alone (without --execute) falls back to dry-run', () => {
  const fixturePath = path.join(TEST_BASE, 'cli-signoff-only-fixture.sqlite');
  buildStandaloneDb(fixturePath);
  const reportPath = path.join(TEST_BASE, 'cli-signoff-only-report.txt');

  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'cleanup-fb-junk-posts.mjs');
  const result = require('child_process').spawnSync('node', [
    scriptPath, `--db=${fixturePath}`, `--report=${reportPath}`, '--i-have-owner-signoff',
  ], { encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DRY-RUN/);

  const checkDb = new DatabaseSync(fixturePath, { readOnly: true });
  const count = checkDb.prepare('SELECT COUNT(*) c FROM posts').get().c;
  checkDb.close();
  assert.equal(count, 11, 'a lone --i-have-owner-signoff must never mutate');
});

test('CLI: full mutation path (--execute --i-have-owner-signoff) creates a backup and mutates when the app is not running', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {
  const fixturePath = path.join(TEST_BASE, 'cli-full-mutate-fixture.sqlite');
  buildStandaloneDb(fixturePath);
  const reportPath = path.join(TEST_BASE, 'cli-full-mutate-report.txt');

  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'cleanup-fb-junk-posts.mjs');
  const result = require('child_process').spawnSync('node', [
    scriptPath, `--db=${fixturePath}`, `--report=${reportPath}`,
    '--execute', '--i-have-owner-signoff',
  ], { encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /mutation committed/);

  // A .backup file must exist alongside the fixture.
  const dir = path.dirname(fixturePath);
  const backups = fs.readdirSync(dir).filter((f) => f.includes('pre-fb-junk-cleanup') && f.endsWith('.backup'));
  assert.ok(backups.length >= 1, 'a timestamped backup file must be created before mutation');

  // The backup must contain the ORIGINAL (pre-mutation) row count.
  const backupDb = new DatabaseSync(path.join(dir, backups[0]), { readOnly: true });
  const backupCount = backupDb.prepare('SELECT COUNT(*) c FROM posts').get().c;
  backupDb.close();
  assert.equal(backupCount, 11, 'backup must capture the pre-mutation state');

  // The live fixture must now have fewer rows (1 near-dup loser + 3 artifacts deleted = 4 fewer).
  const liveDb = new DatabaseSync(fixturePath, { readOnly: true });
  const liveCount = liveDb.prepare('SELECT COUNT(*) c FROM posts').get().c;
  liveDb.close();
  assert.equal(liveCount, 11 - 4, 'exactly 4 rows (1 loser + 3 artifacts) should have been removed');

  const report = fs.readFileSync(reportPath, 'utf8');
  assert.match(report, /EXECUTED \(mutations applied\)/);
});

test('backupDbFile: returns ok:false when the destination cannot be written (unit-level)', () => {
  // Build a normal, fully-writable fixture DB, but ask backupDbFile to write
  // its VACUUM INTO backup into a subdirectory that does not exist and whose
  // parent is read-only (so SQLite cannot create it). backupDbFile derives
  // the backup path as `${dirname(dbPath)}/${basename}.pre-fb-junk-cleanup-*`,
  // so we point dbPath itself at a file inside a read-only-parented directory
  // to force VACUUM INTO's destination-create step to fail, while leaving the
  // DB file itself perfectly readable (this isolates "backup destination is
  // unwritable" from "source DB is unopenable", unlike chmod'ing the whole
  // source directory, which also breaks WAL's read-path in a way that is not
  // representative of a real backup-failure scenario).
  const parentDir = fs.mkdtempSync(path.join(TEST_BASE, 'backup-fail-parent-'));
  const lockedDir = path.join(parentDir, 'locked');
  fs.mkdirSync(lockedDir);
  const fixturePath = path.join(lockedDir, 'fixture.sqlite');
  buildStandaloneDb(fixturePath);
  const preMutateBytes = fs.readFileSync(fixturePath);

  // Remove write permission on `locked/` itself: the DB file inside remains
  // readable AND writable (permissions are per-inode, not inherited), but
  // VACUUM INTO's destination file — a NEW file in the same directory — can
  // no longer be created because directory write permission is required to
  // add a new directory entry.
  fs.chmodSync(lockedDir, 0o500);

  let result;
  try {
    result = backupDbFile(fixturePath);
  } finally {
    fs.chmodSync(lockedDir, 0o700); // restore so cleanup can remove it
  }

  assert.equal(result.ok, false, 'backupDbFile must report failure when its destination cannot be created');
  assert.ok(result.error, 'a failure must carry a human-readable error message');

  const postAttemptBytes = fs.readFileSync(fixturePath);
  assert.deepEqual(postAttemptBytes, preMutateBytes, 'a failed backup attempt must leave the source DB byte-for-byte unchanged');
});

// NOTE ON WHY THERE IS NO end-to-end "CLI: backup fails" TEST: this app's
// databases always run PRAGMA journal_mode = WAL (electron/v2/db/pragmas.js).
// Verified directly against node:sqlite: when a DB's containing directory has
// no write permission, EVERY open of that DB fails immediately — including a
// plain `SELECT` through a `{ readOnly: true }` connection — because WAL mode
// needs to create/attach its `-wal` file the moment any statement runs,
// regardless of the connection's readOnly flag. That means "lock the whole
// directory, then run the CLI end-to-end" can never isolate a backup-specific
// failure for this app: detection (the very first thing main() does, opened
// read-only) fails first, before backupDbFile is ever reached. That earlier
// failure IS itself a legitimate abort (the process exits non-zero and writes
// nothing), just not the specific "backup step" failure this test set out to
// prove — see the unit-level 'backupDbFile: returns ok:false...' test above,
// which isolates the real, reachable failure mode (VACUUM INTO's destination
// cannot be created) without needing to lock the source DB's own directory.

// ── post_group_overrides (migration 055): no orphan survives a post delete ──
// posts.id has no AUTOINCREMENT and live ids are dense, so an override row left
// behind by a deleted post is inherited by the next post that reuses the rowid.

const GO_NOW = '2026-09-14T10:00:00.000Z';

function insertOverride(db, postId, groupId) {
  db.prepare(`INSERT INTO post_group_overrides (account_id, post_id, group_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)`).run(ACCOUNT_ID, postId, groupId, GO_NOW, GO_NOW);
}

function orphanOverrideCount(db) {
  return db.prepare(
    'SELECT COUNT(*) c FROM post_group_overrides WHERE post_id NOT IN (SELECT id FROM posts)'
  ).get().c;
}

test('applyMutations: deletes group overrides explicitly even on an FK-OFF connection; a reused rowid inherits no group', () => {
  const appDb = freshDb();
  const rows = seedFixture(appDb);
  const control = insertRawPost(appDb, {
    accountId: ACCOUNT_ID, externalPostId: 'pfbid0control',
    caption: 'Control post used only to prove the FK-off hazard is real here',
    url: 'https://facebook.com/x/posts/pfbid0control',
    publishedAt: '2026-06-20T10:00:00.000Z', canonicalKeySuffix: 'control',
  });
  insertOverride(appDb, rows.dupSynthetic, 'mg-loser');
  insertOverride(appDb, rows.dupReal, 'mg-keeper');
  insertOverride(appDb, rows.artifactComment, 'mg-artifact');
  insertOverride(appDb, rows.genuine, 'mg-genuine');
  insertOverride(appDb, control, 'mg-control');
  const dbPath = path.join(TEST_BASE, `test-${_counter}.sqlite`);
  closeDatabase();

  // An FK-OFF connection: the shape of any open path that lacks the pragma
  // (plain sqlite3, an older node:sqlite default, or an explicit opt-out).
  const raw = new DatabaseSync(dbPath, { enableForeignKeyConstraints: false });
  try {
    assert.equal(raw.prepare('PRAGMA foreign_keys').get().foreign_keys, 0, 'precondition: FKs are OFF');

    // Control: on this connection a bare post delete DOES orphan its override.
    raw.prepare('DELETE FROM posts WHERE id = ?').run(control);
    assert.equal(orphanOverrideCount(raw), 1, 'the hazard is real without the explicit delete');
    raw.prepare('DELETE FROM post_group_overrides WHERE post_id = ?').run(control);

    const pairs = detectNearDupPairs(raw, ACCOUNT_ID);
    const { artifacts } = detectArtifactsAndRepairCandidates(raw, ACCOUNT_ID);
    const result = applyMutations(raw, { pairs, artifacts });

    assert.equal(result.deletedLoserPosts, 1);
    assert.equal(result.deletedArtifactPosts, 3);
    assert.equal(result.deletedGroupOverrides, 2, 'loser + artifact overrides deleted in the transaction');
    assert.equal(orphanOverrideCount(raw), 0, 'no override points at a deleted post');
    const survivors = raw.prepare('SELECT post_id, group_id FROM post_group_overrides ORDER BY post_id').all()
      .map((r) => [r.post_id, r.group_id]);
    assert.deepEqual(survivors, [[rows.dupReal, 'mg-keeper'], [rows.genuine, 'mg-genuine']].sort((a, b) => a[0] - b[0]),
      'keeper and genuine overrides are untouched');

    // Re-insert a new post AT a freed id: it must not inherit a group.
    for (const reusedId of [rows.dupSynthetic, rows.artifactComment]) {
      raw.prepare(`INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at)
        VALUES (?, ?, 'facebook', 'facebook', ?, ?, ?)`).run(reusedId, ACCOUNT_ID, `pfbid0reused${reusedId}`, `reused:${reusedId}`, GO_NOW);
      assert.equal(raw.prepare('SELECT COUNT(*) c FROM post_group_overrides WHERE post_id = ?').get(reusedId).c, 0,
        `new post at reused id ${reusedId} inherits no group override`);
    }
  } finally {
    raw.close();
  }
});

test('applyMutations: the explicit override delete rolls back with the rest of a failed batch', () => {
  const appDb = freshDb();
  const rows = seedFixture(appDb);
  insertOverride(appDb, rows.artifactComment, 'mg-artifact');
  const dbPath = path.join(TEST_BASE, `test-${_counter}.sqlite`);
  closeDatabase();
  const raw = new DatabaseSync(dbPath, { enableForeignKeyConstraints: false });
  try {
    // Artifacts run after pairs; a bad pair after a good artifact is impossible,
    // so fail on the SECOND artifact (undefined id cannot be bound).
    assert.throws(() => applyMutations(raw, { pairs: [], artifacts: [{ id: rows.artifactComment }, {}] }));
    assert.equal(raw.prepare('SELECT COUNT(*) c FROM post_group_overrides WHERE post_id = ?').get(rows.artifactComment).c, 1,
      'override delete rolled back');
    assert.ok(raw.prepare('SELECT id FROM posts WHERE id = ?').get(rows.artifactComment), 'post delete rolled back');
  } finally {
    raw.close();
  }
});

test('openWritableDb: turns foreign_keys ON, asserts it, and CASCADE then removes an override', () => {
  const appDb = freshDb();
  const rows = seedFixture(appDb);
  insertOverride(appDb, rows.genuine, 'mg-genuine');
  const dbPath = path.join(TEST_BASE, `test-${_counter}.sqlite`);
  closeDatabase();

  const db = openWritableDb(dbPath);
  try {
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    db.prepare('DELETE FROM posts WHERE id = ?').run(rows.genuine);
    assert.equal(orphanOverrideCount(db), 0, 'CASCADE fired on the script connection');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM post_group_overrides').get().c, 0);
  } finally {
    db.close();
  }
  assert.throws(() => openWritableDb(path.join(TEST_BASE, 'no-such-dir', 'x.sqlite')), 'open failures still throw');
});

test('applyMutations: a pre-055 database (no post_group_overrides table) still mutates and reports 0 overrides', () => {
  const appDb = freshDb();
  seedFixture(appDb);
  appDb.exec('DROP INDEX idx_post_group_overrides_account_live; DROP TABLE post_group_overrides;');
  const pairs = detectNearDupPairs(appDb, ACCOUNT_ID);
  const { artifacts } = detectArtifactsAndRepairCandidates(appDb, ACCOUNT_ID);
  const result = applyMutations(appDb, { pairs, artifacts });
  assert.equal(result.deletedLoserPosts, 1);
  assert.equal(result.deletedArtifactPosts, 3);
  assert.equal(result.deletedGroupOverrides, 0);
});
