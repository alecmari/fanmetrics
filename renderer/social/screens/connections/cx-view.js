// screens/connections/cx-view.js — Connections, 1.6 (DESIGN-1.6 §5.8, §1.7,
// §6, §7; optimize-16 w2a1, unit 2.9, 2026-09-25). Writer only.
//
// "What should we capture this week, and is anything broken?"
//
//   header   Connections · the lede · who it is for
//   Queue    <ol> "This week's captures": artist segment, the window status
//            line, one item per gesture (gesture first, reason chip, where,
//            "Unlocks Screen › Section", inset artist sub-rows, ONE tinted
//            Capture button: item 1, first artist), the Groover ownership
//            flag, the up-to-date fold
//   Side     "When collection runs" (the outcome, from run_type and the
//            scheduler record; the setting-vs-behaviour warning) and
//            "Windows & sign-ins"
//   Map      role=grid, one artist at a time; 250px label column, 40px week
//            cells (oldest hidden first by container query, up to 26), the
//            Now column; three families with fill + pattern + glyph; ↻ and ⇄
//            marks; the legend (in-view states, "More states"); the cell
//            popover with "Open the step that fixes this"; arrow keys
//   Sources  exceptions only, grouped by how each source is read, "Show all N"
//   History  run history, its own plate, on the map's own week columns: the
//            same label / week / Now geometry at the same plate width, so a
//            bar sits under the week it names
//
// Layout (container queries on the screen root `cx`, §6): 1280–2199 is
// `minmax(0,1fr) 400px`, areas "q side" / "cov cov" / "src src" / "hist
// hist" (then Sources, then Run history); ≥2200 is `880px minmax(0,1fr)`,
// areas "q cov" / "q side" / "src hist": the side cards directly under the
// map (align-self:start), Sources under the queue, Run history in the map's
// column so its weeks are the map's weeks. Width adds weeks to the map,
// never bigger boxes. data-scroll-edge="hard" (sticky map axis, §2.5).
//
// Renderer law: HTML strings, escapeHtml on every interpolation, delegated
// data-action (route-scoped `cx:*` + the existing `capture`), no Node, no
// glass on content. Writer-only controls go through writerOnly(). No Run-all.
import { escapeHtml } from '../../lib.js';
import { fmtDay } from '../../lib/passport-format.js';
import { sourceGlyph } from '../../components/passport.js';
import { writerOnly, ownerDataOnly } from '../../state/collect-role.js';
import {
  artistsOf, segmentOptions, normSegment, plateOf, dataOf,
  queueView, scheduleView, windowsView, coverageView, legendView, historyView, recentRows,
  cellDays, findCell, queueItemForRow, fmtWeekday, joinWords, FAMILY_WORDS,
  tilesView, findTile, tileDetail, runStripView, signInHistory, TILE_STATUS_WORDS,
  siteChangesView, siteChangeTip,
} from '../../adapters/collection-adapter.js';
import { renderWalkPreview, roleWords, walkModel } from './cx-walkthrough.js';
import { platformLogo, artistAvatar, infoTip } from '../../components/figure-kit.js';
import { capturesLeft } from '../../layout/bell-model.js';

const e = escapeHtml;

export const CX_READER_LINE = 'Connections lives on the Mac that captures.';

// ── small parts ─────────────────────────────────────────────────────────────

function _seg(plate, opts, current, label) {
  if (!opts || opts.length < 2) return '';
  return '<div class="cx-seg" role="group" aria-label="' + e(label) + '">'
    + opts.map((o) => '<button type="button" class="cx-seg__b' + (o.id === current ? ' is-on' : '') + '"'
      + ' data-action="cx:seg" data-plate="' + e(plate) + '" data-id="' + e(o.id) + '"'
      + ' aria-pressed="' + (o.id === current ? 'true' : 'false') + '">' + e(o.label) + '</button>').join('')
    + '</div>';
}

function _plateHead(id, title, sub, right = '') {
  return '<header class="cx-ph">'
    + '<div class="cx-ph__txt"><h2 class="cx-ph__t" id="' + e(id) + '">' + e(title) + '</h2>'
    + (sub ? '<p class="cx-ph__sub">' + e(sub) + '</p>' : '') + '</div>'
    + (right ? '<div class="cx-ph__r">' + right + '</div>' : '')
    + '</header>';
}

function _plateError(plate, p) {
  const retry = p && p.kind === 'error'
    ? ' <button type="button" class="cx-link" data-action="cx:retry" data-plate="' + e(plate) + '">Retry</button>'
    : '';
  return '<p class="cx-err" role="status"><span class="cx-err__d" aria-hidden="true">—</span> '
    + e((p && p.message) || 'Not available.') + retry + '</p>';
}

function _monogram(name) {
  const s = String(name || '').trim();
  return '<span class="cx-mono" aria-hidden="true">' + e(s ? s.charAt(0) : '?') + '</span>';
}

// Pitching services have no platform glyph in the passport set; they share
// one neutral "pitch" mark here rather than the kernel's placeholder dot.
const PITCH_SERVICES = new Set(['submithub', 'dailyplaylists', 'groover']);
const PITCH_SVG = '<svg class="pp-src pp-src--row" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3.5 11.2 20.5 4l-5.6 16.3-3.7-6.6z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M11.2 13.7 20.5 4" fill="none" stroke="currentColor" stroke-width="1.9"/></svg>';

function _glyph(service) {
  const base = String(service || '').toLowerCase().replace(/_\d+$/, '');
  if (PITCH_SERVICES.has(base)) return PITCH_SVG;
  return sourceGlyph(service, { size: 'row', label: false });
}

const INFO_SVG = '<svg class="cx-ic" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 7.2v4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="4.9" r=".95" fill="currentColor"/></svg>';
const WARN_SVG = '<svg class="cx-ic" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 1.8 15 14H1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.3v3.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11.7" r=".9" fill="currentColor"/></svg>';
const CHEV_SVG = '<svg class="cx-chev" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PEN_SVG = '<svg class="cx-g" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M2 10l.6-2.4L8 2.2l1.8 1.8L4.4 9.4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';

// ── the queue ───────────────────────────────────────────────────────────────

function _captureBtn(ctx, item, artist, { tinted = false, compact = false } = {}) {
  const platform = item.step && item.step.platform;
  if (!platform) return '';
  const label = tinted ? 'Capture' : 'Capture…';
  // fix16 w-ui: main refuses the capture window on an edition reader as well,
  // so the door goes wherever owner data is read-only (ownerDataOnly also
  // removes it for a membership reader).
  return ownerDataOnly(ctx, '<a href="#/connections" class="cx-cap' + (tinted ? ' cx-cap--tint' : '') + (compact ? ' cx-cap--sm' : '') + '"'
    + ' data-action="capture" data-platform="' + e(platform) + '" data-account-id="' + e(artist.accountId) + '"'
    + ' aria-label="' + e('Open the ' + (item.service || platform) + ' capture for ' + artist.name) + '">' + e(label) + '</a>');
}

function _unlocks(item) {
  const u = Array.isArray(item.unlocks) ? item.unlocks : [];
  if (!u.length) return '';
  return '<p class="cx-item__u">Unlocks ' + u.map((x) => '<b>' + e(x.screen) + ' › ' + e(x.section) + '</b>'
    + (x.what ? '<span class="cx-item__what">: ' + e(x.what) + '</span>' : '')).join('; ') + '</p>';
}

// 2026-09-27 (owner-approved redesign): one compact row per gesture: the
// service logo and name, the data it needs in 2–3 words, the reason chip,
// and the ⓘ holding the full gesture, reason, where and "Unlocks" sentence.
// The steps stay behind "Show steps"; the artist sub-rows keep one Capture.
const KIND_WORDS = Object.freeze({ 'song-geo': 'song geography', 'track-sources': 'track sources' });

function _itemTip(item) {
  const u = (Array.isArray(item.unlocks) ? item.unlocks : []).map((x) => 'Unlocks ' + x.screen + ' › ' + x.section + (x.what ? ': ' + x.what : ''));
  return [item.gesture, item.reason, item.where ? 'Where: ' + item.where : null, ...u].filter(Boolean).join(' · ');
}

function _item(item, q, ctx, vm) {
  const walkOpen = ctx.connWalk === item.key;
  const walkId = 'cx-walk-' + String(item.key).replace(/[^a-z0-9-]/gi, '-');
  const isFirst = (a) => q.first && q.first.key === item.key && q.first.accountId === a.accountId;
  const chip = item.tierWords
    ? '<span class="cx-chip cx-chip--' + e(item.tier) + '">' + e(item.tierWords) + '</span>'
    : '';
  const deadline = item.deadline ? '<span class="cx-chip cx-chip--closing_window n">by ' + e(fmtWeekday(item.deadline)) + '</span>' : '';
  const what = Array.isArray(item.kinds) && item.kinds.length
    ? item.kinds.map((k) => KIND_WORDS[k] || String(k).replace(/-/g, ' ')).join(' & ')
    : '';
  const sub = (a) => _monogram(a.name) + '<span class="cx-sub__n">' + e(a.name) + '</span>'
    + '<span class="cx-sub__s">' + (a.lastSaved ? e(fmtDay(a.lastSaved)) : '') + (a.ageDays != null ? ' · <span class="n">' + e(String(a.ageDays)) + ' d</span>' : '') + '</span>'
    + infoTip(a.status || '', { label: a.name })
    + _captureBtn(ctx, item, a, { tinted: isFirst(a) });
  const who = item.single
    ? '<div class="cx-sub cx-sub--one">' + sub(item.artists[0]) + '</div>'
    : '<ul class="cx-subs" aria-label="Artists">' + item.artists.map((a) => '<li class="cx-sub">' + sub(a) + '</li>').join('') + '</ul>';
  const walk = walkOpen ? renderWalkPreview(item, { status: dataOf(vm, 'status'), id: walkId }) : '';
  const walkBtn = item.step && item.step.platform
    ? '<button type="button" class="cx-disc" data-action="cx:walk" data-key="' + e(item.key) + '"'
      + ' aria-expanded="' + (walkOpen ? 'true' : 'false') + '" aria-controls="' + e(walkId) + '">'
      + CHEV_SVG + (walkOpen ? 'Hide steps' : 'Show steps') + '</button>'
    : '';
  return '<li class="cx-item' + (ctx.connLeaving === item.key ? ' is-leaving' : '') + '" data-key="' + e(item.key) + '" id="cx-item-' + e(String(item.key).replace(/[^a-z0-9-]/gi, '-')) + '">'
    + '<span class="cx-item__ck" aria-hidden="true"></span>'
    + '<div class="cx-item__b">'
    + '<p class="cx-item__g">' + platformLogo(item.step && item.step.platform, 20)
    + '<span class="cx-item__gt"><b>' + e(item.service || '') + '</b>' + (what ? '<span class="cx-item__what">' + e(what) + '</span>' : '') + '</span>'
    + chip + deadline + infoTip(_itemTip(item), { label: item.service || 'Why' }) + '</p>'
    + who
    + walkBtn + walk
    + '</div></li>';
}

function _flag(f, ctx) {
  const line = String(f.line || '').replace(/\s*·\s*Reassign…\s*$/, '');
  const act = f.writerOnly !== false
    ? writerOnly(ctx, ' <a class="cx-link" href="#/music" data-action="route" data-route="music" data-section="pitching">Reassign in Pitching…</a>')
    : '';
  return '<p class="cx-flag" role="note">' + INFO_SVG + '<span>' + e(line) + act + '</span></p>';
}

function _fold(fold, ctx) {
  if (!fold) return '';
  const open = !!ctx.connFoldOpen;
  const names = fold.services.map((s) => s.label);
  const glyphs = fold.services.map((s) => _glyph(s.service)).join('');
  const line = 'Account figures up to date for ' + joinWords(names) + (fold.nextDue ? ' · next due ' + fmtWeekday(fold.nextDue) : '');
  const rows = open
    ? '<ul class="cx-fold__rows" id="cx-fold-rows">' + fold.rows.map((r) => '<li>' + _glyph(r.service) + '<span>' + e(r.name) + ' · ' + e(r.label) + '</span>'
      + '<span class="cx-fold__d n">last captured ' + e(fmtDay(r.lastCaptured)) + '</span></li>').join('') + '</ul>'
    : '';
  return '<div class="cx-fold">'
    + '<p class="cx-fold__l"><span class="cx-fold__g" aria-hidden="true">' + glyphs + '</span><span>' + e(line) + '</span>'
    + '<button type="button" class="cx-link" data-action="cx:fold" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="cx-fold-rows">' + (open ? 'Hide' : 'Show') + CHEV_SVG + '</button></p>'
    + rows + '</div>';
}

function _doneCard(ctx, vm, artists) {
  const d = ctx.connDone;
  if (!d) return '';
  const q = queueView(dataOf(vm, 'queue'), 'all');
  const next = q.items[0] || null;
  const saved = 'Saved: ' + (d.label || d.platform || 'the capture') + (d.artist ? ' for ' + d.artist : '') + (d.at ? ' · ' + fmtDay(d.at) : '');
  const body = next
    ? '<p class="cx-done__t">Next capture: ' + e(next.gesture || '') + '</p>'
      + '<p class="cx-done__s">' + e(joinWords(next.artists.map((a) => a.name))) + (next.reason ? ' · ' + e(next.reason) : '') + '</p>'
      + '<div class="cx-done__a">' + _captureBtn(ctx, next, next.artists[0], { tinted: true }) + '</div>'
    : '<p class="cx-done__t">Nothing else to capture this week.</p>';
  return '<section class="cx-done" role="status" aria-label="Next capture">'
    + '<p class="cx-done__k">' + e(saved) + '</p>' + body
    + '<button type="button" class="cx-done__x" data-action="cx:done-close" aria-label="Dismiss">'
    + '<svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M2 2l6 6M8 2 2 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button>'
    + '</section>';
}

// ── site changes (2026-09-30) ───────────────────────────────────────────────
// A platform changed how it serves the numbers: a different fact from an
// expired login (that one keeps "Sign in"). One compact row: logo, the
// "Site changed" chip, the plain message, ⓘ with every finding, Copy report,
// Dismiss. Only an open change is drawn; Dismiss goes through the existing
// health-event acknowledge (window.api.v2.health.ackEvents).

function _siteRow(r, ctx) {
  const dismiss = writerOnly(ctx, '<button type="button" class="cx-link cx-sc__b" data-action="cx:site-dismiss" data-id="' + e(r.id) + '">Dismiss</button>');
  return '<li class="cx-sc" data-site-change="' + e(r.id) + '">'
    + '<span class="cx-sc__top">' + platformLogo(r.platformKey, 18)
    + '<span class="cx-chip cx-chip--closing_window">' + WARN_SVG + 'Site changed</span>'
    + (r.artist ? '<span class="cx-sc__who">' + e(r.artist) + '</span>' : '')
    + (r.day ? '<span class="cx-sc__d n">' + e(fmtDay(r.day)) + '</span>' : '')
    + infoTip(siteChangeTip(r), { label: 'What changed' }) + '</span>'
    + '<p class="cx-sc__m">' + e(r.message) + '</p>'
    + '<span class="cx-sc__acts"><button type="button" class="cx-link cx-sc__b" data-action="cx:site-copy" data-id="' + e(r.id) + '">Copy report</button>' + dismiss + '</span>'
    + '</li>';
}

function _siteCard(vm, ctx, seg) {
  const p = plateOf(vm, 'status');
  if (!p || !p.ok) return '';
  const v = siteChangesView(p.data, seg);
  if (!v.total) return '';
  return '<section class="cx-plate cx-card cx-site" aria-labelledby="cx-sc-h">'
    + '<header class="cx-ch"><h2 class="cx-ch__t" id="cx-sc-h">Site changes</h2><span class="cx-ch__m n">' + e(String(v.total)) + '</span></header>'
    + '<ul class="cx-scs">' + v.rows.map((r) => _siteRow(r, ctx)).join('') + '</ul></section>';
}

// The capture-close line: the run that just closed recorded a site change.
function _driftCard(ctx) {
  const d = ctx.connDrift;
  if (!d || !d.line) return '';
  return '<section class="cx-done cx-done--drift" role="status" aria-label="Site changed">'
    + '<p class="cx-done__k">' + (d.platformKey ? platformLogo(d.platformKey, 16) : '') + '<span class="cx-chip cx-chip--closing_window">Site changed</span></p>'
    + '<p class="cx-done__s">' + e(d.line) + '</p>'
    + '<button type="button" class="cx-done__x" data-action="cx:drift-close" aria-label="Dismiss">'
    + '<svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M2 2l6 6M8 2 2 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button>'
    + '</section>';
}

// ── side cards ──────────────────────────────────────────────────────────────

function _schedCard(vm, ctx) {
  const p = plateOf(vm, 'schedule');
  const head = _plateHead('cx-s-h', 'When collection runs', 'From this Mac’s schedule and its run record');
  if (!p || !p.ok) return '<section class="cx-plate cx-card" aria-labelledby="cx-s-h">' + head + _plateError('schedule', p) + '</section>';
  const s = scheduleView(p.data, 'all');
  const artist = (a) => {
    let line = a.line || '';
    let name = a.name;
    if (name && line.startsWith(name + ': ')) line = line.slice(name.length + 2);
    else name = null;
    return '<li class="cx-sched__a">' + _monogram(a.name)
      + '<div><p class="cx-sched__l">' + (name ? '<b>' + e(name) + '</b>: ' : '') + e(line) + '</p>'
      + (a.outcomeLine ? '<p class="cx-sched__o">' + e(a.outcomeLine) + '</p>' : '')
      + a.warnings.map((w) => '<p class="cx-warn">' + WARN_SVG + '<span>' + e(w) + '</span></p>').join('')
      + '</div></li>';
  };
  const warnings = s.warnings.map((w) => '<p class="cx-warn" role="note">' + WARN_SVG + '<span>' + e(w) + '</span></p>').join('');
  const facts = [s.sharedClockLine, s.devicesLine].filter(Boolean).map((l) => '<p class="cx-fact">' + e(l) + '</p>').join('');
  const change = writerOnly(ctx, '<p class="cx-card__act"><a class="cx-link" href="#/settings" data-action="route" data-route="settings" data-section="connections-keys">Change…</a> <span class="cx-card__hint">Settings › Connections &amp; keys › Schedule</span></p>');
  return '<section class="cx-plate cx-card" aria-labelledby="cx-s-h">' + head
    + warnings
    + '<ul class="cx-sched">' + s.artists.map(artist).join('') + '</ul>'
    + facts + change + '</section>';
}

// ── the coverage map ────────────────────────────────────────────────────────

const CELL_GLYPH = Object.freeze({
  imported: () => PEN_SVG,
  zero_read: () => '<span class="cx-g t">0</span>',
  skipped: () => '<span class="cx-g t">skip</span>',
  carried: () => '<span class="cx-g t">…</span>',
  failed: () => '<span class="cx-g t">!</span>',
  cancelled: () => '<span class="cx-g t">–</span>',
});

function _cellInner(c) {
  let g = '';
  if (c.state === 'partial') g = c.count && c.count.n != null ? '<span class="cx-g t n">' + e(String(c.count.n)) + '</span>' : '';
  else if (CELL_GLYPH[c.state]) g = CELL_GLYPH[c.state]();
  let marks = '';
  if (c.overlays.includes('no_new_posts')) marks += '<span class="cx-ov cx-ov--np" aria-hidden="true"></span>';
  for (const m of c.marks) {
    if (m.type === 'switch') marks += '<span class="cx-mk" aria-hidden="true">↻</span>';
    else if (m.type === 'seam') marks += '<span class="cx-mk" aria-hidden="true">⇄</span>';
    else if (m.type === 'canary') marks += '<span class="cx-canary" aria-hidden="true"></span>';
  }
  return g + marks;
}

function _popover(row, cell, ctx, vm, view) {
  const words = roleWords(row.service) || null;
  const days = cellDays(cell, words);
  const q = dataOf(vm, 'queue');
  const item = row.lane === 'team' ? queueItemForRow(q, row, view.accountId) : null;
  let fix = '';
  if (cell.family !== 'collected' || row.now.grade !== 'current') {
    if (item) {
      fix = '<button type="button" class="cx-pop__fix" data-action="cx:fix" data-key="' + e(item.key) + '" data-account-id="' + e(view.accountId) + '">Open the step that fixes this</button>';
    } else if (row.lane === 'auto') {
      fix = '<a class="cx-pop__fix" href="#/settings" data-action="route" data-route="settings" data-section="connections-keys">Open Connections &amp; keys</a>';
    }
  }
  const list = days.length
    ? '<ul class="cx-pop__days" data-scroll-preserve="cx-pop-days">' + days.map((d) => '<li><span class="cx-pop__day n">' + e(d.day ? fmtDay(d.day) : '') + '</span>'
      + '<span class="cx-pop__what"><b>' + e(d.title) + '</b>' + (d.detail ? '<span>' + e(d.detail) + '</span>' : '') + '</span></li>').join('') + '</ul>'
    : '<p class="cx-pop__none">No runs or captures recorded this week.</p>';
  const note = row.note ? '<p class="cx-pop__note">' + e(row.note) + '</p>' : '';
  return '<div class="cx-pop' + (cell.back < 6 ? ' cx-pop--end' : '') + '" role="dialog" aria-label="' + e(row.label + ', week of ' + fmtDay(cell.week)) + '">'
    + '<p class="cx-pop__h"><b>' + e(row.label) + '</b> · ' + e(row.sub || '') + '</p>'
    + '<p class="cx-pop__s">Week of ' + e(fmtDay(cell.week)) + ' · <span class="cx-pop__st cx-fam--' + e(cell.family) + '">' + e(cell.words) + '</span></p>'
    + list + note + writerOnly(ctx, fix)
    + '</div>';
}

function _mapRow(row, view, ctx, vm, focusKey, firstRow) {
  const open = ctx.connCell && ctx.connCell.row === row.key ? ctx.connCell.week : null;
  const current = row.cells.length ? row.cells[row.cells.length - 1].week : null;
  const cells = row.cells.map((c) => {
    const tab = firstRow && c.week === current ? '0' : '-1';
    const label = row.label + (row.sub ? ', ' + row.sub : '') + ', week of ' + fmtDay(c.week) + ': ' + c.words;
    return '<div class="cx-gc" role="gridcell" data-back="' + c.back + '">'
      + '<button type="button" class="cx-c cx-s--' + e(c.state) + ' cx-fam--' + e(c.family) + (c.week === open ? ' is-open' : '') + '"'
      + ' tabindex="' + tab + '" data-action="cx:cell" data-row="' + e(row.key) + '" data-week="' + e(c.week) + '"'
      + ' title="' + e(label) + '" aria-label="' + e(label) + '" aria-haspopup="dialog" aria-expanded="' + (c.week === open ? 'true' : 'false') + '">'
      + _cellInner(c) + '</button>'
      + (c.week === open ? _popover(row, c, ctx, vm, view) : '')
      + '</div>';
  }).join('');
  const nowCls = 'cx-now cx-now--' + e(row.now.grade || 'none');
  const nowWords = row.now.line || row.now.words || '';
  return '<div class="cx-mr' + (focusKey && (focusKey === row.key || focusKey === row.connectionKey) ? ' is-focus' : '') + '" role="row" data-row="' + e(row.key) + '">'
    + '<div class="cx-ml" role="rowheader">' + _glyph(row.service)
    + '<span class="cx-ml__t" title="' + e(row.label + (row.sub ? ' · ' + row.sub : '') + (row.note ? ' · ' + row.note : '')) + '"><b>' + e(row.label) + '</b>'
    + (row.sub ? ' <span class="cx-ml__k">' + e(row.sub) + '</span>' : '')
    + (row.note ? '<span class="cx-ml__n">' + e(row.note) + '</span>' : '') + '</span></div>'
    + '<div class="cx-cells">' + cells + '</div>'
    + '<div class="' + nowCls + '" role="gridcell">' + e(nowWords) + '</div>'
    + '</div>';
}

function _swatch(state, family) {
  // A swatch shows the fill, pattern and glyph only: never a sample count.
  const overlays = state === 'no_new_posts' ? ['no_new_posts'] : [];
  return '<span class="cx-sw cx-c cx-s--' + e(state) + ' cx-fam--' + e(family) + '" aria-hidden="true">' + _cellInner({ state, count: null, overlays, marks: [] }) + '</span>';
}

const MARK_WORDS = Object.freeze({ switch: ['↻', 'Measure changed'], seam: ['⇄', 'Collection method changed'], canary: ['', 'Output looked broken'] });

// `data-back` on a legend entry = the newest week it appears in: the same
// container rule that hides that week hides the entry (in-view states only).
// `data-mback` on a More-states entry does the reverse: it shows only while
// that week is hidden. Weeks 0–3 never hide, so they need neither.
function _backAttr(back, name = 'data-back') {
  return back != null && back >= 4 ? ' ' + name + '="' + e(String(back)) + '"' : '';
}

function _legend(view, ctx) {
  const lg = legendView(view);
  const fams = lg.families.map((f) => '<li class="cx-lg__f"' + _backAttr(f.back) + '><span class="cx-lg__fw">' + e(f.words) + '</span>'
    + f.states.map((s) => '<span class="cx-lg__i"' + _backAttr(s.back) + '>' + _swatch(s.state, f.family) + e(s.words) + '</span>').join('') + '</li>').join('');
  const marks = lg.marks.map((m) => {
    const words = MARK_WORDS[m.type];
    if (!words) return '';
    return '<span class="cx-lg__i"' + _backAttr(m.back) + '><span class="cx-sw cx-sw--mk" aria-hidden="true">' + (m.type === 'canary' ? '<span class="cx-canary"></span>' : e(words[0])) + '</span>' + e(words[1]) + '</span>';
  }).join('');
  const markBack = lg.marks.length ? Math.min(...lg.marks.map((m) => m.back)) : null;
  const moreOpen = !!ctx.connMoreStates;
  const more = lg.more.length
    ? '<button type="button" class="cx-link" data-action="cx:more" aria-expanded="' + (moreOpen ? 'true' : 'false') + '" aria-controls="cx-lg-more">More states' + CHEV_SVG + '</button>'
      + (moreOpen ? '<p class="cx-lg__more" id="cx-lg-more">' + lg.more.map((s) => '<span class="cx-lg__i cx-lg__m"' + _backAttr(s.back, 'data-mback') + '>' + _swatch(s.state, s.family) + e(FAMILY_WORDS[s.family] + ' · ' + s.words) + '</span>').join('') + '</p>' : '')
    : '';
  return '<div class="cx-lg"><ul class="cx-lg__fams">' + fams + (marks ? '<li class="cx-lg__f"' + _backAttr(markBack) + '><span class="cx-lg__fw">Marks</span>' + marks + '</li>' : '') + '</ul>' + more + '</div>';
}

function _axis(view, label, { grid = true, now = 'Now' } = {}) {
  // In the map it is the grid's column-header row; over the run history it is
  // the same labels drawn again (aria-hidden: each history row says its dates).
  const r = (role) => (grid ? ' role="' + role + '"' : '');
  return '<div class="cx-mr cx-mr--head"' + r('row') + (grid ? '' : ' aria-hidden="true"') + '>'
    + '<div class="cx-ml"' + r('columnheader') + '>' + e(label) + '</div>'
    + '<div class="cx-cells">' + view.labels.map((l, i) => '<div class="cx-gc cx-wk' + (i === view.labels.length - 1 ? ' is-now' : '') + '"' + r('columnheader') + ' data-back="' + (view.labels.length - 1 - i) + '"'
      + (grid ? ' aria-label="' + e('Week of ' + l.full) + '"' : '') + '><span class="n">' + e(l.label) + '</span></div>').join('') + '</div>'
    + '<div class="cx-now cx-now--head"' + r('columnheader') + '>' + e(now) + '</div>'
    + '</div>';
}

function _historyPlate(vm, ctx, view, artists) {
  const p = plateOf(vm, 'ledger');
  const seg = normSegment(ctx.connHistSeg, artists);
  const head = _plateHead('cx-h-h', 'Run history',
    'From this Mac’s run record, newest first.' + (view ? ' Bars sit on the coverage map’s weeks.' : ''),
    _seg('hist', segmentOptions(artists), seg, 'Artist'));
  if (!p || !p.ok) return '<section class="cx-plate cx-hist" aria-labelledby="cx-h-h">' + head + _plateError('ledger', p) + '</section>';
  const h = historyView(p.data, seg, view ? view.weeks : []);
  const firstWeek = view && view.weeks.length ? view.weeks[0] : null;
  const inView = h.rows.filter((r) => !firstWeek || String(r.to || r.from || '') >= firstWeek || r.ongoing);
  const all = !!ctx.connRunsAll;
  // w2a1i: 'Both' shares the recent rows between the artists (recentRows).
  const shown = all ? h.rows : recentRows(inView, 8);
  const row = (r) => {
    const span = view ? view.weeks.map((w, i) => {
      const s = r.span[i];
      // Unitless fractions of the week; the CSS turns them into offsets.
      const bar = s ? '<i class="cx-hb cx-hb--' + e(r.kind) + '" style="--a:' + e(String(Math.round(s.from * 1000) / 1000)) + ';--b:' + e(String(Math.round((1 - s.to) * 1000) / 1000)) + '"></i>' : '';
      return '<div class="cx-gc cx-hc" data-back="' + (view.weeks.length - 1 - i) + '" aria-hidden="true">' + bar + '</div>';
    }).join('') : '';
    return '<li class="cx-hr">'
      + '<p class="cx-hr__t">' + e(r.title || '') + '</p>'
      + (r.detail ? '<p class="cx-hr__d">' + e(r.detail) + '</p>' : '')
      + '<div class="cx-mr cx-mr--hist">'
      + '<div class="cx-ml cx-hr__w"><span class="n">' + e(r.dates) + '</span>' + (seg === 'all' ? ' · ' + e(r.artist) : '') + '</div>'
      + '<div class="cx-cells">' + span + '</div>'
      + '<div class="cx-now cx-hr__days n">' + e(r.daysWords || '') + '</div>'
      + '</div></li>';
  };
  const list = shown.length
    ? '<ol class="cx-hrows">' + shown.map(row).join('') + '</ol>'
    : '<p class="cx-empty">No outages or quiet spans in these weeks.</p>';
  const more = h.rows.length > shown.length || all
    ? '<button type="button" class="cx-link cx-hist__all" data-action="cx:runs" aria-expanded="' + (all ? 'true' : 'false') + '">'
      + (all ? 'Show recent only' : 'All runs (' + h.rows.length + ')') + CHEV_SVG + '</button>'
    : '';
  const raw = all && h.umbrella.length
    ? '<div class="cx-runs-wrap" data-scroll-preserve="cx-runs" tabindex="0" role="region" aria-label="Collection runs"><table class="cx-runs"><caption>Collection runs, newest first</caption><thead><tr><th scope="col">Day</th><th scope="col">Run</th><th scope="col">Result</th></tr></thead><tbody>'
      + h.umbrella.map((u) => '<tr><td class="n">' + e(fmtDay(u.day)) + '</td><td>' + e(u.label || '') + '</td><td class="n">'
        + e(u.succeeded != null && u.total != null ? u.succeeded + ' of ' + u.total + ' succeeded' : (u.status || '')) + '</td></tr>').join('')
      + '</tbody></table></div>'
    : '';
  const axis = view && shown.length ? _axis(view, seg === 'all' ? 'Dates · artist' : 'Dates', { grid: false, now: 'Length' }) : '';
  return '<section class="cx-plate cx-hist" aria-labelledby="cx-h-h">' + head
    + '<div class="cx-mapbox cx-histbox">' + axis + list + '</div>' + more + raw + '</section>';
}

function _mapArtist(ctx, artists) {
  if (ctx.connMapArtist && artists.some((a) => a.accountId === ctx.connMapArtist)) return ctx.connMapArtist;
  if (ctx.activeArtistId && artists.some((a) => a.accountId === ctx.activeArtistId)) return ctx.activeArtistId;
  return (artists[0] && artists[0].accountId) || null;
}

function _coveragePlate(vm, ctx, artists, mapArtist, view) {
  const p = plateOf(vm, 'coverage');
  const opts = artists.map((a) => ({ id: a.accountId, label: a.name }));
  const sub = view && view.caption ? view.caption : 'Each square is one week. Solid = collected. Click any square to see what happened.';
  const head = _plateHead('cx-c-h', 'Coverage map', sub, _seg('map', opts, mapArtist, 'Artist on the map'));
  if (!p || !p.ok) return '<section class="cx-plate cx-cov" aria-labelledby="cx-c-h">' + head + _plateError('coverage', p) + '</section>';
  if (!view) {
    const who = (artists.find((a) => a.accountId === mapArtist) || {}).name;
    return '<section class="cx-plate cx-cov" aria-labelledby="cx-c-h">' + head
      + '<p class="cx-empty">' + e(who ? 'No coverage recorded for ' + who + ' yet.' : 'No coverage recorded yet.') + '</p></section>';
  }
  const focusKey = ctx.connFocus && (!ctx.connFocus.accountId || ctx.connFocus.accountId === view.accountId) ? (ctx.connFocus.rowKey || ctx.connFocus.connectionKey || null) : null;
  let firstRow = true;
  const nRows = view.lanes.reduce((n, l) => n + l.rows.length, 0);
  const lanes = view.lanes.map((l, li) => '<div role="rowgroup" aria-labelledby="cx-lane-' + li + '">'
    + '<div class="cx-lane" role="row"><div role="rowheader" id="cx-lane-' + li + '" aria-colspan="' + (view.weeks.length + 2) + '">' + e(l.title) + '</div></div>'
    + l.rows.map((r) => { const h = _mapRow(r, view, ctx, vm, focusKey, firstRow); firstRow = false; return h; }).join('')
    + '</div>').join('');
  // The Groover ownership flag is said once, in the queue (§1.3 'each fact is said once').
  const count = nRows + (nRows === 1 ? ' source' : ' sources');
  return '<section class="cx-plate cx-cov" aria-labelledby="cx-c-h">' + head
    + '<div class="cx-mapbox">'
    + '<div class="cx-map" role="grid" aria-labelledby="cx-c-h" aria-describedby="cx-map-cap" aria-rowcount="' + (nRows + 1) + '" aria-colcount="' + (view.weeks.length + 2) + '" data-map-artist="' + e(view.accountId) + '">'
    + _axis(view, view.name + ' · ' + count)
    + lanes
    + '</div>'
    + '<p class="cx-mapcap" id="cx-map-cap">' + e(view.dayBasis ? view.dayBasis + '. ' : '') + 'Arrow keys move between squares; Return opens one; Esc closes it.</p>'
    + _legend(view, ctx)
    + '</div>'
    + '</section>';
}

// ── 2026-09-27 owner-approved redesign (.sa-work/mocks/connections) ────────
//
//   header   Connections · the health bar and its five counts · Both/artist
//   Platforms one card per artist, tiles in Social / For Artists / Pitching:
//            logo, @handle, status dot, freshness bar (age against the
//            model's own interval), "read N d ago", one action
//   right    This week (the capture queue as a checklist, steps behind Show
//            steps, reasons behind ⓘ), the Spotify 28-day window, the 7-day
//            run strip with the setting-vs-behaviour chip, Sign-ins
//   sheet    a tile opens its platform detail (history strip, what a read
//            brings, what it unlocks, How, recent errors)
//   panes    the coverage map and run history sit behind "Coverage by week"
//            and "Run history" (ctx.connPane), unchanged inside
//
// Honesty kept: overdue is Due, never Broken; unscheduled pitching and
// stopped collectors are the hollow dot; absent is never 0 (no interval → no
// bar); only the runbook's real steps; no Run-all; writer-only doors.

const STATUS_ORDER = ['fine', 'due', 'signin', 'broken', 'unscheduled'];
const STATUS_LEGEND = Object.freeze({ fine: 'fine', due: 'due', signin: 'needs sign-in', broken: 'broken', unscheduled: 'not scheduled' });
const SESSION_WORDS = 'Shared keeps one trusted Apple session and one saved sign-in, so fewer 2FA codes.';

function _dot(st) {
  return '<span class="cx-sdot cx-sdot--' + e(st) + '" aria-hidden="true"></span>';
}

function _healthBar(tv) {
  const total = tv.total || 0;
  const bar = total
    ? STATUS_ORDER.filter((s) => tv.counts[s]).map((s) => '<i class="cx-hb-' + e(s) + '" style="--w:' + (Math.round((tv.counts[s] / total) * 1000) / 10) + '%"></i>').join('')
    : '';
  const label = STATUS_ORDER.map((s) => tv.counts[s] + ' ' + STATUS_LEGEND[s]).join(', ');
  const leg = STATUS_ORDER.map((s) => '<span class="cx-hl' + (tv.counts[s] ? '' : ' is-zero') + '">' + _dot(s) + '<b class="n">' + e(String(tv.counts[s])) + '</b>' + e(STATUS_LEGEND[s]) + '</span>').join('');
  return '<div class="cx-health"><span class="cx-hbar" role="img" aria-label="' + e(label) + '">' + bar + '</span><span class="cx-hlegend">' + leg + '</span></div>';
}

function _scopeOf(ctx, accountId, platform) {
  const m = ctx && ctx.connScopes && typeof ctx.connScopes === 'object' ? ctx.connScopes : null;
  return m && m[accountId + ':' + platform] === 'artist' ? 'artist' : 'shared';
}

function _tileAction(t, ctx) {
  if (t.status === 'signin') {
    return writerOnly(ctx, '<a class="cx-tact cx-tact--warn" href="#/settings" data-action="route" data-route="settings" data-section="connections-keys">Sign in</a>');
  }
  if (t.capture) {
    return ownerDataOnly(ctx, '<a href="#/connections" class="cx-tact' + (t.status === 'due' ? ' cx-tact--tint' : '') + '" data-action="capture" data-platform="' + e(t.capture) + '" data-account-id="' + e(t.accountId) + '"'
      + ' aria-label="' + e('Capture ' + t.label + ' for ' + t.artist) + '">Capture</a>');
  }
  return '';
}

function _tile(t, ctx) {
  const open = ctx.connTile && ctx.connTile.key === t.key && ctx.connTile.accountId === t.accountId;
  const who = (t.persona ? '<em>' + e(t.persona) + '</em> · ' : '') + e(t.handle ? '@' + t.handle : t.artist);
  const mid = t.why && (t.status === 'due' || t.status === 'broken' || t.status === 'signin')
    ? '<span class="cx-tile__why">' + e(t.why) + '</span>'
    : '<span class="cx-fbar cx-fbar--' + e(t.status) + '" aria-hidden="true">' + (t.fill != null ? '<i style="--w:' + Math.max(6, Math.round(t.fill * 100)) + '%"></i>' : '') + '</span>';
  const age = t.status === 'unscheduled' && t.conn && t.conn.grade === 'stopped'
    ? (t.why || '')
    : (t.ageWords || (t.conn && t.conn.lastCollected ? '' : 'never read'));
  const scope = t.capture && _scopeOf(ctx, t.accountId, t.capture) === 'artist' ? '<span class="cx-chip cx-chip--scope">separate sign-in</span>' : '';
  const site = t.siteChanges && t.siteChanges.length ? '<span class="cx-chip cx-chip--closing_window cx-chip--scope">Site changed</span>' : '';
  const title = [t.label, t.handle ? '@' + t.handle : t.artist, TILE_STATUS_WORDS[t.status], t.gradeLine, t.expectedWords ? 'aim ' + t.expectedWords : null].filter(Boolean).join(' · ');
  const hasAct = !!_tileAction(t, ctx);
  return '<li class="cx-tile cx-tile--' + e(t.status) + (open ? ' is-open' : '') + '" data-tile="' + e(t.key) + '">'
    + '<button type="button" class="cx-tile__main" data-action="cx:tile" data-key="' + e(t.key) + '" data-account-id="' + e(t.accountId) + '"'
    + ' title="' + e(title) + '" aria-label="' + e(title) + '" aria-haspopup="dialog" aria-expanded="' + (open ? 'true' : 'false') + '">'
    + '<span class="cx-tile__top">' + platformLogo(t.platformKey || t.base, 20) + '<span class="cx-tile__n">' + e(t.label) + '</span></span>'
    + '<span class="cx-tile__h">' + who + '</span>'
    + mid
    + '<span class="cx-tile__foot"><span class="cx-tile__age n">' + e(age) + '</span>'
    + '<span class="cx-tile__chips">' + site + scope + (hasAct ? '' : '<span class="cx-tile__open">Open</span>') + '</span></span>'
    + '</button>'
    + _tileAction(t, ctx)
    + '</li>';
}

function _artistCard(a, ctx) {
  // 1.9 Task 21: this chip counts SOURCES (tiles due, signed out or broken),
  // not captures, so its words say so; the captures to do are the header's.
  const chip = a.due
    ? '<span class="cx-chip cx-chip--overdue">' + e(a.due + (a.due === 1 ? ' source needs attention' : ' sources need attention')) + '</span>'
    : '<span class="cx-chip cx-chip--fine">all fine</span>';
  const lanes = a.lanes.map((l) => '<div class="cx-lane2"><span>' + e(l.title) + '</span><span class="cx-lane2__n n">· ' + e(String(l.tiles.length)) + '</span><span class="cx-lane2__r" aria-hidden="true"></span></div>'
    + '<ul class="cx-tiles" aria-label="' + e(a.name + ' · ' + l.title) + '">' + l.tiles.map((t) => _tile(t, ctx)).join('') + '</ul>').join('');
  return '<section class="cx-plate cx-art" aria-label="' + e(a.name) + '">'
    + '<header class="cx-art__h">' + artistAvatar(a.name, 30) + '<h3 class="cx-art__t">' + e(a.name) + '</h3>'
    + '<span class="cx-art__m n">' + e(a.total + (a.total === 1 ? ' source' : ' sources')) + '</span>' + chip
    + '<span class="cx-sp"></span><button type="button" class="cx-link" data-action="cx:pane" data-pane="coverage" data-account-id="' + e(a.accountId) + '">Coverage by week' + CHEV_SVG + '</button></header>'
    + lanes + '</section>';
}

function _platforms(vm, ctx, tv) {
  const p = plateOf(vm, 'status');
  const tip = infoTip('The bar is the time since the last read, against how often it is read. Overdue means due, never broken.', { label: 'The bar' });
  const ok = !!(p && p.ok);
  const head = '<section class="cx-plate cx-hplate" aria-labelledby="cx-p-h"><header class="cx-hp"><h2 class="cx-hp__t" id="cx-p-h">Platforms</h2>'
    + (ok ? _healthBar(tv) : '') + tip + '</header>'
    + (ok ? '' : _plateError('status', p)) + '</section>';
  if (!ok) return '<div class="cx-platforms">' + head + '</div>';
  const cards = tv.artists.length ? tv.artists.map((a) => _artistCard(a, ctx)).join('') : '<section class="cx-plate"><p class="cx-empty">No sources yet.</p></section>';
  return '<div class="cx-platforms">' + head + cards + '</div>';
}

function _weekCard(vm, ctx, artists, seg) {
  const p = plateOf(vm, 'queue');
  const names = seg === 'all' ? joinWords(artists.map((a) => a.short)) : ((artists.find((a) => a.accountId === seg) || {}).short || '');
  if (!p || !p.ok) return '<section class="cx-plate cx-card cx-q" aria-labelledby="cx-q-h">' + _plateHead('cx-q-h', 'This week', null) + _plateError('queue', p) + '</section>';
  const q = queueView(p.data, seg);
  // 1.9 Task 21 fix round (R127): the chip counts with the header's one rule
  // (capturesLeft: one per capture, skipped sources left out), following the
  // artist segment the list follows; on "all" it is the header's number.
  const left = capturesLeft(p.data, { artistId: seg === 'all' ? null : seg });
  const chipTxt = left && left.total > 0 ? left.total + ' to do' + (names ? ' · ' + names : '') : '';
  const right = (chipTxt ? '<span class="cx-chip">' + e(chipTxt) + '</span>' : '')
    + (q.status && q.status.line ? infoTip(q.status.line, { label: 'This week' }) : '');
  const list = q.empty
    ? '<p class="cx-empty">' + e(q.emptyLine || 'Nothing to capture this week.') + '</p>'
    : '<ol class="cx-items">' + q.items.map((it) => _item(it, q, ctx, vm)).join('') + '</ol>';
  return '<section class="cx-plate cx-card cx-q" aria-labelledby="cx-q-h">' + _plateHead('cx-q-h', 'This week', null, right)
    + list + _fold(q.fold, ctx) + q.flags.map((f) => _flag(f, ctx)).join('') + '</section>';
}

function _windowCard(vm, seg) {
  const qp = plateOf(vm, 'queue');
  if (!qp || !qp.ok) return '';
  const w = windowsView({ queue: qp.data, ledger: dataOf(vm, 'ledger') }, seg);
  return w.windows.map((x, i) => {
    const days = x.days || null;
    const left = x.daysLeft;
    const cells = days && left != null
      ? '<div class="cx-cd" role="img" aria-label="' + e(left + ' of ' + days + ' days left') + '">'
        + Array.from({ length: days }, (_, k) => '<i class="' + (k < days - left ? 'is-used' : '') + (k === days - left - 1 ? ' is-today' : '') + '"></i>').join('') + '</div>'
      : '';
    const tip = [x.deadline ? 'Capture by ' + fmtWeekday(x.deadline) : null, x.what ? 'to keep ' + x.what + ' continuous' : null, x.dataThrough ? '(data through ' + fmtDay(x.dataThrough) + ')' : null].filter(Boolean).join(' ');
    return '<section class="cx-plate cx-card cx-win2" aria-labelledby="cx-w-h-' + i + '">'
      + '<header class="cx-ch">' + platformLogo(x.service, 18) + '<h2 class="cx-ch__t" id="cx-w-h-' + i + '">' + e(x.label + (days ? ' ' + days + '-day window' : ' window')) + '</h2>'
      + (x.who ? '<span class="cx-chip">' + e(x.who) + '</span>' : '') + '</header>'
      + (left != null ? '<p class="cx-cd__n"><span class="cx-cd__big n">' + e(String(left)) + '</span><span class="cx-cd__of">' + e(days ? 'of ' + days + ' days left' : 'days left') + '</span>'
        + (x.deadline ? '<span class="cx-chip cx-chip--closing_window n">capture by ' + e(fmtWeekday(x.deadline)) + '</span>' : '') + infoTip(tip, { label: 'Window' }) + '</p>' : '')
      + cells
      + (x.dataThrough || x.deadline ? '<p class="cx-cd__ax n"><span>' + e(x.dataThrough ? 'data through ' + fmtDay(x.dataThrough) : '') + '</span><span>' + e(x.deadline ? fmtDay(x.deadline) : '') + '</span></p>' : '')
      + '</section>';
  }).join('');
}

function _stripCard(vm, ctx, seg) {
  const sp = plateOf(vm, 'schedule');
  const head = (sub) => '<header class="cx-ch"><h2 class="cx-ch__t" id="cx-s-h">When collection runs</h2>' + (sub ? '<span class="cx-ch__m n">' + e(sub) + '</span>' : '') + '</header>';
  if (!sp || !sp.ok) return '<section class="cx-plate cx-card" aria-labelledby="cx-s-h">' + head(null) + _plateError('schedule', sp) + '</section>';
  const r = runStripView({ schedule: sp.data, queue: dataOf(vm, 'queue') }, seg);
  if (!r) return '<section class="cx-plate cx-card" aria-labelledby="cx-s-h">' + head(null) + '<p class="cx-empty">No run record yet.</p></section>';
  const days = r.days.map((d) => {
    const label = fmtWeekday(d.day) + ': ' + (d.team ? 'team capture session; ' : '') + (d.auto.length ? 'automatic runs for ' + joinWords(d.auto) : 'no automatic run');
    return '<li class="cx-wd' + (d.today ? ' is-today' : '') + '" title="' + e(label) + '" aria-label="' + e(label) + '">'
      + '<span class="cx-wd__n">' + e(d.weekday) + '</span><span class="cx-wd__d n">' + e(String(d.date)) + '</span>'
      + '<span class="cx-wd__r" aria-hidden="true">' + (d.team ? '<i class="cx-rdot cx-rdot--team"></i>' : '') + d.auto.map(() => '<i class="cx-rdot"></i>').join('') + '</span></li>';
  }).join('');
  const warns = r.warnings.map((w) => '<span class="cx-wchip">' + '<span class="cx-chip cx-chip--closing_window">' + WARN_SVG
    + e(w.code === 'switch_off_but_scheduled_runs' ? 'Main switch is off, runs still ran' : 'Schedule and runs disagree') + '</span>'
    + infoTip(w.line, { label: 'Schedule' }) + '</span>').join('');
  const change = writerOnly(ctx, '<a class="cx-link" href="#/settings" data-action="route" data-route="settings" data-section="connections-keys">Change…</a>');
  return '<section class="cx-plate cx-card cx-strip" aria-labelledby="cx-s-h">' + head(fmtDay(r.from) + ' – ' + fmtDay(r.to))
    + '<ol class="cx-wk">' + days + '</ol>'
    + '<p class="cx-wleg"><span><i class="cx-rdot cx-rdot--team" aria-hidden="true"></i>team capture</span><span><i class="cx-rdot" aria-hidden="true"></i>automatic run (one per artist)</span></p>'
    + '<footer class="cx-pfoot">' + (warns ? '<div class="cx-pfoot__warn">' + warns + '</div>' : '')
    + '<span class="cx-pfoot__links">' + change
    + '<button type="button" class="cx-link" data-action="cx:pane" data-pane="history">Run history' + CHEV_SVG + '</button></span></footer></section>';
}

function _signCard(vm, ctx, seg) {
  const lp = plateOf(vm, 'ledger');
  const qp = plateOf(vm, 'queue');
  const head = '<header class="cx-ch"><h2 class="cx-ch__t" id="cx-si-h">Sign-ins</h2></header>';
  if ((!lp || !lp.ok) && (!qp || !qp.ok)) return '<section class="cx-plate cx-card" aria-labelledby="cx-si-h">' + head + _plateError('ledger', lp) + '</section>';
  const w = windowsView({ queue: qp && qp.ok ? qp.data : null, ledger: lp && lp.ok ? lp.data : null }, seg);
  const hist = lp && lp.ok ? signInHistory(lp.data, seg) : [];
  const open = !!ctx.connSignHist;
  const disc = hist.length
    ? '<button type="button" class="cx-link" data-action="cx:signhist" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="cx-si-list">History' + CHEV_SVG + '</button>'
    : '';
  const now = w.signIn.problems.length
    ? w.signIn.problems.map((l) => '<p class="cx-warn">' + WARN_SVG + '<span>' + e(l) + '</span></p>').join('')
    : '<p class="cx-sil">' + _dot('fine') + '<b>No sign-in problems</b><span class="cx-sp"></span>' + disc + '</p>';
  const last = w.signIn.last
    ? '<p class="cx-sess">' + INFO_SVG + '<span>Last: ' + e(w.signIn.last.artist) + ' · ' + e(fmtDay(w.signIn.last.day)) + '</span>' + infoTip(w.signIn.last.title, { label: 'Last sign-in problem' }) + '</p>'
    : '';
  const list = open && hist.length
    ? '<ul class="cx-si-list" id="cx-si-list">' + hist.map((h) => '<li><span class="n">' + e(fmtDay(h.day)) + '</span><span>' + e(h.artist + ' · ' + h.title) + '</span></li>').join('') + '</ul>'
    : '';
  const sess = w.session
    ? '<p class="cx-sess"><span>Last capture session · ' + e(fmtWeekday(w.session.day)) + '</span>'
      + infoTip(w.session.services.length ? w.session.services.map((s) => s.name + ': ' + s.list).join(' · ') : joinWords(w.session.names), { label: 'Session' }) + '</p>'
    : '<p class="cx-sess">No capture session on record.</p>';
  return '<section class="cx-plate cx-card cx-signs" aria-labelledby="cx-si-h">' + head + now + (w.signIn.problems.length ? disc : '') + last + list + sess + '</section>';
}

// ── the platform detail sheet ──────────────────────────────────────────────

function _methodLine(t) {
  const c = t.conn || {};
  if (c.lane === 'team') return c.pitching ? 'Captured by hand in the capture window; pitching has no schedule.' : 'Captured by hand in the capture window, from the artist’s For Artists pages.';
  if (c.lane === 'import') return 'Read from imported files.';
  const how = ({ api: 'the official API', browser: 'this Mac’s signed-in browser reader', public: 'the public page' }[c.method]) || 'this Mac';
  const when = c.scheduled === true ? 'on this Mac’s schedule' : (c.scheduled === false ? 'when the team runs it' : null);
  return 'Read automatically through ' + how + (when ? ', ' + when : '') + '. Read-only: nothing is posted or changed.';
}

function _scopeRow(t, ctx) {
  if (!t.capture || t.conn.pitching) return '';
  const cur = _scopeOf(ctx, t.accountId, t.capture);
  const b = (v, words) => '<button type="button" class="cx-seg__b' + (cur === v ? ' is-on' : '') + '" data-action="cx:scope" data-scope="' + v + '" data-platform="' + e(t.capture) + '" data-account-id="' + e(t.accountId) + '" aria-pressed="' + (cur === v ? 'true' : 'false') + '">' + e(words) + '</button>';
  return writerOnly(ctx, '<div class="cx-dsec cx-scope"><h4>Sign-in</h4>'
    + '<div class="cx-seg cx-seg--wide" role="group" aria-label="Capture sign-in">'
    + b('shared', 'Shared with the other artists (default)') + b('artist', 'Separate sign-in for this artist') + '</div>'
    + '<p class="cx-dnote">' + e(cur === 'shared'
      ? 'One ' + t.label + ' sign-in for every artist: pick the artist, then Resume.'
      : 'This artist keeps its own ' + t.label + ' sign-in.') + ' ' + e(SESSION_WORDS) + '</p></div>');
}

function _detailSheet(vm, ctx) {
  const sel = ctx.connTile;
  if (!sel) return '';
  const t = findTile(dataOf(vm, 'status'), dataOf(vm, 'ledger'), sel.accountId, sel.key);
  if (!t) return '';
  const d = tileDetail({ coverage: dataOf(vm, 'coverage'), queue: dataOf(vm, 'queue'), ledgerData: dataOf(vm, 'ledger') }, t);
  const sub = [t.handle ? '@' + t.handle : null, t.persona, t.artist].filter(Boolean).join(' · ');
  const chips = '<span class="cx-chip cx-chip--st-' + e(t.status) + '">' + _dot(t.status) + e(TILE_STATUS_WORDS[t.status]) + '</span>'
    + (t.ageWords ? '<span class="cx-chip n">' + e(t.ageWords) + '</span>' : '')
    + (t.expectedWords ? '<span class="cx-chip">' + e('aim ' + t.expectedWords) + '</span>' : '');
  const acts = [
    t.capture ? ownerDataOnly(ctx, '<a href="#/connections" class="cx-cap cx-cap--tint" data-action="capture" data-platform="' + e(t.capture) + '" data-account-id="' + e(t.accountId) + '">Capture now</a>') : '',
    t.status === 'signin' || (t.conn.lane === 'auto' && t.conn.method === 'browser' && !(t.siteChanges && t.siteChanges.length))
      ? writerOnly(ctx, '<a class="cx-cap" href="#/settings" data-action="route" data-route="settings" data-section="connections-keys">Sign in again…</a>') : '',
    '<button type="button" class="cx-link" data-action="cx:pane" data-pane="coverage" data-account-id="' + e(t.accountId) + '">Coverage by week' + CHEV_SVG + '</button>',
  ].filter(Boolean).join('');
  const weeks = d.weeks.length
    ? '<div class="cx-dsec"><h4>Last ' + e(String(d.weeks.length)) + ' weeks</h4><ol class="cx-dhist">' + d.weeks.map((w, i) => '<li class="cx-dh cx-fam--' + e(w.family) + ' cx-s--' + e(w.state) + (i === d.weeks.length - 1 ? ' is-now' : '') + '" title="' + e('Week of ' + fmtDay(w.week) + ': ' + w.words) + '" aria-label="' + e('Week of ' + fmtDay(w.week) + ': ' + w.words) + '"></li>').join('') + '</ol>'
      + '<p class="cx-dax n"><span>' + e(fmtDay(d.weeks[0].week)) + '</span><span>' + e(fmtDay(d.weeks[d.weeks.length - 1].week)) + '</span></p></div>'
    : '';
  const brings = d.brings.length ? '<div class="cx-dsec"><h4>Each read brings</h4><p class="cx-unl">' + d.brings.map((b) => '<span class="cx-chip">' + e(b) + '</span>').join('') + '</p></div>' : '';
  const unlocks = d.unlocks.length ? '<div class="cx-dsec"><h4>Unlocks</h4><p class="cx-unl">' + d.unlocks.map((u) => '<span class="cx-chip cx-chip--acc">' + e(u) + '</span>').join('') + '</p></div>' : '';
  const model = t.capture ? walkModel(t.capture) : null;
  const steps = model && model.steps.some((s) => s.n != null)
    ? '<ol class="cx-how">' + model.steps.filter((s) => s.n != null).map((s) => '<li><span class="cx-how__n n">' + e(String(s.n)) + '</span><span>' + e(s.title) + '</span></li>').join('') + '</ol>'
    : '';
  const how = '<div class="cx-dsec"><h4>How</h4><p class="cx-dnote">' + e(_methodLine(t)) + '</p>' + steps + '</div>';
  // 2026-09-27 (owner send-back): tileDetail()'s `notes` mixes the current
  // grade/sample sentences in with unrelated standing facts, and rendered
  // as loose <li> text those two ended up saying the same "N of M read,
  // reads up to K" fact twice above the error cards. Rebuild the same
  // grade/sample facts (from t.conn, the same source tileDetail reads) as
  // ONE card in the error-card style, and drop the raw sentences that card
  // now carries out of the loose notes list.
  const _conn = t.conn || {};
  const _gradeLine = _conn.gradeLine && _conn.grade !== 'current' ? _conn.gradeLine : null;
  // Only fold the sample sentence into the incomplete card when there IS an
  // incomplete grade to card up — a `current` connection's own sample note
  // (e.g. a capped account reading fewer than its ceiling by design) is not
  // an "incomplete" state and stays a plain note, unchanged.
  const _sampleLine = _gradeLine && _conn.sampleLine ? _conn.sampleLine + (_conn.ceiling && _conn.ceiling.line ? ' (' + _conn.ceiling.line + ')' : '') : null;
  const _dup = new Set([_gradeLine, _sampleLine].filter(Boolean));
  const looseNotes = d.notes.filter((n) => !_dup.has(n));
  const notes = looseNotes.length ? '<ul class="cx-dnotes">' + looseNotes.map((n) => '<li>' + e(n) + '</li>').join('') + '</ul>' : '';
  const incompleteTitle = _gradeLine ? _gradeLine.split(' · ')[0] : null;
  const incompleteDetail = _sampleLine || (_gradeLine && _gradeLine.includes(' · ') ? _gradeLine.split(' · ').slice(1).join(' · ') : null);
  const incompleteCard = incompleteTitle
    ? '<li class="cx-er"><span class="cx-er__d n">Now</span><span class="cx-er__m"><b>' + e(incompleteTitle) + '</b>'
      + (incompleteDetail ? '<span>' + e(incompleteDetail) + '</span>' : '') + '</span>'
      + '<span class="cx-chip cx-chip--st-broken">ongoing</span></li>'
    : '';
  const errs = (d.errors.length || incompleteCard)
    ? '<ul class="cx-errs">' + incompleteCard + d.errors.map((x) => '<li class="cx-er"><span class="cx-er__d n">' + e(x.from && x.to && x.to !== x.from ? fmtDay(x.from) + '–' + fmtDay(x.to) : fmtDay(x.from)) + '</span>'
      + '<span class="cx-er__m"><b>' + e(x.cause || 'No cause recorded') + '</b>' + (x.title ? '<span>' + e(x.title) + '</span>' : '') + '</span>'
      + (x.ongoing ? '<span class="cx-chip cx-chip--st-broken">ongoing</span>' : (x.recovered ? '<span class="cx-chip cx-chip--fine n">fixed ' + e(fmtDay(x.recovered)) + '</span>' : '')) + '</li>').join('') + '</ul>'
    : '<p class="cx-dnote">No failed runs in these weeks.</p>';
  const siteRows = t.siteChanges && t.siteChanges.length
    ? siteChangesView(dataOf(vm, 'status'), t.accountId).rows.filter((r) => t.siteChanges.includes(r.id))
    : [];
  const siteSec = siteRows.length ? '<div class="cx-dsec"><h4>Site changed</h4><ul class="cx-scs">' + siteRows.map((r) => _siteRow(r, ctx)).join('') + '</ul></div>' : '';
  return '<div class="cx-scrim" data-action="cx:tile-close" aria-hidden="true"></div>'
    + '<aside class="cx-sheet" role="dialog" aria-modal="true" aria-labelledby="cx-sheet-t">'
    + '<header class="cx-sheet__top">' + platformLogo(t.platformKey || t.base, 40)
    + '<div class="cx-sheet__id"><h2 class="cx-sheet__t" id="cx-sheet-t">' + e(t.label) + '</h2><p class="cx-sheet__sub">' + e(sub) + '</p><p class="cx-sheet__chips">' + chips + '</p></div>'
    + '<button type="button" class="cx-done__x cx-sheet__x" data-action="cx:tile-close" aria-label="Close"><svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M2 2l6 6M8 2 2 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button></header>'
    + '<div class="cx-sheet__body" data-scroll-preserve="cx-sheet">'
    + '<p class="cx-sheet__acts">' + acts + '</p>'
    + siteSec + weeks + brings + unlocks + _scopeRow(t, ctx) + how
    + '<div class="cx-dsec"><h4>Recent errors</h4>' + notes + errs + '</div>'
    + '</div></aside>';
}

// ── the week panes (coverage map, run history) ─────────────────────────────

function _pane(vm, ctx, artists) {
  const mapArtist = _mapArtist(ctx, artists);
  const cov = plateOf(vm, 'coverage');
  const view = cov && cov.ok ? coverageView(cov.data, mapArtist) : null;
  const back = '<p class="cx-back"><button type="button" class="cx-link" data-action="cx:pane" data-pane="">' + CHEV_SVG + 'Connections</button></p>';
  const body = ctx.connPane === 'history'
    ? _schedCard(vm, ctx) + _historyPlate(vm, ctx, view, artists)
    : _coveragePlate(vm, ctx, artists, mapArtist, view) + _historyPlate(vm, ctx, view, artists);
  return back + '<div class="cx-pane">' + body + '</div>';
}

// ── skeleton ────────────────────────────────────────────────────────────────

function _skeleton() {
  const line = (w) => '<span class="cx-sk" style="--w:' + w + '"></span>';
  const plate = (cls, id, title, rows) => '<section class="cx-plate ' + cls + '" aria-labelledby="' + id + '" aria-busy="true">'
    + _plateHead(id, title, null) + '<div class="cx-skl">' + rows + '</div></section>';
  const tiles = '<ul class="cx-tiles">' + Array.from({ length: 6 }, () => '<li class="cx-tile cx-tile--sk"><span class="cx-sk" style="--w:70%"></span><span class="cx-sk" style="--w:50%"></span></li>').join('') + '</ul>';
  return '<div class="cx-grid2">'
    + '<div class="cx-platforms">' + plate('cx-art', 'cx-p-h', 'Platforms', tiles) + '</div>'
    + '<div class="cx-side">' + plate('cx-card', 'cx-q-h', 'This week', line('90%') + line('70%') + line('80%'))
    + plate('cx-card', 'cx-s-h', 'When collection runs', line('80%') + line('60%'))
    + plate('cx-card', 'cx-si-h', 'Sign-ins', line('60%')) + '</div>'
    + '</div>';
}

// ── the screen ──────────────────────────────────────────────────────────────

// 1.9 Plan B, Task 21 (F7, D6): the header prints the workspace's captures to
// do with the shell's one rule (layout/bell-model.js capturesLeft, ruling
// R96), the same number as the sidebar and Today. An unreadable queue prints
// nothing (never 0); nothing to do prints nothing, as before.
function _capturesLine(vm) {
  const p = plateOf(vm, 'queue');
  const left = p && p.ok ? capturesLeft(p.data, { artistId: null }) : null;
  if (!left || left.total <= 0) return '';
  return '<p class="cx-head__count n">' + e(left.total + (left.total === 1 ? ' capture to do' : ' captures to do')) + '</p>';
}

function _head(health, seg) {
  return '<header class="cx-head">'
    + '<div class="cx-head__main"><h1 class="cx-title">Connections</h1>' + (health || '') + '</div>'
    + (seg ? '<div class="cx-head__act">' + seg + '</div>' : '')
    + '</header>';
}

/**
 * renderConnections16(vm, ctx) → the route's HTML. `vm` is
 * loadCollectionVM()'s output, or null while loading.
 */
export function renderConnections16(vm, ctx = {}) {
  if (ctx && ctx.collectRole === 'reader') {
    return '<div class="cx16 cx16--reader"><p class="cx-empty">' + e(CX_READER_LINE) + '</p></div>';
  }
  if (!vm) {
    return '<div class="cx16" data-scroll-edge="hard" data-cx-state="loading" aria-busy="true">' + _head('', '') + _skeleton() + '</div>';
  }
  const artists = artistsOf(vm);
  const seg = normSegment(ctx.connSeg, artists);
  const segCtl = _seg('q', segmentOptions(artists), seg, 'Artist');
  if (ctx.connPane === 'coverage' || ctx.connPane === 'history') {
    return '<div class="cx16' + (ctx.connFresh ? ' is-fresh' : '') + '" data-scroll-edge="hard" data-cx-state="ready" data-cx-pane="' + e(ctx.connPane) + '">'
      + _head('', '') + _pane(vm, ctx, artists) + '</div>';
  }
  const tv = tilesView(dataOf(vm, 'status'), { ledger: dataOf(vm, 'ledger'), seg });
  return '<div class="cx16' + (ctx.connFresh ? ' is-fresh' : '') + '" data-scroll-edge="hard" data-cx-state="ready">'
    + _head(_capturesLine(vm), segCtl)
    + _driftCard(ctx)
    // PLAN-TEAM-SYNC U8: the owner's "who is running what" plate ('' when the flag is off).
    + (typeof ctx.connTeamStrip === 'string' ? ctx.connTeamStrip : '')
    + _doneCard(ctx, vm, artists)
    + '<div class="cx-grid2">'
    + _platforms(vm, ctx, tv)
    + '<div class="cx-side">' + _weekCard(vm, ctx, artists, seg) + _siteCard(vm, ctx, seg) + _windowCard(vm, seg) + _stripCard(vm, ctx, seg) + _signCard(vm, ctx, seg) + '</div>'
    + '</div>'
    + _detailSheet(vm, ctx)
    + '</div>';
}

export { findCell };
