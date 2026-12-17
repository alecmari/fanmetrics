'use strict';

// Loads the Supabase relay connection config for the Team & Devices mesh.
// Resolution order: process.env → the gitignored repo-root .env.mesh (dev / the
// two-Mac test running from source) → the packaged Resources/.env.mesh.
//
// FAIL LOUDLY (Stage 1.2 steps 1-3, INTERNAL-IMPLEMENTATION-BREAKDOWN-v1.3.md
// :441-444). The loader used to collapse "no config", "REPLACE_ME placeholder",
// "malformed URL/key" and "points at a deleted Supabase project" into a single
// undifferentiated `null`, which the controller then reported to the user as
// "the relay is currently unreachable" — a false statement whenever the cause is
// configuration. describeRelayConfig() returns a TYPED result naming the real
// reason so the controller can raise an E_TEAM_CONFIG_* error instead.
//
// The loader itself still NEVER throws: unconfigured is a resting state, and the
// loud failure happens at the moment a user asks for a team action.
// loadRelayConfig() is kept as the thin back-compat wrapper ({url,anonKey}|null).
//
// SECURITY: only the publishable/anon key is loaded here (client-safe). The
// service secret + DB string in .env.mesh are SERVER-ONLY and never read by the
// client/renderer — SUPABASE_SECRET_KEY is not in any lookup below. The
// client-safe slot is validated by ALLOW-list (`_anonKeyFault`): only a
// well-formed `sb_publishable_…` key or a STRUCTURALLY SIGNED anon-role JWT
// bound to the URL's own project is accepted, so a service-role secret, a
// borrowed `authenticated` user token, an unsigned `alg:none` token, another
// project's key, or an arbitrary string is rejected as malformed rather than
// used — see CLIENT-KEY POLICY below. The URL is validated by shape too
// (`_describeRelayUrl`) — see URL POLICY below.

const fs = require('fs');
const path = require('path');

// Discriminated reasons. `ok` is the only configured state.
const RELAY_CONFIG_REASONS = Object.freeze({
  OK: 'ok',
  MISSING: 'missing',
  PLACEHOLDER: 'placeholder',
  MALFORMED: 'malformed',
  RETIRED_PROJECT: 'retired_project',
});

// Supabase project refs that are known-dead. `abcdefghijklmnopqrst` was deleted
// upstream — its hostname no longer resolves (docs/team-platform/SPIKE-RESULTS.md
// :111-113, restated in docs/alpha/INTERNAL-OPERATIONAL-PLAN.md:169). Shipping a
// build that still points at it is a configuration defect, NOT an outage, so it
// must be reported as one even when the URL and key are otherwise well-formed.
//
// Matched EXACTLY against the project ref extracted from the hostname — never as
// a substring of the raw URL. A substring scan mislabels
// `https://abcdefghijklmnopqrst-evil.supabase.co` (a DIFFERENT project) and
// `https://ok.supabase.co/?note=abcdefghijklmnopqrst` (a fine project with the
// dead ref in a query string) as "the deleted project", which sends the operator
// hunting the wrong fault.
const RETIRED_PROJECT_REFS = Object.freeze(['abcdefghijklmnopqrst']);

// URL POLICY — strict Supabase-hosted (round-1 review F3 decision, 2026-08-01).
//
// Every relay URL this product has ever configured is a Supabase-hosted project
// origin: `https://<ref>.supabase.co` (docs/handoffs/TEAM-MESH-SUPABASE-RUNBOOK.md
// :10, docs/handoffs/KICKOFF-MESH-UPDATER-SURGE.md:129, docs/team-platform/
// SPIKE-RESULTS.md). Nothing in electron/**, scripts/** or the .env.mesh shape
// supports a self-hosted or custom-domain relay: the only consumer is
// `createClient(url, anonKey)` against a hosted project, and the retired-project
// denylist is itself ref-based, which is only well-defined for *.supabase.co. So
// the shape is PINNED rather than merely cleaned. If a self-hosted or
// custom-domain relay is ever adopted, this is the one function to relax.
//
// The one exception is the pre-existing loopback allowance, kept verbatim in
// behavior: the local `supabase start` stack serves http://127.0.0.1:<port>, and
// this repo carries supabase/migrations + supabase/functions, so local dev is a
// real path. A loopback origin has no project ref, so no retired-ref check
// applies to it (there is no ref to match).
const SUPABASE_HOST_SUFFIX = '.supabase.co';
// Supabase project refs are 20 lowercase alphanumerics. Both refs this repo has
// ever held (the retired one below, and the current staging project) conform.
const PROJECT_REF_RE = /^[a-z0-9]{20}$/;
const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

const PLACEHOLDER_VALUE = 'REPLACE_ME';

// Env var names read for the client-safe pair. SUPABASE_SECRET_KEY is
// deliberately absent and must stay absent (Stage 1.2 step 2).
const URL_KEYS = Object.freeze(['SUPABASE_URL', 'MESH_SUPABASE_URL']);
const ANON_KEYS = Object.freeze(['SUPABASE_ANON_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'MESH_SUPABASE_ANON_KEY']);
// The explicit project-reference binding declaration (C-6-F8). See PROJECT-REF
// BINDING DECLARATION below for why a third variable exists at all.
const PROJECT_REF_KEYS = Object.freeze(['SUPABASE_PROJECT_REF', 'MESH_SUPABASE_PROJECT_REF']);

function _parseEnvFile(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function _pick(bag, names) {
  if (!bag) return null;
  for (const name of names) {
    const val = bag[name];
    if (typeof val === 'string' && val.trim() !== '') return val.trim();
  }
  return null;
}

function _defaultCandidates(envFilePath) {
  return [
    envFilePath,
    path.resolve(__dirname, '..', '..', '.env.mesh'),
    path.resolve(process.cwd(), '.env.mesh'),
    // Packaged app: a client-safe .env.mesh (URL + anon key only) shipped via
    // electron-builder extraResources lands in Contents/Resources. In dev,
    // process.resourcesPath points at Electron's own resources (no file there),
    // so this candidate harmlessly resolves to nothing.
    (process.resourcesPath ? path.join(process.resourcesPath, '.env.mesh') : null),
  ].filter(Boolean);
}

// ── CLIENT-KEY POLICY (round-2 review F1) ───────────────────────────────────
//
// Supabase documents exactly two client-safe key formats for the anon slot, and
// this allow-list admits those two and nothing else
// (https://supabase.com/docs/guides/api/api-keys — "Publishable key" `sb_publishable_…`,
// and the LEGACY "anon key", which is a signed JWT carrying `"role": "anon"`;
// the secret/`service_role` counterparts are server-only and are named there as
// the thing never to ship in a client).
//
// Round 1 replaced a deny-list with an allow-list but left the allow-list loose
// in three ways, each of which admits a value that cannot possibly work and will
// therefore fail LATER, at the relay, as an unexplained auth error:
//
//   1. `sb_publishable_` was matched by prefix only, so the empty-suffix
//      `sb_publishable_` and the one-character `sb_publishable_x` passed;
//   2. any dot-free string of 8+ characters passed as a "legacy opaque anon
//      key" — but Supabase has never issued an opaque anon key. Legacy anon keys
//      ARE JWTs. That arm admitted arbitrary junk (`totally-not-a-key`) and is
//      removed outright;
//   3. a JWT was accepted on its `role` claim alone, so `alg: "none"` and
//      non-base64url garbage segments passed as long as the middle segment
//      happened to decode.
//
// Round 2 fixed (1)-(3) but left the `alg` allow-set at "every algorithm any
// Supabase JWT might use" — HS/RS/PS/ES 256-512 plus EdDSA — and never looked at
// the signature segment at all. Round 3 (F1) showed what that admits: an `EdDSA`
// header over five bytes of garbage base64url passed as a legacy anon key. So
// the arm is now narrowed to what Supabase ACTUALLY issues for the anon slot —
// see LEGACY_ANON_ALG below.
//
// A JWT must be STRUCTURALLY signed — three non-empty base64url segments, a
// decodable header naming exactly HS256, and a signature segment of exactly the
// length an HMAC-SHA256 MAC produces. The client cannot VERIFY the signature (it
// has no key, and does not need one), but "this is the right algorithm and the
// signature is the right size for it" is checkable, and a mismatch is proof the
// value is not a key Supabase issued.
//
// PROJECT-REF BINDING. Supabase's legacy anon/service JWTs carry a `ref` claim
// holding the project ref — the same ref that forms the `<ref>.supabase.co`
// hostname (visible in the anon key of every legacy project; it is what the
// dashboard's "JWT payload" panel shows next to `role` and `iss: "supabase"`).
// When the key carries one and it disagrees with the URL's ref, the pair is
// mismatched — a copy/paste across two projects — and no request will ever
// authenticate. That is a configuration defect, so it fails here and loudly.
// A key WITHOUT a `ref` claim (a hand-minted JWT, or a future format) is not
// rejected for its absence: absence is not evidence of mismatch.
const SB_PUBLISHABLE_PREFIX = 'sb_publishable_';
// The base after the prefix is base64url-ish and, in every key Supabase issues,
// far longer than this. 20 is a deliberately conservative floor: long enough to
// reject a truncated paste or a hand-typed stub, short enough that it cannot
// reject a real key.
const SB_PUBLISHABLE_BASE_RE = /^[A-Za-z0-9_-]{20,}$/;
const B64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

// ── the ONE algorithm a Supabase legacy ANON key is signed with ───────────────
//
// Round-3 review F1. The round-2 allow-set was drawn from "algorithms a Supabase
// JWT might carry", which is a different question from "algorithms Supabase signs
// an ANON API KEY with". The documented answer to the second question is one
// algorithm, and the evidence is explicit:
//
//   * <https://supabase.com/docs/guides/auth/signing-keys> — the legacy scheme is
//     "a single shared secret key to sign all JWTs. This includes the `anon` and
//     `service_role` keys", and "`anon` and `service_role` are not only API keys,
//     but are also valid JSON Web Tokens, signed by the legacy JWT secret". A
//     single SHARED SECRET is symmetric, i.e. HMAC; the only symmetric algorithm
//     in Supabase's own supported list (HS256, ES256, RS256, EdDSA — the last
//     marked "Coming soon") is HS256.
//   * The asymmetric algorithms in that list are for SIGNING KEYS, which sign
//     user access tokens. Migrating a project to an asymmetric signing key does
//     NOT re-issue the legacy anon/service_role API keys: they keep their
//     original legacy-secret signature ("Non-expired access tokens will remain to
//     be accepted"), and the forward path for an asymmetric project is the
//     publishable key, not a re-signed JWT.
//   * <https://supabase.com/docs/guides/api/api-keys> — the CURRENT client-safe
//     format is `sb_publishable_…`, which is "no longer JWT-based" and is already
//     this module's other accepted arm. So an RS/PS/ES/EdDSA-signed *anon key*
//     is not a format Supabase has ever handed anyone, and no evidence for one
//     was found. If that ever changes, this constant is the one line to widen —
//     deliberately, with a citation, rather than pre-emptively.
//
// `none` is absent BY CONSTRUCTION rather than by a special case: an unsigned
// token is not a key.
const LEGACY_ANON_ALG = 'HS256';
// HMAC-SHA256 emits a 32-byte MAC. JWS serializes it as UNPADDED base64url, so
// the signature segment of a real legacy anon key is EXACTLY 43 characters —
// ceil(32 × 4 / 3) with the '=' padding stripped. This is exact, not a floor:
// the MAC length is fixed by the algorithm, so anything else (the reviewer's
// 5-byte "signature", a truncated paste, a padded re-encoding) is structurally
// not an HS256 signature.
const HS256_SIGNATURE_LENGTH = 43;

function _decodeB64urlJson(segment) {
  try {
    const parsed = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

// Read a JWT's (UNVERIFIED, base64url) header + payload. The client cannot
// verify a Supabase JWT and does not need to: a key that lies about its role or
// its algorithm in an unverifiable payload is still a key we must refuse,
// because every honest value it could claim instead is refusable too.
//
// Returns { jwtShaped, header, claims, signature }. `jwtShaped` is true for
// anything with exactly three dot-separated segments (so a near-miss is reported
// as a broken JWT rather than silently reconsidered as a publishable key).
// `signature` is the RAW third segment — its LENGTH is what the caller checks
// against the algorithm's MAC size (F1).
function _readJwtParts(key) {
  const parts = key.split('.');
  if (parts.length !== 3) return { jwtShaped: false, header: null, claims: null, signature: '' };
  if (!parts.every((part) => B64URL_SEGMENT_RE.test(part))) {
    // Empty or non-base64url segment — including a missing signature.
    return { jwtShaped: true, header: null, claims: null, signature: '' };
  }
  return {
    jwtShaped: true,
    header: _decodeB64urlJson(parts[0]),
    claims: _decodeB64urlJson(parts[1]),
    signature: parts[2],
  };
}

const KEY_NOT_CLIENT_SAFE = 'Team & Devices relay configuration is invalid: SUPABASE_ANON_KEY holds a server-only '
  + 'secret key. Only the publishable/anon key may be used in the client.';
const KEY_NOT_A_KEY = 'Team & Devices relay configuration is invalid: SUPABASE_ANON_KEY is not a usable client key. '
  + 'Use the project’s publishable key (sb_publishable_…) or its legacy anon JWT.';

// Returns a renderer-safe message, or null when the key is acceptable. NEVER
// interpolates the key, a claim value, or the project ref.
function _anonKeyFault(key, projectRef = null) {
  if (/^sb_secret_/i.test(key)) return KEY_NOT_CLIENT_SAFE;

  const { jwtShaped, header, claims, signature } = _readJwtParts(key);

  if (!jwtShaped) {
    // (a) the publishable key — the ONLY accepted non-JWT shape.
    if (!key.startsWith(SB_PUBLISHABLE_PREFIX)) return KEY_NOT_A_KEY;
    return SB_PUBLISHABLE_BASE_RE.test(key.slice(SB_PUBLISHABLE_PREFIX.length)) ? null : KEY_NOT_A_KEY;
  }

  // (b) the legacy anon JWT.
  if (!header || !claims) {
    return 'Team & Devices relay configuration is invalid: SUPABASE_ANON_KEY looks like a JWT but its header or '
      + 'payload cannot be decoded. Use the project’s publishable/anon key.';
  }
  const alg = typeof header.alg === 'string' ? header.alg : '';
  if (alg !== LEGACY_ANON_ALG) {
    return 'Team & Devices relay configuration is invalid: SUPABASE_ANON_KEY is a JWT that is not signed with '
      + 'HS256, the only algorithm Supabase signs a legacy anon key with, so it is not a key this project issued. '
      + 'Use the project’s publishable key (sb_publishable_…) or its legacy anon JWT.';
  }
  // The signature is not verifiable here, but its SIZE is fixed by the algorithm:
  // an HS256 MAC is 32 bytes → exactly 43 unpadded base64url characters. Five
  // bytes of garbage is not a short signature, it is not a signature (F1).
  if (signature.length !== HS256_SIGNATURE_LENGTH) {
    return 'Team & Devices relay configuration is invalid: SUPABASE_ANON_KEY is a JWT whose signature is not the '
      + 'size an HS256 signature must be, so it is truncated, re-encoded, or not a key this project issued. '
      + 'Copy the key again from the Supabase dashboard.';
  }
  if (claims.role === 'service_role') return KEY_NOT_CLIENT_SAFE;
  if (claims.role !== 'anon') {
    return 'Team & Devices relay configuration is invalid: SUPABASE_ANON_KEY is a JWT that does not carry the '
      + 'anon role, so it is not the project’s client-safe key. Use the publishable/anon key.';
  }
  if (projectRef && typeof claims.ref === 'string' && claims.ref !== '' && claims.ref.toLowerCase() !== projectRef) {
    return 'Team & Devices relay configuration is invalid: SUPABASE_ANON_KEY belongs to a different Supabase '
      + 'project than SUPABASE_URL. Take both values from the same project.';
  }
  return null;
}

// ── PROJECT-REF BINDING DECLARATION (C-6-F8) ────────────────────────────────
//
// THE GAP. The `ref`-claim check in `_anonKeyFault` binds a key to a project
// only for the LEGACY anon JWT, because only a JWT carries claims. The CURRENT
// client-safe format — `sb_publishable_…` — is opaque: it is
// "no longer JWT-based" (https://supabase.com/docs/guides/api/api-keys) and
// states nothing at all about which project issued it. So a publishable key
// paired with an arbitrary, syntactically-valid, WRONG project ref passed every
// check this module had: the URL was a clean origin, it was not on the retired
// denylist, and the key was a well-formed publishable key. Nothing was left to
// disagree with anything. The wrong project then surfaced on a user's machine as
// an unexplained auth failure — the deferred lie the whole C-6 family removes,
// and the last member of the class still open at b4622c51.
//
// WHY A DECLARATION, AND NOT SOMETHING CLEVERER. A publishable key cannot prove
// its own project, by construction: there is no claim, no checksum, and no
// embedded ref to read. The only local proof available is CORROBORATION — a
// second, INDEPENDENT statement of which project the config is for, made by the
// person who copied the key, checked against the ref the URL derives. No network
// call can be used to ask Supabase (build-time network access is forbidden, and
// a runtime probe would turn a configuration defect back into an "outage"), so
// corroboration is not merely the cheapest scheme, it is the only one that
// terminates locally. `SUPABASE_PROJECT_REF` is therefore a REQUIRED part of the
// client config contract, and it is defined as "the Project Reference ID of the
// project the KEY was copied from" — deriving it from SUPABASE_URL defeats it,
// which is why the operator instruction says so in as many words.
//
// FAIL CLOSED, IN ALL FOUR DIRECTIONS. Absent, blank, not ref-shaped, or
// disagreeing with the URL — every one of them means the binding is UNPROVEN,
// and an unproven binding is refused rather than assumed. Absence is treated as
// a fault and not as "nothing to check", which is the single line that turns the
// old fail-OPEN into a fail-CLOSED: a config that says nothing about its project
// is exactly the config the gap shipped.
//
// LOOPBACK. `http://127.0.0.1:<port>` (the local `supabase start` stack) has no
// project ref at all, so there is nothing to declare and nothing to match. A
// declaration there is a contradiction — it asserts a binding that cannot exist
// — and is refused too, in the same spirit: the module never holds a declaration
// it cannot check.
//
// This is the ONE place the rule lives. It is exported (like `_describeRelayUrl`
// and `_anonKeyFault` before it) so build/beforeBuild.js refuses to STAGE a
// binding this module would refuse to USE, instead of re-deciding the rule.
//
// Returns null when the binding is proven, else { reason, message }. The message
// is renderer-safe: it names ENV VAR NAMES only and NEVER interpolates the
// declared ref, the URL, or the key.
const BINDING_INSTRUCTION =
  'Open the Supabase dashboard for the project whose publishable key this config uses, copy its '
  + 'Project Reference ID, and set SUPABASE_PROJECT_REF to it. Take it from the dashboard, not from '
  + 'SUPABASE_URL — the declaration exists to be an independent statement of which project the KEY '
  + 'belongs to.';

function _projectBindingFault(declaredRef, urlProjectRef) {
  const declared = typeof declaredRef === 'string' ? declaredRef.trim() : '';

  if (typeof urlProjectRef !== 'string' || urlProjectRef === '') {
    // Loopback (or any origin with no ref). Nothing to declare.
    if (declared === '') return null;
    return {
      reason: RELAY_CONFIG_REASONS.MALFORMED,
      message: 'Team & Devices relay configuration is invalid: SUPABASE_PROJECT_REF declares a project, but '
        + 'SUPABASE_URL is a local development origin that has no project reference to bind it to. Remove '
        + 'SUPABASE_PROJECT_REF, or point SUPABASE_URL at the Supabase project.',
    };
  }

  if (declared === '') {
    return {
      reason: RELAY_CONFIG_REASONS.MISSING,
      message: 'Team & Devices is not configured: SUPABASE_PROJECT_REF is not set. A publishable key carries no '
        + 'project of its own, so the project it belongs to must be declared explicitly and is checked against '
        + `SUPABASE_URL. ${BINDING_INSTRUCTION}`,
    };
  }

  const ref = declared.toLowerCase();
  if (!PROJECT_REF_RE.test(ref)) {
    return {
      reason: RELAY_CONFIG_REASONS.MALFORMED,
      message: 'Team & Devices relay configuration is invalid: SUPABASE_PROJECT_REF is not a Supabase project '
        + `reference (expected 20 lowercase letters and digits). ${BINDING_INSTRUCTION}`,
    };
  }
  if (ref !== urlProjectRef) {
    return {
      reason: RELAY_CONFIG_REASONS.MALFORMED,
      message: 'Team & Devices relay configuration is invalid: SUPABASE_PROJECT_REF names a different Supabase '
        + 'project than SUPABASE_URL, so the publishable key and the URL cannot both be right. Take SUPABASE_URL, '
        + 'SUPABASE_ANON_KEY and SUPABASE_PROJECT_REF from the same project.',
    };
  }
  return null;
}

// Is this project ref one of the known-dead projects? EXACT (case-insensitive)
// match on the ref — never a substring test, and never against a whole URL.
//
// Exported and tested on its own because the URL policy above happens to hide
// the difference today: a valid ref is exactly 20 characters and so is the one
// denylist entry, so no URL that survives `_describeRelayUrl` can contain a
// retired ref as a proper substring. That makes the exact-vs-substring choice
// unobservable through describeRelayConfig() alone — which is precisely how a
// substring scan could be reintroduced unnoticed the moment either the URL
// policy or the denylist changes. The semantics get their own pinned surface.
function isRetiredProjectRef(candidate) {
  if (typeof candidate !== 'string' || candidate === '') return false;
  const ref = candidate.toLowerCase();
  return RETIRED_PROJECT_REFS.some((retired) => String(retired).toLowerCase() === ref);
}

// Does the RAW authority carry an explicit `:port`? (round-2 review F6)
//
// `parsed.port` is not the raw text: WHATWG URL normalizes a DEFAULT port away,
// so `https://<ref>.supabase.co:443` parses with `port === ''` and slipped past
// the "no port" rule — while the contract text, the error message, and the
// ledger all said ports were rejected. Two honest options: accept it and amend
// the contract, or reject it and keep the contract true.
//
// DECISION (2026-08-01): REJECT explicit ports, including `:443`. Reasons:
//   * the contract text stays true as written, and the message the operator
//     reads ("expected … with no path, query, fragment, port, or credentials")
//     stops being a claim the code does not enforce — which is precisely the
//     class of quiet dishonesty this unit exists to remove;
//   * `:443` in a configured relay URL is never intentional. Every value this
//     product has ever configured is a bare origin, so the string is a copy/paste
//     artifact, and a config that is subtly non-canonical is worth naming;
//   * the check is on the RAW authority, so it does not depend on which ports
//     the URL parser happens to consider default — a future `:80` on an https
//     URL, or any other normalization change, is caught by the same line.
// The loopback dev origin is unaffected: `supabase start` serves an explicit
// port, so the check is applied only on the https branch.
function _hasExplicitPort(rawUrl) {
  const afterScheme = String(rawUrl).split('://')[1];
  if (afterScheme === undefined) return false;
  // Authority = everything before the first '/', '?' or '#'.
  const authority = afterScheme.split(/[/?#]/)[0];
  // Strip userinfo (rejected separately) and any IPv6 literal's own colons.
  const hostPart = authority.slice(authority.lastIndexOf('@') + 1);
  const afterBracket = hostPart.slice(hostPart.lastIndexOf(']') + 1);
  return afterBracket.includes(':');
}

// Validate the relay origin and extract its project ref. Returns
// { projectRef: string|null } when the URL is acceptable (projectRef is null for
// the loopback dev origin), or null when it is malformed. See URL POLICY above.
function _describeRelayUrl(url) {
  let parsed = null;
  try {
    parsed = new URL(url);
  } catch (_) {
    return null;
  }

  // No credentials, no path, no query, no fragment — on ANY accepted origin. A
  // relay URL is an origin; anything past it is either a typo or an attempt to
  // smuggle something (an `?apikey=` leak, a path-based redirect) past a check
  // that only looked at the scheme.
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.pathname !== '' && parsed.pathname !== '/') return null;
  if (parsed.search !== '' || parsed.hash !== '') return null;

  if (parsed.protocol === 'http:') {
    // Local `supabase start` only. Its port varies (54321 by default), so the
    // port is allowed here and only here.
    return LOOPBACK_HOST_RE.test(parsed.hostname) ? { projectRef: null } : null;
  }
  if (parsed.protocol !== 'https:') return null;
  // Both readings, deliberately: `parsed.port` catches a non-default port, and
  // the raw-authority check catches `:443`, which the parser normalizes away.
  if (parsed.port !== '' || _hasExplicitPort(url)) return null;

  const host = parsed.hostname.toLowerCase();
  if (!host.endsWith(SUPABASE_HOST_SUFFIX)) return null;
  const ref = host.slice(0, -SUPABASE_HOST_SUFFIX.length);
  // Exactly one label in front of supabase.co, and it must look like a ref.
  if (!PROJECT_REF_RE.test(ref)) return null;
  return { projectRef: ref };
}

function _fail(reason, field, message) {
  return Object.freeze({ ok: false, reason, field, message, url: null, anonKey: null });
}

// Returns a typed, discriminated result. NEVER throws.
//   { ok: true,  reason: 'ok', url, anonKey, field: null, message: null }
//   { ok: false, reason: 'missing'|'placeholder'|'malformed'|'retired_project',
//     field: 'url'|'anonKey'|null, message: <human-readable, secret-free>,
//     url: null, anonKey: null }
//
// `message` is renderer-safe by construction: it names ENV VAR NAMES only and
// never interpolates the configured URL or key (Stage 1.2 step 5 — DTO redaction).
//
// `searchPaths` (optional) replaces the default candidate list outright — used by
// tests to stay hermetic against a developer's real repo-root .env.mesh.
function describeRelayConfig({ envFilePath = null, env = process.env, searchPaths = null } = {}) {
  let url = _pick(env, URL_KEYS);
  let anonKey = _pick(env, ANON_KEYS);
  // The binding declaration is resolved through the SAME env-then-file pipeline
  // as the other two (C-6-F8). It is deliberately part of the search loop's
  // termination condition: stopping at `url && anonKey` would leave a
  // declaration sitting unread in the very file the pair came from, and this
  // module would then report the binding MISSING while it was right there.
  let projectRef = _pick(env, PROJECT_REF_KEYS);

  if (!url || !anonKey || !projectRef) {
    const candidates = Array.isArray(searchPaths)
      ? searchPaths.filter(Boolean)
      : _defaultCandidates(envFilePath);
    for (const p of candidates) {
      try {
        if (!fs.existsSync(p)) continue;
        const parsed = _parseEnvFile(fs.readFileSync(p, 'utf8'));
        url = url || _pick(parsed, URL_KEYS);
        anonKey = anonKey || _pick(parsed, ANON_KEYS);
        projectRef = projectRef || _pick(parsed, PROJECT_REF_KEYS);
        if (url && anonKey && projectRef) break;
      } catch (_) {
        // Unreadable env file → keep looking; an exhausted list reports MISSING.
      }
    }
  }

  // PLACEHOLDER before MISSING: a staged build that still holds REPLACE_ME is a
  // different (and more actionable) fault than "nobody configured anything".
  if (url === PLACEHOLDER_VALUE || anonKey === PLACEHOLDER_VALUE || projectRef === PLACEHOLDER_VALUE) {
    return _fail(
      RELAY_CONFIG_REASONS.PLACEHOLDER,
      // eslint-disable-next-line no-nested-ternary
      url === PLACEHOLDER_VALUE ? 'url' : (anonKey === PLACEHOLDER_VALUE ? 'anonKey' : 'projectRef'),
      'Team & Devices is not configured: the relay config still holds REPLACE_ME placeholders. '
      + 'Set SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_PROJECT_REF to the current project '
      + 'before enabling team features.'
    );
  }

  if (!url && !anonKey) {
    return _fail(
      RELAY_CONFIG_REASONS.MISSING,
      null,
      'Team & Devices is not configured: SUPABASE_URL and SUPABASE_ANON_KEY are not set.'
    );
  }
  if (!url) {
    return _fail(RELAY_CONFIG_REASONS.MISSING, 'url', 'Team & Devices is not configured: SUPABASE_URL is not set.');
  }
  if (!anonKey) {
    return _fail(RELAY_CONFIG_REASONS.MISSING, 'anonKey', 'Team & Devices is not configured: SUPABASE_ANON_KEY is not set.');
  }

  const urlShape = _describeRelayUrl(url);
  if (!urlShape) {
    return _fail(
      RELAY_CONFIG_REASONS.MALFORMED,
      'url',
      'Team & Devices relay configuration is invalid: SUPABASE_URL is not a Supabase project origin '
      + '(expected https://<project-ref>.supabase.co with no path, query, fragment, port, or credentials).'
    );
  }

  // EXACT match on the extracted ref — see RETIRED_PROJECT_REFS. A URL that got
  // this far is a clean `https://<ref>.supabase.co` origin (or loopback, which
  // has no ref and therefore cannot be a retired project).
  if (isRetiredProjectRef(urlShape.projectRef)) {
    return _fail(
      RELAY_CONFIG_REASONS.RETIRED_PROJECT,
      'url',
      'Team & Devices relay configuration points at a Supabase project that has been deleted. '
      + 'Set SUPABASE_URL to the current project before enabling team features.'
    );
  }

  // The URL's ref is passed in so a legacy anon JWT carrying a `ref` claim can
  // be checked against it (F1 project-ref binding). It is null for loopback,
  // where there is no ref to bind to.
  const keyFault = _anonKeyFault(anonKey, urlShape.projectRef);
  if (keyFault) return _fail(RELAY_CONFIG_REASONS.MALFORMED, 'anonKey', keyFault);

  // THE BINDING, LAST (C-6-F8). Deliberately after the URL and KEY arms: a
  // non-origin URL, a retired project, or a server-only secret in the client
  // slot are each a more specific and more actionable fault than "the binding is
  // unproven", and none of those pre-existing fail-closed paths may be softened
  // or reordered by the new one. Once both values are individually usable, this
  // is the check that decides whether they describe the SAME project — the one
  // question a publishable key cannot answer about itself.
  const bindingFault = _projectBindingFault(projectRef, urlShape.projectRef);
  if (bindingFault) return _fail(bindingFault.reason, 'projectRef', bindingFault.message);

  return Object.freeze({
    ok: true,
    reason: RELAY_CONFIG_REASONS.OK,
    field: null,
    message: null,
    url,
    anonKey,
    // The ref the binding was PROVEN against — null for the loopback dev origin,
    // which has none. Recorded on the result so a consumer never has to re-derive
    // it from the URL (re-deriving is how the two would drift apart again).
    projectRef: urlShape.projectRef,
  });
}

// Back-compat wrapper: { url, anonKey } when configured, null otherwise. Callers
// that need to tell the reasons apart must use describeRelayConfig().
function loadRelayConfig(opts = {}) {
  const res = describeRelayConfig(opts);
  return res.ok ? { url: res.url, anonKey: res.anonKey } : null;
}

module.exports = {
  loadRelayConfig,
  describeRelayConfig,
  isRetiredProjectRef,
  RELAY_CONFIG_REASONS,
  RETIRED_PROJECT_REFS,
  _parseEnvFile,
  // EXPORT-ONLY (C-6-F3 director ruling). The two value-shape validators above
  // are re-exported UNCHANGED so build/beforeBuild.js can refuse to STAGE a
  // value this module would refuse to USE, instead of re-deciding "what a valid
  // URL / anon key looks like" with its own parsing. Nothing about their logic,
  // their call sites, or this module's behavior changes: these two lines are the
  // entire diff, so the packaged runtime is byte-equivalent apart from them.
  //
  // They keep their `_` prefix deliberately — they remain module-internal
  // helpers whose contract is "what describeRelayConfig applies", not a public
  // API. The single external consumer is the build-time staging gate, which
  // exists precisely to agree with this file.
  _describeRelayUrl,
  _anonKeyFault,
  // EXPORT-ONLY, same ruling, C-6-F8. The binding rule joins the other two
  // validators for exactly the reason they are here: the staging gate must
  // refuse to STAGE a binding this module would refuse to USE, and the only way
  // to make that true by construction is to run this function rather than a
  // second copy of its rule.
  _projectBindingFault,
  PROJECT_REF_KEYS,
  // EXPORT-ONLY, same ruling, C-6-F3 round 1. `_parseEnvFile` was already
  // exported, but it is only HALF of how this module turns a FILE into a value:
  // `describeRelayConfig` reads `_pick(_parseEnvFile(text), …)`, and `_pick` is
  // where the post-unquote trim and the "empty means ABSENT" rule live. The
  // staging gate was comparing its own raw `NAME=VALUE` text against these
  // validators, so a quoted dotenv value this module accepts (`_parseEnvFile`
  // strips matching quotes) was refused at build time. Exporting `_pick` lets
  // the gate run the WHOLE runtime pipeline instead of two thirds of it.
  // Unchanged, uncalled from anywhere new inside this module, zero logic edits.
  _pick,
};
