'use strict';

// S8-B2 fidelity test (docs/v5-redesign/S8-ADMIN-DECISIONS.md D2;
// DESIGN-SPEC §4.8 Settings → Organization + Appearance density/chart-
// palette/dark-variant/chart-draw-in).
//
// Coverage:
//   1. Organization section — null-org honest empty state (all roles);
//      admin sees the edit trigger + form; member sees read-only + note;
//      XSS torture on org name/avatar/accent across every render path;
//      org-save / org-avatar-pick / org-set-accent / org-clear-accent hit the
//      real window.api.v2.org.* IPC surface (canceled = silent no-op,
//      error = surfaced notice, ok = optimistic state update).
//   2. Appearance density/chart-palette/dark-variant/chart-draw-in controls
//      render + round-trip through applyProfile (stubbed store) exactly like
//      the existing profile-set-* controls.
//   3. Byte-equivalence pins for 3 representative EXISTING wired forms this
//      wave did NOT intend to change behavior for (recomposition safety net):
//      appearance-set-mode, workspace-rename-save, personas render — proves
//      the S8-B2 diff (new imports, reapplyThemeAndProfile helper) didn't
//      alter their observable output/dispatch shape.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function screenPath(name) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'settings', name);
}
function adapterPath(name) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', name);
}

function installStubs(overrides = {}) {
  const calls = { identityGet: 0, identitySet: [], avatarPick: 0, applyThemeWrites: [] };
  const orgApi = {
    identityGet: overrides.identityGet || (async () => { calls.identityGet++; return { ok: true, org: null }; }),
    identitySet: overrides.identitySet || (async (patch) => { calls.identitySet.push(patch); return { ok: true, org: { id: 'o1', name: patch.name || 'Green Door Artists', avatarPath: null, accent: patch.accent ?? null } }; }),
    avatarPick: overrides.avatarPick || (async () => { calls.avatarPick++; return { ok: true, avatarPath: 'data:image/png;base64,AAAA' }; }),
  };
  globalThis.window = {
    api: {
      v2: { org: orgApi },
    },
  };
  const styleStore = {};
  globalThis.document = {
    documentElement: { dataset: {}, style: { setProperty: (k, v) => { styleStore[k] = v; calls.applyThemeWrites.push(k); } } },
  };
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
  globalThis.localStorage = {
    _m: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; },
    setItem(k, v) { this._m[k] = String(v); },
  };
  globalThis.window.localStorage = globalThis.localStorage;
  globalThis.window.matchMedia = () => ({ matches: false });
  return calls;
}

function baseTheme() {
  return { mode: 'light', preset: 'indigo', cardStyle: 'outlined', customHue: null, customChroma: null };
}
function baseProfile() {
  return {
    skinId: 'studio-dark', modeId: 'artist', density: 'comfortable', chartStyle: 'line',
    motionId: 'calm', motion: { chartDrawIn: false }, chartPalette: 'default', darkVariant: 'slate-ink',
  };
}

let org, appearance, workspace, personas;

test.before(async () => {
  org = await import(screenPath('organization.js'));
  appearance = await import(screenPath('appearance.js'));
  workspace = await import(screenPath('workspace.js'));
  personas = await import(screenPath('personas.js'));
});

// ── 1a. Organization: null-org honest empty state (both roles) ─────────────
test('organization render: {org:null} pre-mesh state renders the honest empty state for admin AND member', () => {
  for (const role of ['admin', 'member']) {
    const state = { organization: null, workspace: { role } };
    const html = org.renderSettingsOrganization(state, state);
    assert.match(html, /No organization yet/);
    // The empty state must point at the ONE path that actually produces an org
    // identity today: cloud sign-in on Settings › Account. It used to name a
    // Data → Devices pairing flow that has since been excised — instructions
    // for a system that no longer exists are worse than no instructions.
    assert.match(html, /Account tab/);
    assert.doesNotMatch(html, /Devices/, 'no mesh-era pairing instructions');
    assert.doesNotMatch(html, /org-edit-start/, `${role}: no edit form when there is nothing to edit`);
  }
});

// ── 1b. Organization: admin vs member gating ────────────────────────────────
test('organization render: admin sees the edit trigger; member sees read-only + explanatory note', () => {
  const orgVM = { id: 'o1', name: 'Green Door Artists', avatarPath: null, accent: '#4F7CFF' };
  const adminState = { organization: orgVM, workspace: { role: 'admin' } };
  const adminHtml = org.renderSettingsOrganization(adminState, adminState);
  assert.match(adminHtml, /data-action="org-edit-start"/);
  assert.match(adminHtml, /Green Door Artists/);

  const memberState = { organization: orgVM, workspace: { role: 'member' } };
  const memberHtml = org.renderSettingsOrganization(memberState, memberState);
  assert.doesNotMatch(memberHtml, /data-action="org-edit-start"/, 'member has no edit trigger');
  assert.doesNotMatch(memberHtml, /data-action="org-avatar-pick"/, 'member has no avatar picker');
  assert.match(memberHtml, /Only an organization admin can edit/);
  assert.match(memberHtml, /Green Door Artists/, 'member still sees the identity read-only');
});

// Unknown/absent role defaults to NOT admin (safer default for a cosmetic gate).
test('organization render: absent/unknown role defaults to member (read-only), never fails open', () => {
  const orgVM = { id: 'o1', name: 'Some Org', avatarPath: null, accent: null };
  for (const workspace of [{}, { role: 'unknown' }, null]) {
    const state = { organization: orgVM, workspace };
    const html = org.renderSettingsOrganization(state, state);
    assert.doesNotMatch(html, /data-action="org-edit-start"/, `role=${JSON.stringify(workspace)} must not see edit`);
  }
});

// ── 1c. XSS torture — org name/avatar/accent across every render path ──────
test('organization render: XSS torture on name is escaped in every render path (empty, admin, member, edit-form prefill)', () => {
  const evil = '<script>alert(1)</script>"><img src=x onerror=alert(2)>';
  const orgVM = { id: 'o1', name: evil, avatarPath: null, accent: null };

  const adminState = { organization: orgVM, workspace: { role: 'admin' } };
  const adminHtml = org.renderSettingsOrganization(adminState, adminState);
  assert.doesNotMatch(adminHtml, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(adminHtml, /<img src=x onerror=alert\(2\)>/, 'must not render as a LIVE unescaped tag');
  assert.match(adminHtml, /&lt;img src=x onerror=alert\(2\)&gt;/, 'renders as inert escaped text instead');
  assert.match(adminHtml, /&lt;script&gt;/);

  const memberState = { organization: orgVM, workspace: { role: 'member' } };
  const memberHtml = org.renderSettingsOrganization(memberState, memberState);
  assert.doesNotMatch(memberHtml, /<script>alert\(1\)<\/script>/);

  // Edit-form prefill (orgEditing draft) also escapes.
  const editingState = { organization: orgVM, workspace: { role: 'admin' }, orgEditing: { name: evil } };
  const editingHtml = org.renderSettingsOrganization(editingState, editingState);
  assert.doesNotMatch(editingHtml, /<script>alert\(1\)<\/script>/);
  assert.match(editingHtml, /value="[^"]*&lt;script&gt;/, 'the edit input value attribute is escaped');
});

test('organization render: XSS torture on avatarPath and accent (attribute-context escaping)', () => {
  const evil = '"><script>alert(3)</script>';
  const orgVM = { id: 'o1', name: 'Safe Name', avatarPath: `data:image/png;base64,x${evil}`, accent: evil };
  const state = { organization: orgVM, workspace: { role: 'admin' } };
  const html = org.renderSettingsOrganization(state, state);
  assert.doesNotMatch(html, /<script>alert\(3\)<\/script>/);
});

// ── 1d. Actions hit the real window.api.v2.org.* IPC surface ───────────────
test('organization actions: org-save calls window.api.v2.org.identitySet and updates state optimistically', async () => {
  const calls = installStubs();
  const state = { organization: { id: 'o1', name: 'Old Name', avatarPath: null, accent: null }, orgEditing: { name: 'New Name' }, _render() {} };
  await org.organizationActions['org-save']({}, state, 'click');
  assert.equal(calls.identitySet.length, 1);
  assert.deepEqual(calls.identitySet[0], { name: 'New Name' });
  assert.equal(state.organization.name, 'New Name');
  assert.equal(state.orgEditing, false, 'edit mode closes on success');
});

test('organization actions: org-save rejects an empty/over-long name client-side without calling IPC', async () => {
  const calls = installStubs();
  const state = { organization: { id: 'o1', name: 'X', avatarPath: null, accent: null }, orgEditing: { name: '   ' }, _render() {} };
  await org.organizationActions['org-save']({}, state, 'click');
  assert.equal(calls.identitySet.length, 0, 'blank name never reaches IPC');
  assert.match(state.orgEditError, /required/);

  const long = { ...state, orgEditing: { name: 'x'.repeat(201) }, orgEditError: null };
  await org.organizationActions['org-save']({}, long, 'click');
  assert.equal(calls.identitySet.length, 0);
  assert.match(long.orgEditError, /200 characters/);
});

test('organization actions: org-avatar-pick canceled is a silent no-op (mirrors the release-cover-upload precedent)', async () => {
  const calls = installStubs({ avatarPick: async () => ({ ok: false, canceled: true }) });
  const state = { organization: { id: 'o1', name: 'X', avatarPath: null, accent: null }, orgNotice: null, _render() {} };
  await org.organizationActions['org-avatar-pick']({}, state, 'click');
  assert.equal(state.organization.avatarPath, null, 'canceled leaves state untouched');
  assert.equal(state.orgNotice, null, 'canceled surfaces no notice');
});

test('organization actions: org-avatar-pick success updates avatarPath + notice', async () => {
  installStubs();
  const state = { organization: { id: 'o1', name: 'X', avatarPath: null, accent: null }, _render() {} };
  await org.organizationActions['org-avatar-pick']({}, state, 'click');
  assert.equal(state.organization.avatarPath, 'data:image/png;base64,AAAA');
  assert.equal(state.orgNotice.kind, 'success');
});

test('organization actions: org-avatar-pick error surfaces the error notice, does not touch avatarPath', async () => {
  installStubs({ avatarPick: async () => ({ error: 'Image too large (max 3 MB).' }) });
  const state = { organization: { id: 'o1', name: 'X', avatarPath: null, accent: null }, _render() {} };
  await org.organizationActions['org-avatar-pick']({}, state, 'click');
  assert.equal(state.organization.avatarPath, null);
  assert.equal(state.orgNotice.kind, 'error');
  assert.match(state.orgNotice.text, /too large/);
});

test('organization actions: org-set-accent validates the hex before calling IPC; org-clear-accent sends null', async () => {
  const calls = installStubs();
  const state = { organization: { id: 'o1', name: 'X', avatarPath: null, accent: null }, _render() {} };
  await org.organizationActions['org-set-accent']({ dataset: { accent: 'not-a-hex' } }, state, 'click');
  assert.equal(calls.identitySet.length, 0, 'invalid hex never reaches IPC');

  await org.organizationActions['org-set-accent']({ dataset: { accent: '#4F7CFF' } }, state, 'click');
  assert.equal(calls.identitySet.length, 1);
  assert.deepEqual(calls.identitySet[0], { accent: '#4F7CFF' });

  await org.organizationActions['org-clear-accent']({}, state, 'click');
  assert.equal(calls.identitySet.length, 2);
  assert.deepEqual(calls.identitySet[1], { accent: null });
});

// ── 2. Appearance ────────────────────────────────────────────────────────
// OVERNIGHT-SHELL-REDESIGN unit 8 (KICKOFF.md §5): Appearance is EXACTLY 4
// controls — Theme / Accent / Density / Motion. Chart palette / Dark-mode
// variant / Chart draw-in (S8-B2) no longer have a Settings UI control — see
// screens/settings/appearance.js's own header for the full removal
// rationale. Their appearance-vars.js application logic is UNCHANGED (still
// load-bearing for anyone with a value already persisted from before this
// ruling); only these render/action pins move to Density + Motion, the two
// controls that survive from this same S8-B2 family.
test('appearance render: Density + Motion cards all render (the two S8-B2-era controls that survive the unit-8 4-control ruling)', () => {
  const st = { theme: baseTheme(), profile: baseProfile() };
  const html = appearance.renderSettingsAppearance(st, st);
  assert.match(html, /data-action="appearance-set-density"/);
  assert.match(html, /data-density="comfortable"/);
  assert.match(html, /data-density="compact"/);
  assert.match(html, /data-action="profile-set-motion"/);
  for (const id of ['calm', 'standard', 'flowing', 'instant']) {
    assert.match(html, new RegExp(`data-motion-id="${id}"`));
  }
  // Retired S8-B2 controls never render.
  for (const dead of ['appearance-set-chart-palette', 'appearance-set-dark-variant', 'appearance-toggle-chart-draw-in']) {
    assert.doesNotMatch(html, new RegExp(`data-action="${dead}"`));
  }
});

test('appearance render: falls back to DEFAULT_PROFILE (not a partial subset) when ctx.profile is absent — density/motion never undefined', () => {
  const st = { theme: baseTheme() }; // no st.profile
  assert.doesNotThrow(() => appearance.renderSettingsAppearance(st, st));
  const html = appearance.renderSettingsAppearance(st, st);
  assert.match(html, /Comfortable.*Active|Active.*Comfortable|data-density="comfortable"[^>]*>\s*<span class="tc-name">Comfortable · Active/s);
  assert.match(html, /data-motion-id="standard"[^>]*>\s*<span class="tc-name">Standard · Active/s);
});

test('appearance actions: appearance-set-density/profile-set-motion round-trip through applyProfile + applyAppearanceVars (stubbed store)', () => {
  const calls = installStubs();
  const st = { theme: baseTheme(), profile: baseProfile() };
  let reloads = 0;
  st._rerenderWithLoad = () => { reloads += 1; };

  appearance.appearanceActions['appearance-set-density']({ dataset: { density: 'compact' } }, st, 'click');
  assert.equal(st.profile.density, 'compact');

  appearance.appearanceActions['profile-set-motion']({ dataset: { motionId: 'instant' } }, st, 'click');
  assert.equal(st.profile.motionId, 'instant');

  assert.equal(reloads, 2, 'each control triggers a rerender');
  // Persisted via applyProfile -> saveProfile.
  const persisted = JSON.parse(calls && globalThis.localStorage.getItem('sa_profile') || '{}');
  assert.equal(persisted.density, 'compact');
  assert.equal(persisted.motionId, 'instant');
  // 1.9 Plan B Task 5 (R23): the motion tokens are CSS-owned. Neither theme.js
  // nor applyAppearanceVars writes them inline any more, so 00-skins.css's
  // html[data-motion="instant"] block is the one definition and is never
  // shadowed (the trap the old inline mirror worked around is gone).
  assert.ok(!calls.applyThemeWrites.includes('--dur'), '--dur is not written inline for the instant motion profile');
});

test('appearance actions: invalid/missing dataset values are no-ops for density + motion', () => {
  installStubs();
  const st = { theme: baseTheme(), profile: baseProfile() };
  appearance.appearanceActions['appearance-set-density']({ dataset: { density: 'bogus' } }, st, 'click');
  assert.equal(st.profile.density, 'comfortable', 'invalid density value is a no-op');
  appearance.appearanceActions['profile-set-motion']({ dataset: {} }, st, 'click');
  assert.equal(st.profile.motionId, 'calm', 'missing motionId is a no-op');
  appearance.appearanceActions['profile-set-motion']({ dataset: { motionId: 'nope' } }, st, 'click');
  assert.equal(st.profile.motionId, 'calm', 'invalid motionId is a no-op');
});

// ── 3. Byte-equivalence pins — 3 representative EXISTING wired forms ───────
// Proves the S8-B2 diff (new imports, reapplyThemeAndProfile helper wrapping
// applyTheme calls) did not change observable behavior for controls this
// wave was not asked to touch.

test('BYTE-EQUIVALENCE: appearance-set-mode still patches ctx.theme.mode and calls applyTheme (same dispatch shape as before S8-B2)', () => {
  installStubs();
  const st = { theme: baseTheme(), profile: baseProfile() };
  let reloads = 0;
  st._rerenderWithLoad = () => { reloads += 1; };
  appearance.appearanceActions['appearance-set-mode']({ dataset: { mode: 'dark' } }, st, 'click');
  assert.equal(st.theme.mode, 'dark');
  assert.equal(reloads, 1);
});

test('BYTE-EQUIVALENCE: workspace-rename-save still round-trips through window.api.settings.patch unchanged', async () => {
  const patchCalls = [];
  globalThis.window = {
    api: { settings: { patch: async (p) => { patchCalls.push(p); return { success: true }; } } },
  };
  const st = { workspace: { name: 'Old' }, workspaceRenaming: { value: 'New Name' }, _rerenderWithLoad() {} };
  await workspace.workspaceActions['workspace-rename-save']({}, st, 'click');
  assert.deepEqual(patchCalls, [{ workspaceName: 'New Name' }]);
  assert.equal(st.workspaceRenaming, false);
});

test('BYTE-EQUIVALENCE: personas render output shape unchanged (no S8-B2/Appearance markup leakage)', () => {
  const st = {
    activeArtistId: 'acct-1',
    personas: { personas: [{ id: 'p1', name: 'Elias Thorne III', isPrimary: true, platformCount: 1, followers: 100, platforms: [] }] },
    personaCreating: false, personaEditing: null, personaAccountMenu: null,
  };
  const html = personas.renderSettingsPersonas(st, st);
  assert.match(html, /Elias Thorne III/);
  assert.doesNotMatch(html, /org-edit-start|appearance-set-density/, 'personas view carries no S8-B2 markup');
});
