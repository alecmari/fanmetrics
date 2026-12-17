// components/chart-marker-sources.js — U15 (2026-09-24 optimize-16): the
// PLUG-IN POINT for event-marker feeds that live in other screens.
//
// The first client is the Journal (U10): its adapter exports a
// fetch-notes-by-date-range function. This module does not import it — the
// Journal is built in parallel — it only holds whatever function is INJECTED:
//
//   import { setJournalMarkerSource } from '../../components/chart-marker-sources.js';
//   setJournalMarkerSource((accountId, fromIso, toIso) => loadNotesInRange(...));
//
// The injected function may return notes in any of these shapes (resolved or
// as a Promise); each becomes a `kind: 'note'` event marker:
//   { date | day | createdAt, label | title | text | body, initial? }
// `initial` (one letter or digit) rides along so a marker can print the
// note's monogram beside its first line (§5.11).
// Anything without a readable date is dropped, never guessed.
//
// Charts render synchronously, so the flow is PRIME (async, from a screen's
// load) then PEEK (sync, from the render). `peekJournalMarkers` answers null
// when nothing has been primed for that window — "not read", which a caller
// must never draw as "no notes".
import { isoDay } from './chart-dates.js';
import { dayKey } from '../lib/passport-format.js';
import { loadCalendarMarkers, CALENDAR_MARKER_TYPES } from '../adapters/_shared/calendar-markers.js';

let _journal = null;
const _cache = new Map(); // accountId → { from, to, markers } (the last primed window)

/**
 * A note marker's monogram (DESIGN-1.6 §5.11 "initial plus first line"): one
 * letter or digit as the Journal feed supplies it (screens/journal/adapter.js
 * `journalMarkerNotes`), or none. Anything longer or not a letter/digit is
 * dropped, never invented. 2026-09-25 optimize-16 w1ai-b.
 */
function _initialOf(n) {
  const v = n && n.initial;
  if (typeof v !== 'string') return null;
  const chars = Array.from(v.trim());
  return chars.length === 1 && /[\p{L}\p{N}]/u.test(chars[0]) ? chars[0] : null;
}

function _withInitial(marker, n) {
  const initial = _initialOf(n);
  return initial ? { ...marker, initial } : marker;
}

/** Normalize whatever the Journal returns into event markers. Pure. */
export function notesToMarkers(notes) {
  const list = Array.isArray(notes) ? notes : (notes && Array.isArray(notes.notes) ? notes.notes : []);
  const out = [];
  for (const n of list) {
    if (!n || typeof n !== 'object') continue;
    // The Central calendar day (u10 fix round): an instant such as
    // 2026-09-20T03:00:00Z is Sep 19 in Central, the day the kernel files a
    // reading taken at that instant on, so a note never lands a day off.
    const date = _day(n.date) || _day(n.day) || _day(n.createdAt) || _day(n.created_at);
    if (!date) continue;
    const raw = n.label ?? n.title ?? n.text ?? n.body ?? '';
    const text = String(raw).replace(/\s+/g, ' ').trim();
    out.push(_withInitial({ date, kind: 'note', label: text.length > 90 ? `${text.slice(0, 89)}…` : text }, n));
  }
  return out;
}

/** Inject (or remove, with null) the Journal's fetch-by-range function. */
export function setJournalMarkerSource(fn) {
  _journal = typeof fn === 'function' ? fn : null;
  _cache.clear();
}

/** Is a Journal source plugged in? */
export function hasJournalMarkerSource() {
  return _journal !== null;
}

/**
 * journalMarkers(accountId, fromIso, toIso) → Promise<markers[]>
 * [] when no source is plugged in or the read fails (a failed read is logged
 * as nothing drawn, never as a note that does not exist).
 */
export async function journalMarkers(accountId, fromIso, toIso) {
  if (!_journal || !accountId) return [];
  try {
    return notesToMarkers(await _journal(accountId, isoDay(fromIso), isoDay(toIso)));
  } catch (_) {
    return [];
  }
}

/**
 * primeJournalMarkers(accountId, fromIso, toIso) — fetch and remember one
 * window for this account (call from a screen's load; prime the WIDEST window
 * the screen can show, e.g. the release's lifetime, and every narrower range
 * peeks from it).
 */
export async function primeJournalMarkers(accountId, fromIso, toIso) {
  const markers = await journalMarkers(accountId, fromIso, toIso);
  if (_journal && accountId) {
    _cache.set(accountId, { from: isoDay(fromIso), to: isoDay(toIso), markers });
  }
  return markers;
}

/**
 * peekJournalMarkers(accountId, fromIso?, toIso?) → markers inside the window,
 * or null when no primed window for this account COVERS it (not read ≠ none).
 * An open bound (null) on either side means "as far as was primed".
 */
export function peekJournalMarkers(accountId, fromIso = null, toIso = null) {
  const hit = accountId ? _cache.get(accountId) : null;
  if (!hit) return null;
  const from = isoDay(fromIso);
  const to = isoDay(toIso);
  if (from && hit.from && from < hit.from) return null;
  if (to && hit.to && to > hit.to) return null;
  return hit.markers.filter((m) => (!from || m.date >= from) && (!to || m.date <= to));
}

// ── Calendar events (1.9 Plan D Task 6, P6) ─────────────────────────────────
//
// The same prime/peek pattern as the Journal, fed by
// adapters/_shared/calendar-markers.js. A marker's `date` is main's Central
// `day` copied as is (never re-derived from an instant here), and its label
// is main's, untouched. Markers are readouts: no `action`.
//
//   await primeCalendarMarkers(accountId, from, to)          (in a screen's load)
//   peekCalendarMarkers(accountId, from, to, { types })      (in the render)
//     → markers inside [from, to], or null when no primed window covers it
//       or the prime was not read (not read ≠ none).
//   forgetCalendarMarkers()   (the Calendar group calls it after an event write)
const _calendar = new Map(); // accountId (or '' for all artists) → { from, to, markers | null }
const _calKey = (accountId) => (accountId == null ? '' : String(accountId));

export async function primeCalendarMarkers(accountId, fromIso, toIso) {
  const from = isoDay(fromIso);
  const to = isoDay(toIso);
  const rows = await loadCalendarMarkers({ accountId: accountId == null ? null : accountId, from, to });
  const markers = rows === null ? null : rows
    .filter((r) => (!from || r.day >= from) && (!to || r.day <= to))
    .map((r) => ({ date: r.day, kind: 'calendar', label: r.label, data: { 'event-id': r.eventId }, type: r.type }));
  _calendar.set(_calKey(accountId), { from, to, markers });
}

export function peekCalendarMarkers(accountId, fromIso = null, toIso = null, { types = CALENDAR_MARKER_TYPES } = {}) {
  const hit = _calendar.get(_calKey(accountId));
  if (!hit || hit.markers === null) return null;
  const from = isoDay(fromIso);
  const to = isoDay(toIso);
  if (from && hit.from && from < hit.from) return null;
  if (to && hit.to && to > hit.to) return null;
  const want = new Set(Array.isArray(types) ? types : CALENDAR_MARKER_TYPES);
  return hit.markers
    .filter((m) => want.has(m.type) && (!from || m.date >= from) && (!to || m.date <= to))
    .map(({ date, kind, label, data }) => ({ date, kind, label, data: { ...data } }));
}

export function forgetCalendarMarkers() {
  _calendar.clear();
}

// ── markersFor: ONE marker feed per artist (u10, optimize-16 w0b 2026-09-25) ─
//
// AUDIT-PLAN theme I / gap1-10: every date chart of an artist draws the same
// markers from one merge, so Today, Audience, Music and Reports can never show
// two different histories of the same week. The merge is PURE: a screen's
// adapter loads the feeds it has and passes them in; this function never
// fetches.
//
//   markersFor(artist, feeds, { from, to }) → { markers, unread, dropped }
//
//   artist  { accountId }                      (Journal peek key)
//   feeds   {
//     releases:   [{ date | release_date, title }]
//     pitches:    [{ status, date_resolved | resolvedAt | decidedAt, playlist_name | playlist, track_title | track }]
//                 — ONLY accepted pitches, on the day they were accepted
//                   (their real resolved date). The pitch date is never used,
//                   and a pitch with no readable resolved date is dropped and
//                   counted, never placed on a guessed day.
//     playlists:  [{ first_seen | firstSeen | date, name }]   ("On a playlist": first SEEN, not added)
//     milestones: [{ date | milestone_date, label }]
//     notes:      [{ date | created_at, body | label }] | undefined
//                 — undefined → the primed Journal window (peekJournalMarkers)
//     events:     [marker] | null | undefined   (1.9 Plan D Task 6)
//                 — undefined → the primed calendar window (peekCalendarMarkers);
//                   an array of ready markers is used as given; null is unread
//     trackingStart: 'YYYY-MM-DD' | { date, label }
//   }
//
// A feed passed as null / undefined was NOT READ: it is listed in `unread`,
// because "not read" must never be drawn as "none" (a caller prints "Journal
// notes not loaded" rather than an empty history). `dropped` counts entries
// with no readable date, per feed.
const ACCEPTED = new Set(['accepted', 'approved', 'added', 'placed']);

// "Oct 03, 2025" / "October 3, 2025": a written calendar date, unambiguous
// (month by name, four-digit year). Read as the day it names, no time zone.
const RE_WRITTEN = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/;

/**
 * _day(v) → the `YYYY-MM-DD` Central calendar day of `v`, or null.
 * Dates go through the u06 format kernel (lib/passport-format.js dayKey), so
 * a marker lands on exactly the day the chart kernel files a reading taken
 * at the same instant (both use Central time). Accepted: an ISO day, an ISO
 * timestamp (placed on the Central calendar; UTC midnight is a stored bare
 * day), and a written "Mon DD, YYYY" date. Relative free text ("a year ago")
 * and numeric M/D forms are not dates the chart may place: null, never a
 * guess.
 */
function _day(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return dayKey(s);
  const m = RE_WRITTEN.exec(s);
  if (!m) return null;
  const word = m[1].toLowerCase();
  const mi = _FULL.findIndex((full) => full.startsWith(word));   // "Oct", "Sept", "October"; never "Ju" (3+ letters)
  if (mi < 0) return null;
  const iso = m[3] + '-' + String(mi + 1).padStart(2, '0') + '-' + String(Number(m[2])).padStart(2, '0');
  return dayKey(iso);                                  // the format kernel validates it (Feb 30 → null)
}

const _FULL = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function _short(text, max = 90) {
  const t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function markersFor(artist, feeds = {}, { from = null, to = null } = {}) {
  const f = feeds && typeof feeds === 'object' ? feeds : {};
  const lo = isoDay(from);
  const hi = isoDay(to);
  const inRange = (d) => (!lo || d >= lo) && (!hi || d <= hi);
  const markers = [];
  const unread = [];
  const dropped = {};
  const take = (name, list, map) => {
    if (list === null || list === undefined) { unread.push(name); return; }
    if (!Array.isArray(list)) { unread.push(name); return; }
    dropped[name] = 0;
    for (const item of list) {
      const m = item && typeof item === 'object' ? map(item) : null;
      if (!m) continue;
      if (!m.date) { dropped[name] += 1; continue; }
      if (inRange(m.date)) markers.push(m);
    }
  };
  take('releases', f.releases, (r) => ({
    date: _day(r.date ?? r.release_date ?? r.releaseDate),
    kind: 'release',
    label: _short(r.title ?? r.label ?? ''),
  }));
  take('pitches', f.pitches, (p) => {
    if (!ACCEPTED.has(String(p.status || '').toLowerCase())) return null;
    const name = p.playlist_name ?? p.playlist ?? p.curator_name ?? '';
    const track = p.track_title ?? p.track ?? '';
    return {
      date: _day(p.date_resolved ?? p.resolvedAt ?? p.decidedAt ?? p.accepted_at),
      kind: 'pitch',
      label: _short(track && name ? `${track} · ${name}` : (name || track)),
    };
  });
  take('playlists', f.playlists, (p) => ({
    date: _day(p.first_seen ?? p.firstSeen ?? p.date),
    kind: 'playlist-seen',
    label: _short(p.name ?? p.label ?? ''),
  }));
  take('milestones', f.milestones, (m) => ({
    date: _day(m.date ?? m.milestone_date),
    kind: 'milestone',
    label: _short(m.label ?? m.text ?? ''),
  }));
  if (f.notes === undefined) {
    const peek = artist && artist.accountId ? peekJournalMarkers(artist.accountId, lo, hi) : null;
    if (peek === null) unread.push('notes');
    else markers.push(...peek.filter((m) => inRange(m.date)));
  } else {
    take('notes', f.notes, (n) => _withInitial({
      date: _day(n.date ?? n.day ?? n.created_at ?? n.createdAt),
      kind: 'note',
      label: _short(n.label ?? n.title ?? n.body ?? n.text ?? ''),
    }, n));
  }
  if (f.events === undefined) {
    const peek = artist && artist.accountId ? peekCalendarMarkers(artist.accountId, lo, hi) : null;
    if (peek === null) unread.push('events');
    else markers.push(...peek.filter((m) => inRange(m.date)));
  } else if (Array.isArray(f.events)) {
    for (const m of f.events) {
      if (m && typeof m === 'object' && typeof m.date === 'string' && inRange(m.date)) markers.push(m);
    }
  } else {
    unread.push('events');
  }
  if (f.trackingStart !== undefined && f.trackingStart !== null) {
    const t = typeof f.trackingStart === 'object' ? f.trackingStart : { date: f.trackingStart };
    const d = _day(t.date);
    if (d && inRange(d)) markers.push({ date: d, kind: 'tracking', label: _short(t.label ?? '') });
  } else {
    unread.push('trackingStart');
  }
  // Same day, same kind, same label: one marker (a pitch logged twice).
  const seen = new Set();
  const unique = [];
  for (const m of markers.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const key = `${m.date}|${m.kind}|${m.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(m);
  }
  return { markers: unique, unread, dropped };
}
