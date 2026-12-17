'use strict';

// PLAN-TEAM-SYNC U5 (§3, §5.1): the main-process CAPTURE LEASE MANAGER.
//
// One lease per (org x service), never per artist (R4): while anyone holds
// Spotify, nobody else may start any Spotify capture. The server
// (supabase/platform-migrations/0012_capture_leases.sql, U2) owns the truth:
// liveness is judged on the SERVER clock (last_beat_at + 5 min, hard_expires_at
// = acquired_at + 45 min) and every acquire bumps a fence. This module is the
// client half:
//
//   - acquire  capture_lease_acquire. Offline, paused relay, no session or no
//              org means NO lease (E_LEASE_OFFLINE). There is no override (§3.5).
//   - beat     capture_lease_heartbeat every 60 s on its own main-process timer,
//              independent of any renderer. A failed beat (network error, stall
//              past BEAT_TIMEOUT_MS, relay 5xx) is TRANSIENT: it is retried with
//              backoff and the 60 s loop never stops. A late answer to a beat that
//              timed out is still honoured (the server's word wins), stamped with
//              the time the request was SENT, so a slow answer never extends the
//              lease locally.
//   - lost     the first E_LEASE_LOST, an answer naming another lease/fence, or
//              LOST_AFTER_MS without an OK beat (judged on max(monotonic, wall)
//              elapsed, so a Mac that slept is never trusted longer than the
//              server would trust it). Emits 'lost' exactly once; the capture flow
//              discards anything not imported.
//   - idle     activity() pings reset the idle clock. 4:00 -> 'idle_warning'
//              (60 s countdown overlay), 5:00 -> the run ends with reason 'idle'.
//   - cap      39:00 -> 'cap_warning', 40:00 -> the run ends with reason 'cap'.
//   - commit   runCommit(fn) is the "commit in flight" guard. Idle and cap never
//              fire while a commit runs: warnings and the end are DEFERRED until
//              the last commit settles, then the run ends (partials discarded,
//              the landed commit kept). After the cap, or once ending, no new
//              commit may start.
//   - blocker  powerSaveBlocker 'prevent-app-suspension' from acquire until the
//              run ends, on EVERY end path (released, idle, cap, lost, quit).
//              Separate from electron/app-presence.js, which keeps its own id.
//   - release  idempotent; always stops the timers and the blocker; the relay
//              call is bounded by RELEASE_TIMEOUT_MS (3 s, also used on app quit).
//   - status   capture_leases_status cached for the UI: per service the live
//              holder (user, device, artist, startedAt, lastBeatAt) and the last
//              run by anyone. Refreshed every 30 s while a surface watches it.
//
// Pure factory, no Electron import: relay (or a transport), getContext, clock,
// timers, powerSaveBlocker and log are injected (tests/capture-lease.test.js).
// Not wired into capture-host (U7), IPC or the renderer (U8) by this unit.

const SERVICES = Object.freeze(['spotify', 'apple', 'amazon', 'pandora', 'pitches']);

const BEAT_MS = 60 * 1000;
const BEAT_TIMEOUT_MS = 20 * 1000;
const BEAT_RETRY_MS = Object.freeze([5 * 1000, 10 * 1000, 20 * 1000, 30 * 1000]);
const CONNECTION_WARN_MS = 4 * 60 * 1000;
const LOST_AFTER_MS = 5 * 60 * 1000;
const IDLE_WARN_MS = 4 * 60 * 1000;
const IDLE_END_MS = 5 * 60 * 1000;
const CAP_WARN_MS = 39 * 60 * 1000;
const CAP_END_MS = 40 * 60 * 1000;
const RELEASE_TIMEOUT_MS = 3 * 1000;
const QUIT_COMMIT_WAIT_MS = 2 * 60 * 1000;
const STATUS_REFRESH_MS = 30 * 1000;

const LEASE_CODES = Object.freeze({
  OFFLINE: 'E_LEASE_OFFLINE',
  HELD: 'E_LEASE_HELD',
  LOST: 'E_LEASE_LOST',
  BUSY: 'E_LEASE_BUSY',           // this device already runs a capture
  NONE: 'E_LEASE_NONE',           // no live lease on this device
  CAP: 'E_LEASE_CAP',             // the 40 min cap passed: no new import (also 0012's beat refusal)
  ENDING: 'E_LEASE_ENDING',       // the run is ending: no new import
  INVALID: 'E_LEASE_INVALID',     // bad arguments
  BASE_STALE: 'E_SERVICE_BASE_STALE',
});

// Relay codes that mean "the relay did not answer usefully": OFFLINE for an
// acquire (any untyped beat failure is transient). Kept as strings so this
// module does not need edition-relay's live config to load.
const OFFLINE_CODES = new Set(['E_RELAY_OFFLINE', 'E_RELAY_PAUSED', 'E_RELAY_CONFIG', 'E_IDENTITY_NO_SESSION', 'E_LEASE_TIMEOUT']);

const LOST_REASONS = ['force_expired', 'revoked', 'hard_cap', 'no_heartbeat', 'fence', 'released', 'expired'];

function leaseError(code, message, extra) {
  const err = new Error(message || code);
  err.code = code;
  if (extra && typeof extra === 'object') Object.assign(err, extra);
  return err;
}

// edition-relay's classifyHttpFailure only lifts E_EDITION_/E_IDENTITY_/E_DEVICE_
// tokens out of a refusal body, so a 0012/0013 refusal arrives as E_RELAY_HTTP
// with the token in the message. Recover it here rather than widen that seam.
function leaseCodeOf(err) {
  if (!err) return null;
  const code = typeof err.code === 'string' ? err.code : null;
  if (code && /^E_(LEASE|SERVICE)_/.test(code)) return code;
  const m = /\b(E_(?:LEASE|SERVICE)_[A-Z_]+)\b/.exec(String(err.message || ''));
  if (m) return m[1];
  return code;
}

function lostReasonOf(text) {
  const s = String(text || '').toLowerCase();
  for (const r of LOST_REASONS) if (s.includes(r)) return r === 'expired' ? 'no_heartbeat' : r;
  return 'fence';
}

// The server's message on a dead lease names its STATE ('expired: ...'), which
// a force-expire, a revocation and a lazy no-heartbeat expiry all share. The
// log's end_reason (returned by capture_lease_release for a dead or superseded
// lease) is the true reason; prefer it whenever the server gives one.
const LOG_LOST_REASONS = new Set(['force_expired', 'revoked', 'no_heartbeat', 'hard_cap']);
function refineLostReason(endReason, fallback) {
  return LOG_LOST_REASONS.has(endReason) ? endReason : fallback;
}

// A jsonb answer may carry its own refusal ({ ok:false, code } / { error }).
function answerRefusal(answer) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return null;
  const code = typeof answer.code === 'string' && /^E_/.test(answer.code) ? answer.code
    : typeof answer.error === 'string' && /^E_/.test(answer.error) ? answer.error : null;
  if (answer.ok === false || code) return code || 'E_LEASE_REFUSED';
  return null;
}

function normalizeService(service) {
  const s = String(service || '').trim().toLowerCase();
  return SERVICES.includes(s) ? s : null;
}

function toMs(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Date.parse(String(v));
  return Number.isFinite(n) ? n : null;
}

function pick(obj, ...keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  return undefined;
}

/**
 * The RPC transport over the edition relay seam (relay.rpc(name, params)).
 * RPC names and p_* parameter names follow PLAN-TEAM-SYNC §4.1 and the 0010/0011
 * convention (p_org_id, p_install_id, ...). This is the ONE place that names
 * them, so aligning with the final 0012 text is a one-file change.
 */
function createLeaseRpcTransport(relay) {
  if (!relay || typeof relay.rpc !== 'function') throw leaseError(LEASE_CODES.INVALID, 'relay.rpc is required');
  const call = async (name, params) => {
    try { return await relay.rpc(name, params); } catch (err) {
      const code = leaseCodeOf(err);
      if (code && code !== err.code) { err.relayCode = err.code; err.code = code; }
      throw err;
    }
  };
  return Object.freeze({
    acquire: ({ orgId, installId, service, artistId, kind = 'capture' }) => call('capture_lease_acquire', {
      p_org_id: orgId, p_install_id: installId, p_service: service, p_artist_id: artistId, p_kind: kind,
    }),
    heartbeat: ({ orgId, installId, leaseId, fence }) => call('capture_lease_heartbeat', {
      p_org_id: orgId, p_install_id: installId, p_lease_id: leaseId, p_fence: fence,
    }),
    release: ({ orgId, installId, leaseId, reason }) => call('capture_lease_release', {
      p_org_id: orgId, p_install_id: installId, p_lease_id: leaseId, p_reason: reason,
    }),
    status: ({ orgId }) => call('capture_leases_status', { p_org_id: orgId }),
  });
}

// One status row (any casing the RPC settles on) -> the UI shape.
function normalizeStatusRow(row) {
  const service = normalizeService(pick(row, 'service'));
  if (!service) return null;
  const holderUser = pick(row, 'holder_name', 'holder_user_name', 'holder_user', 'user_display_name');
  const startedAt = pick(row, 'acquired_at', 'started_at');
  const live = pick(row, 'held', 'live', 'is_live');
  const holder = (live === false || (!holderUser && !startedAt)) ? null : Object.freeze({
    user: holderUser ? String(holderUser) : null,
    device: (() => { const d = pick(row, 'holder_device_label', 'holder_device', 'device_label'); return d ? String(d) : null; })(),
    artist: (() => { const a = pick(row, 'artist_name', 'artist_display_name', 'artist'); return a ? String(a) : null; })(),
    startedAt: toMs(startedAt),
    lastBeatAt: toMs(pick(row, 'last_beat_at')),
    isMe: pick(row, 'holder_is_me') === true,
    // §5.3b: 'reorganise' = the owner moving artists' numbers (a bundle).
    kind: (() => { const k = pick(row, 'kind'); return k === 'reorganise' || k === 'seed' ? k : 'capture'; })(),
  });
  const lastUser = pick(row, 'last_run_name', 'last_run_user_name', 'last_run_user', 'last_user_name');
  const lastEnded = pick(row, 'last_run_ended_at', 'last_ended_at');
  const lastRun = (!lastUser && !lastEnded) ? null : Object.freeze({
    user: lastUser ? String(lastUser) : null,
    artist: (() => { const a = pick(row, 'last_run_artist_name', 'last_run_artist'); return a ? String(a) : null; })(),
    endedAt: toMs(lastEnded),
  });
  return { service, holder, lastRun };
}

/**
 * deps:
 *   relay | transport   relay.rpc seam (wrapped by createLeaseRpcTransport) or a
 *                       ready transport { acquire, heartbeat, release, status }
 *   getContext          async () => { signedIn, orgId, installId }
 *   clock               { now() wall ms, monotonic() ms }   (defaults: Date.now, performance.now)
 *   timers              { setTimeout, clearTimeout, setInterval, clearInterval }
 *   powerSaveBlocker    Electron's { start(type) -> id, stop(id) }
 *   log                 { info, warn }
 *   config              overrides of the *_MS constants (tests only)
 *   gate                optional async ({ service, kind }) => null | { code, ... }
 *                       (release 18 sync-wire, v2/sync/capture-gate.js): asked
 *                       before every acquire except a 'seed'; an answer refuses
 *                       the acquire with that code and nothing reaches the
 *                       server. A gate that throws refuses (E_LEASE_GATE).
 */
function createCaptureLeaseManager(deps = {}) {
  const transport = deps.transport || createLeaseRpcTransport(deps.relay);
  const getContext = typeof deps.getContext === 'function' ? deps.getContext : async () => null;
  const clock = deps.clock || {};
  const now = typeof clock.now === 'function' ? () => clock.now() : () => Date.now();
  const mono = typeof clock.monotonic === 'function' ? () => clock.monotonic()
    : () => (globalThis.performance && typeof globalThis.performance.now === 'function' ? globalThis.performance.now() : Date.now());
  const timers = deps.timers || {};
  const setT = timers.setTimeout || globalThis.setTimeout;
  const clearT = timers.clearTimeout || globalThis.clearTimeout;
  const setI = timers.setInterval || globalThis.setInterval;
  const clearI = timers.clearInterval || globalThis.clearInterval;
  const blocker = deps.powerSaveBlocker || null;
  const log = deps.log || { info: () => {}, warn: () => {} };
  const cfg = Object.freeze({
    beatMs: BEAT_MS, beatTimeoutMs: BEAT_TIMEOUT_MS, beatRetryMs: BEAT_RETRY_MS,
    connectionWarnMs: CONNECTION_WARN_MS, lostAfterMs: LOST_AFTER_MS,
    idleWarnMs: IDLE_WARN_MS, idleEndMs: IDLE_END_MS, capWarnMs: CAP_WARN_MS, capEndMs: CAP_END_MS,
    releaseTimeoutMs: RELEASE_TIMEOUT_MS, statusRefreshMs: STATUS_REFRESH_MS,
    ...(deps.config || {}),
  });

  const listeners = new Map();
  let run = null;           // the one live run on this device
  let acquiring = false;
  let statusCache = { services: {}, fetchedAt: null, error: null };
  let statusTimer = null;
  let statusWatchers = 0;
  let statusInFlight = null;

  function on(event, cb) {
    if (typeof cb !== 'function') return () => {};
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(cb);
    return () => { const s = listeners.get(event); if (s) s.delete(cb); };
  }
  function emit(event, payload) {
    const s = listeners.get(event);
    if (!s) return;
    for (const cb of [...s]) {
      try { cb(payload); } catch (err) { log.warn(`[capture-lease] ${event} listener threw:`, err && err.message); }
    }
  }
  function onLost(cb) { return on('lost', cb); }

  // Conservative elapsed time: a slept Mac (monotonic paused) or a wall-clock
  // jump forward both count; a wall clock moving backwards never shortens it.
  function elapsed(mark) {
    const m = mono() - mark.mono;
    const w = now() - mark.wall;
    return Math.max(m, w, 0);
  }
  function mark() { return { mono: mono(), wall: now() }; }

  function snapshot(r = run) {
    if (!r) return null;
    return Object.freeze({
      orgId: r.orgId, service: r.service, accountId: r.accountId, artistId: r.artistId,
      leaseId: r.leaseId, fence: r.fence, state: r.state,
      startedAt: r.startedWall, hardCapAt: r.startedWall + cfg.capEndMs,
      hardExpiresAt: r.hardExpiresAt, lastOkBeatAt: r.lastOkBeatWall,
      serverOffsetMs: r.serverOffsetMs, committing: r.commits > 0,
      idleWarning: r.idleWarned, capWarning: r.capWarned, connectionWarning: r.connWarned,
      headSeq: r.headSeq, headSha256: r.headSha256,
    });
  }
  function current() { return run && (run.state === 'live' || run.state === 'ending') ? snapshot() : null; }
  function changed() { emit('changed', current()); }

  async function _context() {
    let ctx = null;
    try { ctx = await getContext(); } catch (_) { ctx = null; }
    if (!ctx || ctx.signedIn === false) return { ok: false, reason: 'signed_out' };
    if (!ctx.orgId) return { ok: false, reason: 'no_org' };
    if (!ctx.installId) return { ok: false, reason: 'no_install' };
    return { ok: true, orgId: ctx.orgId, installId: ctx.installId };
  }

  function _withTimeout(promise, ms) {
    let t = null;
    const timeout = new Promise((_, reject) => { t = setT(() => reject(leaseError('E_LEASE_TIMEOUT', 'relay did not answer in time')), ms); });
    return Promise.race([promise, timeout]).finally(() => clearT(t));
  }

  // ---------------------------------------------------------------- acquire
  // Review N1: the lease locks a SERVICE. artistId is optional and only
  // informational (the status shows "capturing <artist>"); a seed names one.
  // seedUpdate (sync-wire fix round 2): the main computer's seed run sending a
  // partition whose rows changed after its first shared copy. It needs a
  // capture lease (the server grants a seed lease only while there is no
  // head) but is part of the seed, so the pre-cutover gate lets it through
  // like a seed lease. Only service-seed passes it (after its writer check).
  async function acquire({ service, accountId = null, artistId = null, kind = 'capture', seedUpdate = false } = {}) {
    const svc = normalizeService(service);
    if (!svc) return { ok: false, code: LEASE_CODES.INVALID, error: 'unknown streaming service' };
    if (kind === 'seed' && !artistId) return { ok: false, code: LEASE_CODES.INVALID, error: 'a seed lease needs its artist' };
    if (acquiring || group || (run && (run.state === 'live' || run.state === 'ending'))) {
      return { ok: false, code: LEASE_CODES.BUSY, error: 'a capture is already running on this computer' };
    }
    acquiring = true;
    try {
      // Release 18 sync-wire: before the team cutover no lease is taken here
      // except the main computer's seed leases (capture-gate.js).
      if (kind !== 'seed' && seedUpdate !== true && typeof deps.gate === 'function') {
        let shut = null;
        try { shut = await deps.gate({ service: svc, kind }); } catch (_) { shut = { code: 'E_LEASE_GATE' }; }
        if (shut) return { ...(typeof shut === 'object' ? shut : {}), ok: false, code: (shut && typeof shut.code === 'string' && shut.code) || 'E_LEASE_GATE' };
      }
      const ctx = await _context();
      if (!ctx.ok) return { ok: false, code: LEASE_CODES.OFFLINE, reason: ctx.reason };
      const sentMark = mark();
      let answer;
      const request = Promise.resolve().then(() => transport.acquire({
        orgId: ctx.orgId, installId: ctx.installId, service: svc, artistId: artistId || null, kind,
      }));
      try {
        answer = await _withTimeout(request, cfg.beatTimeoutMs);
      } catch (err) {
        const code = leaseCodeOf(err);
        // The caller is told "offline", so a lease the server grants AFTER the
        // timeout belongs to nobody: release it the moment the late answer lands,
        // or it would block the service for every device until it expires.
        if (code === 'E_LEASE_TIMEOUT') _releaseOrphan(ctx, request);
        if (OFFLINE_CODES.has(code) || !code || code === 'E_RELAY_HTTP' || code === 'E_RELAY_UNREADABLE') {
          return { ok: false, code: LEASE_CODES.OFFLINE, reason: code === 'E_RELAY_PAUSED' ? 'paused' : 'network', relayCode: code || null };
        }
        if (code === LEASE_CODES.HELD) return { ok: false, code, holder: (await _holderFor(svc, err)) };
        return { ok: false, code, error: err && err.message };
      }
      const refusal = answerRefusal(answer);
      if (refusal) {
        if (refusal === LEASE_CODES.HELD) return { ok: false, code: refusal, holder: (await _holderFor(svc, answer)) };
        return { ok: false, code: refusal };
      }
      const leaseId = pick(answer, 'lease_id', 'leaseId');
      const fence = Number(pick(answer, 'fence'));
      if (!leaseId || !Number.isFinite(fence)) return { ok: false, code: 'E_LEASE_UNREADABLE' };
      const serverNow = toMs(pick(answer, 'server_now'));
      run = {
        orgId: ctx.orgId, installId: ctx.installId, service: svc, accountId, artistId: artistId || null, kind,
        leaseId: String(leaseId), fence,
        hardExpiresAt: toMs(pick(answer, 'hard_expires_at')),
        headSeq: pick(answer, 'head_seq') ?? null, headSha256: pick(answer, 'head_sha256') ?? null,
        serverOffsetMs: serverNow === null ? 0 : serverNow - now(),
        state: 'live', startMark: sentMark, startedWall: sentMark.wall,
        lastOkMark: sentMark, lastOkBeatWall: sentMark.wall,
        lastActivityMark: mark(),
        beatTimer: null, retryTimer: null, retryStep: 0, beatPending: false,
        idleTimer: null, capTimer: null, idleWarned: false, capWarned: false, connWarned: false,
        commits: 0, commitWaiters: [], pendingEnd: null, blockerId: null, releasing: null,
      };
      _startBlocker(run);
      run.beatTimer = setI(() => _tick(), cfg.beatMs);
      _armIdle(run);
      _armCap(run);
      log.info(`[capture-lease] acquired ${svc} fence ${fence}`);
      changed();
      return { ok: true, lease: snapshot() };
    } finally {
      acquiring = false;
    }
  }

  function _releaseOrphan(ctx, request) {
    request.then((late) => {
      const leaseId = !answerRefusal(late) ? pick(late, 'lease_id', 'leaseId') : null;
      if (!leaseId) return;
      log.warn('[capture-lease] acquire answered after its timeout; releasing the orphan lease');
      return Promise.resolve().then(() => transport.release({
        orgId: ctx.orgId, installId: ctx.installId, leaseId: String(leaseId), reason: 'released',
      }));
    }).catch((err) => { log.warn('[capture-lease] orphan release failed:', err && err.message); });
  }

  async function _holderFor(service, source) {
    const inline = source && typeof source === 'object' ? (source.holder || null) : null;
    if (inline && typeof inline === 'object') {
      return Object.freeze({
        user: pick(inline, 'user', 'user_name', 'name') || null,
        device: pick(inline, 'device', 'device_label') || null,
        artist: pick(inline, 'artist', 'artist_name') || null,
        startedAt: toMs(pick(inline, 'since', 'acquired_at', 'startedAt')),
        kind: pick(inline, 'kind') === 'reorganise' ? 'reorganise' : 'capture',
      });
    }
    try { await refreshStatus(); } catch (_) { /* holder stays unknown */ }
    const row = statusCache.services[service];
    return row && row.holder ? row.holder : null;
  }

  // ---------------------------------------------------------------- blocker
  function _startBlocker(r) {
    if (!blocker || typeof blocker.start !== 'function') return;
    try { r.blockerId = blocker.start('prevent-app-suspension'); } catch (err) {
      r.blockerId = null;
      log.warn('[capture-lease] powerSaveBlocker.start failed:', err && err.message);
    }
  }
  function _stopBlocker(r) {
    if (!r || r.blockerId === null || r.blockerId === undefined) return;
    try { blocker.stop(r.blockerId); } catch (_) { /* already stopped */ }
    r.blockerId = null;
  }

  // ---------------------------------------------------------------- heartbeat
  function _tick() {
    const r = run;
    if (!r || (r.state !== 'live' && r.state !== 'ending')) return;
    if (_checkConnection(r)) return;
    if (r.beatPending) return; // a beat is still within its timeout
    _beat(r);
  }

  // True when the run was lost on time alone.
  function _checkConnection(r) {
    const since = elapsed(r.lastOkMark);
    if (since >= cfg.lostAfterMs) { _lose(r, 'no_heartbeat'); return true; }
    if (since >= cfg.connectionWarnMs && !r.connWarned) {
      r.connWarned = true;
      emit('connection_warning', { service: r.service, sinceLastOkMs: since });
      changed();
    }
    return false;
  }

  function _beat(r) {
    const sent = mark();
    r.beatPending = true;
    const req = Promise.resolve().then(() => transport.heartbeat({ orgId: r.orgId, installId: r.installId, leaseId: r.leaseId, fence: r.fence }));
    // The answer is honoured whenever it arrives; the timeout only frees the loop.
    req.then((answer) => _beatAnswered(r, sent, answer), (err) => _beatFailed(r, err, true));
    _withTimeout(req, cfg.beatTimeoutMs).then(() => {}, (err) => {
      if (err && err.code === 'E_LEASE_TIMEOUT') _beatFailed(r, err, false);
    }).finally(() => { if (run === r) r.beatPending = false; });
  }

  function _beatAnswered(r, sent, answer) {
    if (run !== r || (r.state !== 'live' && r.state !== 'ending')) return;
    const refusal = answerRefusal(answer);
    if (refusal) {
      if (refusal === LEASE_CODES.LOST) return _lose(r, lostReasonOf(pick(answer, 'reason', 'detail', 'message')), true);
      return _beatFailed(r, leaseError(refusal), false);
    }
    const leaseId = pick(answer, 'lease_id', 'leaseId');
    const fence = pick(answer, 'fence');
    if ((leaseId !== undefined && String(leaseId) !== r.leaseId) || (fence !== undefined && Number(fence) !== r.fence)) {
      return _lose(r, 'fence', true);
    }
    if (sent.mono >= r.lastOkMark.mono) { r.lastOkMark = sent; r.lastOkBeatWall = sent.wall; }
    const serverNow = toMs(pick(answer, 'server_now'));
    if (serverNow !== null) r.serverOffsetMs = serverNow - now();
    r.retryStep = 0;
    if (r.retryTimer) { clearT(r.retryTimer); r.retryTimer = null; }
    if (r.connWarned) { r.connWarned = false; emit('connection_restored', { service: r.service }); changed(); }
    emit('beat', { service: r.service, ok: true });
  }

  function _beatFailed(r, err, fromRelay) {
    if (run !== r || (r.state !== 'live' && r.state !== 'ending')) return;
    const code = leaseCodeOf(err);
    if (fromRelay && code === LEASE_CODES.LOST) return _lose(r, lostReasonOf(err && err.message), true);
    // Typed refusals other than LOST: the server will not keep this lease alive,
    // so it is lost now rather than in 5 min.
    if (fromRelay && code === 'E_LEASE_NOT_HOLDER') return _lose(r, 'fence', true);
    if (fromRelay && (code === 'E_LEASE_NOT_PERMITTED' || /^E_DEVICE_/.test(code || ''))) return _lose(r, 'revoked', true);
    emit('beat', { service: r.service, ok: false, code: code || null });
    // 0012 stops accepting beats at 40:00 server time; commits stay open until
    // hard_expires_at. End the run as cap (deferred while a commit runs), no retry.
    if (fromRelay && code === LEASE_CODES.CAP) { _end(r, 'cap'); return; }
    if (_checkConnection(r)) return;
    if (r.retryTimer) return; // one retry pending at a time
    const steps = cfg.beatRetryMs;
    const wait = steps[Math.min(r.retryStep, steps.length - 1)];
    r.retryStep += 1;
    r.retryTimer = setT(() => {
      r.retryTimer = null;
      if (run !== r || (r.state !== 'live' && r.state !== 'ending')) return;
      if (_checkConnection(r)) return;
      if (!r.beatPending) _beat(r);
    }, wait);
  }

  // ---------------------------------------------------------------- idle + cap
  function activity() {
    const r = run;
    if (!r || r.state !== 'live') return false;
    r.lastActivityMark = mark();
    if (r.idleWarned) { r.idleWarned = false; emit('idle_cleared', { service: r.service }); changed(); }
    return true;
  }

  function _armIdle(r) {
    if (r.idleTimer) clearT(r.idleTimer);
    const idleFor = elapsed(r.lastActivityMark);
    const target = r.idleWarned ? cfg.idleEndMs : cfg.idleWarnMs;
    r.idleTimer = setT(() => _idleCheck(r), Math.max(0, target - idleFor));
  }

  function _idleCheck(r) {
    r.idleTimer = null;
    if (run !== r || r.state !== 'live') return;
    if (r.commits > 0) return; // re-armed when the last commit settles
    const idleFor = elapsed(r.lastActivityMark);
    if (idleFor >= cfg.idleEndMs) return _end(r, 'idle');
    if (idleFor >= cfg.idleWarnMs && !r.idleWarned) {
      r.idleWarned = true;
      emit('idle_warning', { service: r.service, endsInMs: cfg.idleEndMs - idleFor });
      changed();
    }
    _armIdle(r);
  }

  function _armCap(r) {
    if (r.capTimer) clearT(r.capTimer);
    const ran = elapsed(r.startMark);
    const target = r.capWarned ? cfg.capEndMs : cfg.capWarnMs;
    r.capTimer = setT(() => _capCheck(r), Math.max(0, target - ran));
  }

  function _capCheck(r) {
    r.capTimer = null;
    if (run !== r || r.state !== 'live') return;
    if (r.commits > 0) return; // re-armed when the last commit settles
    const ran = elapsed(r.startMark);
    if (ran >= cfg.capEndMs) return _end(r, 'cap');
    if (ran >= cfg.capWarnMs && !r.capWarned) {
      r.capWarned = true;
      emit('cap_warning', { service: r.service, endsInMs: cfg.capEndMs - ran });
      changed();
    }
    _armCap(r);
  }

  // ---------------------------------------------------------------- commit guard
  /**
   * Runs fn({ orgId, service, artistId, leaseId, fence }) as a commit in flight.
   * Refused (no call) when there is no live lease, the cap has passed, or the run
   * is ending. While it runs, idle and cap never end the run. A server refusal
   * that names the lease (E_LEASE_LOST) ends the run as lost.
   */
  async function runCommit(fn) {
    const r = run;
    if (typeof fn !== 'function') return { ok: false, code: LEASE_CODES.INVALID };
    if (!r || r.state === 'lost' || r.state === 'released') return { ok: false, code: r && r.state === 'lost' ? LEASE_CODES.LOST : LEASE_CODES.NONE };
    if (r.state === 'ending') return { ok: false, code: LEASE_CODES.ENDING };
    if (_checkConnection(r)) return { ok: false, code: LEASE_CODES.LOST };
    if (elapsed(r.startMark) >= cfg.capEndMs) { _end(r, 'cap'); return { ok: false, code: LEASE_CODES.CAP }; }
    r.commits += 1;
    changed();
    try {
      const value = await fn({ orgId: r.orgId, service: r.service, artistId: r.artistId, leaseId: r.leaseId, fence: r.fence });
      return { ok: true, value };
    } catch (err) {
      const code = leaseCodeOf(err);
      if (code === LEASE_CODES.LOST && run === r) await _lose(r, lostReasonOf(err && err.message), true);
      return { ok: false, code: code || 'E_LEASE_COMMIT_FAILED', error: err && err.message };
    } finally {
      r.commits -= 1;
      if (r.commits === 0) _afterCommits(r);
    }
  }

  function _afterCommits(r) {
    const waiters = r.commitWaiters.splice(0);
    for (const w of waiters) { try { w(); } catch (_) { /* ignore */ } }
    if (run !== r) return;
    if (r.state === 'ending' && r.pendingEnd) { const reason = r.pendingEnd; r.pendingEnd = null; _finish(r, reason); return; }
    if (r.state !== 'live') return;
    r.lastActivityMark = mark(); // pressing Submit was activity
    if (r.idleWarned) { r.idleWarned = false; emit('idle_cleared', { service: r.service }); }
    _armIdle(r);
    _armCap(r);
    changed();
  }

  function _commitsSettled(r) {
    if (r.commits === 0) return Promise.resolve();
    return new Promise((resolve) => r.commitWaiters.push(resolve));
  }

  // ---------------------------------------------------------------- ending
  function _clearTimers(r) {
    if (r.beatTimer) { clearI(r.beatTimer); r.beatTimer = null; }
    if (r.retryTimer) { clearT(r.retryTimer); r.retryTimer = null; }
    if (r.idleTimer) { clearT(r.idleTimer); r.idleTimer = null; }
    if (r.capTimer) { clearT(r.capTimer); r.capTimer = null; }
  }

  // idle / cap: emitted once; deferred while a commit runs.
  function _end(r, reason) {
    if (run !== r || r.state !== 'live') return;
    if (r.idleTimer) { clearT(r.idleTimer); r.idleTimer = null; }
    if (r.capTimer) { clearT(r.capTimer); r.capTimer = null; }
    r.state = 'ending';
    if (r.commits > 0) { r.pendingEnd = reason; changed(); return; }
    _finish(r, reason);
  }

  function _finish(r, reason) {
    emit('ending', { service: r.service, reason, discardPartials: true });
    release(reason);
  }

  // askServer: the loss came from a server answer, whose message cannot tell a
  // force-expire from a lazy expiry. Release the dead lease first (a no-op on the
  // server that returns the log's end_reason, bounded by releaseTimeoutMs), then
  // emit 'lost' with that reason. A local 5 min timeout is its own truth.
  function _lose(r, reason, askServer = false) {
    if (run !== r || r.state === 'lost' || r.state === 'released') return r.announced || Promise.resolve();
    r.state = 'lost';
    _clearTimers(r);
    _stopBlocker(r);
    changed();
    const announce = (why) => {
      log.warn(`[capture-lease] ${r.service} lease lost (${why})`);
      emit('lost', { service: r.service, artistId: r.artistId, reason: why, discardPartials: true });
    };
    const done = () => {
      if (run === r) run = null;
      emit('released', { service: r.service, reason: 'lost' });
      refreshStatus().catch(() => {});
    };
    // Returns once 'lost' is emitted (never waits for in-flight commits, so a
    // commit that reports the loss can await it without deadlocking).
    if (askServer) {
      r.announced = _releaseCall(r, 'lost').then((res) => { announce(refineLostReason(res && res.endReason, reason)); });
      r.announced.then(() => _commitsSettled(r)).then(done);
    } else {
      announce(reason);
      r.announced = Promise.resolve();
      _commitsSettled(r).then(() => _releaseCall(r, 'lost')).then(done);
    }
    return r.announced;
  }

  async function _releaseCall(r, reason) {
    try {
      const answer = await _withTimeout(Promise.resolve().then(() => transport.release({
        orgId: r.orgId, installId: r.installId, leaseId: r.leaseId, reason,
      })), cfg.releaseTimeoutMs);
      return { ok: true, already: !!(answer && answer.already), endReason: (answer && answer.end_reason) || null };
    } catch (err) {
      log.warn(`[capture-lease] release (${reason}) did not reach the relay:`, err && err.message);
      return { ok: false, code: leaseCodeOf(err) || null };
    }
  }

  /**
   * Ends the run with `reason` ('released' | 'idle' | 'cap' | 'lost'). Idempotent:
   * a second call returns the first call's promise; with no run it is a no-op.
   * Always stops every timer and the blocker; waits for an in-flight commit
   * before telling the server, bounded by releaseTimeoutMs for the relay call.
   */
  function release(reason = 'released') {
    const r = run;
    if (!r) return Promise.resolve({ ok: true, already: true });
    if (r.releasing) return r.releasing;
    if (r.state === 'lost') {
      r.releasing = _commitsSettled(r).then(() => ({ ok: true, already: true, reason: 'lost' }));
      return r.releasing;
    }
    const why = ['released', 'idle', 'cap', 'lost'].includes(reason) ? reason : 'released';
    // A commit in flight needs a live lease to land: keep beating until it settles.
    if (r.commits === 0) _clearTimers(r);
    else {
      if (r.idleTimer) { clearT(r.idleTimer); r.idleTimer = null; }
      if (r.capTimer) { clearT(r.capTimer); r.capTimer = null; }
    }
    if (r.state === 'live') r.state = 'ending';
    if (r.commits === 0) _stopBlocker(r); // otherwise held until the commit lands
    changed();
    r.releasing = (async () => {
      await _commitsSettled(r);
      _clearTimers(r);
      _stopBlocker(r);
      if (r.state === 'lost') return { ok: true, already: true, reason: 'lost' };
      const res = await _releaseCall(r, why);
      r.state = 'released';
      if (run === r) run = null;
      emit('released', { service: r.service, reason: why });
      changed();
      refreshStatus().catch(() => {});
      return { ...res, reason: why };
    })();
    return r.releasing;
  }

  // ---------------------------------------------------------------- lease set
  // Review F4 + N1: an owner tool (merge, move, pitch reassign, their undo)
  // changes several service partitions in ONE local transaction, so it holds
  // several leases at once: one per SERVICE (the server keeps one lease per
  // org x service and binds it to no artist, so one hold covers every artist's
  // partition of that service). The set is held for the WHOLE tool run and
  // never released and re-acquired per artist: that gap let a teammate take
  // the lease and share an artist first (review N1). Each hold is its own run
  // with its own heartbeat, blocker, idle and cap timers (a child manager over
  // the same transport). Captures keep single-lease semantics: while a set is
  // held acquire() is BUSY, and a set is refused while a run is live.
  let group = null;

  function _setOrder(a, b) {
    const pa = a.service === 'pitches' ? 1 : 0;
    const pb = b.service === 'pitches' ? 1 : 0;
    if (pa !== pb) return pa - pb;
    return a.service < b.service ? -1 : a.service > b.service ? 1 : 0;
  }

  function _child() { return createCaptureLeaseManager({ ...deps, transport, relay: undefined }); }

  /**
   * acquireSet([{ service, artistId?, accountId?, kind? }]) -> { ok: true, set } |
   * { ok: false, code, service, holder?, reason? }. One item per service (a
   * repeated service keeps its first item). Taken NON-blocking in a fixed order
   * (services alphabetical, then 'pitches'), all-or-nothing: on the first
   * refusal every hold already taken is released and the refusal is returned
   * with the service it names.
   */
  async function acquireSet(items = []) {
    const seen = new Set();
    const list = [];
    for (const it of Array.isArray(items) ? items : []) {
      const svc = normalizeService(it && it.service);
      if (!svc || seen.has(svc)) continue;
      seen.add(svc);
      list.push({ service: svc, artistId: (it && it.artistId) || null, accountId: (it && it.accountId) || null, kind: (it && it.kind) || 'capture' });
    }
    if (!list.length) return { ok: false, code: LEASE_CODES.INVALID, error: 'no service to lock' };
    if (acquiring || group || (run && (run.state === 'live' || run.state === 'ending'))) {
      return { ok: false, code: LEASE_CODES.BUSY, error: 'a capture is already running on this computer' };
    }
    list.sort(_setOrder);
    acquiring = true;
    const holds = new Map();
    try {
      for (const it of list) {
        const mgr = _child();
        let r;
        try { r = await mgr.acquire(it); } catch (_) { r = { ok: false, code: LEASE_CODES.OFFLINE, reason: 'network' }; }
        if (!r || !r.ok) {
          await Promise.all([...holds.values()].map((h) => h.mgr.release('released').catch(() => {})));
          return { ...(r || { ok: false, code: LEASE_CODES.OFFLINE }), ok: false, service: it.service };
        }
        holds.set(it.service, { service: it.service, mgr, item: it });
      }
      const g = { holds, released: null };
      group = g;
      changed();
      return { ok: true, set: _setApi(g) };
    } finally {
      acquiring = false;
    }
  }

  function _releaseSet(g) {
    if (g.released) return g.released;
    g.released = Promise.all([...g.holds.values()].map((h) => h.mgr.release('released').catch(() => null)))
      .then((rs) => { if (group === g) group = null; changed(); return { ok: true, released: rs.length }; });
    return g.released;
  }

  function _setApi(g) {
    return Object.freeze({
      services: () => [...g.holds.keys()],
      /** The live lease snapshot of `service` in this set, or null. */
      lease: (service) => { const h = g.holds.get(service); return h ? h.mgr.current() : null; },
      /** Runs fn({ [service]: commitCtx }) as a commit in flight on EVERY hold. */
      async runCommitAll(fn) {
        if (g.released) return { ok: false, code: LEASE_CODES.NONE };
        const order = [...g.holds.values()];
        const ctxs = {};
        let failure = null;
        const step = async (i) => {
          if (i === order.length) return fn(ctxs);
          const h = order[i];
          const r = await h.mgr.runCommit(async (ctx) => { ctxs[h.service] = ctx; return step(i + 1); });
          if (!r || !r.ok) {
            if (!failure) failure = { ...(r || { ok: false, code: 'E_LEASE_COMMIT_FAILED' }), service: h.service };
            throw leaseError('E_LEASE_SET_INNER', 'inner commit failed');
          }
          return r.value;
        };
        try {
          return { ok: true, value: await step(0) };
        } catch (err) {
          return failure || { ok: false, code: leaseCodeOf(err) || 'E_LEASE_COMMIT_FAILED', error: err && err.message };
        }
      },
      /** Runs fn(commitCtx) as a commit in flight on the hold of `service` only. */
      runCommit(service, fn) {
        const h = g.holds.get(service);
        if (!h || g.released) return Promise.resolve({ ok: false, code: LEASE_CODES.NONE });
        return h.mgr.runCommit(fn);
      },
      release: () => _releaseSet(g),
      settled: () => Promise.all([...g.holds.values()].map((h) => h.mgr.settled())),
    });
  }

  /** True while a lease set is held (quit must release it). */
  function setHeld() { return !!(group && !group.released); }

  // App quit / window close: an in-flight commit finishes first (the plan never
  // cuts a commit), then the relay call is bounded by releaseTimeoutMs.
  function releaseOnQuit() {
    const g = group;
    const setDone = g ? _releaseSet(g) : null;
    if (!run) return setDone || Promise.resolve({ ok: true, already: true });
    return setDone ? Promise.all([setDone, release('released')]).then((rs) => rs[1]) : release('released');
  }

  // Resolves when no commit is in flight on the current run (or the held set).
  function settled() {
    const own = run ? _commitsSettled(run) : Promise.resolve();
    if (!group) return own;
    return Promise.all([own, ...[...group.holds.values()].map((h) => h.mgr.settled())]).then(() => undefined);
  }

  // ---------------------------------------------------------------- status
  async function refreshStatus() {
    if (statusInFlight) return statusInFlight;
    statusInFlight = (async () => {
      const ctx = await _context();
      if (!ctx.ok) {
        statusCache = { services: {}, fetchedAt: now(), error: LEASE_CODES.OFFLINE, reason: ctx.reason };
        emit('status', status());
        return status();
      }
      try {
        const rows = await _withTimeout(Promise.resolve().then(() => transport.status({ orgId: ctx.orgId })), cfg.beatTimeoutMs);
        const services = {};
        for (const row of Array.isArray(rows) ? rows : []) {
          const n = normalizeStatusRow(row);
          if (n) services[n.service] = Object.freeze({ holder: n.holder, lastRun: n.lastRun });
        }
        statusCache = { services, fetchedAt: now(), error: null };
      } catch (err) {
        // Keep the last answer; say it is stale.
        statusCache = { ...statusCache, error: leaseCodeOf(err) || 'E_LEASE_STATUS' };
      }
      emit('status', status());
      return status();
    })().finally(() => { statusInFlight = null; });
    return statusInFlight;
  }

  function status() {
    const services = {};
    for (const s of SERVICES) {
      const row = statusCache.services[s] || null;
      services[s] = Object.freeze({ holder: row ? row.holder : null, lastRun: row ? row.lastRun : null });
    }
    return Object.freeze({ services: Object.freeze(services), fetchedAt: statusCache.fetchedAt, error: statusCache.error, mine: current() });
  }

  // A visible Connections or capture surface calls watchStatus(); the returned
  // function stops watching. Refreshes now and every statusRefreshMs while any
  // surface watches.
  function watchStatus() {
    statusWatchers += 1;
    if (!statusTimer) statusTimer = setI(() => { refreshStatus().catch(() => {}); }, cfg.statusRefreshMs);
    refreshStatus().catch(() => {});
    let done = false;
    return () => {
      if (done) return;
      done = true;
      statusWatchers = Math.max(0, statusWatchers - 1);
      if (statusWatchers === 0 && statusTimer) { clearI(statusTimer); statusTimer = null; }
    };
  }

  function dispose() {
    if (statusTimer) { clearI(statusTimer); statusTimer = null; }
    statusWatchers = 0;
    return releaseOnQuit();
  }

  return Object.freeze({
    acquire, acquireSet, setHeld, current, release, releaseOnQuit, runCommit, settled, activity,
    on, onLost, status, refreshStatus, watchStatus, dispose,
  });
}

/**
 * Release the lease on app quit. Quit is held while a commit is in flight (up to
 * maxCommitWaitMs, a ceiling for a hung commit), then the release is awaited for
 * at most `timeoutMs` (3 s). Not registered by this unit; a later unit calls it
 * from main.js. Returns detach().
 */
function attachQuitRelease(app, manager, {
  timeoutMs = RELEASE_TIMEOUT_MS, maxCommitWaitMs = QUIT_COMMIT_WAIT_MS, setTimeout: setT = globalThis.setTimeout,
} = {}) {
  if (!app || typeof app.on !== 'function' || !manager) return () => {};
  let done = false;
  const handler = (event) => {
    if (done || !(manager.current() || (typeof manager.setHeld === 'function' && manager.setHeld()))) return;
    done = true;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    const released = manager.releaseOnQuit(); // ends the run now: no new commit may start
    const commitCeiling = new Promise((resolve) => setT(resolve, maxCommitWaitMs));
    const settled = typeof manager.settled === 'function' ? manager.settled() : Promise.resolve();
    Promise.race([settled, commitCeiling])
      .then(() => Promise.race([released, new Promise((resolve) => setT(resolve, timeoutMs))]))
      .catch(() => {})
      .then(() => { try { app.quit(); } catch (_) { /* quitting */ } });
  };
  app.on('before-quit', handler);
  return () => { if (typeof app.removeListener === 'function') app.removeListener('before-quit', handler); };
}

module.exports = {
  createCaptureLeaseManager,
  createLeaseRpcTransport,
  attachQuitRelease,
  normalizeService,
  leaseCodeOf,
  SERVICES,
  LEASE_CODES,
  BEAT_MS,
  LOST_AFTER_MS,
  IDLE_WARN_MS,
  IDLE_END_MS,
  CAP_WARN_MS,
  CAP_END_MS,
  RELEASE_TIMEOUT_MS,
};
