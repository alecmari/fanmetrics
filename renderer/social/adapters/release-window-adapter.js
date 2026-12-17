// adapters/release-window-adapter.js — the release window, renderer side
// (DESIGN-1.6 decision 19; unit 1.5, optimize-16 w1e 2026-09-25).
//
// A release window is the owner's own stated period for a release push: a
// first and a last day and an optional hashtag, stored per release in the
// database (migration 059, window.api.v2.releaseWindows.*). It replaces
// Campaign mode as a per-release object and ends itself: its state (upcoming
// / running / ended) is derived by the read model at read time.
//
// This adapter shapes the IPC answers into what components/release-window.js
// prints. Nothing here saves on the owner's behalf: the "first 28 days"
// suggestion is only ever used to PREFILL the editor, and the legacy Campaign
// mode lens is only ever OFFERED as "Convert to release window" — the
// campaign's own localStorage keys are read, never changed (storage moves are
// owner item D6).
//
// Every IPC call is try/caught and returns a typed status; nothing throws.

import { loadCampaignLens } from './campaign-lens.js';
import { fmtDay, fmtWindow } from '../lib/passport-format.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function _api() {
  return (typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.releaseWindows) || null;
}

/**
 * fmtSpan(from, to, opts) → fmtWindow, but a span that crosses a year names
 * BOTH years ("Apr 11, 2025 – Apr 20, 2026"). The house format drops the
 * current year from the end ("Apr 11, 2025 – Apr 20"), which reads as the
 * start's year in a sentence like "Hide … on charts" (fix round 2026-09-25
 * optimize-16 w1e). Same-year spans are unchanged.
 */
export function fmtSpan(from, to, opts = {}) {
  const a = String(from || '').slice(0, 4);
  const b = String(to || '').slice(0, 4);
  return fmtWindow(from, to, a && b && a !== b ? { ...opts, year: 'always' } : opts);
}

function _addDays(day, n) {
  const t = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t + n * 86400000).toISOString().slice(0, 10);
}

function _span(a, b) {
  const x = Date.parse(`${a}T00:00:00Z`);
  const y = Date.parse(`${b}T00:00:00Z`);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / 86400000) + 1 : null;
}

/**
 * legacyCampaignFor(releaseId, artistId, lens?) → { startDay, endDay, days, hashtag } | null.
 * The Campaign mode lens that ran for THIS release and artist, as a window
 * the owner may choose to convert. Never written anywhere by this function.
 */
export function legacyCampaignFor(releaseId, artistId, lens = undefined) {
  const l = lens === undefined ? loadCampaignLens() : lens;
  if (!l || !releaseId || String(l.releaseId) !== String(releaseId)) return null;
  if (l.artistId && artistId && String(l.artistId) !== String(artistId)) return null;
  if (!DAY_RE.test(String(l.startDate || '')) || !(Number(l.lengthDays) > 0)) return null;
  const endDay = _addDays(l.startDate, Number(l.lengthDays) - 1);
  if (!endDay) return null;
  return { startDay: l.startDate, endDay, days: Number(l.lengthDays), hashtag: l.marker ? String(l.marker) : null };
}

/**
 * loadReleaseWindowVM(accountId, releaseId) → {
 *   status: 'ready' | 'unavailable' | 'error',
 *   release, window, trackingBegan, beforeTracking, suggestion, today, legacy
 * }
 */
export async function loadReleaseWindowVM(accountId, releaseId) {
  const api = _api();
  if (!accountId || !releaseId || !api || typeof api.get !== 'function') return { status: 'error' };
  try {
    const res = await api.get(accountId, releaseId);
    if (!res || res.error || !res.ok) return { status: 'error', error: res && res.error ? String(res.error) : null };
    const legacy = res.window ? null : legacyCampaignFor(releaseId, accountId);
    return {
      status: res.available ? 'ready' : 'unavailable',
      release: res.release || null,
      window: res.window || null,
      trackingBegan: res.trackingBegan || null,
      beforeTracking: res.beforeTracking === true,
      suggestion: res.suggestion || null,
      today: res.today || null,
      legacy,
    };
  } catch (_) {
    return { status: 'error' };
  }
}

/** listReleaseWindows(accountId) → { status, windows[] }. */
export async function listReleaseWindows(accountId) {
  const api = _api();
  if (!accountId || !api || typeof api.list !== 'function') return { status: 'error', windows: [] };
  try {
    const res = await api.list(accountId);
    if (!res || res.error || !res.ok) return { status: 'error', windows: [] };
    return { status: res.available ? 'ready' : 'unavailable', windows: Array.isArray(res.windows) ? res.windows : [], today: res.today || null };
  } catch (_) {
    return { status: 'error', windows: [] };
  }
}

/**
 * validateWindowDraft(draft) → { ok: true, value } | { ok: false, error }.
 * The renderer's own check before the IPC (main re-validates everything).
 */
export function validateWindowDraft(draft) {
  const d = draft || {};
  const startDay = String(d.startDay || '').trim();
  const endDay = String(d.endDay || '').trim();
  if (!DAY_RE.test(startDay)) return { ok: false, error: 'Pick the first day.' };
  if (!DAY_RE.test(endDay)) return { ok: false, error: 'Pick the last day.' };
  const n = _span(startDay, endDay);
  if (n === null) return { ok: false, error: 'Those days are not real calendar days.' };
  if (n < 1) return { ok: false, error: 'The last day is before the first day.' };
  if (n > 366) return { ok: false, error: 'A release window can be at most 366 days.' };
  const tag = String(d.hashtag || '').trim();
  if (tag && !/^#?[\p{L}\p{N}_]{1,100}$/u.test(tag)) return { ok: false, error: 'Use one hashtag: letters, numbers and underscores only.' };
  return { ok: true, value: { startDay, endDay, hashtag: tag ? (tag.startsWith('#') ? tag : `#${tag}`) : null, days: n } };
}

/** saveReleaseWindow(accountId, { releaseRef, startDay, endDay, hashtag, source }) → { ok, window } | { ok:false, error }. */
export async function saveReleaseWindow(accountId, input) {
  const api = _api();
  if (!api || typeof api.set !== 'function') return { ok: false, error: 'Release windows are not available here.' };
  const payload = {
    releaseRef: String(input.releaseRef || ''),
    startDay: input.startDay,
    endDay: input.endDay,
    hashtag: input.hashtag || null,
    source: input.source === 'converted-campaign' ? 'converted-campaign' : 'owner',
  };
  try {
    const res = await api.set(accountId, payload);
    if (!res || res.error || !res.ok) return { ok: false, error: (res && res.error) || 'Couldn’t save the release window.' };
    return { ok: true, window: res.window || null };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Couldn’t save the release window.' };
  }
}

/** clearReleaseWindowFor(accountId, releaseRef) → { ok } | { ok:false, error }. */
export async function clearReleaseWindowFor(accountId, releaseRef) {
  const api = _api();
  if (!api || typeof api.clear !== 'function') return { ok: false, error: 'Release windows are not available here.' };
  try {
    const res = await api.clear(accountId, releaseRef);
    if (!res || res.error || !res.ok) return { ok: false, error: (res && res.error) || 'Couldn’t clear the release window.' };
    return { ok: true, cleared: res.cleared || 0 };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Couldn’t clear the release window.' };
  }
}

/**
 * windowWords(w) → { status, span } — the plain sentences for a window.
 *   running:  "Day 12 of 28", "May 8 – Jun 4"
 *   upcoming: "Starts in 5 days", …
 *   ended:    "Ended Jun 4", …
 */
export function windowWords(w, { now = null } = {}) {
  if (!w) return { status: '', span: '' };
  const o = now ? { now } : {};
  const span = fmtSpan(w.startDay, w.endDay, o);
  if (w.state === 'running') return { status: `Day ${w.dayN} of ${w.days}`, span, ends: `Ends on its own after ${fmtDay(w.endDay, o)}.` };
  if (w.state === 'upcoming') {
    return { status: w.startsInDays === 1 ? 'Starts tomorrow' : `Starts in ${w.startsInDays} days`, span, ends: `${w.days} days, ending on their own.` };
  }
  if (w.state === 'ended') return { status: `Ended ${fmtDay(w.endDay, o)}`, span, ends: `${w.days} days.` };
  return { status: '', span, ends: '' };
}

/**
 * recapSeed() → the Reports state patch for the "Release recap" preset.
 * The report keeps its own period control; the recap names the window in
 * its hand-off toast rather than pretending the period matches it.
 */
export const RECAP_PRESET_ID = 'release';
