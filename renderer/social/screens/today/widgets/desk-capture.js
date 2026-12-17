// screens/today/widgets/desk-capture.js — 1.9 Plan D, Today Task 5: This
// week's capture (template `desk-capture`).
//
// Live look 2 (2026-11-17): the headline is the sources that need a capture,
// the count Coverage prints (deskCaptureBody below). The queue's count, read
// as follows, is said in the line with the next source.
//
// The tile counts captures to do with the shell's one rule
// (layout/bell-model.js capturesLeft) over the brief's merged queue
// (today-brief-adapter.js `needsYou.captureQueue`), for the artist the shell
// has chosen: workArtistId({ activeArtistId }), so with one artist chosen the
// tile, the sidebar and the freshness pill print one number, and with All
// artists (null) it is the whole workspace (R96).
//
// No done-this-week count exists (Shared request 3), so there is no ring:
// the count is a K13 stat, "N urgent" in words beside it. Under it, the next
// source ("Next: Spotify for Artists"), naming whose capture it is when no
// artist is chosen. A writer gets Continue capture, a plain primary button
// that only navigates to the source's route; a reader is told where captures
// are made. Nothing here starts, schedules or widens a capture, and the tile
// has no `load()`: it shows the brief already read on this Mac.
//
// No DOM, no window.api.

import { registerWidget, widgetHTML } from '../board.js';
import * as kit from '../../../components/kit/index.js';
import { numAttrs } from '../../../components/number-menu.js';
import { escapeHtml } from '../../../lib.js';
import { capturesLeft, workArtistId } from '../../../layout/bell-model.js';
import { deskContext } from '../desk-context.js';
import { workspaces } from '../workspace.js';
import { groupChipsByCategory } from '../brief/categorize.js';
import { deskPlatformTile } from '../platform-mark.js';

export const CAPTURE_ID = 'desk-capture';
const UNREAD = 'Captures to do could not be read.';
const UP_TO_DATE = 'Every source is up to date.';

// ── the one count of sources that need a capture (live look 2026-11-17) ──────
//
// This tile and Coverage read the same rule: per artist, over the brief's
// coverage chips (imports left out, categorize.js), a source is current,
// stopped by choice, or needs a capture; a never-captured source needs one.
// Counts are in sources (a chip's `accounts`), per artist.
const sourcesOf = (c) => (Number.isFinite(Number(c && c.accounts)) && Number(c.accounts) > 0 ? Number(c.accounts) : 1);

/** captureCounts(chips) -> { current, needs, stopped } in sources. */
export function captureCounts(chips) {
  const counts = { current: 0, needs: 0, stopped: 0 };
  for (const c of Array.isArray(chips) ? chips : []) {
    if (!c) continue;
    const g = c.grade;
    counts[g === 'current' ? 'current' : (g === 'stopped' ? 'stopped' : 'needs')] += sourcesOf(c);
  }
  return counts;
}

/**
 * sourcesNeedingCapture(coverageByArtist, { artistId }) -> number | null. The
 * sources that need a capture for the chosen artist (null: All artists, each
 * artist's own count, compared and said per artist by the callers). Not read:
 * null, never 0.
 */
export function sourcesNeedingCapture(coverageByArtist, { artistId = null } = {}) {
  if (!Array.isArray(coverageByArtist)) return null;
  return needsByArtist(coverageByArtist, { artistId }).reduce((n, a) => n + a.needs, 0);
}

function needsByArtist(coverageByArtist, { artistId = null } = {}) {
  return (Array.isArray(coverageByArtist) ? coverageByArtist : [])
    .filter((e) => e && (artistId == null || String(e.artistId) === String(artistId)))
    .map((e) => {
      const chips = groupChipsByCategory((Array.isArray(e.chips) ? e.chips : []).filter((c) => c && c.platform)).flatMap((g) => g.chips);
      return { artistId: e.artistId, artistName: String(e.artistName || ''), needs: captureCounts(chips).needs };
    })
    .filter((a) => a.needs > 0);
}

function owedLine(coverage, artistId) {
  const owed = needsByArtist(coverage, { artistId });
  if (!owed.length) return '';
  const words = owed.map((a) => (artistId == null && a.artistName ? a.artistName + ': ' : '')
    + a.needs + (a.needs === 1 ? ' source needs a capture' : ' sources need a capture'));
  return words.join(' · ') + '.';
}

function queueList(queue) {
  if (Array.isArray(queue)) return queue;
  return queue && Array.isArray(queue.items) ? queue.items : null;
}

function owedBy(it, artistId) {
  if (artistId == null) return true;
  return (Array.isArray(it.artists) ? it.artists : []).some((s) => s && s.accountId != null && String(s.accountId) === String(artistId));
}

function platformOf(it) {
  const p = it && it.action && it.action.params && it.action.params.capture && it.action.params.capture.platform;
  return p ? String(p) : null;
}

/**
 * captureTileModel(queue, { artistId }) -> { left, urgent, next } | { left: null }.
 * left and urgent are capturesLeft's; next is the first capture left in queue
 * order: { label, platform, route, artists: [{ id, name }] } | null.
 */
export function captureTileModel(queue, { artistId = null } = {}) {
  const counts = capturesLeft(queue, { artistId });
  if (!counts) return { left: null, urgent: null, next: null };
  const list = queueList(queue) || [];
  const it = list.filter((x) => x && typeof x === 'object' && !x.skipped && owedBy(x, artistId))[0] || null;
  const next = it ? {
    label: String(it.label || it.service || 'A source'),
    platform: platformOf(it),
    route: it.action && it.action.route ? String(it.action.route) : null,
    artists: (Array.isArray(it.artists) ? it.artists : [])
      .filter((a) => a && (a.name || a.artistName))
      .map((a) => ({ id: a.accountId == null ? null : String(a.accountId), name: String(a.name || a.artistName) })),
  } : null;
  return { left: counts.total, urgent: counts.urgent, next };
}

/**
 * failedInScope(errors, artistId) -> [name]: the artists in scope whose brief
 * could not be read (review I3). With one artist chosen, that artist only;
 * with All artists (null), every failed artist. A count that left an artist
 * out is a gap, never a smaller number and never "up to date".
 */
export function failedInScope(errors, artistId = null) {
  const list = Array.isArray(errors) ? errors : [];
  return list
    .filter((e) => e && (artistId == null || String(e.artistId) === String(artistId)))
    .map((e) => String(e.artistName || artistNameOf(e.artistId) || 'an artist'));
}

/** joinNames(['A', 'B', 'C']) -> 'A, B and C'. */
export function joinNames(names) {
  const l = Array.isArray(names) ? names : [];
  if (l.length <= 1) return l[0] || '';
  return l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1];
}

function artistNameOf(id) {
  const w = workspaces().filter((x) => String(x.id) === String(id))[0];
  return w ? w.name : null;
}

/**
 * deskCaptureBody(queue, { artistId, role, artistName, errors, coverage }) ->
 * the tile's body.
 *
 * Live look 2 (2026-11-17): ONE COUNT, ALWAYS. The headline is the sources
 * that need a capture (sourcesNeedingCapture, the count Coverage prints as
 * "N need a capture"), in every state, queue present or empty. The capture
 * queue's own number is a different count (captures to do, the sidebar's
 * words) and is said as that, in the line with the next source, never as the
 * headline. A reader is always told where captures are made while anything
 * is owed. The tile has one door of its own, Continue capture (a writer
 * only); the coverage map is Coverage's door.
 * `queue` null: the queue could not be read (no next source, said in words).
 * `coverage` not a list: the count could not be read (a gap, never 0).
 */
export function deskCaptureBody(queue, { artistId = null, role = 'writer', artistName = null, errors = null, coverage } = {}) {
  const m = captureTileModel(queue, { artistId });
  const failed = failedInScope(errors, artistId);
  if (failed.length) {
    // A count with an artist missing is a gap: the count of the artists that
    // were read is not the scope's count. The next source still shows.
    return '<div class="dk-cap dk-cap--gap">'
      + kit.stat({ label: NEEDS_LABEL, value: null })
      + '<p class="dk-cap__line">' + (m.left === null ? UNREAD : escapeHtml('Captures to do could not be read for ' + joinNames(failed) + '.')) + '</p>'
      + (m.next ? '<p class="dk-cap__queue">' + nextHTML(m, artistId) + '</p>' : '')
      + actHTML(m, role, true)
      + '</div>';
  }
  const one = artistId != null;
  const needs = one ? sourcesNeedingCapture(coverage, { artistId }) : null;
  const owed = one ? needs : (Array.isArray(coverage) ? needsByArtist(coverage, {}).reduce((n, a) => n + a.needs, 0) : null);
  const left = m.left;
  if (owed === 0 && left === 0) {
    const line = queue && queue.upToDate && queue.upToDate.line ? String(queue.upToDate.line) : UP_TO_DATE;
    return '<div class="dk-cap dk-cap--done">' + kit.emptyState({ line }) + '</div>';
  }
  let head;
  if (one) {
    const who = artistName || artistNameOf(artistId) || 'this artist';
    const attrs = needs === null ? '' : numAttrs({
      ref: 'today-capture-needs:' + artistId + ':latest-brief',
      value: needs,
      label: 'Sources that need a capture, ' + who + ', in the latest brief',
      accountId: artistId,
    });
    head = '<div class="dk-cap__count"' + attrs + '>' + kit.stat({ label: NEEDS_LABEL, value: needs }) + '</div>'
      + (needs === null ? '<p class="dk-cap__line">' + NEEDS_UNREAD + '</p>' : '');
  } else {
    // All artists: each artist's own count, never one summed number.
    const words = owedLine(coverage, null);
    head = words ? '<p class="dk-cap__line dk-cap__owed">' + escapeHtml(words) + '</p>'
      : (Array.isArray(coverage) ? '' : '<p class="dk-cap__line">' + NEEDS_UNREAD + '</p>');
  }
  const queueLine = left === null ? '<p class="dk-cap__line">' + UNREAD + '</p>'
    : (left > 0 ? queueHTML(m, artistId, artistName) : '');
  return '<div class="dk-cap">' + head + queueLine + actHTML(m, role, true) + '</div>';
}

const NEEDS_LABEL = 'Need a capture';
const NEEDS_UNREAD = 'Sources that need a capture could not be read.';

// "1 capture to do, 1 urgent. Next: Spotify for Artists": the queue's own
// count in the sidebar's words, with the next source.
function queueHTML(m, artistId, artistName) {
  const who = artistId ? (artistName || artistNameOf(artistId) || 'this artist') : 'All artists';
  const attrs = numAttrs({
    ref: 'today-captures:' + (artistId || 'all') + ':this-week',
    value: m.left,
    label: 'Captures to do, ' + who + ', this week',
    accountId: artistId || null,
  });
  const words = m.left + (m.left === 1 ? ' capture to do' : ' captures to do') + (m.urgent ? ', ' + m.urgent + ' urgent' : '') + '.';
  return '<p class="dk-cap__queue"><span class="dk-cap__left"' + attrs + '>' + escapeHtml(words) + '</span>'
    + (m.next ? ' ' + nextHTML(m, artistId) : '') + '</p>';
}

function nextHTML(m, artistId) {
  if (!m.next) return '';
  const names = artistId ? '' : m.next.artists.map((a) => '<span class="dk-cap__who">'
    + kit.artistAvatar({ name: a.name }, { size: 20, decorative: true })
    + '<span>' + escapeHtml(a.name) + '</span></span>').join('');
  return '<span class="dk-cap__next">'
    + (m.next.platform ? deskPlatformTile(m.next.platform, { label: m.next.label, size: 20 }) : '')
    + '<span class="dk-cap__nextlabel">Next: ' + escapeHtml(m.next.label) + '</span>'
    + (names ? '<span class="dk-cap__whos">' + names + '</span>' : '')
    + '</span>';
}

// The tile's one door. A reader is told where captures are made, in every
// branch where something is owed; a writer gets Continue capture, to the next
// source's route, or to Connections when the queue names none.
function actHTML(m, role, owed) {
  if (role === 'reader') return owed ? '<p class="dk-cap__line dk-cap__reader">' + READER + '</p>' : '';
  if (!owed) return '';
  const route = m.next && m.next.route ? m.next.route : 'connections';
  const dataAttrs = m.next && m.next.platform && m.next.route ? { route, platform: m.next.platform } : { route };
  return '<div class="dk-cap__act">' + kit.button({ label: 'Continue capture', kind: 'primary', size: 'sm', action: 'route', dataAttrs }) + '</div>';
}

const READER = 'Captures are made on the writer’s Mac.';

/** deskCaptureTile() -> the body the board draws, from the desk context. */
export function deskCaptureTile() {
  const ctx = deskContext();
  const brief = ctx.brief;
  if (brief === undefined || brief === null) {
    return '<div class="wload" data-absence="loading" role="status"><span class="kit-vh">Loading</span>'
      + kit.skeleton({ kind: 'tile' }) + '</div>';
  }
  if (brief.error) {
    return '<div class="wfail-face" data-absence="section-error">'
      + kit.banner({ tone: 'broken', live: true, text: 'Couldn’t read this week’s captures.' }) + '</div>';
  }
  const queue = brief.needsYou ? (brief.needsYou.captureQueue === undefined ? null : brief.needsYou.captureQueue) : null;
  const artistId = workArtistId({ activeArtistId: ctx.activeArtistId });
  return deskCaptureBody(queue, { artistId, role: ctx.collectRole, errors: brief.errors || null, coverage: brief.coverageByArtist });
}

registerWidget(CAPTURE_ID, {
  title: 'This week’s capture',
  sub: 'Sources that need a capture for the chosen artist, and the next one to do.',
  cat: 'Actions',
  sizes: ['1x1', '1x2'],
  defaultSize: '1x1',
  multi: false,
  quiet: false,
  render() { return deskCaptureTile(); },
});

/** deskCaptureRender(queue, opts) -> the framed tile (a test and kit-page seam). */
export function deskCaptureRender(queue, opts = {}) {
  const size = opts && opts.size === '1x2' ? '1x2' : '1x1';
  const item = { iid: CAPTURE_ID + '#1', tpl: CAPTURE_ID, size, cfg: {} };
  return widgetHTML(item, { c: 0, r: 0, w: 1, h: size === '1x2' ? 2 : 1 }, {}, deskCaptureBody(queue, opts));
}
