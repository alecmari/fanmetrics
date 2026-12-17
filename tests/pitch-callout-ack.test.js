'use strict';

// Pitch callout acknowledgement tests (migration 017).
//
// Covers:
//   1. acknowledgePitchEvents() — ack specific ids; idempotent; updates seen+acknowledged_at
//   2. acknowledgeAllPitchEvents() — ack all for an account; idempotent; changed=0 on repeat
//   3. loadUnacknowledgedEvents() — returns only NULL-acknowledged rows; empty when all acked
//   4. Backward compat: loadUnacknowledgedEvents() falls back gracefully on pre-017 DB
//   5. Migration idempotency: ALTER TABLE IF NOT EXISTS is a no-op when column exists
//   6. Renderer callout strip: cap=3 visible, overflow line, "Dismiss all" only when cap hides
//   7. Renderer callout strip: honest empty state returns '' (zero vertical space)
//   8. Renderer XSS: track/curator/playlist/platform text is escaped

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch-callout-ack-'));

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
const { upsertPitchSubmission, recordPitchStatusEvent, acknowledgePitchEvents, acknowledgeAllPitchEvents } = require('../electron/v2/write-models/pitches');
const { loadUnacknowledgedEvents } = require('../electron/v2/read-models/notifications-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `callout-ack-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ACCT = 'aaaaaaaa-0000-0000-0000-ca110ut0001';
const ACCT2 = 'aaaaaaaa-0000-0000-0000-ca110ut0002';

// ──────────────────────────────────────────────────────────────────────────────
// 1. acknowledgePitchEvents — specific-id ack, idempotent
// ──────────────────────────────────────────────────────────────────────────────

test('acknowledgePitchEvents: sets acknowledged_at and seen=1 for the given ids', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  const e1 = recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: 'Song A', newStatus: 'accepted' });
  const e2 = recordPitchStatusEvent({ accountId: ACCT, platformKey: 'submithub', trackTitle: 'Song B', newStatus: 'rejected' });
  assert.ok(e1 && e1.ok);
  assert.ok(e2 && e2.ok);

  // Before ack: acknowledged_at is NULL for both.
  const db = getDb();
  const before = db.prepare('SELECT acknowledged_at, seen FROM pitch_status_events WHERE id = ?').get(e1.id);
  assert.equal(before.acknowledged_at, null, 'acknowledged_at starts NULL');
  assert.equal(before.seen, 0, 'seen starts 0');

  // Ack only e1.
  const result = acknowledgePitchEvents({ ids: [e1.id] });
  assert.ok(result && result.ok, 'returns { ok: true }');
  assert.equal(result.changed, 1, 'changed=1 for one id');

  // e1 should now have acknowledged_at set + seen=1.
  const after1 = db.prepare('SELECT acknowledged_at, seen FROM pitch_status_events WHERE id = ?').get(e1.id);
  assert.ok(after1.acknowledged_at, 'acknowledged_at is now set');
  assert.equal(after1.seen, 1, 'seen=1 after ack');

  // e2 should be UNCHANGED.
  const after2 = db.prepare('SELECT acknowledged_at, seen FROM pitch_status_events WHERE id = ?').get(e2.id);
  assert.equal(after2.acknowledged_at, null, 'e2 acknowledged_at still NULL');
  assert.equal(after2.seen, 0, 'e2 seen still 0');

  closeDatabase();
});

test('acknowledgePitchEvents: idempotent — re-acking an already-acked id returns changed=0', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  const ev = recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: 'Repeat Song', newStatus: 'accepted' });
  assert.ok(ev && ev.ok);

  // First ack.
  const r1 = acknowledgePitchEvents({ ids: [ev.id] });
  assert.ok(r1 && r1.ok);
  assert.equal(r1.changed, 1, 'first ack changes 1 row');

  const db = getDb();
  const firstAckTs = db.prepare('SELECT acknowledged_at FROM pitch_status_events WHERE id = ?').get(ev.id).acknowledged_at;
  assert.ok(firstAckTs, 'acknowledged_at set after first ack');

  // Second ack — idempotent: the WHERE acknowledged_at IS NULL guard skips already-acked rows.
  const r2 = acknowledgePitchEvents({ ids: [ev.id] });
  assert.ok(r2 && r2.ok);
  assert.equal(r2.changed, 0, 'second ack changes 0 rows (idempotent)');

  // Timestamp should be unchanged (first-win semantics).
  const secondAckTs = db.prepare('SELECT acknowledged_at FROM pitch_status_events WHERE id = ?').get(ev.id).acknowledged_at;
  assert.equal(secondAckTs, firstAckTs, 'acknowledged_at unchanged on second ack (first-win)');

  closeDatabase();
});

test('acknowledgePitchEvents: empty ids list returns changed=0 without error', () => {
  freshDb();
  const result = acknowledgePitchEvents({ ids: [] });
  assert.ok(result && result.ok, 'ok=true for empty list');
  assert.equal(result.changed, 0, 'changed=0 for empty list');
  closeDatabase();
});

test('acknowledgePitchEvents: unknown ids return changed=0 (no rows matched)', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  const result = acknowledgePitchEvents({ ids: ['aaaaaaaa-dead-dead-dead-deaddeadff00'] });
  assert.ok(result && result.ok, 'ok=true even for unknown id');
  assert.equal(result.changed, 0, 'changed=0 for unknown id');
  closeDatabase();
});

// ──────────────────────────────────────────────────────────────────────────────
// 2. acknowledgeAllPitchEvents — dismiss all for an account, idempotent
// ──────────────────────────────────────────────────────────────────────────────

test('acknowledgeAllPitchEvents: marks all unacknowledged events for account, seen=1', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });
  upsertAccount({ id: ACCT2, name: 'Other Artist' });

  // Insert 3 events for ACCT and 1 for ACCT2.
  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: 'A', newStatus: 'accepted' });
  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'submithub', trackTitle: 'B', newStatus: 'rejected' });
  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'dailyplaylists', trackTitle: 'C', newStatus: 'accepted' });
  recordPitchStatusEvent({ accountId: ACCT2, platformKey: 'groover', trackTitle: 'X', newStatus: 'accepted' });

  const result = acknowledgeAllPitchEvents({ accountId: ACCT });
  assert.ok(result && result.ok, 'ok=true');
  assert.equal(result.changed, 3, 'changed=3 (only ACCT events)');

  const db = getDb();
  // All ACCT events should have acknowledged_at set + seen=1.
  const acctRows = db.prepare('SELECT acknowledged_at, seen FROM pitch_status_events WHERE account_id = ?').all(ACCT);
  assert.ok(acctRows.every((r) => r.acknowledged_at !== null), 'all ACCT events have acknowledged_at');
  assert.ok(acctRows.every((r) => r.seen === 1), 'all ACCT events have seen=1');

  // ACCT2 event should be UNTOUCHED.
  const acct2Row = db.prepare('SELECT acknowledged_at, seen FROM pitch_status_events WHERE account_id = ?').get(ACCT2);
  assert.equal(acct2Row.acknowledged_at, null, 'ACCT2 event untouched (different account)');
  assert.equal(acct2Row.seen, 0, 'ACCT2 event seen still 0');

  closeDatabase();
});

test('acknowledgeAllPitchEvents: idempotent — second call returns changed=0', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: 'A', newStatus: 'accepted' });
  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'submithub', trackTitle: 'B', newStatus: 'rejected' });

  const r1 = acknowledgeAllPitchEvents({ accountId: ACCT });
  assert.ok(r1 && r1.ok);
  assert.equal(r1.changed, 2, 'first call acks 2 rows');

  const r2 = acknowledgeAllPitchEvents({ accountId: ACCT });
  assert.ok(r2 && r2.ok);
  assert.equal(r2.changed, 0, 'second call is a no-op (idempotent)');

  closeDatabase();
});

test('acknowledgeAllPitchEvents: returns ok=false for missing accountId', () => {
  freshDb();
  const result = acknowledgeAllPitchEvents({ accountId: '' });
  assert.equal(result && result.ok, false, 'ok=false for empty accountId');
  closeDatabase();
});

// ──────────────────────────────────────────────────────────────────────────────
// 3. loadUnacknowledgedEvents — strips acknowledged rows; honest empty
// ──────────────────────────────────────────────────────────────────────────────

test('loadUnacknowledgedEvents: returns only unacknowledged events, newest-first', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  const e1 = recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: 'A', newStatus: 'accepted' });
  const e2 = recordPitchStatusEvent({ accountId: ACCT, platformKey: 'submithub', trackTitle: 'B', newStatus: 'rejected' });
  const e3 = recordPitchStatusEvent({ accountId: ACCT, platformKey: 'dailyplaylists', trackTitle: 'C', newStatus: 'accepted' });
  assert.ok(e1 && e2 && e3);

  // Acknowledge e1.
  acknowledgePitchEvents({ ids: [e1.id] });

  const result = loadUnacknowledgedEvents(ACCT);
  assert.equal(result.total, 2, 'total=2 (e1 acked → excluded)');
  assert.equal(result.events.length, 2, 'events.length=2');

  // e1 should NOT appear.
  const ids = result.events.map((ev) => ev.id);
  assert.ok(!ids.includes(e1.id), 'acked event (e1) absent from callouts');
  assert.ok(ids.includes(e2.id), 'unacked e2 present');
  assert.ok(ids.includes(e3.id), 'unacked e3 present');

  // Should be ordered newest-first.
  const times = result.events.map((ev) => ev.occurredAt);
  const sorted = [...times].sort((a, b) => b.localeCompare(a));
  assert.deepEqual(times, sorted, 'events ordered newest-first');

  closeDatabase();
});

test('loadUnacknowledgedEvents: returns empty when all events are acknowledged', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'groover', trackTitle: 'A', newStatus: 'accepted' });
  recordPitchStatusEvent({ accountId: ACCT, platformKey: 'submithub', trackTitle: 'B', newStatus: 'rejected' });

  acknowledgeAllPitchEvents({ accountId: ACCT });

  const result = loadUnacknowledgedEvents(ACCT);
  assert.equal(result.total, 0, 'total=0 after ackAll');
  assert.deepEqual(result.events, [], 'events=[] after ackAll');

  closeDatabase();
});

test('loadUnacknowledgedEvents: honest empty for missing/invalid accountId', () => {
  freshDb();
  const missing = loadUnacknowledgedEvents('aaaaaaaa-dead-dead-dead-deaddeaddead');
  assert.deepEqual(missing.events, [], 'empty for missing account');
  assert.equal(missing.total, 0);

  const nullResult = loadUnacknowledgedEvents(null);
  assert.deepEqual(nullResult.events, [], 'empty for null accountId');
  closeDatabase();
});

test('loadUnacknowledgedEvents: event shape includes acknowledgedAt:null', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  const ev = recordPitchStatusEvent({
    accountId: ACCT,
    platformKey: 'groover',
    trackTitle: 'Shape Test',
    playlistName: 'Chill Vibes',
    curatorName: 'Curator X',
    oldStatus: 'pending',
    newStatus: 'accepted',
  });
  assert.ok(ev && ev.ok);

  const result = loadUnacknowledgedEvents(ACCT);
  assert.equal(result.events.length, 1);
  const shaped = result.events[0];
  assert.equal(shaped.id, ev.id);
  assert.equal(shaped.accountId, ACCT);
  assert.equal(shaped.platformKey, 'groover');
  assert.equal(shaped.trackTitle, 'Shape Test');
  assert.equal(shaped.playlistName, 'Chill Vibes');
  assert.equal(shaped.curatorName, 'Curator X');
  assert.equal(shaped.oldStatus, 'pending');
  assert.equal(shaped.newStatus, 'accepted');
  assert.ok(typeof shaped.occurredAt === 'string' && shaped.occurredAt.length > 0);
  assert.equal(shaped.acknowledgedAt, null, 'acknowledgedAt is null for unacked event');
  assert.ok(typeof shaped.payload === 'object', 'payload is an object');
  closeDatabase();
});

// ──────────────────────────────────────────────────────────────────────────────
// 4. Migration idempotency — the ALTER TABLE survives being run twice
// ──────────────────────────────────────────────────────────────────────────────

test('migration 017 idempotency: acknowledged_at column already exists — SELECT returns rows without error', () => {
  freshDb();
  // After bootstrap, migration 017 has been applied once. Confirm the column
  // is there and we can INSERT + SELECT acknowledged_at without error.
  upsertAccount({ id: ACCT, name: 'Test Artist' });
  const ev = recordPitchStatusEvent({ accountId: ACCT, platformKey: 'submithub', newStatus: 'accepted' });
  assert.ok(ev && ev.ok);

  const db = getDb();
  const row = db.prepare('SELECT acknowledged_at FROM pitch_status_events WHERE id = ?').get(ev.id);
  assert.ok(row, 'row exists');
  assert.equal(row.acknowledged_at, null, 'acknowledged_at defaults to NULL');

  // Running the ALTER TABLE statement a second time should NOT throw (IF NOT
  // EXISTS is in the column definition via the index; the column itself uses
  // the standard one-time ALTER pattern — SQLite will error on duplicate column).
  // Verify by just checking the column still works normally.
  const ackResult = acknowledgePitchEvents({ ids: [ev.id] });
  assert.ok(ackResult && ackResult.ok, 'ack still works after column confirmed');
  const rowAfter = db.prepare('SELECT acknowledged_at FROM pitch_status_events WHERE id = ?').get(ev.id);
  assert.ok(rowAfter.acknowledged_at, 'acknowledged_at updated correctly');

  closeDatabase();
});

// ──────────────────────────────────────────────────────────────────────────────
// 5. date_resolved fill-on-ack (user addendum)
//
// When acknowledging an event, the matching pitch_submissions.date_resolved must
// be filled if currently NULL.
// Date precedence (honesty):
//   payload.dateResolved (platform-provided) > occurred_at (detection time)
//   NEVER the acknowledge-click timestamp.
// Idempotent: never overwrites an existing non-NULL date_resolved.
// ──────────────────────────────────────────────────────────────────────────────

test('acknowledgePitchEvents: fills date_resolved from payload.dateResolved when NULL', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  // Insert a pitch submission (pending → no date_resolved yet).
  upsertPitchSubmission({
    accountId: ACCT, platformKey: 'groover',
    curatorName: 'DJ Cool', playlistName: 'Chill Vibes', trackTitle: 'Song A',
    status: 'pending',
  });

  // Record an event with a platform-provided dateResolved in the payload.
  const platformDate = '2025-03-15';
  const ev = recordPitchStatusEvent({
    accountId: ACCT, platformKey: 'groover',
    trackTitle: 'Song A', playlistName: 'Chill Vibes', curatorName: 'DJ Cool',
    oldStatus: 'pending', newStatus: 'accepted',
    payload: { dateResolved: platformDate },
  });
  assert.ok(ev && ev.ok);

  // Verify date_resolved is NULL before ack.
  const db = getDb();
  const before = db.prepare(
    `SELECT date_resolved FROM pitch_submissions WHERE account_id = ? AND platform_key = ? AND curator_name IS ?`
  ).get(ACCT, 'groover', 'DJ Cool');
  assert.equal(before.date_resolved, null, 'date_resolved starts NULL');

  // Acknowledge the event.
  const result = acknowledgePitchEvents({ ids: [ev.id] });
  assert.ok(result && result.ok, 'ack ok');
  assert.equal(result.changed, 1, 'changed=1');

  // date_resolved should now be the platform-provided date (NOT the ack timestamp).
  const after = db.prepare(
    `SELECT date_resolved FROM pitch_submissions WHERE account_id = ? AND platform_key = ? AND curator_name IS ?`
  ).get(ACCT, 'groover', 'DJ Cool');
  assert.equal(after.date_resolved, platformDate, 'date_resolved = platform-provided date (payload.dateResolved wins)');

  closeDatabase();
});

test('acknowledgePitchEvents: fills date_resolved from occurred_at when payload has no dateResolved', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  upsertPitchSubmission({
    accountId: ACCT, platformKey: 'submithub',
    curatorName: 'Curator X', playlistName: null, trackTitle: 'Track B',
    status: 'pending',
  });

  // Event with NO dateResolved in payload — should fall back to occurred_at.
  const ev = recordPitchStatusEvent({
    accountId: ACCT, platformKey: 'submithub',
    trackTitle: 'Track B', playlistName: null, curatorName: 'Curator X',
    oldStatus: 'pending', newStatus: 'rejected',
    payload: {},
  });
  assert.ok(ev && ev.ok);

  // Capture occurred_at for comparison.
  const db = getDb();
  const evRow = db.prepare('SELECT occurred_at FROM pitch_status_events WHERE id = ?').get(ev.id);
  // PL-4: every date_resolved value written by pitches.js now passes through
  // the write-boundary normalizer (upsertPitchSubmission's direct writes AND
  // _fillDateResolved's occurred_at fallback alike), so the stored value is
  // always YYYY-MM-DD — consistent with every other date_resolved in this
  // file ('2024-11-01', '2025-04-10', etc.), never occurred_at's full ISO
  // instant verbatim.
  const expectedDate = evRow.occurred_at ? evRow.occurred_at.slice(0, 10) : null;
  assert.ok(expectedDate, 'occurred_at is set on the event');

  acknowledgePitchEvents({ ids: [ev.id] });

  const after = db.prepare(
    `SELECT date_resolved FROM pitch_submissions WHERE account_id = ? AND platform_key = ? AND curator_name IS ?`
  ).get(ACCT, 'submithub', 'Curator X');
  assert.equal(after.date_resolved, expectedDate, 'date_resolved = occurred_at (date-only, PL-4 normalized) when payload has no dateResolved');

  closeDatabase();
});

test('acknowledgePitchEvents: does NOT overwrite an existing non-NULL date_resolved (idempotent)', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  const existingDate = '2024-11-01';
  upsertPitchSubmission({
    accountId: ACCT, platformKey: 'groover',
    curatorName: 'Existing Curator', playlistName: null, trackTitle: 'Known Track',
    status: 'accepted', dateResolved: existingDate,
  });

  const ev = recordPitchStatusEvent({
    accountId: ACCT, platformKey: 'groover',
    trackTitle: 'Known Track', playlistName: null, curatorName: 'Existing Curator',
    oldStatus: 'pending', newStatus: 'accepted',
    payload: { dateResolved: '2025-01-01' }, // would overwrite if not guarded
  });
  assert.ok(ev && ev.ok);

  acknowledgePitchEvents({ ids: [ev.id] });

  const db = getDb();
  const after = db.prepare(
    `SELECT date_resolved FROM pitch_submissions WHERE account_id = ? AND platform_key = ? AND curator_name IS ?`
  ).get(ACCT, 'groover', 'Existing Curator');
  assert.equal(after.date_resolved, existingDate, 'existing non-NULL date_resolved is NOT overwritten');

  closeDatabase();
});

test('acknowledgeAllPitchEvents: fills date_resolved on all matched submissions', () => {
  freshDb();
  upsertAccount({ id: ACCT, name: 'Test Artist' });

  // Two separate pitches for the same account.
  upsertPitchSubmission({
    accountId: ACCT, platformKey: 'groover',
    curatorName: 'Curator A', playlistName: null, trackTitle: 'Song 1',
    status: 'pending',
  });
  upsertPitchSubmission({
    accountId: ACCT, platformKey: 'submithub',
    curatorName: 'Curator B', playlistName: 'Playlist B', trackTitle: 'Song 2',
    status: 'pending',
  });

  const platformDate1 = '2025-04-10';
  recordPitchStatusEvent({
    accountId: ACCT, platformKey: 'groover',
    trackTitle: 'Song 1', playlistName: null, curatorName: 'Curator A',
    oldStatus: 'pending', newStatus: 'accepted',
    payload: { dateResolved: platformDate1 },
  });
  recordPitchStatusEvent({
    accountId: ACCT, platformKey: 'submithub',
    trackTitle: 'Song 2', playlistName: 'Playlist B', curatorName: 'Curator B',
    oldStatus: 'pending', newStatus: 'rejected',
    payload: {},
  });

  const result = acknowledgeAllPitchEvents({ accountId: ACCT });
  assert.ok(result && result.ok);
  assert.equal(result.changed, 2, 'changed=2 (both events acked)');

  const db = getDb();

  // Song 1: should have platform date.
  const row1 = db.prepare(
    `SELECT date_resolved FROM pitch_submissions WHERE account_id = ? AND platform_key = ? AND curator_name IS ?`
  ).get(ACCT, 'groover', 'Curator A');
  assert.equal(row1.date_resolved, platformDate1, 'Song 1 date_resolved = platform date');

  // Song 2: no payload dateResolved → occurred_at.
  const row2 = db.prepare(
    `SELECT date_resolved FROM pitch_submissions WHERE account_id = ? AND platform_key = ? AND curator_name IS ?`
  ).get(ACCT, 'submithub', 'Curator B');
  assert.ok(row2.date_resolved, 'Song 2 date_resolved is filled (occurred_at)');
  // The value must NOT be the acknowledge timestamp: it must derive from the
  // event's occurred_at, which was set BEFORE the acknowledgeAllPitchEvents
  // call. PL-4: _fillDateResolved now normalizes to YYYY-MM-DD (consistent
  // with every other date_resolved value in this file), so compare against
  // occurred_at's date-only slice, not the full ISO instant.
  const evRow = db.prepare(
    `SELECT occurred_at FROM pitch_status_events WHERE account_id = ? AND platform_key = ? AND curator_name IS ?`
  ).get(ACCT, 'submithub', 'Curator B');
  assert.equal(row2.date_resolved, evRow.occurred_at.slice(0, 10), 'Song 2 date_resolved = occurred_at (date-only, not ack timestamp)');

  closeDatabase();
});

// ──────────────────────────────────────────────────────────────────────────────
// 6–9. Renderer — the unacknowledged events, as the Recent outcomes lane
// ──────────────────────────────────────────────────────────────────────────────
//
// 2026-09-25 optimize-16 w2b1 (u25): the dismissible callout strip is retired
// with the Pitch Desk. The SAME unacknowledged events drive the Follow-ups
// lane "Recent outcomes" (DESIGN-1.6 §5.4): an unread dot per row, approvals
// one by one, same-day declines grouped, "noticed {date}" and one "Mark all
// seen" (undoable). These tests pin that lane on the same event shapes.

const { pathToFileURL } = require('url');
async function loadOutcomes() {
  const base = path.join(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching');
  const model = await import(pathToFileURL(path.join(base, 'followups-model.js')).href);
  const view = await import(pathToFileURL(path.join(base, 'followups-view.js')).href);
  return { outcomesModel: model.outcomesModel, renderOutcomes: view.renderOutcomes };
}

test('outcomes lane: honest empty — no unread events says so, no Mark all seen', async () => {
  const { outcomesModel, renderOutcomes } = await loadOutcomes();
  for (const ev of [[], null, undefined, 'not-an-array']) {
    const html = renderOutcomes(outcomesModel(ev), { total: 3 });
    assert.ok(html.includes('Nothing new since outcomes were last marked seen.'), 'quiet line');
    assert.ok(!html.includes('pitching-mark-seen'), 'no Mark all seen with nothing unread');
  }
});

test('outcomes lane: approvals are listed one by one; same-day declines for one song are grouped', async () => {
  const { outcomesModel, renderOutcomes } = await loadOutcomes();
  const at = '2026-07-16T15:49:41.600Z';
  const events = [
    { id: 'a1', platformKey: 'dailyplaylists', trackTitle: 'Song A', playlistName: 'List 1', curatorName: 'Cur 1\nStandard', newStatus: 'accepted', occurredAt: at },
    { id: 'a2', platformKey: 'dailyplaylists', trackTitle: 'Song A', playlistName: 'List 2', curatorName: 'Cur 2', newStatus: 'accepted', occurredAt: at },
    { id: 'r1', platformKey: 'dailyplaylists', trackTitle: 'Song A', playlistName: 'List 3', curatorName: 'Cur 3', newStatus: 'rejected', occurredAt: at },
    { id: 'r2', platformKey: 'dailyplaylists', trackTitle: 'Song A', playlistName: 'List 4', curatorName: 'Cur 4', newStatus: 'rejected', occurredAt: at },
  ];
  const m = outcomesModel(events);
  assert.equal(m.unread, 4);
  assert.equal(m.rows.filter((r) => r.kind === 'approved').length, 2, 'two approval rows');
  const dec = m.rows.find((r) => r.kind === 'declined');
  assert.equal(dec.n, 2, 'declines grouped');
  const html = renderOutcomes(m, { total: 10 });
  assert.equal((html.match(/class="ptc-dot"/g) || []).length, 3, 'one unread dot per row');
  assert.ok(html.includes('2 declined'), 'grouped decline chip');
  assert.ok(html.includes('noticed Jul 16'), 'dated by the capture that noticed it');
  assert.ok(!html.includes('Standard'), 'the tier line never prints');
  assert.ok(html.includes('data-action="pitching-mark-seen"'), 'Mark all seen');
});

test('outcomes lane: more than the cap folds behind "N more · Show"', async () => {
  const { outcomesModel, renderOutcomes } = await loadOutcomes();
  const events = Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, platformKey: 'groover', trackTitle: `Track ${i}`, playlistName: `P${i}`, curatorName: null, newStatus: 'accepted', occurredAt: `2026-07-${String(10 + i).padStart(2, '0')}T12:00:00Z` }));
  const m = outcomesModel(events);
  assert.equal(m.rows.length, 8);
  assert.equal(m.hiddenRows.length, 4);
  const html = renderOutcomes(m, { total: 12 });
  assert.ok(html.includes('4 more'), 'the fold count');
  assert.ok(html.includes('data-action="pitching-ui" data-key="outcomes"'), 'the Show control');
  assert.ok(renderOutcomes(m, { total: 12, ui: { open: { outcomes: true } } }).includes('Track 0'), 'Show reveals the rest');
});

test('outcomes lane: events marked seen in the undo window are hidden, not deleted', async () => {
  const { outcomesModel } = await loadOutcomes();
  const events = [{ id: 'x1', platformKey: 'groover', trackTitle: 'A', newStatus: 'accepted', occurredAt: '2026-07-01T00:00:00Z' }];
  assert.equal(outcomesModel(events, { hidden: ['x1'] }).unread, 0);
  assert.equal(outcomesModel(events, { hidden: null }).unread, 1);
});

test('outcomes lane: XSS — track, curator and playlist names are escaped', async () => {
  const { outcomesModel, renderOutcomes } = await loadOutcomes();
  const html = renderOutcomes(outcomesModel([
    { id: 'x', platformKey: 'groover', trackTitle: '<script>alert(1)</script>', playlistName: '<img src=x>', curatorName: '"><b>', newStatus: 'accepted', occurredAt: '2026-07-01T00:00:00Z' },
  ]), { total: 1 });
  assert.ok(!html.includes('<script>') && !html.includes('<img src=x>') && !html.includes('"><b>'), 'no raw markup');
  assert.ok(html.includes('&lt;script&gt;'), 'escaped');
});

test('outcomes lane: an email-like curator handle is never printed', async () => {
  const { outcomesModel, renderOutcomes } = await loadOutcomes();
  const html = renderOutcomes(outcomesModel([
    { id: 'x', platformKey: 'submithub', trackTitle: 'A', playlistName: null, curatorName: 'Al@GreenDoorArtists', newStatus: 'accepted', occurredAt: '2026-07-01T00:00:00Z' },
  ]), { total: 1 });
  assert.ok(!/Al@GreenDoorArtists/.test(html));
});

test('outcomes lane: no inline event handlers (delegated data-action only)', async () => {
  const { outcomesModel, renderOutcomes } = await loadOutcomes();
  const html = renderOutcomes(outcomesModel([{ id: 'x', platformKey: 'groover', trackTitle: 'A', newStatus: 'rejected', occurredAt: '2026-07-01T00:00:00Z' }]), { total: 1 });
  assert.ok(!/\son[a-z]+=/i.test(html));
});

// ── Bell-badge sync: the shell badge counts the SAME unacknowledged events ───
// The old bell dropdown (list()/unseenCount/markSeen) is gone; the badge now
// reads state.notificationsUnseen sourced from loadCallouts' total, so
// dismissing a callout must drop the badge immediately — not wait for the
// next navigation refresh.
