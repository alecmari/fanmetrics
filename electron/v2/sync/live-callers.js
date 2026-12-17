'use strict';

// ---------------------------------------------------------------------------
// OS-P4.5 (A) — THE LIVE CLOUD CALLERS.
//
// This is the ONLY module in the sync engine that performs network I/O. Every
// other file in `electron/v2/sync/**` takes its cloud access as an INJECTED
// function and is therefore testable without a socket; this file is the one
// place where those seams are filled with Node's global `fetch` against a real
// Supabase project.
//
// It builds exactly two things:
//
//   makeCallRpc(...)  → the `callRpc` that `push-transport.js#drainOutbox`
//                       injects: POST {url}/rest/v1/rpc/push_ingest_batch
//   makeCallPull(...) → the `callPull` that `pull-transport.js#pullObservations`
//                       injects: GET  {url}/rest/v1/observations?...
//   makeCallIdentityStatus(...)
//                     → the `callIdentityStatus` that `sync-driver.js` injects
//                       into its own entitlement probe (GW-2):
//                       POST {url}/rest/v1/rpc/sync_identity_status
//
// It decides NOTHING about sync semantics. It does not read or write the local
// database, it holds no cursor, it records no receipt, and it never interprets
// a cloud answer beyond "did HTTP succeed and is the body JSON". Interpretation
// belongs to the transports, which already refuse anything that is not the
// exact shape the cloud promised.
//
// ---------------------------------------------------------------------------
// THE RPC IT SPEAKS (read out of supabase/platform-migrations/0005_*.sql)
// ---------------------------------------------------------------------------
//
//   public.push_ingest_batch(p_org_id uuid, p_install_id uuid,
//                            p_schema_version integer, p_ops jsonb)
//     RETURNS jsonb
//
// PostgREST exposes it at `/rest/v1/rpc/push_ingest_batch` and maps a JSON
// object body onto the function's NAMED arguments, so the body this module
// sends is `{p_org_id, p_install_id, p_schema_version, p_ops}` — the four names
// 0005 declares, in the types it declares. The function `RETURNS jsonb`, a
// scalar, so PostgREST answers with that value as the whole response body:
//
//   { "schema_version": 1, "org_id": "<uuid>", "results": [ ...per-op... ] }
//
// which is precisely what `drainOutbox`'s `callRpc` is contracted to resolve
// to. Nothing here unwraps, reshapes or re-keys it: the transport's envelope
// checks (schema_version echo, org_id echo, per-op `ok` strictly boolean,
// `result.server_rev` present on every success) are the acceptance test, and
// they can only do their job if they see the cloud's own bytes.
//
// GRANT posture, also from 0005: `authenticated` holds EXECUTE, `anon` does
// NOT. So the anon key alone cannot open the push door — the `Authorization:
// Bearer <user JWT>` header is what makes the call `authenticated`, and the
// anon key travels only as PostgREST's `apikey` gate.
//
// ---------------------------------------------------------------------------
// AUTH — WHERE THE TOKEN COMES FROM (this module implements no sign-in)
// ---------------------------------------------------------------------------
//
// `getAccessToken` is an INJECTED async supplier: it resolves to a user JWT
// string or throws. This module never mints, refreshes, stores or inspects a
// token; it forwards one.
//
// THE FUNCTION A CALLER WIRES, named exactly (electron/cloud/cloud-session.js
// public surface is `{getClient, restore, beginSignIn, adopt, clear, dispose,
// describe, flush}`):
//
//   * `getClient()` is THE ONE. It returns the memoized supabase-js client
//     (or `null` when the session module is disposed or the relay config is
//     refused). The client owns token refresh — `createCloudSession` mints it
//     with `autoRefreshToken: true` — so reading the CURRENT access token off
//     it is what keeps a long-running sync from carrying an expired JWT:
//
//       const getAccessToken = async () => {
//         const sb = cloudSession.getClient();
//         if (!sb) throw new Error('no cloud client');
//         const { data, error } = await sb.auth.getSession();
//         const token = data && data.session && data.session.access_token;
//         if (error || !token) throw new Error('no live cloud session');
//         return token;
//       };
//
//     `restore(sb)` must have run once per app start to rehydrate the stored
//     session onto that client; it is a startup step, not the supplier.
//
//   * `describe()` is DELIBERATELY NOT USABLE as a supplier. Its docstring
//     calls it "redacted by construction: no access token, no refresh token",
//     and it is — it answers `{hasSession, email, userId, signedInAt,
//     observing, disposed}`. It can answer "is there a session at all", which
//     is why the driver uses it as a cheap pre-check, and it can never answer
//     "what is the token".
//
// ---------------------------------------------------------------------------
// FAILURE POSTURE — TWO SHAPES, ONE RULE
// ---------------------------------------------------------------------------
//
// THE RULE: this module NEVER fabricates a success. Not from a 500, not from a
// 401, not from a dropped connection, not from a body it could not parse. An
// acknowledgement is a claim that the cloud committed something, and the only
// evidence for that claim is the cloud's own envelope.
//
// The two shapes differ because the two seams differ:
//
//   PUSH — `callRpc` RESOLVES to a plain-data FAULT object (never throws for a
//     transport fault). `{ok:false, liveCallFault:true, code, message, status}`
//     carries no `results` array, so `mapRpcResults` refuses the whole batch
//     with `E_PUSH_RESULT_MALFORMED` and every operation is recorded `ok:false`
//     — retried by the outbox's own bounded accounting, dead-lettered at the
//     bound. Returning DATA rather than throwing makes "a fault is not an ack"
//     a structural property: there is no code path in this file that can hand
//     the transport something with a `results` array it did not receive.
//     `isLiveCallFault()` lets a composition root (the sync driver) SEE the
//     real reason — an HTTP 401 is a very different operator instruction from
//     an HTTP 500 — which the transport's generic per-op string cannot carry.
//
//   PULL — `callPull` THROWS a typed `LiveCallerError`. That is what the pull
//     transport's seam is contracted for: it catches the throw, raises
//     `E_PULL_FAILED` with the cause attached, and — this is the load-bearing
//     part — it has applied NOTHING from that page and left the cursor exactly
//     where the last COMMITTED page put it. The cursor is untouched BY
//     CONSTRUCTION, not by care: it only ever advances inside the same
//     synchronous transaction that applies a page, and no page exists here.
//
// ---------------------------------------------------------------------------
// KNOWN RESIDUAL — COMMIT-ORDER VS REVISION-ORDER ON THE PULL (stated, not
// solved; future work)
// ---------------------------------------------------------------------------
//
// The pull is a plain `server_rev > cursor ORDER BY server_rev` SELECT, and a
// revision is allocated BEFORE its transaction commits. So a reader can in
// principle observe rev N+1 (already committed) while rev N is still in flight,
// advance the cursor past N, and never see N again — a silently skipped row.
//
// This is NOT fixed here. The fix is a commit-order watermark: pull only up to
// a revision provably below every in-flight transaction's, which needs a cloud
// change (a watermark function or a `pg_snapshot`-derived bound) and is out of
// this unit's scope. TONIGHT IT IS BENIGN by the §D device-role model: exactly
// one device is the admin writer for an org, so there is exactly one writer
// allocating revisions and no concurrent commit can interleave. The residual
// becomes real the moment a second writer is admitted for the same org, and it
// must be closed before that happens.
//
// ---------------------------------------------------------------------------
// SECRETS
// ---------------------------------------------------------------------------
//
// No message, fault, or thrown error produced by this module ever contains the
// anon key or the access token. That is enforced by `_redact`, which every
// outbound string passes through, rather than by every author remembering — a
// fetch implementation, a proxy, or a driver is entitled to put anything in an
// error message, including a header dump. There is no logging in this file at
// all: it returns and throws, and the caller decides what to record.
// ---------------------------------------------------------------------------

const { describeRelayConfig } = require('../../team/relay-config');

/** The 0005 ingest RPC. One name, stated once. */
const PUSH_RPC_NAME = 'push_ingest_batch';

/**
 * The 0007 entitlement RPC (SD-50). One name, stated once.
 *
 * `public.sync_identity_status(p_org_id uuid, p_install_id uuid) RETURNS jsonb`
 * — SECURITY DEFINER, so it can read `org_members`, `license_seats` and
 * `devices` in exactly the states a plain caller's RLS hides. It is the ONLY
 * operation on this cloud that can distinguish "you are entitled and there is
 * nothing new" from "your rows are filtered because you were removed", which is
 * indistinguishable at the pull: both are HTTP 200 with `[]`.
 */
const IDENTITY_STATUS_RPC_NAME = 'sync_identity_status';

/** The cloud table the pull reads (0004 `public.observations` + 0005's rev). */
const PULL_TABLE = 'observations';

/**
 * The columns `pull-transport.js#_snapshotRow` reads, and the exact set this
 * module hands it. Projecting rather than forwarding the parsed body wholesale
 * makes the client's half of the row contract VISIBLE here: a column the cloud
 * stops sending shows up as a missing field the transport quarantines, not as
 * a silently different row shape.
 */
const PULL_ROW_COLUMNS = Object.freeze([
  'server_rev', 'sync_id', 'org_id', 'dedup_key', 'capture_seq',
  'subject_kind', 'subject_type', 'subject_ref', 'subject_id', 'platform_key',
  'metric_key', 'period_kind', 'period_bucket', 'value', 'value_kind',
  'absent_reason', 'captured_at', 'collector_kind', 'collector_id',
  'quality_kind', 'quality_claimed', 'quality_detail', 'confidence',
  'source_row_ref', 'sync_eligibility', 'deleted_at',
]);

/** How much of a non-2xx body is carried into a fault message. */
const MAX_DETAIL_CHARS = 400;

const CODES = Object.freeze({
  // THROWN — a programmer/configuration error. The caller cannot proceed and
  // no request was made.
  CONFIG_REFUSED: 'E_LIVE_CONFIG_REFUSED',
  TOKEN_SUPPLIER_REQUIRED: 'E_LIVE_TOKEN_SUPPLIER_REQUIRED',
  FETCH_UNAVAILABLE: 'E_LIVE_FETCH_UNAVAILABLE',

  // Transport faults. RETURNED as plain data by `callRpc`; THROWN by
  // `callPull`. Never an acknowledgement in either direction.
  REQUEST_INVALID: 'E_LIVE_REQUEST_INVALID',
  TOKEN_UNAVAILABLE: 'E_LIVE_TOKEN_UNAVAILABLE',
  NETWORK: 'E_LIVE_NETWORK',
  HTTP_STATUS: 'E_LIVE_HTTP_STATUS',
  RESPONSE_UNREADABLE: 'E_LIVE_RESPONSE_UNREADABLE',
  RESPONSE_NOT_ROWS: 'E_LIVE_RESPONSE_NOT_ROWS',
});

class LiveCallerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LiveCallerError';
    this.code = code;
  }
}

function _throw(code, message) {
  throw new LiveCallerError(code, message);
}

function _nonEmptyString(value) {
  return typeof value === 'string' && value !== '';
}

/**
 * Replace every known secret with a marker. Applied to EVERY string this
 * module emits, including text it did not author (a fetch error's message, a
 * response body), because those are exactly the strings that can carry a
 * header dump.
 */
function _redact(text, secrets) {
  let out = typeof text === 'string' ? text : String(text);
  for (const secret of secrets) {
    if (!_nonEmptyString(secret) || secret.length < 8) continue;
    out = out.split(secret).join('[redacted]');
  }
  return out;
}

/** A foreign error's message, read once and never trusted. */
function _reasonOf(error) {
  try {
    if (error && typeof error.message === 'string' && error.message !== '') return error.message;
    return String(error);
  } catch (_) {
    return 'unreadable error';
  }
}

/**
 * Validate a `describeRelayConfig()` result FAIL-CLOSED and freeze the two
 * values this module uses.
 *
 * A refused config is a TYPED ERROR, never a default. There is no fallback URL,
 * no localhost guess and no empty-key path: a device whose relay config does
 * not resolve does not talk to a cloud at all.
 *
 * `reason` and `field` are carried into the message because relay-config's own
 * contract makes them enumerated tokens. Its `message`, `url` and `anonKey` are
 * NOT carried: the first is prose this module has no need to relay, and the
 * other two are the values the redactor exists to keep out of strings.
 */
function _requireUsableConfig(config) {
  if (config === null || typeof config !== 'object') {
    _throw(CODES.CONFIG_REFUSED, 'a relay configuration is required (describeRelayConfig() result), got none');
  }
  // Read each field exactly once (snapshot-once, the same discipline the
  // transports document): a getter that answers `ok:true` to the check and
  // something else to the use is the class this closes.
  const ok = config.ok;
  const reason = config.reason;
  const field = config.field;
  const url = config.url;
  const anonKey = config.anonKey;
  const projectRef = config.projectRef;

  if (ok !== true) {
    _throw(
      CODES.CONFIG_REFUSED,
      'the relay configuration is not usable: ' +
      `reason=${_nonEmptyString(reason) ? reason : 'unknown'}` +
      `${_nonEmptyString(field) ? `, field=${field}` : ''}` +
      ' — this device has no cloud endpoint and performs no network I/O',
    );
  }
  if (!_nonEmptyString(url) || !_nonEmptyString(anonKey)) {
    _throw(
      CODES.CONFIG_REFUSED,
      'the relay configuration reports ok but does not carry both a url and an anonKey',
    );
  }

  return Object.freeze({
    // Trailing slashes are stripped so `${url}/rest/v1/...` can never produce a
    // double slash, which PostgREST answers 404 to.
    url: url.replace(/\/+$/, ''),
    anonKey,
    projectRef: _nonEmptyString(projectRef) ? projectRef : null,
  });
}

/**
 * Resolve the live config from relay-config's public API, fail-closed.
 * `describeConfig` is injectable so a test never reads a developer's real
 * `.env.mesh*`.
 */
function resolveLiveConfig(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {};
  const describe = typeof source.describeConfig === 'function' ? source.describeConfig : describeRelayConfig;
  let described;
  try {
    described = describe();
  } catch (error) {
    _throw(CODES.CONFIG_REFUSED, `the relay configuration could not be read: ${_reasonOf(error)}`);
  }
  return _requireUsableConfig(described);
}

function _requireTokenSupplier(getAccessToken) {
  if (typeof getAccessToken !== 'function') {
    _throw(
      CODES.TOKEN_SUPPLIER_REQUIRED,
      'getAccessToken must be an async supplier resolving to a user JWT — this module implements no sign-in',
    );
  }
  return getAccessToken;
}

function _requireFetch(fetchImpl) {
  if (typeof fetchImpl === 'function') return fetchImpl;
  if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
  return _throw(CODES.FETCH_UNAVAILABLE, 'no fetch implementation is available (Node 18+ global fetch or an injected fetchImpl)');
}

/** A plain, frozen, self-describing transport fault. Never an envelope. */
function _fault(code, message, status) {
  return Object.freeze({
    ok: false,
    liveCallFault: true,
    code,
    message,
    status: Number.isInteger(status) ? status : null,
  });
}

/** True for a value this module produced with `_fault`. */
function isLiveCallFault(value) {
  return !!value && typeof value === 'object' && value.liveCallFault === true;
}

/** Read a response's status exactly once; anything unreadable is not 2xx. */
function _statusOf(response) {
  if (response === null || typeof response !== 'object') return null;
  try {
    const status = response.status;
    return Number.isInteger(status) ? status : null;
  } catch (_) {
    return null;
  }
}

async function _bodyText(response) {
  try {
    if (typeof response.text !== 'function') return '';
    const text = await response.text();
    return typeof text === 'string' ? text.slice(0, MAX_DETAIL_CHARS) : '';
  } catch (_) {
    return '';
  }
}

function _headers(cfg, token) {
  return {
    apikey: cfg.anonKey,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

/** Snapshot the push transport's request. Every property read exactly once. */
function _snapshotPushRequest(request) {
  const source = request !== null && typeof request === 'object' ? request : {};
  return Object.freeze({
    orgId: source.orgId,
    installId: source.installId,
    schemaVersion: source.schemaVersion,
    operations: source.operations,
  });
}

/** Snapshot the pull transport's request. Every property read exactly once. */
function _snapshotPullRequest(request) {
  const source = request !== null && typeof request === 'object' ? request : {};
  return Object.freeze({
    orgId: source.orgId,
    lastSeenRev: source.lastSeenRev,
    limit: source.limit,
  });
}

// ---------------------------------------------------------------------------
// PUSH
// ---------------------------------------------------------------------------

/**
 * Build the `callRpc` `drainOutbox` injects.
 *
 * @param {object} options
 * @param {object} options.config          a `describeRelayConfig()` result
 * @param {Function} options.getAccessToken async () => user JWT (throws if none)
 * @param {Function} [options.fetchImpl]   defaults to Node's global fetch
 * @returns {Function} async ({orgId, installId, schemaVersion, operations})
 *   → the 0005 envelope, or a plain-data fault the transport maps to ok:false
 */
function makeCallRpc(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {};
  const cfg = _requireUsableConfig(source.config);
  const supplier = _requireTokenSupplier(source.getAccessToken);
  const doFetch = _requireFetch(source.fetchImpl);
  const endpoint = `${cfg.url}/rest/v1/rpc/${PUSH_RPC_NAME}`;

  return async function callRpc(request) {
    const input = _snapshotPushRequest(request);
    // The redaction set is rebuilt per call because the token changes.
    const secrets = [cfg.anonKey];

    if (!_nonEmptyString(input.orgId) || !_nonEmptyString(input.installId)) {
      return _fault(CODES.REQUEST_INVALID, 'the push request carries no orgId/installId');
    }
    if (!Number.isInteger(input.schemaVersion)) {
      return _fault(CODES.REQUEST_INVALID, 'the push request carries no integer schemaVersion');
    }
    if (!Array.isArray(input.operations)) {
      return _fault(CODES.REQUEST_INVALID, 'the push request carries no operations array');
    }

    let token;
    try {
      token = await supplier();
    } catch (error) {
      return _fault(CODES.TOKEN_UNAVAILABLE, `the access-token supplier failed: ${_redact(_reasonOf(error), secrets)}`);
    }
    if (!_nonEmptyString(token)) {
      return _fault(CODES.TOKEN_UNAVAILABLE, 'the access-token supplier resolved to no token');
    }
    secrets.push(token);

    let body;
    try {
      body = JSON.stringify({
        p_org_id: input.orgId,
        p_install_id: input.installId,
        p_schema_version: input.schemaVersion,
        p_ops: input.operations,
      });
    } catch (error) {
      return _fault(CODES.REQUEST_INVALID, `the push batch could not be serialized: ${_redact(_reasonOf(error), secrets)}`);
    }

    let response;
    try {
      response = await doFetch(endpoint, { method: 'POST', headers: _headers(cfg, token), body });
    } catch (error) {
      return _fault(CODES.NETWORK, `the push RPC request failed before any response: ${_redact(_reasonOf(error), secrets)}`);
    }

    const status = _statusOf(response);
    if (status === null || status < 200 || status >= 300) {
      const detail = _redact(await _bodyText(response), secrets);
      return _fault(
        CODES.HTTP_STATUS,
        `the push RPC answered HTTP ${status === null ? 'unknown' : status}` +
        `${detail ? `: ${detail}` : ''}`,
        status,
      );
    }

    try {
      // The cloud's own bytes, handed to the transport unreshaped. Its envelope
      // checks are the acceptance test and they need the real thing.
      return await response.json();
    } catch (error) {
      return _fault(
        CODES.RESPONSE_UNREADABLE,
        `the push RPC answered 2xx with a body that is not JSON: ${_redact(_reasonOf(error), secrets)}`,
        status,
      );
    }
  };
}

// ---------------------------------------------------------------------------
// PULL
// ---------------------------------------------------------------------------

/** Project one parsed row onto the columns the pull transport reads. */
function _projectPullRow(row) {
  if (row === null || typeof row !== 'object') return row;
  const out = {};
  for (const column of PULL_ROW_COLUMNS) {
    if (Object.prototype.hasOwnProperty.call(row, column)) out[column] = row[column];
  }
  return out;
}

/**
 * Build the `callPull` `pullObservations` injects.
 *
 * ROW SCOPE. Row-level security scopes the result server-side: the caller sees
 * only observations of orgs it is entitled to. The `org_id=eq.` filter added
 * when an orgId is supplied is NOT the security boundary — it is a client-side
 * assertion that the page whose revisions advance THIS org's cursor contains
 * only THIS org's rows, which matters because the cursor is per-org and a
 * multi-org member would otherwise advance one org's cursor over another's
 * revisions.
 *
 * @param {object} options
 * @param {object} options.config          a `describeRelayConfig()` result
 * @param {Function} options.getAccessToken async () => user JWT (throws if none)
 * @param {Function} [options.fetchImpl]   defaults to Node's global fetch
 * @returns {Function} async ({orgId, lastSeenRev, limit}) → rows, ascending by
 *   `server_rev`. THROWS a typed LiveCallerError on any fault; the cursor is
 *   untouched by construction because no page was applied.
 */
function makeCallPull(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {};
  const cfg = _requireUsableConfig(source.config);
  const supplier = _requireTokenSupplier(source.getAccessToken);
  const doFetch = _requireFetch(source.fetchImpl);
  const base = `${cfg.url}/rest/v1/${PULL_TABLE}`;

  return async function callPull(request) {
    const input = _snapshotPullRequest(request);
    const secrets = [cfg.anonKey];

    const cursor = Number.isSafeInteger(input.lastSeenRev) && input.lastSeenRev >= 0 ? input.lastSeenRev : 0;
    if (!Number.isInteger(input.limit) || input.limit < 1) {
      _throw(CODES.REQUEST_INVALID, 'the pull request carries no positive integer limit');
    }

    const params = [
      `server_rev=gt.${cursor}`,
      'order=server_rev.asc',
      `limit=${input.limit}`,
    ];
    if (_nonEmptyString(input.orgId)) params.push(`org_id=eq.${encodeURIComponent(input.orgId)}`);
    const endpoint = `${base}?${params.join('&')}`;

    let token;
    try {
      token = await supplier();
    } catch (error) {
      _throw(CODES.TOKEN_UNAVAILABLE, `the access-token supplier failed: ${_redact(_reasonOf(error), secrets)}`);
    }
    if (!_nonEmptyString(token)) {
      _throw(CODES.TOKEN_UNAVAILABLE, 'the access-token supplier resolved to no token');
    }
    secrets.push(token);

    let response;
    try {
      response = await doFetch(endpoint, { method: 'GET', headers: _headers(cfg, token) });
    } catch (error) {
      _throw(CODES.NETWORK, `the pull request failed before any response: ${_redact(_reasonOf(error), secrets)}`);
    }

    const status = _statusOf(response);
    if (status === null || status < 200 || status >= 300) {
      const detail = _redact(await _bodyText(response), secrets);
      _throw(
        CODES.HTTP_STATUS,
        `the pull answered HTTP ${status === null ? 'unknown' : status}${detail ? `: ${detail}` : ''}`,
      );
    }

    let parsed;
    try {
      parsed = await response.json();
    } catch (error) {
      _throw(CODES.RESPONSE_UNREADABLE, `the pull answered 2xx with a body that is not JSON: ${_redact(_reasonOf(error), secrets)}`);
    }
    if (!Array.isArray(parsed)) {
      _throw(CODES.RESPONSE_NOT_ROWS, `the pull answered 2xx with ${parsed === null ? 'null' : typeof parsed}, not a row array`);
    }

    return parsed.map(_projectPullRow);
  };
}

// ---------------------------------------------------------------------------
// IDENTITY STATUS (GW-2)
// ---------------------------------------------------------------------------

/** Snapshot the driver's probe request. Every property read exactly once. */
function _snapshotIdentityRequest(request) {
  const source = request !== null && typeof request === 'object' ? request : {};
  return Object.freeze({
    orgId: source.orgId,
    installId: source.installId,
  });
}

/**
 * Build the `callIdentityStatus` the sync driver injects into its entitlement
 * probe.
 *
 * FAILURE POSTURE — THE PUSH SHAPE, DELIBERATELY. This RESOLVES to a plain-data
 * fault rather than throwing, for the same structural reason `callRpc` does: the
 * driver has to compose the answer into a summary on every path, and a probe
 * that throws would either take the whole cycle down or be swallowed by a catch
 * that then has nothing truthful to say. A fault is DATA, it carries `code` and
 * `status`, and — this is the load-bearing part — it can never be mistaken for a
 * state: it has no `state` field, so `identityStateOf()` reads it as null and
 * `identityStateVerdict(null)` answers 'identity-unresolved'. A broken probe
 * therefore fails toward "we could not confirm", never toward "you were
 * removed" and never toward "you are fine".
 *
 * NO SESSION IS AN HTTP REFUSAL, NOT A STATE. 0007 RAISEs
 * `E_IDENTITY_NO_SESSION` with `insufficient_privilege` when `auth.uid()` is
 * null, which PostgREST answers 401/403 — an HTTP_STATUS fault here, i.e.
 * unresolved. That is the intended routing: a caller with no session has not
 * asked a question about an identity, it has failed to present one.
 *
 * This module still interprets NOTHING. It does not read `state`, does not know
 * the eight-state vocabulary, and hands the cloud's own parsed body back
 * unreshaped — `electron/team/identity-state.js` owns the reading, once, for
 * both the v2 driver and the retired mesh controller.
 *
 * @param {object} options
 * @param {object} options.config          a `describeRelayConfig()` result
 * @param {Function} options.getAccessToken async () => user JWT (throws if none)
 * @param {Function} [options.fetchImpl]   defaults to Node's global fetch
 * @returns {Function} async ({orgId, installId}) → the 0007 jsonb body, or a
 *   plain-data fault the driver reads as "could not confirm".
 */
function makeCallIdentityStatus(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {};
  const cfg = _requireUsableConfig(source.config);
  const supplier = _requireTokenSupplier(source.getAccessToken);
  const doFetch = _requireFetch(source.fetchImpl);
  const endpoint = `${cfg.url}/rest/v1/rpc/${IDENTITY_STATUS_RPC_NAME}`;

  return async function callIdentityStatus(request) {
    const input = _snapshotIdentityRequest(request);
    const secrets = [cfg.anonKey];

    // BOTH OR NEITHER. 0007 defaults both parameters to NULL and answers
    // `identity_unresolved` for a half-resolved question, so sending one is
    // spending a round trip on an answer the client already knows. The driver
    // does not call this at all in that case; the guard is here so a future
    // caller cannot turn a half-identity into a question the server cannot
    // answer.
    if (!_nonEmptyString(input.orgId) || !_nonEmptyString(input.installId)) {
      return _fault(CODES.REQUEST_INVALID, 'the identity-status request carries no orgId/installId');
    }

    let token;
    try {
      token = await supplier();
    } catch (error) {
      return _fault(CODES.TOKEN_UNAVAILABLE, `the access-token supplier failed: ${_redact(_reasonOf(error), secrets)}`);
    }
    if (!_nonEmptyString(token)) {
      return _fault(CODES.TOKEN_UNAVAILABLE, 'the access-token supplier resolved to no token');
    }
    secrets.push(token);

    let body;
    try {
      body = JSON.stringify({ p_org_id: input.orgId, p_install_id: input.installId });
    } catch (error) {
      return _fault(CODES.REQUEST_INVALID, `the identity-status request could not be serialized: ${_redact(_reasonOf(error), secrets)}`);
    }

    let response;
    try {
      response = await doFetch(endpoint, { method: 'POST', headers: _headers(cfg, token), body });
    } catch (error) {
      return _fault(CODES.NETWORK, `the identity-status RPC request failed before any response: ${_redact(_reasonOf(error), secrets)}`);
    }

    const status = _statusOf(response);
    if (status === null || status < 200 || status >= 300) {
      const detail = _redact(await _bodyText(response), secrets);
      return _fault(
        CODES.HTTP_STATUS,
        `the identity-status RPC answered HTTP ${status === null ? 'unknown' : status}${detail ? `: ${detail}` : ''}`,
        status,
      );
    }

    try {
      return await response.json();
    } catch (error) {
      return _fault(
        CODES.RESPONSE_UNREADABLE,
        `the identity-status RPC answered 2xx with a body that is not JSON: ${_redact(_reasonOf(error), secrets)}`,
        status,
      );
    }
  };
}

module.exports = {
  CODES,
  PUSH_RPC_NAME,
  IDENTITY_STATUS_RPC_NAME,
  PULL_TABLE,
  PULL_ROW_COLUMNS,
  LiveCallerError,
  isLiveCallFault,
  resolveLiveConfig,
  makeCallRpc,
  makeCallPull,
  makeCallIdentityStatus,
};
