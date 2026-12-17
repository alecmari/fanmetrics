'use strict';

// FU-IMPORT (1.7 close-out 2026-10-01): the history import's rows, as the REAL read
// models see them.
//   F2  an imported row ranks below every capture: it never outranks a legacy
//       'unknown' capture in the trends-hub tier filter, never baselines a captured
//       reading in the dashboard Δ7d, and never moves lastScrapedAt / a card's
//       scrapedAt / the findings monthly-listeners watermark.
//   F3  a K/M (rounded) import reads ≈ everywhere it prints, the way a
//       followers_source 'rounded' reading does; a corrected cell is exact.
//   M1/M2  a stray quote in a note column before the date, or in the header row,
//       refuses with malformed-quote and its line, never swallowing a day.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-imp-rm-'));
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

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const H = require('../electron/v2/import/history');
const P = require('../electron/v2/import/history/parse');
const { loadTrends } = require('../electron/v2/read-models/trends-read-model');
const { loadTrendsHub, _followerSourceRanks } = require('../electron/v2/read-models/trends-hub-read-model');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
const { loadAudienceReadings } = require('../electron/v2/read-models/audience-read-model');
const { loadAccountHistory } = require('../electron/v2/read-models/account-history-read-model');
const { evidenceWatermark } = require('../electron/v2/findings/boot-pass');

const NOW = '2026-10-01T12:00:00.000Z';
let n = 0;
function fresh() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `r-${n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('a1', 'Delia', NOW, NOW);
  db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?,?,?,?,?)').run('a1', 'instagram', 'instagram', NOW, NOW);
  return db;
}
function capture(db, day, followers, source = null, extra = {}) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source, monthly_listeners, payload_json)
              VALUES ('a1', 'instagram', 'instagram', ?, ?, ?, ?, ?, '{}')`)
    .run(day, `${day}T15:00:00.000Z`, followers, source, extra.monthly_listeners ?? null);
}
const ctx = (db) => ({ db, now: NOW, role: 'writer' });
const MAP = { Date: 'date', Followers: 'followers' };
function importFile(db, lines, mapping = MAP) {
  return H.commitHistory({ buffer: Buffer.from(lines.join('\n')), name: 'a.csv', accountId: 'a1', platformKey: 'instagram', mapping }, ctx(db));
}
// Jan 1-8 2025 imported; Jan 2 is a K figure (12.3K -> 12300, rounded).
const FILE = ['Date,Followers', '2025-01-01,12000', '2025-01-02,12.3K', '2025-01-03,12400', '2025-01-04,12450',
  '2025-01-05,12500', '2025-01-06,12550', '2025-01-07,12600', '2025-01-08,12650'];

test.after(() => { closeDatabase(); fs.rmSync(TEST_BASE, { recursive: true, force: true }); });

test('F2 trends-hub: imported days never outrank a legacy "unknown" capture in one window', () => {
  const db = fresh();
  assert.equal(importFile(db, FILE).added, 8);
  for (const d of ['2025-01-10', '2025-01-11', '2025-01-12']) capture(db, d, 13000, 'unknown');
  const ranks = _followerSourceRanks(db, 'a1', null, null, null).get('instagram');
  // Only the captures classify: 'unknown' is the best tier, and no imported day has a rank.
  assert.deepEqual([...ranks.byDate.keys()].sort(), ['2025-01-10', '2025-01-11', '2025-01-12']);
  const hub = loadTrendsHub('a1', { rangeDays: 'all', group: 'day' });
  const ig = hub.metrics.followers.perPlatform.find((p) => p.platformKey === 'instagram');
  // Every captured day survives the tier filter (before the fix the NULL-source imports
  // ranked 'rounded', above 'unknown', and dropped all three captured days), and the
  // imported days are kept too (no rank = never dropped blind).
  assert.equal(ig.currentValue, 13000);
  assert.equal(ig.points.length, 11);
});

test('F2 freshness: imports never move lastScrapedAt, a card\'s scrapedAt, or the findings watermark', () => {
  const db = fresh();
  importFile(db, ['Date,Followers,Monthly listeners', '2025-01-01,1000,500', '2025-01-02,1010,510'],
    { Date: 'date', Followers: 'followers', 'Monthly listeners': 'monthly_listeners' });
  // Import only: no capture has happened.
  const t0 = loadTrends('a1', { rangeDays: 'all' }).platforms.find((p) => p.platformKey === 'instagram');
  assert.equal(t0.lastScrapedAt, null);
  const d0 = loadDashboard('a1');
  assert.equal(d0.platformCards[0].scrapedAt, null);
  assert.equal(d0.platformCards[0].followers, 1010, 'the imported reading still prints');
  assert.equal(evidenceWatermark(db, 'a1'), null);
  // A capture moves all three.
  capture(db, '2025-02-01', 1100, null, { monthly_listeners: 600 });
  assert.equal(loadTrends('a1', { rangeDays: 'all' }).platforms.find((p) => p.platformKey === 'instagram').lastScrapedAt, '2025-02-01T15:00:00.000Z');
  assert.equal(loadDashboard('a1').platformCards[0].scrapedAt, '2025-02-01T15:00:00.000Z');
  assert.equal(evidenceWatermark(db, 'a1'), '2025-02-01T15:00:00.000Z');
});

test('F2 dashboard Δ7d: an imported day never baselines a captured reading', () => {
  const db = fresh();
  importFile(db, FILE);
  capture(db, '2025-01-10', 13000); // untagged capture: before the fix, Jan 3 (imported) was its baseline
  const card = loadDashboard('a1').platformCards[0];
  assert.equal(card.followers, 13000);
  assert.equal(card.delta7dAbs, null);
  assert.equal(card.change7d.ok, false);
  assert.equal(card.change7d.reason, 'source-changed');
  // Two captures a week apart still difference.
  capture(db, '2025-01-17', 13100);
  const c2 = loadDashboard('a1').platformCards[0];
  assert.deepEqual([c2.change7d.ok, c2.delta7dAbs, c2.change7d.from.date], [true, 100, '2025-01-10']);
});

test('F3 a K/M import reads ≈ in trends, dashboard, audience and account history', () => {
  const db = fresh();
  // Jan 1-7; Jan 2 and Jan 7 are K figures.
  importFile(db, [...FILE.slice(0, 7), '2025-01-07,12.6K']);
  // trends: every imported day is source 'imported' (its own family) and the K days carry
  // approx: true — never source 'rounded', which would share a family with a rounded
  // capture (rev 1, C2). The imported row's own followers_source stays NULL.
  const pts = loadTrends('a1', { rangeDays: 'all' }).platforms.find((p) => p.platformKey === 'instagram').followerSeries.points;
  assert.deepEqual([...new Set(pts.map((p) => p.source))], ['imported']);
  assert.deepEqual(pts.filter((p) => p.approx === true).map((p) => p.date), ['2025-01-02', '2025-01-07']);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM daily_snapshots WHERE followers_source IS NOT NULL').get().c, 0);
  // dashboard: the latest reading (Jan 7, 12.6K) is the headline: ≈ like a rounded source.
  const card = loadDashboard('a1').platformCards[0];
  assert.deepEqual([card.followers, card.followersSource, card.approx], [12600, 'rounded', true]);
  assert.equal(card.change7d.rounded, card.change7d.ok, 'a measured change with a ≈ end is ≈');
  // audience readings: same mark, and the metric named.
  const aud = loadAudienceReadings('a1').series.find((s) => s.platformKey === 'instagram').points;
  const jan2 = aud.find((p) => p.date === '2025-01-02');
  assert.deepEqual([jan2.source, jan2.approx, jan2.approxMetrics, jan2.at], ['imported', true, 'followers', null]);
  const jan3 = aud.find((p) => p.date === '2025-01-03');
  assert.deepEqual([jan3.source, jan3.approx, jan3.approxMetrics], ['imported', undefined, undefined]);
  // account history: how many imported readings are ≈.
  const acct = loadAccountHistory('a1').accounts.find((a) => a.platformKey === 'instagram');
  assert.deepEqual([acct.importedReadings, acct.importedRoundedReadings], [7, 2]);
  // A corrected cell is a typed exact value: no longer ≈ anywhere.
  db.prepare(`INSERT INTO corrections (kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, created_at)
              VALUES ('value', 'a1', 'instagram', 'followers', '2025-01-07', 12600, 12611, ?)`).run(NOW);
  const c2 = loadDashboard('a1').platformCards[0];
  assert.deepEqual([c2.followers, c2.followersSource, c2.approx], [12611, null, undefined]);
  const pts2 = loadTrends('a1', { rangeDays: 'all' }).platforms.find((p) => p.platformKey === 'instagram').followerSeries.points;
  assert.deepEqual(pts2.filter((p) => p.approx === true).map((p) => p.date), ['2025-01-02']);
  assert.equal(loadAccountHistory('a1').accounts.find((a) => a.platformKey === 'instagram').importedRoundedReadings, 1);
});

test('F3 a rounded monthly-listeners import is approx on the listener series and the dashboard card', () => {
  const db = fresh();
  db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?,?,?,?,?)').run('a1', 'spotify', 'spotify', NOW, NOW);
  H.commitHistory({ buffer: Buffer.from('Date,Monthly listeners\n2025-01-01,12000\n2025-01-02,1.2M\n'), name: 's.csv', accountId: 'a1', platformKey: 'spotify',
    mapping: { Date: 'date', 'Monthly listeners': 'monthly_listeners' } }, ctx(db));
  const sp = loadTrends('a1', { rangeDays: 'all' }).platforms.find((p) => p.platformKey === 'spotify');
  assert.deepEqual(sp.listenerSeries.points.map((p) => [p.date, p.approx === true]), [['2025-01-01', false], ['2025-01-02', true]]);
  const card = loadDashboard('a1').platformCards.find((c) => c.platform === 'spotify');
  assert.deepEqual([card.measure, card.followers, card.approx, card.followersSource], ['monthly_listeners', 1200000, true, null]);
});

test('M1 a stray quote in a note column BEFORE the date column refuses, naming its line', () => {
  const db = fresh();
  const mapping = { Notes: 'note', Date: 'date', Followers: 'followers' };
  // The quote opens on line 2 and swallows the rest of that row (Jan 1, 1000) into the note.
  const buf = Buffer.from('Notes,Date,Followers\n"oops,2025-01-01,1000\nlater",2025-01-02,1010\n,2025-01-03,1020\n');
  assert.throws(() => H.previewHistory({ buffer: buf, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping }, ctx(db)),
    (e) => e.code === 'malformed-quote' && e.line === 2 && /line 2/.test(e.message));
  assert.throws(() => H.commitHistory({ buffer: buf, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping }, ctx(db)), (e) => e.code === 'malformed-quote');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM daily_snapshots').get().c, 0, 'nothing landed');
  // A real multi-line note in that position still imports (its first line has no day after a comma).
  const ok = Buffer.from('Notes,Date,Followers\n"Tour, night one\nsold out",2025-01-01,1000\n"2025-01-02 was launch\nbig",2025-01-02,1010\n');
  assert.equal(H.commitHistory({ buffer: ok, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping }, ctx(db)).added, 2);
});

test('M2 a stray quote in the header row refuses, naming its line; a wrapped header still reads', () => {
  const buf = Buffer.from('Date,"Followers\n2025-01-01,1000\n2025-01-02",1010\n2025-01-03,1020\n');
  assert.throws(() => P.readTable(buf, { name: 'x.csv' }), (e) => e.code === 'malformed-quote' && e.line === 1 && /line 1/.test(e.message));
  const db = fresh();
  assert.throws(() => H.previewHistory({ buffer: buf, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping: MAP }, ctx(db)), (e) => e.code === 'malformed-quote');
  // With an Excel 'sep=' line the number is the file's own line.
  assert.throws(() => P.readTable(Buffer.from(`sep=,\n${buf.toString()}`), { name: 'x.csv' }), (e) => e.code === 'malformed-quote' && e.line === 2);
  const wrapped = P.readTable(Buffer.from('Date,"Followers\n(IG, total)"\n2025-01-03,1020\n'), { name: 'x.csv' });
  assert.deepEqual([wrapped.headers, wrapped.rows], [['Date', 'Followers\n(IG, total)'], [['2025-01-03', '1020']]]);
});

// ── rev 1 (critic C1–C6): every other reader of the same rows ─────────────────
const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
const { loadCollectorStatus } = require('../electron/v2/read-models/presentation/collection/collector-status');
const { loadWeeklyBrief } = require('../electron/v2/read-models/weekly-brief-read-model');
const { audienceChange } = require('../electron/v2/read-models/presentation/audience-change');
const sheets = require('../electron/sheets-sync');
const RENDERER_AC = path.join(__dirname, '../renderer/social/adapters/_shared/audience-change.js');
const igConn = (db) => loadCollectorStatus({ db, accountId: 'a1', now: NOW }).artists[0].connections.find((c) => c.platformKey === 'instagram');
function days(from, count, f) {
  const out = [];
  const d0 = Date.parse(`${from}T00:00:00Z`);
  for (let i = 0; i < count; i += 1) out.push(f(new Date(d0 + i * 864e5).toISOString().slice(0, 10), i));
  return out;
}

test('C1 freshness: an imports-only account was never collected — workspace, Connections, weekly brief', () => {
  const db = fresh();
  importFile(db, ['Date,Followers', '2026-09-28,1000', '2026-09-29,1.1K']);
  const ws = loadWorkspace({}).artists.find((a) => a.id === 'a1');
  assert.equal(ws.lastScrapedAt, null, 'the import\'s noon stamp is not a capture');
  assert.deepEqual(ws.audience.map((a) => [a.value, a.imported, a.approx]), [[1100, true, true]], 'still listed, marked ≈');
  const conn = igConn(db);
  assert.equal(conn.lastCollected, null, 'Connections never says the collector ran on an imported day');
  assert.deepEqual(conn.sourcesConsidered.filter((s) => s.source === 'snapshot' && s.day), []);
  const led = loadWeeklyBrief(db, { accountId: 'a1', now: NOW }).ledger.find((l) => l.platformKey === 'instagram') || loadWeeklyBrief(db, { accountId: 'a1', now: NOW }).ledger[0];
  assert.equal(led.readThisWeek, false, 'a file\'s figure dated this week was not read this week');
  assert.equal(led.passport.asOf.capturedAt, null);
  // A real capture moves all three.
  capture(db, '2026-09-30', 1120);
  assert.equal(loadWorkspace({}).artists.find((a) => a.id === 'a1').lastScrapedAt, '2026-09-30T15:00:00.000Z');
  assert.equal(igConn(db).lastCollected.day, '2026-09-30');
  const led2 = loadWeeklyBrief(db, { accountId: 'a1', now: NOW }).ledger[0];
  assert.deepEqual([led2.readThisWeek, led2.passport.asOf.capturedAt], [true, '2026-09-30T15:00:00.000Z']);
});

test('C2 Explore, audience readings and the Sheets export never baseline a capture on an imported day', async () => {
  const db = fresh();
  importFile(db, ['Date,Followers', ...days('2025-06-01', 100, (d, i) => `${d},${10000 + i * 10}`)]);
  capture(db, '2025-10-01', 20000);
  capture(db, '2025-10-02', 20010);
  // trends (Explore / report summary): imported points are their own source family.
  const pts = loadTrends('a1', { rangeDays: 'all' }).platforms.find((p) => p.platformKey === 'instagram').followerSeries.points;
  assert.deepEqual([...new Set(pts.map((p) => p.source))], ['imported', null]);
  const ch90 = audienceChange(pts, { measure: 'followers', windowDays: 90, baseline: 'at-or-before' });
  assert.deepEqual([ch90.ok, ch90.reason], [false, 'source-changed'], 'before: +9,680 from an imported Jul 4');
  // The renderer twin Explore's 90-day chip runs over the same points.
  const ac = await import(RENDERER_AC);
  const span = ac.sameSourceSpan(pts.map((p) => ({ date: p.date, value: p.value, source: p.source })));
  assert.deepEqual([span.pts.length, span.changed], [2, true]);
  // audience readings (Explore audience): same family split.
  const aud = loadAudienceReadings('a1').series.find((s) => s.platformKey === 'instagram').points;
  const ach = audienceChange(aud.map((p) => ({ date: p.date, value: p.followers, source: p.source })), { measure: 'followers', windowDays: 90, baseline: 'at-or-before' });
  assert.deepEqual([ach.ok, ach.reason], [false, 'source-changed']);
  // Sheets: week 0 has no change measured from Sep 8 (an imported day) any more.
  const row = sheets.buildAudienceRows(db, { id: 'a1', name: 'Delia' }, { endDay: '2025-10-02', now: NOW })[0];
  const C = sheets.AUDIENCE_HEADER.reduce((o, h, i) => ({ ...o, [h]: i }), {});
  assert.deepEqual([row[C.Value], row[C['Change over 7 days']], row[C['Change measured from']]], [20010, '', '']);
  assert.match(row[C['About the change']], /source changed/);
  // Imported-vs-imported still differences (a week inside the file).
  const old = sheets.buildAudienceRows(db, { id: 'a1', name: 'Delia' }, { endDay: '2025-10-02', now: NOW })
    .find((r) => r[C['As of']] === '2025-09-08');
  assert.equal(old[C.Source], 'imported from a file (imported)');
  const span7 = (Date.parse('2025-09-08') - Date.parse(old[C['Change measured from']])) / 864e5;
  assert.ok(span7 >= 6 && old[C['Change over 7 days']] === span7 * 10, 'the file\'s own +10 a day');
});

test('C3 rounded imports read ≈ in the Sheets export and on the trends-hub follower line', () => {
  const db = fresh();
  importFile(db, ['Date,Followers', '2025-01-01,12K', '2025-01-02,12.1K', '2025-01-03,12.2K', '2025-01-09,12.9K']);
  const C = sheets.AUDIENCE_HEADER.reduce((o, h, i) => ({ ...o, [h]: i }), {});
  const rows = sheets.buildAudienceRows(db, { id: 'a1', name: 'Delia' }, { endDay: '2025-01-09', now: NOW });
  const w0 = rows[0];
  assert.equal(w0[C.Value], 12900);
  assert.match(w0[C['Exact?']], /^≈ approximate/);
  assert.equal(w0[C['Change over 7 days']], 700);
  assert.match(w0[C['About the change']], /≈ approximate/, 'a change between two K figures is ≈');
  // Hub: the imported K days are marked; the exact captures keep the bare shape.
  capture(db, '2025-01-12', 12345, 'exact');
  capture(db, '2025-01-13', 12399, 'exact');
  const ig = loadTrendsHub('a1', { rangeDays: 'all', group: 'day' }).metrics.followers.perPlatform.find((p) => p.platformKey === 'instagram');
  assert.deepEqual(ig.points, [
    { date: '2025-01-01', value: 12000, approx: true, imported: true },
    { date: '2025-01-02', value: 12100, approx: true, imported: true },
    { date: '2025-01-03', value: 12200, approx: true, imported: true },
    { date: '2025-01-09', value: 12900, approx: true, imported: true },
    { date: '2025-01-12', value: 12345 },
    { date: '2025-01-13', value: 12399 },
  ]);
  // An exact imported figure is imported but not ≈.
  const db2 = fresh();
  importFile(db2, ['Date,Followers', '2025-01-01,12345']);
  const hub2 = loadTrendsHub('a1', { rangeDays: 'all', group: 'day' }).metrics.followers.perPlatform.find((p) => p.platformKey === 'instagram');
  assert.deepEqual(hub2.points, [{ date: '2025-01-01', value: 12345, imported: true }]);
});

test('C4 a stray quote in the header of a serial-date CSV refuses, naming its line', () => {
  assert.throws(() => P.readTable(Buffer.from('Date,"Followers\n45658,1000\n45659",1010\n45660,1020\n'), { name: 'x.csv' }),
    (e) => e.code === 'malformed-quote' && e.line === 1 && /line 1/.test(e.message));
  const db = fresh();
  assert.throws(() => H.previewHistory({ buffer: Buffer.from('Date,"Followers\n45658,1000\n45659",1010\n45660,1020\n'), name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping: MAP }, ctx(db)),
    (e) => e.code === 'malformed-quote');
  // A wrapped heading with a number in it is still a heading.
  const ok = P.readTable(Buffer.from('Date,"Followers\n(2025, IG)"\n45660,1020\n'), { name: 'x.csv' });
  assert.deepEqual(ok.rows, [['45660', '1020']]);
});

test('C5 a real multi-line note whose first line ends ", <date>" still imports', () => {
  const db = fresh();
  const mapping = { Notes: 'note', Date: 'date', Followers: 'followers' };
  const buf = Buffer.from('Notes,Date,Followers\n"Paris, 2025-01-01\nencore",2025-01-01,1000\n,2025-01-02,1010\n');
  const prev = H.previewHistory({ buffer: buf, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping }, ctx(db));
  assert.deepEqual([prev.counts.added, prev.counts.notes], [2, 1]);
  // The swallowed-row case on the first line, ';' file, still refuses (M1 kept).
  const semi = Buffer.from('Notes;Date;Followers\n"oops;01.01.2025;1000\nlater";02.01.2025;1010\n;13.01.2025;1020\n');
  assert.throws(() => H.previewHistory({ buffer: semi, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping, options: { decimal: '.' } }, ctx(db)),
    (e) => e.code === 'malformed-quote' && e.line === 2);
  // A serial-date file, note before the date: refuses too.
  const ser = Buffer.from('Notes,Date,Followers\n"oops,45658,1000\nlater",45659,1010\n,45660,1020\n');
  assert.throws(() => H.previewHistory({ buffer: ser, name: 'x.csv', accountId: 'a1', platformKey: 'instagram', mapping }, ctx(db)),
    (e) => e.code === 'malformed-quote' && e.line === 2);
});

// ── FU-IMPORT rev 2: the critic's round-2 repros, kept ──────────────────────
function addSpotify(db) {
  db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?,?,?,?,?)').run('a1', 'spotify', 'spotify', NOW, NOW);
}
function captureListeners(db, day, ml) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, monthly_listeners, payload_json)
              VALUES ('a1', 'spotify', 'spotify', ?, ?, ?, '{}')`).run(day, `${day}T15:00:00.000Z`, ml);
}

test('H1 monthly listeners: trends, Explore, the trends adapter and the hub never baseline a capture on an imported day', async () => {
  const db = fresh();
  addSpotify(db);
  H.commitHistory({ buffer: Buffer.from(['Date,Monthly listeners', ...days('2025-06-01', 100, (d, i) => `${d},${50000 + i * 100}`)].join('\n')),
    name: 's.csv', accountId: 'a1', platformKey: 'spotify', mapping: { Date: 'date', 'Monthly listeners': 'monthly_listeners' } }, ctx(db));
  captureListeners(db, '2025-10-01', 90000);
  captureListeners(db, '2025-10-02', 90100);
  const trends = loadTrends('a1', { rangeDays: 'all' });
  const pts = trends.platforms.find((p) => p.platformKey === 'spotify').listenerSeries.points;
  // A file's reading is tagged; a captured gauge carries no source key at all.
  assert.deepEqual([...new Set(pts.map((p) => p.source))], ['imported', undefined]);
  assert.deepEqual(pts.slice(-2), [{ date: '2025-10-01', value: 90000 }, { date: '2025-10-02', value: 90100 }]);
  const ch90 = audienceChange(pts, { measure: 'monthly_listeners', windowDays: 90, baseline: 'at-or-before' });
  assert.deepEqual([ch90.ok, ch90.reason], [false, 'source-changed'], 'before: +36,800 from an imported Jul 4');
  const ac = await import(RENDERER_AC);
  const span = ac.sameSourceSpan(pts);
  assert.deepEqual([span.pts.length, span.changed], [2, true]);
  // The dashboard already refused; trends now agrees with it.
  const card = loadDashboard('a1').platformCards.find((c) => c.platform === 'spotify');
  assert.deepEqual([card.change7d.ok, card.change7d.reason], [false, 'source-changed']);
  // Hub: the imported listener days carry imported: true, captured ones do not.
  const hub = loadTrendsHub('a1', { rangeDays: 'all', group: 'day' });
  const hubPts = hub.metrics.monthlyListeners.perPlatform.find((p) => p.platformKey === 'spotify').points;
  assert.deepEqual(hubPts.slice(-3), [{ date: '2025-09-08', value: 59900, imported: true },
    { date: '2025-10-01', value: 90000 }, { date: '2025-10-02', value: 90100 }]);
  // Renderer adapters over the real payload.
  globalThis.window = globalThis.window || {};
  globalThis.window.api = { data: { history: async () => trends } };
  const { loadTrendsVM } = await import(path.join(__dirname, '../renderer/social/adapters/trends-adapter.js'));
  const vm = await loadTrendsVM('a1-h1', { rangeDays: 'all' });
  const ml = vm.platforms.find((p) => p.platformKey === 'spotify').audience.monthlyListeners;
  // Same-source baseline: the change runs from the first CAPTURED reading, never from
  // the file's Jun 1 50,000 (before: +40,100 across the whole range).
  assert.deepEqual([ml.ok, ml.from && ml.from.date, ml.change], [true, '2025-10-01', 100]);
  const { loadExploreAudienceVM } = await import(path.join(__dirname, '../renderer/social/adapters/explore-audience-adapter.js'));
  const evm = await loadExploreAudienceVM('a1');
  const row = evm.accounts.find((a) => a.platformKey === 'spotify' && a.kind === 'listeners');
  assert.equal(row.delta90.change, null);
  assert.equal(row.delta90.sourceChanged, true);
  // The window tile measures from the first captured reading and says the source changed.
  assert.deepEqual([row.windowChange.change, row.windowChange.fromDate, row.windowChange.sourceChanged], [100, '2025-10-01', true]);
  delete globalThis.window.api;
});

test('M1 trends-hub: captured days outrank imported ones across exact, unknown and rounded tiers', () => {
  const db = fresh();
  importFile(db, ['Date,Followers', '2025-01-01,12000', '2025-01-02,12.1K', '2025-01-03,12200']);
  capture(db, '2025-01-04', 12250, 'unknown');
  capture(db, '2025-01-05', 12260, 'unknown');
  capture(db, '2025-01-06', 12345, 'exact');
  capture(db, '2025-01-07', 12399, 'rounded');
  capture(db, '2025-01-08', 12410, 'exact');
  const hub = loadTrendsHub('a1', { rangeDays: 'all', group: 'day' });
  const ig = hub.metrics.followers.perPlatform.find((p) => p.platformKey === 'instagram');
  // Before: Jan 1-3 (the file) kept while the captured Jan 4 and 5 were dropped, so the
  // file's 12,200 was forward-filled over two captured readings. Now every captured day
  // before the first exact one stays; from Jan 6 on, the best-tier rule is unchanged
  // (the rounded Jan 7 between two exact readings is still dropped).
  assert.deepEqual(ig.points, [
    { date: '2025-01-01', value: 12000, imported: true },
    { date: '2025-01-02', value: 12100, approx: true, imported: true },
    { date: '2025-01-03', value: 12200, imported: true },
    { date: '2025-01-04', value: 12250 },
    { date: '2025-01-05', value: 12260 },
    { date: '2025-01-06', value: 12345 },
    { date: '2025-01-08', value: 12410 },
  ]);
  // Without imported days the rule is byte-identical to before: the lower tiers drop.
  const db2 = fresh();
  capture(db2, '2025-01-04', 12250, 'unknown');
  capture(db2, '2025-01-06', 12345, 'exact');
  capture(db2, '2025-01-07', 12399, 'rounded');
  capture(db2, '2025-01-08', 12410, 'exact');
  const ig2 = loadTrendsHub('a1', { rangeDays: 'all', group: 'day' }).metrics.followers.perPlatform.find((p) => p.platformKey === 'instagram');
  assert.deepEqual(ig2.points.map((p) => p.date), ['2025-01-06', '2025-01-08']);
});

test('M2 a stray quote in a trailing Notes header of a serial-date CSV refuses, naming its line', () => {
  const read = (s) => () => P.readTable(Buffer.from(s), { name: 'x.csv' });
  const refused = (e) => e.code === 'malformed-quote' && e.line === 1;
  assert.throws(read('Date,Followers,"Notes\n45658,1000,great show\n45659,1010,ok"\n45660,1020,x\n'), refused);
  assert.throws(read('Date,"Followers,Notes\n45658,1000,gig\n45659",1010,x\n45660,1020,y\n'), refused);
  assert.throws(read('Date,Followers,"Notes\n2025-01-01,1000,great show\n2025-01-02,1010,ok"\n2025-01-03,1020,x\n'), refused);
  assert.throws(read('Date,"Followers\n13/01/2025,1000\n14/01/2025",1010\n15/01/2025,1020\n'), refused);
  // L2: the same stray quote in a tab or ';' header used to read as one column.
  assert.throws(read('Date\t"Followers\n2025-01-01\t1000\n2025-01-02"\t1010\n2025-01-03\t1020\n'), refused);
  assert.throws(read('Date;"Followers\n01.01.2025;1000\n02.01.2025";1010\n03.01.2025;1020\n'), refused);
  // Wrapped headings still read, with or without a number.
  assert.deepEqual(P.readTable(Buffer.from('Date,Followers,"Notes\n(45658, IG)"\n45660,1020,x\n'), { name: 'x.csv' }).rows, [['45660', '1020', 'x']]);
  assert.deepEqual(P.readTable(Buffer.from('Date,Followers,"Notes\n(per show)"\n45660,1020,x\n'), { name: 'x.csv' }).rows, [['45660', '1020', 'x']]);
  // A one-column file with no quote problem still reads as one column.
  assert.deepEqual(P.readTable(Buffer.from('Followers\n1000\n1010\n'), { name: 'x.csv' }).headers, ['Followers']);
});

test('L1 legacy workbook-backfill rows are the imported family: never freshness, never a capture\'s baseline, kept on the hub', () => {
  const db = fresh();
  for (const d of ['2026-05-18', '2026-05-25']) {
    db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
                VALUES ('a1', 'instagram', 'instagram', ?, ?, 900, '{"source":"workbook-backfill"}')`).run(d, `${d}T12:00:00.000Z`);
  }
  // Backfill only (the Amazon / Pandora shape on the live profile).
  assert.equal(loadDashboard('a1').platformCards[0].scrapedAt, null);
  assert.equal(igConn(db).lastCollected, null);
  capture(db, '2026-06-01', 1000);
  capture(db, '2026-09-25', 1500);
  const pts = loadTrends('a1', { rangeDays: 'all' }).platforms[0].followerSeries.points;
  assert.deepEqual(pts.map((p) => p.source), ['imported', 'imported', null, null]);
  assert.equal(igConn(db).lastCollected.day, '2026-09-25');
  const hub = loadTrendsHub('a1', { rangeDays: 'all', group: 'day' }).metrics.followers.perPlatform[0];
  assert.deepEqual(hub.points.map((p) => [p.date, !!p.imported]), [['2026-05-18', true], ['2026-05-25', true], ['2026-06-01', false], ['2026-09-25', false]]);
});

// FU-IMPORT round 2 (import2): the two clocks that still moved on a file, and the two
// surfaces that still printed a K/M import as an exact number.
test('C1 imported rows never move the report capture clock or the notify-lane findings clock', () => {
  const { loadCaptureClock } = require('../electron/v2/report/capture-clock');
  const { readLaneContext } = require('../electron/v2/findings/notify-lane');
  const db = fresh();
  assert.equal(importFile(db, FILE).added, 8);
  // A file alone is not a capture: no clock at all, no "Instagram through Jan 8".
  assert.deepEqual(loadCaptureClock('a1', { today: '2026-10-01' }), { asOf: null, sources: [] });
  assert.equal(readLaneContext(db, 'a1').clock, null);
  // A second account whose file runs later than the first one's captures.
  db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?,?,?,?,?)').run('a1', 'facebook', 'facebook', NOW, NOW);
  assert.equal(H.commitHistory({ buffer: Buffer.from(['Date,Followers', '2025-03-01,500', '2025-03-02,510'].join('\n')), name: 'f.csv',
    accountId: 'a1', platformKey: 'facebook', mapping: MAP }, ctx(db)).added, 2);
  capture(db, '2025-01-10', 13000);
  const clock = loadCaptureClock('a1', { today: '2026-10-01' });
  assert.equal(clock.asOf, '2025-01-10');
  assert.deepEqual(clock.sources.map((s) => [s.platformKey, s.through]), [['instagram', '2025-01-10']]);
  assert.equal(readLaneContext(db, 'a1').clock, '2025-01-10');
});

// Jan 1-8 2025 imported, ending on a K figure (12.7K -> 12700, rounded).
const FILE_K = FILE.slice(0, -1).concat(['2025-01-08,12.7K']);

const adapter = (name) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', name));

test('C2 personas: a rounded K/M import reads approx on the platform and the persona total; an exact one does not', async () => {
  const { loadPersonas } = require('../electron/v2/read-models/personas-read-model');
  const persona = (db) => {
    db.prepare("INSERT INTO personas (id, account_id, name, is_primary, created_at, updated_at) VALUES ('p1', 'a1', 'Main', 1, ?, ?)").run(NOW, NOW);
    db.prepare("UPDATE account_platforms SET persona_id = 'p1' WHERE account_id = 'a1'").run();
  };
  let db = fresh();
  persona(db);
  importFile(db, FILE_K);
  let p = loadPersonas('a1').personas[0];
  assert.equal(p.platforms[0].followers, 12700);
  assert.equal(p.platforms[0].approx, true);
  assert.equal(p.approx, true);
  // The view's figure, through the real adapter: marked ≈, never printed exact.
  const { loadPersonasVM } = await adapter('personas-adapter.js');
  globalThis.window = { api: { v2: { personas: { list: async (id) => loadPersonas(id) } } } };
  try {
    let vm = (await loadPersonasVM('a1')).personas[0];
    assert.equal(vm.platforms[0].followersDisplay, '\u2248\u200912,700');
    assert.equal(vm.followersDisplay, '\u2248\u200912,700');
    db = fresh();
    persona(db);
    importFile(db, FILE);
    p = loadPersonas('a1').personas[0];
    assert.equal(p.platforms[0].followers, 12650);
    assert.equal('approx' in p.platforms[0], false);
    assert.equal('approx' in p, false);
    vm = (await loadPersonasVM('a1')).personas[0];
    assert.equal(vm.platforms[0].followersDisplay, '12,650');
    assert.equal(vm.followersDisplay, '12,650');
  } finally { delete globalThis.window; }
});

test('C3 goals: a rounded K/M import reads approx on the progress figure and the capturable level', async () => {
  const { goalCardVM } = await adapter('goals-adapter.js');
  const { loadGoals } = require('../electron/v2/read-models/goals-read-model');
  const goal = (db) => db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, metric_key, created_at)
                                   VALUES ('a1', 'metric_target', 'Reach 20K', 20000, 'deadline', '2027-01-01', 'instagram', 'followers', ?)`).run(NOW);
  let db = fresh();
  importFile(db, FILE_K);
  goal(db);
  let vm = loadGoals('a1');
  assert.equal(vm.goals[0].matched, 12700);
  assert.equal(vm.goals[0].matchedApprox, true);
  assert.equal(vm.capturable.followers[0].level, 12700);
  assert.equal(vm.capturable.followers[0].approx, true);
  let card = goalCardVM(vm.goals[0]);
  assert.equal(card.matchedDisplay, '\u2248\u200912.7K');
  assert.match(card.countLabel, /^\u2248\u200912\.7K of 20K/);
  db = fresh();
  importFile(db, FILE);
  goal(db);
  vm = loadGoals('a1');
  assert.equal(vm.goals[0].matched, 12650);
  assert.equal('matchedApprox' in vm.goals[0], false);
  assert.equal('approx' in vm.capturable.followers[0], false);
  card = goalCardVM(vm.goals[0]);
  assert.equal(card.matchedDisplay, '12.7K'); // 12,650 compacts to 12.7K, with no ≈: the reading is exact
  assert.match(card.countLabel, /^12\.7K of 20K/);
});

// import2 rev 1: the Today goal + goal-tracker widgets print the read model's current
// figure; a rounded K/M import must read ≈ there too, not only on the edit sheet.
const renderer = (rel) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel));
async function todayGoalWidgets(list) {
  const ws = await renderer('screens/today/workspace.js');
  ws.setWorkspaces([{ id: 'a1', name: 'Delia' }], 'a1');
  await renderer('screens/today/widgets/goal.js');
  await renderer('screens/today/widgets/goal-tracker.js');
  const { getWidget } = await renderer('screens/today/board.js');
  const goal = getWidget('goal');
  const tracker = getWidget('goal-tracker');
  globalThis.window = { api: { v2: { goals: { list } } } };
  const gData = await goal.load({ goal: null }, { accountId: 'a1' });
  const tItem = { iid: 'goal-tracker#imp' + (++n), size: '2x1', cfg: { goal: null } };
  const tData = await tracker.load(tItem.cfg, { iid: tItem.iid, accountId: 'a1' });
  return {
    goal: (size) => goal.render({ goal: null }, { size }, gData),
    goalNote: () => goal.note({ goal: null }),
    tracker: (size) => tracker.render(tItem.cfg, { ...tItem, size }, tData),
    trackerNote: () => tracker.note(tItem.cfg, tItem),
  };
}

test('C4 Today goal + goal-tracker widgets mark a rounded K/M import ≈; an exact import prints plain', async () => {
  const { loadGoals } = require('../electron/v2/read-models/goals-read-model');
  const insertGoal = (db, title, by = '2027-01-01') => db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, metric_key, created_at)
                                   VALUES ('a1', 'metric_target', ?, 20000, 'deadline', ?, 'instagram', 'followers', ?)`).run(title, by, NOW);
  const APX = '≈ ';
  let db = fresh();
  importFile(db, FILE_K);
  insertGoal(db, 'Reach 20K');
  insertGoal(db, 'Second', '2027-06-01');
  try {
    let w = await todayGoalWidgets(async (id) => loadGoals(id));
    assert.match(w.goal('1x1'), new RegExp(APX + '12,700'));
    assert.match(w.goal('2x2'), new RegExp(APX + '12,700 of 20,000'), 'the 2x2 list of other goals');
    assert.match(w.goalNote(), new RegExp('Current is ' + APX + '12,700 followers'));
    assert.match(w.goalNote(), /imported from a file, not captured, and the file rounded it/);
    assert.match(w.tracker('2x1'), new RegExp('<div class="gv">' + APX + '12,700<span class="gvt"> of 20,000'));
    assert.match(w.trackerNote(), new RegExp('Current is ' + APX + '12,700 followers on Instagram at the 2025-01-08 file reading'));
    db = fresh();
    importFile(db, FILE);
    insertGoal(db, 'Reach 20K');
    w = await todayGoalWidgets(async (id) => loadGoals(id));
    assert.doesNotMatch(w.goal('1x1'), /≈/);
    assert.match(w.goal('1x1'), /12,650/);
    assert.match(w.tracker('2x1'), /<div class="gv">12,650<span class="gvt">/);
    assert.match(w.trackerNote(), /Current is 12,650 followers on Instagram at the 2025-01-08 file reading/);
    assert.doesNotMatch(w.trackerNote(), /≈/);
  } finally { delete globalThis.window; }
});

test('C5 goal pace is measured from captures only: imported points are flagged and left out of the actual pace', async () => {
  const { computeGoalProgress } = require('../electron/v2/read-models/goals-read-model');
  const db = fresh();
  // Imported Sep 20-22 (rounded K), then captured Sep 24, 28, 30.
  assert.equal(importFile(db, ['Date,Followers', '2026-09-20,1.2K', '2026-09-21,1.3K', '2026-09-22,1.4K']).added, 3);
  capture(db, '2026-09-24', 1500);
  capture(db, '2026-09-28', 1540);
  capture(db, '2026-09-30', 1600);
  const goal = { id: 7, accountId: 'a1', type: 'metric_target', title: 'Reach 5K', target: 5000, platform: 'instagram',
    metricKey: 'followers', windowUnit: 'month', windowAnchor: null, createdAt: NOW, baselineValue: null, status: 'active' };
  const r = computeGoalProgress(db, goal, { today: '2026-10-01' });
  assert.equal(r.matched, 1600);
  assert.equal('matchedApprox' in r, false);
  assert.equal('matchedImported' in r, false);
  assert.deepEqual(r.contributingItems.map((p) => [p.date, !!p.imported, !!p.approx]), [
    ['2026-09-20', true, true], ['2026-09-21', true, true], ['2026-09-22', true, true],
    ['2026-09-24', false, false], ['2026-09-28', false, false], ['2026-09-30', false, false]]);
  try {
    const w = await todayGoalWidgets(async () => ({ goals: [r], capturable: {} }));
    const note = w.trackerNote();
    // 6 days of captures (Sep 24 → Sep 30, +100), never the imported Sep 20 (+400 over 10 days).
    assert.match(note, /Actual pace is measured over 6 days of this goal’s own captures, 2026-09-24 → 2026-09-30, \+100/);
    assert.match(note, /3 readings imported from a file are left out of the pace: a file reading is not a capture\./);
    assert.match(w.tracker('2x1'), /<div class="gpk">actual<\/div><div class="gpv"><span class="nd">117\/wk/);
  } finally { delete globalThis.window; }
});

// import2 rev 2 (critic M1): the weekly brief's "Goals off pace" line prints the same
// goal figure as the Today goal widget, so a rounded K/M import reads ≈ there too.
test('C6 weekly brief goals-off-pace marks a rounded K/M import ≈; an exact import prints plain', (t) => {
  // loadGoals reads "today" from the clock; pin it to NOW so the Sep 30 reading
  // is 1 day old (the staleness gate turns >14-day-old data into no_data, which
  // made this a time-bomb from 2026-10-15 on).
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });
  const { loadGoals } = require('../electron/v2/read-models/goals-read-model');
  const goal = (db) => db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, metric_key, baseline_value, created_at)
                                   VALUES ('a1', 'metric_target', 'Reach 20K', 20000, 'deadline', '2026-10-05', 'instagram', 'followers', 12000, '2026-09-01T12:00:00.000Z')`).run();
  let db = fresh();
  assert.equal(importFile(db, ['Date,Followers', '2026-09-26,12.3K', '2026-09-28,12.5K', '2026-09-30,12.7K']).added, 3);
  goal(db);
  const g = loadGoals('a1').goals[0];
  assert.equal(g.matched, 12700);
  assert.equal(g.matchedApprox, true);
  assert.equal(g.status, 'behind');
  let off = loadWeeklyBrief(db, { accountId: 'a1', now: NOW }).needsYou.goalsOffPace;
  assert.equal(off.length, 1);
  assert.match(off[0].text, /^Reach 20K: \u2248\u200912,700 of 20,000 \(.+\), behind pace$/);
  db = fresh();
  assert.equal(importFile(db, ['Date,Followers', '2026-09-26,12300', '2026-09-28,12500', '2026-09-30,12700']).added, 3);
  goal(db);
  off = loadWeeklyBrief(db, { accountId: 'a1', now: NOW }).needsYou.goalsOffPace;
  assert.equal(off.length, 1);
  assert.match(off[0].text, /^Reach 20K: 12,700 of 20,000 \(.+\), behind pace$/);
});

// import2 rev 2 (critic L2): a corrected cell on an imported day is the owner's typed
// figure: exact, and never labelled a file reading.
test('C7 goals: a corrected cell over a rounded import is exact and not "imported"', () => {
  const { loadGoals } = require('../electron/v2/read-models/goals-read-model');
  const db = fresh();
  importFile(db, FILE_K);
  db.prepare(`INSERT INTO goals (account_id, type, title, target, window_unit, window_anchor, platform, metric_key, created_at)
              VALUES ('a1', 'metric_target', 'Reach 20K', 20000, 'deadline', '2027-01-01', 'instagram', 'followers', ?)`).run(NOW);
  let g = loadGoals('a1').goals[0];
  assert.equal(g.matchedApprox, true);
  assert.equal(g.matchedImported, true);
  db.prepare(`INSERT INTO corrections (id, kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, actor, reason, created_at)
              VALUES (NULL, 'value', 'a1', 'instagram', 'followers', '2025-01-08', 12700, 12711, 'owner', 'x', ?)`).run(NOW);
  g = loadGoals('a1').goals[0];
  assert.equal(g.matched, 12711);
  assert.equal('matchedApprox' in g, false);
  assert.equal('matchedImported' in g, false);
});
