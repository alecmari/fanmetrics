// adapters/today-next-adapter.js — Today's Next up (1.9 Plan D, Today Task 10).
// Today's alone: only screens/today/widgets/desk-next.js imports it.
//
// TWO READS, BOTH ON CHANNELS THE RENDERER ALREADY HAS, BOTH LOCAL:
//   window.api.v2.calendar.load(loadArgs(...))   the same read Calendar makes for
//     its "Coming up" column (screens/event-calendar/handlers.js), read from
//     today through the end of next month (nextUpThrough), for the board's
//     artist (org events always come back).
//   window.api.v2.crossData.showEcho.nextUp(accountId)   the next show's
//     standing line (electron/v2/read-models/show-echo-read-model.js
//     nextUpStanding): null | { eventId, day, name, text, heldHere, sourceFacts, … }.
// Either can fail alone: a failed echo drops only the echo line; a failed
// calendar read is `error: 'calendar'` (the tile says so in words).
//
// THE ROWS. comingUpVM (event-calendar-adapter.js, consumed) gives the
// upcoming events from today, a show on its own Central day still "next";
// the first three across groups are the rows. The echo rides on its own
// show's row; when that show is not among the three it takes the third slot
// and the displaced row is counted (`dropped`). The echo's `text` is drawn as
// given (the main process words it, artistWide included); nothing here
// rewords it.
//
// Escaping is the view's job; this file returns raw strings.

import { DEFAULT_KIND_LAYERS, addDays, centralToday, comingUpVM, loadArgs, monthRange } from './event-calendar-adapter.js';
import { sourceCardFrom } from './_shared/source-card.js';

/**
 * nextUpThrough(today) -> the last day Next up looks at: the end of next month,
 * the horizon comingUpVM lists to (1.9 Plan D Today T11, I-N1). The read and
 * the empty line both use it, so "Nothing on the calendar through <Month>"
 * is what was read and listed.
 */
export function nextUpThrough(today) {
  return monthRange(addDays(monthRange(today).countTo, 1)).countTo;
}
export const NEXT_CAP = 3;
export const NEXT_CARD_ID = 'today-next';

function _api() {
  return (globalThis.window && globalThis.window.api) || null;
}

function _row(c, titled) {
  return {
    eventId: String(c.groupId || c.id || ''),
    day: c.day || null,
    title: String(c.title || 'Untitled event'),
    // The owner typed no name: the fallback is the app's words, not a quote (M-N4).
    untitled: !titled.has(String(c.id || '')),
    kindLabel: c.kindLabel || '',
    whenCT: c.whenCT || '',
    city: c.city || '',
    venue: c.venue || '',
    hold: !!c.hold,
    artistName: c.artist && c.artist.name ? String(c.artist.name) : null,
    echo: false,
  };
}

function _echoOf(echo) {
  if (!echo || typeof echo !== 'object' || typeof echo.text !== 'string' || !echo.text.trim()) return null;
  const held = echo.heldHere && typeof echo.heldHere === 'object' && typeof echo.heldHere.text === 'string' && echo.heldHere.text
    ? echo.heldHere.text : null;
  let card = null;
  try { card = sourceCardFrom(echo.sourceFacts, { id: NEXT_CARD_ID }); } catch (_) { card = null; }
  return {
    text: echo.text,
    heldText: held,
    eventId: echo.eventId == null ? null : String(echo.eventId),
    day: typeof echo.day === 'string' ? echo.day : null,
    name: echo.name == null ? null : String(echo.name),
    card,
  };
}

/**
 * nextUpModel(raw, echo, { today, artists }) -> { items: [≤3 rows], echo, dropped }.
 * Pure. `raw` is the calendar:load answer (null: nothing read).
 */
export function nextUpModel(raw, echo, { today, artists = [] } = {}) {
  const vm = comingUpVM(raw || { days: {} }, { today, artists });
  const titled = new Set();
  for (const d of Object.values((raw && raw.days) || {})) {
    for (const v of (d && Array.isArray(d.events) ? d.events : [])) {
      if (v && v.id != null && String(v.title || '').trim()) titled.add(String(v.id));
    }
  }
  const all = vm.groups.flatMap((g) => g.rows).map((c) => _row(c, titled));
  let items = all.slice(0, NEXT_CAP);
  let dropped = 0;
  const e = _echoOf(echo);
  if (e && e.eventId) {
    const at = items.findIndex((r) => r.eventId === e.eventId);
    if (at >= 0) {
      items[at] = { ...items[at], echo: true };
    } else {
      const later = all.find((r) => r.eventId === e.eventId);
      const own = later ? { ...later, echo: true }
        : { eventId: e.eventId, day: e.day, title: e.name || 'Next show', untitled: !e.name, kindLabel: 'Show', whenCT: '', city: '', venue: '', hold: false, artistName: null, echo: true };
      if (items.length >= NEXT_CAP) {
        dropped = 1;
        items = items.slice(0, NEXT_CAP - 1).concat(own);
      } else {
        items = items.concat(own);
      }
    }
  }
  // A row drawn for the echo carries its own line; with no echo row, no echo.
  const shown = items.some((r) => r.echo) ? e : null;
  return { items, echo: shown, dropped, through: today ? nextUpThrough(today) : null };
}

/**
 * loadNextUp(accountId, { today, artists }) -> { items, echo, dropped, error }.
 * Reads only; starts nothing.
 */
export async function loadNextUp(accountId, { today = centralToday(), artists = [] } = {}) {
  const api = _api();
  const list = Array.isArray(artists) ? artists.filter((a) => a && a.id) : [];
  // The board's artist only: every other artist's layer is off.
  const layers = { ...DEFAULT_KIND_LAYERS, artists: Object.fromEntries(list.map((a) => [a.id, String(a.id) === String(accountId)])) };
  // Today through the end of next month: the days the rows can list and the
  // empty line names (I-N1).
  const to = nextUpThrough(today);
  const calP = Promise.resolve().then(() => {
    if (!api || !api.v2 || !api.v2.calendar || typeof api.v2.calendar.load !== 'function') throw new Error('unavailable');
    return api.v2.calendar.load(loadArgs(layers, { from: today, to, countFrom: today, countTo: to }, list));
  });
  const echoP = Promise.resolve().then(() => {
    const se = api && api.v2 && api.v2.crossData && api.v2.crossData.showEcho;
    if (!se || typeof se.nextUp !== 'function' || !accountId) return null;
    return se.nextUp(accountId);
  });
  const [cal, echo] = await Promise.all([
    calP.then((r) => (r && r.ok !== false && r.days ? r : null), () => null),
    echoP.then((r) => (r && typeof r === 'object' && !r.error ? r : null), () => null),
  ]);
  if (!cal) return { items: [], echo: null, dropped: 0, through: to, error: 'calendar' };
  return { ...nextUpModel(cal, echo, { today, artists: list }), error: null };
}
