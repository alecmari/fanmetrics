// screens/present/index.js — Present, registered as the 'present' route.
//
// 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §1.4 and §5.7). Present
// replaces Meeting Mode. It is ONE ReportDocument (the Weekly preset,
// composed by the engine, which attaches the deck) drawn on a 16:9 stage.
//
// WHY A ROUTE. The stage is a full-viewport surface, so it is mounted through
// the route-overlay slot (core/screens.js `overlays`, app.js mounts it at
// `#app` root above chrome) — no shell code, no second render path. Its body
// is a one-line placeholder. Entering is a navigation (the Reports rail's
// Present button, ⌘K "Present this week"); Esc navigates back to where the
// reader came from. A launch never boots into a presentation: a route
// restored from storage on the first load opens the "not running" state
// instead of starting the stage.
//
// KEYS. Present listens for keydown in the CAPTURE phase on window, and acts
// only while its stage session is open on this route, so every other screen's
// keys are untouched. It consumes only the keys §5.7 lists (never ⌘/⌃/⌥
// chords, so ⌘K still reaches the palette), and stops them there.

import { registerScreen } from '../../core/screens.js';
import { registerActions } from '../../core/events.js';
import { escapeHtml } from '../../lib.js';
import { motionAllowed } from '../../core/view-transitions.js';
import { routeWasRestored } from '../../state/index.js';
import { renderStage, renderRehearse } from './view.js';
import { layerAbove } from '../../core/focus-layers.js';
import {
  actions, handlePresentKey, loadSession, newSession, orderOf, notesFor, journalFor, markerFor, presentTimings,
} from './handlers.js';

registerActions(actions);

let _live = null;       // the ONE shared state object, captured at render
let _firstLoad = true;  // the first route load of this renderer lifetime

function _now() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

function _artists(state) {
  return (state && state.workspace && Array.isArray(state.workspace.artists)) ? state.workspace.artists : [];
}

/** The stage model the view reads (running order + labels + notes). */
function stageModel(state) {
  const s = state.presentSession;
  const order = orderOf(s);
  if (!order) return null;
  const first = s.results && s.results[0] && s.results[0].result && s.results[0].result.deck;
  return {
    order,
    artistLabel: s.mode === 'roster' ? 'All artists' : (first ? first.artistName : ''),
    weekText: first && first.week ? first.week.text : '',
    notesFor: notesFor(s),
    journalFor: journalFor(s),
    markerFor: markerFor(s),
  };
}

function uiFor(state) {
  const s = state.presentSession;
  let plan = { kind: 'full' };
  try {
    const p = motionAllowed();
    if (p && typeof p.kind === 'string') plan = p;
  } catch (_) { /* default full */ }
  const reduced = plan.kind !== 'full';
  const instant = plan.kind === 'none';
  const animate = !instant && !s.noAnimate && (_now() - (s.changedAt || 0)) < presentTimings().animateWindowMs;
  return {
    orgName: state.org && state.org.name ? String(state.org.name) : '',
    reduced,
    animate,
    build: !reduced,
    canRoster: _artists(state).length > 1,
  };
}

function renderBody(state) {
  _live = state;
  const s = state.presentSession;
  if (s && s.status === 'idle') {
    return '<section class="pr-idle" aria-labelledby="pr-idle-h">'
      + '<h1 id="pr-idle-h" class="pr-idle-title">Present isn’t running</h1>'
      + '<p class="pr-idle-body">It opens full screen with this week’s slides for the artist you have selected.</p>'
      + '<div class="pr-idle-actions">'
      + '<button type="button" class="btn primary" data-action="present-enter">Present this week</button>'
      + '<button type="button" class="btn" data-action="present-rehearse">Rehearse</button>'
      + '<button type="button" class="btn" data-action="present-exit">Back</button>'
      + '</div></section>';
  }
  // The stage is the overlay; the body only says so to assistive tech.
  return '<p class="sr-only">' + escapeHtml('Presenting. Press Escape to leave.') + '</p>';
}

function renderOverlay(state) {
  const s = state.presentSession;
  if (!s || s.status === 'idle') return '';
  const model = s.status === 'ready' ? stageModel(state) : null;
  if (s.view === 'rehearse') return renderRehearse(model, s, uiFor(state));
  return renderStage(model, s, uiFor(state));
}

registerScreen('present', {
  render: (state) => renderBody(state),
  overlays: (state) => renderOverlay(state),
  load: async (state) => {
    _live = state;
    const first = _firstLoad;
    _firstLoad = false;
    if (!state.presentSession) {
      // Reached without the enter action: a restored route on launch never
      // starts the stage; any other arrival (⌘K) is an explicit ask.
      let persisted = null;
      try { persisted = globalThis.localStorage ? globalThis.localStorage.getItem('sa_route') : null; } catch (_) { persisted = null; }
      const restored = first && routeWasRestored() && persisted === 'present';
      const s = newSession({ returnTo: { route: 'today' }, artistId: state.activeArtistId || null });
      if (restored) s.status = 'idle';
      state.presentSession = s;
    }
    await loadSession(state);
  },
  stateInit: { presentSession: null },
  perArtist: ['presentSession'],
});

// ── keys and the controls pill's visibility ─────────────────────────────────

function _onKey(event) {
  const st = _live;
  if (!st || st.route !== 'present' || !st.presentSession || st.presentSession.status === 'idle') return;
  if (st.palette && st.palette.open) return;
  if (st.shortcutSheetOpen) return;
  // A layer on the focus stack above the stage owns Escape (ruling R71).
  if (event.key === 'Escape' && layerAbove(document.querySelector('.pr-stage:not(.pr-thumb-stage)'))) return;
  const before = st.presentSession.index;
  const consumed = handlePresentKey(event, st);
  if (!consumed) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  // A key that did not move the cursor must not replay the dissolve.
  if (st.presentSession && st.presentSession.index === before) st.presentSession.noAnimate = true;
  if (typeof st._render === 'function') st._render();
}

let _chromeTimer = null;
function _onPointer() {
  const stage = typeof document !== 'undefined' ? document.querySelector('.pr-stage:not(.pr-thumb-stage)') : null;
  if (!stage) return;
  stage.setAttribute('data-chrome', 'on');
  if (_chromeTimer) clearTimeout(_chromeTimer);
  _chromeTimer = setTimeout(() => {
    const el = document.querySelector('.pr-stage:not(.pr-thumb-stage)');
    if (el) el.removeAttribute('data-chrome');
  }, 2500);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', _onKey, true);
  window.addEventListener('mousemove', _onPointer, { passive: true });
}

export { renderStage, renderRehearse, stageModel };
