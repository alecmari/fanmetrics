// screens/roster/index.js — Roster screen registration + re-exports
// (DESIGN-1.6 §5.10; optimize-16 wave 2b-1, unit 2.10, 2026-09-25).
//
// Roster is in the main nav directly after Today for every role (§5.1). It is
// workspace-level: the whole roster, one row per artist, one shared pair of
// days per metric family. The data is `state.rosterData` (handlers.js load()).
//
// ctx keys this screen threads itself (ctx/build-ctx.js threads none of them;
// the same self-contained pattern other screens use):
//   rosterData  — { status, block, health, spans } from load();
//   org         — the org identity (kept for the org line; not drawn here now);
//   rosterJump  — the open jump card under a row (handlers.js roster-jump).
// It also reads GLOBAL ctx keys: collectRole (writerOnly) and mediaCache
// (top-post covers).
import { registerActions, registerRouteActions } from '../../core/events.js';
import { registerScreen } from '../../core/screens.js';
import { actions, routeActions, load } from './handlers.js';
import { renderRoster } from './view.js';
import { buildRosterVM, canSeeRoster } from './adapter.js';

registerActions(actions);
registerRouteActions('roster', routeActions);

registerScreen('roster', {
  render: (state, ctx) => {
    // Mutate-assign (not a spread) so this still works when ctx is the
    // enforcing Proxy tests/screen-ctx-contract.test.js wraps it in.
    ctx.org = state.organization || state.org || null;
    ctx.rosterData = state.rosterData || null;
    // The open jump card (handlers.js roster-jump): { artistId, key, status, posts }.
    ctx.rosterJump = state.rosterJump || null;
    // The workspace's artist list sizes the loading state (the Present
    // button's words, the skeleton rows) before the roster block arrives.
    const listed = state.workspace && Array.isArray(state.workspace.artists) ? state.workspace.artists.length : 0;
    return renderRoster(buildRosterVM(ctx.rosterData, { artistCount: listed }), ctx);
  },
  load,
  ctxKeys: ['org', 'rosterData', 'rosterJump'],
});

export { renderRoster, load, buildRosterVM, canSeeRoster };
export { renderRosterTable } from './view.js';
