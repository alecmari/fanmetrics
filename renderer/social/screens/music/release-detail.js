// screens/music/release-detail.js — PORT UNIT U-41, the Streaming release
// detail panels (MUSIC-CATALOG-REFINED.html:657-783).
//
// FIVE PANELS, in the artifact's own order:
//   1. header `.dhw`        — title + meta line + lifetime figure + artwork
//   2. stale banner         — `.errbanner` CAPTURE FAILED, real platforms/date
//   3. chart panel          — PER WEEK / TOTAL × 7D / 30D / 3MO / LIFETIME
//   4. by-service panel     — TABLE / CHART, its OWN independent range select
//   5. capture cadence      — per-platform 60-day daily grid, Monday notches
//
// TWO STAGES, in this file, in this order (the step note's own instruction):
//   §A  ADAPTER CONCERNS — pure, exported, synchronous transforms over the
//       ALREADY-LOADED release VM (ctx.releaseDetailPage) and the ALREADY-
//       LOADED rail VM (ctx.musicRail). No `window.api`, no `await`, no DOM,
//       no wall clock. Every number below traces to one of those two payloads.
//   §B  THE VIEW — pure HTML strings over §A's output. No shaping, no
//       coercion, no fallback-invention: a shape §A could not build renders
//       its typed absent state instead.
//
// WHY NO NEW ADAPTER FILE: this unit's R: list is three files (release-detail
// .js, right-pane.js, 22-music-release.css) and every datum these panels need
// is ALREADY on the wire — `music/handlers.js`'s load() fetches the release
// detail VM and the rail VM (which is what seeds the U-08 dataset clock) on
// the same pass. A fourth round trip would be a regression, and a fourth file
// would be out of lane. §A is therefore the adapter, living beside the view it
// feeds, and is exported so it can be executed and asserted on its own.
//
// ── RECORDED DEVIATIONS (L1) ────────────────────────────────────────────────
// D-U41-1  "today" is the U-08 dataset clock (or, unseeded, the newest capture
//          date in THIS release's own series) — never the artifact's hardcoded
//          '2026-08-13' and never a wall clock. Same mandated correctness fix
//          02-PORT-MAP §U-40 defect 1 names by name.
// D-U41-2  Staleness is `svcStatus()`'s verdict on each platform's OWN last
//          capture (via ctx.musicRail.platforms), not the artifact's literal
//          STALE=['youtube','soundcloud'] list; the banner prints that
//          platform's real last-capture date rather than the literal "May 25".
// D-U41-3  The artifact's two native `<select>`s become U-11's dropdown engine
//          (`select()`), per the campaign's no-native-select law. Same four
//          options, same values, same independence.
// D-U41-4  The artifact's inert `add` span (the miss pattern) becomes a REAL
//          door — a ⓘ popover naming where that field is entered — because a
//          control that looks clickable and does nothing is a defect this
//          codebase already has a ledger for. Copy of the miss line itself is
//          byte-identical. (Rendered by right-pane.js; the pop key is
//          registered here so both panes share one registry call.)
// D-U41-5  The chart is drawn by the SHARED chart engine (components/charts.js
//          lineChart) rather than the artifact's hand-rolled 640×180 SVG, so it
//          inherits the product's axis/hover/gap/keyboard contract. Geometry
//          reads the same; the honesty layer is strictly stronger.
// D-U41-6  CONTRADICTION-3 / CQ-2 disposition, applied: the by-service TOTAL
//          row renders as the artifact draws it AND carries a VISIBLE
//          orientation label plus its own ⓘ. "Explicitly labelled" means on the
//          canvas, not only inside the popover (the exact finding the U-40
//          re-verify raised against the rail footer).
//
// ── PARKED, TYPED ABSENT (S1/S5) ────────────────────────────────────────────
// SD-U41-1 The cadence grid is derived from THIS release's own per-platform
//          capture instants (chart.dates × series.measured[]). The artifact
//          draws a 60-day grid over ALL captures for the platform, which would
//          need a per-day capture set the coverage read model does not expose
//          (`v2:coverage:load` returns daysWithSnapshots / missingDays COUNTS
//          only — electron/v2/read-models/coverage-read-model.js:306). A
//          release with no measured[] flags renders the typed absent note, not
//          an empty grid that would read as "captured nothing".

import { vtName } from '../../core/view-transitions.js';
import { escapeHtml, resolveArtworkUrl, getPlatformMeta } from '../../lib.js';
import { coverSlot } from '../../cover-slots.js';
import { exact, compact, dspRaw } from '../../adapters/_shared/format.js';
import { absentInline, noData } from '../../components/absence.js';
import { select } from '../../components/controls.js';
import { lineChart, niceAxis } from '../../components/charts.js';
import { chartTable } from '../../components/chart-table.js';
import { sparkLine } from '../../components/charts-svg.js';
import { platformColor, platformMark } from '../../components/platform.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../components/popover-content.js';
import {
  DAY_MS, toIsoDate, dnum, isoOf, datasetDate, newestDate,
} from '../../adapters/_shared/dataset-clock.js';
// U15 (2026-09-24 optimize-16): event markers on the PER WEEK / TOTAL chart.
// isoDay is the chart engine's own date reader (so a marker and the hover
// agree on a day); the Journal feed is an INJECTED source (U10 plugs it in).
import { isoDay } from '../../components/chart-dates.js';
import { peekJournalMarkers } from '../../components/chart-marker-sources.js';

// ════════════════════════════════════════════════════════════════════════════
// §A — ADAPTER CONCERNS (pure, synchronous, exported)
// ════════════════════════════════════════════════════════════════════════════

/**
 * The four ranges, contract-verbatim in label and value.
 * 3MO is 92 days — the register W3 denominator, not "3 × 30".
 */
export const RELEASE_RANGES = Object.freeze([
  { value: '7d', label: '7d', days: 7, phrase: '7 days' },
  { value: '30d', label: '30d', days: 30, phrase: '30 days' },
  { value: '3m', label: '3mo', days: 92, phrase: '3 months' },
  { value: 'life', label: 'Lifetime', days: null, phrase: 'lifetime' },
]);

/** The chart's two metrics, contract-verbatim. */
export const CHART_METRICS = Object.freeze([
  { value: 'week', label: 'Per week' },
  { value: 'total', label: 'Total' },
]);

/** The by-service panel's two forms, contract-verbatim. */
export const SERVICE_VIEWS = Object.freeze([
  { value: 'table', label: 'Table' },
  { value: 'chart', label: 'Chart' },
]);

/** The cadence window, contract-verbatim (`last 60 days`). */
export const CADENCE_DAYS = 60;

function _range(value) {
  return RELEASE_RANGES.find((r) => r.value === value) || RELEASE_RANGES[3];
}

function _finite(v) {
  return (v == null || !Number.isFinite(Number(v))) ? null : Number(v);
}

/**
 * weekStartOf(iso) → the Monday of the UTC week containing `iso`, or null.
 * Monday-anchored because the artifact's cadence axis notches Mondays and its
 * readout reads "WEEK OF <date>"; one week definition serves both.
 */
export function weekStartOf(iso) {
  const ms = dnum(iso);
  if (ms === null) return null;
  const dow = new Date(ms).getUTCDay();       // 0=Sun … 6=Sat
  return isoOf(ms - ((dow + 6) % 7) * DAY_MS); // back up to Monday
}

/**
 * buildCaptureGrid(vm) → the one raw read of the release VM's capture matrix.
 *
 *   { dates: ISO[], platforms: [{ platformKey, name, points, measured }] }
 *
 * Source is `vm.sparkChart` — the FULL, unwindowed, all-platform series the
 * screen adapter already bakes ({hasData, dates, series}); the panels below do
 * their OWN windowing so the two range selectors are genuinely independent of
 * each other AND of the dossier's range (acceptance (c)).
 *
 * Empty (never null-shaped): a release with no capture history returns
 * `{ dates: [], platforms: [] }` and every consumer renders absent.
 */
export function buildCaptureGrid(vm) {
  const sc = vm && vm.sparkChart;
  const rawDates = (sc && Array.isArray(sc.dates)) ? sc.dates : [];
  const rawSeries = (sc && Array.isArray(sc.series)) ? sc.series : [];
  const dates = rawDates.map(toIsoDate);
  const platforms = rawSeries
    .filter((s) => s && s.platformKey)
    .map((s) => ({
      platformKey: String(s.platformKey),
      name: s.name || getPlatformMeta(s.platformKey).name,
      points: Array.isArray(s.points) ? s.points.map(_finite) : [],
      measured: Array.isArray(s.measured) ? s.measured.map((m) => m === true) : [],
    }));
  return { dates, platforms };
}

/**
 * buildWeeklySeries(grid) → the artifact's `weekly_cum`, honestly derived.
 *
 *   { weeks: [{ week, total, delta, byPlatform: { key: number|null } }] }
 *
 * One point per CAPTURED WEEK — the last capture instant inside that week —
 * so "N captured weeks" is a true statement about the axis. `total` is the
 * cross-platform cumulative with each platform at its latest reading; `delta`
 * is the like-for-like gain over each platform's previous reading, clamped at
 * 0 per platform (a stream count cannot fall; a backwards step is a
 * re-capture artifact). The first week has no prior reading, so its delta is
 * null — a baseline, not a gain.
 *
 * Deltas are computed over the FULL history and only THEN windowed, so the
 * first visible week of a 30D window is differenced against the real week
 * before it rather than against nothing.
 *
 * 2026-09-24 optimize-16 (item 24), additive per-week fields:
 *   spanWeeks — how many calendar weeks `delta` covers: 1 when the previous
 *               captured week is the week before, N after an N-1 week capture
 *               gap (the gain is real but spread over the gap), null for the
 *               first (baseline) week.
 *   capturedAt — the ISO day of the last capture inside the week.
 *   partial   — true only for the FINAL week, when its last capture falls
 *               before that week's Sunday: the week is still being measured,
 *               so its gain so far is not a finished week's figure.
 */
export function buildWeeklySeries(grid) {
  const dates = (grid && Array.isArray(grid.dates)) ? grid.dates : [];
  const platforms = (grid && Array.isArray(grid.platforms)) ? grid.platforms : [];
  if (!dates.length || !platforms.length) return { weeks: [] };

  // Last capture index per ISO week, in week order.
  const lastIdx = new Map();
  for (let i = 0; i < dates.length; i += 1) {
    const wk = weekStartOf(dates[i]);
    if (wk === null) continue;
    lastIdx.set(wk, i);
  }
  const weekKeys = [...lastIdx.keys()].sort();

  // Services are captured on different days, so one capture instant rarely
  // carries every platform. The gain is therefore measured LIKE-FOR-LIKE:
  // each platform is differenced against its own previous reading, and only
  // platforms read in both weeks contribute. The first reading of a platform
  // is a baseline, never a gain — differencing it against nothing used to
  // chart a release's whole lifetime as one week's streams.
  const weeks = [];
  const lastSeen = new Map(); // platformKey → last cumulative reading
  let prevWeekMs = null;
  for (const wk of weekKeys) {
    const i = lastIdx.get(wk);
    let total = null;
    let delta = null;
    const byPlatform = {};
    for (const p of platforms) {
      const v = i < p.points.length ? p.points[i] : null;
      byPlatform[p.platformKey] = v;
      if (v === null) continue;
      const prev = lastSeen.get(p.platformKey);
      // A stream count cannot fall; a backwards step is a re-capture artifact.
      if (prev !== undefined) delta = (delta === null ? 0 : delta) + Math.max(0, v - prev);
      lastSeen.set(p.platformKey, v);
    }
    // The cumulative total holds each platform at its latest reading, so a
    // week that only captured one service does not saw-tooth the line down.
    // Nothing read yet (no platform ever reported) stays null, never 0.
    const read = platforms.some((p) => byPlatform[p.platformKey] !== null);
    if (read) for (const v of lastSeen.values()) total = (total === null ? 0 : total) + v;
    const weekMs = dnum(wk);
    const spanWeeks = (prevWeekMs === null || weekMs === null)
      ? null
      : Math.max(1, Math.round((weekMs - prevWeekMs) / (7 * DAY_MS)));
    prevWeekMs = weekMs;
    weeks.push({ week: wk, total, delta, byPlatform, spanWeeks, capturedAt: dates[i] || null, partial: false });
  }
  // The final captured week is in progress when its last capture is not its
  // Sunday — measured against the data itself, never a wall clock.
  const last = weeks[weeks.length - 1];
  if (last) {
    const wkMs = dnum(last.week);
    const capMs = dnum(last.capturedAt);
    if (wkMs !== null && capMs !== null && capMs < wkMs + 6 * DAY_MS) last.partial = true;
  }
  return { weeks };
}

/**
 * windowEnd(grid) → the ISO day every range is measured back from.
 *
 * The U-08 dataset clock first (D-U41-1); if it is unseeded — the rail's one
 * sync read failed, so nothing has observed a capture date this session — this
 * release's OWN newest capture date. Never a wall clock, never a literal, and
 * null when there is genuinely nothing to measure from.
 */
export function windowEnd(grid) {
  const clock = datasetDate();
  if (clock) return clock;
  return newestDate((grid && Array.isArray(grid.dates)) ? grid.dates : []);
}

/**
 * clipWeeks(weeks, rangeValue, endIso) → the visible slice.
 * LIFETIME imposes no bound. A range with no measurable end returns everything
 * it has AND says so (`bounded: false`), so the view never prints a window
 * label over an unwindowed series.
 */
export function clipWeeks(weeks, rangeValue, endIso) {
  const list = Array.isArray(weeks) ? weeks : [];
  const r = _range(rangeValue);
  if (r.days === null) return { weeks: list, bounded: true };
  const end = dnum(endIso);
  if (end === null) return { weeks: list, bounded: false };
  const cut = end - r.days * DAY_MS;
  return { weeks: list.filter((w) => { const ms = dnum(w.week); return ms !== null && ms >= cut; }), bounded: true };
}

/**
 * buildChartVM(vm, { metric, range }) → the chart panel's whole shape.
 *
 *   { points: number[], labels: string[], weeks: [...], count, metric, range,
 *     hasLine: boolean, yMax, yTicks }
 *
 * `hasLine` is the artifact's own `weeks.length >= 2` gate: one capture is not
 * a line, and drawing one would claim a trajectory that was never measured.
 */
export function buildChartVM(vm, { metric = 'week', range = 'life' } = {}) {
  const grid = buildCaptureGrid(vm);
  const { weeks: allWeeks } = buildWeeklySeries(grid);
  const end = windowEnd(grid);
  const { weeks, bounded } = clipWeeks(allWeeks, range, end);
  const m = metric === 'total' ? 'total' : 'week';
  // Item 24: on the PER WEEK metric a gain that spans a capture gap is drawn as
  // its per-week AVERAGE (never as one week's spike), and an in-progress final
  // week is not drawn at all (its gain so far is not a finished week — it used
  // to plot as a final "0"). Both stay in the table, labelled. The cumulative
  // metric is unaffected: a running total is true at any instant.
  const perWeek = (w) => {
    if (w.delta === null) return null;
    return w.spanWeeks > 1 ? Math.round(w.delta / w.spanWeeks) : w.delta;
  };
  const tablePoints = weeks.map((w) => (m === 'total' ? w.total : perWeek(w)));
  const points = weeks.map((w, i) => (m === 'week' && w.partial ? null : tablePoints[i]));
  const finite = points.filter((v) => v !== null);
  const gapWeeks = m === 'week' ? weeks.filter((w) => w.delta !== null && w.spanWeeks > 1).length : 0;
  const lastWeek = weeks[weeks.length - 1] || null;
  const partialWeek = m === 'week' && lastWeek && lastWeek.partial ? lastWeek : null;
  const axis = finite.length ? niceAxis(Math.max(...finite, 1), 4) : { yMax: 0, yTicks: [] };
  return {
    weeks,
    points,
    labels: weeks.map((w) => w.week),
    // Item 24: the table route carries every week (partial included) with a
    // label that names its span or its in-progress state.
    tablePoints,
    tableLabels: weeks.map((w) => {
      const d = dspRaw(w.week);
      if (m === 'week' && w.partial) return `${d} (in progress, so far)`;
      if (m === 'week' && w.delta !== null && w.spanWeeks > 1) return `${d} (avg/week over ${w.spanWeeks} weeks)`;
      return d;
    }),
    gapWeeks,
    partialWeek: partialWeek ? { week: partialWeek.week, soFar: partialWeek.delta } : null,
    count: weeks.length,
    metric: m,
    range: _range(range).value,
    bounded,
    hasLine: weeks.length >= 2 && finite.length >= 2,
    yMax: axis.yMax,
    yTicks: axis.yTicks,
  };
}

// ── U15 · EVENT MARKERS (2026-09-24 optimize-16) ────────────────────────────
// What else happened to this release, on the chart's own weeks. Every marker
// is read off data already on the page — nothing is fetched here:
//   · accepted pitches — `vm.placements` (pitch submissions matched to this
//     release by title, already loaded by release/adapter.js). The day is the
//     pitch's own resolved date; a row whose date is relative ("a year ago")
//     or blank has no day on record and is left off, never guessed.
//   · linked posts — `vm.attribution.linkedPosts`, when a row carries an ISO
//     `publishedAt` (the adapter forwards only a display label today, and the
//     store holds zero live links; the markers light up once it does).
//   · journal notes — whatever chart-marker-sources.js has primed for this
//     artist (U10's Journal plugs in there); null (never read) draws nothing.
// Each marker is pinned onto its own week's point (`at`), the hover card
// states the real day.
const _MON_IDX = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** 'YYYY-MM-DD' from an ISO day/timestamp or a "Oct 06, 2025" day; else null. */
export function parseMarkerDay(value) {
  const iso = isoDay(typeof value === 'string' ? value : '');
  if (iso) return iso;
  const m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(String(value == null ? '' : value).trim());
  if (!m) return null;
  const mon = _MON_IDX[m[1].toLowerCase()];
  const day = Number(m[2]);
  if (mon === undefined || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(Number(m[3]), mon, day));
  if (d.getUTCMonth() !== mon) return null; // "Feb 31" is not a day
  return d.toISOString().slice(0, 10);
}

/**
 * buildReleaseEvents(vm, { accountId, from, to }) →
 *   { events: [{ date, at, kind, label }], undated: number }
 * `undated` counts accepted pitches with no readable day (stated, not drawn).
 */
export function buildReleaseEvents(vm, { accountId = null, from = null, to = null } = {}) {
  const events = [];
  const seen = new Set();
  let undated = 0;
  const push = (date, kind, label) => {
    const key = `${date}|${kind}|${label}`;
    if (seen.has(key)) return; // the pitch store carries exact duplicate rows
    seen.add(key);
    events.push({ date, at: weekStartOf(date) || date, kind, label });
  };
  for (const p of (vm && Array.isArray(vm.placements) ? vm.placements : [])) {
    if (!p || p.statusLabel !== 'accepted') continue;
    const day = parseMarkerDay(p.dateResolved);
    if (!day) { undated += 1; continue; }
    const who = [p.playlistName && p.playlistName !== '—' ? p.playlistName : null, p.curatorName || null]
      .filter(Boolean).join(' · ');
    push(day, 'pitch', who || 'Accepted pitch');
  }
  const linked = vm && vm.attribution && Array.isArray(vm.attribution.linkedPosts) ? vm.attribution.linkedPosts : [];
  for (const lp of linked) {
    const day = isoDay(lp && lp.publishedAt);
    if (day) push(day, 'post', lp.snippet || 'Linked post');
  }
  // optimize-16 fix-loop B: capture-recorded events (release/adapter.js
  // `captureMarkers`, shaped by capture-extras-adapter). An Apple milestone
  // card draws as a Milestone; a dated playlist row draws as "On a playlist"
  // and keeps its "First seen on …" label — the date is a first sighting, not
  // an add. Labels are raw here and escaped by the chart's marker layer.
  const CAPTURE_KIND = { milestone: 'milestone', 'playlist-add': 'playlist-seen' };
  for (const m of (vm && Array.isArray(vm.captureMarkers) ? vm.captureMarkers : [])) {
    const day = isoDay(m && m.date);
    const kind = m && CAPTURE_KIND[m.kind];
    if (day && kind) push(day, kind, m.label || (kind === 'milestone' ? 'Milestone' : 'Playlist'));
  }
  const notes = accountId ? peekJournalMarkers(accountId, from, to) : null;
  for (const n of (Array.isArray(notes) ? notes : [])) {
    const day = isoDay(n.date);
    if (day) push(day, 'note', n.label || 'Note');
  }
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { events, undated };
}

/**
 * buildServiceRows(vm, railVm) → the by-service TABLE rows + the TOTAL.
 *
 * H-12 CAPABILITY DOCTRINE, applied exactly as the port map words it: a
 * platform with no data for this release gets NO ROW — not a dash, not a zero,
 * not a dimmed placeholder. Presence is decided by `vm.table` (the read model's
 * own per-platform rows for THIS release); a platform absent there is absent
 * here.
 *
 *   { rows: [{ platformKey, name, lifetime, lifetimeLabel, share, barPct,
 *              spark, stale, staleLabel, source }],
 *     total: { label, exact } | null, maxLifetime }
 */
export function buildServiceRows(vm, railVm) {
  const grid = buildCaptureGrid(vm);
  const { weeks } = buildWeeklySeries(grid);
  const tableRows = (vm && Array.isArray(vm.table)) ? vm.table : [];
  const staleMap = _staleMap(railVm);

  const lastOf = (key) => {
    for (let i = weeks.length - 1; i >= 0; i -= 1) {
      const v = weeks[i].byPlatform[key];
      if (v !== null && v !== undefined) return v;
    }
    return null;
  };

  const rows = tableRows
    .filter((r) => r && r.platformKey)
    .map((r) => {
      const key = String(r.platformKey);
      const lifetime = lastOf(key);
      const stale = staleMap.get(key) || null;
      // 20 points is the artifact's own per-row spark tail (`sw.slice(-20)`).
      const tail = weeks.slice(-20)
        .map((w) => w.byPlatform[key])
        .filter((v) => v !== null && v !== undefined);
      return {
        platformKey: key,
        name: r.name || getPlatformMeta(key).name,
        lifetime,
        lifetimeLabel: lifetime === null ? (r.total || null) : exact(lifetime),
        spark: tail,
        stale: !!stale,
        staleLabel: stale ? _staleLabel(stale) : null,
        source: r.source || null,
      };
    })
    .sort((a, b) => (b.lifetime === null ? -Infinity : b.lifetime) - (a.lifetime === null ? -Infinity : a.lifetime));

  const known = rows.map((r) => r.lifetime).filter((v) => v !== null);
  const maxLifetime = known.length ? Math.max(...known) : null;
  const sum = known.length ? known.reduce((a, b) => a + b, 0) : null;

  for (const row of rows) {
    row.share = (row.lifetime !== null && sum) ? Math.round((100 * row.lifetime) / sum) : null;
    // A196 (DATA-HONESTY). Integer rounding printed a flat "0%" beside Pandora
    // (355 streams, 0.43%) and SoundCloud (110 streams, 0.13%) — services the
    // screen has real captured figures for, on the same row that prints those
    // figures. "0%" is a measured claim of no contribution; the truth is a
    // contribution below the printed resolution. The visible shares also summed
    // to 99%, which is the same defect seen from the other end. A share the
    // screen HAS data for is floored to "<1%" rather than rounded to zero.
    const exactPct = (row.lifetime !== null && sum) ? (100 * row.lifetime) / sum : null;
    row.shareLabel = row.share === null
      ? null
      : ((row.share === 0 && exactPct > 0) ? '<1%' : `${row.share}%`);
    row.barPct = (row.lifetime !== null && maxLifetime)
      ? Math.max(2, (100 * row.lifetime) / maxLifetime)
      : null;
  }

  // The TOTAL is the read model's OWN rolled-up row where it exists (never a
  // renderer-side re-addition of numbers the read model already rolled up);
  // the summed fallback only fires when the read model shipped no total row.
  const totalRow = (vm && vm.total && vm.total.total) ? String(vm.total.total) : null;
  const total = totalRow
    ? { label: totalRow, fromReadModel: true }
    : (sum !== null ? { label: exact(sum), fromReadModel: false } : null);

  return { rows, total, maxLifetime };
}

/**
 * buildServiceChartVM(vm, railVm, { range }) → the by-service CHART lanes.
 * Its own range, windowed independently of the chart panel above it
 * (acceptance (c)). A lane needs ≥2 captured weeks inside the window to be a
 * line at all; a release where NO lane clears that renders the artifact's
 * "not enough per-service points in this range" note.
 */
export function buildServiceChartVM(vm, railVm, { range = 'life' } = {}) {
  const grid = buildCaptureGrid(vm);
  const { weeks: allWeeks } = buildWeeklySeries(grid);
  const end = windowEnd(grid);
  const { weeks } = clipWeeks(allWeeks, range, end);
  const present = new Set(((vm && Array.isArray(vm.table)) ? vm.table : [])
    .filter((r) => r && r.platformKey).map((r) => String(r.platformKey)));
  const staleMap = _staleMap(railVm);

  const lanes = grid.platforms
    .filter((p) => present.has(p.platformKey))
    .map((p) => {
      const points = weeks.map((w) => {
        const v = w.byPlatform[p.platformKey];
        return v === undefined ? null : v;
      });
      return {
        platformKey: p.platformKey,
        name: p.name,
        points,
        last: [...points].reverse().find((v) => v !== null) ?? null,
        stale: staleMap.has(p.platformKey),
      };
    })
    .filter((l) => l.points.filter((v) => v !== null).length > 1)
    .sort((a, b) => (b.last === null ? -Infinity : b.last) - (a.last === null ? -Infinity : a.last));

  const all = lanes.flatMap((l) => l.points).filter((v) => v !== null);
  const axis = all.length ? niceAxis(Math.max(...all, 1), 4) : { yMax: 0, yTicks: [] };
  return {
    lanes,
    labels: weeks.map((w) => w.week),
    range: _range(range).value,
    hasLanes: lanes.length > 0,
    yMax: axis.yMax,
    yTicks: axis.yTicks,
  };
}

/**
 * buildCadenceVM(vm, railVm) → the 60-day per-platform capture grid.
 *
 *   { lanes: [{ platformKey, name, stale, days: [{ iso, captured, monday }] }],
 *     axis: [{ iso, label, i }], days, endIso, available }
 *
 * `available` is false when NO platform carries measured[] flags — the read
 * model shipped a legacy payload with no per-capture provenance, and an
 * all-empty grid would read as "captured nothing" rather than "cannot tell".
 * SD-U41-1 records why this is derived from the release's own capture instants
 * rather than from `v2:coverage:load`.
 */
export function buildCadenceVM(vm, railVm) {
  const grid = buildCaptureGrid(vm);
  const endIso = windowEnd(grid);
  const present = new Set(((vm && Array.isArray(vm.table)) ? vm.table : [])
    .filter((r) => r && r.platformKey).map((r) => String(r.platformKey)));
  const staleMap = _staleMap(railVm);
  const anyMeasured = grid.platforms.some((p) => p.measured.some(Boolean));
  if (!endIso || !anyMeasured) {
    return { lanes: [], axis: [], days: CADENCE_DAYS, endIso, available: false };
  }

  const endMs = dnum(endIso);
  const startMs = endMs - (CADENCE_DAYS - 1) * DAY_MS;
  const dayList = [];
  for (let i = 0; i < CADENCE_DAYS; i += 1) {
    const iso = isoOf(startMs + i * DAY_MS);
    dayList.push({ iso, monday: new Date(startMs + i * DAY_MS).getUTCDay() === 1, i });
  }

  const lanes = grid.platforms
    .filter((p) => present.has(p.platformKey))
    .map((p) => {
      const captured = new Set();
      for (let i = 0; i < p.measured.length; i += 1) {
        if (p.measured[i] && grid.dates[i]) captured.add(grid.dates[i]);
      }
      return {
        platformKey: p.platformKey,
        name: p.name,
        stale: staleMap.has(p.platformKey),
        days: dayList.map((d) => ({ ...d, captured: captured.has(d.iso) })),
      };
    });

  const axis = dayList.filter((d) => d.monday).map((d) => ({
    iso: d.iso,
    i: d.i,
    label: `${Number(d.iso.slice(5, 7))}/${Number(d.iso.slice(8, 10))}`,
  }));

  return { lanes, axis, days: CADENCE_DAYS, endIso, available: lanes.length > 0 };
}

/**
 * buildStaleBanner(vm, railVm) → the `.errbanner` shape, or null.
 * Only platforms this RELEASE actually reports on AND that are behind on
 * capture (svcStatus ≠ ok) reach the banner — a service that never carried
 * this release is not "failing" on it.
 */
export function buildStaleBanner(vm, railVm) {
  const present = ((vm && Array.isArray(vm.table)) ? vm.table : [])
    .filter((r) => r && r.platformKey).map((r) => String(r.platformKey));
  const staleMap = _staleMap(railVm);
  const behind = present.filter((k) => staleMap.has(k)).map((k) => ({
    platformKey: k,
    name: getPlatformMeta(k).name,
    lastSyncedAt: staleMap.get(k).lastSyncedAt,
  }));
  if (!behind.length) return null;
  const oldest = behind
    .map((b) => b.lastSyncedAt)
    .filter(Boolean)
    .sort()[0] || null;
  return { platforms: behind, lastRun: oldest };
}

// Platforms the rail already graded as behind on capture, keyed for lookup.
function _staleMap(railVm) {
  const out = new Map();
  const list = (railVm && Array.isArray(railVm.platforms)) ? railVm.platforms : [];
  for (const p of list) {
    if (p && p.platformKey && p.status && p.status.cls !== 'ok') out.set(String(p.platformKey), p);
  }
  return out;
}

// "STALE · <that platform's real last capture>" — never the artifact's literal
// "MAY 25". Absent date → the bare word, which claims nothing about when.
function _staleLabel(p) {
  const iso = p && p.lastSyncedAt ? toIsoDate(p.lastSyncedAt) : null;
  return iso ? `STALE · ${dspRaw(iso)}` : 'STALE';
}

/**
 * releaseStatus(vm) → 'live' | 'unreleased' | 'nodata'.
 * The artifact's own three-way test, with its hardcoded date replaced by the
 * dataset clock (D-U41-1): a future release date can only be recognised as
 * future against a real "now" the dataset actually has.
 */
export function releaseStatus(vm) {
  const grid = buildCaptureGrid(vm);
  const { weeks } = buildWeeklySeries(grid);
  if (weeks.length > 1) return 'live';
  const today = windowEnd(grid) || datasetDate();
  const date = toIsoDate(vm && vm.releaseDate);
  if (date && today && date > today) return 'unreleased';
  return 'nodata';
}

// ── ⓘ registry (U-10). Registered at import time, once, like pop-keys.js. ────
registerPopKeys({
  'music:release-total': () => popKicker('Orientation total')
    + popBody('The sum of this release’s lifetime figure across every service that reported one.')
    + popMeta('Not a like-for-like measurement: the contributing captures are not simultaneous, and each service defines a stream differently. Use it to orient, not to compare against a single service’s number.'),

  'music:release-cadence': () => popKicker('Capture cadence')
    + popBody('One cell per day, per service, over the last 60 days of this dataset. A filled cell is a capture this release actually appeared in; notches mark Mondays.')
    + popMeta('Derived from this release’s own capture instants. A service with no capture provenance on record shows no lane at all rather than an empty one, because “nothing captured” and “cannot tell” are different facts.'),

  'music:release-add': () => popKicker('Not on file')
    + popBody('This field has never been captured or entered for this release, so there is nothing to show.')
    + popMeta('Catalogue identifiers arrive with an import (Connections → import a catalogue export) or with a service’s own metadata capture. Nothing here is inferred from the other fields.'),

  // B237 (POLISH ITER-1, L10 + RES-B RESIDUAL) — the top-right sync stamp's ⓘ
  // (release/view.js's `renderProvenanceStamp`). A PREFIX key: the rest of
  // the key is the release's own `releaseSources(vm)` list, `|`-joined by the
  // caller (right-pane.js exports the same function the caller uses, so the
  // stamp's ⓘ can never name a source the pane itself would not). This is
  // what the right pane's bare "Passive capture · Official API" line used to
  // state inline — it folds in here instead, so the route keeps one
  // provenance register rather than a stamp AND a second mono pair beside it.
  'music:release-provenance:': (rest) => {
    const sources = rest ? String(rest).split('|').filter(Boolean) : [];
    return popKicker('Sync & provenance')
      + popBody(sources.length
        ? `Captured through: ${sources.join(' · ')}.`
        : 'No capture source is on record for this release yet.')
      + popMeta('The date above is this release’s most recent capture across every reporting service that contributed to it — not one platform’s own sync clock.');
  },
});

// ════════════════════════════════════════════════════════════════════════════
// §B — THE VIEW
// ════════════════════════════════════════════════════════════════════════════

// The artifact identifies every service by its LOGO, not by its name in text
// (`plogo(k,…)` at :708 by-service rows, :451 chart legend, :770 cadence
// lanes, :826 signal rows). `platformMark` is this product's sanctioned
// equivalent — the real brand SVG where one is registered, the monogram chip
// otherwise — and the monogram carries only initials, so every site pairs the
// mark with an `.sr-only` name rather than dropping the name from the
// accessibility tree.
function _mark(platformKey, name, size) {
  return `${platformMark(platformKey, size)}<span class="sr-only">${escapeHtml(name)}</span>`;
}

function _why(key, aria) {
  return `<button type="button" class="whyq" data-action="pop" data-pop="${escapeHtml(key)}" aria-label="${escapeHtml(aria)}">ⓘ</button>`;
}

// The PER WEEK / TOTAL and TABLE / CHART pill pairs. Real <button>s (Enter and
// Space operate them natively) carrying the artifact's own dataset markers
// (`data-cm`, `data-sv`) beside the delegated action.
function _cmToggle(action, options, current, marker, groupLabel) {
  const chips = options.map((o) => `<button type="button" class="mrd-chip${o.value === current ? ' on' : ''}"`
    + ` data-action="${escapeHtml(action)}" data-value="${escapeHtml(o.value)}"`
    + ` ${escapeHtml(marker)}="${escapeHtml(o.value)}"`
    + ` aria-pressed="${o.value === current ? 'true' : 'false'}">${escapeHtml(o.label)}</button>`).join('');
  return `<span class="mrd-cmtoggle" role="group" aria-label="${escapeHtml(groupLabel)}">${chips}</span>`;
}

function _rangeSelect(action, current, ariaLabel) {
  return select(
    action,
    RELEASE_RANGES.map((r) => ({ value: r.value, label: r.label })),
    _range(current).value,
    { ariaLabel, size: 'sm' },
  );
}

// ── 0 · back-to-catalog wayfinding ───────────────────────────────────────────
// FR-14 (b) / pixel-verifier finding, 2026-08-18: opening a release used to
// read its "back" affordance off the topbar subbar's Catalog pill (release/
// view.js:152-166's own comment on renderEmpty() names this explicitly). The
// subbar retired for Music (FR-12/FR-13, owner ruling — the in-body `.mus-
// subnav` Streaming|Pitching xtabs is the canonical mode switch), and nothing
// replaced the escape hatch for a NORMALLY-FOUND release: the empty state
// (renderEmpty(), release/view.js:175) kept its "Back to catalog" button, but
// the calm/live release page never had one of its own — only the leftover
// `.mus-rail` list, which changes WHICH release is open, never returns to the
// catalog OVERVIEW.
//
// MUSIC-CATALOG-REFINED.html has no separate "release" xtabs state to port —
// its own `mode` only ever toggles Streaming/Pitching; opening a release is a
// `selId` change inside Streaming, and the rail (permanently visible on the
// left, `#rail`) IS the artifact's own way back — there is no dedicated
// button drawn anywhere in the file (`grep -c 'Back to' MUSIC-CATALOG-
// REFINED.html` → 0). The port's own `ctx.musicSection` model diverges from
// the artifact (a THIRD 'release' section that replaces the catalog OVERVIEW
// body outright, rather than a `selId` change within one 'catalog' mode), so
// the artifact genuinely lacks this state — CQ-FR14-1 below records it. This
// is the minimal honest wayfinding for the port's own model: the SAME action/
// label the artifact-faithful empty state already uses
// (`data-action="music-section-set" data-value="catalog"`, "Back to
// catalog"), reused verbatim rather than inventing new copy, placed once at
// the top of the composite release page so every reachable release state
// (calm/stale and live) carries it.
function _backToCatalog() {
  return `<div class="mrd-back">
    <button type="button" class="btn ghost xs" data-action="music-section-set" data-value="catalog">${'←'} Back to catalog</button>
  </div>`;
}

/* ── B204 (POLISH ITER-1, L06) · THE RELEASE HEADER'S COVER PLATE ────────────
   MEASURED BEFORE (rig/vl06.js @1440/1920/2000, `dossierCover:false`): the
   header rendered title + kicker + figure only, and the top-right of the plate
   was empty from x≈760 to x≈1030. MUSIC-CATALOG-REFINED at 1440 draws a
   113×113 cover plate at x=957 y=155 — so this was BELOW the mockup floor
   (FR-P4) as well as below DESIGN-STANDARD §9, which puts "cover-art-forward
   moments (release headers…)" inside the embellishment budget by name.

   The cause was one missing argument, not a missing element: `.mrd-art`
   existed but resolved through `resolveArtworkUrl(vm.artworkUrl)` with NO
   media cache, and lib.js's resolver returns null for every http(s) cover
   unless the cache it is handed has the warmed data: URL. Only a manually
   uploaded data: cover could ever appear. `ctx.mediaCache` — the same cache
   the rail, the catalog rows and the momentum cards already read — is now
   threaded through.

   The three honest states are the rail's own (rail.js `_art`, FR-P2 / §10),
   reused verbatim so one release cannot be typed two ways on two surfaces:
     · resolved + scheme-safe → the artwork;
     · nothing on record      → the terminal never-stored plate, with reason;
     · on record but the proxy failed → the terminal FAILED plate, whose reason
       says it is not the same as no cover having been stored;
     · in flight / not yet requested → a neutral plate with NO text. An
       in-flight cover must never render as a terminal one (B205's rule, which
       is why first paint here is silent rather than "no art"). */
// 154-6 A1: `sa-cover:` joins the gate — the app's OWN read-only cover
// resource scheme (electron/cover-protocol.js), served from the local cache.
const MRD_ART_SCHEME = /^(data:image\/|https:|sa-cover:)/i;
const MRD_ART_NEVER_REASON = 'No cover image is stored for this release.';
const MRD_ART_FAILED_REASON = 'A cover image is on record for this release, but the local proxy could not fetch it. '
  + 'This is not the same as no cover having been stored.';

/* The dossier VM's own `artworkUrl` is `raw.artworkUrl || null`
   (adapters/discography-adapter.js), which is null on EVERY album/EP parent —
   a group is a synthetic container the read model assembles and it carries no
   artwork of its own. The RAIL VM already resolves that case (A195: inherit
   the first member that has a cover) so the rail row for "The Daydreamer"
   renders real artwork while its own dossier header printed the terminal
   "no art" plate — measured on the rig: rail `img`, header `mrd-art--none`.
   One release typed two ways on two surfaces is exactly what §7/§10 forbid.
   The rail row for THIS release id is therefore the fallback. Nothing is
   invented: it is the same stored cover, resolved once, read by id. */
function _coverUrlFor(vm, ctx) {
  const own = typeof vm.artworkUrl === 'string' ? vm.artworkUrl : '';
  if (own) return own;
  const rail = (ctx && ctx.musicRail) || null;
  if (!rail) return '';
  const rows = [].concat(Array.isArray(rail.rows) ? rail.rows : [], Array.isArray(rail.empty) ? rail.empty : []);
  const hit = rows.find((r) => r && String(r.id) === String(vm.id));
  return (hit && typeof hit.artworkUrl === 'string' && hit.artworkUrl) ? hit.artworkUrl : '';
}

// 154-6 A1: a cover SLOT — one root element per branch, so a resolving cover
// repaints this art instead of the whole app.
function _cover(vm, ctx) {
  const cache = (ctx && ctx.mediaCache) || {};
  return coverSlot(_coverUrlFor(vm, ctx), () => _coverTile(vm, ctx, cache), cache);
}
function _coverTile(vm, ctx, cacheArg) {
  // U23 morph target: the release card's art lands here.
  const vt = vtName('release', vm && vm.id, 'art', 'detail');
  const cache = cacheArg || {};
  const raw = _coverUrlFor(vm, ctx);
  const resolved = resolveArtworkUrl(raw, cache);
  if (resolved && MRD_ART_SCHEME.test(resolved)) {
    return `<img class="mrd-art"${vt} src="${escapeHtml(resolved)}" alt="" loading="lazy" decoding="async">`;
  }
  if (!raw) {
    return `<span class="mrd-art mrd-art--none"${vt} title="${escapeHtml(MRD_ART_NEVER_REASON)}">no art</span>`;
  }
  const state = raw.startsWith('data:') ? 'error' : cache[raw];
  if (state === 'error') {
    return `<span class="mrd-art mrd-art--failed"${vt} title="${escapeHtml(MRD_ART_FAILED_REASON)}">no art</span>`;
  }
  return `<span class="mrd-art mrd-art--loading"${vt} aria-busy="true" title="Cover image is loading."></span>`;
}

// ── 1 · header ──────────────────────────────────────────────────────────────
// 1.6 W3 (B8): header bits are sentence case ("Album · 5 tracks"), never ALL CAPS.
function _sentence(v) {
  const t = String(v || '').trim().toLowerCase();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t; // upper-ok: sentence case first letter
}

function _header(vm, serviceCount, ctx) {
  const title = String(vm.title || 'Untitled release');
  const bits = [];
  if (vm.isGroup) {
    bits.push(_sentence(vm.typeLabel || 'Release'));
    bits.push(`${vm.memberCount} track${vm.memberCount === 1 ? '' : 's'}`);
  } else if (vm.releaseType) {
    bits.push(_sentence(vm.releaseType));
  }
  /* B236 (POLISH ITER-1, L10) · A BARE DASH IS NOT A TYPED ABSENCE.
     Measured before: "ALBUM · 5 TRACKS · — · 6 SERVICES" — a lone em-dash
     between two middots, which reads as a rendering glitch, not as a fact
     about this release (DESIGN-STANDARD §10: typed absence with the reason
     visible, never a bare glyph). The slot now names itself. It stays in the
     kicker's own mono-caps register, so no new type register is introduced. */
  bits.push(vm.releaseDate ? dspRaw(vm.releaseDate) : 'Release date not on file');
  bits.push(`${serviceCount} SERVICE${serviceCount === 1 ? '' : 'S'}`);

  const totalCell = (vm.total && vm.total.total) ? String(vm.total.total) : null;
  const figure = totalCell
    ? `<span class="v" title="${escapeHtml(totalCell)}">${escapeHtml(totalCell)}</span>`
    : `<span class="v">${absentInline('Lifetime streams', 'no service has reported a total for this release')}</span>`;
  const week = (vm.total && vm.total.week && vm.total.week !== '—')
    ? `<span class="mrd-delta mrd-delta--${escapeHtml(String(vm.total.weekTone || 'neutral'))}"${vm.total.weekTitle ? ` title="${escapeHtml(String(vm.total.weekTitle))}"` : ''}>${escapeHtml(String(vm.total.week))}</span>`
    : `<span class="mrd-delta">${absentInline('This week', 'no prior capture inside the window to compare against')}</span>`;

  const artHtml = _cover(vm, ctx);

  return `
    <div class="dhw mrd-head">
      <div class="dhl">
        <div class="mrd-title">
          <h2${vtName('release', vm && vm.id, 'title', 'detail')}>${escapeHtml(title)}</h2>
          <span class="mrd-meta">${escapeHtml(bits.join(' · '))}</span>
        </div>
        <div class="mrd-num">${figure}<span class="lbl">lifetime streams</span>${week}</div>
      </div>${artHtml}
    </div>`;
}

// ── 2 · stale banner ────────────────────────────────────────────────────────
function _banner(banner) {
  if (!banner) return '';
  const names = banner.platforms.map((p) => p.name).join(', ');
  const when = banner.lastRun ? ` — last successful run ${dspRaw(banner.lastRun)}` : '';
  return `
    <div class="errbanner mrd-errbanner" role="status">
      <span class="tag">Capture failed</span>
      <span class="msg">${escapeHtml(names + when)}</span>
      ${/* U3.5: retargeted from the old settings-plus-sub-section pair to the
           first-class Connections route. Connections stopped being a Settings
           sub-section, so that id no longer resolved and the click landed on
           Settings' default section instead of the screen the label names. */''}
      <button type="button" class="act" data-action="route" data-route="connections">OPEN CONNECTIONS →</button>
    </div>`;
}

/* ── B218 · A REAL TICK POLICY FOR THE WEEKLY AXIS (DESIGN-STANDARD §8) ──────
   The weekly charts on this screen hand lineChart one label per captured week
   (77 of them on the seeded release) and let the primitive's collision sweep
   decide which survive. That is not a policy: it is an accident of card width.
   At 1440 the survivors were 6; at 1920 the card is wider, the boxes stop
   colliding and all 12 of the previously-thinned labels come back — with
   strides of 13/12/13/9/9/5/5/6/5/5/6 weeks and mixed "Dec 9 2024" / "Feb 9"
   formats. §8 asks for intuitive intervals, so the interval is chosen here,
   from the calendar, and it does not move when the card resizes.

   _weeklyMonthLabels(isoLabels) → an array PARALLEL to isoLabels holding '' at
   every non-tick index and a month label at each major. Majors are the first
   captured week on or after each month boundary, stepping 1/2/3/6/12/24 months
   — the smallest step that keeps the count at or under `max` (6). Labels read
   "Mon" inside a single calendar year and "Mon ’YY" when the span crosses one,
   so the format never changes mid-axis. Tooltips are unaffected: the call
   sites pass the full per-week dates through `pointLabels`, which the hit
   targets prefer over `xLabels`. */
const _AXIS_MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function _weeklyMonthLabels(isoLabels, max = 6) {
  const iso = Array.isArray(isoLabels) ? isoLabels : [];
  const out = iso.map(() => '');
  const parsed = iso.map((s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    return m ? { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) } : null;
  });
  const idxOk = [];
  parsed.forEach((p, i) => { if (p) idxOk.push(i); });
  if (idxOk.length === 0) return out;
  if (idxOk.length <= max) { idxOk.forEach((i) => { out[i] = _tickLabel(parsed[i], parsed, idxOk); }); return out; }

  const first = parsed[idxOk[0]];
  const last = parsed[idxOk[idxOk.length - 1]];
  const spanMonths = (last.y - first.y) * 12 + (last.m - first.m);
  const STEPS = [1, 2, 3, 6, 12, 24];
  const step = STEPS.find((s) => Math.floor(spanMonths / s) + 1 <= max) || 24;

  // Anchor on the first captured week's month so the majors land on real
  // calendar boundaries the reader can name, then walk forward by `step`.
  const seen = new Set();
  const abs = (p) => p.y * 12 + p.m;
  const startAbs = abs(first);
  for (let k = 0; ; k += 1) {
    const target = startAbs + k * step;
    if (target > abs(last)) break;
    // first captured week whose month is at or after `target`
    const hit = idxOk.find((i) => abs(parsed[i]) >= target);
    if (hit === undefined) break;
    if (!seen.has(hit)) seen.add(hit);
  }
  const picks = [...seen];
  picks.forEach((i) => { out[i] = _tickLabel(parsed[i], parsed, idxOk); });
  return out;
}

function _tickLabel(p, parsed, idxOk) {
  const y0 = parsed[idxOk[0]].y;
  const y1 = parsed[idxOk[idxOk.length - 1]].y;
  const mon = _AXIS_MONS[p.m] || '';
  return y0 === y1 ? mon : `${mon} ’${String(p.y).slice(2)}`;
}

// ── 3 · chart panel ─────────────────────────────────────────────────────────
function _chartPanel(chartVm, evs = null) {
  const r = _range(chartVm.range);
  const head = `
    <div class="phead mrd-phead">
      ${_cmToggle('music-release-metric-set', CHART_METRICS, chartVm.metric, 'data-cm', 'Chart metric')}
      <span class="mrd-phead-r">
        <span class="kicker">${escapeHtml(`${chartVm.count} captured weeks`)}</span>
        ${_rangeSelect('music-release-range-set', chartVm.range, 'Chart range')}
      </span>
    </div>`;

  if (!chartVm.hasLine) {
    // Acceptance (e) — both strings byte-identical to the artifact.
    return `
      <div class="panel mrd-panel">${head}
        <div class="dashedpanel mrd-dashed">
          <div class="t">Not enough captured weeks in this range</div>
          <div class="s">${escapeHtml(`${chartVm.count} point${chartVm.count === 1 ? '' : 's'} in the last ${r.phrase} — widen the range to see a line.`)}</div>
        </div>
      </div>`;
  }

  const body = lineChart({
    series: [{
      name: chartVm.metric === 'total' ? 'Total' : 'Per week',
      platformKey: 'streams',
      points: chartVm.points,
    }],
    // B218: month-major axis (policy, not collision luck); full per-week dates
    // still reach the hover/keyboard readout through pointLabels.
    xLabels: _weeklyMonthLabels(chartVm.labels),
    pointLabels: chartVm.labels.map((iso) => dspRaw(iso)),
    // U15: the week each point stands for — joins this chart to the
    // by-service chart (linked hover) and places the event markers.
    dates: chartVm.labels,
    events: evs ? evs.events : [],
    yMax: chartVm.yMax,
    yTicks: chartVm.yTicks,
    yFmt: (v) => compact(v),
    height: 200,
    ariaLabel: chartVm.metric === 'total'
      ? 'Cumulative streams by captured week'
      : 'Streams gained per captured week',
    tipFmt: (v) => exact(v),
  });

  return `<div class="panel mrd-panel">${head}<div class="mrd-chart">${body}</div>`
    + _chartSentence(_releaseChartSentence(chartVm))
    + _chartSentence(_eventsSentence(evs, chartVm))
    // U3.3 (F-08): the exact-values route for this chart. Same `exact()`
    // formatter the tooltip uses, so the table and the readout can never
    // print the same week two different ways.
    + chartTable({
      series: [{
        name: chartVm.metric === 'total' ? 'Total' : 'Per week',
        points: chartVm.tablePoints || chartVm.points,
      }],
      pointLabels: chartVm.tableLabels || chartVm.labels.map((iso) => dspRaw(iso)),
      valueFmt: (v) => exact(v),
      rowHead: 'Week',
      caption: chartVm.metric === 'total'
        ? 'Cumulative streams by captured week'
        : 'Streams gained per captured week',
    })
    + '</div>';
}

/* ── B217 · THE SENTENCE EVERY CHART OWES (DESIGN-STANDARD §8) ───────────────
   "Every chart carries a standalone text description (factual or interpretive)
   — a chart without a sentence is unfinished." Three charts on this screen had
   none: the weekly release chart, the by-service chart and the capture-cadence
   matrix printed axis furniture and a mono kicker and nothing a reader could
   carry away. These sentences are strictly FACTUAL — every figure in them is
   read off the same VM the chart is drawn from, nothing is inferred, and a
   figure that is absent is simply not claimed. */
function _chartSentence(text) {
  return text ? `<p class="mrd-chartnote">${escapeHtml(text)}</p>` : '';
}

function _releaseChartSentence(chartVm) {
  if (!chartVm || !chartVm.hasLine) return '';
  const n = chartVm.count;
  const what = chartVm.metric === 'total' ? 'Cumulative streams' : 'Streams gained per week';
  const lastIdx = (() => {
    for (let i = chartVm.points.length - 1; i >= 0; i -= 1) {
      if (chartVm.points[i] !== null && chartVm.points[i] !== undefined) return i;
    }
    return -1;
  })();
  if (lastIdx < 0) return `${what} across ${n} captured week${n === 1 ? '' : 's'}.`;
  const when = dspRaw(chartVm.labels[lastIdx]);
  const val = exact(chartVm.points[lastIdx]);
  // Item 24: the "last" week named here is the last FINISHED one plotted; an
  // in-progress week is stated as such, and gap-spanning points are named.
  let text = `${what} across ${n} captured week${n === 1 ? '' : 's'}; the last full week `
    + `plotted (${when}) reads ${val}.`;
  const pw = chartVm.partialWeek;
  if (pw) {
    text += ` The week of ${dspRaw(pw.week)} is still in progress`
      + `${pw.soFar !== null && pw.soFar !== undefined ? ` (${exact(pw.soFar)} so far)` : ''} and is not plotted.`;
  }
  const g = chartVm.gapWeeks || 0;
  if (g > 0) {
    text += ` ${g} point${g === 1 ? ' follows' : 's follow'} a gap between captures, so ${g === 1 ? 'it shows' : 'they show'} `
      + 'the average per week across the gap.';
  }
  return text;
}

// U15: the markers' own sentence — what is on the axis, and what is not.
function _eventsSentence(evs, chartVm) {
  if (!evs) return '';
  const first = chartVm.labels[0] || null;
  const last = chartVm.labels[chartVm.labels.length - 1] || null;
  const inRange = evs.events.filter((e) => (!first || e.at >= first) && (!last || e.at <= last));
  const pitches = inRange.filter((e) => e.kind === 'pitch').length;
  const posts = inRange.filter((e) => e.kind === 'post').length;
  const notes = inRange.filter((e) => e.kind === 'note').length;
  const milestones = inRange.filter((e) => e.kind === 'milestone').length;
  const seen = inRange.filter((e) => e.kind === 'playlist-seen').length;
  const parts = [];
  if (pitches) parts.push(`${pitches} accepted pitch${pitches === 1 ? '' : 'es'}`);
  if (posts) parts.push(`${posts} linked post${posts === 1 ? '' : 's'}`);
  if (notes) parts.push(`${notes} note${notes === 1 ? '' : 's'}`);
  if (milestones) parts.push(`${milestones} milestone${milestones === 1 ? '' : 's'}`);
  if (seen) parts.push(`${seen} playlist${seen === 1 ? '' : 's'} (dated to when a capture first saw ${seen === 1 ? 'it' : 'them'})`);
  let text = parts.length ? `Marked on the axis: ${parts.join(', ')} — hover a mark for the day.` : '';
  if (evs.undated) {
    text += `${text ? ' ' : ''}${evs.undated} accepted pitch${evs.undated === 1 ? ' has' : 'es have'} no resolved date on record, so ${evs.undated === 1 ? 'it is' : 'they are'} not marked.`;
  }
  return text;
}

// ── 4 · by-service panel ────────────────────────────────────────────────────
function _serviceRow(row) {
  const bar = row.barPct === null
    ? ''
    : `<span class="mrd-vb" style="width:${row.barPct.toFixed(1)}%" aria-hidden="true"></span>`;
  const spark = row.spark.length > 1
    ? sparkLine(row.spark, 100, 15, platformColor(row.platformKey))
    : '';
  const share = row.share === null
    ? `<span class="mrd-share">${absentInline('Share', 'this service has no captured lifetime figure for this release')}</span>`
    : `<span class="mrd-share">${escapeHtml(row.shareLabel || `${row.share}%`)}</span>`;
  const value = row.lifetimeLabel
    ? `<span class="n" title="${escapeHtml(row.lifetimeLabel)}">${escapeHtml(row.lifetimeLabel)}</span>`
    : `<span class="n">${absentInline('Lifetime', 'no capture for this service on this release')}</span>`;
  const stale = row.staleLabel
    ? `<span class="stmark">${escapeHtml(row.staleLabel)}</span>`
    : '';
  return `
    <div class="svc-row mrd-svc-row${row.stale ? ' stale' : ''}">
      ${bar}
      <span class="mrd-svc-name">${_mark(row.platformKey, row.name, 16)}${stale}</span>
      <span class="mrd-svc-mid">${spark}${share}</span>
      ${value}
    </div>`;
}

function _serviceTotal(total) {
  if (!total) return '';
  // D-U41-6 / CONTRADICTION-3: the sum ships as the artifact draws it AND
  // carries a VISIBLE orientation label — not only popover copy.
  return `
    <div class="svc-total mrd-svc-total">
      <span>Total</span>
      <span class="mrd-orient">Orientation total · services not summed like-for-like ${_why('music:release-total', 'How this total is composed')}</span>
      <span class="mono" title="${escapeHtml(total.label)}">${escapeHtml(total.label)}</span>
    </div>`;
}

function _serviceChart(svcVm) {
  if (!svcVm.hasLanes) {
    return `<div class="tlnote mrd-tlnote">not enough per-service points in this range — widen the range above</div>`;
  }
  const body = lineChart({
    series: svcVm.lanes.map((l) => ({
      name: l.name,
      platform: l.platformKey,
      points: l.points,
      dash: l.stale,
    })),
    xLabels: _weeklyMonthLabels(svcVm.labels),
    pointLabels: svcVm.labels.map((iso) => dspRaw(iso)),
    dates: svcVm.labels, // U15: linked hover with the PER WEEK / TOTAL chart
    yMax: svcVm.yMax,
    yTicks: svcVm.yTicks,
    yFmt: (v) => compact(v),
    height: 210,
    ariaLabel: 'Cumulative streams over time, per service',
    tipFmt: (v) => exact(v),
  });
  // The artifact's own legend (`:450-452`): the service's LOGO and the last
  // value its lane actually reached, with `data-svleg` on the value span where
  // the artifact puts it.
  const legendHtml = svcVm.lanes.map((l) => `
    <span class="mrd-svleg${l.stale ? ' stale' : ''}">
      ${_mark(l.platformKey, l.name, 14)}
      <span class="mono mrd-svleg-v" data-svleg="${escapeHtml(l.platformKey)}">${l.last === null
        ? absentInline('Latest', 'no captured point for this service inside the range')
        : escapeHtml(compact(l.last))}</span>
    </span>`).join('');
  // Contract `:454`, verbatim — the caption that explains the dashing and the
  // hover, without which the dashed lanes are an unexplained visual state.
  const note = '<div class="tlnote mrd-tlnote">cumulative per service · dashed = capture stopped (line ends at last good run) · hover a week to read every service at that point</div>';
  // B217 — the by-service chart's own factual sentence (see _chartSentence).
  const n = svcVm.lanes.length;
  const weeks = svcVm.labels.length;
  const sentence = _chartSentence(
    `${n} service${n === 1 ? '' : 's'} with two or more captured weeks in this range, `
    + `across ${weeks} captured week${weeks === 1 ? '' : 's'}`
    + (svcVm.labels.length
      ? ` (${dspRaw(svcVm.labels[0])} → ${dspRaw(svcVm.labels[svcVm.labels.length - 1])}).`
      : '.'),
  );
  return `<div class="mrd-svchart">${body}<div class="mrd-svlegs">${legendHtml}</div>${sentence}${note}${chartTable({
    series: svcVm.lanes.map((l) => ({ name: l.name, points: l.points })),
    pointLabels: svcVm.labels.map((iso) => dspRaw(iso)),
    valueFmt: (v) => exact(v),
    rowHead: 'Week',
    caption: 'Cumulative streams per service, by captured week',
  })}</div>`;
}

function _servicePanel(svc, svcChartVm, view, range) {
  const rangeCtl = view === 'chart'
    ? _rangeSelect('music-release-svc-range-set', range, 'By-service range')
    : '';
  const head = `
    <div class="phead mrd-phead">
      <span class="kicker">${escapeHtml(`By service — ${view === 'table' ? 'lifetime' : 'total over time'}`)}</span>
      <span class="mrd-phead-r">
        ${rangeCtl}
        ${_cmToggle('music-release-svc-view-set', SERVICE_VIEWS, view, 'data-sv', 'By-service form')}
      </span>
    </div>`;

  // H-12: a platform with no data for this release emits NO ROW. When NOTHING
  // reported, the panel says so once rather than drawing an empty table.
  if (!svc.rows.length) {
    return `<div class="panel mrd-panel">${head}
      ${noData('No service has reported on this release', 'Nothing has been captured for it yet, so there is nothing to break down by service.')}
    </div>`;
  }

  const body = view === 'table'
    ? svc.rows.map(_serviceRow).join('') + _serviceTotal(svc.total)
    : _serviceChart(svcChartVm);

  return `<div class="panel mrd-panel">${head}${body}</div>`;
}

// ── 5 · capture cadence ─────────────────────────────────────────────────────
function _cadencePanel(cad) {
  const head = `
    <div class="phead mrd-phead">
      <span class="kicker">Capture cadence — last 60 days ${_why('music:release-cadence', 'How the cadence grid is built')}</span>
      <span class="kicker">notch = Monday</span>
    </div>`;

  if (!cad.available) {
    return `<div class="panel mrd-panel">${head}
      ${noData('No capture cadence on record', 'This release’s services carry no per-capture provenance, so which days were captured cannot be told apart from which were not.')}
    </div>`;
  }

  const CW = 560;
  const cw = CW / cad.days;
  const lanes = cad.lanes.map((lane) => {
    const cells = lane.days.map((d) => {
      const x = (d.i * cw + 1).toFixed(1);
      const notch = d.monday
        ? `<line x1="${(d.i * cw).toFixed(1)}" x2="${(d.i * cw).toFixed(1)}" y1="-3" y2="15" stroke="var(--rule)" stroke-width="1"/>`
        : '';
      return `${notch}<rect x="${x}" y="0" width="${(cw - 2.4).toFixed(1)}" height="12" rx="1.2" class="mrd-cad-cell${d.captured ? ' on' : ''}"><title>${escapeHtml(`${d.iso} · ${d.captured ? 'captured' : 'no capture'}`)}</title></rect>`;
    }).join('');
    /* B219 (DESIGN-STANDARD §5, "never colour-only"): the row's identity used
       to be a 15px favicon and a screen-reader-only name — colour + icon and
       nothing a sighted reader can read, on six near-identical dot rows. The
       platform NAME now prints beside the mark, which is the second,
       non-chromatic channel §5 requires. `_mark`'s `.sr-only` twin would then
       double-announce it, so this row uses the mark alone plus real text. */
    return `
      <div class="cad-lane mrd-cad-lane${lane.stale ? ' stale' : ''}">
        <span class="nm">${platformMark(lane.platformKey, 15)}<span class="mrd-cad-nm">${escapeHtml(lane.name)}</span>${lane.stale ? '<span class="st">Stale</span>' : ''}</span>
        <svg width="100%" viewBox="-1 -3 ${CW + 2} 18" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(`${lane.name} capture days, last ${cad.days} days`)}">${cells}</svg>
      </div>`;
  }).join('');

  const axis = cad.axis.map((a) => `<text x="${(a.i * cw).toFixed(1)}" y="8" class="mrd-cad-ax">${escapeHtml(a.label)}</text>`).join('');

  // B219 / B217 — the matrix's own factual sentence. Marks are counted off the
  // same lanes the grid draws, so the number can never disagree with the dots.
  const captured = cad.lanes.reduce((n, l) => n + l.days.filter((d) => d.captured).length, 0);
  const sentence = _chartSentence(
    `Each mark is one capture: ${exact(captured)} across ${cad.lanes.length} `
    + `service${cad.lanes.length === 1 ? '' : 's'} over the last ${cad.days} days. `
    + 'Mondays are notched.',
  );

  return `<div class="panel mrd-panel">${head}
    <div class="mrd-cad">${lanes}
      <div class="cad-axis mrd-cad-axis"><span></span><svg width="100%" viewBox="-1 0 ${CW + 2} 10" preserveAspectRatio="none" data-chart-fit="1" aria-hidden="true">${axis}</svg></div>
    </div>
    ${sentence}
  </div>`;
}

// ── D-06 · RELEASE LIFT — the gap surface that names its missing read model ──
//
// W6 fix (W-9). Port map §4 D-06: `electron/v2/read-models/stream-lift.js` is
// FULLY ORPHANED — no IPC channel, no caller anywhere — so release-impact
// figures on this screen "render typed absent naming it". Before this fix the
// screen rendered NOTHING for release lift, which is a silent omission: every
// other gap surface in the port (D-01, D-02, D-03, D-05, D-07 … ) states its
// gap and names the model behind it, and a reader cannot tell a missing panel
// from a panel that had nothing to say.
//
// Two things this panel must NOT do, both ruled in the port map:
//   · it must not substitute `v2.correlation.impactWindow` — that is a
//     DIFFERENT statistic, and swapping one for the other is the substitution
//     D-06 exists to forbid;
//   · it must not print a zero, a placeholder series, or an "awaiting data"
//     shrug. Nothing was read, so nothing is claimed about this release.
function _liftPanel() {
  const head = `
    <div class="phead mrd-phead">
      <span class="kicker">Release lift</span>
      <span class="kicker">no read model in this build</span>
    </div>`;
  /* B221 / G-P8 (POLISH ITER-1, L10) · IMPLEMENTATION STRINGS LEFT THE CONTENT
     PLANE. The body used to print a source path
     ("electron/v2/read-models/stream-lift.js") and an IPC term inside a
     55-word paragraph set at the same 13px body register as product copy —
     DESIGN-STANDARD §10 grades honesty grammar on CRAFT (placement, register,
     consistency), and §4 keeps the data plane's registers to three. The
     TERMINAL state and the "no read model in this build" kicker are exactly
     right and are unchanged; only the sentence a reader actually reads is
     rewritten, to one owner-facing fact plus the reassurance that this is a
     gap and not a failure. Nothing about WHAT is claimed changes: no figure is
     produced, and the correlation impact window is still not substituted. */
  return `<div class="panel mrd-panel">${head}
    ${noData(
    'Release lift is not computed in this build.',
    'No impact figure can be read for this release. Nothing failed and nothing is hidden — '
    + 'the lift model is not wired into this build, and the correlation impact window is a '
    + 'different statistic that is deliberately not shown in its place.',
  )}
  </div>`;
}

// ── D7-B · "empty is calm" (contract :622-631) ──────────────────────────────
// The artifact draws a WHOLE-PANE state for a release with ≤1 capture point:
// header + one dashed panel, and nothing else. The five-panel chassis is not
// drawn there, deliberately — a pre-release cannot be helped by "widen the
// range to see a line", and printing "0 captured weeks" at it is chart chrome
// wrapped around nothing. `releaseStatus()` is the artifact's own three-way
// test and already returns the branch ('unreleased' vs 'nodata').
//
// The month name is read off the ISO date through a static table rather than
// a locale API: no Date is constructed, so no timezone can shift the day the
// owner sees against the day the read model stored.
const _LONG_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// "2026-12-01" → "December 1". Null for anything that is not a Y-M-D date.
function _longMonthDay(dateStr) {
  const iso = toIsoDate(dateStr);
  const m = iso && /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const name = _LONG_MONTHS[Number(m[2]) - 1];
  if (!name) return null;
  return `${name} ${Number(m[3])}`;
}

function _calmPanel(vm, status) {
  const when = status === 'unreleased' ? _longMonthDay(vm.releaseDate) : null;
  // `unreleased` can only be reached with a real future date, so `when` is
  // present there; the guard keeps the fallback honest rather than printing
  // a half-sentence if that ever stops being true.
  const title = when ? `Releases ${when}` : 'Nothing imported yet';
  const sub = when
    ? 'No service data expected before release day.'
    : 'This release has no metric points. Import a CSV or run a capture to populate it.';
  return `
    <div class="dashedpanel mrd-dashed mrd-dashed--calm">
      <div class="t">${escapeHtml(title)}</div>
      <div class="s">${escapeHtml(sub)}</div>
    </div>`;
}

/**
 * renderReleaseDetailPanels(vm, ctx) → the artifact's five panels plus D-06's
 * release-lift gap surface (W6 fix W-9), as one string.
 *
 * `vm` is ctx.releaseDetailPage. Returns '' for no VM (the host's own skeleton
 * / empty branch already owns that state — this never invents a second one).
 * A release the dataset clock puts before its own release day, or one with no
 * metric points at all, gets the artifact's calm whole-pane state instead of
 * the chassis (D7-B, above).
 */
export function renderReleaseDetailPanels(vm, ctx = {}) {
  if (!vm) return '';

  const status = releaseStatus(vm);
  if (status !== 'live') {
    // The service count is read, not assumed: a single-capture release can
    // still have reported services, and printing "0 SERVICES" at it would be
    // a fabricated zero.
    const rows = buildServiceRows(vm, ctx.musicRail || null).rows.length;
    return `
    <section class="mrd mrd--calm" aria-label="Release detail">
      ${_backToCatalog()}
      ${_header(vm, rows, ctx)}
      ${_calmPanel(vm, status)}
    </section>`;
  }

  const ui = (ctx.releaseDetail && typeof ctx.releaseDetail === 'object') ? ctx.releaseDetail : {};
  const metric = ui.portChartMetric === 'total' ? 'total' : 'week';
  const range = _range(ui.portChartRange).value;
  const svcView = ui.portSvcView === 'chart' ? 'chart' : 'table';
  const svcRange = _range(ui.portSvcRange).value;
  const railVm = ctx.musicRail || null;

  const svc = buildServiceRows(vm, railVm);
  const chartVm = buildChartVM(vm, { metric, range });
  // Whatever window the Journal was primed with; the chart itself leaves off
  // anything outside its own weeks (and the sentence counts only what it drew).
  const evs = buildReleaseEvents(vm, { accountId: ctx.activeArtistId || null });
  const svcChartVm = svcView === 'chart' ? buildServiceChartVM(vm, railVm, { range: svcRange }) : null;
  const cad = buildCadenceVM(vm, railVm);

  return `
    <section class="mrd" aria-label="Release detail">
      ${_backToCatalog()}
      ${_header(vm, svc.rows.length, ctx)}
      ${_banner(buildStaleBanner(vm, railVm))}
      ${_chartPanel(chartVm, evs)}
      ${_servicePanel(svc, svcChartVm, svcView, svcRange)}
      ${_cadencePanel(cad)}
      ${_liftPanel()}
    </section>`;
}
