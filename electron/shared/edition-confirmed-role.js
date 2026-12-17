'use strict';

// fix16 w-capture: is this Mac a CONFIRMED edition reader?
//
// The edition sync host learns the role from the server. ipc-handlers.js
// remembers every server-confirmed role in <userData>/edition-last-role.json
// (on each status broadcast and each owner-tool guard call) and deletes the file
// when this Mac leaves the team on purpose (sign-out, revocation, sharing off).
//
// This reader is deliberately STRICTER than the owner-tool guard in
// ipc-handlers.js (_guardRememberedRole fails closed on a damaged file). It is
// used where a wrong "reader" answer would silently stop the writer collecting:
// the scheduled sweep, the after-scrape sync, and the capture import. So only a
// clean, positive "reader" counts. No file, a damaged file or an unknown role
// keeps today's behaviour. A live host role, when the caller has one, wins.
//
// Pure apart from one file read and an in-memory note of the live role seen in
// this launch (1.8.4). Never throws, never writes files.

const fs = require('fs');
const path = require('path');

const EDITION_LAST_ROLE_FILE = 'edition-last-role.json';

/** 'reader' | 'writer' from a cleanly readable role file; null otherwise. */
function readConfirmedRole(userDataDir) {
  if (typeof userDataDir !== 'string' || !userDataDir) return null;
  let raw;
  try {
    raw = fs.readFileSync(path.join(userDataDir, EDITION_LAST_ROLE_FILE), 'utf8');
  } catch (_) {
    return null;
  }
  try {
    const o = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
    return o && (o.role === 'reader' || o.role === 'writer') ? o.role : null;
  } catch (_) {
    return null;
  }
}

/**
 * @param {object} [opts]
 * @param {string} [opts.userDataDir] where edition-last-role.json lives
 * @param {string} [opts.hostRole] the live edition host role, when known
 * @returns {boolean} true only for a confirmed reader
 */
function isConfirmedReader({ userDataDir, hostRole } = {}) {
  if (hostRole === 'writer') return false;
  if (hostRole === 'reader') return true;
  return readConfirmedRole(userDataDir) === 'reader';
}

// ── 1.8.4 collector mode: is the collector Mac STILL the writer? ────────────
// The collector gate (electron/main.js _collectorWriterGate, and Status) must
// not trust a remembered 'writer' forever: the owner may have moved the writer
// to another Mac while this one was offline. It accepts either
//   · the team server answering 'writer' in THIS launch within the limit
//     (noted here, in memory, with the answer's time, by ipc-handlers.js), or
//   · a role file saying 'writer' whose `at` is at most COLLECTOR_ROLE_MAX_AGE_MS
//     old. ipc-handlers.js sets `at` to the heartbeat's last real server answer
//     (lastOkAt), so this is "last heard from the team server".
// Ten days: a weekly collector that was offline for a whole week still sweeps
// on its next scheduled day; one that has not heard from the team for longer
// stops and says so on Status. A live 'reader' always refuses.
const COLLECTOR_ROLE_MAX_AGE_MS = 10 * 24 * 60 * 60 * 1000;

let _liveRole = null;
let _liveAtMs = null;
/**
 * Record a role the team server answered in this launch ('reader' | 'writer')
 * with the time of that answer (the heartbeat's lastOkAt). Only a real server
 * answer is noted (ipc-handlers.js); an offline or failing beat is not.
 */
function noteLiveRole(role, atMs = Date.now()) {
  if (role !== 'reader' && role !== 'writer') return;
  _liveRole = role;
  _liveAtMs = Number.isFinite(atMs) ? atMs : null;
}
/** The live host role seen in this launch, or null. */
function liveRole() { return _liveRole; }

/** { role, atMs } from a cleanly readable role file; null otherwise (atMs null when absent). */
function readConfirmedRoleRecord(userDataDir) {
  if (typeof userDataDir !== 'string' || !userDataDir) return null;
  let o;
  try {
    o = JSON.parse(String(fs.readFileSync(path.join(userDataDir, EDITION_LAST_ROLE_FILE), 'utf8')).replace(/^\uFEFF/, ''));
  } catch (_) {
    return null;
  }
  if (!o || (o.role !== 'reader' && o.role !== 'writer')) return null;
  const atMs = typeof o.at === 'string' ? Date.parse(o.at) : NaN;
  return { role: o.role, atMs: Number.isFinite(atMs) ? atMs : null };
}

/**
 * May the collector Mac sweep as the team's writer? Fails closed.
 * → { ok, role:'writer'|'reader'|null, why:'live'|'fresh'|'reader'|'stale'|'none' }
 */
function collectorWriterVerdict({ userDataDir, nowMs = Date.now(), live = _liveRole, liveAtMs = _liveAtMs } = {}) {
  if (live === 'reader') return { ok: false, role: 'reader', why: 'reader' };
  // A live 'writer' counts only while that answer is itself fresh: a Mac left
  // open but offline for longer than the limit stops, exactly like a restarted one.
  if (live === 'writer' && Number.isFinite(liveAtMs) && nowMs - liveAtMs <= COLLECTOR_ROLE_MAX_AGE_MS) {
    return { ok: true, role: 'writer', why: 'live' };
  }
  const rec = readConfirmedRoleRecord(userDataDir);
  if (!rec) return { ok: false, role: null, why: 'none' };
  if (rec.role === 'reader') return { ok: false, role: 'reader', why: 'reader' };
  const fresh = rec.atMs !== null && nowMs - rec.atMs <= COLLECTOR_ROLE_MAX_AGE_MS && rec.atMs <= nowMs + 86400000;
  return fresh ? { ok: true, role: 'writer', why: 'fresh' } : { ok: false, role: 'writer', why: 'stale' };
}

/** Forget the live role (sign-out, leaving the team, sharing switched off). */
function forgetLiveRole() { _liveRole = null; _liveAtMs = null; }
function _resetLiveRoleForTests() { forgetLiveRole(); }

module.exports = {
  EDITION_LAST_ROLE_FILE,
  COLLECTOR_ROLE_MAX_AGE_MS,
  readConfirmedRole,
  readConfirmedRoleRecord,
  isConfirmedReader,
  noteLiveRole,
  forgetLiveRole,
  liveRole,
  collectorWriterVerdict,
  _resetLiveRoleForTests,
};
