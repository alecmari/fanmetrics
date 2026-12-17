'use strict';

// tests/followers-level-sum-leading-zero-trim.test.js — LF-2 (owner live
// finding, verbatim: "adjust the followers graph to not count when we just
// didnt record the data... just move it over and change the graph scale to
// adjust for the actual changes in that time").
//
// Root cause (confirmed against a real workspace DB, not guessed): a
// platform connection can leave behind a LEADING RUN of literal
// `followers:0` snapshot rows before the scraper is actually wired up for
// that field (observed: Spotify's artist-followers column recorded 0 every
// day from 2024-01-01 through 2024-11-19, then began climbing for real on
// 2024-11-20). Those zeros are real, finite numbers, so they survived every
// existing "is this a real point" filter — the pooled sum
// (screens/explore/series-catalog.js's sumLevelPerPlatform, shared by the Audience
// pooled-followers chart, Explore's followersTotal virtual series, and the
// Timeline overlay) rendered them as a long near-invisible flat era followed
// by a dashed "cliff" once the honestly-late platforms joined, exactly
// matching the owner's screenshot.
//
// Fix: sumLevelPerPlatform now trims a LEADING run of value:0 points (per
// platform, before summing) up to that platform's first genuinely non-zero
// point. A series that is 0 throughout (never becomes non-zero) is left
// untouched — there is no anchor to tell "really zero" from "not recorded
// yet", so the code does not guess. Mid-series gaps/zeros (anything AFTER
// the first real non-zero point) are untouched — those still carry-forward
// dashed via the existing measured[] convention, never trimmed.
//
// Consumers verified here:
//   1. sumLevelPerPlatform itself (shared math, screens/explore/series-catalog.js).
//   2. Audience pooled followers chart adapter (adapters/audience-adapter.js) —
//      removed 2026-09-24 optimize-16 C2 (deleted runtime orphan).
//      Its range-fit y-axis pin against screens/audience/view.js (item 3 of
//      the original brief) is RETIRED WITH THE TREE by U4.3/U1.1b —
//      screens/audience/** is deleted outright (G3) — see the note at its
//      old location, near the end of this file.
//   3. Explore's followersTotal virtual series (composeHubVM, same shared
//      sumLevelPerPlatform — regression via tests/trends-comparison-
//      builder.test.js already covers a non-leading-zero fixture; this file
//      adds the leading-zero-trim case directly against the exported fn so
//      Explore/Timeline don't need duplicated fixtures).
//
// Today's briefing follower mover sparkline (screens/today) draws its series
// straight from window.api.v2.briefing.load's OWN `series` field — a
// backend/read-model array this adapter never touches — so if the same
// pathology exists there it is a BACKEND gap, not something this renderer
// change can fix; not in scope here.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

async function loadHub() {
  return import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'explore', 'series-catalog.js'));
}

// ── 1. sumLevelPerPlatform: leading-zero trim ───────────────────────────────

test('sumLevelPerPlatform: trims a leading run of literal 0 points before the first real capture', async () => {
  const { sumLevelPerPlatform } = await loadHub();
  const entries = [
    {
      // Spotify-shaped: 0 every day for a long lead-in, then real growth.
      platformKey: 'spotify',
      points: [
        { date: '2024-01-01', value: 0 },
        { date: '2024-06-01', value: 0 },
        { date: '2024-11-19', value: 0 },
        { date: '2024-11-20', value: 1 },
        { date: '2024-12-01', value: 50 },
      ],
    },
    {
      // A platform that connected honestly late — its own real history.
      platformKey: 'tiktok',
      points: [
        { date: '2025-04-11', value: 800000 },
        { date: '2025-05-01', value: 820000 },
      ],
    },
  ];
  const out = sumLevelPerPlatform(entries);
  const dates = out.map((p) => p.date);
  // The fabricated flat-zero era (2024-01-01..2024-11-19) must be GONE —
  // the series starts at spotify's first genuinely non-zero capture.
  assert.ok(!dates.includes('2024-01-01'), 'the fabricated 0-era start date must be trimmed');
  assert.ok(!dates.includes('2024-06-01'), 'the fabricated 0-era must be trimmed throughout, not just its first day');
  assert.ok(!dates.includes('2024-11-19'), 'the LAST fabricated-zero day must also be trimmed (it is still pre-real)');
  assert.equal(dates[0], '2024-11-20', 'series starts at the first real (non-zero) capture');
  assert.equal(out[0].value, 1, 'the first real value survives untouched');
});

test('sumLevelPerPlatform: an all-zero series (never becomes non-zero) is left untouched — no guessing', async () => {
  const { sumLevelPerPlatform } = await loadHub();
  const entries = [
    {
      platformKey: 'deadaccount',
      points: [
        { date: '2026-01-01', value: 0 },
        { date: '2026-01-02', value: 0 },
        { date: '2026-01-03', value: 0 },
      ],
    },
  ];
  const out = sumLevelPerPlatform(entries);
  assert.deepEqual(out.map((p) => p.date), ['2026-01-01', '2026-01-02', '2026-01-03'],
    'a series that never turns non-zero has no anchor to trim against — left as-is, not silently dropped');
  assert.deepEqual(out.map((p) => p.value), [0, 0, 0]);
});

test('sumLevelPerPlatform: mid-series zeros AFTER the first real capture are NOT trimmed (only a LEADING run is)', async () => {
  const { sumLevelPerPlatform } = await loadHub();
  const entries = [
    {
      platformKey: 'flaky',
      points: [
        { date: '2026-01-01', value: 100 },
        { date: '2026-01-05', value: 0 }, // a real mid-series dip/reset, not a lead-in placeholder
        { date: '2026-01-10', value: 120 },
      ],
    },
  ];
  const out = sumLevelPerPlatform(entries);
  assert.deepEqual(out.map((p) => p.date), ['2026-01-01', '2026-01-05', '2026-01-10'],
    'a mid-series zero (after the first real point) is a genuine reading, not a placeholder — never trimmed');
  assert.deepEqual(out.map((p) => p.value), [100, 0, 120]);
});

test('sumLevelPerPlatform: mid-series GAPS (missing days, no row at all) still carry-forward — unaffected by the trim', async () => {
  const { sumLevelPerPlatform } = await loadHub();
  const entries = [
    { platformKey: 'a', points: [{ date: '2026-01-01', value: 100 }, { date: '2026-01-10', value: 140 }] },
    { platformKey: 'b', points: [{ date: '2026-01-05', value: 50 }] },
  ];
  const out = sumLevelPerPlatform(entries);
  // Union dates: 01-01, 01-05, 01-10. On 01-05, 'a' has no row that day — it
  // carries forward its last real value (100) rather than being dropped.
  // `measured` (the forward-fill display-honesty flag) is true for a date
  // only when EVERY platform that has already started has a GENUINE reading
  // that exact day, not a carried-forward one: 01-01 is measured (only 'a'
  // has started, and it is real that day); 01-05 and 01-10 are each a
  // carry-forward for one of the two platforms, so both are unmeasured, even
  // though the OTHER platform is real that day.
  assert.deepEqual(out, [
    { date: '2026-01-01', value: 100, measured: true },
    { date: '2026-01-05', value: 150, measured: false },
    { date: '2026-01-10', value: 190, measured: false },
  ]);
});

test('sumLevelPerPlatform: a platform whose FIRST real point is already non-zero is untouched (the common case)', async () => {
  const { sumLevelPerPlatform } = await loadHub();
  const entries = [
    { platformKey: 'instagram', points: [{ date: '2026-04-01', value: 100 }, { date: '2026-04-15', value: 120 }] },
  ];
  const out = sumLevelPerPlatform(entries);
  assert.deepEqual(out, [
    { date: '2026-04-01', value: 100, measured: true },
    { date: '2026-04-15', value: 120, measured: true },
  ]);
});

// 2026-09-24 optimize-16 C2: removed cases for adapters/audience-adapter.js (deleted runtime orphan)

// Item 2 of the brief ("renderAudienceView: the followers chart y-axis
// range-fits...") is RETIRED WITH THE TREE (U4.3/U1.1b): screens/audience/**
// is deleted outright (G3 absorb-then-retire ruling; the files stay
// unreachable-then-deleted, not repointed). Item 1 (sumLevelPerPlatform) and
// item 3 (Explore's loadAudienceVM pooled-followers consumer) above still
// fully cover the shared leading-zero-trim math this file exists to pin;
// niceAxisRange/loadChartCore's honest-non-zero-baseline behavior itself is
// unchanged and still covered by tests/chart-core.test.js-style consumers.
