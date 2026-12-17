'use strict';

// Release 18 sync safety net (wave 0): electron/v2/sync/shrink-policy.js — each
// trip rule, the near misses that must NOT trip, the org rule, and the 'warn'
// default. Pure; no I/O.

const test = require('node:test');
const assert = require('node:assert/strict');

const sp = require('../electron/v2/sync/shrink-policy');
const { TRAVEL_ARTIST } = require('../electron/v2/sync/edition-tables');

const { evaluateShrink } = sp;

test('every guarded and time-series table is a real travelling table', () => {
  for (const t of sp.GUARDED_TABLES) assert.ok(TRAVEL_ARTIST.includes(t), `${t} is not in TRAVEL_ARTIST`);
  for (const t of sp.TIME_SERIES_TABLES) assert.ok(sp.GUARDED_TABLES.includes(t), `${t} is not guarded`);
  // the prefix families cover every real audience_* and release_*_stats table
  for (const t of TRAVEL_ARTIST.filter((x) => /^audience_/.test(x) || /^release_.+_stats$/.test(x))) {
    assert.ok(sp.isGuarded(t), `${t} should be guarded`);
  }
  assert.equal(sp.isGuarded('personas'), false);
});

test('mode defaults to warn: a shrink is reported but not blocked', () => {
  assert.equal(sp.DEFAULT_MODE, 'warn');
  assert.deepEqual([...sp.MODES], ['warn', 'enforce']);
  const r = evaluateShrink({ before: { posts: 1000 }, after: { posts: 500 } });
  assert.equal(r.verdict, 'shrink');
  assert.equal(r.mode, 'warn');
  assert.equal(r.block, false);
  const e = evaluateShrink({ before: { posts: 1000 }, after: { posts: 500 }, policy: { mode: 'enforce' } });
  assert.equal(e.block, true);
  assert.equal(evaluateShrink({ before: { posts: 1 }, after: { posts: 1 }, policy: { mode: 'bogus' } }).mode, 'warn');
});

test('no change and growth are ok', () => {
  const same = evaluateShrink({ before: { posts: 100, daily_snapshots: 300 }, after: { posts: 100, daily_snapshots: 300 } });
  assert.equal(same.verdict, 'ok');
  assert.equal(same.lost, 0);
  assert.equal(same.pct, 0);
  assert.equal(evaluateShrink({ before: { posts: 100 }, after: { posts: 150 } }).verdict, 'ok');
  assert.equal(evaluateShrink({ before: {}, after: {} }).verdict, 'ok');
  assert.equal(evaluateShrink().verdict, 'ok');
});

test('total rule: guarded drop >= 10% AND >= 50 rows', () => {
  // spread thin so no single table rule trips: 4 tables x 15 lost of 150 = 10%, 60 rows total
  const before = { posts: 150, releases: 150, stream_imports: 150, pitch_submissions: 150 };
  const after = { posts: 135, releases: 135, stream_imports: 135, pitch_submissions: 135 };
  const r = evaluateShrink({ before, after });
  assert.equal(r.verdict, 'shrink');
  assert.deepEqual(r.trips, ['total']);
  assert.equal(r.lost, 60);
  assert.equal(r.pct, 10);
  // near miss: 10% but only 40 rows
  const nm = evaluateShrink({ before: { posts: 100, releases: 100, stream_imports: 100, pitch_submissions: 100 }, after: { posts: 90, releases: 90, stream_imports: 90, pitch_submissions: 90 } });
  assert.equal(nm.verdict, 'ok');
  // near miss: 60 rows but 9.x%
  const nm2 = evaluateShrink({ before: { posts: 160, releases: 160, stream_imports: 160, pitch_submissions: 160 }, after: { posts: 145, releases: 145, stream_imports: 145, pitch_submissions: 145 } });
  assert.equal(nm2.pct, 9.4);
  assert.equal(nm2.verdict, 'ok');
});

test('series rule: one time-series table drops >= 5% AND >= 20 rows', () => {
  const big = { posts: 10000, post_metric_points: 400 };
  const r = evaluateShrink({ before: big, after: { ...big, post_metric_points: 380 } });
  assert.deepEqual(r.trips, ['series']);
  // near miss: 5% but 19 rows
  assert.equal(evaluateShrink({ before: { posts: 10000, daily_snapshots: 380 }, after: { posts: 10000, daily_snapshots: 361 } }).verdict, 'ok');
  // near miss: 20 rows but under 5%
  assert.equal(evaluateShrink({ before: { posts: 10000, release_metric_points: 500 }, after: { posts: 10000, release_metric_points: 480 } }).verdict, 'ok');
  // the same drop on a non-time-series guarded table does not trip series
  assert.equal(evaluateShrink({ before: { posts: 10000, releases: 400 }, after: { posts: 10000, releases: 380 } }).verdict, 'ok');
});

test('table rule: one guarded table drops >= 25% AND >= 20 rows', () => {
  const r = evaluateShrink({ before: { posts: 10000, audience_geo: 80 }, after: { posts: 10000, audience_geo: 60 } });
  assert.deepEqual(r.trips, ['table']);
  const row = r.tables.find((t) => t.table === 'audience_geo');
  assert.deepEqual(row, { table: 'audience_geo', before: 80, after: 60, lost: 20, pct: 25, trips: ['table'] });
  // near miss: 25% but 19 rows
  assert.equal(evaluateShrink({ before: { posts: 10000, audience_geo: 76 }, after: { posts: 10000, audience_geo: 57 } }).verdict, 'ok');
  // near miss: 20 rows but under 25%
  assert.equal(evaluateShrink({ before: { posts: 10000, audience_geo: 100 }, after: { posts: 10000, audience_geo: 80 } }).verdict, 'ok');
  // an unguarded table can vanish without tripping
  assert.equal(evaluateShrink({ before: { posts: 10000, personas: 500 }, after: { posts: 10000, personas: 0 } }).verdict, 'ok');
});

test('emptied rule: the whole partition goes to 0 from >= 10 rows', () => {
  const r = evaluateShrink({ before: { personas: 6, milestones: 4 }, after: { personas: 0, milestones: 0 } });
  assert.deepEqual(r.trips, ['emptied']);
  assert.equal(evaluateShrink({ before: { personas: 5, milestones: 4 }, after: {} }).verdict, 'ok', '9 rows to 0 is a near miss');
  assert.equal(evaluateShrink({ before: { personas: 10 }, after: { personas: 1 } }).verdict, 'ok');
});

test('org kind: more than half of the artists with rows lose them all', () => {
  const before = { organizations: 1, artists: { a: 10, b: 5, c: 3, d: 0 } };
  const trip = evaluateShrink({ kind: 'org', before, after: { organizations: 1, artists: { a: 10 } } });
  assert.deepEqual(trip.trips, ['artists']);
  assert.deepEqual(trip.artistsLost, { had: 3, gone: 2 });
  // exactly half is a near miss
  const half = evaluateShrink({ kind: 'org', before: { artists: { a: 1, b: 1, c: 1, d: 1 } }, after: { artists: { a: 1, b: 1 } } });
  assert.equal(half.verdict, 'ok');
  // the artists map is ignored for kind 'artist'
  assert.equal(evaluateShrink({ before: { artists: { a: 5, b: 5 } }, after: { artists: {} } }).verdict, 'ok');
});

test('policy overrides merge over the defaults', () => {
  const r = evaluateShrink({ before: { posts: 100 }, after: { posts: 95 }, policy: { tablePct: 5, tableRows: 5 } });
  assert.deepEqual(r.trips, ['table']);
  const g = evaluateShrink({ before: { posts: 10000, personas: 100 }, after: { posts: 10000, personas: 0 }, policy: { guarded: ['personas'], emptiedFrom: 1e9 } });
  assert.deepEqual(g.trips, ['table', 'total']);
  assert.equal(sp.DEFAULT_POLICY.totalPct, 10, 'defaults are not mutated');
});
