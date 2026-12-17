'use strict';

// C-6-F8 — THE PUBLISHABLE-KEY PROJECT-REFERENCE BINDING.
//
// THE GAP THIS FILE PINS. `sb_publishable_…` keys are opaque: unlike a legacy
// anon JWT (which carries a `ref` claim, checked since C-6-F1) they say nothing
// about which Supabase project issued them. So at the captured SHA the ONLY
// ref-binding the product had was:
//
//   * the legacy-JWT `ref` claim vs the URL's ref, and
//   * the hardcoded RETIRED_PROJECT_REFS denylist.
//
// A publishable key paired with an arbitrary, syntactically-valid, WRONG project
// ref therefore passed BOTH the runtime loader and the build-time staging gate
// silently, and the wrong project only surfaced as an unexplained auth failure
// on a user's machine. That is the same class of deferred lie the whole C-6
// family exists to remove, and it was the one member of the class still open.
//
// THE CLOSURE. A publishable key cannot prove its own project, and no network
// call is permitted at build time, so the binding is made an EXPLICIT, REQUIRED
// part of the client config contract: `SUPABASE_PROJECT_REF` re-states — as an
// independent statement, taken from the dashboard of the project the KEY was
// copied from — which project the config is for, and it is cross-checked against
// the ref derived from SUPABASE_URL. Absent, malformed, or disagreeing → FAIL
// CLOSED, at the runtime loader AND at the staging gate (which runs the runtime's
// own validator), and the proven binding is recorded in the staged artifact so a
// later drift between the packaged URL and the packaged declaration is caught
// too.
//
// Hermetic by construction: every case supplies `env` explicitly or pins
// `searchPaths`/a tmp repo root, so a developer's real .env.mesh* cannot answer.
//
// EVERY REF, URL AND KEY BELOW IS FABRICATED. Nothing here names a live project.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  describeRelayConfig,
  loadRelayConfig,
  RELAY_CONFIG_REASONS,
  _projectBindingFault,
} = require('../electron/team/relay-config');
const { stageMeshRelayConfig } = require('../build/beforeBuild');

// Visibly fake, and shaped like a real ref (20 lowercase alphanumerics) so the
// SHAPE rule is never what does the rejecting in the mismatch cases.
const REF = 'zzfakebindingproj001';
const WRONG_REF = 'zzfakebindingproj002';
const URL_FOR = (ref) => `https://${ref}.supabase.co`;
// A fabricated key in the CURRENT publishable shape. It is deliberately VALID:
// the whole point of the gap is that a perfectly well-formed publishable key
// carries no project, so the key must never be what fails in these cases.
const PUBLISHABLE_KEY = 'sb_publishable_zzfakeBindingKeyBody01234';

const HS256_SIG = Buffer.alloc(32, 0x5a).toString('base64url');
function anonJwt(claims) {
  const seg = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${seg({ alg: 'HS256', typ: 'JWT' })}.${seg({ role: 'anon', iss: 'supabase', ...claims })}.${HS256_SIG}`;
}

function describe(env) {
  return describeRelayConfig({ env, searchPaths: [] });
}

function tmpStagingDirs(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const repoRoot = path.join(dir, 'repo');
  const buildDir = path.join(dir, 'build');
  fs.mkdirSync(repoRoot);
  fs.mkdirSync(buildDir);
  return { dir, repoRoot, buildDir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// Stage a source; return the thrown error (or null) and whether anything landed.
function stagingFault(source, prefix) {
  const t = tmpStagingDirs(prefix);
  fs.writeFileSync(path.join(t.repoRoot, '.env.mesh.client'), source);
  let err = null;
  let stagedText = null;
  try {
    const p = stageMeshRelayConfig({ repoRoot: t.repoRoot, buildDir: t.buildDir });
    stagedText = fs.readFileSync(p, 'utf8');
  } catch (thrown) {
    err = thrown;
  }
  const staged = fs.existsSync(path.join(t.buildDir, '.env.mesh.staged'));
  t.cleanup();
  return { err, staged, stagedText };
}

// ── THE REPRO ───────────────────────────────────────────────────────────────

test('C-6-F8 repro: a WRONG project ref beside a valid publishable key is refused, not staged', () => {
  // The exact recorded gap. Every value here is individually well-formed: the
  // URL is a bare `https://<20-char ref>.supabase.co` origin that is not on the
  // retired denylist, and the key is a full-length `sb_publishable_…`. Nothing
  // in the pre-C-6-F8 product could tell that they name DIFFERENT projects, so
  // this staged green and the fault was deferred to a user's machine.
  const { err, staged } = stagingFault(
    `SUPABASE_URL=${URL_FOR(WRONG_REF)}\n` +
    `SUPABASE_ANON_KEY=${PUBLISHABLE_KEY}\n` +
    `SUPABASE_PROJECT_REF=${REF}\n`,
    'c6f8-wrong-ref-'
  );
  assert.ok(err, 'the staging gate must REFUSE a config whose declared project is not the URL’s');
  assert.equal(err.code, 'E_MESH_STAGING_INVALID_VALUE');
  assert.deepEqual(err.keyNames, ['SUPABASE_PROJECT_REF']);
  assert.equal(staged, false, 'nothing may be staged when the binding cannot be proven');
  // Names-only: no ref, URL or key byte may reach the operator-facing message.
  for (const needle of [REF, WRONG_REF, PUBLISHABLE_KEY, URL_FOR(WRONG_REF)]) {
    assert.equal(err.message.includes(needle), false, 'the refusal must not echo a source value');
  }
});

test('C-6-F8 repro, runtime half: the loader refuses the same mismatched pair', () => {
  const res = describe({
    SUPABASE_URL: URL_FOR(WRONG_REF),
    SUPABASE_ANON_KEY: PUBLISHABLE_KEY,
    SUPABASE_PROJECT_REF: REF,
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.MALFORMED);
  assert.equal(res.field, 'projectRef');
  assert.match(res.message, /different Supabase project/i);
  assert.equal(loadRelayConfig({
    env: { SUPABASE_URL: URL_FOR(WRONG_REF), SUPABASE_ANON_KEY: PUBLISHABLE_KEY, SUPABASE_PROJECT_REF: REF },
    searchPaths: [],
  }), null);
});

// ── THE FAIL-CLOSED BRANCHES ────────────────────────────────────────────────

test('C-6-F8: the binding declaration is REQUIRED — absence fails closed, it does not pass through', () => {
  // The pre-C-6-F8 shape of every real config: URL + publishable key, nothing
  // else. It must not silently keep working, because "silently keeps working"
  // is precisely the fail-open being closed. It fails with an instruction.
  const res = describe({ SUPABASE_URL: URL_FOR(REF), SUPABASE_ANON_KEY: PUBLISHABLE_KEY });
  assert.equal(res.ok, false, 'a config with no declared project ref must NOT be accepted');
  assert.equal(res.reason, RELAY_CONFIG_REASONS.MISSING);
  assert.equal(res.field, 'projectRef');
  assert.match(res.message, /SUPABASE_PROJECT_REF/);
  // A precise operator instruction, not just a symptom.
  assert.match(res.message, /dashboard/i);
});

test('C-6-F8: a declaration that is not ref-SHAPED fails closed', () => {
  for (const bad of ['not a ref', 'ZZ', `${REF}x`, REF.slice(0, 19), 'zzfake-binding-pro01']) {
    const res = describe({
      SUPABASE_URL: URL_FOR(REF),
      SUPABASE_ANON_KEY: PUBLISHABLE_KEY,
      SUPABASE_PROJECT_REF: bad,
    });
    assert.equal(res.ok, false, `expected ${JSON.stringify(bad)} to be rejected`);
    assert.equal(res.reason, RELAY_CONFIG_REASONS.MALFORMED, bad);
    assert.equal(res.field, 'projectRef', bad);
  }
});

test('C-6-F8: a REPLACE_ME declaration is PLACEHOLDER, not a mismatch', () => {
  const res = describe({
    SUPABASE_URL: URL_FOR(REF),
    SUPABASE_ANON_KEY: PUBLISHABLE_KEY,
    SUPABASE_PROJECT_REF: 'REPLACE_ME',
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.PLACEHOLDER);
  assert.equal(res.field, 'projectRef');
});

test('C-6-F8: a loopback origin has no project to bind to, so a declaration is a contradiction', () => {
  // `supabase start` serves http://127.0.0.1:<port>, which carries no project
  // ref. A declared ref there cannot be matched against anything, so it is not
  // quietly ignored — an unbindable declaration is exactly the state this unit
  // refuses to let pass.
  const withRef = describe({
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_ANON_KEY: PUBLISHABLE_KEY,
    SUPABASE_PROJECT_REF: REF,
  });
  assert.equal(withRef.ok, false);
  assert.equal(withRef.reason, RELAY_CONFIG_REASONS.MALFORMED);
  assert.equal(withRef.field, 'projectRef');
  // …and the loopback dev path itself is untouched: no declaration, no fault.
  for (const url of ['http://127.0.0.1:54321', 'http://localhost:54321', 'http://localhost']) {
    assert.equal(
      describe({ SUPABASE_URL: url, SUPABASE_ANON_KEY: PUBLISHABLE_KEY }).ok,
      true,
      `local dev origin ${url} must keep working with no declaration`
    );
  }
});

test('C-6-F8: the URL and KEY faults still win over the binding fault', () => {
  // Ordering matters for the operator: a garbage key or a non-origin URL is a
  // more specific, more actionable fault than "the binding is unproven", and
  // neither pre-existing fail-closed path may be softened by the new one.
  const badUrl = describe({
    SUPABASE_URL: 'https://example.com',
    SUPABASE_ANON_KEY: PUBLISHABLE_KEY,
    SUPABASE_PROJECT_REF: REF,
  });
  assert.equal(badUrl.field, 'url');
  const badKey = describe({
    SUPABASE_URL: URL_FOR(REF),
    SUPABASE_ANON_KEY: 'sb_secret_zzfake_never_ship_this',
    SUPABASE_PROJECT_REF: WRONG_REF,
  });
  assert.equal(badKey.field, 'anonKey');
  const retired = describe({
    SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
    SUPABASE_ANON_KEY: PUBLISHABLE_KEY,
    SUPABASE_PROJECT_REF: REF,
  });
  assert.equal(retired.reason, RELAY_CONFIG_REASONS.RETIRED_PROJECT);
});

test('C-6-F8: the legacy-JWT ref claim binding is NOT weakened by the new declaration', () => {
  // A legacy anon JWT self-binds through its `ref` claim (C-6-F1). That check
  // must keep firing even when the explicit declaration agrees with the URL —
  // otherwise the new arm would have replaced a stronger check with a weaker one.
  const res = describe({
    SUPABASE_URL: URL_FOR(REF),
    SUPABASE_ANON_KEY: anonJwt({ ref: WRONG_REF }),
    SUPABASE_PROJECT_REF: REF,
  });
  assert.equal(res.ok, false);
  assert.equal(res.field, 'anonKey');
  assert.match(res.message, /different Supabase project/i);
});

// ── THE LEGITIMATE PATH ─────────────────────────────────────────────────────

test('C-6-F8: a correctly-bound publishable config is accepted and reports its proven binding', () => {
  const env = {
    SUPABASE_URL: URL_FOR(REF),
    SUPABASE_ANON_KEY: PUBLISHABLE_KEY,
    SUPABASE_PROJECT_REF: REF,
  };
  const res = describe(env);
  assert.equal(res.ok, true);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.OK);
  assert.equal(res.message, null);
  assert.equal(res.projectRef, REF, 'the ok result records the ref the binding was proven against');
  assert.deepEqual(loadRelayConfig({ env, searchPaths: [] }), { url: URL_FOR(REF), anonKey: PUBLISHABLE_KEY });
  // Case is not the operator's problem: a ref pasted with stray capitals is the
  // same project, and the URL host is case-insensitive too.
  assert.equal(describe({ ...env, SUPABASE_PROJECT_REF: REF.toUpperCase() }).ok, true);
  // A legacy anon JWT whose claim agrees with both is still accepted.
  assert.equal(describe({ ...env, SUPABASE_ANON_KEY: anonJwt({ ref: REF }) }).ok, true);
  // …as is one with no ref claim at all: absence of a claim is not evidence of
  // mismatch, and the explicit declaration is what carries the binding now.
  assert.equal(describe({ ...env, SUPABASE_ANON_KEY: anonJwt({}) }).ok, true);
});

// ── THE STAGED ARTIFACT RECORDS THE BINDING ─────────────────────────────────

test('C-6-F8: a bound source stages, and the staged artifact carries the binding', () => {
  const { err, staged, stagedText } = stagingFault(
    `SUPABASE_URL=${URL_FOR(REF)}\n` +
    `SUPABASE_ANON_KEY=${PUBLISHABLE_KEY}\n` +
    `SUPABASE_PROJECT_REF=${REF}\n`,
    'c6f8-bound-'
  );
  assert.equal(err, null, 'a correctly-bound source must stage');
  assert.equal(staged, true);
  // The binding is RECORDED, not merely checked: the packaged resource re-states
  // it, so the runtime re-proves it on the user's machine and any later drift
  // between the packaged URL and the packaged declaration is caught there too.
  const names = stagedText
    .split(/\r?\n/)
    .filter((line) => line.includes('='))
    .map((line) => line.slice(0, line.indexOf('=')));
  assert.deepEqual(names.slice().sort(), ['SUPABASE_ANON_KEY', 'SUPABASE_PROJECT_REF', 'SUPABASE_URL']);
});

test('C-6-F8: the staged artifact re-proves its binding, so drift in the resource is caught', () => {
  // Hand-edit the staged resource the way a tampered or hand-patched
  // Contents/Resources/.env.mesh would look: the declaration still present, the
  // URL swapped to another project. The runtime must not accept it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c6f8-drift-'));
  const file = path.join(dir, '.env.mesh');
  fs.writeFileSync(
    file,
    `SUPABASE_URL=${URL_FOR(WRONG_REF)}\nSUPABASE_ANON_KEY=${PUBLISHABLE_KEY}\nSUPABASE_PROJECT_REF=${REF}\n`
  );
  const res = describeRelayConfig({ env: {}, searchPaths: [file] });
  assert.equal(res.ok, false);
  assert.equal(res.field, 'projectRef');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── THE MIGRATION IS FAIL-LOUD AND PRECISE ──────────────────────────────────

test('C-6-F8 migration: a pre-C-6-F8 two-key .env.mesh.client refuses with an instruction', () => {
  // The real local file (URL + publishable key, mode 600) is exactly this shape.
  // It must not silently pass through — a pass-through would leave the gap open
  // on the one machine that actually packages builds — and it must not fail with
  // a symptom either. It names the missing line and where to get its value.
  const { err, staged } = stagingFault(
    `SUPABASE_URL=${URL_FOR(REF)}\nSUPABASE_ANON_KEY=${PUBLISHABLE_KEY}\n`,
    'c6f8-migration-'
  );
  assert.ok(err, 'a source with no binding declaration must refuse');
  assert.equal(err.code, 'E_MESH_STAGING_KEY_CARDINALITY');
  assert.deepEqual(err.missingKeyNames, ['SUPABASE_PROJECT_REF']);
  assert.equal(staged, false);
  assert.match(err.message, /SUPABASE_PROJECT_REF/);
  assert.match(err.message, /dashboard/i);
  assert.match(err.message, /600/, 'the instruction must preserve the file’s mode');
  // Still names-only.
  for (const needle of [REF, PUBLISHABLE_KEY, URL_FOR(REF)]) {
    assert.equal(err.message.includes(needle), false);
  }
});

test('C-6-F8: a blank declaration is refused as unproven, not read as absent-and-fine', () => {
  const { err, staged } = stagingFault(
    `SUPABASE_URL=${URL_FOR(REF)}\nSUPABASE_ANON_KEY=${PUBLISHABLE_KEY}\nSUPABASE_PROJECT_REF=\n`,
    'c6f8-blank-ref-'
  );
  assert.ok(err);
  assert.equal(err.code, 'E_MESH_STAGING_INVALID_VALUE');
  assert.deepEqual(err.keyNames, ['SUPABASE_PROJECT_REF']);
  assert.equal(staged, false);
});

test('C-6-F8: a duplicated declaration is refused — nobody gets to decide which binding wins', () => {
  const { err, staged } = stagingFault(
    `SUPABASE_URL=${URL_FOR(REF)}\nSUPABASE_ANON_KEY=${PUBLISHABLE_KEY}\n` +
    `SUPABASE_PROJECT_REF=${REF}\nSUPABASE_PROJECT_REF=${WRONG_REF}\n`,
    'c6f8-dup-ref-'
  );
  assert.ok(err);
  assert.equal(err.code, 'E_MESH_STAGING_KEY_CARDINALITY');
  assert.deepEqual(err.duplicateKeyNames, ['SUPABASE_PROJECT_REF']);
  assert.equal(staged, false);
});

test('C-6-F8: a LOOPBACK source cannot be packaged at all, either way it is written', () => {
  // The deliberate consequence of the two loopback rules meeting at the staging
  // gate, written down so it is a decision rather than a surprise. The gate
  // requires all three assignments; the binding rule refuses a declaration next
  // to an origin that has no project. So a `supabase start` config is
  // unpackageable in BOTH spellings — which is right: a shipped application
  // pointed at 127.0.0.1 could never work on a user's machine, and that is
  // exactly the deferred-lie class this family closes. Local development is
  // untouched, because development reads .env.mesh.client directly (asserted
  // above) and never goes through this gate.
  const withoutDeclaration = stagingFault(
    `SUPABASE_URL=http://127.0.0.1:54321\nSUPABASE_ANON_KEY=${PUBLISHABLE_KEY}\n`,
    'c6f8-loopback-bare-'
  );
  assert.equal(withoutDeclaration.err.code, 'E_MESH_STAGING_KEY_CARDINALITY');
  assert.deepEqual(withoutDeclaration.err.missingKeyNames, ['SUPABASE_PROJECT_REF']);
  assert.equal(withoutDeclaration.staged, false);

  const withDeclaration = stagingFault(
    `SUPABASE_URL=http://127.0.0.1:54321\nSUPABASE_ANON_KEY=${PUBLISHABLE_KEY}\nSUPABASE_PROJECT_REF=${REF}\n`,
    'c6f8-loopback-declared-'
  );
  assert.equal(withDeclaration.err.code, 'E_MESH_STAGING_INVALID_VALUE');
  assert.deepEqual(withDeclaration.err.keyNames, ['SUPABASE_PROJECT_REF']);
  assert.equal(withDeclaration.staged, false);
});

// ── THE VALIDATOR ITSELF ────────────────────────────────────────────────────

test('C-6-F8: the binding validator is exported and is the ONE place the rule lives', () => {
  // Exported for the same reason `_describeRelayUrl` and `_anonKeyFault` are:
  // the build gate must apply the runtime's rule, not a second copy of it.
  assert.equal(typeof _projectBindingFault, 'function');
  assert.equal(_projectBindingFault(REF, REF), null);
  assert.equal(_projectBindingFault(` ${REF.toUpperCase()} `, REF), null);
  assert.equal(_projectBindingFault(null, null), null);
  assert.equal(_projectBindingFault('', null), null);
  assert.equal(_projectBindingFault(null, REF).reason, RELAY_CONFIG_REASONS.MISSING);
  assert.equal(_projectBindingFault(WRONG_REF, REF).reason, RELAY_CONFIG_REASONS.MALFORMED);
  assert.equal(_projectBindingFault(REF, null).reason, RELAY_CONFIG_REASONS.MALFORMED);
  // A non-string declaration is not a declaration.
  assert.equal(_projectBindingFault(42, REF).reason, RELAY_CONFIG_REASONS.MISSING);
});
