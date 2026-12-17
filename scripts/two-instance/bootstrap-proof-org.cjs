'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// scripts/two-instance/bootstrap-proof-org.cjs — create ONE new org, and stop.
//
// WHY THIS EXISTS (owner ruling R3, 2026-08-09).
//
// `electron/identity/orchestrator.js:344-345` returns the caller's SOLE
// membership with `needsBootstrap: false`, and only consults `--org-name` when
// `memberships.length === 0`. So an account that already belongs to exactly one
// org can never reach `org_bootstrap` through `establishIdentity()` — the
// discovery shortcut answers first. `ava@greendoor.example` is in that state:
// one membership, in the pinned fixture org, whose two device slots are already
// spent, which is why `run-inapp-identity.cjs` answered
// `E_DEVICE_SLOT_UNAVAILABLE` when it tried to enrol a third device.
//
// Runbook §2.2 forbids reusing that fixture org and its fixture devices. The
// owner's ruling is to bootstrap a NEW org as the owner account and then point
// the A/B runner at it. This script is the "bootstrap a new org" half, and
// NOTHING ELSE:
//
//   * it does NOT enrol a device (that is `run-inapp-identity.cjs`'s job, and
//     doing it here would spend one of the new org's two device slots on a
//     process that is about to exit);
//   * it does NOT persist an identity — no secret store, no device key store,
//     no settings file, no `('team','cloudIdentity')` entry. It opens no store
//     at all, so there is nothing for it to leave behind;
//   * it does NOT create an auth account and does NOT touch
//     `sync_authz.bootstrap_allowlist`. Both are owner-performed, and the
//     allowlist is the gate this call is SUBJECT to, not a thing it edits.
//
// NOT A RE-IMPLEMENTATION. Every moving part is imported:
//
//   * the relay config       → `run-instance.cjs#resolveConfig` (which is
//                              `electron/team/relay-config#describeRelayConfig`
//                              pointed at the two repo-root files);
//   * the password           → `run-instance.cjs#readPassword`, which reads the
//                              mode-0600 file named by `mint-user.cjs`'s
//                              `PASSWORD_FILE` (env-overridable). This script
//                              never takes a password as an argument and never
//                              emits its value;
//   * the access token       → `run-instance.cjs#makeAccessTokenSupplier`, the
//                              same one-grant-no-refresh-persist-nothing
//                              supplier the A/B runner uses. Deliberately NOT
//                              `cloudSession.beginSignIn().adopt()`, which is
//                              how `run-inapp-identity.cjs` obtains a token:
//                              adoption WRITES `('team','authSession')` into an
//                              encrypted store, and this script must persist
//                              nothing;
//   * the RPC                → `electron/identity/cloud-rpc#callOrgBootstrap`,
//                              called with its own signature. No second HTTP
//                              client, no second error vocabulary.
//
// SECRETS. The password, the anon key and the access token are registered with
// the redactor before anything can emit them, and every write this process makes
// — stdout and stderr alike — goes through it. STDOUT carries exactly six facts:
// org uuid, name, slug, role, seat id, and `created`. No token, no password, no
// anon key, no `token_hash`.
//
// IDEMPOTENCE. `org_bootstrap` GATE 4 refuses a re-run with
// `E_ORG_ALREADY_BOOTSTRAPPED` and NAMES the org it already owns, rather than
// silently returning it (0006, "the honest answer names the org it already owns
// so the client can adopt it instead of guessing"). This script reads that uuid
// out of the refusal, reports it, and exits NON-ZERO. It never retries and never
// loops: "the org already exists" is a fact for the operator to act on, not a
// condition to grind against.
//
// `created: true` IS SOUND, NOT ASSUMED. `public.org_bootstrap` has exactly one
// path that returns a row — the ceremony's tail, whose jsonb literally sets
// `'created', true`. Every other path RAISES (no session, not allowlisted, blank
// name, already bootstrapped). `callOrgBootstrap` turns a non-2xx into a typed
// throw and refuses a 2xx with no `org_id`. So an org id reaching the line below
// can only have come from a creation.
//
// USAGE
//   node scripts/two-instance/bootstrap-proof-org.cjs \
//        --email <address> --org-name '<name>' [--org-slug <slug>] [--json]
//
// STDOUT is one JSON object. Diagnostics go to stderr.
//
// EXIT CODES
//   0  the org was created; stdout names it
//   1  usage
//   2  the relay config is absent or refused
//   3  sign-in / the token grant failed
//   6  the cloud refused the bootstrap (typed), INCLUDING
//      E_ORG_ALREADY_BOOTSTRAPPED — see IDEMPOTENCE above
// ---------------------------------------------------------------------------

const { callOrgBootstrap } = require('../../electron/identity/cloud-rpc');
const { IDENTITY_ERROR_CODES } = require('../../electron/identity/errors');
const {
  resolveConfig,
  readPassword,
  makeAccessTokenSupplier,
} = require('./run-instance.cjs');

const CODES = Object.freeze({
  USAGE: 'E_BOOTSTRAP_ORG_USAGE',
  CONFIG_REFUSED: 'E_BOOTSTRAP_ORG_CONFIG_REFUSED',
  TOKEN_FAILED: 'E_BOOTSTRAP_ORG_TOKEN_FAILED',
  REFUSED: 'E_BOOTSTRAP_ORG_REFUSED',
  ALREADY: 'E_BOOTSTRAP_ORG_ALREADY',
});

const EXIT = Object.freeze({ OK: 0, USAGE: 1, CONFIG: 2, AUTH: 3, REFUSED: 6 });

class BootstrapError extends Error {
  constructor(code, message, exitCode) {
    super(message);
    this.name = 'BootstrapError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------------------
// Redaction — the same discipline as the rest of this directory. Built once,
// applied at the point of EMISSION so no call site has to remember it.
// ---------------------------------------------------------------------------

const _secrets = new Set();

function registerSecret(value) {
  if (typeof value === 'string' && value.length >= 8) _secrets.add(value);
}

function redact(text) {
  let out;
  try {
    out = typeof text === 'string' ? text : String(text);
  } catch (_) {
    return '[unprintable]';
  }
  for (const secret of _secrets) out = out.split(secret).join('[redacted]');
  return out;
}

function note(message) {
  process.stderr.write(`${redact(message)}\n`);
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { email: null, orgName: null, orgSlug: null, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new BootstrapError(CODES.USAGE, `${flag} requires a value`, EXIT.USAGE);
      }
      index += 1;
      return value;
    };
    switch (flag) {
      case '--email': args.email = next(); break;
      case '--org-name': args.orgName = next(); break;
      case '--org-slug': args.orgSlug = next(); break;
      case '--json': args.json = true; break;
      default:
        throw new BootstrapError(CODES.USAGE, `unknown flag ${flag}`, EXIT.USAGE);
    }
  }
  if (!args.email) throw new BootstrapError(CODES.USAGE, '--email is required', EXIT.USAGE);
  if (!args.orgName) throw new BootstrapError(CODES.USAGE, '--org-name is required', EXIT.USAGE);
  return args;
}

// ---------------------------------------------------------------------------
// The org uuid out of the E_ORG_ALREADY_BOOTSTRAPPED refusal.
//
// 0006 spells it into the message it raises:
//   'org_bootstrap refused: E_ORG_ALREADY_BOOTSTRAPPED -- this account already
//    owns an org named % (org_id %)'
// `cloud-rpc._call` puts the redacted PostgREST body on `.detail` (never in
// `.message`, deliberately — FU-SY-6), so that is where this reads. Returns null
// rather than guessing when the shape is not what it expects.
// ---------------------------------------------------------------------------

function existingOrgIdFrom(error) {
  const detail = error && typeof error.detail === 'string' ? error.detail : '';
  const match = /org_id\s+([0-9a-fA-F-]{36})/.exec(detail);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);

  const config = resolveConfig();
  if (!config || config.ok !== true || !config.url || !config.anonKey) {
    throw new BootstrapError(
      CODES.CONFIG_REFUSED,
      'the relay config is absent or refused '
      + `(reason: ${(config && config.reason) || 'unknown'}`
      + `${config && config.field ? `, field: ${config.field}` : ''})`,
      EXIT.CONFIG,
    );
  }
  registerSecret(config.anonKey);

  // The password is read by the harness's own reader, registered with the
  // redactor immediately, and handed straight to the token supplier. Its value
  // is never compared, logged, or returned.
  let password;
  try {
    password = readPassword();
  } catch (error) {
    // `readPassword` throws the RUNNER's typed error. Re-typed here rather than
    // re-thrown so the exit code is this script's contract and not the other
    // script's — its message is already secret-free (it names a path, never a
    // value).
    throw new BootstrapError(
      CODES.TOKEN_FAILED,
      `the password file is unusable: ${(error && error.message) || String(error)}`,
      EXIT.AUTH,
    );
  }
  registerSecret(password);

  note('step 1/2 — obtaining an access token (the password is read from the 0600 file and never echoed)');
  let token;
  try {
    token = await makeAccessTokenSupplier({ config, email: args.email, password })();
  } catch (error) {
    throw new BootstrapError(
      CODES.TOKEN_FAILED,
      `no access token for ${args.email}: ${redact((error && error.message) || String(error))}`,
      EXIT.AUTH,
    );
  }
  registerSecret(token);
  note(`step 1/2 — token obtained for ${args.email}`);

  note(`step 2/2 — calling org_bootstrap for "${args.orgName}"${args.orgSlug ? ` (slug ${args.orgSlug})` : ''}`);
  let created;
  try {
    created = await callOrgBootstrap({
      config,
      token,
      orgName: args.orgName,
      orgSlug: args.orgSlug,
    });
  } catch (error) {
    const code = (error && error.code) || 'unknown';
    if (code === IDENTITY_ERROR_CODES.ALREADY_BOOTSTRAPPED) {
      const existing = existingOrgIdFrom(error);
      throw new BootstrapError(
        CODES.ALREADY,
        `this account already owns an org named "${args.orgName}"`
        + `${existing ? ` (org_id ${existing})` : ' (the refusal did not name its org_id)'}`
        + ' — org_bootstrap refuses rather than returning it, and this script will not retry.'
        + ' Adopt that org with --org-id, or choose a different --org-name.',
        EXIT.REFUSED,
      );
    }
    throw new BootstrapError(
      CODES.REFUSED,
      `org_bootstrap was refused (${code}): ${redact((error && error.message) || String(error))}`,
      EXIT.REFUSED,
    );
  }

  const report = {
    orgId: created.orgId,
    name: created.name,
    slug: created.slug,
    role: created.role,
    seatId: created.seatId,
    // See the header: every non-creating path of `public.org_bootstrap` raises,
    // so an org id arriving here can only have come from the ceremony.
    created: true,
  };
  process.stdout.write(`${redact(JSON.stringify(report, null, args.json ? 2 : 0))}\n`);
  note(`step 2/2 — created org ${created.orgId}`);
  return EXIT.OK;
}

module.exports = {
  CODES,
  EXIT,
  BootstrapError,
  parseArgs,
  registerSecret,
  redact,
  existingOrgIdFrom,
  main,
};

if (require.main === module) {
  main()
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      if (error instanceof BootstrapError) {
        note(`${error.code}: ${redact(error.message)}`);
        process.exitCode = error.exitCode;
        return;
      }
      note(`E_BOOTSTRAP_ORG_UNEXPECTED: ${redact((error && error.stack) || String(error))}`);
      process.exitCode = EXIT.REFUSED;
    });
}
