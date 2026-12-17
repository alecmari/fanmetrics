'use strict';

// history:commit / history:undo / history:list (README-drop §3). 1.7 night run 2026-10-01.
//
// commit runs the SAME plan and the SAME applyPlan as the preview, in one transaction,
// and keeps it: createBatch, the daily_snapshots rows (insertRowsAndRecord, chunked),
// the Journal notes (insertAndRecord), the batch summary (071 summary_json), and the
// mapping with its options for this column signature. Days on or after the account's
// first live capture, or on or after today, are never written (buildPlan 'after-capture'
// / 'future').
//
// WRITER MAC ONLY. daily_snapshots travels in editions; import_batches does not. An
// import on a reader Mac would be wiped by the next edition and leave a batch with
// nothing to undo, so commit and undo refuse with code 'reader-mac' when ctx.role is
// 'reader', and with 'role-unknown' when it is missing or anything else (fail CLOSED: a
// handler that forgot to pass the role must not let a reader import). The IPC handler
// passes ctx.role (edition-sync-service role()) and ctx.writerName (its
// status().writerLabel); a Mac that does not sync ('off') is its own writer.
// The engine mirrors BOTH halves of the renderer's canWriteOwnerData gate
// (renderer/social/state/collect-role.js): a reader by edition role (ctx.role) or by
// membership (ctx.collectRole === 'reader'), or a main-side ctx.canWriteOwnerData ===
// false, refuses 'reader-mac'. The M.* write functions (createBatch, insertAndRecord,
// undoBatch) take no role: they are reachable only through this engine.
//
// A commit that would land nothing (no day, no note) refuses with 'nothing-to-import'
// and leaves no batch behind, so it can never block a later import as "already imported".
// args.planHash (from the preview) makes the commit refuse with 'plan-changed' when the
// plan it recomputes differs: what the owner approved is what happens.
//
//   commitHistory({ path?|buffer?, name?, accountId, platformKey, mapping, options? }, ctx?)
//     -> { ok, importId, added, ...preview fields }
//     | throws code 'already-imported' | 'reader-mac' | 'role-unknown' | 'nothing-to-import' | 'plan-changed'
//   undoHistory({ importId }, ctx?)  -> undoBatch result (code 'undo-partial' when rows were kept)
//   listHistory({ accountId?, platformKey?, limit? }, ctx?) -> { imports: [batch view], writerName, canImport }

const { resolveDb, tx, fail, nowOf } = require('../../write-models/_local-tx');
const M = require('../../write-models/import-mappings');
const P = require('./parse');
const { loadFile } = require('./inspect');
const { buildPlan, applyPlan, summarize, planHash, KIND } = require('./preview');

const WRITER_ROLES = Object.freeze(['writer', 'off']);

function _writerOnly(ctx) {
  // PLAN-TEAM-SYNC (owner 2026-10-19): a streaming import run by the IPC
  // handler INSIDE that service's team lease (team/service-lease-run, after the
  // server granted the lease and the catch-up ran) is team work, not a reader
  // writing owner data. Only history-handlers sets this, only inside the lease.
  if (ctx && ctx.teamLease === true) return;
  const role = ctx && ctx.role;
  if (role === 'reader' || (ctx && (ctx.collectRole === 'reader' || ctx.canWriteOwnerData === false))) {
    const who = ctx.writerName ? `on ${ctx.writerName}` : 'on the Mac that collects';
    fail(`Files are added ${who}. This Mac receives its data.`, 'reader-mac');
  }
  if (!WRITER_ROLES.includes(role)) fail('This Mac could not tell whether it is the one that collects. Try again in a moment.', 'role-unknown');
}

function commitHistory(args = {}, ctx = {}) {
  _writerOnly(ctx);
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const file = loadFile(args);
  const options = args.options || {};
  const table = P.readTable(file.buf, { name: file.name, sheet: options.sheet ?? null, separator: options.separator ?? null });
  const plan = buildPlan(db, table, { accountId: args.accountId, platformKey: args.platformKey, mapping: args.mapping, options }, ctx);
  let signature = null;
  try { signature = M.headerSignature(table.headers); } catch (_) { /* no header row: nothing to remember */ }
  if (args.planHash != null && args.planHash !== planHash(plan, file.fileSha)) {
    fail('Something changed since the preview (a capture may have landed). Check the preview again.', 'plan-changed');
  }
  return tx(db, () => {
    const b = M.createBatch({ kind: KIND, accountId: args.accountId, platformKey: args.platformKey, mappingSignature: signature, fileSha: file.fileSha, sourceName: file.name }, ctx);
    if (b.existing) {
      const e = new Error('This file was already imported into this account. Undo that import first to import it again.');
      e.code = 'already-imported';
      e.batch = b.batch || M.getBatch({ batchId: b.id }, ctx);
      throw e;
    }
    const got = applyPlan(db, plan, { batchId: b.id, accountId: args.accountId, platformKey: args.platformKey, now }, ctx);
    // Throwing rolls the batch back with everything else: an empty import leaves no trace.
    if (got.landed.size === 0 && got.notes === 0) fail('Nothing in this file can be added: every day is already in the app or after capture started.', 'nothing-to-import');
    const out = summarize(db, plan, args, got.landed, got.notes);
    M.setBatchSummary({ batchId: b.id, summary: { ...out.summary, sourceName: file.name } }, ctx);
    if (signature) {
      try {
        M.saveMapping({ headers: table.headers, mapping: args.mapping, accountId: args.accountId,
          options: { platformKey: args.platformKey, dateFormat: plan.fmt, decimal: plan.decimal, sheet: table.sheet, separator: options.separator ?? null } }, ctx);
      } catch (e) {
        // Remembering is a convenience: a file it cannot remember (two "Date" columns) still imports.
        if (e && e.code === 'no-db') throw e;
      }
    }
    return { ok: true, importId: b.id, added: out.counts.added, fileSha: file.fileSha, sourceName: file.name, dateFormat: plan.fmt, ...out };
  });
}

function undoHistory({ importId } = {}, ctx = {}) {
  _writerOnly(ctx);
  const b = M.getBatch({ batchId: importId }, ctx);
  if (!b || b.kind !== KIND) fail('Import not found.');
  return M.undoBatch({ batchId: importId }, ctx);
}

function listHistory({ accountId, platformKey, limit } = {}, ctx = {}) {
  const imports = M.listBatches({ accountId, platformKey, kind: KIND, limit }, ctx);
  const canImport = WRITER_ROLES.includes(ctx && ctx.role) && ctx.collectRole !== 'reader' && ctx.canWriteOwnerData !== false;
  return { imports, writerName: (ctx && ctx.writerName) || null, canImport };
}

module.exports = { commitHistory, undoHistory, listHistory };
