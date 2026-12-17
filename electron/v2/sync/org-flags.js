'use strict';

// electron/v2/sync/org-flags.js — release 18 sync safety net, lane F1: the
// org-wide sync switches the owner/admin flips on the server
// (public.org_sync_flags, supabase/platform-migrations/0015_sync_safety.sql).
//
// Fetched with org_sync_flags_get at launch and every 6 hours (unref'd timer),
// cached in <userData>/editions/org-flags.json. A fetch that fails, or an
// answer that cannot be read, keeps the last good cache (in memory and on
// disk). A cache written for another org is ignored.
//
// REDUCE-ONLY (owner ruling). A flag can only pause or tighten something on
// this Mac; nothing here can start collection, raise a frequency or loosen a
// check:
//   publish_paused / receive_paused   publishing / receiving on this Mac pauses (pauseGate)
//   min_app_version                   this Mac is older -> sharing pauses
//   service_capture_paused            no new streaming-capture lease
//   auto_update_paused                no automatic update install (ring)
//   shrink_mode / verify_mode         'enforce' only when the server says
//                                     exactly 'enforce'; anything else 'warn'
//   diag_upload_allowed               exposed for the diagnostics lane only
//   ring {early_device_ids, hold_hours}  who installs updates first
// A boolean is on only when it is exactly true. Unknown keys and malformed
// values are dropped (never "repaired" into an active switch).
//
// Also kept (read-only RPC, same cadence): device_health_list, for the update
// ring (an early device healthy on a new version) and the team's app versions
// (F3). listDevices (the org roster, appVersion per device) is used for the
// versions when given.

const fs = require('fs');
const path = require('path');

const REFRESH_MS = 6 * 60 * 60 * 1000;
const FILE_NAME = 'org-flags.json';
const BOOL_FLAGS = Object.freeze(['publish_paused', 'receive_paused', 'service_capture_paused', 'auto_update_paused', 'diag_upload_allowed']);
const MODE_FLAGS = Object.freeze(['verify_mode', 'shrink_mode']);
const KNOWN_FLAGS = Object.freeze([...BOOL_FLAGS, ...MODE_FLAGS, 'min_app_version', 'ring']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION_RE = /^[0-9]{1,4}(\.[0-9]{1,4}){0,3}$/;
const APP_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;

const PAUSE_CODES = Object.freeze({
  publish_paused: 'E_SYNC_PUBLISH_PAUSED',
  receive_paused: 'E_SYNC_RECEIVE_PAUSED',
  min_app_version: 'E_SYNC_APP_TOO_OLD',
});

/**
 * Keep only the allow-listed keys with a valid value. Pure.
 * @param {unknown} raw  the server's flags object
 * @returns {object} sanitized flags (absent = not set)
 */
function sanitizeFlags(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const k of BOOL_FLAGS) if (raw[k] === true) out[k] = true;
  for (const k of MODE_FLAGS) if (raw[k] === 'enforce') out[k] = 'enforce';
  if (typeof raw.min_app_version === 'string' && VERSION_RE.test(raw.min_app_version)) out.min_app_version = raw.min_app_version;
  const r = raw.ring;
  if (r && typeof r === 'object' && !Array.isArray(r)) {
    const ring = {};
    if (Array.isArray(r.early_device_ids)) {
      ring.early_device_ids = [...new Set(r.early_device_ids.filter((id) => typeof id === 'string' && UUID_RE.test(id)))].slice(0, 50);
    }
    if (Number.isInteger(r.hold_hours) && r.hold_hours >= 0 && r.hold_hours <= 720) ring.hold_hours = r.hold_hours;
    if (Object.keys(ring).length) out.ring = ring;
  }
  return out;
}

/** Numeric dotted-version compare: -1 | 0 | 1 (missing parts are 0; a pre-release tail is ignored). */
function compareVersions(a, b) {
  const parts = (v) => String(v || '').split(/[+-]/)[0].split('.').map((x) => {
    const n = parseInt(x, 10);
    return Number.isFinite(n) ? n : 0;
  });
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

function _appVersion() {
  try { return String(require('../../../package.json').version || '') || null; } catch (_) { return null; }
}

function _readCache(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    return { orgId: typeof v.orgId === 'string' ? v.orgId : null, flags: sanitizeFlags(v.flags), fetchedAt: typeof v.fetchedAt === 'string' ? v.fetchedAt : null, updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : null };
  } catch (_) { return null; }
}

function _writeCache(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch (_) { return false; }
}

// One device_health_list row, reduced to what the ring and the version card need.
function _healthRow(r) {
  if (!r || typeof r !== 'object' || typeof r.device_id !== 'string') return null;
  const int = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  return {
    deviceId: r.device_id,
    label: typeof r.device_label === 'string' ? r.device_label.slice(0, 80) : null,
    member: typeof r.member_name === 'string' ? r.member_name.slice(0, 80) : null,
    isMe: r.is_me === true,
    appVersion: typeof r.app_version === 'string' && APP_VERSION_RE.test(r.app_version) ? r.app_version : null,
    role: typeof r.role === 'string' ? r.role : null,
    verifyFailures: int(r.verify_failures),
    shrinkBlocks: int(r.shrink_blocks),
    updatedAt: typeof r.updated_at === 'string' ? r.updated_at : null,
  };
}

/**
 * @param {{ relay?:{rpc:Function}, getIdentity?:Function, userDataDir?:string, file?:string,
 *           appVersion?:string, now?:Function, listDevices?:Function, getDeviceId?:Function,
 *           isEvidenceWriter?:Function, timers?:{setInterval:Function, clearInterval:Function},
 *           refreshMs?:number, log?:object }} [opts]
 */
function createOrgFlags(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const file = o.file || (o.userDataDir ? path.join(o.userDataDir, 'editions', FILE_NAME) : null);
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const appVersion = typeof o.appVersion === 'string' && o.appVersion ? o.appVersion : _appVersion();
  const setI = (o.timers && o.timers.setInterval) || globalThis.setInterval;
  const clearI = (o.timers && o.timers.clearInterval) || globalThis.clearInterval;
  const refreshMs = Number.isFinite(o.refreshMs) && o.refreshMs > 0 ? o.refreshMs : REFRESH_MS;
  const warn = (m) => { try { if (o.log && typeof o.log.warn === 'function') o.log.warn(m); } catch (_) { /* no log */ } };

  // The last good answer (from disk at start; replaced only by a readable fetch).
  let cache = file ? _readCache(file) : null;
  let source = cache ? 'cache' : 'none';
  let lastError = null;
  let health = []; // device_health_list rows (sanitized), newest fetch
  let roster = null; // listDevices rows (sanitized) or null
  let timer = null;
  let inflight = null;

  async function identity() {
    try { const id = typeof o.getIdentity === 'function' ? await o.getIdentity() : null; return id && id.signedIn && id.orgId ? id : null; } catch (_) { return null; }
  }

  /** The flags in force for `orgId` (or the cached org when none is known). */
  function flags(orgId) {
    if (!cache) return {};
    if (orgId && cache.orgId && cache.orgId !== orgId) return {};
    return cache.flags || {};
  }
  let knownOrg = cache ? cache.orgId : null;
  const current = () => flags(knownOrg);

  async function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      const id = await identity();
      if (!id) { lastError = 'E_IDENTITY_NO_SESSION'; return { ok: false, code: lastError }; }
      if (!o.relay || typeof o.relay.rpc !== 'function') { lastError = 'E_NO_RELAY'; return { ok: false, code: lastError }; }
      knownOrg = id.orgId;
      let answer;
      try {
        answer = await o.relay.rpc('org_sync_flags_get', { p_org_id: id.orgId });
      } catch (e) {
        lastError = (e && typeof e.code === 'string' && e.code) || 'E_FLAGS_FETCH';
        warn(`[org-flags] could not read the team's sync switches (${lastError}); keeping the last copy`);
        return { ok: false, code: lastError };
      }
      const raw = answer && typeof answer === 'object' ? answer.flags : undefined;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        lastError = 'E_FLAGS_UNREADABLE';
        return { ok: false, code: lastError };
      }
      cache = { orgId: id.orgId, flags: sanitizeFlags(raw), fetchedAt: new Date(now()).toISOString(), updatedAt: typeof answer.updated_at === 'string' ? answer.updated_at : null };
      source = 'server';
      lastError = null;
      if (file) _writeCache(file, cache);
      // Read-only extras for the ring and the version card; a failure keeps the last rows.
      try {
        const rows = await o.relay.rpc('device_health_list', { p_org_id: id.orgId });
        if (Array.isArray(rows)) health = rows.map(_healthRow).filter(Boolean);
      } catch (_) { /* keep the last rows */ }
      if (typeof o.listDevices === 'function') {
        try {
          const list = await o.listDevices();
          const arr = Array.isArray(list) ? list : (list && Array.isArray(list.devices) ? list.devices : null);
          if (arr) {
            roster = arr.filter((d) => d && typeof d === 'object').map((d) => ({
              deviceId: typeof d.deviceId === 'string' ? d.deviceId : (typeof d.id === 'string' ? d.id : null),
              label: typeof (d.deviceLabel || d.label) === 'string' ? String(d.deviceLabel || d.label).slice(0, 80) : null,
              appVersion: typeof d.appVersion === 'string' && APP_VERSION_RE.test(d.appVersion) ? d.appVersion : null,
              isMe: d.isMe === true || d.isCurrent === true,
            }));
          }
        } catch (_) { /* keep the last roster */ }
      }
      return { ok: true, flags: { ...cache.flags } };
    })();
    try { return await inflight; } finally { inflight = null; }
  }

  function start() {
    if (timer) return;
    refresh().catch(() => {});
    timer = setI(() => { refresh().catch(() => {}); }, refreshMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  function stop() { if (timer) { try { clearI(timer); } catch (_) { /* ignore */ } timer = null; } }

  // ---- reduce-only views ----------------------------------------------------------
  function versionBehind() {
    const min = current().min_app_version;
    return !!(min && appVersion && compareVersions(appVersion, min) < 0);
  }
  /**
   * deps.pauseGate for the edition sync service: null, or { code, reason,
   * publish, receive }. 1.8.3 review D4: each switch pauses only its own
   * direction (publish_paused: no publishing; receive_paused: no receiving);
   * min_app_version, or both switches, pause both.
   */
  function pauseGate() {
    const f = current();
    if (versionBehind()) return { code: PAUSE_CODES.min_app_version, reason: 'min_app_version', minAppVersion: f.min_app_version, publish: true, receive: true };
    const pub = f.publish_paused === true;
    const recv = f.receive_paused === true;
    if (pub) return { code: PAUSE_CODES.publish_paused, reason: 'publish_paused', publish: true, receive: recv };
    if (recv) return { code: PAUSE_CODES.receive_paused, reason: 'receive_paused', publish: false, receive: true };
    return null;
  }
  const shrinkMode = () => (current().shrink_mode === 'enforce' ? 'enforce' : 'warn');
  const verifyMode = () => (current().verify_mode === 'enforce' ? 'enforce' : 'warn');
  const capturePaused = () => current().service_capture_paused === true;
  const autoUpdatePaused = () => current().auto_update_paused === true;
  const diagUploadAllowed = () => current().diag_upload_allowed === true;

  // ---- update ring inputs (F2) ----------------------------------------------------
  /**
   * Early devices: the ring's list, or by default the writer device(s) (owner:
   * "your Mac gets updates first"). earlyHealthy: an early device reports
   * `version` with zero verify failures and zero shrink blocks.
   */
  function ringInputs({ version = null } = {}) {
    const ring = current().ring || null;
    let early = ring && Array.isArray(ring.early_device_ids) && ring.early_device_ids.length ? ring.early_device_ids.slice() : [];
    const defaulted = !early.length;
    if (defaulted) early = health.filter((h) => h.role === 'writer').map((h) => h.deviceId);
    let deviceId = null;
    try { deviceId = typeof o.getDeviceId === 'function' ? (o.getDeviceId() || null) : null; } catch (_) { deviceId = null; }
    let isWriter = false;
    try { isWriter = typeof o.isEvidenceWriter === 'function' && o.isEvidenceWriter() === true; } catch (_) { isWriter = false; }
    if (defaulted && isWriter && deviceId && !early.includes(deviceId)) early.push(deviceId);
    const earlySet = new Set(early);
    const earlyHealthy = !!version && health.some((h) => earlySet.has(h.deviceId) && h.appVersion === version && h.verifyFailures === 0 && h.shrinkBlocks === 0);
    return {
      ring: { early_device_ids: early, ...(ring && Number.isInteger(ring.hold_hours) ? { hold_hours: ring.hold_hours } : {}) },
      holdHours: ring && Number.isInteger(ring.hold_hours) ? ring.hold_hours : null,
      earlyHealthy,
      autoUpdatePaused: autoUpdatePaused(),
      deviceId,
      defaultRing: defaulted,
    };
  }

  // ---- F3: the team's app versions ------------------------------------------------
  function teamVersions() {
    const rows = roster && roster.length ? roster : health.map((h) => ({ deviceId: h.deviceId, label: h.label, appVersion: h.appVersion, isMe: h.isMe }));
    const devices = rows.map((d) => ({ label: d.label || null, appVersion: d.appVersion || null, isMe: !!d.isMe }));
    const versions = [...new Set(devices.map((d) => d.appVersion).filter(Boolean))].sort(compareVersions);
    const newest = versions.length ? versions[versions.length - 1] : null;
    return {
      source: roster && roster.length ? 'roster' : (health.length ? 'health' : 'none'),
      devices,
      versions,
      newest,
      mismatch: versions.length > 1,
      thisMacBehind: !!(newest && appVersion && compareVersions(appVersion, newest) < 0),
    };
  }

  /** SYNC.FLAGS: the flags in force and which of them are active. Never throws. */
  function snapshot() {
    try {
      const f = current();
      const active = Object.keys(f).filter((k) => KNOWN_FLAGS.includes(k) && (k === 'ring' || k === 'min_app_version' ? (k === 'min_app_version' ? versionBehind() : true) : (f[k] === true || f[k] === 'enforce')));
      const paused = pauseGate();
      return {
        ok: true,
        source,
        fetchedAt: cache ? cache.fetchedAt : null,
        updatedAt: cache ? cache.updatedAt : null,
        lastError,
        flags: JSON.parse(JSON.stringify(f)),
        active,
        paused,
        shrinkMode: shrinkMode(),
        verifyMode: verifyMode(),
        capturePaused: capturePaused(),
        autoUpdatePaused: autoUpdatePaused(),
        diagUploadAllowed: diagUploadAllowed(),
        appVersion,
        minAppVersion: f.min_app_version || null,
        versionBehind: versionBehind(),
        crosscheck: true,
        journal: true,
        team: teamVersions(),
      };
    } catch (_) {
      return { ok: false, code: 'E_FLAGS_SNAPSHOT', message: 'The team switches could not be read.' };
    }
  }

  return {
    refresh, start, stop, flags: current, pauseGate, shrinkMode, verifyMode, capturePaused, autoUpdatePaused,
    diagUploadAllowed, versionBehind, ringInputs, teamVersions, snapshot,
    healthRows: () => health.map((h) => ({ ...h })),
    fetchedAt: () => (cache ? cache.fetchedAt : null),
  };
}

module.exports = { createOrgFlags, sanitizeFlags, compareVersions, KNOWN_FLAGS, PAUSE_CODES, REFRESH_MS, FILE_NAME };
