'use strict';

// Remembered spreadsheet mappings and undoable import batches (migration 070,
// PLAN-1.7 §4.2 "Old spreadsheet history"). 1.7 data foundation 2026-10-01.
//
// MAPPINGS. A mapping is the owner's choice of "this column means that metric".
// It is found by a SIGNATURE of the file's header row:
//   sha256 of the headers, each normalized (BOM stripped, NFC, whitespace
//   collapsed, trimmed, lower-cased), empty cells dropped, then SORTED.
// COLUMN ORDER DOES NOT MATTER, on purpose: mapping_json is keyed by header NAME,
// so the same export with columns dragged around in Excel (or a provider that
// reorders its CSV) means exactly the same thing, and asking the owner to map it
// again would be the annoying failure. Duplicates are kept (a sorted multiset),
// so two "Date" columns is a different file from one. A renamed, added or removed
// header is a different signature: the owner is asked, never guessed for.
//
// Mapping keys are the NORMALIZED header names, and every key must be one of the
// file's headers, so a re-cased or reordered file resolves to the same columns
// (resolveColumns). A file with two columns of the same name cannot be remembered
// (the name cannot tell them apart): saveMapping refuses, the owner maps it each time.
// Values are MAPPING_TARGETS keys (or null = ignore), never free text. A mapping also
// keeps the choices made once per signature (071 options_json): the account it goes
// into, the date format, the sheet and the decimal mark, so a re-drop asks nothing.
//
// BATCHES. Every row an import creates is recorded by (table, primary key), never
// by rowid, and ONLY by insertAndRecord / insertRowsAndRecord: a plain INSERT whose
// changes === 1 is recorded in the same transaction, so an upserted row, a row that
// already existed, or a row another import made can never be on a batch (and so can
// never be undone by it). Recordable tables are the IMPORT_TARGETS allowlist, plus
// KIND_TARGETS for the batch's kind (a test or a new importer may extend it with
// ctx.importTargets).
// undoBatch deletes exactly the recorded rows, newest first, in one transaction and
// stamps undone_at; a second undo is a no-op. It REFUSES (and changes nothing) when a
// row outside the batch still depends on a recorded row (FK RESTRICT, CASCADE or SET
// NULL alike), naming the table. Each recorded row also stores its inserted values and
// sha256: undo KEEPS a row that no longer matches (a later scraper upsert, a reused rowid),
// counting it as `edited`. undoPreview shows what an undo would do, row by row.
// "Matches" compares only the columns the import wrote: row_json records the keys of
// the row object the import INSERTed plus the primary key, never the whole table, so a
// column added by a later migration, a later backfill of a column the import left to
// its default (a 038-style followers_source = 'unknown'), or sync_synced_at stamped by
// the outbox is not an edit. FINGERPRINT_IGNORE stays as a backstop for batches recorded
// before that rule (whole-table row_json). When Undo keeps a row, the batch
// is NOT marked undone: partial_undo_at is stamped, the result says 'undo-partial', and a
// stored summary is rewritten to what is left (status 'partly-undone', no blank bands).
// A batch view's `live` is true only while nothing has been undone.
// CORRECTIONS. Undo REFUSES (code 'undo-corrected', nothing changes) while an active
// value correction (063 corrections, kind 'value', not reverted) sits on a day the
// batch would delete: deleting the day would orphan the owner's correction. The error
// carries `days` and the message says to revert those corrections first; undoPreview
// marks those rows 'blocked-corrected' and lists them in `corrected`.
//
// READER MACS. Every IMPORT_TARGETS table except observations travels in editions, so a
// batch made on a reader Mac is wiped by the next edition apply and its rows then count
// as `missing` on undo. The importer should only offer imports on the writer Mac.
//
// API (args, ctx?) with ctx = { db?, now?, importTargets? }
//   headerSignature(headers)                                  -> 64-char hex (pure)
//   resolveColumns(headers, mapping)                          -> [{ index, header, target, ambiguous? }] (pure)
//   saveMapping({ headers, mapping, accountId? })             -> { ok, signature }
//   lookupMapping({ headers, touch? })                        -> mapping record | null
//   deleteMapping({ headers })                                -> { ok }
//   createBatch({ id?, kind, accountId?, mappingSignature?, sourceName?, fileSha? })
//                                                             -> { ok, id, existing, undone }
//   insertAndRecord({ batchId, table, row })                  -> { ok, inserted }
//   insertRowsAndRecord({ batchId, table, rows })             -> { ok, inserted, skipped, rowCount }
//   undoPreview({ batchId }) / undoBatch({ batchId })         -> { ok, alreadyUndone, deleted, missing, edited, keptCaptured, blockers, corrected, plan,
//                                                                  partial?, code?: 'undo-partial', kept? }
//   setBatchSummary({ batchId, summary })                     -> { ok }
//   getBatch({ batchId }) / listBatches({ accountId?, platformKey?, kind?, limit? })

const crypto = require('crypto');
const { resolveDb, tx, nowOf, newId, fail, optText, reqText } = require('./_local-tx');

// The only tables an import may create rows in (so the only ones an undo may delete
// from): the CSV-import ledger and the history/observation tables the spreadsheet
// importer writes. Never events, posts, files or the artist roster.
const IMPORT_TARGETS = Object.freeze(['stream_imports', 'release_metric_points', 'daily_snapshots', 'observations', 'playlist_follower_snapshots']);
// Tables only ONE batch kind may write: a history file's Notes column becomes Journal
// notes (each cites the batch in payload_json.importId, so Undo removes them with the
// rows). A stream CSV or any other importer can never create a Journal note.
const KIND_TARGETS = Object.freeze({ history: Object.freeze(['journal_notes']) });
// What a spreadsheet column may mean. 'date' is the day column, 'note' becomes a Journal
// note, 'streams' is the stream-CSV ledger; the rest are daily_snapshots columns.
const MAPPING_TARGETS = Object.freeze(['date', 'followers', 'following', 'total_posts', 'monthly_listeners', 'listeners', 'note', 'streams']);
// The day formats a history file may be read with (import/history/parse.js reads them).
const DATE_FORMATS = Object.freeze(['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'D MMM YYYY', 'MMM D YYYY', 'EXCEL_SERIAL']);
// The column separators a text file may be read with (import/history/parse.js SEPARATORS).
const SEPARATOR_CHOICES = Object.freeze([',', ';', '\t', '|']);
// Columns that change without anybody editing the imported values: sync stamps and
// bookkeeping. Mirrors artist-merge IDENTITY_IGNORE, minus scraped_at (a capture
// landing on the row IS a change) and created_at.
const FINGERPRINT_IGNORE = new Set(['synced_at', 'sync_synced_at', 'sync_updated_at', 'lww_clock', 'origin_peer_id', 'updated_at', 'superseded_by']);
const PLATFORM_KEY_RE = /^[a-z][a-z0-9]*(_\d+)?$/;
const MAX_ROWS_PER_CALL = 5000;
const PLAN_CAP = 200;
const PREVIEW = Symbol('undo-preview');
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function _normHeader(h) {
  if (typeof h !== 'string') fail('Headers must be text.');
  return h.replace(/^\uFEFF/, '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function _headers(headers) {
  if (!Array.isArray(headers)) fail('Headers are required.');
  const norm = headers.map(_normHeader).filter(Boolean).sort();
  if (!norm.length) fail('Headers are required.');
  return norm;
}

function headerSignature(headers) {
  return crypto.createHash('sha256').update(JSON.stringify(_headers(headers))).digest('hex');
}

function _mappingText(mapping, headers) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) fail('Mapping is required.');
  const names = _headers(headers);
  if (new Set(names).size !== names.length) fail('Two columns have the same name, so this file cannot be remembered. Map it each time.');
  const keyed = {};
  for (const [k, v] of Object.entries(mapping)) {
    const nk = _normHeader(k);
    if (!names.includes(nk)) fail('Mapping names a column the file does not have.');
    if (Object.hasOwn(keyed, nk)) fail('Mapping names a column twice.');
    if (v !== null && (typeof v !== 'string' || !MAPPING_TARGETS.includes(v.trim()))) fail('Each column maps to a metric name, or null to ignore it.');
    keyed[nk] = v === null ? null : v.trim();
  }
  if (!Object.values(keyed).some((v) => v !== null)) fail('Map at least one column.');
  const used = Object.values(keyed).filter((v) => v !== null);
  if (new Set(used).size !== used.length) fail('Two columns map to the same metric.');
  const text = JSON.stringify(keyed);
  if (text.length > 100000) fail('Mapping is too large.');
  return text;
}

function _optionsText(options) {
  if (options == null) return null;
  if (typeof options !== 'object' || Array.isArray(options)) fail('Import options must be an object.');
  const out = {};
  for (const [k, v] of Object.entries(options)) {
    if (v == null) continue;
    if (k === 'platformKey') {
      if (typeof v !== 'string' || !PLATFORM_KEY_RE.test(v) || v.length > 60) fail('Unknown account.');
    } else if (k === 'dateFormat') {
      if (!DATE_FORMATS.includes(v)) fail('Unknown date format.');
    } else if (k === 'sheet') {
      out.sheet = optText(v, 100, 'Sheet name');
      continue;
    } else if (k === 'decimal') {
      if (v !== '.' && v !== ',') fail('The decimal mark is a point or a comma.');
    } else if (k === 'separator') {
      if (!SEPARATOR_CHOICES.includes(v)) fail('The column separator is a comma, semicolon, tab or bar.');
    } else fail('Unknown import option.');
    out[k] = v;
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

function normalizeHeader(h) { return _normHeader(h); }

/** Pure: which metric each column of THIS file means, per a remembered mapping (null = not mapped). */
function resolveColumns(headers, mapping) {
  if (!Array.isArray(headers)) fail('Headers are required.');
  const keys = headers.map(_normHeader);
  return headers.map((h, index) => {
    const key = keys[index];
    // Two columns with the same normalized name cannot be told apart: neither is mapped.
    if (key && keys.indexOf(key) !== keys.lastIndexOf(key)) return { index, header: h, target: null, ambiguous: true };
    return { index, header: h, target: key && mapping && Object.hasOwn(mapping, key) ? mapping[key] : null };
  });
}

function _accountOk(db, accountId) {
  if (accountId == null) return null;
  if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) fail('Artist not found.');
  return accountId;
}

function _view(r) {
  return {
    signature: r.signature, headers: JSON.parse(r.headers_json), mapping: JSON.parse(r.mapping_json),
    accountId: r.account_id, useCount: r.use_count, lastUsedAt: r.last_used_at,
    options: r.options_json ? JSON.parse(r.options_json) : {},
  };
}

function saveMapping({ headers, mapping, accountId = null, options = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const signature = headerSignature(headers);
  const text = _mappingText(mapping, headers);
  const opts = _optionsText(options);
  const norm = JSON.stringify(_headers(headers));
  return tx(db, () => {
    const acct = _accountOk(db, accountId);
    // Re-saving replaces the choice but keeps the use history.
    db.prepare(`INSERT INTO import_mappings (signature, headers_json, mapping_json, account_id, options_json, use_count, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 0, ?, ?)
                ON CONFLICT(signature) DO UPDATE SET mapping_json = excluded.mapping_json,
                  account_id = excluded.account_id, options_json = excluded.options_json, updated_at = excluded.updated_at`)
      .run(signature, norm, text, acct, opts, now, now);
    return { ok: true, signature };
  });
}

/** Find the remembered mapping for a header row; `touch` records that it was used. */
function lookupMapping({ headers, touch = false } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const signature = headerSignature(headers);
  const run = () => {
    const row = db.prepare('SELECT * FROM import_mappings WHERE signature = ?').get(signature);
    if (!row) return null;
    if (touch) {
      const now = nowOf(ctx);
      db.prepare('UPDATE import_mappings SET last_used_at = ?, use_count = use_count + 1 WHERE signature = ?').run(now, signature);
      return _view(db.prepare('SELECT * FROM import_mappings WHERE signature = ?').get(signature));
    }
    return _view(row);
  };
  return touch ? tx(db, run) : run();
}

function deleteMapping({ headers } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const signature = headerSignature(headers);
  return tx(db, () => ({ ok: db.prepare('DELETE FROM import_mappings WHERE signature = ?').run(signature).changes === 1 }));
}

function _batch(db, id) {
  return db.prepare('SELECT * FROM import_batches WHERE id = ?').get(id) || null;
}

function _summary(text) {
  if (!text) return null;
  try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : null; } catch (_) { return null; }
}

function _batchView(b) {
  return b && {
    id: b.id, kind: b.kind, accountId: b.account_id, platformKey: b.platform_key ?? null, mappingSignature: b.mapping_signature,
    sourceName: b.source_name, fileSha: b.file_sha, rowCount: b.row_count,
    createdAt: b.created_at, undoneAt: b.undone_at, undone: b.undone_at != null,
    partialUndoAt: b.partial_undo_at ?? null,
    // Live = nothing undone yet: the only batches whose summary (days added, the "blank in
    // file" bands) still describes data in the app. A partly undone batch is not live.
    live: b.undone_at == null && (b.partial_undo_at ?? null) == null,
    summary: _summary(b.summary_json),
  };
}

/**
 * Open a batch. Idempotent two ways: the same `id` returns that batch, and the
 * same (kind, account, platformKey, fileSha) while a live (not undone, not partly
 * undone) batch exists returns it with `batch` ("you already imported this file").
 * After an undo the file can be imported again.
 */
function createBatch({ id, kind, accountId = null, platformKey = null, mappingSignature = null, sourceName = null, fileSha = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const k = reqText(kind, 60, 'Import kind');
  const sha = optText(fileSha, 128, 'File fingerprint');
  const source = optText(sourceName, 300, 'File name');
  if (mappingSignature != null && !/^[0-9a-f]{64}$/.test(mappingSignature)) fail('Invalid mapping signature.');
  if (platformKey != null && (typeof platformKey !== 'string' || !PLATFORM_KEY_RE.test(platformKey) || platformKey.length > 60)) fail('Unknown account.');
  return tx(db, () => {
    if (id != null) {
      const have = _batch(db, id);
      if (have) {
        if (have.kind !== k || have.account_id !== (accountId ?? null) || (have.platform_key ?? null) !== platformKey) fail('That import id is already used for a different import.');
        return { ok: true, id: have.id, existing: true, undone: have.undone_at != null };
      }
    }
    const acct = _accountOk(db, accountId);
    if (sha) {
      const dup = db.prepare(`SELECT * FROM import_batches WHERE kind = ? AND file_sha = ? AND undone_at IS NULL
                                AND partial_undo_at IS NULL AND account_id IS ? AND platform_key IS ?
                              ORDER BY created_at DESC LIMIT 1`).get(k, sha, acct, platformKey);
      if (dup) return { ok: true, id: dup.id, existing: true, undone: false, batch: _batchView(dup) };
    }
    const bid = id != null ? reqText(id, 128, 'Batch id') : newId();
    db.prepare(`INSERT INTO import_batches (id, kind, account_id, platform_key, mapping_signature, source_name, file_sha, row_count, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`).run(bid, k, acct, platformKey, mappingSignature, source, sha, now);
    return { ok: true, id: bid, existing: false, undone: false };
  });
}

function _targets(ctx, kind) {
  return IMPORT_TARGETS.concat(KIND_TARGETS[kind] || [], Array.isArray(ctx && ctx.importTargets) ? ctx.importTargets : []);
}

// The declared primary-key columns of a table (rowid-only tables are refused).
// `recorded`: the table is already on a batch (it passed the allowlist when recorded), so an
// undo from a generic handler needs no ctx.importTargets; the identifier and table checks stay.
function _pkInfo(db, table, ctx, recorded = false, kind = null) {
  if (typeof table !== 'string' || !IDENT_RE.test(table) || !(recorded || _targets(ctx, kind).includes(table))) fail('That table cannot be part of an import.');
  const cols = db.prepare(`PRAGMA table_info("${table}")`).all();
  if (!cols.length) fail('Unknown table.');
  const pkc = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
  if (!pkc.length) fail('That table has no primary key to record.');
  return { names: pkc.map((c) => c.name), intPk: pkc.length === 1 && /^INTEGER$/i.test(pkc[0].type), cols: cols.map((c) => c.name) };
}

// The stored row as text (columns in table order, so one canonical form) and its hash.
function _rowFingerprint(row, cols) {
  const json = JSON.stringify(cols.map((c) => [c, row[c] === undefined ? null : row[c]]));
  return { json, hash: crypto.createHash('sha256').update(json).digest('hex') };
}

// Does the row in the table still hold what the import wrote? Only the recorded columns
// count: since F4 they are only the columns the import wrote plus the key, so a column
// added later, a backfill of a column it never wrote, or a sync stamp is not an edit.
// FINGERPRINT_IGNORE is the backstop for batches recorded under the old all-columns
// rule. Both sides are rehashed the same way from row_json, so the stored row_hash
// (the same written columns, at insert time) is never compared directly.
function _sameAsRecorded(row, recordedJson) {
  const pairs = JSON.parse(recordedJson).filter(([c]) => !FINGERPRINT_IGNORE.has(c));
  const hash = (p) => crypto.createHash('sha256').update(JSON.stringify(p)).digest('hex');
  return hash(pairs) === hash(pairs.map(([c]) => [c, row[c] === undefined ? null : row[c]]));
}

function _pkJson(pkCols, pk) {
  if (!pk || typeof pk !== 'object' || Array.isArray(pk)) fail('Row key is required.');
  const ordered = {};
  for (const c of pkCols) {
    const v = pk[c];
    if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) fail('Row key values must be text or numbers.');
    ordered[c] = v;
  }
  return JSON.stringify(ordered); // column order fixed by the table: one canonical text per row
}

function _liveBatch(db, batchId) {
  const b = _batch(db, batchId);
  if (!b) fail('Import not found.');
  if (b.undone_at) fail('This import was already undone.');
  return b;
}

function _insertRecord(db, batchId, table, row, info) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) fail('Row is required.');
  const keys = Object.keys(row);
  if (!keys.length || keys.some((k) => !info.cols.includes(k))) fail('Row has a column the table does not have.');
  const sql = `INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
  let res;
  try {
    res = db.prepare(sql).run(...keys.map((k) => row[k]));
  } catch (err) {
    // Only "that key already exists" means "not ours"; NOT NULL / CHECK / FK errors are real.
    if (/UNIQUE constraint failed|PRIMARY KEY/i.test(String(err && err.message))) return false;
    throw err;
  }
  if (res.changes !== 1) return false; // already there: not ours, never recorded, never undone
  const pk = {};
  if (info.intPk && !Object.hasOwn(row, info.names[0])) pk[info.names[0]] = Number(res.lastInsertRowid);
  else for (const c of info.names) pk[c] = row[c];
  const pkJson = _pkJson(info.names, pk);
  const stored = db.prepare(`SELECT * FROM "${table}" WHERE ${info.names.map((c) => `"${c}" = ?`).join(' AND ')}`).get(...info.names.map((c) => pk[c]));
  // Only what the import wrote (and the key): a column it left to a default, or one a
  // later migration adds or backfills, is never part of "what the import inserted".
  const fp = _rowFingerprint(stored, info.cols.filter((c) => Object.hasOwn(row, c) || info.names.includes(c)));
  db.prepare('INSERT INTO import_batch_rows (batch_id, table_name, pk_json, row_json, row_hash) VALUES (?, ?, ?, ?, ?)')
    .run(batchId, table, pkJson, fp.json, fp.hash);
  return true;
}

function _bumpCount(db, batchId) {
  const rowCount = db.prepare('SELECT COUNT(*) AS n FROM import_batch_rows WHERE batch_id = ?').get(batchId).n;
  db.prepare('UPDATE import_batches SET row_count = ? WHERE id = ?').run(rowCount, batchId);
  return rowCount;
}

/**
 * Insert ONE row for a live batch and record it, atomically. A plain INSERT: when the
 * row already exists (a re-import, an overlapping range, the owner's own data) nothing
 * is written or recorded and `inserted` is false, so an undo can never delete it.
 */
function insertAndRecord({ batchId, table, row } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => {
    const b = _liveBatch(db, batchId);
    const inserted = _insertRecord(db, batchId, table, row, _pkInfo(db, table, ctx, false, b.kind));
    _bumpCount(db, batchId);
    return { ok: true, inserted };
  });
}

/** Same, for many rows of one table in one transaction. */
function insertRowsAndRecord({ batchId, table, rows } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  if (!Array.isArray(rows) || !rows.length) fail('No rows to record.');
  if (rows.length > MAX_ROWS_PER_CALL) fail('Too many rows in one call.');
  return tx(db, () => {
    const b = _liveBatch(db, batchId);
    const info = _pkInfo(db, table, ctx, false, b.kind);
    let inserted = 0;
    for (const row of rows) if (_insertRecord(db, batchId, table, row, info)) inserted += 1;
    return { ok: true, inserted, skipped: rows.length - inserted, rowCount: _bumpCount(db, batchId) };
  });
}

// Every (table, columns) that references `table` through a foreign key.
function _dependents(db, table) {
  const out = [];
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  for (const d of names) {
    const groups = new Map();
    for (const fk of db.prepare(`PRAGMA foreign_key_list("${d}")`).all()) {
      if (fk.table !== table) continue;
      if (!groups.has(fk.id)) groups.set(fk.id, []);
      groups.get(fk.id).push(fk);
    }
    for (const g of groups.values()) out.push({ table: d, from: g.map((f) => f.from), to: g.map((f) => f.to) });
  }
  return out;
}

// Delete the batch's rows newest first. Rows still needed by something outside the batch are
// NOT deleted and are listed in `blockers`; the caller decides to throw or roll back. A row that
// no longer matches what the import inserted (a scraper upsert merged into it, or a reused
// rowid) is KEPT and counted in `edited`: it holds somebody else's data now. `plan` lists each
// row's fate for the confirmation screen (capped).
// Active value corrections (063) on one daily_snapshots row's day, as metric names;
// [] when there are none or the database has no corrections table.
function _correctionsCheck(db) {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'corrections'").get();
  if (!has) return () => [];
  const q = db.prepare(`SELECT metric FROM corrections WHERE kind = 'value' AND reverted_at IS NULL
                          AND account_id = ? AND platform_key = ? AND subject_date = ? ORDER BY metric`);
  return (table, row) => (table === 'daily_snapshots' && row && row.snapshot_date
    ? q.all(row.account_id, row.platform_key, row.snapshot_date).map((r) => r.metric) : []);
}

function _undoPass(db, b, ctx) {
  const rows = db.prepare('SELECT table_name, pk_json, row_json, row_hash FROM import_batch_rows WHERE batch_id = ? ORDER BY id DESC').all(b.id);
  const deps = new Map();
  const blockers = [];
  const corrected = []; // { platformKey, day, metrics }: corrected days Undo would delete
  const correctionsOn = _correctionsCheck(db);
  const plan = [];
  let deleted = 0;
  let missing = 0;
  let edited = 0;
  let keptCaptured = 0;
  const kept = []; // { table, row, captured }: the rows Undo leaves, for the partly-undone summary
  const note = (fate, r) => { if (plan.length < PLAN_CAP) plan.push({ table: r.table_name, key: JSON.parse(r.pk_json), row: Object.fromEntries(JSON.parse(r.row_json)), fate }); };
  for (const r of rows) {
    const info = _pkInfo(db, r.table_name, ctx, true); // re-validates; a renamed table fails loudly
    const key = JSON.parse(r.pk_json);
    const where = info.names.map((c) => `"${c}" = ?`).join(' AND ');
    const args = info.names.map((c) => key[c]);
    const row = db.prepare(`SELECT * FROM "${r.table_name}" WHERE ${where}`).get(...args);
    if (!row) { missing += 1; note('missing', r); continue; }
    if (!_sameAsRecorded(row, r.row_json)) {
      edited += 1;
      // A capture upserted into the imported day: it re-stamped scraped_at after the import.
      const was = Object.fromEntries(JSON.parse(r.row_json));
      const captured = typeof row.scraped_at === 'string' && row.scraped_at !== was.scraped_at && row.scraped_at > b.created_at;
      if (captured) keptCaptured += 1;
      kept.push({ table: r.table_name, row, captured });
      note(captured ? 'kept-captured' : 'kept-changed', r);
      continue;
    }
    const fixedMetrics = correctionsOn(r.table_name, row);
    if (fixedMetrics.length) {
      corrected.push({ platformKey: row.platform_key, day: row.snapshot_date, metrics: fixedMetrics });
      note('blocked-corrected', r);
      continue;
    }
    if (!deps.has(r.table_name)) deps.set(r.table_name, _dependents(db, r.table_name));
    let blocked = false;
    for (const d of deps.get(r.table_name)) {
      const to = d.to.map((c, i) => c || info.names[i]);
      const n = db.prepare(`SELECT COUNT(*) AS n FROM "${d.table}" WHERE ${d.from.map((c) => `"${c}" = ?`).join(' AND ')}`)
        .get(...to.map((c) => row[c])).n;
      if (n > 0) { blockers.push({ table: r.table_name, dependentTable: d.table, count: n }); blocked = true; }
    }
    if (blocked) { note('blocked', r); continue; }
    db.prepare(`DELETE FROM "${r.table_name}" WHERE ${where}`).run(...args);
    deleted += 1;
    note('removed', r);
  }
  corrected.sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0));
  return { deleted, missing, edited, keptCaptured, blockers, corrected, plan, kept };
}

function _correctedError(corrected) {
  const days = corrected.map((c) => c.day);
  const shown = days.slice(0, 5).join(', ') + (days.length > 5 ? ` and ${days.length - 5} more` : '');
  const e = new Error(`This import cannot be undone: you corrected ${days.length === 1 ? 'a day' : `${days.length} days`} it added (${shown}). Revert ${days.length === 1 ? 'that correction' : 'those corrections'} first, then undo the import.`);
  e.code = 'undo-corrected';
  e.days = days;
  e.corrected = corrected;
  return e;
}

// The summary of a partly undone batch, rewritten to describe only what is left: the
// imported days still in daily_snapshots that no capture took over. The "blank in file"
// bands go (no import stands behind them any more), and so does the original added count.
function _partlyUndoneSummary(orig, kept, now) {
  const days = kept.filter((k) => k.table === 'daily_snapshots' && !k.captured && typeof k.row.snapshot_date === 'string')
    .map((k) => k.row).sort((a, b) => (a.snapshot_date < b.snapshot_date ? -1 : 1));
  const roundedOf = (row) => { try { const p = JSON.parse(row.payload_json || '{}'); return !!(p && p.rounded && Object.keys(p.rounded).length); } catch (_) { return false; } };
  return {
    ...orig, status: 'partly-undone', partlyUndoneAt: now, keptRows: kept.length,
    keptCaptured: kept.filter((k) => k.captured).length,
    keptNotes: kept.filter((k) => k.table === 'journal_notes').length,
    from: days.length ? days[0].snapshot_date : null, to: days.length ? days[days.length - 1].snapshot_date : null,
    added: days.length, rounded: days.filter(roundedOf).length, blank: 0, blankRanges: [],
  };
}

function _blockedMessage(blockers) {
  const t = [...new Set(blockers.map((x) => x.dependentTable))].join(', ');
  return `This import cannot be undone: other records (${t}) still depend on rows it created.`;
}

/**
 * What undoBatch would do, without doing it: { deleted, missing, edited, blockers, plan }.
 * `edited` counts rows that no longer match what the import inserted (a later capture
 * merged into them, or their key was reused): Undo KEEPS those. `plan` lists up to 200
 * rows with their fate ('removed', 'kept-captured', 'kept-changed', 'missing', 'blocked') and the values
 * the import wrote, so the screen can show exactly what goes.
 */
function undoPreview({ batchId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const b = _batch(db, batchId);
  if (!b) fail('Import not found.');
  if (b.undone_at) return { ok: true, alreadyUndone: true, deleted: 0, missing: 0, edited: null, keptCaptured: null, blockers: [], corrected: [], plan: [] };
  let out = null;
  try {
    tx(db, () => { out = _undoPass(db, b, ctx); delete out.kept; throw PREVIEW; });
  } catch (e) { if (e !== PREVIEW) throw e; }
  return { ok: true, alreadyUndone: false, ...out };
}

/**
 * Delete exactly the rows the batch recorded, newest first, in one transaction. A row
 * that changed since (see undoPreview) is kept, never deleted, and then the batch is
 * only PARTLY undone: undone_at stays NULL, partial_undo_at is stamped, and the result
 * carries code 'undo-partial' and `kept` (so the screen says "Undone, kept N days a
 * capture has since changed", never plain "Undone").
 * A row something outside the batch still depends on makes the whole undo refuse
 * (nothing changes, the batch stays undoable). A second call is a no-op. Rows
 * already gone count as `missing`.
 */
function undoBatch({ batchId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const b = _batch(db, batchId);
    if (!b) fail('Import not found.');
    if (b.undone_at) return { ok: true, alreadyUndone: true, deleted: 0, missing: 0, edited: null, keptCaptured: null, blockers: [], corrected: [], plan: [] };
    const { kept, ...out } = _undoPass(db, b, ctx);
    // Throwing rolls back the deletes _undoPass already made: nothing changes.
    if (out.corrected.length) throw _correctedError(out.corrected);
    if (out.blockers.length) fail(_blockedMessage(out.blockers), 'undo-blocked');
    if (out.edited > 0) {
      const orig = _summary(b.summary_json);
      const summary = orig ? JSON.stringify(_partlyUndoneSummary(orig, kept, now)) : null;
      db.prepare('UPDATE import_batches SET partial_undo_at = ?, summary_json = COALESCE(?, summary_json) WHERE id = ?').run(now, summary, batchId);
      return { ok: true, alreadyUndone: false, partial: true, code: 'undo-partial', kept: out.edited, ...out };
    }
    db.prepare('UPDATE import_batches SET undone_at = ? WHERE id = ?').run(now, batchId);
    return { ok: true, alreadyUndone: false, ...out };
  });
}

/** Store what an import did (071 summary_json), once the rows are in. Live batches only. */
function setBatchSummary({ batchId, summary } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) fail('Summary is required.');
  const text = JSON.stringify(summary);
  if (text.length > 200000) fail('Summary is too large.');
  return tx(db, () => {
    _liveBatch(db, batchId);
    db.prepare('UPDATE import_batches SET summary_json = ? WHERE id = ?').run(text, batchId);
    return { ok: true };
  });
}

function getBatch({ batchId } = {}, ctx = {}) {
  return _batchView(_batch(resolveDb(ctx), batchId));
}

function listBatches({ accountId, platformKey, kind, limit = 50 } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const n = Math.min(Math.max(Number.isInteger(limit) ? limit : 50, 1), 200);
  const where = [];
  const args = [];
  if (accountId) { where.push('account_id = ?'); args.push(accountId); }
  if (platformKey) { where.push('platform_key = ?'); args.push(platformKey); }
  if (kind) { where.push('kind = ?'); args.push(kind); }
  const rows = db.prepare(`SELECT * FROM import_batches ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                           ORDER BY created_at DESC, id LIMIT ?`).all(...args, n);
  return rows.map(_batchView);
}

module.exports = {
  IMPORT_TARGETS, KIND_TARGETS, MAPPING_TARGETS, DATE_FORMATS, SEPARATOR_CHOICES, MAX_ROWS_PER_CALL, PREVIEW,
  headerSignature, normalizeHeader, resolveColumns, saveMapping, lookupMapping, deleteMapping,
  createBatch, insertAndRecord, insertRowsAndRecord, undoPreview, undoBatch, setBatchSummary, getBatch, listBatches,
};
