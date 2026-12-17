'use strict';

// FIX-154 (adversarial refutation → regression): the bootstrap-import freshness
// gate inferred its baseline date with `String(stamp).slice(0, 10)` — the UTC
// date — while snapshot/comment files are NAMED with the LOCAL date
// (electron/store/shared/local-date.js, used by analytics-store.js). West of
// UTC the two calendars disagree for the whole local evening, so an import
// completing after local ~18:00 stamped a baseline one local day AHEAD of the
// files the scraper wrote minutes later. Those files were neither
// strictly-newer-dated nor on the boundary day → skipped, and permanently so
// once the next day's floor locked in. The owner runs US Central: the exact
// affected population.
//
// A timezone is process-global, so the TZ-varying assertions run in pinned
// CHILD PROCESSES. Everything else is a pure-function test on the extracted
// `localDateKeyFromStamp` / `_watermarkFor` pair.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const E2E_FIXTURE = path.join(__dirname, 'fixtures', 'import-freshness-tz-e2e.cjs');

// TZs with no DST, chosen so the expected date math is unambiguous:
//   Etc/GMT+11 is UTC-11 (west — the failing side)
//   Etc/GMT-11 is UTC+11 (east)
const WEST = 'Etc/GMT+11';
const EAST = 'Etc/GMT-11';

function runInTz(tz, code) {
  const out = execFileSync(process.execPath, ['-e', code], {
    cwd: ROOT,
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
  });
  return JSON.parse(out.trim().split('\n').pop());
}

// ---------------------------------------------------------------------------
// 1. The pure helper: baseline and filename must come from ONE calendar.
// ---------------------------------------------------------------------------

test('local-date helper: stamp → local calendar day, not the UTC day', () => {
  const probe = `
    const { localDateKey, localDateKeyFromStamp } = require('./electron/store/shared/local-date');
    const stamp = '2026-08-31T02:00:00.000Z';
    process.stdout.write(JSON.stringify({
      fromStamp: localDateKeyFromStamp(stamp),
      fromDate: localDateKey(new Date(stamp)),
      utcSlice: stamp.slice(0, 10),
      nullish: localDateKeyFromStamp(''),
      garbage: localDateKeyFromStamp('not-a-date'),
    }));
  `;

  const west = runInTz(WEST, probe);
  assert.equal(west.fromStamp, '2026-08-30',
    'UTC-11: 02:00Z is still the previous local day');
  assert.equal(west.utcSlice, '2026-08-31');
  assert.notEqual(west.fromStamp, west.utcSlice,
    'this TZ must actually exercise the divergence, else the test proves nothing');
  assert.equal(west.fromStamp, west.fromDate, 'both helper entry points agree');

  const east = runInTz(EAST, probe);
  assert.equal(east.fromStamp, '2026-08-31',
    'UTC+11: 02:00Z is already 13:00 the same local day');

  // "No signal" stays null rather than becoming an invented date.
  assert.equal(west.nullish, null);
  assert.equal(west.garbage, null);
});

test('local-date helper: DST transitions are handled by wall-clock field reads', () => {
  // US spring-forward 2026-03-08 (02:00 → 03:00 local) and fall-back
  // 2026-11-01 (02:00 → 01:00 local). A day-granular key must be stable across
  // both; the repeated hour maps to the same local date twice, which is
  // correct. No offset arithmetic happens in the helper, so there is no
  // interval for a transition to skew.
  const probe = `
    const { localDateKeyFromStamp } = require('./electron/store/shared/local-date');
    process.stdout.write(JSON.stringify({
      // 2026-03-08 local, either side of the 08:00Z spring-forward
      springBefore: localDateKeyFromStamp('2026-03-08T07:59:00.000Z'),
      springAfter:  localDateKeyFromStamp('2026-03-08T08:01:00.000Z'),
      // 2026-11-01 local, either side of the 06:00Z fall-back (the repeated hour)
      fallFirst:  localDateKeyFromStamp('2026-11-01T05:30:00.000Z'),
      fallSecond: localDateKeyFromStamp('2026-11-01T06:30:00.000Z'),
      // the local midnights bounding the fall-back day
      fallDayStart: localDateKeyFromStamp('2026-11-01T05:00:01.000Z'),
      nextDayStart: localDateKeyFromStamp('2026-11-02T06:00:01.000Z'),
    }));
  `;
  const r = runInTz('America/Chicago', probe);
  assert.equal(r.springBefore, '2026-03-08');
  assert.equal(r.springAfter, '2026-03-08', 'spring-forward does not shift the date key');
  assert.equal(r.fallFirst, '2026-11-01');
  assert.equal(r.fallSecond, '2026-11-01',
    'both passes of the repeated hour belong to the same local date');
  assert.equal(r.fallDayStart, '2026-11-01');
  assert.equal(r.nextDayStart, '2026-11-02', 'the day still advances exactly once');
});

// ---------------------------------------------------------------------------
// 2. The gate's baseline inference, evaluated under pinned TZs.
// ---------------------------------------------------------------------------

const WATERMARK_PROBE = `
  const path = require('path');
  const ELEC = require.resolve('electron');
  require.cache[ELEC] = { id: ELEC, filename: ELEC, loaded: true,
    exports: { app: { getPath: () => require('os').tmpdir() } } };
  const bi = require('./electron/v2/import/bootstrap-import');
  const { localDateKeyFromStamp } = require('./electron/store/shared/local-date');
  const STAMP = '2026-08-31T02:00:00.000Z'; // local evening 2026-08-30 west of UTC

  const legacy = bi._watermarkFor({
    status: 'complete', last_attempt_at: STAMP, counts: {},
  });
  const nullWm = bi._watermarkFor({
    status: 'complete', last_attempt_at: STAMP,
    last_imported_through: null, last_imported_at: STAMP, counts: {},
  });
  const recorded = bi._watermarkFor({
    status: 'complete', last_attempt_at: STAMP,
    last_imported_through: '2025-03-01', last_imported_at: STAMP,
  });
  const none = bi._watermarkFor({ status: 'complete' });

  // The evening scrape: a file named with the LOCAL date, written 1s after the
  // run's stamp. It must re-open the account.
  const localToday = localDateKeyFromStamp(STAMP);
  const floorFromNull = bi._freshnessFloor(
    { status: 'complete', last_attempt_at: STAMP,
      last_imported_through: null, last_imported_at: STAMP },
    [{ date: localToday, mtimeMs: Date.parse(STAMP) + 1000 }]
  );
  const floorFromLegacy = bi._freshnessFloor(
    { status: 'complete', last_attempt_at: STAMP, counts: {} },
    [{ date: localToday, mtimeMs: Date.parse(STAMP) + 1000 }]
  );
  // ...and a file predating the run on that same boundary day must NOT.
  const floorStale = bi._freshnessFloor(
    { status: 'complete', last_attempt_at: STAMP,
      last_imported_through: null, last_imported_at: STAMP },
    [{ date: localToday, mtimeMs: Date.parse(STAMP) - 1000 }]
  );

  process.stdout.write(JSON.stringify({
    localToday, utcSlice: STAMP.slice(0, 10),
    legacyThrough: legacy.through, legacyAt: legacy.at,
    nullThrough: nullWm.through, nullAt: nullWm.at,
    recordedThrough: recorded.through,
    noneThrough: none.through,
    floorFromNull, floorFromLegacy, floorStale,
  }));
`;

test('watermark baseline lives on the LOCAL-date calendar in every TZ', () => {
  for (const tz of [WEST, EAST, 'America/Chicago', 'UTC']) {
    const r = runInTz(tz, WATERMARK_PROBE);

    assert.equal(r.legacyThrough, r.localToday,
      `[${tz}] legacy baseline must be the local date, not ${r.utcSlice}`);
    assert.equal(r.nullThrough, r.localToday,
      `[${tz}] recorded-null baseline must be the local date`);
    assert.equal(r.recordedThrough, '2025-03-01',
      `[${tz}] an explicitly recorded watermark still wins untouched`);
    assert.equal(r.noneThrough, null,
      `[${tz}] an uninferable baseline stays "no freshness signal"`);

    // The refutation itself: the evening scrape re-opens the account.
    assert.equal(r.floorFromNull, r.localToday,
      `[${tz}] a locally-dated file written after the run must re-open (null watermark)`);
    assert.equal(r.floorFromLegacy, r.localToday,
      `[${tz}] ...and likewise from a legacy entry`);
    // The boundary-day mtime rule still keys off the CORRECTED date.
    assert.equal(r.floorStale, null,
      `[${tz}] a boundary-day file older than the run must not re-open`);
  }
});

test('west of UTC actually diverges (guards the test itself from going vacuous)', () => {
  const r = runInTz(WEST, WATERMARK_PROBE);
  assert.notEqual(r.localToday, r.utcSlice);
  assert.equal(r.utcSlice, '2026-08-31');
  assert.equal(r.localToday, '2026-08-30');
  // Pre-fix, legacyThrough was r.utcSlice and floorFromLegacy was null.
  assert.notEqual(r.legacyThrough, r.utcSlice,
    'REGRESSION: baseline fell back to the UTC date — the permanent-skip hole is open again');
});

// ---------------------------------------------------------------------------
// 3. End-to-end, TZ-pinned child process: the evening scrape reaches SQLite.
// ---------------------------------------------------------------------------

function runE2e(tz) {
  const out = execFileSync(process.execPath, [E2E_FIXTURE], {
    cwd: ROOT,
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
  });
  const line = out.split('\n').find(l => l.startsWith('__FIX154__'));
  assert.ok(line, `fixture produced no result line; output was:\n${out}`);
  return JSON.parse(line.slice('__FIX154__'.length));
}

test('e2e (TZ-pinned): an evening scrape after a zero-file completion is imported, not skipped forever', () => {
  for (const tz of [WEST, EAST, 'America/Chicago']) {
    const r = runE2e(tz);
    assert.equal(r.pass1HasWatermarkKey, true,
      `[${tz}] the zero-dated-file completion records the watermark key explicitly`);
    assert.equal(r.pass1Watermark, null,
      `[${tz}] ...as null — this is the branch the hole lived in`);
    assert.equal(r.importedFollowers, 4242,
      `[${tz}] the locally-dated scrape written after the import MUST reach SQLite`);
    assert.equal(r.finalWatermark, r.localToday,
      `[${tz}] the watermark advances to that local date and settles`);
  }
});

test('e2e: the divergent case is exercised at whatever hour the suite runs', () => {
  // Whether a given offset puts "now" on a different UTC date depends on the
  // wall-clock hour, so no single zone can be asserted unconditionally. UTC-12
  // and UTC+12 partition the day between them: UTC-12 diverges while the UTC
  // hour is < 12, UTC+12 while it is >= 12. At least one therefore always runs
  // the genuinely-divergent scenario, at every hour, with no flake window.
  const results = ['Etc/GMT+12', 'Etc/GMT-12'].map(tz => ({ tz, ...runE2e(tz) }));
  assert.ok(results.some(r => r.utcDiffersFromLocal),
    `expected one of UTC-12/UTC+12 to straddle the UTC date boundary; got ${JSON.stringify(
      results.map(r => ({ tz: r.tz, local: r.localToday, utc: r.utcToday })))}`);
  for (const r of results) {
    assert.equal(r.importedFollowers, 4242,
      `[${r.tz}] the evening scrape must reach SQLite (local=${r.localToday} utc=${r.utcToday})`);
  }
});
