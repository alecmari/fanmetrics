// screens/explore/ask-pins.js — PINNED ANSWERS (unit 2.7, optimize-16 w2c,
// 2026-09-27; DESIGN-1.6 §5.6 "Pins store their figures and as-of. A pin
// re-renders with 'numbers changed since pinned' when the data moves.").
//
// A pinned ANSWER is different from a Today pin (adapters/pins-adapter.js),
// which is a bare reference whose numbers are always read fresh. An answer pin
// keeps what the answer SAID when it was pinned — the sentence, the figure, its
// unit and its as-of — alongside the question (family + chips) that re-derives
// it. Anything that shows a pin re-runs the question and compares; when the
// two disagree it says so (ask-sheet-model.js pinDiff) instead of silently
// showing the new number under the old pin.
//
//   ask.pins.v1 = { v: 1, pins: [{ id, accountId, family, params, focus, q,
//                                  sentence, fig, unit, asOf, pinnedAt }] }
//
// On this Mac only (the same posture as Today pins). Every localStorage touch
// is try/caught: no storage means pins just do not persist; nothing throws.

export const ASK_PINS_KEY = 'ask.pins.v1';
const MAX_PINS = 100;

function _ls() {
  try {
    const ls = globalThis.localStorage;
    return ls && typeof ls.getItem === 'function' ? ls : null;
  } catch (_) { return null; }
}

function _valid(p) {
  return !!(p && typeof p === 'object' && typeof p.id === 'string' && typeof p.accountId === 'string'
    && p.accountId && typeof p.family === 'string' && p.family && typeof p.q === 'string');
}

function _read() {
  const ls = _ls();
  if (!ls) return [];
  try {
    const rec = JSON.parse(ls.getItem(ASK_PINS_KEY) || 'null');
    return rec && rec.v === 1 && Array.isArray(rec.pins) ? rec.pins.filter(_valid) : [];
  } catch (_) { return []; }
}

function _write(pins) {
  const ls = _ls();
  if (!ls) return false;
  try { ls.setItem(ASK_PINS_KEY, JSON.stringify({ v: 1, pins: pins.slice(0, MAX_PINS) })); return true; } catch (_) { return false; }
}

function _sig(family, params, focus) {
  return family + '|' + JSON.stringify(params || {}) + '|' + (focus && focus.title ? String(focus.title) : '');
}

/** answerPinsFor(accountId) → that artist's pinned answers, newest first. */
export function answerPinsFor(accountId) {
  if (!accountId) return [];
  return _read().filter((p) => p.accountId === String(accountId))
    .sort((a, b) => String(b.pinnedAt || '').localeCompare(String(a.pinnedAt || '')));
}

/** findAnswerPin(accountId, family, params, focus) → the pin for this exact question, or null. */
export function findAnswerPin(accountId, family, params, focus = null) {
  const want = _sig(family, params, focus);
  return answerPinsFor(accountId).find((p) => _sig(p.family, p.params, p.focus) === want) || null;
}

/**
 * addAnswerPin({ accountId, family, params, focus, q, sentence, fig, unit, asOf }, { now })
 * → { pin, created } | null. Pinning the same question twice returns the
 * existing pin; its stored figures are NOT refreshed (that is the point).
 */
export function addAnswerPin(input, { now = null } = {}) {
  const i = input || {};
  const pin = {
    id: `ap-${(now || new Date().toISOString()).replace(/\D/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 7)}`,
    accountId: i.accountId != null ? String(i.accountId) : '',
    family: typeof i.family === 'string' ? i.family : '',
    params: i.params && typeof i.params === 'object' ? { ...i.params } : {},
    focus: i.focus && i.focus.title ? { kind: i.focus.kind || 'release', title: String(i.focus.title) } : null,
    q: String(i.q || '').slice(0, 200),
    sentence: String(i.sentence || '').slice(0, 400),
    fig: i.fig == null ? null : String(i.fig),
    unit: i.unit == null ? '' : String(i.unit).slice(0, 200),
    asOf: typeof i.asOf === 'string' ? i.asOf : null,
    pinnedAt: now || new Date().toISOString(),
  };
  if (!_valid(pin)) return null;
  const dup = findAnswerPin(pin.accountId, pin.family, pin.params, pin.focus);
  if (dup) return { pin: dup, created: false };
  const pins = _read();
  pins.unshift(pin);
  if (!_write(pins)) return null;
  return { pin, created: true };
}

/** removeAnswerPin(id) → true when a pin was removed. */
export function removeAnswerPin(id) {
  const pins = _read();
  const next = pins.filter((p) => p.id !== id);
  if (next.length === pins.length) return false;
  return _write(next);
}
