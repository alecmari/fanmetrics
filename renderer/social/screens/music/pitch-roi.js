// screens/music/pitch-roi.js — Pitch-ROI ledger view-model shaping (S5-M3,
// DESIGN-SPEC §4.4 / ledger A2 / curator CRM board A6).
//
// MUSIC-OWNED WRAPPER around the raw window.api.v2.pitchRoi.load(accountId,
// opts) response: this is a Music-only display concern (curator-card
// capping/expansion, aging-tone thresholds, honest cost-per-acceptance
// formatting), not something that
// belongs in electron/v2/read-models/pitch-roi-read-model.js itself, which
// already returns numeric/ISO fields shaped exactly per its own JSDoc
// (funnel/costs/curators/aging/bySong). No new IPC call here — the RAW read
// model is fetched once by screens/music/handlers.js's _loadPitchingSection()
// (D3 lazy load) and stored on state.pitchRoi; this module's ONLY job is to
// turn those raw numbers/ISO dates into display-ready strings + tone flags so
// the view (pitch-roi-view.js) stays a pure string-formatter with no math.
//
// Curator cap: the read model itself already caps at 25 (MAX_CURATORS,
// pitch-roi-read-model.js), ranked by acceptances first (2026-09-24
// optimize-16 #31) and stated via `curatorTotals`. Per the brief ("ranked cards ... max 10 + 'show
// all' expanding to 25") this module does NOT re-slice the array — it passes
// the full (<=25) curators list through untouched, and the VIEW is
// responsible for the 10/25 display cap + the expand toggle (render-only UI
// state, no re-fetch — mirrors catalog-view-mode-set's render-only shape).
//
// Aging tone: DESIGN-SPEC / this brief's own wording — "ageDays tone (warn
// >14d)". A null ageDays (no date_pitched to compute from — the read model's
// own honest-null contract) never gets a warn tone; it renders a plain "—".
import { escapeHtml, formatFullNumber, relativeLabel, shortDateLabel } from '../../lib.js';
import { fmtDayOffset } from '../../lib/passport-format.js';

const AGING_WARN_DAYS = 14;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

// 2026-09-24 optimize-16 (#9-pitch): a date-only value ("2026-09-24") is a
// CALENDAR DAY, not an instant. relativeLabel parsed it as UTC midnight and
// printed "15h ago" for a pitch logged today. Date-only values are counted in
// whole local calendar days — today / yesterday / Nd ago, then the date
// itself past 30 days (relativeLabel's own switch-over). Full timestamps keep
// relativeLabel. `now` is injectable for tests.
export function dayLabel(value, emptyLabel = '—', now = new Date()) {
  const m = typeof value === 'string' ? DATE_ONLY.exec(value.trim()) : null;
  if (!m) return relativeLabel(value, emptyLabel);
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(day.getTime())) return emptyLabel;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // Round, not floor: a DST day is 23 or 25 hours long.
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  // release-18: the one Intl day ladder ("today", "yesterday", "6 days ago").
  if (days >= 0 && days < 30) return fmtDayOffset(-days);
  return shortDateLabel(value.trim());
}

// The honest wording when no cost was captured (missing is never 0).
export const NO_CREDIT_COST_LABEL = 'No credit cost recorded';

// "N credits" / "N credit" unit suffix, matching playlisting/compute.js's own
// withCreditUnit convention (kept as a LOCAL copy rather than importing a
// private, unexported helper from a sibling screen's compute.js).
function _creditsLabel(n) {
  const num = Number(n) || 0;
  const unit = Math.abs(num) === 1 ? 'credit' : 'credits';
  return `${formatFullNumber(num)} ${unit}`;
}

// Format a funnel bucket (overall or one perPlatform entry) into display
// strings. acceptRatePct stays a raw number|null for the view to decide
// rendering (a null rate never becomes a fabricated "0%").
function _formatFunnelBucket(bucket) {
  return {
    submitted: Number(bucket.submitted) || 0,
    pending: Number(bucket.pending) || 0,
    accepted: Number(bucket.accepted) || 0,
    rejected: Number(bucket.rejected) || 0,
    acceptRatePct: bucket.acceptRatePct != null ? Number(bucket.acceptRatePct) : null,
  };
}

function _formatCurator(c) {
  return {
    name: c.name || 'Unknown curator',
    pitches: Number(c.pitches) || 0,
    accepted: Number(c.accepted) || 0,
    rejected: Number(c.rejected) || 0,
    pending: Number(c.pending) || 0,
    acceptRatePct: c.acceptRatePct != null ? Number(c.acceptRatePct) : null,
    lastOutcomeLabel: dayLabel(c.lastOutcomeAt, 'No outcome yet'),
    platforms: Array.isArray(c.platforms) ? c.platforms.slice() : [],
  };
}

function _formatAgingRow(a) {
  const ageDays = a.ageDays != null ? Number(a.ageDays) : null;
  return {
    trackTitle: a.trackTitle || 'Untitled track',
    curator: a.curator || null,
    platform: a.platform || null,
    datePitchedLabel: dayLabel(a.datePitched, '—'),
    ageDays,
    ageLabel: ageDays != null ? `${ageDays}d` : '—',
    warnTone: ageDays != null && ageDays > AGING_WARN_DAYS,
  };
}

function _formatSong(s) {
  return {
    platformKey: s.platformKey || null,
    slug: s.slug || null,
    trackTitle: s.trackTitle || 'Untitled track',
    artistName: s.artistName || null,
    popularityScore: s.popularityScore != null ? Number(s.popularityScore) : null,
    popularityThreshold: s.popularityThreshold != null ? Number(s.popularityThreshold) : null,
    totalCreditsLabel: s.totalCredits != null ? _creditsLabel(s.totalCredits) : null,
    refundedCreditsLabel: (s.refundedCredits != null && Number(s.refundedCredits) > 0) ? _creditsLabel(s.refundedCredits) : null,
    approvedCount: s.approvedCount != null ? Number(s.approvedCount) : null,
    approvalPct: s.approvalPct != null ? Number(s.approvalPct) : null,
    recipients: s.recipients != null ? Number(s.recipients) : null,
    responses: s.responses != null ? Number(s.responses) : null,
    shared: s.shared != null ? Number(s.shared) : null,
    genres: Array.isArray(s.genres) ? s.genres.slice() : [],
  };
}

// formatPitchRoiVM(raw) → the display-ready VM pitch-roi-view.js renders.
// `raw` is exactly window.api.v2.pitchRoi.load()'s resolved value (or null —
// e.g. the channel doesn't exist on an old preload, or the fetch rejected;
// screens/music/handlers.js already .catch(() => null)s it). A null/undefined
// input returns null — the view renders the never-pitched empty state itself,
// this module never fabricates a placeholder VM.
export function formatPitchRoiVM(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const funnel = raw.funnel || {};
  const costs = raw.costs || {};
  const curators = Array.isArray(raw.curators) ? raw.curators : [];
  const aging = Array.isArray(raw.aging) ? raw.aging : [];
  const bySong = Array.isArray(raw.bySong) ? raw.bySong : [];

  const hasAnyPitches = (Number(funnel.submitted) || 0) > 0 || bySong.length > 0;

  return {
    hasAnyPitches,
    funnel: {
      ..._formatFunnelBucket(funnel),
      perPlatform: Array.isArray(funnel.perPlatform)
        ? funnel.perPlatform.map((p) => ({ platformKey: p.platformKey, label: p.label || p.platformKey, ..._formatFunnelBucket(p) }))
        : [],
    },
    costs: {
      // 2026-09-30 optimize-16: a missing cost is never 0. `creditsSpent` null /
      // absent (nothing recorded) reads "No credit cost recorded"; a recorded 0
      // stays "0 credits".
      creditsSpentLabel: (costs.creditsSpent != null && Number.isFinite(Number(costs.creditsSpent)))
        ? _creditsLabel(costs.creditsSpent)
        : NO_CREDIT_COST_LABEL,
      creditsRefundedLabel: (costs.creditsRefunded != null && Number(costs.creditsRefunded) > 0) ? _creditsLabel(costs.creditsRefunded) : null,
      // Honest null — NEVER Infinity/0 fabrication when there are zero
      // acceptances yet (pitch-roi-read-model.js's own contract). The view
      // renders this as an em dash, never "$0" or "Infinity".
      costPerAcceptanceLabel: costs.costPerAcceptance != null ? _creditsLabel(costs.costPerAcceptance) : null,
    },
    curators: curators.map(_formatCurator),
    // #31: the whole curator set behind the capped list (counts only) —
    // null when an older read did not carry it, never a fabricated zero.
    curatorTotals: raw.curatorTotals && typeof raw.curatorTotals === 'object' ? { ...raw.curatorTotals } : null,
    aging: aging.map(_formatAgingRow),
    bySong: bySong.map(_formatSong),
  };
}

// Escaped-safe helper the view can use for the funnel primitive's ariaLabel
// composition without re-importing escapeHtml in two places for one string.
export function escapeForAria(s) {
  return escapeHtml(String(s || ''));
}
