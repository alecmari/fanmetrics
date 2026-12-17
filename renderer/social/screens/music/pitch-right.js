// screens/music/pitch-right.js — the release-scoped "Submission details"
// column, RETIRED with the release-scoped pitching surface (DESIGN-1.6 §5.4;
// optimize-16 w2b1, unit u25, 2026-09-25). Pitching takes the full width: no
// single submission is ever "in focus", so there is no column to fill.
// Returning '' collapses the column (screens/music/view.js only emits
// `.mus-right` for a non-empty pane).
export function renderMusicPitchRight(_vm) {
  return '';
}
