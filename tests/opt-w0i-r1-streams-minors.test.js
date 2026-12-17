'use strict';

// tests/opt-w0i-r1-streams-minors.test.js — optimize-16 Wave 0 integration
// (w0i, 2026-09-25), unit r1-streams (passed verification; minor issues).
//
//   1. weeklyGainHistory dated a `basisChanged` marker on the bucket's LAST
//      reading while weeklyStreamsChange dates it on the first reading of the
//      new basis — breaking "bucket 0 equals the header" (verifier repro: one
//      Apple lane 1000 Sep 1, 900 Sep 12 (restated), 910 Sep 14).
//   2. catalogSpark coerced null points to 0 (absent ≠ zero).
//   3. The Music › Catalog hero caption said "catalog total at each of the
//      last N captures" over a measured-gain spark (it is back-cast from the
//      lifetime total: Delia's first point 4,015,217 where 3,294,815 was
//      captured), and the adapter dropped sparkBasis/sparkDates/sparkMarkers/
//      appleRestatements.
//   4. trends-hub _releaseLevelSeries held Apple at its running maximum, so
//      placement windows around Sep 12 read the pre-restatement high-water
//      mark. It now uses the shared normalizer with the artist-wide verdicts.
//      Clone check (scratchpad/w0i/hub.cjs, read-only): Delia's 85 Apple
//      lanes end at 284,341 on the spliced (gain-continuous) level — the
//      283,848 high-water mark plus the 493 streams measured after the
//      restatement, which the running max hid.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w0i-r1-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* not installed */ }

const ws = require('../electron/v2/read-models/presentation/weekly-streams');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadDiscography } = require('../electron/v2/read-models/discography-read-model');
const { _releaseLevelSeries } = require('../electron/v2/read-models/trends-hub-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* closed */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);

test('1 · a basisChanged marker in history is dated on the FIRST reading of the new basis — bucket 0 equals the header', () => {
  const lanes = [{
    id: 'apple', owner: 'r', platform: 'applemusic',
    readings: [
      { day: '2026-09-01', at: '2026-09-01T08:00:00Z', value: 1000, seg: 0 },
      { day: '2026-09-12', at: '2026-09-12T08:00:00Z', value: 900, seg: 1 },
      { day: '2026-09-14', at: '2026-09-14T08:00:00Z', value: 910, seg: 1 },
    ],
  }];
  const header = ws.weeklyStreamsChange(lanes, { endDay: '2026-09-14' });
  const row = ws.weeklyGainHistory(lanes, { endDay: '2026-09-14' }).get(0);
  assert.equal(header.basisChanged[0].date, '2026-09-12');
  assert.equal(row.basisChanged[0].date, '2026-09-12', 'was 2026-09-14 (the bucket\'s last reading)');
  assert.equal(row.basisChanged[0].value, 910);
  assert.equal(row.basisChanged[0].previous, 1000);
});

test('2 · the catalog spark never turns an absent point into 0 streams', () => {
  const NOW = '2026-09-24T00:00:00.000Z';
  const KIT = '5e92973e-6893-41d2-92bf-581659f7343e';
  bootstrap(path.join(TEST_BASE, 'spark.sqlite'));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(KIT, 'Delia Marsh', NOW, NOW);
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
              VALUES ('r1', ?, 'Song', 'single', NULL, 'title:r1', '{}', ?, ?)`).run(KIT, NOW, NOW);
  for (const [d, v] of [['2026-09-05', 100], ['2026-09-12', 150], ['2026-09-19', 190]]) {
    db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
                VALUES ('r1', 'spotify', ?, ?, 'passive', '{}')`).run(d, v);
  }
  // Real path first: a known total → a real spark ending on it.
  const card = loadDiscography(KIT).summary.find((s) => s.label === 'Catalog streams');
  assert.deepEqual(card.spark, [100, 150, 190]);
  // A spark with no level to end on (every point null): no spark, no dates,
  // no markers — never a flat line of zeros.
  const real = ws.measuredGainSpark;
  ws.measuredGainSpark = (lanes, instants) => ({ ...real(lanes, instants, null) });
  try {
    const absent = loadDiscography(KIT).summary.find((s) => s.label === 'Catalog streams');
    assert.deepEqual(absent.spark, [], 'was [0, 0, 0]');
    assert.deepEqual(absent.sparkDates, []);
    assert.deepEqual(absent.sparkMarkers, { joined: [], basisChanged: [] });
  } finally {
    ws.measuredGainSpark = real;
    closeDatabase();
  }
});

test('3 · the catalog hero caption names a measured-gain spark; the adapter passes the spark fields through', async () => {
  const { loadDiscographyVM } = await import(url('adapters/discography-adapter.js'));
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  globalThis.window = { api: { v2: { discography: { load: async () => ({
    summary: [{
      label: 'Catalog streams', value: 4144630, delta: 3662, deltaPct: 0.1, spark: [4140000, 4142000, 4144630],
      sparkBasis: 'measured-gain', sparkDates: ['2026-09-12', '2026-09-19', '2026-09-24'],
      sparkMarkers: { joined: [], basisChanged: [{ date: '2026-09-12', index: 0, lanes: 84, before: 283848, after: 262514 }] },
      appleRestatements: [{ date: '2026-09-12', platform: 'applemusic', lanes: 84, before: 283848, after: 262514, previousDate: '2026-08-29' }],
    }, { label: 'Releases', value: 3, spark: [] }],
    releases: [], sourceMix: [],
  }) } } } };
  const vm = await loadDiscographyVM('delia');
  const card = vm.summary.find((c) => c.label === 'Catalog streams');
  assert.equal(card.sparkBasis, 'measured-gain');
  assert.deepEqual(card.sparkDates, ['2026-09-12', '2026-09-19', '2026-09-24']);
  assert.equal(card.sparkMarkers.basisChanged[0].lanes, 84);
  assert.equal(card.appleRestatements[0].before, 283848);
  const rel = vm.summary.find((c) => c.label === 'Releases');
  assert.equal('sparkBasis' in rel, false, 'a card without a basis gets no spark fields');
  // 2026-09-25 optimize-16 w2a1 (u24): the catalog hero and its spark are
  // retired with the Catalog report (DESIGN-1.6 §5.4); the report never
  // prints the cross-service total. The Apple restatement the card carries is
  // still said, once, in Needs attention (a catalog with one release; an
  // empty catalog renders the one-line empty state instead).
  const html = renderDiscographyView({ ...vm, releases: [{ id: 'x', title: 'X', meta: 'Single · 2026' }] }, { artistName: 'Delia Marsh', catalogViewMode: 'cards' });
  assert.doesNotMatch(html, /cat-hero-trace-cap|4,144,630/);
  assert.match(html, /Apple lowered its all-time counts on Sep 12/);
  assert.match(html, /283,848 → 262,514 across 84 songs/);
});

const pt = (d, v, extra = {}) => ({ platform_key: 'applemusic', captured_at: d, streams: v, source: 'passive', payload_json: '{"period":"l28","streamsBasis":"lifetime"}', ...extra });

test('4 · trends-hub level series: an Apple restatement is spliced (no drop, no stale high-water mark); gains after it count', () => {
  const verdicts = new Map([['2026-09-12', 'restated']]);
  const lv = _releaseLevelSeries([pt('2026-08-29', 600), pt('2026-09-12', 573), pt('2026-09-19', 574), pt('2026-09-26', 590)], verdicts);
  assert.deepEqual(lv.map((p) => p.value), [600, 600, 601, 617],
    'running max would read 600, 600, 600, 600 — the post-restatement growth hidden until it passed 600');
  // A 'bad' dip that recovers stays clamped.
  const bad = _releaseLevelSeries([pt('2026-08-29', 600), pt('2026-09-05', 20), pt('2026-09-12', 605)], new Map([['2026-09-05', 'bad']]));
  assert.deepEqual(bad.map((p) => p.value), [600, 600, 605]);
  // A source switch is a basis break: its jump is not growth.
  const sw = _releaseLevelSeries([pt('2026-08-29', 100, { source: 'imported' }), pt('2026-09-05', 150, { source: 'passive' }), pt('2026-09-12', 160, { source: 'passive' })], new Map());
  assert.deepEqual(sw.map((p) => p.value), [100, 100, 110]);
});

test('4 · trends-hub level series: every other platform keeps the running-max clamp exactly as before', () => {
  const sp = (d, v) => ({ platform_key: 'spotify', captured_at: d, streams: v, source: 'passive', payload_json: '{}' });
  const lv = _releaseLevelSeries([sp('2026-09-01', 100), sp('2026-09-05', 90), sp('2026-09-09', 130), sp('2026-09-09T20:00:00Z', 140), { ...sp('2026-09-10', null) }], new Map());
  assert.deepEqual(lv, [
    { date: '2026-09-01', value: 100 }, { date: '2026-09-05', value: 100 }, { date: '2026-09-09', value: 140 },
  ]);
  assert.deepEqual(_releaseLevelSeries([], new Map()), []);
});
