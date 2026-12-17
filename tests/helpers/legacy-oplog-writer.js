'use strict';

// tests/helpers/legacy-oplog-writer.js — the RETIRED oplog installer, test-only.
//
// FU-SY-4 deleted electron/mesh/oplog.js, and with it every function that
// WRITES: `ensureOplogTables` and `installOplogTriggers`. FU-SY-6 relocated only
// the read-only half — the trigger generator and classifier — to
// electron/v2/sync/oplog-shape.js, because outbox-preflight has to recognize
// legacy triggers that already exist in real databases. Nothing in the product
// tree can create one any more, and the FU-SY-4 excision gate names both writer
// symbols as forbidden definitions under electron/** and src/**.
//
// tests/** is deliberately outside that gate, and this file is why — the same
// role tests/helpers/legacy-sync-transport.js already plays for the deleted
// snapshot transport. tests/outbox-preflight.test.js needs to MAKE a legacy
// trigger in order to prove the preflight classifies it, and it needs the
// installer's own call order to prove `revalidatePreflightPass` refuses a
// forged, rebound or pull-only pass BEFORE anything is executed.
//
// The two functions are MOVED VERBATIM from the lane's electron/mesh/oplog.js.
// Only the module bindings changed: the table catalog and the trigger generator
// are imported from the relocated oplog-shape module, and the preflight require
// points at its real path. A fixture that installs triggers this test helper
// generated is byte-identical to one a shipped build produced, which is the
// only way the classification tests mean anything.

const {
  LEGACY_SYNC_TABLE_CATALOG,
  OPLOG_TRIGGER_OPS,
  oplogTriggerNameFor,
  triggerSqlForOp,
} = require('../../electron/v2/sync/oplog-shape');

const LEGACY_SYNC_TABLES = Object.freeze(Object.values(LEGACY_SYNC_TABLE_CATALOG));

function qIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function hasTable(db, table) {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name = ?").get(table);
  return !!row;
}

function columnInfo(db, table) {
  return db.prepare(`PRAGMA table_info(${qIdent(table)})`).all();
}

function columnSet(db, table) {
  return new Set(columnInfo(db, table).map((c) => c.name));
}

function ensureOplogTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_oplog (
      id INTEGER PRIMARY KEY,
      table_name TEXT NOT NULL,
      natural_key TEXT NOT NULL,
      op TEXT NOT NULL,
      sync_clock TEXT NOT NULL,
      origin_peer_id TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sync_oplog_clock
      ON sync_oplog (sync_clock, id);
    CREATE INDEX IF NOT EXISTS idx_sync_oplog_table_clock
      ON sync_oplog (table_name, sync_clock);

    CREATE TABLE IF NOT EXISTS sync_watermarks (
      peer_id TEXT NOT NULL,
      table_name TEXT NOT NULL,
      watermark_clock TEXT NOT NULL,
      watermark_token TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (peer_id, table_name)
    );
  `);
}

function materializeStringList(value) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    const length = Math.max(0, Math.floor(Number(value.length)) || 0);
    const out = new Array(length);
    for (let index = 0; index < length; index += 1) out[index] = String(value[index]);
    return Object.freeze(out);
  }
  if (typeof value === 'object' && typeof value[Symbol.iterator] === 'function') {
    return Object.freeze(Array.from(value, (item) => String(item)));
  }
  return Object.freeze([]);
}

function installOplogTriggers(db, options = {}) {
  // SNAPSHOT-ONCE: each input is read exactly once, here, into a plain local.
  // Every line below uses only these locals — never a property of a caller
  // object — so there is no second read for an accessor to rebind.
  //
  // MATERIALIZED (S2-P9 A.1 amendment): `tables` is not merely captured by
  // reference — it is COPIED, element by element, into a frozen plain array of
  // strings RIGHT HERE, before revalidation and before any trigger is created.
  // Capturing the reference left an array whose elements are accessor
  // properties able to run code later, in the window between the authoritative
  // re-evaluation and `CREATE TRIGGER`; and it left the caller free to mutate
  // the array in that same window to change which triggers install. A
  // materialized copy fires each element accessor exactly once, at snapshot
  // time, and later mutation of the caller's array reaches nothing.
  const handle = db;
  const source = options && typeof options === 'object' ? options : {};
  const tables = materializeStringList(source.tables);
  const localPeerIdInput = source.localPeerId;
  const localPeerId = localPeerIdInput === undefined || localPeerIdInput === null
    ? null
    : String(localPeerIdInput);
  const preflight = source.preflight;

  // Required lazily so the preflight module (which reads this file's trigger
  // generator/classification exports) can require this module at load time.
  const { revalidatePreflightPass } = require('../../electron/v2/sync/outbox-preflight');
  revalidatePreflightPass(preflight, { db: handle, requireAdminWriter: true });

  ensureOplogTables(handle);
  const installed = [];
  const tableNames = new Set(tables || LEGACY_SYNC_TABLES.map((entry) => entry.name));
  for (const entry of LEGACY_SYNC_TABLES) {
    if (!tableNames.has(entry.name) || !hasTable(handle, entry.name)) continue;
    const cols = columnSet(handle, entry.name);
    for (const op of OPLOG_TRIGGER_OPS) {
      const sql = triggerSqlForOp(handle, entry, cols, op, localPeerId);
      if (!sql) continue;
      handle.exec(sql);
      installed.push(oplogTriggerNameFor(entry.name, op));
    }
  }
  return installed;
}
module.exports = { ensureOplogTables, installOplogTriggers };
