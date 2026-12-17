'use strict';

// THE REPORT SECTION CATALOG — S9 §2.5, the composer's vocabulary.
//
// Twelve pickable sections across nine groups, plus one MANDATORY appendix
// (the provenance colophon) that is not pickable and cannot be unchecked.
//
// This file is DATA ONLY: ids, labels, arc position, page unit, and which read
// model each section is a door onto. It contains no queries and no serializers —
// those live in ./sections/*.js, one function per catalog entry (E-9: the
// composer adds no derivations, only doors).
//
// WHY THE VOCABULARY LIVES IN MAIN AND NOT THE RENDERER (the inverse of 047's
// split): a question family is interpreted by the renderer, so the renderer owns
// that registry and the boundary validates shape only. A report SECTION is
// interpreted HERE — main is what calls the read model and assembles the section
// VM — so main owns this registry. The boundary validator still checks shape
// only: an unknown section id is not a validation failure, it is an UNAVAILABLE
// section with a reason (see compose.js), which is what lets a composition saved
// by a newer build open honestly on an older one instead of erroring.
//
// THE CANONICAL ARC (§2.5b, "canonical order, never pick order"). The spec names
// seven positions: period → streaming → content → audience → comparisons →
// question answers → colophon. Two catalog groups are not named in that list and
// are placed here deliberately, once, rather than ad hoc at compose time:
//   * PITCHING rides immediately after CONTENT — both answer "what you did this
//     period", and pitching results read as the outcome of the posts above them.
//   * DATA rides immediately before the COLOPHON — coverage and capture lineage
//     are evidence about the document itself, and the colophon is the document's
//     evidence page. Putting them anywhere else would interrupt the narrative
//     with bookkeeping.
// Changing this array reorders every existing saved composition's output, which
// is the intended behavior: the arc belongs to the system, not to the recipe.

const ARC_ORDER = Object.freeze([
  'period',
  'streaming',
  'content',
  'pitching',
  'audience',
  'comparisons',
  'answers',
  'data',
  'colophon',
]);

const GROUP_LABELS = Object.freeze({
  period: 'This period',
  streaming: 'Streaming',
  content: 'Content',
  pitching: 'Pitching',
  audience: 'Audience',
  comparisons: 'Compare',
  answers: 'Investigations',
  data: 'Data',
  colophon: 'Appendix',
});

/**
 * A catalog entry.
 *
 * @typedef  {object}  CatalogSection
 * @property {string}  id          stable section id, `group.slug`
 * @property {string}  arc         ARC_ORDER bucket this section prints in
 * @property {string}  group       catalog group id (rail heading)
 * @property {string}  label       owner-language section name
 * @property {string}  unit        'full' | 'half' — the paginator's packing unit
 * @property {boolean} multiPick   the section expands into a counted sub-list
 * @property {boolean} mandatory   cannot be unchecked (the colophon only)
 * @property {string[]} reads      read-model entry points this section is a door onto
 */

const SECTIONS = Object.freeze([
  Object.freeze({
    id: 'period.what-changed',
    arc: 'period', group: 'period',
    label: 'What changed',
    unit: 'full', multiPick: false, mandatory: false,
    reads: ['loadBriefing', 'loadSurge'],
  }),
  // 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7 "a new period.coming-up
  // section"): what is dated AFTER the artist's newest capture — releases
  // announced with a future date, open release windows, goal deadlines and
  // open tasks with a due day. Facts with dates, never a forecast.
  Object.freeze({
    id: 'period.coming-up',
    arc: 'period', group: 'period',
    label: 'Coming up',
    unit: 'half', multiPick: false, mandatory: false,
    reads: ['releases', 'release_windows', 'goals', 'journal_notes'],
  }),
  Object.freeze({
    id: 'streaming.totals-trends',
    arc: 'streaming', group: 'streaming',
    label: 'Totals & trends',
    unit: 'full', multiPick: false, mandatory: false,
    reads: ['loadTrends'],
  }),
  Object.freeze({
    id: 'streaming.catalog-momentum',
    arc: 'streaming', group: 'streaming',
    label: 'Catalog momentum',
    unit: 'full', multiPick: false, mandatory: false,
    reads: ['loadDiscography'],
  }),
  Object.freeze({
    id: 'streaming.release-detail',
    arc: 'streaming', group: 'streaming',
    label: 'Release detail',
    unit: 'full', multiPick: true, mandatory: false,
    reads: ['loadReleaseDetail', 'loadReleaseGeo'],
  }),
  Object.freeze({
    id: 'streaming.milestones',
    arc: 'streaming', group: 'streaming',
    label: 'Milestones',
    unit: 'half', multiPick: false, mandatory: false,
    reads: ['loadMilestones'],
  }),
  Object.freeze({
    id: 'streaming.release-source-mix',
    arc: 'streaming', group: 'streaming',
    label: 'Release source mix',
    unit: 'full', multiPick: true, mandatory: false,
    reads: ['loadReleaseSourceWindows'],
  }),
  Object.freeze({
    id: 'content.top-posts',
    arc: 'content', group: 'content',
    label: 'Top posts & outliers',
    unit: 'full', multiPick: false, mandatory: false,
    reads: ['loadPostHistory'],
  }),
  Object.freeze({
    id: 'content.trajectories',
    arc: 'content', group: 'content',
    label: 'How posts grow after publish',
    unit: 'full', multiPick: false, mandatory: false,
    reads: ['loadCohortTrajectories'],
  }),
  Object.freeze({
    id: 'content.share-led',
    arc: 'content', group: 'content',
    label: 'Share-led content',
    unit: 'full', multiPick: false, mandatory: false,
    reads: ['loadCohortTrajectories'],
  }),
  Object.freeze({
    id: 'pitching.results-spend',
    arc: 'pitching', group: 'pitching',
    label: 'Results & spend',
    unit: 'half', multiPick: false, mandatory: false,
    reads: ['loadPitchRoi'],
  }),
  Object.freeze({
    id: 'pitching.lifecycle',
    arc: 'pitching', group: 'pitching',
    label: 'Funnel over time',
    unit: 'half', multiPick: false, mandatory: false,
    reads: ['loadTimeline'],
  }),
  Object.freeze({
    id: 'audience.reference',
    arc: 'audience', group: 'audience',
    label: 'Audience',
    unit: 'full', multiPick: true, mandatory: false,
    reads: ['loadPooled', 'loadAudienceDemographics', 'loadAudienceGeo', 'loadCommentIntel'],
  }),
  Object.freeze({
    id: 'audience.geo-movement',
    arc: 'audience', group: 'audience',
    label: 'Where listeners moved',
    unit: 'full', multiPick: false, mandatory: false,
    reads: ['loadAudienceGeo'],
  }),
  Object.freeze({
    id: 'audience.conversation-depth',
    arc: 'audience', group: 'audience',
    label: 'Conversation depth',
    unit: 'full', multiPick: false, mandatory: false,
    reads: ['loadCommentIntel'],
  }),
  Object.freeze({
    id: 'audience.source-mix-shift',
    arc: 'audience', group: 'audience',
    label: 'How discovery shifted',
    unit: 'full', multiPick: false, mandatory: false,
    reads: ['loadSources'],
  }),
  Object.freeze({
    id: 'audience.super-listeners',
    arc: 'audience', group: 'audience',
    label: 'Spotify super listeners',
    unit: 'half', multiPick: false, mandatory: false,
    reads: ['loadSpotifySuperListeners'],
  }),
  Object.freeze({
    id: 'comparisons.composed',
    arc: 'comparisons', group: 'comparisons',
    label: 'A composed comparison',
    unit: 'full', multiPick: false, mandatory: false,
    // The Compare SEGMENT does not exist yet (U-next). This section serializes a
    // typed unavailable state rather than a placeholder — see sections/compare.js.
    reads: ['loadCompare'],
  }),
  Object.freeze({
    id: 'comparisons.recipe',
    arc: 'comparisons', group: 'comparisons',
    label: 'Posts or releases, compared',
    unit: 'full', multiPick: false, mandatory: false,
    // Distinct from comparisons.composed above: that section mirrors the Compare
    // SEGMENT's own on-screen state, which the report has no way to read (it is
    // unpersisted renderer state, not a stored composition). This section instead
    // takes an explicit subject selection AS THE PICK'S OWN PARAMS — the analyst
    // names posts or releases directly on this section, the same way
    // audience.reference's toggles are the pick's own params — so it needs no
    // living Compare screen to read from. See sections/compare.js.
    reads: ['loadCohortTrajectories', 'loadReleaseDetail'],
  }),
  Object.freeze({
    id: 'answers.investigations',
    arc: 'answers', group: 'answers',
    label: 'Question answers',
    unit: 'full', multiPick: true, mandatory: false,
    reads: ['loadSavedInvestigations'],
  }),
  Object.freeze({
    id: 'data.coverage',
    arc: 'data', group: 'data',
    label: 'Coverage & capture health',
    unit: 'half', multiPick: false, mandatory: false,
    reads: ['loadCoverage'],
  }),
  Object.freeze({
    id: 'data.what-backs-totals',
    arc: 'data', group: 'data',
    label: 'What backs these totals',
    unit: 'half', multiPick: false, mandatory: false,
    reads: ['loadSyncStatus'],
  }),
  Object.freeze({
    id: 'colophon.provenance',
    arc: 'colophon', group: 'colophon',
    label: 'About these numbers',
    unit: 'full', multiPick: false,
    // MANDATORY: E-8. compose.js appends it whether or not it was picked, and
    // there is no code path that removes it.
    mandatory: true,
    reads: ['loadSources', 'loadCoverage'],
  }),
]);

const SECTION_BY_ID = Object.freeze(
  SECTIONS.reduce((acc, s) => { acc[s.id] = s; return acc; }, Object.create(null))
);

/** The one mandatory section's id, named once so nothing re-derives it. */
const COLOPHON_ID = 'colophon.provenance';

/** Every pickable (non-mandatory) section, in catalog order. */
const PICKABLE_SECTIONS = Object.freeze(SECTIONS.filter((s) => !s.mandatory));

/** Sort key for the canonical arc; unknown arcs sort last, before the colophon. */
function arcIndex(arc) {
  const i = ARC_ORDER.indexOf(arc);
  return i < 0 ? ARC_ORDER.length - 1 : i;
}

/** Catalog-order index, so two sections in the same arc bucket keep a stable order. */
function catalogIndex(sectionId) {
  return SECTIONS.findIndex((s) => s.id === sectionId);
}

function getSection(sectionId) {
  return SECTION_BY_ID[sectionId] || null;
}

module.exports = {
  ARC_ORDER,
  GROUP_LABELS,
  SECTIONS,
  SECTION_BY_ID,
  PICKABLE_SECTIONS,
  COLOPHON_ID,
  arcIndex,
  catalogIndex,
  getSection,
};
