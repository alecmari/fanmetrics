// screens/music/catalog-compact.js — UNIT U2.4, the Streaming workbench's
// DENSE CATALOG LISTING (the `catalogViewMode === 'compact'` form).
//
// WHAT THIS REPLACES, AND WHY IT EXISTS AT ALL
// ────────────────────────────────────────────
// Audit finding (Compact): "Music Compact mounts the former catalog overview/
// table as a full second composition inside the center pane — visible
// migration residue." That was literal: `_renderCatalogSection`'s compact
// branch returned `catalogHtml` — the VERBATIM `data-recompose="catalog-
// releases"` slice of the pre-merge Discography page — so the centre pane
// carried a second `section()` with its OWN title ("Releases"), its OWN count
// note, its OWN sort `select()` and its OWN "Group" button, stacked directly
// under the workbench's `.mc-toolbar`, which already carried a sort select of
// its own. Two toolbars, two sort controls, one list.
//
// This module is the same list in the workbench's own grammar: ONE toolbar
// (owned by the host, shared with cards mode), one dense row rail, no nested
// page chrome. Every ACTION is the existing one, unchanged — `open-release`,
// `discography-toggle-group`, `discography-select-toggle`,
// `discography-toggle-pick`, `discography-group-type`, `discography-group-name`,
// `discography-group-create`, `discography-ungroup` — so nothing downstream in
// screens/music/catalog/handlers.js is rewritten to land this.
//
// SCOPE-LOSS: none. Every datum the retired legacy Releases section printed —
// title, meta, album chip, "↑ fastest", source badge, total, weekly delta +
// absolute, trend spark, per-source glyphs, group rollups, member rows,
// select-mode picks and the group bar — is printed here. The only things that
// do NOT survive are the DUPLICATE controls (the second sort select) and the
// nested page furniture (the section shell, its title and its count note); the
// count is restated on the toolbar row instead. See the unit's ledger.
//
// Renderer law: vanilla ESM, pure string render, no DOM, no fetch, delegated
// `data-action` only, every interpolated value escaped.
import { escapeHtml, resolveArtworkUrl } from '../../lib.js';
import { coverSlot } from '../../cover-slots.js';
import { icon } from '../../icons.js';
import { releaseDeepLinkHref } from '../../core/drill-stack.js';
import { infoTip } from '../../components/figure-kit.js';
import { serviceBar, barSegments, serviceLogo, serviceBrandColor, serviceSentence } from '../../components/service-viz.js';
import { fmtCount, fmtDay } from '../../lib/passport-format.js';
import { sortReleases, activePlatformFilter, PLATFORM_FILTER_ALL, foldCatalog, versionsInfo, parseSort, resolveSort } from './catalog/adapter.js';
import { releaseGainAttrs, releaseTotalAttrs } from './catalog/release-num.js';
import { numAttrs } from '../../components/number-menu.js';
import * as kit from '../../components/kit/index.js';
import { versionsOpen } from '../../adapters/music-versions.js';
import { availablePlatforms } from './catalog/report-model.js';
import { streamsFacts, factsFor, factsText, breakdownChips } from './catalog/report-model.js';
import { writerOnly, ownerDataOnly } from '../../state/collect-role.js';

// 154-6 A1: a cover SLOT — one root element per branch, so a resolving cover
// repaints this mark instead of the whole app.
function _mark(r, mediaCache) {
  return coverSlot(r.artworkUrl, () => _markTile(r, mediaCache || {}), mediaCache);
}
function _markTile(r, mediaCache) {
  const resolved = resolveArtworkUrl(r.artworkUrl, mediaCache);
  if (resolved) {
    return `<span class="mus-cmark" aria-hidden="true" style="background-image:url('${escapeHtml(resolved)}')"></span>`;
  }
  return `<span class="mus-cmark mus-cmark--none" aria-hidden="true">${escapeHtml(String(r.title || '').slice(0, 2).toUpperCase())}</span>`;
}

// numbers-17 U3 (owner ruling 2026-10-12): the List view leads with the
// COMBINED streams gained (each service over its own window, summed) and the
// combined lifetime total, with the per-service breakdown as a line under the
// title. Spotify's own 7-day figure stays as a labelled cross-check column and
// ranks nothing; the rows are ordered by the same facts they print.
function _rowOf(r, report) {
  if (!report || !Array.isArray(report.rows)) return null;
  return report.rows.find((x) => x.id === String(r.id)) || null;
}

function _facts(r, row, plat) {
  const base = r && r.streams !== undefined ? r.streams : (row && row.streams !== undefined ? row.streams : streamsFacts(r));
  return factsFor(base, plat);
}

// One accessible name per row: the cells inside are decorative once the row
// itself is named.
function _rowName(r, row, f) {
  const parts = [r.title];
  if (r.isGroup) parts.push(r.meta);
  const t = f ? factsText(f) : null;
  if (t) {
    if (f.gain != null) parts.push([t.gainStreams, t.services, t.span, t.rate, t.tracks].filter(Boolean).join(' '));
    else parts.push(t.noGain);
    if (f.scope === 'all') {
      const chips = breakdownChips(f);
      if (chips.length) parts.push(`by service: ${chips.map((c) => (c.included ? `${c.label} ${c.value} over ${c.span}` : `${c.label} ${c.reason}`)).join(', ')}`);
    }
    if (t.lifetime != null) parts.push(`${t.lifetime} streams in total${t.lifeServices ? ` ${t.lifeServices}` : ''}${t.lifeTracks ? `, ${t.lifeTracks}` : ''}${t.lifeThrough ? `, ${t.lifeThrough}` : ''}`);
  }
  if (row && row.week) parts.push(`Spotify’s own 7-day figure, a cross-check only: ${fmtCount(row.week.n)} to ${fmtDay(row.week.day)}`);
  return parts.filter(Boolean).join(', ');
}

const _dash = (why) => `<span class="mus-cdash" title="${escapeHtml(why)}"><span aria-hidden="true">—</span></span>`;

// VISUAL-FIRST-17 (owner 2026-10-12): the row's per-service line is a thin
// stacked bar (each service's own gain, in its paint colour) beside the service
// LOGOS, a left-out one dimmed and a lagging one ringed, with "n/m" only when a
// service is not counted. The words ride in the hover title, and the row's
// aria-label (_rowName) keeps every service, its window and its reason.
// The logos read in the bar's order and carry a tick in their segment's paint
// colour, so a segment is identified without a legend (VISUAL-FIRST-17). A
// service with no segment (left out / no gain) has a dashed neutral tick and a
// dimmed logo; a lagging one keeps its ring. Words: the group's aria-label and
// each logo's title.
function _keyedLogos(chips, counted, keyed) {
  const segs = barSegments(chips);
  const ordered = [...segs.map((s) => s.item), ...chips.filter((c) => !segs.some((s) => s.item === c))];
  const out = chips.filter((c) => !c.included);
  const aria = `Services counted: ${counted} of ${chips.length}`
    + (out.length ? `; left out: ${out.map((c) => `${c.label || c.platform}${c.reason ? ` (${c.reason})` : ''}`).join(', ')}` : '');
  // Three encodings only: the logo, a tick in its segment's colour (only where
  // a bar is drawn and the service has a segment), and a dim + dashed ring for
  // a service left out. A counted service that gained nothing is a plain logo.
  const logos = ordered.map((c) => {
    const hasSeg = keyed && segs.some((s) => s.item === c);
    const color = hasSeg ? serviceBrandColor(c.platform, c.label) : 'transparent';
    return `<span class="mus-cvk${hasSeg ? '' : ' mus-cvk--none'}" style="--sv-c:${color}">`
      + serviceLogo(c.platform, { size: 14, label: c.label, dim: c.included === false, state: c.state, title: serviceSentence(c) })
      + '</span>';
  }).join('');
  const n = counted < chips.length ? `<span class="sv-cov-n n sv-cov-n--part" aria-hidden="true">${counted}/${chips.length}</span>` : '';
  return `<span class="sv-cov" role="group" aria-label="${escapeHtml(aria)}"><span class="sv-cov-logos">${logos}</span>${n}</span>`;
}

function _breakdownLine(f) {
  if (!f || f.scope !== 'all') return '';
  const chips = breakdownChips(f);
  if (!chips.length) return '';
  const counted = chips.filter((c) => c.included).length;
  const title = chips.map((c) => c.title).join('\n');
  const drawn = barSegments(chips).length > 1;
  const bar = drawn
    ? serviceBar(chips, { legend: false, tip: false, size: 14, label: 'Streams gained by service', cls: 'mus-cvf-bar' })
    : '';
  const cov = _keyedLogos(chips, counted, drawn);
  return `<span class="mus-cmeta mus-cvf" aria-hidden="true" title="${escapeHtml(title)}">${bar}${cov}</span>`;
}

// Set by renderCatalogCompact for the duration of one synchronous render.
let _shared = { multi: '', one: '' };

// A row's window class: a combined figure over several services has a ragged
// range (7–15 days); a one-service figure is that service's own window.
function _spanClass(f) {
  if (!f || f.scope !== 'all') return 'one';
  return breakdownChips(f).filter((c) => c.included).length > 1 ? 'multi' : 'one';
}

function _cells(r, mediaCache, row, plat, versionOf = null) {
  const f = _facts(r, row, plat);
  const t = f ? factsText(f) : null;
  const gWords = t ? [t.services, t.span, t.rate, t.tracks].filter(Boolean).join(' · ') : '';
  const spanTxt = t && t.span ? t.span.replace(/^over /, '') : '';
  // The window most rows share is said once (column ⓘ); the suffix stays only on a row that differs.
  const gain = f && f.gain != null
    ? (spanTxt && spanTxt === _shared[_spanClass(f)]
      ? `<span class="mus-cgain" title="${escapeHtml(gWords)}">${escapeHtml(t.gain)}</span>`
      : `${escapeHtml(t.gain)}<span class="mus-cpart" title="${escapeHtml(gWords)}">${escapeHtml(spanTxt)}</span>`)
    : _dash(t ? t.noGain : (row && row.upcoming ? 'Not out yet' : 'No streaming reading yet'));
  const all = t && t.lifetime != null
    ? `${escapeHtml(t.lifetime)}${t.lifeTracks ? `<span class="mus-cpart">${escapeHtml(t.lifeTracks.replace(' tracks', ''))}</span>` : ''}`
    : _dash('No streaming reading yet');
  const own = row && row.week
    ? `${escapeHtml(fmtCount(row.week.n))}${row.week.partial ? `<span class="mus-cpart">${escapeHtml(`${row.week.partial.n} of ${row.week.partial.of}`)}</span>` : ''}`
    : _dash(row && row.upcoming ? 'Not out yet' : 'No Spotify 7-day figure');
  const usual = row && row.usual && row.usual.ok ? escapeHtml(fmtCount(Math.round(row.usual.median))) : _dash('Not enough history for a usual week');
  return `
    ${_mark(r, mediaCache)}
    <span class="mus-ctitle">
      <span class="mus-ctitle-t">${escapeHtml(String(r.title || ''))}</span>
      <span class="mus-cmeta">${escapeHtml(String(r.meta || ''))}${r.albumName ? ` · ${escapeHtml(String(r.albumName))}` : ''}</span>
      ${versionOf ? `<span class="mus-cverof">version of “${escapeHtml(String(versionOf.title || 'Untitled release'))}”</span>` : ''}
      ${_breakdownLine(f)}
    </span>
    <span class="mus-cnum">${gain}</span>
    <span class="mus-cnum mus-cnum--2">${all}</span>
    <span class="mus-cnum" title="Spotify’s own 7-day figure: a cross-check only, not part of the streams gained">${own}</span>
    <span class="mus-cnum mus-cnum--2">${usual}</span>`;
}

function _pickRow(r, mediaCache, picked, report = null, plat = null) {
  const row = _rowOf(r, report);
  return `
    <button type="button" class="mus-crow mus-crow--pick${picked ? ' is-picked' : ''}"
      data-action="discography-toggle-pick" data-release-id="${escapeHtml(String(r.id))}"
      aria-pressed="${picked ? 'true' : 'false'}"
      aria-label="${escapeHtml(`${_rowName(r, row, _facts(r, row, plat))}, ${picked ? 'selected' : 'not selected'}`)}">
      <span class="mus-cpick" aria-hidden="true">${picked ? icon('check', { size: 12 }) : ''}</span>
      ${_cells(r, mediaCache, row, plat)}
      <span class="mus-cchev" aria-hidden="true"></span>
    </button>`;
}

function _inertGroupRow(r, mediaCache, report = null, plat = null) {
  return `
    <div class="mus-crow mus-crow--group mus-crow--inert" aria-disabled="true"
      title="Albums and EPs can't be grouped again">
      ${_cells(r, mediaCache, _rowOf(r, report), plat)}
      <span class="mus-cchev" aria-hidden="true"></span>
    </div>`;
}

// The select-mode bar, in the workbench's own row grammar. Same five controls,
// same actions, same enable rule as the retired `.disc-group-bar`.
function _groupBar(select, releases) {
  const picked = select.picked || {};
  const count = (releases || []).filter((r) => !r.isGroup && picked[r.id]).length;
  const name = select.name || '';
  const type = select.type === 'ep' ? 'ep' : 'album';
  const canCreate = count >= 2 && name.trim().length > 0 && !select.busy;
  const hint = count < 2
    ? 'Pick at least 2 songs'
    : (!name.trim() ? `Name the ${type === 'ep' ? 'EP' : 'album'}` : '');
  return `
    <div class="mus-cgbar" role="region" aria-label="Group releases">
      <span class="mus-cgbar-n"><b>${escapeHtml(String(count))}</b> selected</span>
      <span class="mus-cgbar-k">Group as</span>
      <div class="mus-cgbar-type" role="group" aria-label="Group type">
        <button type="button" class="mus-cgbar-tb${type === 'album' ? ' is-on' : ''}" data-action="discography-group-type" data-type="album" aria-pressed="${type === 'album' ? 'true' : 'false'}">Album</button>
        <button type="button" class="mus-cgbar-tb${type === 'ep' ? ' is-on' : ''}" data-action="discography-group-type" data-type="ep" aria-pressed="${type === 'ep' ? 'true' : 'false'}">EP</button>
      </div>
      <input class="mus-cgbar-name" type="text" data-action="discography-group-name"
        value="${escapeHtml(name)}" placeholder="${type === 'ep' ? 'EP title' : 'Album title'}"
        maxlength="200" aria-label="Group title">
      <button type="button" class="btn primary sm" data-action="discography-group-create"
        ${canCreate ? '' : 'disabled'}${hint ? ` title="${escapeHtml(hint)}"` : ''}>${select.busy ? 'Creating…' : 'Create'}</button>
      <button type="button" class="btn sm" data-action="discography-select-toggle">Cancel</button>
      ${select.error ? `<div class="mus-cgbar-err" role="status">${escapeHtml(String(select.error))}</div>` : ''}
    </div>`;
}

function _windowNote() {
  const { multi, one } = _shared;
  if (!multi && !one) return '';
  if (multi && one && multi === one) return ` (most rows: ${multi}; a row that differs says so)`;
  const parts = [];
  if (multi) parts.push(`${multi} for rows with several services`);
  if (one) parts.push(`${one} for rows with one`);
  return ` (usual window: ${parts.join(', ')}; a row that differs says so)`;
}

// ── List: the mockup's sortable table (1.9 Plan D Releases Task 7, S5) ─────
// One K12 table: Release, Gained, Total so far, Tracks reported, Spotify
// 7-day, Usual week. The headers sort (the one `discography-set-sort` state,
// so Grid and List share it); every number carries the number menu; every
// release row carries Peek. A group row holds its title as a disclosure, its
// members follow as rows with data-member-of (K12 has no nested rows); an
// original's version disclosure (Task 6) sits in its Release cell and its
// opened versions follow as rows with data-version-of.

const OPEN = (id) => `data-action="open-release" data-drill data-drill-mode="descend" data-release-id="${escapeHtml(String(id))}" data-id="${escapeHtml(String(id))}"`;

function _listCover(r, mediaCache) {
  const raw = typeof r.artworkUrl === 'string' ? r.artworkUrl : '';
  return coverSlot(raw, () => {
    const url = resolveArtworkUrl(raw, mediaCache || {});
    return `<span class="mus-lt-cover">${kit.coverTile({ title: r.title || '', artworkUrl: url || '' }, { size: 'sm', box: 24 })}</span>`;
  }, mediaCache || {});
}

const _gapWords = (words) => ({ html: `${kit.gapMark()}${words ? `<span class="mus-lt-why">${escapeHtml(words)}</span>` : ''}` });

function _usualOf(report) {
  const rows = report && Array.isArray(report.rows) ? report.rows : [];
  const map = new Map(rows.map((x) => [String(x.id), x]));
  return (r) => {
    const row = map.get(String(r && r.id));
    return row && row.usual && row.usual.ok ? Math.round(row.usual.median) : null;
  };
}

function _tracksText(cov, f = null) {
  // A count never read is a gap, never "0 of 12" (Number(null) is 0).
  if (!cov || cov.n == null || cov.of == null || !Number.isFinite(Number(cov.of)) || !Number.isFinite(Number(cov.n)) || Number(cov.of) <= 0) return null;
  if (Number(cov.n) === 0 && (!f || f.lifetime == null)) return null;
  return `${fmtCount(Number(cov.n))} of ${fmtCount(Number(cov.of))}`;
}

function _versionsButton(r, versions, sort, plat) {
  const open = versionsOpen(r.id);
  const info = versionsInfo(versions, sort, plat, r.title);
  return `<button type="button" class="kit-btn kit-btn--quiet kit-btn--sm mus-lt-vers" data-action="catalog-versions-toggle"`
    + ` data-id="${escapeHtml(String(r.id))}" aria-expanded="${open ? 'true' : 'false'}"`
    + ` aria-label="${escapeHtml(info.aria)}"><span class="kit-btn__label">${escapeHtml(info.label)}</span></button>`;
}

function _releaseCell(r, mediaCache, { versionOf = null, extra = '' } = {}) {
  const title = String(r.title || '') || 'Untitled release';
  const meta = r.meta && r.meta !== '—' ? `${r.meta}${r.albumName ? ` · ${r.albumName}` : ''}` : (r.albumName || '');
  return {
    html: `<span class="mus-lt-rel">${_listCover(r, mediaCache)}<span class="mus-lt-main">`
      + `<a class="mus-lt-open" ${OPEN(r.id)} href="${escapeHtml(releaseDeepLinkHref(r.id))}"${versionOf ? ` aria-label="${escapeHtml(`${title}, a version of ${versionOf.title || 'Untitled release'}`)}"` : ''}>${escapeHtml(title)}</a>`
      + (meta ? `<span class="mus-lt-meta">${escapeHtml(meta)}</span>` : '')
      + (versionOf ? `<span class="mus-cverof">version of “${escapeHtml(String(versionOf.title || 'Untitled release'))}”</span>` : '')
      + extra
      + '</span></span>',
  };
}

function _groupCell(r, mediaCache, expanded, ctx = {}) {
  const title = String(r.title || '') || 'Untitled release';
  const typeLabel = r.typeLabel || 'Album';
  // R10 m4: Ungroup writes owner data; a reader Mac is offered none.
  const ungroup = ownerDataOnly(ctx, writerOnly(ctx, `<button type="button" class="kit-btn kit-btn--quiet kit-btn--sm" data-action="discography-ungroup" data-group-id="${escapeHtml(String(r.id))}" data-group-title="${escapeHtml(String(r.title || ''))}"><span class="kit-btn__label">Ungroup</span></button>`));
  const acts = expanded
    ? `<span class="mus-lt-acts"><button type="button" class="kit-btn kit-btn--quiet kit-btn--sm" ${OPEN(r.id)}><span class="kit-btn__label">${escapeHtml(`Open ${typeLabel} page`)}</span></button>`
      + `${ungroup}</span>`
    : '';
  return {
    html: `<span class="mus-lt-rel">${_listCover(r, mediaCache)}<span class="mus-lt-main">`
      + `<button type="button" class="mus-lt-open mus-lt-group" data-action="discography-toggle-group" data-group-id="${escapeHtml(String(r.id))}" aria-expanded="${expanded ? 'true' : 'false'}">`
      + `${icon(expanded ? 'chevron-down' : 'chevron-right', { size: 13 })}<span>${escapeHtml(title)}</span></button>`
      + (r.meta ? `<span class="mus-lt-meta">${escapeHtml(String(r.meta))}</span>` : '')
      + acts
      + '</span></span>',
  };
}

/**
 * usualWeekAttrs(id, title, usual, asOf, ctx) -> the number menu of a release's
 * usual week (Spotify between captures): the window is the last `usual.k`
 * weeks up to the newest capture `asOf` (R5 m4). '' when there is no usual.
 */
export function usualWeekAttrs(id, title, usual, asOf, ctx) {
  if (!usual || !usual.ok) return '';
  const u = Math.round(usual.median);
  const k = Number.isFinite(Number(usual.k)) && Number(usual.k) > 0 ? Number(usual.k) : null;
  const span = `${k ? `from the last ${k} ${k === 1 ? 'week' : 'weeks'} ` : ''}between captures${asOf ? ` to ${fmtDay(asOf)}` : ''}`;
  return numAttrs({
    ref: `release:${id}:spotify:usual${asOf ? `:${asOf}` : ''}`, value: fmtCount(u),
    label: `${title ? `${title}: ` : ''}a usual week on Spotify, ${span} (our calculation)`,
    asOf, accountId: ctx && ctx.activeArtistId,
  });
}

function _numberCells(r, row, plat, ctx, asOf = null) {
  const f = _facts(r, row, plat);
  const t = f ? factsText(f) : null;
  const id = String(r.id);
  const gAttrs = t && t.gain ? releaseGainAttrs(id, f, ctx, r.title) : '';
  const lAttrs = t && t.lifetime ? releaseTotalAttrs(id, f, ctx, r.title) : '';
  let week;
  if (f && f.gain != null) {
    // Each row says its own window ("this week", "over 7–9 days") and the
    // tracks behind the gain, as visible quiet words under the figure.
    // A part count ("across 2 of 3 services") shows; a full one stays quiet.
    const part = f.services && f.services.n < f.services.of ? t.services : '';
    const why = [t.span, part, t.tracks].filter(Boolean).join(' · ');
    week = { html: `<span class="n"${gAttrs}>${escapeHtml(t.gain)}</span>${why ? `<span class="mus-lt-why">${escapeHtml(why)}</span>` : ''}` };
  } else {
    week = _gapWords(row && row.upcoming ? 'not out yet' : (t ? t.noGainShort : 'no streaming reading yet'));
  }
  const total = t && t.lifetime != null ? { html: `<span class="n"${lAttrs}>${escapeHtml(t.lifetime)}</span>` } : null;
  // Spotify's own 7-day figure: the labelled cross-check, never in the gain.
  const own = f && f.spotifyOwn7d && f.spotifyOwn7d.value != null
    ? { n: f.spotifyOwn7d.value, day: f.spotifyOwn7d.day || null }
    : (row && row.week && row.week.n != null ? { n: row.week.n, day: row.week.day || null } : null);
  const ownCell = own
    ? { html: `<span class="n"${numAttrs({ ref: `release:${id}:spotify:own7d${own.day ? `:${own.day}` : ''}`, value: fmtCount(own.n), label: `${r.title ? `${r.title}: ` : ''}Spotify’s own 7-day figure${own.day ? `, to ${fmtDay(own.day)}` : ''}, a cross-check only`, asOf: own.day, accountId: ctx && ctx.activeArtistId })}>${escapeHtml(fmtCount(own.n))}</span>` }
    : null;
  const u = row && row.usual && row.usual.ok ? Math.round(row.usual.median) : null;
  const usual = u != null
    ? { html: `<span class="n"${usualWeekAttrs(id, r.title, row.usual, asOf, ctx)}>${escapeHtml(fmtCount(u))}</span>` }
    : null;
  return { week, total, tracks: _tracksText(r.tracksCoverage, f), own7: ownCell, usual };
}

const _peek = (id) => ({ 'peek-action': 'peek-open', 'peek-kind': 'release', 'peek-id': String(id) });

// No header is sorted under Newest or A to Z (Grid's orders): the caption says
// the order instead (R5 m1).
const ORDER_WORDS = Object.freeze({ newest: 'newest first', az: 'A to Z' });

const LIST_COLUMNS = Object.freeze([
  { key: 'release', label: 'Release' },
  { key: 'week', label: 'Gained', align: 'end', sortable: true },
  { key: 'total', label: 'Total so far', align: 'end', sortable: true },
  { key: 'tracks', label: 'Tracks reported', align: 'end' },
  { key: 'own7', label: 'Spotify 7-day', align: 'end' },
  { key: 'usual', label: 'Usual week', align: 'end', sortable: true },
]);

/** The List view: one kit table over every release (versions folded, groups as disclosures). */
export function renderCatalogListTable(list, sortIn, mediaCache = {}, ctx = {}, report = null) {
  const expandedGroups = ctx.discographyExpandedGroups || {};
  const filter = activePlatformFilter(list);
  const plat = filter !== PLATFORM_FILTER_ALL ? filter : null;
  const ordered = sortReleases(list, sortIn, plat, { usualOf: _usualOf(report) });
  const sort = resolveSort(sortIn);
  const entries = foldCatalog(ordered, sort, plat);
  // The usual week is as of the newest Spotify capture (report-model §4.4).
  const usualAsOf = (report && (report.lifeEndDay || report.endDay)) || null;
  const rows = [];
  const releaseRow = (r, attrs = {}, cellOpts = {}) => {
    const row = _rowOf(r, report);
    rows.push({ id: String(r.id), cells: { release: _releaseCell(r, mediaCache, cellOpts), ..._numberCells(r, row, plat, ctx, usualAsOf) }, dataAttrs: { ..._peek(r.id), ...attrs } });
  };
  for (const { release: r, versions } of entries) {
    if (r.isGroup) {
      const open = !!expandedGroups[r.id];
      const row = _rowOf(r, report);
      rows.push({ id: String(r.id), cells: { release: _groupCell(r, mediaCache, open, ctx), ..._numberCells(r, row, plat, ctx, usualAsOf) } });
      if (open && Array.isArray(r.members)) for (const m of r.members) releaseRow(m, { 'member-of': String(r.id) });
      continue;
    }
    releaseRow(r, {}, { extra: versions.length ? _versionsButton(r, versions, sort, plat) : '' });
    if (versions.length && versionsOpen(r.id)) for (const v of versions) releaseRow(v, { 'version-of': String(r.id) }, { versionOf: r });
  }
  // While one service is shown, the figure heads name it ("Apple Music gained").
  const platLabel = plat ? ((availablePlatforms(list).find((p) => p.platform === plat) || {}).label || plat) : null;
  const columns = platLabel
    ? LIST_COLUMNS.map((c) => (c.key === 'week' ? { ...c, label: `${platLabel} gained` } : c.key === 'total' ? { ...c, label: `${platLabel} total so far` } : c))
    : LIST_COLUMNS;
  return kit.table({
    id: 'catr-list', caption: { text: `All releases${platLabel ? `, ${platLabel} only` : ''}${ORDER_WORDS[sort] ? `, ${ORDER_WORDS[sort]}` : ''}`, hidden: true }, columns, rows,
    sort: parseSort(sortIn), action: 'discography-set-sort', empty: { line: 'No releases tracked yet.' },
  });
}

/**
 * renderCatalogCompact(releases, sort, mediaCache, ctx) → the List view (a kit
 * table, Task 7), or the dense pick list while songs are picked for a group.
 *
 * `''` when there is nothing to list — the host then falls back to the
 * catalog screen's OWN honest empty state rather than drawing an empty rail,
 * exactly as the cards branch already does.
 */
export function renderCatalogCompact(releases, sort, mediaCache = {}, ctx = {}, reportIn = undefined) {
  const list = Array.isArray(releases) ? releases : [];
  if (!list.length) return '';

  const selectState = ctx.discographySelect || null;
  const selecting = !!(selectState && selectState.active);
  const picked = selecting ? (selectState.picked || {}) : {};
  const src = reportIn !== undefined ? reportIn : (ctx.discography ? ctx.discography.report : null);
  const report = src && src.ok ? src : null;
  if (!selecting) return renderCatalogListTable(list, sort, mediaCache, ctx, report);

  const filter = activePlatformFilter(list);
  const plat = filter !== PLATFORM_FILTER_ALL ? filter : null;
  const platLabel = plat ? ((availablePlatforms(list).find((p) => p.platform === plat) || {}).label || plat) : null;
  // The gain window most rows of a class share (>= 3 rows, a clear majority) is
  // said once in the column ⓘ; a row whose window differs keeps its own muted
  // suffix. Counted over the rows drawn. No version fold while picking songs.
  const ordered = sortReleases(list, sort, plat);
  const tally = { multi: new Map(), one: new Map() };
  const withGain = { multi: 0, one: 0 };
  for (const r of ordered) {
    const f = _facts(r, _rowOf(r, report), plat);
    const t = f && f.gain != null ? factsText(f) : null;
    if (!t || !t.span) continue;
    const c = _spanClass(f);
    withGain[c] += 1;
    const k = t.span.replace(/^over /, '');
    tally[c].set(k, (tally[c].get(k) || 0) + 1);
  }
  _shared = { multi: '', one: '' };
  for (const c of ['multi', 'one']) {
    for (const [k, n] of tally[c]) if (withGain[c] >= 3 && n >= 3 && n * 2 > withGain[c]) _shared[c] = k;
  }
  const rows = ordered.map((r) => (r.isGroup
    ? _inertGroupRow(r, mediaCache, report, plat)
    : _pickRow(r, mediaCache, !!picked[r.id], report, plat))).join('');

  // design-17 U2: the explanatory note is NOT a row in the table any more; it
  // is the ⓘ beside the "Release" column title (same words, one hover away).
  const note = `Streams gained: the streams each service gained over its own window${_windowNote()}${platLabel ? ` (${platLabel} only)` : ''}; the bar under each title splits it by service (logos in colour; a dimmed logo is a service not counted, a ringed one is behind).${report ? ` Spotify’s own 7-day figure${report.endDay ? ` (to ${fmtDay(report.endDay)})` : ''} is a cross-check only. A usual week is Spotify between captures (our calculation).` : ''}`;
  return `
    <div class="mus-clist is-selecting"${rows.includes('mus-cvf') ? ' data-lines="1"' : ''}>
      <div class="mus-clist-head">
        <span aria-hidden="true"></span><span aria-hidden="true"></span><span class="mus-clist-head-t">Release ${infoTip(note, { label: 'About these columns' })}</span><span class="tar">${escapeHtml(platLabel ? `${platLabel} gained` : 'Streams gained')}</span>
        <span class="tar">Total streams</span><span class="tar">Spotify’s 7 days</span><span class="tar">Spotify’s usual week</span><span aria-hidden="true"></span>
      </div>
      <div class="mus-clist-rows" data-scroll-preserve="music-catalog-compact">${rows}</div>
      ${_groupBar(selectState, list)}
    </div>`;
}
