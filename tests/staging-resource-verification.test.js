'use strict';

// Stage 1.2 step 6 — "Build a local package or exercise the before-build staging
// helper and inspect the resource without printing secrets to logs" — via its
// LOCAL arm, plus the step-5 clause "packaged-resource resolution"
// (docs/alpha/INTERNAL-IMPLEMENTATION-BREAKDOWN-v1.3.md, §1.2).
//
// What was already covered elsewhere (and is NOT restated here):
//   - the staged file is created, and the REPLACE_ME fallback parses back as
//     "unconfigured" → tests/mesh-relay-client.test.js;
//   - the real .env.mesh.client is copied through → same file;
//   - extraResources sources the staged file, not the gitignored secret → same file;
//   - every reason path of describeRelayConfig → tests/relay-config-fail-loud.test.js
//     (all of which pin `searchPaths`, so none of them exercise the DEFAULT
//     candidate list, and therefore none of them exercise the packaged
//     Resources/.env.mesh lookup).
//
// What this file adds:
//   1. The INSPECTION half of step 6, mechanized: the staged resource is read and
//      checked to carry ONLY client-safe key NAMES, against a FIXED literal
//      allow-list declared in this file (never against the source's own names,
//      and never against the production constant — otherwise widening the
//      allow-list in `build/beforeBuild.js` would silently widen the test too).
//      `SUPABASE_SECRET_KEY` must never appear by name.
//   2. The REAL-source arm is now an ENFORCED invariant, not an inherited one:
//      C-6-F1 made `stageMeshRelayConfig` fail-closed, so a polluted
//      `.env.mesh.client` throws and stages nothing instead of being copied
//      verbatim into the packaged resource. Both halves are pinned below — the
//      refusal, and the legitimate two-key source still staging green.
//   3. Step 5d, packaged-resource resolution: a file at
//      `process.resourcesPath/.env.mesh` — the exact location electron-builder's
//      extraResources entry lands the staged file — is found by the DEFAULT
//      candidate list, in both its configured and its REPLACE_ME shape.
//   4. C-6-F2: the refusal holds under EVERY line terminator (LF, CRLF, CR,
//      U+2028, U+2029, U+0085), the staged bytes come from the same canonical
//      split the guard used, and the refusal message and `err.keyNames` carry
//      no VALUE-side substring for a table of hostile sources.
//   5. C-6-F2 round 2: NO source byte is passed through. The staged file is a
//      canonical reconstruction of the vetted assignments (asserted byte for
//      byte), a commented server-only key is refused rather than shipped, and
//      any other unstageable line stops the build instead of being silently
//      dropped. C-6-F4 narrows the comment half: a comment carrying a
//      key-name-shaped assignment still refuses, a PROSE comment is accepted and
//      discarded (asserted on the staged bytes, which must not contain it).
//   6. C-6-F3: the VALUE is vetted too, by the RUNTIME's own validators. Staging
//      refuses exactly the pairs `describeRelayConfig` refuses — asserted as an
//      agreement over a table rather than as a list of blessed shapes — and what
//      does stage reads back through the packaged-app path as `ok`.
//   7. C-6-F5: the CALLER CHECK's oracle. A refusal of the real
//      `.env.mesh.client` is a PASS only when the packaged runtime independently
//      calls the same file an owner-actionable configuration fault — a retired
//      project ref or a REPLACE_ME placeholder — and the diagnostic plus the
//      owner-action note are printed. Every other refusal stays RED. The build
//      guard is untouched: real builds still fail closed.
//   8. C-6-F6: the refusal's line numbers are CORROBORATED, not range-checked.
//      The check already holds the snapshot the gate refused, so it derives what
//      line each key is assigned on and demands exact agreement — a fabricated
//      or duplicated line number is no longer a well-shaped one, and a genuine
//      refusal a million lines into a file is no longer a malformed one.
//   9. C-6-F7: the element that is JUDGED is the element that is STORED. Reading
//      an untrusted diagnostic index once was not enough — the accessor doing
//      the answering could still substitute what the copy KEPT, by swapping
//      `Array.prototype.push` or by inheriting an index setter. The copy is now
//      built definitionally and read back, so a fabricated key/line pairing can
//      no longer be corroborated as a designed refusal.
//
// Secret hygiene of the test itself: no assertion prints file contents, and the
// only key material in this file is FABRICATED (see the fixture constants). The
// helper is exercised into an os.tmpdir() staging directory; nothing is written
// inside the checkout.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { stageMeshRelayConfig } = require('../build/beforeBuild');
const {
  describeRelayConfig, RELAY_CONFIG_REASONS,
  // EXPORT-ONLY helpers (see electron/team/relay-config.js), consumed here for
  // the same reason build/beforeBuild.js consumes them: reading a FILE's url /
  // anon-key text the way the runtime reads it, rather than re-deriving the
  // rule. C-6-F8 needs them for the per-field probe isolation below — with a
  // THIRD required field, isolating one of the other two by overriding it in
  // `env` is no longer enough on its own (see the probes in
  // `inspectMeshClientSource`).
  _parseEnvFile, _describeRelayUrl, _pick,
} = require('../electron/team/relay-config');

const REPO_ROOT = path.resolve(__dirname, '..');

// The only two key names that may ever reach a client-side resource
// (electron/team/relay-config.js "CLIENT-KEY POLICY"). Anything else in the
// staged file is a leak by definition.
//
// Deliberately a LITERAL declared here, not `require`d from build/beforeBuild.js:
// this is the independent oracle. If the production allow-list is ever widened,
// the staged-name assertions below must go red, which they cannot do if they
// read the same constant the helper does.
const CLIENT_SAFE_KEY_NAMES = new Set(['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF']);
// Named as a string so this file itself carries no secret, only the FORBIDDEN
// NAME we assert never appears.
const SERVER_ONLY_KEY_NAME = 'SUPABASE_SECRET_KEY';
// Inert, obviously-fake right-hand side for the pollution fixtures. Nothing
// sensitive exists in this file; this value is never asserted on or printed.
const FIXTURE_SECRET_VALUE = 'dummy-not-a-real-secret';

// Fabricated client-safe pair, shaped so relay-config accepts it: a bare
// `https://<ref>.supabase.co` origin plus a publishable key with a real-length
// body. Neither value exists in any project.
const FAKE_REF = 'zzfakestagingproject';
const FAKE_URL = `https://${FAKE_REF}.supabase.co`;
const FAKE_ANON_KEY = 'sb_publishable_zzfakeStagingKeyBody0123456789';

// C-6-F8 — THE BINDING DECLARATION.
//
// A `sb_publishable_…` key is opaque and proves nothing about its project, so
// the client config contract now REQUIRES an explicit `SUPABASE_PROJECT_REF`
// that is cross-checked against the ref SUPABASE_URL derives (see PROJECT-REF
// BINDING DECLARATION in electron/team/relay-config.js; the branch coverage is
// in tests/relay-project-binding.test.js). Every fixture in this file that is
// meant to reach the staged resource therefore declares its binding, and every
// oracle counts three names instead of two.
//
// Parameterized by terminator because the line-ending fixtures below build their
// sources out of one `eol` and the declaration has to arrive on the same footing
// as the other two assignments — a binding line that always used LF would test a
// source shape no operator would ever write.
const bindingLine = (eol = '\n', ref = FAKE_REF) => `SUPABASE_PROJECT_REF=${ref}${eol}`;
const BINDING_LINE = bindingLine();

// C-6-F2 round 2 — THE ORACLE FOR WHAT MAY BE STAGED.
//
// The staged resource is no longer any function of the source's BYTES; it is a
// canonical reconstruction of the assignments that passed the gate: the two
// allow-listed keys, `NAME=VALUE`, LF-terminated, in file order, trailing
// newline, and nothing else. Written out here as a literal so the expectation
// is stated independently of how the helper builds it — a helper that passed
// source bytes through (comments included: the C-6-F2 round-2 finding) cannot
// satisfy this for any source that is not already in exactly this shape.
const CANONICAL_RECONSTRUCTION = `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`;

// Byte-for-byte, reduced to a BOOLEAN before it reaches `assert` — the unit's
// "never print or assert on values" rule applies to assertion ARGUMENTS, so a
// failing `assert.equal(stagedText, expected)` (which would render both dotenv
// bodies in the diff) is not allowed even though both sides are fabricated.
function stagedBytesAreCanonical(stagedPath) {
  return fs.readFileSync(stagedPath).equals(Buffer.from(CANONICAL_RECONSTRUCTION, 'utf8'));
}

function tmpStagingDirs(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const repoRoot = path.join(dir, 'repo');
  const buildDir = path.join(dir, 'build');
  fs.mkdirSync(repoRoot);
  fs.mkdirSync(buildDir);
  return { dir, repoRoot, buildDir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// Every line terminator a dotenv-shaped file could carry. Declared here as an
// independent literal (never imported from build/beforeBuild.js) for the same
// reason as the allow-list: an oracle that reads the production regex cannot
// detect the production regex getting narrower.
//
// C-6-F2: round 2's oracle covered CR/LF/CRLF only, so it would have blessed a
// staged file whose assignments were separated by U+2028, U+2029 or U+0085 —
// exactly the bypass C-6-F2 closes.
const ALL_LINE_TERMINATORS = /\r\n|[\n\r\u2028\u2029\u0085]/;
// What the RUNTIME parser recognizes (electron/team/relay-config.js
// `_parseEnvFile`). Also an independent literal.
const RUNTIME_LINE_TERMINATORS = /\r?\n/;

// Key NAMES only — values are dropped before they can reach an assertion
// message or a failure diff.
function keyNamesIn(text, separator) {
  return String(text)
    .split(separator)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .filter((line) => line.includes('='))
    .map((line) => line.slice(0, line.indexOf('=')).trim())
    .filter((name) => name !== '');
}

function assignedKeyNames(filePath) {
  return keyNamesIn(fs.readFileSync(filePath, 'utf8'), ALL_LINE_TERMINATORS);
}

// ── C-6-F5 round 1: a scanned token is not automatically a printable name ────
//
// `assignedKeyNames` splits on EVERY terminator, which is the right oracle for a
// STAGED file built from fabricated fixtures: it is how a U+2028-separated
// bypass gets detected. But the caller check runs the same scan over the REAL,
// gitignored `.env.mesh.client`, and there the permissive split is a value-leak
// channel — the exact one `build/beforeBuild.js` closed with `reportableKeyName`.
// Under the RUNTIME parser (`\r?\n` only), everything after a bare CR / U+2028 /
// U+2029 / U+0085 is VALUE bytes; a scan that splits there carves an
// identifier-shaped token out of a value and hands it to an assertion message.
//
// Round 1 of this unit shipped exactly that: `SUPABASE_URL=<real value>\rX=…`
// made the caller check fail with "assigns a non-client-safe key name (X)",
// where X is a fragment of the real URL's value.
//
// So DETECTION keeps the permissive split — every candidate is still judged —
// while RENDERING is narrowed to what can be vouched for: a token is printed
// only when it is also a name the RUNTIME parser starts a line with AND is
// identifier-shaped. Anything else renders as a fixed literal. A token that is
// value-derived but happens to equal a genuine runtime-aligned key name reveals
// nothing beyond that key name, which the file already discloses on its own line.
const KEY_NAME_SHAPE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Distinct from the production `<unparseable-key>` on purpose: this is the TEST's
// own rendering decision, and the two must stay independently observable.
const UNVOUCHABLE_TOKEN = '<unvouchable-token>';

/**
 * Every assignment name a permissive scan finds, each paired with the string
 * that may be PRINTED for it.
 *
 * @returns {{name: string, printable: string}[]} `printable` is either the name
 *   itself (runtime-aligned and identifier-shaped) or UNVOUCHABLE_TOKEN. No
 *   right-hand side reaches either field.
 */
function scannedKeyNames(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const runtimeAligned = new Set(keyNamesIn(text, RUNTIME_LINE_TERMINATORS));
  return keyNamesIn(text, ALL_LINE_TERMINATORS).map((name) => ({
    name,
    printable:
      runtimeAligned.has(name) && KEY_NAME_SHAPE.test(name) ? name : UNVOUCHABLE_TOKEN,
  }));
}

// ── step 6: inspect the staged resource, names only ─────────────────────────

test('step 6: the staged placeholder resource carries ONLY client-safe key names', () => {
  const t = tmpStagingDirs('c6-stage-names-'); // repo has no .env.mesh.client
  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });

  assert.equal(fs.existsSync(stagedPath), true, 'the staging helper must materialize the resource');

  const names = assignedKeyNames(stagedPath);
  assert.deepEqual(names.slice().sort(), ['SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF', 'SUPABASE_URL']);
  for (const name of names) {
    assert.ok(CLIENT_SAFE_KEY_NAMES.has(name), `staged resource assigns a non-client-safe key name: ${name}`);
  }
  // The server-only key must not appear ANYWHERE in the file — not as an
  // assignment, not in a comment, not commented-out "for later".
  assert.equal(
    fs.readFileSync(stagedPath, 'utf8').includes(SERVER_ONLY_KEY_NAME),
    false,
    `staged resource mentions ${SERVER_ONLY_KEY_NAME}`
  );

  t.cleanup();
});

test('step 6: the placeholder fallback resource reads back as PLACEHOLDER, not as config', () => {
  const t = tmpStagingDirs('c6-stage-placeholder-');
  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });

  const res = describeRelayConfig({ env: {}, searchPaths: [stagedPath] });
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.PLACEHOLDER);
  assert.notEqual(res.reason, RELAY_CONFIG_REASONS.MISSING);

  t.cleanup();
});

test('step 6: a real client-safe source stages through with client-safe names only', () => {
  const t = tmpStagingDirs('c6-stage-real-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`
  );

  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  // Against the FIXED literal allow-list, not against the source's own names:
  // a helper that staged an extra key must be red here even though that key
  // would trivially be "in the source" if the source had grown one.
  const stagedNames = assignedKeyNames(stagedPath);
  assert.deepEqual(stagedNames.slice().sort(), ['SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF', 'SUPABASE_URL']);
  for (const name of stagedNames) {
    assert.ok(CLIENT_SAFE_KEY_NAMES.has(name), `staged resource assigns a non-client-safe key name: ${name}`);
  }
  assert.equal(fs.readFileSync(stagedPath, 'utf8').includes(SERVER_ONLY_KEY_NAME), false);

  const res = describeRelayConfig({ env: {}, searchPaths: [stagedPath] });
  assert.equal(res.ok, true);

  t.cleanup();
});

// ── C-6-F1: the real-source arm is FAIL-CLOSED ──────────────────────────────
//
// The helper used to `copyFileSync` `.env.mesh.client` verbatim, so the
// "only client-safe key names ship" invariant was inherited from the source
// file rather than enforced by the build: a polluted `.env.mesh.client` on a
// packaging machine shipped a server-only key NAME straight into
// `Resources/.env.mesh`. `stageMeshRelayConfig` now parses the source's key
// NAMES and refuses anything outside the literal allow-list — the build stops
// and nothing is staged. Both directions are pinned: the refusal fires on a
// polluted source, and a legitimate two-key source is untouched (the
// "a real client-safe source stages through" test above).

test('C-6-F1: a polluted .env.mesh.client makes the staging helper REFUSE, staging nothing', () => {
  const t = tmpStagingDirs('c6f1-stage-refuse-');
  const sourcePath = path.join(t.repoRoot, '.env.mesh.client');
  // Deliberately POLLUTED source: the legitimate client-safe pair plus the
  // server-only name. The right-hand side is an inert fabricated string.
  fs.writeFileSync(
    sourcePath,
    `SUPABASE_URL=${FAKE_URL}\n` +
    `SUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n` +
    `${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\n`
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      // Typed, so a caller can distinguish this refusal from an I/O failure.
      assert.equal(err.code, 'E_MESH_STAGING_NON_CLIENT_SAFE_KEY');
      // Human-readable and it NAMES the offending key — by name only.
      assert.ok(
        err.message.includes(SERVER_ONLY_KEY_NAME),
        'refusal message must name the offending key name'
      );
      // …and it must never carry the VALUE that sat next to that name.
      assert.equal(
        err.message.includes(FIXTURE_SECRET_VALUE),
        false,
        'refusal message must never carry a value from the source file'
      );
      return true;
    }
  );

  // Fail-closed means fail-closed: no artifact is left behind for a later build
  // step (or a later run) to pick up and package.
  assert.equal(
    fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')),
    false,
    'a refused build must stage nothing'
  );

  t.cleanup();
});

test('C-6-F1: the refusal is name-based — any key outside the allow-list stops the build', () => {
  const t = tmpStagingDirs('c6f1-stage-refuse-any-');
  // Not the secret key: an innocuous-looking extra. The gate is an ALLOW-list,
  // not a denylist of one known-bad name, so this must refuse too.
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\nSUPABASE_DB_URL=${FIXTURE_SECRET_VALUE}\n`
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_NON_CLIENT_SAFE_KEY');
      assert.ok(err.message.includes('SUPABASE_DB_URL'), 'refusal must name the offending key');
      assert.equal(err.message.includes(FIXTURE_SECRET_VALUE), false);
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

// ── C-6-F2: the allow-list survives EVERY line terminator ───────────────────
//
// Round 2 split on /\r\n|\r|\n/. That closed CR-only files and left three
// terminators open: LINE SEPARATOR (U+2028), PARAGRAPH SEPARATOR (U+2029) and
// NEXT LINE (U+0085). A `.env.mesh.client` holding the legitimate pair plus
// SUPABASE_SECRET_KEY separated by U+2028 read as ONE line, so a single
// allow-listed name was vetted and the whole polluted buffer — server-only key
// NAME and VALUE — was staged into Contents/Resources, which ships to every
// user. The gate now splits on all six, once, before any parsing.
//
// The gate does not decide what will be PARSED, it decides what BYTES are
// handed to a user, so it is a deliberate SUPERSET of relay-config's /\r?\n/
// parser. Both directions are pinned per terminator: a polluted source refuses
// and stages nothing, and a clean source still stages.
//
// `runtimeAligned` marks the terminators the RUNTIME parser also honors. It
// drives what a refusal is allowed to SAY — see the reporting assertions.
const LINE_TERMINATORS = [
  { label: 'LF', slug: 'lf', eol: '\n', runtimeAligned: true },
  { label: 'CRLF', slug: 'crlf', eol: '\r\n', runtimeAligned: true },
  { label: 'CR-only', slug: 'cr', eol: '\r', runtimeAligned: false },
  { label: 'U+2028 LINE SEPARATOR', slug: 'ls', eol: '\u2028', runtimeAligned: false },
  { label: 'U+2029 PARAGRAPH SEPARATOR', slug: 'ps', eol: '\u2029', runtimeAligned: false },
  { label: 'U+0085 NEXT LINE', slug: 'nel', eol: '\u0085', runtimeAligned: false },
];

// The literal the helper prints in place of any token it cannot vouch for.
// Declared here, not imported: an oracle that read the production constant
// could not detect the placeholder being replaced by the raw token.
const UNPARSEABLE_KEY_PLACEHOLDER = '<unparseable-key>';

for (const { label, slug, eol, runtimeAligned } of LINE_TERMINATORS) {
  test(`C-6-F2: a polluted ${label} .env.mesh.client is refused, staging nothing`, () => {
    const t = tmpStagingDirs(`c6f2-eol-refuse-${slug}-`);
    fs.writeFileSync(
      path.join(t.repoRoot, '.env.mesh.client'),
      `SUPABASE_URL=${FAKE_URL}${eol}` +
      `SUPABASE_ANON_KEY=${FAKE_ANON_KEY}${eol}` +
      `${bindingLine(eol)}` +
      `${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}${eol}`
    );

    assert.throws(
      () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
      (err) => {
        assert.equal(err.code, 'E_MESH_STAGING_NON_CLIENT_SAFE_KEY');
        if (runtimeAligned) {
          // The runtime parser starts a line here too, so the token left of the
          // first `=` is a real key by every reading — safe to name, and naming
          // it is how a developer finds the key to delete.
          assert.ok(
            err.message.includes(SERVER_ONLY_KEY_NAME),
            `${label} refusal must name the offending key`
          );
        } else {
          // The runtime parser reads this assignment as part of the PREVIOUS
          // line's value, so its "key side" is value bytes. Nothing derived from
          // it may be printed — only the fixed placeholder.
          assert.ok(
            err.message.includes(UNPARSEABLE_KEY_PLACEHOLDER),
            `${label} refusal must report the placeholder for a token it cannot vouch for`
          );
          assert.equal(
            err.message.includes(SERVER_ONLY_KEY_NAME),
            false,
            `${label} refusal must not echo a token that follows a non-LF terminator`
          );
        }
        assert.equal(err.message.includes(FIXTURE_SECRET_VALUE), false);
        return true;
      }
    );
    // The whole point: no polluted buffer reached the packaged resource.
    assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

    t.cleanup();
  });

  test(`C-6-F2: a clean ${label} .env.mesh.client still stages, and stages LF-normalized`, () => {
    const t = tmpStagingDirs(`c6f2-eol-ok-${slug}-`);
    fs.writeFileSync(
      path.join(t.repoRoot, '.env.mesh.client'),
      `SUPABASE_URL=${FAKE_URL}${eol}SUPABASE_ANON_KEY=${FAKE_ANON_KEY}${eol}${bindingLine(eol)}`
    );

    // A stricter separator rule must not turn legitimate sources into build
    // failures: fail-closed is only worth anything if the closed door opens for
    // the good case.
    const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
    assert.deepEqual(assignedKeyNames(stagedPath).slice().sort(), ['SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF', 'SUPABASE_URL']);
    assert.equal(fs.readFileSync(stagedPath, 'utf8').includes(SERVER_ONLY_KEY_NAME), false);

    // GUARD AND STAGER CANNOT DISAGREE (director ruling §1). The staged content
    // is derived from the SAME canonical split the guard used, rejoined with LF,
    // so the runtime parser — which honors only /\r?\n/ — resolves exactly the
    // assignments that were vetted. Under a helper that staged the source bytes
    // verbatim, this is where a U+2028 file diverges: the guard saw two names,
    // the runtime would see one.
    const stagedText = fs.readFileSync(stagedPath, 'utf8');
    assert.deepEqual(
      keyNamesIn(stagedText, RUNTIME_LINE_TERMINATORS).slice().sort(),
      ['SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF', 'SUPABASE_URL'],
      'the runtime parser must see exactly the assignments the guard vetted'
    );
    assert.equal(
      /[\r\u2028\u2029\u0085]/.test(stagedText),
      false,
      'no non-LF terminator may survive into the staged resource'
    );

    // C-6-F2 round 2: the staged file IS the canonical reconstruction, byte for
    // byte, whatever the source's terminators were. Names-and-shape assertions
    // alone cannot see a passthrough stager; this can.
    assert.equal(
      stagedBytesAreCanonical(stagedPath),
      true,
      'the staged resource must be the canonical reconstruction, byte for byte'
    );

    // …and it resolves as a configured relay, not as half a config.
    assert.equal(describeRelayConfig({ env: {}, searchPaths: [stagedPath] }).ok, true);

    t.cleanup();
  });
}

// ── C-6-F2: error reporting is NAMES-ONLY BY CONSTRUCTION ───────────────────
//
// Round 2 gated echoing on identifier SHAPE alone. That is a heuristic, and it
// leaked: in `SUPABASE_ANON_KEY=prefix\rdummyValueFragment=dummy` the runtime
// parser reads `prefix\rdummyValueFragment=dummy` as one VALUE, so
// `dummyValueFragment` is value bytes — but it is identifier-shaped, so both
// `err.message` and `err.keyNames` printed it. The refusal became the value
// leak the gate exists to prevent.
//
// The rule is now structural: a token may be echoed only if it is the key side
// of a line the RUNTIME parser would also start (and is identifier-shaped);
// everything else is the fixed literal placeholder. Every fixture below lists
// its VALUE-side substrings explicitly, and none of them may appear anywhere in
// the thrown message or in the structured field.
const HOSTILE_SOURCES = [
  {
    label: 'the exact \\r repro from the finding',
    slug: 'cr-repro',
    body:
      `SUPABASE_URL=${FAKE_URL}\n` +
      'SUPABASE_ANON_KEY=prefix\rdummyValueFragment=dummy\n' +
      BINDING_LINE,
    valueSideTokens: ['prefix', 'dummyValueFragment', 'dummy'],
  },
  {
    label: 'an identifier-shaped token carved by U+2028',
    slug: 'ls-carve',
    body:
      `SUPABASE_URL=${FAKE_URL}\n` +
      'SUPABASE_ANON_KEY=zzPrefixAlpha\u2028zzCarvedBeta=zzTailGamma\n' +
      BINDING_LINE,
    valueSideTokens: ['zzPrefixAlpha', 'zzCarvedBeta', 'zzTailGamma'],
  },
  {
    label: 'an identifier-shaped token carved by U+2029',
    slug: 'ps-carve',
    body:
      `SUPABASE_URL=${FAKE_URL}\n` +
      'SUPABASE_ANON_KEY=zzPrefixDelta\u2029zzCarvedEpsilon=zzTailZeta\n' +
      BINDING_LINE,
    valueSideTokens: ['zzPrefixDelta', 'zzCarvedEpsilon', 'zzTailZeta'],
  },
  {
    label: 'an identifier-shaped token carved by U+0085',
    slug: 'nel-carve',
    body:
      `SUPABASE_URL=${FAKE_URL}\n` +
      'SUPABASE_ANON_KEY=zzPrefixEta\u0085zzCarvedTheta=zzTailIota\n' +
      BINDING_LINE,
    valueSideTokens: ['zzPrefixEta', 'zzCarvedTheta', 'zzTailIota'],
  },
  {
    label: 'a non-identifier token carved by a bare CR',
    slug: 'cr-nonident',
    body:
      `SUPABASE_URL=${FAKE_URL}\n` +
      `SUPABASE_ANON_KEY=${FAKE_ANON_KEY}\rnot a key name=${FIXTURE_SECRET_VALUE}\n` +
      BINDING_LINE,
    valueSideTokens: ['not a key name', FIXTURE_SECRET_VALUE, FAKE_ANON_KEY],
  },
  {
    // The control for the whole rule: a genuinely LF-aligned offending key. Its
    // NAME is reportable, its VALUE still is not.
    label: 'an LF-aligned offender whose value is identifier-shaped',
    slug: 'lf-aligned',
    body:
      `SUPABASE_URL=${FAKE_URL}\n` +
      'SUPABASE_DB_URL=zzValueSideToken\n' +
      BINDING_LINE,
    valueSideTokens: ['zzValueSideToken'],
    expectedName: 'SUPABASE_DB_URL',
  },
];

for (const { label, slug, body, valueSideTokens, expectedName } of HOSTILE_SOURCES) {
  test(`C-6-F2: the refusal carries no VALUE-side substring — ${label}`, () => {
    const t = tmpStagingDirs(`c6f2-noecho-${slug}-`);
    fs.writeFileSync(path.join(t.repoRoot, '.env.mesh.client'), body);

    assert.throws(
      () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
      (err) => {
        assert.equal(err.code, 'E_MESH_STAGING_NON_CLIENT_SAFE_KEY');
        const keyNames = err.keyNames || [];
        for (const token of valueSideTokens) {
          // Booleans, not the tokens themselves, so a failure diff stays clean.
          assert.equal(
            err.message.includes(token),
            false,
            'the thrown message must carry no VALUE-side substring'
          );
          assert.equal(
            keyNames.some((name) => name.includes(token)),
            false,
            'err.keyNames must carry no VALUE-side substring'
          );
        }
        // Stated positively as well: every reported entry is either the fixed
        // placeholder or an identifier — there is no third shape.
        for (const name of keyNames) {
          assert.equal(
            name === UNPARSEABLE_KEY_PLACEHOLDER || /^[A-Za-z_][A-Za-z0-9_]*$/.test(name),
            true,
            'every reported entry must be a key name or the fixed placeholder'
          );
        }
        if (expectedName) {
          assert.ok(
            err.message.includes(expectedName),
            'an LF-aligned offending key must still be named so it can be found and deleted'
          );
          assert.deepEqual(keyNames, [expectedName]);
        } else {
          assert.deepEqual(keyNames, [UNPARSEABLE_KEY_PLACEHOLDER]);
        }
        return true;
      }
    );
    assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

    t.cleanup();
  });
}

// ── C-6-F2 round 2: nothing is passed through, and nothing is dropped ───────
//
// The round-1 reviewer's finding: the guard skipped comment lines while the
// stager wrote every line verbatim, so
// `SUPABASE_URL=…\nSUPABASE_ANON_KEY=…\n# SUPABASE_SECRET_KEY=<value>\n`
// staged a resource containing the server-only key NAME and the value beside
// it. A `#` was all it took to make the gate look away while the bytes shipped.
//
// The director's ruling closes it on both sides at once:
//   1. staging is a CANONICAL RECONSTRUCTION of the vetted assignments — no
//      source byte outside an allow-listed `NAME=VALUE` has a path to the file;
//   2. because a comment can no longer flow anywhere, it is REFUSED rather than
//      silently dropped — fail-closed, so nothing suspicious disappears quietly.
//
// (2) was NARROWED by the C-6-F4 director ruling, and the narrowing is pinned
// below rather than left implicit. Round 2 refused every comment, benign or not;
// that blanket rule broke the owner's real `npm run build` (their gitignored
// `.env.mesh.client` opens with one benign prose header comment) while adding no
// protection (1) does not already provide. So a comment whose content carries a
// key-name-shaped assignment still refuses — the genuine hazard class, and the
// original repro — while a PROSE comment is accepted and DISCARDED. The tests
// below assert both halves, and assert the discard on the staged BYTES: the
// prose source stages exactly the canonical reconstruction, comment absent.

test('C-6-F2 r2: the reviewer repro — a COMMENTED server-only key refuses, staging nothing', () => {
  const t = tmpStagingDirs('c6f2r2-comment-pollution-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\n` +
    `SUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n` +
    `# ${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\n`
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      // A commented assignment is an assignment as far as the allow-list is
      // concerned — same typed refusal as an uncommented one.
      assert.equal(err.code, 'E_MESH_STAGING_NON_CLIENT_SAFE_KEY');
      assert.ok(
        err.message.includes(SERVER_ONLY_KEY_NAME),
        'the refusal must name the commented-out offending key'
      );
      assert.deepEqual(err.keyNames, [SERVER_ONLY_KEY_NAME]);
      assert.equal(
        err.message.includes(FIXTURE_SECRET_VALUE),
        false,
        'the refusal must not carry the value that sat next to the commented key'
      );
      return true;
    }
  );
  // The finding, stated as the invariant it violated: no staged artifact at all,
  // so neither the name nor the value can reach Contents/Resources.
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

test('C-6-F4: a PROSE comment is ACCEPTED and DISCARDED — the staged bytes are canonical', () => {
  // The C-6-F2 round-2 rule refused this source. It is the SHAPE of the owner's
  // real .env.mesh.client — one benign header comment above the legitimate pair
  // — mirrored here with fabricated values only, and refusing it broke the next
  // real `npm run build` on that machine for no security gain.
  //
  // The acceptance is asserted on the ARTIFACT, not on the absence of a throw:
  // the staged file must be the canonical two-line reconstruction, byte for
  // byte, with the comment nowhere in it. A gate that "accepted" the comment by
  // carrying it through fails here.
  const PROSE_COMMENT = 'managed by beforeBuild';
  const t = tmpStagingDirs('c6f4-prose-comment-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `# ${PROSE_COMMENT}\nSUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${bindingLine()}`
  );

  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  assert.equal(
    stagedBytesAreCanonical(stagedPath),
    true,
    'a prose comment must be discarded: the staged bytes are the canonical reconstruction'
  );
  // Stated a second way, directly against the discard: no fragment of the
  // comment reaches the resource. (Implied by the byte-equality above; pinned
  // separately so the failure names the defect rather than "bytes differ".)
  assert.equal(
    fs.readFileSync(stagedPath, 'utf8').includes(PROSE_COMMENT),
    false,
    'the comment must not reach the staged resource'
  );
  assert.equal(runtimeReadsStagedResource(stagedPath).ok, true);

  t.cleanup();
});

test('C-6-F4: prose comments anywhere in the file are discarded, not carried', () => {
  // Header, interleaved and trailing, plus a `#`-only line and prose that merely
  // CONTAINS an `=` without a key-name-shaped assignment in front of it. None of
  // these hides a key; all of them vanish.
  const t = tmpStagingDirs('c6f4-prose-everywhere-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    '# client-safe mesh config\n' +
    '#\n' +
    `SUPABASE_URL=${FAKE_URL}\n` +
    '## rotate quarterly — 100% == required\n' +
    `SUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n` +
    '# end\n' +
    bindingLine()
  );

  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  assert.equal(stagedBytesAreCanonical(stagedPath), true, 'prose is discarded wherever it sits');
  assert.equal(runtimeReadsStagedResource(stagedPath).ok, true);

  t.cleanup();
});

test('C-6-F4: a comment hiding an assignment PAST its first `=` still refuses', () => {
  // The hazard class is "the comment CONTAINS a key-name-shaped assignment", not
  // "the comment BEGINS with one": a classifier that only looked left of the
  // first `=` would read this line's key side as prose and let the server-only
  // name through the name gate.
  const t = tmpStagingDirs('c6f4-buried-assignment-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\n` +
    `SUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n` +
    `# old server config, do not use: ${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\n`
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_NON_CLIENT_SAFE_KEY');
      assert.deepEqual(err.keyNames, [SERVER_ONLY_KEY_NAME]);
      assert.equal(err.message.includes(FIXTURE_SECRET_VALUE), false, 'no value may be echoed');
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

test('C-6-F2 r2: a comment holding an ALLOW-LISTED assignment refuses too', () => {
  // Nothing here is a leak — the name is client-safe — but the line still
  // cannot be reconstructed, and "commented-out spare config" is exactly the
  // kind of content a silent drop would hide from whoever wrote it.
  const t = tmpStagingDirs('c6f2r2-comment-allowlisted-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n# SUPABASE_URL=old\n`
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_UNSTAGEABLE_CONTENT');
      assert.deepEqual(err.lineNumbers, [3]);
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

test('C-6-F2 r2: a non-blank line that assigns nothing refuses', () => {
  const t = tmpStagingDirs('c6f2r2-junk-line-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\nzzStrayTokenNoEquals\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_UNSTAGEABLE_CONTENT');
      assert.deepEqual(err.lineNumbers, [2]);
      assert.equal(err.message.includes('zzStrayTokenNoEquals'), false, 'numbers only, never text');
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

test('C-6-F2 r2: an untidy but legitimate source stages as the canonical reconstruction', () => {
  // Blank lines and stray indentation are the one thing the gate still accepts
  // and normalizes away: they carry no content, so dropping them hides nothing.
  // This is also the fixture that separates a RECONSTRUCTION from a rejoin — a
  // stager that wrote the source's own lines back out, even LF-normalized,
  // produces different bytes here while every name-level assertion still passes.
  const t = tmpStagingDirs('c6f2r2-untidy-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `\n  SUPABASE_URL=${FAKE_URL}   \n\n\tSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n\n  SUPABASE_PROJECT_REF=${FAKE_REF}  \n\n`
  );

  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  assert.equal(
    stagedBytesAreCanonical(stagedPath),
    true,
    'the staged resource must be the canonical reconstruction, not a tidied copy of the source'
  );
  assert.equal(describeRelayConfig({ env: {}, searchPaths: [stagedPath] }).ok, true);

  t.cleanup();
});

// ── C-6-F2 round 3: exactly one assignment per allow-listed key ─────────────
//
// The round-2 reviewer's finding: every check up to that point bounded only the
// SET of key names a source may carry. Nothing required each allow-listed key to
// be present, and nothing forbade the same key appearing twice — so
// `SUPABASE_URL=<valid>\n` staged a one-line resource and a source with two
// `SUPABASE_ANON_KEY=` lines staged a three-line one, both with no throw and
// both blessed by every name-level assertion in this file. The gate was
// vouching for resources that are not the shape the ruling defines ("exactly
// the validated allowlisted assignments, SUPABASE_URL=…, SUPABASE_ANON_KEY=…").
//
// Neither shape is a leak, which is precisely why the existing suite could not
// see it: `assignedKeyNames()` answers "which names", never "how many". The
// oracle below is CANONICAL_RECONSTRUCTION itself — a two-line literal — so the
// tests state the missing property directly: what is staged is one
// `SUPABASE_URL` and one `SUPABASE_ANON_KEY`, or nothing is staged at all.

test('C-6-F2 r3: the reviewer repro — a source missing SUPABASE_ANON_KEY refuses', () => {
  const t = tmpStagingDirs('c6f2r3-missing-key-');
  // The binding declaration IS present (C-6-F8), so the one missing name this
  // repro is about is the only one reported — the cardinality arm has to stay
  // able to speak about a single absent key, not just about the migration.
  fs.writeFileSync(path.join(t.repoRoot, '.env.mesh.client'), `SUPABASE_URL=${FAKE_URL}\n${BINDING_LINE}`);

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      // A code of its own: nothing here is non-client-safe and nothing here is
      // unstageable prose — the file is simply not the canonical pair.
      assert.equal(err.code, 'E_MESH_STAGING_KEY_CARDINALITY');
      assert.deepEqual(err.missingKeyNames, ['SUPABASE_ANON_KEY']);
      assert.deepEqual(err.duplicateKeyNames, []);
      assert.ok(err.message.includes('SUPABASE_ANON_KEY'), 'the refusal must name the missing key');
      // The reported names come from the allow-list, so no value can ride along.
      assert.equal(err.message.includes(FAKE_URL), false);
      return true;
    }
  );
  // The invariant the finding violated: a half-config never becomes a resource.
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

test('C-6-F2 r3: the reviewer repro — a DUPLICATE allow-listed assignment refuses', () => {
  const t = tmpStagingDirs('c6f2r3-duplicate-key-');
  // Both names are client-safe and every line is a well-formed assignment, so
  // the allow-list arm and the unstageable arm are both silent here. Only a
  // cardinality check can catch it.
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\nSUPABASE_ANON_KEY=zzSecondAnonKeyBody\n${BINDING_LINE}`
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_KEY_CARDINALITY');
      assert.deepEqual(err.duplicateKeyNames, ['SUPABASE_ANON_KEY']);
      assert.deepEqual(err.missingKeyNames, []);
      // Located by NUMBER, like every other content-shaped refusal.
      assert.deepEqual(err.lineNumbers, [2, 3]);
      assert.equal(err.message.includes(FAKE_ANON_KEY), false, 'no value may be echoed');
      assert.equal(err.message.includes('zzSecondAnonKeyBody'), false);
      return true;
    }
  );
  // Without this arm the staged file carried BOTH values and the runtime
  // parser's last-wins picked between them.
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

test('C-6-F2 r3: an all-blank source refuses instead of staging a zero-byte resource', () => {
  // Previously documented as an accepted residual ("stages a zero-byte resource,
  // nothing leaks"). It is still not a leak — but it stages a file the gate
  // vouched for that assigns nothing, and the packaged app then reports MISSING
  // with no build-time signal. Under the cardinality rule it refuses.
  const t = tmpStagingDirs('c6f2r3-all-blank-');
  fs.writeFileSync(path.join(t.repoRoot, '.env.mesh.client'), '\n   \n\t\n');

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_KEY_CARDINALITY');
      // All THREE required names, C-6-F8 included: an empty file declares no
      // binding either, and the refusal enumerates the whole contract.
      assert.deepEqual(err.missingKeyNames, ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF']);
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

test('C-6-F2 r3: a leak still refuses as a LEAK, not as a cardinality problem', () => {
  // Ordering, pinned. A source can violate several rules at once, and the code a
  // caller sees decides what they go looking for: this file both misses
  // SUPABASE_ANON_KEY and carries a server-only name, and the server-only name
  // is the thing that must be reported. A cardinality arm placed before the
  // allow-list arm would rename this refusal and bury the leak.
  const t = tmpStagingDirs('c6f2r3-order-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\n${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\n`
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_NON_CLIENT_SAFE_KEY');
      assert.deepEqual(err.keyNames, [SERVER_ONLY_KEY_NAME]);
      assert.equal(err.message.includes(FIXTURE_SECRET_VALUE), false);
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

test('C-6-F2 r3: the canonical pair still stages — the closed door opens for the good case', () => {
  // The positive control for the whole arm. A stricter rule is only worth
  // anything if the one legitimate shape is untouched, byte for byte.
  const t = tmpStagingDirs('c6f2r3-positive-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`
  );

  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  assert.equal(stagedBytesAreCanonical(stagedPath), true);
  assert.equal(describeRelayConfig({ env: {}, searchPaths: [stagedPath] }).ok, true);

  t.cleanup();
});

// Deriving the staged bytes from a decoded string means the gate must be honest
// about sources it cannot decode: invalid UTF-8 comes back as U+FFFD, which
// MASKS the bytes underneath, so the names it vets are not the names the file
// holds. Fail closed rather than re-encode mojibake into a user-shipped file.
test('C-6-F2: a source that is not valid UTF-8 is refused, staging nothing', () => {
  const t = tmpStagingDirs('c6f2-undecodable-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    Buffer.concat([
      Buffer.from(`SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=`, 'utf8'),
      Buffer.from([0xff, 0xfe, 0x80]), // not a valid UTF-8 sequence
      Buffer.from('\n', 'utf8'),
    ])
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_UNDECODABLE_SOURCE');
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

// C-6-F1 round 1: the gate must vet and stage THE SAME BYTES.
//
// The first fix validated one `readFileSync` snapshot and then staged a second
// one via `copyFileSync` — a check/use race. On a packaging machine, anything
// that rewrites `.env.mesh.client` between those two opens (an editor's
// save-to-temp-then-rename, a secret-sync job, a concurrent script) could put a
// server-only key into the packaged resource without the gate ever seeing it.
//
// The probe below IS that race, made deterministic: `fs.readFileSync` is wrapped
// so that the instant the helper's validating read returns the clean two-key
// snapshot, the source on disk is replaced with a polluted one. A helper that
// stages the bytes it validated is unaffected; a helper that reopens the path is
// caught. Against the pre-fix `copyFileSync` this probe stages
// SUPABASE_SECRET_KEY with no throw.
test('C-6-F1 r1: a source swapped after the check cannot reach the staged resource', () => {
  const t = tmpStagingDirs('c6f1r1-toctou-');
  const sourcePath = path.join(t.repoRoot, '.env.mesh.client');
  const cleanSource = `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`;
  fs.writeFileSync(sourcePath, cleanSource);

  const realReadFileSync = fs.readFileSync;
  let swapped = false;
  fs.readFileSync = function (p, ...rest) {
    const result = realReadFileSync.call(fs, p, ...rest);
    // Fire once, and only on the source the gate is vetting: the staged file
    // and any unrelated read must stay untouched.
    if (!swapped && typeof p === 'string' && path.resolve(p) === path.resolve(sourcePath)) {
      swapped = true;
      fs.writeFileSync(sourcePath, `${cleanSource}${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\n`);
    }
    return result;
  };

  let stagedPath;
  try {
    stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  } finally {
    fs.readFileSync = realReadFileSync;
  }

  assert.equal(swapped, true, 'the probe must actually have swapped the source mid-flight');

  // The staged bytes are the VETTED bytes: the post-check pollution never
  // reached the resource, by name or by value.
  const stagedText = realReadFileSync.call(fs, stagedPath, 'utf8');
  assert.equal(
    stagedText.includes(SERVER_ONLY_KEY_NAME),
    false,
    'a post-check source swap must not put a server-only key name into the staged resource'
  );
  assert.equal(stagedText.includes(FIXTURE_SECRET_VALUE), false);
  assert.deepEqual(assignedKeyNames(stagedPath).slice().sort(), ['SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF', 'SUPABASE_URL']);
  // Byte-for-byte the snapshot that passed the gate — not merely "close enough".
  //
  // Round 2 F1: the comparison is reduced to a BOOLEAN before it reaches
  // `assert`. `assert.equal(stagedText, cleanSource)` would hand both complete
  // dotenv bodies to the assertion, so a failure diff would render the fixture
  // URL and key — the unit's binding "never print or assert on values" rule
  // applies to the assertion ARGUMENTS, not just to what the test intends to
  // check. `Buffer.equals` is strictly stronger anyway: it compares raw bytes,
  // with no utf8 decode in between.
  const stagedBytesMatchVettedBytes = realReadFileSync
    .call(fs, stagedPath)
    .equals(Buffer.from(cleanSource, 'utf8'));
  assert.equal(
    stagedBytesMatchVettedBytes,
    true,
    'the staged bytes must be exactly the bytes that were validated'
  );

  t.cleanup();
});

// The single-read property stated directly, so the race above cannot be
// reopened by a refactor that reintroduces a second open of the source under a
// different API (copyFileSync, createReadStream, openSync, …).
//
// Opens are attributed to the frame that ISSUED them: `fs.readFileSync`
// internally dispatches through the exported `fs.openSync`, so counting raw
// wrapper hits would score one logical read as two. Only calls whose immediate
// caller is build/beforeBuild.js count.
test('C-6-F1 r1: the gate opens .env.mesh.client exactly once', () => {
  const t = tmpStagingDirs('c6f1r1-one-open-');
  const sourcePath = path.join(t.repoRoot, '.env.mesh.client');
  fs.writeFileSync(sourcePath, `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`);

  const isSource = (p) => typeof p === 'string' && path.resolve(p) === path.resolve(sourcePath);
  const HELPER_FILE = path.join(REPO_ROOT, 'build', 'beforeBuild.js');
  // The innermost frame that is not one of this file's own wrapper frames —
  // i.e. whoever actually issued the call. Node-internal frames are deliberately
  // KEPT: `fs.readFileSync` dispatches through the exported `fs.openSync`, and
  // that inner open is issued by `node:fs`, not by the helper, so it must not be
  // scored as a second open of the source. A real second open from
  // build/beforeBuild.js still lands the helper's own frame here and is counted.
  // Frame-index arithmetic is avoided on purpose: it silently breaks when the
  // instrumentation gains or loses a frame.
  const issuingFrame = (stack) =>
    stack.split('\n').slice(1).find((line) => !line.includes(__filename)) || '';

  const watched = ['readFileSync', 'copyFileSync', 'openSync', 'createReadStream'];
  const originals = {};
  const opensByApi = [];
  for (const name of watched) {
    originals[name] = fs[name];
    fs[name] = function (p, ...rest) {
      if (isSource(p) && issuingFrame(new Error().stack).includes(HELPER_FILE)) opensByApi.push(name);
      return originals[name].call(fs, p, ...rest);
    };
  }

  try {
    stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  } finally {
    for (const name of watched) fs[name] = originals[name];
  }

  assert.deepEqual(
    opensByApi,
    ['readFileSync'],
    'the source must be opened once, by the vetting read — a second open is a check/use race'
  );

  t.cleanup();
});

// ── C-6-F5: what the CALLER CHECK is allowed to conclude ────────────────────
//
// DIRECTOR RULING (C-6-F5, PROVISIONAL — recorded verbatim):
//
//   the caller check's oracle becomes: when the real .env.mesh.client is
//   present, the staging gate must EITHER stage it successfully OR refuse it
//   SOLELY for a documented owner-actionable configuration reason — exactly the
//   set {retired-project-ref, placeholder-sentinel}. In that designed-refusal
//   case the test PASSES while printing the structured diagnostic (reason,
//   keyNames, lineNumbers — never values) plus the literal note "OWNER ACTION
//   REQUIRED: next real npm run build on this machine will fail-loud until
//   .env.mesh.client is repointed (1.2-S1/S4 owner half)". Any OTHER refusal
//   reason (comment/formatting false positives, unstageable-content,
//   undecodable, unknown keys, cardinality on a well-formed pair, etc.) FAILS
//   the test — that set stays the defect detector. Rename the test so its name
//   states this contract. The build guard itself is untouched: real builds still
//   refuse — fail-closed is fully preserved; only the test's classification of
//   WHY changed.
//
// HOW THIS UNIT AROSE (the C-6-F4 discovery). C-6-F4 narrowed the comment rule
// so a benign PROSE header comment no longer refuses. That fix was correct and
// it is what made the underlying truth visible: with the false positive gone,
// the live machine's real `.env.mesh.client` STILL refuses — and it refuses
// because it points at `abcdefghijklmnopqrst`, the project declared deleted
// upstream in `electron/team/relay-config.js` RETIRED_PROJECT_REFS (provenance:
// docs/team-platform/SPIKE-RESULTS.md). That refusal is not a bug in the gate.
// It is the RATIFIED fail-loud design (C-1, plus breakdown §1.2-S1) doing
// exactly its job: a build aimed at a deleted project must stop at packaging
// time rather than fail on a user's machine. The replacement VALUE is the
// owner-blocked half of 1.2-S1/S4 — it requires a console action nobody in this
// campaign can perform.
//
// The pre-C-6-F5 caller check called every refusal a defect, so it would have
// left the main-checkout suite permanently red until that owner console action
// landed. A suite that is red for a reason no code change can fix stops being a
// gate: it trains everyone to read "1 failing" as normal, which is how the
// 0-fail discipline gets poisoned and how the NEXT real defect gets waved
// through. Hence the ruling above.
//
// THE CLASSIFIER IS THE RUNTIME, NOT A LIST OF ERROR CODES. Every value-side
// refusal the gate can raise carries the SAME code (`E_MESH_STAGING_INVALID_VALUE`
// — a retired ref, a blank key, a junk key and an inline-`#` URL are
// indistinguishable by code), and the refusal MESSAGE names REPLACE_ME as fixed
// boilerplate in every value refusal it emits, so neither is a sound oracle for
// "which reason". What IS sound is the property this whole file is built on: the
// gate agrees with `describeRelayConfig`. So the same real file is handed to the
// packaged READ PATH, and its discriminated `reason` — a frozen enum, never a
// value — decides the classification:
//
//   reason `retired_project` / `placeholder` → the owner-actionable set. The
//     runtime independently agrees the FILE's configuration is the problem, and
//     agrees on which problem. PASS, with the diagnostic and the owner note.
//   anything else (`ok`, `malformed`, `missing`) → the gate refused something
//     the runtime does NOT call an owner-actionable config fault. `ok` is the
//     sharpest case of all: the packaged runtime reads this exact file happily,
//     so a refusal is a gate defect by definition — that is precisely the shape
//     of the C-6-F4 comment false positive, and it stays RED.
//
// This keeps the defect detector intact while retiring the false alarm: the
// owner-blocked configuration is the ONLY thing that can turn a refusal green,
// and it can only do so with the runtime's independent corroboration.

// The two documented owner-actionable configuration reasons, as an independent
// literal built from the runtime's frozen enum. Widening this set is the one
// edit that could re-open the hole the ruling closes, so it is written once,
// here, and nowhere else.
const OWNER_ACTIONABLE_REFUSAL_REASONS = Object.freeze([
  RELAY_CONFIG_REASONS.RETIRED_PROJECT,
  RELAY_CONFIG_REASONS.PLACEHOLDER,
]);

// ── C-6-F5 round 1: "SOLELY" is a per-FIELD property, not a first-hit one ────
//
// `describeRelayConfig` returns ONE reason: the first fault in its precedence
// order (placeholder → missing → malformed url → retired ref → malformed key).
// Round 1 of this unit read that single reason as the whole verdict, so a file
// carrying an owner-actionable fault AND a defect-class one classified on the
// owner-actionable fault alone and passed GREEN:
//
//   SUPABASE_URL=<retired ref> + SUPABASE_ANON_KEY=<junk>  → reason retired_project
//   SUPABASE_URL=REPLACE_ME    + SUPABASE_ANON_KEY=<blank> → reason placeholder
//
// Both print "DESIGNED REFUSAL, not a defect" while the file also holds a fault
// the ruling puts squarely in the defect class — and, worse, the owner-actionable
// fault the live machine already has would MASK a defect-class fault introduced
// later. The ruling says "refused SOLELY for" an owner-actionable reason; the
// oracle must therefore see EVERY field, not the first one that answers.
//
// HOW, WITHOUT READING A VALUE. `describeRelayConfig` consults `env` BEFORE the
// file, so supplying one field from a fabricated constant makes the file answer
// for the OTHER field only, and the returned enum names that field's own fault.
// The substitutes are chosen so they cannot manufacture a fault of their own:
//
//   * the anon-key substitute is a publishable key — no `ref` claim, so it is
//     accepted against any project;
//   * the URL substitute is the LOOPBACK dev origin, whose `projectRef` is null.
//     This is load-bearing: a fabricated `https://<ref>.supabase.co` would bind
//     against a legacy anon JWT's `ref` claim and report a SPURIOUS `malformed`
//     for a key that is perfectly fine — which on the live machine (whose real
//     key may well be a legacy JWT bound to the retired ref) would turn this
//     check red for a cause no code change can fix. Loopback has no ref to bind
//     to, so the key is judged on its own shape alone.
//
// Neither probe reads a right-hand side out of the runtime: only `.reason`.
const PROBE_ANON_KEY = FAKE_ANON_KEY;
const PROBE_LOOPBACK_URL = 'http://127.0.0.1:54321';
// C-6-F8: relay-config.js's own alias lists for the url / anon-key env names.
// `URL_KEYS` / `ANON_KEYS` are module-private (only `PROJECT_REF_KEYS` is
// exported), so they are duplicated here as independent literals — same
// footing as every other allow-list this file keeps its own copy of. Used
// ONLY to pull the FILE's own url / anon-key TEXT for the probe isolation
// below; nothing built from them reaches an assertion or a rendered string.
const PROBE_URL_KEY_NAMES = Object.freeze(['SUPABASE_URL', 'MESH_SUPABASE_URL']);
const PROBE_ANON_KEY_NAMES = Object.freeze([
  'SUPABASE_ANON_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'MESH_SUPABASE_ANON_KEY',
]);
// A field is clean, or owner-actionably wrong. Anything else is a residual fault
// and re-opens the defect verdict no matter what the combined reason says.
const FIELD_REASONS_WITHOUT_A_DEFECT = Object.freeze([
  RELAY_CONFIG_REASONS.OK,
  ...OWNER_ACTIONABLE_REFUSAL_REASONS,
]);

// Verbatim from the ruling. Printed on the designed-refusal arm so a green suite
// still says out loud that the machine cannot package today.
const OWNER_ACTION_NOTE =
  'OWNER ACTION REQUIRED: next real npm run build on this machine will fail-loud ' +
  'until .env.mesh.client is repointed (1.2-S1/S4 owner half)';

// WHERE THE CALLER CHECK LOOKS. The real checkout root, unless a harness points
// it at a fixture tree.
//
// This parameterization exists so every arm of the oracle above can be DRIVEN —
// staged-ok, designed refusal, defect refusal, absent — without touching the
// real, gitignored `.env.mesh.client`, which is the one file this unit must
// never edit, read the values of, or depend on the shape of. The in-suite table
// below uses the same entry point through fixture roots; the scratch mutant
// harness uses the env var to drive this very test red and green.
//
// Unset in every normal run (CI, `npm test`, a developer's shell), so the check
// inspects the real checkout exactly as before.
const CALLER_CHECK_ROOT = process.env.MESH_CALLER_CHECK_ROOT
  ? path.resolve(process.env.MESH_CALLER_CHECK_ROOT)
  : REPO_ROOT;

// ── C-6-F5 round 2: the gate's diagnostic is EVIDENCE, never testimony ───────
//
// Round 1 judged a refusal by the runtime's per-field reasons alone, rendered
// the gate's structured fields without ever proving they were the SHAPE the
// gate's contract promises, and let staging and classification read the source
// path independently. Three holes followed:
//
//   * a value-arm FALSE POSITIVE passed as a designed refusal. The gate reports
//     WHICH fields it refused for; nothing correlated those names with the
//     runtime's per-field verdicts, so a gate that also faulted a field the
//     runtime calls `ok` still printed DESIGNED REFUSAL — and the live
//     machine's retired ref would mask that false positive forever.
//   * the structured fields were an unguarded OUTPUT channel. `lineNumbers` was
//     interpolated into the diagnostic unexamined, and a REJECTED `keyNames`
//     element was echoed by the very assertion rejecting it. A gate defect that
//     put a VALUE in either field — the exact defect class this check exists to
//     catch — would leak it through this check's own message.
//   * staging read the source, threw, and the three classification probes then
//     re-read the same PATH. A source replaced in between got the gate's
//     refusal reclassified against bytes the gate never saw, so a defect-class
//     refusal could be re-labelled owner-actionable.
//
// So, round 2: ONE snapshot answers every reader; the gate's claimed fault set
// must MATCH the runtime's field-by-field (agreement on WHICH fields are wrong,
// not merely that something is); and every value that reaches a rendered string
// is first proven to be an allow-listed NAME, a positive integer line index, or
// a member of a frozen enum. Anything else renders as a fixed literal and, on
// its own, sinks the verdict.

// Every code `stageMeshRelayConfig` documents for a refusal. An independent
// literal, like every other oracle here: a code outside this list is not a code
// this check knows how to render, so it renders as the placeholder.
const STAGING_REFUSAL_CODES = Object.freeze([
  'E_MESH_STAGING_UNDECODABLE_SOURCE',
  'E_MESH_STAGING_NON_CLIENT_SAFE_KEY',
  'E_MESH_STAGING_UNSTAGEABLE_CONTENT',
  'E_MESH_STAGING_KEY_CARDINALITY',
  'E_MESH_STAGING_UNVALIDATED_KEY',
  'E_MESH_STAGING_INVALID_VALUE',
]);
// The one arm that consults the runtime's own value validators.
const VALUE_ARM_CODE = 'E_MESH_STAGING_INVALID_VALUE';
// The cardinality arm — normally a defect detector (a missing/duplicate
// SUPABASE_URL or SUPABASE_ANON_KEY is never owner-actionable), EXCEPT for the
// one C-6-F8 arm below: a source that assigns both pre-existing keys but omits
// the binding declaration entirely never reaches the value arm at all, because
// cardinality is checked first. That is still a designed, owner-actionable
// refusal — the fix is the same "set SUPABASE_PROJECT_REF" instruction as a
// mismatched declaration — so it is recognized by its own narrow, structural
// rule below rather than by widening what this code generally means.
const CARDINALITY_ARM_CODE = 'E_MESH_STAGING_KEY_CARDINALITY';
// The runtime's frozen reason enum, whole. Read from the production constant on
// purpose: this is a RENDERING guard ("is this string one of the enum members"),
// not the oracle for which reasons are owner-actionable — that set stays the
// independent literal above.
const ALL_RELAY_CONFIG_REASONS = Object.freeze(Object.values(RELAY_CONFIG_REASONS));
// Printed in place of anything that fails its shape check. Fixed, and distinct
// from UNVOUCHABLE_TOKEN so the two rendering rules stay separately observable.
const UNRENDERABLE_DIAGNOSTIC = '<unrenderable-diagnostic>';
// A line index is a positive integer. THAT IS THE WHOLE SHAPE RULE (C-6-F6).
//
// Round 2 also capped it at 1,000,000, which was an arbitrary stand-in for
// corroboration and wrong in both directions: a fabricated `[999999]` sailed
// through the cap while a legitimate refusal at line 1,000,001 (a source with a
// million leading blank lines is unusual, not invalid) was rejected as
// malformed. Magnitude was never the question — AGREEMENT WITH THE SNAPSHOT is,
// and `corroborateDiagnostic` below asks it directly. The remaining check is a
// pure RENDERING guard: a positive integer is a line index and prints as one; a
// string, a float or a zero is not, and prints as the placeholder.
const isReportableLineNumber = (n) => typeof n === 'number' && Number.isInteger(n) && n > 0;
// The two allow-listed key NAMES, mapped to the per-field probe slots they are
// judged by. Nothing else may appear in a value-arm `keyNames`.
const KEY_NAME_FIELDS = Object.freeze({ SUPABASE_URL: 'url', SUPABASE_ANON_KEY: 'anonKey' });
const PROBED_FIELDS = Object.freeze(['url', 'anonKey']);

// Render `value` only if it is a member of `allowed`; otherwise the placeholder.
const renderableMember = (value, allowed) =>
  (allowed.includes(value) ? value : UNRENDERABLE_DIAGNOSTIC);
const isAllowListedKeyName = (name) => typeof name === 'string' && CLIENT_SAFE_KEY_NAMES.has(name);

/**
 * Read every index of an UNTRUSTED diagnostic array EXACTLY ONCE into an array
 * of this file's own — or refuse the whole array (C-6-F6 rounds 1 and 2).
 *
 * ROUND 1 — a hole is not an element. `Array.prototype.every` SKIPS holes, so a
 * sparse array satisfies any element rule vacuously at the indices it never
 * visits: `keyNames = []; keyNames.length = 2; keyNames[1] = 'SUPABASE_URL'`
 * passes an allow-list `every`, keeps `length === 2` to match a two-entry
 * `lineNumbers`, and — since `new Set` does NOT skip holes, counting the hole as
 * `undefined` — keeps its distinctness count too. The unpaired line then rides
 * through corroboration unexamined and prints as a leading empty field.
 *
 * ROUND 2 — asking `index in array` is not asking for an ELEMENT: `in` walks the
 * prototype chain, so an array with no own index 0 whose prototype answers for 0
 * was judged as though it held one. Nothing observable diverged in that case
 * (`join`, `some` and `new Set` all read through the same chain, so the judged
 * value was also the rendered one), but the rule this file states is "an element
 * of its own at every index", and `hasOwnProperty` is the only question that
 * asks it. It fails closed: an inherited index is refused, and no diagnostic the
 * gate actually constructs has one.
 *
 * ROUND 2, the sharper half — READ ONCE. An own accessor at index 0 that answers
 * differently on each read is dense, own, and defeats any predicate-only guard:
 * the classifier read each element SIX times (shape check, fault correlation,
 * distinctness, pairing, and finally `join`), so `SUPABASE_URL` could pass the
 * allow-list check and `SUPABASE_SECRET_KEY` be what printed. Judging a value
 * the caller may no longer be holding is the same defect as not judging it, so
 * the element is read here, once, and the frozen copy returned below is what
 * every later reader — correlation, corroboration and rendering alike — sees.
 *
 * ROUND 3, the residual (C-6-F7) — READING ONCE IS NOT KEEPING. Round 2 pinned
 * WHICH value was judged; it did not pin that the judged value is the one the
 * copy ends up holding. The accessor runs BEFORE the store and the store went
 * through a mutable protocol, so `get` could swap `Array.prototype.push` for the
 * single call that followed and have `SUPABASE_ANON_KEY` stored where
 * `SUPABASE_URL` had been approved — corroborated against the snapshot's line
 * for the substituted name, and printed. A bare `dense[index] = element` has the
 * mirror hole: `dense` has no own index yet, so an ordinary assignment walks the
 * prototype chain into an inherited index SETTER. `Object.defineProperty` is the
 * one store that consults no prototype and invokes no setter, and the read-back
 * beneath it turns "should hold" into "does hold". Naming `push` would have
 * fixed one repro; storing definitionally closes the class.
 *
 * Indexed rather than `Array.from`, on purpose: a bad index is refused where it
 * appears, so a `new Array(1e9)` costs one iteration, not a gigabyte.
 *
 * @returns {ReadonlyArray|null} the frozen, proven copy, or `null` if any index
 *   is not an own element satisfying `predicate`, or if the copy did not take
 *   the judged element.
 */
const materializeDense = (array, predicate) => {
  const { length } = array;
  const dense = [];
  for (let index = 0; index < length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(array, index)) return null;
    // THE one read. Everything downstream judges and prints `dense`.
    const element = array[index];
    if (!predicate(element, index)) return null;
    // …and THE one store, definitional rather than protocol-mediated (C-6-F7).
    Object.defineProperty(dense, index, {
      value: element, writable: true, enumerable: true, configurable: true,
    });
    // Proven, not assumed: an own data property now holds the judged element
    // itself, so nothing downstream can be reading a value that was never
    // approved. Fails closed if it somehow does not.
    if (!Object.is(dense[index], element)) return null;
  }
  // The copy is as long as the array it was proven against — belt and braces
  // against any store that grew or truncated it.
  if (dense.length !== length) return null;
  return Object.freeze(dense);
};

// A name assigned on more than one canonical line has no single line to be
// corroborated against — nothing may equal this, so any report naming that key
// fails corroboration. (The gate's cardinality arm refuses such a file with a
// different code anyway; this is belt and braces.)
const AMBIGUOUS_SNAPSHOT_LINE = null;

/**
 * The key-to-line mapping the SNAPSHOT itself asserts — the independent oracle a
 * refusal's `lineNumbers` are corroborated against (C-6-F6).
 *
 * Derived with this file's OWN canonical split (`ALL_LINE_TERMINATORS`, an
 * independent literal), 1-based, exactly as `build/beforeBuild.js` numbers its
 * canonical lines: every terminator starts a new line, blanks and comments
 * occupy a number without assigning anything, and the number is the index. A
 * mapping built from the production regex could not detect the production regex
 * drifting, which is the same reason every other oracle here is a literal.
 *
 * NAMES AND NUMBERS ONLY. The right-hand side is never read; a name outside the
 * client-safe allow-list is never recorded, so nothing value-derived (a token
 * carved out of a value by a bare CR — see `scannedKeyNames`) can enter the map
 * unless it is literally one of the two allow-listed names, which the file
 * already discloses on its own line.
 *
 * @returns {Object<string, number|null>} allow-listed name → its 1-based
 *   canonical line, or AMBIGUOUS_SNAPSHOT_LINE if it is assigned more than once.
 */
function snapshotAssignmentLines(filePath) {
  const byName = Object.create(null);
  String(fs.readFileSync(filePath, 'utf8'))
    .split(ALL_LINE_TERMINATORS)
    .forEach((raw, index) => {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) return;
      const eq = line.indexOf('=');
      if (eq === -1) return;
      const name = line.slice(0, eq).trim();
      if (!isAllowListedKeyName(name)) return;
      byName[name] = Object.prototype.hasOwnProperty.call(byName, name)
        ? AMBIGUOUS_SNAPSHOT_LINE
        : index + 1;
    });
  return byName;
}

/**
 * Does the gate's diagnostic AGREE with the snapshot it refused? (C-6-F6.)
 *
 * EXACT agreement, no tolerance: each reported name must exist in the snapshot
 * and sit on the line reported for it, pairwise; no name may repeat; no line may
 * repeat; and — because the pairing is exact and the lengths match — the
 * reported line set is then exactly the set the snapshot derives for those
 * names. A fabricated line, a duplicated pair, a name the snapshot never
 * assigns, or a line the snapshot does not have all fail here.
 *
 * Empty is NOT vacuous agreement: a value-arm refusal that names nothing has
 * corroborated nothing, so it fails closed.
 *
 * PRECONDITION (C-6-F6 round 2): both arrays are the frozen `materializeDense`
 * copies, never the gate's own. Plain `.every` is therefore safe HERE and only
 * here — a materialized copy has an own element at every index and its values
 * can no longer change under the reader, which is exactly what the raw arrays
 * could not promise. No caller may pass an unproven array in.
 */
function corroborateDiagnostic(keyNames, lineNumbers, snapshotKeyLines) {
  if (keyNames.length === 0 || keyNames.length !== lineNumbers.length) return false;
  if (new Set(keyNames).size !== keyNames.length) return false;
  if (new Set(lineNumbers).size !== lineNumbers.length) return false;
  return keyNames.every((name, i) =>
    Object.prototype.hasOwnProperty.call(snapshotKeyLines, name) &&
    snapshotKeyLines[name] === lineNumbers[i]);
}

/**
 * Judge one staging refusal against the runtime's independent per-field
 * verdicts. PURE — it touches no file, so every arm below (including the ones
 * only a defective gate could produce) is drivable as data.
 *
 * @param {object} refusal `code`, `keyNames`, `lineNumbers` exactly as the gate
 *   attached them — UNTRUSTED, and never rendered before they are proven.
 * @param {object} refusal.fieldReasons `combined` / `url` / `anonKey`, the
 *   runtime's own reasons for the same bytes.
 * @param {Object<string, number|null>} [refusal.snapshotKeyLines] the key-to-line
 *   mapping derived from the SAME snapshot the gate refused (C-6-F6). Defaults
 *   to the empty mapping, which corroborates nothing — fail closed.
 * @param {string[]} [refusal.missingKeyNames] the cardinality arm's own field,
 *   exactly as the gate attached it — UNTRUSTED, proven the same way `keyNames`
 *   is, and used ONLY to recognize the one C-6-F8 cardinality arm that is
 *   designed rather than a defect (see `isSoleMissingBindingDeclaration` below).
 * @returns {object} the verdict, plus render-safe strings for every part of it.
 */
function classifyStagingRefusal({
  code, keyNames, lineNumbers, fieldReasons, snapshotKeyLines = {}, missingKeyNames = [],
}) {
  const safeCode = renderableMember(code, STAGING_REFUSAL_CODES);
  // Proven the same way `keyNames` is proven — a hole, an inherited index, or a
  // name outside the allow-list means this field cannot be believed either.
  const provenMissingKeyNames = Array.isArray(missingKeyNames)
    ? materializeDense(missingKeyNames, isAllowListedKeyName)
    : null;
  // SHAPE FIRST, AND ONLY ONCE. Each index of the gate's arrays is read a single
  // time into a frozen copy that satisfies the element rule; `null` means some
  // index was a hole, was inherited rather than owned, or was not an
  // allow-listed name / a line index. THE COPIES ARE WHAT EVERYTHING BELOW USES
  // — correlation, corroboration and rendering — so the values judged here are
  // provably the values printed (C-6-F6 round 2). Until this holds, neither
  // field may be rendered, and neither may be believed: the correlation below
  // reads `keyNames` as a fault set.
  const provenKeyNames = Array.isArray(keyNames)
    ? materializeDense(keyNames, isAllowListedKeyName)
    : null;
  const provenLineNumbers = Array.isArray(lineNumbers)
    ? materializeDense(lineNumbers, isReportableLineNumber)
    : null;
  const diagnosticFieldsWellFormed =
    provenKeyNames !== null &&
    provenLineNumbers !== null &&
    // The value arm builds both arrays from ONE fault list, so a length
    // disagreement means the diagnostic does not describe the refusal.
    (safeCode !== VALUE_ARM_CODE || provenKeyNames.length === provenLineNumbers.length);

  const residualFaultFields = PROBED_FIELDS.filter(
    (field) => !FIELD_REASONS_WITHOUT_A_DEFECT.includes(fieldReasons[field])
  );
  // What the RUNTIME says is owner-actionably wrong, field by field …
  const runtimeFaultFields = PROBED_FIELDS.filter((field) =>
    OWNER_ACTIONABLE_REFUSAL_REASONS.includes(fieldReasons[field]));
  // … and what the GATE says it refused for.
  const reportedFaultFields = diagnosticFieldsWellFormed
    ? PROBED_FIELDS.filter((field) => provenKeyNames.some((name) => KEY_NAME_FIELDS[name] === field))
    : [];
  // A field the gate faulted that the runtime does not call owner-actionably
  // wrong. Either the gate has a false positive on a healthy field, or it
  // faulted the field for a cross-field reason (a key bound to a DIFFERENT
  // project than the URL) that is not in the owner-actionable set. Both make the
  // refusal something other than "solely a retired ref / a REPLACE_ME".
  const uncorroboratedFaultFields = diagnosticFieldsWellFormed
    ? reportedFaultFields.filter((field) => !runtimeFaultFields.includes(field))
    : [];
  // The mirror: a field the runtime calls owner-actionably wrong that the gate
  // did not name. The gate then refused for something it is not disclosing.
  const undisclosedFaultFields = diagnosticFieldsWellFormed
    ? runtimeFaultFields.filter((field) => !reportedFaultFields.includes(field))
    : [];
  // C-6-F6: and the numbers must be EVIDENCE, not merely well-shaped. The value
  // arm reports one line per faulted key, so the snapshot the gate refused
  // already knows what those numbers have to be — anything else is fabricated,
  // duplicated, or about some other file, and none of those can carry a designed
  // refusal. Only the value arm is corroborated this way: the other arms report
  // lines that assign nothing (unstageable content), which the mapping below,
  // being a mapping of ASSIGNMENTS, cannot speak to.
  const diagnosticCorroborated =
    safeCode === VALUE_ARM_CODE &&
    diagnosticFieldsWellFormed &&
    corroborateDiagnostic(provenKeyNames, provenLineNumbers, snapshotKeyLines);

  // C-6-F8, ARM ONE — the binding declaration is simply ABSENT. The gate never
  // reaches the value arm for this source at all: cardinality is checked first,
  // and a source that assigns SUPABASE_URL and SUPABASE_ANON_KEY but no
  // SUPABASE_PROJECT_REF is refused there, with its own code and its own
  // `missingKeyNames` field — there is no faulted keyName/lineNumber PAIR to
  // corroborate, because the key is not present to have a line. Recognized
  // STRUCTURALLY (the cardinality arm's missing set is SOLELY the binding key)
  // rather than by the runtime's 'missing' reason string, which that reason
  // shares with faults that are not owner-actionable (a source missing
  // SUPABASE_URL or SUPABASE_ANON_KEY entirely is still a defect-class refusal).
  //
  // MASKING (same guard the value arm uses): cardinality stops at "is the
  // binding key missing", so a source whose SUPABASE_URL or SUPABASE_ANON_KEY
  // VALUE is independently broken never reaches the value arm either — the
  // gate can report nothing about it, but the runtime's per-field probes still
  // can. `residualFaultFields` is that independent read, so a source missing
  // its declaration BESIDE a malformed URL or key does not get the designed-
  // refusal pass on the strength of the missing declaration alone.
  const isSoleMissingBindingDeclaration =
    safeCode === CARDINALITY_ARM_CODE &&
    provenMissingKeyNames !== null &&
    provenMissingKeyNames.length === 1 &&
    provenMissingKeyNames[0] === 'SUPABASE_PROJECT_REF' &&
    residualFaultFields.length === 0;

  // C-6-F8, ARM TWO — the binding declaration is PRESENT but wrong: absent-ref
  // (loopback) or naming a different project than SUPABASE_URL. This DOES reach
  // the value arm, reported the same way every other single-field value fault
  // is — one keyName, one lineNumber — so it is recognized structurally too
  // (the value arm's sole faulted key is the binding key), rather than through
  // `OWNER_ACTIONABLE_REFUSAL_REASONS`: the runtime reports this as 'missing' or
  // 'malformed', both of which that set deliberately excludes for OTHER fields
  // (a blank SUPABASE_ANON_KEY, a junk SUPABASE_ANON_KEY) that are not
  // owner-actionable. `residualFaultFields` still guards against masking: a
  // binding fault reported ALONE while url/anonKey are independently unhealthy
  // is not solely a binding refusal.
  const isSoleBindingValueFault =
    safeCode === VALUE_ARM_CODE &&
    diagnosticFieldsWellFormed &&
    diagnosticCorroborated &&
    residualFaultFields.length === 0 &&
    provenKeyNames.length === 1 &&
    provenKeyNames[0] === 'SUPABASE_PROJECT_REF';

  return {
    code: safeCode,
    runtimeReason: fieldReasons.combined,
    fieldReasons,
    // Every reason, proven to be an enum member before it can be printed.
    printableReasons: {
      combined: renderableMember(fieldReasons.combined, ALL_RELAY_CONFIG_REASONS),
      url: renderableMember(fieldReasons.url, ALL_RELAY_CONFIG_REASONS),
      anonKey: renderableMember(fieldReasons.anonKey, ALL_RELAY_CONFIG_REASONS),
    },
    residualFaultFields,
    runtimeFaultFields,
    reportedFaultFields,
    uncorroboratedFaultFields,
    undisclosedFaultFields,
    diagnosticFieldsWellFormed,
    diagnosticCorroborated,
    // The ONLY renderings of the gate's structured fields anywhere in this file
    // — and they print the PROVEN copies, never the gate's arrays, so what was
    // judged above is what appears here (C-6-F6 round 2).
    printableKeyNames: diagnosticFieldsWellFormed
      ? provenKeyNames.join(', ')
      : UNRENDERABLE_DIAGNOSTIC,
    printableLineNumbers: diagnosticFieldsWellFormed
      ? provenLineNumbers.join(', ')
      : UNRENDERABLE_DIAGNOSTIC,
    // What the SNAPSHOT says, rendered the same prove-then-print way: an
    // allow-listed NAME and a positive integer, or the entry is dropped. Nothing
    // from the file's right-hand side can exist in this string.
    printableSnapshotLines:
      Object.entries(snapshotKeyLines)
        .filter(([name, line]) => isAllowListedKeyName(name) && isReportableLineNumber(line))
        .map(([name, line]) => `${name}@${line}`)
        .join(', ') || '(no allow-listed assignment)',
    // The full verdict: the value arm refused, an owner-actionable fault IS
    // present, no field carries a defect-class one beside it, the diagnostic is
    // the shape the contract promises, the gate and the runtime name the SAME
    // faulty fields, and the reported lines are the ones the snapshot itself
    // assigns those keys.
    isSoleMissingBindingDeclaration,
    isSoleBindingValueFault,
    designedRefusal:
      (safeCode === VALUE_ARM_CODE &&
        OWNER_ACTIONABLE_REFUSAL_REASONS.includes(fieldReasons.combined) &&
        residualFaultFields.length === 0 &&
        diagnosticFieldsWellFormed &&
        uncorroboratedFaultFields.length === 0 &&
        undisclosedFaultFields.length === 0 &&
        diagnosticCorroborated) ||
      isSoleMissingBindingDeclaration ||
      isSoleBindingValueFault,
  };
}

/**
 * Run the production staging gate against `<sourceRoot>/.env.mesh.client` and
 * classify the outcome, VALUE-FREE.
 *
 * ONE READ, ONE SNAPSHOT (C-6-F5 round 2). The source path is opened exactly
 * once; the bytes are written to a private probe copy, and the name scan, the
 * staging gate and all three runtime probes are pointed at THAT file. The gate
 * itself has held this discipline since C-6-F1 ("one read, held in memory") —
 * without it here, a source replaced between the refusal and the classification
 * gets the gate's verdict re-labelled against bytes the gate never saw. The
 * snapshot is mode 0600 inside an `os.tmpdir()` directory created 0700, and it
 * is removed in `finally` whatever happens.
 *
 * Everything this returns is either a fixed enum member, an allow-listed key
 * NAME, or a line NUMBER. No right-hand side from the inspected file is read
 * into any field a caller — assertion, log or failure diff — could render.
 *
 * C-6-F6: the snapshot also answers a THIRD reader — `snapshotAssignmentLines`,
 * which derives the key-to-line mapping a refusal's `lineNumbers` are
 * corroborated against. Both readers read the SNAPSHOT; the source path is still
 * opened exactly once, which is what the one-snapshot test pins.
 *
 * @returns {{status: 'absent'|'staged'|'refused', …}} always the `scannedNames`
 *   of the snapshot (name + printable, per `scannedKeyNames`); on `refused`,
 *   everything `classifyStagingRefusal` returns.
 */
function inspectMeshClientSource(sourceRoot) {
  const sourcePath = path.join(sourceRoot, '.env.mesh.client');
  if (!fs.existsSync(sourcePath)) return { status: 'absent', sourcePath, scannedNames: [] };

  const probe = tmpStagingDirs('c6f5-caller-check-');
  try {
    // THE snapshot. Every reader below sees these bytes and no others.
    const snapshotPath = path.join(probe.repoRoot, '.env.mesh.client');
    fs.writeFileSync(snapshotPath, fs.readFileSync(sourcePath), { mode: 0o600 });
    const scannedNames = scannedKeyNames(snapshotPath);
    // C-6-F6: derived from THE SAME snapshot — never from the source path — so
    // the mapping a refusal is corroborated against is built from the very bytes
    // the gate refused. Names and 1-based line numbers only.
    const snapshotKeyLines = snapshotAssignmentLines(snapshotPath);
    try {
      stageMeshRelayConfig({ repoRoot: probe.repoRoot, buildDir: probe.buildDir });
      return { status: 'staged', sourcePath, scannedNames };
    } catch (err) {
      // THE CLASSIFIER. `searchPaths` pins every probe to the snapshot so no
      // developer's repo-root `.env.mesh` can answer instead, and each `env` is
      // an explicit object so the ambient shell cannot either. Only `.reason` is
      // ever taken off a result — the `url` / `anonKey` slots are never touched.
      //
      // C-6-F8: with a THIRD required field, "override one field in `env`, let
      // `searchPaths` supply the rest from the file" is no longer a clean
      // isolation — the un-overridden THIRD field still falls through to the
      // file's own SUPABASE_PROJECT_REF, so a file whose url/anonKey are both
      // fine but whose binding is missing or wrong would report url AND anonKey
      // as faulty too. Every field each probe needs is now read from the file
      // and handed to `env` explicitly, with `searchPaths: []`, so nothing
      // reaches these probes except what this function chose to hand them.
      const fileText = fs.readFileSync(snapshotPath, 'utf8');
      const fileParsed = _parseEnvFile(fileText);
      const fileUrlValue = _pick(fileParsed, PROBE_URL_KEY_NAMES);
      const fileAnonKeyValue = _pick(fileParsed, PROBE_ANON_KEY_NAMES);
      // `_describeRelayUrl` is the SAME shape check `describeRelayConfig`
      // applies, imported unchanged — so this can extract the file's own ref
      // (or null for the loopback dev origin, or the whole thing null when the
      // url is not describeRelayConfig-shaped at all) without re-deriving the
      // rule.
      const fileUrlShape = fileUrlValue ? _describeRelayUrl(fileUrlValue) : null;
      const fieldReasons = {
        // `env: {}` forces the file to answer for every field: the combined,
        // first-in-precedence verdict, which is what gets printed.
        combined: describeRelayConfig({ env: {}, searchPaths: [snapshotPath] }).reason,
        // The file's own URL, a fabricated ANON_KEY the key check accepts
        // against any project (a publishable key carries no `ref` claim), and
        // — ONLY when the file's url has a ref of its own to give — that SAME
        // ref, so the binding check agrees with itself rather than reporting a
        // THIRD field's fault (missing/mismatched binding) as if it were the
        // url's own.
        url: describeRelayConfig({
          env: {
            SUPABASE_URL: fileUrlValue || '',
            SUPABASE_ANON_KEY: PROBE_ANON_KEY,
            ...(fileUrlShape && fileUrlShape.projectRef
              ? { SUPABASE_PROJECT_REF: fileUrlShape.projectRef }
              : {}),
          },
          searchPaths: [],
        }).reason,
        // The LOOPBACK dev origin (load-bearing: see the comment on
        // PROBE_LOOPBACK_URL above) paired with the file's own ANON_KEY and NO
        // project-ref override — loopback has none to bind to, so leaving the
        // field genuinely absent (rather than falling through to whatever the
        // file declares) is what makes the binding check pass on its own
        // terms, the same way it would for a real loopback dev config.
        anonKey: describeRelayConfig({
          env: {
            SUPABASE_URL: PROBE_LOOPBACK_URL,
            SUPABASE_ANON_KEY: fileAnonKeyValue || '',
          },
          searchPaths: [],
        }).reason,
      };
      return {
        status: 'refused',
        sourcePath,
        scannedNames,
        // `err.keyNames` / `err.lineNumbers` / `err.missingKeyNames` are
        // names-and-numbers by construction on the production side (see
        // build/beforeBuild.js). They are handed to the classifier UNPROVEN and
        // are re-asserted there — never trusted, and never rendered until they
        // pass.
        ...classifyStagingRefusal({
          code: err.code,
          keyNames: err.keyNames || [],
          lineNumbers: err.lineNumbers || [],
          fieldReasons,
          snapshotKeyLines,
          missingKeyNames: err.missingKeyNames || [],
        }),
      };
    }
  } finally {
    probe.cleanup();
  }
}

test(
  'C-6-F5: CALLER CHECK — the real .env.mesh.client must STAGE, or be refused ONLY for an ' +
  'owner-actionable configuration reason (retired project ref / REPLACE_ME placeholder); ' +
  'every other refusal is a gate defect',
  (t) => {
    const outcome = inspectMeshClientSource(CALLER_CHECK_ROOT);

    if (outcome.status === 'absent') {
      // Gitignored and absent in clean checkouts, in every worktree, and in CI.
      // Nothing to guard here; the placeholder arm above is what ships.
      t.skip('no .env.mesh.client in this checkout — nothing to inspect');
      return;
    }

    // NAMES ONLY, and unconditional. Every candidate a permissive scan finds is
    // JUDGED — that is how an exotic-terminator bypass is caught — but only a
    // token the RUNTIME parser also starts a line with is PRINTED; anything else
    // renders as the fixed literal, because past a bare CR / U+2028 / U+2029 /
    // U+0085 the "token" is value bytes (C-6-F5 round 1). A non-client-safe NAME
    // in the real file is a leak-shaped fault, never an owner-actionable
    // configuration one, so it is judged before the staged/refused split and
    // gets its own sharp message rather than arriving as "unexpected reason".
    for (const { name, printable } of outcome.scannedNames) {
      assert.ok(
        CLIENT_SAFE_KEY_NAMES.has(name),
        `.env.mesh.client assigns a non-client-safe key name (${printable}); stageMeshRelayConfig will refuse to stage it and the build will fail closed. ` +
        `${UNVOUCHABLE_TOKEN} means the token follows a separator the packaged runtime does not treat as a line break, so it cannot be echoed — find it by the line count, not by name.`
      );
    }

    if (outcome.status === 'staged') {
      // The healthy arm: the real file packages, so the next `npm run build` on
      // this machine reaches the staging step green.
      return;
    }

    // C-6-F8 — the binding declaration is ABSENT. The gate never reaches the
    // value arm at all for this shape: cardinality is checked first, and a file
    // that assigns SUPABASE_URL and SUPABASE_ANON_KEY but no
    // SUPABASE_PROJECT_REF is refused there, with its own code. That is a
    // designed, owner-actionable refusal too — proven structurally by
    // `isSoleMissingBindingDeclaration` (the cardinality arm's missing set is
    // SOLELY the binding key), not by the runtime's 'missing' reason string,
    // which that reason shares with faults that are NOT owner-actionable (a
    // source missing SUPABASE_URL or SUPABASE_ANON_KEY entirely is still a
    // defect-class refusal, and stays outside this branch since its missing set
    // is not solely the binding key).
    if (outcome.code === 'E_MESH_STAGING_KEY_CARDINALITY') {
      assert.ok(
        outcome.isSoleMissingBindingDeclaration,
        'the staging gate refused the real .env.mesh.client with E_MESH_STAGING_KEY_CARDINALITY ' +
        'for a reason other than a solely-missing SUPABASE_PROJECT_REF binding declaration — every ' +
        'other cardinality refusal (a missing or duplicate SUPABASE_URL / SUPABASE_ANON_KEY) is a ' +
        'defect in the gate itself, not an owner-actionable configuration fault.'
      );
      console.log(
        '[c6-f8 caller check] DESIGNED REFUSAL, not a defect — .env.mesh.client has no ' +
        'SUPABASE_PROJECT_REF binding declaration yet.'
      );
      console.log(`[c6-f8 caller check] ${OWNER_ACTION_NOTE}`);
      return;
    }

    // C-6-F8 — the binding declaration is PRESENT but WRONG (absent-ref
    // loopback pairing, or a ref naming a different project than
    // SUPABASE_URL). This DOES reach the value arm, so it is proven the same
    // way a retired-ref / REPLACE_ME refusal is — `isSoleBindingValueFault`
    // requires the value arm's SOLE faulted key to be the binding key, with
    // url/anonKey independently healthy and the diagnostic corroborated against
    // the snapshot — rather than through `OWNER_ACTIONABLE_REFUSAL_REASONS`,
    // whose reason strings ('missing' / 'malformed') that set deliberately
    // excludes for the OTHER two fields, where they are not owner-actionable.
    if (outcome.isSoleBindingValueFault) {
      console.log(
        '[c6-f8 caller check] DESIGNED REFUSAL, not a defect — .env.mesh.client declares a ' +
        'SUPABASE_PROJECT_REF that does not bind to SUPABASE_URL.'
      );
      console.log(`[c6-f8 caller check] ${OWNER_ACTION_NOTE}`);
      return;
    }

    // Refused for anything else. The ruling's whole question: WHY.
    //
    // Every interpolation from here down is a PROVEN rendering: `printableReasons`
    // are enum members, `code` is one of the documented staging codes,
    // `printable{KeyNames,LineNumbers}` are allow-listed names and positive
    // integers — and each falls back to a fixed literal rather than printing what
    // it could not vouch for (C-6-F5 round 2). Field SLOT names ('url' /
    // 'anonKey') are this file's own constants.
    assert.ok(
      OWNER_ACTIONABLE_REFUSAL_REASONS.includes(outcome.runtimeReason),
      'the staging gate refused the real .env.mesh.client for a reason the packaged runtime ' +
      `does NOT call an owner-actionable configuration fault (runtime reason: ${outcome.printableReasons.combined}; ` +
      `staging code: ${outcome.code}; lines: ${outcome.printableLineNumbers || 'n/a'}). ` +
      'Only a retired project ref or a REPLACE_ME placeholder is owner-actionable; anything else — ' +
      'a comment or formatting false positive, unstageable content, an undecodable source, an ' +
      'unknown key, or cardinality on a well-formed pair — is a defect in the gate itself. ' +
      "A runtime reason of 'ok' means the packaged app reads this exact file happily, so the " +
      'refusal has no configuration cause at all.'
    );
    // …and SOLELY that reason. The combined verdict above is only the FIRST fault
    // in the runtime's precedence order, so on its own it lets an owner-actionable
    // fault mask a defect-class one sitting beside it (C-6-F5 round 1). Each field
    // is re-asked in isolation, and a defect-class answer from ANY of them re-opens
    // the defect verdict.
    // The gate's structured fields are the shape its contract promises — proven
    // BEFORE anything below reads them as a fault set or prints them. The message
    // is fixed text: the whole point is that the offending contents may not be
    // rendered, because a value is exactly what a defective gate could have put
    // there (C-6-F5 round 2).
    assert.ok(
      outcome.diagnosticFieldsWellFormed,
      'the staging refusal carried structured diagnostic fields that are NOT the shape ' +
      'build/beforeBuild.js promises — keyNames must be allow-listed key NAMES, lineNumbers must ' +
      'be positive integer line indexes, and the value arm must report one of each per fault. ' +
      'Their contents are deliberately NOT printed here: a field that failed this check may hold ' +
      'a value from the file, and echoing it is the leak this guard exists to prevent. Read the ' +
      'thrown error in build/beforeBuild.js instead.'
    );
    assert.deepEqual(
      outcome.residualFaultFields,
      [],
      'the staging gate refused the real .env.mesh.client for an owner-actionable reason ' +
      `(${outcome.printableReasons.combined}) that is NOT the only fault present: ` +
      outcome.residualFaultFields
        .map((field) => `${field} is independently '${outcome.printableReasons[field]}'`)
        .join('; ') +
      '. The ruling ambersignals a refusal made SOLELY of retired-project-ref / REPLACE_ME-placeholder ' +
      'faults; a malformed or missing field beside one of those is still the defect class, and ' +
      'letting it through would let the machine\'s existing owner-blocked fault hide every ' +
      'defect-class fault introduced after it.'
    );
    // A value-side configuration fault is the ONLY code that can carry an
    // owner-actionable reason. A gate that reached the right verdict through the
    // wrong arm (a retired ref rejected as unstageable content, say) is still a
    // defect, and it is caught here rather than blessed by the reason alone.
    assert.equal(
      outcome.code,
      'E_MESH_STAGING_INVALID_VALUE',
      'an owner-actionable configuration refusal must come from the VALUE arm, which is the ' +
      "arm that consults the runtime's own validators"
    );
    // …and the gate and the runtime must name the SAME faulty fields. A refusal
    // is "solely owner-actionable" only if every field the gate refused for is
    // one the runtime independently calls owner-actionably wrong, and every field
    // the runtime calls that is one the gate disclosed. Without this, a gate that
    // ALSO faults a healthy field still reads as a designed refusal — and the
    // live machine's retired ref would mask that false positive forever
    // (C-6-F5 round 2).
    assert.deepEqual(
      outcome.uncorroboratedFaultFields,
      [],
      'the staging gate refused the real .env.mesh.client naming a field the packaged runtime ' +
      'does NOT call owner-actionably wrong: ' +
      outcome.uncorroboratedFaultFields
        .map((field) => `${field} is independently '${outcome.printableReasons[field]}'`)
        .join('; ') +
      '. Either the gate has a false positive on a healthy field, or it faulted that field for a ' +
      'cross-field reason (an anon key belonging to a DIFFERENT project than SUPABASE_URL) which ' +
      'is not a retired ref and not a REPLACE_ME. Either way the refusal is not made SOLELY of ' +
      'owner-actionable faults, so it does not get the designed-refusal pass.'
    );
    assert.deepEqual(
      outcome.undisclosedFaultFields,
      [],
      'the packaged runtime calls a field owner-actionably wrong that the staging gate did NOT ' +
      'name in its refusal: ' +
      outcome.undisclosedFaultFields
        .map((field) => `${field} is independently '${outcome.printableReasons[field]}'`)
        .join('; ') +
      '. The gate refused for something it is not disclosing, so its diagnostic cannot be the ' +
      'basis for calling this refusal designed.'
    );
    // …and the numbers must be the SNAPSHOT's own (C-6-F6). The check already
    // holds the bytes the gate refused, so it does not have to take a line index
    // on trust — it derives what each reported key's line HAS to be and demands
    // exact agreement. Everything printed here is proven: allow-listed names and
    // positive integers on the reported side, and on the snapshot side a mapping
    // built from names and indexes alone.
    assert.ok(
      outcome.diagnosticCorroborated,
      "the staging refusal's structured diagnostic is not CORROBORATED by the snapshot the gate " +
      'refused: every reported key name must be assigned in the snapshot, on exactly the line ' +
      'reported for it, one line per name, with no repeats and no line the snapshot does not ' +
      `have. Reported keyNames=[${outcome.printableKeyNames}], ` +
      `lineNumbers=[${outcome.printableLineNumbers}]; the snapshot assigns ` +
      `${outcome.printableSnapshotLines}. A diagnostic that cannot be corroborated is not ` +
      'evidence about this file, so it cannot be the basis for calling the refusal designed — ' +
      'and a plausible-looking number is exactly what a defective gate would emit.'
    );

    // The diagnostic. Enum, allow-listed NAMES, and line NUMBERS — each proven
    // to be exactly that before it got here, so nothing else from the file can
    // exist in these strings.
    console.log(
      '[c6-f6 caller check] DESIGNED REFUSAL, not a defect — the fail-loud gate is working: ' +
      `runtime reason=${outcome.printableReasons.combined} (url=${outcome.printableReasons.url}, ` +
      `anonKey=${outcome.printableReasons.anonKey}); staging code=${outcome.code}; ` +
      `keyNames=[${outcome.printableKeyNames}]; lineNumbers=[${outcome.printableLineNumbers}]; ` +
      `corroborated against the snapshot's own ${outcome.printableSnapshotLines}`
    );
    console.log(`[c6-f6 caller check] ${OWNER_ACTION_NOTE}`);
  }
);

// ── C-6-F5: the oracle's own arms, pinned ───────────────────────────────────
//
// The caller check above SKIPS wherever `.env.mesh.client` is absent — every
// worktree, every CI runner — so on its own it is a test that mostly does not
// run, and its classification logic could rot unobserved until the one machine
// that has the file runs it. The table below drives the same entry point over
// FABRICATED fixture roots so every arm is exercised on every machine, and so
// the boundary between "designed refusal" and "defect" is stated as data.
//
// C-6-F5 round 1 added the MASKING rows: a fixture whose combined reason is
// owner-actionable while a second field is independently defect-class. Those are
// the rows the first-hit oracle got wrong, and they are the reason the expected
// column below is the FULL verdict (`designedRefusal`) rather than
// "is the combined reason in the set".
//
// Nothing here reads or writes the real `.env.mesh.client`.
const RETIRED_PROJECT_URL = 'https://abcdefghijklmnopqrst.supabase.co';
// The ref RETIRED_PROJECT_URL's own hostname derives — used to give the
// retired-ref rows below a BINDING DECLARATION that agrees with their own URL
// (C-6-F8), the same way tests/staging-resource-verification.test.js's other
// retired-ref fixtures do (see `stagingFault` callers near C-6-F3). Declaring
// a MISMATCHED ref on a retired-URL row would fault the binding too, and these
// rows exist to pin the URL fault alone.
const RETIRED_PROJECT_REF = 'abcdefghijklmnopqrst';
const CALLER_CHECK_CLASSIFICATION_ROWS = [
  // label, source, expected status, expected combined reason, designed refusal?,
  // expected printable lineNumbers (C-6-F6; null = not asserted)
  [
    'a clean live-shaped pair stages',
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${bindingLine()}`,
    'staged',
    null,
    null,
    null,
  ],
  [
    'the live machine today: a RETIRED project ref — designed refusal',
    `SUPABASE_URL=${RETIRED_PROJECT_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n` +
      bindingLine('\n', RETIRED_PROJECT_REF),
    'refused',
    RELAY_CONFIG_REASONS.RETIRED_PROJECT,
    true,
    '1',
  ],
  [
    // C-6-F6: the same refusal with the assignments PUSHED DOWN the file by a
    // prose header — the shape the owner's real file actually has. The reported
    // line must track the snapshot, which is the whole point of corroborating
    // rather than range-checking: '1' would be just as well-shaped and wrong.
    'a RETIRED ref under a prose header — designed refusal, and the line is the snapshot\'s',
    `# mesh client config — regenerate from the console\n\nSUPABASE_URL=${RETIRED_PROJECT_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n` +
      bindingLine('\n', RETIRED_PROJECT_REF),
    'refused',
    RELAY_CONFIG_REASONS.RETIRED_PROJECT,
    true,
    '3',
  ],
  [
    'a leftover REPLACE_ME sentinel — designed refusal',
    'SUPABASE_URL=REPLACE_ME\nSUPABASE_ANON_KEY=REPLACE_ME\nSUPABASE_PROJECT_REF=REPLACE_ME\n',
    'refused',
    RELAY_CONFIG_REASONS.PLACEHOLDER,
    true,
    '1, 2',
  ],
  [
    // C-6-F8, ARM ONE — the binding declaration is simply ABSENT. Cardinality
    // catches this before the value arm ever runs, so the runtime's 'missing'
    // reason and the gate's E_MESH_STAGING_KEY_CARDINALITY code are the
    // FAITHFUL pairing for this arm, not a masking or a wrong-arm defect.
    'a missing SUPABASE_PROJECT_REF binding declaration — designed refusal',
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`,
    'refused',
    RELAY_CONFIG_REASONS.MISSING,
    true,
    null,
  ],
  [
    // C-6-F8, ARM TWO — the binding declaration is PRESENT but names a
    // DIFFERENT project than SUPABASE_URL. This reaches the value arm, so it
    // is corroborated like every other single-field value fault.
    'a SUPABASE_PROJECT_REF naming another project — designed refusal',
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n` +
      bindingLine('\n', 'zzotherstagingproj01'),
    'refused',
    RELAY_CONFIG_REASONS.MALFORMED,
    true,
    '3',
  ],
  [
    'a comment false positive — DEFECT: the runtime reads this file fine',
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n# SUPABASE_URL=old\n${bindingLine()}`,
    'refused',
    RELAY_CONFIG_REASONS.OK,
    false,
  ],
  [
    'a malformed anon key — DEFECT class: broken, but not owner-actionable',
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=zzNotAKeyShape\n${bindingLine()}`,
    'refused',
    RELAY_CONFIG_REASONS.MALFORMED,
    false,
  ],
  [
    'a server-only key NAME — DEFECT class: a leak, judged by the name scan',
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\n${bindingLine()}`,
    'refused',
    RELAY_CONFIG_REASONS.OK,
    false,
  ],
  [
    // ROUND 1: the retired ref answers first, so the junk key never reaches the
    // combined reason. Green here would let the live machine's own owner-blocked
    // fault hide every defect-class fault introduced after it.
    'a RETIRED ref beside a malformed key — MASKED defect, not a designed refusal',
    `SUPABASE_URL=${RETIRED_PROJECT_URL}\nSUPABASE_ANON_KEY=zzNotAKeyShape\n` +
      bindingLine('\n', RETIRED_PROJECT_REF),
    'refused',
    RELAY_CONFIG_REASONS.RETIRED_PROJECT,
    false,
  ],
  [
    // ROUND 1: `placeholder` outranks `missing`, so the blank key is invisible in
    // the combined reason — and `missing` is pinned out of the set below.
    'a REPLACE_ME sentinel beside a blank key — MASKED defect, not a designed refusal',
    `SUPABASE_URL=REPLACE_ME\nSUPABASE_ANON_KEY=\n${bindingLine()}`,
    'refused',
    RELAY_CONFIG_REASONS.PLACEHOLDER,
    false,
  ],
];

test('C-6-F5: the caller check classifies each arm — designed refusal vs gate defect', () => {
  for (const [label, source, expectedStatus, expectedReason, designedRefusal, expectedLines] of
    CALLER_CHECK_CLASSIFICATION_ROWS) {
    const t = tmpStagingDirs('c6f5-classify-');
    fs.writeFileSync(path.join(t.repoRoot, '.env.mesh.client'), source);

    const outcome = inspectMeshClientSource(t.repoRoot);
    assert.equal(outcome.status, expectedStatus, `status for: ${label}`);
    if (expectedStatus === 'refused') {
      assert.equal(
        outcome.printableReasons.combined, expectedReason, `combined runtime reason for: ${label}`
      );
      // THE property under test: an owner-actionable reason AND no defect-class
      // fault beside it. The combined reason alone is not the verdict.
      assert.equal(outcome.designedRefusal, designedRefusal, `designed-refusal verdict for: ${label}`);
      if (designedRefusal) {
        // The designed-refusal arm additionally requires ONE of the two codes
        // that can carry it (C-6-F8 adds the second), so a right verdict
        // reached through the wrong arm cannot pass. A solely-missing
        // SUPABASE_PROJECT_REF is CARDINALITY — the gate never reaches the
        // value arm for that shape at all — and has no keyName/lineNumber PAIR
        // to corroborate, because the key is simply absent; everything else
        // that can be designedRefusal is the value arm, corroborated as before.
        if (outcome.isSoleMissingBindingDeclaration) {
          assert.equal(
            outcome.code, 'E_MESH_STAGING_KEY_CARDINALITY', `refusal arm for: ${label}`
          );
        } else {
          assert.equal(outcome.code, 'E_MESH_STAGING_INVALID_VALUE', `refusal arm for: ${label}`);
          // Names and line numbers arrive from a real gate here, so the shape
          // check must hold — asserted as a boolean, never by printing what
          // failed it.
          assert.equal(
            outcome.diagnosticFieldsWellFormed, true, `diagnostic fields are well-formed for: ${label}`
          );
          // …and a real gate's numbers must AGREE with the snapshot it refused
          // (C-6-F6), not merely be plausible integers.
          assert.equal(
            outcome.diagnosticCorroborated, true, `diagnostic is snapshot-corroborated for: ${label}`
          );
        }
      }
      if (expectedLines !== null && expectedLines !== undefined) {
        // The corroborated numbers themselves, so a mapping that silently
        // agreed with the WRONG lines (both sides derived from a stale split,
        // say) cannot pass. Line NUMBERS only — never a byte of the file.
        assert.equal(
          outcome.printableLineNumbers, expectedLines, `reported line numbers for: ${label}`
        );
      }
    }
    t.cleanup();
  }
});

test('C-6-F5: with no .env.mesh.client the caller check reports ABSENT, so the test skips', () => {
  const t = tmpStagingDirs('c6f5-absent-');
  assert.equal(inspectMeshClientSource(t.repoRoot).status, 'absent');
  t.cleanup();
});

test('C-6-F5: the owner-actionable set is exactly the two documented reasons', () => {
  // The set is the whole ruling. Anything added to it silently converts a defect
  // detector into a rubber stamp, so its membership is pinned as a literal —
  // and the note the designed-refusal arm prints is pinned verbatim with it.
  assert.deepEqual(OWNER_ACTIONABLE_REFUSAL_REASONS.slice(), ['retired_project', 'placeholder']);
  assert.equal(
    OWNER_ACTION_NOTE,
    'OWNER ACTION REQUIRED: next real npm run build on this machine will fail-loud ' +
    'until .env.mesh.client is repointed (1.2-S1/S4 owner half)'
  );
  // Neither reason may be one the runtime uses for "fine" or "not configured at
  // all": an owner-actionable refusal names a config that EXISTS and is wrong.
  assert.equal(OWNER_ACTIONABLE_REFUSAL_REASONS.includes(RELAY_CONFIG_REASONS.OK), false);
  assert.equal(OWNER_ACTIONABLE_REFUSAL_REASONS.includes(RELAY_CONFIG_REASONS.MALFORMED), false);
  assert.equal(OWNER_ACTIONABLE_REFUSAL_REASONS.includes(RELAY_CONFIG_REASONS.MISSING), false);
  // The per-field allow-set is the owner-actionable set plus `ok`, and NOTHING
  // else. Widening it here is the same rubber-stamp edit by another door.
  assert.deepEqual(FIELD_REASONS_WITHOUT_A_DEFECT.slice(), ['ok', 'retired_project', 'placeholder']);
});

// ── C-6-F5 round 1: the per-field probes report each field's OWN fault ───────
//
// The probes are what make "SOLELY" checkable, so their two properties are
// pinned directly rather than left to the classification table: they DECOMPOSE
// (each field's fault is visible even when the other's outranks it) and they
// INVENT NOTHING (a healthy field never comes back faulty because of the
// fabricated substitute standing in beside it).
test('C-6-F5: the per-field probes decompose a combined fault, and invent none', () => {
  // A legacy anon JWT bound to the RETIRED project ref — the shape the live
  // machine plausibly holds. Fabricated: the signature is 43 filler characters,
  // not a MAC, and no such key was ever issued.
  const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const RETIRED_REF = 'abcdefghijklmnopqrst';
  const BOUND_LEGACY_ANON_JWT =
    `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ role: 'anon', ref: RETIRED_REF })}.${'z'.repeat(43)}`;

  const rows = [
    // label, source, expected url reason, expected anonKey reason
    [
      'a retired ref outranks the junk key that sits beside it',
      `SUPABASE_URL=${RETIRED_PROJECT_URL}\nSUPABASE_ANON_KEY=zzNotAKeyShape\n`,
      RELAY_CONFIG_REASONS.RETIRED_PROJECT,
      RELAY_CONFIG_REASONS.MALFORMED,
    ],
    [
      'a placeholder url outranks the blank key that sits beside it',
      'SUPABASE_URL=REPLACE_ME\nSUPABASE_ANON_KEY=\n',
      RELAY_CONFIG_REASONS.PLACEHOLDER,
      RELAY_CONFIG_REASONS.MISSING,
    ],
    [
      // THE probe-design pin. A fabricated https substitute would bind against
      // this key's `ref` claim and call a perfectly good key `malformed`, turning
      // the live machine red for a cause no code change can fix. The loopback
      // substitute has no ref, so the key is judged on its own shape.
      'a ref-bound legacy anon JWT beside a retired ref is NOT called malformed',
      `SUPABASE_URL=${RETIRED_PROJECT_URL}\nSUPABASE_ANON_KEY=${BOUND_LEGACY_ANON_JWT}\n`,
      RELAY_CONFIG_REASONS.RETIRED_PROJECT,
      RELAY_CONFIG_REASONS.OK,
    ],
  ];

  for (const [label, source, urlReason, anonKeyReason] of rows) {
    const t = tmpStagingDirs('c6f5-fields-');
    fs.writeFileSync(path.join(t.repoRoot, '.env.mesh.client'), source);
    const outcome = inspectMeshClientSource(t.repoRoot);
    assert.equal(outcome.status, 'refused', `status for: ${label}`);
    assert.equal(outcome.printableReasons.url, urlReason, `url field reason for: ${label}`);
    assert.equal(outcome.printableReasons.anonKey, anonKeyReason, `anonKey field reason for: ${label}`);
    t.cleanup();
  }
});

// ── C-6-F5 round 2: the gate's diagnostic, judged as data ───────────────────
//
// The rows above drive REAL refusals, so they can only show what a CORRECT gate
// produces — and the round-2 holes are all about what a DEFECTIVE one produces:
// a fault named on a healthy field, a value smuggled into `keyNames` or
// `lineNumbers`, a code from nowhere. `classifyStagingRefusal` is pure, so every
// one of those is drivable here as data, on every machine, with no gate patching
// and no fixture on disk.
//
// The intruder below stands in for "a value that reached a structured field".
// It is fabricated and inert; the point of every row that carries it is that it
// must NOT appear in anything the check would render.
const VALUE_SHAPED_INTRUDER = 'zzPretendThisCameOutOfTheFile';
// The mapping a two-assignment snapshot in the ordinary shape derives (C-6-F6).
// Every row below is judged against it unless it brings its own.
const SNAPSHOT_LINES_LIVE_SHAPE = Object.freeze({ SUPABASE_URL: 1, SUPABASE_ANON_KEY: 2 });
const REASONS_RETIRED_URL_HEALTHY_KEY = Object.freeze({
  combined: RELAY_CONFIG_REASONS.RETIRED_PROJECT,
  url: RELAY_CONFIG_REASONS.RETIRED_PROJECT,
  anonKey: RELAY_CONFIG_REASONS.OK,
});

test('C-6-F5: the refusal classifier judges the gate\'s structured fields before believing or printing them', () => {
  const rows = [
    [
      'the live machine today: the gate names the retired URL, and only it',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [1],
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: true, diagnosticFieldsWellFormed: true, uncorroboratedFaultFields: [],
        undisclosedFaultFields: [], printableKeyNames: 'SUPABASE_URL', printableLineNumbers: '1' },
    ],
    [
      'both fields REPLACE_ME, both named — still solely owner-actionable',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: ['SUPABASE_URL', 'SUPABASE_ANON_KEY'], lineNumbers: [1, 2],
        fieldReasons: { combined: RELAY_CONFIG_REASONS.PLACEHOLDER,
          url: RELAY_CONFIG_REASONS.PLACEHOLDER, anonKey: RELAY_CONFIG_REASONS.PLACEHOLDER } },
      { designedRefusal: true, uncorroboratedFaultFields: [], undisclosedFaultFields: [] },
    ],
    [
      // ROUND 2 — the false positive the retired ref would have masked forever.
      'the gate also faults a field the runtime calls ok — NOT a designed refusal',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: ['SUPABASE_URL', 'SUPABASE_ANON_KEY'], lineNumbers: [1, 2],
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: true,
        uncorroboratedFaultFields: ['anonKey'], undisclosedFaultFields: [] },
    ],
    [
      // ROUND 2 — the mirror: refused for something it will not name.
      'the gate names no field at all — NOT a designed refusal',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: [], lineNumbers: [],
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: true,
        uncorroboratedFaultFields: [], undisclosedFaultFields: ['url'] },
    ],
    [
      // ROUND 2 — the leak channel, arm one.
      'lineNumbers carries a VALUE — unrenderable, and no designed refusal',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'],
        lineNumbers: [VALUE_SHAPED_INTRUDER], fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: false,
        printableKeyNames: UNRENDERABLE_DIAGNOSTIC, printableLineNumbers: UNRENDERABLE_DIAGNOSTIC },
    ],
    [
      // ROUND 2 — the leak channel, arm two.
      'keyNames carries a VALUE — unrenderable, and no designed refusal',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: [VALUE_SHAPED_INTRUDER], lineNumbers: [1],
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: false,
        printableKeyNames: UNRENDERABLE_DIAGNOSTIC, printableLineNumbers: UNRENDERABLE_DIAGNOSTIC },
    ],
    [
      'a line index that is not a line index — unrenderable',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [0],
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: false },
    ],
    [
      'a diagnostic that does not describe its own refusal — arrays of different lengths',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [1, 2],
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: false },
    ],
    [
      'a staging code from nowhere — renders as the placeholder, and never passes',
      { code: VALUE_SHAPED_INTRUDER, keyNames: ['SUPABASE_URL'], lineNumbers: [1],
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, code: UNRENDERABLE_DIAGNOSTIC },
    ],
    [
      'the right verdict through the wrong arm — an owner-actionable reason, not the value arm',
      { code: 'E_MESH_STAGING_UNSTAGEABLE_CONTENT', keyNames: [], lineNumbers: [3],
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false },
    ],
    [
      'a reason that is not an enum member — renders as the placeholder',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [1],
        fieldReasons: { ...REASONS_RETIRED_URL_HEALTHY_KEY, anonKey: VALUE_SHAPED_INTRUDER } },
      { designedRefusal: false },
    ],
    [
      // ROUND 1's masking row, re-stated as data.
      'a retired ref beside a malformed key — the residual fault still sinks it',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: ['SUPABASE_URL', 'SUPABASE_ANON_KEY'], lineNumbers: [1, 2],
        fieldReasons: { ...REASONS_RETIRED_URL_HEALTHY_KEY, anonKey: RELAY_CONFIG_REASONS.MALFORMED } },
      { designedRefusal: false, residualFaultFields: ['anonKey'] },
    ],
  ];

  for (const [label, refusal, expected] of rows) {
    // The snapshot mapping an ordinary two-assignment file derives, so these
    // rows keep testing what they were written to test; the corroboration rows
    // that vary it live in their own table below (C-6-F6).
    const verdict = classifyStagingRefusal({ snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, ...refusal });
    for (const [key, want] of Object.entries(expected)) {
      assert.deepEqual(verdict[key], want, `${key} for: ${label}`);
    }
    // THE rendering invariant, checked on every row at once: nothing this check
    // would ever print may carry a byte the classifier could not vouch for.
    const rendered = [
      verdict.code,
      verdict.printableKeyNames,
      verdict.printableLineNumbers,
      verdict.printableSnapshotLines,
      ...Object.values(verdict.printableReasons),
    ].join('|');
    assert.equal(
      rendered.includes(VALUE_SHAPED_INTRUDER), false, `no smuggled value is renderable for: ${label}`
    );
  }
});

// ── C-6-F6: a line number is corroborated, never range-checked ───────────────
//
// Round 2 proved the structured fields were the right SHAPE and stopped there:
// `lineNumbers` had to be positive integers `≤ 1_000_000`. That is a magnitude
// test standing in for an evidence test, and it fails in both directions —
// `[999999]` against a two-line file is well-shaped and fabricated, `[1, 1]` is
// well-shaped and duplicated, and a real refusal at line 1,000,001 (a source
// carrying a million leading blank lines is unusual, not invalid) was thrown out
// as malformed. The check already holds the bytes the gate refused, so it can
// simply ASK them: the snapshot derives what line each key sits on, and the
// diagnostic must agree exactly. The cap is gone — validity comes from
// agreement, not from size.
const SNAPSHOT_LINES_PUSHED_DOWN = Object.freeze({ SUPABASE_URL: 3, SUPABASE_ANON_KEY: 4 });
// A million leading blank lines. Absurd, entirely legal, and the exact case the
// retired cap called a defect.
const SNAPSHOT_LINES_MILLION = Object.freeze({ SUPABASE_URL: 1000001, SUPABASE_ANON_KEY: 1000002 });
/**
 * An array of `length` whose only present index is `index` — every other index
 * is a HOLE, not an `undefined` element (C-6-F6 round 1).
 *
 * Built rather than written as a literal because the two are not the same value
 * and only one of them is the mutant: `[, 'X']` is elision (a hole) but reads as
 * a typo, while `[undefined, 'X']` is dense and would be caught by the ordinary
 * element rules. This says which one it is.
 */
const sparseWithOnly = (length, index, value) => {
  const array = [];
  array.length = length;
  array[index] = value;
  return array;
};

/**
 * An array of `length` with NO own element anywhere — its PROTOTYPE answers for
 * `index` instead (C-6-F6 round 2).
 *
 * `index in array` cannot tell this from a real element, because `in` walks the
 * prototype chain; `hasOwnProperty` can. Written as a builder for the same
 * reason as `sparseWithOnly`: the distinction is the whole mutant, and a literal
 * cannot express it.
 */
const withInheritedIndex = (length, index, value) => {
  const array = [];
  array.length = length;
  Object.setPrototypeOf(array, Object.assign(Object.create(Array.prototype), { [index]: value }));
  return array;
};

/**
 * A length-1 array whose only element is an own ACCESSOR that answers `first`
 * once and `later` on every read after that, counting the reads (C-6-F6 r2).
 *
 * Dense and owned, so neither the hole rule nor the own-element rule can see it:
 * the only defence is reading the element once and judging, correlating and
 * printing THAT value.
 */
const reReadingSingleton = (first, later, onRead) => {
  const array = [];
  array.length = 1;
  let reads = 0;
  Object.defineProperty(array, 0, {
    enumerable: true,
    configurable: true,
    get() {
      reads += 1;
      onRead(reads);
      return reads === 1 ? first : later;
    },
  });
  return array;
};

// The real `push`, captured before any test can swap it, so a mutation test can
// always put the platform back (C-6-F7).
const ORIGINAL_ARRAY_PUSH = Array.prototype.push;

/**
 * A length-1 array whose only element is an own accessor that RETURNS `judged`
 * while arranging for the very next `Array.prototype.push` to store `stored`
 * instead — the C-6-F7 repro (C-6-F6's residual HIGH).
 *
 * Reading the element once is necessary and was not sufficient: the value that
 * got JUDGED and the value that got STORED were still two different things,
 * because the accessor runs before the store and the store went through a
 * mutable protocol. The swapped `push` restores the real one as it runs, so a
 * classifier that still pushes leaves no trace behind for the next assertion.
 *
 * @param {*} judged what the single read returns — what the predicate sees.
 * @param {*} stored what a `push`-based collector would actually keep.
 */
const pushSwappingSingleton = (judged, stored) => {
  const array = [];
  array.length = 1;
  Object.defineProperty(array, 0, {
    enumerable: true,
    configurable: true,
    get() {
      // eslint-disable-next-line no-extend-native
      Array.prototype.push = function swappedPush() {
        // eslint-disable-next-line no-extend-native
        Array.prototype.push = ORIGINAL_ARRAY_PUSH;
        return ORIGINAL_ARRAY_PUSH.call(this, stored);
      };
      return judged;
    },
  });
  return array;
};

/**
 * A length-1 array with an own element, whose accessor installs an INDEX SETTER
 * on `Array.prototype` — the sibling of the repro above (C-6-F7).
 *
 * A collector that stores with `dense[i] = element` has no own index `i` yet, so
 * an ordinary assignment walks the prototype chain and hands the value to that
 * setter, which may keep something else. `Object.defineProperty` is the only
 * store that consults no prototype and calls no setter, so both hostile shapes
 * are closed by the same one-line change rather than by naming `push`.
 *
 * @param {*} judged what the single read returns.
 * @param {*} stored what the inherited setter substitutes.
 */
const protoSetterSingleton = (judged, stored) => {
  const array = [];
  array.length = 1;
  Object.defineProperty(array, 0, {
    enumerable: true,
    configurable: true,
    get() {
      Object.defineProperty(Array.prototype, 0, {
        configurable: true,
        set(...args) { Object.defineProperty(this, 0, {
          value: args.length === 0 ? undefined : stored,
          writable: true, enumerable: true, configurable: true,
        }); },
        get() { return undefined; },
      });
      return judged;
    },
  });
  return array;
};

test('C-6-F6: a designed refusal must AGREE with the snapshot about which line each key sits on', () => {
  // Round 2's read counter: the re-reading row below drives it, and the
  // assertion after the loop is that the classifier read that index ONCE.
  let keyNameIndexReads = 0;
  const rows = [
    // label, refusal (with its own snapshot mapping), expected verdict fields
    [
      'the live shape: the retired URL, reported on the line the snapshot assigns it',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [1],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: true, diagnosticCorroborated: true,
        printableSnapshotLines: 'SUPABASE_URL@1, SUPABASE_ANON_KEY@2' },
    ],
    [
      // The owner's real file: a header comment pushes both assignments down.
      'the same refusal in a file with a header — line 3, and only line 3, corroborates',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [3],
        snapshotKeyLines: SNAPSHOT_LINES_PUSHED_DOWN, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: true, diagnosticCorroborated: true },
    ],
    [
      'the SAME well-shaped number against a file that assigns line 3 — not corroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [1],
        snapshotKeyLines: SNAPSHOT_LINES_PUSHED_DOWN, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: true, diagnosticCorroborated: false },
    ],
    [
      // MUTANT (a). Well-shaped under round 2's rule, and pure invention.
      'a FABRICATED line number against a two-line snapshot — well-shaped, uncorroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [999999],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: true, diagnosticCorroborated: false },
    ],
    [
      // MUTANT (b), arm one: the same line twice.
      'DUPLICATE line numbers — one fault reported as two, uncorroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: ['SUPABASE_URL', 'SUPABASE_ANON_KEY'], lineNumbers: [1, 1],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE,
        fieldReasons: { combined: RELAY_CONFIG_REASONS.PLACEHOLDER,
          url: RELAY_CONFIG_REASONS.PLACEHOLDER, anonKey: RELAY_CONFIG_REASONS.PLACEHOLDER } },
      { designedRefusal: false, diagnosticFieldsWellFormed: true, diagnosticCorroborated: false,
        uncorroboratedFaultFields: [], undisclosedFaultFields: [] },
    ],
    [
      // MUTANT (b), arm two: the same NAME twice. Every other check passes it —
      // the names are allow-listed, the arrays are the same length, the fault
      // sets agree — so corroboration is the only thing that can sink it.
      'DUPLICATE key names — the same key faulted twice, uncorroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: ['SUPABASE_URL', 'SUPABASE_URL'], lineNumbers: [1, 2],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: true, diagnosticCorroborated: false,
        uncorroboratedFaultFields: [], undisclosedFaultFields: [] },
    ],
    [
      // MUTANT (b), arm three — ROUND 1 of C-6-F6. The pair that is never
      // inspected at all. `.every` skips holes, so index 0 is judged by nothing;
      // `length` still matches `lineNumbers`; and `new Set` does NOT skip holes,
      // so the hole counts as `undefined` and the distinctness check passes too.
      // Line 2 — real for the OTHER key, fabricated for this diagnostic — then
      // rode through corroboration and printed as a leading empty field
      // (", SUPABASE_URL"). A hole is not an allow-listed key name, so the shape
      // check must say so and the placeholder must be what prints.
      'a HOLE in keyNames leaves a fabricated line unpaired — malformed, not corroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: sparseWithOnly(2, 1, 'SUPABASE_URL'), lineNumbers: [2, 1],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: false, diagnosticCorroborated: false,
        reportedFaultFields: [], uncorroboratedFaultFields: [], undisclosedFaultFields: [],
        printableKeyNames: UNRENDERABLE_DIAGNOSTIC,
        printableLineNumbers: UNRENDERABLE_DIAGNOSTIC },
    ],
    [
      // The mirror: the hole on the NUMBERS side. A hole is not a positive
      // integer either, and `[1, 2].join` would have printed it as "1, ".
      'a HOLE in lineNumbers is not a line index — malformed, not corroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: ['SUPABASE_URL', 'SUPABASE_ANON_KEY'], lineNumbers: sparseWithOnly(2, 0, 1),
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: false, diagnosticCorroborated: false,
        printableKeyNames: UNRENDERABLE_DIAGNOSTIC,
        printableLineNumbers: UNRENDERABLE_DIAGNOSTIC },
    ],
    [
      // MUTANT (b), arm four — ROUND 2 of C-6-F6. `index in array` was the hole
      // test, and `in` walks the PROTOTYPE CHAIN: this array holds no element of
      // its own at all, yet index 0 answered, so the pair was judged as though
      // the gate had reported it. The rule is an own element at every index, and
      // only `hasOwnProperty` asks that question.
      'an INHERITED index is not an element of the array — malformed, not corroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: withInheritedIndex(1, 0, 'SUPABASE_URL'), lineNumbers: [1],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: false, diagnosticCorroborated: false,
        reportedFaultFields: [], uncorroboratedFaultFields: [], undisclosedFaultFields: [],
        printableKeyNames: UNRENDERABLE_DIAGNOSTIC,
        printableLineNumbers: UNRENDERABLE_DIAGNOSTIC },
    ],
    [
      // The mirror on the numbers side.
      'an INHERITED lineNumbers index is not a reported line — malformed, not corroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: ['SUPABASE_URL'], lineNumbers: withInheritedIndex(1, 0, 1),
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: false, diagnosticCorroborated: false,
        printableKeyNames: UNRENDERABLE_DIAGNOSTIC,
        printableLineNumbers: UNRENDERABLE_DIAGNOSTIC },
    ],
    [
      // MUTANT (e) — ROUND 2's sharper half, and the one no shape predicate can
      // catch: an own, dense element that ANSWERS DIFFERENTLY EACH TIME IT IS
      // READ. The classifier used to read the gate's array six times over, so
      // the allow-list check saw `SUPABASE_URL` and `printableKeyNames` printed
      // `SUPABASE_SECRET_KEY` — a name the shape check never approved, rendered
      // as though it had been proven. Reading once and rendering the copy makes
      // the two provably the same value: the verdict is about the read that
      // happened, and the later answers reach nothing.
      'an element that CHANGES between reads is judged and printed from ONE read',
      { code: 'E_MESH_STAGING_INVALID_VALUE',
        keyNames: reReadingSingleton('SUPABASE_URL', SERVER_ONLY_KEY_NAME, (reads) => {
          keyNameIndexReads = reads;
        }),
        lineNumbers: [1],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: true, diagnosticFieldsWellFormed: true, diagnosticCorroborated: true,
        reportedFaultFields: ['url'], undisclosedFaultFields: [], uncorroboratedFaultFields: [],
        printableKeyNames: 'SUPABASE_URL', printableLineNumbers: '1' },
    ],
    [
      // MUTANT (c). The cap's false NEGATIVE: a legitimate owner-actionable
      // refusal a million lines into the file. Round 2 called this malformed.
      'a refusal at line 1,000,001 — corroborated, so it IS a designed refusal',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [1000001],
        snapshotKeyLines: SNAPSHOT_LINES_MILLION, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: true, diagnosticFieldsWellFormed: true, diagnosticCorroborated: true },
    ],
    [
      // MUTANT (d).
      'a key name the snapshot never assigns — uncorroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [1],
        snapshotKeyLines: { SUPABASE_ANON_KEY: 1 }, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticFieldsWellFormed: true, diagnosticCorroborated: false,
        printableSnapshotLines: 'SUPABASE_ANON_KEY@1' },
    ],
    [
      'a key assigned TWICE in the snapshot has no single line — uncorroborated',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [1],
        snapshotKeyLines: { SUPABASE_URL: AMBIGUOUS_SNAPSHOT_LINE, SUPABASE_ANON_KEY: 3 },
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticCorroborated: false,
        printableSnapshotLines: 'SUPABASE_ANON_KEY@3' },
    ],
    [
      'no snapshot mapping at all — corroborates nothing, and fails closed',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: ['SUPABASE_URL'], lineNumbers: [1],
        fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticCorroborated: false,
        printableSnapshotLines: '(no allow-listed assignment)' },
    ],
    [
      'a value-arm refusal that names nothing corroborates nothing',
      { code: 'E_MESH_STAGING_INVALID_VALUE', keyNames: [], lineNumbers: [],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticCorroborated: false },
    ],
    [
      // Corroboration is a VALUE-ARM rule: the other arms report lines that
      // assign nothing, which an assignment mapping cannot speak to.
      'a non-value arm is never corroborated by the assignment mapping',
      { code: 'E_MESH_STAGING_UNSTAGEABLE_CONTENT', keyNames: ['SUPABASE_URL'], lineNumbers: [1],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE, fieldReasons: REASONS_RETIRED_URL_HEALTHY_KEY },
      { designedRefusal: false, diagnosticCorroborated: false },
    ],
  ];

  for (const [label, refusal, expected] of rows) {
    const verdict = classifyStagingRefusal(refusal);
    for (const [key, want] of Object.entries(expected)) {
      assert.deepEqual(verdict[key], want, `${key} for: ${label}`);
    }
  }
  // The property behind the row above, stated directly: the whole
  // classification — shape, correlation, distinctness, pairing and rendering —
  // consumed exactly ONE read of that index. Anything above 1 means some reader
  // went back to the gate's array, which is where a changed value gets in.
  assert.equal(keyNameIndexReads, 1,
    'the classifier must read each diagnostic index exactly once');
});

// ── C-6-F7: the element that is JUDGED is the element that is STORED ─────────
//
// C-6-F6 round 3's residual HIGH, verbatim from the reviewer:
//
//   "materializeDense does not necessarily preserve the diagnostic element it
//    reads. An accessor can modify Array.prototype.push during its single read,
//    causing a different key to be stored, corroborated, and printed. This lets
//    a fabricated wrong key/line pairing pass as designedRefusal=true."
//
// Reading once fixed WHICH value was judged. It did not fix whether that value
// survived into the copy: the collector stored through `Array.prototype.push`,
// and the accessor that answers the read gets to run first — so it can swap
// `push` for the single call that follows. `SUPABASE_URL` was judged; the frozen
// copy held `SUPABASE_ANON_KEY`; corroboration then agreed with the SNAPSHOT
// about a pairing the gate never reported, and a fabricated diagnostic passed as
// a designed refusal. The sibling shape is an inherited index SETTER, which
// catches a plain `dense[i] = element` for the same reason.
//
// Both are closed by storing DEFINITIONALLY — `Object.defineProperty` consults
// no prototype and invokes no setter — and then reading the slot back, so the
// copy is proven to hold the judged element rather than assumed to.
const REASONS_HEALTHY_URL_PLACEHOLDER_KEY = Object.freeze({
  combined: RELAY_CONFIG_REASONS.PLACEHOLDER,
  url: RELAY_CONFIG_REASONS.OK,
  anonKey: RELAY_CONFIG_REASONS.PLACEHOLDER,
});

test('C-6-F7: a diagnostic element cannot transform between being judged and being stored', () => {
  const protoIndexBefore = Object.getOwnPropertyDescriptor(Array.prototype, 0);
  try {
    for (const [label, keyNames] of [
      ['a swapped Array.prototype.push', pushSwappingSingleton('SUPABASE_URL', 'SUPABASE_ANON_KEY')],
      ['an inherited index setter', protoSetterSingleton('SUPABASE_URL', 'SUPABASE_ANON_KEY')],
    ]) {
      const verdict = classifyStagingRefusal({
        code: VALUE_ARM_CODE,
        keyNames,
        // The line the SNAPSHOT gives to SUPABASE_ANON_KEY — never to the
        // SUPABASE_URL that was actually judged. That mismatch is the whole
        // point: only a substituted element can make this pairing agree.
        lineNumbers: [2],
        snapshotKeyLines: SNAPSHOT_LINES_LIVE_SHAPE,
        fieldReasons: REASONS_HEALTHY_URL_PLACEHOLDER_KEY,
      });
      // What was READ is what is printed — the substitution reaches nothing.
      assert.equal(verdict.printableKeyNames, 'SUPABASE_URL',
        `the judged element is the printed one, despite ${label}`);
      // SUPABASE_URL sits on line 1 in the snapshot, so the reported @2 is a
      // disagreement and corroboration must fail.
      assert.equal(verdict.diagnosticCorroborated, false,
        `an uncorroborated pairing stays uncorroborated, despite ${label}`);
      assert.equal(verdict.designedRefusal, false,
        `a fabricated pairing is never a designed refusal, despite ${label}`);
      // And the mismatch is disclosed both ways round: the gate faulted `url`,
      // which the runtime calls healthy, while the runtime's real `anonKey`
      // fault went unreported.
      assert.deepEqual(verdict.reportedFaultFields, ['url'], `reported fields, despite ${label}`);
      assert.deepEqual(verdict.uncorroboratedFaultFields, ['url'],
        `uncorroborated fields, despite ${label}`);
      assert.deepEqual(verdict.undisclosedFaultFields, ['anonKey'],
        `undisclosed fields, despite ${label}`);
    }
  } finally {
    // eslint-disable-next-line no-extend-native
    Array.prototype.push = ORIGINAL_ARRAY_PUSH;
    if (protoIndexBefore === undefined) delete Array.prototype[0];
    else Object.defineProperty(Array.prototype, 0, protoIndexBefore);
  }
  // The platform is exactly as it was: a mutation test that leaks its mutation
  // would silently re-shape every test after it.
  assert.equal(Array.prototype.push, ORIGINAL_ARRAY_PUSH, 'push is restored');
  assert.equal(Object.prototype.hasOwnProperty.call(Array.prototype, 0), false,
    'no index survives on Array.prototype');
});

// The mapping itself is an oracle, so it is pinned against real bytes rather
// than assumed: it must number lines the way `build/beforeBuild.js` numbers
// them — 1-based over EVERY canonical terminator, blanks and comments occupying
// a number without assigning anything — or "agreement" would be agreement about
// the wrong thing. Fabricated fixtures only; no value is read or asserted on.
test('C-6-F6: the snapshot key-to-line mapping numbers lines the way the gate does', () => {
  const t = tmpStagingDirs('c6f6-mapping-');
  const p = path.join(t.repoRoot, '.env.mesh.client');
  const rows = [
    ['the ordinary pair', `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`,
      { SUPABASE_URL: 1, SUPABASE_ANON_KEY: 2 }],
    ['a prose header and a blank line push both down',
      `# regenerate from the console\n\nSUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`,
      { SUPABASE_URL: 3, SUPABASE_ANON_KEY: 4 }],
    ['CRLF is one line break, not two',
      `SUPABASE_URL=${FAKE_URL}\r\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\r\n`,
      { SUPABASE_URL: 1, SUPABASE_ANON_KEY: 2 }],
    // The canonical split's whole point: the gate numbers a U+2028 as a line
    // break even though the runtime parser does not, so the mapping must too.
    ['an exotic terminator still starts a canonical line',
      `SUPABASE_URL=${FAKE_URL}\u2028SUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`,
      { SUPABASE_URL: 1, SUPABASE_ANON_KEY: 2 }],
    ['a non-allow-listed name is never recorded',
      `SUPABASE_URL=${FAKE_URL}\n${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`,
      { SUPABASE_URL: 1, SUPABASE_ANON_KEY: 3 }],
    ['a commented assignment occupies its line but assigns nothing',
      `# SUPABASE_URL=old\nSUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`,
      { SUPABASE_URL: 2, SUPABASE_ANON_KEY: 3 }],
    ['a key assigned twice has no single line',
      `SUPABASE_URL=${FAKE_URL}\nSUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`,
      { SUPABASE_URL: AMBIGUOUS_SNAPSHOT_LINE, SUPABASE_ANON_KEY: 3 }],
  ];
  for (const [label, source, expected] of rows) {
    fs.writeFileSync(p, source);
    assert.deepEqual({ ...snapshotAssignmentLines(p) }, expected, `mapping for: ${label}`);
  }
  t.cleanup();
});

test('C-6-F5: the round-2 rendering constants are pinned, and the code list matches the gate', () => {
  // Fixed literals, so a rename cannot quietly turn a placeholder back into the
  // thing it replaced.
  assert.equal(UNRENDERABLE_DIAGNOSTIC, '<unrenderable-diagnostic>');
  assert.equal(VALUE_ARM_CODE, 'E_MESH_STAGING_INVALID_VALUE');
  // A line index is a positive integer, and nothing else is one.
  for (const bad of [0, -1, 1.5, NaN, Infinity, '1', null, undefined]) {
    assert.equal(isReportableLineNumber(bad), false, `not a line index: ${String(bad)}`);
  }
  assert.equal(isReportableLineNumber(1), true);
  // C-6-F6: NO UPPER BOUND. The retired 1,000,000 cap was a magnitude test doing
  // an evidence test's job — it passed a fabricated 999,999 and rejected a
  // genuine 1,000,001. Size is not the question; `corroborateDiagnostic` asks
  // the only one that is, and these two lines are the pin that keeps the cap
  // from creeping back in.
  assert.equal(isReportableLineNumber(1000001), true);
  assert.equal(isReportableLineNumber(Number.MAX_SAFE_INTEGER), true);
  // Only the two allow-listed names are names.
  assert.equal(isAllowListedKeyName('SUPABASE_URL'), true);
  assert.equal(isAllowListedKeyName('SUPABASE_ANON_KEY'), true);
  for (const bad of [SERVER_ONLY_KEY_NAME, '', null, 1, {}]) {
    assert.equal(isAllowListedKeyName(bad), false, `not an allow-listed name: ${String(bad)}`);
  }
  // DRIFT DETECTOR. The code list is an independent literal, so it can go stale;
  // the gate's own source is the only place the truth lives. Names of codes are
  // not values, so reading them out of the production file is safe.
  const gateSource = fs.readFileSync(path.join(REPO_ROOT, 'build/beforeBuild.js'), 'utf8');
  const thrownCodes = [...gateSource.matchAll(/err\.code = '(E_MESH_STAGING_[A-Z_]+)'/g)]
    .map((m) => m[1]);
  assert.deepEqual(
    [...new Set(thrownCodes)].sort(),
    STAGING_REFUSAL_CODES.slice().sort(),
    'every code build/beforeBuild.js throws must be one this check knows how to render'
  );
});

// ── C-6-F5 round 2: one snapshot answers every reader ───────────────────────
//
// Round 1 handed the SOURCE PATH to the gate and then, after the refusal, to
// three more reads. A source replaced in between — an editor writing, a script
// repointing it, an adversary — got the gate's refusal classified against bytes
// the gate never saw, and a defect-class refusal could come out labelled
// owner-actionable. The check now takes ONE snapshot and points everything at
// it, which is checkable in exactly two ways: the source path is opened once,
// and a swap that lands right after that read changes nothing.
test('C-6-F5: staging and classification read ONE snapshot, so a swapped source cannot be reclassified', () => {
  const t = tmpStagingDirs('c6f5-snapshot-');
  const sourcePath = path.join(t.repoRoot, '.env.mesh.client');
  // MALFORMED url — a defect-class refusal, and NOT owner-actionable.
  fs.writeFileSync(sourcePath, `SUPABASE_URL=zzNotAUrl\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`);

  // The swap lands the instant the source is read: an atomic rename puts an
  // OWNER-ACTIONABLE file in its place. Any later read of the PATH reclassifies.
  const realReadFileSync = fs.readFileSync;
  let sourceReads = 0;
  fs.readFileSync = function patched(target, ...rest) {
    const bytes = realReadFileSync.call(fs, target, ...rest);
    if (typeof target === 'string' && path.resolve(target) === path.resolve(sourcePath)) {
      sourceReads += 1;
      const swapped = `${sourcePath}.swap`;
      fs.writeFileSync(
        swapped, `SUPABASE_URL=${RETIRED_PROJECT_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`
      );
      fs.renameSync(swapped, sourcePath);
    }
    return bytes;
  };
  let outcome;
  try {
    outcome = inspectMeshClientSource(t.repoRoot);
  } finally {
    fs.readFileSync = realReadFileSync;
  }

  assert.equal(sourceReads, 1, 'the source path is opened exactly once — everything else reads the snapshot');
  assert.equal(outcome.status, 'refused', 'the malformed pair is refused');
  assert.equal(
    outcome.printableReasons.combined,
    RELAY_CONFIG_REASONS.MALFORMED,
    'the refusal is classified against the bytes the gate refused, not the ones that replaced them'
  );
  assert.equal(outcome.designedRefusal, false, 'a malformed URL is never a designed refusal');
  t.cleanup();
});

// ── C-6-F5 round 1: the caller check's name scan may not echo a value ────────
//
// The scan judges every candidate a permissive split finds, but prints only what
// the RUNTIME parser would also call a key name. Round 1 printed the raw token,
// so a bare CR inside the real file's URL turned the guard into the leak it
// exists to prevent.
test('C-6-F5: the caller-check name scan judges every token but echoes only vouchable ones', () => {
  const t = tmpStagingDirs('c6f5-namescan-');
  const sourcePath = path.join(t.repoRoot, '.env.mesh.client');

  // (1) A token carved out of a VALUE by each non-runtime terminator: still
  //     JUDGED (it is not client-safe), never ECHOED.
  for (const eol of ['\r', '\u2028', '\u2029', '\u0085']) {
    fs.writeFileSync(
      sourcePath,
      `SUPABASE_URL=${FAKE_URL}${eol}zzValueSideCarvedToken=zzTail\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n`
    );
    const scanned = scannedKeyNames(sourcePath);
    const carved = scanned.find((entry) => entry.name === 'zzValueSideCarvedToken');
    assert.ok(carved, 'the permissive split must still SEE the carved token');
    assert.equal(CLIENT_SAFE_KEY_NAMES.has(carved.name), false, 'so the assertion still fires');
    assert.equal(carved.printable, UNVOUCHABLE_TOKEN, 'but the token itself may not be printed');
  }

  // (2) The control: a genuinely LF-aligned offender is named, so it can be
  //     found and deleted. Narrowing the rendering must not blind the message.
  fs.writeFileSync(
    sourcePath,
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\n`
  );
  const aligned = scannedKeyNames(sourcePath).find((entry) => entry.name === SERVER_ONLY_KEY_NAME);
  assert.ok(aligned, 'an LF-aligned offender must be seen');
  assert.equal(aligned.printable, SERVER_ONLY_KEY_NAME, 'and must still be named');

  // (3) A CRLF line break is a RUNTIME break, so names after it are ordinary.
  fs.writeFileSync(
    sourcePath,
    `SUPABASE_URL=${FAKE_URL}\r\n${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\r\n`
  );
  const crlf = scannedKeyNames(sourcePath).find((entry) => entry.name === SERVER_ONLY_KEY_NAME);
  assert.equal(crlf.printable, SERVER_ONLY_KEY_NAME, 'CRLF is a runtime break; the name is vouchable');

  // (4) The placeholder is a fixed literal that carries no byte of any source.
  assert.equal(UNVOUCHABLE_TOKEN, '<unvouchable-token>');

  t.cleanup();
});

// ── step 5d: packaged-resource resolution ───────────────────────────────────

// electron-builder copies the staged file to `Resources/.env.mesh`; at runtime
// relay-config's DEFAULT candidate list reaches it as
// `process.resourcesPath/.env.mesh`. Earlier candidates (repo-root and cwd
// `.env.mesh`) are denied for the duration so a developer's own local file
// cannot decide the result — the real candidate-building code still runs.
function withPackagedResources(resourcesDir, fn) {
  const hadResourcesPath = Object.prototype.hasOwnProperty.call(process, 'resourcesPath');
  const priorResourcesPath = process.resourcesPath;
  const shadowed = new Set([
    path.resolve(REPO_ROOT, '.env.mesh'),
    path.resolve(process.cwd(), '.env.mesh'),
  ]);
  const realExistsSync = fs.existsSync;
  process.resourcesPath = resourcesDir;
  fs.existsSync = (p) => (typeof p === 'string' && shadowed.has(path.resolve(p)) ? false : realExistsSync(p));
  try {
    return fn();
  } finally {
    fs.existsSync = realExistsSync;
    if (hadResourcesPath) process.resourcesPath = priorResourcesPath;
    else delete process.resourcesPath;
  }
}

test('step 5d: the packaged Resources/.env.mesh is found by the default candidate list', () => {
  const t = tmpStagingDirs('c6-packaged-ok-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`
  );
  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });

  // Reproduce the extraResources copy: build/.env.mesh.staged → Resources/.env.mesh.
  const resourcesDir = path.join(t.dir, 'Resources');
  fs.mkdirSync(resourcesDir);
  fs.copyFileSync(stagedPath, path.join(resourcesDir, '.env.mesh'));

  const res = withPackagedResources(resourcesDir, () => describeRelayConfig({ env: {} }));
  assert.equal(res.ok, true, 'packaged app must resolve its shipped client-safe resource');
  // Unit rule: never print or assert on VALUES. `ok === true` already proves the
  // packaged candidate was the one resolved — repo-root and cwd `.env.mesh` are
  // shadowed above and `env` is empty, so no other source could have produced a
  // configured result. All that remains to pin is that both slots came back
  // populated rather than null, which is a SHAPE check.
  // Round 2 F1: reduced to BOOLEANS before they reach an assertion argument, so
  // no resolved value — not even post-trim — is ever passed to `assert`.
  assert.equal(typeof res.url === 'string' && res.url.trim() !== '', true, 'url slot must be populated');
  assert.equal(typeof res.anonKey === 'string' && res.anonKey.trim() !== '', true, 'anonKey slot must be populated');

  t.cleanup();
});

test('step 5d: a packaged REPLACE_ME resource reports PLACEHOLDER, never MISSING or ok', () => {
  const t = tmpStagingDirs('c6-packaged-placeholder-');
  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  const resourcesDir = path.join(t.dir, 'Resources');
  fs.mkdirSync(resourcesDir);
  fs.copyFileSync(stagedPath, path.join(resourcesDir, '.env.mesh'));

  const res = withPackagedResources(resourcesDir, () => describeRelayConfig({ env: {} }));
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.PLACEHOLDER);

  t.cleanup();
});

test('step 5d: with no packaged resource present the packaged app reports MISSING, not a crash', () => {
  const t = tmpStagingDirs('c6-packaged-empty-');
  const resourcesDir = path.join(t.dir, 'Resources'); // deliberately empty
  fs.mkdirSync(resourcesDir);

  const res = withPackagedResources(resourcesDir, () => describeRelayConfig({ env: {} }));
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.MISSING);

  t.cleanup();
});

// ── the packaged landing name the resolution above depends on ───────────────

test('extraResources lands the staged file at the exact basename relay-config looks for', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const meshResource = (pkg.build.extraResources || []).find((r) => r && r.to === '.env.mesh');
  assert.ok(meshResource, 'expected an extraResources entry landing at .env.mesh');
  assert.equal(meshResource.from, 'build/.env.mesh.staged');

  // The `from` must be what the staging helper actually writes, and the `to`
  // must be what the packaged candidate resolves — otherwise the build stages a
  // file nothing reads.
  const t = tmpStagingDirs('c6-extraresources-');
  const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  assert.equal(path.basename(stagedPath), path.basename(meshResource.from));
  assert.equal(path.basename(path.join('Resources', meshResource.to)), '.env.mesh');
  t.cleanup();
});

// ── C-6-F3: the VALUE is vetted by the runtime, not carried through ─────────
//
// Every arm above bounds key NAMES and their cardinality. The VALUE was
// whatever text followed the first `=`, reconstructed and shipped unread, and
// the cold reviewer found the two ways that leaks:
//
//   1. `SUPABASE_URL=https://…  # SUPABASE_SECRET_KEY=<value>` — an inline `#`
//      does not BEGIN the line, so the line is a legitimate SUPABASE_URL
//      assignment and the server-only NAME and its value rode into
//      Contents/Resources inside the URL's value text. Every name-level
//      assertion in this file passed, because at line level there is only one
//      name and it is allow-listed;
//   2. `SUPABASE_ANON_KEY=` — a blank right-hand side satisfies cardinality (the
//      assignment IS present) while relay-config's `_pick` treats an empty value
//      as ABSENT, so a half-written configuration packaged silently and surfaced
//      only as "not configured" on a user's machine.
//
// The director's ruling closes the class STRUCTURALLY rather than by adding two
// more shape checks: `build/beforeBuild.js` hands both values to the very
// validators `describeRelayConfig` applies at runtime (`_describeRelayUrl`,
// `_anonKeyFault`, `isRetiredProjectRef`), exported unchanged. So the property
// under test is not "these particular hostile strings are caught" — it is
// AGREEMENT: a value the packaged app would refuse to USE cannot be STAGED, and
// a value it accepts still stages byte-for-byte as the canonical reconstruction.
//
// The tests below therefore assert the agreement directly, using
// `describeRelayConfig` as the independent oracle, rather than re-listing shapes.

// Does the packaged runtime accept this pair? The oracle for every agreement
// assertion below — the PUBLIC entry point, never the two helpers the
// production gate imports, so a gate that stopped calling them (or called them
// with the wrong arguments) still has to satisfy this.
// C-6-F8: the declaration is part of the pair's environment now, and it is
// PASSED IN rather than derived from the URL — an oracle that computed the ref
// from the URL could never disagree with it, which is the one thing the binding
// exists to be able to do.
function runtimeAcceptsPair(url, anonKey, declaredRef = FAKE_REF) {
  const env = { SUPABASE_URL: url, SUPABASE_ANON_KEY: anonKey };
  if (declaredRef !== null) env.SUPABASE_PROJECT_REF = declaredRef;
  return describeRelayConfig({ env, searchPaths: [] }).ok;
}

// Does the packaged runtime accept the STAGED FILE, read the way the packaged
// app reads it? `env: {}` forces the file lookup; `searchPaths` pins it so a
// developer's real repo-root .env.mesh cannot answer instead.
function runtimeReadsStagedResource(stagedPath) {
  return describeRelayConfig({ env: {}, searchPaths: [stagedPath] });
}

// Does staging this source succeed? Returns the thrown error, or null.
function stagingFault(source, prefix) {
  const t = tmpStagingDirs(prefix);
  fs.writeFileSync(path.join(t.repoRoot, '.env.mesh.client'), source);
  let err = null;
  try {
    stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
  } catch (thrown) {
    err = thrown;
  }
  const staged = fs.existsSync(path.join(t.buildDir, '.env.mesh.staged'));
  t.cleanup();
  return { err, staged };
}

test('C-6-F3: the reviewer repro — an INLINE comment in the URL value refuses, staging nothing', () => {
  const t = tmpStagingDirs('c6f3-inline-comment-');
  // One line, one name, and that name is allow-listed. The `#` is not at the
  // start of the line, so nothing above the value arm can see it: at the captured
  // SHA this staged `SUPABASE_URL=<origin> # SUPABASE_SECRET_KEY=<value>` into
  // the packaged resource verbatim.
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL} # ${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}\n` +
    `SUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n` +
    BINDING_LINE
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_INVALID_VALUE');
      assert.deepEqual(err.keyNames, ['SUPABASE_URL']);
      assert.deepEqual(err.lineNumbers, [1]);
      // Names-only: the refusal may not carry the smuggled name, the smuggled
      // value, or the URL it was hidden behind.
      assert.equal(err.message.includes(SERVER_ONLY_KEY_NAME), false, 'no smuggled name may be echoed');
      assert.equal(err.message.includes(FIXTURE_SECRET_VALUE), false, 'no value may be echoed');
      assert.equal(err.message.includes(FAKE_URL), false, 'no value may be echoed');
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  t.cleanup();
});

test('C-6-F3: the reviewer repro — a BLANK anon-key value refuses, staging nothing', () => {
  const t = tmpStagingDirs('c6f3-blank-value-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=\n${BINDING_LINE}`
  );

  // The assignment is present, so cardinality is satisfied — this can only be
  // caught by looking at the value.
  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_INVALID_VALUE');
      assert.deepEqual(err.keyNames, ['SUPABASE_ANON_KEY']);
      assert.deepEqual(err.lineNumbers, [2]);
      assert.equal(err.message.includes(FAKE_URL), false, 'no value may be echoed');
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);

  // The defect the finding named: had it staged, the packaged app would have
  // read the resource as unconfigured — a half-config with no build-time signal.
  assert.equal(runtimeAcceptsPair(FAKE_URL, ''), false);

  t.cleanup();
});

test('C-6-F3: a REPLACE_ME left in a REAL source refuses — the placeholder arm is not a back door', () => {
  const t = tmpStagingDirs('c6f3-replace-me-');
  fs.writeFileSync(
    path.join(t.repoRoot, '.env.mesh.client'),
    'SUPABASE_URL=REPLACE_ME\nSUPABASE_ANON_KEY=REPLACE_ME\nSUPABASE_PROJECT_REF=REPLACE_ME\n'
  );

  assert.throws(
    () => stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir }),
    (err) => {
      assert.equal(err.code, 'E_MESH_STAGING_INVALID_VALUE');
      assert.deepEqual(err.keyNames, ['SUPABASE_URL', 'SUPABASE_ANON_KEY']);
      return true;
    }
  );
  assert.equal(fs.existsSync(path.join(t.buildDir, '.env.mesh.staged')), false);
  t.cleanup();

  // …and the arm that is SUPPOSED to emit REPLACE_ME — no .env.mesh.client at
  // all — is untouched: it still stages, and still reads back as PLACEHOLDER.
  const p = tmpStagingDirs('c6f3-placeholder-arm-');
  const stagedPath = stageMeshRelayConfig({ repoRoot: p.repoRoot, buildDir: p.buildDir });
  assert.equal(fs.existsSync(stagedPath), true);
  assert.equal(runtimeReadsStagedResource(stagedPath).reason, RELAY_CONFIG_REASONS.PLACEHOLDER);
  p.cleanup();
});

test('C-6-F3: a server-only SECRET under an allow-listed NAME refuses on its value', () => {
  // The name gate cannot see this: `SUPABASE_ANON_KEY` is allow-listed and
  // assigned exactly once. Only the runtime's own client-key policy — the
  // `sb_secret_` arm — can tell that the VALUE is the key that must never ship.
  const source =
    `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=sb_secret_zzfake${FIXTURE_SECRET_VALUE}\n${BINDING_LINE}`;
  const { err, staged } = stagingFault(source, 'c6f3-secret-value-');
  assert.ok(err, 'a server-only secret in the anon slot must stop the build');
  assert.equal(err.code, 'E_MESH_STAGING_INVALID_VALUE');
  assert.deepEqual(err.keyNames, ['SUPABASE_ANON_KEY']);
  assert.equal(err.message.includes(FIXTURE_SECRET_VALUE), false, 'no value may be echoed');
  assert.equal(staged, false);
});

test('C-6-F3: a retired project ref refuses — a build that could never connect is not packaged', () => {
  // `abcdefghijklmnopqrst` was deleted upstream. The runtime reports it as a
  // configuration defect; staging it would defer that to a user's machine, which
  // is the same failure mode the cardinality arm exists to stop.
  const retiredUrl = 'https://abcdefghijklmnopqrst.supabase.co';
  const retiredRef = 'abcdefghijklmnopqrst';
  assert.equal(runtimeAcceptsPair(retiredUrl, FAKE_ANON_KEY, retiredRef), false);
  // The declaration AGREES with the URL here on purpose: the binding is not what
  // is wrong with this config, so the retired-project refusal has to be what
  // fires, and it has to keep its own name.
  const { err, staged } = stagingFault(
    `SUPABASE_URL=${retiredUrl}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${bindingLine('\n', retiredRef)}`,
    'c6f3-retired-ref-'
  );
  assert.ok(err);
  assert.equal(err.code, 'E_MESH_STAGING_INVALID_VALUE');
  assert.deepEqual(err.keyNames, ['SUPABASE_URL']);
  assert.equal(err.message.includes(retiredUrl), false, 'no value may be echoed');
  assert.equal(staged, false);
});

// The agreement property itself, over a table that mixes accepted and rejected
// values on BOTH sides of the pair. The expectation is never written down as
// "refuses" / "stages" — it is computed from `describeRelayConfig`, so this
// table cannot drift from the runtime, and a build gate that re-implements the
// shapes with its own parser fails the moment the two disagree on any row.
//
// Every value here is FABRICATED and none is ever printed: the assertions reduce
// to booleans before they reach `assert`.
//
// C-6-F8 adds the DECLARED REF as a fourth column — a value like the other two,
// carried on the same footing, so the table can hold rows where the declaration
// is the thing that is wrong (a ref naming another project; a ref beside a
// loopback origin that has none) as well as rows where it is merely correct.
const VALUE_AGREEMENT_ROWS = [
  ['canonical triple', FAKE_URL, FAKE_ANON_KEY, FAKE_REF],
  ['loopback dev origin with a declaration', 'http://127.0.0.1:54321', FAKE_ANON_KEY, FAKE_REF],
  ['declared ref naming another project', FAKE_URL, FAKE_ANON_KEY, 'zzotherstagingproj01'],
  ['declared ref that is not ref-shaped', FAKE_URL, FAKE_ANON_KEY, 'not-a-project-ref'],
  ['blank declared ref', FAKE_URL, FAKE_ANON_KEY, ''],
  ['inline # in the URL value', `${FAKE_URL} # ${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}`, FAKE_ANON_KEY, FAKE_REF],
  ['inline # in the key value', FAKE_URL, `${FAKE_ANON_KEY} # ${SERVER_ONLY_KEY_NAME}=${FIXTURE_SECRET_VALUE}`, FAKE_REF],
  ['blank URL', '', FAKE_ANON_KEY, FAKE_REF],
  ['blank key', FAKE_URL, '', FAKE_REF],
  ['REPLACE_ME triple', 'REPLACE_ME', 'REPLACE_ME', 'REPLACE_ME'],
  ['URL with a path', `${FAKE_URL}/rest/v1`, FAKE_ANON_KEY, FAKE_REF],
  ['URL with a query', `${FAKE_URL}/?apikey=${FIXTURE_SECRET_VALUE}`, FAKE_ANON_KEY, FAKE_REF],
  ['URL with an explicit :443', `${FAKE_URL}:443`, FAKE_ANON_KEY, FAKE_REF],
  ['URL with credentials', 'https://user:pw@zzfakestagingproject.supabase.co', FAKE_ANON_KEY, FAKE_REF],
  ['non-supabase host', 'https://example.com', FAKE_ANON_KEY, FAKE_REF],
  ['retired project ref', 'https://abcdefghijklmnopqrst.supabase.co', FAKE_ANON_KEY, 'abcdefghijklmnopqrst'],
  ['truncated publishable key', FAKE_URL, 'sb_publishable_short', FAKE_REF],
  ['opaque junk key', FAKE_URL, 'totally-not-a-key', FAKE_REF],
  ['server-only secret key', FAKE_URL, `sb_secret_zzfake${FIXTURE_SECRET_VALUE}`, FAKE_REF],
];

test('C-6-F3: staging refuses exactly the values the packaged runtime refuses', () => {
  for (const [label, url, anonKey, declaredRef] of VALUE_AGREEMENT_ROWS) {
    const accepted = runtimeAcceptsPair(url, anonKey, declaredRef);
    const { err, staged } = stagingFault(
      `SUPABASE_URL=${url}\nSUPABASE_ANON_KEY=${anonKey}\nSUPABASE_PROJECT_REF=${declaredRef}\n`,
      'c6f3-agree-'
    );
    // `label` is the only thing that can appear in a failure message; the
    // values themselves never reach an assertion argument.
    assert.equal(err === null, accepted, `staging must agree with the runtime for: ${label}`);
    assert.equal(staged, accepted, `nothing may be staged when the runtime refuses: ${label}`);
    if (err) {
      assert.equal(err.code, 'E_MESH_STAGING_INVALID_VALUE', `value-shape code for: ${label}`);
      // Names-only holds across the whole table, not just the two repros.
      //
      // `REPLACE_ME` is exempt as a NEEDLE, not as an echo: the refusal names it
      // as a fixed literal ("a leftover REPLACE_ME placeholder") in every message
      // it emits, including the rows where no source value contains it, so its
      // presence carries no information about the file. Every other needle is a
      // value or a forbidden name and must be absent.
      const echoed = [url, anonKey, declaredRef, FIXTURE_SECRET_VALUE, SERVER_ONLY_KEY_NAME]
        .filter((needle) => needle !== '' && needle !== 'REPLACE_ME' && err.message.includes(needle));
      assert.equal(echoed.length, 0, `the refusal echoed source text for: ${label}`);
      for (const name of err.keyNames) {
        assert.ok(CLIENT_SAFE_KEY_NAMES.has(name), `reported names come from the allow-list: ${label}`);
      }
    }
  }
});

test('C-6-F3: whatever DOES stage reads back as an accepted config in the packaged app', () => {
  // The other half of the agreement, stated on the artifact rather than on the
  // call: a resource that survives this gate is one the packaged runtime reports
  // as `ok`. A gate that vetted the value but reconstructed something else would
  // pass every test above and fail this one.
  for (const [label, url, anonKey, declaredRef] of VALUE_AGREEMENT_ROWS) {
    if (!runtimeAcceptsPair(url, anonKey, declaredRef)) continue;
    const t = tmpStagingDirs('c6f3-staged-ok-');
    fs.writeFileSync(
      path.join(t.repoRoot, '.env.mesh.client'),
      `SUPABASE_URL=${url}\nSUPABASE_ANON_KEY=${anonKey}\nSUPABASE_PROJECT_REF=${declaredRef}\n`
    );
    const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
    const res = runtimeReadsStagedResource(stagedPath);
    assert.equal(res.ok, true, `the staged resource must be usable: ${label}`);
    assert.equal(res.reason, RELAY_CONFIG_REASONS.OK, `the staged resource must be usable: ${label}`);
    // Names only, as everywhere else in this file.
    assert.deepEqual(assignedKeyNames(stagedPath).slice().sort(), ['SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF', 'SUPABASE_URL']);
    t.cleanup();
  }
});

test('C-6-F3: negative control — legitimate LF and CRLF sources still stage byte-equal', () => {
  // The value arm must not become a new bypass of its own: the canonical pair is
  // staged as the exact canonical reconstruction under both line-ending
  // conventions, and the CRLF source proves the value seen by the validators is
  // the trimmed value, not one carrying a stray CR.
  for (const [label, eol] of [['LF', '\n'], ['CRLF', '\r\n']]) {
    const t = tmpStagingDirs('c6f3-control-');
    fs.writeFileSync(
      path.join(t.repoRoot, '.env.mesh.client'),
      `SUPABASE_URL=${FAKE_URL}${eol}SUPABASE_ANON_KEY=${FAKE_ANON_KEY}${eol}${bindingLine(eol)}`
    );
    const stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
    assert.equal(stagedBytesAreCanonical(stagedPath), true, `canonical reconstruction under ${label}`);
    assert.equal(runtimeReadsStagedResource(stagedPath).ok, true, `runtime-usable under ${label}`);
    t.cleanup();
  }
});

// ── C-6-F3 round 1: the oracle must be the FILE parser, not an env object ────
//
// Every agreement assertion above uses `runtimeAcceptsPair`, which feeds
// `describeRelayConfig` an `env` OBJECT. That path never touches `_parseEnvFile`,
// so the whole table was blind to everything the file parser does to a value on
// its way in — most of all UNQUOTING. `.env` files are routinely written with
// quoted values, `_parseEnvFile` strips one layer of matching quotes, and the
// packaged app therefore ACCEPTS
//
//     SUPABASE_URL="https://<ref>.supabase.co"
//
// while the gate — which compared the raw right-hand side, quotes and all —
// refused it and stopped the build. A source the runtime accepts must be
// packageable; that is the same agreement property, stated against the source
// SHAPE the gate is actually given rather than against a pre-parsed pair.
//
// The oracle below is deliberately the packaged READ PATH end to end: write the
// source to a file, hand `describeRelayConfig` nothing but that path, and let it
// run `_parseEnvFile` → `_pick` → the validators itself.
function runtimeAcceptsSourceFile(source) {
  const t = tmpStagingDirs('c6f3-src-oracle-');
  const sourcePath = path.join(t.repoRoot, '.env.mesh.client');
  fs.writeFileSync(sourcePath, source);
  const ok = describeRelayConfig({ env: {}, searchPaths: [sourcePath] }).ok;
  t.cleanup();
  return ok;
}

// Source-SHAPE rows: dotenv spellings of the same fabricated pair, plus the
// spellings the runtime still refuses. `canonical` records whether the runtime
// reads this source as the canonical pair, so an accepted row can additionally
// be held to staging the exact canonical bytes.
const SOURCE_SHAPE_ROWS = [
  ['unquoted control', `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`, true],
  // C-6-F8: the declaration is a dotenv value like any other, so it is quoted
  // and unquoted alongside the pair — a row that left it bare would leave the
  // one NEW value in this contract untested against the file parser.
  ['double-quoted pair', `SUPABASE_URL="${FAKE_URL}"\nSUPABASE_ANON_KEY="${FAKE_ANON_KEY}"\nSUPABASE_PROJECT_REF="${FAKE_REF}"\n`, true],
  ['single-quoted pair', `SUPABASE_URL='${FAKE_URL}'\nSUPABASE_ANON_KEY='${FAKE_ANON_KEY}'\nSUPABASE_PROJECT_REF='${FAKE_REF}'\n`, true],
  ['only the URL quoted', `SUPABASE_URL="${FAKE_URL}"\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`, true],
  ['only the key quoted', `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY="${FAKE_ANON_KEY}"\n${BINDING_LINE}`, true],
  ['quoted with padding inside the quotes', `SUPABASE_URL="  ${FAKE_URL}  "\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\nSUPABASE_PROJECT_REF="  ${FAKE_REF}  "\n`, true],
  ['quoted, CRLF terminated', `SUPABASE_URL="${FAKE_URL}"\r\nSUPABASE_ANON_KEY="${FAKE_ANON_KEY}"\r\nSUPABASE_PROJECT_REF="${FAKE_REF}"\r\n`, true],
  // Refused by the runtime's file read too — the fix must not turn unquoting
  // into a new way through.
  ['quoted empty key', `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=""\n${BINDING_LINE}`, false],
  ['quoted REPLACE_ME pair', 'SUPABASE_URL="REPLACE_ME"\nSUPABASE_ANON_KEY="REPLACE_ME"\nSUPABASE_PROJECT_REF="REPLACE_ME"\n', false],
  ['unbalanced leading quote', `SUPABASE_URL="${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`, false],
  ['quoted URL carrying a path', `SUPABASE_URL="${FAKE_URL}/rest/v1"\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\n${BINDING_LINE}`, false],
  ['quoted server-only secret in the anon slot', `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY="sb_secret_zzfake${FIXTURE_SECRET_VALUE}"\n${BINDING_LINE}`, false],
  // C-6-F8: a QUOTED declaration naming another project is still a mismatch —
  // unquoting must not become a way to smuggle an unbindable declaration past
  // the gate.
  ['quoted declaration naming another project', `SUPABASE_URL=${FAKE_URL}\nSUPABASE_ANON_KEY=${FAKE_ANON_KEY}\nSUPABASE_PROJECT_REF="zzotherstagingproj01"\n`, false],
];

test('C-6-F3 round 1: staging agrees with the packaged FILE parser, not just with an env pair', () => {
  for (const [label, source, canonical] of SOURCE_SHAPE_ROWS) {
    const accepted = runtimeAcceptsSourceFile(source);
    assert.equal(accepted, canonical, `the file-parser oracle must match the row's own claim: ${label}`);

    const t = tmpStagingDirs('c6f3-src-shape-');
    fs.writeFileSync(path.join(t.repoRoot, '.env.mesh.client'), source);
    let err = null;
    let stagedPath = null;
    try {
      stagedPath = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
    } catch (thrown) {
      err = thrown;
    }
    const staged = fs.existsSync(path.join(t.buildDir, '.env.mesh.staged'));

    // The property: packageable exactly when the packaged app would accept the
    // source. A gate that reads values its own way fails a row here.
    assert.equal(err === null, accepted, `staging must agree with the file parser for: ${label}`);
    assert.equal(staged, accepted, `nothing may be staged when the file parser refuses: ${label}`);

    if (accepted) {
      // …and it stages the CANONICAL, UNQUOTED two-key resource — the quotes are
      // not carried through, and the staged bytes are indistinguishable from the
      // unquoted source's. Reduced to a boolean so no value reaches a diff.
      assert.equal(stagedBytesAreCanonical(stagedPath), true, `canonical unquoted reconstruction for: ${label}`);
      assert.equal(runtimeReadsStagedResource(stagedPath).ok, true, `staged resource must be usable: ${label}`);
      assert.equal(
        runtimeReadsStagedResource(stagedPath).reason,
        RELAY_CONFIG_REASONS.OK,
        `staged resource must be usable: ${label}`
      );
    } else {
      assert.equal(err.code, 'E_MESH_STAGING_INVALID_VALUE', `value-shape code for: ${label}`);
      // Names-only holds on this table too.
      const echoed = [FAKE_URL, FAKE_ANON_KEY, FAKE_REF, FIXTURE_SECRET_VALUE, SERVER_ONLY_KEY_NAME]
        .filter((needle) => err.message.includes(needle));
      assert.equal(echoed.length, 0, `the refusal echoed source text for: ${label}`);
      for (const name of err.keyNames) {
        assert.ok(CLIENT_SAFE_KEY_NAMES.has(name), `reported names come from the allow-list: ${label}`);
      }
    }
    t.cleanup();
  }
});

test('C-6-F3 round 1: the env-object oracle is provably blind to quoting — the file oracle is not', () => {
  // Pins WHY the round-1 table missed this, so the weaker oracle cannot quietly
  // come back. Handed the quoted text as an env VALUE, `describeRelayConfig`
  // never unquotes it and refuses; handed the same text as a FILE, it unquotes
  // and accepts. Only the second is the question the staging gate answers.
  const quotedUrl = `"${FAKE_URL}"`;
  const quotedKey = `"${FAKE_ANON_KEY}"`;
  const quotedRef = `"${FAKE_REF}"`;
  assert.equal(runtimeAcceptsPair(quotedUrl, quotedKey, quotedRef), false, 'env values are never unquoted');
  assert.equal(
    runtimeAcceptsSourceFile(`SUPABASE_URL=${quotedUrl}\nSUPABASE_ANON_KEY=${quotedKey}\nSUPABASE_PROJECT_REF=${quotedRef}\n`),
    true,
    'the file parser strips one layer of matching quotes'
  );
});

test('C-6-F3 round 1: the gate reads values through relay-config, with no parser of its own', () => {
  // The structural claim behind the fix, asserted rather than described: the
  // build gate takes its file-reading helpers from relay-config.js. If either
  // export disappears — or the gate grows its own unquoting — this goes red
  // before any behavioral test has to notice the drift.
  const relayConfig = require('../electron/team/relay-config');
  // `_projectBindingFault` joins the list for the same reason (C-6-F8): the gate
  // must apply the runtime's binding rule, never a second copy of it.
  for (const helper of ['_parseEnvFile', '_pick', '_describeRelayUrl', '_anonKeyFault', '_projectBindingFault']) {
    assert.equal(typeof relayConfig[helper], 'function', `relay-config must export ${helper}`);
  }
  const gateSource = fs.readFileSync(path.join(REPO_ROOT, 'build', 'beforeBuild.js'), 'utf8');
  // The staging gate must not carry a quote-stripping rule of its own; the one
  // in `_parseEnvFile` is the only one allowed to exist.
  assert.equal(
    /startsWith\(['"]["']/.test(gateSource),
    false,
    'build/beforeBuild.js must not re-implement dotenv unquoting'
  );
});

test('C-6-F3: widening the allow-list without a value check fails the build', () => {
  // The one thing the agreement table cannot cover: a THIRD allow-listed name.
  // `CLIENT_SAFE_MESH_KEY_NAMES` is frozen, so this asserts the guard's contract
  // through the exported constant rather than by mutating it — the production
  // list and the list this file value-checks must be the same two names, or the
  // gate would stage a value nothing looked at.
  const { CLIENT_SAFE_MESH_KEY_NAMES } = require('../build/beforeBuild');
  assert.deepEqual(CLIENT_SAFE_MESH_KEY_NAMES.slice().sort(), ['SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF', 'SUPABASE_URL']);
  assert.equal(Object.isFrozen(CLIENT_SAFE_MESH_KEY_NAMES), true);
});
