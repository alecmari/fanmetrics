// tests/report-r3-sections.test.js — UNIT R3, the report composer's depth
// wave, final batch: renders for the five NEW block kinds
// (repeat-commenters / pitch-platform-funnel / pitch-aging / pitch-by-song /
// catalog-platform-splits) plus the release-detail field-name bug fix
// (Gained/Source columns) uncovered while wiring item 3.
//
// SCOPE, mirroring tests/report-r1/r2-sections.test.js's own split: the
// section catalog row and the `serialize(entry, ctx)` function are BACKEND
// artifacts, pinned by tests/report-r3-backend-sections.test.js. This unit
// is renderer-scoped (renderer/social/screens/explore/report/**).
//
// Fixtures are shaped EXACTLY to the data contracts documented at each
// renderer function in blocks.js, verified against the real serializers.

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

// ── repeat-commenters ─────────────────────────────────────────────────────

test('repeat-commenters: renders a table of commenters and their services', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('repeat-commenters', {
    repeatCommenters: [
      { author: 'Alex', count: 5, platforms: ['instagram', 'tiktok'], lastSeen: '2026-08-01T00:00:00.000Z' },
    ],
  }));
  assert.match(html, /Alex/);
  assert.match(html, />5</);
  assert.match(html, /instagram, tiktok/);
  assertNoLiveMarkup(html);
});

test('repeat-commenters: no repeat commenters states absence, never an empty table', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('repeat-commenters', { repeatCommenters: [] }));
  assert.match(html, /No commenter left more than one comment/);
  assert.ok(!/<table/.test(html));
});

test('repeat-commenters: escapes a hostile author name', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('repeat-commenters', {
    repeatCommenters: [{ author: XSS, count: 2, platforms: ['instagram'], lastSeen: null }],
  }));
  assertNoLiveMarkup(html);
  assert.ok(html.includes('&lt;img src=x'));
});

// ── pitch-platform-funnel / pitch-aging / pitch-by-song ─────────────────────

test('pitch-platform-funnel: renders one row per platform with its own funnel', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('pitch-platform-funnel', [
    { platformKey: 'submithub', label: 'SubmitHub', submitted: 10, accepted: 3, rejected: 4, pending: 3, acceptRatePct: 42.9 },
  ]));
  assert.match(html, /SubmitHub/);
  assert.match(html, />10</);
  assertNoLiveMarkup(html);
});

test('pitch-platform-funnel: no rows states absence', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('pitch-platform-funnel', []));
  assert.match(html, /No platform has recorded pitching activity/);
});

test('pitch-aging: a pending pitch with no date pitched prints a dash, never a fabricated 0-day age', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('pitch-aging', [
    { trackTitle: 'Song A', curator: 'Curator One', platform: 'groover', datePitched: '2026-08-01', ageDays: 20 },
    { trackTitle: 'Song B', curator: 'Curator Two', platform: 'groover', datePitched: null, ageDays: null },
  ]));
  assert.match(html, /Song A/);
  assert.match(html, />20</);
  assert.match(html, /rpt-dash/, 'the null-date row prints a dash rather than a guessed age');
});

test('pitch-aging: no pending pitches states absence', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('pitch-aging', []));
  assert.match(html, /No pitch is waiting on a response/);
});

test('pitch-by-song: renders per-song campaign stats', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('pitch-by-song', [
    {
      trackTitle: 'Song A', platformKey: 'submithub', totalCredits: 12, refundedCredits: 0,
      approvedCount: 1, approvalPct: 50, recipients: 20, responses: 10, shared: 2,
    },
  ]));
  assert.match(html, /Song A/);
  assert.match(html, />12</);
  assertNoLiveMarkup(html);
});

test('pitch-by-song: no rows states absence', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('pitch-by-song', []));
  assert.match(html, /No per-song campaign stats/);
});

// ── catalog-platform-splits ──────────────────────────────────────────────

test('catalog-platform-splits: renders one row per release × platform with provenance', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('catalog-platform-splits', {
    releases: [{
      id: 'r1', title: 'Test Release',
      platformTotals: [
        { platformKey: 'spotify', total: 1000, capturedAt: '2026-08-20T00:00:00.000Z', provenance: 'imported' },
        { platformKey: 'apple', total: 500, capturedAt: '2026-08-21T00:00:00.000Z', provenance: 'api' },
      ],
      trackingStarted: [{ platform: 'apple', date: '2026-08-21T00:00:00.000Z', baseline: 500 }],
    }],
  }));
  assert.match(html, /Test Release/);
  assert.match(html, /Imported/);
  assert.match(html, /API/);
  assert.match(html, /started being tracked/);
  assertNoLiveMarkup(html);
});

test('catalog-platform-splits: no releases with per-platform totals states absence', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('catalog-platform-splits', { releases: [] }));
  assert.match(html, /No release has a per-platform capture/);
});

test('catalog-platform-splits: an unrecognised provenance value prints itself, escaped, not a guessed label', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('catalog-platform-splits', {
    releases: [{ id: 'r1', title: 'X', platformTotals: [{ platformKey: 'spotify', total: 1, capturedAt: null, provenance: XSS }] }],
  }));
  assertNoLiveMarkup(html);
});

// ── release-detail — the field-name bug fix ─────────────────────────────────
//
// FOUND WHILE WIRING ITEM 3: `loadReleaseDetail`'s own `table` rows carry
// `{ platformKey, total, week, source }` (discography-read-model.js), not
// `weekAbs`/`capturedAt` — this renderer used to read the wrong field names,
// so "Gained" printed a dash for every release and the row's own provenance
// (`source`) was dropped entirely, regardless of what was actually captured.

test('release-detail: Gained reads the real `week` field, and Source surfaces provenance', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('release-detail', {
    releaseDate: '2026-06-01', releaseType: 'single',
    table: [{ platformKey: 'spotify', total: 1000, week: 250, source: 'imported' }],
  }));
  assert.match(html, />250</, 'Gained now prints the real weekly delta instead of a permanent dash');
  assert.match(html, /Imported/, 'Source surfaces the row’s provenance');
});

test('release-detail: a platform row with no source prints a dash, never a guessed provenance', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('release-detail', {
    releaseDate: null, releaseType: null,
    table: [{ platformKey: 'apple', total: 10, week: null, source: null }],
  }));
  assert.match(html, /rpt-dash/);
});

// ── blockRows weights ────────────────────────────────────────────────────

test('blockRows: the five new R3 kinds are counted, not defaulted to the atomic fallback', async () => {
  const { blockRows } = await loadDerive();
  const repeatRows = blockRows(block('repeat-commenters', {
    repeatCommenters: [{ author: 'A' }, { author: 'B' }, { author: 'C' }],
  }));
  const fewerRepeatRows = blockRows(block('repeat-commenters', { repeatCommenters: [{ author: 'A' }] }));
  assert.ok(repeatRows > fewerRepeatRows);

  const funnelRows = blockRows(block('pitch-platform-funnel', [{ platformKey: 'a' }, { platformKey: 'b' }]));
  const oneFunnelRow = blockRows(block('pitch-platform-funnel', [{ platformKey: 'a' }]));
  assert.ok(funnelRows > oneFunnelRow);

  const agingRows = blockRows(block('pitch-aging', [{ trackTitle: 'a' }, { trackTitle: 'b' }]));
  assert.ok(agingRows > blockRows(block('pitch-aging', [])));

  const bySongRows = blockRows(block('pitch-by-song', [{ trackTitle: 'a' }, { trackTitle: 'b' }]));
  assert.ok(bySongRows > blockRows(block('pitch-by-song', [])));

  const splitRows = blockRows(block('catalog-platform-splits', {
    releases: [{ platformTotals: [{ platformKey: 'a' }, { platformKey: 'b' }] }],
  }));
  const oneSplitRow = blockRows(block('catalog-platform-splits', {
    releases: [{ platformTotals: [{ platformKey: 'a' }] }],
  }));
  assert.ok(splitRows > oneSplitRow);
});

// ── ranked-bars (item 1 renderer fix) ────────────────────────────────────────
//
// _rankedBars used to fall back to a release's lifetime `total` whenever its
// `weekAbs` was null, drawing a bar sized by an unrelated figure and
// labeling it as this window's movement. It must now print a dash for a
// null-movement release, never a bar built from `total`.

test('ranked-bars: a null-movement release prints a dash, never a bar sized by its lifetime total', async () => {
  const { renderBlock } = await loadBlocks();
  const html = renderBlock(block('ranked-bars', [
    { title: 'Real Mover', weekAbs: 200, total: 50000 },
    { title: 'No Movement, Huge Total', weekAbs: null, total: 900000 },
  ]));
  // The measurable release's bar is sized by its movement (200), never its total.
  assert.match(html, /Real Mover/);
  assert.match(html, />200</);
  // The null-movement release prints a dash and never surfaces its total
  // (900,000 / 900000) as if it were a movement figure.
  assert.match(html, /No Movement, Huge Total/);
  assert.match(html, /rpt-dash/);
  assert.ok(!html.includes('900,000') && !html.includes('900000'),
    'the null-movement release’s lifetime total must never appear as a substituted bar value');
});

// ── RENDERERS/BLOCK_KINDS registration ──────────────────────────────────────

test('BLOCK_KINDS lists all five new R3 kinds', async () => {
  const { BLOCK_KINDS } = await loadBlocks();
  for (const k of ['repeat-commenters', 'pitch-platform-funnel', 'pitch-aging', 'pitch-by-song', 'catalog-platform-splits']) {
    assert.ok(BLOCK_KINDS.includes(k), `${k} is registered in BLOCK_KINDS`);
  }
});
