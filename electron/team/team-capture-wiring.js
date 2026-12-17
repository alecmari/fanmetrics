'use strict';

// PLAN-TEAM-SYNC integration: wires the team capture lock (U5 lease manager,
// U7 capture-host seam, U8 status handlers) to the service editions (U6) of
// THE edition sync service, whose relay and identity come from the one shared
// cloud session in ipc-handlers.js (R7: never a second session).
//
// Lifecycle follows the edition service exactly:
//   service started  (signed in, sharing on, relay OK) -> connect
//   service stopped  (sign-out, sharing off, org switch, quit) -> disconnect
// so a signed-out Mac holds no lease manager, no status timer and no publisher.
//
// Flags (team-capture.teamCaptureFlags): SA_TEAM_CAPTURE=1 requires
// SA_SERVICE_EDITIONS=1. With team capture off this module does nothing and the
// service object passes through untouched.
//
// Pure: no Electron import. ipc-handlers passes the real modules; tests pass
// fakes.

const SERVICES = Object.freeze(['spotify', 'apple', 'amazon', 'pandora', 'pitches']);
const PARTITION_RE = /^artist:(.+):(spotify|apple|amazon|pandora|pitches)$/;

const CAPTURE_PAUSED_CODE = 'E_CAPTURE_PAUSED_BY_TEAM';

function _ms(v) {
  if (v == null) return null;
  const n = typeof v === 'number' ? v : Date.parse(String(v));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * serviceEditions.status() (+ the edition service's deviceLabels) -> the rows
 * U8's TEAM_CAPTURE.PARTITIONS answers (team-capture-handlers.partitionDto):
 *   { artistId: <LOCAL account id>, service, from, at, state: 'ok'|'stale'|'failed' }
 * One row per local service partition, merged from what this Mac received
 * (receiver.byPartition) and what it shared (publisher.partitions). The
 * artistId is the local account id so the renderer can name the artist.
 */
function partitionRows(svcStatus, { deviceLabels = {} } = {}) {
  const s = svcStatus && typeof svcStatus === 'object' ? svcStatus : {};
  const received = (s.receiver && s.receiver.byPartition) || {};
  const shared = (s.publisher && s.publisher.partitions) || {};
  const keys = new Set([...Object.keys(received), ...Object.keys(shared)]);
  const rows = [];
  for (const key of keys) {
    const m = PARTITION_RE.exec(key);
    if (!m) continue;
    const r = received[key] || null;
    const p = shared[key] || null;
    const recvAt = r ? _ms(r.appliedAt) : null;
    const pubAt = p ? (_ms(p.committedAt) || _ms(p.at)) : null;
    const mineNewer = pubAt != null && (recvAt == null || pubAt >= recvAt);
    let state = 'ok';
    if (mineNewer && p.state === 'not_shared') state = 'failed';
    else if (!mineNewer && r && r.lastError) state = r.waiting ? 'stale' : 'failed';
    const sender = r && r.senderDeviceId ? String(r.senderDeviceId) : null;
    const from = mineNewer ? null : (sender && deviceLabels && deviceLabels[sender]) || null;
    const at = mineNewer ? pubAt : recvAt;
    // §5.3b: a head held until the rest of an owner's bundle arrives, said
    // with the owner's name.
    const gate = !mineNewer && r ? bundleWait(r, deviceLabels) : null;
    if (at == null && state === 'ok' && !gate) continue; // nothing to say yet
    // r11: a reorganisation this Mac can't finish until the owner publishes again.
    const stuck = !mineNewer && !!(r && r.stuck === true && r.lastError);
    rows.push({ artistId: m[1], service: m[2], from, at, state: stuck ? 'failed' : state, ...(stuck ? { stuck: true } : (gate || {})) });
  }
  return rows;
}

// §5.3b: the receiver holds a partition whose owner bundle is not complete
// on this Mac yet (service-receiver E_SERVICE_BUNDLE_INCOMPLETE, or a capture's
// catch-up E_SERVICE_BUNDLE_HELD): "Waiting for the rest of Alec’s update to Elias".
const WAIT_KINDS = Object.freeze({ E_SERVICE_BUNDLE_INCOMPLETE: 'bundle', E_SERVICE_BUNDLE_HELD: 'bundle' });

// A device label ("Alec’s MacBook Pro") -> the person's first name, or null.
// One rule with the capture gate's words (only a possessive names a person).
function _personOf(label) {
  return require('../v2/sync/capture-gate').personOf(label);
}
function _possessive(name) { return name ? (/s$/i.test(name) ? `${name}\u2019` : `${name}\u2019s`) : 'the owner\u2019s'; }

/** "Waiting for the rest of Alec’s update" (+ " to Elias" when the artist is named). */
function bundleWaitWords(by, artist = null) {
  return `Waiting for the rest of ${_possessive(by)} update${artist ? ` to ${artist}` : ''}`;
}

/** A received partition record -> { wait: 'bundle', waitBy, note } | null. */
function bundleWait(rec, deviceLabels = {}) {
  const err = rec && rec.lastError;
  const kind = err && WAIT_KINDS[err.code];
  if (!kind) return null;
  const label = err.byDeviceId && deviceLabels ? deviceLabels[err.byDeviceId] : null;
  const by = _personOf(label);
  return { wait: kind, waitBy: by, waitArtist: null, note: bundleWaitWords(by) };
}

/**
 * createTeamCaptureWiring({ teamCapture, handlers, captureHost, env, log, bundleDeps, journal })
 *   teamCapture  electron/capture/team-capture.js
 *   handlers     electron/ipc/team-capture-handlers.js
 *   captureHost  () => electron/capture/capture-host.js (lazy; endTeamCapture)
 *   bundleDeps   () => extra team/bundle-run deps (nameOf, selfName, replay, quiesce, onApplied)
 *   settleEveryMs  how often an unconfirmed owner bundle is asked about (§5.3b)
 * -> { flags, connect(service, { relay, getContext }), disconnect(), wrapService(service, deps), connected() }
 */
function createTeamCaptureWiring({ teamCapture, handlers, captureHost = null, env = process.env, log = null, settleEveryMs = 60 * 1000, timers = null, bundleDeps = null, journal = null, capturePaused = null } = {}) {
  // Release 18 lane F1: the team's "streaming captures paused" switch (safety-wiring, reduce-only).
  const capturePausedNow = () => {
    try {
      if (typeof capturePaused === 'function') return capturePaused() === true;
      return require('../v2/sync/safety-wiring').capturePaused() === true;
    } catch (_) { return false; }
  };
  const bDeps = () => {
    let extra = {};
    try { extra = (typeof bundleDeps === 'function' ? bundleDeps() : bundleDeps) || {}; } catch (_) { extra = {}; }
    return { teamCapture, ...(journal ? { journal } : {}), ...extra };
  };
  const flags = teamCapture.teamCaptureFlags(env);
  const say = (lvl, msg) => { try { if (log && typeof log[lvl] === 'function') log[lvl](msg); } catch (_) { /* ignore */ } };
  if (flags.inconsistent) say('warn', `[team-capture] ${flags.reason}`);
  let wired = null; // { manager, unsubs: [] }

  function connect(service, { relay = null, getContext = null } = {}) {
    if (!flags.enabled || wired) return wired ? wired.manager : null;
    const se = service && service.serviceEditions;
    if (!se) {
      say('warn', '[team-capture] service editions are not running; the capture lock stays off');
      return null;
    }
    teamCapture.configureTeamCapture({
      enabled: true, ...(journal ? { journal } : {}),
      // Fix round 2: before the team cutover the main computer's writes run unleased.
      ...(typeof se.writerUnleased === 'function' ? { unleasedNow: () => se.writerUnleased() } : {}),
    });
    const manager = teamCapture.connectLeaseRelay({
      relay,
      getContext,
      servicePublisher: {
        publishNow: (partition, lease) => se.publishNow(partition, lease),
        ...(typeof se.publishLanded === 'function' ? { landed: (partition) => se.publishLanded(partition) } : {}),
      },
      catchUp: (partition, lease, opts = {}) => se.catchUpPartition(partition, lease, opts),
      resolveArtistId: (accountId) => se.resolveArtistId(accountId),
      // §5.3b: owner tools reach the team as ONE bundle (migration 0014).
      ...(se.bundle ? { bundle: se.bundle } : {}),
      // Release 18 sync-wire: no lease before this Mac has seen the team cut over.
      // Release 18 lane F1 (reduce-only): no new capture lease while the team
      // paused streaming captures (org flag service_capture_paused). A seed
      // lease never reaches the gate; a reorganise lease is not a capture.
      // (Every service this app builds has captureGate; one without it, an
      // older build in tests, keeps its old shape: no gate.)
      ...(typeof se.captureGate === 'function' ? {
        gate: async (args) => {
          const kind = args && typeof args.kind === 'string' ? args.kind : 'capture';
          if (kind !== 'reorganise' && capturePausedNow()) {
            return { code: CAPTURE_PAUSED_CODE, error: 'Streaming captures are paused for the team right now.' };
          }
          return se.captureGate(args);
        },
      } : {}),
    });
    if (!manager) return null;
    const unsubs = [];
    handlers.setTeamCaptureLeaseManager(manager);
    // Release 18 sync-wire: STATUS says why captures wait, and the renderer
    // re-reads the moment the gate opens (a format-2 base edition applied).
    if (typeof handlers.setTeamCaptureGate === 'function' && typeof se.captureGate === 'function') {
      handlers.setTeamCaptureGate((args) => se.captureGate(args));
      unsubs.push(() => { try { handlers.setTeamCaptureGate(null); } catch (_) { /* ignore */ } });
      if (typeof se.onCaptureGateOpen === 'function') {
        const offGate = se.onCaptureGateOpen(() => { try { if (typeof handlers.notifyTeamCaptureChanged === 'function') handlers.notifyTeamCaptureChanged(); } catch (_) { /* ignore */ } });
        if (typeof offGate === 'function') unsubs.push(offGate);
      }
    }
    handlers.setTeamCapturePartitionSource(() => {
      let labels = {};
      try { labels = ((service.status && service.status()) || {}).deviceLabels || {}; } catch (_) { labels = {}; }
      return partitionRows(se.status(), { deviceLabels: labels });
    });
    // §5.3b: the owner's reorganisation on this Mac, in words (or an unreadable record).
    if (typeof handlers.setTeamCaptureBundleSource === 'function') {
      handlers.setTeamCaptureBundleSource({ status: () => require('./bundle-run').bundleStatus(bDeps()) });
    }
    // A run that ended (someone may have committed) makes the receiver look now.
    if (typeof manager.on === 'function' && typeof se.noteLeaseStatus === 'function') {
      const off = manager.on('status', (st) => { try { se.noteLeaseStatus(st); } catch (_) { /* ignore */ } });
      if (typeof off === 'function') unsubs.push(off);
    }
    // An owner bundle whose answer never came is settled now (a restart) and
    // on every tick until the server says committed or missing.
    const setI = (timers && timers.setInterval) || globalThis.setInterval;
    const clearI = (timers && timers.clearInterval) || globalThis.clearInterval;
    let settling = false;
    const settle = () => {
      if (settling) return;
      let st = null;
      try { st = require('./bundle-run').bundleStatus(bDeps()); } catch (_) { st = null; }
      if (!st || st.corrupt || st.state !== 'unknown') return;
      settling = true;
      Promise.resolve()
        // Review 9 F1: under the owner-tool mutex + the bundle's artists' locks; never waits.
        .then(() => require('./owner-tool-lock').settleBundle(bDeps()))
        .then((r) => {
          if (r && !r.done) say('warn', `[team-capture] reorganisation not confirmed yet: ${r.code || 'waiting'}`);
          if (r && r.done) { try { if (typeof handlers.notifyTeamCaptureChanged === 'function') handlers.notifyTeamCaptureChanged(); } catch (_) { /* ignore */ } return se.checkNow(); }
          return null;
        })
        .catch(() => {}).finally(() => { settling = false; });
    };
    if (settleEveryMs > 0) {
      const t = setI(settle, settleEveryMs);
      if (t && typeof t.unref === 'function') t.unref();
      unsubs.push(() => { try { clearI(t); } catch (_) { /* ignore */ } });
      settle();
    }
    wired = { manager, unsubs, settle };
    say('info', '[team-capture] capture lock connected');
    return manager;
  }

  async function disconnect() {
    if (!wired) return false;
    const w = wired;
    wired = null;
    for (const off of w.unsubs) { try { off(); } catch (_) { /* ignore */ } }
    try { handlers.setTeamCapturePartitionSource(null); } catch (_) { /* ignore */ }
    try { if (typeof handlers.setTeamCaptureBundleSource === 'function') handlers.setTeamCaptureBundleSource(null); } catch (_) { /* ignore */ }
    await teamCapture.disconnectLeaseRelay({
      endRun: () => {
        const host = typeof captureHost === 'function' ? captureHost() : captureHost;
        return host && typeof host.endTeamCapture === 'function' ? host.endTeamCapture() : undefined;
      },
    });
    try { handlers.setTeamCaptureLeaseManager(null); } catch (_) { /* ignore */ }
    try { teamCapture.configureTeamCapture({ unleasedNow: null }); } catch (_) { /* ignore */ }
    say('info', '[team-capture] capture lock disconnected');
    return true;
  }

  /**
   * Wrap an edition sync service so the capture lock connects after start()
   * and disconnects BEFORE stop() (a capture still committing needs the
   * service to publish). With team capture off the service is returned as is.
   */
  function wrapService(service, deps = {}) {
    if (!flags.enabled || !service) return service;
    return {
      ...service,
      start: async (...args) => {
        const r = await service.start(...args);
        try { connect(service, deps); } catch (err) { say('warn', `[team-capture] connect failed: ${err && err.message}`); }
        return r;
      },
      stop: async (...args) => {
        try { await disconnect(); } catch (_) { /* the service still stops */ }
        return service.stop(...args);
      },
    };
  }

  return { flags, connect, disconnect, wrapService, connected: () => !!wired, settleNow: () => (wired ? wired.settle() : undefined) };
}

module.exports = { createTeamCaptureWiring, partitionRows, bundleWait, bundleWaitWords, SERVICES, CAPTURE_PAUSED_CODE };
