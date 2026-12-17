// screens/explore/audience-tabs.js — the Audience page's SECTION INDEX, in
// page order (DESIGN-1.6 §5.5). A leaf module with no imports so the view
// (audience.js, audience/**) and the handlers (handlers.js) read one list
// without widening Explore's module cycle.
//
// 2026-09-25 optimize-16 w2a1 (u26): the five tabs are RETIRED into this
// seven-entry section index (scroll-spy, ⌥1–⌥7, restores the last section).
// Every section is on one page now; an id here is a place on that page, not a
// panel that replaces another. The ids stay short and stable: they are the
// deep-link names (#audience/{id}) and the value `state.exploreAudTab` carries
// when another screen asks to open Audience at a section. 'growth' keeps its
// old id, so a saved or seeded value from the tab era still lands on the
// first section.
export const AUD_SECTIONS = Object.freeze([
  Object.freeze({ id: 'growth', label: 'Growing?', key: '1' }),
  Object.freeze({ id: 'listeners', label: 'Listeners', key: '2' }),
  Object.freeze({ id: 'overtime', label: 'Followers over time', key: '3' }),
  Object.freeze({ id: 'who', label: 'Who', key: '4' }),
  Object.freeze({ id: 'where', label: 'Where', key: '5' }),
  Object.freeze({ id: 'arrive', label: 'How they arrive', key: '6' }),
  Object.freeze({ id: 'say', label: 'What they say', key: '7' }),
]);

export const AUD_SECTION_IDS = Object.freeze(AUD_SECTIONS.map((s) => s.id));

// The tab-era names, kept as aliases of the section list: handlers.js
// validates `exploreAudTab` against AUD_TAB_IDS and seeds 'growth'.
export const AUD_TABS = AUD_SECTIONS;
export const AUD_TAB_IDS = AUD_SECTION_IDS;

// ── release-18 (owner-approved, 2026-10-26): SUMMARY → DETAIL ──────────────
//
// The page is now an OVERVIEW of tiles (Apple Health's Summary) in three
// groups; each tile opens one DETAIL page. A detail id is the value of
// `state.audienceSection` (null = the overview) and the `section=` of the
// Audience deep link. Growing? folds into the Followers detail (it is the
// same follower readings judged week by week), and Trends — drawn under the
// Followers charts before — has its own tile. ⌥1–⌥7 open the tiles.
export const AUD_GROUPS = Object.freeze([
  Object.freeze({ id: 'growth', label: 'Growth' }),
  Object.freeze({ id: 'people', label: 'People' }),
  Object.freeze({ id: 'engagement', label: 'Engagement' }),
]);

export const AUD_DETAILS = Object.freeze([
  Object.freeze({ id: 'followers', label: 'Followers', group: 'growth', key: '1', sections: Object.freeze(['overtime', 'growth']) }),
  Object.freeze({ id: 'listeners', label: 'Listeners', group: 'growth', key: '2', sections: Object.freeze(['listeners']) }),
  Object.freeze({ id: 'trends', label: 'Trends', group: 'growth', key: '3', sections: Object.freeze(['trends']) }),
  Object.freeze({ id: 'who', label: 'Who', group: 'people', key: '4', sections: Object.freeze(['who']) }),
  Object.freeze({ id: 'where', label: 'Where', group: 'people', key: '5', sections: Object.freeze(['where']) }),
  Object.freeze({ id: 'arrive', label: 'How they arrive', group: 'engagement', key: '6', sections: Object.freeze(['arrive']) }),
  Object.freeze({ id: 'say', label: 'What they say', group: 'engagement', key: '7', sections: Object.freeze(['say']) }),
]);

export const AUD_DETAIL_IDS = Object.freeze(AUD_DETAILS.map((d) => d.id));

/**
 * audienceDetailFor(id) → the detail page that holds `id` — a detail id
 * itself, or an old section anchor ('growth' and 'overtime' → 'followers') —
 * or null for anything else. Every link into a section resolves through here,
 * so an anchor from the single-page era still lands on the right page.
 */
export function audienceDetailFor(id) {
  const v = String(id == null ? '' : id).toLowerCase();
  if (!v) return null;
  if (AUD_DETAIL_IDS.indexOf(v) >= 0) return v;
  const d = AUD_DETAILS.find((x) => x.sections.indexOf(v) >= 0);
  return d ? d.id : null;
}
