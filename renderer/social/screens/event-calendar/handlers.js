// screens/event-calendar/handlers.js — the Calendar's loader and delegated
// actions (UI-17-BUILD-PLAN §2 U5). ctx === the shared app state.
//
// Reads (window.api.v2, never throws across IPC; every failure keeps the last
// good answer on screen with a one-line error):
//   calendar.load (the range on screen, counts for the month / week),
//   calendar.status (connect / sign-in / "Read 3 h ago"),
//   events.pendingDuplicates (the "N to check" pill),
//   calendar.dayPosts (a day's posts; the week's post logos; Posts by platform),
//   files.card + tasks.forEvent + events.get (the event popover's pills,
//   contact line and source calendar),
//   calendar.read once per session on open (skipped while not configured).
//
// State (seeded by index.js stateInit): calView, calCursor, calLayers,
// calData, calPop, calMorning, calFocus (a deep-link seed other screens set:
// { eventId?, day? } -> opens that day / event once).
// Layers and the view are remembered per Mac (localStorage); Personal never
// comes back on.
import { registerActions, registerRouteActions } from '../../core/events.js';
import { showToast } from '../../core/toast.js';
import { requestTodayFocus } from './fit.js';
import {
  centralToday, rangeFor, shiftCursor, normalizeLayers, layersToRemember, toggleLayer, loadArgs,
  addDays, DAY_RE, findEvent, chipVM, artistIndex, postsListVM, accountLabelsFrom, eventDetailVM,
  popoverWindow, daysBetween,
} from '../../adapters/event-calendar-adapter.js';

const LS_LAYERS = 'sa.eventCalendar.layers.v1';
const LS_VIEW = 'sa.eventCalendar.view.v1';
let _readOnce = false;
let _loadSeq = 0;

function _api() { return (globalThis.window && globalThis.window.api && globalThis.window.api.v2) || null; }
function _ls() { try { return globalThis.localStorage || null; } catch (_) { return null; } }
function _lsGet(k) { try { const s = _ls(); return s ? s.getItem(k) : null; } catch (_) { return null; } }
function _lsSet(k, v) { try { const s = _ls(); if (s) s.setItem(k, v); } catch (_) { /* per-Mac convenience only */ } }
function _artists(state) { return state.workspace && Array.isArray(state.workspace.artists) ? state.workspace.artists : []; }
function _repaint(ctx) { return typeof ctx._render === 'function' ? ctx._render() : undefined; }
function _reload(ctx) { return typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : _repaint(ctx); }
const _ok = (r) => r && typeof r === 'object' && r.ok !== false;

// Follower series for the popover and the week strips: the existing trends
// read (v2:trendsHub:load), one artist per call, kept a few minutes per
// (artist, end day, length) so reopening a popover is instant. The read model
// clamps its end to the newest real capture, so nothing comes back after today.
const TREND_TTL_MS = 5 * 60 * 1000;
const _trendCache = new Map();
export function readTrend(artistId, from, to) {
  const api = _api();
  if (!artistId || !api || !api.trendsHub || typeof api.trendsHub.load !== 'function' || !DAY_RE.test(from) || !DAY_RE.test(to)) return Promise.resolve(null);
  const today = centralToday();
  const end = to < today ? to : today;
  const rangeDays = Math.max(14, daysBetween(from, end) + 14);
  const key = `${artistId}|${end}|${rangeDays}`;
  const hit = _trendCache.get(key);
  if (hit && Date.now() - hit.at < TREND_TTL_MS) return hit.p;
  const p = Promise.resolve().then(() => api.trendsHub.load(artistId, { rangeDays, group: 'daily', endIso: end }))
    .then((r) => (r && r.ok !== false && r.metrics ? r : null), () => null);
  _trendCache.set(key, { at: Date.now(), p });
  if (_trendCache.size > 40) _trendCache.delete(_trendCache.keys().next().value);
  return p;
}

/** First visit: the remembered view and layers (Personal always off). */
export function ensureCalendarState(state) {
  if (state.calView !== 'week' && state.calView !== 'month') state.calView = 'month';
  if (!state._calRestored) {
    state._calRestored = true;
    const v = _lsGet(LS_VIEW);
    if (v === 'week' || v === 'month') state.calView = v;
    let stored = null;
    try { stored = JSON.parse(_lsGet(LS_LAYERS) || 'null'); } catch (_) { stored = null; }
    state.calLayers = normalizeLayers(stored || state.calLayers, _artists(state), { remembered: !!stored });
  } else {
    state.calLayers = normalizeLayers(state.calLayers, _artists(state));
  }
  if (!DAY_RE.test(String(state.calCursor || ''))) state.calCursor = centralToday();
}
function _remember(state) {
  _lsSet(LS_LAYERS, JSON.stringify(layersToRemember(state.calLayers)));
  _lsSet(LS_VIEW, state.calView);
}

/** Route loader. */
export async function load(state) {
  ensureCalendarState(state);
  const focus = state.calFocus && typeof state.calFocus === 'object' ? state.calFocus : null;
  if (focus) {
    state.calFocus = null;
    if (DAY_RE.test(String(focus.day || ''))) state.calCursor = focus.day;
  }
  const api = _api();
  const artists = _artists(state);
  const range = rangeFor(state.calView, state.calCursor);
  const key = `${state.calView}|${range.from}|${range.to}`;
  const prev = state.calData && state.calData.raw ? state.calData : null;
  state.calData = { ...(prev || {}), loading: true, error: '', key };
  if (!api || !api.calendar) {
    state.calData = { ...(prev || {}), loading: false, error: 'The calendar is not available in this window.', key };
    return;
  }
  const seq = ++_loadSeq;
  const today = centralToday();
  const [raw, status, dupes] = await Promise.all([
    api.calendar.load(loadArgs(state.calLayers, range, artists)).catch(() => null),
    api.calendar.status().catch(() => null),
    api.events && api.events.pendingDuplicates
      ? api.events.pendingDuplicates({ from: today, to: addDays(today, 90) }).catch(() => null) : Promise.resolve(null),
  ]);
  if (seq !== _loadSeq) return; // a newer load owns the screen
  const good = raw && raw.ok !== false && raw.days && typeof raw.days === 'object';
  state.calData = {
    key, loading: false,
    raw: good ? raw : (prev && prev.key === key ? prev.raw : null),
    status: status && status.ok !== false ? status : (prev ? prev.status : null),
    dupes: dupes && Array.isArray(dupes.pairs) ? dupes.pairs : (prev ? prev.dupes : []),
    error: good ? '' : 'The calendar could not be read.',
    weekPosts: prev && prev.key === key ? prev.weekPosts : null,
    weekTrends: prev && prev.key === key ? prev.weekTrends : null,
    recent: prev ? prev.recent : null,
    ahead: prev ? prev.ahead : null,
    reading: prev ? prev.reading === true : false,
  };
  if (focus && focus.eventId && state.calData.raw) {
    const v = findEvent(state.calData.raw, focus.eventId);
    if (v) _openEvent(state, v);
  }
  _afterLoad(state, range, today, seq);
}

// Slower, optional reads after the grid is on screen.
function _afterLoad(state, range, today, seq) {
  const api = _api();
  if (!api || !api.calendar || !api.calendar.dayPosts) return;
  const artists = _artists(state);
  const ids = artists.filter((a) => (state.calLayers.artists || {})[a.id] !== false).map((a) => a.id);
  const accountIds = ids.length === artists.length ? undefined : ids;
  const days = (from, to) => { const out = []; for (let d = from; d <= to && d <= today; d = addDays(d, 1)) out.push(d); return out; };
  const fetchDays = (list) => Promise.all(list.map((d) => api.calendar.dayPosts({ day: d, accountIds }).catch(() => null)
    .then((r) => [d, r && Array.isArray(r.posts) ? r.posts.map((p) => p.platform || p.basePlatform || '').filter(Boolean) : null])));
  const jobs = [];
  // "Coming up" and the next release (wide screens) read ahead of the range on
  // screen: today .. +60 days, same artists and layers, counts unused.
  if (api.calendar.load) {
    const to = addDays(today, 60);
    jobs.push(api.calendar.load({ ...loadArgs(state.calLayers, { from: today, to, countFrom: today, countTo: to }, artists) }).catch(() => null).then((r) => {
      if (seq !== _loadSeq || !state.calData) return;
      state.calData = { ...state.calData, ahead: r && r.ok !== false && r.days ? r : null };
    }));
  }
  // The week's posts row (one logo per post).
  if (state.calView === 'week') {
    jobs.push(fetchDays(days(range.from, range.to)).then((pairs) => {
      if (seq !== _loadSeq || !state.calData) return;
      const wp = {};
      for (const [d, list] of pairs) if (list) wp[d] = list;
      state.calData = { ...state.calData, weekPosts: wp };
    }));
  }
  // The week's per-account follower strips: one trends read per artist on.
  if (state.calView === 'week') {
    const on = artists.filter((a) => (state.calLayers.artists || {})[a.id] !== false);
    jobs.push(Promise.all(on.map((a) => readTrend(a.id, range.from, range.to).then((t) => [a.id, t]))).then((pairs) => {
      if (seq !== _loadSeq || !state.calData) return;
      const wt = {};
      for (const [id, t] of pairs) wt[id] = t;
      state.calData = { ...state.calData, weekTrends: wt };
    }));
  }
  // Posts by platform, last 7 days (wide screens).
  const recentFrom = addDays(today, -6);
  jobs.push(fetchDays(days(recentFrom, today)).then((pairs) => {
    if (seq !== _loadSeq || !state.calData) return;
    const n = {};
    let read = 0;
    for (const [, list] of pairs) { if (!list) continue; read += 1; for (const p of list) { const b = String(p).replace(/_\d+$/, ''); n[b] = (n[b] || 0) + 1; } }
    state.calData = { ...state.calData, recent: read ? { from: recentFrom, to: today, counts: n } : null };
  }));
  Promise.all(jobs).then(() => { if (seq === _loadSeq && state.route === 'event-calendar') _repaint(state); }).catch(() => {});
  // Read Google Calendar once per session on open (a no-op until configured).
  if (!_readOnce && api.calendar.read) {
    _readOnce = true;
    const st = state.calData && state.calData.status;
    if (st && st.connected) {
      state.calData = { ...state.calData, reading: true };
      api.calendar.read({}).catch(() => null).then((r) => {
        if (state.calData) state.calData = { ...state.calData, reading: false };
        if (state.route !== 'event-calendar') return;
        if (r && r.ok && !r.skipped) _reload(state); else _repaint(state);
      });
    }
  }
}

// ── popovers ────────────────────────────────────────────────────────────────
function _openEvent(ctx, v) {
  const chip = chipVM(v, { byId: artistIndex(_artists(ctx)), showArtist: true, today: centralToday() });
  ctx.calPop = { kind: 'event', id: chip.id, day: chip.day, chip, detail: null };
  const api = _api();
  if (!api) return;
  const id = chip.id;
  const win = chip.artist ? popoverWindow(chip.day, centralToday()) : null;
  if (win) {
    readTrend(chip.artist.id, win.from, win.to).then((t) => {
      if (!ctx.calPop || ctx.calPop.id !== id) return;
      ctx.calPop = { ...ctx.calPop, trend: t || false };
      _repaint(ctx);
    });
  }
  Promise.all([
    api.files && api.files.card ? api.files.card({ owner: 'event', id }).catch(() => null) : null,
    api.tasks && api.tasks.forEvent ? api.tasks.forEvent({ eventId: id }).catch(() => null) : null,
    api.events && api.events.get ? api.events.get({ id }).catch(() => null) : null,
  ]).then(([card, tasks, full]) => {
    if (!ctx.calPop || ctx.calPop.id !== id) return;
    const files = card && _ok(card) && Number.isInteger(card.count) ? card.count : null;
    const list = tasks && _ok(tasks) && Array.isArray(tasks.tasks) ? tasks.tasks : null;
    const more = eventDetailVM(full);
    ctx.calPop = { ...ctx.calPop, detail: { files, tasks: list ? { done: list.filter((t) => t && t.done).length, total: list.length } : null, contact: more.contact, calendar: more.calendar } };
    _repaint(ctx);
  });
}

function _closePop(ctx) {
  if (!ctx.calPop) return undefined;
  const p = ctx.calPop;
  ctx.calPop = null;
  const r = _repaint(ctx);
  // Esc / ✕ returns focus to the chip (or the day) that opened it.
  try {
    const sel = p.kind === 'event' ? `.ev-chip[data-id="${CSS.escape(p.id)}"]` : `.cal-cell[data-day="${CSS.escape(p.day || '')}"]`;
    const el = document.querySelector(sel);
    if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
  } catch (_) { /* focus is a nicety */ }
  return r;
}

// The month row holding the cursor, so the week grows out of it.
function _rowRect(day) {
  try {
    const grid = document.querySelector('.cal-grid');
    const cell = grid && grid.querySelector(`.cal-cell[data-day="${CSS.escape(day)}"]`);
    const row = cell && cell.closest('.cal-week');
    if (!grid || !row) return null;
    const G = grid.getBoundingClientRect();
    const R = row.getBoundingClientRect();
    if (!(G.height > 0)) return null;
    return { fromTop: Math.max(0, Math.round(((R.top - G.top) / G.height) * 100)), fromBot: Math.max(0, Math.round(((G.bottom - R.bottom) / G.height) * 100)) };
  } catch (_) { return null; }
}

const click = (fn) => (target, ctx, eventType, event) => {
  if (eventType && eventType !== 'click') return undefined;
  return fn(target, ctx, event);
};

export const actions = {
  'cal-prev': click((_t, ctx) => { ensureCalendarState(ctx); ctx.calCursor = shiftCursor(ctx.calView, ctx.calCursor, -1); ctx.calPop = null; return _reload(ctx); }),
  'cal-next': click((_t, ctx) => { ensureCalendarState(ctx); ctx.calCursor = shiftCursor(ctx.calView, ctx.calCursor, 1); ctx.calPop = null; return _reload(ctx); }),
  'cal-today': click((_t, ctx, event) => {
    ensureCalendarState(ctx);
    const today = centralToday();
    const same = rangeFor(ctx.calView, today).from === rangeFor(ctx.calView, ctx.calCursor).from;
    ctx.calCursor = today;
    ctx.calPop = null;
    // Keyboard only (T, or Return on the button: a click with detail 0): focus
    // today's cell once the range is drawn (fit.js focus pass). A mouse click
    // leaves focus where the pointer put it.
    if (!event || event.detail === 0) requestTodayFocus();
    return same ? _repaint(ctx) : _reload(ctx);
  }),
  'cal-view': click((t, ctx) => {
    ensureCalendarState(ctx);
    const v = t && t.dataset && t.dataset.view === 'week' ? 'week' : 'month';
    if (v === ctx.calView) return undefined;
    if (v === 'week') {
      // Land on today when it is in the month on screen, else the month's 1st.
      const today = centralToday();
      const r = rangeFor('month', ctx.calCursor);
      if (today >= r.countFrom && today <= r.countTo) ctx.calCursor = today;
      else if (!(ctx.calCursor >= r.countFrom && ctx.calCursor <= r.countTo)) ctx.calCursor = r.countFrom;
      ctx.calAnim = _rowRect(ctx.calCursor);
    } else ctx.calAnim = null;
    ctx.calView = v;
    ctx.calPop = null;
    _remember(ctx);
    return _reload(ctx);
  }),
  'cal-layer': click((t, ctx, event) => {
    ensureCalendarState(ctx);
    const key = t && t.dataset ? String(t.dataset.layer || '') : '';
    if (!key) return undefined;
    ctx.calLayers = toggleLayer(ctx.calLayers, key, { solo: !!(event && event.altKey) });
    ctx.calPop = null;
    _remember(ctx);
    return _reload(ctx);
  }),
  'cal-solo': click((t, ctx) => {
    ensureCalendarState(ctx);
    const key = t && t.dataset ? String(t.dataset.layer || '') : '';
    if (!key) return undefined;
    ctx.calLayers = toggleLayer(ctx.calLayers, key, { solo: true });
    ctx.calPop = null;
    _remember(ctx);
    return _reload(ctx);
  }),
  'cal-event': click((t, ctx) => {
    const id = t && t.dataset ? String(t.dataset.id || '') : '';
    const raw = ctx.calData && ctx.calData.raw;
    if (!id || !raw) return undefined;
    if (ctx.calPop && ctx.calPop.kind === 'event' && ctx.calPop.id === id) return _closePop(ctx);
    const v = findEvent(raw, id);
    if (!v) return undefined;
    _openEvent(ctx, v);
    return _repaint(ctx);
  }),
  'cal-posts': click((t, ctx) => {
    const day = t && t.dataset ? String(t.dataset.day || '') : '';
    if (!DAY_RE.test(day)) return undefined;
    if (ctx.calPop && ctx.calPop.kind === 'posts' && ctx.calPop.day === day) return _closePop(ctx);
    ctx.calPop = { kind: 'posts', day, list: null };
    _repaint(ctx);
    const api = _api();
    if (!api || !api.calendar || !api.calendar.dayPosts) return undefined;
    const artists = _artists(ctx);
    const ids = artists.filter((a) => (ctx.calLayers.artists || {})[a.id] !== false).map((a) => a.id);
    return api.calendar.dayPosts({ day, accountIds: ids.length === artists.length ? undefined : ids }).catch(() => null).then((r) => {
      if (!ctx.calPop || ctx.calPop.kind !== 'posts' || ctx.calPop.day !== day) return;
      // Which (artist, platform) pairs need a handle; the handle itself comes from the read.
      const labels = accountLabelsFrom(artists, () => true);
      ctx.calPop = { ...ctx.calPop, list: postsListVM(r && Array.isArray(r.posts) ? r : { day, posts: [] }, { artists, accountLabels: labels }) };
      _repaint(ctx);
    });
  }),
  'cal-day': click((t, ctx) => {
    const day = t && t.dataset ? String(t.dataset.day || '') : '';
    if (!DAY_RE.test(day)) return undefined;
    if (ctx.calPop && ctx.calPop.kind === 'day' && ctx.calPop.day === day) return _closePop(ctx);
    ctx.calPop = { kind: 'day', day };
    return _repaint(ctx);
  }),
  'cal-day-close': click((_t, ctx) => _closePop(ctx)),
  'cal-pop-close': click((_t, ctx) => _closePop(ctx)),
  'cal-morning': click((_t, ctx) => { ctx.calMorning = !ctx.calMorning; return _repaint(ctx); }),
  'cal-retry': click((_t, ctx) => _reload(ctx)),
};

// Route-scoped: other screens (Settings › Calendars, Today) may own the same
// verbs with their own payloads.
export const routeActions = {
  'calendar-read': click(async (_t, ctx) => {
    const api = _api();
    if (!api || !api.calendar || !api.calendar.read || (ctx.calData && ctx.calData.reading)) return undefined;
    ctx.calData = { ...(ctx.calData || {}), reading: true };
    _repaint(ctx);
    const r = await api.calendar.read({ force: true }).catch(() => null);
    ctx.calData = { ...(ctx.calData || {}), reading: false };
    if (!r || r.ok === false) showToast('warn', r && r.error ? String(r.error) : 'Google Calendar could not be read.');
    return _reload(ctx);
  }),
  'calendar-connect': click(async (_t, ctx) => {
    const api = _api();
    const st = ctx.calData && ctx.calData.status;
    // Not set up on this Mac (owner gate G1): Settings › Calendars explains.
    if (!api || !api.calendar || !api.calendar.connect || !(st && st.configured)) {
      ctx.settingsSectionId = 'calendars';
      return typeof ctx._navigate === 'function' ? ctx._navigate('settings', { section: 'calendars' }) : _routeTo(ctx, 'settings', 'calendars');
    }
    const r = await api.calendar.connect().catch(() => null);
    if (!r || r.ok === false) showToast('warn', r && r.error ? String(r.error) : 'Sign-in did not finish.');
    _readOnce = false;
    return _reload(ctx);
  }),
  // The event sheet (U6) owns the surface; Calendar only says which sheet.
  'event-new': click((t, ctx) => {
    const day = t && t.dataset && DAY_RE.test(String(t.dataset.day || '')) ? t.dataset.day : (ctx.calCursor || centralToday());
    ctx.calPop = null;
    ctx.eventSheet = { mode: 'new', day, from: 'event-calendar' };
    return _repaint(ctx);
  }),
  'event-open': click((t, ctx) => {
    const id = t && t.dataset ? String(t.dataset.id || '') : '';
    if (!id) return undefined;
    ctx.calPop = null;
    ctx.eventSheet = { mode: 'existing', id, tab: t.dataset.tab || null, edit: t.dataset.edit === '1', from: 'event-calendar' };
    return _repaint(ctx);
  }),
};

function _routeTo(ctx, route, section) {
  // The shell's own route action, through a detached button (no second path).
  try {
    const el = document.createElement('button');
    el.dataset.action = 'route';
    el.dataset.route = route;
    if (section) el.dataset.section = section;
    document.body.appendChild(el);
    el.click();
    el.remove();
  } catch (_) { /* no DOM (tests) */ }
  return undefined;
}

export function focusToday() {
  try {
    const td = document.querySelector('.cal-cell.is-today') || document.querySelector('.cal-cell[tabindex="0"]');
    if (td) { td.tabIndex = 0; td.focus({ preventScroll: true }); }
  } catch (_) { /* no DOM */ }
}

registerActions(actions);
registerRouteActions('event-calendar', routeActions);
