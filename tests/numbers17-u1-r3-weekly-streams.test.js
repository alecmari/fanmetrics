'use strict';

// numbers-17 U1 revision 3 — the second critic's repros, kept as permanent
// tests, plus fixture pins for both real artists.
//   1. weeklyGainHistory defaults to ONE artist-wide calendar grid (a ledger:
//      the Sheets "Streams" tab labels row b "week ending end − 7b"), so a
//      lagging platform's restatement lands in the week it happened. The
//      per-platform grid (bucket 0 = the headline) is opt-in: grid 'platform'.
//   2. combinedLine says "N of M tracks" (rule 5); lifetimeLine states its
//      data-through day and names a lagging service (rule 1).
//   3. History perPlatform uses gain/fromDate/toDate like PlatformWeek; the
//      old abs/from/to are non-enumerable deprecated aliases.
//   4. Spotify's own 7-day figure falls back to the newest in-window reading
//      that carries it, and states each lane's day.
//   5. lanesFromPoints keeps no hidden reference map on the lane.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ws = require('../electron/v2/read-models/presentation/weekly-streams');
const reg = require('../electron/v2/read-models/presentation/platform-registry');

const P = (platform_key, captured_at, streams, extra) => ({ platform_key, captured_at, streams, ...(extra || {}) });
const L = (platform, owner, rs) => ({
  id: `${owner}|${platform}`, owner, platform,
  readings: rs.map(([day, value, seg = 0, extra]) => ({ day, at: `${day}T12:00:00Z`, value, seg, ...(extra || {}) })),
});

test('history default (artist grid): a lagging platform\'s Sep 12 restatement lands in the week ending Sep 13, as Sheets labels it (critic repro)', () => {
  const lanes = [
    L('spotify', 'a', [['2026-09-13', 100], ['2026-09-20', 200], ['2026-09-27', 300]]),
    L('applemusic', 'a', [['2026-09-06', 500], ['2026-09-12', 450, 1], ['2026-09-19', 470, 1], ['2026-09-25', 490, 1]]),
  ];
  const h = ws.weeklyGainHistory(lanes, { windowDays: 7, endDay: '2026-09-27' });
  const where = Array.from(h.entries()).filter(([, row]) => row.basisChanged.some((x) => x.date === '2026-09-12'));
  assert.equal(where.length, 1);
  const [b, row] = where[0];
  assert.equal(b, 2);
  // Sheets' own label for bucket b on the artist grid: eN − 7b.
  assert.deepEqual([row.grid, row.windowStart, row.windowEnd], ['artist', '2026-09-06', '2026-09-13']);
  assert.deepEqual(row.windows.applemusic, { windowStart: '2026-09-06', windowEnd: '2026-09-13' });
  // Every platform's window in a row is the row's one calendar week.
  for (const r of h.values()) {
    for (const win of Object.values(r.windows)) assert.deepEqual(win, { windowStart: r.windowStart, windowEnd: r.windowEnd });
  }
  // Apple's Sep 19 → 25 gain is in the week ending Sep 27 (bucket 0).
  assert.equal(h.get(0).perPlatform.find((p) => p.platform === 'applemusic').gain, 20);

  // Opt-in platform grid: buckets follow Apple's own end (Sep 25); each entry
  // states its own window and the row has no single calendar week.
  const own = ws.weeklyGainHistory(lanes, { windowDays: 7, endDay: '2026-09-27', grid: 'platform' });
  const ownRow = Array.from(own.values()).find((r) => r.basisChanged.some((x) => x.date === '2026-09-12'));
  assert.equal(ownRow.grid, 'platform');
  assert.equal(ownRow.windowEnd, null);
  assert.deepEqual(ownRow.windows.applemusic, { windowStart: '2026-09-11', windowEnd: '2026-09-18' });
});

test('history: perPlatform names match PlatformWeek (gain/fromDate/toDate); abs/from/to are hidden deprecated aliases', () => {
  const lanes = [L('spotify', 'a', [['2026-09-20', 100], ['2026-09-27', 160]])];
  const e = ws.weeklyGainHistory(lanes).get(0).perPlatform[0];
  assert.deepEqual(Object.keys(e).sort(), ['fromDate', 'gain', 'perWeek', 'platform', 'spanDays', 'spanMaxDays',
    'spanMinDays', 'toDate', 'weeks', 'windowEnd', 'windowStart']);
  assert.deepEqual([e.gain, e.fromDate, e.toDate], [60, '2026-09-20', '2026-09-27']);
  assert.deepEqual([e.abs, e.from, e.to], [60, '2026-09-20', '2026-09-27'], 'deprecated aliases still read');
  assert.equal(JSON.stringify(e).includes('"abs"'), false);
  const head = ws.platformWeek(ws.weeklyStreamsChange(lanes), 'spotify');
  for (const k of ['gain', 'fromDate', 'toDate', 'spanDays', 'perWeek']) assert.equal(e[k], head[k], k);
});

test('combined.tracks + combinedLine: "N of M tracks" when an included service measured fewer than every track (critic repro)', () => {
  const lanes = [
    L('spotify', 'r1', [['2026-09-24', 100], ['2026-10-01', 150]]),
    L('spotify', 'r2', [['2026-09-24', 10], ['2026-10-01', 30]]),
    L('soundcloud', 'r1', [['2026-09-24', 5], ['2026-10-01', 7]]),
    L('soundcloud', 'r2', [['2026-10-01', 4]]), // first reading: not measured
  ];
  const w = ws.weeklyStreamsChange(lanes);
  assert.deepEqual(w.combined.tracks, { measured: 2, total: 2, perService: { min: 1, max: 2 }, complete: false });
  assert.equal(reg.combinedLine(w.combined), '+72 streams across 2 services, over 7 days, 1–2 of 2 tracks per service');
  const one = ws.weeklyStreamsChange(lanes.slice(0, 1), { owners: ['r1', 'r2'] });
  assert.equal(reg.combinedLine(one.combined), '+50 streams across 1 service, over 7 days, 1 of 2 tracks');
  const all = ws.weeklyStreamsChange(lanes.slice(0, 2));
  assert.equal(all.combined.tracks.complete, true);
  assert.equal(reg.combinedLine(all.combined), '+70 streams across 1 service, over 7 days');
  assert.equal(ws.EMPTY_COMBINED.tracks, null);
});

test('lifetimeLine states its data-through day and names a service read more than a week earlier (critic repro)', () => {
  const lanes = [
    L('spotify', 'r', [['2026-09-28', 100], ['2026-10-05', 150]]),
    L('amazon', 'r', [['2026-10-03', 20]]),
    L('youtube', 'r', [['2026-05-25', 900]]),
  ];
  const w = ws.weeklyStreamsChange(lanes);
  assert.deepEqual(w.lifetimeTotal.dataThroughByPlatform.map((x) => [x.platform, x.dataThrough]),
    [['spotify', '2026-10-05'], ['amazon', '2026-10-03'], ['youtube', '2026-05-25']]);
  assert.equal(reg.lifetimeLine(w.lifetimeTotal), '1,070 streams across 3 services, through Oct 3–5 (YouTube through May 25)');
  const same = ws.weeklyStreamsChange(lanes.slice(0, 1));
  assert.equal(reg.lifetimeLine(same.lifetimeTotal), '150 streams across 1 service, through Oct 5');
  // A different year is spelled out.
  assert.equal(reg.lifetimeLine({ value: 5, coverage: { n: 2, of: 2 }, dataThroughTo: '2026-01-03', dataThroughFrom: '2025-12-01',
    dataThroughByPlatform: [{ platform: 'spotify', label: 'Spotify', dataThrough: '2026-01-03' }, { platform: 'youtube', label: 'YouTube', dataThrough: '2025-12-01' }] }),
  '5 streams across 2 services, through Jan 3 (YouTube through Dec 1, 2025)');
});

test("Spotify's own 7-day figure falls back to the newest in-window reading that carries it, per lane day stated (critic repro)", () => {
  const lanes = [
    L('spotify', 'r1', [['2026-09-26', 100], ['2026-10-03', 200, 0, { own7d: 90 }], ['2026-10-04', 210]]),
    L('spotify', 'r2', [['2026-09-27', 50], ['2026-10-02', 60, 0, { own7d: 8 }], ['2026-10-04', 61]]),
    L('spotify', 'r3', [['2026-09-20', 5, 0, { own7d: 1 }], ['2026-10-04', 9]]), // only out of window
  ];
  const sp = ws.platformWeek(ws.weeklyStreamsChange(lanes), 'spotify');
  assert.deepEqual(sp.spotifyOwn7d, {
    value: 98, day: '2026-10-03', fromDay: '2026-10-02', sameDay: false, lanes: 2,
    perLane: [{ owner: 'r1', day: '2026-10-03', value: 90 }, { owner: 'r2', day: '2026-10-02', value: 8 }],
    label: "Spotify's own 7-day figure",
  });
  assert.equal(sp.gain, (210 - 100) + (61 - 50) + (9 - 5), 'the gain is lifetime − lifetime, never the 7-day figure');
});

test('lanesFromPoints keeps no hidden raw-key map on the lane', () => {
  const lanes = ws.lanesFromPoints([P('apple', '2026-09-01', 1000, { basisSeg: 0 }), P('applemusic', '2026-09-04', 500, { basisSeg: 1 })], 'x');
  assert.deepEqual(Object.getOwnPropertyNames(lanes[0]).sort(), ['id', 'owner', 'platform', 'readings']);
});

// ── fixture pins over both real artists ────────────────────────────────────

const FIXTURE = path.join(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (_) { DatabaseSync = null; }
const skipFixture = !DatabaseSync || !fs.existsSync(FIXTURE) ? 'fixture-20261012.sqlite or node:sqlite unavailable' : false;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';

function artistLanes(db, accountId) {
  const rows = db.prepare(`SELECT p.release_id, p.platform_key, p.captured_at, p.streams, p.source, p.payload_json
    FROM release_metric_points p JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? AND p.streams IS NOT NULL ORDER BY p.captured_at, p.id`).all(accountId);
  const byRel = new Map();
  for (const r of rows) {
    if (!byRel.has(r.release_id)) byRel.set(r.release_id, []);
    byRel.get(r.release_id).push({ ...r });
  }
  const lanes = [];
  for (const [id, pts] of byRel) lanes.push(...ws.lanesFromPoints(ws.normalizeCumulativeStreams(pts), id));
  return lanes;
}

test('fixture: artist ids are the names the tests use', { skip: skipFixture }, () => {
  const db = new DatabaseSync(FIXTURE, { readOnly: true });
  try {
    const name = (id) => db.prepare('SELECT name FROM accounts WHERE id = ?').get(id).name;
    assert.equal(name(MAX), 'Elias Thorne');
    assert.equal(name(DELIA), 'Delia Marsh');
  } finally { db.close(); }
});

test('fixture: bucket 0 of the history equals the headline for both artists, and the shared lines are pinned', { skip: skipFixture }, () => {
  const db = new DatabaseSync(FIXTURE, { readOnly: true });
  try {
    const expect = {
      [MAX]: {
        gain: 4842, coverage: { n: 6, of: 7 },
        combined: '\u2248\u2009+4,842 streams across 6 of 7 services, over 7–14 days, 5–11 of 11 tracks per service',
        lifetime: '\u2248\u2009381,774 streams across 7 services, through Oct 3–5 (YouTube through May 25, SoundCloud 5 of 10 tracks through May 25, Amazon Music 1 of 10 tracks through Jun 1)',
        own7d: null,
      },
      [DELIA]: {
        gain: 8521, coverage: { n: 3, of: 3 },
        combined: '\u2248\u2009+8,521 streams across 3 services, over 7–15 days, 81–85 of 85 tracks per service',
        lifetime: '\u2248\u20094,158,212 streams across 3 services, through Oct 4–5',
        own7d: { value: 6341, day: '2026-10-03', fromDay: '2026-09-29', lanes: 81 },
      },
    };
    for (const [acct, e] of Object.entries(expect)) {
      const lanes = artistLanes(db, acct);
      const w = ws.weeklyStreamsChange(lanes);
      assert.equal(reg.combinedLine(w.combined), e.combined, acct);
      assert.equal(reg.lifetimeLine(w.lifetimeTotal), e.lifetime, acct);
      for (const grid of ['platform', 'artist']) {
        const b0 = ws.weeklyGainHistory(lanes, { grid }).get(0).combined;
        assert.deepEqual([b0.gain, b0.coverage], [e.gain, e.coverage], `${acct} ${grid}`);
        assert.deepEqual([w.combined.gain, w.combined.coverage], [e.gain, e.coverage]);
      }
      const own = ws.platformWeek(w, 'spotify').spotifyOwn7d;
      if (e.own7d == null) assert.equal(own, null, 'Elias: no in-window Spotify reading carries a 7-day figure');
      else {
        assert.deepEqual({ value: own.value, day: own.day, fromDay: own.fromDay, lanes: own.lanes }, e.own7d);
        assert.equal(own.sameDay, false);
        assert.equal(own.perLane.length, own.lanes);
      }
    }
  } finally { db.close(); }
});
