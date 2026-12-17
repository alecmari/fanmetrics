'use strict';

// SECTION: Compare · A composed comparison — TYPED UNAVAILABLE, on purpose.
//
// The Compare SEGMENT does not exist in this build. Its read model (loadCompare)
// does, but a comparison is not a query result: it is a spoken setup — subjects,
// metric, alignment — that lives in the Compare segment's state. There is no such
// state to serialize yet, and the Comparability block that must ship WITH any
// comparison (§2.5, "inseparable") is part of that unbuilt surface.
//
// SO THIS SERIALIZER RETURNS A REASON, NOT A PLACEHOLDER. Three things it
// deliberately does NOT do:
//   * call loadCompare with invented defaults and print whatever comes back —
//     that would put a comparison in someone's PDF that nobody composed;
//   * emit an empty section that reads as "you have no comparisons" — the
//     absence is in the app, not in the artist's data, and those print
//     differently;
//   * silently drop itself from the document — a section the analyst checked and
//     the document then omitted without a word is the failure mode E-6 and E-7
//     were both written against.
// The catalog row shows DISABLED with this reason, and if a composition saved by
// a later build names it, the document prints the reason in the section's place.
//
// WHEN COMPARE SHIPS: delete the early return, call loadCompare(db, accountId,
// opts) with the composition's persisted Compare setup, and emit the canvas plus
// the comparability block as ONE atomic pair — they may never be split across a
// page or across two blocks.

const { unavailableSection, okSection, emptySection, block } = require('../section');
const { makeHonesty, scopeLine, source, limit, windowLimit, throughFor } = require('../honesty');

const WHY = 'Comparisons are not part of this build yet, so none can be printed. Everything else you picked is unaffected.';

function serializeComparison(entry, ctx) {
  return unavailableSection(entry, ctx, WHY, makeHonesty({
    // An unavailable section still carries its scope. w0-4: it read no
    // captures, so it has no as-of — a requested window end is not a data date.
    asOf: null,
    scope: scopeLine(ctx),
    sources: [],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: ['A comparison prints with its comparability notes or it does not print at all.'],
  }));
}

// ═══════════════════════════════════════════════════════════════════════════
// SECTION: Compare · Posts or releases, compared (comparisons.recipe).
//
// UNLIKE comparisons.composed ABOVE, this section never reads the Compare
// SEGMENT's on-screen state — there isn't one to read at compose time; Compare
// is renderer-only, unpersisted state. Instead the ANALYST NAMES SUBJECTS
// DIRECTLY ON THIS PICK, in `ctx.params.compare`, the same way audience.
// reference's `toggles` are the pick's own params. NEVER FROM DEFAULTS (the
// house rule this file exists to honor): with no explicit subject selection
// there is no comparison to compose, and this returns the honest empty state
// rather than picking "whatever's recent" to fill the page.
//
// `ctx.params.compare` = {
//   mode:     'posts' | 'releases'
//   subjects: [id, id, …]   — REQUIRED, >= 2 real ids, the analyst's own pick
//   metric:   posts only — 'views' | 'likes' | 'comments' | 'engagementRate'
//   align:    releases only — '30' | '90' | 'calendar' (day-0 window, or the
//             calendar window with no day cap)
//   norm:     releases only — 'absolute' | 'indexed' (indexed to 100)
// }
//
// E-9, THE SAME TWO DOORS COMPARE'S OWN PICKER USES (renderer/social/screens/
// explore/compare/loaders.js): `loadCohortTrajectories` for the posts panel
// series (day-aligned BY THE READ MODEL) and `loadReleaseDetail` for releases'
// per-platform chart. Both are called here exactly as Compare calls them —
// this file does not read compare-read-model.js's `loadCompare` at all, and it
// never touches renderer/social/screens/explore/compare/**.
//
// ALIGNMENT ARITHMETIC IS A PORT, NOT A NEW DESIGN. The day-index calendar
// subtraction and the indexed-100 rule (a real capture inside day 0..DAY0_BAND
// or a refusal — never a manufactured baseline) are the SAME rules screens/
// explore/compare/derive.js's `_dayIndex`/`_normalize` already apply on-screen;
// they are reproduced here verbatim (verified against that file, not guessed)
// the same way UNIT R1's geo-movement ported buildGeoMovement().
//
// EVERY SUBJECT IS ITS OWN AXIS (I-4, matching derive.js exactly). No code
// path here puts two subjects' points in one series; a subject that cannot be
// drawn is a REFUSED panel carrying its own reason, never a blank space and
// never a fabricated flat line.
//
// THE COMPARABILITY RECEIPT. Each panel carries its own capture coverage —
// how many captures back it and over what span — the per-subject half of
// derive.js's `comparabilityFacts` (the ledger half is posts/hashtag-universe
// bookkeeping that says nothing about a chosen subject and is not reproduced
// here).

const RECIPE_MAX_SUBJECTS = 5;
const RECIPE_DAY0_BAND = 7;
const POST_METRIC_KEYS = Object.freeze(['views', 'likes', 'comments', 'engagementRate']);
const RELEASE_ALIGN_KEYS = Object.freeze(['30', '90', 'calendar']);

function _num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

function _recipeParams(raw) {
  const p = (raw && typeof raw === 'object') ? raw : {};
  const mode = (p.mode === 'posts' || p.mode === 'releases') ? p.mode : null;
  const subjects = Array.isArray(p.subjects)
    ? Array.from(new Set(p.subjects.filter((id) => id != null && id !== '').map((id) => String(id))))
    : [];
  return {
    mode,
    subjects: subjects.slice(0, RECIPE_MAX_SUBJECTS),
    subjectsProvided: subjects.length,
    metric: POST_METRIC_KEYS.includes(p.metric) ? p.metric : 'views',
    align: RELEASE_ALIGN_KEYS.includes(String(p.align)) ? String(p.align) : '30',
    norm: p.norm === 'indexed' ? 'indexed' : 'absolute',
  };
}

/** Calendar-day offset, whole UTC days — the exact arithmetic derive.js's
 *  `_dayIndex` performs (a release's day-0 alignment). */
function _dayIndex(anchorIso, captureIso) {
  if (!anchorIso || !captureIso) return null;
  const a = Date.parse(String(anchorIso).slice(0, 10) + 'T00:00:00Z');
  const b = Date.parse(String(captureIso).slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

/** indexed-100 over one lane's `[{x,v}]` points — derive.js's `_normalize`
 *  'indexed' branch, ported verbatim: the base is the EARLIEST eligible
 *  capture by day inside 0..RECIPE_DAY0_BAND with a positive value; no base →
 *  refused, never indexed against a value from later in the story. */
function _indexPoints(points) {
  let base = null;
  for (const p of points) {
    if (p.x == null || !Number.isFinite(p.x)) continue;
    if (p.x < 0 || p.x > RECIPE_DAY0_BAND) continue;
    if (p.v == null || !(p.v > 0)) continue;
    if (!base || p.x < base.x) base = p;
  }
  if (!base) return null;
  return points.map((p) => ({ x: p.x, v: p.v == null ? null : Math.round((p.v / base.v) * 100) }));
}

// N4 fix: `isIndexUnit` is true only for a release panel under align:'calendar',
// where `x` is an ARRAY INDEX into the capture list (see `_releasePanel`'s
// `dayLimit == null ? i : _dayIndex(...)` split) — never a real calendar-day
// offset. "day {min}–{max}" over an index range is a fabricated day count;
// "capture {min}–{max}" states what the number actually is.
function _coverage(points, isIndexUnit) {
  const xs = points.map((p) => p.x).filter((x) => Number.isFinite(x));
  if (!xs.length) return 'no captures';
  const n = points.length;
  const unit = isIndexUnit ? 'capture' : 'day';
  return `${n} capture${n === 1 ? '' : 's'}, ${unit} ${Math.min(...xs)}–${Math.max(...xs)}`;
}

function _postPanel(subjectId, byPostId, metric) {
  const entry = byPostId.get(subjectId);
  if (!entry) {
    return {
      id: subjectId, status: 'refused', title: 'Post', subtitle: null,
      reason: 'No day-aligned capture series exists for this post. It may sit in a publish-week cohort '
        + 'held back for being too small (fewer than 3 posts), or it may no longer exist — either way there '
        + 'is no shape to draw and none is invented.',
    };
  }
  const raw = (Array.isArray(entry.series) ? entry.series : [])
    .filter((pt) => Number.isFinite(pt.dayOffset) && pt[metric] != null && Number.isFinite(pt[metric]))
    .map((pt) => ({ x: pt.dayOffset, v: pt[metric] }));
  if (raw.length < 2) {
    return {
      id: subjectId, status: 'refused', title: entry.caption || 'Untitled post', subtitle: entry.platform,
      platformKey: entry.platform,
      reason: `Fewer than two ${metric} captures exist for this post, so there is a point but no trajectory. `
        + 'A single capture is not drawn as a flat line across two guessed ends.',
    };
  }
  return {
    id: subjectId, status: 'series', title: entry.caption || 'Untitled post', subtitle: entry.platform,
    platformKey: entry.platform,
    unit: metric, points: raw, coverage: _coverage(raw),
  };
}

function _releasePanel(accountId, subjectId, align, norm) {
  const { loadReleaseDetail } = require('../../read-models/discography-read-model');
  const detail = loadReleaseDetail(accountId, subjectId);
  if (!detail || !detail.id) {
    return { id: subjectId, status: 'refused', title: 'Release', subtitle: null, reason: 'This release is not in this artist’s catalog.' };
  }
  const head = { id: subjectId, title: detail.title || 'Release', subtitle: detail.releaseDate || null };
  const chart = detail.chart || {};
  const xLabels = Array.isArray(chart.xLabels) ? chart.xLabels : [];
  const series = Array.isArray(chart.series) ? chart.series : [];
  if (!series.length) {
    return { ...head, status: 'refused', reason: 'No stream capture series has been read for this release yet. Nothing is drawn in its place — an empty panel is not a flat release.' };
  }
  const dayLimit = align === 'calendar' ? null : Number(align);
  const anchor = detail.releaseDate || null;
  if (dayLimit != null && !anchor) {
    return { ...head, status: 'refused', reason: 'This release has no recorded release date, so its captures cannot be aligned at day 0. Choose the calendar alignment to compare it on absolute time instead.' };
  }
  let lanes = [];
  for (const s of series) {
    const pts = [];
    const rawPoints = Array.isArray(s.points) ? s.points : [];
    for (let i = 0; i < rawPoints.length; i += 1) {
      const v = _num(rawPoints[i]);
      if (v == null) continue;
      const x = dayLimit == null ? i : _dayIndex(anchor, xLabels[i]);
      if (x == null) continue;
      if (dayLimit != null && (x < 0 || x > dayLimit)) continue;
      pts.push({ x, v });
    }
    if (pts.length >= 2) lanes.push({ platformKey: s.platformKey, points: pts });
  }
  if (!lanes.length) {
    return {
      ...head, status: 'refused',
      reason: dayLimit != null
        ? `No platform has two or more captures inside the first ${dayLimit} days of this release. Collection began after that window, so the shape of its launch was never recorded.`
        : 'No platform has two or more captures for this release, so there is no trajectory to draw.',
    };
  }
  const isIndexUnit = align === 'calendar';
  if (norm === 'indexed') {
    const indexed = [];
    for (const lane of lanes) {
      const n = _indexPoints(lane.points);
      if (n) indexed.push({ platformKey: lane.platformKey, points: n });
    }
    if (!indexed.length) {
      // N4 port: mirrors derive.js's `_normalize` 'indexed' refusal (its own
      // comment: "Both the anchor and the 'earliest capture here is day N'
      // line below are computed by minimum x over the points") — the port
      // had dropped the earliest-capture clause. Wording also stays honest
      // under calendar align, where the band bounds a capture INDEX, not a
      // day count (see `_coverage` above for the same distinction).
      const allX = lanes.flatMap((l) => l.points.map((p) => p.x)).filter((x) => Number.isFinite(x));
      const earliestX = allX.length ? Math.min(...allX) : null;
      const bandUnit = isIndexUnit ? 'captures' : 'days';
      const pointUnit = isIndexUnit ? 'capture' : 'day';
      return {
        ...head, status: 'refused',
        reason: `No capture exists inside the first ${RECIPE_DAY0_BAND} ${bandUnit} of this release, so there is no real day-0 `
          + 'reading to index against. '
          + (earliestX == null
            ? 'Its early window predates collection; a baseline is not manufactured from the first number that happens to exist.'
            : `The earliest capture here is ${pointUnit} ${earliestX} — indexing to it would call a value from the middle of the story the beginning of it.`),
      };
    }
    lanes = indexed;
  }
  const allPoints = lanes.flatMap((l) => l.points);
  return {
    ...head, status: 'series', unit: norm === 'indexed' ? 'indexed to 100' : 'streams',
    lanes, coverage: _coverage(allPoints, isIndexUnit),
  };
}

function serializeRecipeComparison(entry, ctx) {
  const recipe = _recipeParams(ctx.params && ctx.params.compare);

  const honesty = {
    asOf: null, // w0-4: set from the subjects' own captures below, never a window end
    scope: scopeLine(ctx, { artistLevel: recipe.mode === 'releases' }),
    sources: [],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: ['A comparison prints only the subjects the analyst named on this section — never a default selection.'],
  };

  // NEVER FROM DEFAULTS (the house rule). No mode, or fewer than two named
  // subjects, is not "nothing was captured" — it is "nobody set this section
  // up yet", and the honest answer is to say so and point at the composer.
  if (!recipe.mode || recipe.subjects.length < 2) {
    return emptySection(entry, ctx,
      recipe.subjectsProvided === 1
        ? 'One subject was picked for this comparison — a comparison needs at least two. Pick another post or release in the composer, then choose this section again.'
        : 'No posts or releases were picked for this comparison. Pick at least two in the composer, then choose this section again.',
      honesty);
  }

  const capNote = recipe.subjectsProvided > recipe.subjects.length;
  if (capNote) {
    honesty.limits.push(limit('subjects compared', recipe.subjects.length, recipe.subjectsProvided,
      `A comparison prints at most ${RECIPE_MAX_SUBJECTS} subjects at once; the rest were left out rather than silently dropped.`));
  }

  let panels;
  const platformKeys = [];
  const postIds = [];
  const releaseIds = [];

  if (recipe.mode === 'posts') {
    const { loadCohortTrajectories } = require('../../read-models/cohort-trajectories-read-model');
    const vm = loadCohortTrajectories(ctx.accountId, { personaId: ctx.personaId || undefined, range: null }) || {};
    const byPostId = new Map();
    for (const c of (Array.isArray(vm.cohorts) ? vm.cohorts : [])) {
      for (const p of (Array.isArray(c.posts) ? c.posts : [])) {
        if (p && p.postId != null) byPostId.set(String(p.postId), p);
      }
    }
    // w0-4: capture-derived, never the read's build stamp.
    honesty.asOf = throughFor(ctx, Array.from(byPostId.values()).map((p) => p && (p.platform || p.basePlatform)));
    honesty.sources.push(source('Post metric-point captures', 'capture', honesty.asOf));
    honesty.methods.push('Each post is aligned at its own day 0 — the day it was published — never at a shared calendar date.');
    const noWindow = windowLimit(ctx,
      'This comparison reads every capture for the chosen posts, so the report’s period does not narrow it.');
    if (noWindow) honesty.limits.push(noWindow);

    panels = recipe.subjects.map((id) => _postPanel(id, byPostId, recipe.metric));
    for (const p of panels) {
      if (p.status === 'series' && p.id != null) postIds.push(p.id);
      // N7 fix: bridge on the panel's own `platformKey` (the real platform
      // identifier _postPanel carries alongside its display `subtitle`),
      // never `subtitle` itself — a display field can change wording
      // independently of the identifier and would silently break this bridge.
      if (p.platformKey) platformKeys.push(p.platformKey);
    }
  } else {
    // N7 fix: release_metric_points is populated by BOTH the scraper
    // (electron/scraper-runner.js) and CSV import (electron/csv-import/**) —
    // there is no per-point provenance column to tell which wrote a given
    // release's series, so a blanket 'import' tier overstates certainty.
    // 'mixed' states that honestly rather than picking one source to claim.
    honesty.sources.push(source('Catalog stream points (capture or import)', 'mixed', null));
    honesty.methods.push('Streams are artist-level; no persona scope is applied to this comparison, whatever persona is selected above.');
    honesty.methods.push('Per-service lines stay separate inside a release’s own panel and are never summed across services.');
    const noWindow = windowLimit(ctx,
      'A release’s per-service figures are its running totals, so the report’s period does not narrow this comparison.');
    if (noWindow) honesty.limits.push(noWindow);

    panels = recipe.subjects.map((id) => _releasePanel(ctx.accountId, id, recipe.align, recipe.norm));
    for (const p of panels) {
      if (p.id != null) releaseIds.push(p.id);
      if (p.status === 'series') for (const l of p.lanes) if (l.platformKey) platformKeys.push(l.platformKey);
    }
  }

  const drawable = panels.filter((p) => p.status === 'series');
  const refused = panels.filter((p) => p.status === 'refused');
  honesty.methods.push('A subject that cannot be drawn states its own reason; nothing is drawn in its place, and no two subjects ever share one axis.');
  if (refused.length) {
    honesty.limits.push(limit('subjects drawable', drawable.length, panels.length,
      'Each panel that could not be drawn states its own reason below.'));
  }

  const blocks = [block({
    kind: 'composed-comparison',
    title: recipe.mode === 'posts' ? 'Posts, compared' : 'Releases, compared',
    caption: recipe.mode === 'posts'
      ? `Aligned at each post’s own day 0, on ${recipe.metric}.`
      : (recipe.norm === 'indexed'
        ? `Indexed to 100 at each release’s own day 0, ${recipe.align === 'calendar' ? 'over the calendar window' : `over its first ${recipe.align} days`}.`
        : `Streams, ${recipe.align === 'calendar' ? 'over the calendar window' : `over each release’s first ${recipe.align} days`}.`),
    provenance: recipe.mode === 'posts'
      ? 'Same read as the Compare screen’s post panels.'
      : 'Same read as the Compare screen’s release panels.',
    data: { mode: recipe.mode, metric: recipe.metric, align: recipe.align, norm: recipe.norm, panels },
  })];

  return okSection(entry, ctx, {
    headline: {
      sentence: `${drawable.length} of ${panels.length} chosen ${recipe.mode} ${drawable.length === 1 ? 'has' : 'have'} a drawable series.`,
      // N1 fix: drawable.length is a real, measured count (an array length,
      // never null/undefined) — `|| null` would collapse a genuine 0 into
      // typed absence.
      figure: drawable.length == null ? null : drawable.length,
      unit: `${recipe.mode} with a drawable series`,
      basis: 'count',
    },
    blocks,
    entities: {
      postIds: Array.from(new Set(postIds)),
      releaseIds: Array.from(new Set(releaseIds)),
      platformKeys: Array.from(new Set(platformKeys)),
    },
    honesty: makeHonesty(honesty),
  });
}

module.exports = { serializeComparison, WHY, serializeRecipeComparison };
