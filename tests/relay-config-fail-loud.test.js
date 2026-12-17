'use strict';

// Stage 1.2 "cloud configuration must fail loudly"
// (docs/alpha/INTERNAL-IMPLEMENTATION-BREAKDOWN-v1.3.md:432-455, steps 1, 2, 3,
// 5a missing config, 5b malformed URL/key, 5c deleted/wrong project ref,
// 5e renderer DTO redaction).
//
// The defect being pinned: relay-config used to return ONE undifferentiated
// `null` for "no config" / "REPLACE_ME placeholder" / "malformed" / "points at a
// deleted Supabase project", and the controller reported all four to the user as
// E_TEAM_OFFLINE — "the relay is currently unreachable". That statement is false
// whenever the cause is configuration. These tests hold the reasons apart, and
// hold E_TEAM_OFFLINE to its one honest meaning: a well-configured relay that is
// genuinely unreachable.
//
// Hermetic by construction: every case either supplies `env` explicitly (env wins
// over any file, so a developer's real .env.mesh cannot leak in), pins
// `searchPaths`, or injects deps.describeRelayConfig into the controller.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  describeRelayConfig,
  loadRelayConfig,
  isRetiredProjectRef,
  RELAY_CONFIG_REASONS,
  RETIRED_PROJECT_REFS,
} = require('../electron/team/relay-config');
const { TEAM_ERROR_CODES, safeMessage } = require('../electron/team/error-codes');
const { createTeamController } = require('../electron/team/controller');

// The retired ref is a PRODUCTION denylist value, so it is read from the module
// rather than restated. Every other project ref in this file is FABRICATED: a
// fixture must never carry a real project's identifier, or a grep for that
// project turns up test noise and the fixture quietly becomes documentation of
// live infrastructure (round-1 review F6).
const RETIRED_REF = RETIRED_PROJECT_REFS[0];
const FAKE_REF = 'zzfakerelayprojectid';           // 20 chars, matches the ref shape
const OTHER_FAKE_REF = 'zzfakerelayprojecti2';
const GOOD_URL = `https://${FAKE_REF}.supabase.co`;
// A fabricated key in the CURRENT publishable shape (sb_publishable_ + a
// base64url body). Round-2 review F1 requires a sane minimum body length, so the
// fixture is realistic rather than a stub.
const GOOD_KEY = 'sb_publishable_FAKEkeyForTestsOnly0123456789X';

// C-6-F8. A publishable key proves nothing about its project, so the project ref
// is now a REQUIRED, explicitly-declared part of the config, cross-checked
// against the URL's own ref (electron/team/relay-config.js "PROJECT-REF BINDING
// DECLARATION"; the branch-by-branch coverage lives in
// tests/relay-project-binding.test.js). Every case in THIS file that expects
// `ok: true` therefore has to declare its binding, and the helper keeps that one
// concern out of the assertions each test is actually about.
//
// It takes the ref rather than defaulting to FAKE_REF on purpose: the retired-
// and other-project cases below bind to their own refs, and a helper that
// silently supplied the wrong one would turn a binding fault into whatever fault
// the test happened to be asserting.
function boundEnv(url, anonKey, ref = FAKE_REF) {
  return { SUPABASE_URL: url, SUPABASE_ANON_KEY: anonKey, SUPABASE_PROJECT_REF: ref };
}
// The loopback dev origin carries NO project ref, so it declares none — a
// declaration there is itself a fault.
function loopbackEnv(url, anonKey = GOOD_KEY) {
  return { SUPABASE_URL: url, SUPABASE_ANON_KEY: anonKey };
}

// A JWT-shaped key: base64url header + payload + a signature segment.
//
// The header carries a real signing `alg` by default because round-2 F1 requires
// a structurally SIGNED token — an `alg: "none"` token is not a key — and the
// signature is a full-length HS256 MAC because round-3 F1 requires the signature
// SEGMENT to be the size the algorithm produces. 32 bytes of HMAC-SHA256 output
// serialize to exactly 43 unpadded base64url characters; anything shorter is not
// a short signature, it is not one. `signature` is overridable so the near-miss
// cases below can supply a deliberately wrong one.
const HS256_SIG = Buffer.alloc(32, 0x5a).toString('base64url');   // 43 chars
function jwtWithClaims(claims, header = { alg: 'HS256', typ: 'JWT' }, signature = HS256_SIG) {
  const seg = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${seg(header)}.${seg(claims)}.${signature}`;
}

function tmpEnvFile(body, prefix = 'relay-cfg-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const file = path.join(dir, '.env.mesh');
  fs.writeFileSync(file, body);
  return { dir, file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// ── reason paths ────────────────────────────────────────────────────────────

test('reason MISSING: nothing configured anywhere', () => {
  const res = describeRelayConfig({ env: {}, searchPaths: [] });
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.MISSING);
  assert.match(res.message, /not configured/i);
  assert.match(res.message, /SUPABASE_URL/);
  // Back-compat: existing callers still see null, so nothing breaks silently.
  assert.equal(loadRelayConfig({ env: {}, searchPaths: [] }), null);
});

test('reason MISSING: half-configured (URL only) is still not "unreachable"', () => {
  const res = describeRelayConfig({ env: { SUPABASE_URL: GOOD_URL }, searchPaths: [] });
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.MISSING);
  assert.equal(res.field, 'anonKey');
});

test('reason PLACEHOLDER: the staged REPLACE_ME build is distinguished from MISSING', () => {
  const staged = tmpEnvFile('SUPABASE_URL=REPLACE_ME\nSUPABASE_ANON_KEY=REPLACE_ME\n', 'relay-cfg-placeholder-');
  const res = describeRelayConfig({ env: {}, searchPaths: [staged.file] });
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.PLACEHOLDER);
  assert.notEqual(res.reason, RELAY_CONFIG_REASONS.MISSING);
  assert.match(res.message, /REPLACE_ME/);
  staged.cleanup();
});

test('reason MALFORMED: a URL that is not a valid https project URL', () => {
  for (const bad of ['not-a-url', 'supabase.co/project', 'ftp://relay.example.co', 'http://relay.example.co']) {
    const res = describeRelayConfig({ env: { SUPABASE_URL: bad, SUPABASE_ANON_KEY: GOOD_KEY }, searchPaths: [] });
    assert.equal(res.ok, false, `expected ${bad} to be rejected`);
    assert.equal(res.reason, RELAY_CONFIG_REASONS.MALFORMED);
    assert.equal(res.field, 'url');
    assert.doesNotMatch(res.message, new RegExp(GOOD_KEY), 'message must not echo the key');
  }
});

// Round-1 review F3. The scheme check alone let everything past the ORIGIN
// through: a path, a query string (`?apikey=…` is a real leak shape), a
// fragment, embedded credentials, an off-project port, and any https host at
// all. A relay URL is an ORIGIN and is pinned to the only shape this product
// configures — `https://<20-char ref>.supabase.co` — with the pre-existing
// loopback dev origin kept as the one documented exception.
test('reason MALFORMED: the URL must be a bare Supabase project origin (F3)', () => {
  const rejected = [
    `https://${FAKE_REF}.supabase.co/evil/path`,          // path
    `https://${FAKE_REF}.supabase.co/rest/v1`,            // path
    `https://${FAKE_REF}.supabase.co/?apikey=leak`,       // query
    `https://${FAKE_REF}.supabase.co/#frag`,              // fragment
    `https://user:pw@${FAKE_REF}.supabase.co`,            // userinfo
    `https://${FAKE_REF}.supabase.co:8443`,               // port
    `https://${FAKE_REF}.supabase.co.evil.example`,       // suffix-confusion
    `https://evil.example.com/${FAKE_REF}.supabase.co`,   // ref in the path of a foreign host
    'https://relay.example.co',                           // not a Supabase origin at all
    `https://db.${FAKE_REF}.supabase.co`,                 // extra label → not a project ref
    'https://short.supabase.co',                          // ref is not 20 chars
    `https://${FAKE_REF.toUpperCase()}.supabase.co.`,     // trailing-dot host
  ];
  for (const bad of rejected) {
    const res = describeRelayConfig({ env: { SUPABASE_URL: bad, SUPABASE_ANON_KEY: GOOD_KEY }, searchPaths: [] });
    assert.equal(res.ok, false, `expected ${bad} to be rejected`);
    assert.equal(res.reason, RELAY_CONFIG_REASONS.MALFORMED, bad);
    assert.equal(res.field, 'url', bad);
    assert.doesNotMatch(res.message, new RegExp(GOOD_KEY), 'message must not echo the key');
  }

  // Accepted: the bare origin, with or without the trailing slash…
  for (const good of [`https://${FAKE_REF}.supabase.co`, `https://${FAKE_REF}.supabase.co/`]) {
    const res = describeRelayConfig({ env: boundEnv(good, GOOD_KEY), searchPaths: [] });
    assert.equal(res.ok, true, `expected ${good} to be accepted`);
  }
  // …and the loopback dev origin (`supabase start`), which keeps its port.
  for (const good of ['http://127.0.0.1:54321', 'http://localhost:54321', 'http://localhost']) {
    const res = describeRelayConfig({ env: loopbackEnv(good), searchPaths: [] });
    assert.equal(res.ok, true, `expected loopback ${good} to be accepted`);
  }
  // The loopback exception is an ORIGIN exception, not an "anything goes" one.
  assert.equal(
    describeRelayConfig({ env: { SUPABASE_URL: 'http://localhost:54321/rest?k=1', SUPABASE_ANON_KEY: GOOD_KEY }, searchPaths: [] }).reason,
    RELAY_CONFIG_REASONS.MALFORMED
  );
});

test('reason MALFORMED: an unusable anon key', () => {
  for (const bad of ['short', 'has space in it', 'a-long-enough-but-arbitrary-string']) {
    const res = describeRelayConfig({ env: { SUPABASE_URL: GOOD_URL, SUPABASE_ANON_KEY: bad }, searchPaths: [] });
    assert.equal(res.ok, false, `expected key ${JSON.stringify(bad)} to be rejected`);
    assert.equal(res.reason, RELAY_CONFIG_REASONS.MALFORMED);
    assert.equal(res.field, 'anonKey');
  }
});

// Round-1 review F1. The old guard was a DENY-list that named exactly one bad
// role, so `authenticated` (a real user's borrowed access token), any custom
// role, a role-less JWT, and a JWT-shaped string that does not even decode all
// sailed through into createClient() as if they were the project's anon key.
// The client-safe slot is an ALLOW-list.
test('step 2 / F1: the client-safe slot accepts ONLY an anon JWT or a non-JWT publishable key', () => {
  const accepted = [
    jwtWithClaims({ role: 'anon', iss: 'supabase', ref: FAKE_REF }),
    jwtWithClaims({ role: 'anon', iss: 'supabase' }),   // no ref claim → nothing to mismatch
    GOOD_KEY,                                          // current publishable shape
  ];
  for (const key of accepted) {
    const res = describeRelayConfig({ env: boundEnv(GOOD_URL, key), searchPaths: [] });
    assert.equal(res.ok, true, `expected ${key.slice(0, 24)}… to be accepted`);
    assert.equal(res.anonKey, key);
  }

  const rejected = {
    'service_role JWT': jwtWithClaims({ role: 'service_role' }),
    'authenticated JWT': jwtWithClaims({ role: 'authenticated', sub: 'a-real-user-id' }),
    'custom-role JWT': jwtWithClaims({ role: 'relay_admin' }),
    'role-less JWT': jwtWithClaims({ sub: 'nobody', iss: 'supabase' }),
    'non-string role JWT': jwtWithClaims({ role: ['anon'] }),
    'undecodable JWT (payload is not base64 JSON)': 'aaaa.!!!not-base64!!!.cccc',
    'undecodable JWT (payload decodes to a JSON scalar)': `hdr.${Buffer.from('"anon"').toString('base64url')}.sig`,
    'empty JWT segment': 'hdr..sig',
    'sb_secret_ prefix': 'sb_secret_do_not_ship_this',
    // Round-2 F1. Round 1's allow-list still had three holes.
    'alg:none anon JWT': jwtWithClaims({ role: 'anon', ref: FAKE_REF }, { alg: 'none', typ: 'JWT' }),
    'alg-less anon JWT': jwtWithClaims({ role: 'anon', ref: FAKE_REF }, { typ: 'JWT' }),
    'unknown-alg anon JWT': jwtWithClaims({ role: 'anon', ref: FAKE_REF }, { alg: 'HS1' }),
    'unsigned anon JWT (empty signature segment)': `${Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url')}.${Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url')}.`,
    'non-base64url segments': `!!!.${Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url')}.###`,
    'undecodable JWT header': `!!!hdr.${Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url')}.c2ln`,
    'anon JWT for a DIFFERENT project (ref mismatch)': jwtWithClaims({ role: 'anon', iss: 'supabase', ref: OTHER_FAKE_REF }),
    'arbitrary non-JWT string': 'totally-not-a-key-at-all',
    'legacy opaque "anon key" (Supabase never issued one)': 'anonlegacyopaquekey123456',
    'sb_publishable_ with an empty body': 'sb_publishable_',
    'sb_publishable_ with a 1-char body': 'sb_publishable_x',
    'sb_publishable_ truncated below the minimum body length': 'sb_publishable_abc123456789',
    'sb_publishable_ with a non-base64url body': 'sb_publishable_abc!!!123456789012345678',
  };
  for (const [label, key] of Object.entries(rejected)) {
    const res = describeRelayConfig({ env: boundEnv(GOOD_URL, key), searchPaths: [] });
    assert.equal(res.ok, false, `expected ${label} to be rejected`);
    assert.equal(res.reason, RELAY_CONFIG_REASONS.MALFORMED, label);
    assert.equal(res.field, 'anonKey', label);
    assert.equal(res.anonKey, null, `${label}: a rejected key must never reach the result`);
    // The bare prefix is the one exception: the guidance copy names
    // "sb_publishable_…" on purpose, so a key that IS only that prefix is
    // trivially "echoed" without anything secret crossing the boundary.
    if (key !== 'sb_publishable_') {
      assert.equal(JSON.stringify(res).includes(key), false, `${label}: the message must not echo the key`);
    }
  }
});

// Stage 1.2 step 2: no service-role/secret key in renderer-exposed config.
test('step 2: a server-only secret in the anon slot is rejected, and SUPABASE_SECRET_KEY is never read', () => {
  const asSecret = describeRelayConfig({
    env: { SUPABASE_URL: GOOD_URL, SUPABASE_ANON_KEY: 'sb_secret_do_not_ship_this' },
    searchPaths: [],
  });
  assert.equal(asSecret.ok, false);
  assert.equal(asSecret.reason, RELAY_CONFIG_REASONS.MALFORMED);
  assert.equal(asSecret.field, 'anonKey');

  // A legacy service_role JWT is caught too.
  const payload = Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64');
  const jwt = describeRelayConfig({
    env: { SUPABASE_URL: GOOD_URL, SUPABASE_ANON_KEY: `hdr.${payload}.sig` },
    searchPaths: [],
  });
  assert.equal(jwt.ok, false);
  assert.equal(jwt.reason, RELAY_CONFIG_REASONS.MALFORMED);

  // SUPABASE_SECRET_KEY is not in any lookup: a file carrying one is still
  // MISSING, and the secret value never reaches the result.
  const withSecret = tmpEnvFile(
    'SUPABASE_URL=' + GOOD_URL + '\nSUPABASE_SECRET_KEY=sb_secret_server_only_value\n',
    'relay-cfg-secret-'
  );
  const res = describeRelayConfig({ env: {}, searchPaths: [withSecret.file] });
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.MISSING);
  assert.equal(JSON.stringify(res).includes('sb_secret_server_only_value'), false);
  withSecret.cleanup();
});

// Round-1 review F4, pinned at the semantic layer. The URL policy currently
// hides exact-vs-substring (a valid ref and the denylist entry are both exactly
// 20 characters, so no URL that survives the origin check can contain a retired
// ref as a proper substring) — which is exactly how a substring scan could come
// back unnoticed. The matcher therefore gets its own direct test.
test('F4: the retired-project match is EXACT on the ref, never a substring scan', () => {
  for (const retired of RETIRED_PROJECT_REFS) {
    assert.equal(isRetiredProjectRef(retired), true, `${retired} is on the denylist`);
    assert.equal(isRetiredProjectRef(retired.toUpperCase()), true, 'the match is case-insensitive');

    // Every one of these is a DIFFERENT project (or not a ref at all) that merely
    // CONTAINS the dead ref. A substring scan calls each of them "the deleted
    // project" and sends the operator hunting the wrong fault.
    for (const notRetired of [
      `${retired}-evil`,
      `x${retired}`,
      `${retired}2`,
      `https://${retired}.supabase.co`,          // a whole URL is not a ref
      `https://relay.example.co/${retired}`,
      `?note=${retired}`,
      retired.slice(0, 19),                       // a prefix is not the ref either
    ]) {
      assert.equal(isRetiredProjectRef(notRetired), false, `${notRetired} is NOT the retired project`);
    }
  }
  // Non-ref inputs are simply not retired — never a throw, never a true.
  for (const junk of [null, undefined, '', 0, {}, [], FAKE_REF, OTHER_FAKE_REF]) {
    assert.equal(isRetiredProjectRef(junk), false, `${JSON.stringify(junk)} must not match`);
  }
});

// Stage 1.2 step 1 + 5c: the deleted project. This is the case that would have
// caught the tree as it shipped — the config is otherwise perfectly well-formed.
test('reason RETIRED_PROJECT: a well-formed URL pointing at the deleted project', () => {
  assert.ok(RETIRED_PROJECT_REFS.includes(RETIRED_REF), 'the deleted project ref must stay on the denylist');

  const res = describeRelayConfig({
    env: { SUPABASE_URL: `https://${RETIRED_REF}.supabase.co`, SUPABASE_ANON_KEY: GOOD_KEY },
    searchPaths: [],
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.RETIRED_PROJECT);
  assert.notEqual(res.reason, RELAY_CONFIG_REASONS.OK);
  assert.match(res.message, /deleted/i);

  // Round-1 review F4. This block previously asserted the OPPOSITE — it pinned a
  // raw-substring scan of the whole URL as a feature ("caught when the retired
  // ref hides behind a custom host or a path"). That is a false positive
  // generator, and a misleading one: RETIRED_PROJECT means "the project you are
  // pointed at was deleted", so it must be decided by the project ref and
  // nothing else. Each URL below is a DIFFERENT project (or no project at all)
  // that merely contains the dead ref as a substring, and must never be reported
  // as the retired project.
  for (const notRetired of [
    `https://${RETIRED_REF}-evil.supabase.co`,           // a different, longer ref
    `https://x${RETIRED_REF}.supabase.co`,               // a different, longer ref
    `https://relay.example.co/${RETIRED_REF}`,           // foreign host, ref in the path
    `https://${FAKE_REF}.supabase.co/?note=${RETIRED_REF}`, // fine project, ref in a query
  ]) {
    const res = describeRelayConfig({ env: { SUPABASE_URL: notRetired, SUPABASE_ANON_KEY: GOOD_KEY }, searchPaths: [] });
    assert.notEqual(res.reason, RELAY_CONFIG_REASONS.RETIRED_PROJECT, `${notRetired} is not the retired project`);
    // Per the F3 origin rules every one of these is malformed instead — the
    // honest answer, and still a loud one.
    assert.equal(res.reason, RELAY_CONFIG_REASONS.MALFORMED, notRetired);
  }

  // The match is exact and case-insensitive on the ref itself.
  assert.equal(
    describeRelayConfig({
      env: { SUPABASE_URL: `https://${RETIRED_REF.toUpperCase()}.supabase.co`, SUPABASE_ANON_KEY: GOOD_KEY },
      searchPaths: [],
    }).reason,
    RELAY_CONFIG_REASONS.RETIRED_PROJECT
  );
  // A live project that is not on the denylist is untouched by it.
  assert.equal(
    describeRelayConfig({
      env: boundEnv(`https://${OTHER_FAKE_REF}.supabase.co`, GOOD_KEY, OTHER_FAKE_REF),
      searchPaths: [],
    }).ok,
    true
  );

  // And through the file path, not just env.
  const fixture = tmpEnvFile(
    `SUPABASE_URL=https://${RETIRED_REF}.supabase.co\nSUPABASE_ANON_KEY=${GOOD_KEY}\n`,
    'relay-cfg-retired-'
  );
  assert.equal(
    describeRelayConfig({ env: {}, searchPaths: [fixture.file] }).reason,
    RELAY_CONFIG_REASONS.RETIRED_PROJECT
  );
  assert.equal(loadRelayConfig({ env: {}, searchPaths: [fixture.file] }), null);
  fixture.cleanup();
});

test('reason OK: a live-shaped client-safe config parses and reports ok', () => {
  const res = describeRelayConfig({ env: boundEnv(GOOD_URL, GOOD_KEY), searchPaths: [] });
  assert.equal(res.ok, true);
  assert.equal(res.reason, RELAY_CONFIG_REASONS.OK);
  assert.equal(res.message, null);
  assert.equal(res.url, GOOD_URL);
  assert.equal(res.anonKey, GOOD_KEY);
  // C-6-F8: the ok result also reports the ref the binding was proven against.
  assert.equal(res.projectRef, FAKE_REF);
  // The back-compat wrapper's shape is UNCHANGED — a third config value did not
  // become a third field for callers that only ever wanted the pair.
  assert.deepEqual(loadRelayConfig({ env: boundEnv(GOOD_URL, GOOD_KEY), searchPaths: [] }), {
    url: GOOD_URL,
    anonKey: GOOD_KEY,
  });
});

test('the loader never throws, whatever the input', () => {
  assert.doesNotThrow(() => describeRelayConfig({ env: null, searchPaths: ['/no/such/dir/.env.mesh'] }));
  assert.doesNotThrow(() => describeRelayConfig({ env: { SUPABASE_URL: 123, SUPABASE_ANON_KEY: {} }, searchPaths: [] }));
  // A directory where a file is expected: readFileSync throws EISDIR internally.
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-cfg-unreadable-'));
  assert.doesNotThrow(() => describeRelayConfig({ env: {}, searchPaths: [d] }));
  assert.equal(describeRelayConfig({ env: {}, searchPaths: [d] }).reason, RELAY_CONFIG_REASONS.MISSING);
  fs.rmSync(d, { recursive: true, force: true });
});

// ── error codes ─────────────────────────────────────────────────────────────

test('E_TEAM_CONFIG_* codes exist and read differently from E_TEAM_OFFLINE', () => {
  assert.equal(TEAM_ERROR_CODES.CONFIG_MISSING, 'E_TEAM_CONFIG_MISSING');
  assert.equal(TEAM_ERROR_CODES.CONFIG_INVALID, 'E_TEAM_CONFIG_INVALID');
  assert.equal(TEAM_ERROR_CODES.CONFIG_RETIRED_PROJECT, 'E_TEAM_CONFIG_RETIRED_PROJECT');

  const offline = safeMessage({ code: TEAM_ERROR_CODES.OFFLINE });
  assert.match(offline, /unreachable/i);
  for (const code of [
    TEAM_ERROR_CODES.CONFIG_MISSING,
    TEAM_ERROR_CODES.CONFIG_INVALID,
    TEAM_ERROR_CODES.CONFIG_RETIRED_PROJECT,
  ]) {
    const msg = safeMessage({ code });
    assert.ok(msg && msg.length > 0, `${code} needs a human-readable message`);
    assert.notEqual(msg, offline);
    assert.doesNotMatch(msg, /currently unreachable/i, `${code} must not claim an outage`);
  }
});

// ── controller surfacing ────────────────────────────────────────────────────

function makeController({ config = null, supabase = undefined, secrets = {} } = {}) {
  return createTeamController({
    secretStore: {
      isAvailable: () => true,
      getEntry: (ns, key) => (Object.prototype.hasOwnProperty.call(secrets, key) ? secrets[key] : null),
      setEntry: async () => {},
      deleteEntry: async () => {},
    },
    deps: {
      ...(config ? { describeRelayConfig: () => config } : {}),
      ...(supabase !== undefined ? { supabase } : {}),
      store: { loadSettings: () => ({}), savePartialSettings: async () => {} },
      getDbSafe: () => null,
      deviceKeyStore: { isAvailable: () => true, getIdentity: () => null, getActiveEpoch: () => 0 },
      now: () => Date.parse('2026-07-31T12:00:00.000Z'),
    },
  });
}

const CASES = [
  [RELAY_CONFIG_REASONS.MISSING, TEAM_ERROR_CODES.CONFIG_MISSING],
  [RELAY_CONFIG_REASONS.PLACEHOLDER, TEAM_ERROR_CODES.CONFIG_MISSING],
  [RELAY_CONFIG_REASONS.MALFORMED, TEAM_ERROR_CODES.CONFIG_INVALID],
  [RELAY_CONFIG_REASONS.RETIRED_PROJECT, TEAM_ERROR_CODES.CONFIG_RETIRED_PROJECT],
];

for (const [reason, expectedCode] of CASES) {
  test(`controller: a ${reason} config surfaces as ${expectedCode}, never E_TEAM_OFFLINE`, async () => {
    const ctrl = makeController({
      config: { ok: false, reason, field: null, message: `config fault: ${reason}` },
    });
    await assert.rejects(
      () => ctrl.signIn({ email: 'owner@example.com', password: 'pw' }),
      (err) => {
        assert.equal(err.code, expectedCode);
        assert.notEqual(err.code, TEAM_ERROR_CODES.OFFLINE);
        return true;
      }
    );
  });
}

// The regression pin the whole unit exists for: a relay whose CONFIG IS FINE but
// whose socket is dead must still be E_TEAM_OFFLINE. Fail-loud must not turn every
// outage into a config error either.
test('controller: well-configured relay + dead socket still yields E_TEAM_OFFLINE', async () => {
  const ctrl = makeController({
    config: { ok: true, reason: RELAY_CONFIG_REASONS.OK, field: null, message: null },
    // A client object exists (the config built one) but the relay surface is
    // unusable — that is an outage, not a configuration defect.
    supabase: { auth: {} },
  });
  await assert.rejects(
    () => ctrl.signIn({ email: 'owner@example.com', password: 'pw' }),
    (err) => {
      assert.equal(err.code, TEAM_ERROR_CODES.OFFLINE);
      assert.equal(String(err.code).startsWith('E_TEAM_CONFIG_'), false);
      return true;
    }
  );
});

// ── F2: a network failure is not a wrong password ───────────────────────────
//
// Round-1 review F2. Every relay-touching catch block used to blanket its
// failures into ONE code, so on a CONFIGURED relay a dead network read as
// "Sign-in failed. Check your email and password." — a false statement about the
// user's credentials, and the same class of lie this unit removed from the
// config paths. E_TEAM_OFFLINE now means the wire never opened; E_TEAM_AUTH_FAILED
// means the relay answered and refused.

const CONFIG_OK = { ok: true, reason: RELAY_CONFIG_REASONS.OK, field: null, message: null };
const AUTH_SESSION = { userId: 'user-1', email: 'owner@example.com', access_token: 'a', refresh_token: 'r' };

// The transport-failure shapes seen in the wild, thrown by supabase-js/undici.
function fetchFailed() {
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' });
  return err;
}
const NETWORK_FAILURES = {
  'fetch failed (TypeError)': fetchFailed(),
  ECONNREFUSED: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
  ECONNRESET: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
  ENOTFOUND: Object.assign(new Error('getaddrinfo ENOTFOUND relay'), { code: 'ENOTFOUND' }),
  ETIMEDOUT: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
  EAI_AGAIN: Object.assign(new Error('getaddrinfo EAI_AGAIN relay'), { code: 'EAI_AGAIN' }),
  AbortError: Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
  // supabase-js RETURNS this one in `{ error }` rather than throwing it.
  AuthRetryableFetchError: Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 }),
};
// A real answer from a reachable relay refusing the credentials.
const AUTH_REJECTION = Object.assign(new Error('Invalid login credentials'), { name: 'AuthApiError', status: 400 });

test('F2: a configured relay + a network-layer failure on signIn is E_TEAM_OFFLINE, not AUTH_FAILED', async () => {
  for (const [label, failure] of Object.entries(NETWORK_FAILURES)) {
    // (a) thrown by signInWithPassword
    const thrown = makeController({
      config: CONFIG_OK,
      supabase: { auth: { signInWithPassword: async () => { throw failure; } } },
    });
    await assert.rejects(
      () => thrown.signIn({ email: 'owner@example.com', password: 'the-correct-password' }),
      (err) => {
        assert.equal(err.code, TEAM_ERROR_CODES.OFFLINE, `${label} (thrown) must be OFFLINE`);
        assert.doesNotMatch(err.message, /password/i, `${label}: must not blame the password`);
        return true;
      }
    );

    // (b) RETURNED in `{ error }` — the shape that made the original bug invisible
    const returned = makeController({
      config: CONFIG_OK,
      supabase: { auth: { signInWithPassword: async () => ({ data: null, error: failure }) } },
    });
    await assert.rejects(
      () => returned.signIn({ email: 'owner@example.com', password: 'the-correct-password' }),
      (err) => {
        assert.equal(err.code, TEAM_ERROR_CODES.OFFLINE, `${label} (returned) must be OFFLINE`);
        return true;
      }
    );
  }
});

test('F2: a genuine credential rejection from the AUTH endpoint is still E_TEAM_AUTH_FAILED', async () => {
  for (const [label, make] of Object.entries({
    'returned 400 invalid login credentials': () => ({ data: null, error: AUTH_REJECTION }),
    'returned 400 code:invalid_credentials': () => ({ data: null, error: Object.assign(new Error('nope'), { name: 'AuthApiError', status: 400, code: 'invalid_credentials' }) }),
    'returned 400 code:invalid_grant': () => ({ data: null, error: Object.assign(new Error('nope'), { name: 'AuthApiError', status: 400, code: 'invalid_grant' }) }),
    'returned 401': () => ({ data: null, error: Object.assign(new Error('invalid JWT'), { name: 'AuthApiError', status: 401 }) }),
    // No status at all, but an unmistakable credential body — the shape the
    // repo's own in-memory relay mocks return.
    'returned status-less "Invalid login credentials"': () => ({ data: null, error: { message: 'Invalid login credentials' } }),
  })) {
    const ctrl = makeController({ config: CONFIG_OK, supabase: { auth: { signInWithPassword: async () => make() } } });
    await assert.rejects(
      () => ctrl.signIn({ email: 'owner@example.com', password: 'wrong' }),
      (err) => {
        assert.equal(err.code, TEAM_ERROR_CODES.AUTH_FAILED, label);
        assert.match(err.message, /email and password/i, `${label}: the credential path keeps its copy`);
        return true;
      }
    );
  }

  // A 4xx THROWN rather than returned classifies identically.
  const thrown = makeController({
    config: CONFIG_OK,
    supabase: { auth: { signInWithPassword: async () => { throw AUTH_REJECTION; } } },
  });
  await assert.rejects(() => thrown.signIn({ email: 'o@example.com', password: 'wrong' }),
    (err) => { assert.equal(err.code, TEAM_ERROR_CODES.AUTH_FAILED); return true; });
});

// ── F2 (round 2): the mapping table, exhaustively ───────────────────────────
//
// Round 1 fixed "everything is AUTH_FAILED" into "4xx is AUTH_FAILED", which is
// the same lie about the user's credentials for every 4xx that is not one: a 402
// (billing), a non-credential 403 (a project restriction), a 429 (rate limit)
// and Supabase's 540 (project paused) all told the user their email and password
// were wrong. Each of those now has its own honest code carrying the status.
const NON_CREDENTIAL_STATUSES = [400, 402, 403, 404, 409, 422, 429, 500, 502, 503, 540];

test('F2 (round 2): every non-credential HTTP answer is E_TEAM_RELAY_ERROR, never AUTH_FAILED', async () => {
  for (const status of NON_CREDENTIAL_STATUSES) {
    // 400 here carries NO credential body — a bare 400 is not evidence about a password.
    const err = Object.assign(new Error(`upstream said ${status}`), { status });
    for (const [shape, supabase] of Object.entries({
      thrown: { auth: { signInWithPassword: async () => { throw err; } } },
      returned: { auth: { signInWithPassword: async () => ({ data: null, error: err }) } },
    })) {
      const ctrl = makeController({ config: CONFIG_OK, supabase });
      await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }), (thrownErr) => {
        const where = `${status} (${shape})`;
        assert.equal(thrownErr.code, TEAM_ERROR_CODES.RELAY_ERROR, where);
        assert.notEqual(thrownErr.code, TEAM_ERROR_CODES.AUTH_FAILED, `${where} must not blame the credentials`);
        assert.equal(thrownErr.relayStatus, status, `${where} must carry the status`);
        // The renderer copy names the status and denies the credential story…
        const safe = safeMessage(thrownErr);
        assert.match(safe, new RegExp(`status ${status}\\b`), where);
        assert.match(safe, /not a problem with your email or password/i, where);
        // …and leaks nothing else.
        assert.doesNotMatch(safe, /supabase\.co|https?:\/\//i, `${where}: no URL in renderer copy`);
        assert.doesNotMatch(safe, /upstream said/i, `${where}: no response body in renderer copy`);
        return true;
      });
    }
  }
});

// FU-SY-4 folded 'F2 (round 2): a 401/403 from a DATA endpoint is a relay error,
// not a credential verdict' into the mid-sync test below. It drove createInvite,
// which no longer makes a relay call at all (electron/team/join.js is deleted).
// The DATA-lane statuses it swept — 401 and 403 — plus the 503 that F4 used are
// now swept there instead, against the one data lane that still exists, so the
// assertion is preserved verbatim rather than dropped.

test('F2 (round 2): no relay status maps infrastructure or a restriction to AUTH_FAILED', async () => {
  // The invariant, stated directly: sweep every status 400-599 through the AUTH
  // endpoint with a NON-credential body. Only 401 may come back AUTH_FAILED.
  for (let status = 400; status < 600; status += 1) {
    const ctrl = makeController({
      config: CONFIG_OK,
      supabase: { auth: { signInWithPassword: async () => ({ data: null, error: Object.assign(new Error('server said no'), { status }) }) } },
    });
    let code = '<no throw>';
    try { await ctrl.signIn({ email: 'o@example.com', password: 'pw' }); } catch (err) { code = err.code; }
    if (status === 401) {
      assert.equal(code, TEAM_ERROR_CODES.AUTH_FAILED, '401 from the auth endpoint is a credential refusal');
    } else {
      assert.equal(code, TEAM_ERROR_CODES.RELAY_ERROR, `status ${status} must not be a credential verdict`);
    }
  }
});

test('F2 (round 2): E_TEAM_RELAY_ERROR is additive and reads as neither an outage nor a credential fault', () => {
  assert.equal(TEAM_ERROR_CODES.RELAY_ERROR, 'E_TEAM_RELAY_ERROR');
  const msg = safeMessage({ code: TEAM_ERROR_CODES.RELAY_ERROR, relayStatus: 429 });
  assert.match(msg, /status 429/);
  assert.doesNotMatch(msg, /unreachable/i, 'a relay that answered is not unreachable');
  assert.match(msg, /not a problem with your email or password/i);
  // Status-less form still refuses to invent a cause.
  const bare = safeMessage({ code: TEAM_ERROR_CODES.RELAY_ERROR });
  assert.ok(bare && bare.length > 0);
  assert.doesNotMatch(bare, /unreachable/i);
  // Every other code is untouched.
  assert.match(safeMessage({ code: TEAM_ERROR_CODES.OFFLINE }), /unreachable/i);
});

test('F2: a config fault still wins over any operation error — config is checked first', async () => {
  const ctrl = makeController({
    config: { ok: false, reason: RELAY_CONFIG_REASONS.RETIRED_PROJECT, field: 'url', message: 'deleted project' },
    supabase: { auth: { signInWithPassword: async () => { throw fetchFailed(); } } },
  });
  await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }),
    (err) => { assert.equal(err.code, TEAM_ERROR_CODES.CONFIG_RETIRED_PROJECT); return true; });
});

// The classification is shared, so it must hold on the sync lane too — where a
// transport failure previously fell through as a bare `team_internal_error`
// ("Something went wrong talking to the team relay").
test('F2: a transport failure mid-sync is E_TEAM_OFFLINE, and a relay refusal is E_TEAM_RELAY_ERROR', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const T1 = '2026-06-28T11:00:00.000Z';
  const ORG = 'org-f2';
  const PEER = 'peer-f2';

  function syncController(publishError) {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE mesh_org (org_id TEXT PRIMARY KEY, owner_peer_id TEXT, epoch INTEGER, created_at TEXT, updated_at TEXT, payload_json TEXT);
      CREATE TABLE sync_local_identity (id TEXT PRIMARY KEY, peer_id TEXT, org_id TEXT, device_label TEXT, paired_at TEXT);
      CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY, org_id TEXT, device_label TEXT, last_seen_at TEXT, first_seen_at TEXT, is_current_member INTEGER, revoked_at TEXT, payload_json TEXT);
      CREATE TABLE posts (
        id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, platform_key TEXT NOT NULL, base_platform TEXT NOT NULL,
        external_post_id TEXT NOT NULL, canonical_key TEXT NOT NULL, caption TEXT, indexed_at TEXT NOT NULL, deleted_at TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}', origin_peer_id TEXT, sync_updated_at TEXT, sync_synced_at TEXT,
        UNIQUE(account_id, platform_key, external_post_id), UNIQUE(canonical_key)
      );
    `);
    db.prepare('INSERT INTO mesh_org (org_id, owner_peer_id, epoch, created_at, updated_at, payload_json) VALUES (?, ?, 1, ?, ?, ?)')
      .run(ORG, PEER, T1, T1, JSON.stringify({ orgName: 'GreenDoorArtists' }));
    db.prepare('INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at) VALUES (?, ?, ?, ?, ?)')
      .run('self', PEER, ORG, 'Mac', T1);
    db.prepare('INSERT INTO sync_peers (peer_id, org_id, device_label, last_seen_at, first_seen_at, is_current_member, revoked_at) VALUES (?, ?, ?, ?, ?, 1, NULL)')
      .run(PEER, ORG, 'Mac', T1, T1);

    const ctrl = createTeamController({
      secretStore: {
        isAvailable: () => true,
        getEntry: (ns, k) => (k === 'session' ? { orgId: ORG, authState: 'local-paired' } : null),
        setEntry: async () => {}, deleteEntry: async () => {},
      },
      deps: {
        store: { loadSettings: () => ({ teamSyncEnabled: true }), savePartialSettings: async () => {} },
        getDbSafe: () => db,
        deviceKeyStore: {
          isAvailable: () => true, getActiveEpoch: () => 1,
          getIdentity: () => ({ deviceId: PEER, deviceLabel: 'Mac', signPub: 'sp', sealPub: 'kp' }),
          getDek: () => Buffer.alloc(32, 7),
        },
        relay: {
          async publishDelta() { throw publishError; },
          async listPendingDeltas() { return []; },
          async downloadDelta() { return null; },
          async ackDelta() {},
        },
        // FU-SY-4: the retired snapshot engine is deleted; the controller takes
        // its transport as an injected seam no production path can supply.
        legacySyncTransport: require('./helpers/legacy-sync-transport').createLegacySyncTransport(),
        now: () => Date.parse(T1),
      },
    });
    return { ctrl, db };
  }

  const offline = syncController(fetchFailed());
  await assert.rejects(() => offline.ctrl.syncNow(), (err) => {
    assert.equal(err.code, TEAM_ERROR_CODES.OFFLINE);
    return true;
  });
  offline.db.close();

  // Round 2: an answered status on the DATA lane is a relay refusal carrying that
  // status — never a verdict on the user's password. 401 and 403 arrive from the
  // absorbed 'a 401/403 from a DATA endpoint…' test; 503 from the absorbed
  // 'a preserved 503 reaches the classifier…' test. Only the AUTH endpoint is
  // ever handed a credential, so only it can answer about one.
  for (const status of [401, 403, 503]) {
    const refused = syncController(Object.assign(new Error('permission denied'), { status }));
    await assert.rejects(() => refused.ctrl.syncNow(), (err) => {
      assert.equal(err.code, TEAM_ERROR_CODES.RELAY_ERROR, `data-endpoint ${status}`);
      assert.notEqual(err.code, TEAM_ERROR_CODES.AUTH_FAILED, `${status} is not a wrong password`);
      assert.equal(err.relayStatus, status);
      return true;
    });
    refused.db.close();
  }
});

test('F2 (round 2): an unclassifiable failure falls back to RELAY_ERROR, never AUTH_FAILED', async () => {
  // No errno, no name, no status, no credential body — the classifier must not
  // invent a cause, and "we could not explain this" is not evidence about a
  // password. Round 1's default fallback was AUTH_FAILED; it is now RELAY_ERROR.
  const opaque = new Error('something odd happened');
  const ctrl = makeController({
    config: CONFIG_OK,
    supabase: { auth: { signInWithPassword: async () => { throw opaque; } } },
  });
  await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }), (err) => {
    assert.equal(err.code, TEAM_ERROR_CODES.RELAY_ERROR);
    assert.equal(err.relayStatus, undefined, 'no status was observed, so none is claimed');
    assert.doesNotMatch(err.message, /email and password/i);
    return true;
  });
});

// ── F2 (round 3): an explicit status OUTRANKS every transport heuristic ─────
//
// Round 2 got the mapping right and the ORDER wrong. `_networkFailureReason()`
// ran first, so any error that looked transport-shaped was classified as OFFLINE
// before the status was ever read — and supabase-js/undici routinely produce
// errors that are both, most obviously a wrapper whose message is "fetch failed"
// carrying `status: 503`. The relay had answered, and the operator was told it
// was "currently unreachable": the same false statement the F2 mapping table was
// written to remove, aimed at the operator instead of the user.
//
// A status is DIRECT evidence that the relay answered. The transport signals are
// inference from a message string, an errno or a class name. Direct evidence
// wins, and transport is consulted only when NO status is present on the error
// or anywhere in its cause chain.
test('F2 (round 3): an HTTP status wins over a transport-shaped error, wherever the status sits', async () => {
  const AMBIGUOUS = {
    // The reviewer's exact repro.
    '"fetch failed" + status 503': [Object.assign(new TypeError('fetch failed'), { status: 503 }), 503],
    '"fetch failed" + status on the cause': [
      Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('upstream'), { status: 503 }) }), 503,
    ],
    'ECONNREFUSED errno + status 429': [
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', status: 429 }), 429,
    ],
    'AuthRetryableFetchError + status 502': [
      Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 502 }), 502,
    ],
    'AbortError + status 504': [Object.assign(new Error('aborted'), { name: 'AbortError', status: 504 }), 504],
    'a wrapper carrying the status over a transport cause': [
      Object.assign(new Error('relay refused'), { status: 503, cause: new TypeError('fetch failed') }), 503,
    ],
  };
  for (const [label, [failure, status]] of Object.entries(AMBIGUOUS)) {
    for (const [shape, supabase] of Object.entries({
      thrown: { auth: { signInWithPassword: async () => { throw failure; } } },
      returned: { auth: { signInWithPassword: async () => ({ data: null, error: failure }) } },
    })) {
      const ctrl = makeController({ config: CONFIG_OK, supabase });
      await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }), (err) => {
        const where = `${label} (${shape})`;
        assert.equal(err.code, TEAM_ERROR_CODES.RELAY_ERROR, `${where}: the relay ANSWERED, so it is not offline`);
        assert.equal(err.relayStatus, status, `${where}: the status the relay gave must be carried`);
        assert.doesNotMatch(safeMessage(err), /unreachable/i, `${where}: must not claim an outage`);
        return true;
      });
    }
  }
});

// ── CAUSE-CHAIN DEPTH (round-1 review of C-1-F1, finding F2) ────────────────
//
// The claim above — "wherever the status sits" — was FALSE past five wrappers.
// `_httpStatusOf` walked `depth <= 4` and gave up, so a `status: 503` at depth 5
// was invisible, the classifier fell through to the transport heuristic, and the
// operator was told "the relay is currently unreachable" about a relay that had
// answered 503. Five wrappers is not exotic: undici wraps, supabase-js wraps,
// a client library wraps, a helper module wraps.
//
// The traversal is now the whole chain, bounded at MAX_CAUSE_DEPTH = 64 with a
// visited-set cycle guard. Both halves of that sentence are pinned below,
// including the bound itself — a guarantee nobody has measured is a guess.
function chainWithStatusAt(depth, status, leafExtras = {}) {
  let node = Object.assign(new Error('upstream refused'), { status, ...leafExtras });
  for (let i = 0; i < depth; i += 1) {
    node = Object.assign(new TypeError('fetch failed'), { cause: node });
  }
  return node;
}

test('F2 (round 1 of C-1-F1): a status is found at ANY depth on the cause chain, not just five', async () => {
  for (const depth of [0, 1, 4, 5, 6, 12, 40, 63]) {
    const failure = chainWithStatusAt(depth, 503);
    const ctrl = makeController({
      config: CONFIG_OK,
      supabase: { auth: { signInWithPassword: async () => ({ data: null, error: failure }) } },
    });
    await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }), (err) => {
      const where = `status at cause depth ${depth}`;
      assert.equal(err.code, TEAM_ERROR_CODES.RELAY_ERROR, `${where}: the relay ANSWERED, so it is not offline`);
      assert.equal(err.relayStatus, 503, `${where}: the status the relay gave must be carried`);
      assert.doesNotMatch(safeMessage(err), /unreachable/i, `${where}: must not claim an outage`);
      return true;
    });
  }
});

test('F2 (round 1 of C-1-F1): the traversal is bounded, and the bound is the documented one', async () => {
  // 64 nodes are walked (depths 0..63). A status beyond that is NOT found — the
  // honest statement of the guarantee, pinned so the comment and the code cannot
  // drift apart in either direction.
  const beyond = chainWithStatusAt(64, 503);
  const ctrl = makeController({
    config: CONFIG_OK,
    supabase: { auth: { signInWithPassword: async () => ({ data: null, error: beyond }) } },
  });
  await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }), (err) => {
    assert.equal(err.code, TEAM_ERROR_CODES.OFFLINE, 'past the bound the transport signal is all that is left');
    return true;
  });
});

test('F2 (round 1 of C-1-F1): a CYCLIC cause chain terminates instead of hanging', async () => {
  // Removing the depth cap without a cycle guard would trade a wrong answer for
  // a hung main process. `a.cause = b; b.cause = a` is one careless re-wrap away.
  const a = new TypeError('fetch failed');
  const b = Object.assign(new TypeError('fetch failed'), { cause: a });
  a.cause = b;
  const cyclicWithStatus = Object.assign(new Error('relay refused'), { status: 502, cause: a });

  for (const [label, failure, code, status] of [
    ['no status anywhere on the cycle', a, TEAM_ERROR_CODES.OFFLINE, undefined],
    ['a status at the head of the cycle', cyclicWithStatus, TEAM_ERROR_CODES.RELAY_ERROR, 502],
  ]) {
    const ctrl = makeController({
      config: CONFIG_OK,
      supabase: { auth: { signInWithPassword: async () => ({ data: null, error: failure }) } },
    });
    const startedAt = Date.now();
    await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }), (err) => {
      assert.equal(err.code, code, label);
      assert.equal(err.relayStatus, status, label);
      return true;
    });
    assert.ok(Date.now() - startedAt < 1000, `${label}: must terminate promptly, not spin the chain`);
  }
});

test('F2 (round 1 of C-1-F1): every status key is read, own or inherited', async () => {
  // A status can arrive as `status`, as `statusCode`, or as this system's own
  // `relayStatus` on an already-typed error that got re-wrapped — and it can be
  // defined on a prototype or behind a getter rather than as an own enumerable.
  // All of them are the relay having ANSWERED.
  class WrappedRelayError extends Error {
    get status() { return 429; }                       // accessor on the prototype
  }
  const SHAPES = {
    'statusCode on the cause': [chainWithStatusAt(3, undefined, { statusCode: 409 }), 409],
    'relayStatus on a re-wrapped typed error': [
      Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('re-wrapped'), { relayStatus: 540 }) }), 540,
    ],
    'a getter on the prototype': [Object.assign(new TypeError('fetch failed'), { cause: new WrappedRelayError('x') }), 429],
  };
  for (const [label, [failure, status]] of Object.entries(SHAPES)) {
    const ctrl = makeController({
      config: CONFIG_OK,
      supabase: { auth: { signInWithPassword: async () => ({ data: null, error: failure }) } },
    });
    await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }), (err) => {
      assert.equal(err.code, TEAM_ERROR_CODES.RELAY_ERROR, label);
      assert.equal(err.relayStatus, status, label);
      return true;
    });
  }
});

test('F2 (round 1 of C-1-F1): a transport signal deep on the chain still yields OFFLINE', async () => {
  // The same cap sat on `_networkFailureReason`, so a deep errno used to fall
  // through to the RELAY_ERROR fallback — "the relay could not complete the
  // request" for a wire that never opened. Both walks were widened together.
  let failure = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' });
  for (let i = 0; i < 9; i += 1) failure = Object.assign(new Error('wrapped'), { cause: failure });
  const ctrl = makeController({
    config: CONFIG_OK,
    supabase: { auth: { signInWithPassword: async () => ({ data: null, error: failure }) } },
  });
  await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }), (err) => {
    assert.equal(err.code, TEAM_ERROR_CODES.OFFLINE);
    return true;
  });
});

test('C-1-F2: credential evidence uses the same bounded cause-chain traversal', async () => {
  // Status and transport evidence already walk the shared 64-node chain. A
  // separate five-wrapper loop for invalid_credentials made the same answered
  // 400 flip from AUTH_FAILED to RELAY_ERROR solely because another layer had
  // wrapped it. The classification must be invariant across realistic depth.
  for (const depth of [0, 4, 5, 12, 40, 63]) {
    let failure = Object.assign(new Error('denied'), { status: 400, code: 'invalid_credentials' });
    for (let i = 0; i < depth; i += 1) failure = Object.assign(new Error('wrapped'), { cause: failure });
    const ctrl = makeController({
      config: CONFIG_OK,
      supabase: { auth: { signInWithPassword: async () => ({ data: null, error: failure }) } },
    });
    await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'wrong' }), (err) => {
      assert.equal(err.code, TEAM_ERROR_CODES.AUTH_FAILED, `credential evidence at cause depth ${depth}`);
      return true;
    });
  }
});

test('F2 (round 3): with NO status anywhere, transport classification still yields OFFLINE', async () => {
  // The other half of the contract. Reordering must not cost the offline verdict
  // its one honest meaning — the wire never opened.
  const NO_STATUS = {
    'fetch failed over an ECONNREFUSED cause': (() => {
      const e = new TypeError('fetch failed');
      e.cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      return e;
    })(),
    'bare ENOTFOUND': Object.assign(new Error('getaddrinfo ENOTFOUND relay'), { code: 'ENOTFOUND' }),
    'AbortError, no status': Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
    // supabase-js sets status 0 on its transport error. 0 is not an HTTP answer,
    // so it must not be read as one — the relay never spoke.
    'AuthRetryableFetchError with status 0': Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 }),
  };
  for (const [label, failure] of Object.entries(NO_STATUS)) {
    const ctrl = makeController({
      config: CONFIG_OK,
      supabase: { auth: { signInWithPassword: async () => ({ data: null, error: failure }) } },
    });
    await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'pw' }), (err) => {
      assert.equal(err.code, TEAM_ERROR_CODES.OFFLINE, label);
      assert.equal(err.relayStatus, undefined, `${label}: no status was observed, so none is claimed`);
      return true;
    });
  }
});

test('F2 (round 3): a credential verdict still outranks a status-shaped transport error', async () => {
  // Reordering must not let a genuine 401/invalid-credentials answer from the
  // AUTH endpoint slide into RELAY_ERROR, even when it also looks transport-y.
  const CREDENTIAL = {
    '401 with a transport-shaped message': Object.assign(new Error('fetch failed'), { name: 'AuthApiError', status: 401 }),
    '400 invalid_credentials with a transport-shaped message': Object.assign(
      new Error('fetch failed'), { name: 'AuthApiError', status: 400, code: 'invalid_credentials' }
    ),
  };
  for (const [label, failure] of Object.entries(CREDENTIAL)) {
    const ctrl = makeController({
      config: CONFIG_OK,
      supabase: { auth: { signInWithPassword: async () => ({ data: null, error: failure }) } },
    });
    await assert.rejects(() => ctrl.signIn({ email: 'o@example.com', password: 'wrong' }), (err) => {
      assert.equal(err.code, TEAM_ERROR_CODES.AUTH_FAILED, label);
      return true;
    });
  }
});

// ── F5: every relay-touching entry point routes through the config check ────
//
// Round-1 review F5. `_relayUnavailableError()` existed but three entry points
// never reached it: pairComplete's create-org guard folded "no relay client"
// into its sign-in check, and both `_requireOwnerRelay` and `_joinBegin` ran
// their auth check BEFORE the config check — so an unconfigured build told the
// user to "sign in to the relay first", advice that cannot be followed because
// there is no relay to sign in to.

const UNCONFIGURED = { ok: false, reason: RELAY_CONFIG_REASONS.MISSING, field: null, message: 'not configured' };

// FU-SY-4 DELETED 'F5: pairComplete on an unconfigured build is
// E_TEAM_CONFIG_MISSING, not AUTH_FAILED'. It required a create-org pairBegin to
// SUCCEED and hand back a challengeId; that SAS ceremony and _finalizePairing
// are deleted (owner ruling SD-52), so pairComplete has no challenge to complete
// and refuses with the terminal protocol code. The configuration-precedence rule
// the test defended is still enforced for every entry point that CAN still reach
// a precondition — see the enumeration immediately below, which covers
// pairBegin(join-org), createInvite, listJoinRequests, approveJoin, signIn,
// revokeMember and syncNow.

test('F5: every relay-touching entry point reports the config fault, signed in or out', async () => {
  // The full enumeration. Each entry is [label, invoke]; each runs twice — once
  // signed out (where the old code answered "sign in first") and once signed in.
  const entryPoints = [
    ['signIn', (c) => c.signIn({ email: 'o@example.com', password: 'pw' }), TEAM_ERROR_CODES.CONFIG_MISSING],
    ['pairBegin(join-org)', (c) => c.pairBegin({ mode: 'join-org', inviteCode: 'ABC123' }), TEAM_ERROR_CODES.CONFIG_MISSING],
    // FU-SY-4 added these two to the enumeration. They are still wired to live
    // IPC channels (PAIR_COMPLETE / PAIR_SAS_CONFIRM) and, with the ceremony
    // deleted, they are the entry points most at risk of answering the terminal
    // protocol code where the honest first answer is "this build has no relay
    // configured". They inherited _finalizePairing's precedence and must keep it.
    ['pairComplete', (c) => c.pairComplete({ challengeId: 'no-such-challenge' }), TEAM_ERROR_CODES.CONFIG_MISSING],
    ['confirmSas', (c) => c.confirmSas({ challengeId: 'no-such-challenge', match: true }), TEAM_ERROR_CODES.CONFIG_MISSING],
    ['createInvite', (c) => c.createInvite(), TEAM_ERROR_CODES.CONFIG_MISSING],
    ['listJoinRequests', (c) => c.listJoinRequests(), TEAM_ERROR_CODES.CONFIG_MISSING],
    ['approveJoin', (c) => c.approveJoin({ joinRequestId: 'jr-1' }), TEAM_ERROR_CODES.CONFIG_MISSING],
    // These two stop at a LOCAL not-paired check before they ever look at the
    // relay, so the config fault is not the first thing wrong with them. What
    // must never happen is either of them standing an outage or a sign-in demand
    // in for a configuration fault.
    ['revokeMember', (c) => c.revokeMember('some-other-device'), TEAM_ERROR_CODES.NOT_PAIRED],
    ['syncNow', (c) => c.syncNow(), TEAM_ERROR_CODES.NOT_PAIRED],
  ];
  for (const [label, invoke, expectedCode] of entryPoints) {
    for (const signedIn of [false, true]) {
      const ctrl = makeController({
        config: UNCONFIGURED,
        secrets: {
          session: { orgId: 'org-1', orgPeerId: 'peer-1' },
          ...(signedIn ? { authSession: AUTH_SESSION } : {}),
        },
      });
      let code = '<no throw>';
      try { await invoke(ctrl); } catch (err) { code = err.code; }
      const where = `${label} (signed ${signedIn ? 'in' : 'out'})`;
      assert.equal(code, expectedCode, where);
      assert.notEqual(code, TEAM_ERROR_CODES.OFFLINE, `${where} must not claim an outage`);
      assert.notEqual(code, TEAM_ERROR_CODES.AUTH_FAILED,
        `${where} must not demand a sign-in from a build that has no relay configured`);
    }
  }
});

test('F5: the same entry points reach their real check once the config is fine', async () => {
  // The guard against over-correcting: with a good config, a signed-OUT user
  // must still be told to sign in — the config check must not swallow that.
  const ctrl = makeController({
    config: CONFIG_OK,
    supabase: { auth: {} },
    secrets: { session: { orgId: 'org-1' } },
  });
  await assert.rejects(() => ctrl.createInvite(), (err) => {
    assert.equal(err.code, TEAM_ERROR_CODES.AUTH_FAILED);
    assert.match(err.message, /sign in/i);
    return true;
  });
  await assert.rejects(() => ctrl.pairBegin({ mode: 'join-org', inviteCode: 'x' }), (err) => {
    assert.equal(err.code, TEAM_ERROR_CODES.AUTH_FAILED);
    return true;
  });
  // FU-SY-4: the same guard for the two pairing-completion entries — a good
  // config must not let the terminal refusal swallow "you are not signed in".
  for (const invoke of [
    (c) => c.pairComplete({ challengeId: 'no-such-challenge' }),
    (c) => c.confirmSas({ challengeId: 'no-such-challenge', match: true }),
  ]) {
    await assert.rejects(() => invoke(ctrl), (err) => {
      assert.equal(err.code, TEAM_ERROR_CODES.AUTH_FAILED);
      assert.match(err.message, /sign in/i);
      return true;
    });
  }
});

// ── status DTO (additive fields + redaction) ────────────────────────────────

test('status DTO: relayConfigured/relayConfigError are present and true-to-cause', () => {
  const bad = makeController({
    config: {
      ok: false,
      reason: RELAY_CONFIG_REASONS.RETIRED_PROJECT,
      field: 'url',
      message: 'points at a deleted project',
    },
  }).getStatus();
  assert.equal(Object.prototype.hasOwnProperty.call(bad, 'relayConfigured'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(bad, 'relayConfigError'), true);
  assert.equal(bad.relayConfigured, false);
  assert.equal(bad.relayConfigError, TEAM_ERROR_CODES.CONFIG_RETIRED_PROJECT);

  const good = makeController({
    config: { ok: true, reason: RELAY_CONFIG_REASONS.OK, field: null, message: null },
  }).getStatus();
  assert.equal(good.relayConfigured, true);
  assert.equal(good.relayConfigError, null);

  // Additive only — the fields the renderer already reads are untouched.
  for (const key of ['enabled', 'paired', 'online', 'authState', 'relayState', 'encryptionAvailable']) {
    assert.equal(Object.prototype.hasOwnProperty.call(bad, key), true, `${key} must survive`);
  }
});

// Stage 1.2 step 5e: renderer DTO redaction.
test('status DTO carries no URL, host, or key material (step 5e)', () => {
  const ctrl = makeController({
    config: {
      ok: false,
      reason: RELAY_CONFIG_REASONS.RETIRED_PROJECT,
      field: 'url',
      message: `SUPABASE_URL points at https://${RETIRED_REF}.supabase.co with key ${GOOD_KEY}`,
    },
  });
  const serialized = JSON.stringify(ctrl.getStatus());
  assert.equal(serialized.includes(RETIRED_REF), false, 'DTO must not leak the project ref');
  assert.equal(serialized.includes('supabase.co'), false, 'DTO must not leak the relay host');
  assert.equal(serialized.includes(GOOD_KEY), false, 'DTO must not leak key material');
  assert.equal(serialized.includes('SUPABASE_'), false, 'DTO must not leak env values');
  // Only the CODE crosses the boundary; the renderer maps it to safe copy.
  assert.equal(JSON.parse(serialized).relayConfigError, TEAM_ERROR_CODES.CONFIG_RETIRED_PROJECT);
});

// Fail-loud reaches the health/probe lane too.
test('health probe reports the configuration reason instead of a bare offline', async () => {
  const ctrl = makeController({
    config: { ok: false, reason: RELAY_CONFIG_REASONS.MALFORMED, field: 'url', message: 'bad url' },
  });
  const health = await ctrl.loadHealth();
  assert.equal(health.relay.configured, false);
  assert.equal(health.relay.configError, TEAM_ERROR_CODES.CONFIG_INVALID);
  assert.equal(health.relay.online, false);

  const okCtrl = makeController({
    config: { ok: true, reason: RELAY_CONFIG_REASONS.OK, field: null, message: null },
    supabase: { auth: {} },
  });
  const okHealth = await okCtrl.loadHealth();
  assert.equal(okHealth.relay.configError, null);
});

// ── F1 (round 2): the client-key allow-list is tight, not merely present ────
//
// Round 1 turned a deny-list into an allow-list but left the allow-list loose:
// `sb_publishable_` matched by PREFIX only (so the empty-bodied
// `sb_publishable_` passed), any dot-free 8+-character string passed as a
// "legacy opaque anon key" (Supabase has never issued one — legacy anon keys are
// JWTs), and a JWT was judged on `role` alone, so `alg: "none"` and non-base64url
// garbage segments sailed through. Each of those is a value that CANNOT work,
// and every one of them would have failed later, at the relay, as an
// unexplained auth error — the exact deferred-lie this unit exists to remove.
// Supabase's two client-safe formats: https://supabase.com/docs/guides/api/api-keys

test('F1 (round 2): a publishable key needs a real body, not just the prefix', () => {
  const tooShort = ['sb_publishable_', 'sb_publishable_x', 'sb_publishable_abc123456789'];
  for (const key of tooShort) {
    const res = describeRelayConfig({ env: boundEnv(GOOD_URL, key), searchPaths: [] });
    assert.equal(res.ok, false, `${key} must be rejected`);
    assert.equal(res.field, 'anonKey', key);
  }
  // 20 base64url characters is the floor; a real key is far longer.
  const atFloor = `sb_publishable_${'a'.repeat(20)}`;
  assert.equal(describeRelayConfig({ env: boundEnv(GOOD_URL, atFloor), searchPaths: [] }).ok, true);
  assert.equal(describeRelayConfig({ env: boundEnv(GOOD_URL, GOOD_KEY), searchPaths: [] }).ok, true);
});

test('F1 (round 2): a legacy anon JWT must be STRUCTURALLY signed', () => {
  // Accepted: HS256 with a full-length MAC — see the round-3 F1 test below for
  // why that is the whole accepted set, and for the documentary evidence.
  const key = jwtWithClaims({ role: 'anon', iss: 'supabase', ref: FAKE_REF }, { alg: 'HS256', typ: 'JWT' });
  assert.equal(
    describeRelayConfig({ env: boundEnv(GOOD_URL, key), searchPaths: [] }).ok,
    true,
    'HS256 with a 32-byte MAC must be accepted'
  );
  // Rejected: no signature algorithm at all, and every near-miss around it.
  const seg = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const unsignable = {
    'alg:none': jwtWithClaims({ role: 'anon' }, { alg: 'none', typ: 'JWT' }),
    'alg:NONE (case tricks)': jwtWithClaims({ role: 'anon' }, { alg: 'NONE' }),
    'alg missing': jwtWithClaims({ role: 'anon' }, { typ: 'JWT' }),
    'alg not a string': jwtWithClaims({ role: 'anon' }, { alg: 256 }),
    'signature segment empty': `${seg({ alg: 'HS256' })}.${seg({ role: 'anon' })}.`,
    'header segment empty': `.${seg({ role: 'anon' })}.${HS256_SIG}`,
    'header not base64url': `!!!.${seg({ role: 'anon' })}.${HS256_SIG}`,
    'signature not base64url': `${seg({ alg: 'HS256' })}.${seg({ role: 'anon' })}.###`,
    'header decodes to a scalar': `${Buffer.from('"HS256"').toString('base64url')}.${seg({ role: 'anon' })}.${HS256_SIG}`,
  };
  for (const [label, key] of Object.entries(unsignable)) {
    const res = describeRelayConfig({ env: boundEnv(GOOD_URL, key), searchPaths: [] });
    assert.equal(res.ok, false, `${label} must be rejected`);
    assert.equal(res.reason, RELAY_CONFIG_REASONS.MALFORMED, label);
    assert.equal(res.field, 'anonKey', label);
    assert.equal(res.anonKey, null, `${label}: a rejected key must never reach the result`);
    assert.equal(JSON.stringify(res).includes(key), false, `${label}: the message must not echo the key`);
  }
});

// ── F1 (round 3): the legacy-JWT arm admits ONLY what Supabase issues ───────
//
// Round 2 required "a real signing algorithm" and drew the allow-set from every
// algorithm any Supabase JWT might carry: HS/RS/PS/ES 256-512 plus EdDSA. It also
// never looked at the signature segment. The round-3 review handed it an `EdDSA`
// header over FIVE BYTES of base64url garbage and the config came back ok — a
// value that cannot possibly authenticate, accepted as a key, to fail later at
// the relay as an unexplained auth error. That is precisely the deferred lie this
// unit exists to remove, surviving inside the check meant to remove it.
//
// The allow-set is now what the documentation supports, and nothing wider:
//
//   * <https://supabase.com/docs/guides/auth/signing-keys> — the legacy scheme
//     uses "a single shared secret key to sign all JWTs. This includes the `anon`
//     and `service_role` keys"; `anon` and `service_role` "are also valid JSON
//     Web Tokens, signed by the legacy JWT secret". A single shared secret is
//     symmetric, and the only symmetric algorithm in Supabase's supported list
//     (HS256, ES256, RS256, EdDSA — EdDSA marked "Coming soon") is HS256.
//   * Migrating a project to an asymmetric signing key does NOT re-issue the
//     legacy anon key: the asymmetric algorithms sign USER ACCESS TOKENS, and the
//     forward path for such a project is the publishable key.
//   * <https://supabase.com/docs/guides/api/api-keys> — the current client-safe
//     format, `sb_publishable_…`, is "no longer JWT-based" and is this module's
//     other accepted arm.
//
// No documented case was found of Supabase issuing an RS/PS/ES/EdDSA-signed ANON
// key. Absent that evidence, the arm accepts HS256 only. Widening it is a
// deliberate act requiring a citation — which is what this test enforces.
test('F1 (round 3): the legacy-JWT arm accepts HS256 only, and only with a real-size MAC', () => {
  const anon = { role: 'anon', iss: 'supabase', ref: FAKE_REF };
  const probe = (key) => describeRelayConfig({ env: boundEnv(GOOD_URL, key), searchPaths: [] });

  // The one accepted shape.
  assert.equal(probe(jwtWithClaims(anon, { alg: 'HS256', typ: 'JWT' }, HS256_SIG)).ok, true);

  // Every algorithm the round-2 allow-set carried but Supabase does not sign an
  // anon key with.
  //
  // Each is probed TWICE, and the second probe is the one that matters. With a
  // signature sized for its own algorithm, the length check alone would reject
  // it — so that probe cannot tell the alg decision apart from the length rule,
  // exactly the way the retired-ref denylist once hid its own exact-vs-substring
  // semantics behind the URL policy. The second probe hands each rejected alg a
  // signature of EXACTLY the accepted length, where the length rule is satisfied
  // and only the alg decision can be doing the work. Re-loosen the allow-set and
  // that probe is what goes red.
  const SIG_BYTES = { HS384: 48, HS512: 64, RS256: 256, RS512: 512, PS256: 256, ES256: 64, ES384: 96, ES512: 132, EdDSA: 64 };
  for (const [alg, bytes] of Object.entries(SIG_BYTES)) {
    for (const [why, sig] of [
      ['own-size signature', Buffer.alloc(bytes, 0x5a).toString('base64url')],
      ['ACCEPTED-length signature — only the alg can reject this', HS256_SIG],
    ]) {
      const key = jwtWithClaims(anon, { alg, typ: 'JWT' }, sig);
      const res = probe(key);
      assert.equal(res.ok, false, `${alg} (${why}) must be rejected — Supabase does not sign anon keys with it`);
      assert.equal(res.field, 'anonKey', `${alg} (${why})`);
      assert.match(res.message, /HS256/, `${alg} (${why}): the message must name the algorithm actually required`);
      assert.equal(JSON.stringify(res).includes(key), false, `${alg} (${why}): the message must not echo the key`);
    }
  }

  // The reviewer's exact repro: a real-looking header over a stub signature.
  const reviewerRepro = jwtWithClaims(anon, { alg: 'EdDSA', typ: 'JWT' }, Buffer.from([1, 2, 3, 4, 5]).toString('base64url'));
  const reproRes = probe(reviewerRepro);
  assert.equal(reproRes.ok, false, 'EdDSA header + a 5-byte signature must be rejected');
  assert.equal(reproRes.reason, RELAY_CONFIG_REASONS.MALFORMED);
  assert.equal(reproRes.field, 'anonKey');

  // Signature-segment plausibility, on the accepted algorithm. An HS256 MAC is
  // 32 bytes → EXACTLY 43 unpadded base64url characters. The length is fixed by
  // the algorithm, so this is an exact test, not a floor: a shorter segment is a
  // truncated paste or a stub, and a longer one was never an HS256 signature.
  for (const bytes of [1, 5, 16, 31, 33, 48, 64]) {
    const key = jwtWithClaims(anon, { alg: 'HS256', typ: 'JWT' }, Buffer.alloc(bytes, 0x5a).toString('base64url'));
    const res = probe(key);
    assert.equal(res.ok, false, `an HS256 header over a ${bytes}-byte signature must be rejected`);
    assert.equal(res.field, 'anonKey', `${bytes} bytes`);
    assert.equal(JSON.stringify(res).includes(key), false, `${bytes} bytes: the message must not echo the key`);
  }
  assert.equal(HS256_SIG.length, 43, 'a 32-byte MAC is 43 unpadded base64url characters');
  // Padded re-encodings are not accepted either — JWS is unpadded, and '=' is
  // not in the base64url segment alphabet this module allows.
  assert.equal(probe(jwtWithClaims(anon, { alg: 'HS256', typ: 'JWT' }, `${HS256_SIG}=`)).ok, false);
});

test('F1 (round 2): an anon JWT bound to a DIFFERENT project is rejected', () => {
  // Supabase's legacy anon/service JWTs carry the project ref in a `ref` claim —
  // the same ref that forms the <ref>.supabase.co hostname. A key whose ref
  // disagrees with the URL is a cross-project paste: it can never authenticate,
  // so it is a configuration defect and must fail here rather than at the relay.
  const mismatched = jwtWithClaims({ role: 'anon', iss: 'supabase', ref: OTHER_FAKE_REF });
  const res = describeRelayConfig({ env: { SUPABASE_URL: GOOD_URL, SUPABASE_ANON_KEY: mismatched }, searchPaths: [] });
  assert.equal(res.ok, false);
  assert.equal(res.field, 'anonKey');
  assert.match(res.message, /different Supabase project/i);
  // Neither ref may appear in the renderer-safe message.
  assert.equal(res.message.includes(OTHER_FAKE_REF), false);
  assert.equal(res.message.includes(FAKE_REF), false);

  // Matching ref: fine. Case-insensitively, too.
  for (const ref of [FAKE_REF, FAKE_REF.toUpperCase()]) {
    assert.equal(
      describeRelayConfig({
        env: boundEnv(GOOD_URL, jwtWithClaims({ role: 'anon', ref })),
        searchPaths: [],
      }).ok,
      true,
      `ref ${ref} matches the URL`
    );
  }
  // NO ref claim: absence is not evidence of mismatch, so it is not rejected.
  assert.equal(
    describeRelayConfig({
      env: boundEnv(GOOD_URL, jwtWithClaims({ role: 'anon', iss: 'supabase' })),
      searchPaths: [],
    }).ok,
    true
  );
  // Loopback has no ref to bind to, so a ref-bearing key is still accepted there.
  assert.equal(
    describeRelayConfig({
      env: loopbackEnv('http://127.0.0.1:54321', jwtWithClaims({ role: 'anon', ref: OTHER_FAKE_REF })),
      searchPaths: [],
    }).ok,
    true
  );
});

test('F1 (round 2): an arbitrary string is not a key, however long', () => {
  for (const key of [
    'totally-not-a-key-at-all',
    'anonlegacyopaquekey123456',
    'x'.repeat(200),
    'Bearer sb_publishable_FAKEkeyForTestsOnly0123456789X',
    'SB_PUBLISHABLE_FAKEkeyForTestsOnly0123456789X',
  ]) {
    const res = describeRelayConfig({ env: boundEnv(GOOD_URL, key), searchPaths: [] });
    assert.equal(res.ok, false, `${key.slice(0, 32)} must be rejected`);
    assert.equal(res.field, 'anonKey');
  }
});

// ── F6 (round 2): an explicit port is rejected, including :443 ──────────────
//
// DECISION: reject explicit ports via a RAW-AUTHORITY pre-check.
//
// `new URL()` normalizes a scheme's DEFAULT port away, so `parsed.port` is `''`
// for `https://<ref>.supabase.co:443` and the "no port" rule silently did not
// apply to it — while the contract text, the operator-facing message and the
// ledger all claimed ports were rejected. The two honest options were to accept
// default-port URLs and amend the contract, or to reject them and keep the
// contract true. We reject: every value this product has ever configured is a
// bare origin, so `:443` is a copy/paste artifact rather than an intent, and a
// check written on the raw authority does not depend on which ports the URL
// parser happens to treat as default. The loopback dev origin is unaffected —
// `supabase start` serves an explicit port and the check is https-only.
test('F6: an explicit port on an https relay URL is rejected, :443 included', () => {
  for (const bad of [
    `https://${FAKE_REF}.supabase.co:443`,        // the default port the parser hides
    `https://${FAKE_REF}.supabase.co:443/`,
    `https://${FAKE_REF}.supabase.co:8443`,       // a non-default port (already rejected)
    `https://${FAKE_REF}.supabase.co:80`,
    `https://${FAKE_REF}.supabase.co:`,           // an empty port is still a colon in the authority
  ]) {
    const res = describeRelayConfig({ env: { SUPABASE_URL: bad, SUPABASE_ANON_KEY: GOOD_KEY }, searchPaths: [] });
    assert.equal(res.ok, false, `${bad} must be rejected`);
    assert.equal(res.reason, RELAY_CONFIG_REASONS.MALFORMED, bad);
    assert.equal(res.field, 'url', bad);
    // The message promised no port, and now that promise is enforced.
    assert.match(res.message, /port/i);
  }

  // The bare origin still passes, and the loopback exception keeps its port.
  assert.equal(describeRelayConfig({ env: boundEnv(GOOD_URL, GOOD_KEY), searchPaths: [] }).ok, true);
  for (const good of ['http://127.0.0.1:54321', 'http://localhost:54321', 'http://localhost', 'http://[::1]:54321']) {
    assert.equal(
      describeRelayConfig({ env: loopbackEnv(good), searchPaths: [] }).ok,
      true,
      `loopback ${good} keeps its port`
    );
  }
});

// ── F4 / F3 (round 2) — FOUR DELETED TESTS, two deleted helpers ────────────
//
// FU-SY-4 deleted electron/team/join.js, org-bootstrap.js and revoke.js with the
// legacy device-mesh engine, and the owner entry points they served
// (createInvite / listJoinRequests / approveJoin / revokeMember) now refuse with
// terminal E_SYNC_LEGACY_PROTOCOL without touching a relay. These four therefore
// lost their premise entirely — a relay refusal cannot reach a classifier at a
// site that makes no relay call:
//
//   'F4: every relay helper preserves the HTTP status through its rethrow'
//       — pinned that join/org-bootstrap/revoke rethrew with .status/.relayCode/
//         .cause intact. All three modules are gone; nothing rethrows.
//   'F4: a preserved 503 reaches the classifier as a relay error, not a
//    credential verdict'  (drove createInvite)
//   'F3: the owner ceremony entry points classify a relay failure instead of
//    leaking a null code'  (drove createInvite / listJoinRequests / approveJoin)
//   'F5: pairComplete on an unconfigured build is E_TEAM_CONFIG_MISSING, not
//    AUTH_FAILED'  (deleted separately above; required a create-org pairBegin to
//         succeed, and that SAS ceremony is gone — owner ruling SD-52)
//   plus the RELAY_HELPER_WRAPS table and the `refusingClient` fixture.
//
// What they protected is NOT lost:
//   • that a status-bearing relay answer is a RELAY_ERROR and never a credential
//     verdict is still pinned on the DATA lane by 'F2: a transport failure
//     mid-sync…' above, now swept across 401 / 403 / 503;
//   • that no owner entry point can leak a null `team_internal_error` is pinned
//     harder than before by tests/fu-sy-2-sync-truthfulness-repro.test.js —
//     'every owner relay entry maps PostgREST schema-contract errors to a
//     terminal protocol code' and 'every owner Team IPC handler preserves the
//     terminal protocol code with stable redacted copy';
//   • that no unrouted relay call site can reappear in the controller is still
//     enforced statically by tests/team-relay-routing-tripwire.test.js.
//
// The F5 configuration-precedence enumeration ('F5: every relay-touching entry
// point reports the config fault, signed in or out') is untouched and still
// green: createInvite / listJoinRequests / approveJoin / pairBegin(join-org)
// still report the config fault FIRST, before the terminal refusal.
