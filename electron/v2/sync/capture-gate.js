'use strict';

// Release 18 sync-wire: THE PRE-CUTOVER CAPTURE GATE (docs/PLAN-TEAM-SYNC.md,
// addendum 2026-10-26).
//
// The half-state it closes. Before the team cutover the main computer (the
// evidence writer) still builds FORMAT-1 base editions, which carry each
// artist's streaming and pitch rows. A service edition published before then
// (anyone's leased capture, CSV import, pitch write or reorganisation) lands
// on every Mac that receives service editions (all of them since fix round 3),
// and from that moment edition-receiver's formatDowngrade refuses every later
// format-1 base edition of that artist on those Macs: the artist's social
// numbers stop arriving until the cutover, and a teammate's capture can be
// replaced by the next format-1 base on the writer's own side of the story.
// (The writer's own seed copies are the one kind of pre-cutover service
// partition formatDowngrade lets a format-1 base replace: same writer, same
// rows. Fix round 1.)
//
// THE RULE (one rule, every install): no capture lease is taken on this Mac
// until THIS Mac has seen the team cut over. The main computer's own seed
// leases ("Publish streaming history to the team") are the only exception;
// they are what performs the cutover.
//   "seen the team cut over" =
//     - the persisted cutover record (team-flags.teamCutoverDone: written on the
//       main computer by markTeamCutoverDone after a seed with zero failures),
//       or the environment pair for dev and tests (teamCutoverInEffect); or
//     - this Mac has applied at least one FORMAT-2 base edition from the
//       writer (edition_reader_state as_of_json.__format = 2, written by
//       edition-apply for format-2 base applies only). That is how a reader
//       (the boss's Mac mini) learns it: the writer builds format 2 only after
//       its cutover record exists, and never goes back.
// Monotonic: once open, open for the life of this gate.
// Fix round 2: on the main computer before the cutover its own writes do not
// ask for a lease at all (edition-sync-service writerUnleased ->
// team-capture.teamLockApplies false); the gate still refuses anyone who asks.
//
// Pure: database, context, cutover record and writer label are injected
// (edition-sync-service wires the real ones; tests pass their own).

const { EDITION_FORMAT_SERVICE } = require('./edition-build');

const GATE_CODE = 'E_LEASE_PRE_CUTOVER';

/**
 * True when this Mac's reader state shows a base (artist) partition applied
 * from a format-2 edition. Org rows never carry the format; service
 * partitions ('artist:<id>:<service>') are not base editions. Never throws.
 */
function appliedFormat2Base(db) {
  if (!db || typeof db.prepare !== 'function') return false;
  let rows;
  try {
    rows = db.prepare("SELECT partition, as_of_json FROM main.edition_reader_state WHERE partition GLOB 'artist:*' AND partition NOT GLOB 'artist:*:*'").all();
  } catch (_) { return false; }
  for (const r of rows) {
    let a = null;
    try { a = JSON.parse((r && r.as_of_json) || '{}'); } catch (_) { a = null; }
    if (a && typeof a === 'object' && a.__format === EDITION_FORMAT_SERVICE) return true;
  }
  return false;
}

/**
 * A device label ("Alec’s MacBook Pro", "Al's Mac mini") -> the person's first
 * name, or null. Only the possessive form names a person: a label without one
 * ("Studio Mac", "Office iMac", "Office") is a place or a model, so the words
 * fall back to "the team owner" (fix round 1).
 */
function personOf(label) {
  if (typeof label !== 'string' || !label.trim()) return null;
  const m = /^(.+?)[’']s\b/.exec(label.trim());
  if (!m) return null;
  const who = m[1].trim().split(/\s+/)[0];
  return who && !/^(mac|macbook|imac|the|mac's|mac’s)$/i.test(who) ? who.slice(0, 60) : null;
}

/**
 * deps:
 *   getDb        () => this Mac's database (the reader state)
 *   getContext   async () => { isWriter } (the server-confirmed answer)
 *   cutoverDone  () => boolean, the persisted record (default team-flags.teamCutoverInEffect)
 *   writerLabel  () => the main computer's device label, or null
 * -> { check({ service, kind }), isOpen(), recheck(), onOpen(cb) }
 */
function createCaptureGate(deps = {}) {
  const cutoverDone = typeof deps.cutoverDone === 'function'
    ? deps.cutoverDone
    : () => require('./team-flags').teamCutoverInEffect(deps.env || process.env);
  let open = false;
  const listeners = new Set();

  function isOpen() {
    if (open) return true;
    let v = false;
    try { v = cutoverDone() === true; } catch (_) { v = false; }
    if (!v) { try { v = appliedFormat2Base(typeof deps.getDb === 'function' ? deps.getDb() : null); } catch (_) { v = false; } }
    if (v) open = true;
    return v;
  }

  /** Re-read now; tells the listeners when the gate has just opened. -> isOpen() */
  function recheck() {
    const was = open;
    const now = isOpen();
    if (!was && now) {
      for (const cb of [...listeners]) { try { cb(); } catch (_) { /* a listener never breaks the gate */ } }
    }
    return now;
  }

  /**
   * The lease manager's gate: null (go) or the refusal
   * { code: 'E_LEASE_PRE_CUTOVER', self, by } (self: this Mac is the main
   * computer; by: the main computer's person, for the words).
   */
  async function check({ kind = 'capture' } = {}) {
    if (kind === 'seed') return null;
    if (recheck()) return null;
    let ctx = null;
    try { ctx = typeof deps.getContext === 'function' ? await deps.getContext() : null; } catch (_) { ctx = null; }
    const self = !!(ctx && ctx.isWriter === true);
    let by = null;
    if (!self) { try { by = personOf(typeof deps.writerLabel === 'function' ? deps.writerLabel() : null); } catch (_) { by = null; } }
    return { code: GATE_CODE, self, by };
  }

  function onOpen(cb) {
    if (typeof cb !== 'function') return () => {};
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  return { check, isOpen, recheck, onOpen };
}

module.exports = { createCaptureGate, appliedFormat2Base, personOf, GATE_CODE };
