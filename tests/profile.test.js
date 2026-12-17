'use strict';

// Phase 5 — Skin × Mode × Motion profile system (renderer/social/profile.js).
//
// Coverage:
//   - loadProfile: no localStorage value → DEFAULT_PROFILE; corrupt JSON →
//     DEFAULT_PROFILE (defensive parse, mirrors theme.js's loadTheme());
//     partial persisted object merges OVER defaults.
//   - saveProfile: persists to the 'sa_profile' key; write failure is
//     non-blocking (never throws).
//   - applyProfile: sets html[data-skin]/[data-density]/[data-motion] +
//     persists (calls saveProfile).
//   - MODE_CONFIGS: artist/manager/campaign entries present with the
//     documented shape; t() terminology helper resolution + fallback.
//   - v1 scope: SKIN_DEFS/MODE_DEFS/MOTION_DEFS surface ONLY the v1 options
//     (Studio Dark; Artist/Manager; Calm) even though MODE_CONFIGS/CSS plumb
//     the deferred ones (editorial-light, data-terminal, campaign, lively,
//     instant).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function modUrl() {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'profile.js');
}

function installLocalStorageStub() {
  const store = {};
  globalThis.localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; },
  };
  return store;
}

function installDocumentStub() {
  const root = { dataset: {} };
  globalThis.document = { documentElement: root };
  return root;
}

function cleanup() {
  delete globalThis.localStorage;
  delete globalThis.document;
}

let profileMod;
test.before(async () => {
  profileMod = await import(modUrl());
});

// ── loadProfile ──────────────────────────────────────────────────────────────

test('loadProfile: no localStorage value returns DEFAULT_PROFILE', () => {
  installLocalStorageStub();
  const p = profileMod.loadProfile();
  assert.deepEqual(p, profileMod.DEFAULT_PROFILE);
  cleanup();
});

test('loadProfile: corrupt JSON falls back to DEFAULT_PROFILE (defensive parse)', () => {
  const store = installLocalStorageStub();
  store.sa_profile = '{not valid json';
  const p = profileMod.loadProfile();
  assert.deepEqual(p, profileMod.DEFAULT_PROFILE);
  cleanup();
});

test('loadProfile: a JSON array (non-object) falls back to DEFAULT_PROFILE', () => {
  const store = installLocalStorageStub();
  store.sa_profile = '[1,2,3]';
  const p = profileMod.loadProfile();
  assert.deepEqual(p, profileMod.DEFAULT_PROFILE);
  cleanup();
});

test('loadProfile: no localStorage global at all does not throw', () => {
  cleanup(); // no globalThis.localStorage defined
  assert.doesNotThrow(() => profileMod.loadProfile());
  cleanup();
});

test('loadProfile: a partial persisted object merges OVER the defaults', () => {
  const store = installLocalStorageStub();
  store.sa_profile = JSON.stringify({ skinId: 'data-terminal' });
  const p = profileMod.loadProfile();
  assert.equal(p.skinId, 'data-terminal');
  assert.equal(p.modeId, profileMod.DEFAULT_PROFILE.modeId, 'unset keys keep their default');
  assert.equal(p.motionId, profileMod.DEFAULT_PROFILE.motionId);
  cleanup();
});

test('loadProfile: full valid profile round-trips exactly', () => {
  const store = installLocalStorageStub();
  // S8-NAV-COLLAPSE-SPEC.md D5: `ui` is now a second one-level-nested-object
  // seam on the profile (same shape as `motion`) — a full/current profile
  // must include it for an exact round-trip.
  const full = { skinId: 'editorial-light', modeId: 'manager', density: 'compact', chartStyle: 'bar', motionId: 'standard', motion: { chartDrawIn: true }, ui: { navCollapsed: true } };
  store.sa_profile = JSON.stringify(full);
  const p = profileMod.loadProfile();
  assert.deepEqual(p, full);
  cleanup();
});

test('loadProfile: an OLDER persisted profile with no `motion` key falls back to the default chartDrawIn:false (never crashes, never silently enables draw-in)', () => {
  const store = installLocalStorageStub();
  const older = { skinId: 'editorial-light', modeId: 'manager', density: 'compact', chartStyle: 'bar', motionId: 'lively' };
  store.sa_profile = JSON.stringify(older);
  const p = profileMod.loadProfile();
  // 2026-09-25 optimize-16 w1ai-b: DESIGN-1.6 §3.1 — a stored lively is Flowing.
  assert.equal(p.motionId, 'flowing', 'legacy lively is read as canonical flowing');
  assert.deepEqual(p.motion, { chartDrawIn: false }, 'a pre-M5 persisted profile must default to draw-in OFF, never inherit an unset value as true');
  cleanup();
});

// 2026-09-25 optimize-16 w1ai-b: DESIGN-1.6 §3.1 — lively migrates to flowing.
test('loadProfile: legacy lively normalizes to flowing without changing other profile fields', () => {
  const store = installLocalStorageStub();
  store.sa_profile = JSON.stringify({ modeId: 'manager', motionId: 'lively' });
  const p = profileMod.loadProfile();
  assert.equal(p.motionId, 'flowing');
  assert.equal(p.modeId, 'manager');
  cleanup();
});

test('loadProfile: a persisted `motion: {}` (partial/malformed) still defaults chartDrawIn to false, not undefined', () => {
  const store = installLocalStorageStub();
  store.sa_profile = JSON.stringify({ motion: {} });
  const p = profileMod.loadProfile();
  assert.equal(p.motion.chartDrawIn, false, 'a partial motion object must not drop chartDrawIn to undefined');
  cleanup();
});

// ── saveProfile ──────────────────────────────────────────────────────────────

test('saveProfile: persists to the sa_profile localStorage key as JSON', () => {
  const store = installLocalStorageStub();
  profileMod.saveProfile({ ...profileMod.DEFAULT_PROFILE, modeId: 'manager' });
  assert.equal(JSON.parse(store.sa_profile).modeId, 'manager');
  cleanup();
});

// 2026-09-25 optimize-16 w1ai-b: DESIGN-1.6 §3.1 — lively migrates to flowing.
test('saveProfile: legacy lively is written canonically as flowing', () => {
  const store = installLocalStorageStub();
  profileMod.saveProfile({ ...profileMod.DEFAULT_PROFILE, motionId: 'lively' });
  assert.equal(JSON.parse(store.sa_profile).motionId, 'flowing');
  cleanup();
});

test('saveProfile: a throwing localStorage.setItem is swallowed (non-blocking)', () => {
  globalThis.localStorage = { setItem() { throw new Error('quota exceeded'); } };
  assert.doesNotThrow(() => profileMod.saveProfile(profileMod.DEFAULT_PROFILE));
  cleanup();
});

// ── applyProfile ─────────────────────────────────────────────────────────────

test('applyProfile: sets html[data-skin]/[data-density]/[data-motion] and persists', () => {
  const store = installLocalStorageStub();
  const root = installDocumentStub();
  const profile = { skinId: 'data-terminal', modeId: 'manager', density: 'compact', chartStyle: 'line', motionId: 'instant' };
  profileMod.applyProfile(profile);
  assert.equal(root.dataset.skin, 'data-terminal');
  assert.equal(root.dataset.density, 'compact');
  assert.equal(root.dataset.motion, 'instant');
  const persisted = JSON.parse(store.sa_profile);
  assert.equal(persisted.motionId, 'instant', 'applyProfile persists via saveProfile');
  assert.deepEqual(persisted.motion, profileMod.DEFAULT_PROFILE.motion);
  assert.deepEqual(persisted.ui, profileMod.DEFAULT_PROFILE.ui);
  cleanup();
});

test('applyProfile: tolerates a missing document (no throw, still persists)', () => {
  const store = installLocalStorageStub();
  delete globalThis.document;
  assert.doesNotThrow(() => profileMod.applyProfile(profileMod.DEFAULT_PROFILE));
  assert.ok(store.sa_profile, 'still persisted even without a document global');
  cleanup();
});

test('applyProfile: malformed or missing input resolves the canonical Standard profile', () => {
  const store = installLocalStorageStub();
  const root = installDocumentStub();
  assert.doesNotThrow(() => profileMod.applyProfile(undefined));
  assert.equal(root.dataset.motion, 'standard');
  assert.equal(JSON.parse(store.sa_profile).motionId, 'standard');
  assert.doesNotThrow(() => profileMod.applyProfile({ motionId: null }));
  assert.equal(root.dataset.motion, 'standard');
  cleanup();
});

// ── S8-NAV-COLLAPSE-SPEC.md D5: nav-rail collapse persistence + apply ───────

test('nav-rail: persisted profile with ui.navCollapsed:true round-trips through loadProfile', () => {
  const store = installLocalStorageStub();
  store.sa_profile = JSON.stringify({ ...profileMod.DEFAULT_PROFILE, ui: { navCollapsed: true } });
  const p = profileMod.loadProfile();
  assert.equal(p.ui.navCollapsed, true);
  cleanup();
});

test('nav-rail: a persisted profile MISSING `ui` entirely merges to the default (navCollapsed:false) without dropping other nested flags', () => {
  const store = installLocalStorageStub();
  // Older persisted shape — no `ui` key at all, but DOES carry `motion`.
  store.sa_profile = JSON.stringify({ skinId: 'editorial-light', motion: { chartDrawIn: true } });
  const p = profileMod.loadProfile();
  assert.deepEqual(p.ui, { navCollapsed: false }, 'missing ui falls back to the default, never undefined');
  assert.deepEqual(p.motion, { chartDrawIn: true }, 'the OTHER nested flag (motion) is untouched by the ui fallback');
  cleanup();
});

test('nav-rail: applyProfile(ui.navCollapsed:true) sets html[data-rail]="collapsed"', () => {
  const store = installLocalStorageStub();
  const root = installDocumentStub();
  profileMod.applyProfile({ ...profileMod.DEFAULT_PROFILE, ui: { navCollapsed: true } });
  assert.equal(root.dataset.rail, 'collapsed');
  void store;
  cleanup();
});

test('nav-rail: applyProfile(ui.navCollapsed:false) sets html[data-rail]="expanded"', () => {
  installLocalStorageStub();
  const root = installDocumentStub();
  profileMod.applyProfile({ ...profileMod.DEFAULT_PROFILE, ui: { navCollapsed: false } });
  assert.equal(root.dataset.rail, 'expanded');
  cleanup();
});

// ── MODE_CONFIGS ─────────────────────────────────────────────────────────────

test('MODE_CONFIGS: artist/manager/campaign all present with the documented shape', () => {
  for (const modeId of ['artist', 'manager', 'campaign']) {
    const cfg = profileMod.MODE_CONFIGS[modeId];
    assert.ok(cfg, `${modeId} config present`);
    assert.equal(typeof cfg.landingRoute, 'string');
    assert.ok(Array.isArray(cfg.dashboardWidgets));
    assert.equal(typeof cfg.navGroupEmphasis, 'string');
    assert.ok(cfg.terminology && typeof cfg.terminology === 'object');
    assert.equal(typeof cfg.emptyStatePolicy, 'string');
  }
});

test('MODE_CONFIGS: manager lands on roster; artist lands on today (S4-U2: formerly dashboard)', () => {
  assert.equal(profileMod.MODE_CONFIGS.manager.landingRoute, 'roster');
  assert.equal(profileMod.MODE_CONFIGS.artist.landingRoute, 'today');
});

// ── t() terminology helper ───────────────────────────────────────────────────

test('t(): resolves the term for the active mode', () => {
  assert.equal(profileMod.t('roster', { modeId: 'manager' }), 'Roster');
  assert.equal(profileMod.t('roster', { modeId: 'artist' }), 'Artists');
  assert.equal(profileMod.t('workspace', { modeId: 'manager' }), 'Agency');
});

test('t(): falls back to artist terminology when modeId is absent/invalid', () => {
  assert.equal(profileMod.t('roster', undefined), 'Artists');
  assert.equal(profileMod.t('roster', { modeId: 'not-a-real-mode' }), 'Artists');
  assert.equal(profileMod.t('roster', null), 'Artists');
});

test('t(): falls back to the raw key when nothing resolves', () => {
  assert.equal(profileMod.t('totallyUnknownKey', { modeId: 'manager' }), 'totallyUnknownKey');
});

// ── v1 surfaced-options scope guard ──────────────────────────────────────────

test('SKIN_DEFS surfaces ONLY Studio Dark in v1 (Editorial Light / Data Terminal plumbed, not surfaced)', () => {
  assert.deepEqual(profileMod.SKIN_DEFS.map((s) => s.id), ['studio-dark']);
});

test('MODE_DEFS surfaces ONLY Artist/Manager in v1 (Campaign plumbed via MODE_CONFIGS, no picker)', () => {
  assert.deepEqual(profileMod.MODE_DEFS.map((m) => m.id), ['artist', 'manager']);
});

test('MOTION_DEFS surfaces all four interface motion profiles', () => {
  assert.deepEqual(profileMod.MOTION_DEFS.map((m) => m.id), ['calm', 'standard', 'flowing', 'instant']);
});

test('ALL_SKIN_IDS lists all three skins (for the sidebar-footer skin-cycle dev path)', () => {
  assert.deepEqual(profileMod.ALL_SKIN_IDS, ['studio-dark', 'editorial-light', 'data-terminal']);
});
