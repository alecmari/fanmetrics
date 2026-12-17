// overlays/event-sheet/dupe.js — "Same show twice?" (UI-17-BUILD-PLAN §2 U6).
// Pushed from the event (back chevron). A radio only where the two sides differ;
// the time is fixed "From Google"; notes, booked by, files and tasks are combined
// and say so. Buttons: Decide later, Keep both, Merge into one. It never merges
// on its own; after a merge a toast offers Undo (events:unmerge).
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip } from '../../components/figure-kit.js';
import { lockIcon } from '../../screens/event-calendar/month.js';

const e = escapeHtml;

function _src(s) {
  return `<div class="evs-dsrc"><span class="evs-dsrc-i">${icon(s.icon || 'calendar', { size: 14 })}</span>`
    + `<span class="evs-dsrc-t"><b>${e(s.title)}</b><small>${e(s.meta)}${s.locked ? ` ${lockIcon(11)}` : ''}</small></span></div>`;
}

function _row(r) {
  if (r.kind === 'pick') {
    const opt = (side) => `<label class="evs-pick${r.picked === side ? ' is-on' : ''}"><input type="radio" name="evs-pick-${e(r.field)}" data-action="event-dupe-pick" data-field="${e(r.field)}" data-side="${side}"${r.picked === side ? ' checked' : ''}>`
      + `<span>${e(side === 'keep' ? r.keep : r.drop)}</span></label>`;
    return `<div class="evs-cmp" role="radiogroup" aria-label="${e(r.label)}"><span class="evs-cmp-l">${e(r.label)}</span>${opt('keep')}${opt('drop')}</div>`;
  }
  return `<div class="evs-cmp"><span class="evs-cmp-l">${e(r.label)}</span><span class="evs-cmp-v">${e(r.value)}`
    + `${r.tag ? ` <span class="evs-tag">${r.lock ? lockIcon(11) : ''}${e(r.tag)}</span>` : ''}</span></div>`;
}

function _both(c) {
  return `<div class="evs-cmp evs-both"><span class="evs-cmp-l">${e(c.label)}</span><span class="evs-cmp-v">${icon('check', { size: 13 })}${e(c.value)}</span>`
    + `${c.note ? `<span class="evs-both-n">${e(c.note)}</span>` : ''}</div>`;
}

/** The merge sheet's body + footer. vm = dupeVM(); busy disables the buttons. */
export function renderDupe(vm, { busy = false, error = '' } = {}) {
  if (!vm) {
    return {
      tip: '',
      body: '<div class="evs-body evs-body--one" data-scroll-preserve="evs-gone"><p class="evs-quiet">These two are no longer waiting for a decision.</p></div>',
      foot: '<footer class="evs-foot"><span class="x-sp"></span><button type="button" class="btn" data-action="event-sheet-back">Back</button></footer>',
    };
  }
  const tip = infoTip('The app found two rows that look like the same night. It never merges on its own. The time stays Google’s; you choose only where the two differ.');
  const pv = vm.preview;
  const body = `<div class="evs-body evs-body--one evs-dupe" data-scroll-preserve="evs-dupe">`
    + `<div class="evs-dhead"><div class="evs-dsrcs">${_src(vm.keepSide)}${_src(vm.dropSide)}</div>`
    + `<span class="evs-darr" aria-hidden="true">${icon('chevron-right', { size: 16 })}</span>`
    + `<div class="evs-dchip ${e(pv.type.cls)}"><small>After merging</small><b>${e(pv.title)}</b><span>${e(pv.line)}</span></div></div>`
    + `<div class="evs-cmp evs-cmp--h"><span></span><span>${icon(vm.keepSide.icon || 'calendar', { size: 13 })}${e(vm.keepSide.head || vm.keepSide.meta)}</span><span>${icon(vm.dropSide.icon || 'inbox', { size: 13 })}${e(vm.dropSide.head || vm.dropSide.meta)}</span></div>`
    + vm.rows.map(_row).join('') + vm.combined.map(_both).join('')
    + (error ? `<p class="evs-err" role="alert">${e(error)}</p>` : '')
    + `</div>`;
  const dis = busy ? ' disabled' : '';
  const foot = `<footer class="evs-foot"><button type="button" class="btn ghost" data-action="event-dupe-later"${dis}>Decide later</button><span class="x-sp"></span>`
    + `<button type="button" class="btn" data-action="event-dupe-keep"${dis}>Keep both</button>`
    + `<button type="button" class="btn primary evs-cta" data-action="event-dupe-merge"${dis}>Merge into one</button></footer>`;
  return { tip, body, foot };
}
