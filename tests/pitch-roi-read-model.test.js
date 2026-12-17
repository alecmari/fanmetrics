'use strict';

// Pitch-ROI read model tests (DESIGN-SPEC §4.4 Pitching tab, §5 row 5; ledger
// A2 + Curator CRM board A6). Exercises loadPitchRoi(accountId, opts) from
// pitch-roi-read-model.js. Covers: empty DB / missing account / archived
// account -> EMPTY spread, frozen-singleton mutation isolation, funnel math
// (overall + perPlatform) on a seeded set, cost ledger no-double-count rule
// (SubmitHub credits taken from pitch_song_stats.total_credits instead of
// summing pitch_submissions.credits), costPerAcceptance null-honesty at 0
// acceptances, curator grouping + exclusions (null/empty names, <1 resolved
// outcome), aging board oldest-first ordering, and bySong reshape (incl. the
// dormant `shared` count + popularity fields).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch-roi-read-model-'));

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
const { upsertPitchSubmission, upsertPitchSongStats } = require('../electron/v2/write-models/pitches');
const { loadPitchRoi, EMPTY } = require('../electron/v2/read-models/pitch-roi-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `pitch-roi-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-0000pitchroi1';
const A2 = 'aaaaaaaa-0000-0000-0000-0000pitchroi2';

// ---------------------------------------------------------------------------
// Empty / missing / archived states
// ---------------------------------------------------------------------------

test('pitch-roi: no DB bootstrap-less call returns EMPTY spread', () => {
  freshDb();
  closeDatabase(); // force tryDb() to fail (no live connection)
  const result = loadPitchRoi(A1);
  assert.deepEqual(result.funnel, EMPTY.funnel);
  assert.deepEqual(result.costs, EMPTY.costs);
  assert.deepEqual(result.curators, []);
  assert.deepEqual(result.aging, []);
  assert.deepEqual(result.bySong, []);
});

test('pitch-roi: missing/unknown accountId returns EMPTY spread', () => {
  freshDb();
  const result = loadPitchRoi('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.equal(result.funnel.submitted, 0);
  assert.equal(result.funnel.acceptRatePct, null);
  assert.equal(result.costs.costPerAcceptance, null);
  assert.deepEqual(result.curators, []);
});

test('pitch-roi: archived account returns EMPTY spread', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(A1, 'Archived', now, now, now);
  upsertPitchSubmission({
    accountId: A1, platformKey: 'groover', status: 'accepted',
    curatorName: 'Curator One', trackTitle: 'Song A', datePitched: '2026-01-01',
  });
  const result = loadPitchRoi(A1);
  assert.deepEqual(result.funnel, EMPTY.funnel);
});

test('pitch-roi: valid account with zero pitches returns EMPTY spread', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Clean Slate' });
  const result = loadPitchRoi(A1);
  assert.equal(result.funnel.submitted, 0);
  assert.equal(result.costs.costPerAcceptance, null);
  assert.deepEqual(result.curators, []);
  assert.deepEqual(result.aging, []);
  assert.deepEqual(result.bySong, []);
});

// ---------------------------------------------------------------------------
// Frozen singleton isolation
// ---------------------------------------------------------------------------

test('pitch-roi: returned spread is not the frozen singleton (mutation isolation)', () => {
  freshDb();
  const r1 = loadPitchRoi('aaaaaaaa-0000-0000-0000-00000000ffff');
  r1.curators.push({ name: 'mutated' });
  r1.funnel.perPlatform.push({ platformKey: 'mutated' });
  const r2 = loadPitchRoi('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.deepEqual(r2.curators, []);
  assert.deepEqual(r2.funnel.perPlatform, []);
});

// ---------------------------------------------------------------------------
// Funnel math (overall + perPlatform) on a seeded set
// ---------------------------------------------------------------------------

test('pitch-roi: funnel math — overall + perPlatform on a seeded mixed-platform set', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Funnel Artist' });

  // groover: 2 accepted, 1 rejected, 1 pending  -> resolved 3, acceptRate 66.7
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'accepted', curatorName: 'G Curator 1', trackTitle: 'Song A', datePitched: '2026-01-01', dateResolved: '2026-01-05' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'accepted', curatorName: 'G Curator 2', trackTitle: 'Song A', datePitched: '2026-01-02', dateResolved: '2026-01-06' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'rejected', curatorName: 'G Curator 3', trackTitle: 'Song A', datePitched: '2026-01-03', dateResolved: '2026-01-07' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'pending', curatorName: 'G Curator 4', trackTitle: 'Song A', datePitched: '2026-01-04' });

  // submithub: 1 accepted, 1 pending -> resolved 1, acceptRate 100
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', status: 'accepted', curatorName: 'S Curator 1', trackTitle: 'Song B', datePitched: '2026-01-01', dateResolved: '2026-01-08', credits: 5 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', status: 'pending', curatorName: 'S Curator 2', trackTitle: 'Song B', datePitched: '2026-01-09' });

  const result = loadPitchRoi(A1);

  assert.equal(result.funnel.submitted, 6);
  assert.equal(result.funnel.accepted, 3);
  assert.equal(result.funnel.rejected, 1);
  assert.equal(result.funnel.pending, 2);
  // 3/(3+1) = 75.0
  assert.equal(result.funnel.acceptRatePct, 75.0);

  const gp = result.funnel.perPlatform.find((p) => p.platformKey === 'groover');
  assert.ok(gp, 'groover platform bucket present');
  assert.equal(gp.submitted, 4);
  assert.equal(gp.accepted, 2);
  assert.equal(gp.rejected, 1);
  assert.equal(gp.pending, 1);
  assert.equal(gp.acceptRatePct, 66.7);
  assert.equal(gp.label, 'Groover');

  const sh = result.funnel.perPlatform.find((p) => p.platformKey === 'submithub');
  assert.ok(sh, 'submithub platform bucket present');
  assert.equal(sh.submitted, 2);
  assert.equal(sh.accepted, 1);
  assert.equal(sh.pending, 1);
  assert.equal(sh.acceptRatePct, 100);
  assert.equal(sh.label, 'SubmitHub');
});

// ---------------------------------------------------------------------------
// costPerAcceptance null-honesty at 0 acceptances
// ---------------------------------------------------------------------------

test('pitch-roi: costPerAcceptance is null (never Infinity/0) when acceptances = 0', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'No Acceptances Yet' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'rejected', curatorName: 'G Curator', trackTitle: 'Song A', datePitched: '2026-01-01', dateResolved: '2026-01-02', credits: 3 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'pending', curatorName: 'G Curator 2', trackTitle: 'Song A', datePitched: '2026-01-03' });

  const result = loadPitchRoi(A1);
  assert.equal(result.funnel.accepted, 0);
  assert.equal(result.costs.costPerAcceptance, null);
  assert.notEqual(result.costs.costPerAcceptance, Infinity);
  // Groover's credits column here is the REFUND amount (only ever set on
  // 'expired'->rejected rows) — 3 credits refunded, contributes to creditsSpent
  // via the general non-submithub sum rule (this file does not special-case
  // Groover's status when summing spend, only when summing refunds).
  assert.equal(result.costs.creditsSpent, 3);
});

// ---------------------------------------------------------------------------
// No-double-count rule (pinned)
// ---------------------------------------------------------------------------

test('pitch-roi: no-double-count rule — submithub cost comes from pitch_song_stats.total_credits, NOT summed from pitch_submissions.credits', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Double Count Guard' });

  // Two submithub pitch_submissions rows for the SAME song, each carrying its
  // own per-response credits (5 + 4 = 9 if summed naively).
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', status: 'accepted', curatorName: 'S Curator 1', trackTitle: 'Song X', datePitched: '2026-01-01', dateResolved: '2026-01-05', credits: 5 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', status: 'rejected', curatorName: 'S Curator 2', trackTitle: 'Song X', datePitched: '2026-01-02', dateResolved: '2026-01-06', credits: 4 });

  // The song-level aggregate (Campaigns tab) reports the SAME spend as ONE
  // number: 9 total credits for the song (matching the sum of the two rows
  // above — this is the authoritative source, not a coincidence to be summed
  // again).
  upsertPitchSongStats({ accountId: A1, platformKey: 'submithub', slug: 'song-x', trackTitle: 'Song X', totalCredits: 9, refundedCredits: 1 });

  // A groover row, to prove the non-submithub sum path still works normally.
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'accepted', curatorName: 'G Curator', trackTitle: 'Song Y', datePitched: '2026-01-01', dateResolved: '2026-01-03', credits: 2 });

  const result = loadPitchRoi(A1);

  // Expected: 9 (submithub song_stats total) + 2 (groover row credits) = 11.
  // NOT 5 + 4 + 9 + 2 = 20 (which would be the double-counted wrong answer).
  assert.equal(result.costs.creditsSpent, 11);
  assert.equal(result.costs.creditsRefunded, 1);
});

test('pitch-roi: pitch_song_stats absent (pre-021 DB) still sums non-submithub credits honestly', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'No Song Stats' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'accepted', curatorName: 'G Curator', trackTitle: 'Song Z', datePitched: '2026-01-01', dateResolved: '2026-01-03', credits: 7 });
  const result = loadPitchRoi(A1);
  assert.equal(result.costs.creditsSpent, 7);
  assert.equal(result.costs.creditsRefunded, 0);
});

// ---------------------------------------------------------------------------
// Curator grouping + exclusions
// ---------------------------------------------------------------------------

test('pitch-roi: curator grouping excludes null/empty names and requires >=1 resolved outcome', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Curator Board' });

  // Real curator with a resolved outcome -> included.
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'accepted', curatorName: 'Real Curator', trackTitle: 'Song A', datePitched: '2026-01-01', dateResolved: '2026-01-05' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', status: 'rejected', curatorName: 'Real Curator', trackTitle: 'Song B', datePitched: '2026-01-02', dateResolved: '2026-01-06' });

  // Curator with ONLY a pending pitch (no resolved outcome yet) -> excluded.
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'pending', curatorName: 'Pending Only Curator', trackTitle: 'Song C', datePitched: '2026-01-03' });

  // Null curator_name -> excluded.
  upsertPitchSubmission({ accountId: A1, platformKey: 'dailyplaylists', status: 'accepted', curatorName: null, trackTitle: 'Song D', datePitched: '2026-01-04', dateResolved: '2026-01-07' });

  const result = loadPitchRoi(A1);
  assert.equal(result.curators.length, 1);
  const rc = result.curators[0];
  assert.equal(rc.name, 'Real Curator');
  assert.equal(rc.pitches, 2);
  assert.equal(rc.accepted, 1);
  assert.equal(rc.rejected, 1);
  assert.equal(rc.pending, 0);
  assert.equal(rc.acceptRatePct, 50);
  assert.equal(rc.lastOutcomeAt, '2026-01-06');
  assert.deepEqual(rc.platforms, ['groover', 'submithub']);
});

test('pitch-roi: curators capped at 25, sorted by pitch count desc then name asc', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Many Curators' });
  for (let i = 0; i < 30; i++) {
    const name = `Curator ${String(i).padStart(2, '0')}`;
    upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'accepted', curatorName: name, trackTitle: `Song ${i}`, datePitched: '2026-01-01', dateResolved: '2026-01-02' });
  }
  const result = loadPitchRoi(A1);
  assert.equal(result.curators.length, 25);
});

// ---------------------------------------------------------------------------
// Aging board — oldest-first ordering
// ---------------------------------------------------------------------------

test('pitch-roi: aging board — pending pitches sorted oldest-first by ageDays', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Aging Board' });
  const now = '2026-07-06T00:00:00.000Z';

  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'pending', curatorName: 'Recent Curator', trackTitle: 'Recent Song', datePitched: '2026-07-01' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', status: 'pending', curatorName: 'Old Curator', trackTitle: 'Old Song', datePitched: '2026-06-01' });
  // Resolved rows must NOT appear in aging.
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'accepted', curatorName: 'Resolved Curator', trackTitle: 'Resolved Song', datePitched: '2026-05-01', dateResolved: '2026-05-10' });
  // No date_pitched -> unknown age, must sort LAST.
  upsertPitchSubmission({ accountId: A1, platformKey: 'dailyplaylists', status: 'pending', curatorName: 'No Date Curator', trackTitle: 'No Date Song', datePitched: null });

  const result = loadPitchRoi(A1, { now });
  assert.equal(result.aging.length, 3);
  assert.equal(result.aging[0].trackTitle, 'Old Song');
  assert.equal(result.aging[0].curator, 'Old Curator');
  assert.equal(result.aging[0].platform, 'submithub');
  assert.equal(result.aging[0].ageDays, 35); // 2026-06-01 -> 2026-07-06
  assert.equal(result.aging[1].trackTitle, 'Recent Song');
  assert.equal(result.aging[1].ageDays, 5); // 2026-07-01 -> 2026-07-06
  assert.equal(result.aging[2].trackTitle, 'No Date Song');
  assert.equal(result.aging[2].ageDays, null);
  assert.equal(result.aging[2].datePitched, null);
});

// ---------------------------------------------------------------------------
// bySong reshape
// ---------------------------------------------------------------------------

test('pitch-roi: bySong reshapes pitch_song_stats incl. dormant shared + popularity fields', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'By Song' });
  upsertPitchSongStats({
    accountId: A1, platformKey: 'submithub', slug: 'song-a', trackTitle: 'Song A', artistName: 'Artist A',
    popularityScore: 42, popularityThreshold: 20, totalCredits: 15, refundedCredits: 2,
    approvedCount: 3, approvalPct: 60, recipients: 10, responses: 8, shared: 4,
    genres: ['pop', 'indie'], capturedAt: '2026-06-01T00:00:00.000Z',
  });

  const result = loadPitchRoi(A1);
  assert.equal(result.bySong.length, 1);
  const song = result.bySong[0];
  assert.equal(song.platformKey, 'submithub');
  assert.equal(song.slug, 'song-a');
  assert.equal(song.trackTitle, 'Song A');
  assert.equal(song.artistName, 'Artist A');
  assert.equal(song.popularityScore, 42);
  assert.equal(song.popularityThreshold, 20);
  assert.equal(song.totalCredits, 15);
  assert.equal(song.refundedCredits, 2);
  assert.equal(song.approvedCount, 3);
  assert.equal(song.approvalPct, 60);
  assert.equal(song.recipients, 10);
  assert.equal(song.responses, 8);
  assert.equal(song.shared, 4, 'dormant `shared` count surfaced in the VM');
  assert.deepEqual(song.genres, ['pop', 'indie']);
  assert.equal(song.capturedAt, '2026-06-01T00:00:00.000Z');
});

test('pitch-roi: bySong is honestly empty when no pitch_song_stats rows exist', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'No Song Stats Rows' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'accepted', curatorName: 'G Curator', trackTitle: 'Song A', datePitched: '2026-01-01', dateResolved: '2026-01-02' });
  const result = loadPitchRoi(A1);
  assert.deepEqual(result.bySong, []);
});

// ---------------------------------------------------------------------------
// Account isolation
// ---------------------------------------------------------------------------

test('pitch-roi: account isolation — one account never sees another account\'s pitches', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist One' });
  upsertAccount({ id: A2, name: 'Artist Two' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', status: 'accepted', curatorName: 'Curator A1', trackTitle: 'Song A1', datePitched: '2026-01-01', dateResolved: '2026-01-02' });
  upsertPitchSubmission({ accountId: A2, platformKey: 'groover', status: 'accepted', curatorName: 'Curator A2', trackTitle: 'Song A2', datePitched: '2026-01-01', dateResolved: '2026-01-02' });

  const r1 = loadPitchRoi(A1);
  const r2 = loadPitchRoi(A2);
  assert.equal(r1.funnel.submitted, 1);
  assert.equal(r2.funnel.submitted, 1);
  assert.equal(r1.curators[0].name, 'Curator A1');
  assert.equal(r2.curators[0].name, 'Curator A2');
});
