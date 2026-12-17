'use strict';

// optimize-16 · U3 (Music pitching) regression pins — 2026-09-24.
//   #30  one definition of "accepted %" on the release-scope Pitching screen
//   #31  pitch-ROI curators ranked by acceptances BEFORE the 25-row cut, with
//        the remainder stated (curatorTotals) and read by Explore
//   #32  non-ISO pitch dates parsed read-side; relative ones counted as
//        undated; placement impact no longer silently capped at 12 / 6
//   #9   date-only pitch dates label as calendar days (today / yesterday)
//   #33  the catalog Pitching scope carries no native <select>, `.card` or
//        `.data-table`

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-u3-pitching-'));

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
const { parsePitchDate } = require('../electron/v2/read-models/_pitch-date');
const { loadPitchRoi } = require('../electron/v2/read-models/pitch-roi-read-model');
const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');

const R = (...p) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', ...p);

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  bootstrap(path.join(TEST_BASE, `u3-${_n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-09-24T10:00:00.000Z';
const A1 = 'aaaaaaaa-0000-0000-0000-0000000000u3';

function seedAccount(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(A1, 'U3 Artist', NOW, NOW);
}
function seedPitch(db, f) {
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, curator_name, playlist_name, track_title, status, date_pitched, date_resolved, credits)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `).run(A1, f.platformKey || 'submithub', f.curatorName === undefined ? 'Curator' : f.curatorName,
    f.playlistName || 'Playlist', f.trackTitle || null, f.status || 'pending',
    f.datePitched || null, f.dateResolved || null);
}

// ── #32 · the parser ────────────────────────────────────────────────────────
test('#32 parsePitchDate: ISO and absolute text become calendar dates; relative text is undated', () => {
  assert.equal(parsePitchDate('2026-07-10'), '2026-07-10');
  assert.equal(parsePitchDate('2026-07-10T18:22:01.000Z'), '2026-07-10');
  assert.equal(parsePitchDate('Oct 03, 2025'), '2025-10-03');
  assert.equal(parsePitchDate('Sept. 3, 2025'), '2025-09-03');
  assert.equal(parsePitchDate('October 3 2025'), '2025-10-03');
  assert.equal(parsePitchDate('3 Oct 2025'), '2025-10-03');
  for (const undated of ['4 months ago', 'a year ago', '', '   ', null, undefined, 'Feb 30, 2026', 'Foo 03, 2025']) {
    assert.equal(parsePitchDate(undated), null, `${JSON.stringify(undated)} is undated, never guessed`);
  }
});

// ── #31 · curator ranking + remainder ───────────────────────────────────────
test('#31 loadPitchRoi ranks curators by acceptances before the 25 cut and states the remainder', () => {
  const db = freshDb();
  seedAccount(db);
  // 30 high-volume curators that never accept (4 rejections each)…
  for (let i = 0; i < 30; i++) {
    // 2026-09-25 optimize-16 w2pre (u2d5, D5): four byte-identical rows are now one
    // pitch (re-capture twins fold at read time), so each rejection gets its own playlist.
    for (let k = 0; k < 4; k++) seedPitch(db, { curatorName: `Volume ${String(i).padStart(2, '0')}`, playlistName: `List ${k}`, status: 'rejected', dateResolved: '2026-01-02' });
  }
  // …and 3 low-volume curators that do.
  // 2026-09-25 optimize-16 w2pre (u2d5, D5): two placements on two playlists — same curator,
  // playlist, track and pitch day would be one pitch (twins fold at read time).
  seedPitch(db, { curatorName: 'Placer A', playlistName: 'List A1', status: 'accepted', dateResolved: 'Oct 03, 2025' });
  seedPitch(db, { curatorName: 'Placer A', playlistName: 'List A2', status: 'accepted', dateResolved: '2025-09-01' });
  seedPitch(db, { curatorName: 'Placer B', status: 'accepted', dateResolved: '4 months ago' });
  seedPitch(db, { curatorName: '', status: 'accepted', dateResolved: '2026-01-01' });

  const r = loadPitchRoi(A1, { now: NOW });
  assert.equal(r.curators.length, 25);
  assert.deepEqual(r.curators.slice(0, 2).map((c) => c.name), ['Placer A', 'Placer B'],
    'the curators that placed are kept, not cut behind 25 high-volume ones');
  assert.equal(r.curators[0].lastOutcomeAt, '2025-10-03', '"Oct 03, 2025" parses and beats "2025-09-01"');
  assert.equal(r.curators[1].lastOutcomeAt, null, 'a relative date leaves the outcome undated');
  assert.deepEqual(r.curatorTotals, {
    curators: 32, shown: 25, accepted: 3, acceptingCurators: 2,
    hiddenCurators: 7, hiddenAccepted: 0, hiddenPitches: 28, unnamedAccepted: 1,
  });
});

test('#32 aging: a relative date_pitched is undated (null), never a non-date string', () => {
  const db = freshDb();
  seedAccount(db);
  seedPitch(db, { status: 'pending', datePitched: '4 months ago' });
  seedPitch(db, { status: 'pending', datePitched: 'Sep 14, 2026' });
  const r = loadPitchRoi(A1, { now: NOW });
  const byDate = Object.fromEntries(r.aging.map((a) => [String(a.datePitched), a.ageDays]));
  assert.equal(byDate['2026-09-14'], 10);
  assert.equal(byDate.null, null);
});

// ── #32 · placement impact ─────────────────────────────────────────────────
test('#32 placement impact: absolute text dates count, relative ones are stated, no silent 12/6 cap', () => {
  const db = freshDb();
  seedAccount(db);
  const relId = 'bbbbbbbb-0000-0000-0000-0000000000u3';
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, 'Night Song', 'single', '2025-01-01', 'ck-night-song', '{}', ?, ?)
  `).run(relId, A1, NOW, NOW);
  // A daily cumulative series across the whole year so every placement has a before and after.
  const ins = db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json) VALUES (?, 'spotify', ?, ?, '{}')`);
  for (let d = 0; d < 300; d++) {
    const day = new Date(Date.UTC(2025, 0, 1) + d * 86400000).toISOString();
    ins.run(relId, day, 1000 + d * 10);
  }
  // 15 accepted placements on distinct days, written as SubmitHub display text.
  const months = ['Feb', 'Mar', 'Apr', 'May', 'Jun'];
  for (let i = 0; i < 15; i++) {
    // 2026-09-25 optimize-16 w2pre (D5): same curator + playlist + track + pitch day is ONE pitch
    // (re-capture twins fold), so distinct pitches in this fixture get distinct curators.
    seedPitch(db, { curatorName: 'Curator ' + i, trackTitle: 'Night Song', status: 'accepted', dateResolved: `${months[i % 5]} ${String(3 + i).padStart(2, '0')}, 2025` });
  }
  seedPitch(db, { curatorName: 'Curator rel', trackTitle: 'Night Song', status: 'accepted', dateResolved: '4 months ago' });

  const pi = loadTrendsHub(A1, { rangeDays: 0 }).modules.placementImpact;
  assert.ok(!pi.empty, 'text-dated acceptances are no longer dropped');
  assert.equal(pi.acceptedInWindow, 15);
  assert.equal(pi.rows.length, 15, 'every comparable placement is a row — no silent 12 / 6 cap');
  assert.equal(pi.undatedCount, 1, 'the relative date is counted, not guessed');
  assert.equal(pi.rows.length + pi.duplicateCount + pi.unmatchedCount + pi.noComparisonCount, pi.acceptedInWindow,
    'every in-window acceptance is accounted for');
});

// ── #30 · one accepted % ────────────────────────────────────────────────────
test('#30 the status legend prints % over the decided rows only — one % for accepted', async () => {
  const { buildMusicPitchVM } = await import(R('adapters', 'music-pitch-adapter.js'));
  const { renderMusicPitching } = await import(R('screens', 'music', 'pitching.js'));
  const subs = [];
  const mk = (statusKey, i) => ({ id: `${statusKey}${i}`, trackKey: 'night song', statusKey, platformKey: 'dailyplaylists', playlist: 'P', curator: 'C', datePitched: '2026-01-01' });
  for (let i = 0; i < 28; i++) subs.push(mk('accepted', i));
  for (let i = 0; i < 17; i++) subs.push(mk('rejected', i));
  for (let i = 0; i < 3; i++) subs.push(mk('pending', i));
  const vm = buildMusicPitchVM({ submissions: subs }, { id: 'r1', title: 'Night Song', trackKeys: ['night song'] });
  assert.ok(vm, 'vm built');
  assert.equal(vm.acceptRate, 62);
  const byKey = Object.fromEntries(vm.statusBar.map((s) => [s.statusKey, s]));
  assert.equal(byKey.accepted.decidedPct, 62, 'legend % for accepted equals the header rate');
  assert.equal(byKey.rejected.decidedPct, 38);
  assert.equal(byKey.pending.decidedPct, null, 'pending is not decided, so it has no share of the decided set');

  // 2026-09-25 optimize-16 w2b1 (u25): the release-scoped legend is retired; the bridge renders the
  // one Pitching screen, whose rate is the same approved ÷ decided (28 of 45).
  const html = renderMusicPitching(vm, { playlisting: { filters: { statuses: [], platforms: [] }, submissions: subs } });
  assert.match(html, /62\.2% of decided pitches were approved \(28 of 45 decided\)/);
  assert.ok(!/58(\.3)?%/.test(html), 'the share-of-detailed percentage (28/48) is never printed');
});

// ── #9 · date-only labels ───────────────────────────────────────────────────
test('#9 dayLabel: a date-only value is a calendar day, never "15h ago"', async () => {
  const { dayLabel } = await import(R('screens', 'music', 'pitch-roi.js'));
  const now = new Date(2026, 8, 24, 15, 0, 0); // local 24 Sep 2026, 15:00
  assert.equal(dayLabel('2026-09-24', '—', now), 'today');
  assert.equal(dayLabel('2026-09-23', '—', now), 'yesterday');
  assert.equal(dayLabel('2026-09-20', '—', now), '4 days ago'); // release-18: the one Intl day ladder
  assert.equal(dayLabel(null, 'No outcome yet', now), 'No outcome yet');
  assert.match(dayLabel('2026-01-05', '—', now), /Jan 5/);
});

// ── #31 · Explore concentration reads the whole set ─────────────────────────
test('#31 Explore concentration shares are of every acceptance, remainder counted', async () => {
  const p = await import(R('screens', 'explore', 'families', 'pitching.js'));
  const params = { pitching: { view: 'concentration' } };
  const raw = {
    unread: false,
    funnel: { submitted: 400, accepted: 120, rejected: 280, acceptRatePct: 30 },
    costs: null,
    curators: [{ name: 'A', accepted: 9 }, { name: 'B', accepted: 8 }, { name: 'C', accepted: 6 }, { name: 'D', accepted: 5 }],
    curatorTotals: { curators: 245, shown: 25, accepted: 118, acceptingCurators: 45, hiddenCurators: 220, hiddenAccepted: 21, hiddenPitches: 332, unnamedAccepted: 2 },
  };
  const v = p.pitchingVM(raw, params);
  const c = v.concentration;
  assert.equal(c.totalAccepted, 120, 'denominator is every acceptance');
  assert.equal(c.uncountedAccepted, 0, 'nothing is uncounted when the read states its totals');
  assert.equal(c.othersAccepted, 118 - 23, 'other curators include the ones beyond the list');
  assert.equal(c.otherCurators, 42);
  assert.equal(c.unnamedAccepted, 2);
  const ans = p.pitchingAnswer(raw, params);
  assert.match(ans.prov, /all 245 curators/);
  assert.match(ans.prov, /lists the top 25/);
  const html = p.renderPitchingBody({ families: { pitching: raw } }, { exploreParams: params });
  assert.match(html, /no curator recorded/);
});

// ── #33 · the catalog scope is on the 1.5 grammar ───────────────────────────
test('#33 catalog Pitching scope: no native <select>, no .card, no .data-table; actions kept', async () => {
  const { renderPlaylistingView } = await import(R('screens', 'music', 'pitching', 'view.js'));
  const vm = {
    summary: [{ label: 'Total pitched', value: '2', sub: null }],
    funnel: { submitted: 2, responded: 1, accepted: 1, placed: 1 },
    filters: { statuses: [{ value: 'accepted', label: 'Accepted' }], platforms: [], tracks: [{ value: 'neon', label: 'Neon Nights' }] },
    submissions: [
      { id: '1', curator: 'Velvet', playlist: 'Pop', playlistUrl: '', platformKey: 'groover', platformName: 'Groover', statusKey: 'accepted', statusLabel: 'Accepted', statusTone: 'pos', track: 'Neon Nights', datePitched: '2026-05-11', feedback: '' },
      { id: '2', curator: 'Aria', playlist: 'Fresh', playlistUrl: '', platformKey: 'submithub', platformName: 'SubmitHub', statusKey: 'pending', statusLabel: 'Pending', statusTone: 'muted', track: 'Neon Nights', datePitched: '2026-05-20', feedback: '' },
    ],
  };
  const ctx = {
    artistName: 'U3 Artist',
    activeArtistId: 'me',
    workspace: { artists: [{ id: 'me', name: 'U3 Artist' }, { id: 'x1', name: 'Other One' }, { id: 'x2', name: 'Other Two' }] },
    playlistingLogPitchOpen: true,
  };
  for (const viewMode of ['log', 'curators']) {
    const html = renderPlaylistingView(vm, { ...ctx, playlistingViewMode: viewMode });
    const visibleSelects = (html.match(/<select(?![^>]*class="sa-select-hidden")/g) || []);
    assert.equal(visibleSelects.length, 0, `${viewMode}: every <select> is a dropdown carrier`);
    assert.ok(!/class="card[\s"]/.test(html), `${viewMode}: no Signal-era .card`);
    assert.ok(!/data-table/.test(html), `${viewMode}: no .data-table`);
    // 2026-09-25 optimize-16 w2b1 (u25): DESIGN-1.6 §7 asks for REAL tables with th scope.
    // 1.9 Plan D Task 11a: the Log is the kit's K12 table (a real table, col heads
    // with scope); Curators keeps its own table with row heads (Decision 23).
    assert.match(html, viewMode === 'log' ? /<table class="kit-table__t">/ : /<table class="ptc-tbl/, `${viewMode}: a real table`);
    assert.match(html, /<th scope="col"/, `${viewMode}: column heads carry scope`);
    if (viewMode === 'curators') assert.match(html, /<th scope="row"/, `${viewMode}: row heads carry scope`);
  }
  const html = renderPlaylistingView(vm, { ...ctx, playlistingViewMode: 'log' });
  assert.match(html, /class="sa-select-hidden" data-action="pitch-status-update"[^>]*data-pitch-id="1"/);
  assert.match(html, /class="sa-select-hidden" data-action="pitch-row-reassign"[^>]*data-pitch-id="2"/);
  for (const field of ['trackTitle', 'platformKey', 'status']) {
    assert.match(html, new RegExp(`class="sa-select-hidden" data-action="lp-field"[^>]*data-field="${field}"`), `log-pitch ${field} keeps its form value`);
  }
  // 2026-09-25 optimize-16 w2b1 (u25): a sortable head is a native button in the th.
  assert.match(html, /<th scope="col" class="kit-table__h" aria-sort="none"><button type="button" class="kit-table__sort" data-action="playlisting-sort" data-sort-key="playlist"/);
});
