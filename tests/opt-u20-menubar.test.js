'use strict';
// 2026-09-24 optimize-16: notifications post only when notificationsEnabled === true,
// matching the Settings switch (unset reads Off there); fixtures opt in explicitly.

// 2026-09-24 optimize-16 — U20 menu-bar headline + Mac notifications.
// Pure formatting, dedupe persistence, settings gating, focus gating, and the
// controller over fake Electron Tray / Menu / Notification / nativeImage.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const fmt = require('../electron/menubar/format');
const { trayIconPng } = require('../electron/menubar/tray-icon');
const { loadNotified, saveNotified, notifiedPath } = require('../electron/menubar/notified-store');
const { runNotificationPass } = require('../electron/menubar/notifier');
const { createMenuBar } = require('../electron/menubar');
const { validateSettingsPatch } = require('../electron/shared/validate');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'u20-menubar-'));
const plainWriter = (p, data) => fs.writeFileSync(p, data);

// ── title formatting ───────────────────────────────────────────────────────

// 2026-09-25 optimize-16 w2b2 (u211): the title and tooltip name ONE service
// in its own window (figures.serviceWeeks), never the catalog sum across
// services (K17). compactNumber keeps its rules.
const SPOTIFY = { platform: 'spotify', abs: 5567, fromDate: '2026-09-13', toDate: '2026-09-20', days: 7, current: 300000, prev: null };

test('headlineTitle: service + compact change; absent → no title (never a fake 0)', () => {
  assert.equal(fmt.headlineTitle(SPOTIFY), 'Spotify ▲ 5.6k');
  assert.equal(fmt.headlineTitle({ ...SPOTIFY, abs: 9960 }), 'Spotify ▲ 10k');
  assert.equal(fmt.headlineTitle({ ...SPOTIFY, abs: 999700 }), 'Spotify ▲ 1M', 'carries into the next unit, never "1000k"');
  assert.equal(fmt.headlineTitle({ ...SPOTIFY, abs: 999 }), 'Spotify ▲ 999');
  assert.equal(fmt.headlineTitle({ ...SPOTIFY, abs: 1234567 }), 'Spotify ▲ 1.2M');
  assert.equal(fmt.headlineTitle({ ...SPOTIFY, abs: -1234 }), 'Spotify ▼ 1.2k');
  assert.equal(fmt.headlineTitle({ ...SPOTIFY, platform: 'youtube', abs: 12345 }), 'YouTube Music ▲ 12k', 'the streams lane "youtube" is YouTube Music plays');
  assert.equal(fmt.headlineTitle({ ...SPOTIFY, abs: 0 }), 'Spotify 0', 'a measured zero is a zero');
  assert.equal(fmt.headlineTitle(null), '');
  assert.equal(fmt.headlineTitle({ ...SPOTIFY, abs: null }), '');
  assert.equal(fmt.headlineTitle({ ...SPOTIFY, abs: '5567' }), '', 'a string is not a measurement');
});

test('headlineTooltip names artist, service, its own window and the full signed figure', () => {
  assert.equal(
    fmt.headlineTooltip({ artistName: 'Elias Thorne', services: [SPOTIFY] }),
    'Elias Thorne · Spotify streams · 7 days to Sep 20: +5,567',
  );
  assert.equal(
    fmt.headlineTooltip({ artistName: 'Elias Thorne', services: [{ ...SPOTIFY, fromDate: '2026-09-12', days: 8, prev: { abs: 2712, fromDate: '2026-09-06', toDate: '2026-09-12', days: 6 } }] }),
    'Elias Thorne · Spotify streams · Sep 12 → Sep 20, 8 days: +5,567 (vs +2,712, Sep 6 → Sep 12)',
  );
  assert.equal(fmt.headlineTooltip({ artistName: 'Delia Marsh', services: [] }), 'Delia Marsh · no streams figure yet');
  assert.equal(fmt.headlineTooltip(null), 'Fanmetrics');
  assert.equal(fmt.shortDate('2025-12-01T00:00:00Z', 2026), 'Dec 1 2025');
  assert.equal(fmt.shortDate('garbage', 2026), null);
});

// 2026-09-25 optimize-16 w2b2 (u211): the per-measure grouped line and the
// legacy followerLine are retired; one row per account, persona first.
test('audience rows list per account, never sum, drop absent deltas', () => {
  const figures = require('../electron/menubar/figures');
  const ch = (measure, fv, tv) => ({ measure, from: { date: '2026-09-14', value: fv }, to: { date: '2026-09-21', value: tv } });
  const rows = figures.audienceRows([
    { platform: 'spotify', basePlatform: 'spotify', measure: 'monthly_listeners', delta7dAbs: 120, change7d: ch('monthly_listeners', 2000, 2120) },
    { platform: 'instagram', basePlatform: 'instagram', measure: 'followers', delta7dAbs: -45, change7d: ch('followers', 100, 55) },
    { platform: 'tiktok', basePlatform: 'tiktok', measure: 'followers', delta7dAbs: null, change7d: ch('followers', null, null) },
    { platform: 'youtube', basePlatform: 'youtube', measure: 'subscribers', delta7dAbs: 3, change7d: ch('subscribers', 10, 13) },
    { platform: 'facebook_2', basePlatform: 'facebook', measure: 'followers', delta7dAbs: 2, change7d: ch('followers', 1, 3) },
  ], { artistName: 'Elias Thorne', personaByKey: { facebook_2: 'MrSynthman' } });
  const { lines, more } = fmt.audienceLines(rows, 3);
  assert.deepEqual(lines, [
    'Elias Thorne · Spotify monthly listeners: 2,120 on Sep 21, vs 2,000 on Sep 14',
    'Elias Thorne · Instagram followers: −45 (Sep 14 → Sep 21)',
    'Elias Thorne · YouTube subscribers: +3 (Sep 14 → Sep 21)',
  ]);
  assert.equal(more, 1, 'the rows left out are counted, never dropped silently');
  assert.equal(fmt.audienceLines(rows, 10).lines[3], 'MrSynthman · Facebook followers: +2 (Sep 14 → Sep 21)');
  assert.ok(!fmt.audienceLines(rows, 10).lines.some((l) => /TikTok|total/i.test(l)));
});

test('finding sentence ports the bell wording; hollow rises are filtered', () => {
  const f = {
    identityFp: 'a', presentedTier: 'notify', status: 'live', detectorId: 'milestone-ladder',
    entity: 'Dust', metric: 'streams:spotify', platform: 'spotify', qualifier: '100000000000',
    evidence: [{ k: 'currentValueMicros', vMicros: '101234000000' }],
    window: { start: '2026-09-21', end: '2026-09-21' },
  };
  assert.equal(fmt.findingSentence(f, 2026), '“Dust” crossed 100,000 streams on Spotify, reading 101,234 (on Sep 21)');
  const hollow = {
    identityFp: 'h', presentedTier: 'notify', detectorId: 'cusum-quiet-gainer',
    evidence: [{ k: 'weeklyDeltaMicros', vMicros: '0' }, { k: 'baselineMedianMicros', vMicros: '0' }],
  };
  const rows = fmt.bellRows({ read: true, findings: [f, hollow, { ...f, identityFp: 'b', presentedTier: 'badge' }] });
  assert.deepEqual(rows.map((r) => r.identityFp), ['a']);
  assert.deepEqual(fmt.bellRows({ read: false, findings: [f] }), []);
  assert.equal(fmt.notificationBody(['one', 'two', 'three']), 'one — and 2 more');
  assert.equal(fmt.notificationBody(['one']), 'one');
});

test('tray icon is a valid 32×32 RGBA PNG with opaque and clear pixels', () => {
  const png = trayIconPng();
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 32);
  assert.equal(png.readUInt32BE(20), 32);
  const idatLen = png.readUInt32BE(33);
  const raw = zlib.inflateSync(png.subarray(41, 41 + idatLen));
  const alphas = new Set();
  for (let y = 0; y < 32; y += 1) for (let x = 0; x < 32; x += 1) alphas.add(raw[y * 129 + 1 + x * 4 + 3]);
  assert.ok(alphas.has(0) && alphas.has(255));
});

// ── dedupe persistence + gating ──────────────────────────────────────────────

const ARTISTS = [{ id: 'acct-mel', name: 'Elias Thorne' }, { id: 'acct-kit', name: 'Delia Marsh' }];
const row = (fp, entity = 'Dust') => ({
  identityFp: fp, presentedTier: 'notify', status: 'live', detectorId: 'milestone-ladder',
  entity, metric: 'streams:spotify', platform: 'spotify', qualifier: '1000000000', evidence: [],
});
function findingsFrom(map) {
  return (id) => ({ read: true, findings: map[id] || [] });
}

test('first pass baselines silently; later passes post once per artist and never twice', () => {
  const dir = tmpDir();
  const storePath = notifiedPath(dir);
  const posted = [];
  const base = { artists: ARTISTS, storePath, settings: { notificationsEnabled: true }, isAppFocused: () => false, post: (n) => posted.push(n), writer: plainWriter, currentYear: 2026 };

  const r1 = runNotificationPass({ ...base, loadFindings: findingsFrom({ 'acct-mel': [row('m1')] }) });
  assert.equal(r1.baseline, true);
  assert.equal(posted.length, 0, 'history is not replayed on first run');
  assert.ok(loadNotified(storePath).ids.has('acct-mel:m1'));

  const map = { 'acct-mel': [row('m1'), row('m2'), row('m3', 'Pleroma')], 'acct-kit': [row('k1', 'Hey Hey')] };
  const r2 = runNotificationPass({ ...base, loadFindings: findingsFrom(map) });
  assert.equal(r2.posted.length, 2, 'one notification per artist');
  const max = posted.find((n) => n.title === 'Elias Thorne');
  assert.match(max.body, /^“Dust” crossed 1,000 streams on Spotify — and 1 more$/);
  assert.equal(posted.find((n) => n.title === 'Delia Marsh').body, '“Hey Hey” crossed 1,000 streams on Spotify');

  const r3 = runNotificationPass({ ...base, loadFindings: findingsFrom(map) });
  assert.equal(r3.posted.length, 0, 'deduped by identity across passes');
  assert.equal(posted.length, 2);

  // Survives a reload from disk (a fresh process).
  const persisted = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  assert.equal(persisted.version, 1);
  assert.deepEqual(new Set(persisted.ids), new Set(['acct-mel:m1', 'acct-mel:m2', 'acct-mel:m3', 'acct-kit:k1']));
});

test('notificationsEnabled:false gates posting but still marks (no stale replay later)', () => {
  const dir = tmpDir();
  const storePath = notifiedPath(dir);
  saveNotified(storePath, new Set(), plainWriter);
  const posted = [];
  const ctx = { artists: ARTISTS, storePath, isAppFocused: () => false, post: (n) => posted.push(n), writer: plainWriter };
  const r = runNotificationPass({ ...ctx, settings: { notificationsEnabled: false }, loadFindings: findingsFrom({ 'acct-mel': [row('m1')] }) });
  assert.equal(r.gated, 'disabled');
  assert.equal(posted.length, 0);
  const again = runNotificationPass({ ...ctx, settings: { notificationsEnabled: true }, loadFindings: findingsFrom({ 'acct-mel': [row('m1')] }) });
  assert.equal(again.posted.length, 0, 'switching on does not replay what arrived while off');
  const next = runNotificationPass({ ...ctx, settings: { notificationsEnabled: true }, loadFindings: findingsFrom({ 'acct-mel': [row('m1'), row('m9')] }) });
  assert.equal(next.posted.length, 1, 'absent setting = enabled');
});

test('no notification while the app is focused (the bell covers it)', () => {
  const dir = tmpDir();
  const storePath = notifiedPath(dir);
  saveNotified(storePath, new Set(), plainWriter);
  const posted = [];
  const r = runNotificationPass({
    artists: ARTISTS, storePath, settings: { notificationsEnabled: true }, isAppFocused: () => true, post: (n) => posted.push(n), writer: plainWriter,
    loadFindings: findingsFrom({ 'acct-mel': [row('m1')] }),
  });
  assert.equal(r.gated, 'focused');
  assert.equal(posted.length, 0);
  assert.ok(loadNotified(storePath).ids.has('acct-mel:m1'));
});

test('an unreadable roster is not "nothing new" and marks nothing', () => {
  const dir = tmpDir();
  const storePath = notifiedPath(dir);
  saveNotified(storePath, new Set(), plainWriter);
  const r = runNotificationPass({
    artists: ARTISTS, storePath, settings: { notificationsEnabled: true }, isAppFocused: () => false, post: () => {}, writer: plainWriter,
    loadFindings: () => ({ read: false, findings: [row('x')] }),
  });
  assert.equal(r.marked, 0);
  assert.equal(loadNotified(storePath).ids.size, 0);
});

test('a corrupt notified file baselines instead of flooding', () => {
  const dir = tmpDir();
  const storePath = notifiedPath(dir);
  fs.writeFileSync(storePath, '{not json');
  const posted = [];
  const r = runNotificationPass({
    artists: ARTISTS, storePath, settings: { notificationsEnabled: true }, isAppFocused: () => false, post: (n) => posted.push(n), writer: plainWriter,
    loadFindings: findingsFrom({ 'acct-mel': [row('m1'), row('m2')] }),
  });
  assert.equal(r.baseline, true);
  assert.equal(posted.length, 0);
});

// ── settings schema ─────────────────────────────────────────────────────────

test('menuBarEnabled is an allowed, strictly boolean settings key', () => {
  assert.deepEqual(validateSettingsPatch({ menuBarEnabled: false }), { menuBarEnabled: false });
  assert.throws(() => validateSettingsPatch({ menuBarEnabled: 'false' }), /boolean/);
});

// ── controller over fake Electron ───────────────────────────────────────────

function fakeElectron({ focused = false } = {}) {
  const trays = [];
  const notes = [];
  class Tray {
    constructor(img) { this.img = img; this.title = null; this.tip = null; this.menu = null; this.destroyed = false; trays.push(this); }
    setTitle(t) { this.title = t; }
    setToolTip(t) { this.tip = t; }
    setContextMenu(m) { this.menu = m; }
    destroy() { this.destroyed = true; }
  }
  class Notification {
    constructor(o) { this.opts = o; this.handlers = {}; this.shown = false; notes.push(this); }
    static isSupported() { return true; }
    on(e, fn) { this.handlers[e] = fn; }
    show() { this.shown = true; }
  }
  const appHandlers = {};
  return {
    trays, notes,
    electron: {
      Tray,
      Notification,
      Menu: { buildFromTemplate: (t) => ({ items: t }) },
      nativeImage: { createFromBuffer: (buf) => ({ buf, template: false, isEmpty: () => false, setTemplateImage(v) { this.template = v; } }) },
      app: { on: (e, fn) => { appHandlers[e] = fn; }, removeListener: () => {}, focus: () => {}, quit: () => {} },
      BrowserWindow: { getFocusedWindow: () => (focused ? {} : null) },
    },
  };
}

function fakeWindow(activeId) {
  const w = {
    shown: 0, focused: 0, restored: 0,
    isDestroyed: () => false, isMinimized: () => true,
    restore() { w.restored += 1; }, show() { w.shown += 1; }, focus() { w.focused += 1; },
    webContents: { executeJavaScript: async () => activeId },
  };
  return w;
}

function makeBar({ settings = { notificationsEnabled: true }, headlines, findings = {}, focused = false, activeId = 'acct-kit', dir = tmpDir() } = {}) {
  const fe = fakeElectron({ focused });
  const win = fakeWindow(activeId);
  const bar = createMenuBar({
    electron: fe.electron,
    getMainWindow: () => win,
    userDataDir: dir,
    loadSettings: () => settings,
    writer: plainWriter,
    now: () => new Date('2026-09-24T12:00:00Z'),
    log: { info() {}, warn() {}, debug() {} },
    timers: { setTimeout: (fn) => { fn(); return 1; }, clearTimeout() {}, setInterval: () => 2, clearInterval() {} },
    readers: {
      listArtists: () => ARTISTS,
      headline: (id) => headlines[id] || {},
      loadFindings: findingsFrom(findings),
      signature: () => 'sig',
    },
  });
  return { bar, fe, win, dir };
}

test('controller: title from the last-selected artist; tooltip; per-artist menu', async () => {
  // 2026-09-25 optimize-16 w2b2 (u211): services in their own windows and
  // one row per account replace the catalog sum and the grouped lines.
  const { bar, fe } = makeBar({
    activeId: 'acct-mel',
    headlines: {
      'acct-mel': {
        services: [SPOTIFY],
        followerCards: [{ platform: 'spotify', basePlatform: 'spotify', measure: 'monthly_listeners', delta7dAbs: 120, change7d: { measure: 'monthly_listeners', from: { date: '2026-09-13', value: 2000 }, to: { date: '2026-09-20', value: 2120 } } }],
        personaByKey: { spotify: 'Elias Thorne III' },
      },
      'acct-kit': { services: [], followerCards: [] },
    },
  });
  await bar.refresh('test');
  const tray = fe.trays[0];
  assert.equal(fe.trays.length, 1);
  assert.equal(tray.img.template, true, 'template image for light/dark menu bars');
  assert.equal(tray.title, 'Spotify ▲ 5.6k');
  assert.equal(tray.tip, 'Elias Thorne · Spotify streams · 7 days to Sep 20: +5,567');
  const labels = tray.menu.items.map((i) => i.label).filter(Boolean);
  assert.ok(labels.includes('● Elias Thorne'));
  assert.ok(labels.includes('   Spotify streams · 7 days to Sep 20: +5,567'));
  assert.ok(labels.includes('   Elias Thorne III · Spotify monthly listeners: 2,120 on Sep 20, vs 2,000 on Sep 13'), 'listeners are named, never "Followers"');
  assert.ok(!labels.some((l) => /Delia/.test(l)), 'an artist with no figures gets no fabricated line');
  assert.deepEqual(labels.slice(-2), ['Open Fanmetrics', 'Quit']);
});

// Plan A fix wave A8 (D14): an artist whose only streaming service rounds its
// counts (YouTube Music) and who has no audience rows has no weekly figure,
// but stays in the menu with its lifetime, which carries ≈.
test('controller: a rounded-only artist with no audience rows stays in the menu with its ≈ lifetime', async () => {
  const lane = (day, value) => ({ day, at: `${day}T12:00:00Z`, value, seg: 0 });
  const ytmOnly = [{ id: 'r1|youtubemusic', owner: 'r1', platform: 'youtubemusic', readings: [lane('2026-09-13', 41000), lane('2026-09-20', 43000)] }];
  const { bar, fe } = makeBar({ activeId: 'acct-kit', headlines: { 'acct-kit': { streamLanes: ytmOnly, followerCards: [] } } });
  await bar.refresh('test');
  const labels = fe.trays[0].menu.items.map((i) => i.label).filter(Boolean);
  assert.ok(labels.includes('● Delia Marsh'), 'the artist stays in the menu: ' + labels.join(' | '));
  assert.ok(!labels.includes('No weekly figures yet'));
  const life = labels.find((l) => /43,000/.test(l));
  assert.ok(life, 'its lifetime shows: ' + labels.join(' | '));
  assert.match(life, /≈[\s\u2009]?43,000 streams/, 'the lifetime is a rounded figure: ≈');
  assert.ok(!labels.some((l) => /2,000/.test(l)), 'no weekly figure for a rounded service');
});

test('controller: no data → icon only, empty title', async () => {
  const { bar, fe } = makeBar({ activeId: 'acct-kit', headlines: { 'acct-kit': { services: [] } } });
  await bar.refresh('test');
  assert.equal(fe.trays[0].title, '');
  assert.ok(fe.trays[0].menu.items.some((i) => i.label === 'No weekly figures yet'));
});

test('controller: menuBarEnabled:false removes the tray; notifications still honour their own switch', async () => {
  const dir = tmpDir();
  saveNotified(notifiedPath(dir), new Set(), plainWriter);
  const { bar, fe } = makeBar({ dir, settings: { menuBarEnabled: false, notificationsEnabled: true }, headlines: {}, findings: { 'acct-mel': [row('m1')] } });
  await bar.refresh('test');
  assert.equal(fe.trays.length, 0);
  assert.equal(fe.notes.length, 1);
});

// 2026-09-25 optimize-16 w2b2 (u211): the click also pushes {artistId, route}
// over CHANNELS.NAV.OPEN_ARTIST_AT (tests/opt-w2-u211-menubar.test.js pins the payload).
test('controller: posts a notification whose click focuses the window; silent when focused', async () => {
  const dir = tmpDir();
  saveNotified(notifiedPath(dir), new Set(), plainWriter);
  const { bar, fe, win } = makeBar({ dir, headlines: {}, findings: { 'acct-mel': [row('m1')] } });
  await bar.refresh('test');
  assert.equal(fe.notes.length, 1);
  const n = fe.notes[0];
  assert.equal(n.opts.title, 'Elias Thorne');
  assert.equal(n.shown, true);
  n.handlers.click();
  assert.equal(win.restored, 1);
  assert.equal(win.focused, 1);

  const dir2 = tmpDir();
  saveNotified(notifiedPath(dir2), new Set(), plainWriter);
  const focusedBar = makeBar({ dir: dir2, focused: true, headlines: {}, findings: { 'acct-mel': [row('m1')] } });
  await focusedBar.bar.refresh('test');
  assert.equal(focusedBar.fe.notes.length, 0);
});

test('controller: tick refreshes only when the local signature changes; stop destroys the tray', async () => {
  const { bar, fe } = makeBar({ headlines: { 'acct-kit': { services: [{ ...SPOTIFY, abs: 10 }] } } });
  bar.start(); // fake setTimeout runs the first refresh immediately
  await bar._state.refreshing;
  const before = fe.trays[0].menu;
  assert.equal(await bar.tick(), null, 'same signature → no refresh');
  assert.equal(fe.trays[0].menu, before);
  bar.stop();
  assert.equal(fe.trays[0].destroyed, true);
});
