'use strict';

// VISUAL-FIRST-17 — release page "Streams across all services": brand logos + one
// stacked bar instead of sentences and a "Data through" column. Honesty phrases stay
// rendered (foot lines, ⓘ data-pop / aria-label); numbers are unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

function vmFixture() {
  return {
    id: 'rel-sept', title: 'September', releaseType: 'Single', releaseDate: '2026-05-08T00:00:00Z', artworkUrl: null, placements: [],
    sparkChart: { hasData: false, dates: [], series: [] },
    lanesWeekly: { abs: 958, current: 23393, prior: 22423, perPlatform: [], notCaptured: [{ platform: 'soundcloud', lastCapture: '2026-05-25' }], joined: [], basisChanged: [], unconfirmed: [] },
    combinedGain: {
      gain: 958, perWeek: 958, pct: null, fromDate: '2026-09-12', toDate: '2026-09-20', spanRange: { min: 7, max: 8 }, everySpanIsWindow: false,
      coverage: { n: 2, of: 3 }, tracks: null, includedPlatforms: ['spotify', 'applemusic'],
      excludedPlatforms: [{ platform: 'soundcloud', label: 'SoundCloud', reason: 'not-read-recently', dataThrough: '2026-05-25' }],
    },
    combinedLifetime: { value: 23167, services: 3, coverage: { n: 3, of: 3 }, dataThroughFrom: '2026-05-25', dataThroughTo: '2026-09-20', dataThroughByPlatform: [], tracks: { withReading: 1, total: 1 } },
    lifetimeByPlatform: [
      { platform: 'spotify', label: 'Spotify', lifetime: 22644, dataThrough: '2026-09-20', gain: 899, spanDays: 8, perWeek: 786.6, fromDate: '2026-09-12', toDate: '2026-09-20', included: true, excludedReason: null },
      { platform: 'applemusic', label: 'Apple Music', lifetime: 521, dataThrough: '2026-09-19', gain: 59, spanDays: 7, perWeek: 59, fromDate: '2026-09-12', toDate: '2026-09-19', included: true, excludedReason: null },
      { platform: 'soundcloud', label: 'SoundCloud', lifetime: 2, dataThrough: '2026-05-25', gain: null, spanDays: null, included: false, excludedReason: 'not-read-recently' },
    ],
    tracksCoverage: { n: 1, of: 1 }, lanesTable: [],
  };
}
const ctx = () => ({ activeArtistId: 'a', artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-09-27', releases: [], report: null } });

async function servicesTable() {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vmFixture(), ctx());
  const a = html.indexOf('id="rp-services"');
  assert.ok(a > 0, 'per-service table rendered');
  return html.slice(a, html.indexOf('</table>', a));
}

async function streamsPanel() {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vmFixture(), ctx());
  const a = html.indexOf('id="rp-streams"');
  assert.ok(a > 0, 'streams panel rendered');
  const b = html.indexOf('</section>', a);
  return html.slice(a, b);
}

test('vf-release: one stacked bar, no Data through column, grey sub-sentences gone', async () => {
  const p = await streamsPanel();
  assert.equal((p.match(/class="sv-bar-seg"/g) || []).length, 2, 'a bar segment per gaining service');
  assert.match(p, /data-testid="rp-combined-gain"/);
  assert.doesNotMatch(p, /Data through<\/th>/);
  assert.doesNotMatch(p, /class="rp-combined-sub n"/);
  // 1.9 Plan D Releases, Task 8: the per-service rows are their own kit table;
  // the service's name is written beside its logo there.
  assert.match(await servicesTable(), /<span class="rp-svc-name">Spotify<\/span>/, 'name beside the logo');
  // the sentence moved behind the ⓘ (data-pop / aria-label), not deleted
  assert.match(p, /data-pop="fk:[^"]*across 2 of 3 services, over 7–8 days/);
  assert.match(p, /aria-label="About this breakdown: [^"]*across 2 of 3 services/);
});

test('vf-release r2: honesty notes live in the panel ⓘ, not in foot sentences', async () => {
  const p = await streamsPanel();
  assert.match(p, /Left out of the gained figure: SoundCloud \(not read in the last week\)/);
  assert.match(p, /services that count plays, not streams; the totals above count them as streams/);
  assert.equal((p.match(/class="rp-foot vf-foot-line"/g) || []).length, 0);
  // R1b ruling 3 (Task 3): these notes run past 80 characters, so the ⓘ keeps a
  // short hint and the whole note is drawn in the panel foot.
  assert.doesNotMatch(p, /data-pop="[^"]*Left out of the gained figure/, 'the long note is not a tip');
  assert.match(p, /<span class="pa-foot__t">Left out of the gained figure: SoundCloud/, 'the note is drawn whole in the panel foot');
});

// 1.9 Plan D Releases, Task 8 (controller ruling 9): a stale row's age is its
// own Read column (the meter's lit count and the date, never colour alone),
// and its reason is words in the Gained cell.
test('vf-release: stale row says its age in the Read column and its reason in words; the total carries a coverage row', async () => {
  const p = await streamsPanel();
  const t = await servicesTable();
  const i = t.indexOf('data-row="soundcloud"');
  const tr = t.slice(i, t.indexOf('</tr>', i));
  assert.match(tr, /data-age="late"[\s\S]*May 25/);
  assert.match(tr, /left out, not read in the last week/);
  assert.match(p, /class="sv-cov"/, 'coverage row beside Total so far when a service lags');
  assert.match(t, /<span class="rp-when n" title="Sep 12 → Sep 20 · ≈ \+787 per 7 days">8 days<\/span>/, 'between readings shows the span; range and rate in title');
});
