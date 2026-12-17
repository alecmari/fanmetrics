#!/usr/bin/env node
'use strict';

// scripts/platform-migrations-preflight.mjs — UNIT D4-PREFLIGHT.
//
// Fail-closed preflight + apply-plan manifest generator for
// `supabase/platform-migrations/`, the ONLY platform migration stream for
// the Team Platform cloud schema (sa-staging / sa-prod), per
// docs/team-platform/BUILD-PLAN-AMENDMENTS.md §M.6 and the directory's own
// README.md.
//
// ORDERING RULE THIS TOOL IMPLEMENTS (quoted from
// supabase/platform-migrations/README.md, rule 1, itself invoking
// BUILD-PLAN-AMENDMENTS.md §M.4):
//
//   "Ordered files. Migrations are numbered `NNNN_*.sql`, applied in
//   ascending order. Never renumber or rewrite an already-applied file — add
//   a new `NNNN` instead, except for the pre-baseline reset window
//   explicitly permitted by §M.4 (staging only, only while every table is
//   empty and zero policies exist)."
//
// §M.4's own text (BUILD-PLAN-AMENDMENTS.md §M.4, "Pre-baseline reset
// rule"): "until U1.2 lands, sa-staging may be dropped-and-reapplied to keep
// ONE canonical 0001 — permitted ONLY while every table is empty and zero
// policies exist; NEVER on prod. The rev-1 apply of 2026-07-09 is reset
// under this rule."
//
// Per the same rule the stream's ordinal floor is fixed at 0001 forever —
// the reset window lets the *contents* of 0001 be rebaselined, it never
// lets 0001 itself be retired or renumbered away. This tool enforces that
// literally: ordinal 1 is the only legal floor (§M.4).
//
// Owner ruling (D-4, 2026-08-03): 0001_team_platform_foundation.sql rev 2 is
// the sole schema source of truth for sa-staging; the three-entry live
// history (rev-1 apply -> reset -> rev-2 apply) is the accepted intentional
// rev-2 rebaseline. This tool encodes that ruling as a static rebaseline
// block in its output manifest — it does not re-derive it live, and it does
// NOT talk to any network or database. `supabase/migrations/` (the frozen
// legacy mesh relay stream) is disjoint and is never read or referenced by
// this tool as an applicable source. Because the rebaseline block asserts a
// specific file is the schema source of truth, this tool refuses to emit it
// unless that exact file is actually present in the inventory (see EXIT.
// CANONICAL_0001_MISSING below) — the claim must be backed by what's on
// disk, not just asserted.
//
// THIS TOOL HAS NO APPLY MODE. It only inspects the local migration
// directory and (optionally) writes a manifest file. A future apply
// mechanism must consume this manifest and independently re-verify the
// project ref and the migration inventory itself before touching any
// database — this tool's manifest is evidence, not authorization.
//
// ARGV IS A STRICT ALLOWLIST. The only arguments this tool recognizes at
// all are the flags documented below. Anything else — unknown flags,
// abbreviations, bare positionals, "apply"-shaped words, whatever — is
// refused before any other work happens (EXIT.UNRECOGNIZED_ARGUMENT). This
// is deliberately structural rather than a denylist of apply-sounding
// words: a denylist only ever covers the spellings someone thought of.
//
// Recognized flags (each takes `--flag VALUE` or `--flag=VALUE`):
//   --project-ref VALUE          required; the ref this run targets
//   --expect-ref VALUE           optional; must agree with
//                                 PLATFORM_PROJECT_REF if both are set
//   --out VALUE                  optional; manifest output path
//   --expect-0001-digest VALUE   optional; must equal the measured sha256
//                                 of 0001_team_platform_foundation.sql
//
// Exit codes (all nonzero exits are distinct so a caller can branch on
// failure mode without parsing stderr text):
//   0  success — manifest emitted
//   10 missing --project-ref, or a recognized flag's value is missing,
//      empty after trim, or looks like another flag (begins with '-')
//   11 missing expected-ref source (no --expect-ref and no
//      PLATFORM_PROJECT_REF env var)
//   12 --expect-ref and PLATFORM_PROJECT_REF are both present but disagree
//      after trim (conflicting expected-ref sources), OR the resolved
//      expected ref does not match --project-ref
//   13 unrecognized argument in argv (this tool refuses to run at all —
//      this is the ONLY way an apply-like or unknown flag gets rejected)
//   14 canonical stream directory does not exist, or is itself a symlink
//   15 canonical stream directory contains no migration files (empty
//      inventory)
//   16 a filename in the stream directory is not an allowed non-migration
//      file and does not match the canonical ^\d{4}_[a-z0-9_]+\.sql$
//      convention (includes ordinal 0000, case variants, and trailing
//      garbage), or a migration entry is a symlink
//   17 two files resolve to the same ordinal (duplicate)
//   18 the ordinals are not a contiguous ascending run starting at ordinal
//      1 — either the floor isn't 1 (ordinal floor violation, README rule
//      1 / §M.4: the stream never renumbers away 0001) or there's a hole
//      above the floor
//   19 the inventory does not contain 0001_team_platform_foundation.sql at
//      ordinal 0001 (the rebaseline block cannot be emitted truthfully), or
//      --expect-0001-digest was given and does not match the measured
//      sha256 of that file
//   20 a project-ref or expected-ref value does not match the canonical
//      Supabase project-ref shape: exactly 20 characters of [a-z0-9]. This
//      check is applied to the RAW, UNTRIMMED bytes of every reference
//      source (--project-ref, --expect-ref, PLATFORM_PROJECT_REF) — a
//      source carrying stray whitespace or any other deviation from the
//      shape is malformed and fails here rather than being silently
//      normalized into agreement with another source.
//   21 a recognized flag (--project-ref, --expect-ref, --out,
//      --expect-0001-digest) was given more than once in argv. This is an
//      argv ambiguity regardless of whether the repeated values agree —
//      identical repeats are refused exactly like conflicting ones, so
//      there is never a "which one wins" question to answer silently.

import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXIT = Object.freeze({
  MISSING_REF: 10,
  MISSING_EXPECT_REF: 11,
  REF_MISMATCH: 12,
  UNRECOGNIZED_ARGUMENT: 13,
  MISSING_DIR: 14,
  EMPTY_INVENTORY: 15,
  MALFORMED_FILENAME: 16,
  DUPLICATE_ORDINAL: 17,
  ORDINAL_FLOOR_VIOLATION: 18,
  CANONICAL_0001_MISSING: 19,
  MALFORMED_REF_SHAPE: 20,
  DUPLICATE_ARGUMENT: 21,
});

// Canonical migration filename: exactly four digits, underscore, lowercase
// alnum/underscore slug, lowercase `.sql`. No case variants, no trailing
// garbage — this is the ONLY shape a migration file is allowed to have.
const MIGRATION_FILENAME_RE = /^(\d{4})_[a-z0-9_]+\.sql$/;

// Files in the stream directory that are documentation, not migrations, and
// are therefore excluded from the inventory rather than treated as
// malformed migration filenames. Deliberately a short, explicit allowlist —
// anything not on it and not matching MIGRATION_FILENAME_RE is refused.
const NON_MIGRATION_ENTRIES = new Set(['README.md', '.gitkeep']);

const CANONICAL_0001_FILENAME = '0001_team_platform_foundation.sql';

// Supabase project-ref shape: exactly 20 lowercase alphanumeric characters.
const REF_SHAPE_RE = /^[a-z0-9]{20}$/;

const REBASELINE_BLOCK_TEMPLATE = Object.freeze({
  sole_schema_source_of_truth: `${CANONICAL_0001_FILENAME} (rev 2)`,
  accepted_live_history: Object.freeze([
    Object.freeze({ event: 'apply', file: CANONICAL_0001_FILENAME, revision: 1, target: 'sa-staging', date: '2026-07-09' }),
    Object.freeze({ event: 'reset', file: CANONICAL_0001_FILENAME, revision: 1, target: 'sa-staging', date: '2026-07-09', authority: 'BUILD-PLAN-AMENDMENTS.md §M.4 pre-baseline reset rule' }),
    Object.freeze({ event: 'apply', file: CANONICAL_0001_FILENAME, revision: 2, target: 'sa-staging', date: '2026-07-09' }),
  ]),
  owner_ruling: 'D-4 (2026-08-03): three-entry live history is the accepted intentional rev-2 rebaseline; supabase/migrations/** (frozen legacy mesh stream) is disjoint and never applied to this project.',
});

/**
 * Fail-closed result type: { ok: true, value } or { ok: false, code, reason }.
 */
function fail(code, reason) {
  return { ok: false, code, reason };
}

function ok(value) {
  return { ok: true, value };
}

// Flags this tool recognizes at all, and whether they take a value.
const RECOGNIZED_FLAGS = new Map([
  ['--project-ref', 'projectRef'],
  ['--expect-ref', 'expectRef'],
  ['--out', 'out'],
  ['--expect-0001-digest', 'expect0001Digest'],
]);

/**
 * Validate a flag's value per F2(b): missing, empty after trim, or
 * beginning with '-' (i.e. it looks like it swallowed the next flag) is
 * malformed.
 */
function isMalformedValue(value) {
  return value === undefined || value === null || value.trim().length === 0 || value.startsWith('-');
}

/**
 * Strict-allowlist argv parser. Returns a fail-closed result: either
 * { ok: true, value: opts } or { ok: false, code: UNRECOGNIZED_ARGUMENT |
 * DUPLICATE_ARGUMENT | MISSING_REF, reason }. The ONLY arguments this tool
 * ever accepts are the documented `--flag VALUE` / `--flag=VALUE` forms in
 * RECOGNIZED_FLAGS — anything else (unknown flags, abbreviations, bare
 * positionals, apply-like words) is refused here, before any other work
 * runs. Any recognized flag occurring more than once — regardless of
 * whether the repeated values agree — is refused as an argv ambiguity
 * before its value is even inspected; there is no last-value-wins
 * resolution anywhere in this parser.
 */
function parseArgv(argv) {
  const opts = { projectRef: null, expectRef: null, out: null, expect0001Digest: null };
  const seenFlags = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    const eqIndex = arg.indexOf('=');
    const flagName = eqIndex === -1 ? arg : arg.slice(0, eqIndex);
    const key = RECOGNIZED_FLAGS.get(flagName);

    if (!key) {
      return fail(EXIT.UNRECOGNIZED_ARGUMENT, `unrecognized argument: ${arg}`);
    }

    if (seenFlags.has(flagName)) {
      return fail(
        EXIT.DUPLICATE_ARGUMENT,
        `repeated-flag ambiguity: ${flagName} was given more than once (last-value-wins is not permitted)`,
      );
    }
    seenFlags.add(flagName);

    let value;
    if (eqIndex === -1) {
      value = argv[i + 1];
      i += 1;
    } else {
      value = arg.slice(eqIndex + 1);
    }

    if (isMalformedValue(value)) {
      return fail(EXIT.MISSING_REF, `malformed value for ${flagName}: missing, empty, or flag-shaped`);
    }

    opts[key] = value;
  }

  return ok(opts);
}

function validateRefShape(ref, label) {
  if (!REF_SHAPE_RE.test(ref)) {
    return fail(
      EXIT.MALFORMED_REF_SHAPE,
      `${label} does not match the canonical project-ref shape (20 chars, [a-z0-9]): ${JSON.stringify(ref)}`,
    );
  }
  return ok(true);
}

// NOTE: no source below is ever trimmed. Every reference source —
// --project-ref, --expect-ref, PLATFORM_PROJECT_REF — is validated and
// compared as its RAW, UNTRIMMED bytes. A source carrying whitespace (or
// any other deviation from the canonical shape) is malformed and fails via
// MALFORMED_REF_SHAPE; it must never be silently normalized into agreement
// with a clean source from elsewhere.
function checkRefs(opts, env) {
  if (!opts.projectRef) {
    return fail(EXIT.MISSING_REF, 'missing required --project-ref argument');
  }

  const projectRefShape = validateRefShape(opts.projectRef, '--project-ref');
  if (!projectRefShape.ok) return projectRefShape;

  const envRef = typeof env.PLATFORM_PROJECT_REF === 'string' ? env.PLATFORM_PROJECT_REF : null;
  const flagRef = opts.expectRef;
  const envPresent = envRef !== null && envRef.length > 0;
  const flagPresent = flagRef !== null && flagRef.length > 0;

  if (!envPresent && !flagPresent) {
    return fail(
      EXIT.MISSING_EXPECT_REF,
      'missing expected-ref source: provide --expect-ref or set PLATFORM_PROJECT_REF',
    );
  }

  if (envPresent) {
    const envShape = validateRefShape(envRef, 'PLATFORM_PROJECT_REF');
    if (!envShape.ok) return envShape;
  }

  if (flagPresent) {
    const flagShape = validateRefShape(flagRef, '--expect-ref');
    if (!flagShape.ok) return flagShape;
  }

  if (envPresent && flagPresent && envRef !== flagRef) {
    return fail(
      EXIT.REF_MISMATCH,
      `conflicting expected-ref sources: --expect-ref (${flagRef}) does not match PLATFORM_PROJECT_REF (${envRef})`,
    );
  }

  const expected = flagPresent ? flagRef : envRef;

  if (expected !== opts.projectRef) {
    return fail(
      EXIT.REF_MISMATCH,
      `--project-ref (${opts.projectRef}) does not match expected ref (${expected})`,
    );
  }

  return ok({ projectRef: opts.projectRef, expectedRef: expected });
}

/**
 * Resolve the canonical stream directory relative to the given repo root.
 */
function resolveStreamDir(repoRoot) {
  return join(repoRoot, 'supabase', 'platform-migrations');
}

/**
 * lstat (never follows symlinks) so a symlinked directory reads as
 * "not a canonical directory" rather than silently being followed.
 */
function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/**
 * Build the ordered apply-plan from the canonical stream directory.
 * Returns { ok, value: [{ filename, ordinal, sha256, byteSize }] } or a
 * fail-closed result.
 */
function buildInventory(streamDir) {
  const dirStat = lstatOrNull(streamDir);
  if (!dirStat) {
    return fail(EXIT.MISSING_DIR, `canonical stream directory does not exist: ${streamDir}`);
  }
  if (dirStat.isSymbolicLink()) {
    return fail(EXIT.MISSING_DIR, `canonical stream directory symlink is not canonical: ${streamDir}`);
  }
  if (!dirStat.isDirectory()) {
    return fail(EXIT.MISSING_DIR, `canonical stream directory does not exist: ${streamDir}`);
  }

  const allEntries = readdirSync(streamDir).sort();
  const migrationNames = [];

  for (const filename of allEntries) {
    if (NON_MIGRATION_ENTRIES.has(filename)) continue;

    const fullPath = join(streamDir, filename);
    const entryStat = lstatOrNull(fullPath);
    if (entryStat && entryStat.isSymbolicLink()) {
      return fail(EXIT.MALFORMED_FILENAME, `symlink is not canonical: ${filename}`);
    }

    if (!MIGRATION_FILENAME_RE.test(filename)) {
      return fail(
        EXIT.MALFORMED_FILENAME,
        `migration-like filename is malformed (must match ^\\d{4}_[a-z0-9_]+\\.sql$, no case variants or trailing garbage): ${filename}`,
      );
    }

    migrationNames.push(filename);
  }

  if (migrationNames.length === 0) {
    return fail(EXIT.EMPTY_INVENTORY, `canonical stream directory has no .sql migrations: ${streamDir}`);
  }

  const parsed = [];
  const seenOrdinals = new Map();

  for (const filename of migrationNames) {
    const match = MIGRATION_FILENAME_RE.exec(filename);
    const ordinalText = match[1];
    const ordinal = Number.parseInt(ordinalText, 10);

    if (ordinal === 0) {
      return fail(EXIT.MALFORMED_FILENAME, `ordinal 0000 is always malformed: ${filename}`);
    }

    if (seenOrdinals.has(ordinal)) {
      return fail(
        EXIT.DUPLICATE_ORDINAL,
        `duplicate ordinal ${ordinalText}: ${seenOrdinals.get(ordinal)} and ${filename}`,
      );
    }
    seenOrdinals.set(ordinal, filename);

    const fullPath = join(streamDir, filename);
    const contents = readFileSync(fullPath);
    const sha256 = createHash('sha256').update(contents).digest('hex');

    parsed.push({
      filename,
      ordinal,
      sha256,
      byteSize: contents.length,
    });
  }

  parsed.sort((a, b) => a.ordinal - b.ordinal);

  // Floor + contiguity: the ordinal floor is fixed at 1 forever (README
  // rule 1 / §M.4 — the pre-baseline reset window may rebaseline 0001's
  // *contents*, it never renumbers or retires 0001 itself), and above that
  // floor there can be no hole.
  for (let i = 0; i < parsed.length; i += 1) {
    const expected = i + 1;
    if (parsed[i].ordinal !== expected) {
      if (i === 0) {
        return fail(
          EXIT.ORDINAL_FLOOR_VIOLATION,
          `ordinal floor violation: first migration must be ordinal 0001 (README.md rule 1 / ` +
            `BUILD-PLAN-AMENDMENTS.md §M.4 — never renumber away 0001), found ${parsed[i].filename}`,
        );
      }
      return fail(
        EXIT.ORDINAL_FLOOR_VIOLATION,
        `ordinal gap detected: expected ${expected}, found ${parsed[i].ordinal} at ${parsed[i].filename}`,
      );
    }
  }

  return ok(parsed);
}

/**
 * Verify the rebaseline block's claim is backed by what's actually in the
 * inventory: 0001_team_platform_foundation.sql must be present at ordinal
 * 1, and (if given) --expect-0001-digest must match its measured sha256.
 */
function verifyCanonical0001(migrations, expect0001Digest) {
  const entry = migrations.find((m) => m.ordinal === 1);
  if (!entry || entry.filename !== CANONICAL_0001_FILENAME) {
    return fail(
      EXIT.CANONICAL_0001_MISSING,
      `canonical rev-2 schema source missing: inventory does not contain ${CANONICAL_0001_FILENAME} at ordinal 0001`,
    );
  }

  if (expect0001Digest !== null) {
    const trimmed = expect0001Digest.trim();
    if (trimmed !== entry.sha256) {
      return fail(
        EXIT.CANONICAL_0001_MISSING,
        `--expect-0001-digest (${trimmed}) does not match measured sha256 of ${CANONICAL_0001_FILENAME} (${entry.sha256})`,
      );
    }
  }

  return ok(entry);
}

function buildManifest({ projectRef, migrations, streamDir, canonical0001 }) {
  return {
    tool: 'platform-migrations-preflight',
    generatedAt: new Date().toISOString(),
    projectRef,
    streamDir,
    orderingRule:
      'Ordered files. Migrations are numbered NNNN_*.sql, applied in ascending order. ' +
      'Never renumber or rewrite an already-applied file — add a new NNNN instead, except ' +
      'for the pre-baseline reset window explicitly permitted by §M.4 (staging only, only ' +
      'while every table is empty and zero policies exist).',
    applyMode: 'NONE — this tool has no apply capability; a future apply mechanism must ' +
      'consume this manifest and independently re-verify --project-ref/--expect-ref and ' +
      're-derive the inventory (filenames, ordinals, sha256, byte sizes) itself before ' +
      'touching any database. This manifest is evidence, not authorization.',
    rebaseline: {
      ...REBASELINE_BLOCK_TEMPLATE,
      measured_sha256: canonical0001.sha256,
    },
    migrations,
  };
}

/**
 * Pure entry point usable from tests: given argv (without the node/script
 * prefix), env, and repoRoot, returns { ok, value: manifest, code, reason }
 * without touching stdout or process.exit. I/O (printing/writing/exiting)
 * is the caller's job.
 */
function run(argv, env, repoRoot) {
  const parsed = parseArgv(argv);
  if (!parsed.ok) return parsed;
  const opts = parsed.value;

  const refResult = checkRefs(opts, env);
  if (!refResult.ok) return refResult;

  const streamDir = resolveStreamDir(repoRoot);
  const inventoryResult = buildInventory(streamDir);
  if (!inventoryResult.ok) return inventoryResult;

  const canonicalResult = verifyCanonical0001(inventoryResult.value, opts.expect0001Digest);
  if (!canonicalResult.ok) return canonicalResult;

  const manifest = buildManifest({
    projectRef: refResult.value.projectRef,
    migrations: inventoryResult.value,
    streamDir,
    canonical0001: canonicalResult.value,
  });

  return ok({ manifest, out: opts.out });
}

function main() {
  const argv = process.argv.slice(2);
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = run(argv, process.env, repoRoot);

  if (!result.ok) {
    process.stderr.write(`preflight failed [exit ${result.code}]: ${result.reason}\n`);
    process.exitCode = result.code;
    return;
  }

  const { manifest, out } = result.value;
  const json = JSON.stringify(manifest, null, 2);
  if (out) {
    writeFileSync(out, `${json}\n`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

const isEntryPoint = (() => {
  try {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();

if (isEntryPoint) {
  main();
}

export {
  EXIT,
  parseArgv,
  checkRefs,
  resolveStreamDir,
  buildInventory,
  verifyCanonical0001,
  buildManifest,
  run,
};
