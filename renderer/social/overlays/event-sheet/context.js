// overlays/event-sheet/context.js — the "Around <date>" column (UI-17-BUILD-PLAN §2 U6).
// Wide screens only (a container query on the overlay shows it): a 15-day
// strip, the release windows across it, one account's followers for the same
// days (the Calendar popover's honest sparkline, reused), and the list.
// Events sit next to numbers; nothing here claims cause.
import { escapeHtml } from '../../lib.js';
import { infoTip } from '../../components/figure-kit.js';
import { whoMark } from '../../screens/event-calendar/month.js';
import { popoverNumbers } from '../../screens/event-calendar/popover.js';

const e = escapeHtml;

/** vm = aroundVM(); numbers = popoverNumbersVM() | 'loading' | null; ahead = the whole window is after today. */
export function aroundColumn(vm, { numbers = null, ahead = false, orgName = '' } = {}) {
  if (!vm) return '';
  const tip = infoTip('The 7 days before and after this event, from the same calendar as the page behind. Numbers are shown next to events, never caused by them.');
  const cells = vm.cells.map((c) => {
    const dots = c.kinds.map((k) => `<i class="evs-st-dot ${e(k)}"></i>`).join('');
    const inner = `<span class="evs-st-dow">${e(c.dow)}</span><span class="evs-st-num">${e(c.num)}</span><span class="evs-st-dots">${dots}</span>`;
    const cls = `evs-st-c${c.self ? ' is-self' : ''}${c.today ? ' is-today' : ''}`;
    return c.open
      ? `<button type="button" class="${cls}" data-action="event-sheet-push" data-id="${e(c.open)}" data-day="${e(c.day)}">${inner}</button>`
      : `<span class="${cls}" data-day="${e(c.day)}">${inner}</span>`;
  }).join('');
  const lanes = vm.windows.map((w) => `<span class="evs-st-win" style="grid-column:${w.start + 1} / span ${w.span}">${e(w.title)}</span>`).join('');
  const chart = ahead
    ? '<div class="evs-ahead"><b>—</b><span>Not captured yet</span></div>'
    : popoverNumbers(numbers);
  const list = vm.list.length ? `<ul class="evs-around" role="list">${vm.list.map((r) => `<li>`
    + (r.self
      ? `<span class="evs-ar is-self"><span class="evs-ar-d">${e(r.dayLabel)}</span><i class="evs-st-dot ${e(r.cls)}"></i>${whoMark(r.artist, { orgName })}<b>${e(r.title)}</b></span>`
      : `<button type="button" class="evs-ar" data-action="event-sheet-push" data-id="${e(r.id)}" data-day="${e(r.day)}"><span class="evs-ar-d">${e(r.dayLabel)}</span><i class="evs-st-dot ${e(r.cls)}"></i>${whoMark(r.artist, { orgName })}<span>${e(r.title)}</span></button>`)
    + '</li>').join('')}</ul>` : '<p class="evs-quiet">Nothing else these days</p>';
  return `<aside class="evs-ctx" aria-label="${e(vm.label)}"><div class="evs-sec-h"><h3 class="evs-h3">${e(vm.label)}</h3>${tip}</div>`
    + `<div class="evs-strip"><div class="evs-st-row">${cells}</div>${lanes ? `<div class="evs-st-row evs-st-row--win">${lanes}</div>` : ''}</div>`
    + `<div class="evs-ctx-num">${chart}</div>${list}</aside>`;
}
