// tests/report-r1-sections.test.js — UNIT R1, the Report composer's depth
// wave batch 1: renders for four NEW block kinds
// (geo-movement / comment-depth / pitch-lifecycle / source-mix-shift).
//
// SCOPE. The section CATALOG ROW and the `serialize(entry, ctx)` function that
// would emit these kinds are BACKEND artifacts (electron/v2/report/catalog.js
// + sections/*.js — catalog.js's own header explains why main, not the
// renderer, owns that vocabulary). This unit is renderer-scoped
// (renderer/social/screens/explore/report/**), so what is pinned here is the
// HALF this repo's renderer-view-builder owns: once a serializer emits one of
// these `kind`s, `renderBlock` must draw it correctly, honestly, and safely.
//
// Fixtures are shaped EXACTLY to the data contracts documented at each
// renderer function in blocks.js, which were in turn verified against the
// real read models (not guessed):
//   - geo-movement    ← audience-read-model.js's loadAudienceGeo(includeWindows)
//                         + the differencing explore-audience-adapter.js's
//                         buildGeoMovement() already performs
//   - comment-depth   ← comment-intel-read-model.js's loadCommentIntel's
//                         depthByPlatform (opts.depth === true), field names
//                         verified verbatim against the read model source
//   - pitch-lifecycle ← timeline-read-model.js's loadTimeline lanes.pitching
//                         event kinds, Monday-bucketed (no bucketed read
//                         exists — E-9 forbids inventing a new collector, so
//                         the bucketing is documented as backend-gap work)
//   - source-mix-shift ← sources-read-model.js's loadSources(includeWindows)
//                         + the window diff explore-audience-adapter.js's
//                         loadSourceMix() already performs

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => pathToFileURL(path.join(ROOT, 'renderer/social', rel)).href;

const loadBlocks = () => import(rendererUrl('screens/explore/report/blocks.js'));
const loadDerive = () => import(rendererUrl('screens/explore/report/derive.js'));

const XSS = '<img src=x onerror="alert(1)">';

// Same proof as tests/s9-u10-report-composer.test.js's assertNoLiveMarkup:
// escaped output legitimately still contains the substring "onerror=" (as
// inert text), so the correct assertion is "no tag materialized" + "the raw
// payload never appears verbatim", never a substring match on the payload's
// pieces.
function assertNoLiveMarkup(html) {
  assert.ok(!/<img\b/i.test(html), 'the injected <img> tag never materializes');
  assert.ok(!/<(?:script|iframe|object|embed)\b/i.test(html), 'no executable tag is produced');
  assert.ok(!html.includes(XSS), 'the raw payload never appears unescaped');
}

function block(kind, data) {
  return { kind, title: 'Test block', data };
}

// ── geo-movement ─────────────────────────────────────────────────────────────

test('geo-movement: renders a ranked movers table across scopes/platforms', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('geo-movement', {
    scopes: [
      {
        scope: 'country', label: 'Country',
        platforms: [
          {
            platformKey: 'spotify', label: 'Spotify', available: true, reason: null,
            fromDate: '2026-07-01', toDate: '2026-08-01', gapDays: 31,
            movers: [
              { code: 'US', name: 'United States', region: null, activePct: 0.4, value: 1200, prior: 900, delta: 300 },
              { code: 'GB', name: 'United Kingdom', region: null, activePct: 0.2, value: 150, prior: 200, delta: -50 },
            ],
            unpaired: [{ code: 'DE', name: 'Germany', value: 40, side: 'new' }],
          },
        ],
      },
    ],
  }));
  assert.match(html, /United States/);
  assert.match(html, /1,200/);
  // Ranked by |delta| desc: US (300) prints before GB (-50).
  assert.ok(html.indexOf('United States') < html.indexOf('United Kingdom'));
  assert.match(html, /Germany/); // the unpaired "new" place is stated, not dropped
  // W7: gapDays prints as a per-platform note (the adapter treats it as
  // load-bearing on-screen, not cosmetic).
  assert.match(html, /Spotify: 31 days between the two compared captures\./);
  assertNoLiveMarkup(html);
});

// W7: country and city movement for the SAME platform are differenced over
// the identical window[0]/[1] capture pair, so the same platform's gapDays
// must print exactly ONCE across both scopes, never duplicated per scope.
test('W7: geo-movement prints one gapDays note per PLATFORM, not once per scope', async () => {
  const { renderBlock } = await loadBlocks();
  const spotifyPlatform = (scope) => ({
    platformKey: 'spotify', label: 'Spotify', available: true, reason: null,
    fromDate: '2026-07-01', toDate: '2026-08-01', gapDays: 31,
    movers: [{ code: scope === 'country' ? 'US' : null, name: scope === 'country' ? 'United States' : 'Portland', region: scope === 'city' ? 'Oregon' : null, activePct: 0.4, value: 100, prior: 90, delta: 10 }],
    unpaired: [],
  });
  const html = renderBlock(block('geo-movement', {
    scopes: [
      { scope: 'country', label: 'Country', platforms: [spotifyPlatform('country')] },
      { scope: 'city', label: 'City', platforms: [spotifyPlatform('city')] },
    ],
  }));
  const matches = html.match(/31 days between the two compared captures/g) || [];
  assert.strictEqual(matches.length, 1, 'the same platform\'s gapDays must not print once per scope');
  assertNoLiveMarkup(html);
});

test('geo-movement: an unavailable platform states its reason, never a blank', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('geo-movement', {
    scopes: [{
      scope: 'city', label: 'City',
      platforms: [{
        platformKey: 'applemusic', label: 'Apple Music', available: false,
        reason: 'Only one capture is stored for this platform — there is nothing earlier to compare it against.',
        fromDate: null, toDate: null, movers: [], unpaired: [],
      }],
    }],
  }));
  assert.match(html, /nothing earlier to compare/);
  assertNoLiveMarkup(html);
});

test('geo-movement: fully empty input states absence, never a zero-row table', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('geo-movement', { scopes: [] }));
  assert.match(html, /no movement can be shown/);
  assert.ok(!/<table/.test(html));
});

test('geo-movement: escapes a hostile place/service name', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('geo-movement', {
    scopes: [{
      scope: 'country', label: 'Country',
      platforms: [{
        platformKey: 'spotify', label: XSS, available: true, reason: null,
        fromDate: '2026-07-01', toDate: '2026-08-01',
        movers: [{ code: 'US', name: XSS, region: null, activePct: null, value: 10, prior: 5, delta: 5 }],
        unpaired: [],
      }],
    }],
  }));
  assertNoLiveMarkup(html);
});

// ── comment-depth ────────────────────────────────────────────────────────────

test('comment-depth: renders weeks with liked/replied share as unsigned percentages', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('comment-depth', {
    platforms: [{
      platform: 'instagram', label: 'Instagram', dateBasis: 'posted',
      weeks: [
        { weekStart: '2026-07-06', comments: 40, withLikes: 10, likesMeasured: 40, likedShare: 0.25, withReplies: 2, repliesMeasured: 40, repliedShare: 0.05 },
      ],
    }],
  }));
  assert.match(html, /25%/);
  assert.match(html, /5%/);
  // sharePct is UNSIGNED — never a leading '+' the way pct() would print.
  assert.ok(!/\+25%/.test(html));
  assertNoLiveMarkup(html);
});

test('comment-depth: a never-measured share prints a dash, not 0%', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('comment-depth', {
    platforms: [{
      platform: 'facebook', label: 'Facebook', dateBasis: 'captured-fallback',
      weeks: [
        { weekStart: '2026-07-06', comments: 12, withLikes: 0, likesMeasured: 0, likedShare: null, withReplies: 0, repliesMeasured: 0, repliedShare: null },
      ],
    }],
  }));
  assert.match(html, /rpt-dash/);
  assert.ok(!/\b0%/.test(html), 'a null share must never print as 0%');
  assert.match(html, /capture-based/); // dateBasis note is surfaced
  assertNoLiveMarkup(html);
});

test('comment-depth: no comments in window states absence', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('comment-depth', { platforms: [] }));
  assert.match(html, /No comments were captured/);
});

test('comment-depth: escapes a hostile comment-derived label', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('comment-depth', {
    platforms: [{ platform: 'tiktok', label: XSS, dateBasis: 'posted', weeks: [
      { weekStart: '2026-07-06', comments: 3, likedShare: 1, repliedShare: 0 },
    ] }],
  }));
  assertNoLiveMarkup(html);
});

// ── pitch-lifecycle ──────────────────────────────────────────────────────────

test('pitch-lifecycle: renders a week-bucketed funnel, oldest first', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('pitch-lifecycle', {
    weeks: [
      { weekStart: '2026-07-13', submitted: 5, accepted: 1, rejected: 2, other: 0 },
      { weekStart: '2026-07-06', submitted: 8, accepted: 3, rejected: 1, other: 1 },
    ],
  }));
  assert.ok(html.indexOf('2026-07-06') < html.indexOf('2026-07-13'), 'weeks print oldest-first');
  assert.match(html, />8</);
  assertNoLiveMarkup(html);
});

test('pitch-lifecycle: a real zero (0 accepted) prints 0, not a dash', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('pitch-lifecycle', {
    weeks: [{ weekStart: '2026-07-06', submitted: 4, accepted: 0, rejected: 0, other: 0 }],
  }));
  // A measured zero must render as the digit, not the absence dash.
  const rows = html.match(/<tr>.*?<\/tr>/gs) || [];
  const bodyRow = rows.find((r) => r.includes('2026-07-06'));
  assert.ok(bodyRow, 'the week row is present');
  assert.ok(!/rpt-dash/.test(bodyRow), 'measured zeros are not dashes');
});

test('pitch-lifecycle: no pitching activity states absence', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('pitch-lifecycle', { weeks: [] }));
  assert.match(html, /No pitching activity/);
  assert.ok(!/<table/.test(html));
});

// ── source-mix-shift ─────────────────────────────────────────────────────────

test('source-mix-shift: renders per-source share and signed point change', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('source-mix-shift', {
    platforms: [{
      platformKey: 'spotify', label: 'Spotify', fromDate: '2026-07-01', toDate: '2026-08-01',
      change: [
        { source: 'playlist', pct: 42.5, deltaPts: 3.1 },
        { source: 'search', pct: 12, deltaPts: null }, // not in the prior window
      ],
      gone: [{ source: 'radio', priorPct: 8 }],
    }],
  }));
  assert.match(html, /42\.5%/);
  assert.match(html, /\+3\.1%/);
  assert.match(html, /No longer in the latest breakdown/);
  assert.match(html, /radio/);
  // deltaPts:null must be a dash, never a fabricated "+0%".
  assertNoLiveMarkup(html);
});

test('source-mix-shift: a null deltaPts (source new to the mix) is a dash', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('source-mix-shift', {
    platforms: [{ platformKey: 'applemusic', label: 'Apple Music', change: [
      { source: 'algorithmic', pct: 30, deltaPts: null },
    ], gone: [] }],
  }));
  const rows = html.match(/<tr>.*?<\/tr>/gs) || [];
  const row = rows.find((r) => r.includes('algorithmic'));
  assert.ok(row, 'the source row is present');
  assert.match(row, /rpt-dash/);
});

test('source-mix-shift: no capture stored for two windows states absence', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('source-mix-shift', { platforms: [] }));
  assert.match(html, /No source-mix capture is stored/);
});

test('source-mix-shift: escapes a hostile source/service name', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('source-mix-shift', {
    platforms: [{ platformKey: 'x', label: XSS, change: [{ source: XSS, pct: 10, deltaPts: 1 }], gone: [{ source: XSS, priorPct: 2 }] }],
  }));
  assertNoLiveMarkup(html);
});

// ── sharePct helper ──────────────────────────────────────────────────────────

test('sharePct: unsigned percentage from a 0..1 fraction, dash on null/empty', async () => {
  const { sharePct } = await loadBlocks();
  assert.strictEqual(sharePct(0.256), '25.6%');
  assert.strictEqual(sharePct(0), '0%'); // a measured zero share IS a value
  assert.match(sharePct(null), /rpt-dash/);
  assert.match(sharePct(undefined), /rpt-dash/);
  assert.match(sharePct(''), /rpt-dash/);
  assert.ok(!sharePct(0.5).startsWith('+'), 'a share is never signed');
});

// ── blockRows (derive.js) — the paginator's weight table must know these kinds ──

test('blockRows: the four new kinds are counted, not defaulted to the atomic fallback', async () => {
  const { blockRows } = await loadDerive();
  const geoMovementRows = blockRows(block('geo-movement', {
    scopes: [{ scope: 'country', platforms: [{ available: true, movers: [{}, {}, {}] }] }],
  }));
  const commentDepthRows = blockRows(block('comment-depth', {
    platforms: [{ weeks: [{}, {}] }, { weeks: [{}] }],
  }));
  const pitchRows = blockRows(block('pitch-lifecycle', { weeks: [{}, {}, {}, {}] }));
  const sourceMixRows = blockRows(block('source-mix-shift', {
    platforms: [{ change: [{}, {}] }],
  }));
  // Each should scale with its row count (chrome + n*ROW_WEIGHT), not collapse
  // to the generic "sentence or two" default (which would be a fixed small
  // constant regardless of how many rows the block actually prints).
  const emptyDefault = blockRows(block('geo-movement', { scopes: [] }));
  assert.ok(geoMovementRows > emptyDefault, 'a 3-mover block weighs more than an empty one');
  assert.ok(commentDepthRows > blockRows(block('comment-depth', { platforms: [] })));
  assert.ok(pitchRows > blockRows(block('pitch-lifecycle', { weeks: [] })));
  assert.ok(sourceMixRows > blockRows(block('source-mix-shift', { platforms: [] })));
});

test('blockRows: an oversized table is capped at ROWS_PER_PAGE, matching factTable\'s own cap', async () => {
  const { blockRows } = await loadDerive();
  const manyWeeks = Array.from({ length: 60 }, (_, i) => ({ weekStart: String(i) }));
  const rows = blockRows(block('pitch-lifecycle', { weeks: manyWeeks }));
  // 24 rows (ROWS_PER_PAGE) * ROW_WEIGHT(1) + BLOCK_CHROME_ROWS(3) = 27, not 63.
  assert.strictEqual(rows, 27);
});

// ── RENDERERS/BLOCK_KINDS registration ──────────────────────────────────────

test('BLOCK_KINDS lists all four new kinds so an unknown-kind test elsewhere stays accurate', async () => {
  const { BLOCK_KINDS } = await loadBlocks();
  for (const k of ['geo-movement', 'comment-depth', 'pitch-lifecycle', 'source-mix-shift']) {
    assert.ok(BLOCK_KINDS.includes(k), `${k} is registered in BLOCK_KINDS`);
  }
});
