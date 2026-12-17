'use strict';

// fixtures/audience-page-fixture.cjs — the synthetic artist of
// tests/opt-w2a1-u26-page.test.js (copied verbatim, 2026-10-26), shared with
// the release-18 Audience overview tests: a steady account with one unusual
// jump, a page-likes → followers switch, a rounded YouTube count, windowed and
// stale listener gauges, Spotify's weekly demographics, one geography service,
// an Amazon source mix and a comment record.

const NOW = '2026-09-25T15:00:00.000Z';

function days(from, to, step) {
  const out = [];
  let t = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  while (t <= end) { out.push(new Date(t).toISOString().slice(0, 10)); t += step * 86400000; }
  return out;
}
const pt = (date, extra) => ({
  date, at: `${date}T18:00:00.000Z`, followers: null, source: null, displayed: null,
  monthlyListeners: null, listeners: null, window: null, origin: null, ...extra,
});

function fixture({ questions = true } = {}) {
  const weeks = days('2026-06-01', '2026-09-21', 7);           // Mondays → Sep 21 (a Monday)
  let ig = 27000;
  const igPts = weeks.map((d, i) => {
    if (d === '2026-09-21') return pt(d, { followers: 36802, source: 'exact' });
    ig += [12, 18, 25, 9, 30, 15, 21, 18, 11, 24, 17, 20, 16, 19, 14, 22][i % 16];
    return pt(d, { followers: ig, source: 'exact' });
  });
  const igBase = igPts[igPts.length - 2].followers;
  const tkPts = weeks.map((d, i) => pt(d, { followers: 88000 - i * 40, source: 'exact' }));
  const fbPts = weeks.map((d) => (d === '2026-09-21'
    ? pt(d, { followers: 15845, source: 'exact' })
    : pt(d, { followers: 13520, source: 'og_likes' })));
  const ytPts = weeks.map((d) => pt(d, { followers: d === '2026-09-21' ? 6720 : 6260, source: null }));
  const spFollow = weeks.map((d, i) => pt(d, { followers: i === 3 ? 0 : 2000 + i * 4, source: null }));
  const spMl = days('2026-06-02', '2026-09-20', 7).map((d) => (d >= '2026-08-30'
    ? pt(d, { monthlyListeners: d === '2026-09-20' ? 2558 : 2196, window: 'last_28_days' })
    : pt(d, { monthlyListeners: 2400 })));
  const amz = days('2026-06-02', '2026-09-20', 7).map((d) => {
    if (d >= '2026-08-30') return pt(d, { monthlyListeners: d === '2026-09-20' ? 24 : 17, window: 'last_7_days' });
    if (d >= '2026-07-20' && d <= '2026-08-05') return pt(d, { monthlyListeners: 523 + (d.charCodeAt(9) % 8) });
    return pt(d, { monthlyListeners: 14 });
  });
  const pandora = [pt('2026-09-13', { monthlyListeners: 6, window: 'l365' }), pt('2026-09-20', { monthlyListeners: 2, window: 'l365' })];
  const appleMl = days('2026-04-06', '2026-05-25', 7).map((d) => pt(d, { monthlyListeners: 41, origin: 'workbook-backfill' }));

  const accounts = [
    { platformKey: 'instagram', basePlatform: 'instagram', username: 'maxc<b>', persona: 'Elias', personaPrimary: true, enabled: true },
    { platformKey: 'tiktok', basePlatform: 'tiktok', username: 'maxc', persona: 'Elias', personaPrimary: true, enabled: true },
    { platformKey: 'facebook', basePlatform: 'facebook', username: 'maxpage', persona: 'Elias', personaPrimary: true, enabled: true },
    { platformKey: 'youtube', basePlatform: 'youtube', username: 'maxyt', persona: 'Synthman', personaPrimary: false, enabled: true },
    { platformKey: 'twitch', basePlatform: 'twitch', username: 'maxtw', persona: 'Synthman', personaPrimary: false, enabled: true },
    { platformKey: 'spotify', basePlatform: 'spotify', username: 'Elias Thorne', persona: 'Elias', personaPrimary: true, enabled: true },
  ];
  const posts = [
    { id: '11', platformKey: 'instagram', publishedAt: '2026-09-15T20:00:00.000Z', type: 'reel', caption: 'singing <i>live</i>', figure: { n: 4221780, noun: 'views', asOf: '2026-09-21' } },
    { id: '12', platformKey: 'instagram', publishedAt: '2026-09-17T20:00:00.000Z', type: 'photo', caption: 'shows', figure: { n: 82, noun: 'likes', asOf: '2026-09-21' } },
  ].concat(weeks.slice(0, 12).map((d, i) => ({ id: String(100 + i), platformKey: 'instagram', publishedAt: `${d}T12:00:00.000Z`, type: 'reel', caption: `p${i}`, figure: null })));

  const demoWin = (d, age, female) => ({
    capturedAt: d,
    gender: { period: 'last_28_days', rows: [{ label: 'female', pct: female, listeners: null }, { label: 'male', pct: 95 - female, listeners: null }, { label: 'unspecified', pct: 5, listeners: null }] },
    age: { period: 'last_28_days', rows: [{ label: '18-24', pct: 26, listeners: null }, { label: '25-34', pct: age, listeners: null }, { label: '35-44', pct: 13, listeners: null }] },
    audienceChange: { period: 'last_28_days', rows: [{ label: 'New listeners', pct: null, listeners: 1300 }, { label: 'Reactivated', pct: null, listeners: 575 }] },
    segments: null,
  });
  const spWins = ['2026-06-24', '2026-07-01', '2026-07-08', '2026-07-15', '2026-07-22', '2026-07-29', '2026-08-04', '2026-08-17', '2026-08-30', '2026-09-06', '2026-09-12', '2026-09-20']
    .map((d, i) => demoWin(d, 36 + (i % 3) * 0.5, 39.5 + (i % 4) * 0.4));
  const appleWins = ['2026-07-18', '2026-08-04'].map((d) => demoWin(d, 25, 42));

  const stop = (d, us, uk) => ({
    capturedAt: d, date: d, lead: '28 days ending',
    countries: [{ code: 'US', name: 'United States', value: us }, { code: 'GB', name: 'United Kingdom', value: uk }, { code: 'CA', name: 'Canada', value: 116 }],
    cities: [{ code: 'US', name: 'Kansas City', region: 'MO', value: 36 }, { code: 'PH', name: 'Quezon City', region: '00', value: 23 }],
  });
  return {
    unread: false,
    historyUnread: false,
    accounts: [],
    personaMap: { byPlatformKey: {}, names: ['Elias', 'Synthman'] },
    readings: {
      unread: false,
      anchor: '2026-09-21',
      accounts,
      series: [
        { platformKey: 'instagram', basePlatform: 'instagram', points: igPts },
        { platformKey: 'tiktok', basePlatform: 'tiktok', points: tkPts },
        { platformKey: 'facebook', basePlatform: 'facebook', points: fbPts },
        { platformKey: 'youtube', basePlatform: 'youtube', points: ytPts },
        { platformKey: 'spotify', basePlatform: 'spotify', points: spFollow.map((p, i) => ({ ...p, ...(spMl[i] ? { monthlyListeners: spMl[i].monthlyListeners, window: spMl[i].window, date: p.date } : {}) })) },
        { platformKey: 'amazon', basePlatform: 'amazon', points: amz },
        { platformKey: 'pandora', basePlatform: 'pandora', points: pandora },
        { platformKey: 'applemusic', basePlatform: 'applemusic', points: appleMl },
      ],
      posts,
      zip: [
        { platformKey: 'pandora', period: 'lifetime', capturedAt: '2026-06-10', captures: 2, areas: [{ zip: '660', value: 173 }, { zip: '346', value: 98 }] },
        { platformKey: 'pandora', period: 'l365', capturedAt: '2026-09-20', captures: 5, areas: [{ zip: '945', value: 12 }, { zip: '327', value: 4 }] },
      ],
      songs: [],
    },
    _igBase: igBase,
    demographics: [
      { platformKey: 'spotify', capturedAt: '2026-09-20', source: 'extension', gender: spWins[spWins.length - 1].gender, age: spWins[spWins.length - 1].age, segments: null, audienceChange: null, windows: spWins },
      { platformKey: 'apple', capturedAt: '2026-08-04', source: 'extension', gender: null, age: null, segments: null, audienceChange: null, windows: appleWins },
    ],
    geo: [{
      platformKey: 'spotify', capturedAt: '2026-09-20', source: 'extension',
      countries: { period: 'last_28_days', rows: stop('2026-09-20', 1016, 170).countries },
      cities: { period: 'last_28_days', rows: stop('2026-09-20', 1016, 170).cities },
      movement: { country: { available: false, rows: [], unpaired: [] }, city: { available: false, rows: [], unpaired: [] } },
      windowCount: 3,
      timeline: {
        key: 'spotify|last_28_days|last_28_days', hasCountry: true, hasCity: true,
        countryPeriod: 'last_28_days', cityPeriod: 'last_28_days',
        stops: [
          { ...stop('2026-06-24', 1184, 148), cities: [{ code: 'US', name: 'Kansas City', region: 'MO', value: 28 }] },
          stop('2026-09-12', 1100, 160),
          stop('2026-09-20', 1016, 170),
        ],
      },
      unitWord: 'listeners', countryPartial: false, cityPartial: false,
    }],
    capability: [
      { platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
      { platformKey: 'instagram', demographics: 'not-provided-by-platform', geoCountry: 'not-provided-by-platform', geoCity: 'not-provided-by-platform' },
    ],
    geoSources: null,
    superListeners: { unread: true },
    twitch: { unread: true },
    sourceMix: {
      unread: false,
      platforms: [{
        platformKey: 'amazon', sourceOrigin: 'passive',
        windows: [
          { capturedAt: '2026-09-13', sourceOrigin: 'passive', segments: [{ source: 'Library', pct: 53 }, { source: 'Browse', pct: 43 }, { source: 'Station', pct: 4 }] },
          { capturedAt: '2026-09-20', sourceOrigin: 'passive', segments: [{ source: 'Library', pct: 55 }, { source: 'Browse', pct: 45 }] },
        ],
        change: [], gone: [{ source: 'Station', priorPct: 4 }], fromDate: '2026-09-13', toDate: '2026-09-20',
      }],
    },
    comments: {
      unread: false, volume: [], topComments: [], repeatCommenters: [], replyStats: null,
      totals: { comments: 40, postsWithComments: 9 },
      depthByPlatform: [{ platform: 'instagram', dateBasis: 'posted', weeks: [{ weekStart: '2026-09-14', comments: 40 }] }],
      questions: questions ? {
        days: 14, from: '2026-09-08', to: '2026-09-21', scanned: 470, matched: 2,
        rows: [
          { id: '1', platformKey: 'instagram', author: 'fan<script>', text: 'What key is this? <img src=x onerror=alert(1)>', likes: 44, postedAt: '2026-09-08T10:00:00.000Z', postId: '11', postCaption: 'singing', postType: 'reel' },
          { id: '2', platformKey: 'instagram', author: 'fan_b', text: 'Tickets for Chicago?', likes: null, postedAt: '2026-09-19T10:00:00.000Z', postId: null, postCaption: null, postType: null },
        ],
        undatedPlatforms: [{ platformKey: 'facebook', comments: 71, dated: 0 }, { platformKey: 'tiktok', comments: 3, dated: 900 }],
      } : null,
      regulars: {
        days: 90, minPosts: 5, from: '2026-06-24', to: '2026-09-21', people: 1551, more: 0,
        rows: [{ author: 'supercooper6', posts: 16, comments: 16, platforms: ['instagram'], lastSeen: '2026-09-08T10:00:00.000Z' }],
        undatedPlatforms: [{ platformKey: 'facebook', comments: 400, dated: 0 }],
      },
    },
    tiers: { unread: true, byPlatformKey: {} },
  };
}

module.exports = { fixture, NOW, days, pt };
