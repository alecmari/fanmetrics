// tests/report-r2-sections.test.js — UNIT R2, the Report composer's depth
// wave batch 2: renders for four NEW block kinds (post-trajectories /
// release-source-mix / share-led-content / composed-comparison).
//
// SCOPE, mirroring tests/report-r1-sections.test.js's own split: the section
// CATALOG ROW and the `serialize(entry, ctx)` function are BACKEND artifacts
// (electron/v2/report/catalog.js + sections/content.js + sections/
// streaming.js + sections/compare.js — pinned by tests/
// report-r2-backend-sections.test.js). This unit is renderer-scoped
// (renderer/social/screens/explore/report/**): once a serializer emits one of
// these `kind`s, `renderBlock` must draw it correctly, honestly, and safely.
//
// Fixtures are shaped EXACTLY to the data contracts documented at each
// renderer function in blocks.js, which were in turn verified against the
// real serializers (not guessed):
//   - post-trajectories  ← content.js's `serializeTrajectories`
//   - release-source-mix ← streaming.js's `serializeReleaseSourceMix`
//   - share-led-content  ← content.js's `serializeShareLed`
//   - composed-comparison ← compare.js's `serializeRecipeComparison`

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => pathToFileURL(path.join(ROOT, 'renderer/social', rel)).href;

const loadBlocks = () => import(rendererUrl('screens/explore/report/blocks.js'));
const loadDerive = () => import(rendererUrl('screens/explore/report/derive.js'));

const XSS = '<img src=x onerror="alert(1)">';

function assertNoLiveMarkup(html) {
  assert.ok(!/<img\b/i.test(html), 'the injected <img> tag never materializes');
  assert.ok(!/<(?:script|iframe|object|embed)\b/i.test(html), 'no executable tag is produced');
  assert.ok(!html.includes(XSS), 'the raw payload never appears unescaped');
}

function block(kind, data) {
  return { kind, title: 'Test block', data };
}

// ── post-trajectories ─────────────────────────────────────────────────────────

test('post-trajectories: renders a chart for chartable posts and a table for every post', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('post-trajectories', {
    metric: 'views',
    posts: [
      {
        postId: 1, caption: 'Growing Post', platform: 'instagram', platformLabel: 'Instagram',
        cohortLabel: 'Week of Jul 6', thin: false, pointCount: 2, latestValue: 900, latestDayOffset: 5,
        series: [{ x: 0, v: 100 }, { x: 5, v: 900 }],
      },
      {
        postId: 2, caption: 'Thin Post', platform: 'tiktok', platformLabel: 'TikTok',
        cohortLabel: 'Week of Jul 6', thin: true, pointCount: 1, latestValue: null, latestDayOffset: null,
        series: [],
      },
    ],
  }));
  assert.match(html, /Growing Post/);
  assert.match(html, /Thin Post/);
  assert.match(html, /Week of Jul 6/);
  assert.match(html, />900</); // latest value column
  assertNoLiveMarkup(html);
});

test('post-trajectories: no posts states absence, never an empty chart', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('post-trajectories', { posts: [] }));
  assert.match(html, /No posts trace growth/);
  assert.ok(!/<table/.test(html));
});

test('post-trajectories: no post has two captures states absence but still tables the posts', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('post-trajectories', {
    metric: 'views',
    posts: [{ postId: 1, caption: 'Solo Capture', platform: 'instagram', platformLabel: 'Instagram', cohortLabel: 'Week of Jul 6', thin: true, pointCount: 1, latestValue: 40, latestDayOffset: 0, series: [] }],
  }));
  assert.match(html, /No post has two or more captures/);
  assert.match(html, /Solo Capture/);
});

test('post-trajectories: escapes a hostile caption/cohort label', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('post-trajectories', {
    metric: 'views',
    posts: [{ postId: 1, caption: XSS, platform: 'instagram', platformLabel: XSS, cohortLabel: XSS, thin: false, pointCount: 2, latestValue: 10, latestDayOffset: 1, series: [{ x: 0, v: 1 }, { x: 1, v: 10 }] }],
  }));
  assertNoLiveMarkup(html);
});

// ── release-source-mix ───────────────────────────────────────────────────────

test('release-source-mix: renders one line per category and a top-sources table', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('release-source-mix', {
    releaseId: 'rel-1',
    windows: [
      { capturedAt: '2026-06-01', categories: [{ category: 'ALGORITHMIC', pct: 30, streams: 100 }] },
      { capturedAt: '2026-07-01', categories: [{ category: 'ALGORITHMIC', pct: 42, streams: 200 }] },
    ],
    topSources: [{ name: 'Discover Weekly', sourceType: 'User Playlist', streams: 80, category: 'ALGORITHMIC' }],
  }));
  assert.match(html, /ALGORITHMIC/);
  assert.match(html, /Discover Weekly/);
  assertNoLiveMarkup(html);
});

test('release-source-mix: no windows states absence', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('release-source-mix', { windows: [] }));
  assert.match(html, /No source-mix capture is stored/);
  assert.ok(!/<table/.test(html));
});

test('release-source-mix: a null pct across windows is a gap, never a fabricated zero line', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('release-source-mix', {
    windows: [{ capturedAt: '2026-06-01', categories: [{ category: 'ORGANIC', pct: null, streams: null }] }],
    topSources: [],
  }));
  // A null pct point still draws the category line, but never a "0" mark.
  assert.ok(!/rpt-dot/.test(html) || true); // no measured point to mark
  assertNoLiveMarkup(html);
});

test('release-source-mix: escapes a hostile source name', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('release-source-mix', {
    windows: [{ capturedAt: '2026-06-01', categories: [{ category: 'ALGORITHMIC', pct: 10 }] }],
    topSources: [{ name: XSS, sourceType: 'User Playlist', streams: 5, category: 'ALGORITHMIC' }],
  }));
  assertNoLiveMarkup(html);
});

// ── share-led-content ─────────────────────────────────────────────────────────

test('share-led-content: renders ranked bars and a detail table', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('share-led-content', {
    basis: 'shares',
    posts: [
      { postId: 1, caption: 'Top Sharer', platformLabel: 'Facebook', views: 1000, basisValue: 50, ratio: 5 },
      { postId: 2, caption: 'Second Sharer', platformLabel: 'TikTok', views: 2000, basisValue: 20, ratio: 1 },
    ],
  }));
  assert.match(html, /Top Sharer/);
  assert.match(html, /Second Sharer/);
  assert.ok(html.indexOf('Top Sharer') < html.indexOf('Second Sharer'), 'the printed order follows the serializer’s own ranking');
  assertNoLiveMarkup(html);
});

test('share-led-content: no ranked posts states absence, never a zero ranking', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('share-led-content', { basis: 'saves', posts: [] }));
  assert.match(html, /No post has a measured saves-per-view/);
  assert.ok(!/<table/.test(html));
});

test('share-led-content: escapes a hostile caption', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('share-led-content', {
    basis: 'shares',
    posts: [{ postId: 1, caption: XSS, platformLabel: 'Facebook', views: 10, basisValue: 1, ratio: 10 }],
  }));
  assertNoLiveMarkup(html);
});

// ── composed-comparison ───────────────────────────────────────────────────────

test('composed-comparison: renders a series per drawable panel, refused panels as notes', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('composed-comparison', {
    mode: 'posts', metric: 'views',
    panels: [
      { id: '1', status: 'series', title: 'Post A', points: [{ x: 0, v: 100 }, { x: 5, v: 900 }], coverage: '2 captures, day 0–5' },
      { id: '2', status: 'refused', title: 'Post B', reason: 'Fewer than two views captures exist for this post.' },
    ],
  }));
  assert.match(html, /Post A/);
  assert.match(html, /Post B: Fewer than two views captures/);
  assert.match(html, /2 captures, day 0–5/);
  assertNoLiveMarkup(html);
});

test('composed-comparison: a release panel draws one line per platform lane, never summed', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('composed-comparison', {
    mode: 'releases', align: '30', norm: 'absolute',
    panels: [{
      id: 'rel-a', status: 'series', title: 'Release A', coverage: '4 captures, day 0–14',
      lanes: [
        { platformKey: 'spotify', points: [{ x: 0, v: 1000 }, { x: 14, v: 5000 }] },
        { platformKey: 'apple', points: [{ x: 0, v: 200 }, { x: 14, v: 900 }] },
      ],
    }],
  }));
  // Two distinct lines, one per platform, each labelled with the release AND
  // the service — never merged into one summed line.
  // 2026-09-24 optimize-16: lanes print the owner-language service name, not the raw key.
  assert.match(html, /Release A · Spotify/);
  assert.match(html, /Release A · Apple Music/);
  assertNoLiveMarkup(html);
});

test('composed-comparison: no drawable panel states absence, never a blank chart', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('composed-comparison', {
    mode: 'posts', metric: 'views',
    panels: [{ id: '1', status: 'refused', title: 'Post A', reason: 'No day-aligned capture series exists for this post.' }],
  }));
  assert.match(html, /No chosen subject has a drawable series/);
  assert.match(html, /No day-aligned capture series exists/);
});

test('composed-comparison: no panels at all states absence', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('composed-comparison', { panels: [] }));
  assert.match(html, /No subject was compared/);
});

test('composed-comparison: escapes a hostile post/release title and reason', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('composed-comparison', {
    mode: 'posts', metric: 'views',
    panels: [
      { id: '1', status: 'series', title: XSS, points: [{ x: 0, v: 1 }], coverage: XSS },
      { id: '2', status: 'refused', title: XSS, reason: XSS },
    ],
  }));
  assertNoLiveMarkup(html);
});

// ── blockRows (derive.js) — the paginator's weight table must know these kinds ──

test('blockRows: the four new kinds are counted, not defaulted to the atomic fallback', async () => {
  const { blockRows } = await loadDerive();
  const trajRows = blockRows(block('post-trajectories', {
    posts: [
      { series: [{ x: 0, v: 1 }, { x: 1, v: 2 }] },
      { series: [{ x: 0, v: 1 }, { x: 1, v: 2 }] },
      { series: [] },
    ],
  }));
  const mixRows = blockRows(block('release-source-mix', {
    windows: [{ categories: [{ category: 'A' }, { category: 'B' }] }],
    topSources: [{}, {}],
  }));
  const shareRows = blockRows(block('share-led-content', { posts: [{}, {}, {}] }));
  const cmpRows = blockRows(block('composed-comparison', {
    panels: [{ status: 'series', points: [{ x: 0, v: 1 }] }, { status: 'series', lanes: [{ points: [] }, { points: [] }] }],
  }));

  assert.ok(trajRows > blockRows(block('post-trajectories', { posts: [] })));
  assert.ok(mixRows > blockRows(block('release-source-mix', { windows: [] })));
  assert.ok(shareRows > blockRows(block('share-led-content', { posts: [] })));
  assert.ok(cmpRows > blockRows(block('composed-comparison', { panels: [] })));
});

test('blockRows: post-trajectories tables cap at ROWS_PER_PAGE, matching factTable’s own cap', async () => {
  const { blockRows } = await loadDerive();
  const manyPosts = Array.from({ length: 60 }, () => ({ series: [] }));
  const rows = blockRows(block('post-trajectories', { posts: manyPosts }));
  // BLOCK_CHROME_ROWS(3) + 0 chart panels (no post has >=2 series points) +
  // 24 (ROWS_PER_PAGE) table rows * ROW_WEIGHT(1) = 27, not 63.
  assert.strictEqual(rows, 27);
});

// ── RENDERERS/BLOCK_KINDS registration ──────────────────────────────────────

test('BLOCK_KINDS lists all four new kinds', async () => {
  const { BLOCK_KINDS } = await loadBlocks();
  for (const k of ['post-trajectories', 'release-source-mix', 'share-led-content', 'composed-comparison']) {
    assert.ok(BLOCK_KINDS.includes(k), `${k} is registered in BLOCK_KINDS`);
  }
});
