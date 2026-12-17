'use strict';

// SERIALIZER REGISTRY — one entry per catalog section (catalog.js), no more and
// no fewer. A test pins that equality: a catalog entry with no serializer would
// be a section the composer offers and cannot print, and a serializer with no
// catalog entry would be unreachable code (E-6).
//
// SIGNATURES
//   every pickable section:  serialize(entry, ctx) → SectionVM
//   the colophon:            serialize(entry, ctx, composedSections) → SectionVM
// The colophon is about the document, so it is invoked separately by compose.js
// after ordering. It is registered here anyway so the catalog↔registry equality
// test is a real check rather than one with a hand-waved exception.

const { serializeWhatChanged, serializeComingUp } = require('./period');
const {
  serializeTotalsTrends, serializeCatalogMomentum, serializeReleaseDetail, serializeMilestones,
  serializeReleaseSourceMix,
} = require('./streaming');
const { serializeTopPosts, serializeTrajectories, serializeShareLed } = require('./content');
const { serializeResultsSpend, serializeLifecycle } = require('./pitching');
const {
  serializeAudience, serializeGeoMovement, serializeConversationDepth,
  serializeSourceMixShift, serializeSuperListeners,
} = require('./audience');
const { serializeComparison, serializeRecipeComparison } = require('./compare');
const { serializeAnswers } = require('./answers');
const { serializeCoverage, serializeWhatBacksTotals } = require('./data');
const { serializeColophon } = require('./colophon');

const SERIALIZERS = Object.freeze({
  'period.what-changed': serializeWhatChanged,
  'period.coming-up': serializeComingUp,
  'streaming.totals-trends': serializeTotalsTrends,
  'streaming.catalog-momentum': serializeCatalogMomentum,
  'streaming.release-detail': serializeReleaseDetail,
  'streaming.milestones': serializeMilestones,
  'streaming.release-source-mix': serializeReleaseSourceMix,
  'content.top-posts': serializeTopPosts,
  'content.trajectories': serializeTrajectories,
  'content.share-led': serializeShareLed,
  'pitching.results-spend': serializeResultsSpend,
  'pitching.lifecycle': serializeLifecycle,
  'audience.reference': serializeAudience,
  'audience.geo-movement': serializeGeoMovement,
  'audience.conversation-depth': serializeConversationDepth,
  'audience.source-mix-shift': serializeSourceMixShift,
  'audience.super-listeners': serializeSuperListeners,
  'comparisons.composed': serializeComparison,
  'comparisons.recipe': serializeRecipeComparison,
  'answers.investigations': serializeAnswers,
  'data.coverage': serializeCoverage,
  'data.what-backs-totals': serializeWhatBacksTotals,
  'colophon.provenance': serializeColophon,
});

module.exports = { SERIALIZERS };
