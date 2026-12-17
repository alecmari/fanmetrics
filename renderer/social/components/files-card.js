// components/files-card.js — the ONE Files card, the `.ft` file badge and the
// Quick Look pill (1.7 U8). Reused by the release page, the event sheet (U6),
// the Journal day and the drop sheet (U9). HTML strings; every value escaped.
//
// PUBLIC
//   ftBadge({ label, kind }, { size })      the file-type badge ("PDF", red)
//   qlHint()                                 the "Space  Quick Look" pill
//   fileThumb(f, { size })                   a real thumbnail, else the badge (never a broken image)
//   renderFilesCard(vm, { compact })         the card from adapters/files/card-adapter.js cardVM
//   filesCardSlot(owner, id, ctx, { label, artistName })
//                                            the card for one owner, read lazily: the first
//                                            paint shows the frame, files:card fills it and
//                                            the mounted card is re-drawn in place (no route reload)
// Drop target: the card's well/strip carries data-drop-target="<owner>" and
// data-drop-id="<id>" (U9's drop overlay reads both).
// Actions (screens/files/handlers.js): file-select, file-quicklook, file-open,
// file-slot, file-attach, files-add, files-open-in.
import { escapeHtml } from '../lib.js';
import { icon } from '../icons.js';
import { cardVM, cachedCard, loadCard, allThumbs, slotPick, selectedFile, CARD_COLS } from '../adapters/files/card-adapter.js';

export function ftBadge(badge, { size = '' } = {}) {
  const b = badge || { label: 'FILE', kind: 'other' };
  return `<span class="ft ft-${escapeHtml(b.kind)}${size ? ` ft--${escapeHtml(size)}` : ''}" aria-hidden="true">${escapeHtml(b.label)}</span>`;
}

export function qlHint() {
  return '<span class="fl-ql" aria-hidden="true"><kbd class="fl-kbd">Space</kbd><span>Quick Look</span></span>';
}

export function fileThumb(f, { cls = 'fl-th' } = {}) {
  if (f && f.thumb) return `<span class="${cls}"><img src="${escapeHtml(f.thumb)}" alt="" loading="lazy" decoding="async" draggable="false"></span>`;
  return `<span class="${cls} ${cls}--badge">${ftBadge(f && f.badge)}</span>`;
}

const _fileAttrs = (f) => `data-file-id="${escapeHtml(f.id)}" data-file-name="${escapeHtml(f.name)}" data-uid="${escapeHtml(f.id)}"`;

function _docRow(f) {
  const meta = [f.typeLabel, f.size, f.added].filter(Boolean).join(' · ');
  return `<li class="fc-row${f.selected ? ' is-sel' : ''}">`
    + `<button type="button" class="fc-row-b" data-action="file-select" ${_fileAttrs(f)} data-file-open draggable="true" data-file-drag aria-label="${escapeHtml(`${f.name}, ${meta}`)}">`
    + `${ftBadge(f.badge)}<span class="fc-row-t"><span class="fc-row-n">${escapeHtml(f.name)}</span><small>${escapeHtml(meta)}</small></span>`
    + `${qlHint()}</button></li>`;
}

// A tile past what fits at a column count carries fc-x<cols> (hidden there);
// the "+N more" tile for that count carries fc-m<cols> (shown only there).
function _imgTile(f, i, vm) {
  const hide = CARD_COLS.filter((c) => i >= vm.fit[c].shown).map((c) => ` fc-x${c}`).join('');
  return `<li class="fc-img${f.selected ? ' is-sel' : ''}${hide}">`
    + `<button type="button" class="fc-img-b" data-action="file-select" ${_fileAttrs(f)} data-file-open draggable="true" data-file-drag aria-label="${escapeHtml(`${f.name}, ${f.typeLabel}`)}">`
    + `${fileThumb(f, { cls: 'fc-art' })}`
    + `<span class="fc-img-l">${escapeHtml(f.typeLabel)}</span></button></li>`;
}

function _moreTiles(vm) {
  return CARD_COLS.filter((c) => vm.fit[c].more > 0).map((c) => {
    const n = vm.fit[c].more;
    return `<li class="fc-img fc-img--more fc-m${c}"><button type="button" class="fc-img-b" data-action="files-open-in" data-owner="${escapeHtml(vm.owner)}" data-owner-id="${escapeHtml(vm.id)}" aria-label="${escapeHtml(`${n} more ${n === 1 ? 'image' : 'images'}, open in Files`)}">`
      + `<span class="fc-more">+${escapeHtml(String(n))}</span><span class="fc-img-l">${escapeHtml(`${n} more`)}</span></button></li>`;
  }).join('');
}

function _slots(vm) {
  if (!vm.slots || !vm.slots.length) return '';
  const pick = slotPick();
  const open = pick && pick.owner === vm.owner && pick.id === vm.id ? pick : null;
  const chips = vm.slots.map((s) => (s.filled
    ? `<span class="fc-slot is-on">${icon('check', { size: 12 })}<span>${escapeHtml(s.label)}</span></span>`
    : `<button type="button" class="fc-slot${open && open.type === s.type ? ' is-open' : ''}" data-action="file-slot" data-owner="${escapeHtml(vm.owner)}" data-owner-id="${escapeHtml(vm.id)}" data-type="${escapeHtml(s.type)}" aria-expanded="${open && open.type === s.type ? 'true' : 'false'}">${icon('plus', { size: 12 })}<span>${escapeHtml(s.label)}</span></button>`)).join('');
  return `<div class="fc-slots">${chips}</div>${open ? _slotPop(vm, open) : ''}`;
}

function _slotPop(vm, open) {
  const items = Array.isArray(open.items) ? open.items : null;
  const label = vm.slots.find((s) => s.type === open.type);
  const head = `${open.artistName ? `${open.artistName}’s` : 'This artist’s'} ${label ? label.plural : 'files'}`;
  const rows = items == null
    ? '<li class="fc-pop-0">Looking…</li>'
    : items.length
      ? items.map((f) => `<li><button type="button" class="fc-pop-r" data-action="file-attach" data-file-id="${escapeHtml(f.id)}" data-owner="${escapeHtml(vm.owner)}" data-owner-id="${escapeHtml(vm.id)}">${ftBadge(f.badge)}<span>${escapeHtml(f.name)}</span></button></li>`).join('')
      : '<li class="fc-pop-0">None yet</li>';
  return `<div class="fc-pop" role="dialog" aria-label="${escapeHtml(head)}"><p class="fc-pop-h">${escapeHtml(head)}${items && items.length ? ` <span class="fl-n">${items.length}</span>` : ''}</p>`
    + `<ul class="fc-pop-l">${rows}</ul>`
    + `<button type="button" class="fc-pop-f" data-action="files-add" data-drop-target="${escapeHtml(vm.owner)}" data-drop-id="${escapeHtml(vm.id)}">${icon('upload', { size: 14 })}<span>Choose from Finder…</span></button></div>`;
}

/** The card. vm from cardVM(). */
export function renderFilesCard(vm) {
  const v = vm || { state: 'loading', owner: 'release', id: '' };
  const drop = `data-drop-target="${escapeHtml(v.owner)}" data-drop-id="${escapeHtml(v.id)}"`;
  const openIn = v.state === 'full'
    ? `<button type="button" class="fc-link" data-action="files-open-in" data-owner="${escapeHtml(v.owner)}" data-owner-id="${escapeHtml(v.id)}">Open in Files</button>` : '';
  const head = `<header class="fc-head"><h2 class="fc-h">${icon('file', { size: 16 })}<span>Files</span>`
    + (v.state === 'full' ? `<span class="fl-n">${escapeHtml(String(v.count))}</span>` : '')
    + (v.state === 'full' && v.summary ? `<span class="fc-sum">${escapeHtml(v.summary)}</span>` : '')
    + `</h2>${openIn}</header>`;
  if (v.state === 'loading') return `<section class="fc fc--loading" aria-busy="true">${head}<div class="fc-skel" aria-hidden="true"></div></section>`;
  if (v.state === 'error') return `<section class="fc">${head}<p class="fc-err">Files couldn’t be read.</p></section>`;
  const name = v.label ? ` on ${v.label}` : '';
  if (v.state === 'empty') {
    return `<section class="fc">${head}${_slots(v)}<div class="fc-well" ${drop}>${icon('upload', { size: 18 })}`
      + `<b>${escapeHtml(`Drop files${name}`)}</b><span>${escapeHtml(v.dropHint)}</span>`
      + `<button type="button" class="fc-choose" data-action="files-add" ${drop}>Choose…</button></div></section>`;
  }
  const imgs = v.images.length || v.imageTotal ? `<ul class="fc-imgs" role="list">${v.images.map((f, i) => _imgTile(f, i, v)).join('')}${_moreTiles(v)}</ul>` : '';
  const moreDocs = v.docsHidden > 0
    ? `<li class="fc-row fc-row--more"><button type="button" class="fc-link" data-action="files-open-in" data-owner="${escapeHtml(v.owner)}" data-owner-id="${escapeHtml(v.id)}">${escapeHtml(`${v.docsHidden} more ${v.docsHidden === 1 ? 'document' : 'documents'} in Files`)}</button></li>` : '';
  const docs = v.docs.length || v.docsHidden ? `<ul class="fc-docs" role="list">${v.docs.map(_docRow).join('')}${moreDocs}</ul>` : '';
  return `<section class="fc">${head}${_slots(v)}${imgs}${docs}`
    + `<div class="fc-strip" ${drop}>${icon('upload', { size: 14 })}<span>${escapeHtml(`Drop files${name}`)}</span>`
    + `<button type="button" class="fc-choose" data-action="files-add" ${drop}>Choose…</button></div></section>`;
}

/**
 * The card for one owner, read lazily. The first paint draws the frame; when
 * files:card (then the thumbnails) lands, every mounted copy of this card is
 * re-drawn in place ([data-files-card]); the next full render reads the cache.
 * Reads no ctx key (screen-ctx-contract): the selection lives in the card
 * adapter. Owner override 2026-10-01: rendered on reader Macs too.
 */
export function filesCardSlot(owner, id, _ctx = {}, { label = '', orgName = '' } = {}) {
  if (!id) return '';
  const draw = () => renderFilesCard(cardVM(cachedCard(owner, id) ?? null, { owner, id, label, thumbs: allThumbs(), orgName, selectedId: selectedFile() }));
  if (cachedCard(owner, id) === undefined) {
    loadCard(owner, id, () => {
      if (typeof document === 'undefined') return;
      for (const el of document.querySelectorAll('[data-files-card]')) {
        if (el.getAttribute('data-files-card') === `${owner}:${id}`) el.outerHTML = _mount(owner, id, draw());
      }
    });
  }
  return _mount(owner, id, draw());
}

function _mount(owner, id, html) {
  return `<div class="fc-mount" data-files-card="${escapeHtml(`${owner}:${id}`)}">${html}</div>`;
}
