'use strict';

// tests/platform-migrations-preflight.test.js — UNIT D4-PREFLIGHT.
//
// Covers scripts/platform-migrations-preflight.mjs: happy-path manifest
// correctness (sha256 verified against tests/fixtures/
// platform-migrations-preflight/happy/**), every fail-closed branch with
// its LITERAL numeric exit code, and a handful of real-CLI tests that spawn
// `node` on the script itself (both relative and absolute script paths) so
// the argv/exitCode wiring in main() is exercised too, not just the pure
// run() function.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const FIXTURES = path.join(__dirname, 'fixtures', 'platform-migrations-preflight');
const SCRIPT_ABS = path.join(__dirname, '..', 'scripts', 'platform-migrations-preflight.mjs');

async function loadModule() {
  const modUrl = require('url').pathToFileURL(SCRIPT_ABS).href;
  return import(modUrl);
}

// Real project refs from supabase/platform-migrations/README.md's
// application ledger — 20 lowercase-alnum chars, the canonical Supabase
// project-ref shape, so ref-shape validation doesn't reject the fixtures.
const STAGING_REF = 'zzfakestagingrefabcd';
const PROD_REF = 'zzfakeprodrefabcdefg';

const BASE_ARGV = ['--project-ref', STAGING_REF];
const BASE_ENV = { PLATFORM_PROJECT_REF: STAGING_REF };

test('platform-migrations-preflight', async (t) => {
  const mod = await loadModule();
  const { EXIT, run } = mod;

  await t.test('happy path: manifest correctness with sha256 verified against fixtures', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const result = run(BASE_ARGV, BASE_ENV, repoRoot);

    assert.equal(result.ok, true, 'expected success on well-formed fixture stream');
    const { manifest } = result.value;

    assert.equal(manifest.projectRef, STAGING_REF);
    assert.equal(manifest.applyMode.startsWith('NONE'), true);
    assert.equal(
      manifest.orderingRule,
      'Ordered files. Migrations are numbered NNNN_*.sql, applied in ascending order. ' +
        'Never renumber or rewrite an already-applied file — add a new NNNN instead, except ' +
        'for the pre-baseline reset window explicitly permitted by §M.4 (staging only, only ' +
        'while every table is empty and zero policies exist).',
    );

    assert.equal(manifest.rebaseline.sole_schema_source_of_truth, '0001_team_platform_foundation.sql (rev 2)');
    assert.equal(manifest.rebaseline.accepted_live_history.length, 3);
    assert.equal(manifest.rebaseline.accepted_live_history[0].event, 'apply');
    assert.equal(manifest.rebaseline.accepted_live_history[1].event, 'reset');
    assert.equal(manifest.rebaseline.accepted_live_history[2].event, 'apply');

    assert.equal(manifest.migrations.length, 2);

    const [first, second] = manifest.migrations;
    assert.equal(first.filename, '0001_team_platform_foundation.sql');
    assert.equal(first.ordinal, 1);
    assert.equal(first.byteSize, 135);
    assert.equal(
      first.sha256,
      'c346f5476f85fa55576c28fac903b9fc79140280648943ef07144862521d4fe2',
    );
    // The rebaseline block's measured_sha256 must be the ACTUAL measured
    // digest of the canonical 0001 file, not a hardcoded claim.
    assert.equal(manifest.rebaseline.measured_sha256, first.sha256);

    assert.equal(second.filename, '0002_next.sql');
    assert.equal(second.ordinal, 2);
    assert.equal(second.byteSize, 89);
    assert.equal(
      second.sha256,
      'dc14d96a94ca859d0a87407a64bd51835869daa541523bf35be98ef79545c972',
    );

    // Independently recompute the digests straight off disk so the test
    // does not merely assert against the same hashing code under test.
    for (const entry of manifest.migrations) {
      const filePath = path.join(repoRoot, 'supabase', 'platform-migrations', entry.filename);
      const contents = fs.readFileSync(filePath);
      const recomputed = crypto.createHash('sha256').update(contents).digest('hex');
      assert.equal(entry.sha256, recomputed, `sha256 mismatch for ${entry.filename}`);
      assert.equal(entry.byteSize, contents.length, `byte size mismatch for ${entry.filename}`);
    }
  });

  await t.test('happy path: --expect-0001-digest matching the measured digest still succeeds', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const digest = 'c346f5476f85fa55576c28fac903b9fc79140280648943ef07144862521d4fe2';
    const result = run([...BASE_ARGV, '--expect-0001-digest', digest], BASE_ENV, repoRoot);
    assert.equal(result.ok, true);
  });

  await t.test('fail-closed: --expect-0001-digest mismatch (exit 19)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const result = run([...BASE_ARGV, '--expect-0001-digest', 'deadbeef'], BASE_ENV, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 19);
    assert.equal(result.code, EXIT.CANONICAL_0001_MISSING);
  });

  await t.test('fail-closed: missing --project-ref (exit 10)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const result = run([], BASE_ENV, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 10);
    assert.equal(result.code, EXIT.MISSING_REF);
  });

  await t.test('fail-closed: no expected-ref source (no --expect-ref, no env var) (exit 11)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const result = run(['--project-ref', STAGING_REF], {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 11);
    assert.equal(result.code, EXIT.MISSING_EXPECT_REF);
  });

  await t.test('fail-closed: --project-ref and expected ref (via env) mismatch (exit 12)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const result = run(
      ['--project-ref', STAGING_REF],
      { PLATFORM_PROJECT_REF: PROD_REF },
      repoRoot,
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, 12);
    assert.equal(result.code, EXIT.REF_MISMATCH);
  });

  await t.test('fail-closed: --expect-ref flag mismatch against --project-ref (env absent) (exit 12)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const result = run(
      ['--project-ref', STAGING_REF, '--expect-ref', PROD_REF],
      {},
      repoRoot,
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, 12);
  });

  await t.test('fail-closed: conflicting expected-ref sources — env and flag disagree (exit 12)', () => {
    // F2(a): previously --expect-ref silently overrode a conflicting
    // PLATFORM_PROJECT_REF. Now both sources being present and disagreeing
    // is refused outright, even though --project-ref itself might agree
    // with one of them.
    const repoRoot = path.join(FIXTURES, 'happy');
    const result = run(
      ['--project-ref', STAGING_REF, '--expect-ref', STAGING_REF],
      { PLATFORM_PROJECT_REF: PROD_REF },
      repoRoot,
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, 12);
    assert.match(result.reason, /conflicting expected-ref sources/);
  });

  await t.test('fail-closed: whitespace-only ref is malformed, not a silent pass (exit 10)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const result = run(['--project-ref', '   '], BASE_ENV, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 10);
  });

  await t.test('fail-closed: ref shape invalid — not 20 chars of [a-z0-9] (exit 20)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const result = run(['--project-ref', 'not-a-valid-ref-shape'], BASE_ENV, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 20);
    assert.equal(result.code, EXIT.MALFORMED_REF_SHAPE);
  });

  // --- Round-3 regression: reviewer repro for FINDING 1 (trim-before-compare
  // defeated the byte-equal rule). A clean argv ref must NOT silently
  // reconcile with an env value that carries a trailing space — no source is
  // ever trimmed, so the whitespace-carrying env source is malformed and
  // fails closed via MALFORMED_REF_SHAPE, not a silent pass.
  await t.test('fail-closed: env ref carries trailing whitespace — no trim-before-compare (exit 20)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const s = STAGING_REF;
    const result = run(['--project-ref', s, '--expect-ref', s], { PLATFORM_PROJECT_REF: `${s} ` }, repoRoot);
    assert.equal(result.ok, false, 'a whitespace-carrying env ref must fail closed, not reconcile silently');
    assert.equal(result.code, 20);
    assert.equal(result.code, EXIT.MALFORMED_REF_SHAPE);
  });

  await t.test('fail-closed: --expect-ref carries trailing whitespace — no trim-before-compare (exit 20)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const s = STAGING_REF;
    const result = run(['--project-ref', s, '--expect-ref', `${s} `], {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 20);
    assert.equal(result.code, EXIT.MALFORMED_REF_SHAPE);
  });

  await t.test('fail-closed: --project-ref carries leading whitespace — no trim-before-compare (exit 20)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const s = STAGING_REF;
    const result = run([`--project-ref`, ` ${s}`, '--expect-ref', s], {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 20);
    assert.equal(result.code, EXIT.MALFORMED_REF_SHAPE);
  });

  await t.test('happy path: two well-formed, byte-identical ref sources still succeed', () => {
    // Sanity check that removing trimming did not break the ordinary
    // matching case — raw bytes are already equal here, no whitespace.
    const repoRoot = path.join(FIXTURES, 'happy');
    const s = STAGING_REF;
    const result = run(['--project-ref', s, '--expect-ref', s], { PLATFORM_PROJECT_REF: s }, repoRoot);
    assert.equal(result.ok, true);
  });

  // --- Round-3 regression: reviewer repro for FINDING 2 (repeated
  // --project-ref resolved last-value-wins). Any repeat of a recognized
  // flag is an argv ambiguity, fail-closed, regardless of whether the
  // values agree.
  await t.test('fail-closed: repeated --project-ref is an argv ambiguity, not last-value-wins (exit 21)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const WRONG = PROD_REF;
    const RIGHT = STAGING_REF;
    const result = run(
      ['--project-ref', WRONG, '--project-ref', RIGHT, '--expect-ref', RIGHT],
      {},
      repoRoot,
    );
    assert.equal(result.ok, false, 'a repeated --project-ref must never resolve to a silent success');
    assert.equal(result.code, 21);
    assert.equal(result.code, EXIT.DUPLICATE_ARGUMENT);
  });

  await t.test('fail-closed: repeated flag with IDENTICAL values is still an argv ambiguity (exit 21)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const s = STAGING_REF;
    const result = run(['--project-ref', s, '--project-ref', s, '--expect-ref', s], {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 21);
    assert.equal(result.code, EXIT.DUPLICATE_ARGUMENT);
  });

  await t.test('fail-closed: repeated --expect-ref is an argv ambiguity (exit 21)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const s = STAGING_REF;
    const result = run(['--project-ref', s, '--expect-ref', s, '--expect-ref', s], {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 21);
    assert.equal(result.code, EXIT.DUPLICATE_ARGUMENT);
  });

  await t.test('fail-closed: repeated flag using the "=" form is still detected (exit 21)', () => {
    const repoRoot = path.join(FIXTURES, 'happy');
    const s = STAGING_REF;
    const result = run([`--project-ref=${s}`, `--project-ref=${s}`, '--expect-ref', s], {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 21);
    assert.equal(result.code, EXIT.DUPLICATE_ARGUMENT);
  });

  for (const badArg of ['-a', '--force', 'apply', 'execute', '--apply', '--apply-force']) {
    await t.test(`fail-closed: unrecognized/apply-like argument "${badArg}" is refused (exit 13)`, () => {
      const repoRoot = path.join(FIXTURES, 'happy');
      const result = run([...BASE_ARGV, '--expect-ref', STAGING_REF, badArg], {}, repoRoot);
      assert.equal(result.ok, false);
      assert.equal(result.code, 13);
      assert.equal(result.code, EXIT.UNRECOGNIZED_ARGUMENT);
    });
  }

  await t.test('fail-closed: unrecognized argument refused even with no ref args at all (exit 13)', () => {
    // The allowlist check runs before ref validation so a caller cannot
    // dodge it by also omitting --project-ref.
    const result = run(['--push'], {}, path.join(FIXTURES, 'happy'));
    assert.equal(result.ok, false);
    assert.equal(result.code, 13);
  });

  await t.test('fail-closed: "--project-ref --expect-ref foo" cannot eat the next flag as a value (exit 10)', () => {
    // F2(b): a flag value that begins with '-' is malformed rather than
    // silently swallowed as the value of the preceding flag.
    const result = run(['--project-ref', '--expect-ref', 'foo'], {}, path.join(FIXTURES, 'happy'));
    assert.equal(result.ok, false);
    assert.equal(result.code, 10);
  });

  await t.test('fail-closed: canonical stream directory missing (exit 14)', () => {
    const repoRoot = path.join(FIXTURES, 'missing-dir');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 14);
    assert.equal(result.code, EXIT.MISSING_DIR);
  });

  await t.test('fail-closed: canonical stream directory is a symlink (exit 14)', () => {
    const repoRoot = path.join(FIXTURES, 'symlink-dir');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 14);
  });

  await t.test('fail-closed: a migration-named entry is a symlink (exit 16)', () => {
    const repoRoot = path.join(FIXTURES, 'symlink-entry');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 16);
  });

  await t.test('fail-closed: canonical stream directory empty (no .sql files) (exit 15)', () => {
    const repoRoot = path.join(FIXTURES, 'empty');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 15);
    assert.equal(result.code, EXIT.EMPTY_INVENTORY);
  });

  await t.test('fail-closed: unparseable filename (exit 16)', () => {
    const repoRoot = path.join(FIXTURES, 'unparseable');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 16);
    assert.equal(result.code, EXIT.MALFORMED_FILENAME);
  });

  await t.test('fail-closed: migration-like name with uppercase suffix is not silently omitted (exit 16)', () => {
    const repoRoot = path.join(FIXTURES, 'case-variant');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 16);
  });

  await t.test('fail-closed: migration-like name with trailing garbage is not silently omitted (exit 16)', () => {
    const repoRoot = path.join(FIXTURES, 'trailing-garbage');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 16);
  });

  await t.test('fail-closed: ordinal 0000 is always malformed (exit 16)', () => {
    const repoRoot = path.join(FIXTURES, 'zero-ordinal');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 16);
  });

  await t.test('fail-closed: duplicate ordinal (exit 17)', () => {
    const repoRoot = path.join(FIXTURES, 'duplicate');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 17);
    assert.equal(result.code, EXIT.DUPLICATE_ORDINAL);
  });

  await t.test('fail-closed: ordinal gap above the floor (exit 18)', () => {
    const repoRoot = path.join(FIXTURES, 'gap');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 18);
    assert.equal(result.code, EXIT.ORDINAL_FLOOR_VIOLATION);
  });

  await t.test('fail-closed: ordinal floor is not 1 — 0001 "retired" (exit 18)', () => {
    const repoRoot = path.join(FIXTURES, 'floor-violation');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 18);
    assert.match(result.reason, /ordinal floor violation/);
  });

  await t.test('fail-closed: inventory lacks canonical 0001 filename (exit 19)', () => {
    const repoRoot = path.join(FIXTURES, 'missing-canonical-0001');
    const result = run(BASE_ARGV.concat(['--expect-ref', STAGING_REF]), {}, repoRoot);
    assert.equal(result.ok, false);
    assert.equal(result.code, 19);
    assert.equal(result.code, EXIT.CANONICAL_0001_MISSING);
  });

  await t.test('every EXIT code used above is a distinct nonzero integer', () => {
    const values = Object.values(EXIT);
    assert.equal(values.length, new Set(values).size, 'EXIT codes must be unique');
    for (const value of values) {
      assert.equal(typeof value, 'number');
      assert.notEqual(value, 0);
    }
    assert.deepEqual(
      [...values].sort((a, b) => a - b),
      [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
    );
  });
});

// --- Real-CLI tests: spawn `node` on the script itself -------------------
//
// These exercise main()/process.exitCode/stderr wiring, not just the pure
// run() function, and cover both a relative and an absolute script path.

function runCli(scriptPath, args, options) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    ...options,
  });
}

// os.tmpdir() on macOS resolves to /var/folders/... which is itself a
// symlink to /private/var/folders/...; Node's import.meta.url canonicalizes
// symlinked path segments while process.argv[1] does not, which breaks the
// script's `isEntryPoint` self-check when spawned from an unresolved tmp
// path. Realpath the scratch dir so process.argv[1] and import.meta.url
// agree, same as any real invocation would.
function mkScratchDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(), prefix)));
}

test('platform-migrations-preflight — real CLI (spawned)', async (t) => {
  const relativeScript = path.relative(process.cwd(), SCRIPT_ABS);

  await t.test('absolute path: missing --project-ref exits 10', () => {
    const result = runCli(SCRIPT_ABS, [], { env: { ...process.env, PLATFORM_PROJECT_REF: STAGING_REF } });
    assert.equal(result.status, 10);
    assert.match(result.stderr, /exit 10/);
  });

  await t.test('relative path: missing --project-ref exits 10', () => {
    const result = runCli(relativeScript, [], { env: { ...process.env, PLATFORM_PROJECT_REF: STAGING_REF } });
    assert.equal(result.status, 10);
  });

  await t.test('absolute path: unrecognized argument exits 13', () => {
    const result = runCli(
      SCRIPT_ABS,
      ['--project-ref', STAGING_REF, '--expect-ref', STAGING_REF, '--force'],
      { env: { ...process.env, PLATFORM_PROJECT_REF: undefined } },
    );
    assert.equal(result.status, 13);
  });

  await t.test('relative path: unrecognized argument exits 13', () => {
    const result = runCli(
      relativeScript,
      ['--project-ref', STAGING_REF, '--expect-ref', STAGING_REF, 'apply'],
      { env: { ...process.env, PLATFORM_PROJECT_REF: undefined } },
    );
    assert.equal(result.status, 13);
  });

  await t.test('absolute path: floor violation exits 18', () => {
    // The script derives repoRoot from its own on-disk location (one level
    // up from scripts/), so to spawn it against a fixture repo root we copy
    // the script alongside a synthetic supabase/platform-migrations/ tree
    // in a scratch temp dir, rather than pointing it at the fixtures dir.
    const tmpRoot = mkScratchDir('d4-preflight-cli-');
    fs.mkdirSync(path.join(tmpRoot, 'supabase', 'platform-migrations'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'supabase', 'platform-migrations', '0002_x.sql'), 'select 1;\n');
    fs.writeFileSync(path.join(tmpRoot, 'supabase', 'platform-migrations', '0003_y.sql'), 'select 2;\n');
    const tmpScript = path.join(tmpRoot, 'scripts', 'platform-migrations-preflight.mjs');
    fs.mkdirSync(path.dirname(tmpScript), { recursive: true });
    fs.copyFileSync(SCRIPT_ABS, tmpScript);
    const result = runCli(tmpScript, ['--project-ref', STAGING_REF, '--expect-ref', STAGING_REF]);
    assert.equal(result.status, 18);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  await t.test('real CLI: env ref with trailing whitespace fails closed, does not trim-before-compare (exit 20)', () => {
    // Round-3 regression for FINDING 1, spawned through the real CLI (not
    // just the pure run() function) so the argv/env/exitCode wiring is
    // exercised too.
    const result = runCli(
      SCRIPT_ABS,
      ['--project-ref', STAGING_REF, '--expect-ref', STAGING_REF],
      { env: { ...process.env, PLATFORM_PROJECT_REF: `${STAGING_REF} ` } },
    );
    assert.equal(result.status, 20);
    assert.match(result.stderr, /exit 20/);
  });

  await t.test('real CLI: repeated --project-ref is refused, not last-value-wins (exit 21)', () => {
    // Round-3 regression for FINDING 2, spawned through the real CLI.
    const WRONG = PROD_REF;
    const RIGHT = STAGING_REF;
    const result = runCli(
      SCRIPT_ABS,
      ['--project-ref', WRONG, '--project-ref', RIGHT, '--expect-ref', RIGHT],
      { env: { ...process.env, PLATFORM_PROJECT_REF: undefined } },
    );
    assert.equal(result.status, 21);
    assert.match(result.stderr, /exit 21/);
  });

  await t.test('happy path: parseable JSON manifest on stdout, exit 0 (absolute and relative)', () => {
    const tmpRoot = mkScratchDir('d4-preflight-cli-happy-');
    fs.mkdirSync(path.join(tmpRoot, 'supabase', 'platform-migrations'), { recursive: true });
    fs.copyFileSync(
      path.join(FIXTURES, 'happy', 'supabase', 'platform-migrations', '0001_team_platform_foundation.sql'),
      path.join(tmpRoot, 'supabase', 'platform-migrations', '0001_team_platform_foundation.sql'),
    );
    const tmpScript = path.join(tmpRoot, 'scripts', 'platform-migrations-preflight.mjs');
    fs.mkdirSync(path.dirname(tmpScript), { recursive: true });
    fs.copyFileSync(SCRIPT_ABS, tmpScript);

    const absResult = runCli(tmpScript, ['--project-ref', STAGING_REF, '--expect-ref', STAGING_REF]);
    assert.equal(absResult.status, 0);
    const absManifest = JSON.parse(absResult.stdout);
    assert.equal(absManifest.projectRef, STAGING_REF);

    const relScript = path.relative(process.cwd(), tmpScript);
    const relResult = runCli(relScript, ['--project-ref', STAGING_REF, '--expect-ref', STAGING_REF]);
    assert.equal(relResult.status, 0);
    const relManifest = JSON.parse(relResult.stdout);
    assert.equal(relManifest.projectRef, STAGING_REF);

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
});
