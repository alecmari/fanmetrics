'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Settings › API connections (rail id 'api') — the Official API credential
// cards + OAuth panels are REACHABLE again.
//
// The surface (`screens/connections/view.js` → renderConnectionsView) was the
// legacy Settings body's 'connections' sub-section. U-90 promoted the capture
// BOARD to the 'connections' route and U-73's rail flip retired the legacy
// body — but the board never absorbed the credential cards, so the only door
// to "Connect with TikTok" / Meta OAuth vanished. Found live 2026-09-01 when
// the owner could not find the TikTok panel anywhere in the app.
//
// These pins assert, from the outside:
//   1. the rail admits `api`, its label, and nothing else moved (default
//      landing unchanged; `connections` is STILL a route, not a section);
//   2. the section is registered and its render — through the chassis
//      registry, with a VM shaped like the adapter's — contains the TikTok
//      OAuth panel's Connect button and credential fields;
//   3. its loader puts the connections VM on `state.connections` (the key the
//      OAuth handlers read) AND on the chassis spine;
//   4. the smoke walk photographs it (a rail section with no pseudo-route is a
//      surface the pixel gate can never reject).
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

function modulePath(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

const TIKTOK_DTO = {
  platform: 'tiktok', accountId: 'app', connected: false,
  expiresAt: null, lastError: null, scopes: [], lastPolledAt: null,
};

function installStubs() {
  globalThis.window = {
    api: {
      connections: { list: async () => [TIKTOK_DTO] },
      activity: { load: async () => ({ runs: [] }) },
      sheets: { loadConfig: async () => ({ spreadsheetId: 'sheet-1', lastSync: null }) },
      v2: {
        sync: { load: async () => null },
        workspace: { load: async () => ({ name: null, timezone: null, artists: [] }) },
      },
      settings: { load: async () => ({}), patch: async () => ({ ok: true }) },
    },
  };
  globalThis.document = {
    documentElement: { dataset: {}, style: { setProperty() {} } },
    querySelector: () => null,
    addEventListener() {},
  };
  globalThis.localStorage = {
    _m: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; },
    setItem(k, v) { this._m[k] = String(v); },
    removeItem(k) { delete this._m[k]; },
    clear() { this._m = {}; },
  };
  globalThis.window.localStorage = globalThis.localStorage;
  globalThis.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
}

let rail; let view; let section;

test.before(async () => {
  installStubs();
  rail = await import(modulePath('screens/settings/rail.js'));
  view = await import(modulePath('screens/settings/view.js'));
  section = await import(modulePath('screens/settings/sections/api-connections.js'));
  // 2026-09-25 optimize-16 w1a: the page that composes it registers.
  await import(modulePath('screens/settings/pages/connections-keys.js'));
});

// 2026-09-25 optimize-16 w1a (DESIGN-1.6 §5.9): API connections is the
// "Sign-ins and keys" group of Settings › Connections & keys; the retired id
// `api` resolves there through the alias table.
test('`api` resolves to Connections & keys, and nothing else moved', () => {
  assert.equal(rail.isSettingsSection('api'), true);
  assert.equal(rail.resolveSettingsSection('api'), 'connections-keys');
  assert.equal(rail.SETTINGS_SECTION_LABELS['connections-keys'], 'Connections & keys');
  assert.equal(rail.SETTINGS_DEFAULT_SECTION, 'general');
  // `connections` is a ROUTE (the board), pinned by settings-u35-truth — the
  // section deliberately does not reuse that id.
  assert.equal(rail.isSettingsSection('connections'), false);
});

test('the section is registered and renders the TikTok OAuth panel through the chassis registry', () => {
  assert.equal(view.hasSettingsSection('api'), true, 'sections/api-connections.js must register `api`');

  const vm = {
    connections: {
      apiVMs: [{
        platform: 'tiktok', accountId: 'app', displayName: 'TikTok',
        authModel: 'tiktok_oauth', section: 'api', connected: false,
        expiresAt: null, lastError: null, scopes: [], lastPolledAt: null,
        prereqBlocked: false, prereqNote: '', captureNote: '', tokenState: null,
      }],
      captureVMs: [],
      apiCatalogueUnavailable: false,
    },
  };
  const ctx = {
    activeArtistId: 'artist-mel', settings: {}, sheets: { config: null, connection: null, lastSync: null },
    integrationsExpanded: null, settingsBusy: {}, creativeModel: null,
    connectionsTiktokOauth: null, connectionsMetaOauth: null, manualCaptureWindowAvailable: true,
  };
  const html = section.renderApiConnectionsSection(vm, ctx);

  assert.match(html, /Sign-ins and keys/, 'section head'); // 2026-09-25 optimize-16 w1a
  assert.match(html, /data-action="connections-tiktok-oauth-start"/, 'the Connect with TikTok button must render');
  assert.match(html, /data-conn-field="clientId"/, 'Client Key field');
  assert.match(html, /data-conn-field="clientSecret"/, 'Client Secret field');
  assert.match(html, /class="conn-subhead">Optional</, 'grouped by what the owner must do');
});

test('an absent connections VM is handed through, not fabricated into an empty catalogue', () => {
  const html = section.renderApiConnectionsSection({}, { settings: {} });
  assert.match(html, /did not answer/, 'the view must draw its own typed-absent state for a missing VM');
  assert.doesNotMatch(html, /no platforms in its catalogue/, 'a missing read must not read as "answered zero"');
});

test('load() writes the connections VM to state.connections AND the chassis spine, and fetches sheets config once', async () => {
  const state = { activeArtistId: 'artist-mel', settingsChassis: { role: 'owner' } };
  await section.loadApiConnectionsSection(state);

  assert.ok(state.connections && Array.isArray(state.connections.apiVMs), 'state.connections must carry the adapter VM');
  assert.ok(state.connections.apiVMs.some((v) => v.platform === 'tiktok'), 'the TikTok card must be present');
  assert.equal(state.settingsChassis.connections, state.connections, 'same object on the spine — written once');
  assert.equal(state.settingsChassis.role, 'owner', 'the spine is extended, never replaced');
  assert.equal(state.sheets.config.spreadsheetId, 'sheet-1', 'App Services rows need the sheets config');
});

test('the smoke walk photographs the page (pseudo-route settings-connections-keys)', () => {
  // 2026-09-25 optimize-16 w1a: the section lives on Connections & keys.
  const smoke = fs.readFileSync(path.resolve(__dirname, 'smoke-electron.cjs'), 'utf8');
  assert.match(smoke, /'settings-connections-keys':\s*'connections-keys'/);
  assert.match(smoke, /'settings-connections-keys',/);
});
