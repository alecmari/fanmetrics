'use strict';

// opt-w0-9-release-resolver.test.js — optimize-16 Wave 0 unit w0-9.
// 2026-09-25 optimize-16 w0 fix round: fixtures re-quoted from the clone DB
// in the DB's own formats (release_date 'YYYY-MM-DDT00:00:00Z', captured_at
// 'YYYY-MM-DD'); the earlier date-only fixtures misquoted Blue Fields' first
// capture (2026-09-10 vs the real 2026-07-25) and hid the pre-release-capture
// and same-day-release bugs.
//
// Pins renderer/social/adapters/_shared/release-resolver.js:
//   ask-reports-latest-release-wrong  — resolveLatestMeasurableRelease / latestMeasurableReleaseGap
//   states-grouped-album-no-series    — aggregateGroupedRelease / classifyGroupedRelease
//   gap3-regroup-orphans              — resolveReleaseReference

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) { return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel); }
async function loadResolver() { return import(rendererUrl('adapters/_shared/release-resolver.js')); }

// ── Real clone-DB rows (scratchpad/profile/fanmetrics.sqlite) ─────────
// SELECT id, title, release_date, MIN(captured_at), MAX(captured_at) FROM releases
//   JOIN release_metric_points ... — dataset date MAX(captured_at) = 2026-09-24.
const ELIAS_ROWS = [
  // 7 pre-release points, all 0 streams.
  { id: 'ac733348-546c-46cf-88bf-a813326d3823', title: 'Blue Fields', releaseDate: '2026-11-13T00:00:00Z', earliestCaptureDate: '2026-07-25', latestCaptureDate: '2026-09-19' },
  // Apple phantom duplicate shares September's date; first capture 113 days late.
  { id: '8e252d88-989f-449f-a2ad-d23241b07363', title: 'September (feat. Ava Lindqvist) - Single', releaseDate: '2026-05-08T00:00:00Z', earliestCaptureDate: '2026-08-29', latestCaptureDate: '2026-09-19' },
  { id: '5ce9af19-eb95-4ba3-80e0-887391e9671d', title: 'September (feat. Ava Lindqvist)', releaseDate: '2026-05-08T00:00:00Z', earliestCaptureDate: '2026-05-11', latestCaptureDate: '2026-09-21' },
  { id: 'd9803963-3e2b-4162-ace4-f5f1b56a4764', title: 'Come Around Again', releaseDate: '2026-02-27T00:00:00Z', earliestCaptureDate: '2026-03-02', latestCaptureDate: '2026-09-21' },
  // Captured BEFORE release (pre-release baseline).
  { id: '743638d2-e298-472e-90ab-db4b625b9467', title: 'Marlow', releaseDate: '2025-02-28T00:00:00Z', earliestCaptureDate: '2024-12-12', latestCaptureDate: '2026-09-21' },
  { id: '97cf33e3-e299-4985-84be-8d0e94d1b2d7', title: 'Pantomime', releaseDate: '2025-02-28T00:00:00Z', earliestCaptureDate: '2025-01-10', latestCaptureDate: '2026-09-21' },
];

const DELIA_ROWS = [
  { id: '351ccdc3-4122-4610-9506-e1b8f3e1145a', title: 'Go Sing It on the Hilltop', releaseDate: '2022-11-04T00:00:00Z', earliestCaptureDate: '2026-05-31', latestCaptureDate: '2026-09-24' },
  { id: '184f51e4-8aa6-4f3a-a609-ed8cb12ca0eb', title: 'Rise Up and Wander On', releaseDate: '2018-08-07T00:00:00Z', earliestCaptureDate: '2026-05-31', latestCaptureDate: '2026-09-24' },
  { id: 'a34c3e5e-8c87-4c97-b0a6-0876f454f382', title: "Please Don't Ask About Me When I'm Gone", releaseDate: '2017-10-13T00:00:00Z', earliestCaptureDate: '2026-06-24', latestCaptureDate: '2026-09-19' },
];

// Delia's "Winter Solace" manual group (payload grouping:'manual', own
// release_date '2022-11-04', 0 own points). Members' spotify streams at their
// first (2026-05-31) and latest (2026-09-20) spotify captures.
const WS_GROUP = { id: 'e3bf761b-c586-4efc-ad6d-6f780f24b183', title: 'Winter Solace', releaseType: 'album', releaseDate: '2022-11-04' };
const WS_MEMBERS = [
  ['351ccdc3-4122-4610-9506-e1b8f3e1145a', 'Go Sing It on the Hilltop', 5491, 5579],
  ['1081ddaf-791a-4175-9fb0-b364716809f3', 'It Came Upon a Morning Clear', 5288, 5327],
  ['c89e5cdc-1ddf-468d-990e-e822237f5431', 'Yes Yes Yes', 2371, 2419],
  ['628fdb14-9348-480c-b3f6-c0fb4ee59b21', 'Children Go Where I Lead Them', 2131, 2160],
  ['5f3a3d00-8a01-4a8b-8841-0f8f56f6d234', 'Ashen Bell', 1970, 1996],
  ['5ca2d9a1-625a-41a8-892c-f114184dab8e', 'Silver Night', 1950, 1979],
  ['249ad207-6d9a-43ec-aeb3-581a8d912688', 'Alder Lane Song', 1841, 1869],
  ['145e7cd7-34df-4d0f-81d4-b07ed3fcc848', 'Alder Lane Song Reprise', 1556, 1608],
  ['ad8ea59f-f182-476e-8002-867e97be5060', 'Bright Rivers', 1405, 1421],
  ['13fe38bb-238c-45dd-ae2d-138bdedd391d', 'Slow Slow Slow', 1405, 1427],
].map(([id, title, first, last]) => ({
  id, title, releaseDate: '2022-11-04T00:00:00Z',
  platforms: { spotify: [{ date: '2026-05-31', value: first }, { date: '2026-09-20', value: last }] },
}));

// Elias's "The Daydreamer" manual group: release_date NULL, 5 members all
// '2025-02-28T00:00:00Z'. Spotify endpoints plus each member's real NULL-streams
// capture (Marlow and Pantomime both have streams IS NULL on 2026-06-24).
const OT_GROUP = { id: 'e0c076e7-4c09-4f61-a50d-0c79135f7416', title: 'The Daydreamer', releaseType: 'album', releaseDate: null };
const OT_MEMBERS = [
  { id: '743638d2-e298-472e-90ab-db4b625b9467', title: 'Marlow', releaseDate: '2025-02-28T00:00:00Z',
    platforms: { spotify: [{ date: '2024-12-12', value: 5452 }, { date: '2026-06-24', value: null }, { date: '2026-09-20', value: 32966 }] } },
  { id: '694a526e-6553-4d5a-9f7a-55080f4d76a1', title: 'Rooms I Outgrew', releaseDate: '2025-02-28T00:00:00Z',
    platforms: { spotify: [{ date: '2025-03-03', value: 692 }, { date: '2026-09-20', value: 24293 }] } },
  { id: '97cf33e3-e299-4985-84be-8d0e94d1b2d7', title: 'Pantomime', releaseDate: '2025-02-28T00:00:00Z',
    platforms: { spotify: [{ date: '2025-01-10', value: 336 }, { date: '2026-06-24', value: null }, { date: '2026-09-20', value: 22612 }] } },
  { id: '87affd1e-c9d1-48fa-ae4f-2132a01eb55f', title: 'The Daydreamer', releaseDate: '2025-02-28T00:00:00Z',
    platforms: { spotify: [{ date: '2025-03-03', value: 194 }, { date: '2026-09-20', value: 10499 }] } },
  { id: '0ce2945b-6350-4b57-b0b5-8a733a751e2a', title: 'Watch the Clock', releaseDate: '2025-02-28T00:00:00Z',
    platforms: { spotify: [{ date: '2025-03-03', value: 262 }, { date: '2026-09-20', value: 10477 }] } },
];

// ── 1. Latest released and measurable ───────────────────────────────────────

test('latest: Elias today — upcoming Blue Fields skipped, September (not its phantom) wins', async () => {
  const { resolveLatestMeasurableRelease, latestMeasurableReleaseGap } = await loadResolver();
  const r = resolveLatestMeasurableRelease(ELIAS_ROWS, { asOf: '2026-09-24' });
  assert.equal(r.id, '5ce9af19-eb95-4ba3-80e0-887391e9671d');
  assert.equal(latestMeasurableReleaseGap(ELIAS_ROWS, { asOf: '2026-09-24' }), null);
});

test('latest: Blue Fields becomes latest once released — pre-release captures are a baseline, not a disqualifier', async () => {
  const { resolveLatestMeasurableRelease } = await loadResolver();
  // Real first capture 2026-07-25, 111 days BEFORE its 2026-11-13 release.
  const withoutLast = ELIAS_ROWS.map(({ latestCaptureDate, ...r }) => r);
  assert.equal(resolveLatestMeasurableRelease(withoutLast, { asOf: '2026-11-20' }).title, 'Blue Fields');
  // With a post-release capture on record it also qualifies.
  const collected = ELIAS_ROWS.map((r) => (r.title === 'Blue Fields' ? { ...r, latestCaptureDate: '2026-11-20' } : r));
  assert.equal(resolveLatestMeasurableRelease(collected, { asOf: '2026-11-20' }).title, 'Blue Fields');
});

test('latest: a release whose captures stopped before launch is not measurable (today\'s Blue Fields row, asOf after release)', async () => {
  const { resolveLatestMeasurableRelease, latestMeasurableReleaseGap } = await loadResolver();
  // Real latestCaptureDate 2026-09-19 < release 2026-11-13: nothing covers the launch.
  assert.equal(resolveLatestMeasurableRelease(ELIAS_ROWS, { asOf: '2026-11-20' }).title, 'September (feat. Ava Lindqvist)');
  const onlyBlue = [ELIAS_ROWS[0]];
  assert.equal(resolveLatestMeasurableRelease(onlyBlue, { asOf: '2026-11-20' }), null);
  assert.equal(latestMeasurableReleaseGap(onlyBlue, { asOf: '2026-11-20' }), 'captures-ended');
});

test('latest: Marlow and Pantomime (captured before their 2025-02-28 release) are measurable', async () => {
  const { resolveLatestMeasurableRelease } = await loadResolver();
  const marlow = ELIAS_ROWS.find((r) => r.title === 'Marlow');
  const pantomime = ELIAS_ROWS.find((r) => r.title === 'Pantomime');
  assert.equal(resolveLatestMeasurableRelease([marlow], { asOf: '2025-03-10' }), marlow);
  assert.equal(resolveLatestMeasurableRelease([pantomime], { asOf: '2025-03-10' }), pantomime);
  // Same-date tie: earliest-captured wins (Marlow 2024-12-12 before Pantomime 2025-01-10).
  assert.equal(resolveLatestMeasurableRelease([pantomime, marlow], { asOf: '2025-03-10' }), marlow);
});

test('latest: a release dated on the dataset date (real T00:00:00Z format) counts as released', async () => {
  const { resolveLatestMeasurableRelease, latestMeasurableReleaseGap } = await loadResolver();
  const rows = [{ id: 'x', title: 'Today', releaseDate: '2026-09-24T00:00:00Z', earliestCaptureDate: '2026-09-24' }];
  assert.equal(resolveLatestMeasurableRelease(rows, { asOf: '2026-09-24' }).id, 'x');
  assert.equal(resolveLatestMeasurableRelease(rows, { asOf: '2026-09-24T18:30:00Z' }).id, 'x');
  assert.equal(latestMeasurableReleaseGap(rows, { asOf: '2026-09-24' }), null);
  // One day earlier it is upcoming.
  assert.equal(latestMeasurableReleaseGap(rows, { asOf: '2026-09-23' }), 'no-release-yet');
});

test('latest: Delia — newest release 2022-11-04, first capture 2026-05-31: none measurable, says why', async () => {
  const { resolveLatestMeasurableRelease, latestMeasurableReleaseGap, aggregateGroupedRelease } = await loadResolver();
  const ws = aggregateGroupedRelease(WS_GROUP, WS_MEMBERS);
  const all = [ws, ...DELIA_ROWS];
  assert.equal(resolveLatestMeasurableRelease(all, { asOf: '2026-09-24' }), null);
  assert.equal(latestMeasurableReleaseGap(all, { asOf: '2026-09-24' }), 'captures-too-late');
});

test('latest: asOf omitted derives the dataset date from capture data, never the wall clock', async () => {
  const { resolveLatestMeasurableRelease } = await loadResolver();
  // Elias capture date in ELIAS_ROWS is 2026-09-21: Blue Fields (2026-11-13) stays upcoming.
  assert.equal(resolveLatestMeasurableRelease(ELIAS_ROWS).title, 'September (feat. Ava Lindqvist)');
  assert.equal(resolveLatestMeasurableRelease([{ id: 'a', releaseDate: '2020-01-01T00:00:00Z' }]), null);
});

test('latest gap: no-releases / no-release-yet / no-captures', async () => {
  const { latestMeasurableReleaseGap } = await loadResolver();
  assert.equal(latestMeasurableReleaseGap([], { asOf: '2026-09-24' }), 'no-releases');
  assert.equal(latestMeasurableReleaseGap([{ id: 'x', releaseDate: '2027-01-01T00:00:00Z', earliestCaptureDate: null }], { asOf: '2026-09-24' }), 'no-release-yet');
  assert.equal(latestMeasurableReleaseGap([{ id: 'x', releaseDate: '2020-01-01T00:00:00Z', earliestCaptureDate: null }], { asOf: '2026-09-24' }), 'no-captures');
  assert.equal(latestMeasurableReleaseGap([{ id: 'x', releaseDate: 'not a date' }], { asOf: '2026-09-24' }), 'no-releases');
});

// ── 2. Grouped-album aggregation ────────────────────────────────────────────

test('aggregate: Winter Solace spotify rolls up from its 10 members (25,408 -> 25,785)', async () => {
  const { aggregateGroupedRelease } = await loadResolver();
  const ws = aggregateGroupedRelease(WS_GROUP, WS_MEMBERS);
  assert.equal(ws.isGroup, true);
  assert.equal(ws.memberCount, 10);
  assert.equal(ws.coveredMemberCount, 10);
  assert.equal(ws.releaseDate, '2022-11-04');
  assert.equal(ws.releaseDateInherited, null);
  assert.equal(ws.earliestCaptureDate, '2026-05-31');
  assert.equal(ws.latestCaptureDate, '2026-09-20');
  assert.equal(ws.platforms.length, 1);
  const sp = ws.platforms[0];
  assert.equal(sp.platformKey, 'spotify');
  assert.deepEqual(sp.series, [
    { date: '2026-05-31', value: 25408, memberCount: 10 },
    { date: '2026-09-20', value: 25785, memberCount: 10 },
  ]);
  assert.equal(sp.completeFrom, '2026-05-31');
  assert.deepEqual(sp.latest, { date: '2026-09-20', value: 25785, complete: true });
});

test('aggregate: The Daydreamer — inherited date stated, partial sums flagged, NULL streams skipped', async () => {
  const { aggregateGroupedRelease, resolveLatestMeasurableRelease } = await loadResolver();
  const ot = aggregateGroupedRelease(OT_GROUP, OT_MEMBERS);
  assert.equal(ot.releaseDate, '2025-02-28');
  // Ties by member id, as the read model does: '0ce2945b…' (Watch the Clock) is lowest.
  assert.deepEqual(ot.releaseDateInherited, { date: '2025-02-28', fromId: '0ce2945b-6350-4b57-b0b5-8a733a751e2a', fromTitle: 'Watch the Clock' });
  assert.equal(ot.earliestCaptureDate, '2024-12-12');
  const sp = ot.platforms[0];
  assert.deepEqual(sp.series.map((p) => [p.date, p.value, p.memberCount]), [
    ['2024-12-12', 5452, 1], // Marlow only: a partial sum, not the album
    ['2025-01-10', 5788, 2], // + Pantomime
    ['2025-03-03', 6936, 5], // every member contributing
    // 2026-06-24 (NULL streams for Marlow and Pantomime) adds no point and no 0.
    ['2026-09-20', 100847, 5],
  ]);
  assert.equal(sp.completeFrom, '2025-03-03');
  // The aggregate feeds the latest resolver: pre-release captures make it measurable.
  assert.equal(resolveLatestMeasurableRelease([ot], { asOf: '2025-03-10' }), ot);
});

test('aggregate: never totals across platforms; keys are never merged (same-source rule)', async () => {
  const { aggregateGroupedRelease } = await loadResolver();
  const g = aggregateGroupedRelease({ id: 'g', title: 'G' }, [
    { id: 'a', platforms: { spotify: [{ date: '2026-09-20', value: 100 }], applemusic: [{ date: '2026-09-19', value: 7 }] } },
    { id: 'b', platforms: { spotify: [{ date: '2026-09-20', value: 50 }], 'spotify:api': [{ date: '2026-09-20', value: 999 }] } },
  ]);
  assert.deepEqual(g.platforms.map((p) => [p.platformKey, p.latest.value, p.memberCount]), [
    ['applemusic', 7, 1], ['spotify', 150, 2], ['spotify:api', 999, 1],
  ]);
  assert.equal('total' in g, false);
});

test('aggregate: members with no captures stay absent, not zero', async () => {
  const { aggregateGroupedRelease, classifyGroupedRelease } = await loadResolver();
  const g = aggregateGroupedRelease({ id: 'g', title: 'G', releaseDate: '2020-01-01' },
    [{ id: 'a', platforms: {} }, { id: 'b', platforms: { spotify: [{ date: '2026-09-20', value: null }] } }]);
  assert.equal(g.memberCount, 2);
  assert.equal(g.coveredMemberCount, 0);
  assert.equal(g.earliestCaptureDate, null);
  assert.deepEqual(g.platforms, []);
  const c = classifyGroupedRelease(g);
  assert.equal(c.kind, 'uncovered');
  assert.equal(c.note, 'Grouped album: figures live on its 2 member releases');
});

// ── classifyGroupedRelease across the read model's three group shapes ───────

test('classify: publicReleases row (memberCount + number total + spark)', async () => {
  const { classifyGroupedRelease } = await loadResolver();
  const c = classifyGroupedRelease({ isGroup: true, memberCount: 10, members: [], total: 39000, spark: [38800, 39000] });
  assert.equal(c.kind, 'aggregated');
  assert.equal(c.note, 'Grouped from 10 releases');
  assert.equal(classifyGroupedRelease({ isGroup: true, memberCount: 1, total: 5, spark: [5] }).note, 'Grouped from 1 release');
});

test('classify: topReleases row has no memberCount — count stays null, never "0 releases"', async () => {
  const { classifyGroupedRelease } = await loadResolver();
  const c = classifyGroupedRelease({ isGroup: true, total: 39000, spark: [1, 2, 3] });
  assert.equal(c.kind, 'aggregated');
  assert.equal(c.memberCount, null);
  assert.equal(c.note, 'Grouped from its member releases');
  const u = classifyGroupedRelease({ isGroup: true, total: 0, spark: [] });
  assert.equal(u.kind, 'uncovered');
  assert.equal(u.memberCount, null);
  assert.equal(u.note, 'Grouped album: figures live on its member releases');
});

test('classify: release-detail VM (total is an object, chart.series, no spark)', async () => {
  const { classifyGroupedRelease } = await loadResolver();
  const covered = classifyGroupedRelease({
    isGroup: true, memberCount: 10, members: WS_MEMBERS.map(({ id, title }) => ({ id, title })),
    total: { total: 39000, week: 35 },
    chart: { xLabels: ['2026-09-20'], series: [{ platformKey: 'spotify', points: [25785] }] },
  });
  assert.equal(covered.kind, 'aggregated');
  assert.equal(covered.note, 'Grouped from 10 releases');
  // Object total alone (no chart) is also coverage.
  assert.equal(classifyGroupedRelease({ isGroup: true, memberCount: 10, total: { total: 39000 } }).kind, 'aggregated');
  // The read model's memberless group detail: { ...EMPTY_RELEASE_DETAIL, memberCount:0, members:[] }.
  const empty = classifyGroupedRelease({ isGroup: true, memberCount: 0, members: [], total: {}, chart: { xLabels: [], series: [] } });
  assert.equal(empty.kind, 'uncovered');
  assert.equal(empty.note, 'Grouped album: no member releases on record');
});

test('classify: uncovered with members lists them; non-group passes through', async () => {
  const { classifyGroupedRelease } = await loadResolver();
  const c = classifyGroupedRelease({ isGroup: true, memberCount: 10, total: 0, spark: [], members: [{ id: 'm1', title: 'Silver Night' }] });
  assert.equal(c.kind, 'uncovered');
  assert.equal(c.note, 'Grouped album: figures live on its 10 member releases');
  assert.equal(c.members.length, 1);
  assert.deepEqual(classifyGroupedRelease({ isGroup: false }), { kind: 'not-grouped' });
  assert.deepEqual(classifyGroupedRelease(null), { kind: 'not-grouped' });
});

// ── 3. Folded-duplicate / deleted reference resolution ──────────────────────

const CATALOG = [
  { id: '5ce9af19-eb95-4ba3-80e0-887391e9671d', title: 'September (feat. Ava Lindqvist)' },
  { id: 'd9803963-3e2b-4162-ace4-f5f1b56a4764', title: 'Come Around Again' },
];
const PHANTOM = '8e252d88-989f-449f-a2ad-d23241b07363'; // "September (feat. Ava Lindqvist) - Single"

test('reference: id in the catalog resolves directly', async () => {
  const { resolveReleaseReference } = await loadResolver();
  const res = resolveReleaseReference('5ce9af19-eb95-4ba3-80e0-887391e9671d', { releases: CATALOG });
  assert.equal(res.status, 'ok');
});

test('reference: folded Apple phantom redirects to its surviving namesake (Map or object)', async () => {
  const { resolveReleaseReference } = await loadResolver();
  for (const foldMap of [{ [PHANTOM]: CATALOG[0].id }, new Map([[PHANTOM, CATALOG[0].id]])]) {
    const res = resolveReleaseReference(PHANTOM, { releases: CATALOG, foldMap });
    assert.equal(res.status, 'redirected');
    assert.equal(res.release.id, CATALOG[0].id);
    assert.equal(res.fromId, PHANTOM);
  }
});

test('reference: chained folds follow through; deleted, cyclic and empty ids are gone', async () => {
  const { resolveReleaseReference } = await loadResolver();
  assert.equal(resolveReleaseReference('a', { releases: CATALOG, foldMap: { a: 'b', b: CATALOG[1].id } }).release.id, CATALOG[1].id);
  assert.deepEqual(resolveReleaseReference('deleted-1', { releases: CATALOG, foldMap: {} }), { status: 'gone', fromId: 'deleted-1' });
  assert.equal(resolveReleaseReference('a', { releases: CATALOG, foldMap: { a: 'b', b: 'a' } }).status, 'gone');
  assert.equal(resolveReleaseReference(null, { releases: CATALOG }).status, 'gone');
  assert.equal(resolveReleaseReference('', { releases: CATALOG }).status, 'gone');
  assert.equal(resolveReleaseReference('x').status, 'gone');
});

test('dateOnly: slices real DB formats, rejects non-dates', async () => {
  const { dateOnly } = await loadResolver();
  assert.equal(dateOnly('2026-11-13T00:00:00Z'), '2026-11-13');
  assert.equal(dateOnly('2026-09-24'), '2026-09-24');
  assert.equal(dateOnly(null), null);
  assert.equal(dateOnly('soon'), null);
});
