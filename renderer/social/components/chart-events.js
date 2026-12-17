// components/chart-events.js — U15 (2026-09-24 optimize-16): two things a
// time-series chart can say ABOUT its data without changing a single value.
//
//   1 · EVENT MARKERS — `events: [{ date, kind, label, href?, action?, data? }]`
//       Small glyphs on the x axis for things that happened on a day (a post
//       went out, a pitch was accepted, a playlist add, a journal note). They
//       answer "what else was going on?" beside the line, never inside it.
//   2 · GOAL PACE — `target: { value, byDate, fromDate?, fromValue? }`
//       A dashed straight line from where you started to where you said you'd
//       be, plus one plain sentence: "On pace" or "Behind by N".
//
// Pure string/number functions. Callers (chart-lines.js) own the geometry and
// hand in an `xOf(iso)` from chart-dates.js, so a marker and a hover readout can
// never place the same day in two different spots.
//
// Renderer law: every interpolated string goes through escapeHtml; geometry is
// Number(...).toFixed(1). No DOM, no clock.
import { escapeHtml } from '../lib.js';
import { fmtCount } from '../lib/passport-format.js';
import { isoDay, isoDayMs, DAY_MS } from './chart-dates.js';

// ── 1 · EVENT MARKERS ───────────────────────────────────────────────────────

/** The kinds this build draws, each with a shape (meaning never rides on colour alone). */
export const EVENT_KINDS = Object.freeze({
  post: Object.freeze({ label: 'Post', shape: 'circle', color: 'var(--chart-2)' }),
  pitch: Object.freeze({ label: 'Pitch accepted', shape: 'diamond', color: 'var(--good)' }),
  playlist: Object.freeze({ label: 'Playlist add', shape: 'square', color: 'var(--chart-3)' }),
  note: Object.freeze({ label: 'Note', shape: 'triangle', color: 'var(--chart-4)' }),
  release: Object.freeze({ label: 'Release', shape: 'bar', color: 'var(--accent)' }),
  // optimize-16 fix-loop B (2026-09-24): capture-recorded events on a release.
  // A platform's own milestone card (Apple Music for Artists), and a playlist
  // the capture first SAW the song on — never called an "add", because no add
  // date is on record for those rows.
  milestone: Object.freeze({ label: 'Milestone', shape: 'bar', color: 'var(--chart-5)' }),
  'playlist-seen': Object.freeze({ label: 'On a playlist', shape: 'square', color: 'var(--chart-3)' }),
  // optimize-16 w0b u10 (2026-09-25): the day this app began reading an
  // account (chart-marker-sources.js markersFor). Neutral ink: it is a fact
  // about the collection, not about the artist.
  tracking: Object.freeze({ label: 'Tracking started', shape: 'bar', color: 'var(--text-3)' }),
  // 1.9 Plan D Task 6 (P6): a calendar event (a show, press, radio/TV/sync)
  // from events:chart-markers. A neutral diamond: the colour claims nothing,
  // and the label is main's own ("Oct 18 · Knuckleheads show").
  calendar: Object.freeze({ label: 'Event', shape: 'diamond', color: 'var(--text-2)' }),
});
const OTHER_KIND = Object.freeze({ label: 'Event', shape: 'circle', color: 'var(--text-3)' });
/** The mark a cluster of DIFFERENT kinds on one spot draws (with its count). */
export const EVENT_MIXED = OTHER_KIND;

export function eventKind(kind) {
  return EVENT_KINDS[kind] || OTHER_KIND;
}

// Geometry (viewBox units). A glyph is ~7 wide; two glyphs closer than
// EVT_MIN_GAP would touch, so the second one stacks a row up. Beyond
// EVT_MAX_ROWS rows the marker joins the nearest glyph as a counted cluster —
// the count is always shown, nothing is silently dropped.
export const EVT_MIN_GAP = 10;
export const EVT_MAX_ROWS = 3;
export const EVT_ROW_H = 10;
// Events on the SAME spot (within this many units) are one cluster from the
// start — two notes on one day are one mark with a "2", not two marks fighting.
const EVT_SAME_SPOT = 3;

/**
 * A note marker's monogram (DESIGN-1.6 §4.9 / §5.11 "initial plus first
 * line"): exactly one letter or digit as the Journal feed supplies it
 * (chart-marker-sources.js keeps it; 2026-09-25 optimize-16 w1f — before this,
 * normalizeEvents dropped the field, so no chart ever drew it). Anything longer
 * or not a letter/digit is null, never invented.
 */
export function eventInitial(v) {
  if (typeof v !== 'string') return null;
  const chars = Array.from(v.trim());
  return chars.length === 1 && /[\p{L}\p{N}]/u.test(chars[0]) ? chars[0] : null;
}

/**
 * The note-with-initial mark (w1f; fix round 2026-09-25): the note's triangle,
 * drawn large enough to hold its initial at the marker text size every other
 * marker letter uses — the cluster count's `--fs-kicker` (9.5, the type
 * ladder's floor), weight 700 — knocked out of the fill. Geometry in viewBox
 * units: 21 wide and 16 tall, so even an "M" or "W" sits inside the sides.
 * A tall mark takes TWO stacking rows (layoutEvents), so it never touches the
 * row above or below. `font` repeats --fs-kicker as the SVG presentation
 * attribute, for a chart drawn outside the stylesheet; `inset` is the gap
 * from the triangle's base to the letter's baseline.
 */
export const EVT_INITIAL = Object.freeze({ halfW: 10.5, up: 10, down: 6, font: 9.5, inset: 1.8 });

/** Whether a placed spot draws the tall note-with-initial mark. */
function _wantsTall(items) {
  return items.length === 1 && items[0].kind === 'note' && !!items[0].initial;
}

/**
 * normalizeEvents(events) → [{ iso, pos, kind, label, initial, href, action, data }]
 * Drops entries with no readable date (never guessed) and sorts by day.
 */
export function normalizeEvents(events) {
  const out = [];
  for (const e of (Array.isArray(events) ? events : [])) {
    if (!e || typeof e !== 'object') continue;
    const iso = isoDay(e.date);
    if (!iso) continue;
    // `at` (optional) is WHERE the glyph sits when it differs from the day it
    // happened — e.g. a weekly chart pins an event onto its week's point. The
    // hover card always states the real `date`.
    out.push({
      iso,
      pos: isoDay(e.at) || iso,
      kind: typeof e.kind === 'string' ? e.kind : 'event',
      label: e.label == null ? '' : String(e.label),
      initial: eventInitial(e.initial),
      href: typeof e.href === 'string' && /^https?:\/\//i.test(e.href) ? e.href : null,
      action: typeof e.action === 'string' && e.action ? e.action : null,
      data: e.data && typeof e.data === 'object' ? e.data : null,
    });
  }
  out.sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0)));
  return out;
}

/**
 * layoutEvents(events, xOf, { minGap, maxRows }) →
 *   { placed: [{ x, row, tall, items:[event…] }], offscreen: number }
 *
 * Collision-safe stacking, deterministic (same input → same picture):
 *   1. events whose x lands on the same spot merge into one cluster;
 *   2. clusters are placed left→right into the lowest row whose previous
 *      glyph is at least `minGap` away;
 *   3. when every row is taken, the cluster folds into the nearest placed
 *      glyph and its count grows.
 * `offscreen` counts events whose date is outside the chart's own range —
 * reported, never drawn at a clamped edge.
 */
export function layoutEvents(events, xOf, { minGap = EVT_MIN_GAP, maxRows = EVT_MAX_ROWS } = {}) {
  const list = normalizeEvents(events);
  let offscreen = 0;
  const spots = [];
  for (const ev of list) {
    const x = typeof xOf === 'function' ? xOf(ev.pos) : null;
    if (x === null || x === undefined || !Number.isFinite(Number(x))) { offscreen += 1; continue; }
    const nx = Number(x);
    const last = spots[spots.length - 1];
    if (last && Math.abs(last.x - nx) <= EVT_SAME_SPOT) { last.items.push(ev); continue; }
    spots.push({ x: nx, items: [ev] });
  }
  const rowsLastX = new Array(Math.max(1, maxRows)).fill(-Infinity);
  const placed = [];
  const free = (r, x) => r < rowsLastX.length && x - rowsLastX[r] >= minGap;
  for (const s of spots) {
    // A lone note with an initial (w1f) takes two rows, r and r + 1; where no
    // two free rows are left it draws as a plain note triangle (its initial
    // stays in the hover card and the label).
    if (_wantsTall(s.items)) {
      let tallRow = -1;
      for (let r = 0; r + 1 < rowsLastX.length; r += 1) {
        if (free(r, s.x) && free(r + 1, s.x)) { tallRow = r; break; }
      }
      if (tallRow >= 0) {
        rowsLastX[tallRow] = s.x;
        rowsLastX[tallRow + 1] = s.x;
        placed.push({ x: s.x, row: tallRow, tall: true, items: s.items.slice() });
        continue;
      }
    }
    let row = -1;
    for (let r = 0; r < rowsLastX.length; r += 1) {
      if (free(r, s.x)) { row = r; break; }
    }
    if (row >= 0) {
      rowsLastX[row] = s.x;
      placed.push({ x: s.x, row, tall: false, items: s.items.slice() });
      continue;
    }
    // Every row is full here: fold into the nearest placed glyph.
    let near = null;
    for (const p of placed) {
      if (!near || Math.abs(p.x - s.x) < Math.abs(near.x - s.x)) near = p;
    }
    if (near) { near.items.push(...s.items); near.tall = false; }
    else placed.push({ x: s.x, row: 0, tall: false, items: s.items.slice() });
  }
  return { placed, offscreen };
}

function _shape(shape, cx, cy, color) {
  const x = Number(cx);
  const y = Number(cy);
  const c = escapeHtml(color);
  const f = (v) => Number(v).toFixed(1);
  switch (shape) {
    case 'diamond':
      return `<path class="chart-evt-glyph" d="M${f(x)} ${f(y - 4)} L${f(x + 4)} ${f(y)} L${f(x)} ${f(y + 4)} L${f(x - 4)} ${f(y)} Z" fill="${c}"/>`;
    case 'square':
      return `<rect class="chart-evt-glyph" x="${f(x - 3.2)}" y="${f(y - 3.2)}" width="6.4" height="6.4" rx="1" fill="${c}"/>`;
    case 'triangle':
      return `<path class="chart-evt-glyph" d="M${f(x)} ${f(y - 4)} L${f(x + 4)} ${f(y + 3)} L${f(x - 4)} ${f(y + 3)} Z" fill="${c}"/>`;
    case 'bar':
      return `<rect class="chart-evt-glyph" x="${f(x - 1.5)}" y="${f(y - 4.5)}" width="3" height="9" rx="1" fill="${c}"/>`;
    default:
      return `<circle class="chart-evt-glyph" cx="${f(x)}" cy="${f(y)}" r="3.4" fill="${c}"/>`;
  }
}

/**
 * eventGlyph(shape, cx, cy, color) → the SVG mark a marker kind draws on the
 * chart. Legends and the "?" full key draw their swatches with this same
 * function, so a key always shows the shape the chart shows (2026-09-25 w0bi).
 */
export function eventGlyph(shape, cx, cy, color) {
  return _shape(shape, cx, cy, color);
}

/**
 * The tall mark: one group (`chart-evt-mono`) holding the triangle and its
 * letter, so hover and focus scale the two together around one centre and
 * they never drift apart. The letter sits on an alphabetic baseline `inset`
 * above the base, where the triangle is widest; aria-hidden (the group's
 * label and the hover card carry it).
 */
function _initialMark(initial, cx, cy, color) {
  const f = (v) => Number(v).toFixed(1);
  const g = EVT_INITIAL;
  const x = Number(cx);
  const y = Number(cy);
  return `<g class="chart-evt-mono">`
    + `<path class="chart-evt-glyph chart-evt-glyph--initial" d="M${f(x)} ${f(y - g.up)} L${f(x + g.halfW)} ${f(y + g.down)} L${f(x - g.halfW)} ${f(y + g.down)} Z" fill="${escapeHtml(color)}"/>`
    + `<text class="chart-evt-initial" x="${f(x)}" y="${f(y + g.down - g.inset)}" text-anchor="middle" font-size="${g.font}" aria-hidden="true">${escapeHtml(initial)}</text>`
    + '</g>';
}

/**
 * noteInitialGlyph(initial, cx, cy, color, scale) → the note-with-initial mark
 * (the same _initialMark the chart draws) scaled about its own centre, for a
 * legend swatch (w1f integration, 2026-09-25): a chart whose note carries a
 * monogram keys it with the lettered triangle it actually shows, never the
 * small plain triangle. (cx, cy) is where the mark's box centre lands. An
 * initial that is not one letter or digit (eventInitial) draws the plain
 * note triangle, as the chart does.
 */
export function noteInitialGlyph(initial, cx, cy, color, scale = 1) {
  const ch = eventInitial(initial);
  if (!ch) return _shape('triangle', cx, cy, color);
  const g = EVT_INITIAL;
  const s = Number(scale) > 0 ? Number(scale) : 1;
  const f = (v) => String(Math.round(Number(v) * 100) / 100);
  // The mark's box runs from cy − up to cy + down; shift so its centre sits on cy.
  const dy = ((g.up - g.down) / 2) * s;
  return `<g transform="translate(${f(cx)} ${f(Number(cy) + dy)}) scale(${f(s)})">${_initialMark(ch, 0, 0, color)}</g>`;
}

/** Human "Sep 3, 2026" for an ISO day (UTC, no locale drift). */
export function eventDateLabel(iso) {
  const t = isoDayMs(iso);
  if (t === null) return '';
  const d = new Date(t);
  const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${MONS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/**
 * eventMarkersSvg({ events, xOf, baselineY }) → { svg, offscreen, count }
 *
 * Each glyph sits just above the x-axis baseline (row 0) and stacks upward;
 * a 4-unit tick drops from the baseline so the day reads on the axis itself.
 * The hover card is chart-tooltip.js's: it reads `data-evt-date` and the
 * newline/tab-joined `data-evt-items` ("Kind\tLabel" per line). A marker that
 * names an `action` (or an http(s) `href`, routed through the sanctioned
 * `open-link` action) becomes a real focusable control; one that does not is
 * a readout only — no dead affordance.
 */
export function eventMarkersSvg({ events = [], xOf, baselineY = 0 } = {}) {
  const { placed, offscreen } = layoutEvents(events, xOf);
  if (!placed.length) return { svg: '', offscreen, count: 0 };
  let svg = '';
  let count = 0;
  for (const p of placed) {
    count += p.items.length;
    const first = p.items[0];
    const kinds = new Set(p.items.map((e) => e.kind));
    const k = kinds.size === 1 ? eventKind(first.kind) : OTHER_KIND;
    // A tall mark (two rows) rests its base 3 units above the axis line and
    // reaches up into the second row; every other mark is centred in its row.
    const cy = p.tall
      ? baselineY - 3 - EVT_INITIAL.down - p.row * EVT_ROW_H
      : baselineY - 7 - p.row * EVT_ROW_H;
    const x = Number(p.x);
    const itemsAttr = p.items.map((e) => `${eventKind(e.kind).label}\t${e.label}`).join('\n');
    const dates = Array.from(new Set(p.items.map((e) => e.iso)));
    const dateLabel = dates.length === 1
      ? eventDateLabel(dates[0])
      : `${eventDateLabel(dates[0])} – ${eventDateLabel(dates[dates.length - 1])}`;
    const actionable = p.items.length === 1 && (first.action || first.href);
    // A lone note with a monogram draws its initial in the glyph (§5.11); the
    // hover card still reads the first line from data-evt-items.
    const initial = p.tall && _wantsTall(p.items) ? first.initial : null;
    let actAttrs = '';
    if (actionable) {
      const aria = `${eventKind(first.kind).label}${first.label ? `: ${first.label}` : ''}, ${eventDateLabel(first.iso)}`;
      if (first.action) {
        actAttrs = ` data-action="${escapeHtml(first.action)}"`;
        for (const [dk, dv] of Object.entries(first.data || {})) {
          if (!/^[a-z][a-z0-9-]*$/.test(dk)) continue;
          actAttrs += ` data-${dk}="${escapeHtml(String(dv))}"`;
        }
      } else {
        actAttrs = ` data-action="open-link" data-url="${escapeHtml(first.href)}"`;
      }
      actAttrs += ` role="button" tabindex="0" aria-label="${escapeHtml(aria)}"`;
    } else {
      // Live-look fix (2026-11-17): every mark is reachable and named, so
      // focusing one names its events as hovering it does.
      const names = p.items.map((e) => `${eventKind(e.kind).label}${e.label ? `: ${e.label}` : ''}`).join('; ');
      actAttrs = ` role="img" tabindex="0" aria-label="${escapeHtml(`${names}, ${dateLabel}`)}"`;
    }
    svg += `<g class="chart-evt chart-evt--${escapeHtml(kinds.size === 1 ? first.kind : 'mixed')}${actionable ? ' is-actionable' : ''}"`
      + ` data-evt-date="${escapeHtml(dateLabel)}" data-evt-items="${escapeHtml(itemsAttr)}"`
      + ` data-evt-count="${p.items.length}"${actAttrs}>`
      + `<line class="chart-evt-tick" x1="${x.toFixed(1)}" y1="${baselineY.toFixed(1)}" x2="${x.toFixed(1)}" y2="${(baselineY + 4).toFixed(1)}" stroke="${escapeHtml(k.color)}"/>`
      + (initial ? _initialMark(initial, x, cy, k.color) : _shape(k.shape, x, cy, k.color))
      + (p.items.length > 1
        ? `<text class="chart-evt-count" x="${(x + 5).toFixed(1)}" y="${(cy + 0.5).toFixed(1)}" dominant-baseline="middle">${p.items.length}</text>`
        : '')
      + (initial
        ? `<rect class="chart-evt-hit" x="${(x - EVT_INITIAL.halfW).toFixed(1)}" y="${(cy - EVT_INITIAL.up - 1).toFixed(1)}" width="${(EVT_INITIAL.halfW * 2).toFixed(1)}" height="${(baselineY + 4 - (cy - EVT_INITIAL.up - 1)).toFixed(1)}" fill="transparent"/>`
        : `<rect class="chart-evt-hit" x="${(x - 6).toFixed(1)}" y="${(cy - 6).toFixed(1)}" width="12" height="${(baselineY + 4 - (cy - 6)).toFixed(1)}" fill="transparent"/>`)
      + '</g>';
  }
  return { svg: `<g class="chart-evts">${svg}</g>`, offscreen, count };
}

// ── 2 · GOAL PACE ───────────────────────────────────────────────────────────

/**
 * paceStatus(target, actualValue, actualIso) →
 *   { expected, diff, onPace, reached, passed, label } | null
 *
 * `target = { value, byDate, fromDate, fromValue }`. The pace is the straight
 * line from (fromDate, fromValue) to (byDate, value); `expected` is where that
 * line stands on `actualIso`. Before byDate the verdict is "On pace" /
 * "Behind by N"; on or after it, "Reached target" / "Missed by N".
 * Returns null when any input needed for the arithmetic is missing — a target
 * with no start, or a reading with no date, has no pace to be on.
 */
export function paceStatus(target, actualValue, actualIso, fmt = (v) => fmtCount(v)) { // w0bi: kernel count (U+2212)
  if (!target || typeof target !== 'object') return null;
  const v1 = Number(target.value);
  const v0 = Number(target.fromValue);
  const t1 = isoDayMs(target.byDate);
  const t0 = isoDayMs(target.fromDate);
  const ta = isoDayMs(actualIso);
  const va = actualValue === null || actualValue === undefined || actualValue === '' ? NaN : Number(actualValue);
  if (![v1, v0, va].every(Number.isFinite) || t1 === null || t0 === null || ta === null || t1 <= t0) return null;
  const frac = Math.min(1, Math.max(0, (ta - t0) / (t1 - t0)));
  const expected = v0 + (v1 - v0) * frac;
  const passed = ta >= t1;
  const rising = v1 >= v0;
  // "Ahead" means further toward the target: above the line for a rising goal,
  // below it for a falling one.
  const diff = rising ? va - expected : expected - va;
  const reached = rising ? va >= v1 : va <= v1;
  const onPace = passed ? reached : diff >= 0;
  const gap = Math.round(Math.abs(passed ? (rising ? v1 - va : va - v1) : diff));
  let label;
  if (passed) label = reached ? 'Reached target' : `Missed by ${fmt(gap)}`;
  else if (onPace) label = gap === 0 ? 'On pace' : `On pace · ${fmt(gap)} ahead`;
  else label = `Behind by ${fmt(gap)}`;
  return { expected, diff, onPace, reached, passed, label, daysLeft: passed ? 0 : Math.ceil((t1 - ta) / DAY_MS) };
}

/**
 * resolveTarget(target, fallback) → a complete target or null. `fromDate` /
 * `fromValue` default to the series' first observed point (fallback =
 * { iso, value }) — the natural "since you started measuring" pace.
 */
export function resolveTarget(target, fallback) {
  if (!target || typeof target !== 'object') return null;
  if (!Number.isFinite(Number(target.value)) || !isoDay(target.byDate)) return null;
  const fromDate = isoDay(target.fromDate) || (fallback && isoDay(fallback.iso)) || null;
  const fv = target.fromValue !== undefined && target.fromValue !== null ? Number(target.fromValue)
    : (fallback ? Number(fallback.value) : NaN);
  if (!fromDate || !Number.isFinite(fv)) return null;
  return { value: Number(target.value), byDate: isoDay(target.byDate), fromDate, fromValue: fv, label: target.label || null };
}

/**
 * paceSvg({ target, xOfExtended, Y, padL, padT, plotW, plotH, status, clipId })
 * → the dashed pace segment (clipped to the plot) + its status label.
 */
export function paceSvg({ target, xOfExtended, Y, padL, padT, plotW, plotH, status, clipId }) {
  if (!target || typeof xOfExtended !== 'function' || typeof Y !== 'function') return '';
  const x0 = xOfExtended(target.fromDate);
  const x1 = xOfExtended(target.byDate);
  if (![x0, x1].every(Number.isFinite)) return '';
  const y0 = Y(target.fromValue);
  const y1 = Y(target.value);
  const f = (v) => Number(v).toFixed(1);
  const clip = `<clipPath id="${escapeHtml(clipId)}"><rect x="${f(padL)}" y="${f(padT - 1)}" width="${f(plotW)}" height="${f(plotH + 2)}"/></clipPath>`;
  let out = `<defs>${clip}</defs><g class="chart-pace${status ? (status.onPace ? ' is-on' : ' is-behind') : ''}" clip-path="url(#${escapeHtml(clipId)})">`
    + `<line class="chart-pace-line" x1="${f(x0)}" y1="${f(y0)}" x2="${f(x1)}" y2="${f(y1)}"/>`;
  // The goal itself, when its day is on the chart: a small open ring.
  if (x1 >= padL && x1 <= padL + plotW) {
    out += `<circle class="chart-pace-goal" cx="${f(x1)}" cy="${f(y1)}" r="3.5"/>`;
  }
  out += '</g>';
  if (status && status.label) {
    // Label rides the pace line's right end inside the plot, above the line.
    const lx = Math.min(padL + plotW - 2, Math.max(padL + 2, Math.min(x1, padL + plotW)));
    const t = x1 === x0 ? 1 : Math.min(1, Math.max(0, (lx - x0) / (x1 - x0)));
    const ly = Math.min(padT + plotH - 4, Math.max(padT + 10, y0 + (y1 - y0) * t - 7));
    out += `<text class="chart-pace-label" x="${f(lx)}" y="${f(ly)}" text-anchor="end">${escapeHtml(status.label)}</text>`;
  }
  return out;
}
