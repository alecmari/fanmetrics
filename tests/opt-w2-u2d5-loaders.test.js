'use strict';

// tests/opt-w2-u2d5-loaders.test.js — optimize-16 w2pre, unit u2d5
// (2026-09-25). Decision D5 read side, hermetic: every loader that reads
// pitch_submissions / pitch_status_events counts one row per real pitch.
// Seeds the Daily Playlists twin shape seen on the clone ("Curator" and
// "Curator\nStandard" for the same pitch, including a pending copy of a
// decided pitch) and checks Pitching, pitch ROI, the report, goals, the
// timeline, notifications and the weekly brief. Stored rows are never changed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u2d5-loaders-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { loadPlaylisting } = require('../electron/v2/read-models/playlisting-read-model');
const { loadPitchRoi } = require('../electron/v2/read-models/pitch-roi-read-model');
const { computeGoalProgress } = require('../electron/v2/read-models/goals-read-model');
const { loadTimeline } = require('../electron/v2/read-models/timeline-read-model');
const { loadNotifications, loadUnacknowledgedEvents } = require('../electron/v2/read-models/notifications-read-model');
const { loadWeeklyBrief } = require('../electron/v2/read-models/weekly-brief-read-model');
const { serializeResultsSpend } = require('../electron/v2/report/sections/pitching');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A = 'aaaaaaaa-0000-0000-0000-0000000u2d51';
const NOW = '2026-09-25T15:00:00Z';

let n = 0;
function seed() {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `u2d5-${n}.sqlite`));
  upsertAccount({ id: A, name: 'Twin Artist' });
  const db = getDb();
  const ins = db.prepare(`INSERT INTO pitch_submissions
    (id, account_id, platform_key, curator_name, playlist_name, track_title, status, date_pitched, date_resolved, credits)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  // Pitch 1: accepted, both copies agree.
  ins.run(1, A, 'dailyplaylists', 'Steve Marks Music', 'Indie Pop', 'Middle of Nowhere', 'accepted', '2026-06-17', '2026-06-20', 0);
  ins.run(101, A, 'dailyplaylists', 'Steve Marks Music\nStandard', 'Indie Pop', 'Middle of Nowhere', 'accepted', '2026-06-17', '2026-06-20', 0);
  // Pitch 2: one copy still pending, the other rejected → rejected.
  ins.run(2, A, 'dailyplaylists', 'Dizzy Boy', 'Daily Dose of Indie Pop', 'Middle of Nowhere', 'pending', '2026-06-17', null, 0);
  ins.run(102, A, 'dailyplaylists', 'Dizzy Boy\nStandard', 'Daily Dose of Indie Pop', 'Middle of Nowhere', 'rejected', '2026-06-17', '2026-06-22', 0);
  // Pitch 3: genuinely pending, twinned.
  ins.run(3, A, 'dailyplaylists', 'Beau Audio', 'Chill', 'September', 'pending', '2026-09-10', null, 0);
  ins.run(103, A, 'dailyplaylists', 'Beau Audio\nStandard', 'Chill', 'September', 'pending', '2026-09-10', null, 0);
  // Pitch 4: a re-pitch of pitch 1 on a later day is a separate pitch.
  ins.run(4, A, 'dailyplaylists', 'Steve Marks Music\nStandard', 'Indie Pop', 'Middle of Nowhere', 'accepted', '2026-07-20', '2026-07-22', 0);
  // Groover rows with no curator and no playlist: no identity, never folded.
  ins.run(5, A, 'groover', null, null, 'Middle of Nowhere', 'accepted', '2026-06-22', '2026-06-23', null);
  ins.run(6, A, 'groover', null, null, 'Middle of Nowhere', 'rejected', '2026-06-22', '2026-06-23', null);
  const ev = db.prepare(`INSERT INTO pitch_status_events
    (id, account_id, platform_key, track_title, playlist_name, curator_name, old_status, new_status, occurred_at, seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  // Pitch 2's decision seen live (pending → rejected), then re-imported by the twin capture.
  ev.run('e2', A, 'dailyplaylists', 'Middle of Nowhere', 'Daily Dose of Indie Pop', 'Dizzy Boy', 'pending', 'rejected', '2026-06-22T16:00:00Z', 0);
  ev.run('e102', A, 'dailyplaylists', 'Middle of Nowhere', 'Daily Dose of Indie Pop', 'Dizzy Boy\nStandard', null, 'rejected', '2026-07-13T15:00:00Z', 0);
  // Pitch 1's acceptance, twice by import.
  ev.run('e1', A, 'dailyplaylists', 'Middle of Nowhere', 'Indie Pop', 'Steve Marks Music', null, 'accepted', '2026-07-13T15:00:00Z', 0);
  ev.run('e101', A, 'dailyplaylists', 'Middle of Nowhere', 'Indie Pop', 'Steve Marks Music\nStandard', null, 'accepted', '2026-07-13T15:00:01Z', 0);
  return db;
}

const summary = (vm, label) => vm.summary.find((s) => s.label === label);

test('Pitching (loadPlaylisting): one row per real pitch, honesty metadata, twinIds for actions', () => {
  seed();
  const vm = loadPlaylisting(A);
  assert.deepEqual(vm.pitchDedupe, { rawRows: 9, uniqueRows: 6, twinsFolded: 3 });
  assert.equal(summary(vm, 'Total pitched').value, 6);
  assert.equal(summary(vm, 'Placements').value, 3, 'pitch 1, its later re-pitch and one Groover row');
  assert.equal(summary(vm, 'Acceptance rate').sub, '3 of 5 resolved');
  const dp = vm.platformBreakdown.find((p) => p.platformKey === 'dailyplaylists');
  assert.deepEqual([dp.captured.total, dp.captured.accepted, dp.captured.rejected, dp.captured.pending], [4, 2, 1, 1]);
  const p2 = vm.submissions.find((s) => s.curatorName && s.curatorName.startsWith('Dizzy Boy'));
  assert.equal(p2.status, 'rejected', 'a decided twin beats its pending copy');
  assert.equal(p2.dateResolved, '2026-06-22');
  assert.deepEqual(p2.twinIds, [2, 102]);
  assert.equal(p2.id, 102, 'id stays a real stored id');
  const groover = vm.submissions.filter((s) => s.platformKey === 'groover');
  assert.equal(groover.length, 2, 'blank-identity rows are never folded');
  // Stored rows untouched.
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM pitch_submissions').get().n, 9);
});

test('pitch ROI: funnel, aging and one curator card per curator (tier line dropped)', () => {
  seed();
  const r = loadPitchRoi(A, { now: NOW });
  assert.deepEqual([r.funnel.submitted, r.funnel.accepted, r.funnel.rejected, r.funnel.pending], [6, 3, 2, 1]);
  assert.deepEqual(r.pitchDedupe, { rawRows: 9, uniqueRows: 6, twinsFolded: 3 });
  assert.equal(r.aging.length, 1);
  const steve = r.curators.filter((c) => /steve marks/i.test(c.name));
  assert.equal(steve.length, 1, 'one card, not "Steve Marks Music" and "Steve Marks Music\\nStandard"');
  assert.equal(steve[0].name, 'Steve Marks Music');
  assert.equal(steve[0].accepted, 2);
});

test('report › Results and spend: counts are deduped and the fold is stated with its numbers', () => {
  seed();
  const out = serializeResultsSpend({ id: 'pitching.results-spend', title: 'Results and spend' }, { accountId: A });
  const text = JSON.stringify(out);
  assert.ok(text.includes('3 duplicate rows from re-captures counted once (9 stored rows, 6 pitches).'), text.slice(0, 400));
});

test('goals: a placement target counts each placement once', () => {
  const db = seed();
  const g = computeGoalProgress(db, {
    id: 1, accountId: A, type: 'placement_target', title: 'Placements', target: 10,
    windowUnit: 'deadline', windowAnchor: '2026-12-31', createdAt: '2026-06-01', platform: 'dailyplaylists', status: 'active',
  }, { today: '2026-09-25' });
  assert.equal(g.matched, 2, 'pitch 1 (two stored rows) + its re-pitch');
  assert.equal(g.contributingItems.length, 2);
});

test('timeline: one submitted and one resolution marker per pitch; the twin event is suppressed', () => {
  seed();
  const t = loadTimeline(A, { startIso: '2026-06-01T00:00:00Z', endIso: '2026-09-30T23:59:59Z' });
  const lane = t.lanes.pitching;
  const kinds = (k) => lane.filter((x) => x.kind === k).length;
  assert.equal(kinds('submitted'), 6, '6 pitches, not 9 rows');
  assert.equal(kinds('accepted'), 3);
  assert.equal(kinds('rejected'), 2, 'pitch 2 once (event suppressed by its submission) + one Groover');
});

test('notifications: one event per decision; seen through any twin; twinIds for acknowledge', () => {
  seed();
  const n1 = loadNotifications(A, { limit: 50 });
  assert.equal(n1.events.length, 2);
  assert.equal(n1.unseenCount, 2);
  const acc = n1.events.find((e) => e.newStatus === 'accepted');
  assert.deepEqual(acc.twinIds.slice().sort(), ['e1', 'e101']);
  getDb().prepare("UPDATE pitch_status_events SET acknowledged_at = '2026-09-01T00:00:00Z', seen = 1 WHERE id = 'e1'").run();
  const u = loadUnacknowledgedEvents(A);
  assert.equal(u.total, 1, 'acknowledging one twin clears the decision');
  assert.equal(loadNotifications(A).unseenCount, 1);
});

test('weekly brief: pitches waiting counts real pitches; a pending twin of a decided pitch is not waiting', () => {
  const db = seed();
  const b = loadWeeklyBrief(db, { accountId: A, now: NOW });
  assert.equal(b.needsYou.pitchesWaiting.total, 1, 'only pitch 3 (2 stored rows) is waiting');
  const r = b.needsYou.results;
  assert.equal(r.unseenCount, 1, 'pitch 2 rejection, once');
  assert.deepEqual(r.unseen[0].twinIds.slice().sort(), ['e102', 'e2']);
});
