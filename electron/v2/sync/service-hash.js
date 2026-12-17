'use strict';

// PLAN-TEAM-SYNC §1.5 (unit U4): surrogate-free hashing of service tables.
//
// Service tables carry INTEGER surrogate ids that each Mac assigns itself, so
// in format 2 they travel WITHOUT that column and are hashed in natural-key
// order (then every other column, so the order is total) with it left out.
// The same rows therefore hash the same on every Mac whatever rowids they got.
// Local only: no network, no IPC, never writes.

const crypto = require('crypto');
const reg = require('./edition-tables');

function canonicalValue(v) {
  if (v instanceof Uint8Array) return { $b64: Buffer.from(v).toString('base64') };
  if (typeof v === 'bigint') return { $int: v.toString() };
  return v;
}

// The table's INTEGER PRIMARY KEY column (a rowid alias), or null.
function surrogateColumn(db, schema, table) {
  const pk = db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().filter((c) => c.pk > 0);
  if (pk.length !== 1 || !/^INTEGER$/i.test(String(pk[0].type || '').trim())) return null;
  return pk[0].name;
}

// The surrogate a format-2 edition leaves out: only service tables have one.
function sfColumn(db, schema, table) {
  return reg.isServiceTable(table) ? surrogateColumn(db, schema, table) : null;
}

// Columns hashed and copied (surrogate left out) and their total order.
function sfColumns(db, schema, table) {
  const sf = sfColumn(db, schema, table);
  const cols = db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().map((c) => c.name).filter((c) => c !== sf);
  const nk = (reg.naturalKey(table) || []).filter((c) => cols.includes(c));
  const order = [...nk, ...cols.filter((c) => !nk.includes(c))];
  return { sf, cols, order };
}

function orderBySql(order) {
  return order.map((c) => `"${c}"`).join(', ');
}

// The order rows are COPIED in: the sender's own surrogate order, so the
// receiver (which inserts in file order) assigns rowids in the same relative
// order and a read model that breaks ties by rowid lists them as the sender
// does. Hashing never depends on it (hashServiceRows orders by natural key).
function copyOrderSql(db, schema, table) {
  const { sf, order } = sfColumns(db, schema, table);
  return sf ? `"${sf}"` : orderBySql(order);
}

// { rows, sha256_canonical } over the rows `where` selects, surrogate left out.
// `hold` (optional) also returns the hold hash shape edition-build uses (no
// reader-written column lives in a service table, so it is the same digest).
function hashServiceRows(db, schema, table, where = '', params = []) {
  const { cols, order } = sfColumns(db, schema, table);
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify(cols) + '\n');
  let rows = 0;
  const list = cols.map((c) => `"${c}"`).join(', ');
  const stmt = db.prepare(`SELECT ${list} FROM ${schema}.${table} ${where} ORDER BY ${orderBySql(order)}`);
  for (const row of stmt.iterate(...params)) {
    rows += 1;
    h.update(JSON.stringify(cols.map((c) => canonicalValue(row[c]))) + '\n');
  }
  return { rows, sha256_canonical: h.digest('hex') };
}

module.exports = { canonicalValue, surrogateColumn, sfColumn, sfColumns, orderBySql, copyOrderSql, hashServiceRows };
