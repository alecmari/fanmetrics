'use strict';

// repairs/index.js — guarded one-shot JS data repairs (migration 060).
//
// Some owner-approved repairs cannot be written in SQL (the pitch identity uses
// Unicode folding and a date parser). They run here, right after the SQL
// migrations, under the SAME contract as migrate.js:
//   - each named repair runs AT MOST ONCE per database, tracked by name in
//     data_repairs (migration 060) — the ledger row is written in the SAME
//     transaction as the repair, so a crash or throw leaves neither (the repair
//     stays pending and is retried on the next boot);
//   - each repair runs in its own BEGIN/COMMIT, ROLLBACK on error;
//   - a timestamped VACUUM INTO backup (backup.js, 'pre-repair') is taken ONCE
//     before the first pending repair, exactly like the pre-migration backup;
//   - a repair failure is NOT fatal to boot (unlike a migration): the app opens
//     on the unrepaired data, which read time already de-duplicates.
// It runs synchronously inside bootstrap(), before any IPC handler, capture
// import or boot importer can write, so no in-process lock is needed; the
// single-instance app lock keeps other processes off the file.
//
// Repairs are applied in list order. Add a new repair by appending an entry
// with a NEW name; never rename or edit a shipped one (same rule as a shipped
// migration file).

const log = (process.versions && process.versions.electron)
  ? require('electron-log')
  : { info: () => {}, warn: () => {}, error: () => {} };

const pitchTwinMerge = require('./pitch-twin-merge');
const grooverMove = require('./groover-move-capture');

const REPAIRS = Object.freeze([
  { name: pitchTwinMerge.REPAIR_NAME, canRun: (db) => pitchTwinMerge.canRunPitchTwinMerge(db), run: (db) => pitchTwinMerge.applyPitchTwinMerge(db) },
  // D11 option B (2026-09-27): after 063 created the corrections ledger (D18).
  { name: grooverMove.REPAIR_NAME, canRun: (db) => grooverMove.canRunGrooverMove(db), run: (db) => grooverMove.applyGrooverMove(db) },
]);

function _ledgerReady(db) {
  try {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'data_repairs'").get());
  } catch (_) { return false; }
}

/**
 * runDataRepairs(db, { repairs? }) → { applied: [{name, result}], failed: [{name, error}], skipped: [name] }
 * Never throws.
 */
function runDataRepairs(db, { repairs = REPAIRS } = {}) {
  const out = { applied: [], failed: [], skipped: [] };
  if (!db || !_ledgerReady(db)) return out;
  const isApplied = db.prepare('SELECT 1 AS ok FROM data_repairs WHERE name = ?');
  // 2026-09-27 store audit M1: a repair that would refuse (canRun false) is
  // skipped BEFORE the backup, so a refused repair never writes a full backup
  // on every boot (which would also rotate older backups out of the cap).
  const _ready = (r) => { try { return typeof r.canRun !== 'function' || r.canRun(db); } catch (_) { return false; } };
  const pending = repairs.filter((r) => !isApplied.get(r.name) && _ready(r));
  for (const r of repairs) if (!pending.includes(r)) out.skipped.push(r.name);
  if (!pending.length) return out;

  try {
    const { backupDatabase } = require('../backup');
    backupDatabase('pre-repair')
      .then((res) => {
        if (res && res.ok) log.info(`[db] pre-repair backup written: ${res.path}`);
        else log.warn(`[db] pre-repair backup not taken (${res && res.code}) — proceeding`);
      })
      .catch((err) => log.warn('[db] pre-repair backup error (proceeding):', err && err.message));
  } catch (err) {
    log.warn('[db] pre-repair backup unavailable (proceeding):', err && err.message);
  }

  const record = db.prepare('INSERT INTO data_repairs (name, applied_at, result_json) VALUES (?, ?, ?)');
  for (const r of pending) {
    db.exec('BEGIN');
    try {
      const result = r.run(db) || {};
      record.run(r.name, new Date().toISOString(), JSON.stringify(result));
      db.exec('COMMIT');
      out.applied.push({ name: r.name, result });
      log.info(`[db] data repair applied: ${r.name} ${JSON.stringify(result)}`);
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch (rollbackErr) {
        log.warn(`[db] ROLLBACK after failed repair ${r.name} also failed: ${rollbackErr.message}`);
      }
      out.failed.push({ name: r.name, error: err && err.message, code: err && err.code });
      log.warn(`[db] data repair ${r.name} not applied (will retry next boot): ${err && err.message}`);
    }
  }
  return out;
}

module.exports = { runDataRepairs, REPAIRS };
