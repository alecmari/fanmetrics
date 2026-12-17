'use strict';

// opt-w0-8-curators-fixround.test.js — w0-8-curators fix round
// (2026-09-25 optimize-16). Regression tests for the verifier's five gaps:
//   1. quiet-curators never ranks an undated pending pitch by a guessed age —
//      undated rows form their own "Pitched: date unknown" group.
//   2. a date window never drops undated pitches silently — filterRows counts
//      them (undatedOutsideWindow) and windowUndatedNote says so.
//   3. computeCuratorRollup ranks by acceptances (one ranking everywhere).
//   4. misattributed rows are exposed as a banner-ready model
//      (computeMisattribution + buildAttributionCatalog).
//   5. one curator identity also merges SubmitHub slug spellings
//      ("tobias-ahlers" = "Tobias Ahlers") and rows sharing a playlist URL.
// Fixtures are copied from the clone DB (pitch_submissions / releases).

const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');

const ROOT = path.resolve(__dirname, '..');
const loadIdentity = () => import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'curator-identity.js'));
const loadCompute  = () => import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'compute.js'));
const loadTitleKey = () => import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'title-key.js'));

// Mapped-row shape (screens/music/pitching/adapter.js mapSubmission).
function row(o = {}) {
  return {
    id: o.id,
    curator: o.curator ?? '—',
    playlist: o.playlist ?? '—',
    playlistUrl: o.playlistUrl ?? '',
    playlistSaves: o.playlistSaves ?? null,
    platformKey: o.platformKey ?? 'submithub',
    platformName: o.platformName ?? 'SubmitHub',
    statusKey: o.statusKey ?? 'pending',
    track: o.track ?? '',
    trackKey: o.trackKey ?? '',
    datePitched: o.datePitched ?? '—',
    dateResolved: o.dateResolved ?? null,
    feedback: '',
    creditsNum: null,
  };
}

// ── 1. quiet-curators: "date unknown" group ──────────────────────────────────
// Clone DB: Elias's pending pitches = 8 Daily Playlists rows dated 2026-05-27 …
// 2026-07-10 plus 12 SubmitHub rows with an EMPTY date_pitched (ids 38–40,
// 303, 317, 333, 336–341). The old raw-string sort put the 12 after
// 2026-07-10 — ranked as the newest.

test('quiet-curators: undated pending pitches form their own group after the dated ones, never sorted as newest', async () => {
  const { applyFilter, groupQuietCurators } = await loadCompute();
  const rows = [
    row({ id: 38, statusKey: 'pending', track: 'Middle of Nowhere (Old Band Cover)' }),
    row({ id: 303, curator: 'Al@GreenDoorArtists', statusKey: 'pending', dateResolved: '4 months ago' }),
    row({ id: 900, curator: 'DP A', platformKey: 'dailyplaylists', statusKey: 'pending', datePitched: '2026-07-10' }),
    row({ id: 901, curator: 'DP B', platformKey: 'dailyplaylists', statusKey: 'pending', datePitched: '2026-05-27' }),
    row({ id: 902, curator: 'DP C', platformKey: 'dailyplaylists', statusKey: 'accepted', datePitched: '2026-04-01' }),
    // A text date is placed by its calendar day, not by "O" > "2".
    row({ id: 903, curator: 'Text date', statusKey: 'pending', datePitched: 'Oct 06, 2025' }),
  ];
  const out = applyFilter(rows, {}, { key: 'quiet-curators', dir: 'asc' });
  assert.deepEqual(out.map((r) => r.id), [903, 901, 900, 38, 303], 'dated oldest-first, then the undated group');
  assert.equal(out.undatedStart, 3, 'the undated group starts after the 3 dated rows');
  assert.ok(out.slice(3).every((r) => r.pitchDateUnknown === true), 'undated rows are flagged pitchDateUnknown');
  assert.ok(out.slice(0, 3).every((r) => !r.pitchDateUnknown), 'dated rows are not flagged');
  assert.ok(!out.some((r) => r.id === 902), 'accepted rows are not follow-ups');

  const g = groupQuietCurators(rows);
  assert.equal(g.undatedLabel, 'Pitched: date unknown');
  assert.equal(g.dated.length, 3);
  assert.equal(g.undated.length, 2, 'undated rows stay in the data, never dropped');
  assert.equal(rows[0].pitchDateUnknown, undefined, 'input rows are never mutated');
});

test('pitchDateLabel says "Date unknown" for a missing or unreadable pitch date, never a guessed date', async () => {
  const { pitchDateLabel, PITCH_DATE_UNKNOWN_LABEL } = await loadIdentity();
  assert.equal(PITCH_DATE_UNKNOWN_LABEL, 'Date unknown');
  assert.equal(pitchDateLabel('—'), 'Date unknown');
  assert.equal(pitchDateLabel(''), 'Date unknown');
  assert.equal(pitchDateLabel('a year ago'), 'Date unknown');
  assert.equal(pitchDateLabel('2026-06-22'), '2026-06-22');
  assert.equal(pitchDateLabel('Oct 06, 2025'), '2025-10-06');
});

// w0-8 repair round (2026-09-25 optimize-16 w0r, r8-curators MUST-FIX 2):
// pitchAgeDays now measures against an explicit `asOf` (the pitch dataset
// clock), never the wall clock — updated from the original single-argument
// assertions, which relied on `new Date()` inside pitchAgeDays itself.
test('pitchAgeDays: an unreadable pitch date has no age (null), a text date is read by its calendar day, and age is measured against the supplied dataset clock — never the wall clock', async () => {
  const { pitchAgeDays } = await loadCompute();
  assert.equal(pitchAgeDays('a year ago', '2026-07-10'), null);
  assert.equal(pitchAgeDays('—', '2026-07-10'), null);
  assert.equal(pitchAgeDays('Oct 06, 2025', '2026-07-10'), 277, 'Oct 06, 2025 to the supplied clock date');
  assert.equal(pitchAgeDays('2026-06-30', '2026-07-10'), 10, '10 days before the clock date');
  assert.equal(pitchAgeDays('2026-06-30'), null, 'no dataset-clock date supplied → null, never new Date()');
  assert.equal(pitchAgeDays('2026-06-30', 'not a date'), null, 'an unparseable clock is also honestly null');
});

test('pitchesDatasetClock: the newest parseable datePitched among the rows, never the wall clock', async () => {
  const { pitchesDatasetClock } = await loadCompute();
  assert.equal(pitchesDatasetClock([
    row({ id: 1, datePitched: '2026-05-01' }),
    row({ id: 2, datePitched: '2026-07-10' }),
    row({ id: 3, datePitched: 'a year ago' }), // unparseable — ignored, not treated as newest
    row({ id: 4, datePitched: '—' }),
  ]), '2026-07-10');
  assert.equal(pitchesDatasetClock([row({ id: 5, datePitched: '—' })]), null, 'no readable date anywhere → null, not a guess');
  assert.equal(pitchesDatasetClock([]), null);
});

// ── 2. date window: undated rows are counted, not silently dropped ───────────
// Clone DB: Elias has 70 SubmitHub rows, every one with an empty date_pitched.
// The 90d window used to drop all 70 with no trace.

// w0-8 repair round (2026-09-25 optimize-16 w0r, r8-curators MUST-FIX 2): the
// window cutoff is now measured from the PITCH DATASET CLOCK (the newest
// parseable datePitched in the set — here, id 1's '2026-07-10'), never
// `new Date()`. Fixture dates are fixed calendar dates rather than
// wall-clock-relative offsets, so the test is deterministic regardless of
// what day it runs, and windowUndatedNote's text now names the clock date it
// measured from.
test('filterRows counts undated rows a date window leaves out, and windowUndatedNote states it and the dataset clock it used', async () => {
  const { filterRows, windowUndatedNote } = await loadCompute();
  const rows = [
    ...Array.from({ length: 70 }, (_, i) => row({ id: 1000 + i, curator: `SH ${i}`, dateResolved: 'Oct 06, 2025' })),
    row({ id: 1, platformKey: 'dailyplaylists', datePitched: '2026-07-10' }), // the dataset clock: the newest datePitched here
    row({ id: 2, platformKey: 'dailyplaylists', datePitched: '2025-12-23' }), // well outside the 90d window measured from the clock
  ];
  const w = filterRows(rows, { window: '90d' });
  assert.deepEqual(w.map((r) => r.id), [1], 'only the dated row inside the window is kept');
  assert.equal(w.undatedOutsideWindow, 70, 'all 70 undated rows are counted');
  assert.equal(w.datasetClockIso, '2026-07-10', 'the clock is the newest datePitched in the set, not real-world today');
  // 2026-09-25 optimize-16 w0r (r8 second repair): the note names the clock
  // AND its basis. No capture time reaches filterRows here, so the basis is
  // the rows' own newest date ('the newest pitch date on file').
  assert.equal(
    windowUndatedNote(w),
    '70 pitches with no pitch date are left out of the last 90 days (counted back from 2026-07-10, the newest pitch date on file)',
  );
  assert.equal(Object.keys(w).length, 1, 'the count is non-enumerable — the array still reads as plain rows');

  // Other filters apply first: only undated rows that matched them are counted.
  const dp = filterRows(rows, { window: '90d', platform: 'dailyplaylists' });
  assert.equal(dp.undatedOutsideWindow, 0);
  assert.equal(windowUndatedNote(dp), null, 'nothing left out → no note');

  const all = filterRows(rows, { window: 'all' });
  assert.equal(all.length, 72, "window 'all' keeps every row, dated or not");
  assert.equal(all.undatedOutsideWindow, 0);
  // 2026-09-25 optimize-16 w0r (r8 second repair): every slice now carries
  // the clock, window 'all' included, so kanban ages and age chips can read
  // it off the slice they hold (was: null for 'all').
  assert.equal(all.datasetClockIso, '2026-07-10', "window 'all' still carries the dataset clock for ages");
});

test('filterRows places a text pitch date by its calendar day (it no longer passes every window)', async () => {
  const { filterRows } = await loadCompute();
  const w = filterRows([
    row({ id: 1, datePitched: 'Oct 06, 2020' }),
    row({ id: 2, datePitched: '2026-07-10' }), // sets the dataset clock
  ], { window: '7d' });
  assert.deepEqual(w.map((r) => r.id), [2], '"Oct 06, 2020" is far outside a 7-day window measured from the clock');
  assert.equal(w.undatedOutsideWindow, 0, 'both rows are dated, so neither is counted as undated');
});

test('filterRows: a window with NO readable pitch date anywhere in the set excludes every row honestly, rather than showing all of them', async () => {
  const { filterRows, windowUndatedNote } = await loadCompute();
  const rows = [row({ id: 1, datePitched: '—' }), row({ id: 2, datePitched: 'a year ago' })];
  const w = filterRows(rows, { window: '90d' });
  assert.equal(w.length, 0, 'no clock can be derived, so no row can be verified inside the window');
  assert.equal(w.undatedOutsideWindow, 2);
  assert.equal(w.datasetClockIso, null);
  assert.equal(
    windowUndatedNote(w),
    '2 pitches with no pitch date are left out of the last 90 days',
    'no clock date to name, but the count is still stated',
  );
});

// ── 2b. grouping bug: anonymous rows never collide under 'name:||' ──────────
// w0-8 repair round (2026-09-25 optimize-16 w0r, r8-curators MUST-FIX 1).
// Verifier repro (scratchpad/W0-RESULT-FULL.json, w0-8-curators.verify.issues
// [0]): rows with NO curator and NO playlist all shared the key 'name:||', so
// if one of them also carried a playlistUrl matching a NAMED curator's row,
// union-find credited every anonymous row to that curator with no alias
// shown. Fixed: each nameless+playlistless row gets an identity from its own
// pitch row id, so it can still merge through a REAL shared signal (a shared
// playlistUrl) but never through the fabricated shared "no name" key.

test('computeCuratorRollup: anonymous rows (no curator, no playlist) never merge with a named curator just because ANOTHER anonymous row happens to share that curator’s playlist URL', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const urlX = 'https://www.submithub.com/playlist/sharedX';
  const rows = [
    row({ id: 1, curator: '—', playlist: '—', playlistUrl: '' }),               // anon, no URL
    row({ id: 2, curator: '—', playlist: '—', playlistUrl: '' }),               // anon, no URL — must NOT merge with id 1
    row({ id: 3, curator: '—', playlist: '—', playlistUrl: urlX }),             // anon, but shares Alice's URL
    row({ id: 4, curator: 'Alice', playlist: 'Alice Mix', playlistUrl: urlX, statusKey: 'accepted' }),
  ];
  const out = computeCuratorRollup(rows);
  // Before the fix: one entry, {curator:'Alice', pitches:4, accepted:1, aliases:[]}.
  const alice = out.find((e) => e.curator === 'Alice');
  assert.ok(alice, 'Alice still has her own entry');
  assert.equal(alice.pitches, 2, 'Alice only gains the row that shares her actual playlist URL (id 3), not every anonymous row');
  assert.equal(alice.accepted, 1);
  const anonEntries = out.filter((e) => e.curator === '—');
  assert.equal(anonEntries.length, 2, 'the two URL-less anonymous rows (id 1, id 2) are two SEPARATE entries, never merged with each other or with Alice');
  assert.ok(anonEntries.every((e) => e.pitches === 1));
  const totalPitches = out.reduce((n, e) => n + e.pitches, 0);
  assert.equal(totalPitches, 4, 'no row is lost or double-counted');
});

test('computeCuratorRollup: two anonymous rows that share the SAME playlist URL still merge — the fix removes a false link, not a real one', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const url = 'https://www.submithub.com/playlist/anonShared';
  const rows = [
    row({ id: 1, curator: '—', playlist: '—', playlistUrl: url, statusKey: 'accepted' }),
    row({ id: 2, curator: '—', playlist: '—', playlistUrl: url, statusKey: 'rejected' }),
  ];
  const out = computeCuratorRollup(rows);
  assert.equal(out.length, 1, 'a real shared URL is still a real link');
  assert.equal(out[0].pitches, 2);
  assert.equal(out[0].accepted, 1);
});

// ── 3. one ranking: acceptances ──────────────────────────────────────────────

test('computeCuratorRollup ranks by acceptances, not by rate or pitch count (Velvet Arcade Music 11/11 above a 1/1 curator)', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const velvet = Array.from({ length: 11 }, (_, i) => row({
    id: 100 + i, platformKey: 'dailyplaylists', curator: i < 5 ? 'Velvet Arcade Music' : 'Velvet Arcade Music\nStandard',
    playlist: 'Pop Underground 2026', playlistSaves: 14470, statusKey: 'accepted', datePitched: '2026-07-10',
  }));
  const oneForOne = row({ id: 200, curator: 'Small Curator', playlist: 'Tiny', statusKey: 'accepted', datePitched: '2026-08-01' });
  const busy = Array.from({ length: 15 }, (_, i) => row({ id: 300 + i, curator: 'Busy Curator', playlist: 'Busy', statusKey: i < 2 ? 'accepted' : 'rejected', datePitched: '2026-08-01' }));
  const out = computeCuratorRollup([oneForOne, ...busy, ...velvet]);
  assert.deepEqual(out.map((e) => e.curator), ['Velvet Arcade Music', 'Busy Curator', 'Small Curator']);
  assert.equal(out[0].largestPlacedSaves, 14470);
});

test('rankCuratorsByAcceptance breaks an acceptance tie on the largest figure PLACED, and an absent figure ranks below a real one', async () => {
  const { rankCuratorsByAcceptance } = await loadIdentity();
  const out = rankCuratorsByAcceptance([
    { curator: 'No figure', accepted: 2, largestPlacedSaves: null, playlistSaves: 999999, lastInteraction: '2026-09-01' },
    { curator: 'Placed 500', accepted: 2, largestPlacedSaves: 500, playlistSaves: 10, lastInteraction: '2026-01-01' },
    { curator: 'Placed 0', accepted: 2, largestPlacedSaves: 0, lastInteraction: '2026-01-01' },
  ]);
  assert.deepEqual(out.map((e) => e.curator), ['Placed 500', 'Placed 0', 'No figure']);
});

// ── 4. misattribution model ──────────────────────────────────────────────────
// Clone DB: Delia Marsh's only Groover rows, ids 620–622 (2026-06-22, 1
// accepted + 2 rejected), are for "Middle of Nowhere", a release only Elias
// Thorne's account holds ("Middle of Nowhere", "Middle of Nowhere - Single").

test("computeMisattribution flags Delia's 3 Groover rows as Elias Thorne's Middle of Nowhere (clone ground truth), and Elias's own rows are clean", async () => {
  const { buildAttributionCatalog } = await loadIdentity();
  const { computeMisattribution, withoutMisattributed } = await loadCompute();
  const { trackKey } = await loadTitleKey();
  const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
  const KIT = '5e92973e-6893-41d2-92bf-581659f7343e';
  const deliaReleases = ['Release and Be Still', 'Long Way Round', "If I Don't Drift", 'Turn To Me', "Quill of the 44's (Live)"].map((title) => ({ title }));
  const maxReleases = [{ title: 'Middle of Nowhere' }, { title: 'Middle of Nowhere - Single' }, { title: 'Amber Signal' }];
  const k = (id, status, title, pl = 'groover') => row({ id, platformKey: pl, statusKey: status, track: title, trackKey: trackKey(title), datePitched: '2026-06-22' });
  const deliaRows = [
    k(620, 'accepted', 'Middle of Nowhere'), k(621, 'rejected', 'Middle of Nowhere'), k(622, 'rejected', 'Middle of Nowhere'),
    k(234, 'rejected', 'Gilded Hour', 'dailyplaylists'),
    k(700, 'accepted', 'Turn To Me', 'dailyplaylists'),
    row({ id: 701, statusKey: 'pending' }), // no track recorded — never flagged
  ];

  const catalog = buildAttributionCatalog({ ownReleases: deliaReleases, otherArtists: [{ id: MAX, name: 'Elias Thorne', releases: maxReleases }] });
  const m = computeMisattribution(deliaRows, catalog);
  assert.equal(m.count, 3);
  assert.deepEqual(m.flaggedIds, [620, 621, 622]);
  assert.equal(m.groups.length, 1);
  assert.equal(m.groups[0].matchedArtistId, MAX);
  assert.equal(m.groups[0].text, '3 pitches look like Elias Thorne’s “Middle of Nowhere”');

  const ex = withoutMisattributed(deliaRows, m);
  assert.equal(ex.excluded, 3);
  assert.equal(ex.rows.length, 3);
  assert.equal(ex.note, 'Leaves out 3 pitches that look like another artist’s song');

  const maxRows = [k(38, 'pending', 'Middle of Nowhere (Old Band Cover)', 'submithub'), k(4, 'rejected', 'Amber Signal', 'submithub')];
  const maxCatalog = buildAttributionCatalog({ ownReleases: maxReleases, otherArtists: [{ id: KIT, name: 'Delia Marsh', releases: deliaReleases }] });
  assert.equal(computeMisattribution(maxRows, maxCatalog).count, 0, "Elias's own songs are never flagged");
  assert.deepEqual(withoutMisattributed(maxRows, computeMisattribution(maxRows, maxCatalog)), { rows: maxRows, excluded: 0, note: null });
});

test('buildAttributionCatalog never flags a title both artists hold', async () => {
  const { buildAttributionCatalog } = await loadIdentity();
  const c = buildAttributionCatalog({
    ownReleases: [{ title: 'Shared Song' }],
    otherArtists: [{ id: 'x', name: 'Other', releases: [{ title: 'Shared Song' }, { title: 'Theirs' }] }],
  });
  assert.ok(c.ownTrackKeys.has('shared song'));
  assert.ok(!c.otherCatalog.has('shared song'));
  assert.deepEqual(c.otherCatalog.get('theirs'), { artistId: 'x', artistName: 'Other' });
});

// ── 5. one curator identity: slug spellings + shared playlist URL ────────────
// Clone DB (Elias, SubmitHub): ids 15, 299, 322 "Tobias Ahlers" / "Mood : Love"
// and id 305 "tobias-ahlers" / "Spotify", 305 sharing 299's playlist URL.
// Before: two rollup entries ("Tobias Ahlers" 3, "tobias-ahlers" 1).

test('computeCuratorRollup merges the SubmitHub slug spelling into one curator (Tobias Ahlers: 3 + 1 -> 4)', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const url = 'https://www.submithub.com/playlist/grHF6Anfmg64xYLJVsGe78';
  const rows = [
    row({ id: 15, curator: 'Tobias Ahlers', playlist: 'Mood : Love', playlistUrl: 'https://www.submithub.com/playlist/XYZ', playlistSaves: 90886, statusKey: 'accepted', dateResolved: 'Oct 06, 2025', track: 'Amber Signal', trackKey: 'amber signal' }),
    row({ id: 299, curator: 'Tobias Ahlers', playlist: 'Mood : Love', playlistUrl: url, playlistSaves: 91038, statusKey: 'accepted', dateResolved: 'Oct 06, 2025', track: 'Amber Signal', trackKey: 'amber signal' }),
    row({ id: 305, curator: 'tobias-ahlers', playlist: 'Spotify', playlistUrl: url, statusKey: 'accepted', dateResolved: 'Oct 06, 2025' }),
    row({ id: 322, curator: 'Tobias Ahlers', playlist: 'Mood : Love', playlistUrl: url, playlistSaves: 91038, statusKey: 'accepted', dateResolved: 'Oct 06, 2025' }),
  ];
  const out = computeCuratorRollup(rows);
  assert.equal(out.length, 1, 'one curator, not two');
  assert.equal(out[0].curator, 'Tobias Ahlers', 'the human spelling is displayed');
  assert.deepEqual(out[0].aliases, ['tobias-ahlers'], 'the slug spelling is listed, never hidden');
  assert.equal(out[0].playlist, 'Mood : Love', 'a real playlist title beats the "Spotify" placeholder');
  assert.equal(out[0].pitches, 4);
  assert.equal(out[0].accepted, 4);
  assert.equal(out[0].largestPlacedSaves, 91038);
  assert.equal(out[0].lastInteraction, '2025-10-06');
});

test('curatorIdentityKey folds slug, apostrophe, case and emoji differences; symbol-only names keep their own key', async () => {
  const { curatorIdentityKey, isSlugCuratorName } = await loadIdentity();
  assert.equal(curatorIdentityKey('the-engagement-land'), curatorIdentityKey('The Engagement Land'));
  assert.equal(curatorIdentityKey('dons-tunes'), curatorIdentityKey("Don's Tunes"));
  assert.equal(curatorIdentityKey('Music Victory 🎶✌'), curatorIdentityKey('Music Victory'));
  assert.equal(curatorIdentityKey('Monnison\nStandard'), curatorIdentityKey('Monnison'));
  assert.notEqual(curatorIdentityKey('🎶'), '', 'a symbol-only name is not merged with "no curator"');
  assert.ok(isSlugCuratorName('tobias-ahlers'));
  assert.ok(!isSlugCuratorName('Tobias Ahlers'));
  assert.ok(!isSlugCuratorName('monnison'), 'a single lowercase word is not a slug');
});

test('computeCuratorRollup: rows with no readable date are counted as undatedPitches, never dropped', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const out = computeCuratorRollup([
    row({ id: 317, curator: 'playlistsubs-2', statusKey: 'pending', dateResolved: 'a year ago' }),
    row({ id: 333, curator: 'PlaylistSubs', statusKey: 'pending', dateResolved: 'a year ago' }),
  ]);
  const total = out.reduce((n, e) => n + e.pitches, 0);
  assert.equal(total, 2);
  assert.ok(out.every((e) => e.lastInteraction === null && e.undatedPitches === e.pitches));
});
