'use strict';

// Migration 035 test (DISC-2: merge Pandora pandora-track husks WITH metric points
// into their title-keyed canonical sibling).
//
// 035 is a DATA-FIX migration (no schema change). This file asserts:
//   * ledger: recorded exactly once after bootstrap; a re-bootstrap does NOT
//     re-apply it (file-level idempotent);
//   * additive: introduces/removes no tables;
//   * BEHAVIOUR: a pandora-track husk that carries stream points (the class 027
//     and the read-model husk filter both SKIP, because they only handle ZERO-
//     point husks) is folded into the populated same-title canonical sibling —
//     points SUMMED per (platform, captured_at) — and the husk row is deleted;
//   * data idempotency: re-running the body changes nothing;
//   * conservative guards: a husk with NO populated same-title sibling, and an
//     AMBIGUOUS husk (two populated same-title siblings), are both left untouched.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-035-'));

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
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');

const MIGRATION = '035_merge_pandora_husk_metric_points.sql';
const MIGRATION_SQL = fs.readFileSync(
  path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema', MIGRATION),
  'utf8',
);

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function uid() { return `t_${crypto.randomUUID()}`; }
function now() { return new Date().toISOString(); }

function seedAccount(db, id = uid()) {
  const ts = now();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run(id, 'Test Artist', ts, ts);
  return id;
}
function seedRelease(db, accountId, title, canonicalKey, id = uid()) {
  const ts = now();
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, release_date, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?)`).run(id, accountId, title, canonicalKey, '2026-01-01', ts, ts);
  return id;
}
function seedPoint(db, releaseId, capturedAt, streams) {
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
              VALUES (?,?,?,?,?,?)`).run(releaseId, 'pandora', capturedAt, streams, 'extension', '{}');
}
function seedSource(db, accountId, releaseId, capturedAt, period, kind, ref, { streams = null, thumbs = null, listeners = null, pct = null } = {}) {
  db.prepare(`INSERT INTO release_sources
      (account_id, release_id, platform_key, captured_at, period, kind, ref, name, pct, streams, thumbs, listeners, source, payload_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(accountId, releaseId, 'pandora', capturedAt, period, kind, ref, ref, pct, streams, thumbs, listeners, 'extension', '{}');
}
function seedInsight(db, accountId, releaseId, capturedAt, period, kind, label, { valueNum = null, valuePct = null, rank = null } = {}) {
  db.prepare(`INSERT INTO release_insights
      (account_id, release_id, platform_key, captured_at, period, kind, label, value_num, value_pct, rank, source, payload_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(accountId, releaseId, 'pandora', capturedAt, period, kind, label, valueNum, valuePct, rank, 'extension', '{}');
}
function seedGeo(db, accountId, releaseId, capturedAt, period, scope, code, name, { listeners = null, activeListeners = null, activePct = null } = {}) {
  db.prepare(`INSERT INTO release_geo
      (account_id, release_id, platform_key, captured_at, period, scope, code, name, listeners, active_listeners, active_pct, source, payload_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(accountId, releaseId, 'applemusic', capturedAt, period, scope, code, name, listeners, activeListeners, activePct, 'extension', '{}');
}
function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name).sort();
}

// ── Ledger / additive ───────────────────────────────────────────────────────────

test('035: recorded exactly once; re-bootstrap does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let n = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?').get(MIGRATION).n;
  assert.equal(n, 1, 'recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile);
  n = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?').get(MIGRATION).n;
  assert.equal(n, 1, 're-bootstrap must NOT re-apply');
});

test('035: additive — adds/removes no tables', () => {
  const db = freshDb();
  const names = tableNames(db);
  assert.ok(names.includes('releases') && names.includes('release_metric_points'));
  assert.ok(!names.some((t) => t.includes('_035')), 'no stray scratch table');
});

// ── Behaviour: fold with-points husk into the canonical sibling ──────────────────

test('035: folds a with-points pandora-track husk into the title sibling (streams summed), deletes husk', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const canon = seedRelease(db, acc, 'Pantomime', 'title:pantomime');
  seedPoint(db, canon, '2026-06-01', 5);                 // canonical's own pandora reading
  const huskA = seedRelease(db, acc, 'Pantomime', 'pandora-track:TR:A');
  seedPoint(db, huskA, '2026-06-18', 13);
  const huskB = seedRelease(db, acc, 'Pantomime', 'pandora-track:TR:B');
  seedPoint(db, huskB, '2026-06-18', 1);

  db.exec(MIGRATION_SQL);

  // Husks gone; only the canonical remains.
  assert.equal(db.prepare("SELECT COUNT(*) n FROM releases WHERE account_id=? AND canonical_key LIKE 'pandora-track:%'").get(acc).n, 0, 'no husks remain');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM releases WHERE account_id=?').get(acc).n, 1, 'one release left');

  // Points folded onto the canonical: 06-01 untouched (5); 06-18 summed (13+1=14).
  const pts = db.prepare("SELECT captured_at, streams FROM release_metric_points WHERE release_id=? AND platform_key='pandora' ORDER BY captured_at").all(canon);
  assert.equal(pts.length, 2);
  assert.equal(pts[0].captured_at, '2026-06-01');
  assert.equal(Number(pts[0].streams), 5);
  assert.equal(pts[1].captured_at, '2026-06-18');
  assert.equal(Number(pts[1].streams), 14, 'husk streams 13 + 1 summed onto the canonical');
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('035: data-idempotent — re-running the body changes nothing', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const canon = seedRelease(db, acc, 'Marlow', 'title:marlow');
  seedPoint(db, canon, '2026-06-16', 37);
  const husk = seedRelease(db, acc, 'Marlow', 'pandora-track:TR:Z');
  seedPoint(db, husk, '2026-06-22', 11);

  db.exec(MIGRATION_SQL);
  const afterFirst = db.prepare("SELECT captured_at, streams FROM release_metric_points WHERE release_id=? ORDER BY captured_at").all(canon);
  db.exec(MIGRATION_SQL); // re-run
  const afterSecond = db.prepare("SELECT captured_at, streams FROM release_metric_points WHERE release_id=? ORDER BY captured_at").all(canon);
  assert.deepEqual(afterSecond, afterFirst, 're-run must not double-count');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM releases WHERE account_id=?').get(acc).n, 1);
});

// ── Conservative guards ─────────────────────────────────────────────────────────

test('035: leaves a husk with NO populated same-title sibling untouched', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const lone = seedRelease(db, acc, 'Solo Track', 'pandora-track:TR:SOLO');
  seedPoint(db, lone, '2026-06-18', 9);

  db.exec(MIGRATION_SQL);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM releases WHERE id=?').get(lone).n, 1, 'lone pandora-track release survives');
});

test('035: leaves an AMBIGUOUS husk (two populated same-title siblings) untouched', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const sibA = seedRelease(db, acc, 'Twin', 'title:twin');
  seedPoint(db, sibA, '2026-06-01', 100);
  const sibB = seedRelease(db, acc, 'Twin', 'upc:0001'); // a 2nd populated, non-husk same-title row
  seedPoint(db, sibB, '2026-06-01', 200);
  const husk = seedRelease(db, acc, 'Twin', 'pandora-track:TR:T');
  seedPoint(db, husk, '2026-06-18', 7);

  db.exec(MIGRATION_SQL);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM releases WHERE id=?').get(husk).n, 1, 'ambiguous husk left alone (never guesses)');
});

// ── Finding 5: Pandora-ONLY husk cluster (no non-husk sibling) collapses to one ──

test('035: collapses a Pandora-ONLY husk pair (no non-husk sibling) into ONE survivor; points summed', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  // Two POPULATED pandora-track husks share a title; there is NO populated non-husk
  // sibling (Phase A's single-sibling fold therefore never fires). The old shaper
  // minted the same Pandora recording under two TR ids; this must collapse to one.
  const huskA = seedRelease(db, acc, 'Pandora Only', 'pandora-track:TR:PA-A'); // MIN(id)? ids are random uuids — survivor is MIN(id) lexicographically
  seedPoint(db, huskA, '2026-06-01', 10);
  seedPoint(db, huskA, '2026-06-18', 4);
  const huskB = seedRelease(db, acc, 'Pandora Only', 'pandora-track:TR:PA-B');
  seedPoint(db, huskB, '2026-06-18', 3);

  db.exec(MIGRATION_SQL);

  // Exactly ONE pandora-track release remains for this account (the inflated
  // duplicate Releases count is gone).
  const remaining = db.prepare("SELECT id FROM releases WHERE account_id=? AND canonical_key LIKE 'pandora-track:%'").all(acc);
  assert.equal(remaining.length, 1, 'cluster collapsed to a single survivor');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM releases WHERE account_id=?').get(acc).n, 1, 'one release left');
  const surv = remaining[0].id;

  // No points were lost: 06-01 only on A (10); 06-18 summed across both (4+3=7).
  const pts = db.prepare("SELECT captured_at, streams FROM release_metric_points WHERE release_id=? ORDER BY captured_at").all(surv);
  assert.equal(pts.length, 2);
  assert.equal(pts[0].captured_at, '2026-06-01');
  assert.equal(Number(pts[0].streams), 10);
  assert.equal(pts[1].captured_at, '2026-06-18');
  assert.equal(Number(pts[1].streams), 7, 'loser husk streams folded into the survivor (4+3)');
  // No orphaned points left behind from the deleted loser.
  assert.equal(db.prepare('SELECT COUNT(*) n FROM release_metric_points WHERE release_id NOT IN (SELECT id FROM releases)').get().n, 0, 'no orphan points');
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

  // Idempotent: re-running changes nothing (the cluster is now size 1).
  db.exec(MIGRATION_SQL);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM releases WHERE account_id=? AND canonical_key LIKE 'pandora-track:%'").get(acc).n, 1, 're-run leaves the lone survivor');
  const pts2 = db.prepare("SELECT streams FROM release_metric_points WHERE release_id=? ORDER BY captured_at").all(surv).map((r) => Number(r.streams));
  assert.deepEqual(pts2, [10, 7], 're-run does not double-count');
});

test('035: a LONE Pandora-only husk (unique title) survives — only clusters of 2+ collapse', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const lone = seedRelease(db, acc, 'Lone Unique', 'pandora-track:TR:LONE');
  seedPoint(db, lone, '2026-06-18', 12);

  db.exec(MIGRATION_SQL);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM releases WHERE id=?').get(lone).n, 1, 'a single-husk title is never collapsed');
  assert.equal(Number(db.prepare('SELECT streams FROM release_metric_points WHERE release_id=?').get(lone).streams), 12);
});

// ── Finding 11: COLLIDING detail rows are SUMMED onto the sibling, not dropped ───

test('035: colliding release_sources/insights/geo rows are SUMMED onto the sibling (additive cols), pct/rank kept', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const canon = seedRelease(db, acc, 'Detail Song', 'title:detail song');
  seedPoint(db, canon, '2026-06-18', 50);
  const husk = seedRelease(db, acc, 'Detail Song', 'pandora-track:TR:D');
  seedPoint(db, husk, '2026-06-18', 9);

  // Sibling + husk both carry a detail row with the SAME unique tuple → a collision
  // that Steps 2-4 leave on the husk and Step 5 would CASCADE-delete. Step 4a must
  // fold the husk's additive columns onto the sibling first.
  // release_sources: unique (account, release, platform, captured_at, period, kind, ref)
  seedSource(db, acc, canon, '2026-06-18', 'lifetime', 'category', 'cat:ORGANIC', { streams: 100, thumbs: 4, listeners: 20, pct: 0.6 });
  seedSource(db, acc, husk,  '2026-06-18', 'lifetime', 'category', 'cat:ORGANIC', { streams: 30,  thumbs: 1, listeners: 5,  pct: 0.9 });
  // release_insights: unique (account, release, platform, captured_at, period, kind, label)
  seedInsight(db, acc, canon, '2026-06-18', 'last_7_days', 'playlist', 'Top Hits', { valueNum: 200, valuePct: null, rank: 1 });
  seedInsight(db, acc, husk,  '2026-06-18', 'last_7_days', 'playlist', 'Top Hits', { valueNum: 40,  valuePct: null, rank: 5 });
  // release_geo: unique (account, release, platform, captured_at, period, scope, code, name)
  seedGeo(db, acc, canon, '2026-06-18', 'ltd', 'country', 'US', 'United States', { listeners: 300, activeListeners: 30, activePct: 0.5 });
  seedGeo(db, acc, husk,  '2026-06-18', 'ltd', 'country', 'US', 'United States', { listeners: 70,  activeListeners: 9,  activePct: 0.8 });

  db.exec(MIGRATION_SQL);

  // Husk gone, one release left.
  assert.equal(db.prepare("SELECT COUNT(*) n FROM releases WHERE account_id=? AND canonical_key LIKE 'pandora-track:%'").get(acc).n, 0, 'husk deleted');

  // release_sources: ONE row on the canonical; streams/thumbs/listeners SUMMED; pct kept the sibling's.
  const src = db.prepare("SELECT pct, streams, thumbs, listeners FROM release_sources WHERE release_id=? AND ref='cat:ORGANIC'").all(canon);
  assert.equal(src.length, 1, 'single merged release_sources row');
  assert.equal(Number(src[0].streams), 130, 'streams 100+30 summed');
  assert.equal(Number(src[0].thumbs), 5, 'thumbs 4+1 summed');
  assert.equal(Number(src[0].listeners), 25, 'listeners 20+5 summed');
  assert.equal(Number(src[0].pct), 0.6, 'pct kept the sibling value (NOT added)');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM release_sources WHERE release_id=?').get(husk).n, 0, 'no source rows orphaned/left on husk');

  // release_insights: value_num SUMMED; value_pct/rank kept the sibling's.
  const ins = db.prepare("SELECT value_num, rank FROM release_insights WHERE release_id=? AND label='Top Hits'").all(canon);
  assert.equal(ins.length, 1, 'single merged release_insights row');
  assert.equal(Number(ins[0].value_num), 240, 'value_num 200+40 summed');
  assert.equal(Number(ins[0].rank), 1, 'rank kept the sibling value (NOT added)');

  // release_geo: listeners SUMMED; active_listeners/active_pct kept the sibling's.
  const geo = db.prepare("SELECT listeners, active_listeners, active_pct FROM release_geo WHERE release_id=? AND code='US'").all(canon);
  assert.equal(geo.length, 1, 'single merged release_geo row');
  assert.equal(Number(geo[0].listeners), 370, 'listeners 300+70 summed');
  assert.equal(Number(geo[0].active_listeners), 30, 'active_listeners kept the sibling value (NOT added)');

  // No detail row orphaned to a now-deleted release.
  for (const t of ['release_sources', 'release_insights', 'release_geo']) {
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE release_id NOT IN (SELECT id FROM releases)`).get().n, 0, `${t}: no orphan rows`);
  }
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

  // Idempotent: re-running does not double the summed values.
  db.exec(MIGRATION_SQL);
  assert.equal(Number(db.prepare("SELECT streams FROM release_sources WHERE release_id=? AND ref='cat:ORGANIC'").get(canon).streams), 130, 're-run keeps sources sum');
  assert.equal(Number(db.prepare("SELECT value_num FROM release_insights WHERE release_id=? AND label='Top Hits'").get(canon).value_num), 240, 're-run keeps insights sum');
  assert.equal(Number(db.prepare("SELECT listeners FROM release_geo WHERE release_id=? AND code='US'").get(canon).listeners), 370, 're-run keeps geo sum');
});
