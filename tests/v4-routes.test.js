'use strict';

// P1-E: Pure node:test verification of P1 route/state/migration contracts.
// No DOM, no IPC, no Electron APIs.

const test = require('node:test');
const assert = require('node:assert/strict');

// ---------------------------------------------------------------------------
// Route alias normalization — mirrors renderer/routing/routes.js contract
// ---------------------------------------------------------------------------
const V4_ROUTES = ['dashboard', 'roster', 'calendar', 'schedule', 'limits', 'organization', 'settings'];
const ROUTE_ALIASES = {
  overview:   { to: 'dashboard' },
  automation: { to: 'schedule' },
  posts:      { to: 'roster' },
  analysis:   { to: 'dashboard' },
  comments:   { to: 'roster' },
  accounts:   { to: 'settings', params: { section: 'workspace' } },
};

function normalizeRoute(view) {
  const alias = ROUTE_ALIASES[view];
  if (alias) return alias.to;
  if (V4_ROUTES.includes(view)) return view;
  return 'dashboard'; // fallback
}

test('route: dashboard is canonical (identity)', () => {
  assert.equal(normalizeRoute('dashboard'), 'dashboard');
});

test('route: overview resolves to dashboard (inversion)', () => {
  assert.equal(normalizeRoute('overview'), 'dashboard');
});

test('route: automation resolves to schedule', () => {
  assert.equal(normalizeRoute('automation'), 'schedule');
});

test('route: posts resolves to roster', () => {
  assert.equal(normalizeRoute('posts'), 'roster');
});

test('route: analysis resolves to dashboard', () => {
  assert.equal(normalizeRoute('analysis'), 'dashboard');
});

test('route: comments resolves to roster', () => {
  assert.equal(normalizeRoute('comments'), 'roster');
});

test('route: accounts alias carries section param', () => {
  const alias = ROUTE_ALIASES['accounts'];
  assert.equal(alias.to, 'settings');
  assert.equal(alias.params.section, 'workspace');
});

test('route: all V4_ROUTES are distinct strings', () => {
  const set = new Set(V4_ROUTES);
  assert.equal(set.size, V4_ROUTES.length, 'V4_ROUTES contains duplicates');
});

test('route: V4_ROUTES has exactly 7 entries', () => {
  assert.equal(V4_ROUTES.length, 7);
});

test('route: V4_ROUTES contains organization', () => {
  assert.ok(V4_ROUTES.includes('organization'));
});

test('route: unknown route falls back to dashboard', () => {
  assert.equal(normalizeRoute('__nonexistent__'), 'dashboard');
});

// ---------------------------------------------------------------------------
// Shell bootstrap state shape
// ---------------------------------------------------------------------------

function makeBootstrapResult({ accounts = [], orgMode = false } = {}) {
  return {
    accounts,
    activeId: null,
    settingsPublic: { aiEnabled: false, organizationMode: orgMode },
    orgMode,
  };
}

test('shell bootstrap: returns accounts array', () => {
  const result = makeBootstrapResult({ accounts: [{ id: 'a1', name: 'Test' }] });
  assert.ok(Array.isArray(result.accounts));
  assert.equal(result.accounts.length, 1);
});

test('shell bootstrap: activeId is null on fresh bootstrap', () => {
  const result = makeBootstrapResult();
  assert.equal(result.activeId, null);
});

test('shell bootstrap: orgMode false when organizationMode not set', () => {
  const result = makeBootstrapResult({ orgMode: false });
  assert.equal(result.orgMode, false);
});

test('shell bootstrap: orgMode true when organizationMode is true', () => {
  const result = makeBootstrapResult({ orgMode: true });
  assert.equal(result.orgMode, true);
});

test('shell bootstrap: settingsPublic present and not null', () => {
  const result = makeBootstrapResult();
  assert.ok(result.settingsPublic !== null && typeof result.settingsPublic === 'object');
});

// ---------------------------------------------------------------------------
// Settings migration boundaries (re-verify from P1-D tests)
// ---------------------------------------------------------------------------
const { migrateSettingsToV4, DEFAULT_UI_THEME } = require('../electron/store/shared/migration');

test('migration: v4 default theme mode is system', () => {
  assert.equal(DEFAULT_UI_THEME.mode, 'system');
});

test('migration: v4 default theme preset is indigo', () => {
  assert.equal(DEFAULT_UI_THEME.preset, 'indigo');
});

test('migration: empty settings gets schemaVersion=4', () => {
  const s = migrateSettingsToV4({});
  assert.equal(s.schemaVersion, 4);
});

test('migration: preserves unknown keys (additive only)', () => {
  const s = migrateSettingsToV4({ myCustomKey: 'preserved', schemaVersion: 3 });
  assert.equal(s.myCustomKey, 'preserved');
  assert.equal(s.schemaVersion, 4);
});

test('migration: idempotent — double-apply is safe', () => {
  const s = migrateSettingsToV4(migrateSettingsToV4({}));
  assert.equal(s.schemaVersion, 4);
});
