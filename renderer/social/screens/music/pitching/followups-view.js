// screens/music/pitching/followups-view.js — Pitching › Follow-ups
// (DESIGN-1.6 §5.4; optimize-16 w2b1, unit u25, 2026-09-25).
//
// Pure HTML strings. Every value comes from followups-model.js; this file
// escapes and lays out. Order, top to bottom:
//   1. the freshness notice (an inline row, not a banner) + writer capture buttons
//   2. a misattribution caution when this artist holds another artist's pitches
//   3. the truth cards: what each platform's own page said, beside our records
//   4. the lanes: Awaiting a reply · Pitch next · Recent outcomes
//   5. Performance, collapsed
// Numbers are counts of the team's own pitch records, printed with the noun
// beside them (`.n`, tabular lining figures). Pitch counts have no passport
// kind yet (DESIGN-1.6 §4.1 vocabulary), so they are not `.pp-num` buttons.
import { escapeHtml } from '../../../lib.js';
import { fmtCount, fmtPct, fmtDay } from '../../../lib/passport-format.js';
import { writerOnly, ownerDataOnly, canWriteOwnerData } from '../../../state/collect-role.js';
import { renderChart } from '../../../components/chart-kernel.js';
import * as kit from '../../../components/kit/index.js';
import { icon } from '../../../icons.js';
import { numAttrs } from '../../../components/number-menu.js';
import { rateWords, dedupeWords, followersFigure } from './followups-model.js';

const e = escapeHtml;
const n = (v) => (v == null ? null : fmtCount(v));

function _num(v, word, { big = false, reason = 'not on the page' } = {}) {
  const val = v == null
    ? `<span class="ptc-fig__v ptc-fig__v--absent" aria-hidden="true">—</span><span class="ptc-fig__why">${e(reason)}</span>`
    : `<span class="ptc-fig__v n">${e(n(v))}</span>`;
  return `<div class="ptc-fig${big ? ' ptc-fig--big' : ''}"${v == null ? ` aria-label="${e(word + ': no value, ' + reason)}"` : ''}>${val}<span class="ptc-fig__l">${e(word)}</span></div>`;
}

// ── 1 · freshness ───────────────────────────────────────────────────────────

// The warn mark from the one icon set (1.9 Plan D Task 12).
const WARN_ICON = icon('alert-triangle', { className: 'ptc-fresh__i' });

// A Pitching read that blocks trust (1.9 Plan D Task 11, S13): a platform
// holding waiting pitches that was never captured, or not for more than 14
// days (the adapter's own STALE_DAYS). Its line moves above the lanes as one
// banner; the quiet tray then keeps only the capture buttons.
export const FRESH_STALE_DAYS = 14;
export function freshnessBlocks(fresh, { now = null } = {}) {
  if (!fresh || !Array.isArray(fresh.platforms)) return false;
  const t = now == null ? Date.now() : Number(now);
  return fresh.platforms.some((p) => {
    if (!(p.pending > 0)) return false;
    const at = p.capturedAt ? Date.parse(p.capturedAt) : NaN;
    if (!Number.isFinite(at)) return true;
    return (t - at) / 86400000 > FRESH_STALE_DAYS;
  });
}

export function renderFreshness(fresh, ctx, { actsOnly = false } = {}) {
  if (!fresh) return '';
  const buttons = fresh.platforms
    .filter((p) => p.pending > 0)
    .map((p) => `<button type="button" class="btn sm ptc-cap" data-action="capture" data-platform="${e(p.key)}"`
      + `${ctx && ctx.activeArtistId ? ` data-account-id="${e(ctx.activeArtistId)}"` : ''}>Capture ${e(p.name)}</button>`)
    .join('');
  const acts = buttons ? ownerDataOnly(ctx, writerOnly(ctx, `<div class="ptc-fresh__acts" data-writer-only>${buttons}</div>`)) : '';
  if (actsOnly) return acts ? `<div class="ptc-fresh ptc-fresh--acts">${acts}</div>` : '';
  return `<div class="ptc-fresh" role="note">${WARN_ICON}<p class="ptc-fresh__t">${e(fresh.text)}.</p>`
    + acts
    + '</div>';
}

// ── 2 · misattribution ──────────────────────────────────────────────────────

export function renderMisattribution(groups, vm, ctx = null) {
  const canWrite = !ctx || canWriteOwnerData(ctx);
  if (!groups || !groups.length) return '';
  const byId = new Map(((vm && vm.submissions) || []).map((r) => [String(r.id), r]));
  const lines = groups.map((g) => {
    const ids = [];
    for (const id of g.rowIds || []) {
      const r = byId.get(String(id));
      for (const t of (r && r.twinIds) || [String(id)]) if (!ids.includes(t)) ids.push(t);
    }
    const btn = canWrite && g.matchedArtistId
      ? `<button type="button" class="ptc-link" data-action="pitch-rows-reassign" data-pitch-ids="${e(ids.join(','))}"`
        + ` data-to-account-id="${e(g.matchedArtistId)}" data-to-artist-name="${e(g.matchedArtistName || '')}"`
        + ` data-count="${e(String(g.count))}">Move to ${e(g.matchedArtistName || 'that artist')}…</button>`
      : '';
    return `<li>${e(g.text)}. ${btn}</li>`;
  }).join('');
  return `<div class="ptc-caution" role="note"><p class="ptc-caution__h">Pitches that look like another artist’s songs</p><ul>${lines}</ul></div>`;
}

// ── 3 · truth cards ─────────────────────────────────────────────────────────

// The Daily Playlists step chart (§5.4): full width, a dot per stored
// dashboard snapshot, the lowest value labelled. Drawn by the chart kernel,
// never forked:
//   · every snapshot is a `special` point, so the kernel draws each one as a
//     full dot (§4.9 "specials"), not the faint 2px capture dot;
//   · `interpolation: 'step'` asks the kernel to hold each reading until the
//     next capture (the dashboard total only changes at a snapshot). The
//     kernel reads it once its step option lands (unit report); until then
//     it draws its usual joined line and ignores the field;
//   · the lowest reading is always labelled under the plot, with its date,
//     even when it is the first reading.
// The drawn size (880×120) sits near the card's width at 1280–2560, so the plot
// fills the card and its marks barely scale; chart-fit keeps the type at size.
export const DP_CHART = Object.freeze({ width: 880, height: 120 });

// W2 integrate (2026-09-27): the lowest snapshot carries a `callout` — the
// kernel's direct point label (drawn on the plot as <text class="ck-callout">,
// kernel snippet handed to the chart-kernel owner). Until the kernel draws it,
// the same words print as a line under the plot, so the lowest value is never
// unlabelled; once the plot carries it, the line is not repeated.
export function dpCalloutText(low, now) {
  if (!low || low.approved == null) return '';
  return `Lowest: ${fmtCount(low.approved)} · ${fmtDay(low.at, now ? { now } : {})}`;
}

export function dpChartSeries(card, now) {
  if (!card || !card.history) return null;
  const lowAt = card.low ? card.low.at : null;
  const callout = dpCalloutText(card.low, now);
  return {
    id: 'dp-approved',
    label: 'Daily Playlists dashboard',
    noun: 'approved',
    metricKind: 'cumulative',
    expectedDays: 7,
    interpolation: 'step',
    points: card.history.map((h) => ({
      t: h.at, v: h.approved, source: 'dashboard', capturedAt: h.at, special: true,
      ...(lowAt != null && h.at === lowAt && callout ? { callout } : {}),
    })),
  };
}

function _dpChart(card, now) {
  const series = dpChartSeries(card, now);
  if (!series) return '';
  const opts = now ? { now } : {};
  const chart = renderChart(series, { ...DP_CHART, legend: false, title: 'Daily Playlists approvals by capture', now });
  const onPlot = chart.includes('ck-callout');
  const low = card.low && !onPlot
    ? `Lowest: ${fmtCount(card.low.approved)} approved on ${fmtDay(card.low.at, opts)}` : '';
  return `<div class="ptc-truth__chart">${chart}`
    + (low ? `<p class="ptc-truth__low">${e(low)}</p>` : '') + '</div>';
}

function _dpReconcile(card) {
  const r = card.reconcile;
  if (!r) return '';
  const ours = `Our records: ${fmtCount(r.ourTotal)} · ${fmtCount(r.ourApproved)} approved`;
  const dash = r.dashTotal != null
    ? `the dashboard says ${fmtCount(r.dashTotal)}${r.dashApproved != null ? ' · ' + fmtCount(r.dashApproved) + ' approved' : ''}`
    : 'the dashboard gave no total';
  const differ = r.differ > 0 ? `${r.differ} ${r.differ === 1 ? 'song differs' : 'songs differ'}` : 'every song agrees';
  return `<p class="ptc-truth__rec">${e(ours)}; ${e(dash)} · ${e(differ)}`
    + ` <button type="button" class="ptc-link" data-action="pitching-review-open" aria-haspopup="dialog">Review ›</button></p>`;
}

function _truthCard(card, now) {
  const head = `<header class="ptc-card__head"><h3 class="ptc-card__t">${e(card.name)} says</h3>`
    + `<p class="ptc-card__stamp">${e((card.source ? card.source + ' ' : '') + (card.checked || ''))}</p></header>`;
  let body = '';
  if (card.kind === 'dailyplaylists') {
    // W2 integrate (2026-09-27): figures + reconcile form one side column so a
    // wide pane lays them beside the full-width chart (22-music-pitch.css).
    body = `<div class="ptc-truth__side"><div class="ptc-figs">${card.figures.map((f) => _num(f.n, f.label, { big: true })).join('')}</div>`
      + _dpReconcile(card) + '</div>' + _dpChart(card, now);
  } else if (card.kind === 'submithub') {
    // SubmitHub's own figure, printed as SubmitHub gave it (a whole 15 stays "15%").
    const pctText = card.approvalPct != null
      ? (Number.isInteger(card.approvalPct) ? `${card.approvalPct}%` : fmtPct(card.approvalPct)) : null;
    const pct = card.approvalPct != null
      ? `<div class="ptc-fig ptc-fig--big"><span class="ptc-fig__v n">${e(pctText)}</span><span class="ptc-fig__l">of pitches approved</span></div>`
      : _num(null, 'approval rate', { big: true, reason: 'SubmitHub did not show it' });
    const credits = card.credits.length
      ? `<div class="ptc-fig ptc-fig--big ptc-fig--credits"><span class="ptc-fig__v n">${card.credits.map((c) => `${e(fmtCount(c.n))} <span class="ptc-fig__k">${e(c.kind)}</span>`).join('<span class="ptc-fig__sep" aria-hidden="true"> · </span>')}</span><span class="ptc-fig__l">credits spent</span></div>`
      : '';
    const rec = card.records;
    body = `<div class="ptc-figs">${card.figures.map((f) => _num(f.n, f.label, { big: true })).join('')}${pct}${credits}</div>`
      + `<p class="ptc-truth__rec">${e(`Our records: ${fmtCount(rec.total)} ${rec.total === 1 ? 'pitch' : 'pitches'} · ${fmtCount(rec.accepted)} approved · ${fmtCount(rec.rejected)} declined · ${fmtCount(rec.pending)} awaiting.`)}`
      + '</p>';
  } else if (card.kind === 'groover') {
    const rec = card.records;
    const loaded = card.loaded ? `Our records hold ${fmtCount(card.loaded.loaded)} of the ${fmtCount(card.loaded.of)} responses` : `Our records: ${fmtCount(rec.total)}`;
    body = `<div class="ptc-figs">${card.figures.map((f) => _num(f.n, f.label, { big: true })).join('')}</div>`
      + `<p class="ptc-truth__rec">${e(loaded + ` · ${fmtCount(rec.accepted)} approved · ${fmtCount(rec.rejected)} declined.`)}</p>`;
  } else {
    const rec = card.records;
    body = `<p class="ptc-truth__rec">${e(`Our records: ${fmtCount(rec.total)} · ${fmtCount(rec.accepted)} approved.`)}</p>`;
  }
  return `<article class="ptc-card ptc-truth ptc-truth--${e(card.kind)}" aria-label="${e(card.name + ' says')}">${head}${body}</article>`;
}

export function renderTruth(cards, now) {
  if (!cards || !cards.length) return '';
  return `<section class="ptc-truths" aria-label="What the platforms say">${cards.map((c) => _truthCard(c, now)).join('')}</section>`;
}

// ── 4 · lanes ───────────────────────────────────────────────────────────────

const DOT = '<span class="ptc-dot" aria-hidden="true"></span>';

// A curator name with its K15 badge (D26). The name is escaped by the kit and here.
function _curator(name) {
  return `<span class="ptc-cur">${kit.curatorBadge({ name, decorative: true })}<span class="ptc-cur__n">${e(name)}</span></span>`;
}

// The followers figure in its own number host (1.9 Plan D Task 11): nested in
// the row's pitching-row-menu host, so a right-click on the number opens the
// number menu and anywhere else on the row the row menu. A missing count is
// a gap with no menu.
function _followers(r, ctx) {
  if (r.followers == null) {
    // Live-look fix: a missing count says so in words, never a bare dash or zero.
    return '<span class="ptc-row__fol ptc-absent">followers not read</span>';
  }
  const v = fmtCount(r.followers);
  // The pitch record's figure: undated, and its ref names that record.
  const fig = followersFigure({ key: r.playlistKey || `pitch-${r.id}`, from: 'pitch', id: r.id, playlist: r.playlist || r.curator, platformName: r.platformName });
  const host = numAttrs({
    ref: fig.ref, value: v, label: fig.label,
    accountId: ctx && ctx.activeArtistId ? ctx.activeArtistId : null,
  });
  return `<span class="ptc-row__fol"><span class="n"${host}>${e(v)}</span> followers</span>`;
}

function _awaitRow(r, menu, ctx, first = false) {
  const canWrite = !ctx || canWriteOwnerData(ctx);
  const target = r.playlist || (r.curator ? r.curator : '');
  const none = r.curatorWithheld ? 'curator name not shown' : `${r.platformName} curator not recorded`;
  const targetName = target && !r.playlist ? _curator(target) : e(target);
  const targetHtml = target
    ? `<span class="ptc-row__arrow" aria-hidden="true">→</span><span class="ptc-row__target">${targetName}</span>`
    : `<span class="ptc-row__arrow" aria-hidden="true">→</span><span class="ptc-row__target ptc-row__target--none">${e(none)}</span>`;
  const meta = [
    r.album ? e(`on ${r.album}`) : null,
    r.playlist && r.curator ? _curator(r.curator) : null,
    _followers(r, ctx),
    r.pitchedDay ? e(`pitched ${fmtDay(r.pitchedDay)}`) : null,
    !r.pitchedDay && r.ageText ? e(r.ageText) : null,
  ].filter(Boolean).join(' · ');
  const key = `await:${r.id}`;
  const song = r.song ? `<span class="ptc-row__song">${e(r.song)}</span>` : '<span class="ptc-row__song ptc-row__song--none">Song not recorded</span>';
  // "Remind me" shows on hover and keyboard focus, and in the row's context
  // menu (right-click, the Menu key or ⇧F10): data-context-action. A reader
  // Mac is offered no owner-data write, so its rows carry no row menu (1.9
  // Plan D Task 11); it keeps Remind me, a Journal task stored on this Mac
  // only (not in OWNER_DATA_WRITE_ACTIONS; R10 ruling).
  // List keys (S14): data-row; the lane root carries data-list-keys.
  return `<li class="ptc-row" tabindex="${first ? '0' : '-1'}" data-row="${e(key)}"${canWrite ? ' data-context-action="pitching-row-menu"' : ''} data-row-key="${e(key)}" data-remind-text="${e(r.remindText)}">`
    + `<div class="ptc-row__main"><p class="ptc-row__l1">${song}${targetHtml}</p>`
    + `<p class="ptc-row__l2 n">${meta}</p></div>`
    + `<div class="ptc-row__acts"><button type="button" class="btn sm ghost ptc-hover" data-action="pitching-remind" data-text="${e(r.remindText)}">Remind me</button></div>`
    + (canWrite && menu && menu.key === key ? renderRowMenu(menu, r.remindText) : '')
    + '</li>';
}

/**
 * The row context menu (§5.4 "Remind me … context menu"). Fixed at the
 * pointer (or the row, from the keyboard); a transparent scrim closes it.
 * Escape, the scrim and choosing an item all close it (handlers.js).
 */
export function renderRowMenu(menu, remindText) {
  const x = Math.max(0, Math.round(Number(menu.x) || 0));
  const y = Math.max(0, Math.round(Number(menu.y) || 0));
  return '<div class="ptc-menu__scrim" data-action="pitching-row-menu-close" aria-hidden="true"></div>'
    + `<div class="ptc-menu" role="menu" aria-label="Pitch actions" style="inset-inline-start:${x}px;inset-block-start:${y}px">`
    + `<button type="button" class="ptc-menu__i" role="menuitem" data-action="pitching-remind" data-text="${e(remindText)}" data-menu-item>Remind me</button>`
    + '</div>';
}

function _awaitGroup(g, opened, menu, ctx, firstRef, bannered = false) {
  // Live-look fix: when the freshness banner above the lanes already names the
  // last captures, the group does not say "status last checked" again.
  const checked = g.checked ? (bannered ? '' : 'status last checked ' + g.checked) : 'status never captured; set by hand in the Log';
  const head = `<p class="ptc-grp__h"><span class="ptc-grp__l">${e(g.label)}</span>`
    + (checked ? `<span class="ptc-grp__c">${e(checked)}</span>` : '') + '</p>';
  const open = !!opened['await:' + g.key];
  const row = (r) => { const html = _awaitRow(r, menu, ctx, firstRef.on); firstRef.on = false; return html; };
  const rows = g.rows.map(row).join('') + (open ? g.hiddenRows.map(row).join('') : '');
  const more = g.hiddenRows.length && !open
    ? `<li class="ptc-more"><span>${e(`${g.hiddenRows.length} more`)}</span><button type="button" class="ptc-link" data-action="pitching-ui" data-key="await:${e(g.key)}" aria-expanded="false">Show</button></li>`
    : '';
  // A folded line always opens to its rows (Show / Hide).
  const folds = (g.folds || []).map((f) => {
    const fOpen = !!opened['await:' + f.key];
    return `<li class="ptc-more"><span>${e(f.text)}</span><button type="button" class="ptc-link" data-action="pitching-ui" data-key="await:${e(f.key)}" aria-expanded="${fOpen ? 'true' : 'false'}">${fOpen ? 'Hide' : 'Show'}</button></li>`
      + (fOpen ? f.rows.map(row).join('') : '');
  }).join('');
  return `<div class="ptc-grp">${head}<ul class="ptc-rows">${rows}${more}${folds}</ul></div>`;
}

export function renderAwaiting(m, ui, ctx = null, { bannered = false } = {}) {
  const opened = (ui && ui.open) || {};
  const menu = ui && ui.menu ? ui.menu : null;
  const firstRef = { on: true };
  const body = m.total
    ? m.groups.map((g) => _awaitGroup(g, opened, menu, ctx, firstRef, bannered)).join('')
    : '<p class="ptc-quiet">Nothing is waiting for a reply.</p>';
  return `<section class="ptc-card ptc-lane ptc-lane--await" id="ptc-await" aria-labelledby="ptc-await-h" data-list-keys>`
    + `<header class="ptc-card__head"><h3 class="ptc-card__t" id="ptc-await-h">Awaiting a reply</h3>`
    + `<span class="ptc-badge n" aria-label="${e(m.badge.replace(/ · /g, ', '))}">${e(m.badge)}</span></header>`
    + body + '</section>';
}

// Pitch next's followers (WB fix wave): a number host like Awaiting's, on the
// playlist's one key, naming the pitch record the figure came from.
function _nextFollowers(it, ctx) {
  const v = fmtCount(it.followers);
  const fig = followersFigure({ key: it.key, from: 'pitch', id: it.followersId, playlist: it.playlist, platformName: it.platformName });
  const host = numAttrs({ ref: fig.ref, value: v, label: fig.label, accountId: ctx && ctx.activeArtistId ? ctx.activeArtistId : null });
  return `<span class="n"${host}>${e(v)}</span> followers`;
}

// fix16 ipc-guard (roles-welcome-r1-6): "Log pitch" writes pitch_submissions,
// which travel in the edition, so on a reader the button is removed (the log
// form it opens has no Save there either).
export function renderPitchNext(m, ctx) {
  const canLog = !ctx || canWriteOwnerData(ctx);
  const forLine = m.target
    ? `for ${m.target.title}${m.target.releaseDate ? ' · out ' + fmtDay(m.target.releaseDate) : ''}`
    : null;
  const rows = m.items.map((it, i) => {
    const meta = [it.curator ? _curator(it.curator) : null, it.reason ? e(it.reason) : null, it.followers != null ? _nextFollowers(it, ctx) : null].filter(Boolean).join(' · ');
    return `<li class="ptc-row${it.demoted ? ' ptc-row--demoted' : ''}" tabindex="${i === 0 ? '0' : '-1'}" data-row="${e(`next:${it.key || i}`)}">`
      + `<div class="ptc-row__main"><p class="ptc-row__l1"><span class="ptc-row__song">${e(it.playlist)}</span>`
      + `<span class="ptc-row__plat">${e(it.platformName)}</span></p>`
      + `<p class="ptc-row__l2 n">${meta}</p>`
      + (it.demoted ? '<p class="ptc-row__l3">Declined the last two pitches, so it sits lower</p>' : '')
      + '</div>'
      + (canLog ? `<div class="ptc-row__acts"><button type="button" class="btn sm ghost ptc-hover" data-action="pitching-log-prefill"`
      + ` data-platform-key="${e(it.logDraft.platformKey)}" data-playlist="${e(it.logDraft.playlistName)}"`
      + ` data-curator="${e(it.logDraft.curatorName)}" data-track="${e(it.logDraft.trackTitleFree)}">Log pitch</button></div>` : '')
      + '</li>';
  }).join('');
  const body = m.items.length
    ? `<p class="ptc-lane__lede">Playlists that approved the most of ${e(m.firstName || 'this artist')}’s songs${m.target ? `, and none has ${e(m.target.title)} yet` : ''}.</p><ul class="ptc-rows">${rows}</ul>`
      + `<p class="ptc-lane__foot">Followers as Daily Playlists last showed them; not dated. <button type="button" class="ptc-link" data-action="playlisting-set-view" data-view="curators">All curators ›</button></p>`
    : '<p class="ptc-quiet">No playlist has approved one of these songs yet, so there is nothing to rank.</p>';
  return `<section class="ptc-card ptc-lane ptc-lane--next" id="ptc-next" aria-labelledby="ptc-next-h" data-list-keys>`
    + `<header class="ptc-card__head"><h3 class="ptc-card__t" id="ptc-next-h">Pitch next</h3>`
    + (forLine ? `<p class="ptc-card__stamp">${e(forLine)}</p>` : '') + '</header>'
    + body + '</section>';
}

function _outRow(r) {
  const chip = r.kind === 'approved'
    ? '<span class="ptc-chip ptc-chip--ok">approved</span>'
    : r.kind === 'declined'
      ? `<span class="ptc-chip">${e(r.n > 1 ? `${r.n} declined` : 'declined')}</span>`
      : '<span class="ptc-chip ptc-chip--wait">awaiting</span>';
  const target = r.targets.length === 1 ? r.targets[0]
    : r.targets.length > 1 ? `${r.targets.length} playlists` : (r.n > 1 ? `${r.n} curators` : 'curator not recorded');
  const who = r.targets.length > 1 ? r.targets.slice(0, 3).join(', ') + (r.targets.length > 3 ? '…' : '') : (r.curators[0] || '');
  const meta = [who || null, r.noticed ? `noticed ${r.noticed}` : null].filter(Boolean).join(' · ');
  return `<li class="ptc-row ptc-row--out">${DOT}`
    + `<div class="ptc-row__main"><p class="ptc-row__l1"><span class="ptc-row__song">${e(r.song || 'Song not recorded')}</span>`
    + `<span class="ptc-row__arrow" aria-hidden="true">→</span><span class="ptc-row__target">${e(target)}</span></p>`
    + (meta ? `<p class="ptc-row__l2">${e(meta)}</p>` : '') + '</div>'
    + `<div class="ptc-row__end">${chip}</div></li>`;
}

export function renderOutcomes(m, { total = 0, ui = null } = {}) {
  const open = !!(ui && ui.open && ui.open.outcomes);
  const head = `<header class="ptc-card__head"><h3 class="ptc-card__t" id="ptc-out-h">Recent outcomes</h3>`
    + (m.unread ? `<span class="ptc-badge ptc-badge--new n">${e(`${fmtCount(m.unread)} new`)}</span>` : '')
    + (m.unread ? '<button type="button" class="btn sm ptc-seen" data-action="pitching-mark-seen">Mark all seen</button>' : '')
    + '</header>';
  const rows = m.rows.map(_outRow).join('') + (open ? m.hiddenRows.map(_outRow).join('') : '');
  const more = m.hiddenRows.length && !open
    ? `<li class="ptc-more"><span>${e(`${m.hiddenRows.length} more`)}</span><button type="button" class="ptc-link" data-action="pitching-ui" data-key="outcomes">Show</button></li>`
    : '';
  const body = m.rows.length
    ? `<ul class="ptc-rows">${rows}${more}</ul>`
    : '<p class="ptc-quiet">Nothing new since outcomes were last marked seen.</p>';
  const foot = `<p class="ptc-lane__foot">Dates are when a capture noticed the change, not when the curator decided. `
    + `<button type="button" class="ptc-link" data-action="playlisting-set-view" data-view="log">Pitch log (all ${e(fmtCount(total))}) ›</button></p>`;
  return `<section class="ptc-card ptc-lane ptc-lane--out" aria-labelledby="ptc-out-h">${head}${body}${foot}</section>`;
}

// ── 5 · performance ─────────────────────────────────────────────────────────

function _tallyCells(t) {
  const rate = t.rate ? `${fmtPct(t.rate.pct)}` : '—';
  const rateSub = t.rate ? `${fmtCount(t.rate.approved)} of ${fmtCount(t.rate.decided)}` : 'none decided yet';
  return `<td class="r n">${e(fmtCount(t.total))}</td><td class="r n">${e(fmtCount(t.accepted))}</td>`
    + `<td class="r n">${e(fmtCount(t.rejected))}</td><td class="r n">${e(fmtCount(t.pending))}</td>`
    + `<td class="r n"><span class="ptc-rate">${e(rate)}</span><span class="ptc-rate__sub">${e(rateSub)}</span></td>`;
}

const TALLY_HEAD = '<th scope="col" class="r">Pitches</th><th scope="col" class="r">Approved</th><th scope="col" class="r">Declined</th>'
  + '<th scope="col" class="r">Awaiting</th><th scope="col" class="r">Approval rate</th>';

export function renderPerformance(m) {
  const lede = m.rate
    ? `${fmtPct(m.rate.pct)} of decided pitches were approved (${rateWords(m.rate).split(' · ')[1]}). The ${fmtCount(m.pending)} awaiting a reply are left out.`
    : 'No pitch has been decided yet, so there is no approval rate.';
  const plat = `<table class="ptc-tbl"><caption>By platform</caption><thead><tr><th scope="col">Platform</th>${TALLY_HEAD}</tr></thead><tbody>`
    + m.platforms.map((p) => `<tr><th scope="row">${e(p.name)}</th>${_tallyCells(p)}</tr>`).join('') + '</tbody></table>';
  const songs = `<table class="ptc-tbl"><caption>By song</caption><thead><tr><th scope="col">Song</th>${TALLY_HEAD}</tr></thead><tbody>`
    + m.songs.map((s) => `<tr><th scope="row">${e(s.title)}</th>${_tallyCells(s)}</tr>`).join('') + '</tbody></table>'
    + (m.noSong ? `<p class="ptc-note">${e(`${fmtCount(m.noSong)} ${m.noSong === 1 ? 'pitch has' : 'pitches have'} no song recorded and appear only in the platform totals.`)}</p>` : '');
  const credits = m.credits.length
    ? `<h4 class="ptc-h4">Credits</h4><ul class="ptc-list">${m.credits.map((c) => `<li><strong>${e(c.platform)}</strong> ${e(c.parts.join(' · '))} <span class="ptc-note-inline">${e(c.note)}</span></li>`).join('')}</ul>`
    : '';
  const dd = dedupeWords(m.dedupe);
  return `<details class="ptc-card ptc-perf"><summary class="ptc-perf__sum"><span class="ptc-card__t">Performance</span>`
    + `<span class="ptc-card__stamp">approval rate by platform and song, credits</span></summary>`
    + `<div class="ptc-perf__body"><p class="ptc-perf__lede">${e(lede)}</p>`
    + `<p class="ptc-note">Approval rate is approved ÷ decided (approved + declined), the same everywhere in the app.</p>`
    + `<div class="ptc-perf__tbls">${plat}${songs}</div>${credits}`
    + (dd ? `<p class="ptc-note">${e(dd)}.</p>` : '') + '</div></details>';
}
