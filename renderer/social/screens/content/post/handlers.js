// screens/content/post/handlers.js — conditional Post pill delegated
// actions + route loader.
//
// S6-C5 (THE SWAP): relocated verbatim from the former screens/post-detail/
// handlers.js (git mv, history preserved) — see screens/content/post/
// adapter.js's header for the swap's own posture. This file's own `actions`
// export (open-post/open-post-detail/post-detail-sort/attribution-tag-post)
// is NEVER self-registered — same as before the relocation, this file has
// no registerActions() call of its own; the former screens/post-detail/
// index.js used to be the ONE caller that registered it globally, and that
// file is deleted (not relocated) at C5. screens/content/handlers.js is now
// the ONLY importer of this export, and it filters ALL FOUR of these keys
// out before spreading the rest into its own registerActions() call (see
// that file's header comment) — open-post/open-post-detail/post-detail-sort
// are re-registered there as 'content'-route-scoped overrides instead
// (openPostInContent etc); attribution-tag-post's semantically-identical
// twin in screens/content/library/handlers.js is registered in its place.
// Net effect: every action name this file defines IS reachable in the live
// app, just never through THIS file's own copy.
//
// Per-screen handler module for the 3.5 rewire (decision D3). Handlers mutate the
// ONE shared `state` object (passed as `ctx` by the central dispatch) and call
// the shared render path via the rerender hook the boot wires onto state — never
// a second render loop (REWIRE-ARCHITECTURE rules 1 & 2).
//
// Controls:
//   - 'open-post'        sets state.currentPostId + routes to post-detail. This
//                        is the NEW entry point for the full-screen page; the
//                        orchestrator reconciles it with the legacy
//                        'open-post-detail' action (which currently opens the
//                        drawer in app.js) during integration.
//   - 'post-detail-sort' changes the comment sort, then reloads + re-renders so
//                        the comment order reflects the new sort.
// 'open-link' (opens the original post) is a GLOBAL action already registered in
// app.js — the cover's play affordance reuses it. 'route' (back-link) is global
// too. 'needs-wiring' (the "View full analysis" affordance) is the global stub.
import { loadPostDetailVM } from './adapter.js';
import { loadReleaseOptionsForPicker } from '../../../adapters/attribution-adapter.js';
import { showToast } from '../../../core/toast.js';

const VALID_SORTS = new Set(['top', 'newest']);

// Action handlers registered into core/events.js. Signature:
//   (target, ctx, eventType, event) => …  (ctx === the shared app state)
// Open the full-screen post-detail page for a post id. Sets the shared
// currentPostId + route, then renders. The route loader (below) reads
// currentPostId to fetch the VM.
// #4: the drill-in emitters across the app carry data-post-origin
// (dashboard/calendar/posts/timeline); map it to a { route, label } so the
// back link returns to where the user came from. Unknown/absent falls back
// to Posts. 'timeline' — the Impact Lens rail's "View post" button
// (screens/timeline/view.js's renderViewPostLink).
const POST_ORIGIN_LABELS = { dashboard: 'Dashboard', calendar: 'Calendar', posts: 'Posts', timeline: 'Timeline' };

function openPostDetail(target, ctx) {
  const postId = Number(target.dataset.postId);
  if (!Number.isInteger(postId) || postId <= 0) return;
  ctx.currentPostId = postId;
  ctx.postDetailSort = ctx.postDetailSort || 'top';
  const originRoute = String(target.dataset.postOrigin || 'posts');
  ctx.postDetailOrigin = POST_ORIGIN_LABELS[originRoute]
    ? { route: originRoute, label: POST_ORIGIN_LABELS[originRoute] }
    : { route: 'posts', label: 'Posts' };
  // Item 7: carry vsTypical from the posts list row into the detail page so the
  // view can show "×2.1 vs typical" without an extra backend call.
  ctx.postDetailVsTypical = target.dataset.vsTypical || null;
  ctx.route = 'post-detail';
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  else if (typeof ctx._render === 'function') ctx._render();
}

export const actions = {
  'open-post': openPostDetail,
  // Alias: every existing post row across the app (dashboard top-posts, calendar
  // day-posts, posts list) emits data-action="open-post-detail". Registering it
  // here routes them to the full-screen page; the registry is consulted before
  // app.js's legacy switch, so this overrides the old drawer-opening handler
  // (which is now dormant and retired in the cleanup pass).
  'open-post-detail': openPostDetail,

  // Change the comment sort. Native <select> → only act on 'change'. Reloads so
  // the adapter re-fetches from the read model with the new commentSort — the
  // sort is applied IN SQL (CMT-02), before the 200-comment cap, so switching to
  // 'top' can surface a high-liked comment older than the 200 newest.
  'post-detail-sort': (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const next = String(target.value);
    if (!VALID_SORTS.has(next)) return;
    if (ctx.postDetailSort === next) return;
    ctx.postDetailSort = next;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  // Attribution v1 (§1.4/§5.1): manual "Tag this post → pick release", same
  // contract as the Library-list picker (see screens/content/library/handlers.js).
  'attribution-tag-post': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const releaseId = target.value || '';
    const postId = Number(target.dataset.postId);
    if (!releaseId || !Number.isInteger(postId) || !ctx.activeArtistId) return;
    if (!window.api?.v2?.attribution?.link) return;
    try {
      const res = await window.api.v2.attribution.link(ctx.activeArtistId, { postId, releaseId });
      if (res && res.error) throw new Error(res.error);
      showToast('success', 'Post tagged to release.');
    } catch (err) {
      showToast('error', `Could not tag post: ${err && err.message ? err.message : 'Unknown error'}`);
      return;
    }
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },
};

// Route loader. Composes the Post detail page VM from the new per-post read
// model, keyed by the shared state.currentPostId (set by 'open-post' or by the
// router parsing #/posts/:id). Account-scoped via state.activeArtistId.
export async function load(state) {
  if (!state.activeArtistId || state.currentPostId == null) {
    state.postDetailPage = null;
    return;
  }
  // DEEP-015: capture the artist+post this load is FOR; either changing
  // before the await resolves means the result is stale and must be dropped.
  const loadArtist = state.activeArtistId;
  const loadPostId = state.currentPostId;
  const vm = await loadPostDetailVM(state.activeArtistId, state.currentPostId, {
    sort: state.postDetailSort || 'top',
  });
  if (state.activeArtistId !== loadArtist || state.currentPostId !== loadPostId) return;
  state.postDetailPage = vm;

  // Attribution v1 (§1.4/§5.1): release list for the manual tag picker.
  state.releaseOptionsForTagPicker = await loadReleaseOptionsForPicker(state.activeArtistId).catch(() => []);
}
