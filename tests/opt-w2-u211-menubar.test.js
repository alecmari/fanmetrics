'use strict';

// tests/opt-w2-u211-menubar.test.js — optimize-16 w2b2, unit 2.11 (2026-09-25).
// Hermetic: synthetic lanes / cards / queues (round numbers, "Test Artist"),
// none of which is a product value. The clone parity lives in
// tests/opt-w2-u211-outbound-parity.test.js.
//
// Pins:
//   1. streams are per service, each in ITS OWN window (never the artist's
//      newest-of-anything window), never summed across services (K17);
//   2. "vs" the week before only between two ~7-day windows OF EQUAL LENGTH;
//      a span over 8 days prints "over N days" and a per-week figure (Rule W);
//   3. the Captures line (G-MB) shows only on a writer Mac, and the setting
//      can hide it;
//   4. a notification click and a menu-bar artist row push {artistId, route}
//      over CHANNELS.NAV.OPEN_ARTIST_AT; the route is the bell row's; the push
//      waits for the renderer's data-sa-nav-ready stamp (cold window, boot);
//   5. contract / preload / renderer wiring of the one push channel.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const fmt = require('../electron/menubar/format');
const figures = require('../electron/menubar/figures');
const { createMenuBar, laneBuilder, NAV_READY_JS, NAV_MAX_TRIES } = require('../electron/menubar');
const { saveNotified, notifiedPath } = require('../electron/menubar/notified-store');
const { runNotificationPass } = require('../electron/menubar/notifier');
const { CHANNELS } = require('../electron/ipc-contract');

const lane = (platform, owner, readings) => ({ id: `${owner}|${platform}`, owner, platform, readings: readings.map(([day, value]) => ({ day, at: `${day}T12:00:00Z`, value, seg: 0 })) });

// ── 1 · per-service windows ─────────────────────────────────────────────────

test('serviceWeeks: each service ends on its OWN newest reading; nothing is summed across services', () => {
  const lanes = [
    lane('spotify', 'r1', [['2026-09-06', 1000], ['2026-09-13', 1100], ['2026-09-20', 1300]]),
    lane('spotify', 'r2', [['2026-09-06', 500], ['2026-09-13', 520], ['2026-09-20', 560]]),
    // YouTube Music read later (Sep 24): in the artist's window Spotify would be
    // measured to Sep 24; in its own it is measured to Sep 20.
    lane('youtube', 'r1', [['2026-09-10', 90], ['2026-09-17', 95], ['2026-09-24', 100]]),
  ];
  const out = figures.serviceWeeks(lanes);
  assert.deepEqual(out.map((s) => s.platform), ['spotify', 'youtube'], 'largest lifetime leads');
  const sp = out[0];
  assert.equal(sp.abs, (1300 - 1100) + (560 - 520));
  assert.equal(sp.fromDate, '2026-09-13');
  assert.equal(sp.toDate, '2026-09-20');
  assert.equal(sp.endDay, '2026-09-20', 'Spotify ends on Spotify, not on YouTube Music\'s Sep 24');
  assert.deepEqual(sp.prev && [sp.prev.abs, sp.prev.fromDate, sp.prev.toDate], [120, '2026-09-06', '2026-09-13']);
  assert.equal(out[1].abs, 5);
  assert.equal(out[1].toDate, '2026-09-24');
  // No surface string adds the two services.
  const lines = out.map(fmt.streamLine);
  assert.deepEqual(lines, [
    'Spotify streams · 7 days to Sep 20: +240 (vs +120, Sep 6 → Sep 13)',
    'YouTube Music streams · 7 days to Sep 24: +5 (vs +5, Sep 10 → Sep 17)',
  ]);
  assert.ok(!lines.some((l) => /245|this week/.test(l)), 'no cross-service "+N this week"');
});

test('serviceWeeks: a service with no reading in its window is absent, never +0; a measured 0 stays', () => {
  const out = figures.serviceWeeks([
    lane('pandora', 'r1', [['2026-09-13', 50], ['2026-09-20', 50]]),
    lane('amazon', 'r1', [['2026-09-20', 70]]), // joined inside the window: a baseline, not a gain
  ]);
  assert.deepEqual(out.map((s) => [s.platform, s.abs]), [['pandora', 0]]);
  assert.equal(fmt.streamLine(out[0]), 'Pandora streams · 7 days to Sep 20: no change');
  assert.deepEqual(figures.serviceWeeks([]), []);
  assert.deepEqual(figures.serviceWeeks(null), []);
});

test('serviceWeeks: "vs" only between two ~7-day windows (Rule W); a 10-day window names its span', () => {
  const out = figures.serviceWeeks([
    lane('youtube', 'r1', [['2026-09-10', 100], ['2026-09-14', 110], ['2026-09-24', 150]]),
  ]);
  const yt = out[0];
  assert.equal(yt.days, 10);
  assert.equal(yt.prev, null, 'a 10-day window is not compared with a 4-day one');
  // 2026-09-25 optimize-16 w2b2 u211 fix round: Rule W — over 8 days prints
  // "over N days" AND the change per week (40 × 7 ÷ 10 = 28, exact).
  assert.equal(fmt.streamLine(yt), 'YouTube Music streams · Sep 14 → Sep 24, over 10 days: +40 (+28/week)');
  assert.equal(fmt.windowWords('2026-09-10', '2026-09-22', 12), 'Sep 10 → Sep 22, over 12 days (gap)');
});

test('Rule W: an 8-day total is never set against a 6-day total — unequal weeks compare per week (one basis)', () => {
  // Elias Thorne's Spotify shape on the clone: Sep 12 → Sep 20 (8 days) after
  // Sep 6 → Sep 12 (6 days). Round synthetic values.
  // 2026-09-27 W2 integration: unequal 6–8-day spans are compared as rates
  // per week (no real pair on the clone has equal spans), never as totals.
  const out = figures.serviceWeeks([
    lane('spotify', 'r1', [['2026-09-06', 1000], ['2026-09-12', 1600], ['2026-09-20', 2400]]),
  ]);
  assert.equal(out[0].days, 8);
  assert.deepEqual(out[0].prev, { abs: 600, fromDate: '2026-09-06', toDate: '2026-09-12', days: 6, basis: 'perWeek' });
  assert.equal(fmt.streamLine(out[0]), 'Spotify streams · Sep 12 → Sep 20, 8 days: +800 (+700/week vs +700/week, Sep 6 → Sep 12, 6 days)');
  assert.doesNotMatch(fmt.streamLine(out[0]), /vs \+600/, 'never two totals over different spans');
  // Equal 8-day spans compare totals.
  const eq = figures.serviceWeeks([
    lane('spotify', 'r1', [['2026-09-04', 1000], ['2026-09-12', 1600], ['2026-09-20', 2400]]),
  ]);
  assert.deepEqual(eq[0].prev && [eq[0].prev.abs, eq[0].prev.days, eq[0].prev.basis], [600, 8, 'total']);
  assert.equal(fmt.streamLine(eq[0]), 'Spotify streams · Sep 12 → Sep 20, 8 days: +800 (vs +600, Sep 4 → Sep 12)');
  // A 10-day week before is not "about a week": no comparison at all.
  const long = figures.serviceWeeks([
    lane('spotify', 'r1', [['2026-09-03', 1000], ['2026-09-13', 1600], ['2026-09-20', 2400]]),
  ]);
  assert.equal(long[0].prev, null);
  assert.equal(figures.sameWeek(7, 7), true);
  assert.equal(figures.sameWeek(8, 6), false);
  assert.equal(figures.sameWeek(10, 10), false, 'over 8 days is never a "week"');
});

test('Rule W fix round: per-week figures — ≈ when inexact, one decimal under one a week', () => {
  assert.equal(fmt.perWeek(1809, 10), '≈ +1,266/week');
  assert.equal(fmt.perWeek(-133, 11), '≈ −85/week');
  assert.equal(fmt.perWeek(20, 14), '+10/week');
  assert.equal(fmt.perWeek(1, 10), '+0.7/week', '1 × 7 ÷ 10 is exactly 0.7');
  assert.equal(fmt.perWeek(1, 3), '≈ +2/week');
  assert.equal(fmt.perWeek(0, 10), '0/week');
  assert.equal(fmt.perWeek(null, 10), null);
  assert.equal(fmt.overWords(8), null);
  assert.equal(fmt.overWords(9), 'over 9 days');
  assert.equal(fmt.overWords(11), 'over 11 days (gap)');
  const row = (extra) => ({ who: 'Test Artist', platform: 'instagram', noun: 'followers', delta: 1, from: { date: '2026-09-14', value: 100 }, to: { date: '2026-09-24', value: 101 }, ...extra });
  assert.equal(fmt.audienceLine(row()), 'Test Artist · Instagram followers: +1 (Sep 14 → Sep 24, over 10 days, +0.7/week)');
  assert.equal(fmt.audienceLine(row({ delta: 0, to: { date: '2026-09-24', value: 100 } })), 'Test Artist · Instagram followers: no change (Sep 14 → Sep 24, over 10 days, 0/week)');
  assert.equal(fmt.audienceLine(row({ approx: true, delta: 100, from: { date: '2026-09-10', value: 6200 }, to: { date: '2026-09-24', value: 6300 } })),
    'Test Artist · Instagram followers: ≈ +100 (Sep 10 → Sep 24, over 14 days (gap), ≈ +50/week)', 'rounded ends keep ≈ on the per-week figure too');
  assert.equal(fmt.audienceLine(row({ rolling: true, noun: 'monthly listeners', platform: 'spotify', delta: -133, from: { date: '2026-09-13', value: 12947 }, to: { date: '2026-09-24', value: 12814 } })),
    'Test Artist · Spotify monthly listeners: 12,814 on Sep 24, vs 12,947 on Sep 13 (over 11 days (gap), ≈ −85/week)');
  assert.equal(fmt.audienceLine(row({ to: { date: '2026-09-21', value: 101 } })), 'Test Artist · Instagram followers: +1 (Sep 14 → Sep 21)', '7 days: no span words');
});

test('display-step rule: an untagged YouTube reading on its 3-significant-figure grid is ≈; an exact one is not', () => {
  // 2026-09-27 W2 integration (Elias Thorne's YouTube 6,260 → 6,720 read "+460").
  assert.equal(figures.displayRounded('youtube', { value: 6260, source: null }), true);
  assert.equal(figures.displayRounded('youtube', { value: 14400, source: 'unknown' }), true);
  assert.equal(figures.displayRounded('youtube', { value: 6263, source: null }), false, 'off the grid: exact');
  assert.equal(figures.displayRounded('youtube', { value: 6260, source: 'exact' }), false, 'a recorded exact tag wins');
  assert.equal(figures.displayRounded('youtube', { value: 999, source: null }), false, 'under 1,000 YouTube prints the whole number');
  assert.equal(figures.displayRounded('instagram', { value: 36800, source: null }), false, 'not a display-rounded platform');
  const card = (from, to) => ({ platform: 'youtube', basePlatform: 'youtube', delta7dAbs: to - from,
    change7d: { measure: 'subscribers', rounded: false, from: { date: '2026-09-14', value: from, source: null }, to: { date: '2026-09-21', value: to, source: null } } });
  const [r] = figures.audienceRows([card(6260, 6720)], { artistName: 'Test Artist' });
  assert.equal(r.approx, true);
  assert.equal(fmt.audienceLine(r), 'Test Artist · YouTube subscribers: ≈ +460 (Sep 14 → Sep 21)');
  assert.equal(figures.audienceRows([card(6261, 6723)], { artistName: 'Test Artist' })[0].approx, false);
});

test('audience rows: persona named, rolling gauges read "vs {date}", rounded ends carry ≈', () => {
  const rows = figures.audienceRows([
    { platform: 'instagram_2', basePlatform: 'instagram', measure: 'followers', delta7dAbs: -269, change7d: { measure: 'followers', rounded: false, from: { date: '2026-09-14', value: 1000 }, to: { date: '2026-09-21', value: 731 } } },
    { platform: 'youtube', basePlatform: 'youtube', measure: 'subscribers', delta7dAbs: 100, change7d: { measure: 'subscribers', rounded: true, from: { date: '2026-09-14', value: 6200 }, to: { date: '2026-09-21', value: 6300 } } },
    { platform: 'spotify', basePlatform: 'spotify', measure: 'monthly_listeners', delta7dAbs: 40, change7d: { measure: 'monthly_listeners', from: { date: '2026-09-12', value: 200 }, to: { date: '2026-09-20', value: 240 } } },
    { platform: 'facebook', basePlatform: 'facebook', measure: 'followers', delta7dAbs: null, change7d: { measure: 'followers', reason: 'source-changed', from: null, to: { date: '2026-09-21', value: 5 } } },
  ], { artistName: 'Test Artist', personaByKey: { instagram_2: 'Second Name', youtube: 'Test Artist III' } });
  assert.deepEqual(fmt.audienceLines(rows).lines, [
    'Second Name · Instagram followers: −269 (Sep 14 → Sep 21)',
    'Test Artist III · YouTube subscribers: ≈ +100 (Sep 14 → Sep 21)',
    'Test Artist · Spotify monthly listeners: 240 on Sep 20, vs 200 on Sep 12',
  ]);
  for (const l of fmt.audienceLines(rows).lines) assert.doesNotMatch(l, /gained|Facebook/);
});

// ── controller over fake Electron ───────────────────────────────────────────

const ARTISTS = [{ id: 'acct-a', name: 'Test Artist' }, { id: 'acct-b', name: 'Other Artist' }];
const SVC = { platform: 'spotify', abs: 240, fromDate: '2026-09-13', toDate: '2026-09-20', days: 7, current: 1860, prev: null };
const QUEUE = {
  now: '2026-09-24',
  items: [
    { rank: 1, service: 'Apple Music', where: 'Apple Music for Artists › Trends', artists: [] },
    { rank: 2, service: 'Pandora', where: 'Pandora AMP › Catalog › a track', artists: [] },
    { rank: 3, service: 'Apple Music', where: 'Apple Music for Artists › Your Music › a song', artists: [] },
    { rank: 4, service: 'Daily Playlists', artists: [] },
  ],
  status: { line: 'No data window closes this week', closingThisWeek: false },
  emptyLine: null,
};

function harness({ role = 'writer', settings = { notificationsEnabled: true }, findings = {}, loading = false, queue = QUEUE, activeId = 'acct-a', navReady = true, noWindow = false } = {}) {
  const trays = [];
  const notes = [];
  const sent = [];
  const once = {};
  // Mutable page state: the renderer's role stamp, its nav-ready stamp, loading.
  const env = { role, navReady, loading, probes: 0 };
  const appHandlers = {};
  class Tray {
    constructor() { trays.push(this); }
    setTitle(t) { this.title = t; }
    setToolTip(t) { this.tip = t; }
    setContextMenu(m) { this.menu = m; }
    destroy() {}
  }
  class Notification {
    constructor(o) { this.opts = o; this.handlers = {}; notes.push(this); }
    static isSupported() { return true; }
    on(e, fn) { this.handlers[e] = fn; }
    show() {}
  }
  const makeWin = () => ({
    isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {},
    webContents: {
      executeJavaScript: async (js) => {
        if (js === NAV_READY_JS) { env.probes += 1; return env.navReady ? '1' : null; }
        return /collectRole/.test(js) ? env.role : activeId;
      },
      send: (channel, payload) => sent.push({ channel, payload }),
      isLoading: () => env.loading,
      once: (e, fn) => { once[e] = fn; },
    },
  });
  let win = noWindow ? null : makeWin();
  let opened = 0;
  // Delays are queued, never run inline, so a test decides when time passes.
  // The 1500 ms probe timeouts never fire (every fake probe answers).
  const later = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'u211-mb-'));
  saveNotified(notifiedPath(dir), new Set(), (p, d) => fs.writeFileSync(p, d));
  const bar = createMenuBar({
    electron: {
      Tray, Notification,
      Menu: { buildFromTemplate: (t) => ({ items: t }) },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, setTemplateImage() {} }) },
      app: { on(e, fn) { appHandlers[e] = fn; }, removeListener() {}, focus() {}, quit() {} },
      BrowserWindow: { getFocusedWindow: () => null },
    },
    getMainWindow: () => win,
    // The cold path: the window was closed (main.js nulls it); a click opens a
    // fresh one whose page is loading and whose renderer is not yet listening.
    openWindow: () => { opened += 1; env.loading = true; env.navReady = false; win = makeWin(); return win; },
    userDataDir: dir,
    loadSettings: () => settings,
    writer: (p, d) => fs.writeFileSync(p, d),
    log: { info() {}, warn() {}, debug() {} },
    timers: {
      setTimeout: (fn, ms) => { if (ms === 1500) return 0; later.push(fn); return later.length; },
      clearTimeout() {}, setInterval: () => 2, clearInterval() {},
    },
    readers: {
      listArtists: () => ARTISTS,
      headline: (id) => (id === 'acct-a'
        ? { services: [SVC], followerCards: [{ platform: 'instagram', basePlatform: 'instagram', measure: 'followers', delta7dAbs: 12, change7d: { measure: 'followers', from: { date: '2026-09-14', value: 100 }, to: { date: '2026-09-21', value: 112 } } }], personaByKey: { instagram: 'Test Artist III' } }
        : { services: [], followerCards: [] }),
      loadFindings: (id) => ({ read: true, findings: findings[id] || [] }),
      signature: () => 'sig',
      captureQueue: () => queue,
    },
  });
  const settle = () => new Promise((r) => setImmediate(r));
  // Let `n` retry ticks pass: run what is queued, then let the probes settle.
  async function advance(n = 1) {
    await settle();
    for (let i = 0; i < n; i += 1) {
      const due = later.splice(0, later.length);
      for (const fn of due) fn();
      await settle();
    }
  }
  return { bar, trays, notes, sent, once, later, env, advance, settle, appHandlers, opened: () => opened };
}

const labelsOf = (t) => t.menu.items.map((i) => i.label).filter(Boolean);
// 2026-09-27 W2 integration: one name per capture (4 to do, 4 names); an item
// with no `where` is named by its service.
const CAPTURES = 'This week’s captures: 4 to do · Apple Music Trends, Pandora track pages, Apple Music song pages, Daily Playlists';

test('Captures (G-MB): one read-only line on a writer Mac, from the queue\'s own rank order', async () => {
  const h = harness({ role: 'writer' });
  await h.bar.refresh('test');
  const labels = labelsOf(h.trays[0]);
  assert.ok(labels.includes(CAPTURES), labels.join('\n'));
  assert.equal(h.trays[0].title, 'Spotify ▲ 240');
  assert.equal(h.trays[0].tip, 'Test Artist · Spotify streams · 7 days to Sep 20: +240');
  assert.ok(labels.includes('   Test Artist III · Instagram followers: +12 (Sep 14 → Sep 21)'));
});

test('Captures fix round: a role stamped AFTER the boot refresh shows the line at the next tick or blur', async () => {
  // Boot: the renderer has not stamped data-collect-role yet.
  const h = harness({ role: null });
  await h.bar.refresh('boot');
  assert.ok(!labelsOf(h.trays[0]).some((l) => /captures/i.test(l)), 'unread role: hidden');
  assert.equal(h.bar._state.captures, null);
  // The stamp lands; the minute tick (signature unchanged, no full refresh)
  // re-reads the role and the queue.
  h.env.role = 'writer';
  h.bar._state.lastSig = 'sig|mb:true|nt:true';
  await h.bar.tick();
  assert.ok(labelsOf(h.trays[0]).includes(CAPTURES), 'shown within a minute, not 30');

  // Blur path: a second bar whose role lands between boot and the first blur.
  const b = harness({ role: null });
  b.bar.start();
  await b.bar.refresh('boot');
  assert.ok(!labelsOf(b.trays[0]).some((l) => /captures/i.test(l)));
  b.env.role = 'writer';
  b.appHandlers['browser-window-blur']();
  await b.settle(); await b.settle();
  assert.ok(labelsOf(b.trays[0]).includes(CAPTURES), 'the blur repaint loads the queue once the role is known');
  // A reader answer clears it on the next blur.
  b.env.role = 'reader';
  b.appHandlers['browser-window-blur']();
  await b.settle(); await b.settle();
  assert.ok(!labelsOf(b.trays[0]).some((l) => /captures/i.test(l)), 'a reader Mac never shows it');
  b.bar.stop();
});

test('Captures (G-MB): hidden on a reader Mac, when the role is unread, and when switched off', async () => {
  for (const [role, settings] of [['reader', {}], [null, {}], ['writer', { menuBarCaptures: false }]]) {
    const h = harness({ role, settings });
    await h.bar.refresh('test');
    assert.ok(!labelsOf(h.trays[0]).some((l) => /captures/i.test(l)), `role=${role} settings=${JSON.stringify(settings)}`);
  }
});

test('Captures: the count and the names always agree (a shared name is counted, never dropped)', () => {
  const sum = figures.captureSummary({
    now: '2026-09-24',
    items: [
      { service: 'Apple Music', where: 'Apple Music for Artists › Your Music › a song' },
      { service: 'Apple Music', where: 'Apple Music for Artists › Your Music › a song' },
      { service: 'SubmitHub', where: 'SubmitHub › My Songs' },
    ],
    status: {},
  });
  assert.equal(fmt.capturesLine(sum), 'This week’s captures: 3 to do · Apple Music song pages (2), SubmitHub My Songs');
  assert.equal(figures.captureName({ service: 'Daily Playlists', where: 'Daily Playlists › Dashboard' }), 'Daily Playlists Dashboard');
  assert.equal(figures.captureName({ where: 'Somewhere › Page' }), 'Page');
});

test('Captures: an empty queue says so; an unreadable queue prints nothing', () => {
  assert.equal(fmt.capturesLine(figures.captureSummary({ now: '2026-09-24', items: [], emptyLine: 'Nothing to capture this week. Next due Mon Sep 28.', status: {} })),
    'This week’s captures: Nothing to capture this week. Next due Mon Sep 28.');
  assert.equal(figures.captureSummary(null), null);
  assert.equal(figures.captureSummary({ items: [] }), null, 'no clock = the queue did not read');
  assert.equal(fmt.capturesLine(null), null);
});

// ── 4 · click-through ───────────────────────────────────────────────────────

const finding = (fp, extra) => ({ identityFp: fp, presentedTier: 'notify', status: 'live', detectorId: 'milestone-ladder', entity: 'Song', metric: 'streams:spotify', platform: 'spotify', qualifier: '1000000000', evidence: [], ...extra });

test('findingRoute mirrors the bell row: staleness → connections, streams → music, else explore', () => {
  assert.equal(figures.findingRoute({ detectorId: 'relative-staleness', metric: 'followers' }), 'connections');
  assert.equal(figures.findingRoute({ detectorId: 'milestone-ladder', metric: 'streams:spotify' }), 'music');
  assert.equal(figures.findingRoute({ detectorId: 'mad-rate-outlier', metric: 'followers' }), 'explore');
  assert.equal(figures.findingRoute(null), 'explore');
});

test('notification pass carries the artist and the lead finding\'s route', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'u211-np-'));
  const storePath = notifiedPath(dir);
  saveNotified(storePath, new Set(), (p, d) => fs.writeFileSync(p, d));
  const posted = [];
  runNotificationPass({
    artists: ARTISTS, storePath, settings: { notificationsEnabled: true }, isAppFocused: () => false,
    post: (n) => posted.push(n), writer: (p, d) => fs.writeFileSync(p, d), currentYear: 2026,
    loadFindings: (id) => ({ read: true, findings: id === 'acct-b' ? [finding('b1', { detectorId: 'relative-staleness', metric: 'followers' })] : [finding('a1')] }),
  });
  assert.deepEqual(posted.map((n) => [n.accountId, n.route]), [['acct-a', 'music'], ['acct-b', 'connections']]);
});

test('notification click pushes {artistId, route} of ITS artist over the nav channel', async () => {
  const h = harness({ findings: { 'acct-b': [finding('b1', { detectorId: 'relative-staleness', metric: 'followers' })] } });
  await h.bar.refresh('test');
  assert.equal(h.notes.length, 1);
  assert.equal(h.notes[0].opts.title, 'Other Artist');
  h.notes[0].handlers.click();
  await h.settle();
  assert.deepEqual(h.sent, [{ channel: 'nav:open-artist-at', payload: { artistId: 'acct-b', route: 'connections' } }]);
  assert.equal(CHANNELS.NAV.OPEN_ARTIST_AT, 'nav:open-artist-at');
});

test('menu-bar rows open their artist: header → today, streams → music, captures → connections', async () => {
  const h = harness();
  await h.bar.refresh('test');
  const items = h.trays[0].menu.items;
  items.find((i) => i.label === '● Test Artist').click();
  await h.settle();
  items.find((i) => /^ {3}Spotify streams/.test(i.label || '')).click();
  await h.settle();
  items.find((i) => i.label === CAPTURES).click();
  await h.settle();
  assert.deepEqual(h.sent.map((s) => s.payload), [
    { artistId: 'acct-a', route: 'today' },
    { artistId: 'acct-a', route: 'music' },
    { artistId: 'acct-a', route: 'connections' },
  ]);
  assert.ok(h.sent.every((s) => s.channel === CHANNELS.NAV.OPEN_ARTIST_AT));
});

// 2026-09-25 optimize-16 w2b2 u211 fix round: the fixed 2.5 s settle is
// replaced by a handshake — main holds the click until the renderer's
// data-sa-nav-ready stamp (set where app.js subscribes) says it is listening.

test('handshake · COLD: window closed → the click opens it, waits through load AND boot, then delivers once', async () => {
  const h = harness({ noWindow: true, findings: { 'acct-b': [finding('b1')] } });
  await h.bar.refresh('test');
  h.notes[0].handlers.click();
  assert.equal(h.opened(), 1, 'the click opens a window');
  await h.advance(3);
  assert.equal(h.sent.length, 0, 'nothing is sent into a loading page');
  h.env.loading = false; // did-finish-load, but initSocialApp is still awaiting
  await h.advance(12);   // ≈ 3 s of boot — longer than the old fixed settle
  assert.equal(h.sent.length, 0, 'a loaded page that has not subscribed yet gets nothing');
  assert.ok(h.env.probes >= 10, 'readiness is probed while booting');
  h.env.navReady = true; // app.js subscribed and stamped <html data-sa-nav-ready>
  await h.advance(1);
  assert.deepEqual(h.sent, [{ channel: 'nav:open-artist-at', payload: { artistId: 'acct-b', route: 'music' } }]);
  await h.advance(3);
  assert.equal(h.sent.length, 1, 'delivered exactly once');
  assert.equal(h.bar._state.pendingNav, null);
});

test('handshake · WARM: a window inside initSocialApp (loaded, not listening) is not sent to immediately', async () => {
  const h = harness({ navReady: false });
  await h.bar.refresh('test');
  const r = h.bar.openArtistAt({ artistId: 'acct-b', route: 'explore' });
  assert.deepEqual(r, { artistId: 'acct-b', route: 'explore' });
  await h.advance(2);
  assert.equal(h.sent.length, 0);
  h.env.navReady = true;
  await h.advance(1);
  assert.deepEqual(h.sent.map((s) => s.payload), [{ artistId: 'acct-b', route: 'explore' }]);
  assert.deepEqual(h.bar.openArtistAt({ route: 7 }), { artistId: null, route: 'today' }, 'a malformed target falls back to Today, no artist switch');
});

test('handshake · a newer click replaces an older pending one; a page that never listens is given up on', async () => {
  const h = harness({ navReady: false });
  await h.bar.refresh('test');
  h.bar.openArtistAt({ artistId: 'acct-a', route: 'music' });
  await h.advance(1);
  h.bar.openArtistAt({ artistId: 'acct-b', route: 'today' });
  h.env.navReady = true;
  await h.advance(2);
  assert.deepEqual(h.sent.map((s) => s.payload), [{ artistId: 'acct-b', route: 'today' }], 'only the latest click lands');

  const g = harness({ navReady: false });
  await g.bar.refresh('test');
  g.bar.openArtistAt({ artistId: 'acct-a', route: 'today' });
  await g.advance(NAV_MAX_TRIES + 5);
  assert.equal(g.bar._state.pendingNav, null, 'bounded: dropped after the last try');
  assert.equal(g.later.length, 0, 'no timer left running');
  g.env.navReady = true;
  await g.advance(2);
  assert.equal(g.sent.length, 0, 'a dropped click is never replayed later');
});

test('handshake · app.js stamps readiness in the same step that subscribes', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  const i = src.indexOf('nav.onOpenArtistAt(');
  const block = src.slice(i, i + 700);
  assert.match(block, /document\.documentElement\.dataset\.saNavReady = '1'/);
  assert.equal(NAV_READY_JS.includes('dataset.saNavReady'), true, 'main probes the same stamp');
});

test('lane builder: the production sheets-sync export only — never the test seam', () => {
  // 2026-09-27 optimize-16 W2 integration: sheets-sync exports streamLanes;
  // the interim `__test._streamLanes` fallback is deleted.
  const prod = () => ({ lanes: [] });
  const t = () => ({ lanes: [] });
  assert.equal(laneBuilder({ streamLanes: prod, __test: { _streamLanes: t } }), prod);
  assert.equal(laneBuilder({ __test: { _streamLanes: t } }), null, 'a test export is never used in production');
  assert.equal(laneBuilder({}), null);
  assert.equal(laneBuilder(null), null);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../electron/menubar/index.js'), 'utf8'), /__test/);
});

test('lane builder: sheets-sync exports streamLanes for production, the same builder the tests pin', () => {
  const ss = require('../electron/sheets-sync');
  assert.equal(typeof ss.streamLanes, 'function');
  assert.equal(ss.streamLanes, ss.__test._streamLanes);
  assert.equal(laneBuilder(ss), ss.streamLanes);
});

// ── 5 · wiring ──────────────────────────────────────────────────────────────

test('contract: NAV.OPEN_ARTIST_AT is push-only (no ipcMain handler anywhere)', () => {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else if (e.name.endsWith('.js')) {
        const src = fs.readFileSync(p, 'utf8');
        if (/ipcMain\.(handle|on)\([^)]*NAV\.OPEN_ARTIST_AT|ipcMain\.(handle|on)\(\s*'nav:open-artist-at'/.test(src)) hits.push(p);
      }
    }
  };
  walk(path.join(ROOT, 'electron'));
  assert.deepEqual(hits, []);
});

test('preload: window.api.nav.onOpenArtistAt subscribes to the contract channel and returns its unsubscribe', () => {
  const listeners = new Map();
  let api = null;
  const electronPath = require.resolve('electron');
  const saved = require.cache[electronPath];
  require.cache[electronPath] = {
    id: electronPath, filename: electronPath, loaded: true,
    exports: {
      contextBridge: { exposeInMainWorld: (k, v) => { if (k === 'api') api = v; } },
      ipcRenderer: {
        invoke: async () => null,
        on: (ch, fn) => { if (!listeners.has(ch)) listeners.set(ch, new Set()); listeners.get(ch).add(fn); },
        removeListener: (ch, fn) => { if (listeners.has(ch)) listeners.get(ch).delete(fn); },
        send() {}, sendSync() { return null; },
      },
    },
  };
  const preloadPath = path.join(ROOT, 'electron', 'preload.js');
  delete require.cache[preloadPath];
  try {
    require(preloadPath);
  } finally {
    if (saved) require.cache[electronPath] = saved; else delete require.cache[electronPath];
    delete require.cache[preloadPath];
  }
  assert.ok(api && api.nav && typeof api.nav.onOpenArtistAt === 'function');
  const got = [];
  const off = api.nav.onOpenArtistAt((d) => got.push(d));
  assert.equal(typeof off, 'function');
  const set = listeners.get(CHANNELS.NAV.OPEN_ARTIST_AT);
  assert.equal(set && set.size, 1);
  for (const fn of set) fn({}, { artistId: 'acct-a', route: 'today' });
  assert.deepEqual(got, [{ artistId: 'acct-a', route: 'today' }]);
  off();
  assert.equal(set.size, 0, 'unsubscribe removes the listener');
  assert.equal(typeof api.nav.onOpenArtistAt('not a function'), 'function', 'a bad callback still returns an unsubscribe');
});

test('renderer: app.js forwards the nav push to the one sa:open-artist-at door', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  const i = src.indexOf('nav.onOpenArtistAt(');
  assert.ok(i > 0, 'app.js subscribes to window.api.nav.onOpenArtistAt');
  const block = src.slice(i, i + 600);
  assert.match(block, /new CustomEvent\('sa:open-artist-at', \{ detail \}\)/);
  assert.match(src, /window\.addEventListener\('sa:open-artist-at'/);
});
