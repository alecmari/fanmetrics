'use strict';

// ---------------------------------------------------------------------------
// scheduled-capture-gate.js — SD-60 applied to the AUTO-SCRAPE SCHEDULER.
//
// ---------------------------------------------------------------------------
// WHAT THIS DECIDES
// ---------------------------------------------------------------------------
//
// Owner ruling SD-60: "exactly one evidence writer per org; the writer is the
// Mac mini or the owner's laptop." The capture-topology ruling puts the EXISTING
// scheduled-scrape mechanism on the mini rather than the laptop. So on a device
// that is enrolled in an org whose designated writer is some OTHER Mac, the
// unattended daily sweep must not fire — otherwise two machines collect the same
// evidence and only one of them may publish it.
//
// This gate governs the SCHEDULED loop and nothing else. A human clicking
// collect is not an evidence-writer question: manual capture stays exactly as it
// is, on every device, forever. The only thing this file can ever do is make
// FEWER scheduled runs happen; it has no path that adds, widens or accelerates
// collection.
//
// ---------------------------------------------------------------------------
// ONE DEFINITION OF THE ROLE
// ---------------------------------------------------------------------------
//
// The comparison that decides writer-vs-not lives in ONE place —
// `resolveDeviceRole` in ./outbox-preflight.js, which reads
// `deviceId === adminWriterDeviceId` and nothing else. This file CALLS it. It
// does not restate it, because a safety rule with two implementations is a rule
// with two behaviours, and the sync lane's is the one the cloud's own
// `devices.is_evidence_writer` (migrations 0007/0008) mirrors.
//
// ---------------------------------------------------------------------------
// PRE-ENROLLMENT COMPATIBILITY IS THE POINT, NOT A CONCESSION
// ---------------------------------------------------------------------------
//
// The owner's laptop is collecting today and must KEEP collecting until the mini
// actually holds the designation. So every state that is not a positive "this
// device is not the writer" fires exactly as it does today:
//
//   · sync switched off on this Mac        → FIRE (the device has no org lane)
//   · no cloud session / no orgId          → FIRE (not enrolled in anything)
//   · this device's identity unresolved    → FIRE (unknown, see below)
//   · no designation known locally         → FIRE (the org may be writerless,
//                                             or the roster was never read)
//   · designation known and it is us       → FIRE
//   · designation known and it is NOT us   → SKIP, E_SCHED_NOT_WRITER
//
// UNRESOLVED FIRES — deliberately, and it is the same doctrine GW-2 wrote into
// the sync driver for an identity probe that could not answer: a flaky read must
// not become a self-inflicted outage. The asymmetry with `resolveDeviceRole`'s
// own fail-CLOSED default is intentional and is about what is at stake on each
// side. There, an unresolved role means "do not PUBLISH to the cloud", and the
// cost of being wrong is another device's rows written under a bad identity —
// so it refuses. Here, an unresolved role means "do not COLLECT LOCALLY", and
// the cost of being wrong is a silent, permanent hole in the owner's own history
// that nothing ever backfills. Local collection is not cloud publication; RLS
// and the driver's own pull-only skip are still the real boundary on what
// LEAVES this Mac, and they are untouched by this file. A device that collects
// while unresolved still cannot publish while unresolved.
//
// PURE. No filesystem, no Electron, no store, no clock, no logging. The impure
// half — loading settings, the secret store and the device identity — stays in
// `ipc-handlers.js#_scheduledCaptureWriterGate`, which gathers those and hands
// them straight here.
// ---------------------------------------------------------------------------

const { resolveDeviceRole, ROLE_ADMIN_WRITER } = require('./outbox-preflight');

/** The one named reason a scheduled run is refused by this gate. */
const SCHED_NOT_WRITER = 'E_SCHED_NOT_WRITER';

function _allow(reason) {
  return Object.freeze({ allow: true, code: null, reason });
}

/**
 * Decide whether the auto-scrape scheduler may fire on THIS device.
 *
 * @param {object} [input]
 * @param {boolean} [input.inappSyncEnabled] the FU-SY-6 master switch, already
 *   resolved to a boolean by `_inappSyncEnabledFrom`.
 * @param {object|null} [input.wiring] the result of `resolveSyncWiring`, or
 *   `null` when it could not be derived at all.
 * @returns {{allow:boolean, code:string|null, reason:string}} frozen.
 */
function resolveScheduledCaptureGate(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const enabled = source.inappSyncEnabled === true;
  const wiring = source.wiring !== null && typeof source.wiring === 'object' ? source.wiring : null;

  if (!enabled) {
    return _allow('in-app sync is off on this Mac; the scheduler is not governed by an org designation');
  }
  if (!wiring) {
    return _allow('the sync identity could not be derived; an unresolved role fires rather than skips');
  }

  const orgId = typeof wiring.orgId === 'string' ? wiring.orgId.trim() : '';
  if (!orgId) {
    return _allow('this device is not enrolled in an organization; there is no designation to obey');
  }

  // THE ONE COMPARISON. `resolveDeviceRole` also reports WHICH of the two inputs
  // it actually had, which is how the unresolved states below are told apart
  // from a real "somebody else is the writer" answer.
  const role = resolveDeviceRole({
    deviceId: wiring.deviceId,
    adminWriterDeviceId: wiring.adminWriterDeviceId,
  });

  if (role.role === ROLE_ADMIN_WRITER) {
    return _allow(`this device is the designated evidence writer (${role.reason})`);
  }
  if (!role.deviceId) {
    return _allow('this device has no resolved identity; an unresolved role fires rather than skips');
  }
  if (!role.adminWriterDeviceId) {
    return _allow('no evidence-writer designation is known locally; nothing has taken the role from this device');
  }

  return Object.freeze({
    allow: false,
    code: SCHED_NOT_WRITER,
    reason:
      `this device is not the organization's designated evidence writer (${role.reason}); ` +
      'SD-60 permits exactly one scheduled collector per org. Manual collection is unaffected.',
  });
}

module.exports = { resolveScheduledCaptureGate, SCHED_NOT_WRITER };
