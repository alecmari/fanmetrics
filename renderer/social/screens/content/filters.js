// screens/content/filters.js — THE ONE SHARED FILTER STORE and the one-row
// Content toolbar (DESIGN-1.6 §5.3; optimize-16 wave 2a-1, unit 2.2,
// 2026-09-25).
//
// Filter state is ONE store, independent of the active view: switching views
// re-projects the same selections instead of resetting them.
//
// THE TOOLBAR. The page title and the Posts | Table | Calendar switch are
// the page head (view.js renderContentHead, 1.9 Plan D Content Task 1),
// above it. Under it (Task 4): one K4 filter field (the five menus Search
// captions, Scope, Type, Sort and Cards show are its tokens; filter-field.js
// maps them onto this store), its saved views, then the window line with the
// uploads count and, in the Posts view, the order as a K2 segmented; in the
// Table view the minimum threshold (renderTbar2).
//
// THE WINDOW (1.9 Plan D Content Task 3) follows the app's one scope
// (ctx.scope, the top bar): its LENGTH comes from the scope
// (contentWindowFor), and it stays anchored on the newest capture, since it
// is "the last N days of readings", not wall-clock days (decision 3). The
// Window menu is retired; syncContentWindow keeps fs.win in step.
//
// The store's `menu` field now opens only the post page's More menu
// (post-page.js); the toolbar menus are retired.
//
// Everything here is PURE: no DOM, no await, no window.api, no wall clock.
// Every mutator returns a NEW store.
//
// Counts: a menu row's number answers "how many would I have if I picked
// this", computed with all the OTHER filters applied and its own group left
// out. The Posts view counts posts (uploads grouped); Table and Calendar
// count uploads. The unit is always written next to the number.
import { escapeHtml, basePlatform as baseOf } from '../../lib.js';
import { platformName } from '../../adapters/_shared/passport.js';
import { fmtCount, fmtCompact, fmtDay } from '../../lib/passport-format.js';
import {
  contentWindows, contentHandle, CONTENT_DEFAULT_WINDOW, CONTENT_SORTS,
} from '../../adapters/content-adapter.js';
import { engOf } from './post-detail.js';
import { scopePresetOf, scopeDays } from '../../core/scope-state.js';
import { windowNeedsMore } from '../../adapters/content-adapter.js';
import { filterField, segmented, textField, morphButton, button, menu } from '../../components/kit/index.js';
import { tokensFromStore, suggestFor } from './filter-field.js';
import { fieldViewsFor } from './views.js';

export const CONTENT_VIEWS = Object.freeze(['posts', 'table', 'calendar']);

// The Posts view registers how it counts (posts, grouped) so the window and
// scope menus can say "24 posts" there and "45 uploads" elsewhere.
let _postCounter = null;
export function registerCardedCount(fn) {
  if (typeof fn === 'function') _postCounter = fn;
}

export const CARD_SHOWS = Object.freeze([
  Object.freeze({ id: 'usual', lab: 'vs usual' }),
  Object.freeze({ id: 'views', lab: 'Views' }),
  Object.freeze({ id: 'likes', lab: 'Likes' }),
]);

export function initContentFilters() {
  return {
    view: 'posts',
    persona: 'all',
    plats: [],
    accts: [],
    // Type menu: stored type labels ("Reel", "Short", "Video", "Photo", …).
    types: [],
    q: '',
    win: CONTENT_DEFAULT_WINDOW,
    // Posts view: Newest · Best vs usual · Needs attention. The default
    // follows the window (B6 #34): Best vs usual for 28 days and longer,
    // Newest for 14 days and shorter (windowOrder).
    order: windowOrder(CONTENT_DEFAULT_WINDOW),
    // Posts view: what the card chip shows.
    show: 'usual',
    // Table view (kept): raw-metric sort and the minimum threshold.
    sortK: 'date',
    sortDir: 'desc',
    thMetric: 'views',
    thStep: null,
    hideMeta: false,
    page: 1,
    // Scope menu (kept names: acctOpen/acctFocus); every other menu: `menu`.
    acctOpen: false,
    acctFocus: 0,
    menu: null,
    filtOpen: false,
  };
}

// ── predicates ──────────────────────────────────────────────────────────────

export function winDef(fs, vm) {
  if (fs && fs.win === 'custom' && Number.isFinite(fs.winDays) && fs.winDays > 0) return _customWin(fs.winDays, vm ? vm.anchor : null);
  const list = (vm && Array.isArray(vm.windows) && vm.windows.length)
    ? vm.windows
    : contentWindows(vm ? vm.anchor : null);
  return list.find((w) => w.id === (fs && fs.win)) || list.find((w) => w.id === CONTENT_DEFAULT_WINDOW) || list[list.length - 1];
}

export function passPk(fs, vm, pk) {
  if (!fs) return true;
  if (fs.persona !== 'all') {
    const of = (vm && vm.personaOf) ? vm.personaOf[pk] : undefined;
    if (of !== fs.persona) return false;
  }
  if (fs.plats.length && !fs.plats.includes(baseOf(pk))) return false;
  if (fs.accts.length && !fs.accts.includes(pk)) return false;
  return true;
}

export function passWin(fs, vm, d) {
  const w = winDef(fs, vm);
  if (!w || !w.from) return true;
  if (!d) return false;
  return d >= w.from && (!w.to || d <= w.to);
}

export function passSearch(fs, p) {
  const raw = (fs && typeof fs.q === 'string') ? fs.q.trim().toLowerCase() : '';
  if (!raw) return true;
  const hay = [p && p.caption, p && p.platformLabel, p && p.bp, p && p.pk, p && p.handle]
    .filter((v) => typeof v === 'string' && v)
    .join(' ␟ ')
    .toLowerCase();
  return hay.includes(raw);
}

export function passType(fs, p) {
  const types = _types(fs);
  if (!types.length) return true;
  return !!(p && (types.includes(p.typeLabel) || types.includes(p.cat)));
}

export function passPost(fs, vm, p) {
  return passPk(fs, vm, p.pk) && passWin(fs, vm, p.d) && passSearch(fs, p) && passType(fs, p);
}

export function visiblePosts(fs, vm) {
  const posts = (vm && Array.isArray(vm.posts)) ? vm.posts : [];
  return posts.filter((p) => passPost(fs, vm, p));
}

// ── Table view: raw-metric sort and threshold (kept) ────────────────────────

export function thValue(fs, p) {
  if (!p) return null;
  const id = (fs && fs.thMetric) || 'views';
  if (id === 'eng') return engOf(p);
  if (!p.hasMetrics) return null;
  const v = p[id];
  return (v == null || !Number.isFinite(v)) ? null : v;
}

export function passTh(fs, p) {
  if (!fs || fs.thStep == null) return true;
  const v = thValue(fs, p);
  if (v == null) return false;
  return v >= fs.thStep;
}

export function passMeta(fs, p) {
  if (!fs || !fs.hideMeta) return true;
  return !!(p && p.hasMetrics);
}

export function passTable(fs, vm, p) {
  return passPost(fs, vm, p) && passTh(fs, p) && passMeta(fs, p);
}

export const SORTLABEL = Object.freeze({
  post: 'Post', platform: 'Platform', type: 'Type', date: 'Date',
  views: 'Views', likes: 'Likes', comments: 'Comments', eng: 'Engagement rate',
});

export const CONTENT_SORT_CHIPS = Object.freeze(['date', 'views', 'likes', 'comments', 'eng']);

export const THMETRICS = Object.freeze([
  { id: 'views', lab: 'Views', noun: 'view count' },
  { id: 'likes', lab: 'Likes', noun: 'like count' },
  { id: 'comments', lab: 'Comments', noun: 'comment count' },
  { id: 'eng', lab: 'Engagement rate', noun: 'engagement rate' },
]);

export function thDef(id) {
  return THMETRICS.find((m) => m.id === id) || THMETRICS[0];
}

export function thFmt(id, v) {
  if (v == null || !Number.isFinite(v)) return '';
  if (id === 'eng') return `${(v * 100).toFixed(v * 100 < 1 ? 1 : 0)}%`;
  return fmtCompact(v) || String(v);
}

const TH_PRESET = Object.freeze({
  views: [1000, 5000, 10000, 50000],
  likes: [1000, 5000, 10000, 50000],
  comments: [1000, 5000, 10000, 50000],
  eng: [0.01, 0.03, 0.05, 0.10],
});

export function _roundThresholdUp(x) {
  if (!(x > 0)) return 1;
  const e = Math.pow(10, Math.floor(Math.log10(x)));
  const m = x / e;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * e;
}

export function contentLadder(vm, metricId) {
  const id = thDef(metricId).id;
  const posts = (vm && Array.isArray(vm.posts)) ? vm.posts : [];
  const probe = { thMetric: id, thStep: null };
  const vals = posts.map((p) => thValue(probe, p)).filter((v) => v != null);
  if (!vals.length) return [];
  const live = (t) => vals.filter((v) => v >= t).length;
  const informative = (t) => { const n = live(t); return n > 0 && n < vals.length; };
  let out = (TH_PRESET[id] || []).filter(informative);
  if (out.length < 2) {
    const srt = vals.slice().sort((a, b) => a - b);
    const qn = (f) => srt[Math.floor((srt.length - 1) * f)];
    const cand = [0.5, 0.75, 0.9, 0.97].map((f) => (
      id === 'eng' ? Math.round(qn(f) * 1000) / 1000 : _roundThresholdUp(qn(f))
    ));
    out = cand.filter((t, i) => cand.indexOf(t) === i && informative(t));
  }
  return out.slice(0, 4);
}

const _types = (fs) => ((fs && Array.isArray(fs.types)) ? fs.types : []);

export function filtering(fs) {
  if (!fs) return false;
  // The window is the scope's (Task 3), not a filter: Clear never moves it.
  return fs.persona !== 'all' || fs.plats.length > 0 || fs.accts.length > 0
    || !!(fs.q && fs.q.trim()) || _types(fs).length > 0;
}

export function activeCount(fs) {
  if (!fs) return 0;
  let n = 0;
  if (fs.persona !== 'all') n += 1;
  n += fs.plats.length + fs.accts.length + _types(fs).length;
  if (fs.q && fs.q.trim()) n += 1;
  if (fs.thStep != null) n += 1;
  if (fs.hideMeta) n += 1;
  return n;
}

/** facet(fs, vm, exclude, extra) → uploads matching every filter but `exclude`. */
export function facet(fs, vm, exclude, extra) {
  return _facetList(fs, vm, exclude, extra).length;
}

function _facetList(fs, vm, exclude, extra) {
  const posts = (vm && Array.isArray(vm.posts)) ? vm.posts : [];
  const out = [];
  for (const p of posts) {
    if (exclude !== 'persona' && exclude !== 'scope' && fs.persona !== 'all'
      && ((vm.personaOf || {})[p.pk] !== fs.persona)) continue;
    if (exclude !== 'plat' && exclude !== 'scope' && fs.plats.length && !fs.plats.includes(p.bp)) continue;
    if (exclude !== 'acct' && exclude !== 'scope' && fs.accts.length && !fs.accts.includes(p.pk)) continue;
    if (exclude !== 'win' && !passWin(fs, vm, p.d)) continue;
    if (exclude !== 'type' && !passType(fs, p)) continue;
    if (!passSearch(fs, p)) continue;
    if (extra && !extra(p)) continue;
    out.push(p);
  }
  return out;
}

/** countFor(fs, vm, uploads) → { n, unit } — posts in the Posts view, uploads elsewhere. */
export function countFor(fs, vm, uploads) {
  if (fs && fs.view === 'posts' && _postCounter) {
    const n = _postCounter(uploads, vm);
    return { n, unit: n === 1 ? 'post' : 'posts' };
  }
  const n = uploads.length;
  return { n, unit: n === 1 ? 'upload' : 'uploads' };
}

// ── mutators ────────────────────────────────────────────────────────────────

const _toggle = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const _closed = { acctOpen: false, menu: null, filtOpen: false };

export function setView(fs, view) {
  if (!CONTENT_VIEWS.includes(view) || fs.view === view) return fs;
  return { ...fs, view, ..._closed };
}

export function setPersona(fs, vm, id) {
  const next = (fs.persona === id) ? 'all' : id;
  const personaOf = (vm && vm.personaOf) || {};
  const accts = next === 'all' ? fs.accts : fs.accts.filter((pk) => personaOf[pk] === next);
  return { ...fs, persona: next, accts, page: 1 };
}

export function togglePlat(fs, bp) {
  const plats = _toggle(fs.plats, bp);
  const accts = plats.length ? fs.accts.filter((pk) => plats.includes(baseOf(pk))) : fs.accts;
  return { ...fs, plats, accts, page: 1 };
}

export function toggleType(fs, id) {
  return { ...fs, types: _toggle(_types(fs), id), page: 1 };
}

export function clearTypes(fs) {
  return { ...fs, types: [], page: 1 };
}

export function setFiltMenu(fs, open) {
  return { ...fs, filtOpen: !!open, acctOpen: open ? false : fs.acctOpen, menu: open ? null : fs.menu };
}

/** setMenu(fs, id|null) — one toolbar menu open at a time. */
export function setMenu(fs, id) {
  const next = id && fs.menu !== id ? id : null;
  return { ...fs, menu: next, acctOpen: false, filtOpen: false };
}

export function toggleAcct(fs, pk) {
  return { ...fs, accts: _toggle(fs.accts, pk), page: 1 };
}

export function allAccts(fs) {
  return { ...fs, accts: [], plats: [], persona: 'all', acctFocus: 0, page: 1 };
}

// B6 #34: the window decides the default order and whether the dot strip
// shows. 28 days and longer ('life' is all of it) → Best vs usual + the dot
// strip; 14 days and shorter → Newest first, no strip. Each helper takes a
// window id ('7d' | '28d' | '90d' | 'life') or a window { key, days }
// (contentWindowFor; a custom range carries its own length).
const WIN_DAYS = Object.freeze({ '7d': 7, '28d': 28, '90d': 90, life: Infinity });
export function windowDays(id) {
  if (id && typeof id === 'object') {
    if (id.key === 'life') return Infinity;
    return Number.isFinite(id.days) ? id.days : windowDays(id.key);
  }
  return Object.prototype.hasOwnProperty.call(WIN_DAYS, id) ? WIN_DAYS[id] : null;
}
export function windowOrder(id) {
  const d = windowDays(id);
  return d != null && d >= 28 ? 'best' : 'newest';
}
export function windowShowsStrip(id) {
  const d = windowDays(id);
  return d != null && d >= 28;
}

/** fsWindow(fs) → { key, days }: the store's window (a custom one with its length). */
export function fsWindow(fs) {
  const key = (fs && fs.win) || CONTENT_DEFAULT_WINDOW;
  if (key === 'custom') return { key, days: fs && Number.isFinite(fs.winDays) ? fs.winDays : null };
  const d = windowDays(key);
  return { key, days: d === Infinity ? null : d };
}

const DAY_MS = 86400000;
const _addDay = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

function _customWin(days, anchor) {
  const a = /^\d{4}-\d{2}-\d{2}$/.test(String(anchor || '')) ? anchor : null;
  return {
    id: 'custom',
    lab: `${days} days`,
    days,
    from: a ? _addDay(a, -(days - 1)) : null,
    to: a,
    disabled: !a,
    reason: null,
    desc: a ? `the ${days} days ending ${a}` : `the last ${days} days`,
  };
}

/**
 * contentWindowFor(scope) → { key: '7d'|'28d'|'90d'|'life'|'custom', days }.
 * The scope's length (decision 3): 7d → 7d, 28d → 28d, 90d → 90d, All →
 * life (days null), a custom range → custom with its day count (both end
 * days counted); no scope → the 28-day default.
 */
export function contentWindowFor(scope) {
  const p = scopePresetOf(scope);
  if (!p) return { key: CONTENT_DEFAULT_WINDOW, days: WIN_DAYS[CONTENT_DEFAULT_WINDOW] };
  if (p === 'all') return { key: 'life', days: null };
  if (p !== 'custom') return { key: p, days: WIN_DAYS[p] };
  const d = scopeDays(scope);
  if (!d || !d.from) return { key: 'life', days: null };
  const days = Math.round((Date.parse(`${d.to}T00:00:00Z`) - Date.parse(`${d.from}T00:00:00Z`)) / DAY_MS) + 1;
  return { key: 'custom', days: Math.max(1, days) };
}

function _scopeKey(scope) {
  const p = scopePresetOf(scope);
  if (p !== 'custom') return p || 'none';
  const d = scopeDays(scope);
  return `custom:${d ? d.from : ''}:${d ? d.to : ''}`;
}

/**
 * syncContentWindow(fs, scope) → the store with its window following the
 * scope. Changes nothing while the scope is the one last synced (so a post
 * opened from elsewhere may widen the window until the scope moves). An order
 * the person chose is kept; an order that was the old window's default moves
 * to the new window's default.
 */
export function syncContentWindow(fs, scope) {
  if (!fs) return fs;
  const key = _scopeKey(scope);
  if (fs.winScope === key) return fs;
  const w = contentWindowFor(scope);
  const keepOrder = fs.order && fs.order !== windowOrder(fsWindow(fs));
  return {
    ...fs,
    win: w.key,
    winDays: w.key === 'custom' ? w.days : null,
    winScope: key,
    order: keepOrder ? fs.order : windowOrder(w),
    page: 1,
  };
}

const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
function _dayWords(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : null;
}

/**
 * windowLine(w, anchor) → the window in one plain line, anchored on the
 * newest capture: "Last 28 days of readings, ending Nov 14 (the newest
 * capture)", "Every reading, through Nov 14 (the newest capture)".
 */
export function windowLine(w, anchor) {
  const end = _dayWords(anchor);
  const days = windowDays(w);
  if (days === Infinity || (w && w.key === 'life')) {
    return end ? `Every reading, through ${end} (the newest capture)` : 'Every reading saved in the app';
  }
  const n = Number.isFinite(days) ? days : WIN_DAYS[CONTENT_DEFAULT_WINDOW];
  return end
    ? `Last ${n} days of readings, ending ${end} (the newest capture)`
    : `Last ${n} days of readings (no capture date is on record yet)`;
}

/** setWin(fs, id) — the store's window by id (a widened post reveal; tests). */
export function setWin(fs, id) {
  return { ...fs, win: id, winDays: null, order: windowOrder(id), page: 1, menu: null };
}

export function setOrder(fs, id) {
  const ok = CONTENT_SORTS.some((s) => s.id === id);
  return ok ? { ...fs, order: id, menu: null } : fs;
}

export function setShow(fs, id) {
  const ok = CARD_SHOWS.some((s) => s.id === id);
  return ok ? { ...fs, show: id, menu: null } : fs;
}

export function setSearch(fs, q) {
  const next = typeof q === 'string' ? q : '';
  if ((fs.q || '') === next) return fs;
  return { ...fs, q: next, page: 1 };
}

export function resetFilters(fs) {
  const base = initContentFilters();
  return {
    ...fs,
    persona: base.persona,
    plats: base.plats,
    accts: base.accts,
    types: base.types,
    // The window follows the scope (Task 3): Clear leaves it, and the order
    // goes back to that window's default.
    order: windowOrder(fsWindow(fs)),
    q: base.q,
    thStep: base.thStep,
    hideMeta: base.hideMeta,
    page: 1,
    ..._closed,
  };
}

export function setAcctMenu(fs, open, focus) {
  return {
    ...fs,
    acctOpen: !!open,
    acctFocus: Number.isFinite(focus) ? focus : fs.acctFocus,
    menu: open ? null : fs.menu,
    filtOpen: open ? false : !!fs.filtOpen,
  };
}

// ── words ───────────────────────────────────────────────────────────────────

function _platLabel(bp) {
  return platformName(bp) || String(bp || '');
}

function _acctName(vm, pk) {
  const h = contentHandle(vm, pk);
  return `${_platLabel(baseOf(pk))}${h ? ` @${h.replace(/^@/, '')}` : ''}`;
}

/**
 * scopeWords(fs, vm) → the scope in plain words, the same everywhere:
 *   "All accounts · both names" · "MrSynthman only · 4 accounts" ·
 *   "Instagram @eliasthornemusic" · "3 accounts"
 */
export function scopeWords(fs, vm) {
  const personas = (vm && Array.isArray(vm.personas)) ? vm.personas : [];
  const names = personas.length === 2 ? 'both names' : (personas.length > 2 ? `all ${personas.length} names` : null);
  if (fs.accts.length === 1) return _acctName(vm, fs.accts[0]);
  if (fs.accts.length > 1) return `${fs.accts.length} accounts`;
  if (fs.persona !== 'all') {
    const p = personas.find((x) => x.id === fs.persona);
    const n = (vm && vm.accounts ? vm.accounts : []).filter((pk) => (vm.personaOf || {})[pk] === fs.persona).length;
    return `${p ? p.name : 'One name'} only · ${n} account${n === 1 ? '' : 's'}`;
  }
  if (fs.plats.length === 1) return `${_platLabel(fs.plats[0])} accounts`;
  return names ? `All accounts · ${names}` : 'All accounts';
}

/** honestyNote(fs, vm) → what the counts cover, one line. */
export function honestyNote(fs, vm) {
  const parts = [];
  const hidden = vm ? vm.hidden : null;
  parts.push(hidden == null
    ? 'older posts not countable'
    : (hidden === 0 ? 'every saved post loaded' : `${fmtCount(hidden)} older uploads not loaded yet`));
  if (filtering(fs) && vm && Array.isArray(vm.posts)) {
    parts.push(`${fmtCount(vm.posts.length - visiblePosts(fs, vm).length)} hidden by the filters`);
  }
  return parts.join(' · ');
}

function _thresholdGroup(fs, vm) {
  const md = thDef(fs.thMetric);
  const mchips = THMETRICS.map((m) => {
    const on = md.id === m.id;
    return `<span class="schip${on ? ' on' : ''}" data-action="thmetric" data-m="${escapeHtml(m.id)}"`
      + ` role="button" tabindex="0" aria-pressed="${on}"`
      + ` title="${escapeHtml(`Judge the minimum on captured ${m.noun}.`)}">${escapeHtml(m.lab)}</span>`;
  }).join('');
  const label = '<span class="flabel">At least</span>';
  const rungs = contentLadder(vm, md.id);
  const stepsInner = rungs.map((t) => {
    const on = fs.thStep === t;
    const title = `Keep uploads whose captured ${md.noun} is at least ${thFmt(md.id, t)}. `
      + `Uploads with no ${md.noun} captured are left out and counted.`;
    return `<span class="schip${on ? ' on' : ''}" data-action="thstep" data-v="${escapeHtml(String(t))}"`
      + ` role="button" tabindex="0" aria-pressed="${on}" title="${escapeHtml(title)}">`
      + `${escapeHtml(thFmt(md.id, t))}+</span>`;
  }).join('');
  const anyChip = `<span class="schip${fs.thStep == null ? ' on' : ''}" data-action="thstep" data-v=""`
    + ` role="button" tabindex="0" aria-pressed="${fs.thStep == null}"`
    + ' title="No minimum.">any</span>';
  const ladder = rungs.length
    ? `<span class="thladder">${anyChip}${stepsInner}</span>`
    : `<span class="thladder">${anyChip}</span><span class="fabsent">No captured ${escapeHtml(md.noun)} to set a minimum on</span>`;
  return `<div class="fgroup" role="group" aria-label="Minimum">`
    + `${label}<span class="thladder">${mchips}</span>${ladder}</div>`;
}

export function renderTbar2(fs, vm) {
  const on = fs.view === 'table';
  return `<div class="ctnt-tbar2${on ? ' on' : ''}" id="content-tbar2" role="group" aria-label="Table controls">`
    + (on ? _thresholdGroup(fs, vm) : '')
    + '</div>';
}


// ── the filter field and the window line (1.9 Plan D Content Task 4) ────────
//
// The five toolbar menus (Scope, Type, Sort, Cards show and Search captions)
// are one K4 filter field: tokens map onto this store (filter-field.js), the
// count is the posts the field leaves (uploads in Table and Calendar), and
// saved views sit under it (views.js, the shared store). The window line
// under the field says the uploads and the window in words; in the Posts view
// it ends with the order as a K2 segmented that always agrees with the Sort
// token (S1b).

export const CONTENT_FIELD_ID = 'content-filter';
const ORDER_OPTIONS = Object.freeze([
  Object.freeze({ value: 'newest', label: 'Newest' }),
  Object.freeze({ value: 'best', label: 'Best vs usual' }),
  Object.freeze({ value: 'attention', label: 'Needs attention' }),
]);

/** fieldCount(fs, vm) → { n, unit }: what the field's count says. */
export function fieldCount(fs, vm) {
  const list = fs && fs.view === 'table'
    ? ((vm && Array.isArray(vm.posts)) ? vm.posts.filter((p) => passTable(fs, vm, p)) : [])
    : visiblePosts(fs, vm);
  return countFor(fs, vm, list);
}

/**
 * contentFieldOpts(fs, vm, ctx) → the kit filterField options for Content:
 * tokens from the store, the draft and its suggestions (the starter list for
 * an empty draft), the count, and the saved views.
 */
/** True while more stored uploads could fall in window `w` (the count is a floor). */
export function listCapped(vm, w) {
  if (!vm || vm.ok === false || !Array.isArray(vm.posts) || vm.complete) return false;
  return windowNeedsMore(vm, w) || !!(w && w.id === 'life');
}

export function contentFieldOpts(fs, vm, ctx = {}) {
  const draft = typeof ctx.contentFilterDraft === 'string' ? ctx.contentFilterDraft : '';
  const view = fs && fs.view;
  const c = fieldCount(fs, vm);
  // Review I-1: while the list is capped the window line carries the one
  // count, with its "+"; the kit's count takes a plain number only, so the
  // field draws none rather than a second count that reads as complete.
  const capped = listCapped(vm, winDef(fs, vm));
  // Render ctx carries the scope as ctx.scope; action ctx (the app state) as
  // ctx.globalScope (Task 2's report). Either is the one scope.
  const sctx = ctx && ctx.globalScope === undefined ? { ...ctx, globalScope: ctx.scope || null } : ctx;
  const { views, activeView } = fieldViewsFor(sctx);
  return {
    id: CONTENT_FIELD_ID,
    tokens: tokensFromStore(fs, vm),
    draft,
    suggestions: draft.trim() ? suggestFor(draft, vm, { view }) : [],
    starters: draft.trim() ? [] : suggestFor('', vm, { view }),
    resultCount: capped ? null : c.n,
    resultNoun: c.unit === 'post' || c.unit === 'posts' ? 'posts' : 'uploads',
    views,
    activeView,
    actionPrefix: 'content-filter',
    label: 'Filter posts',
    inline: false,
  };
}

function _viewRow(ctx, activeView, views) {
  const naming = ctx && ctx.contentViewNaming;
  const err = ctx && ctx.contentViewError
    ? `<p class="ctnt-filter__err" role="alert">${escapeHtml(ctx.contentViewError)}</p>` : '';
  let row = '';
  if (naming && views.some((v) => v.id === naming.id)) {
    const blank = !String(naming.name || '').trim();
    row = `<div class="ctnt-filter__name" data-view="${escapeHtml(naming.id)}">`
      + textField({ id: 'content-view-name', label: 'View name', value: naming.name || '', action: 'content-view-name', maxlength: 60 })
      + morphButton({ label: 'Rename', action: 'content-view-rename', kind: 'quiet', dataAttrs: { view: naming.id, 'morph-key': 'content-view-rename' } })
        .replace('<button ', blank ? '<button disabled aria-disabled="true" ' : '<button ')
      + '</div>';
  }
  let more = '';
  if (activeView) {
    const open = !!(ctx && ctx.contentViewMenu);
    more = '<div class="ctnt-filter__more">'
      + button({ label: 'More', kind: 'quiet', size: 'sm', action: 'content-view-more', ariaLabel: 'More for this view', dataAttrs: { view: activeView } })
        .replace('<button ', `<button aria-haspopup="menu" aria-expanded="${open ? 'true' : 'false'}" `)
      + (open ? menu({
        id: 'content-view-more-menu',
        ariaLabel: 'More for this view',
        items: [
          { label: 'Rename…', action: 'content-view-rename-open', dataAttrs: { view: activeView } },
          { label: 'Delete', action: 'content-view-delete', danger: true, dataAttrs: { view: activeView } },
        ],
      }) : '')
      + '</div>';
  }
  return more + row + err;
}

/**
 * renderContentFilterBar(fs, vm, opts) → the filter field (with its saved
 * views, the view's name row and its More menu), the window line with the
 * uploads count and, in the Posts view, the order segmented; then the Table
 * view's second row.
 */
// ── the reach line (Task 5, P9; design review M1) ───────────────────────────
// Under the field: how far the read of this artist's stored posts got, with
// Read older posts inline. With a Caption token it says how many uploads the
// search reached; without one it is drawn only while the universe stopped
// short of the window or of the artist's posts. An unknown total is said in
// words ("so far"), never "of 0". The scope beside it names the artist and how
// far back the read reaches (newest first).

function _readOlderButton(ctx, vm) {
  if (ctx && ctx.contentLoadingMore) return button({ label: 'Reading…', kind: 'quiet', size: 'sm', disabled: true });
  return button({ label: vm && vm.pageError ? 'Retry' : 'Read older posts', kind: 'quiet', size: 'sm', action: 'content-loadmore' });
}

export function reachLine(fs, vm, ctx = {}) {
  if (!vm || !vm.ok || !Array.isArray(vm.posts)) return '';
  const read = vm.posts.length;
  const total = Number.isFinite(vm.total) ? vm.total : null;
  const q = fs && typeof fs.q === 'string' ? fs.q.trim() : '';
  const reach = q && ctx.contentSearchReach ? ctx.contentSearchReach : null;
  const err = vm.pageError ? 'Older posts could not be read just now. ' : '';
  let body;
  if (reach) {
    if (vm.complete) {
      body = escapeHtml(`Searched ${fmtCount(read)} of ${fmtCount(total == null ? read : total)} uploads`);
    } else {
      const head = total == null ? `Searched ${fmtCount(read)} uploads so far. ` : `Searched ${fmtCount(read)} of ${fmtCount(total)} uploads. `;
      body = escapeHtml(head + err) + _readOlderButton(ctx, vm) + escapeHtml(vm.pageError ? '' : ' to search the rest.');
    }
  } else {
    const w = winDef(fs, vm);
    const short = !vm.complete && (windowNeedsMore(vm, w) || total == null || total > read);
    if (!short) return '';
    const head = total == null ? `Read ${fmtCount(read)} uploads so far. ` : `Read ${fmtCount(read)} of ${fmtCount(total)} uploads. `;
    body = escapeHtml(head + err) + _readOlderButton(ctx, vm);
  }
  const who = ctx.artistName ? String(ctx.artistName) : 'This artist';
  const back = vm.oldestLoaded ? fmtDay(vm.oldestLoaded, { year: 'always' }) : null;
  const scope = vm.complete
    ? `${who}, every post saved on this Mac.`
    : `${who}, newest first${back ? `, back to ${back}` : ''}.`;
  return `<p class="ctnt-reach"><span class="ctnt-reach__line" data-reach>${body}</span>`
    + ` <span class="ctnt-reach__scope" data-reach-scope>${escapeHtml(scope)}</span></p>`;
}

/** The id of the window line's live count (drawn only while the list is capped). */
export const WINDOW_COUNT_ID = 'content-window-count';

export function renderContentFilterBar(fs, vm, opts = {}) {
  const ctx = opts.ctx || {};
  const o = contentFieldOpts(fs, vm, ctx);
  const w = winDef(fs, vm);
  const uploads = visiblePosts(fs, vm).length;
  const capped = listCapped(vm, w);
  const more = capped ? '+' : '';
  const count = `${fmtCount(uploads)}${more} upload${uploads === 1 && !more ? '' : 's'}`;
  // C3 review I-1 (controller ruling b): while the list is capped the field
  // draws no count, so this count is the one live region (the screen's
  // rerender carries it across renders and updates its words). While the list
  // is complete the field's count is the live one and this one is plain text.
  const countHtml = capped
    ? `<span class="ctnt-winline__count" id="${WINDOW_COUNT_ID}" aria-live="polite" aria-atomic="true">${escapeHtml(count)}</span>`
    : `<span class="ctnt-winline__count">${escapeHtml(count)}</span>`;
  const line = `${countHtml}${escapeHtml(` · ${windowLine(fsWindow(fs), vm ? vm.anchor : null)}`)}`;
  const seg = fs.view === 'posts'
    ? `<span class="ctnt-winrow__order">${segmented({ action: 'content-sort', options: ORDER_OPTIONS, current: fs.order, ariaLabel: 'Order', size: 'sm' })}</span>`
    : '';
  return '<div class="ctnt-tbar" id="content-tbar">'
    + `<div class="ctnt-filter">${filterField(o)}${_viewRow(ctx, o.activeView, o.views)}</div>`
    + reachLine(fs, vm, { artistName: ctx.artistName, contentSearchReach: ctx.contentSearchReach, contentLoadingMore: !!(opts.loadingMore || ctx.contentLoadingMore) })
    + `<div class="ctnt-winrow"><p class="ctnt-winline" data-window-line>${line}</p>${seg}</div>`
    + renderTbar2(fs, vm)
    + '</div>';
}
