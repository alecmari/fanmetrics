// adapters/compare-adapter.js — pure renderer-side shaping for the Compare screen.
//
// Takes the CompareVM CORE that `window.api.compare.load` returns (the read-model
// output: groups UNSORTED, raw cohorts) plus the threaded `state.compare.*` UI
// keys, and produces the final CompareVM the view reads (COMPARE-SPEC §5).
//
// Everything that does NOT change which posts qualify happens HERE, client-side,
// so the handlers re-render with `_render` (no reload, COMPARE-RECONCILIATION
// A5/A6/F23/F24):
//   - session split/merge overrides (A5): a Map keyed by the sorted-post-id list
//     joined with ',', e.g. '1118,1208,1331' — the SAME key the read-model emits
//     as `overrideKey`. NO hashing (the renderer is context-isolated, no crypto).
//   - client-side sort (A6): biggest gap on the primary metric, with a recency
//     fallback for groups with <2 measurable arms (they sort below the divider).
//   - exclusive / combinePlatforms (F23/F24): re-derived from loaded cohort sets.
//
// Honesty law (the owner's #1 mandate): `null` is never `0`. A missing metric
// formats as '—', never '0' / '0%'. `_pctInt` is the ONLY place a CSS-injected
// bar width is produced — it coerces to an integer in [0,100] and returns 0 on a
// non-finite input (NEVER `null ?? 0` on a real value). Raw-count metrics get
// numbers only (no bars, C14); the rate metric gets honest fixed-scale bars on
// the coarse axis (0–25 / 0–50 / 0–100), never stretch-to-max.
//
// Two-layer adapter trap (B9): `platformAccountLabel` already composes the FULL
// label — do NOT re-append the platform.
//
// Adapter rule: import only from lib.js and the platform component (no view/app
// imports, no window.api here — the screen's load() does the I/O).

import {
  escapeHtml,
  formatCompactNumber,
  formatFullNumber,
  shortDateLabel,
  platformAccountLabel,
  getPlatformMeta,
} from '../lib.js';
import { fmtPct } from '../lib/passport-format.js';
import { platformColor } from '../components/platform.js';
// W6 fix (N-2): the A5 zero-vs-missing engine — `Number(x || 0)` is exactly the
// coercion it exists to stop.
import { finiteNum } from '../lib/typed-null.js';
// Shared renderer constant (DEEP-032) — single source of truth for the
// view-less platform set, mirrored across the renderer and read-model layers.
import { PLATFORMS_NO_VIEWS } from '../constants.js';
import { COMPARE_METRICS } from './compare-metrics.js';

// ── Constants (canonical four — G27; metric axis — C12; banner — §3.4) ───────

const SOCIAL_BASE_PLATFORMS = ['tiktok', 'instagram', 'youtube', 'facebook'];
const METRICS_NEED_VIEWS = new Set(COMPARE_METRICS.filter((m) => m.needsViews).map((m) => m.key));
const RAW_COUNT_METRICS = new Set(COMPARE_METRICS.filter((m) => m.format === 'count').map((m) => m.key));
const METRIC_LABEL = Object.fromEntries(COMPARE_METRICS.map((m) => [m.key, m.label]));

const SPLIT_LABEL = {
  'same-post': 'same post across platforms',
  hashtag: 'hashtag vs hashtag',
};

// ── Number/scale helpers (the only places a width/percent is produced) ───────

// _pctInt(frac) — integer [0,100] from a 0..1 fraction (or any number). Returns
// 0 on a non-finite input. This is the ONLY source of a CSS-injected bar width.
// It NEVER turns a real null value into 0 — callers gate on `value == null` first
// and pass `barPct: null` for missing data; this only runs on a measured value.
function _pctInt(frac) {
  const n = Number(frac);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n * 100)));
}

// Smallest coarse axis cap (25 / 50 / 100) that contains a max RATE value
// expressed as a fraction (0..1). Rates above 1.0 (impossible for a real ER but
// guarded) clamp to 100. Returns null when there is no measurable max.
function _coarseRateCap(maxFrac) {
  if (maxFrac == null || !Number.isFinite(maxFrac) || maxFrac <= 0) return null;
  const pct = maxFrac * 100;
  if (pct <= 25) return 25;
  if (pct <= 50) return 50;
  return 100;
}

// Median of finite numbers (nulls/NaN filtered out — never treated as 0). Empty →
// null. The single median helper for per-platform and pooled cohort stats.
function _median(values) {
  const vals = (Array.isArray(values) ? values : [])
    .filter((v) => v != null && Number.isFinite(Number(v)))
    .map(Number)
    .sort((a, b) => a - b);
  if (!vals.length) return null;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 0 ? (vals[mid - 1] + vals[mid]) / 2 : vals[mid];
}

// Format a metric value for display, honoring the null rule. ER is a fraction →
// 'X.XX%'; raw counts use the compact formatter. null → '—' (never '0').
function _formatMetric(value, metricKey) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  if (metricKey === 'engagement_rate') return fmtPct(Number(value) * 100);
  return formatCompactNumber(value);
}

// All five metric values for one post row, each number | null (read-model already
// applied the null-honesty rules via _computeMetricValue and shipped them on the
// row; the adapter only reshapes). When the core ships per-row computed metrics
// under `row.metrics`, use them; otherwise the values are absent → all null.
function _rowMetrics(row) {
  const m = (row && row.metrics && typeof row.metrics === 'object') ? row.metrics : {};
  const pick = (k) => (m[k] == null || !Number.isFinite(Number(m[k])) ? null : Number(m[k]));
  return {
    engagement_rate: pick('engagement_rate'),
    views: pick('views'),
    likes: pick('likes'),
    comments: pick('comments'),
    total_engagement: pick('total_engagement'),
  };
}

// ── Session overrides (A5) ───────────────────────────────────────────────────

// Read the override for a group from the Map (or plain object) keyed by the
// sorted-post-id list. Accepts both shapes so the adapter is robust to the state
// being threaded as a Map (canonical) or a plain object.
function _overrideFor(overrides, overrideKey) {
  if (!overrides || overrideKey == null) return null;
  if (overrides instanceof Map) return overrides.get(overrideKey) || null;
  if (typeof overrides === 'object') return overrides[overrideKey] || null;
  return null;
}

// ── Per-event (cross-post) shaping ───────────────────────────────────────────

// The longest non-truncated RAW caption across a group's rows, '…' preserved when
// every caption is truncated (H31). Sliced to ≤120 chars on the RAW string
// BEFORE escapeHtml so we never split an entity. Returns { caption, truncated }.
function _displayCaption(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const raws = list
    .map((r) => (r.caption || r.title || r.description || ''))
    .filter((s) => s && s.trim());
  if (!raws.length) return { caption: '', truncated: false };
  // Prefer the longest caption that does NOT end with an ellipsis; if all are
  // truncated, take the longest raw (keeping its trailing '…').
  const nonTrunc = raws.filter((s) => !/…\s*$/.test(s));
  const pool = nonTrunc.length ? nonTrunc : raws;
  const longest = pool.reduce((a, b) => (b.length > a.length ? b : a), pool[0]);
  const truncated = nonTrunc.length === 0;
  const sliced = longest.length > 120 ? `${longest.slice(0, 120)}…` : longest;
  return { caption: sliced, truncated };
}

// Shape one platform arm of an event. `metrics` are the five per-metric values;
// `primaryMetricValue` is the selected metric's value (number | null). Bars +
// barScaleCap are filled by the caller (they depend on the group max).
function _shapePlatformArm(row) {
  const metrics = _rowMetrics(row);
  const label = platformAccountLabel({
    platformKey: row.platform_key,
    basePlatform: row.base_platform,
    label: row.platform_label,
    username: row.handle,
  });
  const droppedExtras = row._droppedExtra || 0;
  return {
    key: row.base_platform,
    label,                                     // already composed — do NOT re-append (B9)
    handle: row.handle || null,
    postId: row.id,
    publishedAt: row.published_at || null,
    moreAccounts: droppedExtras,               // "+N more account on this platform" (E20)
    metrics,
    color: platformColor(row.base_platform),
    hue: getPlatformMeta(row.base_platform).hue,
  };
}

// Shape one cross-post event into a CrossPostEventVM (minus sort), applying the
// primary metric, the Best pill, and honest bars (rate only). `metricKey` is the
// selected metric.
function _shapeEvent(group, metricKey) {
  const rows = Array.isArray(group.rows) ? group.rows : [];
  // Attach droppedExtras counts onto the representative arm for "+N more".
  const dropped = group.droppedExtras || {};
  const arms = rows.map((r) => _shapePlatformArm({ ...r, _droppedExtra: dropped[r.base_platform] || 0 }));

  // Primary metric value per arm + the measurable set.
  for (const arm of arms) arm.primaryMetricValue = arm.metrics[metricKey] ?? null;
  const measurable = arms.filter((a) => a.primaryMetricValue != null);

  // Best pill: exactly one arm with the highest measurable primary value. Never
  // when all arms are null. Ties → the first by stable order (deterministic).
  let bestPostId = null;
  if (measurable.length >= 1) {
    let best = measurable[0];
    for (const a of measurable) if (a.primaryMetricValue > best.primaryMetricValue) best = a;
    // Only mark a winner when there is a comparison OR a single measurable value
    // exists (E22 single-measurable: show value, but no Best when only one arm).
    if (measurable.length >= 2) bestPostId = best.postId;
  }

  // Honest bars — RATE metrics only (C14). Coarse cap from the group's max value.
  const isRate = metricKey === 'engagement_rate';
  let barScaleCap = null;
  if (isRate && measurable.length) {
    const maxFrac = measurable.reduce((mx, a) => Math.max(mx, a.primaryMetricValue), 0);
    barScaleCap = _coarseRateCap(maxFrac);
  }
  for (const arm of arms) {
    arm.isBest = arm.postId === bestPostId;
    if (isRate && barScaleCap != null && arm.primaryMetricValue != null) {
      arm.barPct = _pctInt(arm.primaryMetricValue / (barScaleCap / 100));
      arm.barScaleCap = barScaleCap;
    } else {
      arm.barPct = null;            // raw-count metrics → numbers only (C14)
      arm.barScaleCap = null;
    }
    // Pre-format every metric cell for the view (still carries the raw values).
    arm.metricsDisplay = {
      engagement_rate: _formatMetric(arm.metrics.engagement_rate, 'engagement_rate'),
      views: _formatMetric(arm.metrics.views, 'views'),
      likes: _formatMetric(arm.metrics.likes, 'likes'),
      comments: _formatMetric(arm.metrics.comments, 'comments'),
      total_engagement: _formatMetric(arm.metrics.total_engagement, 'total_engagement'),
    };
    arm.primaryMetricDisplay = _formatMetric(arm.primaryMetricValue, metricKey);
  }

  const disp = _displayCaption(rows);
  return {
    groupKey: group.groupKey,
    overrideKey: group.overrideKey,
    displayCaption: disp.caption,
    captionTruncated: disp.truncated || !!group.wasTruncated,
    platformCount: arms.length,                          // post-exclusion count (E21)
    confidence: group.confidence,
    daysBetween: group.confidence === 'high' ? null : (group.spanDays ?? null),
    reviewReason: group.reviewReason || null,
    feasibility: group.feasibility || 'no_metrics',
    platforms: arms,
    // measurableCount drives the divider / single-measurable state in the view.
    measurableCount: measurable.length,
    // sort keys (computed once; used by _sortEvents).
    _gap: measurable.length >= 2
      ? Math.abs(
        measurable.reduce((mx, a) => Math.max(mx, a.primaryMetricValue), -Infinity)
        - measurable.reduce((mn, a) => Math.min(mn, a.primaryMetricValue), Infinity),
      )
      : null,
    _recency: rows.reduce((mx, r) => {
      const t = r.published_at ? new Date(r.published_at).getTime() : NaN;
      return Number.isFinite(t) ? Math.max(mx, t) : mx;
    }, -Infinity),
  };
}

// ── Sort (A6) — biggest gap on the primary metric, recency fallback ──────────
//
// Comparable groups (≥2 measurable arms) sort by descending gap. Groups with <2
// measurable arms are NEVER dumped in arbitrary order — they sort BELOW the
// comparable ones (the view draws the "Not comparable on [metric]" divider),
// ordered by recency (most recent first). All comparisons guard Number.isFinite
// so the result is never NaN-ordered.
// Deterministic recency comparator with a stable groupKey tiebreaker. Two undated
// groups (both _recency = -Infinity) compare EQUAL (never NaN) then fall to
// groupKey order, so the list order never flickers between renders.
function _recencyCmp(a, b) {
  const ar = Number.isFinite(a._recency) ? a._recency : -Infinity;
  const br = Number.isFinite(b._recency) ? b._recency : -Infinity;
  const d = (ar === -Infinity && br === -Infinity) ? 0 : (br - ar);
  return d || String(a.groupKey).localeCompare(String(b.groupKey));
}

function _sortEvents(events, sortKey) {
  const list = events.slice();
  if (sortKey === 'recency') {
    list.sort(_recencyCmp);
    return list;
  }
  if (sortKey === 'engagement') {
    // Sort by the best measurable primary value descending; non-measurable below.
    const bestVal = (e) => {
      const vals = e.platforms.map((p) => p.primaryMetricValue).filter((v) => v != null);
      return vals.length ? Math.max(...vals) : null;
    };
    list.sort((a, b) => {
      const av = bestVal(a);
      const bv = bestVal(b);
      if (av == null && bv == null) return _recencyCmp(a, b);
      if (av == null) return 1;
      if (bv == null) return -1;
      return (bv - av) || _recencyCmp(a, b);
    });
    return list;
  }
  // default: 'gap'
  list.sort((a, b) => {
    const ag = a._gap;
    const bg = b._gap;
    if (ag == null && bg == null) return _recencyCmp(a, b);            // both non-comparable → recency
    if (ag == null) return 1;                                          // non-comparable sinks
    if (bg == null) return -1;
    return (bg - ag) || _recencyCmp(a, b);                            // bigger gap first
  });
  return list;
}

// ── Hashtag cohort shaping ───────────────────────────────────────────────────

// Shape one cohort into the cohort VM — metric, honest bars (rate only), the
// pooled figure (combinePlatforms), and the EXCLUSIVE toggle (F24). Exclusive
// (A-not-B) is re-derived CLIENT-SIDE from the per-post {value,inOverlap} arrays
// the read-model ships: drop the posts shared with the other cohort and re-median
// over what remains — NEVER relabelling a full-overlap median. When the per-post
// arrays are absent (a hand-built VM), exclusive cannot be computed exactly, so
// the medians are nulled honestly and `exclusive:true` is flagged for the view to
// show "exact A-not-B not available".
function _shapeCohort(cohort, metricKey, opts) {
  if (!cohort) return null;
  const exclusive = !!(opts && opts.exclusive);
  const isRate = metricKey === 'engagement_rate';
  const pp = cohort.perPlatform || {};
  // Adapter-only platform filtering: only include selected platforms when the
  // filter is active (Work Item 3 — platform toggle is adapter-only).
  const platformFilter = (opts && Array.isArray(opts.platforms) && opts.platforms.length > 0)
    ? new Set(opts.platforms) : null;

  // Resolve each platform's stat (honoring exclusive + metric) BEFORE the coarse
  // cap, so the bar scale matches the values actually shown.
  const cells = [];
  let exclusivePostCount = 0;
  for (const base of Object.keys(pp)) {
    if (platformFilter && !platformFilter.has(base)) continue; // skip non-selected
    const cell = pp[base] || {};
    // Use allMetrics when available for adapter-only metric switching (Work Item 3).
    const hasPosts = Array.isArray(cell.posts) && cell.posts.length > 0;
    const hasAllMetrics = hasPosts && cell.posts[0] && cell.posts[0].allMetrics;
    let median; let nonNullCount; let noData; let thin; let postCount;
    if (exclusive && hasPosts) {
      const kept = cell.posts.filter((p) => !p.inOverlap);
      const vals = kept
        .map((p) => (hasAllMetrics ? p.allMetrics[metricKey] : p.value))
        .filter((v) => v != null && Number.isFinite(v));
      median = _median(vals);
      nonNullCount = vals.length;
      noData = vals.length === 0;
      thin = vals.length > 0 && vals.length < 8;
      postCount = kept.length;
      exclusivePostCount += kept.length;
    } else if (exclusive) {
      // No per-post data → cannot re-derive A-not-B exactly; null honestly.
      median = null; nonNullCount = 0; noData = true; thin = false; postCount = cell.count || 0;
    } else if (hasAllMetrics) {
      // Recompute median for the current metricKey from allMetrics (adapter-only).
      const vals = cell.posts
        .map((p) => p.allMetrics[metricKey])
        .filter((v) => v != null && Number.isFinite(v));
      median = _median(vals);
      nonNullCount = vals.length;
      noData = vals.length === 0;
      thin = vals.length > 0 && vals.length < 8;
      postCount = cell.posts.length;
    } else {
      median = (cell.median == null || !Number.isFinite(cell.median)) ? null : cell.median;
      nonNullCount = cell.nonNullCount || 0;
      noData = !!cell.noData;
      thin = !!cell.thin;
      postCount = cell.count || 0;
    }
    cells.push({ base, median, nonNullCount, noData, thin, postCount });
  }

  let measurableMax = 0;
  for (const c of cells) {
    if (c.median != null && Number.isFinite(c.median)) measurableMax = Math.max(measurableMax, c.median);
  }
  const barScaleCap = isRate ? _coarseRateCap(measurableMax) : null;

  const perPlatform = cells.map((c) => {
    let barPct = null;
    let cap = null;
    if (isRate && barScaleCap != null && c.median != null) {
      barPct = _pctInt(c.median / (barScaleCap / 100));
      cap = barScaleCap;
    }
    return {
      key: c.base,
      label: platformAccountLabel({ platformKey: c.base, basePlatform: c.base }),
      median: c.median,
      medianDisplay: _formatMetric(c.median, metricKey),
      postCount: c.postCount,
      nonNullCount: c.nonNullCount,
      thin: c.thin,
      noData: c.noData,
      barPct,
      barScaleCap: cap,
      color: platformColor(c.base),
      hue: getPlatformMeta(c.base).hue,
    };
  });
  perPlatform.sort((a, b) => (b.nonNullCount - a.nonNullCount) || a.key.localeCompare(b.key));

  // Pooled figure (combinePlatforms, F23/§3.3) — the median ACROSS the per-platform
  // medians, honest best-effort behind the loud caveat. nonNullCount is the # of
  // platforms that contributed a median (the view uses it in the caveat copy).
  let pooled = null;
  if (opts && opts.combinePlatforms) {
    const meds = perPlatform.map((p) => p.median).filter((v) => v != null && Number.isFinite(v));
    const pooledMedian = _median(meds);
    pooled = {
      median: pooledMedian,
      medianDisplay: _formatMetric(pooledMedian, metricKey),
      nonNullCount: meds.length,
      thin: meds.length > 0 && meds.length < 2,
    };
  }

  return {
    tag: cohort.tag,
    postCount: exclusive ? exclusivePostCount : (cohort.postCount || 0),
    withMetrics: cohort.withMetrics || 0,
    thin: !!cohort.thin,
    disjoint: !!cohort.disjoint,
    exclusive,
    perPlatform,
    pooled,
  };
}

// ── shapeComparePage — the single export (COMPARE-SPEC §5) ───────────────────
//
// loadData     — the CompareVM core from window.api.compare.load (read-model out)
// compareState — the threaded UI keys: { metric, split, platforms, sort,
//                hashtagA, hashtagB, exclusive, combinePlatforms, overrides,
//                artistName }. Tolerant of the ctx-prefixed key names too.
//
// Returns the final CompareVM the view reads. Never throws; on a null/absent
// loadData it returns a minimal empty-but-valid VM so the view renders an empty
// state rather than crashing.
export function shapeComparePage(loadData, compareState = {}) {
  const s = compareState || {};
  // Accept both bare and ctx-prefixed key names so the screen render lambda can
  // thread either shape (dead-control rule — COMPARE-SPEC §1.6).
  const metric = s.metric || s.compareMetric || 'total_engagement';
  const split = s.split || s.compareSplit
    || (loadData && loadData.split) || 'same-post';
  const platforms = Array.isArray(s.platforms) ? s.platforms
    : (Array.isArray(s.comparePlatforms) ? s.comparePlatforms : []);
  const sortKey = s.sort || s.compareSort || 'gap';
  const exclusive = !!(s.exclusive ?? s.compareExclusive);
  const combinePlatforms = !!(s.combinePlatforms ?? s.compareCombinePlatforms);
  const overrides = s.overrides || s.compareOverrides || null;
  const artistName = s.artistName || s.compareArtistName || '';

  const metricKey = METRIC_LABEL[metric] ? metric : 'total_engagement';
  const rawCountBanner = RAW_COUNT_METRICS.has(metricKey)
    && (platforms.length >= 2 || platforms.length === 0);

  // The canonical-four chips with disabled flags (a view-less platform is
  // disabled, not removed, when the metric needs views — §1.4a).
  const availablePlatforms = SOCIAL_BASE_PLATFORMS.map((key) => ({
    key,
    label: getPlatformMeta(key).name,
    selected: platforms.includes(key),
    disabled: PLATFORMS_NO_VIEWS.has(key) && METRICS_NEED_VIEWS.has(metricKey),
  }));

  const ledger = (loadData && loadData.ledger) || {
    totalSocial: 0, crossPostEvents: 0, postsInEvents: 0,
    highConf: 0, medConf: 0, reviewCount: 0,
    noCrossMatch: 0, shortEmptyCount: 0, catalogExcludedCount: 0, noMetricsCount: 0,
  };

  const base = {
    split,
    metric: metricKey,
    metricLabel: METRIC_LABEL[metricKey],
    splitLabel: SPLIT_LABEL[split] || split,
    rawCountBanner,
    facebookTotalNote: rawCountBanner && metricKey === 'total_engagement'
      && (platforms.includes('facebook') || platforms.length === 0),
    artistName,
    availablePlatforms,
    ledger,
    generatedAt: (loadData && loadData.generatedAt) || null,
  };

  if (split === 'hashtag') {
    // Adapter-only platform filter for hashtag — rescope tag counts from the
    // perPlatformCounts table the read model ships (Work Item 3).
    const perPlatformCounts = (loadData && loadData.perPlatformCounts) || {};
    let availableTags = Array.isArray(loadData && loadData.availableTags)
      ? loadData.availableTags.map((t) => ({ tag: t.tag, count: t.count }))
      : [];
    if (platforms.length > 0 && Object.keys(perPlatformCounts).length > 0) {
      availableTags = availableTags
        .map((t) => ({
          tag: t.tag,
          count: platforms.reduce((s, p) => s + ((perPlatformCounts[t.tag] || {})[p] || 0), 0),
        }))
        .filter((t) => t.count >= 5); // same HASHTAG_FLOOR as the read model
    }
    const cohortA = _shapeCohort(loadData && loadData.cohortA, metricKey, { combinePlatforms, exclusive, platforms });
    const cohortB = _shapeCohort(loadData && loadData.cohortB, metricKey, { combinePlatforms, exclusive, platforms });
    return {
      ...base,
      exclusive,
      combinePlatforms,
      cohortA,
      cohortB,
      // W6 fix (N-2, same class as B-10): `|| 0` made a read that never
      // reported an overlap indistinguishable from a read that measured zero
      // shared posts. `finiteNum` keeps a measured 0 as 0 and an absent figure
      // as null; the view types the null (compare-view.js renderOverlap).
      overlapCount: finiteNum(loadData && loadData.overlapCount),
      overlapPctA: (loadData && loadData.overlapPctA) ?? null,
      overlapPctB: (loadData && loadData.overlapPctB) ?? null,
      disjoint: !!(loadData && loadData.disjoint),
      availableTags,
    };
  }

  // ── same-post split ──
  // Adapter-only platform filter: filter group arms to selected platforms and
  // drop groups with <2 remaining arms (Work Item 3).
  let rawGroups = Array.isArray(loadData && loadData.groups) ? loadData.groups : [];
  if (platforms.length > 0) {
    rawGroups = rawGroups
      .map((g) => ({ ...g, rows: (g.rows || []).filter((r) => platforms.includes(r.base_platform)) }))
      .filter((g) => {
        const uniquePlats = new Set((g.rows || []).map((r) => r.base_platform));
        return uniquePlats.size >= 2;
      });
  }

  // Apply session overrides (A5) BEFORE bucketing into main vs review:
  //   'split'  → drop the group entirely (it is "not the same"); the posts fall
  //             back to noCrossMatch conceptually, but the ledger is the core's
  //             receipt and is not re-derived client-side, so the group is simply
  //             removed from the displayed lists (the view notes "Split").
  //   'merge'  → confirm a review group as a kept event: it moves into the main
  //             list with an override flag, regardless of its confidence tier.
  const shapedEvents = [];
  const reviewGroups = [];
  for (const g of rawGroups) {
    const override = _overrideFor(overrides, g.overrideKey);
    if (override === 'split') {
      // Surfaced as a split decision (the view may show a "Split — remembered this
      // session only" note); not rendered as a matched event or a review row.
      continue;
    }
    const event = _shapeEvent(g, metricKey);
    event.override = override || null;
    if (g.confidence === 'review' && override !== 'merge') {
      reviewGroups.push(event);
    } else {
      shapedEvents.push(event);
    }
  }

  const events = _sortEvents(shapedEvents, sortKey);
  // Review groups always sort by recency (most recent first) — no metric gap.
  reviewGroups.sort(_recencyCmp);

  // Screen-wide all-blank detection (9G): every measurable arm across every main
  // event is null on the metric → the view shows the all-blank empty state.
  const anyMeasurable = events.some((e) => e.measurableCount > 0);

  return {
    ...base,
    sort: sortKey,
    events,
    reviewGroups,
    allBlank: events.length > 0 && !anyMeasurable,
  };
}

export default shapeComparePage;
