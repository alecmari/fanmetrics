// components/passport.js — "WHAT AM I LOOKING AT": the passport components
// (DESIGN-1.6 §4.7, §4.8, §1.1; optimize-16 wave 1b, unit 1.8, 2026-09-25).
//
// One number, at every size, says what it is, whose it is, the period, as of
// when, how exact, and compared with what:
//   micro   value, noun and exactness mark                 passportMicro()
//   tile    label, value and ONE provenance line           passportTile()
//   row     columns; shared fields print once in the head  passportRow() + blockHead()
//   legend  noun, account and period                       legendItem()
//   card    the About-this-number card                     components/about-card.js
//
// The parts, each one component (§4.7): metricLabel, sourceGlyph,
// collectorMark, periodPill, asOfStamp, exactMark, deltaChip, scopeChip,
// sectionHead, passportNumber, whereThisLives. `absent()` lives in
// components/absence.js.
//
// Rules this file keeps:
//   · every value comes from a passport field (adapters/_shared/passport.js);
//     nothing here computes a number, a date or a comparison;
//   · every interpolation is escaped (escapeHtml);
//   · every mark is SVG with currentColor, never a font-fallback glyph
//     (≈ ◐ ◇ ▲ ▼ are drawn, not typed); marks are aria-hidden and the words
//     travel in the accessible name;
//   · colour is never the only signal: an arrow or "=", a sign and a word;
//     change colour appears only when the move is unusual (§4.4);
//   · no uppercase, no letter-spaced labels;
//   · numbers use the `.n` numeral voice (--font-num, tabular lining figures).
//
// Renderer law: vanilla ESM, pure string rendering, no DOM, no Node, no
// inline handlers — interaction is delegated `data-action`
// ("passport:open", wired by components/about-card.js; "scope-reset", the
// global scope reset registered in app.js, 1.9 Plan B Task 20).
import { escapeHtml } from '../lib.js';
import { whereThisLives as _wtl } from './where-this-lives.js';
import { fmtDay, fmtCount, fmtAgeWords, parseWhen } from '../lib/passport-format.js';
import {
  METRIC_VOCAB, COLLECTOR_LANES, GRADE_WORDS, platformName, hasNumber, valueText, unitWord,
  asOfText, changeParts, isMaterial, sentencePassport, blockShared, legendText,
} from '../adapters/_shared/passport.js';
import { absent } from './absence.js';
import { correctedMark, isCorrectedPassport } from './correct-number.js';

const e = escapeHtml;

// ── glyphs (SVG, currentColor) ───────────────────────────────────────────────

/** Monochrome platform glyphs, 24×24. Platform hue is reserved for data marks. */
const PLATFORM_GLYPHS = Object.freeze({
  instagram: '<rect x="3" y="3" width="18" height="18" rx="5.2" fill="none" stroke="currentColor" stroke-width="2"/>'
    + '<circle cx="12" cy="12" r="4.1" fill="none" stroke="currentColor" stroke-width="2"/>'
    + '<circle cx="17.3" cy="6.7" r="1.25" fill="currentColor"/>',
  facebook: '<path fill="currentColor" d="M22 12a10 10 0 1 0-11.56 9.88v-6.99H7.9V12h2.54V9.8c0-2.5 1.49-3.89 3.78-3.89 1.09 0 2.24.2 2.24.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56V12h2.78l-.44 2.89h-2.34v6.99A10 10 0 0 0 22 12z"/>',
  youtube: '<path fill="currentColor" fill-rule="evenodd" d="M6 5h12a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V9a4 4 0 0 1 4-4zm4 3.6v6.8l5.8-3.4z"/>',
  youtubemusic: '<circle cx="12" cy="12" r="9.3" fill="none" stroke="currentColor" stroke-width="2"/>'
    + '<path fill="currentColor" d="M10.1 8.6l5.1 3.4-5.1 3.4z"/>',
  tiktok: '<path fill="currentColor" d="M14 3c.3 1.9 1.6 3.5 3.5 4v2.8c-1.3 0-2.5-.4-3.5-1.1v5.6a5 5 0 1 1-4.3-4.95v2.85a2.2 2.2 0 1 0 1.5 2.1V3H14z"/>',
  spotify: '<circle cx="12" cy="12" r="9.3" fill="none" stroke="currentColor" stroke-width="2"/>'
    + '<path d="M7.2 9.5c3.3-.95 7-.65 9.8 1M7.7 12.6c2.7-.75 5.7-.5 8 .85M8.3 15.5c2.1-.55 4.2-.4 6 .65" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  apple: '<path fill="currentColor" d="M17.5 3.8v11.1a2.7 2.7 0 1 1-1.7-2.5V7.6l-6 1.3v8.2a2.7 2.7 0 1 1-1.7-2.5V6z"/>',
  amazon: '<path fill="currentColor" d="M16.6 3.6v9.2a2.4 2.4 0 1 1-1.5-2.2V7l-5 1.1v6.4a2.4 2.4 0 1 1-1.5-2.2V5.6z"/>'
    + '<path d="M5.8 18.6c3.5 2 8.9 2 12.4 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  soundcloud: '<path fill="currentColor" d="M2 14v3h1.2v-3H2zm2.3-1v4h1.2v-4H4.3zm2.3-1.2v5.2h1.2v-5.2H6.6zm2.3-2v7.2h1.2V9.8H8.9zm2.3 7.2h7.3a3.6 3.6 0 0 0 .4-7.18A5.2 5.2 0 0 0 11.2 8.6V17z"/>',
  twitter: '<path fill="currentColor" d="M17.5 3h3l-6.56 7.5L21.7 21h-6.04l-4.73-6.18L5.5 21h-3l7.02-8.02L2.6 3h6.2l4.27 5.65L17.5 3zm-1.05 16h1.66L7.62 4.7H5.84L16.45 19z"/>',
  twitch: '<path fill="currentColor" d="M11.57 6.7h1.72v4.6h-1.72zm4.72 0H18v4.6h-1.71zM6.4 2 3 5.4v13.2h4.3V22l3.4-3.4h2.9L20.4 12V2zm12.3 9.2-2.9 2.9h-2.9l-2.5 2.5v-2.5H7.1V3.7h11.6z"/>',
  bluesky: '<path fill="currentColor" d="M6.3 4.6c2.2 1.6 4.6 5 5.7 6.9 1.1-1.9 3.5-5.3 5.7-6.9 1.6-1.2 4.2-2.1 4.2.9 0 .6-.35 5.1-.55 5.8-.72 2.5-3.3 3.2-5.6 2.8 4 .7 5.1 3 2.9 5.3-4.2 4.3-6-1.1-6.5-2.5l-.13-.27-.13.27c-.47 1.4-2.3 6.8-6.5 2.5-2.2-2.3-1.1-4.6 2.9-5.3-2.3.4-4.9-.3-5.6-2.8-.2-.7-.55-5.2-.55-5.8 0-3 2.6-2.1 4.2-.9z"/>',
  pandora: '<path fill="currentColor" fill-rule="evenodd" d="M6.5 3.5h6.2a5.4 5.4 0 0 1 0 10.8h-2.8v6.2H6.5zm3.4 3.1v4.6h2.6a2.3 2.3 0 0 0 0-4.6z"/>',
  deezer: '<path fill="currentColor" d="M2.5 16.5h3.8v2.2H2.5zm5.1 0h3.8v2.2H7.6zm5.1 0h3.8v2.2h-3.8zm5.1 0h3.8v2.2h-3.8zm0-3.4h3.8v2.2h-3.8zm-5.1 0h3.8v2.2h-3.8zm-5.1 0h3.8v2.2H7.6zm10.2-3.4h3.8v2.2h-3.8zm-5.1 0h3.8v2.2h-3.8zm5.1-3.4h3.8v2.2h-3.8z"/>',
});
const GLYPH_ALIAS = Object.freeze({ applemusic: 'apple', x: 'twitter', amazonmusic: 'amazon' });
const GLYPH_SIZE = Object.freeze({ micro: 12, row: 15, tile: 18, card: 28 });

function _base(platform) {
  const b = String(platform == null ? '' : platform).toLowerCase().replace(/_\d+$/, '').replace(/[\s-]+/g, '');
  return GLYPH_ALIAS[b] || b;
}

/**
 * sourceGlyph(platform, { size, label }) → the monochrome platform glyph in
 * `--text-2` (18px tile, 15px row, 28px card, 12px micro). `label: false`
 * makes it decorative (aria-hidden) when the platform is named in text beside it.
 */
export function sourceGlyph(platform, { size = 'tile', label = true } = {}) {
  const px = GLYPH_SIZE[size] || GLYPH_SIZE.tile;
  const base = _base(platform);
  if (!base) return ''; // no platform named: no glyph (never a placeholder dot)
  const body = PLATFORM_GLYPHS[base] || '<circle cx="12" cy="12" r="4.5" fill="currentColor"/>';
  const name = platformName(platform) || '';
  const a11y = label && name ? ' role="img" aria-label="' + e(name) + '"' : ' aria-hidden="true"';
  return '<svg class="pp-src pp-src--' + e(size) + '" width="' + px + '" height="' + px + '" viewBox="0 0 24 24"'
    + a11y + ' focusable="false">' + body + '</svg>';
}

/** The three collector marks, 12×12 at 1.25px stroke (§4.7). */
const COLLECTOR_GLYPHS = Object.freeze({
  // person — captured by the team
  team: '<circle cx="6" cy="3.9" r="2.05"/><path d="M1.9 10.7c.45-2.2 2.1-3.55 4.1-3.55s3.65 1.35 4.1 3.55"/>',
  // tray with an arrow — arrives automatically
  auto: '<path d="M1.5 7.1v2.6c0 .55.45 1 1 1h7c.55 0 1-.45 1-1V7.1"/><path d="M6 1.3v5.9M3.7 4.9 6 7.2l2.3-2.3"/>',
  // sheet — imported
  import: '<rect x="2" y="1.4" width="8" height="9.2" rx="1.3"/><path d="M2 4.6h8M2 7.6h8M5 4.6v6"/>',
});

/**
 * collectorMark(lane, { words, short }) → the 12px mark in `--text-3`, with
 * words at tile and card size (`words: true`) and icon-only in rows (`false`).
 * The words are the aria-label either way. Unknown lane → ''.
 */
export function collectorMark(lane, { words = true, short = false } = {}) {
  const l = COLLECTOR_LANES[lane];
  if (!l) return '';
  const text = short ? l.short : l.words;
  const svg = '<svg class="pp-cm" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor"'
    + ' stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
    + COLLECTOR_GLYPHS[lane] + '</svg>';
  return '<span class="pp-collector" data-lane="' + e(lane) + '"'
    + (words ? '' : ' role="img" aria-label="' + e(l.words) + '" title="' + e(l.words) + '"') + '>'
    + svg + (words ? '<span class="pp-collector__w">' + e(text) + '</span>' : '') + '</span>';
}

/** Exactness mark glyphs, drawn on a 10×10 box at cap height. */
const EXACT_GLYPHS = Object.freeze({
  rounded: '<path d="M1 3.9c1.15-1.05 2.3-1.05 3.45 0s2.3 1.05 3.45 0M1 7.1c1.15-1.05 2.3-1.05 3.45 0s2.3 1.05 3.45 0" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round"/>',
  partial: '<circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M5 1.1a3.9 3.9 0 0 0 0 7.8z" fill="currentColor"/>',
  standin: '<path d="M5 1.2 8.8 5 5 8.8 1.2 5z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>',
});
const EXACT_WORDS = Object.freeze({ rounded: 'rounded', partial: 'partial sample', standin: 'stand-in' });

function _exactSvg(mark, where) {
  return '<svg class="pp-xm pp-xm--' + e(mark) + ' pp-xm--' + e(where) + '" viewBox="0 0 ' + (mark === 'rounded' ? '9 10' : '10 10') + '"'
    + ' aria-hidden="true" focusable="false">' + EXACT_GLYPHS[mark] + '</svg>';
}

/**
 * exactMark(exact, { size, where }) → the exactness mark.
 *   rounded  → an SVG "≈" BEFORE the value (`where: 'pre'`), in --text-2
 *   partial  → SVG ◐ after the value
 *   standin  → SVG ◇ in charts and dense cells; the word "stand-in" at tile
 *              and row size (§1.1)
 *   no mark  → ''
 * Returns HTML; the words travel in the passport sentence, not here.
 */
export function exactMark(exact, { size = 'tile', where = null } = {}) {
  const mark = exact && exact.mark;
  if (!mark || !EXACT_GLYPHS[mark]) return '';
  const pos = where || (mark === 'rounded' ? 'pre' : 'post');
  if (mark === 'standin' && (size === 'tile' || size === 'row' || size === 'hero')) {
    return '<span class="pp-xw" aria-hidden="true">' + e(EXACT_WORDS.standin) + '</span>';
  }
  return _exactSvg(mark, pos);
}

/** exactWords(exact) → "rounded" · "partial sample" · "stand-in" · null. */
export function exactWords(exact) {
  return exact && exact.mark ? EXACT_WORDS[exact.mark] || null : null;
}

// ── labels, pills, stamps ───────────────────────────────────────────────────

/**
 * metricLabel(p, { whose, platform }) → "Followers · @eliasthornemusic".
 * 13px/500 --text; the optional "· whose" in --text-2/400. Handles are printed
 * exactly as written. `platform: true` prefixes the platform name
 * ("Instagram followers") for places with no glyph beside it.
 */
export function metricLabel(p, { whose = true, platform = false } = {}) {
  if (!p || !p.metric) return '';
  const v = METRIC_VOCAB[p.metric.kind];
  let label = p.metric.label || (v && v.label) || p.metric.noun || '';
  if (platform && p.whose && p.whose.platform) {
    label = (platformName(p.whose.platform) || '') + ' ' + String(p.metric.noun || label);
  }
  const who = whose && p.whose ? (p.whose.handle || p.whose.persona || null) : null;
  return '<span class="pp-ml">' + e(label)
    + (who ? '<span class="pp-ml__whose"> · ' + e(who) + '</span>' : '') + '</span>';
}

/**
 * periodPill(period) → the 19px capsule, ONLY for a windowed metric, built
 * from the stored window_label ("Last 28 days"). No stored label → the dashed
 * "Window not recorded". A point-in-time count → '' (a test enforces this).
 */
export function periodPill(period) {
  if (!period || period.kind !== 'window') return '';
  if (!period.recorded || !period.label) {
    return '<span class="pp-pill pp-pill--unrecorded">Window not recorded</span>';
  }
  return '<span class="pp-pill">' + e(period.label) + '</span>';
}

function _gradeMark(grade) {
  if (grade === 'aging') return '<span class="pp-fd pp-fd--aging" aria-hidden="true"></span>';
  if (grade === 'stale') {
    return '<svg class="pp-fd pp-fd--stale" width="8" height="8" viewBox="0 0 8 8" aria-hidden="true" focusable="false">'
      + '<circle cx="4" cy="4" r="3.1" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
  }
  return '';
}

/**
 * asOfStamp(p, { withAge, now }) → the 12px --text-3 stamp.
 *   fresh    "as of Sep 21 · 4 days ago"   (no mark)
 *   aging    ● "Getting old" · as of …      (7px --warn dot, x-height centred)
 *   stale    ◯ "Stale" · as of …            (SVG 1.6px --bad ring, word in --bad)
 *   stopped  "Stopped Sep 2"                (neutral, no red)
 * Block heads pass `withAge: true` (they always print the age).
 */
export function asOfStamp(p, { withAge = false, now = null } = {}) {
  if (!p || !p.asOf) return '';
  const grade = p.asOf.grade;
  if (grade === 'stopped') {
    const d = p.asOf.stoppedDate || p.asOf.dataDate;
    return '<span class="pp-asof pp-asof--stopped">Stopped' + (parseWhen(d) ? ' ' + e(fmtDay(d, now ? { now } : {})) : '') + '</span>';
  }
  const text = asOfText(p, { withAge: withAge || grade === 'aging' || grade === 'stale', now });
  if (!text) return '';
  const gradeWords = grade === 'aging' || grade === 'stale'
    ? '<span class="pp-asof__grade">' + e(GRADE_WORDS[grade]) + '</span><span class="pp-sep" aria-hidden="true">·</span>' : '';
  return '<span class="pp-asof' + (grade ? ' pp-asof--' + e(grade) : '') + '">'
    + _gradeMark(grade) + gradeWords + '<span class="pp-asof__t">' + e(text) + '</span></span>';
}

/**
 * scopeChip(scope) → the h24 accent chip with a 24px × hit area
 * (data-action="scope-reset"). `scope`: { text, lanes?: [a, b], noop? }.
 * Two lanes only when both differ. A no-op scope renders as a caption.
 *   scopeChip({ text: 'Showing Elias Thorne III accounts only' })
 */
export function scopeChip(scope) {
  if (!scope || !scope.text) return '';
  if (scope.noop) return '<span class="pp-scope-cap">' + e(scope.text) + '</span>';
  const lanes = Array.isArray(scope.lanes) && scope.lanes.length === 2 && scope.lanes[0] !== scope.lanes[1]
    ? '<span class="pp-scope__lanes">' + e(scope.lanes[0]) + ' · ' + e(scope.lanes[1]) + '</span>' : '';
  return '<span class="pp-scope">'
    + '<svg class="pp-scope__g" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M1.5 2.2h9L7.1 6.3v3.4L4.9 10.6V6.3z"/></svg>'
    + '<span class="pp-scope__t">' + e(scope.text) + '</span>' + lanes
    + '<button type="button" class="pp-scope__x" data-action="scope-reset" aria-label="Show the whole artist">'
    + '<svg width="10" height="10" viewBox="0 0 10 10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M2 2l6 6M8 2 2 8"/></svg>'
    + '</button></span>';
}

/** whereThisLives('local' | 'shared') → the caption chip. */
// 2026-09-25 optimize-16 w1e: one 'where this lives' in the app — the passport
// delegates to components/where-this-lives.js (same words and data-where; adds
// the glyph and the spoken sentence).
export function whereThisLives(scope) {
  return _wtl(scope === 'shared' ? 'shared' : 'local');
}

// ── the change ──────────────────────────────────────────────────────────────

function _arrow(kind) {
  const d = kind === 'up' ? 'M5 1.4 9 8.2H1z' : 'M5 8.6 9 1.8H1z';
  return '<svg class="pp-d__ar" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="' + d + '" fill="currentColor"/></svg>';
}

/**
 * deltaChip(p, { density, basis, flag, now }) → the ONE change component.
 *   arrow (SVG, ≥ 0.85em, min 9px) or "=", value 600 (.n), pct --text-2,
 *   basis --text-3 (omitted when the head states it: `basis: false`), flag.
 * States: up · down · No change · No measurable change · Not comparable:
 * measure changed {date} · Not enough history yet · over N days (gap).
 * A visually hidden word ("Up" / "Down") precedes the value.
 * Colour only when the move is unusual (isMaterial); otherwise the arrow is
 * --text-3 and the value --text. Flag "Unusual" only when unusual.
 * density: 'inline' (default) · 'cell' (one baseline grid, right-aligned) ·
 * 'capsule' (widgets, menu bar and Present only).
 * `over: false` drops the "over N days (about … a week)" part where the
 * caller states it itself (the About card's Compared with row).
 */
export function deltaChip(p, { density = 'inline', basis = true, flag = true, over = true, now = null } = {}) {
  const ch = changeParts(p, { now });
  if (!ch) return '';
  const dens = density === 'cell' || density === 'capsule' ? density : 'inline';
  const cls = 'pp-d pp-d--' + dens;
  if (ch.kind === 'up' || ch.kind === 'down') {
    const material = isMaterial(p);
    return '<span class="' + cls + ' pp-d--' + ch.kind + (material ? ' pp-d--material' : '') + '">'
      + _arrow(ch.kind)
      + '<span class="pp-vh">' + (ch.kind === 'up' ? 'Up ' : 'Down ') + '</span>'
      + '<span class="pp-d__v n">' + e(ch.value) + '</span>'
      + (ch.pct ? '<span class="pp-d__p n">' + e(ch.pct) + '</span>' : '')
      + (basis && ch.basis ? '<span class="pp-d__b n">' + e(ch.basis) + '</span>' : '')
      + (over && ch.over ? '<span class="pp-d__b n">' + e(ch.over) + '</span>' : '')
      + (ch.gap ? '<span class="pp-d__b">(gap)</span>' : '')
      // The flag follows the colour rule: unusual AND not a rolling gauge
      // (a rolling window swings; its size against the usual swing is in words).
      + (flag && material ? '<span class="pp-flag">Unusual</span>' : '')
      + '</span>';
  }
  if (ch.kind === 'same' || ch.kind === 'unmeasurable') {
    const word = ch.kind === 'same' ? 'No change' : 'No measurable change';
    return '<span class="' + cls + ' pp-d--flat">'
      + '<span class="pp-d__eq" aria-hidden="true">=</span>'
      + '<span class="pp-d__w">' + e(word) + '</span>'
      + (basis && ch.basis ? '<span class="pp-d__b n">' + e(ch.basis) + '</span>' : '')
      + '</span>';
  }
  // not comparable / too new: words only, in --text-2
  return '<span class="' + cls + ' pp-d--none">'
    + '<span class="pp-d__w">' + e(ch.words) + '</span>'
    + (ch.since ? '<span class="pp-d__b n">' + e(ch.since) + '</span>' : '')
    + '</span>';
}

// ── the number ──────────────────────────────────────────────────────────────

/** encodePassport(p) → the escaped JSON for a `data-pp` attribute. */
export function encodePassport(p) {
  return e(JSON.stringify(p || {}));
}

/**
 * passportNumber(p, { size, unit }) → the value as a focusable button:
 * `<button class="pp-num n" data-action="passport:open" data-pp="…">`. No
 * chrome; a --text 6% capsule on hover or focus (120ms). The accessible name
 * is the sentence passport. An absent value renders `absent()` — a hero "—"
 * always carries its reason line.
 * size: 'micro' · 'row' · 'tile' (hero, 30px) · 'card' (34px).
 */
export function passportNumber(p, { size = 'tile', unit = false } = {}) {
  if (!p) return '';
  if (!hasNumber(p)) {
    return absent(p.absent && p.absent.reason, p.absent && p.absent.detail, {
      size: size === 'row' || size === 'micro' ? 'cell' : 'hero',
    });
  }
  const pre = p.exact && p.exact.mark === 'rounded' ? exactMark(p.exact, { size }) : '';
  const post = p.exact && p.exact.mark && p.exact.mark !== 'rounded' ? exactMark(p.exact, { size }) : '';
  const u = unit ? '<span class="pp-num__unit">' + e(unitWord(p) || '') + '</span>' : '';
  return '<button type="button" class="pp-num pp-num--' + e(size) + ' n" data-action="passport:open"'
    + ' data-pp="' + encodePassport(p) + '" aria-label="' + e(sentencePassport(p)) + '">'
    + pre + '<span class="pp-num__v">' + e(valueText(p)) + '</span>' + post
    + (isCorrectedPassport(p) ? correctedMark({ compact: true }) : '') + u + '</button>';
}

/**
 * passportMicro(p) → value, noun and exactness mark, one line:
 * "≈ 6,720 subscribers". For menus, captions, chips.
 */
export function passportMicro(p) {
  if (!p) return '';
  return '<span class="pp-micro">' + passportNumber(p, { size: 'micro', unit: true }) + '</span>';
}

// ── heads and blocks ────────────────────────────────────────────────────────

/**
 * sectionHead({ title, shared, right, level, id }) → the block head.
 * h3 15/600; the shared line 13px --text-2, at most 3 fields, joined with a
 * "·" at 70%. `right` is trusted component HTML (a scope chip, controls) and
 * sits inline at every width.
 */
export function sectionHead({ title = '', shared = [], right = '', level = 3, id = null } = {}) {
  const h = level === 2 ? 'h2' : 'h3';
  const fields = (Array.isArray(shared) ? shared : []).filter((x) => x != null && x !== '').slice(0, 3);
  const line = fields.length
    ? '<p class="pp-head__shared">' + fields.map((f) => '<span class="n">' + e(f) + '</span>')
      .join('<span class="pp-sep" aria-hidden="true">·</span>') + '</p>'
    : '';
  return '<header class="pp-head pp-head--' + h + '">'
    + '<' + h + ' class="pp-head__t"' + (id ? ' id="' + e(id) + '"' : '') + '>' + e(title) + '</' + h + '>'
    + line + (right ? '<div class="pp-head__right">' + right + '</div>' : '') + '</header>';
}

/**
 * blockHead(passports, { title, scopeText, right, now, pill }) → the head
 * for a block of passports with the one-line rule applied: shared fields
 * (window or comparison, as of with age, scope) print ONCE. Returns
 * { html, shared } — pass `shared` to passportTile/passportRow so they omit
 * what the head already says. A shared window is shown as its pill.
 */
export function blockHead(passports, { title = '', scopeText = null, right = '', now = null } = {}) {
  const shared = blockShared(passports, { now, scopeText });
  const pill = shared.shared.window ? periodPill({ kind: 'window', recorded: true, label: shared.shared.window }) : '';
  const notes = shared.notes.length
    ? '<p class="pp-head__note">' + shared.notes.map((n) => e(n)).join(' · ') + '</p>' : '';
  const html = sectionHead({ title, shared: shared.fields, right: (pill ? pill : '') + (right || '') }) + notes;
  return { html, shared };
}

function _omits(shared, idx) {
  if (!shared) return { compare: false, asOf: false, window: false };
  const ex = (shared.exceptions && shared.exceptions[idx]) || [];
  return {
    compare: !!shared.shared.compare && ex.indexOf('compare') < 0,
    asOf: !!shared.shared.asOf && ex.indexOf('asOf') < 0,
    window: !!shared.shared.window,
  };
}

/**
 * passportTile(p, { shared, index, note, now, extra }) → a tile: label,
 * value and ONE provenance line. With `shared` (from blockHead) it omits the
 * fields the head prints. `note` is an optional plain sentence under the
 * change (e.g. the usual sentence); default: the passport's usual sentence,
 * or the since-switch line when the measure changed.
 */
export function passportTile(p, { shared = null, index = 0, note = undefined, now = null, extra = '' } = {}) {
  if (!p) return '';
  const om = _omits(shared, index);
  const pill = om.window ? '' : periodPill(p.period);
  const chip = deltaChip(p, { basis: !om.compare, now });
  let noteText = note;
  if (noteText === undefined) {
    noteText = null;
    const c = p.compare;
    if (c && c.sameSource && c.usualText) noteText = c.usualText + '.';
    else if (c && c.otherBase && c.otherBase.noun && p.metric && c.otherBase.noun !== p.metric.noun) {
      noteText = 'Until ' + fmtDay(c.otherBase.date, now ? { now } : {}) + ' this account was read as '
        + c.otherBase.noun + ' (' + fmtCount(c.otherBase.n) + '), a different measure.';
    }
  }
  const prov = [
    p.collector && p.collector.lane ? collectorMark(p.collector.lane, { words: true }) : '',
    om.asOf ? '' : asOfStamp(p, { now }),
  ].filter(Boolean);
  return '<article class="pp-tile" data-kind="' + e(p.metric && p.metric.kind) + '">'
    + '<div class="pp-tile__top">' + sourceGlyph(p.whose && p.whose.platform, { size: 'tile' })
    + metricLabel(p) + pill + '</div>'
    + '<div class="pp-tile__val">' + passportNumber(p, { size: 'tile' }) + '</div>'
    + (chip ? '<div class="pp-tile__chg">' + chip + '</div>' : '')
    + (noteText ? '<p class="pp-tile__note">' + e(noteText) + '</p>' : '')
    + extra
    + (prov.length ? '<div class="pp-prov">' + prov.join('<span class="pp-sep" aria-hidden="true">·</span>') + '</div>' : '')
    + '</article>';
}

/**
 * passportRow(p, { shared, index, now, collector }) → one `<tr>`: account
 * (glyph + handle + noun), value (right edge), change (cell density, one
 * baseline grid), and the as-of cell only when this row is an exception to
 * the head. The collector mark shows icon-only, and only when rows differ
 * (`collector: true`).
 */
export function passportRow(p, { shared = null, index = 0, now = null, collector = false } = {}) {
  if (!p) return '';
  const om = _omits(shared, index);
  const who = p.whose && (p.whose.handle || p.whose.persona) ? p.whose.handle || p.whose.persona : '';
  const noun = p.metric && (p.metric.label || p.metric.noun);
  const own = om.asOf ? '' : asOfStamp(p, { now });
  return '<tr class="pp-row">'
    + '<th scope="row" class="pp-row__acct"><span class="pp-row__id">'
    + sourceGlyph(p.whose && p.whose.platform, { size: 'row' })
    + '<span class="pp-row__h">' + e(who) + '</span>'
    + (noun ? '<span class="pp-row__k">' + e(noun) + '</span>' : '')
    + (!om.window ? periodPill(p.period) : '')
    + (collector && p.collector && p.collector.lane ? collectorMark(p.collector.lane, { words: false }) : '')
    + '</span></th>'
    + '<td class="pp-row__v r">' + passportNumber(p, { size: 'row' }) + '</td>'
    + '<td class="pp-row__d">' + deltaChip(p, { density: 'cell', basis: !om.compare, now }) + '</td>'
    + (own ? '<td class="pp-row__asof">' + own + '</td>' : '<td class="pp-row__asof" aria-hidden="true"></td>')
    + '</tr>';
}

/**
 * legendItem(p, { swatch }) → a chart-legend passport: noun, account, period.
 * `swatch` is a CSS colour token name for the 8px series key (platform hue is
 * allowed on data marks only).
 */
export function legendItem(p, { swatch = null, now = null } = {}) {
  if (!p) return '';
  // Only a token NAME is accepted (never a raw colour or arbitrary CSS).
  const tok = swatch && /^(--)?[a-z][a-z0-9-]*$/i.test(String(swatch))
    ? (String(swatch).startsWith('--') ? String(swatch) : '--' + swatch) : null;
  const key = tok ? '<span class="pp-key" style="--pp-key:var(' + e(tok) + ')" aria-hidden="true"></span>' : '';
  return '<span class="pp-legend">' + key + '<span class="pp-legend__t">' + e(legendText(p, { now })) + '</span></span>';
}

/** ageLine(p, { now }) → "4 days ago" (plain, for captions), or ''. */
export function ageWords(p, { now = null } = {}) {
  if (!p || !p.asOf || !now) return '';
  return fmtAgeWords(p.asOf.dataDate, { now }) || '';
}
