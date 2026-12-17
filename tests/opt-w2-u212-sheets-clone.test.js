'use strict';

// tests/opt-w2-u212-sheets-clone.test.js — optimize-16 w2pre, unit 2.12
// (decision 17, 2026-09-25). The rebuilt Sheets mirror on the owner's cloned
// profile (READ-ONLY: node:sqlite readOnly), checked against the app's own
// read models: the newest week of "Streams by week" equals the Music catalog's
// weekly figure per service, "Lifetime streams on this service" equals the
// catalog's per-service total, and the newest audience row of every account
// equals its dashboard card (value and 7-day change). Also pins the AUDIT
// gap2-05/07 facts the old mirror got wrong. Skips when the clone is not on
// this machine; tests/opt-w2-u212-sheets-mirror.test.js pins the rules
// hermetically.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { CLONE_PROFILE_DIR } = require('./_clone-fixture.cjs');
const PROFILE = process.env.SA_U212_CLONE_PROFILE || CLONE_PROFILE_DIR;
const CLONE = path.join(PROFILE, 'fanmetrics.sqlite');
const skip = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
// 2026-09-27 optimize-16: fixture refreshed after reboot (data through
// Sep 27); recomputed by SQL — real Delia Marsh captures now run through
// 2026-09-27 (daily_snapshots / release_metric_points on the clone), so a
// TODAY of Sep 25 makes buildSheetsMirror/previewSheetsSync treat Sep 26-27's
// real readings as a "wrong-clock import" and drops them, which then
// disagrees with the discography/dashboard read models (which have no such
// cap and read straight through to Sep 27). TODAY moves to the clone's real
// newest date so the mirror and the app read models cover the same days.
const TODAY = '2026-09-27';

let db = null;
let S = null;
let D = null;
let Dash = null;
if (!skip) {
  db = new DatabaseSync(CLONE, { readOnly: true });
  // The read models reach the DB through the connection singleton; point it at
  // the read-only clone BEFORE anything loads it.
  const connPath = require.resolve('../electron/v2/db/connection.js');
  require.cache[connPath] = {
    id: connPath, filename: connPath, loaded: true,
    exports: {
      initDatabase: () => db, getDb: () => db, getDatabasePath: () => CLONE,
      checkpointDatabase: () => ({ ok: false }), closeDatabase: () => {},
    },
  };
  S = require('../electron/sheets-sync.js');
  D = require('../electron/v2/read-models/discography-read-model.js');
  Dash = require('../electron/v2/read-models/dashboard-read-model.js');
}

const cache = new Map();
function mirror() {
  if (!cache.has('m')) cache.set('m', S.buildSheetsMirror(db, { today: TODAY, generatedAt: '2026-09-27T15:00:00Z' }));
  return cache.get('m');
}
const col = (header, name) => header.indexOf(name);

for (const [id, name] of [[MAX, 'Elias Thorne'], [DELIA, 'Delia Marsh']]) {
  test(`${name}: the newest "Streams by week" rows equal the Music catalog's weekly figure and lifetime per service`, { skip }, () => {
    const d = D.loadDiscography(id, {});
    const weekly = d.summary[0].weekly;
    const t = mirror().tabs.find((x) => x.key === 'streams');
    const H = t.header;
    const rows = t.rows.filter((r) => r[col(H, 'Artist ID')] === id && r[col(H, 'Week ends')] === weekly.artistEnd);
    assert.ok(rows.length > 0, 'the newest week is present');
    // numbers-17 F-U2: the app states each service's gain over its OWN newest
    // window (perPlatform[].gain, fromDate–toDate); the Sheets ledger is on one
    // calendar grid ending on the artist's newest day. For every service the
    // app measured, the ledger row for the week that holds its newest reading
    // ends on the SAME day (Measured to), and equals the app's figure whenever
    // it measures from the same day; it can only be larger when the service
    // skipped a reading inside that calendar week (the ledger credits the whole
    // step since the last reading in an earlier week, never less).
    for (const p of weekly.perPlatform.filter((x) => x.gain != null)) {
      const own = t.rows.filter((r) => r[col(H, 'Artist ID')] === id && r[col(H, 'Service key')] === p.platform
        && r[col(H, 'Streams gained')] !== '' && r[col(H, 'Measured to')] === p.toDate);
      assert.equal(own.length, 1, `${p.platform}: one ledger row ends on ${p.toDate}`);
      const row = own[0];
      assert.ok(row[col(H, 'Streams gained')] >= p.gain, `${p.platform}: ledger gain is at least the app's own-window gain`);
      if (row[col(H, 'Measured from')] === p.fromDate) assert.equal(row[col(H, 'Streams gained')], p.gain, `${p.platform}: same span, same gain`);
    }
    // A service the newest ledger week did not read says why instead of a 0.
    for (const r of rows.filter((x) => x[col(H, 'Streams gained')] === '')) {
      assert.ok(r[col(H, 'Why blank')], `${r[col(H, 'Service key')]}: a blank gain names its reason`);
    }
    const sheetLife = Object.fromEntries(rows.map((r) => [r[col(H, 'Service key')], r[col(H, 'Lifetime streams on this service')]]));
    const appLife = Object.fromEntries(d.sourceMix.map((m) => [m.platformKey, m.total]));
    assert.deepEqual(sheetLife, appLife);
  });

  test(`${name}: the newest audience row of every account equals its dashboard card`, { skip }, () => {
    const dash = Dash.loadDashboard(id);
    const t = mirror().tabs.find((x) => x.key === 'audience');
    const H = t.header;
    let checked = 0;
    for (const c of dash.platformCards) {
      if (!c.change7d || !c.change7d.to) continue;
      const r = t.rows.find((x) => x[col(H, 'Artist ID')] === id && x[col(H, 'Platform key')] === c.platform
        && x[col(H, 'Measure')] === c.change7d.noun && x[col(H, 'As of')] === c.change7d.to.date);
      assert.ok(r, `${c.platform} ${c.change7d.noun} as of ${c.change7d.to.date}`);
      assert.equal(r[col(H, 'Value')], c.followers);
      assert.equal(r[col(H, 'Change over 7 days')], c.delta7dAbs == null ? '' : c.delta7dAbs, c.platform);
      checked += 1;
    }
    assert.ok(checked >= (id === MAX ? 12 : 4), `checked ${checked} cards`);
  });
}

test('AUDIT gap2-05: Spotify followers are current (2,122 on Sep 20), not June\'s 2,017, and each account is its own row', { skip }, () => {
  const t = mirror().tabs.find((x) => x.key === 'audience');
  const H = t.header;
  const newest = t.rows.filter((r) => r[col(H, 'Artist ID')] === MAX && r[col(H, 'Week ends')] === '2026-09-21');
  const spF = newest.find((r) => r[col(H, 'Platform key')] === 'spotify' && r[col(H, 'Measure')] === 'followers');
  assert.equal(spF[col(H, 'Value')], 2122);
  assert.equal(spF[col(H, 'As of')], '2026-09-20');
  const ig = newest.find((r) => r[col(H, 'Platform key')] === 'instagram');
  const ig2 = newest.find((r) => r[col(H, 'Platform key')] === 'instagram_2');
  assert.equal(ig[col(H, 'Value')], 36802);
  assert.equal(ig2[col(H, 'Value')], 346019);
  assert.ok(!t.rows.some((r) => r[col(H, 'Value')] === 382821), 'never the summed 382,821');
  // Elias has no X or Bluesky account: no row at all (the old tab printed 0).
  assert.ok(!t.rows.some((r) => ['twitter', 'bluesky'].includes(r[col(H, 'Platform key')])));
  // Apple Music listeners stopped on May 25: named, never carried forward or 0.
  const apple = newest.find((r) => r[col(H, 'Platform key')] === 'applemusic');
  assert.equal(apple[col(H, 'Value')], '');
  assert.equal(apple[col(H, 'Why blank')], 'Not read since May 25, 2026');
});

test('AUDIT gap2-07: no Total anywhere; a listener reading of 0 is missing, never published', { skip }, () => {
  const m = mirror();
  assert.deepEqual(S.mirrorProblems(m), []);
  for (const t of m.tabs) if (t.header) assert.ok(!t.header.some((h) => /total/i.test(h)));
  const t = m.tabs.find((x) => x.key === 'audience');
  const H = t.header;
  const gauges = t.rows.filter((r) => /listeners/.test(r[col(H, 'Measure')]) && r[col(H, 'Value')] !== '');
  assert.ok(gauges.length > 100);
  assert.ok(gauges.every((r) => r[col(H, 'Value')] > 0));
});

test('Delia: the Sep 12 Apple restatement is named in its week, never a loss', { skip }, () => {
  const t = mirror().tabs.find((x) => x.key === 'streams');
  const H = t.header;
  // 2026-09-27 optimize-16: fixture refreshed after reboot; TODAY moved
  // 2026-09-25 -> 2026-09-27 (see the TODAY comment above), which re-anchors
  // the week-ends grid (now Sep 27, Sep 20, Sep 13, ... instead of Sep 24,
  // Sep 17, Sep 10, ...). Recomputed directly off the mirror: the same Sep 12
  // restatement note now lands on the week ending 2026-09-13, not 2026-09-17.
  const r = t.rows.find((x) => x[col(H, 'Artist ID')] === DELIA && x[col(H, 'Service key')] === 'applemusic'
    && x[col(H, 'Week ends')] === '2026-09-13');
  assert.match(r[col(H, 'Note')], /Apple Music restated its lifetime count on Sep 12 for 84 releases \(283,848 → 262,514\); not counted as a gain or a loss/);
  assert.ok(r[col(H, 'Streams gained')] === '' || r[col(H, 'Streams gained')] >= 0);
});

test('every artist gets the same workbook (gap2-08): shared tabs and a posts view each', { skip }, () => {
  const m = mirror();
  for (const key of ['audience', 'streams']) {
    const t = m.tabs.find((x) => x.key === key);
    const ids = new Set(t.rows.map((r) => r[col(t.header, 'Artist ID')]));
    assert.ok(ids.has(MAX) && ids.has(DELIA), key);
  }
  const views = Object.fromEntries(m.postViews.map((v) => [v.artistId, v.tables.length]));
  assert.ok(views[MAX] >= 5 && views[DELIA] >= 2);
});

test('posts on the clone: the 76 Instagram image posts that stored views 0 are blank, as in the app', { skip }, () => {
  const v = mirror().postViews.find((x) => x.artistId === MAX);
  const ig = v.tables.find((t) => t.platformKey === 'instagram');
  const images = ig.posts.filter((p) => p.type === 'image');
  assert.ok(images.length >= 10);
  assert.ok(images.every((p) => p.views == null && p.shares == null && p.saves == null));
});

test('the preview dry run on the clone is ok and states its row counts', { skip }, () => {
  const p = S.previewSheetsSync(db, { today: TODAY, sampleRows: 2 });
  assert.equal(p.ok, true);
  assert.deepEqual(p.problems, []);
  assert.ok(p.tabs[0].rowCount > 1000 && p.tabs[1].rowCount > 300);
  assert.deepEqual(p.warnings, []);
});
