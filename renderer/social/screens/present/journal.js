// screens/present/journal.js — journal notes on Present (DESIGN-1.6 §5.7).
//
// 2026-09-25 optimize-16 w2b2 (u28 fix round). Two uses of the owner's own
// dated journal notes, both display-only (nothing here writes a note):
//
//   REHEARSE — "Notes are auto-seeded from the ReportDocument … with journal
//     notes on top": the notes pane lists the dated notes that fall inside the
//     slide's own dates above the seeded notes.
//   THE STAGE — "Pinned journal notes on stage are opt-in per note: at most
//     one marker per chart, first line ≤40 characters, an initial, --pr-ink-2
//     text with a hairline leader, never on the value axis." The opt-in is
//     made in Rehearse, per slide, and remembered on this Mac (a per-viewer
//     convenience in localStorage; a blocked store means no marker is drawn).
//
// The notes come from the Journal's own marker feed
// (screens/journal/adapter.js loadJournalMarkerFeed: date-scoped notes, their
// first line and initial). A feed that could not be read is `read:false` and
// Rehearse says so, never "no notes".

import { loadJournalMarkerFeed } from '../journal/adapter.js';
import { fmtDay } from '../../lib/passport-format.js';

export const STAGE_LABEL_MAX = 40;
const PINS_KEY = 'sa_present_stage_notes:v1';
const CHART_KINDS = Object.freeze(['trend', 'followers']);

function _day(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : null;
}

function _addDays(day, n) {
  const t = Date.parse(day + 'T12:00:00Z');
  return Number.isFinite(t) ? new Date(t + n * 86400000).toISOString().slice(0, 10) : null;
}

/** stageLabel(text) → the first line cut to 40 characters (with an ellipsis). */
export function stageLabel(text) {
  const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
  return chars.length > STAGE_LABEL_MAX ? chars.slice(0, STAGE_LABEL_MAX - 1).join('') + '…' : chars.join('');
}

/** slideRange(slide, deck) → { from, to } — the dates a slide shows. */
export function slideRange(slide, deck) {
  const wk = deck && deck.week ? { from: _day(deck.week.from), to: _day(deck.week.to) } : null;
  const pts = slide && slide.kind === 'trend' ? slide.points
    : (slide && slide.kind === 'followers' && slide.hero ? slide.hero.points : null);
  if (Array.isArray(pts) && pts.length) {
    const days = pts.map((p) => _day(p && p.date)).filter(Boolean).sort();
    if (days.length) return { from: days[0], to: days[days.length - 1] };
  }
  return wk && wk.from && wk.to ? wk : null;
}

/** deckRange(deck) → the widest range any slide of the deck shows. */
export function deckRange(deck) {
  const ranges = (deck && Array.isArray(deck.slides) ? deck.slides : []).map((s) => slideRange(s, deck)).filter(Boolean);
  if (!ranges.length) return null;
  const from = ranges.map((r) => r.from).sort()[0];
  const to = ranges.map((r) => r.to).sort().slice(-1)[0];
  return { from, to };
}

/** hasChart(slide) → can this slide carry a pinned note marker? */
export function hasChart(slide) {
  return !!(slide && CHART_KINDS.includes(slide.kind));
}

/**
 * loadDeckJournal(accountId, deck) → Promise<{ read, notes }>. Never throws.
 * notes: [{ noteId, date, label, initial }] ascending by date.
 */
export async function loadDeckJournal(accountId, deck, loader = loadJournalMarkerFeed) {
  const r = deckRange(deck);
  if (!accountId || !r) return { read: false, notes: [] };
  try {
    const res = await loader(accountId, { from: _addDays(r.from, 0), to: r.to });
    if (!res || res.read !== true) return { read: false, notes: [] };
    return { read: true, notes: Array.isArray(res.notes) ? res.notes : [] };
  } catch (_) {
    return { read: false, notes: [] };
  }
}

/** notesInRange(journal, range) → the journal notes dated inside the range. */
export function notesInRange(journal, range) {
  if (!journal || journal.read !== true || !range) return [];
  return journal.notes.filter((n) => n && n.date && n.date >= range.from && n.date <= range.to)
    .map((n) => ({ ...n, dayText: fmtDay(n.date) }));
}

// ── the opt-in (one note per chart) ─────────────────────────────────────────

export function pinScope(artistId, slideKey) {
  return String(artistId || '') + '|' + String(slideKey || '');
}

export function loadPins(env = (typeof window !== 'undefined' ? window : null)) {
  try {
    const raw = env && env.localStorage ? env.localStorage.getItem(PINS_KEY) : null;
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) {
    return {};
  }
}

export function savePins(pins, env = (typeof window !== 'undefined' ? window : null)) {
  try {
    if (!env || !env.localStorage) return false;
    env.localStorage.setItem(PINS_KEY, JSON.stringify(pins || {}));
    return true;
  } catch (_) {
    return false;
  }
}

/** togglePin(pins, scope, noteId) → a NEW map: pins that note, or unpins it. */
export function togglePin(pins, scope, noteId) {
  const next = { ...(pins || {}) };
  if (!noteId || next[scope] === noteId) delete next[scope];
  else next[scope] = String(noteId);
  return next;
}

/**
 * markerFor(slide, deck, journal, pinnedId) → { date, initial, label } | null.
 * Only a chart slide, only a pinned note that still exists in the feed and is
 * dated inside the chart's own span.
 */
export function markerFor(slide, deck, journal, pinnedId) {
  if (!pinnedId || !hasChart(slide)) return null;
  const n = notesInRange(journal, slideRange(slide, deck)).find((x) => String(x.noteId) === String(pinnedId));
  if (!n) return null;
  return { date: n.date, dayText: n.dayText, initial: n.initial || '', label: stageLabel(n.label), noteId: n.noteId };
}
