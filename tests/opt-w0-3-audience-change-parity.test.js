'use strict';

// optimize-16 wave 0, unit 0.3 (2026-09-25) — ONE definition, two runtimes.
//
// The audience-change rule lives in the main process
// (electron/v2/read-models/presentation/audience-change.js) and is mirrored for
// the renderer (renderer/social/adapters/_shared/audience-change.js). This file
// fails when one side changes alone:
//   1. the mirror region is textually identical to the main module;
//   2. both produce the same record for every fixture and option;
//   3. Audience's chainedIndex (commit d46aedb4) uses the same source semantics;
//   4. screens/today/source-span.js is a thin re-export of the shared rule;
//   5. the trends adapter names every series' measure and never hands a
//      listener gauge out as followers (Delia Marsh: +17 followers, +310
//      monthly listeners — the Today strip printed "+310 followers").

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MAIN_PATH = path.join(ROOT, 'electron/v2/read-models/presentation/audience-change.js');
const TWIN_PATH = path.join(ROOT, 'renderer/social/adapters/_shared/audience-change.js');
const MAIN = require(MAIN_PATH);

const pts = (rows) => rows.map(([date, value, source]) => (source === undefined
  ? { date, value } : { date, value, source }));

const FIXTURES = {
  deliaSpotifyFollowers: pts([['2026-08-30', 4699, null], ['2026-09-07', 4703, null], ['2026-09-12', 4706, null], ['2026-09-13', 4708, null], ['2026-09-20', 4716, null]]),
  deliaSpotifyListeners: pts([['2026-08-30', 12504], ['2026-09-07', 12930], ['2026-09-12', 12991], ['2026-09-13', 12947], ['2026-09-20', 12814]]),
  maxFacebook: pts([['2026-08-24', 13543, 'og_likes'], ['2026-08-31', 13532, 'og_likes'], ['2026-09-08', 13521, 'og_likes'], ['2026-09-14', 13520, 'og_likes'], ['2026-09-21', 15845, 'exact']]),
  maxInstagram: pts([['2026-08-10', 27885, null], ['2026-08-11', 27876, 'exact'], ['2026-08-18', 27944, null], ['2026-08-24', 27957, 'exact'], ['2026-08-31', 27950, 'exact'], ['2026-09-08', 27952, 'exact'], ['2026-09-14', 27951, 'exact'], ['2026-09-21', 36802, 'exact']]),
  maxYoutube2: pts([['2026-05-11', 3000, 'unknown'], ['2026-05-18', 3000, 'unknown'], ['2026-05-28', 13900, null], ['2026-05-31', 14100, null]]),
  missing: pts([['2026-09-06', null], ['2026-09-12', ''], ['2026-09-19', 5]]),
  empty: [],
  unordered: pts([['2026-09-21', 12, 'exact'], ['2026-09-01', 10, 'exact'], ['2026-09-14', 11, 'exact']]),
  identicalAcrossSwitch: pts([['2026-09-01', 500, 'og_likes'], ['2026-09-08', 500, 'exact'], ['2026-09-15', 510, 'exact']]),
};
const OPTIONS = [
  {},
  { measure: 'followers', windowDays: 7, baseline: 'at-or-before' },
  { measure: 'followers', windowDays: 30 },
  { measure: 'monthly_listeners', windowDays: 90, baseline: 'at-or-before' },
  { measure: 'subscribers', endDate: '2026-09-15' },
  { measure: 'followers', windowDays: 0 },
];

function mirrorRegion(text, start, end) {
  const a = text.indexOf(start);
  const b = text.indexOf(end, a);
  assert.ok(a >= 0 && b > a, 'mirror markers present');
  return text.slice(a, b);
}

test('parity · the renderer mirror is textually identical to the main module', () => {
  const main = fs.readFileSync(MAIN_PATH, 'utf8');
  const twin = fs.readFileSync(TWIN_PATH, 'utf8');
  const mainBody = mirrorRegion(main, 'const DAY_MS = 86400000;', 'module.exports = {').trim();
  const twinBody = mirrorRegion(twin, 'const DAY_MS = 86400000;', '// (end mirror)')
    .replace(/^export (const|function) /gm, '$1 ')
    .trim();
  assert.equal(twinBody, mainBody, 'edit BOTH audience-change modules or neither');
});

test('parity · main and renderer produce the same record for every fixture and option', async () => {
  const TWIN = await import(TWIN_PATH);
  for (const [name, points] of Object.entries(FIXTURES)) {
    for (const opts of OPTIONS) {
      assert.deepEqual(TWIN.audienceChange(points, opts), MAIN.audienceChange(points, opts), `${name} ${JSON.stringify(opts)}`);
    }
    assert.deepEqual(TWIN.sameSourceSpan(points), MAIN.sameSourceSpan(points), `${name} span`);
  }
});

test('parity · Audience chainedIndex uses the same source semantics as audienceChange', async () => {
  const TWIN = await import(TWIN_PATH);
  const { chainedIndex } = await import(path.join(ROOT, 'renderer/social/adapters/explore-audience-adapter.js'));
  for (const [name, points] of Object.entries(FIXTURES)) {
    const usable = MAIN.readings(points);
    const chain = chainedIndex(usable);
    // Same per-point source key.
    chain.points.forEach((p, i) => {
      assert.equal(p.source, TWIN.sourceKey(usable[i]), `${name} point ${i}`);
    });
    // A switch the chain draws is a source change sameSourceSpan also sees,
    // and a value-changing source switch always shows up in the chain.
    const span = MAIN.sameSourceSpan(usable);
    if (chain.switches.length) assert.equal(span.changed, true, `${name}: chain switch ⇒ span changed`);
    for (const sw of chain.switches) {
      const i = usable.findIndex((p) => p.date === sw.date);
      assert.notEqual(TWIN.sourceKey(usable[i]), TWIN.sourceKey(usable[i - 1]), `${name} ${sw.date}`);
    }
  }
  // The real cases: Facebook og_likes→exact and youtube_2 unknown→untagged are
  // both switches to the chain AND to the change rule.
  for (const name of ['maxFacebook', 'maxYoutube2']) {
    assert.equal(chainedIndex(FIXTURES[name]).switches.length, 1, name);
    assert.equal(MAIN.sameSourceSpan(FIXTURES[name]).changed, true, name);
  }
});

test('parity · screens/today/source-span.js is a thin re-export of the shared rule', async () => {
  const TWIN = await import(TWIN_PATH);
  const span = await import(path.join(ROOT, 'renderer/social/screens/today/source-span.js'));
  assert.equal(span.sameSourceSpan, TWIN.sameSourceSpan);
  assert.equal(span.withSources, TWIN.withSources);
  const text = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/today/source-span.js'), 'utf8');
  assert.ok(!/function\s+\w+\s*\(/.test(text), 'no logic of its own');
});

// ── the trends adapter names its series ─────────────────────────────────────

function deliaHistoryPayload() {
  const follower = FIXTURES.deliaSpotifyFollowers.map((p) => ({ ...p }));
  const listener = FIXTURES.deliaSpotifyListeners.map((p) => ({ ...p }));
  return {
    artist: { id: 'kit', name: 'Delia Marsh' },
    rangeStart: '2026-08-21', rangeEnd: '2026-09-20', snapshotCount: 5,
    platforms: [
      {
        platformKey: 'spotify', basePlatform: 'spotify',
        currentValue: 12814, firstValue: 12504, changePct: 2.5,
        points: listener, // the read model's streaming PRIMARY = monthly listeners
        followerSeries: { currentValue: 4716, firstValue: 4699, changePct: 0.4, points: follower },
        listenerSeries: { currentValue: 12814, firstValue: 12504, changePct: 2.5, points: listener },
      },
      {
        platformKey: 'youtube', basePlatform: 'youtube', currentValue: 843, firstValue: 841, changePct: 0.2,
        points: pts([['2026-09-01', 841], ['2026-09-20', 843]]),
        followerSeries: { currentValue: 843, firstValue: 841, points: pts([['2026-09-01', 841, 'exact'], ['2026-09-20', 843, 'exact']]) },
        listenerSeries: null,
      },
    ],
  };
}

test('trends adapter · every series names its measure; the listener gauge is never "followers"', async () => {
  globalThis.window = globalThis.window || {};
  window.api = { data: { history: async () => deliaHistoryPayload() } };
  const { loadTrendsVM } = await import(path.join(ROOT, 'renderer/social/adapters/trends-adapter.js'));
  const vm = await loadTrendsVM('kit', { rangeDays: 30 });
  const sp = vm.platforms.find((p) => p.platformKey === 'spotify');
  assert.equal(sp.metric, 'monthly_listeners', 'the primary series of a streaming base is its listener gauge');
  assert.equal(sp.followerSeries.metric, 'followers');
  assert.equal(sp.listenerSeries.metric, 'monthly_listeners');
  assert.equal(sp.audience.followers.change, 17);
  assert.equal(sp.audience.followers.noun, 'followers');
  assert.equal(sp.audience.monthlyListeners.change, 310);
  assert.equal(sp.audience.monthlyListeners.noun, 'monthly listeners');

  const yt = vm.platforms.find((p) => p.platformKey === 'youtube');
  assert.equal(yt.metric, 'subscribers');
  assert.equal(yt.audience.followers.measure, 'subscribers');
  assert.equal(yt.audience.monthlyListeners, null);
});

test('trends adapter · absent is not 0: a null value is dropped, a missing stat stays null', async () => {
  globalThis.window = globalThis.window || {};
  window.api = {
    data: {
      history: async () => ({
        artist: { id: 'a', name: 'A' },
        platforms: [{
          platformKey: 'apple', basePlatform: 'apple', currentValue: null, firstValue: null,
          points: [{ date: '2026-09-12', value: null }, { date: '2026-09-19', value: 41 }],
          followerSeries: null,
          listenerSeries: { currentValue: 41, firstValue: null, points: [{ date: '2026-09-12', value: null }, { date: '2026-09-19', value: 41 }] },
        }],
      }),
    },
  };
  const { loadTrendsVM } = await import(path.join(ROOT, 'renderer/social/adapters/trends-adapter.js'));
  const vm = await loadTrendsVM('a');
  const p = vm.platforms[0];
  assert.equal(p.currentValue, null);
  assert.equal(p.firstValue, null);
  assert.deepEqual(p.points, [{ date: '2026-09-19', value: 41 }]);
  assert.deepEqual(p.listenerSeries.points, [{ date: '2026-09-19', value: 41 }]);
  assert.equal(p.listenerSeries.firstValue, null);
  assert.equal(p.audience.monthlyListeners.ok, false);
  assert.equal(p.audience.monthlyListeners.reason, 'one-reading');
});

test('renderer · platformAudienceChange reads the NAMED series, formatAudienceChange prints its noun and step', async () => {
  const TWIN = await import(TWIN_PATH);
  const platform = {
    platformKey: 'spotify', basePlatform: 'spotify',
    points: FIXTURES.deliaSpotifyListeners, // primary — must NOT be used
    followerSeries: { points: FIXTURES.deliaSpotifyFollowers },
    listenerSeries: { points: FIXTURES.deliaSpotifyListeners },
  };
  const f = TWIN.platformAudienceChange(platform, { measure: 'followers' });
  assert.equal(f.change, 17);
  const ff = TWIN.formatAudienceChange(f);
  assert.equal(ff.label, '+17 followers');
  assert.match(ff.window, /Aug 30.*→.*Sep 20/);

  const l = TWIN.platformAudienceChange(platform, { measure: 'monthly_listeners' });
  assert.equal(TWIN.formatAudienceChange(l).label, '+310 monthly listeners');

  const ig = TWIN.platformAudienceChange({ platformKey: 'instagram', basePlatform: 'instagram', followerSeries: { points: FIXTURES.maxInstagram } },
    { measure: 'followers', windowDays: 30 });
  const igf = TWIN.formatAudienceChange(ig);
  assert.equal(igf.label, '+8,845 followers');
  assert.match(igf.step, /^\+8,851 between Sep 14.* and Sep 21/);

  const fb = TWIN.platformAudienceChange({ platformKey: 'facebook', basePlatform: 'facebook', followerSeries: { points: FIXTURES.maxFacebook } },
    { measure: 'followers', windowDays: 7, baseline: 'at-or-before' });
  const fbf = TWIN.formatAudienceChange(fb);
  assert.equal(fbf.value, null);
  assert.equal(fbf.label, null);
  assert.match(fbf.reason, /count source changed/);
});
