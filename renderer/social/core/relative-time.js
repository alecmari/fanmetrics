// core/relative-time.js — the ONE live relative-time clock (release-18, shell
// unit; Apple research guide "Format numbers and dates for the user's region").
//
// A relative age ("Oct 25 · 3 hours ago") is true only at the moment it was
// rendered. Instead of every screen running its own timer, a surface marks the
// age with `liveTimeHtml(iso)`:
//
//   <time datetime="…" data-relative-time="…" data-rt="age" title="Oct 25, 4:01 PM">Oct 25 · 3 hours ago</time>
//
// and ONE 60-second ticker (`initRelativeTimeTicker`, started once at boot)
// re-words every [data-relative-time] element in the document. The absolute
// moment always rides in `title`. The words come from the format kernel
// (lib/passport-format.js fmtAge / fmtRelative — Intl.RelativeTimeFormat), so
// the live text and a fresh render can never disagree.
//
// The ticker only rewrites text it owns; it reads nothing over IPC, starts no
// capture and never re-renders a screen. It skips ticks while the window is
// hidden and catches up the moment it is shown.
//
// `initFormatLocale()` hands the browser's language (Electron's
// app.getLocale) to the kernel once at boot; anything unusable stays en-US.

import { fmtAge, fmtRelative, fmtMoment, parseWhen, setFormatLocale, JUST_NOW } from '../lib/passport-format.js';

export const RELATIVE_TIME_ATTR = 'data-relative-time';
export const RELATIVE_TIME_SELECTOR = '[data-relative-time]';
export const TICK_MS = 60_000;

/** The two wordings a live time can carry. */
export const RT_KINDS = Object.freeze(['age', 'words']);

function _kind(k) {
  return k === 'words' ? 'words' : 'age';
}

function _attr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * relativeTimeText(iso, kind, nowMs) → the visible words.
 *   'age'   → "Oct 25 · 3 hours ago" (the date, then the age; the date alone
 *             past 60 days) — the house pairing.
 *   'words' → "3 hours ago" (no stop; "just now" for a future instant).
 * null when the instant is unreadable.
 */
export function relativeTimeText(iso, kind = 'age', nowMs = Date.now()) {
  if (!parseWhen(iso)) return null;
  if (_kind(kind) === 'words') return fmtRelative(iso, { now: nowMs, maxDays: Infinity }) || JUST_NOW;
  return fmtAge(iso, { now: nowMs });
}

/** absoluteTimeTitle(iso) → "Oct 25, 4:01 PM CT" (the moment, for `title`). */
export function absoluteTimeTitle(iso) {
  if (!parseWhen(iso)) return '';
  return fmtMoment(iso, { zone: true, absent: '' });
}

/**
 * liveTimeHtml(iso, { kind, absent, nowMs }) → an escaped <time> the ticker
 * keeps current, or the escaped `absent` text when the instant is unreadable.
 */
export function liveTimeHtml(iso, { kind = 'age', absent = '—', nowMs = Date.now() } = {}) {
  const text = iso ? relativeTimeText(iso, kind, nowMs) : null;
  if (!text) return _attr(absent);
  const v = _attr(String(iso));
  return `<time datetime="${v}" ${RELATIVE_TIME_ATTR}="${v}" data-rt="${_kind(kind)}" title="${_attr(absoluteTimeTitle(iso))}">${_attr(text)}</time>`;
}

/**
 * refreshRelativeTimes(root, nowMs) → how many elements changed. Rewrites
 * each marked element's text when its words moved on, and fills a missing
 * title with the absolute moment.
 */
export function refreshRelativeTimes(root, nowMs = Date.now()) {
  if (!root || typeof root.querySelectorAll !== 'function') return 0;
  let changed = 0;
  let nodes;
  try { nodes = root.querySelectorAll(RELATIVE_TIME_SELECTOR); } catch (_) { return 0; }
  for (const el of nodes) {
    const iso = el.getAttribute(RELATIVE_TIME_ATTR);
    const text = relativeTimeText(iso, el.getAttribute('data-rt'), nowMs);
    if (!text) continue;
    if (el.textContent !== text) { el.textContent = text; changed += 1; }
    if (!el.getAttribute('title')) {
      const t = absoluteTimeTitle(iso);
      if (t) el.setAttribute('title', t);
    }
  }
  return changed;
}

let _ticker = null;

/**
 * initRelativeTimeTicker({ doc, timers, now, intervalMs }) → stop(). One
 * instance per page: a second call returns the running ticker's stop.
 */
export function initRelativeTimeTicker({
  doc = (typeof document !== 'undefined' ? document : null),
  timers = { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (id) => clearInterval(id) },
  now = () => Date.now(),
  intervalMs = TICK_MS,
} = {}) {
  if (_ticker) return _ticker.stop;
  if (!doc) return () => {};
  const tick = () => {
    if (doc.visibilityState === 'hidden') return;
    refreshRelativeTimes(doc, now());
  };
  const onVisible = () => { if (doc.visibilityState !== 'hidden') tick(); };
  const id = timers.setInterval(tick, intervalMs);
  if (typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', onVisible);
  const stop = () => {
    if (!_ticker) return;
    try { timers.clearInterval(id); } catch (_) { /* */ }
    if (typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisible);
    _ticker = null;
  };
  _ticker = { stop, tick };
  return stop;
}

/**
 * initFormatLocale(nav) → the locale now in force. navigator.language (which
 * Electron sets from app.getLocale), else the first preferred language;
 * en-US when there is none or it is unusable.
 */
export function initFormatLocale(nav = (typeof navigator !== 'undefined' ? navigator : null)) {
  let tag = null;
  try {
    tag = (nav && nav.language) || (nav && Array.isArray(nav.languages) && nav.languages[0]) || null;
  } catch (_) { tag = null; }
  return setFormatLocale(tag);
}
