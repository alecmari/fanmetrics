// overlays/drop/sheet.js — the drop sheet (1.7 U9): one file ("Looks like…")
// or many (figures, rows, Not added). Every number is read from counts(rows),
// so "N to add" in the header and "Add N" on the button are the same number.
// HTML strings; every value escaped.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip, artistAvatar } from '../../components/figure-kit.js';
import { ftBadge } from '../../components/files-card.js';
import { selectWidget } from '../../components/dropdown.js';
import {
  counts, visibleRows, belongsOptions, belongsValue, belongsLabel, belongsArtist, typeOptions, typeLabelOf, reasonChips, noSpaceVM,
} from '../../adapters/drop-adapter.js';
import { addRow, noRow } from './rows.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function _foot(c, { busy = false, single = false } = {}) {
  const then = c.imports ? `<span class="dp-then">${escapeHtml(`then ${plural(c.imports, 'import', 'imports')} to check`)}</span>` : '';
  const label = single || c.toAdd === 0 ? 'Add' : `Add ${c.toAdd}`;
  const none = c.toAdd === 0 && c.imports === 0;
  const disabled = none || busy;
  // With nothing to add but an import ticked, the button opens the import.
  const btnLabel = c.toAdd === 0 && c.imports ? 'Check import' : label;
  const why = none && !busy ? ' title="Tick a file to add it"' : '';
  return `<footer class="dp-foot"><span class="dp-where">${icon('check', { size: 14 })}<span>Copied into the app · stays on this Mac</span></span>`
    + `<span class="dp-foot-r">${then}<button type="button" class="btn" data-action="drop-cancel">Cancel</button>`
    + `<button type="button" class="btn primary dp-add" data-action="drop-add-all"${disabled ? ' disabled' : ''}${why}${busy ? ' aria-busy="true"' : ''}>${escapeHtml(busy ? 'Adding…' : btnLabel)}</button></span></footer>`;
}

function _x() {
  return `<button type="button" class="dp-x" data-action="drop-cancel" aria-label="Close">${icon('close', { size: 18 })}</button>`;
}

function _banner(b) {
  if (!b) return '';
  const vm = noSpaceVM(b, b.addedCount || 0);
  return `<div class="dp-banner" role="alert">${icon('alert-triangle', { size: 16 })}<div class="dp-banner-t"><b>${escapeHtml(vm.head)}</b><span>${escapeHtml(vm.line)}</span></div>`
    + `<span class="dp-banner-r"><button type="button" class="dp-link" data-action="drop-open-storage">Settings › Data &amp; backups</button>`
    + `<button type="button" class="btn btn-sm" data-action="drop-retry-all">Retry</button></span></div>`;
}

const FIGS = Object.freeze([
  { key: 'add', cls: 'is-add', ic: 'plus', count: 'toAdd', one: 'to add', many: 'to add' },
  { key: 'csv', cls: 'is-next', ic: 'arrow-right', count: 'imports', one: 'import to check', many: 'imports to check' },
  { key: 'already', cls: 'is-link', ic: 'link', count: 'already', one: 'already here', many: 'already here' },
  { key: 'no', cls: 'is-no', ic: 'x', count: 'notAdded', one: 'not added', many: 'not added' },
]);

function _figs(c, filter) {
  const figs = FIGS.filter((f) => f.key === 'add' || c[f.count] > 0).map((f) => {
    const n = c[f.count];
    const on = filter === f.key;
    return `<button type="button" class="dp-fig ${f.cls}${on ? ' is-cur' : ''}" data-action="drop-filter" data-filter="${f.key}" aria-pressed="${on ? 'true' : 'false'}">`
      + `<span class="dp-fig-ic">${icon(f.ic, { size: 13 })}</span><b>${n}</b><span>${escapeHtml(n === 1 ? f.one : f.many)}</span></button>`
      + (f.key === 'add' ? infoTip('Ticked files only. A file with no artist starts unticked; tick it to send it to Needs attention in Files.', { label: 'To add' }) : '');
  }).join('');
  const all = filter ? '<button type="button" class="dp-link dp-showall" data-action="drop-filter" data-filter="">Show all</button>' : '';
  return `<div class="dp-figs">${figs}${all}</div>`;
}

function _inspector(row, labels, targetLabel) {
  if (!row) return '<aside class="dp-insp" data-scroll-preserve="drop-insp" aria-label="Selected file"></aside>';
  const chips = row.kind === 'add' ? reasonChips(row, { targetLabel }) : [];
  const where = row.kind === 'add' ? belongsLabel(row, labels) : '';
  return `<aside class="dp-insp" data-scroll-preserve="drop-insp" aria-label="Selected file"><div class="dp-insp-card">${ftBadge(row.badge, { size: 'lg' })}`
    + `<div class="dp-insp-h"><b>${escapeHtml(row.name)}</b><span>${escapeHtml(row.sub || '')}</span></div>`
    + (row.kind === 'add' ? `<dl class="dp-insp-dl"><dt>Type</dt><dd>${escapeHtml(typeLabelOf(row.type))}</dd><dt>Belongs to</dt><dd>${escapeHtml(where || 'No artist yet')}</dd></dl>` : '')
    + '</div>'
    + (chips.length ? `<h3 class="dp-insp-k">Why this guess</h3><div class="dp-whys dp-whys--col">${chips.map((c) => `<span class="dp-why">${escapeHtml(c)}</span>`).join('')}</div>` : '')
    + '</aside>';
}

function _multi(s, labels) {
  const rows = Array.isArray(s.rows) ? s.rows : [];
  const c = counts(rows);
  const shown = visibleRows(rows, s.filter || '');
  const adds = shown.filter((r) => r.kind !== 'no');
  const nos = shown.filter((r) => r.kind === 'no');
  const addable = rows.filter((r) => r.kind === 'add').length;
  const title = plural(c.dropped, 'file dropped', 'files dropped');
  const second = c.attachments ? `<span class="dp-mut">${escapeHtml(`+${plural(c.attachments, 'attachment', 'attachments')} found in the email`)}</span>` : '';
  const artists = Array.isArray(labels.artists) ? labels.artists : [];
  const bulk = addable > 1 && !s.filter
    ? `<div class="dp-bulk"><span>For all ticked</span>${selectWidget('drop-bulk-artist', [{ value: '', label: 'Artist…' }, ...artists.map((a) => ({ value: `a:${a.id}`, label: String(a.name || 'Artist') })), { value: 'org', label: labels.orgName ? `Shared · ${labels.orgName}` : 'Shared' }], '', { ariaLabel: 'Artist for every ticked file', size: 'sm' })}<span class="dp-mut dp-bulk-r">Each menu can be changed per file</span></div>`
    : '';
  const head = adds.length ? '<div class="dp-rh" aria-hidden="true"><span></span><span></span><span>File</span><span>Type</span><span>Belongs to</span><span></span></div>' : '';
  const sel = rows.find((r) => r.id === s.selectedId) || rows.find((r) => r.kind === 'add') || null;
  const noHead = nos.length ? `<div class="dp-sec${adds.length ? '' : ' is-first'}">${icon('x', { size: 14 })}<span>Not added</span><b>${nos.length}</b></div>` : '';
  const junkWhat = c.junkNames && c.junkNames.length ? ` (${c.junkNames.join(', ')}${c.junk > c.junkNames.length ? ', …' : ''})` : '';
  const junk = c.junk && (!s.filter || s.filter === 'no') ? `<p class="dp-junk">${escapeHtml(plural(c.junk, 'system file skipped', 'system files skipped') + junkWhat)}</p>` : '';
  const empty = !shown.length ? '<p class="dp-junk">Nothing here.</p>' : '';
  const list = `${head}${adds.map((r, i) => addRow(r, { labels, selectedId: sel && sel.id, i })).join('')}${noHead}${nos.map((r, i) => noRow(r, { i })).join('')}${junk}${empty}`;
  return `<section class="dp-sheet dp-sheet--m" role="dialog" aria-modal="true" aria-labelledby="dp-title" data-modal-stop>`
    + `<header class="dp-head"><div class="dp-tt"><h2 id="dp-title" class="dp-h2">${escapeHtml(title)}</h2>${second}</div>${_figs(c, s.filter || '')}${_x()}</header>`
    + `${_banner(s.banner)}${bulk}`
    + `<div class="dp-body${s.filter ? ' is-filtered' : ''}"><div class="dp-list" data-scroll-preserve="drop-list">${list}</div>${_inspector(sel, labels, s.targetLabel)}</div>`
    + `${_foot(c, { busy: s.phase === 'adding' })}</section>`;
}

function _who(r, labels) {
  const who = belongsArtist(r, labels);
  return who ? artistAvatar(who, 20) : '';
}

function _single(s, labels) {
  const r = s.rows.find((x) => x.kind === 'add');
  const c = counts(s.rows);
  const where = belongsLabel(r, labels);
  const chips = reasonChips(r, { targetLabel: s.targetLabel });
  const status = r.status && r.status !== 'no-artist'
    ? `<p class="dp1-st">${escapeHtml(r.statusLabel)}${infoTip(r.statusTip || '', { label: r.statusLabel })}</p>` : '';
  const why = (chips.length ? `<span class="dp-why is-sug">Suggested</span>${chips.map((x) => `<span class="dp-why">${escapeHtml(x)}</span>`).join('')}` : '')
    + infoTip('The type and the place come from where you dropped it, its name and its first page. Change either before adding.', { label: 'Why this guess' });
  const look = where ? `${typeLabelOf(r.type)} for ${where}` : typeLabelOf(r.type);
  const tick = r.ticked ? '' : '<p class="dp1-st is-warn">Pick an artist, or Add sends it to Needs attention in Files.</p>';
  return `<section class="dp-sheet dp-sheet--s" role="dialog" aria-modal="true" aria-labelledby="dp-title" data-modal-stop>${_x()}`
    + `<div class="dp1"><div class="dp1-prev"><div class="dp-paper">${ftBadge(r.badge, { size: 'lg' })}</div>`
    + `<div class="dp1-f"><span>${escapeHtml(r.name)}</span><small>${escapeHtml(r.sub || '')}</small></div></div>`
    + `<div class="dp1-m"><h2 id="dp-title" class="dp-h2 dp1-look"><span class="dp-mut">Looks like:</span> ${escapeHtml(look)}</h2>`
    + `<div class="dp-whys">${why}</div>${status}${tick}`
    + `<div class="dp1-fields"><label class="dp-field"><span>Type</span>${selectWidget('drop-set-type', typeOptions(), r.type, { ariaLabel: 'Type', dataAttrs: { row: r.id } })}</label>`
    + `<label class="dp-field"><span>Belongs to</span><span class="dp-cell-b">${_who(r, labels)}${selectWidget('drop-set-belongs', belongsOptions(r, labels), belongsValue(r), { ariaLabel: 'Belongs to', dataAttrs: { row: r.id } })}</span></label></div></div>`
    + `<aside class="dp1-have">${_alreadyHas(s, labels)}</aside></div>`
    + `${_banner(s.banner)}${_foot({ ...c, toAdd: 1 }, { busy: s.phase === 'adding', single: true })}</section>`;
}

// Wide screens: what the drop target already holds (from its Files card read).
function _alreadyHas(s, labels) {
  const have = Array.isArray(s.targetHas) ? s.targetHas : null;
  if (!s.targetLabel || !have) return '';
  const rows = have.length
    ? have.slice(0, 6).map((f) => `<li class="dp1-hf">${ftBadge(f.badge)}<span>${escapeHtml(f.name)}</span></li>`).join('')
    : '<li class="dp1-hf is-miss">No files yet</li>';
  return `<h3 class="dp-insp-k">${escapeHtml(`${s.targetLabel} already has`)}</h3><ul class="dp1-hl" role="list">${rows}</ul>`;
}

function _staging(s) {
  const pct = s.total ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0;
  const line = s.total ? `Checking ${Math.min(s.done + 1, s.total)} of ${s.total}…` : 'Checking…';
  return `<section class="dp-sheet dp-sheet--s dp-wait" role="dialog" aria-modal="true" aria-labelledby="dp-title" aria-busy="true" data-modal-stop>`
    + `<h2 id="dp-title" class="dp-h2">${escapeHtml(line)}</h2><div class="dp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>`
    + '<p class="dp-mut">Nothing is added until you press Add.</p>'
    + '<footer class="dp-foot dp-foot--bare"><span></span><span class="dp-foot-r"><button type="button" class="btn" data-action="drop-cancel">Cancel</button></span></footer></section>';
}

function _error(s) {
  return `<section class="dp-sheet dp-sheet--s dp-wait" role="alertdialog" aria-modal="true" aria-labelledby="dp-title" data-modal-stop>${_x()}`
    + `<h2 id="dp-title" class="dp-h2">The drop couldn’t be read</h2><p class="dp-mut">${escapeHtml(s.error || 'Try again.')}</p>`
    + '<footer class="dp-foot dp-foot--bare"><span></span><span class="dp-foot-r"><button type="button" class="btn" data-action="drop-cancel">Close</button></span></footer></section>';
}

/** The whole sheet layer for state.dropSheet (or '' when closed). */
export function renderSheet(s, labels = {}) {
  if (!s || typeof s !== 'object' || !s.phase) return '';
  let body;
  if (s.phase === 'staging') body = _staging(s);
  else if (s.phase === 'error') body = _error(s);
  else {
    const rows = Array.isArray(s.rows) ? s.rows : [];
    const onlyOne = rows.length === 1 && rows[0].kind === 'add' && !rows[0].depth && rows[0].status !== 'already';
    body = onlyOne ? _single(s, labels) : _multi(s, labels);
  }
  return `<div class="dp-layer"><div class="dp-scrim" aria-hidden="true"></div>${body}</div>`;
}
