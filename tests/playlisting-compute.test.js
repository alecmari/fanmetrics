'use strict';

// 3.5 round-2 (DESIGN-V2 §5) — Playlisting compute helpers test.
//
// screens/playlisting/compute.js holds the PURE funnel + summary derivations
// shared by the adapter (full-set baseline) and the view (per-filter slice).
// These are the single source of truth for the "funnel + KPI band respond to the
// active filters" requirement, so they get direct unit coverage here:
//   - computeFunnel: Submitted/Responded/Accepted/Placed counts; placed=accepted
//     (CONTRACT 2); cost cards (with credit units) only when credit data exists;
//     null on an empty slice.
//   - computeSummary: Total/Acceptance%/Placements; credit-derived cards only when
//     credit data exists; '—' / null-safe ratios.
//   - playlistPlatformName: pitch-service names (SubmitHub/Groover/Daily Playlists)
//     that lib.js getPlatformMeta does not know, falling back to getPlatformMeta
//     for social keys.
//
// Helpers operate on MAPPED rows ({ statusKey, creditsNum, … }).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCompute() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'compute.js'));
}

function row(statusKey, creditsNum) {
  return { statusKey, creditsNum };
}

// Row carrying platform identity too — exercises the per-platform cost cards.
function row2(statusKey, creditsNum, platformKey, platformName) {
  return { statusKey, creditsNum, platformKey, platformName };
}

test('computeFunnel: counts + placed=accepted (CONTRACT 2)', async () => {
  const { computeFunnel } = await loadCompute();
  const rows = [
    row('accepted', 1), row('accepted', 1), row('rejected', 1),
    row('pending', 0), row('pending', null),
  ];
  const f = computeFunnel(rows);
  assert.equal(f.submitted, 5);
  assert.equal(f.responded, 3, 'accepted + rejected');
  assert.equal(f.accepted, 2);
  assert.equal(f.placed, 2, 'placed === accepted');
});

test('computeFunnel: cost cards (with credit units) only when credit data exists', async () => {
  const { computeFunnel } = await loadCompute();
  // 2 accepted, credits 3 + 1 + 1 (rejected) = 5 spent; cpp = 5/2 = 2.5.
  const withCredits = computeFunnel([
    row('accepted', 3), row('accepted', 1), row('rejected', 1),
  ]);
  assert.ok(Array.isArray(withCredits.costs), 'costs present when credit data exists');
  const labels = withCredits.costs.map((c) => `${c.label}=${c.value}`);
  // DISP-6: both accepted rows cost credits → 2 paid, cpp = 5/2 = 2.5; the paid
  // count is folded into the label (funnel cost cards have no sub slot).
  assert.ok(labels.includes('Cost per placement (2 paid)=2.5 credits'), 'cost per placement with unit + paid count');
  assert.ok(labels.includes('Credits spent=5 credits'), 'credits spent with unit');

  // No credit data anywhere → costs omitted entirely (not []).
  const noCredits = computeFunnel([row('accepted', null), row('pending', null)]);
  assert.ok(!('costs' in noCredits), 'costs omitted when no credit data');
});

test('computeFunnel: singular "1 credit" unit', async () => {
  const { computeFunnel } = await loadCompute();
  // 1 accepted, 1 credit total → cpp = 1.0 credit, spent = 1 credit.
  const f = computeFunnel([row('accepted', 1)]);
  const vals = f.costs.map((c) => c.value);
  assert.ok(vals.includes('1.0 credit'), 'cost per placement singular unit');
  assert.ok(vals.includes('1 credit'), 'credits spent singular unit');
});

test('computeFunnel: empty slice → null', async () => {
  const { computeFunnel } = await loadCompute();
  assert.equal(computeFunnel([]), null);
  assert.equal(computeFunnel(undefined), null);
});

test('computeSummary: Total / Acceptance% / Placements; null-safe ratio', async () => {
  const { computeSummary } = await loadCompute();
  const cards = computeSummary([
    row('accepted', null), row('rejected', null), row('pending', null),
  ]);
  const byLabel = Object.fromEntries(cards.map((c) => [c.label, c]));
  assert.equal(byLabel['Total pitched'].value, '3');
  assert.equal(byLabel['Acceptance rate'].value, '50.0%', '1 accepted / 2 resolved');
  assert.equal(byLabel['Acceptance rate'].sub, '1/2');
  assert.equal(byLabel['Placements'].value, '1');
  // No credit data → no credit cards.
  assert.ok(!('Credits spent' in byLabel), 'no credits-spent card without credit data');
  assert.ok(!('Cost per placement' in byLabel), 'no cost card without credit data');
});

test('computeSummary: acceptance rate is "—" when nothing resolved', async () => {
  const { computeSummary } = await loadCompute();
  const cards = computeSummary([row('pending', null), row('pending', null)]);
  const acc = cards.find((c) => c.label === 'Acceptance rate');
  assert.equal(acc.value, '—', 'no denominator → em-dash, not 0%/NaN');
  assert.equal(acc.sub, '0/0');
});

test('computeSummary: credit cards with units appear only when credit data exists', async () => {
  const { computeSummary } = await loadCompute();
  const cards = computeSummary([row('accepted', 2), row('accepted', 2), row('rejected', 1)]);
  const byLabel = Object.fromEntries(cards.map((c) => [c.label, c]));
  assert.equal(byLabel['Credits spent'].value, '5 credits');
  // cpp = 5 / 2 placements = 2.5.
  assert.equal(byLabel['Cost per placement'].value, '2.5 credits');
});

test('computeSummary: cost-per-placement is "—" with credits but zero placements', async () => {
  const { computeSummary } = await loadCompute();
  const cards = computeSummary([row('rejected', 3), row('pending', 1)]);
  const cpp = cards.find((c) => c.label === 'Cost per placement');
  assert.equal(cpp.value, '—', 'no placements → em-dash, not divide-by-zero');
  assert.equal(cpp.sub, 'no paid placements', 'honest sub when nothing was paid');
});

// ── DISP-6 regression: free acceptances must NOT dilute cost-per-placement ────
// This is the no-op the read-model fix did NOT reach: the SCREEN renders from
// compute.js (computeSummary/computeFunnel), and that path was dividing credits
// by ALL accepted placements. Free Daily Playlists acceptances (creditsNum===0)
// padded the denominator ~5x, so the screen showed a cheap, wrong cost figure
// even after the read-model fix landed. These assert the value the VIEW receives.

test('computeSummary: DISP-6 — free (0-credit) acceptances do not dilute CPP', async () => {
  const { computeSummary } = await loadCompute();
  // 1 paid placement at 20 credits + 4 FREE Daily Playlists acceptances (0 credits).
  // Diluted (old/wrong): 20 / 5 = 4.0 credits.  Correct: 20 / 1 paid = 20.0.
  const cards = computeSummary([
    row('accepted', 20),
    row('accepted', 0), row('accepted', 0), row('accepted', 0), row('accepted', 0),
  ]);
  const cpp = cards.find((c) => c.label === 'Cost per placement');
  assert.equal(cpp.value, '20.0 credits', 'CPP over PAID placements only, not all 5 accepted');
  assert.equal(cpp.sub, '1 paid', 'sub names the paid-placement denominator');
  // Credits spent is still the honest positive total.
  const spent = cards.find((c) => c.label === 'Credits spent');
  assert.equal(spent.value, '20 credits');
});

test('computeSummary: DISP-6 — live-shaped slice (196 credits / 12 paid of 59 accepted) → 16.3', async () => {
  const { computeSummary } = await loadCompute();
  // Mirror the active-artist live DB: positiveSpent 196, 12 paid placements,
  // 59 total accepted. Old blended path gave 196/59 = 3.3 (diluted); the fix
  // gives 196/12 = 16.3.
  const rows = [];
  // 12 paid placements summing to 196 credits (11×16 + 1×20 = 196).
  for (let i = 0; i < 11; i++) rows.push(row('accepted', 16));
  rows.push(row('accepted', 20));
  // 47 more FREE accepted placements (0 credits) — must not pad the denominator.
  for (let i = 0; i < 47; i++) rows.push(row('accepted', 0));
  const cards = computeSummary(rows);
  const byLabel = Object.fromEntries(cards.map((c) => [c.label, c]));
  assert.equal(byLabel['Placements'].value, '59', 'all accepted still count as placements');
  assert.equal(byLabel['Cost per placement'].value, '16.3 credits', 'paid-only denominator (196/12), NOT diluted 196/59=3.3');
  assert.equal(byLabel['Cost per placement'].sub, '12 paid');
  assert.equal(byLabel['Credits spent'].value, '196 credits');
});

test('computeFunnel: DISP-6 — blended single CPP divides by PAID placements only', async () => {
  const { computeFunnel } = await loadCompute();
  // 1 paid (20) + 3 free accepted. Old: 20/4 = 5.0. Correct: 20/1 = 20.0.
  const f = computeFunnel([
    row('accepted', 20),
    row('accepted', 0), row('accepted', 0), row('accepted', 0),
  ]);
  const cpp = f.costs.find((c) => c.label.startsWith('Cost per placement'));
  assert.ok(cpp, 'single blended cost card present');
  assert.equal(cpp.label, 'Cost per placement (1 paid)', 'paid count folded into label');
  assert.equal(cpp.value, '20.0 credits', 'paid-only denominator, not diluted by 3 free acceptances');
});

test('computeFunnel: DISP-6 — credits present but every acceptance is free → no CPP card', async () => {
  const { computeFunnel } = await loadCompute();
  // Credit data exists (0-credit rows are non-null), placements exist, but NONE
  // are paid. CPP must be omitted (honest) rather than rendering 0.0.
  const f = computeFunnel([row('accepted', 0), row('accepted', 0), row('rejected', 0)]);
  assert.ok(Array.isArray(f.costs), 'costs band still present (credit data exists)');
  assert.ok(!f.costs.some((c) => c.label.startsWith('Cost per placement')),
    'no cost-per-placement card when there are zero paid placements');
});

test('computeFunnel: DISP-6 — per-platform cards divide each by its own PAID placements', async () => {
  const { computeFunnel } = await loadCompute();
  // Groover: 2 paid (10+10) + 1 free accepted = cpp 20/2 = 10.0 over 2 paid.
  // SubmitHub: 1 paid (4) + 2 free accepted = cpp 4/1 = 4.0 over 1 paid.
  // Old per-platform path divided by ALL accepted (3 each) → 6.7 / 1.3, wrong.
  const f = computeFunnel([
    row2('accepted', 10, 'groover', 'Groover'),
    row2('accepted', 10, 'groover', 'Groover'),
    row2('accepted', 0, 'groover', 'Groover'),
    row2('accepted', 4, 'submithub', 'SubmitHub'),
    row2('accepted', 0, 'submithub', 'SubmitHub'),
    row2('accepted', 0, 'submithub', 'SubmitHub'),
  ]);
  const byLabel = Object.fromEntries(f.costs.map((c) => [c.label, c.value]));
  assert.equal(byLabel['Groover · cost/placement (2 paid)'], '10.0 credits', 'Groover 20/2 paid');
  assert.equal(byLabel['SubmitHub · cost/placement (1 paid)'], '4.0 credits', 'SubmitHub 4/1 paid');
});

test('playlistPlatformName: pitch services get readable names; social keys defer to lib', async () => {
  const { playlistPlatformName } = await loadCompute();
  assert.equal(playlistPlatformName('submithub'), 'SubmitHub');
  assert.equal(playlistPlatformName('groover'), 'Groover');
  assert.equal(playlistPlatformName('dailyplaylists'), 'Daily Playlists');
  // Social keys still resolve through getPlatformMeta.
  assert.equal(playlistPlatformName('spotify'), 'Spotify');
  assert.equal(playlistPlatformName('applemusic'), 'Apple Music');
  // Unknown key falls back to the raw key (lib.js getPlatformMeta behaviour).
  assert.equal(playlistPlatformName('weirdservice'), 'weirdservice');
});

// ── computeBySong: per-song aggregation (track column / "By song" section) ───
// Rows carry track + platformKey/platformName on top of statusKey (the mapped
// shape mapSubmission emits). computeBySong groups by exact track string;
// '' (no recorded track) collects into ONE honest bucket appended last.

function songRow(track, statusKey, platformKey, platformName) {
  return { track, statusKey, platformKey, platformName };
}

test('computeBySong: groups by track with per-song pipeline counts + placed=accepted', async () => {
  const { computeBySong } = await loadCompute();
  const songs = computeBySong([
    songRow('Neon Nights', 'accepted', 'groover', 'Groover'),
    songRow('Neon Nights', 'rejected', 'groover', 'Groover'),
    songRow('Neon Nights', 'pending', 'dailyplaylists', 'Daily Playlists'),
    songRow('Afterglow', 'accepted', 'submithub', 'SubmitHub'),
  ]);
  assert.equal(songs.length, 2, 'two songs');
  const neon = songs.find((s) => s.track === 'Neon Nights');
  assert.equal(neon.pitched, 3);
  assert.equal(neon.responded, 2, 'accepted + rejected');
  assert.equal(neon.accepted, 1);
  assert.equal(neon.placed, 1, 'placed === accepted (CONTRACT 2)');
  assert.equal(neon.acceptanceRate, 50, '1/2 resolved');
  assert.equal(neon.acceptanceDisplay, '50.0%');
});

test('computeBySong: ordering is pitched desc, accepted desc, then title asc', async () => {
  const { computeBySong } = await loadCompute();
  const songs = computeBySong([
    // 'Borealis' and 'Aurora' tie on pitched=2; Borealis has more accepted.
    songRow('Aurora', 'rejected', 'groover', 'Groover'),
    songRow('Aurora', 'pending', 'groover', 'Groover'),
    songRow('Borealis', 'accepted', 'groover', 'Groover'),
    songRow('Borealis', 'pending', 'groover', 'Groover'),
    // 'zenith' (lowercase) ties with 'Apex' on pitched=1/accepted=0 → title asc,
    // case-insensitive, so Apex < zenith.
    songRow('zenith', 'pending', 'groover', 'Groover'),
    songRow('Apex', 'pending', 'groover', 'Groover'),
    // Top song: 3 pitches.
    songRow('Comet', 'pending', 'groover', 'Groover'),
    songRow('Comet', 'pending', 'groover', 'Groover'),
    songRow('Comet', 'pending', 'groover', 'Groover'),
  ]);
  assert.deepEqual(songs.map((s) => s.track), ['Comet', 'Borealis', 'Aurora', 'Apex', 'zenith']);
});

test('computeBySong: per-platform split counts pitched/accepted per service', async () => {
  const { computeBySong } = await loadCompute();
  const songs = computeBySong([
    songRow('Neon Nights', 'accepted', 'groover', 'Groover'),
    songRow('Neon Nights', 'rejected', 'groover', 'Groover'),
    songRow('Neon Nights', 'accepted', 'dailyplaylists', 'Daily Playlists'),
    songRow('Neon Nights', 'pending', 'dailyplaylists', 'Daily Playlists'),
    songRow('Neon Nights', 'pending', 'dailyplaylists', 'Daily Playlists'),
  ]);
  const neon = songs[0];
  // Platforms sort pitched desc → Daily Playlists (3) before Groover (2).
  assert.deepEqual(
    neon.platforms.map((p) => `${p.name} ${p.pitched}/${p.accepted}`),
    ['Daily Playlists 3/1', 'Groover 2/1'],
  );
});

test('computeBySong: rows with no recorded track collect into one bucket, listed last', async () => {
  const { computeBySong } = await loadCompute();
  const songs = computeBySong([
    songRow('', 'pending', 'groover', 'Groover'),
    songRow('Neon Nights', 'accepted', 'groover', 'Groover'),
    songRow('', 'accepted', 'submithub', 'SubmitHub'),
    songRow('', 'rejected', 'submithub', 'SubmitHub'),
    songRow(undefined, 'pending', 'groover', 'Groover'), // non-string → bucket too
  ]);
  assert.equal(songs.length, 2, 'one real song + one bucket');
  const bucket = songs[songs.length - 1];
  assert.equal(bucket.isNoTrack, true, 'bucket flagged');
  assert.equal(bucket.track, '');
  assert.equal(bucket.pitched, 4, 'bucket has MORE pitches than the real song yet still sorts last');
  assert.equal(bucket.accepted, 1);
  assert.equal(songs[0].track, 'Neon Nights', 'real song first');
});

test('computeBySong: acceptanceDisplay is "—" when nothing resolved; no-platform rows keep totals', async () => {
  const { computeBySong } = await loadCompute();
  const songs = computeBySong([
    songRow('Neon Nights', 'pending', '', ''),
    songRow('Neon Nights', 'pending', null, null),
  ]);
  const neon = songs[0];
  assert.equal(neon.acceptanceRate, null, 'no resolved rows → null rate');
  assert.equal(neon.acceptanceDisplay, '—', 'em-dash, not 0%/NaN');
  assert.equal(neon.pitched, 2, 'platform-less rows still count toward the song');
  assert.deepEqual(neon.platforms, [], 'no fabricated platform entries');
});

test('computeBySong: empty / non-array input → []', async () => {
  const { computeBySong } = await loadCompute();
  assert.deepEqual(computeBySong([]), []);
  assert.deepEqual(computeBySong(null), []);
});
