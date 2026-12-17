'use strict';

// 1.6 B5c — a corrected cell is EXACT: no rounded provenance, no "13K" string.
//   1. VACUUM INTO copy of the clone fixture: a stored-rounded Facebook cell is
//      corrected → dashboard/personas/audience/trends carry source 'manual' and
//      no displayed string; undo restores the rounded tag and string.
//   2. Today Metric widget shows the compact pencil on a corrected hero, escaped.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const ROOT = path.join(__dirname, '..');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-b5c-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const tools = require('../electron/v2/write-models/data-tools');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
const { loadTrends } = require('../electron/v2/read-models/trends-read-model');
const { loadPersonas } = require('../electron/v2/read-models/personas-read-model');
const { loadAudienceReadings } = require('../electron/v2/read-models/audience-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const skip = HAVE_CLONE_FIXTURE ? false : CLONE_FIXTURE_SKIP;

test('a corrected rounded cell reads manual/exact; undo restores the rounded mark', { skip }, async () => {
  const dest = path.join(TEST_BASE, 'clone', 'fanmetrics.sqlite');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { src.close(); }
  const db = bootstrap(dest);

  const cell = db.prepare(`
    SELECT s.account_id, s.platform_key, s.snapshot_date, s.followers, s.payload_json
      FROM daily_snapshots s
      JOIN (SELECT account_id, platform_key, MAX(snapshot_date) AS d FROM daily_snapshots
             WHERE followers IS NOT NULL GROUP BY account_id, platform_key) m
        ON m.account_id = s.account_id AND m.platform_key = s.platform_key AND m.d = s.snapshot_date
     WHERE s.platform_key = 'facebook' AND s.followers > 0
     ORDER BY s.followers DESC LIMIT 1`).get();
  assert.ok(cell, 'fixture has a Facebook reading');
  const A = cell.account_id;
  // Stamp it stored-rounded with a "13K"-style display string, in column and payload.
  const payload = { ...JSON.parse(cell.payload_json || '{}'), followers_source: 'rounded', followers_displayed: 13000 };
  db.prepare(`UPDATE daily_snapshots SET followers_source = 'rounded', followers_displayed = 13000, payload_json = ?
               WHERE account_id = ? AND platform_key = 'facebook' AND snapshot_date = ?`)
    .run(JSON.stringify(payload), A, cell.snapshot_date);

  const fbCard = () => loadDashboard(A).platformCards.find((c) => c.platform === 'facebook');
  const persona = () => loadPersonas(A).personas.flatMap((p) => p.platforms).find((x) => x.platformKey === 'facebook');
  const aud = () => loadAudienceReadings(A).series.find((s) => s.platformKey === 'facebook').points
    .find((p) => p.date === cell.snapshot_date);
  const trend = () => loadTrends(A).platforms.find((p) => p.platformKey === 'facebook').followerSeries.points
    .find((p) => p.date === cell.snapshot_date);

  assert.equal(fbCard().followersSource, 'rounded');
  assert.equal(fbCard().followersDisplayed, 13000);

  const NEW = 13247;
  const res = await tools.correctNumber({ accountId: A, platformKey: 'facebook', metric: 'followers', subjectDate: cell.snapshot_date, correctedValue: NEW, actor: 'Boss' });
  assert.equal(res.ok, true, JSON.stringify(res));

  assert.equal(fbCard().followers, NEW);
  assert.equal(fbCard().followersSource, 'manual');
  assert.equal(fbCard().followersDisplayed, null, 'no "13K" string beside the exact number');
  if (persona()) assert.equal(persona().followersSource, 'manual');
  assert.equal(aud().source, 'manual');
  assert.equal(aud().displayed, null);
  assert.equal(trend().source, 'manual');
  assert.equal(trend().corrected, true);

  const id = tools.listValueCorrections({ accountId: A }).rows.find((r) => r.active).id;
  assert.equal((await tools.undoCorrection({ id, actor: 'Boss' })).ok, true);
  assert.equal(fbCard().followersSource, 'rounded', 'undo restores the rounded mark');
  assert.equal(fbCard().followersDisplayed, 13000);
  assert.equal(aud().source, 'rounded');
  assert.equal(aud().displayed, 13000);
  assert.equal(trend().corrected, undefined);
});

test('Metric widget: pencil mark only on a corrected hero; hero text stays escaped', async () => {
  await imp('renderer/social/screens/today/widgets/index.js');
  const board = await imp('renderer/social/screens/today/board.js');
  const { isHeroCorrected } = await imp('renderer/social/screens/today/widgets/metric.js');
  const def = board.getWidget('metric');
  const mk = (corrected) => ({
    accounts: [{
      id: 'facebook', platformKey: 'facebook', plat: 'facebook', handle: '<b>x</b>', persona: null, artist: 'A', src: null, alt: false,
      series: [['2026-09-20', 13000], ['2026-09-27', 13247]],
      correctedDates: corrected ? ['2026-09-27'] : [],
    }],
    excluded: [], artist: 'A',
  });
  const item = board.makeItem('metric', '2x1');
  const cfg = { account: 'facebook', metric: 'followers', face: 'total' };
  const on = board.renderBody(def, { ...item, cfg }, { phase: 'ready', value: mk(true) });
  const off = board.renderBody(def, { ...item, cfg }, { phase: 'ready', value: mk(false) });
  assert.match(on, /pp-corr--c/);
  assert.match(on, /aria-label="Corrected"/);
  assert.ok(!/pp-corr/.test(off), 'uncorrected hero has no mark');
  assert.ok(!/<b>x<\/b>/.test(on), 'handle escaped');
  assert.equal(isHeroCorrected(mk(true).accounts[0], 'total'), true);
  assert.equal(isHeroCorrected({ series: [['2026-09-27', 1]], correctedDates: ['2026-01-01'] }, 'change'), false);
  assert.equal(isHeroCorrected({ series: [['2026-09-27', 1]], correctedDates: ['2026-09-20'] }, 'change'), true);
});
