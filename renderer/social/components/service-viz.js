// components/service-viz.js — VISUAL-FIRST service vocabulary (1.7, 2026-10-12).
//
// Owner directive 2026-10-12: "Don't over crowd with text. Use colors and logos
// to make stuff visually apparent without cramming text everywhere."
// Spec: docs/v5-redesign/VISUAL-FIRST-17.md. Styles: styles/05-service-viz.css.
//
// Four primitives, one per idea:
//   serviceLogo(platform, opts)      → brand logo; dimmed when left out; a quiet
//                                      ring when its data is behind (never a tiny
//                                      dot as the only signal: the words ride in
//                                      the title + accessible name).
//   serviceChip(item, opts)          → logo + one number (+ tiny muted suffix).
//   serviceBar(items, opts)          → ONE stacked bar, a segment per service in
//                                      its paint colour, width ∝ its gain, with a
//                                      logo+number legend under it.
//   coverageRow(items, opts)         → small logos, excluded/stale ones dimmed,
//                                      and a tiny "n/m".
//
// HONESTY (kept by every primitive):
//   · The bar draws each service's OWN gain over its OWN window. The sum is the
//     caller's (read model's) number; this module never adds figures up.
//   · ≈ stays on a rounded figure, in the legend and in the accessible name.
//   · A left-out service is still drawn: dimmed logo ("—" in a full legend, none
//     in a topPairs legend), and its
//     reason in the title, the aria-label and the ⓘ.
//   · A non-positive gain gets no bar width (a bar cannot show a drop); its
//     signed number still prints in the legend.
//   · Windows: the most common span is said once (in the ⓘ); a legend item shows
//     its own span as a muted suffix only when it differs.
//
// Item shape (plain text everywhere; escaped here):
//   { platform, label, gain:number|null, rounded:boolean, span:string,
//     included:boolean, reason:string, state:'current'|'behind'|'stale',
//     title:string }
// `breakdownChips()` (screens/music/catalog/report-model.js) returns this shape.
//
// Renderer law: vanilla ESM, pure, no DOM, no clock; every value escapeHtml'd.

import { escapeHtml } from '../lib.js';
import { fmtSigned } from '../lib/passport-format.js';
import { foldStreamingPlatform } from '../adapters/_shared/platform-registry.js';
import { pfColorVar } from '../platform-palette.js';
import { platformLogo, infoTip } from './figure-kit.js';

const e = escapeHtml;
const APPROX = '≈ ';
const STATES = new Set(['current', 'behind', 'stale']);

function _num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * serviceKey(platform, label) → canonical key for logo + paint. A row labelled
 * "YouTube Music" is YouTube Music even when filed under the bare `youtube`
 * lane alias; `apple` folds to `applemusic`.
 */
export function serviceKey(platform, label = '') {
  if (label === 'YouTube Music') return 'youtubemusic';
  return foldStreamingPlatform(platform).replace(/_\d+$/, '');
}

/** The service's paint colour (theme-tuned --pf-* token), never a raw hex. */
export function serviceColor(platform, label = '') {
  return pfColorVar(serviceKey(platform, label), 'var(--text-3)');
}

// Services whose bar/tick paint is the BRAND colour of their logo (tokens
// --svc-<key> in styles/05-service-viz.css: the logo's own hue, lightness tuned
// per theme so each stays >= 3:1 on the bar track). Any other key falls back to
// the cooled chart paint (--pf-*).
export const SERVICE_BRAND_KEYS = Object.freeze([
  'spotify', 'applemusic', 'youtubemusic', 'youtube', 'amazon', 'pandora', 'soundcloud',
]);
const BRAND_SET = new Set(SERVICE_BRAND_KEYS);

/**
 * serviceBrandColor(platform, label) → the colour of the service's LOGO as a
 * theme-aware token, with the --pf paint as its fallback. Segments and legend
 * ticks use this so a bar reads as its logos.
 */
export function serviceBrandColor(platform, label = '') {
  const key = serviceKey(platform, label);
  const base = serviceColor(platform, label);
  return BRAND_SET.has(key) ? `var(--svc-${key}, ${base})` : base;
}

function _state(s) { return STATES.has(s) ? s : 'current'; }

/** The figure as printed: "≈ +1,064" / "+345" / "−12" / null. */
export function serviceFigure(item) {
  const g = _num(item && item.gain);
  if (!item || item.included === false || g === null) return null;
  return `${item.rounded ? APPROX : ''}${fmtSigned(g)}`;
}

/** One plain sentence for an item (title text, aria, ⓘ lines). */
export function serviceSentence(item) {
  if (!item) return '';
  if (item.title) return String(item.title);
  const name = String(item.label || item.platform || '');
  const fig = serviceFigure(item);
  if (fig === null) return `${name}: left out${item.reason ? `, ${item.reason}` : ''}`;
  return `${name}: ${fig}${item.span ? ` over ${item.span}` : ''}`;
}

/**
 * serviceLogo(platform, { size, label, dim, state, title }) — the brand mark.
 * dim: left out of the figure (opacity). state 'behind'|'stale': an amber /
 * muted ring. The title (hover) carries the words.
 */
export function serviceLogo(platform, { size = 16, label = '', dim = false, state = 'current', title = '' } = {}) {
  const key = serviceKey(platform, label);
  if (!key) return '';
  const s = _state(state);
  const cls = `sv-logo${dim ? ' sv-logo--dim' : ''}${s !== 'current' ? ` sv-logo--${s}` : ''}`;
  return `<span class="${cls}"${title ? ` title="${e(title)}"` : ''}>${platformLogo(key, size)}</span>`;
}

/**
 * freshDot(state, { title }) — standalone freshness mark for a place without a
 * logo. 'current' draws nothing (only the exception is marked).
 */
export function freshDot(state, { title = '' } = {}) {
  const s = _state(state);
  if (s === 'current') return '';
  const words = title || (s === 'stale' ? 'Not read recently' : 'Some readings are behind');
  return `<span class="sv-fresh sv-fresh--${s}" role="img" aria-label="${e(words)}" title="${e(words)}"></span>`;
}

/**
 * serviceChip(item, { size, suffix, showName }) — logo + number. A left-out
 * item prints "—" and is dimmed. `suffix` is a tiny muted tail (a span that
 * differs). `showName` adds the short label (for a lone chip with no legend).
 * `tick`: a short bar in the service's brand colour before the logo, tying the
 * legend entry to its bar segment (bar legends only; decorative).
 */
export function serviceChip(item, { size = 14, suffix = '', showName = false, tick = false } = {}) {
  if (!item) return '';
  const fig = serviceFigure(item);
  const out = fig === null;
  const sentence = serviceSentence(item);
  const logo = serviceLogo(item.platform, { size, label: item.label, dim: out, state: item.state });
  return `<span class="sv-chip${out ? ' sv-chip--out' : ''}" role="img" title="${e(sentence)}" aria-label="${e(sentence)}">`
    + `<span aria-hidden="true" class="sv-chip-in">`
    + (tick && !out && (_num(item.gain) || 0) > 0 ? `<span class="sv-chip-t" style="--sv-c:${serviceBrandColor(item.platform, item.label)}"></span>` : '')
    + logo
    + (showName ? `<span class="sv-chip-k">${e(item.label || '')}</span>` : '')
    + `<span class="sv-chip-v n">${e(out ? '—' : fig)}</span>`
    + (suffix ? `<span class="sv-chip-s">${e(suffix)}</span>` : '')
    + `</span></span>`;
}

/**
 * The span most services share ('' when none does). A tie is NOT a majority:
 * with Spotify 8 days, Apple Music 15 and YouTube Music 7 days nobody is the
 * "common" window, so every legend item prints its own (never hide a window).
 */
export function commonSpan(items) {
  const counts = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.included === false || !it.span) continue;
    counts.set(it.span, (counts.get(it.span) || 0) + 1);
  }
  let best = ''; let n = 0; let tie = false;
  for (const [k, v] of counts) {
    if (v > n) { best = k; n = v; tie = false; } else if (v === n) tie = true;
  }
  return tie ? '' : best;
}

/**
 * barSegments(items) → [{ key, label, pct, color }] for the included items with
 * a positive gain, widths as % of the sum of those gains (rounded to 0.1).
 * Exported for tests; the drawing uses it.
 */
export function barSegments(items) {
  const list = (Array.isArray(items) ? items : [])
    .filter((it) => it && it.included !== false && (_num(it.gain) || 0) > 0);
  const sum = list.reduce((a, it) => a + _num(it.gain), 0);
  if (!(sum > 0)) return [];
  return list
    .slice()
    .sort((a, b) => _num(b.gain) - _num(a.gain))
    .map((it) => ({
      key: serviceKey(it.platform, it.label),
      label: String(it.label || it.platform || ''),
      pct: Math.round((_num(it.gain) / sum) * 1000) / 10,
      color: serviceBrandColor(it.platform, it.label),
      item: it,
    }));
}

/**
 * serviceBar(items, { label, tip, legend, size, maxLegend, cls })
 *   One stacked bar + logo/number legend. `label` names the bar for assistive
 *   tech ("Streams gained by service"). `tip` is the full honest sentence for
 *   the ⓘ (the common span is appended when the caller did not say it).
 *   `topPairs` N: only the top N gains are logo+number pairs; the rest are small
 *   logos (dimmed when left out), no "—". `maxLegend` folds the tail of the legend into "+N" (names in its title).
 */
export function serviceBar(items, { label = 'By service', tip = '', legend = true, size = 14, maxLegend = 0, topPairs = 0, cls = '' } = {}) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  if (!list.length) return '';
  const segs = barSegments(list);
  const span = commonSpan(list);
  const aria = `${label}: ${list.map(serviceSentence).join('; ')}`;
  const bar = segs.length
    ? `<span class="sv-bar-track" role="img" aria-label="${e(aria)}">`
      + segs.map((s) => `<span class="sv-bar-seg" data-svc="${e(s.key)}" style="--sv-w:${s.pct}%;--sv-c:${s.color}" title="${e(serviceSentence(s.item))}"></span>`).join('')
      + `</span>`
    : `<span class="sv-bar-track sv-bar-track--empty" role="img" aria-label="${e(aria)}"></span>`;
  let leg = '';
  if (legend) {
    const ordered = [
      ...segs.map((s) => s.item),
      ...list.filter((it) => !segs.some((s) => s.item === it)),
    ];
    if (topPairs > 0) {
      // Fewer figures, not more: the bar plus the top few logo+number pairs; every
      // other service (a small gain, a zero, or left out) is a small logo only,
      // dimmed when left out. No "—" placeholders. Words ride in title/aria/ⓘ.
      const hasFig = (it) => it.included !== false && serviceFigure(it) !== null && _num(it.gain) !== 0;
      const top = ordered.filter(hasFig).slice(0, topPairs);
      // A logo-only tail service whose window differs from the common one is
      // promoted to a logo+number pair: a logo cannot say its own span.
      const promoted = (it) => !top.includes(it) && it.included !== false && serviceFigure(it) !== null
        && !!it.span && it.span !== span;
      const pairs = ordered.filter((it) => top.includes(it) || promoted(it));
      const tail = ordered.filter((it) => !pairs.includes(it));
      leg = `<span class="sv-legend" aria-hidden="true">`
        + pairs.map((it) => serviceChip(it, { size, tick: true, suffix: it.span && (it.span !== span || list.length === 1) ? it.span : '' })).join('')
        + (tail.length ? `<span class="sv-tail">${tail.map((it) => serviceLogo(it.platform, {
          size, label: it.label, dim: it.included === false, state: it.state, title: serviceSentence(it),
        })).join('')}</span>` : '')
        + `</span>`;
    }
    const cap = maxLegend > 0 && ordered.length > maxLegend ? maxLegend : ordered.length;
    const shown = ordered.slice(0, cap);
    const rest = ordered.slice(cap);
    if (!(topPairs > 0)) leg = `<span class="sv-legend" aria-hidden="true">`
      + shown.map((it) => serviceChip(it, { size, tick: true, suffix: it.included !== false && it.span && (it.span !== span || list.length === 1) ? it.span : '' })).join('')
      + (rest.length ? `<span class="sv-more" title="${e(rest.map(serviceSentence).join('; '))}">+${rest.length}</span>` : '')
      + `</span>`;
  }
  // tip === false: no ⓘ at all (inside a link card, where a button may not nest;
  // the accessible name above still carries every service and its window).
  const tipText = tip === false ? '' : [String(tip || '').trim(), span && !String(tip || '').includes(span) ? `Most services: ${span}.` : '']
    .filter(Boolean).join(' ');
  return `<span class="sv-bar${cls ? ` ${e(cls)}` : ''}">`
    + `<span class="sv-bar-row">${bar}${infoTip(tipText, { label: 'About this breakdown' })}</span>`
    + leg
    + `</span>`;
}

/**
 * coverageRow(items, { tip, size, label, count })
 *   Small logos; a left-out (included:false) or stale item is dimmed; a
 *   'behind'/'stale' item carries its ring. "n/m" counts the included ones.
 *   `tip` is the full sentence ("across 5 of 6 services; left out: …") for the ⓘ.
 */
export function coverageRow(items, { tip = '', size = 14, label = 'Services counted', count = true } = {}) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  if (!list.length) return '';
  const n = list.filter((it) => it.included !== false).length;
  const m = list.length;
  const out = list.filter((it) => it.included === false);
  const aria = `${label}: ${n} of ${m}`
    + (out.length ? `; left out: ${out.map((it) => `${it.label || it.platform}${it.reason ? ` (${it.reason})` : ''}`).join(', ')}` : '');
  const logos = list.map((it) => serviceLogo(it.platform, {
    size, label: it.label, dim: it.included === false || it.state === 'stale', state: it.state, title: serviceSentence(it),
  })).join('');
  return `<span class="sv-cov" role="group" aria-label="${e(aria)}">`
    + `<span class="sv-cov-logos">${logos}</span>`
    + (count ? `<span class="sv-cov-n n${n < m ? ' sv-cov-n--part' : ''}" aria-hidden="true">${n}/${m}</span>` : '')
    + infoTip(tip, { label: 'About these services' })
    + `</span>`;
}
