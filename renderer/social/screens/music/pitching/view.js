// screens/music/pitching/view.js — Music › Pitching (DESIGN-1.6 §5.4;
// optimize-16 w2b1, unit u25, 2026-09-25).
//
// ONE screen with three tabs: Follow-ups | Curators | Log. The kanban, the
// funnel story, the by-song cards and the callout strip are retired
// (decision 6); every row action the kanban had lives in the Log.
//
//   Follow-ups  freshness row · truth cards (what each platform's own page
//               says, beside our records) · lanes Awaiting a reply / Pitch
//               next / Recent outcomes · Performance (collapsed)
//   Curators    one row per curator (one curator identity, unit 0.8)
//   Log         every pitch, one row per pitch, with every row action
//
// Pure HTML strings, no DOM, no IPC, no wall clock (the caller may pass
// `opts.now`; the date helpers default to the wall clock otherwise). Rows
// arrive deduped (D5): the model never re-counts stored rows.
//
// Numbers: counts of the team's pitch records print with their noun as `.n`
// tabular figures. Dates print through lib/passport-format.js only. Content is
// opaque (no glass); the two dialogs and the review sheet are sheet frames.
import { escapeHtml } from '../../../lib.js';
import { icon } from '../../../icons.js';
import { select } from '../../../components/controls.js';
import { fmtCount, fmtDay, fmtPct } from '../../../lib/passport-format.js';
import { roleOf, ownerDataOnly, canWriteOwnerData } from '../../../state/collect-role.js';
import { toLocalYmd, pitchLead, LEAD_WINDOW_DAYS, playlistPlatformName } from './compute.js';
import { infoTip } from '../../../components/figure-kit.js';
import { pageTitle } from '../../../components/page-anatomy.js';
import * as kit from '../../../components/kit/index.js';
import { numAttrs } from '../../../components/number-menu.js';
import { buildApprovalDigest } from './digest.js';
import {
  freshnessModel, truthModel, awaitingModel, pitchNextModel, outcomesModel, performanceModel,
  misattributionModel, catalogIndex, tallyRows, parseRelativeAge, relativeAgeWords,
} from './followups-model.js';
import { renderFreshness, renderMisattribution, renderTruth, renderAwaiting, renderPitchNext, renderOutcomes, renderPerformance, freshnessBlocks } from './followups-view.js';
import { renderLog, clampRowsPerPage, pageWindow, paginateRows } from './log-view.js';
import { renderCurators } from './curators-view.js';

export { clampRowsPerPage, pageWindow, paginateRows };

const e = escapeHtml;

export const PITCHING_TABS = Object.freeze([
  { id: 'followups', label: 'Follow-ups' },
  { id: 'curators', label: 'Curators' },
  { id: 'log', label: 'Log' },
]);

/**
 * The active tab. `playlistingViewMode` is the retired desk's own key; its
 * state default is 'rows', which now means the default tab (Follow-ups).
 */
export function pitchingTab(ctx) {
  const v = ctx && ctx.playlistingViewMode;
  if (v === 'curators') return 'curators';
  if (v === 'log') return 'log';
  return 'followups';
}

/** The screen's UI bag, reset when the artist changes (artist switch clears state). */
export function pitchingUi(ctx) {
  const ui = ctx && ctx.musicPitchUi && typeof ctx.musicPitchUi === 'object' ? ctx.musicPitchUi : {};
  if (ui.artistId && ctx && ctx.activeArtistId && ui.artistId !== ctx.activeArtistId) return {};
  return ui;
}

// ── header ──────────────────────────────────────────────────────────────────

// 1.9 Plan D Task 11 (S15): the view switch is K2; the handler reads the
// kit's data-value as well as the older data-view links ("All curators ›").
function _tabs(active) {
  return kit.segmented({
    action: 'playlisting-set-view',
    options: PITCHING_TABS.map((t) => ({ value: t.id, label: t.label })),
    current: active,
    ariaLabel: 'Pitching view',
    size: 'sm',
  });
}

function _subtitle(vm, ctx) {
  const rows = (vm && vm.submissions) || [];
  const names = Array.from(new Set(rows.map((r) => r.platformName).filter(Boolean)));
  const who = ctx && ctx.artistName ? ctx.artistName : '';
  const plat = names.length === 0 ? '' : names.length === 1 ? names[0]
    : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  const count = rows.length ? `${fmtCount(rows.length)} ${rows.length === 1 ? 'pitch' : 'pitches'} on record${plat ? ' on ' + plat : ''}` : 'No pitches on record';
  return [who, count].filter(Boolean).join(' · ');
}

// Live-look fix (controller ruling 2026-11-17; the plan names no place): the
// door to Playlists, in the same quiet style as "Pitching log ›" on Releases.
export const PLAYLISTS_DOOR = '<button type="button" class="btn sm ghost ptc-pllink" data-action="music-subnav-select" data-value="playlists">'
  + `Playlists ${icon('chevron-right', { size: 12 })}</button>`;

function _head(vm, ctx, tab) {
  return '<header class="ptc-head">'
    + `<div class="ptc-head__main">${pageTitle({ text: 'Pitching' })}<p class="ptc-sub">${e(_subtitle(vm, ctx))}</p></div>`
    + `<div class="ptc-head__acts">${_tabs(tab)}`
    + ownerDataOnly(ctx, '<button type="button" class="btn sm" data-action="playlisting-log-pitch">Log a pitch…</button>')
    + (vm && (vm.submissions || []).some((r) => r.statusKey === 'accepted')
      ? '<button type="button" class="btn sm ghost" data-action="pitchdesk-digest-open">Artist update</button>' : '')
    + PLAYLISTS_DOOR
    + '</div></header>';
}

// ── the lead figure (B6 #42): last 90 days vs the previous 90 ───────────────

// 1.9 Plan D Task 11 (S15): each figure is a number host (numAttrs). A
// windowed figure's ref and label name its window, so the last 90 and the
// previous 90 days pin apart. A missing rate is a gap, never a number.
function _leadCol(w, label, cls, { win, artistId } = {}) {
  const acct = artistId || null;
  const who = artistId || 'none';
  const span = `${fmtDay(w.from)} to ${fmtDay(w.to)}`;
  const words = `${cls === 'is-prev' ? 'previous' : 'last'} ${LEAD_WINDOW_DAYS} days`;
  const accTxt = fmtCount(w.accepted);
  const rateTxt = w.rate != null ? fmtPct(w.rate) : null;
  const acc = `<span class="ptc-lead__big n"${numAttrs({ ref: `pitching:${who}:accepted:${win}`, value: accTxt, label: `Pitches accepted, ${words} (${span})`, asOf: w.to, accountId: acct })}>${e(accTxt)}</span>`;
  const rate = rateTxt != null
    ? `<span class="ptc-lead__rate n"${numAttrs({ ref: `pitching:${who}:rate:${win}`, value: rateTxt, label: `Approval rate, ${words} (${span})`, asOf: w.to, accountId: acct })}>${e(rateTxt)}</span>`
    : `<span class="ptc-lead__rate n">${kit.gapMark({ label: 'No rate: none decided' })}</span>`;
  return `<div class="ptc-lead__col ${cls}"><span class="ptc-lead__lab">${e(label)}</span>`
    + `${acc}<span class="ptc-lead__unit">accepted</span>`
    + rate
    + `<span class="ptc-lead__bar" aria-hidden="true"><span style="--s:${w.rate != null ? Math.round(w.rate * 10) / 1000 : 0}"></span></span>`
    + `<span class="ptc-lead__sub n">${e(fmtCount(w.accepted))} of ${e(fmtCount(w.decided))} decided</span></div>`;
}

/** The page's lead figure: acceptances + the one rate, last 90 days vs the previous 90, and the oldest waiting pitch. */
// RT-FIX rev1 RTC-3: the oldest stored relative age among the waiting
// pitches with no date ("a year ago" on SubmitHub), counted from the capture
// that read it. Text only, never a date. Returns
// { text, words, short, platformName, aged } or null — `aged` is how many
// undated waiting pitches carry a readable site age at all (RTC2-1: the rest
// have none, so "oldest" covers only these and must say so).
// RT-FIX rev2 RTC2-2: ages read by different captures count back from
// different days, so they rank by their anchor (capture day − age) when every
// one has a capture date on file; otherwise by the age alone.
function _oldestUndatedAge(lead, { truth = null, now = null } = {}) {
  const aged = [];
  for (const a of (lead && lead.undatedPendingAges) || []) {
    const p = parseRelativeAge(a && a.text);
    if (!p) continue;
    const t = truth && a.platformKey ? truth[a.platformKey] : null;
    const capMs = t && t.capturedAt ? Date.parse(t.capturedAt) : NaN;
    aged.push({ ...a, days: p.days, capturedAt: Number.isFinite(capMs) ? t.capturedAt : null, anchorMs: Number.isFinite(capMs) ? capMs - p.days * 86400000 : null });
  }
  if (!aged.length) return null;
  const byAnchor = aged.every((x) => x.anchorMs != null);
  let best = aged[0];
  for (const x of aged) {
    if (byAnchor ? x.anchorMs < best.anchorMs : x.days > best.days) best = x;
  }
  const words = relativeAgeWords(best.text, best.capturedAt, now ? { now } : {});
  // On the card: "a year before Jun 16" when the capture day is known — the
  // bare "a year ago" would read as counted from today, beside a figure
  // measured as of the pitch record's clock.
  const short = best.capturedAt && words ? words.replace(/^about\s+/, '') : best.text;
  return { text: best.text, words, short, platformName: best.platformKey ? playlistPlatformName(best.platformKey) : null, aged: aged.length };
}

export function renderPitchLead(lead, opts = {}) {
  if (!lead) return '';
  const artistId = opts && opts.artistId ? String(opts.artistId) : null;
  if (!lead.ok) {
    // The reason is a visible quiet line, not a long tip (S15).
    return `<section class="ptc-lead is-none" aria-label="Last ${LEAD_WINDOW_DAYS} days"><span class="ptc-lead__lab">Last ${LEAD_WINDOW_DAYS} days</span>`
      + `<span class="ptc-lead__big n">${kit.gapMark({ label: 'No figure' })}</span><p class="ptc-lead__fact">${e(lead.reason)}</p></section>`;
  }
  const o = lead.oldest;
  // 2026-10-01 RT-FIX content-5 (docs/RETRACE-1.6.md): a pending pitch with
  // no pitch date has an unknown age, so it can never be the oldest — the
  // figure is the oldest DATED waiting pitch. When undated ones are waiting
  // too, the label and a count beside the figure say so (it is a floor).
  const undatedWaiting = Number(lead.undatedPending) || 0;
  // RTC-3: when the site gave an undated pitch a relative age, the oldest one
  // is named (≈, the site's words) instead of calling every age unknown.
  const relOldest = undatedWaiting ? _oldestUndatedAge(lead, opts) : null;
  // RTC2-1: when only some undated pitches carry a site age, the note says
  // "oldest known" and how many have none — a floor, disclosed on the card.
  const unaged = relOldest ? Math.max(0, undatedWaiting - relOldest.aged) : undatedWaiting;
  const undatedNote = undatedWaiting
    ? `<span class="ptc-lead__sub n">+${e(fmtCount(undatedWaiting))} waiting with no date${relOldest
      ? ` (oldest${unaged ? ' known' : ''} ≈ ${e(relOldest.short)}${unaged ? ` · ${e(fmtCount(unaged))} with no age` : ''})`
      : ''}</span>`
    : '';
  // The undated disclosure (content-5, RTC-3, RTC2-1) stays in sight as a
  // quiet line under the oldest figure, only when undated pitches wait: the
  // number menu has no free-text slot for it (1.9 Plan D Task 11).
  const undatedTip = !undatedWaiting ? ''
    : relOldest
      ? `${fmtCount(undatedWaiting)} more waiting pitch${undatedWaiting === 1 ? ' has' : 'es have'} no pitch date.`
        + (unaged
          ? ` ${fmtCount(relOldest.aged)} of them carr${relOldest.aged === 1 ? 'ies' : 'y'} the site's own relative age; the oldest site-given age reads`
          : ` The oldest site-given age among them reads`)
        + ` "${relOldest.text}"${relOldest.platformName ? ` on ${relOldest.platformName}` : ''} (${relOldest.words}): the site's own words, not a pitch date.`
        + (unaged ? ` ${fmtCount(unaged)} ha${unaged === 1 ? 's' : 've'} no age at all, so ${unaged === 1 ? 'its' : 'their'} age is unknown and could be older.` : '')
      : `${fmtCount(undatedWaiting)} more waiting pitch${undatedWaiting === 1 ? ' has' : 'es have'} no pitch date, so ${undatedWaiting === 1 ? 'its' : 'their'} age is unknown and could be older.`;
  const undatedLine = undatedTip ? `<p class="ptc-lead__note">${e(undatedTip)}</p>` : '';
  let wait = '';
  if (!o && undatedWaiting) {
    wait = `<div class="ptc-lead__wait"><span class="ptc-lead__lab">Oldest waiting</span><span class="ptc-lead__big n">${kit.gapMark({ label: 'No pitch date' })}</span>${undatedNote}`
      + `${infoTip('No waiting pitch has a pitch date.', { label: 'Oldest waiting pitch' })}${undatedLine}</div>`;
  }
  if (o) {
    const who = o.curator || (o.withheld ? 'Curator (name withheld)' : (o.playlist || 'Unnamed curator'));
    const name = o.url
      ? `<button type="button" class="ptc-link ptc-lead__who" data-action="open-link" data-url="${e(o.url)}">${e(who)}</button>`
      : `<span class="ptc-lead__who">${e(who)}</span>`;
    const lab = undatedWaiting ? 'Oldest dated waiting' : 'Oldest waiting';
    const ageTxt = o.ageDays != null ? `${fmtCount(o.ageDays)} d` : null;
    const age = ageTxt != null
      ? `<span class="ptc-lead__big n"${numAttrs({ ref: `pitching:${artistId || 'none'}:oldest`, value: ageTxt, label: `${lab} pitch, days to ${fmtDay(lead.asOf)}`, asOf: lead.asOf, accountId: artistId })}>${e(ageTxt)}</span>`
      : `<span class="ptc-lead__big n">${kit.gapMark({ label: 'Age not known' })}</span>`;
    wait = `<div class="ptc-lead__wait"><span class="ptc-lead__lab">${lab}</span>${age}${name}${undatedNote}${undatedLine}</div>`;
  }
  // One short visible fact line (S15) in place of the two long tips.
  const fact = `By pitch date, to ${fmtDay(lead.asOf)}`
    + (lead.undated ? ` · ${fmtCount(lead.undated)} with no pitch date, in neither window` : '');
  return `<section class="ptc-lead" aria-label="Last ${LEAD_WINDOW_DAYS} days vs the previous ${LEAD_WINDOW_DAYS}">`
    + `<div class="ptc-lead__pair">${_leadCol(lead.last, `Last ${LEAD_WINDOW_DAYS} days`, 'is-last', { win: `last-${LEAD_WINDOW_DAYS}`, artistId })}`
    + `${_leadCol(lead.prev, `Previous ${LEAD_WINDOW_DAYS}`, 'is-prev', { win: `prev-${LEAD_WINDOW_DAYS}`, artistId })}`
    + `${infoTip('Rate is accepted ÷ decided; pitches still waiting are not in it.', { label: 'How these are counted' })}</div>`
    + wait
    + `<p class="ptc-lead__fact">${e(fact)}</p>`
    + '</section>';
}

// ── states ──────────────────────────────────────────────────────────────────

/** The loading skeleton (K17): the lead, then the three lanes, at their final places. */
export function pitchingSkeleton() {
  return '<div class="page ptc" data-rail="collapsed" data-state="loading" role="status" aria-label="Loading the pitch record" aria-busy="true">'
    + `<header class="ptc-head"><div class="ptc-head__main">${pageTitle({ text: 'Pitching' })}<p class="ptc-sub">Reading the pitch record…</p></div></header>`
    + kit.skeleton({ kind: 'stat', rows: 3 })
    + `<div class="ptc-lanes">${kit.skeleton({ kind: 'rows', rows: 4 })}${kit.skeleton({ kind: 'rows', rows: 4 })}${kit.skeleton({ kind: 'rows', rows: 4 })}</div>`
    + '</div>';
}

// 1.9 Plan D Task 11 (S16): one line and one action (K17). The line names no
// figure, so an unread record never reads as a count of zero.
function _emptyState(ctx, overlay = '') {
  const who = ctx && ctx.artistName ? ctx.artistName : 'this artist';
  // Logging by hand is the action only this screen offers; a writer who
  // cannot write owner data (an edition reader) still gets the import.
  const action = canWriteOwnerData(ctx)
    ? { label: 'Log a pitch…', action: 'playlisting-log-pitch', kind: 'primary' }
    : (roleOf(ctx) === 'writer' ? { label: 'Import CSV…', action: 'open-import' } : null);
  return '<div class="page ptc" id="pd-page" data-rail="collapsed" data-state="empty">'
    + `<header class="ptc-head"><div class="ptc-head__main">${pageTitle({ text: 'Pitching' })}`
    + `<p class="ptc-sub">${e(who)} · No pitches on record</p></div></header>`
    // Live-look fix (2026-11-17): the line sits on an opaque plate (the kit card),
    // never straight on the page backdrop.
    + kit.card({ tag: 'section', cls: 'ptc-emptycard', attrs: { 'aria-label': 'No pitches on record' }, body: kit.emptyState({ line: 'No pitches logged yet.', action }) })
    + `${overlay}</div>`;
}

// ── overlays ────────────────────────────────────────────────────────────────

const LOG_PITCH_PLATFORMS = [
  { value: 'groover', label: 'Groover' },
  { value: 'submithub', label: 'SubmitHub' },
  { value: 'dailyplaylists', label: 'Daily Playlists' },
  { value: 'spotify', label: 'Spotify (direct)' },
  { value: 'applemusic', label: 'Apple Music (direct)' },
  { value: 'other', label: 'Other' },
];
const STATUS_OPTIONS = [
  { value: 'pending', label: 'Awaiting' },
  { value: 'accepted', label: 'Approved' },
  { value: 'rejected', label: 'Declined' },
];

export function renderLogPitchModal(ctx, vm) {
  const draft = ctx.playlistingLogPitchDraft || {};
  const tracks = (vm && vm.filters && vm.filters.tracks) || [];
  const today = toLocalYmd();
  const busy = !!ctx.playlistingLogPitchBusy;
  const error = ctx.playlistingLogPitchError || '';
  const ddField = (label, field, options, current) => `
      <div class="lp-field lp-field--dd">
        <span class="lp-label">${e(label)}</span>
        ${select('lp-field', options, current, { ariaLabel: label.replace(/\s*\*$/, ''), dataAttrs: { field } })}
      </div>`;
  const trackField = tracks.length
    ? ddField('Song', 'trackTitle', [{ value: '', label: 'Type it below' }].concat(tracks.map((t) => ({ value: t.label, label: t.label }))), draft.trackTitle || '')
    : '';
  const platformField = ddField('Platform *', 'platformKey', [{ value: '', label: 'Choose a platform' }].concat(LOG_PITCH_PLATFORMS), draft.platformKey || '');
  const statusField = ddField('Status', 'status', STATUS_OPTIONS, draft.status || 'pending');
  return `
    <div class="lp-overlay">
      <div class="lp-backdrop" data-action="playlisting-log-pitch-close" aria-hidden="true"></div>
      <div class="lp-modal lg lg--overlay" data-glass role="dialog" aria-modal="true" aria-label="Log a pitch">
        <div class="lg__content lp-modal__content">
        <div class="lp-head">
          <h3 class="lp-title">Log a pitch</h3>
          <button type="button" class="lp-x" data-action="playlisting-log-pitch-close" aria-label="Close">${icon('x', { size: 16 })}</button>
        </div>
        <div class="lp-body" data-scroll-preserve="pitch-log-body">
          ${error ? `<div class="lp-error" role="alert">${e(error)}</div>` : ''}
          ${trackField}
          <label class="lp-field">
            <span class="lp-label">${tracks.length ? 'Or type the song' : 'Song'}</span>
            <input class="lp-input" type="text" value="${e(draft.trackTitleFree || '')}" placeholder="Song title" data-action="lp-field" data-field="trackTitleFree" />
          </label>
          ${platformField}
          <label class="lp-field">
            <span class="lp-label">Playlist</span>
            <input class="lp-input" type="text" value="${e(draft.playlistName || '')}" placeholder="Playlist name" data-action="lp-field" data-field="playlistName" />
          </label>
          <label class="lp-field">
            <span class="lp-label">Curator</span>
            <input class="lp-input" type="text" value="${e(draft.curatorName || '')}" placeholder="Curator name" data-action="lp-field" data-field="curatorName" />
          </label>
          <label class="lp-field">
            <span class="lp-label">Date pitched</span>
            <input class="lp-input" type="date" value="${e(draft.datePitched || today)}" data-action="lp-field" data-field="datePitched" />
          </label>
          <label class="lp-field">
            <span class="lp-label">Credits spent</span>
            <input class="lp-input" type="number" min="0" step="1" inputmode="numeric" value="${e(draft.credits == null ? '' : String(draft.credits))}" placeholder="Leave blank if none" data-action="lp-field" data-field="credits" />
          </label>
          ${statusField}
          <label class="lp-field">
            <span class="lp-label">Notes</span>
            <textarea class="lp-input lp-notes" rows="2" placeholder="Optional" data-action="lp-field" data-field="notes">${e(draft.notes || '')}</textarea>
          </label>
        </div>
        <div class="lp-foot">
          <p class="lp-foot-note">A pitch logged here is marked as entered by the team in the log, so it stays apart from captured ones.</p>
          <button type="button" class="btn ghost" data-action="playlisting-log-pitch-close">Cancel</button>
          <button type="button" class="btn" data-action="playlisting-log-pitch-submit" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Log pitch'}</button>
        </div>
        </div>
      </div>
    </div>`;
}

function renderDigestDrawer(vm, ctx) {
  if (!ctx || !ctx.pitchdeskDigestOpen) return '';
  const digest = buildApprovalDigest(vm, { artistName: ctx.artistName });
  const omitted = digest.omittedCount > 0
    ? `<p class="pd-digest-note">${e(`${digest.omittedCount} ${digest.omittedCount === 1 ? 'placement is' : 'placements are'} left out: the follower count was not captured.`)}</p>`
    : '';
  return `
    <div class="pd-digest-overlay">
      <div class="pd-digest-backdrop" data-action="pitchdesk-digest-close" aria-hidden="true"></div>
      <aside class="pd-digest-drawer lg lg--overlay" data-glass role="dialog" aria-modal="true" aria-label="Artist update draft">
        <div class="lg__content pd-digest-drawer__content" data-scroll-preserve="pd-digest">
        <div class="pd-digest-head">
          <div>
            <p class="pd-eyebrow">Artist update</p>
            <h3 class="pd-digest-title">Week of ${e(digest.weekLabel)}</h3>
          </div>
          <button type="button" class="lp-x" data-action="pitchdesk-digest-close" aria-label="Close">${icon('x', { size: 16 })}</button>
        </div>
        <p class="pd-digest-subject"><span class="muted">Subject:</span> ${e(digest.subject)}</p>
        <pre class="pd-digest-body">${e(digest.body)}</pre>
        ${omitted}
        <div class="pd-digest-foot">
          <button type="button" class="btn ghost sm" data-action="pitchdesk-digest-copy">Copy draft</button>
          <button type="button" class="btn sm" data-action="pitchdesk-digest-mail">Open in mail app</button>
        </div>
        </div>
      </aside>
    </div>`;
}

/** The Daily Playlists reconcile, per song (the "Review ›" sheet). */
function renderReviewSheet(card) {
  const r = card && card.reconcile;
  if (!r) return '';
  const cell = (o, k) => (o && o[k] != null ? fmtCount(o[k]) : '—');
  const rows = r.songs.map((s) => `<tr${s.differs ? ' class="ptc-rev__diff"' : ''}><th scope="row">${e(s.title)}</th>`
    + `<td class="r n">${e(cell(s.ours, 'approved'))}</td><td class="r n">${e(cell(s.dashboard, 'approved'))}</td>`
    + `<td class="r n">${e(cell(s.ours, 'pending'))}</td><td class="r n">${e(cell(s.dashboard, 'pending'))}</td>`
    + `<td class="r n">${e(cell(s.ours, 'declined'))}</td><td class="r n">${e(cell(s.dashboard, 'declined'))}</td>`
    + `<td>${e(s.diffText)}</td></tr>`).join('');
  const sumLine = r.songListApproved != null && r.dashApproved != null && r.songListApproved !== r.dashApproved
    ? `<p class="ptc-note">${e(`The dashboard’s own song list adds up to ${fmtCount(r.songListApproved)} approved; its header says ${fmtCount(r.dashApproved)}.`)}</p>` : '';
  return `
    <div class="pd-digest-overlay">
      <div class="pd-digest-backdrop" data-action="pitching-review-close" aria-hidden="true"></div>
      <aside class="pd-digest-drawer ptc-rev lg lg--overlay" data-glass role="dialog" aria-modal="true" aria-labelledby="ptc-rev-h">
        <div class="lg__content pd-digest-drawer__content" data-scroll-preserve="ptc-review">
        <div class="pd-digest-head">
          <div>
            <p class="pd-eyebrow">Daily Playlists · dashboard ${e(fmtDay(card.capturedAt))}</p>
            <h3 class="pd-digest-title" id="ptc-rev-h">Our records beside the dashboard</h3>
          </div>
          <button type="button" class="lp-x" data-action="pitching-review-close" aria-label="Close">${icon('x', { size: 16 })}</button>
        </div>
        <p class="ptc-note">${e(`Our records: ${fmtCount(r.ourTotal)} pitches, ${fmtCount(r.ourApproved)} approved. The dashboard: ${r.dashTotal != null ? fmtCount(r.dashTotal) : 'no total'}${r.dashApproved != null ? ', ' + fmtCount(r.dashApproved) + ' approved' : ''}.`)}</p>
        ${sumLine}
        <div class="ptc-log__scroll" data-scroll-preserve="pitch-review-table" tabindex="0" role="region" aria-label="Per-song comparison"><table class="ptc-tbl ptc-rev__t"><caption class="ptc-vh">Per song, our records and the dashboard</caption>
          <thead><tr><th scope="col" rowspan="2">Song</th><th scope="colgroup" colspan="2" class="r">Approved</th><th scope="colgroup" colspan="2" class="r">Awaiting</th><th scope="colgroup" colspan="2" class="r">Declined</th><th scope="col" rowspan="2">Difference</th></tr>
          <tr><th scope="col" class="r">ours</th><th scope="col" class="r">dashboard</th><th scope="col" class="r">ours</th><th scope="col" class="r">dashboard</th><th scope="col" class="r">ours</th><th scope="col" class="r">dashboard</th></tr></thead>
          <tbody>${rows}</tbody></table></div>
        <p class="ptc-note">A difference usually means a pitch the capture has not read yet, or a status the dashboard changed after the last capture. Nothing here changes either record.</p>
        </div>
      </aside>
    </div>`;
}

// ── the screen ──────────────────────────────────────────────────────────────

/**
 * renderPlaylistingView(vm, ctx, { now }) → the Pitching screen.
 * `vm` is loadPlaylistingVM()'s output; `ctx` the Music screen ctx.
 */
export function renderPlaylistingView(vm, ctx = {}, { now = null } = {}) {
  if (!vm) {
    if (ctx.routeLoading) return pitchingSkeleton();
    return _emptyState(ctx, ctx.playlistingLogPitchOpen ? renderLogPitchModal(ctx, null) : '');
  }
  const rows = vm.submissions || [];
  if (!rows.length && !Object.keys(vm.truth || {}).length) {
    return _emptyState(ctx, ctx.playlistingLogPitchOpen ? renderLogPitchModal(ctx, vm) : '');
  }

  const tab = pitchingTab(ctx);
  const ui = pitchingUi(ctx);
  let body = '';
  let reviewCard = null;
  if (tab === 'log') {
    body = renderLog(vm, ctx);
  } else if (tab === 'curators') {
    body = renderCurators(vm, { ...ctx, musicPitchUi: ui });
  } else {
    const index = catalogIndex(vm.releases);
    const fresh = freshnessModel(vm, { now });
    const truth = truthModel(vm, { now });
    reviewCard = truth.find((c) => c.kind === 'dailyplaylists') || null;
    const awaiting = awaitingModel(vm, { now, index });
    const next = pitchNextModel(vm, { now, artistName: ctx.artistName || '' });
    const outcomes = outcomesModel(ctx.pitchCallouts, { now, hidden: ui.seenPending || null });
    const perf = performanceModel(vm);
    // 1.9 Plan D Task 11 (S13): the lead, then the lanes, then one quiet
    // tray (truth, freshness, misattribution), then Performance. A freshness
    // item that blocks trust sits above the lanes as one banner line.
    const blocking = freshnessBlocks(fresh, { now });
    const quiet = renderTruth(truth, now)
      + renderFreshness(fresh, ctx, { actsOnly: blocking })
      + renderMisattribution(misattributionModel(vm), vm, ctx);
    body = renderPitchLead(pitchLead(rows, { clock: vm.pitchesClock || null }), { truth: vm.truth || null, now, artistId: ctx.activeArtistId || null })
      + (blocking ? kit.banner({ tone: 'needs-you', text: `${fresh.text}.` }) : '')
      + '<div class="ptc-lanes">'
      + renderAwaiting(awaiting, ui, ctx, { bannered: !!blocking })
      + renderPitchNext(next, ctx)
      + renderOutcomes(outcomes, { total: tallyRows(rows).total, ui })
      + '</div>'
      + (quiet ? kit.tray({ id: 'ptc-quiet', label: 'Records and freshness', body: quiet, cls: 'ptc-quiet' }) : '')
      + renderPerformance(perf);
  }
  const overlays = (ctx.playlistingLogPitchOpen ? renderLogPitchModal(ctx, vm) : '')
    + renderDigestDrawer(vm, ctx)
    + (ui.reviewOpen && tab === 'followups' ? renderReviewSheet(reviewCard) : '');
  // §2.5: the Log and Curators tables pin their header row → hard scroll edge.
  const hard = tab !== 'followups' ? ' data-scroll-edge="hard"' : '';
  return `<div class="page ptc" id="pd-page" data-rail="collapsed" data-tab="${e(tab)}" data-state="ready"${hard}>`
    + _head(vm, ctx, tab)
    + `<div class="ptc-body" role="region" aria-label="${e(PITCHING_TABS.find((t) => t.id === tab).label)}">${body}</div>`
    + overlays
    + '</div>';
}
