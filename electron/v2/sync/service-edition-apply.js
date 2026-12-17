'use strict';

// PLAN-TEAM-SYNC §5.3 (unit U4): the service edition applier (local only: no
// network, no IPC).
//
// applyServiceEdition(db, filePath, opts) replaces ONE (artist x service)
// partition's rows in ONE transaction, with foreign keys off:
//   1. file sha256 (opts.expectedSha256), gunzip, ATTACH read-only; only the
//      service's tables + _release_refs + manifest may be present; every table
//      re-hashes (surrogate-free) to the manifest; every row's (account_id, svc)
//      is the partition's; every release a row names has a ref;
//   2. gapVerdict(readerHead, writer_head);
//   3. seq: lower -> E_EDITION_STALE; equal seq + equal hash -> unchanged;
//      the device's own edition (opts.selfDeviceId) -> recorded, rows untouched;
//   4. delete only the rows whose rule gives (account_id, svc) = the partition;
//   5. ensure each release ref (§1.4) and insert the rows by column intersection
//      minus the integer surrogate (the receiver assigns rowids; a pitch is
//      named across Macs by its pitch_uid column, migration 091), release ids
//      remapped; a key clash is E_SERVICE_COLLISION (never clearCollidingRows);
//   6. replace the partition's rows in edition_service_refs (LOCAL_ONLY);
//   7. foreign_key_check on the touched tables (E_EDITION_FK);
//   8. edition_reader_state for the partition.
// Base rows, other services and other artists are never named by a statement.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const reg = require('./edition-tables');
const build = require('./edition-build');
const sfh = require('./service-hash');
const svcBuild = require('./service-edition-build');
const { gapVerdict } = require('./migration-compat');
const { normalizeReleaseTitle } = require('../db/helpers/release-title');

const { editionError, readOnlyUri, sqlString, qualifyRule, tableExists, schemaHead } = build._internal;
const { REFS_TABLE, REF_COLUMNS } = svcBuild;
const { partitionWhere, hashRefs, serviceContentHash } = svcBuild._internal;
const REFS_STORE = 'edition_service_refs';

function refusal(code, message, extra) {
  return { ok: false, code, message, ...(extra || {}) };
}

// LOCAL_ONLY (edition-tables): the refs of every applied service edition, by
// LOCAL release id, so a base apply can re-ensure them (§1.4). Created here on
// first use (the scope of this unit is electron/v2/sync; no schema file).
function ensureRefsStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS main.${REFS_STORE} (
    partition     TEXT NOT NULL,
    release_id    TEXT NOT NULL,
    account_id    TEXT NOT NULL,
    canonical_key TEXT NOT NULL,
    json          TEXT NOT NULL,
    PRIMARY KEY (partition, release_id)
  )`);
}

function readManifest(db) {
  if (!tableExists(db, 'ed', build.MANIFEST_TABLE)) throw editionError('E_EDITION_FORMAT', 'edition has no manifest');
  const row = db.prepare(`SELECT json FROM ed.${build.MANIFEST_TABLE}`).get();
  let m;
  try { m = JSON.parse(row && row.json); } catch (_) { throw editionError('E_EDITION_FORMAT', 'manifest is not JSON'); }
  if (!m || m.format !== svcBuild.SERVICE_FORMAT || m.kind !== 'service') throw editionError('E_EDITION_FORMAT', 'not a service edition');
  const sp = reg.parseServicePartition(m.partition);
  if (!sp || sp.service !== m.service) throw editionError('E_EDITION_FORMAT', `bad service partition ${m.partition}`);
  if (!Number.isInteger(m.seq) || m.seq < 1 || m.base_seq !== m.seq - 1) throw editionError('E_EDITION_FORMAT', 'manifest seq/base_seq are malformed');
  if (!m.refs || !Number.isInteger(m.refs.rows) || typeof m.refs.sha256 !== 'string') throw editionError('E_EDITION_FORMAT', 'manifest refs are malformed');
  return { manifest: m, accountId: sp.accountId, service: sp.service };
}

function readRefs(db) {
  return db.prepare(`SELECT ${REF_COLUMNS.join(', ')} FROM ed.${REFS_TABLE} ORDER BY release_id`).all().map((r) => ({ ...r }));
}

function verify(db, manifest, accountId, service) {
  const allowed = new Set(reg.serviceTablesFor(service));
  const present = db.prepare("SELECT name FROM ed.sqlite_master WHERE type = 'table'").all()
    .map((r) => r.name).filter((n) => n !== build.MANIFEST_TABLE && n !== REFS_TABLE);
  for (const t of present) if (!allowed.has(t)) throw editionError('E_EDITION_TABLES', `${t} may not arrive in a ${service} edition`);
  if (!tableExists(db, 'ed', REFS_TABLE)) throw editionError('E_EDITION_TABLES', 'service edition has no release refs');
  const listed = Object.keys(manifest.tables || {});
  if (listed.length !== present.length || listed.some((t) => !present.includes(t))) throw editionError('E_EDITION_HASH', 'edition tables do not match the manifest');
  const tables = {};
  for (const t of present) {
    tables[t] = sfh.hashServiceRows(db, 'ed', t);
    const want = manifest.tables[t];
    if (!want || want.sha256_canonical !== tables[t].sha256_canonical || want.rows !== tables[t].rows) throw editionError('E_EDITION_HASH', `table ${t} does not match its manifest hash`);
  }
  const refs = readRefs(db);
  const rh = hashRefs(refs);
  if (rh.sha256 !== manifest.refs.sha256 || rh.rows !== manifest.refs.rows) throw editionError('E_EDITION_HASH', 'release refs do not match their manifest hash');
  if (serviceContentHash(manifest.partition, tables, rh) !== manifest.content_hash) throw editionError('E_EDITION_HASH', 'edition content hash does not match');
  // Every row belongs to the partition (account AND service).
  for (const t of present) {
    // A parent rule (release_metric_points) resolves its parent through the
    // edition's own refs: the file carries no releases table.
    const rule = qualifyRule(reg.partitionRule(t).svcSql, 'ed').replace(/ed\.releases p ON p\.id = /g, `ed.${REFS_TABLE} p ON p.release_id = `);
    const stray = db.prepare(`SELECT COUNT(*) AS n FROM (${rule}) WHERE account_id IS NOT ? OR svc IS NOT ?`).get(accountId, service).n;
    if (stray) throw editionError('E_EDITION_ROWS', `${t} carries ${stray} row(s) outside ${manifest.partition}`);
  }
  const refIds = new Set();
  for (const r of refs) {
    if (r.account_id !== accountId) throw editionError('E_EDITION_ROWS', `release ref ${r.release_id} belongs to another artist`);
    refIds.add(r.release_id);
  }
  for (const t of present) {
    if (!db.prepare(`PRAGMA ed.table_info(${t})`).all().some((c) => c.name === 'release_id')) continue;
    for (const r of db.prepare(`SELECT DISTINCT release_id AS id FROM ed.${t}`).all()) {
      if (r.id != null && !refIds.has(String(r.id))) throw editionError('E_EDITION_ROWS', `${t} names release ${r.id} without a ref`);
    }
  }
  return { present, refs };
}

// ---- release refs (§1.4) ---------------------------------------------------------
function parsePayload(json) {
  let p = {};
  try { p = JSON.parse(json || '{}') || {}; } catch (_) { p = {}; }
  return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
}

// Set union of the capture-maintained keys. Only an addition writes (sorted
// union), so every Mac converges whatever order editions arrive in; a payload
// that gains nothing stays byte-identical. Returns the new JSON or null.
function unionPayload(localJson, refJson) {
  const local = parsePayload(localJson);
  const inc = parsePayload(refJson);
  let changed = false;
  for (const k of ['titleAliases', 'adamIds']) {
    const have = Array.isArray(local[k]) ? local[k].map((v) => (k === 'adamIds' ? String(v) : v)) : [];
    const add = (Array.isArray(inc[k]) ? inc[k] : []).map((v) => (k === 'adamIds' ? String(v) : v)).filter((v) => typeof v === 'string' && v && !have.includes(v));
    if (add.length) { local[k] = [...new Set([...have, ...add])].sort(); changed = true; }
  }
  if (typeof inc.artworkUrl === 'string' && inc.artworkUrl && (local.artworkUrl == null || local.artworkUrl === '')) { local.artworkUrl = inc.artworkUrl; changed = true; }
  return changed ? JSON.stringify(local) : null;
}

function tombstoned(db, ref, service) {
  if (!tableExists(db, 'main', 'deleted_releases')) return false;
  const keys = [...reg.SERVICE_PLATFORM_KEYS[service], '*'];
  const norm = normalizeReleaseTitle(ref.title || '');
  const marks = keys.map(() => '?').join(', ');
  const byTitle = norm && db.prepare(`SELECT 1 FROM main.deleted_releases WHERE account_id = ? AND normalized_title = ? AND platform_key IN (${marks}) LIMIT 1`).get(ref.account_id, norm, ...keys);
  const byKey = ref.canonical_key && db.prepare(`SELECT 1 FROM main.deleted_releases WHERE account_id = ? AND canonical_key = ? AND platform_key IN (${marks}) LIMIT 1`).get(ref.account_id, ref.canonical_key, ...keys);
  return !!(byTitle || byKey);
}

// One ref: { local } (the release id to use), or { dropped: true }. Throws
// E_SERVICE_REF_CLASH when the sender's id is a different release here.
// Orchestrator ruling (review F3): no cross-kind title matching. A duplicate
// is recoverable through the merge sheet; a wrong merge is not. A ref resolves
// by canonical_key, and, exactly as write-models/releases.js upsertRelease
// does, a TITLE-keyed ref also resolves to the release whose
// payload_json.titleAliases holds its normalized title (an owner merge that
// kept the alias). upc/isrc keys never consult aliases.
function aliasFallback(db, ref) {
  const key = String(ref.canonical_key || '');
  if (!key.startsWith('title:')) return null;
  const norm = key.slice('title:'.length);
  return db.prepare(`SELECT id, payload_json FROM main.releases r WHERE r.account_id = ?
    AND EXISTS (SELECT 1 FROM json_each(json_extract(r.payload_json, '$.titleAliases')) WHERE json_each.value = ?) LIMIT 1`).get(ref.account_id, norm) || null;
}

function ensureRef(db, ref, service, counts) {
  const local = db.prepare('SELECT id, payload_json FROM main.releases WHERE account_id = ? AND canonical_key = ?').get(ref.account_id, ref.canonical_key)
    || (db.prepare('SELECT 1 FROM main.releases WHERE id = ?').get(ref.release_id) ? null : aliasFallback(db, ref));
  if (local) {
    const merged = unionPayload(local.payload_json, ref.refs_payload);
    if (merged != null) { db.prepare('UPDATE main.releases SET payload_json = ? WHERE id = ?').run(merged, local.id); counts.merged += 1; }
    if (local.id !== ref.release_id) counts.remapped += 1;
    return { local: local.id };
  }
  const byId = db.prepare('SELECT account_id, canonical_key FROM main.releases WHERE id = ?').get(ref.release_id);
  if (byId) throw editionError('E_SERVICE_REF_CLASH', `release ${ref.release_id} is a different release on this Mac (${byId.canonical_key})`);
  if (tombstoned(db, ref, service)) { counts.dropped += 1; return { dropped: true }; }
  db.prepare(`INSERT INTO main.releases (id, account_id, persona_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
              VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`)
    .run(ref.release_id, ref.account_id, ref.title, ref.release_type, ref.release_date, ref.canonical_key, ref.refs_payload || '{}',
      ref.created_at || ref.updated_at || '1970-01-01T00:00:00.000Z', ref.updated_at || ref.created_at || '1970-01-01T00:00:00.000Z');
  counts.inserted += 1;
  return { local: ref.release_id };
}

function releaseTables(db, service) {
  return reg.serviceTablesFor(service).filter((t) => tableExists(db, 'main', t)
    && db.prepare(`PRAGMA main.table_info(${t})`).all().some((c) => c.name === 'release_id'));
}

/**
 * §1.4 "Base apply must not break refs": inside a base apply's transaction,
 * after its rows are in and before its foreign_key_check, every stored ref of
 * this artist's service partitions whose release is gone is ensured again:
 *   same name key under another id -> the service rows follow it (re-keyed);
 *   tombstoned by the base edition  -> its service rows and the ref are dropped;
 *   otherwise                       -> the release is inserted again from the ref.
 * A release still present gets the ref's capture keys unioned in.
 * Returns { kept, remapped, dropped, inserted, rows } (rows = service rows dropped).
 */
// review F1: before a base apply deletes this artist's releases, the refs of
// every release a SERVICE row points at, read from the releases rows themselves
// (whatever edition_service_refs holds). { release_id -> ref }.
function snapshotServiceRefs(db, accountId) {
  const out = new Map();
  const sel = db.prepare('SELECT id, account_id, canonical_key, title, release_type, release_date, created_at, updated_at, payload_json FROM main.releases WHERE id = ?');
  for (const svc of reg.SERVICES) {
    for (const t of releaseTables(db, svc)) {
      const rule = qualifyRule(reg.partitionRule(t).svcSql, 'main');
      for (const r of db.prepare(`SELECT DISTINCT release_id AS id FROM main.${t} WHERE release_id IS NOT NULL AND rowid IN (SELECT row_id FROM (${rule}) WHERE account_id = ? AND svc IS NOT NULL)`).all(accountId)) {
        if (out.has(r.id)) continue;
        const rel = sel.get(r.id);
        if (rel && rel.account_id === accountId) {
          out.set(r.id, { release_id: rel.id, account_id: accountId, canonical_key: rel.canonical_key, title: rel.title, release_type: rel.release_type,
            release_date: rel.release_date, created_at: rel.created_at, updated_at: rel.updated_at, refs_payload: svcBuild._internal.refsPayload(rel.payload_json) });
        }
      }
    }
  }
  return out;
}

// Any service row of this artist whose release is gone after the base rows are
// in: ensured from the snapshot (same rules as a stored ref), so service rows
// can never FK-block a base apply. Rows with no snapshot (a release that was
// already missing) are dropped. Returns counts merged into `out`.
function ensureDangling(db, accountId, snapshot, out) {
  for (const svc of reg.SERVICES) {
    for (const t of releaseTables(db, svc)) {
      const rule = qualifyRule(reg.partitionRule(t).svcSql, 'main');
      const inPart = `rowid IN (SELECT row_id FROM (${rule}) WHERE account_id = ? AND svc = ?)`;
      const ids = db.prepare(`SELECT DISTINCT release_id AS id FROM main.${t} WHERE release_id IS NOT NULL AND release_id NOT IN (SELECT id FROM main.releases) AND ${inPart}`).all(accountId, svc).map((r) => r.id);
      for (const id of ids) {
        const ref = snapshot && snapshot.get(id);
        const counts = { merged: 0, remapped: 0, dropped: 0, inserted: 0 };
        const r = ref ? ensureRef(db, ref, svc, counts) : { dropped: true };
        out.merged += counts.merged;
        if (r.dropped) {
          out.rows += Number(db.prepare(`DELETE FROM main.${t} WHERE release_id = ? AND ${inPart}`).run(id, accountId, svc).changes);
          out.danglingDropped += 1;
        } else {
          if (r.local !== id) db.prepare(`UPDATE main.${t} SET release_id = ? WHERE release_id = ? AND ${inPart}`).run(r.local, id, accountId, svc);
          out.dangling += 1;
        }
      }
    }
  }
  return out;
}

function reEnsureStoredRefs(db, accountId, snapshot = null) {
  const out = { kept: 0, remapped: 0, dropped: 0, inserted: 0, merged: 0, rows: 0, dangling: 0, danglingDropped: 0 };
  if (!tableExists(db, 'main', REFS_STORE)) return ensureDangling(db, accountId, snapshot, out);
  const stored = db.prepare(`SELECT partition, release_id, json FROM main.${REFS_STORE} WHERE account_id = ? ORDER BY partition, release_id`).all(accountId);
  for (const s of stored) {
    const sp = reg.parseServicePartition(s.partition);
    if (!sp) continue;
    let ref;
    try { ref = { ...JSON.parse(s.json), release_id: s.release_id, account_id: accountId }; } catch (_) { continue; }
    const byId = db.prepare('SELECT payload_json FROM main.releases WHERE id = ? AND account_id = ?').get(s.release_id, accountId);
    if (byId) {
      const merged = unionPayload(byId.payload_json, ref.refs_payload);
      if (merged != null) { db.prepare('UPDATE main.releases SET payload_json = ? WHERE id = ?').run(merged, s.release_id); out.merged += 1; }
      out.kept += 1;
      continue;
    }
    const counts = { merged: 0, remapped: 0, dropped: 0, inserted: 0 };
    const r = ensureRef(db, ref, sp.service, counts);
    out.merged += counts.merged;
    const tables = releaseTables(db, sp.service);
    if (r.dropped) {
      for (const t of tables) {
        out.rows += Number(db.prepare(`DELETE FROM main.${t} WHERE release_id = ? AND rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(t).svcSql, 'main')}) WHERE account_id = ? AND svc = ?)`)
          .run(s.release_id, accountId, sp.service).changes);
      }
      db.prepare(`DELETE FROM main.${REFS_STORE} WHERE partition = ? AND release_id = ?`).run(s.partition, s.release_id);
      out.dropped += 1;
    } else if (r.local !== s.release_id) {
      for (const t of tables) {
        db.prepare(`UPDATE main.${t} SET release_id = ? WHERE release_id = ? AND rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(t).svcSql, 'main')}) WHERE account_id = ? AND svc = ?)`)
          .run(r.local, s.release_id, accountId, sp.service);
      }
      db.prepare(`DELETE FROM main.${REFS_STORE} WHERE partition = ? AND release_id = ?`).run(s.partition, s.release_id);
      db.prepare(`INSERT OR REPLACE INTO main.${REFS_STORE} (partition, release_id, account_id, canonical_key, json) VALUES (?, ?, ?, ?, ?)`)
        .run(s.partition, r.local, accountId, ref.canonical_key, s.json);
      out.remapped += 1;
    } else out.inserted += 1;
  }
  return ensureDangling(db, accountId, snapshot, out);
}

// Replaces the partition's stored refs; localOf(ref) -> local release id or null (not stored).
function storeRefs(db, partition, accountId, refs, localOf) {
  ensureRefsStore(db);
  db.prepare(`DELETE FROM main.${REFS_STORE} WHERE partition = ?`).run(partition);
  const store = db.prepare(`INSERT OR REPLACE INTO main.${REFS_STORE} (partition, release_id, account_id, canonical_key, json) VALUES (?, ?, ?, ?, ?)`);
  for (const ref of refs) {
    const local = localOf(ref);
    if (!local) continue;
    const { release_id: _id, account_id: _acc, ...rest } = ref;
    store.run(partition, local, accountId, ref.canonical_key, JSON.stringify(rest));
  }
}

// Release 18 safety net U3 (service): every received row is in main after the
// apply, compared on the copied columns minus the surrogate, the columns a
// reader writes itself and release_id (re-keyed to this Mac's release); rows
// dropped for a tombstoned release (`dropped[t]`) are the only ones allowed
// missing, and the partition holds at least the manifest's rows minus those.
function verifyServiceApplied(db, manifest, accountId, service, present, dropped, mode) {
  const warnings = [];
  if (mode === 'off') return { checked: false, warnings };
  for (const t of present) {
    if (!tableExists(db, 'main', t)) continue;
    const skip = new Set(Object.hasOwn(reg.READER_WRITTEN_COLUMNS, t) ? reg.READER_WRITTEN_COLUMNS[t] : []);
    const sf = sfh.sfColumn(db, 'main', t);
    if (sf) skip.add(sf);
    skip.add('release_id');
    const mainCols = new Set(db.prepare(`PRAGMA main.table_info(${t})`).all().map((c) => c.name));
    const cols = db.prepare(`PRAGMA ed.table_info(${t})`).all().map((c) => c.name).filter((c) => mainCols.has(c) && !skip.has(c));
    const allowed = Number(dropped[t]) || 0;
    const inPart = `WHERE rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(t).svcSql, 'main')}) WHERE account_id = ? AND svc = ?)`;
    const problems = [];
    if (cols.length) {
      const list = cols.map((c) => `"${c}"`).join(', ');
      const missing = Number(db.prepare(`SELECT COUNT(*) AS n FROM (SELECT ${list} FROM ed.${t} EXCEPT SELECT ${list} FROM main.${t} ${inPart})`).get(accountId, service).n);
      if (missing > allowed) problems.push({ check: 'containment', table: t, missing, message: `${missing} row(s) of ${t} from the team's copy are not in this Mac's data after the apply` });
    }
    const have = Number(db.prepare(`SELECT COUNT(*) AS n FROM main.${t} ${inPart}`).get(accountId, service).n);
    const want = Math.max(0, (manifest.tables && manifest.tables[t] ? Number(manifest.tables[t].rows) || 0 : 0) - allowed);
    if (have < want) problems.push({ check: 'rows', table: t, have, want, message: `${t} holds ${have} row(s) after the apply, the team's copy ${want}` });
    for (const p of problems) {
      const { message, ...detail } = p;
      if (mode === 'enforce') throw editionError('E_EDITION_VERIFY', message, { verify: { ...detail, mode } });
      warnings.push({ ...detail, mode, message });
    }
  }
  return { checked: true, warnings };
}

function insertRows(db, table, map) {
  const sf = sfh.sfColumn(db, 'main', table);
  const mainCols = new Set(db.prepare(`PRAGMA main.table_info(${table})`).all().map((c) => c.name));
  const cols = db.prepare(`PRAGMA ed.table_info(${table})`).all().map((c) => c.name).filter((c) => mainCols.has(c) && c !== sf);
  if (!cols.length) return { inserted: 0, dropped: 0 };
  const list = cols.map((c) => `"${c}"`).join(', ');
  const ins = db.prepare(`INSERT INTO main.${table} (${list}) VALUES (${cols.map(() => '?').join(', ')})`);
  const ri = cols.indexOf('release_id');
  let inserted = 0;
  let dropped = 0;
  try {
    for (const row of db.prepare(`SELECT ${list} FROM ed.${table} ORDER BY rowid`).iterate()) {
      const vals = cols.map((c) => row[c]);
      if (ri >= 0 && vals[ri] != null) {
        const to = map.get(String(vals[ri]));
        if (to === null) { dropped += 1; continue; }
        vals[ri] = to;
      }
      inserted += Number(ins.run(...vals).changes);
    }
  } catch (e) {
    if (/UNIQUE constraint failed|PRIMARY KEY must be unique/i.test(String(e && e.message))) {
      throw editionError('E_SERVICE_COLLISION', `${table}: a received row clashes with a row this Mac keeps outside the partition (${e.message})`, { table });
    }
    throw e;
  }
  return { inserted, dropped };
}

function readerState(db, partition) {
  return db.prepare('SELECT * FROM main.edition_reader_state WHERE partition = ?').get(partition) || null;
}

function writeState(db, manifest, opts, rowCount) {
  const ea = require('./edition-apply');
  // 1.9 task 7 fix round 2 (O3) and Plan A fix wave B1: which org a
  // reader_state row came from (ORG_KEY) and what is parked on it (PARK_KEY)
  // are this Mac's own records, never a sender's: the same helper the base
  // path's asOfWithBuilt uses strips both from the sender's as_of.
  const asOf = {
    ...ea._internal.withoutLocalKeys(manifest.as_of),
    __sender: manifest.sender_device_id || null, __lease: manifest.lease_id || null, __fence: manifest.fence == null ? null : manifest.fence,
    __built_at: manifest.built_at || null,
  };
  // The row keeps its own parked list exactly as the base path does
  // (writeParked after the upsert): read it as it stands now, after this
  // apply's settleParkedWhere, and carry it over.
  const own = ea._internal.readParked(db).get(manifest.partition);
  if (own && own.length) asOf[ea._internal.PARK_KEY] = own;
  db.prepare(`INSERT INTO main.edition_reader_state (partition, applied_seq, applied_at, writer_head, as_of_json, content_hash, row_count)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(partition) DO UPDATE SET applied_seq = excluded.applied_seq, applied_at = excluded.applied_at,
                writer_head = excluded.writer_head, as_of_json = excluded.as_of_json,
                content_hash = excluded.content_hash, row_count = excluded.row_count`)
    .run(manifest.partition, manifest.seq, opts.now || new Date().toISOString(), manifest.writer_head, JSON.stringify(asOf), manifest.content_hash, rowCount);
}

/**
 * Apply one service edition.
 *   opts.expectedSha256  the head row's file sha256
 *   opts.expectedHead    { seq, lease_id, fence, sender_device_id } of the head row:
 *                        any mismatch -> E_EDITION_HEAD_MISMATCH (§1.7)
 *   opts.selfDeviceId    this device: its own edition is recorded, rows untouched
 *   opts.readerHead, opts.now, opts.force, opts.onBeforeCommit(db, manifest)
 * Resolves { ok: true, status: 'applied' | 'unchanged' | 'self', ... } or a typed
 * refusal; the database is unchanged on refusal.
 */
async function applyServiceEdition(db, filePath, opts = {}) {
  let bytes;
  try { bytes = fs.readFileSync(filePath); } catch (e) { return refusal('E_EDITION_FILE', `cannot read edition: ${e.message}`); }
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (opts.expectedSha256 && opts.expectedSha256 !== sha256) return refusal('E_EDITION_HASH', 'edition file hash does not match', { sha256 });
  let raw;
  try { raw = zlib.gunzipSync(bytes); } catch (e) { return refusal('E_EDITION_FORMAT', `edition is not gzip: ${e.message}`); }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-svc-apply-'));
  const tmpDb = path.join(tmpDir, 'edition.sqlite');
  fs.writeFileSync(tmpDb, raw);
  let attached = false;
  try {
    db.exec(`ATTACH DATABASE ${sqlString(readOnlyUri(tmpDb))} AS ed`);
    attached = true;
    return applyServiceAttached(db, opts);
  } finally {
    if (attached) { try { db.exec('DETACH DATABASE ed'); } catch (_) { /* ignore */ } }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * The body of applyServiceEdition over an edition already attached as `ed`.
 * Synchronous. PLAN-TEAM-SYNC §5.3b: opts.bundle === true runs inside the
 * caller's open transaction (bundle-apply.js, foreign keys already off): a
 * SAVEPOINT instead of BEGIN/COMMIT, and no per-edition foreign_key_check (the
 * bundle re-ensures the stored refs and checks references ONCE after all of
 * its services).
 */
function applyServiceAttached(db, opts = {}) {
  const bundle = opts.bundle === true;
  const BEGIN = bundle ? 'SAVEPOINT sa_service_apply' : 'BEGIN IMMEDIATE';
  const COMMIT = bundle ? 'RELEASE sa_service_apply' : 'COMMIT';
  const rollback = () => {
    if (bundle) { try { db.exec('ROLLBACK TO sa_service_apply'); db.exec('RELEASE sa_service_apply'); } catch (_) { /* the bundle rolls back */ } return; }
    try { db.exec('ROLLBACK'); } catch (_) { /* none open */ }
  };
  {
    let manifest; let accountId; let service; let present; let refs;
    try {
      ({ manifest, accountId, service } = readManifest(db));
      ({ present, refs } = verify(db, manifest, accountId, service));
    } catch (e) {
      if (e && e.code) return refusal(e.code, e.message);
      return refusal('E_EDITION_FORMAT', `unreadable edition: ${e.message}`);
    }
    const head = opts.expectedHead;
    if (head && (head.seq !== manifest.seq || (head.lease_id || null) !== (manifest.lease_id || null)
      || (head.fence == null ? null : Number(head.fence)) !== manifest.fence
      || (head.sender_device_id && head.sender_device_id !== manifest.sender_device_id))) {
      return refusal('E_EDITION_HEAD_MISMATCH', 'the edition does not match its head row', { partition: manifest.partition, seq: manifest.seq });
    }
    const readerHead = opts.readerHead || schemaHead(db, 'main');
    let verdict;
    try { verdict = gapVerdict(readerHead, manifest.writer_head, { writerBreaking: manifest.breaking_migrations }); } catch (e) { return refusal('E_EDITION_COMPAT', e.message, { reason: 'unreadable_head' }); }
    if (!verdict.ok) {
      return refusal('E_EDITION_COMPAT', verdict.reason === 'reader_behind_breaking' ? 'Update Fanmetrics to see newer data' : 'The capturing computer needs updating before this data can be shown',
        { reason: verdict.reason, firstBreaking: verdict.firstBreaking, readerHead, writerHead: manifest.writer_head, partition: manifest.partition, seq: manifest.seq });
    }
    const prev = readerState(db, manifest.partition);
    if (prev && manifest.seq < prev.applied_seq) return refusal('E_EDITION_STALE', `edition seq ${manifest.seq} is older than applied seq ${prev.applied_seq}`, { partition: manifest.partition });
    if (!opts.force && prev && prev.applied_seq === manifest.seq && prev.content_hash === manifest.content_hash) {
      return { ok: true, status: 'unchanged', partition: manifest.partition, seq: manifest.seq };
    }
    const rowCount = Object.values(manifest.tables).reduce((s, t) => s + t.rows, 0);
    // The artist row arrives with its base edition; until then the service
    // edition waits (offered again on the next check), nothing is written.
    if (!opts.selfDeviceId || manifest.sender_device_id !== opts.selfDeviceId) {
      if (!tableExists(db, 'main', 'accounts') || !db.prepare('SELECT 1 FROM main.accounts WHERE id = ?').get(accountId)) {
        return refusal('E_SERVICE_NO_ARTIST', 'this artist has not arrived on this computer yet; the numbers apply after the next team update', { partition: manifest.partition, seq: manifest.seq });
      }
    }
    // §1.9: this device sent it; its rows are already the head's.
    if (opts.selfDeviceId && manifest.sender_device_id === opts.selfDeviceId) {
      // review F1: its refs are stored like a received edition's, so a later base
      // apply re-ensures the releases this device's own rows point at.
      let opened = false;
      try {
        db.exec(BEGIN);
        opened = true;
        storeRefs(db, manifest.partition, accountId, refs, (ref) => {
          if (db.prepare('SELECT 1 FROM main.releases WHERE id = ?').get(ref.release_id)) return ref.release_id;
          const byKey = db.prepare('SELECT id FROM main.releases WHERE account_id = ? AND canonical_key = ?').get(accountId, ref.canonical_key);
          return byKey ? byKey.id : null;
        });
        writeState(db, manifest, opts, rowCount);
        db.exec(COMMIT);
      } catch (e) {
        if (opened || !bundle) rollback();
        if (e && /database is (locked|busy)/i.test(String(e.message))) return refusal('E_EDITION_BUSY', 'the database is busy; the edition is offered again on the next check', { partition: manifest.partition, seq: manifest.seq });
        return refusal('E_EDITION_APPLY', `self record rolled back: ${e && e.message}`, { partition: manifest.partition, seq: manifest.seq });
      }
      return { ok: true, status: 'self', partition: manifest.partition, seq: manifest.seq };
    }

    // Release 18 safety net U4: the caller's shrink check, before BEGIN (see
    // edition-apply applyAttached for the contract).
    let shrink = null;
    if (typeof opts.guard === 'function') {
      let g = null;
      try { g = opts.guard(db, manifest, present, { bundle, service, accountId }); } catch (e) {
        if (e && typeof e.code === 'string' && /^E_/.test(e.code)) return refusal(e.code, e.message, { partition: manifest.partition, seq: manifest.seq, ...(e.shrink ? { shrink: e.shrink } : {}) });
        g = { block: false, guardError: (e && e.message) || String(e) };
      }
      if (g && g.block === true) {
        return refusal(g.code || 'E_EDITION_SHRINK', g.message || `the team's copy of ${manifest.partition} is much smaller than this Mac's; it was not applied`,
          { partition: manifest.partition, seq: manifest.seq, shrink: g.shrink || g.warning || null });
      }
      if (g && (g.warning || g.guardError)) shrink = g.warning ? g.warning : { guardError: g.guardError };
    }
    let verified = null;
    const counts = { deleted: 0, inserted: 0, droppedRows: 0, refs: { merged: 0, remapped: 0, dropped: 0, inserted: 0 } };
    const fkWasOn = !bundle && Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys) === 1;
    if (!bundle) db.exec('PRAGMA foreign_keys = OFF');
    let opened = false;
    try {
      db.exec(BEGIN);
      opened = true;
      if (!tableExists(db, 'main', 'releases')) throw editionError('E_EDITION_APPLY', 'this database has no releases table');
      // Reader-local columns (pitch_status_events seen / acknowledged_at) are
      // this Mac's own: remembered before the swap and put back on the rows
      // that are still there, exactly as a base apply does.
      const ea = require('./edition-apply');
      const svcTables = new Set(reg.serviceTablesFor(service));
      const savedLocal = ea._internal.saveReaderLocal(db, accountId).filter((s) => svcTables.has(s.table));
      counts.deleted = ea.deleteArtistRows(db, accountId, { service });
      const map = new Map();
      for (const ref of refs) {
        const r = ensureRef(db, ref, service, counts.refs);
        map.set(ref.release_id, r.dropped ? null : r.local);
      }
      const droppedBy = {};
      for (const t of present) {
        if (!tableExists(db, 'main', t)) continue;
        const r = insertRows(db, t, map);
        counts.inserted += r.inserted;
        counts.droppedRows += r.dropped;
        if (r.dropped) droppedBy[t] = r.dropped;
      }
      if (typeof opts._afterInsert === 'function') opts._afterInsert(db, manifest); // test-only seam (tamper)
      storeRefs(db, manifest.partition, accountId, refs, (ref) => map.get(ref.release_id) || null);
      if (savedLocal.length) ea._internal.restoreReaderLocal(db, savedLocal);
      // r12 F2: a reader-local value parked when this artist left (a pitch
      // dismissal) goes back as soon as its row arrives here, not only on the
      // artist's next base edition.
      // 1.9 task 7 fix round 3 (R3-1): never a record of another org than this edition's (opts.orgId).
      counts.relinked = ea._internal.settleParkedWhere(db, (rec) => rec.kind === 'cols' && svcTables.has(rec.t), opts.orgId || null);
      const fk = bundle ? [] : require('./edition-apply')._internal.fkViolations(db, [...present, 'releases']);
      if (fk.length) throw editionError('E_EDITION_FK', `edition would leave ${fk.length} broken reference(s)`, { violations: fk.slice(0, 20) });
      verified = verifyServiceApplied(db, manifest, accountId, service, present, droppedBy, require('./edition-apply').verifyModes(opts).containment);
      writeState(db, manifest, opts, rowCount);
      if (typeof opts.onBeforeCommit === 'function') opts.onBeforeCommit(db, manifest);
      db.exec(COMMIT);
    } catch (e) {
      if (opened || !bundle) rollback();
      if (e && /database is (locked|busy)/i.test(String(e.message))) return refusal('E_EDITION_BUSY', 'the database is busy; the edition is offered again on the next check', { partition: manifest.partition, seq: manifest.seq });
      if (e && typeof e.code === 'string' && /^E_(EDITION|SERVICE)_/.test(e.code)) return refusal(e.code, e.message, { violations: e.violations, table: e.table, ...(e.verify ? { verify: e.verify } : {}), partition: manifest.partition, seq: manifest.seq });
      return refusal('E_EDITION_APPLY', `apply rolled back: ${e && e.message}`, { partition: manifest.partition, seq: manifest.seq });
    } finally {
      if (fkWasOn) db.exec('PRAGMA foreign_keys = ON');
    }
    return { ok: true, status: 'applied', partition: manifest.partition, seq: manifest.seq, service, accountId, counts, verify: verified, shrink, refs: refs.map((r) => r.release_id) };
  }
}

module.exports = { applyServiceEdition, applyServiceAttached, reEnsureStoredRefs, snapshotServiceRefs, REFS_STORE, _internal: { verifyServiceApplied, unionPayload, ensureRef, tombstoned, aliasFallback, writeState } };
