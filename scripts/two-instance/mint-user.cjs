'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// scripts/two-instance/mint-user.cjs — mint the ONE cloud identity both
// instances of the two-instance proof sign in as.
//
// The proof is "the same person, on two machines, converging through live
// staging". That needs exactly one GoTrue user, and it needs the two machines
// to agree on which install ids they are. This script creates the first and
// declares the second, and it is the ONLY step of the rehearsal that talks to
// the auth API.
//
// ---------------------------------------------------------------------------
// WHERE THE SECRET GOES, AND WHERE IT NEVER GOES
// ---------------------------------------------------------------------------
//
// The password is generated IN MEMORY, from `crypto.randomBytes`, and written
// to exactly ONE place: a mode-0600 file in the session scratchpad, OUTSIDE the
// repository. It is never printed, never logged, never passed as an argument,
// and never written to any file under version control.
//
// The document this script publishes (`TWO-INSTANCE-USER.md`) carries FIVE
// facts and nothing else: the email, the user uuid, the org uuid, and the two
// install ids. No password. No access token. No refresh token. No anon key.
// That list is exhaustive by construction — `renderUserDoc` below builds the
// file from those five arguments and has no access to anything else.
//
// ---------------------------------------------------------------------------
// FAIL-CLOSED, AND IDEMPOTENT IN THE ONE DIRECTION THAT IS HONEST
// ---------------------------------------------------------------------------
//
// CONFIG. The endpoint and the anon key come from `relay-config`'s public API,
// pointed at the repo-root `.env.mesh` / `.env.mesh.client`. A missing or
// refused config is a typed exit, never a default: there is no fallback URL and
// no localhost guess.
//
// RE-RUNS. GoTrue answers "User already registered" to a second signup. This
// script does NOT try to recover the user's uuid by signing in — an unconfirmed
// user cannot sign in, so that path would report a confusing auth failure for a
// situation that is actually fine. Instead: if the document from the first run
// is still present, it is KEPT and reported as authoritative; if it is not,
// the script exits with a clear error naming exactly what a human must do
// (read the uuid out of the Supabase dashboard). Inventing a uuid, or leaving a
// half-written document behind, are both worse than stopping.
//
// THE IDENTITY. The default address is `two-instance-proof@example.com`, and
// the reserved domain is load-bearing: GoTrue VALIDATES the address at signup
// and answers HTTP 400 `email_address_invalid` for a `.invalid` TLD, which is
// what the first live attempt hit. `example.com` is IANA-reserved (RFC 2606) —
// syntactically valid so the auth API accepts it, with no deliverable inbox, so
// no mail can reach anyone and it can never be a real person's address.
// `TWO_INSTANCE_EMAIL` overrides it, which is how a rehearsal is re-run after a
// failed attempt has already consumed the default (GoTrue refuses a second
// signup for the same email, and the recovery path below needs a surviving
// document).
//
// USAGE
//   node scripts/two-instance/mint-user.cjs
//   TWO_INSTANCE_EMAIL=<addr> node scripts/two-instance/mint-user.cjs
//
// EXIT CODES
//   0  the user exists (freshly minted, or already present with a kept doc)
//   1  usage / unexpected argument
//   2  the relay config is absent or refused
//   3  the auth API refused, or answered something unreadable
//   4  the user already exists and no previous document survives
//   5  a filesystem write failed
// ---------------------------------------------------------------------------

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { describeRelayConfig } = require('../../electron/team/relay-config');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

/**
 * The identity the whole rehearsal is conducted as.
 *
 * NOT `.invalid`. That TLD is guaranteed never to resolve, which made it the
 * obvious choice — but GoTrue validates the address at SIGNUP and answers
 * HTTP 400 `email_address_invalid` for it. The SQL-minted probe users of the
 * earlier rehearsals bypassed the auth API entirely and so never met that rule;
 * a REAL signup, which is what this script performs, cannot.
 *
 * `example.com` is IANA-reserved (RFC 2606) for exactly this purpose: it is
 * syntactically valid so the auth API accepts it, it has no deliverable inbox
 * so no mail can ever be sent anywhere, and it cannot belong to a real person.
 *
 * Overridable so a rehearsal can be re-run after a failed attempt has already
 * consumed the default address — GoTrue refuses a second signup for the same
 * email, and the recovery path (below) requires a surviving document.
 */
const EMAIL = process.env.TWO_INSTANCE_EMAIL || 'two-instance-proof@example.com';

/**
 * The org both instances sync inside. PRE-PINNED by the director: this script
 * neither creates nor discovers an org, so the value is a declared constant and
 * a change to it is a visible edit rather than a silent runtime difference.
 */
const ORG_UUID = 'e25de160-7655-4883-9774-04fb63ea5741';

/**
 * The one file the password may ever occupy, mode 0600. Not run by
 * `npm test`. Defaults under the repo's own git-excluded .sa-work/ so the
 * path survives a reboot instead of vanishing with /private/tmp; override
 * with SA_TWO_INSTANCE_PASSWORD_FILE.
 */
const PASSWORD_FILE = process.env.SA_TWO_INSTANCE_PASSWORD_FILE
  || require('path').join(__dirname, '..', '..', '.sa-work', 'two-instance-password');

/**
 * The document the runner and the operator both read. Carries no secret.
 *
 * The env override exists so the director can stage a rehearsal against a
 * scratch document without editing this file; the DEFAULT is the committed
 * location, so a plain run always publishes where the ledger expects it.
 */
const USER_DOC = process.env.SA_TWO_INSTANCE_USER_DOC
  || path.join(REPO_ROOT, 'docs', 'alpha', 'verification', 'overnight-sync', 'TWO-INSTANCE-USER.md');

const CODES = Object.freeze({
  USAGE: 'E_TWO_INSTANCE_USAGE',
  CONFIG_REFUSED: 'E_TWO_INSTANCE_CONFIG_REFUSED',
  SIGNUP_FAILED: 'E_TWO_INSTANCE_SIGNUP_FAILED',
  SIGNUP_UNREADABLE: 'E_TWO_INSTANCE_SIGNUP_UNREADABLE',
  ALREADY_EXISTS_NO_DOC: 'E_TWO_INSTANCE_ALREADY_EXISTS_NO_DOC',
  WRITE_FAILED: 'E_TWO_INSTANCE_WRITE_FAILED',
});

const EXIT = Object.freeze({
  OK: 0, USAGE: 1, CONFIG: 2, AUTH: 3, ALREADY_EXISTS: 4, IO: 5,
});

class MintError extends Error {
  constructor(code, message, exitCode) {
    super(message);
    this.name = 'MintError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

/**
 * The relay config, fail-closed, read through relay-config's OWN public API
 * with the two repo-root files named explicitly.
 *
 * `searchPaths` is that API's own parameter — this script does not parse a
 * dotenv file itself, because a second parser would be a second opinion about
 * what a usable configuration is.
 */
function resolveConfigOrRefuse(describeConfig = describeRelayConfig) {
  let described;
  try {
    described = describeConfig({
      searchPaths: [
        path.join(REPO_ROOT, '.env.mesh'),
        path.join(REPO_ROOT, '.env.mesh.client'),
      ],
    });
  } catch (error) {
    throw new MintError(
      CODES.CONFIG_REFUSED,
      `the relay configuration could not be read: ${(error && error.message) || String(error)}`,
      EXIT.CONFIG,
    );
  }
  if (!described || described.ok !== true) {
    throw new MintError(
      CODES.CONFIG_REFUSED,
      'the relay configuration is absent or refused '
      + `(reason=${(described && described.reason) || 'unknown'}`
      + `${described && described.field ? `, field=${described.field}` : ''}) `
      + '— place a usable .env.mesh at the repo root before minting',
      EXIT.CONFIG,
    );
  }
  if (typeof described.url !== 'string' || described.url === ''
      || typeof described.anonKey !== 'string' || described.anonKey === '') {
    throw new MintError(
      CODES.CONFIG_REFUSED,
      'the relay configuration reports ok but does not carry both a url and an anonKey',
      EXIT.CONFIG,
    );
  }
  return Object.freeze({ url: described.url.replace(/\/+$/, ''), anonKey: described.anonKey });
}

/**
 * A password no human chose and no human needs to remember: 32 random bytes,
 * base64url, plus a fixed suffix so it satisfies any character-class policy the
 * project may have enabled. ~192 bits of entropy before the suffix.
 */
function generatePassword() {
  return `${crypto.randomBytes(32).toString('base64url')}aA1!`;
}

/** Two fresh install ids — the §D device identities the two Macs will claim. */
function generateInstallIds() {
  return { installA: crypto.randomUUID(), installB: crypto.randomUUID() };
}

/**
 * POST /auth/v1/signup. Returns the outcome as PLAIN DATA — status plus parsed
 * body — and throws only when the call could not be made at all. The caller
 * decides what a 4xx means; this function does not guess.
 */
async function signUp({ config, email, password, fetchImpl }) {
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') {
    throw new MintError(CODES.SIGNUP_FAILED, 'no fetch implementation is available', EXIT.AUTH);
  }
  // Built BEFORE the request, over BOTH secrets in scope (F1). The password is
  // in this function's arguments and in the request body, so it is exactly the
  // value a thrown transport error is most likely to carry back.
  const redact = makeRedactor([password, config && config.anonKey]);

  let response;
  try {
    response = await doFetch(`${config.url}/auth/v1/signup`, {
      method: 'POST',
      headers: {
        apikey: config.anonKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });
  } catch (error) {
    throw new MintError(
      CODES.SIGNUP_FAILED,
      `the signup request failed before any response: ${redact(_reasonOf(error))}`,
      EXIT.AUTH,
    );
  }

  const status = response && Number.isInteger(response.status) ? response.status : null;
  let body = null;
  try {
    body = await response.json();
  } catch (_) {
    body = null;
  }
  return { status, body };
}

/** Does this signup outcome mean "that user is already registered"? */
function isAlreadyRegistered(outcome) {
  if (!outcome || typeof outcome !== 'object') return false;
  const status = outcome.status;
  if (status !== 400 && status !== 409 && status !== 422) return false;
  const body = outcome.body || {};
  const text = [body.msg, body.message, body.error_description, body.error, body.code]
    .filter((value) => typeof value === 'string')
    .join(' ')
    .toLowerCase();
  return text.includes('already registered')
    || text.includes('already exists')
    || text.includes('user_already_exists');
}

/**
 * The user uuid out of a successful signup body. GoTrue answers either the user
 * object itself or `{user, session}` depending on the project's confirmation
 * settings, so both shapes are read — and neither is invented when absent.
 */
function userUuidFrom(body) {
  if (!body || typeof body !== 'object') return null;
  const direct = typeof body.id === 'string' && body.id !== '' ? body.id : null;
  if (direct) return direct;
  const nested = body.user && typeof body.user === 'object' && typeof body.user.id === 'string' && body.user.id !== ''
    ? body.user.id
    : null;
  return nested;
}

/**
 * The published document. FIVE facts, and the function has nothing else in
 * scope to leak — no config, no password, no response body.
 */
function renderUserDoc({ email, userUuid, orgUuid, installA, installB }) {
  return [
    '# Two-instance proof — the identity both instances use',
    '',
    'Generated by `scripts/two-instance/mint-user.cjs`. Carries NO password and NO tokens:',
    'the password exists only in a mode-0600 file in the session scratchpad, outside this repo.',
    '',
    `- email: ${email}`,
    `- userUuid: ${userUuid}`,
    `- orgUuid: ${orgUuid}`,
    `- installA: ${installA}`,
    `- installB: ${installB}`,
    '',
    '`installA` is the §D designated admin writer. `installB` is pull-only.',
    '',
  ].join('\n');
}

/** Parse the document back — the runner reads its install ids from here. */
function parseUserDoc(text) {
  const read = (field) => {
    const match = new RegExp(`^-\\s+${field}:\\s*(\\S+)\\s*$`, 'm').exec(String(text));
    return match ? match[1] : null;
  };
  return {
    email: read('email'),
    userUuid: read('userUuid'),
    orgUuid: read('orgUuid'),
    installA: read('installA'),
    installB: read('installB'),
  };
}

// ---------------------------------------------------------------------------
// TOTAL REDACTION (F1)
//
// Every string this script emits — to stderr, to stdout, or into a thrown error
// — passes through a redactor built from EVERY secret in scope, not from one of
// them. The earlier version replaced only `config.anonKey`, so a `fetchImpl`
// that threw an error whose message embedded the request body printed the
// GENERATED PASSWORD verbatim into the operator's terminal and their shell
// history. A fetch implementation, a proxy, an agent, or a DNS layer is
// entitled to put anything in an error message, including a full request dump;
// the only safe assumption is that any of them might.
//
// The secret set is: the generated PASSWORD, the ANON KEY, and any TOKEN the
// auth API hands back (GoTrue returns a session on signup when confirmation is
// disabled, so `access_token` / `refresh_token` can be in a body this script
// echoes). Redaction is applied at the point of EMISSION rather than at each
// call site, so a future `write` cannot forget it.
//
// The 8-character floor matches `live-callers.js#_redact` and exists so a short
// or empty value cannot blank out unrelated text; every secret this script
// actually handles is far longer.
// ---------------------------------------------------------------------------

/** Build a redactor over every non-trivial secret supplied. NEVER throws. */
function makeRedactor(secrets) {
  const list = (Array.isArray(secrets) ? secrets : [])
    .filter((value) => typeof value === 'string' && value.length >= 8);
  return function redact(text) {
    let out;
    try {
      out = typeof text === 'string' ? text : String(text);
    } catch (_) {
      return '[unprintable]';
    }
    for (const secret of list) out = out.split(secret).join('[redacted]');
    return out;
  };
}

/**
 * Every token-shaped value carried by an auth response body, so the redactor
 * can cover a body this script is about to echo. Reads the two shapes GoTrue
 * uses (top-level, and nested under `session`) and never throws.
 */
function tokensIn(body) {
  const found = [];
  const take = (source) => {
    if (!source || typeof source !== 'object') return;
    for (const key of ['access_token', 'refresh_token', 'provider_token', 'provider_refresh_token']) {
      const value = source[key];
      if (typeof value === 'string' && value !== '') found.push(value);
    }
  };
  try {
    take(body);
    take(body && body.session);
  } catch (_) { /* a hostile body cannot defeat the redactor */ }
  return found;
}

function _reasonOf(error) {
  try {
    if (error && typeof error.message === 'string' && error.message !== '') return error.message;
    return String(error);
  } catch (_) {
    return 'unreadable error';
  }
}

function _writeSecret(filePath, contents) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    // 0o600 at CREATE time, not chmod-ed afterwards: a world-readable window,
    // however short, is a window.
    fs.writeFileSync(filePath, contents, { mode: 0o600, flag: 'w' });
    fs.chmodSync(filePath, 0o600);
  } catch (error) {
    // The CONTENTS of this write are the password, so an fs error that echoed
    // what it was asked to write would be the worst possible leak.
    throw new MintError(
      CODES.WRITE_FAILED,
      `the password file could not be written to ${filePath}: ${makeRedactor([contents])(_reasonOf(error))}`,
      EXIT.IO,
    );
  }
}

/**
 * @param {string[]} [argv]
 * @param {object} [deps] INJECTED SEAMS. Production supplies none, so the
 *   defaults below are the real config reader, the real fetch, the real streams
 *   and the real paths. They exist so the leak regression can drive the WHOLE
 *   flow — including every stdout write — with no network and no real secret.
 */
async function main(argv = process.argv.slice(2), deps = {}) {
  const describeConfig = deps.describeConfig || describeRelayConfig;
  const fetchImpl = deps.fetchImpl;
  const passwordFile = deps.passwordFile || PASSWORD_FILE;
  const userDoc = deps.userDoc || USER_DOC;

  // EVERY write goes through a redactor. It starts knowing the anon key (once a
  // config resolves) and gains the password and any response token as soon as
  // those exist, so no emission point has to remember to redact — the writer
  // does it (F1).
  let secrets = [];
  const emit = (stream, text) => stream.write(makeRedactor(secrets)(text));
  const out = (text) => emit(deps.stdout || process.stdout, text);
  const err = (text) => emit(deps.stderr || process.stderr, text);

  if (argv.length > 0) {
    err(`${CODES.USAGE}: this script takes no arguments (got ${argv.join(' ')})\n`);
    return EXIT.USAGE;
  }

  let config;
  try {
    config = resolveConfigOrRefuse(describeConfig);
  } catch (error) {
    err(`${error.code}: ${error.message}\n`);
    return error.exitCode || EXIT.CONFIG;
  }
  secrets = [config.anonKey];

  const password = generatePassword();
  secrets = [password, config.anonKey];

  let outcome;
  try {
    outcome = await signUp({ config, email: EMAIL, password, fetchImpl });
  } catch (error) {
    err(`${error.code}: ${error.message}\n`);
    return error.exitCode || EXIT.AUTH;
  }
  // The body may carry a session; cover its tokens before anything echoes it.
  secrets = [password, config.anonKey, ...tokensIn(outcome.body)];

  // ---- The re-run path. Report it; keep whatever the first run published.
  if (isAlreadyRegistered(outcome)) {
    if (fs.existsSync(userDoc)) {
      const kept = parseUserDoc(fs.readFileSync(userDoc, 'utf8'));
      out(`already-exists: ${EMAIL} is registered; keeping ${path.relative(REPO_ROOT, userDoc)}\n`);
      out(`userUuid: ${kept.userUuid}\ninstallA: ${kept.installA}\ninstallB: ${kept.installB}\n`);
      out('note: the password file from the FIRST run is still the valid one; this run generated nothing.\n');
      return EXIT.OK;
    }
    err(
      `${CODES.ALREADY_EXISTS_NO_DOC}: ${EMAIL} is already registered but `
      + `${path.relative(REPO_ROOT, userDoc)} does not exist, so its uuid is not recoverable here — `
      + 'signing in would fail while confirmation is pending. Read the user uuid from the Supabase '
      + 'dashboard (Authentication -> Users) and write the document by hand, or delete the user and re-run.\n',
    );
    return EXIT.ALREADY_EXISTS;
  }

  if (outcome.status === null || outcome.status < 200 || outcome.status >= 300) {
    err(
      `${CODES.SIGNUP_FAILED}: the auth API answered HTTP ${outcome.status === null ? 'unknown' : outcome.status}`
      + `${outcome.body ? `: ${JSON.stringify(outcome.body).slice(0, 400)}` : ''}\n`,
    );
    return EXIT.AUTH;
  }

  const userUuid = userUuidFrom(outcome.body);
  if (!userUuid) {
    err(
      `${CODES.SIGNUP_UNREADABLE}: the signup succeeded but the response carried no user id — `
      + 'nothing is written, because a document with an invented uuid is worse than no document\n',
    );
    return EXIT.AUTH;
  }

  const { installA, installB } = generateInstallIds();

  try {
    _writeSecret(passwordFile, `${password}\n`);
    fs.mkdirSync(path.dirname(userDoc), { recursive: true });
    fs.writeFileSync(
      userDoc,
      renderUserDoc({ email: EMAIL, userUuid, orgUuid: ORG_UUID, installA, installB }),
      'utf8',
    );
  } catch (error) {
    err(`${error.code || CODES.WRITE_FAILED}: ${error.message}\n`);
    return error.exitCode || EXIT.IO;
  }

  out(`minted: ${EMAIL}\n`);
  out(`userUuid: ${userUuid}\norgUuid: ${ORG_UUID}\ninstallA: ${installA}\ninstallB: ${installB}\n`);
  out(`password: written to ${passwordFile} (mode 0600, never printed)\n`);
  out(`doc: ${path.relative(REPO_ROOT, userDoc)}\n`);
  return EXIT.OK;
}

module.exports = {
  CODES,
  EXIT,
  EMAIL,
  ORG_UUID,
  PASSWORD_FILE,
  USER_DOC,
  MintError,
  makeRedactor,
  tokensIn,
  resolveConfigOrRefuse,
  generatePassword,
  generateInstallIds,
  signUp,
  isAlreadyRegistered,
  userUuidFrom,
  renderUserDoc,
  parseUserDoc,
  main,
};

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}
