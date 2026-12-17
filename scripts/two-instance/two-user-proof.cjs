'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// scripts/two-instance/two-user-proof.cjs — the TWO-USER half of the proof
// (runbook §3 / step 7). Test tooling. NOT product code, NOT shipped.
//
// The same-user proof (runbook §2, step 5) proved two INSTALLS of ONE Auth
// user. This script drives the operations that only a SECOND AUTH USER can
// exercise: invitation issue, the E_INVITE_ACTIVE_EXISTS DETAIL contract,
// acceptance, replay, the teammate's writer-less enrolment, the pull-only
// evidence-write refusal, and member revocation with its replay.
//
// NOT A RE-IMPLEMENTATION — every cloud call goes through the app's own
// modules:
//
//   * the relay config   → run-instance.cjs#resolveConfig
//                          (electron/team/relay-config#describeRelayConfig)
//   * the password       → run-instance.cjs#readPassword, a mode-0600 file
//                          named by SA_TWO_INSTANCE_PASSWORD_FILE. This script
//                          NEVER takes a password as an argument.
//   * the access token   → run-instance.cjs#makeAccessTokenSupplier
//                          (one grant, no refresh, persists nothing)
//   * the lifecycle RPCs → electron/v2/team/orchestrator.js over
//                          electron/v2/team/cloud-rpc.js — the product's own
//                          transport, classifier and typed error vocabulary.
//   * the local write    → electron/v2/write-models/observations.js and
//                          electron/v2/sync/{outbox,outbox-preflight,sync-driver}
//
// THE TWO SUBSTITUTIONS, NAMED SO THEY ARE NEVER MISTAKEN FOR PRODUCT PATHS
// (the same two run-instance.cjs already makes, for the same reason —
// `electron/store/shared/paths.js` needs Electron's `app.getPath`):
//
//   1. `--org-id` is supplied to the orchestrator through a READ-ONLY stand-in
//      for the persisted `('team','cloudIdentity')` entry. The orchestrator's
//      `_requireOrgId` reads that entry; on a real Mac it was written by
//      enrolment. Nothing here writes a store.
//   2. the settings object for the pull-only probe, exactly as
//      run-instance.cjs#buildWiring supplies it.
//
// ---------------------------------------------------------------------------
// SECRETS — the rules this file is built around
// ---------------------------------------------------------------------------
//
//   * The password is read from the 0600 file by path and is registered with
//     the redactor before anything can emit it. It is never an argument, never
//     printed, never compared.
//   * THE INVITATION TOKEN IS A BEARER SECRET. `invitation_issue` returns the
//     only copy that will ever exist (the server stores sha256 of it). This
//     script writes it to a mode-0600 file and NOTHING ELSE: it is registered
//     with the redactor the instant it arrives, so even a transport error that
//     quoted it back would print `[redacted]`. `--token-out` is required for
//     `invite-issue`; there is no flag that prints it.
//   * RAW RESPONSE CAPTURE IS OPT-IN AND IS REFUSED ON `invite-issue`. The
//     capture wrapper (`--capture`) exists so the full server envelope of
//     accept / member_revoke — which carry `admit_verified`, `seat_id`,
//     `replayed`, `idempotency_key` — can be recorded verbatim. Those bodies
//     carry no secret. The issue body DOES, so capture is hard-refused there.
//   * Nothing here ever selects, reads or prints `token_hash`.
//
// USAGE
//   node scripts/two-instance/two-user-proof.cjs <command> [flags]
//
// COMMANDS
//   invite-issue    --email <owner> --org-id <uuid> --invite-email <addr>
//                   --role <role> [--ttl-hours N] --token-out <path>
//                   [--expect-refusal]
//   invite-accept   --email <teammate> --token-file <path> [--expect-code CODE]
//   member-revoke   --email <owner> --org-id <uuid> --user-id <uuid>
//                   [--expect-replayed]
//   identity-status --email <addr> --org-id <uuid> [--install-id <uuid>]
//   seed-fixtures   --user-data <dir> --role A|B --marker <m> [--marker <m> …]
//   pullonly-probe  --user-data <dir> --org-id <uuid> --install-id <uuid>
//                   --writer-device-id <uuid> --email <addr> --marker <m>
//
// STDOUT is one JSON object per run. Diagnostics go to stderr.
//
// EXIT CODES
//   0  the command did what was asked (including an EXPECTED refusal)
//   1  usage
//   2  the relay config is absent or refused
//   3  sign-in / the token grant failed
//   4  the assertion this command exists to make FAILED
//   5  filesystem / database error
//   6  the cloud refused, and the refusal was not the expected one
// ---------------------------------------------------------------------------

const fs = require('node:fs');
const path = require('node:path');

const {
  resolveConfig,
  readPassword,
  makeAccessTokenSupplier,
  seedAccountFixture,
} = require('./run-instance.cjs');
const { markerDraft, markerDedupKey } = require('./marker.cjs');
const { createTeamOrchestrator } = require('../../electron/v2/team/orchestrator');
const teamRpc = require('../../electron/v2/team/cloud-rpc');
const { bootstrap, closeDatabase } = require('../../electron/v2/db');
const { acceptObservation } = require('../../electron/v2/write-models/observations');
const { resolveSyncWiring } = require('../../electron/v2/sync/sync-identity');
const { resolveDeviceRole } = require('../../electron/v2/sync/outbox-preflight');
const { makeSyncDriver } = require('../../electron/v2/sync/sync-driver');

const CODES = Object.freeze({
  USAGE: 'E_TWO_USER_USAGE',
  CONFIG_REFUSED: 'E_TWO_USER_CONFIG_REFUSED',
  TOKEN_FAILED: 'E_TWO_USER_TOKEN_FAILED',
  ASSERTION_FAILED: 'E_TWO_USER_ASSERTION_FAILED',
  IO_FAILED: 'E_TWO_USER_IO_FAILED',
  UNEXPECTED_REFUSAL: 'E_TWO_USER_UNEXPECTED_REFUSAL',
});

const EXIT = Object.freeze({
  OK: 0, USAGE: 1, CONFIG: 2, AUTH: 3, ASSERTION: 4, IO: 5, REFUSED: 6,
});

class ProofError extends Error {
  constructor(code, message, exitCode) {
    super(message);
    this.name = 'ProofError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------------------
// Redaction — registered at the point a secret is OBTAINED, applied at the
// point anything is EMITTED, so no call site has to remember it.
// ---------------------------------------------------------------------------

const _secrets = new Set();

function registerSecret(value) {
  if (typeof value === 'string' && value.length >= 8) _secrets.add(value);
}

function redact(text) {
  let out;
  try { out = typeof text === 'string' ? text : String(text); } catch (_) { return '[unprintable]'; }
  for (const secret of _secrets) out = out.split(secret).join('[redacted]');
  return out;
}

function note(message) { process.stderr.write(`${redact(message)}\n`); }

function emit(report) {
  process.stdout.write(`${redact(JSON.stringify(report, null, 2))}\n`);
}

// ---------------------------------------------------------------------------
// Arguments — repeatable flags collect into arrays.
// ---------------------------------------------------------------------------

const REPEATABLE = new Set(['--marker']);

function parseArgs(argv) {
  const command = argv[0];
  if (!command || command.startsWith('--')) {
    throw new ProofError(CODES.USAGE, 'a command is required (see the header)', EXIT.USAGE);
  }
  const args = { command, _flags: {} };
  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!flag.startsWith('--')) {
      throw new ProofError(CODES.USAGE, `unexpected argument ${flag}`, EXIT.USAGE);
    }
    const key = flag.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const peek = argv[i + 1];
    if (peek === undefined || peek.startsWith('--')) {
      args._flags[key] = true;
      continue;
    }
    i += 1;
    if (REPEATABLE.has(flag)) {
      if (!Array.isArray(args._flags[key])) args._flags[key] = [];
      args._flags[key].push(peek);
    } else {
      args._flags[key] = peek;
    }
  }
  return args;
}

function required(flags, name) {
  let value = flags[name];
  // A repeatable flag given ONCE is still a single value. Given more than once
  // where one is required, that is a usage error rather than a silent "last one
  // wins" — the caller clearly meant something this command cannot do.
  if (Array.isArray(value)) {
    if (value.length !== 1) {
      throw new ProofError(
        CODES.USAGE,
        `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} was given ${value.length} times; this command takes exactly one`,
        EXIT.USAGE,
      );
    }
    [value] = value;
  }
  if (typeof value !== 'string' || value === '') {
    throw new ProofError(CODES.USAGE, `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} is required`, EXIT.USAGE);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Config + token
// ---------------------------------------------------------------------------

function requireConfig() {
  const config = resolveConfig();
  if (!config || config.ok !== true || !config.url || !config.anonKey) {
    throw new ProofError(
      CODES.CONFIG_REFUSED,
      `the relay config is absent or refused (reason: ${(config && config.reason) || 'unknown'})`,
      EXIT.CONFIG,
    );
  }
  registerSecret(config.anonKey);
  return config;
}

async function tokenFor(config, email) {
  let password;
  try {
    password = readPassword();
  } catch (error) {
    throw new ProofError(
      CODES.TOKEN_FAILED,
      // The runner's message names a PATH, never a value.
      `the password file is unusable: ${(error && error.message) || String(error)}`,
      EXIT.AUTH,
    );
  }
  registerSecret(password);
  note('obtaining an access token (the password is read from the 0600 file and never echoed)');
  let token;
  try {
    token = await makeAccessTokenSupplier({ config, email, password })();
  } catch (error) {
    throw new ProofError(
      CODES.TOKEN_FAILED,
      `no access token for ${email}: ${redact((error && error.message) || String(error))}`,
      EXIT.AUTH,
    );
  }
  registerSecret(token);
  note(`token obtained for ${email}`);
  return token;
}

// ---------------------------------------------------------------------------
// The org stand-in for `('team','cloudIdentity')`.
//
// READ-ONLY, IN MEMORY, and shaped exactly like the entry the orchestrator's
// `_requireOrgId` reads through `identityStore.readIdentity`. It carries an org
// id and nothing else that matters; there is no setEntry, so this cannot write.
// ---------------------------------------------------------------------------

function orgStandIn(orgId) {
  return {
    getEntry(namespace, key) {
      if (namespace !== 'team' || key !== 'cloudIdentity') return null;
      return { schemaVersion: 1, orgId };
    },
  };
}

// ---------------------------------------------------------------------------
// The raw-envelope capture wrapper.
//
// The product wrappers narrow a response to the fields the app uses, which is
// correct for the app and lossy for evidence: `invitation_accept` returns
// `admit_verified` and `seat_id`, and `member_revoke` returns `replayed` and
// `idempotency_key`, none of which survive into the wrapper's return value.
// This wraps `fetch` so the SAME product call path runs and its verbatim body
// is also recorded.
//
// REFUSED FOR `invitation_issue`: that body carries the one-time token.
// ---------------------------------------------------------------------------

function makeCapturingFetch(sink, { forbidPath = null } = {}) {
  const inner = globalThis.fetch;
  return async function capturingFetch(url, init) {
    const target = String(url);
    if (forbidPath && target.includes(forbidPath)) {
      throw new ProofError(
        CODES.ASSERTION_FAILED,
        `response capture is refused for ${forbidPath}: its body carries the one-time invitation token`,
        EXIT.ASSERTION,
      );
    }
    const response = await inner(url, init);
    const text = await response.text();
    sink.push({ url: target.replace(/\?.*$/, ''), status: response.status, body: _safeParse(text) });
    return {
      status: response.status,
      ok: response.ok,
      text: async () => text,
    };
  };
}

function _safeParse(text) {
  try { return text ? JSON.parse(text) : null; } catch (_) { return null; }
}

// ---------------------------------------------------------------------------
// COMMAND: invite-issue
// ---------------------------------------------------------------------------

async function cmdInviteIssue(flags) {
  const email = required(flags, 'email');
  const orgId = required(flags, 'orgId');
  const inviteEmail = required(flags, 'inviteEmail');
  const role = required(flags, 'role');
  const expectRefusal = flags.expectRefusal === true;
  const ttlHours = flags.ttlHours ? Number(flags.ttlHours) : 24;
  // A refusal never produces a token, so `--token-out` is required only on the
  // path that can.
  const tokenOut = expectRefusal ? null : required(flags, 'tokenOut');

  const config = requireConfig();
  const token = await tokenFor(config, email);

  const orchestrator = createTeamOrchestrator({
    secretStore: orgStandIn(orgId),
    describeConfig: () => config,
    getAccessToken: async () => token,
  });

  let issued;
  try {
    issued = await orchestrator.issueInvitation({ email: inviteEmail, role, ttlHours });
  } catch (error) {
    const report = {
      command: 'invite-issue',
      refused: true,
      expectRefusal,
      code: (error && error.code) || 'unknown',
      message: redact((error && error.message) || String(error)),
      // `.detail` is the redacted PostgREST body. For E_INVITE_ACTIVE_EXISTS it
      // carries the DETAIL contract this command exists to verify. No token can
      // be in it: a refusal never mints one.
      detail: redact((error && error.detail) || ''),
      blockingInvitationId: (error && error.blockingInvitationId) || null,
    };
    // The DETAIL contract, parsed the way a client would have to.
    const detailText = report.detail || '';
    const idMatch = /invitation_id=([0-9a-fA-F-]{36})/.exec(detailText);
    const expMatch = /expires_at=([^"\\;]+)/.exec(detailText);
    report.detailContract = {
      carriesInvitationId: !!idMatch,
      invitationId: idMatch ? idMatch[1] : null,
      carriesExpiresAt: !!expMatch,
      expiresAt: expMatch ? expMatch[1].trim() : null,
    };
    emit(report);
    if (!expectRefusal) {
      throw new ProofError(
        CODES.UNEXPECTED_REFUSAL,
        `invitation_issue was refused (${report.code}) and no refusal was expected`,
        EXIT.REFUSED,
      );
    }
    return EXIT.OK;
  }

  registerSecret(issued.token);
  if (expectRefusal) {
    // A token WAS minted. Persist it anyway rather than dropping it on the
    // floor: an unrecorded live invitation is a loose secret nobody can revoke.
    if (typeof flags.tokenOut === 'string') _writeSecretFile(flags.tokenOut, issued.token);
    emit({
      command: 'invite-issue',
      refused: false,
      expectRefusal: true,
      invitationId: issued.invitationId,
      expiresAt: issued.expiresAt,
    });
    throw new ProofError(
      CODES.ASSERTION_FAILED,
      'EXPECTED A REFUSAL, GOT AN ISSUED INVITATION — the duplicate-invitation guard did not fire',
      EXIT.ASSERTION,
    );
  }

  _writeSecretFile(tokenOut, issued.token);
  emit({
    command: 'invite-issue',
    refused: false,
    invitationId: issued.invitationId,
    email: issued.email,
    role: issued.role,
    expiresAt: issued.expiresAt,
    // Deliberately not the token. It is in `tokenOut`, mode 0600, and nowhere
    // else in this process's output.
    tokenWrittenTo: path.resolve(tokenOut),
  });
  return EXIT.OK;
}

function _writeSecretFile(filePath, value) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  // `wx` — refuse to clobber. Overwriting a token file would silently orphan a
  // live invitation nobody can revoke any more.
  const fd = fs.openSync(resolved, 'wx', 0o600);
  try { fs.writeSync(fd, value); } finally { fs.closeSync(fd); }
  note(`wrote a mode-0600 secret file at ${resolved} (value never printed)`);
}

function _readSecretFile(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new ProofError(CODES.IO_FAILED, `${resolved} does not exist`, EXIT.IO);
  }
  const value = fs.readFileSync(resolved, 'utf8').replace(/\r?\n$/, '');
  if (value === '') throw new ProofError(CODES.IO_FAILED, `${resolved} is empty`, EXIT.IO);
  registerSecret(value);
  return value;
}

// ---------------------------------------------------------------------------
// COMMAND: invite-accept
// ---------------------------------------------------------------------------

async function cmdInviteAccept(flags) {
  const email = required(flags, 'email');
  const tokenFile = required(flags, 'tokenFile');
  const expectCode = typeof flags.expectCode === 'string' ? flags.expectCode : null;

  const config = requireConfig();
  const authToken = await tokenFor(config, email);
  const inviteToken = _readSecretFile(tokenFile);

  const captured = [];
  const orchestrator = createTeamOrchestrator({
    // Acceptance takes no org argument — the server derives everything from the
    // token and `auth.uid()` — so there is no identity stand-in here at all.
    secretStore: null,
    describeConfig: () => config,
    getAccessToken: async () => authToken,
    fetchImpl: makeCapturingFetch(captured),
  });

  try {
    const accepted = await orchestrator.acceptInvitation({ token: inviteToken });
    emit({
      command: 'invite-accept',
      refused: false,
      expectCode,
      accepted,
      // The verbatim server envelope. Carries no secret: the token is an
      // argument to this RPC, never a field of its answer.
      serverEnvelope: captured.map((c) => ({ url: c.url, status: c.status, body: c.body })),
    });
    if (expectCode) {
      throw new ProofError(
        CODES.ASSERTION_FAILED,
        `EXPECTED ${expectCode}, GOT AN ACCEPTANCE — the replay guard did not fire`,
        EXIT.ASSERTION,
      );
    }
    return EXIT.OK;
  } catch (error) {
    if (error instanceof ProofError) throw error;
    const code = (error && error.code) || 'unknown';
    emit({
      command: 'invite-accept',
      refused: true,
      expectCode,
      code,
      message: redact((error && error.message) || String(error)),
      detail: redact((error && error.detail) || ''),
      serverEnvelope: captured.map((c) => ({ url: c.url, status: c.status, body: c.body })),
    });
    if (expectCode && code === expectCode) return EXIT.OK;
    throw new ProofError(
      CODES.UNEXPECTED_REFUSAL,
      `invitation_accept was refused with ${code}${expectCode ? ` but ${expectCode} was expected` : ''}`,
      EXIT.REFUSED,
    );
  }
}

// ---------------------------------------------------------------------------
// COMMAND: member-revoke
// ---------------------------------------------------------------------------

async function cmdMemberRevoke(flags) {
  const email = required(flags, 'email');
  const orgId = required(flags, 'orgId');
  const userId = required(flags, 'userId');
  const expectReplayed = flags.expectReplayed === true;

  const config = requireConfig();
  const token = await tokenFor(config, email);

  const captured = [];
  const orchestrator = createTeamOrchestrator({
    secretStore: orgStandIn(orgId),
    describeConfig: () => config,
    getAccessToken: async () => token,
    fetchImpl: makeCapturingFetch(captured),
  });

  const revoked = await orchestrator.revokeMember({ userId });
  const envelope = captured.map((c) => ({ url: c.url, status: c.status, body: c.body }));
  emit({
    command: 'member-revoke',
    expectReplayed,
    revoked,
    serverEnvelope: envelope,
  });

  const body = envelope.length ? envelope[envelope.length - 1].body : null;
  const replayed = !!(body && body.replayed === true);
  if (expectReplayed !== replayed) {
    throw new ProofError(
      CODES.ASSERTION_FAILED,
      `expected replayed=${expectReplayed}, got replayed=${replayed}`,
      EXIT.ASSERTION,
    );
  }
  return EXIT.OK;
}

// ---------------------------------------------------------------------------
// COMMAND: identity-status — `public.sync_identity_status` (0007 / SD-50).
//
// Through the team transport's own `_call`, so the classifier, the redactor and
// the error vocabulary are the product's. The STATE is reported verbatim; this
// script does not translate it, because the whole point of the criterion is
// which state the server actually names.
// ---------------------------------------------------------------------------

async function cmdIdentityStatus(flags) {
  const email = required(flags, 'email');
  const orgId = required(flags, 'orgId');
  const installId = typeof flags.installId === 'string' ? flags.installId : null;
  const expectState = typeof flags.expectState === 'string' ? flags.expectState : null;

  const config = requireConfig();
  const token = await tokenFor(config, email);

  let result;
  try {
    result = await teamRpc._call({
      config,
      token,
      path: '/rest/v1/rpc/sync_identity_status',
      body: { p_org_id: orgId, p_install_id: installId },
    });
  } catch (error) {
    emit({
      command: 'identity-status',
      refused: true,
      code: (error && error.code) || 'unknown',
      message: redact((error && error.message) || String(error)),
      detail: redact((error && error.detail) || ''),
    });
    throw new ProofError(
      CODES.UNEXPECTED_REFUSAL,
      `sync_identity_status was refused (${(error && error.code) || 'unknown'})`,
      EXIT.REFUSED,
    );
  }

  const state = result && typeof result === 'object' ? result.state : null;
  emit({ command: 'identity-status', orgId, installId, expectState, status: result });
  if (expectState && state !== expectState) {
    throw new ProofError(
      CODES.ASSERTION_FAILED,
      `expected state ${expectState}, got ${state === null ? 'null' : String(state)}`,
      EXIT.ASSERTION,
    );
  }
  return EXIT.OK;
}

// ---------------------------------------------------------------------------
// COMMAND: seed-fixtures — the harness scaffolding, applied to several markers
// at once.
//
// `run-instance.cjs` seeds ONE marker's account fixture per cycle. A teammate
// instance joining an org that already holds several markers' rows would pull
// them all in one batch and QUARANTINE every row whose fixture it lacks
// (`E_PULL_SUBJECT_UNRESOLVED` — the documented bare-directory limitation, not
// a sync fault). This calls run-instance's OWN `seedAccountFixture` once per
// marker so the first pull has somewhere to land. No second seeding rule.
// ---------------------------------------------------------------------------

function cmdSeedFixtures(flags) {
  const userData = required(flags, 'userData');
  const role = required(flags, 'role');
  const markers = Array.isArray(flags.marker) ? flags.marker : (flags.marker ? [flags.marker] : []);
  if (role !== 'A' && role !== 'B') {
    throw new ProofError(CODES.USAGE, '--role must be exactly A or B', EXIT.USAGE);
  }
  if (markers.length === 0) {
    throw new ProofError(CODES.USAGE, 'at least one --marker is required', EXIT.USAGE);
  }
  fs.mkdirSync(userData, { recursive: true });
  const dbPath = path.join(userData, 'v2.sqlite');
  let db = null;
  try {
    db = bootstrap(dbPath);
    const seeded = markers.map((marker) => ({ marker, ...seedAccountFixture(db, marker, role) }));
    emit({ command: 'seed-fixtures', userData: path.resolve(userData), role, seeded });
    return EXIT.OK;
  } finally {
    if (db) { try { closeDatabase(); } catch (_) { /* best effort */ } }
  }
}

// ---------------------------------------------------------------------------
// COMMAND: pullonly-probe — runbook §2.3 step 9 on the TEAMMATE's Mac.
//
// Two assertions, both required:
//
//   (a) A DECLARED (manual/CSV) evidence write on a pull-only device lands
//       LOCALLY and enqueues NOTHING. Owner ruling §1.3 is enforced in
//       `observations.js#_enqueueInsert`, so this is proven at the real write
//       model over a real database, not against a stub.
//
//   (b) The push half of a real `runOnce()` is SKIPPED with the typed
//       `E_SYNC_DEVICE_PULL_ONLY` and makes ZERO push RPCs. "Zero RPC" is
//       measured, not asserted: every request the driver makes goes through a
//       counting `fetchImpl`, and the push endpoint
//       (`/rest/v1/rpc/push_ingest_batch`) must appear zero times.
// ---------------------------------------------------------------------------

const PUSH_RPC_PATH = '/rest/v1/rpc/push_ingest_batch';

async function cmdPullOnlyProbe(flags) {
  const userData = required(flags, 'userData');
  const orgId = required(flags, 'orgId');
  const installId = required(flags, 'installId');
  const writerDeviceId = required(flags, 'writerDeviceId');
  const email = required(flags, 'email');
  const marker = required(flags, 'marker');

  const config = requireConfig();
  const token = await tokenFor(config, email);

  fs.mkdirSync(userData, { recursive: true });
  const dbPath = path.join(userData, 'v2.sqlite');
  let db = null;
  try {
    db = bootstrap(dbPath);

    // The wiring, through the app's own pure derivation — the same call
    // run-instance.cjs#buildWiring makes.
    const wiring = resolveSyncWiring({
      settings: {
        teamSyncEnabled: false,
        teamAutoSyncEnabled: false,
        syncInstallId: installId,
        syncAdminWriterDeviceId: writerDeviceId,
      },
      session: { orgId },
      identity: { deviceId: installId },
    });
    const role = resolveDeviceRole(wiring);

    // The marker-scoped account fixture this device would already hold.
    seedAccountFixture(db, marker, 'B');

    const outboxBefore = db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n;

    // ---- (a) THE DECLARED EVIDENCE WRITE.
    // `markerDraft` with its `collector_kind` replaced by `manual` — the same
    // fixture shape, declared rather than scraped, which is exactly what the
    // runbook's "manual/CSV evidence write" means.
    const draft = { ...markerDraft(marker, 'B', orgId), collector_kind: 'manual' };
    const accepted = acceptObservation(draft, { db, receivedAt: new Date().toISOString() });
    const outboxAfter = db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n;
    const localRow = db.prepare(
      'SELECT id, dedup_key, collector_kind, sync_eligibility, value FROM observations WHERE dedup_key = ?',
    ).get(markerDedupKey(marker));

    // ---- (b) THE PUSH HALF, WITH EVERY REQUEST COUNTED.
    const requests = [];
    const countingFetch = async (url, init) => {
      requests.push(String(url).replace(/\?.*$/, ''));
      return globalThis.fetch(url, init);
    };
    const driver = makeSyncDriver({
      db,
      config,
      getAccessToken: async () => token,
      settings: wiring.settings,
      deviceId: wiring.deviceId,
      adminWriterDeviceId: wiring.adminWriterDeviceId,
      orgId: wiring.orgId,
      installId: wiring.installId,
      fetchImpl: countingFetch,
    });
    const summary = await driver.runOnce();
    const pushRpcCalls = requests.filter((u) => u.includes(PUSH_RPC_PATH)).length;

    const failures = [];
    if (role.role !== 'pull-only') failures.push(`device role is ${role.role}, not pull-only`);
    if (outboxAfter !== outboxBefore) {
      failures.push(`the declared write enqueued ${outboxAfter - outboxBefore} outbox row(s); it must enqueue none`);
    }
    if (!localRow) failures.push('the declared write did not land in the local database');
    if (summary.push && summary.push.skipped !== 'E_SYNC_DEVICE_PULL_ONLY') {
      failures.push(`push half was not skipped with E_SYNC_DEVICE_PULL_ONLY (got ${JSON.stringify(summary.push)})`);
    }
    if (pushRpcCalls !== 0) failures.push(`${pushRpcCalls} push RPC(s) were made; it must make none`);

    emit({
      command: 'pullonly-probe',
      userData: path.resolve(userData),
      role,
      declaredWrite: {
        observationId: accepted.observation_id,
        disposition: accepted.disposition,
        outboxBefore,
        outboxAfter,
        enqueued: outboxAfter - outboxBefore,
        localRow,
      },
      cycle: {
        push: summary.push,
        pull: summary.pull,
        requests,
        pushRpcCalls,
      },
      failures,
    });
    if (failures.length > 0) {
      throw new ProofError(CODES.ASSERTION_FAILED, `${failures.length} assertion(s) failed`, EXIT.ASSERTION);
    }
    return EXIT.OK;
  } finally {
    if (db) { try { closeDatabase(); } catch (_) { /* best effort */ } }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const COMMANDS = {
  'invite-issue': cmdInviteIssue,
  'invite-accept': cmdInviteAccept,
  'member-revoke': cmdMemberRevoke,
  'identity-status': cmdIdentityStatus,
  'seed-fixtures': cmdSeedFixtures,
  'pullonly-probe': cmdPullOnlyProbe,
};

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const handler = COMMANDS[args.command];
  if (!handler) {
    throw new ProofError(CODES.USAGE, `unknown command ${args.command}`, EXIT.USAGE);
  }
  return handler(args._flags);
}

module.exports = {
  CODES,
  EXIT,
  ProofError,
  parseArgs,
  registerSecret,
  redact,
  orgStandIn,
  makeCapturingFetch,
  main,
};

if (require.main === module) {
  main()
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      if (error instanceof ProofError) {
        note(`${error.code}: ${redact(error.message)}`);
        process.exitCode = error.exitCode;
        return;
      }
      note(`E_TWO_USER_UNEXPECTED: ${redact((error && error.stack) || String(error))}`);
      process.exitCode = EXIT.IO;
    });
}
