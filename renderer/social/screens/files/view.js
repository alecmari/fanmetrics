// screens/files/view.js — the Files library page (1.7 U8). Renders only; the
// view model comes from adapters/files/library-adapter.js filesPageVM.
// Layout: header (the one serif title, search, size slider, Add files),
// then rail | main | inspector. The inspector exists only on a wide container
// (23-files.css): a big screen shows more, nothing scrolls sideways at 1280.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip } from '../../components/figure-kit.js';
import { ftBadge } from '../../components/files-card.js';
import { renderAttention, renderImages, renderDocs, renderGroups, sectionHead, artistMark } from './grid.js';
import { renderSearch, searchCount } from './search.js';
import { renderDeleted } from './deleted.js';
import { renderInspector } from './inspector.js';

const SCOPE_TIP = 'Files follow the artist picked in the sidebar, plus files shared by everyone. All artists shows the whole library on this Mac.';
const REFUSE_TIP = 'Apps, archives, audio and video stay out, and so does anything over 50 MB. Contracts are flagged before they are added.';

function _rail(vm) {
  const r = vm.rail;
  const row = (it, action, extra = '') => `<button type="button" class="fl-si${it.on ? ' is-on' : ''}" data-action="${action}" ${extra}${it.on ? ' aria-current="page"' : ''}>`
    + `${icon(it.icon || 'list-tree', { size: 15 })}<span class="fl-si-l" title="${escapeHtml(it.label || it.name)}">${escapeHtml(it.label || it.name)}</span>`
    + (it.count != null ? `<span class="${it.warn ? 'fl-warn' : 'fl-sn'}">${escapeHtml(String(it.count))}</span>` : '') + '</button>';
  const views = r.views.map((v) => row(v, 'files-view', `data-view="${escapeHtml(v.id)}"`)).join('');
  const browse = r.browse.map((v) => row(v, 'files-view', `data-view="${escapeHtml(v.id)}"`)).join('');
  const cols = r.collections.length
    ? r.collections.map((c) => `<div class="${c.sub ? 'fl-sub' : ''}">${row({ ...c, icon: 'list-tree' }, 'files-view', `data-view="col:${escapeHtml(c.id)}"`)}</div>`).join('')
    : `<p class="fl-none">${r.collectionsKnown ? 'None yet' : '—'}</p>`;
  const tags = r.tags.length
    ? `<p class="fl-sh">Tags</p><div class="fl-tagcloud">${r.tags.map((t) => `<button type="button" class="fl-tag" data-action="files-tag" data-tag="${escapeHtml(t.name)}" title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</button>`).join('')}</div>` : '';
  const store = r.store
    ? `<p class="fl-store">${icon('monitor', { size: 13 })}<span><b>${escapeHtml(String(r.store.files))}</b> ${r.store.files === 1 ? 'file' : 'files'}${r.store.estimate ? ` · ${escapeHtml(r.store.estimate)} on this Mac` : ' on this Mac'}</span></p>` : '';
  return `<nav class="fl-side" aria-label="Files views">${views}<p class="fl-sh">Browse by</p>${browse}`
    + `<p class="fl-sh"><span>Collections</span><button type="button" class="fl-add" data-action="files-collection-new" aria-label="New collection">${icon('plus', { size: 13 })}</button></p>${cols}${tags}${store}</nav>`;
}

function _scopeSeg(vm) {
  if (!vm.artistName) return '';
  const on = (s) => (vm.scope === s ? ' is-on' : '');
  return `<div class="fl-scope-seg" role="group" aria-label="Whose files">`
    + `<button type="button" class="${on('artist').trim()}" data-action="files-scope" data-scope="artist" aria-pressed="${vm.scope === 'artist'}">${artistMark(vm.artistName, 18)}<span>${escapeHtml(vm.artistName)}</span></button>`
    + `<button type="button" class="${on('all').trim()}" data-action="files-scope" data-scope="all" aria-pressed="${vm.scope === 'all'}">${icon('users', { size: 14 })}<span>All artists</span></button>`
    + `</div>${infoTip(SCOPE_TIP)}`;
}

function _toolbar(vm) {
  const chips = vm.mode === 'search' || vm.mode === 'deleted' ? ''
    : `<span class="fl-chip-gap" aria-hidden="true"></span>${vm.chips.map((c) => `<button type="button" class="fl-fchip${c.on ? ' is-on' : ''}" data-action="files-chip" data-chip="${escapeHtml(c.id)}" aria-pressed="${c.on}"${c.short ? ` aria-label="${escapeHtml(c.label)}"` : ''}>${c.short ? `<span class="fl-cl">${escapeHtml(c.label)}</span><span class="fl-cs" aria-hidden="true">${escapeHtml(c.short)}</span>` : escapeHtml(c.label)}</button>`).join('')}`;
  const sc = vm.mode === 'search' && vm.searchScope
    ? `<span class="fl-sscope" role="group" aria-label="Search in"><button type="button" class="${vm.searchScope.on ? '' : 'is-on'}" data-action="files-search-in" data-in="all" aria-pressed="${!vm.searchScope.on}">Everywhere</button>`
      + `<button type="button" class="${vm.searchScope.on ? 'is-on' : ''}" data-action="files-search-in" data-in="col" aria-pressed="${vm.searchScope.on}">${escapeHtml(vm.searchScope.name)}</button></span>` : '';
  const count = vm.mode === 'search' ? `<span class="fl-tb-r">${sc}${searchCount(vm.search)}</span>` : '';
  return `<div class="fl-chips">${_scopeSeg(vm)}${chips}${count}</div>`;
}

function _header(vm) {
  const clear = vm.query ? `<button type="button" class="fl-clear" data-action="files-search-clear" aria-label="Clear search">${icon('x', { size: 12 })}</button>` : '<kbd class="fl-kbd">⌘F</kbd>';
  const grids = !vm.empty && (vm.mode === 'library' || vm.mode === 'list' || vm.mode === 'browse');
  const list = vm.layout === 'list';
  const lay = grids
    ? `<span class="fl-lay" role="group" aria-label="View as"><button type="button" class="${list ? '' : 'is-on'}" data-action="files-layout" data-layout="grid" aria-pressed="${!list}" aria-label="Covers">${icon('grid', { size: 15 })}</button>`
      + `<button type="button" class="${list ? 'is-on' : ''}" data-action="files-layout" data-layout="list" aria-pressed="${list}" aria-label="List">${icon('list', { size: 15 })}</button></span>` : '';
  const zoom = grids && !list
    ? `<label class="fl-zoom" title="Cover size"><span class="fl-zs" aria-hidden="true"></span><input type="range" min="0" max="2" step="1" value="${vm.zoom}" data-action="files-zoom" aria-label="Cover size"><span class="fl-zl" aria-hidden="true"></span></label>` : '';
  // Recently deleted adds nothing: its header is the search field only (as drawn).
  const add = vm.mode === 'deleted' || vm.empty ? '' : `<button type="button" class="btn primary fl-addb" data-action="files-add">${icon('plus', { size: 14 })}<span>Add files</span></button>`;
  return `<header class="fl-head"><div class="fl-titles"><h1 class="fl-h1">${escapeHtml(vm.title)}</h1></div>`
    + `<div class="fl-tools"><label class="fl-search${vm.query ? ' is-q' : ''}">${icon('search', { size: 15 })}`
    + `<input type="search" id="fl-q" value="${escapeHtml(vm.query)}" placeholder="Search names, tags and text" data-action="files-search" aria-label="Search files" autocomplete="off" spellcheck="false">${clear}</label>`
    + `${zoom}${lay}${add}</div></header>`;
}

function _empty() {
  const kinds = [
    { fts: [['JPG', 'jpg'], ['PNG', 'png'], ['HEIC', 'heic']], t: 'Images', l: 'Covers, photos, flyers and logos' },
    { fts: [['PDF', 'pdf'], ['DOCX', 'docx'], ['EML', 'eml']], t: 'Documents', l: 'One-sheets, riders, bios, booking emails' },
    { fts: [['CSV', 'csv'], ['XLSX', 'xlsx'], ['ICS', 'ics']], t: 'Imports', l: 'History spreadsheets and calendars, with Undo' },
  ];
  return `<div class="fl-empty fl-panel"><div class="fl-well" aria-hidden="true"><span class="fl-stack">`
    + `<span class="fl-st fl-st--1"></span><span class="fl-st fl-st--2"><span class="fl-docprev">${ftBadge({ label: 'PDF', kind: 'pdf' })}<i></i><i></i><i class="s"></i></span></span>`
    + `<span class="fl-st fl-st--3">${ftBadge({ label: 'CSV', kind: 'csv' })}</span></span>${icon('upload', { size: 18 })}</div>`
    + '<p class="fl-empty-t">Drop files anywhere</p><p class="fl-empty-l">Or onto a release or a show, and they go straight there.</p>'
    + `<div class="fl-empty-a"><button type="button" class="btn primary" data-action="files-add">${icon('plus', { size: 14 })}<span>Add files</span></button></div>`
    + `<div class="fl-kinds">${kinds.map((k) => `<div class="fl-kind fl-card"><span class="fl-kind-ft">${k.fts.map(([l, c]) => ftBadge({ label: l, kind: c })).join('')}</span><b>${escapeHtml(k.t)}</b><span>${escapeHtml(k.l)}</span></div>`).join('')}</div>`
    + `<p class="fl-refuse">Not accepted: apps, archives, audio, video, and anything over 50 MB ${infoTip(REFUSE_TIP)}</p></div>`;
}

function _main(vm) {
  if (vm.loading) return '<div class="fl-skel" aria-busy="true"><span></span><span></span><span></span></div>';
  if (vm.empty) return _empty();
  const err = vm.error ? `<p class="fl-err" role="status">${escapeHtml(vm.error)}</p>` : '';
  switch (vm.mode) {
    case 'search': return `${err}${_toolbar(vm)}${renderSearch(vm.search)}`;
    case 'deleted': return `${err}${_toolbar(vm)}${renderDeleted(vm.deleted)}`;
    case 'attention': return `${err}${_toolbar(vm)}${vm.attention.groups.length ? renderAttention(vm.attention, { full: true }) : '<p class="fl-none-l">Every file has an artist and a type.</p>'}`;
    case 'browse': return `${err}${_toolbar(vm)}${renderGroups(vm.groups, { zoom: vm.zoom, layout: vm.layout })}`;
    case 'list': {
      const l = vm.list;
      const n = typeof l.total === 'number' ? l.total : null;
      const body = `${renderImages(l.images, { zoom: vm.zoom, all: true, layout: vm.layout })}${renderDocs(l.docs)}` || '';
      return `${err}${_toolbar(vm)}<section class="fl-sec">${sectionHead(l.title, n, { showAll: false })}${body || '<p class="fl-none-l">Nothing here.</p>'}</section>`;
    }
    default: {
      const imgs = vm.images.length ? `<section class="fl-sec">${sectionHead('Covers & photos', vm.imageCount, { chip: 'images' })}${renderImages(vm.images, { zoom: vm.zoom, layout: vm.layout })}</section>` : '';
      const docs = vm.docs.length ? `<section class="fl-sec">${sectionHead('Documents', vm.docCount, { chip: 'documents' })}${renderDocs(vm.docs)}</section>` : '';
      const none = !imgs && !docs ? `<p class="fl-none-l">${vm.scope === 'artist' ? `No files for ${escapeHtml(vm.artistName)} yet.` : 'No files yet.'}</p>` : '';
      return `${err}${_toolbar(vm)}${renderAttention(vm.attention)}${imgs}${docs}${none}`;
    }
  }
}

export function renderFilesPage(vm) {
  const insp = vm.hasInspector ? renderInspector(vm.selected, { deleted: vm.mode === 'deleted', similar: vm.similar }) : '';
  return `<div class="fl-page" data-screen="files"><div class="fl-wrap-o">${_header(vm)}`
    + `<div class="fl-wrap${vm.hasInspector ? ' has-insp' : ''}">${_rail(vm)}<div class="fl-main" role="region" aria-label="${escapeHtml(vm.title)}">${_main(vm)}</div>${insp}</div></div></div>`;
}
