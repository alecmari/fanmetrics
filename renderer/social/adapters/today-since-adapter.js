// adapters/today-since-adapter.js — Today's "Since your last capture" (1.9
// Plan D, Today Task 11). Today's alone: only
// screens/today/widgets/desk-since.js imports it.
//
// ONE READ ON AN EXISTING CHANNEL: window.api.v2.sinceLast.load(accountId),
// called with no `since`, so the read model compares the artist's last two
// sittings (electron/v2/read-models/since-last-read-model.js). The answer is
//   { ok: true, since, sinceBasis, fromDate, toDate, newCaptures,
//     stats: [{ key, from, to, change, platforms, byPlatform }], leftOut, text }
//   | { ok: false, reason: 'no-earlier-capture' | … } | { error, code }.
//
// ACCOUNTS ARE NEVER SUMMED. A stat's from / to / change are sums over its
// platforms; this file never hands them on for Followers or Listeners. Those
// two are compared per platform from `byPlatform`, largest change first
// (ties by platform key). Streams is one row: the read model's combined gain
// across services for one artist (the hero's basis). Without `byPlatform`
// the Followers or Listeners row is a gap with words, never the sum.
//
// A row's headline is its change. A change it cannot give is null (a gap),
// with the level said in words ("Now 84,000 · No earlier reading.").
//
// Escaping is the view's job; this file returns raw strings and numbers.

import { fmtCount, fmtDay } from '../lib/passport-format.js';
import { getPlatformMeta } from '../lib.js';
import { isRoundedServiceKey } from './_shared/platform-registry.js';

export const SINCE_STATS = Object.freeze([
  Object.freeze({ key: 'followers', label: 'Followers', perPlatform: true }),
  Object.freeze({ key: 'streams', label: 'Streams', perPlatform: false }),
  Object.freeze({ key: 'listeners', label: 'Listeners', perPlatform: true }),
]);

export const NO_PER_ACCOUNT = 'Per-account figures are not in this answer yet.';
const NO_EARLIER = 'No earlier reading.';
const NOT_READ = 'Not read on both sides yet.';
export const SINCE_NOT_READ = NOT_READ;
const ROUNDED = 'Its counts are rounded.';

export function platformName(key) {
  const k = String(key || '');
  if (!k) return 'A platform';
  const meta = getPlatformMeta(k);
  return (meta && (meta.label || meta.name)) || k;
}

export const LEFT_OUT_WORDS = Object.freeze({
  'rounded-counts': (name) => name + ' left out: its counts are rounded.',
  'one-side-only': (name) => name + ' left out: read on one side only.',
  'counter-reset': (name) => name + ' left out: its count started over between the two readings.',
});

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const RE_DAY = /^\d{4}-\d{2}-\d{2}/;
const day = (v) => (typeof v === 'string' && RE_DAY.test(v) ? v.slice(0, 10) : null);

function _api() {
  return (globalThis.window && globalThis.window.api) || null;
}

function _levelWords(now) {
  return isNum(now) ? 'Now ' + fmtCount(now) + ' · ' + NO_EARLIER : NOT_READ;
}

function _platformRows(stat) {
  const rows = [];
  for (const p of Array.isArray(stat.byPlatform) ? stat.byPlatform : []) {
    if (!p || !p.platformKey) continue;
    const key = String(p.platformKey);
    // Any spelling of a rounded service (youtube_music, a _2 suffix): T11 I-S1.
    const rounded = isRoundedServiceKey(key);
    const both = isNum(p.from) && isNum(p.to);
    const change = !rounded && both ? (isNum(p.change) ? p.change : p.to - p.from) : null;
    rows.push({
      platformKey: key,
      label: platformName(key),
      change,
      now: isNum(p.to) ? p.to : null,
      rounded,
      words: change !== null ? '' : (rounded ? ROUNDED : _levelWords(isNum(p.to) ? p.to : null)),
    });
  }
  rows.sort((a, b) => {
    if (a.change === null && b.change === null) return a.platformKey.localeCompare(b.platformKey);
    if (a.change === null) return 1;
    if (b.change === null) return -1;
    return (Math.abs(b.change) - Math.abs(a.change)) || a.platformKey.localeCompare(b.platformKey);
  });
  return rows;
}

function _statVM(def, stat) {
  const s = stat && typeof stat === 'object' ? stat : { key: def.key };
  if (def.perPlatform) {
    if (!Array.isArray(s.byPlatform)) {
      return { key: def.key, label: def.label, rows: [], words: NO_PER_ACCOUNT, perPlatform: true };
    }
    const rows = _platformRows(s);
    return { key: def.key, label: def.label, rows, words: rows.length ? '' : NOT_READ, perPlatform: true };
  }
  const change = isNum(s.change) && isNum(s.from) && isNum(s.to) ? s.change : null;
  const now = isNum(s.to) ? s.to : null;
  return {
    key: def.key,
    label: def.label,
    rows: [{ platformKey: null, label: def.label, change, now, rounded: false, words: change !== null ? '' : _levelWords(now) }],
    words: '',
    perPlatform: false,
  };
}

/**
 * sinceModel(answer) -> { state: 'ok' | 'first' | 'error', stats, leftOutWords,
 *   rangeWords, fromDate, toDate, sinceBasis, newCaptures }.
 * Pure. Followers and Listeners rows come from `byPlatform` only.
 */
export function sinceModel(answer) {
  const a = answer && typeof answer === 'object' ? answer : null;
  const empty = { stats: [], leftOutWords: [], leftOutNames: [], rangeWords: '', fromDate: null, toDate: null, sinceBasis: null, newCaptures: null };
  if (!a || a.error || (a.ok !== true && a.ok !== false)) return { ...empty, state: 'error' };
  if (a.ok === false) return { ...empty, state: a.reason === 'no-earlier-capture' ? 'first' : 'error', reason: a.reason || null };
  const byKey = new Map((Array.isArray(a.stats) ? a.stats : []).filter((s) => s && s.key).map((s) => [String(s.key), s]));
  const stats = SINCE_STATS.map((def) => _statVM(def, byKey.get(def.key)));
  const leftOutWords = (Array.isArray(a.leftOut) ? a.leftOut : [])
    .filter((l) => l && LEFT_OUT_WORDS[l.reason])
    .map((l) => LEFT_OUT_WORDS[l.reason](platformName(l.platformKey)))
    .filter((w, i, all) => all.indexOf(w) === i);
  // The services left out, by name, once each (a compact tile names them; the
  // reasons are the sentences above, behind the tile's source card).
  const leftOutNames = (Array.isArray(a.leftOut) ? a.leftOut : [])
    .filter((l) => l && LEFT_OUT_WORDS[l.reason])
    .map((l) => platformName(l.platformKey))
    .filter((w, i, all) => all.indexOf(w) === i);
  const fromDate = day(a.fromDate) || day(a.since);
  const toDate = day(a.toDate);
  const rangeWords = fromDate && toDate ? fmtDay(fromDate) + ' → ' + fmtDay(toDate) : (fromDate ? 'Since ' + fmtDay(fromDate) : '');
  return {
    state: 'ok',
    stats,
    leftOutWords,
    leftOutNames,
    rangeWords,
    fromDate,
    toDate,
    sinceBasis: a.sinceBasis || null,
    newCaptures: isNum(a.newCaptures) ? a.newCaptures : null,
  };
}

/** loadSinceLast(accountId) -> sinceModel(answer). Reads only; never passes a `since`. */
export async function loadSinceLast(accountId) {
  const api = _api();
  const sl = api && api.v2 && api.v2.sinceLast;
  if (!sl || typeof sl.load !== 'function' || !accountId) return sinceModel(null);
  try {
    return sinceModel(await sl.load(String(accountId)));
  } catch (_) {
    return sinceModel(null);
  }
}
