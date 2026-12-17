// adapters/_shared/freshness-foot.js — release-18 insights (2026-10-26).
//
// "UPDATED 5 MIN AGO", AND KEEPING THE LAST NUMBERS DURING A REFRESH.
//
// Apple's widget guidance (owner research guide, "Do these first"): show when
// the data was last updated, and never hide stale data behind placeholders. A
// card that has shown numbers once keeps showing them while a sync or refresh
// runs, with a quiet stale marker; skeletons are only for a card that has
// never loaded anything.
//
//   updatedAgo(input, { now })   → "Updated 5 min ago" · "Updated today" ·
//                                  "Updated yesterday" · "Updated 3 days ago" ·
//                                  "Updated Sep 21" (past 60 days) · '' (absent)
//   cardFreshState({ hasValue, refreshing }) → 'skeleton' | 'stale' | 'fresh'
//
// The relative words are the format kernel's ONE age ladder (fmtAgeWords), so
// this footer can never disagree with an age printed elsewhere. A bare day
// ('2026-10-20') reads in days ("today", "2 days ago"); an instant reads in
// minutes and hours. Pure; `now` is injectable (the kernel's own default is
// used when it is not given).

import { fmtAgeWords, fmtDay, fmtMoment, parseWhen } from '../../lib/passport-format.js';

/** updatedAgo(input, { now }) → the footer sentence, or '' when there is no time. */
export function updatedAgo(input, { now = null } = {}) {
  if (input == null || input === '') return '';
  const opts = now == null ? {} : { now };
  if (!parseWhen(input, opts)) return '';
  const words = fmtAgeWords(input, opts);
  if (words) return `Updated ${words}`;
  const day = fmtDay(input, opts);
  return day ? `Updated ${day}` : '';
}

/** updatedTitle(input) → the exact time for a tooltip ("Oct 20, 9:41 AM"), or ''. */
export function updatedTitle(input) {
  if (input == null || input === '' || !parseWhen(input)) return '';
  const s = String(input);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? fmtDay(s) : fmtMoment(s);
}

/**
 * cardFreshState({ hasValue, refreshing }) → what a card draws.
 *   'skeleton'  nothing has ever loaded — the only case for a placeholder
 *   'stale'     a refresh is running and the last values are still drawn
 *   'fresh'     the values on screen are the latest read
 */
export function cardFreshState({ hasValue = false, refreshing = false } = {}) {
  if (!hasValue) return 'skeleton';
  return refreshing ? 'stale' : 'fresh';
}

/** The stale marker's words (one place, so every card says the same thing). */
export const STALE_LABEL = 'Refreshing — showing the last numbers';
