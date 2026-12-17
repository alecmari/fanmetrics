// overlays/drop/rows.js — one drop-sheet row (1.7 U9). HTML strings; every
// value escaped (file names, email senders and reasons are untrusted).
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip, artistAvatar } from '../../components/figure-kit.js';
import { ftBadge } from '../../components/files-card.js';
import { selectWidget } from '../../components/dropdown.js';
import { belongsOptions, belongsValue, belongsArtist, typeOptions } from '../../adapters/drop-adapter.js';

const STATUS_ICON = Object.freeze({
  'no-artist': 'alert-triangle', failed: 'alert-triangle', restores: 'trash', 'check-next': 'arrow-right', already: '',
});

function _status(r) {
  if (!r.status) return '<span class="dp-st" aria-hidden="true"></span>';
  const ic = STATUS_ICON[r.status] ? icon(STATUS_ICON[r.status], { size: 14 }) : '';
  const tone = r.status === 'no-artist' || r.status === 'failed' ? ' is-warn' : (r.status === 'check-next' || r.status === 'restores' ? ' is-next' : ' is-link');
  return `<span class="dp-st${tone}">${ic}<span>${escapeHtml(r.statusLabel || '')}</span>${infoTip(r.statusTip || '', { label: r.statusLabel || 'Details' })}</span>`;
}

function _check(r) {
  const label = r.ticked ? `Don’t add ${r.name}` : `Add ${r.name}`;
  return `<button type="button" class="dp-cb${r.ticked ? ' is-on' : ''}" role="checkbox" aria-checked="${r.ticked ? 'true' : 'false'}"`
    + ` aria-label="${escapeHtml(label)}" data-action="drop-tick" data-row="${escapeHtml(r.id)}">${r.ticked ? icon('check', { size: 12 }) : ''}</button>`;
}

/** An add row (or a "Check next" spreadsheet row). */
export function addRow(r, { labels = {}, selectedId = null, i = 0 } = {}) {
  const sub = [r.sub, r.note].filter(Boolean).join(' · ');
  const cls = ['dp-r', r.depth ? 'is-sub' : '', r.ticked ? '' : 'is-off', selectedId === r.id ? 'is-sel' : ''].filter(Boolean).join(' ');
  const name = `<button type="button" class="dp-n" data-action="drop-select" data-row="${escapeHtml(r.id)}">`
    + `<span class="dp-n-t">${escapeHtml(r.name)}</span><small>${escapeHtml(sub)}</small></button>`;
  let type;
  let belongs;
  if (r.kind === 'csv') {
    type = '<span class="dp-fixed">History</span>';
    belongs = '<span class="dp-fixed dp-mut">Picked in the next step</span>';
  } else {
    type = selectWidget('drop-set-type', typeOptions(), r.type, { ariaLabel: `Type of ${r.name}`, size: 'sm', dataAttrs: { row: r.id } });
    // F2: the artist's avatar says whose release or show it is at a glance.
    const who = belongsArtist(r, labels);
    belongs = (who ? artistAvatar(who, 18) : '<span class="dp-av-none" aria-hidden="true"></span>') + selectWidget('drop-set-belongs', belongsOptions(r, labels), belongsValue(r), { ariaLabel: `Where ${r.name} belongs`, size: 'sm', dataAttrs: { row: r.id }, searchable: (labels.artists || []).length > 6 });
  }
  return `<div class="${cls}" style="--i:${Number(i) || 0}" data-row-id="${escapeHtml(r.id)}">${_check(r)}${ftBadge(r.badge)}${name}`
    + `<div class="dp-cell">${type}</div><div class="dp-cell dp-cell-b">${belongs}</div>${_status(r)}</div>`;
}

/** A refused row: plain reason, ⓘ for the sentence, and a fix where this Mac can do one. */
export function noRow(r, { i = 0 } = {}) {
  const fix = r.fix
    ? `<button type="button" class="dp-fix btn btn-sm${r.fix.action === 'drop-add-anyway' ? ' primary' : ''}" data-action="${escapeHtml(r.fix.action)}" data-row="${escapeHtml(r.id)}">${escapeHtml(r.fix.label)}</button>`
    : '<span aria-hidden="true"></span>';
  return `<div class="dp-r is-no${r.tone === 'warn' ? ' is-warn' : ''}${r.depth ? ' is-sub' : ''}" style="--i:${Number(i) || 0}" data-row-id="${escapeHtml(r.id)}">`
    + `${ftBadge(r.badge)}<div class="dp-n"><span class="dp-n-t">${escapeHtml(r.name)}</span><small>${escapeHtml(r.sub || '')}</small></div>`
    + `<span class="dp-no">${icon(r.icon || 'x', { size: 14 })}<span>${escapeHtml(r.line)}</span>${infoTip(r.tip || '', { label: r.line })}</span>${fix}</div>`;
}
