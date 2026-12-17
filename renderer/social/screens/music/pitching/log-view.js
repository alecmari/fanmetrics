// screens/music/pitching/log-view.js — Pitching › Log (DESIGN-1.6 §5.4;
// optimize-16 w2b1, unit u25, 2026-09-25).
//
// Every pitch on record, one row per pitch (D5: re-capture twins arrive folded
// and each row carries twinIds). The Log keeps every row action the retired
// kanban and desk had:
//   · change status by hand — only for a platform this app does not capture
//     (a captured status would be overwritten by the next capture);
//   · delete (confirmation, backup first) — applies to every twin;
//   · move to another artist (confirmation, reversible from the toast, the
//     original artist recorded) — applies to every twin;
//   · show this curator (the Curators tab, filtered);
//   · the artist update draft (page header, "Artist update").
// 1.9 Plan D Task 11a (S14): the table is the kit's K12 (kit.table), with list
// keys and sortable header buttons that carry data-sort-key.
import { escapeHtml, sentenceCap } from '../../../lib.js';
import { fmtDay, fmtCount } from '../../../lib/passport-format.js';
import { select } from '../../../components/controls.js';
import { parsePitchDate } from '../../../adapters/curator-identity.js';
import { applyFilter, playlistPlatformName } from './compute.js';
import { dedupeWords, relativeAgeWords } from './followups-model.js';
import { movedInfo } from './moves.js';
import { canWriteOwnerData } from '../../../state/collect-role.js';
import { shownCuratorName, isEmailLikeHandle } from './adapter.js';
import * as kit from '../../../components/kit/index.js';

const e = escapeHtml;

export const STATUS_WORDS = Object.freeze({ pending: 'Awaiting', accepted: 'Approved', rejected: 'Declined' });
const STATUS_OPTIONS = Object.freeze([
  { value: 'pending', label: 'Awaiting' },
  { value: 'accepted', label: 'Approved' },
  { value: 'rejected', label: 'Declined' },
]);

// ── pagination (pure, exported for tests) ───────────────────────────────────

export function clampRowsPerPage(n) {
  const v = Number(n);
  if (!isFinite(v) || v < 1) return 8;
  return Math.max(8, Math.min(50, Math.floor(v)));
}

export function pageWindow(total, current) {
  if (total <= 1) return [];
  if (total <= 7) return Array.from({ length: total }, (_, i) => i);
  const keep = new Set([0, total - 1, current - 2, current - 1, current, current + 1, current + 2].filter((p) => p >= 0 && p < total));
  const sorted = [...keep].sort((a, b) => a - b);
  const result = [];
  for (let idx = 0; idx < sorted.length; idx++) {
    if (idx > 0 && sorted[idx] - sorted[idx - 1] > 1) result.push(null);
    result.push(sorted[idx]);
  }
  return result;
}

export function paginateRows(rows, page, rowsPerPage) {
  const rpp = clampRowsPerPage(rowsPerPage);
  const totalPages = rows.length === 0 ? 1 : Math.ceil(rows.length / rpp);
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const start = safePage * rpp;
  const slice = rows.slice(start, start + rpp);
  return { slice, totalPages, safePage, rpp, start, total: rows.length };
}

function _pager(total, page, rpp) {
  const totalPages = total === 0 ? 1 : Math.ceil(total / rpp);
  if (totalPages <= 1) return '';
  const safe = Math.max(0, Math.min(page, totalPages - 1));
  const from = safe * rpp + 1;
  const to = Math.min((safe + 1) * rpp, total);
  const btn = (p) => (p === null
    ? '<span class="ptc-pg__gap" aria-hidden="true">…</span>'
    : `<button type="button" class="ptc-pg__b${p === safe ? ' is-on' : ''}" data-action="playlisting-goto-page" data-page="${p}" aria-label="Page ${p + 1}"${p === safe ? ' aria-current="page"' : ''}>${p + 1}</button>`);
  return `<nav class="ptc-pg" aria-label="Pitch log pages"><span class="ptc-pg__c n">${e(`${fmtCount(from)}–${fmtCount(to)} of ${fmtCount(total)}`)}</span>`
    + `<button type="button" class="ptc-pg__b" data-action="playlisting-page-nav" data-dir="prev"${safe === 0 ? ' disabled' : ''} aria-label="Previous page">‹</button>`
    + pageWindow(totalPages, safe).map(btn).join('')
    + `<button type="button" class="ptc-pg__b" data-action="playlisting-page-nav" data-dir="next"${safe >= totalPages - 1 ? ' disabled' : ''} aria-label="Next page">›</button></nav>`;
}

// ── filters ─────────────────────────────────────────────────────────────────

function _filters(vm, filter) {
  const statuses = [{ value: '', label: 'Every status' }].concat(
    ((vm.filters && vm.filters.statuses) || []).map((o) => ({ value: o.value, label: STATUS_WORDS[o.value] || o.label })));
  const platforms = [{ value: '', label: 'Every platform' }].concat((vm.filters && vm.filters.platforms) || []);
  const tracks = (vm.filters && vm.filters.tracks) || [];
  return '<div class="ptc-filters" role="group" aria-label="Filter the pitch log">'
    + `<input type="search" class="ptc-search" placeholder="Search song, playlist, curator" value="${e(filter.search || '')}" data-action="playlisting-search" aria-label="Search the pitch log">`
    + select('playlisting-set-status', statuses, filter.status || '', { ariaLabel: 'Filter by status', size: 'sm' })
    + select('playlisting-set-platform', platforms, filter.platform || '', { ariaLabel: 'Filter by platform', size: 'sm' })
    + (tracks.length ? select('playlisting-set-track', [{ value: '', label: 'Every song' }].concat(tracks), filter.track || '', { ariaLabel: 'Filter by song', size: 'sm' }) : '')
    + '</div>';
}

// ── rows ────────────────────────────────────────────────────────────────────

/** Is this row's status set by hand (the platform is not captured)? */
export function statusIsManual(row, truth) {
  const src = String(row.source || '').toLowerCase();
  if (src === 'manual' || src === 'csv' || src === 'email') return true;
  const t = truth && truth[row.platformKey];
  return !(t && t.capturedAt);
}

// A date cell's markup: the day, or the kit's gap mark named for why (never
// a made-up date).
function _dateCell(v, why) {
  const d = parsePitchDate(v);
  return d ? `<span class="ptc-log__d n">${e(fmtDay(d))}</span>`
    : `<span class="ptc-log__d">${kit.gapMark({ label: sentenceCap(why) })}</span>`;
}

// A curator name with its K15 badge (D26).
function _cur(name, cls) {
  return `<span class="${cls} ptc-cur">${kit.curatorBadge({ name, decorative: true })}<span class="ptc-cur__n">${e(name)}</span></span>`;
}

function _row(row, { truth, otherArtists, moved, activeArtistId, canWrite = true }) {
  const ids = (row.twinIds && row.twinIds.length ? row.twinIds : [String(row.id)]).join(',');
  const song = row.track ? e(row.track) : '<span class="ptc-absent">song not recorded</span>';
  const playlist = row.playlist && row.playlist !== '—' ? row.playlist : '';
  // The adapter supplies curatorShown; a row shaped elsewhere gets the same rule.
  const cur = row.curatorShown != null ? row.curatorShown : shownCuratorName(row.curator === '—' ? '' : row.curator);
  const withheld = row.curatorWithheld != null ? row.curatorWithheld : isEmailLikeHandle(row.curator);
  const who = [playlist, cur && cur !== playlist ? cur : ''].filter(Boolean);
  const plHtml = who.length && playlist && typeof row.playlistUrl === 'string' && row.playlistUrl.startsWith('https://')
    ? `<button type="button" class="ptc-link ptc-log__pl" data-action="open-link" data-url="${e(row.playlistUrl)}">${e(who[0])}</button>`
    : (who.length ? (playlist ? `<span class="ptc-log__pl">${e(who[0])}</span>` : _cur(who[0], 'ptc-log__pl')) : '');
  const fb = row.feedback && String(row.feedback).trim()
    ? `<span class="ptc-log__fb" title="${e(row.feedback)}">${e(String(row.feedback).length > 120 ? String(row.feedback).slice(0, 120) + '…' : row.feedback)}</span>` : '';
  const fbLink = typeof row.commentLink === 'string' && row.commentLink.startsWith('https://')
    ? `<button type="button" class="ptc-link ptc-log__fbl" data-action="open-link" data-url="${e(row.commentLink)}">Curator’s feedback</button>` : '';
  const whoHtml = (who.length
    ? `${plHtml}${who[1] ? _cur(who[1], 'ptc-log__cur') : ''}`
    : `<span class="ptc-absent">${e(withheld ? 'curator name not shown' : 'playlist and curator not recorded')}</span>`) + fb + fbLink;
  // §1.1 collector: a pitch typed or imported by the team says so; a captured
  // one needs no mark (the platform column already names where it came from).
  const src = String(row.source || '').toLowerCase();
  const lane = src === 'manual' ? 'entered by the team' : (src === 'csv' || src === 'email') ? 'imported' : '';
  const manual = canWrite && statusIsManual(row, truth);
  const status = manual
    ? `<span class="ptc-st ptc-st--${e(row.statusKey)}">${select('pitch-status-update', STATUS_OPTIONS, STATUS_OPTIONS.some((o) => o.value === row.statusKey) ? row.statusKey : 'pending', {
      ariaLabel: `Status of this ${playlistPlatformName(row.platformKey)} pitch`, dataAttrs: { 'pitch-id': String(row.id), 'pitch-ids': ids }, size: 'sm',
    })}</span>`
    : `<span class="ptc-chip ptc-chip--${e(row.statusKey)}">${e(STATUS_WORDS[row.statusKey] || row.statusLabel || '')}</span>`;
  // Daily Playlists stores the pitch date in the resolved slot (every DP row on
  // the clone: date_resolved = date_pitched), so a resolved date equal to the
  // pitch date is not a decision date and is never printed as one.
  const resolvedDay = parsePitchDate(row.dateResolved);
  const sameAsPitch = resolvedDay && resolvedDay === parsePitchDate(row.datePitched);
  const decided = row.statusKey === 'pending'
    ? '<span class="ptc-log__d"><span class="ptc-absent">not yet</span></span>'
    : sameAsPitch
      ? `<span class="ptc-log__d"><span class="ptc-absent">${e(`not given by ${row.platformName || playlistPlatformName(row.platformKey)}`)}</span></span>`
      : _dateCell(row.dateResolved, 'date not recorded');
  const mv = moved ? `<span class="ptc-log__moved">${e(`moved from ${moved.fromName}${moved.at ? ' on ' + fmtDay(moved.at) : ''}`)}</span>` : '';
  // SubmitHub's feed may give only an age ("4 months ago"), counted from the
  // capture that read it: printed against that capture, never as a date.
  const t = truth && truth[row.platformKey];
  const ageText = !parsePitchDate(row.datePitched) && row.relativeAge
    ? relativeAgeWords(row.relativeAge, t && t.capturedAt ? t.capturedAt : null) : null;
  const pitchedCell = ageText
    ? `<span class="ptc-log__d ptc-log__d--age">${e(ageText)}</span>`
    : _dateCell(row.datePitched, 'date unknown');
  const others = canWrite && Array.isArray(otherArtists) ? otherArtists : [];
  let move = '';
  if (others.length === 1) {
    const t = others[0];
    move = `<button type="button" class="btn sm ghost" data-action="pitch-row-reassign" data-pitch-id="${e(String(row.id))}" data-pitch-ids="${e(ids)}"`
      + ` data-to-account-id="${e(String(t.id))}" data-to-artist-name="${e(t.name || '')}">Move to ${e(t.name || 'artist')}…</button>`;
  } else if (others.length > 1) {
    move = select('pitch-row-reassign', [{ value: '', label: 'Move to…' }].concat(others.map((a) => ({ value: String(a.id), label: String(a.name) }))), '', {
      ariaLabel: 'Move this pitch to another artist', dataAttrs: { 'pitch-id': String(row.id), 'pitch-ids': ids }, size: 'sm',
    });
  }
  const focus = cur
    ? `<button type="button" class="btn sm ghost" data-action="pitchdesk-focus-curator" data-curator="${e(cur)}">Curator</button>` : '';
  const del = !canWrite ? '' : `<button type="button" class="btn sm ghost ptc-del" data-action="pitch-row-delete" data-pitch-id="${e(String(row.id))}" data-pitch-ids="${e(ids)}"`
    + ` aria-label="Delete this pitch${row.track ? ' of ' + e(row.track) : ''}">Delete…</button>`;
  // One kit.table row: every cell is markup this file built and escaped.
  return {
    id: String(row.id),
    dataAttrs: { 'pitch-row': String(row.id) },
    cells: {
      track: { html: `<span class="ptc-log__song">${song}${mv}</span>` },
      playlist: { html: `<span class="ptc-log__who">${whoHtml}</span>` },
      platform: { html: `${e(row.platformName || playlistPlatformName(row.platformKey))}${lane ? `<span class="ptc-log__src">${e(lane)}</span>` : ''}` },
      status: { html: `<span class="ptc-log__st">${status}</span>` },
      date: { html: pitchedCell },
      resolved: { html: decided },
      acts: { html: `<div class="ptc-log__actw">${focus}${move}${del}</div>` },
    },
  };
}

// The Log's columns, in today's order. Every column but the row actions sorts.
const LOG_COLUMNS = Object.freeze([
  { key: 'track', label: 'Song', sortable: true },
  { key: 'playlist', label: 'Playlist · curator', sortable: true },
  { key: 'platform', label: 'Platform', sortable: true },
  { key: 'status', label: 'Status', sortable: true },
  { key: 'date', label: 'Pitched', sortable: true },
  { key: 'resolved', label: 'Decided', sortable: true },
  { key: 'acts', label: 'Actions' },
]);

/**
 * movedFor(row, localMoves, artists) → { fromName, from, at } | null.
 * The original owner stored ON the row (row.movedFrom, written by the move
 * itself once the write side records it: shared with the team, kept in an
 * export) wins; this Mac's own record (moves.js) is the fallback.
 */
export function movedFor(row, localMoves, artists) {
  const mf = row && row.movedFrom && typeof row.movedFrom === 'object' ? row.movedFrom : null;
  if (mf && mf.accountId) {
    const a = (Array.isArray(artists) ? artists : []).find((x) => x && String(x.id) === String(mf.accountId));
    return { from: String(mf.accountId), fromName: a && a.name ? String(a.name) : 'another artist', at: mf.at || null };
  }
  const ids = row && Array.isArray(row.twinIds) && row.twinIds.length ? row.twinIds : [String(row && row.id)];
  for (const id of ids) if (localMoves && localMoves[String(id)]) return localMoves[String(id)];
  return null;
}

export function renderLog(vm, ctx = {}) {
  const filter = ctx.playlistingFilter || { status: '', platform: '', track: '', window: 'all', search: '' };
  const sort = ctx.playlistingSort || { key: 'date', dir: 'desc' };
  const page = typeof ctx.playlistingPage === 'number' ? ctx.playlistingPage : 0;
  const rpp = clampRowsPerPage(typeof ctx.playlistingRowsPerPage === 'number' ? ctx.playlistingRowsPerPage : 25);
  const all = vm.submissions || [];
  const rows = applyFilter(all, filter, sort);
  const { slice, safePage } = paginateRows(rows, page, rpp);
  const workspaceArtists = (ctx.workspace && Array.isArray(ctx.workspace.artists)) ? ctx.workspace.artists : [];
  const otherArtists = ctx.activeArtistId ? workspaceArtists.filter((a) => a && a.id !== ctx.activeArtistId) : [];
  const moves = movedInfo(ctx.activeArtistId);
  const canWrite = canWriteOwnerData(ctx);
  const tableRows = slice.map((r) => _row(r, { truth: vm.truth, otherArtists, moved: movedFor(r, moves, workspaceArtists), activeArtistId: ctx.activeArtistId, canWrite }));
  const count = rows.length === all.length
    ? `${fmtCount(all.length)} ${all.length === 1 ? 'pitch' : 'pitches'}`
    : `${fmtCount(rows.length)} of ${fmtCount(all.length)} pitches`;
  const dd = dedupeWords(vm.pitchDedupe);
  const table = kit.table({
    id: 'ptc-log', columns: LOG_COLUMNS, rows: tableRows, sort, action: 'playlisting-sort',
    caption: { text: 'Pitch log', hidden: true },
    empty: { line: all.length ? 'No pitch matches these filters.' : 'No pitches logged yet.' },
  });
  return `<section class="ptc-log" aria-labelledby="ptc-log-h">`
    + `<header class="ptc-log__head"><h2 class="ptc-h2" id="ptc-log-h">Pitch log</h2><p class="ptc-log__count n">${e(count)}</p>${_filters(vm, filter)}</header>`
    + table + (rows.length ? _pager(rows.length, safePage, rpp) : '')
    + `<p class="ptc-note">A status set by a capture can only be changed by the next capture; statuses on platforms this app does not capture can be set here.${dd ? ' ' + e(dd) + '.' : ''}</p>`
    + '</section>';
}
