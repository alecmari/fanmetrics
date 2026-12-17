'use strict';

// opt-w0-8-curator-identity.test.js — regression tests for w0-8-curators
// (2026-09-24 optimize-16).
//
// Covers:
//   1. adapters/curator-identity.js: canonicalCuratorName, curatorIdentityKey,
//      parsePitchDate, latestPitchDate, rankCuratorsByAcceptance,
//      flagMisattributedRows, summarizeMisattribution — pure unit coverage.
//   2. screens/music/pitching/compute.js computeCuratorRollup: the tier-suffix
//      merge and the mixed-date-format lastInteraction fix, using a REAL
//      clone-derived fixture (Elias Thorne's Daily Playlists "Velvet Arcade
//      Music" curator, account a622d8bb-…, 5 plain rows + 6 "\nStandard"
//      rows — findings id music-pitch-curator-identity-split).

const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');

const ROOT = path.resolve(__dirname, '..');

async function loadIdentity() {
  return import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'curator-identity.js'));
}
async function loadCompute() {
  return import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'compute.js'));
}

let _id = 0;
function row(overrides = {}) {
  _id++;
  const statusKey = overrides.statusKey || 'pending';
  return {
    id: String(_id),
    curator: overrides.curator ?? 'Curator A',
    playlist: overrides.playlist ?? 'Playlist X',
    playlistUrl: overrides.playlistUrl ?? '',
    playlistSaves: overrides.playlistSaves ?? null,
    commentLink: overrides.commentLink ?? '',
    platformKey: overrides.platformKey ?? 'dailyplaylists',
    platformName: overrides.platformName ?? 'Daily Playlists',
    statusKey,
    statusLabel: statusKey === 'accepted' ? 'Accepted' : statusKey === 'rejected' ? 'Rejected' : 'Pending',
    statusTone: statusKey === 'accepted' ? 'pos' : statusKey === 'rejected' ? 'neg' : 'muted',
    track: overrides.track ?? 'My Song',
    trackKey: overrides.trackKey ?? 'my song',
    datePitched: overrides.datePitched ?? '2026-05-01',
    dateResolved: overrides.dateResolved ?? null,
    feedback: overrides.feedback ?? '',
    creditsNum: overrides.creditsNum ?? null,
    source: overrides.source ?? 'manual',
  };
}

// ── canonicalCuratorName / curatorIdentityKey ───────────────────────────────

test('canonicalCuratorName strips a tier suffix on the second line', async () => {
  const { canonicalCuratorName } = await loadIdentity();
  assert.equal(canonicalCuratorName('Velvet Arcade Music\nStandard'), 'Velvet Arcade Music');
  assert.equal(canonicalCuratorName('Velvet Arcade Music\r\nPremium'), 'Velvet Arcade Music');
  assert.equal(canonicalCuratorName('Velvet Arcade Music'), 'Velvet Arcade Music');
  assert.equal(canonicalCuratorName(''), '');
  assert.equal(canonicalCuratorName(null), '');
});

test('curatorIdentityKey merges tier-suffixed and plain names to the same key', async () => {
  const { curatorIdentityKey } = await loadIdentity();
  assert.equal(
    curatorIdentityKey('Velvet Arcade Music\nStandard'),
    curatorIdentityKey('Velvet Arcade Music'),
  );
  assert.equal(curatorIdentityKey('—'), '');
  assert.equal(curatorIdentityKey(''), '');
});

// ── parsePitchDate / latestPitchDate ────────────────────────────────────────

test('parsePitchDate handles ISO and SubmitHub "Mon DD, YYYY" text, and is honest about garbage', async () => {
  const { parsePitchDate } = await loadIdentity();
  assert.equal(parsePitchDate('2026-07-10'), '2026-07-10');
  assert.equal(parsePitchDate('2026-07-10T14:22:00Z'), '2026-07-10');
  assert.equal(parsePitchDate('Oct 06, 2025'), '2025-10-06');
  assert.equal(parsePitchDate('Sept. 3, 2025'), '2025-09-03');
  assert.equal(parsePitchDate('3 Oct 2025'), '2025-10-03');
  assert.equal(parsePitchDate('4 months ago'), null, 'relative text is honestly undated');
  assert.equal(parsePitchDate(''), null);
  assert.equal(parsePitchDate(null), null);
  assert.equal(parsePitchDate('Feb 30, 2025'), null, 'impossible date rejected, not rolled over');
});

test('latestPitchDate compares mixed formats chronologically, not lexically', async () => {
  const { latestPitchDate } = await loadIdentity();
  // "Oct 06, 2025" > "2026-01-01" as a raw string (O > digit), but 2026-01-01
  // is the later CALENDAR date — the bug this fixes.
  assert.equal(latestPitchDate('Oct 06, 2025', '2026-01-01'), '2026-01-01');
  assert.equal(latestPitchDate('2026-01-01', 'Oct 06, 2025'), '2026-01-01');
  // one side undated → the other wins.
  assert.equal(latestPitchDate('4 months ago', '2025-10-06'), '2025-10-06');
  // both undated → honestly null.
  assert.equal(latestPitchDate('4 months ago', ''), null);
});

// ── rankCuratorsByAcceptance ────────────────────────────────────────────────

test('rankCuratorsByAcceptance ranks by accepted desc, then largest saves, then recency', async () => {
  const { rankCuratorsByAcceptance } = await loadIdentity();
  const entries = [
    { curator: 'Low accept', accepted: 1, playlistSaves: 50000, lastInteraction: '2026-08-01' },
    { curator: 'Top accept', accepted: 5, playlistSaves: 1000, lastInteraction: '2026-01-01' },
    { curator: 'Tie accept, bigger saves', accepted: 1, playlistSaves: 90000, lastInteraction: '2026-01-01' },
  ];
  const ranked = rankCuratorsByAcceptance(entries);
  assert.equal(ranked[0].curator, 'Top accept', 'most acceptances wins regardless of saves');
  assert.equal(ranked[1].curator, 'Tie accept, bigger saves', 'tie on accepted broken by larger saves figure');
  assert.equal(ranked[2].curator, 'Low accept');
});

// ── flagMisattributedRows / summarizeMisattribution ─────────────────────────

test('flagMisattributedRows flags a row whose track matches another artist and not this one, never an undated row', async () => {
  const { flagMisattributedRows } = await loadIdentity();
  const rows = [
    row({ id: '620', trackKey: 'middle of nowhere', track: 'Middle of Nowhere', statusKey: 'accepted' }),
    row({ id: '621', trackKey: 'middle of nowhere', track: 'Middle of Nowhere', statusKey: 'rejected' }),
    row({ id: '900', trackKey: 'turn to me', track: 'Turn To Me', statusKey: 'accepted' }), // own catalog
    row({ id: '901', trackKey: '', track: '', statusKey: 'pending' }), // no track — never flagged
  ];
  const ownTrackKeys = new Set(['turn to me', 'long way home']);
  const otherCatalog = new Map([
    ['middle of nowhere', { artistId: 'a622', artistName: 'Elias Thorne' }],
  ]);
  const flagged = flagMisattributedRows(rows, { ownTrackKeys, otherCatalog });
  assert.equal(flagged.length, 2, 'both Middle of Nowhere rows flagged');
  assert.ok(flagged.every((f) => f.matchedArtistName === 'Elias Thorne'));
  assert.ok(!flagged.some((f) => f.row.id === '900'), 'own-catalog row never flagged');
  assert.ok(!flagged.some((f) => f.row.id === '901'), 'no-track row never flagged');
});

test('summarizeMisattribution rolls flagged rows into one line per artist+track', async () => {
  const { flagMisattributedRows, summarizeMisattribution } = await loadIdentity();
  const rows = [
    row({ id: '620', trackKey: 'middle of nowhere', track: 'Middle of Nowhere', statusKey: 'accepted' }),
    row({ id: '621', trackKey: 'middle of nowhere', track: 'Middle of Nowhere', statusKey: 'rejected' }),
    row({ id: '622', trackKey: 'middle of nowhere', track: 'Middle of Nowhere', statusKey: 'rejected' }),
  ];
  const otherCatalog = new Map([['middle of nowhere', { artistId: 'a622', artistName: 'Elias Thorne' }]]);
  const flagged = flagMisattributedRows(rows, { ownTrackKeys: new Set(), otherCatalog });
  const summary = summarizeMisattribution(flagged);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].count, 3, 'Delia Groover ground truth: 3 pitches for Elias\'s Middle of Nowhere');
  assert.equal(summary[0].matchedArtistName, 'Elias Thorne');
  assert.equal(summary[0].track, 'Middle of Nowhere');
});

test('summarizeMisattribution returns [] when nothing is flagged', async () => {
  const { summarizeMisattribution } = await loadIdentity();
  assert.deepEqual(summarizeMisattribution([]), []);
});

// ── computeCuratorRollup: tier-suffix merge (real clone-derived fixture) ────
//
// Ground truth (Elias Thorne, account a622d8bb-…, Daily Playlists,
// curator_name LIKE '%Velvet Arcade%', playlist "Pop Underground 2026"):
//   5 rows curator_name = 'Velvet Arcade Music' (all accepted)
//   6 rows curator_name = 'Velvet Arcade Music\nStandard' (all accepted)
// Before the fix: two rollup rows, 5 and 6 pitches/accepted.
// After the fix: one rollup row, 11 pitches, 11 accepted.

test('computeCuratorRollup merges the Daily Playlists tier-suffix split (Elias Thorne Velvet Arcade Music ground truth: 5 + 6 -> 11)', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const plain = Array.from({ length: 5 }, () => row({
    curator: 'Velvet Arcade Music', playlist: 'Pop Underground 2026', statusKey: 'accepted',
    datePitched: '2026-02-10', dateResolved: '2026-02-10',
  }));
  const tiered = Array.from({ length: 6 }, () => row({
    curator: 'Velvet Arcade Music\nStandard', playlist: 'Pop Underground 2026', statusKey: 'accepted',
    datePitched: '2026-07-10', dateResolved: '2026-07-10',
  }));
  const rollup = computeCuratorRollup([...plain, ...tiered]);
  const velvet = rollup.filter((c) => c.curator === 'Velvet Arcade Music');
  assert.equal(velvet.length, 1, 'ONE scorecard for Velvet Arcade Music, not two');
  assert.equal(velvet[0].pitches, 11);
  assert.equal(velvet[0].accepted, 11);
  assert.equal(velvet[0].curator, 'Velvet Arcade Music', 'display name never shows the tier suffix');
});

test('computeCuratorRollup lastInteraction compares mixed date formats correctly, not lexically', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const rows = [
    // SubmitHub-style resolved text that string-sorts ABOVE an ISO 2026 date
    // ("O" > "2" lexically) but is chronologically much earlier.
    row({ curator: 'X', playlist: 'P', statusKey: 'rejected', datePitched: '', dateResolved: 'Oct 06, 2025' }),
    row({ curator: 'X', playlist: 'P', statusKey: 'accepted', datePitched: '2026-01-15', dateResolved: '2026-01-15' }),
  ];
  const rollup = computeCuratorRollup(rows);
  assert.equal(rollup[0].lastInteraction, '2026-01-15', 'chronologically latest date wins, not the lexically largest string');
});

test('computeCuratorRollup: an undated row never corrupts the group lastInteraction (date unknown, not dropped)', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const rows = [
    row({ curator: 'Y', playlist: 'P', statusKey: 'pending', datePitched: '3 days ago', dateResolved: null }),
    row({ curator: 'Y', playlist: 'P', statusKey: 'accepted', datePitched: '2026-02-01', dateResolved: '2026-02-01' }),
  ];
  const rollup = computeCuratorRollup(rows);
  assert.equal(rollup[0].pitches, 2, 'the undated row still counts toward pitches — never dropped');
  assert.equal(rollup[0].lastInteraction, '2026-02-01', 'undated reading excluded from the max, not treated as latest or as 0');
});

// ── w0-8 repair round (2026-09-25 optimize-16 w0r, r8-curators MUST-FIX 2) ──
// The pitch dataset clock: pure calendar-day arithmetic, no wall clock.

test('daysBetweenIso: whole calendar days between two dates, UTC, no wall clock — null when either side is unreadable', async () => {
  const { daysBetweenIso } = await loadIdentity();
  assert.equal(daysBetweenIso('2026-07-01', '2026-07-10'), 9);
  assert.equal(daysBetweenIso('2026-07-10', '2026-07-01'), -9, 'signed: earlier "to" is negative');
  assert.equal(daysBetweenIso('Oct 06, 2025', '2026-07-10'), 277, 'both sides go through parsePitchDate first');
  assert.equal(daysBetweenIso('a year ago', '2026-07-10'), null);
  assert.equal(daysBetweenIso('2026-07-01', ''), null);
  assert.equal(daysBetweenIso(null, null), null);
});

test('addDaysIso: shifts a calendar date by N days (negative = earlier), UTC, no wall clock — null on an unreadable input', async () => {
  const { addDaysIso } = await loadIdentity();
  assert.equal(addDaysIso('2026-07-10', -90), '2026-04-11');
  assert.equal(addDaysIso('2026-07-10', -7), '2026-07-03');
  assert.equal(addDaysIso('2026-01-01', -1), '2025-12-31', 'crosses a year boundary correctly');
  assert.equal(addDaysIso('a year ago', -7), null);
  assert.equal(addDaysIso('2026-07-10', NaN), null);
});

test('pitchesDatasetClock is re-exported from compute.js and agrees with the adapter’s own', async () => {
  const identity = await loadIdentity();
  const compute = await loadCompute();
  assert.equal(compute.pitchesDatasetClock, identity.pitchesDatasetClock, 'same function, one source of truth');
});
