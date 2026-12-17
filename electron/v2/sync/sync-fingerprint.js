'use strict';

// electron/v2/sync/sync-fingerprint.js — release 18 sync safety net: cheap row
// counts per travelling table for one partition, and a short fingerprint of
// them. The shrink check (shrink-policy.js) compares counts; the cross-check
// compares fingerprints between this Mac and the team copy.
//
// The rows counted are exactly the rows edition-build.js partitionContentHash
// hashes for the same partition and format: org → every row of TRAVEL_ORG;
// artist → the partition rule's rows for the account; format 2 service tables
// → the base rows only (svc IS NULL, baseRowsWhere). Read-only: COUNT(*) only.

const crypto = require('crypto');
const build = require('./edition-build');
const reg = require('./edition-tables');

const { qualifyRule, tableExists, tablesFor, baseRowsWhere, v2Split } = build._internal;

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Row counts per travelling table for one partition.
 * @param {import('node:sqlite').DatabaseSync} db  an open connection
 * @param {string} schema  'main' or an ATTACHed schema name
 * @param {string} partition  'org' | 'artist:<accountId>'
 * @param {1|2} [format]  edition format; defaults to the app's base format
 * @returns {{ [table:string]: number }}  tables absent from the database are left out
 */
function partitionCounts(db, schema, partition, format) {
  const s = schema || 'main';
  if (!SCHEMA_RE.test(s)) throw new TypeError(`bad schema ${s}`);
  const isOrg = partition === build.ORG_PARTITION;
  const accountId = isOrg ? null : build.partitionAccountId(partition);
  if (!isOrg && (!accountId || !build.isBasePartition(partition))) throw new TypeError(`bad partition ${partition}`);
  const fmt = format === 1 || format === 2 ? format : build.buildFormat({});
  const out = {};
  for (const t of tablesFor(partition)) {
    if (!tableExists(db, s, t)) continue;
    let where = '';
    let params = [];
    if (!isOrg) {
      where = v2Split(fmt, partition, t)
        ? baseRowsWhere(t, s)
        : `WHERE rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(t).sql, s)}) WHERE account_id = ?)`;
      params = [accountId];
    }
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${s}.${t} ${where}`).get(...params);
    out[t] = Number(row && row.n) || 0;
  }
  return out;
}

/**
 * A short, order-independent fingerprint of a counts map (16 hex chars of a
 * sha256 over the sorted [table, count] pairs). Equal counts → equal fingerprint.
 * @param {{ [table:string]: number }} counts
 * @param {string} [partition]  mixed in so two partitions never share one
 * @returns {string}
 */
function fingerprintOf(counts, partition) {
  const pairs = Object.keys(counts || {}).sort().map((k) => [k, Number(counts[k]) || 0]);
  return crypto.createHash('sha256').update(JSON.stringify([partition || null, pairs])).digest('hex').slice(0, 16);
}

/** Sum of a counts map. */
function totalRows(counts) {
  return Object.values(counts || {}).reduce((a, v) => a + (Number(v) || 0), 0);
}

module.exports = { partitionCounts, fingerprintOf, totalRows };
