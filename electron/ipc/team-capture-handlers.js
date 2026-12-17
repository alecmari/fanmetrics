'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// PLAN-TEAM-SYNC U8: the renderer's READ of "who is running what" (§5.5).
// ─────────────────────────────────────────────────────────────────────────────
//
// Three invokes and one push, all READ-ONLY. Nothing here acquires, releases or
// ends a lease, opens a capture window or writes a row: starting a capture stays
// CAPTURE.OPEN (U7), which takes the lease itself.
//
//   TEAM_CAPTURE.STATUS      ({ refresh? }) → { ok, enabled, available, services, fetchedAt, error, mine, waiting }
//                            waiting (release 18 sync-wire): null, or { self, by } while
//                            this Mac has not seen the team cut over (capture-gate.js):
//                            no lease can be taken; the renderer says who unblocks it.
//   TEAM_CAPTURE.WATCH       ({ watching })  → { ok, watching }
//   TEAM_CAPTURE.PARTITIONS  ()              → { ok, enabled, available, partitions, reorganise }
//   TEAM_CAPTURE.CHANGED     main → renderer { at }
//
// PLAN-TEAM-SYNC §5.3b: PARTITIONS also answers `reorganise`, the owner tool
// being shared from THIS Mac as one bundle (team/bundle-run), in plain states:
// 'sharing' ("Sharing Alec’s reorganisation of Elias…"), 'unknown' ("Couldn’t
// confirm — checking when back online"), then 'shared' or 'not_shared'
// ("Not shared — nothing changed") -- or { corrupt:true } when the record
// cannot be read. Nothing here acts on it: the bundle settles on its own. A
// partition row says when a teammate's head waits for the rest of an owner's
// bundle (wait 'bundle'), and a lease holder says when it is a reorganisation.
//
// The flag. Default OFF (SA_TEAM_CAPTURE=1 turns it on, owner gate G5). Off,
// STATUS answers { ok:true, enabled:false } without touching the lease manager,
// and the renderer draws exactly what it drew before U8.
//
// The lease manager (electron/team/capture-lease.js, U5) is built by main.js
// (U7). This module never builds one: main hands it over with ONE line after it
// is created —
//   require('./ipc/team-capture-handlers').setTeamCaptureLeaseManager(manager);
// — and the per-partition sync read with setTeamCapturePartitionSource(fn).
// Both are done by electron/team/team-capture-wiring.js when the edition
// service starts (signed in) and cleared when it stops (signed out).
// Until then STATUS answers available:false and PARTITIONS answers [].
//
// DTOs are token-free: user display names, device labels, artist names and
// times. Lease ids and fences never cross IPC.
//
// Registered from electron/ipc-handlers.js as
//   registerTeamCaptureHandlers({ ipcMain, CHANNELS, validateSender, BrowserWindow })
// deps (tests): { getLeaseManager, getPartitions, isEnabled, now }

const { makeWrap } = require('./_wrap');

const SERVICES = Object.freeze(['spotify', 'apple', 'amazon', 'pandora', 'pitches']);
const NAME_MAX = 120;

// The one registry slot main.js fills (see header).
const _registry = { manager: null, partitions: null, bundle: null, gate: null, unsubs: [], broadcast: null };
const CHANGE_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const WAITS = Object.freeze(['bundle']);
const BUNDLE_STATES = Object.freeze(['sharing', 'unknown', 'shared', 'not_shared']);
const ERR_MAX = 280;
function _words(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, ERR_MAX) : null;
}

function _str(v) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, NAME_MAX) : null;
}
function _ms(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function _holderDto(h) {
  if (!h || typeof h !== 'object') return null;
  return {
    user: _str(h.user), device: _str(h.device), artist: _str(h.artist),
    startedAt: _ms(h.startedAt), lastBeatAt: _ms(h.lastBeatAt), isMe: h.isMe === true,
    reorganising: h.kind === 'reorganise',
  };
}
function _lastRunDto(r) {
  if (!r || typeof r !== 'object') return null;
  return { user: _str(r.user), artist: _str(r.artist), endedAt: _ms(r.endedAt) };
}
function _mineDto(m) {
  if (!m || typeof m !== 'object') return null;
  const service = SERVICES.includes(m.service) ? m.service : null;
  if (!service) return null;
  return {
    service, artistId: _str(m.artistId), state: _str(m.state),
    startedAt: _ms(m.startedAt), hardCapAt: _ms(m.hardCapAt),
  };
}

/** manager.status() → the token-free renderer shape (exported for tests). */
function statusDto(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const src = s.services && typeof s.services === 'object' ? s.services : {};
  const services = {};
  for (const svc of SERVICES) {
    const row = src[svc] || null;
    services[svc] = { holder: _holderDto(row && row.holder), lastRun: _lastRunDto(row && row.lastRun) };
  }
  return {
    services,
    fetchedAt: _ms(s.fetchedAt),
    error: typeof s.error === 'string' ? s.error.slice(0, 64) : null,
    mine: _mineDto(s.mine),
  };
}

/** One partition sync row → { artistId, service, from, at } (exported for tests). */
function partitionDto(p) {
  if (!p || typeof p !== 'object') return null;
  const service = SERVICES.includes(p.service) ? p.service : null;
  const artistId = _str(p.artistId);
  if (!service || !artistId) return null;
  return {
    artistId, service,
    artist: _str(p.artist),
    from: _str(p.from || p.senderName || p.deviceLabel),
    at: _ms(p.at || p.appliedAt),
    state: p.state === 'stale' || p.state === 'failed' ? p.state : 'ok',
    wait: WAITS.includes(p.wait) ? p.wait : null,
    waitBy: WAITS.includes(p.wait) ? _str(p.waitBy) : null,
    waitArtist: WAITS.includes(p.wait) ? _str(p.waitArtist) : null,
    note: WAITS.includes(p.wait) ? _words(p.note) : null,
    stuck: p.stuck === true,
  };
}

/**
 * The owner's bundle on this Mac → the renderer shape (exported for tests):
 *   null | { corrupt: true } | { changeId, label, state, words, detail, artistIds, since }
 * No row data, no server ids; the journal's raw error text never crosses.
 */
function bundleDto(st) {
  if (!st || typeof st !== 'object') return null;
  if (st.corrupt === true) return { corrupt: true };
  const changeId = typeof st.changeId === 'string' && CHANGE_ID_RE.test(st.changeId) ? st.changeId : null;
  const state = BUNDLE_STATES.includes(st.state) ? st.state : null;
  if (!changeId || !state) return null;
  return {
    changeId,
    label: _str(st.label) || 'A change',
    state,
    words: _words(st.words),
    detail: _words(st.detail),
    artistIds: (Array.isArray(st.accountIds) ? st.accountIds : []).map(_str).filter(Boolean).slice(0, 10),
    since: _ms(typeof st.since === 'string' ? Date.parse(st.since) : st.since),
  };
}

/** { status() -> team/bundle-run bundleStatus } or null. */
function setTeamCaptureBundleSource(src) {
  _registry.bundle = src && typeof src.status === 'function' ? src : null;
  notifyTeamCaptureChanged();
}

/** Tell every window to re-read (a bundle settled). */
function notifyTeamCaptureChanged() {
  if (typeof _registry.broadcast === 'function') { try { _registry.broadcast(); } catch (_) { /* ignore */ } }
}

function setTeamCaptureLeaseManager(manager) {
  for (const u of _registry.unsubs) { try { u(); } catch (_) { /* ignore */ } }
  _registry.unsubs = [];
  _registry.manager = manager && typeof manager.status === 'function' ? manager : null;
  if (_registry.manager && typeof _registry.manager.on === 'function') {
    const push = () => { if (typeof _registry.broadcast === 'function') _registry.broadcast(); };
    _registry.unsubs.push(_registry.manager.on('status', push));
    _registry.unsubs.push(_registry.manager.on('changed', push));
    _registry.unsubs.push(_registry.manager.on('released', push));
  }
}

/** Release 18 sync-wire: the pre-cutover gate (serviceEditions.captureGate), or null. */
function setTeamCaptureGate(fn) {
  _registry.gate = typeof fn === 'function' ? fn : null;
}

/** A gate answer → { self, by } | null (token-free; exported for tests). */
function waitingDto(g) {
  if (!g || typeof g !== 'object' || g.code !== 'E_LEASE_PRE_CUTOVER') return null;
  return { self: g.self === true, by: _str(g.by) };
}

function setTeamCapturePartitionSource(fn) {
  _registry.partitions = typeof fn === 'function' ? fn : null;
}

// SA_TEAM_CAPTURE=1 counts only with its prerequisite SA_SERVICE_EDITIONS=1
// (team-capture.teamCaptureFlags): an inconsistent pair reads as OFF.
function _defaultEnabled() {
  try { return require('../capture/team-capture').teamCaptureFlags(process.env).enabled === true; } catch (_) { return false; }
}

function registerTeamCaptureHandlers({ ipcMain, CHANNELS, validateSender, BrowserWindow = null, deps = {} }) {
  if (!ipcMain || !CHANNELS || !CHANNELS.TEAM_CAPTURE) throw new Error('registerTeamCaptureHandlers requires ipcMain and CHANNELS.TEAM_CAPTURE');
  const C = CHANNELS.TEAM_CAPTURE;
  const { read, write } = makeWrap({ validateSender, label: 'team-capture' });
  const getBundle = typeof deps.getBundle === 'function' ? deps.getBundle : () => _registry.bundle;
  const getLeaseManager = typeof deps.getLeaseManager === 'function' ? deps.getLeaseManager : () => _registry.manager;
  const getGate = typeof deps.getGate === 'function' ? deps.getGate : () => _registry.gate;
  const waiting = async () => {
    const g = getGate();
    if (typeof g !== 'function') return null;
    try { return waitingDto(await g({ kind: 'capture' })); } catch (_) { return null; }
  };
  const getPartitions = typeof deps.getPartitions === 'function' ? deps.getPartitions : () => (_registry.partitions ? _registry.partitions() : null);
  const isEnabled = typeof deps.isEnabled === 'function' ? deps.isEnabled : _defaultEnabled;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();

  const _enabled = () => { try { return isEnabled() === true; } catch (_) { return false; } };

  // Push: a debounce-free { at } to every window; the renderer re-reads STATUS.
  const broadcast = () => {
    if (!_enabled() || !BrowserWindow || typeof BrowserWindow.getAllWindows !== 'function') return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue;
      if (win.webContents && typeof win.webContents.send === 'function') win.webContents.send(C.CHANGED, { at: now() });
    }
  };
  _registry.broadcast = broadcast;

  ipcMain.handle(CHANNELS.TEAM_CAPTURE.STATUS, read(async (payload) => {
    if (!_enabled()) return { ok: true, enabled: false, available: false };
    const mgr = getLeaseManager();
    if (!mgr || typeof mgr.status !== 'function') return { ok: true, enabled: true, available: false, ...statusDto(null), waiting: null };
    let raw;
    if (payload && payload.refresh === true && typeof mgr.refreshStatus === 'function') {
      try { raw = await mgr.refreshStatus(); } catch (_) { raw = mgr.status(); }
    } else {
      raw = mgr.status();
    }
    return { ok: true, enabled: true, available: true, ...statusDto(raw), waiting: await waiting() };
  }));

  // One watch per renderer frame: a visible Connections surface watches, and a
  // closed window stops its watch.
  const watches = new Map();
  ipcMain.handle(CHANNELS.TEAM_CAPTURE.WATCH, read(async (payload, event) => {
    const want = !!(payload && payload.watching === true);
    const sender = event && event.sender;
    const key = sender && sender.id != null ? sender.id : 'default';
    const stop = () => {
      const w = watches.get(key);
      if (w) { watches.delete(key); try { w(); } catch (_) { /* ignore */ } }
    };
    if (!want || !_enabled()) { stop(); return { ok: true, watching: false }; }
    if (watches.has(key)) return { ok: true, watching: true };
    const mgr = getLeaseManager();
    if (!mgr || typeof mgr.watchStatus !== 'function') return { ok: true, watching: false };
    watches.set(key, mgr.watchStatus());
    if (sender && typeof sender.once === 'function') sender.once('destroyed', stop);
    return { ok: true, watching: true };
  }));

  ipcMain.handle(CHANNELS.TEAM_CAPTURE.PARTITIONS, read(async () => {
    if (!_enabled()) return { ok: true, enabled: false, available: false, partitions: [] };
    let rows = null;
    try { rows = await getPartitions(); } catch (_) { rows = null; }
    const src = getBundle();
    let reorganise = null;
    if (src) {
      try { reorganise = bundleDto(await src.status()); } catch (_) { reorganise = { corrupt: true }; }
    }
    const extra = { reorganise };
    if (!Array.isArray(rows)) return { ok: true, enabled: true, available: false, partitions: [], ...extra };
    return { ok: true, enabled: true, available: true, partitions: rows.map(partitionDto).filter(Boolean).slice(0, 200), ...extra };
  }));

  return { broadcast };
}

module.exports = {
  registerTeamCaptureHandlers,
  setTeamCaptureLeaseManager,
  setTeamCapturePartitionSource,
  setTeamCaptureBundleSource,
  setTeamCaptureGate,
  waitingDto,
  notifyTeamCaptureChanged,
  statusDto,
  partitionDto,
  bundleDto,
  SERVICES,
  _registry,
};
