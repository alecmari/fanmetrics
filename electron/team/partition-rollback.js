'use strict';

// PLAN-TEAM-SYNC review F1: a leased write of a SERVICE partition that the
// team server never received must not stay on this computer. Left there, the
// next catch-up force-applies the server head and deletes those rows (or
// brings deleted history back). So, inside the lease and before the write,
// runUnderServiceLease / capture-host take a snapshot of every row the write
// can touch; when the publish finally fails the snapshot is put back exactly
// (same rowids, same values) and the user is told nothing was saved.
//
// A snapshot is a list of scopes { table, where, params, mode }:
//   - the partition's service tables (the same svcSql rule the edition builder
//     and applier use), mode 'exact';
//   - deleted_releases of the artist (tombstones a delete writes), 'exact';
//   - releases of the artist, mode 'keep': a release the write created and no
//     row points at any more is removed, one it deleted comes back, but a
//     release that still exists keeps its current values (the write only ever
//     merges aliases into it, and a concurrent grouping edit must survive);
//   - optional caller scopes (delete-platform's non-partition tables), 'exact'.
// restore() diffs by rowid inside one SAVEPOINT with foreign keys deferred:
// rows added since the snapshot go (children first), rows removed come back
// and rows changed get their old values (parents first).
//
// Pure: takes a node:sqlite DatabaseSync handle.

const reg = require('../v2/sync/edition-tables');
const { qualifyRule, tableExists } = require('../v2/sync/edition-build')._internal;

function quoteIdent(name) { return `"${String(name).replace(/"/g, '""')}"`; }

function columnsOf(db, table) {
  return db.prepare(`PRAGMA main.table_info(${quoteIdent(table)})`).all();
}

// True when the table's rowid is an alias of an INTEGER PRIMARY KEY column.
function rowidAlias(cols) {
  const pk = cols.filter((c) => Number(c.pk) > 0);
  return pk.length === 1 && String(pk[0].type || '').toUpperCase() === 'INTEGER' ? pk[0].name : null;
}

function allRows(stmt, params) {
  if (typeof stmt.setReadBigInts === 'function') stmt.setReadBigInts(true);
  return stmt.all(...params);
}

function same(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    try { return BigInt(a) === BigInt(b) && typeof a === typeof b; } catch (_) { return false; }
  }
  if (a instanceof Uint8Array && b instanceof Uint8Array) return Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
  return false;
}

/** The scopes of one service partition (artist account x service). */
function servicePartitionScopes(db, accountId, service) {
  const scopes = [];
  if (tableExists(db, 'main', 'releases')) scopes.push({ table: 'releases', where: 'WHERE account_id = ?', params: [accountId], mode: 'keep' });
  if (tableExists(db, 'main', 'deleted_releases')) scopes.push({ table: 'deleted_releases', where: 'WHERE account_id = ?', params: [accountId], mode: 'exact' });
  for (const t of reg.serviceTablesFor(service)) {
    if (!tableExists(db, 'main', t)) continue;
    const where = `WHERE rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(t).svcSql, 'main')}) WHERE account_id = ? AND svc = ?)`;
    scopes.push({ table: t, where, params: [accountId, service], mode: 'exact' });
  }
  return scopes;
}

/**
 * Snapshot the rows a write of `service` for `accountId` can touch, plus any
 * `extraScopes` ({ table, where, params }) the caller names. Missing tables
 * are skipped. -> { accountId, service, scopes: [{ table, where, params, mode, cols, alias, rows: Map }] }
 */
function snapshotServicePartition(db, { accountId, service, extraScopes = [] } = {}) {
  if (!db || typeof db.prepare !== 'function') throw Object.assign(new Error('no database to snapshot'), { code: 'E_SERVICE_SNAPSHOT' });
  const scopes = servicePartitionScopes(db, accountId, service);
  for (const s of extraScopes || []) {
    if (!s || !s.table || !tableExists(db, 'main', s.table)) continue;
    // A caller scope over a table already covered stays exact on its own rows.
    scopes.push({ table: s.table, where: s.where || '', params: s.params || [], mode: 'exact' });
  }
  const out = [];
  for (const s of scopes) {
    const cols = columnsOf(db, s.table);
    const rows = new Map();
    for (const r of allRows(db.prepare(`SELECT rowid AS __sa_rowid, * FROM main.${quoteIdent(s.table)} ${s.where}`), s.params)) {
      const rid = r.__sa_rowid;
      delete r.__sa_rowid;
      rows.set(String(rid), { rowid: rid, row: r });
    }
    out.push({ ...s, cols: cols.map((c) => c.name), alias: rowidAlias(cols), rows });
  }
  // r12: whether the artist was on this Mac when the write began, and its name,
  // so a restore after the artist LEFT (the server stopped showing it mid-write)
  // never writes its rows back.
  let account = null;
  if (tableExists(db, 'main', 'accounts')) {
    try { account = db.prepare('SELECT name FROM main.accounts WHERE id = ?').get(accountId) || null; } catch (_) { account = null; }
  }
  return { accountId, service, scopes: out, accountPresent: !!account, artistName: account && typeof account.name === 'string' && account.name.trim() ? account.name.trim() : null };
}

/**
 * r12: true when the snapshot's artist was on this Mac at the snapshot and is
 * gone now (its rows were removed while the write was in flight: the server
 * stopped showing it to this user).
 */
function artistLeft(db, snap) {
  if (!snap || !snap.accountPresent || !db || !tableExists(db, 'main', 'accounts')) return false;
  try { return !db.prepare('SELECT 1 FROM main.accounts WHERE id = ?').get(snap.accountId); } catch (_) { return false; }
}

function referencedRelease(db, releaseId, refTables) {
  for (const t of refTables) {
    if (db.prepare(`SELECT 1 FROM main.${quoteIdent(t)} WHERE release_id = ? LIMIT 1`).get(releaseId)) return true;
  }
  return false;
}

function releaseRefTables(db) {
  const names = db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  return names.filter((n) => n !== 'releases' && columnsOf(db, n).some((c) => c.name === 'release_id'));
}

/**
 * Put the snapshot back. -> { removed, restored, updated } row counts. Throws
 * (after rolling its own savepoint back) when the restore cannot be completed.
 */
function restoreServicePartition(db, snap) {
  const counts = { removed: 0, restored: 0, updated: 0 };
  if (!snap || !Array.isArray(snap.scopes)) return counts;
  // r12: the artist left this Mac while the write was in flight. Its rows are
  // gone on purpose; only what the write added goes, nothing comes back.
  const left = artistLeft(db, snap);
  if (left) counts.artistLeft = true;
  const sp = `sa_f1_rollback_${Date.now()}`;
  db.exec(`SAVEPOINT ${sp}`);
  try {
    db.exec('PRAGMA defer_foreign_keys = ON');
    let refTables = null;
    // A row the snapshot holds under ANY scope of its table was not added: it
    // only moved between scopes (review F4: a merge moves rows from one
    // artist's partition to another's) and phase 2 puts its values back. Never
    // deleted and re-inserted, which would fire ON DELETE CASCADE on children.
    const known = new Map();
    for (const s of snap.scopes) {
      if (!known.has(s.table)) known.set(s.table, new Set());
      for (const k of s.rows.keys()) known.get(s.table).add(k);
    }
    // Phase 1, children first: rows the write added.
    for (const s of snap.scopes.slice().reverse()) {
      const now = allRows(db.prepare(`SELECT rowid AS __sa_rowid${s.mode === 'keep' ? ', id' : ''} FROM main.${quoteIdent(s.table)} ${s.where}`), s.params);
      const del = db.prepare(`DELETE FROM main.${quoteIdent(s.table)} WHERE rowid = ?`);
      const held = known.get(s.table);
      for (const r of now) {
        // Held rows existed before the write. When the artist left, the hide
        // already removed what it meant to; a held row still here was kept on
        // purpose (r13: LOCAL_ONLY rows), so it stays either way.
        if (held && held.has(String(r.__sa_rowid))) continue;
        if (s.mode === 'keep') {
          if (!refTables) refTables = releaseRefTables(db);
          if (r.id != null && referencedRelease(db, r.id, refTables)) continue;
        }
        counts.removed += Number(del.run(r.__sa_rowid).changes);
      }
    }
    // Phase 2, parents first: rows the write removed or changed.
    for (const s of left ? [] : snap.scopes) {
      const cols = s.cols;
      const get = db.prepare(`SELECT ${cols.map(quoteIdent).join(', ')} FROM main.${quoteIdent(s.table)} WHERE rowid = ?`);
      if (typeof get.setReadBigInts === 'function') get.setReadBigInts(true);
      const insCols = s.alias ? cols : ['rowid', ...cols];
      const ins = db.prepare(`INSERT INTO main.${quoteIdent(s.table)} (${insCols.map((c) => (c === 'rowid' ? 'rowid' : quoteIdent(c))).join(', ')}) VALUES (${insCols.map(() => '?').join(', ')})`);
      const upd = db.prepare(`UPDATE main.${quoteIdent(s.table)} SET ${cols.map((c) => `${quoteIdent(c)} = ?`).join(', ')} WHERE rowid = ?`);
      for (const { rowid, row } of s.rows.values()) {
        const cur = get.get(rowid);
        const vals = cols.map((c) => (row[c] === undefined ? null : row[c]));
        if (!cur) {
          ins.run(...(s.alias ? vals : [rowid, ...vals]));
          counts.restored += 1;
        } else if (s.mode === 'exact' && cols.some((c) => !same(cur[c], row[c]))) {
          upd.run(...vals, rowid);
          counts.updated += 1;
        }
      }
    }
    db.exec(`RELEASE ${sp}`);
  } catch (err) {
    try { db.exec(`ROLLBACK TO ${sp}`); db.exec(`RELEASE ${sp}`); } catch (_) { /* surfaced below */ }
    throw Object.assign(new Error(`could not undo the change on this computer: ${err && err.message}`), { code: 'E_SERVICE_ROLLBACK', cause: err });
  }
  return counts;
}

// PLAN-TEAM-SYNC §5.3b (server first, 2026-10-19): owner tools that change
// several partitions (merge, move, pitch move, their Undo) no longer touch the
// live database before the server accepted their bundle (team/bundle-run runs
// them on a private working copy), so they need no rollback here. What stays
// is the single-partition rollback above: runUnderServiceLease / capture-host
// hold that service's lease for the whole write -> publish -> restore, so no
// other write of that partition can land in between and a whole-partition
// restore never erases a later row.

module.exports = { snapshotServicePartition, restoreServicePartition, servicePartitionScopes, artistLeft };
