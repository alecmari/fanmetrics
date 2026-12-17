// screens/files/deleted.js — Recently deleted (1.7 U8). Days left come from
// purgeAt (adapter), rows soonest gone first; at 3 days or fewer the FILL and
// label turn warning-coloured, the track never does. Delete now asks twice.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { ftBadge, fileThumb } from '../../components/files-card.js';
import { ownerMark, selAttrs, selClass } from './grid.js';

function _was(f) {
  if (!f.wasOn) return '<span class="fl-was-0">Not attached</span>';
  const label = [f.wasOn.label, f.wasOn.day].filter(Boolean).join(' · ');
  return `<span class="fl-was-l">${icon(f.wasOn.day ? 'calendar' : 'disc', { size: 13 })}<span>${escapeHtml(label)}</span></span>`;
}

function _row(f) {
  const left = f.daysLeft == null ? null : f.daysLeft;
  const pct = left == null ? 0 : Math.max(3, Math.round((left / 30) * 100));
  const lead = f.isImage && f.thumb ? fileThumb(f, { cls: 'fl-thumb' }) : ftBadge(f.badge);
  return `<li class="fl-delr${f.soon ? ' is-soon' : ''}${selClass(f)}">`
    + `${lead}`
    + `<button type="button" class="fl-dn fl-dn--b" ${selAttrs(f)}>`
    + `<span class="fl-nm">${escapeHtml(f.name)}</span><small>${ownerMark(f.owner, 14)}<span>${escapeHtml([`deleted ${f.deleted}`, f.size].filter(Boolean).join(' · '))}</span></small></button>`
    + `<span class="fl-was">${_was(f)}</span>`
    + (left == null ? '<span class="fl-left"><span>—</span></span>'
      : `<span class="fl-left" aria-label="${escapeHtml(`${left} ${left === 1 ? 'day' : 'days'} left`)}"><span class="fl-left-bar" aria-hidden="true"><i style="width:${pct}%"></i></span><b>${left}</b><span>${left === 1 ? 'day left' : 'days left'}</span></span>`)
    + `<button type="button" class="btn fl-restore" data-action="file-restore" data-file-id="${escapeHtml(f.id)}" aria-label="${escapeHtml(`Restore ${f.name}`)}">Restore</button></li>`;
}

export function renderDeleted(vm) {
  if (!vm.ok) return '<p class="fl-none-l">Recently deleted couldn’t be read.</p>';
  if (!vm.rows.length) return '<p class="fl-none-l">Nothing deleted in the last 30 days.</p>';
  const head = `<div class="fl-delhead"><p class="fl-fig"><b>${escapeHtml(String(vm.count))}</b><span>${escapeHtml([vm.count === 1 ? 'file' : 'files', vm.size].filter(Boolean).join(' · '))}</span></p>`
    + '<span class="fl-fig-l">Each is removed after 30 days, the next time the app is open.</span>'
    + '<button type="button" class="btn" data-action="file-restore-all">Restore all</button></div>';
  const n = vm.rows.length;
  const th = '<li class="fl-delr fl-delr--h" aria-hidden="true"><span></span><span>Name</span><span class="fl-was">Was on</span><span>Removed after</span><span></span></li>';
  return `${head}<div class="fl-card fl-del"><ul role="list">${th}${vm.rows.map(_row).join('')}</ul>`
    + `<div class="fl-del-f"><span>${escapeHtml(n === 1 ? 'Delete now removes it for good and asks twice.' : `Delete all now removes these ${n} for good and asks twice.`)}</span>`
    + `<button type="button" class="fl-quiet" data-action="files-purge">${n === 1 ? 'Delete now…' : 'Delete all now…'}</button></div></div>`;
}
