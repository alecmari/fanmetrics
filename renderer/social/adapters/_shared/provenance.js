// adapters/_shared/provenance.js — ORIGIN GLYPH + CAPTURED-AT, for every number.
//
// Unit U-08 (overnight renderer port, W0-A). Register L3:
//
//   H-1  (FLOOR) "Every number carries provenance. Rendering a metric without
//        its origin glyph + captured-at is a defect, not a style choice."
//   H-7  Provenance glyphs are SHAPE-ONLY and COLOUR-NEUTRAL — "color never
//        encodes provenance so there's no collision with --good/--bad up/down
//        semantics."
//   H-8  The glyph set is FIXED: ● filled exact/API · ◍ ring rounded ·
//        ■ square manual · ◆ diamond imported · ◐ half passive · ─ ─ dashed
//        carried-forward. Rounded values display with `~`.
//
// This module is the pairing rule, not a second enum. The raw-vocabulary
// mapping stays where DESIGN-SPEC §2 put it — `adapters/provenance-map.js`,
// "the ONE provenance enum mapping module" — and `normalizeOrigin()` delegates
// to it. What lives here is what that module does not model: the glyph
// characters, the legend meanings, the `~` rule, and the mechanical form of
// "a glyph and a captured-at travel together or neither is printed".
//
// ─────────────────────────────────────────────────────────────────────────────
// THE ONE EXTENSION, RECORDED — SD-U08-1 (carried-forward).
//
// `provenance-map.js` models six keys: exact · rounded · manual · imported ·
// passive · unknown. It does NOT model H-8's sixth ORIGIN, carried-forward, so
// a `'forward-fill'` source normalises to `unknown` there — which would print a
// dashed-ring "Unknown" mark where the law asks for a dashed SEGMENT meaning
// "last known value, not measured that day". `provenance-map.js` is not on
// U-08's writable list tonight, so this module recognises the carried-forward
// vocabulary itself, BEFORE delegating, and the row belongs in
// `provenance-map.js` the next time that file is writable. This is a strict
// extension: every one of the six keys that module already owns still resolves
// through it, and nothing here re-maps a vocabulary it already claims.
// ─────────────────────────────────────────────────────────────────────────────
//
// Renderer law: vanilla JS/ESM, pure functions, no DOM, no fetch, no Node.
import { escapeHtml } from '../../lib.js';
import { normalizeProvenance } from '../provenance-map.js';
import { toIsoDate, stampText, NOT_A_CAPTURE } from './dataset-clock.js';

/**
 * The origin keys, in the register's own order. `unknown` is deliberately NOT
 * in this list: it is the ABSENCE of a known origin, not a seventh origin, and
 * a legend that lists it as one implies it is a way a number can be captured.
 */
export const PROV_ORIGINS = Object.freeze([
  'exact', 'rounded', 'manual', 'imported', 'passive', 'forward',
]);

/**
 * The FIXED glyph set (H-8), shape-only and colour-neutral. Six marks for six
 * origins. `unknown` maps to `null` — there is no glyph for "we do not know
 * where this came from", and inventing one would let a number pass H-1 without
 * actually carrying provenance.
 *
 * These are the CHARACTER forms, for stamps, legends, popovers and mono
 * kickers. The BADGE form is CSS-drawn (`.prov-glyph.<key>`, 05-provenance.css)
 * — see PROV_GLYPH_CLASS below.
 */
export const PROV_GLYPH = Object.freeze({
  exact: '●',
  rounded: '◍',
  manual: '■',
  imported: '◆',
  passive: '◐',
  forward: '─ ─',
  unknown: null,
});

/** Short display labels. Title case, one word where one word will do. */
export const PROV_LABEL = Object.freeze({
  exact: 'Exact',
  rounded: 'Rounded',
  manual: 'Manual',
  imported: 'Imported',
  passive: 'Passive',
  forward: 'Carried forward',
  unknown: 'Unknown',
});

/**
 * The legend line for each origin, lifted from the DESIGN-SPEC §2 table. This
 * is the copy the "Data honesty" popover renders everywhere it appears — one
 * component, one set of sentences, so the legend cannot drift between the
 * screen that shows it and the screen that shows it again.
 *
 * Voice is dry-plain (B-8): what it is, then what it means for the number.
 */
export const PROV_MEANING = Object.freeze({
  exact: 'Read exactly, from the platform’s own API.',
  rounded: 'The platform reported an approximation, not an exact figure.',
  manual: 'Entered by hand.',
  imported: 'Imported from a file the platform exported.',
  passive: 'Captured passively while the page was open.',
  forward: 'Last known value — not measured that day.',
  unknown: 'No origin was recorded for this value.',
});

/**
 * The `.prov-glyph` modifier class for the CSS-drawn badge form. `forward` maps
 * to `null` because 05-provenance.css draws no carried-forward mark: a carried
 * value is rendered as a DASHED LINE SEGMENT on the series it belongs to, which
 * is a chart concern (U-13), not a badge. A caller that reaches for a badge
 * class here and gets `null` is being told to dash the segment instead.
 */
export const PROV_GLYPH_CLASS = Object.freeze({
  exact: 'exact',
  rounded: 'rounded',
  manual: 'manual',
  imported: 'imported',
  passive: 'passive',
  forward: null,
  unknown: 'unknown',
});

/**
 * The origins whose values are APPROXIMATIONS and therefore print with `~`
 * (H-8). Exactly one today. It is a Set rather than a boolean on `rounded` so
 * that adding a second approximate origin is one edit in one place.
 */
export const PROV_ROUNDED = Object.freeze(new Set(['rounded']));

/** The rounding mark. One character, one place. */
export const ROUND_MARK = '~';

// Carried-forward raw vocabulary — the SD-U08-1 extension. Everything else
// falls through to provenance-map.js unchanged.
const _FORWARD_RAW = Object.freeze(new Set([
  'forward', 'forward-fill', 'forward_fill', 'forwardfill', 'carried', 'carried-forward', 'carried_forward',
]));

/**
 * normalizeOrigin(raw) → { key, rank, label, glyph, glyphClass, meaning, rounded }
 *
 * `raw` is any of the source vocabularies across the schema, or nullish.
 * Unrecognised input resolves to `unknown` with a `null` glyph — a safe,
 * renderable, and HONEST fallback: the caller gets a shape it can render and a
 * glyph it cannot print, which is the correct outcome for a number whose origin
 * was never recorded.
 *
 * `rank` is passed straight through from provenance-map.js (009-pinned for
 * followers_source). Carried-forward is ranked `0` alongside `unknown`: it is
 * not a reading at all, so it must never out-rank one.
 */
export function normalizeOrigin(raw) {
  const norm = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (_FORWARD_RAW.has(norm)) {
    return {
      key: 'forward',
      rank: 0,
      label: PROV_LABEL.forward,
      glyph: PROV_GLYPH.forward,
      glyphClass: PROV_GLYPH_CLASS.forward,
      meaning: PROV_MEANING.forward,
      rounded: false,
    };
  }
  const { key, rank } = normalizeProvenance(raw);
  return {
    key,
    rank,
    label: PROV_LABEL[key],
    glyph: PROV_GLYPH[key],
    glyphClass: PROV_GLYPH_CLASS[key],
    meaning: PROV_MEANING[key],
    rounded: PROV_ROUNDED.has(key),
  };
}

/** provGlyph(raw) → the glyph character, or `''` when there is no known origin. */
export function provGlyph(raw) {
  return normalizeOrigin(raw).glyph || '';
}

/** isRounded(raw) → true when the value is an approximation and carries `~`. */
export function isRounded(raw) {
  return normalizeOrigin(raw).rounded;
}

/** isCarriedForward(raw) → true when the value was not measured that day. */
export function isCarriedForward(raw) {
  return normalizeOrigin(raw).key === 'forward';
}

/**
 * markRounded(text, raw) → the figure with its `~` (H-8).
 *
 * Prefix, not suffix, and applied to the WHOLE figure rather than to a compact
 * abbreviation only: `~1.24M` and `~1,240,000` both say the same true thing,
 * which is that the platform reported an approximation. A non-rounded origin
 * gets the text back untouched — the mark means something, so it is never
 * applied defensively.
 */
export function markRounded(text, raw) {
  const s = text == null ? '' : String(text);
  if (!s) return s;
  return isRounded(raw) ? ROUND_MARK + s : s;
}

/**
 * provenanceOf({ source, capturedAt }) → the H-1 pair.
 *
 * THE PAIRING IS THE POINT. H-1 asks for an origin glyph AND a captured-at, and
 * this returns them as one object with one `complete` flag, so a surface cannot
 * accidentally print half of the requirement and read as compliant.
 *
 *   { key, label, glyph, glyphClass, meaning, rounded,
 *     capturedAt,          — 'YYYY-MM-DD' | null, UTC-truncated
 *     stamp,               — 'as of <iso>' | 'local · not a capture'
 *     complete,            — a known origin AND a real capture date
 *     aria }               — the accessible sentence
 *
 * `complete: false` is not an error state, it is a TYPED one: it tells the
 * caller to render U-09's typed-absent form for the provenance slot rather than
 * a bare glyph, a bare date, or nothing at all.
 */
export function provenanceOf({ source, capturedAt } = {}) {
  const o = normalizeOrigin(source);
  const at = toIsoDate(capturedAt);
  const complete = o.glyph !== null && at !== null;
  const parts = [];
  parts.push(o.key === 'unknown' ? 'Source not recorded' : 'Source: ' + o.label);
  parts.push(at === null ? NOT_A_CAPTURE : 'captured ' + at);
  return {
    key: o.key,
    label: o.label,
    glyph: o.glyph,
    glyphClass: o.glyphClass,
    meaning: o.meaning,
    rounded: o.rounded,
    capturedAt: at,
    stamp: stampText(at),
    complete,
    aria: parts.join(' · '),
  };
}

/**
 * provenanceTitle(p) → the tooltip line DESIGN-SPEC §2 specifies:
 * `source · captured_at · freshness`, with freshness supplied by the caller
 * (only the caller knows the surface's own cadence) and simply omitted when it
 * is not known — never filled with a guess.
 */
export function provenanceTitle(p, freshness) {
  if (!p) return '';
  const bits = [p.key === 'unknown' ? PROV_LABEL.unknown : p.label];
  bits.push(p.capturedAt === null ? NOT_A_CAPTURE : p.capturedAt);
  if (freshness) bits.push(String(freshness));
  return bits.join(' · ');
}

/**
 * provenanceGlyphHTML(p, { size }) → the CSS-drawn badge glyph, escaped.
 *
 * The shape-only mark on its own, for a KPI chip suffix or a chart capture-
 * point. Returns `''` when there is no badge to draw (unknown origin with no
 * class, or carried-forward, which dashes its segment instead) — an empty
 * string is the honest output, because there is genuinely no mark to print.
 *
 * Colour is never set here: the glyph inherits `currentColor` (H-7).
 */
export function provenanceGlyphHTML(p, { size = 'md' } = {}) {
  if (!p || !p.glyphClass) return '';
  const cls = size === 'sm' ? p.glyphClass + ' sm' : p.glyphClass;
  return '<span class="prov-glyph ' + escapeHtml(cls) + '" aria-hidden="true"></span>';
}

/**
 * PROV_LEGEND — the six-row legend, ordered, for the one "Data honesty"
 * popover. Built from the tables above so the legend can never list a glyph the
 * renderer does not actually print, or omit one it does.
 */
export const PROV_LEGEND = Object.freeze(
  PROV_ORIGINS.map((key) => Object.freeze({
    key,
    glyph: PROV_GLYPH[key],
    label: PROV_LABEL[key],
    meaning: PROV_MEANING[key],
  })),
);
