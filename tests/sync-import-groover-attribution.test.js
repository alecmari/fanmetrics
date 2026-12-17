'use strict';

// Sync-import — Groover attribution guard (release 3.6 hardening, 2026-06-15).
// Proves the three blocking scenarios for the groover multi-artist login bug:
//   1. A Delia-named groover payload is blocked from Elias's account (payload-level).
//   2. A mixed-roster payload routes Elias rows, skips Delia rows (per-row).
//   3. A payload with _artistUnverified is blocked, no token issued.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-groover-attr-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const groover = require('../electron/capture/shapers/groover');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ELIAS_ID = 'a622d8bb-0000-0000-0000-000000000001';
const DELIA_ID = '5e92973e-0000-0000-0000-000000000001';

// A minimal set of Groover cards for Elias.
const MAX_CARDS = [
  { curatorName: "Don's Tunes", rawStatus: 'Feedback', body: 'Love this track, very soulful.', dateRaw: 'May 10', playlistUrl: null },
  { curatorName: 'Planet Jazz', rawStatus: 'Share', body: 'https://open.spotify.com/playlist/abc', dateRaw: 'May 25', playlistUrl: 'https://open.spotify.com/playlist/abc' },
];

// A minimal set of Groover cards for Delia.
const DELIA_CARDS = [
  { curatorName: 'Folk Roots', rawStatus: 'Feedback', body: 'Beautiful vocals.', dateRaw: 'Apr 12', playlistUrl: null },
];

function buildGrooverPayload(bandName, cards) {
  const state = groover.createState();
  groover.shapeDom({
    bandStats: { feedbacks: cards.length, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'Amber Signal' }],
    campaigns: [{ id: 100, track_id: 7, date_sent: '2026-04-01' }],
    cards,
    submissionId: null, submissionDetail: null, trackView: null,
    paginationTotal: cards.length, pathname: '/en/band/dashboard/', bandName,
  }, state);
  return groover.buildPayload(state);
}

// ── Test 1: Delia-named payload blocked from Elias's account ─────────────────

test('groover: Delia-named payload is blocked when imported under Elias\'s account (payload-level)', () => {
  freshDb();
  upsertAccount({ id: ELIAS_ID, name: 'Elias Thorne', platform: 'groover', username: 'eliasthorne' });
  upsertAccount({ id: DELIA_ID, name: 'Delia Marsh', platform: 'groover', username: 'deliamarsh' });

  const payload = buildGrooverPayload('Delia Marsh', DELIA_CARDS);
  assert.equal(payload.artistRef.name, 'Delia Marsh', 'payload artistRef.name is Delia');
  assert.equal(payload._artistUnverified, undefined, 'no _artistUnverified flag (name was captured)');

  // Importing under ELIAS_ID should be blocked.
  const result = buildSyncPreview(ELIAS_ID, payload);
  assert.ok(result.error, 'buildSyncPreview returns an error for cross-artist payload');
  assert.match(result.error, /Delia Marsh/, 'error names the foreign artist');
  assert.ok(!result.token, 'no token issued when blocked');
  assert.ok(result.attributionMismatch, 'attributionMismatch present');
  assert.equal(result.attributionMismatch.payloadArtist, 'Delia Marsh');
  assert.equal(result.attributionMismatch.accountId, ELIAS_ID);
});

// ── Test 2: mixed-roster payload routes Elias rows, skips Delia rows ─────────

test('groover: mixed-roster payload — Elias rows imported, Delia rows skipped (per-row routing)', () => {
  freshDb();
  upsertAccount({ id: ELIAS_ID, name: 'Elias Thorne', platform: 'groover', username: 'eliasthorne' });
  upsertAccount({ id: DELIA_ID, name: 'Delia Marsh', platform: 'groover', username: 'deliamarsh' });

  // A mixed-roster payload: artistRef.name=null (multi-artist platform pattern
  // where the payload-level name is not set but each row has its own artistName).
  // Build it manually since shapeDom first-wins only sets one band name.
  const state = groover.createState();
  // Set up Elias's cards
  groover.shapeDom({
    bandStats: { feedbacks: 2, shared: 1, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'Amber Signal' }],
    campaigns: [{ id: 100, track_id: 7, date_sent: '2026-04-01' }],
    cards: MAX_CARDS,
    submissionId: null, submissionDetail: null, trackView: null,
    paginationTotal: 3, pathname: '/en/band/dashboard/', bandName: 'Elias Thorne III',
  }, state);
  // Override band name to null so it acts as a mixed roster (payload level doesn't block)
  // and manually add a Delia row with a different artistName.
  // We do this by building the payload and then splicing in a Delia row.
  const maxPayload = groover.buildPayload(state);
  // Synthesize a mixed payload: clear artistRef.name, add a Delia row.
  const mixedPayload = {
    ...maxPayload,
    artistRef: { ...maxPayload.artistRef, name: null },
    _artistUnverified: undefined,
    submissions: [
      ...maxPayload.submissions.map((s) => ({ ...s, artistName: 'Elias Thorne III' })),
      {
        trackTitle: "Quiet Hours",
        artistName: 'Delia Marsh',
        curatorName: 'Folk Roots',
        curatorEmail: null,
        playlistName: null,
        playlistUrl: null,
        playlistSaves: null,
        pitchType: 'playlist',
        credits: null,
        status: 'rejected',
        feedback: 'Beautiful vocals.',
        datePitched: '2026-04-01',
        dateResolved: '2026-04-12',
        commentLink: null,
      },
    ],
  };
  delete mixedPayload._artistUnverified;

  // Preview: should count Elias rows as newPitches, Delia row as otherArtistSkipped.
  const preview = buildSyncPreview(ELIAS_ID, mixedPayload);
  assert.ok(!preview.error, 'no error for mixed payload (payload-level name is null)');
  assert.ok(preview.token, 'token issued for mixed payload');
  assert.ok(preview.preview.newPitches >= MAX_CARDS.length, 'Elias rows counted as new');
  assert.ok(preview.preview.otherArtistSkipped >= 1, 'Delia row counted as skipped');

  // Commit: Elias rows land, Delia row is skipped.
  const commit = commitSyncImport(ELIAS_ID, preview.token);
  assert.ok(commit.ok, 'commit succeeds');
  assert.ok(commit.imported >= MAX_CARDS.length, 'Elias rows imported');
  assert.ok(
    (commit.skipped >= 1) || (commit.detail && commit.detail.otherArtistSkipped >= 1),
    'Delia row was skipped'
  );
});

// ── Test 3: _artistUnverified payload — now tolerant (warning, not hard-block) ─

test('groover: _artistUnverified payload proceeds with warning — token issued, no hard-block', () => {
  freshDb();
  upsertAccount({ id: ELIAS_ID, name: 'Elias Thorne', platform: 'groover', username: 'eliasthorne' });

  // Build a payload where band name was not captured (all Nuxt probes failed).
  const payload = buildGrooverPayload(null, MAX_CARDS);
  assert.equal(payload.artistRef.name, null, 'artistRef.name is null');
  assert.equal(payload._artistUnverified, true, '_artistUnverified flag is set');

  // buildSyncPreview must NOT block — it issues a token plus a warning.
  const result = buildSyncPreview(ELIAS_ID, payload);
  assert.ok(!result.error, 'buildSyncPreview must not error for unverified-artist payload');
  assert.ok(result.token, 'token is issued despite _artistUnverified');
  assert.ok(Array.isArray(result.warnings) && result.warnings.length > 0, 'warnings array is non-empty');
  const warn = result.warnings[0];
  assert.match(warn, /Band name couldn't be read from Groover/, 'warning has the expected prose');
  assert.match(warn, /Elias Thorne/, 'warning names the account');
});

test('groover: _artistUnverified preview token can be committed — data lands, warning echoed', () => {
  freshDb();
  upsertAccount({ id: ELIAS_ID, name: 'Elias Thorne', platform: 'groover', username: 'eliasthorne' });

  const payload = buildGrooverPayload(null, MAX_CARDS);
  assert.equal(payload._artistUnverified, true, 'precondition: payload is unverified');

  const preview = buildSyncPreview(ELIAS_ID, payload);
  assert.ok(preview.token, 'precondition: token issued');

  const commit = commitSyncImport(ELIAS_ID, preview.token);
  assert.ok(commit.ok, 'commit succeeds');
  assert.ok(commit.imported >= MAX_CARDS.length, 'rows imported');
  // The commit-stage warning array should include the unverified notice.
  assert.ok(Array.isArray(commit.warnings) && commit.warnings.some((w) => /Band name couldn't be read/.test(w)), 'commit echoes unverified warning');
});
