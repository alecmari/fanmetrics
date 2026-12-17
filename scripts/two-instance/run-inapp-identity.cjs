'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// scripts/two-instance/run-inapp-identity.cjs — the U1 LIVE ACCEPTANCE harness.
//
// R15, executed: a FRESH userData dir signs in, discovers or bootstraps its org,
// enrols this device, persists ('team','cloudIdentity'), and reaches the app's
// own runOnce() against the REAL org with a half GENUINELY COMPLETED.
//
// Same doctrine as run-instance.cjs, and for the same reason: this is NOT a
// re-implementation. It runs `electron/identity/**`'s real orchestrator over the
// real `electron/store/secret-store.js` and `electron/store/device-key-store.js`,
// against the real `describeRelayConfig()`, and then builds the app's own
// `makeSyncDriver` with the wiring `electron/ipc-handlers.js#_getSyncDriver`
// builds — through `resolveSyncWiring`, called rather than copied. If this
// converges, the APP converges.
//
// ---------------------------------------------------------------------------
// HOW THIS HARNESS HANDLES safeStorage — read this before changing it
// ---------------------------------------------------------------------------
//
// run-instance.cjs does not touch the secret store AT ALL. It supplies the three
// things Electron would otherwise supply — the database path, the settings
// object, and the access token — and never opens `secrets.enc` or
// `mesh-keys.enc`, because `electron/store/shared/paths.js` requires
// `app.getPath('userData')` and a plain-Node process has no Electron `app`.
//
// U1 cannot take that shortcut: the whole point is that the identity lands in
// the REAL encrypted stores under the REAL namespace rules. Both store modules
// were built for exactly this and say so in their headers — "Loadable +
// testable WITHOUT a real Electron runtime: callers may inject a fake
// safeStorage and a userDataDir". So this harness injects:
//
//   * `userDataDir` — the harness's own fresh directory, the same thing
//     Electron would hand them; and
//   * `safeStorage` — an AES-256-GCM implementation over `node:crypto` with an
//     EPHEMERAL, PROCESS-LOCAL key.
//
// THE KEY IS NEVER WRITTEN TO DISK. It is 32 random bytes held in memory for the
// life of this process and discarded when it exits, which makes the `secrets.enc`
// this run leaves behind permanently undecryptable — strictly safer than the
// real app, whose blob the OS keychain can reopen. That is deliberate: one
// process performs the entire flow, so nothing needs to survive it. It is also
// why `--user-data` must be a THROWAWAY directory: a second invocation cannot
// read the first one's store and will re-establish from scratch.
//
// The Electron binary is present in this worktree, but running the flow INSIDE
// Electron would buy only the OS keychain and would cost the ability to run this
// from a script at all. The store modules' own dependency injection is the
// sanctioned seam; nothing here reaches around it.
//
// ---------------------------------------------------------------------------
// THE SILENT-PASS TRAP, AND WHY THIS SCRIPT IS SHAPED AROUND IT
// ---------------------------------------------------------------------------
//
// Missing or wrong identity is a typed SKIP in `sync-driver.js`, never a throw.
// So "runOnce() did not throw" and "runOnce() returned a summary" both PASS on a
// completely unwired device. This harness therefore asserts a COMPLETED HALF —
// push `acked >= 1` on the writer, or pull `applied >= 1` / `received >= 1` on a
// non-writer — and treats `E_SYNC_ORG_UNRESOLVED`, `E_SYNC_INSTALL_UNRESOLVED`
// and `E_SYNC_CONFIG_REFUSED` as FAILURES rather than as skips (R15).
// `--expect-red` runs the same assertions and inverts the verdict, which is how
// mutant (a) — identity unset — is proven to actually turn this red.
//
// ---------------------------------------------------------------------------
// SECRETS
// ---------------------------------------------------------------------------
//
// The password is read from the mode-0600 `~/.sa-two-instance-pw` and NOTHING
// else. It is never an argument, never echoed, never logged, and never written
// anywhere. Every string this script emits passes through a redactor that
// replaces the password, the anon key and any access token — the same bar
// `live-callers.js:358-365` sets, because a fetch implementation is entitled to
// put a request dump in an error.
//
// USAGE
//   node scripts/two-instance/run-inapp-identity.cjs \
//        --user-data <FRESH dir> --email <address> --org-name 'Green Door Artists' \
//        [--org-id <uuid>] [--device-label 'Mac A'] \
//        [--seed-observation --marker <text>] [--expect-red] [--json]
//
// MUTANT (a) — identity unset — is run as:
//   node scripts/two-instance/run-inapp-identity.cjs ... --expect-red
// against a userData dir whose ('team','cloudIdentity') entry was never written.
// It must exit 0 (red as expected). If it exits 4 saying "EXPECTED RED, GOT
// GREEN", the acceptance assertions detect nothing and the acceptance is void.
//
// STDOUT is one JSON object. Diagnostics go to stderr.
//
// EXIT CODES
//   0  the flow completed and a sync half genuinely completed
//   1  usage
//   2  the relay config is absent or refused
//   3  sign-in failed (including "email confirmation still pending")
//   4  the flow ran and acceptance FAILED (typed skip, no completed half, or a
//      failed half)
//   5  a filesystem / database error
//   6  identity establishment refused (bootstrap, enrolment or membership)
// ---------------------------------------------------------------------------

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const { describeRelayConfig } = require('../../electron/team/relay-config');
const { makeSyncDriver } = require('../../electron/v2/sync/sync-driver');
const { resolveSyncWiring } = require('../../electron/v2/sync/sync-identity');
const { resolveDeviceRole } = require('../../electron/v2/sync/outbox-preflight');
const { createSecretStore } = require('../../electron/store/secret-store');
const { createDeviceKeyStore } = require('../../electron/store/device-key-store');
const { createCloudSession } = require('../../electron/cloud/cloud-session');
const { makeAccessTokenSupplier } = require('../../electron/cloud/session-instance');
const { createIdentityOrchestrator } = require('../../electron/identity/orchestrator');
const identityStore = require('../../electron/identity/identity-store');
const { acceptObservation } = require('../../electron/v2/write-models/observations');
const { bootstrap, closeDatabase } = require('../../electron/v2/db');
const { PASSWORD_FILE } = require('./mint-user.cjs');
const { markerAccountId, markerDraft, markerHandle, SLOT_BY_ROLE } = require('./marker.cjs');

const CODES = Object.freeze({
  USAGE: 'E_INAPP_USAGE',
  CONFIG_REFUSED: 'E_INAPP_CONFIG_REFUSED',
  PASSWORD_MISSING: 'E_INAPP_PASSWORD_MISSING',
  SIGN_IN_FAILED: 'E_INAPP_SIGN_IN_FAILED',
  CONFIRMATION_PENDING: 'E_INAPP_CONFIRMATION_PENDING',
  IDENTITY_REFUSED: 'E_INAPP_IDENTITY_REFUSED',
  ACCEPTANCE_FAILED: 'E_INAPP_ACCEPTANCE_FAILED',
  IO_FAILED: 'E_INAPP_IO_FAILED',
});

const EXIT = Object.freeze({
  OK: 0, USAGE: 1, CONFIG: 2, AUTH: 3, FAILED: 4, IO: 5, IDENTITY: 6,
});

// The R15 verdict is IMPORTED, not restated. It used to live here, and it also
// has to be enforced by `finalizeLegacyMigration` in the app — two copies of
// "did the run genuinely complete?" is two definitions of green, and the first
// time they drift the app deletes a legacy pairing entry on the strength of a
// run this harness would have failed. One definition:
// electron/identity/sync-verdict.js.
const {
  DISQUALIFYING_SKIPS,
  halfOutcome,
  judgeSyncSummary: judge,
  recordSyncOutcome,
} = require('../../electron/identity/sync-verdict');

class RunError extends Error {
  constructor(code, message, exitCode) {
    super(message);
    this.name = 'RunError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------------------
// Redaction — built once, applied to every string this process emits.
// ---------------------------------------------------------------------------

const _secrets = new Set();

function registerSecret(value) {
  if (typeof value === 'string' && value.length >= 8) _secrets.add(value);
}

function redact(text) {
  let out = typeof text === 'string' ? text : String(text);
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
  const args = {
    userData: null,
    email: null,
    orgName: null,
    orgId: null,
    deviceLabel: null,
    seedObservation: false,
    marker: null,
    expectRed: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new RunError(CODES.USAGE, `${flag} requires a value`, EXIT.USAGE);
      }
      i += 1;
      return value;
    };
    switch (flag) {
      case '--user-data': args.userData = next(); break;
      case '--email': args.email = next(); break;
      case '--org-name': args.orgName = next(); break;
      case '--org-id': args.orgId = next(); break;
      case '--device-label': args.deviceLabel = next(); break;
      case '--seed-observation': args.seedObservation = true; break;
      case '--marker': args.marker = next(); break;
      case '--expect-red': args.expectRed = true; break;
      case '--json': args.json = true; break;
      default:
        throw new RunError(CODES.USAGE, `unknown flag ${flag}`, EXIT.USAGE);
    }
  }
  if (!args.userData) throw new RunError(CODES.USAGE, '--user-data is required', EXIT.USAGE);
  if (!args.email) throw new RunError(CODES.USAGE, '--email is required', EXIT.USAGE);
  if (!args.orgName && !args.orgId) {
    throw new RunError(CODES.USAGE, 'one of --org-name or --org-id is required', EXIT.USAGE);
  }
  // A marker is what makes a seeded row attributable and greppable, so seeding
  // without one is refused rather than silently defaulted.
  if (args.seedObservation && !args.marker) {
    throw new RunError(CODES.USAGE, '--seed-observation requires --marker', EXIT.USAGE);
  }
  return args;
}

// ---------------------------------------------------------------------------
// The injected safeStorage (see the header note).
// ---------------------------------------------------------------------------

function makeEphemeralSafeStorage() {
  // 32 random bytes, in memory, for the life of this process. Never persisted,
  // never printed, never derived from anything an attacker could reconstruct.
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    // No `getSelectedStorageBackend`: the weak-backend guard only fires on the
    // Linux `basic_text` backend, and this is real AES-256-GCM.
    encryptString(plaintext) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    decryptString(buffer) {
      const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

// ---------------------------------------------------------------------------
// The settings store Electron would otherwise supply.
//
// `electron/store/settings-store.js` reads its path from
// `electron/store/shared/paths.js`, which calls `app.getPath('userData')` at
// module load — unreachable from plain Node. This is the same substitution
// run-instance.cjs already makes ("the SETTINGS object"), with the same shape
// (`loadSettings` / `savePartialSettings`) and the same shallow-merge semantics,
// persisted to the harness's own settings.json so the flow is observable after
// the run.
// ---------------------------------------------------------------------------

function makeFileSettingsStore(userDataDir) {
  const file = path.join(userDataDir, 'settings.json');
  const read = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { return {}; }
  };
  return {
    loadSettings: () => read(),
    async savePartialSettings(patch) {
      const current = read();
      const revision = (typeof current._revision === 'number' ? current._revision : 0) + 1;
      const merged = { ...current, ...(patch || {}), _revision: revision };
      fs.writeFileSync(file, JSON.stringify(merged, null, 2), { mode: 0o600 });
      return { success: true, revision };
    },
  };
}

// ---------------------------------------------------------------------------
// Config and password
// ---------------------------------------------------------------------------

function resolveConfig() {
  let config;
  try {
    config = describeRelayConfig({
      searchPaths: [
        path.join(REPO_ROOT, '.env.mesh'),
        path.join(REPO_ROOT, '.env.mesh.client'),
      ],
    });
  } catch (_) {
    config = null;
  }
  if (!config || config.ok !== true) {
    throw new RunError(
      CODES.CONFIG_REFUSED,
      `the relay config is absent or refused (reason: ${(config && config.reason) || 'unknown'}`
      + `${config && config.field ? `, field: ${config.field}` : ''})`,
      EXIT.CONFIG,
    );
  }
  registerSecret(config.anonKey);
  return config;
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
  if (password === '') throw new RunError(CODES.PASSWORD_MISSING, `${filePath} is empty`, EXIT.AUTH);
  registerSecret(password);
  return password;
}

// ---------------------------------------------------------------------------
// Sign-in — the SANCTIONED adoption chain
//
// `controller.signIn` cannot run here: the controller reaches for Electron. What
// it DOES that matters is reproduced exactly and in the same order —
// `sb.auth.signInWithPassword` followed by `cloudSession.beginSignIn().adopt()`,
// which is the documented ONLY way `('team','authSession')` is created, with its
// generation and sequence guards intact. Nothing here writes that entry
// directly; a `setEntry('team','authSession', …)` from a harness would be the
// same design violation it is from production code.
// ---------------------------------------------------------------------------

async function signIn({ cloudSession, email, password }) {
  const sb = cloudSession.getClient();
  if (!sb || !sb.auth || typeof sb.auth.signInWithPassword !== 'function') {
    throw new RunError(CODES.SIGN_IN_FAILED, 'no Supabase client could be minted from the relay config', EXIT.AUTH);
  }
  const attempt = cloudSession.beginSignIn();
  let result;
  try {
    result = await sb.auth.signInWithPassword({ email, password });
  } catch (error) {
    throw new RunError(
      CODES.SIGN_IN_FAILED,
      `sign-in failed before any answer: ${redact((error && error.message) || String(error))}`,
      EXIT.AUTH,
    );
  }
  if (!result || result.error || !result.data || !result.data.session) {
    const described = redact((result && result.error && result.error.message) || 'no session returned');
    if (/not confirmed|email_not_confirmed/i.test(described)) {
      throw new RunError(
        CODES.CONFIRMATION_PENDING,
        `${email} exists but its email confirmation is still pending — confirm the user and re-run`,
        EXIT.AUTH,
      );
    }
    throw new RunError(CODES.SIGN_IN_FAILED, `sign-in was refused: ${described}`, EXIT.AUTH);
  }

  const { session, user } = result.data;
  registerSecret(session.access_token);
  registerSecret(session.refresh_token);

  const adopted = await attempt.adopt({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    email: (user && user.email) || email,
    userId: (user && user.id) || null,
    signedInAt: new Date().toISOString(),
  });
  if (!adopted || adopted.applied !== true) {
    throw new RunError(
      CODES.SIGN_IN_FAILED,
      `the session was not adopted (${(adopted && adopted.reason) || 'unknown'})`,
      EXIT.AUTH,
    );
  }
  return { userId: (user && user.id) || null, email: (user && user.email) || email };
}

// ---------------------------------------------------------------------------
// Acceptance
// ---------------------------------------------------------------------------

// `judge` and `halfOutcome` are the shared module's, re-exported below so this
// harness's own tests and the app's finalization gate exercise the SAME code.

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(argv) {
  const args = parseArgs(argv);
  const userDataDir = path.resolve(args.userData);

  try {
    fs.mkdirSync(userDataDir, { recursive: true });
  } catch (error) {
    throw new RunError(CODES.IO_FAILED, `could not create ${userDataDir}: ${error.message}`, EXIT.IO);
  }

  const config = resolveConfig();
  const password = readPassword();

  const safeStorage = makeEphemeralSafeStorage();
  const secretStore = createSecretStore({ safeStorage, userDataDir });
  const deviceKeyStore = createDeviceKeyStore({ safeStorage, userDataDir });
  const settingsStore = makeFileSettingsStore(userDataDir);

  // ONE cloud session, exactly as the app now has (R7). The orchestrator and the
  // sync driver below both read their token through it.
  const cloudSession = createCloudSession({ secretStore, describeConfig: () => config });
  const getAccessToken = makeAccessTokenSupplier(cloudSession, { secretStore });

  note('step 1/5 — signing in (the password is read from the 0600 file and never echoed)');
  const subject = await signIn({ cloudSession, email: args.email, password });
  note(`step 1/5 — signed in as ${subject.email}`);

  const orchestrator = createIdentityOrchestrator({
    secretStore,
    settingsStore,
    deviceKeyStore,
    cloudSession,
    describeConfig: () => config,
    getAccessToken,
    appVersion: (() => {
      try { return require('../../package.json').version || null; } catch (_) { return null; }
    })(),
  });

  note('step 2/5 — establishing the cloud identity (discover → bootstrap if needed → enrol → designate → persist)');
  let established;
  try {
    established = await orchestrator.establishIdentity({
      orgId: args.orgId,
      orgName: args.orgName,
      deviceLabel: args.deviceLabel,
      // The legacy sweep is held back until runOnce() proves the identity green
      // (R6). It runs at step 5, gated on the acceptance verdict.
      migrateLegacy: false,
    });
  } catch (error) {
    throw new RunError(
      CODES.IDENTITY_REFUSED,
      `identity establishment was refused (${(error && error.code) || 'unknown'}): ${redact((error && error.message) || String(error))}`,
      EXIT.IDENTITY,
    );
  }
  note(`step 2/5 — ${established.reason}; org=${established.identity.orgId} writer=${established.device ? established.device.isWriter : 'n/a'}`);

  // THE WIRING, through the app's own pure derivation over the app's own three
  // sources. Nothing here re-derives anything.
  const wiring = resolveSyncWiring({
    settings: settingsStore.loadSettings(),
    session: identityStore.readIdentity(secretStore),
    identity: deviceKeyStore.getIdentity(),
  });
  const role = resolveDeviceRole(wiring);
  note(`step 3/5 — wiring resolved: role=${role.role} (${role.reason})`);

  let db = null;
  let summary = null;
  try {
    db = bootstrap(path.join(userDataDir, 'analytics.db'));

    if (args.seedObservation) {
      // A writer with an EMPTY OUTBOX acks nothing, and "acked 0" is
      // indistinguishable from a broken identity — the silent-pass trap again,
      // one level down. One local observation gives the push half something
      // honest to complete.
      //
      // The fixture is the two-instance harness's OWN marker scaffolding,
      // reused rather than re-invented: `marker.cjs` is the single derivation
      // both the runner and the convergence verifier already share, its rows are
      // greppable and attributable, and a second fixture shape would be a second
      // opinion about what this harness writes. The account seed below is the
      // same three statements `run-instance.cjs` performs for the same reason —
      // a blank userData dir has no accounts, and a pulled row can only land if
      // the device can re-derive `subject_id` from `subject_ref` against its own.
      const accountId = markerAccountId(args.marker, 'A');
      const stamp = new Date().toISOString();
      db.prepare(
        'INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 0, ?, ?)',
      ).run(accountId, `In-app identity acceptance (${args.marker})`, stamp, stamp);
      db.prepare(
        'INSERT OR IGNORE INTO account_platforms '
        + '(account_id, platform_key, base_platform, enabled, username, created_at, updated_at) '
        + 'VALUES (?, ?, ?, 1, ?, ?, ?)',
      ).run(accountId, SLOT_BY_ROLE.A, 'instagram', markerHandle(args.marker), stamp, stamp);

      const accepted = acceptObservation(markerDraft(args.marker, 'A', wiring.orgId), {
        db,
        receivedAt: stamp,
      });
      note(`step 4/5 — seeded observation ${accepted.observation_id} (${accepted.disposition}) so the push half has work`);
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
    note('step 4/5 — running one cycle');
    summary = await driver.runOnce();
  } catch (error) {
    throw new RunError(
      CODES.ACCEPTANCE_FAILED,
      `the cycle could not run: ${redact((error && error.message) || String(error))}`,
      EXIT.FAILED,
    );
  } finally {
    if (db) { try { closeDatabase(); } catch (_) { /* best-effort */ } }
  }

  const verdict = judge(summary);

  // R6: the legacy pairing entry is deleted ONLY once the run is green — the
  // verifier is the acceptance verdict itself, not a local guess.
  let legacy = { legacyPresent: false, legacyDeleted: false, verified: null, reason: 'not-attempted' };
  if (verdict.green) {
    note('step 5/5 — the run is green; sweeping the legacy pairing entry');
    // THE RUN ITSELF is the evidence, not this harness's opinion of it. A
    // `verify: () => true` callback would let a caller assert green rather than
    // demonstrate it, which is the hole this argument closes.
    //
    // It is passed as an OUTCOME RECORD built by the app's own recorder (terra
    // r2), bound to the wiring this cycle actually ran under — the same shape
    // and the same binding the main process records for `v2:sync:runOnce`, so
    // the harness cannot pass a gate the app would refuse or vice versa.
    legacy = await orchestrator.finalizeLegacyMigration({
      syncOutcome: recordSyncOutcome({ summary, wiring }),
    });
  }

  const report = {
    ok: verdict.green,
    expectRed: args.expectRed,
    userDataDir,
    org: { orgId: wiring.orgId, reason: established.reason },
    device: {
      deviceId: wiring.deviceId,
      installId: wiring.installId,
      adminWriterDeviceId: wiring.adminWriterDeviceId,
      deviceRowId: established.identity.deviceRowId,
      role: role.role,
      roleReason: role.reason,
    },
    run: {
      role: summary.role,
      push: verdict.push,
      pull: verdict.pull,
      startedAt: summary.startedAt,
      finishedAt: summary.finishedAt,
    },
    legacy,
    reasons: verdict.reasons,
  };

  process.stdout.write(`${redact(JSON.stringify(report, null, args.json ? 2 : 0))}\n`);

  // `--expect-red` INVERTS the verdict. That is how mutant (a) is proven: a run
  // with no identity must make this script fail, and a script that cannot fail
  // is not an acceptance.
  if (args.expectRed) {
    if (verdict.green) {
      note('EXPECTED RED, GOT GREEN — the acceptance assertions do not actually detect this mutant');
      return EXIT.FAILED;
    }
    note(`expected red, got red: ${verdict.reasons.join('; ')}`);
    return EXIT.OK;
  }

  if (!verdict.green) {
    for (const reason of verdict.reasons) note(`ACCEPTANCE FAILED: ${reason}`);
    return EXIT.FAILED;
  }
  note('ACCEPTED — a sync half genuinely completed against the real org');
  return EXIT.OK;
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      if (error instanceof RunError) {
        note(`${error.code}: ${redact(error.message)}`);
        process.exitCode = error.exitCode;
        return;
      }
      note(`E_INAPP_UNEXPECTED: ${redact((error && error.stack) || String(error))}`);
      process.exitCode = EXIT.IO;
    });
}

module.exports = {
  CODES,
  EXIT,
  DISQUALIFYING_SKIPS,
  parseArgs,
  judge,
  halfOutcome,
  makeEphemeralSafeStorage,
  makeFileSettingsStore,
};
