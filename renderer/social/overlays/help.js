// overlays/help.js — the built-in Help (⌘?): a searchable, written guide.
//
// Built on the What's New overlay scaffold (mocked in
// .sa-work/mocks/selfservice/help.html): a fixed scrim + a glass dialog, here
// with a left rail (search, sections with counts, "Save guide as PDF") and a
// reading pane (index, search results, or one article with breadcrumb + Back).
//
// The articles are bundled data (help/articles/*.js): no IPC to read them, and
// no markup in them — help/markup.js escapes everything. This module is
// PRESENTATION + its own actions. The host seam lives in app.js: Help renders
// into the 'whatsnew' overlay host (the two are never open together — opening
// one closes the other), ⌘? / the Help menu / ⌘K "Help" call `help-open`, and
// Escape closes it with focus returned to the opener.
//
// State: ctx.help = null (closed) or
//   { query, sectionId|null, articleId|null, openerSel, saving }
import { infoTip } from '../components/figure-kit.js';
import { escapeHtml } from '../lib.js';
import { icon } from '../icons.js';
import { installDialogFocusTrap, focusFirstIn } from '../components/dialog-focus.js';
import { openerSelectorFor, restoreOpener } from '../core/overlay-modality.js';
import { showToast } from '../core/toast.js';
import { SECTIONS, ARTICLES, articleById, sectionById, articlesIn } from '../help/index.js';
import { renderBody } from '../help/markup.js';
import { searchArticles, queryWords } from '../help/search.js';
import { buildGuideHtml } from '../help/print.js';

const e = escapeHtml;
const SEARCH_ID = 'help-search-input';

// Boot-eager, idempotent, inert while `.hlp-modal` is not in the DOM.
installDialogFocusTrap('.hlp-modal');

// ── pure helpers ────────────────────────────────────────────────────────────

/** Escape `text`, wrapping each query word's matches in <mark>. */
export function highlight(text, query) {
  const ws = queryWords(query).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const s = String(text == null ? '' : text);
  if (!ws.length) return e(s);
  const re = new RegExp(`(${ws.join('|')})`, 'gi');
  return s.split(re).map((part, i) => (i % 2 ? `<mark>${e(part)}</mark>` : e(part))).join('');
}

/** The state a fresh open starts from. */
export function initialHelp(openerSel = null) {
  return { query: '', sectionId: null, articleId: null, openerSel, saving: false };
}

// ── render ──────────────────────────────────────────────────────────────────

function rail(h) {
  const total = ARTICLES.length;
  const inSearch = queryWords(h.query).length > 0;
  const allOn = !h.sectionId && !inSearch && !h.articleId;
  const items = [`<button type="button" class="hlp-cat${allOn ? ' is-on' : ''}" data-action="help-section" data-section=""${allOn ? ' aria-current="true"' : ''}>`
    + `<span>All topics</span><span class="hlp-n">${total}</span></button>`]
    .concat(SECTIONS.map((s) => {
      const on = h.sectionId === s.id && !inSearch;
      return `<button type="button" class="hlp-cat${on ? ' is-on' : ''}" data-action="help-section" data-section="${e(s.id)}"${on ? ' aria-current="true"' : ''}>`
        + `<span>${e(s.label)}</span><span class="hlp-n">${articlesIn(s.id).length}</span></button>`;
    }));
  return `<nav class="hlp-rail" aria-label="Help topics">`
    + `<label class="hlp-search">${icon('search', { size: 16 })}<span class="sr-only">Search the guide</span>`
    + `<input id="${SEARCH_ID}" type="search" data-action="help-search" value="${e(h.query)}" placeholder="Search the guide" autocomplete="off" spellcheck="false"></label>`
    + `<div class="hlp-cats" data-scroll-preserve="help-cats">${items.join('')}</div>`
    + `<div class="hlp-railfoot"><button type="button" class="btn hlp-pdf" data-action="help-save-pdf"${h.saving ? ' disabled aria-busy="true"' : ''}>`
    + `${icon('download', { size: 15 })}<span>${h.saving ? 'Saving…' : 'Save guide as PDF'}</span></button></div></nav>`;
}

function card(a, query, showGroup = false) {
  const sec = sectionById(a.section);
  // The group name is printed on a card only where no group heading is above it
  // (search results) — never repeated under a card already inside its group.
  return `<button type="button" class="hlp-card" data-action="help-article" data-id="${e(a.id)}">`
    + `<span class="hlp-card-t">${highlight(a.title, query)}</span>`
    + (showGroup ? `<span class="hlp-card-m">${e(sec ? sec.label : '')}</span>` : '') + '</button>';
}

function indexPane(h) {
  const secs = h.sectionId ? SECTIONS.filter((s) => s.id === h.sectionId) : SECTIONS;
  const lede = h.sectionId ? '' : infoTip('Short answers, in plain words. Start with “What am I looking at on Today?”, or search.', { label: 'About Help' });
  return `<div class="hlp-pane"><div class="hlp-titlerow"><h2 class="hlp-title" id="help-title">${h.sectionId ? e((sectionById(h.sectionId) || {}).label || 'Help') : 'Help'}</h2>${lede}</div>`
    + secs.map((s) => `<section class="hlp-group hlp-panel" aria-label="${e(s.label)}">`
      + (h.sectionId ? '' : `<h3 class="hlp-gh">${e(s.label)}</h3>`)
      + `<div class="hlp-grid">${articlesIn(s.id).map((a) => card(a, '')).join('')}</div></section>`).join('')
    + `</div>`;
}

function searchPane(h) {
  const res = searchArticles(ARTICLES, h.query);
  const body = res.length
    ? `<div class="hlp-grid hlp-grid--list">${res.map((r) => card(r.article, h.query, true)).join('')}</div>`
    : `<p class="hlp-empty" role="status">Nothing in the guide matches “${e(h.query.trim())}”. Try a shorter word, like “sync” or “cover”.</p>`;
  return `<div class="hlp-pane"><div class="hlp-titlerow"><h2 class="hlp-title" id="help-title">Search results</h2>`
    + `<span class="hlp-chip" role="status">${res.length} ${res.length === 1 ? 'article matches' : 'articles match'} “${e(h.query.trim())}”</span></div>`
    + `<div class="hlp-panel">${body}</div></div>`;
}

function articlePane(a, h) {
  const sec = sectionById(a.section);
  const idx = ARTICLES.findIndex((x) => x.id === a.id);
  const prev = idx > 0 ? ARTICLES[idx - 1] : null;
  const next = idx < ARTICLES.length - 1 ? ARTICLES[idx + 1] : null;
  return `<div class="hlp-pane hlp-article">`
    + `<div class="hlp-crumbs"><button type="button" class="btn hlp-back" data-action="help-back">${icon('arrow-left', { size: 14 })}<span>Back</span></button>`
    + `<span class="hlp-crumb">Help</span><span aria-hidden="true">›</span>`
    + `<button type="button" class="hlp-crumb hlp-crumb--link" data-action="help-section" data-section="${e(a.section)}">${e(sec ? sec.label : '')}</button></div>`
    + `<h2 class="hlp-title" id="help-title">${e(a.title)}</h2>`
    + `<div class="hlp-panel hlp-panel--article">${renderBody(a.body)}</div>`
    + `<div class="hlp-foot">`
    + (prev ? `<button type="button" class="btn" data-action="help-article" data-id="${e(prev.id)}">${icon('chevron-left', { size: 14 })}<span>${e(prev.title)}</span></button>` : '<span></span>')
    + (next ? `<button type="button" class="btn" data-action="help-article" data-id="${e(next.id)}"><span>${e(next.title)}</span>${icon('chevron-right', { size: 14 })}</button>` : '<span></span>')
    + `</div></div>`;
}

/**
 * @param {{ query:string, sectionId:string|null, articleId:string|null, saving:boolean }|null} h
 * @returns {string} HTML — '' when Help is closed.
 */
export function renderHelpSheet(h) {
  if (!h || typeof h !== 'object') return '';
  const a = h.articleId ? articleById(h.articleId) : null;
  const inSearch = queryWords(h.query || '').length > 0;
  const pane = a ? articlePane(a, h) : (inSearch ? searchPane(h) : indexPane(h));
  return `
    <div class="hlp-overlay">
      <div class="hlp-backdrop" data-action="help-close" aria-hidden="true"></div>
      <div class="hlp-modal lg lg--overlay" data-glass role="dialog" aria-modal="true" tabindex="-1" aria-labelledby="help-title">
        <div class="lg__content hlp-modal__content">
          ${rail({ query: '', sectionId: null, articleId: null, saving: false, ...h })}
          <div class="hlp-main" data-scroll-preserve="help-main">
            <button type="button" class="hlp-x" data-action="help-close" title="Close" aria-label="Close">${icon('close', { size: 18 })}</button>
            ${pane}
          </div>
        </div>
      </div>
    </div>`;
}

// ── actions ─────────────────────────────────────────────────────────────────

function _paint(ctx) { if (typeof ctx._render === 'function') ctx._render(); }

/** Open Help (shared by the action, ⌘?, the menu and ⌘K). Exported for app.js. */
export function openHelp(ctx, { articleId = null } = {}) {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  const openerSel = ctx.help ? ctx.help.openerSel : openerSelectorFor(active);
  ctx.whatsNew = null;
  ctx.palette = null;
  ctx.shortcutSheetOpen = false;
  ctx.accountMenuOpen = false;
  ctx.help = { ...initialHelp(openerSel), articleId: articleId && articleById(articleId) ? articleId : null };
  _paint(ctx);
  focusFirstIn('.hlp-modal', `#${SEARCH_ID}`);
}

/** Close Help and hand focus back to whatever opened it. */
export function closeHelp(ctx) {
  const sel = ctx.help && ctx.help.openerSel;
  ctx.help = null;
  _paint(ctx);
  {
    const doc = typeof document !== 'undefined' ? document : null;
    // Opened from the keyboard or ⌘K: the recorded opener may be gone, so fall
    // back to the topbar search capsule rather than dropping focus on <body>.
    const go = () => { if (!restoreOpener(sel, doc)) restoreOpener('#searchcap', doc); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go); else go();
  }
}

export const actions = {
  'help-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    openHelp(ctx, { articleId: target && target.dataset ? target.dataset.id || null : null });
  },
  'help-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    closeHelp(ctx);
  },
  // The search box. Typing searches; clearing it returns to the index. Reading
  // an article while typing leaves the article for the results.
  'help-search': (target, ctx, eventType) => {
    if (!ctx.help || (eventType && eventType !== 'input')) return;
    ctx.help = { ...ctx.help, query: String((target && target.value) || '').slice(0, 80), articleId: null };
    _paint(ctx);
  },
  'help-section': (target, ctx, eventType) => {
    if (!ctx.help || (eventType && eventType !== 'click')) return;
    const id = target && target.dataset ? target.dataset.section : '';
    ctx.help = { ...ctx.help, sectionId: id && sectionById(id) ? id : null, articleId: null, query: '' };
    _paint(ctx);
  },
  'help-article': (target, ctx, eventType) => {
    if (!ctx.help || (eventType && eventType !== 'click')) return;
    const id = target && target.dataset ? target.dataset.id : '';
    if (!articleById(id)) return;
    ctx.help = { ...ctx.help, articleId: id };
    _paint(ctx);
  },
  // Back from an article: to the results or section it was opened from.
  'help-back': (target, ctx, eventType) => {
    if (!ctx.help || (eventType && eventType !== 'click')) return;
    ctx.help = { ...ctx.help, articleId: null };
    _paint(ctx);
  },
  'help-save-pdf': async (target, ctx, eventType) => {
    if (!ctx.help || ctx.help.saving || (eventType && eventType !== 'click')) return;
    const api = typeof window !== 'undefined' && window.api && window.api.help;
    if (!api || typeof api.saveGuidePdf !== 'function') {
      showToast('error', 'Saving the guide is not available here.');
      return;
    }
    ctx.help = { ...ctx.help, saving: true };
    _paint(ctx);
    let res = null;
    try { res = await api.saveGuidePdf({ html: buildGuideHtml() }); } catch (err) { res = { error: (err && err.message) || 'Unknown error' }; }
    if (ctx.help) { ctx.help = { ...ctx.help, saving: false }; _paint(ctx); }
    if (res && res.success) showToast('success', 'Guide saved.');
    else if (res && res.error) showToast('error', String(res.error));
    // canceled: nothing to say
  },
};
