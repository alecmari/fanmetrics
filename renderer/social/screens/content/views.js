// screens/content/views.js — Content's calls into the one saved-views store
// (core/saved-views.js; 1.9 Plan D, Content Task 2).
//
// Content keeps no store and no key of its own. A saved view is a FILTER
// ONLY: the field's tokens (without the Sort token) and the app's one scope.
// The Sort token, the Posts | Table | Calendar switch, the table's header sort
// and the page are never saved, and applying a view leaves them as they are.
// Views are per artist (the active artist is the store's accountId).
//
// Every refusal is the store's own words ({ ok:false, text }); the screen
// shows that text. Rename and delete push the store's own undo and toast;
// this file adds neither, and passes the screen's render as `onUndone` so an
// undo started elsewhere (⌘Z, the toast) repaints Content.
import {
  viewsForField, activeViewFor, suggestViewName, saveView, applyView, renameView, deleteView, scopeToStored,
} from '../../core/saved-views.js';
import { showToast } from '../../core/toast.js';
import { scopeWords, scopeDays } from '../../core/scope-state.js';
import { tokensFromStore, applyTokens } from './filter-field.js';

export const CONTENT_SCREEN = 'content';

const _acct = (ctx) => (ctx && ctx.activeArtistId) || null;
const _scope = (ctx) => (ctx && ctx.globalScope) || null;

/** viewTokens(tokens) → the tokens a view keeps: every one but the Sort token. */
export function viewTokens(tokens) {
  return (Array.isArray(tokens) ? tokens : []).filter((t) => t && t.key !== 'sort');
}

function _tokens(ctx) {
  return tokensFromStore(ctx && ctx.contentFilters, ctx && ctx.contentUniverse);
}

function _render(ctx) {
  if (ctx && typeof ctx._render === 'function') ctx._render();
  else if (ctx && typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}

/** fieldViewsFor(ctx) → { views, activeView }: exactly K4 filterField's two fields. */
export function fieldViewsFor(ctx) {
  const acc = _acct(ctx);
  return {
    views: viewsForField(CONTENT_SCREEN, acc),
    activeView: activeViewFor(CONTENT_SCREEN, acc, { tokens: viewTokens(_tokens(ctx)), scope: _scope(ctx) }),
  };
}

/** saveContentView(ctx, { now }) → { ok, view } | { ok:false, text }: saved under the suggested name. */
export function saveContentView(ctx, { now } = {}) {
  const tokens = viewTokens(_tokens(ctx));
  return saveView({
    screen: CONTENT_SCREEN,
    accountId: _acct(ctx),
    name: suggestViewName(tokens),
    tokens,
    scope: _scope(ctx),
  }, { now });
}

const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
function _day(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : null;
}

// The range in words for the apply toast: "last 90 days", "all time",
// "Nov 1 to Nov 14", or null when the view turns the range off.
function _rangeWords(scope) {
  if (!scope) return null;
  const w = scopeWords(scope);
  if (w) return w.charAt(0).toLowerCase() + w.slice(1);
  const d = scopeDays(scope);
  const a = d && _day(d.from);
  const b = d && _day(d.to);
  return a && b ? `${a} to ${b}` : 'a custom range';
}

/**
 * applyContentView(ctx, id, { now }) → boolean. Sets the view's tokens while
 * keeping the current Sort token, view switch and table sort; sets the app's
 * one scope from the view; one toast says whether the range moved.
 */
export function applyContentView(ctx, id, { now } = {}) {
  const got = applyView(CONTENT_SCREEN, _acct(ctx), id, { now });
  if (!got) return false;
  const fs = ctx.contentFilters || {};
  const sort = _tokens(ctx).filter((t) => t.key === 'sort');
  const before = JSON.stringify(scopeToStored(_scope(ctx)));
  ctx.contentFilters = { ...applyTokens(fs, [...viewTokens(got.tokens), ...sort]), view: fs.view, sortK: fs.sortK, sortDir: fs.sortDir };
  ctx.globalScope = got.scope || null;
  const moved = JSON.stringify(scopeToStored(ctx.globalScope)) !== before;
  if (!moved) showToast('info', 'View applied.');
  else {
    const words = _rangeWords(ctx.globalScope);
    showToast('info', words ? `View applied. Range set to ${words}.` : 'View applied. Range turned off.');
  }
  return true;
}

/** renameContentView(ctx, id, name) → the store's answer; its undo repaints Content. */
export function renameContentView(ctx, id, name) {
  return renameView(CONTENT_SCREEN, _acct(ctx), id, name, { onUndone: () => _render(ctx) });
}

/** deleteContentView(ctx, id) → the store's answer (its own undo and toast; no second toast here). */
export function deleteContentView(ctx, id) {
  return deleteView(CONTENT_SCREEN, _acct(ctx), id, { onUndone: () => _render(ctx) });
}
