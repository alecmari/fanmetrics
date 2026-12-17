// adapters/_shared/source-card.js — 1.9 Plan D, Group 0, Task 1: a number's
// sourceFacts (Plan E, electron/v2/read-models/presentation/source-facts.js)
// to the kit source card's options (components/kit/source-card.js, K6).
//
//   sourceCardFrom(facts, { id, sentence, platform, runGaps, importId })
//     -> the exact sourceCard() options, or null for no card
//   setRunGapsResolver(fn | null)    the one plug for Plan C Task 12
//   collectSourceCards(entries)      -> Map<id, options>, for setPopoverContext
//   sourceCardId(...parts)           -> 'src-<parts>'
//
// Both empty forms of sourceFacts (null, or all seven keys null) give no card.
// Any single empty fact is passed as '' and the card prints "Not recorded".
// The codes (dataThroughBasis, precision, source) are only ever turned into
// words; `facts.basis` is turned into words and never branched on. The kit's
// own `basis` names a day basis, which no sourceFacts carries: always null.
//
// How a screen registers its cards: in its one setPopoverContext(...) call,
// add `sourceCards: collectSourceCards([...])`, and draw a number as
// kit.sourceTrigger({ id, label }) only when its id is in that map.
//
// Pure module: no window, no DOM.

import { fmtDay } from '../../lib/passport-format.js';
import { SOURCE_GLYPHS } from '../../components/kit/source-card.js';

const KEYS = Object.freeze(['source', 'capturedAt', 'capturedBy', 'dataThrough', 'dataThroughBasis', 'precision', 'basis']);

/** How each source was read, in words. */
export const SOURCE_WORDS = Object.freeze({
  scrape: 'read on screen',
  api: 'read from the service',
  imported: 'imported from a file',
  passive: 'read while you browsed',
  manual: 'typed in by hand',
});

/** The words a data-through basis adds after the day. */
export const THROUGH_WORDS = Object.freeze({
  reported: ', as the service states it',
  assumed: ', the day before it was read',
  'read-day': ', the day it was read',
});

const PRECISION_WORDS = Object.freeze({
  exact: 'Exact, as the service shows it',
  rounded: 'Rounded by the service',
});

const BASIS_PHRASES = Object.freeze({
  lifetime: 'Lifetime total',
  window: 'Over one window',
});

const GLYPH_BY_SOURCE = Object.freeze({
  imported: 'imported', manual: 'manual', passive: 'passive', api: 'exact', scrape: 'exact',
});

const NO_LABEL = 'A Mac with no name on record';

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const capital = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

let _resolver = null;

/** setRunGapsResolver(fn | null): fn(importId) -> Array | null, synchronous. */
export function setRunGapsResolver(fn) {
  _resolver = typeof fn === 'function' ? fn : null;
}

function glyphFor(facts) {
  if (facts.precision === 'rounded') return 'rounded';
  const g = has(GLYPH_BY_SOURCE, facts.source) ? GLYPH_BY_SOURCE[facts.source] : 'unknown';
  return SOURCE_GLYPHS.includes(g) ? g : 'unknown';
}

function sourceWords(source, platform) {
  const words = has(SOURCE_WORDS, source) ? SOURCE_WORDS[source] : '';
  if (!words) return '';
  const p = str(platform);
  return p ? `${p}, ${words}` : capital(words);
}

function capturedByWords(by) {
  if (!by || typeof by !== 'object') return '';
  const label = str(by.label);
  if (label) return label;
  return by.peerId != null && String(by.peerId).trim() ? NO_LABEL : '';
}

function throughWords(day, basis) {
  if (day == null || day === '') return '';
  const printed = fmtDay(day, { absent: null });
  const dayWords = typeof printed === 'string' && printed ? printed : String(day);
  return dayWords + (has(THROUGH_WORDS, basis) ? THROUGH_WORDS[basis] : '');
}

function precisionWords(precision, basis) {
  const head = has(PRECISION_WORDS, precision) ? PRECISION_WORDS[precision] : '';
  const b = str(basis);
  if (!b) return head;
  const tail = has(BASIS_PHRASES, b) ? BASIS_PHRASES[b] : capital(b);
  return head ? `${head} · ${tail}` : tail;
}

function runGapsFor(runGaps, importId) {
  if (runGaps !== undefined) return runGaps;
  if (importId == null || !_resolver) return null;
  try {
    const out = _resolver(importId);
    return Array.isArray(out) ? out : null;
  } catch (err) {
    if (typeof console !== 'undefined') console.error('[source-card] run gaps lookup failed', err);
    return null;
  }
}

/** sourceCardFrom(facts, opts) -> sourceCard() options, or null. See the header. */
export function sourceCardFrom(facts, { id, sentence = '', platform = null, runGaps, importId = null } = {}) {
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return null;
  if (KEYS.every((k) => facts[k] == null)) return null;
  return {
    id,
    glyph: glyphFor(facts),
    source: sourceWords(facts.source, platform),
    capturedAt: facts.capturedAt == null ? '' : facts.capturedAt,
    capturedBy: capturedByWords(facts.capturedBy),
    dataThrough: throughWords(facts.dataThrough, facts.dataThroughBasis),
    precision: precisionWords(facts.precision, facts.basis),
    basis: null,
    runGaps: runGapsFor(runGaps, importId),
    sentence: sentence == null ? '' : sentence,
  };
}

/** collectSourceCards([{ id, facts, sentence?, platform?, runGaps?, importId? }]) -> Map. */
export function collectSourceCards(entries) {
  const out = new Map();
  const seen = new Set();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e !== 'object') continue;
    if (seen.has(e.id)) throw new Error(`collectSourceCards: two cards share the id "${e.id}"`);
    seen.add(e.id);
    const opts = { id: e.id, sentence: e.sentence, platform: e.platform, importId: e.importId };
    if (has(e, 'runGaps')) opts.runGaps = e.runGaps;
    const card = sourceCardFrom(e.facts, opts);
    if (card) out.set(e.id, card);
  }
  return out;
}

/** sourceCardId('spotify', 'Monthly listeners') === 'src-spotify-monthly-listeners'. */
export function sourceCardId(...parts) {
  return 'src-' + parts.map((p) => String(p == null ? '' : p).toLowerCase().replace(/[^a-z0-9]+/g, '-')).join('-');
}
