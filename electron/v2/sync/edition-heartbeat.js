'use strict';

// PLAN-SYNC-1.7 §10 / U10 (heartbeat part): keep the free-tier project awake.
//
// Both Macs call the existing public.device_touch(p_org_id, p_install_id)
// (0008:1973) at launch and every 6 hours while the app runs, on an unref'd
// timer. Each beat resolves to a TYPED state the reader UI can show honestly:
//   ok            the relay answered; `evidenceWriter` is the device's standing
//   paused        the Supabase project is paused ("Team relay is asleep")
//   offline       no answer at all ("Couldn't reach the team relay")
//   signed_out    no session / no org or install id (nothing was called)
//   not_member    the server refused this device or member (E_DEVICE_* / NOT_ENTITLED)
//   error         anything else (code kept)

const { RELAY_CODES } = require('./edition-relay');

const HEARTBEAT_MS = 6 * 60 * 60 * 1000;

function stateOf(err) {
  const code = err && err.code;
  if (code === RELAY_CODES.PAUSED) return 'paused';
  if (code === RELAY_CODES.OFFLINE) return 'offline';
  if (code === 'E_IDENTITY_NO_SESSION') return 'signed_out';
  if (typeof code === 'string' && (code.startsWith('E_DEVICE_') || code === 'E_EDITION_NOT_ENTITLED')) return 'not_member';
  return 'error';
}

/**
 * deps: relay, getContext async () => { signedIn, orgId, installId },
 *       clock { now, setInterval, clearInterval }, intervalMs, onStatus(status)
 */
function createEditionHeartbeat(deps = {}) {
  const clock = deps.clock || {};
  const now = typeof clock.now === 'function' ? clock.now : () => Date.now();
  const setI = clock.setInterval || globalThis.setInterval;
  const clearI = clock.clearInterval || globalThis.clearInterval;
  const intervalMs = Number.isFinite(deps.intervalMs) ? deps.intervalMs : HEARTBEAT_MS;
  let timer = null;
  // orgId / installId name the device the answer is about; deviceId is the
  // server's devices.id for it (device_touch `device_id`), so a receiver can
  // recognise its own heads.
  let status = { state: 'idle', at: null, lastOkAt: null, code: null, evidenceWriter: null, deviceId: null, orgId: null, installId: null, beats: 0 };

  function publish(next) {
    status = { ...status, ...next };
    if (typeof deps.onStatus === 'function') { try { deps.onStatus({ ...status }); } catch (_) { /* ignore */ } }
    return { ...status };
  }

  async function beat() {
    const at = new Date(now()).toISOString();
    let ctx = null;
    try { ctx = await deps.getContext(); } catch (_) { ctx = null; }
    if (!ctx || !ctx.signedIn || !ctx.orgId || !ctx.installId) {
      return publish({ state: 'signed_out', at, code: null, evidenceWriter: null, deviceId: null, orgId: null, installId: null });
    }
    const who = { orgId: ctx.orgId, installId: ctx.installId };
    try {
      const r = await deps.relay.rpc('device_touch', { p_org_id: ctx.orgId, p_install_id: ctx.installId });
      return publish({
        state: 'ok', at, lastOkAt: at, code: null, beats: status.beats + 1, ...who,
        evidenceWriter: r && typeof r.evidence_writer === 'boolean' ? r.evidence_writer : null,
        deviceId: r && typeof r.device_id === 'string' ? r.device_id : null,
      });
    } catch (e) {
      const state = stateOf(e);
      // A refusal means the standing is gone; offline/paused keep the last answer.
      const cleared = state === 'not_member' ? { evidenceWriter: null, deviceId: null } : {};
      return publish({ state, at, code: (e && e.code) || null, ...who, ...cleared });
    }
  }

  // start({ immediate: false }) when the caller already ran the launch beat.
  function start({ immediate = true } = {}) {
    if (timer) return;
    if (immediate) beat().catch(() => {});
    timer = setI(() => { beat().catch(() => {}); }, intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) { clearI(timer); timer = null; }
  }

  return { start, stop, beat, status: () => ({ ...status }) };
}

module.exports = { HEARTBEAT_MS, stateOf, createEditionHeartbeat };
