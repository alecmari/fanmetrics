'use strict';

// 3.5 rewire — Post detail interactions test (per-screen).
//
// Exercises screens/post-detail/adapter.js (loadPostDetailVM) against a stubbed
// window.api.v2.postDetail.load, plus screens/post-detail/handlers.js actions,
// asserting:
//   1. the adapter composes the mockup `postDetail` shape (metrics[6] incl.
//      Shares/Saves, chart{hasData,series}, comments[], typeLabel, etc.).
//   2. uncaptured metrics render "—" (never a fabricated 0).
//   3. a single-capture post yields an honest chart.hasData=false.
//   4. the comment sort transform: 'top' = liked desc, 'newest' = recency desc.
//   5. 'open-post' sets currentPostId + route + triggers a reload-render.
//   6. 'post-detail-sort' only acts on a 'change' event and mutates the sort.
//   7. the route loader nulls the VM when there's no active artist / post id.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'post', 'adapter.js')
  );
  return mod.loadPostDetailVM;
}
async function loadHandlers() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'post', 'handlers.js')
  );
}

// A read-model-shaped response (mirrors electron/v2/read-models/post-detail-read-model.js).
function detailResponse(overrides = {}) {
  return {
    post: {
      id: 42,
      platform: 'instagram',
      basePlatform: 'instagram',
      externalPostId: 'abc123',
      caption: 'september is out on all platforms now 🎹',
      postType: 'reel',
      publishedAt: '2026-05-08T12:00:00.000Z',
      url: 'https://instagram.com/reel/abc123',
      latest: {
        // PDET-02: the read model ALWAYS emits engagementRate as a percentage
        // (post-detail-read-model.js derives it as (likes+comments)*100/views),
        // never a 0-1 fraction — this fixture used to (incorrectly) model a
        // fraction (0.142), which only "worked" because of the adapter's
        // now-removed `v <= 1 ? v * 100 : v` guard that silently 100x'd any
        // genuine sub-1% rate.
        likes: 3635, comments: 44, views: 25900, shares: 210, saves: 312,
        engagementRate: 14.2, capturedAt: '2026-05-18T09:14:00.000Z',
      },
    },
    chart: {
      xLabels: ['2026-05-08T09:00:00Z', '2026-05-11T09:00:00Z', '2026-05-14T09:00:00Z', '2026-05-18T09:00:00Z'],
      series: [
        { key: 'views', points: [0, 9200, 18800, 25900] },
        { key: 'likes', points: [0, 1300, 2450, 3635] },
      ],
      hasData: true,
    },
    comments: [
      { author: '@lena_keys', text: 'gorgeous', likedCount: 42, publishedAt: '2026-05-09T10:00:00Z' },
      { author: '@marcus.b', text: 'where can I stream this?', likedCount: 18, publishedAt: '2026-05-16T10:00:00Z' },
      { author: '@jazzcat88', text: 'what key is this in?', likedCount: 5, publishedAt: '2026-05-18T02:00:00Z' },
    ],
    ...overrides,
  };
}

// CMT-02: the real read model sorts comments IN SQL before the adapter ever
// sees them (top = liked desc, newest = posted desc) — the adapter no longer
// re-sorts. The stub mirrors that contract so these tests exercise the actual
// division of responsibility: stub sorts (standing in for the read model's
// SQL ORDER BY), adapter only shapes.
function _sortComments(comments, commentSort) {
  const rows = (comments || []).slice();
  if (commentSort === 'top') {
    rows.sort((a, b) => (Number(b.likedCount) || 0) - (Number(a.likedCount) || 0));
  } else {
    rows.sort((a, b) => {
      const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
      const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
      return tb - ta;
    });
  }
  return rows;
}

function installApiStub(response) {
  const captured = { calls: [] };
  globalThis.window = {
    api: {
      v2: {
        postDetail: {
          load: async (accountId, postId, opts) => {
            captured.calls.push({ accountId, postId, opts });
            const commentSort = opts && opts.commentSort === 'top' ? 'top' : 'newest';
            return { ...response, comments: _sortComments(response.comments, commentSort) };
          },
        },
      },
    },
  };
  return captured;
}

test('post-detail adapter composes the mockup `postDetail` shape', async () => {
  const loadPostDetailVM = await loadAdapter();
  const captured = installApiStub(detailResponse());
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });

  assert.ok(vm, 'returns a VM');
  // CMT-02: the adapter now threads commentSort through to the IPC call so the
  // read model can sort in SQL before its 200-row cap.
  assert.deepEqual(
    captured.calls[0],
    { accountId: 'artist-1', postId: 42, opts: { commentSort: 'top' } },
    'IPC receives numeric post id + commentSort',
  );
  assert.equal(vm.id, 42);
  assert.equal(vm.platform, 'instagram');
  assert.equal(vm.platformName, 'Instagram');
  assert.equal(vm.typeLabel, 'Reel', 'post_type title-cased');
  // 2026-09-25 optimize-16 w0b (u06 format kernel): year only when not the current year.
  assert.match(vm.publishedLabel, /^May 8(, 2026)?$/);
  assert.equal(vm.url, 'https://instagram.com/reel/abc123');
  // 6 metric tiles in the mockup order, incl. Shares + Saves.
  assert.deepEqual(
    vm.metrics.map((m) => m.label),
    ['Views', 'Likes', 'Comments', 'Shares', 'Saves', 'Engagement'],
  );
  // G1 (PHASE5-FIXLIST.md v2 LANE G/G1): each tile also carries a stable
  // `key` — the view uses it as the Lens seriesName for that tile's own
  // Lens-open target. A real, non-undefined key on every tile matters here
  // specifically because a missing key would silently render
  // "post-metric:<id>:undefined" into the DOM (a real regression this
  // assertion guards against).
  assert.deepEqual(
    vm.metrics.map((m) => m.key),
    ['views', 'likes', 'comments', 'shares', 'saves', 'engagement'],
  );
  assert.equal(vm.metrics[0].value, '25,900', 'views full-number formatted');
  assert.equal(vm.metrics[3].value, '210', 'shares present');
  assert.equal(vm.metrics[4].value, '312', 'saves present');
  assert.equal(vm.metrics[5].value, '14.2%', 'engagement rate as a percentage');
  assert.equal(vm.chart.hasData, true, 'chart has data with ≥2 captures');
  assert.equal(vm.chart.series.length, 2, 'views + likes series');
  // FIX-WAVE (c): these are TWO LANES' OWN left axes, not one plot's left and
  // right scales — the dual-axis chart is gone (GROUND-TRUTH-DIGEST §2.12
  // "Banned: … every dual-axis chart"). See the dedicated Trace tests below.
  assert.ok(Number.isFinite(vm.chart.viewsMax), 'the Views lane has its own axis');
  assert.ok(Number.isFinite(vm.chart.likesMax), 'the Likes lane has its own axis');
  assert.equal(vm.commentCount, 3, 'comment count reflects the read');
});

test('post-detail adapter: uncaptured metrics are DROPPED, not shown as "—" (DESIGN-V2 §2)', async () => {
  const loadPostDetailVM = await loadAdapter();
  const resp = detailResponse();
  // Facebook-style capture: only likes exposed; everything else null.
  resp.post.latest = { likes: 100, comments: null, views: null, shares: null, saves: null, engagementRate: null };
  installApiStub(resp);
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  // §2 hide-unavailable: null metrics drop their tile entirely (never a bare "—"),
  // so only the captured metric (Likes) survives in the tray.
  assert.deepEqual(vm.metrics.map((m) => m.label), ['Likes'], 'only the captured metric remains');
  assert.equal(vm.metrics[0].value, '100', 'captured likes render full-number');
  assert.ok(!vm.metrics.some((m) => m.value === '—'), 'no fabricated em-dash tiles');
});

test('post-detail adapter: a real 0 is KEPT as a metric (0 ≠ missing)', async () => {
  const loadPostDetailVM = await loadAdapter();
  const resp = detailResponse();
  // 0 comments is a real, captured value — distinct from null (uncaptured). It
  // must keep its tile so honest zero data is not erased like missing data.
  resp.post.latest = { likes: 100, comments: 0, views: null, shares: null, saves: null, engagementRate: null };
  installApiStub(resp);
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.deepEqual(vm.metrics.map((m) => m.label), ['Likes', 'Comments'], '0-comments tile kept; null tiles dropped');
  const comments = vm.metrics.find((m) => m.label === 'Comments');
  assert.equal(comments.value, '0', 'real zero renders as 0, not dropped or em-dashed');
});

test('PDET-02: a genuine sub-1% engagement rate is NOT inflated 100x', async () => {
  const loadPostDetailVM = await loadAdapter();
  const resp = detailResponse();
  // The read model always emits a PERCENTAGE (post-detail-read-model.js derives
  // (likes+comments)*100/views). 0.3 here means "0.3%", not "a 0.3 fraction" —
  // the old `v <= 1 ? v * 100 : v` guard could not tell the difference and
  // silently rendered this as a fabricated "30.0%".
  resp.post.latest = { likes: 3, comments: 0, views: 1000, shares: null, saves: null, engagementRate: 0.3 };
  installApiStub(resp);
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  const eng = vm.metrics.find((m) => m.label === 'Engagement');
  assert.equal(eng.value, '0.3%', 'sub-1% engagement renders as-is, not 100x inflated to 30.0%');
});

test('PDET-02 / PX-indie-2: the Engagement tile is derived from the tiles beside it, so it cannot disagree with the list', async () => {
  // PARITY BY CONSTRUCTION, not by coincidence. This test used to inject an
  // arbitrary stored `engagement_rate` and assert the tile echoed it — which
  // is exactly how the same post came to read 4.4% in the library table and
  // 0.1% one click deeper on the QA `indie` dataset: the list DERIVES the rate
  // from likes/comments/views, the detail printed a stored column that had been
  // written on some other denominator, and nothing on either screen said which
  // was which.
  //
  // The tile now computes from the SAME three numbers it renders beside it, so
  // a reader can add up what the card shows and the two surfaces cannot drift.
  const postsAdapterMod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'adapter.js')
  );
  const loadPostDetailVM = await loadAdapter();
  const cases = [
    { likes: 112, comments: 6, views: 2688, expected: '4.4%' },   // the QA indie post
    { likes: 10, comments: 1, views: 1000, expected: '1.1%' },
    { likes: 3, comments: 0, views: 1000, expected: '0.3%' },     // sub-1% is not inflated
    { likes: 625, comments: 0, views: 1000, expected: '62.5%' },
  ];
  for (const c of cases) {
    const resp = detailResponse();
    // A deliberately WRONG stored rate: the derivation must win over it.
    resp.post.latest = { likes: c.likes, comments: c.comments, views: c.views, shares: null, saves: null, engagementRate: 99.9 };
    installApiStub(resp);
    const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
    const eng = vm.metrics.find((m) => m.label === 'Engagement');
    assert.equal(eng.value, c.expected, `${c.likes}+${c.comments} over ${c.views} views → ${c.expected}`);
  }

  // FALLBACK: a platform that withholds views (HARD-008) leaves no denominator
  // to derive from, so the captured rate is still rendered — as-is, at the same
  // one-decimal precision the list uses.
  const noViews = detailResponse();
  noViews.post.latest = { likes: 40, comments: 3, views: null, shares: null, saves: null, engagementRate: 4.7 };
  installApiStub(noViews);
  const vmNoViews = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  const engNoViews = vmNoViews.metrics.find((m) => m.label === 'Engagement');
  assert.equal(engNoViews.value, '4.7%', 'no views → the captured rate is the honest fallback');

  // Touch the import so it isn't flagged unused if the loop above is refactored.
  assert.ok(postsAdapterMod.loadPostsPageVM);
});

test('post-detail adapter: a single capture yields an honest empty chart', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse({ chart: { xLabels: ['2026-05-08T09:00:00Z'], series: [], hasData: false } }));
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.equal(vm.chart.hasData, false, 'no second capture → honest empty');
});

test('PDET-05: all-zero views with a real likes trend falls back to a likes-only chart', async () => {
  const loadPostDetailVM = await loadAdapter();
  // Instagram post the scraper never got impression data for (views stuck at
  // 0), but likes genuinely climbed — a real trend that must not be discarded
  // just because the views axis is dead.
  installApiStub(detailResponse({
    chart: {
      xLabels: ['2026-05-08T09:00:00Z', '2026-05-18T09:00:00Z'],
      series: [
        { key: 'views', points: [0, 0] },
        { key: 'likes', points: [277, 280] },
      ],
      hasData: true,
    },
  }));
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.equal(vm.chart.hasData, true, 'a real likes trend must not be discarded as chart-empty');
  assert.ok(vm.chart.viewsSuppressed, 'adapter flags the views axis as suppressed (no real views signal)');
  assert.ok(Number.isFinite(vm.chart.viewsMax) && vm.chart.viewsMax > 0, 'primary axis yMax is non-zero (promoted from likes)');
  assert.equal(vm.chart.series.length, 1, 'only the likes series is plotted');
  assert.equal(vm.chart.series[0].key, 'likes');
  assert.deepEqual(vm.chart.series[0].points, [277, 280], 'likes series rendered intact');
});

test('PDET-05: a real views trend is unaffected by the all-zero-views fallback', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse()); // default fixture has real, varying views
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.equal(vm.chart.hasData, true);
  assert.ok(!vm.chart.viewsSuppressed, 'views axis is NOT suppressed when views has real signal');
  assert.equal(vm.chart.series.length, 2, 'both views + likes series still plotted');
});

// 1.9 D Content Task 14: the read model now gates views points through
// measuredViews, so a post with no measured view reading sends NO views series
// at all (the all-null series is dropped), where it used to send [0, 0].
test('Task 14: no views series from the read model still gives the likes-only chart', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse({
    chart: {
      xLabels: ['2026-05-08T09:00:00Z', '2026-05-18T09:00:00Z'],
      series: [{ key: 'likes', points: [277, 280] }],
      hasData: true,
    },
  }));
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.equal(vm.chart.hasData, true);
  assert.ok(vm.chart.viewsSuppressed);
  assert.deepEqual(vm.chart.series.map((s) => s.key), ['likes']);
  assert.deepEqual(vm.chart.series[0].points, [277, 280]);
});

// A failed views read inside a measured run now arrives as null, not 0. The
// adapter keeps working and every measured point reaches the chart unchanged;
// 1.9 D Content Task 15: the adapter keeps that null as null (a gap), never 0.
test('Task 14: a null views point inside a measured run keeps the chart and its measured points', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse({
    chart: {
      xLabels: ['2026-05-08T09:00:00Z', '2026-05-11T09:00:00Z', '2026-05-14T09:00:00Z'],
      series: [
        { key: 'views', points: [1200, null, 1500] },
        { key: 'likes', points: [100, 140, 180] },
      ],
      hasData: true,
    },
  }));
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.equal(vm.chart.hasData, true);
  assert.ok(!vm.chart.viewsSuppressed);
  const views = vm.chart.series.find((s) => s.key === 'views').points;
  assert.deepEqual(views, [1200, null, 1500], 'the failed read stays a gap');
  assert.deepEqual(vm.chart.series.find((s) => s.key === 'likes').points, [100, 140, 180]);
});

// ── FIX-WAVE (c): THE TRACE geometry the adapter now derives ────────────────

test('post-detail adapter: x positions come from REAL elapsed time, never equal-width points', async () => {
  const loadPostDetailVM = await loadAdapter();
  // May 8 → 11 → 14 → 18: gaps of 3, 3 and 4 days over a 10-day window.
  installApiStub(detailResponse());
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.deepEqual(
    vm.chart.xFracs.map((f) => Math.round(f * 1000) / 1000),
    [0, 0.3, 0.6, 1],
    'fracs are the true elapsed-time positions (3/10, 6/10, 10/10)',
  );
  // The last gap is longer than the first two, so equal-width spacing (0, 1/3,
  // 2/3, 1) is exactly what this must NOT be.
  assert.notDeepEqual(vm.chart.xFracs, [0, 1 / 3, 2 / 3, 1]);
  assert.equal(vm.chart.windowStartMs, Date.parse('2026-05-08T09:00:00Z'));
  assert.equal(vm.chart.windowEndMs, Date.parse('2026-05-18T09:00:00Z'));
});

test('post-detail adapter: one capture entry per REAL captured_at — the rail can never synthesize ticks', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse());
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.equal(vm.chart.captures.length, 4, 'one entry per read-model captured_at');
  assert.deepEqual(vm.chart.captures.map((c) => c.state), ['observed', 'observed', 'observed', 'observed'],
    'every entry is an observation — no fabricated missed/pending ticks');
  assert.deepEqual(vm.chart.captureLabels, ['May 8', 'May 11', 'May 14', 'May 18']);
  assert.deepEqual(vm.chart.captures.map((c) => c.frac), vm.chart.xFracs,
    'the rail sits on exactly the same x as the points it explains');
});

test('post-detail adapter: movement facts are 4-part and built from real endpoints only', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse());
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.deepEqual(vm.chart.movement.views, {
    value: 25900, previous: 0, change: 25900, unit: 'views',
    interval: 'May 8 → May 18, 10 elapsed days', elapsedDays: 10, capturesActual: 4,
  });
  assert.deepEqual(vm.chart.movement.likes, {
    value: 3635, previous: 0, change: 3635, unit: 'likes',
    interval: 'May 8 → May 18, 10 elapsed days', elapsedDays: 10, capturesActual: 4,
  });
});

test('post-detail adapter: unparseable capture stamps drop the time axis honestly — no invented elapsed count', async () => {
  const loadPostDetailVM = await loadAdapter();
  const resp = detailResponse();
  resp.chart.xLabels = ['not-a-date', 'also-not', 'nope', 'still-no'];
  installApiStub(resp);
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.equal(vm.chart.xFracs, null, 'no fabricated time positions');
  assert.equal(vm.chart.windowStartMs, null);
  assert.equal(vm.chart.windowEndMs, null);
  // The interval names the two REAL endpoints and stops — no "N elapsed days"
  // guessed from the number of captures.
  assert.equal(vm.chart.movement.views.elapsedDays, null);
  assert.doesNotMatch(vm.chart.movement.views.interval, /elapsed/,
    'no elapsed-duration claim without parseable stamps');
  // Ticks still line up with the plot's own index positions — the same honesty
  // level the plot has, never a more precise-looking claim than the data.
  assert.deepEqual(vm.chart.captures.map((c) => c.frac), [0, 1 / 3, 2 / 3, 1]);
});

test('post-detail adapter: a sub-day window states elapsed HOURS, and same-day captures get distinct labels', async () => {
  const loadPostDetailVM = await loadAdapter();
  const resp = detailResponse();
  resp.chart.xLabels = [
    '2026-05-08T09:00:00Z', '2026-05-08T15:00:00Z',
    '2026-05-08T21:00:00Z', '2026-05-09T03:00:00Z',
  ];
  installApiStub(resp);
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.match(vm.chart.movement.views.interval, /18 elapsed hours/, 'hours, not a rounded-to-zero day count');
  assert.deepEqual(
    vm.chart.captureLabels,
    ['May 8, 09:00', 'May 8, 15:00', 'May 8, 21:00', 'May 9, 03:00'],
    'same-day captures are distinguishable',
  );
  assert.equal(new Set(vm.chart.captureLabels).size, 4, 'every capture label is unique');
});

test('post-detail adapter: comment sort transform (top = liked desc, newest = recency desc)', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse());
  const top = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.deepEqual(
    top.comments.map((c) => c.author),
    ['@lena_keys', '@marcus.b', '@jazzcat88'],
    'top = most-liked first',
  );

  installApiStub(detailResponse());
  const newest = await loadPostDetailVM('artist-1', 42, { sort: 'newest' });
  assert.deepEqual(
    newest.comments.map((c) => c.author),
    ['@jazzcat88', '@marcus.b', '@lena_keys'],
    'newest = most-recent first',
  );
  assert.equal(newest.sort, 'newest', 'adapter echoes the active sort onto the VM');
});

test('post-detail adapter: returns null on missing post / no account', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub({ post: null, chart: { hasData: false, series: [], xLabels: [] }, comments: [] });
  assert.equal(await loadPostDetailVM('artist-1', 999, {}), null, 'missing post → null');
  installApiStub(detailResponse());
  assert.equal(await loadPostDetailVM(null, 42, {}), null, 'no account → null (no IPC call)');
});

test('post-detail adapter: coerces DOM dataset numeric strings before IPC', async () => {
  const loadPostDetailVM = await loadAdapter();
  const captured = installApiStub(detailResponse());
  const vm = await loadPostDetailVM('artist-1', '42', { sort: 'top' });
  assert.ok(vm, 'numeric string loads');
  assert.deepEqual(captured.calls[0], { accountId: 'artist-1', postId: 42, opts: { commentSort: 'top' } });

  const bad = installApiStub(detailResponse());
  assert.equal(await loadPostDetailVM('artist-1', 'platform:abc', {}), null, 'non-numeric id is rejected before IPC');
  assert.equal(bad.calls.length, 0, 'invalid id does not hit IPC');
});

test('post-detail handlers: open-post sets currentPostId + route + reloads', async () => {
  const { actions } = await loadHandlers();
  let reloaded = false;
  const state = { _rerenderWithLoad: () => { reloaded = true; } };
  actions['open-post']({ dataset: { postId: '57' } }, state);
  assert.equal(state.currentPostId, 57, 'currentPostId normalized to a number');
  assert.equal(state.route, 'post-detail', 'routed to post-detail');
  assert.equal(state.postDetailSort, 'top', 'sort defaulted');
  assert.equal(reloaded, true, 'reload-render triggered');
});

test('post-detail handlers: calendar/posts open-post-detail alias normalizes the DOM id', async () => {
  const { actions } = await loadHandlers();
  let reloaded = false;
  const state = { _rerenderWithLoad: () => { reloaded = true; } };
  actions['open-post-detail']({ dataset: { postId: '42', postOrigin: 'calendar' } }, state);
  assert.equal(state.currentPostId, 42, 'calendar DOM id normalized');
  assert.equal(state.route, 'post-detail');
  assert.equal(reloaded, true);
});

test('post-detail handlers: open-post ignores a missing post id', async () => {
  const { actions } = await loadHandlers();
  const state = { route: 'posts', _rerenderWithLoad: () => { throw new Error('should not reload'); } };
  actions['open-post']({ dataset: {} }, state);
  assert.equal(state.route, 'posts', 'route unchanged with no post id');
  assert.equal(state.currentPostId, undefined, 'no currentPostId set');
});

test('post-detail handlers: post-detail-sort only acts on change + mutates the sort', async () => {
  const { actions } = await loadHandlers();
  let reloads = 0;
  const state = { postDetailSort: 'top', _rerenderWithLoad: () => { reloads += 1; } };

  // Non-change event is ignored (no caret/focus thrash).
  actions['post-detail-sort']({ value: 'newest' }, state, 'input');
  assert.equal(state.postDetailSort, 'top', 'input event ignored');
  assert.equal(reloads, 0);

  actions['post-detail-sort']({ value: 'newest' }, state, 'change');
  assert.equal(state.postDetailSort, 'newest', 'change updates the sort');
  assert.equal(reloads, 1, 'reload triggered on a real change');

  // Same value → no-op (no redundant reload).
  actions['post-detail-sort']({ value: 'newest' }, state, 'change');
  assert.equal(reloads, 1, 'no reload when the sort is unchanged');

  // Unknown value is rejected.
  actions['post-detail-sort']({ value: 'bogus' }, state, 'change');
  assert.equal(state.postDetailSort, 'newest', 'unknown sort rejected');
});

test('post-detail handlers: route loader nulls the VM with no artist / no post', async () => {
  const { load } = await loadHandlers();
  installApiStub(detailResponse());
  const noArtist = { activeArtistId: null, currentPostId: 42 };
  await load(noArtist);
  assert.equal(noArtist.postDetailPage, null, 'no artist → null VM');

  const noPost = { activeArtistId: 'artist-1', currentPostId: null };
  await load(noPost);
  assert.equal(noPost.postDetailPage, null, 'no post id → null VM');

  const ok = { activeArtistId: 'artist-1', currentPostId: 42, postDetailSort: 'top' };
  await load(ok);
  assert.ok(ok.postDetailPage, 'loads the VM when both are present');
  assert.equal(ok.postDetailPage.id, 42);
});

// --- Creative insights chip derivation (Q16) ---

test('post-detail adapter: passes creativeState: null → insights: [] (honest empty, no fabrication)', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse());
  // Explicitly skip creative fetch by passing creativeState: null.
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top', creativeState: null });
  assert.ok(vm, 'VM returned');
  assert.deepEqual(vm.insights, [], 'no chips when creativeState is null');
  assert.equal(vm.creativeState, null, 'creativeState is null on VM');
});

test('post-detail adapter: derives chips from a strong-hook high-energy creative analysis', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse());
  const creative = {
    analysis: {
      id: 'ca-1',
      payload: {
        hero: { hookStrength: 'strong', energy: 'high', ctaPresent: true },
        suggestedTags: { formatTags: ['vertical-short'] },
      },
    },
    activeJob: null,
    lastJob: null,
    visualAsset: null,
  };
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top', creativeState: creative });
  assert.ok(vm, 'VM returned');
  const labels = vm.insights.map((c) => c.label);
  assert.ok(labels.includes('Hook: Strong'), 'hook-strength chip present');
  assert.ok(labels.includes('Energy: High'), 'energy chip present');
  assert.ok(labels.includes('CTA detected'), 'CTA chip present');
  assert.ok(labels.includes('vertical-short'), 'format-tag chip present');
  // No fabricated chips for fields not in hero.
  assert.equal(vm.creativeState, creative, 'creativeState threaded onto VM');
});

test('post-detail adapter: omits chips for unknown/missing field values', async () => {
  const loadPostDetailVM = await loadAdapter();
  installApiStub(detailResponse());
  // hero.hookStrength = 'unknown' should not produce a chip.
  const creative = {
    analysis: {
      payload: {
        hero: { hookStrength: 'unknown', energy: null, ctaPresent: false },
        suggestedTags: { formatTags: [] },
      },
    },
    activeJob: null,
    lastJob: null,
    visualAsset: null,
  };
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top', creativeState: creative });
  assert.deepEqual(vm.insights, [], 'no chips for unknown/null field values');
});

test('post-detail adapter: IPC is NOT called for creative when window.api.creative is absent', async () => {
  const loadPostDetailVM = await loadAdapter();
  // installApiStub sets window.api without creative — the adapter must not throw.
  installApiStub(detailResponse());
  // creativeState is undefined → adapter will try _fetchCreativeState, but
  // window.api.creative is absent, so it returns null gracefully.
  const vm = await loadPostDetailVM('artist-1', 42, { sort: 'top' });
  assert.ok(vm, 'VM returned even when creative IPC is absent');
  assert.deepEqual(vm.insights, [], 'empty insights when creative IPC unavailable');
  assert.equal(vm.creativeState, null, 'creativeState null when IPC unavailable');
});

test('post-detail #4: open-post-detail records origin from data-post-origin', async () => {
  const { actions } = await loadHandlers();
  const stDash = { _rerenderWithLoad: () => {} };
  actions['open-post-detail']({ dataset: { postId: '42', postOrigin: 'dashboard' } }, stDash);
  assert.equal(stDash.currentPostId, 42);
  assert.deepEqual(stDash.postDetailOrigin, { route: 'dashboard', label: 'Dashboard' });
  const stCal = { _rerenderWithLoad: () => {} };
  actions['open-post']({ dataset: { postId: '7', postOrigin: 'calendar' } }, stCal);
  assert.deepEqual(stCal.postDetailOrigin, { route: 'calendar', label: 'Calendar' });
  const stDefault = { _rerenderWithLoad: () => {} };
  actions['open-post']({ dataset: { postId: '5' } }, stDefault);
  assert.deepEqual(stDefault.postDetailOrigin, { route: 'posts', label: 'Posts' }, 'absent origin -> posts');
  const stBogus = { _rerenderWithLoad: () => {} };
  actions['open-post']({ dataset: { postId: '5', postOrigin: 'nope' } }, stBogus);
  assert.deepEqual(stBogus.postDetailOrigin, { route: 'posts', label: 'Posts' }, 'unknown origin -> posts');
});

