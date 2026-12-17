'use strict';

// ---------------------------------------------------------------------------
// electron/sync-cadence.js — U2 (internal-alpha campaign §4-U2): the ONE
// in-flight gate for "run the sync cycle", shared by EVERY caller.
//
// THIS IS THIN MAIN-PROCESS WIRING, NOT THE SYNC ENGINE. It knows nothing
// about v2:sync:runOnce, the driver, or settings — it takes an arbitrary
// async `runFn` and gives it exactly the scheduling property this unit needs:
//
//   * `runFn` NEVER runs concurrently with itself — for ANY mix of callers.
//     Luna round-1 finding 1: the gate used to cover only the cadence, so a
//     manually-pressed "Sync now" (which called the cycle body directly)
//     could overlap a cadence cycle. Both entry points now go through here,
//     and so must any future caller.
//
//   * `trigger()` — the fire-and-forget CADENCE entry (a scrape run reached a
//     terminal outcome). Landing while a cycle is in flight (or while a
//     follow-up is already queued) sets exactly ONE pending follow-up, never
//     a growing queue. Landing with nothing in flight starts a cycle now.
//
//   * `run()` — the AWAITED entry (the renderer's "Sync now"). If a cycle is
//     already in flight it JOINS that cycle and resolves with its result; it
//     never starts a second, concurrent one. With nothing in flight it starts
//     one and resolves with its result.
//
// THE OUTCOME-RECORDING INVARIANT THIS SHAPE PROTECTS (U1): every ATTEMPT
// that actually runs overwrites the recorded sync outcome. A call that is
// coalesced away (a `trigger()` folded into the pending follow-up) or joined
// (a `run()` that attached to the in-flight cycle) is NOT an attempt — it
// never invokes `runFn`, so it never touches the record. `stats()` exposes
// the counts that make that difference observable to tests without a spy on
// the cycle body itself.
//
// Kept dependency-free (no electron, no settings, no driver) so the gating
// behavior itself is unit-testable with a scripted `runFn` and no mocking of
// the app's IPC/driver machinery — see tests/sync-cadence-coalescing.test.js.
// ---------------------------------------------------------------------------

/**
 * @param {() => Promise<any>} runFn  the cycle body. A rejection is contained
 *   here (it can never leave the gate stuck, and the fire-and-forget
 *   `trigger()` path never surfaces an unhandled rejection); an awaited
 *   `run()` caller does get the rejection rethrown, since it asked for the
 *   result.
 * @returns {{trigger: () => void, run: () => Promise<any>, isRunning: () => boolean,
 *   isPending: () => boolean,
 *   stats: () => {triggers:number, runs:number, joined:number, coalesced:number}}}
 */
function makeCoalescedTrigger(runFn) {
  if (typeof runFn !== 'function') {
    throw new Error('makeCoalescedTrigger requires a runFn function');
  }

  // The single in-flight cycle, as a promise that NEVER rejects: it settles
  // to `{ok:true, value}` or `{ok:false, error}`. Keeping the shared promise
  // non-rejecting is what lets any number of callers (and the internal
  // follow-up chain) attach to it without manufacturing unhandled rejections
  // for the ones that never asked for the error.
  let inFlight = null;
  let pendingFollowup = false;

  const counts = { triggers: 0, runs: 0, joined: 0, coalesced: 0 };

  function _startCycle() {
    // Luna round-2 finding: the gate must be marked in flight BEFORE `runFn`
    // is invoked, not after. The previous shape built the settled promise from
    // an async IIFE and assigned `inFlight` to its result — but the IIFE body
    // runs synchronously up to its first `await`, so `runFn()` was already
    // executing while `inFlight` was still null. A caller reached SYNCHRONOUSLY
    // from inside `runFn` (a trigger fired on a code path the cycle itself
    // walks) therefore saw an idle gate and started a SECOND, concurrent cycle.
    //
    // So the placeholder is created and published first, and `runFn` is called
    // only afterwards. Any re-entrant `trigger()` now sees the gate running and
    // coalesces into the single pending follow-up; any re-entrant `run()` joins.
    let settleOutcome;
    const settled = new Promise((resolve) => { settleOutcome = resolve; });
    inFlight = settled;
    counts.runs += 1;

    // Ends this cycle. Ordering matches the shape this module has always had:
    // the gate is released BEFORE any follow-up starts (so the follow-up
    // becomes the new in-flight cycle rather than being blocked by the
    // finished one), and the pending flag is consumed BEFORE the follow-up
    // runs (so a trigger landing during the follow-up sets it again and gets
    // its own subsequent cycle, instead of being absorbed into the run in
    // flight). `settleOutcome` fires last, after the follow-up is in place.
    let finished = false;
    function _finish(outcome) {
      if (finished) return;
      finished = true;
      inFlight = null;
      if (pendingFollowup) {
        pendingFollowup = false;
        _startCycle();
      }
      settleOutcome(outcome);
    }

    let result;
    try {
      result = runFn();
    } catch (error) {
      // A runFn that throws SYNCHRONOUSLY must not wedge the gate. It is
      // folded into the same path as a rejected promise — deliberately NOT
      // released inline — so a sync throw and an async rejection settle the
      // cycle at the same point in the queue and callers cannot tell them
      // apart. (Note `_finish` may re-enter `_startCycle` for a follow-up;
      // `inFlight` is never reassigned after the top of this function, so the
      // follow-up's own bookkeeping is never clobbered on the way out.)
      result = Promise.reject(error);
    }
    Promise.resolve(result).then(
      (value) => _finish({ ok: true, value }),
      (error) => _finish({ ok: false, error })
    );
    return settled;
  }

  /**
   * Cadence entry — fire-and-forget, coalescing. Never throws, and never
   * hands back a promise a completion seam could forget to handle.
   */
  function trigger() {
    counts.triggers += 1;
    if (inFlight) {
      if (pendingFollowup) counts.coalesced += 1;
      pendingFollowup = true;
      return;
    }
    _startCycle();
  }

  /**
   * Awaited entry — joins the in-flight cycle when there is one, otherwise
   * starts one. Resolves with that cycle's own result; rejects only if the
   * cycle body itself rejected.
   */
  async function run() {
    let settled;
    if (inFlight) {
      counts.joined += 1;
      settled = inFlight;
    } else {
      settled = _startCycle();
    }
    const outcome = await settled;
    if (outcome.ok) return outcome.value;
    throw outcome.error;
  }

  return {
    trigger,
    run,
    isRunning: () => inFlight !== null,
    isPending: () => pendingFollowup,
    stats: () => ({ ...counts }),
  };
}

module.exports = { makeCoalescedTrigger };
