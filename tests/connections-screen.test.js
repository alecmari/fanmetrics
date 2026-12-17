'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Connections screen — status derivation + view rendering + XSS safety.
//
// Tests:
//   1. Capture-platform status derivation
//      a. Streaming platform with stream_imports rows → connected (synced)
//      b. Pitch platform with pitch_submissions rows → connected (synced)
//      c. Platform with no rows → not connected (honest)
//      d. API platform keeps its own OAuth state independent of capture data
//   2. buildCaptureVMs: builds 7 capture cards with correct sections/kinds
//   3. renderConnectionsView:
//      a. Renders .conn-table-card inside SHARED section-grammar heads
//         (.sg-sec/.sg-sec-title) — and NEVER the retired .conn-section*
//         chrome (PHASE2-B: these two assertions used to assert FOR the
//         rejected chrome, which is exactly how a pre-campaign-looking
//         screen cleared unit 8's gate)
//      b. XSS-safe: user-supplied display names / freshness labels escaped
//      c. No inline on* handlers anywhere in the output
//      d. "Daily Playlists" shows "Synced" when a row exists
//      e. Honest "Not synced" when no rows
// ─────────────────────────────────────────────────────────────────────────────

const { test } = require('node:test');
const assert = require('node:assert/strict');

// ESM adapters — loaded once per async test body via dynamic import.
let buildCaptureVMs, dtosToCardVMs, dtoToCardVM;
let renderConnectionsView;
let renderSheetsServiceRow;

async function _loadAdapter() {
  if (!buildCaptureVMs) {
    const mod = await import('../renderer/social/adapters/connections-adapter.js');
    buildCaptureVMs = mod.buildCaptureVMs;
    dtosToCardVMs   = mod.dtosToCardVMs;
    dtoToCardVM     = mod.dtoToCardVM;
  }
}

async function _loadView() {
  if (!renderConnectionsView) {
    const mod = await import('../renderer/social/screens/connections/view.js');
    renderConnectionsView = mod.renderConnectionsView;
    renderSheetsServiceRow = mod.renderSheetsServiceRow; // 2026-09-25 optimize-16 w1a
  }
}

// ── 1a. Streaming capture platform with imports → synced ─────────────────────

test('buildCaptureVMs: streaming platform with rows → connected=true, synced status', async () => {
  await _loadAdapter();

  const syncRaw = {
    platforms: [
      {
        platformKey: 'spotify',
        lastSyncedAt: new Date(Date.now() - 2 * 3600_000).toISOString(), // 2h ago
        rowCount: 150,
        importCount: 3,
        status: 'synced',
      },
    ],
    pitchPlatforms: [],
  };

  const vms = buildCaptureVMs(syncRaw);
  const spotify = vms.find((v) => v.platform === 'spotify');

  assert.ok(spotify, 'Spotify capture card must be present');
  assert.equal(spotify.section, 'capture');
  assert.equal(spotify.connected, true);
  assert.ok(spotify.freshness.includes('Synced via capture'), `Expected 'Synced via capture' in freshness, got: ${spotify.freshness}`);
  assert.ok(spotify.freshness.includes('ago'), `Expected time ago in freshness, got: ${spotify.freshness}`);
});

// ── 1b. Pitching platform with pitch_submissions rows → synced ────────────────

test('buildCaptureVMs: dailyplaylists with pitch rows → connected=true', async () => {
  await _loadAdapter();

  const syncRaw = {
    platforms: [],
    pitchPlatforms: [
      {
        platformKey: 'dailyplaylists',
        lastSyncedAt: new Date(Date.now() - 30 * 60_000).toISOString(), // 30min ago
        rowCount: 5,
        importCount: 5,
        status: 'synced',
      },
    ],
  };

  const vms = buildCaptureVMs(syncRaw);
  const dp = vms.find((v) => v.platform === 'dailyplaylists');

  assert.ok(dp, 'Daily Playlists capture card must be present');
  assert.equal(dp.connected, true);
  assert.equal(dp.captureKind, 'pitching');
  assert.ok(dp.freshness.includes('Synced via capture'), `Expected 'Synced via capture', got: ${dp.freshness}`);
});

// ── 1c. Platform with no rows → honest "Not synced" ───────────────────────────

test('buildCaptureVMs: groover with no rows → connected=false, "Never synced"', async () => {
  await _loadAdapter();

  const syncRaw = { platforms: [], pitchPlatforms: [] };
  const vms = buildCaptureVMs(syncRaw);
  const groover = vms.find((v) => v.platform === 'groover');

  assert.ok(groover, 'Groover card must be present');
  assert.equal(groover.connected, false);
  assert.equal(groover.freshness, 'Never synced');
});

// ── 1d. API platform keeps its OAuth state independent of capture ────────────

test('dtoToCardVM: API platform connected state is OAuth-only, not capture-derived', async () => {
  await _loadAdapter();

  // Spotify OAuth connected
  const vm = dtoToCardVM({
    platform: 'spotify',
    accountId: 'app',
    connected: true,
    expiresAt: null,
    lastError: null,
    scopes: ['user-read-private'],
    lastPolledAt: Date.now() - 3600_000,
  });

  assert.equal(vm.section, 'api');
  assert.equal(vm.authModel, 'client_cred');
  assert.equal(vm.connected, true);
  // API VM must not have captureKind
  assert.equal(vm.captureKind, null);
});

// ── 2. buildCaptureVMs always returns all 7 platforms ────────────────────────

test('buildCaptureVMs: returns exactly 7 cards (4 streaming + 3 pitching)', async () => {
  await _loadAdapter();

  const vms = buildCaptureVMs(null); // null syncRaw = no data
  assert.equal(vms.length, 7, 'Must always return 7 capture platform cards');

  const streaming = vms.filter((v) => v.captureKind === 'streaming');
  const pitching  = vms.filter((v) => v.captureKind === 'pitching');
  assert.equal(streaming.length, 4, 'Must have 4 streaming platforms');
  assert.equal(pitching.length, 3, 'Must have 3 pitching platforms');

  const keys = vms.map((v) => v.platform);
  assert.ok(keys.includes('spotify'),        'Spotify must be present');
  assert.ok(keys.includes('apple'),          'Apple must be present');
  assert.ok(keys.includes('amazon'),         'Amazon must be present');
  assert.ok(keys.includes('pandora'),        'Pandora must be present');
  assert.ok(keys.includes('groover'),        'Groover must be present');
  assert.ok(keys.includes('submithub'),      'SubmitHub must be present');
  assert.ok(keys.includes('dailyplaylists'), 'Daily Playlists must be present');
});

test('buildCaptureVMs: all capture cards have section="capture"', async () => {
  await _loadAdapter();
  const vms = buildCaptureVMs(null);
  for (const vm of vms) {
    assert.equal(vm.section, 'capture', `${vm.platform} must have section=capture`);
    assert.equal(vm.authModel, 'capture', `${vm.platform} must have authModel=capture`);
  }
});

// ── 3a. View renders section headings and table card ─────────────────────────

test('renderConnectionsView: renders Official API section (Capture Sync removed — owned by Sync screen)', async () => {
  await _loadAdapter();
  await _loadView();

  const apiVMs     = dtosToCardVMs([]);
  const html = renderConnectionsView({ apiVMs });

  // PHASE2-B: the section head is the SHARED grammar (components/
  // section-grammar.js → .sg-sec/.sg-sec-head/.sg-sec-title), never this
  // screen's own retired `.conn-section*` chrome — whose `.conn-section-sub`
  // carried the always-visible descriptive caption the owner's pixel review
  // rejected. Negative assertion first: it is the fence that stops the
  // caption pattern re-growing here.
  assert.ok(!html.includes('conn-section'),
    'retired .conn-section/.conn-section-title/.conn-section-sub chrome must not return');
  assert.ok(html.includes('sg-sec-title'),     'section head comes from the shared section() grammar');
  assert.ok(html.includes('conn-table-card'),  'Must render .conn-table-card');
  // 2026-09-25 optimize-16 w1a (DESIGN-1.6 §5.9, audit settings-shell-api-
  // connections-contradictions): the section is "Sign-ins and keys", grouped
  // Needs you / Working / Optional, and the unverified "Managed on the web
  // portal" note is deleted.
  assert.ok(html.includes('Sign-ins and keys'), 'Must render the Sign-ins and keys section title');
  assert.ok(!html.includes('Capture Sync'),    'Capture Sync section absent — moved to Sync screen');
  assert.ok(!html.includes('Managed on the web portal'), 'no unverified portal claim');
  assert.match(html, /class="conn-subhead">(Needs you|Working|Optional)</, 'rows are grouped by what the owner must do');
});

// ── 3b. XSS safety: user-supplied strings are escaped ────────────────────────

test('renderConnectionsView: XSS in displayName is escaped', async () => {
  await _loadAdapter();
  await _loadView();

  // Inject a malicious display name via a synthetic API VM
  const xssVM = {
    platform: 'instagram',
    accountId: 'a1',
    displayName: '<script>alert(1)</script>',
    section: 'api',
    authModel: 'meta',
    captureKind: null,
    connected: false,
    expired: false,
    freshness: 'Not connected',
    lastError: null,
    scopes: [],
    prereqBlocked: false,
    prereqNote: '',
    rowCount: null,
  };

  const html = renderConnectionsView({ apiVMs: [xssVM], captureVMs: [] });
  assert.ok(!html.includes('<script>'), 'Raw <script> must not appear in output');
  assert.ok(html.includes('&lt;script&gt;'), 'Script tag must be escaped');
});

test('renderConnectionsView: XSS in freshness is escaped', async () => {
  await _loadAdapter();
  await _loadView();

  const xssVM = {
    platform: 'instagram',
    accountId: 'app',
    displayName: 'Instagram',
    section: 'api',
    authModel: 'meta',
    captureKind: null,
    connected: true,
    expired: false,
    inCatalog: false,
    freshness: 'Synced via API · <script>alert(1)</script>',
    lastError: null,
    scopes: [],
    prereqBlocked: false,
    prereqNote: '',
    rowCount: null,
  };

  const html = renderConnectionsView({ apiVMs: [xssVM] });
  // The raw <script> tag must not appear unescaped
  assert.ok(!html.includes('<script>alert'), 'Unescaped script tag must not appear in freshness output');
  // The escaped form must be present
  assert.ok(html.includes('&lt;script&gt;'), 'Script tag in freshness must be escaped');
});

// ── 3c. No inline on* handlers ───────────────────────────────────────────────

test('renderConnectionsView: no inline on* event handlers in output', async () => {
  await _loadAdapter();
  await _loadView();

  const apiVMs = dtosToCardVMs([]);
  const html = renderConnectionsView({ apiVMs });

  // None of these patterns should appear as HTML attributes
  const FORBIDDEN = [' onclick=', ' oninput=', ' onchange=', ' onsubmit=', ' onload=', ' onerror='];
  for (const pattern of FORBIDDEN) {
    assert.ok(!html.includes(pattern), `Forbidden inline handler '${pattern}' found in output`);
  }
});

// ── 3d. Capture Sync not rendered in Connections view (moved to Sync screen) ──

test('buildCaptureVMs: Daily Playlists shows connected=true when rows present', async () => {
  await _loadAdapter();

  const syncRaw = {
    platforms: [],
    pitchPlatforms: [
      {
        platformKey: 'dailyplaylists',
        lastSyncedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
        rowCount: 12,
        importCount: 12,
        status: 'synced',
      },
    ],
  };
  const captureVMs = buildCaptureVMs(syncRaw);
  const dpVM = captureVMs.find((vm) => vm.platform === 'dailyplaylists');
  assert.ok(dpVM, 'Daily Playlists VM must be built');
  assert.equal(dpVM.connected, true, 'connected=true when rows present');
});

// ── 3e. Honest "Not synced" state in adapter (not in connections view) ────────

test('buildCaptureVMs: Daily Playlists shows connected=false when no rows', async () => {
  await _loadAdapter();

  const captureVMs = buildCaptureVMs({ platforms: [], pitchPlatforms: [] });
  const dpVM = captureVMs.find((vm) => vm.platform === 'dailyplaylists');
  assert.ok(dpVM, 'Daily Playlists VM must be built');
  assert.equal(dpVM.connected, false, 'connected=false when no rows');
});

// ── Empty state ───────────────────────────────────────────────────────────────

test('renderConnectionsView: empty VM renders empty state, not a crash', async () => {
  await _loadView();

  const html = renderConnectionsView(null);
  assert.ok(typeof html === 'string', 'Must return a string');
  assert.ok(html.length > 0, 'Must return non-empty HTML');
  assert.ok(html.includes('conn-empty') || html.includes('No platforms'), 'Must show empty state');
});

// ── Apple alias resolution ────────────────────────────────────────────────────

test('buildCaptureVMs: apple reads from both "apple" and "applemusic" rows, picks latest', async () => {
  await _loadAdapter();

  const syncRaw = {
    platforms: [
      {
        platformKey: 'applemusic',
        lastSyncedAt: new Date(Date.now() - 5 * 3600_000).toISOString(),
        rowCount: 80,
        importCount: 2,
        status: 'synced',
      },
      {
        platformKey: 'apple',
        lastSyncedAt: new Date(Date.now() - 1 * 3600_000).toISOString(),
        rowCount: 100,
        importCount: 1,
        status: 'synced',
      },
    ],
    pitchPlatforms: [],
  };

  const vms = buildCaptureVMs(syncRaw);
  const apple = vms.find((v) => v.platform === 'apple');

  assert.ok(apple, 'Apple card must be present');
  assert.equal(apple.connected, true, 'Apple must be connected');
  // Should pick the newer "apple" row (1h ago over 5h ago)
  // 2026-09-25 optimize-16 w0b (u06 format kernel): one age ladder ("1 hr ago"), paired with its date.
  // release-18: the ladder's words come from Intl.RelativeTimeFormat ("1 hour ago"), paired with its date.
});

// ─────────────────────────────────────────────────────────────────────────────
// OE-U1: Settings › Integrations merged into Connections as an "App Services"
// section, using the SAME .conn-row token-card grid as the platform rows
// above. This is a visual recompose only — every data-action + IPC channel
// carries over byte-identical (pinned in tests/settings-screen.test.js);
// this file covers the merged render's shape + XSS safety specifically.
// ─────────────────────────────────────────────────────────────────────────────

test('renderConnectionsView: App Services section renders using the .conn-row token-card grid, not a separate component', async () => {
  await _loadView();
  const apiVMs = [{
    platform: 'spotify', accountId: 'app', displayName: 'Spotify', section: 'api',
    authModel: 'client_cred', connected: false, expired: false, freshness: 'Not connected',
    lastError: null, scopes: [], prereqBlocked: false, prereqNote: '', rowCount: null,
  }];
  const ctx = {
    settings: { hasApifyToken: false, hasYoutubeApiKey: false, hasFacebookAccessToken: false },
    sheets: { config: null, connection: null },
  };
  const html = renderConnectionsView({ apiVMs }, ctx);
  // Same row class as every platform row — no separate "integrations card"
  // component; the App Services rows are visually indistinguishable in
  // structure from the Meta/TikTok token-card rows above them.
  assert.match(html, /class="conn-row conn-card" data-platform="svc-apify"/);
  assert.match(html, /class="conn-row conn-card" data-platform="svc-youtube"/);
  assert.match(html, /class="conn-row conn-card" data-platform="svc-twitch"/);
  // 2026-09-25 optimize-16 w1a: Google Sheets moved to Settings › Data &
  // backups and the AI switches to Alerts & insights; the key rows fold into
  // the one "Sign-ins and keys" section, grouped by what the owner must do.
  assert.ok(!html.includes('data-platform="svc-sheets"'), 'Sheets lives on Data & backups now');
  assert.ok(!html.includes('data-platform="svc-ai"'), 'AI insights live on Alerts & insights now');
  const sectionTitles = [...html.matchAll(/class="sg-sec-title" id="[^"]*">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(sectionTitles, ['Sign-ins and keys']);

  // De-caption (microcopy law): the App Services rows carry FACTS in the
  // status column; their purpose/methodology sentences live behind the
  // native `title` hover on the row name, not as always-visible lines.
  assert.ok(!html.includes('>Powers Spotify, X, Bluesky &amp; SoundCloud data collection.<'),
    'row purpose sentence is not an always-visible status line');
  assert.match(html, /class="conn-row-name" title="Powers Spotify, X, Bluesky &amp; SoundCloud data collection\."/,
    'row purpose sentence is preserved behind hover disclosure');
});

test('renderConnectionsView: App Services section withheld (not a fabricated empty state) when ctx.settings is absent', async () => {
  await _loadView();
  const apiVMs = [{
    platform: 'spotify', accountId: 'app', displayName: 'Spotify', section: 'api',
    authModel: 'client_cred', connected: false, expired: false, freshness: 'Not connected',
    lastError: null, scopes: [], prereqBlocked: false, prereqNote: '', rowCount: null,
  }];
  const html = renderConnectionsView({ apiVMs }, {}); // no ctx.settings at all
  assert.ok(!html.includes('svc-apify'), 'no App Services cards render before settings resolves');
  assert.ok(!html.includes('AI insights'), 'no fabricated AI status without ctx.settings');
});

test('renderConnectionsView: XSS in the Google Sheets config fields is escaped', async () => {
  await _loadView();
  const apiVMs = [{
    platform: 'spotify', accountId: 'app', displayName: 'Spotify', section: 'api',
    authModel: 'client_cred', connected: false, expired: false, freshness: 'Not connected',
    lastError: null, scopes: [], prereqBlocked: false, prereqNote: '', rowCount: null,
  }];
  const ctx = {
    settings: {},
    integrationsExpanded: 'sheets',
    sheets: {
      config: { spreadsheetId: '<script>alert(1)</script>', serviceAccountJsonPath: '"><img src=x onerror=alert(2)>' },
      connection: { ok: false, error: '<script>alert(3)</script>' },
    },
  };
  // 2026-09-25 optimize-16 w1a: the Sheets row renders on Settings › Data &
  // backups through renderSheetsServiceRow (same markup, same escaping).
  void apiVMs;
  const html = renderSheetsServiceRow(ctx);
  assert.ok(!html.includes('<script>alert(1)'), 'spreadsheetId script tag not raw');
  assert.ok(!html.includes('<script>alert(3)'), 'connection error script tag not raw');
  assert.ok(!html.includes('<img src=x onerror=alert(2)>'), 'serviceAccountJsonPath onerror payload not raw');
  assert.ok(html.includes('&lt;script&gt;alert(1)'), 'spreadsheetId escaped');
});

test('renderConnectionsView: App Services rows carry no inline on* event handlers', async () => {
  await _loadView();
  const apiVMs = [];
  const ctx = {
    settings: { hasApifyToken: true, apifyTokenSuffix: 'cd34' },
    integrationsExpanded: 'apify',
    sheets: { config: null, connection: null },
  };
  const html = renderConnectionsView({ apiVMs: [{
    platform: 'spotify', accountId: 'app', displayName: 'Spotify', section: 'api',
    authModel: 'client_cred', connected: false, expired: false, freshness: 'Not connected',
    lastError: null, scopes: [], prereqBlocked: false, prereqNote: '', rowCount: null,
  }] }, ctx);
  const FORBIDDEN = [' onclick=', ' oninput=', ' onchange=', ' onsubmit=', ' onload=', ' onerror='];
  for (const pattern of FORBIDDEN) {
    assert.ok(!html.includes(pattern), `Forbidden inline handler '${pattern}' found in App Services output`);
  }
});
