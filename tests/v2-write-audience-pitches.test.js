'use strict';

// Audience demographics, geo, and pitch submissions write-model tests.
// Exercises audience.js (upsertAudienceDemographic, upsertAudienceGeo) and
// pitches.js (upsertPitchSubmission) with idempotency / latest-wins semantics.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-audience-pitches-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceDemographic, upsertAudienceGeo } = require('../electron/v2/write-models/audience');
const { upsertPitchSubmission } = require('../electron/v2/write-models/pitches');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('demographic insert: stores one row with correct pct', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  const result = upsertAudienceDemographic({
    accountId: 'acc-1',
    platformKey: 'spotify',
    capturedAt: '2026-05-18',
    dimension: 'gender',
    bucket: 'female',
    pct: 54.2,
    listeners: 1200,
  });
  assert.ok(result && result.ok, 'upsertAudienceDemographic returns { ok: true }');
  const rows = getDb().prepare('SELECT * FROM audience_demographics WHERE account_id=?').all('acc-1');
  assert.equal(rows.length, 1, 'exactly one row inserted');
  assert.equal(rows[0].pct, 54.2, 'pct stored correctly');
});

test('demographic idempotent re-insert: latest pct wins, no duplicate row', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  upsertAudienceDemographic({
    accountId: 'acc-1',
    platformKey: 'spotify',
    capturedAt: '2026-05-18',
    dimension: 'gender',
    bucket: 'female',
    pct: 54.2,
    listeners: 1200,
  });
  upsertAudienceDemographic({
    accountId: 'acc-1',
    platformKey: 'spotify',
    capturedAt: '2026-05-18',
    dimension: 'gender',
    bucket: 'female',
    pct: 60,
    listeners: 1200,
  });
  const rows = getDb().prepare('SELECT * FROM audience_demographics WHERE account_id=?').all('acc-1');
  assert.equal(rows.length, 1, 'still exactly one row after re-insert');
  assert.equal(rows[0].pct, 60, 'latest pct wins on conflict');
});

test('geo insert+idempotent: latest listeners wins, no duplicate row', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  upsertAudienceGeo({
    accountId: 'acc-1',
    platformKey: 'spotify',
    capturedAt: '2026-05-18',
    scope: 'country',
    code: 'US',
    name: 'United States',
    listeners: 5000,
  });
  upsertAudienceGeo({
    accountId: 'acc-1',
    platformKey: 'spotify',
    capturedAt: '2026-05-18',
    scope: 'country',
    code: 'US',
    name: 'United States',
    listeners: 7000,
  });
  const rows = getDb().prepare('SELECT * FROM audience_geo WHERE account_id=?').all('acc-1');
  assert.equal(rows.length, 1, 'exactly one row after idempotent re-insert');
  assert.equal(rows[0].listeners, 7000, 'latest listeners wins on conflict');
});

test('pitch insert: stores one row with correct status', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  const result = upsertPitchSubmission({
    accountId: 'acc-1',
    platformKey: 'groover',
    curatorName: 'Jane',
    playlistName: 'Indie Picks',
    trackTitle: 'Song A',
    datePitched: '2026-05-01',
    status: 'pending',
  });
  assert.ok(result && result.ok, 'upsertPitchSubmission returns { ok: true }');
  const rows = getDb().prepare('SELECT * FROM pitch_submissions WHERE account_id=?').all('acc-1');
  assert.equal(rows.length, 1, 'exactly one row inserted');
  assert.equal(rows[0].status, 'pending', 'status stored correctly');
});

test('pitch idempotent re-insert: same conflict keys produce no duplicate', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  upsertPitchSubmission({
    accountId: 'acc-1',
    platformKey: 'groover',
    curatorName: 'Jane',
    playlistName: 'Indie Picks',
    trackTitle: 'Song A',
    datePitched: '2026-05-01',
    status: 'pending',
  });
  upsertPitchSubmission({
    accountId: 'acc-1',
    platformKey: 'groover',
    curatorName: 'Jane',
    playlistName: 'Indie Picks',
    trackTitle: 'Song A',
    datePitched: '2026-05-01',
    status: 'pending',
  });
  const rows = getDb().prepare('SELECT * FROM pitch_submissions WHERE account_id=?').all('acc-1');
  assert.equal(rows.length, 1, 'still exactly one row after re-insert');
});

test('pitch status update pending->accepted: resolves correctly, no duplicate', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  upsertPitchSubmission({
    accountId: 'acc-1',
    platformKey: 'groover',
    curatorName: 'Jane',
    playlistName: 'Indie Picks',
    trackTitle: 'Song A',
    datePitched: '2026-05-01',
    status: 'pending',
  });
  upsertPitchSubmission({
    accountId: 'acc-1',
    platformKey: 'groover',
    curatorName: 'Jane',
    playlistName: 'Indie Picks',
    trackTitle: 'Song A',
    datePitched: '2026-05-01',
    status: 'accepted',
    feedback: 'Added!',
    dateResolved: '2026-05-09',
  });
  const rows = getDb().prepare('SELECT * FROM pitch_submissions WHERE account_id=?').all('acc-1');
  assert.equal(rows.length, 1, 'still exactly one row after status update');
  assert.equal(rows[0].status, 'accepted', 'status updated to accepted');
  assert.equal(rows[0].feedback, 'Added!', 'feedback stored on resolution');
});
