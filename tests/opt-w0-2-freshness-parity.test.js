'use strict';

// tests/opt-w0-2-freshness-parity.test.js — optimize-16 wave 0, unit
// w0-2-freshness (2026-09-25, fix round).
//
// ONE freshness definition, two runtimes. The definition lives in
// electron/v2/read-models/presentation/freshness.js (main process) and is
// mirrored into renderer/social/adapters/_shared/freshness.js (the renderer
// cannot require a main-process module). This file fails when one side
// changes alone, and proves the renderer's Connections board answers through
// the mirror rather than a second definition of its own:
//   1. the mirror region is textually identical (only `export` differs);
//   2. both runtimes return the same record for every fixture;
//   3. the renderer's `newestCaptureDate` is `newestWrite` over the two lanes;
//   4. connections-adapter.js imports its freshness from the shared module and
//      keeps no private "newer of two dates" logic.
//
// Fixtures are REAL clone-derived dates (scratchpad/profile/
// fanmetrics.sqlite, read-only): Elias Thorne soundcloud heartbeat
// 2026-08-18T17:02:10.636Z vs daily_snapshots 2026-09-21; Delia youtubemusic
// 2026-08-19T16:00:39.619Z vs 2026-09-24; Apple age/gender last windows
// 2026-08-04 (Elias) and 2026-07-18 (Delia).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MAIN_PATH = path.join(ROOT, 'electron/v2/read-models/presentation/freshness.js');
const TWIN_PATH = path.join(ROOT, 'renderer/social/adapters/_shared/freshness.js');
const MAIN = require(MAIN_PATH);

function mirrorRegion(text) {
  const a = text.indexOf('// (begin mirror — keep identical)');
  const b = text.indexOf('// (end mirror)', a);
  assert.ok(a >= 0 && b > a, 'mirror markers present');
  return text.slice(a, b);
}

test('parity · the renderer mirror is textually identical to the main module', () => {
  const main = mirrorRegion(fs.readFileSync(MAIN_PATH, 'utf8')).trim();
  const twin = mirrorRegion(fs.readFileSync(TWIN_PATH, 'utf8'))
    .replace(/^export (const|function) /gm, '$1 ')
    .trim();
  assert.equal(twin, main, 'edit BOTH freshness modules or neither');
});

const SOURCES = {
  maxSoundcloud: [
    { source: 'connection_freshness', date: '2026-08-18T17:02:10.636Z' },
    { source: 'daily_snapshots', date: '2026-09-21' },
  ],
  deliaYtm: [
    { source: 'connection_freshness', date: '2026-08-19T16:00:39.619Z' },
    { source: 'daily_snapshots', date: '2026-09-24' },
  ],
  tie: [{ source: 'a', date: '2026-09-21' }, { source: 'b', date: '2026-09-21T09:00:00Z' }],
  absent: [{ source: 'a', date: null }, { source: 'b', date: '' }, { source: 'c', date: '2026-02-31' }],
  empty: [],
};
const APPLE = {
  max: { platformKey: 'apple', capturedAt: '2026-08-04', dimensions: [{ dimension: 'age' }, { dimension: 'gender' }],
    windows: ['2026-08-04', '2026-07-31', '2026-06-10'].map((d) => ({ capturedAt: d, dimensions: [{ dimension: 'age' }, { dimension: 'gender' }] })) },
  delia: { platformKey: 'apple', capturedAt: '2026-07-18', dimensions: [{ dimension: 'age' }, { dimension: 'gender' }] },
  // A kind missing from the latest window still gets its own last date.
  split: { platformKey: 'x', capturedAt: '2026-09-20', dimensions: [{ dimension: 'age' }],
    windows: [{ capturedAt: '2026-09-20', dimensions: [{ dimension: 'age' }] }, { capturedAt: '2026-08-01', dimensions: [{ dimension: 'gender' }] }] },
  junk: { capturedAt: 'not a date', dimensions: [{ dimension: 'age' }, {}, null] },
};

test('parity · main and renderer return the same record for every fixture', async () => {
  const TWIN = await import(TWIN_PATH);
  for (const [name, sources] of Object.entries(SOURCES)) {
    assert.deepEqual(TWIN.newestWrite(sources), MAIN.newestWrite(sources), name);
    for (const now of [null, '2026-09-25']) {
      const args = { accountId: 'a', lane: 'streaming:x', sources, now };
      assert.deepEqual(TWIN.laneFreshness(args), MAIN.laneFreshness(args), name + ' ' + now);
    }
  }
  for (const [name, p] of Object.entries(APPLE)) {
    const rows = MAIN.audienceKindRows(p);
    assert.deepEqual(TWIN.audienceKindRows(p), rows, name);
    for (const now of [null, '2026-09-25']) {
      const kinds = MAIN.kindFreshness(rows, { now });
      assert.deepEqual(TWIN.kindFreshness(rows, { now }), kinds, name + ' ' + now);
      for (const cadenceDays of [null, 7, 60]) {
        assert.deepEqual(TWIN.staleKinds(kinds, { cadenceDays }), MAIN.staleKinds(kinds, { cadenceDays }), name + ' ' + cadenceDays);
      }
    }
  }
  for (const gapDays of [null, 0, 2.4, 3, 4, 38]) {
    const cadence = { days: 3, dueSoonDays: 2.4 };
    assert.deepEqual(TWIN.regradeAgainstCadence({ gapDays, cadence }), MAIN.regradeAgainstCadence({ gapDays, cadence }), String(gapDays));
  }
  assert.equal(MAIN.kindFreshness(MAIN.audienceKindRows(APPLE.split), { now: '2026-09-25' }).gender.date, '2026-08-01');
});

test('parity · the renderer newestCaptureDate is newestWrite over the two lanes (heartbeat first)', async () => {
  const TWIN = await import(TWIN_PATH);
  const cases = [
    ['2026-08-18', '2026-09-21'], ['2026-09-23', '2026-09-01'], ['2026-09-21', '2026-09-21'],
    [null, '2026-09-21'], ['2026-09-21', null], [null, null],
  ];
  for (const [f, s] of cases) {
    const want = MAIN.newestWrite([
      { source: 'connection_freshness', date: f },
      { source: 'daily_snapshots', date: s },
    ]);
    assert.deepEqual(TWIN.newestCaptureDate({ freshnessDate: f, snapshotDate: s }), want, f + ' / ' + s);
  }
});

test('parity · connections-adapter.js answers through the shared definition, with no private copy', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/adapters/connections-adapter.js'), 'utf8');
  assert.match(src, /from '\.\/_shared\/freshness\.js'/);
  // 2026-09-25 optimize-16 w0r (r2-freshness): the adapter now reads the REAL
  // `{ demographics, geo }` response through `audienceLoadKindRows` (which
  // calls audienceKindRows inside the shared definition), not audienceKindRows
  // on a top-level `platforms` the IPC never sends.
  for (const fn of ['newestCaptureDate(', 'regradeAgainstCadence(', 'kindFreshness(', 'audienceLoadKindRows(', 'staleKinds(']) {
    assert.ok(src.includes(fn), 'uses ' + fn);
    assert.ok(!new RegExp('function\\s+' + fn.replace('(', '\\s*\\(')).test(src), 'no private ' + fn);
  }
  // No wall-clock read slipped into either definition.
  for (const p of [MAIN_PATH, TWIN_PATH]) {
    const t = fs.readFileSync(p, 'utf8').replace(/\/\/.*$/gm, '');
    assert.ok(!/Date\.now\(|new Date\(\)/.test(t), path.basename(p) + ' reads no wall clock');
  }
});
