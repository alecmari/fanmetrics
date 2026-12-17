'use strict';

// opt-w0r-r8-curators-clock-vm.test.js — r8-curators second repair round
// (2026-09-25 optimize-16 w0r). Regression + invariant tests for:
//   MUST-FIX 2  the pitch dataset clock is the NEWEST PITCH CAPTURE for the
//               artist (platformBreakdown capturedAt), folded with the rows'
//               own dates — never the wall clock and never only the newest
//               date_pitched. Every filterRows/applyFilter slice carries it,
//               the window note names it, and pitchAgeDays counts to it.
//   MUST-FIX 3  the misattribution block the pitching view-model carries
//               (loadPitchMisattribution → vm.misattribution): status,
//               per-row flags (byRowId), banner groups; 'unchecked' is never
//               read as "nothing flagged".
// Clone DB ground truth (scratchpad/profile/fanmetrics.sqlite, read-only):
//   Elias Thorne  — newest date_pitched 2026-07-10; newest pitch capture
//                 2026-07-16T15:49:41Z (Daily Playlists import; the same
//                 instant as his newest pitch_status_events row).
//   Delia Marsh — Groover rows 620–622 are Elias's "Middle of Nowhere".

const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');
const fs     = require('fs');

const ROOT = path.resolve(__dirname, '..');
const IDENTITY = path.join(ROOT, 'renderer', 'social', 'adapters', 'curator-identity.js');
const COMPUTE  = path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'compute.js');
const loadIdentity = () => import('file://' + IDENTITY);
const loadCompute  = () => import('file://' + COMPUTE);
const loadTitleKey = () => import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'title-key.js'));

function row(o = {}) {
  return {
    id: o.id,
    curator: o.curator ?? 'Curator',
    playlist: o.playlist ?? 'Playlist',
    playlistUrl: '',
    playlistSaves: null,
    platformKey: o.platformKey ?? 'dailyplaylists',
    platformName: 'Daily Playlists',
    statusKey: o.statusKey ?? 'pending',
    track: o.track ?? '',
    trackKey: o.trackKey ?? '',
    datePitched: o.datePitched ?? '—',
    dateResolved: o.dateResolved ?? null,
    feedback: '',
    creditsNum: null,
  };
}

// Elias-shaped: the newest pitch was sent 2026-07-10, the newest capture ran
// 2026-07-16. SubmitHub resolution text that cannot be parsed never counts.
const MAX_BREAKDOWN = [
  { platformKey: 'dailyplaylists', capturedAt: '2026-07-16T15:49:41.603Z' },
  { platformKey: 'submithub', capturedAt: '2026-06-16' },
  { platformKey: 'groover', isGhost: true },
];
function maxRows() {
  return [
    row({ id: 1, datePitched: '2026-07-10' }),
    row({ id: 2, datePitched: '2026-07-08' }),
    row({ id: 3, datePitched: '2026-07-01', statusKey: 'accepted', dateResolved: '2026-07-03' }),
    row({ id: 4, datePitched: '2026-04-01' }),
    row({ id: 5, platformKey: 'submithub', dateResolved: 'a year ago', statusKey: 'rejected' }),
  ];
}

// ── MUST-FIX 2: the clock is the newest pitch CAPTURE ────────────────────────

test('pitchesClockInfo: the newest pitch capture sets the clock (Elias: 2026-07-16, not the 2026-07-10 pitch date)', async () => {
  const { pitchesClockInfo, pitchCaptureTimes, pitchesDatasetClock } = await loadIdentity();
  const captureTimes = pitchCaptureTimes(MAX_BREAKDOWN);
  assert.deepEqual(captureTimes, ['2026-07-16T15:49:41.603Z', '2026-06-16'], 'ghost entries contribute nothing');
  const info = pitchesClockInfo(maxRows(), { captureTimes });
  assert.deepEqual(info, { asOf: '2026-07-16', basis: 'capture', newestCapture: '2026-07-16', newestRecord: '2026-07-10' });
  assert.equal(pitchesDatasetClock(maxRows(), { captureTimes }), '2026-07-16');
});

test('pitchesClockInfo: a row dated after the last capture wins (no negative ages), and with no capture the rows set it', async () => {
  const { pitchesClockInfo } = await loadIdentity();
  const logged = [...maxRows(), row({ id: 9, datePitched: '2026-07-20' })];
  assert.deepEqual(
    pitchesClockInfo(logged, { captureTimes: ['2026-07-16T15:49:41Z'] }),
    { asOf: '2026-07-20', basis: 'records', newestCapture: '2026-07-16', newestRecord: '2026-07-20' },
  );
  assert.equal(pitchesClockInfo(maxRows()).basis, 'records');
  assert.equal(pitchesClockInfo(maxRows()).asOf, '2026-07-10');
  // A resolution date counts too: a capture saw it.
  assert.equal(pitchesClockInfo([row({ id: 1, datePitched: '—', dateResolved: 'Oct 06, 2025', statusKey: 'accepted' })]).asOf, '2025-10-06');
  assert.deepEqual(pitchesClockInfo([row({ id: 1 })]), { asOf: null, basis: null, newestCapture: null, newestRecord: null });
  assert.equal(pitchesClockInfo([], { captureTimes: ['2026-07-13T16:09:00.061Z'] }).asOf, '2026-07-13', 'a capture alone is still a clock');
});

test('filterRows measures a window from the capture clock the adapter attaches to vm.submissions', async () => {
  const { filterRows, windowClockNote, windowUndatedNote, pitchesClockInfo, pitchCaptureTimes } = await loadCompute();
  const rows = maxRows();
  Object.defineProperty(rows, 'pitchesClock', {
    value: pitchesClockInfo(rows, { captureTimes: pitchCaptureTimes(MAX_BREAKDOWN) }),
    enumerable: false,
  });
  const w7 = filterRows(rows, { window: '7d' });
  // Cutoff 2026-07-09 (7 days before the 2026-07-16 capture). Measured from
  // the 2026-07-10 pitch date it would have been 2026-07-03 and kept id 2.
  assert.deepEqual(w7.map((r) => r.id), [1]);
  assert.equal(w7.datasetClockIso, '2026-07-16');
  assert.equal(w7.datasetClockBasis, 'capture');
  assert.equal(w7.undatedOutsideWindow, 1, 'the undated SubmitHub row is counted, not dropped');
  assert.equal(windowClockNote(w7), 'Last 7 days, counted back from 2026-07-16, the newest pitch capture — not from today');
  assert.equal(windowUndatedNote(w7), '1 pitch with no pitch date is left out of the last 7 days (counted back from 2026-07-16, the newest pitch capture)');
  assert.equal(windowClockNote(filterRows(rows, { window: 'all' })), null, "window 'all' has no window to explain");
});

test('filterRows: filter.clock is honoured, and the clock never falls behind the rows in the list', async () => {
  const { filterRows } = await loadCompute();
  const rows = maxRows();
  const w = filterRows(rows, { window: '28d', clock: { asOf: '2026-07-16', basis: 'capture', newestCapture: '2026-07-16' } });
  assert.equal(w.datasetClockIso, '2026-07-16');
  assert.deepEqual(w.map((r) => r.id), [1, 2, 3], 'cutoff 2026-06-18');
  const stale = filterRows(rows, { window: '7d', clock: { asOf: '2026-06-16', basis: 'capture', newestCapture: '2026-06-16' } });
  assert.equal(stale.datasetClockIso, '2026-07-10', 'an older capture than the newest row is folded up to the row date');
  assert.equal(stale.datasetClockBasis, 'records');
});

test('filterRows: no capture and no readable date → the window cannot be measured, and the note says so', async () => {
  const { filterRows, windowClockNote } = await loadCompute();
  const w = filterRows([row({ id: 1 }), row({ id: 2, datePitched: 'a year ago' })], { window: '90d' });
  assert.equal(w.length, 0);
  assert.equal(w.datasetClockIso, null);
  assert.equal(windowClockNote(w), 'Last 90 days can’t be measured: no pitch capture or pitch date on file');
});

test('applyFilter keeps the clock on sorted and quiet-curators slices, so an age chip can count to it', async () => {
  const { applyFilter, pitchAgeDays, pitchesClockInfo, pitchCaptureTimes } = await loadCompute();
  const rows = maxRows();
  Object.defineProperty(rows, 'pitchesClock', { value: pitchesClockInfo(rows, { captureTimes: pitchCaptureTimes(MAX_BREAKDOWN) }), enumerable: false });
  const sorted = applyFilter(rows, {}, { key: 'curator', dir: 'asc' });
  assert.equal(sorted.datasetClockIso, '2026-07-16');
  const quiet = applyFilter(rows, {}, { key: 'quiet-curators' });
  assert.equal(quiet.datasetClockIso, '2026-07-16');
  assert.equal(quiet.undatedStart, 3, '3 dated pending rows, then the undated group');
  const oldest = quiet[0];
  assert.equal(oldest.id, 4);
  assert.equal(pitchAgeDays(oldest.datePitched, quiet.datasetClockIso), 106, '2026-04-01 → 2026-07-16');
  assert.equal(pitchAgeDays(oldest.datePitched), null, 'no clock → null, never the wall clock');
});

test('invariant: the clock paths read no wall clock (no Date.now(), no zero-argument new Date())', async () => {
  const identity = await loadIdentity();
  const compute = await loadCompute();
  const fns = [
    identity.pitchesClockInfo, identity.pitchesDatasetClock, identity.newestPitchCapture, identity.pitchCaptureTimes,
    identity.daysBetweenIso, identity.addDaysIso,
    compute.filterRows, compute.pitchAgeDays, compute.windowClockNote, compute.windowUndatedNote, compute.applyFilter,
  ];
  for (const fn of fns) {
    const src = fn.toString();
    assert.ok(!/Date\.now\s*\(/.test(src), `${fn.name} reads Date.now()`);
    assert.ok(!/new Date\(\s*\)/.test(src), `${fn.name} reads new Date()`);
  }
  // resolvePitchesClock is module-private; check the compute.js source body of it too.
  const body = fs.readFileSync(COMPUTE, 'utf8');
  const start = body.indexOf('function resolvePitchesClock');
  const end = body.indexOf('export function filterRows');
  assert.ok(start > 0 && end > start);
  assert.ok(!/Date\.now|new Date\(\s*\)/.test(body.slice(start, end)));
});

// ── MUST-FIX 3: misattribution in the view-model ─────────────────────────────

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const KIT = '5e92973e-6893-41d2-92bf-581659f7343e';
const CATALOGS = {
  [MAX]: { releases: [{ title: 'Middle of Nowhere' }, { title: 'Middle of Nowhere - Single' }, { title: 'Amber Signal' }] },
  [KIT]: { releases: ['Release and Be Still', 'Long Way Round', "If I Don't Drift", 'Turn To Me'].map((title) => ({ title })) },
};
const WORKSPACE = [{ id: MAX, name: 'Elias Thorne' }, { id: KIT, name: 'Delia Marsh' }];

async function deliaRows() {
  const { trackKey } = await loadTitleKey();
  const k = (id, status, title) => row({ id, platformKey: 'groover', statusKey: status, track: title, trackKey: trackKey(title), datePitched: '2026-06-22' });
  return [
    k(620, 'accepted', 'Middle of Nowhere'), k(621, 'rejected', 'Middle of Nowhere'), k(622, 'rejected', 'Middle of Nowhere'),
    k(700, 'accepted', 'Long Way Round'),
  ];
}

test("loadPitchMisattribution: Delia's desk flags Elias Thorne's Middle of Nowhere rows, with per-row flags for the Log", async () => {
  const { loadPitchMisattribution } = await loadIdentity();
  const calls = [];
  const loadReleases = async (id) => { calls.push(id); return CATALOGS[id]; };
  const m = await loadPitchMisattribution({ accountId: KIT, submissions: await deliaRows(), workspaceArtists: WORKSPACE, loadReleases });
  assert.equal(m.status, 'checked');
  assert.equal(m.reason, null);
  assert.equal(m.checkedArtists, 1);
  assert.equal(m.count, 3);
  assert.deepEqual(m.flaggedIds, [620, 621, 622]);
  assert.equal(m.groups.length, 1);
  assert.equal(m.groups[0].text, '3 pitches look like Elias Thorne’s “Middle of Nowhere”');
  assert.deepEqual(m.byRowId[620], { matchedArtistId: MAX, matchedArtistName: 'Elias Thorne', track: 'Middle of Nowhere' });
  assert.equal(m.byRowId[700], undefined, "Delia's own song is not flagged");
  assert.deepEqual(calls.sort(), [KIT, MAX].sort(), 'reads only the local release lists of workspace artists');
});

test("loadPitchMisattribution: Elias's own desk is checked and clean (count 0 with status 'checked')", async () => {
  const { loadPitchMisattribution } = await loadIdentity();
  const { trackKey } = await loadTitleKey();
  const rows = [row({ id: 1, track: 'Middle of Nowhere', trackKey: trackKey('Middle of Nowhere') })];
  const m = await loadPitchMisattribution({ accountId: MAX, submissions: rows, workspaceArtists: WORKSPACE, loadReleases: async (id) => CATALOGS[id] });
  assert.equal(m.status, 'checked');
  assert.equal(m.count, 0);
  assert.deepEqual(m.byRowId, {});
});

test("loadPitchMisattribution: an unavailable check is 'unchecked' with its reason — never a silent 0", async () => {
  const { loadPitchMisattribution } = await loadIdentity();
  const rows = await deliaRows();
  const noReader = await loadPitchMisattribution({ accountId: KIT, submissions: rows, workspaceArtists: WORKSPACE });
  assert.equal(noReader.status, 'unchecked');
  assert.equal(noReader.reason, 'no-catalog-reader');
  const alone = await loadPitchMisattribution({ accountId: KIT, submissions: rows, workspaceArtists: [WORKSPACE[1]], loadReleases: async (id) => CATALOGS[id] });
  assert.equal(alone.reason, 'no-other-artists');
  const noRoster = await loadPitchMisattribution({ accountId: KIT, submissions: rows, loadReleases: async (id) => CATALOGS[id] });
  assert.equal(noRoster.reason, 'no-other-artists');
  const ownFails = await loadPitchMisattribution({ accountId: KIT, submissions: rows, workspaceArtists: WORKSPACE, loadReleases: async (id) => (id === KIT ? null : CATALOGS[id]) });
  assert.equal(ownFails.status, 'unchecked');
  assert.equal(ownFails.reason, 'catalog-read-failed');
  const throws = await loadPitchMisattribution({ accountId: KIT, submissions: rows, workspaceArtists: WORKSPACE, loadReleases: async () => { throw new Error('ipc down'); } });
  assert.equal(throws.status, 'unchecked');
  for (const m of [noReader, alone, ownFails, throws]) {
    assert.equal(m.count, 0);
    assert.deepEqual(m.flaggedIds, []);
  }
});

test('loadPitchMisattribution: one other artist failing to load does not hide flags from the ones that loaded', async () => {
  const { loadPitchMisattribution } = await loadIdentity();
  const third = { id: 'third', name: 'Third Artist' };
  const m = await loadPitchMisattribution({
    accountId: KIT,
    submissions: await deliaRows(),
    workspaceArtists: [...WORKSPACE, third],
    loadReleases: async (id) => { if (id === 'third') throw new Error('gone'); return CATALOGS[id]; },
  });
  assert.equal(m.status, 'checked');
  assert.equal(m.checkedArtists, 1, 'says how many other catalogs were actually compared');
  assert.equal(m.count, 3);
});

test('computeMisattribution (compute.js) returns the same view-model block shape', async () => {
  const { buildAttributionCatalog, misattributionModel } = await loadIdentity();
  const { computeMisattribution } = await loadCompute();
  const catalog = buildAttributionCatalog({ ownReleases: CATALOGS[KIT].releases, otherArtists: [{ id: MAX, name: 'Elias Thorne', releases: CATALOGS[MAX].releases }] });
  const rows = await deliaRows();
  const a = computeMisattribution(rows, catalog);
  const b = misattributionModel(rows, catalog);
  assert.deepEqual(a, b);
  assert.equal(a.status, 'checked');
  assert.deepEqual(Object.keys(a.byRowId).map(Number), [620, 621, 622]);
});

test('windowUndatedNote({ omitClock }) drops the clock parenthetical when the window note already names it', async () => {
  const { filterRows, windowUndatedNote } = await loadCompute();
  const w = filterRows(maxRows(), { window: '90d', clock: { asOf: '2026-07-16', basis: 'capture', newestCapture: '2026-07-16' } });
  assert.equal(windowUndatedNote(w, { omitClock: true }), '1 pitch with no pitch date is left out of the last 90 days');
});
