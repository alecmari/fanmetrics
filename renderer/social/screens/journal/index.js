// screens/journal/index.js — Journal dock registration and public surface.
//
// registerActions ONLY — there is deliberately NO registerScreen('journal').
// The Journal is a SHELL ZONE (the right Inspector dock, DESIGN-1.6 §5.11),
// not a route: it has no NAV_ITEMS entry, no `aria-current`, no deep link,
// and it stays open ACROSS route changes (U9-R2 — router/index.js's
// applyRouteAndClearState must not clear `journalOpen`). Registering it as a
// screen would put it in the route registry, the ⌘K route index and
// tests/screen-ctx-contract.test.js's enforcing Proxy walk — three places it
// does not belong. The panel's own ⌘K entry is a COMMAND entry ("Open
// journal", core/nav-index.js).
//
// Mount point: renderer/social/app.js composes `renderJournalPanel(...)` into
// layout/shell.js's `journal` prop, so the dock renders INSIDE `.shell-body`
// as a sibling of <main>.
//
// PUBLIC SURFACE FOR WAVE 2 (unit 1.4, optimize-16 w1a 2026-09-25):
//   openJournalFor(scope, ctx?)   open the dock composing for a scope
//                                 { type: 'artist'|'release'|'post'|'date',
//                                   ref?, label?, kind?: 'note'|'task', date? }
//   journalDoorAttrs(scope)       the same door as button attributes
//   journalMarkerNotes(entries, { scope, from, to })     pure marker shaping
//   loadJournalMarkerFeed(accountId, { scope, from, to }) → { read, notes }
//   peekJournalMarkerFeed(accountId, { scope, from, to }) → notes | null
//     … each `notes` list is what components/chart-marker-sources.js
//     markersFor takes as `feeds.notes` (pass null when read is false).
import { registerActions } from '../../core/events.js';
import { actions } from './handlers.js';
import { fetchJournalNotesForRange as _notesInRange, journalMarkerNotes as _markerNotes } from './adapter.js';
import { setJournalMarkerSource } from '../../components/chart-marker-sources.js';
import { listenPaneSplits } from '../../components/pane-split.js';

registerActions(actions);

// The dock's leading-edge divider (view.js JOURNAL_DOCK_SPLIT) is rendered as
// a string on every paint, so its delegated listeners are installed once here
// rather than by a mount (w1ai-b 2026-09-25).
if (typeof document !== 'undefined') listenPaneSplits(document);

export { actions };
export { renderJournalPanel, journalDoorAttrs } from './view.js';
export {
  loadJournalVM,
  fetchJournalNotesForRange,
  openJournalFor,
  journalMarkerNotes,
  loadJournalMarkerFeed,
  peekJournalMarkerFeed,
  moveTodayTasks,
} from './adapter.js';

// 1.6 · U15 hook — DATE-scoped notes become 'note' markers on every dated
// chart of the artist (the primed, scope-free feed). Open bounds read the
// whole history; a failed read draws nothing. Release- and post-scoped notes
// reach their own charts through loadJournalMarkerFeed({ scope }).
setJournalMarkerSource(async (accountId, from, to) => {
  const r = await _notesInRange(accountId, { from: from || '1970-01-01', to: to || '9999-12-31' });
  // `initial` rides along (§5.11 "initial plus first line"; w1ai-b 2026-09-25).
  return r && r.read ? _markerNotes(r.notes).map((m) => ({ date: m.date, label: m.label, initial: m.initial })) : [];
});
