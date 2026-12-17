'use strict';

const TEAM_ERROR_CODES = Object.freeze({
  ENCRYPTION_UNAVAILABLE: 'E_TEAM_ENCRYPTION_UNAVAILABLE',
  NOT_PAIRED: 'E_TEAM_NOT_PAIRED',
  AUTH_FAILED: 'E_TEAM_AUTH_FAILED',
  AUTH_REFRESH_FAILED: 'E_TEAM_AUTH_REFRESH_FAILED',
  SAS_REQUIRED: 'E_TEAM_SAS_REQUIRED',
  SAS_MISMATCH: 'E_TEAM_SAS_MISMATCH',
  OFFLINE: 'E_TEAM_OFFLINE',
  // Configuration faults. OFFLINE means "a well-configured relay is unreachable";
  // these mean "the relay was never usable as configured" and must never be
  // reported as an outage (Stage 1.2 step 3).
  CONFIG_MISSING: 'E_TEAM_CONFIG_MISSING',
  CONFIG_INVALID: 'E_TEAM_CONFIG_INVALID',
  CONFIG_RETIRED_PROJECT: 'E_TEAM_CONFIG_RETIRED_PROJECT',
  // The relay ANSWERED and refused, for a reason that is provably not the
  // user's credentials (round-2 review F2): payment required, a project-level
  // restriction, rate limiting, a paused project, an upstream 5xx. Folding any
  // of these into AUTH_FAILED tells the user to re-check a password that was
  // never wrong; folding them into OFFLINE claims an outage that did not
  // happen. This code carries the HTTP status number and nothing else.
  RELAY_ERROR: 'E_TEAM_RELAY_ERROR',
  RELAY_PAUSED: 'E_TEAM_RELAY_PAUSED',
  QUOTA: 'E_TEAM_QUOTA',
  BLOB_CORRUPT: 'E_TEAM_BLOB_CORRUPT',
  REVOKED: 'E_TEAM_REVOKED',
  EPOCH_STALE: 'E_TEAM_EPOCH_STALE',
  CLOCK_UNSYNCED: 'E_TEAM_CLOCK_UNSYNCED',
  DRAIN_TIMEOUT: 'E_TEAM_DRAIN_TIMEOUT',
});

// `extra` is an optional bag of additive, renderer-safe fields (today only
// `relayStatus`). It must never carry a URL, a key, or a response body.
function teamError(code, message, extra = null) {
  const err = new Error(message || code);
  err.code = code;
  if (extra && typeof extra === 'object') Object.assign(err, extra);
  return err;
}

// FU-SY-4 removed `relayWrapError` from this module.
//
// It existed for one job (round-2 review F4): every relay helper in join.js /
// org-bootstrap.js / revoke.js turned a Supabase `{ error }` into a thrown Error,
// and doing that with a bare `new Error(msg)` DISCARDED the HTTP status, so the
// controller's classification point had nothing left to read. `relayWrapError`
// preserved the status on the wrapper, kept the original as `cause`, and parked
// the relay's own code under `relayCode` (never `code`, which is the E_TEAM_*
// slot `codeOf()` reads and where a transport errno lives).
//
// All three of those helper modules were deleted with the legacy device-mesh
// engine, leaving the function with zero callers and zero coverage. A wrap helper
// nobody calls is not a safety net; it is a fossil that reads like one.
//
// The DEFENSIVE READ stays: `_classifyRelayFailure` in electron/team/controller.js
// still walks both `relayCode` and `code` across the cause chain, because it must
// classify whatever an errored client hands it whether or not this repo produced
// the shape. Reading a shape nobody writes here is cheap and correct; writing one
// nobody reads is not.

function codeOf(err) {
  const code = err && typeof err.code === 'string' ? err.code : '';
  if (code === 'E_SYNC_LEGACY_PROTOCOL') return code;
  return code.startsWith('E_TEAM_') ? code : 'team_internal_error';
}

function safeMessage(err) {
  const code = codeOf(err);
  if (code === TEAM_ERROR_CODES.ENCRYPTION_UNAVAILABLE) {
    return 'OS encryption is unavailable, so Team & Devices cannot persist relay keys.';
  }
  if (code === TEAM_ERROR_CODES.NOT_PAIRED) {
    return 'This device is not paired with a Team & Devices relay yet.';
  }
  if (code === TEAM_ERROR_CODES.CLOCK_UNSYNCED) {
    return 'Relay clock has not been measured yet.';
  }
  if (code === TEAM_ERROR_CODES.OFFLINE || code === TEAM_ERROR_CODES.RELAY_PAUSED) {
    return 'The Team & Devices relay is currently unreachable.';
  }
  if (code === TEAM_ERROR_CODES.CONFIG_MISSING) {
    return 'Team & Devices is not configured on this build, so there is no relay to reach.';
  }
  if (code === TEAM_ERROR_CODES.CONFIG_INVALID) {
    return 'The Team & Devices relay configuration is invalid, so this build cannot connect.';
  }
  if (code === TEAM_ERROR_CODES.CONFIG_RETIRED_PROJECT) {
    return 'The Team & Devices relay configuration points at a cloud project that no longer exists.';
  }
  if (code === TEAM_ERROR_CODES.RELAY_ERROR) {
    // STATUS NUMBER ONLY. No URL, no host, no response body, no key — the same
    // redaction rule the E_TEAM_CONFIG_* copy follows. And it says outright what
    // the old blanket AUTH_FAILED implied falsely, so the user stops re-typing a
    // password that was never the problem.
    const status = Number(err && err.relayStatus);
    if (Number.isFinite(status) && status >= 100 && status < 600) {
      return `The Team & Devices relay rejected the request with status ${status}. `
        + 'This is not a problem with your email or password.';
    }
    return 'The Team & Devices relay refused the request. This is not a problem with your email or password.';
  }
  if (code === TEAM_ERROR_CODES.REVOKED) {
    return 'Access revoked — this device was removed from the team. Ask the team owner for a new invite to rejoin.';
  }
  if (code === TEAM_ERROR_CODES.EPOCH_STALE) {
    return 'This device is missing the team’s current encryption key. Sync from another device or redo the invite flow.';
  }
  if (code === 'E_SYNC_LEGACY_PROTOCOL') {
    return 'Legacy team sync is unavailable because its retired transport is not supported by this build.';
  }
  if (code === 'team_internal_error') {
    // Context-neutral: this envelope is shared by every team IPC handler
    // (sync, pairing, revoke…), so never say "Sync" here.
    return 'Something went wrong talking to the team relay. Try again in a moment.';
  }
  return null;
}

module.exports = { TEAM_ERROR_CODES, teamError, codeOf, safeMessage };
