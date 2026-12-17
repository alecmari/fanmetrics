// components/kit/banner.js — K19, the banner and the date block (1.9 Plan B,
// Task 18; mockups/1.9/design-direction.html `.banner` (:344, used at :558
// and :674) and `.date` (:240-242, used at :519-521)).
//
//   banner({ tone, text, action, icon, live }) -> string
//   dateBlock(date, { top }) -> string
//
// THE BANNER is one line across the top of a region: an icon, the words, and
// at most one kit button(). `tone` is 'info' | 'needs-you' | 'broken' | 'done'
// (BANNER_TONES). Each tone has its own icon SHAPE (drawn here on the 16 grid
// at stroke 1.6: info a circle with an i, needs-you a triangle with a mark,
// broken an octagon with a cross, done a circle with a tick) and a spoken tone
// word (BANNER_WORDS, visually hidden), so the tone never rests on colour.
// Each tone sits on its own tint with that tint's ink; only `broken` uses the
// red tokens. `icon` replaces the tone's icon with the caller's markup — it is
// TRUSTED HTML and passes through unescaped (an avatar disc, say, as in the
// mockup's "You are capturing Juniper Vale"). `text` is escaped. `action` is
// { label, action, dataAttrs } or null; an array throws.
//
// Roles (ruling R119): by default the banner has no role and no aria-label.
// It is not a landmark; its hidden tone word and its text already speak, and
// it does not announce itself on every render. With `live: true`, `broken`
// and `needs-you` are role="alert" and `info` and `done` role="status".
//
// THE DATE BLOCK is the mockup's small square: the month (or, with
// { top: 'weekday' }, the weekday) in mono, in the case the mockup draws
// ("Nov", "Mon", never caps), over the day number in tabular figures. It is a
// <time datetime="YYYY-MM-DD"> whose spoken text is the full date ("Nov 16,
// 2026"; "Mon, Nov 16, 2026" with the weekday); the two drawn lines are hidden
// from the reader. `date` is a Date, an ISO day or timestamp, or epoch ms,
// read through lib/passport-format.js (Central days, as everywhere). An
// unreadable date draws the gap mark in the same square, never "Invalid Date".
//
// Pure kit module: imports only from components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';
import { button } from './button.js';
import { gapMark } from './roll.js';
import { MONTHS, dayKey, fmtDay, parseWhen } from '../../lib/passport-format.js';

export const BANNER_TONES = Object.freeze(['info', 'needs-you', 'broken', 'done']);
export const BANNER_WORDS = Object.freeze({ info: 'Note', 'needs-you': 'Needs you', broken: 'Broken', done: 'Done' });

const ROOT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';
const PATHS = Object.freeze({
  info: '<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v4"/><path d="M8 4.75h.01"/>',
  'needs-you': '<path d="M8 2.25 14.25 13.25H1.75z"/><path d="M8 6.5v3"/><path d="M8 11.25h.01"/>',
  broken: '<path d="M5.4 1.75h5.2l3.65 3.65v5.2l-3.65 3.65H5.4L1.75 10.6V5.4z"/><path d="M6 6l4 4"/><path d="M10 6l-4 4"/>',
  done: '<circle cx="8" cy="8" r="6.25"/><path d="M5.25 8.25l1.9 1.9 3.6-4.15"/>',
});
const toneIcon = (tone) => ROOT + PATHS[tone] + '</svg>';

/** banner({ tone, text, action, icon, live }) -> string. See the header. */
export function banner({ tone = 'info', text, action, icon, live } = {}) {
  if (!BANNER_TONES.includes(tone)) throw new Error(`banner: unknown tone "${tone}" (one of ${BANNER_TONES.join(', ')})`);
  const words = text === null || text === undefined ? '' : String(text).trim();
  if (!words) throw new Error('banner: text is required');
  if (Array.isArray(action)) throw new Error('banner: one action at most');
  const word = BANNER_WORDS[tone];
  let role = '';
  if (live) role = tone === 'broken' || tone === 'needs-you' ? ' role="alert"' : ' role="status"';
  const glyph = icon != null && String(icon).trim() ? String(icon) : toneIcon(tone);
  const act = action && typeof action === 'object'
    ? `<span class="kit-banner__act">${button({ label: action.label, action: action.action, dataAttrs: action.dataAttrs, kind: 'plain', size: 'sm' })}</span>`
    : '';
  return `<div class="kit-banner kit-banner--${tone}"${role}>`
    + `<span class="kit-banner__icon" aria-hidden="true">${glyph}</span>`
    + `<span class="kit-banner__text"><span class="kit-vh">${escapeHtml(word)}: </span>${escapeHtml(words)}</span>`
    + act
    + '</div>';
}

const WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

/** dateBlock(date, { top }) -> string; top 'month' (default) or 'weekday'. See the header. */
export function dateBlock(date, { top = 'month' } = {}) {
  let w = null;
  try { w = parseWhen(date); } catch (_) { w = null; }
  if (!w) return `<span class="kit-date kit-date--gap">${gapMark({ label: 'No date' })}</span>`;
  const weekday = WEEKDAYS[new Date(Date.UTC(w.y, w.m - 1, w.d)).getUTCDay()];
  const full = fmtDay(date, { year: 'always' });
  const spoken = top === 'weekday' ? `${weekday}, ${full}` : full;
  const small = top === 'weekday' ? weekday : MONTHS[w.m - 1];
  return `<time class="kit-date" datetime="${escapeHtml(dayKey(date))}">`
    + `<span class="kit-date__top" aria-hidden="true">${escapeHtml(small)}</span>`
    + `<span class="kit-date__day" aria-hidden="true">${w.d}</span>`
    + `<span class="kit-vh">${escapeHtml(spoken)}</span></time>`;
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze(['info', 'needs-you', 'broken', 'done', 'action-focus', 'date-rest', 'date-weekday', 'date-unreadable']);

const spec = (state, label, html) => Object.freeze({ state, label, html });
// The kit button's focus look, forced for the page (the class the live
// :focus-visible matches in 13-kit-button.css).
const focused = (html) => html.replace('class="kit-btn ', 'class="kit-btn is-focus ');
const REVIEW = { label: 'Review', action: 'kit-review' };
const dates = (...html) => `<div class="kit-date-row">${html.join('')}</div>`;

export const SPECIMENS = Object.freeze([
  spec('info', 'Info: a circle with an i, on the accent tint', banner({ tone: 'info', text: 'You are capturing Juniper Vale' })),
  spec('needs-you', 'Needs you: a triangle, on amber, with one action', banner({ tone: 'needs-you', text: 'Two team updates are held for a look.', action: REVIEW })),
  spec('broken', 'Broken: an octagon with a cross, the only red', banner({ tone: 'broken', text: 'Team sync stopped. Nothing is being sent.' })),
  spec('done', 'Done: a circle with a tick, on green', banner({ tone: 'done', text: 'All 19 accounts captured.' })),
  spec('action-focus', 'The button with keyboard focus', focused(banner({ tone: 'needs-you', text: 'Two team updates are held for a look.', action: REVIEW }))),
  spec('date-rest', 'Month over the day', dates(dateBlock('2026-11-13'), dateBlock('2026-11-16'), dateBlock('2026-12-01'))),
  spec('date-weekday', 'Weekday over the day', dates(dateBlock('2026-11-13', { top: 'weekday' }), dateBlock('2026-11-16', { top: 'weekday' }), dateBlock('2026-11-19', { top: 'weekday' }))),
  spec('date-unreadable', 'An unreadable date is a gap, never "Invalid Date"', dates(dateBlock('not a date'))),
]);
