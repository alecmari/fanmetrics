// screens/release-detail/view.js — the Release detail screen, mockup-faithful.
//
// ARTIST-LEVEL release page (mockup: docs/redesign-reference/3.5-wireframe/views/
// releaseDetail.js). Pure HTML-string render — no DOM, no data fetching (the
// adapter shaped everything). Every color comes from theme.js vars via the
// shared 00-base.css primitives (.scard/.rel-mid/.hist-*/.chart-empty…),
// styles/20-release-detail.css and (since optimize-16 U2b, the 1.5 restyle —
// flat `.rdx-*` sub-blocks, no card shells, no `.dtable`) 22-music-release.css;
// this file emits class names + escaped text.
//
// Layout:
//   back-link → #/discography
//   .page-head .rel-head = cover tile (ui.cover initials) + title + meta + an
//                          "Import CSV" action (open-import — a GLOBAL action)
//   .scard-row           = summary cards. The "Total streams" card carries a REAL
//                          streams sparkline (Q25) synthesized from the captures
//                          series; the rest are sparkless (no per-metric history,
//                          never a fabricated wiggle).
//   .rel-mid             = "Streams over time by platform" lineChart with a chart
//                          toolbar — date-range pills (30d/90d/1y/All) + a
//                          clickable per-platform legend toggle — plus the honest
//                          "needs a second snapshot" empty state when
//                          chart.hasData is false; and the "Weekly history" card
//   .rel-table-card      = per-platform Total + "This week" delta + saves/
//                          playlists/shazams/purchases + source, with a TOTAL row
//   .rel-signals-section = "Signals by meaning" — vm.signals grouped into Reach/
//                          Intent & superfans/Editorial dependence .mean cards
//                          (renderSignalCards; OMITTED when vm.signals is empty)
//
// P6-Z note: this comment previously also listed `.sig-grid` (a flat per-
// platform card grid) and `.rel-audience-row` (a demographics + geo-countries
// row) as "CONTRACT 1-VIEW additions". Both were superseded — `.sig-grid` by
// the grouped `.mean`/`.meaning-grid` cards above (renderSignalCards was
// reorganized around MEANING groups, not a flat per-platform grid), and
// `.rel-audience-row`'s demographics/discovery cards were retired outright
// (see creative-render-escaping.test.js's "retired Discovery/Demographics
// section markup must never render" guards) — neither class had a live
// caller left in this file. The corresponding dead CSS (.sig-grid, .demo-*,
// .discovery-section, .citybar, .geo-head, .sec-head-simple, .geo-zoom-btn*)
// was deleted from 20-release-detail.css as part of the P6-Z zombie sweep.
//
// DECISIONS embodied here:
//   - The chart carries THREE controls, ported from the trends screen's proven
//     mechanics: (1) x-axis label thinning so ~75 weekly captures never overlap,
//     (2) a date-range pill filter (default All — the full growth curve, just
//     with thinned labels), and (3) a clickable legend that toggles individual
//     platform lines on/off. The adapter windows/thins/filters; the view renders
//     the baked controls (vm.ranges, vm.legend). (This supersedes the original
//     Q24 "no range control" decision — the user asked for the filter.)
//   - Per-platform "This week" deltas come from snapshot differencing in the read
//     model; "—" (delta-muted) when uncaptured. Never fabricated. The per-platform
//     TABLE shows lifetime totals and is NOT windowed by the chart range.
//   - Demographics and geo are ARTIST-LEVEL (account-scoped, never release-scoped)
//     but are surfaced here as context. No new ctx keys are introduced — these
//     sections are static (no controls) and the VM carries the pre-shaped data.
import { vtName } from '../../../core/view-transitions.js';
import { pageTitle } from '../../../components/page-anatomy.js';
import { canWriteOwnerData, ownerDataOnly } from '../../../state/collect-role.js';
import { escapeHtml, bidi, resolveArtworkUrl, getPlatformMeta, formatCompactNumber, formatFullNumber } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { coverSlot } from '../../../cover-slots.js';
import { icon } from '../../../icons.js';
import { sparkline, lineChart, hBarChart, niceAxis, disambiguateSeries } from '../../../components/charts.js';
// THE TRACE (components/chart-trace.js, GROUND-TRUTH-DIGEST §2.12) — the shared
// evidence layer. The dossier's "Streams over time by platform" chart is a FULL
// time-series view, so the Capture Cadence Rail is mandatory here and the Honest
// Gap hatch replaces the retired connect-across-gaps curve. Level/Movement/
// Evidence all come from this one kit so Music, Timeline and Explore state the
// same facts the same way.
import {
  captureCadenceRail,
  honestGapBands,
  deriveGapSpans,
  todayFrac,
  todayMarkerSvg,
  movementStatement,
  evidenceLine,
  spineAttrs,
} from '../../../components/chart-trace.js';
import { chartTable } from '../../../components/chart-table.js';
import { lensHtml } from '../../../components/lens.js';
import { cover } from '../../../components/ui.js';
import { platformDot, platformBrandGlyph, platformColor, platformPaintVar, platformPaintShape } from '../../../components/platform.js';
import { renderPromoPill } from '../../../adapters/attribution-adapter.js';
import { routeSkeleton } from '../../../components/skeleton.js';
import { chartIslandAttrs } from '../../../components/chart-island.js';
import { rovingGroupAttr } from '../../../core/roving-tabindex.js';
import { releaseDeepLinkHref } from '../../../core/drill-stack.js';
// B237 (POLISH ITER-1, L10 + RES-B RESIDUAL) — the shared stamp component
// (Today B102's own tool) and the right pane's source list, so the dossier's
// top-right stamp and the pane's facts can never name two different answers
// for "where did this come from".
import { sectionStamp } from '../../../components/stamp.js';
import { releaseSources } from '../right-pane.js';
// V5 (Unit 3): the shared flat-section grammar (components/section-grammar.js) —
// KICKOFF §4.5 / DESIGN-SYSTEM §7 "containment follows relationship": a section
// is a Hanken title + hairline, never a floating card. The dossier's own former
// pageHeader (back-link + duplicate chrome) is dropped here — the topbar+subbar
// now own the route title and the Catalog/Pitching/Release pills.
import { section } from '../../../components/section-grammar.js';
// W6-FIX W-12 (H-3): the dense per-platform/per-placement tables on this screen
// printed bare em-dashes with no reason attached. `absentInline(what, why)` is
// U-09's one inline-absence primitive — shared `.gap-mark` + the composed
// reason in the title — so each dash states which figure is missing and why.
import { absentInline } from '../../../components/absence.js';
// S9 U8 (§7): the "Geography" section — country choropleth + ranked table +
// SEE ALL expansion, sourced from vm.geo (adapters/release-geo-adapter.js).
import { renderReleaseGeoSection } from './geo-section.js';
// optimize-16 U22: Discovery (song-page data the captures already receive).
import { renderReleaseDiscoverySection, lifetimeHeaderLine, memberStatLine } from './discovery-section.js';

// Canonical `.delta`/`.delta-muted` cell for the per-platform "This week" column
// and the TOTAL row. Text is preformatted+signed by the adapter; "—"/empty →
// the muted placeholder. `tone` 'neg' paints red, anything else green. §3.8: an
// optional `title` (the anomaly-guard "Recount correction in latest sync"
// explanation) is attached to the muted dash so a suppressed delta is honestly
// explained on hover.
// V5: `title` carries the real anchor/interval label the adapter already
// computes (weeklyDeltaGuard's weekTitle — e.g. "vs Jun 2", or the anomaly
// explanation on a suppressed delta). Chart doctrine's 4-part movement
// statement wants exact value + signed absolute + signed % + interval; this
// dense table only has room for exact value (the Total streams column) +
// signed absolute (this cell) — no per-platform % is computed anywhere in the
// adapter (only the summary KPI cards carry deltaPct), so a % figure here
// would be fabricated. The interval WAS already being passed in but silently
// dropped on a real (non-muted) delta — now it's surfaced honestly on both
// branches, via a title attribute (the dense grid has no spare column for it
// inline). OPEN-QUESTION: a per-platform % delta would need a read-model
// change — out of scope for this UI-only run (release/adapter.js's data
// contract is frozen for this task).
function deltaCell(text, tone, title) {
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  if (!text || text === '—') {
    // W6-FIX W-12: the dash always carries its reason. When the caller passed
    // a week/anomaly explanation it IS the reason; otherwise the generic cause
    // (no prior capture inside the window to difference against) is stated
    // rather than left blank, so no bare `—` ships from this cell.
    //
    // NOT routed through `absentInline()` here, deliberately: the shared
    // primitive nests its own `.gap-mark` span, and the exact bytes
    // `class="delta-muted" title="…">—` are pinned by a frozen test
    // (release-detail-fidelity.test.js:426, the suppressed-week/recount case).
    // tests/ is frozen until U-91, so this cell adopts the REASON but not the
    // shared class; W4 can finish the swap once the pin is transcribed.
    const why = title || 'Weekly movement — no prior capture inside the window to compare against';
    return `<span class="delta-muted" title="${escapeHtml(why)}">—</span>`;
  }
  return `<span class="delta ${tone === 'neg' ? 'neg' : 'pos'}"${titleAttr}>${escapeHtml(text)}</span>`;
}

// Numeric/source cell. The adapter preformats values (commas, "—" when
// uncaptured). Render the "—" placeholder as a consistent muted, normal-weight
// dash so it reads as "no data" and never inherits the TOTAL row's bold weight;
// real values are escaped as-is.
function numCell(text, what) {
  const s = text == null ? '' : String(text);
  // W6-FIX W-12: an empty numeric/source cell states what it is missing and
  // why, instead of a bare dash the reader has to interpret.
  return (s === '' || s === '—')
    ? `<span class="cell-empty">${absentInline(what || 'This figure', 'no capture for this service on this release')}</span>`
    : escapeHtml(s);
}

// optimize-16 U2b (1.5 restyle): the dossier's legacy `card card-pad-lg` +
// `.card-title`/`.card-desc` shells are retired. Every sub-panel is now a FLAT
// sub-block inside its section() body — a Hanken object title (h3) + an
// optional one-line description, separated from its sibling by a hairline,
// with no card surface of its own (section grammar: "containment follows
// relationship — grouping is space + a hairline, not a box"). `titleHtml` is
// passed PRE-ESCAPED (a caller may compose it from escaped parts); `desc` is
// escaped here. `cls` keeps each block's identity class (trend-card,
// hist-card, rel-table-card, …) so behavior-bearing CSS (the trend card's
// data-mode scale toggle, the history expander) and existing pins still bind.
// Styled in 22-music-release.css (`.rdx-*`).
function subBlock({ cls = '', titleHtml = '', desc = '', attrs = '', body = '' }) {
  const head = titleHtml
    ? `<div class="rdx-sub-head"><h3 class="rdx-sub-title">${titleHtml}</h3>${desc ? `<p class="rdx-sub-desc">${escapeHtml(desc)}</p>` : ''}</div>`
    : '';
  return `
    <div class="rdx-sub${cls ? ` ${cls}` : ''}"${attrs}>
      ${head}
      ${body}
    </div>`;
}

// Honest empty state — no release resolved (missing/removed id, or no active
// artist). Keeps the back-link so the user is never stranded.
// S5-M4 (the Music swap): this view now renders exclusively as Music's Release
// pill body — the former "Back to discography" route link is a render-only
// 'music-section-set' pill switch (data-value="catalog") instead of a full
// route navigation, since Catalog is a sibling pill on the SAME screen now,
// not a separate route to redirect to.
function renderEmpty() {
  // V5: the standalone "Catalog" back-link is dropped — the topbar subbar's
  // Catalog pill already provides that navigation (same 'music-section-set'
  // action), so a duplicate link above an honest empty state was redundant
  // chrome, not a genuine escape hatch.
  // optimize-16 U2b: the retired `.card-title`/`.card-sub` shell (the STILL
  // OPEN U-91 item) is now the section grammar's guided-empty block (`.sg-
  // guided*`, 07-section-grammar.css) — Hanken, zero Fraunces. Written inline
  // rather than via guidedEmpty() because the CTA needs `data-value`, which
  // that helper does not carry. W6-FIX N-1's copy (the indistinguishability
  // is STATED, no cause implied) is kept, shortened to one plain line.
  // 1.9 Plan D Releases, Task 8 (digest 5 row 42): the live region holds the
  // words only; the button is its own stop after it, outside the region.
  return `
    <div class="page rel-dossier">
      <div class="sg-guided rdx-empty">
        <div role="status">
          <p class="sg-guided-title">Release not found</p>
          <p class="sg-guided-body">No release with this id is on the record. It was either never indexed or has since been removed, and this screen can't tell which.</p>
        </div>
        <button type="button" class="btn primary sg-guided-cta" data-action="music-section-set" data-value="catalog">Back to catalog</button>
      </div>
    </div>`;
}

// Summary cards. The "Total streams" card carries a real sparkline (vm spark[]
// from the captures series); other cards have an empty spark[] and render a
// spacer so the row heights stay aligned. The optional `info` icon mirrors the
// mockup's per-card info affordance.
//
// §2 (hide-unavailable): cards whose value is absent (adapter `isEmpty:true` —
// null saves/playlist-adds/shazams) are dropped so the row never shows an em-dash
// KPI. When ONLY "Total streams" survives, it's promoted to a wide hero card
// (.scard-hero) spanning the row (value + delta + spark) instead of a lonely
// quarter-width card next to three gaps.
function _renderScard(c, hero, trace) {
  const hasSpark = Array.isArray(c.spark) && c.spark.length >= 2;
  // The hero card has more horizontal room, so its spark renders wider.
  const sparkW = hero ? 460 : 230;
  // FW pixel-gate defect D2: a hero-promoted "Total streams" card is a FULL
  // time-series view (a multi-year trace across the whole row), so it wears the
  // whole Trace — axis + date labels + Honest Gap hatch + Capture Cadence Rail —
  // instead of a bare stroke. Falls back to the plain spark when the trace has
  // nothing honest to draw.
  const heroTrace = hero ? renderHeroTrace(trace, c.label) : '';
  // FW-REMEDIATION (2026-07-24, pixel gate): `fill: true` dropped. It emitted a
  // 30%→transparent vertical gradient under the trace with no legend and no
  // data-scale meaning — §2.7 allows gradients only for actual artwork, a
  // continuous data scale WITH a visible legend, or a functional scroll-edge
  // mask, and UNIFORM-DESIGN-GATE §6.3/§12 name "chart ornament" and
  // "decorative gradient fill" explicitly. The gate photographed this one as
  // the release drill's hero wash. The stroke carries Level on its own.
  // A QUARTER-WIDTH card is a card, not a time-series view: DIGEST §2.12 makes
  // the rail "on-demand on cards", so no rail here. What is NOT optional at any
  // size is refusing to draw a line across a span nothing was captured in — so
  // the compact spark takes the Honest Gap treatment (breakOnGaps lifts the pen,
  // the hatch names the absence) whenever the trace found real gaps.
  const compactGaps = (!hero && trace && Array.isArray(trace.gaps)) ? trace.gaps : [];
  const compactPoints = (!hero && trace && Array.isArray(trace.totals) && trace.totals.length === c.spark?.length)
    ? trace.totals
    : c.spark;
  const sparkBlock = hasSpark
    ? `<div class="scard-spark">${sparkline(compactPoints, {
      color: 'var(--accent)',
      w: sparkW,
      h: 34,
      sw: 1.6,
      name: c.label,
      ...(compactGaps.length ? { breakOnGaps: true, gaps: compactGaps } : {}),
    })}</div>`
    : '<div class="scard-spark-empty"></div>';
  const deltaBlock = c.delta
    ? `<div class="delta ${c.deltaTone === 'neg' ? 'neg' : 'pos'} scard-delta">${escapeHtml(c.delta)}</div>`
    : '<div class="scard-delta-empty"></div>';
  return `
      <div class="scard${hero ? ' scard-hero' : ''}">
        <div class="scard-label">${escapeHtml(c.label)}</div>
        <div class="scard-value">${escapeHtml(c.value)}</div>
        ${deltaBlock}
        ${heroTrace || sparkBlock}
      </div>`;
}

// `trace` is buildTrace() over vm.sparkChart (the FULL pre-window history) — the
// evidence behind the Total-streams card's own series. Only that card carries a
// spark, so only that card is handed the trace.
function renderSummary(summary, trace) {
  // Drop hideable (value-absent) cards. A card with no isEmpty flag (older/hand-
  // built VMs) is kept — only an explicit isEmpty:true is filtered.
  const visible = (summary || []).filter((c) => c.isEmpty !== true);
  if (!visible.length) return '';
  // When only the Total-streams card remains, promote it to a wide hero.
  const heroOnly = visible.length === 1
    && String(visible[0].label || '').trim().toLowerCase() === 'total streams';
  const isStreams = (c) => String(c.label || '').trim().toLowerCase() === 'total streams';
  return visible.map((c) => _renderScard(c, heroOnly, isStreams(c) ? trace : null)).join('');
}

// Date-range pills above the chart. Each pill fires
// data-action="release-detail-set-range" (fully wired — see handlers.js). The
// active pill is flagged by the adapter (vm.ranges[].active) so the view stays
// string-only and no new ctx key is needed. Empty until the adapter supplies
// ranges (older VMs) — render nothing rather than dead pills.
function renderRangePills(ranges) {
  if (!Array.isArray(ranges) || !ranges.length) return '';
  const pills = ranges.map((r) => `
    <button class="rail-pill${r.active ? ' active' : ''}" data-action="release-detail-set-range" data-range="${escapeHtml(String(r.value))}" aria-pressed="${r.active ? 'true' : 'false'}">${escapeHtml(r.label)}</button>`).join('');
  return `<div class="rel-chart-ranges">${pills}</div>`;
}

// Clickable legend: each item is a show/hide TOGGLE for its platform's line (the
// per-platform filter ask). Mirrors the trends legend — a button per platform
// carrying data-action="release-detail-toggle-platform" + data-platform; hidden
// platforms get the .legend-off dim/strike treatment. The legend lists EVERY
// platform (visible + hidden) so a toggled-off line can always be brought back.
// PX-agency-21 / PX-empty-27 — the legend swatch used to be
// `platformDot(l.platformKey, 10)`: a plain solid dot painted from the IDENTITY
// channel. Two consequences, both confirmed in pixels:
//   1. It disagreed with the plot's colour (the plot now paints from the PAINT
//      channel — see trendSeries), so the legend was not a key to the chart.
//   2. When `disambiguateSeries` separated two same-hue series by DASHING one of
//      them, the legend expressed nothing of that: at 3x both Apple Music and
//      YouTube were plain solid circles while the plot drew one solid and one
//      dash-dotted, so the mapping from legend to line was unrecoverable.
//
// `swatchFor` paints from the same paint var the plot uses, carries the SAME dash
// state (computed by running the shared resolver over the same series list, not
// guessed), and takes the platform's canonical mark shape so the swatch is not
// colour-only — GROUND-TRUTH-DIGEST §2.12 bans colour-only distinctions, and that
// applies to the legend side of the encoding too.
function swatchFor(platformKey, dashed) {
  const color = platformPaintVar(platformKey, platformColor(platformKey));
  const shape = platformPaintShape(platformKey);
  const radius = shape === 'square' ? '1px' : shape === 'diamond' ? '1px' : '50%';
  const rotate = shape === 'diamond' ? 'transform:rotate(45deg);' : '';
  // A dashed line reads as a striped swatch — the same encoding the shared
  // chart-core legend() uses for `item.dash === true`, so the two legends in the
  // app express "this line is dashed" identically.
  const bg = dashed
    ? `repeating-linear-gradient(90deg, ${color} 0 3px, transparent 3px 5px)`
    : color;
  return `<span class="chart-legend-sw" aria-hidden="true" style="width:10px;height:10px;display:inline-block;flex-shrink:0;border-radius:${radius};${rotate}background:${bg}"></span>`;
}

// `dashedKeys` — the set of platform keys the chart resolver dashed for this
// render. Derived, never assumed: the same `disambiguateSeries` call the plot
// makes, over the same series array.
function dashedPlatformKeys(chart, scale) {
  if (!chart) return new Set();
  const built = trendSeries(chart, scale);
  const resolved = disambiguateSeries(built);
  const out = new Set();
  resolved.forEach((sr) => { if (sr && sr._dash === true && sr.platform) out.add(sr.platform); });
  return out;
}

function renderLegend(legend, mode, dashedKeys = new Set()) {
  if (!Array.isArray(legend) || !legend.length) return '';
  const items = legend.map((l) => {
    // In indexed mode, annotate platforms that were excluded because their
    // baseline is below IDX_BASELINE_FLOOR (too few streams to index).
    const idxNote = (mode === 'indexed' && l.idxExcluded)
      ? ` <span class="legend-idx-excl" title="Baseline too small for indexed mode — shown in absolute mode only">*</span>`
      : '';
    return `
    <button class="legend-item legend-toggle${l.hidden ? ' legend-off' : ''}${(mode === 'indexed' && l.idxExcluded) ? ' legend-idx-excl-item' : ''}" data-action="release-detail-toggle-platform" data-platform="${escapeHtml(l.platformKey)}" aria-pressed="${l.hidden ? 'false' : 'true'}" title="${escapeHtml(l.name)}${mode === 'indexed' && l.idxExcluded ? ' (not shown in indexed mode — baseline too small)' : ''}">${swatchFor(l.platformKey, dashedKeys.has(l.platformKey))} ${escapeHtml(l.name)}${idxNote}</button>`;
  }).join('');
  return `<div class="chart-legend">${items}</div>`;
}

// ── Trend chart (B-05 port to the lineChart() primitive) ──────────────────────
// The streams-over-time chart was a fully hand-rolled SVG (own geometry, no
// .chart-hit targets, so the shared tooltip never fired — AUDIT B-05). It now
// renders through the canonical lineChart() primitive, which gives us hit-target
// tooltips, the §8 line/grid/axis treatment, and any future chart-engine fixes
// for free.
//
// The absolute/indexed toggle is preserved as a pure CSS opacity swap (no
// re-render): we render BOTH chart groups inside ONE shared <svg> — <g class="abs">
// (absolute) and <g class="idx"> (indexed), plus <g class="ov-layer"> for the
// activity overlay markers. The trend card's data-mode shows exactly one group via
// CSS. The per-platform hide is already applied upstream (the adapter drops hidden
// series before they reach the view).
//
// Color policy (§2.6 #1 / §8.5): platform series use platformColor(platformKey)
// — a Spotify line is Spotify green — not the legacy oklch(hue) wash.

// Strip the outer <svg ...>...</svg> wrapper from a lineChart() return value,
// leaving only the inner SVG content ready to be wrapped in a <g>.
function _svgInner(svgStr) {
  // lineChart may return a chart-empty div when there's no data — pass through.
  if (!svgStr || !svgStr.startsWith('<svg')) return svgStr || '';
  return svgStr.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
}

// Compact axis tick formatter (K/M) for the absolute stream scale (§8.1).
function trendYFmt(v) {
  if (v === 0) return '0';
  return formatCompactNumber(v);
}

// Overlay markers → lineChart milestones ([{ frac, label }]). The adapter's
// overlay items carry { type, label, xFrac }; we map xFrac→frac and clamp.
function overlayMilestones(overlay) {
  if (!Array.isArray(overlay)) return [];
  return overlay
    .map((m) => {
      const frac = Math.max(0, Math.min(1, Number(m.xFrac)));
      if (!Number.isFinite(frac)) return null;
      return { frac, label: m.label != null ? String(m.label) : '' };
    })
    .filter(Boolean);
}

// Build the lineChart series array for a given scale. `scale` selects the raw
// absolute points or the adapter-baked rebased idxPoints. Each platform line is
// brand-colored (§8.5). Hidden series (s.hidden === true) are SKIPPED so the
// chart only draws visible lines — platform toggle is a view-layer concern that
// no longer requires an adapter reload.
function trendSeries(chart, scale) {
  const series = Array.isArray(chart.series) ? chart.series : [];
  return series
    .filter((s) => !s.hidden)
    .map((s) => ({
      platform: s.platformKey,
      name: s.name || getPlatformMeta(s.platformKey).name,
      // PX-agency-22 — this was `platformColor(s.platformKey)`, the IDENTITY
      // channel (`platformBrandHex('apple')` = #FC3C44, red). Two charts on the
      // same route therefore painted the same platform two different colours:
      // Source mix (catalog/view.js, via `pfColorVar`) drew Apple Music from the
      // PAINT token `--pf-apple: oklch(0.52 0.115 325)`, a magenta/purple, while
      // this chart two scrolls below drew it red. components/platform.js already
      // states the rule the app was not following — identity chips/glyphs use the
      // brand hex, CHART SERIES use the paint channel, "carrying a dash + mark
      // shape so color is never the only signal". This is that rule applied.
      //
      // Second defect it closes (PX-agency-21 / PX-empty-27): in the identity
      // channel Apple #FC3C44 and YouTube #FF0000 are two near-identical reds,
      // ΔE76 20.4, and colour could not separate them at all. In the paint table
      // they are 325° and ~29° apart, so the two series are distinguishable by
      // hue before any dash treatment is needed.
      //
      // Brand hex stays as the CSS fallback, so a platform with no `--pf-*` token
      // degrades to its brand colour rather than to nothing.
      color: platformPaintVar(s.platformKey, platformColor(s.platformKey)),
      points: scale === 'indexed'
        ? (Array.isArray(s.idxPoints) ? s.idxPoints : [])
        : (Array.isArray(s.points) ? s.points.map(Number) : []),
      sw: 2.4,
      // Forward-fill honesty: pass measured[] through to lineChart so it can mark
      // real captures with a visible ○. It's only index-aligned with the ABSOLUTE
      // points (the idxPoints are a rebased copy of the same captures, so the same
      // flags apply); a non-array → lineChart treats every point as real.
      measured: Array.isArray(s.measured) ? s.measured : undefined,
      // NO connectGaps. The pre-V5 "Fix #4" ruling set connectGaps:true here,
      // which drew ONE smooth monotone curve straight from real capture to real
      // capture — i.e. it interpolated across every day that was never measured.
      // GROUND-TRUTH-DIGEST §2.12 bans exactly that ("connecting across gaps",
      // "smooth curves through sparse snapshots"), and the digest supersedes the
      // pre-digest bug-pass ruling. Without the flag, chart-lines.js falls back
      // to its measured-aware honest path: a solid stroke between real captures
      // and a dashed, subordinate segment across carried-forward days — never a
      // line the data did not earn. The Honest Gap hatch (renderTraceLayer
      // below) states WHY each unmeasured span is empty.
    }));
}

// Inner SVG content for the given scale (absolute | indexed), ready to be
// wrapped in a <g> group. Milestones are passed separately to the outer SVG
// as a dedicated <g class="ov-layer"> so the overlay can be toggled
// independently of the chart groups.
function renderTrendChartInner(chart, scale) {
  const isIdx = scale === 'indexed';
  const ariaLabel = isIdx
    ? 'Streams over time by platform, indexed to 100 at start'
    : 'Streams over time by platform';
  const svg = lineChart({
    series: trendSeries(chart, scale),
    xLabels: Array.isArray(chart.xLabels) ? chart.xLabels : [],
    // W-INT-2 (G1): pointLabels is the FULL index-aligned date array
    // (chart.dates — distinct from chart.xLabels, which is thinned to ~7
    // display ticks) so every .chart-hit's data-cl carries its real capture
    // date, not just the handful of dates shown on the axis.
    pointLabels: Array.isArray(chart.dates) ? chart.dates : [],
    yMin: 0,
    yMax: isIdx ? chart.idxYMax : chart.yMax,
    yTicks: isIdx ? (chart.idxYTicks || []) : (chart.yTicks || []),
    yFmt: isIdx ? ((v) => String(Math.round(v))) : trendYFmt,
    width: 760,
    height: 300,
    padL: 56,
    padT: 28,
    dots: false,
    milestones: [], // milestones live in the shared ov-layer group instead
    ariaLabel,
    inspectable: true, // W-INT-6: this inner SVG always renders inside .trend-charts,
                        // which carries data-action="lens-open" (see renderChart below)
  });
  return _svgInner(svg);
}

// Build the overlay milestone SVG elements for the shared <g class="ov-layer">.
// Uses the same coordinate geometry as lineChart (padL=56, width=760, padR=24,
// padT=28, height=300) so the dashed lines align with both chart groups.
function renderOverlayLayer(milestones) {
  if (!milestones || !milestones.length) return '';
  const padL = 56, padR = 24, padT = 28, height = 300, width = 760;
  const plotW = width - padL - padR;
  const plotH = height - padT - 38; // padB=38 matches lineChart default
  let html = '';
  for (const m of milestones) {
    const frac = Math.max(0, Math.min(1, Number(m.frac)));
    if (!Number.isFinite(frac)) continue;
    const x = (padL + frac * plotW).toFixed(1);
    html += `<line x1="${x}" y1="${padT}" x2="${x}" y2="${(padT + plotH).toFixed(1)}" stroke="var(--rule-strong)" stroke-width="1" stroke-dasharray="2 4" class="chart-milestone"/>`;
    if (m.label) {
      html += `<text x="${x}" y="${(padT - 8).toFixed(1)}" text-anchor="middle" class="chart-ax chart-milestone-label">${escapeHtml(String(m.label))}</text>`;
    }
  }
  return html ? `<g class="ov-layer">${html}</g>` : '';
}

// ── THE TRACE: Level / Movement / Evidence for the streams chart ──────────────
// The dossier's chart geometry, in ONE place. renderTrendChartInner passes these
// to lineChart(), renderOverlayLayer/renderTraceLayer re-derive the same plot box
// for the shared groups, and the Capture Cadence Rail is handed the same
// width/padL/padR so its ticks land on the chart's own x — the ONE SPINE rule.
const TREND_GEO = { width: 760, height: 300, padL: 56, padR: 24, padT: 28, padB: 38 };

function _dateMs(v) {
  if (!v) return null;
  const s = String(v);
  const d = new Date(s.length <= 10 ? `${s}T00:00:00Z` : s);
  const t = d.getTime();
  return Number.isFinite(t) ? t : null;
}

function _dayLabel(v) {
  const t = _dateMs(v);
  if (t == null) return '';
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// Median whole-day interval between consecutive real captures. A DERIVED FACT
// (not a poll-schedule guess): it is only stated when there are ≥3 real captures
// to measure it from, and it is labelled "median" so it never reads as a
// guaranteed cadence. null → the rail/evidence line simply omits the phrase.
function _medianCaptureGapDays(times) {
  if (!Array.isArray(times) || times.length < 3) return null;
  const gaps = [];
  for (let i = 1; i < times.length; i += 1) {
    const d = (times[i] - times[i - 1]) / 86400000;
    if (Number.isFinite(d) && d > 0) gaps.push(d);
  }
  if (gaps.length < 2) return null;
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  const med = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
  const rounded = Math.round(med);
  return rounded >= 1 ? rounded : null;
}

/**
 * buildTrace(chart) → the Level/Movement/Evidence model for the trend chart, or
 * null when the chart has nothing to evidence.
 *
 * EVERY field is read off the series the chart actually plots — nothing is
 * synthesized (chart-trace.js's hard rule for the cadence rail). A "real
 * capture" at index i means at least one VISIBLE platform reports
 * measured[i] === true; when a series carries no measured[] at all we cannot
 * distinguish carried-forward from freshly read, so every present point counts
 * as real and the expected-vs-actual claim is dropped rather than guessed.
 *
 * x-fractions are index-based (i / (n-1)) because lineChart() positions these
 * series the same way (no xFracs are passed), so the hatch, the today marker and
 * the rail's ticks land exactly on the plotted points.
 */
function buildTrace(chart) {
  if (!chart || !chart.hasData) return null;
  const visible = (Array.isArray(chart.series) ? chart.series : [])
    .filter((s) => !s.hidden && Array.isArray(s.points) && s.points.length >= 2);
  if (!visible.length) return null;
  const n = visible.reduce((m, s) => Math.max(m, s.points.length), 0);
  if (n < 2) return null;

  const dates = Array.isArray(chart.dates) ? chart.dates : [];
  const datesAligned = dates.length === n;
  const times = datesAligned ? dates.map(_dateMs) : [];
  const timesOk = datesAligned && times.every((t) => t != null);

  // knowsMeasured: does ANY visible series report the real/carried split?
  const knowsMeasured = visible.some(
    (s) => Array.isArray(s.measured) && s.measured.length === s.points.length,
  );

  const real = new Array(n).fill(false);     // a genuine capture landed here
  const present = new Array(n).fill(false);  // some platform has a value here
  const totals = new Array(n).fill(null);    // summed level across visible platforms
  for (const s of visible) {
    const meas = (Array.isArray(s.measured) && s.measured.length === s.points.length)
      ? s.measured
      : null;
    for (let i = 0; i < s.points.length; i += 1) {
      if (s.points[i] == null) continue;
      const v = Number(s.points[i]);
      if (!Number.isFinite(v)) continue;
      present[i] = true;
      totals[i] = (totals[i] == null ? 0 : totals[i]) + v;
      if (meas ? meas[i] === true : true) real[i] = true;
    }
  }

  const realIdx = [];
  for (let i = 0; i < n; i += 1) if (real[i]) realIdx.push(i);

  // Honest Gap spans: a run of positions with no real capture, anchored on the
  // surrounding REAL observations. The reason distinguishes "the platform was
  // never read that day" from "a value exists but it was carried forward".
  const reasons = new Array(n);
  for (let i = 0; i < n; i += 1) reasons[i] = present[i] ? 'no new capture' : 'no capture';
  const gaps = deriveGapSpans({ points: totals, measured: real, reasons, reason: 'no capture' });

  // ONE SPINE today marker, mapped into the chart's INDEX space (the plotted
  // positions are index-spaced, so a raw time fraction would drift on an
  // irregular capture cadence). todayFrac() returns null outside the window, so
  // a historical range never grows a fake "today" line at its edge.
  let today = null;
  if (timesOk) {
    // The window ends at the END of the last plotted DAY, not at its midnight
    // timestamp: these positions are calendar days, so "today" is inside the
    // window whenever the newest plotted day IS today. Without this the marker
    // could never render at all (Date.now() is always past the last midnight),
    // which would make the ONE SPINE marker permanently dead rather than
    // honestly omitted.
    const inWindow = todayFrac(times[0], times[n - 1] + 86399999);
    if (inWindow != null) {
      const now = Date.now();
      let i = 0;
      while (i + 1 < n && times[i + 1] <= now) i += 1;
      let frac;
      if (i + 1 >= n) {
        frac = 1;
      } else {
        const span = times[i + 1] - times[i];
        const t = span > 0 ? Math.max(0, Math.min(1, (now - times[i]) / span)) : 0;
        frac = (i + t) / (n - 1);
      }
      today = { frac, label: 'Today' };
    }
  }

  const captures = realIdx.map((i) => ({
    frac: i / (n - 1),
    state: 'observed',
    label: datesAligned && dates[i] ? _dayLabel(dates[i]) : '',
  }));

  const cadenceDays = timesOk ? _medianCaptureGapDays(realIdx.map((i) => times[i])) : null;
  const cadenceLabel = cadenceDays
    ? `median ${cadenceDays} ${cadenceDays === 1 ? 'day' : 'days'} between captures`
    : '';

  // Movement: first real capture → last real capture, both endpoints REAL. When
  // there is only one real capture there is no comparable earlier reading, and
  // movementStatement() states that refusal instead of inventing a baseline.
  let movement = null;
  if (realIdx.length) {
    const b = realIdx[realIdx.length - 1];
    const a = realIdx[0];
    const hasSpan = realIdx.length >= 2 && timesOk && totals[a] != null && totals[b] != null;
    movement = {
      value: totals[b],
      unit: 'streams',
      previous: hasSpan ? totals[a] : null,
      fromLabel: hasSpan ? _dayLabel(dates[a]) : '',
      toLabel: hasSpan ? _dayLabel(dates[b]) : '',
      elapsedDays: hasSpan ? Math.round((times[b] - times[a]) / 86400000) : null,
      capturesActual: realIdx.length,
      capturesExpected: knowsMeasured ? n : null,
      noCompareLabel: 'no comparable earlier capture',
    };
  }

  return {
    n,
    gaps,
    today,
    captures,
    capturesActual: realIdx.length,
    capturesExpected: knowsMeasured ? n : null,
    cadenceLabel,
    lastCaptureLabel: (realIdx.length && datesAligned)
      ? _dayLabel(dates[realIdx[realIdx.length - 1]])
      : '',
    sources: visible.map((s) => String(s.name || getPlatformMeta(s.platformKey).name)),
    movement,
    // The plotted LEVEL itself: the cross-platform total at each axis position,
    // null where no visible platform reported anything. Exposed (additively) so
    // a caller can draw the very series this evidence describes without
    // re-deriving it — the hero Total-streams trace is the first such caller,
    // and re-summing it there is how the two would silently drift apart.
    totals,
    // Index-aligned ISO capture days, or [] when the caller's dates array did
    // not line up with the series (in which case no date label is honest).
    dates: datesAligned ? dates.slice(0, n) : [],
    timesOk,
  };
}

// ── THE TRACE on the Total-streams hero card (FW pixel-gate defect D2) ────────
//
// The hero card's series IS a full time-series view — the gate photographed a
// 12-year, 1.9M-stream trace drawn as a bare 460px stroke with no y-axis, no
// x-axis, no date labels, no gap hatch and no Capture Cadence Rail, beside a
// live "Synced 4d ago". DIGEST §2.12 makes the rail mandatory exactly there.
//
// Everything below is read off `trace` — which is buildTrace() over the FULL
// pre-window series (vm.sparkChart), i.e. the same evidence math the big
// "Streams over time" chart already uses. Nothing is synthesized: the ticks are
// the capture days the read model returned, the hatch spans the runs it did
// NOT return, and the axis labels name the day at each plotted position.
const HERO_GEO = { width: 760, height: 168, padL: 66, padR: 20, padT: 16, padB: 30 };

// ~5 x labels at their true PLOTTED positions. The hero series is index-spaced
// (no xFracs are passed to lineChart), so a label's frac is its index frac —
// which is why the date it prints is the date of the capture actually sitting
// at that x, never an interpolated calendar date the series never observed.
function _heroAxisLabels(dates) {
  const n = Array.isArray(dates) ? dates.length : 0;
  if (n < 2) return { xLabels: [], xLabelFracs: [] };
  const count = Math.min(5, n);
  const xLabels = [];
  const xLabelFracs = [];
  for (let k = 0; k < count; k += 1) {
    const frac = count === 1 ? 0 : k / (count - 1);
    const idx = Math.round(frac * (n - 1));
    const label = _dayLabel(dates[idx]);
    if (!label) continue;
    xLabels.push(label);
    xLabelFracs.push(idx / (n - 1));
  }
  return { xLabels, xLabelFracs };
}

/**
 * renderHeroTrace(trace, label) → the instrumented Total-streams trace, or ''.
 *
 * Returns '' when there is nothing honest to draw — the caller then falls back
 * to the plain spark, exactly as before, rather than showing an axis over
 * nothing.
 */
function renderHeroTrace(trace, label) {
  if (!trace || !Array.isArray(trace.totals)) return '';
  const totals = trace.totals;
  const observed = totals.filter((v) => v != null && Number.isFinite(Number(v)));
  if (observed.length < 2) return '';

  const { width, height, padL, padR, padT, padB } = HERO_GEO;
  const axis = niceAxis(Math.max(...observed), 4);
  const { xLabels, xLabelFracs } = _heroAxisLabels(trace.dates);

  // dots:false selects lineChart's DENSITY-CAPPED marker family over the
  // per-point provenance-dot family (the option is a choice between two mark
  // sets, not an off switch — see chart-lines.js's `if (dots && n <= 24)` pair).
  // That is the right one here: at ~35 captures the uncapped family beads the
  // whole line, and the rail beneath already carries one tick per real capture
  // on the same x. Same call shape the big "Streams over time" chart uses.
  const plot = lineChart({
    series: [{ name: String(label || 'Total streams'), color: 'var(--accent)', points: totals }],
    yMax: axis.yMax,
    yTicks: axis.yTicks,
    yFmt: (v) => formatCompactNumber(v),
    xLabels,
    xLabelFracs,
    width,
    height,
    padL,
    padR,
    padT,
    padB,
    dots: false,
    gaps: trace.gaps,
    today: trace.today,
    ariaLabel: `${label || 'Total streams'} over time`,
    emptyLabel: 'Not enough captures yet',
  });

  // Geometry-locked to the plot (same width/padL/padR), so a tick sits directly
  // under the day it captured.
  const rail = captureCadenceRail({
    captures: trace.captures,
    expected: trace.capturesExpected,
    gaps: trace.gaps,
    today: trace.today,
    width,
    padL,
    padR,
    cadenceLabel: trace.cadenceLabel,
    emptyLabel: 'No captures recorded for this release',
  });

  // The rail states counts; this states WHICH sources and WHEN the last capture
  // landed — deliberately non-overlapping facts (the same split Timeline uses).
  //
  // `note` earns its place: the dossier carries a SECOND rail further down, on
  // the "Streams over time" chart, and that one follows the range pills. At the
  // default All range the two agree exactly, which without this line reads as a
  // duplicated widget rather than two different scopes that happen to coincide.
  const evidence = evidenceLine({
    lastCaptureLabel: trace.lastCaptureLabel,
    sources: trace.sources,
    gapCount: Array.isArray(trace.gaps) ? trace.gaps.length : 0,
    note: 'full capture history',
  });

  return `<div class="scard-trace"${spineAttrs('release-total-streams')}>`
    + `${plot}${rail}${evidence}</div>`;
}

// The Honest Gap hatch + the labeled today marker, drawn ONCE into a shared
// group instead of once per scale group (same pattern as renderOverlayLayer):
// the absolute and indexed groups are two views of the SAME captures, so the
// evidence about what was and was not measured belongs to neither of them.
// Emitted FIRST inside the combined <svg> so the hatch sits behind the data it
// qualifies — the eye must read "nothing was measured here", never "the value
// was flat here".
function renderTraceLayer(trace) {
  if (!trace) return '';
  const { padL, padR, padT, padB, width, height } = TREND_GEO;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const bands = honestGapBands({
    gaps: trace.gaps,
    padL,
    plotW,
    padT,
    plotH,
    reasonY: padT + 12,
  });
  const marker = trace.today
    ? todayMarkerSvg({
      frac: trace.today.frac,
      padL,
      plotW,
      y1: padT,
      y2: padT + plotH,
      label: trace.today.label,
      labelY: Math.max(10, padT - 8),
    })
    : '';
  return (bands || marker) ? `<g class="trace-layer">${bands}${marker}</g>` : '';
}

// Absolute / Indexed segmented control + the optional activity-overlay toggle.
// The active mode + overlay state come from ctx.releaseDetail (per-screen UI),
// passed in as { mode, overlayOn, hasOverlay }. The overlay toggle is OMITTED
// when there are no overlay markers (no dead toggle on empty data).
function renderTrendControls({ mode, overlayOn, hasOverlay }) {
  const seg = `
    <div class="seg" role="group" aria-label="Trend scale">
      <button data-action="trend-mode" data-mode="absolute" class="${mode === 'indexed' ? '' : 'on'}" aria-pressed="${mode === 'indexed' ? 'false' : 'true'}">Absolute</button>
      <button data-action="trend-mode" data-mode="indexed" class="${mode === 'indexed' ? 'on' : ''}" aria-pressed="${mode === 'indexed' ? 'true' : 'false'}">Indexed (=100 at start)</button>
    </div>`;
  const overlayBtn = hasOverlay
    ? `<button class="ov-toggle${overlayOn ? ' on' : ''}" data-action="toggle-overlay" aria-pressed="${overlayOn ? 'true' : 'false'}"><span class="ov-sw">${overlayOn ? icon('check', { size: 10 }) : ''}</span>Activity overlay</button>`
    : '';
  return `<div class="trend-controls">${seg}${overlayBtn}</div>`;
}

// B-11: honest, cause-specific empty copy keyed to the adapter's chart.emptyReason
// (the canonical lineChart/emptyState reasons). Falls back to the never-scraped
// message for an unknown/legacy reason.
const TREND_EMPTY_COPY = {
  'no-history': 'No time series yet — a second snapshot is needed before a trend can be drawn.',
  'no-platforms': 'No platforms selected — toggle a platform back on in the legend below to see its line.',
  'narrow-window': 'This date range is too narrow to plot — widen the window above to see the trend.',
};

// "Streams over time by platform" chart card. Honest empty state when there
// isn't a second snapshot yet (chart.hasData === false) — never a faked flat
// line from a single capture; this also covers a narrow range window that leaves
// < 2 captures, or hiding every platform (the adapter sets hasData=false in all
// three cases and carries the cause in chart.emptyReason — B-11). The range pills
// + scale toggle render in BOTH states so the user can widen the window back out
// of an over-narrow selection. When hasData, renders two lineChart() SVGs (an
// absolute group + an indexed group) toggled by data-mode, plus the legend.
//
// THE TRACE (GROUND-TRUTH-DIGEST §2.12) is fully wired here now that the shared
// kit owns the primitives (components/chart-trace.js): the 4-part Movement
// statement sits above the plot, the Honest Gap hatch + labeled today marker
// render into the shared trace layer inside the SVG, and the Capture Cadence
// Rail + Evidence line sit below it — all three sharing ONE x-geometry
// (TREND_GEO) and one spine id. The former OPEN-QUESTION comment here (which
// claimed neither primitive existed and that the brief forbade adding them) is
// retired: both exist, both are mandatory on a full time-series view, and the
// textual substitutes it defended are now evidence, not stand-ins.
function renderChart(vm, ctx) {
  const chart = vm.chart;
  const ranges = renderRangePills(vm.ranges);
  const mode = (ctx && ctx.releaseDetail && ctx.releaseDetail.trendMode === 'indexed') ? 'indexed' : 'absolute';
  const overlayOn = !!(ctx && ctx.releaseDetail && ctx.releaseDetail.overlayOn);
  const overlay = Array.isArray(vm.overlay) ? vm.overlay : [];
  const hasOverlay = overlay.length > 0;
  const controls = renderTrendControls({ mode, overlayOn, hasOverlay });

  // BUILD 2: "Data through <date>" muted sub-line. Shown when latestDataDate is
  // known (the adapter derives it from the last windowed chart date). Honest — the
  // label is never fabricated; null → omitted.
  const dataThrough = vm.latestDataDate
    ? `<div class="chart-data-through">Data through ${escapeHtml(vm.latestDataDate)}</div>`
    : '';

  // BUILD 1: platform legend MOVED to the chart header (alongside range pills +
  // trend controls) so users can toggle platforms without scrolling to the bottom.
  // The legend renders in BOTH the chart and the empty state so hidden platforms
  // can always be re-enabled.
  // PX-agency-21: the legend's dash state comes from the plot's own resolver run
  // over the plot's own series, so the two can never disagree.
  const legendInHeader = renderLegend(vm.legend, mode, dashedPlatformKeys(chart, mode === 'indexed' ? 'indexed' : 'absolute'));

  const header = `
    <div class="rel-chart-head">
      <div class="rel-chart-head-top">
        <h3 class="rdx-sub-title">By platform</h3>
        ${dataThrough}
      </div>
      <div class="rel-chart-head-controls">
        <div class="trend-controls-wrap">${controls}${ranges}</div>
        ${legendInHeader}
      </div>
    </div>`;

  if (!chart || !chart.hasData) {
    // Legend still renders (now in the header) so platforms hidden into an empty
    // chart can be toggled back on (e.g. the user hid every line). Copy branches
    // on emptyReason so the message is true to the cause.
    const reason = chart && chart.emptyReason ? chart.emptyReason : 'no-history';
    const copy = TREND_EMPTY_COPY[reason] || TREND_EMPTY_COPY['no-history'];
    return `
      <div class="rdx-sub trend-card" data-mode="${mode}" data-overlay="${overlayOn && hasOverlay ? 'on' : ''}">
        ${header}
        <div class="chart-empty" data-empty-reason="${escapeHtml(reason)}">${escapeHtml(copy)}</div>
      </div>`;
  }

  // One shared <svg> with THREE groups: <g class="abs"> (absolute scale),
  // <g class="idx"> (indexed scale), and <g class="ov-layer"> (activity overlay
  // markers). The card's data-mode shows exactly one scale group via CSS; the
  // ov-layer is faded by data-overlay. Both chart groups carry .chart-hit targets
  // so the shared tooltip fires (B-05 win).
  const milestones = overlay.length ? overlayMilestones(overlay) : [];
  const absInner = renderTrendChartInner(chart, 'absolute');
  const idxInner = renderTrendChartInner(chart, 'indexed');
  const ovLayer = renderOverlayLayer(milestones);
  // THE TRACE: one model, three surfaces (Movement above, hatch + today marker
  // inside the SVG, cadence rail + Evidence below). Built once from the plotted
  // series so the three can never disagree about what was captured.
  const trace = buildTrace(chart);
  const traceLayer = renderTraceLayer(trace);
  // §10 / W-MOTION M5 (RENDER-ARCH-DECISION T-ISL-3, MOTION-SPEC D4): this is
  // the pilot chart-island. chart-anim.js's own key tracking still decides
  // .chart-draw vs .chart-settled on the freshly-rendered node (unchanged);
  // the data-island-* attributes ADDITIONALLY let this exact <svg> node
  // survive an unrelated re-render untouched (no re-parse, animation replay
  // impossible by construction — see components/chart-island.js).
  //
  // Draw-in itself stays gated behind the owner toggle
  // (profile.motion.chartDrawIn, default false — profile.js). OFF (the
  // shipped default) emits data-chart-anim="off", which chart-anim.js's
  // querySelector (`[data-chart-anim="draw"]`) never matches, so the chart
  // renders at full extent instantly — byte-identical to pre-M5 behavior
  // aside from the added data-island-* attributes (paint-inert on their own).
  const ckStr = vm.id ? `rel-trend-${vm.id}` : 'rel-trend';
  const drawInOn = !!(ctx && ctx.profile && ctx.profile.motion && ctx.profile.motion.chartDrawIn);
  const chartAnimAttr = drawInOn ? 'draw' : 'off';
  const combinedSvg = `<svg class="linechart trend-combined" viewBox="0 0 760 300" width="100%" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Streams over time by platform" data-chart-anim="${chartAnimAttr}" data-chart-key="${escapeHtml(ckStr)}" ${chartIslandAttrs(ckStr)}>` +
    traceLayer +
    `<g class="abs">${absInner}</g>` +
    `<g class="idx">${idxInner}</g>` +
    ovLayer +
    `</svg>`;

  // Forward-fill honesty footnote: shown only when the windowed chart actually has
  // carried-forward runs (chart.hasCarried, set by the adapter). Explains the
  // dashed segments + measured-only markers so a flat carried run reads as "no new
  // capture" rather than a real straight line. Static copy — no interpolation.
  // The copy was corrected when connectGaps was retired: the line no longer skips
  // unmeasured days with one smooth curve, it carries the last reading forward on
  // a dashed subordinate stroke under a hatched band.
  const carriedNote = chart.hasCarried
    ? `<p class="rel-chart-note"><span class="rel-chart-note-dot" aria-hidden="true"></span>Markers are real captures; dashed segments carry the last reading forward.</p>`
    : '';

  // MOVEMENT (the 4-part, inseparable statement) — exact level + signed absolute
  // change + signed % + the real interval, measured between the FIRST and LAST
  // real capture in the plotted window. movementStatement() refuses to state a
  // movement it cannot back with two real endpoints, so a single-capture window
  // prints the level and says so rather than inventing a baseline.
  const movementHtml = (trace && trace.movement) ? movementStatement(trace.movement) : '';

  // CAPTURE CADENCE RAIL — mandatory on a full time-series view. Same width/padL/
  // padR as the plot, so its ticks sit under the points they evidence. Ticks come
  // only from real captures; nothing is synthesized from dot density.
  const cadenceHtml = trace
    ? captureCadenceRail({
      captures: trace.captures,
      expected: trace.capturesExpected,
      gaps: trace.gaps,
      today: trace.today,
      width: TREND_GEO.width,
      padL: TREND_GEO.padL,
      padR: TREND_GEO.padR,
      cadenceLabel: trace.cadenceLabel,
      emptyLabel: 'No captures in this window',
    })
    : '';

  // EVIDENCE — provenance only: WHEN the newest reading landed and WHERE the
  // captures came from. The counts/cadence/gap facts are deliberately NOT
  // repeated here: the Movement statement above carries the expected-vs-actual
  // count (it is part of the canonical statement) and the rail states the
  // cadence picture. Reading the rendered page showed all three rows printing
  // the same "10 of 24 expected captures · median 1 day · 3 gaps" string, which
  // is noise, not evidence. No inspect button either: the ONE provenance door
  // for this chart is the Lens on .trend-charts below (data-action="lens-open").
  const evidenceHtml = trace
    ? evidenceLine({
      lastCaptureLabel: trace.lastCaptureLabel,
      sources: trace.sources,
    })
    : '';

  // W-INT-2 (G1): data-action="lens-open" lives on .trend-charts (already
  // position:relative), NOT on the <svg> itself — the chart-island machinery
  // (data-island-* on the <svg>, T-ISL-3) is untouched; a click still bubbles
  // through .chart-hit → the SVG → this wrapper regardless of whether the
  // island reused the old node or adopted a fresh one. No data-prov-map is
  // stamped: the release adapter's chart series carries no per-point
  // provenance/source today (only a LATEST-value source surfaces elsewhere,
  // vm.legend/vm.table) — an honest omission, same posture as Timeline's
  // overlay chart above.
  // ONE SPINE: the plot and the cadence rail are two members of the same spine,
  // so they live inside one data-chart-spine wrapper — chart-hover.js paints the
  // SAME crosshair x into both instead of running two independent cursors.
  return `
    <div class="rdx-sub trend-card" data-mode="${mode}" data-overlay="${overlayOn && hasOverlay ? 'on' : ''}">
      ${header}
      ${movementHtml}
      <div class="rel-trend-spine"${spineAttrs(ckStr)}>
        <div class="trend-charts" data-action="lens-open"${rovingGroupAttr()}>
          ${combinedSvg}
          ${lensHtml(ctx)}
        </div>
        ${cadenceHtml}
      </div>
      ${chartTable({
    series: trendSeries(chart, mode),
    xLabels: Array.isArray(chart.xLabels) ? chart.xLabels : [],
    pointLabels: Array.isArray(chart.dates) ? chart.dates : [],
    caption: mode === 'indexed'
      ? 'Streams by platform, indexed to 100 at the start of the window'
      : 'Streams by platform',
  })}
      ${evidenceHtml}
      ${carriedNote}
    </div>`;
}

// "Weekly history" card. Honest empty when there's no history yet.
//
// §3 layout: the visible rows are capped at 8 via an internal scroll body
// (max-height + overflow-y:auto + a sticky header — all CSS). When there are MORE
// than 8 weeks, a footer toggle ("All N weeks" / "Show fewer") flips the card's
// .hist-expanded class (removing the max-height) via the delegated action
// release-history-expand. The expanded state is ctx-threaded on
// ctx.releaseDetail.historyExpanded (set by the handler), so the card stays
// expanded across the shared re-render path.
const HISTORY_CAP = 8;

// History-specific range pills: same RANGE_OPTIONS shape as chart range but
// fires data-action="release-history-set-range" to keep history independently
// controllable. vm.historyRanges carries the active flag from the adapter.
function renderHistoryRangePills(historyRanges) {
  if (!Array.isArray(historyRanges) || !historyRanges.length) return '';
  const pills = historyRanges.map((r) => `
    <button class="rail-pill${r.active ? ' active' : ''}" data-action="release-history-set-range" data-range="${escapeHtml(String(r.value))}" aria-pressed="${r.active ? 'true' : 'false'}">${escapeHtml(r.label)}</button>`).join('');
  return `<div class="rel-chart-ranges">${pills}</div>`;
}

// Takes the full VM (not just vm.history) so the independent history range
// pills (vm.historyRanges) render inside the card.
function renderHistory(vm, ctx) {
  const rows = Array.isArray(vm.history) ? vm.history : [];
  const historyRangesHtml = renderHistoryRangePills(vm.historyRanges);

  if (!rows.length) {
    return subBlock({
      cls: 'hist-card',
      titleHtml: 'Weekly history',
      body: `${historyRangesHtml}<p class="rdx-note">No weekly history yet.</p>`,
    });
  }

  const expanded = !!(ctx && ctx.releaseDetail && ctx.releaseDetail.historyExpanded);
  const overCap = rows.length > HISTORY_CAP;

  // 2026-09-24 optimize-16 Scroll K: the collapsed list is the newest
  // HISTORY_CAP weeks, not a 320px inner scroller over all of them — the page
  // has one scroll plane. "All N weeks" (below) still reveals the rest.
  const shown = (overCap && !expanded) ? rows.slice(0, HISTORY_CAP) : rows;
  const rowHtml = shown.map((h) => {
    // Forward-fill honesty: a row with measured === false is a STALE week — the
    // whole 7-day window only carried prior values forward (no platform refreshed).
    // It gets a muted row treatment, a "carried forward" tag + title, so an
    // unchanged carried total never reads as fresh growth. A legacy row (measured
    // omitted → the adapter maps it to true) keeps the normal treatment.
    const stale = h.measured === false;
    const staleTag = stale
      ? `<span class="hist-stale-tag" title="This week carried prior values forward — no platform reported a new capture.">carried forward</span>`
      : '';
    // Per-row signed delta vs the next-older week. "+0" on an unchanged carried
    // week makes the flatness explicit. null delta (the oldest row) → no chip.
    const deltaChip = h.delta != null
      ? `<span class="hist-delta ${String(h.delta).charAt(0) === '−' ? 'neg' : 'pos'}">${escapeHtml(h.delta)}</span>`
      : '';
    return `
    <div class="hist-row${stale ? ' hist-stale' : ''}">
      <span class="hist-week">${escapeHtml(h.week)}${staleTag}</span>
      <span class="hist-vals">${deltaChip}<span class="num tar hist-total">${escapeHtml(h.value)}</span></span>
    </div>`;
  }).join('');

  const footer = overCap
    ? `<button class="hist-expand" data-action="release-history-expand" aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? 'Show fewer' : `All ${rows.length} weeks`}</button>`
    : '';

  return subBlock({
    cls: `hist-card${expanded ? ' hist-expanded' : ''}`,
    titleHtml: 'Weekly history',
    body: `
      ${historyRangesHtml}
      <div class="hist-body">
        <div class="hist-head"><span>Week</span><span class="tar">Total streams</span></div>
        ${rowHtml}
      </div>
      ${footer}`,
  });
}

// §3 layout: ONE compact, full-width empty card replacing the chart + history
// pair when there's neither a chart series nor weekly history yet (a freshly-
// imported release before a second snapshot). Honest single message, no two
// stacked "nothing yet" cards, no faked line. The range pills + scale toggle are
// intentionally omitted here (there is genuinely nothing to window).
function renderCombinedEmpty() {
  return `
    <div class="rel-absence-band rel-combined-empty">
      <span class="rel-absence-s">No time series yet — a second snapshot is needed before a trend or weekly history can be shown. Import a CSV or run a sync to start tracking this release.</span>
    </div>`;
}

// Discovery and audience sections moved to the Discography overview page (Fix 10).
// The release-detail page renders only the table and signals sections below.

// Per-platform stream table + the TOTAL footer row. Each metric cell is
// preformatted by the adapter ("—" when uncaptured). The "This week" column is a
// signed delta span; the TOTAL row sums are bolded by .total-row in 00-base.css.
//
// §2 (hide-unavailable): the four optional metric columns (Saves / Playlists /
// Shazams / Purchases) are dropped entirely when EVERY row is null for them
// (vm.columns.<key> === false — computed by the adapter from raw pre-format
// values). Mixed columns stay and keep per-cell '—'. The spine columns (Platform
// / Total / This week / Source) always render. When vm.columns is absent (older
// hand-built VMs) all columns show (backward-compatible).
const METRIC_COLUMNS = [
  { key: 'saves', label: 'Saves' },
  { key: 'playlists', label: 'Playlists' },
  { key: 'shazams', label: 'Shazams' },
  { key: 'purchases', label: 'Purchases' },
];

function renderTable(vm) {
  if (!vm.table || !vm.table.length) return '';
  const cols = vm.columns || null;
  // A column is shown when there's no column map (legacy) OR the map flags it true.
  const showCol = (key) => !cols || cols[key] === true;
  const visibleMetrics = METRIC_COLUMNS.filter((c) => showCol(c.key));

  // optimize-16 U2b: the legacy `.dtable` is now the section grammar's row
  // list — a CSS grid of hairline rows (`.rdx-svc*`, 22-music-release.css)
  // with ARIA table semantics, so the per-column reading order a screen
  // reader got from the <table> is kept. Every column, every cell, the
  // hide-all-null-columns rule and the TOTAL row are unchanged; only the
  // containment changed. `--rdx-mid` is the count of numeric columns between
  // the service name and the source (Total + This week + visible metrics) —
  // the one inline value, a layout count, never a colour.
  const midCount = 2 + visibleMetrics.length;
  const metricHeaders = visibleMetrics.map((c) => `<span class="tar" role="columnheader">${c.label}</span>`).join('');
  // W6-FIX W-12: each metric cell names its own column in its absent state.
  const metricCells = (row) => visibleMetrics.map((c) => `<span class="tar num" role="cell">${numCell(row[c.key], c.label)}</span>`).join('');

  const rows = vm.table.map((row) => `
    <div class="rdx-svc-row" role="row">
      <span class="rdx-svc-name" role="cell">${platformDot(row.platformKey, 10)}<span class="rel-plat-name">${escapeHtml(row.name)}</span></span>
      <span class="tar num rel-total-cell" role="cell">${numCell(row.total, 'Total streams')}</span>
      <span class="tar" role="cell">${deltaCell(row.week, row.weekTone, row.weekTitle)}</span>
      ${metricCells(row)}
      <span class="muted rdx-svc-src" role="cell">${numCell(row.source, 'Source')}</span>
    </div>`).join('');
  const totalRow = vm.total ? `
    <div class="rdx-svc-row total-row" role="row">
      <span class="rel-total-label" role="rowheader">Total</span>
      <span class="tar num" role="cell">${numCell(vm.total.total, 'Total streams')}</span>
      <span class="tar" role="cell">${deltaCell(vm.total.week, vm.total.weekTone, vm.total.weekTitle)}</span>
      ${metricCells(vm.total)}
      <span class="muted rdx-svc-src" role="cell">${numCell(vm.total.source, 'Source')}</span>
    </div>` : '';
  return `
    <div class="rdx-sub rel-table-card">
      <div class="rdx-svc rel-table" role="table" aria-label="Streams by service" style="--rdx-mid:${midCount}">
        <div class="rdx-svc-row rdx-svc-head" role="row"><span role="columnheader">Platform</span><span class="tar" role="columnheader">Total streams</span><span class="tar" role="columnheader">This week</span>${metricHeaders}<span role="columnheader">Source</span></div>
        ${rows}${totalRow}
      </div>
    </div>`;
}

// ── CONTRACT 1-VIEW: Signals by meaning ──────────────────────────────────────
// Regroups the per-platform signal metrics into MEANING groups (Reach / Intent &
// superfans / Editorial dependence) so the page answers "what does this tell me?"
// rather than listing raw counts per platform. Each group is a .mean card whose
// rows come from every platform whose signal labels map into that group.
// Only groups with ≥ 1 row render; if vm.signals is empty the whole section is
// OMITTED (honest empty). NO inline handlers; no new ctx keys; everything escaped.

// Signal label → meaning group. Labels are matched exactly against the adapter's
// signal labels (signalMeta in discography-adapter.js). Unmapped labels are
// dropped from the meaning grid (they still don't fabricate a group).
const MEANING = {
  'Monthly listeners': 'Reach', 'Avg daily listeners': 'Reach', 'Unique listeners': 'Reach',
  'Streams': 'Reach',
  // HARD-012: 28-day Spotify reach + Pandora interactive (on-demand) plays are
  // both reach/headline-count signals, not intent.
  'Listeners (28d)': 'Reach', 'Interactive plays': 'Reach',
  // Spotify Canvas (the looping visual on a track): impression-style reach.
  'Canvas views': 'Reach',
  // HARD-012: a save is a deliberate keep — intent, like its lifetime sibling.
  'Saves': 'Intent & superfans', 'Saves (28d)': 'Intent & superfans',
  'Super listeners': 'Intent & superfans',
  'Shazams': 'Intent & superfans', 'Alexa voice requests': 'Intent & superfans',
  'Fans': 'Intent & superfans', 'Superfans': 'Intent & superfans',
  'Thumbs up': 'Intent & superfans',
  // §3.6: iTunes purchases are a high-intent superfan signal.
  'Purchases (iTunes)': 'Intent & superfans',
  'Playlist adds': 'Editorial dependence', 'Playlist source share': 'Editorial dependence',
  'Radio spins': 'Editorial dependence', 'Station adds': 'Editorial dependence',
};
const MEANING_DEFS = {
  'Reach': 'How many, how far — the headline counts.',
  'Intent & superfans': 'Signals someone chose you on purpose.',
  'Editorial dependence': 'How much of this is gatekeeper-driven.',
};
// Stable render order for the meaning groups.
const MEANING_ORDER = ['Reach', 'Intent & superfans', 'Editorial dependence'];

function renderSignalCards(signals) {
  if (!Array.isArray(signals) || !signals.length) return '';

  // Bucket every platform's mapped metrics into meaning groups, preserving the
  // platform context (glyph + name) on each row.
  const groups = new Map();
  for (const sig of signals) {
    const metrics = Array.isArray(sig.metrics) ? sig.metrics : [];
    for (const m of metrics) {
      const group = MEANING[m.label];
      if (!group) continue;
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push({
        platformKey: sig.platformKey,
        platformName: sig.name,
        label: m.label,
        value: m.value,
        tone: m.tone,
      });
    }
  }
  if (!groups.size) return '';

  const cards = MEANING_ORDER.filter((g) => groups.has(g)).map((group) => {
    const rows = groups.get(group).map((row) => {
      const toneClass = row.tone === 'good' ? ' good' : row.tone === 'bad' ? ' bad' : '';
      return `
        <div class="mrow">
          ${platformBrandGlyph(row.platformKey, 18)}
          <div class="meta"><div class="k">${escapeHtml(row.label)}</div><div class="d">${escapeHtml(row.platformName)}</div></div>
          <div class="v${toneClass}">${escapeHtml(row.value)}</div>
        </div>`;
    }).join('');
    return `
      <div class="mean">
        <div class="mh">
          <div class="nm">${icon('bar-chart', { size: 15 })} ${escapeHtml(group)}</div>
          <div class="df">${escapeHtml(MEANING_DEFS[group] || '')}</div>
        </div>
        <div class="mb">${rows}</div>
      </div>`;
  }).join('');

  return subBlock({
    cls: 'rel-signals-section',
    titleHtml: 'Signals by meaning',
    desc: 'What listener behavior data actually tells you',
    body: `<div class="meaning-grid meaning-grid-in-card">${cards}</div>`,
  });
}

// ── V-3: Release-detail header chips ─────────────────────────────────────────
// Renders a .rel-head-chips chip row with: release type, release date, ISRC
// (when the read model supplies it — the Spotify Web-API ISRC, FIX 1), and (when
// the sync read model supplies it) a "Synced N ago" dot chip. ISRC, date, and
// type are each omitted when null (new/unmatched releases may lack them).
//
// `includeSynced` (default true): the standalone page-head path keeps the
// dot chip here, unchanged, matching the fixture tests below it. The pane
// path (paneMode, B237/RES-B) passes `false` — its stamp now has its own
// top-right slot (`renderProvenanceStamp`, `.rel-actionbar-right`) rather
// than riding inside this metadata-chip row, which is release FACTS (type,
// date, ISRC), not a freshness/provenance claim.
function renderHeaderChips(vm, { includeSynced = true } = {}) {
  const chips = [];

  if (vm.releaseType) {
    chips.push(`<span class="chip sm">${escapeHtml(vm.releaseType)}</span>`);
  }

  // Release date: format as "Released Month D, YYYY" if parseable.
  if (vm.releaseDate) {
    const d = new Date(vm.releaseDate);
    const label = Number.isNaN(d.getTime())
      ? escapeHtml(vm.releaseDate)
      : `Released ${escapeHtml(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }))}`;
    chips.push(`<span class="chip sm">${label}</span>`);
  }

  // FIX 1: ISRC chip — the Spotify Web-API ISRC (e.g. "USABC2600123"). Rendered
  // in a monospace chip (reuses .chip.sm + .mono — no new CSS) and gated on
  // presence: null/absent → no chip (honest omission). Escaped (external value).
  if (vm.isrc) {
    chips.push(`<span class="chip sm mono">ISRC ${escapeHtml(vm.isrc)}</span>`);
  }

  // lastSyncedAgo: present only when the sync API returned a real timestamp.
  if (includeSynced && vm.lastSyncedAgo) {
    chips.push(`<span class="chip sm dot">Synced ${escapeHtml(vm.lastSyncedAgo)}</span>`);
  }

  if (!chips.length) return '';
  return `<div class="rel-head-chips">${chips.join('')}</div>`;
}

// B237 (POLISH ITER-1, L10 + RES-B RESIDUAL) — the pane's ONE top-right
// provenance stamp (`.rel-actionbar-right`, 20-music.css), the Today B102
// pattern: a mono `--fs-stamp` tertiary line with an ⓘ carrying the "how".
// Gated on `vm.lastSyncedAgo` exactly like the chip it replaces (L2: a
// release that has never synced gets no fabricated freshness claim — its
// Source fact stays in the pane's own facts list instead, see right-pane.js).
// The ⓘ's key carries `releaseSources(vm)` `|`-joined so the popover can
// never drift from what the pane itself would say about this same release.
function renderProvenanceStamp(vm) {
  if (!vm.lastSyncedAgo) return '';
  const sources = releaseSources(vm);
  return sectionStamp({
    text: `Synced ${vm.lastSyncedAgo}`,
    pop: 'music:release-provenance:' + sources.join('|'),
    ariaLabel: 'Sync and provenance detail for this release',
    className: 'mrd-stamp',
  });
}

// ── V-6: Playlist & station placements card ───────────────────────────────────
// Renders a .card placements-card. Each row (glyph + name + status pill +
// followers) is compact (reduced vertical padding) so more rows fit. The list
// is scrollable (max-height matches the demographics card; overflow-y:auto with
// a fade affordance), and the "View pitch results →" link is pinned BELOW the
// scroll so it's always visible. All dynamic strings escaped.
function renderPlacementsCard(vm) {
  const placements = Array.isArray(vm.placements) ? vm.placements : [];
  // S5-M4 (the Music swap): Pitching is now a sibling pill on the SAME screen
  // (was a separate 'playlisting' route) — a render-only pill switch, not a
  // route navigation.
  const pitchLink = `<button type="button" class="btn-accent-text" data-action="music-section-set" data-value="pitching">View pitch results →</button>`;

  /* B220 (POLISH ITER-1, L10), second site. Measured before (2100): the
     "Playlist & station placements" section left y≈575–770 (~195px) blank with
     one centred sentence at y=675 — absence stated, REASON absent — and the
     related "View pitch results →" action detached 115px below it inside its
     own pinned footer. §7 (compact, designed, honest empty states) and §3 (no
     dead bands). The empty branch now renders the same ~72px band the
     attribution gate uses, states WHY the list is empty (matching runs on
     captured pitch logs, by title), and carries the action inline as the next
     step instead of floating it under a void. */
  if (placements.length === 0) {
    return `
      <div class="rel-absence-band rel-absence-band--placements">
        <span class="rel-absence-k">No placements matched</span>
        <span class="rel-absence-s">No pitch submission has been matched to this release yet — matching runs on captured pitch logs, by release title.</span>
        ${pitchLink}
      </div>`;
  }

  let rows;
  {
    rows = placements.map((p) => {
      // W6-FIX W-12: a missing playlist name is an absence with a reason,
      // not a bare dash. The title slot carries the plain-text reason (an
      // attribute cannot hold the .gap-mark markup).
      const rawName = p.playlistName || '';
      const name = escapeHtml(rawName);
      const nameHtml = rawName
        ? bidi(rawName)
        : absentInline('Playlist', 'the capture recorded this placement without a playlist name');
      const nameTitle = rawName
        ? name
        : escapeHtml('Playlist — the capture recorded this placement without a playlist name');
      const curatorHtml = p.curatorName
        ? `<span class="pl-curator">${bidi(p.curatorName)}</span>`
        : `<span class="pl-curator pl-curator-empty"></span>`;
      const savesHtml = p.playlistSaves
        ? `<span class="f">${escapeHtml(p.playlistSaves)}</span><span class="d"> followers</span>`
        // W6-FIX W-12
        : `<span class="f cell-empty">${absentInline('Followers', 'no follower or save count has been captured for this playlist')}</span>`;
      return `
        <div class="pl pl-grid">
          <span class="pl-glyph">${platformBrandGlyph(p.platformKey, 18)}</span>
          <div class="pl-info">
            <span class="nm" title="${nameTitle}">${nameHtml}</span>
            <span class="status-pill ${escapeHtml(p.statusClass)}">${escapeHtml(p.statusLabel)}</span>
          </div>
          ${curatorHtml}
          <div class="r">${savesHtml}</div>
        </div>`;
    }).join('');
  }

  // V5: this used to be its own `.card.card-pad-lg` with an internal title —
  // it's now the BODY of the "Playlist & station placements" flat section()
  // the top-level assembly wraps this in (title moved to the section head).
  // The scrollable list itself stays a bounded region (border + mask) since
  // it's an independently scrollable object, not the whole section.
  return `
    <div class="placements-card">
      <!-- 2026-09-24 optimize-16 Scroll K: the list flows into the page's one
           scroll plane (it used to be a 360px inner scroller that needed its
           own tab stop, Wave-4 bug 5). With no inner scroll box there is
           nothing extra for a keyboard user to reach. -->
      <div class="placements-scroll">
        ${rows}
      </div>
      <div class="placements-pitch-link">${pitchLink}</div>
    </div>`;
}

// ── Spotify per-release insights (migration 018) ──────────────────────────────
// Three ADDITIVE, data-gated cards rendered ONLY when the read model populated
// vm.insights (Spotify releases with per-song data). A non-Spotify release carries
// vm.insights.available === false and renders NONE of these (honest omission, no
// fabricated empty card). Every dynamic string (playlist names carry commas, ✦
// symbols, apostrophes, "by Don's Tunes") is escaped — this is an XSS surface.

// (a) Per-song playlists — mirrors renderPlacementsCard's structure/escaping.
// Header reads "Playlists — top N of M" (N = rows shown, M = playlistTotal full
// count). Each row: name · streams · "added <dateAdded>" · curator. streams/
// dateAdded/curator are each optional (null → that fragment omitted, never a
// fabricated "0" or "—" that reads as a real value).
function renderInsightPlaylists(insights) {
  const playlists = Array.isArray(insights.playlists) ? insights.playlists : [];
  if (!playlists.length) return '';

  const shown = playlists.length;
  const total = insights.playlistTotal != null ? Number(insights.playlistTotal) : null;
  // "top N of M" only when M is known and larger than what we show; else "N".
  const countLabel = (total != null && total > shown)
    ? `top ${shown} of ${formatFullNumber(total)}`
    : `${shown}`;

  const rows = playlists.map((p) => {
    // W6-FIX W-12: name and streams each state their own absence.
    const rawPlName = p.name || '';
    const name = escapeHtml(rawPlName);
    const nameHtml = rawPlName
      ? name
      : absentInline('Playlist', 'this placement was reported without a playlist name');
    const nameTitle = rawPlName
      ? name
      : escapeHtml('Playlist — this placement was reported without a playlist name');
    const streamsHtml = p.streams != null
      ? `<span class="ins-pl-streams">${escapeHtml(formatFullNumber(p.streams))} streams</span>`
      : `<span class="ins-pl-streams cell-empty">${absentInline('Streams', 'no stream count was reported for this playlist')}</span>`;
    const addedHtml = p.dateAdded
      ? `<span class="ins-pl-added">added ${escapeHtml(String(p.dateAdded))}</span>`
      : '';
    const curatorHtml = p.curator
      ? `<span class="ins-pl-curator">${escapeHtml(String(p.curator))}</span>`
      : '';
    // The meta line (added · curator) is omitted entirely when neither is present.
    const metaLine = (addedHtml || curatorHtml)
      ? `<div class="ins-pl-meta">${[addedHtml, curatorHtml].filter(Boolean).join('<span class="ins-pl-dot">·</span>')}</div>`
      : '';
    return `
      <div class="ins-pl-row">
        <div class="ins-pl-main">
          <span class="ins-pl-name" title="${nameTitle}">${nameHtml}</span>
          ${metaLine}
        </div>
        <div class="ins-pl-r">${streamsHtml}</div>
      </div>`;
  }).join('');

  return subBlock({
    cls: 'rel-insights-card',
    titleHtml: `Playlists — ${escapeHtml(countLabel)}`,
    desc: 'Per-song playlist placements driving streams',
    body: `<div class="ins-pl-list">${rows}</div>`,
  });
}

// (b) Source of streams — honest horizontal bars from insights.sources
// ([{ source, percentage }]). REUSES hBarChart on a fixed 0–100 axis (never
// stretch-to-max). A null percentage row is dropped (honest — no 0%-width bar
// implying "0% from this source" when the share is simply unknown).
function renderInsightSources(insights) {
  const sources = Array.isArray(insights.sources) ? insights.sources : [];
  const withPct = sources.filter((s) => s && s.percentage != null);
  if (!withPct.length) return '';

  const data = withPct.map((s, i) => {
    const pct = Math.max(0, Math.min(100, Number(s.percentage)));
    return {
      label: String(s.source || '—'),
      value: pct,
      valueLabel: fmtPct(pct),
      name: `${s.source || ''} · ${fmtPct(pct)}`,
      color: `var(--chart-${(i % 6) + 1})`,
    };
  });
  // Honest scale: max:100 forces the coarse 0–100 axis (no stretch-to-max).
  const chart = hBarChart({ data, max: 100, width: 380, barH: 13, gap: 7, trackBg: 'var(--bg-2)', ariaLabel: 'Source of streams' });

  return subBlock({
    cls: 'rel-insights-card',
    titleHtml: 'Source of streams',
    desc: 'Where this release\'s streams came from',
    body: `<div class="ins-sources">${chart}</div>`,
  });
}

// (c) Release engagement — a small stat block from insights.engagement
// ({ mal, intentional, intentionalPct }). Renders the sentence "Of N monthly
// active listeners, M (P%) intentionally streamed this release in the first 28
// days." Only the parts present render: with no mal or no intentional count the
// whole card is omitted (the gate in the assembly already covers that). The pct
// is honest — shown only when intentionalPct is present.
function renderInsightEngagement(insights) {
  const e = insights.engagement;
  if (!e || (e.mal == null && e.intentional == null)) return '';

  const malHtml = e.mal != null
    ? `<span class="ins-eng-num">${escapeHtml(formatFullNumber(e.mal))}</span>`
    : null;
  const intHtml = e.intentional != null
    ? `<span class="ins-eng-num">${escapeHtml(formatFullNumber(e.intentional))}</span>`
    : null;
  const pctHtml = e.intentionalPct != null
    ? `<span class="ins-eng-pct">(${escapeHtml(fmtPct(Number(e.intentionalPct)))})</span>`
    : '';

  // Build the sentence honestly around whichever counts exist.
  let sentence;
  if (malHtml && intHtml) {
    sentence = `Of ${malHtml} monthly active listeners, ${intHtml} ${pctHtml} intentionally streamed this release in the first 28 days.`;
  } else if (intHtml) {
    sentence = `${intHtml} ${pctHtml} listeners intentionally streamed this release in the first 28 days.`;
  } else {
    sentence = `${malHtml} monthly active listeners in the first 28 days.`;
  }

  return subBlock({
    cls: 'rel-insights-card rel-engage-card',
    titleHtml: 'Release engagement',
    desc: 'First 28 days after release',
    body: `<div class="ins-eng-line">${sentence}</div>`,
  });
}

// Assemble the three insight cards (each self-gating). The whole block is OMITTED
// when insights are unavailable (non-Spotify / no per-song data) so the page reads
// EXACTLY as before for those releases.
function renderInsights(vm) {
  const insights = vm && vm.insights;
  if (!insights || insights.available !== true) return '';
  const cards = [
    renderInsightPlaylists(insights),
    renderInsightSources(insights),
    renderInsightEngagement(insights),
  ].filter(Boolean).join('');
  return cards;
}

// Pandora per-track Source Breakdown (vm.releaseSources, migration 022). A
// non-Pandora release (or a Pandora track the user never opened) carries
// releaseSources.available === false and renders NOTHING — honest omission, so
// the page reads exactly as before for every other release. Two parts:
//  (a) the Algorithmic/Editorial/Organic category split — honest 0–100 bars
//      (REUSES hBarChart on a fixed 0–100 axis, never stretch-to-max).
//  (b) the named top sources (playlists / stations) with their spin counts,
//      reusing the per-song playlist row styling.
function titleCaseCategory(s) {
  return String(s || '').toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase());
}
function renderPandoraSources(vm) {
  const rs = vm && vm.releaseSources;
  if (!rs || rs.available !== true) return '';

  const cats = Array.isArray(rs.categories) ? rs.categories.filter((c) => c && c.pct != null) : [];
  let catHtml = '';
  if (cats.length) {
    const data = cats.map((c, i) => {
      const pct = Math.max(0, Math.min(100, Number(c.pct)));
      const label = titleCaseCategory(c.category) || '—';
      return {
        label,
        value: pct,
        valueLabel: fmtPct(pct),
        name: `${label} · ${fmtPct(pct)}`,
        color: `var(--chart-${(i % 6) + 1})`,
      };
    });
    // Honest scale: max:100 forces the coarse 0–100 axis (no stretch-to-max).
    const chart = hBarChart({ data, max: 100, width: 380, barH: 13, gap: 7, trackBg: 'var(--bg-2)', ariaLabel: 'Source breakdown by category' });
    catHtml = `<div class="ins-sources">${chart}</div>`;
  }

  const srcs = Array.isArray(rs.topSources) ? rs.topSources : [];
  let listHtml = '';
  if (srcs.length) {
    const rows = srcs.map((s) => {
      // W6-FIX W-12
      const rawSrcName = s.name != null ? String(s.name) : '';
      const name = escapeHtml(rawSrcName);
      const nameHtml = rawSrcName
        ? name
        : absentInline('Source', 'this source was reported without a name');
      const nameTitle = rawSrcName
        ? name
        : escapeHtml('Source — this source was reported without a name');
      const typeHtml = s.sourceType
        ? `<div class="ins-pl-meta">${escapeHtml(String(s.sourceType))}</div>`
        : '';
      const streamsHtml = s.streams != null
        ? `<span class="ins-pl-streams">${escapeHtml(formatFullNumber(s.streams))} plays</span>`
        : `<span class="ins-pl-streams cell-empty">${absentInline('Plays', 'no play count was reported for this source')}</span>`;
      return `
        <div class="ins-pl-row">
          <div class="ins-pl-main">
            <span class="ins-pl-name" title="${nameTitle}">${nameHtml}</span>
            ${typeHtml}
          </div>
          <div class="ins-pl-r">${streamsHtml}</div>
        </div>`;
    }).join('');
    listHtml = `<div class="ins-pl-list">${rows}</div>`;
  }

  if (!catHtml && !listHtml) return '';

  return subBlock({
    cls: 'rel-insights-card',
    titleHtml: 'Source breakdown',
    desc: 'Where this release\'s Pandora plays came from',
    body: `${catHtml}${listHtml}`,
  });
}

// FW-REMEDIATION (2026-07-24, pixel gate): renderHeaderEyebrow() is RETIRED and
// its call site removed.
//
// It rendered `<div class="ph-eyebrow">DISCOGRAPHY · 2014</div>` above the
// Fraunces release title. styles/05-signal.css paints `.ph-eyebrow` as
// accent-tinted uppercase JetBrains Mono with a 6px accent dot ::before — which
// made this header structurally identical to the NEGATIVE reference the owner
// rejected on sight (toastqa-sweep-settings.png's "● MISSION CONTROL" over a
// Fraunces "Settings"). GROUND-TRUTH-DIGEST §2.7's theme bans list "uppercase
// mono eyebrows everywhere"; the accent budget in §2.6 also excludes eyebrows
// by name. It was the only screen in the wave still using the device.
//
// No information is lost. The eyebrow said "Discography · <year>"; the header
// chips directly beneath the title already state the object class ("Album") and
// the full release date ("Released May 20, 2014"), and the subbar states the
// route. This was chrome restating facts the row below it already carried —
// the disclosure-not-captions rule.
//
// OWNER RULING STILL WANTED (flagged, not decided): the gate asked whether an
// entity-class + year overline is defensible AS AN ENTITY HEADER even though
// the ban is written broadly. This pass removes it because the hard law is
// unambiguous as written and this drill was the lone holdout; if the owner
// rules the device legal for entity headers, it should come back as a NEUTRAL
// meta line (no accent dot, no mono uppercase), not as `.ph-eyebrow`.

// Manual album/EP group: per-song member breakdown rendered ABOVE the usual
// sections. Each row drills into the member's own release page (the global
// open-release action); totals/deltas are preformatted by the adapter. Renders
// nothing for non-group releases (vm.isGroup absent) or an empty member list.
function renderGroupMembers(vm) {
  if (vm.isGroup !== true || !Array.isArray(vm.members) || !vm.members.length) return '';
  const typeLabel = vm.typeLabel || 'Album';
  const rows = vm.members.map((m, i) => {
    const week = (m.week && m.week !== '—')
      ? `<span class="delta ${m.weekTone === 'neg' ? 'neg' : 'pos'}">${escapeHtml(m.week)}${m.weekPct ? ` (${escapeHtml(m.weekPct)})` : ''}</span>`
      // W6-FIX W-12
      : `<span class="delta-muted">${absentInline('This week', 'no prior capture inside the window to compare this track against')}</span>`;
    return `
      <a class="rel-member-row" data-action="open-release" data-drill data-drill-mode="descend" data-entity-ref="release:${escapeHtml(m.id)}" data-release-id="${escapeHtml(m.id)}" href="${escapeHtml(releaseDeepLinkHref(m.id))}" aria-label="${escapeHtml(`${m.title}, ${m.total} total streams`)}">
        <span class="rel-member-num" aria-hidden="true">${i + 1}</span>
        <span class="rel-member-title">${escapeHtml(m.title)}${memberStatLine(vm, m.id)}</span>
        <span class="tar num">${escapeHtml(m.total)}</span>
        <span class="tar">${week}</span>
        <span class="rel-member-chev" aria-hidden="true">${icon('chevron-right', { size: 16 })}</span>
      </a>`;
  }).join('');
  // FW-REMEDIATION (2026-07-24, pixel gate): `card-pad-lg` added. `.card` alone
  // carries no padding in 00-base.css (only `.card.p-lg` / `.card-pad-lg` do),
  // so "Songs on this Album" was rendering flush against the card's own border
  // — the gate probed the border at x=68–70 and the first glyph pixel at x=72,
  // with the rounded corner arc running straight through the heading, while the
  // table's "Song" column below it sat ~97px in. Every sibling panel on this
  // dossier (e.g. `.rel-insights-card`) already pairs `card` with `card-pad-lg`;
  // this one was the outlier.
  // optimize-16 U2b: superseded — the card shell is gone (flat subBlock), so
  // the padding/border collision this note describes can no longer occur.
  return subBlock({
    cls: 'rel-members-card',
    titleHtml: `Songs on this ${escapeHtml(typeLabel)}`,
    body: `
      <div class="rel-members-head" aria-hidden="true">
        <span></span><span>Song</span><span class="tar">Total streams</span><span class="tar">This week</span><span></span>
      </div>
      ${rows}`,
  });
}

// 2026-09-27 optimize-16 w2c (unit 2.3): the Start/End campaign control is
// removed — Campaign mode is replaced by the release window (unit 1.5,
// components/release-window.js), which offers "Convert to release window"
// for a campaign that already ran.

// ── Attribution v1 — release-detail attribution section (ATTRIBUTION-SPEC §5.3) ──
//
// Below the trend card: the "Campaign hashtag for this release" marker config
// field + Re-scan button, ALWAYS rendered (marker config is independent of the
// D12 gate — you must be able to set a marker before you have 3 linked posts).
// The lift readout + linked-post list render ONLY when vm.attribution.gatePassed
// (D12: ≥3 linked posts AND ≥4 release_metric_points) — otherwise an honest
// "Not enough data yet" message, never a fabricated/empty chart.
function renderAttributionSection(vm, ctx) {
  const attribution = vm.attribution;
  if (!attribution) return ''; // API unavailable — omit the whole section

  const markerValue = (ctx && ctx.releaseDetail && ctx.releaseDetail.markerDraft != null)
    ? ctx.releaseDetail.markerDraft
    : '';

  // fix16 w-ui: scanning links posts to the release (ATTRIBUTION.SCAN), which
  // main refuses on a reader — so the whole hashtag row is owner-data only.
  const markerRow = ownerDataOnly(ctx, `
    <div class="attr-marker-row">
      <label class="attr-marker-label" for="attr-marker-input">Campaign hashtag for this release</label>
      <div class="row-flex gap8">
        <input id="attr-marker-input" class="attr-marker-input" type="text" maxlength="200"
          placeholder="#yourhashtag" value="${escapeHtml(markerValue)}"
          data-action="attribution-marker-input" data-release-id="${escapeHtml(vm.id)}"
          aria-label="Campaign hashtag for this release">
        <button class="btn sm" data-action="attribution-scan" data-release-id="${escapeHtml(vm.id)}">${icon('search', { size: 13 })} Scan &amp; link</button>
        <button class="btn ghost sm" data-action="attribution-rescan" data-release-id="${escapeHtml(vm.id)}">${icon('refresh', { size: 13 })} Re-scan</button>
      </div>
      <div class="rdx-hint attr-marker-hint">The engine scans your already-captured post captions for this hashtag and links exact matches automatically. Manual tagging is always available from the post list on Content regardless of this field.</div>
    </div>`);

  // V5: no outer card/title here — this is now the BODY of the "Linked promo
  // posts" flat section() the top-level assembly wraps it in (matches the
  // dossier-level description "linked promo posts w/ lift"). The marker input
  // row + each linked-post row stay their own bounded object (they're the
  // independently actionable pieces — a text field with two buttons, and a
  // per-post row with its own Remove action) per THEME §6 containment law.
  if (!attribution.gatePassed) {
    const needPosts = Math.max(0, (attribution.minPosts || 3) - (attribution.postCount || 0));
    const needCaptures = Math.max(0, (attribution.minCaptures || 4) - (attribution.captureCount || 0));
    const parts = [];
    if (needPosts > 0) parts.push(`link at least ${attribution.minPosts} posts (${attribution.postCount || 0} so far)`);
    if (needCaptures > 0) parts.push(`capture ${attribution.minCaptures} stream readings (${attribution.captureCount || 0} so far)`);
    const need = parts.length ? parts.join(' and ') : `link at least ${attribution.minPosts} posts and capture ${attribution.minCaptures} stream readings`;
    /* B220 (POLISH ITER-1, L10) · A FULL-SIZE BLANK FIELD IS NOT AN EMPTY
       STATE. Measured before (1440): `.chart-empty.attr-gate-empty` rendered
       582×180 — ~205px of blank card with ONE centred sentence floating in the
       middle of it (DESIGN-STANDARD §7: "empty states are designed, honest and
       compact … never a full-size blank card field", the A110 class).
       The fact and its reason are unchanged and still fully stated; they now
       sit in a ~72px band in the reading position, kicker + one line, with no
       centred vertical fill. `.chart-empty` itself is untouched — it is a
       shared chart primitive owned elsewhere. */
    return `
      <div class="attr-section">
        ${markerRow}
        <div class="rel-absence-band attr-gate-empty">
          <span class="rel-absence-k">Lift not computable yet</span>
          <span class="rel-absence-s">No lift figure is derived for this release until the gate is met — ${escapeHtml(need)}.</span>
        </div>
      </div>`;
  }

  const readout = attribution.readoutSentence
    ? `<div class="attr-readout">${escapeHtml(attribution.readoutSentence)}</div>`
    : '';

  const linked = Array.isArray(attribution.linkedPosts) ? attribution.linkedPosts : [];
  const linkedRows = linked.map((l) => `
    <div class="attr-linked-row">
      <div class="attr-linked-main">
        <span class="attr-linked-snippet">${escapeHtml(l.snippet)}</span>
        ${l.dateLabel ? `<span class="muted sm attr-linked-date">${escapeHtml(l.dateLabel)}</span>` : ''}
      </div>
      ${renderPromoPill({ releaseTitle: vm.title, matchType: l.promo ? l.promo.matchType : 'manual' })}
      ${ownerDataOnly(ctx, `<button class="btn ghost xs attr-linked-remove" data-action="attribution-undo-link" data-link-id="${escapeHtml(String(l.id))}">Remove</button>`)}
    </div>`).join('');

  return `
    <div class="attr-section">
      ${markerRow}
      ${readout}
      <div class="attr-linked-list">${linkedRows}</div>
    </div>`;
}

// ── PANE MODE (A184 / A185 — the U-41 stack seam) ───────────────────────────
// This module is the PRE-PORT full-page release dossier. Since U-41 it is no
// longer reached as a page: screens/music/view.js mounts it INSIDE the Music
// chassis' 580px centre pane, underneath the ported panels
// (release-detail.js) and beside the ported right pane (right-pane.js). Three
// of its blocks are now duplicates of surfaces those two modules own, and in a
// 580px column the duplicated page header does not merely repeat — it
// COLLAPSES (title wrapping to three lines beside a squeezed cover, meta chips
// stacked and wrapping):
//
//   1. `.page-head.rel-head` — cover + `h1.page-title` + chips. The ported
//      `_header()` (release-detail.js:586) already states title, type, date,
//      service count and lifetime streams at the top of the same pane, so the
//      release title was printed TWICE ~1080px apart (A184). Its three ACTION
//      buttons are NOT duplicated anywhere and are kept — density floor: the
//      header goes, the controls stay, as a compact action bar.
//   2. `summaryRow` — the "Total streams / Spotify saves / Playlist adds /
//      Shazams" 2×2 KPI block. Every figure in it is already on screen: the
//      total in the ported header, the rest in the right pane's signal groups.
//   3. `renderSignalCards(vm.signals)` — "Signals by meaning". The contract
//      (MUSIC-CATALOG-REFINED.html:817-826) puts the Reach / Intent &
//      superfans / Gatekeeper-driven grouping in the RIGHT PANE only, and
//      right-pane.js's `groupSignals()` is a strict SUPERSET of this card's
//      MEANING map (it carries an "Other captured signals" catch-all for the
//      labels this map drops). Removing it here loses no datum (A185).
//   4. F-1 (PORT POLISH, 2026-08-18): the `rel-streams` section — renderChart()
//      + renderHistory() (chart + weekly history + its own range pills +
//      absolute/indexed + activity overlay + per-platform legend). U-41 landed
//      release-detail.js's own `_chartPanel` (the mockup's ONE chart — PER WEEK
//      / TOTAL × 7D/30D/3MO/LIFETIME, MUSIC-CATALOG-REFINED.html:670-696) as an
//      ADDITIVE stack above this dossier without ever removing this section, so
//      the release view drew the streams chart TWICE. That was the bug, not a
//      feature — this section is dropped in pane mode. Itemized disposition of
//      every control it carried, so dropping it is not a silent loss (L1/L3):
//        - Range pills (30D/90D/1Y/ALL, `release-detail-set-range`) — SUPERSEDED
//          by the ported chart panel's own range control (7D/30D/3MO/LIFETIME,
//          `music-release-range-set`). Same purpose (window the trend); the
//          contract's value set wins over the pre-port one (L4).
//        - "By platform" title + "Data through <date>" line — the contract
//          carries no such line on its chart; the ported header's "N captured
//          weeks" kicker is the nearest surviving freshness signal. Omitted per
//          the artifact, not replaced 1:1 — logged as a contract question, not
//          silently matched.
//        - Absolute / Indexed toggle (rebase every platform line to 100 at the
//          window start) — NO surviving control. Neither the ported chart panel
//          (one aggregate line, no rebasing) nor the by-service CHART view
//          (raw cumulative per-platform lines, `_serviceChart`) offers indexed
//          scaling. Genuine capability loss with no contract equivalent —
//          logged as a contract question for the owner, ported as drawn (L1).
//        - Activity overlay toggle (attribution milestone markers on the chart,
//          `vm.overlay`) — the underlying data is `vm.overlay`, which is the
//          SAME attribution payload the kept "Linked promo posts" section
//          (`renderAttributionSection`, below in this same dossier) already
//          lists in full. SUPERSEDED: the data survives, only its rendering as
//          a chart annotation is gone.
//        - Per-platform legend (click a platform to hide/show its line in the
//          chart) — the per-platform BREAKDOWN it exposed lives on in the
//          by-service panel (release-detail.js's TABLE/CHART toggle: a
//          sparkline + share% per platform in TABLE, full per-platform lines +
//          legend in CHART). The specific hide/show-a-line INTERACTION has no
//          direct equivalent; the underlying per-platform data does not
//          disappear.
//        - THE TRACE bundle (GROUND-TRUTH-DIGEST §2.12: the 4-part Movement
//          statement, the Honest Gap hatch + labeled today marker inside the
//          SVG, the chart-window-scoped Capture Cadence Rail, the Evidence
//          line, the forward-fill "carried forward" footnote, and the
//          data-action="lens-open" provenance Lens) — NO contract equivalent.
//          The ported panel's own 5th panel ("Capture cadence — last 60 days",
//          `buildCadenceVM`) is a DIFFERENT, mockup-drawn cadence view (a fixed
//          60-day per-platform grid, not this chart's window-scoped rail) and
//          does not carry Movement/Evidence/Honest-Gap/Lens at all. This is the
//          single largest genuine loss in this change — logged as a contract
//          question (the shared trace kit calls itself "mandatory on a full
//          time-series view"; the mockup predates that kit and draws a plainer
//          chart). Ported as drawn per L1; not silently matched.
//      None of this logic is deleted — renderChart/renderHistory/
//      renderRangePills/renderLegend/renderTrendControls/buildTrace and the
//      THE TRACE kit all stay exactly as they were, still exercised by the
//      release-detail-fidelity suite through the DEFAULT (non-pane) branch,
//      which remains reachable and pinned even though nothing in the shipped
//      app calls it anymore. Reviving any one of the above (indexed mode, the
//      overlay-on-chart annotation, the richer trace) as an ADDITION to the
//      ported panel is a design decision for the owner, not this fix.
//
// Nothing else is stripped. Campaign control, attribution, per-service table,
// per-platform insights, Pandora sources and placements are surfaces NO ported
// panel restores — deleting them to make the pane "clean" is exactly the
// silent scope loss L3 names as the worst violation, and they stay.
//
// The flag is opt-in so the module's own default output is unchanged for every
// existing caller and pin. Music's view.js is the only consumer in the tree
// (`grep -rn renderReleaseDetailView renderer/`), so `paneMode: true` is what
// actually ships; the default branch is the pre-port shape, preserved.
export function renderReleaseDetailView(vm, ctx = {}, opts = {}) {
  const paneMode = !!opts.paneMode;
  if (!vm) {
    // PHASE-5 D2: the dossier opens with stat cards above the streams trend
    // chart — the 'kpi-chart' archetype.
    if (ctx.routeLoading) return routeSkeleton({ archetype: 'kpi-chart' });
    return renderEmpty();
  }

  // Resolve the release cover: data: URLs (manual uploads) render inline; remote
  // URLs come through the media:cover proxy. null → initials tile (no fake cover).
  // 154-6 A1: resolved covers are `sa-cover://<sha1>` resource references, and
  // the header tile below is a cover SLOT — the proxy answering repaints that
  // one tile rather than the app. `hasCoverOnFile` reads the RAW field, so the
  // Add/Replace label states what is on file rather than what has resolved.
  const mediaCache = ctx.mediaCache || {};
  const hasCoverOnFile = !!(vm.artworkUrl && typeof vm.artworkUrl === 'string');

  // §2: render the KPI row only when at least one card survives the hideable
  // filter (an all-empty summary collapses the row entirely — no floating header
  // over nothing). When only "Total streams" remains it spans the row as a hero.
  // FW pixel-gate defect D2: the summary spark's own evidence, derived by the
  // SAME buildTrace() the big chart uses — over vm.sparkChart, the FULL
  // pre-window history the spark is actually built from. null VM field (older
  // VMs / no history) → null trace → the card falls back to the plain spark.
  const summaryTrace = buildTrace(vm.sparkChart);
  const summaryHtml = renderSummary(vm.summary, summaryTrace);
  const heroRow = /class="scard scard-hero"/.test(summaryHtml);
  const summaryRow = summaryHtml
    ? `<div class="scard-row${heroRow ? ' scard-row-hero' : ''}">${summaryHtml}</div>`
    : '';

  // F-1 (PORT POLISH): in pane mode this whole section is SUPERSEDED by the
  // ported chart panel (screens/music/release-detail.js's _chartPanel, mounted
  // above this dossier by music/view.js's _renderReleaseSection) — see the
  // itemized disposition in the "PANE MODE" header comment below for where
  // every control this section used to carry now lives, or why the contract
  // (MUSIC-CATALOG-REFINED.html) omits it. Computed only in the default
  // (non-pane, standalone-page) branch that the release-detail-fidelity suite
  // still pins directly.
  //
  // §3 layout (default branch only): when the chart has no data AND there's no
  // weekly history, the chart card + history card collapse into ONE full-width
  // compact empty card instead of two stacked "nothing yet" cards. Otherwise
  // the normal two-card .rel-mid grid.
  const chartHasData = !!(vm.chart && vm.chart.hasData);
  const historyRows = Array.isArray(vm.history) ? vm.history : [];
  const relMid = (!chartHasData && historyRows.length === 0)
    ? renderCombinedEmpty(vm, ctx)
    : `<div class="rel-mid">
        ${renderChart(vm, ctx)}
        ${renderHistory(vm, ctx)}
      </div>`;
  // V5: the trend chart's own "Data through <date>" line already carries the
  // freshest-capture provenance; the flat section's honesty note names the
  // active window instead (mono, right-aligned) so it reads at a glance
  // without opening the range pills. rangeDays 0 = "All" (the adapter default).
  const activeRange = (Array.isArray(vm.ranges) ? vm.ranges.find((r) => r.active) : null) || null;
  const streamsNote = activeRange ? `${activeRange.label} window` : '';
  const streamsSection = paneMode ? '' : section({ id: 'rel-streams', title: 'Streams over time', note: streamsNote, body: relMid });

  // ── Per-service breakdown: table + signals-by-meaning + per-platform insights
  // (Spotify per-song data / Pandora source breakdown), whichever the read
  // model populated. Each sub-block already self-gates on its own honest
  // empty condition (renderTable/renderSignalCards/renderInsights/
  // renderPandoraSources all return '' when they have nothing real to show);
  // the WHOLE section is omitted only when every sub-block is empty (never an
  // empty section shell with no reason given).
  /* B223 (POLISH ITER-1, L10) · THE SAME TABLE, TWICE, 1,400px APART.
     Measured before: the ported by-service panel (release-detail.js's
     `_servicePanel`, TABLE view) prints "BY SERVICE — LIFETIME" with the six
     services and their lifetime totals at the top of the pane; this section
     printed the SAME six services with the SAME totals ~1,400px further down
     a 2,865px scroll. DESIGN-STANDARD §7: progressive disclosure over flat
     sprawl.
     It is NOT deleted, because this table is a strict superset of the panel
     above: it adds the weekly delta, the per-metric columns (saves, playlist
     adds, Shazams …) and the Source column, none of which the ported panel
     carries — deleting it would be the silent scope loss L3 forbids. In pane
     mode it collapses behind a disclosure that names exactly what it adds, so
     the reader scrolls past the duplicated lifetime figures once, not twice,
     and can still reach every column in one click. The default (standalone)
     branch, which the release-detail-fidelity suite pins directly, is
     unchanged — there is no ported panel above it there, so nothing repeats. */
  const perServiceTable = renderTable(vm);
  const perServiceTableBlock = (paneMode && perServiceTable)
    ? `<details class="rel-table-disclosure">
        <summary class="rel-table-summary">
          <span class="rel-table-summary-k">Full per-service table</span>
          <span class="rel-table-summary-s">weekly change, per-metric columns and the source of each row</span>
        </summary>
        ${perServiceTable}
      </details>`
    : perServiceTable;
  const perServiceBody = [
    perServiceTableBlock,
    // A185: in pane mode the RIGHT PANE owns the signal taxonomy (contract
    // :817-826) and states it as a superset — see the paneMode note above.
    paneMode ? '' : renderSignalCards(vm.signals || []),
    renderInsights(vm),
    renderPandoraSources(vm),
  ].filter(Boolean).join('');
  const perServiceSection = perServiceBody
    ? section({ id: 'rel-per-service', title: 'Per-service breakdown', body: perServiceBody })
    : '';

  // ── Linked promo posts: the attribution section (marker config + gate-empty
  // OR the correlation readout + linked-post list). renderAttributionSection
  // returns '' when the attribution API is unavailable — an honest omission,
  // not an empty shell.
  const promoBody = renderAttributionSection(vm, ctx);
  const promoSection = promoBody
    ? section({ id: 'rel-promo', title: 'Linked promo posts', body: promoBody })
    : '';

  // ── Playlist & station placements: pitch submissions matched to this
  // release by title (always rendered — it has its own honest empty message
  // when there are none yet, matching the pre-V5 behavior).
  const placementsSection = section({
    id: 'rel-placements',
    title: 'Playlist & station placements',
    note: 'Pitch submissions matched to this release',
    body: renderPlacementsCard(vm),
  });

  // The three release-scoped controls. Identical markup and actions in both
  // modes — only their container changes (page header vs. compact action bar),
  // so no control is lost when the duplicated header is dropped (A184).
  // B222 (POLISH ITER-1, L10): Import CSV drops its filled-accent treatment.
  // DESIGN-STANDARD §2 — the tint is the surface's emphasis budget and this
  // screen has already spent it (nav pill, rail selection ring, sparklines,
  // the right pane's "add" links). Nothing in this bar is THE primary action
  // of the release dossier, so nothing in it is tinted. The destructive keeps
  // its own quiet treatment and is fenced off by a hairline (20-music.css) so
  // it is not adjacent to the two constructive controls.
  // PLAN-SYNC U9: every control here writes the owner's data — removed on a reader Mac.
  const actionsHtml = !canWriteOwnerData(ctx) ? '' : `
          <button class="btn" data-action="upload-release-cover" data-release-id="${escapeHtml(vm.id)}">${icon('plus', { size: 13 })} ${hasCoverOnFile ? 'Replace cover' : 'Add cover'}</button>
          <button class="btn" data-action="open-import">${icon('plus', { size: 13 })} Import CSV…</button>
          <span class="rel-danger-sep" aria-hidden="true"></span>
          <button class="btn ghost danger" data-action="release-delete" data-release-id="${escapeHtml(vm.id)}" data-release-title="${escapeHtml(vm.title)}">${icon('trash', { size: 13 })} Delete release…</button>`;

  const headHtml = paneMode
    // A184: no second page header inside the pane. The ISRC chip is NOT
    // restated by the ported header, so it travels with the action bar rather
    // than being dropped with the title. The sync stamp (B237, RES-B
    // residual) is no longer part of that chip row — it has its own top-right
    // slot, `.rel-actionbar-right`, ahead of the action buttons.
    // U2.4 (audit — Release dossier coexistence): the metadata chip row is
    // RETIRED from the pane. Type / Released / ISRC are the third pane's own
    // "Release facts" rows (screens/music/right-pane.js's `_facts`), which
    // renders on exactly the same condition this dossier does — so the chips
    // were the same three values, printed a second time, ~340px to the left of
    // where the pane states them at their proper register. Type and date are
    // ALSO in the ported header's kicker (release-detail.js's `_header`), so
    // the chip row was the third rendering of two of them. No datum leaves the
    // composition; the stamp and the three release controls are untouched.
    ? `<div class="rel-actionbar"><div class="rel-actionbar-right">${renderProvenanceStamp(vm)}<div class="page-head-actions">${actionsHtml}</div></div></div>`
    : `<div class="page-head rel-head">
        <div class="row-flex gap16">
          ${coverSlot(vm.artworkUrl, () => cover({ title: vm.title, artworkUrl: resolveArtworkUrl(vm.artworkUrl, mediaCache) }, 72, 12), mediaCache)}
          <div>
            ${pageTitle({ text: (vm.title && String(vm.title).trim()) ? vm.title : 'Untitled release', vt: { kind: 'release', id: vm.id, part: 'title', role: 'detail' } })}
            ${renderHeaderChips(vm)}
            ${lifetimeHeaderLine(vm)}

          </div>
        </div>
        <div class="page-head-actions">${actionsHtml}
        </div>
      </div>`;

  return `
    <div class="${paneMode ? 'rel-dossier rel-dossier--pane' : 'page rel-dossier'}">
      ${headHtml}

      ${paneMode ? '' : summaryRow}

      ${/* U2.4 (audit — Release dossier coexistence): the "Songs on this
           {typeLabel}" members card is RETIRED from the pane. It listed every
           member track's number + title, which the third pane's own tracklist
           states in the same pane composition; the card's extra per-track
           figures (total streams, weekly delta) and its per-track drill-in are
           NOT dropped — they moved INTO that tracklist (right-pane.js's
           `_tracklist`), so the pane now states each track exactly once, with
           strictly more on the row than either surface carried alone. The
           standalone Release route (paneMode false) is unchanged and keeps the
           card, which is what tests/discography-group-fidelity.test.js pins. */
    paneMode ? '' : renderGroupMembers(vm)}

      ${streamsSection}


      ${/* optimize-16 U2b (item 27): Geography moved up from below the
           per-service breakdown to directly under the campaign control — where
           a SONG is listened to is a first-read answer on a release page, and
           at the bottom of a ~2,800px dossier it read as missing. Same
           section, same data; only its position changed. */
    renderReleaseGeoSection(vm, ctx)}

      ${/* optimize-16 U22: Discovery sits directly under Geography — both
           answer "who is finding this song, and where" from the song's own
           pages. */
    renderReleaseDiscoverySection(vm)}

      ${promoSection}

      ${perServiceSection}

      ${placementsSection}
    </div>`;
}
