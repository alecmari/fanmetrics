'use strict';

// ---------------------------------------------------------------------------
// OS-P5 (B) — scripts/two-instance/*.cjs, the LIVE half's harness.
//
// NOTHING here touches a network, a staging project, or an auth API. `fetchImpl`
// is an injected recorder, exactly as tests/live-callers.test.js does it, so
// every assertion about the GoTrue clients is about the REQUEST THEY WOULD MAKE
// and the value they hand back — never about a real answer from a real server.
// The scripts' live behaviour is the director's to sequence after CLOUD-READY;
// what is pinned here is everything that can be pinned without one.
//
// Coverage map:
//   config refusal      absent / refused / half-configured, all fail-closed
//   marker derivation   deterministic, distinct, in-band, ONE shared rule
//   the published doc   five facts, and provably no password and no token
//   signup shapes       URL, apikey header, body; already-registered detection
//   token grant shapes  URL, header, body, in-memory cache, typed refusals
//   secret hygiene      no password and no anon key in any emitted message
//   argument contracts  --once required, role guards, unexpected arguments
//   verdict logic       every way convergence can fail, including a WRONG marker
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { acceptObservation } = require('../electron/v2/write-models/observations');
const { makeSubjectResolver } = require('../electron/v2/sync/subject-resolver');
const { resolveSyncWiring } = require('../electron/v2/sync/sync-identity');
const { resolveDeviceRole } = require('../electron/v2/sync/outbox-preflight');
const mint = require('../scripts/two-instance/mint-user.cjs');
const runner = require('../scripts/two-instance/run-instance.cjs');
const verifier = require('../scripts/two-instance/verify-convergence.cjs');
const marker = require('../scripts/two-instance/marker.cjs');

const URL_BASE = 'https://abcdefghijklmnopqrst.supabase.co';
// Distinctive, obviously fake. Every leakage assertion greps for these two.
const ANON_KEY = 'sb_publishable_LEAK_CANARY_ANON_KEY_0123456789';
const PASSWORD = 'LEAK_CANARY_PASSWORD_0123456789abcdefaA1!';
// The reserved domain is deliberate, not cosmetic: GoTrue validates the address
// at signup and answers HTTP 400 `email_address_invalid` for a `.invalid` TLD.
// `example.com` is IANA-reserved (RFC 2606) — valid to the auth API, with no
// deliverable inbox and no possible real owner.
const EMAIL = 'two-instance-proof@example.com';

const OK_CONFIG = Object.freeze({
  ok: true, reason: 'ok', field: null, message: null,
  url: URL_BASE, anonKey: ANON_KEY, projectRef: 'abcdefghijklmnopqrst',
});

/** A minimal Response-alike. */
function response(status, body) {
  return {
    status,
    json: async () => {
      if (body === undefined) throw new Error('not json');
      return body;
    },
  };
}

/** A fetch recorder. `calls` is the transcript. */
function recorder(answer) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return typeof answer === 'function' ? answer(url, init) : answer;
  };
  impl.calls = calls;
  return impl;
}

// ===========================================================================
// Config: fail-closed, through relay-config's own public API
// ===========================================================================

test('mint-user refuses an ABSENT relay config rather than guessing an endpoint', () => {
  assert.throws(
    () => mint.resolveConfigOrRefuse(() => ({ ok: false, reason: 'missing', field: null, url: null, anonKey: null })),
    (error) => error.code === mint.CODES.CONFIG_REFUSED && error.exitCode === mint.EXIT.CONFIG,
  );
});

test('mint-user refuses a config whose describe() THROWS, and says so with its own code', () => {
  assert.throws(
    () => mint.resolveConfigOrRefuse(() => { throw new Error('unreadable .env.mesh'); }),
    (error) => error.code === mint.CODES.CONFIG_REFUSED && /unreadable \.env\.mesh/.test(error.message),
  );
});

test('mint-user refuses a config that claims ok but carries no url or no anonKey', () => {
  assert.throws(
    () => mint.resolveConfigOrRefuse(() => ({ ...OK_CONFIG, anonKey: '' })),
    (error) => error.code === mint.CODES.CONFIG_REFUSED,
  );
  assert.throws(
    () => mint.resolveConfigOrRefuse(() => ({ ...OK_CONFIG, url: '' })),
    (error) => error.code === mint.CODES.CONFIG_REFUSED,
  );
});

test('mint-user names BOTH repo-root env files to relay-config rather than parsing one itself', () => {
  let seen = null;
  mint.resolveConfigOrRefuse((options) => { seen = options; return OK_CONFIG; });
  assert.ok(Array.isArray(seen.searchPaths));
  assert.equal(seen.searchPaths.length, 2);
  assert.ok(seen.searchPaths[0].endsWith('/.env.mesh'), seen.searchPaths[0]);
  assert.ok(seen.searchPaths[1].endsWith('/.env.mesh.client'), seen.searchPaths[1]);
});

test('run-instance turns a refused config into a VALUE, because the driver skips on it typed', () => {
  // `_getSyncDriver` hands a refusal straight to the driver, which reports
  // E_SYNC_CONFIG_REFUSED on both halves. Throwing here instead would replace
  // an operator-readable summary line with a stack trace.
  assert.equal(runner.resolveConfig(() => { throw new Error('nope'); }), null);
  const refused = runner.resolveConfig(() => ({ ok: false, reason: 'missing' }));
  assert.equal(refused.ok, false);
});

// ===========================================================================
// The marker derivation — ONE rule, shared by the runner and the verifier
// ===========================================================================

test('the marker value is deterministic, distinctive, and in a band no real metric occupies', () => {
  assert.equal(marker.markerValue('overnight-1'), marker.markerValue('overnight-1'), 'deterministic');
  assert.notEqual(marker.markerValue('overnight-1'), marker.markerValue('overnight-2'), 'distinct markers, distinct values');
  for (const text of ['overnight-1', 'a', 'Two Instance Proof 2026-08-05']) {
    const value = marker.markerValue(text);
    assert.ok(Number.isSafeInteger(value), 'a safe integer, so the write model accepts it');
    assert.ok(value >= 900000000 && value < 910000000, `${value} sits in the harness band, unmistakable for evidence`);
  }
});

test('a blank marker is refused rather than silently producing one shared fixture', () => {
  for (const bad of ['', '   ', null, undefined, 7]) {
    assert.throws(() => marker.markerValue(bad), /E_TWO_INSTANCE_MARKER_REQUIRED/);
  }
});

test('the marker dedup_key is the REAL Option A key, and both roles derive one identity', () => {
  const key = marker.markerDedupKey('overnight-1');
  assert.match(key, /^obs1:[0-9a-f]{64}$/, 'computed by src/shared/dedup-key.js, not string-built here');
  assert.equal(key, marker.markerDedupKey('overnight-1'));
  assert.notEqual(key, marker.markerDedupKey('overnight-2'));

  const ref = marker.markerSubjectRef('overnight-1');
  assert.match(ref, /^acct:instagram:/, 'derived by src/shared/identity-census.js');
  assert.notEqual(
    marker.markerAccountId('overnight-1', 'A'), marker.markerAccountId('overnight-1', 'B'),
    'the two roles hold DIFFERENT device-local account ids — that asymmetry is what the resolver seam exists for',
  );
  assert.notEqual(marker.SLOT_BY_ROLE.A, marker.SLOT_BY_ROLE.B, 'and different platform slots');
});

test('the seeded draft is SCRAPER-origin, because owner ruling 1.3 lets nothing else publish', () => {
  const draft = marker.markerDraft('overnight-1', 'A', 'org-uuid');
  assert.equal(draft.collector_kind, 'dom_scrape', 'a csv_export/manual row would be stamped local-only and never leave');
  assert.equal(draft.value, marker.markerValue('overnight-1'));
  assert.equal(draft.dedup_key, marker.markerDedupKey('overnight-1'));
  assert.equal(draft.org_id, 'org-uuid');
  for (const reserved of ['received_at', 'capture_seq', 'superseded_by', 'created_at']) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(draft, reserved), false,
      `${reserved} is receiver-owned; a draft asserting it is rejected by the write model`,
    );
  }
});

// ===========================================================================
// The harness scaffolding, against a REAL migrated database.
//
// These two are the cheapest possible insurance against the 2am failure mode:
// a harness whose fixture SQL or whose draft shape is wrong does not find out
// until it is standing in front of live staging.
// ===========================================================================

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'two-instance-scripts-'));
let dbCounter = 0;

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `scripts-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

test('the seeded account fixture is valid SQL, is idempotent, and RESOLVES the marker identity', () => {
  const db = freshDb();
  const seeded = runner.seedAccountFixture(db, 'overnight-1', 'B');
  assert.deepEqual(seeded, { accountId: marker.markerAccountId('overnight-1', 'B'), platformKey: marker.SLOT_BY_ROLE.B });

  // Re-running a cycle must never double-seed.
  runner.seedAccountFixture(db, 'overnight-1', 'B');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM account_platforms').get().n, 1);

  // And the REAL production resolver must be able to invert it — a fixture that
  // does not resolve would quarantine every pulled row on the live run.
  assert.deepEqual(
    makeSubjectResolver({ db })({ subject_ref: marker.markerSubjectRef('overnight-1') }),
    { subjectId: seeded.accountId, platformKey: seeded.platformKey },
  );
  db.close();
});

test('the seeded draft is ACCEPTED by the real write model and enqueues exactly one publishable operation', () => {
  const db = freshDb();
  runner.seedAccountFixture(db, 'overnight-1', 'A');
  const accepted = acceptObservation(
    marker.markerDraft('overnight-1', 'A', 'e25de160-7655-4883-9774-04fb63ea5741'),
    { db, receivedAt: '2026-08-05T10:00:00Z' },
  );
  assert.equal(accepted.ok, true);
  assert.equal(accepted.written, 1);

  const rows = db.prepare('SELECT id, value, dedup_key, sync_eligibility FROM observations').all();
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].value), marker.markerValue('overnight-1'));
  assert.notEqual(rows[0].sync_eligibility, 'local_only', 'a scraper-origin row is publishable, not local-only');

  // node:sqlite hands back null-prototype rows; the shape is what is asserted.
  const queued = db.prepare('SELECT table_name, op_kind FROM sync_outbox').all()
    .map((row) => ({ table: row.table_name, op: row.op_kind }));
  assert.deepEqual(queued, [{ table: 'observations', op: 'insert' }]);
  db.close();
});

// ===========================================================================
// The published identity document
// ===========================================================================

test('the minted identity uses a reserved domain the auth API accepts, and is overridable', () => {
  // THE DEFECT THIS GUARDS: the first live signup failed HTTP 400
  // `email_address_invalid`. GoTrue validates the address, and a `.invalid` TLD
  // does not pass — the earlier SQL-minted probe users bypassed the auth API
  // entirely and so never met that rule. A real signup cannot.
  assert.doesNotMatch(mint.EMAIL, /\.invalid$/, 'GoTrue rejects a .invalid address at signup');
  assert.match(mint.EMAIL, /@example\.com$/, 'the default must be an IANA-reserved, undeliverable domain');
  assert.equal(mint.EMAIL, 'two-instance-proof@example.com');

  // Overridable, so a rehearsal can be re-run after a failed attempt has
  // already consumed the default address. Re-required under a set env var, with
  // the cache and the env restored so no later test sees either.
  const resolved = require.resolve('../scripts/two-instance/mint-user.cjs');
  const original = require.cache[resolved];
  const priorEnv = process.env.TWO_INSTANCE_EMAIL;
  try {
    delete require.cache[resolved];
    process.env.TWO_INSTANCE_EMAIL = 'rerun-attempt-2@example.com';
    // eslint-disable-next-line global-require
    assert.equal(require('../scripts/two-instance/mint-user.cjs').EMAIL, 'rerun-attempt-2@example.com');
  } finally {
    if (priorEnv === undefined) delete process.env.TWO_INSTANCE_EMAIL;
    else process.env.TWO_INSTANCE_EMAIL = priorEnv;
    require.cache[resolved] = original;
  }
  // The module every other test in this file holds is untouched.
  assert.equal(mint.EMAIL, 'two-instance-proof@example.com');
});

test('the published document carries the five facts and provably no secret', () => {
  const doc = mint.renderUserDoc({
    email: EMAIL,
    userUuid: '11111111-2222-3333-4444-555555555555',
    orgUuid: mint.ORG_UUID,
    installA: 'aaaaaaaa-0000-4000-8000-000000000001',
    installB: 'bbbbbbbb-0000-4000-8000-000000000002',
  });

  assert.match(doc, /- email: two-instance-proof@example\.com/);
  assert.match(doc, /- userUuid: 11111111-2222-3333-4444-555555555555/);
  assert.match(doc, /- orgUuid: e25de160-7655-4883-9774-04fb63ea5741/);
  assert.match(doc, /- installA: aaaaaaaa-0000-4000-8000-000000000001/);
  assert.match(doc, /- installB: bbbbbbbb-0000-4000-8000-000000000002/);

  // THE NEGATIVE HALF, which is the one that matters. The document's FIELDS are
  // enumerated and compared exactly, so a sixth field can never be added
  // silently — prose about the password is fine, a `- password:` line is not.
  const fields = doc.split('\n')
    .map((line) => /^-\s+([A-Za-z]+):/.exec(line))
    .filter(Boolean)
    .map((match) => match[1]);
  assert.deepEqual(fields, ['email', 'userUuid', 'orgUuid', 'installA', 'installB'], 'FIVE facts, exhaustively');
  assert.equal(/access_token|refresh_token|Bearer|eyJ/i.test(doc), false, 'no token of any kind');
  assert.equal(doc.includes(ANON_KEY), false, 'no anon key');
});

test('the document round-trips: what mint-user writes, run-instance reads back', () => {
  const fields = {
    email: EMAIL,
    userUuid: '11111111-2222-3333-4444-555555555555',
    orgUuid: mint.ORG_UUID,
    installA: 'aaaaaaaa-0000-4000-8000-000000000001',
    installB: 'bbbbbbbb-0000-4000-8000-000000000002',
  };
  assert.deepEqual(mint.parseUserDoc(mint.renderUserDoc(fields)), fields);
});

test('the generated password is long, random, and different every time', () => {
  const first = mint.generatePassword();
  const second = mint.generatePassword();
  assert.notEqual(first, second, 'two calls never agree');
  assert.ok(first.length >= 40, `${first.length} characters`);
  assert.equal(/\s/.test(first), false, 'no whitespace, so a file round-trip cannot mangle it');
  const ids = mint.generateInstallIds();
  assert.match(ids.installA, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(ids.installA, ids.installB, 'two devices are two identities');
});

// ===========================================================================
// Signup — request shape only. No network.
// ===========================================================================

test('signup posts to /auth/v1/signup with the apikey header and the credential in the BODY', async () => {
  const fetchImpl = recorder(response(200, { id: 'user-uuid-1', email: EMAIL }));
  const outcome = await mint.signUp({
    config: { url: URL_BASE, anonKey: ANON_KEY }, email: EMAIL, password: PASSWORD, fetchImpl,
  });

  assert.equal(fetchImpl.calls.length, 1);
  const [{ url, init }] = fetchImpl.calls;
  assert.equal(url, `${URL_BASE}/auth/v1/signup`);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.apikey, ANON_KEY);
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(init.body), { email: EMAIL, password: PASSWORD });
  assert.equal(url.includes(PASSWORD), false, 'never in a URL, where it would land in a log');

  assert.deepEqual(outcome, { status: 200, body: { id: 'user-uuid-1', email: EMAIL } });
});

test('a 2xx with an unreadable body is reported as data, not thrown', async () => {
  const outcome = await mint.signUp({
    config: { url: URL_BASE, anonKey: ANON_KEY },
    email: EMAIL,
    password: PASSWORD,
    fetchImpl: recorder(response(200, undefined)),
  });
  assert.deepEqual(outcome, { status: 200, body: null });
  assert.equal(mint.userUuidFrom(outcome.body), null, 'and no uuid is invented from it');
});

test('the user uuid is read from either GoTrue body shape, and never invented', () => {
  assert.equal(mint.userUuidFrom({ id: 'u1' }), 'u1');
  assert.equal(mint.userUuidFrom({ user: { id: 'u2' } }), 'u2');
  for (const bad of [null, undefined, {}, { id: '' }, { user: {} }, { user: null }, 'nope']) {
    assert.equal(mint.userUuidFrom(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

test('"already registered" is recognized across the shapes GoTrue actually uses', () => {
  assert.equal(mint.isAlreadyRegistered({ status: 422, body: { msg: 'User already registered' } }), true);
  assert.equal(mint.isAlreadyRegistered({ status: 400, body: { error_description: 'user already exists' } }), true);
  assert.equal(mint.isAlreadyRegistered({ status: 409, body: { code: 'user_already_exists' } }), true);
  assert.equal(mint.isAlreadyRegistered({ status: 200, body: { id: 'u1' } }), false);
  assert.equal(mint.isAlreadyRegistered({ status: 500, body: { msg: 'boom' } }), false, 'a 5xx is an outage, not an existing user');
  assert.equal(mint.isAlreadyRegistered(null), false);
});

// ===========================================================================
// F1 — THE GENERATED PASSWORD MUST NEVER REACH A TERMINAL
// ===========================================================================

test('F1: a transport error carrying the password is redacted before it is thrown', async () => {
  // THE FINDING. `_redactedReason` replaced only `config.anonKey`, so a fetch
  // implementation whose error echoed the request body printed the generated
  // password verbatim into the operator's terminal and shell history.
  const CANARY = 'LEAK_CANARY_PASSWORD_0123456789';
  await assert.rejects(
    () => mint.signUp({
      config: { url: URL_BASE, anonKey: ANON_KEY },
      email: EMAIL,
      password: CANARY,
      fetchImpl: recorder(() => { throw new Error(`connect ECONNREFUSED body={"password":"${CANARY}"}`); }),
    }),
    (error) => {
      assert.equal(error.code, mint.CODES.SIGNUP_FAILED);
      assert.equal(error.message.includes(CANARY), false, `password leaked: ${error.message}`);
      assert.match(error.message, /\[redacted\]/);
      return true;
    },
  );
});

test('F1: the redactor covers EVERY secret in scope — password, anon key and tokens', () => {
  const redact = mint.makeRedactor(['PASSWORD_CANARY_LONG', ANON_KEY, 'TOKEN_CANARY_LONG_VALUE']);
  const dirty = `pw=PASSWORD_CANARY_LONG key=${ANON_KEY} tok=TOKEN_CANARY_LONG_VALUE`;
  const clean = redact(dirty);
  for (const secret of ['PASSWORD_CANARY_LONG', ANON_KEY, 'TOKEN_CANARY_LONG_VALUE']) {
    assert.equal(clean.includes(secret), false, `${secret} survived redaction`);
  }
  assert.equal(redact(undefined), 'undefined', 'a non-string never throws');
  assert.deepEqual(
    mint.tokensIn({ access_token: 'a-token-value', session: { refresh_token: 'r-token-value' } }),
    ['a-token-value', 'r-token-value'],
    'both GoTrue body shapes are harvested, so a body echo cannot print a session',
  );
  assert.deepEqual(mint.tokensIn(null), []);
});

test('F1: the canary never reaches stdout, stderr, or the published document', async () => {
  // The WHOLE flow, driven with injected seams: no network, no real config, and
  // a signup body that maliciously echoes the credential back. Every emission
  // point is captured and searched.
  const CANARY_KEY = 'sb_publishable_LEAK_CANARY_ANON_KEY_0123456789';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mint-leak-'));
  const passwordFile = path.join(tmp, 'password');
  const userDoc = path.join(tmp, 'TWO-INSTANCE-USER.md');
  const stdout = [];
  const stderr = [];

  const code = await mint.main([], {
    describeConfig: () => ({ ...OK_CONFIG, anonKey: CANARY_KEY }),
    // The server echoes the password AND hands back a session token.
    fetchImpl: recorder((url, init) => response(200, {
      id: '11111111-2222-3333-4444-555555555555',
      email: mint.EMAIL,
      echoed_request: init.body,
      access_token: 'LEAK_CANARY_ACCESS_TOKEN_VALUE',
      session: { refresh_token: 'LEAK_CANARY_REFRESH_TOKEN_VALUE' },
    })),
    stdout: { write: (text) => stdout.push(text) },
    stderr: { write: (text) => stderr.push(text) },
    passwordFile,
    userDoc,
  });

  assert.equal(code, mint.EXIT.OK, stderr.join(''));

  // The password really was generated and really was written — so there IS a
  // secret to leak, and the assertions below are not vacuous.
  const written = fs.readFileSync(passwordFile, 'utf8').trim();
  assert.ok(written.length >= 40, 'a real password reached the 0600 file');
  assert.equal(fs.statSync(passwordFile).mode & 0o777, 0o600, 'and only the owner can read it');

  const emitted = `${stdout.join('')}\n${stderr.join('')}`;
  const doc = fs.readFileSync(userDoc, 'utf8');
  for (const [label, haystack] of [['stdout+stderr', emitted], ['the published document', doc]]) {
    assert.equal(haystack.includes(written), false, `the password reached ${label}`);
    assert.equal(haystack.includes(CANARY_KEY), false, `the anon key reached ${label}`);
    assert.equal(haystack.includes('LEAK_CANARY_ACCESS_TOKEN_VALUE'), false, `an access token reached ${label}`);
    assert.equal(haystack.includes('LEAK_CANARY_REFRESH_TOKEN_VALUE'), false, `a refresh token reached ${label}`);
  }
  assert.match(emitted, /password: written to/, 'the operator is told WHERE it went, never WHAT it is');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('F1: a non-2xx body that echoes the credential is redacted on its way to stderr', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mint-leak-4xx-'));
  const stdout = [];
  const stderr = [];
  let sentPassword = null;

  const code = await mint.main([], {
    describeConfig: () => OK_CONFIG,
    fetchImpl: recorder((url, init) => {
      sentPassword = JSON.parse(init.body).password;
      // The failure body quotes the request straight back — a real pattern.
      return response(400, { code: 'weak_password', msg: `rejected: ${sentPassword}` });
    }),
    stdout: { write: (text) => stdout.push(text) },
    stderr: { write: (text) => stderr.push(text) },
    passwordFile: path.join(tmp, 'password'),
    userDoc: path.join(tmp, 'doc.md'),
  });

  assert.equal(code, mint.EXIT.AUTH);
  assert.ok(sentPassword && sentPassword.length >= 40, 'a real password was sent, so there is something to leak');
  const emitted = `${stdout.join('')}\n${stderr.join('')}`;
  assert.equal(emitted.includes(sentPassword), false, `the 4xx echo leaked the password: ${emitted}`);
  assert.match(emitted, /weak_password/, 'the actionable part of the failure still reaches the operator');
  assert.equal(fs.existsSync(path.join(tmp, 'doc.md')), false, 'and a failed signup publishes no document');

  fs.rmSync(tmp, { recursive: true, force: true });
});

// ===========================================================================
// The password grant — request shape, caching, typed refusals. No network.
// ===========================================================================

test('the token supplier posts the password grant with the apikey header and caches the answer', async () => {
  const fetchImpl = recorder(response(200, { access_token: 'ACCESS-1', token_type: 'bearer' }));
  const getAccessToken = runner.makeAccessTokenSupplier({
    config: { url: `${URL_BASE}/`, anonKey: ANON_KEY }, email: EMAIL, password: PASSWORD, fetchImpl,
  });

  assert.equal(await getAccessToken(), 'ACCESS-1');
  const [{ url, init }] = fetchImpl.calls;
  assert.equal(url, `${URL_BASE}/auth/v1/token?grant_type=password`, 'and the trailing slash never doubles');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.apikey, ANON_KEY);
  assert.deepEqual(JSON.parse(init.body), { email: EMAIL, password: PASSWORD });

  assert.equal(await getAccessToken(), 'ACCESS-1');
  assert.equal(await getAccessToken(), 'ACCESS-1');
  assert.equal(fetchImpl.calls.length, 1, 'IN MEMORY, ONE GRANT: it refreshes nothing and re-asks nothing');
});

test('a pending email confirmation is its OWN typed error, not a generic auth failure', async () => {
  const getAccessToken = runner.makeAccessTokenSupplier({
    config: { url: URL_BASE, anonKey: ANON_KEY },
    email: EMAIL,
    password: PASSWORD,
    fetchImpl: recorder(response(400, { error_code: 'email_not_confirmed', msg: 'Email not confirmed' })),
  });
  await assert.rejects(getAccessToken, (error) => {
    assert.equal(error.code, runner.CODES.CONFIRMATION_PENDING);
    assert.match(error.message, /confirmation is still pending/);
    return true;
  });
});

test('a 200 that carries no access_token is refused rather than treated as a session', async () => {
  const getAccessToken = runner.makeAccessTokenSupplier({
    config: { url: URL_BASE, anonKey: ANON_KEY },
    email: EMAIL,
    password: PASSWORD,
    fetchImpl: recorder(response(200, { token_type: 'bearer' })),
  });
  await assert.rejects(getAccessToken, (error) => error.code === runner.CODES.TOKEN_FAILED);
});

test('NO SECRET reaches any message the token supplier emits', async () => {
  const cases = [
    recorder(() => { throw new Error(`connect failed for apikey=${ANON_KEY} password=${PASSWORD}`); }),
    recorder(response(401, { msg: `invalid password ${PASSWORD}`, key: ANON_KEY })),
  ];
  for (const fetchImpl of cases) {
    const getAccessToken = runner.makeAccessTokenSupplier({
      config: { url: URL_BASE, anonKey: ANON_KEY }, email: EMAIL, password: PASSWORD, fetchImpl,
    });
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(getAccessToken, (error) => {
      assert.equal(error.message.includes(PASSWORD), false, `password leaked: ${error.message}`);
      assert.equal(error.message.includes(ANON_KEY), false, `anon key leaked: ${error.message}`);
      assert.match(error.message, /\[redacted\]/);
      return true;
    });
  }
});

// ===========================================================================
// Argument contracts
// ===========================================================================

test('run-instance REQUIRES --once: a harness may not invent a cadence the engine refuses to own', () => {
  assert.throws(
    () => runner.parseArgs(['--role', 'A', '--user-data', '/tmp/a']),
    (error) => error.code === runner.CODES.USAGE && /--once is required/.test(error.message),
  );
  assert.deepEqual(
    runner.parseArgs(['--role', 'A', '--user-data', '/tmp/a', '--once']),
    {
      role: 'A',
      userData: '/tmp/a',
      once: true,
      seedObservation: false,
      marker: null,
      deviceId: null,
      adminWriterDeviceId: null,
    },
  );
});

test('run-instance refuses a bad role, a missing directory, and an unknown flag', () => {
  for (const argv of [
    ['--role', 'C', '--user-data', '/tmp/a', '--once'],
    ['--role', 'a', '--user-data', '/tmp/a', '--once'],
    ['--role', 'A', '--once'],
    ['--role', 'A', '--user-data', '/tmp/a', '--once', '--loop'],
  ]) {
    assert.throws(() => runner.parseArgs(argv), (error) => error.code === runner.CODES.USAGE, argv.join(' '));
  }
});

test('only role A may seed, and a seed without a marker is refused', () => {
  assert.throws(
    () => runner.parseArgs(['--role', 'B', '--user-data', '/tmp/b', '--once', '--seed-observation', '--marker', 'm']),
    (error) => error.code === runner.CODES.USAGE && /only meaningful for role A/.test(error.message),
  );
  assert.throws(
    () => runner.parseArgs(['--role', 'A', '--user-data', '/tmp/a', '--once', '--seed-observation']),
    (error) => error.code === runner.CODES.USAGE && /requires --marker/.test(error.message),
  );
});

test('verify-convergence requires all three arguments and refuses anything else', () => {
  assert.deepEqual(
    verifier.parseArgs(['--a-dir', '/tmp/a', '--b-dir', '/tmp/b', '--marker', 'm']),
    { aDir: '/tmp/a', bDir: '/tmp/b', marker: 'm' },
  );
  for (const argv of [[], ['--a-dir', '/tmp/a'], ['--a-dir', '/tmp/a', '--b-dir', '/tmp/b'], ['--wat', 'x']]) {
    assert.throws(() => verifier.parseArgs(argv), (error) => error.code === verifier.CODES.USAGE);
  }
});

// ===========================================================================
// F2 — THE HARNESS MUST ANSWER THE APP'S ROLE, NOT ITS OWN
// ===========================================================================

const IDENTITY = Object.freeze({
  email: EMAIL,
  userUuid: '11111111-2222-3333-4444-555555555555',
  orgUuid: mint.ORG_UUID,
  installA: 'aaaaaaaa-0000-4000-8000-000000000001',
  installB: 'bbbbbbbb-0000-4000-8000-000000000002',
});

/** The handler's construction, from ITS three inputs. */
function handlerWiring({ settings, orgId, meshDeviceId }) {
  return resolveSyncWiring({
    settings,
    session: { orgId },
    identity: { deviceId: meshDeviceId },
  });
}

const roleOf = (wiring) => resolveDeviceRole({
  deviceId: wiring.deviceId,
  adminWriterDeviceId: wiring.adminWriterDeviceId,
}).role;

test('F2: with deviceId and installId EQUAL, harness and handler agree — the ordinary case', () => {
  const harness = runner.buildWiring({ identity: IDENTITY, role: 'A' });
  const handler = handlerWiring({
    settings: { syncInstallId: IDENTITY.installA, syncAdminWriterDeviceId: IDENTITY.installA },
    orgId: IDENTITY.orgUuid,
    meshDeviceId: IDENTITY.installA,
  });
  assert.equal(harness.deviceId, handler.deviceId);
  assert.equal(harness.installId, handler.installId);
  assert.equal(harness.adminWriterDeviceId, handler.adminWriterDeviceId);
  assert.equal(roleOf(harness), 'admin-writer');
  assert.equal(roleOf(harness), roleOf(handler));
});

test('F2: when deviceId and installId DIFFER, harness and handler answer the SAME role', () => {
  // THE FINDING. The harness aliased `deviceId` to the install id while the
  // handler derives the two INDEPENDENTLY — `deviceId` from the mesh device
  // identity, `installId` from `settings.syncInstallId`. On a machine with a
  // pinned install id the old harness resolved admin-writer where the app
  // resolves pull-only, so the rehearsal would have proved semantics the
  // product does not have. Both now call one derivation, so they cannot differ.
  const MESH_DEVICE = 'mesh-device-xyz-0000-4000-8000-000000000009';
  const settings = {
    syncInstallId: IDENTITY.installA,
    syncAdminWriterDeviceId: IDENTITY.installA,
  };
  const handler = handlerWiring({ settings, orgId: IDENTITY.orgUuid, meshDeviceId: MESH_DEVICE });
  const harness = runner.buildWiring({ identity: IDENTITY, role: 'A', deviceId: MESH_DEVICE });

  assert.equal(handler.deviceId, MESH_DEVICE);
  assert.equal(handler.installId, IDENTITY.installA, 'the pinned install id is what reaches the cloud RPC');
  assert.notEqual(handler.deviceId, handler.installId, 'the fixture really does make them differ');

  assert.equal(harness.deviceId, handler.deviceId);
  assert.equal(harness.installId, handler.installId);
  assert.equal(harness.adminWriterDeviceId, handler.adminWriterDeviceId);
  assert.equal(
    roleOf(harness), roleOf(handler),
    'BOTH must answer the same role — this is the assertion the finding failed',
  );
  assert.equal(roleOf(harness), 'pull-only', 'and the app answer is pull-only: the designation names a DEVICE');

  // The divergence is not silent.
  assert.ok(harness.warnings.length >= 1, 'the harness says the two diverged');
  assert.match(harness.warnings.join(' '), /PULL-ONLY/);
  assert.match(harness.warnings.join(' '), /--admin-writer-device-id/);
});

test('F2: designating the DEVICE id restores admin-writer, on both sides alike', () => {
  const MESH_DEVICE = 'mesh-device-xyz-0000-4000-8000-000000000009';
  const settings = {
    syncInstallId: IDENTITY.installA,
    syncAdminWriterDeviceId: MESH_DEVICE,
  };
  const handler = handlerWiring({ settings, orgId: IDENTITY.orgUuid, meshDeviceId: MESH_DEVICE });
  const harness = runner.buildWiring({
    identity: IDENTITY,
    role: 'A',
    deviceId: MESH_DEVICE,
    adminWriterDeviceId: MESH_DEVICE,
  });
  assert.equal(roleOf(handler), 'admin-writer');
  assert.equal(roleOf(harness), roleOf(handler));
  assert.equal(harness.installId, IDENTITY.installA, 'while the cloud still sees the pinned install id');
});

test('F2: role B is pull-only and carries its OWN install id, in both constructions', () => {
  const harness = runner.buildWiring({ identity: IDENTITY, role: 'B' });
  const handler = handlerWiring({
    settings: { syncInstallId: IDENTITY.installB, syncAdminWriterDeviceId: IDENTITY.installA },
    orgId: IDENTITY.orgUuid,
    meshDeviceId: IDENTITY.installB,
  });
  assert.equal(harness.installId, IDENTITY.installB);
  assert.equal(harness.orgId, IDENTITY.orgUuid);
  assert.equal(roleOf(harness), 'pull-only');
  assert.equal(roleOf(harness), roleOf(handler));
  assert.deepEqual(harness.warnings, [], 'nothing diverges in the ordinary case, so nothing is warned about');
});

test('F2: an ABSENT designation promotes nobody, through the shared derivation', () => {
  const wiring = resolveSyncWiring({ settings: {}, session: null, identity: { deviceId: 'dev-1' } });
  assert.equal(wiring.adminWriterDeviceId, null);
  assert.equal(wiring.installId, 'dev-1', 'installId falls back to deviceId');
  assert.equal(wiring.orgId, null);
  assert.equal(roleOf(wiring), 'pull-only', 'fail-closed');
  // And a device with no mesh identity at all is still pull-only, not a crash.
  assert.equal(roleOf(resolveSyncWiring({})), 'pull-only');
});

// ===========================================================================
// The run verdict: a SKIP is not a FAILURE
// ===========================================================================

test('role B pull-only push SKIP is not a failure — that is the D device-role model working', () => {
  const summary = {
    push: { outcome: 'skipped', skipped: 'E_SYNC_DEVICE_PULL_ONLY', detail: 'pull-only' },
    pull: { batches: 1, received: 1, applied: 1, quarantined: 0, echoesSkipped: 0, noops: 0 },
  };
  assert.deepEqual(runner.summaryFailures(summary), []);
});

test('a FAILED half, a dead letter, a refused operation, a fault and a quarantine each fail the run', () => {
  assert.equal(runner.summaryFailures({
    push: { outcome: 'failed', failed: 'E_SYNC_PUSH_FAILED', detail: 'boom' },
    pull: { quarantined: 0 },
  }).length, 1);

  assert.equal(runner.summaryFailures({
    push: { deadLettered: 2, results: [] },
    pull: { quarantined: 0 },
  }).length, 1);

  assert.equal(runner.summaryFailures({
    push: { deadLettered: 0, results: [{ operationId: 'op-1', ok: false, error: 'E_INGEST_X: nope' }] },
    pull: { quarantined: 0 },
  }).length, 1);

  assert.equal(runner.summaryFailures({
    push: { deadLettered: 0, results: [], faults: [{ code: 'E_LIVE_HTTP_STATUS', status: 403 }] },
    pull: { quarantined: 0 },
  }).length, 1);

  assert.equal(runner.summaryFailures({
    push: { outcome: 'skipped', skipped: 'E_SYNC_DEVICE_PULL_ONLY' },
    pull: { quarantined: 3 },
  }).length, 1, 'a quarantined row is a visible refusal and must never pass silently');

  assert.equal(runner.summaryFailures(null).length, 1);
  assert.equal(runner.summaryFailures({ push: null, pull: null }).length, 2);
});

// ===========================================================================
// The convergence verdict — including the WRONG-MARKER case
// ===========================================================================

function liveRow(over = {}) {
  return {
    id: 'shared-cloud-uuid-0001',
    value: marker.markerValue('overnight-1'),
    subjectId: 'x',
    platformKey: 'instagram_2',
    collectorKind: 'dom_scrape',
    collectorId: marker.COLLECTOR_ID,
    qualityKind: 'exact',
    syncedAt: null,
    ...over,
  };
}

test('CONVERGED requires the same row id on both devices AND the marker value', () => {
  const verdict = verifier.verdictFor({
    a: { rowCount: 1, live: liveRow() },
    b: { rowCount: 1, live: liveRow({ subjectId: 'y', platformKey: 'instagram_5' }) },
    expectedValue: marker.markerValue('overnight-1'),
  });
  assert.deepEqual(verdict, { converged: true, reasons: [] });
});

test('a right-looking value under a FRESH local uuid is divergence, not convergence', () => {
  const verdict = verifier.verdictFor({
    a: { rowCount: 1, live: liveRow() },
    b: { rowCount: 1, live: liveRow({ id: 'freshly-minted-local-uuid' }) },
    expectedValue: marker.markerValue('overnight-1'),
  });
  assert.equal(verdict.converged, false);
  assert.match(verdict.reasons[0], /sync_id was NOT adopted/);
});

test('an empty device B, and an empty device A, each refuse the verdict for their own reason', () => {
  const empty = verifier.verdictFor({
    a: { rowCount: 1, live: liveRow() },
    b: { rowCount: 0, live: null },
    expectedValue: marker.markerValue('overnight-1'),
  });
  assert.equal(empty.converged, false);
  assert.match(empty.reasons[0], /device B holds no live row/);

  const nothingToProve = verifier.verdictFor({
    a: { rowCount: 0, live: null },
    b: { rowCount: 0, live: null },
    expectedValue: marker.markerValue('overnight-1'),
  });
  assert.equal(nothingToProve.converged, false);
  assert.match(nothingToProve.reasons[0], /nothing to converge/, 'an empty pair is never a pass');
});

test('THE VERIFIER CAN FAIL: pointed at the WRONG marker, a converged pair reads NOT-CONVERGED', () => {
  // The mutant that proves the adjudicator is load-bearing. The two devices are
  // in perfect agreement; only the expectation is wrong, and that alone must
  // flip the verdict. A verifier that cannot fail proves nothing when it passes.
  const converged = {
    a: { rowCount: 1, live: liveRow() },
    b: { rowCount: 1, live: liveRow() },
  };
  assert.equal(
    verifier.verdictFor({ ...converged, expectedValue: marker.markerValue('overnight-1') }).converged, true,
  );
  const wrong = verifier.verdictFor({ ...converged, expectedValue: marker.markerValue('a-different-marker') });
  assert.equal(wrong.converged, false);
  assert.equal(wrong.reasons.length, 2, 'BOTH devices are reported as holding a value that is not the expected one');
  assert.match(wrong.reasons[0], /device B value .* is not the marker value/);
});
