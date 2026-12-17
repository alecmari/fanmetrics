// components/updated-line.js — release-18 insights (fix round 1, 2026-10-26).
//
// "Updated 2 days ago" for a surface outside the Today board: one quiet meta
// line under a section or card that shows captured or synced numbers (Explore >
// Audience sections, the release page's momentum card, the Content post page).
// The words are adapters/_shared/freshness-foot.js `updatedAgo` — the format
// kernel's one age ladder — so this line can never disagree with Today's foot.
//
// The exact time is carried on a <time> element (datetime + title), so it is
// machine-readable and shows on hover; the relative words are the visible text.
// No time → '' (never "Updated —").

import { escapeHtml } from '../lib.js';
import { updatedAgo, updatedTitle } from '../adapters/_shared/freshness-foot.js';

const e = escapeHtml;

/**
 * updatedLineHTML(input, { now, cls }) → `<p class="ins-updated-line …">`, or ''.
 *   input  the newest capture/sync: an instant ('2026-10-24T09:41:00Z') or a
 *          day ('2026-10-24')
 *   now    the test seam; the kernel's clock by default
 *   cls    an extra class for the host's own placement
 */
export function updatedLineHTML(input, { now = null, cls = '' } = {}) {
  const words = updatedAgo(input, { now });
  if (!words) return '';
  const exact = updatedTitle(input);
  return `<p class="ins-updated-line${cls ? ` ${e(cls)}` : ''}">`
    + `<time class="ins-updated" datetime="${e(String(input))}"${exact ? ` title="${e(exact)}"` : ''}>${e(words)}</time></p>`;
}

/** newestOf([a, b, …]) → the latest of several ISO days/instants (string compare), or null. */
export function newestOf(list) {
  let best = null;
  for (const v of Array.isArray(list) ? list : []) {
    if (typeof v !== 'string' || !v) continue;
    if (best == null || v > best) best = v;
  }
  return best;
}
