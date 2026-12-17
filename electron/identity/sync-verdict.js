'use strict';

// THE ONE ANSWER TO "DID A SYNC CYCLE GENUINELY COMPLETE?" (R15).
//
// WHY THIS IS ITS OWN MODULE. Two callers need the verdict and they must not
// each have an opinion: the acceptance harness
// (scripts/two-instance/run-inapp-identity.cjs) decides whether the live run is
// green, and `finalizeLegacyMigration` decides whether the legacy pairing entry
// may finally be deleted. A second copy of this rule is a second definition of
// "green", and the deletion is irreversible — the first divergence between the
// two copies is a profile that lost its legacy entry on the strength of a run
// that never actually pushed or pulled anything.
//
// ── THE SILENT-PASS TRAP, RESTATED IN CODE ──────────────────────────────────
//
// `runOnce()` NEVER THROWS for a missing identity. An unwired device returns a
// perfectly well-formed summary whose halves are typed SKIPS
// (sync-driver.js:333-380). So every one of these phrasings is a false green:
//
//   summary != null                      ← an unwired device returns one
//   !summary.error                       ← there is no error to find
//   summary.push.outcome !== 'failed'    ← a SKIP is not a failure
//
// The only honest question is whether THIS DEVICE'S ROLE genuinely completed a
// half: a writer must have ACKED a push, a pull-only device must have APPLIED or
// RECEIVED a pull. And a disqualifying skip on EITHER half fails the whole
// verdict even when the other half completed, because those three codes mean the
// identity did not resolve — which is the thing being judged.

// The typed skips R15 counts as FAILURES. The first three are exactly the shape
// a completely unwired device produces.
//
// E_SYNC_IDENTITY_REVOKED (GW-2, added 2026-08-10) joins them for the same
// reason, and is named here as DEFENCE IN DEPTH rather than as the load-bearing
// guard. A revoked cycle skips BOTH halves, so the completion floor below
// (acked / applied / received >= 1) already denies it a spendable green proof —
// the adversarial verification of GW-2 measured exactly that and confirmed no
// revoked cycle can satisfy `identity:migrate`. But "it cannot pass because it
// happens to reach no floor" is an accident of arithmetic, while "it cannot pass
// because the code says the identity did not resolve" is the rule this list
// exists to state. A future half that reported a partial count alongside a
// revocation would slip through the arithmetic and must not slip through the
// rule.
const DISQUALIFYING_SKIPS = Object.freeze([
  'E_SYNC_ORG_UNRESOLVED',
  'E_SYNC_INSTALL_UNRESOLVED',
  'E_SYNC_CONFIG_REFUSED',
  'E_SYNC_IDENTITY_REVOKED',
]);

/**
 * Normalize one half of a `runOnce()` summary.
 *
 * `completed` sums the three fields a genuinely-finished half reports (`acked`
 * for push, `applied`/`received` for pull) rather than naming one per role, so a
 * half that reports its work under a different one of those names is still
 * counted honestly.
 *
 * @param {object|null} half
 * @returns {{outcome:'absent'|'skipped'|'failed'|'ran', code:string|null, completed:number}}
 */
function halfOutcome(half) {
  if (!half || typeof half !== 'object') return { outcome: 'absent', code: null, completed: 0 };
  if (half.outcome === 'skipped') return { outcome: 'skipped', code: half.skipped || null, completed: 0 };
  if (half.outcome === 'failed') return { outcome: 'failed', code: half.failed || null, completed: 0 };
  const completed = Number(half.acked || 0)
    + Number(half.applied || 0)
    + Number(half.received || 0);
  return { outcome: 'ran', code: null, completed };
}

/**
 * The R15 verdict, computed from a `runOnce()` summary and nothing else.
 *
 * @param {object|null} summary  the value `driver.runOnce()` resolved to
 * @returns {{green:boolean, reasons:string[], push:object, pull:object, role:string|null}}
 */
function judgeSyncSummary(summary) {
  const push = halfOutcome(summary && summary.push);
  const pull = halfOutcome(summary && summary.pull);
  const reasons = [];

  if (!summary || typeof summary !== 'object') {
    return { green: false, reasons: ['no sync summary was supplied, so no half can be shown to have completed'], push, pull, role: null };
  }

  for (const [name, half] of [['push', push], ['pull', pull]]) {
    if (half.outcome === 'skipped' && DISQUALIFYING_SKIPS.includes(half.code)) {
      reasons.push(`${name} was skipped with ${half.code}, which R15 counts as a FAILURE — the identity did not resolve`);
    }
    if (half.outcome === 'failed') {
      reasons.push(`${name} FAILED with ${half.code}`);
    }
  }

  const isWriter = summary.role === 'admin-writer';
  if (isWriter) {
    if (push.completed < 1) {
      reasons.push(`this device is the admin-writer, so acceptance requires push acked >= 1; got ${push.completed}`);
    }
  } else if (pull.completed < 1) {
    reasons.push(`this device is pull-only, so acceptance requires pull applied/received >= 1; got ${pull.completed}`);
  }

  return { green: reasons.length === 0, reasons, push, pull, role: summary.role || null };
}

// ── THE RECORDED OUTCOME, AND WHY THE VERDICT IS NOT ENOUGH ─────────────────
//
// `judgeSyncSummary` answers "did THIS cycle complete a half?". It cannot answer
// the two questions the irreversible deletion actually depends on:
//
//   1. IS THIS THE LATEST ATTEMPT?  A summary is a value. Held in a variable
//      that only the SUCCESS path writes, a green run followed by a failing one
//      leaves the green one standing, and the deletion is then paid for with a
//      run that has since stopped working. "It worked an hour ago" is not "it
//      works", and the legacy entry does not come back.
//
//   2. WHOSE ATTEMPT WAS IT?  A summary carries `orgId`, but the identity a
//      profile syncs under is `{orgId, installId}` — and `installId` is the
//      devices-row key the cloud's writer authority is keyed on. Re-establishing
//      an identity mints a new install id against the SAME org, so an org check
//      alone lets a proof earned by the previous enrolment be spent by the new
//      one.
//
// Both are closed by recording an OUTCOME rather than a summary: every attempt
// overwrites it — success and failure alike — and each record carries the wiring
// it ran under. A failure record then refuses exactly like an absent one, and a
// record from another identity refuses like a foreign one.

const SYNC_OUTCOME_STATUS = Object.freeze({ OK: 'ok', ERROR: 'error' });

// A driver rejection with no typed code of its own. The MESSAGE is deliberately
// not kept: this record is read back into an IPC response, and a raw error
// message from the transport layer is the one string in this path that could
// carry a URL or a header fragment. The code is all a caller needs to act.
const UNTYPED_RUN_FAILURE = 'E_SYNC_RUN_FAILED';

function _str(value) {
  return (typeof value === 'string' && value !== '') ? value : null;
}

/**
 * Record the outcome of ONE `v2:sync:runOnce` attempt, bound to the identity it
 * ran under.
 *
 * Called on EVERY attempt, from every path. A caller that records only its
 * successes has re-created the defect this record exists to close.
 *
 * @param {object} input
 * @param {object|null} [input.summary]  what `driver.runOnce()` resolved to
 * @param {Error|null}  [input.error]    what it rejected with, if it did
 * @param {object|null} [input.wiring]   the resolved sync wiring at record time
 * @param {string|null} [input.at]       ISO timestamp; defaults to now
 * @returns {object} a frozen, secret-free outcome record
 */
function recordSyncOutcome(input = {}) {
  const { summary = null, error = null, wiring = null, at = null } = input || {};
  const failed = !!error;
  return Object.freeze({
    status: failed ? SYNC_OUTCOME_STATUS.ERROR : SYNC_OUTCOME_STATUS.OK,
    summary: failed ? null : (summary || null),
    errorCode: failed ? (_str(error && error.code) || UNTYPED_RUN_FAILURE) : null,
    boundTo: Object.freeze({
      orgId: _str(wiring && wiring.orgId),
      installId: _str(wiring && wiring.installId),
    }),
    recordedAt: _str(at) || new Date().toISOString(),
  });
}

/**
 * The full gate an irreversible finalization must pass: the LATEST recorded
 * attempt succeeded, that attempt genuinely completed a half, and it was made
 * under the identity this profile is wired to right now.
 *
 * @param {object|null} record         the value `recordSyncOutcome` produced
 * @param {object|null} currentWiring  `{orgId, installId}` as derived right now
 * @returns {{green:boolean, reasons:string[]}}
 */
function judgeSyncOutcome(record, currentWiring) {
  if (!record || typeof record !== 'object' || !record.status) {
    return {
      green: false,
      reasons: ['no sync outcome has been recorded in this process, so nothing has been shown to work'],
    };
  }

  if (record.status !== SYNC_OUTCOME_STATUS.OK) {
    return {
      green: false,
      reasons: [`the most recent sync attempt FAILED with ${record.errorCode || UNTYPED_RUN_FAILURE}; a NEWLY green run is required`],
    };
  }

  const reasons = judgeSyncSummary(record.summary).reasons.slice();

  // THE IDENTITY BINDING. Absent is refused as firmly as mismatched: an unbound
  // record is one whose identity nothing captured, and accepting it would be
  // accepting a proof that cannot be attributed.
  const bound = record.boundTo || {};
  const current = currentWiring || {};
  if (!_str(bound.orgId) || !_str(bound.installId)) {
    reasons.push('the recorded sync outcome is not bound to an identity, so it cannot be shown to be this profile\'s');
  } else if (bound.orgId !== _str(current.orgId) || bound.installId !== _str(current.installId)) {
    reasons.push(
      `the recorded sync outcome was produced under a different identity (org ${bound.orgId} / install ${bound.installId}) than this device is wired to now (org ${_str(current.orgId)} / install ${_str(current.installId)})`,
    );
  }

  return { green: reasons.length === 0, reasons };
}

module.exports = {
  DISQUALIFYING_SKIPS,
  SYNC_OUTCOME_STATUS,
  UNTYPED_RUN_FAILURE,
  halfOutcome,
  judgeSyncSummary,
  recordSyncOutcome,
  judgeSyncOutcome,
};
