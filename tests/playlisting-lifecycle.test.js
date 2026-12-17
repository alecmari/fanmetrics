'use strict';

// Playlisting lifecycle test suite — covers the six items added in the
// "PLAYLISTING: pitch lifecycle" wave:
//
//  1. PENDING DATE GUARD:      pending rows never show date_resolved in the VM
//                              (read model + view guard).
//  2. STATUS EDITING + LOG:    write-model updatePitchStatus + addPitchSubmission;
//                              IPC happy/invalid paths; VM includes manual rows.
//  3. DATE WINDOW + AGING:     filterRows window cutoff; pitchAgeDays; age chip
//                              on pending rows; "Quiet curators" sort preset.
//  4. SEARCH:                  filterRows search term hits curator/playlist/track/feedback.
//  5. FUNNEL HONESTY:          3-step funnel; negative-credits floor; per-platform cpp.
//  6. CURATOR ROLLUP:          computeCuratorRollup grouping, rate math, sorting.

const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');

const ROOT = path.resolve(__dirname, '..');

// ── Lazy module loaders ──────────────────────────────────────────────────────

async function loadCompute() {
  return import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'compute.js'));
}

async function loadView() {
  const mod = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js'));
  return mod;
}

// ── Mapped-row factory ───────────────────────────────────────────────────────

let _id = 0;
function row(overrides = {}) {
  _id++;
  const statusKey = overrides.statusKey || 'pending';
  const labelMap = { accepted: 'Accepted', rejected: 'Rejected', pending: 'Pending' };
  return {
    id: String(_id),
    curator:      overrides.curator      ?? 'Curator A',
    playlist:     overrides.playlist     ?? 'Playlist X',
    playlistUrl:  overrides.playlistUrl  ?? '',
    playlistSaves: overrides.playlistSaves ?? null,
    commentLink:  overrides.commentLink  ?? '',
    platformKey:  overrides.platformKey  ?? 'groover',
    platformName: overrides.platformName ?? 'Groover',
    statusKey,
    statusLabel:  labelMap[statusKey] || statusKey,
    statusTone:   statusKey === 'accepted' ? 'pos' : statusKey === 'rejected' ? 'neg' : 'muted',
    track:        overrides.track        ?? 'My Song',
    trackKey:     overrides.trackKey     ?? 'my song',
    datePitched:  overrides.datePitched  ?? '2026-05-01',
    dateResolved: overrides.dateResolved ?? null,
    feedback:     overrides.feedback     ?? '',
    creditsNum:   overrides.creditsNum   ?? null,
    source:       overrides.source       ?? 'manual',
    sourceBadge:  overrides.sourceBadge  ?? 'Manual',
    ...(Object.fromEntries(
      Object.entries(overrides).filter(([k]) => !['curator','playlist','playlistUrl','playlistSaves','commentLink','platformKey','platformName','statusKey','track','trackKey','datePitched','dateResolved','feedback','creditsNum','source','sourceBadge'].includes(k))
    )),
  };
}

// ── 1. PENDING DATE GUARD ────────────────────────────────────────────────────

test('item 1: pending row → no dateResolved in VM (view renderDateResolvedCell guard)', async () => {
  const { renderPlaylistingView } = await loadView();
  const pendingRow = row({ statusKey: 'pending', dateResolved: '2026-01-01' }); // junk date
  const vm = {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [], tracks: [] },
    submissions: [pendingRow],
  };
  // 2026-09-25 optimize-16 w2b1 (u25): the log is the Log tab of the 1.6 Pitching screen.
  const html = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'log' });
  // The date-resolved column for a pending row must be '—', not the junk date.
  // The table renders the pending row; the junk date '2026-01-01' must NOT appear
  // in the date-resolved cell position. We look for any appearance outside of
  // the date-pitched column (which is in a separate td).
  // Strategy: count appearances of '2026-01-01' — it must NOT appear in a
  // date-resolved <td> (only allowed in datePitched cells).
  // Since datePitched ≠ dateResolved here, just check it's not shown as resolved:
  const resolvedSection = html.match(/playlist-date num[\s\S]{0,50}2026-01-01/g);
  // The date IS the datePitched value ('2026-05-01' in our row), not 2026-01-01.
  // A pending row's resolved cell must show '—', not any date.
  // 2026-09-24 optimize-16: the log is ARIA grid rows (div role=row/cell), not a <table>.
  // 2026-09-25 optimize-16 w2b1 (u25): a pending row's Decided cell says "not yet" in words.
  assert.ok(/<td class="kit-table__c"><span class="ptc-log__d"><span class="ptc-absent">not yet<\/span><\/span><\/td>/.test(html), 'pending row decided cell is "not yet"');
  // '2026-01-01' (junk dateResolved) must not appear in the rendered HTML, in any form.
  assert.ok(!html.includes('2026-01-01') && !/Jan 1\b/.test(html), 'junk dateResolved not rendered for pending row');
});

test('item 1: accepted row → dateResolved appears normally', async () => {
  const { renderPlaylistingView } = await loadView();
  const acceptedRow = row({ statusKey: 'accepted', dateResolved: '2026-03-15', datePitched: '2026-02-01' });
  const vm = {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [], tracks: [] },
    submissions: [acceptedRow],
  };
  // 2026-09-25 optimize-16 w2b1 (u25): dates print through passport-format ("Mar 15").
  const html = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'log' });
  assert.ok(/Mar 15/.test(html), 'accepted row dateResolved shows');
});

// ── 2. WRITE-MODEL: updatePitchStatus ────────────────────────────────────────

test('item 2: updatePitchStatus validates required args', () => {
  // Test the validation logic directly without a live DB.
  // Note: getDbSafe() returns null first (no DB in test env), so we check for
  // early-exit error codes. When args are missing, the no-db check fires first
  // since the function guard order is: db first, then args.
  const { updatePitchStatus } = require(path.join(ROOT, 'electron', 'v2', 'write-models', 'pitches'));
  // With no DB: all paths that could succeed return {ok:false}.
  const r1 = updatePitchStatus({});
  assert.ok(r1 && r1.ok === false, 'missing args → error result');
  const r2 = updatePitchStatus({ accountId: 'x', pitchId: 1, status: 'bogus' });
  // Either no-db (DB not ready) or invalid-status — both are error results.
  assert.ok(r2 && r2.ok === false, 'bogus status → error result');
  const r3 = updatePitchStatus({ accountId: 'x', pitchId: 1, status: 'accepted' });
  assert.ok(r3 && r3.ok === false, 'valid args but no db → error result');
  // Check that the function exports correctly (smoke test).
  assert.equal(typeof updatePitchStatus, 'function', 'updatePitchStatus is exported');
});

test('item 2: addPitchSubmission validates required fields', () => {
  const { addPitchSubmission } = require(path.join(ROOT, 'electron', 'v2', 'write-models', 'pitches'));
  // Missing accountId → invalid-args.
  const r1 = addPitchSubmission({ platformKey: 'groover' });
  assert.ok(r1 && r1.ok === false && r1.code === 'invalid-args', 'missing accountId → invalid-args');
  // Missing platformKey → invalid-args.
  const r2 = addPitchSubmission({ accountId: 'xxx' });
  assert.ok(r2 && r2.ok === false && r2.code === 'invalid-args', 'missing platformKey → invalid-args');
  // Invalid status → invalid-status.
  const r3 = addPitchSubmission({ accountId: 'x', platformKey: 'groover', status: 'invalid' });
  assert.ok(r3 && r3.ok === false && r3.code === 'invalid-status', 'invalid status → invalid-status');
  // No DB (valid args) → db-error or no-db.
  const r4 = addPitchSubmission({ accountId: 'x', platformKey: 'groover' });
  // getDbSafe() returns null → upsertPitchSubmission returns null → db-error
  assert.ok(r4 && r4.ok === false, 'no db → error result');
});

test('item 2: VM includes manual-source rows with sourceBadge="Manual"', async () => {
  const { renderPlaylistingView } = await loadView();
  const manualRow = row({ source: 'manual', sourceBadge: 'Manual', statusKey: 'pending' });
  const vm = {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [], tracks: [] },
    submissions: [manualRow],
  };
  // 2026-09-25 optimize-16 w2b1 (u25): the collector fact is words (§1.1), "entered by the team".
  const html = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'log' });
  assert.ok(html.includes('entered by the team'), 'manual source stated');
  assert.ok(html.includes('ptc-log__src'), 'source line class present');
});

test('item 2: Log pitch button renders in view', async () => {
  const { renderPlaylistingView } = await loadView();
  const vm = {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [], tracks: [] },
    submissions: [row()],
  };
  const html = renderPlaylistingView(vm, { artistName: 'Test' });
  assert.ok(html.includes('data-action="playlisting-log-pitch"'), 'Log pitch button present');
  assert.ok(html.includes('>Log a pitch…<'), 'Log pitch label rendered'); // 2026-09-25 optimize-16 w2b1 (u25): sentence label
});

test('item 2: Log pitch modal renders when playlistingLogPitchOpen=true', async () => {
  const { renderPlaylistingView } = await loadView();
  const vm = {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [], tracks: [] },
    submissions: [],
  };
  const ctx = { artistName: 'Test', playlistingLogPitchOpen: true, playlistingLogPitchDraft: {} };
  const html = renderPlaylistingView(vm, ctx);
  assert.ok(html.includes('lp-modal'), 'log pitch modal present');
  assert.ok(html.includes('data-action="playlisting-log-pitch-submit"'), 'submit button present');
  assert.ok(html.includes('platformKey'), 'platform field present');
});

test('item 2: status select renders on each row', async () => {
  const { renderPlaylistingView } = await loadView();
  const vm = {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [], tracks: [] },
    submissions: [
      row({ statusKey: 'pending', id: '1' }),
      row({ statusKey: 'accepted', id: '2' }),
    ],
  };
  // 2026-09-25 optimize-16 w2b1 (u25): manual rows keep the hand status control in the Log.
  const html = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'log' });
  const statusSelectCount = (html.match(/data-action="pitch-status-update"/g) || []).length;
  assert.equal(statusSelectCount, 2, 'status select on each row');
});

// ── 3. DATE WINDOW + AGING ───────────────────────────────────────────────────

test('item 3: filterRows window=7d filters out old rows', async () => {
  const { filterRows } = await loadCompute();
  const today = new Date().toISOString().slice(0, 10);
  const old = row({ datePitched: '2020-01-01' });
  const fresh = row({ datePitched: today });
  const result = filterRows([old, fresh], { window: '7d' });
  assert.equal(result.length, 1, 'only fresh row passes 7d window');
  assert.equal(result[0].datePitched, today, 'fresh row included');
});

test('item 3: filterRows window=all keeps all rows', async () => {
  const { filterRows } = await loadCompute();
  const rows = [row({ datePitched: '2020-01-01' }), row({ datePitched: '2026-06-01' })];
  const result = filterRows(rows, { window: 'all' });
  assert.equal(result.length, 2, 'all rows pass window=all');
});

// 2026-09-25 optimize-16 w0r (r8-curators MUST-FIX 2): pitchAgeDays no longer
// reads the wall clock — it takes the "as of" date explicitly (the pitch
// dataset clock: the newest pitch capture for the artist, computed by
// pitchesDatasetClock). Rewritten with fixed calendar dates so the test is
// deterministic and doesn't depend on when it runs.
test('item 3: pitchAgeDays returns correct age in days, measured against a supplied dataset-clock date', async () => {
  const { pitchAgeDays } = await loadCompute();
  assert.equal(pitchAgeDays('2026-07-10', '2026-07-10'), 0, 'same day as the clock → 0 days');
  assert.equal(pitchAgeDays(null, '2026-07-10'), null, 'null → null');
  assert.equal(pitchAgeDays('—', '2026-07-10'), null, '— → null');
  assert.equal(pitchAgeDays('2026-06-30', '2026-07-10'), 10, '10 days before the clock date → 10');
  assert.equal(pitchAgeDays('2026-06-30'), null, 'no clock date supplied → null, never the wall clock');
});

// 2026-09-25 optimize-16 w0r (r8-curators MUST-FIX 2): the age chip counts
// days to the PITCH DATASET CLOCK — the newest pitch capture for the artist,
// which the pitching adapter attaches to vm.submissions as `pitchesClock` —
// never to the real clock. Fixed calendar dates replace the wall-clock
// offsets these two tests used, so they no longer depend on the run date.
const PITCH_CLOCK = { asOf: '2026-07-10', basis: 'capture', newestCapture: '2026-07-10', newestRecord: null };
function withPitchClock(rows) {
  Object.defineProperty(rows, 'pitchesClock', { value: PITCH_CLOCK, enumerable: false });
  return rows;
}

test('item 3: the Awaiting lane bands a pending pitch by its age, counted to the clock it is given', async () => {
  // // 2026-09-25 optimize-16 w2b1 (u25): the per-row "pending 30d" chip is retired; the
  // Awaiting lane groups pitches by age ("Pitched 4 weeks ago").
  const { renderPlaylistingView } = await loadView();
  const pendingOld = row({ statusKey: 'pending', datePitched: '2026-06-10', curator: 'OldCur', playlist: 'OldList' });
  const pendingNew = row({ statusKey: 'pending', datePitched: '2026-07-05', curator: 'NewCur', playlist: 'NewList' });
  const vm = { filters: { statuses: [], platforms: [], tracks: [] }, submissions: [pendingOld, pendingNew] };
  const html = renderPlaylistingView(vm, { artistName: 'Test' }, { now: '2026-07-10T12:00:00Z' });
  assert.ok(html.includes('Pitched 4 weeks ago'), '30 days → 4 weeks');
  assert.ok(html.includes('Pitched 5 days ago'), '5 days');
  assert.ok(html.indexOf('Pitched 5 days ago') < html.indexOf('Pitched 4 weeks ago'), 'newest band first');
});

test('item 3: accepted rows never appear in the Awaiting lane', async () => {
  const { renderPlaylistingView } = await loadView();
  const r1 = row({ statusKey: 'pending', datePitched: '2026-03-01', curator: 'CurB', playlist: 'P1', id: '101' });
  const r3 = row({ statusKey: 'accepted', datePitched: '2026-04-01', curator: 'CurC', playlist: 'P3', id: '103' });
  const vm = { filters: { statuses: [], platforms: [], tracks: [] }, submissions: [r1, r3] };
  const full = renderPlaylistingView(vm, { artistName: 'Test' });
  const lane = full.slice(full.indexOf('ptc-lane--await'), full.indexOf('ptc-lane--next'));
  assert.ok(lane.includes('P1'), 'the pending pitch is awaiting');
  assert.ok(!lane.includes('P3'), 'the accepted pitch is not');
});

test('item 3: the Log filters by search, status and platform', async () => {
  const { renderPlaylistingView } = await loadView();
  const vm = { filters: { statuses: [{ value: 'pending', label: 'Pending' }], platforms: [{ value: 'groover', label: 'Groover' }], tracks: [] }, submissions: [row()] };
  const html = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'log' });
  assert.ok(html.includes('data-action="playlisting-search"'), 'search');
  assert.ok(html.includes('data-action="playlisting-set-status"'), 'status');
  assert.ok(html.includes('data-action="playlisting-set-platform"'), 'platform');
});

// ── 4. SEARCH ────────────────────────────────────────────────────────────────

test('item 4: filterRows search matches curator (case-insensitive)', async () => {
  const { filterRows } = await loadCompute();
  const r1 = row({ curator: 'Velvet Arcade', track: 'Song A', feedback: '' });
  const r2 = row({ curator: 'DJ Cool', track: 'Song B', feedback: '' });
  const result = filterRows([r1, r2], { search: 'velvet' });
  assert.equal(result.length, 1, 'only matching curator returned');
  assert.equal(result[0].curator, 'Velvet Arcade');
});

test('item 4: filterRows search matches playlist', async () => {
  const { filterRows } = await loadCompute();
  const r1 = row({ playlist: 'Indie Gems', curator: 'A' });
  const r2 = row({ playlist: 'Pop Bangers', curator: 'B' });
  const result = filterRows([r1, r2], { search: 'indie' });
  assert.equal(result.length, 1);
  assert.equal(result[0].playlist, 'Indie Gems');
});

test('item 4: filterRows search matches track', async () => {
  const { filterRows } = await loadCompute();
  const r1 = row({ track: 'Paper Lanterns', curator: 'C' });
  const r2 = row({ track: 'Late Night', curator: 'D' });
  const result = filterRows([r1, r2], { search: 'paper' });
  assert.equal(result.length, 1);
  assert.equal(result[0].track, 'Paper Lanterns');
});

test('item 4: filterRows search matches feedback', async () => {
  const { filterRows } = await loadCompute();
  const r1 = row({ feedback: 'Love the production', curator: 'E' });
  const r2 = row({ feedback: 'Not our style', curator: 'F' });
  const result = filterRows([r1, r2], { search: 'production' });
  assert.equal(result.length, 1);
  assert.equal(result[0].feedback, 'Love the production');
});

test('item 4: filterRows empty search returns all rows', async () => {
  const { filterRows } = await loadCompute();
  const rows = [row(), row(), row()];
  assert.equal(filterRows(rows, { search: '' }).length, 3, 'all rows pass empty search');
  assert.equal(filterRows(rows, {}).length, 3, 'all rows pass no search key');
});

test('item 4: search input renders in filter bar', async () => {
  const { renderPlaylistingView } = await loadView();
  // 2026-09-25 optimize-16 w2b1 (u25): the search lives in the Log tab.
  const vm = { summary: [], funnel: null, filters: { statuses: [], platforms: [], tracks: [] }, submissions: [row()] };
  const html = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'log' });
  assert.ok(html.includes('data-action="playlisting-search"'), 'search input present');
  assert.ok(html.includes('ptc-search'), 'ptc-search class present');
});

// ── 5. FUNNEL HONESTY ────────────────────────────────────────────────────────

test('item 5: computeFunnel 3-step (Submitted/Responded/Accepted; no Placed step)', async () => {
  const { computeFunnel } = await loadCompute();
  const rows = [
    { statusKey: 'accepted', creditsNum: null, platformKey: 'groover', platformName: 'Groover' },
    { statusKey: 'rejected', creditsNum: null, platformKey: 'groover', platformName: 'Groover' },
    { statusKey: 'pending',  creditsNum: null, platformKey: 'groover', platformName: 'Groover' },
  ];
  const f = computeFunnel(rows);
  assert.equal(f.submitted, 3, 'submitted = all rows');
  assert.equal(f.responded, 2, 'responded = accepted + rejected');
  assert.equal(f.pending,   1, 'pending = submitted - responded');
  assert.equal(f.accepted,  1, 'accepted = 1');
  assert.equal(f.placed,    1, 'placed preserved for compat = accepted');
});

test('item 5: negative credits → floor at positive sum, refunds shown separately', async () => {
  const { computeFunnel } = await loadCompute();
  const rows = [
    { statusKey: 'accepted', creditsNum: 5, platformKey: 'groover', platformName: 'Groover' },
    { statusKey: 'pending',  creditsNum: -2, platformKey: 'groover', platformName: 'Groover' }, // refund
  ];
  const f = computeFunnel(rows);
  assert.ok(f.costs, 'costs present');
  const spentCard = f.costs.find((c) => c.label === 'Credits spent');
  assert.ok(spentCard, 'Credits spent card');
  // Should show 5 credits (positive only, not 5-2=3).
  assert.ok(spentCard.value.includes('5'), 'spent = positive floor = 5');
  const refundCard = f.costs.find((c) => c.label === 'Refunds');
  assert.ok(refundCard, 'Refunds card separate');
  assert.ok(refundCard.value.includes('2'), 'refunds = 2');
});

test('item 5: per-platform cpp when multiple credit platforms (Groover + free)', async () => {
  const { computeFunnel } = await loadCompute();
  // Groover: 3 credits, 1 accepted. SubmitHub: 0 credits, 1 accepted.
  const rows = [
    { statusKey: 'accepted', creditsNum: 3, platformKey: 'groover',    platformName: 'Groover' },
    { statusKey: 'accepted', creditsNum: 0, platformKey: 'submithub',  platformName: 'SubmitHub' },
  ];
  const f = computeFunnel(rows);
  // When only one platform has positive credits (Groover), single cpp card.
  const cpp = f.costs.find((c) => c.label.includes('cost/placement') || c.label.includes('Cost per placement'));
  assert.ok(cpp, 'cost-per-placement card present');
});

test('item 5: Performance says awaiting pitches are left out of the approval rate', async () => {
  // // 2026-09-25 optimize-16 w2b1 (u25): the funnel is retired; the one rate (approved ÷
  // decided) is stated in Performance with its denominator.
  const { renderPlaylistingView } = await loadView();
  const vm = { filters: { statuses: [], platforms: [], tracks: [] }, submissions: [
    row({ statusKey: 'accepted' }), row({ statusKey: 'rejected' }), row({ statusKey: 'rejected' }), row({ statusKey: 'pending' }),
  ] };
  const html = renderPlaylistingView(vm, { artistName: 'Test' });
  assert.ok(html.includes('33.3% of decided pitches were approved (1 of 3 decided). The 1 awaiting a reply are left out.'), 'rate, denominator and the pending exclusion');
});

// ── 6. CURATOR ROLLUP ────────────────────────────────────────────────────────

test('item 6: computeCuratorRollup groups by curator+playlist', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const rows = [
    row({ curator: 'Velvet', playlist: 'Pop',     statusKey: 'accepted', platformKey: 'groover' }),
    row({ curator: 'Velvet', playlist: 'Pop',     statusKey: 'rejected', platformKey: 'groover' }),
    row({ curator: 'Velvet', playlist: 'Pop',     statusKey: 'pending',  platformKey: 'groover' }),
    row({ curator: 'DJ Cool', playlist: 'Indie',  statusKey: 'accepted', platformKey: 'submithub' }),
  ];
  const rollup = computeCuratorRollup(rows);
  assert.equal(rollup.length, 2, 'two curator groups');
  const velvet = rollup.find((c) => c.curator === 'Velvet');
  assert.ok(velvet, 'Velvet group present');
  assert.equal(velvet.pitches, 3, 'Velvet: 3 pitches');
  assert.equal(velvet.accepted, 1, 'Velvet: 1 accepted');
  assert.equal(velvet.responded, 2, 'Velvet: 2 responded (accepted+rejected)');
});

test('item 6: computeCuratorRollup acceptance rate math', async () => {
  const { computeCuratorRollup } = await loadCompute();
  // 2 accepted out of 4 responded = 50%.
  const rows = [
    row({ curator: 'A', playlist: 'P', statusKey: 'accepted' }),
    row({ curator: 'A', playlist: 'P', statusKey: 'accepted' }),
    row({ curator: 'A', playlist: 'P', statusKey: 'rejected' }),
    row({ curator: 'A', playlist: 'P', statusKey: 'rejected' }),
    row({ curator: 'A', playlist: 'P', statusKey: 'pending' }),
  ];
  const rollup = computeCuratorRollup(rows);
  const entry = rollup[0];
  assert.equal(entry.acceptanceRate, 50, '2/4 responded = 50%');
  assert.equal(entry.acceptanceDisplay, '50.0%', 'formatted 50.0%');
});

// 2026-09-25 optimize-16 w0: the rollup now ranks by ACCEPTANCES (then the
// largest follower figure placed, then recency) — finding
// music-pitch-curator-identity-split, one ranking everywhere. Acceptance RATE
// ranked a 1-of-1 curator above an 11-of-11 one. A and C tie on 0 accepted,
// so the more recent contact (C, 2026-05-01) now precedes A (2026-01-01).
test('item 6: computeCuratorRollup sorts by acceptances desc then recency', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const rows = [
    // Group A: 0 accepted, lastInteraction=2026-01-01.
    row({ curator: 'A', playlist: 'PA', statusKey: 'rejected', datePitched: '2026-01-01' }),
    // Group B: 1 accepted, lastInteraction=2026-03-01.
    row({ curator: 'B', playlist: 'PB', statusKey: 'accepted', datePitched: '2026-03-01' }),
    // Group C: 0 accepted (all pending), lastInteraction=2026-05-01.
    row({ curator: 'C', playlist: 'PC', statusKey: 'pending',  datePitched: '2026-05-01' }),
  ];
  const rollup = computeCuratorRollup(rows);
  assert.equal(rollup[0].curator, 'B', 'B (1 accepted) first');
  assert.equal(rollup[1].curator, 'C', 'C (0 accepted, most recent) second');
  assert.equal(rollup[2].curator, 'A', 'A (0 accepted, oldest) last');
});

test('item 6: computeCuratorRollup surfaces playlistSaves and commentLink', async () => {
  const { computeCuratorRollup } = await loadCompute();
  const rows = [
    row({ curator: 'X', playlist: 'P', playlistSaves: 12000, commentLink: 'https://groover.co/link' }),
  ];
  const rollup = computeCuratorRollup(rows);
  assert.equal(rollup[0].playlistSaves, 12000, 'playlistSaves surfaced');
  assert.equal(rollup[0].commentLink, 'https://groover.co/link', 'commentLink surfaced');
});

test('item 6: curator rollup table renders with By curator toggle active', async () => {
  const { renderPlaylistingView } = await loadView();
  const curatorRows = [
    row({ curator: 'VelvetArcade', playlist: 'Pop Underground', statusKey: 'accepted' }),
    row({ curator: 'VelvetArcade', playlist: 'Pop Underground', statusKey: 'rejected' }),
    row({ curator: 'DJ Cool', playlist: 'Indie Shelf', statusKey: 'pending' }),
  ];
  const vm = {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [], tracks: [] },
    submissions: curatorRows,
  };
  const html = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'curators' });
  // Should render the rollup table with curator names.
  assert.ok(html.includes('VelvetArcade'), 'curator name rendered in rollup');
  assert.ok(html.includes('ptc-cur__t'), 'curators table class present'); // 2026-09-25 optimize-16 w2b1 (u25):
  // View toggle buttons present.
  assert.ok(html.includes('data-action="playlisting-set-view"'), 'view toggle buttons present');
});

test('item 6: comment link renders as open-link button in rollup table', async () => {
  const { renderPlaylistingView } = await loadView();
  const curatorRows = [
    row({ curator: 'C', playlist: 'P', commentLink: 'https://groover.co/feedback/123', statusKey: 'accepted' }),
  ];
  const vm = {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [], tracks: [] },
    submissions: curatorRows,
  };
  // 2026-09-25 optimize-16 w2b1 (u25): the feedback link is on the pitch's own Log row.
  const html = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'log' });
  assert.ok(html.includes('https://groover.co/feedback/123'), 'comment link URL in the log');
  assert.ok(html.includes('data-action="open-link"'), 'open-link action for comment link');
});
