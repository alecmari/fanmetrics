// screens/release-detail/adapter.js — composes the Release detail page VM.
//
// Per-screen adapter for the 3.5 rewire. Release detail is ARTIST-LEVEL: streams
// are NOT persona-scoped, so this NEVER threads a personaId (REWIRE rule 6). It
// delegates to the EXISTING discography adapter's loadReleaseDetailVM (which
// already calls window.api.v2.discography.releaseDetail and reshapes the read
// model — per-platform Total + weekly deltas via snapshot differencing, an
// honest chart.hasData gate, formatted strings + chart geometry). This module
// adds, on top of that base VM:
//
//   - DATE-RANGE WINDOW + PER-PLATFORM TOGGLES on the "Streams over time by
//     platform" chart (the three asks). Mirrors the proven trends patterns
//     (screens/trends/adapter.js):
//       1. X-axis label thinning — cap to ~7 evenly-spaced ticks (with "May ’26"
//          month framing for long windows) so ~75 weekly captures never overlap.
//       2. Range window — slice the series + Weekly-history rows to the last
//          `rangeDays` (0 = All, the default, so the full growth curve still
//          shows but with thinned labels). Honest empty state preserved: a window
//          leaving < 2 captures falls back to chart.hasData = false (never a
//          faked flat line).
//       3. Hidden-platform set — DROP hidden platforms from chart.series before
//          they reach the view, and flag every legend entry so the view can dim
//          the toggled-off ones (the trends legend hidden-state pattern).
//   - A REAL streams sparkline on the "Total streams" summary card (Q25): a
//     total-streams-over-time series synthesized by summing the per-platform
//     chart series at each capture index. This is the ONLY metric with a real
//     per-capture history in the read model, so it's the only card that gets a
//     spark — saves/playlists/shazams have no per-metric history and stay
//     sparkless (NEVER a fabricated wiggle). The spark is computed from the FULL
//     (unwindowed) series so it always summarizes the whole catalog history.
//
// Honest-data posture (inherited from the base VM): the chart only draws when
// chart.hasData (≥ 2 snapshots within the window); pre-second-snapshot it's an
// honest empty state. Per-platform "This week" deltas are snapshot differences;
// "—" when uncaptured. (The TABLE is the lifetime per-platform Total + weekly
// delta — it is NOT windowed by the chart range, matching the discography read
// model's lifetime-total semantics.)
import { loadReleaseDetailVM as loadBaseReleaseDetailVM } from '../../../adapters/discography-adapter.js';
import { trackKey } from '../../../adapters/title-key.js';
import { getPlatformMeta, formatRelativeTime, formatFullNumber, axisDateLabels } from '../../../lib.js';
// S9 U8: the Music release-geo panel VM (§7). ARTIST-LEVEL, no personaId.
import { loadReleaseGeoPanelVM } from '../../../adapters/release-geo-adapter.js';
// B-15: use the canonical niceAxis from the chart engine (not a local duplicate).
// The canonical default is tickCount=4; release-detail wants 5 ticks, passed
// explicitly at the call site so other screens' 4-tick default is unaffected.
import { niceAxis } from '../../../components/charts.js';
import { loadPromoTimelineVM } from '../../../adapters/attribution-adapter.js';
// optimize-16 U22: the "Discovery" section (Shazam, radio / playlist
// placements, Apple milestone cards, per-song stats, lifetime totals, album
// figures) — shaped once, in the shared capture-extras adapter.
import { buildDiscoveryVM, releaseEventMarkerRows } from '../../../adapters/capture-extras-adapter.js';
import { SERVICE_SORT_KEYS, TRACK_SORT_KEYS, SERVICES_SORT_DEFAULT, TRACKS_SORT_DEFAULT } from './page-model.js';

// ── Playlisting / placement matching ─────────────────────────────────────────
// Fetch all pitch submissions for the account and filter those that reference
// this release. Matching: case-insensitive trim of pitch.trackTitle vs
// release.title. Returns a placements VM: { placements, hasData }.
// All shaping lives here; the view only renders escaped strings.

// Status label → CSS tone class for the .status-pill chip.
function _placementStatusClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'accepted') return 'acc';
  if (s === 'rejected') return 'rej';
  return 'pen'; // pending
}

function _placementStatusLabel(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'accepted') return 'accepted';
  if (s === 'rejected') return 'declined';
  return 'pending';
}

// Shape a single pitch_submissions row (from the playlisting read model) into a
// placement view-model row. playlistSaves may be null — honest "—" shown.
function _mapPlacement(row) {
  return {
    id: row.id,
    playlistName: row.playlistName || row.playlist || '—',
    curatorName: row.curatorName || row.curator || null,
    platformKey: row.platformKey || '',
    statusClass: _placementStatusClass(row.status),
    statusLabel: _placementStatusLabel(row.status),
    playlistSaves: row.playlistSaves != null ? formatFullNumber(row.playlistSaves) : null,
    dateResolved: row.dateResolved || null,
    // 2026-09-27 optimize-16 w2c (unit 2.3): the release page's placements
    // block reads these raw fields (dedupe, "pitched … · approved by …",
    // followers as the dashboard last showed them — never added up).
    status: String(row.status || '').toLowerCase() || 'pending',
    datePitched: row.datePitched || null,
    dateIsResolved: row.dateIsResolved === true,
    followers: row.playlistSaves != null && Number.isFinite(Number(row.playlistSaves)) ? Number(row.playlistSaves) : null,
    trackTitle: row.trackTitle || null,
  };
}

// Load the placements VM for a release. Matches pitch submissions against the
// release title via the shared canonical title key (adapters/title-key.js) so
// variants like "Paper Lanterns (Cover of Old Band)" land on the "Paper Lanterns"
// release — the same grouping the playlisting tab uses.
// Returns { placements: [], hasData: false } on any error / unavailable API.
async function loadPlacementsVM(accountId, releaseTitle) {
  if (!accountId) return { placements: [], hasData: false };
  if (
    !window.api?.v2?.playlisting ||
    typeof window.api.v2.playlisting.load !== 'function'
  ) return { placements: [], hasData: false };

  let raw;
  try { raw = await window.api.v2.playlisting.load(accountId); }
  catch (_) { return { placements: [], hasData: false }; }
  if (!raw || !Array.isArray(raw.submissions)) return { placements: [], hasData: false };

  const normTitle = trackKey(releaseTitle);
  const matched = raw.submissions.filter((r) => {
    // Match on trackTitle (the pitch row's track field).
    const rowTrack = trackKey(r.trackTitle || r.track || '');
    return rowTrack && rowTrack === normTitle;
  });

  return {
    placements: matched.map(_mapPlacement),
    hasData: matched.length > 0,
  };
}

// ── Last-synced age for the release-head chip ─────────────────────────────────
// Derive the most-recent sync timestamp for this account from the sync read
// model. We use the account-level lastSyncedAt (the max across all platforms)
// as the release-level "Synced N ago" because the discography read model does
// not carry a per-release lastSyncedAt. Omit the chip when unknown (null).
async function loadLastSyncedAgo(accountId) {
  if (!accountId) return null;
  if (
    !window.api?.v2?.sync ||
    typeof window.api.v2.sync.load !== 'function'
  ) return null;

  let raw;
  try { raw = await window.api.v2.sync.load(accountId); }
  catch (_) { return null; }
  if (!raw) return null;

  // raw.lastSyncedAt is the account's own MAX(created_at) across all imports.
  const iso = raw.lastSyncedAt || null;
  if (!iso) return null;
  return formatRelativeTime(iso, null);
}

// Discovery was moved to the Discography overview page (account-scoped).
// This adapter no longer loads it; see screens/discography/adapter.js.

// Label of the summary card the streams sparkline attaches to. Matched by the
// read model's card label (mockup: "Total streams"). Comparison is
// case-insensitive on a trimmed string so a minor label casing change upstream
// doesn't silently drop the spark.
const STREAMS_CARD_LABEL = 'total streams';

// Date-range options (rangeDays the adapter windows to; 0 = All). Mirrors the
// trends RANGES set; the view renders these as pills and the handler validates
// against the same value set.
export const RANGE_OPTIONS = [
  { value: 30, label: '30d' },
  { value: 90, label: '90d' },
  { value: 365, label: '1y' },
  { value: 0, label: 'All' },
];
const RANGE_VALUES = new Set(RANGE_OPTIONS.map((r) => r.value));

const DAY_MS = 24 * 60 * 60 * 1000;

// Minimum absolute stream count a platform must have at its first non-zero
// capture to participate in indexed mode. A platform whose first real capture
// is only a handful of streams would rebase to an index in the hundreds of
// thousands (e.g. base=1 → idx point 750,000 = "750,000% of 1"), which
// collapses every other line to a flat whisker at the bottom of the chart.
// Platforms below this floor are excluded from indexed mode — a note is added
// to their legend entry by the caller. The floor is deliberately low (10) to
// keep new/small releases visible while preventing the pathological blowup.
const IDX_BASELINE_FLOOR = 10;

// Rebase a numeric series to 100 at its first NON-ZERO point above
// IDX_BASELINE_FLOOR (the "Indexed (=100 at start)" scale).
//   • Pre-tracking zeroes (before the platform started reporting) are kept as
//     0 in the output so the line simply doesn't render until data arrives.
//   • If the first non-zero point is below IDX_BASELINE_FLOOR the series is
//     excluded (returns []) — callers must annotate the legend entry.
//   • Returns [] when < 2 finite points exist so the line is skipped rather
//     than faked.
// The adapter owns this so the view renders geometry-free.
function _rebaseToIndex(points) {
  const pts = Array.isArray(points) ? points.map(Number) : [];
  const finite = pts.filter(Number.isFinite);
  if (finite.length < 2) return [];

  // Find the first finite, non-zero point to use as the rebase baseline.
  const baseIdx = pts.findIndex((v) => Number.isFinite(v) && v > 0);
  if (baseIdx === -1) return []; // all-zero series — nothing to index

  const base = pts[baseIdx];
  // Exclude tiny-baseline platforms so one ~1-stream capture can't blow up
  // the axis for everyone else.
  if (base < IDX_BASELINE_FLOOR) return [];

  // Rebase: pre-baseline points (zeroes / NaN) stay 0 so the line only
  // appears from the platform's first real capture onward.
  // 1-decimal rounding: these values surface verbatim in hover tooltips.
  return pts.map((v) => {
    if (!Number.isFinite(v) || v === 0) return 0;
    return Math.round((v / base) * 1000) / 10;
  });
}

// Exported for tests.
export { _rebaseToIndex as _rebaseToIndexForTest, IDX_BASELINE_FLOOR as IDX_BASELINE_FLOOR_FOR_TEST };

// Build the total-streams-over-time series by summing the per-platform chart
// series column-wise (index i = the i-th capture). Operates on the FULL series
// (pre-window) so the summary spark always summarizes the whole history. Returns
// [] unless there are ≥ 2 real points across at least one series, so a
// single-snapshot release yields no spark rather than a faked flat line.
function buildStreamsSpark(series) {
  if (!Array.isArray(series) || series.length === 0) return [];
  const len = series.reduce((m, s) => Math.max(m, Array.isArray(s.points) ? s.points.length : 0), 0);
  if (len < 2) return [];
  const totals = new Array(len).fill(0);
  for (const s of series) {
    const pts = Array.isArray(s.points) ? s.points : [];
    for (let i = 0; i < len; i += 1) {
      const v = Number(pts[i]);
      if (Number.isFinite(v)) totals[i] += v;
    }
  }
  return totals;
}

// Map a YYYY-MM-DD (or full ISO) capture instant to a UTC ms timestamp. All
// windowing math is UTC (the same DST-safe posture as the read model + trends).
function dateMs(dateStr) {
  if (!dateStr) return NaN;
  const s = String(dateStr).length <= 10 ? `${dateStr}T00:00:00Z` : dateStr;
  return new Date(s).getTime();
}

// ~7 evenly-spaced x labels across an ascending capture-instant list. `monthly`
// switches the format for long windows. This is the LABEL-THINNING fix: no
// matter how many captures (e.g. ~75 weekly points Dec→Jun), at most 7 ticks are
// emitted so they never overlap. Mirrors trends' buildXLabels exactly.
function buildXLabels(dates, monthly) {
  if (!dates.length) return [];
  const count = Math.min(7, dates.length);
  const picked = [];
  for (let i = 0; i < count; i += 1) {
    const idx = Math.round((i / Math.max(1, count - 1)) * (dates.length - 1));
    picked.push(dates[idx]);
  }
  // 2026-09-25 optimize-16 w0bi: the year only at a year boundary (kernel
  // fmtAxisTicks via lib.js axisDateLabels), never on every tick.
  return axisDateLabels(picked, monthly);
}

// Window an index-aligned (dates, series, history) triple to the last
// `rangeDays`. rangeDays 0 = All (no slicing). The window cutoff is anchored on
// the LATEST capture instant (not wall-clock today) so an imported/stale catalog
// still shows its most-recent window — the same MAX(capture) anchoring the read
// model uses for weekly deltas. Returns the windowed { dates, series, history }.
function windowByRange(dates, series, history, rangeDays) {
  if (!Array.isArray(dates) || dates.length === 0) return { dates, series, history };
  if (!rangeDays || rangeDays <= 0) return { dates, series, history };

  // dates are index-aligned with each series' points and (reversed) with history.
  const times = dates.map(dateMs);
  const latest = Math.max(...times.filter(Number.isFinite));
  if (!Number.isFinite(latest)) return { dates, series, history };
  const cutoff = latest - rangeDays * DAY_MS;

  // Keep capture indices whose instant is within the window.
  const keep = [];
  times.forEach((t, i) => { if (Number.isFinite(t) && t >= cutoff) keep.push(i); });
  if (keep.length === dates.length) return { dates, series, history }; // window covers all

  const windowedDates = keep.map((i) => dates[i]);
  const windowedSeries = series.map((s) => ({
    ...s,
    points: keep.map((i) => s.points[i]),
    // Forward-fill honesty: slice measured[] with the SAME index set so it stays
    // aligned to the windowed points. Additive — a series without measured (legacy
    // / sparkline-only) keeps measured undefined, which the chart treats as a
    // no-op (all points rendered as real). The `...s` spread above carries the
    // full array through on the no-slice paths (rangeDays 0 / window covers all).
    ...(Array.isArray(s.measured) ? { measured: keep.map((i) => s.measured[i]) } : {}),
  }));
  // History rows carry a raw ISO capture instant on `weekDate` (the base adapter
  // formats the display label into `week` per §3.4, so windowing must read the raw
  // `weekDate`, falling back to `week` for legacy rows). Keep those within the
  // window. (History is most-recent-first from the read model, so its order is
  // independent of the capture index — filter by its own date.)
  const windowedHistory = Array.isArray(history)
    ? history.filter((h) => {
        const t = dateMs(h && (h.weekDate != null ? h.weekDate : h.week));
        // A non-ISO label (e.g. a pre-formatted "As of May 18") can't be windowed,
        // so keep it.
        return Number.isFinite(t) ? t >= cutoff : true;
      })
    : history;

  return { dates: windowedDates, series: windowedSeries, history: windowedHistory };
}

/**
 * loadReleaseDetailVM(accountId, releaseId, opts?) → the Release detail page VM,
 * or null when there's no account/release or the read returns an empty/missing
 * release (the view shows an honest "Release not found" empty state).
 *
 * ARTIST-LEVEL: no personaId. `opts`:
 *   - rangeDays: 30 | 90 | 365 | 0  (0 = All; the default — show the full curve)
 *   - hiddenPlatforms: Set<platformKey>  (platforms toggled off the chart)
 *
 * The base VM (from the discography adapter) carries
 * { id, title, meta, summary, chart{hasData,dates,xLabels,series,…}, table,
 * total, history }; this module windows the chart + history to the range, thins
 * the labels, drops hidden platforms from chart.series, bakes the range pills +
 * legend hidden-flags into the VM, threads a `spark` onto the "Total streams"
 * summary card, and passes everything else through unchanged.
 */
export async function loadReleaseDetailVM(accountId, releaseId, opts = {}) {
  if (!accountId || !releaseId) return null;
  // Load the base VM, placements, and last-synced age in parallel so the page
  // doesn't serialize three network-ish reads.
  const [base, placementsVM, lastSyncedAgo, geo] = await Promise.all([
    loadBaseReleaseDetailVM(accountId, releaseId),
    // Placements are title-matched after the base loads; we need base.title.
    // Resolve as a two-step but keep the sync/playlisting calls parallel.
    Promise.resolve(null),   // placeholder — resolved below after we have title
    loadLastSyncedAgo(accountId),
    // S9 U8: the Geography section VM (§7). Independent of base — loaded in
    // parallel so the extra read never serializes behind the discography call.
    loadReleaseGeoPanelVM(accountId, releaseId),
  ]);
  if (!base || !base.id) return null;

  // Now that we have base.title, fetch placements (this is a second await but
  // sync/lastSyncedAgo was already parallelised above so the net latency is
  // base + playlisting, not base + playlisting + sync sequentially).
  const placementsResult = await loadPlacementsVM(accountId, base.title);

  const rangeDays = RANGE_VALUES.has(opts.rangeDays) ? opts.rangeDays : 0;
  // historyRangeDays controls the Weekly history card independently from the chart.
  // Falls back to rangeDays when not explicitly set (e.g. first load).
  const historyRangeDays = RANGE_VALUES.has(opts.historyRangeDays) ? opts.historyRangeDays : rangeDays;
  const hiddenSet = opts.hiddenPlatforms instanceof Set ? opts.hiddenPlatforms : new Set();

  // The streams summary spark uses the FULL (pre-window, all-platform) series so
  // it always summarizes the whole catalog history regardless of the chart range.
  const fullSeries = Array.isArray(base.chart?.series) ? base.chart.series : [];
  const streamsSpark = buildStreamsSpark(fullSeries);

  // ── Chart: window → thin labels → keep ALL series (hide at view layer) ─────
  const baseChart = base.chart || { hasData: false, series: [], dates: [], xLabels: [] };
  const baseDates = Array.isArray(baseChart.dates) ? baseChart.dates : [];
  // Long windows (1y / All) switch x labels to monthly framing so a ~75-capture
  // span reads "Dec ‘25 … Jun ‘26" instead of crowded "Dec 5 Dec 12 …".
  const monthly = rangeDays === 0 || rangeDays >= 180;

  // Window the dates + every series by the chart range.
  // NOTE: history is now windowed INDEPENDENTLY below by historyRangeDays.
  const windowed = windowByRange(baseDates, fullSeries, base.history, rangeDays);

  // Attribution v1 (§5.2/§5.3): Promo Timeline overlay + attribution section,
  // windowed to the SAME plotted date range as the chart so the post dots line
  // up with the curve they're overlaid on. windowStart/windowEnd are the bare
  // YYYY-MM-DD bounds of the windowed dates array; a release with no windowed
  // dates yet (no captures) skips the overlay fetch entirely (nothing to plot).
  const windowedDatesRaw = Array.isArray(windowed.dates) ? windowed.dates.filter(Boolean) : [];
  let promoWindowStart = null;
  let promoWindowEnd = null;
  if (windowedDatesRaw.length) {
    const asDate = (s) => String(s).slice(0, 10);
    promoWindowStart = asDate(windowedDatesRaw[0]);
    promoWindowEnd = asDate(windowedDatesRaw[windowedDatesRaw.length - 1]);
  }
  const attribution = await loadPromoTimelineVM(accountId, releaseId, {
    windowStart: promoWindowStart,
    windowEnd: promoWindowEnd,
  });

  // Platform visibility is now a VIEW-LAYER concern: the adapter keeps ALL
  // series in chart.series (marked with a `hidden` flag). The view skips hidden
  // series when computing the visible y-axis max and dims their legend buttons.
  // This allows togglePlatform to use ctx._render (no re-load) for instant response.
  const visibleSeries = (windowed.series || []).filter((s) => !hiddenSet.has(s.platformKey));

  // Honest empty: the chart only draws when ≥ 2 captures remain in the window
  // AND at least one platform is visible. A narrow range that leaves < 2 points,
  // or hiding every platform, falls back to the empty state (never a faked line).
  const windowHasTwoPoints = visibleSeries.some((s) => Array.isArray(s.points) && s.points.length >= 2);
  const hasData = !!baseChart.hasData && windowHasTwoPoints;

  // B-11: distinguish the empty cause so the view branches its copy honestly
  // (the canonical emptyState/lineChart reasons: ‘no-history’ = never enough
  // snapshots; ‘no-platforms’ = every line toggled off; ‘narrow-window’ = the
  // selected range left < 2 captures). null when hasData (no empty state shown).
  let emptyReason = null;
  if (!hasData) {
    if (!baseChart.hasData) emptyReason = 'no-history';
    else if (fullSeries.length > 0 && visibleSeries.length === 0) emptyReason = 'no-platforms';
    else emptyReason = 'narrow-window';
  }

  // Re-fit the y-axis to the windowed + VISIBLE series so a zoomed range isn’t
  // dwarfed by the full-history max. Falls back to the base axis when empty.
  const chartMax = visibleSeries.reduce(
    (m, s) => Math.max(m, ...(Array.isArray(s.points) ? s.points.map(Number) : [0])),
    0,
  );
  const axis = niceAxis(chartMax, 5);

  // Indexed-scale axis (rebased to 100 at each series’ first non-zero point
  // above IDX_BASELINE_FLOOR). The view’s indexed lineChart uses idxPoints;
  // the adapter owns the axis math so the view stays geometry-free.
  //
  // The axis is derived from ONLY the series that _rebaseToIndex accepted
  // (returned non-empty). Tiny-baseline series are excluded from both axis
  // computation and idxPoints (they get []), so they can’t collapse the chart.
  // A flat (all-100) or no-growth rebase yields a 100..120 nicety so the line
  // isn’t pinned to the very top tick.
  const idxMax = visibleSeries.reduce((m, s) => {
    const reb = _rebaseToIndex(Array.isArray(s.points) ? s.points : []);
    if (!reb.length) return m;
    const nonZero = reb.filter((v) => v > 0);
    return nonZero.length ? Math.max(m, ...nonZero) : m;
  }, 0);
  const idxAxis = niceAxis(Math.max(idxMax || 120, 120), 5);

  // Bake the indexed (rebased-to-100) points + hidden flag + idxExcluded onto
  // each series. ALL series (visible + hidden) are emitted; the view filters for
  // rendering. `idxExcluded` lets the legend add a note like "(tiny baseline)"
  // so the user knows WHY their platform isn’t in indexed mode.
  const chartSeriesWithIdx = windowed.series.map((s) => {
    const rawPts = Array.isArray(s.points) ? s.points : [];
    const idxPoints = _rebaseToIndex(rawPts);
    return {
      ...s,
      hidden: hiddenSet.has(s.platformKey),
      idxPoints,
      idxExcluded: idxPoints.length === 0 && rawPts.some((v) => Number.isFinite(Number(v)) && Number(v) > 0),
    };
  });

  // ── History: window INDEPENDENTLY by historyRangeDays ────────────────────
  // The history card has its own range control; it does NOT share the chart range.
  // We re-run windowByRange with historyRangeDays on the original base.history
  // (not windowed.history which used chart’s rangeDays).
  const windowedHistory = windowByRange(baseDates, fullSeries, base.history, historyRangeDays).history;

  // ── latestDataDate: the last date in the windowed chart x-labels ───────────
  // Sourced from the last windowed date (raw ISO from baseDates) so it always
  // reflects what the chart actually shows. Falls back to last xLabel entry.
  // Formatted as "Jun 9, 2026" — honest, escaped by the view.
  let latestDataDate = null;
  const lastWindowedDate = windowed.dates && windowed.dates.length > 0
    ? windowed.dates[windowed.dates.length - 1]
    : null;
  if (lastWindowedDate) {
    const d = new Date(String(lastWindowedDate).length <= 10
      ? `${lastWindowedDate}T00:00:00Z`
      : lastWindowedDate);
    if (!Number.isNaN(d.getTime())) {
      latestDataDate = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    }
  }

  // Forward-fill honesty: true when ANY visible series has a carried-forward point
  // within the window (a measured[] entry === false). Drives the chart footnote
  // ("○ markers are real captures; flat segments are carried forward") so the
  // dashed/marker treatment is explained. false (no carried points / no measured
  // arrays) → the footnote is omitted (nothing to explain).
  const hasCarried = hasData && visibleSeries.some((s) =>
    Array.isArray(s.measured) && s.measured.length === (Array.isArray(s.points) ? s.points.length : 0)
    && s.measured.some((m) => m === false));

  const chart = {
    ...baseChart,
    hasData,
    emptyReason,
    series: chartSeriesWithIdx,
    xLabels: buildXLabels(windowed.dates, monthly),
    yMax: hasData ? axis.yMax : baseChart.yMax,
    yTicks: hasData ? axis.yTicks : baseChart.yTicks,
    // Indexed-scale axis for the view’s "Indexed (=100 at start)" mode.
    idxYMax: hasData ? idxAxis.yMax : 0,
    idxYTicks: hasData ? idxAxis.yTicks : [],
    // Forward-fill honesty footnote gate (see hasCarried above).
    hasCarried,
  };

  // Build a quick lookup of idxExcluded flags from chartSeriesWithIdx (keyed
  // by platformKey) so the legend can annotate tiny-baseline platforms.
  const idxExcludedSet = new Set(
    chartSeriesWithIdx.filter((s) => s.idxExcluded).map((s) => s.platformKey),
  );

  // Legend covers EVERY platform (visible + hidden) so the toggle is reversible.
  // Each entry carries the hidden flag the view dims/strikes (trends pattern) and
  // idxExcluded so the view can show a note in indexed mode.
  const legend = fullSeries.map((s) => ({
    platformKey: s.platformKey,
    name: s.name || getPlatformMeta(s.platformKey).name,
    hidden: hiddenSet.has(s.platformKey),
    idxExcluded: idxExcludedSet.has(s.platformKey),
  }));

  // Range pills baked with their active flag so the view stays string-only and
  // app.js's ctx doesn't need a new key (the dead-control gotcha): the active
  // range travels INSIDE the VM, like trends' vm.rangeDays.
  const ranges = RANGE_OPTIONS.map((r) => ({ ...r, active: r.value === rangeDays }));

  const summary = Array.isArray(base.summary)
    ? base.summary.map((c) => ({
        ...c,
        // Only the "Total streams" card gets the real spark; every other card is
        // sparkless (no per-metric history → never fabricate one).
        spark: String(c.label || '').trim().toLowerCase() === STREAMS_CARD_LABEL ? streamsSpark : [],
      }))
    : [];

  // §3.8: the base adapter now owns the TOTAL row's weekTone AND the anomaly
  // guard (weekTitle, '—' suppression for impossible recount drops — see
  // discography-adapter.js weeklyDeltaGuard). The old screen-level sign re-derivation
  // here clobbered that (it dropped weekTitle and re-flagged '—' as 'pos' losing
  // the guard's intent), so it's removed: base.total passes through unchanged.

  // History range pills baked with their active flag (same RANGE_OPTIONS set,
  // independent selection from the chart range pills).
  const historyRanges = RANGE_OPTIONS.map((r) => ({ ...r, active: r.value === historyRangeDays }));

  return {
    ...base,
    summary,
    total: base.total,
    chart,
    // FW pixel-gate defect D2 — THE TRACE on the summary hero.
    //
    // The "Total streams" card's spark is built from the FULL (pre-window,
    // all-platform) series, so on a hero-promoted card it is not a decorative
    // squiggle at all: it is a multi-year time series, and the gate rightly
    // read a multi-year series with no axis, no dates, no gap hatch and no
    // Capture Cadence Rail as a chart making a claim it never evidenced.
    //
    // This is the SAME shape `chart` has ({hasData, dates, series}) precisely so
    // the view can run its existing buildTrace() over it instead of growing a
    // second, subtly-different evidence math. `dates` is index-aligned with
    // every series' `points`, which is what makes the ticks land on the days
    // that were actually captured rather than on plot positions.
    //
    // null (not an empty object) when the base chart has no history: the rail's
    // "0 captures" empty state is a CLAIM about a window somebody successfully
    // asked about, and a release with no chart at all is not that.
    sparkChart: (base.chart && base.chart.hasData && baseDates.length >= 2 && fullSeries.length)
      ? { hasData: true, dates: baseDates, series: fullSeries }
      : null,
    history: windowedHistory,
    legend,
    ranges,
    rangeDays,
    // Independent history range control.
    historyRanges,
    historyRangeDays,
    // BUILD 2: latest data date for the "Data through <date>" label in the chart header.
    // Derived from the last date in the windowed chart series (null when no data).
    latestDataDate,
    // V-3: last-synced age for the header chip (null → chip omitted honestly).
    lastSyncedAgo,
    // V-6: pitch placements matched to this release by title.
    placements: placementsResult.placements,
    hasStreamingData: base.chart?.hasData || (Array.isArray(base.table) && base.table.length > 0),
    // Attribution v1 (§5.2): Promo Timeline post-dots, shaped for
    // view.js's overlayMilestones()/renderOverlayLayer (already wired for
    // milestones). Empty when the D12 gate hasn't passed or there's no window.
    overlay: (attribution && Array.isArray(attribution.overlay)) ? attribution.overlay : [],
    // Attribution v1 (§5.3): the release-detail attribution section VM (D12
    // gate + honest "correlation, not causation" readout + linked-post list +
    // marker config + re-scan). Null when the attribution API is unavailable.
    attribution,
    // S9 U8: the Geography section VM (§7 — country choropleth + ranked
    // table + SEE ALL expansion). Never re-derived by the view; the adapter
    // is the one door onto `loadReleaseGeoPanelVM`.
    geo,
    // optimize-16 U22: the Discovery section VM. `base.captureDiscovery` is the
    // read model's `discovery` block forwarded by the base discography
    // adapter; absent → an honest `{ available:false }` VM.
    discoveryPanel: buildDiscoveryVM(base.captureDiscovery || null),
    // 1.6 B6 #26: the same-age rank, as the read model gave it (or null).
    sameAge: base.sameAge || null,
    // optimize-16 fix-loop B: dated capture events for the chart's marker
    // layer — Apple milestone cards and dated Spotify playlist rows, read off
    // the detail already in hand (no second read). [{ date, kind, label }].
    captureMarkers: releaseEventMarkerRows({
      discovery: base.captureDiscovery || null,
      insights: base.insights || null,
    }),
  };
}

// ── the release page's table sort (1.9 Plan D Releases, Task 8) ─────────────
// The per-service and Tracks tables sort by their headers. The choice lives
// for the session in this module (no ctx key, no storage), as the Releases
// Streams table's does (catalog/adapter.js); a different release starts from
// the defaults (services: Gained, largest first; tracks: by track number).

let _tableSort = { releaseId: null, services: SERVICES_SORT_DEFAULT, tracks: TRACKS_SORT_DEFAULT };
// The first press on a header: names and the oldest reading first, numbers largest first.
const _FIRST_DIR = Object.freeze({ service: 'asc', read: 'asc', trackNo: 'asc' });

function _forRelease(releaseId) {
  const id = releaseId == null ? null : String(releaseId);
  if (_tableSort.releaseId !== id) _tableSort = { releaseId: id, services: SERVICES_SORT_DEFAULT, tracks: TRACKS_SORT_DEFAULT };
  return _tableSort;
}

/** releaseTableSort(releaseId) -> { services: { key, dir }, tracks: { key, dir } } for this release. */
export function releaseTableSort(releaseId) {
  const s = _forRelease(releaseId);
  return { services: s.services, tracks: s.tracks };
}

/**
 * nextReleaseTableSort(releaseId, table, key) -> the new sort for that table.
 * The same key flips its direction; another key starts in its own direction.
 * An unknown table or key changes nothing (returns null).
 */
export function nextReleaseTableSort(releaseId, table, key) {
  const keys = table === 'services' ? SERVICE_SORT_KEYS : table === 'tracks' ? TRACK_SORT_KEYS : null;
  if (!keys || !keys.includes(key)) return null;
  const s = _forRelease(releaseId);
  const cur = s[table];
  const dir = cur.key === key ? (cur.dir === 'desc' ? 'asc' : 'desc') : (_FIRST_DIR[key] || 'desc');
  s[table] = Object.freeze({ key, dir });
  return s[table];
}
