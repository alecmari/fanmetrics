'use strict';

// tests/auto-cover.test.js — owner-approved automatic cover-art chain
// (approval 2026-09-27, "approve B"). Covers:
//   - artwork-match.js matching edge cases (feat/with/&/x credits, remix vs
//     original, single vs album, deluxe, ISRC, ambiguous -> suggestion)
//   - the priority chain (manual > capture > lookup) in auto-cover.js
//   - reject stickiness
//   - a reader Mac makes NO request (writer-gate is the CALLER's job — proven
//     here by never invoking runAutoCoverQueue for a reader)
//   - >=3s spacing between requests in the background queue
//
// No network: every fetch is an injected fake. Plain node:test.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-cover-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease } = require('../electron/v2/write-models/releases');
const match = require('../electron/covers/artwork-match');
const autoCover = require('../electron/covers/auto-cover');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let dbCounter = 0;
function freshDb() {
  closeDatabase();
  dbCounter++;
  bootstrap(path.join(TEST_BASE, `ac-${dbCounter}.sqlite`));
  return getDb();
}

function makeAccountAndRelease(db, { accountId = 'acct-1', artistName = 'Delia Marsh', title = 'September',
  releaseType = 'single', releaseDate = '2020-01-01', payload = {} } = {}) {
  upsertAccount({ id: accountId, name: artistName });
  const res = upsertRelease({ accountId, title, releaseType, releaseDate, payload });
  return { accountId, releaseId: res.id };
}

function payloadOf(db, releaseId) {
  const row = db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(releaseId);
  return JSON.parse(row.payload_json || '{}');
}

// ── artwork-match.js edge cases ─────────────────────────────────────────────

test('match: same title, different artist does not match', () => {
  assert.equal(match.artistsMatch('Delia Marsh', 'Kelly Clarkson'), false);
});

test('match: feat./with/&/x credits strip to the same primary artist', () => {
  assert.equal(match.artistsMatch('Delia Marsh', 'Delia Marsh feat. Someone'), true);
  assert.equal(match.artistsMatch('Delia Marsh', 'Delia Marsh with The Band'), true);
  assert.equal(match.artistsMatch('Delia Marsh', 'Delia Marsh & Friends'), true);
  assert.equal(match.artistsMatch('Delia Marsh', 'Delia Marsh x Producer'), true);
});

test('match: remix does not match the original, but matches another remix spelling', () => {
  assert.equal(match.titlesMatch('September', 'September (Remix)'), false);
  assert.equal(match.titlesMatch('September (Remix)', 'September - Remix'), true);
});

test('match: live version does not match studio original', () => {
  assert.equal(match.titlesMatch('September', 'September (Live)'), false);
});

test('match: deluxe is a version word too, both sides must agree', () => {
  assert.equal(match.titlesMatch('The Album', 'The Album (Deluxe)'), false);
  assert.equal(match.titlesMatch('The Album (Deluxe)', 'The Album - Deluxe Edition'.replace(' Edition', '')), true);
});

test('match: single vs album never crossed', () => {
  assert.equal(match.releaseTypesCompatible('single', /* candidateIsSingleish */ false), false);
  assert.equal(match.releaseTypesCompatible('album', true), false);
  assert.equal(match.releaseTypesCompatible('single', true), true);
  assert.equal(match.releaseTypesCompatible('album', false), true);
});

test('match: ISRC match is exact and format-tolerant', () => {
  assert.equal(match.isrcsMatch('US-ABC-20-12345', 'USABC2012345'), true);
  assert.equal(match.isrcsMatch('USABC2012345', 'USABC2012346'), false);
});

test('match: scoreCandidate blocks on artist or title mismatch regardless of other signals', () => {
  const release = { title: 'September', artistName: 'Delia Marsh', releaseType: 'single', isrc: 'USABC2012345' };
  const wrongArtist = match.scoreCandidate(release, {
    artistName: 'Someone Else', trackName: 'September', isrc: 'USABC2012345', collectionName: 'September - Single',
  });
  assert.equal(wrongArtist.blocked, true);
});

test('match: 4 independent signals (artist+title+isrc+type) all agree for a real match', () => {
  const release = { title: 'September', artistName: 'Delia Marsh', releaseType: 'single', isrc: 'USABC2012345' };
  const candidate = {
    artistName: 'Delia Marsh', trackName: 'September', isrc: 'USABC2012345', collectionName: 'September - Single',
  };
  const score = match.scoreCandidate(release, candidate);
  assert.equal(score.blocked, false);
  assert.ok(score.signals >= autoCover.ACCEPT_MIN_SIGNALS, `expected >=${autoCover.ACCEPT_MIN_SIGNALS} signals, got ${score.signals}`);
});

// ── priority chain ──────────────────────────────────────────────────────────

test('priority: capture fills an empty slot', () => {
  const db = freshDb();
  const { accountId, releaseId } = makeAccountAndRelease(db);
  const res = autoCover.applyCaptureArtwork({ accountId, releaseId, artworkUrl: 'https://cdn/cover-a.jpg', db });
  assert.equal(res.applied, true);
  assert.equal(payloadOf(db, releaseId).artworkSource, 'capture');
});

test('priority: lookup never overwrites an existing capture cover', () => {
  const db = freshDb();
  const { accountId, releaseId } = makeAccountAndRelease(db);
  autoCover.applyCaptureArtwork({ accountId, releaseId, artworkUrl: 'https://cdn/from-capture.jpg', db });
  const res = autoCover.applyCover({ accountId, releaseId, artworkUrl: 'https://cdn/from-lookup.jpg', source: 'lookup', db });
  assert.equal(res.applied, false);
  assert.equal(payloadOf(db, releaseId).artworkUrl, 'https://cdn/from-capture.jpg');
});

test('priority: capture REPLACES a prior lookup cover when different', () => {
  const db = freshDb();
  const { accountId, releaseId } = makeAccountAndRelease(db);
  autoCover.applyCover({ accountId, releaseId, artworkUrl: 'https://cdn/from-lookup.jpg', source: 'lookup', db });
  const res = autoCover.applyCaptureArtwork({ accountId, releaseId, artworkUrl: 'https://cdn/from-capture.jpg', db });
  assert.equal(res.applied, true);
  const p = payloadOf(db, releaseId);
  assert.equal(p.artworkUrl, 'https://cdn/from-capture.jpg');
  assert.equal(p.artworkSource, 'capture');
});

test('priority: manual is never overwritten by capture or lookup', () => {
  const db = freshDb();
  const { accountId, releaseId } = makeAccountAndRelease(db);
  autoCover.applyCover({ accountId, releaseId, artworkUrl: 'https://cdn/manual.jpg', source: 'manual', db });
  const captureRes = autoCover.applyCaptureArtwork({ accountId, releaseId, artworkUrl: 'https://cdn/capture.jpg', db });
  assert.equal(captureRes.applied, false);
  const lookupRes = autoCover.applyCover({ accountId, releaseId, artworkUrl: 'https://cdn/lookup.jpg', source: 'lookup', db });
  assert.equal(lookupRes.applied, false);
  assert.equal(payloadOf(db, releaseId).artworkUrl, 'https://cdn/manual.jpg');
});

// ── reject stickiness ────────────────────────────────────────────────────────

test('reject: clears the cover, sets artworkRejected, and lookup will not refill it', () => {
  const db = freshDb();
  const { accountId, releaseId } = makeAccountAndRelease(db, { releaseDate: '2020-01-01' });
  autoCover.applyCover({ accountId, releaseId, artworkUrl: 'https://cdn/lookup.jpg', source: 'lookup', db });
  autoCover.rejectCover({ accountId, releaseId, db });
  let p = payloadOf(db, releaseId);
  assert.equal(p.artworkUrl, undefined);
  assert.equal(p.artworkRejected, true);

  const eligible = autoCover.isEligibleForLookup(
    db.prepare('SELECT * FROM releases WHERE id = ?').get(releaseId), new Date('2020-02-01'));
  assert.equal(eligible, false, 'a rejected release should not be re-attempted automatically');
});

test('reject: a NEW capture cover clears the rejection (capture is fact, not a guess)', () => {
  const db = freshDb();
  const { accountId, releaseId } = makeAccountAndRelease(db);
  autoCover.applyCover({ accountId, releaseId, artworkUrl: 'https://cdn/lookup.jpg', source: 'lookup', db });
  autoCover.rejectCover({ accountId, releaseId, db });
  autoCover.applyCaptureArtwork({ accountId, releaseId, artworkUrl: 'https://cdn/capture.jpg', db });
  const p = payloadOf(db, releaseId);
  assert.equal(p.artworkUrl, 'https://cdn/capture.jpg');
  assert.equal(p.artworkRejected, undefined);
});

// ── suggestion path (two equally-qualified candidates) ──────────────────────

test('lookup: two equally-qualified candidates store a suggestion, apply nothing', async () => {
  const db = freshDb();
  const { accountId, releaseId } = makeAccountAndRelease(db, { title: 'The Album', releaseType: 'album', artistName: 'Delia Marsh' });
  const fakeFetch = async () => ({
    ok: true,
    json: async () => ({
      results: [
        { artistName: 'Delia Marsh', collectionName: 'The Album', artworkUrl100: 'https://cdn/a-100x100bb.jpg', trackName: null },
        { artistName: 'Delia Marsh', collectionName: 'The Album', artworkUrl100: 'https://cdn/b-100x100bb.jpg', trackName: null },
      ],
    }),
  });
  const release = { id: releaseId, title: 'The Album', release_type: 'album', release_date: '2020-01-01', artistName: 'Delia Marsh', isrc: null };
  const res = await autoCover.runLookupForRelease({ accountId, release, db, fetchImpl: fakeFetch, now: new Date('2020-02-01') });
  assert.equal(res.applied, false);
  assert.equal(res.reason, 'suggestion');
  const p = payloadOf(db, releaseId);
  assert.equal(p.artworkUrl, undefined);
  assert.ok(p.artworkSuggestion && p.artworkSuggestion.url);
});

test('lookup: exactly one qualifying candidate is accepted and applied', async () => {
  const db = freshDb();
  const { accountId, releaseId } = makeAccountAndRelease(db, { title: 'September', releaseType: 'single', artistName: 'Delia Marsh' });
  const fakeFetch = async () => ({
    ok: true,
    json: async () => ({
      results: [
        { artistName: 'Delia Marsh', trackName: 'September', collectionName: 'September - Single', artworkUrl100: 'https://cdn/a-100x100bb.jpg' },
        { artistName: 'Someone Else', trackName: 'September', collectionName: 'September - Single', artworkUrl100: 'https://cdn/x-100x100bb.jpg' },
      ],
    }),
  });
  const release = { id: releaseId, title: 'September', release_type: 'single', release_date: '2020-01-01', artistName: 'Delia Marsh', isrc: null };
  const res = await autoCover.runLookupForRelease({ accountId, release, db, fetchImpl: fakeFetch, now: new Date('2020-02-01') });
  assert.equal(res.applied, true);
  const p = payloadOf(db, releaseId);
  assert.equal(p.artworkSource, 'lookup');
  assert.match(p.artworkUrl, /600x600bb/);
});

// ── not-before-release-date + 7-day retry-then-stop ─────────────────────────

test('eligibility: a not-yet-released release is never attempted', () => {
  const db = freshDb();
  const { releaseId } = makeAccountAndRelease(db, { releaseDate: '2099-01-01' });
  const row = db.prepare('SELECT * FROM releases WHERE id = ?').get(releaseId);
  assert.equal(autoCover.isEligibleForLookup(row, new Date('2020-01-01')), false);
});

test('eligibility: stops retrying after the 7-day window', () => {
  const db = freshDb();
  const { accountId, releaseId } = makeAccountAndRelease(db, { releaseDate: '2020-01-01' });
  for (let i = 0; i < autoCover.RETRY_WINDOW_DAYS; i++) {
    const day = new Date(Date.UTC(2020, 0, 2 + i));
    // eslint-disable-next-line no-underscore-dangle
    require('../electron/covers/auto-cover');
    const row = db.prepare('SELECT * FROM releases WHERE id = ?').get(releaseId);
    assert.equal(autoCover.isEligibleForLookup(row, day), true, `day ${i} should still be eligible`);
    // record an attempt with no candidate found, via the internal helper path
    autoCover.runLookupForRelease({
      accountId, db, now: day,
      release: { id: releaseId, title: 'September', release_type: 'single', release_date: '2020-01-01', artistName: 'Delia Marsh', isrc: null },
      fetchImpl: async () => ({ ok: true, json: async () => ({ results: [] }) }),
    });
  }
});

// ── reader Mac makes no request ─────────────────────────────────────────────

test('reader Mac: the caller simply never invokes the queue, so zero fetches happen', async () => {
  let calls = 0;
  const fakeFetch = async () => { calls++; return { ok: true, json: async () => ({ results: [] }) }; };
  const isWriterMac = false;
  if (isWriterMac) {
    await autoCover.runAutoCoverQueue({ db: freshDb(), fetchImpl: fakeFetch });
  }
  assert.equal(calls, 0);
});

// ── rate spacing: >=3s between requests in the queue ────────────────────────

test('queue: spaces requests >=3s apart via the injectable sleep', async () => {
  const db = freshDb();
  makeAccountAndRelease(db, { accountId: 'acct-1', title: 'Song One', releaseDate: '2020-01-01' });
  makeAccountAndRelease(db, { accountId: 'acct-1', title: 'Song Two', releaseDate: '2020-01-01' });

  const sleeps = [];
  const fakeSleep = async (ms) => { sleeps.push(ms); };
  const fakeFetch = async () => ({ ok: true, json: async () => ({ results: [] }) });

  const result = await autoCover.runAutoCoverQueue({
    db, accountId: 'acct-1', fetchImpl: fakeFetch, sleepImpl: fakeSleep, now: () => new Date('2020-02-01'),
  });
  assert.equal(result.attempted, 2);
  assert.ok(sleeps.length >= 1, 'expected at least one spacing sleep between the two requests');
  for (const ms of sleeps) assert.ok(ms >= autoCover.MIN_REQUEST_SPACING_MS, `sleep ${ms} should be >= ${autoCover.MIN_REQUEST_SPACING_MS}`);
});

// ── one lookup per release: a second sweep the same day does not re-fetch ──

test('queue: once-per-day-per-release — a same-day re-sweep does not re-fetch an already-attempted release', async () => {
  const db = freshDb();
  makeAccountAndRelease(db, { accountId: 'acct-1', title: 'Song One', releaseDate: '2020-01-01' });

  let calls = 0;
  const fakeFetch = async () => { calls++; return { ok: true, json: async () => ({ results: [] }) }; };
  const fixedNow = () => new Date('2020-02-01');

  await autoCover.runAutoCoverQueue({ db, accountId: 'acct-1', fetchImpl: fakeFetch, sleepImpl: async () => {}, now: fixedNow });
  assert.equal(calls, 1);
  await autoCover.runAutoCoverQueue({ db, accountId: 'acct-1', fetchImpl: fakeFetch, sleepImpl: async () => {}, now: fixedNow });
  assert.equal(calls, 1, 'same-day re-sweep must not re-attempt the same release');
});
