// screens/music/release/page.js — the 1.6 release page (DESIGN-1.6 §1.5,
// §5.4 "Release page"; optimize-16 w2c, unit 2.3, 2026-09-27).
//
// Condensed per the owner (2026-09-27, "show less, better"): the page used to
// stack an opt-in banner, five ported panels, the legacy dossier (chart,
// by-service table, cadence grid, lift, geography, discovery, attribution,
// source breakdown, a 30-row placements list) and a compare toggle, and it
// LED with a cross-service "lifetime streams" sum. It now reads top to bottom
// (numbers-17, owner ruling 2026-10-12: gains are ADDED and shown as one
// cumulative "this is how many streams we got", with the per-platform
// breakdown right beside it):
//
//   header       cover · title · one facts line · Release window (the one
//                labelled button) · Pin · Note · Goal · ••• (writer tools)
//   window line  a saved window, or "Suggested: first 28 days (not set)"
//   combined     "+3,210 streams across 4 of 5 services, over 7–9 days" and the
//                all-services total, then the per-platform breakdown table
//                (lifetime, gained, span, data through); Spotify's own 7-day
//                figure is a labelled cross-check, never part of the sum
//   the answer   (folded) "Week 20 · +899 streams on Spotify", its usual
//   momentum     Spotify week by week (kernel interval bars) · Total
//   other lanes  every other service's change, one row each (the sum is above)
//   placements   approvals, deduplicated, dated; never a follower sum
//   all time     Spotify leads; each service's own all time and data date
//   more         where it's played / how listeners found it (collapsed)
//
// Every number is a passport cell (.pp-num); every date comes from
// lib/passport-format.js. Pure strings: no DOM, no fetch, no clock.

import { escapeHtml, resolveArtworkUrl, sentenceCap } from '../../../lib.js';
import { trackLag, APPROX_LEAD, isRoundedService } from '../../../adapters/_shared/platform-registry.js';
import { vtName } from '../../../core/view-transitions.js';
import { coverSlot } from '../../../cover-slots.js';
import { icon } from '../../../icons.js';
import { segmented } from '../../../components/controls.js';
import { fmtDay, fmtCompare, fmtCount, fmtSigned, fmtAge, fmtWindow, daysApart, APPROX, THIN } from '../../../lib/passport-format.js';
// release-18 insights: the finding-first headline over the momentum chart.
import { findingHeadline } from '../../../adapters/_shared/finding-headline.js';
import { updatedLineHTML } from '../../../components/updated-line.js';
import { buildPassport } from '../../../adapters/_shared/passport.js';
import { passportNumber, sourceGlyph } from '../../../components/passport.js';
import { renderChart, weeklyChange, renderWeeklyBars, weeklyUsualWords } from '../../../components/chart-kernel.js';
import { releaseWindowBlock, releaseWindowButton, releaseWindowEntry } from '../../../components/release-window.js';
import { goalDoorAttrs } from '../../../components/goal-editor.js';
import { journalDoorAttrs } from '../../journal/view.js';
import { writerOnly, ownerDataOnly } from '../../../state/collect-role.js';
import { pinsForArtist } from '../../../adapters/pins-adapter.js';
import { buildReleasePageModel, RELEASE_PAGE_RULES, serviceName, whenPhrase, sortServices, sortTracks } from './page-model.js';
import { releaseTableSort } from './adapter.js';
import { infoTip } from '../../../components/figure-kit.js';
import { serviceLogo, serviceBar, coverageRow } from '../../../components/service-viz.js';
import { panel, pageTitle, panelFoot } from '../../../components/page-anatomy.js';
import { chartWindowFor } from '../../../core/scope-state.js';
import { windowChip } from '../../../components/window-chip.js';
import { peekCalendarMarkers } from '../../../components/chart-marker-sources.js';
// 1.9 Plan D Releases Task 3: the number menu on every number, and a source
// card on each service's own figure when its facts exist.
import { numAttrs } from '../../../components/number-menu.js';
import * as kit from '../../../components/kit/index.js';
import { collectSourceCards } from '../../../adapters/_shared/source-card.js';
import { releaseSourceEntries, releaseCardId, tipSplit, windowWords } from '../source-cards.js';
// 1.7 U8: the ONE Files card, above Placements (lazy files:card read; every Mac).
import { filesCardSlot } from '../../../components/files-card.js';
import { renderReleaseGeoSection } from './geo-section.js';
import { renderReleaseDiscoverySection } from './discovery-section.js';

const e = escapeHtml;

// ── numbers: the menu host, and the source trigger when a card exists ──────
// `view` = { cards: Map (collectSourceCards), acc: the artist id }. `value` is
// the number exactly as drawn. A gap is never passed here (no menu on a gap).
function _numHost(view, { ref, value, label, asOf = null, we = null, cardId = null, html = null }) {
  const card = cardId && view && view.cards && view.cards.has(cardId) ? cardId : null;
  const inner = card ? kit.sourceTrigger({ id: card, label: value }) : (html != null ? html : e(value));
  return `<span${numAttrs({ ref, value, label, asOf, src: card, accountId: view && view.acc, we })}>${inner}</span>`;
}
// A windowed figure's ref and label name its window (from/to days).
function _winRef(base, from, to) { return from && to ? `${base}:${from}..${to}` : base; }
function _winLabel(words, from, to) { const w = windowWords({ from, to }); return w ? `${words}, ${w}` : words; }

// 1.9 Plan D Releases, Task 8: a K16 card with the panel's head, body and
// foot inside (the same title, chips, tip and control a panel() carries).
function _kcard({ id, title, chips = [], tip = '', control = '', body = '', foot = '', cls = '' }) {
  const head = panel({ id, title, chips, tip, control, body: '', foot: '' });
  const inner = /^<section[^>]*>([\s\S]*)<div class="pa-panel__body"><\/div><\/section>$/.exec(head);
  const h = inner ? inner[1] : '';
  return kit.card({
    tag: 'section', cls: `rp-panel rp-card${cls ? ` ${cls}` : ''}`,
    attrs: { id, 'aria-labelledby': `${id}-t` },
    body: `${h}<div class="pa-panel__body">${body}</div>${foot ? `<div class="pa-foot">${foot}</div>` : ''}`,
  });
}

// ── remembered Per week | Total choice (a per-Mac convenience) ──────────────
export const MOMENTUM_KEY = 'sa_release_momentum';
export function momentumMode() {
  try {
    const v = globalThis.localStorage && globalThis.localStorage.getItem(MOMENTUM_KEY);
    return v === 'total' ? 'total' : 'week';
  } catch (_) { return 'week'; }
}
export function setMomentumMode(v) {
  try { if (globalThis.localStorage) globalThis.localStorage.setItem(MOMENTUM_KEY, v === 'total' ? 'total' : 'week'); } catch (_) { /* not remembered */ }
}

/**
 * primeReleaseWindow(state, releaseId) — start the release window read with
 * the loader's state (which carries the repaint hook). The page itself only
 * reads the cache (releaseWindowEntry), so a render never starts a read.
 */
export function primeReleaseWindow(state, releaseId) {
  const accountId = state && state.activeArtistId;
  if (!accountId || releaseId == null || releaseWindowEntry(accountId, String(releaseId))) return;
  releaseWindowBlock(state, String(releaseId));
}

/** The pin for this release on this Mac, or null. */
export function releasePinned(accountId, releaseId) {
  if (!accountId || releaseId == null) return null;
  try { return pinsForArtist(accountId).find((p) => p.kind === 'release' && p.ref === String(releaseId)) || null; } catch (_) { return null; }
}

// ── passports ───────────────────────────────────────────────────────────────

// Streams counted between two readings of ONE service (a window, "through").
function _changePassport(lane, m, artist) {
  const c = lane.change;
  const p = buildPassport({ kind: 'streams', platform: lane.key, value: c.abs, dataDate: c.to, artist, scope: 'artist', handle: m.title });
  p.metric = { ...p.metric, noun: lane.noun, label: lane.noun };
  p.period = { kind: 'window', label: 'Between the ' + fmtDay(c.from) + ' and ' + fmtDay(c.to) + ' readings', from: c.from, to: c.to, days: c.days, recorded: true, stored: null };
  p.asOf = { ...p.asOf, basis: 'through' };
  p.exact = { ...(p.exact || {}), mark: null, precisionRecorded: true };
  if (lane.usual && lane.usual.ok) {
    p.compare = {
      from: { n: c.prior, date: c.from }, to: { n: c.current, date: c.to }, sameSource: true, reason: null,
      delta: c.abs, pct: null, perWeek: c.perWeek, days: c.days, seriesKind: 'cumulative',
      unusual: !!c.unusual, usual: { median: lane.usual.median, lo: lane.usual.lo, hi: lane.usual.hi, k: lane.usual.k },
    };
  }
  return p;
}

function _allTimePassport(lane, m, artist) {
  const a = lane.allTime;
  const p = buildPassport({ kind: 'streams', platform: lane.key, value: a.n, dataDate: a.day, artist, scope: 'artist', handle: m.title });
  p.metric = { ...p.metric, noun: lane.noun, label: lane.noun };
  return p;
}

function _ownPassport(own, m, artist) {
  const p = buildPassport({ kind: 'streams', platform: 'spotify', value: own.n, dataDate: own.day, windowLabel: 'last_7_days', artist, scope: 'artist', handle: m.title });
  p.period = { kind: 'window', label: 'Last 7 days', from: null, to: own.day, days: 7, recorded: true, stored: 'last_7_days' };
  p.asOf = { ...p.asOf, basis: 'through' };
  p.exact = { ...(p.exact || {}), mark: own.partial ? 'partial' : null, sample: own.partial ? { n: own.partial.n, of: own.partial.of, ceiling: null } : null, precisionRecorded: true };
  return p;
}

// ── header ──────────────────────────────────────────────────────────────────

const ART_SCHEME = /^(data:image\/|https:|sa-cover:)/i;
function _coverUrl(vm, ctx) {
  if (typeof vm.artworkUrl === 'string' && vm.artworkUrl) return vm.artworkUrl;
  const rail = ctx && ctx.musicRail;
  const rows = rail ? [].concat(rail.rows || [], rail.empty || []) : [];
  const hit = rows.find((r) => r && String(r.id) === String(vm.id));
  return hit && typeof hit.artworkUrl === 'string' ? hit.artworkUrl : '';
}
function _coverTile(vm, ctx, cache) {
  const vt = vtName('release', vm && vm.id, 'art', 'detail');
  const raw = _coverUrl(vm, ctx);
  const src = resolveArtworkUrl(raw, cache || {});
  // 1.9 Plan D Releases, Task 8 (K15): the kit's cover piece, as the grid
  // card draws it; no art gives the title's initial, never an empty box.
  const title = (vm && vm.title && String(vm.title).trim()) ? String(vm.title) : 'Untitled release';
  if (src && ART_SCHEME.test(src)) return `<span class="rp-art"${vt}>${kit.coverTile({ title, artworkUrl: src }, { size: 'lg' })}</span>`;
  const busy = raw && !raw.startsWith('data:') && (cache || {})[raw] !== 'error';
  return `<span class="rp-art rp-art--none"${vt}${busy ? ' aria-busy="true"' : ''} title="${e(raw ? 'Cover image is loading.' : 'No cover image is stored for this release.')}">${kit.coverTile({ title, artworkUrl: '' }, { size: 'lg' })}</span>`;
}

function _facts(m, vm, ctx) {
  const bits = [];
  if (m.isGroup) bits.push(`${vm.typeLabel || m.releaseType || 'Album'} · ${m.memberCount} track${m.memberCount === 1 ? '' : 's'}`);
  else if (m.releaseType) bits.push(m.releaseType);
  if (ctx && ctx.artistName) bits.push(ctx.artistName);
  if (m.upcoming && m.releaseDay) bits.push(`Comes out ${fmtDay(m.releaseDay)}`);
  else bits.push(m.releaseDay ? `Released ${fmtDay(m.releaseDay)}` : 'Release date not on file');
  // A cover the app found by itself says so to every Mac; the ISRC. Both sat
  // in the ••• menu before 1.9, and a reader Mac has no menu now.
  if (vm && vm.artworkSource === 'lookup') bits.push('Cover found automatically');
  // The ISRC.
  if (vm && vm.isrc) bits.push(`ISRC ${vm.isrc}`);
  return bits.join(' · ');
}

// 2026-09-27 optimize-16 (Release page ••• menu, cover affordances): the
// automatic release cover-art chain (owner approval 2026-09-27,
// electron/covers/auto-cover.js) — manual > capture > lookup priority. A
// 'lookup' cover is a plausible-but-unconfirmed guess, so every Mac (reader
// or writer) can say "Not this cover" (v2:cover:reject); finding one and
// applying a stored suggestion are writer-only actions per collect-role.js
// (DESIGN-1.6 §5 — those controls are REMOVED, not disabled, on a reader Mac).
function _coverMenuItems(vm) {
  const isLookup = vm.artworkSource === 'lookup';
  // PLAN-SYNC U9: covers travel in editions, so on a reader Mac even "Not this
  // cover" is removed (the next edition would overwrite it): the whole menu is
  // writer only.
  const rid = String(vm.id);
  return [
    isLookup ? { label: 'Not this cover', action: 'release-cover-reject', dataAttrs: { 'release-id': rid } } : null,
    vm.artworkSuggestion ? { label: 'Use suggested cover', action: 'release-cover-apply-suggested', dataAttrs: { 'release-id': rid } } : null,
    { label: 'Find cover', action: 'release-cover-find-now', dataAttrs: { 'release-id': rid } },
  ].filter(Boolean);
}

// The ••• menu (1.9 Plan D Releases, Task 8): a K5 kit menu inside the native
// disclosure that opens it. Writer only: a reader Mac has no menu at all.
// The ISRC moved to the facts line; "Cover found automatically" is said by
// the "Not this cover" row itself.
function _moreMenu(m, vm, ctx) {
  if (!ownerDataOnly(ctx, 'x')) return '';
  const rid = String(vm.id);
  const items = [
    { label: vm.artworkUrl ? 'Replace cover' : 'Add cover', action: 'upload-release-cover', dataAttrs: { 'release-id': rid } },
    ..._coverMenuItems(vm),
    { label: 'Import a spreadsheet', action: 'open-import' },
    { divider: true },
    { label: 'Add note', action: 'journal-open-for', dataAttrs: { 'journal-scope': 'release', 'journal-ref': rid, 'journal-label': m.title, 'journal-kind': 'note' } },
    writerOnly(ctx, 'x') ? { label: 'Set a goal', action: 'goal-new', dataAttrs: { 'goal-type': 'placement_target' } } : null,
    { divider: true },
    { label: 'Delete release', action: 'release-delete', danger: true, dataAttrs: { 'release-id': rid, 'release-title': vm.title || '' } },
  ].filter(Boolean);
  return `<details class="rp-more-menu">
      <summary class="rp-ib" aria-label="More for this release" title="More"><span aria-hidden="true">•••</span></summary>
      ${kit.menu({ id: `rp-more-${rid}`, items, ariaLabel: 'More for this release', from: 'top-end' })}
    </details>`;
}

function _header(m, vm, ctx) {
  const cache = (ctx && ctx.mediaCache) || {};
  const art = coverSlot(_coverUrl(vm, ctx), () => _coverTile(vm, ctx, cache), cache);
  const rid = String(vm.id);
  const pinned = !!releasePinned(ctx && ctx.activeArtistId, rid);
  // 1.9 Plan D Releases, Task 8 (design review S12): the pin is a toggle with its word.
  const pin = kit.button({
    kind: 'quiet', size: 'sm', icon: icon('pin', { size: 15 }), label: pinned ? 'Pinned' : 'Pin to Today',
    action: 'release-pin-today', pressed: pinned, dataAttrs: { 'release-id': rid, 'release-title': m.title },
  });
  const note = `<button type="button" class="rp-ib"${journalDoorAttrs({ type: 'release', ref: rid, label: m.title, kind: 'note' })} aria-label="Add note" title="Add note">${icon('pencil', { size: 15 })}</button>`;
  const goal = writerOnly(ctx, `<button type="button" class="rp-ib"${goalDoorAttrs({ type: 'placement_target' })} aria-label="Set a goal" title="Set a goal: a target number and date to track">${icon('trending-up', { size: 15 })}</button>`);
  // The window's one labelled button, once the loader's read is in the cache.
  const rw = (m.upcoming || m.releaseDay) && ctx && releaseWindowEntry(ctx.activeArtistId, rid) ? releaseWindowButton(ctx, rid) : '';
  return `
    <header class="rp-head">
      ${art}
      <div class="rp-head__main">
        ${pageTitle({ text: (m.title && String(m.title).trim()) ? m.title : 'Untitled release', vt: { kind: 'release', id: vm && vm.id, part: 'title', role: 'detail' } })}
        <p class="rp-facts">${e(_facts(m, vm, ctx))}</p>
        ${_windowChip(m, ctx)}
      </div>
      <div class="rp-actions">${rw}${pin}${note}${goal}${_moreMenu(m, vm, ctx)}</div>
    </header>`;
}

// The window line: a saved window (or an open editor, or a legacy campaign to
// convert) shows the component block; otherwise one quiet line.
function _windowLine(m, ctx) {
  const accountId = ctx && ctx.activeArtistId;
  if (!accountId) return '';
  const entry = releaseWindowEntry(accountId, m.id);
  const vm = entry && entry.vm;
  if (entry && (entry.editing || (vm && (vm.window || vm.legacy)) || entry.error)) return releaseWindowBlock(ctx, m.id);
  return '';
}

// A suggested (not set) window is a quiet header chip, never a titled panel with
// one sentence in it; a release from before tracking began has nothing to say.
function _windowChip(m, ctx) {
  const accountId = ctx && ctx.activeArtistId;
  if (!accountId) return '';
  const entry = releaseWindowEntry(accountId, m.id);
  const vm = entry && entry.vm;
  if (!vm || vm.beforeTracking || vm.window || vm.legacy || (entry && (entry.editing || entry.error)) || !vm.suggestion) return '';
  const sg = vm.suggestion;
  return `<div class="rp-chips"><span class="pa-chip" data-testid="rp-window-chip"><span class="pa-chip__l">Suggested window</span><span class="pa-chip__v" title="${e(`First ${sg.days} days, ${fmtDay(sg.startDay)} to ${fmtDay(sg.endDay)}; not set yet`)}">${e(`${sg.days} days · ${fmtDay(sg.startDay)} – ${fmtDay(sg.endDay)}`)}</span></span></div>`;
}

// ── the answer ──────────────────────────────────────────────────────────────

// 1.6 B6 #26: "3rd best of 7 releases at 6 weeks old (Spotify streams)".
// Only a real rank (>= 3 comparables); the method sits behind the ⓘ.
function _sameAge(m) {
  const sa = m && m.sameAge;
  if (!sa) return '';
  const t = tipSplit(sa.tip, 'How this rank is read is written under it.');
  return `<p class="rp-rank" data-testid="rp-same-age">${e(sa.text)}${infoTip(t.tip, { label: 'How this rank is read' })}</p>`
    + (t.line ? `<p class="rp-lead-sub">${e(t.line)}</p>` : '');
}

// VISUAL-FIRST-17: freshness is marked only where it is an exception. A service that was
// not read recently is 'stale'; one whose tracks (or whole reading) trail the others by a
// week is 'behind'. The words ride in the row title and the row's ⓘ, never a column.
const _LAG_DAYS = 7;
function _dayNum(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000 : null;
}
function _rowState(r, newest) {
  if (!r.included && /not read|stale|no reading/i.test(String(r.why || ''))) return 'stale';
  if (trackLag(r)) return 'behind';
  const d = _dayNum(r.dataThrough);
  if (r.included && d != null && newest != null && newest - d >= _LAG_DAYS) return 'behind';
  return 'current';
}
function _newestDay(c) {
  return c.rows.reduce((a, r) => { const d = _dayNum(r.dataThrough); return d != null && (a == null || d > a) ? d : a; }, null);
}
function _vfItems(c) {
  const newest = _newestDay(c);
  return c.rows.map((r) => ({
    platform: r.key, label: r.name, gain: r.included ? r.gain : null, rounded: !!r.rounded,
    span: r.spanLabel || '', included: !!r.included, reason: r.why || '', state: _rowState(r, newest),
  }));
}

// ── per service (1.9 Plan D Releases, Task 8) ───────────────────────────────
// Its own K16 card holding a sortable K12 table: Service, Gained, Total so
// far, Usual span, Read (controller ruling 9). Age is its own column, as words
// and the meter's lit count, never colour alone; a left-out or rounded service
// is a gap under Gained with its reason in words beside it.
const SERVICE_COLUMNS = Object.freeze([
  { key: 'service', label: 'Service', sortable: true },
  { key: 'gained', label: 'Gained', sortable: true, align: 'end' },
  { key: 'total', label: 'Total so far', sortable: true, align: 'end' },
  { key: 'span', label: 'Usual span', sortable: true },
  { key: 'read', label: 'Read', sortable: true },
]);

function _readCell(r, m) {
  const day = r.dataThrough || null;
  const days = day ? daysOld(day, m.today) : null;
  const state = kit.ageState(days, {});
  const lag = trackLag(r);
  // A track lag and a capture day that differs from the data day stay as words.
  const extra = [lag ? `${lag.who} through ${fmtDay(lag.from)}` : '', r.capturedDay && day && r.capturedDay !== day ? `captured ${fmtDay(r.capturedDay)}` : ''].filter(Boolean);
  const lagWords = extra.map((w) => `<span class="rp-read-lag">${e(w)}</span>`).join('');
  const spoken = day ? `${r.name}: ${r.scrapeDay ? 'read' : 'data through'} ${fmtDay(day)}${extra.length ? `, ${extra.join(', ')}` : ''}, ${kit.AGE_LABELS[state].toLowerCase()}` : `${r.name}: no reading`;
  return { html: `<span class="rp-read">${kit.ageMeter({ state, spoken })}${day ? `<span class="n rp-read-day">${e(fmtDay(day))}</span>` : kit.gapMark()}${lagWords}</span>` };
}

function _serviceRow(r, m, view) {
  const ap = r.rounded ? APPROX_LEAD : '';
  const service = { html: `<span class="rp-svc-cell">${serviceLogo(r.key, { size: 18, label: r.name })}<span class="rp-svc-name">${e(r.name)}</span></span>` };
  const gained = r.included && !r.rounded && r.gain != null
    ? { html: `<span class="n">${_numHost(view, {
      ref: _winRef(`release:${m.id}:${r.key}:gain`, r.fromDate, r.toDate), value: `${fmtSigned(r.gain)}`,
      label: _winLabel(`${r.name} gained`, r.fromDate, r.toDate), asOf: r.toDate,
      we: r.fromDate && r.toDate ? { from: r.fromDate, to: r.toDate, series: `streams:${r.key}` } : null,
      cardId: releaseCardId(m.id, r.key, 'gain'),
    })}</span>` }
    : { html: `${kit.gapMark()}<span class="rp-why">${e(`left out${r.why ? `, ${r.why}` : ''}`)}</span>` };
  const trk = r.tracksNote ? `<span class="rp-rate">${e(r.tracksNote)}</span>` : '';
  const total = r.lifetime != null
    ? { html: `<span class="n">${_numHost(view, {
      ref: `release:${m.id}:${r.key}:total`, value: `${ap}${fmtCount(r.lifetime)}`,
      label: r.rounded ? `${r.name} total so far, ≈ approximate (the service rounds its counts)` : `${r.name} total so far`,
      asOf: r.dataThrough, cardId: releaseCardId(m.id, r.key, 'total'),
    })}</span> <span class="rp-unit">${e(r.noun)}</span>${trk}` }
    : null;
  const range = r.fromDate && r.toDate ? `${fmtDay(r.fromDate)} → ${fmtDay(r.toDate)}` : '';
  const rateWords = r.perWeek != null ? `≈ ${fmtSigned(r.perWeek)} per 7 days` : '';
  const spanTitle = [range, rateWords].filter(Boolean).join(' · ');
  const span = r.included && r.spanLabel
    ? { html: `<span class="rp-when n"${spanTitle ? ` title="${e(spanTitle)}"` : ''}>${e(r.spanLabel)}</span>` }
    : null;
  return { id: String(r.key), cells: { service, gained, total, span, read: _readCell(r, m) } };
}

function _servicesCard(m, view) {
  const c = m.combined;
  if (!c || !c.rows.length) return '';
  const sort = releaseTableSort(m.id).services;
  const rows = sortServices(c.rows, sort).map((r) => _serviceRow(r, m, view));
  return _kcard({
    id: 'rp-services-card', title: 'Per service', cls: 'rp-panel--services',
    body: kit.table({
      id: 'rp-services', caption: { text: 'Per service, each over its own window', hidden: true },
      columns: SERVICE_COLUMNS, rows, sort, action: 'release-services-sort',
      empty: { line: 'No service has a reading for this release yet.' },
    }),
  });
}

// "2 of 3 services · each over its own 7 to 9 days" (controller ruling 4):
// the gain card's one quiet fact line. It never says the gains are added.
function _factLine(c) {
  if (!c || c.gain == null || !c.rows.length) return '';
  const inc = c.rows.filter((r) => r.included && !r.rounded);
  const days = inc.flatMap((r) => [r.spanMin != null ? r.spanMin : r.spanDays, r.spanMax != null ? r.spanMax : r.spanDays]).filter((d) => d != null);
  const mn = days.length ? Math.min(...days) : null;
  const mx = days.length ? Math.max(...days) : null;
  const span = mn == null ? '' : ` · each over its own ${mn === mx ? `${mn} ${mn === 1 ? 'day' : 'days'}` : `${mn} to ${mx} days`}`;
  return `<p class="rp-fact-line">${e(`${inc.length} of ${c.rows.length} services${span}`)}</p>`;
}

function _platformAnswer(m, ctx, view) {
  if (m.upcoming) return _kcard({ id: 'rp-upcoming', title: 'Coming up', cls: 'rp-panel--streams', body: _answer(m, ctx) });
  const c = m.combined;
  if (!c || (!c.rows.length && c.lifetime == null && c.gain == null)) {
    return _kcard({ id: 'rp-streams', title: 'Streams across all services', cls: 'rp-panel--streams',
      body: '<p class="rp-quiet">No streaming readings for this release yet.</p>' });
  }
  const items = _vfItems(c);
  // The gain hero: the figure, then ONE stacked bar. The "across N of M services, over X days"
  // sentence lives behind the bar's ⓘ.
  // The bar sits in its own full-width grid row under both hero columns.
  // A tip over 80 characters keeps a short hint; the whole sentence is drawn
  // under the figure (the bar may add its common span to the tip: a tighter cap).
  const gainSplit = tipSplit(c.gainLine || '', 'How the gain was counted is under the bar.', items.length ? 56 : 80);
  const gainBar = c.gain != null && items.length
    ? `<div class="rp-combined__bar">${serviceBar(items, { label: 'Streams gained by service', tip: gainSplit.tip, cls: 'vf-rel-bar', topPairs: 3 })}</div>` : '';
  const inc = c.rows.filter((r) => r.included && r.fromDate && r.toDate);
  const gFrom = inc.length ? inc.map((r) => r.fromDate).sort()[0] : null;
  const gTo = inc.length ? inc.map((r) => r.toDate).sort().pop() : null;
  const lifeDays = c.rows.map((r) => r.dataThrough).filter(Boolean).sort();
  // "n/m" beside GAINED counts the services in the gained figure (the catalog
  // card's count, same meaning); it shows only when a service is left out.
  const gainN = items.filter((it) => it.included).length;
  const gainCount = items.length && gainN < items.length
    ? ` <span class="sv-cov-n n sv-cov-n--part" data-testid="rp-gain-count" title="${e(`${gainN} of ${items.length} services in the gained figure`)}">${gainN}/${items.length}</span>` : '';
  const gainBlock = c.gain != null
    ? `<p class="rp-combined-n n" data-testid="rp-combined-gain">${_numHost(view, {
      ref: _winRef(`release:${m.id}:combined:gain`, gFrom, gTo), value: `${c.gainApprox ? APPROX_LEAD : ''}${fmtSigned(c.gain)}`,
      label: _winLabel(`Gained across services${c.gainApprox ? ', ≈ approximate' : ''}`, gFrom, gTo), asOf: gTo,
      we: gFrom && gTo ? { from: gFrom, to: gTo, series: 'streams' } : null, html: e(c.headline),
    })}${gainCount}</p>${items.length ? '' : infoTip(gainSplit.tip, { label: 'About this figure' })}`
    : `<p class="rp-combined-n n">—</p>
       <p class="rp-combined-sub">${e(c.noGainWhy || 'No gain to report yet')}</p>`;
  const playSvcs = c.rows.filter((r) => r.noun === 'plays' && (r.included || r.lifetime != null)).map((r) => r.name);
  // Total so far: the figure, and (only when a service is left out or lags) the coverage row.
  const covItems = items.map((it, i) => ({ ...it, included: c.rows[i].lifetime != null }));
  const covNeeded = covItems.some((it) => it.included === false || it.state !== 'current');
  // Beside the total the logos say which services lag; "n/m" only when one is not in the total.
  const covCount = covItems.some((it) => it.included === false);
  const lifeSplit = tipSplit(c.lifetimeLine || '', 'Each service’s total and its data date are under it.');
  const lifeTip = lifeSplit.tip;
  const lifeBlock = c.lifetime != null
    ? `<p class="rp-combined-n n" data-testid="rp-combined-lifetime">${_numHost(view, {
      ref: `release:${m.id}:combined:total`, value: c.lifetimeText,
      label: `Total so far across services${c.lifeApprox ? ', ≈ approximate' : ''}`, asOf: lifeDays.length ? lifeDays[lifeDays.length - 1] : null,
    })} <span class="rp-unit">${c.rows.some((r) => r.noun === 'plays' && r.lifetime != null) ? 'streams and plays' : 'streams'}</span>${covNeeded ? '' : infoTip(lifeTip, { label: 'About this total' })}</p>
       ${covNeeded ? `<div class="vf-cov">${coverageRow(covItems, { tip: lifeTip, label: 'Services in the total', count: covCount })}</div>` : ''}
       ${lifeSplit.line ? `<p class="rp-combined-sub">${e(lifeSplit.line)}</p>` : ''}`
    : '<p class="rp-combined-n n">—</p><p class="rp-combined-sub">No service has a lifetime reading yet</p>';
  // VISUAL-FIRST-17 r2: no footnote sentences. A left-out service is a dimmed logo (and a dash in
  // the table); plays carry the word "plays" in their cell. Both honesty notes ride in the
  // panel's ⓘ with the method notes.
  const notes = [];
  if (c.excluded.length && c.gain != null) notes.push(`Left out of the gained figure: ${c.excluded.map((x) => `${x.name} (${x.why})`).join('; ')}.`);
  if (playSvcs.length) notes.push(`${playSvcs.join(' and ')}: ${playSvcs.length === 1 ? 'a service that counts' : 'services that count'} plays, not streams; the totals above count them as streams.`);
  if (c.tracksPartial) notes.push(`Covers ${c.tracksPartial}; tracks without a reading are not counted.`);
  if (c.historyMayDiffer) notes.push('The history below can differ from this figure: it compares every service over one shared pair of dates, while this figure uses each service’s own readings.');
  const sc = c.spotifyCheck;
  if (sc) notes.push(`${sc.label}${sc.day ? ` to ${fmtDay(sc.day)}` : ''}: ${fmtCount(sc.value)}. A cross-check only; it is not part of the sum.`);
  const chips = sc ? [{ label: `${sc.label}${sc.day ? ` to ${fmtDay(sc.day)}` : ''}`, value: fmtCount(sc.value) }] : [];
  const noteSplit = tipSplit(notes.join(' '), 'What this figure leaves out, and why, is written below.');
  // 1.9 Plan D Releases, Task 8 (design review S9): the gain card holds the two
  // figures, the bar and one quiet fact line; the per-service table is its own card.
  return _kcard({
    id: 'rp-streams', title: 'Streams across all services', cls: 'rp-panel--streams', tip: noteSplit.tip, chips,
    foot: noteSplit.line ? panelFoot(noteSplit.line) : '',
    body: `<div class="rp-combined">
      <div class="rp-combined__gain"><p class="rp-combined-label">${c.thisWeek ? 'Gained this week' : 'Gained'}</p>${gainBlock}</div>
      <div class="rp-combined__life"><p class="rp-combined-label">Total so far</p>${lifeBlock}</div>
      ${gainBar}
    </div>
    ${_factLine(c)}`,
  });
}

function _answer(m, ctx) {
  const artist = ctx && ctx.artistName ? ctx.artistName : null;
  const lead = m.lead;
  const week = m.weekN != null ? `Week ${m.weekN} · ` : '';
  if (m.upcoming) {
    const d = m.daysToRelease;
    return `<section class="rp-answer" aria-label="This week. No streams to report before release day.">
        <p class="rp-lead">Comes out ${e(fmtDay(m.releaseDay))}${d != null ? ` · in ${e(String(d))} day${d === 1 ? '' : 's'}` : ''}</p>
      </section>`;
  }
  if (!lead) {
    return `<section class="rp-answer" aria-label="This week">
        <p class="rp-lead">${e(week)}No Spotify reading for this release</p>
        <p class="rp-lead-sub">Spotify isn’t in this release’s captures, so the page leads with nothing; every service it does have is listed below.</p>
      </section>`;
  }
  let head;
  let usual = '';
  let basis = '';
  if (lead.status === 'measured') {
    const c = lead.change;
    const thisWeek = c.days === 7;
    const sign = c.abs > 0 ? '+' : '';
    head = `${e(week)}<span class="rp-lead-n">${sign}${passportNumber(_changePassport(lead, m, artist), { size: 'card' })}</span> streams on Spotify ${thisWeek ? 'this week' : `over ${e(String(c.days))} days`}`;
    if (!thisWeek && c.perWeek != null) head += ` <span class="rp-lead-rate">(≈ ${e(fmtSigned(c.perWeek))} per 7 days)</span>`;
    usual = lead.words || lead.usualSentence || '';
    basis = fmtCompare(c.from, c.to, { gapAfterDays: 10 });
  } else if (lead.status === 'not_captured') {
    head = `${e(week)}No Spotify reading this week`;
    basis = lead.lastDay ? `Last Spotify reading ${fmtAge(lead.lastDay, { now: m.today })}.` : '';
  } else if (lead.status === 'joined') {
    head = `${e(week)}Spotify’s first reading came ${e(whenPhrase(lead.joined && lead.joined.day, m.today))}`;
    basis = 'A first reading is a starting point, not a week’s gain.';
  } else if (lead.status === 'basis') {
    head = `${e(week)}Spotify restated its count ${e(whenPhrase(lead.basis && lead.basis.day, m.today))}`;
    basis = 'No change is measured across a restatement.';
  } else {
    head = `${e(week)}Not enough Spotify readings to measure a week yet`;
  }
  let own = '';
  if (m.own) {
    const prior = m.own.prior
      ? ` (${e(fmtCount(m.own.prior.n))} in the 7 days to ${e(fmtDay(m.own.prior.day))})`
      : ' (no earlier 7-day figure)';
    own = `<p class="rp-lead-own">Spotify’s own 7-day figure (a cross-check, not part of the sum) to ${e(fmtDay(m.own.day))}: ${passportNumber(_ownPassport(m.own, m, artist), { size: 'row' })}${prior}.</p>`;
  }
  const flag = lead.change && lead.change.unusual ? '<span class="rp-flag">Unusual</span>' : '';
  return `<section class="rp-answer" aria-label="This week">
      <p class="rp-lead">${head}${flag}</p>
      ${_sameAge(m)}
      ${usual ? `<p class="rp-lead-sub">${e(usual)}${/[.)]$/.test(usual) ? '' : '.'}</p>` : ''}
      ${basis ? `<p class="rp-lead-basis n">${e(basis)}</p>` : ''}
      ${own}
    </section>`;
}

// ── momentum (kernel) ───────────────────────────────────────────────────────

/**
 * releaseWeeklyModel(points, m) → the kernel's weekly-change model over one
 * service's CAPTURED cumulative readings ([{ date, value }]), or null.
 * Exported for tests.
 */
export function releaseWeeklyModel(points, m = {}, win = null) {
  if (!Array.isArray(points) || points.length < 2) return null;
  // Task 9: with a window, the bars cover its days (the week count matches
  // it); readings before its first day still give the first step its base.
  const w = win && win.from && win.to ? win : null;
  const span = w ? daysApart(w.from, w.to) : null;
  const weeks = span != null && span > 0 ? Math.ceil(span / 7) : RELEASE_PAGE_RULES.MOMENTUM_WEEKS;
  try {
    const model = weeklyChange(points.map((p) => ({ date: p.date, value: p.value, source: 'captured' })), {
      metricKind: 'cumulative', weeks, ...(w ? { window: { from: w.from, to: w.to } } : {}),
      platform: 'spotify', noun: 'streams', label: (m && m.title) || 'Release', now: (m && m.today) || undefined,
    });
    return model && model.ok && Array.isArray(model.bars) && model.bars.length ? model : null;
  } catch (_) { return null; }
}

/**
 * momentumHeadline(wm, title) → the momentum chart's finding (release-18
 * insights), e.g. "Spotify streams are up 12% on a usual week: 4,210 in the
 * week to Oct 19". The figure is the newest reading-to-reading
 * change (the kernel's `current` bar — a whole interval between two readings,
 * never a half-counted calendar week); the comparison is the kernel's own
 * usual week (usual.js usualFor — the SAME usual Today's card prints), or the
 * week before when there is no usual yet. A gap, a revision or a change inside
 * the platform's rounding gets no headline — the plain title stays.
 *
 * release-18 qf-numbers: the percent compares the change PER WEEK with the
 * usual week, so the printed value is the figure the percent uses. r18 QA:
 * one comparison plus that one value — when the interval is not exactly 7
 * days the value is the per-week figure with its real span named ("up 61% on
 * a usual week: about 1,159 a week in the 8 days to Sep 20"), never a raw
 * 8-day change set against a 7-day usual, and never three numbers at once.
 */
export function momentumHeadline(wm, title = 'Spotify, week by week') {
  const fallback = { headline: title, kicker: null, direction: null, pct: null };
  if (!wm || !wm.ok || !wm.current) return fallback;
  const c = wm.current;
  if (c.state === 'gap' || c.unmeasurable || c.revision || !(Number(c.perWeek) >= 0)) return fallback;
  const f = wm.fmtOpts || {};
  const mark = c.approx ? APPROX + THIN : '';
  const days = Number(c.days);
  const perWeekText = `${mark}${fmtCount(Math.round(c.perWeek))} a week`;
  let value;
  if (c.state === 'week' && (!Number.isFinite(days) || days === 7)) {
    value = `${mark}${fmtCount(c.change)} in the week to ${fmtDay(c.to, f)}`;
  } else if (c.state === 'week') {
    value = `${mark ? '' : 'about '}${perWeekText} in the ${days} days to ${fmtDay(c.to, f)}`;
  } else {
    value = `${perWeekText}, ${fmtWindow(c.from, c.to, f)}`;
  }
  let previous = null;
  let period = '';
  const u = wm.usual;
  if (u && u.ok && Number(u.median) > 0) {
    previous = Number(u.median);
    period = 'on a usual week';
  } else {
    const bars = Array.isArray(wm.bars) ? wm.bars : [];
    const i = bars.indexOf(c);
    for (let j = i - 1; j >= 0; j -= 1) {
      const b = bars[j];
      if (b && b.state !== 'gap' && !b.unmeasurable && !b.revision && Number(b.perWeek) > 0) {
        previous = Number(b.perWeek);
        period = 'on the week before';
        break;
      }
    }
  }
  // `base`: from a tiny usual week the headline states the multiple ("12× the
  // usual week"), never a percentage like "up 1,100%".
  return findingHeadline({ title, subject: 'Spotify streams', current: Number(c.perWeek), previous, period, value, base: period.replace(/^on a /, 'the ').replace(/^on /, '') });
}

// The kernel draws its own legend line and a "View as table" disclosure under the
// chart. On this page the table is a panel-foot item and the legend sentences sit
// behind the panel's ⓘ (SCREEN-ANATOMY-17 §3), so neither floats under the bars.
const _unesc = (t) => String(t).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
function _liftChartExtras(html) {
  let out = String(html || '');
  let table = '';
  const notes = [];
  const t = /<details class="ck-table">[\s\S]*?<\/details>/.exec(out);
  if (t) { table = t[0]; out = out.replace(t[0], ''); }
  const f = /<div class="ck-foot">([\s\S]*?)<\/div>/.exec(out);
  if (f) {
    for (const x of f[1].matchAll(/<span>([\s\S]*?)<\/span>/g)) notes.push(_unesc(x[1]).replace(/[.\s]+$/, ''));
    out = out.replace(f[0], '');
  }
  return { html: out, table, notes };
}

// Task 9: the chart's id for its own window (core/scope-state.js).
export const RELEASE_CHART_ID = 'release-momentum';

// The window the chart draws: its own (seeded on open to the release's whole
// life), else the scope, else the release's life. An open first day (All)
// starts at the first reading.
function _chartWindow(m, ctx) {
  const all = m.momentum && Array.isArray(m.momentum.allPoints) ? m.momentum.allPoints : [];
  const last = all.length ? all[all.length - 1].date : null;
  const w = chartWindowFor(ctx, RELEASE_CHART_ID, { from: m.releaseDay || null, to: m.today || last });
  const to = w.to || m.today || last;
  const from = w.from || (all.length ? all[0].date : null);
  return { from, to, own: { from: w.from, to: w.to } };
}

// Calendar events (shows, press) inside the window as diamonds. Each is a
// press target for "What else happened" on its day (shared 7b); the label is
// main's own words. Not primed: no markers (never "no events").
function _markers(ctx, from, to) {
  const acc = ctx && ctx.activeArtistId ? String(ctx.activeArtistId) : null;
  if (!acc || !from || !to) return [];
  const got = peekCalendarMarkers(acc, from, to);
  if (!Array.isArray(got)) return [];
  return got.map((mk) => ({
    ...mk,
    action: 'what-else-open',
    data: { ...(mk.data || {}), 'we-from': mk.date, 'we-to': mk.date, 'we-account': acc },
  }));
}

function _momentum(m, extra = '', ctx = {}) {
  const mo = m.momentum;
  const token = kit.token({ label: 'Spotify only' });
  const wrap = (body, foot, tip = '', control = '') => panel({ id: 'rp-mom', title: 'Spotify, week by week', tip, control: `${token}${control}`, cls: 'rp-panel rp-panel--week', body, foot });
  if (!mo || !mo.key || mo.points.length < 2) return extra ? wrap('<p class="rp-quiet">Not enough Spotify readings to draw a week-by-week chart yet.</p>', extra) : '';
  const mode = momentumMode();
  const seg = segmented('release-momentum-mode', [{ value: 'week', label: 'Per week' }, { value: 'total', label: 'Total' }], mode);
  const win = _chartWindow(m, ctx);
  const all = Array.isArray(mo.allPoints) && mo.allPoints.length ? mo.allPoints : mo.points;
  // Readings after the window's last day are not drawn; earlier ones stay as
  // the first step's base and the usual's look-back.
  const upTo = win.to ? all.filter((p) => p.date <= win.to) : all;
  const markers = _markers(ctx, win.from, win.to);
  let chart;
  let usualTip = '';
  const weekly = releaseWeeklyModel(upTo, m, win);
  const finding = momentumHeadline(weekly);
  const headline = finding.kicker ? `<p class="ins-headline rp-finding">${e(finding.headline)}</p>` : '';
  if (mode === 'total') {
    const shown = upTo.filter((p) => !win.from || p.date >= win.from);
    chart = shown.length >= 2 ? renderChart({
      id: 'rp-spotify-total', label: m.title, noun: 'streams', platform: 'spotify', metricKind: 'cumulative',
      points: shown.map((p) => ({ t: p.date, v: p.value, source: 'captured' })),
    }, { height: 170, legend: false, now: m.today, ...(win.from && win.to ? { window: { from: win.from, to: win.to } } : {}), markers }) : '';
  } else {
    // 1.6 B7: the SHARED weekly-change bars (chart-kernel weeklyChange +
    // renderWeeklyBars — the same bars Today's brief and Audience draw):
    // a week with no reading is a hatched gap, a stretch longer than a week
    // is normalised and marked, ≈ on rounded readings; never a filled zero.
    const wm = weekly;
    let bars = '';
    if (wm) {
      try { bars = renderWeeklyBars(wm, { width: 760, height: 150, summary: false, markers }); } catch (_) { bars = ''; }
    }
    let usual = null;
    try { usual = wm ? weeklyUsualWords(wm, { platform: 'spotify' }) : null; } catch (_) { usual = null; }
    chart = bars ? `<div class="rp-wk" data-kind="release-weekly-bars">${bars}</div>` : '';
    if (usual) usualTip = `${sentenceCap(usual)}.`;
  }
  // A chart that cannot be drawn must not take the folded Spotify figure down with it.
  if (!chart) return extra ? wrap('<p class="rp-quiet">The chart is not drawn: the readings do not make an honest week-by-week picture.</p>', extra, '', seg) : '';
  const lifted = _liftChartExtras(chart);
  const tip = [usualTip, lifted.notes.length ? `${lifted.notes.join('. ')}.` : ''].filter(Boolean).join(' ');
  // release-18 insights: "Updated …" — the newest Spotify reading the chart draws.
  const newest = upTo.length ? upTo[upTo.length - 1].date : null;
  const updated = updatedLineHTML(newest, { now: m.today || null, cls: 'rp-updated' });
  // A window other than the scope says so, with one press back to the scope.
  const chip = win.own.to ? windowChip({ chartId: RELEASE_CHART_ID, window: win.own, scope: ctx && ctx.scope }) : '';
  const body = `${chip}${headline}<div class="rp-chart" data-chart-id="${RELEASE_CHART_ID}" data-from="${e(win.from || '')}" data-to="${e(win.to || '')}">${lifted.html}</div>`;
  return wrap(body, `${lifted.table}${extra}${updated}`, tip, seg);
}

// ── the other services this week ────────────────────────────────────────────

/** newestLaneDay(lanes) → the newest `lastDay` any service lane read, or null. */
export function newestLaneDay(lanes) {
  let best = null;
  for (const l of Array.isArray(lanes) ? lanes : []) {
    const d = l && typeof l.lastDay === 'string' ? l.lastDay : null;
    if (d && (best == null || d > best)) best = d;
  }
  return best;
}

function _laneStatus(lane, m) {
  switch (lane.status) {
    case 'not_captured': return lane.lastDay ? `No reading this week · last ${fmtAge(lane.lastDay, { now: m.today })}` : 'No reading this week';
    case 'joined': return 'First reading (a starting point, not a gain)';
    case 'basis': return lane.basis && lane.basis.previous != null
      ? `${lane.name} restated its count ${fmtDay(lane.basis.day)}: ${fmtCount(lane.basis.previous)} → ${fmtCount(lane.basis.value)}`
      : `${lane.name} restated its count ${whenPhrase(lane.basis && lane.basis.day, m.today)}`;
    case 'prior_old': return 'Earlier reading too old to compare';
    case 'rounded': return `${lane.name} rounds its counts, so a weekly change is not measurable`;
    case 'unconfirmed': return 'Newest reading dropped; waiting for the next capture to confirm it';
    default: return 'Not enough readings to measure a week';
  }
}

const LANE_CHIP = Object.freeze({ above: '▲ Above', below: '▼ Below', usual: 'Usual', nohistory: 'No usual yet', unclear: 'No verdict', stale: 'Stale' });
/** The chip class for a measured lane, from the model's verdict ('unclear' / 'nohistory' draw as a quiet mark). */
export function laneChipKind(l) {
  const v = l && l.verdict;
  return Object.prototype.hasOwnProperty.call(LANE_CHIP, v) ? v : 'unclear';
}

function _lanesTable(m, ctx, view) {
  const lanes = m.lanes;
  if (!lanes.length) return '';
  // A service whose gain and dates are already in the breakdown above does not
  // print its change or its "between readings" a second time. This panel keeps
  // only what is new: the usual-week reading, and any row whose window differs.
  const bd = (m.combined && m.combined.rows) || [];
  const sameAsBreakdown = (l) => {
    const r = bd.find((x) => x.key === l.key);
    const c = l.change;
    return !!(r && r.included && c && r.fromDate === c.from && r.toDate === c.to && r.gain === c.abs);
  };
  const measured = lanes.filter((l) => l.status === 'measured');
  const dropAll = measured.length > 0 && measured.every(sameAsBreakdown);
  const newest = m.combined ? _newestDay(m.combined) : null;
  const rows = lanes.map((l) => {
    // A reading that is old looks old here exactly as it does in the breakdown above:
    // ringed + dimmed logo, no verdict chip, the change signed and in its unit.
    const br = bd.find((x) => x.key === l.key);
    const age = l.lastDay ? daysOld(l.lastDay, m.today) : null;
    const isStale = l.status === 'measured' && ((br && _rowState(br, newest) === 'stale') || (age != null && age > RELEASE_PAGE_RULES.STALE_DAYS));
    const sv = isStale || l.status !== 'measured' ? 'stale' : (br ? _rowState(br, newest) : 'current');
    const staleWords = isStale ? `Not read recently · last ${fmtAge(l.lastDay, { now: m.today })}` : '';
    const verdict = isStale ? staleWords : (l.status === 'measured' ? (l.words || l.usualSentence || '') : _laneStatus(l, m));
    const name = `<th scope="row" class="rp-svc vf-svc"><span class="vf-svc-in">${serviceLogo(l.key, { size: 18, label: l.name, dim: l.status !== 'measured' || isStale, state: sv, title: `${l.name}: ${verdict}` })}<span class="pp-vh">${e(l.name)}</span></span></th>`;
    if (l.status !== 'measured') {
      return `<tr class="rp-lane rp-lane--${e(l.status)}" title="${e(`${l.name}: ${verdict}`)}">${name}<td class="rp-mark"><span class="rp-chip rp-chip--none" aria-hidden="true">${l.status === 'rounded' ? 'No weekly change' : 'No reading'}</span><span class="pp-vh">${e(verdict)}</span></td></tr>`;
    }
    const c = l.change;
    const dir = e(l.pace ? l.pace.dir : c.abs > 0 ? 'up' : c.abs < 0 ? 'down' : 'flat');
    // The chip is the model's verdict (page-model laneVerdict), never "any words exist".
    const kind = isStale ? 'stale' : laneChipKind(l);
    const label = LANE_CHIP[kind];
    // A stale row, or one whose window differs from the breakdown above, keeps its own signed
    // change (with its unit) and span.
    const differs = isStale || !(dropAll || sameAsBreakdown(l));
    const extra = differs
      ? `<span class="rp-diff n">${_numHost(view, {
        ref: _winRef(`release:${m.id}:${l.key}:change`, c.from, c.to), value: fmtSigned(c.abs),
        label: _winLabel(`${l.name} change`, c.from, c.to), asOf: c.to,
        we: c.from && c.to ? { from: c.from, to: c.to, series: `streams:${l.key}` } : null,
        cardId: releaseCardId(m.id, l.key, 'change'),
      })} <span class="rp-unit">${e(l.noun)}</span> <span class="rp-rate">${e(fmtCompare(c.from, c.to, { gapAfterDays: 10 }))}</span></span>` : '';
    return `<tr class="rp-lane${isStale ? ' rp-lane--stale' : ''}" data-dir="${dir}" data-verdict="${kind}" title="${e(`${l.name}: ${verdict}`)}">${name}<td class="rp-mark"><span class="rp-chip rp-chip--${kind}" aria-hidden="true">${label}</span>${extra}<span class="pp-vh">${e(verdict)}</span></td></tr>`;
  }).join('');
  const laneTip = tipSplit(dropAll ? 'Each service’s change is in the table above; this sets it against that service’s own usual week.' : 'Each service on its own capture days, set against its usual week.',
    'Each service set against its own usual week.');
  return panel({
    id: 'rp-lanes', title: 'Against a usual week',
    tip: laneTip.tip,
    foot: laneTip.line ? panelFoot(laneTip.line) : '',
    cls: 'rp-panel rp-panel--lanes',
    body: `<div class="rp-tw"><table class="rp-table rp-lanes">
        <caption class="pp-vh">Each service against its own usual week</caption>
        <tbody>${rows}</tbody>
      </table></div>`
      // release-18 insights (fix round 2): "Updated …" — the newest reading
      // among these services.
      + updatedLineHTML(newestLaneDay(lanes), { now: m.today || null, cls: 'rp-updated' }),
  });
}

// ── an album's tracks (Spotify only; each track opens its own page) ────────

// 1.9 Plan D Releases, Task 8: a sortable K12 table (Track, Gained, Total so
// far). The first cell holds the track's number and a real button that opens
// the track's own page (digest 5 row 54: a row action is not announced). A
// track with no reading is a gap, never 0, and sorts last both ways.
function _tracks(m) {
  const t = m.tracks;
  if (!Array.isArray(t)) return '';
  const combined = t.some((r) => r.combined);
  const mixed = combined && t.some((r) => !r.combined);
  const spanTxt = (sp) => (sp && sp.min != null ? (sp.min === sp.max ? `${sp.min} days` : `${sp.min}–${sp.max} days`) : '');
  const spanCounts = new Map();
  t.forEach((r) => { const k = spanTxt(r.week && r.week.span); if (k) spanCounts.set(k, (spanCounts.get(k) || 0) + 1); });
  const commonSpan = [...spanCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const spans = t.filter((r) => r.week && r.week.span && r.week.span.min != null).map((r) => r.week.span);
  const spanMin = spans.length ? Math.min(...spans.map((x) => x.min)) : null;
  const spanMax = spans.length ? Math.max(...spans.map((x) => x.max != null ? x.max : x.min)) : null;
  const spanHead = spanMin == null ? '' : ` over ${spanMin === spanMax ? `${spanMin} ${spanMin === 1 ? 'day' : 'days'}` : `${spanMin}–${spanMax} days`}`;
  const sort = releaseTableSort(m.id).tracks;
  const rows = sortTracks(t, sort).map((r) => {
    const w = r.week;
    const extra = `${spanTxt(w && w.span) && (!commonSpan || spanTxt(w.span) !== commonSpan[0]) ? `<span class="rp-rate"> · ${e(spanTxt(w.span))}</span>` : ''}${mixed && !r.combined ? '<span class="rp-rate"> · Spotify only</span>' : ''}`;
    const gained = w && w.abs != null
      ? { html: `<span class="n"${w.line ? ` title="${e(w.line)}"` : ''}>${w.approx ? `<span class="pp-vh">approximately </span>${APPROX_LEAD}` : ''}${e(fmtSigned(w.abs))}</span>${extra}` }
      : { html: `${kit.gapMark({ label: combined ? 'No gain measured' : 'No Spotify change measured this week' })}${extra}` };
    const a = r.allTime;
    const total = a && a.n != null
      ? { html: `<span class="n">${a.approx ? `<span class="pp-vh">approximately </span>${APPROX_LEAD}` : ''}${e(fmtCount(a.n))}</span>` }
      : { html: kit.gapMark({ label: combined ? 'No lifetime reading' : 'No Spotify reading' }) };
    return {
      id: String(r.id),
      cells: {
        trackNo: { html: `<span class="rp-tn n">${e(String(r.n))}</span><button type="button" class="rp-link rp-link--row" data-action="open-release" data-release-id="${e(r.id)}">${e(r.title)}</button>` },
        gained, total,
      },
    };
  });
  const withReading = t.filter((r) => r.allTime).length;
  const how = combined ? 'All services combined, each over its own capture days.' : 'Spotify streams, each track on its own capture days.';
  const chips = combined && withReading < t.length ? [{ value: `${withReading} of ${t.length} tracks have a reading` }] : [];
  return _kcard({
    id: 'rp-tracks', title: 'Tracks', chips, tip: how, cls: 'rp-panel--tracks',
    body: kit.table({
      id: 'rp-tracks-t', caption: { text: 'Tracks on this release', hidden: true },
      columns: [
        { key: 'trackNo', label: 'Track', sortable: true },
        { key: 'gained', label: combined ? `Gained${spanHead}` : 'This week', sortable: true, align: 'end' },
        { key: 'total', label: combined ? 'Total so far' : 'All time', sortable: true, align: 'end' },
      ],
      rows, sort, action: 'release-tracks-sort',
      empty: { line: 'No tracks on record for this release.' },
    }),
  });
}

// ── placements ──────────────────────────────────────────────────────────────

function _files(m, ctx) {
  const slot = filesCardSlot('release', m.id, ctx, { label: m.title });
  return slot ? `<section class="pa-panel rp-panel rp-panel--files">${slot}</section>` : '';
}

function _placements(m) {
  const p = m.placements;
  const open = '<button type="button" class="rp-link" data-action="music-subnav-select" data-value="pitching">Open Pitching</button>';
  const wrap = (body, extra = {}) => panel({ id: 'rp-pl', title: 'Placements', control: open, cls: 'rp-panel rp-panel--placements', body, ...extra });
  if (!p) return wrap('<p class="rp-quiet">No pitches recorded for this song.</p>');
  const chips = [
    { value: `${p.approvals} approval${p.approvals === 1 ? '' : 's'}` },
    { value: `${p.playlists} playlist${p.playlists === 1 ? '' : 's'}` },
    p.awaiting ? { value: `${p.awaiting} awaiting` } : null,
    p.declined ? { value: `${p.declined} declined` } : null,
  ].filter(Boolean);
  const rows = p.top.map((r) => {
    const dates = [r.pitched ? `pitched ${fmtDay(r.pitched)}` : 'pitch date not recorded', r.approvedBy ? `approved by ${fmtDay(r.approvedBy)}` : null].filter(Boolean).join(' · ');
    return `<li class="rp-pl">
        <div class="rp-pl__main"><span class="rp-pl__name">${e(r.playlist || 'Playlist name not recorded')}</span>
          <span class="rp-pl__meta">${e([r.curator, r.platform].filter(Boolean).join(' · '))}</span></div>
        <span class="rp-pl__dates n">${e(dates)}</span>
        <span class="rp-pl__f n">${r.followers != null ? `${e(fmtCount(r.followers))} followers` : '<span class="rp-dim">followers not shown</span>'}</span>
      </li>`;
  }).join('');
  const more = p.more ? `<p class="rp-quiet">${e(String(p.more))} more approval${p.more === 1 ? '' : 's'} in Pitching.</p>` : '';
  const plTip = tipSplit(rows ? 'Follower counts as the curator’s dashboard last showed them; not dated; never added up.' : '',
    'Follower counts as the curator’s dashboard showed them.');
  return wrap(`${rows ? `<ul class="rp-pls">${rows}</ul>` : '<p class="rp-quiet">No approvals yet.</p>'}${more}`, {
    chips,
    tip: plTip.tip,
    foot: plTip.line ? panelFoot(plTip.line) : '',
  });
}

// ── all time ────────────────────────────────────────────────────────────────

function _allTime(m, ctx, view) {
  const artist = ctx && ctx.artistName ? ctx.artistName : null;
  const lanes = m.lanes.filter((l) => l.allTime && l.allTime.n != null);
  if (!lanes.length) {
    return m.upcoming ? '' : panel({ id: 'rp-at', title: 'All time', cls: 'rp-panel rp-panel--alltime',
      body: '<p class="rp-quiet">No service has reported an all-time figure for this release yet.</p>' });
  }
  // The streams panel already prints each service's total and "data through";
  // this panel only earns its place for a service with something to flag
  // (a restated or reset count, a stale reading) or a total that differs.
  const bd = (m.combined && m.combined.rows) || [];
  const flagged = (l) => {
    const r = bd.find((x) => x.key === l.key);
    const stale = l.lastDay && daysOld(l.lastDay, m.today) > RELEASE_PAGE_RULES.STALE_DAYS;
    return !r || r.lifetime !== l.allTime.n || !!l.basisChange || !!stale;
  };
  const shown = bd.length ? lanes.filter(flagged) : lanes;
  if (!shown.length) return '';
  const rows = shown.map((l) => {
    const age = l.lastDay ? daysOld(l.lastDay, m.today) : null;
    const stale = age != null && age > RELEASE_PAGE_RULES.STALE_DAYS;
    const flags = [];
    if (l.basisChange && l.basisChange.reason === 'restated' && l.basisChange.previous != null) {
      flags.push(`<span class="rp-tag rp-tag--warn">revised ${e(fmtDay(l.basisChange.date))}: ${e(fmtCount(l.basisChange.previous))} → now ${e(fmtCount(l.allTime.n))}</span>`);
    } else if (l.basisChange && l.basisChange.reason === 'reset') {
      flags.push(`<span class="rp-tag">counter reset ${e(fmtDay(l.basisChange.date))}</span>`);
    }
    if (stale) flags.push(`<span class="rp-tag rp-tag--bad">stale · ${e(String(age))} days</span>`);
    return `<tr>
        <th scope="row" class="rp-svc">${sourceGlyph(l.key, { size: 'row', label: false })}<span>${e(l.name)}</span></th>
        <td class="rp-num">${_numHost(view, {
          ref: `release:${m.id}:${l.key}:alltime`, value: `${isRoundedService(l.key) ? APPROX_LEAD : ''}${fmtCount(l.allTime.n)}`,
          label: `${l.name} all time${isRoundedService(l.key) ? ', ≈ approximate (the service rounds its counts)' : ''}`, asOf: l.lastDay,
          html: passportNumber(_allTimePassport(l, m, artist), { size: 'row' }),
        })} <span class="rp-unit">${e(l.noun)}</span></td>
        <td class="rp-when n">${l.lastDay ? e(fmtDay(l.lastDay)) : ''}</td>
        <td class="rp-note">${flags.join(' ')}</td></tr>`;
  }).join('');
  const atTip = tipSplit('Each service’s own lifetime count, as of its newest reading. Services count different things (streams, plays) on different days; the total above counts each service’s newest reading.',
    'Each service’s own lifetime count, as of its newest reading.');
  return panel({
    id: 'rp-at', title: bd.length ? 'Readings to check' : 'All time', cls: 'rp-panel rp-panel--alltime',
    tip: atTip.tip,
    foot: atTip.line ? panelFoot(atTip.line) : '',
    body: `<div class="rp-tw"><table class="rp-table rp-alltime">
        <thead><tr><th scope="col">Service</th><th scope="col" class="rp-num">All time</th><th scope="col">As of</th><th scope="col">Notes</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`,
  });
}

function daysOld(day, today) {
  if (!day || !today) return null;
  const a = Date.parse(day + 'T00:00:00Z');
  const b = Date.parse(today + 'T00:00:00Z');
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000) : null;
}

// ── more (collapsed) ────────────────────────────────────────────────────────
// Where it's played and how listeners found it. Rendered only when opened
// (ctx.releaseDetail.moreOpen) so a closed disclosure costs nothing.
function _more(vm, ctx) {
  const open = !!(ctx && ctx.releaseDetail && ctx.releaseDetail.moreOpen);
  const body = open ? `<div class="rp-more__body">${renderReleaseGeoSection(vm, ctx)}${renderReleaseDiscoverySection(vm)}</div>` : '';
  return `<section class="pa-panel rp-panel rp-more">
      <button type="button" class="rp-more__toggle" data-action="release-more-toggle" aria-expanded="${open ? 'true' : 'false'}">
        ${icon(open ? 'chevron-down' : 'chevron-right', { size: 14 })}<span>Where it’s played and how listeners found it</span></button>
      ${body}
    </section>`;
}

/**
 * renderReleasePage(vm, ctx) → the release page HTML.
 * vm = ctx.releaseDetailPage; the Catalog report (ctx.discography.report)
 * supplies Spotify's own 7-day figure.
 */
export function renderReleasePage(vm, ctx = {}) {
  const disco = ctx && ctx.discography ? ctx.discography : null;
  const catalogRelease = disco && Array.isArray(disco.releases) ? disco.releases.find((r) => r && String(r.id) === String(vm && vm.id)) || null : null;
  const m = buildReleasePageModel(vm, { report: disco ? disco.report : null, today: disco ? disco.today : null, catalogRelease, syncPlatforms: disco ? disco.syncPlatforms || [] : [] });
  if (!m) return '';
  const view = { cards: collectSourceCards(releaseSourceEntries(m)), acc: ctx && ctx.activeArtistId ? ctx.activeArtistId : null };
  return `<article class="rp" data-release-id="${e(m.id)}" data-scroll-edge="hard">
      ${_header(m, vm, ctx)}
      ${_windowLine(m, ctx)}
      <div class="rp-body">
        <div class="rp-col rp-col--streams">${_platformAnswer(m, ctx, view)}</div>
        <div class="rp-col rp-col--week">${m.upcoming ? '' : _momentum(m, `<details class="rp-context"><summary>Spotify weekly figure and context</summary>${_answer(m, ctx)}</details>`, ctx)}</div>
        <div class="rp-col rp-col--lanes">${m.upcoming ? '' : _servicesCard(m, view)}${m.upcoming ? '' : _tracks(m)}${m.upcoming ? '' : _lanesTable(m, ctx, view)}${_files(m, ctx)}${_placements(m)}</div>
        <div class="rp-col rp-col--life">${m.upcoming ? '' : _allTime(m, ctx, view)}${m.upcoming ? '' : _more(vm, ctx)}</div>
      </div>
    </article>`;
}

export { serviceName };
