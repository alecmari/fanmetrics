'use strict';

// 3.5 rewire — Posts interactions test (mirrors tests/trends-interactions).
//
// Two halves:
//  A) screens/posts/adapter.js (loadPostsPageVM) against stubbed IPC, asserting:
//     1. it composes the mockup `posts` shape (total, posts[], summary[4],
//        filter) from the existing read path (loadPostHistoryVM).
//     2. platform + type chips FILTER the read (forwarded as platform/type).
//     3. sort (incl. 'topEngagement') + range forward to the read.
//     4. persona threads into the read (social, persona-scoped).
//     5. the summary is recomputed from the loaded list (Total views sum, Top
//        post = most-viewed) — not a separate totals read.
//  B) screens/posts/handlers.js actions mutate the shared state.postsFilter +
//     call the rerender hook, and load() composes from state. Covers the NEW
//     view-mode toggle (D4) + the legacy-named filter actions this module owns.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'adapter.js')
  );
  return mod.loadPostsPageVM;
}

async function loadHandlers() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'handlers.js')
  );
}

// The post-history read model returns posts keyed to a sort; the post-history
// adapter (loadPostHistoryVM) maps publishedAt→date + normalizes @handle. The
// stub mimics the v2.postHistory.load IPC the adapter calls through it.
function installApiStub() {
  const captured = { opts: [] };
  globalThis.window = {
    api: {
      v2: {
        postHistory: {
          load: async (accountId, opts) => {
            captured.opts.push({ accountId, opts: opts || null });
            // Three posts across platforms; views vary so summary/top-post is
            // deterministic. handle present on two, absent on one (honest blank).
            return {
              accountId,
              total: 3,
              posts: [
                {
                  id: 42, platform: 'instagram', basePlatform: 'instagram',
                  externalPostId: 'ig42', handle: 'eliasthorneiii', platformLabel: 'Instagram',
                  profileUrl: 'https://instagram.com/eliasthorneiii',
                  caption: 'september is out', publishedAt: '2026-05-08T12:00:00Z', url: 'https://ig/42',
                  likes: 3635, comments: 44, views: 25900, engagementRate: 14.2,
                },
                {
                  id: 7, platform: 'tiktok', basePlatform: 'tiktok',
                  externalPostId: 'tt7', handle: '@eliasthorne', platformLabel: 'TikTok',
                  profileUrl: null,
                  caption: 'buzz my hair', publishedAt: '2026-04-30T09:00:00Z', url: 'https://tt/7',
                  likes: 120400, comments: 980, views: 964700, engagementRate: 8.2,
                },
                {
                  id: 9, platform: 'facebook', basePlatform: 'facebook',
                  externalPostId: 'fb9', handle: null, platformLabel: null, profileUrl: null,
                  caption: 'KC show recap', publishedAt: '2026-05-13T18:00:00Z', url: null,
                  likes: 88, comments: 4, views: 0, engagementRate: 0,
                },
              ],
            };
          },
        },
      },
    },
  };
  return captured;
}

// ── A) adapter ───────────────────────────────────────────────────────────────

test('posts adapter composes the mockup `posts` shape', async () => {
  const loadPostsPageVM = await loadAdapter();
  installApiStub();
  const vm = await loadPostsPageVM('artist-1', { sort: 'mostViews', range: 28 });

  assert.ok(vm, 'returns a VM');
  assert.equal(vm.total, 3, 'total threaded from the read');
  assert.ok(Array.isArray(vm.posts) && vm.posts.length === 3, 'posts mapped');
  assert.ok(Array.isArray(vm.summary) && vm.summary.length === 4, 'four summary cards');
  // @handle normalized to leading-@ by the post-history adapter.
  const ig = vm.posts.find((p) => p.id === 42);
  assert.equal(ig.handle, '@eliasthorneiii', 'handle normalized to @form');
  assert.equal(ig.profileUrl, 'https://instagram.com/eliasthorneiii', 'profileUrl passes through');
  const fb = vm.posts.find((p) => p.id === 9);
  assert.equal(fb.handle, null, 'missing handle stays null (honest blank)');
  assert.equal(fb.engagementLabel, '—', 'zero engagement renders an em-dash, not 0%');
});

test('posts adapter: summary recomputed from the loaded list (total views + top post)', async () => {
  const loadPostsPageVM = await loadAdapter();
  installApiStub();
  const vm = await loadPostsPageVM('artist-1', {});
  const byLabel = Object.fromEntries(vm.summary.map((c) => [c.label, c]));
  // Views = 25900 + 964700 + 0 = 990600 → compact 990.6k
  // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k, one decimal at k).
  // The default filter carries the 28-day window, so the card is the honest
  // period-gain label "Views gained" (lifetime "Total views" is All-time only).
  // 2026-09-25 optimize-16 w0b (u06 format kernel): compact thousands are uppercase K.
  assert.equal(byLabel['Views gained'].value, '990.6K', 'windowed views summed + compacted');
  // Top post = most-viewed (tiktok, 964700 views).
  assert.equal(byLabel['Top post'].value, 'buzz my hair', 'top post is the most-viewed caption');
  // 2026-09-24 optimize-16 C2: lowercase k, one decimal (was 965K).
  // 2026-09-25 optimize-16 w0b (u06 format kernel): uppercase K.
  assert.match(byLabel['Top post'].sub, /964\.7K views/, 'top post sub shows its views');
  // Posts count from the read total.
  assert.equal(byLabel['Posts'].value, '3', 'posts count threaded');
});

test('POST-01: summary Top post uses aggregates.topPost (population-wide), NOT the loaded page', async () => {
  const loadPostsPageVM = await loadAdapter();
  // Stub a read where the loaded PAGE's most-viewed post (tiktok, 964700 views)
  // is NOT the true population top — the read model's aggregates.topPost names a
  // DIFFERENT post (higher views) that isn't in the loaded page at all. Mirrors a
  // real "true top is on page 2" scenario without needing a second fetch.
  globalThis.window = {
    api: {
      v2: {
        postHistory: {
          load: async (accountId) => ({
            accountId,
            total: 50,
            posts: [
              {
                id: 7, platform: 'tiktok', basePlatform: 'tiktok',
                externalPostId: 'tt7', handle: '@eliasthorne', platformLabel: 'TikTok',
                caption: 'buzz my hair', publishedAt: '2026-04-30T09:00:00Z', url: 'https://tt/7',
                likes: 120400, comments: 980, views: 964700, engagementRate: 8.2,
              },
            ],
            aggregates: {
              count: 50, totalViews: 5000000, totalLikes: 400000, totalComments: 20000,
              avgEngagement: 9.1,
              // The true top post — NOT in `posts` above, NOT in this page.
              topPost: { id: 999, caption: 'The real hit (not on this page)', views: 3000000 },
            },
          }),
        },
      },
    },
  };
  const vm = await loadPostsPageVM('artist-1', {});
  const byLabel = Object.fromEntries(vm.summary.map((c) => [c.label, c]));
  assert.equal(byLabel['Top post'].value, 'The real hit (not on this page)',
    'summary top post comes from aggregates.topPost, not the loaded page reduce');
  assert.match(byLabel['Top post'].sub, /3(\.0)?M views/, 'top post sub reflects the population-wide view count');
});

test('POST-01: summary Top post falls back to page-reduce when aggregates is absent (legacy callers)', async () => {
  const loadPostsPageVM = await loadAdapter();
  installApiStub();
  const vm = await loadPostsPageVM('artist-1', {});
  const byLabel = Object.fromEntries(vm.summary.map((c) => [c.label, c]));
  // installApiStub's response has no `aggregates` key at all → fallback path.
  assert.equal(byLabel['Top post'].value, 'buzz my hair', 'falls back to the loaded-list reduce with no aggregates');
});

test('posts adapter: platform + type chips filter the read (platform is multi-select)', async () => {
  const loadPostsPageVM = await loadAdapter();
  const captured = installApiStub();
  // Single-element selection forwards a one-element array.
  await loadPostsPageVM('artist-1', { platform: ['tiktok'], type: 'reel', sort: 'mostViews', range: 28 });
  const last = captured.opts[captured.opts.length - 1].opts;
  assert.deepEqual(last.platform, ['tiktok'], 'platform array forwarded to the read');
  assert.equal(last.type, 'reel', 'type forwarded to the read');
});

test('posts adapter: a multi-platform selection forwards the full array (cleaned)', async () => {
  const loadPostsPageVM = await loadAdapter();
  const captured = installApiStub();
  await loadPostsPageVM('artist-1', { platform: ['instagram', 'tiktok'], sort: 'recent', range: 0 });
  const last = captured.opts[captured.opts.length - 1].opts;
  assert.deepEqual(last.platform, ['instagram', 'tiktok'], 'both selected platforms forwarded');
});

test('posts adapter: an empty platform array is omitted (= show all, no filter emitted)', async () => {
  const loadPostsPageVM = await loadAdapter();
  const captured = installApiStub();
  await loadPostsPageVM('artist-1', { platform: [], sort: 'recent', range: 0 });
  const last = captured.opts[captured.opts.length - 1].opts;
  assert.equal(last.platform, undefined, 'empty selection emits no platform filter');
});

test('posts adapter: sort (incl. topEngagement) + range forward to the read', async () => {
  const loadPostsPageVM = await loadAdapter();
  const captured = installApiStub();
  await loadPostsPageVM('artist-1', { sort: 'topEngagement', range: 90 });
  // post-history adapter sanitizes range→rangeDays + only forwards valid sorts.
  const last = captured.opts[captured.opts.length - 1].opts;
  assert.equal(last.sort, 'topEngagement', 'topEngagement sort forwarded (D4)');
  assert.equal(last.rangeDays, 90, '90-day range forwarded as rangeDays');
});

test('posts adapter: an invalid sort/range falls back to defaults', async () => {
  const loadPostsPageVM = await loadAdapter();
  const captured = installApiStub();
  await loadPostsPageVM('artist-1', { sort: 'bogus', range: 999 });
  const last = captured.opts[captured.opts.length - 1].opts;
  assert.equal(last.sort, 'mostViews', 'invalid sort → mostViews default');
  // range 999 is not a valid option → defaults to 28 → forwarded as rangeDays 28.
  assert.equal(last.rangeDays, 28, 'invalid range → 28-day default');
});

test('posts adapter: persona threads into the read (social, persona-scoped)', async () => {
  const loadPostsPageVM = await loadAdapter();
  const captured = installApiStub();
  await loadPostsPageVM('artist-1', { personaId: 'piano', sort: 'recent', range: 28 });
  const last = captured.opts[captured.opts.length - 1].opts;
  assert.equal(last.personaId, 'piano', 'persona forwarded to the posts read');
});

test('posts adapter: returns null with no active artist', async () => {
  const loadPostsPageVM = await loadAdapter();
  installApiStub();
  const vm = await loadPostsPageVM(null, {});
  assert.equal(vm, null);
});

// ── B) handlers ────────────────────────────────────────────────────────────

function makeState(extra = {}) {
  let rerenders = 0;
  const state = {
    activeArtistId: 'artist-1',
    selectedPersonaId: null,
    posts: null,
    postsFilter: { platform: [], type: null, sort: 'mostViews', range: 28, viewMode: 'list' },
    _rerenderWithLoad: () => { rerenders += 1; },
    ...extra,
  };
  return { state, getRerenders: () => rerenders };
}

test('posts handlers: platform chip TOGGLES membership (multi-select) + re-renders', async () => {
  const { actions } = await loadHandlers();
  const { state, getRerenders } = makeState();
  // Toggle tiktok ON.
  actions['posts-set-platform']({ dataset: { platform: 'tiktok' } }, state, 'click');
  assert.deepEqual(state.postsFilter.platform, ['tiktok'], 'tiktok toggled on');
  assert.equal(getRerenders(), 1, 're-rendered once');
  // Add instagram → both selected (multi-select, not all-or-one).
  actions['posts-set-platform']({ dataset: { platform: 'instagram' } }, state, 'click');
  assert.deepEqual(state.postsFilter.platform, ['tiktok', 'instagram'], 'instagram added alongside tiktok');
  assert.equal(getRerenders(), 2, 're-rendered again');
  // Re-clicking tiktok toggles it OFF (membership toggle, not no-op).
  actions['posts-set-platform']({ dataset: { platform: 'tiktok' } }, state, 'click');
  assert.deepEqual(state.postsFilter.platform, ['instagram'], 'tiktok toggled off');
  assert.equal(getRerenders(), 3, 're-rendered on toggle off');
  // "All" (empty) clears the selection to [] = show all.
  actions['posts-set-platform']({ dataset: { platform: '' } }, state, 'click');
  assert.deepEqual(state.postsFilter.platform, [], 'All clears to []');
  assert.equal(getRerenders(), 4, 're-rendered on clear');
  // "All" again is a no-op when already showing all (no extra render).
  actions['posts-set-platform']({ dataset: { platform: '' } }, state, 'click');
  assert.equal(getRerenders(), 4, 'All is a no-op when the selection is already empty');
  // An unknown platform key is rejected (no mutation, no render).
  actions['posts-set-platform']({ dataset: { platform: 'myspace' } }, state, 'click');
  assert.deepEqual(state.postsFilter.platform, [], 'unknown key ignored');
  assert.equal(getRerenders(), 4, 'no render on rejected key');
});

test('posts handlers: ensureFilter migrates a legacy string platform to an array', async () => {
  const { actions } = await loadHandlers();
  // Legacy persisted state where platform was a single string.
  const { state } = makeState({ postsFilter: { platform: 'facebook', type: null, sort: 'recent', range: 0, viewMode: 'list' } });
  // Toggling another platform should treat the legacy string as [string] first.
  actions['posts-set-platform']({ dataset: { platform: 'instagram' } }, state, 'click');
  assert.deepEqual(state.postsFilter.platform, ['facebook', 'instagram'], 'legacy string wrapped then extended');
});

test('posts handlers: type chip mutates postsFilter', async () => {
  const { actions } = await loadHandlers();
  const { state } = makeState();
  actions['posts-set-type']({ dataset: { type: 'video' } }, state, 'click');
  assert.equal(state.postsFilter.type, 'video', 'type set');
});

test('posts handlers: sort + range only act on change (native select gating)', async () => {
  const { actions } = await loadHandlers();
  const { state, getRerenders } = makeState();
  // input event must NOT mutate (native select gating).
  actions['posts-set-sort']({ value: 'topEngagement' }, state, 'input');
  assert.equal(state.postsFilter.sort, 'mostViews', 'sort unchanged on input');
  assert.equal(getRerenders(), 0, 'no re-render on input');
  // change applies.
  actions['posts-set-sort']({ value: 'topEngagement' }, state, 'change');
  assert.equal(state.postsFilter.sort, 'topEngagement', 'sort set on change');
  actions['posts-set-range']({ value: '90' }, state, 'change');
  assert.equal(state.postsFilter.range, 90, 'range set on change (numeric)');
});

// ── G) Range pills (Content filter bar) ─────────────────────────────────────
//
// The Content screen chrome-strips the header actions rail (where the legacy
// range <select> lives), so the range control is surfaced as `.chip` pills in
// the filter bar next to the platform/type chips. Those pills fire 'click' and
// carry the value on data-range (not target.value). The SAME posts-set-range
// handler must accept both surfaces so pills and select stay in sync.

test('posts handlers: range PILL click (data-range) updates filter.range + re-renders', async () => {
  const { actions } = await loadHandlers();
  const { state, getRerenders } = makeState();
  // A pill button carries no `.value` — only data-range.
  actions['posts-set-range']({ dataset: { range: '7' } }, state, 'click');
  assert.equal(state.postsFilter.range, 7, 'range set from data-range on click');
  assert.equal(getRerenders(), 1, 're-rendered once');
  // The "All" pill carries data-range="0" (a real value, not empty/absent) —
  // Number('0') === 0 is a VALID range option (no window), must be accepted.
  actions['posts-set-range']({ dataset: { range: '0' } }, state, 'click');
  assert.equal(state.postsFilter.range, 0, 'All pill (data-range="0") sets range to 0');
  assert.equal(getRerenders(), 2, 're-rendered again');
  // Re-clicking the already-active range is a no-op (no wasted re-render).
  actions['posts-set-range']({ dataset: { range: '0' } }, state, 'click');
  assert.equal(getRerenders(), 2, 'clicking the active range does not re-render');
  // An out-of-set value is rejected (guards against a stray data-range).
  actions['posts-set-range']({ dataset: { range: '999' } }, state, 'click');
  assert.equal(state.postsFilter.range, 0, 'invalid range value ignored');
  assert.equal(getRerenders(), 2, 'no render on rejected value');
});

test('posts handlers: range pill resets paging offset/accumulated (fresh window)', async () => {
  const { actions } = await loadHandlers();
  // makeState defaults range to 28; click a DIFFERENT value so it actually changes.
  const { state } = makeState({ postsLoadedOffset: 50, postsAccumulated: [{ id: 1 }] });
  actions['posts-set-range']({ dataset: { range: '90' } }, state, 'click');
  assert.equal(state.postsFilter.range, 90, 'range changed');
  assert.equal(state.postsLoadedOffset, 0, 'paging offset reset so the new window loads from the top');
  assert.equal(state.postsAccumulated, null, 'accumulated posts cleared for the new window');
});

test('RANGES option set carries a compact `short` pill label for every entry', async () => {
  const { RANGES, DEFAULT_FILTER } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'adapter.js')
  );
  const byValue = Object.fromEntries(RANGES.map((r) => [r.value, r.short]));
  assert.deepEqual(byValue, { 0: 'All', 7: '7d', 28: '28d', 90: '90d', 365: '1y' },
    'pill labels match the compact 7d/28d/90d/1y/All set the user asked for');
  // Default is All-time (0) so the pills default matches current behavior.
  assert.equal(DEFAULT_FILTER.range, 0, 'default range is All time (matches pre-pill behavior)');
});

// ── H) Per-window tile/table agreement ──────────────────────────────────────
//
// The range scopes BOTH the post table (vm.posts) AND the summary tiles: the
// tiles are recomputed by the adapter from the population the read model
// returns for that window (aggregates when present). This stub returns a
// DIFFERENT population per rangeDays (simulating the server-side window) so we
// can assert that each range's tiles + table describe the SAME windowed set —
// they can never disagree because both come from one windowed read.

function installWindowedApiStub() {
  // rangeDays → { total, posts, aggregates } for that window. All-time (range 0)
  // omits rangeDays entirely (post-history adapter only sets rangeDays when >0).
  const WINDOWS = {
    7: { total: 1, views: 100 },
    28: { total: 2, views: 600 },
    90: { total: 3, views: 990600 },
    all: { total: 4, views: 1200000 },
  };
  const mk = (w, id) => ({
    id, platform: 'instagram', basePlatform: 'instagram', caption: `post ${id}`,
    publishedAt: '2026-05-01T00:00:00Z', likes: 10, comments: 1, views: 50, engagementRate: 5,
  });
  globalThis.window = {
    api: {
      v2: {
        postHistory: {
          load: async (accountId, opts) => {
            const rd = opts && opts.rangeDays;
            const key = rd === 7 ? 7 : rd === 28 ? 28 : rd === 90 ? 90 : 'all';
            const w = WINDOWS[key];
            const posts = Array.from({ length: w.total }, (_, i) => mk(w, i + 1));
            return {
              accountId, total: w.total, posts,
              aggregates: {
                count: w.total, totalViews: w.views, avgEngagement: 5,
                topPost: { id: 1, caption: 'top', views: w.views },
              },
            };
          },
        },
      },
    },
  };
}

test('range windows scope BOTH the table and the tiles (they always agree)', async () => {
  const loadPostsPageVM = await loadAdapter();
  const cases = [
    { range: 7, total: 1, viewsLabel: '100' },
    { range: 28, total: 2, viewsLabel: '600' },
    { range: 90, total: 3, viewsLabel: '990.6K' }, // 2026-09-25 optimize-16 w0b (u06 format kernel): uppercase K.
    { range: 0, total: 4, viewsLabel: '1.2M' },
  ];
  for (const c of cases) {
    installWindowedApiStub();
    const vm = await loadPostsPageVM('artist-1', { range: c.range, sort: 'recent' });
    // Table: the windowed post rows.
    assert.equal(vm.posts.length, c.total, `range ${c.range}: table shows the windowed post count`);
    assert.equal(vm.total, c.total, `range ${c.range}: total matches the window`);
    // Tiles: recomputed from the SAME windowed read.
    const byLabel = Object.fromEntries(vm.summary.map((x) => [x.label, x]));
    // Posts tile == table count (they can never disagree).
    const postsCard = Object.values(byLabel).find((x) => x.label.startsWith('Posts'));
    assert.equal(postsCard.value, String(c.total), `range ${c.range}: Posts tile agrees with the table`);
    // Views tile: All-time reads "Total views"; a finite window reads "Views gained".
    const viewsCard = Object.values(byLabel).find((x) => /views/i.test(x.label));
    assert.equal(viewsCard.value, c.viewsLabel, `range ${c.range}: views tile reflects the windowed population`);
    if (c.range === 0) {
      assert.ok(/Total views/.test(viewsCard.label), 'All-time uses the lifetime "Total views" label');
    } else {
      assert.ok(/Views gained/.test(viewsCard.label), `range ${c.range} uses the period-gain "Views gained" label`);
    }
  }
});

test('posts handlers: view-mode toggle flips list ↔ grid (D4)', async () => {
  const { actions } = await loadHandlers();
  const { state, getRerenders } = makeState();
  actions['posts-set-viewmode']({ dataset: { mode: 'grid' } }, state, 'click');
  assert.equal(state.postsFilter.viewMode, 'grid', 'switched to grid');
  assert.equal(getRerenders(), 1, 're-rendered');
  actions['posts-set-viewmode']({ dataset: { mode: 'list' } }, state, 'click');
  assert.equal(state.postsFilter.viewMode, 'list', 'switched back to list');
  // Invalid mode is ignored.
  actions['posts-set-viewmode']({ dataset: { mode: 'cards' } }, state, 'click');
  assert.equal(state.postsFilter.viewMode, 'list', 'invalid mode ignored');
});

test('posts handlers: load() composes from state (persona + filter) into state.posts', async () => {
  const { load } = await loadHandlers();
  const captured = installApiStub();
  const { state } = makeState({ selectedPersonaId: 'piano', postsFilter: { platform: ['instagram'], type: 'reel', sort: 'topEngagement', range: 90, viewMode: 'grid' } });
  await load(state);
  assert.ok(state.posts, 'state.posts populated');
  assert.equal(state.posts.total, 3, 'composed VM stored');
  const last = captured.opts[captured.opts.length - 1].opts;
  assert.deepEqual(last.platform, ['instagram'], 'load forwards the platform array from state');
  assert.equal(last.type, 'reel', 'load forwards type from state');
  assert.equal(last.sort, 'topEngagement', 'load forwards sort from state');
  assert.equal(last.personaId, 'piano', 'load forwards persona from state');
});

test('posts handlers: load() nulls state.posts with no active artist', async () => {
  const { load } = await loadHandlers();
  installApiStub();
  const { state } = makeState({ activeArtistId: null });
  await load(state);
  assert.equal(state.posts, null, 'no artist → null VM');
});

// ── C) Scope suffix on summary cards ────────────────────────────────────────
//
// When a platform or type filter is active, summary card labels carry a muted
// scope suffix (e.g. "Total views · TikTok") so the user can see which subset
// the cards reflect. No suffix when showing all (the default).

test('posts adapter: summary cards carry NO scope suffix when no filter is active', async () => {
  const loadPostsPageVM = await loadAdapter();
  installApiStub();
  const vm = await loadPostsPageVM('artist-1', { platform: [], type: null, sort: 'mostViews', range: 28 });
  const byLabel = Object.fromEntries(vm.summary.map((c) => [c.label, c]));
  assert.ok('Posts' in byLabel, 'Posts card label has no suffix');
  // range:28 is a window → the views card reads "Views gained" (no suffix).
  assert.ok('Views gained' in byLabel, 'Views gained card label has no suffix');
  assert.ok('Avg engagement' in byLabel, 'Avg engagement card label has no suffix');
  assert.ok('Top post' in byLabel, 'Top post card never carries a suffix');
});

test('posts adapter: summary cards carry platform scope suffix when a platform filter is active', async () => {
  const loadPostsPageVM = await loadAdapter();
  installApiStub();
  const vm = await loadPostsPageVM('artist-1', { platform: ['tiktok'], type: null, sort: 'mostViews', range: 28 });
  const labels = vm.summary.map((c) => c.label);
  assert.ok(labels.some((l) => l.includes('TikTok')), 'TikTok suffix in a summary label when platform filter active');
  assert.ok(labels.some((l) => l.includes('Views gained') && l.includes('TikTok')), 'Views gained label has TikTok suffix');
  assert.ok(!labels.some((l) => l !== 'Top post' && l.includes('Views gained') && !l.includes('TikTok')),
    'unfiltered label form not present alongside filtered form');
});

test('posts adapter: summary cards carry type scope suffix when a type filter is active', async () => {
  const loadPostsPageVM = await loadAdapter();
  installApiStub();
  const vm = await loadPostsPageVM('artist-1', { platform: [], type: 'reel', sort: 'mostViews', range: 28 });
  const labels = vm.summary.map((c) => c.label);
  assert.ok(labels.some((l) => l.includes('Reels')), 'Reels suffix in a summary label when type=reel filter active');
});

test('posts adapter: summary cards carry "· filtered" suffix when both platform AND type are active', async () => {
  const loadPostsPageVM = await loadAdapter();
  installApiStub();
  const vm = await loadPostsPageVM('artist-1', { platform: ['instagram'], type: 'reel', sort: 'mostViews', range: 28 });
  const labels = vm.summary.map((c) => c.label);
  // Both platform and type active → collapsed to "· filtered" to avoid overly long labels.
  assert.ok(labels.some((l) => l.includes('filtered')), '"filtered" suffix when both platform and type are active');
});

// ── D) loadCohortsVM (S6-C2 / D2 — Library's cohorts view mode) ─────────────

function loadCohortsAdapter() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'adapter.js')
  ).then((m) => m.loadCohortsVM);
}

// window.api.v2.cohortTrajectories.load stub — the S6-C1 read-model contract
// (electron/v2/read-models/cohort-trajectories-read-model.js's own return
// shape: { accountId, groupBy, rangeDays, totalEligiblePosts,
// suppressedCohortCount, cohorts: [{key,label,weekStart,postCount,posts:[...]}] }).
function installCohortsApiStub() {
  const captured = { calls: [] };
  globalThis.window = {
    api: {
      v2: {
        cohortTrajectories: {
          load: async (accountId, opts) => {
            captured.calls.push({ accountId, opts: opts || null });
            return {
              accountId, groupBy: (opts && opts.groupBy) || 'week', rangeDays: (opts && opts.range) || null,
              totalEligiblePosts: 2, suppressedCohortCount: 0,
              cohorts: [{
                key: '2026-W19', label: 'Week of May 4', weekStart: '2026-05-04', postCount: 2,
                posts: [
                  {
                    postId: 42, platform: 'instagram', basePlatform: 'instagram', postType: 'reel',
                    caption: 'september is out', publishedAt: '2026-05-08T00:00:00Z', pointCount: 3, thin: false,
                    series: [
                      { dayOffset: 0, capturedAt: '2026-05-08T01:00:00Z', engagementRate: 2.1, views: 100, likes: 2, comments: 0 },
                      { dayOffset: 1, capturedAt: '2026-05-09T01:00:00Z', engagementRate: 4.5, views: 500, likes: 20, comments: 2 },
                      { dayOffset: 3, capturedAt: '2026-05-11T01:00:00Z', engagementRate: 6.0, views: 900, likes: 50, comments: 4 },
                    ],
                  },
                  {
                    postId: 43, platform: 'tiktok', basePlatform: 'tiktok', postType: 'reel',
                    caption: 'a thin post', publishedAt: '2026-05-05T00:00:00Z', pointCount: 1, thin: true,
                    series: [{ dayOffset: 0, capturedAt: '2026-05-05T01:00:00Z', engagementRate: 3.0, views: 40, likes: 1, comments: 0 }],
                  },
                ],
              }],
              generatedAt: '2026-05-11T00:00:00.000Z',
            };
          },
        },
      },
    },
  };
  return captured;
}

test('loadCohortsVM: composes the read model into a display VM — one panel per post, real y/x geometry from the SAME series', async () => {
  const loadCohortsVM = await loadCohortsAdapter();
  const captured = installCohortsApiStub();
  const vm = await loadCohortsVM('artist-1', { range: 90, personaId: null });
  assert.equal(vm.accountId, 'artist-1');
  assert.equal(vm.groupBy, 'week');
  assert.equal(vm.totalEligiblePosts, 2);
  assert.equal(vm.cohorts.length, 1);
  const cohort = vm.cohorts[0];
  assert.equal(cohort.label, 'Week of May 4');
  assert.equal(cohort.postCount, 2);
  assert.equal(cohort.panels.length, 2);
  const real = cohort.panels.find((p) => p.postId === 42);
  assert.ok(real, 'the 3-point post produced a real (non-thin) panel');
  assert.equal(real.thin, false);
  assert.deepEqual(real.points, [2.1, 4.5, 6.0]);
  assert.deepEqual(real.xFracs, [0, 1 / 3, 1], 'xFracs derive from dayOffset / cohort-shared maxOffset (3)');
  assert.equal(real.lastLabel, '6.0%');
  const thin = cohort.panels.find((p) => p.postId === 43);
  assert.ok(thin, 'the 1-point post is still present, never dropped');
  assert.equal(thin.thin, true);
  assert.equal(thin.pointCount, 1);
  assert.equal(captured.calls[0].opts.range, 90, 'range forwards to the read model');
});

test('loadCohortsVM: returns null with no accountId (mirrors loadPostsPageVM\'s own contract)', async () => {
  const loadCohortsVM = await loadCohortsAdapter();
  installCohortsApiStub();
  const vm = await loadCohortsVM(null, {});
  assert.equal(vm, null);
});

test('loadCohortsVM: an unavailable/missing window.api channel returns an honest empty VM, never throws', async () => {
  const loadCohortsVM = await loadCohortsAdapter();
  globalThis.window = { api: { v2: {} } };
  const vm = await loadCohortsVM('artist-1', {});
  assert.deepEqual(vm.cohorts, []);
  assert.equal(vm.totalEligiblePosts, 0);
});

test('loadCohortsVM: a rejected IPC call is caught and returns an honest empty VM, never throws/crashes the screen', async () => {
  const loadCohortsVM = await loadCohortsAdapter();
  globalThis.window = { api: { v2: { cohortTrajectories: { load: async () => { throw new Error('boom'); } } } } };
  const vm = await loadCohortsVM('artist-1', {});
  assert.deepEqual(vm.cohorts, []);
});

// ── E) load() fetches cohorts ONLY when viewMode === 'cohorts' ─────────────
//
// load() calls BOTH loadPostsPageVM (v2.postHistory) AND, in cohorts mode,
// loadCohortsVM (v2.cohortTrajectories) — installApiStub()/
// installCohortsApiStub() each REPLACE globalThis.window wholesale (the
// simplest stub shape for their own single-channel tests above), so calling
// them back-to-back would clobber each other. This helper merges both
// channels onto ONE window.api.v2 object so load()'s real two-call sequence
// has everything it needs.
function installCombinedApiStub() {
  const postsCaptured = { opts: [] };
  const cohortsCaptured = { calls: [] };
  globalThis.window = {
    api: {
      v2: {
        postHistory: {
          load: async (accountId, opts) => {
            postsCaptured.opts.push({ accountId, opts: opts || null });
            return { accountId, total: 1, posts: [{ id: 1, platform: 'instagram', basePlatform: 'instagram', caption: 'a', publishedAt: '2026-05-01T00:00:00Z', likes: 1, comments: 1, views: 1, engagementRate: 1 }] };
          },
        },
        cohortTrajectories: {
          load: async (accountId, opts) => {
            cohortsCaptured.calls.push({ accountId, opts: opts || null });
            return { accountId, groupBy: 'week', rangeDays: null, totalEligiblePosts: 1, suppressedCohortCount: 0, cohorts: [{ key: '2026-W18', label: 'Week of Apr 27', weekStart: '2026-04-27', postCount: 1, panels: [] }], generatedAt: '2026-05-01T00:00:00Z' };
          },
        },
      },
    },
  };
  return { postsCaptured, cohortsCaptured };
}

test('posts handlers: load() fetches cohorts when postsFilter.viewMode is "cohorts", populates state.postsCohorts', async () => {
  const { load } = await loadHandlers();
  installCombinedApiStub();
  const { state } = makeState({ postsFilter: { platform: [], type: null, sort: 'mostViews', range: 28, viewMode: 'cohorts' } });
  await load(state);
  assert.ok(state.postsCohorts, 'state.postsCohorts populated in cohorts mode');
  assert.equal(state.postsCohorts.cohorts.length, 1);
});

test('posts handlers: load() does NOT fetch cohorts in list/grid mode (no wasted fetch)', async () => {
  const { load } = await loadHandlers();
  const { cohortsCaptured } = installCombinedApiStub();
  const { state } = makeState({ postsFilter: { platform: [], type: null, sort: 'mostViews', range: 28, viewMode: 'list' } });
  await load(state);
  assert.equal(state.postsCohorts, null, 'state.postsCohorts stays null outside cohorts mode');
  assert.equal(cohortsCaptured.calls.length, 0, 'the cohorts channel is never called in list mode');
});

// ── F) compare-pin route-scoped handler (W-INT-4, S6-C2) ────────────────────

test('posts handlers routeActions[compare-pin]: pins a post from the currently-loaded list, toggles off on second click', async () => {
  const { routeActions } = await loadHandlers();
  const state = {
    posts: { posts: [{ id: 42, caption: 'september is out', platformLabel: 'Instagram', views: 25900, vsTypical: '×2.1' }] },
    comparePins: [],
    compareOpen: true,
    notice: null,
    _rerenderWithLoad: () => {},
  };
  routeActions['compare-pin']({ dataset: { postId: '42' } }, state, 'click');
  assert.equal(state.comparePins.length, 1, 'pin added');
  assert.equal(state.comparePins[0].kind, 'post');
  assert.equal(state.comparePins[0].entityRef, 'post:42');
  routeActions['compare-pin']({ dataset: { postId: '42' } }, state, 'click');
  assert.equal(state.comparePins.length, 0, 'second click unpins (toggle)');
  assert.equal(state.compareOpen, false, 'tray auto-closes when the last pin is removed');
});

test('posts handlers routeActions[compare-pin]: a post id not on the currently-loaded page is a no-op (never fabricates a pin from nothing)', async () => {
  const { routeActions } = await loadHandlers();
  const state = { posts: { posts: [{ id: 42, caption: 'a' }] }, comparePins: [], _rerenderWithLoad: () => {} };
  routeActions['compare-pin']({ dataset: { postId: '999' } }, state, 'click');
  assert.equal(state.comparePins.length, 0);
});

test('posts handlers routeActions[compare-pin] is registered for BOTH the "posts" and "content" routes (route-scoped, not a flat global — mirrors Music/Explore/Timeline\'s own W-INTERACT-FIX-2 fix)', async () => {
  const { getRegisteredAction } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'events.js'));
  await loadHandlers();
  const postsHandler = getRegisteredAction('compare-pin', 'posts');
  const contentHandler = getRegisteredAction('compare-pin', 'content');
  assert.equal(typeof postsHandler, 'function');
  assert.equal(typeof contentHandler, 'function');
  assert.strictEqual(postsHandler, contentHandler, 'both routes intentionally resolve to the SAME shared handler (one Library implementation, two routes render it)');
});
