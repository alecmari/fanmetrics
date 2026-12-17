// overlays/artist-modal.js — RETIRED NAME, kept as a re-export.
//
// 2026-09-25 optimize-16 w1e (unit 1.5): the artist modal became the
// Accounts & history sheet (DESIGN-1.6 §5.10), which lives in
// overlays/accounts-history.js. app.js (the spine, not this unit's file)
// still imports `renderArtistModal` from here, so this module forwards the
// same names. Import from accounts-history.js in new code.

export {
  renderArtistModal,
  renderAccountsHistorySheet,
  makeDraftFromAccount,
  makeEmptyDraft,
  describeRemoval,
  draftIsDirty,
  artistModalActions,
  accountsHistoryActions,
} from './accounts-history.js';
