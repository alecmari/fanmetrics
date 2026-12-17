// components/compare-tray.js — the universal COMPARE verb (W-INT-4,
// docs/v5-redesign/INTERACTION-SPEC.md §2 VERB 3, §7 W-INT-4).
//
// A shell-level, bottom-docked tray of ≤4 pinned entities (post|release|
// platform|period), expandable into PARALLEL SMALL-MULTIPLES — never a
// blended axis (the no-blend law, enforced structurally by
// core/compare-set.js's canPin()/groupByBase() and, belt-and-braces, by this
// view rendering one panel PER pin rather than ever overlaying two pins'
// series on one <svg>).
//
// STATE, NOT DOM (spec: "tray survives route changes"): `ctx.comparePins`
// (array, capped at MAX_PINS) and `ctx.compareOpen` (bool, the expanded
// panel) both live on shared/shell-level state — see app.js's ctx-key
// threading — and are deliberately NEVER cleared by router/index.js's
// per-route clear block (same posture as ctx.globalScope, NOT the per-visit
// ctx.drillStack/ctx.lens: a pin made on Music must still be there on
// Timeline, per the spec's own wording).
//
// ISLANDS NOTE (Wave Verification Item #1 — enumerated kinds only): the spec
// allows the tray/panels to ride `chart`/`media`/`flip` island kinds. Only
// 'counter' and 'chart' are registered via registerIslandType as of this
// unit (grep-verified, same finding W-INT-2's lens.js recorded for
// focus/media) — 'flip' and 'media' do NOT exist as registered kinds. Per
// pin chips therefore render with NO island attributes (plain re-render,
// same graceful-degradation posture lens.js established); the EXPANDED
// panel's per-pin mini chart DOES use the already-registered 'chart' kind
// (chartIslandAttrs) since that kind is real and its win (no SVG re-parse
// when an unrelated pin is added/removed) applies immediately. Do not add
// flip/media island attributes until a future unit registers them.
//
// Renderer law: vanilla JS/ESM, pure `*Html()` strings, no DOM, no fetch.
// escapeHtml() every interpolated value — pin labels/sublabels ultimately
// originate from release titles, series names, and event titles (all
// backend/scraper-sourced text).
import { escapeHtml, formatFullNumber } from '../lib.js';
import { icon } from '../icons.js';
import { smallMultiplesGrid } from './chart-grids.js';
import { registerActions } from '../core/events.js';
import { MAX_PINS, removePin, clearPins, groupByBase } from '../core/compare-set.js';

const BASE_LABEL = { streaming: 'Streaming', social: 'Social', unknown: 'Ungrouped' };

function _dot(color) {
  return `<span class="cpt-dot" style="background:${escapeHtml(color || 'var(--accent)')}" aria-hidden="true"></span>`;
}

function _chip(pin) {
  return `<span class="cpt-chip">
    ${_dot(pin.color)}
    <span class="cpt-chip-label" title="${escapeHtml(pin.label)}">${escapeHtml(pin.label)}</span>
    <button class="cpt-chip-x" data-action="compare-unpin" data-kind="${escapeHtml(pin.kind)}" data-ref="${escapeHtml(pin.entityRef)}" aria-label="Remove ${escapeHtml(pin.label)} from compare">${icon('close', { size: 11 })}</button>
  </span>`;
}

/**
 * compareTrayHtml(ctx) → the docked bottom bar. Renders '' when nothing is
 * pinned (an empty tray is chrome nobody needs to see — matches the
 * "quiet by default" discoverability rule, §4). One button toggles the
 * expanded small-multiples panel; a plain "Clear" unpins everything.
 */
export function compareTrayHtml(ctx) {
  const pins = Array.isArray(ctx && ctx.comparePins) ? ctx.comparePins : [];
  if (!pins.length) return '';
  const chips = pins.map(_chip).join('');
  const open = !!(ctx && ctx.compareOpen);
  return `<div class="cpt-tray lg lg--chrome" data-glass role="region" aria-label="Compare tray">
    <div class="lg__content">
      <div class="cpt-tray-chips">${chips}</div>
      <div class="cpt-tray-actions">
        <span class="cpt-tray-count muted sm">${pins.length} / ${MAX_PINS}</span>
        <button class="btn sm" data-action="compare-toggle" aria-expanded="${open ? 'true' : 'false'}">${icon('compare', { size: 13 })} ${open ? 'Hide' : 'Compare'}</button>
        <button class="btn-ghost sm" data-action="compare-clear">Clear</button>
      </div>
    </div>
  </div>`;
}

function _panelBody(pin, index) {
  const points = Array.isArray(pin.snapshot && pin.snapshot.points) ? pin.snapshot.points : [];
  const xFracs = Array.isArray(pin.snapshot && pin.snapshot.xFracs) ? pin.snapshot.xFracs : [];
  if (points.length >= 2 && xFracs.length === points.length) {
    // A real time series was snapshotted at pin time (Explore series pins) —
    // reuse smallMultiplesGrid's single-panel form so the mini chart matches
    // the exact visual language Explore/Music already use for small-
    // multiples (one honest chart type app-wide, not a second bespoke one).
    return smallMultiplesGrid({
      panels: [{
        seriesId: `cpt-${index}`,
        name: pin.label,
        color: pin.color || 'var(--accent)',
        points,
        xFracs,
        lastLabel: pin.snapshot.lastValue != null ? formatFullNumber(pin.snapshot.lastValue) : '',
      }],
      panelW: 320,
      panelH: 130,
      ariaLabel: `${pin.label} over time`,
    });
  }
  // No time series in the snapshot (release/event pins carry a point-in-time
  // total + delta, not a captured series) — an honest stat card, never a
  // fabricated flat line (Law 2: NULL≠0, and a chart implying data that
  // isn't there is exactly the failure mode this component must not create).
  const total = pin.snapshot && pin.snapshot.total != null ? escapeHtml(String(pin.snapshot.total)) : null;
  const deltaLabel = pin.snapshot && pin.snapshot.deltaLabel;
  const headline = pin.snapshot && pin.snapshot.headline;
  return `<div class="cpt-stat-card">
    ${total ? `<div class="cpt-stat-value num">${total}</div>` : `<div class="cpt-stat-value cpt-stat-null muted">Not provided by platform</div>`}
    ${deltaLabel ? `<div class="cpt-stat-delta muted sm">${escapeHtml(String(deltaLabel))}</div>` : ''}
    ${headline && !total ? `<div class="cpt-stat-sub muted sm">${escapeHtml(String(headline))}</div>` : ''}
  </div>`;
}

/**
 * compareExpandedHtml(ctx) → the expanded PARALLEL SMALL-MULTIPLES panel.
 * Renders '' when the tray is closed or empty. Grouped by base
 * (groupByBase) so a mixed-base tray — which canPin() should already have
 * prevented at pin time, but this is the belt-and-braces render-time
 * enforcement the no-blend law calls for — visually separates into distinct
 * labeled sections rather than ever sharing one row/axis.
 *
 * W-INTERACT-FIX-2 (send-back Bug 3): wrapped in a `.cpt-scrim` backdrop.
 * Before this fix the panel was a bare `position:fixed` card with NO visual
 * separation from the page content behind it (`--surface` — the SAME
 * background every ordinary card on the page already uses) and no dimming —
 * live QA's screenshot showed it reading as "an unstyled/overlapping card
 * stack" sitting directly on top of live, still-visible page chrome (the
 * Music screen's own summary cards/source-mix legend peeking out from
 * behind/above it), with no cue that it was a distinct floating layer.
 * The scrim (data-action="compare-toggle" — the SAME verb the tray's own
 * "Hide" button already dispatches) makes a click OUTSIDE the panel collapse
 * it, mirroring the exact backdrop-dismiss convention app.js's click
 * dispatcher already special-cases for 'import-close'/'team-pair-close'
 * (data-modal-stop on the inner dialog so a click INSIDE the panel never
 * bubbles out and closes it). This does NOT turn the panel into a modal —
 * it stays bottom-docked per the spec's own "parallel small multiples in a
 * bottom Compare Tray" wording (10-compare-tray.css keeps `.cpt-expanded`
 * `position:fixed; bottom:…` unchanged) — the scrim only adds the missing
 * depth/separation cue and a discoverable click-outside-to-dismiss.
 */
export function compareExpandedHtml(ctx) {
  const pins = Array.isArray(ctx && ctx.comparePins) ? ctx.comparePins : [];
  if (!pins.length || !(ctx && ctx.compareOpen)) return '';
  const groups = groupByBase(pins);
  const sections = Array.from(groups.entries()).map(([base, groupPins]) => {
    const cards = groupPins.map((pin, i) => `
      <div class="cpt-panel">
        <div class="cpt-panel-head">
          ${_dot(pin.color)}
          <span class="cpt-panel-name" title="${escapeHtml(pin.label)}">${escapeHtml(pin.label)}</span>
          ${pin.sublabel ? `<span class="muted sm cpt-panel-sub">${escapeHtml(pin.sublabel)}</span>` : ''}
        </div>
        ${_panelBody(pin, i)}
      </div>`).join('');
    return `<div class="cpt-group">
      <div class="cpt-group-label muted sm">${escapeHtml(BASE_LABEL[base] || base)}</div>
      <div class="cpt-group-grid">${cards}</div>
    </div>`;
  }).join('');
  return `<div class="cpt-scrim" data-action="compare-toggle">
    <div class="cpt-expanded lg lg--overlay" data-glass role="region" aria-label="Compare — parallel small multiples" data-modal-stop>
      <div class="lg__content">
        <div class="cpt-expanded__scroll" data-scroll-preserve="compare-tray">
          ${sections}
        </div>
      </div>
    </div>
  </div>`;
}

// ── Registered actions — global, shell-level (not screen-specific), same
// posture as app.js's own 'scope-set'/'scope-clear'. Mutation is
// immutable-style (rule 3); every handler re-renders via ctx._render().
registerActions({
  'compare-unpin': (target, ctx) => {
    const kind = target && target.dataset && target.dataset.kind;
    const ref = target && target.dataset && target.dataset.ref;
    if (!kind || !ref) return;
    ctx.comparePins = removePin(ctx.comparePins, kind, ref);
    if (!ctx.comparePins.length) ctx.compareOpen = false;
    if (typeof ctx._render === 'function') ctx._render();
  },
  'compare-toggle': (target, ctx) => {
    ctx.compareOpen = !ctx.compareOpen;
    if (typeof ctx._render === 'function') ctx._render();
  },
  'compare-clear': (target, ctx) => {
    ctx.comparePins = clearPins();
    ctx.compareOpen = false;
    if (typeof ctx._render === 'function') ctx._render();
  },
});
