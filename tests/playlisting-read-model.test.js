'use strict';

// Playlisting read model tests (S6 surfaces, CONTRACT 2).
// Exercises loadPlaylisting(accountId) from playlisting-read-model.js.
// Covers: empty DB / missing account / archived account, frozen-EMPTY singleton
// isolation, summary aggregates, ordering, and filter sets.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'playlisting-read-model-'));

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
const { upsertPitchSubmission, upsertPitchSongStats, upsertPitchArtistStats } = require('../electron/v2/write-models/pitches');
const { loadPlaylisting, EMPTY_PLAYLISTING } = require('../electron/v2/read-models/playlisting-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `playlisting-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-000000000pl1';

// ---------------------------------------------------------------------------
// Empty / missing / archived states
// ---------------------------------------------------------------------------

test('playlisting: missing account returns EMPTY spread with correct shape', () => {
  freshDb();
  const result = loadPlaylisting('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.ok(Array.isArray(result.summary), 'summary is an array');
  assert.equal(result.summary.find(s => s.label === 'Total pitched').value, 0);
  assert.equal(result.summary.find(s => s.label === 'Acceptance rate').value, null);
  assert.equal(result.summary.find(s => s.label === 'Placements').value, 0);
  assert.equal(result.summary.find(s => s.label === 'Credits spent').value, 0);
  assert.equal(result.summary.find(s => s.label === 'Cost per placement').value, null);
  assert.deepEqual(result.submissions, []);
  assert.deepEqual(result.filters.statuses, []);
  assert.deepEqual(result.filters.platforms, []);
  closeDatabase();
});

test('playlisting: archived account returns EMPTY spread', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(A1, 'Archived Artist', now, now, now);
  const result = loadPlaylisting(A1);
  assert.deepEqual(result.submissions, []);
  assert.equal(result.summary.find(s => s.label === 'Total pitched').value, 0);
  closeDatabase();
});

test('playlisting: valid account with no submissions returns zeroed summary + empty arrays', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Clean Slate' });
  const result = loadPlaylisting(A1);
  assert.equal(result.summary.find(s => s.label === 'Total pitched').value, 0);
  assert.equal(result.summary.find(s => s.label === 'Acceptance rate').value, null,
    'acceptance rate is null when 0 resolved (no denominator)');
  assert.equal(result.summary.find(s => s.label === 'Acceptance rate').sub, '0 of 0 resolved');
  assert.equal(result.summary.find(s => s.label === 'Credits spent').value, 0);
  assert.deepEqual(result.submissions, []);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Frozen singleton isolation — mutating the returned spread must not affect
// a second call (each call must return a FRESH object, never the frozen singleton).
// ---------------------------------------------------------------------------

test('playlisting: returned spread is not the frozen singleton (mutation isolation)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Test Artist' });
  const r1 = loadPlaylisting(A1);
  const r2 = loadPlaylisting(A1);
  // Both are distinct objects even though both are empty.
  assert.ok(r1 !== EMPTY_PLAYLISTING, 'result is not the frozen singleton');
  assert.ok(r1 !== r2, 'each call returns a fresh object');
  // Mutating r1 must not bleed into r2 or EMPTY_PLAYLISTING.
  r1.submissions = ['mutated'];
  const r3 = loadPlaylisting(A1);
  assert.deepEqual(r3.submissions, [], 'mutation of prior result does not affect subsequent calls');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Aggregates: totals, acceptance rate, placements, credits, cost-per-placement
// ---------------------------------------------------------------------------

test('playlisting: pending-only submissions → acceptance rate null, placements 0', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Song A', datePitched: '2026-05-01', status: 'pending', credits: 10 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Song B', datePitched: '2026-05-03', status: 'pending', credits: 5 });
  const r = loadPlaylisting(A1);
  assert.equal(r.summary.find(s => s.label === 'Total pitched').value, 2);
  assert.equal(r.summary.find(s => s.label === 'Acceptance rate').value, null,
    'no resolved pitches → null acceptance rate');
  assert.equal(r.summary.find(s => s.label === 'Acceptance rate').sub, '0 of 0 resolved');
  assert.equal(r.summary.find(s => s.label === 'Placements').value, 0);
  assert.equal(r.summary.find(s => s.label === 'Credits spent').value, 15);
  assert.equal(r.summary.find(s => s.label === 'Cost per placement').value, null,
    'cost per placement null when 0 placements');
  closeDatabase();
});

test('playlisting: mix of accepted/rejected/pending → correct aggregates', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // 2 accepted, 1 rejected, 1 pending
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Track 1', datePitched: '2026-05-01', status: 'accepted', credits: 20 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Track 2', datePitched: '2026-05-05', status: 'accepted', credits: 30 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'apple', trackTitle: 'Track 3', datePitched: '2026-05-08', status: 'rejected', credits: 10 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'apple', trackTitle: 'Track 4', datePitched: '2026-05-10', status: 'pending', credits: 15 });

  const r = loadPlaylisting(A1);
  assert.equal(r.summary.find(s => s.label === 'Total pitched').value, 4, 'total = all rows');
  // accepted=2, resolved=3 (accepted+rejected); pending excluded from denominator
  const rate = r.summary.find(s => s.label === 'Acceptance rate');
  assert.ok(rate.value !== null, 'acceptance rate is not null when there are resolved pitches');
  // 2/3 * 100 = 66.666... rounded to one decimal = 66.7
  assert.equal(rate.value, 66.7, 'acceptance rate = accepted/(accepted+rejected) × 100, one decimal');
  assert.equal(rate.sub, '2 of 3 resolved', 'sub spells out the resolved denominator (U-3)');
  assert.equal(r.summary.find(s => s.label === 'Placements').value, 2, 'placements = count accepted');
  assert.equal(r.summary.find(s => s.label === 'Credits spent').value, 75, 'credits = Σ all credits');
  // costPerPlacement = 75 / 2 = 37.5
  assert.equal(r.summary.find(s => s.label === 'Cost per placement').value, 37.5);
  closeDatabase();
});

test('playlisting: 100% acceptance rate (all accepted, no rejected)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Track 1', datePitched: '2026-05-01', status: 'accepted', credits: 10 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Track 2', datePitched: '2026-05-02', status: 'accepted', credits: 10 });
  const r = loadPlaylisting(A1);
  assert.equal(r.summary.find(s => s.label === 'Acceptance rate').value, 100);
  assert.equal(r.summary.find(s => s.label === 'Acceptance rate').sub, '2 of 2 resolved');
  closeDatabase();
});

test('playlisting: 0% acceptance rate (all rejected, no accepted)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Track 1', datePitched: '2026-05-01', status: 'rejected', credits: 5 });
  const r = loadPlaylisting(A1);
  assert.equal(r.summary.find(s => s.label === 'Acceptance rate').value, 0, '0 accepted → 0.0 rate, not null');
  assert.equal(r.summary.find(s => s.label === 'Acceptance rate').sub, '0 of 1 resolved');
  assert.equal(r.summary.find(s => s.label === 'Placements').value, 0);
  assert.equal(r.summary.find(s => s.label === 'Cost per placement').value, null, 'no placements → null cost');
  closeDatabase();
});

test('playlisting: null credits rows count as 0 in credits spent', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Free Pitch', datePitched: '2026-05-01', status: 'accepted' });
  const r = loadPlaylisting(A1);
  assert.equal(r.summary.find(s => s.label === 'Credits spent').value, 0, 'null credits treated as 0');
  closeDatabase();
});

test('playlisting: zero credits is preserved (genuine 0 not dropped)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Zero Cost', datePitched: '2026-05-01', status: 'accepted', credits: 0 });
  const r = loadPlaylisting(A1);
  assert.equal(r.summary.find(s => s.label === 'Credits spent').value, 0, 'genuine 0 credits preserved');
  // DISP-6: cost-per-placement is computed over PAID placements only. A single
  // free (0-credit) acceptance has no paid placement, so CPP is null (honest
  // "no paid placements") rather than a misleading 0 that dilutes the metric.
  assert.equal(r.summary.find(s => s.label === 'Cost per placement').value, null, 'no paid placements → CPP null');
  closeDatabase();
});

test('playlisting: cost per placement counts paid placements only (DISP-6)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // One paid placement (10 credits) + three free Daily Playlists placements.
  upsertPitchSubmission({ accountId: A1, platformKey: 'groover', trackTitle: 'Paid', datePitched: '2026-05-01', status: 'accepted', credits: 10 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'dailyplaylists', curatorName: 'a', trackTitle: 'Free1', datePitched: '2026-05-02', status: 'accepted', credits: 0 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'dailyplaylists', curatorName: 'b', trackTitle: 'Free2', datePitched: '2026-05-03', status: 'accepted', credits: 0 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'dailyplaylists', curatorName: 'c', trackTitle: 'Free3', datePitched: '2026-05-04', status: 'accepted', credits: 0 });
  const r = loadPlaylisting(A1);
  // creditsSpent (10) ÷ paidPlacements (1) = 10 — NOT 10/4=2.5 diluted by free DP.
  assert.equal(r.summary.find(s => s.label === 'Cost per placement').value, 10, 'CPP over paid placements only');
  assert.equal(r.summary.find(s => s.label === 'Placements').value, 4, 'placements still counts all accepted');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Submission ordering: date_pitched DESC NULLS LAST, id DESC
// ---------------------------------------------------------------------------

test('playlisting: submissions ordered date_pitched DESC nulls last, then id DESC', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // Insert in a scrambled order; assert on sort after read.
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Earlier', datePitched: '2026-04-01', status: 'pending' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'apple', trackTitle: 'Later', datePitched: '2026-05-10', status: 'pending' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'amazon', trackTitle: 'No Date', datePitched: null, status: 'pending' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'pandora', trackTitle: 'Middle', datePitched: '2026-04-20', status: 'pending' });

  const r = loadPlaylisting(A1);
  const titles = r.submissions.map(s => s.trackTitle);
  // Expected: Later (2026-05-10), Middle (2026-04-20), Earlier (2026-04-01), No Date (null last)
  assert.deepEqual(titles, ['Later', 'Middle', 'Earlier', 'No Date'],
    'submissions ordered date_pitched DESC, null dates last');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Filters: distinct sorted statuses + platforms
// ---------------------------------------------------------------------------

test('playlisting: filters.statuses and filters.platforms contain distinct sorted values across ≥2 platforms', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'T1', datePitched: '2026-05-01', status: 'accepted', credits: 10 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'apple', trackTitle: 'T2', datePitched: '2026-05-02', status: 'rejected', credits: 5 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'T3', datePitched: '2026-05-03', status: 'pending', credits: 8 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'apple', trackTitle: 'T4', datePitched: '2026-05-04', status: 'accepted', credits: 12 });

  const r = loadPlaylisting(A1);
  // Statuses: accepted, pending, rejected — sorted alpha
  assert.deepEqual(r.filters.statuses, ['accepted', 'pending', 'rejected'],
    'statuses are distinct and sorted alphabetically');
  // Platforms: apple, spotify — sorted alpha
  assert.deepEqual(r.filters.platforms, ['apple', 'spotify'],
    'platforms are distinct and sorted alphabetically');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Isolation: submissions from a different account are NOT visible
// ---------------------------------------------------------------------------

test('playlisting: submissions are account-scoped (other account not visible)', () => {
  freshDb();
  const A2 = 'aaaaaaaa-0000-0000-0000-000000000pl2';
  upsertAccount({ id: A1, name: 'Artist One' });
  upsertAccount({ id: A2, name: 'Artist Two' });
  upsertPitchSubmission({ accountId: A2, platformKey: 'spotify', trackTitle: 'Other Track', datePitched: '2026-05-01', status: 'accepted', credits: 99 });

  const r = loadPlaylisting(A1);
  assert.equal(r.summary.find(s => s.label === 'Total pitched').value, 0, 'A1 sees none of A2\'s pitches');
  assert.deepEqual(r.submissions, []);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Oversized values: very large credits and counts
// ---------------------------------------------------------------------------

test('playlisting: oversized credits (large numbers) compute without overflow', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'spotify', trackTitle: 'Big1', datePitched: '2026-05-01', status: 'accepted', credits: 999999 });
  upsertPitchSubmission({ accountId: A1, platformKey: 'apple', trackTitle: 'Big2', datePitched: '2026-05-02', status: 'accepted', credits: 999999 });

  const r = loadPlaylisting(A1);
  assert.equal(r.summary.find(s => s.label === 'Credits spent').value, 1999998);
  assert.equal(r.summary.find(s => s.label === 'Cost per placement').value, 999999);
  assert.ok(Number.isFinite(r.summary.find(s => s.label === 'Acceptance rate').value),
    'acceptance rate is a finite number');
  closeDatabase();
});

// ─────────────────────────────────────────────────────────────────────────────
// WU-B6: pitch_submissions.source provenance in submissions[].
// Default is 'extension' for legacy rows; explicit values are returned as-is.
// ─────────────────────────────────────────────────────────────────────────────

test('playlisting WU-B6: source defaults to extension for legacy rows (no source param)', () => {
  // The write model default is 'extension' — so rows without an explicit source
  // arrive in the DB as 'extension'. The read model must surface that value.
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({
    accountId: A1,
    platformKey: 'groover',
    trackTitle: 'Legacy Track',
    datePitched: '2026-05-01',
    status: 'pending',
    // source intentionally omitted — write model defaults to 'extension'
  });

  const r = loadPlaylisting(A1);
  assert.equal(r.submissions.length, 1, 'one submission returned');
  assert.equal(r.submissions[0].source, 'extension',
    'legacy rows without source read back as extension');
});

test('playlisting WU-B6: explicit csv source is returned verbatim', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({
    accountId: A1,
    platformKey: 'submithub',
    trackTitle: 'CSV Track',
    datePitched: '2026-05-10',
    status: 'accepted',
    source: 'csv',
  });

  const r = loadPlaylisting(A1);
  assert.equal(r.submissions.length, 1);
  assert.equal(r.submissions[0].source, 'csv',
    'csv source returned verbatim — SubmitHub CSV import path');
});

test('playlisting WU-B6: explicit api source is returned verbatim', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({
    accountId: A1,
    platformKey: 'spotify',
    trackTitle: 'API Track',
    datePitched: '2026-05-20',
    status: 'pending',
    source: 'api',
  });

  const r = loadPlaylisting(A1);
  assert.equal(r.submissions.length, 1);
  assert.equal(r.submissions[0].source, 'api',
    'api source returned verbatim');
});

test('playlisting WU-B6: mixed sources in submissions — each row carries its own source', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({
    accountId: A1, platformKey: 'groover', trackTitle: 'Old Track',
    datePitched: '2026-04-01', status: 'rejected', source: 'extension',
  });
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', trackTitle: 'New Track',
    datePitched: '2026-05-15', status: 'accepted', source: 'csv',
  });

  const r = loadPlaylisting(A1);
  assert.equal(r.submissions.length, 2, 'two submissions returned');
  // Ordered date_pitched DESC, so new track (May) comes first.
  assert.equal(r.submissions[0].source, 'csv', 'newer CSV row has source=csv');
  assert.equal(r.submissions[1].source, 'extension', 'older extension row has source=extension');
});

test('playlisting WU-B6: empty account returns empty submissions (no source needed)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Empty Artist' });

  const r = loadPlaylisting(A1);
  assert.equal(r.submissions.length, 0, 'empty submissions array for account with no pitches');
});

// ---------------------------------------------------------------------------
// S1: SubmitHub sort — COALESCE(date_pitched, date_resolved) DESC, empty-both last
// ---------------------------------------------------------------------------

test('S1: SubmitHub rows sort by COALESCE(date_pitched, date_resolved) DESC', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // Row A: only date_resolved present (typical SubmitHub row).
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', trackTitle: 'Track A',
    datePitched: null, dateResolved: '2026-05-15', status: 'rejected',
    curatorName: 'Curator A',
  });
  // Row B: date_pitched present (uncommon, manually imported with a date).
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', trackTitle: 'Track B',
    datePitched: '2026-05-10', dateResolved: null, status: 'pending',
    curatorName: 'Curator B',
  });
  // Row C: neither date present → goes last.
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', trackTitle: 'Track C',
    datePitched: null, dateResolved: null, status: 'pending',
    curatorName: 'Curator C',
  });

  const r = loadPlaylisting(A1);
  assert.equal(r.submissions.length, 3);
  // Row A (resolved=2026-05-15) > Row B (pitched=2026-05-10) > Row C (no date).
  assert.equal(r.submissions[0].trackTitle, 'Track A', 'highest resolved date sorts first');
  assert.equal(r.submissions[1].trackTitle, 'Track B', 'date_pitched used when date_resolved absent');
  assert.equal(r.submissions[2].trackTitle, 'Track C', 'no-date row goes last');
});

test('S1: dateIsResolved true when date_pitched empty but date_resolved present', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', trackTitle: 'Resolved Track',
    datePitched: null, dateResolved: '2026-06-01', status: 'rejected',
    curatorName: 'Solo Curator',
  });
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', trackTitle: 'Pitched Track',
    datePitched: '2026-06-05', dateResolved: '2026-06-08', status: 'accepted',
    curatorName: 'Other Curator',
  });

  const r = loadPlaylisting(A1);
  const resolvedRow = r.submissions.find((s) => s.trackTitle === 'Resolved Track');
  const pitchedRow = r.submissions.find((s) => s.trackTitle === 'Pitched Track');
  assert.ok(resolvedRow, 'resolved-only row present');
  assert.equal(resolvedRow.dateIsResolved, true, 'dateIsResolved=true when no datePitched');
  assert.ok(pitchedRow, 'pitched row present');
  assert.equal(pitchedRow.dateIsResolved, false, 'dateIsResolved=false when datePitched is set');
});

// ---------------------------------------------------------------------------
// S2: per-song stats from pitch_song_stats surfaced in submithubStats.songStats
// ---------------------------------------------------------------------------

test('S2: submithubStats.songStats is populated from pitch_song_stats', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSongStats({
    accountId: A1,
    platformKey: 'submithub',
    slug: 'my-song',
    trackTitle: 'My Song',
    artistName: 'Artist',
    popularityScore: 42,
    popularityThreshold: 35,
    approvedCount: 3,
    approvalPct: 60,
    totalCredits: 10,
    refundedCredits: 1,
    recipients: 5,
    responses: 5,
    shared: 2,
    genres: ['Electronic', 'Indie'],
    capturedAt: '2026-06-01T00:00:00.000Z',
    source: 'passive',
  });

  const r = loadPlaylisting(A1);
  const shub = r.platformBreakdown.find((p) => p.platformKey === 'submithub');
  assert.ok(shub, 'submithub platform breakdown present');
  assert.ok(shub.stats, 'submithub stats object present');
  assert.ok(Array.isArray(shub.stats.songStats), 'songStats is an array');
  assert.equal(shub.stats.songStats.length, 1, 'one song stat row');
  const ss = shub.stats.songStats[0];
  assert.equal(ss.slug, 'my-song');
  assert.equal(ss.trackTitle, 'My Song');
  assert.equal(ss.popularityScore, 42);
  assert.equal(ss.popularityThreshold, 35);
  assert.equal(ss.approvedCount, 3);
  assert.equal(ss.approvalPct, 60);
  assert.equal(ss.totalCredits, 10);
  assert.equal(ss.refundedCredits, 1);
  assert.deepEqual(ss.genres, ['Electronic', 'Indie']);
});

test('S2: songStats is empty array when no pitch_song_stats rows exist', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // Insert artist stats to trigger the submithub block, but no song stats.
  upsertPitchArtistStats({
    accountId: A1, platformKey: 'submithub', artistName: 'Artist',
    songs: 5, approved: 2, approvalPct: 40,
    capturedAt: '2026-06-01T00:00:00.000Z', source: 'passive',
  });

  const r = loadPlaylisting(A1);
  const shub = r.platformBreakdown.find((p) => p.platformKey === 'submithub');
  assert.ok(shub, 'submithub breakdown present');
  assert.ok(shub.stats, 'submithub stats present');
  assert.ok(Array.isArray(shub.stats.songStats), 'songStats is always an array');
  assert.equal(shub.stats.songStats.length, 0, 'empty when no song stat rows');
});

// ---------------------------------------------------------------------------
// S4: listen duration surfaced from payload_json in SubmitHub rows
// ---------------------------------------------------------------------------

test('S4: listenSeconds and listenRaw surfaced from payload_json', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', trackTitle: 'Listened Track',
    datePitched: null, dateResolved: '2026-06-10', status: 'rejected',
    curatorName: 'Listen Curator',
    payload: { type: 'curator_response', listenSeconds: 73, listenRaw: '1:13' },
  });

  const r = loadPlaylisting(A1);
  assert.equal(r.submissions.length, 1);
  const sub = r.submissions[0];
  assert.equal(sub.listenSeconds, 73, 'listenSeconds surfaced from payload_json');
  assert.equal(sub.listenRaw, '1:13', 'listenRaw surfaced from payload_json');
});

test('S4: listenSeconds null when payload_json has no listen data', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', trackTitle: 'No Listen Track',
    datePitched: null, dateResolved: '2026-06-10', status: 'rejected',
    curatorName: 'No Listen Curator',
  });

  const r = loadPlaylisting(A1);
  assert.equal(r.submissions.length, 1);
  assert.equal(r.submissions[0].listenSeconds, null, 'listenSeconds null when absent');
  assert.equal(r.submissions[0].listenRaw, null, 'listenRaw null when absent');
});

test('S4: listenSeconds null when payload_json has non-numeric listenSeconds', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', trackTitle: 'Bad Listen Track',
    datePitched: null, dateResolved: '2026-06-10', status: 'rejected',
    curatorName: 'Bad Curator',
    payload: { listenSeconds: '73', listenRaw: '1:13' },
  });

  const r = loadPlaylisting(A1);
  assert.equal(r.submissions[0].listenSeconds, null, 'string listenSeconds coerced to null');
});
