'use strict';

// Discography read model — manual album/EP group rollups. Exercises:
//   - group row totals/spark/weekDelta = forward-fill SUM over member series
//   - members excluded from the top level, nested with groupId, track order
//   - catalog summary/sourceMix unchanged by grouping (no double-count)
//   - ungrouped output BYTE-IDENTICAL before-create vs after-dissolve
//   - loadReleaseDetail(group): summed per-platform chart/table + member
//     breakdown + honest-empty signals
//   - asOfDate caps flow through member series into the rollup

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'discography-group-rm-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadDiscography, loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
const { createReleaseGroup, dissolveGroup } = require('../electron/v2/write-models/release-groups');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `disco-group-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-0000000000a1';
const R1 = 'rrrrrrrr-0000-0000-0000-000000000001';
const R2 = 'rrrrrrrr-0000-0000-0000-000000000002';
const R3 = 'rrrrrrrr-0000-0000-0000-000000000003';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedRelease(db, id, accountId, title, releaseDate) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)
  `).run(id, accountId, title, releaseDate, `title:${id}`, NOW, NOW);
}

function seedPoint(db, releaseId, platformKey, capturedAt, streams) {
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, 'imported', '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

// Standard fixture:
//   R1 'Song A' spotify: 01-01 → 1000, 01-10 → 1500
//   R2 'Song B' spotify: 01-05 → 500,  01-10 → 700; apple: 01-10 → 300
//   R3 'Loner'  spotify: 01-10 → 50 (stays ungrouped)
function seedCatalog(db) {
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Song A', '2026-01-01');
  seedRelease(db, R2, A1, 'Song B', '2026-01-05');
  seedRelease(db, R3, A1, 'Loner', '2026-01-08');
  seedPoint(db, R1, 'spotify', '2026-01-01T00:00:00.000Z', 1000);
  seedPoint(db, R1, 'spotify', '2026-01-10T00:00:00.000Z', 1500);
  seedPoint(db, R2, 'spotify', '2026-01-05T00:00:00.000Z', 500);
  seedPoint(db, R2, 'spotify', '2026-01-10T00:00:00.000Z', 700);
  seedPoint(db, R2, 'applemusic',   '2026-01-10T00:00:00.000Z', 300);
  seedPoint(db, R3, 'spotify', '2026-01-10T00:00:00.000Z', 50);
}

test('group rollup: totals/spark = forward-fill sum of members; members nest with groupId', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);
  const g = createReleaseGroup({
    accountId: A1, title: 'Album X', releaseType: 'album', memberReleaseIds: [R1, R2],
  });

  const result = loadDiscography(A1);

  // Top level = the group + the ungrouped release; members are not top-level.
  const topIds = result.releases.map((r) => r.id);
  assert.ok(topIds.includes(g.id), 'group parent at top level');
  assert.ok(topIds.includes(R3), 'ungrouped release stays top-level');
  assert.ok(!topIds.includes(R1) && !topIds.includes(R2), 'members excluded from top level');

  const group = result.releases.find((r) => r.id === g.id);
  assert.equal(group.isGroup, true);
  assert.equal(group.memberCount, 2);
  assert.equal(group.releaseType, 'album');

  // Member totals: R1 = 1500, R2 = 700 + 300 = 1000 → group = 2500.
  assert.equal(group.total, 2500, 'cumulative group total = sum of member lifetime totals');

  // Spark over the union of member captures (01-01, 01-05, 01-10) with
  // forward-fill. 2026-09-25 optimize-16 w0: like a single release's spark it
  // starts once EVERY member lane has entered (R2's apple first reads 01-10);
  // the old [1000, 1500, 2500] drew R2 joining the capture set as growth.
  assert.deepEqual(group.spark, [2500], 'album spark starts after every member lane entered — no join cliffs');

  // KH-02: weekly delta is the SUM of each member's own tracking-start-aware
  // safe delta, not a naive delta over the combined series. R1's spotify
  // tracking started 01-01 (before the 7-day cutoff of 01-03) → genuine +500
  // (1000→1500) counts. R2's spotify (first capture 01-05) and apple (first
  // capture 01-10) both started INSIDE the window → excluded from the delta
  // entirely (their totals are baseline, not "this week" growth). So the raw
  // abs gain is +500 on a 1000 prior — but S6's young-subject age guard
  // (owner ruling 10.6d) now nulls that PERCENT: the group's own lifetime
  // start is R1's 2026-01-01 (the earliest member; the manual group parent
  // itself carries no release_date), only 9 days before the group's own
  // latest capture (2026-01-10) — inside 2x this 7-day window (14 days) — so
  // the "prior period" the percent would divide by barely existed. The
  // absolute gain is untouched and still renders.
  // numbers-17 U2 (owner ruling 2026-10-12): each lane is differenced against
  // its same-basis reading NEAREST to 7 days back, at least 4 days older
  // (weekly-streams MIN_SPAN_DAYS), with the real span carried. R2's spotify
  // 01-05 → 01-10 is a 5-day span (+200), so it now counts beside R1's +500
  // (9-day span); R2's apple (one reading, 01-10) is still a joined marker.
  assert.equal(group.combinedGain.gain, 700, 'R1 +500 (9 days) + R2 spotify +200 (5 days); R2 apple joined');
  assert.deepEqual(group.combinedGain.spanRange, { min: 5, max: 9 });
  assert.deepEqual(group.tracksCoverage, { n: 2, of: 2 });
  assert.equal(group.combinedGain.pct, null, 'S6: age-guarded — the group is 9 days old against a 7-day window');
  assert.equal(group.combinedGain.pctReason, 'young');

  // Sources = member union, sorted; latestSources merged.
  assert.deepEqual(group.sources, ['applemusic', 'spotify']);
  assert.deepEqual(group.latestSources, { spotify: 'imported', applemusic: 'imported' });

  // Members nested in track order, each tagged with the groupId and keeping
  // their own totals.
  assert.deepEqual(group.members.map((m) => m.id), [R1, R2], 'track_number order');
  assert.ok(group.members.every((m) => m.groupId === g.id));
  assert.equal(group.members[0].total, 1500);
  assert.equal(group.members[1].total, 1000);
  closeDatabase();
});

test('P4-1: group rollup platformTotals sums each member\'s own per-platform anchor (never re-blends raw member points)', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);
  const g = createReleaseGroup({
    accountId: A1, title: 'Album X', releaseType: 'album', memberReleaseIds: [R1, R2],
  });

  const result = loadDiscography(A1);
  const group = result.releases.find((r) => r.id === g.id);

  assert.ok(Array.isArray(group.platformTotals));
  // R1 spotify=1500 + R2 spotify=700 => 2200; R2 apple=300 (R1 has no apple).
  const spotify = group.platformTotals.find((p) => p.platformKey === 'spotify');
  const apple = group.platformTotals.find((p) => p.platformKey === 'applemusic');
  assert.ok(spotify, 'spotify present in the group rollup');
  assert.strictEqual(spotify.total, 2200, 'spotify = R1(1500) + R2(700), summed per-member — never re-aggregated raw points');
  assert.ok(apple, 'apple present (contributed only by R2)');
  assert.strictEqual(apple.total, 300);
  // Sorted by total desc.
  assert.deepStrictEqual(group.platformTotals.map((p) => p.platformKey), ['spotify', 'applemusic']);
  // Sum of platformTotals equals the group's rolled-up Total.
  const sum = group.platformTotals.reduce((s, p) => s + p.total, 0);
  assert.strictEqual(sum, group.total, 'sum of group platformTotals equals the group rollup total (2500)');
  closeDatabase();
});

test('catalog summary + sourceMix unchanged by grouping (no double-count); Releases count excludes the parent', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);

  const before = loadDiscography(A1);
  const catalogBefore = before.summary.find((s) => s.label === 'Catalog streams');
  const mixBefore = before.sourceMix;

  const g = createReleaseGroup({ accountId: A1, title: 'Album X', releaseType: 'album', memberReleaseIds: [R1, R2] });
  const after = loadDiscography(A1);

  const catalogAfter = after.summary.find((s) => s.label === 'Catalog streams');
  assert.deepEqual(catalogAfter, catalogBefore, 'catalog streams card identical — the parent adds nothing');
  assert.deepEqual(after.sourceMix, mixBefore, 'source mix identical');

  const releasesCard = after.summary.find((s) => s.label === 'Releases');
  assert.equal(releasesCard.value, 3, 'parent container does not inflate the release count');

  // KH-01: Top release is derived from the GROUPED view (an album counts as one
  // entity with its rollup total), not the flat per-release loop. Group(R1+R2) =
  // 1500 + 1000 = 2500, which exceeds every standalone release (R1 alone = 1500,
  // R3 = 50) — so the album itself is now honestly the top release.
  const top = after.summary.find((s) => s.label === 'Top release');
  assert.equal(top.releaseId, g.id, 'top release is the album group whose rollup exceeds every single release');
  assert.equal(top.value, 2500, 'top release value is the group rollup total');
  closeDatabase();
});

test('ungrouped output is byte-identical: before create vs after dissolve', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);

  const before = loadDiscography(A1);
  const g = createReleaseGroup({ accountId: A1, title: 'Album X', releaseType: 'album', memberReleaseIds: [R1, R2] });
  const dis = dissolveGroup({ accountId: A1, groupId: g.id });
  assert.equal(dis.removed, true);

  const after = loadDiscography(A1);
  assert.deepStrictEqual(after, before, 'create→dissolve round-trip leaves the read identical');

  // And a never-grouped row carries NO group keys at all.
  assert.ok(!('isGroup' in after.releases[0]));
  assert.ok(!('members' in after.releases[0]));
  closeDatabase();
});

test('asOfDate caps member series before the rollup', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);
  const g = createReleaseGroup({ accountId: A1, title: 'Album X', releaseType: 'album', memberReleaseIds: [R1, R2] });

  const result = loadDiscography(A1, { asOfDate: '2026-01-05' });
  const group = result.releases.find((r) => r.id === g.id);
  assert.equal(group.total, 1500, 'as-of Jan 5: R1=1000 + R2=500');
  // 2026-09-25 optimize-16 w0: spark starts once every member lane entered
  // (R2's spotify first reads 01-05); the old [1000, 1500] drew R2 joining.
  assert.deepEqual(group.spark, [1500]);
  closeDatabase();
});

test('loadReleaseDetail(group): summed per-platform chart/table, member breakdown, honest-empty signals', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);
  const g = createReleaseGroup({
    accountId: A1, title: 'Album X', releaseType: 'album',
    releaseDate: '2026-01-01', memberReleaseIds: [R1, R2],
  });

  const detail = loadReleaseDetail(A1, g.id);
  assert.equal(detail.id, g.id);
  assert.equal(detail.isGroup, true);
  assert.equal(detail.memberCount, 2);
  assert.equal(detail.releaseType, 'album');

  // Summary: combined catalog total unchanged (2500), but the weekly delta is
  // now the SUM of each member's own tracking-start-aware safe delta (KH-02
  // follow-up), not a naive delta over the combined series. R1's spotify
  // tracking started 01-01 (<= the 7-day cutoff of 01-03) → genuine +500
  // (1000→1500) counts. R2's spotify (first capture 01-05) and apple (first
  // capture 01-10) both started INSIDE the window → excluded entirely, so R2
  // contributes nothing to either side of the sum. Total delta = +500, not the
  // old fabricated +1500 that counted R2's whole baseline as "this week" growth.
  const totalCard = detail.summary.find((s) => s.label === 'Total streams');
  assert.equal(totalCard.value, 2500);
  // numbers-17 U2 (owner ruling 2026-10-12): each lane is differenced against
  // its same-basis reading NEAREST to 7 days back, at least 4 days older
  // (weekly-streams MIN_SPAN_DAYS), with the real span carried. R2's spotify
  // 01-05 → 01-10 is a 5-day span (+200), so it now counts beside R1's +500
  // (9-day span); R2's apple (one reading, 01-10) is still a joined marker.
  assert.equal(totalCard.delta, 700, 'R1 +500 + R2 spotify +200; R2 apple joined (no prior)');

  // Chart: xLabels = union captures; spotify line = member forward-fill sum;
  // apple line carries 0 until its first capture. (Chart series are unaffected
  // by the delta fix — they are raw forward-filled totals, not deltas.)
  assert.deepEqual(detail.chart.xLabels, [
    '2026-01-01T00:00:00.000Z', '2026-01-05T00:00:00.000Z', '2026-01-10T00:00:00.000Z',
  ]);
  const spotify = detail.chart.series.find((s) => s.platformKey === 'spotify');
  // 2026-09-25 optimize-16 w0: a platform's album line stays null (pen lifted)
  // until every member reporting on it has entered — R2's spotify first reads
  // 01-05, so 01-01's R1-only partial sum (1000) is not the album's Spotify
  // total, and the old 1000 → 1500 step drew R2 joining as a week of streams.
  // Apple never carries a leading 0 (absent ≠ zero). Joins are chart.joined.
  assert.deepEqual(spotify.points, [null, 1500, 2200], 'spotify = R1+R2 forward-filled once both entered');
  const apple = detail.chart.series.find((s) => s.platformKey === 'applemusic');
  assert.deepEqual(apple.points, [null, null, 300]);
  assert.deepEqual(detail.chart.joined, [
    { date: '2026-01-01', platformKey: 'spotify', members: 1, baseline: 1000 },
    { date: '2026-01-05', platformKey: 'spotify', members: 1, baseline: 500 },
    { date: '2026-01-10', platformKey: 'applemusic', members: 1, baseline: 300 },
  ], 'each member first reading is a joined marker, not a gain');

  // Table: per-platform combined totals unchanged, but weekly deltas now sum
  // per-member SAFE deltas restricted to that platform. spotify: only R1's
  // spotify series has a prior anchor before the cutoff (R2's spotify started
  // 01-05, inside the window) → +500, not the old fabricated +1200 (which
  // summed R1's real +500 AND R2's baseline 700 as if both were growth). apple
  // has only R2's single capture (01-10) → still honestly null.
  const spotRow = detail.table.find((r) => r.platformKey === 'spotify');
  assert.equal(spotRow.total, 2200);
  assert.equal(spotRow.week, 700, 'spotify: R1 +500 + R2 +200 (each over its own span)');
  assert.equal(spotRow.source, 'imported', 'all members agree on provenance');
  const appleRow = detail.table.find((r) => r.platformKey === 'applemusic');
  assert.equal(appleRow.total, 300);
  assert.equal(appleRow.week, null);

  assert.equal(detail.total.total, 2500);
  assert.equal(detail.total.week, 700, 'total row week mirrors the combined summary delta');

  // Member breakdown in track order with per-song totals + weekly deltas.
  assert.deepEqual(detail.members.map((m) => m.id), [R1, R2]);
  assert.equal(detail.members[0].title, 'Song A');
  assert.equal(detail.members[0].total, 1500);
  assert.equal(detail.members[0].combinedGain.gain, 500, 'R1: 1500 - 1000 (01-01 anchor)');
  assert.equal(detail.members[1].total, 1000);
  assert.equal(detail.members[1].combinedGain.gain, 200, 'R2: spotify 700 − 500 over 5 days (apple joined)');
  assert.deepEqual(detail.members[1].combinedGain.coverage, { n: 1, of: 2 }, 'apple has no prior reading → 1 of 2 services');

  // The parent has no metric points of its own → signals stay honestly empty.
  assert.deepEqual(detail.signals, []);

  // History: combined catalog totals bucketed weekly (latest capture wins).
  assert.ok(detail.history.length >= 1);
  assert.equal(detail.history[0].value, 2500);
  closeDatabase();
});

test("group named after its title-track does not double: title-track member hidden from nested list but still counts in the rollup", () => {
  freshDb();
  const db = getDb();

  // Local seed helper: canonical_key is caller-supplied (not forced to 'title:'+id).
  function seedTitled(db, id, title, canonKey, date) {
    db.prepare(`INSERT INTO releases (id,account_id,title,release_type,release_date,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,'single',?,?,'{}',?,?)`).run(id, A1, title, date, canonKey, NOW, NOW);
  }

  const TT = 'tttttttt-0000-0000-0000-000000000001'; // title-track: "The Daydreamer"
  const M2 = 'mmmmmmmm-0000-0000-0000-000000000002'; // non-title member: "Marlow"

  seedAccount(db, A1, 'Elias Thorne');
  seedTitled(db, TT, 'The Daydreamer', 'title:the daydreamer', '2026-02-28');
  seedTitled(db, M2, 'Marlow', 'title:marlow', '2026-02-14');

  // Title-track has two spotify points; Marlow also two.
  seedPoint(db, TT, 'spotify', '2026-01-01T00:00:00.000Z', 1000);
  seedPoint(db, TT, 'spotify', '2026-01-10T00:00:00.000Z', 1500);
  seedPoint(db, M2, 'spotify', '2026-01-05T00:00:00.000Z', 500);
  seedPoint(db, M2, 'spotify', '2026-01-10T00:00:00.000Z', 500);

  // Album is named after the title-track; canonical_key will be 'group:the daydreamer'.
  const g = createReleaseGroup({
    accountId: A1,
    title: 'The Daydreamer',
    releaseType: 'album',
    memberReleaseIds: [TT, M2],
  });

  const result = loadDiscography(A1);

  // (a) Exactly ONE top-level release whose normalized title is 'the daydreamer',
  //     and it must be the group (isGroup===true).
  const daydreamerRows = result.releases.filter(
    (r) => r.title.toLowerCase().trim() === 'the daydreamer'
  );
  assert.equal(daydreamerRows.length, 1, 'exactly one top-level "The Daydreamer" row (no doubling)');
  const group = daydreamerRows[0];
  assert.equal(group.id, g.id, 'the surviving row is the group container');
  assert.equal(group.isGroup, true, 'row is marked isGroup');

  // (b) OWNER RULING 2026-07-02: nested members show the FULL membership,
  //     self-titled title-track INCLUDED, in track order — a count of "2 songs"
  //     listing 1 row reads as a data gap.
  assert.deepEqual(
    group.members.map((m) => m.title),
    ['The Daydreamer', 'Marlow'],
    'full membership nested, title-track first (track order)'
  );

  // (c) memberCount matches the nested rows AND the group detail page.
  assert.equal(group.memberCount, 2, 'memberCount === 2 (full membership)');

  // (d) Rollup still counts the title-track's streams.
  //     TT latest = 1500, M2 latest = 500 → group total = 2000.
  assert.equal(group.total, 2000, 'title-track streams still in group total (1500 + 500)');
  //     Spark: forward-fill union over 01-01, 01-05, 01-10.
  //       01-01: TT=1000, M2=0 (not yet) → 1000
  //       01-05: TT=1000 (carried), M2=500 → 1500
  //       01-10: TT=1500, M2=500 → 2000
  // 2026-09-25 optimize-16 w0: the spark starts once every member lane has
  // entered (M2 first reads 01-05); 01-01's TT-only 1000 drew M2 joining.
  assert.deepEqual(group.spark, [1500, 2000], 'spark includes title-track contribution');

  // (e) Sources include 'spotify' (from both members, including the hidden title-track).
  assert.ok(group.sources.includes('spotify'), 'spotify present in group sources');

  closeDatabase();
});

test('loadReleaseDetail(member) is unaffected by membership; detail for a non-group has no group keys', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);

  const before = loadReleaseDetail(A1, R1);
  createReleaseGroup({ accountId: A1, title: 'Album X', releaseType: 'album', memberReleaseIds: [R1, R2] });
  const after = loadReleaseDetail(A1, R1);

  assert.deepStrictEqual(after, before, 'a member release reads identically grouped or not');
  assert.ok(!('isGroup' in after), 'non-group detail carries no group keys');
  closeDatabase();
});

// ─────────────────────────────────────────────────────────────────────────────
// KH-02: group rollups must route through _safeWeeklyDelta (tracking-start-
// aware), not the unsafe _weeklyDelta. A naive combined-series delta fabricates
// a huge weekly gain when every member's tracking began INSIDE the 7-day window
// (their whole lifetime total gets counted as "this week" growth). This is the
// real-world case verified in the audit: an 11-member album whose members were
// all first-captured inside the window produced a fabricated +66,900 delta.
// ─────────────────────────────────────────────────────────────────────────────
test('KH-02: group rollup week delta is honest (null) when every member first-captured inside the window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  // 11 members, each with a SINGLE spotify capture dated 2026-04-10 — i.e. every
  // member's tracking began inside the 7-day window ending 2026-04-10 (cutoff
  // 2026-04-03). None has a prior anchor, so none should contribute to the
  // weekly delta — the honest answer is null/0, never the sum of their totals.
  const memberIds = [];
  let expectedTotal = 0;
  for (let i = 0; i < 11; i++) {
    const id = `bbbbbbbb-0000-0000-0000-00000000${String(i).padStart(4, '0')}`;
    const streams = 1000 * (i + 1); // 1000, 2000, ... 11000 → sum = 66,000
    memberIds.push(id);
    expectedTotal += streams;
    seedRelease(db, id, A1, `Track ${i + 1}`, '2026-04-01');
    seedPoint(db, id, 'spotify', '2026-04-10T00:00:00.000Z', streams);
  }

  const g = createReleaseGroup({
    accountId: A1, title: 'Fresh Album', releaseType: 'album', memberReleaseIds: memberIds,
  });

  const result = loadDiscography(A1);
  const group = result.releases.find((r) => r.id === g.id);
  assert.ok(group, 'group row present at top level');
  assert.equal(group.total, expectedTotal, 'total is still the honest cumulative sum (66,000)');

  // KH-02: the fix. Before the fix, weekAbs/weekDelta fabricated the ENTIRE
  // 66,000 as "this week" growth (every member's only capture landed inside the
  // window, so a naive delta over the combined series treated it all as gain).
  // After the fix, no member has a valid prior anchor, so the rollup delta is
  // honestly null — NOT the sum of member totals.
  assert.equal(group.combinedGain.gain, null, 'no member has a prior anchor — weekAbs must be null, not a fabricated sum');
  assert.equal(group.combinedGain.pct, null, 'weekDelta must be null alongside weekAbs');

  // Same assertion against the Discography summary's "Top release" spark/value
  // path (_groupRollup) — the top-3 / summary rollup must agree with the table row.
  const top3 = result.topReleases.find((r) => r.id === g.id);
  assert.ok(top3, 'group present in topReleases (its total makes it #1)');
  assert.equal(top3.combinedGain.gain, null, '_groupRollup must also report the honest null delta');
  closeDatabase();
});

// ─────────────────────────────────────────────────────────────────────────────
// KH-02 follow-up: the flagged remaining unsafe-_weeklyDelta call site was in
// _loadGroupReleaseDetail (the loadReleaseDetail(group) path), not just
// _groupRollup/loadDiscography. Three sites there summed member series with the
// naive _weeklyDelta:
//   - the catalog "Total streams" delta (over the combined member series)
//   - each per-platform table row's delta (over the combined per-platform series)
//   - each member's own delta (over that member's own per-platform-summed total,
//     which has the same staggered-tracking-start hazard within one release)
// All three must route through _safeWeeklyDelta so a member (or a member's
// platform) whose tracking began INSIDE the window contributes 0, not its
// baseline total, to the delta.
// ─────────────────────────────────────────────────────────────────────────────
test('KH-02 follow-up: loadReleaseDetail(group) week deltas are honest (null) when every member first-captured inside the window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  // 5 members, each with a SINGLE spotify capture dated 2026-04-10 — every
  // member's tracking began inside the 7-day window ending 2026-04-10 (cutoff
  // 2026-04-03). None has a prior anchor, so the release-DETAIL page's summary,
  // per-platform table, total row, and per-member breakdown must all report a
  // null/honest weekly delta — never the sum of member totals.
  const memberIds = [];
  let expectedTotal = 0;
  for (let i = 0; i < 5; i++) {
    const id = `dddddddd-0000-0000-0000-00000000${String(i).padStart(4, '0')}`;
    const streams = 1000 * (i + 1); // 1000..5000 → sum = 15,000
    memberIds.push(id);
    expectedTotal += streams;
    seedRelease(db, id, A1, `Fresh Track ${i + 1}`, '2026-04-01');
    seedPoint(db, id, 'spotify', '2026-04-10T00:00:00.000Z', streams);
  }

  const g = createReleaseGroup({
    accountId: A1, title: 'Fresh Album Detail', releaseType: 'album', memberReleaseIds: memberIds,
  });

  const detail = loadReleaseDetail(A1, g.id);
  assert.equal(detail.isGroup, true);
  assert.equal(detail.total.total, expectedTotal, 'total is still the honest cumulative sum (15,000)');

  // The fix: summary "Total streams" delta must be null/0, not a fabricated
  // 15,000 gain.
  const totalCard = detail.summary.find((s) => s.label === 'Total streams');
  assert.equal(totalCard.value, expectedTotal);
  assert.equal(totalCard.delta, null, 'no member has a prior anchor — summary delta must be null, not a fabricated sum');

  // Total row mirrors the same honest null.
  assert.equal(detail.total.week, null, 'total row week must be null, not the fabricated sum');

  // Per-platform table: spotify combines all 5 members, none with a prior
  // anchor — must be null, not 15,000.
  const spotRow = detail.table.find((r) => r.platformKey === 'spotify');
  assert.equal(spotRow.total, expectedTotal);
  assert.equal(spotRow.week, null, 'per-platform table delta must be null, not a fabricated sum');

  // Per-member breakdown: each member has only ONE capture (no prior at all,
  // let alone one before the cutoff) — every member's own weekAbs must be null.
  assert.equal(detail.members.length, 5);
  for (const m of detail.members) {
    assert.equal(m.combinedGain.gain, null, `member ${m.title} has no prior anchor — its own weekAbs must be null`);
  }
  closeDatabase();
});

test('KH-02 follow-up: loadReleaseDetail(group) week delta sums only members with a valid prior anchor (mixed staggered start)', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);
  const g = createReleaseGroup({
    accountId: A1, title: 'Album X', releaseType: 'album',
    releaseDate: '2026-01-01', memberReleaseIds: [R1, R2],
  });

  // Reuses the standard seedCatalog fixture: R1 spotify tracking started 01-01
  // (before the 7-day cutoff of 01-03) → genuine +500 (1000→1500). R2's spotify
  // (first capture 01-05) and apple (first capture 01-10) both started INSIDE
  // the window → excluded. The honest detail-page delta is +500 (R1 only), not
  // the naive combined-series delta of +1500 (which would count R2's full
  // baseline as growth).
  const detail = loadReleaseDetail(A1, g.id);
  const totalCard = detail.summary.find((s) => s.label === 'Total streams');
  // numbers-17 U2 (owner ruling 2026-10-12): each lane is differenced against
  // its same-basis reading NEAREST to 7 days back, at least 4 days older
  // (weekly-streams MIN_SPAN_DAYS), with the real span carried. R2's spotify
  // 01-05 → 01-10 is a 5-day span (+200), so it now counts beside R1's +500
  // (9-day span); R2's apple (one reading, 01-10) is still a joined marker.
  assert.equal(totalCard.delta, 700, 'R1 +500 and R2 spotify +200; R2 apple has no prior');
  assert.equal(detail.total.week, 700);

  const spotRow = detail.table.find((r) => r.platformKey === 'spotify');
  assert.equal(spotRow.week, 700, 'spotify = R1 +500 + R2 +200, never R2s 700 baseline');

  const r1Member = detail.members.find((m) => m.id === R1);
  const r2Member = detail.members.find((m) => m.id === R2);
  assert.equal(r1Member.combinedGain.gain, 500, 'R1 has a genuine prior anchor before the cutoff');
  assert.equal(r2Member.combinedGain.gain, 200, 'R2 spotify 01-05 → 01-10 (5 days); apple joined');
  closeDatabase();
});

// ─────────────────────────────────────────────────────────────────────────────
// KH-01: the Discography summary's "Top release" / "Fastest this week" KPIs
// must be derived from the GROUPED view (album/EP counts as one entity with its
// rollup total/delta), not the flat per-release loop. Before the fix, an album
// could never win either badge even when its combined streams or its combined
// weekly gain exceeded every single release in the catalog.
// ─────────────────────────────────────────────────────────────────────────────
test('KH-01: summary Top release / Fastest this week are derived from the grouped view', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');

  // Two ungrouped singles, individually bigger than either album member alone.
  const S1 = 'cccccccc-0000-0000-0000-000000000001'; // total 5000, flat (no gain)
  const S2 = 'cccccccc-0000-0000-0000-000000000002'; // total 4000, flat (no gain)
  seedRelease(db, S1, A1, 'Solo Hit', '2026-01-01');
  seedRelease(db, S2, A1, 'Solo Deep Cut', '2026-01-05');
  seedPoint(db, S1, 'spotify', '2026-04-02T00:00:00.000Z', 5000);
  seedPoint(db, S1, 'spotify', '2026-04-10T00:00:00.000Z', 5000);
  seedPoint(db, S2, 'spotify', '2026-04-02T00:00:00.000Z', 4000);
  seedPoint(db, S2, 'spotify', '2026-04-10T00:00:00.000Z', 4000);

  // Album members: individually smaller than S1, but their ROLLUP (3000+3200=6200)
  // exceeds every standalone release (5000, 4000). Both members' tracking started
  // BEFORE the window (captures on both 04-02 and 04-10), so the rollup delta is
  // a genuine, safe +1000 (500+500 real per-member gains).
  const A_M1 = 'cccccccc-0000-0000-0000-000000000003';
  const A_M2 = 'cccccccc-0000-0000-0000-000000000004';
  seedRelease(db, A_M1, A1, 'Album Track 1', '2026-01-10');
  seedRelease(db, A_M2, A1, 'Album Track 2', '2026-01-15');
  seedPoint(db, A_M1, 'spotify', '2026-04-02T00:00:00.000Z', 2500);
  seedPoint(db, A_M1, 'spotify', '2026-04-10T00:00:00.000Z', 3000); // +500
  seedPoint(db, A_M2, 'spotify', '2026-04-02T00:00:00.000Z', 2700);
  seedPoint(db, A_M2, 'spotify', '2026-04-10T00:00:00.000Z', 3200); // +500

  const g = createReleaseGroup({
    accountId: A1, title: 'Big Album', releaseType: 'album', memberReleaseIds: [A_M1, A_M2],
  });

  const result = loadDiscography(A1);

  const topCard = result.summary.find((s) => s.label === 'Top release');
  assert.equal(topCard.releaseId, g.id, 'the album group wins Top release (6200 > every single release)');
  assert.equal(topCard.value, 6200, 'Top release value is the group rollup total');

  const fastestCard = result.summary.find((s) => s.key === 'fastest');
  assert.equal(fastestCard.releaseId, g.id, 'the album group wins Fastest this week (+1000 > 0 for the flat singles)');
  assert.equal(fastestCard.value, 1000, 'Fastest this week value is the group rollup safe weekly gain (+500 + +500)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// PERF-154-6 (unit A3, DB quick wins) — finding 5: _loadGroupReleaseDetail's
// member-row resolution used to be one getRelease.get() per member id; it now
// batches with WHERE id IN (...) AND account_id = ?, then rebuilds the array
// in the ORIGINAL memberIds order (dropping any id with no matching row) so
// track order and dangling-pointer tolerance are unchanged.
// ---------------------------------------------------------------------------

test('PERF-154-6 finding 5: loadReleaseDetail(group) member order matches the ORIGINAL track order, not row-fetch order', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);
  // R2 then R1 — the OPPOSITE of their natural id/insert order — so a naive
  // "fetch order" bug (e.g. an unordered IN() result) would be caught.
  const g = createReleaseGroup({
    accountId: A1, title: 'Reordered Album', releaseType: 'album', memberReleaseIds: [R2, R1],
  });
  const detail = loadReleaseDetail(A1, g.id);
  assert.equal(detail.isGroup, true);
  assert.equal(detail.memberCount, 2);
  assert.deepEqual(detail.members.map((m) => m.id), [R2, R1], 'members ship in the group\'s own membership order, not id/fetch order');
  closeDatabase();
});

test('PERF-154-6 finding 5: a dangling member pointer (release row deleted, release_tracks pointer left behind) is silently skipped, not thrown', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);
  const g = createReleaseGroup({
    accountId: A1, title: 'Dangling Album', releaseType: 'album', memberReleaseIds: [R1, R2],
  });
  // Simulate a dangling pointer: delete R2's own release row directly (bypassing
  // the group write-model, which would normally keep membership consistent),
  // leaving release_tracks' member_release_id payload pointing at a release
  // that no longer exists.
  db.prepare('DELETE FROM releases WHERE id = ?').run(R2);

  const detail = loadReleaseDetail(A1, g.id);
  assert.equal(detail.isGroup, true);
  assert.equal(detail.memberCount, 1, 'the dangling member is silently dropped, not fabricated or thrown');
  assert.deepEqual(detail.members.map((m) => m.id), [R1]);
  closeDatabase();
});

test('PERF-154-6 finding 5: a member release re-owned by ANOTHER account is excluded, not fetched cross-tenant', () => {
  freshDb();
  const db = getDb();
  seedCatalog(db);
  const g = createReleaseGroup({
    accountId: A1, title: 'Isolated Album', releaseType: 'album', memberReleaseIds: [R1, R2],
  });
  // The batched fetch is `WHERE id IN (...) AND account_id = ?` — it must
  // still exclude a member row that exists but is owned by a DIFFERENT
  // account, exactly like the old per-id `getRelease.get(mid, accountId)`
  // would (it filtered on account_id too, so a foreign-owned id returned
  // undefined and got dropped by .filter(Boolean)).
  const A2 = 'aaaaaaaa-0000-0000-0000-0000000000a2';
  seedAccount(db, A2, 'Other Artist');
  db.prepare('UPDATE releases SET account_id = ? WHERE id = ?').run(A2, R2);

  const detail = loadReleaseDetail(A1, g.id);
  assert.equal(detail.isGroup, true);
  assert.equal(detail.memberCount, 1, 'the foreign-owned member is excluded, not cross-tenant-fetched');
  assert.deepEqual(detail.members.map((m) => m.id), [R1]);
  closeDatabase();
});
