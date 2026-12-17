'use strict';

// PLAN-TEAM-SYNC §5.3b, review 6 F3: the LOCAL mutex between an owner bundle
// (team/bundle-run) and this Mac's base / service publishers.
//
//   publish(partitions, fn)   a publisher's run. `partitions` are the local
//                             partitions it may publish ('artist:<acc>',
//                             'artist:<acc>:<svc>'), or null for "any" (a base
//                             cycle). Waits while a bundle covering any of
//                             them is running here, then runs fn.
//   exclusive(partitions, fn) a bundle's local run (snapshot, tool, build,
//                             bundle_commit, outcome) or its resume. Waits for
//                             another bundle, then blocks new overlapping
//                             publishes and waits for every in-flight
//                             overlapping one to finish before fn runs.
//
// So a base cycle that started before a merge never publishes one half of it
// (the merged target while the alias still stands), and none starts while the
// bundle runs. After the run, an 'unknown' bundle stays out of the publishers
// through the journal hold (bundle-journal covers / isHeld) until it resolves.
//
// One gate per process in the app (defaultGate); tests give each simulated Mac
// its own.

function overlaps(a, b) {
  if (!a || !b) return true;
  for (const x of a) if (b.has(x)) return true;
  return false;
}

function createPublishGate() {
  const running = new Set();
  let bundle = null;
  let waiters = [];
  function wake() { const ws = waiters; waiters = []; for (const w of ws) w(); }
  async function until(pred) {
    while (!pred()) await new Promise((r) => { waiters.push(r); });
  }
  const setOf = (parts) => (Array.isArray(parts) ? new Set(parts.map(String)) : null);

  async function publish(partitions, fn) {
    const parts = setOf(partitions);
    await until(() => !bundle || !overlaps(bundle.parts, parts));
    const e = { parts };
    running.add(e);
    try { return await fn(); } finally { running.delete(e); wake(); }
  }

  async function exclusive(partitions, fn) {
    const parts = setOf(partitions);
    await until(() => !bundle);
    bundle = { parts };
    try {
      await until(() => ![...running].some((e) => overlaps(e.parts, parts)));
      return await fn();
    } finally { bundle = null; wake(); }
  }

  /** True while a publish of `partitions` would have to wait. */
  function blocked(partitions) { return !!bundle && overlaps(bundle.parts, setOf(partitions)); }

  return Object.freeze({ publish, exclusive, blocked, busy: () => running.size > 0 || !!bundle });
}

let _default = null;
function defaultGate() {
  if (!_default) _default = createPublishGate();
  return _default;
}

module.exports = { createPublishGate, defaultGate };
