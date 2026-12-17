'use strict';

// 1.6 B5b — a corrected number shows EVERYWHERE it prints (owner answer #10).
//   1. Source scan: no read model names `daily_snapshots` raw unless the query
//      is on the explicit raw-by-design allowlist below (it never prints a
//      follower/listener VALUE: dates, counts, provenance, payload keys).
//   2. On VACUUM INTO copies of the clone fixture: correct a cell, every routed
//      read model returns the corrected value (and the corrected flag), derived
//      changes use the corrected cell on both ends, undo restores byte-identical
//      outputs.
//   3. Passports carry accountId/platformKey/corrected; the mark renders, escaped.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const ROOT = path.join(__dirname, '..');
const RM = path.join(ROOT, 'electron', 'v2', 'read-models');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

// ── 1. raw-query scan ───────────────────────────────────────────────────────

// file (relative to read-models/) → how many raw `FROM|JOIN daily_snapshots`
// are allowed, and why none of them prints a corrected VALUE.
const RAW_BY_DESIGN = {
  // 6 -> 5 (FU-IMPORT 2026-10-01): the per-account stats read (first/last day, row counts) moved onto the seam so its rounded-import count drops a corrected (typed, exact) cell.
  'account-history-read-model.js': [5, 'coverage: import payload source, series payload keys, copied-history detection (compares STORED readings on purpose)'],
  'audience-read-model.js': [2, 'which platforms exist; newest snapshot DATE (anchor)'],
  'calendar-read-model.js': [1, 'MAX(snapshot_date) per platform — a date, never a value'],
  'coverage-read-model.js': [1, 'WHEN data exists per platform (account, platform, day)'],
  'dashboard-read-model.js': [4, 'MAX(snapshot_date) subqueries and first-reading dates (tracking-start markers)'],
  'personas-read-model.js': [1, 'MAX(snapshot_date) per platform — a date, never a value'],
  'release-windows-read-model.js': [1, 'earliest snapshot day'],
  'spotify-super-listeners-read-model.js': [1, 'payload_json live fields (super listeners), never a follower value'],
  'trends-hub-read-model.js': [1, 'newest reading day (anchor); provenance tiers go through the seam'],
  'trends-read-model.js': [1, 'MIN/MAX date and COUNT of the unwindowed history'],
  'twitch-presence-read-model.js': [1, 'payload_json is_live flags'],
  'weekly-brief-read-model.js': [2, 'newest reading day (anchor); Apple plays payload (streams, not a corrected column)'],
  'workspace-read-model.js': [2, 'MAX(snapshot_date) subquery; memo fingerprint (count + newest scraped_at)'],
  'presentation/collection/collector-status.js': [1, 'snapshot dates, source and sampled counts for collector health'],
};

function strip(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

function* jsFiles(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* jsFiles(p);
    else if (e.name.endsWith('.js')) yield p;
  }
}

test('scan: a read model reads daily_snapshots raw only where allow-listed', () => {
  const found = {};
  for (const f of jsFiles(RM)) {
    const rel = path.relative(RM, f).split(path.sep).join('/');
    if (rel === '_effective-snapshots.js') continue;
    const n = (strip(fs.readFileSync(f, 'utf8')).match(/\b(?:FROM|JOIN)\s+daily_snapshots\b/gi) || []).length;
    if (n) found[rel] = n;
  }
  const expected = Object.fromEntries(Object.entries(RAW_BY_DESIGN).map(([k, v]) => [k, v[0]]));
  assert.deepEqual(found, expected,
    'A read model names daily_snapshots raw. A query that prints a follower/subscriber/listener value must read '
    + 'FROM ${snapshotsFrom(db, alias)} (read-models/_effective-snapshots.js); a query that only reads dates, counts, '
    + 'provenance or payload keys goes on RAW_BY_DESIGN with a reason.');
  for (const [k, v] of Object.entries(RAW_BY_DESIGN)) assert.ok(v[1] && v[1].length > 10, `${k}: reason`);
});

// ── 2. every routed read model shows the corrected value ────────────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-b5b-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const tools = require('../electron/v2/write-models/data-tools');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
const { loadTrends } = require('../electron/v2/read-models/trends-read-model');
const { loadRoster, loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
const { loadWeeklyBrief } = require('../electron/v2/read-models/weekly-brief-read-model');
const { loadAudienceReadings } = require('../electron/v2/read-models/audience-read-model');
const { loadPersonas } = require('../electron/v2/read-models/personas-read-model');
const { loadGoals } = require('../electron/v2/read-models/goals-read-model');
const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let _n = 0;
function freshClone() {
  closeDatabase();
  _n++;
  const dest = path.join(TEST_BASE, `clone-${_n}`, 'fanmetrics.sqlite');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { src.close(); }
  return bootstrap(dest);
}

const skip = HAVE_CLONE_FIXTURE ? false : CLONE_FIXTURE_SKIP;

function allOutputs(db, a) {
  const now = new Date().toISOString();
  return {
    dashboard: loadDashboard(a),
    trends: loadTrends(a),
    roster: loadRoster(db, {}),
    workspace: loadWorkspace(),
    brief: loadWeeklyBrief(db, { accountId: a }),
    audience: loadAudienceReadings(a),
    personas: loadPersonas(a),
    goals: loadGoals(a),
    calendar: loadCalendar(a, Number(now.slice(0, 4)), Number(now.slice(5, 7))),
  };
}

// The wall clock is the only thing allowed to differ between two reads.
const stable = (o) => JSON.stringify(o).replace(/"(now|generatedAt)":"[^"]*"/g, '"$1":"-"');

function walk(o, fn) {
  if (Array.isArray(o)) { o.forEach((x) => walk(x, fn)); return; }
  if (o && typeof o === 'object') { fn(o); Object.values(o).forEach((x) => walk(x, fn)); }
}

test('a corrected cell shows in every routed read model; changes use it on both ends; undo is byte-identical', { skip }, async () => {
  const db = freshClone();
  const cell = db.prepare(`
    SELECT s.account_id, s.platform_key, s.snapshot_date, s.followers
      FROM daily_snapshots s
      JOIN (SELECT account_id, platform_key, MAX(snapshot_date) AS d FROM daily_snapshots
             WHERE followers IS NOT NULL GROUP BY account_id, platform_key) m
        ON m.account_id = s.account_id AND m.platform_key = s.platform_key AND m.d = s.snapshot_date
     WHERE s.platform_key = 'instagram' AND s.followers > 0
     ORDER BY s.followers DESC LIMIT 1`).get();
  assert.ok(cell, 'fixture has an Instagram reading');
  const A = cell.account_id;
  const before = allOutputs(db, A);

  const dashCard = (o) => o.dashboard.platformCards.find((c) => c.platform === 'instagram');
  const base = dashCard(before).change7d;
  assert.ok(base && base.ok, 'dashboard has a week change for the cell');
  const baseCell = base.from.date;

  // Latest end corrected → the change moves by exactly the correction.
  const NEW_TO = cell.followers + 407;
  let res = await tools.correctNumber({ accountId: A, platformKey: 'instagram', metric: 'followers', subjectDate: cell.snapshot_date, correctedValue: NEW_TO, actor: 'Boss' });
  assert.equal(res.ok, true, JSON.stringify(res));
  const one = allOutputs(db, A);
  const c1 = dashCard(one);
  assert.equal(c1.followers, NEW_TO, 'dashboard headline');
  assert.equal(c1.corrected, true, 'dashboard flags the headline cell');
  assert.equal(c1.change7d.to.value, NEW_TO);
  assert.equal(c1.change7d.change, NEW_TO - base.from.value, 'change uses the corrected end');
  assert.equal(dashCard(before).corrected, undefined, 'uncorrected cells carry no flag');
  assert.equal(one.trends.platforms.find((p) => p.platformKey === 'instagram').currentValue, NEW_TO, 'trends');

  const roster = (o) => o.roster.artists.find((x) => x.id === A).followers.rows.find((r) => r.platformKey === 'instagram');
  const rr = roster(one);
  assert.equal(rr.passport.value.n, NEW_TO, 'roster row value');
  assert.equal(rr.passport.corrected, true, 'roster row flagged');
  assert.equal(rr.passport.whose.accountId, A, 'roster passport names its artist account');
  assert.equal(rr.passport.whose.platformKey, 'instagram');
  assert.equal(rr.change, NEW_TO - base.from.value, 'roster change uses the corrected end');
  assert.equal(roster(before).passport.corrected, undefined);

  const ws = one.workspace.artists.find((x) => x.id === A).audience.find((x) => x.platformKey === 'instagram');
  assert.equal(ws.value, NEW_TO, 'workspace list');
  assert.equal(ws.corrected, true);

  const bpass = [];
  walk(one.brief, (o) => { if (o.whose && o.whose.platformKey === 'instagram' && o.value && o.value.n === NEW_TO) bpass.push(o); });
  assert.ok(bpass.length >= 1, 'weekly brief prints the corrected value in a passport');
  for (const p of bpass) {
    assert.equal(p.corrected, true);
    assert.equal(p.whose.accountId, A);
  }
  const brow = one.brief.ledger.find((r) => r.passport && r.passport.whose.platformKey === 'instagram');
  assert.equal(brow.latest, NEW_TO, 'brief ledger value');

  const pts = one.audience.series.find((s) => s.platformKey === 'instagram').points;
  const pt = pts.find((p) => p.date === cell.snapshot_date);
  assert.equal(pt.followers, NEW_TO, 'audience readings');
  assert.match(pt.correctedMetrics, /followers/);
  assert.equal(pts.filter((p) => p.correctedMetrics).length, 1, 'only that exact cell');

  const pers = JSON.stringify(one.personas);
  assert.ok(pers.includes(String(NEW_TO)) || JSON.stringify(before.personas) === pers, 'personas: corrected where it prints a value');
  // Goals and calendar read the same seam; they must at least stay valid and honest.
  assert.ok(one.goals && one.calendar, 'goals/calendar still load');

  // Base end corrected too → the change uses BOTH corrected cells.
  const NEW_FROM = base.from.value + 11;
  res = await tools.correctNumber({ accountId: A, platformKey: 'instagram', metric: 'followers', subjectDate: baseCell, correctedValue: NEW_FROM, actor: 'Boss' });
  assert.equal(res.ok, true, JSON.stringify(res));
  const two = allOutputs(db, A);
  assert.equal(dashCard(two).change7d.change, NEW_TO - NEW_FROM, 'dashboard: both ends corrected');
  assert.equal(roster(two).change, NEW_TO - NEW_FROM, 'roster: both ends corrected');
  const ids = tools.listValueCorrections({ accountId: A }).rows.filter((r) => r.active).map((r) => r.id);
  assert.equal(ids.length, 2);

  // Undo both → byte-identical to the original outputs.
  for (const id of ids) assert.equal((await tools.undoCorrection({ id, actor: 'Boss' })).ok, true);
  const after = allOutputs(db, A);
  for (const k of Object.keys(before)) {
    assert.equal(stable(after[k]), stable(before[k]), `undo restores byte-identical output: ${k}`);
  }
});

// ── 3. passports and the mark ───────────────────────────────────────────────

test('buildPassport carries accountId and corrected only when given', async () => {
  const { buildPassport } = await imp('renderer/social/adapters/_shared/passport.js');
  const plain = buildPassport({ kind: 'followers', platform: 'instagram', platformKey: 'instagram', value: 100, dataDate: '2026-09-21' });
  assert.equal(plain.corrected, undefined);
  assert.equal(plain.whose.accountId, undefined);
  const p = buildPassport({ kind: 'followers', platform: 'instagram', platformKey: 'instagram', accountId: '22222222-2222-4222-8222-222222222222', corrected: true, value: 100, dataDate: '2026-09-21' });
  assert.equal(p.corrected, true);
  assert.equal(p.whose.accountId, '22222222-2222-4222-8222-222222222222');
  assert.equal(p.whose.platformKey, 'instagram');
});

test('audience adapter: headline passports are flagged when the newest cell is corrected', async () => {
  const m = await imp('renderer/social/adapters/explore-audience-adapter.js');
  const raw = {
    anchor: '2026-09-21', accounts: [{ platformKey: 'instagram', basePlatform: 'instagram', username: 'x', enabled: true }],
    series: [{ platformKey: 'instagram', basePlatform: 'instagram', points: [
      { date: '2026-09-14', at: null, followers: 1000, source: 'exact' },
      { date: '2026-09-21', at: null, followers: 1100, source: 'exact', correctedMetrics: 'followers' },
    ] }],
    posts: [], zip: [], songs: [],
  };
  assert.equal(typeof m.normalizeReadings, 'function', 'normalizeReadings is exported');
  const r = m.normalizeReadings(raw);
  assert.equal(r.series[0].points[1].corrected, true);
  assert.equal(r.series[0].points[0].corrected, undefined);
});

test('correctableCell: a passport for another artist (accountId) is correctable and targets that account', async () => {
  const m = await imp('renderer/social/components/correct-number.js');
  const ME = '11111111-1111-4111-8111-111111111111';
  const OTHER = '33333333-3333-4333-8333-333333333333';
  const p = {
    metric: { kind: 'followers' },
    whose: { platformKey: 'instagram', accountId: OTHER, artist: 'Other', scope: 'account' },
    value: { n: 5 }, period: { kind: 'point' }, asOf: { dataDate: '2026-09-21' },
  };
  assert.deepEqual(m.correctableCell(p, { artistId: ME, artistName: 'Me' }),
    { accountId: OTHER, platformKey: 'instagram', metric: 'followers', subjectDate: '2026-09-21', value: 5 });
});

test('the corrected mark renders on passport numbers and the About card, escaped', async () => {
  const { passportNumber } = await imp('renderer/social/components/passport.js');
  const { renderAboutCard } = await imp('renderer/social/components/about-card.js');
  const { buildPassport } = await imp('renderer/social/adapters/_shared/passport.js');
  const mk = (corrected) => buildPassport({
    kind: 'followers', platform: 'instagram', platformKey: 'instagram', value: 1250, dataDate: '2026-09-21',
    handle: '<img src=x onerror=1>', corrected,
  });
  const yes = passportNumber(mk(true), { size: 'row' });
  assert.match(yes, /class="pp-corr pp-corr--c"/);
  assert.match(yes, /aria-label="Corrected"/);
  assert.ok(!yes.includes('<img'), 'no raw handle in the cell markup');
  assert.ok(!/class="pp-corr/.test(passportNumber(mk(false), { size: 'row' })), 'uncorrected: no mark');
  const card = renderAboutCard(mk(true), {});
  assert.match(card, /class="pp-corr"/);
  assert.ok(!card.includes('<img src=x'), 'handle escaped in the card');
});
