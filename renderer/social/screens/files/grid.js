// screens/files/grid.js — the library body: needs-attention strip, the cover
// grid (the figure), the documents table, Browse-by groups (1.7 U8).
// HTML strings only; every name, tag and label escaped here.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip, platformLogo } from '../../components/figure-kit.js';
import { orgAvatar, avatarSize } from '../../components/ui.js';
import { artistAvatar as kitArtistAvatar } from '../../components/kit/tile.js';
import { ftBadge, qlHint, fileThumb } from '../../components/files-card.js';

const ATTN_TIP = 'A fix here teaches the guesser for the next file. A file whose stored copy is missing stays listed until you add it again. Nothing here is deleted on its own.';

/** The owner mark: artist initials, the org avatar, or nothing. */
export function ownerMark(owner, size = 16) {
  if (!owner) return '';
  if (owner.kind === 'org') return `<span class="fl-org">${orgAvatar(owner.name, size)}</span>`;
  if (owner.kind === 'artist') return artistMark(owner.name, size);
  return '';
}

/** One initial in the artist's roster hue: the kit disc, which draws one
 *  letter under 28 px (ruling R80; callers pass 14 to 18). The name is printed
 *  in the title, so the disc is decorative. */
export function artistMark(name, size = 16) {
  const who = String(name || '').trim();
  if (!who) return '';
  const html = kitArtistAvatar({ name: who }, { size: avatarSize(Math.min(24, Math.max(16, size))), decorative: true });
  return `<span class="fl-av" title="${escapeHtml(who)}">${html}</span>`;
}

const _attrs = (f) => `data-file-id="${escapeHtml(f.id)}" data-file-name="${escapeHtml(f.name)}"`;
// data-uid: the key the app's focus restore discriminates on, so a re-render
// keeps focus on THIS file instead of the first file-select on the page.
export const selAttrs = (f) => `data-action="file-select" ${_attrs(f)} data-uid="${escapeHtml(f.id)}"`;
/** Selected class: is-sel when clicked; is-auto when the inspector picked it (drawn only where the inspector shows). */
export const selClass = (f) => (f.selected ? ' is-sel' : f.auto ? ' is-auto' : '');
/** The Quick Look pill for the selection (the auto one shows only beside the inspector). */
export const selHint = (f) => (f.selected ? qlHint() : f.auto ? `<span class="fl-ql-auto">${qlHint()}</span>` : '');

// ── needs attention ─────────────────────────────────────────────────────────

function _pick(item) {
  if (item.fix === 'explain') return `<p class="fl-attn-why">${escapeHtml(item.why)}</p>`;
  const btns = item.picks.map((p) => {
    const mark = p.kind === 'artist' ? artistMark(p.full, 16) : p.kind === 'org' ? `<span class="fl-org">${orgAvatar(p.full, 14)}</span>` : '';
    const field = p.kind === 'type' ? 'type' : 'owner';
    return `<button type="button" class="fl-pk${p.suggested ? ' is-sugg' : ''}" data-action="file-assign" data-file-id="${escapeHtml(item.id)}" data-${field}="${escapeHtml(p.value)}"`
      + ` aria-label="${escapeHtml(`${item.name}: ${p.kind === 'type' ? 'type' : 'belongs to'} ${p.full || p.label}${p.suggested ? ' (suggested)' : ''}`)}">${mark}<span>${escapeHtml(p.label)}</span></button>`;
  }).join('');
  const more = item.more && item.more.length
    ? `<select class="fl-pk fl-pk--more" data-action="file-assign" data-file-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(`${item.name}: another type`)}"><option value="">…</option>`
      + item.more.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('') + '</select>'
    : '';
  return `<div class="fl-pick${more ? ' fl-pick--more' : ''}" style="--n:${item.picks.length}">${btns}${more}</div>`;
}

function _attnItem(item) {
  const sugg = item.suggLine
    ? `<span class="fl-sugg">Suggested</span><span class="fl-sugg-l">${escapeHtml(item.suggLine)}</span>`
    : (item.fix === 'owner' && !item.suggestion ? '<span class="fl-sugg-l">no clear owner</span>' : '');
  return `<li class="fl-attn-i" ${_attrs(item)}>`
    + `${fileThumb(item, { cls: 'fl-attn-th' })}`
    + `<span class="fl-dn"><span class="fl-nm">${escapeHtml(item.name)}</span>`
    + `<small>${sugg || escapeHtml(item.sub)}</small></span>`
    + `${_pick(item)}</li>`;
}

export function renderAttention(attn, { full = false } = {}) {
  if (!attn || !attn.groups.length) return '';
  const groups = attn.groups.map((g) => `<div class="fl-attn-gp">`
    + `<p class="fl-attn-g">${icon(g.icon, { size: 13 })}<span>${escapeHtml(g.label)}</span><span class="fl-n">${escapeHtml(String(g.count))}</span></p>`
    + `<ul class="fl-attn-l" role="list">${g.items.map(_attnItem).join('')}</ul>`
    + (g.hidden > 0 ? `<p class="fl-attn-more">${escapeHtml(`${g.hidden} more in Needs attention`)}</p>` : '') + '</div>').join('');
  const go = full ? '' : `<button type="button" class="fl-attn-go" data-action="files-view" data-view="attention">Open view ${icon('chevron-right', { size: 14 })}</button>`;
  return `<section class="fl-attn${full ? ' fl-attn--full' : ''}" aria-label="Files that need attention">`
    + `<header class="fl-attn-h">${icon('alert-triangle', { size: 15 })}<b>${escapeHtml(String(attn.count))}</b>`
    + `<span>${attn.count === 1 ? 'file needs attention' : 'files need attention'}</span>${infoTip(ATTN_TIP)}${go}</header>`
    + `<div class="fl-attn-gs">${groups}</div></section>`;
}

// ── cover grid ──────────────────────────────────────────────────────────────

export function renderTile(f, { zoom = 1 } = {}) {
  const dims = zoom === 2 && f.dims ? `<span class="fl-dim">${escapeHtml(f.dims)}</span>` : '';
  const small = zoom === 2 && f.small ? `<span class="fl-small">${icon('alert-triangle', { size: 12 })}<span>Under 600 px · not cover size</span></span>` : '';
  return `<button type="button" class="fl-tile${selClass(f)}" ${selAttrs(f)} data-file-open draggable="true" data-file-drag`
    + ` aria-label="${escapeHtml(`${f.name}, ${f.typeLabel}, ${f.owner.name}`)}" aria-pressed="${f.selected ? 'true' : 'false'}">`
    + `<span class="fl-art">${fileThumb(f, { cls: 'fl-cover' })}${selHint(f)}${dims}</span>`
    + `<span class="fl-tn">${escapeHtml(f.name)}</span>`
    + `<span class="fl-tm">${ownerMark(f.owner, 14)}<span>${escapeHtml(f.typeLabel)}</span></span>${small}</button>`;
}

export function renderGrid(tiles, { zoom = 1, all = false } = {}) {
  if (!tiles.length) return '';
  // A grid of buttons (no list role: a role=list with button children has no listitems).
  return `<div class="fl-grid fl-grid--z${zoom}${all ? ' fl-grid--all' : ''}">${tiles.map((t) => renderTile(t, { zoom })).join('')}</div>`;
}

// ── documents table ─────────────────────────────────────────────────────────

function _belongs(f) {
  if (f.importTo) {
    return `<span class="fl-da">${ownerMark(f.owner, 14)}<span>${platformLogo(f.importTo.platformKey, 13)}<span>${escapeHtml(f.importTo.label)}</span></span></span>`;
  }
  return `<span class="fl-da">${ownerMark(f.owner, 14)}<span>${escapeHtml(f.belongsTo)}</span></span>`;
}

/** Images in the chosen layout: the cover grid, or rows (Finder's list view; real thumbnails, never a badge). */
export function renderImages(tiles, { zoom = 1, all = false, layout = 'grid' } = {}) {
  return layout === 'list' ? renderDocs(tiles, { label: 'Covers and photos' }) : renderGrid(tiles, { zoom, all });
}

export function renderDocs(rows, { label = 'Documents' } = {}) {
  if (!rows.length) return '';
  const head = '<div class="fl-dr fl-dr--h" role="row"><span role="columnheader"></span><span role="columnheader">Name</span><span role="columnheader">Belongs to</span><span role="columnheader">Type</span><span class="fl-c-tags" role="columnheader">Tags</span><span class="fl-r" role="columnheader">Added</span><span class="fl-r" role="columnheader">Size</span></div>';
  const body = rows.map((f) => `<div class="fl-dr${selClass(f)}" role="row">`
    + `<span role="cell">${f.isImage ? fileThumb(f, { cls: 'fl-dthumb' }) : ftBadge(f.badge)}</span>`
    + `<span role="cell" class="fl-dn-c"><button type="button" class="fl-dn fl-dn--b" ${selAttrs(f)} data-file-open draggable="true" data-file-drag><span class="fl-nm">${escapeHtml(f.name)}</span>${selHint(f)}</button></span>`
    + `<span role="cell" class="fl-da-c">${_belongs(f)}</span>`
    + `<span role="cell"><span class="fl-type">${escapeHtml(f.typeLabel)}</span></span>`
    + `<span class="fl-tags fl-c-tags" role="cell">${f.tags.slice(0, 2).map((t) => `<span class="fl-tag">${escapeHtml(t)}</span>`).join('')}</span>`
    + `<span class="fl-dd" role="cell">${escapeHtml(f.added)}</span><span class="fl-ds" role="cell">${escapeHtml(f.size)}</span></div>`).join('');
  return `<div class="fl-card fl-docs" role="table" aria-label="${escapeHtml(label)}">${head}${body}</div>`;
}

export function sectionHead(title, count, { chip = '', showAll = true } = {}) {
  const n = typeof count === 'number' ? `<span class="fl-n">${escapeHtml(String(count))}</span>` : '';
  const all = showAll && chip ? `<button type="button" class="fl-showall" data-action="files-chip" data-chip="${escapeHtml(chip)}">Show all</button>` : '';
  return `<header class="fl-sec-h"><h2 class="fl-h2">${escapeHtml(title)}${n}</h2>${all}</header>`;
}

/** Browse by Release / Type / Date: one section per group, images as tiles then documents. */
export function renderGroups(groups, { zoom, layout = 'grid' }) {
  if (!groups.length) return '<p class="fl-none-l">Nothing here.</p>';
  return groups.map((g) => {
    const tiles = g.items.filter((f) => f.isImage);
    const docs = g.items.filter((f) => !f.isImage);
    return `<section class="fl-sec">${sectionHead(g.label, g.items.length, { showAll: false })}`
      + `${renderImages(tiles, { zoom, all: true, layout })}${renderDocs(docs)}</section>`;
  }).join('');
}
