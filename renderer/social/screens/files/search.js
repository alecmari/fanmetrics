// screens/files/search.js — search results (1.7 U8). Counts only what it
// lists: "N matches" = in the name + tagged + artist or release + in the text;
// each file sits in the one group that says why it matched. Recently deleted is its own
// line, never counted. Matches are highlighted from main's ranges (text) or a
// plain find in the name; every piece is escaped, no HTML comes from the query.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip } from '../../components/figure-kit.js';
import { ftBadge } from '../../components/files-card.js';
import { ownerMark, selAttrs, selClass, selHint } from './grid.js';

export const SEARCH_TIP = 'Matches count only the files listed here. A PDF matches on its first page’s text; a scanned PDF matches by name only.';

function _parts(parts) {
  return (parts || []).map((p) => (p.hit ? `<mark>${escapeHtml(p.text)}</mark>` : escapeHtml(p.text))).join('');
}

function _row(f, { text = false, via = false } = {}) {
  const meta = [f.belongsTo, f.typeLabel, f.added].filter(Boolean);
  if (text && f.firstPage) meta.push('In the first page’s text');
  if (!text && f.badge.kind === 'pdf' && !f.hasText) meta.push('scanned, name only');
  const tags = !text ? f.tags.slice(0, 1).map((t) => `<span class="fl-tag">${escapeHtml(t)}</span>`).join('') : '';
  const sub = via && f.via
    ? `<small>${ownerMark(f.owner, 14)}<span>${_parts(f.viaParts)}${escapeHtml([f.typeLabel, f.added].filter(Boolean).map((x) => ` · ${x}`).join(''))}</span></small>`
    : `<small>${ownerMark(f.owner, 14)}<span>${escapeHtml(meta.join(' · '))}</span></small>`;
  return `<li class="fl-sr${selClass(f)}">`
    + `<button type="button" class="fl-sr-b" ${selAttrs(f)} data-file-open draggable="true" data-file-drag>`
    + `${ftBadge(f.badge)}<span class="fl-dn"><span class="fl-nm">${text ? escapeHtml(f.name) : _parts(f.parts)}</span>`
    + sub
    + (text && f.snippet ? `<span class="fl-snip">…${_parts(f.snippet)}…</span>` : '')
    + `</span>${tags}${selHint(f)}</button></li>`;
}

export function renderSearch(vm) {
  if (!vm.ok) return `<p class="fl-none-l">${escapeHtml(vm.error || 'Search couldn’t run.')}</p>`;
  const tagLine = vm.tags.length
    ? `<div class="fl-tagmatch"><span class="fl-sh0">Tag</span>${vm.tags.map((t) => `<button type="button" class="fl-tag fl-tag--big" data-action="files-tag" data-tag="${escapeHtml(t.name)}"><span>${_parts(t.parts)}</span><span class="fl-n">${escapeHtml(String(t.count ?? ''))}</span></button>`).join('')}`
      + (vm.tagNote ? `<span class="fl-sh0 fl-sh0--l">${escapeHtml(vm.tagNote)}</span>` : '') + '</div>' : '';
  const sec = (title, rows, opts) => (rows.length
    ? `<section class="fl-sec"><header class="fl-sec-h"><h2 class="fl-h2">${escapeHtml(title)}<span class="fl-n">${rows.length}</span></h2></header>`
      + `<ul class="fl-card fl-sres" role="list">${rows.map((f) => _row(f, opts)).join('')}</ul></section>` : '');
  const none = !vm.total ? '<p class="fl-none-l">No files match.</p>' : '';
  const del = vm.deletedCount
    ? `<button type="button" class="fl-more" data-action="files-view" data-view="deleted">${icon('trash', { size: 13 })}<span>${escapeHtml(`Also ${vm.deletedCount} in Recently deleted`)}</span>${icon('chevron-right', { size: 13 })}</button>` : '';
  return `${tagLine}${sec('In the name', vm.name)}${sec('Tagged', vm.tagged)}${sec('Artist or release', vm.other, { via: true })}`
    + `${sec('In the text', vm.text, { text: true })}${none}${del}`;
}

export function searchCount(vm) {
  if (!vm || !vm.ok) return '';
  return `<span class="fl-scope-n"><b>${escapeHtml(String(vm.total))}</b> ${vm.total === 1 ? 'match' : 'matches'}</span>${infoTip(SEARCH_TIP)}`;
}
