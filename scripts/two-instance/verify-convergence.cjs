'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// scripts/two-instance/verify-convergence.cjs — did the two instances actually
// converge?
//
// This is the ADJUDICATOR of the two-instance proof, and it is deliberately a
// separate program from the one that produced the evidence. `run-instance.cjs`
// reports what the engine said about itself; this script goes and looks at the
// two databases. A harness that graded its own homework would be worth nothing.
//
// ---------------------------------------------------------------------------
// WHAT "CONVERGED" MEANS HERE — all four, or the verdict is NOT-CONVERGED
// ---------------------------------------------------------------------------
//
//   1. A holds the marker observation at all (otherwise there is nothing to
//      converge, and a verdict of CONVERGED would be vacuous).
//   2. B holds a LIVE row in the same cell (`dedup_key`), found by the natural
//      key rather than by scanning for a value that looks familiar.
//   3. B's row carries THE SAME ROW ID as A's — D2 identity adoption. This is
//      the load-bearing one: a row with the right value under a freshly minted
//      local uuid is NOT convergence, it is divergence that happens to look
//      right today and will duplicate tomorrow.
//   4. The value is the marker's own derived value, computed here from
//      `--marker` by the SAME `marker.cjs` derivation the runner used.
//
// READ-ONLY, BY CONSTRUCTION. Both databases are opened `readOnly: true`, so
// the adjudicator cannot alter the thing it is judging — not even by accident,
// and not even if a future edit added a stray write.
//
// USAGE
//   node scripts/two-instance/verify-convergence.cjs \
//        --a-dir <dirA> --b-dir <dirB> --marker <text>
//
// STDOUT: one verdict line (CONVERGED / NOT-CONVERGED) followed by the evidence
// as JSON.
//
// EXIT CODES
//   0  CONVERGED
//   1  usage
//   4  NOT-CONVERGED
//   5  a database could not be opened
// ---------------------------------------------------------------------------

const fs = require('node:fs');
const path = require('node:path');
const { openSafeDatabase } = require('../lib/safe-db-open.cjs');

const { markerDedupKey, markerValue } = require('./marker.cjs');

const CODES = Object.freeze({
  USAGE: 'E_TWO_INSTANCE_USAGE',
  DB_UNREADABLE: 'E_TWO_INSTANCE_DB_UNREADABLE',
});

const EXIT = Object.freeze({ CONVERGED: 0, USAGE: 1, NOT_CONVERGED: 4, IO: 5 });

class VerifyError extends Error {
  constructor(code, message, exitCode) {
    super(message);
    this.name = 'VerifyError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

function parseArgs(argv) {
  const args = { aDir: null, bDir: null, marker: null };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    switch (token) {
      case '--a-dir': args.aDir = argv[index += 1]; break;
      case '--b-dir': args.bDir = argv[index += 1]; break;
      case '--marker': args.marker = argv[index += 1]; break;
      default:
        throw new VerifyError(CODES.USAGE, `unexpected argument: ${token}`, EXIT.USAGE);
    }
  }
  for (const [flag, value] of [['--a-dir', args.aDir], ['--b-dir', args.bDir], ['--marker', args.marker]]) {
    if (typeof value !== 'string' || value === '') {
      throw new VerifyError(CODES.USAGE, `${flag} is required`, EXIT.USAGE);
    }
  }
  return args;
}

function openReadOnly(dir) {
  const dbPath = path.join(dir, 'v2.sqlite');
  if (!fs.existsSync(dbPath)) {
    throw new VerifyError(CODES.DB_UNREADABLE, `no instance database at ${dbPath}`, EXIT.IO);
  }
  try {
    return openSafeDatabase(dbPath);
  } catch (error) {
    throw new VerifyError(
      CODES.DB_UNREADABLE,
      `${dbPath} could not be opened read-only: ${(error && error.message) || String(error)}`,
      EXIT.IO,
    );
  }
}

/** Everything one instance knows about the marker's cell. Plain data. */
function inspectInstance(db, dedupKey) {
  const rows = db.prepare(
    'SELECT id, dedup_key, capture_seq, value, superseded_by, subject_id, platform_key, '
    + 'collector_kind, collector_id, quality_kind, synced_at '
    + 'FROM observations WHERE dedup_key = ? ORDER BY capture_seq ASC',
  ).all(dedupKey);
  const live = rows.find((row) => row.superseded_by === null) || null;
  return {
    rowCount: rows.length,
    live: live
      ? {
        id: live.id,
        value: Number(live.value),
        subjectId: live.subject_id,
        platformKey: live.platform_key,
        collectorKind: live.collector_kind,
        collectorId: live.collector_id,
        qualityKind: live.quality_kind,
        syncedAt: live.synced_at,
      }
      : null,
  };
}

/**
 * The refusal ledger, read WHENEVER the verdict is negative. A NOT-CONVERGED
 * with no explanation sends an operator hunting; a NOT-CONVERGED that names
 * `E_PULL_SUBJECT_UNRESOLVED` for every row tells them what to fix.
 */
function readQuarantine(db) {
  try {
    return db.prepare(
      'SELECT reason_code, COUNT(*) AS n FROM sync_pull_quarantine GROUP BY reason_code ORDER BY n DESC',
    ).all().map((row) => ({ reasonCode: row.reason_code, count: Number(row.n) }));
  } catch (_) {
    return [];
  }
}

function readDeadLetters(db) {
  try {
    return db.prepare(
      "SELECT COUNT(*) AS n FROM sync_outbox WHERE status = 'dead_letter'",
    ).get().n;
  } catch (_) {
    return 0;
  }
}

/** Decide. Pure: takes the two inspections and the expectations, returns data. */
function verdictFor({ a, b, expectedValue }) {
  const reasons = [];
  if (!a.live) reasons.push('device A holds no live row in the marker cell — there was nothing to converge');
  if (!b.live) reasons.push('device B holds no live row in the marker cell');
  if (a.live && b.live) {
    if (b.live.id !== a.live.id) {
      reasons.push(
        `device B row id ${b.live.id} is not device A id ${a.live.id} — the cloud sync_id was NOT adopted (D2)`,
      );
    }
    if (b.live.value !== expectedValue) {
      reasons.push(`device B value ${b.live.value} is not the marker value ${expectedValue}`);
    }
    if (a.live.value !== expectedValue) {
      reasons.push(`device A value ${a.live.value} is not the marker value ${expectedValue}`);
    }
  }
  return { converged: reasons.length === 0, reasons };
}

function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.code}: ${error.message}\n`);
    return error.exitCode || EXIT.USAGE;
  }

  let dbA = null;
  let dbB = null;
  try {
    dbA = openReadOnly(args.aDir);
    dbB = openReadOnly(args.bDir);

    const dedupKey = markerDedupKey(args.marker);
    const expectedValue = markerValue(args.marker);
    const a = inspectInstance(dbA, dedupKey);
    const b = inspectInstance(dbB, dedupKey);
    const { converged, reasons } = verdictFor({ a, b, expectedValue });

    const evidence = {
      marker: args.marker,
      dedupKey,
      expectedValue,
      a: { dir: args.aDir, ...a },
      b: { dir: args.bDir, ...b },
      reasons,
    };
    if (!converged) {
      evidence.b.quarantine = readQuarantine(dbB);
      evidence.a.deadLetters = readDeadLetters(dbA);
    }

    process.stdout.write(`${converged ? 'CONVERGED' : 'NOT-CONVERGED'}\n`);
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    return converged ? EXIT.CONVERGED : EXIT.NOT_CONVERGED;
  } catch (error) {
    process.stderr.write(`${error.code || CODES.DB_UNREADABLE}: ${error.message}\n`);
    return error.exitCode || EXIT.IO;
  } finally {
    for (const handle of [dbA, dbB]) {
      if (handle) { try { handle.close(); } catch (_) { /* best effort */ } }
    }
  }
}

module.exports = {
  CODES,
  EXIT,
  VerifyError,
  parseArgs,
  openReadOnly,
  inspectInstance,
  readQuarantine,
  readDeadLetters,
  verdictFor,
  main,
};

if (require.main === module) {
  process.exitCode = main();
}
