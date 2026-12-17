// core/saved-views.js — one saved-views store, kept on this Mac (1.9 Plan D,
// Group 0, Task 11; decisions 38 to 43).
//
// A saved view is a FILTER ONLY: the filter field's tokens and the scope. It
// never holds data, a number, an artist's figures, a sort order or the
// grid/list switch; applying one leaves those as they are. A view belongs to
// one screen (SAVED_VIEW_SCREENS) and one artist (`accountId`, or null for a
// screen that is not per artist); a list is one screen plus one artist.
//
// THE KEY. This module is the only reader and writer of
//
//   views.saved.v1 = { v: 1, views: [View] }        (newest first)
//   View = { id, screen, accountId, name, tokens: [{ key, value, label }],
//            scope, savedAt }
//     scope   null | { preset: '7d' | '28d' | '90d' | 'all' }
//             | { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }   (a custom range)
//     savedAt ms since the epoch
//
// in renderer localStorage. It is per-Mac UI state: localStorage is never
// synced, and the key is outside BOARD_KEY_RE (adapters/pins-adapter.js,
// electron/workspace-transfer.js), so the workspace export never carries it.
// Every storage touch is try/caught (the pins-adapter.js _ls/_read/_write
// pattern): a missing, private-mode or full storage never throws out of here.
//
// THE RULE (S5 fix wave): no write ever drops something a person could still
// recover.
//
// READING. A read NEVER writes. A record that cannot be read shows as no
// views, with one console.warn per session:
//   · "unreadable": a value that does not parse, or a v1 record with no
//     `views` array;
//   · "other": a record whose `v` is anything but the number 1 ('1', '2', 0,
//     2, 1.5, missing; also a parsed value that is not an object), written by
//     another version of the app;
//   · "blocked": storage whose getItem throws.
// A v1 record with a `views` array is read and listed whatever its length.
// Inside it, an entry that fails the shape check but is a plain object, and
// a second entry with an id already read, is HELD: never listed, never
// counted against a limit, and written back verbatim. A readable entry keeps
// its stored entry, and is written back as { ...stored, ...view }, so fields
// another build added survive; nothing handed out carries them.
//
// WRITING. Every write rewrites the whole record, held entries and unknown
// record fields included; a write that throws (the quota error included)
// leaves the old record in place and is refused in words. A write is refused
// when its record would be longer than VIEW_LIMITS.raw AND longer than the
// record it replaces, so a delete or a shorter rename still works on an
// oversized record. By record state:
//   · empty or readable: every write as asked.
//   · unreadable: only a save writes, and it REPLACES the value with a good
//     record holding the new view (decision 42). Rename, delete and
//     removeViewsFor find nothing in it and write nothing; the undo of a
//     delete is refused.
//   · other version, blocked, or no storage: every write is refused; the
//     record stays byte for byte.
//
// UNDO. Rename and delete push one entry on the one undo stack
// (core/undo-stack.js) and show the 10 s Undo toast. A refused undo is said
// once, by the stack (decision 51): the entry's undo resolves
// { ok: false, reason } or false, and never toasts its own refusal. A
// screen passes `onUndone` to repaint after an undo it did not start.
//
// Imports the undo stack, the toast and the scope only. Runs nothing at import.

import { pushUndo } from './undo-stack.js';
import { showToast, undoToast } from './toast.js';
import { scopeFor, scopePresetOf, setScopeFromBrush } from './scope-state.js';

export const SAVED_VIEWS_KEY = 'views.saved.v1';
export const SAVED_VIEW_SCREENS = Object.freeze(['content', 'releases', 'files']);
export const VIEW_LIMITS = Object.freeze({ perList: 24, tokens: 20, name: 60, key: 40, value: 200, label: 80, raw: 262144 });

const STORE_V = 1;
const STORED_PRESETS = Object.freeze(['7d', '28d', '90d', 'all']);
const WRITABLE = new Set(['ok', 'empty', 'unreadable']); // a save
const RESTORABLE = new Set(['ok', 'empty']); // the undo of a delete
const NAME_FALLBACK = 'Saved view';
const SUGGEST_MAX = 40;

const TEXT = Object.freeze({
  full: 'This screen holds 24 saved views. Delete one to save another.',
  tokens: 'A view holds up to 20 filters.',
  write: 'Could not save this view. Nothing changed.',
  name: 'A view needs a name.',
  duplicate: 'A view with that name already exists.',
  missing: 'That view is no longer saved. Nothing changed.',
  deleteFailed: 'Could not delete this view. Nothing changed.',
  restoreFull: 'Not undone: that list holds 24 saved views now.',
  restoreGone: 'Not undone: that artist’s saved views were removed.',
});

const WARN = Object.freeze({
  unreadable: '[saved-views] unreadable store; starting empty',
  other: '[saved-views] store written by another version; showing no views and leaving it as it is',
  blocked: '[saved-views] storage could not be read; showing no views',
});

let _warned = new Set();
let _seq = 0;
// accountId -> how many times removeViewsFor ran for it this session (module
// memory only, never stored): the undo of an older delete is refused.
let _removals = new Map();

// ── storage ─────────────────────────────────────────────────────────────────

function _ls() {
  try {
    const ls = globalThis.localStorage;
    return ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function' ? ls : null;
  } catch (_) { return null; }
}

function _warnOnce(kind) {
  if (_warned.has(kind)) return;
  _warned.add(kind);
  try { console.warn(WARN[kind]); } catch (_) { /* no console */ }
}

const _isPlain = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

// The record's own fields, kept on every write in their stored order (v and
// views are written over in place, so an unchanged record is written back
// byte for byte).
function _topOf(rec) {
  return _isPlain(rec) ? { ...rec } : {};
}

// _load() -> { state, views, held, raws, top, rawLen }. Never writes.
//   state  'ok' | 'empty' | 'unreadable' | 'other' | 'blocked' | 'none'
//   views  clean readable views, stored order
//   held   stored entries this build cannot read (or a repeated id), verbatim
//   raws   id -> the stored entry a readable view came from
//   top    the record's other fields
//   rawLen the stored value's length (0 when none)
function _load() {
  const out = (state, extra = {}) => ({ state, views: [], held: [], raws: new Map(), top: {}, rawLen: 0, ...extra });
  const ls = _ls();
  if (!ls) return out('none');
  let raw;
  try {
    raw = ls.getItem(SAVED_VIEWS_KEY);
  } catch (_) {
    _warnOnce('blocked');
    return out('blocked');
  }
  if (raw == null || raw === '') return out('empty');
  if (typeof raw !== 'string') { _warnOnce('unreadable'); return out('unreadable'); }
  const rawLen = raw.length;
  let rec;
  try { rec = JSON.parse(raw); } catch (_) { _warnOnce('unreadable'); return out('unreadable', { rawLen }); }
  if (!_isPlain(rec) || rec.v !== STORE_V) { _warnOnce('other'); return out('other', { rawLen }); }
  if (!Array.isArray(rec.views)) { _warnOnce('unreadable'); return out('unreadable', { rawLen, top: _topOf(rec) }); }
  const views = [];
  const held = [];
  const raws = new Map();
  for (const entry of rec.views) {
    const v = _readView(entry);
    if (v && !raws.has(v.id)) { raws.set(v.id, entry); views.push(v); continue; }
    if (_isPlain(entry)) held.push(entry);
  }
  return { state: 'ok', views, held, raws, top: _topOf(rec), rawLen };
}

// _commit(st, views, held?, allowLen?) -> true when the whole record was
// written: the views, then the held entries, under the record's own other
// fields. A view read from storage is written back as its stored entry, with
// only its name changed when a rename (or a restore's suffix) changed it, so
// nothing another version put inside it (a token's or the scope's own
// fields) is lost. Refused when the record would be over VIEW_LIMITS.raw and
// longer than both the stored value and `allowLen` (an undo passes the
// length the record had before the change it undoes).
function _commit(st, views, held = st.held, allowLen = 0) {
  const ls = _ls();
  if (!ls) return false;
  const entries = views.map((v) => {
    const r = st.raws.get(v.id);
    if (!r) return v;
    return r.name === v.name ? r : { ...r, name: v.name };
  });
  let raw;
  try { raw = JSON.stringify({ ...st.top, v: STORE_V, views: [...entries, ...held] }); } catch (_) { return false; }
  if (raw.length > VIEW_LIMITS.raw && raw.length > Math.max(st.rawLen, allowLen)) return false;
  try {
    ls.setItem(SAVED_VIEWS_KEY, raw);
    return true;
  } catch (_) { return false; }
}

// ── shapes ──────────────────────────────────────────────────────────────────

const _len = (s) => Array.from(s).length;
const _clip = (s, n) => (_len(s) > n ? Array.from(s).slice(0, n).join('') : s);
const _nameKey = (s) => String(s).trim().toLowerCase();
const _isText = (s, max) => typeof s === 'string' && _len(s) <= max;

function _isDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

function _day(ms) {
  try { return new Date(ms).toISOString().slice(0, 10); } catch (_) { return null; }
}

// A stored scope as read: null, a clean copy, or undefined when it is not one.
function _readScope(s) {
  if (s === null) return null;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return undefined;
  if ('preset' in s) return STORED_PRESETS.includes(s.preset) ? { preset: s.preset } : undefined;
  if (_isDay(s.from) && _isDay(s.to) && s.from <= s.to) return { from: s.from, to: s.to };
  return undefined;
}

function _readToken(t) {
  if (!t || typeof t !== 'object') return null;
  if (!_isText(t.key, VIEW_LIMITS.key) || t.key.trim() === '') return null;
  if (t.value !== null && !_isText(t.value, VIEW_LIMITS.value)) return null;
  if (!_isText(t.label, VIEW_LIMITS.label)) return null;
  return { key: t.key, value: t.value, label: t.label };
}

// One stored entry as read: a clean copy, or null when it fails the shape check.
function _readView(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (typeof e.id !== 'string' || e.id === '' || e.id.length > 80) return null;
  if (!SAVED_VIEW_SCREENS.includes(e.screen)) return null;
  if (e.accountId !== null && (typeof e.accountId !== 'string' || e.accountId === '')) return null;
  if (!_isText(e.name, VIEW_LIMITS.name) || e.name.trim() === '') return null;
  if (!Array.isArray(e.tokens) || e.tokens.length > VIEW_LIMITS.tokens) return null;
  const tokens = [];
  for (const t of e.tokens) {
    const c = _readToken(t);
    if (!c) return null;
    tokens.push(c);
  }
  const scope = _readScope(e.scope);
  if (scope === undefined) return null;
  if (typeof e.savedAt !== 'number' || !Number.isFinite(e.savedAt)) return null;
  return { id: e.id, screen: e.screen, accountId: e.accountId, name: e.name, tokens, scope, savedAt: e.savedAt };
}

// Text, a finite number or a boolean: the only token parts that become words.
const _isScalar = (x) => typeof x === 'string' || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x));
const BAD_TOKEN = Symbol('bad token');

// A token as given by a screen, clipped to the limits: null without a key
// (dropped), BAD_TOKEN when it is not an object or a part of it is not
// text, a finite number or a boolean (nothing is stored as "[object Object]").
// An absent value is null; an absent label is ''.
function _tokenIn(t) {
  if (!_isPlain(t)) return BAD_TOKEN;
  if (t.key != null && !_isScalar(t.key)) return BAD_TOKEN;
  if (t.value != null && !_isScalar(t.value)) return BAD_TOKEN;
  if (t.label != null && !_isScalar(t.label)) return BAD_TOKEN;
  const key = _clip(String(t.key == null ? '' : t.key).trim(), VIEW_LIMITS.key);
  if (!key) return null;
  const value = t.value == null ? null : _clip(String(t.value), VIEW_LIMITS.value);
  const label = _clip(t.label == null ? '' : String(t.label), VIEW_LIMITS.label);
  return { key, value, label };
}

// _tokensIn(tokens) -> clean tokens, or null when any token is BAD_TOKEN.
function _tokensIn(tokens) {
  if (!Array.isArray(tokens)) return [];
  const out = tokens.map(_tokenIn);
  return out.includes(BAD_TOKEN) ? null : out.filter(Boolean);
}

// A name given by a person: text or a number, else nothing.
const _nameIn = (name) => (typeof name === 'string' || (typeof name === 'number' && Number.isFinite(name))
  ? _clip(String(name).trim(), VIEW_LIMITS.name).trim() : '');

const _copy = (v) => ({ ...v, tokens: v.tokens.map((t) => ({ ...t })), scope: v.scope ? { ...v.scope } : null });

function _screen(screen) {
  if (!SAVED_VIEW_SCREENS.includes(screen)) {
    throw new TypeError(`saved views: unknown screen "${screen}" (one of ${SAVED_VIEW_SCREENS.join(', ')})`);
  }
  return screen;
}

const _acct = (a) => (a == null || a === '' ? null : String(a));

// One list (one screen, one artist), newest first; equal times keep stored order.
function _listOf(views, screen, accountId) {
  return views
    .filter((v) => v.screen === screen && v.accountId === accountId)
    .map((v, i) => [v, i])
    .sort((a, b) => (b[0].savedAt - a[0].savedAt) || (a[1] - b[1]))
    .map(([v]) => v);
}

function _find(screen, accountId, id) {
  return _listOf(_load().views, screen, accountId).find((v) => v.id === String(id)) || null;
}

const _hasView = (id) => _load().views.some((v) => v.id === id);

// `base`, or `base (2)`, `(3)`… when its name is taken in `taken` (name keys);
// the suffixed name is clipped so it still fits VIEW_LIMITS.name.
function _uniqueName(base, taken) {
  if (!taken.has(_nameKey(base))) return base;
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const name = `${_clip(base, VIEW_LIMITS.name - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(_nameKey(name))) return name;
  }
}

// A fresh id, never one a readable or a held entry has.
function _newId(now, st) {
  const ids = new Set([...st.views, ...st.held].map((e) => e && e.id));
  let id;
  do {
    _seq += 1;
    id = `view-${Math.max(0, Math.floor(now)).toString(36)}-${_seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  } while (ids.has(id));
  return id;
}

const _refuse = (reason) => ({ ok: false, reason, text: TEXT[reason] });

function _tell(fn) {
  if (typeof fn !== 'function') return;
  try { fn(); } catch (err) { console.error('[saved-views] onUndone failed', err); }
}

// ── scope ───────────────────────────────────────────────────────────────────

/**
 * scopeToStored(scope) -> null | { preset } | { from, to }
 * A preset scope keeps its preset (re-anchored when applied); a brush, a zoom
 * or a typed range is stored as its two UTC days; no scope, or a scope with
 * no window, is null.
 */
export function scopeToStored(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const p = scopePresetOf(scope);
  if (p && p !== 'custom') return { preset: p };
  if (!Number.isFinite(scope.startMs) || !Number.isFinite(scope.endMs)) return null;
  const a = _day(Math.min(scope.startMs, scope.endMs));
  const b = _day(Math.max(scope.startMs, scope.endMs));
  return _isDay(a) && _isDay(b) ? { from: a, to: b } : null;
}

function _scopeFromStored(s, now) {
  if (!s) return null;
  if (s.preset) return scopeFor(s.preset, now);
  return setScopeFromBrush(s.from, s.to);
}

const _sameScope = (a, b) => (a === null || b === null ? a === b
  : a.preset === b.preset && a.from === b.from && a.to === b.to);

const _tokenSet = (tokens) => new Set(tokens.map((t) => JSON.stringify([t.key, t.value])));

function _sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

// ── reading ─────────────────────────────────────────────────────────────────

/** listViews(screen, accountId) -> View[]: that screen and that artist only, newest first (copies). */
export function listViews(screen, accountId) {
  _screen(screen);
  return _listOf(_load().views, screen, _acct(accountId)).map(_copy);
}

/** viewsForField(screen, accountId) -> [{ id, name }]: exactly K4 filterField's `views`. */
export function viewsForField(screen, accountId) {
  _screen(screen);
  return _listOf(_load().views, screen, _acct(accountId)).map((v) => ({ id: v.id, name: v.name }));
}

/**
 * activeViewFor(screen, accountId, { tokens, scope }) -> id | null: the view
 * whose tokens match the current ones as a set of key=value (order ignored)
 * and whose scope matches. K4 filterField's `activeView`.
 */
export function activeViewFor(screen, accountId, { tokens, scope } = {}) {
  _screen(screen);
  const toks = _tokensIn(tokens);
  if (!toks) return null;
  const want = _tokenSet(toks);
  const ws = scopeToStored(scope);
  const hit = _listOf(_load().views, screen, _acct(accountId))
    .find((v) => _sameSet(_tokenSet(v.tokens), want) && _sameScope(v.scope, ws));
  return hit ? hit.id : null;
}

/**
 * applyView(screen, accountId, id, { now }) -> { tokens, scope } | null.
 * `tokens` is a copy. A preset scope is scopeFor(preset, now), so "Last 28
 * days" means the last 28 days on the day it is applied; a custom range is
 * setScopeFromBrush(from, to); null clears the scope. null when the id is
 * not in that list.
 */
export function applyView(screen, accountId, id, { now } = {}) {
  _screen(screen);
  const v = _find(screen, _acct(accountId), id);
  if (!v) return null;
  const at = Number.isFinite(now) ? now : Date.now();
  return { tokens: v.tokens.map((t) => ({ ...t })), scope: _scopeFromStored(v.scope, at) };
}

/** suggestViewName(tokens) -> the tokens' labels joined with ', ', clipped to 40, or 'Saved view'. */
export function suggestViewName(tokens) {
  const words = (Array.isArray(tokens) ? tokens : [])
    .map((t) => (t && typeof t === 'object' ? String(t.label == null ? '' : t.label).trim() || String(t.value == null ? '' : t.value).trim() : ''))
    .filter(Boolean);
  const name = _clip(words.join(', '), SUGGEST_MAX).replace(/[,\s]+$/, '');
  return name || NAME_FALLBACK;
}

// ── writing ─────────────────────────────────────────────────────────────────

/**
 * saveView({ screen, accountId, name, tokens, scope }, { now })
 *   -> { ok: true, view } | { ok: false, reason, text }
 * A name already used in that list (trimmed, case ignored) is saved as
 * '<name> (2)', then (3)…; a blank name takes suggestViewName(tokens).
 * Refusals: 'full' (24 in the list), 'tokens' (more than 20 filters),
 * 'write' (a token part that is not text, a number or a boolean; storage
 * missing, blocked or full; a record of another version; a record that would
 * grow past VIEW_LIMITS.raw).
 */
export function saveView({ screen, accountId, name, tokens, scope } = {}, { now } = {}) {
  _screen(screen);
  const acc = _acct(accountId);
  if (Array.isArray(tokens) && tokens.length > VIEW_LIMITS.tokens) return _refuse('tokens');
  const toks = _tokensIn(tokens);
  if (!toks) return _refuse('write');
  const at = Number.isFinite(now) ? now : Date.now();
  const st = _load();
  if (!WRITABLE.has(st.state)) return _refuse('write');
  const list = _listOf(st.views, screen, acc);
  if (list.length >= VIEW_LIMITS.perList) return _refuse('full');
  const base = _nameIn(name) || suggestViewName(toks);
  const view = {
    id: _newId(at, st),
    screen,
    accountId: acc,
    name: _uniqueName(base, new Set(list.map((v) => _nameKey(v.name)))),
    tokens: toks,
    scope: scopeToStored(scope),
    savedAt: at,
  };
  if (!_commit(st, [view, ...st.views])) return _refuse('write');
  return { ok: true, view: _copy(view) };
}

/**
 * renameView(screen, accountId, id, name, { onUndone }?)
 *   -> { ok: true, view } | { ok: false, reason, text }
 * Refusals: 'name' (blank after trimming, or not text), 'duplicate' (another
 * view in the list has that name; a rename never adds a suffix: the person
 * typed it), 'missing' (not in that list), 'write'. A done rename pushes one
 * undo entry and shows the Undo toast; the same name again changes nothing.
 */
export function renameView(screen, accountId, id, name, { onUndone } = {}) {
  _screen(screen);
  const acc = _acct(accountId);
  const next = _nameIn(name);
  if (!next) return _refuse('name');
  const st = _load();
  const list = _listOf(st.views, screen, acc);
  const cur = list.find((v) => v.id === String(id));
  if (!cur) return _refuse('missing');
  if (cur.name === next) return { ok: true, view: _copy(cur) };
  if (list.some((v) => v.id !== cur.id && _nameKey(v.name) === _nameKey(next))) return _refuse('duplicate');
  const renamed = { ...cur, name: next };
  if (!_commit(st, st.views.map((v) => (v.id === cur.id ? renamed : v)))) return _refuse('write');
  const old = cur.name;
  const was = st.rawLen;
  const undoId = pushUndo({
    label: `Renamed the view “${old}” to “${next}”.`,
    valid: () => { const v = _find(screen, acc, cur.id); return !!v && v.name === next; },
    undo: () => _undoRename(screen, acc, cur.id, old, next, was, onUndone),
  });
  undoToast(`View renamed: ${next}.`, undoId);
  return { ok: true, view: _copy(renamed) };
}

function _undoRename(screen, acc, id, old, next, was, onUndone) {
  const st = _load();
  if (st.state !== 'ok') return false;
  const list = _listOf(st.views, screen, acc);
  const cur = list.find((v) => v.id === id);
  if (!cur || cur.name !== next) return false;
  if (list.some((v) => v.id !== id && _nameKey(v.name) === _nameKey(old))) {
    return { ok: false, reason: `Not undone: another view is called “${old}” now.` };
  }
  if (!_commit(st, st.views.map((v) => (v.id === id ? { ...v, name: old } : v)), st.held, was)) return false;
  showToast('info', `View renamed back: ${old}.`);
  _tell(onUndone);
  return true;
}

/**
 * deleteView(screen, accountId, id, { onUndone }?)
 *   -> { ok: true, view } | { ok: false, view: null, reason, text }
 * Removes the view, pushes one undo entry (valid while the view is gone) and
 * shows 'View deleted: <name>.' with Undo. The undo puts it back at its old
 * place with its stored entry, as '<name> (2)' when its name was taken
 * meanwhile; it is refused in words when the list is full again or when
 * removeViewsFor ran for its artist since, and never writes over a record it
 * could not read. A failed write shows one error toast and pushes no undo; an
 * id not in that list changes and shows nothing.
 */
export function deleteView(screen, accountId, id, { onUndone } = {}) {
  _screen(screen);
  const acc = _acct(accountId);
  const st = _load();
  const cur = _listOf(st.views, screen, acc).find((v) => v.id === String(id));
  if (!cur) return { ok: false, view: null, reason: 'missing', text: TEXT.missing };
  const index = st.views.findIndex((v) => v.id === cur.id);
  if (!_commit(st, st.views.filter((v) => v.id !== cur.id))) {
    showToast('error', TEXT.deleteFailed);
    return { ok: false, view: null, reason: 'write', text: TEXT.deleteFailed };
  }
  const gone = _copy(cur);
  const stored = st.raws.get(cur.id) || null;
  const mark = acc == null ? 0 : (_removals.get(acc) || 0);
  // A held entry with the same id reads once this view is gone: the undo
  // stays valid and brings the view back under a fresh id, keeping both.
  const twin = st.held.some((e) => e && e.id === cur.id);
  const restore = { stored, index, mark, twin, was: st.rawLen };
  const undoId = pushUndo({
    label: `Deleted the view “${gone.name}”.`,
    valid: () => twin || !_hasView(gone.id),
    undo: () => _restore(gone, restore, onUndone),
  });
  undoToast(`View deleted: ${gone.name}.`, undoId);
  return { ok: true, view: _copy(gone) };
}

function _restore(view, { stored, index, mark, twin, was }, onUndone) {
  if (view.accountId != null && (_removals.get(view.accountId) || 0) !== mark) {
    return { ok: false, reason: TEXT.restoreGone };
  }
  const st = _load();
  if (!RESTORABLE.has(st.state)) return false;
  const taken = st.views.some((v) => v.id === view.id) || st.held.some((e) => e && e.id === view.id);
  if (taken && !twin) return false;
  const id = taken ? _newId(Date.now(), st) : view.id;
  const list = _listOf(st.views, view.screen, view.accountId);
  if (list.length >= VIEW_LIMITS.perList) return { ok: false, reason: TEXT.restoreFull };
  const back = { ..._copy(view), id, name: _uniqueName(view.name, new Set(list.map((v) => _nameKey(v.name)))) };
  if (stored) st.raws.set(id, { ...stored, id });
  const next = st.views.slice();
  next.splice(Math.min(Math.max(0, index), next.length), 0, back);
  if (!_commit(st, next, st.held, was)) return false;
  showToast('info', `View restored: ${back.name}.`);
  _tell(onUndone);
  return true;
}

/**
 * removeViewsFor(accountId) -> number of entries removed: that artist's views
 * and the held entries that name that artist (0 when none, when no artist is
 * named, or when the record could not be read or written). For artist
 * removal, beside removePinsFor. Pushes no undo, and from then on the undo of
 * an older delete of that artist's view is refused.
 */
export function removeViewsFor(accountId) {
  if (typeof accountId !== 'string' || accountId === '') return 0;
  _removals.set(accountId, (_removals.get(accountId) || 0) + 1);
  const st = _load();
  if (st.state !== 'ok') return 0;
  const kept = st.views.filter((v) => v.accountId !== accountId);
  const keptHeld = st.held.filter((e) => e.accountId !== accountId);
  const removed = (st.views.length - kept.length) + (st.held.length - keptHeld.length);
  if (!removed) return 0;
  if (!_commit(st, kept, keptHeld)) {
    console.warn('[saved-views] could not remove an artist’s views; they stay unlisted');
    return 0;
  }
  return removed;
}

/** __resetSavedViewsForTest() — forget the once-per-session warnings, the id counter and the removals. */
export function __resetSavedViewsForTest() {
  _warned = new Set();
  _seq = 0;
  _removals = new Map();
}
