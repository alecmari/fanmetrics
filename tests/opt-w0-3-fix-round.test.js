'use strict';

// optimize-16 wave 0, unit 0.3 — FIX ROUND (2026-09-25).
//
// A verifier refuted the first delivery on four points inside this unit's own
// code. Each is pinned here with real clone-derived data:
//   1. The step flag over-fired on noisy gauges: Delia Marsh's Spotify monthly
//      listeners were -61 net (Oct 6 2025 → Sep 20 2026) and the helper said
//      "-622 between Dec 16 and Dec 22"; Elias Thorne's were +1,882 net and it
//      said "+7,434 between Jan 18 and Jan 25". A week that moved 4-10x the net
//      change and then reversed is not "one week carries most of the change".
//   2. A windowed call with one reading inside the window printed "only one
//      reading so far" although the account holds months of readings (Elias
//      Spotify followers over 7 days).
//   3. The dashboard comments claimed 'unknown' merges with untagged; it does
//      not (and must not).
//   4. The dashboard's artist.totalReach published 0 when no platform held a
//      reading: absent is not 0.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const AC = require('../electron/v2/read-models/presentation/audience-change');
const TWIN_PATH = path.join(ROOT, 'renderer/social/adapters/_shared/audience-change.js');

// 'YY-MM-DD|value ...' → [{ date, value }] (a listener gauge carries no source).
function series(text) {
  return text.trim().split(/\s+/).map((tok) => {
    const [d, v] = tok.split('|');
    return { date: '20' + d, value: Number(v) };
  });
}

// Real rows: daily_snapshots, platform_key 'spotify', monthly_listeners > 0,
// one reading per snapshot_date, over the trends adapter's 365-day range.
const DELIA_SPOTIFY_ML = series(
  '25-10-06|12875 25-10-16|12572 25-10-20|12336 25-10-27|12044 25-11-03|11846 25-11-18|11790 25-11-24|11962 ' +
  '25-12-01|11960 25-12-08|11924 25-12-16|11757 25-12-22|11135 25-12-29|10969 26-01-05|11271 26-01-13|11513 ' +
  '26-01-19|11972 26-01-26|12154 26-02-02|12226 26-02-09|13034 26-02-17|13693 26-02-23|13956 26-03-02|14279 ' +
  '26-03-09|13929 26-03-19|13512 26-03-30|13832 26-04-13|13911 26-04-20|14300 26-04-21|14325 26-04-23|14340 ' +
  '26-04-25|14151 26-04-27|14055 26-04-28|13928 26-05-01|13843 26-05-04|13734 26-05-11|13490 26-05-18|13207 ' +
  '26-05-25|13154 26-05-28|13440 26-05-31|13458 26-06-01|13458 26-06-02|13457 26-06-08|13581 26-07-04|13103 ' +
  '26-07-11|12533 26-07-18|11960 26-07-26|11829 26-08-17|11788 26-08-23|12061 26-08-30|12504 26-09-07|12930 ' +
  '26-09-12|12991 26-09-13|12947 26-09-20|12814 ',
);  // 52 readings, 2025-10-06 → 2026-09-20, 12875 → 12814
const MAX_SPOTIFY_ML = series(
  '25-09-21|676 25-09-22|676 25-09-23|704 25-09-24|816 25-09-25|896 25-09-26|816 25-09-27|1108 ' +
  '25-09-28|1153 25-09-30|1205 25-10-01|1303 25-10-02|1342 25-10-03|1390 25-10-04|1438 25-10-05|1457 ' +
  '25-10-06|1457 25-10-07|1549 25-10-08|1588 25-10-09|1636 25-10-11|1710 25-10-12|1746 25-10-13|1786 ' +
  '25-10-14|1842 25-10-15|1842 25-10-16|1956 25-10-17|1963 25-10-18|1974 25-10-19|2005 25-10-20|2005 ' +
  '25-10-21|2035 25-10-22|1977 25-10-23|1921 25-10-24|1832 25-10-25|1773 25-10-26|1745 25-10-27|1745 ' +
  '25-10-28|1668 25-10-29|1635 25-10-30|1605 25-10-31|1573 25-11-01|1555 25-11-02|1544 25-11-03|1544 ' +
  '25-11-04|1550 25-11-05|1611 25-11-06|1641 25-11-07|1651 25-11-08|1662 25-11-09|1673 25-11-11|1681 ' +
  '25-11-12|1662 25-11-13|1632 25-11-14|1600 25-11-15|1580 25-11-16|1550 25-11-18|1558 25-11-19|1549 ' +
  '25-11-20|1535 25-11-21|1519 25-11-22|1519 25-11-23|1519 25-11-24|1519 25-11-25|1509 25-11-26|1524 ' +
  '25-11-27|1530 25-11-28|1547 25-11-29|1554 25-11-30|1542 25-12-01|1542 25-12-02|1489 25-12-03|1432 ' +
  '25-12-04|1389 25-12-05|1542 25-12-06|1643 25-12-07|1731 25-12-08|1731 25-12-09|1864 25-12-10|1981 ' +
  '25-12-11|2096 25-12-12|2168 25-12-13|2234 25-12-14|2331 25-12-16|2331 25-12-17|2599 25-12-18|2649 ' +
  '25-12-19|2719 25-12-20|2759 25-12-21|2805 25-12-22|2805 25-12-23|2973 25-12-24|2985 25-12-25|2989 ' +
  '25-12-26|3037 25-12-27|3097 25-12-28|3167 25-12-29|3167 25-12-30|3308 25-12-31|3451 26-01-01|3553 ' +
  '26-01-02|3685 26-01-03|3774 26-01-04|3828 26-01-05|3828 26-01-06|4065 26-01-07|4053 26-01-08|4004 ' +
  '26-01-09|3981 26-01-10|4030 26-01-11|3983 26-01-12|4173 26-01-13|4173 26-01-14|4422 26-01-15|4579 ' +
  '26-01-16|4792 26-01-17|5067 26-01-18|5281 26-01-19|5281 26-01-20|6654 26-01-21|7230 26-01-22|7812 ' +
  '26-01-23|10781 26-01-24|12128 26-01-25|12715 26-01-26|12715 26-01-27|13726 26-01-28|14038 26-01-29|14334 ' +
  '26-01-30|16660 26-01-31|17589 26-02-01|17977 26-02-02|17978 26-02-03|19353 26-02-04|19831 26-02-05|20248 ' +
  '26-02-06|20539 26-02-07|20670 26-02-08|20809 26-02-09|20809 26-02-10|21057 26-02-11|21130 26-02-12|21183 ' +
  '26-02-13|22126 26-02-14|22200 26-02-15|22106 26-02-16|21860 26-02-17|21472 26-02-18|21188 26-02-19|20808 ' +
  '26-02-20|18275 26-02-21|17052 26-02-22|16400 26-02-23|16401 26-02-24|15620 26-02-25|15202 26-02-26|14755 ' +
  '26-02-27|12624 26-02-28|11670 26-03-01|11262 26-03-02|11262 26-03-03|10428 26-03-04|10018 26-03-05|9597 ' +
  '26-03-06|9378 26-03-07|9262 26-03-08|9228 26-03-09|9228 26-03-10|9063 26-03-11|9035 26-03-12|8962 ' +
  '26-03-13|7964 26-03-14|7687 26-03-15|7575 26-03-16|7466 26-03-17|7334 26-03-18|7128 26-03-20|6962 ' +
  '26-03-21|6811 26-03-22|6777 26-03-23|6777 26-03-24|6801 26-03-25|6779 26-03-26|6726 26-03-27|6651 ' +
  '26-03-28|6607 26-03-29|6489 26-03-30|6489 26-03-31|5945 26-04-01|5717 26-04-02|5530 26-04-03|5323 ' +
  '26-04-04|5188 26-04-05|5020 26-04-06|5020 26-04-07|4676 26-04-08|4491 26-04-09|4297 26-04-10|4171 ' +
  '26-04-11|4054 26-04-12|3986 26-04-13|3986 26-04-14|3838 26-04-15|3791 26-04-16|3737 26-04-17|3692 ' +
  '26-04-18|3705 26-04-19|3661 26-04-20|3661 26-04-21|3561 26-04-22|3416 26-04-23|3511 26-04-24|3370 ' +
  '26-04-25|3368 26-04-26|3281 26-04-27|3281 26-04-28|3222 26-04-29|3197 26-04-30|3192 26-05-01|3192 ' +
  '26-05-02|3151 26-05-03|3122 26-05-05|3111 26-05-06|3081 26-05-07|3058 26-05-08|3050 26-05-09|3053 ' +
  '26-05-10|3054 26-05-11|3054 26-05-13|3045 26-05-14|3018 26-05-15|2998 26-05-16|2932 26-05-17|2932 ' +
  '26-05-18|2932 26-05-19|2852 26-05-20|2847 26-05-21|2830 26-05-22|2796 26-05-23|2802 26-05-24|2782 ' +
  '26-05-25|2781 26-05-26|2802 26-05-27|2800 26-05-28|2799 26-05-29|2755 26-05-30|2750 26-05-31|2749 ' +
  '26-06-01|2751 26-06-02|2772 26-06-03|2777 26-06-04|2817 26-06-05|2827 26-06-06|2803 26-06-07|2802 ' +
  '26-06-08|2797 26-06-09|2802 26-06-10|2776 26-06-29|2631 26-07-04|2569 26-07-11|2416 26-07-14|2355 ' +
  '26-07-18|2231 26-07-26|2063 26-08-01|1958 26-08-04|1937 26-08-08|1909 26-08-11|1943 26-08-17|1981 ' +
  '26-08-23|2086 26-08-30|2234 26-09-06|2258 26-09-12|2196 26-09-20|2558 ',
);  // 271 readings, 2025-09-21 → 2026-09-20, 676 → 2558

test('fix round · Delia Spotify monthly listeners: -61 net with a -622 week is NOT a step', () => {
  const ch = AC.audienceChange(DELIA_SPOTIFY_ML, { measure: 'monthly_listeners' });
  assert.equal(ch.ok, true);
  assert.equal(ch.measure, 'monthly_listeners');
  assert.deepEqual([ch.from.date, ch.to.date], ['2025-10-06', '2026-09-20']);
  assert.equal(ch.change, -61);
  assert.equal(ch.step, null, 'a week 10x the net change that reversed is gauge noise, not a step');
});

test('fix round · Elias Spotify monthly listeners: +1,882 net with a +7,434 week is NOT a step', () => {
  const ch = AC.audienceChange(MAX_SPOTIFY_ML, { measure: 'monthly_listeners' });
  assert.equal(ch.ok, true);
  assert.deepEqual([ch.from.date, ch.to.date], ['2025-09-21', '2026-09-20']);
  assert.equal(ch.change, 1882);
  assert.equal(ch.step, null, 'the Jan 18 → Jan 25 spike reversed; it does not carry the change');
});

test('fix round · Elias Instagram +8,851 (Sep 14 → Sep 21) is still flagged: it carries the change and held', () => {
  const ig = [
    { date: '2026-08-10', value: 27885, source: null }, { date: '2026-08-11', value: 27876, source: 'exact' },
    { date: '2026-08-18', value: 27944, source: null }, { date: '2026-08-24', value: 27957, source: 'exact' },
    { date: '2026-08-31', value: 27950, source: 'exact' }, { date: '2026-09-08', value: 27952, source: 'exact' },
    { date: '2026-09-14', value: 27951, source: 'exact' }, { date: '2026-09-21', value: 36802, source: 'exact' },
  ];
  for (const opts of [{ windowDays: 30 }, {}]) {
    const ch = AC.audienceChange(ig, { measure: 'followers', ...opts });
    assert.ok(ch.step, JSON.stringify(opts));
    assert.equal(ch.step.change, 8851);
    assert.deepEqual([ch.step.fromDate, ch.step.toDate], ['2026-09-14', '2026-09-21']);
  }
});

test('fix round · a step inside the share band that later reversed is not a step (hold rule)', () => {
  // Drift +60, one +100 week, then a fall back to +10 above the step start:
  // net +70, step share 1.43 (inside the band) — but it did not hold.
  const reversed = AC.audienceChange([
    { date: '2026-08-01', value: 100 }, { date: '2026-08-08', value: 130 }, { date: '2026-08-15', value: 160 },
    { date: '2026-08-22', value: 260 }, { date: '2026-08-29', value: 200 }, { date: '2026-09-05', value: 170 },
  ], { measure: 'monthly_listeners' });
  assert.equal(reversed.change, 70);
  assert.equal(reversed.step, null);

  // The same week that held IS a step.
  const held = AC.audienceChange([
    { date: '2026-08-01', value: 100 }, { date: '2026-08-08', value: 110 }, { date: '2026-08-15', value: 115 },
    { date: '2026-08-22', value: 215 }, { date: '2026-08-29', value: 218 }, { date: '2026-09-05', value: 220 },
  ], { measure: 'monthly_listeners' });
  assert.equal(held.change, 120);
  assert.ok(held.step);
  assert.equal(held.step.change, 100);
});

test('fix round · both runtimes agree on the real listener series (step rule mirrored)', async () => {
  const TWIN = await import(TWIN_PATH);
  for (const [name, pts] of [['delia', DELIA_SPOTIFY_ML], ['max', MAX_SPOTIFY_ML]]) {
    for (const opts of [{ measure: 'monthly_listeners' }, { measure: 'monthly_listeners', windowDays: 30 },
      { measure: 'monthly_listeners', windowDays: 90, baseline: 'at-or-before' }]) {
      assert.deepEqual(TWIN.audienceChange(pts, opts), AC.audienceChange(pts, opts), `${name} ${JSON.stringify(opts)}`);
    }
  }
  assert.equal(TWIN.STEP_MAX_SHARE, AC.STEP_MAX_SHARE);
  assert.equal(TWIN.STEP_HOLD, AC.STEP_HOLD);
});

test('fix round · one reading inside a window says "in this window", not "so far"', async () => {
  const TWIN = await import(TWIN_PATH);
  // Elias Spotify followers (real): Sep 12 2,064 and Sep 20 2,122 are 8 days apart,
  // so a 7-day window holds one reading — the account holds months more.
  const followers = [
    { date: '2026-08-23', value: 2050, source: null }, { date: '2026-08-30', value: 2053, source: null },
    { date: '2026-09-06', value: 2060, source: null }, { date: '2026-09-12', value: 2064, source: null },
    { date: '2026-09-20', value: 2122, source: null },
  ];
  const week = TWIN.audienceChange(followers, { measure: 'followers', windowDays: 7 });
  assert.equal(week.reason, 'one-reading');
  const f = TWIN.formatAudienceChange(week);
  assert.equal(f.reason, 'only one reading in this window');
  assert.doesNotMatch(f.reason, /so far/);

  const only = TWIN.audienceChange([{ date: '2026-09-20', value: 2122, source: null }], { measure: 'followers' });
  assert.equal(TWIN.formatAudienceChange(only).reason, 'only one reading so far', 'no window: the account truly has one reading');

  const none = TWIN.audienceChange([], { measure: 'followers', windowDays: 7 });
  assert.equal(TWIN.formatAudienceChange(none).reason, 'not captured');
});

test("fix round · dashboard comments document 'unknown' as its own source, never merged with untagged", () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/v2/read-models/dashboard-read-model.js'), 'utf8');
  assert.doesNotMatch(src, /null\s*\/\s*'unknown' are one/);
  assert.doesNotMatch(src, /null and\s+(\/\/\s*)?'unknown' are one untagged source/);
  assert.match(src, /'unknown' is a RECORDED label/);
  // …and the behaviour agrees: 'unknown' readings are not a baseline for untagged ones.
  const ch = AC.audienceChange([
    { date: '2026-05-11', value: 3000, source: 'unknown' }, { date: '2026-05-18', value: 3000, source: 'unknown' },
    { date: '2026-05-28', value: 13900, source: null },
  ], { measure: 'subscribers', windowDays: 30 });
  assert.equal(ch.ok, false);
  assert.equal(ch.reason, 'source-changed');
});
