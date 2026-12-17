#!/usr/bin/env node
'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// Apple key census (1.9 Plan E, Task 12 Step 1). READ-ONLY.
//
// Storage keeps Apple rows under two keys: `applemusic` (release tables) and
// `apple` (account-level readings). Task 12 would fold `apple` (and `apple_N`)
// into `applemusic` (and `applemusic_N`). Before that migration may be built,
// this census says, per table that has a `platform_key` or `service` column:
//   - how many rows sit under `apple` / `apple_N`,
//   - how many sit under `applemusic` / `applemusic_N`,
//   - how many `apple` rows would meet an `applemusic` row on one of the
//     table's UNIQUE keys after the rename (a "pair"),
//   - how many of those pairs disagree on a column where both rows are
//     non-null, with the count per column.
//
// Tables and UNIQUE keys are discovered from the schema (sqlite_master,
// PRAGMA table_info / index_list / index_info); nothing is hard-coded.
//
// It prints counts and column names only: never a row value, an account name
// or a handle.
//
// It writes nothing anywhere. The file is opened with node:sqlite's readOnly
// option AND the URI `immutable=1` flag, so SQLite creates no -wal/-shm beside
// it. Because `immutable` would skip a write-ahead log, a path with a
// non-empty `-wal` beside it is refused (checkpoint a copy first). A path in a
// live Fanmetrics profile is refused outright.
//
// Usage:
//   node scripts/r19-e-apple-key-census.js <path to a COPY of the database> [--json]
//
// Exit codes: 0 census printed · 1 refused or failed · 2 bad usage.
// ---------------------------------------------------------------------------

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const { liveProfileFor } = require('./lib/safe-db-open.cjs');

const KEY_COLUMNS = ['platform_key', 'service'];

// `apple` or `apple_<digits>`; `applemusic` or `applemusic_<digits>`.
const APPLE_WHERE = (col) => `(${col} = 'apple' OR ${col} GLOB 'apple_[0-9]*')`;
const APPLEMUSIC_WHERE = (col) => `(${col} = 'applemusic' OR ${col} GLOB 'applemusic_[0-9]*')`;
// Same family, any letter case, not already lower-case (would fold too).
const OTHER_CASE_WHERE = (col) => `(${col} <> lower(${col}) AND (`
  + `lower(${col}) = 'apple' OR lower(${col}) GLOB 'apple_[0-9]*' OR `
  + `lower(${col}) = 'applemusic' OR lower(${col}) GLOB 'applemusic_[0-9]*'))`;

function q(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function openReadOnly(dbPath) {
  if (!dbPath) throw new Error('No database path given.');
  const resolved = path.resolve(dbPath);
  if (liveProfileFor(resolved)) {
    throw new Error(`Refusing ${resolved}: it is inside a live Fanmetrics profile. Run the census on a copy.`);
  }
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (_) {
    throw new Error(`Refusing ${resolved}: the file cannot be read.`);
  }
  if (!stat.isFile()) throw new Error(`Refusing ${resolved}: it is not a file.`);
  try {
    fs.accessSync(resolved, fs.constants.R_OK);
  } catch (_) {
    throw new Error(`Refusing ${resolved}: the file cannot be read.`);
  }
  let walSize = 0;
  try { walSize = fs.statSync(`${resolved}-wal`).size; } catch (_) { walSize = 0; }
  if (walSize > 0) {
    throw new Error(
      `Refusing ${resolved}: a write-ahead log (-wal) with unsaved pages sits beside it, `
      + 'and reading it would need a write. Checkpoint a copy first and run the census on that.',
    );
  }
  let db;
  try {
    db = new DatabaseSync(`${pathToFileURL(resolved).href}?mode=ro&immutable=1`, { readOnly: true });
    db.prepare('SELECT count(*) AS n FROM sqlite_master').get();
  } catch (err) {
    if (db) { try { db.close(); } catch (_) { /* ignore */ } }
    throw new Error(`Refusing ${resolved}: it cannot be opened read-only as a SQLite database (${err.message}).`);
  }
  return db;
}

function tablesWithKeyColumn(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all();
  const found = [];
  for (const { name } of tables) {
    const columns = db.prepare(`PRAGMA table_info(${q(name)})`).all();
    for (const keyColumn of KEY_COLUMNS) {
      if (columns.some((c) => c.name === keyColumn)) found.push({ table: name, keyColumn, columns });
    }
  }
  return found;
}

/** UNIQUE indexes (incl. PRIMARY KEY / UNIQUE constraints) that contain the key column. */
function uniqueKeysWith(db, table, keyColumn) {
  const keys = [];
  for (const idx of db.prepare(`PRAGMA index_list(${q(table)})`).all()) {
    if (!idx.unique) continue;
    const cols = db.prepare(`PRAGMA index_info(${q(idx.name)})`).all()
      .sort((a, b) => a.seqno - b.seqno);
    if (cols.some((c) => c.name == null)) {
      if (cols.some((c) => c.name === keyColumn)) {
        keys.push({ name: idx.name, columns: cols.map((c) => (c.name == null ? '(expression)' : c.name)), partial: !!idx.partial, skipped: 'expression index' });
      }
      continue;
    }
    const names = cols.map((c) => c.name);
    if (!names.includes(keyColumn)) continue;
    keys.push({ name: idx.name, origin: idx.origin, columns: names, partial: !!idx.partial });
  }
  return keys;
}

/** Surrogate primary key columns (a PK that does not hold the key column): always differ, not a fact. */
function surrogateColumns(columns, keyColumn) {
  const pk = columns.filter((c) => c.pk > 0).map((c) => c.name);
  return pk.includes(keyColumn) ? [] : pk;
}

function count(db, sql) {
  return Number(db.prepare(sql).get().n);
}

function censusTable(db, { table, keyColumn, columns }) {
  const t = q(table);
  const k = q(keyColumn);
  const out = {
    table,
    keyColumn,
    apple: count(db, `SELECT count(*) AS n FROM ${t} WHERE ${k} = 'apple'`),
    appleNumbered: count(db, `SELECT count(*) AS n FROM ${t} WHERE ${k} GLOB 'apple_[0-9]*'`),
    applemusic: count(db, `SELECT count(*) AS n FROM ${t} WHERE ${k} = 'applemusic'`),
    applemusicNumbered: count(db, `SELECT count(*) AS n FROM ${t} WHERE ${k} GLOB 'applemusic_[0-9]*'`),
    otherCase: count(db, `SELECT count(*) AS n FROM ${t} WHERE ${OTHER_CASE_WHERE(k)}`),
    uniqueKeys: [],
  };

  const surrogate = surrogateColumns(columns, keyColumn);
  for (const key of uniqueKeysWith(db, table, keyColumn)) {
    const entry = {
      index: key.name,
      columns: key.columns,
      partial: key.partial,
      pairs: null,
      disagreeingPairs: null,
      disagreeByColumn: {},
      comparedColumns: [],
      ignoredColumns: surrogate,
    };
    if (key.skipped) {
      entry.skipped = key.skipped;
      out.uniqueKeys.push(entry);
      continue;
    }
    if (out.apple + out.appleNumbered === 0 || out.applemusic + out.applemusicNumbered === 0) {
      entry.pairs = 0;
      entry.disagreeingPairs = 0;
      out.uniqueKeys.push(entry);
      continue;
    }
    // The rename maps apple -> applemusic and apple_N -> applemusic_N.
    const on = key.columns.map((c) => (c === keyColumn
      ? `m.${k} = 'applemusic' || substr(a.${k}, 6)`
      : `m.${q(c)} = a.${q(c)}`)).join(' AND ');
    const from = `FROM ${t} AS a JOIN ${t} AS m ON ${on} `
      + `WHERE ${APPLE_WHERE(`a.${k}`)} AND ${APPLEMUSIC_WHERE(`m.${k}`)}`;

    const compared = columns.map((c) => c.name)
      .filter((c) => c !== keyColumn && !key.columns.includes(c) && !surrogate.includes(c));
    entry.comparedColumns = compared;
    const differs = (c) => `(a.${q(c)} IS NOT NULL AND m.${q(c)} IS NOT NULL AND a.${q(c)} IS NOT m.${q(c)})`;
    const selects = ['count(*) AS pairs'];
    selects.push(compared.length
      ? `coalesce(sum(CASE WHEN ${compared.map(differs).join(' OR ')} THEN 1 ELSE 0 END), 0) AS disagreeing`
      : '0 AS disagreeing');
    compared.forEach((c, i) => {
      selects.push(`coalesce(sum(CASE WHEN ${differs(c)} THEN 1 ELSE 0 END), 0) AS d${i}`);
    });
    const row = db.prepare(`SELECT ${selects.join(', ')} ${from}`).get();
    entry.pairs = Number(row.pairs);
    entry.disagreeingPairs = Number(row.disagreeing);
    compared.forEach((c, i) => {
      const n = Number(row[`d${i}`]);
      if (n > 0) entry.disagreeByColumn[c] = n;
    });
    out.uniqueKeys.push(entry);
  }
  return out;
}

function runCensus(db) {
  return tablesWithKeyColumn(db).map((spec) => censusTable(db, spec));
}

function formatText(results, dbPath) {
  const lines = [];
  lines.push(`Apple key census (read-only) of ${path.basename(dbPath)}`);
  lines.push('');
  for (const r of results) {
    const appleTotal = r.apple + r.appleNumbered;
    const musicTotal = r.applemusic + r.applemusicNumbered;
    lines.push(`${r.table} (${r.keyColumn}): apple ${r.apple}, apple_N ${r.appleNumbered}, `
      + `applemusic ${r.applemusic}, applemusic_N ${r.applemusicNumbered}`
      + (r.otherCase ? `, other letter case ${r.otherCase}` : ''));
    if (!r.uniqueKeys.length) {
      lines.push(`  no UNIQUE key holds ${r.keyColumn}: rows cannot meet on a key`);
      continue;
    }
    for (const u of r.uniqueKeys) {
      const label = `  UNIQUE (${u.columns.join(', ')})${u.partial ? ' [partial index]' : ''}`;
      if (u.skipped) { lines.push(`${label}: not checked (${u.skipped})`); continue; }
      if (!appleTotal || !musicTotal) { lines.push(`${label}: pairs 0 (one side has no rows)`); continue; }
      const cols = Object.entries(u.disagreeByColumn).map(([c, n]) => `${c} ${n}`).join(', ');
      lines.push(`${label}: pairs ${u.pairs}, disagreeing ${u.disagreeingPairs}${cols ? ` (${cols})` : ''}`);
    }
  }
  const touched = results.filter((r) => r.apple + r.appleNumbered + r.applemusic + r.applemusicNumbered > 0);
  const pairs = results.reduce((s, r) => s + r.uniqueKeys.reduce((t, u) => t + (u.pairs || 0), 0), 0);
  const disagreeing = results.reduce((s, r) => s + r.uniqueKeys.reduce((t, u) => t + (u.disagreeingPairs || 0), 0), 0);
  lines.push('');
  lines.push(`Tables with a key column: ${results.length}; with any Apple row: ${touched.length}; `
    + `pairs on a UNIQUE key: ${pairs}; disagreeing pairs: ${disagreeing}`);
  return lines.join('\n');
}

function main(argv) {
  const args = argv.slice(2);
  const json = args.includes('--json');
  const positional = args.filter((a) => a !== '--json');
  if (positional.length !== 1) {
    process.stderr.write('Usage: node scripts/r19-e-apple-key-census.js <path to a copy of the database> [--json]\n');
    return 2;
  }
  let db;
  try {
    db = openReadOnly(positional[0]);
    const results = runCensus(db);
    process.stdout.write(json ? `${JSON.stringify(results, null, 2)}\n` : `${formatText(results, positional[0])}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 1;
  } finally {
    if (db) { try { db.close(); } catch (_) { /* ignore */ } }
  }
}

if (require.main === module) process.exitCode = main(process.argv);

module.exports = { openReadOnly, runCensus, formatText };
