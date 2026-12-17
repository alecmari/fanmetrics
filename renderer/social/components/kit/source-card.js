// components/kit/source-card.js — K6, the source card and its trigger (1.9
// Plan B, Task 12; spec 5.7; mockups/1.9/design-direction.src.html `.pop`
// and `.src`; rulings R67, R68).
//
//   sourceCard({ id, glyph, source, capturedAt, capturedBy, dataThrough,
//                precision, basis, runGaps, sentence, inline }) -> string
//   sourceTrigger({ id, label, expanded, inRow }) -> string
//   popPressAttrs({ pop, controls, expanded }) -> string
//
// THE CARD answers "where did this number come from" in six facts, always in
// this order (spec 5.7): Source, Captured, Captured by, Data through,
// Precision, Run. A fact that is unknown prints "Not recorded", never a
// blank, a dash or a zero. `sentence`, when given, is one line under the list.
//   glyph       one of SOURCE_GLYPHS, the six source marks (law H-8; keys of
//               adapters/provenance-map.js, pinned by the test). The card
//               writes the existing <span class="prov-glyph <key>"> and the
//               existing CSS (05-provenance.css) draws it. A missing or unknown
//               key draws "unknown" (the dashed mark): a number always shows a
//               source. The mark is never the only signal; the Source line
//               names the source in words.
//   capturedAt  an ISO date-time (printed with lib/passport-format.js
//               fmtMoment) or words the caller already formatted.
//   dataThrough an ISO day (fmtDay) or words.
//   basis       'calendar' | 'since-last-capture' (Plan A Task 11): its words
//               ride on the Data through line ("by calendar day", "since the
//               last capture"). Anything else adds nothing.
//   runGaps     null: the run is not on record ("Not recorded"). []: the run
//               was complete. [{ part, reason }]: "This reading came from a
//               run that missed <part> (<reason>)", several parts joined in
//               plain words.
//   inline      true gives .kit-source-card--inline, the card drawn in flow:
//               for the kit page and docs only. In real use the popover engine
//               (components/popover.js) shows the card in its one node.
//
// THE TRIGGER wraps a number. It is a real control (role="button",
// tabindex="0", aria-haspopup="dialog", aria-expanded, aria-controls naming
// the card's id) carrying data-action="pop", data-pop="src:<id>" and
// data-pop-press: the popover engine opens its card on a press, Enter, Space
// or the I key, and never on hover (ruling R68). At rest the number carries a
// quiet info mark after it, not an underline. `label` is the number as it
// reads ("12,400", "≈ 1.2K").
//
// HOW A TRIGGER REACHES ITS CARD. The engine's existing contract: the
// data-pop key resolves through the screen's popover context. The engine
// registers the "src:" prefix (SOURCE_POP_PREFIX) and builds sourceCard()
// from ctx.sourceCards[id] (an object or a Map), or ctx.sourceCard(id). No
// record, no card: nothing opens (the registry's L2 rule).
//
// popPressAttrs() is the attribute string every press-only popover trigger
// carries; infoTip() (components/figure-kit.js) is a wrapper over it.
//
// A press-only trigger never carries data-tip (a control has a short name on
// hover or a card on press, never both).
//
// Pure kit module: imports only from components/kit/ and
// lib/passport-format.js. The kit adds no listeners.

import { escapeHtml } from './_html.js';
import { fmtDay, fmtMoment, parseWhen } from '../../lib/passport-format.js';

/** The six source marks, by provenance key (adapters/provenance-map.js). */
export const SOURCE_GLYPHS = Object.freeze(['exact', 'rounded', 'manual', 'imported', 'passive', 'unknown']);
/** The two day bases a Data through line can name. */
export const SOURCE_BASES = Object.freeze(['calendar', 'since-last-capture']);
/** The data-pop prefix a trigger's card is resolved under. */
export const SOURCE_POP_PREFIX = 'src:';
/** The words for a fact that is not on record. */
export const NOT_RECORDED = 'Not recorded';
/** The six facts, in the order spec 5.7 gives them. */
export const SOURCE_FACTS = Object.freeze(['Source', 'Captured', 'Captured by', 'Data through', 'Precision', 'Run']);

/** The words each day basis adds (Plan A Task 11); the age meter (K14) uses them too. */
export const BASIS_WORDS = Object.freeze({ calendar: 'by calendar day', 'since-last-capture': 'since the last capture' });
const RUN_COMPLETE = 'The run was complete';
const RUN_MISSED = 'This reading came from a run that missed';

const text = (v) => (v == null ? '' : String(v).trim());

// An ISO date or date-time is printed by passport-format; words pass as they
// are. Anything else empty is unknown.
function when(v, fmt) {
  const s = text(v);
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s) && parseWhen(s)) {
    const out = fmt(s, { absent: null });
    if (typeof out === 'string' && out) return out;
  }
  return s;
}

function joinWords(list) {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** The Run line's words, or '' when the run is not on record. */
function runWords(runGaps) {
  if (!Array.isArray(runGaps)) return '';
  const parts = runGaps
    .map((g) => (g && typeof g === 'object' ? g : { part: g }))
    .map((g) => ({ part: text(g.part), reason: text(g.reason) }))
    .filter((g) => g.part);
  if (!runGaps.length) return RUN_COMPLETE;
  if (!parts.length) return `${RUN_MISSED} part of its work`;
  return `${RUN_MISSED} ${joinWords(parts.map((g) => (g.reason ? `${g.part} (${g.reason})` : g.part)))}`;
}

const glyphKey = (g) => (SOURCE_GLYPHS.includes(g) ? g : 'unknown');

function fact(term, value, extra = '') {
  const v = text(value);
  const dd = v
    ? `<dd class="kit-source-card__value">${extra}${escapeHtml(v)}</dd>`
    : `<dd class="kit-source-card__value is-missing">${extra}${NOT_RECORDED}</dd>`;
  return `<dt class="kit-source-card__term">${escapeHtml(term)}</dt>${dd}`;
}

/** sourceCard(facts) -> the card. See the header. */
export function sourceCard({
  id = '', glyph, source, capturedAt, capturedBy, dataThrough, precision, basis, runGaps = null, sentence, inline = false,
} = {}) {
  const key = glyphKey(glyph);
  const mark = `<span class="kit-source-card__glyph"><span class="prov-glyph ${escapeHtml(key)}" aria-hidden="true"></span></span>`;
  const through = when(dataThrough, fmtDay);
  const basisWords = through && BASIS_WORDS[basis] ? BASIS_WORDS[basis] : '';
  const throughDd = through
    ? `<dd class="kit-source-card__value">${escapeHtml(through)}`
      + (basisWords ? ` <span class="kit-source-card__note">${escapeHtml(basisWords)}</span>` : '') + '</dd>'
    : `<dd class="kit-source-card__value is-missing">${NOT_RECORDED}</dd>`;
  const line = text(sentence);
  const cls = `kit-source-card${inline ? ' kit-source-card--inline' : ''}`;
  return `<div class="${cls}"${text(id) ? ` id="${escapeHtml(text(id))}"` : ''} data-source-glyph="${escapeHtml(key)}">`
    + '<dl class="kit-source-card__facts">'
    + fact(SOURCE_FACTS[0], source, mark)
    + fact(SOURCE_FACTS[1], when(capturedAt, fmtMoment))
    + fact(SOURCE_FACTS[2], capturedBy)
    + `<dt class="kit-source-card__term">${escapeHtml(SOURCE_FACTS[3])}</dt>${throughDd}`
    + fact(SOURCE_FACTS[4], precision)
    + fact(SOURCE_FACTS[5], runWords(runGaps))
    + '</dl>'
    + (line ? `<p class="kit-source-card__sentence">${escapeHtml(line)}</p>` : '')
    + '</div>';
}

/**
 * popPressAttrs({ pop, controls, expanded }) -> ' data-pop="…" data-pop-press
 * aria-haspopup="dialog" aria-expanded="…"' (plus aria-controls when given).
 * The popover engine opens such a trigger on a press, Enter, Space or the I
 * key, never on hover. Throws without a pop key.
 */
export function popPressAttrs({ pop, controls, expanded = false } = {}) {
  const key = text(pop);
  if (!key) throw new Error('popPressAttrs: a pop key is required');
  return ` data-pop="${escapeHtml(key)}" data-pop-press aria-haspopup="dialog" aria-expanded="${expanded ? 'true' : 'false'}"`
    + (text(controls) ? ` aria-controls="${escapeHtml(text(controls))}"` : '');
}

// The mockup's info mark (#i-info): a ring with the letter i, in currentColor.
const INFO_MARK = '<svg class="kit-source-trigger__icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + '<circle cx="8" cy="8" r="6.2"/>'
  + '<path d="M8 7.25v4"/>'
  + '<circle cx="8" cy="4.9" r=".95" fill="currentColor" stroke="none"/></svg>';

/** sourceTriggerName(label) -> the trigger's spoken name for a number as it reads. */
export function sourceTriggerName(label) {
  return `${text(label)}, where this number came from`;
}

/**
 * sourceTrigger({ id, label, expanded, inRow }) -> the number as a control
 * that opens its source card. `id` is the card's id; `label` the number as it
 * reads. Throws without either. `inRow: true` (1.9 Plan D Task 15a) takes the
 * trigger out of the Tab order (tabindex="-1") and marks it data-row-trigger:
 * a list of rows is one Tab stop, and I on a focused [data-row] opens the
 * first row trigger inside it (components/popover.js pressKey).
 */
export function sourceTrigger({ id, label, expanded = false, inRow = false } = {}) {
  const cardId = text(id);
  const num = text(label);
  if (!cardId) throw new Error('sourceTrigger: the card id is required');
  if (!num) throw new Error('sourceTrigger: a label (the number) is required');
  return `<span class="kit-source-trigger${expanded ? ' is-open' : ''}" role="button" tabindex="${inRow ? '-1' : '0'}"${inRow ? ' data-row-trigger' : ''}`
    + ` aria-label="${escapeHtml(sourceTriggerName(num))}"`
    + ` data-action="pop"${popPressAttrs({ pop: SOURCE_POP_PREFIX + cardId, controls: cardId, expanded })}>`
    + `<span class="kit-source-trigger__num">${escapeHtml(num)}</span>`
    + `<span class="kit-source-trigger__mark">${INFO_MARK}</span></span>`;
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze([
  'complete', 'with-gaps', 'unknown-fields', 'rounded-source', 'trigger-rest', 'trigger-hover', 'trigger-pressed', 'trigger-focus', 'trigger-open', 'in-row',
]);

const SPOTIFY = Object.freeze({
  glyph: 'exact',
  source: 'Spotify for Artists, read on screen',
  capturedAt: 'Nov 9, 4:12 PM',
  capturedBy: 'Al, on the studio Mac',
  dataThrough: 'Nov 7',
  basis: 'calendar',
  precision: 'Exact, as the service shows it',
  runGaps: [],
});

const spec = (state, label, html) => Object.freeze({ state, label, html });
const card = (id, facts) => sourceCard({ id, ...facts, inline: true });
const number = (inner) => `<div class="kit-source-num"><span class="kit-source-num__label">Monthly listeners</span><span class="kit-source-num__fig">${inner}</span></div>`;
const force = (html, cls) => html.replace('class="kit-source-trigger', `class="kit-source-trigger ${cls}`);

export const SPECIMENS = Object.freeze([
  spec('complete', 'Every fact on record; the run was complete', card('kitsp-src-complete', SPOTIFY)),
  spec('with-gaps', 'The run missed a part, and the card says why',
    card('kitsp-src-gaps', {
      ...SPOTIFY,
      runGaps: [{ part: 'the audience page', reason: 'it did not load' }, { part: 'the release list' }],
    })),
  spec('unknown-fields', 'Facts that are not on record say so, never a blank',
    card('kitsp-src-unknown', { glyph: null, source: '', capturedAt: null, capturedBy: '', dataThrough: null, precision: '', runGaps: null })),
  spec('rounded-source', 'The service rounds it; the mark and words say so',
    card('kitsp-src-rounded', {
      ...SPOTIFY,
      glyph: 'rounded',
      source: 'Instagram, read on screen',
      basis: 'since-last-capture',
      precision: 'Rounded by the service to the nearest 100',
      sentence: 'A change under 100 does not show until the service moves its rounding.',
    })),
  spec('trigger-rest', 'A number you can press for its source, at rest',
    number(sourceTrigger({ id: 'kitsp-src-rest', label: '12,408' }))),
  spec('trigger-hover', 'Hover: the mark steps up a tone',
    number(force(sourceTrigger({ id: 'kitsp-src-hover', label: '12,408' }), 'is-hover'))),
  spec('trigger-pressed', 'Pressed: the mark in full ink, no scale',
    number(force(sourceTrigger({ id: 'kitsp-src-pressed', label: '12,408' }), 'is-pressed'))),
  spec('trigger-focus', 'Keyboard focus; Enter, Space or I opens it',
    number(force(sourceTrigger({ id: 'kitsp-src-focus', label: '12,408' }), 'is-focus'))),
  spec('trigger-open', 'Open: the card open by its number',
    `<div class="kit-source-pair">${number(sourceTrigger({ id: 'kitsp-src-open', label: '12,408', expanded: true }))}`
      + `${card('kitsp-src-open', SPOTIFY)}</div>`),
  spec('in-row', 'In a row: one Tab stop for the row, I on the row opens it',
    number(sourceTrigger({ id: 'kitsp-src-row', label: '12,408', inRow: true }))),
]);
