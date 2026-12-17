// screens/explore/audience.js — THE AUDIENCE SCREEN (DESIGN-1.6 §5.5;
// release-18 Summary → detail, owner-approved 2026-10-26).
//
// The screen opens on an OVERVIEW that fits one screen: the title, an
// "Updated …" line, and seven tiles in three labelled groups —
//   Growth:     Followers (Followers over time + Growing?) · Listeners · Trends
//   People:     Who · Where
//   Engagement: How they arrive · What they say
// Each tile (audience/overview.js, model adapters/explore-audience-overview.js)
// is one button with one figure and one finding sentence. A tile opens its
// section as its own DETAIL page: the existing section renderers in
// ./audience/** at full width, under a back control and a page title. The
// single long scroll of seven sections, its ⌥ index and its scroll-spy are
// retired; ⌥1–⌥7 now open the tiles.
//
// NAVIGATION reuses the drill-in mechanism (adapters/drill.js drillTo, the
// one seed-then-navigate helper): opening a tile seeds `state.audienceSection`
// through navigateTo, so it is a real Back/Forward entry (⌘[ / ⌘],
// router/index.js ROUTE_DETAIL_FIELD), plays the card → detail morph
// (core/view-transitions.js 'audience' kind; Reduce Motion fades), and the
// route clear block returns any other arrival to the overview. Back restores
// focus to the tile the reader came from.
//
// DEEP LINKS. `#audience/{id}` or `#/explore?seg=audience&section={id}` opens
// that detail at boot (app.js _applyHashParams); an anchor from the single-
// page era resolves through audience-tabs.js audienceDetailFor ('overtime' and
// 'growth' → Followers). The page WRITES its place back into the hash
// (history.replaceState: no history entry), so a reload lands where it was.
//
// Numbers: every figure is a passport cell or goes through
// lib/passport-format.js; Rule W, usual, jumps and windows come from the truth
// layer (adapters/_shared/**), never from this file.
import { escapeHtml } from '../../lib.js';
import { infoTip } from '../../components/figure-kit.js';
import { noData, routeAbsence } from '../../components/absence.js';
import { routeSkeleton } from '../../components/skeleton.js';
import { registerRouteActions } from '../../core/events.js';
import { navigateTo, historyBack, canGoBack } from '../../router/index.js';
import { drillTo } from '../../adapters/drill.js';
import { vtName } from '../../core/view-transitions.js';
import { updatedLineHTML } from '../../components/updated-line.js';
import { registerSegmentBody } from './view.js';
import {
  AUD_SECTION_IDS, AUD_DETAILS, AUD_DETAIL_IDS, audienceDetailFor,
} from './audience-tabs.js';
import {
  NOPERSONA, buildAudiencePage, AUD_WINDOWS, audWindowOf, AUD_DEFAULT_WINDOW, AUD_STREAM_BASES,
  AUD_SOURCE_NOUNS, audienceReadInFlight,
} from '../../adapters/explore-audience-adapter.js';
import { buildAudienceOverview } from '../../adapters/explore-audience-overview.js';
import { fmtDay } from '../../lib/passport-format.js';
import {
  popupMenu, joinAnd, plural, nowIso, sectionFrame, quietLine,
} from './audience/common.js';
import { renderGrowing } from './audience/growing.js';
import { renderListeners } from './audience/listeners.js';
import {
  renderOverTime, panelChart, panelPosts, PANEL_H, PANEL_H_WIDE, PANEL_WIDE_AT,
} from './audience/over-time.js';
import { renderLongTrends } from './audience/trends.js';
import { weeklyMode } from '../../components/weekly-bars.js';
import { showToast } from '../../core/toast.js';
import { renderWho } from './audience/who.js';
import { renderWhere, whereLists, geoRowKey } from './audience/where.js';
import { renderArrive } from './audience/arrive.js';
import { renderSay } from './audience/say.js';
import { renderOverviewGrid, TILE_ICONS } from './audience/overview.js';

export { geoRowKey };

const e = escapeHtml;

// ── per-screen view state (never persisted; reset on an artist switch) ─────
const _view = {
  windowId: AUD_DEFAULT_WINDOW,
  whereMode: 'places',
  whereStopKey: null,
  whereStopAt: null,
  whereCmpAt: null,
  whereSong: null,
  artistSig: null,
};
let _render = null;      // { aud, ctx, page, o, now, detail } of the last render
let _pageMemo = null;    // { aud, persona, windowId, page }
let _shownDetail = null; // the detail page drawn last (null = the overview)
let _returnTile = null;  // the tile to focus when the overview comes back
let _focusHead = false;  // a detail page just opened: focus its title
let _gen = 0;            // which page the wiring waits for (see wirePage)

function artistSig(aud) {
  const r = aud && aud.readings;
  if (!r || r.unread) return null;
  return (r.accounts || []).map((a) => a.platformKey + ':' + (a.username || '')).join('|');
}

function pageFor(aud, persona, windowId, now) {
  if (_pageMemo && _pageMemo.aud === aud && _pageMemo.persona === persona && _pageMemo.windowId === windowId) {
    return _pageMemo.page;
  }
  const page = buildAudiencePage(aud, { persona, windowId, now });
  _pageMemo = { aud, persona, windowId, page };
  return page;
}

/**
 * `#audience/who` or `#/explore?…section=who` → 'who' (null otherwise): the
 * single-page era's SECTION ids. The query form counts only on the Explore
 * route, so another screen's own `section=` parameter is never read as an
 * Audience section. detailFromHash() resolves the same link to its page.
 */
export function sectionFromHash(hash) {
  const h = String(hash || '');
  const m = /^#\/?audience\/([a-z]+)/i.exec(h) || /^#\/?explore\?(?:[^#]*&)?section=([a-z]+)/i.exec(h);
  const id = m ? m[1].toLowerCase() : null;
  return AUD_SECTION_IDS.indexOf(id) >= 0 ? id : null;
}

/** The detail page a hash names (a detail id or an old section anchor), or null. */
export function detailFromHash(hash) {
  const h = String(hash || '');
  const m = /^#\/?audience\/([a-z]+)/i.exec(h) || /^#\/?explore\?(?:[^#]*&)?section=([a-z]+)/i.exec(h);
  return m ? audienceDetailFor(m[1]) : null;
}

/** The short deep-link form of a section or detail: `#audience/{id}` (§5.5). */
export function sectionHash(id) {
  return AUD_SECTION_IDS.indexOf(id) >= 0 || AUD_DETAIL_IDS.indexOf(id) >= 0 ? `#audience/${id}` : '#audience';
}

/**
 * sectionLink(id, currentHash) → the hash the screen writes while a page is
 * read: `#/explore?seg=audience&section={id}`, keeping every other parameter
 * an Explore hash already carries except a drill stack (the `section` names
 * the page on its own). `id` null → the overview, `#/explore?seg=audience`.
 * A hash for another route is replaced — the screen is on Explore now. The
 * `#/route?…` form is the one app.js _applyHashParams() parses at boot, so a
 * reload never lands on a rejected route.
 */
export function sectionLink(id, currentHash) {
  if (id != null && AUD_SECTION_IDS.indexOf(id) < 0 && AUD_DETAIL_IDS.indexOf(id) < 0) return null;
  const h = String(currentHash || '');
  const m = /^#\/?explore(?:\?([^#]*))?$/i.exec(h);
  const keep = [];
  if (m && m[1]) {
    for (const part of m[1].split('&')) {
      const k = part.split('=')[0];
      if (!k || k === 'seg' || k === 'section' || k === 'drill') continue;
      keep.push(part);
    }
  }
  return `#/explore?${keep.concat(['seg=audience'], id != null ? [`section=${id}`] : []).join('&')}`;
}

function writeHash(id) {
  try {
    if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') return;
    const next = sectionLink(id, window.location.hash);
    if (!next) return;
    if (window.location.hash !== next) window.history.replaceState(window.history.state, '', next);
  } catch (_) { /* best-effort: the screen works without it */ }
}

// ── the frame ───────────────────────────────────────────────────────────────

function personaSummary(aud) {
  const counts = new Map();
  for (const a of (aud.readings && !aud.readings.unread ? aud.readings.accounts : []) || []) {
    if (!a.enabled || !a.persona) continue;
    // A name's accounts are its social accounts; streaming services belong to
    // the whole artist (the same split Growing? groups by).
    if (AUD_STREAM_BASES.indexOf(String(a.basePlatform || a.platformKey).toLowerCase().replace(/_\d+$/, '')) >= 0) continue;
    counts.set(a.persona, (counts.get(a.persona) || 0) + 1);
  }
  return Array.from(counts.entries()).sort((x, y) => y[1] - x[1]);
}

function scopeMenu(aud, persona) {
  const names = personaSummary(aud);
  if (!names.length) return '';
  const items = [{ value: 'all', label: 'All names', sub: `${joinAnd(names.map(([n]) => n))}`, short: 'All names' }]
    .concat(names.map(([n, c]) => ({ value: n, label: n, sub: plural(c, 'account', 'accounts') })));
  return popupMenu({ label: 'Scope', value: persona, items, action: 'a-persona', id: 'scope' });
}

/** The 7 / 28 / 90 d chips (+ 12 months and All), one delegated action. */
function windowChips(page) {
  const SHORT = { 7: '7 d', 28: '28 d', 90: '90 d', 365: '12 mo', all: 'All' };
  const items = AUD_WINDOWS.map((w) => {
    const on = w.id === page.windowId;
    return `<button type="button" class="aud-wchip${on ? ' is-on' : ''}" data-action="aud:window" data-v="${e(w.id)}"`
      + ` aria-pressed="${on ? 'true' : 'false'}" title="${e(w.label)}">${e(SHORT[w.id] || w.label)}</button>`;
  }).join('');
  return `<div class="aud-wchips" role="group" aria-label="Window">${items}</div>`;
}

function scopeCaption(aud, persona, page, o) {
  const names = personaSummary(aud);
  const parts = [];
  if (persona === 'all' || !names.some(([n]) => n === persona)) {
    parts.push(names.length
      ? `Showing all names · ${joinAnd(names.map(([n, c], i) => (i === 0 ? `${n} (${plural(c, 'account', 'accounts')})` : `${n} (${c})`)))}`
      : 'Showing every account');
  } else {
    const c = (names.find(([n]) => n === persona) || [persona, 0])[1];
    parts.push(`Showing ${persona} (${plural(c, 'account', 'accounts')})`);
  }
  parts.push('streaming counts for the whole artist');
  if (page.anchor) parts.push(`window ends on the newest capture, ${fmtDay(page.anchor, o)}`);
  return parts.join(' · ');
}

function enabledAccounts(aud, persona) {
  return (aud.readings && !aud.readings.unread ? aud.readings.accounts : [])
    .filter((a) => a.enabled && (persona === 'all' || a.persona === persona || AUD_STREAM_BASES.indexOf(String(a.basePlatform || a.platformKey).toLowerCase().replace(/_\d+$/, '')) >= 0));
}

/** The overview head: the title, the Updated line (scope ⓘ beside it), the controls. */
function overviewHeader(aud, persona, page, model, o, now) {
  const tip = infoTip(scopeCaption(aud, persona, page, o), { label: 'Scope' });
  const updated = updatedLineHTML(model.updated, { now, cls: 'aud-ovh__updated' });
  return '<header class="aud-head aud-ovh">'
    + '<div class="aud-head__l"><h1 class="aud-title">Audience</h1>'
    + `<div class="aud-ovh__meta">${updated || '<p class="ins-updated-line aud-ovh__updated">No capture yet</p>'}${tip ? `<span class="aud-head__tip">${tip}</span>` : ''}</div></div>`
    + `<div class="aud-head__r">${scopeMenu(aud, persona)}${windowChips(page)}</div>`
    + '</header>';
}

const BACK_SVG = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d="M8.6 3 4.6 7l4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** A detail page's head: Back to the overview, the page title, the meta chips, the controls. */
function detailHeader(def, aud, persona, page, o) {
  const accounts = enabledAccounts(aud, persona);
  // 2026-10-12 design-17 U4 (SCREEN-ANATOMY-17 §2): the meta row is labelled
  // chips with the scope sentence behind the attached ⓘ.
  const chips = [`<span class="aud-hchip"><span class="aud-hchip__k">Accounts</span> <b class="n">${e(String(accounts.length))}</b></span>`,
    `<span class="aud-hchip">${page.anchor ? `<span class="aud-hchip__k">Latest capture</span> <b class="n">${e(fmtDay(page.anchor, o))}</b>` : 'No capture yet'}</span>`];
  const tip = infoTip(scopeCaption(aud, persona, page, o), { label: 'Scope' });
  return `<header class="aud-head aud-dh"${vtName('audience', def.id, 'art', 'detail')}>`
    + '<div class="aud-head__l">'
    + '<button type="button" class="aud-back" data-action="aud:back" aria-label="Back to Audience" title="Back to Audience (⌘[)">'
    + `${BACK_SVG}<span class="aud-back__l">Audience</span></button>`
    + `<div class="aud-dh__title"><span class="aud-dh__ico" aria-hidden="true">${TILE_ICONS[def.id] || ''}</span>`
    + `<h1 class="aud-title" id="aud-detail-title" tabindex="-1"${vtName('audience', def.id, 'title', 'detail')}>${e(def.label)}</h1></div>`
    + `<div class="aud-head__ctx"><span class="aud-head__line">${chips.join('')}${tip ? `<span class="aud-head__tip">${tip}</span>` : ''}</span></div></div>`
    + `<div class="aud-head__r">${scopeMenu(aud, persona)}${windowChips(page)}`
    + '<button type="button" class="pp-btn aud-head__export" data-action="aud:export" title="Print this page or save it as a PDF">Export…</button></div>'
    + '</header>';
}

function postsForOf(aud) {
  const r = aud && aud.readings;
  return (pk) => (r && !r.unread ? (r.posts || []).filter((p) => p.platformKey === pk) : []);
}

function renderTrends(page, { now }) {
  const lt = page.longTrends;
  const body = renderLongTrends(lt);
  return sectionFrame({
    id: 'trends',
    title: 'Trends',
    shared: ['last 90 days against last year'],
    body: body || quietLine('No trend yet: a metric appears once it has 180 days of history.'),
    updated: body && lt ? lt.anchor || null : null,
    now,
  });
}

/** One section of a detail page (the single-page era's renderers, unchanged). */
export function renderSection(id, aud, page, ctx, o, now) {
  const range = page.range || null;
  if (id === 'growth') return renderGrowing(page, { now, o, ctx });
  if (id === 'listeners') return renderListeners(page, { now, o });
  // Trends has its own tile and page now; it is no longer drawn under the charts.
  if (id === 'overtime') return renderOverTime(page, { now, o, postsFor: postsForOf(aud), trends: false });
  if (id === 'trends') return renderTrends(page, { now });
  if (id === 'who') return renderWho(page, { now, o, ctx });
  if (id === 'where') {
    return renderWhere(aud, {
      geoPlat: ctx && ctx.exploreAudGeoPlat ? String(ctx.exploreAudGeoPlat) : null,
      mode: _view.whereMode,
      stopKey: _view.whereStopKey,
      stopAt: _view.whereStopAt,
      cmpAt: _view.whereCmpAt,
      song: _view.whereSong,
      rangeFrom: range ? range.from : null,
    }, { o });
  }
  if (id === 'arrive') return renderArrive(aud, { range, o });
  if (id === 'say') return renderSay(aud, { o });
  return '';
}

registerSegmentBody('audience', (vm, ctx) => {
  const aud = (vm && vm.audience) || null;
  if (!aud) {
    _render = null;
    // perf-17: a read IN FLIGHT is not a read that never happened. While the
    // route load runs, draw the route skeleton — which is also the marker that
    // lets app.js paint this artist's last settled Audience page (stale-marked)
    // in its place. The notice below is only for a read that has settled
    // without a record.
    if ((ctx && ctx.routeLoading) || audienceReadInFlight()) return routeSkeleton({ archetype: 'kpi-chart' });
    return routeAbsence(noData(
      'The audience record has not been read for this screen yet.',
      'Nothing is drawn until the follower, demographics and geography reads land. This is a '
      + 'read that has not happened, not an audience of zero.',
    ));
  }
  // An artist switch clears this screen's own view state (§5.5 States).
  const sig = artistSig(aud);
  if (sig !== _view.artistSig) {
    _view.artistSig = sig;
    _view.whereMode = 'places';
    _view.whereStopKey = null;
    _view.whereStopAt = null;
    _view.whereCmpAt = null;
    _view.whereSong = null;
    _returnTile = null;
  }
  const rawPersona = ctx && ctx.exploreAudPersona ? String(ctx.exploreAudPersona) : 'all';
  const known = rawPersona === 'all' || personaSummary(aud).some(([n]) => n === rawPersona)
    || (aud.accounts || []).some((a) => (a.persona || NOPERSONA) === rawPersona);
  const persona = known ? rawPersona : 'all';
  const now = nowIso(ctx);
  const o = { now };
  const page = pageFor(aud, persona, audWindowOf(_view.windowId).id, now);
  const detail = ctx && AUD_DETAIL_IDS.indexOf(ctx.audienceSection) >= 0 ? ctx.audienceSection : null;

  // Focus follows the page: a detail just opened → its title; the overview
  // back from a detail → the tile the reader came from.
  if (detail && detail !== _shownDetail) _focusHead = true;
  // (Only straight back from that page — an arrival from elsewhere in the app
  // keeps the app's own focus.)
  if (!detail && _shownDetail && typeof document !== 'undefined'
    && document.querySelector('[data-aud-root][data-aud-view="detail"]')) _returnTile = _shownDetail;
  // A new page (not a repaint of the same one) gets a new generation, so its
  // wiring never mistakes the outgoing page's root for its own.
  if (detail !== _shownDetail || !_gen) _gen += 1;
  _shownDetail = detail;
  _render = { aud, ctx, page, o, now, detail };
  wireSoon();

  if (!detail) {
    const model = buildAudienceOverview(page, aud, { o, geoPlat: ctx && ctx.exploreAudGeoPlat ? String(ctx.exploreAudGeoPlat) : null });
    return `<div class="aud aud--overview" data-aud-root data-aud-gen="${_gen}" data-aud-view="overview" data-window="${e(page.windowId)}">`
      + overviewHeader(aud, persona, page, model, o, now)
      + renderOverviewGrid(model)
      + '</div>';
  }
  const def = AUD_DETAILS.find((d) => d.id === detail);
  const sections = def.sections.map((id) => renderSection(id, aud, page, ctx, o, now)).join('');
  // The pinned toolbar of the Followers charts makes a detail a HARD
  // scroll-edge view (§2.5), as the single page was.
  return `<div class="aud aud--detail" data-aud-root data-aud-gen="${_gen}" data-aud-view="detail" data-aud-detail="${e(detail)}" data-scroll-edge="hard" data-window="${e(page.windowId)}">`
    + detailHeader(def, aud, persona, page, o)
    + `<div class="aud-page aud-page--detail${def.sections.length === 1 ? ' is-solo' : ''}">${sections}</div>`
    + '</div>';
});

// ── wiring (DOM only; a no-op in Node) ──────────────────────────────────────

let _docWired = false;


// The page's html is returned now but may reach the DOM a frame or two later:
// a screen change commits inside a view transition, whose update runs after
// the old frame is captured. A single rAF could look before the page landed.
// Keep looking for a short while.
const WIRE_TRIES = 60;
function wireSoon(tries = 0) {
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    if (wirePage() === 'absent' && tries < WIRE_TRIES) wireSoon(tries + 1);
  });
}

// A page change can commit inside a view transition (the card → detail
// morph), whose update lands AFTER the old page has been looked at: the old,
// already-wired root is still in the DOM for a frame or more. So the wiring
// waits for THIS render's root (its data-aud-gen), never just any root.
function wirePage() {
  if (typeof document === 'undefined') return 'done';
  const mine = document.querySelector(`[data-aud-root][data-aud-gen="${_gen}"]`);
  if (!mine) return 'absent';
  if (mine.hasAttribute('data-aud-wired')) return 'done';
  const root = mine;
  root.setAttribute('data-aud-wired', '1');
  wireDocument();
  if (_ro) _ro.disconnect();   // the previous page's sections are gone
  const r = _render;
  writeHash(r ? r.detail : null);
  if (r && r.detail) {
    fitOverTime(null);
    markJumpNotes(root);
    if (_focusHead) {
      _focusHead = false;
      const h = root.querySelector('#aud-detail-title');
      if (h && typeof h.focus === 'function') h.focus({ preventScroll: true });
    }
  } else if (_returnTile) {
    const id = _returnTile;
    _returnTile = null;
    const tile = root.querySelector(`[data-aud-open="${id}"]`);
    if (tile && typeof tile.focus === 'function') tile.focus();
  }
  return 'done';
}

function inField(t) {
  const tag = t && t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!(t && t.isContentEditable);
}

/**
 * ⌥1–⌥7 open the tiles on the overview: the key presses the tile's own button,
 * so it travels the same delegated action (and the same history entry) as a
 * click. A detail page has no tiles; ⌘[ returns to them.
 */
function onKey(ev) {
  if (!ev.altKey || ev.metaKey || ev.ctrlKey || ev.shiftKey || inField(ev.target)) return;
  const m = /^Digit([1-7])$/.exec(ev.code || '');
  if (!m) return;
  const d = AUD_DETAILS.find((x) => x.key === m[1]);
  const tile = d ? document.querySelector(`[data-aud-root] [data-aud-open="${d.id}"]`) : null;
  if (!tile) return;
  ev.preventDefault();
  tile.focus();
  tile.click();
}

// ── Followers over time: charts drawn at their measured width ──────────────
//
// The small multiples are laid out by CSS (one grid per group, never ragged)
// and each column's width is only known once the grid is in the page. Every
// panel's chart is therefore REDRAWN by the kernel at its column's measured
// width, so its SVG is shown 1:1 — axis type stays 12px in a 5-up group, a
// 2-up group, at 1280 and at 3440 (§4.8, §6) — and again whenever the column
// width changes (a ResizeObserver per section). The same pass places the
// "first reading as followers" label on its mark, and takes the kernel's
// muted-stretch label ("earlier", "page likes") off the plot when it would
// run into the y-axis figures or the first-reading label: the ↻ chip and the
// panel footer still name that stretch.
let _ro = null;

function panelOf(pk) {
  const r = _render;
  const groups = r && r.page.overTime && r.page.overTime.groups ? r.page.overTime.groups : [];
  for (const g of groups) {
    const p = g.panels.find((x) => x.platformKey === pk);
    if (p) return p;
  }
  return null;
}

const MUTED_NOUNS = new Set(Object.values(AUD_SOURCE_NOUNS));

function overlaps(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * A ↻ chip wider than the whole chart (a narrow 5-up column at 1280) would
 * spill over the next panel. It keeps its glyph, centred on its rule, and its
 * words move to the chip's <title>; the footer names the switch in words.
 */
function compactChips(svg) {
  const vb = svg.viewBox && svg.viewBox.baseVal;
  const W = vb && vb.width ? vb.width : 0;
  if (!W) return;
  const rules = Array.from(svg.querySelectorAll('line[stroke="var(--text)"]'))
    .map((l) => parseFloat(l.getAttribute('x1'))).filter(Number.isFinite);
  for (const g of svg.querySelectorAll('g.ck-chip')) {
    const rect = g.querySelector('rect');
    const text = g.querySelector('text');
    if (!rect || !text) continue;
    const x = parseFloat(rect.getAttribute('x'));
    const w = parseFloat(rect.getAttribute('width'));
    if (!(x < 0 || x + w > W)) continue;
    const rx = rules.length ? rules.reduce((a, b) => (Math.abs(b - (x + w / 2)) < Math.abs(a - (x + w / 2)) ? b : a)) : W - 12;
    const cx = Math.max(1, Math.min(W - 23, rx - 11));
    rect.setAttribute('x', String(cx));
    rect.setAttribute('width', '22');
    const glyph = Array.from(g.children).find((c) => c !== rect && c !== text && c.tagName.toLowerCase() === 'g');
    if (glyph) {
      const m = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(glyph.getAttribute('transform') || '');
      if (m) glyph.setAttribute('transform', `translate(${cx + 6} ${m[2]})`);
    }
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = text.textContent;
    g.appendChild(title);
    text.setAttribute('display', 'none');
    g.setAttribute('data-aud-compact', '1');
  }
}

/**
 * Places the "first reading as followers" label beside its mark, on the side
 * that covers no reading, axis figure or chip (it wraps to two lines when one
 * does not fit), and takes the kernel's muted-stretch label off the plot when
 * it would run into the y-axis figures or into that label.
 */
export function tidyPanel(box) {
  // 2026-09-27 optimize-16 w2c: a panel holds two faces (weekly bars, the
  // running-total line); the chips and the first-reading label belong to the
  // line, and are measured only while it is shown.
  const lineFace = box && box.querySelector('[data-wk-face="total"]');
  const svg = box && (lineFace ? lineFace.querySelector('svg.ck-svg') : box.querySelector('svg.ck-svg'));
  if (!svg) return;
  if (lineFace && lineFace.hidden) {
    const f0 = box.querySelector('.aud-panel__first');
    if (f0) f0.hidden = true;
    return;
  }
  compactChips(svg);
  const padB = parseFloat(svg.getAttribute('data-pad-b'));
  const padT = parseFloat(svg.getAttribute('data-pad-t'));
  let gutter = -Infinity;
  const muted = [];
  for (const t of svg.querySelectorAll('text')) {
    const y = parseFloat(t.getAttribute('y'));
    const anchor = t.getAttribute('text-anchor');
    const fill = t.getAttribute('fill');
    if (anchor === 'end' && fill === 'var(--text-3)' && Number.isFinite(y) && (!Number.isFinite(padB) || y <= padB + 6)) {
      gutter = Math.max(gutter, parseFloat(t.getAttribute('x')) || 0);
    } else if (anchor === 'end' && fill === 'var(--text-2)' && MUTED_NOUNS.has(String(t.textContent || '').trim())) {
      muted.push(t);
    }
  }
  for (const t of muted) {
    t.removeAttribute('display');
    let bb = null;
    try { bb = t.getBBox(); } catch (_) { bb = null; }
    if (bb && Number.isFinite(gutter) && bb.x < gutter + 6) t.setAttribute('display', 'none');
  }
  const first = box.querySelector('.aud-panel__first');
  if (!first) return;
  const iso = first.getAttribute('data-aud-first');
  const hit = iso ? svg.querySelector(`circle.chart-hit[data-iso="${iso}"]`) : null;
  if (!hit) { first.hidden = true; return; }
  const bRect = box.getBoundingClientRect();
  const sRect = svg.getBoundingClientRect();
  const ox = sRect.left - bRect.left;
  const oy = sRect.top - bRect.top;
  const cx = ox + parseFloat(hit.getAttribute('cx'));
  const cy = oy + parseFloat(hit.getAttribute('cy'));
  // The plot, in box coordinates: right of the y figures, under the chips.
  const plotL = ox + (Number.isFinite(gutter) ? gutter + 6 : 0);
  const plotR = ox + sRect.width;
  const plotT = oy + (Number.isFinite(padT) ? padT : 0);
  const plotB = oy + (Number.isFinite(padB) ? padB : sRect.height);
  // Obstacles: every reading's mark and every visible figure or chip.
  const obs = [];
  for (const c of svg.querySelectorAll('circle.chart-hit')) {
    if (c === hit) continue;
    const x = ox + parseFloat(c.getAttribute('cx'));
    const y = oy + parseFloat(c.getAttribute('cy'));
    obs.push({ left: x - 3, right: x + 3, top: y - 3, bottom: y + 3 });
  }
  for (const t of svg.querySelectorAll('text, g.ck-chip rect')) {
    if (t.getAttribute('display') === 'none' || muted.indexOf(t) >= 0) continue;
    const r = t.getBoundingClientRect();
    if (!r.width) continue;
    obs.push({ left: r.left - bRect.left, right: r.right - bRect.left, top: r.top - bRect.top, bottom: r.bottom - bRect.top });
  }
  const mutedBoxes = muted.filter((t) => t.getAttribute('display') !== 'none').map((t) => {
    const r = t.getBoundingClientRect();
    return { left: r.left - bRect.left, right: r.right - bRect.left, top: r.top - bRect.top, bottom: r.bottom - bRect.top };
  });
  // The ↻ rule is a soft obstacle too: the label may cross it only when no
  // free spot exists.
  const ruleBoxes = Array.from(svg.querySelectorAll('line[stroke="var(--text)"]')).map((l) => {
    const r = l.getBoundingClientRect();
    return { left: r.left - bRect.left - 1, right: r.right - bRect.left + 1, top: r.top - bRect.top, bottom: r.bottom - bRect.top };
  });
  first.hidden = false;
  let best = null;
  for (const wrap of [false, true]) {
    first.classList.toggle('is-wrapped', wrap);
    const lw = first.offsetWidth;
    const lh = first.offsetHeight;
    const cands = [
      [cx + 4 - lw, cy + 8], [cx + 4 - lw, cy - 8 - lh], [cx - 10 - lw, cy - lh / 2],
      [cx - 8, cy + 8], [cx - 8, cy - 8 - lh], [cx + 10, cy - lh / 2],
    ];
    for (const [l0, t0] of cands) {
      const l = Math.max(plotL, Math.min(l0, plotR - lw));
      const t = Math.max(plotT, Math.min(t0, plotB - lh));
      const r = { left: l, right: l + lw, top: t, bottom: t + lh };
      const covers = r.left <= cx + 4 && r.right >= cx - 4 && r.top <= cy + 4 && r.bottom >= cy - 4;
      // A muted-stretch label is a soft obstacle: it gives way when nothing
      // better exists, but a free spot beside it wins.
      let score = obs.reduce((n, o) => n + (overlaps(r, o) ? 1 : 0), 0) + (covers ? 50 : 0) + (wrap ? 0.5 : 0)
        + mutedBoxes.reduce((n, o) => n + (overlaps(r, o) ? 0.6 : 0), 0)
        + ruleBoxes.reduce((n, o) => n + (overlaps(r, o) ? 0.4 : 0), 0)
        + (lw > plotR - plotL ? 20 : 0);
      if (!best || score < best.score) best = { score, l, t, wrap };
    }
    if (best && best.score < 0.5) break;
  }
  first.classList.toggle('is-wrapped', !!best.wrap);
  first.style.left = `${Math.round(best.l)}px`;
  first.style.top = `${Math.round(best.t)}px`;
  const fr = first.getBoundingClientRect();
  for (const t of muted) {
    if (t.getAttribute('display') === 'none') continue;
    if (overlaps(fr, t.getBoundingClientRect())) t.setAttribute('display', 'none');
  }
}

/** Redraws every Followers-over-time chart at its column's measured width. */
export function fitOverTime(scope) {
  const r = _render;
  if (!r || typeof document === 'undefined') return;
  const root = document.querySelector('[data-aud-root]');
  if (!root) return;
  const sec = scope && scope.matches && scope.matches('[data-aud-section="overtime"]')
    ? scope : root.querySelector('[data-aud-section="overtime"]');
  if (!sec || sec.classList.contains('is-lazy')) return;
  const ot = r.page.overTime;
  if (!ot || !ot.groups) return;
  const height = (root.clientWidth || 0) >= PANEL_WIDE_AT ? PANEL_H_WIDE : PANEL_H;
  const postsFor = postsForOf(r.aud);
  for (const box of sec.querySelectorAll('.aud-panel__chart[data-aud-fit]')) {
    const w = Math.floor(box.clientWidth);
    if (!w) continue;
    // 2026-09-27 w2c: the face shown is part of the key, so the switch draws
    // the face that was left as a placeholder.
    const key = `${w}x${height}x${weeklyMode('followers')}`;
    if (box.getAttribute('data-aud-fit') === key) continue;
    const art = box.closest('[data-aud-panel]');
    const panel = panelOf(art ? art.getAttribute('data-aud-panel') : null);
    if (!panel) continue;
    const first = box.querySelector('.aud-panel__first');
    box.innerHTML = panelChart(panel, {
      range: ot.range, posts: panelPosts(panel, ot.range, postsFor), now: r.now, width: w, height,
    });
    if (first) (box.querySelector('[data-wk-face="total"]') || box).appendChild(first);
    box.setAttribute('data-aud-fit', key);
    tidyPanel(box);
  }
  if (typeof ResizeObserver === 'function' && !sec.hasAttribute('data-aud-ro')) {
    sec.setAttribute('data-aud-ro', '1');
    if (!_ro) {
      let raf = 0;
      _ro = new ResizeObserver(() => {
        if (raf) return;
        raf = requestAnimationFrame(() => { raf = 0; fitOverTime(null); });
      });
    }
    _ro.observe(sec);
  }
}

// ── jump-card notes (§4.5 •••): local, per Mac, never the claim's wording ──
const JUMP_NOTES_KEY = 'sa_jump_notes';
const JUMP_NOTE_WORDS = Object.freeze({
  'looks-right': 'The count looks right',
  'counting-glitch': 'Looks like a counting glitch',
});

function readJumpNotes() {
  try {
    const raw = globalThis.localStorage ? globalThis.localStorage.getItem(JUMP_NOTES_KEY) : null;
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) {
    return {};
  }
}

function writeJumpNote(id, note) {
  try {
    if (!globalThis.localStorage) return false;
    const all = readJumpNotes();
    all[id] = note;
    globalThis.localStorage.setItem(JUMP_NOTES_KEY, JSON.stringify(all));
    return true;
  } catch (_) {
    return false;
  }
}

/** Marks each jump card's chosen note (a check on the ••• item). */
function markJumpNotes(scope) {
  if (typeof document === 'undefined') return;
  const notes = readJumpNotes();
  for (const card of (scope || document).querySelectorAll('[data-aud-root] .pp-jump[id], [data-aud-root] .aud-jc[id]')) {
    const picked = notes[card.id] || null;
    for (const b of card.querySelectorAll('[data-action="jump:note"]')) {
      if (b.getAttribute('data-note') === picked) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  }
}

function onScrub(ev) {
  const r = _render;
  const d = ev && ev.detail;
  if (!r || !d) return;
  const wrap = document.querySelector('[data-aud-root] [data-aud-where]');
  if (!wrap) return;
  const cur = (r.aud.geo || []).find((p) => p.platformKey === wrap.getAttribute('data-aud-where'));
  const stops = cur && cur.timeline ? cur.timeline.stops : [];
  const idx = stops.findIndex((s) => s.capturedAt === d.capturedAt);
  if (idx < 0) return;
  _view.whereStopKey = cur.timeline.key;
  _view.whereStopAt = d.capturedAt;
  const cmpAt = wrap.getAttribute('data-aud-cmp') || null;
  const cmpIdx = cmpAt ? stops.findIndex((s) => s.capturedAt === cmpAt) : -1;
  const lists = wrap.querySelector('[data-aud-geo-lists]');
  if (!lists) return;
  const tpl = document.createElement('template');
  tpl.innerHTML = whereLists(cur, idx, cmpIdx, r.o);
  const fresh = tpl.content.firstElementChild;
  if (fresh) lists.replaceWith(fresh);
}

/**
 * vatTable(table, o) — the markup of a group's "View as table", from the
 * adapter's VM (overTimeTable): no union, sorting or lookup happens here.
 */
function vatTable(table, o) {
  const head = '<tr><th scope="col">Date</th>' + table.columns.map((c) => `<th scope="col" class="r">${e(c)}</th>`).join('') + '</tr>';
  const rows = table.rows.map((row) => `<tr><th scope="row">${e(fmtDay(row.date, o))}</th>`
    + row.cells.map((c) => `<td class="r n">${c.absent ? `<span class="aud-vat__na">${e(c.text)}</span>` : e(c.text)}</td>`).join('')
    + '</tr>').join('');
  return `<div class="aud-vat__scroll" data-scroll-preserve="aud-vat-${e(table.caption || '')}"><table><caption class="pp-vh">${e(table.caption)}</caption><thead>${head}</thead><tbody>${rows}</tbody></table></div>`
    + '<p class="aud-note">— means no reading that day (not zero). ≈ marks a reading the platform rounded.</p>';
}

/** "View as table" for a small-multiples group, built only when opened. */
function onToggle(ev) {
  const d = ev.target;
  if (!d || !d.matches || !d.matches('details.aud-vat') || !d.open) return;
  const body = d.querySelector('.aud-vat__body');
  if (!body || body.childElementCount) return;
  const r = _render;
  const key = d.getAttribute('data-aud-table');
  const g = r && r.page.overTime && r.page.overTime.groups ? r.page.overTime.groups.find((x) => x.key === key) : null;
  if (!g || !g.table) return;
  body.innerHTML = vatTable(g.table, r.o);
}

function wireDocument() {
  if (_docWired || typeof document === 'undefined') return;
  _docWired = true;
  document.addEventListener('keydown', onKey);
  document.addEventListener('wscrub:change', onScrub);
  document.addEventListener('toggle', onToggle, true);
  // 2026-09-27 optimize-16 w2c: the Followers-over-time switch (weekly bars /
  // running total) shows the line face; its chips and label are placed now.
  document.addEventListener('weekly:mode', () => {
    const sec = document.querySelector('[data-aud-root] [data-aud-section="overtime"]');
    if (!sec) return;
    fitOverTime(sec);
    for (const box of sec.querySelectorAll('.aud-panel__chart')) tidyPanel(box);
  });
}

// ── delegated actions (route-scoped to Explore; dispatched by app.js) ──────

function repaint(state) {
  if (state && typeof state._render === 'function') state._render();
}

/**
 * openDetail(state, id) — a tile's detail page, through the drill helper: a
 * breadcrumb frame, the seed (`audienceSection`) applied after navigateTo's
 * clear block, a Back/Forward entry, and the card → detail morph.
 */
export function openDetail(state, id) {
  const d = AUD_DETAILS.find((x) => x.id === audienceDetailFor(id));
  if (!d || !state) return undefined;
  return drillTo(state, {
    level: 'entity',
    label: d.label,
    route: 'explore',
    seed: { exploreSeg: 'audience', audienceSection: d.id },
    anchorId: d.id,
  });
}

/**
 * closeDetail(state) — back to the overview. When the entry behind this one
 * IS the overview, it is a real history Back (so Forward re-opens the page);
 * otherwise (a deep link opened the page) it navigates to the overview.
 */
export function closeDetail(state) {
  if (!state) return undefined;
  const rerenderWithLoad = () => (typeof state._rerenderWithLoad === 'function' ? state._rerenderWithLoad() : undefined);
  const h = state.routeHistory;
  const prev = h && Array.isArray(h.stack) ? h.stack[h.index - 1] : null;
  if (prev && prev.route === 'explore' && prev.detail == null && canGoBack(state)) {
    return historyBack(state, { rerenderWithLoad });
  }
  return navigateTo(state, 'explore', {
    afterClear: (s) => { s.exploreSeg = 'audience'; },
    rerenderWithLoad,
  });
}

registerRouteActions('explore', {
  'aud:open': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const id = target && target.dataset ? target.dataset.detail : null;
    if (AUD_DETAIL_IDS.indexOf(id) < 0) return undefined;
    return openDetail(state, id);
  },
  'aud:back': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    return closeDetail(state);
  },
  // The single-page era's section link (`data-sec` = a section id): it now
  // opens the detail page that holds the section.
  'aud:section': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const id = target && target.dataset ? target.dataset.sec : null;
    if (!audienceDetailFor(id)) return undefined;
    return openDetail(state, id);
  },
  // Export (round 4): the page's own print layout (@media print in
  // 22-explore-aud.css), which the system dialog can save as a PDF.
  'aud:export': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
  },
  'aud:window': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    if (!AUD_WINDOWS.some((w) => w.id === v)) return;
    _view.windowId = v;
    _view.whereCmpAt = null;
    repaint(state);
  },
  'aud:where-view': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    if (v !== 'places' && v !== 'song') return;
    _view.whereMode = v;
    repaint(state);
  },
  'aud:where-compare': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    if (!v) return;
    _view.whereCmpAt = v;
    repaint(state);
  },
  'aud:where-song': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    if (!v) return;
    _view.whereSong = v;
    repaint(state);
  },
  // The jump card's ••• notes (§4.5): a local note on THIS jump, kept on this
  // Mac. Neither choice changes the wording of the claim anywhere.
  'jump:note': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return;
    const note = target && target.dataset ? target.dataset.note : null;
    const card = target && target.closest ? target.closest('.pp-jump[id], .aud-jc[id]') : null;
    if (!card || !JUMP_NOTE_WORDS[note]) return;
    const ok = writeJumpNote(card.id, note);
    const menu = target.closest('details');
    if (menu) menu.open = false;
    markJumpNotes(card.parentElement || document);
    showToast(ok ? 'success' : 'warn', ok
      ? `Noted on this Mac: “${JUMP_NOTE_WORDS[note]}”. The jump’s wording does not change.`
      : 'This Mac could not keep the note.');
  },
  // "See all comments" (say.js): Content's post table, most commented first.
  'aud:see-comments': async (target, state, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!state) return;
    let base = null;
    try {
      const mod = await import('../content/filters.js');
      base = typeof mod.initContentFilters === 'function' ? mod.initContentFilters() : null;
    } catch (_) { base = null; }
    if (!base) return;
    state.contentFilters = {
      ...base, view: 'table', sortK: 'comments', sortDir: 'desc', win: '90d', page: 1,
    };
    await navigateTo(state, 'content', {
      rerenderWithLoad: () => (typeof state._rerenderWithLoad === 'function' ? state._rerenderWithLoad() : undefined),
    });
  },
  'aud:retry': (target, state, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (state && typeof state._rerenderWithLoad === 'function') state._rerenderWithLoad();
  },
  // The jump card's one door (components/jump-card.js): the posts published
  // between the two readings, in Content, filtered to that account and the
  // smallest Content window that holds the interval.
  'jump:open-posts': async (target, state, eventType) => {
    if (eventType && eventType !== 'click') return;
    const pk = target && target.dataset ? target.dataset.platform : null;
    if (!pk || !state) return;
    const from = target.dataset.from || null;
    const to = target.dataset.to || null;
    const days = from && to ? Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) : null;
    let base = null;
    try {
      const mod = await import('../content/filters.js');
      base = typeof mod.initContentFilters === 'function' ? mod.initContentFilters() : null;
    } catch (_) { base = null; }
    if (!base) return;
    state.contentFilters = {
      ...base, accts: [pk], win: days != null && days <= 7 ? '7d' : days != null && days <= 28 ? '28d' : '90d', view: 'posts', page: 1,
    };
    await navigateTo(state, 'content', {
      rerenderWithLoad: () => (typeof state._rerenderWithLoad === 'function' ? state._rerenderWithLoad() : undefined),
    });
  },
});

/** Test seam: the per-screen view state (read-only copy). */
export function _audienceViewState() {
  return { ..._view };
}
