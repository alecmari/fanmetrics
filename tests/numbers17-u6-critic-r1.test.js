'use strict';

// numbers-17 U6 revision 1 — the critic's repros, kept. Release detail reads
// the read model's own per-service dates; the deck headline carries its
// coverage and span; the release slide measures each service on its own
// window; YouTube Music keeps its name; the totals headline names a service
// it could not read; a mixed-span combined gain is not a "last N days" figure.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const WS = require('../electron/v2/read-models/presentation/weekly-streams');

function stub(mod, exports) {
  const p = require.resolve(mod);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}
const lane = (platform, owner, rs) => ({
  id: owner + '|' + platform, owner, platform,
  readings: rs.map(([day, value]) => ({ day, at: day + 'T12:00:00Z', value, seg: 0 })),
});
const ENTRY = { id: 'streaming.release-detail', group: 'streaming', arc: 'x', label: 'Release', unit: 'release' };

test('release detail · uses the read model combinedLifetime and each service’s own data-through; a no-reading row is not a service', () => {
  const real = require('../electron/v2/read-models/discography-read-model');
  const detail = {
    id: 'r1', title: 'Song', chart: { xLabels: ['2026-10-05'] },
    table: [
      { platformKey: 'spotify', total: 1000, dataThrough: '2026-10-05' },
      { platformKey: 'apple', total: 500, dataThrough: '2026-08-01' },
      { platformKey: 'amazon', total: 0, dataThrough: null },
    ],
    total: {},
    combinedLifetime: {
      value: 1500, services: 2, coverage: { n: 2, of: 3 }, dataThroughFrom: '2026-08-01', dataThroughTo: '2026-10-05',
      dataThroughByPlatform: [
        { platform: 'spotify', label: 'Spotify', dataThrough: '2026-10-05', lifetimeFrom: '2026-10-05' },
        { platform: 'applemusic', label: 'Apple Music', dataThrough: '2026-08-01', lifetimeFrom: '2026-08-01' },
      ],
      tracks: null,
    },
    lifetimeByPlatform: [
      { platform: 'spotify', label: 'Spotify', lifetime: 1000, dataThrough: '2026-10-05' },
      { platform: 'applemusic', label: 'Apple Music', lifetime: 500, dataThrough: '2026-08-01' },
    ],
  };
  stub('../electron/v2/read-models/discography-read-model', { ...real, loadReleaseDetail: () => detail, loadReleaseGeo: () => ({}), loadMilestones: () => ({}) });
  delete require.cache[require.resolve('../electron/v2/report/sections/streaming')];
  const S = require('../electron/v2/report/sections/streaming');
  const run = () => S.serializeReleaseDetail(ENTRY, { accountId: 'a', params: { releaseIds: ['r1'] } })
    .blocks.find((b) => b.kind === 'release-detail').data.combinedLifetime;
  let cl = run();
  assert.equal(cl.lifetime, 1500);
  assert.equal(cl.coverage.of, 3, 'the read model’s own coverage: the never-read service is counted as missing');
  assert.match(cl.lifetimeLine, /2 of 3 services/);
  assert.deepEqual(cl.services.map((s) => [s.platform, s.dataThrough]), [['spotify', '2026-10-05'], ['applemusic', '2026-08-01']]);

  // an older read model without the explicit fields: per-row dates, no zero rows
  const old = { ...detail }; delete old.combinedLifetime; delete old.lifetimeByPlatform;
  stub('../electron/v2/read-models/discography-read-model', { ...real, loadReleaseDetail: () => old, loadReleaseGeo: () => ({}), loadMilestones: () => ({}) });
  delete require.cache[require.resolve('../electron/v2/report/sections/streaming')];
  const S2 = require('../electron/v2/report/sections/streaming');
  cl = S2.serializeReleaseDetail(ENTRY, { accountId: 'a', params: { releaseIds: ['r1'] } })
    .blocks.find((b) => b.kind === 'release-detail').data.combinedLifetime;
  assert.deepEqual(cl.services.map((s) => [s.platform, s.dataThrough]), [['spotify', '2026-10-05'], ['applemusic', '2026-08-01']]);
  assert.equal(cl.coverage.of, 2, 'no amazon row: a 0 is not a service');
});

test('deck · the streaming headline carries services covered and the span range', () => {
  const w = WS.weeklyStreamsChange([
    lane('spotify', 't', [['2026-09-26', 1000], ['2026-10-05', 1900]]),
    lane('applemusic', 't', [['2026-09-28', 500], ['2026-10-05', 560]]),
    lane('youtube', 't', [['2026-10-05', 300]]),
  ], { windowDays: 7 });
  const D = require('../electron/v2/report/deck');
  const sl = D.slideStreaming({ sections: [{ sectionId: 'streaming.catalog-momentum', blocks: [{ kind: 'catalog-platform-splits', data: { weekly: w } }] }] });
  assert.equal(sl.headline, 'We got ' + sl.combined.line + ' (' + sl.combined.perWeekText + ')', 'a rate per 7 days travels with a non-7-day span');
  assert.match(sl.combined.perWeekText, /per 7 days/);
  assert.match(sl.headline, /^We got \+960 streams across 2 of 3 services, over 7–9 days/);
  // YouTube-keyed readings are YouTube Music in this catalog (one folded counter)
  assert.ok(sl.rows.some((r) => r.platform === 'youtube' && r.name === 'YouTube Music'));
});

test('release slide · each service on its own window; a one-reading service and a lagging one are named, not dropped', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE releases (id TEXT, account_id TEXT, title TEXT, release_type TEXT, release_date TEXT);
    CREATE TABLE release_metric_points (release_id TEXT, platform_key TEXT, captured_at TEXT, streams INTEGER);`);
  db.prepare('INSERT INTO releases VALUES (?,?,?,?,?)').run('r1', 'a', 'Fresh', 'single', '2026-09-20');
  const ins = db.prepare('INSERT INTO release_metric_points VALUES (?,?,?,?)');
  // spotify: newest Oct 5, prior Sep 26 (9 days)
  ins.run('r1', 'spotify', '2026-09-26T10:00:00Z', 1000); ins.run('r1', 'spotify', '2026-10-05T10:00:00Z', 1900);
  // apple: lags (newest Oct 1), own prior Sep 24 (7 days): own window, not the artist-wide end
  ins.run('r1', 'applemusic', '2026-09-24T10:00:00Z', 400); ins.run('r1', 'applemusic', '2026-10-01T10:00:00Z', 450);
  // pandora: a single reading
  ins.run('r1', 'pandora', '2026-10-01T10:00:00Z', 70);
  const D = require('../electron/v2/report/deck');
  const slide = D.slideRelease(db, { week: { to: '2026-10-05' } }, { accountId: 'a' }, {});
  assert.equal(slide.skip, undefined);
  const c = slide.combined;
  assert.equal(c.gain, 900 + 50, 'apple’s 7-day gain is counted though its newest reading is 4 days before the artist-wide end');
  assert.match(c.line, /across 2 of 3 services, over 7–9 days/);
  assert.equal(c.lifetime, 1900 + 450 + 70, 'the single-reading service’s lifetime is counted');
  assert.match(c.lifetimeLine, /across 3 services/);
  const by = Object.fromEntries(c.breakdown.map((b) => [b.platform, b]));
  assert.equal(by.pandora.included, false);
  assert.equal(by.pandora.excludedReason, 'first-reading');
  assert.equal(by.pandora.lifetime, 70);
  assert.equal(by.applemusic.dataThrough, '2026-10-01');
  assert.match(slide.headline, /we got \+950 streams across 2 of 3 services/);
});

test('totals · a service with no reading is named, not silently dropped', () => {
  stub('../electron/v2/read-models/trends-read-model', { loadTrends: () => ({ platforms: [], rangeStart: null, rangeEnd: null, snapshotCount: 3 }) });
  stub('../electron/v2/read-models/discography-read-model', {
    loadStreamsByService: () => ({ platforms: [
      { platformKey: 'spotify', label: 'Spotify', currentValue: 100, points: [{ date: '2026-10-05', value: 100 }] },
      { platformKey: 'pandora', label: 'Pandora', currentValue: null, points: [] },
    ] }),
  });
  delete require.cache[require.resolve('../electron/v2/report/sections/streaming')];
  const S = require('../electron/v2/report/sections/streaming');
  const sec = S.serializeTotalsTrends({ id: 'streaming.totals-trends', group: 'streaming', arc: 'x', label: 'T', unit: 'x' },
    { accountId: 'a', params: {}, window: { days: 0 } });
  assert.match(sec.headline.sentence, /1 of 2 services/);
  const b = sec.blocks.find((x) => x.kind === 'streams-combined');
  const pandora = b.data.services.find((s) => s.platform === 'pandora');
  assert.equal(pandora.included, false);
  assert.equal(pandora.lifetime, null);
});

test('catalog headline · a combined gain over mixed spans is not a "last N days" period figure', () => {
  const w = WS.weeklyStreamsChange([
    lane('spotify', 'tA', [['2026-09-26', 1000], ['2026-10-05', 1900]]),
    lane('applemusic', 'tA', [['2026-09-28', 500], ['2026-10-05', 560]]),
  ], { windowDays: 7 });
  stub('../electron/v2/read-models/discography-read-model', {
    loadDiscography: () => ({ releases: [{ id: 'r1', title: 'Mover', weekly: w, platformTotals: [] }], sourceMix: [], summary: [{ weekly: w }] }),
  });
  delete require.cache[require.resolve('../electron/v2/report/sections/streaming')];
  const S = require('../electron/v2/report/sections/streaming');
  const sec = S.serializeCatalogMomentum({ id: 'streaming.catalog-momentum', group: 'streaming', arc: 'x', label: 'C', unit: 'release' },
    { accountId: 'a', params: { windowDays: 7 }, window: { days: 7, start: '2026-09-29', end: '2026-10-05' }, captureClock: '2026-10-05' });
  assert.equal(w.combined.everySpanIsWindow, false);
  assert.equal(sec.headline.basis, 'count');
  assert.match(sec.headline.sentence, /over 7–9 days/);
});
