// screens/content/index.js — Content screen registration (DESIGN-1.6 §5.3;
// optimize-16 wave 2a-1, unit 2.2, 2026-09-25).
//
// Importing this at boot (via screens/index.js) registers the screen, its
// actions (handlers.js) and the three view bodies, which register themselves
// into view.js's pane registry at module load (posts.js → 'posts', table.js →
// 'table', calendar.js → 'calendar'). Nothing else imports them.
import { registerScreen } from '../../core/screens.js';
import { listenPaneSplits } from '../../components/pane-split.js';
import { load, renderContentView } from './handlers.js';
import './pop-keys.js';
import './posts.js';
import './table.js';
import './calendar.js';
import { initContentFilters, CONTENT_VIEWS, syncContentWindow } from './filters.js';
import { initContentRail, consumeRailNote, railHostOf } from './rail.js';

// The Posts workspace's splitter is rendered as a string on every paint
// (paneSplitHtml); its delegated listeners are installed once, here.
if (typeof document !== 'undefined') listenPaneSplits(document);

registerScreen('content', {
  render: (state, ctx) => {
    // ctx is threaded IN PLACE (the screen-ctx-contract Proxy wraps it).
    ctx.contentSection = 'library';
    ctx.contentView = CONTENT_VIEWS.includes(state.contentView) ? state.contentView : 'posts';
    ctx.contentFilters = state.contentFilters || initContentFilters();
    // ONE source of truth for the active view: the store's `view` follows the
    // route state, so the page class and the segmented control never disagree.
    if (ctx.contentFilters.view !== ctx.contentView) {
      ctx.contentFilters = { ...ctx.contentFilters, view: ctx.contentView };
      state.contentFilters = ctx.contentFilters;
    }
    // 1.9 Plan D Content Task 3: the window follows ctx.scope (the top bar's
    // range); a render after a scope change draws the new window at once.
    const synced = syncContentWindow(ctx.contentFilters, ctx.scope !== undefined ? ctx.scope : (state.globalScope || null));
    if (synced !== ctx.contentFilters) {
      ctx.contentFilters = synced;
      state.contentFilters = synced;
    }
    ctx.contentRail = state.contentRail || initContentRail();
    // The pending rail note is consumed on read, against the store.
    ctx.contentRailNote = '';
    const consumed = consumeRailNote(ctx.contentRail, railHostOf(ctx.contentView));
    ctx.contentRailNote = consumed.html;
    ctx.contentRail = consumed.rail;
    state.contentRail = consumed.rail;
    // A universe read for another artist is never painted.
    ctx.contentUniverse = (state.contentUniverse && state.contentUniverse.accountId
      && state.contentUniverse.accountId !== (state.activeArtistId || null))
      ? null
      : (state.contentUniverse || null);
    ctx.contentSel = state.contentSel != null ? state.contentSel : null;
    ctx.contentLane = state.contentLane || 'all';
    ctx.contentCalMonth = state.contentCalMonth || null;
    ctx.contentOpenPostHook = state.contentOpenPostHook || null;
    ctx.contentLoadingMore = !!state.contentLoadingMore;
    // Task 5: how far a caption search read ({ read, total, done } or null).
    ctx.contentSearchReach = state.contentSearchReach || null;
    // The Posts workspace.
    ctx.contentPerf = state.contentPerf || null;
    ctx.contentPage = state.contentPage || null;
    ctx.contentSuggest = state.contentSuggest || null;
    ctx.contentReview = state.contentReview || null;
    ctx.contentReviewOpen = !!state.contentReviewOpen;
    ctx.contentReviewRemoved = state.contentReviewRemoved || null;
    ctx.contentCoverage = state.contentCoverage || null;
    ctx.contentCovOpen = !!state.contentCovOpen;
    ctx.contentGridLimit = state.contentGridLimit || null;
    ctx.contentCapOpen = state.contentCapOpen || null;
    ctx.contentCmMore = state.contentCmMore || null;
    ctx.contentPreview = state.contentPreview || null;
    ctx.contentGroupWith = state.contentGroupWith || null;
    // Task 9: the selected posts (card ids); nothing is stored.
    ctx.contentSelected = state.contentSelected || null;
    ctx.contentPostOpen = state.contentPostOpen === true;
    // 2026-09-27 owner: one grid→post model — the post page's list rail
    // narrows (container query) but is never hidden by width; only this
    // toggle hides it, and the choice sticks until changed again.
    ctx.contentPostRailHidden = !!state.contentPostRailHidden;
    ctx.contentPpMetric = state.contentPpMetric || null;
    ctx.contentPpRange = state.contentPpRange || null;
    ctx.contentPpUpload = state.contentPpUpload || null;
    ctx.contentPpAllCaps = state.contentPpAllCaps || null;
    // The K4 filter field (1.9 Plan D Content Task 4): the draft, the saved
    // view's name row, its More menu and a refusal in words.
    ctx.contentFilterDraft = typeof state.contentFilterDraft === 'string' ? state.contentFilterDraft : '';
    ctx.contentViewNaming = state.contentViewNaming || null;
    ctx.contentViewMenu = !!state.contentViewMenu;
    ctx.contentViewError = state.contentViewError || null;
    ctx.contentActiveView = state.contentActiveView || null;
    return renderContentView(null, ctx);
  },
  // The topbar subbar is retired for Content (the view switch is in-body).
  subbar(ctx) {
    if (!ctx || !ctx.activeArtistId) return null;
    return null;
  },
  load,
  stateInit: {
    contentSection: 'library',
    contentView: 'posts',
    contentFilters: null,
    contentRail: null,
    contentUniverse: null,
    contentSel: null,
    contentSelReveal: null,
    contentLane: 'all',
    contentCalMonth: null,
    contentOpenPostHook: null,
    contentLoadLimit: null,
    contentLoadingMore: false,
    contentSearchReach: null,
    contentReload: false,
    contentPerf: null,
    contentPage: null,
    contentSuggest: null,
    contentReview: null,
    contentReviewOpen: false,
    contentReviewRemoved: null,
    contentCoverage: null,
    contentCovOpen: false,
    contentJumps: null,
    contentGridLimit: null,
    contentCapOpen: null,
    contentCmMore: null,
    contentPreview: null,
    contentGroupWith: null,
    contentSelected: null,
    contentPostOpen: false,
    contentPostRailHidden: false,
    contentGridScroll: null,
    contentPpMetric: null,
    contentPpRange: null,
    contentPpUpload: null,
    contentPpAllCaps: null,
    contentFilterDraft: '',
    contentViewNaming: null,
    contentViewMenu: false,
    contentViewError: null,
    contentActiveView: null,
  },
  ctxKeys: [
    'contentSection', 'contentView', 'contentFilters', 'contentRail', 'contentUniverse',
    'contentSel', 'contentLane', 'contentCalMonth', 'contentOpenPostHook', 'contentLoadingMore',
    'contentPerf', 'contentPage', 'contentSuggest', 'contentReview', 'contentReviewOpen', 'contentReviewRemoved', 'contentCoverage',
    'contentCovOpen', 'contentGridLimit', 'contentCapOpen', 'contentCmMore', 'contentPreview',
    'contentGroupWith', 'contentSelected', 'contentPostOpen', 'contentPostRailHidden', 'contentPpMetric', 'contentPpRange', 'contentPpUpload',
    'contentPpAllCaps', 'contentFilterDraft', 'contentViewNaming', 'contentViewMenu', 'contentViewError',
    'contentActiveView', 'contentSearchReach',
    // Render-pass only (never a state field): the consumed rail note.
    'contentRailNote',
  ],
});

export { renderContentView, load };
