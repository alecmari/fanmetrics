'use strict';

// U13a (2026-09-24) — Apple Music gender/age regression + phantom collection rows.
//
// Owner report: "Apple Music trends (age and gender) don't get collected".
// DB ground truth: apple audience_demographics stop at 2026-08-04; every Apple
// capture from 2026-08-18 lists gender+age as incomplete. Cause: commit
// e86968b9 (2026-08-17, CAP-15) made the kpi breakout branch classify across
// ALL targets. The live Gender/Age request carries the filter on both targets
// AND `breakout:"song"` on the second, so it was swallowed by the breakout
// branch (song axis → no bucket → roles:[]) and never reached the filtered-
// demographic branch.
//
// The fixture is TRIMMED FROM THE OWNER'S OWN CENSUS RECORDING
// (ops/4a-census/sessions/apple-walkthrough-1/events.jsonl, 2026-08-17):
// request URLs and every number verbatim, per-row artwork/album copy dropped.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const shaper = require('../electron/capture/shapers/apple');
const FX = require('./fixtures/opt-u13a-apple-demo-filter.json');
const NRI = require('./fixtures/capture-replay/apple/details-nri--ami-identity-ea49209ca6778c2e02dce36ba9339fec-details-nri-id-2677178824-309e5f08.json');

function ev(i) {
  const e = FX.events.find((x) => x.eventIndex === i);
  assert.ok(e, `fixture event ${i}`);
  return { url: e.url, json: e.json };
}

function replay(indices) {
  const state = shaper.createState();
  const roles = [];
  for (const i of indices) {
    const r = shaper.shape(ev(i), state);
    if (r) roles.push(...r.roles);
  }
  return { state, roles, payload: shaper.buildPayload(state) };
}

const GENDER_EVENTS = [241, 246];
const AGE_EVENTS = [253, 259, 264, 269, 274, 279];

test('U13a: every census Gender/Age pick emits its role (was roles:[] since 2026-08-17)', () => {
  for (const i of GENDER_EVENTS) {
    const r = shaper.shape(ev(i), shaper.createState());
    assert.deepEqual(r.roles, ['gender'], `event ${i}`);
  }
  for (const i of AGE_EVENTS) {
    const r = shaper.shape(ev(i), shaper.createState());
    assert.deepEqual(r.roles, ['age'], `event ${i}`);
  }
});

test('U13a: the bucket value is Apple\'s own filtered rollup row, not rollup + songs', () => {
  // Rollup rows recorded: male 16838, female 12686 (song rows follow them).
  assert.equal(shaper._demoFilterTotal(ev(241).json.kpi.results), 16838);
  assert.equal(shaper._demoFilterTotal(ev(246).json.kpi.results), 12686);
  assert.equal(shaper._demoFilterTotal(ev(253).json.kpi.results), 10911);
  const { payload } = replay([224, ...GENDER_EVENTS, ...AGE_EVENTS]);
  const d = payload.demographics;
  assert.ok(d, 'demographics present');
  assert.equal(d.gender.male, Math.round((16838 / (16838 + 12686)) * 10000) / 100);
  assert.equal(d.gender.female, Math.round((12686 / (16838 + 12686)) * 10000) / 100);
  // Buckets the owner never picked stay absent (null), never 0.
  assert.equal(d.gender.unspecified, null);
  assert.equal(d.age['<18'], null);
  const ageTotal = 10911 + 8126 + 4033 + 4375 + 2451 + 1687;
  assert.equal(d.age['18-24'], Math.round((10911 / ageTotal) * 10000) / 100);
  assert.equal(d.age['65+'], Math.round((1687 / ageTotal) * 10000) / 100);
  assert.equal(payload.signals.tagged.demographicsWindow, 'ltd');
});

test('U13a: filtered requests never touch the artist headline (39,330 lifetime plays)', () => {
  const { payload, roles } = replay([224, ...GENDER_EVENTS, ...AGE_EVENTS]);
  assert.equal(payload.account.streams, 39330);
  assert.equal(roles.filter((r) => r === 'kpi:ltd').length, 1, 'only the unfiltered request satisfies kpi:ltd');
});

test('U13a: a gender-filtered time_series never replaces the window series or seeds streams', () => {
  const { state, payload } = replay([242]);
  const w = state.windows.ltd;
  assert.ok(!w || (w.timeSeries == null && w.streams == null), 'filtered series is a slice, not the artist line');
  assert.equal(payload.account.streams, null);
});

test('U13a: song-page /details/nri collection rows never become releases or satisfy details:songs', () => {
  const state = shaper.createState();
  const r = shaper.shape({ url: NRI.request.url, json: NRI.body }, state);
  assert.deepEqual(r.roles, [], 'no details:songs role from a collection-only body');
  const p = shaper.buildPayload(state);
  assert.equal(p.releases.filter((x) => / - (Single|EP)$/.test(x.title)).length, 0, 'no phantom "- Single"/"- EP" releases');
});

test('U13a: /details/nri rows that DO carry plays still import', () => {
  const state = shaper.createState();
  const url = 'https://artists.apple.com/api/measure/catalog/ami%3Aidentity%3Ax/details/nri?id=-1&period=l28';
  const r = shaper.shape({ url, json: { data: { total: 1, results: [
    { name: 'Amber Signal', plays: 2100 },
    { name: 'Amber Signal - Single', isSingle: true, trackCount: 1 },
  ] } } }, state);
  assert.deepEqual(r.roles, ['details:songs']);
  const titles = shaper.buildPayload(state).releases.map((x) => x.title);
  assert.deepEqual(titles, ['Amber Signal']);
});

// ── PROV-2 warning hygiene (sync-import) ─────────────────────────────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u13a-prov2-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport, __test } = require('../electron/sync-import');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let n = 0;
function commit(releases) {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `t-${n}.sqlite`));
  const accountId = `acc-u13a-${n}`;
  upsertAccount({ id: accountId, name: 'U13a Artist' });
  const payload = {
    platform: 'apple', kind: 'streaming', source_origin: 'passive',
    artistRef: { id: 'ami:identity:u13a', name: 'U13a Artist' },
    capturedAt: '2026-09-19', period: { label: 'ltd' }, releases,
  };
  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, 'preview ok');
  const c = commitSyncImport(accountId, prev.token);
  assert.ok(c.ok, 'commit ok');
  return c;
}

test('U13a PROV-2: "X - Single" beside song "X" is not a limited-range song', () => {
  assert.equal(__test._isCollectionSuffixDuplicate(
    { title: 'Paper Lanterns - Single', signals: { plays: null } },
    [{ title: 'Paper Lanterns' }, { title: 'Paper Lanterns - Single' }]), true);
  assert.equal(__test._isCollectionSuffixDuplicate(
    { title: 'Lonely - EP', signals: { plays: null } }, [{ title: 'Other' }]), false, 'no base song → not excluded');
  assert.equal(__test._isCollectionSuffixDuplicate(
    { title: 'Paper Lanterns', signals: {} }, [{ title: 'Paper Lanterns' }]), false);

  const c = commit([
    { title: 'Paper Lanterns', allTimeStreams: 10288, signals: { plays: 10288, period: 'ltd' } },
    { title: 'Paper Lanterns - Single', allTimeStreams: null, signals: { plays: null, period: 'ltd' } },
  ]);
  assert.ok(!c.warnings || !c.warnings.some((w) => /limited time range/.test(w)), `no false PROV-2: ${JSON.stringify(c.warnings)}`);
  assert.equal(c.detail.metricPointsCollectionRows, 1);
});

test('U13a PROV-2: a genuinely windowed song still warns', () => {
  const c = commit([
    { title: 'Paper Lanterns', allTimeStreams: 10288, signals: { plays: 10288 } },
    { title: 'Marlow', allTimeStreams: null, signals: { plays: 231, period: 'l28' } },
  ]);
  assert.ok(c.warnings && c.warnings.some((w) => /limited time range/.test(w)), 'partial PROV-2 still fires');
});
