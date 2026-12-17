'use strict';

// ---------------------------------------------------------------------------
// OS-P4.5 (C) — THE SYNC DRIVER: the composition root.
//
// Every piece of the sync engine is a seam that takes its dependencies as
// arguments. This is the ONE place those seams are joined into a working
// device: the live callers (network), the subject resolver (device-local
// identity), the push transport (drain the outbox), the pull transport (apply
// cloud rows). It is the only file that knows all four exist, and it is
// injectable end to end so a test can drive it with scripted transports and no
// socket at all.
//
// It owns exactly two behaviors:
//
//   runOnce()   run ONE push half and ONE pull half, in that order, and return
//               a plain-data summary of both.
//   getStatus() report the engine's state as plain data.
//
// ---------------------------------------------------------------------------
// NO TIMERS. NO INTERVALS. THE CALLER OWNS CADENCE.
// ---------------------------------------------------------------------------
//
// There is no `setInterval` here and there never should be. Both transports say
// the same thing under their own headings ("a timer inside a module the main
// process requires is a background writer nobody asked for"), and the reasons
// compound at this level:
//
//   * A timer in a required module starts syncing the moment something
//     `require`s the file — including a test that only wanted `getStatus`.
//   * Cadence is a product decision (on app focus? after a scrape? every five
//     minutes? only when the user asks?) and it is made where the app's other
//     scheduling is made, not buried in a transport composition root.
//   * A single `runOnce()` is the unit an operator can reason about, retry, and
//     read a summary from. A background loop's failures are invisible until
//     someone goes looking.
//
// So: the IPC layer exposes `runOnce`, the app decides when to call it, and
// this module does exactly as much work as it was asked for.
//
// ---------------------------------------------------------------------------
// THE §D DEVICE-ROLE MODEL — WHY A PULL-ONLY DEVICE STILL PULLS
// ---------------------------------------------------------------------------
//
// Owner ruling (ALIGN-1 / §D, quoted in outbox-preflight.js): "Only the
// designated admin-writer device may publish CSV or manual observations. Every
// other device remains local-only for that data. Pull-only devices may consume
// permitted shared results but must never enqueue or publish."
//
// The two halves are therefore INDEPENDENT, and a pull-only device is a
// first-class participant, not a degraded one:
//
//   PUSH runs only when `resolveDeviceRole` (the preflight module's own pure
//        function, not a second copy of the rule) says this device IS the
//        designated admin writer. Anything else — no device identity, no
//        designation, a different designation — resolves to `pull-only`, and
//        the push half is SKIPPED with a typed reason. Skipping is not an
//        error and is not reported as one.
//   PULL runs whenever a config and a token resolve, on EVERY device including
//        pull-only ones. That is the whole point of the role split.
//
// The skip is belt AND braces: `drainOutbox` re-runs the full preflight with
// `requireAdminWriter: true` before it touches a row, so a driver bug that let
// a pull-only device into the push half would still be refused at the outbox.
// The skip exists so the refusal is a legible summary line rather than a
// thrown `E_PREFLIGHT_NOT_ADMIN_WRITER` on every cycle of a normal device.
//
// ---------------------------------------------------------------------------
// FAILURES ARE DATA
// ---------------------------------------------------------------------------
//
// `runOnce()` never throws for an operational failure. A refused config, an
// absent session, an unreachable cloud, a preflight blocker, a malformed cloud
// answer — each becomes a typed entry on the half it belongs to:
//
//   { outcome:'skipped', skipped:'<CODE>', detail }  the half did not run, why
//   { outcome:'failed',  failed: '<CODE>', detail }  it ran and did not finish
//   { ...transport summary... }                      it ran (no `outcome` key)
//
// It throws only for PROGRAMMER errors, at construction: no database handle, no
// token supplier. Those cannot be recovered from at runtime and must not be
// silently degraded into "sync appears to do nothing".
//
// Push faults observed at the network seam are surfaced too. The push transport
// can only report a live-caller fault as a generic per-op
// `E_PUSH_RESULT_MALFORMED`, which is correct for the outbox's accounting but
// useless to an operator — an HTTP 401 and an HTTP 500 need different actions.
// The driver therefore wraps the caller it built and records the typed faults
// verbatim on `push.faults`.
//
// ---------------------------------------------------------------------------
// GW-2 — THE ENTITLEMENT PROBE: WHY EVERY CYCLE ASKS, AND WHAT IT DOES WITH THE
// ANSWER
// ---------------------------------------------------------------------------
//
// THE DEFECT THIS CLOSES. The pull is a PostgREST SELECT gated by row-level
// security. A member whose membership has been revoked is not entitled to any
// row, so the server filters them all and answers HTTP 200 with `[]`. To this
// engine that is byte-identical to "there is nothing new", and the app therefore
// told a teammate the organization had just ejected: "SYNCED · 0 received · 0
// applied". A green receipt for a device that had been removed.
//
// The cloud has a purpose-built answer — `public.sync_identity_status`
// (migration 0007, SD-50) — and until now NOTHING in this engine called it. The
// engine-level proof reported `membership_revoked` because the harness used a
// probe the product did not use.
//
// WHEN IT IS CONSULTED: EVERY `runOnce()`, before either half, whenever this
// client can name BOTH halves of its identity. The cheaper alternative — probe
// only when a pull ran and came back empty — was considered and rejected:
//
//   1. It makes the evidence conditional on the very outcome it exists to
//      police. "Every cycle carries an entitlement verdict" is a whole-summary
//      invariant one assertion can check on every path; "the verdict is present
//      iff the pull ran and returned zero rows" is a conditional whose absent
//      case is exactly the case that misreports.
//   2. It never fires for the cycles that most need it. A pull that FAILED, a
//      pull that was SKIPPED, and a pull that returned rows all leave the
//      question unasked — and a revoked device with a non-empty local outbox
//      would drain it into a server that refuses every operation, spending real
//      retry budget toward dead-lettering, before the pull half ever got to
//      raise the question.
//   3. Probing first is what lets the driver REFUSE to push at all once the
//      server has said the device is revoked, which is the difference between a
//      legible skip and a batch of dead letters.
//
// THE COST, STATED HONESTLY: one extra POST per cycle. A cycle is user-initiated
// ("Sync now") or fires after a scrape completes — not a tight loop — and it
// already makes at least two round trips, more when the outbox batches. The
// probe is skipped entirely when this device has no org/install to ask about,
// which is the case where both halves are skipped anyway.
//
// WHAT THE ANSWER DOES. The eight states are read through the ONE table both
// clients share (electron/team/identity-state.js), so the v2 engine and the
// retired mesh controller cannot drift about what "removed" means:
//
//   revoked            (membership_revoked | device_revoked) — the ONLY two
//                      states that are explicit revocation evidence. BOTH halves
//                      are skipped with `E_SYNC_IDENTITY_REVOKED` and no
//                      transport is called: there is nothing honest to attempt,
//                      and pushing into a server that will refuse every row only
//                      buys dead letters.
//   member             (active) — the cycle runs exactly as it always has.
//   identity-unresolved  every other state, any ninth state a future migration
//                      invents, any unreadable body, and any transport fault.
//                      The cycle STILL RUNS — refusing to sync because one RPC
//                      was flaky would be a self-inflicted outage, and RLS is
//                      the real boundary either way — but the summary records
//                      that entitlement was NOT PROVEN, and the renderer is
//                      contractually forbidden from calling such a cycle a
//                      success.
//
// The one rule that outranks all of it: a sync that cannot prove entitlement
// must not report success, and a sync that has not been shown to be revoked must
// never claim it was. Those are two different failures and the verdict keeps
// them apart.
// ---------------------------------------------------------------------------

const { drainOutbox } = require('./push-transport');
const { pullObservations, readCursor } = require('./pull-transport');
const { getWatermark } = require('./outbox');
const { orgKeyFor } = require('./receipts');
const { resolveDeviceRole, ROLE_ADMIN_WRITER } = require('./outbox-preflight');
const { makeCallRpc, makeCallPull, makeCallIdentityStatus, isLiveCallFault } = require('./live-callers');
const { makeSubjectResolver } = require('./subject-resolver');
const { IDENTITY_VERDICT, identityStateVerdict, identityStateOf } = require('../../team/identity-state');

const CODES = Object.freeze({
  // Thrown at construction — programmer errors.
  DB_UNAVAILABLE: 'E_SYNC_DB_UNAVAILABLE',
  TOKEN_SUPPLIER_REQUIRED: 'E_SYNC_TOKEN_SUPPLIER_REQUIRED',

  // Typed SKIPS — the half did not run, and that is a decision, not a fault.
  CONFIG_REFUSED: 'E_SYNC_CONFIG_REFUSED',
  NO_SESSION: 'E_SYNC_NO_SESSION',
  ORG_UNRESOLVED: 'E_SYNC_ORG_UNRESOLVED',
  INSTALL_UNRESOLVED: 'E_SYNC_INSTALL_UNRESOLVED',
  DEVICE_PULL_ONLY: 'E_SYNC_DEVICE_PULL_ONLY',
  // GW-2. The server said, explicitly, that this membership or this device was
  // revoked. Both halves are skipped and no transport is called. It is a SKIP
  // rather than a FAILURE because nothing broke — the app was told the truth and
  // is obeying it — but see engine-adapter.js: it is the one skip code that must
  // never render in the neutral "skipped this cycle" tone.
  IDENTITY_REVOKED: 'E_SYNC_IDENTITY_REVOKED',

  // Typed FAILURES — the half ran and did not finish.
  PUSH_FAILED: 'E_SYNC_PUSH_FAILED',
  PULL_FAILED: 'E_SYNC_PULL_FAILED',
  STATUS_FAILED: 'E_SYNC_STATUS_FAILED',

  // GW-2. The entitlement probe itself could not answer — an injected probe that
  // threw, or a transport the live caller could not classify. It is recorded on
  // `summary.identity.code`, never on a half: the probe is not a half, and a
  // probe that could not answer is neither a sync failure nor a revocation.
  IDENTITY_PROBE_FAILED: 'E_SYNC_IDENTITY_PROBE_FAILED',
});

const OUTBOX_STATUSES = Object.freeze(['pending', 'in_flight', 'acked', 'dead_letter']);

class SyncDriverError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SyncDriverError';
    this.code = code;
  }
}

function _nonEmptyString(value) {
  return typeof value === 'string' && value !== '';
}

function _reasonOf(error) {
  try {
    if (error && typeof error.message === 'string' && error.message !== '') return error.message;
    return String(error);
  } catch (_) {
    return 'unreadable error';
  }
}

function _codeOf(error, fallback) {
  return error && _nonEmptyString(error.code) ? error.code : fallback;
}

// ---------------------------------------------------------------------------
// A NAME COLLISION, RESOLVED EXPLICITLY.
//
// `drainOutbox`'s own summary already carries a NUMERIC `skipped` — the count
// of rows refused locally before the network. So `half.skipped` alone cannot
// tell "the half did not run (code)" from "the half ran and refused 0 rows".
// They happen to be distinguishable by type, but a contract that requires a
// consumer to typeof-check is a contract waiting to be misread.
//
// Both markers therefore carry an explicit `outcome` discriminator, which a
// transport summary NEVER has. The rule for any consumer is one line:
//
//   half.outcome === undefined  → the half RAN; read it as a transport summary
//   half.outcome === 'skipped'  → it did not run;   `half.skipped` is the code
//   half.outcome === 'failed'   → it ran and broke; `half.failed`  is the code
// ---------------------------------------------------------------------------

function _skipped(code, detail) {
  return Object.freeze({ outcome: 'skipped', skipped: code, detail });
}

function _failed(code, detail) {
  return Object.freeze({ outcome: 'failed', failed: code, detail });
}

// ---------------------------------------------------------------------------
// GW-2 — THE ENTITLEMENT VERDICT, one shape, present on EVERY summary.
//
// `verdict` is never written as a literal anywhere in this file: it is always
// the return value of `identityStateVerdict`, the shared table's own guard
// (electron/team/identity-state.js). That is what makes "only membership_revoked
// and device_revoked mean revoked" a property of the code rather than of the
// author's memory — there is no expression here that can produce 'revoked' from
// anything else, including from an absent answer.
//
//   verdict   'member' | 'revoked' | 'identity-unresolved'
//   state     the server's own word, or null when it did not answer at all
//   checked   did this cycle actually ASK the server?
//   detail    why entitlement could not be confirmed, when it could not
//   code      the transport fault code, when the probe failed at the wire
//   evidenceWriter  0007 returns it on `active` and on no other state, so it is
//                   read as FALSE everywhere else rather than as unknown
// ---------------------------------------------------------------------------
function _identity({ state = null, checked = false, detail = null, code = null, evidenceWriter = false } = {}) {
  const resolved = typeof state === 'string' && state !== '' ? state : null;
  const verdict = identityStateVerdict(resolved);
  return Object.freeze({
    verdict,
    state: resolved,
    checked: checked === true,
    detail: _nonEmptyString(detail) ? detail : null,
    code: _nonEmptyString(code) ? code : null,
    evidenceWriter: verdict === IDENTITY_VERDICT.MEMBER && evidenceWriter === true,
  });
}

/**
 * Snapshot the caller's options ONCE — the same discipline every module in this
 * directory documents. The database handle and the injected functions are kept
 * by reference (they are the caller's, not ours to freeze); every scalar is
 * read exactly once so a getter cannot answer one value to validation and
 * another to use.
 */
function _snapshotOptions(options) {
  const source = options !== null && typeof options === 'object' ? options : {};
  return Object.freeze({
    db: source.db,
    config: source.config,
    getAccessToken: source.getAccessToken,
    settings: source.settings,
    deviceId: source.deviceId,
    adminWriterDeviceId: source.adminWriterDeviceId,
    orgId: source.orgId,
    installId: source.installId,
    syncDenylist: source.syncDenylist,
    identityColumn: source.identityColumn,
    localPeerId: source.localPeerId,
    syncOrigin: source.syncOrigin,
    pushLimit: source.pushLimit,
    pullLimit: source.pullLimit,
    maxBatches: source.maxBatches,
    now: source.now,
    fetchImpl: source.fetchImpl,
    // TEST SEAMS. Supplying any of these replaces the corresponding live call
    // wholesale, so a test drives the composition without a socket. Production
    // supplies none of them.
    drainImpl: source.drainImpl,
    pullImpl: source.pullImpl,
    // GW-2: async ({orgId, installId}) → a 0007 body (`{state, …}`) or a
    // live-caller fault. Scripting it is what lets a test drive all eight server
    // states through the real composition.
    identityImpl: source.identityImpl,
  });
}

/**
 * Build the device's sync driver.
 *
 * @param {object} options
 * @param {object} options.db                a SQLite handle
 * @param {object} options.config            a `describeRelayConfig()` result
 * @param {Function} options.getAccessToken  async () → user JWT (throws if none)
 * @param {object} [options.settings]        the preflight's mesh-flag surface
 * @param {string} [options.deviceId]        this device's identity
 * @param {string} [options.adminWriterDeviceId] the §D designation
 * @param {string} [options.orgId]           the org both halves are scoped to
 * @param {string} [options.installId]       the §D device context the RPC sets
 * @param {Function} [options.now]           () → ISO string; the RECEIVER clock
 * @returns {{runOnce: Function, getStatus: Function, describe: Function}}
 */
function makeSyncDriver(options = {}) {
  const input = _snapshotOptions(options);

  if (!input.db || typeof input.db.prepare !== 'function') {
    throw new SyncDriverError(CODES.DB_UNAVAILABLE, 'a SQLite database handle is required');
  }
  if (typeof input.getAccessToken !== 'function') {
    throw new SyncDriverError(
      CODES.TOKEN_SUPPLIER_REQUIRED,
      'getAccessToken must be an async supplier resolving to a user JWT — the driver implements no sign-in',
    );
  }

  const db = input.db;
  const nowFn = typeof input.now === 'function' ? input.now : () => new Date().toISOString();
  const role = resolveDeviceRole({
    deviceId: input.deviceId,
    adminWriterDeviceId: input.adminWriterDeviceId,
  });

  /** The last `runOnce` summary, kept in memory only. Never persisted. */
  let lastRun = null;

  /**
   * Probe the session ONCE per cycle. A device with no live session skips BOTH
   * halves — it is not an error state, it is a signed-out app.
   */
  async function _probeToken() {
    try {
      const token = await input.getAccessToken();
      return _nonEmptyString(token) ? { ok: true } : { ok: false, detail: 'the access-token supplier resolved to no token' };
    } catch (error) {
      return { ok: false, detail: `the access-token supplier failed: ${_reasonOf(error)}` };
    }
  }

  /**
   * GW-2 — ask the cloud whether this device is still entitled to sync.
   *
   * Never throws and never returns a bare state: every path goes through
   * `_identity`, which derives the verdict from the shared table. The three
   * failure shapes an injected or live probe can produce — a throw, a plain-data
   * live-caller fault, and a 2xx body this client cannot read — all land on
   * 'identity-unresolved', because none of them is evidence of removal.
   *
   * @param {Function|null} call async ({orgId, installId}) → body | fault
   */
  async function _probeIdentity(call) {
    // NOT ASKED, and deliberately: 0007 gives both parameters DEFAULT NULL and
    // answers a null-argument call `identity_unresolved`, so a client that
    // cannot name both halves of its identity already knows the answer and a
    // round trip would buy nothing. The answer is still routed through the
    // shared table rather than written here, so this shortcut can only ever
    // produce 'identity-unresolved' — never 'member', never 'revoked'.
    //
    // (The retired mesh controller DOES send the zero-argument call; FU-SY-7
    // pins that, for its own reason — proving the RPC is reachable and does not
    // raise PGRST202. This engine has no such question to answer, and a cycle in
    // this state has both halves skipped anyway.)
    if (typeof call !== 'function') {
      return _identity({
        state: 'identity_unresolved',
        checked: false,
        detail: 'no identity-status caller was available this cycle; entitlement was not confirmed',
      });
    }
    if (!_nonEmptyString(input.orgId) || !_nonEmptyString(input.installId)) {
      return _identity({
        state: 'identity_unresolved',
        checked: false,
        detail: 'this device has no resolved org/install identity to ask about; entitlement was not confirmed',
      });
    }

    let answer;
    try {
      answer = await call({ orgId: input.orgId, installId: input.installId });
    } catch (error) {
      return _identity({
        checked: true,
        detail: `the identity-status probe failed: ${_reasonOf(error)}`,
        code: _codeOf(error, CODES.IDENTITY_PROBE_FAILED),
      });
    }

    if (isLiveCallFault(answer)) {
      return _identity({
        checked: true,
        detail: answer.message,
        code: answer.code,
      });
    }

    const state = identityStateOf(answer);
    if (state === null) {
      return _identity({
        checked: true,
        detail: 'the identity-status RPC answered with a body carrying no state; entitlement was not confirmed',
        code: CODES.IDENTITY_PROBE_FAILED,
      });
    }
    const body = Array.isArray(answer) ? answer[0] : answer;
    return _identity({
      state,
      checked: true,
      evidenceWriter: !!(body && body.evidence_writer === true),
    });
  }

  async function runOnce() {
    const startedAt = nowFn();
    const summary = {
      startedAt,
      finishedAt: null,
      role: role.role,
      deviceId: role.deviceId,
      orgId: _nonEmptyString(input.orgId) ? input.orgId : null,
      // GW-2: present on EVERY return path below, including the two early ones.
      // A consumer that has to ask "did this summary come from a build that
      // probes?" is a consumer that will eventually guess, and guessing green is
      // the defect this field exists to close.
      identity: null,
      push: null,
      pull: null,
    };

    // A scripted transport needs no live caller. The three are decided
    // INDEPENDENTLY so a test can script one and exercise the others' real
    // wiring.
    const scriptedPush = typeof input.drainImpl === 'function';
    const scriptedPull = typeof input.pullImpl === 'function';
    const scriptedIdentity = typeof input.identityImpl === 'function';

    // ---- Session, once, for both halves. -----------------------------------
    const session = await _probeToken();
    if (!session.ok) {
      summary.identity = _identity({
        state: 'identity_unresolved',
        checked: false,
        detail: session.detail,
      });
      summary.push = _skipped(CODES.NO_SESSION, session.detail);
      summary.pull = _skipped(CODES.NO_SESSION, session.detail);
      summary.finishedAt = nowFn();
      lastRun = Object.freeze(summary);
      return lastRun;
    }

    // ---- The live callers, built once, fail-closed on a refused config. ----
    const faults = [];
    let callRpc = null;
    let callPull = null;
    let callIdentityStatus = null;
    let configRefusal = null;
    try {
      if (!scriptedPush) {
        const built = makeCallRpc({
          config: input.config,
          getAccessToken: input.getAccessToken,
          fetchImpl: input.fetchImpl,
        });
        // Observe the typed fault the push transport cannot carry. The value is
        // passed through UNCHANGED — wrapping must never alter what the
        // transport sees, only what the operator can read.
        callRpc = async (request) => {
          const answer = await built(request);
          if (isLiveCallFault(answer)) faults.push({ code: answer.code, status: answer.status, message: answer.message });
          return answer;
        };
      }
      if (!scriptedPull) {
        callPull = makeCallPull({
          config: input.config,
          getAccessToken: input.getAccessToken,
          fetchImpl: input.fetchImpl,
        });
      }
      if (!scriptedIdentity) {
        callIdentityStatus = makeCallIdentityStatus({
          config: input.config,
          getAccessToken: input.getAccessToken,
          fetchImpl: input.fetchImpl,
        });
      }
    } catch (error) {
      configRefusal = _skipped(_codeOf(error, CODES.CONFIG_REFUSED), _reasonOf(error));
    }

    if (configRefusal) {
      // A device with no usable relay config has no cloud to ask, so the probe
      // is not attempted — and the summary says so rather than leaving the
      // field null for a consumer to interpret.
      summary.identity = _identity({
        state: 'identity_unresolved',
        checked: false,
        detail: configRefusal.detail,
        code: configRefusal.skipped,
      });
      summary.push = configRefusal;
      summary.pull = configRefusal;
      summary.finishedAt = nowFn();
      lastRun = Object.freeze(summary);
      return lastRun;
    }

    const drain = typeof input.drainImpl === 'function' ? input.drainImpl : drainOutbox;
    const pull = typeof input.pullImpl === 'function' ? input.pullImpl : pullObservations;

    // ---- GW-2: ENTITLEMENT, BEFORE EITHER HALF. ----------------------------
    const identity = await _probeIdentity(scriptedIdentity ? input.identityImpl : callIdentityStatus);
    summary.identity = identity;

    if (identity.verdict === IDENTITY_VERDICT.REVOKED) {
      // The server said it explicitly. Skip BOTH halves and call no transport:
      // a push would be refused row by row (spending retry budget toward dead
      // letters) and a pull would return the same empty page that started this
      // whole defect. `detail` names the state so the renderer can distinguish
      // "you were removed from the organization" from "this Mac was revoked".
      const detail = identity.state === 'device_revoked'
        ? 'the cloud reports this device as revoked (device_revoked); sync is refused until it is enrolled again'
        : 'the cloud reports this membership as revoked (membership_revoked); sync is refused until the organization re-invites this account';
      summary.push = _skipped(CODES.IDENTITY_REVOKED, detail);
      summary.pull = _skipped(CODES.IDENTITY_REVOKED, detail);
      summary.finishedAt = nowFn();
      lastRun = Object.freeze(summary);
      return lastRun;
    }

    // 'identity-unresolved' DELIBERATELY FALLS THROUGH. A probe that could not
    // answer is not evidence of removal, and refusing to sync on one flaky RPC
    // would turn a transient fault into a self-inflicted outage — RLS is the
    // real boundary either way. What the unresolved verdict costs is the right
    // to call the cycle a success; the renderer enforces that, not the halves.

    // ---- PUSH half. --------------------------------------------------------
    if (role.role !== ROLE_ADMIN_WRITER) {
      summary.push = _skipped(
        CODES.DEVICE_PULL_ONLY,
        `this device is pull-only (${role.reason}); §D permits publication only from the designated admin-writer device`,
      );
    } else if (!_nonEmptyString(input.orgId)) {
      summary.push = _skipped(CODES.ORG_UNRESOLVED, 'no orgId is configured; the push RPC requires one');
    } else if (!_nonEmptyString(input.installId)) {
      summary.push = _skipped(CODES.INSTALL_UNRESOLVED, 'no installId is configured; the push RPC requires the §D device context');
    } else {
      try {
        const drained = await drain(db, {
          callRpc,
          orgId: input.orgId,
          installId: input.installId,
          now: nowFn(),
          syncOrigin: input.syncOrigin,
          limit: input.pushLimit,
          maxBatches: input.maxBatches,
          preflight: {
            settings: input.settings,
            deviceId: input.deviceId,
            adminWriterDeviceId: input.adminWriterDeviceId,
            syncDenylist: input.syncDenylist,
            identityColumn: input.identityColumn,
            localPeerId: input.localPeerId,
          },
        });
        summary.push = drained;
      } catch (error) {
        summary.push = _failed(_codeOf(error, CODES.PUSH_FAILED), _reasonOf(error));
      }
    }

    if (faults.length > 0 && summary.push && typeof summary.push === 'object' && !Object.isFrozen(summary.push)) {
      // Only ever ADDS a diagnostic field to the transport's own summary object.
      summary.push.faults = faults;
    }

    // ---- PULL half. Attempted on EVERY device (§D). -------------------------
    if (!_nonEmptyString(input.orgId)) {
      summary.pull = _skipped(
        CODES.ORG_UNRESOLVED,
        'no orgId is configured; an unscoped pull would advance an org-keyed cursor over rows of unknown scope',
      );
    } else {
      try {
        summary.pull = await pull(db, {
          callPull,
          orgId: input.orgId,
          now: nowFn(),
          limit: input.pullLimit,
          maxBatches: input.maxBatches,
          resolveSubject: makeSubjectResolver({ db }),
        });
      } catch (error) {
        summary.pull = _failed(_codeOf(error, CODES.PULL_FAILED), _reasonOf(error));
      }
    }

    summary.finishedAt = nowFn();
    lastRun = Object.freeze(summary);
    return lastRun;
  }

  /**
   * The engine's state as plain data. READ-ONLY: it opens no transaction and
   * writes nothing. Safe to call from an IPC handler on any device, including
   * one that has never synced (every count reads 0 rather than throwing).
   *
   * @param {object} [dbOverride] a handle to read instead of the driver's own
   */
  function getStatus(dbOverride) {
    const handle = dbOverride && typeof dbOverride.prepare === 'function' ? dbOverride : db;
    const orgKey = orgKeyFor(input.orgId);
    const status = {
      role: role.role,
      deviceId: role.deviceId,
      adminWriterDeviceId: role.adminWriterDeviceId,
      orgId: _nonEmptyString(input.orgId) ? input.orgId : null,
      outbox: { pending: 0, in_flight: 0, acked: 0, dead_letter: 0 },
      deadLetters: 0,
      watermark: 0,
      pullCursor: 0,
      receipts: 0,
      quarantined: 0,
      lastRun,
      error: null,
    };

    try {
      const rows = handle.prepare('SELECT status, COUNT(*) AS n FROM sync_outbox GROUP BY status').all();
      for (const row of rows) {
        const name = row && row.status;
        if (OUTBOX_STATUSES.includes(name)) status.outbox[name] = Number(row.n) || 0;
      }
      status.deadLetters = status.outbox.dead_letter;
      status.watermark = getWatermark(handle);
      status.pullCursor = readCursor(handle, { orgId: input.orgId });
      const receipted = handle.prepare('SELECT COUNT(*) AS n FROM sync_local_receipts WHERE org_key = ?').get(orgKey);
      status.receipts = receipted ? Number(receipted.n) || 0 : 0;
      const quarantined = handle.prepare('SELECT COUNT(*) AS n FROM sync_pull_quarantine WHERE org_key = ?').get(orgKey);
      status.quarantined = quarantined ? Number(quarantined.n) || 0 : 0;
    } catch (error) {
      // A status read must never take the app down. The failure is REPORTED,
      // typed, next to whatever was read before it — never swallowed into
      // zeros that would read as "everything is fine".
      status.error = { code: CODES.STATUS_FAILED, detail: _reasonOf(error) };
    }

    return status;
  }

  /** The driver's static wiring, for diagnostics. Carries no secret. */
  function describe() {
    return {
      role: role.role,
      deviceId: role.deviceId,
      adminWriterDeviceId: role.adminWriterDeviceId,
      orgId: _nonEmptyString(input.orgId) ? input.orgId : null,
      hasInstallId: _nonEmptyString(input.installId),
    };
  }

  return { runOnce, getStatus, describe };
}

module.exports = {
  CODES,
  // Re-exported, NOT re-declared: one table, one guard, one set of verdict
  // strings for the engine, the retired mesh controller and every test.
  IDENTITY_VERDICT,
  SyncDriverError,
  makeSyncDriver,
};
