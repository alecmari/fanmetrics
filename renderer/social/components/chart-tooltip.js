// components/chart-tooltip.js — one shared, cursor-following tooltip for EVERY
// chart in the app.
//
// How it works: the shared chart primitives (components/charts.js sparkline() +
// lineChart()) render a transparent `.chart-hit` circle on each data point with
// the exact value + optional date label + series name + color in data-* attrs.
// This module attaches ONE set of delegated pointer listeners to the document
// (capture phase) that detect hover over any `.chart-hit`, then show a single
// floating tooltip element near the cursor. Because the listeners live on the
// document and the tooltip element lives on <body> (outside #app), they survive
// every innerHTML re-render of the screens — no per-render wiring needed.
//
// Nearest-point snap (lineChart only): when the pointer moves anywhere inside a
// <svg class="linechart">, this module snaps the tooltip to the horizontally
// nearest .chart-hit without requiring the user to land on the r=9 hit circle.
// A vertical guideline and a highlight ring are injected into the SVG to make
// the active point visually clear.  The snap overlay elements are cleaned up on
// pointer-leave so they never persist across re-renders.
//
// initChartTooltip() is idempotent; call it once at boot.
import { parsePointRecord } from './chart-kernel.js';
import { escapeHtml } from '../lib.js';
// U15 (2026-09-24 optimize-16): linked hover. A dated point hovered here is
// published on the chart-link bus, and every other dated lineChart on the
// screen shows the same day (chart-link.js owns the painting).
import {
  publishLinkedHover, clearLinkedHover, initLinkedHoverPainter, hitIso, isLinkedChart,
} from './chart-link.js';

let _tip = null;
let _inited = false;
let _lastHit = null; // B-14: cache last-hovered hit to skip redundant innerHTML rebuilds
// EX-11: the last pointer position seen by this module, and the series name the
// tooltip was showing when it was last hidden by a render. Together they let
// restoreTooltipAfterRender() re-resolve the SAME reading in the freshly-painted
// DOM — see that function's own comment.
let _lastPointer = null;   // { x, y } in client coordinates
let _pendingRestore = null; // { seriesName, label } captured at hide-for-render time

// ─── snap-overlay state ───────────────────────────────────────────────────────
// The snap overlay consists of two SVG elements injected into the active linechart:
//   _snapGuide  — a vertical <line class="chart-snap-guide"> at the active point x
//   _snapRing   — a <circle class="chart-snap-ring"> centred on the active hit
// Both are removed on pointer-leave or when the active linechart changes.
let _snapSvg   = null; // the <svg class="linechart"> currently being tracked
let _snapGuide = null; // <line> element inside _snapSvg (or null)
let _snapRing  = null; // <circle> element inside _snapSvg (or null)

// B-14 FIX: reuse an existing #sa-chart-tooltip if present (e.g. after a
// catastrophic body.innerHTML='' somehow left one behind), so there is always
// exactly one tooltip element in the DOM.
function ensureTip() {
  if (_tip && document.body.contains(_tip)) return _tip;
  // Try to find a surviving element before creating a new one.
  const existing = document.getElementById('sa-chart-tooltip');
  if (existing) {
    _tip = existing;
    return _tip;
  }
  _tip = document.createElement('div');
  _tip.id = 'sa-chart-tooltip';   // B-14: stable id prevents leaking a second tooltip
  _tip.className = 'chart-tooltip';
  _tip.setAttribute('role', 'tooltip');
  _tip.style.display = 'none';
  document.body.appendChild(_tip);
  return _tip;
}

// ─── U3.3 / audit F-08 · THE KEYBOARD READOUT HAD NO VOICE ───────────────────
//
// The keyboard path below (`onKeydown` → `_showHitFromKeyboard`) gave a keyboard
// user the same one-point readout a mouse user gets — but it delivered it by
// rewriting `#sa-chart-tooltip`, which is `role="tooltip"`, is NOT referenced by
// `aria-describedby` from the focused `svg.linechart`, and spends its life
// toggling between `display:none` and `display:block`. None of that announces:
//   * an unassociated role="tooltip" is not read on focus,
//   * and a live region is not monitored at all while it is `display:none` —
//     content mutated inside a display:none subtree produces no announcement,
//     and the show-and-fill happen on the same tick, so even making the tooltip
//     itself `aria-live` would race its own display flip.
// So the announcement gets its OWN element: a permanently-attached, always-
// rendered, `.sr-only` polite region that is never hidden and never moved. It
// carries only text; the visual tooltip keeps doing exactly what it did.
//
// `aria-atomic="true"` because the reading is one indivisible sentence — without
// it a partial diff ("1,204") can be announced without its date.
let _live = null;

function ensureLive() {
  if (_live && document.body.contains(_live)) return _live;
  const existing = document.getElementById('sa-chart-live');
  if (existing) { _live = existing; return _live; }
  _live = document.createElement('div');
  _live.id = 'sa-chart-live';
  _live.className = 'sr-only';           // 00-base.css — the global utility
  _live.setAttribute('aria-live', 'polite');
  _live.setAttribute('aria-atomic', 'true');
  document.body.appendChild(_live);
  return _live;
}

// THE DEBOUNCE, AND WHY 220ms.
//
// Arrow-stepping a 90-day series is not 90 readings, it is ONE navigation
// gesture that ends somewhere. Committing on every keydown turns a held ArrowKey
// into a queue of ~20 announcements/second that a screen reader either reads in
// full (burying the destination under the journey) or interrupts continuously
// (reading nothing at all). Committing only after the arrows go QUIET means the
// user hears exactly the point they landed on.
//
// 220ms is chosen against the two bounds that matter, not by feel:
//   * ABOVE the OS key-repeat interval (macOS ships ~30-60ms between repeats
//     after its initial delay; the fastest setting is ~15ms) — so an entire
//     held-key run collapses into a single announcement rather than one per
//     N steps.
//   * BELOW ~300ms, past which the announcement stops feeling caused by the
//     keypress. It also stays under the ~500ms initial key-repeat delay, so
//     deliberate single taps each announce on their own.
export const CHART_ANNOUNCE_DELAY_MS = 220;

// Extracted as an injectable factory (mirroring clampTooltipPosition's own
// pure-function split) so the debounce contract — nothing commits synchronously,
// a rapid burst commits ONCE with the LAST value — is unit-testable without a
// document. `timers` is injectable purely for tests that want fake clocks.
export function createAnnouncer(commit, delay = CHART_ANNOUNCE_DELAY_MS, timers = null) {
  const set = (timers && timers.set) || ((fn, ms) => setTimeout(fn, ms));
  const clear = (timers && timers.clear) || ((t) => clearTimeout(t));
  let handle = null;
  let queued = null;
  return {
    queue(text) {
      queued = text;
      if (handle !== null) clear(handle);
      handle = set(() => { handle = null; const t = queued; queued = null; commit(t); }, delay);
    },
    cancel() {
      if (handle !== null) clear(handle);
      handle = null;
      queued = null;
    },
    /** Test/introspection hook: is a commit still pending? */
    pending() { return handle !== null; },
  };
}

// The sentence itself. Pure (reads only getAttribute), so it is testable against
// the same fake-hit object the rest of this suite uses.
//
// Order is date-then-series-then-value because the date is what CHANGED between
// steps: leading with it means a user stepping through a series hears the axis
// move, and the series name is the constant they can tune out. A hit with no
// date label degrades to "series: value" rather than printing an empty lead-in.
export function announcementText(hit) {
  if (!hit || typeof hit.getAttribute !== 'function') return '';
  const label = hit.getAttribute('data-cl') || '';
  const name = hit.getAttribute('data-cs') || '';
  const value = hit.getAttribute('data-cv') || '';
  const lead = label ? `${label}, ` : '';
  const who = name ? `${name}: ` : '';
  return `${lead}${who}${value}`.trim();
}

const _announcer = createAnnouncer((text) => {
  if (typeof document === 'undefined') return;
  const el = ensureLive();
  // Re-setting identical text is not re-announced by most ATs; stepping onto a
  // point with the same reading as the last one is genuinely the same reading,
  // so that is the correct behaviour rather than a bug to work around.
  el.textContent = text;
});

/** Clear any pending announcement AND blank the region, so a virtual cursor
 *  parked on it later cannot re-read a value from a chart that is long gone. */
function clearAnnouncement() {
  _announcer.cancel();
  if (_live) _live.textContent = '';
}

// data-* values were escaped at SVG-render time but getAttribute returns the
// DECODED text, so escape again before inserting into innerHTML (series names
// can contain user handles).
function _rowHtml(hit, isActive) {
  const value = hit.getAttribute('data-cv') || '';
  const name = hit.getAttribute('data-cs') || '';
  const color = hit.getAttribute('data-cc') || 'var(--accent)';
  const dot = `<span class="ct-dot" style="background:${escapeHtml(color)}"></span>`;
  const nm = name ? `<span class="ct-name">${escapeHtml(name)}</span>` : '';
  // u10 (2026-09-25): a chart-kernel hit also carries its point record
  // (`data-pr`); its change line rides under the value. Legacy hits have no
  // record and render byte-identically.
  const rec = hit.getAttribute('data-pr') ? parsePointRecord(hit.getAttribute('data-pr')) : null;
  const sub = rec && (rec.changeText || rec.exactText)
    ? `<div class="ct-row ct-sub"><span class="ct-name">${escapeHtml([rec.exactText, rec.changeText].filter(Boolean).join(' · '))}</span></div>`
    : '';
  return `<div class="ct-row${isActive ? ' is-active' : ''}">${dot}${nm}<span class="ct-val">${escapeHtml(value)}</span></div>${sub}`;
}

// EX-11 — READ THE WHOLE INSTANT, NOT ONE SERIES.
//
// The snap already picks a vertically-nearest point across every series at the
// nearest x, and paints a full-height crosshair through that x — but the readout
// then printed exactly ONE hit's value. On a multi-series chart the crosshair
// therefore promised a comparison it did not deliver: the user is looking at
// four lines crossed by one vertical rule and is told one number.
//
// `siblingHitsAt` collects every VISIBLE hit sharing the active point's x (the
// same `X_TOL` co-location rule the snap's own second pass uses, so the tooltip
// and the crosshair can never disagree about which points are "at" that x), in
// the SVG's own document order so the row order is stable between moves. The
// hovered series is marked active so the snapped line is still identifiable.
//
// Single-series charts are unchanged: one sibling, one row, byte-identical to
// the previous output apart from the `is-active` class.
const CT_X_TOL = 1; // svg units — same co-location tolerance as _nearestHit

function siblingHitsAt(svg, hit) {
  if (!svg || !hit) return [hit].filter(Boolean);
  const cx = parseFloat(hit.getAttribute('cx'));
  if (!Number.isFinite(cx)) return [hit];
  const out = [];
  for (const h of svg.querySelectorAll('.chart-hit')) {
    if (h.getClientRects().length === 0) continue;
    const layer = h.closest('g.abs, g.idx');
    if (layer) {
      const cs = window.getComputedStyle(layer);
      if (cs.opacity === '0' || cs.pointerEvents === 'none' || cs.visibility === 'hidden' || cs.display === 'none') continue;
    }
    const hx = parseFloat(h.getAttribute('cx'));
    if (!Number.isFinite(hx) || Math.abs(hx - cx) > CT_X_TOL) continue;
    out.push(h);
  }
  return out.length ? out : [hit];
}

// U15 — THE EVENT-MARKER CARD. chart-events.js stamps each marker group with
// `data-evt-date` and `data-evt-items` ("Kind\tLabel" per line). The card reads
// those DECODED attribute values back, so everything is escaped again here.
export function eventCardHtml(dateLabel, itemsStr, color) {
  const head = dateLabel ? `<div class="ct-head">${escapeHtml(String(dateLabel))}</div>` : '';
  const lines = String(itemsStr || '').split('\n').filter(Boolean);
  const shown = lines.slice(0, 6);
  const dot = `<span class="ct-dot" style="background:${escapeHtml(color || 'var(--accent)')}"></span>`;
  const rows = shown.map((ln) => {
    const tab = ln.indexOf('\t');
    const kind = tab >= 0 ? ln.slice(0, tab) : ln;
    const label = tab >= 0 ? ln.slice(tab + 1) : '';
    return `<div class="ct-row ct-evt">${dot}<span class="ct-name">${escapeHtml(kind)}</span>`
      + (label ? `<span class="ct-val ct-evt-label">${escapeHtml(label)}</span>` : '')
      + '</div>';
  }).join('');
  const more = lines.length > shown.length
    ? `<div class="ct-row ct-evt-more"><span class="ct-name">${escapeHtml(`and ${lines.length - shown.length} more`)}</span></div>`
    : '';
  return head + rows + more;
}

function _eventFrom(ev) {
  const t = ev && ev.target;
  return t && typeof t.closest === 'function' ? t.closest('.chart-evt') : null;
}

let _lastEvt = null;
function _showEventCard(g, ev) {
  const tip = ensureTip();
  if (g !== _lastEvt || tip.style.display !== 'block') {
    const glyph = g.querySelector('.chart-evt-glyph');
    const color = glyph ? glyph.getAttribute('fill') : null;
    tip.innerHTML = eventCardHtml(g.getAttribute('data-evt-date'), g.getAttribute('data-evt-items'), color);
    tip.style.display = 'block';
    _lastEvt = g;
    _lastHit = null;
  }
  position(ev);
}

function buildHtml(hit, svg) {
  const label = hit.getAttribute('data-cl') || '';
  const head = label ? `<div class="ct-head">${escapeHtml(label)}</div>` : '';
  const siblings = svg ? siblingHitsAt(svg, hit) : [hit];
  const rows = siblings.map((h) => _rowHtml(h, h === hit)).join('');
  return `${head}${rows}`;
}

// W-INTERACT-FIX-1: live QA caught a value label clipping at the chart's
// right edge ("6,6" instead of "6,605") when the active point sat near the
// viewport's right boundary. Root cause: the two `if` branches below only
// ever FLIP the anchor from "right of cursor" to "left of cursor" when the
// right-of-cursor placement would overflow — there was no clamp on the
// RESULT of that flip. A long series name can still push the tooltip's
// rendered width wide enough that even the flipped
// `clientX - width - margin` lands with its right edge past the viewport
// (e.g. a narrow window, or the cursor hovering close to the left edge of a
// wide chart so there isn't a full tooltip-width of room on EITHER side) —
// only the left edge (`Math.max(4, x)`) was ever clamped, so the box's right
// edge could still render outside the viewport and get visually cut off by
// the window boundary. Clamping the right edge too (mirroring the existing
// left-edge clamp) guarantees the whole box always fits, regardless of
// content width or cursor position.
//
// Extracted as a pure function (mirrors core/roving-tabindex.js's own
// index-math/DOM split) so the clamp arithmetic is unit-testable without a
// real document/getBoundingClientRect — this repo has no jsdom.
export function clampTooltipPosition(clientX, clientY, tipWidth, tipHeight, vw, vh, margin = 14, bounds = null) {
  // `bounds` (optional) is the rect the tip must stay inside — a widget card
  // carrying [data-tip-bounds] — so a tooltip never spills onto the card next
  // to it (2026-09-24 optimize-16: Today Trends covered the Posts card). It is
  // intersected with the viewport; with no bounds the viewport alone applies.
  const L = Math.max(0, bounds ? bounds.left : 0);
  const T = Math.max(0, bounds ? bounds.top : 0);
  const R = Math.min(vw, bounds ? bounds.right : vw);
  const B = Math.min(vh, bounds ? bounds.bottom : vh);
  let x = clientX + margin;
  let y = clientY + margin;
  if (x + tipWidth + 4 > R) x = clientX - tipWidth - margin;
  if (y + tipHeight + 4 > B) y = clientY - tipHeight - margin;
  x = Math.max(L + 4, Math.min(x, R - tipWidth - 4));
  y = Math.max(T + 4, Math.min(y, B - tipHeight - 4));
  return { x, y };
}

function _tipBounds(target) {
  const host = target && target.closest ? target.closest('[data-tip-bounds]') : null;
  if (!host) return null;
  const r = host.getBoundingClientRect();
  // A card narrower than the tip cannot contain it; fall back to the viewport.
  return r.width > 0 ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
}

// Place the tooltip near the cursor, clamped inside the viewport.
function position(ev) {
  if (!_tip) return;
  const { innerWidth: vw, innerHeight: vh } = window;
  const rect = _tip.getBoundingClientRect();
  let bounds = _tipBounds(ev.target);
  if (bounds && (bounds.right - bounds.left < rect.width + 8 || bounds.bottom - bounds.top < rect.height + 8)) bounds = null;
  const { x, y } = clampTooltipPosition(ev.clientX, ev.clientY, rect.width, rect.height, vw, vh, 14, bounds);
  _tip.style.left = `${x}px`;
  _tip.style.top = `${y}px`;
}

function hitFrom(ev) {
  const t = ev.target;
  return t && t.classList && t.classList.contains('chart-hit') ? t : null;
}

// Return the nearest .chart-hit inside `svg` to the given client x-coordinate.
// Iterates all .chart-hit children using querySelectorAll (cheap for the typical
// count of ≤120×N_series elements) and picks the one with the smallest |cx - pointerX|.
// Returns null if the SVG has no hit circles.
// Max vertical distance (SVG units) between the pointer and a point for the
// snap to engage. Hovering blank chart space far from every line shows NOTHING
// (user: "it defaults to amazon music even when you're not hovering over
// anything") — the snap is a forgiving aim-assist, not an always-on cursor.
const SNAP_MAX_DY = 56;

// L02 / A210 · THE PROXIMITY GATE IS AN AIM-ASSIST, NOT A CEILING.
//
// `SNAP_MAX_DY` alone made a whole class of chart unreadable: a series that
// lives in the BOTTOM of its own plot (Content's comment-volume line spends
// most of its 90 days near zero) is more than 56 viewBox units away from a
// pointer parked at the plot's vertical centre, so nearest-x resolved and was
// then thrown away — measured live: `sa-chart-tooltip` never even got created
// on Content, while the same engine answered instantly on Explore, whose lines
// happen to run through the middle. DESIGN-STANDARD §8 asks for a SHARED-
// POSITION readout ("hover/focus readouts on every interactive series"), and a
// shared-position readout by definition answers for the whole x column.
//
// So: when the pointer is inside the plot BAND (between the chart's own
// data-pad-t and data-pad-b, which lineChart/audChart/metric-chart all stamp),
// nearest-x always resolves. Outside the band — in the axis gutters, the title
// zone, the legend strip — the old dy gate still applies, so parking in blank
// chrome shows nothing exactly as before.
function _plotBand(svg) {
  const vb = svg.viewBox && svg.viewBox.baseVal;
  if (!vb || !vb.height) return null;
  const padT = parseFloat(svg.getAttribute('data-pad-t'));
  const padB = parseFloat(svg.getAttribute('data-pad-b'));
  if (!Number.isFinite(padT) || !Number.isFinite(padB)) return null;
  const top = vb.y + padT;
  const bottom = vb.y + vb.height - padB;
  return bottom > top ? { top, bottom } : null;
}

function _nearestHit(svg, clientX, clientY) {
  const rect = svg.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const svgW = svg.viewBox.baseVal.width || rect.width;
  const svgH = svg.viewBox.baseVal.height || rect.height;
  // Scale factors: SVG coordinate space → CSS pixel space
  const scaleX = rect.width / svgW;
  const scaleY = rect.height / svgH;
  // Pointer in SVG coordinates
  const pxSvg = (clientX - rect.left) / scaleX;
  const pySvg = (clientY - rect.top) / scaleY;

  const hits = svg.querySelectorAll('.chart-hit');
  if (!hits.length) return null;

  // VISIBILITY FILTER: the trend chart renders BOTH the absolute and indexed
  // layers (<g class="abs">/<g class="idx">) and CSS hides the inactive one —
  // its hit circles still exist in the DOM with coordinates from the OTHER
  // scale's geometry. Snapping to them produced phantom rings/tooltips above
  // real lines (user screenshot: "Apple Music 104.074" floating over Spotify).
  // getClientRects() is empty for elements inside display:none subtrees.
  const visible = [];
  const layerOk = new Map(); // layer element -> boolean (computed style cache)
  for (const h of hits) {
    if (h.getClientRects().length === 0) continue; // display:none subtree
    // opacity:0 / pointer-events:none layers (the trend chart's inactive
    // scale, .abs/.idx) still report client rects — check the layer's
    // computed style once per layer per move.
    const layer = h.closest('g.abs, g.idx');
    if (layer) {
      let ok = layerOk.get(layer);
      if (ok === undefined) {
        const cs = window.getComputedStyle(layer);
        ok = cs.opacity !== '0' && cs.pointerEvents !== 'none'
          && cs.visibility !== 'hidden' && cs.display !== 'none';
        layerOk.set(layer, ok);
      }
      if (!ok) continue;
    }
    visible.push(h);
  }
  if (!visible.length) return null;

  // Pass 1: nearest x instant (every series shares the capture x positions).
  let bestDx = Infinity;
  for (const h of visible) {
    const cx = parseFloat(h.getAttribute('cx'));
    if (!Number.isFinite(cx)) continue;
    const dx = Math.abs(cx - pxSvg);
    if (dx < bestDx) bestDx = dx;
  }
  if (!Number.isFinite(bestDx)) return null;

  // Pass 2: among the hits at (about) that x, pick the series whose point is
  // VERTICALLY closest to the pointer — hovering near the green line must
  // never snap to the teal one just because it enumerates first.
  const X_TOL = 1; // svg units; co-located capture instants
  let best = null;
  let bestDy = Infinity;
  for (const h of visible) {
    const cx = parseFloat(h.getAttribute('cx'));
    const cy = parseFloat(h.getAttribute('cy'));
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    if (Math.abs(cx - pxSvg) - bestDx > X_TOL) continue;
    const dy = Math.abs(cy - pySvg);
    if (dy < bestDy) { bestDy = dy; best = h; }
  }
  // Proximity gate: pointer parked in blank space (far above/below every
  // line) shows nothing rather than defaulting to an arbitrary series —
  // EXCEPT inside the plot band, where the readout is shared-position (see
  // _plotBand's own comment).
  const band = _plotBand(svg);
  const inBand = band ? (pySvg >= band.top && pySvg <= band.bottom) : false;
  if (best && !inBand && bestDy > SNAP_MAX_DY) return null;
  return best;
}

// Find the closest ancestor that is a <svg class="linechart">.
function _lineChartSvg(el) {
  let node = el;
  while (node && node !== document) {
    if (node.tagName === 'svg' && node.classList && node.classList.contains('linechart')) return node;
    node = node.parentNode;
  }
  return null;
}

// ─── snap overlay helpers ─────────────────────────────────────────────────────

const SVG_NS = 'http://www.w3.org/2000/svg';

// Ensure the snap guide (<line>) and snap ring (<circle>) elements exist inside
// the given linechart SVG.  Creates them if missing (first hover), reuses if
// already present.  The elements are placed BEFORE the hit-circles layer so they
// sit below the transparent hover targets.
function _ensureOverlay(svg) {
  if (_snapSvg !== svg) {
    // Pointer moved to a different linechart (or entering for the first time) —
    // clean up the previous overlay before creating a new one.
    _removeOverlay();
    _snapSvg = svg;
  }
  if (!_snapGuide) {
    _snapGuide = document.createElementNS(SVG_NS, 'line');
    _snapGuide.setAttribute('class', 'chart-snap-guide');
    _snapGuide.setAttribute('y1', '0');
    _snapGuide.setAttribute('y2', '0');
    _snapGuide.setAttribute('x1', '-9999');
    _snapGuide.setAttribute('x2', '-9999');
    svg.appendChild(_snapGuide);
  }
  if (!_snapRing) {
    _snapRing = document.createElementNS(SVG_NS, 'circle');
    _snapRing.setAttribute('class', 'chart-snap-ring');
    _snapRing.setAttribute('r', '6');
    _snapRing.setAttribute('cx', '-9999');
    _snapRing.setAttribute('cy', '-9999');
    svg.appendChild(_snapRing);
  }
}

// U15: tell every other dated chart which day this one is on (or that it is
// on no dated point). Charts without dates never publish.
function _publishLinked(svg, hit) {
  if (!isLinkedChart(svg)) { clearLinkedHover(); return; }
  const iso = hitIso(hit);
  if (iso) publishLinkedHover(iso, svg);
  else clearLinkedHover();
}

function _removeOverlay() {
  clearLinkedHover();
  if (_snapGuide && _snapGuide.parentNode) _snapGuide.parentNode.removeChild(_snapGuide);
  if (_snapRing  && _snapRing.parentNode)  _snapRing.parentNode.removeChild(_snapRing);
  _snapGuide = null;
  _snapRing  = null;
  _snapSvg   = null;
}

// U6.3 · THE MARKER IS A BEAD ON A WIRE.
//
// A keyboard arrow-step moves the focused datum one capture instant along the
// series — a MOVEMENT of one object between two positions on a path it never
// leaves. That is a physics read, and it is the one state change on this
// surface that earns travel, so the ring GLIDES between points instead of
// teleporting.
//
// THREE THINGS DELIBERATELY DO NOT TRAVEL, and each for its own reason:
//
//  · THE POINTER PATH. A hover marker that eases behind the cursor reads as
//    lag, not as physics — the pointer already IS the position, so anything
//    that trails it is the device fighting the user. `glide` is therefore
//    opt-in and only `_showHitFromKeyboard` passes it.
//  · THE GUIDE and THE TOOLTIP. They are the READOUT: the dashed rule names
//    which column you are on and the card states its value, and a readout that
//    is still sliding while it already says the new number is lying for the
//    length of the travel. They land first; the marker slides along the series
//    to meet them. (There is also a mechanical reason the guide could not join
//    even if it should: `<line>`'s x1/x2 are presentation attributes only, not
//    CSS properties, so no token transition reaches them — and reaching them
//    with a JS FLIP would be a second animation authority, which U6.3 forbids.)
//  · THE FIRST STEP ONTO A CHART. `continued` is false when the overlay was
//    just created (or was last used on a DIFFERENT svg), because the ring's
//    previous position is then the off-canvas −9999 parking spot. Gliding from
//    there would fly the marker in across the whole viewport.
//
// The travel itself holds no duration and no easing: `.chart-snap--glide` in
// 10-charts.css rides --dur-tab-marker (§4.2 tabs.change — the same "a
// selection marker travels to a new position" row, no new number invented), so
// the Appearance motion axis and the universal prefers-reduced-motion block
// (00-base.css §6.4) both reach it without this file knowing they exist.
function _updateOverlay(svg, hit, glide) {
  const vb = svg.viewBox.baseVal;
  const plotTop    = parseFloat(svg.getAttribute('data-pad-t') || '28');
  const plotBottom = parseFloat(svg.getAttribute('data-pad-b') || '38');
  const svgH = vb.height || 320;
  const cx = hit.getAttribute('cx');
  const cy = hit.getAttribute('cy');
  const color = hit.getAttribute('data-cc') || 'var(--accent)';

  // Sampled BEFORE _ensureOverlay, which may destroy and rebuild the pair.
  const continued = (_snapSvg === svg && !!_snapRing);

  _ensureOverlay(svg);

  // Toggled in the same task as the geometry write below. A transition starts
  // when transition-property is present in the AFTER-change style, so enabling
  // the class and moving the ring together travels; removing the class and
  // moving it together snaps — which is exactly the pointer path.
  if (_snapRing.classList) _snapRing.classList.toggle('chart-snap--glide', !!glide && continued);

  // Vertical guideline from padT to padT+plotH
  _snapGuide.setAttribute('x1', cx);
  _snapGuide.setAttribute('x2', cx);
  _snapGuide.setAttribute('y1', String(plotTop));
  _snapGuide.setAttribute('y2', String(svgH - plotBottom));

  // Highlight ring around the active point
  _snapRing.setAttribute('cx', cx);
  _snapRing.setAttribute('cy', cy);
  // Use the series color so the ring matches the line
  _snapRing.style.stroke = color;
}

// ─── event handlers ───────────────────────────────────────────────────────────

function onOver(ev) {
  _lastPointer = { x: ev.clientX, y: ev.clientY };
  const hit = hitFrom(ev);
  if (!hit) return;
  // Charts that opted into the SIGNAL crosshair tooltip (data-chart-hover on
  // the wrapper) own their hover UI — never double-render this legacy tip there.
  if (hit.closest && hit.closest('[data-chart-hover]')) return;
  const tip = ensureTip();
  // B-14: skip the innerHTML rebuild if the pointer is still over the same
  // hit target and the tooltip is already visible. Only reposition.
  if (hit === _lastHit && tip.style.display === 'block') {
    position(ev);
    return;
  }
  _lastHit = hit;
  tip.innerHTML = buildHtml(hit, _lineChartSvg(hit));
  tip.style.display = 'block';
  position(ev);
}

function onMove(ev) {
  _lastPointer = { x: ev.clientX, y: ev.clientY };
  // U15: an event marker answers before the data snap does — the pointer is
  // on the marker, so the marker is what is being asked about.
  const evtG = _eventFrom(ev);
  if (evtG) {
    _removeOverlay();
    _showEventCard(evtG, ev);
    return;
  }
  _lastEvt = null;
  const directHit = hitFrom(ev);
  const lcSvg = _lineChartSvg(ev.target);
  // SIGNAL-tooltip charts own their hover UI (see onOver).
  if (lcSvg && lcSvg.closest && lcSvg.closest('[data-chart-hover]')) return;

  if (lcSvg) {
    // Pointer is inside a linechart SVG.  Use nearest-point snap regardless of
    // whether it's directly over a .chart-hit circle.
    const hit = directHit || _nearestHit(lcSvg, ev.clientX, ev.clientY);
    if (hit) {
      const tip = ensureTip();
      if (hit !== _lastHit) {
        _lastHit = hit;
        tip.innerHTML = buildHtml(hit, lcSvg);
        tip.style.display = 'block';
      } else if (tip.style.display !== 'block') {
        tip.style.display = 'block';
      }
      position(ev);
      _updateOverlay(lcSvg, hit);
      _publishLinked(lcSvg, hit);
      return;
    }
    // No hits in this linechart (shouldn't happen normally) → hide.
    if (_tip) { _tip.style.display = 'none'; _lastHit = null; }
    _removeOverlay();
    return;
  }

  // Not inside a linechart.  Clean up any lingering snap overlay.
  _removeOverlay();

  if (!_tip || _tip.style.display === 'none') return;
  // Over a hit → follow the cursor. Over anything else → hide. This also clears
  // a STALE tooltip after a screen re-render (innerHTML swap) destroyed the
  // hovered `.chart-hit` without firing pointerout: the next move off it hides.
  if (directHit) position(ev);
  else { _tip.style.display = 'none'; _lastHit = null; } // B-14: clear cache on hide
}

function onOut(ev) {
  // pointerout fires when leaving a child element too (bubbling out to a parent).
  // Only act when leaving the linechart SVG itself (relatedTarget outside svg).
  const lcSvg = _lineChartSvg(ev.target);
  if (lcSvg) {
    const related = ev.relatedTarget;
    // If the pointer moved into a descendant of the same svg, ignore.
    if (related && lcSvg.contains(related)) return;
    // Pointer left the linechart entirely — hide tooltip and clean up overlay.
    if (_tip) { _tip.style.display = 'none'; _lastHit = null; }
    _removeOverlay();
    return;
  }

  if (hitFrom(ev) && _tip) {
    _tip.style.display = 'none';
    _lastHit = null; // B-14: reset cache on hide
  }
}

// Imperatively hide the tooltip and clean up any snap overlay. Called by app.js
// at the start of every render() pass so a tooltip that appeared on a chart hit
// on screen A can never float over the freshly-rendered screen B (the innerHTML
// swap destroys the hit elements without firing pointerout when a render is
// triggered by a keyboard shortcut, window focus change, or programmatic route
// switch). Also exported so individual callers can hide on focus loss.
export function hideTooltip() {
  if (_tip) { _tip.style.display = 'none'; _lastHit = null; }
  _lastEvt = null;
  _removeOverlay();
}

// W-INT-2: the currently-hovered `.chart-hit` element, or null. Lets the
// keyboard floor's `i` binding (app.js) promote "whatever the mouse is
// hovering right now" into a pinned Lens without this module tracking
// anything new — `_lastHit` already IS that state (B-14's redundant-rebuild
// cache), just previously module-private. Returns null (never a stale
// reference) once the tooltip has hidden, since every hide path already
// nulls `_lastHit` alongside it.
export function lastHoveredHit() {
  return (_tip && _tip.style.display === 'block') ? _lastHit : null;
}

// EX-11 — A BACKGROUND RE-RENDER USED TO KILL AN UNMOVED HOVER.
//
// `app.js render()` calls `hideTooltip()` unconditionally at the top of EVERY
// pass, and no path ever re-showed it: `lastHoveredHit()` returns null once
// hidden (it requires `display === 'block'`), so any render not caused by the
// user — a poll landing, a background load resolving, another screen's state
// settling — silently erased the reading the user was in the middle of reading,
// with the cursor still parked on the point. The tooltip cannot simply be left
// up: the innerHTML swap destroys the `.chart-hit` node it was describing.
//
// So the pair is: `hideTooltipForRender()` remembers WHAT was being shown (series
// name + point label — values, not node references, because the nodes are about
// to be destroyed), and `restoreTooltipAfterRender()` re-resolves it in the new
// DOM from the last known pointer position. It restores ONLY when the pointer is
// still inside a linechart AND the newly-resolved hit describes the same series
// at the same point — so a route change, a scroll, or a chart that genuinely
// changed shape leaves the tooltip down rather than resurrecting a stale claim.
export function hideTooltipForRender() {
  if (_tip && _tip.style.display === 'block' && _lastHit) {
    _pendingRestore = {
      seriesName: _lastHit.getAttribute('data-cs') || '',
      label: _lastHit.getAttribute('data-cl') || '',
    };
  } else {
    _pendingRestore = null;
  }
  hideTooltip();
}

export function restoreTooltipAfterRender() {
  const want = _pendingRestore;
  _pendingRestore = null;
  if (!want || !_lastPointer) return;
  if (typeof document === 'undefined' || !document.elementFromPoint) return;
  const under = document.elementFromPoint(_lastPointer.x, _lastPointer.y);
  if (!under) return;
  const lcSvg = _lineChartSvg(under);
  if (!lcSvg) return;
  // SIGNAL-tooltip charts own their own hover UI (same guard as onOver/onMove).
  if (lcSvg.closest && lcSvg.closest('[data-chart-hover]')) return;
  const hit = (under.classList && under.classList.contains('chart-hit'))
    ? under
    : _nearestHit(lcSvg, _lastPointer.x, _lastPointer.y);
  if (!hit) return;
  // Same reading, or nothing. A different series or a different point means the
  // chart under the cursor is not the one the user was reading.
  if ((hit.getAttribute('data-cs') || '') !== want.seriesName) return;
  if ((hit.getAttribute('data-cl') || '') !== want.label) return;
  const tip = ensureTip();
  _lastHit = hit;
  tip.innerHTML = buildHtml(hit, lcSvg);
  tip.style.display = 'block';
  const { innerWidth: vw, innerHeight: vh } = window;
  const rect = tip.getBoundingClientRect();
  const { x, y } = clampTooltipPosition(_lastPointer.x, _lastPointer.y, rect.width, rect.height, vw, vh);
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
  _updateOverlay(lcSvg, hit);
  _publishLinked(lcSvg, hit);
}

// ─── keyboard readout (L02 / A210, DESIGN-STANDARD §8) ───────────────────────
//
// "Hover/FOCUS readouts on every interactive series." Until now this engine was
// pointer-only: a chart could be read with a mouse and not at all without one.
// The keyboard path deliberately reuses the SAME resolution the pointer path
// uses — nearest x, then the vertically-nearest series at that x, one reading
// per step (never an all-series dump) — so what a keyboard user gets and what a
// mouse user gets can never disagree.
//
// Entry point: any `svg.linechart` carrying tabindex="0" (stamped by
// lineChart() and by the two hand-built chart SVGs that share this engine).
// ← / → step one capture instant, Home / End jump to the ends, Escape hides.
// Charts that own their own crosshair UI (`[data-chart-hover]`, chart-hover.js)
// are skipped here exactly as they are on the pointer path.

/** Distinct x instants in this svg, ascending, each with its hits. */
function _xColumns(svg) {
  const byX = new Map();
  for (const h of svg.querySelectorAll('.chart-hit')) {
    if (h.getClientRects().length === 0) continue;
    const cx = parseFloat(h.getAttribute('cx'));
    if (!Number.isFinite(cx)) continue;
    const key = Math.round(cx * 10) / 10;
    if (!byX.has(key)) byX.set(key, []);
    byX.get(key).push(h);
  }
  return Array.from(byX.keys()).sort((a, b) => a - b).map((k) => ({ x: k, hits: byX.get(k) }));
}

/** The hit this keyboard step should read: topmost-drawn series at that x. */
function _columnHit(col) {
  return col && col.hits.length ? col.hits[0] : null;
}

function _showHitFromKeyboard(svg, hit) {
  if (!hit) return;
  const tip = ensureTip();
  _lastHit = hit;
  tip.innerHTML = buildHtml(hit, svg);
  tip.style.display = 'block';
  const r = hit.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const tr = tip.getBoundingClientRect();
  const { x, y } = clampTooltipPosition(cx, cy, tr.width, tr.height, window.innerWidth, window.innerHeight);
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
  _updateOverlay(svg, hit, true);
  _publishLinked(svg, hit);
  // U3.3: the same reading, spoken. Debounced — see CHART_ANNOUNCE_DELAY_MS.
  // Only the KEYBOARD path announces: the pointer path is driven by a device
  // whose user is already reading the tooltip, and announcing every pointer
  // move would be the exact spam this debounce exists to prevent.
  _announcer.queue(announcementText(hit));
}

function onKeydown(ev) {
  const KEYS = ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'];
  if (KEYS.indexOf(ev.key) === -1) return;
  const active = document.activeElement;
  if (!active || typeof active.closest !== 'function') return;
  const svg = active.closest('svg.linechart');
  if (!svg) return;
  if (svg.closest('[data-chart-hover]')) return; // chart-hover.js owns that chart
  if (ev.key === 'Escape') { hideTooltip(); clearAnnouncement(); return; }
  const cols = _xColumns(svg);
  if (!cols.length) return;
  let idx = -1;
  if (_lastHit && svg.contains(_lastHit)) {
    const cx = Math.round(parseFloat(_lastHit.getAttribute('cx')) * 10) / 10;
    idx = cols.findIndex((c) => c.x === cx);
  }
  let next;
  if (ev.key === 'Home') next = 0;
  else if (ev.key === 'End') next = cols.length - 1;
  else if (idx < 0) next = ev.key === 'ArrowLeft' ? cols.length - 1 : 0;
  else next = ev.key === 'ArrowLeft' ? Math.max(0, idx - 1) : Math.min(cols.length - 1, idx + 1);
  ev.preventDefault();
  _showHitFromKeyboard(svg, _columnHit(cols[next]));
}

function onFocusOut(ev) {
  const from = ev.target;
  if (!from || typeof from.closest !== 'function') return;
  if (from.closest('svg.linechart') || from.closest('.chart-evt')) { hideTooltip(); clearAnnouncement(); }
}

// Live-look fix (2026-11-17): a focused event mark shows the same card as
// hovering it, placed at the mark (the plan's "hover or focus names it").
function onFocusIn(ev) {
  const g = _eventFrom(ev);
  if (!g || typeof g.getBoundingClientRect !== 'function') return;
  const r = g.getBoundingClientRect();
  _showEventCard(g, { target: g, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
}

export function initChartTooltip() {
  if (_inited) return;
  _inited = true;
  // Create the live region AT BOOT, not at first announcement. A live region
  // that is inserted into the DOM already containing its text is frequently not
  // announced at all (the AT has to be observing the node before it mutates) —
  // this is the single most common way a "working" aria-live implementation
  // turns out to be silent in practice.
  ensureLive();
  // U15: the default linked-hover painter (other dated charts follow along).
  initLinkedHoverPainter();
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('focusin', onFocusIn, true);
  // Capture phase so it works regardless of stopPropagation elsewhere.
  document.addEventListener('pointerover', onOver, true);
  document.addEventListener('pointermove', onMove, true);
  document.addEventListener('pointerout', onOut, true);
  // Hide if the pointer leaves the window entirely.
  document.addEventListener('pointerleave', () => {
    hideTooltip();
  }, true);
  // Hide on window blur (tab switch, alt-tab, focus to devtools, etc.) so a
  // tooltip shown just before the window loses focus doesn't survive to float
  // over a different screen when focus returns.
  window.addEventListener('blur', () => { hideTooltip(); clearAnnouncement(); }, true);
}
