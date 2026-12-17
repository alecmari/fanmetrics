'use strict';

// The PostgREST calls the in-app identity flow makes (U1).
//
// RAW `fetch`, NOT supabase-js — deliberately, and for the same reason
// `electron/v2/sync/live-callers.js` does it: the sync engine's transport is
// raw fetch, the auth attach point is one function, and a second HTTP client
// with its own retry, its own session handling and its own error shapes is a
// second thing to audit. The token is supplied by the caller and comes from the
// ONE cloud session (R7); nothing here reads or writes a credential store.
//
// THE REDACTOR BAR (live-callers.js:358-365). A fetch implementation is
// entitled to put anything — including a full request dump — into an error, and
// these calls carry the project's anon key in a header and a bearer token in
// another. Every string this module emits therefore passes through `_redact`
// with both of them registered. Nothing else in here ever stringifies a header.
//
// EVERY CALL IS PLAIN DATA IN, PLAIN DATA OUT. On refusal the functions throw an
// `IdentityError` carrying one of migration 0006's typed tokens; they never
// return a half-shaped object that a caller could mistake for success.

const { IDENTITY_ERROR_CODES, identityError, classifyCloudRefusal } = require('./errors');

const MAX_DETAIL_CHARS = 400;

function _base(config) {
  return String(config.url || '').replace(/\/+$/, '');
}

function _headers(config, token) {
  return {
    apikey: config.anonKey,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

// The redactor. Built per call so it always covers THIS call's token, and always
// covers the anon key. `length >= 8` keeps a short or empty value from turning
// every message into '[redacted]'.
function _redactor(config, token) {
  const secrets = [token, config && config.anonKey].filter(
    (value) => typeof value === 'string' && value.length >= 8,
  );
  return (text) => {
    let out = typeof text === 'string' ? text : String(text);
    for (const secret of secrets) out = out.split(secret).join('[redacted]');
    return out;
  };
}

function _assertConfig(config) {
  if (!config || config.ok !== true || !config.url || !config.anonKey) {
    throw identityError(
      IDENTITY_ERROR_CODES.CONFIG_REFUSED,
      'the relay configuration is absent or refused, so no cloud call can be made'
        + (config && config.reason ? ` (reason: ${config.reason})` : ''),
    );
  }
}

function _assertToken(token) {
  if (typeof token !== 'string' || token === '') {
    throw identityError(
      IDENTITY_ERROR_CODES.NO_SESSION,
      'no cloud access token is available; sign in first',
    );
  }
}

/**
 * One HTTP round trip, with every failure mode turned into a typed refusal.
 *
 * @param {object} options
 * @param {object} options.config    a `describeRelayConfig()` result
 * @param {string} options.token     the caller's access token
 * @param {string} options.path      path under the project URL, e.g. `/rest/v1/...`
 * @param {string} [options.method]  defaults to GET
 * @param {object} [options.body]    JSON body for POST/PATCH
 * @param {Function} [options.fetchImpl]
 * @returns {Promise<*>} the parsed JSON body (null for 204)
 */
async function _call({ config, token, path, method = 'GET', body = null, headers = null, fetchImpl = null }) {
  _assertConfig(config);
  _assertToken(token);
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const redact = _redactor(config, token);
  if (typeof doFetch !== 'function') {
    throw identityError(IDENTITY_ERROR_CODES.CLOUD_UNREACHABLE, 'no fetch implementation is available');
  }

  let response;
  try {
    response = await doFetch(`${_base(config)}${path}`, {
      method,
      headers: { ..._headers(config, token), ...(headers || {}) },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    throw identityError(
      IDENTITY_ERROR_CODES.CLOUD_UNREACHABLE,
      `the request failed before any response: ${redact((error && error.message) || String(error))}`,
    );
  }

  const status = response && Number.isInteger(response.status) ? response.status : 0;
  let parsed = null;
  try {
    const text = typeof response.text === 'function' ? await response.text() : '';
    parsed = text ? JSON.parse(text) : null;
  } catch (_) {
    parsed = null;
  }

  if (status >= 200 && status < 300) return parsed;

  // A 401/403 with no recognizable token is an expired or missing session, not a
  // policy refusal — telling the two apart is the difference between "sign in
  // again" and "you are not allowed to do this".
  const code = classifyCloudRefusal(parsed);
  if (code === IDENTITY_ERROR_CODES.CLOUD_REFUSED && (status === 401 || status === 403)) {
    throw identityError(
      IDENTITY_ERROR_CODES.NO_SESSION,
      `the cloud rejected the session (HTTP ${status})`,
    );
  }

  // FU-SY-6 verification round (renderer F1) — THE RAW BODY LEAVES `.message`.
  //
  // This used to splice a redacted 400-char slice of the PostgREST body INTO the
  // message, and that message travels the whole way to the Account section's
  // notice: `_identityErrorResponse` copies `err.message` into the IPC envelope
  // and the renderer shows it. Redaction is not the same guarantee as "the
  // renderer never sees a raw service error" — it strips known secret shapes,
  // not schema names, constraint names, function signatures or SQLSTATE prose.
  //
  // So the body moves to `.detail`, which `_identityErrorResponse` does NOT
  // carry across the boundary; it stays main-process-side for the log. The
  // message is canonical prose keyed to the typed code, which is the thing a
  // caller was ever supposed to branch on.
  const described = parsed
    ? redact(JSON.stringify(parsed).slice(0, MAX_DETAIL_CHARS))
    : '';
  throw identityError(
    code,
    `the cloud refused the request (HTTP ${status})`,
    described || null,
  );
}

/**
 * The caller's OWN active memberships.
 *
 * Scoped to `user_id=eq.<uid>` even though RLS already restricts the rows: the
 * `org_members` SELECT policy is `is_entitled(org_id)`, which shows the caller
 * every member of every org they belong to. Without the filter this would
 * return co-members' rows too and "how many orgs am I in" would be answered by
 * counting other people.
 *
 * @returns {Promise<Array<{orgId, role, status, joinedAt, orgName, orgSlug}>>}
 */
async function listMemberships({ config, token, userId, fetchImpl = null }) {
  if (typeof userId !== 'string' || userId === '') {
    throw identityError(IDENTITY_ERROR_CODES.NO_SESSION, 'no signed-in user id to discover memberships for');
  }
  const query = [
    'select=org_id,role,status,joined_at,orgs(id,name,slug)',
    `user_id=eq.${encodeURIComponent(userId)}`,
    'status=eq.active',
    'revoked_at=is.null',
    'order=joined_at.asc',
  ].join('&');
  const rows = await _call({ config, token, path: `/rest/v1/org_members?${query}`, fetchImpl });
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => ({
    orgId: (row && row.org_id) || null,
    role: (row && row.role) || null,
    status: (row && row.status) || null,
    joinedAt: (row && row.joined_at) || null,
    orgName: (row && row.orgs && row.orgs.name) || null,
    orgSlug: (row && row.orgs && row.orgs.slug) || null,
  })).filter((m) => !!m.orgId);
}

/**
 * `public.org_bootstrap` (0006). The owner is derived from the token inside the
 * function — there is no user-id argument to supply, by design.
 */
async function callOrgBootstrap({ config, token, orgName, orgSlug = null, fetchImpl = null }) {
  const result = await _call({
    config,
    token,
    path: '/rest/v1/rpc/org_bootstrap',
    method: 'POST',
    body: { p_org_name: orgName, p_org_slug: orgSlug },
    fetchImpl,
  });
  if (!result || typeof result !== 'object' || !result.org_id) {
    throw identityError(
      IDENTITY_ERROR_CODES.CLOUD_REFUSED,
      'org_bootstrap answered 2xx with no org_id',
    );
  }
  return {
    orgId: result.org_id,
    name: result.name || orgName,
    slug: result.slug || null,
    seatId: result.seat_id || null,
    role: result.role || 'owner',
  };
}

/**
 * `public.device_enroll` (0006). Idempotent for the same
 * (org_id, user_id, install_id); any other install-id collision refuses with
 * `E_DEVICE_INSTALL_TAKEN` rather than a raw unique violation.
 */
async function callDeviceEnroll({
  config, token, orgId, installId, deviceLabel,
  platform = null, appVersion = null, publicKey = null, fetchImpl = null,
}) {
  const result = await _call({
    config,
    token,
    path: '/rest/v1/rpc/device_enroll',
    method: 'POST',
    body: {
      p_org_id: orgId,
      p_install_id: installId,
      p_device_label: deviceLabel,
      p_platform: platform,
      p_app_version: appVersion,
      p_public_key: publicKey,
    },
    fetchImpl,
  });
  if (!result || typeof result !== 'object' || !result.device_id) {
    throw identityError(
      IDENTITY_ERROR_CODES.CLOUD_REFUSED,
      'device_enroll answered 2xx with no device_id',
    );
  }
  return {
    deviceId: result.device_id,
    orgId: result.org_id || orgId,
    installId: result.install_id || installId,
    deviceLabel: result.device_label || deviceLabel,
    evidenceWriter: result.evidence_writer === true,
    evidenceWriterAt: result.evidence_writer_at || null,
    created: result.created === true,
  };
}

/**
 * The org's device roster as the CLOUD sees it. This is the authority for the
 * writer designation (R5): the local setting is a cache of the answer here, and
 * a device reads its own row by `install_id`.
 */
async function listDevices({ config, token, orgId, fetchImpl = null }) {
  const query = [
    'select=id,org_id,user_id,install_id,device_label,platform,app_version,last_seen_at,enrolled_at,revoked_at,evidence_writer_at,public_key',
    `org_id=eq.${encodeURIComponent(orgId)}`,
    'order=enrolled_at.asc',
  ].join('&');
  const rows = await _call({ config, token, path: `/rest/v1/devices?${query}`, fetchImpl });
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => ({
    deviceRowId: (row && row.id) || null,
    orgId: (row && row.org_id) || null,
    userId: (row && row.user_id) || null,
    installId: (row && row.install_id) || null,
    deviceLabel: (row && row.device_label) || null,
    platform: (row && row.platform) || null,
    appVersion: (row && row.app_version) || null,
    lastSeenAt: (row && row.last_seen_at) || null,
    enrolledAt: (row && row.enrolled_at) || null,
    revokedAt: (row && row.revoked_at) || null,
    evidenceWriterAt: (row && row.evidence_writer_at) || null,
    // Whether the server holds this device's signing key (capture_lease_acquire
    // and every edition publish require it). The key itself is never surfaced.
    hasPublicKey: !!(row && row.public_key),
    isWriter: !!(row && row.evidence_writer_at) && !(row && row.revoked_at),
  })).filter((d) => !!d.deviceRowId);
}

/**
 * `public.device_set_writer` (0008) — THE HAND-OVER, IN ONE TRANSACTION.
 *
 * This replaced a raw PATCH of `devices.evidence_writer_at` on the designate
 * path, and the reason is not tidiness. 0007 ships a partial unique index
 * (`devices_one_live_writer_per_org`, SD-44) and a row guard (SD-60), so a
 * client that promotes B while A still holds the flag collides with the index
 * and gets an UNTYPED HTTP 400 — observed live in the two-instance proof. The
 * workaround (stand A down, then promote B) is two round trips with a window
 * in between where the org has NO evidence writer and nothing is published.
 *
 * 0008 was written for exactly this: the RPC clears every other designation in
 * the org and sets the target inside ONE transaction — the shape 0007
 * explicitly sanctions, where the second statement sees the first's write, so
 * neither the guard nor the unique index ever observes two live writers. It
 * also answers with 0008's typed refusals (`E_WRITER_FORBIDDEN`,
 * `E_DEVICE_NOT_ACTIVE`, `E_ORG_UNPROVISIONED`) instead of a PostgREST
 * constraint error.
 *
 * NOT A SECURITY CHANGE. 0007's RESTRICTIVE `devices_update_owner_only` policy
 * and the `devices_writer_designation_guard` trigger fire on BOTH paths — the
 * trigger reads `auth.uid()`, which survives into a SECURITY DEFINER body
 * unchanged — so owner-only enforcement is identical either way. What changes
 * is atomicity and the error type.
 */
async function callDeviceSetWriter({ config, token, orgId, deviceRowId, fetchImpl = null }) {
  const result = await _call({
    config,
    token,
    path: '/rest/v1/rpc/device_set_writer',
    method: 'POST',
    body: { p_org_id: orgId, p_device_id: deviceRowId },
    fetchImpl,
  });
  if (!result || typeof result !== 'object' || !result.device_id) {
    throw identityError(
      IDENTITY_ERROR_CODES.CLOUD_REFUSED,
      'device_set_writer answered 2xx with no device_id',
    );
  }
  return {
    orgId: result.org_id || orgId,
    deviceRowId: result.device_id,
    installId: result.install_id || null,
    evidenceWriter: result.evidence_writer === true,
    clearedDesignations: Number.isFinite(Number(result.cleared_designations))
      ? Number(result.cleared_designations)
      : null,
  };
}

/**
 * CLEAR `devices.evidence_writer_at` on one device.
 *
 * THE RAW PATCH SURVIVES HERE, AND ONLY HERE, BECAUSE 0008 HAS NO CLEAR-ONLY
 * DOOR. `device_set_writer(org, device)` always ends with a designated writer —
 * it can move the designation but never remove it. The Account section's device
 * toggle offers "this device no longer publishes evidence" (the `on:false` arm
 * of `identity-writer-toggle`), which leaves the org deliberately writer-less,
 * and that operation has no RPC to route through. So it stays on 0003's
 * column-level `GRANT UPDATE (evidence_writer_at)`, which is still gated by
 * 0007's owner-only policy and guard — the same authority the RPC delegates to.
 *
 * Clearing has none of the designate path's problems: it removes a row from the
 * single-writer index rather than adding one, so it cannot collide with it, and
 * there is no second write to be non-atomic with.
 */
async function clearEvidenceWriter({ config, token, deviceRowId, fetchImpl = null }) {
  const rows = await _call({
    config,
    token,
    path: `/rest/v1/devices?id=eq.${encodeURIComponent(deviceRowId)}&select=id,install_id,evidence_writer_at`,
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: { evidence_writer_at: null },
    fetchImpl,
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row || !row.id) {
    // Zero rows returned means the UPDATE policy filtered the row out — the
    // caller is not the owner of that org, or the device is not in it.
    throw identityError(
      IDENTITY_ERROR_CODES.CLOUD_REFUSED,
      'the writer designation was not cleared: the cloud returned no updated row (the caller is not an owner of this org, or the device is not in it)',
    );
  }
  return {
    deviceRowId: row.id,
    installId: row.install_id || null,
    evidenceWriterAt: row.evidence_writer_at || null,
  };
}

module.exports = {
  listMemberships,
  callOrgBootstrap,
  callDeviceEnroll,
  listDevices,
  callDeviceSetWriter,
  clearEvidenceWriter,
  _call,
};
