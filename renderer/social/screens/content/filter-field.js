// screens/content/filter-field.js — Content's K4 filter field (1.9 Plan D,
// Content Tasks 2 and 4).
//
// TOKENS ⇄ THE FILTER STORE (Task 2). A token is { key, value, label }, the
// shape the shared saved-views store keeps. Every key maps onto a field the
// one filter store (filters.js) already has, so the grid, the table and the
// calendar keep reading the store unchanged:
//
//   platform  → fs.plats    (one token per platform)
//   account   → fs.accts    (one token per account key)
//   name      → fs.persona  (one at a time)
//   type      → fs.types    (one token per type label)
//   caption   → fs.q        (free text, one at a time)
//   sort      → fs.order    (one at a time; Posts view; never saved in a view)
//   show      → fs.show     (one at a time)
//   atleast   → fs.thMetric / fs.thStep (value "metric:step"; Table view)
//
// A field at its default makes no token: the Sort token exists only while the
// order differs from the window's own default (windowOrder), the Show token
// only while the cards show something other than "vs usual". There is no date
// token: dates live in the scope bar (ruling 4).
//
// Pure: no DOM, no storage, no wall clock.
import { basePlatform as baseOf } from '../../lib.js';
import { platformName } from '../../adapters/_shared/passport.js';
import { contentHandle, CONTENT_SORTS } from '../../adapters/content-adapter.js';
import { windowOrder, fsWindow, CARD_SHOWS, THMETRICS, thDef, thFmt, contentLadder } from './filters.js';

export const TOKEN_KEYS = Object.freeze(['platform', 'account', 'name', 'type', 'caption', 'sort', 'show', 'atleast']);

const _platLabel = (bp) => platformName(bp) || String(bp || '');

function _acctLabel(vm, pk) {
  const h = vm ? contentHandle(vm, pk) : null;
  return `${_platLabel(baseOf(pk))}${h ? ` @${String(h).replace(/^@/, '')}` : ''}`;
}

function _personaLabel(vm, id) {
  const list = vm && Array.isArray(vm.personas) ? vm.personas : [];
  const p = list.find((x) => x && x.id === id);
  return p && p.name ? p.name : String(id);
}

/** tokenFor(key, value, vm?) → { key, value, label } | null (an unknown key or a bad value). */
export function tokenFor(key, value, vm = null) {
  const v = value == null ? '' : String(value);
  switch (key) {
    case 'platform': return v ? { key, value: v, label: `Platform: ${_platLabel(v)}` } : null;
    case 'account': return v ? { key, value: v, label: `Account: ${_acctLabel(vm, v)}` } : null;
    case 'name': return v && v !== 'all' ? { key, value: v, label: `Name: ${_personaLabel(vm, v)}` } : null;
    case 'type': return v ? { key, value: v, label: `Type: ${v}` } : null;
    case 'caption': return v.trim() ? { key, value: v, label: `Caption: ${v}` } : null;
    case 'sort': {
      const s = CONTENT_SORTS.find((x) => x.id === v);
      return s ? { key, value: v, label: `Sort: ${s.lab}` } : null;
    }
    case 'show': {
      const s = CARD_SHOWS.find((x) => x.id === v);
      return s ? { key, value: v, label: `Show: ${s.lab}` } : null;
    }
    case 'atleast': {
      const [m, raw] = v.split(':');
      const step = Number(raw);
      if (!THMETRICS.some((x) => x.id === m) || raw === '' || !Number.isFinite(step)) return null;
      const md = thDef(m);
      return { key, value: `${md.id}:${step}`, label: `At least: ${thFmt(md.id, step)} ${md.lab.toLowerCase()}` };
    }
    default: return null;
  }
}

/** tokensFromStore(fs, vm?) → Token[]: the filter store as tokens, in the field's order. */
export function tokensFromStore(fs, vm = null) {
  if (!fs) return [];
  const out = [];
  const push = (key, value) => { const t = tokenFor(key, value, vm); if (t) out.push(t); };
  for (const bp of fs.plats || []) push('platform', bp);
  for (const pk of fs.accts || []) push('account', pk);
  if (fs.persona && fs.persona !== 'all') push('name', fs.persona);
  for (const t of fs.types || []) push('type', t);
  if (fs.q && String(fs.q).trim()) push('caption', fs.q);
  if (fs.show && fs.show !== 'usual') push('show', fs.show);
  if (fs.order && fs.order !== windowOrder(fsWindow(fs))) push('sort', fs.order);
  if (fs.thStep != null) push('atleast', `${fs.thMetric || 'views'}:${fs.thStep}`);
  return out;
}

// ── suggestions (Task 4) ────────────────────────────────────────────────────

// The key names a person can type ("type:reel"), and the label a key row
// carries ("Type:"). "at least" is typed with or without its space.
const KEY_WORDS = Object.freeze([
  { key: 'platform', words: ['platform'], label: 'Platform:' },
  { key: 'type', words: ['type'], label: 'Type:' },
  { key: 'account', words: ['account'], label: 'Account:' },
  { key: 'name', words: ['name'], label: 'Name:' },
  { key: 'caption', words: ['caption'], label: 'Caption:' },
  { key: 'sort', words: ['sort'], label: 'Sort:' },
  { key: 'show', words: ['show'], label: 'Show:' },
  { key: 'atleast', words: ['at least', 'atleast'], label: 'At least:' },
]);

// Date words: the range lives in the top bar only (ruling 4, decision 15).
const DATE_WORDS = /^(since|last|this|past|today|yesterday|before|after|between|from|until)\b|\b(week|weeks|month|months|year|years|days?|ago)\b|^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(\s|$)|^\d{1,4}[-/]\d{1,2}/;

const RANGE_ROW = Object.freeze({ key: 'range', label: 'Set the range in the top bar', hint: 'Dates live in the range' });

const _low = (s) => String(s == null ? '' : s).toLowerCase();

function _platformsOf(vm) {
  if (vm && Array.isArray(vm.platforms)) return vm.platforms.filter(Boolean).map(String);
  const seen = [];
  const add = (bp) => { if (bp && !seen.includes(bp)) seen.push(bp); };
  for (const pk of (vm && Array.isArray(vm.accounts) ? vm.accounts : [])) add(baseOf(pk));
  for (const p of (vm && Array.isArray(vm.posts) ? vm.posts : [])) add(p && (p.bp || baseOf(p.pk)));
  return seen.sort((a, b) => _platLabel(a).localeCompare(_platLabel(b)));
}

const _row = (t, hint) => (t ? { key: t.key, value: t.value, label: t.label, ...(hint ? { hint } : {}) } : null);

// Every value a key can take, as suggestion rows (tokens' own labels).
function _valuesFor(key, vm, view) {
  const out = [];
  const push = (v, hint) => { const r = _row(tokenFor(key, v, vm), hint); if (r) out.push(r); };
  switch (key) {
    case 'platform': for (const bp of _platformsOf(vm)) push(bp); break;
    case 'account': for (const pk of (vm && Array.isArray(vm.accounts) ? vm.accounts : [])) push(pk); break;
    case 'name': for (const p of (vm && Array.isArray(vm.personas) ? vm.personas : [])) if (p && p.id) push(p.id); break;
    case 'type': for (const t of (vm && Array.isArray(vm.types) ? vm.types : [])) push(t); break;
    case 'sort': if (view !== 'table' && view !== 'calendar') for (const s of CONTENT_SORTS) push(s.id); break;
    case 'show': for (const s of CARD_SHOWS) push(s.id); break;
    case 'atleast': {
      if (view !== 'table') break;
      for (const m of THMETRICS) for (const step of contentLadder(vm, m.id)) push(`${m.id}:${step}`);
      break;
    }
    default: break;
  }
  return out;
}

/**
 * suggestFor(draft, vm, { view }) → [{ key, value?, label, hint? }] for the
 * field's list. An empty draft gives the starter list (S1a): one row per
 * platform in the universe, "Sort: Best vs usual" (Posts view), "Show:
 * Views", then the key rows "Type:", "Account:", "Caption:". Date words give
 * the one row "Set the range in the top bar" (no date token exists). A typed
 * "key:" lists that key's values; a bare word lists every value whose label
 * holds it, the key rows it starts, and last "Caption: <word>".
 */
export function suggestFor(draft, vm, { view = 'posts' } = {}) {
  const text = String(draft == null ? '' : draft).trim();
  if (!text) {
    const rows = _valuesFor('platform', vm, view);
    if (view !== 'table' && view !== 'calendar') rows.push(_row(tokenFor('sort', 'best')));
    rows.push(_row(tokenFor('show', 'views')));
    for (const k of ['type', 'account', 'caption']) rows.push({ key: k, label: KEY_WORDS.find((x) => x.key === k).label });
    return rows;
  }
  const q = _low(text);
  if (DATE_WORDS.test(q)) return [{ ...RANGE_ROW }];
  const pair = /^([a-z ]+?)\s*:\s*(.*)$/i.exec(text);
  if (pair) {
    const kw = KEY_WORDS.find((k) => k.words.includes(_low(pair[1]).trim()));
    if (kw) {
      const v = _low(pair[2]).trim();
      if (kw.key === 'caption') return v ? [_row(tokenFor('caption', pair[2].trim()))] : [];
      return _valuesFor(kw.key, vm, view).filter((r) => !v || _low(r.label.slice(r.label.indexOf(':') + 1)).includes(v));
    }
  }
  const rows = [];
  for (const key of ['platform', 'account', 'name', 'type', 'sort', 'show', 'atleast']) {
    for (const r of _valuesFor(key, vm, view)) {
      if (_low(r.label.slice(r.label.indexOf(':') + 1)).includes(q)) rows.push(r);
    }
  }
  for (const kw of KEY_WORDS) {
    if (kw.key === 'atleast' && view !== 'table') continue;
    if (kw.key === 'sort' && (view === 'table' || view === 'calendar')) continue;
    if (kw.words.some((w) => w.startsWith(q))) rows.push({ key: kw.key, label: kw.label });
  }
  rows.push(_row(tokenFor('caption', text)));
  return rows.slice(0, 9);
}

/** KEY_LABEL: the "Type:" draft a key row puts in the field. */
export function keyDraft(key) {
  const kw = KEY_WORDS.find((k) => k.key === key);
  return kw ? `${kw.label} ` : '';
}

const _uniq = (list, v) => (list.includes(v) ? list : [...list, v]);

/**
 * applyTokens(fs, tokens) → a NEW store holding exactly these tokens: every
 * token-mapped field goes back to its default first (the order to the
 * window's own default), then each token is set. A second Sort, Show, Name or
 * Caption token replaces the first. Fields no token maps (the view, the table
 * sort, the window) are left as they are.
 */
export function applyTokens(fs, tokens) {
  const base = fs || {};
  const next = {
    ...base,
    plats: [],
    accts: [],
    persona: 'all',
    types: [],
    q: '',
    show: 'usual',
    order: windowOrder(fsWindow(base)),
    thStep: null,
    page: 1,
  };
  for (const raw of Array.isArray(tokens) ? tokens : []) {
    if (!raw || typeof raw !== 'object') continue;
    const t = tokenFor(raw.key, raw.value);
    if (!t) continue;
    switch (t.key) {
      case 'platform': next.plats = _uniq(next.plats, t.value); break;
      case 'account': next.accts = _uniq(next.accts, t.value); break;
      case 'name': next.persona = t.value; break;
      case 'type': next.types = _uniq(next.types, t.value); break;
      case 'caption': next.q = t.value; break;
      case 'sort': next.order = t.value; break;
      case 'show': next.show = t.value; break;
      case 'atleast': {
        const [m, s] = t.value.split(':');
        next.thMetric = m;
        next.thStep = Number(s);
        break;
      }
      default: break;
    }
  }
  return next;
}
