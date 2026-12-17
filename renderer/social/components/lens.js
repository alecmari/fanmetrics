// components/lens.js — the universal INSPECT verb (W-INT-2,
// docs/v5-redesign/INTERACTION-SPEC.md §2 VERB 1, §7).
//
// Generalizes the ONE pattern that already ships — Explore's
// `explore-point-popover-open` (screens/explore/handlers.js) — into the
// app-wide honesty surface: click/`i` on any `[data-inspect]` chart datum
// pins the Lens in place with full-precision value, the provenance glyph's
// meaning, captured-at, Δ, and vs-typical, sourced ENTIRELY from the
// per-point `{ seriesName|date → { prov, capturedAt } }` map a view already
// (or now) stamps on the chart's wrapper `data-prov-map` attribute (see
// buildProvMapAttr below) — never fabricated when the map has no entry for a
// point (honest omission, mirrors explore/handlers.js:652's own contract).
//
// State lives on `ctx.lens` (a plain object or null) — identical plumbing to
// the pre-existing `ctx.explorePointPopover`, so opening/closing/re-rendering
// is a normal repaint, no bespoke DOM listener. Single-open invariant: there
// is exactly one `ctx.lens` slot app-wide; opening a new Lens always replaces
// (never stacks on top of) an old one.
//
// Islands note (INTERACTION-SPEC §2 V1 + Wave Verification Item #2): the spec
// allows the Lens to ride the `focus`/`media` island kinds ONLY if T-ISL-4
// (the focus island) has landed. It has NOT (grep-verified: only 'counter'
// and 'chart' are registered via registerIslandType as of this unit) — so
// this component deliberately does NOT emit any `data-island` attribute. It
// degrades gracefully to the plain ctx-driven re-render the spec explicitly
// sanctions ("it already survives via ctx.lens exactly as
// ctx.explorePointPopover does today"). A future unit MAY add island
// attributes here once T-ISL-4 ships; doing so is additive, not required.
//
// Renderer law: vanilla JS/ESM, pure `*Html()` string, no DOM, no fetch.
// escapeHtml() every interpolated value — series names, dates, formatted
// values, and provenance labels can all originate from backend/scraper data.
import { escapeHtml, formatFullNumber } from '../lib.js';
import { icon } from '../icons.js';
import { normalizeProvenance } from '../adapters/provenance-map.js';
import { registerActions } from '../core/events.js';
// u10 (optimize-16 w0b, 2026-09-25): the chart kernel stamps ONE point record
// on every hit (`data-pr`); the Lens reads its change and "vs usual" from it,
// so no caller has to pass them in `extra` (app.js call sites unchanged).
import { parsePointRecord } from './chart-kernel.js';

// ─── the third provenance state: UNTRACKED ──────────────────────────────────
//
// `prov` on a Lens datum has exactly three honest states:
//   1. a real provenance key ('exact'/'rounded'/…) → glyph + label row
//   2. null → "Not provided by platform" (the platform genuinely withholds
//      the metric, e.g. Facebook view counts)
//   3. PROV_UNTRACKED → the value IS provided and captured, but the backing
//      read model has no source/provenance column at all (e.g. the
//      post_metric_points tables behind post-history/cohort-trajectories).
//      Rendering state 2's copy here would be a FALSE claim — it conflates
//      "we don't classify this metric's provenance" with "the platform
//      refuses to expose it" — so this state renders "Not classified"
//      instead.
//
// The sentinel lives HERE, not in adapters/provenance-map.js: that module's
// enum is pinned to the schema's real source-column vocabularies, and
// 'untracked' is deliberately not one of them (there is no column to hold
// it). renderProvRow intercepts the sentinel BEFORE normalizeProvenance so
// it can never degrade to the 'unknown' glyph.
export const PROV_UNTRACKED = 'untracked';

// ─── the contract's shared prov-map builder (G1) ────────────────────────────
//
// Every chart wrapper that wants its points to be INSPECTable stamps ONE
// escaped JSON attribute built by this helper. `entries` is an array of
// `{ seriesName, date, prov, capturedAt }`. `prov` may be a real provenance
// key OR the PROV_UNTRACKED sentinel (for read models with no provenance
// column — the sentinel is an ordinary truthy string here, so it survives
// the map round-trip untouched). Points that have NEITHER prov
// NOR capturedAt are dropped (an empty map for a VM that doesn't carry
// per-point provenance yet is the honest, common case — the Lens still opens
// off the `.chart-hit`'s own data-cv/cl/cs/cc attrs, it simply omits the
// Source/Captured rows, exactly like explore/handlers.js's existing
// contract). Returns '' (no attribute at all) when every entry was dropped,
// so a view can splice this in unconditionally without ever emitting
// `data-prov-map=""`.
export function buildProvMapAttr(entries) {
  const map = {};
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || !e.seriesName || !e.date) continue;
    if (!e.prov && !e.capturedAt) continue;
    map[`${e.seriesName}|${e.date}`] = { prov: e.prov || null, capturedAt: e.capturedAt || null };
  }
  const keys = Object.keys(map);
  if (!keys.length) return '';
  return ` data-prov-map="${escapeHtml(JSON.stringify(map))}"`;
}

// Resolve a clicked/hovered `.chart-hit` element's own attrs (value/date/
// series/color) plus whatever the wrapper's data-prov-map has for that exact
// (seriesName|date) key. Mirrors explore/handlers.js's inline logic
// byte-for-byte so the two code paths can never disagree about what a click
// on the identical DOM shape resolves to.
export function readHitDatum(hit, wrapper) {
  const value = hit.getAttribute('data-cv') || '';
  const date = hit.getAttribute('data-cl') || '';
  const seriesName = hit.getAttribute('data-cs') || '';
  const color = hit.getAttribute('data-cc') || 'var(--accent)';
  let prov = null;
  let capturedAt = null;
  const rawMap = wrapper && wrapper.dataset ? wrapper.dataset.provMap : null;
  if (rawMap) {
    try {
      const parsed = JSON.parse(rawMap);
      const entry = parsed && parsed[`${seriesName}|${date}`];
      if (entry) { prov = entry.prov || null; capturedAt = entry.capturedAt || null; }
    } catch (_) { /* malformed/absent map — honest omission, never a throw */ }
  }
  const record = typeof hit.getAttribute === 'function' ? parsePointRecord(hit.getAttribute('data-pr')) : null;
  return { value: value || null, date: date || null, seriesName: seriesName || '', color, prov, capturedAt, record };
}

// Build the ordered sibling list (for arrow-stepping) from ALL `.chart-hit`
// circles inside the same wrapper that belong to the SAME series as the
// clicked point — "arrow keys step to the sibling datum" (§2 V1). Keeps
// stepping confined to one series' own points, matching the no-blend law
// (a Lens holds exactly one datum from exactly one series — it physically
// cannot blend two series' points via stepping either).
export function siblingEntries(wrapper, seriesName) {
  if (!wrapper || typeof wrapper.querySelectorAll !== 'function') return [];
  const hits = Array.from(wrapper.querySelectorAll('.chart-hit'));
  const out = [];
  for (const h of hits) {
    const name = h.getAttribute('data-cs') || '';
    if (name !== seriesName) continue;
    out.push(readHitDatum(h, wrapper));
  }
  return out;
}

// ── Lens body ────────────────────────────────────────────────────────────
function renderProvRow(prov) {
  if (prov === PROV_UNTRACKED) {
    // State 3 — the value IS captured; the schema simply has no provenance
    // classification for this metric. Never "Not provided by platform".
    return `<div class="lens-row lens-row-untracked">
      <span class="muted sm">Source</span>
      <span class="lens-untracked-body">Not classified</span>
    </div>`;
  }
  if (!prov) {
    return `<div class="lens-row lens-row-null">
      <span class="muted sm">Source</span>
      <span class="lens-null-body">Not provided by platform</span>
    </div>`;
  }
  const { key, label } = normalizeProvenance(prov);
  return `<div class="lens-row">
    <span class="muted sm">Source</span>
    <span class="lens-prov"><span class="prov-glyph ${escapeHtml(key)} sm" aria-hidden="true"></span>${escapeHtml(label)}</span>
  </div>`;
}

function renderDeltaRow(delta) {
  if (delta == null) return '';
  const tone = Number(delta) < 0 ? 'neg' : Number(delta) > 0 ? 'pos' : '';
  const sign = Number(delta) > 0 ? '+' : '';
  return `<div class="lens-row">
    <span class="muted sm">Δ</span>
    <span class="num ${tone}">${sign}${escapeHtml(formatFullNumber(delta))}</span>
  </div>`;
}

// Rows from a chart-kernel point record: how exact, which source, and the
// same-source change with its interval ("+18 since Sep 14"). Absent fields
// render nothing — never a guessed value.
function renderRecordRows(record) {
  if (!record) return '';
  let out = '';
  if (record.exactText) out += `<div class="lens-row"><span class="muted sm">How exact</span><span>${escapeHtml(record.exactText)}</span></div>`;
  if (record.sourceText) out += `<div class="lens-row"><span class="muted sm">Source</span><span>${escapeHtml(record.sourceText)}</span></div>`;
  if (record.changeText) out += `<div class="lens-row"><span class="muted sm">Change</span><span class="num">${escapeHtml(record.changeText)}</span></div>`;
  return out;
}

function renderVsTypicalRow(vsTypical) {
  if (vsTypical == null) return '';
  // Descriptive only — never a causal claim (correlation≠causation law).
  return `<div class="lens-row">
    <span class="muted sm">vs typical</span>
    <span>${escapeHtml(String(vsTypical))}</span>
  </div>`;
}

/**
 * lensHtml(ctx, { actionsHtml }) → HTML string ('' when no Lens is pinned).
 *
 * ctx.lens shape (all fields honest — null/absent rather than fabricated):
 *   { seriesName, date, value, color, prov, capturedAt, delta, vsTypical,
 *     stepIndex, entryCount }
 *   prov: a real provenance key | PROV_UNTRACKED (captured, but the backing
 *   read model tracks no provenance) | null (platform withholds the metric).
 *
 * actionsHtml — optional RAW trusted HTML (built by the CALLER with icon()/
 * escapeHtml(), same contract as chart-core.js's emptyState actionsHtml) for
 * a screen-specific follow-on action rendered below the standard rows — e.g.
 * Explore's pre-existing "View in Data" drill link. Keeps drill-awareness out
 * of this generic component while still letting one screen extend the body.
 *
 * Rendered by any screen's chart wrapper (position:relative ancestor), same
 * anchoring convention as the pre-existing `.expl-pop` (top-right corner of
 * the chart canvas) — single-open invariant means only the screen that
 * currently owns ctx.lens ever shows one.
 */
export function lensHtml(ctx, { actionsHtml = '' } = {}) {
  const lens = ctx && ctx.lens;
  if (!lens) return '';
  const dot = `<span class="lens-dot" style="background:${escapeHtml(lens.color || 'var(--accent)')}"></span>`;
  const stepHint = (Number.isInteger(lens.stepIndex) && Number.isInteger(lens.entryCount) && lens.entryCount > 1)
    ? `<span class="lens-step-hint muted sm">${lens.stepIndex + 1} / ${lens.entryCount}</span>`
    : '';
  return `<div class="lens lg lg--overlay" data-glass role="dialog" aria-label="Data detail" data-lens-anchor="${escapeHtml(lens.anchorKey || '')}">
    <div class="lg__content lens__content">
    <div class="lens-head">
      ${dot}<span class="lens-series">${escapeHtml(lens.seriesName || '')}</span>
      ${stepHint}
      <button class="lens-close" data-action="lens-close" aria-label="Close">${icon('close', { size: 12 })}</button>
    </div>
    <div class="lens-row"><span class="muted sm">Date</span><span>${escapeHtml(lens.date || '—')}</span></div>
    <div class="lens-row"><span class="muted sm">Value</span><span class="num lens-value"${lens.readopt && lens.value != null ? ' data-readopt="1"' : ''}>${lens.value == null ? '<span class="lens-null-body">Not provided by platform</span>' : escapeHtml(lens.value)}</span></div>
    ${renderProvRow(lens.prov)}
    ${lens.capturedAt ? `<div class="lens-row"><span class="muted sm">Captured</span><span>${escapeHtml(lens.capturedAt)}</span></div>` : ''}
    ${renderRecordRows(lens.record)}
    ${lens.delta != null || !lens.record ? renderDeltaRow(lens.delta) : ''}
    ${renderVsTypicalRow(lens.vsTypical)}
    <div class="lens-hint muted sm">← → step · Esc close</div>
    ${actionsHtml}
    </div>
  </div>`;
}

// ── Shared open/close/step logic, called by the generic 'lens-open' action
// (every chart wrapper stamps data-action="lens-open" — one action name
// app-wide, per the "one primitive" grammar) — the state shape and the step/
// close mechanics are centralized so no screen re-derives them.
export function openLensFromHit(ctx, hit, wrapper, extra = {}) {
  if (!hit) return;
  const datum = readHitDatum(hit, wrapper);
  const entries = siblingEntries(wrapper, datum.seriesName);
  const stepIndex = entries.findIndex((e) => e.date === datum.date);
  const prevKey = ctx && ctx.lens ? ctx.lens.anchorKey : null;
  const anchorKey = `${datum.seriesName}|${datum.date}`;
  ctx.lens = {
    // THE ODOMETER LATCH — see commitLensRender() below for the full license
    // note. True only when an ALREADY-OPEN Lens moves to a different datum
    // (a re-adoption); a first open is a plain appearance, not a re-adoption.
    readopt: prevKey != null && prevKey !== anchorKey,
    anchorKey,
    seriesName: datum.seriesName,
    date: datum.date,
    value: datum.value,
    color: datum.color,
    prov: datum.prov,
    capturedAt: datum.capturedAt,
    delta: extra.delta != null ? extra.delta : null,
    vsTypical: extra.vsTypical != null ? extra.vsTypical : (datum.record ? datum.record.vsUsual : null),
    record: datum.record || null,
    stepIndex: stepIndex >= 0 ? stepIndex : null,
    entryCount: entries.length || null,
    _entries: entries, // internal — consumed only by stepLens below
  };
}

export function closeLens(ctx) {
  ctx.lens = null;
}

// Arrow-step to the sibling datum at stepIndex + dir (-1 | +1). No-op past
// either end (never wraps — a sibling that doesn't exist stays where it is
// rather than jumping to the opposite end, which would read as a random
// tab-away).
export function stepLens(ctx, dir) {
  const lens = ctx && ctx.lens;
  if (!lens || !Array.isArray(lens._entries) || lens.stepIndex == null) return;
  const next = lens.stepIndex + dir;
  if (next < 0 || next >= lens._entries.length) return;
  const e = lens._entries[next];
  ctx.lens = {
    ...lens,
    // Every arrow-step IS a re-adoption by definition.
    readopt: true,
    anchorKey: `${e.seriesName}|${e.date}`,
    date: e.date,
    value: e.value,
    color: e.color,
    prov: e.prov,
    capturedAt: e.capturedAt,
    record: e.record || null,
    // A kernel record carries its own change and usual; a legacy hit keeps
    // whatever the open call passed.
    delta: e.record ? null : lens.delta,
    vsTypical: e.record ? e.record.vsUsual : lens.vsTypical,
    stepIndex: next,
  };
}

/**
 * commitLensRender(ctx) — re-render, then CONSUME the odometer latch.
 *
 * THE ODOMETER (Q29 → B + amendment, GROUND-TRUTH-DIGEST §2.8): "the odometer
 * is the ONE animated-numeral exception — a single named recipe, Lens value
 * re-adoption only, lint-allowlisted." Everything else in MOTION-SPEC §13.2
 * still holds: no count-up, no spring on values, no motion on a first mount or
 * a background tick.
 *
 * What ships is therefore deliberately NOT a counting odometer. The numeral
 * never displays an intermediate figure — a count-up would render values that
 * were never observed, which Principle "never fake/interpolate" forbids
 * outright. It ROLLS: the newly-adopted exact value travels a third of a line
 * into place while fading in, so the eye follows one object changing its
 * reading instead of a number teleporting. It resolves to `0s` in Calm and
 * Instant (Calm's row is "value immediate", matching `table.update`) and runs
 * only under Lively, where §4 licenses "approved confirmation … recipes".
 *
 * WHY A LATCH RATHER THAN A PLAIN FLAG: the Lens re-renders whenever anything
 * else in the app re-renders, including background data ticks. A sticky flag
 * would replay the roll on every one of those, which is precisely the
 * "no chart motion on … background tick" test in §20. Every mutation site
 * calls this helper, so the flag lives exactly one render long.
 *
 * `renderFn` is optional: action handlers get `ctx._render` (the scroll-
 * preserving reload-render) and pass nothing, while app.js's keyboard floor
 * passes its own plain `render` so this helper cannot silently change which
 * render path the Esc/arrow bindings have always used.
 */
export function commitLensRender(ctx, renderFn) {
  if (!ctx) return;
  const run = typeof renderFn === 'function' ? renderFn : ctx._render;
  if (typeof run === 'function') run();
  if (ctx.lens && ctx.lens.readopt) ctx.lens.readopt = false;
}

// Global registry actions — 'lens-close' is the one name every screen shares
// (the close button rendered by lensHtml above always fires this). 'lens-
// step' likewise: rendered nowhere yet as a button (arrow keys drive it via
// app.js's keydown floor — see that wiring), registered here so a future
// on-screen stepper control can dispatch it without any screen re-deriving
// the mechanics.
registerActions({
  // The generic chart-wrapper trigger — INTERACTION-SPEC §2 V1's "click →
  // the tip promotes to a pinned Lens." A chart wrapper opts in by carrying
  // `data-action="lens-open"` (optionally alongside a data-prov-map attr
  // built by buildProvMapAttr above); a click that lands on blank canvas
  // space (no `.chart-hit` ancestor under the real click target) is a no-op —
  // mirrors explore/handlers.js's own contract byte-for-byte so the two
  // mechanisms can never disagree about what counts as "landed on a datum."
  'lens-open': (target, ctx, eventType, event) => {
    if (eventType && eventType !== 'click') return;
    const hit = event && event.target && typeof event.target.closest === 'function'
      ? event.target.closest('.chart-hit')
      : null;
    if (!hit) return;
    openLensFromHit(ctx, hit, target);
    if (ctx.lens) commitLensRender(ctx);
  },
  'lens-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    closeLens(ctx);
    if (typeof ctx._render === 'function') ctx._render();
  },
  'lens-step': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const dir = target && target.dataset && target.dataset.dir === 'prev' ? -1 : 1;
    stepLens(ctx, dir);
    commitLensRender(ctx);
  },
});
