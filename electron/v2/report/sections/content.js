'use strict';

// SECTION: Content · Top posts & outliers.
//
// E-9: loadPostHistory is the Content Table's own read. The report prints the
// same rows in the same order the screen would, filtered by the composer's
// window rather than by a second query.
//
// OUTLIERS ARE OWN-ACCOUNT ONLY, AND THERE IS ONE RULE (2026-09-25 optimize-16
// w1ai integrator A). Every post's multiple is its "vs usual" ratio from
// presentation/post-performance.js (DESIGN-1.6 §4.6: the same account
// connection and post category, at the same age where ≥ 5 peers allow it,
// otherwise against their latest figures, "ages differ"), read as of the
// period's end. _withPerformance() joins it onto the rows with
// outlier-rule.attachPerformance, and rankByUsual / countOutliersByBasis read
// it, so the ranking, the outlier count and the printed "Vs typical" column
// are one definition. The report never compares one account's post to
// another's, and never ranks accounts against each other.
//
// ENGAGEMENT GAPS STAY TYPED. A post with no engagement rate is a post whose
// views were never captured — a different fact from zero engagement. The read
// model returns null for it and this serializer passes the null through
// untouched; collapsing it to 0 to make a column tidy is the class of defect
// E-8 exists to keep out of exports.

const { okSection, emptySection, block } = require('../section');
const {
  makeHonesty, scopeLine, source, limit, windowDays, periodWindow, captureDay, throughFor,
} = require('../honesty');
const { reportPlatformLabel } = require('../platform-labels');
const {
  OUTLIER_MULTIPLE, countOutliersByBasis, rankByUsual, attachPerformance,
} = require('../outlier-rule');

const TOP_POSTS = 10;
const TOP_POSTS_MAX = 50;

// ITEM 2 FIX (Codex cold-audit, HIGH): `serializeTrajectories` and
// `serializeShareLed` both used to call `loadCohortTrajectories(...,
// { range: days })` — a WALL-CLOCK-relative bound (`date('now', '-N days')`
// in the read model). A report composed for a past period ran that query
// against TODAY's date, not the report's own period, letting posts published
// after the report's stated window leak into both the trajectories chart and
// the share-led ranking (out-of-period posts contaminating the headline).
//
// Fix: resolve an explicit [startDate, endDate] pair before calling the read
// model. `ctx.window.end` wins when the composer supplies one. With none,
// anchor on the dataset's OWN latest eligible post date — never the wall
// clock — the same dataset-clock rule pitching.js's W4 fix applies to its
// own lane (electron/v2/report/sections/pitching.js's `serializeLifecycle`).
// The read model now accepts `startDate`/`endDate` directly
// (cohort-trajectories-read-model.js), superseding the old wall-clock
// `range` — which stays available, unmodified, for the Library screen's own
// live "last N days" call (ipc-handlers.js, genuinely means "right now").
function _resolveTrajectoryWindow(ctx, days) {
  const { loadCohortTrajectories } = require('../../read-models/cohort-trajectories-read-model');
  const { isoDateNDaysBefore } = require('../../read-models/_date-utils');

  if (!(days > 0)) return { startDate: null, endDate: null, rangeDays: null };

  // w0-4: the artist's newest capture (ctx.captureClock) is the next anchor —
  // the same end every other period section uses — before the lane's own
  // newest publish date.
  let endDate = (ctx.window && ctx.window.end) ? String(ctx.window.end).slice(0, 10) : null;
  if (!endDate && ctx.captureClock) endDate = String(ctx.captureClock).slice(0, 10);
  if (!endDate) {
    const discovery = loadCohortTrajectories(ctx.accountId, { personaId: ctx.personaId || undefined }) || {};
    endDate = discovery.latestPublishedDate ? String(discovery.latestPublishedDate).slice(0, 10) : null;
  }
  if (!endDate) {
    // No eligible post anywhere in the account's history — nothing to anchor
    // on. Fall back to the old wall-clock `range` so the call still returns
    // the honest "nothing eligible" empty state rather than throwing away
    // the days parameter entirely.
    return { startDate: null, endDate: null, rangeDays: days };
  }
  // Inclusive-both-ends span of exactly `days` calendar days, matching W5's
  // pitching.js fix (`days - 1` back from the end date).
  const startDate = isoDateNDaysBefore(endDate, Math.max(0, days - 1));
  return { startDate, endDate, rangeDays: null };
}

// DEPTH FIX (report R3, item 4): `ctx.params.metric` picks the SORT the read
// model already supports — `loadPostHistory`'s own `SORT_SQL` keys
// (post-history-read-model.js), verified at source rather than guessed. This
// is a field SELECTION over an existing read, the same posture content.js's
// own `serializeTrajectories` takes for its `ctx.params.metric` (batch 2).
//
// 2026-09-25 optimize-16 w0-4 (ask-reports-top-posts-are-recent-posts): the
// DEFAULT is now 'vsUsual' — posts ranked by how far they ran past their own
// account's usual views (the read model's `typicalMultiple`), which is what
// "Top posts & outliers" promises. It used to default to 'recent', so the
// section printed the 10 newest posts. 'recent' and the other sorts stay as
// explicit choices.
const TOP_POSTS_METRICS = Object.freeze(['vsUsual', 'recent', 'oldest', 'mostLikes', 'mostViews', 'topEngagement']);
const TOP_POSTS_DEFAULT_METRIC = 'vsUsual';
const TOP_POSTS_METRIC_LABEL = Object.freeze({
  vsUsual: 'Ranked by how far each post ran past its account’s usual views',
  recent: 'Most recent first', oldest: 'Oldest first', mostLikes: 'Most liked first',
  mostViews: 'Most viewed first', topEngagement: 'Highest engagement rate first',
});

// The whole period is read once to COUNT outliers (never the printed page).
// The read model clamps a page at 500; a period with more posts than that says
// so in its limits rather than counting a sample as the whole.
const POPULATION_CAP = 500;

// ── Owner-language platform labels ──────────────────────────────────────────
// 2026-09-24 optimize-16 (item 53): one report-wide table (../platform-labels)
// replaces the local dict whose capitalise fallback printed "Youtubemusic".
function _socialPlatformLabel(key) {
  return reportPlatformLabel(key);
}

// ── The one "vs usual" rule, joined onto post-history rows ──────────────────
//
// _performanceFor(ctx, rowLists, asOf) → loadPostPerformance results for
// every post id in the given row lists, from ONE read (the account's own
// uploads and metric points, read only), judged as of `asOf` (the period's
// capture-anchored end; a day means the end of that Central day). [] when
// there is no database. Joined onto rows with outlier-rule.attachPerformance.
// A row the loader could not judge — its post is not in this database — keeps
// the post-history `typicalMultiple`, which the rule reads as "ages differ"
// (outlier-rule.js INPUT); in the app every post-history row is in the
// database, so that path is only for detached callers.
function _performanceFor(ctx, rowLists, asOf) {
  const ids = new Set();
  for (const rows of rowLists) {
    for (const p of (Array.isArray(rows) ? rows : [])) if (p && p.id != null) ids.add(p.id);
  }
  if (!ids.size) return [];
  const { tryDb } = require('../../db/helpers/db-safe');
  const { loadPostPerformance } = require('../../read-models/presentation/post-performance');
  const db = tryDb();
  if (!db) return [];
  const vm = loadPostPerformance(db, ctx.accountId, { postIds: [...ids], asOf: asOf || undefined });
  return vm && vm.ok && Array.isArray(vm.results) ? vm.results : [];
}

// A printed row: the post-history row, with its multiple taken from the one
// rule. `typicalMultiple` (the column blocks.js prints as "Vs typical") becomes
// the rule's ratio, or null when the rule found no baseline, so the column can
// never disagree with the ranking or the count. `vsUsual` carries the basis
// and the rule's own words so a surface can mark "ages differ" (≈, muted) and
// print the base beside the multiple. The full performance object (peer ids,
// windows) stays out of the report.
function _printedRow(p) {
  if (!p || !p.performance) return p;
  const { performance: r, ...row } = p;
  const measured = r.basis !== 'none' && Number.isFinite(r.ratio);
  const words = r.words || {};
  return {
    ...row,
    typicalMultiple: measured ? r.ratio : null,
    vsUsual: {
      ratio: measured ? r.ratio : null,
      basis: r.basis,
      text: measured && words.badge ? words.badge.text : null,
      words: measured && words.badge ? words.badge.words : null,
      usual: measured ? (words.usual || null) : null,
      metric: r.metric ? r.metric.key : null,
      reasonText: measured ? null : (r.reasonText || null),
    },
  };
}

function serializeTopPosts(entry, ctx) {
  const { loadPostHistory } = require('../../read-models/post-history-read-model');

  // FULLY WINDOW-CAPABLE. w0-4: the period is an explicit [start, end] pair of
  // CAPTURE-anchored dates (honesty.periodWindow: ends on the artist's newest
  // capture, never on today), passed as the read model's own startDate/asOfDate
  // bounds. An explicit caller pair still wins inside periodWindow.
  const metric = TOP_POSTS_METRICS.includes(ctx.params && ctx.params.metric)
    ? ctx.params.metric : TOP_POSTS_DEFAULT_METRIC;
  // r4 (2026-09-25 optimize-16 w0r): the section VM's `params.metric` is the
  // metric this serializer ACTUALLY ranked by (the default 'vsUsual' when none
  // or an unknown one was sent), so the composer's "Ranked by" chip can show
  // what the engine did rather than guess.
  const vmCtx = { ...ctx, params: { ...((ctx.params && typeof ctx.params === 'object') ? ctx.params : {}), metric } };
  const topN = Number.isInteger(ctx.params && ctx.params.topN) && ctx.params.topN > 0
    ? Math.min(ctx.params.topN, TOP_POSTS_MAX) : TOP_POSTS;
  const platform = Array.isArray(ctx.params && ctx.params.platform)
    ? ctx.params.platform.filter((p) => typeof p === 'string' && p) : [];

  const days = windowDays(ctx);
  const period = periodWindow(ctx, days);
  const baseOpts = {};
  if (platform.length) baseOpts.platform = platform;
  if (ctx.personaId) baseOpts.personaId = ctx.personaId;
  if (period && period.start && period.end) {
    baseOpts.startDate = period.start;
    baseOpts.asOfDate = period.end;
  } else if (days) {
    baseOpts.rangeDays = days;
  }

  // ONE population read for the whole period — the outlier count and the
  // 'vsUsual' ranking both come from it, so the headline counts every post
  // published in the period, not the rows that happen to be printed.
  const popVm = loadPostHistory(ctx.accountId, { ...baseOpts, limit: POPULATION_CAP, sort: 'recent' }) || {};
  let population = Array.isArray(popVm.posts) ? popVm.posts : [];
  // A post with no publish date cannot be shown to belong to a period.
  if (days) population = population.filter((p) => p && p.publishedAt);
  const total = Number.isFinite(popVm.total) ? popVm.total : population.length;

  let posts;
  let vm = popVm;
  if (metric !== 'vsUsual') {
    vm = loadPostHistory(ctx.accountId, { ...baseOpts, limit: topN, sort: metric }) || {};
    posts = Array.isArray(vm.posts) ? vm.posts : [];
    if (days) posts = posts.filter((p) => p && p.publishedAt);
  }

  // THE ONE RULE (w1ai): every multiple below — the ranking, the count and the
  // printed column — is post-performance.js's, as of the period's end.
  const perfAsOf = (period && period.end) || (ctx.captureClock ? String(ctx.captureClock).slice(0, 10) : null);
  const perf = _performanceFor(ctx, [population, posts], perfAsOf);
  population = attachPerformance(population, perf);
  posts = metric === 'vsUsual'
    ? rankByUsual(population).slice(0, topN)
    : attachPerformance(posts, perf);
  posts = posts.map(_printedRow);

  const counted = countOutliersByBasis(population);
  const postPlatforms = population.map((p) => p && (p.platform || p.basePlatform)).filter(Boolean);

  const honesty = {
    // w0-4: how far the captures behind these posts run, per service — not the
    // requested window end, and never the wall clock.
    asOf: throughFor(ctx, postPlatforms),
    // Posts ARE persona-scoped territory — the scope line prints the persona
    // when one is in force, unlike every streaming section.
    scope: scopeLine(ctx),
    sources: [source('Post captures', 'capture', throughFor(ctx, postPlatforms))],
    stale: [],
    limits: [limit('posts', posts.length, total,
      `Posts are printed ${TOP_POSTS_METRIC_LABEL[metric].charAt(0).toLowerCase()}${TOP_POSTS_METRIC_LABEL[metric].slice(1)}; the full history stays in the app.`)],
    orientationTotals: [],
    methods: [
      `An outlier is a post that reached ${OUTLIER_MULTIPLE}× or more of its usual: the median of the same account’s posts of the same kind on the same platform in the 90 days before it, read at the same age where at least 5 such posts allow it, otherwise their latest figures (marked “ages differ”). Views where the platform reports them, likes where it does not. It is never measured against another account.`,
      counted.measured
        ? `${counted.sameAge.measured} of the ${counted.measured} measured ${counted.measured === 1 ? 'post was' : 'posts were'} compared at the same age; the rest against their peers’ latest figures.`
        : 'No post in this selection could be compared with a usual.',
      'A blank engagement rate means the post’s views were never captured. It is not a zero.',
      days
        ? `Only posts published inside the report’s period of ${days} days are ranked and counted.`
        : 'Every captured post is eligible, because this report covers all captures rather than a set period.',
      platform.length
        ? `Only these platforms were chosen for this section: ${platform.join(', ')}.`
        : 'Every connected platform is eligible.',
    ],
  };
  if (counted.unmeasured) {
    honesty.limits.push(limit('posts with a measurable multiple', counted.measured, counted.measured + counted.unmeasured,
      'A post without captured views, or on an account with too few posts to set a usual, has no multiple and is not counted either way.'));
  }
  if (total > population.length && total > POPULATION_CAP) {
    honesty.limits.push(limit('posts read for the outlier count', population.length, total,
      'More posts were published in this period than one read covers; the count is over the newest of them.'));
  }

  if (!posts.length) {
    return emptySection(entry, vmCtx,
      'No posts were captured inside this window, so there is nothing to rank.',
      honesty);
  }

  const blocks = [block({
    kind: 'post-table',
    title: 'Posts',
    caption: `${TOP_POSTS_METRIC_LABEL[metric]}, with each post’s multiple of its own usual on this account, at the same age where possible.`,
    provenance: 'Same read as the Content table.',
    data: posts,
  })];

  if (vm.aggregates) {
    // 2026-09-27 optimize-16 W2 integration (u28): the strip printed "Total
    // views 6,273,895", "Total likes" and an average engagement ADDED ACROSS
    // Facebook, Instagram, TikTok and YouTube — a cross-platform post total
    // (A27). Only the post count survives; each post's own figures are in the
    // table above, on its own platform.
    const count = vm.aggregates.count;
    blocks.push(block({
      kind: 'aggregate-strip',
      title: 'Across these posts',
      // w0-4: the read model computes aggregates over its whole filter set,
      // ignoring the page size — so they cover every post in the period.
      caption: 'The count covers every post in this period’s selection, not only the rows printed above. Views and likes are never added across platforms.',
      provenance: 'Same read as the Content table.',
      data: { postsInPeriod: typeof count === 'number' ? count : null },
    }));
  }

  // THE HEADLINE IS THE OUTLIER COUNT WITH ITS DENOMINATOR (w0-4). "8" used to
  // mean 8 of the 10 newest posts; for Delia it printed the page size (10)
  // when none qualified. Now: N of M measurable posts published in the period,
  // and 0 of M is printed as 0 — a counted zero, not an absence. With nothing
  // measurable there is no figure at all.
  const periodTail = days ? ` published in the last ${days} days` : '';
  let headline;
  if (!counted.measured) {
    headline = {
      sentence: `None of the posts${periodTail} has a measurable multiple of its account’s usual views, so no outliers can be counted.`,
      figure: null,
    };
  } else {
    headline = {
      // r4: "0 of 1 post", never "0 of 1 posts".
      sentence: counted.outliers === 1
        ? `1 of ${counted.measured} ${counted.measured === 1 ? 'post' : 'posts'}${periodTail} reached ${OUTLIER_MULTIPLE}× or more of its account’s usual views.`
        : `${counted.outliers} of ${counted.measured} ${counted.measured === 1 ? 'post' : 'posts'}${periodTail} reached ${OUTLIER_MULTIPLE}× or more of their account’s usual views.`,
      figure: counted.outliers,
      unit: `posts at ${OUTLIER_MULTIPLE}× usual or more`,
      basis: period ? 'period' : 'count',
      window: period,
    };
  }

  return okSection(entry, vmCtx, {
    headline,
    blocks,
    entities: {
      // FIELD NAMES, VERIFIED AGAINST THE SOURCE (report R3 item 4 follow-on):
      // `loadPostHistory`'s own row shape carries `platform`/`basePlatform`
      // (camelCase), never `platform_key`/`base_platform` — the field names
      // this line used to read, which do not exist on a row, so this bridge
      // entity was always empty and no bridge could ever form from this
      // section. Passed through as-is under its real name, not renamed —
      // renaming here would still be this composer reshaping a read model's
      // output instead of being a door onto it.
      postIds: posts.map((p) => p && p.id).filter((v) => v != null),
      platformKeys: posts.map((p) => p && (p.platform || p.basePlatform)).filter(Boolean),
    },
    honesty: makeHonesty(honesty),
  });
}

// ── How posts grow after publish (content.trajectories) ─────────────────────
//
// E-9: `loadCohortTrajectories` is the Library "cohorts" view's own read — a
// publish-window bucket (D2 in the read model's own header) of posts, each
// carrying its OWN day-aligned capture series (dayOffset from that post's own
// `published_at`, never a calendar date). This serializer prints exactly that
// shape: no averaging across posts, no synthetic "typical" curve — a cohort
// with fewer than 3 posts is already suppressed BY THE READ MODEL, and this
// file adds no second floor on top of it.
//
// METRIC. `ctx.params.metric` picks 'views' or 'engagementRate' (default
// 'views'); this is a field SELECTION, not a derivation — the read model
// already computed engagementRate, null-honestly, per point.
//
// WINDOW-CAPABLE, UNLIKE STREAMING. `range` narrows which posts are ELIGIBLE
// by publish date (the read model's own opt), so — unlike the artist-level
// streaming sections — the report's period genuinely narrows this section
// rather than needing a "not narrowed" declaration.
const TRAJECTORY_METRICS = Object.freeze(['views', 'engagementRate']);

/**
 * _lastCapturedAt(series, metric) → the capture timestamp of the newest point
 * that carries a finite `metric` reading, or null. Same filter the plotted
 * series uses, so the date belongs to the value the headline prints.
 */
function _lastCapturedAt(series, metric) {
  const pts = Array.isArray(series) ? series : [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const pt = pts[i];
    if (pt && Number.isFinite(pt.dayOffset) && pt[metric] != null && Number.isFinite(pt[metric])) {
      return pt.capturedAt || null;
    }
  }
  return null;
}

function serializeTrajectories(entry, ctx) {
  const { loadCohortTrajectories } = require('../../read-models/cohort-trajectories-read-model');

  const metric = TRAJECTORY_METRICS.includes(ctx.params && ctx.params.metric)
    ? ctx.params.metric : 'views';
  const groupBy = (ctx.params && ctx.params.groupBy === 'month') ? 'month' : 'week';
  const days = windowDays(ctx);
  const resolved = _resolveTrajectoryWindow(ctx, days);
  const vm = loadCohortTrajectories(ctx.accountId, {
    personaId: ctx.personaId || undefined,
    groupBy,
    startDate: resolved.startDate || undefined,
    endDate: resolved.endDate || undefined,
    range: resolved.rangeDays,
  }) || {};

  const cohorts = Array.isArray(vm.cohorts) ? vm.cohorts : [];
  // w0-4: capture-derived as-of for the services these cohorts hold, never the
  // read's build stamp (`vm.generatedAt`).
  const trajThrough = throughFor(ctx, cohorts.flatMap((c) => (Array.isArray(c && c.posts) ? c.posts : []))
    .map((p) => p && (p.platform || p.basePlatform)));

  const honesty = {
    asOf: trajThrough,
    // Posts ARE persona-scoped territory, matching Top posts & outliers above.
    scope: scopeLine(ctx),
    sources: [source('Post metric-point captures', 'capture', trajThrough)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Every post is aligned at its own day 0 — the day it was published — never at a shared calendar date.',
      'A post with fewer than two capture points is flagged thin and prints only the points it has; no line is drawn across two guessed ends.',
      vm.suppressedCohortCount
        ? `${vm.suppressedCohortCount} publish-week cohort${vm.suppressedCohortCount === 1 ? '' : 's'} had fewer than 3 posts and ${vm.suppressedCohortCount === 1 ? 'is' : 'are'} folded out — a cohort that small reads as one post wearing a group label, not a pattern.`
        : 'Every cohort with 3 or more posts published in this window is printed.',
      days
        ? `Only posts published inside the report’s period of ${days} days are grouped into cohorts.`
        : 'Every captured post with a known publish date is eligible.',
    ],
  };

  if (!vm.totalEligiblePosts) {
    return emptySection(entry, ctx,
      'No posts with a known publish date were captured in this window, so there is no growth to trace.',
      honesty);
  }
  if (!cohorts.length) {
    return emptySection(entry, ctx,
      'Every publish-week cohort in this window has fewer than 3 posts, so none is large enough to print as a pattern.',
      honesty);
  }

  const posts = [];
  const platformKeys = [];
  for (const c of cohorts) {
    for (const p of (Array.isArray(c.posts) ? c.posts : [])) {
      if (!p) continue;
      platformKeys.push(p.platform);
      const series = (Array.isArray(p.series) ? p.series : [])
        .map((pt) => ({ x: pt.dayOffset, v: pt[metric] }))
        .filter((pt) => Number.isFinite(pt.x) && pt.v != null && Number.isFinite(pt.v));
      posts.push({
        postId: p.postId,
        caption: p.caption,
        platform: p.platform,
        platformLabel: _socialPlatformLabel(p.basePlatform || p.platform),
        cohortLabel: c.label,
        thin: !!p.thin,
        pointCount: p.pointCount,
        latestValue: series.length ? series[series.length - 1].v : null,
        latestDayOffset: series.length ? series[series.length - 1].x : null,
        // w0-4 fix round: the capture date of that latest reading, so the
        // headline's 'latest' basis carries its { end } like every other.
        latestCapturedAt: _lastCapturedAt(p.series, metric),
        series,
      });
    }
  }

  const blocks = [block({
    kind: 'post-trajectories',
    title: 'How posts grow after publish',
    caption: metric === 'views'
      ? 'Views by day since publish, grouped by the week a post went out.'
      : 'Engagement rate by day since publish, grouped by the week a post went out.',
    provenance: 'Same read as the Library’s cohorts view.',
    data: { groupBy, metric, cohorts: cohorts.map((c) => ({ key: c.key, label: c.label, postCount: c.postCount })), posts },
  })];

  const lead = posts.filter((p) => p.latestValue != null).sort((a, b) => b.latestValue - a.latestValue)[0] || null;

  return okSection(entry, ctx, {
    headline: {
      sentence: `${vm.totalEligiblePosts} post${vm.totalEligiblePosts === 1 ? '' : 's'} across ${cohorts.length} cohort${cohorts.length === 1 ? '' : 's'} ${vm.totalEligiblePosts === 1 ? 'traces' : 'trace'} growth after publish.`,
      // w0-4: the leading post's own latest reading — a level, not the period's.
      figure: lead ? lead.latestValue : null,
      unit: metric === 'views' ? 'views on the leading post' : 'percent engagement on the leading post',
      basis: 'latest',
      window: lead ? { end: captureDay(lead.latestCapturedAt) } : null,
    },
    blocks,
    entities: {
      postIds: posts.map((p) => p.postId).filter((v) => v != null),
      platformKeys: Array.from(new Set(platformKeys)),
    },
    honesty: makeHonesty(honesty),
  });
}

// ── Share-led content (content.share-led) ────────────────────────────────────
//
// From the SAME `loadCohortTrajectories` series as above. A post's SHARE BASIS
// ratio (shares-per-view or saves-per-view) is arithmetic over the read
// model's own already-null-honest LATEST point — the same class of in-
// serializer division audience.js's geo-movement delta and source-mix-shift's
// deltaPts already do over pre-fetched numbers, not a new query.
//
// ELIGIBILITY IS DATA-DRIVEN, NEVER A HARDCODED PLATFORM LIST. A post is only
// ranked when the read model's own `measures.<basis>` is true for it — that
// flag is itself derived from data presence (a platform whose points are all
// null for that metric naturally comes out false), which is the SAME rule
// Compare's own postMetricChips honors. A post outside that set contributes
// no ratio; it is never assumed to be a real, unmeasured zero.
const SHARE_BASES = Object.freeze(['shares', 'saves']);
const RANKED_CAP = 15;

function serializeShareLed(entry, ctx) {
  const { loadCohortTrajectories } = require('../../read-models/cohort-trajectories-read-model');

  const basis = SHARE_BASES.includes(ctx.params && ctx.params.basis) ? ctx.params.basis : 'shares';
  const days = windowDays(ctx);
  const resolved = _resolveTrajectoryWindow(ctx, days);
  const vm = loadCohortTrajectories(ctx.accountId, {
    personaId: ctx.personaId || undefined,
    startDate: resolved.startDate || undefined,
    endDate: resolved.endDate || undefined,
    range: resolved.rangeDays,
  }) || {};
  const cohorts = Array.isArray(vm.cohorts) ? vm.cohorts : [];
  const shareThrough = throughFor(ctx, cohorts.flatMap((c) => (Array.isArray(c && c.posts) ? c.posts : []))
    .map((p) => p && (p.platform || p.basePlatform)));

  const honesty = {
    asOf: shareThrough, // w0-4: capture-derived, never `vm.generatedAt`
    scope: scopeLine(ctx),
    sources: [source('Post metric-point captures', 'capture', shareThrough)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      `The ratio below is ${basis} divided by views, at each post’s latest capture — never pooled across posts.`,
      `Only posts a connection actually measures ${basis} for are ranked; a platform that does not record ${basis} contributes no post here, not a ${basis} count of zero.`,
      days
        ? `Only posts published inside the report’s period of ${days} days are ranked.`
        : 'Every captured post with a known publish date is eligible.',
    ],
  };

  const rows = [];
  const platformKeys = [];
  for (const c of cohorts) {
    for (const p of (Array.isArray(c.posts) ? c.posts : [])) {
      if (!p || !p.measures || !p.measures[basis]) continue;
      const series = Array.isArray(p.series) ? p.series : [];
      const latest = series.length ? series[series.length - 1] : null;
      if (!latest) continue;
      const views = latest.views;
      const basisValue = latest[basis];
      if (views == null || !(views > 0) || basisValue == null) continue;
      platformKeys.push(p.platform);
      rows.push({
        postId: p.postId,
        caption: p.caption,
        platform: p.platform,
        platformLabel: _socialPlatformLabel(p.basePlatform || p.platform),
        views,
        basisValue,
        ratio: Math.round((basisValue / views) * 100000) / 1000,
        capturedAt: latest.capturedAt || null,
      });
    }
  }

  if (!rows.length) {
    return emptySection(entry, ctx,
      `No connection in this workspace measures ${basis} for any post in this window, so no ${basis}-led ranking can be shown.`,
      honesty);
  }

  rows.sort((a, b) => b.ratio - a.ratio);
  const top = rows.slice(0, RANKED_CAP);
  if (top.length < rows.length) {
    honesty.limits.push(limit('posts ranked', top.length, rows.length,
      `The strongest ${basis}-led posts are printed; the rest are available in the app.`));
  }

  const blocks = [block({
    kind: 'share-led-content',
    title: 'Share-led content',
    // N3 fix: `ratio` is basisValue/views * 100 (see the row builder above) —
    // shares/saves per 100 views, matching blocks.js's own column label
    // ('… per 100 views'). "Per view" understated the value by 100x.
    caption: basis === 'shares'
      ? 'Ranked by shares per 100 views — which posts earn shares disproportionately to how many people saw them.'
      : 'Ranked by saves per 100 views — which posts earn saves disproportionately to how many people saw them.',
    provenance: 'Same series as the Library’s cohorts view.',
    data: { basis, posts: top },
  })];

  return okSection(entry, ctx, {
    headline: {
      sentence: `“${(top[0].caption || 'One post').slice(0, 48)}” leads on ${basis} per 100 views.`,
      figure: top[0].ratio,
      unit: `${basis} per 100 views`,
      basis: 'latest',
      window: { end: captureDay(top[0].capturedAt) },
      platform: top[0].platform || null,
    },
    blocks,
    entities: {
      postIds: top.map((r) => r.postId).filter((v) => v != null),
      platformKeys: Array.from(new Set(platformKeys)),
    },
    honesty: makeHonesty(honesty),
  });
}

module.exports = { serializeTopPosts, serializeTrajectories, serializeShareLed };
