'use strict';

// PLAN-SYNC-1.7 U7: the reader applier (local only: no network, no IPC).
//
// applyEdition(db, filePath, opts) swaps one partition's rows into the reader's
// database in ONE transaction:
//   1. optional file sha256 check (the server head row's sha), gunzip to a temp
//      file, ATTACH it read-only, re-hash every table and compare with the
//      manifest (E_EDITION_HASH), refuse any table that is not a travelling table
//      of the partition's scope (E_EDITION_TABLES) and, for an artist partition,
//      any row the partition rule does not assign to that artist (E_EDITION_ROWS);
//   2. gapVerdict(readerHead, writer_head) (§11) -> E_EDITION_COMPAT with a typed
//      reason ('reader_behind_breaking' | 'writer_behind_breaking');
//   3. seq: equal seq + equal hash -> no-op; lower seq -> E_EDITION_STALE;
//   4. with PRAGMA foreign_keys = OFF (so no CASCADE can reach reader-local rows):
//      delete this partition's rows from every travelling table, insert the
//      edition rows by COLUMN INTERSECTION, run foreign_key_check on the
//      travelling tables (any violation -> rollback, E_EDITION_FK), record
//      edition_reader_state (064). An org edition that no longer lists an artist
//      partition deletes only that artist's rows (never accounts-store's purge);
//   5. after commit, org editions apply the roster sidecar through
//      accounts-store.applyReaderRoster (no purge, no tombstone, no mirror) and
//      the display settings subset through settings-store.savePartialSettings.
//
// Artist editions may also carry `_edition_collection` (the writer's projected
// collection facts, hash-checked against manifest.collection); it replaces this
// artist's row in edition_collection_facts (065) in the same transaction.
// Reader-local columns (edition-tables READER_LOCAL_COLUMNS, e.g.
// pitch_status_events.acknowledged_at) keep the reader's existing values.
//
// LOCAL_ONLY tables (journal_notes, saved_investigations, finding_notifications,
// goals, ...) are never named by any statement here.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const reg = require('./edition-tables');
const { gapVerdict } = require('./migration-compat');
const build = require('./edition-build');
const sfh = require('./service-hash');
const { MAX_ORG_NAME } = require('../../shared/validate');

const {
  editionError, readOnlyUri, sqlString, qualifyRule, tableExists, schemaHead, tablesFor, hashTable, contentHash, artistExtras,
} = build._internal;

function validCoverMap(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  return Object.entries(m).every(([k, v]) => /^[0-9a-f]{40}$/.test(k) && v && /^[0-9a-f]{64}$/.test(String(v.sha256)) && (v.ext === 'jpg' || v.ext === 'png'));
}
const { EDITION_FORMAT, EDITION_FORMAT_SERVICE, MANIFEST_TABLE, COLLECTION_TABLE, ORG_PARTITION, EDITION_SETTINGS_KEYS, partitionAccountId } = build;
const FACTS_TABLE = 'edition_collection_facts'; // 065, LOCAL_ONLY, written only here

function refusal(code, message, extra) {
  return { ok: false, code, message, ...(extra || {}) };
}

// PLAN-TEAM-SYNC U4: format-1 and format-2 org/base editions are both read
// (release 18 fix round 3: receiving no longer depends on the per-Mac capture
// switch; build.serviceEditionsEnabled is on for every install unless the
// environment pair turns it off). opts.acceptFormat2 overrides; with it false
// this applier is a format-1 reader and refuses format 2, keeping its data. A service edition
// ('artist:<id>:<service>') never applies here (service-edition-apply).
function readManifest(db, opts = {}) {
  if (!tableExists(db, 'ed', MANIFEST_TABLE)) throw editionError('E_EDITION_FORMAT', 'edition has no manifest');
  const row = db.prepare(`SELECT json FROM ed.${MANIFEST_TABLE}`).get();
  let manifest;
  try { manifest = JSON.parse(row && row.json); } catch (_) { throw editionError('E_EDITION_FORMAT', 'manifest is not JSON'); }
  const v2 = opts.acceptFormat2 === undefined ? build.serviceEditionsEnabled() : !!opts.acceptFormat2;
  const formats = v2 ? [EDITION_FORMAT, EDITION_FORMAT_SERVICE] : [EDITION_FORMAT];
  if (!manifest || !formats.includes(manifest.format)) throw editionError('E_EDITION_FORMAT', `unsupported edition format ${manifest && manifest.format}`);
  if (typeof manifest.partition !== 'string' || !Number.isInteger(manifest.seq) || manifest.seq < 1) {
    throw editionError('E_EDITION_FORMAT', 'manifest is missing partition or seq');
  }
  if (manifest.partition !== ORG_PARTITION && !build.isBasePartition(manifest.partition)) {
    throw editionError('E_EDITION_FORMAT', `${manifest.partition} is not an org or base artist partition`);
  }
  if (manifest.format === EDITION_FORMAT_SERVICE && manifest.kind !== (manifest.partition === ORG_PARTITION ? 'org' : 'base')) {
    throw editionError('E_EDITION_FORMAT', `format-2 edition kind ${manifest.kind} does not match ${manifest.partition}`);
  }
  return manifest;
}

// Format 2: the service tables of a base edition travel without their surrogate.
// table -> surrogate column, for this apply.
function sfTables(db, manifest, present) {
  const out = new Map();
  if (manifest.format !== EDITION_FORMAT_SERVICE || manifest.partition === ORG_PARTITION) return out;
  for (const t of present) {
    const c = tableExists(db, 'main', t) ? sfh.sfColumn(db, 'main', t) : null;
    if (c) out.set(t, c);
  }
  return out;
}

// Integrity: every table re-hashes to the manifest, and the content hash matches.
function verifyEdition(db, manifest) {
  const isOrg = manifest.partition === ORG_PARTITION;
  const allowed = new Set(tablesFor(manifest.partition));
  const present = db.prepare("SELECT name FROM ed.sqlite_master WHERE type = 'table'").all()
    .map((r) => r.name).filter((n) => n !== MANIFEST_TABLE && n !== COLLECTION_TABLE);
  for (const t of present) {
    if (!allowed.has(t)) throw editionError('E_EDITION_TABLES', `${t} may not arrive in a ${isOrg ? 'org' : 'artist'} edition`);
  }
  const listed = Object.keys(manifest.tables || {});
  if (listed.length !== present.length || listed.some((t) => !present.includes(t))) {
    throw editionError('E_EDITION_HASH', 'edition tables do not match the manifest');
  }
  const tables = {};
  const v2 = manifest.format === EDITION_FORMAT_SERVICE && !isOrg;
  for (const t of present) {
    tables[t] = v2 && reg.isServiceTable(t) ? sfh.hashServiceRows(db, 'ed', t) : hashTable(db, 'ed', t);
    const want = manifest.tables[t];
    if (!want || want.sha256_canonical !== tables[t].sha256_canonical || want.rows !== tables[t].rows) {
      throw editionError('E_EDITION_HASH', `table ${t} does not match its manifest hash`);
    }
  }
  const hasCollection = tableExists(db, 'ed', COLLECTION_TABLE);
  if (hasCollection && (isOrg || !manifest.collection)) throw editionError('E_EDITION_TABLES', `${COLLECTION_TABLE} is not listed by the manifest`);
  if (!hasCollection && manifest.collection) throw editionError('E_EDITION_HASH', 'edition collection status is missing');
  if (hasCollection) {
    const json = readCollectionJson(db);
    if (crypto.createHash('sha256').update(json).digest('hex') !== manifest.collection.sha256) {
      throw editionError('E_EDITION_HASH', 'edition collection status does not match its manifest hash');
    }
  }
  if (!isOrg && manifest.covers !== undefined && !validCoverMap(manifest.covers)) {
    throw editionError('E_EDITION_FORMAT', 'edition cover hashes are malformed');
  }
  const extra = isOrg
    ? { artists: manifest.artists, sidecars: manifest.sidecars }
    : artistExtras(manifest.collection && manifest.collection.sha256, manifest.covers || null);
  if (contentHash(manifest.partition, tables, extra, manifest.format) !== manifest.content_hash) {
    throw editionError('E_EDITION_HASH', 'edition content hash does not match');
  }
  if (!isOrg) {
    const accountId = partitionAccountId(manifest.partition);
    if (!accountId) throw editionError('E_EDITION_FORMAT', `bad partition ${manifest.partition}`);
    for (const t of present) {
      const rule = qualifyRule(reg.partitionRule(t).sql, 'ed');
      const stray = db.prepare(`SELECT COUNT(*) AS n FROM (${rule}) WHERE account_id IS NOT ?`).get(accountId).n;
      if (stray) throw editionError('E_EDITION_ROWS', `${t} carries ${stray} row(s) outside ${manifest.partition}`);
      // Format 2: a base edition never carries a service-owned row.
      if (v2 && reg.isServiceTable(t)) {
        const svcRows = db.prepare(`SELECT COUNT(*) AS n FROM (${qualifyRule(reg.partitionRule(t).svcSql, 'ed')}) WHERE svc IS NOT NULL`).get().n;
        if (svcRows) throw editionError('E_EDITION_ROWS', `${t} carries ${svcRows} service-owned row(s) in a base edition`);
      }
    }
  }
  return present;
}

function readCollectionJson(db) {
  const rows = db.prepare(`SELECT json FROM ed.${COLLECTION_TABLE}`).all();
  if (rows.length !== 1 || typeof rows[0].json !== 'string') throw editionError('E_EDITION_FORMAT', 'edition collection status is malformed');
  return rows[0].json;
}

// Reader-local columns (edition-tables READER_LOCAL_COLUMNS): remember the
// reader's own values for this artist's rows before the swap, keyed by the
// table's primary key, and put them back after it. Rows the reader did not have
// yet keep the value the writer sent (so a first join does not flood the reader
// with "new" items the owner already dealt with).
function saveReaderLocal(db, accountId) {
  const saved = [];
  for (const t of Object.keys(reg.READER_LOCAL_COLUMNS)) {
    if (!tableExists(db, 'main', t)) continue;
    const info = db.prepare(`PRAGMA main.table_info(${t})`).all();
    const have = new Set(info.map((c) => c.name));
    const cols = reg.readerLocalColumns(t).filter((c) => have.has(c));
    const pk = info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    if (!cols.length || !pk.length) continue;
    // FU-APPLY rev 3: the row's move identity too, so a value whose row leaves
    // this artist can be parked and follow it (parkReaderLocal).
    const nk = moveIdentityCols(db, t).nk.filter((c) => !cols.includes(c));
    const rule = qualifyRule(reg.partitionRule(t).sql, 'main');
    const rows = db.prepare(`SELECT ${[...pk, ...cols, ...nk].map((c) => `"${c}"`).join(', ')} FROM main.${t}
      WHERE rowid IN (SELECT row_id FROM (${rule}) WHERE account_id = ?)`).all(accountId);
    saved.push({ table: t, pk, cols, nk, rows });
  }
  return saved;
}

// Puts the saved values back. Returns the saved rows no row matched any more
// (the row left this artist: moved to another one, or the writer removed it),
// as [{ table, pk, cols, nk, row }].
function restoreReaderLocal(db, saved) {
  const unmatched = [];
  for (const { table, pk, cols, nk, rows } of saved) {
    const upd = db.prepare(`UPDATE main.${table} SET ${cols.map((c) => `"${c}" = ?`).join(', ')}
      WHERE ${pk.map((c) => `"${c}" = ?`).join(' AND ')}`);
    for (const r of rows) {
      if (!Number(upd.run(...cols.map((c) => r[c]), ...pk.map((c) => r[c])).changes)) unmatched.push({ table, pk, cols, nk: nk || [], row: r });
    }
  }
  return unmatched;
}

// Delete one artist's rows from every travelling artist table present in main.
// Row ids are collected for every table FIRST, so a child whose rule joins its
// parent is still found after the parent's rows are gone.
// PLAN-TEAM-SYNC U4: opts.baseOnly (a format-2 base apply) leaves every
// service-owned row in place; opts.service deletes only that service's rows
// (a service apply). Default: every row of the artist, as before.
function deleteArtistRows(db, accountId, opts = {}) {
  const plan = [];
  const service = opts.service || null;
  for (const t of reg.TRAVEL_ARTIST) {
    if (!tableExists(db, 'main', t)) continue;
    if (service && !reg.serviceTablesFor(service).includes(t)) continue;
    let ids;
    if (service || (opts.baseOnly && reg.isServiceTable(t))) {
      const rule = qualifyRule(reg.partitionRule(t).svcSql, 'main');
      ids = (service
        ? db.prepare(`SELECT row_id FROM (${rule}) WHERE account_id = ? AND svc = ?`).all(accountId, service)
        : db.prepare(`SELECT row_id FROM (${rule}) WHERE account_id = ? AND svc IS NULL`).all(accountId)).map((r) => r.row_id);
    } else {
      const rule = qualifyRule(reg.partitionRule(t).sql, 'main');
      ids = db.prepare(`SELECT row_id FROM (${rule}) WHERE account_id = ?`).all(accountId).map((r) => r.row_id);
    }
    plan.push([t, ids]);
  }
  let n = 0;
  for (const [t, ids] of plan) {
    const del = db.prepare(`DELETE FROM main.${t} WHERE rowid = ?`);
    for (const id of ids) n += Number(del.run(id).changes);
  }
  return n;
}

// edition-read-r1-3 reset: rows already in main whose primary key or a UNIQUE
// index (plain columns only) equals an incoming row's. This partition's own rows
// are gone by now, so every clash belongs to the reader (a former writer's or a
// solo Mac's rows). Each is removed together with whatever depends on it, so no
// local row is left pointing at the team's row that takes over its id:
//   travelling children (declared FK)          deleted, recursively
//   LOCAL_ONLY children (declared FK)          nullable -> NULL, NOT NULL -> deleted
//   journal notes naming a post/release by id  become artist-wide (never deleted)
// Returns { table: rows removed or detached }.
function uniqueColumnSets(db, table) {
  const sets = [];
  const pk = db.prepare(`PRAGMA main.table_info(${table})`).all().filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  if (pk.length) sets.push(pk);
  for (const ix of db.prepare(`PRAGMA main.index_list(${table})`).all()) {
    if (!ix.unique || ix.partial) continue;
    const cols = db.prepare(`PRAGMA main.index_info("${ix.name.replace(/"/g, '""')}")`).all();
    if (!cols.length || cols.some((c) => c.name == null)) continue; // expression index
    sets.push(cols.sort((a, b) => a.seqno - b.seqno).map((c) => c.name));
  }
  return sets;
}

function clearCollidingRows(db, tables, sf = null) {
  const out = {};
  const bump = (t, n) => { if (n) out[t] = (out[t] || 0) + n; };
  const allTables = db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const fksTo = (parent) => {
    const list = [];
    for (const c of allTables) {
      for (const fk of db.prepare(`PRAGMA main.foreign_key_list("${c}")`).all()) {
        if (fk.table === parent) list.push({ table: c, from: fk.from, to: fk.to || 'id' });
      }
    }
    return list;
  };
  const removeRows = (table, rowids, seen) => {
    if (!rowids.length) return;
    const children = fksTo(table);
    const textRefs = reg.LOCAL_CHILD_REFS.filter((r) => r.kind === 'text' && r.parent === table && tableExists(db, 'main', r.table));
    const wanted = new Set(children.map((c) => c.to));
    if (textRefs.length && db.prepare(`PRAGMA main.table_info(${table})`).all().some((c) => c.name === 'id')) wanted.add('id');
    const refVals = new Map([...wanted].map((col) => [col, []]));
    if (wanted.size) {
      const sel = db.prepare(`SELECT ${[...wanted].map((c) => `"${c}"`).join(', ')} FROM main.${table} WHERE rowid = ?`);
      for (const rid of rowids) { const r = sel.get(rid); if (r) for (const c of wanted) refVals.get(c).push(r[c]); }
    }
    const del = db.prepare(`DELETE FROM main.${table} WHERE rowid = ?`);
    for (const rid of rowids) bump(table, Number(del.run(rid).changes));
    for (const ch of children) {
      const vals = refVals.get(ch.to).filter((v) => v != null);
      if (!vals.length) continue;
      const chInfo = db.prepare(`PRAGMA main.table_info(${ch.table})`).all().find((c) => c.name === ch.from);
      const travelling = reg.classify(ch.table) === 'TRAVEL_ARTIST' || reg.classify(ch.table) === 'TRAVEL_ORG';
      for (const v of vals) {
        const ids = db.prepare(`SELECT rowid AS rid FROM main.${ch.table} WHERE "${ch.from}" = ?`).all(v).map((r) => r.rid);
        if (!ids.length) continue;
        if (!travelling && chInfo && !chInfo.notnull) {
          const n = Number(db.prepare(`UPDATE main.${ch.table} SET "${ch.from}" = NULL WHERE "${ch.from}" = ?`).run(v).changes);
          bump(ch.table, n);
        } else if (!seen.has(`${ch.table}.${ch.from}:${v}`)) {
          // critic C3: keyed by the child's column too, so two parents (or two FK
          // columns of one child) that share a value each cascade.
          seen.add(`${ch.table}.${ch.from}:${v}`);
          removeRows(ch.table, ids, seen);
        }
      }
    }
    for (const ref of textRefs) {
      const vals = refVals.get('id') || [];
      for (const v of vals) {
        bump(ref.table, Number(db.prepare(`UPDATE main.${ref.table} SET "${ref.when.column}" = 'artist', "${ref.column}" = NULL
          WHERE "${ref.when.column}" = ? AND "${ref.column}" = ?`).run(ref.when.value, String(v)).changes));
      }
    }
  };
  const seen = new Set();
  for (const t of tables) {
    const rids = collidingRowids(db, t, sf);
    if (rids.size) removeRows(t, [...rids], seen);
  }
  return out;
}

// The rowids of rows in main.<table> whose primary key or a plain UNIQUE key
// equals an incoming (ed) row's. Driven from the edition side, so main's own
// key indexes do the lookups and a clean apply costs one probe per incoming row.
// sf (format 2): table -> surrogate column the edition does not carry; that key
// is never compared (the edition's values are placeholders).
function collidingRowids(db, t, sf = null) {
  const rids = new Set();
  if (!tableExists(db, 'main', t) || !tableExists(db, 'ed', t)) return rids;
  const edCols = new Set(db.prepare(`PRAGMA ed.table_info(${t})`).all().map((c) => c.name));
  const skip = sf && sf.get(t);
  for (const set of uniqueColumnSets(db, t)) {
    if (!set.every((c) => edCols.has(c))) continue;
    if (skip && set.includes(skip)) continue;
    const on = set.map((c) => `m."${c}" = e."${c}"`).join(' AND ');
    for (const r of db.prepare(`SELECT DISTINCT m.rowid AS rid FROM ed.${t} e JOIN main.${t} m ON ${on}`).all()) rids.add(r.rid);
  }
  return rids;
}

// The artist partition a main row belongs to by the partition rule ('artist:<id>'),
// or null (no artist: a row only this Mac has, or an orphan).
function rowOwner(db, t, rid) {
  const spec = reg.partitionRule(t);
  if (!spec) return null;
  const row = db.prepare(`SELECT account_id FROM (${qualifyRule(spec.sql, 'main')}) WHERE row_id = ?`).get(rid);
  return row && row.account_id != null ? build.artistPartition(String(row.account_id)) : null;
}

// fix16 FU-APPLY (merge-move-r2-5): an artist edition from the team's active
// writer is newer than another artist's applied copy, and the writer moved rows
// between the two (a merge, a move, an Undo): the stale copy still holds the
// rows the incoming edition now owns. Such a row MOVES: it leaves the other
// partition's copy in this transaction, with its travelling children, and that
// partition is marked 'moved:<hash>' until its own next edition arrives. A row
// counts as moved only when ALL of these hold:
//   - it sits in a travelling artist table and the incoming row has the SAME
//     primary key, and the same natural key apart from the columns the artist
//     tools rewrite on a move (account_id, the platform slot, posts'
//     canonical_key): ids are kept, so no LOCAL_ONLY row is left pointing at a
//     different row;
//   - the partition rule puts it in another artist partition this Mac applied
//     from the team (edition_reader_state), never a row of an artist this Mac
//     only holds itself;
//   - that partition is an EXACT team copy (critic H1): its rows, apart from the
//     columns a reader writes itself, still hash to what its last apply
//     committed (the hold hash kept under a reserved key). One row this Mac
//     added or changed there (a capture while signed out, an edit while writer)
//     and nothing is taken from it: the clash is refused below instead;
//   - that partition's applied edition was built before the incoming one
//     (so an older edition, offered again, can never take a row back).
// LOCAL_ONLY tables and reader-local rows are never touched here; any clash
// that is left is refused below as E_EDITION_COLLISION.
const BUILT_KEY = '__built_at';
const HOLD_KEY = '__hold';
const MOVE_REWRITTEN = new Set(['account_id', 'platform_key', 'platform', 'canonical_key']);

// The columns that identify a travelling row across a move (the claim rule
// above): its primary key, and its natural key apart from the columns the
// artist tools rewrite.
function moveIdentityCols(db, table) {
  const info = db.prepare(`PRAGMA main.table_info(${table})`).all();
  const pk = info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  const have = new Set(info.map((c) => c.name));
  const nk = (reg.naturalKey(table) || []).filter((c) => !MOVE_REWRITTEN.has(c) && !pk.includes(c) && have.has(c));
  // apply2 (critic M1): a merge folds the source's copy of a post onto the
  // target's twin, which differs only in the rewritten columns. The twin is
  // found by the move identity plus the base platform (never rewritten).
  const twin = [...nk, ...TWIN_EXTRA.filter((c) => have.has(c) && !nk.includes(c) && !pk.includes(c))];
  return { pk, nk, twin };
}
const TWIN_EXTRA = ['base_platform'];

function parseAsOfRow(row) {
  let parsed = null;
  try { parsed = JSON.parse((row && row.as_of_json) || '{}'); } catch (_) { parsed = null; }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function appliedBuiltAt(row) {
  const parsed = parseAsOfRow(row);
  const b = typeof parsed[BUILT_KEY] === 'string' ? parsed[BUILT_KEY] : null;
  return b || row.applied_at || null; // before this fix: the reader's apply time (always after the build)
}

// The hold hash of one artist partition as main holds it now (this
// transaction's view); null when it cannot be read (then nothing is claimed).
function partitionHold(db, partition, format = EDITION_FORMAT) {
  const h = partitionHoldResult(db, partition, format);
  return h ? h.hold_hash : null;
}
// 1.8.3: the full hash result ({ hold_hash, hold_hash_v1, ... }) for a
// version-aware compare with a stored baseline (build.holdMatches); null when
// it cannot be read.
function partitionHoldResult(db, partition, format = EDITION_FORMAT) {
  try {
    const h = build.partitionContentHash({ db, schema: 'main', partition, format });
    return h && typeof h.hold_hash === 'string' && h.hold_hash ? h : null;
  } catch (_) { return null; }
}
// The format of the edition a partition copy was last applied from (FMT_KEY,
// written only for format 2): its hold hash is compared in that format.
const FMT_KEY = '__format';
function appliedFormat(row) {
  return parseAsOfRow(row)[FMT_KEY] === EDITION_FORMAT_SERVICE ? EDITION_FORMAT_SERVICE : EDITION_FORMAT;
}

// A partition applied before the hold hash was stored (every reader updated
// from an older build; FU-APPLY rev 2, critic N1) is still an exact team copy
// when its rows match what this Mac last received: the service's received
// baseline (opts.receivedHold, hold hash), or the applied edition's full content
// hash (with the run log this Mac received for it). Unreadable -> not exact.
function preFixExact(db, p, row, opts) {
  // Hash in the format the copy was APPLIED in (the stored content_hash and the
  // received baselines carry it; the format is part of the hash). Hashing a
  // format-2 copy as format 1 never matched, so an exact team copy was taken
  // for "this Mac's own" data (E_EDITION_COLLISION) under SA_SERVICE_EDITIONS.
  const fmt = appliedFormat(row);
  let h;
  try { h = build.partitionContentHash({ db, schema: 'main', partition: p, format: fmt }); } catch (_) { return null; }
  if (!h || !h.hold_hash) return null;
  let base = null;
  try { base = typeof opts.receivedHold === 'function' ? opts.receivedHold(p) : null; } catch (_) { base = null; }
  if (build.holdMatches(h, base)) return h.hold_hash;
  if (!row.content_hash) return null;
  let facts = null;
  try {
    if (tableExists(db, 'main', FACTS_TABLE)) {
      const f = db.prepare(`SELECT facts_json FROM main.${FACTS_TABLE} WHERE account_id = ?`).get(partitionAccountId(p));
      facts = f && typeof f.facts_json === 'string' ? crypto.createHash('sha256').update(f.facts_json).digest('hex') : null;
    }
    const full = build._internal.contentHash(p, h.tables, build._internal.artistExtras(facts), fmt);
    return full === row.content_hash ? h.hold_hash : null;
  } catch (_) { return null; }
}

// The artist partitions this Mac applied from the team, and which of them are
// exact team copies (see above). A partition with no stored hold hash (applied
// before this fix) is exact only when preFixExact proves it; its hold hash is
// then stored (this transaction: a rollback undoes it). Otherwise never exact
// (fail closed, a clash is refused as before).
function teamCopies(db, opts = {}) {
  const applied = new Map(db.prepare("SELECT partition, applied_at, as_of_json, content_hash FROM main.edition_reader_state WHERE partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%'").all()
    .map((r) => [r.partition, r]));
  const exact = new Map();
  return {
    isExact(p) {
      if (!p || !applied.has(p)) return false;
      if (!exact.has(p)) {
        const row = applied.get(p);
        const want = parseAsOfRow(row)[HOLD_KEY];
        // 1.8.3: version-aware (a v1 hold stored before the upgrade still proves the copy exact).
        if (typeof want === 'string' && want) exact.set(p, build.holdMatches(partitionHoldResult(db, p, appliedFormat(row)), want));
        else {
          const backfill = preFixExact(db, p, row, opts);
          if (backfill) storeHold(db, p, backfill);
          exact.set(p, !!backfill);
        }
      }
      return exact.get(p);
    },
    builtAt: (p) => (applied.has(p) ? appliedBuiltAt(applied.get(p)) : null),
    formatOf: (p) => (applied.has(p) ? appliedFormat(applied.get(p)) : EDITION_FORMAT),
    setExact: (p, v) => exact.set(p, v),
  };
}

function storeHold(db, partition, hold) {
  const row = db.prepare('SELECT as_of_json FROM main.edition_reader_state WHERE partition = ?').get(partition);
  if (!row) return;
  const asOf = parseAsOfRow(row);
  if (hold) asOf[HOLD_KEY] = hold; else delete asOf[HOLD_KEY];
  db.prepare('UPDATE main.edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify(asOf), partition);
}

// r10 (bundle peers): inside one bundle transaction, `peers` names the other
// artist partitions of the SAME bundle that have not been applied yet in it.
// Their current team heads replace them before this transaction commits, so a
// row an exact peer copy still holds is claimable whatever the build clocks
// say: the bundle is the owner's latest state of all of them together. Without
// this, a cycle (Delia's Instagram -> Elias, then Elias's -> Delia, receivers
// offline in between) refused both sides forever, each "waiting for" the other.
function claimMovedRows(db, accountId, present, builtAt, localSaved, copies, sf = null, peers = null) {
  const out = { partitions: {}, rows: 0, holds: {} };
  if (typeof builtAt !== 'string' || !builtAt) return out;
  const self = build.artistPartition(accountId);
  const claimable = (p) => {
    if (!p || p === self) return false;
    if (peers && peers.has(p)) return copies.isExact(p);
    const b = copies.builtAt(p);
    return !!b && String(b) < builtAt && copies.isExact(p);
  };
  // 1. every candidate first (owners read before anything is deleted: a child's
  //    rule may join its parent).
  const plan = [];
  for (const t of present) {
    if (reg.classify(t) !== 'TRAVEL_ARTIST' || !tableExists(db, 'main', t)) continue;
    if (sf && sf.has(t)) continue; // format 2: no shared id to claim by
    const mainInfo = db.prepare(`PRAGMA main.table_info(${t})`).all();
    const pk = mainInfo.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    const edCols = new Set(db.prepare(`PRAGMA ed.table_info(${t})`).all().map((c) => c.name));
    if (!pk.length || !pk.every((c) => edCols.has(c))) continue;
    const mainCols = new Set(mainInfo.map((c) => c.name));
    const nk = (reg.naturalKey(t) || []).filter((c) => !MOVE_REWRITTEN.has(c) && !pk.includes(c) && edCols.has(c) && mainCols.has(c));
    const on = [...pk.map((c) => `m."${c}" = e."${c}"`), ...nk.map((c) => `m."${c}" IS e."${c}"`)].join(' AND ');
    for (const r of db.prepare(`SELECT DISTINCT m.rowid AS rid FROM ed.${t} e JOIN main.${t} m ON ${on}`).all()) {
      const owner = rowOwner(db, t, r.rid);
      if (claimable(owner)) plan.push({ table: t, rid: r.rid, owner, pk });
    }
  }
  if (!plan.length) return out;
  // 2. reader-written columns (acknowledged_at, ...) move with their row.
  const byTable = new Map();
  for (const c of plan) { if (!byTable.has(c.table)) byTable.set(c.table, []); byTable.get(c.table).push(c); }
  for (const [t, list] of byTable) {
    if (!Object.hasOwn(reg.READER_LOCAL_COLUMNS, t)) continue;
    const have = new Set(db.prepare(`PRAGMA main.table_info(${t})`).all().map((c) => c.name));
    const cols = reg.readerLocalColumns(t).filter((c) => have.has(c));
    if (!cols.length) continue;
    const pk = list[0].pk;
    const sel = db.prepare(`SELECT ${[...pk, ...cols].map((c) => `"${c}"`).join(', ')} FROM main.${t} WHERE rowid = ?`);
    localSaved.push({ table: t, pk, cols, rows: list.map((c) => sel.get(c.rid)).filter(Boolean) });
  }
  // 3. delete, with the travelling children that point at a moved row (they are
  //    the stale copy's too; the incoming edition carries the writer's own).
  const bump = (p, t, n) => {
    if (!n) return;
    const m = out.partitions[p] || (out.partitions[p] = {});
    m[t] = (m[t] || 0) + n;
    out.rows += n;
  };
  const travelChildren = new Map();
  const childrenOf = (parent) => {
    if (!travelChildren.has(parent)) {
      const list = [];
      for (const c of reg.TRAVEL_ARTIST) {
        if (!tableExists(db, 'main', c)) continue;
        for (const fk of db.prepare(`PRAGMA main.foreign_key_list(${c})`).all()) {
          if (fk.table === parent) list.push({ table: c, from: fk.from, to: fk.to || 'id' });
        }
      }
      travelChildren.set(parent, list);
    }
    return travelChildren.get(parent);
  };
  const seen = new Set();
  const remove = (t, rid, owner) => {
    const key = `${t}:${rid}`;
    if (seen.has(key)) return;
    seen.add(key);
    const kids = childrenOf(t);
    const vals = kids.length ? db.prepare(`SELECT * FROM main.${t} WHERE rowid = ?`).get(rid) : null;
    bump(owner, t, Number(db.prepare(`DELETE FROM main.${t} WHERE rowid = ?`).run(rid).changes));
    if (!vals) return;
    for (const k of kids) {
      const v = vals[k.to];
      if (v == null) continue;
      for (const r of db.prepare(`SELECT rowid AS rid FROM main.${k.table} WHERE "${k.from}" = ?`).all(v)) remove(k.table, r.rid, owner);
    }
  };
  for (const c of plan) remove(c.table, c.rid, c.owner);
  // 4. each partition that lost rows is marked until its own next edition
  //    applies. It is still an exact team copy, minus the moved rows: its stored
  //    hold hash is brought up to date just before the commit (applyEdition),
  //    and handed to the commit hook so the service's received baseline follows
  //    it too; the claim never reads as this Mac's own change (critic C1).
  markMovedOut(db, out, {}, copies);
  return out;
}

// Each partition in `moved.partitions` (plus `extra`, { partition: { table: n } },
// merged in) is marked 'moved:<hash>' until its own next edition applies, and
// still counts as an exact team copy: its hold hash is stored just before the
// commit (applyEdition).
function markMovedOut(db, moved, extra, copies) {
  for (const [p, tables] of Object.entries(extra || {})) {
    const m = moved.partitions[p] || (moved.partitions[p] = {});
    for (const [t, n] of Object.entries(tables)) { m[t] = (m[t] || 0) + n; moved.rows += n; }
  }
  const mark = db.prepare("UPDATE main.edition_reader_state SET content_hash = 'moved:' || content_hash WHERE partition = ? AND content_hash NOT LIKE 'moved:%'");
  for (const p of Object.keys(moved.partitions)) {
    mark.run(p);
    copies.setExact(p, true);
  }
}

// FU-APPLY rev 2 (critic N1): before a reset clears the rows that clash, the
// rows held by ANOTHER artist's exact team copy, as { partition: { table: n } }.
// A copy this Mac changed is left out: its baseline must keep showing that change.
function copiesHoldingClashes(db, present, partition, copies, sf = null) {
  const out = {};
  for (const t of present) {
    if (reg.classify(t) !== 'TRAVEL_ARTIST') continue;
    for (const rid of collidingRowids(db, t, sf)) {
      let owner = null;
      try { owner = rowOwner(db, t, rid); } catch (_) { owner = null; }
      if (!owner || owner === partition || !copies || !copies.isExact(owner)) continue;
      const m = out[owner] || (out[owner] = {});
      m[t] = (m[t] || 0) + 1;
    }
  }
  return out;
}

// E_EDITION_COLLISION, before any insert: the rows left in main that clash with
// the incoming ones. Nothing is deleted; the refusal says which partition, how
// many rows and in which tables. Two kinds of holder (FU-APPLY critic M1):
//   - this Mac's own rows (a former writer's, a solo Mac's, a restored backup's,
//     or a team artist this Mac changed since its last apply): the reader can
//     choose "Replace this Mac's data with the team's" (resetPartitionFromTeam,
//     backup first);
//   - another artist's EXACT team copy that is not older than the incoming
//     edition (or was applied before this fix): nothing of this Mac's is in the
//     way, the row waits for that artist's own next edition. No reset is offered
//     (a reset would delete that artist's team rows): collision.waitingFor.
function collisionReport(db, tables, partition, copies, sf = null) {
  const perTable = {};
  const heldBy = new Set();
  const waiting = new Set();
  let rows = 0;
  let localRows = 0;
  for (const t of tables) {
    const rids = collidingRowids(db, t, sf);
    if (!rids.size) continue;
    perTable[t] = rids.size;
    rows += rids.size;
    for (const rid of rids) {
      let owner = null;
      try { owner = reg.classify(t) === 'TRAVEL_ARTIST' ? rowOwner(db, t, rid) : null; } catch (_) { owner = null; }
      heldBy.add(owner || 'this-mac');
      if (owner && owner !== partition && copies && copies.isExact(owner)) waiting.add(owner);
      else localRows += 1;
    }
  }
  if (!rows) return null;
  const list = Object.entries(perTable).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ${n}`).join(', ');
  const plural = (k) => `${k} row${k === 1 ? '' : 's'}`;
  const waitingFor = [...waiting].sort();
  const message = localRows
    ? `This Mac already holds its own data that clashes with the team's ${partition} data: ${plural(rows)} (${list}), left as they are. Replace this Mac's copy with the team's to receive it (a backup is taken first).`
    : `The team's ${partition} data waits for the team's next ${waitingFor.join(', ')} update: ${plural(rows)} (${list}) still sit in that artist's older copy on this Mac. Nothing of this Mac's own is in the way; it applies once that update arrives.`;
  return {
    message,
    collision: { partition, rows, localRows, tables: perTable, heldBy: [...heldBy].sort(), waitingFor },
  };
}

function insertByIntersection(db, table, exclude = null) {
  const mainCols = new Set(db.prepare(`PRAGMA main.table_info(${table})`).all().map((c) => c.name));
  const cols = db.prepare(`PRAGMA ed.table_info(${table})`).all().map((c) => c.name).filter((c) => mainCols.has(c) && c !== exclude);
  if (!cols.length) return 0;
  const list = cols.map((c) => `"${c}"`).join(', ');
  try {
    // Format 2 (exclude = the surrogate): file order is the sender's id order.
    return Number(db.prepare(`INSERT INTO main.${table} (${list}) SELECT ${list} FROM ed.${table}${exclude ? ' ORDER BY rowid' : ''}`).run().changes);
  } catch (e) {
    // fix16 edition-read-r1-3 / roles-welcome-r2-4: the reader already holds its own
    // rows (a former writer, or a Mac used on its own before joining) whose ids or
    // unique keys clash with the team's. Typed, so the reader can say so plainly.
    // Only a key clash is a collision; NOT NULL / CHECK failures are schema problems
    // and stay E_EDITION_APPLY (a 'replace this Mac's data' reset would not fix them).
    if (/UNIQUE constraint failed|PRIMARY KEY must be unique/i.test(String(e && e.message))) {
      throw editionError('E_EDITION_COLLISION', `This Mac already holds its own ${table} data that clashes with the team's; it can't be merged in automatically (${e.message})`, { table });
    }
    throw e;
  }
}

// fix16 xss-b-r2-2: org rows arrive from another Mac, so they are validated like
// user input before anything renders them, by the app's own rules
// (electron/shared/validate.js validateOrgIdentityPayload): accent is a hex colour
// (#rgb, #rrggbb or #rrggbbaa) or NULL; name has no control characters and at most
// MAX_ORG_NAME characters. avatar_path is only ever written by org:avatar:pick as a
// data:image URL, so anything else (a scheme, '//host', a path) becomes NULL.
const ORG_ACCENT_RE = /^#[0-9a-fA-F]{3}$|^#[0-9a-fA-F]{6}$|^#[0-9a-fA-F]{8}$/; // = validate.js HEX_COLOR_RE (a test pins the parity)
function safeOrgAvatar(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(s) ? s : null;
}
function sanitizeOrgRows(db) {
  if (!tableExists(db, 'main', 'organizations')) return;
  const have = new Set(db.prepare('PRAGMA main.table_info(organizations)').all().map((c) => c.name));
  const cols = ['name', 'avatar_path', 'accent'].filter((c) => have.has(c));
  if (!cols.length) return;
  const rows = db.prepare(`SELECT rowid AS rid, ${cols.map((c) => `"${c}"`).join(', ')} FROM main.organizations`).all();
  const upd = db.prepare(`UPDATE main.organizations SET ${cols.map((c) => `"${c}" = ?`).join(', ')} WHERE rowid = ?`);
  for (const r of rows) {
    const next = cols.map((c) => {
      if (c === 'accent') return typeof r.accent === 'string' && ORG_ACCENT_RE.test(r.accent.trim()) ? r.accent.trim() : null;
      if (c === 'avatar_path') return safeOrgAvatar(r.avatar_path);
      // eslint-disable-next-line no-control-regex
      return typeof r.name === 'string' ? r.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_ORG_NAME) : r.name;
    });
    if (next.some((v, i) => v !== r[cols[i]])) upd.run(...next, r.rid);
  }
}

// fix16 edition-read-r1-4: LOCAL_ONLY rows (comments, creative analyses, visual
// assets, saved views, journal notes about a post or release) point at a
// travelling parent by its SURROGATE id, and the edition replaces those ids with
// the writer's. Every such link (edition-tables LOCAL_CHILD_REFS) is remapped by
// the parent's natural key inside the apply transaction, so a reader-local row
// never ends up on whatever post now carries the old number.
function localChildLinks(db) {
  const links = [];
  for (const ref of reg.LOCAL_CHILD_REFS) {
    if (!tableExists(db, 'main', ref.table) || !tableExists(db, 'main', ref.parent)) continue;
    const info = db.prepare(`PRAGMA main.table_info(${ref.table})`).all();
    const col = info.find((c) => c.name === ref.column);
    if (!col || (ref.when && !info.some((c) => c.name === ref.when.column))) continue;
    const key = reg.naturalKey(ref.parent);
    if (!key || key.includes('id')) continue; // the id IS the natural key
    links.push({ ...ref, notNull: !!col.notnull, parentKey: 'id', key });
  }
  return links;
}

function parentKeys(db, link, accountId) {
  const rule = qualifyRule(reg.partitionRule(link.parent).sql, 'main');
  const rows = db.prepare(`SELECT "${link.parentKey}" AS pid, ${link.key.map((c) => `"${c}"`).join(', ')} FROM main.${link.parent}
    WHERE rowid IN (SELECT row_id FROM (${rule}) WHERE account_id = ?)`).all(accountId);
  const byId = new Map();
  const byKey = new Map();
  for (const r of rows) {
    const k = JSON.stringify(link.key.map((c) => r[c]));
    byId.set(String(r.pid), k);
    byKey.set(k, r.pid);
  }
  return { byId, byKey };
}

function allParentIds(db, parent) {
  return new Set(db.prepare(`SELECT id FROM main.${parent}`).all().map((r) => String(r.id)));
}

// fix16 edition-read-r1-5: rows of this artist the reader holds but the edition
// does not (matched by natural key) are replaced by the swap. Counted per table so
// the loss is reported in the apply result, never silent. Tables whose natural key
// holds a surrogate id (post_id, release_id) are skipped: ids differ across Macs.
function readerOnlyRows(db, accountId, present, sf = null) {
  const out = {};
  for (const t of present) {
    const key = reg.naturalKey(t);
    if (!key || !tableExists(db, 'main', t)) continue;
    const fkCols = new Set(db.prepare(`PRAGMA main.foreign_key_list(${t})`).all().map((f) => f.from));
    if (key.some((c) => c === 'id' || (c !== 'account_id' && (fkCols.has(c) || /^(post|release|persona|original)_id$/.test(c))))) continue;
    const edCols = new Set(db.prepare(`PRAGMA ed.table_info(${t})`).all().map((c) => c.name));
    const mainCols = new Set(db.prepare(`PRAGMA main.table_info(${t})`).all().map((c) => c.name));
    if (!key.every((c) => edCols.has(c) && mainCols.has(c))) continue;
    const cols = key.map((c) => `"${c}"`).join(', ');
    const theirs = new Set(db.prepare(`SELECT ${cols} FROM ed.${t}`).all().map((r) => JSON.stringify(key.map((c) => r[c]))));
    const where = sf && sf.size && reg.isServiceTable(t)
      ? build._internal.baseRowsWhere(t, 'main')
      : `WHERE rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(t).sql, 'main')}) WHERE account_id = ?)`;
    let n = 0;
    for (const r of db.prepare(`SELECT ${cols} FROM main.${t} ${where}`).iterate(accountId)) {
      if (!theirs.has(JSON.stringify(key.map((c) => r[c])))) n += 1;
    }
    if (n) out[t] = n;
  }
  return out;
}

// Before the swap: each link's affected rows, read once. A row is affected when
// it points at one of this artist's parents, or when it already dangles (its
// parent was gone before this apply) and so could be caught by a reused id.
function snapshotLocalLinks(db, accountId) {
  const links = localChildLinks(db);
  const before = new Map();
  const idsBefore = new Map();
  for (const l of links) {
    if (!before.has(l.parent)) before.set(l.parent, parentKeys(db, l, accountId).byId);
    if (!idsBefore.has(l.parent)) idsBefore.set(l.parent, allParentIds(db, l.parent));
  }
  // apply2 (critic M1): the twin columns that are not in the natural key
  // (posts.base_platform), so a parked record can find a folded twin.
  const extra = new Map();
  for (const l of links) {
    if (extra.has(l.parent)) continue;
    const cols = moveIdentityCols(db, l.parent).twin.filter((c) => !l.key.includes(c));
    const m = new Map();
    if (cols.length) {
      const rule = qualifyRule(reg.partitionRule(l.parent).sql, 'main');
      for (const r of db.prepare(`SELECT id AS pid, ${cols.map((c) => `"${c}"`).join(', ')} FROM main.${l.parent}
        WHERE rowid IN (SELECT row_id FROM (${rule}) WHERE account_id = ?)`).all(accountId)) {
        const v = {};
        for (const c of cols) v[c] = r[c];
        m.set(String(r.pid), v);
      }
    }
    extra.set(l.parent, m);
  }
  const rows = new Map();
  for (const l of links) {
    const scope = l.when ? `"${l.when.column}" = ${sqlString(l.when.value)} AND ` : '';
    const own = before.get(l.parent);
    const ids = idsBefore.get(l.parent);
    const picked = [];
    for (const r of db.prepare(`SELECT rowid AS rid, "${l.column}" AS ref FROM main.${l.table} WHERE ${scope}"${l.column}" IS NOT NULL`).iterate()) {
      const k = String(r.ref);
      if (own.has(k)) picked.push({ rid: r.rid, ref: r.ref, own: true });
      else if (!ids.has(k)) picked.push({ rid: r.rid, ref: r.ref, own: false });
    }
    rows.set(l, picked);
  }
  return { links, before, rows, extra };
}

// After the insert: map every affected row to its parent's new id. Writes run in
// two phases (every row first to a value no real row holds, then to its final
// id) so swapped ids never trip a UNIQUE key such as post_visual_assets'
// (post_id, asset_type) halfway through. A row whose parent's natural key is
// gone is detached (nullable), made artist-wide (journal) or deleted (NOT NULL).
//
// FU-APPLY rev 3 (critic3 C3-1): with opts.park (this artist is a copy this Mac
// received from the team), a parent that left the copy may only be moving to
// another artist whose edition has not arrived yet (a merge, a move, an Undo).
// Its rows are then PARKED, never deleted: kept, unlinked to a value no real
// parent holds (a journal note artist-wide, a nullable link NULL, a NOT NULL
// link a negative number) and recorded (out.parkedRecords) with the parent's
// move identity, so the apply that brings that parent back re-points them
// (applyParked). The order the artists arrive in no longer decides what is kept.
function remapLocalChildren(db, snap, accountId, opts = {}) {
  const out = { remapped: 0, detached: 0, removed: 0, parked: 0, parkedRecords: [] };
  const after = new Map();
  const idsAfter = new Map();
  const finals = [];
  const identity = new Map();
  const childPk = new Map();
  for (const l of snap.links) {
    const picked = snap.rows.get(l) || [];
    if (!picked.length) continue;
    const old = snap.before.get(l.parent);
    if (!after.has(l.parent)) after.set(l.parent, parentKeys(db, l, accountId).byKey);
    if (!idsAfter.has(l.parent)) idsAfter.set(l.parent, allParentIds(db, l.parent));
    const byKey = after.get(l.parent);
    const ids = idsAfter.get(l.parent);
    const tmp = db.prepare(`UPDATE main.${l.table} SET "${l.column}" = ? WHERE rowid = ?`);
    const del = db.prepare(`DELETE FROM main.${l.table} WHERE rowid = ?`);
    const widen = l.when ? db.prepare(`UPDATE main.${l.table} SET "${l.when.column}" = 'artist', "${l.column}" = NULL WHERE rowid = ?`) : null;
    for (const r of picked) {
      let next;
      if (r.own) next = byKey.get(old.get(String(r.ref)));
      else if (!ids.has(String(r.ref))) continue; // still dangles and names nothing: left as it was
      if (next !== undefined) {
        const val = l.kind === 'text' ? String(next) : next;
        if (String(val) === String(r.ref)) continue;
        tmp.run(typeof r.ref === 'number' ? -r.rid : `~remap:${r.rid}`, r.rid);
        finals.push({ stmt: tmp, val, rid: r.rid });
      } else if (opts.park && r.own) {
        if (!identity.has(l.parent)) identity.set(l.parent, moveIdentityCols(db, l.parent));
        if (!childPk.has(l.table)) childPk.set(l.table, moveIdentityCols(db, l.table).pk);
        const full = JSON.parse(old.get(String(r.ref)));
        const k = {};
        const more = (snap.extra && snap.extra.get(l.parent) && snap.extra.get(l.parent).get(String(r.ref))) || {};
        for (const c of identity.get(l.parent).twin) k[c] = l.key.includes(c) ? full[l.key.indexOf(c)] : (Object.hasOwn(more, c) ? more[c] : null);
        let s = null;
        if (l.kind === 'text') widen.run(r.rid);
        else if (!l.notNull) tmp.run(null, r.rid);
        else { s = typeof r.ref === 'number' ? -r.rid : `~parked:${r.rid}`; tmp.run(s, r.rid); }
        const pkCols = childPk.get(l.table);
        if (pkCols.length && !childPk.has(`${l.table}#sel`)) {
          childPk.set(`${l.table}#sel`, db.prepare(`SELECT ${pkCols.map((c) => `"${c}"`).join(', ')} FROM main.${l.table} WHERE rowid = ?`));
        }
        const pkRow = pkCols.length ? childPk.get(`${l.table}#sel`).get(r.rid) : null;
        if (pkRow) out.parkedRecords.push({ kind: 'link', t: l.table, c: l.column, p: l.parent, ...(l.when ? { w: l.when.value } : {}), id: r.ref, k, pk: { ...pkRow }, s, ...(foldTarget(opts.fold) ? { f: opts.fold } : {}) });
        out.parked += 1;
      } else if (l.kind === 'text') {
        widen.run(r.rid); out.detached += 1;
      } else if (!l.notNull) {
        tmp.run(null, r.rid); out.detached += 1;
      } else {
        del.run(r.rid); out.removed += 1; // its parent is gone; a derived row with nothing to describe
      }
    }
  }
  for (const f of finals) { f.stmt.run(f.val, f.rid); out.remapped += 1; }
  return out;
}

// FU-APPLY rev 3 (critic3 C3-1): parked rows are recorded IN THE DATABASE, under
// a reserved key of the edition_reader_state row of the artist the parent left
// (or the 'org' row, once that artist itself leaves the team), in the same
// transaction as the park, so a quit or a rollback can never strand them.
//   { kind: 'link', t, c, p, w?, id, k, pk, s }  a LOCAL_ONLY row's link to a
//       parent (LOCAL_CHILD_REFS): parent table p, id and natural key k as it
//       was; the child row by its primary key pk; s the value it was parked at
//   { kind: 'cols', t, pk, k, v }  a travelling row's reader-local columns
//       (READER_LOCAL_COLUMNS), v, kept for when that row arrives in another
//       artist's edition (the claim moves them with the row in the other order)
// Every artist apply tries them all: a record whose parent (row) is back, with
// the same id and the same move identity, re-points (restores) and is dropped.
const PARK_KEY = '__parked';
// r12 F1: when no partition is left on this Mac to hold parked records (an
// artist-role reader whose only received artist the server stopped showing,
// before any other arrived), they wait on this reserved reader_state row: never
// an artist or 'org' partition, never offered by a server, applied_seq 0. The
// next artist or org apply adopts its records and removes it.
const PARK_HOST = '~parked';

function parseParked(asOfJson) {
  let v;
  try { v = JSON.parse(asOfJson || '{}'); } catch (_) { return []; }
  const list = v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v[PARK_KEY]) ? v[PARK_KEY] : [];
  return list.filter((r) => r && typeof r === 'object' && (r.kind === 'link' || r.kind === 'cols'));
}

// partition -> the org its row records (rowOrg), for every reader_state row.
function parkedHostOrgs(db) {
  const out = new Map();
  for (const r of db.prepare('SELECT partition, as_of_json FROM main.edition_reader_state').all()) out.set(r.partition, rowOrg(r.partition, parseAsOfRow(r)));
  return out;
}

function readParked(db) {
  const out = new Map();
  for (const r of db.prepare('SELECT partition, as_of_json FROM main.edition_reader_state').all()) {
    const list = parseParked(r.as_of_json);
    if (list.length) out.set(r.partition, list);
  }
  return out;
}

function writeParked(db, partition, list) {
  const row = db.prepare('SELECT as_of_json FROM main.edition_reader_state WHERE partition = ?').get(partition);
  if (!row) return false;
  const asOf = parseAsOfRow(row);
  if (list && list.length) asOf[PARK_KEY] = list; else delete asOf[PARK_KEY];
  db.prepare('UPDATE main.edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify(asOf), partition);
  return true;
}

// 1.9 Plan A task 7 (R8): parked records never cross an organisation switch.
// Task 7 fix round 1 (F1): which org a reader_state row's data came from is
// recorded on the row itself, under ORG_KEY: the org id of the server the apply
// received it from (opts.orgId, the receiver's signed-in context), written by
// every org and artist apply, and kept by every later rewrite of the row. It is
// local only: edition_reader_state never travels, and a sender's key is
// dropped before any as_of is stored (withOrg for org and base artist
// editions, service-edition-apply writeState for service editions). An org row
// from before this key falls back to its team list's org id (TEAM_KEY). A row
// with neither has NO record (a Mac from 1.8 or 476865eb): the receiver writes
// it (recordOrgWhereMissing) on the first cycle where its status file and the
// server agree on the org.
// Task 7 fix round 2 (O1): each parked record carries its own org under REC_ORG,
// the org of the row whose data it was parked from, set where it is made and
// kept wherever it moves; the row it waits on never decides it. A record from
// before this key counts as the org of the row it waits on. A record with no
// org at all (no record anywhere) counts as the current org's and is never
// cleared (the safe side).
const ORG_KEY = '__org';
const REC_ORG = 'o';
function rowOrg(partition, asOf) {
  if (asOf && typeof asOf[ORG_KEY] === 'string' && asOf[ORG_KEY]) return asOf[ORG_KEY];
  if (partition === ORG_PARTITION && asOf) {
    const t = asOf[TEAM_KEY];
    if (t && typeof t.org_id === 'string' && t.org_id) return t.org_id;
  }
  return null;
}
// The stored as_of JSON with this apply's org recorded (and a writer-sent one dropped).
function withOrg(asOfJson, orgId) {
  let v = {};
  try { v = JSON.parse(asOfJson || '{}') || {}; } catch (_) { v = {}; }
  delete v[ORG_KEY];
  if (typeof orgId === 'string' && orgId) v[ORG_KEY] = orgId;
  return JSON.stringify(v);
}
// A parked record's org: its own, else (a record from before REC_ORG) the org
// of the row it waits on, else null (no record).
function recOrg(rec, hostOrg) {
  return rec && typeof rec[REC_ORG] === 'string' && rec[REC_ORG] ? rec[REC_ORG] : (hostOrg || null);
}
// Records with no org of their own take `org` (when known); others keep theirs.
function tagOrg(list, org) {
  if (typeof org !== 'string' || !org) return list;
  return list.map((rec) => (recOrg(rec, null) ? rec : { ...rec, [REC_ORG]: org }));
}
// The orgs this Mac's received base artist rows record (fix round 1, caveat
// 2b: the receiver's switch check when no status file and no team list name
// one). Fix round 2 (O2, O3): only `artist:<id>` rows count. The 'org' row can
// be left from an earlier org (an artist-role reader receives no org edition
// to replace it), PARK_HOST holds only parked records, and a service row's
// as_of comes from a teammate's edition.
function recordedOrgs(db) {
  const out = new Set();
  if (!tableExists(db, 'main', 'edition_reader_state')) return out;
  for (const r of db.prepare("SELECT partition, as_of_json FROM main.edition_reader_state WHERE partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%'").all()) {
    const o = rowOrg(r.partition, parseAsOfRow(r));
    if (o) out.add(o);
  }
  return out;
}
// A record belongs to an org other than `orgId`: only when its org is known.
const otherOrg = (org, orgId) => org != null && orgId != null && String(org) !== String(orgId);

// Removes every parked record whose org (recOrg) is not `orgId`, from every
// row (a PARK_HOST row left with none goes). Only the re-link instructions go:
// the reader's own rows stay where they were parked (unlinked) and
// keptLocalRows still reports them. Inside the caller's transaction.
// -> records removed.
function clearParkedLists(db, orgId) {
  let n = 0;
  for (const r of db.prepare('SELECT partition, as_of_json FROM main.edition_reader_state').all()) {
    const list = parseParked(r.as_of_json);
    if (!list.length) continue;
    const hostOrg = rowOrg(r.partition, parseAsOfRow(r));
    const keep = list.filter((rec) => !otherOrg(recOrg(rec, hostOrg), orgId));
    if (keep.length === list.length) continue;
    if (r.partition === PARK_HOST && !keep.length) db.prepare('DELETE FROM main.edition_reader_state WHERE partition = ?').run(PARK_HOST);
    else writeParked(db, r.partition, keep);
    n += list.length - keep.length;
  }
  return n;
}
// Called once when the active organisation changes: the parked records of
// every other org leave; the records of `orgId`, and those with no known org,
// stay. -> number of parked records removed.
function clearParkedFor(db, orgId) {
  if (!tableExists(db, 'main', 'edition_reader_state')) return 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const n = clearParkedLists(db, orgId);
    db.exec('COMMIT');
    return n;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* none open */ }
    throw e;
  }
}
// Task 7 fix round 2 (O4): a Mac upgraded from 1.8 (or 476865eb) holds rows
// with no org record, and a partition that gets no new edition is never
// rewritten. The receiver calls this on a cycle where its status file and the
// server agree on `orgId`, with the partitions that status names as applied.
// In one transaction:
//   - each of those rows that has no ORG_KEY gets `orgId` (base artist rows
//     and the 'org' row only; never PARK_HOST, never a service row);
//   - fix round 3 (R3-2): every parked record with no REC_ORG, on every row
//     that can host a parked list (`artist:<id>`, 'org' whether or not the
//     status names it, PARK_HOST), gets `orgId`, unless that row records
//     another org (its records are that org's already: recOrg). A row only
//     given records' orgs (a leftover 'org' row, PARK_HOST) gets no ORG_KEY.
// A row with the key, or a record with an org, is not rewritten; nothing else
// in a row changes; an unreadable row is left as it is. -> rows written.
function recordOrgWhereMissing(db, orgId, partitions) {
  if (typeof orgId !== 'string' || !orgId || !tableExists(db, 'main', 'edition_reader_state')) return 0;
  const named = new Set([...new Set(Array.isArray(partitions) ? partitions : [])]
    .filter((p) => p === ORG_PARTITION || (typeof p === 'string' && /^artist:[^:]+$/.test(p))));
  const plan = () => {
    const out = [];
    for (const r of db.prepare("SELECT partition, as_of_json FROM main.edition_reader_state WHERE partition = 'org' OR partition = ? OR (partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%')").all(PARK_HOST)) {
      let asOf = null;
      try { asOf = JSON.parse(r.as_of_json || '{}'); } catch (_) { asOf = null; } // unreadable: left as it is
      if (!asOf || typeof asOf !== 'object' || Array.isArray(asOf)) continue;
      let changed = false;
      if (named.has(r.partition) && !Object.hasOwn(asOf, ORG_KEY)) { asOf[ORG_KEY] = orgId; changed = true; }
      const list = Array.isArray(asOf[PARK_KEY]) ? asOf[PARK_KEY] : null;
      const hostOrg = rowOrg(r.partition, asOf);
      if (list && !otherOrg(hostOrg, orgId) && list.some((rec) => rec && typeof rec === 'object' && !recOrg(rec, null))) {
        asOf[PARK_KEY] = list.map((rec) => (rec && typeof rec === 'object' && !recOrg(rec, null) ? { ...rec, [REC_ORG]: orgId } : rec));
        changed = true;
      }
      if (changed) out.push([r.partition, JSON.stringify(asOf)]);
    }
    return out;
  };
  if (!plan().length) return 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const writes = plan(); // read again inside the transaction
    for (const [p, json] of writes) db.prepare('UPDATE main.edition_reader_state SET as_of_json = ? WHERE partition = ?').run(json, p);
    db.exec('COMMIT');
    return writes.length;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* none open */ }
    throw e;
  }
}

// restoreReaderLocal's unmatched rows -> 'cols' records. Only values the reader
// set itself (a dismissal, a seen badge): an untouched row has nothing of the
// reader's to keep, and arrives with the writer's value like any new row.
function parkReaderLocal(unmatched) {
  const out = [];
  for (const u of unmatched) {
    const v = {};
    for (const c of u.cols) v[c] = u.row[c];
    if (!Object.values(v).some((x) => x != null && x !== 0 && x !== '')) continue;
    const pk = {};
    for (const c of u.pk) pk[c] = u.row[c];
    const k = {};
    for (const c of u.nk) k[c] = u.row[c];
    out.push({ kind: 'cols', t: u.table, pk, k, v });
  }
  return out;
}

const same = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);

// One record: 'done' (re-pointed / restored), 'gone' (the row is gone, or the
// reader changed it since: nothing parked any more) or 'keep' (still waiting).
// Table and column names come only from the registry, never from the record.
// `ctx` memoizes table shapes and statements across one settle.
function parkContext(db) {
  const memo = new Map();
  const once = (key, fn) => { if (!memo.has(key)) memo.set(key, fn()); return memo.get(key); };
  return {
    ident: (t) => once(`i:${t}`, () => moveIdentityCols(db, t)),
    exists: (t) => once(`e:${t}`, () => tableExists(db, 'main', t)),
    stmt: (sql) => once(`s:${sql}`, () => db.prepare(sql)),
    cols: (t) => once(`c:${t}`, () => new Set(db.prepare(`PRAGMA main.table_info(${t})`).all().map((c) => c.name))),
  };
}

// apply2 (critic M1, c2-M1): the parent of a record parked when the writer
// MERGED its artist into another (rec.f = that artist's id, from the org
// edition's signed merges list; a plain archive or removal sets none). A merge
// folds a post saved under both artists onto the target's copy and drops the
// source's for good, so the recorded id never comes back; the rows belong on
// that twin: the one parent row in the merge target's partition (which this Mac
// holds a team copy of) with the same twin identity (move identity + base
// platform, every value known). Another artist's copy of the post is never a
// candidate. Two or more candidates, or none: still parked.
function foldTarget(f) { return typeof f === 'string' && f !== '' ? f : null; }
function foldTwin(db, parentTable, rec, ctx) {
  const target = foldTarget(rec.f);
  if (!target) return null;
  const ident = ctx.ident(parentTable);
  if (!ident.twin.length || !rec.k || ident.twin.some((c) => rec.k[c] == null)) return null;
  const cols = ctx.cols(parentTable);
  if (!cols.has('account_id')) return null;
  if (!ctx.stmt('SELECT 1 FROM main.edition_reader_state WHERE partition = ?').get(`artist:${target}`)) return null;
  const rows = ctx.stmt(`SELECT * FROM main.${parentTable} WHERE ${ident.twin.map((c) => `"${c}" = ?`).join(' AND ')}
    AND account_id = ? LIMIT 2`)
    .all(...ident.twin.map((c) => rec.k[c]), target);
  return rows.length === 1 && !same(rows[0].id, rec.id) ? rows[0] : null;
}

// The org edition's merges (edition-build teamMerges), as Map(account id ->
// merge target id): only an artist this edition takes off the team, merged into
// one it keeps. Anything else in the list is ignored.
function orgMerges(sidecars, keep) {
  const out = new Map();
  const m = sidecars && sidecars.merges;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return out;
  for (const [from, to] of Object.entries(m)) {
    if (typeof from !== 'string' || !from || typeof to !== 'string' || !to || from === to) continue;
    if (keep.has(`artist:${from}`) || !keep.has(`artist:${to}`)) continue;
    out.set(from, to);
  }
  return out;
}

function applyParked(db, rec, ctx) {
  try {
    if (rec.kind === 'link') {
      const ref = reg.LOCAL_CHILD_REFS.find((r) => r.table === rec.t && r.column === rec.c && r.parent === rec.p
        && (r.when ? r.when.value === rec.w : rec.w === undefined));
      if (!ref || !ctx.exists(ref.table) || !ctx.exists(ref.parent)) return 'gone';
      const pkCols = ctx.ident(ref.table).pk;
      if (!pkCols.length || !rec.pk || pkCols.some((c) => !Object.hasOwn(rec.pk, c))) return 'gone';
      const child = ctx.stmt(`SELECT rowid AS rid, * FROM main.${ref.table} WHERE ${pkCols.map((c) => `"${c}" = ?`).join(' AND ')}`)
        .get(...pkCols.map((c) => rec.pk[c]));
      if (!child) return 'gone';
      const parked = ref.when
        ? child[ref.when.column] === 'artist' && child[ref.column] == null
        : same(child[ref.column], rec.s);
      if (!parked) return 'gone';
      const ident = ctx.ident(ref.parent);
      if (ident.pk.length !== 1 || ident.pk[0] !== 'id') return 'gone';
      let parent = ctx.stmt(`SELECT * FROM main.${ref.parent} WHERE id = ?`).get(rec.id);
      if (!parent || ident.nk.some((c) => !same(parent[c], rec.k && rec.k[c]))) {
        parent = foldTwin(db, ref.parent, rec, ctx);
        if (!parent) return 'keep';
        // Filed under the artist that left the team: the row follows its post
        // to the twin's artist (and platform slot), as the writer's merge does,
        // so a note or comment is not left on an artist nobody can open.
        const childCols = ctx.cols(ref.table);
        const gone = childCols.has('account_id') && child.account_id != null && child.account_id !== parent.account_id
          && !ctx.stmt('SELECT 1 FROM main.edition_reader_state WHERE partition = ?').get(`artist:${child.account_id}`);
        if (gone) {
          const follow = ['account_id', 'platform_key'].filter((c) => childCols.has(c) && Object.hasOwn(parent, c));
          const sets = [...(ref.when ? [ref.when.column] : []), ref.column, ...follow];
          const vals = [...(ref.when ? [ref.when.value] : []), ref.kind === 'text' ? String(parent.id) : parent.id, ...follow.map((c) => parent[c])];
          const run = ctx.stmt(`UPDATE main.${ref.table} SET ${sets.map((c) => `"${c}" = ?`).join(', ')} WHERE rowid = ?`).run(...vals, child.rid);
          return Number(run.changes) ? 'done' : 'keep';
        }
      }
      const run = ref.when
        ? ctx.stmt(`UPDATE main.${ref.table} SET "${ref.when.column}" = ?, "${ref.column}" = ? WHERE rowid = ?`).run(ref.when.value, String(parent.id), child.rid)
        : ctx.stmt(`UPDATE main.${ref.table} SET "${ref.column}" = ? WHERE rowid = ?`).run(parent.id, child.rid);
      return Number(run.changes) ? 'done' : 'keep';
    }
    if (!Object.hasOwn(reg.READER_LOCAL_COLUMNS, rec.t) || !ctx.exists(rec.t)) return 'gone';
    const have = ctx.cols(rec.t);
    const cols = reg.readerLocalColumns(rec.t).filter((c) => have.has(c) && rec.v && Object.hasOwn(rec.v, c));
    const ident = ctx.ident(rec.t);
    if (!cols.length || !ident.pk.length || !rec.pk || ident.pk.some((c) => !Object.hasOwn(rec.pk, c))) return 'gone';
    const where = ident.pk.map((c) => `"${c}" = ?`).join(' AND ');
    const row = ctx.stmt(`SELECT * FROM main.${rec.t} WHERE ${where}`).get(...ident.pk.map((c) => rec.pk[c]));
    if (!row || ident.nk.some((c) => !same(row[c], rec.k && rec.k[c]))) return 'keep';
    ctx.stmt(`UPDATE main.${rec.t} SET ${cols.map((c) => `"${c}" = ?`).join(', ')} WHERE ${where}`)
      .run(...cols.map((c) => rec.v[c]), ...ident.pk.map((c) => rec.pk[c]));
    return 'done';
  } catch (e) {
    // A UNIQUE clash (the parent already has a row of this kind): stays parked.
    if (/UNIQUE constraint failed|PRIMARY KEY must be unique/i.test(String(e && e.message))) return 'keep';
    throw e;
  }
}

// Tries every parked record. `fresh` are this apply's new records, stored on
// `self`. Rows of other partitions whose list changed are rewritten here; the
// list for `self` is returned, for the caller to store with its own row.
// `selfOrg` (task 7 fix round 2): the org `self`'s earlier records take when
// they carry none (tagOrg).
// `applyingOrg` (fix round 3, R3-1): the org of the edition being applied. A
// record whose org is known (recOrg: its own, else its host row's) and is
// another org is never applied: it stays in its list (a detected switch
// clears it). A record with no known org, or of `applyingOrg`, is tried.
// r12 F1: records left on the reserved PARK_HOST row (no partition could hold
// them when they were parked) move to `self`, and the reserved row goes.
function settleParked(db, self, fresh, selfOrg, applyingOrg) {
  const all = readParked(db);
  const hosts = parkedHostOrgs(db);
  all.set(self, [...tagOrg(all.get(self) || [], selfOrg), ...fresh]);
  let done = 0;
  let selfList = [];
  let adopted = [];
  const ctx = parkContext(db);
  for (const [p, list] of all) {
    const keep = [];
    const hostOrg = hosts.get(p) || null;
    for (const rec of list) {
      const st = otherOrg(recOrg(rec, hostOrg), applyingOrg) ? 'keep' : applyParked(db, rec, ctx);
      if (st === 'keep') keep.push(rec);
      else if (st === 'done') done += 1;
    }
    if (p === self) selfList = keep;
    else if (p === PARK_HOST) adopted = tagOrg(keep, hostOrg); // they leave this row: they keep its org
    else if (keep.length !== list.length) writeParked(db, p, keep);
  }
  if (self !== PARK_HOST) {
    selfList = [...selfList, ...adopted];
    db.prepare('DELETE FROM main.edition_reader_state WHERE partition = ?').run(PARK_HOST);
  }
  return { done, selfList };
}

// r12 F2: a service apply settles the parked records its rows can satisfy
// (`want(rec)`), wherever they wait; nothing new is parked here. Inside the
// caller's transaction. -> number settled.
// Fix round 3 (R3-1): `applyingOrg` as in settleParked.
function settleParkedWhere(db, want, applyingOrg) {
  const ctx = parkContext(db);
  const hosts = parkedHostOrgs(db);
  let done = 0;
  for (const [p, list] of readParked(db)) {
    const keep = [];
    const hostOrg = hosts.get(p) || null;
    for (const rec of list) {
      const st = want(rec) && !otherOrg(recOrg(rec, hostOrg), applyingOrg) ? applyParked(db, rec, ctx) : 'keep';
      if (st === 'keep') keep.push(rec);
      else if (st === 'done') done += 1;
    }
    if (keep.length === list.length) continue;
    if (p === PARK_HOST && !keep.length) db.prepare('DELETE FROM main.edition_reader_state WHERE partition = ?').run(PARK_HOST);
    else writeParked(db, p, keep);
  }
  return done;
}

// Safety net (fix16 edition-read-r1-4): a LOCAL_ONLY row that names both a post
// id and the post's external id must still agree after the apply. Counted for
// this artist's posts before and after; any NEW disagreement refuses (E_EDITION_FK),
// so a missed path can never silently re-link a reader's row to another post.
// Found from the schema's own foreign keys, independent of LOCAL_CHILD_REFS, so a
// link that list forgets is still caught.
function postLinkMismatches(db, accountId) {
  let n = 0;
  for (const t of reg.LOCAL_ONLY) {
    if (!tableExists(db, 'main', t)) continue;
    if (!db.prepare(`PRAGMA main.table_info(${t})`).all().some((c) => c.name === 'external_post_id')) continue;
    for (const fk of db.prepare(`PRAGMA main.foreign_key_list(${t})`).all()) {
      if (fk.table !== 'posts') continue;
      n += db.prepare(`SELECT COUNT(*) AS n FROM main.${t} AS c JOIN main.posts AS p ON p.id = c."${fk.from}"
        WHERE p.account_id = ? AND c.external_post_id IS NOT NULL AND c.external_post_id <> '' AND c.external_post_id IS NOT p.external_post_id`).get(accountId).n;
    }
  }
  return n;
}

function fkViolations(db, tables) {
  const out = [];
  for (const t of tables) {
    if (!tableExists(db, 'main', t)) continue;
    for (const v of db.prepare(`PRAGMA main.foreign_key_check(${t})`).all()) out.push({ table: v.table, rowid: v.rowid, parent: v.parent });
  }
  return out;
}

function readerState(db, partition) {
  return db.prepare('SELECT * FROM main.edition_reader_state WHERE partition = ?').get(partition) || null;
}

// ---- release 18 safety net U3: post-apply verify ------------------------------
// Inside the apply transaction, after the reference check and before the commit
// hook, the rows about to be committed are checked against the verified edition:
//   (a) containment: every edition row is in main, compared on the columns the
//       apply copies unchanged (the column intersection minus the columns a
//       reader writes itself, the format-2 surrogate, and the columns this apply
//       may rewrite after the insert: sanitized org identity, a re-ensured
//       release's payload, a local child link);
//   (c) row counts: the partition's rows in main are at least the manifest's;
//   (b) hold hash: when the apply changed nothing beyond the swap (no reader-only,
//       parked, claimed, cleared or re-ensured rows) and the manifest carries a
//       signed fingerprint, the partition's hold hash equals the writer's.
// Modes (opts.verify): { containment: 'enforce' (default) | 'warn' | 'off',
// hold: 'warn' (default) | 'enforce' | 'off' }. An enforced failure throws
// E_EDITION_VERIFY: the transaction rolls back and the current data stays. A
// warn-mode finding is returned (result.verify.warnings) and the apply goes on.
const VERIFY_MODES = ['enforce', 'warn', 'off'];
function verifyModes(opts) {
  const v = opts && opts.verify && typeof opts.verify === 'object' ? opts.verify : {};
  return {
    containment: VERIFY_MODES.includes(v.containment) ? v.containment : 'enforce',
    hold: VERIFY_MODES.includes(v.hold) ? v.hold : 'warn',
  };
}
// Columns of `table` this apply may rewrite after its insert (never compared).
function rewrittenColumns(table, { isOrg, v2Base, bundle }) {
  const out = new Set(Object.hasOwn(reg.READER_WRITTEN_COLUMNS, table) ? reg.READER_WRITTEN_COLUMNS[table] : []);
  if (isOrg && table === 'organizations') for (const c of ['name', 'avatar_path', 'accent']) out.add(c);
  if (v2Base && !bundle && table === 'releases') out.add('payload_json');
  for (const ref of reg.LOCAL_CHILD_REFS) {
    if (ref.table !== table) continue;
    out.add(ref.column);
    if (ref.when) out.add(ref.when.column);
    out.add('account_id'); out.add('platform_key');
  }
  return out;
}
// The rows of main.<table> that belong to the partition (format scope as the
// manifest's), as a WHERE clause and its parameters.
function partitionRowsWhere(table, partition, format) {
  if (partition === ORG_PARTITION) return { where: '', params: [] };
  const accountId = partitionAccountId(partition);
  const where = build._internal.v2Split(format, partition, table)
    ? build._internal.baseRowsWhere(table, 'main')
    : `WHERE rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(table).sql, 'main')}) WHERE account_id = ?)`;
  return { where, params: [accountId] };
}
// Edition rows of `table` missing from the partition's rows in main.
function missingRows(db, table, partition, format, skip) {
  const mainCols = new Set(db.prepare(`PRAGMA main.table_info(${table})`).all().map((c) => c.name));
  const cols = db.prepare(`PRAGMA ed.table_info(${table})`).all().map((c) => c.name).filter((c) => mainCols.has(c) && !skip.has(c));
  if (!cols.length) return 0;
  const list = cols.map((c) => `"${c}"`).join(', ');
  const { where, params } = partitionRowsWhere(table, partition, format);
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM (SELECT ${list} FROM ed.${table} EXCEPT SELECT ${list} FROM main.${table} ${where})`).get(...params).n);
}
// 1.8.5 (verifier D4): a v2 fingerprint is compared table by table, and its
// `releases` entry is left out: the writer leaves out the releases only ITS
// service rows point at (edition-build serviceOnlyReleaseIds, read from the
// writer's own data), which a reader cannot know, so the whole hold hash never
// matched a reader whose service rows differ (a false warning on every apply).
// The releases rows themselves are still checked by containment above.
// Returns null (match), the first mismatching table, or '' (no tables to compare).
function holdV2Mismatch(local, fp) {
  const want = fp.tables && typeof fp.tables === 'object' ? fp.tables : null;
  const have = local.hold_tables && typeof local.hold_tables === 'object' ? local.hold_tables : null;
  // Fix round 1: the fingerprint carries the v2 tag for a v3 hash (build.wireHold).
  if (!want || !have || !Object.keys(want).length) return build.holdMatches(local, fp.hold_hash) || build.wireHold(local.hold_hash) === fp.hold_hash ? null : '';
  for (const t of Object.keys(want).sort()) {
    if (t === 'releases') continue;
    const w = want[t];
    const h = Object.hasOwn(have, t) ? have[t] : null;
    if (!w || typeof w !== 'object') continue;
    if (!h) { if ((Number(w.rows) || 0) > 0) return t; continue; }
    if (Number(h.rows) !== Number(w.rows) || h.sha256_hold !== w.sha256_hold) return t;
  }
  return null;
}
function verifyError(message, detail) {
  return editionError('E_EDITION_VERIFY', message, { verify: detail });
}
/**
 * U3. `tables` the tables the apply inserted; ctx { isOrg, v2Base, bundle, sf,
 * hold, clean, modes }. Throws E_EDITION_VERIFY (enforced) or returns
 * { checked, warnings: [{ check, table?, ... }] }.
 */
function verifyApplied(db, manifest, tables, ctx) {
  const modes = ctx.modes || verifyModes({});
  const warnings = [];
  const fail = (mode, message, detail) => {
    if (mode === 'enforce') throw verifyError(message, { ...detail, mode });
    warnings.push({ ...detail, mode, message });
  };
  const partition = manifest.partition;
  if (modes.containment !== 'off') {
    for (const t of tables) {
      const skip = rewrittenColumns(t, ctx);
      const sfCol = ctx.sf && ctx.sf.get(t);
      if (sfCol) skip.add(sfCol);
      const n = missingRows(db, t, partition, manifest.format, skip);
      if (n) fail(modes.containment, `${n} row(s) of ${t} from the team's copy are not in this Mac's data after the apply`, { check: 'containment', table: t, missing: n });
    }
    let counts = null;
    try { counts = require('./sync-fingerprint').partitionCounts(db, 'main', partition, manifest.format); } catch (_) { counts = null; }
    if (counts) {
      for (const t of tables) {
        const want = manifest.tables && manifest.tables[t] ? Number(manifest.tables[t].rows) || 0 : 0;
        const have = Number(counts[t]) || 0;
        if (have < want) fail(modes.containment, `${t} holds ${have} row(s) after the apply, the team's copy ${want}`, { check: 'rows', table: t, have, want });
      }
    }
  }
  const fp = manifest.fingerprint;
  if (modes.hold !== 'off' && !ctx.isOrg && ctx.clean && fp && typeof fp === 'object' && typeof fp.hold_hash === 'string' && fp.hold_hash) {
    // 1.8.3: version-aware (build.holdMatches): ctx.holdResult is the hash
    // result the apply computed; a bare ctx.hold string compares exactly.
    let local = ctx.holdResult !== undefined ? ctx.holdResult : undefined;
    if (local === undefined) local = typeof ctx.hold === 'string' ? { hold_hash: ctx.hold } : (ctx.hold === undefined ? partitionHoldResult(db, partition, manifest.format) : null);
    if (local && local.hold_hash) {
      const tagged = fp.hold_hash.startsWith(build.HOLD_V2_PREFIX) || fp.hold_hash.startsWith(build.HOLD_V3_PREFIX);
      const bad = tagged ? holdV2Mismatch(local, fp) : (build.holdMatches(local, fp.hold_hash) ? null : '');
      if (bad !== null) fail(modes.hold, `${partition} does not hash to the team's copy after the apply${bad ? ` (${bad})` : ''}`, { check: 'hold', ...(bad ? { table: bad } : {}) });
    }
  }
  return { checked: true, warnings };
}

// fix16 critic N1: the applied org edition's artist list (and the org it came
// from) is kept IN THE DATABASE, on the 'org' edition_reader_state row, under a
// reserved key of as_of_json (nothing else reads that column back). The JSON
// status file is only a cache: losing it, an older app version, or a backup
// restore can never re-admit an artist the team removed.
const TEAM_KEY = '__team';

function parseTeam(asOfJson) {
  let parsed;
  try { parsed = JSON.parse(asOfJson || '{}'); } catch (_) { return null; }
  const t = parsed && parsed[TEAM_KEY];
  if (!t || !Array.isArray(t.artists) || !t.artists.every((a) => typeof a === 'string')) return null;
  return { artists: t.artists.slice(), orgId: typeof t.org_id === 'string' && t.org_id ? t.org_id : null };
}

// A sender's as_of never carries this Mac's local-only reserved keys: the
// parked records (only this Mac writes them, writeParked) and the org record
// (ORG_KEY, only this Mac's apply records it, withOrg). One helper for every
// path that stores a sender's as_of: the org and base artist applies here and
// the service apply (service-edition-apply writeState). Plan A fix wave B1.
function withoutLocalKeys(asOf) {
  if (!asOf || typeof asOf !== 'object' || Array.isArray(asOf)) return {};
  const out = { ...asOf };
  delete out[PARK_KEY];
  delete out[ORG_KEY];
  return out;
}

function asOfWithTeam(asOf, team) {
  const out = { ...(asOf && typeof asOf === 'object' ? asOf : {}) };
  delete out[TEAM_KEY];
  if (team) out[TEAM_KEY] = { artists: team.artists.slice(), org_id: team.orgId || null };
  return JSON.stringify(out);
}

// { artists, orgId } from the applied org edition, or null (none applied yet,
// applied by an app version before this fix, or cleared by an org switch).
// Artist partitions keep the edition's built_at under a reserved key, so a later
// apply can tell whether an incoming edition is newer than this copy (claimMovedRows).
// The hold hash of the rows this apply commits sits beside it (HOLD_KEY): a
// later claim takes rows only from a copy that still matches it (critic H1).
function asOfWithBuilt(asOf, builtAt, hold, format = EDITION_FORMAT) {
  const out = withoutLocalKeys(asOf); // only this Mac writes its parked rows (writeParked) and its org record (withOrg)
  delete out[BUILT_KEY];
  delete out[HOLD_KEY];
  delete out[FMT_KEY];
  if (typeof builtAt === 'string' && builtAt) out[BUILT_KEY] = builtAt;
  if (typeof hold === 'string' && hold) out[HOLD_KEY] = hold;
  if (format === EDITION_FORMAT_SERVICE) out[FMT_KEY] = EDITION_FORMAT_SERVICE;
  return JSON.stringify(out);
}

function readOrgTeam(db) {
  if (!tableExists(db, 'main', 'edition_reader_state')) return null;
  const row = db.prepare("SELECT as_of_json FROM main.edition_reader_state WHERE partition = 'org'").get();
  return row ? parseTeam(row.as_of_json) : null;
}

function writeOrgTeam(db, team) {
  const row = db.prepare("SELECT as_of_json FROM main.edition_reader_state WHERE partition = 'org'").get();
  if (!row) return;
  let asOf = {};
  try { asOf = JSON.parse(row.as_of_json || '{}') || {}; } catch (_) { asOf = {}; }
  db.prepare("UPDATE main.edition_reader_state SET as_of_json = ? WHERE partition = 'org'").run(asOfWithTeam(asOf, team));
}

function sameTeam(a, b) {
  if (!a || !b) return false;
  if ((a.orgId || null) !== (b.orgId || null)) return false;
  const x = [...a.artists].sort();
  const y = [...b.artists].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// One artist partition leaves this Mac: its travelling rows, its collection
// facts and its reader_state row (reader-local rows stay). Inside a transaction.
// FU-APPLY rev 3: a merge takes the artist off the team while its posts move to
// another artist, whose edition may arrive after this. The reader's rows on its
// parents, and its reader-local column values, are parked (remapLocalChildren
// opts.park, parkReaderLocal) instead of left pointing at ids a later edition
// could give to something else. Returns { rows, parked }: the records to keep
// (this partition's own, plus the new ones) for the caller to store.
//
// apply2: opts.fold (c2-M1) is the artist the writer merged this one into,
// from the org edition's merges list: only then may its records fold onto a
// twin (foldTwin). The rows are always parked, never left on ids a later apply
// would treat as dangling (c2-L1, dropArtistPartitions).
function removeArtistPartition(db, p, opts = {}) {
  const accountId = partitionAccountId(p);
  let n = 0;
  const own = db.prepare('SELECT as_of_json FROM main.edition_reader_state WHERE partition = ?').get(p);
  // Task 7 fix round 2 (O1): every record leaving with this row carries the
  // org of this row's data (REC_ORG): the row's own record, else opts.org (the
  // org the caller knows this Mac is on; never passed for a switch).
  const org = rowOrg(p, parseAsOfRow(own)) || (typeof opts.org === 'string' && opts.org ? opts.org : null);
  const parked = tagOrg(parseParked(own && own.as_of_json), org);
  if (accountId) {
    const saved = saveReaderLocal(db, accountId);
    const snap = snapshotLocalLinks(db, accountId);
    n += deleteArtistRows(db, accountId);
    parked.push(...tagOrg(remapLocalChildren(db, snap, accountId, { park: true, fold: foldTarget(opts.fold) }).parkedRecords, org));
    parked.push(...tagOrg(parkReaderLocal(restoreReaderLocal(db, saved)), org));
    if (tableExists(db, 'main', FACTS_TABLE)) db.prepare(`DELETE FROM main.${FACTS_TABLE} WHERE account_id = ?`).run(accountId);
    // PLAN-TEAM-SYNC U4: the artist's service partitions leave with it (their
    // rows went with deleteArtistRows above).
    forgetServicePartitions(db, accountId);
  }
  db.prepare('DELETE FROM main.edition_reader_state WHERE partition = ?').run(p);
  return { rows: n, parked };
}

// The reader_state rows and stored release refs of one artist's service
// partitions. Inside the caller's transaction.
function forgetServicePartitions(db, accountId) {
  const prefix = `artist:${accountId}:`;
  const sql = (t) => `DELETE FROM main.${t} WHERE substr(partition, 1, ${prefix.length}) = ?`;
  db.prepare(sql('edition_reader_state')).run(prefix);
  if (tableExists(db, 'main', 'edition_service_refs')) db.prepare(sql('edition_service_refs')).run(prefix);
}

// fix16 critic N2 / excellence: the reader's own rows (LOCAL_ONLY tables with an
// account_id) that still name an artist whose accounts row is gone. They are
// kept (the owner's words), reported so status can say so, and re-attach if
// the artist comes back.
function keptLocalRows(db, partitions) {
  const ids = [...new Set((partitions || []).map((p) => partitionAccountId(p)).filter(Boolean))];
  if (!ids.length) return {};
  const out = {};
  const hasAccounts = tableExists(db, 'main', 'accounts');
  for (const t of reg.LOCAL_ONLY) {
    if (!tableExists(db, 'main', t)) continue;
    if (!db.prepare(`PRAGMA main.table_info(${t})`).all().some((c) => c.name === 'account_id')) continue;
    const marks = ids.map(() => '?').join(', ');
    const n = Number(db.prepare(`SELECT COUNT(*) AS n FROM main.${t} WHERE account_id IN (${marks})
      ${hasAccounts ? 'AND account_id NOT IN (SELECT id FROM main.accounts)' : ''}`).get(...ids).n);
    if (n) out[t] = n;
  }
  return out;
}

// roles-welcome-r2-6: `extra.localIds` are the artists SQLite still holds that the
// team's list does not name; the roster keeps exactly those (marked local).
async function applySidecars(manifest, opts, extra = {}) {
  const out = { roster: null, settings: null };
  const sc = manifest.sidecars || {};
  if (sc.roster && opts.applyRoster !== false) {
    const fn = typeof opts.applyRoster === 'function' ? opts.applyRoster : require('../../store/accounts-store').applyReaderRoster;
    out.roster = await fn(sc.roster, { localIds: Array.isArray(extra.localIds) ? extra.localIds.slice() : [] });
  }
  if (sc.settings && opts.applySettings !== false) {
    const patch = {};
    for (const k of EDITION_SETTINGS_KEYS) if (Object.hasOwn(sc.settings, k)) patch[k] = sc.settings[k];
    const fn = typeof opts.applySettings === 'function' ? opts.applySettings : require('../../store/settings-store').savePartialSettings;
    out.settings = Object.keys(patch).length ? await fn(patch) : null;
  }
  return out;
}

/**
 * Apply one edition file to the reader database `db` (a node:sqlite handle).
 * opts:
 *   expectedSha256  sha256 of the gzipped file (from the server head row)
 *   readerHead      test seam: the reader's schema head (default: its newest migration)
 *   now             ISO clock for applied_at
 *   force           re-apply even when the same seq + hash is already applied
 *   applyRoster / applySettings   false to skip, or a function to call instead
 *   onBeforeCommit  (db, manifest) called inside the transaction just before COMMIT;
 *                   a throw rolls everything back (an E_EDITION_* code is kept)
 *   clearCollisions the reader chose "Replace this Mac's data with the team's"
 *                   (edition-read-r1-3): local rows outside this partition whose
 *                   key clashes with an incoming row are removed first (the
 *                   caller takes the backup), with their dependent rows
 *   claimMovedRows  the caller checked the edition came from the team's ACTIVE
 *                   writer: rows another applied artist partition still holds
 *                   from an older edition move to this one (merge-move-r2-5;
 *                   see claimMovedRows for the exact rule)
 * Resolves { ok: true, status: 'applied' | 'unchanged', partition, seq, ... } or a
 * typed refusal { ok: false, code, message, ... }. The database is unchanged on refusal.
 */
async function applyEdition(db, filePath, opts = {}) {
  let bytes;
  try { bytes = fs.readFileSync(filePath); } catch (e) { return refusal('E_EDITION_FILE', `cannot read edition: ${e.message}`); }
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (opts.expectedSha256 && opts.expectedSha256 !== sha256) return refusal('E_EDITION_HASH', 'edition file hash does not match', { sha256 });

  let raw;
  try { raw = zlib.gunzipSync(bytes); } catch (e) { return refusal('E_EDITION_FORMAT', `edition is not gzip: ${e.message}`); }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-apply-'));
  const tmpDb = path.join(tmpDir, 'edition.sqlite');
  fs.writeFileSync(tmpDb, raw);

  let attached = false;
  try {
    db.exec(`ATTACH DATABASE ${sqlString(readOnlyUri(tmpDb))} AS ed`);
    attached = true;
    let out = applyAttached(db, opts);
    if (out && typeof out.__orgFinish === 'function') {
      // fix16 edition-read-r1-6 / r2-5: the roster/settings sidecars run after COMMIT,
      // with the edition detached.
      db.exec('DETACH DATABASE ed');
      attached = false;
      out = await out.__orgFinish();
    }
    return out;
  } finally {
    if (attached) { try { db.exec('DETACH DATABASE ed'); } catch (_) { /* ignore */ } }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * The body of applyEdition over an edition already attached as `ed` (verified
 * here). Synchronous apart from the org sidecars, which come back as
 * { __orgFinish: async () => result } for the caller to run after detaching.
 *
 * PLAN-TEAM-SYNC §5.3b (bundle apply): opts.bundle === true runs INSIDE the
 * caller's open transaction (bundle-apply.js, foreign keys already off): a
 * SAVEPOINT instead of BEGIN/COMMIT (a refusal rolls back to it and changes
 * nothing), no foreign_keys pragma, no per-edition foreign_key_check and no
 * service-ref re-ensure (the bundle does both ONCE after its services), and an
 * org edition is refused (a bundle carries artist partitions only).
 */
function applyAttached(db, opts = {}) {
  const bundle = opts.bundle === true;
  let fkWasOn = null;
  {
    let manifest;
    let present;
    try {
      manifest = readManifest(db, opts);
      present = verifyEdition(db, manifest);
    } catch (e) {
      if (e && e.code) return refusal(e.code, e.message);
      return refusal('E_EDITION_FORMAT', `unreadable edition: ${e.message}`);
    }

    const readerHead = opts.readerHead || schemaHead(db, 'main');
    let verdict;
    try { verdict = gapVerdict(readerHead, manifest.writer_head, { writerBreaking: manifest.breaking_migrations }); } catch (e) { return refusal('E_EDITION_COMPAT', e.message, { reason: 'unreadable_head' }); }
    if (!verdict.ok) {
      return refusal('E_EDITION_COMPAT', verdict.reason === 'reader_behind_breaking'
        ? 'Update Fanmetrics to see newer data'
        : 'The publishing Mac needs updating before this data can be shown',
      { reason: verdict.reason, firstBreaking: verdict.firstBreaking, readerHead, writerHead: manifest.writer_head, partition: manifest.partition, seq: manifest.seq });
    }

    const isOrg = manifest.partition === ORG_PARTITION;
    if (bundle && isOrg) return refusal('E_EDITION_BUNDLE_ORG', 'an org edition never travels in a bundle', { partition: manifest.partition, seq: manifest.seq });
    const orgArtists = isOrg ? (Array.isArray(manifest.artists) ? manifest.artists.slice() : []) : undefined;
    // fix16 edition-read-r1-1: an artist the writer no longer lists in its org
    // edition (archived or removed) is never applied, even though its old head
    // is still on the server. opts.allowedArtists = the applied org edition's list.
    if (!isOrg && Array.isArray(opts.allowedArtists) && !opts.allowedArtists.includes(manifest.partition)) {
      return { ok: true, status: 'retired', partition: manifest.partition, seq: manifest.seq, covers: null };
    }

    const prev = readerState(db, manifest.partition);
    if (prev && manifest.seq < prev.applied_seq) {
      return refusal('E_EDITION_STALE', `edition seq ${manifest.seq} is older than applied seq ${prev.applied_seq}`, { partition: manifest.partition });
    }
    // A partition that gave rows to another artist's newer edition (claimMovedRows)
    // is marked 'moved:<hash>': the same edition offered again stays unchanged
    // (re-inserting the moved rows would clash); its own next edition replaces it.
    const sameContent = prev && (prev.content_hash === manifest.content_hash || prev.content_hash === `moved:${manifest.content_hash}`);
    if (!opts.force && prev && prev.applied_seq === manifest.seq && sameContent) {
      let enforced = [];
      let kept = null;
      if (isOrg) {
        // fix16 critic N1: an unchanged org edition still enforces its artist list.
        // A reader that brought a removed artist back under an older app version (or
        // whose team list was never stored) heals here: the list is written to the
        // DB and every applied artist partition it does not name leaves.
        const team = { artists: orgArtists, orgId: opts.orgId || null };
        const stored = parseTeam(prev.as_of_json);
        const storedFits = stored && sameTeam(stored, { artists: orgArtists, orgId: opts.orgId ? opts.orgId : stored.orgId });
        try {
          enforced = dropArtistPartitions(db, { keep: orgArtists, setTeam: storedFits ? undefined : team, org: opts.orgId || null });
        } catch (e) {
          if (/database is (locked|busy)/i.test(String(e && e.message))) {
            return refusal('E_EDITION_BUSY', 'the database is busy; the edition is offered again on the next check', { partition: manifest.partition, seq: manifest.seq });
          }
          return refusal('E_EDITION_APPLY', `team list not enforced: ${e && e.message}`, { partition: manifest.partition, seq: manifest.seq });
        }
        if (enforced.length) kept = keptLocalRows(db, enforced);
      }
      return { ok: true, status: 'unchanged', partition: manifest.partition, seq: manifest.seq, asOf: manifest.as_of, artists: orgArtists, dropped: enforced, keptLocalRows: kept, covers: isOrg ? null : (manifest.covers || {}) };
    }

    // fix16 edition-read-r1-6 / r2-5: the roster/settings sidecars run after COMMIT.
    // Until they succeed the org row carries 'pending:<hash>', so the 'unchanged'
    // short-circuit above never hides a sidecar that failed, was blocked or was
    // cut off by a quit: the next poll re-applies the org edition and retries.
    const sc = isOrg ? (manifest.sidecars || {}) : {};
    const sidecarsDue = isOrg && ((sc.roster && opts.applyRoster !== false)
      || (sc.settings && opts.applySettings !== false && EDITION_SETTINGS_KEYS.some((k) => Object.hasOwn(sc.settings, k))));
    const touched = new Set(present);
    const keepArtists = new Set(isOrg && Array.isArray(manifest.artists) ? manifest.artists : []);
    const dropped = [];
    const counts = { deleted: 0, inserted: 0 };
    let localSaved = [];
    let localSnap = null;
    let localRemap = null;
    let mismatchBefore = 0;
    let localOnlyArtists = null;
    let readerOnly = null;
    let cleared = null;
    let localIds = null;
    let moved = null;
    let copies = null;
    let hold = null;
    const orgParked = []; // FU-APPLY rev 3: records of the artists an org edition drops
    let selfParked = null;
    // PLAN-TEAM-SYNC U4: format-2 base edition (service rows stay; service tables without surrogate).
    const v2Base = !isOrg && manifest.format === EDITION_FORMAT_SERVICE;
    const sf = sfTables(db, manifest, present);
    let refsEnsured = null;
    let svcSnapshot = null;
    let verified = null;

    // Release 18 safety net U4: the caller's shrink check, before anything is
    // written (opts.guard(db, manifest, present, { bundle })). It answers null
    // (go on), { block: true, code?, message?, shrink? } (refused: this
    // partition keeps its data) or { block: false, warning } (go on; the
    // warning rides on the result). A guard that throws without an E_ code
    // never stops an apply (fail open: the guard only warns by default).
    let shrink = null;
    if (typeof opts.guard === 'function') {
      let g = null;
      try { g = opts.guard(db, manifest, present, { bundle }); } catch (e) {
        if (e && typeof e.code === 'string' && /^E_/.test(e.code)) return refusal(e.code, e.message, { partition: manifest.partition, seq: manifest.seq, ...(e.shrink ? { shrink: e.shrink } : {}) });
        g = { block: false, guardError: (e && e.message) || String(e) };
      }
      if (g && g.block === true) {
        return refusal(g.code || 'E_EDITION_SHRINK', g.message || `the team's copy of ${manifest.partition} is much smaller than this Mac's; it was not applied`,
          { partition: manifest.partition, seq: manifest.seq, shrink: g.shrink || g.warning || null });
      }
      if (g && (g.warning || g.guardError)) shrink = g.warning ? g.warning : { guardError: g.guardError };
    }

    if (!bundle) {
      fkWasOn = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys) === 1;
      db.exec('PRAGMA foreign_keys = OFF'); // must be set outside the transaction
    }
    // BEGIN is INSIDE the try: a busy database (another handle holds the write
    // lock) must still reach the finally that turns foreign keys back on.
    let opened = false;
    try {
      db.exec(bundle ? 'SAVEPOINT sa_edition_apply' : 'BEGIN IMMEDIATE');
      opened = true;
      if (isOrg) {
        for (const t of reg.TRAVEL_ORG) {
          if (reg.READER_KEEPS_TABLES.includes(t)) continue;
          if (tableExists(db, 'main', t)) { counts.deleted += Number(db.prepare(`DELETE FROM main.${t}`).run().changes); touched.add(t); }
        }
        // Artist partitions the writer no longer publishes: remove only their rows.
        const keep = keepArtists;
        const merges = orgMerges(sc, keep);
        const applied = db.prepare("SELECT partition FROM main.edition_reader_state WHERE partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%'").all().map((r) => r.partition);
        // PLAN-TEAM-SYNC U4: a service partition whose artist is off the team
        // (applied before that artist's base, or left behind) leaves too.
        for (const r of db.prepare("SELECT partition FROM main.edition_reader_state WHERE partition LIKE 'artist:%:%'").all()) {
          const sp = reg.parseServicePartition(r.partition);
          if (!sp || keep.has(build.artistPartition(sp.accountId)) || applied.includes(build.artistPartition(sp.accountId))) continue;
          counts.deleted += deleteArtistRows(db, sp.accountId, { service: sp.service });
          db.prepare('DELETE FROM main.edition_reader_state WHERE partition = ?').run(r.partition);
          if (tableExists(db, 'main', 'edition_service_refs')) db.prepare('DELETE FROM main.edition_service_refs WHERE partition = ?').run(r.partition);
          for (const t of reg.TRAVEL_ARTIST) touched.add(t);
        }
        for (const p of applied) {
          if (keep.has(p)) continue;
          const gone = removeArtistPartition(db, p, { fold: merges.get(partitionAccountId(p)) || null, org: opts.orgId || null });
          counts.deleted += gone.rows;
          orgParked.push(...gone.parked);
          for (const t of reg.TRAVEL_ARTIST) touched.add(t);
          dropped.push(p);
        }
      } else {
        localSaved = saveReaderLocal(db, partitionAccountId(manifest.partition));
        localSnap = snapshotLocalLinks(db, partitionAccountId(manifest.partition));
        mismatchBefore = postLinkMismatches(db, partitionAccountId(manifest.partition));
        readerOnly = readerOnlyRows(db, partitionAccountId(manifest.partition), present, sf);
        // PLAN-TEAM-SYNC U4: a format-2 base apply never deletes service rows.
        // Review F1: the releases those rows point at, before the base delete.
        if (v2Base && !bundle) svcSnapshot = require('./service-edition-apply').snapshotServiceRefs(db, partitionAccountId(manifest.partition));
        counts.deleted += deleteArtistRows(db, partitionAccountId(manifest.partition), { baseOnly: v2Base });
        for (const t of reg.TRAVEL_ARTIST) touched.add(t);
        // fix16 FU-APPLY (merge-move-r2-5): only for an edition the caller vouches
        // came from the team's active writer (the receiver checks writer_active).
        copies = teamCopies(db, opts);
        if (opts.claimMovedRows) {
          const peers = bundle && opts.bundlePeers instanceof Set ? opts.bundlePeers : null;
          moved = claimMovedRows(db, partitionAccountId(manifest.partition), present, manifest.built_at, localSaved, copies, sf, peers);
        }
      }
      if (opts.clearCollisions) {
        // FU-APPLY rev 2 (critic N1): rows the reset takes from ANOTHER artist's
        // exact team copy get a claim's bookkeeping ('moved:' mark, stored hold
        // hash, movedHolds to the commit hook), so that artist's next edition is
        // not read as this Mac's own change. Owners are read before the delete.
        const fromCopies = isOrg ? null : copiesHoldingClashes(db, present, manifest.partition, copies, sf);
        cleared = clearCollidingRows(db, present.filter((t) => !(isOrg && reg.READER_KEEPS_TABLES.includes(t))), sf);
        for (const t of Object.keys(cleared)) touched.add(t);
        if (fromCopies && Object.keys(fromCopies).length) {
          moved = moved || { partitions: {}, rows: 0, holds: {} };
          markMovedOut(db, moved, fromCopies, copies);
        }
      }
      const inserting = present.filter((t) => !(isOrg && reg.READER_KEEPS_TABLES.includes(t)) && tableExists(db, 'main', t));
      const clash = collisionReport(db, inserting, manifest.partition, copies, sf);
      if (clash) throw editionError('E_EDITION_COLLISION', clash.message, { collision: clash.collision });
      for (const t of inserting) counts.inserted += insertByIntersection(db, t, sf.get(t) || null);
      if (typeof opts._afterInsert === 'function') opts._afterInsert(db, manifest); // test-only seam (tamper)
      // PLAN-TEAM-SYNC §1.4: releases only a teammate's service edition has
      // brought so far come back (or service rows follow a re-keyed release)
      // before anything checks references.
      if (v2Base && !bundle) refsEnsured = require('./service-edition-apply').reEnsureStoredRefs(db, partitionAccountId(manifest.partition), svcSnapshot);
      if (isOrg) {
        sanitizeOrgRows(db);
        // roles-welcome-r2-6 (visibility only): artists this Mac holds that the team's
        // list does not name (a former writer's or a solo Mac's own). Counted, never
        // deleted here; the purge rule belongs to the roster owner.
        if (tableExists(db, 'main', 'accounts')) {
          const team = new Set([...keepArtists].map((p) => partitionAccountId(p)));
          localIds = db.prepare('SELECT id FROM main.accounts').all().map((r) => r.id).filter((id) => !team.has(id));
          localOnlyArtists = localIds.length;
        }
      }
      if (!isOrg) {
        const accountId = partitionAccountId(manifest.partition);
        // FU-APPLY rev 3 (critic3 C3-1): rows that left a copy received from the
        // team (prev) may be moving to another artist: park, never delete.
        const park = !!prev;
        const unmatched = restoreReaderLocal(db, localSaved);
        localRemap = remapLocalChildren(db, localSnap, accountId, { park });
        const mismatchAfter = postLinkMismatches(db, accountId);
        if (mismatchAfter > mismatchBefore) {
          throw editionError('E_EDITION_FK', `edition would re-link ${mismatchAfter - mismatchBefore} of this Mac's own row(s) to a different post`);
        }
        // Parked rows go back only to the SAME parent (id and move identity), so
        // they are settled after the re-link check: a row's own earlier state is
        // never mistaken for a new mis-link.
        const values = park ? parkReaderLocal(unmatched) : [];
        // Task 7 fix round 2 (O1): this partition's records (its earlier ones and
        // those parked now) carry the org of the copy they left.
        const selfOrg = rowOrg(manifest.partition, parseAsOfRow(prev)) || opts.orgId || null;
        const settled = settleParked(db, manifest.partition, tagOrg([...localRemap.parkedRecords, ...values], selfOrg), selfOrg, opts.orgId || null);
        delete localRemap.parkedRecords;
        localRemap.parkedValues = values.length;
        localRemap.relinked = settled.done;
        selfParked = settled.selfList;
        if (tableExists(db, 'main', FACTS_TABLE)) {
          db.prepare(`DELETE FROM main.${FACTS_TABLE} WHERE account_id = ?`).run(accountId);
          if (manifest.collection) {
            const json = readCollectionJson(db);
            let lastRunAt = null;
            try { const d = JSON.parse(json); lastRunAt = d && typeof d.lastRunAt === 'string' ? d.lastRunAt : null; } catch (_) { lastRunAt = null; }
            db.prepare(`INSERT INTO main.${FACTS_TABLE} (account_id, applied_seq, last_run_at, facts_json) VALUES (?, ?, ?, ?)`)
              .run(accountId, manifest.seq, lastRunAt, json);
          }
        }
      }
      const violations = bundle ? [] : fkViolations(db, [...touched].sort());
      if (violations.length) {
        throw editionError('E_EDITION_FK', `edition would leave ${violations.length} broken reference(s)`, { violations: violations.slice(0, 20) });
      }
      const rowCount = Object.values(manifest.tables).reduce((s, t) => s + t.rows, 0);
      let holdResult = null;
      if (!isOrg) { holdResult = partitionHoldResult(db, manifest.partition, manifest.format); hold = holdResult ? holdResult.hold_hash : null; }
      // U3: what is about to commit holds the verified edition (see verifyApplied).
      {
        const re = refsEnsured || {};
        const clean = !(readerOnly && Object.keys(readerOnly).length)
          && !(localRemap && (localRemap.parked || localRemap.parkedValues || localRemap.relinked))
          && !(moved && moved.rows) && !(cleared && Object.keys(cleared).length)
          && !['remapped', 'dropped', 'inserted', 'merged', 'rows', 'dangling', 'danglingDropped'].some((k) => Number(re[k]) > 0);
        verified = verifyApplied(db, manifest, inserting, { isOrg, v2Base, bundle, sf, hold, holdResult, clean, modes: verifyModes(opts) });
      }
      if (moved) {
        for (const p of Object.keys(moved.partitions)) {
          moved.holds[p] = partitionHold(db, p, copies ? copies.formatOf(p) : EDITION_FORMAT);
          storeHold(db, p, moved.holds[p]);
        }
      }
      db.prepare(`INSERT INTO main.edition_reader_state (partition, applied_seq, applied_at, writer_head, as_of_json, content_hash, row_count)
                  VALUES (?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT(partition) DO UPDATE SET applied_seq = excluded.applied_seq, applied_at = excluded.applied_at,
                    writer_head = excluded.writer_head, as_of_json = excluded.as_of_json,
                    content_hash = excluded.content_hash, row_count = excluded.row_count`)
        .run(manifest.partition, manifest.seq, opts.now || new Date().toISOString(), manifest.writer_head,
          withOrg(isOrg ? asOfWithTeam(withoutLocalKeys(manifest.as_of), { artists: orgArtists, orgId: opts.orgId || null }) : asOfWithBuilt(manifest.as_of, manifest.built_at, hold, manifest.format), opts.orgId), sidecarsDue ? `pending:${manifest.content_hash}` : manifest.content_hash, rowCount);
      // FU-APPLY rev 3: this partition's parked rows (kept across its applies),
      // and on an org apply those of the artists it dropped.
      // apply2 (critic M1): an org apply settles them too, so a merge's folded
      // rows reach the twin whichever of the org and the target arrives last.
      if (isOrg) {
        // Task 7 fix round 2 (O1): the org row's earlier records keep the org of the copy they waited on.
        const prevOrg = rowOrg(ORG_PARTITION, parseAsOfRow(prev)) || opts.orgId || null;
        const settled = settleParked(db, manifest.partition, [...tagOrg(parseParked(prev && prev.as_of_json), prevOrg), ...orgParked], undefined, opts.orgId || null);
        writeParked(db, manifest.partition, settled.selfList);
      } else writeParked(db, manifest.partition, selfParked || []);
      // fix16 sync-role C5: the service's per-artist demotion hold (and the
      // receiver's head checks) see the verified manifest; a throw rolls back.
      // FU-APPLY: the third argument carries the hold hash this apply commits for
      // its partition and for each partition a claim took rows from (critic C1).
      // FU-ROLE rev 2 (critic L3): and the rows clearCollisions is about to delete
      // ({ table: count }), so a reset can keep its backup before COMMIT.
      if (typeof opts.onBeforeCommit === 'function') opts.onBeforeCommit(db, manifest, { hold, movedHolds: moved ? { ...moved.holds } : {}, collisions: cleared ? { ...cleared } : {} });
      db.exec(bundle ? 'RELEASE sa_edition_apply' : 'COMMIT');
    } catch (e) {
      if (bundle) {
        if (opened) { try { db.exec('ROLLBACK TO sa_edition_apply'); db.exec('RELEASE sa_edition_apply'); } catch (_) { /* the bundle rolls back */ } }
      } else {
        try { db.exec('ROLLBACK'); } catch (_) { /* already rolled back, or BEGIN never ran */ }
      }
      if (e && /database is (locked|busy)/i.test(String(e.message))) {
        return refusal('E_EDITION_BUSY', 'the database is busy; the edition is offered again on the next check', { partition: manifest.partition, seq: manifest.seq });
      }
      if (e && typeof e.code === 'string' && e.code.startsWith('E_EDITION')) {
        return refusal(e.code, e.message, { violations: e.violations, ...(e.collision ? { collision: e.collision } : {}), ...(e.verify ? { verify: e.verify } : {}), partition: manifest.partition, seq: manifest.seq });
      }
      return refusal('E_EDITION_APPLY', `apply rolled back: ${e && e.message}`, { partition: manifest.partition, seq: manifest.seq });
    } finally {
      if (fkWasOn) db.exec('PRAGMA foreign_keys = ON');
    }

    const finalResult = (sidecars) => {
      const keptRows = dropped.length ? keptLocalRows(db, dropped) : null;
      return { ok: true, status: 'applied', partition: manifest.partition, seq: manifest.seq, format: manifest.format, verify: verified, shrink, refsEnsured, dropped, keptLocalRows: keptRows, counts, localRemap, readerOnly, localOnlyArtists, clearedCollisions: cleared, movedRows: moved && moved.rows ? moved.partitions : null, sidecars, artists: orgArtists, asOf: manifest.as_of, covers: isOrg ? null : (manifest.covers || {}) };
    };
    if (!isOrg) return finalResult(null);
    return { __orgFinish: async () => {
      let sidecars = null;
      let failure = null;
      try {
        sidecars = await applySidecars(manifest, opts, { localIds: localIds || [] });
        if (sidecars.roster && sidecars.roster.ok === false) failure = `roster not saved${sidecars.roster.error ? `: ${sidecars.roster.error}` : ''}`;
        else if (sidecars.settings && (sidecars.settings.success === false || sidecars.settings.ok === false)) failure = `settings not saved${sidecars.settings.message ? `: ${sidecars.settings.message}` : ''}`;
      } catch (e) {
        failure = (e && e.message) || String(e);
      }
      if (failure) {
        return refusal('E_EDITION_SIDECAR', `the team's artist list or settings could not be saved; retried on the next check (${failure})`,
          { partition: manifest.partition, seq: manifest.seq, applied: true, artists: orgArtists, sidecars });
      }
      if (sidecarsDue) {
        db.prepare('UPDATE main.edition_reader_state SET content_hash = ? WHERE partition = ? AND applied_seq = ?')
          .run(manifest.content_hash, manifest.partition, manifest.seq);
      }
      return finalResult(sidecars);
    } };
  }
}

// fix16 edition-read-r2-2 (critic C6): on an org switch the previous org's
// artists are not the new org's, so their applied rows leave with the switch
// instead of waiting for the new org's first org edition. Same removal as an org
// edition dropping an artist (travelling rows only; reader-local rows stay). The
// org's own rows stay until the new org edition replaces them.
// Critic N1: also the enforcement of an unchanged org edition's list.
//   opts.keep     artist partitions to keep (default: none)
//   opts.only     r11: drop ONLY these artist partitions (an artist the server
//                 stopped showing this user); every other partition stays
//   opts.setTeam  undefined = leave the stored team list; null = clear it (org
//                 switch); { artists, orgId } = store it
//   opts.orgSwitch 1.9 task 7: the org this Mac switches to. Every parked
//                 record of another org (recOrg: its own org, set from the
//                 row it was parked from) leaves in this transaction: those
//                 already waiting and those this drop would park. Records of
//                 this org, or with no known org, are kept as before.
//   opts.org      fix round 2: the org this Mac is on, for records parked
//                 from a row with no org record (never with orgSwitch).
// One transaction. Returns the partitions dropped; throws if the database is
// busy (the caller retries).
function dropArtistPartitions(db, opts = {}) {
  if (!tableExists(db, 'main', 'edition_reader_state')) return [];
  const keep = new Set(Array.isArray(opts.keep) ? opts.keep : []);
  const parts = db.prepare("SELECT partition FROM main.edition_reader_state WHERE partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%'").all()
    .map((r) => r.partition).filter((p) => !keep.has(p));
  if (Array.isArray(opts.only)) {
    const only = new Set(opts.only);
    for (let i = parts.length - 1; i >= 0; i -= 1) if (!only.has(parts[i])) parts.splice(i, 1);
  }
  if (!parts.length && opts.setTeam === undefined && opts.orgSwitch === undefined) return [];
  const fkWasOn = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys) === 1;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      // FU-APPLY rev 3: their parked rows wait on the org row. apply2 (critic
      // L1): with no org row they wait on a kept artist's row. apply2 c2-L1:
      // with no row at all the rows are STILL parked (kept, unlinked to a value
      // no real parent holds), never left on their old ids: a later apply that
      // brings a post with that id back treats a row that names a missing parent
      // as dangling and detaches or deletes it (remapLocalChildren), which would
      // lose the reader's analyses and thumbnails. Nothing can hold the records,
      // so they do not re-link on their own; the rows are kept and reported
      // (keptLocalRows: the caller's previousOrg.keptLocalRows).
      // r12 F1: with `only`, any artist partition this call keeps can hold
      // them; with none at all they wait on the reserved PARK_HOST row: parked
      // records are never discarded.
      const dropping = new Set(parts);
      const stillHere = opts.only
        ? db.prepare("SELECT partition FROM main.edition_reader_state WHERE partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%' ORDER BY partition").all()
          .map((r) => r.partition).filter((p) => !dropping.has(p))
        : [];
      const host = db.prepare("SELECT partition FROM main.edition_reader_state WHERE partition = 'org'").get()
        || [...keep, ...stillHere].filter((p) => !dropping.has(p)).map((p) => db.prepare('SELECT partition FROM main.edition_reader_state WHERE partition = ?').get(p)).find(Boolean)
        || null;
      // Task 7: each record carries the org of the row it leaves (fix round 2,
      // removeArtistPartition). On a switch (opts.orgSwitch) a record of
      // another org is not kept; those of the new org, or with no known org, are.
      const parked = [];
      const fallback = opts.orgSwitch === undefined && typeof opts.org === 'string' && opts.org ? opts.org : null;
      for (const p of parts) {
        const recs = removeArtistPartition(db, p, { org: fallback }).parked;
        parked.push(...(opts.orgSwitch !== undefined ? recs.filter((rec) => !otherOrg(recOrg(rec, null), opts.orgSwitch)) : recs));
      }
      if (parked.length) {
        let hostPartition = host ? host.partition : PARK_HOST;
        if (!host) {
          db.prepare(`INSERT OR IGNORE INTO main.edition_reader_state (partition, applied_seq, applied_at, writer_head, as_of_json, content_hash, row_count)
                      VALUES (?, 0, ?, '', '{}', ?, 0)`).run(PARK_HOST, new Date().toISOString(), PARK_HOST);
          hostPartition = PARK_HOST;
        }
        const row = db.prepare('SELECT as_of_json FROM main.edition_reader_state WHERE partition = ?').get(hostPartition);
        // The host's earlier records keep the host's org (they carry it from here on).
        const had = tagOrg(parseParked(row && row.as_of_json), rowOrg(hostPartition, parseAsOfRow(row)));
        if (!writeParked(db, hostPartition, [...had, ...parked])) throw new Error('parked rows could not be kept');
      }
      // task 7: no parked record of another recorded org stays on this Mac.
      if (opts.orgSwitch !== undefined) clearParkedLists(db, opts.orgSwitch);
      if (opts.setTeam === null) {
        // The org row keeps the record of whose rows it still holds when its list
        // is cleared (its own data; parked records carry their own org).
        const orow = db.prepare("SELECT as_of_json FROM main.edition_reader_state WHERE partition = 'org'").get();
        const asOf = orow ? parseAsOfRow(orow) : null;
        const org = asOf ? rowOrg(ORG_PARTITION, asOf) : null;
        if (org && asOf[ORG_KEY] !== org) {
          asOf[ORG_KEY] = org;
          db.prepare("UPDATE main.edition_reader_state SET as_of_json = ? WHERE partition = 'org'").run(JSON.stringify(asOf));
        }
      }
      if (opts.setTeam !== undefined) writeOrgTeam(db, opts.setTeam);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
      throw e;
    }
  } finally {
    if (fkWasOn) db.exec('PRAGMA foreign_keys = ON');
  }
  return parts;
}

module.exports = { applyEdition, applyAttached, deleteArtistRows, dropArtistPartitions, readOrgTeam, keptLocalRows, PARK_HOST, clearParkedFor, recordedOrgs, recordOrgWhereMissing, verifyModes, _internal: { verifyApplied, teamCopies, missingRows, verifyError, clearCollidingRows, fkViolations, readerState, saveReaderLocal, restoreReaderLocal, settleParkedWhere, readParked, withoutLocalKeys, PARK_KEY } };
