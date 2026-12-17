'use strict';

// w1f live paths (2026-09-25 optimize-16 w1f, orchestrator). The ≈ marking
// for untagged display-rounded readings must reach the two live paths the
// integration round could not touch:
//   1. loadTrends attaches full-history exactness evidence to each windowed
//      follower series (followerSeries.evidence), so the report summary and
//      the trends adapter still mark ≈ when the window holds no exact reading;
//   2. Today's "What changed" followers item prints the formatted "≈ −821"
//      figure instead of a bare signed number.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'w1f-live-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* ok */ }

// Real clone shape (Elias Thorne, platform 'tiktok'): untagged display-rounded
// readings Apr–May, then 'exact' readings from May 25 that are off the step.
const TIKTOK = [
  ['2026-04-13', 88300, 'unknown'], ['2026-04-19', 88300, null], ['2026-04-21', 88200, null],
  ['2026-05-12', 88100, null], ['2026-05-18', 88100, 'unknown'], ['2026-05-25', 88000, 'exact'],
  ['2026-05-31', 87995, 'exact'], ['2026-06-01', 87981, 'exact'],
];

function seed() {
  const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'live.sqlite'));
  const db = getDb();
  const NOW = '2026-06-02T12:00:00.000Z';
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('max', 'Elias Thorne', NOW, NOW);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
              VALUES (?,?,?,1,?,?)`).run('max', 'tiktok', 'tiktok', NOW, NOW);
  for (const [d, f, src] of TIKTOK) {
    db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source, payload_json)
                VALUES (?,?,?,?,?,?,?,'{}')`).run('max', 'tiktok', 'tiktok', d, d + 'T12:00:00.000Z', f, src);
  }
  return { closeDatabase };
}

test('loadTrends: a window that ends before the first exact reading still carries full-history evidence', () => {
  const { closeDatabase } = seed();
  const { loadTrends } = require('../electron/v2/read-models/trends-read-model');
  const AC = require('../electron/v2/read-models/presentation/audience-change');
  // Window May 1 → May 20: only untagged readings inside it.
  const vm = loadTrends('max', { rangeDays: 19, endIso: '2026-05-20' });
  const tk = vm.platforms.find((p) => p.platformKey === 'tiktok');
  assert.ok(tk && tk.followerSeries, 'tiktok follower series present');
  const inWindow = tk.followerSeries.points;
  assert.ok(inWindow.length > 0 && inWindow.every((p) => p.source !== 'exact'), 'window holds no exact reading');
  // Window-only evidence cannot see the step; full-history evidence can.
  assert.equal(AC.approxEvidence(inWindow.map((p) => ({ value: p.value, source: p.source }))).offSteps.includes(100), false);
  assert.ok(tk.followerSeries.evidence && tk.followerSeries.evidence.offSteps.includes(100),
    'full-history evidence names step 100: ' + JSON.stringify(tk.followerSeries.evidence));
  // An all-time read (no window) is unchanged: no evidence field is added.
  const all = loadTrends('max', { rangeDays: 0 });
  const tkAll = all.platforms.find((p) => p.platformKey === 'tiktok');
  assert.equal(tkAll.followerSeries.evidence, undefined);
  closeDatabase();
});

test('Today "What changed": a rounded followers change prints "≈ −…", an exact one prints the plain signed number', async () => {
  const W = await import('file://' + path.join(ROOT, 'renderer/social/screens/today/what-changed.js'));
  const pts = (rows) => rows.map(([date, value, source]) => ({ date, value, source }));
  const vm = {
    platforms: [{
      platformKey: 'tiktok', label: 'TikTok',
      followerSeries: { points: pts([['2026-05-18', 88100, null], ['2026-05-25', 87981, 'exact']]) },
      followerMetric: 'followers',
      points: pts([['2026-05-18', 88100, null], ['2026-05-25', 87981, 'exact']]),
    }],
  };
  const it = W.pickFollowers(vm);
  assert.ok(it, 'a followers item is picked');
  assert.equal(it.approx, true, 'untagged 88,100 → exact 87,981 is a rounded change');
  assert.match(it.fig, /^≈/);
  // All-exact readings print the plain signed number.
  const vmExact = { platforms: [{ ...vm.platforms[0],
    followerSeries: { points: pts([['2026-05-25', 88012, 'exact'], ['2026-06-01', 87981, 'exact']]) },
    points: pts([['2026-05-25', 88012, 'exact'], ['2026-06-01', 87981, 'exact']]) }] };
  const ex = W.pickFollowers(vmExact);
  assert.ok(ex);
  assert.equal(ex.approx, false);
  assert.doesNotMatch(ex.fig, /≈/);
  // The source line: itemHTML reads it.fig for followers.
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/today/what-changed.js'), 'utf8');
  assert.match(src, /it\.fig \? it\.fig : signed\(it\.change\)/);
});
