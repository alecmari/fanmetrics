// screens/music/catalog/view.js — the CATALOG REPORT, Music's landing
// (DESIGN-1.6 §5.4 "Catalog report", §1.5 "Catalog landing", §4, §6, §7).
// optimize-16 w2a1, unit u24-catalog, 2026-09-25. Rewritten from the
// pre-1.6 hero + Overview + Source mix + Releases table page.
//
// THE PAGE, top to bottom
//   Head      "Releases" (display serif, the sidebar's name), one compact
//             subtitle (artist · releases · week window · "Data through
//             Sep 19–21" with each service's date behind ⓘ); Releases |
//             Streams (Releases = the cover grid, the default); the 1.5/2.8 doors (Pin to
//             Today, Present) when they are registered; Import (writer only).
//   Cards     Streams this week (the rows ARE the release list: a row opens
//             the release, and the release page brings the rail back) ·
//             Up next (the nearest upcoming release) · Last 8 captures (the
//             heat table) · Needs attention (captures, revisions, and the
//             single steps that moved more than usual).
//   Layout    container queries on the report itself (`.catr`, the pane):
//             < 1500 one column in reading order; ≥ 1500 "Streams | Up next"
//             then "Heat | Attention"; ≥ 2200 "Streams | Up next | Attention"
//             then the heat table across the full width with 12 intervals.
//   Edge      data-scroll-edge="hard" (§2.5 names the catalog report).
//   Rail      collapsed by default here — the stylesheet hides `.mus-rail`
//             while `.catr[data-rail="collapsed"]` is on the page
//             (20-music.css); opening a release removes the report and the
//             rail returns.
//
// WHY NO RECOMPOSE MARKER. screens/music/view.js slices this output at
// `data-recompose="catalog-releases"` and swaps in the momentum cards. The
// report owns its whole body now (the rows ARE the list), so the marker is
// gone and that caller returns this HTML verbatim (its own `!catalogHtml`
// branch). Table mode is rendered HERE, inside the same frame.
//
// Renderer law: pure HTML string, escapeHtml on every interpolation,
// delegated data-action only, no DOM, no fetch, no Node.
import { escapeHtml, resolveArtworkUrl, sentenceCap } from '../../../lib.js';
import { fmtCount, fmtSigned, fmtDay, fmtWindow, daysApart } from '../../../lib/passport-format.js';
import { trackLag, APPROX_LEAD, isRoundedService } from '../../../adapters/_shared/platform-registry.js';
import { coverSlot } from '../../../cover-slots.js';
import { vtName } from '../../../core/view-transitions.js';
import { icon } from '../../../icons.js';
import { infoTip } from '../../../components/figure-kit.js';
import { serviceBar, coverageRow, freshDot } from '../../../components/service-viz.js';
import { pageHead, panel } from '../../../components/page-anatomy.js';
import { select, segmented } from '../../../components/controls.js';
import { passportNumber, sectionHead } from '../../../components/passport.js';
import { sectionErrorState, routeAbsence, neverConfiguredState, quietZeroState } from '../../../components/absence.js';
import { renderHeatTable, heatLegend } from '../../../components/heat-table.js';
import { writerOnly } from '../../../state/collect-role.js';
import { platformName } from '../../../adapters/_shared/passport.js';
import { sourceLabel } from '../../../lib/source-labels.js';
import { renderCatalogCompact, usualWeekAttrs } from '../catalog-compact.js';
import { releaseDeepLinkHref } from '../../../core/drill-stack.js';
import {
  SORTS, DEFAULT_SORT, resolveSort, formatSort, defaultSortDir, sortReleases, activePlatformFilter,
  PLATFORM_FILTER_ALL, setCatalogPlatformFilter, foldCatalog, versionsInfo,
  catalogStreamsSort, sortStreamRows,
} from './adapter.js';
import { versionsOpen, toggleVersionsOpen, versionKind, foldedCount } from '../../../adapters/music-versions.js';
import {
  CATALOG_RULES, noGainShort, noGainLong, streamsFacts, factsFor, factsText, breakdownChips, catalogStreams, compareRows, availablePlatforms,
} from './report-model.js';
import { gainPassport, lifetimePassport } from './passports.js';
import { pinsForArtist } from '../../../adapters/pins-adapter.js';
import { releaseWindowBlock } from '../../../components/release-window.js';
// 1.9 Plan D Releases Task 3: every number here carries the number menu. The
// figures on this screen are combined or catalog-wide (no single source), or
// sit inside a link card or a row button: none of them draws a source trigger.
import { numAttrs } from '../../../components/number-menu.js';
import { catalogWindow, tipSplit, windowWords } from '../source-cards.js';
import { releaseGainAttrs, releaseTotalAttrs } from './release-num.js';
import * as kit from '../../../components/kit/index.js';

const e = escapeHtml;

// ── the owner-object doors (units 1.5 and 2.8) ──────────────────────────────
// TODO(1.5) Pin to Today, TODO(1.5) Release window, TODO(2.5) Pitch first,
// TODO(2.8) Present. The doors belong to other units that have not landed in
// this wave; each renders NOTHING until the integrator registers it, so no dead
// button ever ships. registerCatalogDoors({ pin, present, releaseWindow,
// pitchFirst }) — each a function returning trusted component HTML:
//   pin({ target: 'today', subject: 'catalog-report', artistId, label })
//   present({ preset: 'weekly', artistId })
//   releaseWindow({ releaseId })        → the checklist line + its action
//   pitchFirst({ releaseId, limit: 4 }) → the canonical Pitch-next rows
// w2a1i (2026-09-25): unit 1.5's pins and release-window objects are
// committed, so those two doors are wired here by default; Present (2.8) and
// Pitch first (2.5) still render nothing until registered.
export { setCatalogPlatformFilter };

// The service filter's delegated action. Registered by screens/music/catalog/
// handlers.js (`...catalogFilterActions`). A pure render-only flip: remembered
// per Mac (adapter.js setCatalogPlatformFilter), then the shared re-render.
export const catalogFilterActions = {
  'catalog-platform-filter': (target, ctx, eventType) => {
    if (eventType && eventType !== 'change' && eventType !== 'click') return;
    const v = target && (target.value != null && target.value !== '' ? target.value : (target.dataset ? target.dataset.value : null));
    if (!v) return;
    if (setCatalogPlatformFilter(v) == null) return;
    if (typeof ctx._render === 'function') ctx._render();
    else if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },
};
// Task 6: a version disclosure opens or closes the versions listed under
// their original (display only, per session; adapters/music-versions.js).
export const catalogVersionActions = {
  'catalog-versions-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    toggleVersionsOpen(id);
    if (typeof ctx._render === 'function') ctx._render();
    else if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },
};

/**
 * versionsDisclosure(original, versions, sort, plat, cls) -> the quiet kit
 * button that opens an original's versions (aria-expanded), or ''.
 */
export function versionsDisclosure(original, versions, sort, plat, cls = '') {
  if (!original || !Array.isArray(versions) || !versions.length) return '';
  const open = versionsOpen(original.id);
  const info = versionsInfo(versions, sort, plat, original.title);
  // data-id (a key core/scroll-keeper.js lists) tells the disclosures apart,
  // so focus comes back to this one after the re-render (R3 review I1).
  const html = kit.button({
    label: info.label, kind: 'quiet', size: 'sm', action: 'catalog-versions-toggle',
    dataAttrs: { id: String(original.id) },
    ariaLabel: info.aria,
  });
  return html.replace(/^<button type="button" class="([^"]*)"/, `<button type="button" class="$1${cls ? ` ${cls}` : ''}" aria-expanded="${open ? 'true' : 'false'}"`);
}

/** The quiet line under a version: version of “Home” (the original's title as stored). */
export function versionOfLine(original, cls) {
  return `<span class="${cls}">version of “${e(original && original.title ? original.title : 'Untitled release')}”</span>`;
}

export const CATALOG_PIN_REF = 'music:catalog';
export function catalogPinned(artistId) {
  if (!artistId) return null;
  try {
    return pinsForArtist(artistId).find((p) => p && p.kind === 'screen' && p.ref === CATALOG_PIN_REF) || null;
  } catch (_) { return null; }
}
function _pinDoor({ artistId }) {
  if (!artistId) return '';
  const on = !!catalogPinned(artistId);
  return `<button type="button" class="btn sm ghost catr-pin" data-action="catalog-pin-today" aria-pressed="${on ? 'true' : 'false'}">${e(on ? 'Pinned to Today' : 'Pin to Today')}</button>`;
}
function _releaseWindowDoor({ releaseId, ctx }) {
  return ctx && releaseId ? releaseWindowBlock(ctx, releaseId) : '';
}
const _doors = { pin: _pinDoor, present: null, releaseWindow: _releaseWindowDoor, pitchFirst: null };
export function registerCatalogDoors(d = {}) {
  for (const k of Object.keys(_doors)) if (typeof d[k] === 'function') _doors[k] = d[k];
}
function _door(name, args) {
  const fn = _doors[name];
  if (typeof fn !== 'function') return '';
  try { return String(fn(args) || ''); } catch (_) { return ''; }
}

// ── small pieces ────────────────────────────────────────────────────────────

function _day(d) { return d ? fmtDay(d) : ''; }
// A sentence's first letter in capitals (the rest as written).
// The sentence start from lib.js sentenceCap (no display uppercasing here).
function _cap(x) { return sentenceCap(x || ''); }

// Marks come from the one icon set (1.9 Plan D Task 12), aria-hidden; the
// words travel beside them. A to-do has no mark: its words say it.
export const CATALOG_GLYPHS = Object.freeze({
  done: icon('check'),
  todo: '',
  capture: icon('refresh'),
  revision: icon('pencil'),
  up: icon('trending-up'),
  down: icon('trending-down'),
});
const GLYPH = CATALOG_GLYPHS;

function _serviceName(key) {
  const k = String(key || '').toLowerCase().replace(/_\d+$/, '');
  const apple = sourceLabel(k);
  if (apple) return apple;
  if (k === 'youtubemusic' || k === 'youtube') return 'YouTube Music';
  if (k === 'amazon') return 'Amazon Music';
  return platformName(k) || k;
}

// ── Table mode: cover Grid (default) | List ─────────────────────────────────
// 2026-09-27 optimize-16: the Releases catalog's browsing view defaults to a
// cover grid (cover, title, one honest status line), with List as the dense
// row alternative (catalog-compact.js, unchanged). The choice is a per-Mac
// convenience, remembered in localStorage — never state that needs a reload.
export const CATALOG_RELEASES_VIEW_KEY = 'sa_catalog_releases_view';
export function catalogReleasesViewMode() {
  try {
    const v = globalThis.localStorage && globalThis.localStorage.getItem(CATALOG_RELEASES_VIEW_KEY);
    return v === 'list' ? 'list' : 'grid';
  } catch (_) { return 'grid'; }
}
export function setCatalogReleasesViewMode(v) {
  try { if (globalThis.localStorage) globalThis.localStorage.setItem(CATALOG_RELEASES_VIEW_KEY, v === 'list' ? 'list' : 'grid'); } catch (_) { /* not remembered */ }
}

// The grid's cover tile — same coverSlot/resolveArtworkUrl mechanics as the
// release page's _coverTile (release/page.js) and the list row's _mark
// (catalog-compact.js), sized for a grid card. Missing cover → a tasteful
// monogram tile (the release title's first two letters), never a blank box.
// Exported as `gridCoverHTML` so other surfaces that need a release cover —
// e.g. the Today "Release" widget — call this one helper instead of copying
// the monogram fallback.
// `opts.vt` (default true): pass `false` from a caller that may render this
// SAME release's cover a second time elsewhere on screen at once (2026-09-27
// optimize-16 sidebar-zones' "Up next" row, beside the sidebar, while the
// Releases grid's own card for the same release can be on screen too) — two
// live nodes sharing one view-transition name is a collision the grid itself
// never risks (only one grid mounts at a time), so a second caller opts out.
export function gridCoverHTML(r, mediaCache, opts = {}) {
  const raw = typeof r.artworkUrl === 'string' ? r.artworkUrl : '';
  const wantVt = opts.vt !== false;
  return coverSlot(raw, () => {
    const url = resolveArtworkUrl(raw, mediaCache || {});
    const vt = wantVt ? vtName('release', r.id, 'art', 'grid') : '';
    if (url && /^(data:image\/|file:|https?:|sa-cover:)/i.test(url)) {
      return `<img class="catgr-cover"${vt} src="${e(url)}" alt="" loading="lazy">`;
    }
    const mono = String(r.title || '').trim().slice(0, 2).toUpperCase() || '—';
    return `<span class="catgr-cover catgr-cover--mono"${vt} aria-hidden="true">${e(mono)}</span>`;
  }, mediaCache || {});
}
// Task 5: the grid card's cover is the kit's K15 tile (decorative: the card's
// link names the release). The view-transition name rides on its wrapper.
function _gridCover(r, mediaCache) {
  const raw = typeof r.artworkUrl === 'string' ? r.artworkUrl : '';
  return coverSlot(raw, () => {
    const url = resolveArtworkUrl(raw, mediaCache || {});
    return `<span class="catgr-cover-k"${vtName('release', r.id, 'art', 'grid')}>${kit.coverTile({ title: r.title || '', artworkUrl: url || '' }, { size: 'lg' })}</span>`;
  }, mediaCache || {});
}

// ── the number menu on a release's figures (Task 3) ─────────────────────────
// One module since Task 7 (the List, Streams and Peek tables use it too).
const _gainAttrs = releaseGainAttrs;
const _totalAttrs = releaseTotalAttrs;

// ── the headline figures (numbers-17 U3, owner ruling 2026-10-12) ───────────
// A release's headline is the COMBINED streams gained (each service over its own
// window, summed) and the COMBINED total, with the per-service breakdown always
// beside them. Spotify's own 7-day figure is a labelled cross-check (a tooltip
// and the accessible name), never the primary number and never ranked.

function _factsOf(r, row) {
  if (r && r.streams !== undefined) return r.streams;
  if (row && row.streams !== undefined) return row.streams;
  return streamsFacts(r);
}

/** Spotify's own 7-day figure as a labelled cross-check sentence ('' when absent). */
export function crossCheckText(f) {
  const o = f && f.spotifyOwn7d;
  if (!o || o.value == null) return '';
  return `Spotify’s own 7-day figure: ${fmtCount(o.value)}${o.day ? `, to ${_day(o.day)}` : ''}. A cross-check only; it is not part of the streams gained.`;
}

/**
 * The card's hero: "+3,210 streams gained". VISUAL-FIRST-17: the services / span /
 * rate clauses are no longer a visible sub-line (the stacked bar shows the
 * services, the card's aria-label and this figure's title carry the sentence).
 * Only a PARTIAL track reading ("2 of 3 tracks") stays visible: it qualifies the
 * number itself.
 */
function _gainFigure(f, attrs = '', { grid = false, ring = null } = {}) {
  const t = factsText(f);
  if (!t) return '';
  if (f.gain != null) {
    // Task 5: on a grid card the tracks-reported ring says the count, so the
    // "2 of 3 tracks" sub-line is drawn only when the gain covers a different
    // count than the ring shows (it qualifies the number itself).
    const gt = f.gainTracks;
    const ringSaysIt = grid && ring && ring.n != null && gt && gt.min === gt.max && gt.min === Number(ring.n) && gt.of === Number(ring.of);
    return `<span class="gx-gain"><span class="gx-gain-n n${grid ? ' catgr-raise' : ''}"${attrs}>${e(t.gain)}</span><span class="gx-gain-u">${f.gain < 0 ? 'streams, a drop' : 'streams gained'}</span></span>`
      + (t.tracks && !ringSaysIt ? `<span class="gx-sub">${_segs([t.tracks])}</span>` : '');
  }
  if (grid) {
    return `<span class="gx-gain gx-gain--none">${kit.gapMark()}<span class="gx-gain-u">no gain yet</span></span>`
      + `<span class="gx-sub">${e(t.noGainShort)}</span>`;
  }
  return `<span class="gx-gain gx-gain--none"><span class="gx-gain-n" aria-hidden="true">—</span><span class="gx-gain-u">no gain yet</span></span>`
    + `<span class="gx-sub">${e(t.noGainShort)}</span>`;
}

/** The hover sentence behind a card's gain figure: services, span, rate, cross-check. */
function _gainTitle(f) {
  const t = factsText(f);
  if (!t || f.gain == null) return crossCheckText(f);
  const line = [t.gainStreams, t.services, t.span, t.rate].filter(Boolean).join(' · ');
  return [line, crossCheckText(f)].filter(Boolean).join('. ');
}

/**
 * A card's per-service breakdown: ONE stacked bar + logo/number legend. No ⓘ
 * (a button may not nest inside the card's <a>); every service, its window and
 * every left-out reason ride in the card's aria-label (_factsAria).
 */
function _cardBar(f) {
  if (!f || f.scope !== 'all') return '';
  const chips = breakdownChips(f);
  if (!chips.length) return '';
  return serviceBar(chips, { tip: false, label: 'Streams gained by service', topPairs: 2 });
}

/** The card's total: one quiet "≈ 89,866 total"; coverage clauses in the title (and a mark when partial). */
function _cardTotal(f, attrs = '', { grid = false } = {}) {
  const t = factsText(f);
  if (!t || t.lifetime == null) return '';
  const complete = f.lifeServices && f.lifeServices.n === f.lifeServices.of;
  const caveats = [complete ? '' : t.lifeServices, t.lifeTracks].filter(Boolean);
  const rest = [t.lifeServices, t.lifeTracks, t.lifeThrough].filter(Boolean).join(' · ');
  // Task 5: a grid card carries no hover sentence; the card's link names the
  // coverage clauses (its aria-label) and the mark stays as a mark.
  if (grid) {
    const mark = caveats.length ? freshDot('behind', {}) : '';
    return `<span class="gx-total gx-total--quiet"><span class="n catgr-raise"${attrs}>${e(t.lifetime)}</span> total${mark}</span>`;
  }
  const mark = caveats.length ? freshDot('behind', { title: `${t.lifetime} in total · ${caveats.join(' · ')}` }) : '';
  return `<span class="gx-total gx-total--quiet"${rest ? ` title="${e(`${t.lifetime} in total · ${rest}`)}"` : ''}><span class="n"${attrs}>${e(t.lifetime)}</span> total${mark}</span>`;
}

/**
 * The tracks-reported ring (K9, 18 px): drawn only when the count is known and
 * not empty (Review focus 2). Partial: the ring plus a visible mono "11/12"
 * (aria-hidden; the ring's label speaks). Complete: the full ring alone.
 */
function _tracksRing(cov, f = null) {
  // A count never read is a gap, never 0 (Number(null) is 0): no ring.
  if (!cov || cov.n == null || cov.of == null || !Number.isFinite(Number(cov.of)) || !Number.isFinite(Number(cov.n)) || Number(cov.of) <= 0) return '';
  const n = Number(cov.n); const of = Number(cov.of);
  // Nothing read on the release at all: the status line says so; no empty ring.
  if (n === 0 && (!f || f.lifetime == null)) return '';
  const label = `${fmtCount(n)} of ${fmtCount(of)} ${of === 1 ? 'track' : 'tracks'} reported`;
  // A complete count draws a filled disc: a full stroke alone reads as an empty circle.
  return `<span class="catgr-ring${n >= of ? ' catgr-ring--full' : ''}">${kit.progressRing({ value: n, total: of, size: 18, label })}`
    + `${n < of ? `<span class="catgr-ringn" aria-hidden="true">${e(`${n}/${of}`)}</span>` : ''}</span>`;
}

/** Facts joined with " · ", each kept whole: a long line breaks between them, never inside one. */
function _segs(list) {
  const l = list.filter(Boolean);
  return l.map((x, i) => `<span class="gx-seg">${e(x)}${i < l.length - 1 ? ' ·' : ''}</span>`).join(' ');
}

/** The accessible sentence for one set of facts (gain, breakdown, total, cross-check). */
function _factsAria(f) {
  const t = factsText(f);
  if (!t) return '';
  const parts = [];
  if (f.gain != null) parts.push(f.scope === 'all' && f.gainLine ? f.gainLine : [t.gainStreams, t.span, t.rate].filter(Boolean).join(' '));
  else parts.push(t.noGain);
  if (f.scope === 'all') {
    const chips = breakdownChips(f);
    if (chips.length) parts.push(`By service: ${chips.map((c) => (c.included ? `${c.label} ${c.value} over ${c.span}` : `${c.label} ${c.reason}`)).join(', ')}`);
    if (t.notIncluded) parts.push(t.notIncluded);
  }
  if (f.gain != null && t.tracks && !String(parts[0] || '').includes(t.tracks)) parts.push(t.tracks);
  if (t.lifetime != null) parts.push(`${t.lifetime} streams in total${t.lifeServices ? ` ${t.lifeServices}` : ''}${t.lifeTracks ? `, ${t.lifeTracks}` : ''}${t.lifeThrough ? `, ${t.lifeThrough}` : ''}`);
  const x = crossCheckText(f);
  if (x) parts.push(x);
  return parts.join('. ');
}

// One plain-text status line per release, from the same facts (aria and tests):
// "+3,210 streams across 5 services, over 7–9 days · 381,774 in total".
function _gridStatusLine(r, report, plat = null) {
  const row = report && Array.isArray(report.rows) ? report.rows.find((x) => x.id === String(r.id)) : null;
  if (row && row.upcoming) {
    const u = Array.isArray(report.upcoming) ? report.upcoming.find((x) => x.id === String(r.id)) : null;
    if (u && u.daysTo != null) return `out in ${fmtCount(u.daysTo)} day${u.daysTo === 1 ? '' : 's'}`;
    return 'upcoming';
  }
  const f = factsFor(_factsOf(r, row), plat);
  const t = factsText(f);
  if (!t) return '';
  const gain = f.gain != null ? (f.scope === 'all' && f.gainLine ? f.gainLine : [t.gainStreams, t.span, t.rate].filter(Boolean).join(' ')) : t.noGain;
  return [gain, t.lifetime != null ? `${t.lifetime} in total` : ''].filter(Boolean).join(' · ');
}

function _gridCard(r, ctx, report, rowMap, plat, ver = null) {
  const row = rowMap.get(String(r.id)) || null;
  const f = factsFor(_factsOf(r, row), plat);
  const meta = r.isGroup ? r.meta : (r.meta && r.meta !== '—' ? r.meta : '');
  const title = r.title || 'Untitled release';
  let figures;
  let aria = `Open ${title}`;
  if (ver && ver.of) aria = `${aria}, a version of ${ver.of.title || 'Untitled release'}`;
  if (row && row.upcoming) {
    figures = `<span class="catgr-status">${e(_gridStatusLine(r, report, plat))}</span>`;
  } else if (f && (f.gain != null || f.lifetime != null)) {
    figures = `<span class="gx-fig">${_gainFigure(f, _gainAttrs(r.id, f, ctx, r.title), { grid: true, ring: r.tracksCoverage })}</span>${_cardBar(f)}${_cardTotal(f, _totalAttrs(r.id, f, ctx, r.title), { grid: true })}`;
    aria = `${aria}. ${_factsAria(f)}`;
  } else {
    // The meta is already the status line above; only say something new here.
    figures = meta ? '' : '<span class="catgr-status catgr-status--none">No streaming reading yet</span>';
  }
  // Task 5 (design review S3, S4, C2): the card is a list row with Peek
  // attributes; the title is its one real link and stretches over the card
  // (catgr-open ::after); number hosts sit above it (catgr-raise).
  const id = e(r.id);
  return `
    <div class="catgr-card" role="listitem" data-row data-peek-action="peek-open" data-peek-kind="release" data-peek-id="${id}">
      ${_gridCover(r, ctx.mediaCache)}
      ${ver && ver.of ? `<span class="catgr-ver">${kit.token({ label: versionKind(r.title) || 'Version' })}${versionOfLine(ver.of, 'catgr-verof')}</span>` : ''}
      <a class="catgr-open" ${_openAttrs(r.id)} href="${e(releaseDeepLinkHref(r.id))}" aria-label="${e(aria)}"><span class="catgr-title catgr-clamp2"${vtName('release', r.id, 'title', 'grid')}>${e(title)}</span></a>
      ${meta ? `<span class="catgr-status">${e(meta)}</span>` : ''}
      ${ver && ver.disclosure ? ver.disclosure : ''}
      ${figures}
      ${_tracksRing(r.tracksCoverage, f)}
    </div>`;
}

function _gridBody(releases, ctx, report, plat = PLATFORM_FILTER_ALL, sort = null, entries = null) {
  const scoped = plat && plat !== PLATFORM_FILTER_ALL ? plat : null;
  if (!releases.length) {
    return scoped
      ? kit.emptyState({ line: 'No release on this service this week.', action: { label: 'All services', action: 'catalog-platform-filter', dataAttrs: { value: PLATFORM_FILTER_ALL } } })
      : kit.emptyState({ line: 'No releases yet.' });
  }
  const rowMap = new Map((report && report.ok && Array.isArray(report.rows) ? report.rows : []).map((x) => [x.id, x]));
  // Task 6: a version sits under its original (display only); opened, its
  // cards follow the original in the same row flow and list-keys region.
  const folded = Array.isArray(entries) ? entries : releases.map((r) => ({ release: r, versions: [] }));
  const cards = folded.map(({ release: r, versions }) => {
    const disclosure = versionsDisclosure(r, versions, sort, scoped, 'catgr-raise catgr-vers');
    const head = _gridCard(r, ctx, report, rowMap, scoped, disclosure ? { disclosure } : null);
    if (!disclosure || !versionsOpen(r.id)) return head;
    return head + versions.map((v) => _gridCard(v, ctx, report, rowMap, scoped, { of: r })).join('');
  }).join('');
  return `<div class="catgr" data-list-keys role="list">${cards}</div>`;
}

/**
 * A rounded (≈) figure's passport never says "exact": its precision is simply not
 * a recorded one, so the accessible name reads "precision not recorded" next to
 * "approximately" instead of contradicting it.
 */
function _honest(p, approx) {
  if (!p || !approx) return p;
  const ex = p.exact || {};
  const keep = ex.mark === 'partial' || ex.mark === 'standin';
  return { ...p, exact: { ...ex, mark: keep ? ex.mark : null, precisionRecorded: false } };
}

// ── catalog totals: "this is how many streams we got", then the breakdown ───
function _totalsBlock(cs, artist, { panel = false, window = null, accountId = null, services = null, current = null } = {}) {
  if (!cs) return '';
  const t = factsText({ ...cs, gainReason: null, excluded: [], gainTracks: null, lifeTracks: null });
  const gp = _honest(gainPassport(cs, { artist, handle: 'whole catalog' }), t.approxGain);
  const lp = _honest(lifetimePassport(cs, { artist, handle: 'whole catalog' }), t.approxLife);
  const scoped = cs.scope !== 'all';
  const label = scoped ? (cs.byService[0] ? cs.byService[0].label : cs.scope) : null;
  // VISUAL-FIRST-17: per-service facts as plain sentences (they ride in the ⓘ and the
  // bar's accessible name) and as bar/coverage items (they are DRAWN as logos).
  const svc = cs.byService.map((s) => {
    const has = s.gain != null;
    const span = has && s.spanMin != null ? (s.spanMin === s.spanMax ? `${s.spanMin} ${s.spanMin === 1 ? 'day' : 'days'}` : `${s.spanMin}–${s.spanMax} days`) : '';
    const partial = has && cs.releases && s.releasesGained < cs.releases.of ? `on ${s.releasesGained} of ${cs.releases.of} ${cs.releases.of === 1 ? 'release' : 'releases'}` : '';
    const wk = has && s.spanMin != null && s.spanMin === s.spanMax && s.spanMin !== 7 && s.spanMin > 0 ? `≈${fmtCount(Math.round((s.gain * 7) / s.spanMin))} per 7 days` : '';
    const ap = s.rounded ? APPROX_LEAD : '';
    const lag = trackLag(s);
    const dateWords = s.dataThrough
      ? `${s.scrapeDay ? 'read' : 'through'} ${_day(s.dataThrough)}${lag ? ` (${lag.who} through ${_day(s.lifetimeFrom)})` : ''}`
      : '';
    const restParts = [span, wk, partial, s.lifetime != null ? `${ap}${fmtCount(s.lifetime)} in total` : '', dateWords].filter(Boolean);
    const reasonShort = has ? null : noGainShort(s.reason || 'first-reading');
    const figure = has ? `${ap}${fmtSigned(s.gain)}` : '';
    const sentence = has
      ? `${s.label}: ${figure}${restParts.length ? ` (${restParts.join(', ')})` : ''}`
      : `${s.label}: no gain yet, ${[reasonShort, ...restParts].filter(Boolean).join(', ')}`;
    // The gain part alone (the visible line under the tokens); the total and its
    // date are the total's own line, said once.
    const gainParts = [span, wk, partial].filter(Boolean);
    const gainSentence = has
      ? `${s.label}: ${figure}${gainParts.length ? ` (${gainParts.join(', ')})` : ''}`
      : `${s.label}: no gain yet, ${reasonShort}`;
    const stale = !has && s.reason === 'not-read-recently';
    const state = stale ? 'stale' : (lag ? 'behind' : 'current');
    return {
      sentence, gainSentence, lag, stale,
      // 'behind' is a freshness idea: it rides on the coverage row only (no ring in the gain legend).
      bar: { platform: s.platform, label: s.label, gain: has ? s.gain : null, rounded: !!s.rounded, span, included: has, reason: reasonShort, state: stale ? 'stale' : 'current', title: sentence },
      cov: { platform: s.platform, label: s.label, gain: null, included: s.lifetime != null, reason: s.lifetime == null ? 'no total yet' : null, state: s.lifetime == null && !stale ? 'stale' : state,
        title: s.lifetime != null ? `${s.label}: ${ap}${fmtCount(s.lifetime)} in total${dateWords ? `, ${dateWords}` : ''}${stale ? ', not read recently' : ''}` : `${s.label}: no total yet` },
    };
  });
  // Task 4: the hero's long sentence is drawn, not hidden. The combined figure
  // keeps one quiet fact line (_gainFactLine); each service's own sentence is a
  // quiet visible line under the tokens, the rate first.
  const svcLine = svc.length ? `${svc.map((x) => x.gainSentence).join('; ')}.` : '';
  const detailLine = [cs.gain != null && t.rate ? `${_cap(t.rate)}.` : '', svcLine].filter(Boolean).join(' ');
  // The gain line already names the services and the release coverage; the total
  // line restates either only when it differs (a caveat). All of it is the ⓘ.
  const sameServices = !!t.lifeServices && t.lifeServices === t.services;
  const lifeRest = [sameServices ? '' : t.lifeServices, t.lifeThrough,
    cs.releases && cs.releases.read !== cs.releases.gained ? `${cs.releases.read} of ${cs.releases.of} ${cs.releases.of === 1 ? 'release has' : 'releases have'} a reading` : ''].filter(Boolean);
  const lifeFull = cs.lifetime != null
    ? [`${t.lifetime} streams in total`, ...[t.lifeServices, t.lifeThrough, lifeRest.find((x) => /a reading$/.test(x))].filter(Boolean)].join(' · ')
      + (svc.length ? `. ${svc.map((x) => x.cov.title).join('; ')}` : '')
    : '';
  // Live-look fix (controller ruling 2026-11-17): the two long sentences leave
  // the visible hero. Each is the card its own ⓘ opens and the visually hidden
  // description of its figure (aria-describedby), so nothing honest is lost;
  // "≈", "no weekly change", "not read recently" and "each over its own 7 days"
  // stay visible on the tokens and the fact line.
  const lifeTip = lifeFull;
  const dId = `gx-tot-d${panel ? '-p' : ''}${scoped ? `-${String(cs.scope).replace(/[^a-z0-9_-]/gi, '')}` : ''}`;
  // Task 3: the number menu on the catalog figures (no source card: a catalog
  // figure adds many readings). A windowed gain names its window.
  const scopeKey = scoped ? cs.scope : 'combined';
  const onWords = scoped ? ` on ${label || cs.scope}` : ' across the catalog';
  const w = window && window.from && window.to ? window : null;
  const gainDesc = detailLine ? ` aria-describedby="${dId}-g"` : '';
  const lifeDesc = lifeFull ? ` aria-describedby="${dId}-l"` : '';
  const gainAttrs = cs.gain != null ? numAttrs({
    ref: `catalog:${scopeKey}:gain${w ? `:${w.from}..${w.to}` : ''}`, value: t.gain,
    label: `Streams gained${onWords}${t.approxGain ? ', ≈ approximate' : ''}${w ? `, ${windowWords(w)}` : ''}`,
    asOf: w ? w.to : null, accountId, we: w ? { from: w.from, to: w.to, series: scoped ? `streams:${cs.scope}` : 'streams' } : null,
  }) : '';
  const lifeAttrs = cs.lifetime != null ? numAttrs({
    ref: `catalog:${scopeKey}:total`, value: t.lifetime,
    label: `Streams in total${onWords}${t.approxLife ? ', ≈ approximate' : ''}`,
    asOf: cs.lifeThrough ? cs.lifeThrough.to : null, accountId,
  }) : '';
  // The fact token: the dates the gain spans (Decision 8: no reset). From the
  // release rows' own dates (catalogWindow); no dates, no token.
  const winToken = cs.gain != null && w ? ` ${kit.token({ label: windowWords(w) })}` : '';
  const single = scoped ? cs.byService[0] || null : null;
  const roundedScope = !!(scoped && (isRoundedService(cs.scope) || (single && single.rounded)));
  const noneWords = scoped
    ? (roundedScope ? `No weekly change on ${label || cs.scope}` : `No streams gained on ${label || cs.scope} yet`)
    : 'No streams gained to show yet';
  const noneLong = noGainLong(roundedScope ? 'rounded-counts' : ((single && single.reason) || 'first-reading'));
  const noneWhy = scoped ? `${_cap(noneLong)}.` : 'No service has an earlier reading to compare yet.';
  const head = cs.gain != null && !roundedScope
    ? `<p class="gx-tot-fig"><span${gainAttrs}${gainDesc}>${gp ? `${t.approxGain ? '<span class="pp-vh">approximately </span>' : ''}<span class="gx-sign n" aria-hidden="true">${t.approxGain ? APPROX_LEAD : ''}${cs.gain > 0 ? '+' : ''}</span>${passportNumber(gp, { size: 'hero' })}` : `<span class="n gx-tot-n">${e(t.gain)}</span>`}</span><span class="gx-tot-u">${cs.gain < 0 ? ' streams, a drop' : ' streams gained'}${label ? ` on ${e(label)}` : ''}</span>${winToken}</p>`
      + (scoped ? '' : _gainFactLine(cs))
    : `<p class="gx-tot-fig gx-tot-fig--none">${kit.gapMark()}<span class="gx-tot-u">${e(noneWords)}</span>${scoped ? '' : infoTip(noneWhy, { label: 'About streams gained' })}</p>`
      + (scoped ? `<p class="gx-tot-facts">${e(noneWhy)}</p>` : '');
  // The bar compares shares of the one combined figure; its legend is the token row.
  const bar = !scoped && cs.gain != null && svc.length
    ? `<div class="gx-tot-bar">${serviceBar(svc.map((x) => x.bar), { label: 'Streams gained by service', legend: false, tip: ['Each service’s share of the streams gained.', detailLine].filter(Boolean).join(' '), topPairs: 3 })}</div>`
    : '';
  const tokenRow = _breakdownTokens(services || cs.byService, current || (scoped ? cs.scope : PLATFORM_FILTER_ALL));
  const detail = [
    detailLine ? `<span class="kit-vh" id="${dId}-g">${e(detailLine)}</span>` : '',
    lifeFull ? `<span class="kit-vh" id="${dId}-l">${e(lifeFull)}</span>` : '',
  ].join('');
  const lifeNum = lp
    ? (t.approxLife
      ? `<span class="gx-tot-lifen"><span class="pp-vh">approximately </span><span class="n gx-approx" aria-hidden="true">${APPROX_LEAD}</span>${passportNumber(lp, { size: 'row' })}</span>`
      : passportNumber(lp, { size: 'row' }))
    : `<span class="n">${e(t.lifetime)}</span>`;
  const life = cs.lifetime != null
    ? `<p class="gx-tot-life"><span${lifeAttrs}${lifeDesc}>${lifeNum}</span><span class="gx-tot-u"> streams in total</span>${!scoped && svc.length > 1 ? coverageRow(svc.map((x) => x.cov), { tip: lifeTip, label: 'Services in the total' }) : infoTip(lifeTip, { label: 'About the total' })}</p>`
    : '';
  return `
    <section class="gx-tot gx-tot--vf${panel ? ' catr-tot pa-panel' : ''}" aria-label="${e(scoped ? `Streams on ${label || cs.scope}` : 'Streams across the catalog')}">
      <div class="gx-tot-main">${head}${bar}${tokenRow}${detail}${life}</div>
    </section>`;
}

/**
 * The combined gain's one quiet fact line (Decision 16): services n of m, each
 * service's own days, releases gained n of m. A part with no value is left out;
 * it never says the gains are added (shares are compared, never added).
 */
function _gainFactLine(cs) {
  if (!cs || cs.scope !== 'all' || cs.gain == null) return '';
  const parts = [];
  if (cs.services && cs.services.of) parts.push(`${cs.services.n} of ${cs.services.of} ${cs.services.of === 1 ? 'service' : 'services'}`);
  if (cs.span && cs.span.min != null) {
    const d = cs.span.min === cs.span.max ? `${cs.span.min} ${cs.span.min === 1 ? 'day' : 'days'}` : `${cs.span.min} to ${cs.span.max} days`;
    parts.push(`each over its own ${d}`);
  }
  if (cs.releases && cs.releases.of) parts.push(`${cs.releases.gained} of ${cs.releases.of} ${cs.releases.of === 1 ? 'release' : 'releases'} gained`);
  return parts.length ? `<p class="gx-tot-facts">${e(parts.join(' · '))}</p>` : '';
}

/**
 * The hero's token row (Decision 18: the one service filter on the screen).
 * One token per service in the bar's order, then "All services". A rounded
 * service shows a gap mark and "no weekly change" (its ≈ lifetime only when it
 * is pressed); a service with neither a gain nor a total is shown, not pressable.
 */
function _breakdownTokens(services, current) {
  const list = Array.isArray(services) ? services.filter((s) => s && s.platform) : [];
  if (list.length < 2) return '';
  const gap = (words) => ` ${kit.gapMark()}<span class="gx-tok-gap">${e(words)}</span>`;
  const withGap = (html, words) => html.replace(/<\/span>(<\/button>|<\/span>)$/, `</span>${gap(words)}$1`);
  const items = list.map((s) => {
    const rounded = !!s.rounded || isRoundedService(s.platform);
    const has = s.gain != null && !rounded;
    const pressable = has || s.lifetime != null;
    const opts = { label: has ? `${s.label} ${fmtSigned(s.gain)}` : s.label, selected: current === s.platform };
    if (pressable) Object.assign(opts, { action: 'catalog-platform-filter', dataAttrs: { value: s.platform } });
    const tok = kit.token(opts);
    if (has) return tok;
    return withGap(tok, rounded ? 'no weekly change' : noGainShort(s.reason || 'first-reading'));
  });
  items.push(kit.token({ label: 'All services', action: 'catalog-platform-filter', dataAttrs: { value: PLATFORM_FILTER_ALL }, selected: current === PLATFORM_FILTER_ALL }));
  return `<div class="gx-tot-tokens" role="group" aria-label="Filter by service">${items.join('')}</div>`;
}

// Every service in the catalog, in the combined bar's order (the token row).
function _allServices(rows) {
  const all = catalogStreams(rows, null);
  return all ? all.byService : [];
}

function _openAttrs(id) {
  return `data-action="open-release" data-drill data-drill-mode="descend"`
    + ` data-release-id="${e(id)}" data-id="${e(id)}"`;
}

// ── head ────────────────────────────────────────────────────────────────────

// 2026-09-30 (owner decision #13 + "less text, more graphics"): the page is
// titled "Releases" (the sidebar's name) in the display serif, and the
// subtitle is ONE compact line — artist · release count · the week window ·
// "Data through Sep 19–21" — with every service's own data date behind the
// ⓘ (honesty: the per-service dates stay one hover away, never dropped).
function _serviceDays(vm) {
  const out = [];
  const dates = Array.isArray(vm.serviceDates) ? vm.serviceDates : [];
  for (const d of dates) {
    if (!d || !d.day) continue;
    out.push({ key: d.key, name: d.name || d.key || 'Service', day: d.day });
  }
  return out;
}

// "Sep 20" · "Sep 19–21" · "Aug 30–Sep 2" — the span of the services' dates.
function _dayRange(days) {
  const sorted = days.map((d) => String(d).slice(0, 10)).sort();
  const lo = sorted[0];
  const hi = sorted[sorted.length - 1];
  if (lo === hi) return _day(lo);
  const a = _day(lo);
  const b = _day(hi);
  const ma = /^(\S+) (\d+)$/.exec(a);
  const mb = /^(\S+) (\d+)$/.exec(b);
  if (ma && mb && ma[1] === mb[1]) return `${a}–${mb[2]}`;
  return `${a}–${b}`;
}

// Header meta chips (SCREEN-ANATOMY-17 §2/§4): freshness is said once, here.
// No artist chip (the sidebar switcher names the artist) and no release count
// (the total band carries it).
function _headChips(vm) {
  const chips = [];
  const captured = (vm.syncPlatforms || []).map((p) => p.lastSyncedAt).filter(Boolean).sort().pop();
  if (captured) chips.push({ label: 'Captured', value: fmtDay(captured) });
  const svc = _serviceDays(vm);
  if (svc.length) chips.push({ label: 'Data through', value: _dayRange(svc.map((d) => d.day)) });
  return chips;
}

// The release count line, moved into the total band: "7 releases · 6 Apple duplicates merged".
function _subtitle(vm, report, ctx) {
  const rows = report && report.ok ? report.rows : [];
  const released = rows.length ? rows.filter((r) => !r.upcoming).length : (Array.isArray(vm.releases) ? vm.releases.length : 0);
  const upcoming = report && report.upcoming ? report.upcoming.length : 0;
  if (!released && !upcoming) return '';
  return `${released} release${released === 1 ? '' : 's'}${upcoming ? ` and ${upcoming} upcoming` : ''}`;
}

// The ⓘ behind "Data through …": each service's own data date (§5.4).
function _dataDatesTip(vm) {
  const svc = _serviceDays(vm);
  if (!svc.length) return '';
  return `Each service's own data date: ${svc.map((d) => `${d.name} ${_day(d.day)}`).join(' · ')}.`;
}

function _head(vm, report, ctx, mode, railToggle = '') {
  const title = 'Releases';
  // Releases (the cover grid, with its own Grid | List) is the default and
  // comes first; Streams is the "Streams this week" report (2026-09-30).
  const seg = segmented('catalog-view-mode-set', [
    { value: 'compact', label: 'Releases' },
    { value: 'cards', label: 'Streams' },
  ], mode === 'table' ? 'compact' : 'cards');
  const pin = _door('pin', { target: 'today', subject: 'catalog-report', artistId: ctx.activeArtistId || null, label: 'Pin to Today' });
  const present = _door('present', { preset: 'weekly', artistId: ctx.activeArtistId || null });
  // Task 4: Import CSV is the one primary button, last, writer only.
  const imp = writerOnly(ctx, `<button type="button" class="btn sm primary catr-import" data-action="open-import">${icon('plus', { size: 13 })} Import CSV…</button>`);
  const refreshing = ctx.routeLoading ? '<span class="catr-refreshing" role="status">Refreshing…</span>' : '';
  // 2026-09-27 optimize-16 sidebar (second pass): Pitching folds back into
  // Releases and loses its own sidebar row, so the Releases screen carries
  // its own small doorway — the same in-page switch the release page's own
  // Placements card "Open Pitching" link already dispatches (release/page.js
  // _placements), never a second navigation mechanism.
  const pitchLink = `<button type="button" class="btn sm ghost catr-pitchlink" data-action="music-subnav-select" data-value="pitching">`
    + `Pitching log ${icon('chevron-right', { size: 12 })}</button>`;
  // Each service's own data date: the card the "Data through" ⓘ opens
  // (live-look fix, controller ruling 2026-11-17; never a line above the hero).
  return pageHead({
    title,
    chips: _headChips(vm),
    tip: _dataDatesTip(vm),
    actions: `<span class="catr-actions">${refreshing}${seg}${railToggle}${pin}${present}${pitchLink}${imp}</span>`,
  });
}

// ── Streams gained ──────────────────────────────────────────────────────────
// 1.9 Plan D Task 7b: the rows ARE the release list, as the sortable kit
// table catr-streams (Release, By service, Gained, Total so far, Spotify
// 7-day). The gain is each service over its own window, combined; the hero
// above the table carries the fact line (Task 4), so no long tip sits here.
// Each row's per-service sentences live in Peek (Space on the row) and on the
// release page's source cards; the cross-check is its own column. Quiet lines
// that keep a caveat in sight stay visible: the partial-tracks line under a
// gain, the reason under a gap, and the "No … reading:" list.

function _streamsCover(r, mediaCache) {
  const raw = typeof r.artworkUrl === 'string' ? r.artworkUrl : '';
  return coverSlot(raw, () => {
    const url = resolveArtworkUrl(raw, mediaCache || {});
    return `<span class="catr-sx-cover">${kit.coverTile({ title: r.title || '', artworkUrl: url || '' }, { size: 'sm', box: 24 })}</span>`;
  }, mediaCache || {});
}

const STREAMS_COLUMNS = Object.freeze([
  { key: 'release', label: 'Release' },
  { key: 'svc', label: 'By service' },
  { key: 'gained', label: 'Gained', sortable: true, align: 'end' },
  { key: 'total', label: 'Total so far', sortable: true, align: 'end' },
  { key: 'own7', label: 'Spotify 7-day', align: 'end' },
]);

function _streamsRow(r, f, ctx) {
  const id = String(r.id);
  const title = r.title || 'Untitled release';
  const t = factsText(f);
  const chips = f.scope === 'all' ? breakdownChips(f) : [];
  const release = {
    html: `<span class="catr-sx-rel">${_streamsCover(r, ctx.mediaCache)}`
      + `<button type="button" class="catr-sx-open" ${_openAttrs(id)}><span class="catr-sx-title"${vtName('release', id, 'title', 'card')}>${e(title)}</span></button></span>`,
  };
  const svc = chips.length ? { html: serviceBar(chips, { label: 'Streams gained by service', tip: false, topPairs: 3 }) } : null;
  // Under the gain, visible: its own window, a part count of services, a partial track reading.
  const part = f.services && f.services.n < f.services.of ? t.services : '';
  const why = [t.span, part, t.tracks].filter(Boolean).join(' · ');
  const gained = f.gain != null
    // An approximate gain says so in words to a reader (the ≈ alone is a glyph).
    ? { html: `<span class="n"${_gainAttrs(id, f, ctx, r.title)}>${t.approxGain ? '<span class="pp-vh">approximately </span>' : ''}${e(t.gain)}</span>${why ? `<span class="catr-sx-why">${e(why)}</span>` : ''}` }
    : { html: `${kit.gapMark()}<span class="catr-sx-why">${e(t.noGainShort || 'no streaming reading yet')}</span>` };
  const total = f.lifetime != null ? { html: `<span class="n"${_totalAttrs(id, f, ctx, r.title)}>${e(t.lifetime)}</span>` } : null;
  const o = f.spotifyOwn7d && f.spotifyOwn7d.value != null ? f.spotifyOwn7d : null;
  const own7 = o
    ? { html: `<span class="n"${numAttrs({ ref: `release:${id}:spotify:own7d${o.day ? `:${o.day}` : ''}`, value: fmtCount(o.value), label: `${r.title ? `${r.title}: ` : ''}Spotify’s own 7-day figure${o.day ? `, to ${fmtDay(o.day)}` : ''}, a cross-check only`, asOf: o.day || null, accountId: ctx.activeArtistId || null })}>${e(fmtCount(o.value))}</span>` }
    : null;
  return {
    id,
    cells: { release, svc, gained, total, own7 },
    // Live-look fix: the row is a stop of its own (rowAction), so Space on it
    // opens Peek as in the rail and Enter opens the release.
    dataAttrs: { 'peek-action': 'peek-open', 'peek-kind': 'release', 'peek-id': id, 'release-id': id, id, drill: '', 'drill-mode': 'descend' },
  };
}

function _streamsCard(report, ctx, artist, vm, plat) {
  const releases = Array.isArray(vm.releases) ? vm.releases : [];
  const scoped = plat && plat !== PLATFORM_FILTER_ALL ? plat : null;
  const sort = catalogStreamsSort();
  const rows = sortStreamRows(report.rows.filter((r) => !r.upcoming).slice().sort(compareRows('week', scoped)), sort, scoped);
  const entries = rows.map((r) => ({ r, f: factsFor(r.streams, scoped) }));
  const withFacts = entries.filter((x) => x.f && (x.f.gain != null || x.f.lifetime != null));
  const without = entries.filter((x) => !(x.f && (x.f.gain != null || x.f.lifetime != null)));
  const label = scoped ? (availablePlatforms(releases).find((p) => p.platform === scoped) || {}).label || scoped : null;
  const table = withFacts.length
    ? kit.table({
      id: 'catr-streams',
      caption: { text: 'Streams gained by release', hidden: true },
      // One service isolated: "By service" would be a gap on every row; not drawn.
      columns: scoped ? STREAMS_COLUMNS.filter((c) => c.key !== 'svc') : STREAMS_COLUMNS,
      rows: withFacts.map(({ r, f }) => _streamsRow(r, f, ctx)),
      sort,
      action: 'catalog-streams-sort',
      rowAction: 'open-release',
      empty: { line: 'No release has a streaming reading to show yet.' },
    })
    : kit.emptyState({ line: 'No release has a streaming reading to show yet.' });
  const quiet = without.length
    ? `<p class="catr-st-quiet"><span class="catr-st-quiet-k">${e(label ? `No ${label} reading:` : 'No streaming reading yet:')}</span> ${without.map(({ r }) => `<button type="button" class="catr-link" ${_openAttrs(r.id)}>${e(r.title || 'Untitled release')}</button>`).join('<span class="pp-sep" aria-hidden="true">·</span>')}</p>`
    : '';
  const cs = catalogStreams(report.rows, scoped);
  return kit.card({
    tag: 'section', cls: 'catr-card catr-streams', attrs: { 'aria-labelledby': 'catr-streams-h' },
    body: `${sectionHead({ level: 2, title: 'Streams gained', id: 'catr-streams-h' })}`
      + `${_totalsBlock(cs, artist, { window: catalogWindow(report.rows, scoped), accountId: ctx.activeArtistId || null, services: _allServices(report.rows), current: plat })}`
      + `${table}${quiet}`,
  });
}

// ── Up next ─────────────────────────────────────────────────────────────────

function _upNextCard(report, ctx) {
  const u = report.upcoming && report.upcoming[0];
  if (!u) return '';
  const row = report.rows.find((r) => r.id === u.id) || u;
  const type = u.releaseType ? String(u.releaseType).charAt(0).toUpperCase() + String(u.releaseType).slice(1).toLowerCase() : null;
  const ck = (done, text) => `<li class="catr-ck${done ? ' is-done' : ''}"><span class="catr-ck-m">${done ? GLYPH.done : GLYPH.todo}</span><span>${e(text)}</span><span class="pp-vh">${done ? ', done' : ', not yet'}</span></li>`;
  const check = [
    ck(!!u.artworkUrl, u.artworkUrl ? 'Artwork on file' : 'Artwork not on file'),
    ck(true, `Release date on file: ${_day(u.releaseDay)}`),
    ck(!!row.onSpotify, row.onSpotify ? 'Spotify readings started' : 'No Spotify readings yet'),
  ];
  const win = _door('releaseWindow', { releaseId: u.id, ctx });
  const pitch = _door('pitchFirst', { releaseId: u.id, limit: 4 });
  const more = (report.upcoming.length > 1)
    ? `<p class="catr-note">Also upcoming: ${report.upcoming.slice(1).map((x) => `<button type="button" class="catr-link" ${_openAttrs(x.id)}>${e(x.title || 'Untitled release')}</button> ${e(_day(x.releaseDay))}`).join(' · ')}</p>`
    : '';
  const days = u.daysTo;
  return kit.card({ tag: 'section', cls: 'catr-card catr-next', attrs: { 'aria-labelledby': 'catr-next-h' }, body: `
      ${sectionHead({ level: 2, title: 'Up next', shared: [u.title || 'Untitled release', type, `out ${_day(u.releaseDay)}`].filter(Boolean), right: `<button type="button" class="btn sm" ${_openAttrs(u.id)}>Open ${e(u.title || 'release')}</button>`, id: 'catr-next-h' })}
      <div class="catr-next-body">
        <div class="catr-count">
          <span class="catr-count-n n">${e(fmtCount(days))}</span>
          <span class="catr-count-k">${days === 1 ? 'day' : 'days'} to release</span>
        </div>
        <ul class="catr-check">${check.join('')}</ul>
      </div>
      ${win ? `<div class="catr-rw">${win}</div>` : ''}
      ${pitch ? `<div class="catr-pitch"><h3 class="catr-h3">Pitch first</h3>${pitch}</div>` : ''}
      ${more}
    ` });
}

// ── Last 8 captures (the heat table) ────────────────────────────────────────

function _heatCard(report, ctx, vm = {}) {
  const rows = report.rows.filter((r) => r.intervals && r.intervals.some((iv) => iv.perWeek != null));
  if (!report.columns.length || !rows.length) {
    const why = vm.reportState === 'error'
      ? 'Spotify’s per-song readings could not be read, so the weekly steps are not shown. The streams above do not depend on them.'
      : 'Fewer than two Spotify captures, so there is no interval to show yet.';
    return kit.card({ tag: 'section', cls: 'catr-card catr-heat', attrs: { 'aria-labelledby': 'catr-heat-h' }, body: `
        ${sectionHead({ level: 2, title: 'Last 8 captures', id: 'catr-heat-h' })}
        ${kit.emptyState({ line: why })}
      ` });
  }
  const cols = report.columns;
  const shown = cols.slice(-CATALOG_RULES.HEAT_INTERVALS);
  // When every interval is short (daily captures), "short" on every column
  // says nothing: the head line names the interval once instead.
  const allShort = cols.length > 0 && cols.every((c) => c.short);
  const oneSpan = allShort && cols.every((c) => c.days === cols[0].days) ? cols[0].days : null;
  const columns = cols.map((c) => ({
    head: _day(c.to),
    sub: `${c.days} ${c.days === 1 ? 'day' : 'days'}`,
    kind: allShort ? null : c.short ? 'short' : c.gap ? 'gap' : null,
    short: c.short, gap: c.gap,
    title: `${fmtWindow(c.from, c.to)}: between the ${_day(c.from)} and ${_day(c.to)} captures`,
  }));
  const hrows = rows.map((r) => {
    const cells = r.intervals.map((iv) => {
      if (iv.perWeek == null) {
        return { text: '—', absent: true, title: `${r.title}: no Spotify reading for every track on both ${_day(iv.from)} and ${_day(iv.to)}` };
      }
      const txt = fmtCount(iv.perWeek);
      const avg = iv.short || iv.gap ? ` (a ${iv.days}-day interval, shown as a per-week average)` : '';
      // The usual this cell was judged against: as of its own capture (§4.4).
      const vs = iv.usual && iv.usual.ok && !(iv.short || iv.gap)
        ? `. A usual week before this capture: about ${fmtCount(Math.round(iv.usual.median))}` : '';
      return {
        text: txt, cls: iv.cls,
        title: `${r.title}: ${txt} streams a week between the ${_day(iv.from)} and ${_day(iv.to)} captures${avg}${vs}`,
        // R5 I4: the number menu, naming its window and artist.
        attrs: numAttrs({
          ref: `release:${r.id}:spotify:perweek:${iv.from}..${iv.to}`, value: txt,
          label: `${r.title || 'Untitled release'}: Spotify streams a week${iv.short || iv.gap ? `, averaged from a ${iv.days}-day interval` : ''}, ${_day(iv.from)} to ${_day(iv.to)} (our calculation)`,
          asOf: iv.to, accountId: ctx.activeArtistId || null,
        }),
      };
    });
    const u = r.usual || {};
    const usual = u.ok
      ? { text: fmtCount(Math.round(u.median)), title: `A usual week for ${r.title}: about ${fmtCount(Math.round(u.median))} (the last ${u.k} weeks ran ${fmtCount(Math.round(u.lo))} to ${fmtCount(Math.round(u.hi))})`, attrs: usualWeekAttrs(String(r.id), r.title, u, report.lifeEndDay || report.endDay || null, ctx) }
      : { text: 'too new', title: `Not enough history to say what is usual yet (${u.k || 0} of ${u.need || 4})` };
    const head = `<button type="button" class="heat__open" ${_openAttrs(r.id)}>${e(r.title || 'Untitled release')}</button>`;
    return { head, cells, usual };
  });
  const from = shown.length ? shown[0].from : null;
  const to = shown.length ? shown[shown.length - 1].to : null;
  const wideFrom = cols.length ? cols[0].from : null;
  const legend = heatLegend({ lead: 'Shades compare each release with its own usual week:' });
  const footnote = 'Per week between captures = change in Spotify’s all-time count ÷ days × 7 (our calculation). Days are Central time.';
  // A tip is 80 characters or fewer: the whole shading sentence is drawn as
  // visible text under the table, a short hint stays behind the ⓘ.
  const footFull = 'Each week is shaded against that release’s usual week as it stood at that capture (the median of up to 8 weekly steps before it); the last column is the usual now. Shades compare weeks, not releases. '
    + 'Hatched columns are shorter than 4 days or longer than 10, so their per-week figure is an average.';
  const ft = tipSplit(footFull, 'Each week is shaded against that release’s own usual week.');
  const footTip = ft.tip;
  const table = renderHeatTable({
    id: 'catr-heat-t',
    caption: `Spotify streams per week between captures, by release, ${from ? fmtWindow(from, to) : ''}`,
    groupLabel: 'Per week between captures (our calculation)',
    subjectLabel: 'Release',
    usualLabel: 'A usual week',
    columns, rows: hrows, baseCount: CATALOG_RULES.HEAT_INTERVALS, legend, footnote, footTip,
  });
  // The head names what is on screen: 8 intervals, or every interval (up to
  // 12) in a wide container — both spans are rendered and the stylesheet
  // shows the one that matches the columns (22-music-catalog.css).
  const wide = cols.length > shown.length;
  const title = (n, cls) => `<span class="${cls}">Last ${n} captures</span>`;
  const range = (a, cls) => `<span class="n ${cls}">${e(`${_day(a)} → ${_day(to)}`)}</span>`;
  const head = `<header class="pp-head pp-head--h2">
        <h2 class="pp-head__t" id="catr-heat-h">${title(shown.length, 'heat-n8')}${wide ? title(cols.length, 'heat-n12') : ''}</h2>
        <p class="pp-head__shared"><span class="n">${e(allShort ? `Spotify streams a week, averaged from ${oneSpan ? `${oneSpan}-day` : 'short'} intervals` : 'Spotify streams a week')}</span><span class="pp-sep" aria-hidden="true">·</span>${range(from, 'heat-n8')}${wide ? range(wideFrom, 'heat-n12') : ''}</p>
      </header>`;
  return kit.card({ tag: 'section', cls: 'catr-card catr-heat', attrs: { 'aria-labelledby': 'catr-heat-h' }, body: `
      ${head}
      ${table}
      ${ft.line ? `<p class="heat__foot"><span class="heat__foot-t">${e(ft.line)}</span></p>` : ''}
    ` });
}

// ── Needs attention ─────────────────────────────────────────────────────────

// Days since a service's last data day, against the day the adapter read the
// catalog (vm.today — the report's own "now", never the render clock, so one
// VM always renders the same words).
function _svcAge(day, today) {
  return day && today ? daysApart(day, today) : null;
}

function _captureItems(vm, ctx) {
  const dates = Array.isArray(vm.serviceDates) ? vm.serviceDates : [];
  const today = vm.today || (vm.report && vm.report.today) || null;
  const items = [];
  for (const d of dates) {
    const age = _svcAge(d.day, today);
    if (age == null || age <= CATALOG_RULES.STALE_AFTER_DAYS) continue;
    items.push({
      kind: 'capture',
      title: `${d.name} song figures last read ${fmtDay(d.day)}`,
      detail: `${fmtCount(age)} days before ${fmtDay(today)}. ${d.name} figures on the release pages are from that reading.`,
      action: '',
    });
  }
  return items;
}

function _revisionItems(vm) {
  const lead = Array.isArray(vm.summary) ? vm.summary.find((c) => c && Array.isArray(c.appleRestatements)) : null;
  const list = lead ? lead.appleRestatements : [];
  return list.map((r) => ({
    kind: 'revision',
    title: `Apple lowered its all-time counts on ${fmtDay(r.date)}`,
    detail: `${fmtCount(r.before)} → ${fmtCount(r.after)} across ${r.lanes} song${r.lanes === 1 ? '' : 's'}. Shown as Apple reports it.`,
    action: '',
  }));
}

// One single step per item, in the spec's words (§5.4 "Needs attention"):
//   "Amber Signal rose between the Aug 17 and Aug 23 captures (42 → 784 a
//    week; 42 was a 13-day gap average), and again to 1,526 by Aug 30;
//    Spotify's own 7-day figure agrees (1,526)."
// `title` is the step itself (bold), `tail` finishes the same sentence and
// `detail` names the usual the step was judged against (as of that step,
// §4.4) and how long the run stayed off it. "Agrees" is printed only when
// the model found Spotify's own figure within 10% over a ~7-day interval;
// otherwise the own figure is printed as a plain fact.
function _movedSentence(m) {
  // w2a1i (2026-09-25): direction is the side of usual (report-model
  // clsSide). "rose"/"fell" also describes the step from the previous
  // interval, so when the two disagree (a below-usual week that is still
  // higher than the week before) the sentence names the side instead.
  const up = m.direction === 'up';
  const prevPw = m.prev ? m.prev.perWeek : null;
  const against = prevPw != null && (up ? m.perWeek < prevPw : m.perWeek > prevPw);
  const verb = against ? `ran ${up ? 'above' : 'below'} its usual` : (up ? 'rose' : 'fell');
  const avg = m.prev && (m.prev.gap || m.prev.short)
    ? `; ${fmtCount(m.prev.perWeek)} was a ${m.prev.days}-day ${m.prev.gap ? 'gap' : 'interval'} average` : '';
  const step = m.prev
    ? ` (Spotify: ${fmtCount(m.prev.perWeek)} → ${fmtCount(m.perWeek)} a week${avg})`
    : ` (Spotify: ${fmtCount(m.perWeek)} a week)`;
  const again = m.again ? `, and again to ${fmtCount(m.again.perWeek)} by ${fmtDay(m.again.to)}` : '';
  let own = '';
  if (m.own && m.own.n != null) {
    own = m.own.agrees
      ? `; Spotify’s own 7-day figure agrees (${fmtCount(m.own.n)})`
      : `; Spotify’s own 7-day figure to ${fmtDay(m.own.day)} is ${fmtCount(m.own.n)}`;
  }
  const title = `${m.title || 'A release'} ${verb} between the ${fmtDay(m.from)} and ${fmtDay(m.to)} captures`;
  const tail = `${step}${again}${own}.`;
  const detail = [
    m.usual != null ? `A usual week before this step was about ${fmtCount(Math.round(m.usual))}.` : '',
    m.through ? `${m.direction === 'up' ? 'Still above' : 'Still below'} its usual at the ${fmtDay(m.through)} capture.` : '',
  ].filter(Boolean).join(' ');
  return { title, tail, detail };
}

function _attentionCard(report, ctx, vm) {
  const needs = [..._captureItems(vm || {}, ctx), ..._revisionItems(vm || {})];
  const moved = (report && report.moved) || [];
  const item = (x, glyph) => `
    <li class="catr-at-row">
      <span class="catr-at-g catr-at-g--${e(x.kind)}" aria-hidden="true">${glyph}</span>
      <div class="catr-at-t"><p class="catr-at-h">${e(x.title)}${x.tail ? `<span class="catr-at-tail">${e(x.tail)}</span>` : ''}${x.tip ? infoTip(x.tip, { label: 'Usual week' }) : ''}</p>${x.detail ? `<p class="catr-at-d">${e(x.detail)}</p>` : ''}</div>
      ${x.action ? `<div class="catr-at-a">${x.action}</div>` : ''}
    </li>`;
  const needsHtml = needs.length
    ? `<h3 class="catr-h3">Needs a capture or a look</h3><ul class="catr-at">${needs.map((x) => item(x, GLYPH[x.kind] || GLYPH.capture)).join('')}</ul>` : '';
  const movedHtml = moved.length
    ? `<h3 class="catr-h3">Moved more than usual</h3><ul class="catr-at">${moved.map((m) => {
      const s = _movedSentence(m);
      // Over 80 characters the sentence is drawn as the row's detail line, the tip a hint.
      const d = tipSplit(s.detail, 'Against this release’s usual week.');
      return item({ kind: m.direction === 'up' ? 'up' : 'down', title: s.title, tail: s.tail, tip: d.tip, detail: d.line,
        action: `<button type="button" class="btn sm" ${_openAttrs(m.releaseId)} aria-label="${e(`Open ${m.title || 'release'}`)}">Open</button>` }, m.direction === 'up' ? GLYPH.up : GLYPH.down);
    }).join('')}</ul>` : '';
  const timingFoot = moved.length ? '<div class="pa-foot"><span class="pa-foot__t">Timing only: open a release to see posts and placements around the same dates.</span></div>' : '';
  const count = needs.length + moved.length;
  // One Connections action for the whole group, in the panel head (not per row).
  const hasCapture = needs.some((x) => x.kind === 'capture');
  const connect = hasCapture ? writerOnly(ctx, '<button type="button" class="btn sm" data-action="route" data-route="connections">Open Connections</button>') : '';
  const body = count ? `${needsHtml}${movedHtml}${timingFoot}` : kit.emptyState({ line: 'Nothing needs attention this week.', note: 'Every source is current and no release moved more than usual.' });
  return kit.card({ tag: 'section', cls: 'catr-card catr-attn', attrs: { 'aria-labelledby': 'catr-attn-h' }, body: `
      ${sectionHead({ level: 2, title: 'Needs attention', right: count ? `<span class="pa-chip"><span class="pa-chip__l">Items</span><span class="pa-chip__v">${count}</span></span>${infoTip('From this week’s captures.', { label: 'About this list' })}${connect}` : connect, id: 'catr-attn-h' })}
      ${body}
    ` });
}

// ── states ──────────────────────────────────────────────────────────────────

// Task 5: the loading render is the kit's skeleton (it waits 300 ms in its CSS).
function _skeleton() {
  return `
    <div class="catr" data-rail="collapsed" data-state="loading" aria-busy="true">
      ${kit.skeleton({ kind: 'stat', rows: 2 })}
      ${kit.skeleton({ kind: 'tile', rows: 8 })}
      <span class="pp-vh" role="status">Loading the catalog report…</span>
    </div>`;
}

// The Streams gained card around a quiet or failed body (Task 7b).
function _streamsShell(inner) {
  return kit.card({
    tag: 'section', cls: 'catr-card catr-streams', attrs: { 'aria-labelledby': 'catr-streams-h' },
    body: `${sectionHead({ level: 2, title: 'Streams gained', id: 'catr-streams-h' })}${inner}`,
  });
}

function _reportBody(vm, ctx) {
  const report = vm.report;
  const artist = ctx.artistName || null;
  if (vm.reportState === 'error' && !(report && report.ok)) {
    const err = sectionErrorState({
      statement: 'Spotify’s per-song readings could not be read.',
      explanation: 'The catalog loaded, but the read of Spotify’s song figures was refused, so this week’s streams, the heat table and the moves are not shown. Nothing on disk changed.',
      action: { label: 'Retry the catalog read', dataAction: 'music-catalog-retry' },
    });
    // One failing piece fails alone: the Streams gained card holds the error; Needs attention still renders.
    return `<div class="catr-grid">${_streamsShell(err)}${_attentionCard(null, ctx, vm)}</div>`;
  }
  if (!report || !report.ok) {
    // TODO(integrator): the channel window.api.v2.discography.spotifyReadings is
    // not wired in this build (reportState 'unavailable'), or the artist has no
    // Spotify reading at all.
    // One line, said once (a quiet state, not an error).
    const why = vm.reportState === 'unavailable'
      ? kit.emptyState({ line: 'Streaming figures are not loaded in this build.' })
      : kit.emptyState({ line: 'No streaming readings yet.' });
    const up = report ? _upNextCard(report, ctx) : '';
    // Every release stays one click away while there is no figure to rank
    // them by (the rail is also left open in this state, see below).
    const rels = Array.isArray(vm.releases) ? vm.releases : [];
    const list = rels.length
      ? `<p class="catr-st-quiet"><span class="catr-st-quiet-k">Releases:</span> ${rels.map((r) => `<button type="button" class="catr-link" ${_openAttrs(r.id)}>${e(r.title || 'Untitled release')}</button>`).join('<span class="pp-sep" aria-hidden="true">·</span>')}</p>`
      : '';
    return `<div class="catr-grid catr-grid--quiet${up ? ' catr-grid--next' : ''}">${_streamsShell(`${why}${list}`)}${up}${_attentionCard(report, ctx, vm)}</div>`;
  }
  const next = _upNextCard(report, ctx);
  return `<div class="catr-grid${next ? ' catr-grid--next' : ''}">
      ${_streamsCard(report, ctx, artist, vm, activePlatformFilter(vm.releases))}
      ${next}
      ${_heatCard(report, ctx, vm)}
      ${_attentionCard(report, ctx, vm)}
    </div>`;
}

// A release's usual week (Spotify between captures), for the 'usual' sort.
function _usualOf(report) {
  const map = new Map((report && Array.isArray(report.rows) ? report.rows : []).map((x) => [String(x.id), x]));
  return (r) => {
    const row = map.get(String(r && r.id));
    return row && row.usual && row.usual.ok ? Math.round(row.usual.median) : null;
  };
}

function _tableBody(vm, ctx) {
  const all = Array.isArray(vm.releases) ? vm.releases : [];
  const listSort = resolveSort(ctx.discographySort);
  const selectState = ctx.discographySelect || null;
  const selecting = !!(selectState && selectState.active);
  const groupable = all.filter((r) => !r.isGroup).length;
  const groupToggle = writerOnly(ctx, groupable >= 2
    ? `<button type="button" class="btn sm${selecting ? ' active' : ''}" data-action="discography-select-toggle" aria-pressed="${selecting ? 'true' : 'false'}">${icon('disc', { size: 13 })} Group</button>`
    : '');
  const folded = Number.isFinite(Number(vm.foldedDuplicates)) ? Number(vm.foldedDuplicates) : 0;
  // Grid | List — a per-Mac view preference (localStorage), independent of
  // select-mode (grouping still forces the dense list so picks stay usable).
  const viewMode = selecting ? 'list' : catalogReleasesViewMode();
  // R5 I2: the Grid's select names the order the grid is in. The grid runs
  // a select key in its own direction; a List-only key ('usual') or a
  // reversed header falls back, so the select never names another order.
  const gridKey = SORTS.some((x) => x.value === listSort) ? listSort : DEFAULT_SORT;
  const sort = viewMode === 'grid' ? gridKey : listSort;
  const sortIn = viewMode === 'grid' ? formatSort(gridKey, defaultSortDir(gridKey)) : ctx.discographySort;
  const viewSeg = selecting ? '' : segmented('catalog-releases-view-set', [
    { value: 'grid', label: 'Grid' },
    { value: 'list', label: 'List' },
  ], viewMode);
  const report = vm.report && vm.report.ok ? vm.report : null;
  // One service only: the grid then lists the releases that service has read,
  // ranked by that service's own gain. The filter shows in every view, so a
  // remembered per-Mac scope is never invisible (the totals carry a chip too).
  const plat = activePlatformFilter(all);
  const scoped = plat !== PLATFORM_FILTER_ALL ? plat : null;
  const shown = scoped && viewMode === 'grid' ? all.filter((r) => factsFor(_factsOf(r, null), scoped)) : all;
  const hidden = viewMode === 'grid' ? all.length - shown.length : 0;
  const n = shown.length;
  const scopeName = scoped ? (availablePlatforms(all).find((p) => p.platform === scoped) || {}).label || scoped : null;
  // Task 7: the sort select is Grid's; in List the table's headers sort (one
  // sort state, ctx.discographySort, serves both).
  const sortSelect = viewMode === 'grid' ? select('discography-set-sort', SORTS, sort, { ariaLabel: 'Sort releases' }) : '';
  const controls = `<div class="catr-tbar-r">${groupToggle}${viewSeg}${sortSelect}</div>`;
  // The count line is the releases panel's head chip (once), not loose beside the controls.
  // Task 6: versions under their original (display only). The count stays the
  // input count; the chip says how many sit under an original.
  const sortedShown = sortReleases(viewMode === 'grid' ? shown : all, sortIn, scoped, { usualOf: _usualOf(report) });
  const entries = selecting ? null : foldCatalog(sortedShown, sort, scoped);
  const under = entries ? foldedCount(entries) : 0;
  const countLine = `${n} release${n === 1 ? '' : 's'}${folded > 0 ? ` · ${folded} Apple duplicate${folded === 1 ? '' : 's'} merged` : ''}${hidden > 0 ? ` · ${hidden} with no ${scopeName} reading not shown` : ''}${under > 0 ? ` · ${under} shown under ${under === 1 ? 'its' : 'their'} original` : ''}`;
  const cs = report ? catalogStreams(report.rows, scoped) : null;
  const totals = _totalsBlock(cs, ctx.artistName || null, { panel: true, window: report ? catalogWindow(report.rows, scoped) : null, accountId: ctx.activeArtistId || null, services: report ? _allServices(report.rows) : null, current: plat });
  const body = viewMode === 'grid'
    ? _gridBody(sortedShown, ctx, report, plat, sort, entries)
    : (renderCatalogCompact(all, ctx.discographySort, ctx.mediaCache || {}, ctx, vm.report || null) || kit.emptyState({ line: 'No releases yet.' }));
  return `${totals}${panel({ id: 'catr-rel', title: 'All releases', chips: [{ value: countLine }], control: controls, body, cls: 'catr-relpanel' })}`;
}

// ── the rail on the report ──────────────────────────────────────────────────
// Collapsed by default here (§1.5 "Catalog landing", §5.4). "Show release list"
// brings it back beside the report; the choice is per artist and per session
// (switching artist collapses it again — the artist switch clears state).
// Kept here, not on the shared state, because only this view reads it; the
// catalog handler 'catalog-rail-toggle' flips it and re-renders.
let _railOpenFor = null;
export function setCatalogRailOpen(artistId, open) {
  _railOpenFor = open ? String(artistId == null ? '' : artistId) : null;
}
export function isCatalogRailOpen(artistId) {
  return _railOpenFor != null && _railOpenFor === String(artistId == null ? '' : artistId);
}
function _railToggle(ctx, open) {
  return `<button type="button" class="btn sm ghost catr-railbtn" data-action="catalog-rail-toggle" aria-pressed="${open ? 'true' : 'false'}">`
    + `${icon('sidebar', { size: 13 })} ${open ? 'Hide release list' : 'Show release list'}</button>`;
}

// ── absent states (route-plane absences: routeAbsence, the foreground law) ──

// A loaded catalog with zero releases: one line, one action (writer only).
function renderNoReleases(vm, ctx) {
  const act = ctx.collectRole === 'reader' ? null : { label: 'Import a spreadsheet', action: 'open-import' };
  return `
      <div class="catr" data-rail="shown" data-state="empty">
        ${pageHead({ title: 'Releases' })}
        ${routeAbsence(kit.emptyState({ line: 'No releases yet.', action: act }))}
      </div>`;
}

// No discography VM at all (nothing captured for this artist yet).
function renderNeverConfigured(ctx) {
  const act = ctx.collectRole === 'reader' ? null : { label: 'Open Connections', action: 'route', dataAttrs: { route: 'connections' } };
  return `
      <div class="catr" data-rail="shown" data-state="empty">
        ${pageHead({ title: 'Releases' })}
        ${routeAbsence(kit.emptyState({ line: 'Releases appear after the first streaming capture.', action: act }))}
      </div>`;
}

/**
 * renderDiscographyView(vm, ctx) → the Catalog report (or its Table mode).
 * The export name and signature are pinned by screens/music/view.js.
 */
export function renderDiscographyView(vm, ctx = {}) {
  if (!vm) {
    if (ctx.routeLoading) return _skeleton();
    return renderNeverConfigured(ctx);
  }
  if (!Array.isArray(vm.releases) || !vm.releases.length) return renderNoReleases(vm, ctx);
  // 2026-09-30 (owner decision #13): the cover grid is the default view;
  // the "Streams this week" report is the explicit 'cards' choice.
  const mode = ctx.catalogViewMode === 'cards' && !(ctx.discographySelect && ctx.discographySelect.active) ? 'report' : 'table';
  const report = vm.report || null;
  // The rail is collapsed while the report stands in for the release list;
  // with no figures to rank by (report not loaded) it stays open.
  // The side list only means something beside the Streams report. On the cover
  // grid the grid IS the release list, so the list stays collapsed and the
  // toggle is not offered there (it sat next to the Releases | Streams switch
  // and read as a duplicate of it).
  const railOpen = !(report && report.ok) || (mode === 'report' && isCatalogRailOpen(ctx.activeArtistId));
  const toggle = report && report.ok && mode === 'report' ? _railToggle(ctx, railOpen) : '';
  return `
    <div class="catr" data-rail="${railOpen ? 'shown' : 'collapsed'}" data-scroll-edge="hard" data-mode="${mode}" data-state="${report && report.ok ? 'ready' : e(vm.reportState || 'none')}">
      ${_head(vm, report, ctx, mode, toggle)}
      ${mode === 'table' ? _tableBody(vm, ctx) : _reportBody(vm, ctx)}
    </div>`;
}

// Re-exported for tests: the pieces that turn report data into words.
export const _internals = Object.freeze({ _gridBody, _movedSentence, _subtitle, _dataDatesTip, _dayRange, _gridStatusLine, _totalsBlock, _factsAria });
