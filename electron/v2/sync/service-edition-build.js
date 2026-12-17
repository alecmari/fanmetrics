'use strict';

// PLAN-TEAM-SYNC §5.3 (unit U4): the service edition builder (local only: no
// network, no IPC, never writes the live DB).
//
// buildServiceEdition copies the service-owned rows of one (artist x service)
// partition, 'artist:<id>:<service>', into a fresh temp SQLite file:
//   - only the service's tables (edition-tables serviceTablesFor), only the rows
//     whose svc rule gives (account_id, svc) = the partition;
//   - WITHOUT the integer surrogate id (service-hash), inserted and hashed in
//     natural-key order, so the same rows hash the same on every Mac;
//   - a `_release_refs` side table with one row per release the rows point at
//     (§1.4: releases stay base-owned; the receiver ensures them by name key);
//   - a format-2 manifest, kind 'service', with the §1.7 sender fields.
// The source is ATTACHed read-only. Signing and upload are the publisher's (U6).

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const reg = require('./edition-tables');
const build = require('./edition-build');
const sfh = require('./service-hash');

const { editionError, readOnlyUri, sqlString, qualifyRule, tableExists, schemaHead, computeAsOf } = build._internal;

const SERVICE_FORMAT = build.EDITION_FORMAT_SERVICE;
const REFS_TABLE = '_release_refs';
const REF_COLUMNS = Object.freeze(['release_id', 'account_id', 'canonical_key', 'title', 'release_type', 'release_date', 'created_at', 'updated_at', 'refs_payload']);
// Payload keys captures maintain on a release (releases.js addReleaseTitleAliases,
// addReleaseAdamIds, setReleaseArtwork). Nothing else of the payload travels.
const REF_PAYLOAD_KEYS = Object.freeze(['titleAliases', 'adamIds', 'artworkUrl']);

function refsPayload(payloadJson) {
  let p = {};
  try { p = JSON.parse(payloadJson || '{}') || {}; } catch (_) { p = {}; }
  const out = {};
  if (Array.isArray(p.titleAliases)) out.titleAliases = p.titleAliases.filter((a) => typeof a === 'string');
  if (Array.isArray(p.adamIds)) out.adamIds = p.adamIds.filter((a) => a != null).map(String);
  if (typeof p.artworkUrl === 'string' && p.artworkUrl) out.artworkUrl = p.artworkUrl;
  return JSON.stringify(out);
}

// WHERE clause selecting one partition's rows of `table` in `schema`.
function partitionWhere(table, schema) {
  return `WHERE rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(table).svcSql, schema)}) WHERE account_id = ? AND svc = ?)`;
}

function localServiceHead(db, partition) {
  let head = 0;
  for (const t of ['edition_reader_state', 'edition_writer_state']) {
    if (!tableExists(db, 'src', t)) continue;
    const col = t === 'edition_reader_state' ? 'applied_seq' : 'seq';
    const r = db.prepare(`SELECT ${col} AS s FROM src.${t} WHERE partition = ?`).get(partition);
    if (r && Number(r.s) > head) head = Number(r.s);
  }
  return head;
}

function hasColumn(db, schema, table, col) {
  return db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().some((c) => c.name === col);
}

// The refs of every release the partition's rows point at, sorted by id.
function collectRefs(db, schema, tables, accountId, service) {
  const ids = new Set();
  for (const t of tables) {
    if (!hasColumn(db, schema, t, 'release_id')) continue;
    for (const r of db.prepare(`SELECT DISTINCT release_id AS id FROM ${schema}.${t} ${partitionWhere(t, schema)}`).all(accountId, service)) {
      if (r.id != null) ids.add(String(r.id));
    }
  }
  const sel = db.prepare(`SELECT id, account_id, canonical_key, title, release_type, release_date, created_at, updated_at, payload_json FROM ${schema}.releases WHERE id = ?`);
  const out = [];
  for (const id of [...ids].sort()) {
    const r = sel.get(id);
    if (!r) throw editionError('E_SERVICE_REF_MISSING', `a ${service} row points at release ${id}, which is not in this database`);
    if (r.account_id !== accountId) throw editionError('E_SERVICE_REF_ACCOUNT', `release ${id} belongs to another artist`);
    out.push({
      release_id: r.id, account_id: r.account_id, canonical_key: r.canonical_key, title: r.title,
      release_type: r.release_type == null ? null : r.release_type, release_date: r.release_date == null ? null : r.release_date,
      created_at: r.created_at, updated_at: r.updated_at, refs_payload: refsPayload(r.payload_json),
    });
  }
  return out;
}

// sha256 over ref rows in release_id order (the applier re-hashes the table the same way).
function hashRefs(rows) {
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify(REF_COLUMNS) + '\n');
  const sorted = rows.slice().sort((a, b) => (a.release_id < b.release_id ? -1 : a.release_id > b.release_id ? 1 : 0));
  for (const r of sorted) h.update(JSON.stringify(REF_COLUMNS.map((c) => (r[c] === undefined ? null : r[c]))) + '\n');
  return { rows: sorted.length, sha256: h.digest('hex') };
}

function serviceContentHash(partition, tables, refs) {
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify({ format: SERVICE_FORMAT, kind: 'service', partition }));
  for (const name of Object.keys(tables).sort()) h.update(`\n${name}:${tables[name].sha256_canonical}:${tables[name].rows}`);
  h.update(`\n${REFS_TABLE}:${refs.sha256}:${refs.rows}`);
  return h.digest('hex');
}

/**
 * The partition's canonical hash as `db` holds it now (schema default 'main'):
 * the same table hashes, refs hash and content_hash a build from this database
 * would write. Used by tests and by the receiver's catch-up check.
 *   { partition, content_hash, tables, refs }
 */
function servicePartitionHash(db, accountId, service, schema = 'main') {
  const partition = reg.servicePartition(accountId, service);
  const tables = {};
  const present = reg.serviceTablesFor(service).filter((t) => tableExists(db, schema, t));
  for (const t of present) tables[t] = sfh.hashServiceRows(db, schema, t, partitionWhere(t, schema), [accountId, service]);
  const refs = hashRefs(collectRefs(db, schema, present, accountId, service));
  return { partition, content_hash: serviceContentHash(partition, tables, refs), tables, refs };
}

/**
 * Build one service partition's edition.
 *   sourceDbPath    the sender's database (opened read-only)
 *   accountId, service
 *   seq, baseSeq    the commit's seq and the head it builds on (seq = baseSeq + 1)
 *   lease           { leaseId, fence } of the live lease (manifest only)
 *   senderDeviceId  this device (manifest only; the signature is the publisher's)
 *   outDir, now, writerHead (test seam), maxBytes, breakingMigrations (test seam)
 * Returns { partition, seq, filePath, sha256, sizeBytes, manifest }.
 */
function buildServiceEdition(opts) {
  const o = opts || {};
  const { sourceDbPath, accountId, service, outDir } = o;
  if (!sourceDbPath || !fs.existsSync(sourceDbPath)) throw editionError('E_EDITION_SOURCE', 'source database not found');
  if (!outDir) throw editionError('E_EDITION_ARGS', 'outDir is required');
  if (typeof accountId !== 'string' || !accountId || accountId.includes(':')) throw editionError('E_EDITION_ARGS', 'accountId is required');
  if (!reg.SERVICES.includes(service)) throw editionError('E_EDITION_ARGS', `unknown service ${service}`);
  if (!Number.isInteger(o.seq) || o.seq < 1) throw editionError('E_EDITION_ARGS', 'seq must be a positive integer');
  const baseSeq = o.baseSeq === undefined ? o.seq - 1 : o.baseSeq;
  if (!Number.isInteger(baseSeq) || baseSeq !== o.seq - 1) throw editionError('E_EDITION_ARGS', 'seq must be baseSeq + 1');
  const lease = o.lease || {};
  const maxBytes = Number.isFinite(o.maxBytes) ? o.maxBytes : build.MAX_EDITION_BYTES;
  const partition = reg.servicePartition(accountId, service);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-svc-edition-'));
  const tmpDb = path.join(tmpDir, 'edition.sqlite');
  let db = null;
  try {
    db = new DatabaseSync(tmpDb);
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('PRAGMA journal_mode = OFF');
    db.exec('PRAGMA synchronous = OFF');
    db.exec(`ATTACH DATABASE ${sqlString(readOnlyUri(sourceDbPath))} AS src`);
    const writerHead = o.writerHead || schemaHead(db, 'src');
    if (!writerHead) throw editionError('E_EDITION_SOURCE', 'source database has no schema head');
    // Review F2: a sender builds only on the head it holds. The local head is the
    // newest seq this Mac applied (or recorded as its own) for the partition; 0
    // when it never had one.
    const localHead = localServiceHead(db, partition);
    if (baseSeq !== localHead) {
      throw editionError('E_SERVICE_NOT_CAUGHT_UP', `${partition}: building on seq ${baseSeq}, but this computer holds seq ${localHead}; catch up first`, { localHead, baseSeq });
    }

    const present = reg.serviceTablesFor(service).filter((t) => tableExists(db, 'src', t));
    const refs = collectRefs(db, 'src', present, accountId, service);
    db.exec('BEGIN');
    for (const t of present) {
      const ddl = db.prepare("SELECT sql FROM src.sqlite_master WHERE type = 'table' AND name = ?").get(t).sql;
      db.exec(ddl);
      const { cols } = sfh.sfColumns(db, 'src', t);
      const list = cols.map((c) => `"${c}"`).join(', ');
      db.prepare(`INSERT INTO main.${t} (${list}) SELECT ${list} FROM src.${t} ${partitionWhere(t, 'src')} ORDER BY ${sfh.copyOrderSql(db, 'src', t)}`).run(accountId, service);
    }
    db.exec(`CREATE TABLE main.${REFS_TABLE} (${REF_COLUMNS.map((c) => `${c} TEXT${['release_id', 'account_id', 'canonical_key', 'title', 'refs_payload'].includes(c) ? ' NOT NULL' : ''}`).join(', ')}, PRIMARY KEY (release_id))`);
    const ins = db.prepare(`INSERT INTO main.${REFS_TABLE} (${REF_COLUMNS.join(', ')}) VALUES (${REF_COLUMNS.map(() => '?').join(', ')})`);
    for (const r of refs) ins.run(...REF_COLUMNS.map((c) => r[c]));
    db.exec('COMMIT');

    const tables = {};
    for (const t of present) tables[t] = sfh.hashServiceRows(db, 'main', t);
    const refsHash = hashRefs(refs);
    const content = serviceContentHash(partition, tables, refsHash);
    const manifest = {
      format: SERVICE_FORMAT,
      kind: 'service',
      partition,
      service,
      seq: o.seq,
      base_seq: baseSeq,
      lease_id: typeof lease.leaseId === 'string' ? lease.leaseId : null,
      fence: Number.isInteger(lease.fence) ? lease.fence : null,
      sender_device_id: typeof o.senderDeviceId === 'string' ? o.senderDeviceId : null,
      writer_head: writerHead,
      built_at: o.now || new Date().toISOString(),
      as_of: computeAsOf(db, 'main', present),
      tables,
      refs: refsHash,
      content_hash: content,
      ...(o.breakingMigrations === null ? {} : { breaking_migrations: Array.isArray(o.breakingMigrations) ? o.breakingMigrations.map(String) : build.breakingMigrations() }),
      // U3: signed, never part of content_hash. A service table has no
      // reader-written column, so its hold hash is its canonical hash and the
      // partition's is the content hash; the release refs ride as one more table.
      fingerprint: build.manifestFingerprint(content, {
        ...Object.fromEntries(Object.entries(tables).map(([t, v]) => [t, { rows: v.rows, sha256_hold: v.sha256_canonical }])),
        [REFS_TABLE]: { rows: refsHash.rows, sha256_hold: refsHash.sha256 },
      }, o.appVersion, o.shrinkAck),
    };
    db.exec(`CREATE TABLE main.${build.MANIFEST_TABLE} (json TEXT NOT NULL)`);
    db.prepare(`INSERT INTO main.${build.MANIFEST_TABLE} (json) VALUES (?)`).run(JSON.stringify(manifest));

    const allowed = new Set([...reg.serviceTablesFor(service), REFS_TABLE, build.MANIFEST_TABLE]);
    for (const { name } of db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table'").all()) {
      if (!allowed.has(name)) throw editionError('E_EDITION_LOCAL_TABLE', `${name} is not allowed in a service edition`);
    }
    db.exec('DETACH DATABASE src');
    db.close();
    db = null;

    const gz = zlib.gzipSync(fs.readFileSync(tmpDb), { level: 9 });
    if (gz.length > maxBytes) throw editionError('E_EDITION_TOO_LARGE', `edition ${partition} is ${gz.length} bytes, over the ${maxBytes}-byte limit`, { sizeBytes: gz.length });
    fs.mkdirSync(outDir, { recursive: true });
    const filePath = path.join(outDir, `${partition.replace(/[^A-Za-z0-9_-]/g, '_')}.${o.seq}.sqlite.gz`);
    fs.writeFileSync(filePath, gz);
    return { partition, seq: o.seq, filePath, sha256: crypto.createHash('sha256').update(gz).digest('hex'), sizeBytes: gz.length, manifest };
  } finally {
    if (db) { try { db.exec('ROLLBACK'); } catch (_) { /* none open */ } try { db.close(); } catch (_) { /* ignore */ } }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = {
  SERVICE_FORMAT,
  REFS_TABLE,
  REF_COLUMNS,
  REF_PAYLOAD_KEYS,
  buildServiceEdition,
  servicePartitionHash,
  _internal: { partitionWhere, collectRefs, hashRefs, serviceContentHash, refsPayload },
};
