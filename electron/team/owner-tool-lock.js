'use strict';

// Review 9 F1: ONE process-wide owner-tool / settle mutex.
//
// Two owner tools used to deadlock: a tool holding its own per-artist lock
// settled an earlier pending bundle by waiting on THAT bundle's artists, while
// another tool, holding one of those, waited on the first tool's. The rule now,
// for every owner tool (merge, move, pitch move), every Undo and the settle
// tick:
//
//   1. this mutex FIRST (before any per-artist scrape-gate lock);
//   2. then, inside it, the FULL per-artist lock set -- the tool's artists plus
//      the artists of any pending bundle it must settle -- in ONE sorted,
//      all-or-nothing, bounded acquisition (scrape-gate withAccountsQuiesced);
//   3. nothing below takes another per-artist lock (bundle-run's quiesce dep is
//      quiesceHeld: it only checks that the ids are already held).
//
// So no lock is ever awaited while another is held out of order, and every
// wait is bounded: a busy lock (another change, or a capture still running)
// is an honest "busy" refusal and nothing changes.

const DASH = '—';
const TOOL_WAIT_MS = 120000;   // another owner tool finishing (network included)
const LOCK_WAIT_MS = 45000;    // a single-artist data fix finishing
const DRAIN_MS = 30000;        // a capture asked to stop

let _busy = false;
const _queue = [];
let _held = null; // Set of account ids held by the mutex holder

function _gate(opts) { return (opts && opts.gate) || require('../scrape-gate'); }

/** -> Promise<boolean>: true once this caller holds the mutex (false: not within waitMs). */
function _take(waitMs) {
  if (!_busy) { _busy = true; return Promise.resolve(true); }
  if (!(waitMs > 0)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const w = { resolve, done: false, timer: null };
    w.timer = setTimeout(() => {
      if (w.done) return;
      w.done = true;
      const i = _queue.indexOf(w);
      if (i >= 0) _queue.splice(i, 1);
      resolve(false);
    }, waitMs);
    if (w.timer && typeof w.timer.unref === 'function') w.timer.unref();
    _queue.push(w);
  });
}

function _give() {
  while (_queue.length) {
    const w = _queue.shift();
    if (w.done) continue;
    w.done = true;
    clearTimeout(w.timer);
    w.resolve(true); // handed over: still busy
    return;
  }
  _busy = false;
}

function _ids(list) {
  return [...new Set((list || []).filter((a) => typeof a === 'string' && a))]
    .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
}

function _pending(deps) {
  try { return require('./bundle-run').pendingAccountIds(deps || {}); } catch (_) { return []; }
}

function _name(nameOf, id) {
  try { const n = typeof nameOf === 'function' ? nameOf(id) : null; if (n) return String(n); } catch (_) { /* fall through */ }
  return 'one of these artists';
}

/** The refusal words for a busy lock: nothing changed. */
function busyWords(label, why, nameOf) {
  const what = label || 'This change';
  if (why && why.code === 'E_CAPTURE_BUSY') {
    // r10: captures this call asked to stop before it gave up are named; the
    // data is untouched, but "nothing was changed" would hide the stopped capture.
    const stopped = Array.isArray(why.stopped) ? why.stopped : [];
    if (stopped.length) {
      const names = stopped.map((id) => _name(nameOf, id)).join(', ');
      return `${what} did not run: a capture for ${_name(nameOf, why.accountId)} is still running. The capture for ${names} was stopped to make room ${DASH} run it again. No data was changed.`;
    }
    return `${what} did not run: a capture for ${_name(nameOf, why.accountId)} is still running. Nothing was changed ${DASH} try again when it finishes.`;
  }
  if (why && why.code === 'E_LOCK_BUSY') {
    return `${what} did not run: another change to ${_name(nameOf, why.accountId)} is still running. Nothing was changed ${DASH} try again in a moment.`;
  }
  return `${what} did not run: another reorganisation is still running on this computer. Nothing was changed ${DASH} try again when it finishes.`;
}

/**
 * runOwnerTool(accountIds, fn, { label, deps, nameOf, waitMs, lockWaitMs, drainTimeoutMs, gate })
 * fn(heldIds) runs holding the mutex and every per-artist lock in
 * accountIds ∪ the pending bundle's artists.
 * -> fn's value | { ok: false, code: 'E_OWNER_TOOL_BUSY' | 'E_LOCK_BUSY' | 'E_CAPTURE_BUSY', busy: true, nothingChanged: true, error }
 */
async function runOwnerTool(accountIds, fn, opts = {}) {
  const nameOf = opts.nameOf || (opts.deps && opts.deps.nameOf);
  const got = await _take(opts.waitMs !== undefined ? opts.waitMs : TOOL_WAIT_MS);
  if (!got) {
    return { ok: false, busy: true, nothingChanged: true, code: 'E_OWNER_TOOL_BUSY', error: busyWords(opts.label, null, nameOf) };
  }
  try {
    const all = _ids([...(accountIds || []), ..._pending(opts.deps)]);
    const r = await _gate(opts).withAccountsQuiesced(all, async (held) => {
      _held = new Set(held);
      try { return await fn(held); } finally { _held = null; }
    }, {
      lockWaitMs: opts.lockWaitMs !== undefined ? opts.lockWaitMs : LOCK_WAIT_MS,
      drainTimeoutMs: opts.drainTimeoutMs !== undefined ? opts.drainTimeoutMs : DRAIN_MS,
      cancelScrapes: true,
    });
    if (!r.ok) return { ok: false, busy: true, nothingChanged: true, code: r.code, ...(Array.isArray(r.stopped) && r.stopped.length ? { stoppedCaptures: r.stopped.slice() } : {}), error: busyWords(opts.label, r, nameOf) };
    return r.value;
  } finally {
    _give();
  }
}

/**
 * settleBundle(deps, opts): the settle tick. Never waits: the mutex busy (a
 * tool is running and settles first), a lock busy or a capture running on one
 * of the bundle's artists (it is NOT cancelled) -> skipped until the next tick.
 * -> resumeBundle's answer | { ok: false, done: false, waiting: true, code, words }
 */
async function settleBundle(deps = {}, opts = {}) {
  const bundleRun = require('./bundle-run');
  const waiting = (code) => ({ ok: false, done: false, waiting: true, code, words: bundleRun.WORDS.unknown });
  const got = await _take(opts.waitMs || 0);
  if (!got) return waiting('E_BUNDLE_RUNNING');
  try {
    const all = _ids(_pending(deps));
    const r = await _gate(opts).withAccountsQuiesced(all, async (held) => {
      _held = new Set(held);
      try { return await bundleRun.resumeBundle(deps); } finally { _held = null; }
    }, { lockWaitMs: opts.lockWaitMs || 0, drainTimeoutMs: 0, cancelScrapes: false });
    if (!r.ok) return waiting(r.code);
    return r.value;
  } finally {
    _give();
  }
}

/**
 * runExclusive(fn, { label, waitMs }): fn() under the owner-tool mutex only
 * (no per-artist lock: fn may take ONE itself, e.g. removing an artist). No
 * tool runs and no bundle settles meanwhile, so a check of the pending bundle
 * inside fn stays true until fn is done.
 */
async function runExclusive(fn, opts = {}) {
  const got = await _take(opts.waitMs !== undefined ? opts.waitMs : TOOL_WAIT_MS);
  if (!got) return { ok: false, busy: true, nothingChanged: true, code: 'E_OWNER_TOOL_BUSY', error: busyWords(opts.label, null, null) };
  try { return await fn(); } finally { _give(); }
}

/**
 * bundle-run's quiesce dep: the locks were all taken up front, so this only
 * checks that every id is already held. Anything else is a wiring defect and
 * throws (never a lock taken while others are held).
 */
function quiesceHeld(ids, fn) {
  const missing = (ids || []).filter((a) => typeof a === 'string' && a && !(_held && _held.has(a)));
  if (missing.length) {
    return Promise.reject(Object.assign(new Error('an owner change tried to lock artists it does not hold'), { code: 'E_LOCK_ORDER' }));
  }
  return Promise.resolve().then(fn);
}

/** The per-artist locks the mutex holder holds (tests / bundle-run's `quiesced`). */
function heldIds() { return _held ? [..._held] : []; }

function isBusy() { return _busy; }

// Tests only.
function _reset() {
  for (const w of _queue.splice(0)) { w.done = true; clearTimeout(w.timer); }
  _busy = false;
  _held = null;
}

module.exports = { runOwnerTool, runExclusive, settleBundle, quiesceHeld, heldIds, isBusy, busyWords, _reset };
