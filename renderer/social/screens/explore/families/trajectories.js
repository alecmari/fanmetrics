// screens/explore/families/trajectories.js — S9 · U4, family: POST TRAJECTORIES.
//
// THE QUESTION (S9-EXPLORE-REDESIGN.md §2.7): "How do my posts behave in
// their first {7/14/30} days?" — chip: `days`.
//
// THE READ: `window.api.v2.cohortTrajectories.load` — per-post
// ENGAGEMENT-OVER-POST-AGE series, t=0-aligned at each post's own
// `published_at` (electron/v2/read-models/cohort-trajectories-read-model.js).
// Cohorts (publish-window buckets) are the read model's own grouping unit;
// this family flattens every SURFACED cohort's posts into one t=0-aligned set
// and truncates each post's series to the `days` window — a pure, client-side
// re-derivation over the one fetched payload, so the chip never re-reads.
//
// DEVIATION FROM THE DESIGN DOC'S OWN SHORTHAND, RECORDED: §2.7 describes this
// family's chart as "a t=0-aligned cohort band + median line." The read
// model's OWN header rules that out for the same reason lift.js's header
// rules out a fabricated baseline: "There is no synthetic 'average' curve
// fabricated across posts with different capture cadences — the renderer
// draws one small panel per post." A median-across-days line would need a
// value at every day for every post, and posts are captured on independent,
// irregular schedules — smoothing that into one curve manufactures a shape
// the captures do not show. This family draws the REAL per-post lines,
// t=0-aligned, and states a real summary statistic (the median engagement
// rate across every capture that fell inside the window) rather than a
// synthesized per-day curve.
//
// GAP-HONESTY: a post with fewer than 2 capture points inside the window
// (read model's `thin: true`, or fewer than 2 points survive the `days`
// truncation) is EXCLUDED from the chart's lines, EXCLUDED from the median the
// register states, and COUNTED in the rail — never drawn as a flat line across
// two guessed endpoints, and never quietly folded into the one statistic whose
// unit line names the drawn posts as its population (AB2-1).
//
// PERSONA SCOPING: SOCIAL. `personaId` is forwarded to the read exactly as
// outliers/crossplat/timing do — this reads the same posts universe.

import { escapeHtml, formatFullNumber } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { lineChart } from '../../../components/chart-lines.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../../components/popover-content.js';
import { registerFamilyBody } from '../view.js';
import { defaultParams, paramLabel } from '../families.js';
import { unanswerable, value } from '../answer-shape.js';
import { renderAnswerRegister, withFoot } from '../answer-register.js';
import { famWhy, finiteNum } from './growth.js';

// ── 0 · CONSTANTS ───────────────────────────────────────────────────────────

export const TRAJECTORY_DAYS = Object.freeze(['7', '14', '30']);
// A post's t=0 line is drawn only when >= 2 of its points survive the window
// truncation — mirrors the read model's own MIN_POINTS_FOR_TRAJECTORY floor.
const MIN_POINTS_IN_WINDOW = 2;
// Small-multiples cap: enough to read as a shape, never so many the chart
// becomes an unreadable mat of lines.
const CHART_POST_CAP = 18;

// ── 1 · THE ⓘ BODIES ────────────────────────────────────────────────────────

const POP_PREFIX = 'xp:trajectories:'; // S9 U7 consolidated `xp:` ⓘ idiom
function popArg(v) { return encodeURIComponent(v == null ? '' : String(v)); }
export function trajPopKey(kind, ...args) {
  return POP_PREFIX + [popArg(kind)].concat(args.map(popArg)).join(':');
}
function decodeKey(rest) {
  return String(rest || '').split(':').map((s) => { try { return decodeURIComponent(s); } catch (_) { return s; } });
}
registerPopKeys({
  [POP_PREFIX]: (rest) => {
    const parts = decodeKey(rest);
    if (parts[0] === 'noband') {
      return popKicker('why there is no average line')
        + popBody('Every post is captured on its own, irregular schedule, so there is no shared '
          + 'day-by-day grid to average across without inventing values for the days a post was '
          + 'not captured.')
        + popMeta('Each line below is one real post’s own captures, aligned so day 0 is its publish '
          + 'moment. The figure above is a real median of the captures that exist, not a smoothed curve.');
    }
    if (parts[0] === 'thin') {
      return popKicker('measured against too little')
        + popBody(`${parts[1] || '0'} post(s) have fewer than ${MIN_POINTS_IN_WINDOW} captures inside `
          + 'this window, so no line is drawn for them.')
        + popMeta('A single capture is a point, not a trajectory — it is counted rather than drawn '
          + 'as a flat guess.');
    }
    return '';
  },
});

// ── 2 · THE LOADER ───────────────────────────────────────────────────────────

/**
 * loadTrajectoriesFamilyVM(accountId, { personaId }) →
 *   { unread, totalEligiblePosts, suppressedCohortCount, posts } | null
 *
 * `posts` is every post from every SURFACED cohort (`_buildPostEntry`'s shape:
 * `{ postId, platform, basePlatform, postType, caption, publishedAt,
 * pointCount, thin, series }`), unflattened by day window — the `days` chip
 * truncates it in the pure derivation below. `null` = no artist selected.
 */
export async function loadTrajectoriesFamilyVM(accountId, { personaId } = {}) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const load = api && api.v2 && api.v2.cohortTrajectories && api.v2.cohortTrajectories.load;
  if (typeof load !== 'function') return { unread: true, totalEligiblePosts: 0, suppressedCohortCount: 0, posts: [] };
  try {
    const raw = await load(accountId, { personaId: personaId || null });
    const cohorts = raw && Array.isArray(raw.cohorts) ? raw.cohorts : null;
    if (!cohorts) return { unread: true, totalEligiblePosts: 0, suppressedCohortCount: 0, posts: [] };
    const posts = [];
    for (const c of cohorts) {
      for (const p of (Array.isArray(c.posts) ? c.posts : [])) posts.push(p);
    }
    return {
      unread: false,
      totalEligiblePosts: Number.isFinite(Number(raw.totalEligiblePosts)) ? Number(raw.totalEligiblePosts) : posts.length,
      suppressedCohortCount: Number.isFinite(Number(raw.suppressedCohortCount)) ? Number(raw.suppressedCohortCount) : 0,
      posts,
    };
  } catch (_) {
    return { unread: true, totalEligiblePosts: 0, suppressedCohortCount: 0, posts: [] };
  }
}

// ── 3 · THE DERIVATION (pure) ───────────────────────────────────────────────

/**
 * trajectoriesVM(raw, params) →
 * ```
 * {
 *   unread, days, daysLabel,
 *   totalEligiblePosts, suppressedCohortCount, surfacedPosts,
 *   drawable: [{ postId, basePlatform, caption, points:[{dayOffset,engagementRate}] }],
 *   thin: number,               // surfaced posts with < MIN_POINTS_IN_WINDOW in-window
 *   sampleCount: number,        // in-window points across every drawable post
 *   medianEngagement: number|null,
 *   asOf: string|null,
 * }
 * ```
 */
export function trajectoriesVM(raw, params) {
  const p = (params && params.trajectories) || defaultParams().trajectories;
  const days = TRAJECTORY_DAYS.indexOf(String(p.days)) >= 0 ? String(p.days) : TRAJECTORY_DAYS[0];
  const daysLabel = paramLabel('trajectories', 'days', days) || (days + ' days');
  const dayLimit = Number(days);
  const base = {
    unread: !!(raw && raw.unread), days, daysLabel,
    totalEligiblePosts: 0, suppressedCohortCount: 0, surfacedPosts: 0,
    drawable: [], thin: 0, sampleCount: 0, medianEngagement: null, asOf: null,
  };
  if (!raw || raw.unread) return base;
  base.totalEligiblePosts = Number.isFinite(Number(raw.totalEligiblePosts)) ? Number(raw.totalEligiblePosts) : 0;
  base.suppressedCohortCount = Number.isFinite(Number(raw.suppressedCohortCount)) ? Number(raw.suppressedCohortCount) : 0;
  const posts = Array.isArray(raw.posts) ? raw.posts : [];
  base.surfacedPosts = posts.length;

  const rates = [];
  let latestAsOf = null;
  for (const post of posts) {
    const series = Array.isArray(post.series) ? post.series : [];
    // AB2-6: `dayOffset >= 0` is admitted, not clamped. A capture stamped
    // BEFORE its own post's publish instant (clock skew, a corrected
    // published_at, a back-dated import) is not a day-0 reading — folding it
    // onto day 0 would put a value on the axis at a moment the post did not
    // exist. It is dropped from the window instead.
    const windowed = series.filter((pt) => pt && Number.isFinite(pt.dayOffset)
      && pt.dayOffset >= 0 && pt.dayOffset <= dayLimit);
    // AB2-1: the median pools captures from DRAWABLE posts ONLY. The rates
    // used to be accumulated for every surfaced post, including the `thin`
    // ones excluded from the chart — so the register's own unit line ("median
    // of N captures across M posts") named a post count that did not produce
    // N. One statistic, one population: the posts whose lines are drawn.
    if (windowed.length >= MIN_POINTS_IN_WINDOW) {
      for (const pt of windowed) {
        const r = finiteNum(pt.engagementRate);
        if (r !== null) rates.push(r);
        if (pt.capturedAt && (!latestAsOf || pt.capturedAt > latestAsOf)) latestAsOf = pt.capturedAt;
      }
      base.drawable.push({
        postId: post.postId,
        basePlatform: post.basePlatform,
        caption: post.caption || 'Untitled post',
        points: windowed.map((pt) => ({ dayOffset: pt.dayOffset, engagementRate: pt.engagementRate })),
      });
    } else {
      base.thin += 1;
    }
  }
  base.sampleCount = rates.length;
  base.asOf = latestAsOf;
  if (rates.length) {
    const sorted = rates.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    base.medianEngagement = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  }
  return base;
}

// ── 4 · THE ANSWER (pure) ───────────────────────────────────────────────────

export function trajectoriesAnswer(raw, params) {
  const v = trajectoriesVM(raw, params);
  if (v.unread) {
    return unanswerable('Post trajectories could not be read.',
      'This is an unreadable read, not an empty one — no trajectory is measured rather than a '
      + 'measurement that might be missing posts in a way this screen cannot see.');
  }
  if (!v.surfacedPosts) {
    return unanswerable('No cohort has enough posts to show a trajectory yet.',
      v.totalEligiblePosts
        ? `${formatFullNumber(v.totalEligiblePosts)} eligible post`
          + `${v.totalEligiblePosts === 1 ? '' : 's'} exist, but every publish-window cohort they `
          + `fall into has fewer than 3 posts, so ${formatFullNumber(v.suppressedCohortCount)} `
          + `cohort${v.suppressedCohortCount === 1 ? '' : 's'} ${v.suppressedCohortCount === 1 ? 'is' : 'are'} `
          + 'held back rather than shown as a trend built from noise.'
        : 'No post with a known publish date has been captured yet, so there is nothing to align at '
          + 'day zero.');
  }
  // AB2-1: with the median now pooled from drawable posts only, "no median"
  // has two distinct causes and each gets its own reason. The old single
  // branch said "none has a metric capture" — false whenever thin posts DID
  // carry one capture each.
  if (!v.drawable.length) {
    return unanswerable(
      `No post carries ${MIN_POINTS_IN_WINDOW} captures inside its first ${v.daysLabel} yet.`,
      `${formatFullNumber(v.surfacedPosts)} post${v.surfacedPosts === 1 ? '' : 's'} `
      + `${v.surfacedPosts === 1 ? 'is' : 'are'} in scope`
      + (v.thin
        ? `, and ${formatFullNumber(v.thin)} of ${v.thin === 1 ? 'them carries' : 'them carry'} fewer than `
          + `${MIN_POINTS_IN_WINDOW} captures at or before day ${v.days} of its own publish date. `
          + 'A single capture is a point, not a trajectory, and it is counted here rather than '
          + 'folded into a median that would then be a figure about capture timing.'
        : `, but none has a metric capture at or before day ${v.days} of its own publish date.`));
  }
  if (v.medianEngagement === null) {
    return unanswerable(`No engagement rate could be read inside the first ${v.daysLabel}.`,
      `${formatFullNumber(v.drawable.length)} post${v.drawable.length === 1 ? '' : 's'} `
      + `${v.drawable.length === 1 ? 'has' : 'have'} captures inside the window, but not one of those `
      + 'captures carries a readable engagement rate.');
  }
  return value({
    sentence: `Posts run a median ${fmtPct(v.medianEngagement)} engagement in their first ${v.daysLabel}`,
    val: v.medianEngagement,
    signed: false,
    unit: `engagement rate · median of ${formatFullNumber(v.sampleCount)} `
      + `capture${v.sampleCount === 1 ? '' : 's'} across ${formatFullNumber(v.drawable.length)} post`
      + `${v.drawable.length === 1 ? '' : 's'}`,
    asOf: v.asOf,
    series: [],
    prov: `Median of every engagement-rate capture across ${formatFullNumber(v.drawable.length)} `
      + `post${v.drawable.length === 1 ? '' : 's'} that had at least ${MIN_POINTS_IN_WINDOW} captures `
      + `inside the first ${v.daysLabel} of its own publish date — not a per-day average, which would `
      + 'need a value on a shared grid this data does not have. Scoped to the persona in view.',
  });
}

// ── 5 · THE RENDER ──────────────────────────────────────────────────────────

function chartPanel(v) {
  if (!v.drawable.length) {
    return '<section class="xf-panel" aria-label="Post trajectories">'
      + noData('No post has enough captures inside this window to draw a line.',
        'A line needs at least two captures inside the window. The figure above rests on the '
        + 'captures that do exist; nothing is drawn to imply a shape they cannot show.')
      + '</section>';
  }
  const shown = v.drawable.slice(0, CHART_POST_CAP);
  const dayLimit = Number(v.days);
  const series = shown.map((post) => ({
    name: post.caption,
    platformKey: post.basePlatform || 'social',
    points: post.points.map((pt) => pt.engagementRate),
    xFracs: post.points.map((pt) => Math.max(0, Math.min(1, pt.dayOffset / Math.max(1, dayLimit)))),
    dotless: shown.length > 6,
  }));
  const allVals = shown.flatMap((post) => post.points.map((pt) => pt.engagementRate)).filter((n) => Number.isFinite(n));
  const yMax = allVals.length ? Math.max(...allVals) * 1.1 : 1;
  const body = lineChart({
    series,
    xLabels: ['day 0', 'day ' + Math.round(dayLimit / 2), 'day ' + dayLimit],
    xLabelFracs: [0, 0.5, 1],
    yMin: 0,
    yMax,
    height: 240,
    ariaLabel: `Engagement rate over the first ${v.days} days after publish for `
      + `${shown.length} post${shown.length === 1 ? '' : 's'}, aligned at day zero`,
    tipFmt: (n) => fmtPct(n),
  });
  const overflow = v.drawable.length - shown.length;
  return '<section class="xf-panel" aria-label="Post trajectories">'
    + '<header class="xf-phead"><span class="xf-kicker">each line is one post, aligned at day 0'
    + famWhy(trajPopKey('noband'), 'Why there is no averaged line') + '</span></header>'
    + '<div class="xf-liftchart">' + body + '</div>'
    + (overflow > 0
      ? `<p class="xf-note">${escapeHtml(String(overflow))} more post${overflow === 1 ? '' : 's'} `
        + 'in scope, not drawn — the figure above still includes every capture behind them.</p>'
      : '')
    + '</section>';
}

function limitNotes(v) {
  let out = '';
  if (v.thin > 0) {
    out += '<p class="xf-excl">' + escapeHtml(String(v.thin))
      + (v.thin === 1 ? ' post has' : ' posts have')
      + ` fewer than ${MIN_POINTS_IN_WINDOW} captures inside this window, so ` + (v.thin === 1 ? 'it is' : 'they are')
      + ' not drawn.'
      + famWhy(trajPopKey('thin', String(v.thin)), 'Why some posts are not drawn')
      + '</p>';
  }
  if (v.suppressedCohortCount > 0) {
    out += '<p class="xf-excl">' + escapeHtml(String(v.suppressedCohortCount))
      + (v.suppressedCohortCount === 1 ? ' publish-window cohort has' : ' publish-window cohorts have')
      + ' fewer than 3 posts and ' + (v.suppressedCohortCount === 1 ? 'is' : 'are') + ' held back — a '
      + 'trend built from one or two posts is noise wearing a label.</p>';
  }
  return out;
}

export function renderTrajectoriesBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.trajectories : undefined;
  if (raw === undefined || raw === null) {
    return routeAbsence(noData(
      'Post trajectories have not been read for this screen yet.',
      'Nothing is drawn until the cohort-trajectories read lands.',
    ));
  }
  const v = trajectoriesVM(raw, params);
  const ans = trajectoriesAnswer(raw, params);
  if (ans.kind === 'unanswerable') return renderAnswerRegister(ans) + withFoot('', limitNotes(v));
  return renderAnswerRegister(ans) + withFoot(chartPanel(v), limitNotes(v));
}

registerFamilyBody('trajectories', renderTrajectoriesBody);
