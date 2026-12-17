// screens/files/inspector.js — the wide-screen inspector (1.7 U8). Shown only
// when the page container is wide (23-files.css container query): a big
// screen adds the selected file's detail, it never stretches the grid.
// Used on = jump links to the release / show the file is attached to; the
// preview carries the drag-out handle (a named copy, files:start-drag).
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { ftBadge } from '../../components/files-card.js';
import { ownerMark } from './grid.js';

function _preview(f, { deleted = false } = {}) {
  const badgeOnly = !f.thumb && f.isImage;
  const art = f.thumb
    ? `<img src="${escapeHtml(f.thumb)}" alt="" draggable="false">`
    : badgeOnly ? ftBadge(f.badge)
      : `<span class="fl-docprev">${ftBadge(f.badge)}<i></i><i></i><i class="s"></i><i></i><i class="s"></i></span>`;
  const drag = deleted ? '' : `<span class="fl-drag" draggable="true" data-file-drag data-file-id="${escapeHtml(f.id)}"><i aria-hidden="true"></i>Drag into Mail or Finder</span>`;
  return `<div class="fl-in-art${badgeOnly ? ' fl-in-art--badge' : ''}${deleted ? ' is-del' : ''}">${art}${drag}</div>`;
}

function _usedRows(list) {
  return list.map((u) => (u.kind === 'release'
    ? `<button type="button" class="fl-used-r" data-action="open-release" data-release-id="${escapeHtml(u.id)}">${icon('disc', { size: 14 })}<span>${escapeHtml(u.label)}</span><small>${escapeHtml(u.meta)}</small>${icon('chevron-right', { size: 12 })}</button>`
    : `<button type="button" class="fl-used-r" data-action="files-open-event" data-event-id="${escapeHtml(u.id)}">${icon('calendar', { size: 14 })}<span>${escapeHtml(u.label)}</span><small>${escapeHtml(u.meta)}</small>${icon('chevron-right', { size: 12 })}</button>`)).join('');
}

function _used(f) {
  if (!f.usedOn.length) return '';
  return `<div class="fl-used"><p class="fl-used-h">Used on</p>${_usedRows(f.usedOn)}</div>`;
}

/** f = fileVM of the selection; similar = the live look-alike for a deleted file, or null. */
export function renderInspector(f, { deleted = false, similar = null } = {}) {
  if (!f) return '<aside class="fl-insp" aria-label="File details"><p class="fl-none-l">Select a file to see it here.</p></aside>';
  const kv = [];
  kv.push(['Type', [f.typeLabel, f.dims].filter(Boolean).join(' · ')]);
  kv.push(['Artist', `${ownerMark(f.owner, 14)}<span>${escapeHtml(f.owner.name)}</span>`, true]);
  kv.push(['Added', [f.added, f.addedBy ? `by ${f.addedBy}` : ''].filter(Boolean).join(' ')]);
  if (f.size) kv.push(['Size', f.size]);
  if (f.collections && f.collections.length) kv.push(['Collections', f.collections.join(', ')]);
  if (f.tags.length) kv.push(['Tags', f.tags.map((t) => `<span class="fl-tag">${escapeHtml(t)}</span>`).join(''), true]);
  const dl = `<dl class="fl-kv">${kv.map(([k, v, html]) => `<dt>${escapeHtml(k)}</dt><dd>${html ? v : escapeHtml(v)}</dd>`).join('')}</dl>`;
  if (deleted) {
    // As the mock: who it belonged to, when and by whom it was deleted, when
    // it goes for good (days left from purgeAt), what it was on (a jump link
    // while that release or show is still here), and a compare with the live
    // look-alike. Every missing value is left out, never invented.
    const dk = [];
    if (f.owner.kind === 'artist' || f.owner.kind === 'org') dk.push(['Artist', `${ownerMark(f.owner, 14)}<span>${escapeHtml(f.owner.name)}</span>`, true]);
    if (f.deleted) dk.push(['Deleted', [f.deleted, f.deletedBy ? `by ${f.deletedBy}` : ''].filter(Boolean).join(' ')]);
    if (f.purgeLabel) {
      const left = f.daysLeft != null ? `${f.daysLeft} ${f.daysLeft === 1 ? 'day' : 'days'} left` : '';
      dk.push(['Removed after', `<span>${escapeHtml(f.purgeLabel.replace(/^Removed after /, ''))}</span>${left ? `<span class="fl-in-left${f.soon ? ' is-soon' : ''}">${escapeHtml(left)}</span>` : ''}`, true]);
    }
    if (f.size) dk.push(['Size', f.size]);
    const ddl = `<dl class="fl-kv">${dk.map(([k, v, html]) => `<dt>${escapeHtml(k)}</dt><dd>${html ? v : escapeHtml(v)}</dd>`).join('')}</dl>`;
    const was = f.usedOn.length
      ? `<div class="fl-used"><p class="fl-used-h">Was on</p>${_usedRows(f.usedOn)}</div>`
      : f.wasOn ? `<div class="fl-used"><p class="fl-used-h">Was on</p><p class="fl-in-note">${escapeHtml([f.wasOn.label, f.wasOn.day].filter(Boolean).join(' · '))}</p></div>` : '';
    const cmp = similar
      ? `<button type="button" class="fl-compare" data-action="file-compare" data-file-id="${escapeHtml(similar.id)}">${icon('eye', { size: 14 })}<b>${escapeHtml(`Compare with ${similar.name}`)}</b>`
        + `<small>${escapeHtml(similar.belongsTo && similar.belongsTo !== similar.owner.name ? `Still on ${similar.belongsTo}` : 'Opens the live file in Quick Look')}</small></button>` : '';
    return `<aside class="fl-insp fl-card" aria-label="Deleted file">${_preview(f, { deleted: true })}<p class="fl-in-n">${escapeHtml(f.name)}</p>${ddl}${was}`
      + `${cmp}<div class="fl-in-a"><button type="button" class="btn primary" data-action="file-restore" data-file-id="${escapeHtml(f.id)}">Restore</button>`
      + `<button type="button" class="btn" data-action="file-quicklook" data-file-id="${escapeHtml(f.id)}">${icon('eye', { size: 14 })}<span>Quick Look</span></button>`
      + `<button type="button" class="btn fl-quiet" data-action="files-purge" data-file-id="${escapeHtml(f.id)}" aria-label="${escapeHtml(`Delete ${f.name} now`)}">Delete now…</button></div></aside>`;
  }
  // Delete sits quietly beside the name, so the action row holds the three
  // the mock draws (Quick Look · Open · Show in Finder) and never wraps.
  const del = `<button type="button" class="fl-in-del" data-action="file-delete" data-file-id="${escapeHtml(f.id)}" aria-label="${escapeHtml(`Delete ${f.name}`)}" title="Delete">${icon('trash', { size: 14 })}</button>`;
  return `<aside class="fl-insp fl-card" aria-label="File details">${_preview(f)}<div class="fl-in-nr"><p class="fl-in-n">${escapeHtml(f.name)}</p>${del}</div>${dl}${_used(f)}`
    + `<div class="fl-in-a"><button type="button" class="btn" data-action="file-quicklook" data-file-id="${escapeHtml(f.id)}">${icon('eye', { size: 14 })}<span>Quick Look</span></button>`
    + `<button type="button" class="btn" data-action="file-open" data-file-id="${escapeHtml(f.id)}">Open</button>`
    + `<button type="button" class="btn fl-quiet" data-action="file-reveal" data-file-id="${escapeHtml(f.id)}">Show in Finder</button></div></aside>`;
}
