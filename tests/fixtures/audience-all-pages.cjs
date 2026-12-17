'use strict';

// fixtures/audience-all-pages.cjs — release-18 (Summary → detail, 2026-10-26).
//
// The Audience sections no longer share one page: each lives on its tile's
// detail page (state.audienceSection). Tests written against the single page
// render EVERY detail page, in tile order, and read the joined markup:
// Followers (Followers over time, Growing?) · Listeners · Trends · Who · Where
// · How they arrive · What they say.

const AUD_DETAIL_ORDER = Object.freeze(['followers', 'listeners', 'trends', 'who', 'where', 'arrive', 'say']);

function allAudiencePages(renderOne, ctx) {
  return AUD_DETAIL_ORDER.map((id) => renderOne({ ...(ctx || {}), audienceSection: id })).join('\n');
}

module.exports = { AUD_DETAIL_ORDER, allAudiencePages };
