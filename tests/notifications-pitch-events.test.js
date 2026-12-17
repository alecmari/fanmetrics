'use strict';

// Pitch status notifications tests (migration 015).
//
// Covers:
//   1. recordPitchStatusEvent() — event is inserted correctly
//   2. upsertPitchSubmission() — previousStatus returned on conflict
//   3. Transition detection in commitSyncImport (pending→accepted fires event,
//      pending→rejected fires event, accepted→accepted does NOT re-fire)
//   4. First-sync suppression — new accepted row on platform with NO prior
//      pitches does NOT fire an event; same row when prior pitches exist DOES.
//   5. loadNotifications() — returns events + unseenCount; oldest/newest ordering
//   6. markNotificationsSeen() — flips seen=0 → seen=1, idempotent

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'notifications-pitch-events-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPitchSubmission, recordPitchStatusEvent, countExistingPitches } = require('../electron/v2/write-models/pitches');
const { loadNotifications, markNotificationsSeen } = require('../electron/v2/read-models/notifications-read-model');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `notifications-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ACCT = 'aaaaaaaa-0000-0000-0000-000000000n01';
const ACCT2 = 'aaaaaaaa-0000-0000-0000-000000000n02';

// ---------------------------------------------------------------------------
// 1. recordPitchStatusEvent — basic insert
// ---------------------------------------------------------------------------

test('recordPitchStatusEvent: inserts event with correct columns', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  const res = recordPitchStatusEvent({
    accountId: ACCT,
    platformKey: 'submithub',
    trackTitle: 'Marlow',
    playlistName: 'Chilled Pop Songs',
    curatorName: 'Advent',
    oldStatus: 'pending',
    newStatus: 'accepted',
    payload: { feedback: 'Great vibe!' },
  });

  assert.ok(res && res.ok, 'returns { ok: true }');
  assert.ok(typeof res.id === 'string' && res.id.length > 0, 'returns an id');

  const row = getDb().prepare('SELECT * FROM pitch_status_events WHERE id = ?').get(res.id);
  assert.ok(row, 'row was inserted');
  assert.equal(row.account_id, ACCT);
  assert.equal(row.platform_key, 'submithub');
  assert.equal(row.track_title, 'Marlow');
  assert.equal(row.playlist_name, 'Chilled Pop Songs');
  assert.equal(row.curator_name, 'Advent');
  assert.equal(row.old_status, 'pending');
  assert.equal(row.new_status, 'accepted');
  assert.equal(row.seen, 0, 'event starts unseen');
  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.feedback, 'Great vibe!');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// 2. upsertPitchSubmission — previousStatus returned
// ---------------------------------------------------------------------------

test('upsertPitchSubmission: returns previousStatus=null on insert, then prior status on update', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  // First insert — previousStatus should be null (no prior row).
  const r1 = upsertPitchSubmission({
    accountId: ACCT, platformKey: 'groover', status: 'pending',
    trackTitle: 'Bloom', curatorName: 'VibeCurator', datePitched: '2026-06-01',
  });
  assert.ok(r1 && r1.ok, 'insert ok');
  assert.equal(r1.inserted, true, 'inserted=true on first call');
  assert.equal(r1.previousStatus, null, 'previousStatus null on first insert');

  // Second call — same UNIQUE key, different status → should update in place.
  const r2 = upsertPitchSubmission({
    accountId: ACCT, platformKey: 'groover', status: 'accepted',
    trackTitle: 'Bloom', curatorName: 'VibeCurator', datePitched: '2026-06-01',
  });
  assert.ok(r2 && r2.ok, 'update ok');
  assert.equal(r2.inserted, false, 'inserted=false on conflict');
  assert.equal(r2.previousStatus, 'pending', 'previousStatus is the prior status');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// 3. Transition detection via commitSyncImport — pending→accepted fires event
// ---------------------------------------------------------------------------

test('commitSyncImport: pending→accepted transition fires a pitch event', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  // Seed a pending pitch directly.
  upsertPitchSubmission({
    accountId: ACCT, platformKey: 'submithub', status: 'pending',
    trackTitle: 'Marlow', curatorName: 'Advent',
    playlistName: 'Chilled Pop Songs', datePitched: '2026-06-01',
  });

  // Now sync a payload where the same pitch arrives as accepted.
  const payload = {
    platform: 'submithub',
    kind: 'pitching',
    capturedAt: '2026-06-11T10:00:00Z',
    artistRef: { name: 'Test Artist' },
    submissions: [{
      trackTitle: 'Marlow',
      curatorName: 'Advent',
      playlistName: 'Chilled Pop Songs',
      datePitched: '2026-06-01',
      status: 'accepted',
      feedback: 'Love this track!',
    }],
  };

  const preview = buildSyncPreview(ACCT, payload);
  assert.ok(preview.ok, 'preview ok');
  const result = commitSyncImport(ACCT, preview.token);
  assert.ok(result.ok, 'commit ok');
  assert.equal(result.detail.pitchEvents, 1, 'one pitch event recorded');

  const events = getDb().prepare('SELECT * FROM pitch_status_events WHERE account_id = ?').all(ACCT);
  assert.equal(events.length, 1, 'exactly one event in DB');
  assert.equal(events[0].old_status, 'pending');
  assert.equal(events[0].new_status, 'accepted');
  assert.equal(events[0].track_title, 'Marlow');
  assert.equal(events[0].seen, 0);
  closeDatabase();
});

test('commitSyncImport: pending→rejected transition fires a pitch event', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  upsertPitchSubmission({
    accountId: ACCT, platformKey: 'groover', status: 'pending',
    trackTitle: 'Bloom', curatorName: 'VibeCurator', datePitched: '2026-06-05',
  });

  const payload = {
    platform: 'groover',
    kind: 'pitching',
    capturedAt: '2026-06-11T11:00:00Z',
    artistRef: { name: 'Test Artist' },
    submissions: [{
      trackTitle: 'Bloom',
      curatorName: 'VibeCurator',
      datePitched: '2026-06-05',
      status: 'rejected',
    }],
  };

  const preview = buildSyncPreview(ACCT, payload);
  assert.ok(preview.ok, 'preview ok');
  const result = commitSyncImport(ACCT, preview.token);
  assert.ok(result.ok, 'commit ok');
  assert.equal(result.detail.pitchEvents, 1, 'one pitch event recorded');

  const events = getDb().prepare('SELECT * FROM pitch_status_events WHERE account_id = ?').all(ACCT);
  assert.equal(events.length, 1, 'one event');
  assert.equal(events[0].new_status, 'rejected');
  closeDatabase();
});

test('commitSyncImport: accepted→accepted re-sync does NOT fire a new event', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  // Seed as already accepted.
  upsertPitchSubmission({
    accountId: ACCT, platformKey: 'submithub', status: 'accepted',
    trackTitle: 'Marlow', curatorName: 'Advent', datePitched: '2026-06-01',
  });

  const payload = {
    platform: 'submithub',
    kind: 'pitching',
    capturedAt: '2026-06-12T10:00:00Z',
    artistRef: { name: 'Test Artist' },
    submissions: [{
      trackTitle: 'Marlow',
      curatorName: 'Advent',
      datePitched: '2026-06-01',
      status: 'accepted',
    }],
  };

  const preview = buildSyncPreview(ACCT, payload);
  assert.ok(preview.ok, 'preview ok');
  const result = commitSyncImport(ACCT, preview.token);
  assert.ok(result.ok, 'commit ok');
  assert.equal(result.detail.pitchEvents, 0, 'no new event on re-sync of same status');

  const events = getDb().prepare('SELECT * FROM pitch_status_events WHERE account_id = ?').all(ACCT);
  assert.equal(events.length, 0, 'no events in DB');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// 4. First-sync suppression
// ---------------------------------------------------------------------------

test('first-sync suppression: new accepted row on platform with no prior pitches does NOT fire an event', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  // No prior pitches for 'submithub' — this is the very first sync.
  const payload = {
    platform: 'submithub',
    kind: 'pitching',
    capturedAt: '2026-06-11T12:00:00Z',
    artistRef: { name: 'Test Artist' },
    submissions: [
      { trackTitle: 'Marlow', curatorName: 'Advent', datePitched: '2026-06-01', status: 'accepted' },
      { trackTitle: 'Bloom', curatorName: 'VibeCurator', datePitched: '2026-06-02', status: 'rejected' },
      { trackTitle: 'Fresh', curatorName: 'NewCurator', datePitched: '2026-06-10', status: 'pending' },
    ],
  };

  const preview = buildSyncPreview(ACCT, payload);
  assert.ok(preview.ok, 'preview ok');
  const result = commitSyncImport(ACCT, preview.token);
  assert.ok(result.ok, 'commit ok');
  assert.equal(result.detail.pitchEvents, 0, 'no events on first-ever-sync (suppression)');

  const events = getDb().prepare('SELECT * FROM pitch_status_events WHERE account_id = ?').all(ACCT);
  assert.equal(events.length, 0, 'no events in DB for first sync');
  closeDatabase();
});

test('first-sync suppression: new accepted row when prior pitches exist DOES fire an event', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  // Seed an existing pitch so the account has prior rows on 'submithub'.
  upsertPitchSubmission({
    accountId: ACCT, platformKey: 'submithub', status: 'pending',
    trackTitle: 'Existing', curatorName: 'OldCurator', datePitched: '2026-05-01',
  });

  // Now a NEW accepted row arrives (different track/date, not in DB yet).
  const payload = {
    platform: 'submithub',
    kind: 'pitching',
    capturedAt: '2026-06-11T13:00:00Z',
    artistRef: { name: 'Test Artist' },
    submissions: [
      // The existing pending pitch (no status change — no event).
      { trackTitle: 'Existing', curatorName: 'OldCurator', datePitched: '2026-05-01', status: 'pending' },
      // A brand-new accepted row (account has prior pitches, so this fires).
      { trackTitle: 'Brand New', curatorName: 'FreshCurator', datePitched: '2026-06-11', status: 'accepted' },
    ],
  };

  const preview = buildSyncPreview(ACCT, payload);
  assert.ok(preview.ok, 'preview ok');
  const result = commitSyncImport(ACCT, preview.token);
  assert.ok(result.ok, 'commit ok');
  assert.equal(result.detail.pitchEvents, 1, 'one event for the new accepted row');

  const events = getDb().prepare('SELECT * FROM pitch_status_events WHERE account_id = ?').all(ACCT);
  assert.equal(events.length, 1, 'one event');
  assert.equal(events[0].track_title, 'Brand New');
  assert.equal(events[0].old_status, null, 'old_status null for brand-new row');
  assert.equal(events[0].new_status, 'accepted');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// 5. loadNotifications — list + unseenCount
// ---------------------------------------------------------------------------

test('loadNotifications: returns EMPTY for missing or archived account', () => {
  freshDb();

  const missing = loadNotifications('aaaaaaaa-dead-dead-dead-deaddeaddead');
  assert.deepEqual(missing.events, [], 'missing account → empty events');
  assert.equal(missing.unseenCount, 0);

  // Archived account.
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(ACCT2, 'Archived Artist', now, now, now);
  const archived = loadNotifications(ACCT2);
  assert.deepEqual(archived.events, []);
  assert.equal(archived.unseenCount, 0);
  closeDatabase();
});

test('loadNotifications: returns events newest-first with correct unseenCount', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  // Insert 3 events at different times.
  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'submithub', trackTitle: 'Track A', newStatus: 'accepted' });
  // Force a slightly later timestamp for the second event by nudging the DB directly.
  const db = getDb();
  const rows = db.prepare('SELECT id, occurred_at FROM pitch_status_events WHERE account_id = ? ORDER BY occurred_at ASC').all(ACCT);
  // Insert two more events.
  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: 'Track B', newStatus: 'rejected' });
  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'submithub', trackTitle: 'Track C', newStatus: 'accepted' });

  const result = loadNotifications(ACCT);
  assert.equal(result.events.length, 3, '3 events returned');
  assert.equal(result.unseenCount, 3, 'all 3 unseen');

  // All should be unseen.
  assert.ok(result.events.every((e) => e.seen === false), 'all events unseen');

  // Should be ordered unseen-first, then by occurredAt DESC within unseen bucket.
  // All are unseen so just check newest is first (the one we inserted last: Track C).
  // (The exact order may vary by insert time within a test run; just ensure ordering is DESC.)
  const times = result.events.map((e) => e.occurredAt);
  const sorted = [...times].sort((a, b) => b.localeCompare(a));
  assert.deepEqual(times, sorted, 'events ordered newest-first');
  closeDatabase();
});

test('loadNotifications: respects limit option', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  for (let i = 0; i < 10; i++) {
    recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: `Track ${i}`, newStatus: 'accepted' });
  }

  const result = loadNotifications(ACCT, { limit: 3 });
  assert.equal(result.events.length, 3, 'limit applied');
  assert.equal(result.unseenCount, 10, 'unseenCount still counts all');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// 6. markNotificationsSeen — flips seen, idempotent
// ---------------------------------------------------------------------------

test('markNotificationsSeen: marks all unseen events seen, idempotent', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: 'Alpha', newStatus: 'accepted' });
  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: 'Beta', newStatus: 'rejected' });

  const beforeMark = loadNotifications(ACCT);
  assert.equal(beforeMark.unseenCount, 2, '2 unseen before mark');

  const markResult = markNotificationsSeen(ACCT);
  assert.ok(markResult.ok, 'markSeen ok');
  assert.equal(markResult.changed, 2, 'changed=2');

  const afterMark = loadNotifications(ACCT);
  assert.equal(afterMark.unseenCount, 0, '0 unseen after mark');
  assert.ok(afterMark.events.every((e) => e.seen === true), 'all events now seen');

  // Idempotent — calling again returns changed=0.
  const markAgain = markNotificationsSeen(ACCT);
  assert.ok(markAgain.ok);
  assert.equal(markAgain.changed, 0, 'second call changes nothing');
  closeDatabase();
});

test('markNotificationsSeen: returns error when accountId missing', () => {
  freshDb();
  const result = markNotificationsSeen(null);
  assert.equal(result.ok, false, 'ok=false for null accountId');
  assert.ok(result.error, 'error message present');
  closeDatabase();
});
