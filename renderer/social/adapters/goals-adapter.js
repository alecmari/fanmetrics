// adapters/goals-adapter.js — thin async wrapper + VM shaping around
// window.api.v2.goals.* (the §2 Goals data layer).
//
// Goals are ARTIST-LEVEL (FK accounts, never persona-scoped). personaId is
// accepted only to scope a cadence goal's contributing items. Provides:
//   loadGoalsVM(accountId, personaId)  → { goals: [GoalProgressResult], capturable }
//   goalCardVM(goal)                   → display props for the BAR + PACE-MARKER card
//   createGoal(accountId, payload)     → { ok, goal } | { ok:false, error }
//   archiveGoal(accountId, id)         → { ok, archived } | { ok:false, error }
//
// The card style is a HORIZONTAL BAR WITH A PACE MARKER (owner-confirmed,
// BUILD-PLAN §1 — not a ring): the visible pace line is the differentiator. The
// honest-scaling rule lives HERE: the bar fills to TRUE pct on a 0–100 scale
// (never stretch-to-max), null pct → skeleton (no fabricated fill), null matched
// → '—' (never a fake 0). Import only from lib.js (adapter rule — no view/app imports).

import { formatCompactNumber, formatDateLabel, getPlatformMeta } from '../lib.js';
import { fmtPct, APPROX, THIN } from '../lib/passport-format.js';

function clamp01(v) {
  // null/undefined → null (honesty: a missing pct is NOT 0 — Number(null) is 0,
  // so guard before coercing or a no-data goal would render a fake 0-fill bar).
  if (v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(1, n));
}

const TYPE_LABEL = {
  content_cadence: 'Cadence',
  placement_target: 'Placements',
  metric_target: 'Growth',
};

const METRIC_LABEL = {
  followers: 'followers',
  monthly_listeners: 'monthly listeners',
  listeners: 'listeners',
};

// Status chip: { label, tone, icon } — tone is a valid badge() token, and the
// label + icon ALSO carry the meaning (never color-only, per the a11y rule).
// Tones are semantic tokens (success/warn/muted) — never --accent (anti-slop #2:
// accent is interactive-only). behind = amber warn, NOT red --bad (stale/behind is
// a pace warning, not a failure). Placement "no_data" before any acceptance is the
// honest waiting state, not a red "behind".
function statusChip(goal) {
  switch (goal.status) {
    case 'achieved': return { label: 'Achieved', tone: 'success', icon: 'check' };
    case 'on_track': return { label: 'On track', tone: 'success', icon: 'trending-up' };
    case 'behind':   return { label: 'Behind', tone: 'warn', icon: 'alert-triangle' };
    case 'no_data':
    default:
      // Stale metric (the bar still shows last-known travel) → 'Data stale' amber,
      // NOT 'No data yet' (which would contradict a filled bar). Amber, never red.
      if (goal.dataGapWarning && /^Last data /.test(goal.dataGapWarning)) {
        return { label: 'Data stale', tone: 'warn', icon: 'clock' };
      }
      // 'Awaiting acceptances' only for a genuine captured ZERO (matched === 0).
      // matched === null is the DB-error/no-snapshot path → 'No data yet', not the
      // curator-schedule waiting copy.
      if (goal.type === 'placement_target' && goal.matched === 0) {
        return { label: 'Awaiting acceptances', tone: 'muted', icon: 'clock' };
      }
      return { label: 'No data yet', tone: 'muted', icon: 'clock' };
  }
}

// The window/deadline label shown under the title.
function windowLabel(goal) {
  if (goal.windowUnit === 'week') return 'This week';
  if (goal.windowUnit === 'month') return 'Last 28 days';
  // deadline — windowEnd is the computed field (always set by currentWindow);
  // windowAnchor is the raw stored value. Prefer the computed one.
  const d = formatDateLabel(goal.windowEnd || goal.windowAnchor);
  return d ? `by ${d}` : 'by deadline';
}

// The scope/meta sub-line (platform + marker / metric).
function metaLine(goal) {
  if (goal.type === 'content_cadence') {
    const parts = [];
    parts.push(goal.platform ? (getPlatformMeta(goal.platform).name || goal.platform) : 'All platforms');
    if (goal.marker) parts.push(goal.marker);
    return parts.join(' · ');
  }
  if (goal.type === 'placement_target') {
    return goal.platform ? `${getPlatformMeta(goal.platform).name || goal.platform} placements` : 'Playlist placements';
  }
  // metric_target
  const plat = goal.platform ? (getPlatformMeta(goal.platform).name || goal.platform) : '';
  const metric = METRIC_LABEL[goal.metricKey] || goal.metricKey || 'metric';
  return plat ? `${plat} · ${metric}` : metric;
}

// The noun for the count line, type-aware.
function countNoun(goal) {
  return goal.type === 'content_cadence' ? 'posts'
    : goal.type === 'placement_target' ? 'placements'
    : (METRIC_LABEL[goal.metricKey] || '');
}

// The "N of M" count line, type-aware. null matched → '—' (never a fake 0).
// FU-IMPORT import2: `matchedApprox` (read model) = the metric figure is a rounded
// K/M imported reading → `≈ 12.7K`, never printed as exact. matchedFigure is the
// ONE place that mark is applied; every goal surface (this card VM, the Today
// goal + goal-tracker widgets) prints its current figure through it, with its own
// formatter (compact here, exact on the widgets). null when there is no figure.
export function matchedFigure(goal, fmt = formatCompactNumber) {
  if (!goal || goal.matched == null) return null;
  const n = fmt(goal.matched);
  if (n == null) return null;
  return (goal.type === 'metric_target' && goal.matchedApprox === true ? APPROX + THIN : '') + n;
}

function matchedText(goal) {
  if (goal.matched == null) return '—';
  if (goal.type !== 'metric_target') return String(goal.matched);
  return matchedFigure(goal) ?? '—';
}

function countLabel(goal) {
  const matched = matchedText(goal);
  const target = goal.type === 'metric_target' ? (formatCompactNumber(goal.target) ?? '—') : String(goal.target);
  const noun = countNoun(goal);
  return noun ? `${matched} of ${target} ${noun}` : `${matched} of ${target}`;
}

// The contextual primary note for waiting / early / stale / sparse states —
// distinct from the count caveat (dataGapWarning). null when none applies.
function stateNote(goal) {
  if (goal.status === 'no_data') {
    // Anti-nag: placement goal with no acceptance yet, deadline not passed.
    if (goal.type === 'placement_target' && (goal.matched == null || goal.matched === 0)) {
      return 'Acceptances are confirmed by curators on their own schedule — this updates when one lands.';
    }
    // Metric stale / sparse: the engine's dataGapWarning already phrases it
    // ("Last data N days ago" / "Not enough data") — surfaced as the caveat below.
    return null;
  }
  // Too early to judge pace (deadline goals, <25% elapsed): on_track but no marker.
  if (typeof goal.elapsedFrac === 'number' && goal.elapsedFrac < 0.25 && goal.windowUnit === 'deadline') {
    const d = formatDateLabel(goal.windowEnd || goal.windowAnchor);
    return d ? `Tracking started — check back around ${d}.` : 'Tracking started — check back soon.';
  }
  return null;
}

/**
 * goalCardVM(goal) — pure shaping of one GoalProgressResult into bar+pace-marker
 * display props. No I/O, so it is directly unit-testable.
 */
export function goalCardVM(goal) {
  const g = goal || {};
  // An achieved goal is 100% by definition — so a metric goal whose baseline was
  // never captured (pct null) still shows a full bar, not a contradictory
  // 'Achieved' chip beside a no-data skeleton.
  let pct = clamp01(g.pct); // null when not computable
  if (pct == null && g.status === 'achieved') pct = 1;
  const hasBar = pct != null;
  let chip = statusChip(g);
  // Coherence: a positive (success) chip beside a no-bar skeleton — e.g. an
  // on_track metric goal whose baseline was never captured (pct null) — is
  // contradictory. Degrade the chip to a muted "Not enough data" so the chip and
  // the (absent) bar agree.
  if (!hasBar && chip.tone === 'success') chip = { label: 'Not enough data', tone: 'muted', icon: 'clock' };
  const isStale = !!(g.dataGapWarning && /^Last data /.test(g.dataGapWarning));

  // Pace marker = "expected by now" position (elapsedFrac). Shown only mid-window
  // (>=25% and <100% elapsed) and only when projection is allowed (trendSince set).
  // Cadence windows are trailing-to-today (elapsedFrac == 1) → no marker (it would
  // sit on the target line). Anti-nag/stale/sparse → trendSince null → no marker.
  const ef = typeof g.elapsedFrac === 'number' ? g.elapsedFrac : null;
  const showPaceMarker = g.trendSince != null && ef != null && ef >= 0.25 && ef < 1;
  const paceFrac = showPaceMarker ? clamp01(ef) : null;

  const isMetric = g.type === 'metric_target';
  // Sparkline values: drop null/undefined BEFORE coercing (Number(null) is 0 — a
  // null point must not become a fake 0 in the path), then require ≥3 finite points.
  // sparkDates is the SAME filter applied to each point's own `date` (goals-
  // read-model.js:298 — `contributingItems: hist.map((p) => ({ date, value }))`),
  // kept index-aligned with sparkVals so the view can pass real per-point date
  // labels into sparkline()'s `labels` option (W-INT-2 INSPECT target — the
  // read model carries no per-point provenance/captured-at for goal snapshots,
  // so a Lens opened here honestly omits the Source/Captured rows, same as
  // every other prov-map-less chart).
  const sparkPairs = (isMetric && Array.isArray(g.contributingItems))
    ? g.contributingItems
      .map((p) => (p && p.value != null ? { date: p.date || null, value: Number(p.value) } : null))
      .filter((p) => p && Number.isFinite(p.value))
    : [];
  const spark = sparkPairs.length >= 3 ? sparkPairs.map((p) => p.value) : null;
  const sparkDates = sparkPairs.length >= 3 ? sparkPairs.map((p) => p.date) : null;

  return {
    id: g.id != null ? String(g.id) : '',
    type: g.type || '',
    typeLabel: TYPE_LABEL[g.type] || 'Goal',
    title: String(g.title || ''),
    status: g.status || 'no_data',
    statusLabel: chip.label,
    statusTone: chip.tone,
    statusIcon: chip.icon,
    pct,
    pctLabel: pct != null ? fmtPct(pct * 100) : null,
    hasBar,
    // null when not computable (NEVER a fabricated 0 — the view gates on hasBar).
    barFrac: pct,
    showPaceMarker,
    paceFrac,
    matchedDisplay: matchedText(g),
    matchedApprox: isMetric && g.matchedApprox === true,
    targetDisplay: isMetric ? (formatCompactNumber(g.target) ?? '—') : String(g.target),
    countLabel: countLabel(g),
    countNoun: countNoun(g),
    windowLabel: windowLabel(g),
    metaLine: metaLine(g),
    stateNote: stateNote(g),
    caveat: g.dataGapWarning != null ? String(g.dataGapWarning) : null,
    isStale,
    lastDataLabel: g.lastDataAt ? `Updated ${formatDateLabel(g.lastDataAt)}` : null,
    spark,
    sparkDates,
  };
}

// ── loadGoalsVM ──────────────────────────────────────────────────────────────
// Honest empty: returns { goals: [], capturable: {} } on any failure (never throws).
export async function loadGoalsVM(accountId, personaId = null) {
  if (!accountId) return { goals: [], capturable: {} };
  try {
    const opts = personaId ? { personaId } : null;
    const result = await window.api.v2.goals.list(accountId, opts);
    const goals = (result && Array.isArray(result.goals)) ? result.goals : [];
    const capturable = (result && result.capturable && typeof result.capturable === 'object') ? result.capturable : {};
    return { goals, capturable };
  } catch (_) {
    return { goals: [], capturable: {} };
  }
}

// ── createGoal ───────────────────────────────────────────────────────────────
export async function createGoal(accountId, payload = {}) {
  if (!accountId) return { ok: false, error: 'No active artist' };
  try {
    const result = await window.api.v2.goals.create(accountId, payload);
    if (result && result.ok) return { ok: true, goal: result.goal };
    return { ok: false, error: (result && result.error) || 'Could not create goal' };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Could not create goal' };
  }
}

// ── archiveGoal ──────────────────────────────────────────────────────────────
export async function archiveGoal(accountId, id) {
  if (!accountId || id == null) return { ok: false, error: 'accountId and id are required' };
  try {
    const result = await window.api.v2.goals.archive(accountId, id);
    if (result && result.ok) return { ok: true, archived: result.archived ?? 0 };
    return { ok: false, error: (result && result.error) || 'Could not archive goal' };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Could not archive goal' };
  }
}
