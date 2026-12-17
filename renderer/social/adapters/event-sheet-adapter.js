// adapters/event-sheet-adapter.js — the 1.7 event sheet's pure shaping layer
// (UI-17-BUILD-PLAN §2 U6). No DOM, no IPC, no clock: `today` is passed in.
//
// Input: the reads the sheet makes (events:get, tasks:for-event,
// tasks:templates, calendar:listing-pages, events:pending-duplicates,
// calendar:load ±7 days) plus the sheet's own draft. Output: view models the
// overlay draws as HTML strings.
//
// Rules kept here (mocks/17 README, event sheet §Design decisions + MI1-MI8):
//   · the locked parts (date, time, zone, status) come from the source
//     (a Google row in the group), never from the sheet's mode (MI1);
//   · one "Counts in charts and reports" switch (layer main vs personal),
//     locked on calendar events ("Set by the Shows calendar") (MI3);
//   · a suggestion is never added without a click; past ones are not offered
//     (the backend already drops them; kept here for drafts too);
//   · the merge sheet offers a choice only where the two sides differ; the
//     time is Google's when either side is Google (MI2);
//   · missing stays missing: no contact, no page, no count -> the line is left
//     out or says so, never a made-up 0.

import { fmtDayOffset } from '../lib/passport-format.js';

export const CENTRAL_TZ = 'America/Chicago';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;
const MS_DAY = 86400000;
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const SHEET_TYPES = Object.freeze([
  { key: 'show', label: 'Show', icon: 'mic', cls: 'ev-show' },
  { key: 'press', label: 'Press', icon: 'message-square', cls: 'ev-press' },
  { key: 'radio_tv_sync', label: 'Radio · TV · sync', icon: 'monitor', cls: 'ev-press' },
  { key: 'campaign', label: 'Campaign', icon: 'zap', cls: 'ev-camp' },
  { key: 'release_milestone', label: 'Release milestone', icon: 'disc', cls: 'ev-relm' },
  { key: 'other', label: 'Other', icon: 'note', cls: 'ev-camp' },
]);
export const MILESTONES = Object.freeze([
  { key: 'out', label: 'Out' },
  { key: 'presave_opens', label: 'Pre-save opens' },
  { key: 'window_opens', label: 'Window opens' },
  { key: 'window_closes', label: 'Window closes' },
  { key: 'other', label: 'Other' },
]);
// The zones the picker offers (the event's own zone is added when missing).
export const ZONES = Object.freeze([
  ['America/Chicago', 'Central'], ['America/New_York', 'Eastern'], ['America/Denver', 'Mountain'],
  ['America/Los_Angeles', 'Pacific'], ['Europe/London', 'London'], ['Europe/Dublin', 'Dublin'],
  ['Europe/Paris', 'Paris'], ['Europe/Berlin', 'Berlin'], ['Europe/Amsterdam', 'Amsterdam'],
  ['Asia/Tokyo', 'Tokyo'], ['Australia/Sydney', 'Sydney'],
]);
export const LISTING_SITES = Object.freeze([
  { site: 'songkick', name: 'Songkick', letter: 'S', host: 'songkick.com' },
  { site: 'bandsintown', name: 'Bandsintown', letter: 'B', host: 'artists.bandsintown.com' },
  { site: 'allevents', name: 'AllEvents', letter: 'A', host: 'allevents.in' },
]);
const SOURCE_NAME = { google: 'Google', email: 'the email', manual: 'the other event' };

// ── days ────────────────────────────────────────────────────────────────────
const _d = (day) => new Date(`${day}T00:00:00Z`);
export const isDay = (s) => DAY_RE.test(String(s || ''));
export function addDays(day, n) { const d = _d(day); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export function daysBetween(a, b) { return Math.round((_d(b) - _d(a)) / MS_DAY); }
export function shortDay(day) { return isDay(day) ? `${MON3[_d(day).getUTCMonth()]} ${_d(day).getUTCDate()}` : ''; }
export function dowShort(day) { return isDay(day) ? DOW3[_d(day).getUTCDay()] : ''; }
export function longDay(day) { return isDay(day) ? `${dowShort(day)}, ${shortDay(day)}, ${day.slice(0, 4)}` : ''; }

/** 'Oct 2 · tomorrow' / 'Sep 30 · yesterday' / 'Sep 26 · 5 days late' / 'Oct 9'. tone: late | soon | ''. */
export function dueVM(due, today, { done = false } = {}) {
  if (!isDay(due)) return { label: 'No date', tone: '' };
  const n = isDay(today) ? daysBetween(today, due) : null;
  let rel = '';
  if (n === 0) rel = 'today';
  else if (n === 1) rel = 'tomorrow';
  else if (n === -1) rel = 'yesterday';
  else if (n != null && n < -1 && !done) rel = `${-n} days late`;
  const tone = done || n == null ? '' : n < 0 ? 'late' : n <= 1 ? 'soon' : '';
  return { label: rel ? `${shortDay(due)} · ${rel}` : shortDay(due), tone };
}

/** 'in 2 days' / 'today' / 'tomorrow' / '3 days ago'. */
export function countdown(day, today) {
  if (!isDay(day) || !isDay(today)) return { label: '', tone: '' };
  const n = daysBetween(today, day);
  // release-18: the words are the one Intl day ladder (fmtDayOffset).
  const label = fmtDayOffset(n) || '';
  if (n === 0 || n === 1) return { label, tone: 'soon' };
  if (n < 0) return { label, tone: 'past' };
  return { label, tone: '' };
}

/** The Central day of an ISO instant ('' when unreadable). */
export function centralDayOf(iso) {
  const ms = Date.parse(String(iso || ''));
  return Number.isNaN(ms) ? '' : wallIn(ms, CENTRAL_TZ).day;
}

// ── zones ───────────────────────────────────────────────────────────────────
const _fmts = new Map();
function _parts(tz, ms) {
  let f = _fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    _fmts.set(tz, f);
  }
  return Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
}
export function validZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { _parts(tz, 0); return true; } catch (_) { return false; }
}
/** Minutes the zone is ahead of UTC at that instant. */
export function offsetMin(tz, ms) {
  const p = _parts(tz, ms);
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}
/** A wall time ('YYYY-MM-DD', 'HH:MM') in a zone -> UTC ms (two passes settle DST edges). */
export function wallToUtcMs(day, time, tz) {
  const m = TIME_RE.exec(String(time || ''));
  if (!isDay(day) || !m) return null;
  const guess = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), Number(m[1]), Number(m[2]));
  let ms = guess - offsetMin(tz, guess) * 60000;
  ms = guess - offsetMin(tz, ms) * 60000;
  return ms;
}
export function clock12(minutes) {
  const h = Math.floor(minutes / 60) % 24;
  const mm = String(minutes % 60).padStart(2, '0');
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
}
/** An instant seen in a zone: { day, time 'HH:MM', minutes, label '9:00 PM' }. */
export function wallIn(ms, tz) {
  const p = _parts(tz, ms);
  const hour = Number(p.hour) % 24;
  const minutes = hour * 60 + Number(p.minute);
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${String(hour).padStart(2, '0')}:${p.minute}`, minutes, label: clock12(minutes) };
}
export function zoneLabel(tz) {
  const z = ZONES.find(([id]) => id === tz);
  if (z) return z[1];
  return String(tz || '').split('/').pop().replace(/_/g, ' ') || 'Central';
}
/** The picker's list: the fixed zones plus the event's own when it is not one of them. */
export function zoneOptions(tz) {
  const list = ZONES.map(([id, label]) => ({ id, label }));
  if (validZone(tz) && !list.some((z) => z.id === tz)) list.push({ id: tz, label: zoneLabel(tz) });
  return list;
}
/** The city part of a city field ("Dublin, Ireland" -> "Dublin"), else the zone's name. */
function _place(city, tz) {
  const c = String(city || '').split(',')[0].trim();
  return c || zoneLabel(tz);
}

/**
 * The Central figure and the dual 24-hour clock. Central is the figure; the
 * local zone is a second track only when it differs. Pure apart from Intl.
 */
export function clockVM({ day, time, tz, city = '', today = null, locked = false } = {}) {
  const zone = validZone(tz) ? tz : CENTRAL_TZ;
  const ms = wallToUtcMs(day, time, zone);
  if (ms == null) return null;
  const c = wallIn(ms, CENTRAL_TZ);
  const l = wallIn(ms, zone);
  const diff = (offsetMin(zone, ms) - offsetMin(CENTRAL_TZ, ms)) / 60;
  const place = _place(city, zone);
  const hours = (n) => `${Number.isInteger(n) ? n : n.toFixed(1)} ${Math.abs(n) === 1 ? 'hour' : 'hours'}`;
  const dir = diff > 0 ? 'ahead' : 'behind';
  const same = zone === CENTRAL_TZ || diff === 0;
  const side = same ? '' : locked ? `${l.label} in ${place} · ${hours(Math.abs(diff))} ${dir}` : `${place} is ${hours(Math.abs(diff))} ${dir}`;
  const pct = (m) => Math.round((m / 1440) * 1000) / 10;
  return {
    central: c.label, centralDay: c.day, local: l.label, localDay: l.day, place, side, same,
    count: countdown(c.day, today),
    tracks: same
      ? [{ label: 'Central', at: pct(c.minutes), value: c.label }]
      : [{ label: 'Central', at: pct(c.minutes), value: c.label }, { label: place, at: pct(l.minutes), value: l.label, local: true }],
  };
}

// ── drafts ──────────────────────────────────────────────────────────────────
const _s = (v) => (typeof v === 'string' ? v : '');
export function typeMeta(key) { return SHEET_TYPES.find((t) => t.key === key) || SHEET_TYPES[5]; }

/** A blank draft for a new event on `day`. */
export function newDraft({ day, accountId = null } = {}) {
  return {
    type: 'show', accountId: accountId || null, billedAs: '', title: '', venue: '', city: '', notes: '',
    day: isDay(day) ? day : null, time: '20:00', tz: CENTRAL_TZ, allDay: false, counts: true,
    milestone: 'out', releaseId: null, contact: null, contactQuery: '', picked: [], listings: {},
  };
}

/** The draft an existing event starts from (its own wall time in its own zone). */
export function draftFromEvent(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const tz = validZone(ev.tz) ? ev.tz : CENTRAL_TZ;
  let day = isDay(ev.localDay) ? ev.localDay : (isDay(ev.centralDay) ? ev.centralDay : null);
  let time = '';
  if (!ev.allDay) {
    const ms = Date.parse(ev.startsAt || '');
    if (!Number.isNaN(ms)) { const w = wallIn(ms, tz); day = w.day; time = w.time; }
  }
  const c = Array.isArray(ev.contacts) ? ev.contacts.find((x) => x && _s(x.name).trim()) || null : null;
  return {
    type: SHEET_TYPES.some((t) => t.key === ev.type) ? ev.type : 'other',
    accountId: ev.accountId || null, billedAs: _s(ev.billedAs), title: _s(ev.title), venue: _s(ev.venue),
    city: _s(ev.city), notes: _s(ev.notes), day, time, tz, allDay: !!ev.allDay,
    counts: ev.layer === 'main', milestone: ev.milestone || 'out', releaseId: ev.releaseId || null,
    contact: c ? { id: c.id, name: c.name, email: _s(c.email), org: _s(c.org) } : null, contactQuery: '',
    picked: [], listings: {},
  };
}

const _nul = (v) => { const t = _s(v).trim(); return t ? t : null; };

/** The events:create / events:update payload. A locked (Google-timed) event never sends time keys. */
export function draftPayload(d, { locked = false } = {}) {
  const p = {
    type: d.type, accountId: d.accountId || null, title: _nul(d.title), notes: _nul(d.notes),
    billedAs: _nul(d.billedAs), layer: d.counts ? 'main' : 'personal',
  };
  if (d.type === 'release_milestone') { p.releaseId = d.releaseId || null; p.milestone = d.milestone || 'out'; p.venue = null; p.city = null; } else { p.venue = _nul(d.venue); p.city = _nul(d.city); }
  if (!locked && isDay(d.day)) {
    if (!d.allDay && TIME_RE.test(String(d.time || ''))) {
      p.allDay = false; p.tz = validZone(d.tz) ? d.tz : CENTRAL_TZ; p.localStart = `${d.day}T${d.time}`;
    } else {
      p.allDay = true; p.startDay = d.day; p.endDay = d.day;
    }
  }
  return p;
}

/** What blocks saving, in words ('' = nothing). */
export function draftProblem(d, { locked = false } = {}) {
  if (!d) return 'Nothing to save.';
  if (!_s(d.title).trim()) return 'Give the event a title.';
  if (!locked && !isDay(d.day)) return 'Pick a date.';
  return '';
}

// ── the sheet ───────────────────────────────────────────────────────────────
function _artist(artists, id) {
  const a = (Array.isArray(artists) ? artists : []).find((x) => x && x.id === id);
  return a ? { id: a.id, name: _s(a.name) || 'Artist' } : null;
}
function _provider(ev) {
  if (!ev) return null;
  const list = Array.isArray(ev.providers) ? ev.providers : [];
  return ev.provider || list[0] || null;
}
/** Locked by the source: a Google row in the group sets date, time, zone and status (MI1). */
export function isLocked(ev) {
  if (!ev) return false;
  return ev.source === 'google' || !!_provider(ev);
}

/** The pending same-show pair this event is in (events:pending-duplicates), or null. */
export function pairFor(pairs, ev) {
  if (!ev || !Array.isArray(pairs)) return null;
  const g = ev.groupId || ev.id;
  const p = pairs.find((x) => x && x.a && x.b && ((x.a.groupId || x.a.id) === g || (x.b.groupId || x.b.id) === g));
  if (!p) return null;
  const mine = (p.a.groupId || p.a.id) === g ? p.a : p.b;
  const other = mine === p.a ? p.b : p.a;
  return { day: p.day, reason: p.reason || '', mine, other };
}

function _sourceChip(v, provider) {
  if (!v) return { title: '', meta: '' };
  if (v.source === 'google') return { title: _s(v.title), meta: provider && provider.calendarName ? `Google · ${provider.calendarName}` : 'Google Calendar', icon: 'calendar', locked: true };
  if (v.source === 'email') return { title: _s(v.title), meta: `Booking email${v.updatedAt ? ` · ${shortDay(String(v.updatedAt).slice(0, 10))}` : ''}`, icon: 'inbox' };
  return { title: _s(v.title), meta: 'Added here', icon: 'pencil' };
}

/**
 * The sheet's view model.
 * es = { mode: 'new'|'existing', data: { event, tasks, templates, pages, pairs, releases }, draft, added, menuOpen }
 */
export function sheetVM(es, { artists = [], today = null, orgName = '' } = {}) {
  const data = (es && es.data) || {};
  const ev = es && es.mode !== 'new' ? data.event || null : null;
  const d = (es && es.draft) || newDraft({ day: today });
  const provider = _provider(ev);
  const locked = isLocked(ev);
  const artist = _artist(artists, d.accountId);
  const type = typeMeta(d.type);
  const isNew = !ev;
  const google = locked && provider ? provider : null;
  // The calendar kind decides the switch on a calendar event (locked); Personal is off and locked.
  const calName = google && google.calendarName ? google.calendarName : '';
  const personalCal = google && google.kind === 'personal';
  const counts = {
    on: personalCal ? false : !!d.counts,
    locked: !!google,
    note: google ? `Set by the ${calName || 'Google'} calendar` : '',
  };
  const clock = clockVM({ day: d.day, time: d.allDay ? '' : d.time, tz: d.tz, city: d.city, today, locked });
  // Subtitle: who · when · where it came from (once).
  const when = d.day ? `${dowShort(d.day)} ${shortDay(d.day)}` : '';
  let from = '';
  if (ev) {
    const members = Array.isArray(ev.members) ? ev.members : [];
    if (google && members.length) from = `Google “${calName || 'Calendar'}” and ${members.some((m) => m.source === 'email') ? 'a booking email' : `${members.length} more`}, merged`;
    else if (google) from = `from Google “${calName || 'Calendar'}”`;
    else if (ev.source === 'email') from = 'from a booking email';
  }
  const subtitle = [artist ? artist.name : (ev ? 'All artists' : ''), ev && google && !from.startsWith('from') ? when : '', from].filter(Boolean).join(' · ');
  // Source lines under editable fields (MI1): "Edited here · Google says “…”".
  const titleNote = google && google.title && google.renamed ? `Edited here · Google says “${google.title}”` : (google && google.rawTitle && google.rawTitle !== d.title ? `Google says “${google.rawTitle}”` : '');
  let notesNote = '';
  if (!google && ev && Array.isArray(ev.mergedNotes) && ev.mergedNotes.length) notesNote = 'The merged copy’s notes stay on it';
  if (google) {
    const others = Array.isArray(ev.mergedNotes) ? ev.mergedNotes.length : 0;
    notesNote = others ? 'Google’s notes · the email’s notes stay on the email copy' : (google.notesEdited ? 'Edited here' : 'From Google · yours to edit');
  }
  const artistNote = google && google.guessed ? 'Filed from the title · change it here' : '';
  const typeNote = google && google.kind ? `From the ${calName || 'Google'} calendar` : '';
  return {
    isNew, locked, mode: isNew ? 'new' : (google ? 'google' : 'app'),
    id: ev ? ev.groupId || ev.id : null,
    heading: isNew ? 'New event' : (_s(d.title) || 'Untitled event'),
    subtitle, artist, type, draft: d, counts, clock,
    dateTile: d.day ? { dow: dowShort(d.day), num: String(Number(d.day.slice(8, 10))), mon: shortDay(d.day).split(' ')[0] } : null,
    allDayLabel: d.allDay ? `${longDay(d.day)} · All day` : '',
    sourceTag: google ? { label: `Google · ${calName || 'Calendar'}`, href: google.htmlLink || '' } : null,
    titleNote, notesNote, artistNote, typeNote,
    billedNote: d.billedAs && artist ? `Counts as ${artist.name.split(' ')[0]}’s ${type.key === 'show' ? 'show' : 'event'}` : '',
    showVenue: d.type !== 'release_milestone',
    showListings: d.type === 'show',
    cancelled: ev ? ev.status === 'cancelled' : false,
    hold: ev ? ev.tentative === true : false,
    orgName,
  };
}

// ── tasks ───────────────────────────────────────────────────────────────────
/** The Tasks block: the event's tasks, then the suggestions (each needs a click). */
export function tasksVM({ tasks = null, templates = null, added = {}, picked = [], type = 'show', hasArtist = true, today = null, isNew = false, hold = false } = {}) {
  const list = (Array.isArray(tasks) ? tasks : []).map((t) => ({
    noteId: String(t.noteId || ''), body: _s(t.body) || 'Task', done: !!t.done, due: t.due || null,
    dueVM: dueVM(t.due, today, { done: !!t.done }), flagged: !!t.flagged,
    ownerLabel: t.assigneeLabel || '',
  }));
  const tpls = Array.isArray(templates) ? templates : [];
  // New events: picked suggestions sit in the list until the event is added.
  if (isNew) {
    for (const id of picked) {
      const t = tpls.find((x) => x.id === id);
      if (t) list.push({ noteId: '', templateId: t.id, body: t.name, done: false, due: t.dueDay || null, dueVM: dueVM(t.dueDay, today), pending: true });
    }
  }
  const scope = type === 'release_milestone' ? 'milestone' : type === 'show' ? 'show' : null;
  const sugg = scope && !hold ? tpls.filter((t) => !t.alreadyOn && !(isDay(t.dueDay) && isDay(today) && t.dueDay < today)).map((t) => {
    const ad = isNew ? picked.includes(t.id) : !!added[t.id];
    return {
      id: String(t.id), name: _s(t.name), dueDay: t.dueDay || null, dueLabel: t.dueDay ? dueVM(t.dueDay, today).label : '',
      offset: t.recurrence && Number.isInteger(t.recurrence.offsetDays) ? offsetWords(t.recurrence.offsetDays, type) : '',
      added: ad,
    };
  }) : [];
  const done = list.filter((t) => t.done).length;
  return {
    list, done, total: list.length,
    head: list.length ? (done ? `${done} of ${list.length} done` : String(list.length)) : '',
    suggestions: sugg,
    suggestTitle: scope === 'milestone' ? 'Suggested for this release' : 'Suggested for shows',
    blocked: !hasArtist ? 'Pick the artist for this event first' : '',
    holdNote: hold ? 'A hold takes tasks once it is confirmed' : '',
  };
}
export function offsetWords(n, type = 'show') {
  const what = type === 'release_milestone' ? 'the release' : 'the show';
  if (n === 0) return `On the day of ${what}`;
  const a = Math.abs(n);
  const span = a % 7 === 0 ? `${a / 7} ${a === 7 ? 'week' : 'weeks'}` : `${a} ${a === 1 ? 'day' : 'days'}`;
  return `${span} ${n < 0 ? 'before' : 'after'} ${what}`;
}

// ── listings ────────────────────────────────────────────────────────────────
/**
 * The listing checklist. pages = calendar:listing-pages ({ pages, billedAs });
 * billed-as names use their mapped artist's pages (Frost and Feathers -> Elias).
 */
export function listingsVM({ ev = null, draft = null, pages = null, artists = [] } = {}) {
  const d = draft || {};
  const map = pages && pages.pages && typeof pages.pages === 'object' ? pages.pages : {};
  const billed = pages && pages.billedAs && typeof pages.billedAs === 'object' ? pages.billedAs : {};
  const billedTo = d.billedAs && Object.hasOwn(billed, d.billedAs) ? billed[d.billedAs] : null;
  const owner = billedTo || d.accountId || null;
  const ownerPages = owner && Object.hasOwn(map, owner) ? map[owner] || {} : {};
  const who = d.billedAs || (_artist(artists, d.accountId) || {}).name || '';
  const done = {};
  for (const l of (ev && Array.isArray(ev.listings) ? ev.listings : [])) if (l && l.site) done[l.site] = l.doneAt || null;
  for (const [k, v] of Object.entries(d.listings || {})) done[k] = v ? (done[k] || 'now') : null;
  const rows = LISTING_SITES.map((s) => {
    const url = typeof ownerPages[s.site] === 'string' && /^https:\/\//.test(ownerPages[s.site]) ? ownerPages[s.site] : '';
    let host = s.host;
    try { if (url) host = new URL(url).hostname.replace(/^www\./, ''); } catch (_) { /* keep */ }
    const at = done[s.site] || null;
    return {
      ...s, url, done: !!at,
      meta: at ? (at === 'now' ? 'Listed today' : `Listed ${shortDay(String(at).slice(0, 10))}`) : (url ? `${who ? `${who} page` : 'Page'} · ${host}` : 'No page set'),
    };
  });
  rows.sort((a, b) => Number(a.done) - Number(b.done));
  const n = rows.filter((r) => r.done).length;
  return { rows, done: n, total: rows.length, anyPage: rows.some((r) => r.url) };
}

// ── ⋯ menu ──────────────────────────────────────────────────────────────────
/** The ⋯ menu: Open in Google Calendar, Hide in the app, Split off (members), Cancel (app rows only). */
export function menuVM(ev) {
  if (!ev) return [];
  const p = _provider(ev);
  const items = [];
  if (p && p.htmlLink) items.push({ action: 'event-open-google', label: 'Open in Google Calendar', meta: 'Change the time or cancel it there', icon: 'external-link', href: p.htmlLink });
  items.push({ action: 'event-hide', label: 'Hide in the app', meta: 'Back any time from Recently deleted', icon: 'trash' });
  const members = Array.isArray(ev.members) ? ev.members : [];
  const byId = Object.fromEntries(members.map((m) => [m.id, m]));
  for (const m of members) {
    const name = m.source === 'email' ? 'the booking email' : `“${_s(m.title) || 'event'}”`;
    const first = m.undoFirst ? byId[m.undoFirst] : null;
    items.push({
      action: 'event-unmerge', id: m.id, label: `Split off ${name}`, icon: 'compare', sep: true,
      meta: m.undoable ? (m.mergedAt ? `Merged ${shortDay(centralDayOf(m.mergedAt))}` : '') : `Split off ${first ? `“${_s(first.title)}”` : 'the later merge'} first`,
      disabled: !m.undoable,
    });
  }
  // Cancel only on rows no Google calendar owns (a Google row is cancelled in Google).
  if (!isLocked(ev)) {
    items.push(ev.status === 'cancelled'
      ? { action: 'event-uncancel', label: 'Not cancelled after all', icon: 'refresh', sep: true }
      : { action: 'event-cancel', label: 'Mark as cancelled', meta: 'Stays on the calendar, struck through', icon: 'x', sep: true });
  }
  return items;
}

// ── duplicate check ─────────────────────────────────────────────────────────
const _timeOf = (v) => (v && v.central && v.central.timeLabel ? String(v.central.timeLabel).replace(/\s[A-Z]{2,4}$/, '') + ' CT' : (v && v.allDay ? 'All day' : ''));

/**
 * The merge sheet. pair = { mine, other } (two views); extras = { files: {a,b}, tasks: {a,b}, contacts: {a,b}, providerName }.
 * The kept row is the Google one (its time is Google's); a choice is offered
 * only where both sides have a value and the values differ.
 */
export function dupeVM(pair, { picks = {}, extras = {}, artists = [], providerName = '' } = {}) {
  if (!pair || !pair.mine || !pair.other) return null;
  const a = pair.mine;
  const b = pair.other;
  const keep = b.source === 'google' && a.source !== 'google' ? b : a;
  const drop = keep === a ? b : a;
  const anyGoogle = keep.source === 'google' || drop.source === 'google';
  const val = (v, f) => _s(v && v[f]).trim();
  const rows = [];
  const pick = (field) => (picks[field] === 'drop' ? 'drop' : 'keep');
  for (const [field, label] of [['title', 'Title'], ['date', 'Date'], ['time', 'Time'], ['venue', 'Venue'], ['city', 'City']]) {
    if (field === 'date') {
      const ka = keep.centralDay;
      const kb = drop.centralDay;
      rows.push({ field, label, kind: 'fixed', value: `${dowShort(ka)} ${shortDay(ka)}`, tag: ka === kb ? 'Same' : `Email says ${dowShort(kb)} ${shortDay(kb)}` });
      continue;
    }
    if (field === 'time') {
      if (anyGoogle) { rows.push({ field, label, kind: 'fixed', value: _timeOf(keep.source === 'google' ? keep : drop), tag: 'From Google', lock: true }); continue; }
      const ta = _timeOf(keep);
      const tb = _timeOf(drop);
      if (ta && tb && ta !== tb) rows.push({ field, label, kind: 'pick', keep: ta, drop: tb, picked: pick(field) });
      else rows.push({ field, label, kind: 'fixed', value: ta || tb, tag: ta === tb ? 'Same' : '' });
      continue;
    }
    const ka = val(keep, field);
    const kb = val(drop, field);
    if (ka && kb && ka !== kb) rows.push({ field, label, kind: 'pick', keep: ka, drop: kb, picked: pick(field) });
    else rows.push({ field, label, kind: 'fixed', value: ka || kb || '—', tag: ka && kb ? 'Same' : (ka ? (keep.source === 'manual' ? 'From this event' : `From ${SOURCE_NAME[keep.source] || 'one side'}`) : (kb ? `From ${SOURCE_NAME[drop.source] || 'one side'}` : '')) });
  }
  const ex = extras || {};
  const combined = [];
  const nk = val(keep, 'notes');
  const nd = val(drop, 'notes');
  if (nk || nd) combined.push({ label: 'Notes', value: nk ? `${keep.source === 'google' ? 'Google’s' : 'These'} notes kept` : 'The email’s notes kept', note: nk && nd && nk !== nd ? 'The other notes stay on the merged copy' : '' });
  const cDrop = ex.contacts && Array.isArray(ex.contacts.drop) ? ex.contacts.drop : [];
  const cKeep = ex.contacts && Array.isArray(ex.contacts.keep) ? ex.contacts.keep : [];
  if (cDrop.length || cKeep.length) combined.push({ label: 'Booked by', value: (cKeep[0] || cDrop[0]).name, note: cKeep.length ? '' : `From ${SOURCE_NAME[drop.source] || 'the other copy'}` });
  const fDrop = ex.files ? ex.files.drop : null;
  if (Number.isInteger(fDrop) && fDrop > 0) combined.push({ label: 'Files', value: `+${fDrop} ${fDrop === 1 ? 'file' : 'files'}`, note: ex.files.names || '' });
  const tDrop = ex.tasks ? ex.tasks.drop : null;
  if (Number.isInteger(tDrop) && tDrop > 0) combined.push({ label: 'Tasks', value: `+${tDrop} ${tDrop === 1 ? 'task' : 'tasks'}`, note: `From ${SOURCE_NAME[drop.source] || 'the other copy'}` });
  // The preview: what the kept event will read.
  const chosen = (field) => { const r = rows.find((x) => x.field === field); return r ? (r.kind === 'pick' ? (r.picked === 'drop' ? r.drop : r.keep) : r.value) : ''; };
  const filesTotal = (Number.isInteger(ex.files && ex.files.keep) ? ex.files.keep : 0) + (Number.isInteger(fDrop) ? fDrop : 0);
  const tasksTotal = (Number.isInteger(ex.tasks && ex.tasks.keep) ? ex.tasks.keep : 0) + (Number.isInteger(tDrop) ? tDrop : 0);
  const contact = (cKeep[0] || cDrop[0] || {}).name || '';
  const city = chosen('city');
  const preview = [
    `${dowShort(keep.centralDay)} ${shortDay(keep.centralDay)}`, chosen('time') || '', city && city !== '—' ? city.split(',')[0] : '', contact,
    ex.files && Number.isInteger(ex.files.keep) && filesTotal ? `${filesTotal} ${filesTotal === 1 ? 'file' : 'files'}` : '',
    ex.tasks && Number.isInteger(ex.tasks.keep) && tasksTotal ? `${tasksTotal} ${tasksTotal === 1 ? 'task' : 'tasks'}` : '',
  ].filter(Boolean).join(' · ');
  const artist = _artist(artists, keep.accountId || drop.accountId);
  return {
    keepId: keep.groupId || keep.id, dropId: drop.groupId || drop.id,
    keepSide: { ..._sourceChip(keep, keep.source === 'google' ? { calendarName: providerName } : null), head: keep.source === 'manual' ? 'This event' : '' },
    dropSide: { ..._sourceChip(drop, drop.source === 'google' ? { calendarName: providerName } : null), head: drop.source === 'manual' ? 'Other event' : '' },
    rows, combined, preview: { title: chosen('title') || keep.title, line: preview, type: typeMeta(keep.type) },
    subtitle: [artist ? artist.name : '', `${dowShort(keep.centralDay)} ${shortDay(keep.centralDay)}`].filter(Boolean).join(' · '),
    picks: Object.fromEntries(rows.filter((r) => r.kind === 'pick' && r.picked === 'drop').map((r) => [r.field, 'drop'])),
    backLabel: _s(a.title) || 'Event',
  };
}

/** The same-show banner on an event in a pending pair (MI: never opens on its own). */
export function bannerVM(pair) {
  if (!pair || !pair.other) return null;
  const o = pair.other;
  const what = o.source === 'email' ? 'a booking email' : o.source === 'google' ? 'a Google event' : 'another event';
  return { title: `Same show as ${what}?`, line: [`“${_s(o.title)}”`, o.venue ? _s(o.venue) : '', shortDay(o.centralDay)].filter(Boolean).join(' · '), icon: o.source === 'email' ? 'inbox' : 'calendar' };
}

// ── around (wide screens) ───────────────────────────────────────────────────
/**
 * The "Around <date>" column: a 15-day strip, the release windows across it,
 * and the list. raw = calendar:load answer for day ±7; built from the same
 * read model as the calendar behind the sheet, so the two always agree.
 */
export function aroundVM(raw, { day, today = null, eventId = null, artists = [] } = {}) {
  if (!isDay(day)) return null;
  const from = addDays(day, -7);
  const to = addDays(day, 7);
  const days = raw && raw.days && typeof raw.days === 'object' ? raw.days : {};
  const cells = [];
  const list = [];
  const seen = new Set();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const evs = (days[d] && Array.isArray(days[d].events) ? days[d].events : []).filter((v) => v && !v.deleted);
    const kinds = [];
    for (const v of evs) {
      const cls = v.calendarLayer === 'shows' ? 'ev-show' : v.calendarLayer === 'press' ? 'ev-press' : v.calendarLayer === 'releases' ? 'ev-relm' : 'ev-camp';
      if (!kinds.includes(cls) && kinds.length < 3) kinds.push(cls);
      const gid = v.groupId || v.id;
      if (seen.has(gid) || v.tentative) continue;
      seen.add(gid);
      const a = _artist(artists, v.accountId);
      list.push({ day: d, dayLabel: `${dowShort(d)} ${Number(d.slice(8, 10))}`, id: gid, title: gid === eventId ? 'This event' : _s(v.title) || 'Event', cls, artist: a, self: gid === eventId });
    }
    const rel = days[d] && Array.isArray(days[d].releases) ? days[d].releases.length : 0;
    if (rel && !kinds.includes('ev-relm')) kinds.push('ev-relm');
    const only = evs.length === 1 ? (evs[0].groupId || evs[0].id) : null;
    cells.push({ day: d, dow: dowShort(d).charAt(0), num: String(Number(d.slice(8, 10))), self: d === day, today: d === today, kinds, open: only && only !== eventId ? only : null });
  }
  const windows = (raw && Array.isArray(raw.windows) ? raw.windows : []).filter((w) => w && w.startDay <= to && w.endDay >= from).slice(0, 3).map((w) => {
    const s = w.startDay < from ? from : w.startDay;
    const e = w.endDay > to ? to : w.endDay;
    return { title: `${_s(w.title)} window`, start: daysBetween(from, s), span: daysBetween(s, e) + 1 };
  });
  return { from, to, label: `Around ${shortDay(day)}`, cells, windows, list: list.slice(0, 12), ahead: isDay(today) && from > today };
}

/** Error codes -> the sheet's words. */
export function errorCopy(r, fallback = 'That did not save.') {
  if (!r || typeof r !== 'object') return fallback;
  const c = r.code;
  if (c === 'E_UNDO_ORDER') return r.undoFirstTitle ? `Undo ${r.undoFirstTitle} first` : (r.error || 'Undo the later merge first');
  if (c === 'E_PROVIDER_STATUS') return r.error || 'Cancel it in Google Calendar.';
  if (c === 'E_PROVIDER_TIME') return r.error || 'Change the time in Google Calendar.';
  if (c === 'E_TASK_REPEATS' || c === 'E_TASK_EXISTS') return r.error || fallback;
  if (c === 'E_NOT_READY') return 'Events are still starting up. Try again in a moment.';
  return typeof r.error === 'string' && r.error ? r.error : fallback;
}

