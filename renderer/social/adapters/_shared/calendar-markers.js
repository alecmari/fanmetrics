// adapters/_shared/calendar-markers.js — 1.9 Plan D, Group 0, Task 6 (P6).
//
// CALENDAR EVENTS ON TIME CHARTS. One read of the existing
// `events:chart-markers` channel (preload `api.v2.events.chartMarkers`):
//
//   loadCalendarMarkers({ accountId, from, to })
//     → Promise<[{ day, label, eventId, type }]>   read (maybe empty)
//     → Promise<[]>                                this database has no events table
//     → Promise<null>                              NOT READ: a bad range, no bridge, a throw
//
// It never rejects. `null` is "not read", which a chart must never draw as
// "no events". Main already worked out each marker's Central day (`day`) and
// its label (`"Oct 18 · Knuckleheads show"`); both pass through untouched.
// A marker with no usable day is dropped here, never placed on a guessed day.

/** PLAN D22: show and press markers (radio, TV and sync count as press). */
export const CALENDAR_MARKER_TYPES = Object.freeze(['show', 'press', 'radio_tv_sync']);

const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;

function _bridge() {
  const w = typeof window !== 'undefined' ? window : globalThis.window;
  const ev = w && w.api && w.api.v2 && w.api.v2.events;
  return ev && typeof ev.chartMarkers === 'function' ? ev : null;
}

export async function loadCalendarMarkers({ accountId = null, from, to } = {}) {
  const ev = _bridge();
  if (!ev) return null;
  let answer;
  try {
    answer = await ev.chartMarkers({ accountId, from, to });
  } catch (_) {
    return null;
  }
  if (!answer || typeof answer !== 'object' || answer.ok === false) return null;
  if (answer.available === false) return [];
  if (answer.available !== true || !Array.isArray(answer.markers)) return null;
  const out = [];
  for (const m of answer.markers) {
    if (!m || typeof m !== 'object') continue;
    if (typeof m.day !== 'string' || !RE_DAY.test(m.day)) continue;
    out.push({
      day: m.day,
      label: typeof m.label === 'string' ? m.label : '',
      eventId: m.eventId == null ? null : String(m.eventId),
      type: typeof m.type === 'string' ? m.type : 'other',
    });
  }
  return out;
}
