'use strict';

// optimize-16 wave 0, unit 0.3 — FIX ROUND (2026-09-25). Tripwire.
//
// Owner decision 10 drops the cross-platform "reach" sum: the workspace read
// model no longer sends `totalReach` (it lists each account's latest reading
// with its named measure and date in `audience[]`). A consumer that still
// reads `artist.totalReach` would turn the missing field into a made-up
// "0 reach" for every artist (workspace-adapter's old `Number(totalReach || 0)`
// → Roster, Settings › Artists, and the artist menu's has-data split).
//
// The adapter half (workspace-adapter, roster adapter) lands WITH the
// read-model change (w0r repair, 2026-09-25); the render tests below pin that
// no consumer prints a summed or zero reach with the VM this unit ships.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('no-sum · workspace-adapter forwards audience[] and never coerces a missing total to 0', async () => {
  const src = read('renderer/social/adapters/workspace-adapter.js');
  assert.doesNotMatch(src, /totalReach\s*\|\|\s*0/);
  const { loadWorkspaceVM } = await import(path.join(ROOT, 'renderer/social/adapters/workspace-adapter.js'));
  const audience = [{ platformKey: 'instagram', basePlatform: 'instagram', measure: 'followers', value: 36802, date: '2026-09-21' }];
  globalThis.window = { api: { v2: { workspace: { load: async () => ({
    artists: [
      { id: 'a1', name: 'Elias Thorne', enabledPlatforms: ['instagram'], platformCount: 1, audience, hasAudienceData: true, postCount: 5 },
      { id: 'a2', name: 'Empty', enabledPlatforms: [], platformCount: 0, audience: [], hasAudienceData: false, postCount: 0 },
    ],
  }) } } } };
  try {
    const vm = await loadWorkspaceVM();
    const [max, empty] = vm.artists;
    assert.equal(max.totalReach, undefined, 'no summed reach reaches the renderer');
    assert.deepEqual(max.audience, audience);
    assert.equal(max.hasAudienceData, true);
    assert.equal(empty.hasAudienceData, false);
  } finally {
    delete globalThis.window;
  }
});

// 2026-09-25 optimize-16 w0r (repair round): this test used to grep
// shell.js / settings/workspace.js / roster/view.js / roster/compare.js for
// source edits that belong to later units (1.1b shell, 2.10 Roster + Settings
// artist row) and that this unit may not make. It now pins the BEHAVIOUR those
// consumers show with the VM this unit ships: whatever they read, no surface
// prints a summed or a made-up "0 reach". The source clean-up rides as exact
// snippets in the unit's needs_from_others.

function stubWorkspace(artists) {
  globalThis.window = { api: { v2: { workspace: { load: async () => ({ artists }) } } } };
}

const LIVE = [
  { id: 'max', name: 'Elias Thorne', enabledPlatforms: ['instagram', 'spotify'], platformCount: 2, postCount: 40,
    lastScrapedAt: '2026-09-21T09:00:00.000Z', hasAudienceData: true,
    audience: [
      { platformKey: 'instagram', basePlatform: 'instagram', measure: 'followers', value: 36802, date: '2026-09-21' },
      { platformKey: 'spotify', basePlatform: 'spotify', measure: 'monthly_listeners', value: 1238000, date: '2026-09-20' },
    ] },
  { id: 'delia', name: 'Delia Marsh', enabledPlatforms: ['spotify'], platformCount: 1, postCount: 0,
    lastScrapedAt: null, hasAudienceData: false, audience: [] },
];

async function liveVM() {
  stubWorkspace(LIVE);
  try {
    const { loadWorkspaceVM } = await import(path.join(ROOT, 'renderer/social/adapters/workspace-adapter.js'));
    return await loadWorkspaceVM();
  } finally {
    delete globalThis.window;
  }
}

test('no-sum · the workspace VM carries no totalReach key at all (not 0, not null)', async () => {
  const vm = await liveVM();
  for (const a of vm.artists) {
    assert.equal(Object.prototype.hasOwnProperty.call(a, 'totalReach'), false, `${a.name}: no reach key`);
    assert.ok(Array.isArray(a.audience), `${a.name}: per-account audience list`);
  }
  assert.equal(vm.artists[0].audience[1].measure, 'monthly_listeners', 'each reading names its measure');
});

// 2026-09-25 optimize-16 w0r, round 2: the round-1 rewrite above only asserted
// that no NUMERIC reach appears, so a bare "— reach · no earlier capture to
// compare" (false: both artists have months of readings) passed, and shell.js
// dropped out of the net. These tests pin the honest replacement — the absent
// total WITH its reason plus the per-account readings — and they FAIL until
// the consumer patch (shell.js, settings/workspace.js, roster/view.js,
// roster/compare.js, electron/menubar/index.js) lands with this unit.

// 2026-09-25 optimize-16 w2b1 (u210): the Roster card, its "— combined reach"
// level and the compare rail are retired with the 2.10 rebuild (DESIGN-1.6
// §5.10). The Roster now reads the workspace read model's `roster` block: one
// row per artist, each account on its own line. This pins the same law on the
// new surface — no reach word, no summed level, nothing added across accounts.
test('no-sum · Roster: no reach level, no total — every account on its own line', async () => {
  const { buildRosterVM } = await import('file://' + path.join(ROOT, 'renderer/social/screens/roster/adapter.js'));
  const { renderRoster } = await import('file://' + path.join(ROOT, 'renderer/social/screens/roster/view.js'));
  const row = (key, platform, from, to) => ({
    key, platformKey: key, platform, handleText: '@x', noun: 'followers', state: 'change', change: to - from, primary: true,
    passport: { metric: { kind: 'followers', noun: 'followers' }, whose: { platform }, value: { n: to }, period: { kind: 'point' },
      asOf: { basis: 'moment', dataDate: '2026-09-21' }, exact: { mark: null },
      compare: { from: { n: from, date: '2026-09-14' }, to: { n: to, date: '2026-09-21' }, sameSource: true, reason: null, delta: to - from, pct: ((to - from) / from) * 100, days: 7 } },
    spark: null,
  });
  const block = {
    ok: true, now: '2026-09-25T15:00:00.000Z',
    windows: { followers: { ok: true, from: '2026-09-14', to: '2026-09-21', days: 7 }, spotify: { ok: false } },
    artists: [{ id: 'max', name: 'Elias Thorne', names: 2, accounts: 12, up: { up: 1, of: 2 }, asOf: '2026-09-21',
      followers: { ok: true, rows: [row('instagram', 'instagram', 27951, 36802), row('tiktok', 'tiktok', 87339, 87479)], narrow: ['instagram', 'tiktok'], wide: ['instagram', 'tiktok'] },
      listeners: { state: 'absent', reason: 'not_collected' }, streams: { state: 'absent', reason: 'not_collected' },
      topPost: { state: 'none' }, postsThisWeek: { state: 'none', perPlatform: [] }, errors: {} }],
  };
  const vm = buildRosterVM({ status: 'ready', block, spans: {} });
  const html = renderRoster(vm, { collectRole: 'writer' });
  const text = html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.doesNotMatch(text, /\breach\b/i, 'no reach word, numeric or dashed');
  assert.doesNotMatch(text, /124,281|36,802 \+ 87,479/, 'no sum of the two accounts');
  assert.match(text, /36,802/);
  assert.match(text, /87,479/);
  assert.match(text, /never added across accounts, platforms or artists/);
});

test('no-sum · Settings › Artists row prints no reach at all — its platform count only', async () => {
  const vm = await liveVM();
  globalThis.window = { api: {} };
  try {
    const mod = await import('file://' + path.join(ROOT, 'renderer/social/screens/settings/workspace.js'));
    const html = mod.renderSettingsWorkspace({
      activeArtistId: 'max', settingsSection: 'workspace', settings: null, settingsBusy: {},
      theme: { mode: 'light' }, workspace: { ...vm, name: null, timezone: null },
    }, {});
    const rows = (html.match(/<div class="mem-info">[\s\S]*?<\/div><\/div>/g) || []).map((r) => r.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const maxRow = rows.find((r) => /Elias Thorne/.test(r));
    assert.ok(maxRow, 'Max row renders');
    // 2026-09-25 optimize-16 w2b1 (u210): the row counts "accounts" (the Roster / Accounts & history word).
    assert.equal(maxRow, 'Elias Thorne 2 accounts');
    assert.doesNotMatch(html, /\breach\b/, 'no reach word on an artist row, numeric or dashed');
  } finally {
    delete globalThis.window;
  }
});

test('no-sum · shell artist menu splits on posts OR audience readings, never on a summed reach', () => {
  const src = read('renderer/social/layout/shell.js');
  assert.doesNotMatch(src, /totalReach/, 'the artist menu must not read the retired sum (it coerced to 0)');
  assert.match(src, /hasAudienceData/, 'an artist with readings but no posts is not an "Empty account"');
});

test('no-sum · consumers carry no totalReach fallback', () => {
  // 2026-09-25 optimize-16 w2b1 (u210): roster/compare.js is deleted with the compare rail.
  for (const rel of ['renderer/social/screens/settings/workspace.js', 'renderer/social/screens/roster/view.js', 'renderer/social/screens/roster/adapter.js']) {
    assert.doesNotMatch(read(rel), /artist\.totalReach|a\.totalReach/, rel);
  }
});

test('no-sum · menu bar draws ONE ROW PER MEASURE — no multi-line item title, listeners never under Followers', async () => {
  const { createMenuBar } = require(path.join(ROOT, 'electron/menubar/index.js'));
  const trays = [];
  class Tray {
    constructor(img) { this.img = img; trays.push(this); }
    setTitle(t) { this.title = t; }
    setToolTip(t) { this.tip = t; }
    setContextMenu(m) { this.menu = m; }
    destroy() {}
  }
  const ch = (measure, from) => ({ measure, from: { date: from }, to: { date: '2026-09-21' } });
  const bar = createMenuBar({
    electron: {
      Tray,
      Notification: class { static isSupported() { return false; } on() {} show() {} },
      Menu: { buildFromTemplate: (t) => ({ items: t }) },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, setTemplateImage() {} }) },
      app: { on() {}, removeListener() {}, focus() {}, quit() {} },
      BrowserWindow: { getFocusedWindow: () => null },
    },
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { executeJavaScript: async () => 'max' } }),
    userDataDir: fs.mkdtempSync(path.join(require('os').tmpdir(), 'w0r-r3-mb-')),
    loadSettings: () => ({ notificationsEnabled: false }),
    writer: (p, d) => fs.writeFileSync(p, d),
    now: () => new Date('2026-09-24T12:00:00Z'),
    log: { info() {}, warn() {}, debug() {} },
    timers: { setTimeout: (fn) => { fn(); return 1; }, clearTimeout() {}, setInterval: () => 2, clearInterval() {} },
    readers: {
      listArtists: () => [{ id: 'max', name: 'Elias Thorne' }],
      // Elias Thorne, clone DB: Instagram +8,851 (Sep 14 → Sep 21), YouTube +460,
      // Spotify monthly listeners +362 (Sep 12 → Sep 20).
      headline: () => ({ streamsDelta: 1238, dataThrough: '2026-09-21', followerCards: [
        { basePlatform: 'instagram', measure: 'followers', delta7dAbs: 8851, change7d: ch('followers', '2026-09-14') },
        { basePlatform: 'youtube', measure: 'subscribers', delta7dAbs: 460, change7d: ch('subscribers', '2026-09-14') },
        { basePlatform: 'spotify', measure: 'monthly_listeners', delta7dAbs: 362, change7d: { ...ch('monthly_listeners', '2026-09-12'), from: { date: '2026-09-12', value: 2196 }, to: { date: '2026-09-20', value: 2558 } } },
      ] }),
      loadFindings: () => ({ read: true, findings: [] }),
      signature: () => 'sig',
    },
  });
  await bar.refresh('test');
  const labels = trays[0].menu.items.map((i) => i.label).filter(Boolean);
  assert.ok(!labels.some((l) => /\n/.test(l)), 'no menu item title carries embedded newlines');
  // 2026-09-25 optimize-16 w2b2 (u211): one row per ACCOUNT, persona first
  // (decision 22); a rolling gauge reads "vs {date}" (K17), never "+362".
  assert.ok(labels.includes('   Elias Thorne · Instagram followers: +8,851 (Sep 14 → Sep 21)'));
  assert.ok(labels.includes('   Elias Thorne · YouTube subscribers: +460 (Sep 14 → Sep 21)'));
  assert.ok(labels.includes('   Elias Thorne · Spotify monthly listeners: 2,558 on Sep 20, vs 2,196 on Sep 12'));
  assert.ok(!labels.some((l) => /followers[^\n]*Spotify|Spotify[^\n]*followers/i.test(l)), 'listeners are never followers');
});

test('no-sum · roster adapter never coerces a missing level to 0 (source guard)', () => {
  const src = read('renderer/social/screens/roster/adapter.js');
  assert.doesNotMatch(src, /last: Number\(artist\.totalReach\) \|\| 0/);
  assert.doesNotMatch(src, /24000 \+ \(seed % 90000\)/, 'no invented fixture level');
});
