// screens/connections/index.js — Connections screen registration.
//
// 2026-09-27 owner-approved redesign: the page is the health bar, the platform
// tile map and the This week / window / runs / sign-ins column; the coverage
// map and run history moved behind panes (connPane), a tile opens its detail
// sheet (connTile). See cx-view.js.
//
// 2026-09-25 optimize-16 w2a1 (unit 2.9, DESIGN-1.6 §5.8): the route draws the
// 1.6 screen (cx-view.js): the capture queue, "When collection runs",
// "Windows & sign-ins", the coverage map with run history on its weeks, and
// the Sources plate, all read from window.api.collection.* (cx-handlers.js).
// The U-60 board (card.js, status-table.js, right-pane.js, dispositions.js,
// rail.js, node-panel.js, procedure.js's stepper, pop-keys.js) is no longer
// drawn by this route; its files stay for their own tests and for Today's
// procedure import until the wave-3 deletion unit (3.2) removes them.
// Settings › API connections (view.js renderConnectionsView, handlers.js
// actions/load) is untouched.
//
// Registration posture (unchanged): registerRouteActions, not registerActions,
// so the generic action words stay scoped to this route.
//
// Writer only (§1.7): app.js sends a reader's deep link to Today; the render
// below refuses the screen for a reader as a second layer.
//
// Artist scoping: the read covers every live artist, so an artist switch can
// never draw one artist's rows under another's name. The switch still clears
// what belongs to the old view at once: the open popover, the open steps, the
// map's chosen artist (it follows the new one) and a pending deep link.

import { registerScreen } from '../../core/screens.js';
import { registerRouteActions } from '../../core/events.js';
import { cxActions, loadConnections16, takePendingConnFocus } from './cx-handlers.js';
import { renderConnections16 } from './cx-view.js';
import { renderTeamCapturePage, renderTeamCaptureStrip } from './team-capture-view.js';
import { teamCaptureActions, loadTeamCapture } from './team-capture-handlers.js';
import { buildTeamCaptureVM } from '../../adapters/team-capture-adapter.js';
import { manualCaptureWindowAvailableFrom } from '../../components/collection-moved.js';

registerRouteActions('connections', cxActions);
registerRouteActions('connections', teamCaptureActions);

// PLAN-TEAM-SYNC U8: a streaming capturer (captureScope 'streaming', or 'none'
// on a writer-role Mac whose team role is not confirmed) gets ONLY the
// streaming lane. Flag off, captureScope is never either, and this route draws
// exactly what it drew before.
function _streamingLane(ctx) {
  return ctx.captureScope === 'streaming' || ctx.captureScope === 'none';
}

function _teamVM(state, ctx) {
  if (!state.teamCaptureStatus) return null;
  const artists = (state.workspace && Array.isArray(state.workspace.artists)) ? state.workspace.artists : [];
  const artistNames = {};
  for (const a of artists) if (a && a.id != null && a.name) artistNames[String(a.id)] = String(a.name);
  const artistId = state.activeArtistId || null;
  return buildTeamCaptureVM({
    status: state.teamCaptureStatus,
    partitions: state.teamCapturePartitions,
    scope: ctx.captureScope,
    artistId,
    artistName: artistId ? (artistNames[String(artistId)] || null) : null,
    artistNames,
    now: Date.now(),
    captureWindowAvailable: manualCaptureWindowAvailableFrom(ctx),
    notice: state.teamCaptureNotice || null,
  });
}

registerScreen('connections', {
  render: (state, ctx) => {
    const artist = state.activeArtistId || null;
    if (state.connForArtist !== artist) {
      // The first render only records the artist; a real switch clears.
      if (state.connForArtist != null) {
        state.connCell = null;
        state.connWalk = null;
        state.connMapArtist = null;
        state.connTile = null;
        // A deep link that names the new artist (a passport door that switched
        // the artist on its way here) survives; any other is dropped.
        if (!state.connFocus || state.connFocus.accountId !== artist) state.connFocus = null;
      }
      state.connForArtist = artist;
    }
    // w2a1i: a passport's Coverage map door (about-card.js → sa:conn-focus).
    if (!state.connFocus) {
      const f = takePendingConnFocus();
      if (f && (!f.accountId || f.accountId === artist)) state.connFocus = f;
    }
    // 2026-09-27: the coverage map sits behind "Coverage by week"; a passport
    // door that names a row opens that pane on its artist.
    if (state.connFocus && state.connPane !== 'coverage') {
      state.connPane = 'coverage';
      if (state.connFocus.accountId) state.connMapArtist = state.connFocus.accountId;
    }
    // Mutate ctx in place (screens/music/index.js's rationale: the ctx
    // contract's enforcing Proxy trips on a spread).
    ctx.connVM = state.connVM || null;
    ctx.connSeg = state.connSeg || 'all';
    ctx.connMapArtist = state.connMapArtist || null;
    ctx.connHistSeg = state.connHistSeg || 'all';
    ctx.connCell = state.connCell || null;
    ctx.connWalk = state.connWalk || null;
    ctx.connFoldOpen = !!state.connFoldOpen;
    ctx.connSrcAll = !!state.connSrcAll;
    ctx.connRunsAll = !!state.connRunsAll;
    ctx.connMoreStates = !!state.connMoreStates;
    ctx.connDone = state.connDone || null;
    ctx.connDrift = state.connDrift || null;
    ctx.connLeaving = state.connLeaving || null;
    ctx.connFocus = state.connFocus || null;
    // The map's crossfade after a capture plays once, on the render that
    // follows the re-read.
    ctx.connFresh = !!state.connFresh;
    ctx.connForArtist = state.connForArtist || null;
    ctx.connTile = state.connTile || null;
    ctx.connPane = state.connPane || null;
    ctx.connSignHist = !!state.connSignHist;
    ctx.connScopes = state.connScopes || null;
    state.connFresh = false;
    const team = state.teamCaptureEnabled ? _teamVM(state, ctx) : null;
    if (state.teamCaptureEnabled && _streamingLane(ctx)) return renderTeamCapturePage(team, ctx);
    ctx.connTeamStrip = team ? renderTeamCaptureStrip(team) : '';
    return renderConnections16(state.connVM || null, ctx);
  },
  load: async (state) => {
    if (!state || !state.teamCaptureEnabled) return loadConnections16(state);
    if (state.captureScope === 'streaming' || state.captureScope === 'none') return loadTeamCapture(state);
    await Promise.all([loadConnections16(state), loadTeamCapture(state)]);
    return undefined;
  },
  ctxKeys: [
    'connVM',
    'connSeg',
    'connMapArtist',
    'connHistSeg',
    'connCell',
    'connWalk',
    'connFoldOpen',
    'connSrcAll',
    'connRunsAll',
    'connMoreStates',
    'connDone',
    'connDrift',
    'connLeaving',
    'connFocus',
    'connFresh',
    'connForArtist',
    'connTile',
    'connPane',
    'connSignHist',
    'connScopes',
    // PLAN-TEAM-SYNC U8: the owner's read-only "who is running what" plate.
    'connTeamStrip',
  ],
  stateInit: {
    connVM: null,
    connSeg: 'all',
    connMapArtist: null,
    connHistSeg: 'all',
    connCell: null,
    connWalk: null,
    connFoldOpen: false,
    connSrcAll: false,
    connRunsAll: false,
    connMoreStates: false,
    connDone: null,
    connDrift: null,
    connLeaving: null,
    // { accountId, connectionKey | rowKey } — set by a passport's "Coverage
    // map" door before routing here; cleared once the row has focus.
    connFocus: null,
    connFresh: false,
    connForArtist: null,
    // 2026-09-27 redesign: the open tile's detail sheet { accountId, key },
    // the Coverage by week / Run history pane, the Sign-ins history, and
    // settings.captureSessionScopes (read at load; cx:scope patches it).
    connTile: null,
    connPane: null,
    connSignHist: false,
    connScopes: null,
    connTeamStrip: '',
  },
});
