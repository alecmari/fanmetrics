'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// scripts/two-instance/run-instance.cjs — run ONE engine instance of the
// two-instance proof, against LIVE staging, using the app's own sync engine.
//
// The whole point of this harness is that it is NOT a re-implementation. It
// opens the app's database with the app's own bootstrap, builds the app's own
// `makeSyncDriver` with the same wiring `electron/ipc-handlers.js#_getSyncDriver`
// builds, and runs the driver's own `runOnce()`. There is no second transport,
// no second token path, no second composition — if this script converges, the
// APP converges, and if it does not, the app does not either.
//
// It supplies exactly three things Electron would otherwise supply:
//   * the database PATH (Electron takes it from `app.getPath('userData')`);
//   * the SETTINGS object (the app reads it from its settings store);
//   * the ACCESS TOKEN (the app reads a stored session written by the Team &
//     Devices controller; here it is a password grant against GoTrue).
// Everything downstream of those three is the app.
//
// ---------------------------------------------------------------------------
// THE HARNESS SCAFFOLDING, NAMED SO IT IS NEVER MISTAKEN FOR PRODUCT BEHAVIOUR
// ---------------------------------------------------------------------------
//
// A fresh instance database has no accounts, and `subject_id` / `platform_key`
// are device-local: migration 0005 drops them on the way up, so a pulled row
// can only land if this device can re-derive them from `subject_ref` against
// its OWN accounts. A real Mac already has those accounts. A blank harness
// directory does not, so this script seeds ONE marker-scoped account fixture
// per instance (different local ids per role, same derived identity) before it
// does anything else. That seed is scaffolding, it is confined to
// `marker.cjs`'s marker-scoped namespace, and it is idempotent.
//
// ---------------------------------------------------------------------------
// NO CADENCE. ONE CYCLE.
// ---------------------------------------------------------------------------
//
// `--once` is REQUIRED rather than defaulted. `sync-driver.js` has no timer and
// says why at length; a harness that quietly looped would be inventing the very
// cadence the engine deliberately refuses to own. One invocation is one cycle,
// and the operator (or the director's script) decides when the next one runs.
//
// USAGE
//   node scripts/two-instance/run-instance.cjs --role A --user-data <dir> --once \
//        [--seed-observation --marker <text>]
//   node scripts/two-instance/run-instance.cjs --role B --user-data <dir> --once \
//        [--marker <text>]
//
// IDENTITY OVERRIDES (see THE WIRING below before using either):
//   --device-id <id>               this device's MESH identity. Defaults to the
//                                  role's install id, which is what the app
//                                  itself resolves when no install id is pinned.
//                                  Supplying a different one models a machine
//                                  where `syncInstallId` IS pinned — and the §D
//                                  role is decided by deviceId ALONE, so the
//                                  harness warns loudly when the two diverge.
//   --admin-writer-device-id <id>  the §D designation. Names a DEVICE, so it
//                                  travels with --device-id; defaults to installA.
//
// STDOUT is the driver's plain-data summary as one JSON object. Diagnostics go
// to stderr, so stdout stays machine-readable.
//
// EXIT CODES
//   0  the cycle ran and the summary carries no failures (skips are not failures)
//   1  usage
//   2  the relay config is absent or refused
//   3  no access token (including "email confirmation still pending")
//   4  the cycle ran and the summary carries a failure
//   5  a filesystem / database error, or the identity document is missing
// ---------------------------------------------------------------------------

const fs = require('node:fs');
const path = require('node:path');

const { describeRelayConfig } = require('../../electron/team/relay-config');
const { makeSyncDriver } = require('../../electron/v2/sync/sync-driver');
const { resolveSyncWiring } = require('../../electron/v2/sync/sync-identity');
const { acceptObservation } = require('../../electron/v2/write-models/observations');
const { bootstrap, closeDatabase } = require('../../electron/v2/db');
const { PASSWORD_FILE, USER_DOC, parseUserDoc } = require('./mint-user.cjs');
const { markerAccountId, markerDraft, markerHandle, SLOT_BY_ROLE } = require('./marker.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const CODES = Object.freeze({
  USAGE: 'E_TWO_INSTANCE_USAGE',
  CONFIG_REFUSED: 'E_TWO_INSTANCE_CONFIG_REFUSED',
  IDENTITY_MISSING: 'E_TWO_INSTANCE_IDENTITY_MISSING',
  PASSWORD_MISSING: 'E_TWO_INSTANCE_PASSWORD_MISSING',
  TOKEN_FAILED: 'E_TWO_INSTANCE_TOKEN_FAILED',
  CONFIRMATION_PENDING: 'E_TWO_INSTANCE_CONFIRMATION_PENDING',
  RUN_FAILED: 'E_TWO_INSTANCE_RUN_FAILED',
  DB_FAILED: 'E_TWO_INSTANCE_DB_FAILED',
});

const EXIT = Object.freeze({ OK: 0, USAGE: 1, CONFIG: 2, AUTH: 3, FAILED: 4, IO: 5 });

class RunError extends Error {
  constructor(code, message, exitCode) {
    super(message);
    this.name = 'RunError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {
    role: null,
    userData: null,
    once: false,
    seedObservation: false,
    marker: null,
    deviceId: null,
    adminWriterDeviceId: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    switch (token) {
      case '--role': args.role = argv[index += 1]; break;
      case '--user-data': args.userData = argv[index += 1]; break;
      case '--once': args.once = true; break;
      case '--seed-observation': args.seedObservation = true; break;
      case '--marker': args.marker = argv[index += 1]; break;
      case '--device-id': args.deviceId = argv[index += 1]; break;
      case '--admin-writer-device-id': args.adminWriterDeviceId = argv[index += 1]; break;
      default:
        throw new RunError(CODES.USAGE, `unexpected argument: ${token}`, EXIT.USAGE);
    }
  }
  if (args.role !== 'A' && args.role !== 'B') {
    throw new RunError(CODES.USAGE, '--role must be exactly A or B', EXIT.USAGE);
  }
  if (typeof args.userData !== 'string' || args.userData === '') {
    throw new RunError(CODES.USAGE, '--user-data <dir> is required', EXIT.USAGE);
  }
  if (!args.once) {
    throw new RunError(
      CODES.USAGE,
      '--once is required: this harness runs exactly one cycle and owns no cadence '
      + '(see the NO CADENCE note in sync-driver.js)',
      EXIT.USAGE,
    );
  }
  if (args.seedObservation && args.role !== 'A') {
    throw new RunError(
      CODES.USAGE,
      '--seed-observation is only meaningful for role A: §D permits publication only from the '
      + 'designated admin-writer device, so a role-B seed would enqueue work that can never publish',
      EXIT.USAGE,
    );
  }
  if (args.seedObservation && !args.marker) {
    throw new RunError(CODES.USAGE, '--seed-observation requires --marker <text>', EXIT.USAGE);
  }
  return args;
}

// ---------------------------------------------------------------------------
// Config + identity
// ---------------------------------------------------------------------------

/**
 * The relay config, through relay-config's public API, pointed at the two
 * repo-root files. A refusal is returned AS A VALUE rather than thrown, because
 * that is exactly what `_getSyncDriver` does: the driver turns a refused config
 * into a typed `E_SYNC_CONFIG_REFUSED` skip on both halves, which is an
 * operator-readable summary line rather than a stack trace.
 */
function resolveConfig(describeConfig = describeRelayConfig) {
  try {
    return describeConfig({
      searchPaths: [
        path.join(REPO_ROOT, '.env.mesh'),
        path.join(REPO_ROOT, '.env.mesh.client'),
      ],
    });
  } catch (_) {
    return null;
  }
}

function readIdentity(docPath = USER_DOC) {
  if (!fs.existsSync(docPath)) {
    throw new RunError(
      CODES.IDENTITY_MISSING,
      `${docPath} does not exist — run scripts/two-instance/mint-user.cjs first`,
      EXIT.IO,
    );
  }
  const identity = parseUserDoc(fs.readFileSync(docPath, 'utf8'));
  for (const field of ['email', 'orgUuid', 'installA', 'installB']) {
    if (!identity[field]) {
      throw new RunError(
        CODES.IDENTITY_MISSING,
        `${docPath} carries no ${field}; the identity document is incomplete`,
        EXIT.IO,
      );
    }
  }
  return identity;
}

function readPassword(filePath = PASSWORD_FILE) {
  if (!fs.existsSync(filePath)) {
    throw new RunError(
      CODES.PASSWORD_MISSING,
      `${filePath} does not exist — the password lives only there, and only mint-user.cjs writes it`,
      EXIT.AUTH,
    );
  }
  const password = fs.readFileSync(filePath, 'utf8').replace(/\r?\n$/, '');
  if (password === '') {
    throw new RunError(CODES.PASSWORD_MISSING, `${filePath} is empty`, EXIT.AUTH);
  }
  return password;
}

// ---------------------------------------------------------------------------
// The GoTrue password grant
// ---------------------------------------------------------------------------

/**
 * Build the `getAccessToken` supplier the driver requires.
 *
 * SMALL ON PURPOSE. It performs ONE grant and caches the answer in memory for
 * the life of the process; it does NOT refresh, and it persists nothing. That
 * mirrors the app's own supplier, which is documented as refreshing nothing
 * precisely because a second token authority is what revoked a real session
 * family once already. One process is one cycle, so one token is enough.
 *
 * NO SECRET REACHES A MESSAGE. The password and the anon key are replaced in
 * every string this function emits, because a fetch implementation is entitled
 * to put anything — including a request dump — in an error.
 */
function makeAccessTokenSupplier({ config, email, password, fetchImpl }) {
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const secrets = [password, config && config.anonKey].filter(
    (value) => typeof value === 'string' && value.length >= 8,
  );
  const redact = (text) => {
    let out = typeof text === 'string' ? text : String(text);
    for (const secret of secrets) out = out.split(secret).join('[redacted]');
    return out;
  };

  let cached = null;

  return async function getAccessToken() {
    if (cached) return cached;
    if (typeof doFetch !== 'function') {
      throw new RunError(CODES.TOKEN_FAILED, 'no fetch implementation is available', EXIT.AUTH);
    }
    let response;
    try {
      response = await doFetch(`${config.url.replace(/\/+$/, '')}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          apikey: config.anonKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email, password }),
      });
    } catch (error) {
      throw new RunError(
        CODES.TOKEN_FAILED,
        `the token request failed before any response: ${redact((error && error.message) || String(error))}`,
        EXIT.AUTH,
      );
    }

    const status = response && Number.isInteger(response.status) ? response.status : null;
    let body = null;
    try { body = await response.json(); } catch (_) { body = null; }

    if (status !== 200) {
      const described = body ? redact(JSON.stringify(body).slice(0, 400)) : '';
      // The ONE 4xx a fresh rehearsal actually hits, typed apart so an operator
      // reads "go click the confirmation link" instead of "auth is broken".
      if (/not confirmed|email_not_confirmed/i.test(described)) {
        throw new RunError(
          CODES.CONFIRMATION_PENDING,
          `${email} exists but its email confirmation is still pending, so a password grant cannot succeed — `
          + 'confirm the user (Supabase dashboard -> Authentication -> Users) and re-run',
          EXIT.AUTH,
        );
      }
      throw new RunError(
        CODES.TOKEN_FAILED,
        `the token endpoint answered HTTP ${status === null ? 'unknown' : status}${described ? `: ${described}` : ''}`,
        EXIT.AUTH,
      );
    }

    const token = body && typeof body.access_token === 'string' ? body.access_token : '';
    if (token === '') {
      throw new RunError(CODES.TOKEN_FAILED, 'the token endpoint answered 200 with no access_token', EXIT.AUTH);
    }
    cached = token;
    return cached;
  };
}

// ---------------------------------------------------------------------------
// THE WIRING — the handler's derivation, called rather than re-implemented
//
// This harness used to build the driver's identity itself, and it aliased
// `deviceId` to the install id. `electron/ipc-handlers.js` does NOT: it takes
// `deviceId` from the MESH DEVICE IDENTITY (electron/store/device-key-store.js)
// and `installId` from `settings.syncInstallId`, INDEPENDENTLY. Those two are
// equal on a machine where nobody pinned an install id, and different on one
// where somebody did — and `resolveDeviceRole` compares the §D designation
// against `deviceId` ALONE. So on a device with a pinned `syncInstallId`, the
// old harness granted itself admin-writer where the running app resolves
// pull-only, and the rehearsal would have "proved" semantics the product does
// not have (OS-P5 review F2).
//
// It now calls `resolveSyncWiring` — the same pure function the handler calls,
// lifted out of it for exactly this reason — so the two cannot drift.
//
// WHAT THE HARNESS STILL HAS TO SUPPLY, and why it is honest about it:
// `device-key-store.js` requires Electron (`app.getPath('userData')`), so a
// plain-Node harness CANNOT read the real mesh identity. The default below is
// therefore the role's install id, which is the app's OWN answer whenever no
// install id is pinned — the ordinary case, and the one tomorrow's two Macs
// will be in. `--device-id` exists to model the other case deliberately, and it
// warns when it makes the two diverge, because that divergence is precisely
// what silently broke this harness before.
// ---------------------------------------------------------------------------

function buildWiring({ identity, role, deviceId, adminWriterDeviceId } = {}) {
  const installId = role === 'A' ? identity.installA : identity.installB;
  const effectiveDeviceId = _nonEmpty(deviceId) ? deviceId : installId;
  // The §D designation names a DEVICE, so it is compared against `deviceId` and
  // must be spelled as role A's device id. It follows `--device-id`: overriding
  // one without the other is what would make role A pull-only by accident.
  const designation = _nonEmpty(adminWriterDeviceId) ? adminWriterDeviceId : identity.installA;

  const settings = {
    // The two flags `outbox-preflight.js` gates on.
    teamSyncEnabled: false,
    teamAutoSyncEnabled: false,
    syncInstallId: installId,
    syncAdminWriterDeviceId: designation,
  };

  const wiring = resolveSyncWiring({
    settings,
    session: { orgId: identity.orgUuid },
    identity: { deviceId: effectiveDeviceId },
  });

  const warnings = [];
  if (wiring.deviceId !== wiring.installId) {
    warnings.push(
      'warn: deviceId and installId DIVERGE on this instance '
      + `(deviceId=${wiring.deviceId}, installId=${wiring.installId}). The §D role is decided by deviceId `
      + `ALONE, so this instance resolves ${wiring.deviceId === wiring.adminWriterDeviceId ? 'admin-writer' : 'PULL-ONLY'}. `
      + 'If you meant this instance to publish, --admin-writer-device-id must name its deviceId, not its installId.',
    );
  }
  if (_nonEmpty(deviceId) && !_nonEmpty(adminWriterDeviceId)) {
    warnings.push(
      'warn: --device-id was supplied without --admin-writer-device-id, so the designation still names '
      + 'installA. That is almost certainly not what you want — the designation names a DEVICE.',
    );
  }

  return { ...wiring, warnings };
}

function _nonEmpty(value) {
  return typeof value === 'string' && value !== '';
}

// ---------------------------------------------------------------------------
// Harness scaffolding: the account fixture a real device would already hold
// ---------------------------------------------------------------------------

function seedAccountFixture(db, marker, role) {
  const accountId = markerAccountId(marker, role);
  const platformKey = SLOT_BY_ROLE[role];
  const now = new Date().toISOString();
  db.prepare(
    'INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 0, ?, ?)',
  ).run(accountId, `Two-instance proof (${marker})`, now, now);
  db.prepare(
    'INSERT OR IGNORE INTO account_platforms '
    + '(account_id, platform_key, base_platform, enabled, username, created_at, updated_at) '
    + 'VALUES (?, ?, ?, 1, ?, ?, ?)',
  ).run(accountId, platformKey, 'instagram', markerHandle(marker), now, now);
  return { accountId, platformKey };
}

// ---------------------------------------------------------------------------
// The summary verdict
// ---------------------------------------------------------------------------

/**
 * Does this `runOnce()` summary contain a FAILURE?
 *
 * A SKIP IS NOT A FAILURE. Role B's push half is skipped every cycle with
 * `E_SYNC_DEVICE_PULL_ONLY`, and that is the §D device-role model working, not
 * a fault. What counts:
 *   * either half reporting `outcome: 'failed'`;
 *   * a push that ran and dead-lettered, refused an operation, or observed a
 *     typed live-call fault;
 *   * a pull that ran and QUARANTINED a row — a quarantined row is a visible,
 *     enumerable refusal, and for a convergence rehearsal it is exactly the
 *     thing that must not pass silently.
 */
function summaryFailures(summary) {
  const failures = [];
  if (!summary || typeof summary !== 'object') return ['the driver returned no summary'];

  for (const half of ['push', 'pull']) {
    const value = summary[half];
    if (!value || typeof value !== 'object') {
      failures.push(`${half}: the driver reported no result for this half`);
      continue;
    }
    if (value.outcome === 'failed') {
      failures.push(`${half}: ${value.failed} — ${value.detail}`);
      continue;
    }
    if (value.outcome === 'skipped') continue; // visible, not a failure
  }

  const push = summary.push;
  if (push && push.outcome === undefined) {
    if (Number(push.deadLettered) > 0) failures.push(`push: ${push.deadLettered} operation(s) dead-lettered`);
    if (Array.isArray(push.faults) && push.faults.length > 0) {
      failures.push(`push: ${push.faults.length} live-call fault(s): ${push.faults.map((f) => f.code).join(', ')}`);
    }
    for (const result of Array.isArray(push.results) ? push.results : []) {
      if (result && result.ok === false) failures.push(`push: operation ${result.operationId} refused: ${result.error}`);
    }
  }

  const pull = summary.pull;
  if (pull && pull.outcome === undefined && Number(pull.quarantined) > 0) {
    failures.push(`pull: ${pull.quarantined} row(s) quarantined`);
  }

  return failures;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.code}: ${error.message}\n`);
    return error.exitCode || EXIT.USAGE;
  }

  let db = null;
  try {
    const identity = readIdentity();
    const password = readPassword();
    const config = resolveConfig();

    fs.mkdirSync(args.userData, { recursive: true });
    const dbPath = path.join(args.userData, 'v2.sqlite');
    try {
      // THE APP'S OWN open+migrate entry. Not a re-implementation: this is the
      // same `bootstrap()` electron/main.js calls, with the path Electron would
      // otherwise derive from userData.
      db = bootstrap(dbPath);
    } catch (error) {
      throw new RunError(CODES.DB_FAILED, `the database could not be opened at ${dbPath}: ${error.message}`, EXIT.IO);
    }

    if (args.marker) seedAccountFixture(db, args.marker, args.role);

    // ---- THE WIRING. Not a mirror of the handler — THE HANDLER'S OWN
    // DERIVATION, called (see buildWiring).
    const wiring = buildWiring({
      identity,
      role: args.role,
      deviceId: args.deviceId,
      adminWriterDeviceId: args.adminWriterDeviceId,
    });
    for (const warning of wiring.warnings) process.stderr.write(`${warning}\n`);

    const getAccessToken = makeAccessTokenSupplier({
      config,
      email: identity.email,
      password,
    });

    if (args.seedObservation) {
      const accepted = acceptObservation(markerDraft(args.marker, args.role, wiring.orgId), {
        db,
        receivedAt: new Date().toISOString(),
      });
      process.stderr.write(
        `seeded: observation ${accepted.observation_id} (branch ${accepted.branch}, ${accepted.disposition})\n`,
      );
    }

    const driver = makeSyncDriver({
      db,
      config,
      getAccessToken,
      settings: wiring.settings,
      deviceId: wiring.deviceId,
      adminWriterDeviceId: wiring.adminWriterDeviceId,
      orgId: wiring.orgId,
      installId: wiring.installId,
    });

    const summary = await driver.runOnce();
    const failures = summaryFailures(summary);

    process.stdout.write(`${JSON.stringify({
      role: args.role,
      marker: args.marker,
      userData: args.userData,
      describe: driver.describe(),
      summary,
      status: driver.getStatus(),
      failures,
    }, null, 2)}\n`);

    if (failures.length > 0) {
      process.stderr.write(`${CODES.RUN_FAILED}: ${failures.length} failure(s)\n`);
      return EXIT.FAILED;
    }
    return EXIT.OK;
  } catch (error) {
    process.stderr.write(`${error.code || CODES.RUN_FAILED}: ${error.message}\n`);
    return error.exitCode || EXIT.FAILED;
  } finally {
    if (db) { try { closeDatabase(); } catch (_) { /* best effort */ } }
  }
}

module.exports = {
  CODES,
  EXIT,
  RunError,
  parseArgs,
  resolveConfig,
  readIdentity,
  readPassword,
  makeAccessTokenSupplier,
  buildWiring,
  seedAccountFixture,
  summaryFailures,
  main,
};

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}
