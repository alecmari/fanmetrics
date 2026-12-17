// screens/journal/flag.js — the Journal's single feature flag (optimize-16
// item 66, 2026-09-24).
//
// While the Journal had no store its two doors were withheld (a door onto a
// room that cannot keep anything is a dead affordance):
//   · the topbar toolbar button (layout/shell.js)
//   · the ⌘K "Open journal" command entry (core/nav-index.js)
// optimize-16 U10 (2026-09-24) landed the store — migration 056 +
// window.api.v2.journal.* — so both doors are open again.
//
// Leaf module on purpose: imports nothing, so shell.js and nav-index.js can
// read it without pulling the Journal's view/adapter graph into the chrome.
export const JOURNAL_ENABLED = true;
