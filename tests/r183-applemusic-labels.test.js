'use strict';

// r183 — Apple Music's two sources are labelled apart, never merged:
//   'applemusic' = weekly MONTHLY LISTENERS (imported), 'apple' = 28-DAY STREAMS.
// Labelling only: the helper, the catalog view/adapter, the release page model
// lanes and the Today milestones source line.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

const LISTENERS = 'Apple Music · monthly listeners (weekly)';
const STREAMS = 'Apple Music · streams (28 days)';

test('helper: full and short labels per source, null for everything else', async () => {
  const h = await import(url('lib/source-labels.js'));
  assert.equal(h.sourceLabel('applemusic'), LISTENERS);
  assert.equal(h.sourceLabel('apple'), STREAMS);
  assert.equal(h.sourceLabel('applemusic', { short: true }), 'Apple Music listeners');
  assert.equal(h.sourceLabel('apple', { short: true }), 'Apple Music streams');
  assert.equal(h.sourceLabel('Apple_2'), STREAMS, 'case and account suffix tolerated');
  assert.equal(h.sourceLabel('spotify'), null);
  assert.equal(h.sourceLabel(null), null);
  assert.equal(h.sourceMetricWord('applemusic'), 'monthly listeners');
  assert.equal(h.sourceMetricWord('apple'), 'streams');
  assert.equal(h.sourceMetricWord('amazon'), null);
  assert.equal(h.isAppleSource('apple') && h.isAppleSource('applemusic') && !h.isAppleSource('youtube'), true);
});

test('catalog: an artist with both sources shows both labels, nothing merged', async () => {
  globalThis.window = { api: {} };
  const { serviceDataDates } = await import(url('screens/music/catalog/adapter.js'));
  const { _internals } = await import(url('screens/music/catalog/view.js'));
  const releases = [{
    id: 'r1',
    platformShares: [
      { platformKey: 'apple', capturedAt: '2026-10-20T12:00:00Z' },
      { platformKey: 'applemusic', capturedAt: '2026-10-18T12:00:00Z' },
      { platformKey: 'spotify', capturedAt: '2026-10-21T12:00:00Z' },
    ],
  }];
  const dates = serviceDataDates(releases);
  const names = dates.map((d) => d.name);
  assert.ok(names.includes('Apple Music streams'), names.join('|'));
  assert.ok(names.includes('Apple Music listeners'), names.join('|'));
  assert.equal(names.filter((n) => /^Apple/.test(n)).length, 2, 'two rows, not one merged Apple Music');
  const tip = _internals._dataDatesTip({ serviceDates: dates });
  assert.match(tip, /Apple Music streams Oct 20/);
  assert.match(tip, /Apple Music listeners Oct 18/);
});

test('catalog view source no longer folds applemusic into plain "Apple Music"', () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/music/catalog/view.js'), 'utf8');
  assert.doesNotMatch(src, /=== 'applemusic'\) return 'Apple Music'/);
});

function vmWithBoth() {
  const dates = ['2026-10-12', '2026-10-19', '2026-10-26'];
  return {
    id: 'rel', title: 'T', releaseDate: '2026-09-01',
    chart: {
      dates,
      series: [
        { platformKey: 'apple', points: [1000, 1100, 1250] },
        { platformKey: 'applemusic', points: [40, 44, 52] },
      ],
    },
    lanesTable: [
      { platformKey: 'apple', total: 1250 },
      { platformKey: 'applemusic', total: 52 },
    ],
    lanesWeekly: { perPlatform: [
      { platform: 'apple', gain: 150, fromDate: '2026-10-12', toDate: '2026-10-26', spanDays: 14, lifetime: 1250, priorLifetime: 1100 },
      { platform: 'applemusic', gain: 8, fromDate: '2026-10-19', toDate: '2026-10-26', spanDays: 7, lifetime: 52, priorLifetime: 44 },
    ] },
  };
}

test('release page model: two Apple lanes, own names, own nouns, own numbers', async () => {
  const pm = await import(url('screens/music/release/page-model.js'));
  const lanes = pm.buildLanes(vmWithBoth());
  const apple = lanes.find((l) => l.key === 'apple');
  const listeners = lanes.find((l) => l.key === 'applemusic');
  assert.ok(apple && listeners, 'both lanes present');
  assert.equal(lanes.filter((l) => /apple/.test(l.key)).length, 2);
  assert.equal(apple.name, 'Apple Music streams');
  assert.equal(listeners.name, 'Apple Music listeners');
  assert.equal(apple.metric, 'streams');
  assert.equal(listeners.metric, 'monthly listeners', 'never called streams');
  assert.equal(apple.change.abs, 150, 'streams lane keeps its own gain');
  assert.equal(listeners.change.abs, 8, 'listeners lane keeps its own gain');
  assert.equal(apple.allTime.n, 1250);
  assert.equal(listeners.allTime.n, 52);
});

test('release page model: capture day follows the source (no listeners lane stamped by the streams capture)', async () => {
  const pm = await import(url('screens/music/release/page-model.js'));
  const model = pm.buildReleasePageModel(vmWithBoth(), {
    today: '2026-10-27',
    syncPlatforms: [{ platformKey: 'apple', lastSyncedAt: '2026-10-26T10:00:00Z' }],
  });
  const apple = model.lanes.find((l) => l.key === 'apple');
  const listeners = model.lanes.find((l) => l.key === 'applemusic');
  assert.equal(apple.capturedDay, '2026-10-26');
  assert.equal(listeners.capturedDay, null);
});

test('milestones: each Apple source names itself', async () => {
  globalThis.window = { api: {} };
  const { platformRows } = await import(url('screens/today/widgets/milestones.js'));
  const rows = platformRows({ rows: [
    { label: '1,000 monthly listeners', date: '2026-10-20', platformKey: 'applemusic' },
    { label: '5,000 streams', date: '2026-10-21', platformKey: 'apple' },
    { label: 'Legacy card', date: '2026-10-22' },
  ] });
  assert.equal(rows[0].source, 'Apple Music for Artists', 'the card wording source (monthly listeners)');
  assert.equal(rows[1].source, STREAMS);
  assert.equal(rows[2].source, 'Apple Music for Artists');
});
