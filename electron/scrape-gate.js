'use strict';

// In-process scrape-activity registry + destructive-mutation quiesce gate.
//
// Single Electron instance / single sqlite connection, so an in-memory registry
// is sufficient (same assumption as scraper-runner's _inFlightScrapes). Purpose:
// let destructive/replacing mutations (removeAccount, per-platform purge,
// importWorkspace) QUIESCE in-flight scrapes for the affected account (or the
// whole workspace, for import) before they delete/replace data, so a scrape that
// is mid-write-back finishes BEFORE the deletion (its rows are then purged)
// instead of writing an orphan AFTER it. A scrape can also consult
// isDestructivePending() to bail out of a write-back honestly.
//
// No heavy requires here: scraper-runner registers its canceller via
// setCanceller() at load, avoiding a scrape-gate <-> scraper-runner require cycle.

const _active = new Map();        // accountId -> active scrape count
let _activeTotal = 0;             // total across all accounts (for workspace quiesce)
const _acctWaiters = new Map();   // accountId -> [resolve, ...] fired when that acct drains
const _allWaiters = [];           // fired when _activeTotal reaches 0
const _pendingAccts = new Map();  // accountId -> in-progress destructive-mutation count
let _pendingWorkspace = 0;        // workspace-wide destructive (import) in progress
const _acctChains = new Map();    // accountId -> tail promise (serialize destructive per acct)
let _canceller = null;            // (accountId|null) => void; null arg means "cancel all"

function setCanceller(fn) { _canceller = typeof fn === 'function' ? fn : null; }

function beginScrape(accountId) {
  if (accountId == null) return;
  _active.set(accountId, (_active.get(accountId) || 0) + 1);
  _activeTotal += 1;
}

function endScrape(accountId) {
  if (accountId == null) return;
  const n = (_active.get(accountId) || 0) - 1;
  if (n <= 0) {
    _active.delete(accountId);
    const ws = _acctWaiters.get(accountId);
    if (ws) { _acctWaiters.delete(accountId); for (const r of ws) r(); }
  } else {
    _active.set(accountId, n);
  }
  _activeTotal = Math.max(0, _activeTotal - 1);
  if (_activeTotal === 0 && _allWaiters.length) {
    const fns = _allWaiters.splice(0);
    for (const r of fns) r();
  }
}

function isScrapeActive(accountId) { return (_active.get(accountId) || 0) > 0; }

// True while any account has a scrape or capture in flight (read-only; used by
// the edition-sync recovery choices, which must not replace rows mid-sweep).
function isAnyScrapeActive() { return _activeTotal > 0; }

function isDestructivePending(accountId) {
  return _pendingWorkspace > 0 || (_pendingAccts.get(accountId) || 0) > 0;
}

function _armTimeout(fin, timeoutMs) {
  if (!(timeoutMs > 0)) return;
  const t = setTimeout(fin, timeoutMs);
  if (t && typeof t.unref === 'function') t.unref();
}

// Resolves with { timedOut: boolean }.  timedOut:true means the timeout fired
// before the scrape naturally drained — the caller should record a health event.
function _waitForAccountDrain(accountId, timeoutMs) {
  if (!isScrapeActive(accountId)) return Promise.resolve({ timedOut: false });
  return new Promise((resolve) => {
    let done = false;
    const finNatural = () => { if (!done) { done = true; resolve({ timedOut: false }); } };
    const finTimeout = () => { if (!done) { done = true; resolve({ timedOut: true }); } };
    const arr = _acctWaiters.get(accountId) || [];
    arr.push(finNatural); _acctWaiters.set(accountId, arr);
    _armTimeout(finTimeout, timeoutMs);
  });
}

// Resolves with { timedOut: boolean }.  Same semantics as _waitForAccountDrain.
function _waitForAllDrain(timeoutMs) {
  if (_activeTotal === 0) return Promise.resolve({ timedOut: false });
  return new Promise((resolve) => {
    let done = false;
    const finNatural = () => { if (!done) { done = true; resolve({ timedOut: false }); } };
    const finTimeout = () => { if (!done) { done = true; resolve({ timedOut: true }); } };
    _allWaiters.push(finNatural);
    _armTimeout(finTimeout, timeoutMs);
  });
}

// Run a destructive mutation for ONE account with the account quiesced.
// Serialized per account (two removes can't interleave). Marks the account
// destructive-pending, signals in-flight scrapes to cancel (registered
// canceller), waits for them to drain (bounded), then runs fn.
async function withAccountQuiesced(accountId, fn, { drainTimeoutMs = 30000 } = {}) {
  const prev = _acctChains.get(accountId) || Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    _pendingAccts.set(accountId, (_pendingAccts.get(accountId) || 0) + 1);
    try {
      if (_canceller) { try { _canceller(accountId); } catch (_) { /* canceller is best-effort */ } }
      const start = Date.now();
      const drainResult = await _waitForAccountDrain(accountId, drainTimeoutMs);
      if (drainResult && drainResult.timedOut) {
        // Taxonomy gap: E_SCRAPE_GATE_DRAIN_TIMEOUT was previously silent.
        // Log a warning and persist a health event so the Health screen can
        // surface it.  Neither must block or throw — the destructive mutation
        // proceeds regardless (that is the intended drain-timeout behaviour).
        const elapsed = Date.now() - start;
        const log = (() => { try { return require('electron-log'); } catch (_) { return console; } })();
        log.warn(`[scrape-gate] drain timeout for account ${accountId} after ${elapsed}ms; proceeding with destructive mutation`);
        try {
          const { recordHealthEvent } = require('./v2/write-models/health-events');
          recordHealthEvent({
            source: 'scrape-gate',
            errorCode: 'E_SCRAPE_GATE_DRAIN_TIMEOUT',
            accountId: accountId || null,
            message: 'Destructive mutation proceeded after drain timeout; data may be inconsistent.',
            detail: { accountId, elapsedMs: elapsed, drainTimeoutMs },
          });
        } catch (_) { /* recording failure must not mask the original error */ }
      }
      return await fn();
    } finally {
      const p = (_pendingAccts.get(accountId) || 0) - 1;
      if (p <= 0) _pendingAccts.delete(accountId); else _pendingAccts.set(accountId, p);
    }
  });
  _acctChains.set(accountId, run.then(() => {}, () => {}));
  return run;
}

// Review 9 F1: one place in each account's lock chain, granted when every
// earlier holder of that account is done; release() lets the next one in.
function _enqueueSlot(accountId) {
  const prev = _acctChains.get(accountId) || Promise.resolve();
  let release;
  const done = new Promise((r) => { release = r; });
  const granted = prev.catch(() => {}).then(() => true);
  _acctChains.set(accountId, granted.then(() => done));
  return { granted, release };
}

function _within(p, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const t = setTimeout(() => { if (!settled) { settled = true; resolve(false); } }, Math.max(0, ms));
    if (t && typeof t.unref === 'function') t.unref();
    p.then(() => { if (!settled) { settled = true; clearTimeout(t); resolve(true); } });
  });
}

/**
 * Review 9 F1: quiesce SEVERAL accounts in ONE all-or-nothing acquisition, the
 * locks always taken in sorted order (so it never forms a cycle with another
 * sorted acquisition or with a single-account withAccountQuiesced), every wait
 * bounded. Never waits indefinitely:
 *   - a lock not granted within `lockWaitMs` -> every lock taken so far is
 *     released and { ok: false, busy: true, code: 'E_LOCK_BUSY', accountId };
 *   - a scrape / capture still running on one of them: with `cancelScrapes`
 *     it is asked to stop and given `drainTimeoutMs`; still running (or
 *     `cancelScrapes` false and one is running) -> { ok: false, busy: true,
 *     code: 'E_CAPTURE_BUSY', accountId } and fn never runs.
 * -> { ok: true, value } with fn() run while every account is held.
 */
async function withAccountsQuiesced(accountIds, fn, { lockWaitMs = 30000, drainTimeoutMs = 30000, cancelScrapes = true } = {}) {
  const ids = [...new Set((accountIds || []).filter((a) => a != null && a !== '').map(String))]
    .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  const slots = [];
  const releaseAll = () => { for (const s of slots.splice(0).reverse()) s.release(); };
  const deadline = Date.now() + Math.max(0, Number(lockWaitMs) || 0);
  for (const id of ids) {
    const slot = _enqueueSlot(id);
    const got = await _within(slot.granted, deadline - Date.now());
    if (!got) {
      // Our place in that chain passes straight through when it comes up.
      slot.granted.then(() => slot.release());
      releaseAll();
      return { ok: false, busy: true, code: 'E_LOCK_BUSY', accountId: id };
    }
    slots.push(slot);
  }
  for (const id of ids) _pendingAccts.set(id, (_pendingAccts.get(id) || 0) + 1);
  try {
    // r10: without cancelScrapes the refusal is decided BEFORE anything is
    // asked to stop. With it, a refusal after the stop request names the
    // captures that were asked to stop (`stopped`), so the words never claim
    // "nothing was changed" over a capture this call cut short.
    if (!cancelScrapes) {
      for (const id of ids) if (isScrapeActive(id)) return { ok: false, busy: true, code: 'E_CAPTURE_BUSY', accountId: id, stopped: [] };
    }
    const stopped = [];
    if (cancelScrapes && _canceller) {
      for (const id of ids) {
        const active = isScrapeActive(id);
        try { _canceller(id); if (active) stopped.push(id); } catch (_) { /* best-effort */ }
      }
    }
    const drainEnd = Date.now() + Math.max(0, Number(drainTimeoutMs) || 0);
    for (const id of ids) {
      if (!isScrapeActive(id)) continue;
      const d = await _waitForAccountDrain(id, Math.max(1, drainEnd - Date.now()));
      // `stopped`: the captures this call asked to stop that DID stop (the one
      // still running is the reason for the refusal, not a stopped capture).
      if (d && d.timedOut && isScrapeActive(id)) return { ok: false, busy: true, code: 'E_CAPTURE_BUSY', accountId: id, stopped: stopped.filter((x) => !isScrapeActive(x)) };
    }
    return { ok: true, value: await fn(ids.slice()) };
  } finally {
    for (const id of ids) {
      const p = (_pendingAccts.get(id) || 0) - 1;
      if (p <= 0) _pendingAccts.delete(id); else _pendingAccts.set(id, p);
    }
    releaseAll();
  }
}

// Workspace-wide quiesce for import: cancel ALL scrapes, wait for ALL to drain,
// then run fn. _pendingWorkspace makes a scrape starting mid-import see
// isDestructivePending(anything) === true.
async function withWorkspaceQuiesced(fn, { drainTimeoutMs = 30000 } = {}) {
  _pendingWorkspace += 1;
  try {
    if (_canceller) { try { _canceller(null); } catch (_) { /* best-effort */ } }
    const start = Date.now();
    const drainResult = await _waitForAllDrain(drainTimeoutMs);
    if (drainResult && drainResult.timedOut) {
      const elapsed = Date.now() - start;
      const log = (() => { try { return require('electron-log'); } catch (_) { return console; } })();
      log.warn(`[scrape-gate] workspace drain timeout after ${elapsed}ms; proceeding with destructive mutation`);
      try {
        const { recordHealthEvent } = require('./v2/write-models/health-events');
        recordHealthEvent({
          source: 'scrape-gate',
          errorCode: 'E_SCRAPE_GATE_DRAIN_TIMEOUT',
          message: 'Workspace-wide destructive mutation proceeded after drain timeout; data may be inconsistent.',
          detail: { elapsedMs: elapsed, drainTimeoutMs },
        });
      } catch (_) { /* recording failure must not mask the original error */ }
    }
    return await fn();
  } finally {
    _pendingWorkspace = Math.max(0, _pendingWorkspace - 1);
  }
}

function _reset() {
  _active.clear();
  _activeTotal = 0;
  _acctWaiters.clear();
  _allWaiters.length = 0;
  _pendingAccts.clear();
  _pendingWorkspace = 0;
  _acctChains.clear();
  _canceller = null;
}

module.exports = {
  beginScrape, endScrape, isScrapeActive, isAnyScrapeActive, isDestructivePending,
  withAccountQuiesced, withAccountsQuiesced, withWorkspaceQuiesced, setCanceller, _reset,
};
