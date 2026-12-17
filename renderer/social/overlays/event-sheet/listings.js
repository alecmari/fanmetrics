// overlays/event-sheet/listings.js — the show listing checklist (UI-17-BUILD-PLAN §2 U6).
// The checklist only opens sites (shell:open-external through the allow-list);
// it never posts anything. Unlisted sites sort first; a 3-part ring sits by the count.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip } from '../../components/figure-kit.js';

const e = escapeHtml;

/** The 3-part ring: one arc per site, filled when listed. */
export function ring(done, total) {
  const n = Math.max(1, total);
  const gap = 0.12;
  const arcs = [];
  for (let i = 0; i < n; i += 1) {
    const a0 = (i / n) * Math.PI * 2 + gap - Math.PI / 2;
    const a1 = ((i + 1) / n) * Math.PI * 2 - gap - Math.PI / 2;
    const p = (a) => `${(8 + 6 * Math.cos(a)).toFixed(2)} ${(8 + 6 * Math.sin(a)).toFixed(2)}`;
    arcs.push(`<path class="${i < done ? 'is-on' : ''}" d="M ${p(a0)} A 6 6 0 0 1 ${p(a1)}"/>`);
  }
  return `<svg class="evs-ring" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">${arcs.join('')}</svg>`;
}

export function listingsBlock(vm) {
  if (!vm) return '';
  const tip = infoTip('Tick a site once the show is listed there. Open goes to the artist’s page on that site, set in Settings › Calendars. Nothing is posted from here.');
  const rows = vm.rows.map((r) => `<li class="evs-li${r.done ? ' is-done' : ''}">`
    + `<label class="evs-li-chk"><input type="checkbox" data-action="event-listing" data-site="${e(r.site)}"${r.done ? ' checked' : ''}><span class="sr-only">Listed on ${e(r.name)}</span></label>`
    + `<span class="evs-site evs-site--${e(r.site)}" aria-hidden="true">${e(r.letter)}</span>`
    + `<span class="evs-li-t"><b>${e(r.name)}</b><small>${e(r.meta)}</small></span>`
    + (r.url
      ? `<button type="button" class="evs-link evs-li-open" data-action="event-listing-open" data-url="${e(r.url)}">Open${icon('external-link', { size: 13 })}</button>`
      : `<button type="button" class="evs-link evs-li-open" data-action="event-listing-pages">Set page</button>`)
    + '</li>').join('');
  return `<section class="evs-sec" aria-label="Show listings"><div class="evs-sec-h"><h3 class="evs-h3">Show listings</h3>${ring(vm.done, vm.total)}`
    + `<span class="evs-n">${e(`${vm.done} of ${vm.total}`)}</span>${tip}</div><ul class="evs-lis" role="list">${rows}</ul></section>`;
}
