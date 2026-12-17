// screens/music/rail.js — the Music release rail (DESIGN-1.6 §5.4 "Rail").
// Rebuilt 2026-09-25 optimize-16 w2a1 (unit u24-catalog) on the Catalog
// report's numbers; see the block above renderMusicRail for the anatomy.
//
// PURE HTML-STRING RENDER. No DOM, no await, no window.api, no wall clock, no
// inline on* handler. Every interaction is a delegated `data-action`.
//
// PRESERVED DATASET MARKERS. `data-id` on every rail row (the release the row
// stands for) beside `data-release-id`, which the shared handlers
// (release/handlers.js's 'open-release', the compare pin) read product-wide.
import { escapeHtml, resolveArtworkUrl } from '../../lib.js';
import { coverSlot } from '../../cover-slots.js';
// optimize-16 U23: inert morph hooks (core/view-transitions.js names them only
// for the active card→detail pair).
import { vtName } from '../../core/view-transitions.js';
import { fmtCount, fmtDay, fmtSigned } from '../../lib/passport-format.js';
import { noData, sectionErrorState } from '../../components/absence.js';
import * as kit from '../../components/kit/index.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../components/popover-content.js';
import {
  SORTS, resolveSort, activePlatformFilter, platformFilterOptions, PLATFORM_FILTER_ALL,
} from './catalog/adapter.js';
import { serviceBar, serviceLogo, serviceSentence, barSegments } from '../../components/service-viz.js';
import { streamsFacts, factsFor, factsText, breakdownChips, compareRows } from './catalog/report-model.js';

// Artwork resolves through the SAME media-cache path the catalog rows use
// (lib.js's resolveArtworkUrl: data: URLs inline, http(s) covers only once the
// media:cover proxy has warmed them) and is then scheme-gated before it
// reaches an attribute, so a hostile payload URL cannot become a `javascript:`
// src. No cover resolves → the contract's "no art" placeholder, never a
// fabricated tile.
//
// POLISH ITER-1 · L06 / B205 (FR-P2 class). `no art` is the TERMINAL
// never-stored string, and it was being painted over every tile whose cover was
// merely still in flight: measured at route entry, all seven `.mrl-art` tiles
// printed it and six then resolved to real artwork ~3s later, so for those 3s
// the rail asserted a falsehood about six releases (DESIGN-STANDARD §10 — an
// in-flight state must never render as a terminal one, and vice versa).
//
// mediaCache carries the same THREE states the Content covers already
// distinguish (screens/content/posts.js, A145-COVERS): `'pending'`/absent (the
// proxy fetch is in flight, and an ABSENT entry is the first-paint case — the
// fetch has not been kicked off yet), `'error'` (the fetch ran and failed —
// TERMINAL, and never worded as loading), or a resolved URL. The three states
// render as: real artwork · a neutral placeholder with NO text · the typed
// `no art` plate carrying its own reason.
// 154-6 A1: `sa-cover:` joins the gate — it is the app's OWN read-only cover
// resource scheme (electron/cover-protocol.js), served from the local cache.
const SAFE_IMG_SCHEME = /^(data:image\/|file:|https?:|sa-cover:)/i;
const ART_NEVER_REASON = 'No cover image is stored for this release.';
const ART_FAILED_REASON = 'A cover image is on record for this release, but the local proxy could not fetch it. '
  + 'This is not the same as no cover having been stored.';
// 154-6 A1: a cover SLOT — one root element per branch, so a resolving cover
// repaints this tile instead of the whole app.
function _art(row, ctx) {
  const cache = (ctx && ctx.mediaCache) || {};
  const raw = typeof row.artworkUrl === 'string' ? row.artworkUrl : '';
  return coverSlot(raw, () => _artTile(row, cache), cache);
}
function _artTile(row, cacheArg) {
  const cache = cacheArg || {};
  const raw = typeof row.artworkUrl === 'string' ? row.artworkUrl : '';
  const resolved = resolveArtworkUrl(raw, cache);
  const vt = vtName('release', row.id, 'art', 'card');
  if (resolved && SAFE_IMG_SCHEME.test(resolved)) {
    return `<img class="mrl-art"${vt} src="${escapeHtml(resolved)}" alt="" loading="lazy">`;
  }
  // Nothing on record → the terminal never-stored plate. design-17 U2: it wears
  // the SAME monogram the cover grid draws for a release with no art (the title's
  // first two letters), with the reason on hover, so a release looks alike in both.
  const mono = escapeHtml(String(row.title || '').trim().slice(0, 2).toUpperCase() || '—');
  if (!raw) return `<span class="mrl-art mrl-art--none"${vt} title="${escapeHtml(ART_NEVER_REASON)}" aria-hidden="true">${mono}</span>`;
  const state = raw.startsWith('data:') ? 'error' : cache[raw];
  if (state === 'error') {
    return `<span class="mrl-art mrl-art--failed"${vt} title="${escapeHtml(ART_FAILED_REASON)}" aria-hidden="true">${mono}</span>`;
  }
  // In flight (pending, or not yet requested at first paint): a neutral tile
  // that claims nothing. No text — the only honest caption here is silence.
  return `<span class="mrl-art mrl-art--loading"${vt} aria-busy="true" title="Cover image is loading."></span>`;
}

// ── THE 1.6 RAIL, on the streams-gained numbers (numbers-17 U3, 2026-10-12) ──
// The figure on each row is the COMBINED streams gained (each service over its
// own window, summed), the second line the combined total, and the breakdown by
// service sits beneath (short names, always visible text). Spotify's own 7-day
// figure is no longer a column and ranks nothing; it is in the row's tooltip and
// accessible name as a labelled cross-check.
//
//   head   "Releases" and its ⓘ · Order (Gained, Total, Newest, A–Z; the
//          shared 'discography-set-sort', one K2 switch) · while one service
//          is shown, a "Spotify only" token whose remove clears the shared
//          'catalog-platform-filter' (1.9 Plan D Task 7). Rows sit in a
//          [data-list-keys] region: J/K move, Enter opens, Space peeks.
//   rows   title + "+3,210"; "Type · year" + "381,774 total"; the coverage line
//          ("across 5 services · over 7–9 days"); the breakdown chips.
//   after  a divider "No gain to show yet", then every release without a gain,
//          still a clickable row: its total, its reason, or the "in 49 days" pill.
registerPopKeys({
  'music:rail-week': () => popKicker('Streams gained')
    + popBody('Each service’s gain is its newest reading minus an earlier reading, measured over that service’s own window (usually 7 days, up to 15 for a service read less often). The figure combines those gains, and the window shown beside it is the range across services. In Gained view the bar under each release draws each service’s share of the gain; in Total view it draws each service’s share of the total. The logos below follow the same order. Hover a logo for its figure and window. A dimmed logo is a service left out of the figure.')
    + popMeta('The total combines each service’s lifetime count. Spotify’s own 7-day figure is only a cross-check, shown on hover, and is never counted in.'),
});

function _why(key, aria) {
  return `<button type="button" class="whyq" data-action="pop" data-pop="${escapeHtml(key)}" aria-label="${escapeHtml(aria)}">ⓘ</button>`;
}

// A202. The rail marks the release OPEN in the centre pane, never merely the
// one the screen last looked at: in catalog mode nothing is open.
function _paneSelectionId(ctx) {
  const section = (ctx && ctx.musicSection) || 'catalog';
  if (section === 'catalog') return null;
  return (ctx && ctx.currentReleaseId) || null;
}

const REASON = Object.freeze({
  none_on_day: 'no streaming reading yet',
  not_on_spotify: 'no streaming reading yet',
  no_own_figure: 'no streaming reading yet',
  not_loaded: 'not loaded',
});

// The facts for one rail row: the row's own (`streams`), else the loaded
// catalog's release of the same id, else the report row's.
function _factsMap(ctx) {
  const map = new Map();
  const d = ctx && ctx.discography;
  const visit = (r) => { if (r && r.id != null) map.set(String(r.id), r.streams !== undefined ? r.streams : streamsFacts(r)); };
  if (d && Array.isArray(d.releases)) d.releases.forEach(visit);
  if (d && d.report && Array.isArray(d.report.rows)) {
    for (const r of d.report.rows) if (r && r.streams && !map.get(String(r.id))) map.set(String(r.id), r.streams);
  }
  return map;
}

function _rowFacts(row, map, plat) {
  const base = row.streams !== undefined ? row.streams : (map.get(String(row.id)) || null);
  return factsFor(base, plat);
}

function _hasGain(f) { return !!(f && f.gain != null); }

// The visible window: "7–15 d" whenever the services' spans are not all the plain
// 7-day window (never hide a service's window). Empty when every span is 7 days.
function _spanText(f) {
  const r = f && _hasGain(f) && !f.everySpanIsWindow ? f.span : null;
  if (!r || r.min == null) return '';
  return r.min === r.max ? `${r.min} d` : `${r.min}–${r.max} d`;
}
function _spanHtml(f) {
  const s = _spanText(f);
  return s ? ` <span class="mrl-span n" title="Each service is measured over its own window">${escapeHtml(s)}</span>` : '';
}

function _crossCheck(f) {
  const o = f && f.spotifyOwn7d;
  if (!o || o.value == null) return '';
  return `Spotify’s own 7-day figure: ${fmtCount(o.value)}${o.day ? `, to ${fmtDay(o.day)}` : ''}. A cross-check only; not part of the streams gained.`;
}

function _figure(row, f, mode) {
  // Total mode: the right-hand figure IS the total; the gain moves to the meta line.
  const tt = mode === 'total' && f ? factsText(f) : null;
  if (tt && tt.lifetime != null) {
    return `<span class="mrl-fig n">${escapeHtml(tt.lifetime)}</span>`;
  }
  if (_hasGain(f)) {
    const x = _crossCheck(f);
    // The window belongs to THE GAIN, so it rides under the gain figure (never after
    // the lifetime total, which has no window). Total view keeps it on the "gained" tail.
    const sp = _spanText(f);
    const fig = `<span class="mrl-fig n"${x ? ` title="${escapeHtml(x)}"` : ''}>${escapeHtml(factsText(f).gain)}</span>`;
    return sp ? `<span class="mrl-figw">${fig}${_spanHtml(f)}</span>` : fig;
  }
  if (row.upcoming && row.upcoming.days != null) {
    const d = row.upcoming.days;
    return `<span class="mrl-pill">${escapeHtml(`in ${fmtCount(d)} ${d === 1 ? 'day' : 'days'}`)}</span>`;
  }
  const why = f ? factsText(f).noGainShort : (REASON[row.reason] || 'no streaming reading yet');
  return `<span class="mrl-fig mrl-fig--none"><span aria-hidden="true">—</span><span class="pp-vh">${escapeHtml(why)}</span></span>`;
}

// design-17 U2: ONE meta line per row — "Album · 5 tracks · 2024 · 381,774 total".
// The per-service chips and the coverage sentence are gone from the rail (the
// release page and the Streams list own them, and the chips only restated the
// +gain on the right); the full breakdown stays one hover away on the row.
function _l2(row, f, mode) {
  const t = f ? factsText(f) : null;
  const tip = t && t.lifetime != null
    ? ` title="${escapeHtml([`${t.lifetime} streams in total`, t.lifeServices, t.lifeTracks, t.lifeThrough].filter(Boolean).join(' · '))}"` : '';
  // The meta line carries whichever figure the right-hand side is not showing.
  const swapped = mode === 'total' && t && t.lifetime != null;
  const all = swapped
    ? (_hasGain(f) ? ` · <span class="mrl-all n">${escapeHtml(`${factsText(f).gain} gained`)}</span>${_spanHtml(f)}` : '')
    : (t && t.lifetime != null
      ? ` · <span class="mrl-all n"${tip}>${escapeHtml(`${t.lifetime} total`)}${t.lifeTracks ? `<span class="mrl-all-p"> ${escapeHtml(t.lifeTracks)}</span>` : ''}</span>`
      : ((f || row.upcoming) ? '' : ' · <span class="mrl-all mrl-all--none">no reading</span>'));
  return `<span class="mrl-l2"><span class="mrl-meta">${escapeHtml(row.line2)}${all}</span></span>`;
}

// Total view: each service's lifetime count, in bar order, with the reading date.
function _lifeLines(f) {
  return breakdownChips(f).filter((c) => c.lifetime != null).map((c) => `${c.label} ${c.rounded ? '≈ ' : ''}${fmtCount(c.lifetime)}${c.dataThrough ? ` ${c.scrapeDay ? 'read' : 'through'} ${fmtDay(c.dataThrough)}` : ''}`);
}

function _aria(row, f, mode) {
  const parts = [row.title];
  const t = factsText(f);
  if (t && mode === 'total' && t.lifetime != null) {
    parts.push(`${t.lifetime} streams in total${t.lifeServices ? ` ${t.lifeServices}` : ''}${t.lifeTracks ? ` ${t.lifeTracks}` : ''}${t.lifeThrough ? `, ${t.lifeThrough}` : ''}`);
    if (f.scope === 'all') { const l = _lifeLines(f); if (l.length) parts.push(`by service: ${l.join(', ')}`); }
    if (_hasGain(f)) parts.push(`${t.gain} gained${_spanText(f) ? ` over ${_spanText(f)}` : ''}`);
    else parts.push(t.noGain);
    const x = _crossCheck(f);
    if (x) parts.push(x);
  } else if (t) {
    if (_hasGain(f)) parts.push(f.scope === 'all' && f.gainLine ? f.gainLine : [t.gainStreams, t.span, t.rate].filter(Boolean).join(' '));
    else parts.push(t.noGain);
    if (f.scope === 'all') {
      const chips = breakdownChips(f);
      if (chips.length) parts.push(`by service: ${chips.map((c) => (c.included ? `${c.label} ${c.value} over ${c.span}` : `${c.label} ${c.reason}`)).join(', ')}`);
    }
    if (t.lifetime != null) parts.push(`${t.lifetime} streams in total${t.lifeServices ? ` ${t.lifeServices}` : ''}${t.lifeTracks ? ` ${t.lifeTracks}` : ''}${t.lifeThrough ? `, ${t.lifeThrough}` : ''}`);
    const x = _crossCheck(f);
    if (x) parts.push(x);
  } else if (row.upcoming && row.upcoming.days != null) parts.push(`out in ${row.upcoming.days} days`);
  parts.push(row.line2);
  return parts.join(', ');
}

// The row's hover text: the coverage sentence and every service's share.
function _rowTip(f, mode) {
  const t = f ? factsText(f) : null;
  if (!t) return '';
  if (mode === 'total' && t.lifetime != null) {
    const lines = [[`${t.lifetime} streams in total`, t.lifeServices, t.lifeTracks, t.lifeThrough].filter(Boolean).join(' · ')];
    if (f.scope === 'all') lines.push(..._lifeLines(f));
    if (_hasGain(f)) lines.push(`${t.gain} gained${_spanText(f) ? ` over ${_spanText(f)}` : ''}`);
    return lines.filter(Boolean).join('\n');
  }
  const lines = [];
  if (_hasGain(f)) lines.push([t.gainStreams, t.services, t.span, t.rate, t.tracks].filter(Boolean).join(' · '));
  else if (t.noGainShort) lines.push(t.noGainShort);
  if (f.scope === 'all') {
    for (const c of breakdownChips(f)) lines.push(c.included ? `${c.label} ${c.value} over ${c.span}` : `${c.label} ${c.reason || ''}`.trim());
  }
  return lines.filter(Boolean).join('\n');
}

// VISUAL-FIRST-17: the per-service breakdown is ONE slim stacked bar under the
// row (a segment per service in its paint colour, then a strip of logos only).
// The row is a <button>, so the bar carries no ⓘ (tip:false): the sentences ride
// in the row's title and aria-label. Any left-out or stale service keeps its
// dimmed logo in the legend (nothing is folded into "+N" while one is left out).
function _bar(f, mode) {
  if (!f || f.scope !== 'all' || !_hasGain(f)) return '';
  let chips = breakdownChips(f);
  if (!chips.length) return '';
  // Total view: the bar must agree with the total above it, so it draws each
  // service's share of the LIFETIME count, not of the gain.
  const total = mode === 'total';
  if (total) {
    // "Dim" means left out of THE figure shown: here only a service with no total.
    // A service whose gain is stale still counts in the total, so it is not dimmed
    // (state reset); its reading date stays in the title wherever it is on record.
    chips = chips.map((c) => ({
      ...c, gain: c.lifetime != null && c.lifetime > 0 ? c.lifetime : null,
      included: c.lifetime != null && c.lifetime > 0, span: '', reason: c.lifetime != null ? null : 'no total',
      state: 'current',
      title: `${c.label}: ${c.lifetime != null ? `${c.rounded ? '≈ ' : ''}${fmtCount(c.lifetime)} in total${c.dataThrough ? `, ${c.scrapeDay ? 'read' : 'through'} ${fmtDay(c.dataThrough)}` : ''}` : 'no total on record'}`,
    }));
    if (!chips.some((c) => c.included)) return '';
  }
  const html = serviceBar(chips, { label: total ? 'Total streams by service' : 'Streams gained by service', tip: false, legend: false });
  if (!html) return '';
  // Logos only under the bar: gaining services in bar order, then the rest. A left-out
  // or stale one is dimmed in place (never a "—" chip that wraps). Each logo's title
  // holds that service's own sentence; the numbers live in the row title and aria-label.
  const segKeys = barSegments(chips).map((s) => s.item);
  const ordered = [...segKeys, ...chips.filter((c) => !segKeys.includes(c))];
  const logos = ordered.map((c) => serviceLogo(c.platform, {
    size: 14, label: c.label, dim: c.included === false || c.state === 'stale', state: c.state, title: serviceSentence(c),
  })).join('');
  const n = chips.filter((c) => c.included !== false).length;
  const count = n < chips.length ? `<span class="mrl-bar-n n" aria-hidden="true">${n}/${chips.length}</span>` : '';
  return `<span class="mrl-bar">${html}<span class="mrl-bar-logos" aria-hidden="true">${logos}${count}</span></span>`;
}

function _row(row, f, ctx, mode) {
  const selId = _paneSelectionId(ctx);
  const selected = selId && String(selId) === String(row.id);
  const has = _hasGain(f);
  return `
    <button type="button" class="mrl-row${selected ? ' is-selected' : ''}${has ? '' : ' mrl-row--nofig'}"
      data-action="open-release" data-drill data-drill-mode="descend"
      data-release-id="${escapeHtml(row.id)}"
      data-id="${escapeHtml(row.id)}"
      data-row="${escapeHtml(row.id)}" data-peek-action="peek-open" data-peek-kind="release" data-peek-id="${escapeHtml(row.id)}"${selected ? ' aria-current="true"' : ''}${_rowTip(f, mode) ? ` title="${escapeHtml(_rowTip(f, mode))}"` : ''}
      aria-label="${escapeHtml(_aria(row, f, mode))}">
      ${_art(row, ctx)}
      <span class="mrl-main">
        <span class="mrl-l1"><span class="mrl-t"${vtName('release', row.id, 'title', 'card')}>${escapeHtml(row.title)}</span>${_figure(row, f, mode)}</span>
        ${_l2(row, f, mode)}
        ${_bar(f, mode)}
      </span>
    </button>`;
}

// Order: the combined streams gained, then the combined total, then title —
// the SAME comparator the Streams list uses (report-model compareRows).
function _sortRows(list, sort, facts, plat) {
  const cmp = compareRows(sort, plat);
  const shaped = (r) => ({ title: r.title, releaseDay: r.releaseDay, streams: facts.get(r.id) || null, id: r.id });
  return list.map((r) => ({ r, k: shaped(r) })).sort((a, b) => cmp(a.k, b.k)).map((x) => x.r);
}

// design-17 U2: the head is ONE anatomy. Row 1 is the title (with the ⓘ that
// explains the figures); row 2 the order. 1.9 Plan D Task 7 (ruling 6): the
// service select is gone (the hero's tokens are the one service filter); while
// a filter is on, one "Spotify only" token says so and clears it. The order is
// one K2 switch: Gained and Total choose which figure leads each row (the
// other moves to the meta line), Newest and A–Z only reorder.
function _head(vm, ctx, plat, releasesForFilter) {
  const sort = resolveSort(ctx.discographySort);
  const errored = vm.reportState === 'error';
  const label = plat !== PLATFORM_FILTER_ALL
    ? ((platformFilterOptions(releasesForFilter).find((o) => o.value === plat) || {}).label || plat) : null;
  const filterToken = label
    ? `<div class="mrl-head-filter">${kit.token({ label: `${label} only`, removeAction: 'catalog-platform-filter', dataAttrs: { value: PLATFORM_FILTER_ALL } })}</div>`
    : '';
  const order = errored
    ? kit.segmented({ action: 'discography-set-sort', ariaLabel: 'Order releases', size: 'sm', current: sort === 'newest' || sort === 'az' ? sort : null,
      options: SORTS.filter((s) => s.value === 'newest' || s.value === 'az') })
    : kit.segmented({ action: 'discography-set-sort', ariaLabel: 'Order releases', size: 'sm', current: SORTS.some((s) => s.value === sort) ? sort : null,
      options: [{ value: 'week', label: 'Gained' }, { value: 'total', label: 'Total' }, ...SORTS.filter((s) => s.value === 'newest' || s.value === 'az')] });
  return `
      <div class="mrl-head">
        <div class="mrl-head-top">
          <h2 class="mrl-head-t">Releases ${errored ? '' : _why('music:rail-week', 'What the rail figures are')}</h2>
        </div>
        <div class="mrl-head-ctl">${order}</div>
        ${filterToken}
        ${errored ? '<p class="mrl-cap">Streaming figures could not be read</p>' : ''}
      </div>`;
}

/**
 * renderMusicRail(vm, ctx) → the whole left pane, as a string.
 * `vm` is adapters/music-adapter.js's buildMusicRailVM output. A null vm is
 * not an empty rail: it renders the typed-absent block naming what is missing.
 */
export function renderMusicRail(vm, ctx = {}) {
  // LIVE-QA RE-CHECK (Wave 2): a refused catalog read belongs here, first.
  if (ctx.discographyError) {
    return `
      <div class="mrl">
        <div class="mrl-head"><div class="mrl-head-top"><h2 class="mrl-head-t">Releases</h2></div></div>
        <div class="mrl-rows">${sectionErrorState({
    statement: 'The catalog could not be read.',
    explanation: 'The releases read was refused, so nothing is listed here: this is a failed read, not an '
      + 'artist with no releases. The releases, figures and dates are unchanged on disk.',
    action: { label: 'Retry the catalog read', dataAction: 'music-catalog-retry' },
  })}</div>
      </div>`;
  }
  if (!vm) {
    return `
      <div class="mrl">
        <div class="mrl-head"><div class="mrl-head-top"><h2 class="mrl-head-t">Releases</h2></div></div>
        <div class="mrl-rows">${noData('No catalog loaded', 'The release list has not returned for this artist yet. Nothing is listed in its place.')}</div>
      </div>`;
  }
  const all = Array.isArray(vm.all) ? vm.all : [...(vm.rows || []), ...(vm.empty || [])];
  const sort = resolveSort(ctx.discographySort);
  const facts = new Map();
  const fmap = _factsMap(ctx);
  const releasesForFilter = (ctx.discography && Array.isArray(ctx.discography.releases)) ? ctx.discography.releases
    : all.map((r) => ({ id: r.id, streams: r.streams !== undefined ? r.streams : (fmap.get(String(r.id)) || null) }));
  const plat = activePlatformFilter(releasesForFilter);
  const scoped = plat !== PLATFORM_FILTER_ALL ? plat : null;
  const mode = sort === 'total' ? 'total' : 'week';
  for (const r of all) {
    const f0 = _rowFacts(r, fmap, scoped);
    // An unreleased item is not a measured zero: no figure, the "in N days" pill instead.
    const unread = r.upcoming && r.upcoming.days != null && !(f0 && ((f0.gain || 0) > 0 || (f0.lifetime || 0) > 0));
    facts.set(r.id, unread ? null : f0);
  }
  // Only the gain sort splits "has a gain" from "no gain to show yet". Every
  // other sort (Total streams, Newest, A to Z) is ONE list in the order its
  // name says: a release with a big total but no gain stays where its total puts it.
  let rows;
  if (sort === 'week') {
    const gained = _sortRows(all.filter((r) => _hasGain(facts.get(r.id))), sort, facts, scoped);
    // Below the divider: upcoming first (soonest), then the rest in the sort.
    const rest = all.filter((r) => !_hasGain(facts.get(r.id)));
    const upcoming = rest.filter((r) => r.upcoming).sort((a, b) => (a.upcoming.days ?? 0) - (b.upcoming.days ?? 0));
    const others = _sortRows(rest.filter((r) => !r.upcoming), sort, facts, scoped);
    const divider = (gained.length && rest.length)
      ? `<div class="mrl-div" role="presentation"><span><span aria-hidden="true">— </span>${escapeHtml('no gain to show yet')}</span></div>`
      : '';
    rows = gained.map((r) => _row(r, facts.get(r.id), ctx, mode)).join('') + divider
      + [...upcoming, ...others].map((r) => _row(r, facts.get(r.id), ctx, mode)).join('');
  } else {
    rows = _sortRows(all, sort, facts, scoped).map((r) => _row(r, facts.get(r.id), ctx, mode)).join('');
  }
  return `
    <div class="mrl" data-sort="${escapeHtml(sort)}">
      ${_head(vm, ctx, plat, releasesForFilter)}
      <div class="mrl-rows" id="music-rail-rows" data-list-keys data-scroll-preserve="music-rail" tabindex="0" role="region" aria-label="Releases">
        ${rows || kit.emptyState({ line: 'No releases yet.' })}
      </div>
    </div>`;
}
