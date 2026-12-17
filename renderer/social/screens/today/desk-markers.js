// screens/today/desk-markers.js — calendar markers for the desk (1.9 Plan D,
// Today Task 4b).
//
// ONE PRIME PER SCREEN (group-contract-notes: "Prime the widest event-marker
// window once per screen, not once per chart"). Today's route load calls
// primeDeskMarkers with the artist the hero draws and the scope; the hero's
// bars (and any later desk chart) peek inside that window
// (peekCalendarMarkers), so no tile reads markers of its own.
//
// THE WIDEST WINDOW. To today (Central), from whichever is earlier: the
// hero's own window (its chart window or the scope's days), or fourteen weeks
// back (the hero's twelve weekly bars and their first reading). "All
// readings" has no lower bound, so the prime reaches back to 2000-01-01.
//
// THE RELOAD GUARD. A route load that re-passes the same scope (scopesEqual)
// for the same artist and the same chart window reads nothing: only a real
// change of scope, window or artist reads again (and Today is the Central
// day, so a new day reads again too).
//
// Reads go through the existing `events:chart-markers` channel only
// (adapters/_shared/calendar-markers.js); nothing is written.

import { primeCalendarMarkers, peekCalendarMarkers } from '../../components/chart-marker-sources.js';
import { scopesEqual, scopeDays, scopeToday } from '../../core/scope-state.js';

export const DESK_MARKER_CHART = 'today-streams';
const BACK_DAYS = 14 * 7;
const EARLIEST = '2000-01-01';
const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);

function minusDays(day, n) {
  const t = Date.parse(day + 'T00:00:00Z');
  return new Date(t - n * 86400000).toISOString().slice(0, 10);
}

/**
 * deskMarkerWindow({ scope, chartWindows, today }) -> { from, to }: the widest
 * window a desk chart can show. Pure.
 */
export function deskMarkerWindow({ scope = null, chartWindows = null, today } = {}) {
  const to0 = isDay(today) ? today : scopeToday();
  let from = minusDays(to0, BACK_DAYS);
  let to = to0;
  const own = chartWindows && typeof chartWindows === 'object' ? chartWindows[DESK_MARKER_CHART] : null;
  const win = own && typeof own === 'object' && isDay(own.to) ? own : scopeDays(scope);
  if (win) {
    if (win.from === null || win.from === undefined) from = EARLIEST;
    else if (isDay(win.from) && win.from < from) from = win.from;
    if (isDay(win.to) && win.to > to) to = win.to;
  }
  return { from, to };
}

let _last = null; // { accountId, scope, from, to }

/**
 * primeDeskMarkers({ accountId, scope, chartWindows, today }) -> Promise<boolean>:
 * true when a read ran, false when the guard kept it (nothing changed).
 * `accountId` null primes All artists. Never rejects.
 */
export async function primeDeskMarkers({ accountId = null, scope = null, chartWindows = null, today } = {}) {
  const id = accountId == null || accountId === '' ? null : String(accountId);
  const { from, to } = deskMarkerWindow({ scope, chartWindows, today });
  const same = _last && _last.accountId === id && scopesEqual(_last.scope, scope) && _last.from === from && _last.to === to;
  // A prime that was not read (peek null) is read again on the next load.
  if (same && peekCalendarMarkers(id, from, to) !== null) return false;
  _last = { accountId: id, scope: scope || null, from, to };
  try {
    await primeCalendarMarkers(id, from, to);
  } catch (_) {
    // Not read: the hero peeks null and draws no markers (never "none").
    _last = null;
  }
  return true;
}

/** Test seam. */
export function resetDeskMarkersForTest() { _last = null; }
