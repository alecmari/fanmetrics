'use strict';

// tests/s9-audit-batch2-fixes.test.js — S9 AUDIT BATCH 2, the fix unit.
//
// One pin per finding the read-model audit raised against the Explore families,
// the Compare segment and the Audience segment. Each test states the FALSE
// NUMBER (or the false sentence) the old code printed, so a regression reads as
// the lie it is rather than as an arithmetic nit.
//
//   BLOCKER 1  trajectories — the median pooled captures from posts EXCLUDED
//              from the chart, so its own unit line ("median of N captures
//              across M posts") named a population that did not produce N.
//   BLOCKER 2  milestones  — `todayIso` was UTC, so "crossed" was decided on
//              the wrong calendar day either side of UTC.
//   BLOCKER 3  comment-intel — liked/replied share divided by ALL comments,
//              including ones whose like count was never captured. Pinned in
//              tests/comment-intel-read-model.test.js, beside its own suite.
//   4  lift          — a directional sentence over a printed ±0.
//   6  trajectories  — negative dayOffsets clamped onto day 0.
//   8  audience adptr— city movement keyed by bare name paired two cities.
//   9  audience      — the orientation census was workspace-wide under a
//                      persona, and silently empty when unread.
//   12 compare derive— the indexed-100 anchor depended on array order.
//   SEC compare view — a raw platform URL in an <img src> (CSP-blocked).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const esm = (rel) => import('file://' + path.resolve(ROOT, 'renderer', 'social', rel));
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ═══════════════════════════════════════════════════════════════════════════
// BLOCKER 1 + finding 6 · TRAJECTORIES
// ═══════════════════════════════════════════════════════════════════════════

/** `days: '7'`, the family default. */
const TRAJ_PARAMS = { trajectories: { days: '7' } };

function trajPost(postId, points, over) {
  return {
    postId,
    basePlatform: 'instagram',
    caption: 'Post ' + postId,
    series: points.map(([dayOffset, engagementRate]) => ({
      dayOffset,
      engagementRate,
      capturedAt: '2026-08-0' + Math.max(1, Math.min(9, dayOffset + 1)),
    })),
    ...(over || {}),
  };
}

function trajRaw(posts) {
  return {
    unread: false,
    totalEligiblePosts: posts.length,
    suppressedCohortCount: 0,
    posts,
  };
}

test('AB2-1 · the median pools captures from DRAWABLE posts only — a thin post never moves it', async () => {
  const { trajectoriesVM, trajectoriesAnswer } = await esm('screens/explore/families/trajectories.js');
  const raw = trajRaw([
    // Drawable: 3 captures inside the window, all 10%.
    trajPost(1, [[0, 10], [3, 10], [6, 10]]),
    // Thin: ONE capture inside the window, wildly higher. It is excluded from
    // the chart, so it must be excluded from the figure the chart illustrates.
    trajPost(2, [[1, 400]]),
  ]);
  const v = trajectoriesVM(raw, TRAJ_PARAMS);

  assert.equal(v.drawable.length, 1, 'one post can be drawn');
  assert.equal(v.thin, 1, 'and one is counted as too thin to draw');
  assert.equal(v.sampleCount, 3, 'the sample is the drawable post\'s three captures — not four');
  assert.equal(v.medianEngagement, 10,
    'the thin post\'s 400% never enters the median (it used to, pulling it to 10 across a '
    + 'sample of 4 that the unit line called "across 1 post")');

  const ans = trajectoriesAnswer(raw, TRAJ_PARAMS);
  assert.equal(ans.kind, 'value');
  assert.match(ans.unit, /median of 3 captures across 1 post\b/,
    'the unit line\'s two counts now describe the same population');
});

test('AB2-1 · every post thin → an unanswerable that names the thin count, not "no capture exists"', async () => {
  const { trajectoriesVM, trajectoriesAnswer } = await esm('screens/explore/families/trajectories.js');
  const raw = trajRaw([trajPost(1, [[0, 12]]), trajPost(2, [[2, 30]])]);
  const v = trajectoriesVM(raw, TRAJ_PARAMS);
  assert.equal(v.drawable.length, 0);
  assert.equal(v.thin, 2);
  assert.equal(v.medianEngagement, null, 'no drawable post → no median');

  const ans = trajectoriesAnswer(raw, TRAJ_PARAMS);
  assert.equal(ans.kind, 'unanswerable');
  assert.match(ans.why, /2 of them carry fewer than 2 captures/,
    'the reason counts the thin posts rather than claiming none has a capture at all — '
    + 'both of these posts DO carry one');
  assert.ok(!/none has a metric capture/.test(ans.why),
    'the old copy was false whenever a thin post carried a capture');
});

test('AB2-6 · a capture stamped BEFORE its own post is dropped, never clamped onto day 0', async () => {
  const { trajectoriesVM } = await esm('screens/explore/families/trajectories.js');
  const raw = trajRaw([trajPost(1, [[-4, 999], [0, 10], [2, 20]])]);
  const v = trajectoriesVM(raw, TRAJ_PARAMS);
  assert.equal(v.drawable.length, 1);
  assert.deepEqual(v.drawable[0].points.map((p) => p.dayOffset), [0, 2],
    'the day -4 point is not admitted (it used to sit on the axis at day 0, a moment the '
    + 'post did not exist)');
  assert.equal(v.sampleCount, 2);
  assert.equal(v.medianEngagement, 15, '(10 + 20) / 2 — the 999 is gone');
});

test('AB2-6 · a post reduced BELOW the floor by that drop is counted thin, not silently drawn', async () => {
  const { trajectoriesVM } = await esm('screens/explore/families/trajectories.js');
  const raw = trajRaw([trajPost(1, [[-2, 50], [1, 10]])]);
  const v = trajectoriesVM(raw, TRAJ_PARAMS);
  assert.equal(v.drawable.length, 0);
  assert.equal(v.thin, 1);
  assert.equal(v.sampleCount, 0, 'and its one surviving capture does not become a one-post median');
});

// ═══════════════════════════════════════════════════════════════════════════
// BLOCKER 2 · MILESTONES — the local calendar day
// ═══════════════════════════════════════════════════════════════════════════
//
// Both halves below are real defects, each in one hemisphere: west of UTC the
// evening case failed, east of UTC the morning case did. Together they are
// deterministic in EVERY timezone the app can run in, which is the point — the
// old `toISOString()` could only be right in one of them.

// 2026-09-24 optimize-16 (U17): the two AB2-2 tests are removed with
// screens/explore/families/milestones.js — the milestones family was CUT (it
// read hand-typed markers; Today's milestone-ladder detector computes real
// crossings). There is no longer an Explore milestones VM whose "today" could
// be computed in the wrong timezone.

// ═══════════════════════════════════════════════════════════════════════════
// 4 · LIFT — no directional sentence over a printed ±0
// ═══════════════════════════════════════════════════════════════════════════

test('AB2-4 · a sub-unit lift says "less than one stream" instead of claiming a direction over ±0', async () => {
  const lift = await esm('screens/explore/families/lift.js');
  const series = (startIso, n, value) => {
    const out = [];
    const t0 = Date.parse(startIso + 'T00:00:00Z');
    for (let i = 0; i < n; i += 1) out.push({ date: new Date(t0 + i * 86400000).toISOString().slice(0, 10), value });
    return out;
  };
  const post = series('2026-05-01', 14, 100);
  const impact = lift.normalizeImpact({
    anchorDate: '2026-05-01',
    preWindow: series('2026-04-17', 14, 100),
    postWindow: post,
    baseline: { method: 'pre-mean', projected: post.map((p) => ({ date: p.date, value: 100 })) },
    lift: 0.4,                     // rounds to 0 — but is NOT zero
    liftPct: 0.01,
    significance: { method: 'MAD', score: 9.5, significant: true },
    notComputable: null,
  });
  const raw = {
    unread: false,
    supported: true,
    releases: [{ id: 'r1', title: 'The Daydreamer', date: '2026-05-01', type: 'single' }],
    catalogSize: 1,
    capped: 0,
    noDate: 0,
    byRelease: { r1: { 14: impact, 28: impact } },
  };
  const ans = lift.liftAnswer(raw, { lift: { release: 'r1', win: '14' } });
  assert.equal(ans.kind, 'value');
  assert.equal(ans.val, 0, 'the figure still rounds — a third of a stream was never played');
  assert.match(ans.sentence, /differs from the pace before it by less than one stream/);
  assert.ok(!/more streams than|fewer streams than/.test(ans.sentence),
    'and it no longer claims a direction the printed ±0 contradicts');
  assert.match(ans.unit, /under one stream against the projected pace/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 · PITCHING — the truncated curator list is a counted exclusion
// ═══════════════════════════════════════════════════════════════════════════

test('AB2-5 · acceptances beyond the read\'s curator cap are counted, never distributed into the shares', async () => {
  const p = await esm('screens/explore/families/pitching.js');
  const params = { pitching: { view: 'concentration' } };
  // The funnel says 30 acceptances; the (capped) curator list accounts for 20.
  const raw = {
    unread: false,
    funnel: { submitted: 60, accepted: 30, rejected: 10, acceptRatePct: 75 },
    costs: null,
    curators: [
      { name: 'Curator A', accepted: 12 },
      { name: 'Curator B', accepted: 8 },
    ],
  };
  const v = p.pitchingVM(raw, params);
  assert.equal(v.concentration.totalAccepted, 20, 'the curator rows that arrived');
  assert.equal(v.concentration.uncountedAccepted, 10, 'and the remainder the cap withheld');

  const ans = p.pitchingAnswer(raw, params);
  assert.match(ans.sentence, /of the accepted placements this read names/,
    'the sentence stops calling a share of 20 a share of all accepted placements');
  assert.match(ans.unit, /of 20 across 2 named curators/);
  assert.match(ans.prov, /10 acceptances sit with curators beyond the read’s own list cap/);

  const html = p.renderPitchingBody({ families: { pitching: raw } }, { exploreParams: params });
  assert.match(html, /10 accepted placements are not in this breakdown/,
    'and the canvas carries the exclusion as a counted line');
});

test('AB2-5 · a complete curator list states no exclusion at all', async () => {
  const p = await esm('screens/explore/families/pitching.js');
  const params = { pitching: { view: 'concentration' } };
  const raw = {
    unread: false,
    funnel: { submitted: 60, accepted: 20, rejected: 10, acceptRatePct: 66.7 },
    costs: null,
    curators: [{ name: 'Curator A', accepted: 12 }, { name: 'Curator B', accepted: 8 }],
  };
  const v = p.pitchingVM(raw, params);
  assert.equal(v.concentration.uncountedAccepted, 0);
  const html = p.renderPitchingBody({ families: { pitching: raw } }, { exploreParams: params });
  assert.ok(!/not in this breakdown/.test(html), 'no exclusion is invented when there is none');
});

// ═══════════════════════════════════════════════════════════════════════════
// 11 · SURGES — a non-finite growth is not printed as a number
// ═══════════════════════════════════════════════════════════════════════════

test('AB2-11 · a non-finite growthPct drops the magnitude clause instead of printing "up NaN%"', async () => {
  const s = await esm('screens/explore/families/surges.js');
  const params = { surges: { scope: 'all' } };
  const raw = {
    unread: false,
    items: [{
      kind: 'post', id: 'p1', title: 'Blue hour', metric: 'views',
      prev: 0, curr: 500, growthPct: Infinity, capturedAt: '2026-08-20', score: 9,
    }],
    total: 1,
  };
  const ans = s.surgesAnswer(raw, params);
  assert.equal(ans.kind, 'value');
  assert.ok(!/NaN|Infinity|up \d/.test(ans.sentence),
    'the headline states which item surged without fabricating a percentage for it');
  assert.equal(ans.val, null, 'and the register drops the figure line rather than formatting a non-number');
});

// ═══════════════════════════════════════════════════════════════════════════
// 12 · COMPARE — the indexed-100 anchor is order-independent
// ═══════════════════════════════════════════════════════════════════════════

test('AB2-12 · indexed-100 anchors on the EARLIEST eligible day, whatever order the points arrive in', async () => {
  const d = await esm('screens/explore/compare/derive.js');
  const row = {
    id: '11', postId: 11, caption: 'Blue hour', platformKey: 'tiktok', basePlatform: 'tiktok',
    date: '2026-08-01', views: 200, hasMetrics: true,
  };
  // Day 5 FIRST, day 2 second — the read is not required to sort, and the old
  // `find` took whichever landed first in the array.
  const payload = {
    postSeries: {
      byPostId: {
        11: {
          series: [
            { dayOffset: 5, views: 200, likes: 20, comments: 2, engagementRate: 2, shares: 1, saves: 1 },
            { dayOffset: 2, views: 100, likes: 10, comments: 1, engagementRate: 1, shares: 1, saves: 1 },
          ],
        },
      },
    },
  };
  const cmp = { ...d.defaultCompareState(), norm: 'indexed' };
  const [panel] = d.postPanels(payload, cmp, [row]);
  assert.equal(panel.kind, 'series', 'a day-2 capture is inside the day-0 band, so it is not refused');
  const byDay = Object.fromEntries(panel.points.map((p) => [p.x, p.v]));
  assert.equal(byDay[2], 100, 'the earliest eligible capture IS the 100');
  assert.equal(byDay[5], 200, 'and the later one is 200 — not the 50 the reversed anchor produced');
});

test('AB2-12 · the refusal names the true earliest day, not whichever point sorted first', async () => {
  const d = await esm('screens/explore/compare/derive.js');
  const row = {
    id: '11', postId: 11, caption: 'Blue hour', platformKey: 'tiktok', basePlatform: 'tiktok',
    date: '2026-08-01', views: 200, hasMetrics: true,
  };
  const payload = {
    postSeries: {
      byPostId: {
        11: {
          series: [
            { dayOffset: 40, views: 200, likes: 20, comments: 2, engagementRate: 2, shares: 1, saves: 1 },
            { dayOffset: 12, views: 100, likes: 10, comments: 1, engagementRate: 1, shares: 1, saves: 1 },
          ],
        },
      },
    },
  };
  const cmp = { ...d.defaultCompareState(), norm: 'indexed' };
  const [panel] = d.postPanels(payload, cmp, [row]);
  assert.equal(panel.kind, 'refused');
  assert.match(panel.reason, /earliest capture here is day 12/,
    'day 12 is the earliest capture; the unsorted array made it say day 40');
});

test('AB2-7 · the follower join lives in derive.js, and an unmeasured follower count is null, never 0', async () => {
  const d = await esm('screens/explore/compare/derive.js');
  assert.equal(typeof d.attachFollowers, 'function', 'the join is an exported derivation');
  const rows = [{ id: '1', platformKey: 'tiktok' }, { id: '2', platformKey: 'instagram' }];
  const out = d.attachFollowers(rows, {
    followers: { byPlatformKey: { tiktok: { followers: 1200, source: 'exact' } } },
  });
  assert.equal(out[0].followers, 1200);
  assert.equal(out[0].followersSource, 'exact');
  assert.equal(out[1].followers, null, 'no entry is NOT a follower count of zero');
  assert.equal(out[1].followersSource, null);
  // And the view no longer reconciles payload keys itself.
  const view = readSrc('renderer/social/screens/explore/compare/view.js');
  assert.ok(!/followers\s*&&\s*payload\.followers\.byPlatformKey/.test(view));
  assert.match(view, /attachFollowers\(/, 'it calls the derivation instead');
});

// ═══════════════════════════════════════════════════════════════════════════
// SEC · COMPARE — no raw platform URL in an <img src>
// ═══════════════════════════════════════════════════════════════════════════

test('AB2-SEC · the compare views never emit a raw platform URL as an img src', () => {
  for (const rel of [
    'renderer/social/screens/explore/compare/view.js',
    'renderer/social/screens/explore/compare/derive.js',
  ]) {
    const src = readSrc(rel);
    // The only `src="` an artifact of this screen writes must be a value that
    // came back from `resolveArtworkUrl` (mediaCache) and passed the scheme
    // gate — never `row.cover`/`row.artworkUrl` straight from the read.
    assert.ok(!/src="'\s*\+\s*escapeHtml\(String\(row\.(cover|artworkUrl)/.test(src),
      rel + ' interpolates a raw cover URL into an img src');
  }
  const view = readSrc('renderer/social/screens/explore/compare/view.js');
  assert.match(view, /resolveArtworkUrl\(/, 'covers resolve through the media proxy cache');
  assert.match(view, /SAFE_IMG_SCHEME/, 'and the resolved value is scheme-gated before it reaches an attribute');
});

test('AB2-SEC · a warmed cover renders, an unwarmed one renders the typed placeholder', async () => {
  const view = await esm('screens/explore/compare/view.js');
  await esm('screens/explore/compare/derive.js');
  const universe = {
    ok: true,
    posts: [
      { id: 0, postId: 11, d: '2026-08-01', pk: 'tiktok', bp: 'tiktok', handle: '@mc3', caption: 'Warm', cover: 'https://ex/warm.jpg', views: 900, likes: 40, comments: 3, shares: 1, saves: 1, hasMetrics: true },
      { id: 1, postId: 12, d: '2026-08-02', pk: 'tiktok', bp: 'tiktok', handle: '@mc3', caption: 'Cold', cover: 'https://ex/cold.jpg', views: 400, likes: 20, comments: 1, shares: 1, saves: 1, hasMetrics: true },
    ],
    personaOf: {},
    windows: [{ id: 'life', label: 'All', from: null }],
    anchor: '2026-08-02',
  };
  const d = await esm('screens/explore/compare/derive.js');
  // S9 final-QA P1-2: the picker (where these thumbnails live) is now a ROUTE
  // OVERLAY rather than part of the segment body — a body renders inside
  // `.route-workbench__content` (`position:relative; z-index:1`), the stacking
  // context that made the picker's ✕ resolve to the account-menu button. Both
  // halves render on the same pass from the same ctx, so this composes them as
  // app.js does; every assertion below is unchanged.
  const ctx = {
    exploreSeg: 'compare',
    exploreCmp: { ...d.defaultCompareState(), pickerOpen: true },
    exploreCompare: { postUniverse: universe },
    mediaCache: { 'https://ex/warm.jpg': 'data:image/png;base64,AAAA' },
  };
  const html = view.renderCompareSegment({}, ctx) + view.renderCompareOverlay({}, ctx);
  assert.match(html, /<img class="xc-thumb" src="data:image\/png;base64,AAAA"/,
    'the warmed cover renders from the proxy-resolved data URL');
  assert.ok(!html.includes('https://ex/cold.jpg'),
    'the unwarmed one never reaches the DOM as a hotlink');
  // OWNER RULING 10.6c.4 (2026-08-27) — the placeholder is TYPED IN THREE
  // STATES now, because an untyped one was the rest of the black-tile defect:
  // a plain `--bg-3` plate with no glyph and no word IS a black box on a dark
  // theme. "On record but not resolved yet" is IN FLIGHT and says so; it is a
  // different fact from "no cover was ever stored", which is what `--none`
  // means and what this fixture's third post gets.
  assert.match(html, /class="xc-thumb xc-thumb--loading"/,
    'it renders the in-flight plate instead of a broken tile');
  const noCover = { ...ctx, exploreCompare: { postUniverse: { ...universe, posts: [
    { ...universe.posts[0], cover: null },
  ] } } };
  const html2 = view.renderCompareSegment({}, noCover) + view.renderCompareOverlay({}, noCover);
  assert.match(html2, /class="xc-thumb xc-thumb--none" role="img" aria-label="No cover image is stored/,
    'and a post with no cover on record gets the marked never-stored plate, with its reason');
});

// ═══════════════════════════════════════════════════════════════════════════
// 8 · AUDIENCE ADAPTER — a city is a name AND a region
// ═══════════════════════════════════════════════════════════════════════════

test('AB2-8 · two same-named cities in different regions are two places, not one movement', async () => {
  const a = await esm('adapters/explore-audience-adapter.js');
  const or = { name: 'Portland', region: 'Oregon', code: 'US' };
  const me = { name: 'Portland', region: 'Maine', code: 'US' };
  assert.notEqual(a.geoMovementKey(or, 'city'), a.geoMovementKey(me, 'city'),
    'a bare-name key paired them and printed the difference between two cities as one city moving');
  assert.equal(a.geoMovementKey(or, 'city'), a.geoMovementKey({ name: ' portland ', region: 'OREGON' }, 'city'),
    'the same place still keys the same, trimmed and case-folded');
  // A row with no region keys the old way rather than inventing one.
  assert.equal(a.geoMovementKey({ name: 'Oslo', region: null }, 'city'), 'oslo');
  // Countries are untouched: ISO first, name as the fallback.
  assert.equal(a.geoMovementKey({ code: 'US', name: 'United States' }, 'country'), 'us');
});

// ═══════════════════════════════════════════════════════════════════════════
// 9 · AUDIENCE — the orientation census is persona-scoped and typed when unread
// ═══════════════════════════════════════════════════════════════════════════

async function loadAudienceSegment() {
  const view = await esm('screens/explore/view.js');
  await esm('screens/explore/audience.js');
  return view;
}

function audFixture(over) {
  return {
    unread: false,
    historyUnread: false,
    accounts: [
      {
        platformKey: 'instagram', basePlatform: 'instagram', label: 'Instagram',
        username: 'eliasthorne', who: '@eliasthorne', kind: 'followers', persona: 'Elias Thorne III',
        series: [{ date: '2026-08-01', value: 5000 }],
        latest: { date: '2026-08-01', value: 5000 }, delta90: null,
      },
      {
        platformKey: 'tiktok', basePlatform: 'tiktok', label: 'TikTok',
        username: 'synthman', who: '@synthman', kind: 'followers', persona: 'Mr. Synth Man',
        series: [{ date: '2026-08-01', value: 800 }],
        latest: { date: '2026-08-01', value: 800 }, delta90: null,
      },
    ],
    personaMap: {},
    demographics: [],
    geo: [],
    superListeners: { unread: true },
    twitch: { unread: true },
    sourceMix: { unread: false, platforms: [] },
    comments: {
      unread: false, volume: [], topComments: [], repeatCommenters: [],
      replyStats: null, totals: { comments: 0, postsWithComments: 0 },
    },
    tiers: {
      unread: false,
      byPlatformKey: {
        instagram: { source: 'rounded', graphError: false, capturedAt: '2026-08-01' },
        tiktok: { source: 'exact', graphError: false, capturedAt: '2026-08-01' },
        // A THIRD account that belongs to the OTHER persona and has no
        // captured follower series at all.
        facebook: { source: 'manual', graphError: false, capturedAt: '2026-07-30' },
      },
    },
    ...(over || {}),
  };
}

function renderAud(view, aud, ctx) {
  return view.renderExploreView({ audience: aud }, { exploreSeg: 'audience', ...(ctx || {}) });
}

/** The orientation section's own markup, so a name elsewhere on the page cannot fake a pass. */
function orientBlock(html) {
  const at = html.indexOf('id="xa-orient-h"');
  assert.ok(at > 0, 'the orientation section rendered');
  const end = html.indexOf('id="xa-growth-h"', at);
  return html.slice(at, end > 0 ? end : html.length);
}

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the orientation door's account census (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js. The orientation total now names every member and every account with no reading, per name group.
//   was: test('AB2-9 · under a persona, the "not counted" census lists only that persona\')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the orientation door's account census (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js. The orientation total now names every member and every account with no reading, per name group.
//   was: test('AB2-9 · an UNREAD account census says so — it never renders as zero exclusions')

// ═══════════════════════════════════════════════════════════════════════════
// 13 · AUDIENCE — the source mix's other unpaired side
// ═══════════════════════════════════════════════════════════════════════════

test('AB2-13 · a source measured last window and absent this one is listed, never a fall to 0%', async () => {
  const view = await loadAudienceSegment();
  const html = renderAud(view, audFixture({
    sourceMix: {
      unread: false,
      platforms: [{
        platformKey: 'amazonmusic',
        sourceOrigin: 'extension',
        windows: [
          { capturedAt: '2026-06-01', sourceOrigin: 'extension', segments: [{ source: 'search', pct: 60 }, { source: 'radio', pct: 40 }] },
          { capturedAt: '2026-08-01', sourceOrigin: 'extension', segments: [{ source: 'search', pct: 100 }] },
        ],
        change: [{ source: 'search', pct: 100, deltaPts: 40 }],
        gone: [{ source: 'radio', priorPct: 40 }],
        fromDate: '2026-06-01',
        toDate: '2026-08-01',
      }],
    },
  // release-18: How they arrive is its own detail page now; the How they arrive key reads "not in the
  // latest capture (was 40%)" — shares print as the service gave them.
  }), { audienceSection: 'arrive' });
  assert.match(html, /not in the latest capture \(was 40\.0%\)/ /* 2026-09-25 optimize-16 w2a1i: shares print through fmtPct */,
    'the vanished source is named with its prior share');
  assert.ok(!/radio[\s\S]{0,120}-40 pts/.test(html),
    'and never differenced against an implied zero');
});
