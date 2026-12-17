// screens/connections/status-table.js — the Connections STATUS TABLE
// (optimize-16 · U6 · item 56, 2026-09-24).
//
// WHY THIS EXISTS. The board drew every connection as a full card — for Elias
// Thorne that was ~5,900px of cards, and the one question the screen is for
// ("what needs capturing, and how long do I have?") had no single place to be
// answered. This module draws the same ledger as ONE row per connection:
//
//   platform · account/persona · lane · last capture · window left · state · action
//
// with a per-row expander that holds the card exactly as it was (timeline,
// disposition, owner, next action, details) — nothing on a card is dropped,
// it is one click away instead of always open. A headline strip above the
// table names the single most urgent item and the counts.
//
// RULES KEPT
//   · Every value is read off the adapter's VM (connections-adapter.js); no
//     data is reshaped here beyond choosing words and order.
//   · The state word is the adapter's DISPLAY grade (`healthWord`), so a
//     connection that is merely overdue never reads as failing — the same
//     reading Today's Collectors widget prints.
//   · Absent ≠ 0: a connection with no capture says "never captured", a source
//     with no published window says so, and neither prints a zero.
//   · Delegated `data-action` only (`row`, `capture`, `lane`, `att`); every
//     interpolated string goes through escapeHtml / nw.

import { escapeHtml, platformGlyph } from '../../lib.js';
import { nw } from '../../adapters/_shared/format.js';
import { finiteNum } from '../../lib/typed-null.js';
import { fmtDayOffset } from '../../lib/passport-format.js';
import { connectionPasses, CONNECTION_NAMES } from '../../adapters/connections-adapter.js';
import { renderConnectionCard } from './card.js';
import { renderNodeFailureCard } from './node-panel.js';

/** The plain state vocabulary. Keys are the adapter's display grades. */
export const CONNECTION_STATE_LABELS = Object.freeze({
  error: 'Failing',
  stale: 'Overdue',
  warn: 'Due soon',
  ok: 'Current',
  ungraded: 'Not graded',
});

/** Lane names as a person says them. */
export const CONNECTION_LANE_LABELS = Object.freeze({
  artists: 'For Artists',
  pitch: 'Pitching',
  node: 'Social sweeps',
});

/** The display grade: `healthWord` when the adapter set one, else `health`. */
export function connectionStateOf(conn) {
  const w = conn && (conn.healthWord || conn.health);
  return Object.prototype.hasOwnProperty.call(CONNECTION_STATE_LABELS, w) ? w : 'ungraded';
}

/** Counts per display grade — the one tally the headline, bar and rail share. */
export function connectionStateCounts(list) {
  const out = { error: 0, stale: 0, warn: 0, ok: 0, ungraded: 0, total: 0 };
  for (const c of (Array.isArray(list) ? list : [])) {
    if (!c) continue;
    out[connectionStateOf(c)] += 1;
    out.total += 1;
  }
  return out;
}

/** "today" / "yesterday" / "N days ago" (release-18: the one Intl ladder) —
 *  or null when unmeasurable. */
export function agoPhrase(gapDays) {
  const g = finiteNum(gapDays);
  if (g === null) return null;
  if (g <= 0) return fmtDayOffset(0);
  return fmtDayOffset(-Math.round(g));
}

function _who(conn) {
  const persona = (conn && conn.personaName) || null;
  const artist = (conn && conn.accountName) || null;
  if (persona && artist && persona !== artist) return { main: persona, sub: artist };
  return { main: persona || artist || null, sub: null };
}

function _surfaceName(conn) {
  if (conn && conn.surface && conn.surface.known && conn.surface.name) return conn.surface.name;
  return CONNECTION_NAMES[String((conn && conn.basePlatform) || '')] || (conn && conn.surface && conn.surface.name) || null;
}

/** The "window left" reading for a connection, or null when there is none. */
export function windowReading(conn) {
  const m = conn && conn.meter;
  if (!m || m.state !== 'window') return null;
  const left = finiteNum(m.left);
  const days = finiteNum(m.days);
  if (left === null || days === null) return null;
  return {
    left,
    days,
    past: left <= 0,
    narrow: left > 0 && left <= 10,
    text: left > 0 ? left + ' of ' + days + ' days left' : Math.abs(left) + ' days past the ' + days + '-day window',
    // 2026-09-24 optimize-16 fix D — the table cell's compact form. The full
    // sentence overflowed the "Window left" column into State at 1440px with
    // the sidebar expanded; it now rides in the cell's title instead.
    short: left > 0 ? left + '/' + days + ' days' : Math.abs(left) + 'd past',
    closesOn: m.closesOn || null,
  };
}

// ── the most urgent item ────────────────────────────────────────────────────

/**
 * pickUrgent(connections) → { conn, kind, text } | null.
 *
 * Order, most urgent first: a run that failed · a data window closing within
 * ten days (or already past) · the longest-overdue hand-run surface · any
 * open data window · the longest-overdue collector-node connection · due soon.
 * `null` when nothing needs doing.
 */
export function pickUrgent(connections) {
  const list = (Array.isArray(connections) ? connections : []).filter(Boolean);
  const byGap = (a, b) => (finiteNum(b.gapDays) ?? -1) - (finiteNum(a.gapDays) ?? -1);
  const name = (c) => _surfaceName(c) || 'A connection';

  const failing = list.filter((c) => connectionStateOf(c) === 'error').sort(byGap)[0];
  if (failing) return { conn: failing, kind: 'error', text: name(failing) + ' — a run failed; open its details for the next step' };

  const windows = list.map((c) => ({ c, w: windowReading(c) })).filter((x) => x.w)
    .sort((a, b) => a.w.left - b.w.left);
  const tight = windows.find((x) => x.w.past || x.w.narrow);
  if (tight) return { conn: tight.c, kind: 'window', text: name(tight.c) + ': ' + tight.w.text };

  const overdueHand = list.filter((c) => c.lane !== 'node' && connectionStateOf(c) === 'stale').sort(byGap)[0];
  if (overdueHand) {
    const ago = agoPhrase(overdueHand.gapDays);
    return { conn: overdueHand, kind: 'stale', text: name(overdueHand) + ' — last captured ' + (ago || 'on an unknown date') };
  }

  if (windows.length) return { conn: windows[0].c, kind: 'window', text: name(windows[0].c) + ': ' + windows[0].w.text };

  const overdueNode = list.filter((c) => connectionStateOf(c) === 'stale').sort(byGap)[0];
  if (overdueNode) {
    const ago = agoPhrase(overdueNode.gapDays);
    return { conn: overdueNode, kind: 'stale', text: name(overdueNode) + ' — last captured ' + (ago || 'on an unknown date') + ' by the owner’s Mac' };
  }

  const soon = list.filter((c) => connectionStateOf(c) === 'warn').sort(byGap)[0];
  if (soon) return { conn: soon, kind: 'warn', text: name(soon) + ' is due for capture soon' };
  return null;
}

function _captureLink(conn, extraClass) {
  return (
    '<a class="gobtn' + (extraClass ? ' ' + extraClass : '') + '" href="#/connections" data-action="capture"'
    + ' data-uid="' + escapeHtml(String(conn.uid || '')) + '"'
    + ' data-platform="' + escapeHtml(String(conn.platformKey || '')) + '"'
    + ' data-account-id="' + escapeHtml(String(conn.accountId || '')) + '">'
    + 'Start capture <span class="arw" aria-hidden="true">→</span></a>'
  );
}

/**
 * renderStatusHeadline(vm) — the strip above the table: the one most urgent
 * item (with its action, when it is a hand-run surface) and the counts.
 */
export function renderStatusHeadline(vm) {
  const all = (vm && Array.isArray(vm.connections)) ? vm.connections : [];
  const counts = connectionStateCounts(all);
  const urgent = pickUrgent(all);

  // A second clause for the data window when the headline is about something
  // else — the window is the one deadline the platform itself enforces.
  let windowClause = '';
  if (!urgent || urgent.kind !== 'window') {
    const w = all.map((c) => ({ c, w: windowReading(c) })).filter((x) => x.w)
      .sort((a, b) => a.w.left - b.w.left)[0];
    if (w) windowClause = '<span class="cst-hwin">' + escapeHtml((_surfaceName(w.c) || 'Data window') + ': ') + nw(w.w.text) + '</span>';
  }

  const lead = urgent
    ? '<span class="pip ' + escapeHtml(urgent.kind === 'window' ? (windowReading(urgent.conn).past ? 'error' : 'warn') : urgent.kind)
      + '" aria-hidden="true"></span><span class="cst-htext">' + escapeHtml(urgent.text) + '</span>'
    : (all.length
      ? '<span class="pip ok" aria-hidden="true"></span><span class="cst-htext">Everything is current.</span>'
      : '<span class="cst-htext">No connections are on record for this artist yet.</span>');

  const act = (urgent && urgent.conn && urgent.conn.lane !== 'node') ? _captureLink(urgent.conn, 'cst-hgo') : '';

  const parts = [
    [counts.error, 'failing'], [counts.stale, 'overdue'], [counts.warn, 'due soon'],
    [counts.ok, 'current'], [counts.ungraded, 'not graded'],
  ].filter(([n]) => n > 0).map(([n, w]) => nw(String(n)) + ' ' + escapeHtml(w));

  return (
    '<div class="cst-head" data-conn-headline="1">'
    + '<div class="cst-hmain">' + lead + act + '</div>'
    + '<div class="cst-hmeta">'
    + nw(String(all.length)) + (all.length === 1 ? ' connection' : ' connections')
    + (parts.length ? ' · ' + parts.join(' · ') : '')
    + (windowClause ? ' · ' + windowClause : '')
    + '</div>'
    + '</div>'
  );
}

// ── one row ─────────────────────────────────────────────────────────────────

function _lastCell(conn) {
  const ago = agoPhrase(conn.gapDays);
  if (!conn.lastCaptureDate) return '<span class="na">◇ never captured</span>';
  return (ago ? '<b>' + escapeHtml(ago) + '</b>' : '<span class="na">age unknown</span>')
    + '<span class="cst-sub">' + nw(String(conn.lastCaptureDate)) + '</span>';
}

function _windowCell(conn) {
  const w = windowReading(conn);
  if (w) {
    const tone = w.past ? ' hard' : (w.narrow ? ' warn' : '');
    return '<span class="cst-win' + tone + ' hz" aria-label="' + escapeHtml(w.text) + '" title="' + escapeHtml(
      w.text + '. '
      + 'Spotify for Artists keeps audience data for a rolling ' + w.days + ' days. '
      + (w.past
        ? 'Days older than that are no longer offered anywhere and cannot be captured later.'
        : 'Capture before ' + (w.closesOn || 'the window closes') + ' to keep every day of it.'))
      + '">' + nw(w.short) + '</span>';
  }
  if (conn.meter && conn.meter.state === 'never-captured') return '<span class="na">—</span>';
  return '<span class="na hz" title="' + escapeHtml(
    'This platform does not publish how long its dashboard keeps data, so no countdown is shown.')
    + '">no stated window</span>';
}

function _threadFlag(conn) {
  const t = conn.commentThreads;
  if (!t || !t.partial) return '';
  return '<span class="cst-flag hz" data-conn-partial-threads="1" title="' + escapeHtml(
    'In the stored comment snapshot' + (t.capturedAt ? ' of ' + t.capturedAt : '') + ', ' + t.partialPosts + ' of '
    + t.posts + ' posts hold fewer comments than the platform reports'
    + (t.unreadPosts ? ' (' + t.unreadPosts + ' with none read at all)' : '')
    + '. TikTok stops handing out later pages of a thread, so the run still reports success. Nothing is missing '
    + 'from the counts themselves — only the comment text beyond the first page.')
    + '">partial thread (pagination stopped) · ' + nw(t.partialPosts + ' of ' + t.posts) + ' posts</span>';
}

function _stateCell(conn) {
  const s = connectionStateOf(conn);
  const why = s === 'stale'
    ? (conn.healthWordReason || 'Overdue, not broken.')
    : (s === 'ungraded'
      ? (conn.healthAbsentReason || 'Nothing grades this connection yet.')
      : (conn.gradeCadence ? conn.gradeCadence.label : 'Graded by the freshness board.'));
  return (
    '<span class="cst-state ' + escapeHtml(s) + ' hz" title="' + escapeHtml(why) + '">'
    + '<span class="pip ' + escapeHtml(s) + '" aria-hidden="true"></span>'
    + escapeHtml(CONNECTION_STATE_LABELS[s]) + '</span>'
    + _threadFlag(conn)
  );
}

function _rowToggle(uid, open, label) {
  return (
    '<button type="button" class="cst-more' + (open ? ' on' : '') + '" data-action="row"'
    + ' data-uid="' + escapeHtml(uid) + '" aria-expanded="' + (open ? 'true' : 'false') + '"'
    + ' aria-label="' + escapeHtml((open ? 'Hide details for ' : 'Show details for ') + label) + '">'
    + (open ? 'Hide' : 'Details') + '<span class="cst-chev" aria-hidden="true">▾</span></button>'
  );
}

/**
 * renderStatusRow(conn, i, ctx) → the row, plus its details when open.
 */
export function renderStatusRow(conn, i, ctx) {
  if (!conn) return '';
  const uid = String(conn.uid || '');
  const open = !!(ctx && ctx.connOpen && ctx.connOpen === uid);
  const surf = _surfaceName(conn);
  const who = _who(conn);
  const s = connectionStateOf(conn);
  const label = [surf, who.main].filter(Boolean).join(' · ') || 'this connection';

  const plat = '<span class="cst-mark" aria-hidden="true">' + platformGlyph(String(conn.basePlatform || ''), 18) + '</span>'
    + '<span class="cst-pname">' + (surf ? escapeHtml(surf) : '<span class="na">◇ unnamed platform</span>') + '</span>';

  const whoCell = who.main
    ? '<b>' + escapeHtml(who.main) + '</b>' + (who.sub ? '<span class="cst-sub">' + escapeHtml(who.sub) + '</span>' : '')
    : '<span class="na">◇ no account name</span>';

  const act = conn.lane === 'node'
    ? '<span class="cst-mirror hz" title="' + escapeHtml(
      'Swept on the owner’s Mac and received here by sync. There is nothing to run on this device.')
      + '">synced</span>'
    : _captureLink(conn, 'cst-go');

  const detail = open
    ? '<div class="cst-det" role="row" data-conn-detail="' + escapeHtml(uid) + '">'
      + '<div class="cst-detcell" role="cell">'
      + (conn.lane === 'node' ? renderNodeFailureCard(conn, i, ctx) : renderConnectionCard(conn, i, ctx))
      + '</div></div>'
    : '';

  return (
    '<div class="cst-row ' + escapeHtml(s) + (open ? ' open' : '') + '" role="row" style="--i:' + (finiteNum(i) ?? 0) + '"'
    + ' data-conn-row="' + escapeHtml(uid) + '" data-conn-lane="' + escapeHtml(String(conn.lane || '')) + '">'
    + '<span class="cst-c cst-plat" role="cell">' + plat + '</span>'
    + '<span class="cst-c cst-who" role="cell">' + whoCell + '</span>'
    + '<span class="cst-c cst-lane" role="cell">' + escapeHtml(CONNECTION_LANE_LABELS[conn.lane] || '') + '</span>'
    + '<span class="cst-c cst-last" role="cell">' + _lastCell(conn) + '</span>'
    + '<span class="cst-c cst-wincell" role="cell">' + _windowCell(conn) + '</span>'
    + '<span class="cst-c cst-statecell" role="cell">' + _stateCell(conn) + '</span>'
    + '<span class="cst-c cst-act" role="cell">' + act + _rowToggle(uid, open, label) + '</span>'
    + '</div>'
    + detail
  );
}

function _absentRow(surface) {
  return (
    '<div class="cst-row absent" role="row" data-absent-row="' + escapeHtml(String(surface.key || '')) + '">'
    + '<span class="cst-c cst-plat" role="cell"><span class="cst-mark" aria-hidden="true">'
    + platformGlyph(String(surface.key || ''), 18) + '</span><span class="cst-pname">'
    + escapeHtml(String(surface.name || surface.key || '')) + '</span></span>'
    + '<span class="cst-c cst-who" role="cell"><span class="na">—</span></span>'
    + '<span class="cst-c cst-lane" role="cell">' + escapeHtml(CONNECTION_LANE_LABELS.pitch) + '</span>'
    + '<span class="cst-c cst-last" role="cell"><span class="na">◇ never captured</span></span>'
    + '<span class="cst-c cst-wincell" role="cell"><span class="na">—</span></span>'
    + '<span class="cst-c cst-statecell" role="cell"><span class="cst-state ungraded hz" data-absent-surface="'
    + escapeHtml(String(surface.key || '')) + '" title="' + escapeHtml(
      String(surface.name || surface.key || 'This surface') + ' belongs to the pitching set, but nothing has been '
      + 'captured for it under this artist. That is not a count of zero submissions.')
    + '"><span class="pip ungraded" aria-hidden="true"></span>'
    + escapeHtml(String(surface.tag || '◇ no connection row')) + '</span></span>'
    + '<span class="cst-c cst-act" role="cell"></span>'
    + '</div>'
  );
}

// ── the table ───────────────────────────────────────────────────────────────

const _HEAD = ['Platform', 'Account', 'Lane', 'Last capture', 'Window left', 'State', ''];

/** The collector-node group's one-line note, with the collector device when known. */
function _nodeNote(ctx) {
  const integ = (ctx && ctx.connIntegrity) || null;
  const dev = integ && integ.collector ? integ.collector : null;
  const device = dev && dev.name
    ? 'Collector: <b>' + escapeHtml(String(dev.name)) + '</b>'
    : '<span class="cst-neutral hz" title="' + escapeHtml(
      'Exactly one device collects social platforms. This build does not record which one, so none is named here. '
      + 'That is not an error.') + '">No collector device is recorded</span>';
  return 'Swept on the owner’s Mac and synced here — nothing to run on this device · ' + device;
}

/**
 * renderStatusTable(vm, ctx) → the table body for the whole board, grouped by
 * lane with a section row per lane. Honours the lane and attention filters the
 * bar sets (`ctx.connLane`, `ctx.connAtt`) through the adapter's own
 * `connectionPasses`, and says how many rows a filter hid.
 */
export function renderStatusTable(vm, ctx) {
  const view = { lane: (ctx && ctx.connLane) || 'all', att: !!(ctx && ctx.connAtt) };
  const all = (vm && Array.isArray(vm.connections)) ? vm.connections : [];
  const laneOn = (id) => view.lane === 'all' || view.lane === id;

  const groups = ['artists', 'pitch', 'node'].map((id) => {
    const inLane = all.filter((c) => c.lane === id);
    const shown = laneOn(id) ? inLane.filter((c) => connectionPasses(c, view)) : [];
    const absent = (id === 'pitch' && laneOn('pitch') && !view.att && vm && Array.isArray(vm.absentSurfaces))
      ? vm.absentSurfaces
      : [];
    const hidden = inLane.length - shown.length;
    if (!inLane.length && !absent.length) return '';

    const note = id === 'node'
      ? _nodeNote(ctx)
      : 'You open the platform’s own dashboard here and the app reads that page — nothing is fetched in the background.';
    const filt = hidden > 0
      ? '<span class="filtnote hz" title="' + escapeHtml(
        'Hidden by the current filter, not missing. Clear the filter to bring them back.')
        + '"><span class="gl" aria-hidden="true">⊘</span> ' + nw(hidden + '/' + inLane.length) + ' filtered out</span>'
      : '';

    const rows = shown.map((c, k) => renderStatusRow(c, k + 1, ctx)).join('') + absent.map(_absentRow).join('');

    return (
      '<div class="cst-group" role="rowgroup" data-conn-group="' + escapeHtml(id) + '">'
      + '<div class="cst-grow" role="row"><span class="cst-gcell" role="cell">'
      + '<span class="cst-gname">' + escapeHtml(CONNECTION_LANE_LABELS[id]) + '</span>'
      + '<span class="cst-gcount">' + nw(String(inLane.length)) + '</span>'
      + '<span class="cst-gnote">' + note + '</span>'
      + filt
      + '</span></div>'
      + (rows || '<div class="cst-row empty" role="row"><span class="cst-c" role="cell"><span class="na">'
        + escapeHtml('Every connection in this lane is hidden by the current filter.') + '</span></span></div>')
      + '</div>'
    );
  }).join('');

  return (
    '<div class="cst" role="table" aria-label="Connection status">'
    + '<div class="cst-thead" role="rowgroup"><div class="cst-hrow" role="row">'
    + _HEAD.map((h) => '<span class="cst-th" role="columnheader">' + escapeHtml(h) + '</span>').join('')
    + '</div></div>'
    + groups
    + '</div>'
  );
}
