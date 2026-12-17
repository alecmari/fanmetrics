'use strict';

// REPORT PRESETS, WITH THEIR OWN PERIOD — 2026-09-25 optimize-16 w0-4.
//
// OWNER DEFECT (ask-reports-monthly-preset-90-days): a preset set only the
// section list, and the period was a separate default of 90 days, so the preset
// called "Monthly artist report" composed a quarter (14–15 preview pages). There
// was no weekly preset, although the weekly artist check is the owner's most
// frequent job (OVERNIGHT-PLAN: "captures run about weekly").
//
// A preset now carries its period. Weekly check is 7 days and is the default;
// Monthly is 30; Quarterly is 90. `windowDays: null` means the preset has no
// period of its own and keeps whatever the reader chose (a saved question is
// re-run under the window it was saved with; a release recap is about one
// release, whatever the span).
//
// This registry is the engine's, exposed through `reportCatalog()` so the
// composer can read one definition instead of keeping a second copy. THE
// COMPOSER applies a preset's period: picking a preset writes its `windowDays`
// into the composition's `window.days`, which is what IPC carries. compose.js
// never infers a period from a preset id — after validateComposeRequest an
// absent window and a deliberate "all captures" are both `{}`, so an engine-side
// fill would overrule the reader (w0-4 fix round, 2026-09-25).

// 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7 / §1.6 "Report presets").
// The picker is five segments — Weekly (the default, and the Present deck's
// document), Last 30 days, Last 90 days, Release recap, Pitching recap. The ids
// stay as they were (`monthly` and `quarterly` are saved in compositions, and
// `release` is opened by components/release-window.js `rw-recap`); only the
// labels say the period plainly now. WEEKLY IS EXTENDED, not forked (§1.4 Q7:
// "no new sweep preset"): it carries `streaming.totals-trends`,
// `audience.reference` and the new `period.coming-up`, so the PDF sent after a
// meeting is the deck the room saw. `answers` and `summary` stay registered —
// saved compositions name them — but the picker shows only PICKER_PRESET_IDS;
// "One-page summary" is a Weekly toggle and "Answers only" a section toggle.
const REPORT_PRESETS = Object.freeze([
  Object.freeze({
    id: 'weekly',
    label: 'Weekly',
    blurb: 'What moved this week, streaming, the posts that beat their usual, the audience, what is coming up, and what was captured.',
    windowDays: 7,
    sections: Object.freeze([
      'period.what-changed',
      'period.coming-up',
      'streaming.totals-trends',
      'streaming.catalog-momentum',
      'content.top-posts',
      'audience.reference',
      'data.coverage',
    ]),
  }),
  Object.freeze({
    id: 'monthly',
    label: 'Last 30 days',
    blurb: 'Thirty days: the period story, the catalog, the posts and the audience.',
    windowDays: 30,
    sections: Object.freeze([
      'period.what-changed',
      'streaming.totals-trends',
      'streaming.catalog-momentum',
      'content.top-posts',
      'audience.reference',
      'data.coverage',
    ]),
  }),
  Object.freeze({
    id: 'quarterly',
    label: 'Last 90 days',
    blurb: 'Ninety days: the period story, the catalog, posts, audience and pitching.',
    windowDays: 90,
    sections: Object.freeze([
      'period.what-changed',
      'streaming.totals-trends',
      'streaming.catalog-momentum',
      'content.top-posts',
      'pitching.results-spend',
      'audience.reference',
      'data.coverage',
    ]),
  }),
  Object.freeze({
    id: 'release',
    label: 'Release recap',
    blurb: 'One release, service by service, with where it is played.',
    windowDays: null,
    sections: Object.freeze([
      'period.what-changed',
      'streaming.catalog-momentum',
      'streaming.release-detail',
      'streaming.milestones',
      'content.top-posts',
    ]),
  }),
  Object.freeze({
    id: 'pitching',
    label: 'Pitching recap',
    blurb: 'What was pitched, what came back, and what it cost.',
    windowDays: 90,
    sections: Object.freeze([
      'pitching.results-spend',
      'streaming.catalog-momentum',
      'data.what-backs-totals',
    ]),
  }),
  Object.freeze({
    id: 'answers',
    label: 'Answers only',
    blurb: 'Saved questions, re-run against the latest captures.',
    windowDays: null,
    sections: Object.freeze(['answers.investigations']),
  }),
  Object.freeze({
    id: 'summary',
    label: 'One-page summary',
    blurb: 'One page for teammates: headline figures, one chart, the top moves.',
    windowDays: 7,
    sections: Object.freeze([
      'streaming.totals-trends',
      'streaming.catalog-momentum',
      'pitching.results-spend',
      'data.coverage',
    ]),
  }),
]);

const DEFAULT_REPORT_PRESET = 'weekly';

/** The five segments the Reports picker shows, in order (§5.7). */
const PICKER_PRESET_IDS = Object.freeze(['weekly', 'monthly', 'quarterly', 'release', 'pitching']);

/** reportPresetById(id) → the preset, or null. */
function reportPresetById(id) {
  return REPORT_PRESETS.find((p) => p.id === id) || null;
}

/** presetWindowDays(id) → the preset's own period in days, or null when it has none. */
function presetWindowDays(id) {
  const p = reportPresetById(id);
  return p && Number.isInteger(p.windowDays) && p.windowDays > 0 ? p.windowDays : null;
}

module.exports = { REPORT_PRESETS, DEFAULT_REPORT_PRESET, PICKER_PRESET_IDS, reportPresetById, presetWindowDays };
