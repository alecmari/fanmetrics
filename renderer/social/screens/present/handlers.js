// screens/present/handlers.js — Present's session, delegated actions and keys.
//
// 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7). Retires Meeting Mode.
//
// THE SESSION lives on `state.presentSession` (in memory only, never in the
// sa_* store): { status, mode, view, results, index, prevIndex, changedAt,
// built, theme, blank, help, typed, loop, loopPaused, returnTo, token }.
// Present is a ROUTE ('present') whose body is a one-line placeholder and
// whose stage is the route-overlay layer (core/screens.js `overlays`), so it
// needs no shell code of its own.
//
// KEYS (§5.7): → Space PageDown N ↓ click advance · ← PageUp P ↑ ⇧Space back
// · Home/End · a number then Return (the navigator) · ] / [ chapters · B or .
// / W blank · L theme · ⇧L loop · ? keys · Esc (un-blank, then exit) · R retry
// on error. Space on the controls pill presses the control (never advances).
//
// TIMING (§5.7 Motion, on the five speeds of 1.9 F3): presentTimings() works
// the numbers out from the same speed tokens 30-present.css uses, read at run
// time, so Calm (0.8x), Flowing (1.2x) and Instant (about 0) all hold. At
// Standard: the dissolve settles at slow + micro (370 ms), the one build draws
// for chart (600 ms), the end label lands after a further fast (120 ms), so
// re-renders animate for 1090 ms. A press before 70% of the build (370 + 420
// = 790 ms after the slide arrived) COMPLETES it and stays; a press after that
// advances. The roster loop (off by default, ⇧L) advances every 13 s, pauses
// on Space and on any navigation (WCAG 2.2.2).

import { buildRunningOrder, clampIndex, chapterStep, hasBuild } from './model.js';
import { loadPresentDeck, loadRosterDecks } from './adapter.js';
import { loadStageTheme, saveStageTheme } from './theme.js';
import { speakerSheetHtml } from './view.js';
import {
  loadDeckJournal, loadPins, savePins, togglePin, pinScope, markerFor as journalMarker,
  notesInRange, slideRange, hasChart,
} from './journal.js';

export const BUILD_ADVANCE_AT = 0.7;
export const LOOP_MS = 13000;

/** The five speeds at Standard, in ms: the fallback when there is no document. */
export const STANDARD_SPEEDS = Object.freeze({ micro: 90, fast: 120, dur: 180, slow: 280, chart: 600 });
const SPEED_TOKENS = { micro: '--dur-micro', fast: '--dur-fast', dur: '--dur', slow: '--dur-slow', chart: '--dur-chart' };

/**
 * readSpeeds() → the five speeds in ms, read from the root's computed style
 * the way components/command-palette.js and materialize.js read a duration
 * token. Under 1 ms (Instant's 0.001ms) counts as 0. No document (tests under
 * node), or a token that does not resolve, falls back to Standard.
 */
export function readSpeeds() {
  if (typeof document === 'undefined' || !document.documentElement || typeof getComputedStyle !== 'function') return { ...STANDARD_SPEEDS };
  let cs = null;
  try { cs = getComputedStyle(document.documentElement); } catch (_) { return { ...STANDARD_SPEEDS }; }
  const out = {};
  for (const [k, prop] of Object.entries(SPEED_TOKENS)) {
    const raw = String((cs && cs.getPropertyValue(prop)) || '').trim();
    const n = parseFloat(raw);
    if (!raw || !Number.isFinite(n)) { out[k] = STANDARD_SPEEDS[k]; continue; }
    const ms = /ms\s*$/i.test(raw) ? n : n * 1000;
    out[k] = ms < 1 ? 0 : ms;
  }
  return out;
}

/**
 * presentTimings(speeds) → { settleMs, buildMs, animateWindowMs }, the JS
 * mirror of 30-present.css: the build starts at slow + micro (the slide's in
 * plus its offset), draws for chart, and the end label lands fast after that.
 */
export function presentTimings(speeds = readSpeeds()) {
  const settleMs = speeds.slow + speeds.micro;
  const buildMs = speeds.chart;
  return { settleMs, buildMs, animateWindowMs: settleMs + buildMs + speeds.fast };
}

const _orderCache = new WeakMap();

function _now() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

function rerender(ctx) {
  if (ctx && typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

/** The running order for a session (cached per results array). */
export function orderOf(session) {
  if (!session || !Array.isArray(session.results)) return null;
  const hit = _orderCache.get(session.results);
  if (hit && hit.mode === session.mode) return hit.order;
  const order = buildRunningOrder({ mode: session.mode, decks: session.results });
  _orderCache.set(session.results, { mode: session.mode, order });
  return order;
}

/** A fresh session. `returnTo` is where Esc goes back to. */
export function newSession({ mode = 'single', view = 'stage', returnTo = null, artistId = null } = {}) {
  return {
    status: 'loading',
    mode: mode === 'roster' ? 'roster' : 'single',
    view: view === 'rehearse' ? 'rehearse' : 'stage',
    artistId,
    results: null,
    index: 0,
    prevIndex: null,
    changedAt: 0,
    built: false,
    theme: loadStageTheme(),
    blank: null,
    help: false,
    typed: '',
    loop: false,
    loopPaused: false,
    returnTo: returnTo || { route: 'today' },
    token: Math.random().toString(36).slice(2),
    // Journal notes per artist ({ read, notes }) and the per-chart opt-in.
    journal: {},
    pins: loadPins(),
  };
}

/** go(session, index) → moves the cursor (dissolve from the old slide). */
export function go(session, index, { now = _now() } = {}) {
  const order = orderOf(session);
  if (!order) return false;
  const next = clampIndex(index, order.total);
  if (next === session.index) return false;
  session.prevIndex = session.index;
  session.index = next;
  session.changedAt = now;
  session.built = false;
  session.noAnimate = false;
  session.typed = '';
  return true;
}

/**
 * advanceDecision(session, now) → 'complete-build' | 'advance'.
 * A press during the dissolve or before 70% of the build completes the build.
 */
export function advanceDecision(session, now = _now(), { reduced = false, timings = presentTimings() } = {}) {
  const order = orderOf(session);
  const cur = order ? order.slides[session.index] : null;
  if (reduced || !cur || session.built || !hasBuild(cur.slide)) return 'advance';
  const elapsed = now - (session.changedAt || 0);
  if (elapsed < timings.settleMs + timings.buildMs * BUILD_ADVANCE_AT) return 'complete-build';
  return 'advance';
}

function _session(ctx) {
  return ctx && ctx.presentSession && typeof ctx.presentSession === 'object' ? ctx.presentSession : null;
}

function _reduced() {
  try {
    return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (_) { return false; }
}

function step(ctx, dir) {
  const s = _session(ctx);
  if (!s || s.status !== 'ready') return false;
  if (s.loop) s.loopPaused = true;
  if (dir > 0 && advanceDecision(s, _now(), { reduced: _reduced() }) === 'complete-build') {
    s.built = true;
    s.noAnimate = true; // settle in place; never replay the dissolve
    return true;
  }
  return go(s, s.index + dir);
}

// ── loading ─────────────────────────────────────────────────────────────────

/** loadSession(state) — fills the session's decks (the route loader). */
export async function loadSession(state) {
  const s = _session(state);
  if (!s || s.status === 'ready' || s.status === 'idle') return;
  const token = s.token;
  const artistId = s.artistId || state.activeArtistId || null;
  let results;
  if (s.mode === 'roster') {
    const artists = (state.workspace && Array.isArray(state.workspace.artists)) ? state.workspace.artists : [];
    results = await loadRosterDecks(artists.map((a) => ({ id: a.id, name: a.name })));
  } else {
    const artist = ((state.workspace && state.workspace.artists) || []).find((a) => a && a.id === artistId) || null;
    const result = await loadPresentDeck(artistId);
    results = [{ artistId, name: artist ? artist.name : '', result }];
  }
  // The owner's dated journal notes for each deck's dates (display only).
  const journal = {};
  await Promise.all((results || []).map(async (r) => {
    const deck = r && r.result && r.result.state === 'ok' ? r.result.deck : null;
    if (deck) journal[r.artistId] = await loadDeckJournal(r.artistId, deck);
  }));
  const cur = _session(state);
  if (!cur || cur.token !== token) return; // exited or restarted meanwhile
  cur.journal = journal;
  cur.results = results;
  cur.status = 'ready';
  const order = orderOf(cur);
  cur.index = clampIndex(cur.index, order ? order.total : 1);
  cur.prevIndex = null;
  cur.changedAt = _now();
  cur.built = false;
}

// ── enter / exit ────────────────────────────────────────────────────────────

async function _navigate(ctx, route, afterClear) {
  const { navigateTo } = await import('../../router/index.js');
  return navigateTo(ctx, route, {
    afterClear,
    rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : undefined),
  });
}

function _fullscreen(on) {
  try {
    const doc = typeof document !== 'undefined' ? document : null;
    if (!doc) return;
    if (on && !doc.fullscreenElement && doc.documentElement && doc.documentElement.requestFullscreen) {
      doc.documentElement.requestFullscreen().catch(() => {});
    } else if (!on && doc.fullscreenElement && doc.exitFullscreen) {
      doc.exitFullscreen().catch(() => {});
    }
  } catch (_) { /* fullscreen is a nicety, never required */ }
}

export async function enterPresent(ctx, { mode = 'single', view = 'stage', index = 0 } = {}) {
  if (!ctx) return;
  const returnTo = ctx.route === 'present'
    ? ((_session(ctx) && _session(ctx).returnTo) || { route: 'today' })
    : { route: ctx.route || 'today', exploreSeg: ctx.route === 'explore' ? ctx.exploreSeg || null : null };
  const s = newSession({ mode, view, returnTo, artistId: ctx.activeArtistId || null });
  s.index = Number.isInteger(index) ? index : 0;
  ctx.presentSession = s;
  if (view === 'stage') _fullscreen(true);
  if (ctx.route === 'present') {
    rerender(ctx);
    await loadSession(ctx);
    return rerender(ctx);
  }
  return _navigate(ctx, 'present');
}

export async function exitPresent(ctx) {
  const s = _session(ctx);
  const back = (s && s.returnTo) || { route: 'today' };
  ctx.presentSession = null;
  _stopLoop();
  _fullscreen(false);
  const route = back.route && back.route !== 'present' ? back.route : 'today';
  return _navigate(ctx, route, () => {
    if (route === 'explore' && back.exploreSeg) ctx.exploreSeg = back.exploreSeg;
  });
}

// ── the loop ────────────────────────────────────────────────────────────────

let _loopTimer = null;
function _stopLoop() {
  if (_loopTimer) { clearInterval(_loopTimer); _loopTimer = null; }
}
function _startLoop(ctx) {
  _stopLoop();
  _loopTimer = setInterval(() => {
    const s = _session(ctx);
    if (!s || !s.loop || ctx.route !== 'present') { _stopLoop(); return; }
    if (s.loopPaused || s.blank || s.help) return;
    const order = orderOf(s);
    if (!order) return;
    go(s, s.index + 1 >= order.total ? 0 : s.index + 1);
    s.built = true; // the loop shows resting states
    rerender(ctx);
  }, LOOP_MS);
}

// ── print speaker sheet ─────────────────────────────────────────────────────

export function notesFor(session) {
  return (entry) => {
    if (!entry || !session || !Array.isArray(session.results)) return [];
    const r = session.results.find((x) => x && x.artistId === entry.artistId);
    const deck = r && r.result && r.result.state === 'ok' ? r.result.deck : null;
    const notes = deck && deck.notes ? deck.notes[entry.slide.key] : null;
    return Array.isArray(notes) ? notes : [];
  };
}

function _deckOf(session, entry) {
  if (!entry || !session || !Array.isArray(session.results)) return null;
  const r = session.results.find((x) => x && x.artistId === entry.artistId);
  return r && r.result && r.result.state === 'ok' ? r.result.deck : null;
}

/**
 * journalFor(session) → (entry) → { read, notes:[{ noteId, date, label,
 * initial, pinned }], canPin } — the journal notes dated inside the slide's
 * own dates, for Rehearse (on top of the seeded notes) and the speaker sheet.
 */
export function journalFor(session) {
  return (entry) => {
    const deck = _deckOf(session, entry);
    if (!deck || !entry || !entry.slide) return { read: true, notes: [], canPin: false };
    const j = session.journal ? session.journal[entry.artistId] : null;
    if (!j) return { read: true, notes: [], canPin: false };
    if (j.read !== true) return { read: false, notes: [], canPin: false };
    const pinned = session.pins ? session.pins[pinScope(entry.artistId, entry.slide.key)] : null;
    const notes = notesInRange(j, slideRange(entry.slide, deck))
      .map((n) => ({ ...n, pinned: pinned != null && String(pinned) === String(n.noteId) }));
    return { read: true, notes, canPin: hasChart(entry.slide) };
  };
}

/** markerFor(session) → (entry) → the pinned note's marker for its chart, or null. */
export function markerFor(session) {
  return (entry) => {
    const deck = _deckOf(session, entry);
    if (!deck || !entry || !entry.slide || !session.journal) return null;
    const pinned = session.pins ? session.pins[pinScope(entry.artistId, entry.slide.key)] : null;
    return journalMarker(entry.slide, deck, session.journal[entry.artistId], pinned);
  };
}

async function printSpeakerSheet(ctx) {
  let s = _session(ctx);
  // From Reports (next to the Present button) there is no open session: the
  // sheet is built from the same Weekly deck, read once for this print.
  if (!s || !Array.isArray(s.results)) {
    const artistId = ctx.activeArtistId || null;
    const artist = ((ctx.workspace && ctx.workspace.artists) || []).find((a) => a && a.id === artistId) || null;
    s = { mode: 'single', results: [{ artistId, name: artist ? artist.name : '', result: await loadPresentDeck(artistId) }] };
  }
  const order = orderOf(s);
  if (!order) return;
  const api = typeof window !== 'undefined' && window.api && window.api.export ? window.api.export : null;
  const { showToast } = await import('../../core/toast.js');
  if (!api || typeof api.save !== 'function') { showToast('error', 'Saving a PDF is not available in this build.'); return; }
  const first = s.results && s.results[0] && s.results[0].result && s.results[0].result.deck;
  const weekText = first && first.week ? first.week.text : '';
  const title = 'Speaker sheet · ' + (s.mode === 'roster' ? 'All artists' : (first ? first.artistName : '')) + (weekText ? ' · ' + weekText : '');
  const html = speakerSheetHtml({ order, weekText, notesFor: notesFor(s), journalFor: journalFor(s) }, { title });
  try {
    const res = await api.save(ctx.activeArtistId || null, {
      kind: 'report', format: 'pdf', filename: 'speaker_sheet', html, rangeLabel: weekText || null,
    });
    if (res && res.success) showToast('success', 'Saved to ' + (res.filePath || 'disk'));
    else if (!(res && res.reason === 'canceled')) showToast('error', 'The speaker sheet could not be saved: ' + ((res && res.error) || 'unknown error'));
  } catch (err) {
    showToast('error', 'The speaker sheet could not be saved: ' + ((err && err.message) || String(err)));
  }
}

// ── keys ────────────────────────────────────────────────────────────────────

function _onControl(event) {
  const t = event && event.target;
  return !!(t && typeof t.closest === 'function' && t.closest('button, a, input, select, textarea, [role="button"]'));
}

/**
 * handlePresentKey(event, ctx) → true when consumed (the caller prevents the
 * default and renders). Inert unless a Present stage session is open.
 */
export function handlePresentKey(event, ctx) {
  const s = _session(ctx);
  if (!event || !s || ctx.route !== 'present') return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const key = event.key;
  if (s.view === 'rehearse') {
    if (key === 'Escape') { exitPresent(ctx); return true; }
    if (key === 'ArrowRight' || key === 'ArrowDown') return go(s, s.index + 1) || true;
    if (key === 'ArrowLeft' || key === 'ArrowUp') return go(s, s.index - 1) || true;
    return false;
  }
  // Space on the controls pill presses the control.
  if ((key === ' ' || key === 'Spacebar' || key === 'Enter') && _onControl(event)) return false;
  if (key === 'Escape') {
    if (s.blank) { s.blank = null; return true; }
    if (s.help) { s.help = false; return true; }
    if (s.typed) { s.typed = ''; return true; }
    exitPresent(ctx);
    return true;
  }
  if (s.blank) {
    // Any other key un-blanks first, the way a clicker does.
    if (key === 'b' || key === 'B' || key === '.' || key === 'w' || key === 'W') { s.blank = null; return true; }
  }
  if (/^[0-9]$/.test(key)) {
    s.typed = (String(s.typed || '') + key).replace(/^0+/, '').slice(0, 3);
    return true;
  }
  if (key === 'Backspace' && s.typed) { s.typed = s.typed.slice(0, -1); return true; }
  if (key === 'Enter' && s.typed) {
    const n = Number(s.typed);
    s.typed = '';
    if (s.loop) s.loopPaused = true;
    go(s, n - 1);
    return true;
  }
  if (s.status === 'error' || (s.status === 'ready' && _stateSlide(s))) {
    if (key === 'r' || key === 'R') { retry(ctx); return true; }
  }
  switch (key) {
    case 'ArrowRight': case 'PageDown': case 'ArrowDown': case 'n': case 'N':
      step(ctx, 1); return true;
    case 'ArrowLeft': case 'PageUp': case 'ArrowUp': case 'p': case 'P':
      step(ctx, -1); return true;
    case ' ': case 'Spacebar':
      if (s.loop && !event.shiftKey) { s.loopPaused = !s.loopPaused; return true; }
      step(ctx, event.shiftKey ? -1 : 1); return true;
    case 'Home': if (s.loop) s.loopPaused = true; go(s, 0); return true;
    case 'End': { if (s.loop) s.loopPaused = true; const o = orderOf(s); if (o) go(s, o.total - 1); return true; }
    case ']': { if (s.loop) s.loopPaused = true; const o = orderOf(s); if (o) go(s, chapterStep(o, s.index, 1)); return true; }
    case '[': { if (s.loop) s.loopPaused = true; const o = orderOf(s); if (o) go(s, chapterStep(o, s.index, -1)); return true; }
    case 'b': case 'B': case '.': s.blank = 'black'; return true;
    case 'w': case 'W': s.blank = 'white'; return true;
    case 'l': case 'L':
      if (event.shiftKey) {
        s.loop = !s.loop;
        s.loopPaused = false;
        if (s.loop) _startLoop(ctx); else _stopLoop();
        return true;
      }
      s.theme = s.theme === 'light' ? 'dark' : 'light';
      saveStageTheme(s.theme);
      return true;
    case '?': s.help = !s.help; return true;
    default: return false;
  }
}

function _stateSlide(s) {
  const o = orderOf(s);
  const cur = o ? o.slides[s.index] : null;
  return !!(cur && cur.slide && cur.slide.kind === 'state' && cur.slide.state === 'error');
}

async function retry(ctx) {
  const s = _session(ctx);
  if (!s) return;
  s.status = 'loading';
  s.results = null;
  s.token = Math.random().toString(36).slice(2);
  rerender(ctx);
  await loadSession(ctx);
  rerender(ctx);
}

// ── delegated actions ───────────────────────────────────────────────────────

function _click(eventType) { return !eventType || eventType === 'click'; }

export const actions = {
  // The one tinted action on Reports, Today's "Present this week" and ⌘K.
  'present-enter': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    const mode = target && target.dataset && target.dataset.mode === 'roster' ? 'roster' : 'single';
    return enterPresent(ctx, { mode, view: 'stage' });
  },
  'present-rehearse': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    const s = _session(ctx);
    if (s && ctx.route === 'present') {
      s.view = 'rehearse';
      _fullscreen(false);
      return rerender(ctx);
    }
    const mode = target && target.dataset && target.dataset.mode === 'roster' ? 'roster' : 'single';
    return enterPresent(ctx, { mode, view: 'rehearse' });
  },
  'present-exit': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    return exitPresent(ctx);
  },
  'present-advance': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    const s = _session(ctx);
    if (!s || s.view !== 'stage') return undefined;
    if (s.blank) { s.blank = null; s.noAnimate = true; return rerender(ctx); }
    step(ctx, 1);
    return rerender(ctx);
  },
  'present-next': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    step(ctx, 1);
    return rerender(ctx);
  },
  'present-prev': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    step(ctx, -1);
    return rerender(ctx);
  },
  'present-select': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    const s = _session(ctx);
    const i = Number(target && target.dataset ? target.dataset.index : NaN);
    if (!s || !Number.isInteger(i)) return undefined;
    go(s, i);
    s.built = true;
    return rerender(ctx);
  },
  'present-from-here': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    const s = _session(ctx);
    if (!s) return undefined;
    s.view = 'stage';
    s.prevIndex = null;
    s.changedAt = _now();
    s.built = false;
    s.noAnimate = false;
    _fullscreen(true);
    return rerender(ctx);
  },
  'present-theme': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    const s = _session(ctx);
    if (!s) return undefined;
    s.theme = s.theme === 'light' ? 'dark' : 'light';
    s.noAnimate = true;
    saveStageTheme(s.theme);
    return rerender(ctx);
  },
  'present-roster': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    const s = _session(ctx);
    if (!s) return undefined;
    return enterPresent(ctx, { mode: s.mode === 'roster' ? 'single' : 'roster', view: s.view });
  },
  // Rehearse: show one journal note on this slide's chart, or take it off
  // (at most one marker per chart; opt-in per note, remembered on this Mac).
  'present-pin-note': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    const s = _session(ctx);
    const noteId = target && target.dataset ? target.dataset.noteId : null;
    const order = s ? orderOf(s) : null;
    const entry = order ? order.slides[s.index] : null;
    if (!s || !noteId || !entry || !hasChart(entry.slide)) return undefined;
    s.pins = togglePin(s.pins, pinScope(entry.artistId, entry.slide.key), noteId);
    savePins(s.pins);
    s.noAnimate = true;
    return rerender(ctx);
  },
  'present-print-notes': (target, ctx, eventType) => {
    if (!_click(eventType)) return undefined;
    return printSpeakerSheet(ctx);
  },
};

export { _stopLoop as stopLoop };
