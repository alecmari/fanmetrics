// overlays/event-sheet/index.js — the 1.7 event sheet (UI-17-BUILD-PLAN §2 U6).
//
// A sheet, not a route: an event is always opened from where it appears (the
// Calendar's New event / chip / popover Open, Today's Next up, a chart marker),
// as in Apple Calendar. The opener sets `state.eventSheet`:
//   { mode: 'new', day? }  or  { mode: 'existing', id, tab?: 'dupe' }
// and repaints; this module reads, shapes and draws it.
//
// MOUNT: `renderEventSheetOverlay(state)` returns the sheet's HTML ('' when
// closed). A screen hands it to app.js's route-overlay layer from its
// registerScreen `overlays(state)` (the Calendar does; Today can). The first
// render of a new sheet starts its reads (the same lazy pattern as the Files
// card): nothing is read until a sheet is open.
//
// Files: adapters/event-sheet-adapter.js (pure shaping), view.js (the one
// renderer), dupe.js, tasks.js, listings.js, context.js (wide Around column),
// handlers.js (reads + actions). CSS: styles/23-event-sheet.css.
import {
  sheetVM, tasksVM, listingsVM, menuVM, bannerVM, pairFor, dupeVM, aroundVM, addDays, isDay,
} from '../../adapters/event-sheet-adapter.js';
import { popoverNumbersVM } from '../../adapters/event-calendar-adapter.js';
import { renderEventSheet } from './view.js';
import { loadSheet, bindSheetKeys, actions, openEventSheet, closeSheet } from './handlers.js';

let _state = null;

function _today() {
  try {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    if (isDay(p)) return p;
  } catch (_) { /* fall through */ }
  return new Date().toISOString().slice(0, 10);
}

/** state.eventSheet -> the model the view draws (pure apart from the clock read). */
export function buildSheetModel(state, { today = _today() } = {}) {
  const es = state.eventSheet;
  const artists = state.workspace && Array.isArray(state.workspace.artists) ? state.workspace.artists : [];
  const org = state.organization || state.org || null;
  const orgName = org && typeof org.name === 'string' ? org.name : '';
  const data = es.data || {};
  const vm = sheetVM(es, { artists, today, orgName });
  const ev = data.event || null;
  const pair = ev ? pairFor(data.pairs, ev) : null;
  const stack = Array.isArray(es.stack) ? es.stack : [];
  const back = es.view === 'dupe' ? (vm.draft.title || 'Back') : (stack.length ? stack[stack.length - 1].title : '');
  if (es.view === 'dupe') {
    return { mode: 'dupe', dupe: dupeVM(pair, { picks: es.picks || {}, extras: es.dupeExtras || {}, artists, providerName: (es.dupeExtras || {}).providerName || '' }), busy: !!es.busy, error: es.error || '', back };
  }
  const d = vm.draft;
  const around = isDay(d.day) ? aroundVM(data.around, { day: d.day, today, eventId: vm.id, artists }) : null;
  const aheadNumbers = isDay(d.day) && addDays(d.day, -7) > today;
  let numbers = null;
  if (around && vm.artist && !aheadNumbers) {
    const layer = d.type === 'show' ? 'shows' : 'other';
    numbers = data.trend === undefined ? 'loading' : popoverNumbersVM(data.trend || null, { artist: { id: vm.artist.id }, day: d.day, layer }, { today });
  }
  return {
    mode: 'sheet', vm, artists, es,
    tasks: tasksVM({
      tasks: data.tasks, templates: data.templates, added: es.added || {}, picked: d.picked || [], type: d.type,
      hasArtist: !!d.accountId, today, isNew: vm.isNew, hold: vm.hold,
    }),
    listings: vm.showListings ? listingsVM({ ev, draft: d, pages: data.pages, artists }) : null,
    menu: menuVM(ev), menuOpen: !!es.menuOpen,
    banner: bannerVM(pair),
    around: data.around ? around : null, numbers, aheadNumbers,
    releases: data.releases, typeOpen: !!es.typeOpen, adding: !!es.adding,
    busy: !!es.busy, error: es.error || '', back,
  };
}

/** The sheet's HTML for app.js's route-overlay layer ('' while closed). */
export function renderEventSheetOverlay(state) {
  if (!state || !state.eventSheet || typeof state.eventSheet !== 'object') return '';
  _state = state;
  bindSheetKeys(() => _state);
  const es = state.eventSheet;
  if (!es.status) {
    // First paint of a new sheet: start its reads (they repaint when they land).
    Promise.resolve().then(() => loadSheet(state, es));
    return renderEventSheet({ title: es.mode === 'new' ? 'New event' : 'Event' }, { mode: 'loading' });
  }
  if (es.status === 'loading') return renderEventSheet({ title: es.mode === 'new' ? 'New event' : 'Event' }, { mode: 'loading' });
  if (es.status === 'error') return renderEventSheet({ title: 'Event', error: es.error }, { mode: 'error' });
  const model = buildSheetModel(state);
  return renderEventSheet(model, { mode: model.mode });
}

export { actions, openEventSheet, closeSheet, renderEventSheet };
