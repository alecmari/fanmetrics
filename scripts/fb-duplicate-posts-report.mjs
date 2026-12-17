#!/usr/bin/env node
// U9 (numbers-17, 2026-10-12) — Facebook duplicate-post report + owner-gated repair.
//
// DEFAULT IS A READ-ONLY DRY RUN. It finds stored Facebook posts that are the
// same post stored twice (the fallback id used to change every sweep — see
// fb-post-dedup.stableFbFallbackId) and prints the repair it WOULD make.
// Nothing here runs automatically; the owner decides.
//
//   dry run:  node scripts/fb-duplicate-posts-report.mjs --db=<db> [--account=<id>] [--window-days=3] [--json]
//   repair:   node scripts/fb-duplicate-posts-report.mjs --db=<db> --apply --backup=<backup copy of that db>
//                 [--include-review] [--account=<id>]
//
// Duplicate rule (fb-post-dedup.groupFbDuplicateRows): same account, same base
// platform, same caption core (first 80 normalized chars, "see more" dropped,
// at least 12 letters/digits), published within 3 days, at least one id
// synthetic (fb_/wb-). Two real pfbids are never treated as one post.
//
// Repair (--apply), per group, inside ONE transaction, every change recorded in
// data_change_log under change = 'u9_fb_duplicate_posts':
//   1. Survivor = the row with a real id if any; else the row with the most
//      metric points; ties → lowest posts.id (the oldest row).
//   2. post_metric_points: move each loser point to the survivor unless the
//      survivor already has a point at that captured_at (UNIQUE(post_id,
//      captured_at)) — those colliding points are the double-counted ones and
//      stay on the soft-deleted loser (never deleted, never read again).
//   3. comments, post_visual_assets, post_release_links, creative_post_analyses,
//      creative_analysis_jobs, post_group_overrides, journal_notes(scope 'post'):
//      re-pointed to the survivor where no unique key collides; colliding child
//      rows stay on the loser.
//   4. Loser posts: soft-deleted (deleted_at); external_post_id and
//      canonical_key kept. The loser ids are added to the survivor's
//      payload_json.aliasIds. upsertPost keeps aliasIds across re-scrapes and
//      routes a later sweep that arrives with a loser id to the survivor, so a
//      soft-deleted loser never collects new points.
//   5. Idempotent: a second run finds no groups (losers have deleted_at set).
//   Guards: refuses without --backup pointing at an existing SQLite copy whose
//   posts table matches the target's (same row count and max id); refuses a
//   live profile database while the app runs (safe-db-open); 'review' groups
//   (short caption cores) are skipped unless --include-review.

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openSafeDatabase, assertSafeDatabasePath } from './lib/safe-db-open.mjs';

const require = createRequire(import.meta.url);
const {
  groupFbDuplicateRows, isRealFbId, captionCore, DUP_WINDOW_DAYS, STRONG_CORE_LEN,
} = require('../electron/v2/db/helpers/fb-post-dedup.js');

const CHILD_TABLES = [
  'comments', 'post_visual_assets', 'post_release_links',
  'creative_post_analyses', 'creative_analysis_jobs', 'post_group_overrides',
];

function _tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name);
}

function _count(db, sql, ...args) {
  const r = db.prepare(sql).get(...args);
  return r ? Number(r.n) : 0;
}

/**
 * Build the report + dry-run plan from an open (read-only) database handle.
 * Pure read: never writes.
 */
export function buildFbDuplicateReport(db, { accountId = null, windowDays = DUP_WINDOW_DAYS } = {}) {
  const rows = db.prepare(`
    SELECT id, account_id, platform_key, base_platform, external_post_id, caption,
           published_at, indexed_at, deleted_at
      FROM posts
     WHERE base_platform = 'facebook' AND deleted_at IS NULL
       ${accountId ? 'AND account_id = ?' : ''}
  `).all(...(accountId ? [accountId] : []));

  const groups = groupFbDuplicateRows(rows, { windowDays });
  const children = CHILD_TABLES.filter((t) => _tableExists(db, t));
  const hasJournal = _tableExists(db, 'journal_notes');

  let excessRows = 0;
  let doubleCountedPoints = 0;
  let movablePoints = 0;

  const plan = groups.map((g) => {
    const withPoints = g.rows.map((r) => ({
      ...r,
      real: isRealFbId(r.external_post_id),
      points: _count(db, 'SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id = ?', r.id),
    }));
    const survivor = [...withPoints].sort((a, b) =>
      (Number(b.real) - Number(a.real)) || (b.points - a.points) || (Number(a.id) - Number(b.id)))[0];
    const losers = withPoints.filter((r) => r.id !== survivor.id);
    excessRows += losers.length;

    const loserPlans = losers.map((l) => {
      const colliding = _count(db, `
        SELECT COUNT(*) AS n FROM post_metric_points a
         WHERE a.post_id = ? AND EXISTS (
           SELECT 1 FROM post_metric_points b WHERE b.post_id = ? AND b.captured_at = a.captured_at)`,
      l.id, survivor.id);
      doubleCountedPoints += colliding;
      movablePoints += l.points - colliding;
      const childCounts = {};
      for (const t of children) {
        const n = _count(db, `SELECT COUNT(*) AS n FROM ${t} WHERE post_id = ?`, l.id);
        if (n) childCounts[t] = n;
      }
      if (hasJournal) {
        const n = _count(db, "SELECT COUNT(*) AS n FROM journal_notes WHERE scope_type = 'post' AND scope_ref = ?", String(l.id));
        if (n) childCounts.journal_notes = n;
      }
      return {
        postId: l.id,
        externalPostId: l.external_post_id,
        publishedAt: l.published_at,
        points: l.points,
        pointsToMove: l.points - colliding,
        pointsCollidingWithSurvivor: colliding,
        children: childCounts,
        action: 'soft-delete; keep external_post_id; add to survivor aliasIds',
      };
    });

    const core = captionCore(survivor.caption);
    return {
      accountId: survivor.account_id,
      captionCore: core,
      // A short caption core (a name, a date line) is weak identity: list it,
      // but the owner should eyeball it before any repair runs.
      confidence: core.replace(/\s+/g, '').length >= STRONG_CORE_LEN ? 'high' : 'review',
      survivor: {
        postId: survivor.id,
        externalPostId: survivor.external_post_id,
        publishedAt: survivor.published_at,
        points: survivor.points,
        real: survivor.real,
      },
      losers: loserPlans,
      spanDays: Math.round(((Date.parse(g.rows[g.rows.length - 1].published_at) - Date.parse(g.rows[0].published_at)) / 86_400_000) * 10) / 10,
    };
  });

  return {
    dryRun: true,
    windowDays,
    scannedRows: rows.length,
    groups: plan.length,
    reviewGroups: plan.filter((g) => g.confidence === 'review').length,
    excessRows,
    pointsToMove: movablePoints,
    doubleCountedPoints,
    plan,
  };
}

const CHANGE = 'u9_fb_duplicate_posts';

/**
 * Apply the repair for the given report plan. Runs in ONE transaction on a
 * WRITABLE handle; any throw rolls the whole repair back. Returns counts.
 * Idempotent: a re-run's report has no groups, so nothing is touched.
 */
export function applyFbDuplicateRepair(db, report, { includeReview = false, now = new Date().toISOString() } = {}) {
  if (!_tableExists(db, 'data_change_log')) throw new Error('data_change_log table missing — refusing to repair without an audit trail');
  const log = db.prepare(`
    INSERT INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(change, table_name, row_id, column_name) DO UPDATE SET
      old_value = excluded.old_value, new_value = excluded.new_value, changed_at = excluded.changed_at
  `);
  const L = (table, rowId, column, oldV, newV) => log.run(CHANGE, table, String(rowId), column,
    oldV == null ? null : String(oldV), newV == null ? null : String(newV), now);
  const has = (t) => _tableExists(db, t);
  const out = { groupsApplied: 0, groupsSkipped: 0, postsSoftDeleted: 0, pointsMoved: 0, pointsLeftOnLoser: 0, childRowsMoved: 0 };

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const g of report.plan) {
      if (g.confidence !== 'high' && !includeReview) { out.groupsSkipped++; continue; }
      const sId = g.survivor.postId;
      const surv = db.prepare('SELECT id, deleted_at, payload_json FROM posts WHERE id = ?').get(sId);
      if (!surv || surv.deleted_at) { out.groupsSkipped++; continue; }
      const aliases = [];
      for (const l of g.losers) {
        const lid = l.postId;
        const row = db.prepare('SELECT id, deleted_at, external_post_id FROM posts WHERE id = ?').get(lid);
        if (!row || row.deleted_at) continue;
        // 2. metric points
        const pts = db.prepare(`SELECT a.id, a.captured_at FROM post_metric_points a
          WHERE a.post_id = ? AND NOT EXISTS (
            SELECT 1 FROM post_metric_points b WHERE b.post_id = ? AND b.captured_at = a.captured_at)`).all(lid, sId);
        const mv = db.prepare('UPDATE post_metric_points SET post_id = ? WHERE id = ?');
        for (const pt of pts) { mv.run(sId, pt.id); L('post_metric_points', pt.id, 'post_id', lid, sId); out.pointsMoved++; }
        out.pointsLeftOnLoser += _count(db, 'SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id = ?', lid);
        // 3. children
        if (has('comments')) {
          for (const c of db.prepare('SELECT id FROM comments WHERE post_id = ?').all(lid)) {
            db.prepare('UPDATE comments SET post_id = ? WHERE id = ?').run(sId, c.id); L('comments', c.id, 'post_id', lid, sId); out.childRowsMoved++;
          }
        }
        if (has('post_visual_assets')) {
          for (const c of db.prepare(`SELECT asset_type FROM post_visual_assets a WHERE post_id = ?
              AND NOT EXISTS (SELECT 1 FROM post_visual_assets b WHERE b.post_id = ? AND b.asset_type = a.asset_type)`).all(lid, sId)) {
            db.prepare('UPDATE post_visual_assets SET post_id = ? WHERE post_id = ? AND asset_type = ?').run(sId, lid, c.asset_type);
            L('post_visual_assets', `${lid}:${c.asset_type}`, 'post_id', lid, sId); out.childRowsMoved++;
          }
        }
        if (has('post_release_links')) {
          for (const c of db.prepare(`SELECT id FROM post_release_links a WHERE post_id = ?
              AND NOT EXISTS (SELECT 1 FROM post_release_links b WHERE b.post_id = ? AND b.release_id IS a.release_id)`).all(lid, sId)) {
            db.prepare('UPDATE post_release_links SET post_id = ? WHERE id = ?').run(sId, c.id); L('post_release_links', c.id, 'post_id', lid, sId); out.childRowsMoved++;
          }
        }
        for (const t of ['creative_post_analyses', 'post_group_overrides']) {
          if (!has(t)) continue;
          if (db.prepare(`SELECT 1 FROM ${t} WHERE post_id = ?`).get(sId)) continue; // UNIQUE(post_id)
          for (const c of db.prepare(`SELECT id FROM ${t} WHERE post_id = ?`).all(lid)) {
            db.prepare(`UPDATE ${t} SET post_id = ? WHERE id = ?`).run(sId, c.id); L(t, c.id, 'post_id', lid, sId); out.childRowsMoved++;
          }
        }
        if (has('creative_analysis_jobs')) {
          for (const c of db.prepare('SELECT id FROM creative_analysis_jobs WHERE post_id = ?').all(lid)) {
            db.prepare('UPDATE creative_analysis_jobs SET post_id = ? WHERE id = ?').run(sId, c.id); L('creative_analysis_jobs', c.id, 'post_id', lid, sId); out.childRowsMoved++;
          }
        }
        if (has('journal_notes')) {
          for (const c of db.prepare("SELECT id FROM journal_notes WHERE scope_type = 'post' AND scope_ref = ?").all(String(lid))) {
            db.prepare('UPDATE journal_notes SET scope_ref = ? WHERE id = ?').run(String(sId), c.id); L('journal_notes', c.id, 'scope_ref', lid, sId); out.childRowsMoved++;
          }
        }
        // 4. soft-delete the loser
        db.prepare('UPDATE posts SET deleted_at = ? WHERE id = ?').run(now, lid);
        L('posts', lid, 'deleted_at', null, now);
        out.postsSoftDeleted++;
        aliases.push(row.external_post_id);
      }
      if (aliases.length) {
        let payload = {};
        try { payload = JSON.parse(surv.payload_json || '{}') || {}; } catch (_) { payload = {}; }
        const before = Array.isArray(payload.aliasIds) ? payload.aliasIds.map(String) : [];
        const merged = [...before];
        for (const a of aliases) if (!merged.includes(String(a))) merged.push(String(a));
        payload.aliasIds = merged;
        db.prepare('UPDATE posts SET payload_json = ? WHERE id = ?').run(JSON.stringify(payload), sId);
        L('posts', sId, 'payload_json.aliasIds', JSON.stringify(before), JSON.stringify(merged));
      }
      out.groupsApplied++;
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
    throw err;
  }
  return out;
}

// Every table the repair reads or writes. The backup must match the target on
// all of them, so a copy taken before a sweep that only APPENDED metric points
// or comments (posts unchanged) is refused — it would lack the very rows the
// repair moves.
const BACKUP_FINGERPRINT_TABLES = [
  'posts', 'post_metric_points', 'comments', 'post_visual_assets', 'post_release_links',
  'creative_post_analyses', 'post_group_overrides', 'creative_analysis_jobs', 'journal_notes',
];

export function backupFingerprint(db) {
  const fp = {};
  for (const t of BACKUP_FINGERPRINT_TABLES) {
    if (!_tableExists(db, t)) { fp[t] = null; continue; }
    let r;
    try {
      r = db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(rowid), 0) AS m FROM ${t}`).get();
    } catch (_) {
      r = { n: db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, m: null }; // WITHOUT ROWID
    }
    fp[t] = `${Number(r.n)}/${r.m == null ? '-' : Number(r.m)}`;
  }
  // posts also changes in place (soft-deletes, payload rewrites on re-sweep).
  const p = db.prepare(`SELECT SUM(deleted_at IS NOT NULL) AS d, TOTAL(LENGTH(payload_json)) AS l,
    COALESCE(MAX(published_at), '') AS pa FROM posts`).get();
  fp.posts_state = `${Number(p.d || 0)}/${Number(p.l || 0)}/${p.pa}`;
  return fp;
}

/**
 * The backup must be an existing SQLite file that matches the target right
 * now on every table the repair touches (row count + max rowid, plus the posts
 * table's soft-delete count and payload size) — proof it was taken just
 * before this repair, not some older copy.
 */
export function assertBackupMatches(db, backupPath) {
  const { existsSync, statSync, realpathSync } = require('node:fs');
  if (!backupPath || !existsSync(backupPath) || statSync(backupPath).size === 0) {
    throw new Error(`--backup=${backupPath || ''} does not exist — copy the database first (e.g. VACUUM INTO) and pass the copy`);
  }
  const bdb = new DatabaseSync(`${pathToFileURL(realpathSync(backupPath)).href}?mode=ro`);
  try {
    const a = backupFingerprint(db);
    const b = backupFingerprint(bdb);
    const diff = Object.keys(a).filter((k) => a[k] !== b[k]);
    if (diff.length) {
      throw new Error(`backup does not match the database (${diff.map((k) => `${k} ${b[k]} vs ${a[k]}`).join('; ')}) — take a fresh backup`);
    }
  } finally {
    bdb.close();
  }
}

function _openWritable(dbPath) {
  const resolved = assertSafeDatabasePath(dbPath);
  return new DatabaseSync(resolved);
}

function _open(dbPath) {
  try {
    return openSafeDatabase(dbPath);
  } catch (err) {
    // A read-only fixture file (chmod 444, no -wal/-shm) cannot be opened
    // even read-only by SQLite's locking; immutable=1 is the read-only fence.
    if (/Database not found|live/i.test(String(err && err.message))) throw err;
    const resolved = assertSafeDatabasePath(dbPath);
    return new DatabaseSync(`${pathToFileURL(resolved).href}?immutable=1`);
  }
}

function _main(argv) {
  const flag = (name) => {
    const a = argv.find((x) => x.startsWith(`--${name}=`));
    return a ? a.slice(name.length + 3) : null;
  };
  const dbPath = flag('db');
  if (!dbPath) {
    console.error('usage: node scripts/fb-duplicate-posts-report.mjs --db=<db> [--account=<id>] [--window-days=3] [--json] [--apply --backup=<copy> [--include-review]]');
    process.exit(2);
  }
  const windowDays = Number(flag('window-days')) || DUP_WINDOW_DAYS;
  if (argv.includes('--apply')) {
    const db = _openWritable(dbPath);
    try {
      assertBackupMatches(db, flag('backup'));
      const report = buildFbDuplicateReport(db, { accountId: flag('account'), windowDays });
      const res = applyFbDuplicateRepair(db, report, { includeReview: argv.includes('--include-review') });
      console.log(JSON.stringify({ applied: true, change: CHANGE, ...res }, null, 2));
    } finally {
      db.close();
    }
    return;
  }
  const db = _open(dbPath);
  try {
    const report = buildFbDuplicateReport(db, { accountId: flag('account'), windowDays });
    if (argv.includes('--json')) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(`Facebook duplicate posts — DRY RUN (nothing written), window ${report.windowDays} days`);
    const auto = report.groups - report.reviewGroups;
    console.log(`${auto} of ${report.groups} duplicate groups can merge automatically${report.reviewGroups ? ` (${report.reviewGroups} short-caption groups need review by hand)` : ''}`);
    console.log(`${report.excessRows} extra rows; ${report.pointsToMove} metric points would move, ${report.doubleCountedPoints} are double-counted (same capture on both rows)`);
    for (const g of report.plan) {
      console.log(`\n• "${g.captionCore.slice(0, 60)}" — account ${g.accountId}, span ${g.spanDays} days${g.confidence === 'review' ? ' (short caption: review by hand)' : ''}`);
      console.log(`  keep  #${g.survivor.postId} ${g.survivor.externalPostId} (${g.survivor.publishedAt}, ${g.survivor.points} points)`);
      for (const l of g.losers) {
        const kids = Object.entries(l.children).map(([k, v]) => `${k} ${v}`).join(', ');
        console.log(`  merge #${l.postId} ${l.externalPostId} (${l.publishedAt}): ${l.pointsToMove} points move, ${l.pointsCollidingWithSurvivor} collide${kids ? `; ${kids}` : ''}`);
      }
    }
  } finally {
    db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  _main(process.argv.slice(2));
}
