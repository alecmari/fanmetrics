'use strict';

// PLAN-TEAM-SYNC (owner answers 2026-10-19): every write of a streaming
// SERVICE partition goes through that service's team lock, not only the
// capture window. Owner rulings:
//   - streaming CSV imports (CSV_IMPORT.COMMIT) may be done by the team
//     (owner/admin/manager) and run under the per-service lease;
//   - the Spotify Web API sweep (configured on the owner's Mac) writes Spotify
//     daily_snapshots, i.e. Spotify partition rows: with team capture on it
//     takes the Spotify lease and publishes; if a teammate holds it, the run is
//     SKIPPED, never written;
//   - pitches are team work: every pitch write (manual add / status change,
//     playlist-size refresh, a SubmitHub CSV) holds the ONE 'pitches' lease
//     and publishes 'artist:<id>:pitches' (a portal key maps to it);
//   - a streaming history import (ipc/history-handlers) holds its service's lease.
//
// runUnderServiceLease({ service, accountId, commit }) is the window-less twin
// of capture-host's _openTeamCapture + import:
//   1. lock not active (flags off / not signed in / not a streaming service)
//      -> commit() runs exactly as before ({ ok, team: false, value });
//   2. resolveArtistId(accountId) (U6) -> null refuses E_SERVICE_NO_ARTIST;
//   3. lease.acquire (0012 has no short "api" kind: the normal capture kind);
//      a refusal (held, offline, busy, not permitted) returns it, nothing written;
//   4. catchUp(partition, lease) BEFORE the write; a refusal releases + refuses;
//   5. lease.runCommit: snapshot the partition rows (partition-rollback),
//      commit(), then servicePublisher.publishNow(partition, ctx);
//   6. review F1: a failed publish is retried with backoff while the lease is
//      still held (heartbeats keep running, runCommit defers idle/cap) for up
//      to ~2 minutes, never past the lease's 40-min cap. Still failing: the
//      server head is checked (a commit whose answer was lost counts as
//      shared); otherwise the local write is ROLLED BACK exactly from the
//      snapshot and the caller gets { ok: false } "Couldn't reach the team
//      server — nothing was saved. Try again." A write is never left on this
//      computer unshared: the next catch-up would delete it;
//      review N2: an unanswered landed check is retried the same way while the
//      lease is held; still unknown, the write is undone but the caller is told
//      "Couldn't confirm with the team server. Your change may have been
//      saved..." (landedUnknown). The receiver then applies a landed head of
//      this device's own (its 'self' record is only taken when this Mac's rows
//      ARE that head), so this Mac converges when it reconnects;
//   7. the lease is released on every path.
// Pure: the team-capture module (and getDb / sleep / now) are injected for tests.

function _tc(deps) { return (deps && deps.teamCapture) || require('../capture/team-capture'); }

const rollback = require('./partition-rollback');

const PUBLISH_RETRY_MS = 2 * 60 * 1000;
const RETRY_DELAYS_MS = Object.freeze([2000, 4000, 8000, 16000, 30000]);
const CAP_MARGIN_MS = 15 * 1000;
const NOT_SAVED = 'Couldn\u2019t reach the team server \u2014 nothing was saved. Try again.';
// Review N2: the commit's answer was lost and the server could not be asked
// whether it landed. The local write is undone (catch-up brings a landed head
// back), but "nothing was saved" may be untrue.
const MAYBE_SAVED = 'Couldn\u2019t confirm with the team server. Your change may have been saved \u2014 this Mac will check again when it reconnects.';

// Refusals that a retry cannot change (the server, the builder or the lease
// said no). Transport failures (E_RELAY_*, no code) are retried.
function retryable(code) {
  if (!code) return true;
  if (code === 'E_SERVICE_BUSY' || code === 'E_SERVICE_PUBLISH' || code === 'E_LEASE_OFFLINE') return true;
  return !/^E_(LEASE|SERVICE|EDITION|IDENTITY|DEVICE)_/.test(code);
}

function _defaultGetDb() {
  try { return require('../v2/db').getDb(); } catch (_) { return null; }
}

// r11: an artist's display name for words (never its id); null when unknown.
function artistNameOf(accountId, deps = {}) {
  try {
    const tc = _tc(deps);
    const cfg = _cfgOf(tc);
    const db = (deps.getDb || cfg.getDb || _defaultGetDb)();
    const r = db ? db.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId) : null;
    return r && typeof r.name === 'string' && r.name.trim() ? r.name.trim() : null;
  } catch (_) { return null; }
}

// r11: the words for a share the team refused outright. "Couldn't reach the
// team server" is only said when that is what happened.
function notSharedWords(code, accountId, deps, db = null) {
  if (code !== 'E_SERVICE_BUNDLE_HELD' && code !== 'E_SERVICE_NOT_CAUGHT_UP') return null;
  let who = null;
  try {
    const r = db ? db.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId) : null;
    who = r && typeof r.name === 'string' && r.name.trim() ? r.name.trim() : null;
  } catch (_) { who = null; }
  if (!who) who = artistNameOf(accountId, deps);
  const artist = who || 'this artist';
  if (code === 'E_SERVICE_BUNDLE_HELD') {
    return `Not shared: the rest of an owner\u2019s update to ${artist} hasn\u2019t arrived on this computer yet, so this change was undone and nothing was saved. Try again once it has arrived; it applies here on its own.`;
  }
  return `Not shared: this computer could not bring ${artist}\u2019s latest team numbers in first, so this change was undone and nothing was saved. Try again.`;
}

function _cfgOf(tc) { try { return tc.teamConfig() || {}; } catch (_) { return {}; } }

/**
 * Snapshot the rows a leased write of `service` for `accountId` can touch.
 * -> the snapshot, or throws { code: 'E_SERVICE_SNAPSHOT' }.
 */
function snapshotForLease({ service, accountId, extraScopes = [] } = {}, deps = {}) {
  const tc = _tc(deps);
  const cfg = _cfgOf(tc);
  const getDb = deps.getDb || cfg.getDb || _defaultGetDb;
  const db = getDb();
  if (!db) throw Object.assign(new Error('the database is not open'), { code: 'E_SERVICE_SNAPSHOT' });
  return { db, snap: rollback.snapshotServicePartition(db, { accountId, service, extraScopes }) };
}

/**
 * Inside lease.runCommit, after the local write: publish, retrying transient
 * failures until `retryMs` (default 2 min) or the lease cap; then check
 * whether the commit landed after all; otherwise roll the write back.
 *   -> { shared: true, result }
 *    | { shared: false, rolledBack: true, code, error }            (nothing kept)
 *    | { shared: false, rolledBack: false, code, error }           (undo failed)
 */
async function publishOrRollBack({ partition, ctx, accountId, snapshot, lease = null }, deps = {}) {
  // r12: the server stopped showing this artist to this user while the write
  // was in flight, and this Mac removed it. Nothing of the write can reach the
  // team: it is undone (writing nothing back for the artist) and refused in
  // words that say why, never published as "unchanged" and called shared.
  const left = () => !!(snapshot && rollback.artistLeft(snapshot.db, snapshot.snap));
  if (left()) return undoForHiddenArtist(snapshot, accountId, deps);
  const out = await publishWithRetry({ partition, ctx, accountId, lease }, deps);
  if (out.shared && left() && !(out.result && out.result.status === 'committed')) return undoForHiddenArtist(snapshot, accountId, deps);
  if (out.shared) return out;
  const { code, reason } = out;
  const log = deps.log || null;
  if (log && typeof log.warn === 'function') { try { log.warn(`[team-sync] ${partition} not shared (${code || reason}); undoing the local change`); } catch (_) { /* ignore */ } }
  try {
    rollback.restoreServicePartition(snapshot.db, snapshot.snap);
  } catch (err) {
    return {
      shared: false, rolledBack: false, code: 'E_SERVICE_ROLLBACK', cause: code,
      error: 'Couldn\u2019t reach the team server, and this computer could not undo the change. Try again before anyone else updates these numbers.',
    };
  }
  const refused = out.landedUnknown ? null : notSharedWords(code, accountId, deps, snapshot && snapshot.db);
  return { shared: false, rolledBack: true, code: code || 'E_SERVICE_NOT_SHARED', error: out.landedUnknown ? MAYBE_SAVED : (refused || NOT_SAVED), reason, ...(out.landedUnknown ? { landedUnknown: true } : {}) };
}

function undoForHiddenArtist(snapshot, accountId, deps) {
  const who = (snapshot && snapshot.snap && snapshot.snap.artistName) || artistNameOf(accountId, deps) || 'this artist';
  try {
    rollback.restoreServicePartition(snapshot.db, snapshot.snap);
  } catch (_) {
    return { shared: false, rolledBack: false, code: 'E_SERVICE_ROLLBACK', cause: 'E_SERVICE_ARTIST_HIDDEN',
      error: `Not shared: you no longer have access to ${who} on this team, and this computer could not undo the change. Nothing reached your teammates.` };
  }
  return { shared: false, rolledBack: true, code: 'E_SERVICE_ARTIST_HIDDEN',
    error: `Not shared: you no longer have access to ${who} on this team, so this change was undone and nothing was saved.` };
}

/**
 * The F1 publish rules without the undo (review F4 reuses them per partition):
 * publish, retry transient failures until `retryMs` or the lease cap, then ask
 * whether the commit landed after all.
 *   -> { shared: true, result } | { shared: false, code, reason }
 */
async function publishWithRetry({ partition, ctx, accountId, lease = null }, deps = {}) {
  const tc = _tc(deps);
  const cfg = _cfgOf(tc);
  const pub = cfg.servicePublisher;
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || ((ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t && t.unref) t.unref(); }));
  const retryMs = Number.isFinite(deps.publishRetryMs) ? deps.publishRetryMs
    : (Number.isFinite(cfg.publishRetryMs) ? cfg.publishRetryMs : PUBLISH_RETRY_MS);
  let deadline = now() + retryMs;
  try {
    const cur = lease && typeof lease.current === 'function' ? lease.current() : null;
    if (cur && Number.isFinite(cur.hardCapAt)) deadline = Math.min(deadline, cur.hardCapAt - CAP_MARGIN_MS);
  } catch (_) { /* no cap known: the retry window alone */ }

  let code = null;
  let reason = null;
  if (pub && typeof pub.publishNow === 'function') {
    for (let attempt = 0; ; attempt += 1) {
      let out;
      try {
        out = await pub.publishNow(partition, { ...ctx, accountId });
      } catch (err) {
        out = { ok: false, code: (err && err.code) || null, error: (err && err.message) || null };
      }
      if (!out || out.ok !== false) return { shared: true, result: out || null };
      code = out.code || null;
      reason = out.error || out.message || code;
      if (!retryable(code)) break;
      const wait = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
      if (now() + wait > deadline) break;
      await sleep(wait);
    }
    // The commit may have landed with its answer lost: ask before undoing.
    // Review N2: while the lease is still held, an unanswered ask is retried
    // with the same backoff inside the same ~2-minute budget (each publish
    // retry above already asked the head for a journalled commit; the ask runs
    // at least once even when that budget is spent; never past the lease cap).
    // A still-unknown outcome is reported as unknown, never as "not saved".
    if (typeof pub.landed === 'function') {
      const landDeadline = deadline;
      let known = false;
      for (let attempt = 0; ; attempt += 1) {
        let l = null;
        try { l = await pub.landed(partition, { ...ctx, accountId }); } catch (_) { l = null; }
        if (l && l.landed === true) return { shared: true, result: l.result || null };
        if (l && l.landed === false) { known = true; break; }
        const wait = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
        if (now() + wait > landDeadline) break;
        await sleep(wait);
      }
      if (!known) return { shared: false, code: code || 'E_SERVICE_NOT_SHARED', reason, landedUnknown: true };
    }
  } else {
    code = 'E_SERVICE_NO_PUBLISHER';
    reason = 'sharing is not set up on this computer yet';
  }
  return { shared: false, code: code || 'E_SERVICE_NOT_SHARED', reason };
}

/** True when a write of `service` rows must hold that service's lease. */
function leaseRequiredFor(service, deps = {}) {
  try { return _tc(deps).teamLockApplies(String(service || '').toLowerCase()); } catch (_) { return false; }
}

/**
 * -> { ok: true, team: false, value }
 *  | { ok: true, team: true, value, shared: true }
 *  | { ok: false, team: true, code, error, holder? }   (nothing was written)
 *  | { ok: false, team: true, code, error, committed: false }  (runCommit refused,
 *      or the publish failed and the write was rolled back: rolledBack: true)
 * extraScopes: rows outside the partition the write also changes (delete-platform),
 * restored with it on a rollback.
 */
async function runUnderServiceLease({ service, accountId, commit, label = null, extraScopes = [] } = {}, deps = {}) {
  const tc = _tc(deps);
  const raw = String(service || '').toLowerCase();
  // A pitching portal key maps to the one 'pitches' lease (team-capture).
  const svc = (typeof tc.leaseServiceFor === 'function' && tc.leaseServiceFor(raw)) || raw;
  if (typeof commit !== 'function') throw new Error('runUnderServiceLease needs commit()');
  // Sync-wire fix round 3: while the main computer records the team cutover,
  // a write waits for it and then decides (leased after it, unleased if not).
  if (typeof tc.unleasedHeld === 'function' && tc.unleasedHeld() && typeof tc.whenUnleasedSettled === 'function') {
    try { await tc.whenUnleasedSettled(); } catch (_) { /* decide below either way */ }
  }
  if (!leaseRequiredFor(svc, deps)) {
    // An unleased write of the main computer before the cutover is counted
    // while it runs: the cutover waits for it (team-capture beginUnleasedWrite).
    const release = typeof tc.beginUnleasedWrite === 'function' ? tc.beginUnleasedWrite(svc) : null;
    try { return { ok: true, team: false, value: await commit() }; } finally { if (release) release(); }
  }
  const cfg = tc.teamConfig();
  const lease = cfg.lease;
  const name = tc.serviceShortLabel(svc);
  // Review F3: flags on but no lease manager connected -> refused, never unleased.
  if (!lease || typeof lease.acquire !== 'function') {
    return { ok: false, team: true, code: 'E_LEASE_OFFLINE', error: tc.leaseRefusalMessage(svc, { code: 'E_LEASE_OFFLINE', reason: 'signed_out' }) };
  }
  let artistId = accountId;
  if (typeof cfg.resolveArtistId === 'function') {
    try { artistId = await cfg.resolveArtistId(accountId); } catch (_) { artistId = null; }
    if (!artistId) return { ok: false, team: true, code: 'E_SERVICE_NO_ARTIST', error: tc.leaseRefusalMessage(svc, { code: 'E_SERVICE_NO_ARTIST' }) };
  }
  let res;
  try { res = await lease.acquire({ service: svc, accountId, artistId }); } catch (_) { res = { ok: false, code: 'E_LEASE_OFFLINE', reason: 'network' }; }
  if (!res || !res.ok || !res.lease) {
    const out = { ok: false, team: true, code: (res && res.code) || 'E_LEASE_OFFLINE', error: tc.leaseRefusalMessage(svc, res) };
    if (res && res.holder) out.holder = res.holder;
    return out;
  }
  const partition = tc.servicePartition(accountId, svc);
  try {
    // §5.3b: this computer's own reorganisation still holds the partition.
    if (require('./bundle-run').journalCovers(partition, { teamCapture: tc })) {
      // Review 9 LOW (a): held for disk space -> the disk words, not "back online".
      if (require('./bundle-run').pendingCause({ teamCapture: tc }) === 'disk') {
        return { ok: false, team: true, code: 'E_BUNDLE_UNFINISHED', cause: 'disk', error: `The ${name} ${label || 'update'} did not run: a reorganisation on this computer already reached your teammates, but this computer does not have enough free disk space to finish it here, so nothing was saved. Free up space and it finishes on its own.` };
      }
      return { ok: false, team: true, code: 'E_BUNDLE_UNFINISHED', error: `The ${name} ${label || 'update'} did not run: a reorganisation on this computer is still being confirmed with the team, so nothing was saved. It settles on its own when this computer is back online.` };
    }
    if (typeof cfg.catchUp === 'function') {
      try {
        await cfg.catchUp(partition, res.lease);
      } catch (err) {
        const code = (err && err.code) || 'E_SERVICE_CATCHUP';
        // §5.3b: an owner's reorganisation not fully arrived here says so.
        // r11: an owner's reorganisation holding this artist, named, in plain words.
        if (code === 'E_SERVICE_BUNDLE_HELD' || (err && err.stuck === true)) {
          const words = typeof tc.reorganisationHeldWords === 'function'
            ? tc.reorganisationHeldWords(`The ${name} ${label || 'update'} did not run`, artistNameOf(accountId, deps), err)
            : `The ${name} ${label || 'update'} did not run: the rest of an owner\u2019s update to this artist hasn\u2019t arrived on this computer yet, so nothing was saved.`;
          return { ok: false, team: true, code, error: words, ...(err && err.stuck ? { stuck: true } : {}) };
        }
        return { ok: false, team: true, code, error: `The ${name} ${label || 'update'} did not run: this computer could not catch up with the team's latest ${name} numbers first, so nothing was saved.` };
      }
    }
    let snapshot;
    try {
      snapshot = snapshotForLease({ service: svc, accountId, extraScopes }, deps);
    } catch (_) {
      return { ok: false, team: true, code: 'E_SERVICE_SNAPSHOT', error: `The ${name} ${label || 'update'} did not run: this computer could not prepare it safely, so nothing was saved.` };
    }
    let outcome = null;
    const r = await lease.runCommit(async (ctx) => {
      let value;
      try {
        value = await commit();
      } catch (err) {
        // A write that threw part-way never reaches the team: undo whatever
        // it left (a no-op when it wrote nothing), then report its own words.
        try { rollback.restoreServicePartition(snapshot.db, snapshot.snap); } catch (_) { /* the throw below still stands */ }
        throw err;
      }
      outcome = await publishOrRollBack({ partition, ctx, accountId, snapshot, lease }, deps);
      return value;
    });
    if (!r || !r.ok) {
      const code = (r && r.code) || 'E_LEASE_COMMIT_FAILED';
      // A commit that threw on its own (not a lease refusal) keeps its words.
      const error = code === 'E_LEASE_COMMIT_FAILED' && r && r.error ? String(r.error) : tc.commitRefusalMessage(svc, code);
      return { ok: false, team: true, code, committed: false, error };
    }
    if (outcome && !outcome.shared) {
      return { ok: false, team: true, code: outcome.code, committed: false, rolledBack: outcome.rolledBack === true, error: outcome.error, ...(outcome.landedUnknown ? { landedUnknown: true } : {}) };
    }
    return { ok: true, team: true, value: r.value, shared: true };
  } finally {
    try { await lease.release('released'); } catch (_) { /* best effort */ }
  }
}

module.exports = { runUnderServiceLease, leaseRequiredFor, publishOrRollBack, publishWithRetry, snapshotForLease, NOT_SAVED_MESSAGE: NOT_SAVED, MAYBE_SAVED_MESSAGE: MAYBE_SAVED };
