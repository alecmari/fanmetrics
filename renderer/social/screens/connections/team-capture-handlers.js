// screens/connections/team-capture-handlers.js — PLAN-TEAM-SYNC U8: the load
// and the one action of the streaming lane (team-capture-view.js).
//
// The load reads the lease status and the per-partition sync state (both
// read-only, adapters/team-capture-adapter.js). Start opens the capture window
// through CAPTURE.OPEN, which takes the per-service lease in main (U7); a
// refusal comes back as { error, code } and is said in words, then the status is
// re-read so the row shows who holds the service.

import { loadTeamCaptureStatus, loadTeamCapturePartitions, teamCaptureNoticeFrom, STREAMING_SERVICES, SERVICE_LABELS, OFFLINE_REASON } from '../../adapters/team-capture-adapter.js';
import { manualCaptureWindowAvailableFrom } from '../../components/collection-moved.js';
import { snapshotCaptureTheme } from './handlers.js';
import { showToast } from '../../core/toast.js';

// U7's capture pushes (CAPTURE.STATUS): a share failure or why a run ended is
// kept on state.teamCaptureNotice and drawn on the lane. One subscription.
let _captureSub = false;
let _noticeState = null;

/** A CAPTURE.STATUS push → state.teamCaptureNotice. True when it changed. */
export function noteTeamCaptureStatus(status, state = _noticeState) {
  if (!state || !status || typeof status !== 'object') return false;
  const next = teamCaptureNoticeFrom(status);
  if (!next) {
    // A new streaming run starts clean; other pushes leave the notice alone.
    if (status.state !== 'closed' && status.team && !status.team.shareError && state.teamCaptureNotice) {
      state.teamCaptureNotice = null;
      return true;
    }
    return false;
  }
  const cur = state.teamCaptureNotice;
  if (cur && cur.text === next.text && cur.tone === next.tone) return false;
  state.teamCaptureNotice = next;
  return true;
}

function _subscribeCaptureNotice(state) {
  _noticeState = state;
  if (_captureSub || typeof window === 'undefined') return;
  const cap = window.api && window.api.capture;
  if (!cap || typeof cap.onStatus !== 'function') return;
  try {
    cap.onStatus((s) => {
      try {
        const st = _noticeState;
        if (noteTeamCaptureStatus(s, st) && st && st.route === 'connections' && typeof st._render === 'function') st._render();
      } catch (_) { /* never break the capture window */ }
    });
    _captureSub = true;
  } catch (_) { /* no subscription: the lane still shows the lease status */ }
}

/** Fill state.teamCaptureStatus / state.teamCapturePartitions. Never throws. */
export async function loadTeamCapture(state, { refresh = false } = {}) {
  if (!state) return;
  _subscribeCaptureNotice(state);
  const [status, partitions] = await Promise.all([
    loadTeamCaptureStatus({ refresh }),
    loadTeamCapturePartitions(),
  ]);
  state.teamCaptureStatus = status;
  state.teamCapturePartitions = partitions;
}

const REFUSAL_WORDS = Object.freeze({
  E_LEASE_HELD: (label) => `Someone else is using the ${label} login right now.`,
  E_LEASE_OFFLINE: () => `${OFFLINE_REASON}.`,
  E_LEASE_BUSY: () => 'Finish the capture already running on this computer first.',
});

function _repaint(ctx) {
  if (ctx && typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

export const teamCaptureActions = {
  'team-capture-start': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const service = target && target.dataset ? target.dataset.service : null;
    if (!STREAMING_SERVICES.includes(service)) return;
    if (!manualCaptureWindowAvailableFrom(ctx)) return;
    const accountId = ctx && ctx.activeArtistId;
    if (!accountId) { showToast('info', 'Pick an artist first.'); return; }
    const api = typeof window !== 'undefined' && window.api ? window.api.capture : null;
    if (!api || typeof api.open !== 'function') return;
    const label = SERVICE_LABELS[service];
    try {
      const res = await api.open(accountId, service, snapshotCaptureTheme());
      if (res && res.error) {
        const words = REFUSAL_WORDS[res.code];
        // Main words every other refusal itself (catch-up, not permitted, no
        // team artist); showToast renders text, never HTML.
        showToast('error', words ? words(label) : (typeof res.error === 'string' && res.error ? res.error : `Couldn’t start the ${label} capture.`));
      } else if (res && ctx) {
        ctx.teamCaptureNotice = null;
      }
    } catch (_) {
      showToast('error', `Couldn’t start the ${label} capture.`);
    }
    await loadTeamCapture(ctx, { refresh: true });
    _repaint(ctx);
  },
};
