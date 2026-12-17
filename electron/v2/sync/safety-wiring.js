'use strict';

// electron/v2/sync/safety-wiring.js — release 18 sync safety net: the seam
// between the edition sync service and the safety net around it.
//
// electron/ipc-handlers.js _buildEditionSyncService calls attach() once per
// built edition sync service, inside a try/catch, after the service exists:
//
//   require('./v2/sync/safety-wiring').attach({ relay, getIdentity, service, userDataDir });
//
// and hands the service two late-bound seams that always reach the CURRENT
// handle (the service is built before attach runs):
//
//   beforeApply: (x) => safetyWiring.beforeApply(x)
//   isDeclined:  (k, seq, sha) => safetyWiring.isDeclined(k, seq, sha)
//
// beforeApply({ heads }) — both receivers (base and service) call it once per
// cycle before the first download of a new head, so it may fire twice per
// receive cycle. One "Before team update" copy (backup-service
// takePreApplySnapshot) is made per cycle: calls within SNAPSHOT_WINDOW_MS of
// the copy merge their heads into its sidecar (the copy predates both
// applies, so restoring it undoes both and declines both). A failure or skip
// journals E_SNAPSHOT_SKIPPED and NEVER blocks the apply (owner policy).
//
// isDeclined(serverKey, seq, sha256) — a head the person undid by restoring a
// pre-apply copy (backup-service readDeclinedHeads).
//
// The handle also carries the implementations of the safety-net write
// channels (sync-restore-handlers): shrinkAccept, shrinkKeep, publishAnyway,
// applyDeclined. Every one is best effort and never throws into sync.
//
// Lanes H + F (main-process clients), live only when the relay can be called
// (relay.rpc) and an identity is known:
//   orgFlags      org-flags.js: the team's reduce-only sync switches (launch +
//                 every 6 h). Late-bound seams for the service:
//                   pauseGate:    () => safetyWiring.pauseGate()
//                   shrinkPolicy: () => safetyWiring.shrinkPolicy()
//                   verify:       safetyWiring.verifyOptions   (live getters)
//                 and for team-capture-wiring: capturePaused(); for the
//                 updater: ringInputs({ version }).
//   health        health-reporter.js: device_health_report / client_errors_report
//                 on each ok heartbeat (onHeartbeat) and on a rising counter.
//   crosscheck    crosscheck.js: once per local day from the heartbeat tick.
// SYNC.FLAGS and SYNC.CROSSCHECK answer through flags() / crosscheck(); with
// nothing attached they answer E_NOT_READY.

const path = require('path');

const SNAPSHOT_WINDOW_MS = 5000;
// The longest a "Before team update" copy may hold an apply back.
const SNAPSHOT_TIMEOUT_MS = 20 * 1000;
const PARTITION_RE = /^(?:org|artist:[A-Za-z0-9_.-]{1,80}(?::[a-z0-9_-]{1,32})?)$/;
const KEY_RE = /^[A-Za-z0-9_.:-]{1,200}$/;

/**
 * @typedef {object} SafetyHandle
 * @property {boolean} attached  true when a service object was handed over
 * @property {boolean} active    true once a backup service can be reached
 * @property {object|null} service
 * @property {object|null} relay
 * @property {Function|null} getIdentity
 * @property {(x:{heads:object[]}) => Promise<void>} beforeApply
 * @property {(serverKey:string, seq:number, sha256:string) => boolean} isDeclined
 * @property {() => void} detach
 */

let _current = null;

function _defaultBackup() {
  try { return require('../../backup-service').getBackupService(); } catch (_) { return null; }
}
function _appVersion() {
  try { return String(require('../../../package.json').version || '') || null; } catch (_) { return null; }
}

/**
 * @param {{ relay?:object, getIdentity?:Function, service?:object, userDataDir?:string,
 *           backupService?:Function, journal?:{record:Function}, appVersion?:string,
 *           publisher?:{ setPublishAnyway:Function }, now?:Function, log?:object }} [opts]
 * @returns {SafetyHandle}
 */
function attach(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const service = o.service && typeof o.service === 'object' ? o.service : null;
  const userDataDir = typeof o.userDataDir === 'string' && o.userDataDir ? o.userDataDir : null;
  const backup = typeof o.backupService === 'function' ? o.backupService : _defaultBackup;
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const snapshotTimeoutMs = Number.isFinite(o.snapshotTimeoutMs) && o.snapshotTimeoutMs > 0 ? o.snapshotTimeoutMs : SNAPSHOT_TIMEOUT_MS;
  const warn = (msg) => { try { if (o.log && typeof o.log.warn === 'function') o.log.warn(msg); } catch (_) { /* no log */ } };
  let journalSink = o.journal && typeof o.journal.record === 'function' ? o.journal : null;
  if (!journalSink && userDataDir) {
    try { journalSink = require('./sync-journal').createSyncJournal({ userDataDir }); } catch (_) { journalSink = null; }
  }
  const journal = (e) => { try { if (journalSink) journalSink.record(e); } catch (_) { /* never fails sharing */ } };

  // ---- one pre-apply copy per receive cycle ------------------------------------
  const snap = { at: null, path: null, inflight: null };
  function roleOf() {
    try {
      const st = service && typeof service.status === 'function' ? service.status() : null;
      return st && typeof st.role === 'string' ? st.role : null;
    } catch (_) { return null; }
  }
  function headsOf(heads) {
    const out = [];
    for (const h of Array.isArray(heads) ? heads : []) {
      if (!h || typeof h !== 'object') continue;
      const serverKey = typeof h.serverKey === 'string' ? h.serverKey : (typeof h.partition_key === 'string' ? h.partition_key : '');
      const seq = Number(h.seq);
      if (!serverKey || !Number.isFinite(seq) || typeof h.sha256 !== 'string') continue;
      out.push({ serverKey, ...(typeof h.localPartition === 'string' ? { localPartition: h.localPartition } : {}), seq, sha256: h.sha256 });
    }
    return out;
  }
  // The copy made earlier this cycle predates these heads too: name them in its sidecar.
  function mergeIntoSidecar(copyPath, list) {
    try {
      const bk = require('../db/backup');
      const side = bk.readPreApplySidecar(copyPath);
      if (!side) return false;
      const have = new Set(side.heads.map((h) => `${h.serverKey}\u0000${h.seq}\u0000${h.sha256}`));
      const add = list.filter((h) => !have.has(`${h.serverKey}\u0000${h.seq}\u0000${h.sha256}`));
      if (!add.length) return true;
      const next = { ...side, heads: [...side.heads, ...bk.normalizePreApplyHeads(add)] };
      const { atomicWriteSync } = require('../../atomic-write');
      atomicWriteSync(bk.preApplySidecarPath(copyPath), Buffer.from(JSON.stringify(next), 'utf8'));
      return true;
    } catch (_) { return false; }
  }
  async function take(list) {
    const svc = backup();
    if (!svc || typeof svc.takePreApplySnapshot !== 'function') {
      return { ok: false, code: 'E_SNAPSHOT_SKIPPED', reason: 'no-backup-service' };
    }
    // A copy that takes longer than snapshotTimeoutMs never holds the apply
    // back: it is recorded as skipped ('timeout') and the update applies.
    let timer = null;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, code: 'E_SNAPSHOT_SKIPPED', reason: 'timeout' }), snapshotTimeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    try {
      const r = await Promise.race([
        Promise.resolve().then(() => svc.takePreApplySnapshot({ heads: list, role: roleOf(), appVersion: typeof o.appVersion === 'string' ? o.appVersion : _appVersion() })),
        timedOut,
      ]);
      return r && typeof r === 'object' ? r : { ok: false, code: 'E_SNAPSHOT_SKIPPED', reason: 'no-answer' };
    } catch (_) {
      return { ok: false, code: 'E_SNAPSHOT_SKIPPED', reason: 'threw' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  async function beforeApply(arg) {
    try {
      const list = headsOf(arg && arg.heads);
      if (!list.length) return;
      // A copy for this cycle is being made: wait for it (it must exist before any apply).
      if (snap.inflight) { try { await snap.inflight; } catch (_) { /* recorded below */ } }
      const t = now();
      if (snap.at !== null && t - snap.at >= 0 && t - snap.at < SNAPSHOT_WINDOW_MS) {
        if (snap.path) mergeIntoSidecar(snap.path, list);
        return; // at most one copy (or one skip) per receive cycle
      }
      snap.inflight = take(list);
      let r;
      try { r = await snap.inflight; } finally { snap.inflight = null; }
      snap.at = now();
      if (r && r.ok) {
        snap.path = typeof r.path === 'string' ? r.path : null;
        journal({ kind: 'pre-apply', code: null, partition: null, seq: null, detail: { heads: list.length, reused: !!r.reused }, message: r.name ? `copy ${path.basename(String(r.name))}` : null });
        return;
      }
      snap.path = null;
      // E_SNAPSHOT_FAILED as well as a skip: either way there is no undo point this time.
      journal({ kind: 'pre-apply', code: 'E_SNAPSHOT_SKIPPED', partition: null, seq: null, detail: { heads: list.length, reason: (r && typeof r.reason === 'string' ? r.reason : (r && r.code) || 'unknown').slice(0, 60) } });
      warn(`[safety-net] no "Before team update" copy this time (${(r && (r.reason || r.code)) || 'unknown'}); the update applies anyway`);
    } catch (_) { /* never blocks an apply */ }
  }

  // ---- declined heads (a restored pre-apply copy) -------------------------------
  function readDeclined() {
    if (!userDataDir) return {};
    try { return require('../../backup-service').readDeclinedHeads(userDataDir) || {}; } catch (_) { return {}; }
  }
  function isDeclined(serverKey, seq, sha256) {
    try {
      const e = readDeclined()[serverKey];
      return !!(e && Number(e.seq) === Number(seq) && e.sha256 === sha256);
    } catch (_) { return false; }
  }
  // Local partition of a server key, from the receivers' status (never the network).
  function localOf(serverKey) {
    try {
      const st = service && typeof service.status === 'function' ? service.status() : null;
      const base = st && st.receiver && st.receiver.partitions ? st.receiver.partitions[serverKey] : null;
      if (base && typeof base.localPartition === 'string') return base.localPartition;
      const svc = st && st.serviceEditions && st.serviceEditions.receiver && st.serviceEditions.receiver.partitions
        ? st.serviceEditions.receiver.partitions[serverKey] : null;
      if (svc && typeof svc.partition === 'string') return svc.partition;
    } catch (_) { /* unknown */ }
    return null;
  }
  const kickCheck = () => {
    try {
      if (service && typeof service.checkNow === 'function') Promise.resolve().then(() => service.checkNow()).catch(() => { /* the next poll retries */ });
    } catch (_) { /* best effort */ }
  };
  const partitionArg = (p) => (p && typeof p === 'object' && typeof p.partition === 'string' && (PARTITION_RE.test(p.partition) || KEY_RE.test(p.partition)) ? p.partition : null);
  const refused = (code, message) => ({ ok: false, code, message });
  const NO_SYNC = 'Sharing is not running on this Mac right now.';
  const NOT_FOUND = 'There is nothing set aside for that artist.';

  /** SYNC.APPLY_DECLINED ({ partition | serverKey }) — "apply it after all". */
  function applyDeclined(payload) {
    try {
      const want = partitionArg(payload) || (payload && typeof payload.serverKey === 'string' && KEY_RE.test(payload.serverKey) ? payload.serverKey : null);
      if (!want) return refused('E_BAD_ARGUMENT', 'Choose which update to apply.');
      if (!userDataDir) return refused('E_NO_SYNC', NO_SYNC);
      const keys = Object.keys(readDeclined()).filter((k) => k === want || localOf(k) === want);
      if (!keys.length) return refused('E_NOT_FOUND', NOT_FOUND);
      const backupService = require('../../backup-service');
      let cleared = 0;
      for (const k of keys) {
        if (backupService.clearDeclinedHead(userDataDir, k)) cleared += 1;
        try { if (service && typeof service.clearSkip === 'function') service.clearSkip(k); } catch (_) { /* ignore */ }
      }
      try { if (service && typeof service.clearSkip === 'function') service.clearSkip(want); } catch (_) { /* ignore */ }
      journal({ kind: 'declined', code: null, partition: PARTITION_RE.test(want) ? want : null, seq: null, detail: { action: 'apply', heads: cleared } });
      kickCheck();
      return { ok: true, partition: want, cleared, checking: !!service };
    } catch (_) { return refused('E_APPLY_DECLINED', 'The update could not be brought back. Try again.'); }
  }
  /** SYNC.SHRINK_ACCEPT ({ partition }) — take the team's smaller update (the service checks right after). */
  function shrinkAccept(payload) {
    try {
      const p = partitionArg(payload);
      if (!p) return refused('E_BAD_ARGUMENT', 'Choose which artist to update.');
      if (!service || typeof service.acceptShrink !== 'function') return refused('E_NO_SYNC', NO_SYNC);
      const r = service.acceptShrink(p) || {};
      if (!r.ok) return refused(r.error === 'E_NOT_FOUND' ? 'E_NOT_FOUND' : (r.error || 'E_SHRINK_ACCEPT'), r.error === 'E_NOT_FOUND' ? NOT_FOUND : 'That choice could not be saved. Try again.');
      return { ok: true, partition: p, seq: Number.isInteger(r.seq) ? r.seq : null, checking: true };
    } catch (_) { return refused('E_SHRINK_ACCEPT', 'That choice could not be saved. Try again.'); }
  }
  /** SYNC.SHRINK_KEEP ({ partition }) — keep this Mac's numbers. */
  function shrinkKeep(payload) {
    try {
      const p = partitionArg(payload);
      if (!p) return refused('E_BAD_ARGUMENT', 'Choose which artist to keep.');
      if (!service || typeof service.keepCurrent !== 'function') return refused('E_NO_SYNC', NO_SYNC);
      const r = service.keepCurrent(p) || {};
      if (!r.ok) return refused(r.error === 'E_NOT_FOUND' ? 'E_NOT_FOUND' : (r.error || 'E_SHRINK_KEEP'), r.error === 'E_NOT_FOUND' ? NOT_FOUND : 'That choice could not be saved. Try again.');
      return { ok: true, partition: p, kept: true };
    } catch (_) { return refused('E_SHRINK_KEEP', 'That choice could not be saved. Try again.'); }
  }
  /** SYNC.PUBLISH_ANYWAY ({ partition }) — share past the writer's shrink check, once. */
  function publishAnyway(payload) {
    try {
      const p = partitionArg(payload);
      if (!p) return refused('E_BAD_ARGUMENT', 'Choose which artist to share.');
      const pub = o.publisher && typeof o.publisher.setPublishAnyway === 'function' ? o.publisher : require('./edition-publisher');
      if (!pub.setPublishAnyway(p)) return refused('E_BAD_ARGUMENT', 'Choose which artist to share.');
      journal({ kind: 'shrink', code: null, partition: PARTITION_RE.test(p) ? p : null, seq: null, detail: { action: 'publish_anyway' } });
      try {
        if (service && typeof service.publishNow === 'function') Promise.resolve().then(() => service.publishNow()).catch(() => { /* the next share takes it */ });
      } catch (_) { /* best effort */ }
      return { ok: true, partition: p, queued: true };
    } catch (_) { return refused('E_PUBLISH_ANYWAY', 'That choice could not be saved. Try again.'); }
  }

  // ---- lanes H + F: org flags, health reports, the daily cross-check ----------
  const relay = o.relay && typeof o.relay === 'object' ? o.relay : null;
  const getIdentity = typeof o.getIdentity === 'function' ? o.getIdentity : null;
  const live = !!(relay && typeof relay.rpc === 'function' && getIdentity);
  const heartbeatOf = () => {
    try { const st = service && typeof service.status === 'function' ? service.status() : null; return (st && st.heartbeat) || {}; } catch (_) { return {}; }
  };
  const version = typeof o.appVersion === 'string' ? o.appVersion : _appVersion();
  let orgFlags = null;
  let health = null;
  let crosscheck = null;
  if (live) {
    try {
      orgFlags = require('./org-flags').createOrgFlags({
        relay, getIdentity, userDataDir, appVersion: version, now, log: o.log,
        listDevices: typeof o.listDevices === 'function' ? o.listDevices : null,
        getDeviceId: () => (typeof heartbeatOf().deviceId === 'string' ? heartbeatOf().deviceId : null),
        isEvidenceWriter: () => heartbeatOf().evidenceWriter === true,
        ...(o.timers ? { timers: o.timers } : {}),
      });
    } catch (_) { orgFlags = null; }
    try {
      const j = journalSink && typeof journalSink.tail === 'function' ? journalSink : null;
      health = require('./health-reporter').createHealthReporter({
        relay, getIdentity, service, journal: j, userDataDir, appVersion: version, now, log: o.log,
        flagsSeenAt: () => (orgFlags ? orgFlags.fetchedAt() : null),
        ...(o.timers ? { timers: o.timers } : {}),
      });
    } catch (_) { health = null; }
    try {
      crosscheck = require('./crosscheck').createCrosscheck({
        relay, getIdentity, service, userDataDir, now, log: o.log,
        ...(o.dbPath ? { dbPath: o.dbPath } : {}),
        ...(typeof o.runCrosscheckWorker === 'function' ? { runWorker: o.runCrosscheckWorker } : {}),
      });
    } catch (_) { crosscheck = null; }
  }
  function startClients() {
    try { if (orgFlags) orgFlags.start(); } catch (_) { /* optional */ }
    try { if (health) health.start(); } catch (_) { /* optional */ }
  }
  function stopClients() {
    try { if (orgFlags) orgFlags.stop(); } catch (_) { /* ignore */ }
    try { if (health) health.stop(); } catch (_) { /* ignore */ }
  }
  /** The service's heartbeat answered: health report, new error codes, the daily cross-check. */
  function onHeartbeat(st) {
    try {
      if (!st || st.state !== 'ok') return;
      if (health) health.onHeartbeat(st).catch(() => {});
      if (crosscheck) { const p = crosscheck.maybeDaily(); if (p) p.catch(() => {}); }
    } catch (_) { /* never fails sharing */ }
  }

  const handle = {
    attached: !!service,
    active: !!service,
    service,
    relay: o.relay && typeof o.relay === 'object' ? o.relay : null,
    getIdentity: typeof o.getIdentity === 'function' ? o.getIdentity : null,
    userDataDir,
    beforeApply,
    isDeclined,
    applyDeclined,
    shrinkAccept,
    shrinkKeep,
    publishAnyway,
    orgFlags,
    health,
    crosscheck,
    onHeartbeat,
    start: startClients,
    stop: stopClients,
    detach() { stopClients(); if (_current === handle) _current = null; },
  };
  if (_current && _current !== handle) { try { _current.stop(); } catch (_) { /* ignore */ } }
  _current = handle;
  if (live && o.autoStart !== false) startClients();
  return handle;
}

/** The most recently attached handle, or null. */
function current() { return _current; }

/** Late-bound seam for the service's deps.beforeApply: the current handle's, or nothing. */
async function beforeApply(arg) {
  try { if (_current) await _current.beforeApply(arg); } catch (_) { /* never blocks an apply */ }
}
/** Late-bound seam for the service's deps.isDeclined. */
function isDeclined(serverKey, seq, sha256) {
  try { return !!(_current && _current.isDeclined(serverKey, seq, sha256)); } catch (_) { return false; }
}
/**
 * The sync-restore-handlers deps: each answers through the current handle, or
 * { ok:false, code:'E_NO_SYNC' } while no service is attached.
 */
function restoreImpl() {
  const via = (name) => (payload) => {
    const h = _current;
    if (!h || typeof h[name] !== 'function') return { ok: false, code: 'E_NO_SYNC', message: 'Sharing is not running on this Mac right now.' };
    return h[name](payload);
  };
  return { shrinkAccept: via('shrinkAccept'), shrinkKeep: via('shrinkKeep'), publishAnyway: via('publishAnyway'), applyDeclined: via('applyDeclined') };
}

// ---- lanes H + F late-bound seams (inert with nothing attached) ----------------
const NOT_READY = Object.freeze({ ok: false, code: 'E_NOT_READY', error: 'This part of sharing is not ready yet.', message: 'This part of sharing is not ready yet.' });
const _flags = () => (_current && _current.orgFlags) || null;

/** Service deps.pauseGate: null, or { code, reason } while a team switch pauses sharing. */
function pauseGate() {
  try { const f = _flags(); return f ? f.pauseGate() : null; } catch (_) { return null; }
}
/** Service deps.shrinkPolicy: 'warn' unless the team says 'enforce'. */
function shrinkPolicy() {
  try { const f = _flags(); return { mode: f ? f.shrinkMode() : 'warn' }; } catch (_) { return { mode: 'warn' }; }
}
/**
 * Service deps.verify (edition-apply verifyModes reads it at each apply):
 * containment keeps its own default ('enforce'); the hold check is 'warn'
 * unless the team says 'enforce'.
 */
const verifyOptions = Object.freeze({
  get hold() {
    try { const f = _flags(); return f && f.verifyMode() === 'enforce' ? 'enforce' : 'warn'; } catch (_) { return 'warn'; }
  },
});
/** team-capture-wiring: no new capture lease while the team paused streaming captures. */
function capturePaused() {
  try { const f = _flags(); return !!(f && f.capturePaused()); } catch (_) { return false; }
}
/** Late-bound seam for the service's deps.onHeartbeat. */
function onHeartbeat(st) {
  try { if (_current && typeof _current.onHeartbeat === 'function') _current.onHeartbeat(st); } catch (_) { /* never fails sharing */ }
}
/** The updater's ring inputs (updater-logic ringDecision), or null with nothing attached. */
function ringInputs(args) {
  try { const f = _flags(); return f ? f.ringInputs(args || {}) : null; } catch (_) { return null; }
}
/** SYNC.FLAGS. */
function flags() {
  try { const f = _flags(); return f ? f.snapshot() : { ...NOT_READY }; } catch (_) { return { ...NOT_READY }; }
}
/** SYNC.CROSSCHECK ({ force? }). */
function crosscheck(payload) {
  try {
    const c = _current && _current.crosscheck;
    return c ? c.handle(payload && typeof payload === 'object' ? payload : {}) : { ...NOT_READY };
  } catch (_) { return { ...NOT_READY }; }
}

module.exports = {
  attach, current, beforeApply, isDeclined, restoreImpl, SNAPSHOT_WINDOW_MS, SNAPSHOT_TIMEOUT_MS,
  pauseGate, shrinkPolicy, verifyOptions, capturePaused, onHeartbeat, ringInputs, flags, crosscheck,
};
